import type { ChildProcess } from "node:child_process";
import { execFileSyncExe } from "../exe.mjs";
import { reap, type Signal, sendSignal } from "./kill.ts";
import { forgetOwned, noteOwned } from "./killguard.ts";
import { type Began, sameBegan } from "./proc.ts";
import { readTable, refOf } from "./table.ts";

// Ending a child this process started and still holds, with its group: SIGTERM, then SIGKILL once the grace passes while any of the group is left. The child's pid cannot belong to another process yet
// (it is not reaped while this process holds it, and its group lives while a member does), so no start-time check is needed. Shared by `heavy run`, `turn run` and the job runners (jobs/proc.ts).

export async function endGroup(child: ChildProcess, o: { group: boolean; graceMs: number; sleep?: (ms: number) => Promise<void>; /** Sends the signal; the guarded one by default. */ send?: (target: number, signal: Signal) => void }): Promise<void> {
	const pid = child.pid;
	if (pid === undefined) return;
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref()));
	const alive = () => { try { process.kill(o.group ? -pid : pid, 0); return true; } catch { return false; } };
	const signal = (name: "SIGTERM" | "SIGKILL") => { try { if (o.group) (o.send ?? sendSignal)(-pid, name); else child.kill(name); } catch { /* gone */ } };
	signal("SIGTERM");
	for (const end = Date.now() + o.graceMs; alive() && Date.now() < end;) await sleep(50);
	if (alive()) signal("SIGKILL");
}

const psGroups = () => String(execFileSyncExe("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C" } }));
/** Whether a process of the group still runs. A zombie does not: in a container nobody may ever reap one. A group that is gone costs no process; for one that answers, `ps` tells its zombies apart, and a table that cannot be read counts as running. */
export function groupRuns(pgid: number, table: () => string = psGroups): boolean {
	try {
		process.kill(-pgid, 0);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
	}
	try {
		return table().split("\n").some((line) => { const m = /^\s*(\d+)\s+(\S)/.exec(line); return m !== null && Number(m[1]) === pgid && m[2] !== "Z"; });
	} catch {
		return true;
	}
}
/** Ends what a program that is gone left running in the group it led: SIGTERM, then SIGKILL. The group keeps its number while one of them lives, so a leader that runs makes it somebody else's, and nothing is signalled, unless it is the very process `led` tells of: then whoever should have ended it is gone, and it ends too. */
export async function endLeft(pgid: number, graceMs: number, led: Began = {}): Promise<void> {
	if (!groupRuns(pgid)) return;
	const left = (await readTable(undefined, { all: true }) ?? []).filter((p) => p.pgid === pgid && !p.zombie);
	const leader = left.find((p) => p.pid === pgid);
	if (!left.length || (leader && sameBegan(led, leader) !== true)) return;
	for (const p of left) noteOwned(p.pid);
	await reap(left.map(refOf), { graceMs });
	for (const p of left) forgetOwned(p.pid);
}

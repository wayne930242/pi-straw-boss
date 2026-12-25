import { type ChildProcess, spawn } from "node:child_process";
import { sameBegan } from "../procs/proc.ts";
import { endGroup } from "../procs/group.ts";
import { reap } from "../procs/kill.ts";
import { forgetOwned, noteOwned } from "../procs/killguard.ts";
import { OWNER_KEY, readOwners } from "../procs/marker.ts";
import { type Proc, readTable, type Ref, refOf, sameProc } from "../procs/table.ts";
import { birthsFor, startedLater } from "../startof.ts";

// The process of a link job or an evidence query (docs/specs/2026-12-06-straw-link-later.md §1 "Run", §2 "Who runs it"), one lifecycle for both runners, built on sb's process identity: a process is
// known by (pid, start time), on Linux by (pid, birth), never by pid alone (src/procs/table.ts, src/procs/birth.ts, src/startof.ts).
//   start  the record is marked `starting` first, then gets the pid at once and its start time when `ps` tells it (read off the main loop); the process runs detached in a group of its own, no shell,
//          with the owner marker `STRAW_BOSS_OWNER=<owner>` in its environment, so a record that lost its pid (the server stopped between the start and the write) still finds it.
//   look   one read of the process table for every record: live (its pid with the recorded start time, or a group leader carrying its owner marker), gone, or unknown (the table could not be read).
//   stop   SIGTERM to the group and SIGKILL 10 s later, each after an identity check (procs/kill.ts `reap`); a child this server still holds is stopped by its handle, whose pid cannot be reused yet.
// Nothing here blocks: every `ps` is asynchronous.

export const KILL_AFTER_MS = 10_000;
export interface StartSpec { file: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv; /** Pipes for a query's stdin, stdout and stderr; none for a job, whose `job exec` writes its own log. */ pipes: boolean; /** The owner marker's id. */ owner: string }
/** What a record keeps of its process. */
export interface Tracked { pid?: number; started?: string; birth?: string | undefined; owner: string }
export type Look = { state: "live"; ref: Ref } | { state: "gone" } | { state: "unknown" };
/** The record's writes around a start: before the spawn, with the pid, and with the start time (on Linux also the birth). */
export interface StartHooks { mark(): void; pid(pid: number): void; started(started: string, birth?: string): void }
export interface Procs {
	start(spec: StartSpec, on: StartHooks): ChildProcess;
	look(recs: readonly Tracked[]): Promise<Look[]>;
	stop(ref: Ref, graceMs?: number): Promise<void>;
	stopChild(child: ChildProcess, graceMs?: number): void;
}
export interface ProcSeams {
	/** Every account's process table (procs/table.ts `readTable`); undefined when it cannot be read. */ table?(): Promise<Proc[] | undefined>;
	/** The owner marker each pid carries (procs/marker.ts `readOwners`). */ owners?(pids: readonly number[]): Promise<Map<number, string>>;
	/** A pid's start time, read without blocking (startof.ts `startedLater`). */ started?(pid: number): Promise<string | undefined>;
	/** The kill sequence (procs/kill.ts `reap`). */ reap?: typeof reap;
}

export function createProcs(s: ProcSeams = {}): Procs {
	const table = s.table ?? (() => readTable(undefined, { all: true })), owners = s.owners ?? ((pids) => readOwners(pids));
	const started = s.started ?? ((pid) => startedLater(pid, { hold: false })), kill = s.reap ?? reap;
	return {
		start(spec, on) {
			on.mark();
			const file = spec.file;
			const child = spawn(file, spec.args, { ...(spec.cwd ? { cwd: spec.cwd } : {}), detached: process.platform !== "win32", stdio: spec.pipes ? ["pipe", "pipe", "pipe"] : "ignore", env: { ...spec.env, [OWNER_KEY]: spec.owner } });
			if (child.pid === undefined) return child; // the spawn failed: its `error` event tells the caller
			const pid = child.pid;
			noteOwned(pid); // a test run's kill guard lets its own children be signalled; a no-op otherwise
			child.once("exit", () => forgetOwned(pid));
			on.pid(pid);
			const birth = birthsFor({ startOf: s.started && (() => undefined) })(pid);
			void started(pid).then((t) => t && on.started(t, birth), () => undefined);
			if (!spec.pipes) child.unref();
			return child;
		},
		async look(recs) {
			if (!recs.length) return [];
			const t = await table().catch(() => undefined);
			if (!t) return recs.map(() => ({ state: "unknown" as const }));
			const live = t.filter((p) => !p.zombie), leaders = live.filter((p) => p.pgid === p.pid);
			const unsure = recs.filter((r) => r.pid === undefined || r.started === undefined);
			const marks = unsure.length ? await owners(leaders.filter((p) => unsure.some((r) => r.pid === undefined || r.pid === p.pid)).map((p) => p.pid)).catch(() => undefined) : new Map<number, string>();
			return recs.map((r): Look => {
				if (r.pid !== undefined && r.started !== undefined) {
					const p = live.find((x) => x.pid === r.pid);
					return p && sameBegan(r, p) === true ? { state: "live", ref: refOf(p) } : { state: "gone" };
				}
				if (!marks) return { state: "unknown" };
				// The marker is inherited: heavy run puts the program in a group of its own, which carries it too. The process found is the root carrier, the one with no carrier above it.
				const carriers = leaders.filter((p) => marks.get(p.pid) === r.owner), byPid = new Map(live.map((p) => [p.pid, p]));
				const above = (p: Proc) => { for (let q = byPid.get(p.ppid), n = 0; q && n < 64; q = byPid.get(q.ppid), n++) if (carriers.includes(q)) return true; return false; };
				const hit = carriers.find((p) => (r.pid === undefined || p.pid === r.pid) && !above(p));
				return hit ? { state: "live", ref: refOf(hit) } : { state: "gone" };
			});
		},
		async stop(ref, graceMs = KILL_AFTER_MS) {
			const first = await table();
			if (!first?.some((p) => !p.zombie && sameProc(p, ref))) return; // gone, or the pid is another process's now: nothing is signalled
			let last: Proc[] | undefined = first;
			const read = async () => (last = await table());
			await kill(first.filter((p) => p.pgid === ref.pid && !p.zombie).map(refOf), { read, probe: (pid) => last?.find((p) => p.pid === pid)?.started, birth: (pid) => last?.find((p) => p.pid === pid)?.birth, graceMs });
		},
		stopChild(child, graceMs = KILL_AFTER_MS) {
			if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
			void endGroup(child, { group: process.platform !== "win32", graceMs });
		},
	};
}

import { readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { execFileExe } from "../exe.mjs";
import { clock, type DeviceCap, writeJson } from "../capacity.ts";
import { readCwds } from "../procs/cwd.ts";
import { redText } from "../redwhy.ts";
import { line } from "../safetext.ts";

// The head tower's notice of a long red (boss 2026-12-09: 「紅燈超過30分鐘就通知 head tower，列出吃記憶體的程式」). On 12-09 the Mac stayed red 54 minutes on swap growth while an e2e Next server (3.2 GB) and an
// OrbStack stack (5.8 GB) held the memory, and nobody was told which. Once a red has held `RED_NOTICE_MS` on this device, the capacity look hands its row here; one notice goes to the head tower with what holds
// red (redwhy.ts) and the processes with the most resident memory, each with its owner when one can be told: a worktree (`.herdr/worktrees/<repo>/<branch>`) or a live session's folder, found in the
// process's cwd or in its own or an ancestor's command line. A container VM shows as one process; the notice says so. Once per red episode: the mark in `_red-notice.json` stays until a known level that is not
// red, so a restart or a lost `levelSince` repeats nothing. The look runs beside the capacity look, never awaited by it: one `ps` and one cwd read of the top processes per notice, each bounded by a deadline,
// none while no head tower is up, and a notice nobody took is tried again after `RETRY_MS`. Nothing here returns a command line: a process is named by its program (and an interpreter's script) only.

export const RED_NOTICE_MS = 30 * 60_000, RETRY_MS = 10 * 60_000, TOP = 8, RED_NOTICE_FILE = "_red-notice.json";
/** One row of `ps -A -o pid=,ppid=,rss=,args=`: resident size in KB, and the command line, read only to name the program and find its owner. */
export interface MemProc { pid: number; ppid: number; rssKb: number; args: string }
export interface TopProc { pid: number; rssKb: number; name: string; owner?: string; vm: boolean }
export interface KnownSession { name: string; cwd: string }
export interface RedNoticeDeps {
	/** The capacity folder (`<state dir>/capacity`). */
	dir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** A head tower is up to take the notice. */
	head(): boolean;
	tellHead(text: string, key: string): Promise<boolean>;
	/** The live sessions with their folders (the capacity look's last reading). */
	sessions(): readonly KnownSession[];
	procs?(): Promise<MemProc[]>;
	cwds?(pids: readonly number[]): Promise<Map<number, string>>;
	ramBytes?: number;
	home?: string;
	platform?: NodeJS.Platform;
}
export type RedLook = Partial<Pick<DeviceCap, "pressure" | "levelSince" | "load1" | "cores" | "busyPct" | "memPct" | "swapGrowPct" | "psiFull60">>;

const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*?)\s*$/;
export const parseMem = (text: string): MemProc[] => text.split("\n").flatMap((l) => ((m) => (m ? [{ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), args: m[4]! }] : []))(ROW.exec(l)));
const psMem = () => new Promise<MemProc[]>((resolve, reject) => void execFileExe("ps", ["-A", "-o", "pid=,ppid=,rss=,args="], { encoding: "utf8", maxBuffer: 1 << 25, deadline: 5000, env: { ...process.env, LC_ALL: "C" } }, (error, out) => (error && !out ? reject(error) : resolve(parseMem(String(out))))));
const lsofCwds = async (pids: readonly number[]) => new Map([...(await readCwds(pids))].map(([pid, c]) => [pid, c.path] as const));

const INTERPRETER = /^(?:node|bun|deno|tsx|python[\d.]*|ruby|perl)$/, SCRIPT = /^[\w.@+-]+\.(?:[cm]?[jt]s|py|rb|pl)$/, PATH = /^[\w.@+~-]*\/[\w./@+~-]*[\w.+~-]$/;
/** The program of a command line: a macOS bundle's name, a process title's first word, an interpreter with its script's file name; never an argument (command lines carry passwords and tokens), so a first argument that is neither a script file nor a plain path (no `:`, `=`, quote or space) is left out. */
export function procName(args: string): string {
	// A bundle only from the program's own path: from the start to its first `/Contents/MacOS/`, with no `=`, `:`, quote or ` -` on the way (redwatch-F001: a bundle among the arguments named them).
	const path = /^(\/[^=:"']*?)\.(?:app|xpc)\/Contents\/MacOS\//.exec(args)?.[1];
	if (path && !/\s-/.test(path)) return line(basename(path)).slice(0, 60);
	const [first = "", next] = args.trim().split(/\s+/), program = basename(first).replace(/^-/, "");
	return line(INTERPRETER.test(program) && next && (SCRIPT.test(next) || PATH.test(next)) ? `${program} ${basename(next)}` : program).slice(0, 60);
}
const VM = /Virtualization\.VirtualMachine|OrbStack|com\.docker|Docker Desktop|qemu-system|vfkit|krunkit|limactl|colima|hyperkit/i;
const WORKTREE = /\.herdr\/worktrees\/([^/\s'"]+)\/([^/\s'"]+)/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The `n` processes with the most resident memory, each with its owner: the first of its cwd, its command line, then its ancestors' (8 at most) that names a worktree or a session's folder (not the home or the root). */
export function topMemory(table: readonly MemProc[], cwds: ReadonlyMap<number, string>, sessions: readonly KnownSession[], n: number, home: string): TopProc[] {
	const byPid = new Map(table.map((p) => [p.pid, p])), folders = sessions.filter((s) => s.cwd && s.cwd !== home && s.cwd !== "/").sort((a, b) => b.cwd.length - a.cwd.length);
	const ownerIn = (text: string | undefined): string | undefined => {
		if (!text) return undefined;
		const wt = WORKTREE.exec(text);
		if (wt) return `worktree ${line(wt[1]!)}/${line(wt[2]!)}`;
		const hit = folders.find((s) => new RegExp(`${escape(s.cwd)}(?=/|\\s|$)`).test(text));
		if (!hit) return undefined;
		const all = folders.filter((s) => s.cwd === hit.cwd).map((s) => `«${line(s.name).slice(0, 60)}»`);
		return `session ${all.slice(0, 2).join(" / ")}${all.length > 2 ? ` +${all.length - 2}` : ""}`;
	};
	return [...table].sort((a, b) => b.rssKb - a.rssKb).slice(0, n).map((p) => {
		let owner: string | undefined, at: MemProc | undefined = p;
		for (let hops = 0; at && owner === undefined && hops <= 8; hops++, at = at.ppid > 1 && at.ppid !== at.pid ? byPid.get(at.ppid) : undefined) owner = ownerIn(cwds.get(at.pid)) ?? ownerIn(at.args);
		return { pid: p.pid, rssKb: p.rssKb, name: procName(p.args), ...(owner ? { owner } : {}), vm: VM.test(p.args) };
	});
}

const size = (kb: number) => (kb >= 1024 * 1024 ? `${Math.round((kb / 1024 / 1024) * 10) / 10} GB` : `${Math.round(kb / 1024)} MB`);
/** The notice: since when, what holds red, the top processes (or why they were not read), and that sb ends nothing. */
export function redNoticeText(dev: RedLook, now: number, top: { procs: TopProc[]; at: number } | { error: string }, ramBytes?: number): string {
	const since = dev.levelSince ?? now, list = "error" in top ? [`Top memory: not read (${line(top.error).slice(0, 200)}).`] : [`Top memory now (resident size, one ps at ${clock(top.at, now)}):`, ...top.procs.map((p) => `- ${size(p.rssKb)} · pid ${p.pid} · ${p.name}${p.vm ? " · a container VM (OrbStack, Docker): the memory of the containers in it, not one program" : ""}${p.owner ? ` · ${p.owner}` : ""}`)];
	return [`capacity red-30m · this computer has been red for ${Math.floor((now - since) / 60_000)} min (since ${clock(since, now)}). ${redText(dev, ramBytes)}`, ...list, "sb stops nothing that runs: ask the main that owns a process, or the boss, before ending any of them."].join("\n");
}

export function createRedNotice(d: RedNoticeDeps) {
	const platform = d.platform ?? process.platform, file = join(d.dir, RED_NOTICE_FILE);
	let told = ((): number | undefined => { try { const v = JSON.parse(readFileSync(file, "utf8"))?.since; return typeof v === "number" ? v : undefined; } catch { return undefined; } })();
	let busy = false, tried: number | undefined, untold = false;
	const top = async (): Promise<{ procs: TopProc[]; at: number } | { error: string }> => {
		if (platform === "win32") return { error: "no process table on Windows" };
		try {
			const at = d.now(), table = await (d.procs ?? psMem)(), pids = [...table].sort((a, b) => b.rssKb - a.rssKb).slice(0, TOP).map((p) => p.pid);
			const cwds = await (d.cwds ?? lsofCwds)(pids).catch(() => new Map<number, string>()); // the owners from command lines alone
			return { procs: topMemory(table, cwds, d.sessions(), TOP, d.home ?? process.env.HOME ?? ""), at };
		} catch (error) { return { error: (error as Error).message || String(error) }; }
	};
	return {
		/** One look at the device row the capacity look wrote. Never rejects. */
		async look(dev: RedLook): Promise<void> {
			if (busy) return;
			busy = true;
			try {
				const now = d.now();
				if (dev.pressure === undefined) return; // unknown ends no episode
				if (dev.pressure !== "red") {
					if (told !== undefined) (rmSync(file, { force: true }), d.log("capacity-red-cleared", { level: dev.pressure }));
					(told = undefined), (tried = undefined), (untold = false);
					return;
				}
				if (told !== undefined || dev.levelSince === undefined || now - dev.levelSince < RED_NOTICE_MS || (tried !== undefined && now - tried < RETRY_MS)) return;
				const minutes = Math.floor((now - dev.levelSince) / 60_000);
				if (!d.head()) return void (!untold && ((untold = true), d.log("capacity-red-untold", { minutes, why: "no head tower" })));
				tried = now;
				const list = await top(), ok = await d.tellHead(redNoticeText(dev, d.now(), list, d.ramBytes), `capacity:red-held:${dev.levelSince}`).catch(() => false);
				d.log(ok ? "capacity-red-told" : "capacity-red-untold", { minutes, ...("error" in list ? { ps: "failed" } : { procs: list.procs.length }) });
				if (!ok) return;
				told = dev.levelSince; // told before the record: a record that cannot be written repeats no notice in this run (redwatch-F002)
				try { writeJson(d.dir, RED_NOTICE_FILE, { v: 1, since: dev.levelSince, at: now }); } catch (error) { d.log("capacity-red-error", { text: String((error as Error).message).slice(0, 200) }); }
			} catch (error) {
				d.log("capacity-red-error", { text: String((error as Error).message).slice(0, 200) });
			} finally { busy = false; }
		},
	};
}

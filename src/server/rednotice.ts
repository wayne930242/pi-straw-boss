import { readFileSync, rmSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { execFileExe } from "../exe.mjs";
import { clock, type DeviceCap, writeJson } from "../capacity.ts";
import { readCwds } from "../procs/cwd.ts";
import { redText } from "../redwhy.ts";
import { line } from "../safetext.ts";
import { awakeBetween, type Slept } from "./awake.ts";

// The head tower's notice of a long red (boss 2026-12-09: 「紅燈超過30分鐘就通知 head tower，列出吃記憶體的程式」). On 12-09 the Mac stayed red 54 minutes on swap growth while an e2e Next server (3.2 GB) and an
// OrbStack stack (5.8 GB) held the memory, and nobody was told which. Once a red has held `RED_NOTICE_MS` on this device, the capacity look hands its row here; one notice goes to the head tower with what holds
// red (redwhy.ts) and the processes with the most resident memory, each with its owner when one can be told: a worktree (`.herdr/worktrees/<repo>/<branch>`) or a live session's folder, found in the
// process's cwd or in its own or an ancestor's command line. A container VM shows as one process; the notice says so. Once per red episode: the mark in `_red-notice.json` stays until a known level that is not
// red, so a restart or a lost `levelSince` repeats nothing. The look runs beside the capacity look, never awaited by it: one `ps` and one cwd read of the top processes per notice, each bounded by a deadline,
// none while no head tower is up, and a notice nobody took is tried again after `RETRY_MS`. Nothing here returns a command line: a process is named by its program (and an interpreter's script) only.
// The 30 minutes are awake time (docs/specs/2026-12-09-load-allocation.md Q6): the red's wall time less the spans the capacity watch saw the computer asleep (awake.ts), its list in memory, so a
// `_slept.json` that did not write (ENOSPC) or does not read counts no sleep as awake (RV-W2-F003).

export const RED_NOTICE_MS = 30 * 60_000, RETRY_MS = 10 * 60_000, TOP = 8, RED_NOTICE_FILE = "_red-notice.json";
/** One row of the process table: resident size in KB, `comm`, and the command line. `comm` is argv[0] or a title the process set (`exec -a`, `process.title`; Linux: a settable 15-char task name), so it
 * may hold a secret: it names the program only as a path to a file that exists (`fileExes`, redwatch-F003). The command line is read only for its first word, an interpreter's script, and the owner. */
export interface MemProc { pid: number; ppid: number; rssKb: number; comm: string; args: string }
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
	/** The rows whose `comm` is an absolute path to a file, by pid (default `fileExes`). */
	exes?(rows: readonly MemProc[]): Promise<Map<number, string>>;
	ramBytes?: number;
	home?: string;
	platform?: NodeJS.Platform;
}
export type RedLook = Partial<Pick<DeviceCap, "pressure" | "redTrialStart" | "levelSince" | "load1" | "cores" | "busyPct" | "memPct" | "swapGrowPct" | "psiFull60">>;

// A `comm` column that is not the last is cut to its header's width (16 by default), so its header is a long run of `C`: that one header line marks the column, padded in bytes, so the output is read as
// latin1 (one char per byte) and each field decoded from UTF-8 after the cut. A path longer than `COMM_WIDTH` is cut, never mixed with the arguments after it.
const COMM_WIDTH = 1024, ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*?)\s*$/, NUMS = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+$/;
const utf8 = (latin1: string) => Buffer.from(latin1, "latin1").toString("utf8");
/** The rows of the table under its `C` header; without that header (a `ps` that printed none), the command line alone. A row that does not parse is dropped. */
export function parseMem(text: string): MemProc[] {
	const lines = text.split("\n"), head = lines.findIndex((l) => /^\s*C+\s*$/.test(l));
	if (head < 0) return lines.flatMap((l) => ((m) => (m ? [{ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), comm: "", args: utf8(m[4]!) }] : []))(ROW.exec(l)));
	const from = lines[head]!.indexOf("C"), to = lines[head]!.lastIndexOf("C") + 1;
	return lines.flatMap((l, i) => {
		const m = i === head ? null : NUMS.exec(l.slice(0, from));
		return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), comm: utf8(l.slice(from, to)).trimEnd(), args: utf8(l.slice(to)).trim() }] : [];
	});
}
export const psMem = () => new Promise<MemProc[]>((resolve, reject) => void execFileExe("ps", ["-A", "-o", `pid=,ppid=,rss=,comm=${"C".repeat(COMM_WIDTH)},args=`], { encoding: "latin1", maxBuffer: 1 << 26, deadline: 5000, env: { ...process.env, LC_ALL: "C" } }, (error, out) => (error && !out ? reject(error) : resolve(parseMem(String(out))))));
const lsofCwds = async (pids: readonly number[]) => new Map([...(await readCwds(pids))].map(([pid, c]) => [pid, c.path] as const));

const INTERPRETER = /^(?:node|bun|deno|tsx|python[\d.]*|ruby|perl)$/, SCRIPT = /^[\w.@+-]+\.(?:[cm]?[jt]s|py|rb|pl)$/, PATH = /^[\w.@+~-]*\/[\w./@+~-]*[\w.+~-]$/;
const WORD = /^[\w.@+-]+$/, BUNDLE = /([^/]+)\.(?:app|xpc)\/Contents\/MacOS\/[^/]+$/;
/** The `comm` of each row that is an absolute path to a file that exists: only such a path names a program, as a title or `exec -a` string shaped like a path is no file (redwatch-F003). One stat each. */
export async function fileExes(rows: readonly MemProc[]): Promise<Map<number, string>> {
	const found = await Promise.all(rows.map(async (p) => (p.comm.startsWith("/") && (await stat(p.comm).then((s) => s.isFile(), () => false)) ? [[p.pid, p.comm] as const] : [])));
	return new Map(found.flat());
}
/** The program of a process: a macOS bundle's name from its executable path (`exe`: a `comm` checked by `fileExes`, else ""), an interpreter with its script's file name, a process title's first word, else
 * the executable's file name. Never an argument (command lines carry passwords and tokens): of the command line only its first word and an interpreter's script (a file name or plain path, no `:`, `=`,
 * quote or space) are read, and a bundle among its arguments names nothing (redwatch-F001). Without `exe`, the command line's first word alone. */
export function procName(exe: string, args: string): string {
	const bundle = BUNDLE.exec(exe)?.[1], [first = "", next] = args.trim().split(/\s+/), argv0 = basename(first).replace(/^-/, "");
	const program = bundle ?? (basename(exe).replace(/^-/, "") || argv0), script = next && (SCRIPT.test(next) || PATH.test(next)) ? basename(next) : undefined;
	// An interpreter as the command line names it (`python3`, not the framework's `Python` bundle); a title a program set for itself (`next-server` under node) when its first word is a plain word.
	const name = INTERPRETER.test(argv0) ? (script ? `${argv0} ${script}` : argv0) : INTERPRETER.test(program) && script ? `${program} ${script}` : (bundle ?? (argv0 !== program && WORD.test(argv0) ? argv0 : program));
	return line(name).slice(0, 60);
}
const VM = /Virtualization\.VirtualMachine|OrbStack|com\.docker|Docker Desktop|qemu-system|vfkit|krunkit|limactl|colima|hyperkit/i;
const WORKTREE = /\.herdr\/worktrees\/([^/\s'"]+)\/([^/\s'"]+)/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The `n` processes with the most resident memory, each with its owner: the first of its cwd, its command line, then its ancestors' (8 at most) that names a worktree or a session's folder (not the home or the root). */
export function topMemory(table: readonly MemProc[], cwds: ReadonlyMap<number, string>, exes: ReadonlyMap<number, string>, sessions: readonly KnownSession[], n: number, home: string): TopProc[] {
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
		return { pid: p.pid, rssKb: p.rssKb, name: procName(exes.get(p.pid) ?? "", p.args), ...(owner ? { owner } : {}), vm: VM.test(p.args) };
	});
}

const size = (kb: number) => (kb >= 1024 * 1024 ? `${Math.round((kb / 1024 / 1024) * 10) / 10} GB` : `${Math.round(kb / 1024)} MB`);
/** The notice: since when (in awake minutes, with the asleep ones when there are any), what holds red, the top processes (or why they were not read), and that sb ends nothing. */
export function redNoticeText(dev: RedLook, now: number, top: { procs: TopProc[]; at: number } | { error: string }, ramBytes?: number, awakeMs?: number): string {
	const since = dev.levelSince ?? now, awake = awakeMs ?? now - since, asleep = Math.floor((now - since - awake) / 60_000), list = "error" in top ? [`Top memory: not read (${line(top.error).slice(0, 200)}).`] : [`Top memory now (resident size, one ps at ${clock(top.at, now)}):`, ...top.procs.map((p) => `- ${size(p.rssKb)} · pid ${p.pid} · ${p.name}${p.vm ? " · a container VM (OrbStack, Docker): the memory of the containers in it, not one program" : ""}${p.owner ? ` · ${p.owner}` : ""}`)];
	return [`capacity red-30m · this computer has been red for ${Math.floor(awake / 60_000)} min${asleep >= 1 ? " awake" : ""} (since ${clock(since, now)}${asleep >= 1 ? `; asleep ${asleep} min of it` : ""}). ${redText(dev, ramBytes, now)}`, ...list, "sb stops nothing that runs: ask the main that owns a process, or the boss, before ending any of them."].join("\n");
}

export function createRedNotice(d: RedNoticeDeps) {
	const platform = d.platform ?? process.platform, file = join(d.dir, RED_NOTICE_FILE);
	let told = ((): number | undefined => { try { const v = JSON.parse(readFileSync(file, "utf8"))?.since; return typeof v === "number" ? v : undefined; } catch { return undefined; } })();
	let busy = false, tried: number | undefined, untold = false;
	const top = async (): Promise<{ procs: TopProc[]; at: number } | { error: string }> => {
		if (platform === "win32") return { error: "no process table on Windows" };
		try {
			const at = d.now(), table = await (d.procs ?? psMem)(), rows = [...table].sort((a, b) => b.rssKb - a.rssKb).slice(0, TOP), pids = rows.map((p) => p.pid);
			const cwds = await (d.cwds ?? lsofCwds)(pids).catch(() => new Map<number, string>()); // the owners from command lines alone
			const exes = await (d.exes ?? fileExes)(rows).catch(() => new Map<number, string>()); // the names from first words alone
			return { procs: topMemory(table, cwds, exes, d.sessions(), TOP, d.home ?? process.env.HOME ?? ""), at };
		} catch (error) { return { error: (error as Error).message || String(error) }; }
	};
	return {
		/** One look at the device row the capacity look wrote, with the spans that look's watch saw asleep (`watch.slept()`). Never rejects. */
		async look(dev: RedLook, slept: readonly Slept[]): Promise<void> {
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
				const awake = awakeBetween(slept, dev.levelSince, now), minutes = Math.floor(awake / 60_000);
				if (awake < RED_NOTICE_MS) return;
				if (!d.head()) return void (!untold && ((untold = true), d.log("capacity-red-untold", { minutes, why: "no head tower" })));
				tried = now;
				const list = await top(), ok = await d.tellHead(redNoticeText(dev, d.now(), list, d.ramBytes, awake), `capacity:red-held:${dev.levelSince}`).catch(() => false);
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

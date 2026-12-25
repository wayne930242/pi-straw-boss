import { readFileSync, readlinkSync } from "node:fs";
import { basename } from "node:path";
import { execFileExe } from "../exe.mjs";

// The process table of the account: what `ps` tells about each process, and the relations the reaper decides on. A process is known by (pid, start time), never by pid alone: a pid is reused.
// Nothing here reads or returns a command line or an environment; `comm` is the program's name only (on Linux, where it is a thread name a program may set for itself, `exe` names the program).

import type { Proc } from "./proc.ts";
export * from "./proc.ts";

export const PS_ARGS = ["-A", "-o", "pid=,ppid=,pgid=,uid=,stat=,rss=,lstart=,time=,comm="];
/** The rss column may be missing (a row in the form before it was asked for): the start time, which begins with a weekday's name, tells. */
const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(?:(\d+)\s+)?(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(\S+)\s+(.+?)\s*$/;

/** `[d-][hh:]mm:ss[.cc]` (Linux, macOS) as seconds. */
export function cpuSeconds(text: string): number | undefined {
	const m = /^(?:(\d+)-)?(\d+(?::\d+)*)(\.\d+)?$/.exec(text);
	if (!m) return undefined;
	const parts = m[2]!.split(":").map(Number);
	if (parts.length > 3) return undefined;
	const clock = parts.reduce((total, part) => total * 60 + part, 0);
	return Number(m[1] ?? 0) * 86400 + clock + Number(m[3] ?? 0);
}

/** The rows of `ps -A -o pid=,ppid=,pgid=,uid=,stat=,rss=,lstart=,time=,comm=`; a line that does not parse is dropped. */
export function parsePs(text: string): Proc[] {
	const table: Proc[] = [];
	for (const line of text.split("\n")) {
		const m = ROW.exec(line);
		const cpu = m ? cpuSeconds(m[8]!) : undefined;
		if (!m || cpu === undefined) continue;
		table.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), uid: Number(m[4]), started: m[7]!, cpu, ...(m[6] ? { rssKb: Number(m[6]) } : {}), comm: m[9]!, zombie: m[5]!.startsWith("Z"), ...(m[5]!.includes("s") ? { session: true as const } : {}) });
	}
	return table;
}

/** Runs a program and gives its output; a program that exits non-zero still gives what it printed (lsof does when a pid is gone), one that prints nothing and fails throws. */
export type Run = (file: string, args: string[]) => Promise<string>;
export const run: Run = (file, args) => new Promise((resolve, reject) => {
	execFileExe(file, args, { encoding: "utf8", maxBuffer: 1 << 26, deadline: 15_000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (error, stdout) => (error && !stdout ? reject(error) : resolve(stdout)));
});

/** The file name behind a `/proc/<pid>/exe` link (a replaced file reads ` (deleted)`); undefined for a name with a control character, which no output may carry. */
export function exeName(link: string): string | undefined {
	const name = basename(link.endsWith(" (deleted)") ? link.slice(0, -" (deleted)".length) : link);
	return name && !/[\u0000-\u001f\u007f-\u009f]/.test(name) ? name : undefined;
}

const procText = (path: string) => readFileSync(path, "utf8");
/** The rows with their `birth`: field 22 of `/proc/<pid>/stat` (the start in clock ticks since the boot), counted from the last `)`, since the program name before it may hold spaces and parentheses. A row whose stat cannot be read stays as it is. */
function withBirth(table: readonly Proc[], proc: (path: string) => string): Proc[] {
	let boot: string;
	try {
		boot = proc("/proc/sys/kernel/random/boot_id").trim();
	} catch {
		return [...table];
	}
	return table.map((p) => {
		try {
			const stat = proc(`/proc/${p.pid}/stat`), tick = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
			return boot && tick && /^\d+$/.test(tick) ? { ...p, birth: `${boot}:${tick}` } : p;
		} catch {
			return p; // it ended since `ps` listed it
		}
	});
}

/** The account's own processes, now (`all`: every account's, which the kill sequence reads so a group with a foreign member is not signalled whole). Undefined on a platform without `ps`; a failed `ps` throws (the caller must not decide on a table it did not get). */
export async function readTable(ask: Run = run, { uid = process.getuid?.(), platform = process.platform, all = false, proc = procText }: { uid?: number; platform?: NodeJS.Platform; all?: boolean; /** Reads a file of /proc. */ proc?: (path: string) => string } = {}): Promise<Proc[] | undefined> {
	if (platform === "win32") return undefined;
	const table = parsePs(await ask("ps", PS_ARGS)).filter((p) => all || uid === undefined || p.uid === uid);
	return platform === "linux" ? withBirth(table, proc) : table;
}

/** The row with its `exe` on Linux, for a process whose name is about to be shown (the removal guard's refusal, a kill report's `left`). Lazy on purpose: the 10 s tick reads the table for owners and never shows a name, so it must not pay a `readlink` per row. Only the account's own live rows are looked up; a link that cannot be read (gone, EACCES) leaves the row as it is, and this never throws. */
export function named(p: Proc, { uid = process.getuid?.(), platform = process.platform, readlink = (pid: number) => readlinkSync(`/proc/${pid}/exe`) }: { uid?: number; platform?: NodeJS.Platform; readlink?: (pid: number) => string } = {}): Proc {
	if (platform !== "linux" || p.zombie || uid === undefined || p.uid !== uid) return p;
	try {
		const exe = exeName(readlink(p.pid));
		return exe ? { ...p, exe } : p;
	} catch { /* gone, or not readable: comm stands */ }
	return p;
}

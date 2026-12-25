import { basename } from "node:path";

export interface Proc {
	pid: number;
	ppid: number;
	pgid: number;
	uid: number;
	/** `ps` lstart text in the C locale and UTC, the same text `startOf` (src/startof.ts) returns, so records from both compare. */
	started: string;
	/** Linux only, set by `readTable`: `<boot id>:<start tick>`, the kernel's own start time. There `ps` makes `started` from a boot time that moves when the wall clock is corrected (WSL2, every minute or so), so the text of a live process changes; this does not. Absent where it cannot be read. */
	birth?: string;
	/** Cpu time used so far, in seconds. */
	cpu: number;
	/** Resident memory in KB (`ps` rss); absent in a row read without it. */
	rssKb?: number;
	/** The program as `ps` names it (a path on macOS; on Linux the thread name); `programOf` for display. */
	comm: string;
	/** Linux only, set by `named` (not by `readTable`): the file name of the program, from the link `/proc/<pid>/exe`. There `comm` is the name of the main thread, which a program may set for itself (node 24 sets "MainThread"), so `programOf` prefers this. Absent where the link cannot be read (another account's process, a kernel thread, a zombie). */
	exe?: string;
	zombie: boolean;
	/** It leads a session of its own (`s` in `ps` stat); absent otherwise. */
	session?: true;
}
/** A process as a record keeps it: its pid and the start time (on Linux also the birth) that tells it from the next holder of the number. */
export interface Ref { pid: number; started: string; birth?: string }

export const refOf = (p: Proc): Ref => ({ pid: p.pid, started: p.started, ...(p.birth ? { birth: p.birth } : {}) });
/** The birth decides where both have one; a side without it (a record of an older version, a stat that could not be read) is compared by the start time text. */
export const sameProc = (a: Ref, b: Ref) => a.pid === b.pid && (a.birth && b.birth ? a.birth === b.birth : a.started === b.started);
export const baseName = (comm: string) => (comm.includes("/") ? basename(comm) : comm);
/** The name to show for a process: its executable's file name where Linux tells it, else `comm`. Rules that name a program (shells, herdr, systemd) read `comm`, which a program's own name for itself never replaces. */
export const programOf = (p: Pick<Proc, "comm" | "exe">) => p.exe ?? baseName(p.comm);

/** Whether the parent is the init process or a subreaper (the user's `systemd --user` on Linux): the process lost its starter. A parent the table does not list is another account's, not a dead one. */
export const isOrphan = (p: Proc, reapers: readonly number[]) => p.ppid === 1 || reapers.includes(p.ppid);

/** Everything below `roots` by parent links, once each, without the roots themselves. */
export function descendants(table: readonly Proc[], roots: readonly number[]): Proc[] {
	const kids = new Map<number, Proc[]>();
	for (const p of table) if (p.pid !== p.ppid) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
	const skip = new Set(roots), seen = new Set<number>(), out: Proc[] = [];
	const walk = (pid: number) => {
		for (const kid of kids.get(pid) ?? []) {
			if (seen.has(kid.pid)) continue;
			seen.add(kid.pid);
			if (!skip.has(kid.pid)) out.push(kid);
			walk(kid.pid);
		}
	};
	for (const root of roots) walk(root);
	return out;
}

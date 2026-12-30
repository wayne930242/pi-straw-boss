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
	/** It ran, or waited for the machine, when the table was read: for a CPU (`R` in `ps` stat), or for the disk or memory (`U` on macOS, `D` on Linux); absent otherwise. */
	running?: true;
	/** It leads a session of its own (`s` in `ps` stat); absent otherwise. */
	session?: true;
}
/** A process as a record keeps it: its pid and the start time (on Linux also the birth) that tells it from the next holder of the number. */
export interface Ref { pid: number; started: string; birth?: string }

export const refOf = (p: Proc): Ref => ({ pid: p.pid, started: p.started, ...(p.birth ? { birth: p.birth } : {}) });
/** What tells the holder of a pid from the next one: the start time text, and on Linux the birth, `<boot id>:<start tick>`. */
export interface Began { started?: string | undefined; birth?: string | undefined }
/** The birth as a record keeps it that an older version may write again with another pid in it, its unknown fields copied (`{ ...record, pid }`): it names its pid, and says nothing of another. */
export const bornAs = (pid: number, birth: string | undefined): { born?: string } => (birth ? { born: `${pid}/${birth}` } : {});
/** What `bornAs` kept, when it is of the pid the record names now. */
export const bornOf = (r: { pid: number; born?: unknown }): { birth?: string } => (typeof r.born === "string" && r.born.startsWith(`${r.pid}/`) ? { birth: r.born.slice(`${r.pid}/`.length) } : {});

/** Whether two readings are of one process, their pids being equal. The birth decides where both have one, else the start time text; undefined when neither can be compared. */
export const sameBegan = (a: Began, b: Began): boolean | undefined => (a.birth && b.birth ? a.birth === b.birth : a.started && b.started ? a.started === b.started : undefined);
/** `sameBegan` for two rows or records that both have a start time. */
export const sameProc = (a: Ref, b: Ref) => a.pid === b.pid && sameBegan(a, b) === true;
/** What tells the processes of one pid apart, as a part of a map's key, among the rows of one reader. */
export const identOf = (p: Pick<Proc, "started" | "birth">) => p.birth ?? p.started;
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

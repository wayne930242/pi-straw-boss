import { readFileSync } from "node:fs";

// When a process started, told in a way the wall clock cannot move. Linux only: `ps` makes `lstart` from a boot time that is corrected with the wall clock (WSL2, every minute or so), so the start time text of a live process
// changes by seconds and drifts on; the start tick of /proc/<pid>/stat does not. A record keeps the text as before (an older version reads it) and the birth beside it. proc.ts `sameBegan` compares the two readings, startof.ts a record with the process there now.

/** Reads a file of /proc. */
export type ReadProc = (path: string) => string;
const read: ReadProc = (path) => readFileSync(path, "utf8");

/** The id of this boot: ticks of two boots do not compare. */
export function bootId(proc: ReadProc = read): string | undefined {
	try {
		return proc("/proc/sys/kernel/random/boot_id").trim() || undefined;
	} catch {
		return undefined;
	}
}
/** The birth of a pid in the boot `boot`: field 22 of its stat, counted from the last `)`, since the program name before it may hold spaces and parentheses. Undefined when the process is gone or its stat cannot be read. */
export function birthIn(boot: string | undefined, pid: number, proc: ReadProc = read): string | undefined {
	if (!boot) return undefined;
	try {
		const stat = proc(`/proc/${pid}/stat`), tick = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
		return tick && /^\d+$/.test(tick) ? `${boot}:${tick}` : undefined;
	} catch {
		return undefined;
	}
}
let boot: string | undefined;
/** The birth of a process now: two small files of /proc, no `ps`. Undefined off Linux, and where it cannot be read. */
export const birthOf = (pid: number): string | undefined => (process.platform === "linux" && Number.isSafeInteger(pid) && pid > 0 ? birthIn((boot ??= bootId()), pid) : undefined);

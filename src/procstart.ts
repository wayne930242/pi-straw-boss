// The text a process's start is recorded as, and how two such texts compare. There are three forms:
// - Linux: `linux:<boot id>:<start ticks>`, from the kernel (/proc/<pid>/stat field 22, /proc/sys/kernel/random/boot_id). Neither part moves when the system clock is set.
// - macOS: the `ps -o lstart=` text in the C locale and UTC. Linux wrote it too before, and still does where /proc does not tell the boot id.
// - Windows: an ISO time (startof.ts).
// On Linux `ps` computes `lstart` as the boot time by the wall clock (`btime` in /proc/stat) plus the ticks, so a clock that is stepped changes that text for every running process:
// as an identity it made each of them look like another process.

const TOKEN = /^linux:([0-9a-f-]{36}):(\d+)$/, LSTART = /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;
/** The unit of the start ticks (USER_HZ), 100 on every architecture Node runs on. Only a time is computed with it, never an identity. */
const TICKS_PER_SECOND = 100;
/** How long a read of the boot time is used again: a table of rows asks for it once, not once per row. */
const BOOT_TIME_TTL_MS = 1000;

/** Whether a start text is the Linux one, which is no time that `Date.parse` or a person can read (`startMs`). */
export const isTicks = (text: string) => TOKEN.test(text);
/** Field 22 (starttime) of a `/proc/<pid>/stat` text. The second field is the program's name in parentheses and may hold spaces, newlines, and parentheses, so the fields are counted from the last `)`. */
export function startTicks(stat: string): string | undefined {
	const ticks = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19];
	return stat.includes(")") && ticks !== undefined && /^\d+$/.test(ticks) ? ticks : undefined;
}

export interface LinuxFiles { read: (path: string) => string; mono?: () => number }
export function linuxStarts({ read, mono = () => performance.now() }: LinuxFiles) {
	let id: string | undefined, booted: { at: number; ms: number } | undefined;
	/** The id of this boot; undefined where /proc does not tell it (then `ps` stands). It cannot change while this process runs, so it is read until it is known. */
	const boot = (): string | undefined => {
		if (id === undefined) {
			try {
				const text = read("/proc/sys/kernel/random/boot_id").trim();
				if (TOKEN.test(`linux:${text}:0`)) id = text;
			} catch { /* no such /proc */ }
		}
		return id;
	};
	/** The start of a pid; undefined when no process has it now. Any other failure throws: a row that cannot be read is not a process that ended. */
	const start = (pid: number): string | undefined => {
		let stat: string;
		try {
			stat = read(`/proc/${pid}/stat`);
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (code === "ENOENT" || code === "ESRCH") return undefined;
			throw error;
		}
		const ticks = startTicks(stat), of = boot();
		if (ticks === undefined || of === undefined) throw new Error(`/proc/${pid}/stat does not tell a start time`);
		return `linux:${of}:${ticks}`;
	};
	/** The boot time by the clock as it is set now. A read that fails is not kept, and the last one that was told stands: a record that says `lstart` must not read as another process for it. */
	const bootMs = (): number => {
		const at = mono();
		if (!booted || at - booted.at >= BOOT_TIME_TTL_MS) {
			let ms = NaN;
			try { ms = Number(/^btime (\d+)$/m.exec(read("/proc/stat"))?.[1] ?? NaN) * 1000; } catch { /* not told */ }
			if (!Number.isNaN(ms)) booted = { at, ms };
		}
		return booted?.ms ?? NaN;
	};
	/** A start text as an instant by the clock as it is set now, for an age or an order, never for an identity; NaN for a text that tells none (one of another boot). */
	const startMs = (text: string): number => {
		const token = TOKEN.exec(text);
		if (token) return token[1] === boot() ? bootMs() + (Number(token[2]) * 1000) / TICKS_PER_SECOND : NaN;
		return Date.parse(/Z$/.test(text) ? text : `${text} UTC`); // `ps` prints UTC and carries no zone; the ISO text carries its own
	};
	/**
	 * Whether two start texts of one pid name the same process. Equal texts do. A record from before the Linux form (or a session that still runs that older code) says `lstart` where this process reads ticks:
	 * those two agree when the ticks, by the clock as it is set now, fall on that second or one beside it. So a live process is not taken for another one because sb was updated.
	 */
	const sameStart = (a: string | undefined, b: string | undefined): boolean => {
		if (a === b) return true;
		if (a === undefined || b === undefined || isTicks(a) === isTicks(b)) return false;
		const [ticks, old] = isTicks(a) ? [a, b] : [b, a];
		return LSTART.test(old) && Math.abs(Math.floor(startMs(ticks) / 1000) - startMs(old) / 1000) <= 1;
	};
	return { boot, start, startMs, sameStart };
}
export type LinuxStarts = ReturnType<typeof linuxStarts>;
let readProc = (path: string): string => { throw new Error(`${path}: nothing reads /proc here (procread.ts)`); };
/** Gives this module the disk. Only procread.ts calls it: the rule modules that compare starts (procs/proc.ts, procs/guard.ts) import no IO, and whoever has a start to compare got it through procread.ts. */
export const readProcWith = (read: typeof readProc) => { readProc = read; };
/** This machine's: import it from procread.ts. `startMs` and `sameStart` take the texts of every platform. */
export const linux = linuxStarts({ read: (path) => readProc(path) });
export const { startMs, sameStart } = linux;

// An sb from before the Linux form runs beside this one until its sessions are reloaded: a server that waits for a train to end, a session, or an older package a person went back to. It compares its own `lstart` with
// `===`, so the new text would read to it as another process: a live owner as ended, a lock as free. What it reads therefore says `started` as it knows it, and a file keeps the ticks beside it, in `start`.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A start text as an older sb reads it for the same process: the `lstart` that `ps` prints now for the ticks of this boot; any other text as it is. */
export function olderStart(text: string): string {
	const at = isTicks(text) ? new Date(startMs(text)) : undefined;
	if (!at || Number.isNaN(at.getTime())) return text;
	return `${DAYS[at.getUTCDay()]} ${MONTHS[at.getUTCMonth()]} ${String(at.getUTCDate()).padStart(2)} ${at.toISOString().slice(11, 19)} ${at.getUTCFullYear()}`;
}
/**
 * A `JSON.stringify` replacer for a file an older sb reads too: each `started` in ticks is written as its `lstart`, with the ticks in `start`. They name the `lstart` they were written with, so an older sb that copies
 * the record and sets its own `started` leaves no ticks of another process behind that count.
 */
export function storedStart(_key: string, value: unknown): unknown {
	const { started } = (value ?? {}) as { started?: unknown };
	if (typeof started !== "string" || !isTicks(started)) return value;
	const lstart = olderStart(started);
	return { ...(value as object), started: lstart, start: { ticks: started, lstart } };
}
/** The `JSON.parse` reviver for such a file: the ticks are `started` again. A record without them (an older sb wrote it) stays as it is, for `sameStart`. */
export function knownStart(_key: string, value: unknown): unknown {
	if (typeof value !== "object" || value === null || !("start" in value) || !("started" in value)) return value;
	const { start, ...rest } = value, { ticks, lstart } = (start ?? {}) as { ticks?: unknown; lstart?: unknown };
	return typeof ticks === "string" && isTicks(ticks) && lstart === rest.started ? { ...rest, started: ticks } : value;
}

/** `rows` of a `ps` table with the start each process is known by: on Linux the kernel's, the same text `startOf` gives for the pid; elsewhere the row's own. A row whose process ended meanwhile is dropped. */
export function withStarts<T extends { pid: number; started?: string }>(rows: readonly T[], platform: NodeJS.Platform = process.platform, starts: Pick<LinuxStarts, "boot" | "start"> = linux): T[] {
	if (platform !== "linux" || starts.boot() === undefined) return [...rows];
	return rows.flatMap((row) => {
		const started = starts.start(row.pid);
		return started === undefined ? [] : [{ ...row, started }];
	});
}

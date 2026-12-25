import { execFile } from "node:child_process";
import { execFileExe, execFileSyncExe } from "./exe.mjs";
import { birthOf } from "./procs/birth.ts";
import { type Began, sameBegan } from "./procs/proc.ts";
import { POWERSHELL_FLAGS, PROGRESS_OFF, START_OF_PS } from "./server/acl.ts";
import { powershellEnv, powershellPath, system32 } from "./winpath.ts";

// A process's start time, which tells a PID another process now holds from the process that wrote a record (remote.ts `runs`, the GUI and link records).

/** How long one read of a start time may take before its PowerShell is ended (a caller that waits for a read waits no longer than this). */
export const READ_MS = 15_000;
const OTHERS_MS = 10 * 60_000, FIRST_FAIL_MS = 5000, MAX_FAIL_MS = 60_000, OWN_RETRY_MS = [1000, 2000, 4000, 8000, 15_000];
/**
 * The command that tells a Windows process's start time as stable text (UTC, ISO 8601, milliseconds); `windowsHide` keeps its console off the desktop.
 * `Win32_Process.CreationDate` answers for a service or an elevated process, whose `Get-Process` StartTime needs elevation. It is read through `[wmisearcher]` (`StartOf`), not `Get-CimInstance`: the first
 * module cmdlet of a fresh PowerShell costs 41 to 48 s on a cold runner (todo #132).
 */
export const startCommand = (pid: number, timeout = READ_MS, env: NodeJS.ProcessEnv = process.env) => ({
	file: powershellPath(env),
	args: [...POWERSHELL_FLAGS, "-Command", `${PROGRESS_OFF}; $ErrorActionPreference='Stop'; ${START_OF_PS}; StartOf ${pid}`],
	// By absolute path and from System32: a bare name is looked for in the current folder first, which is a project (nodejs/node#46264).
	options: { encoding: "utf8" as const, timeout, windowsHide: true, cwd: system32(env), env: powershellEnv(env) },
});
const ISO_START = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
type Launch = (file: string, args: string[], options: ReturnType<typeof startCommand>["options"], done: (error: Error | null, stdout: string) => void) => unknown;
type Unrefable = { unref?: () => void };
/** `execFile` whose child, pipes, and timeout timer never hold this process open: a read still pending when pi exits is dropped with it. */
export const spawnQuietly: Launch = (file, args, { timeout, ...options }, done) => {
	const child = execFile(file, args, options, (error, stdout) => done(error, String(stdout)));
	const timer = setTimeout(() => child.kill(), timeout);
	timer.unref();
	child.once("exit", () => clearTimeout(timer));
	for (const handle of [child, child.stdin, child.stdout, child.stderr] as Unrefable[]) handle?.unref?.();
	return child;
};
const laterBy = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref());

/**
 * Process start times. On macOS and Linux `ps` answers at once, in the C locale and UTC (so two pi processes with other LANG or TZ write and read the same text).
 * Windows has no `ps`: one PowerShell call took 2 to 3 s, and the CIM query 3.5 to 4 s (5 s and more under load) in a Windows 11 ARM VM, so there the answer comes from a cache that a background call fills, and nothing waits on PowerShell. `startOf`
 * is undefined until the answer is in (callers already treat undefined as "cannot be told"); `startedLater` is the same answer as a promise, for a caller that
 * wrote a record meanwhile and writes it again when it arrives. This process's own start time is kept for its life and read patiently (a long timeout, retried with
 * a growing wait, because session start is when the machine is busiest); another PID's answer is kept for ten minutes, a failed one for 5 s, then 10 s, 20 s, up to 60 s
 * while it keeps failing (a PID that PowerShell cannot answer for is not asked every few seconds). A PID known to be dead is forgotten (`forget`).
 */
const PS_ENV = () => ({ ...process.env, LC_ALL: "C", TZ: "UTC" });
/** `ps -o lstart=` without blocking: the sb server reads start times on its main thread (S5 of docs/specs/2026-12-03-priority-load.md). A failed or empty read is undefined. */
const psLater = (pid: number) => new Promise<string | undefined>((done) => {
	try {
		execFileExe("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", deadline: 2000, env: PS_ENV() }, (error, stdout) => done(error ? undefined : String(stdout).trim() || undefined));
	} catch {
		done(undefined);
	}
});
export function createStartOf({ platform = process.platform, ps = (pid: number) => String(execFileSyncExe("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], env: PS_ENV() })), psAsync = psLater, launch = spawnQuietly, now = Date.now, wait = laterBy } = {}) {
	const known = new Map<number, { value: string | undefined; at: number; fails: number }>(), asking = new Map<number, Promise<string | undefined>>();
	const valid = (pid: number) => Number.isSafeInteger(pid) && pid > 0;
	const failedFor = (pid: number, fails: number) => (pid === process.pid ? MAX_FAIL_MS : Math.min(FIRST_FAIL_MS * 2 ** (fails - 1), MAX_FAIL_MS));
	const fresh = (pid: number) => {
		const seen = known.get(pid);
		return seen && now() - seen.at < (seen.value === undefined ? failedFor(pid, seen.fails) : pid === process.pid ? Infinity : OTHERS_MS) ? seen : undefined;
	};
	const once = (pid: number, timeout: number) => new Promise<string | undefined>((done) => {
		try {
			const { file, args, options } = startCommand(pid, timeout);
			launch(file, args, options, (error, stdout) => done(error ? undefined : ISO_START.test(String(stdout).trim()) ? String(stdout).trim() : undefined));
		} catch {
			done(undefined);
		}
	});
	const read = async (pid: number) => {
		if (pid !== process.pid) return once(pid, READ_MS);
		for (let attempt = 0; ; attempt++) {
			const value = await once(pid, READ_MS);
			if (value || attempt === OWN_RETRY_MS.length) return value;
			await wait(OWN_RETRY_MS[attempt]!);
		}
	};
	const ask = (pid: number): Promise<string | undefined> => {
		if (!valid(pid)) return Promise.resolve(undefined);
		let pending = asking.get(pid);
		if (!pending) {
			pending = read(pid).then((value) => (known.set(pid, { value, at: now(), fails: value ? 0 : (known.get(pid)?.fails ?? 0) + 1 }), asking.delete(pid), value));
			asking.set(pid, pending);
		}
		return pending;
	};
	const startOf = (pid: number): string | undefined => {
		if (!valid(pid)) return undefined;
		if (platform === "win32") {
			const seen = fresh(pid);
			if (!seen) void ask(pid);
			return seen?.value;
		}
		try {
			return ps(pid).trim() || undefined;
		} catch {
			return undefined;
		}
	};
	/** macOS and Linux: one `ps` at a time per pid, never on the main thread, and not kept (a pid is reused). */
	const reading = new Map<number, Promise<string | undefined>>();
	const psRead = (pid: number) => {
		if (!valid(pid)) return Promise.resolve(undefined);
		let pending = reading.get(pid);
		if (!pending) (pending = psAsync(pid).finally(() => reading.delete(pid))), reading.set(pid, pending);
		return pending;
	};
	const startedLater = (pid: number, { hold = true }: { hold?: boolean } = {}): Promise<string | undefined> => {
		if (platform !== "win32") return psRead(pid);
		const seen = fresh(pid);
		if (seen) return Promise.resolve(seen.value);
		const pending = ask(pid);
		if (!hold) return pending;
		// The read's child, pipes, and timers are unref'd, so a process that only awaits the answer would run out of work and end with its await unsettled (exit 13): a timer that
		// is not unref'd stays until the answer is in.
		const keep = setInterval(() => {}, 2 ** 30);
		return pending.finally(() => clearInterval(keep));
	};
	const waiting = new Map<number, ((value: string) => void)[]>();
	/** Remembers a start time that was read some other way (the server's ACL call tells it), so no second PowerShell start is made for it. */
	const remember = (pid: number, value: string | undefined) => {
		if (!valid(pid) || !value || !ISO_START.test(value)) return;
		known.set(pid, { value, at: now(), fails: 0 });
		for (const resolve of waiting.get(pid) ?? []) resolve(value);
		waiting.delete(pid);
	};
	/**
	 * `startedLater`, but a start time that is about to be told some other way is waited for first: a Windows start through the launch PowerShell reads the starter's own start time in its one
	 * PowerShell start (`remember`), and asking for it here at once would be a second PowerShell start (VM pass 4, F2). Only when nothing tells it within `graceMs` is it asked for.
	 * On macOS and Linux it is `ps`, read without blocking.
	 */
	const startedOrWait = (pid: number, graceMs: number): Promise<string | undefined> => {
		if (platform !== "win32") return psRead(pid);
		const seen = fresh(pid);
		if (seen) return Promise.resolve(seen.value);
		return new Promise<string | undefined>((resolve) => {
			const timer = setTimeout(() => void ask(pid).then(resolve), graceMs);
			timer.unref();
			const told = (value: string) => (clearTimeout(timer), resolve(value));
			waiting.set(pid, [...(waiting.get(pid) ?? []), told]);
		});
	};
	const forget = (pid: number) => void known.delete(pid);
	return { startOf, startedLater, startedOrWait, forget, remember };
}
const shared = createStartOf();
/** When a process started; undefined when it cannot be told (yet, on Windows). A PID reused after a crash belongs to a process that started later. */
export const startOf = shared.startOf;
/**
 * This process's, or another's, start time once it is known: for a record that was written before it was. The returned promise keeps the process alive until the answer is in
 * (an `await` on it cannot end the process), unless `hold` is false, for a read made in the background that a leaving process may drop.
 */
export const startedLater = shared.startedLater;
/** Remembers a start time read some other way, so it is not read again. */
export const rememberStart = shared.remember;
/** This process's (or another's) start time, waiting up to `graceMs` for `rememberStart` to tell it before it is read with a PowerShell start of its own. */
export const startedOrWait = shared.startedOrWait;
/** Drops what is cached for a PID that is seen dead, so a process that takes the number later is read afresh. */
export const forgetStart = shared.forget;
/** Starts reading this process's own start time in the background (Windows; `ps` is instant elsewhere), so the first record it writes already has it. */
export const warmStart = () => void startedLater(process.pid, { hold: false });

/** How a caller reads when a process started. A test that replaces `startOf` alone has made-up pids: no birth is read for those, so what /proc says of a real process with that number never mixes in. */
export interface StartReads { startOf?: ((pid: number) => string | undefined) | undefined; birthOf?: ((pid: number) => string | undefined) | undefined }
const none = () => undefined;
/** The reader of births that goes with a reader of start times. */
export const birthsFor = (d: StartReads): ((pid: number) => string | undefined) => d.birthOf ?? (d.startOf === undefined || d.startOf === startOf ? birthOf : none);
/** What a record keeps of a process beside its pid: the start time text, and on Linux the birth. A field that cannot be told is left out. */
export function beganOf(pid: number, d: StartReads = {}): { started?: string; birth?: string } {
	const started = (d.startOf ?? startOf)(pid), birth = birthsFor(d)(pid);
	return { ...(started ? { started } : {}), ...(birth ? { birth } : {}) };
}
/**
 * Whether the process that has the record's pid now is the one the record names; undefined when that cannot be told (it is gone, `ps` failed, Windows has not read it yet, the record has neither). The birth
 * decides where the record has one and /proc answers, and then no `ps` is started; a record of an older version, and any record off Linux, is compared by its start time text.
 */
export function sameNow(r: { pid: number } & Began, d: StartReads = {}): boolean | undefined {
	const birth = r.birth ? birthsFor(d)(r.pid) : undefined;
	return sameBegan(r, birth ? { birth } : r.started ? { started: (d.startOf ?? startOf)(r.pid) } : {});
}
/** `sameNow`, with a start time that is read without blocking. */
export async function sameLater(r: { pid: number } & Began, d: Pick<StartReads, "birthOf"> & { startedLater?: ((pid: number) => Promise<string | undefined>) | undefined } = {}): Promise<boolean | undefined> {
	const birth = r.birth ? (d.birthOf ?? (d.startedLater ? none : birthOf))(r.pid) : undefined;
	return sameBegan(r, birth ? { birth } : r.started ? { started: await (d.startedLater ?? startedLater)(r.pid) } : {});
}

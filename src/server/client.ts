import { packageGap, rootOfCli } from "./whole.ts";
import { spawn } from "node:child_process";
import { isLocationKey } from "../where.ts";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { localEndpoint } from "../endpoint.ts";
import { alive as pidAlive } from "../remote.ts";
import { newer } from "../semver.ts";
import { birthsFor, forgetStart, READ_MS, rememberStart, sameNow, startedLater, startOf, type StartReads } from "../startof.ts";
import { spawnBreakaway } from "./breakaway.ts";
import { createLog, type Log } from "./log.ts";
import {
	adoptStarting, clearStartError, clearStopped, endStarting, fileOf, type IntercomScope, type LockDeps, LockUnreadable, markStarting, prepareSlot, readRecord, recordFileId, secretDir, readStartError, restartingFresh, type ServerRecord,
	type Slot, type StartError, takeLock, TOUCH_MS, uidGate, updateRecord,
} from "./record.ts";
import { restartTouch } from "./restart-touch.ts";
import { forgetStarted, guarded, guardHome, guardSpawn, noteStarted } from "./testguard.ts";
import { fileIdentity, GateTimeout, ownerGate, resetFileAcl } from "./winprep.ts";
import { callControl, helloWhy, PROTOCOL, type Reply } from "./socket.ts";

// What reaches the server from outside it (docs/specs/2026-10-26-sb-backend.md, Starting, Stopping, Restarts and upgrades): a pi session's look, the shell's `cli.mjs`, a
// supervisor's `serve`. All of them judge liveness the same way, take `server.lock` before they start or restart anything, and start the server from their own package.

/** How long a start waits for the new server to answer hello, a restart's old server to exit, and a supervisor to start a `serve` server again (the budgets the guard's 30 s rule is built on). */
export interface Timers { start: number; exit: number; supervisor: number; touch: number }
/**
 * A cold start on Windows (a Windows 11 ARM VM, x64 emulation) took 7.4 to 22.9 s to answer hello, three starts in a row went past 20 s, and every PowerShell start in it takes 2 to 3 s:
 * the wait there is 60 s (the requester touches `restarting` the whole time, so nothing counts it as gone), 20 s elsewhere.
 */
export const START_MS = { win32: 60_000, other: 20_000 } as const;
export const timersFor = (platform: NodeJS.Platform = process.platform): Timers => ({ start: platform === "win32" ? START_MS.win32 : START_MS.other, exit: 10_000, supervisor: 10_000, touch: TOUCH_MS });
export const TIMERS: Timers = timersFor();
const HELLO_MS = 2000;
/** `ms`, cut to what is left before `deadline` (at least 100 ms, so a call still has a chance to answer). */
export const within = (ctx: Pick<Ctx, "now">, deadline: number | undefined, ms: number) => (deadline === undefined ? ms : Math.max(100, Math.min(ms, deadline - ctx.now())));
/**
 * How long a request waits for a `server.lock` that a start, a restart, or a stop holds: that one's start wait plus its exit wait (a restart waits for the old server to go, then starts
 * the new one). It follows the timers, so the 60 s start wait of a cold Windows start is waited out (70 s) and not turned into `busy` at a fixed 10 or 20 s.
 */
export const lockWaitFor = (ctx: Pick<Ctx, "timers">) => ctx.timers.start + ctx.timers.exit;

export type Refusal = "stopped" | "older" | "scope" | "herdr" | "busy" | "serve" | "start-failed" | "exit-timeout" | "restarting" | "unreachable" | "rate";
/** An agent's restarts are taken once a minute at most, for the whole machine (the server records the last one that counts). */
export const RESTART_EVERY_MS = 60_000;
/** A request the server's state turns down, or a start that failed; `startError` is what the new server wrote when it could not run. */
export class ServerError extends Error {
	code: Refusal;
	startError: StartError | undefined;
	/** Which wait ran out, when one did: `lock` (server.lock held by another start or restart), `start` (this requester's own start did not answer hello), `hello` (another requester's start did not), `exit` (the old server did not leave). */
	wait: Wait | undefined;
	constructor(code: Refusal, message: string, startError?: StartError, wait?: Wait) {
		super(message);
		this.code = code;
		this.startError = startError;
		this.wait = wait;
	}
}
export type Wait = "lock" | "start" | "hello" | "exit";

export interface SpawnSpec {
	command: string;
	args: string[];
	env: NodeJS.ProcessEnv;
	cwd: string;
	/** Windows: the state folder, and the token of the file in it where the starter leaves the ACL check for the server it starts (the token goes on the server's command line only when it was started through WMI). */
	acl?: { dir: string; token: string };
	/** Windows: the starter's own pid; the launch PowerShell reads its start time too, so the starter needs no PowerShell start of its own for it. */
	starterPid?: number;
	/** How long the start may take to give a pid (Windows: the PowerShell call through WMI); the time the requester has left. */
	timeoutMs?: number;
	/** Detached so the server outlives the starter, no stdio so it holds none of the starter's, and no console window on Windows. */
	options: { detached: true; stdio: "ignore"; windowsHide: true };
}
/** How a start outside the starter's job went: `wmi` (the pid, and whether the process is outside the job), `direct` (a plain spawn after a failure, which `failure` names), or `failed` (PowerShell did not answer in time: no second start). */
export interface Started {
	pid: number; ms: number; via: "wmi" | "direct" | "failed" | "refused"; failure?: string; breakaway?: boolean;
	/** The server's start time, which the launch PowerShell read in its one start (the starter's cache of start times has it without a PowerShell of its own). */
	serverStarted?: string;
	/** Of `ms`, the milliseconds of the create and of the ACL check that followed in the same PowerShell start. */
	createMs?: number; aclMs?: number;
	/** The starter's own start time, read in the same PowerShell start. */
	starterStarted?: string;
	/** The process exists but the ACL check could not be left for it (the marker file); the server was told with an error marker. */
	markerError?: string;
}
export interface Launched {
	pid?: number;
	/** Resolves when the process is gone (its code, or null when it is not known). */
	exited: Promise<number | null>;
	/** A start that learns its pid late (Windows: through WMI): how long that took and how it went; `via: "direct"` with a `failure` is the fallback to a plain spawn. */
	started?: Promise<Started>;
	/** Called when the requester no longer needs `exited`. */
	release?(): void;
}
export const SPAWN_OPTIONS = { detached: true, stdio: "ignore", windowsHide: true } as const;
export const spawnDetached = (spec: SpawnSpec): Launched => {
	guardSpawn(spec);
	const child = spawn(spec.command, spec.args, { ...spec.options, env: spec.env, cwd: spec.cwd });
	child.unref();
	noteStarted(child.pid);
	child.once("exit", () => forgetStarted(child.pid));
	return { pid: child.pid, exited: new Promise<number | null>((resolve) => (child.once("exit", (code) => resolve(code)), child.once("error", () => resolve(-1)))) };
};

/** What a session's own environment sets and the server must not inherit: its intercom identity and subagent role, its process and project for the resource lines (src/turnmark.ts), the tower role, its process-owner marker (src/procs/marker.ts), and the pane it runs in. */
export const isIdentity = (key: string) => IDENTITY.test(key) || isLocationKey(key);
const IDENTITY = /^(PI_INTERCOM_SESSION_ID|PI_INTERCOM_STABLE_ID|PI_SUBAGENT_.*|STRAW_BOSS_ROLE|STRAW_BOSS_OWNER|SB_SESSION_PID|SB_SESSION_PROJECT|SB_TOP_SESSION)$/;
/**
 * The environment the detached server gets: the starter's own minus its identity. `PI_INTERCOM_SCOPE_ID`, `PI_INTERCOM_TRANSPORT`, and `PI_INTERCOM_TCP` stay, so the
 * server registers in the same broker scope as the sessions (it records them in server.json).
 */
export const serverEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([key]) => !isIdentity(key)));

/** The broker routing an environment selects: sessions in another scope or on another transport cannot see this server's identities. */
export function intercomOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): IntercomScope {
	const scope = env.PI_INTERCOM_SCOPE_ID?.trim(), tcp = env.PI_INTERCOM_TCP?.trim(), transport = env.PI_INTERCOM_TRANSPORT?.trim().toLowerCase();
	// On Windows PI_INTERCOM_TRANSPORT=tcp, or the legacy PI_INTERCOM_TCP=1|true, selects the TCP transport; elsewhere there is only the socket.
	const tcpOn = platform === "win32" && (transport === "tcp" || tcp?.toLowerCase() === "1" || tcp?.toLowerCase() === "true");
	return { ...(scope ? { scope } : {}), transport: tcpOn ? "tcp" : "default", ...(tcp ? { tcp } : {}) };
}
export const sameBroker = (a: IntercomScope, b: IntercomScope) => (a.scope ?? "") === (b.scope ?? "") && (a.transport ?? "default") === (b.transport ?? "default");

export interface Ctx {
	env: NodeJS.ProcessEnv;
	slot: Slot;
	/** The version of the package the requester runs from. */
	version: string;
	/** The `cli.mjs` (or `cli.ts`) of that package: the server is started from it. */
	cli: string;
	/** Who asks, for `restarting.by`, the lock, and the log: `session "main" (3f2a1b9c)`, `cli up`. */
	by: string;
	platform: NodeJS.Platform;
	now(): number;
	/** Waits `ms`; a `signal` that fires ends the wait at once and clears the real timer, so a lost race leaves no ref'd timer holding the process. */ sleep(ms: number, signal?: AbortSignal): Promise<void>;
	alive(pid: number): boolean;
	startOf(pid: number): string | undefined;
	/** The birth of a process (procs/birth.ts), read at once; undefined off Linux. Not read by default when a test replaces `startOf`. */
	birthOf(pid: number): string | undefined;
	/** The start time of a process once it is known (a bounded wait on Windows, where it takes a PowerShell start); `startOf` by default when a test replaces that. */
	startedLater(pid: number): Promise<string | undefined>;
	/** Drops what is cached of a pid's start time, so the next read is made afresh: a signal does not rest on a time cached for minutes. */
	forgetStart(pid: number): void;
	spawn(spec: SpawnSpec): Launched;
	kill(pid: number, signal: NodeJS.Signals): void;
	lock: LockDeps;
	/** Makes the slot's folder ready before the first file is created in it (on Windows, protects it); `ms` is the time its native calls may take. `gate`, when given, is called right after the state folder is protected and before anything else is made in it (a secondary slot's `servers\\<hash>` folders), so a folder that landed foreign gets nothing. It may be asynchronous, and then so is the answer. */
	prepare(slot: Slot, ms?: number, gate?: () => void | Promise<void>): void | Promise<void>;
	/**
	 * The gate before a record in the state folder is trusted and before the first file is created in it: on Windows one owner read (`ownerGate`, asynchronous: a pi session's event loop does not wait
	 * for a PowerShell start), elsewhere a stat of the owner (`uidGate`); another account's folder is refused with nothing written in it. Returns whether it read an owner with a process.
	 */
	gate(slot: Slot, ms?: number): boolean | Promise<boolean>;
	log: Log;
	node: string;
	timers: Timers;
}
export function makeCtx(over: Partial<Ctx> & Pick<Ctx, "slot" | "version" | "cli" | "by">): Ctx {
	const now = over.now ?? Date.now, alive = over.alive ?? pidAlive, start = over.startOf ?? startOf, birth = birthsFor(over);
	const sleep = over.sleep ?? ((ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true }); }));
	const log = over.log ?? createLog(fileOf(over.slot, "log"), { now });
	// A test run is refused here, before a lock or a placeholder record is written, when its real spawn would start a server outside the run's temp root.
	if (!over.spawn) guardHome({ cwd: over.slot.dir, env: over.env ?? process.env });
	const platform = over.platform ?? process.platform, prepare = over.prepare ?? ((slot: Slot, ms?: number, gate?: () => void | Promise<void>) => prepareSlot(slot, platform, undefined, ms, gate));
	return {
		env: process.env, platform: process.platform, node: process.execPath, spawn: platform === "win32" ? guarded((spec) => spawnBreakaway(spec, { fallback: spawnDetached })) : spawnDetached, timers: timersFor(over.platform),
		kill: (pid, signal) => void process.kill(pid, signal), prepare,
		gate: over.gate ?? (platform !== "win32" ? (slot: Slot) => uidGate(slot) : over.prepare ? () => false : (slot: Slot, ms?: number) => ownerGate(slot.stateDir, undefined, ms, undefined, ownedBesides(slot))),
		// This process holds the locks it takes: it is alive however the liveness check is replaced.
		lock: { now, alive: (pid) => pid === process.pid || alive(pid), startOf: start, birthOf: birth, sleep, note: (event, fields) => log.line(event, fields), prepare, ...(platform === "win32" ? { repair: (file: string) => resetFileAcl(file, undefined, 15_000) } : {}) },
		startedLater: over.startedLater ?? (over.startOf ? async (pid: number) => over.startOf!(pid) : (pid: number) => startedLater(pid, { hold: false })),
		forgetStart,
		...over, now, sleep, alive, startOf: start, birthOf: birth, log,
	};
}

/** What the Windows owner read judges besides the state folder, in the same PowerShell: the slot's own folder (a secondary slot's) and the record. */
const ownedBesides = (slot: Slot): string[] => [...new Set([slot.dir, fileOf(slot, "record")])].filter((path) => path !== slot.stateDir && existsSync(path));

export interface Probe {
	record: ServerRecord | undefined;
	/** The process of the record runs, started when the record says, and answers hello. */
	live: boolean;
	/** The record's process runs (pid alive, started when the record says) whether or not it answered hello in time: a server that is slow to answer still has its broker scope. */
	runs?: boolean;
	/** The record's process runs but its control endpoint refused this process for lack of permission (a server started from an elevated shell, a filtered token now): alive, not reachable, never gone. */
	denied?: boolean;
	/** The record's process runs (its start time is the one the record names), is of an older package than this one, serves this Herdr in this broker scope, and does not take this package's control handshake: it is ended by signal and replaced (`endLegacy`). One of another scope is refused as any such server is. */
	legacy?: boolean;
	/** An older server answered the hello with a refusal and the start time of its pid could not be read in time (Windows, a cold cache), or a signal to a legacy server was skipped for the same reason: it may be the server of the record, so nothing is started beside it and nothing is signalled (R13b-F001, R13c-F001). */
	unread?: boolean;
	/** The start time that confirmed the record was read by this very call (Windows: the wait for a cold cache), so it is as fresh as a signal needs and is not forgotten and read again (R13c-F001). */
	startRead?: boolean;
	/** The process runs and its hello timed out (a server answering late, under load): nothing was sent, so a look may ask again (hellopatience.ts). */ slow?: true;
	hello: Reply | undefined;
}
/** Whether the process that wrote the record still runs: its pid is alive and is not shown to be another process (a pid reused after a crash). */
export function runsAs(ctx: Pick<Ctx, "alive"> & StartReads, record: Pick<ServerRecord, "pid" | "started" | "birth">, startKnownElsewhere = false): boolean {
	if (!ctx.alive(record.pid)) return false;
	// `startKnownElsewhere`: a start through the launch PowerShell is under way and this record is the server's own (its start time came from that PowerShell): asking for it here would be a
	// second PowerShell start, and the launch answer remembers it in a moment (VM pass 4, F2).
	return startKnownElsewhere || sameNow(record, ctx) !== false;
}
const DENIED_START_MS = 3000;
/** A pid's start time once it is known, or undefined when it is not within `ms` (cut to what is left before `deadline`). The wait's timer is ref'd, so it is aborted when the read answers first. */
const startWithin = (ctx: Ctx, pid: number, ms: number, deadline: number | undefined): Promise<string | undefined> => {
	const stop = new AbortController();
	return Promise.race([ctx.startedLater(pid).catch(() => undefined), ctx.sleep(within(ctx, deadline, ms), stop.signal).then(() => undefined)]).finally(() => stop.abort());
};
/** A server counts as live when its PID is alive, started at the recorded time, and answers hello on the control socket within 2 s: a PID alone is not enough. */
export async function probe(ctx: Ctx, deadline?: number, startKnownElsewhere = false, helloMs = HELLO_MS): Promise<Probe> {
	const record = await trusted(ctx, deadline);
	// A record with no socket is a start that has not got far enough to listen (`markStarting`): there is nothing to ask.
	if (!record || !record.socket || !ctx.alive(record.pid)) {
		// R13e-F005: a pid seen dead has no start time worth keeping: a pid reused later is a new process.
		if (record) ctx.forgetStart(record.pid);
		return { record, live: false, runs: false, hello: undefined };
	}
	// The hello comes first: a server that answers it with the secret and its pid is that server, and no start time has to be asked for (on Windows that is a PowerShell start for a process that
	// is not this one: `stop` and `status` made one each; VM pass 5, F13). The start time is looked at only when it did not answer.
	const { hello, denied, failure } = await helloWhy(record.socket, record.secret, within(ctx, deadline, helloMs));
	const live = Boolean(hello && hello.pid === record.pid);
	if (live) return { record, live, runs: true, hello };
	if (!runsAs(ctx, record, startKnownElsewhere)) return { record, live: false, runs: false, hello: undefined };
	// `runs` pins the broker scope for a server that is slow to answer: only on positive evidence that this is that server (the start time the record names is the one the pid has now), so a pid
	// reused after a crash, or a record with no start time, pins nothing. A refusal for lack of permission is a running server that cannot be reached: it is told as that, never as gone.
	const waitStart = () => startWithin(ctx, record.pid, DENIED_START_MS, deadline);
	let confirmed = sameNow(record, ctx) === true, read = false;
	// A running server of an older package closes the hello it does not know, or says it speaks another protocol: it is not gone, and nothing can be asked of it. This package never falls back to the older handshake, which sent the secret in clear.
	if (!denied) {
		const older = failure === "refused" || failure === "protocol";
		// R13b-F001: a start time that is not read yet (Windows, a cold cache: the CIM read takes seconds) is waited for, as the denied branch does. Still unknown: the process is taken as running (it pins the broker scope, nothing is started beside it, `status` warns), never as gone.
		let unknown = false;
		// R13e-F001: a hello that timed out (a stuck loop, a server slower than HELLO_MS) is waited for in the same way: a time still unknown holds it, a second server is never started beside it.
		if (!confirmed && (older || failure === "timeout") && record.started && sameNow(record, ctx) === undefined) {
			const when = await waitStart();
			if (when === undefined) unknown = true;
			else (confirmed = when === record.started, read = true);
		}
		// R13b-F003: legacy is a server of protocol 1 (a record without `proto`); an older package that speaks protocol 2 and closed after its challenge (a stalled loop) gets the graceful upgrade, not a signal.
		const legacy = confirmed && older && (record.proto ?? 1) < PROTOCOL && newer(ctx.version, record.version) && record.herdr === ctx.slot.herdr && sameBroker(record.intercom, intercomOf(ctx.env, ctx.platform));
		// R13e-F005: a held verdict (and the pid its words name) that rests on a start time cached for minutes is read again first on Windows, where a pid is reused: a legacy server is the exception, `endLegacy` reads again before it signals.
		if (confirmed && !read && !legacy && !startKnownElsewhere && ctx.platform === "win32") {
			ctx.forgetStart(record.pid);
			const when = await waitStart();
			if (when === undefined) (unknown = true, confirmed = false);
			else (confirmed = when === record.started, read = true);
		}
		return { record, live: false, runs: confirmed || unknown, hello: undefined, ...(legacy ? { legacy: true } : {}), ...(unknown ? { unread: true } : {}), ...(read && confirmed ? { startRead: true } : {}), ...(failure === "timeout" && (confirmed || unknown) ? { slow: true as const } : {}) };
	}
	// Refused for lack of permission: a running server that cannot be reached, told as that and never as gone (F11). Only POSITIVE evidence that the process under the pid is not the one the record names
	// makes it gone (R8-F004: a pipe name is free when its server is gone, and something else can refuse there): a start time that is known and different. The time is waited for, a few seconds at most;
	// one that is unknown (the read is slower than the wait, which on Windows it is: the CIM read takes 3.5 s and more; it failed; the record has none) stays denied (R9-F001). The wait's timer is ref'd, so it is aborted when the read answers first.
	const when = confirmed || !record.started ? record.started : await waitStart();
	const other = Boolean(record.started) && when !== undefined && when !== record.started;
	return other ? { record, live: false, runs: false, hello: undefined } : { record, live: false, runs: true, denied: true, hello: undefined };
}

/**
 * R13-F003: a record is what another account's folder can hold too, and everything that follows trusts it (a pipe to talk to, a secret, the state `status` tells, a record to write back). The record is
 * read FIRST, and a record that was read is used only once the folder's owner is judged (b1f-F001: a gate that asks "is there a record?" before reading it is passed by a record that appears, and
 * disappears, in between). On Windows the judgement is once per process for the folder, without the event loop waiting for the PowerShell (the memo of the other gates, shared by the requests that come
 * together); elsewhere a stat. Nothing is judged where there is no record. A foreign folder is the `acl` refusal of a start, and nothing was sent or written. Returns the record.
 */
export async function trusted(ctx: Ctx, deadline?: number): Promise<ServerRecord | undefined> {
	// The server rewrites its own record (temp + rename: a new file identity) while the gate runs, so a mismatch is read again, gate included, up to 3 times before it is a wait (R5-F001).
	for (let attempt = 0; ; attempt++) {
		const record = readRecord(ctx.slot);
		// A record file that was not read (another uid's, a link) is judged too: the answer is then "none", and the refusal says why.
		if (record || existsSync(fileOf(ctx.slot, "record"))) await passGate(ctx, deadline);
		// The gate judged the file at the path when PowerShell read it, 2 to 5 s after the content was read: a different file there now is not the one that was read (nothing trusted).
		const read = record && recordFileId(record);
		if (!read || ctx.platform !== "win32" || fileIdentity(fileOf(ctx.slot, "record")) === read) return record;
		if (attempt >= 3) throw new ServerError("start-failed", "the record changed while the folder was checked; try again", undefined, "start");
	}
}
/** A gate read that ignores the time it was given still ends at it: a `GateTimeout`, a wait and not a refusal of the folder. */
const raced = <T>(read: Promise<T>, ms: number | undefined): Promise<T> => {
	if (ms === undefined) return read;
	let timer: ReturnType<typeof setTimeout>;
	const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new GateTimeout(`the owner of the state folder was not read within ${ms / 1000} s`)), ms + 100)).unref());
	return Promise.race([read, late]).finally(() => clearTimeout(timer));
};
/** The gate with no regard to a record: before any file of the slot is read (a log, `start-error.json`; b1f-F004), which another account's folder can hold as well. */
export async function passGate(ctx: Ctx, deadline?: number): Promise<void> {
	try {
		const ms = deadline === undefined ? undefined : within(ctx, deadline, 15_000);
		await raced(Promise.resolve(ctx.gate(ctx.slot, ms)), ms);
	} catch (error) {
		throw aclRefusal(ctx, error as Error);
	}
}
/** A gate that ran out of time is a wait (exit 1), not a refusal of the folder; anything else is `acl`. */
const aclRefusal = (ctx: Pick<Ctx, "now">, error: Error) => error instanceof GateTimeout ? new ServerError("start-failed", error.message, undefined, "start") : new ServerError("start-failed", `acl: ${error.message}`, { at: new Date(ctx.now()).toISOString(), code: "acl", text: error.message });

/** Whether Herdr listens at the slot's socket. */
export const herdrListens = (ctx: Pick<Ctx, "slot" | "platform">, ms = 2000) => new Promise<boolean>((resolve) => {
	const conn = createConnection(localEndpoint(ctx.slot.herdr, ctx.platform)).setTimeout(ms);
	conn.on("connect", () => (conn.destroy(), resolve(true)));
	conn.on("timeout", () => (conn.destroy(), resolve(false)));
	conn.on("error", () => resolve(false));
});

/** What a session's look does about the server. */
export type Verdict =
	| { do: "nothing"; why: "live" | "stopped" | "restarting" | "starting" }
	| { do: "start" }
	| { do: "upgrade" }
	| { do: "refuse"; why: "older" | "scope" | "herdr"; text: string };
/**
 * A session starts a server only when none is live, `server.json` is not `stopped`, no fresh `restarting` is there, its own package is not older than the record's `version`,
 * and, while that server is live, its broker scope and transport are the record's: a record of a server that is gone (stopped, or crashed) does not pin the scope, and the next start
 * runs in the scope of whoever starts it (VM pass 4, F6). A live server on an older version than the session's is upgraded.
 */
export function decide(ctx: Pick<Ctx, "version" | "env" | "platform" | "now" | "slot">, seen: Pick<Probe, "record" | "live" | "runs" | "denied" | "unread" | "legacy">): Verdict {
	const { record } = seen, live = seen.live;
	if (record && record.herdr !== ctx.slot.herdr) return { do: "refuse", why: "herdr", text: `the sb server record in ${ctx.slot.dir} names another Herdr socket (${record.herdr}), not ${ctx.slot.herdr}` };
	// The scope is pinned while the record's process runs (live, or alive and slow to answer): a stopped or dead record pins nothing.
	if (record && (live || seen.runs === true) && !sameBroker(record.intercom, intercomOf(ctx.env, ctx.platform))) return { do: "refuse", why: "scope", text: "the sb server runs in another pi-intercom scope or transport than this session, so this session uses none" };
	// A server that runs but refused this process for lack of permission (started from an elevated shell, reached from a filtered token) is there: no second one is started over it, and it is not upgraded from here.
	if (seen.denied || seen.unread) return { do: "nothing", why: "live" };
	if (live) return record && newer(ctx.version, record.version) ? { do: "upgrade" } : { do: "nothing", why: "live" };
	if (record?.stopped) return { do: "nothing", why: "stopped" };
	if (restartingFresh(record, ctx.now())) return { do: "nothing", why: "restarting" };
	if (record && newer(record.version, ctx.version)) return { do: "refuse", why: "older", text: `the sb server is down and its record is from pi-straw-boss ${record.version}, newer than this session's ${ctx.version}; a session on an older package never starts a server` };
	// A legacy server is ended by signal under the lock and replaced: `ensure` does that, and leaves it alone when the signal cannot be given (`settleLegacy`).
	if (seen.legacy) return { do: "start" };
	// R13d: the record's process runs and did not answer (slow, stuck, or of a handshake this package does not speak): nothing is started beside it, whatever the reason it is silent.
	if (seen.runs) return { do: "nothing", why: "live" };
	return { do: "start" };
}

const specOf = (ctx: Ctx): SpawnSpec => ({
	command: ctx.node, args: [ctx.cli, "run", "--detached", "--by", ctx.by], env: serverEnv(ctx.env), cwd: ctx.slot.dir, options: SPAWN_OPTIONS,
	// Windows: the starter makes the ACL check for the server in its launch PowerShell, and leaves it in a file only this token names.
	...(ctx.platform === "win32" ? { acl: { dir: ctx.slot.stateDir, token: randomBytes(16).toString("hex") }, starterPid: process.pid } : {}),
});

/** The server a restart replaces: its record is the one the requester keeps fresh until the new server writes its own. */
export interface Replaced { pid: number; secret: string }
/**
 * Waits until a new server (not `old`) answers hello and is ready, touching `restarting.since` while it waits (`keeps`: the record whose `restarting` it touches, `old` by default),
 * or the child exits, or `ms` pass.
 */
export async function waitReady(ctx: Ctx, ms: number, { old, keeps = old, exited, began, deadline, pidUnknown }: { /** True while the pid of a start through the launch PowerShell is not told yet: the record's start time is then not asked for. */ pidUnknown?: () => boolean; old?: Replaced; keeps?: Replaced; exited?: Promise<number | null>; began?: string; /** The time the whole call must end by; `ms` is cut to it. */ deadline?: number } = {}): Promise<ServerRecord | { exit: number | null } | undefined> {
	const phase = ctx.now(), end = Math.min(phase + ms, deadline ?? Infinity);
	const touch = restartTouch(ctx.slot, ctx.timers.touch, phase, began, keeps);
	let gone: number | null | undefined;
	void exited?.then((code) => (gone = code));
	for (;;) {
		const found = await probe(ctx, end, pidUnknown?.() === true);
		if (found.live && found.hello?.ready === true && found.record && found.record.pid !== old?.pid) return [readRecord(ctx.slot)].find((again) => again?.pid === found.record!.pid) ?? found.record; // read again: the one before the hello may predate the GUI token (R-F002)
		// A child that exited is told once the probe has had a last look at the record it may have written.
		if (gone !== undefined) return { exit: gone };
		const now = ctx.now();
		if (now >= end) return undefined;
		touch(now, old ? found.record : undefined);
		await ctx.sleep(100);
	}
}
/** The reason the last start attempt gave for failing, as a ServerError. */
function failed(ctx: Ctx, outcome: { exit: number | null } | undefined, waitedMs = ctx.timers.start, note?: string): ServerError {
	const startError = readStartError(ctx.slot);
	const exit = outcome?.exit === null ? "the server exited before it answered" : `the server exited with code ${outcome?.exit} before it answered`;
	const why = startError ? `${startError.code}: ${startError.text}` : outcome ? `${exit} (see ${fileOf(ctx.slot, "log")})` : `the server did not answer hello within ${Math.round(waitedMs / 100) / 10} s (see ${fileOf(ctx.slot, "log")})`;
	return new ServerError("start-failed", note ? `${why}; the start through WMI: ${note}` : why, startError, !startError && !outcome ? "start" : undefined);
}

/**
 * Starts a detached server from this package and waits for it. The caller holds `server.lock`. `start-error.json` of an earlier attempt is deleted first. A start that is not a
 * restart (`began` is the restart's) writes `restarting` before it spawns anything and keeps it fresh until the server answers or the start fails, so a cold start is never taken for a
 * server that is gone.
 */
export async function launch(ctx: Ctx, { began, old, deadline }: { began?: string; old?: Replaced; /** The time the requester's whole call must end by (`up --timeout`); the start wait is cut to it. */ deadline?: number } = {}): Promise<ServerRecord> {
	const t0 = ctx.now(), waitMs = deadline === undefined ? ctx.timers.start : Math.max(0, Math.min(ctx.timers.start, deadline - t0));
	// Nothing left of the time given: no server is started, since the call would report a failure while the server it started kept starting.
	if (waitMs <= 0) throw new ServerError("start-failed", "the time given ran out before the server was started", undefined, "start");
	// R13d: the one place every start passes; a server that may run is not raced.
	await assertNoOwner(ctx, deadline);
	// A start that is not a restart creates files (the placeholder, the log): where `lockFor` was told a server runs and it has gone since, the gate is passed here, before the first of them.
	if (!began) try {
		await ctx.gate(ctx.slot, waitMs);
	} catch (error) {
		throw aclRefusal(ctx, error as Error);
	}
	clearStartError(ctx.slot);
	let keeps = old, mine: { began: string; expect: Replaced } | undefined;
	if (!began) {
		// The caller holds the lock, which `lockFor` took after the state folder was made safe at this very start: the folder is only made again here, with no second round of native calls.
		const marked = markStarting(ctx.slot, ctx.now(), { pid: process.pid, version: ctx.version, desk: ctx.env.STRAW_BOSS_DESK === "1", intercom: intercomOf(ctx.env, ctx.platform), mode: "detached", by: ctx.by, prepare: (slot) => secretDir(slot.dir, dirname(slot.stateDir)) });
		mine = { began: marked.began, expect: marked.expect };
		keeps = marked.expect;
	}
	const child = ctx.spawn({ ...specOf(ctx), timeoutMs: waitMs });
	if (mine && child.pid !== undefined) {
		mine.expect = adoptStarting(ctx.slot, mine.expect, child.pid);
		keeps = mine.expect;
	}
	ctx.log.line("start-requested", { by: ctx.by, version: ctx.version, pid: child.pid, spawnMs: ctx.now() - t0 });
	// A start outside the starter's job object learns its pid late; how long that took is a phase of its own, and a fallback to a plain spawn is told.
	let note: string | undefined, refusal: string | undefined, pidUnknown = child.pid === undefined && child.started !== undefined;
	void child.started?.then((s) => {
		ctx.log.line("phase", { name: "breakaway", ms: s.ms, via: s.via, pid: s.pid, ...(s.breakaway === undefined ? {} : { outsideJob: s.breakaway }), createMs: s.createMs, aclMs: s.aclMs });
		// The launch PowerShell read the server's start time: this process knows it without a PowerShell of its own when it looks at that server.
		if (s.serverStarted && s.pid > 0) rememberStart(s.pid, s.serverStarted);
		if (s.starterStarted) rememberStart(process.pid, s.starterStarted);
		if (s.markerError) ctx.log.line("error", { code: "acl-marker", text: s.markerError });
		if (s.failure) ctx.log.line("breakaway-failed", { via: s.via, text: s.failure });
		if (s.via === "failed") note = s.failure;
		if (s.via === "refused") refusal = s.failure;
		pidUnknown = false; // after the start times above are remembered
	}, () => void (pidUnknown = false));
	try {
		const outcome = await waitReady(ctx, waitMs, { exited: child.exited, began: began ?? mine?.began, old, keeps, deadline, pidUnknown: () => pidUnknown });
		if (outcome && "pid" in outcome) {
			ctx.log.line("start-answered", { pid: outcome.pid, ms: ctx.now() - t0 });
			// A server that was live all along answered (the look missed its hello, and the child found it and left): it does not clear the mark this start put on its record, so this start does.
			if (mine && outcome.pid !== child.pid) endStarting(ctx.slot, mine.began, mine.expect);
			return outcome;
		}
		if (mine) endStarting(ctx.slot, mine.began, mine.expect);
		// A PowerShell that timed out at the same moment as the wait: its word is in a moment, and the error is not without the sentence that says WMI may still have started the server.
		if (!outcome && !note && child.started) await Promise.race([child.started, ctx.sleep(100)]);
		// The launch script found the folder owned by another account and created nothing: told as an `acl` start error (exit 3), not as a server that did not answer.
		if (refusal) {
			ctx.log.line("start-failed", { code: "acl", text: refusal });
			const startError = { at: new Date(ctx.now()).toISOString(), code: "acl" as const, text: refusal };
			// Not written to `start-error.json` (R13-F004): the folder is the one just found to be another account's, and nothing is created in it. The refusal is in the error and the JSON of `up`.
			throw new ServerError("start-failed", `acl: ${refusal}`, startError);
		}
		ctx.log.line("start-unanswered", { ms: ctx.now() - t0, exit: outcome ? String(outcome.exit) : "none" });
		throw failed(ctx, outcome, waitMs, note);
	} finally {
		child.release?.();
	}
}

/** Whether a request must pass the owner gate before it writes: not when a server is known to run in the folder (it wrote nothing of its own to get there, and a stop or a second `up` runs no PowerShell). */
export const needsGate = (seen: Probe) => !(seen.live || seen.denied || seen.runs === true);
/**
 * Takes `server.lock`, after the slot's folder is ready (on Windows protected: no file is created in an unprotected folder, nor in a folder another account owns: `gate`, R13). A folder that
 * cannot be protected is a start that cannot run here (`acl`, told with exit 3, and not written to a file: there is no protected folder to write it in); a busy lock is `busy`, whose `wait` is `lock`.
 */
export async function lockFor(ctx: Ctx, waitMs: number, deadline?: number, gate = true) {
	try {
		const left = () => (deadline === undefined ? undefined : within(ctx, deadline, 15_000)); // what is left when a native call starts, not when the check began: each runs after the one before used its share (SBIR-F001)
		// R13: nothing is created or changed in a folder that is another account's. An existing folder is gated BEFORE anything is made or changed in it (the owner is read once, and not again by
		// `prepare` for a wrong DACL); a folder `prepare` has just made (the first start ever) is gated right after it, before the lock, the placeholder, the log or `start-error.json`. Both are
		// no-ops where the owner was read for this folder already, and where a server is known to run (`gate` false).
		// The phase times the gate's own reads (R13-F006), not the folder preparation around them.
		let read = false, gateMs = 0;
		const gated = async () => {
			const t = ctx.now(), ms = left();
			try {
				if (await raced(Promise.resolve(ctx.gate(ctx.slot, ms)), ms)) read = true;
			} finally {
				gateMs += ctx.now() - t;
			}
		};
		if (gate) await gated();
		// The gate is also passed inside `prepare`, between the protect call and the mkdirs of a secondary slot; a no-op when the folder was read already.
		await ctx.prepare(ctx.slot, left(), gate ? gated : undefined);
		if (gate) await gated();
		if (read) ctx.log.line("phase", { name: "owner-gate", ms: gateMs });
	} catch (error) {
		throw aclRefusal(ctx, error as Error);
	}
	// Prepared just above: the lock only makes the folder again, with no second round of native calls.
	return takeLock(ctx.slot, ctx.by, { ...ctx.lock, prepare: (slot) => secretDir(slot.dir, dirname(slot.stateDir)) }, waitMs).catch((error) => {
		// A lock that cannot be opened is a start that cannot run here, said as it is (exit 3, `acl`): not a lock another start holds.
		if (error instanceof LockUnreadable) throw new ServerError("start-failed", `acl: ${error.message}`, { at: new Date(ctx.now()).toISOString(), code: "acl", text: error.message });
		throw new ServerError("busy", (error as Error).message, undefined, "lock");
	});
}
/** The wait for a lock that ends at `deadline`, and the error when the deadline came while the lock was being taken. */
const lockUntil = async (ctx: Ctx, deadline: number, gate = true) => {
	const lock = await lockFor(ctx, Math.max(0, deadline - ctx.now()), deadline, gate);
	if (ctx.now() >= deadline) {
		lock.release();
		// The lock was free and is ours: the time went on the folder (the owner read, its protection), which is the start's wait and not the lock's.
		throw new ServerError("start-failed", "the time given ran out while the state folder was checked and prepared", undefined, "start");
	}
	return lock;
};

export interface Ensured {
	server: "found" | "started"; record: ServerRecord;
	/** Set on a `found` server that runs and cannot be asked (it did not answer, and was not ended): what it is and what the boss does next. */
	unreachable?: string;
}
/**
 * Makes sure a server runs, for a session's look and for `up`: under `server.lock`, it looks again and starts one when `decide` says to. `boss`: the boss's own start
 * (`up`), which clears `stopped` first; a start that no one asked for leaves a stopped server alone.
 */
export async function ensure(ctx: Ctx, { boss = false, lockWaitMs = 0, deadline }: { boss?: boolean; lockWaitMs?: number; /** One time limit for the lock wait and the start wait together (`up --timeout`). */ deadline?: number } = {}): Promise<Ensured | { skipped: Verdict }> {
	// A server that is live is looked at without writing anything or reading an owner: the lock below needs no gate then, and a second `up` runs no PowerShell.
	const first = await probe(ctx, deadline), gate = needsGate(first);
	const lock = await (deadline === undefined ? lockFor(ctx, lockWaitMs, undefined, gate) : lockUntil(ctx, deadline, gate));
	try {
		let seen = await settleLegacy(ctx, await probe(ctx, deadline), deadline, first);
		if (boss && seen.record?.stopped && !seen.live && !seen.runs && clearStopped(ctx.slot, true)) seen = { ...seen, record: readRecord(ctx.slot) };
		const verdict = decide(ctx, seen);
		if (verdict.do === "nothing" && verdict.why === "live") return { server: "found", record: seen.record!, ...(seen.live || seen.denied ? {} : { unreachable: heldText(ctx, seen) }) };
		if (verdict.do !== "start") return { skipped: verdict };
		return { server: "started", record: await launch(ctx, { deadline }) };
	} finally {
		lock.release();
	}
}

/**
 * Ends a server of an older package that runs (its pid and start time are the record's) and cannot be asked to leave, because this package does not speak its handshake: a signal, as a restart sends
 * one to a server that does not exit. A signal is not a stop, so the server leaves no `stopped` mark and the record reads as a server that went down. The caller holds `server.lock`.
 * Returns whether it signalled the server and saw it exit. On Windows a start time cached for minutes is not trusted for a signal (a pid reused since; R13b-F004): unless this call's own probe read it
 * (`fresh`), it is forgotten and read again, and the read gets its own limit (`READ_MS`, cut to the deadline), not the 3 s of a look. A time that does not come, or is not the record's, signals nothing (false).
 */
async function endLegacy(ctx: Ctx, old: ServerRecord, deadline: number | undefined, fresh: boolean): Promise<boolean> {
	if (ctx.platform === "win32" && !fresh) {
		ctx.forgetStart(old.pid);
		const when = await startWithin(ctx, old.pid, READ_MS, deadline);
		if (when !== old.started) {
			ctx.log.line("legacy-skip", { pid: old.pid, by: ctx.by, read: when === undefined ? "none" : "other" });
			return false;
		}
	}
	ctx.log.line("legacy-term", { pid: old.pid, version: old.version, by: ctx.by });
	try { ctx.kill(old.pid, "SIGTERM"); } catch { /* gone meanwhile */ }
	const end = Math.min(ctx.now() + ctx.timers.exit, deadline ?? Infinity);
	while (ctx.alive(old.pid)) {
		if (ctx.now() >= end) throw new ServerError("exit-timeout", `the sb server of pi-straw-boss ${old.version} (pid ${old.pid}) speaks an older control protocol than this package's ${ctx.version} and did not exit when it was signalled; end that process (${endCommand(ctx.platform, old.pid)})`);
		await ctx.sleep(50);
	}
	return true;
}
/**
 * What every caller that holds `server.lock` does with a legacy server before it looks at the state: ends it, and looks again. Only a pid that was signalled and seen to leave clears the way. When the
 * signal was not given (a start time not read, or not the record's) the server is in doubt however the second look reads it, and it stays so (`unread`): nothing is started beside it and nothing is
 * marked stopped (R13c-F001). A time that was read and is not the record's is a pid reused since: that is positive evidence it is gone, and the second look says so. `earlier` is the look the caller made
 * before it took the lock.
 */
export async function settleLegacy(ctx: Ctx, seen: Probe, deadline?: number, earlier?: Probe): Promise<Probe> {
	if (!seen.legacy || !seen.record) return seen;
	// A start time that this very call read (its first look, before the lock, or this look) is as fresh as a signal needs; one cached from before it is read again.
	const sameRead = earlier?.startRead === true && earlier.record?.pid === seen.record.pid && earlier.record.started === seen.record.started;
	const ended = await endLegacy(ctx, seen.record, deadline, seen.startRead === true || sameRead);
	const again = await probe(ctx, deadline);
	return ended || again.live || !again.runs ? again : { ...again, legacy: undefined, unread: true };
}

/**
 * R13d, the one rule of every start and every `stopped` mark: while server.json names a pid that runs and does not answer hello, nothing starts a server and nothing marks the record stopped, unless
 * that pid was signalled by this process and seen to exit (then it does not run). The callers decide what to say; this is what stops them. It looks again, under the lock, at the record as it is now, so a caller with an old or
 * partial picture (a skipped signal, a start time not read, a server that answers nothing) cannot start beside a server that may run. Throws `unreachable`, with the words that name what to do.
 */
async function assertNoOwner(ctx: Ctx, deadline?: number): Promise<void> {
	const seen = await probe(ctx, deadline);
	// A server that answers hello is the one case a started child sees for itself (its `taken` check says hello to it, and leaves): `launch` returns that server. Anything that runs and does not
	// answer is what a child cannot see (a handshake it does not speak, a stuck loop), so it is not left to the child.
	const held = heldError(ctx, seen);
	if (held) throw held;
}
/** The one predicate of the rule: the record's process runs and does not answer hello. The error that says so, or undefined (`assertNoOwner`, and `serve` in cli.ts, use this and no copy of it). */
export const heldError = (ctx: Pick<Ctx, "platform">, seen: Pick<Probe, "record" | "live" | "runs" | "denied" | "unread">): ServerError | undefined =>
	seen.runs && !seen.live && seen.record ? new ServerError("unreachable", seen.denied ? unreachableText(seen.record) : heldText(ctx, seen)) : undefined;
/** Marks the record stopped (the server did not, or there is none to ask); under the rule above. */
async function markStopped(ctx: Ctx, deadline?: number): Promise<void> {
	await assertNoOwner(ctx, deadline);
	updateRecord(ctx.slot, (r) => (r.stopped ? undefined : { ...r, stopped: true }));
}

/** Asks the live server to restart, touches `restarting.since` while it goes, and waits for it to exit. The caller holds `server.lock`. Returns the `began` of the restart. */
async function retire(ctx: Ctx, old: ServerRecord, reason: string, counts: boolean, deadline?: number, limit = false): Promise<string> {
	let reply: Reply | undefined;
	try {
		// `counts`: whether this restart is one the once-a-minute limit counts (an agent's, the boss's, a shell's; not an upgrade or a serve takeover).
		reply = (await callControl(old.socket, old.secret, { cmd: "restart", reason, by: ctx.by, counts, ...(limit ? { limit } : {}) }, within(ctx, deadline, 5000))).reply;
	} catch (error) {
		throw new ServerError("unreachable", `the sb server did not take the restart: ${(error as Error).message}`);
	}
	// The server enforces the once-a-minute limit itself (B5): the requester's own check under the lock stays as the first line.
	if (typeof reply?.error === "string" && reply.error.startsWith("rate:")) throw new ServerError("rate", reply.error.slice(5).trim());
	if (!reply?.ok) throw new ServerError(reply?.error === "restarting" ? "restarting" : "unreachable", `the sb server refused the restart: ${String(reply?.error ?? "no answer")}`);
	const record = readRecord(ctx.slot), phase = ctx.now();
	const began = record?.restarting?.began ?? new Date(phase).toISOString();
	const end = Math.min(phase + ctx.timers.exit, deadline ?? Infinity);
	const touch = restartTouch(ctx.slot, ctx.timers.touch, phase, began, old);
	let termed = false;
	while (ctx.alive(old.pid)) {
		const now = ctx.now();
		if (deadline !== undefined && now >= deadline) throw new ServerError("exit-timeout", `the old sb server (pid ${old.pid}) did not exit before the time given ran out`, undefined, "exit");
		touch(now, record);
		if (ctx.now() >= end) {
			// It said it would exit within 10 s: a server that does not is stuck, and a signal is the way a supervisor would stop it too.
			if (termed) throw new ServerError("exit-timeout", `the old sb server (pid ${old.pid}) did not exit after the restart was asked`);
			termed = true;
			ctx.log.line("restart-term", { pid: old.pid, by: ctx.by });
			try { ctx.kill(old.pid, "SIGTERM"); } catch { /* gone meanwhile */ }
			await ctx.sleep(ctx.timers.exit / 2);
			continue;
		}
		await ctx.sleep(50);
	}
	return began;
}

export interface Restarted { server: "started" | "restarted" | "upgraded"; record: ServerRecord }
/** What a restart holds `server.lock` with: it lets go while it waits for a supervisor, and takes the lock again for the launch that follows. */
interface Hold { release(): void; retake(): Promise<void> }
export interface RestartOptions {
	reason: string;
	downgrade?: boolean;
	upgrade?: boolean;
	lockWaitMs?: number;
	/** One time limit for the lock wait, the old server's exit, and the start wait together (`up --timeout`); it replaces `lockWaitMs`. */
	deadline?: number;
	boss?: boolean;
	/** An agent's restart: refused under the lock when the last restart that counts was less than a minute ago. */
	limit?: boolean;
	/** Whether this restart counts for that limit; an upgrade does not by default. */
	counts?: boolean;
}
/**
 * Every restart goes the same way (`restart`, `upgrade`, `up`'s desk restart): the requester takes `server.lock` and holds it until the new server answers hello; asks the old
 * server to restart with a reason; touches `restarting.since` every 2 s; and starts the new server from its own package, never from one older than the recorded `version`
 * (unless `downgrade`). A server that is down is started instead. The new one binds the GUI port of the record when it is free, under the token the last listener stored (D27; a new one when a port moved), registers its identities, and clears `restarting`.
 */
export async function restart(ctx: Ctx, { reason, downgrade = false, upgrade = false, lockWaitMs = lockWaitFor(ctx), deadline, boss = false, limit = false, counts = !upgrade }: RestartOptions): Promise<Restarted> {
	const first = await probe(ctx, deadline), gate = needsGate(first);
	let lock = await (deadline === undefined ? lockFor(ctx, lockWaitMs, undefined, gate) : lockUntil(ctx, deadline, gate));
	const hold: Hold = { release: () => lock.release(), retake: async () => void (lock = await lockFor(ctx, deadline === undefined ? ctx.timers.start : Math.max(0, Math.min(ctx.timers.start, deadline - ctx.now())), deadline)) };
	try {
		return await restartLocked(ctx, { reason, downgrade, upgrade, boss, limit, counts, deadline }, hold, first);
	} finally {
		lock.release();
	}
}
/** The restart itself; the caller holds `server.lock`. */
const refuseGap = (ctx: Ctx, gap: string): never => { throw new ServerError("busy", `the sb server goes on as it is: the package at ${rootOfCli(ctx.cli)} is not whole on disk (missing: ${gap}). An npm install may still run there; when none does, install the package again`); };
async function restartLocked(ctx: Ctx, { reason, downgrade, upgrade, boss, limit, counts, deadline }: Required<Omit<RestartOptions, "lockWaitMs" | "deadline">> & { deadline?: number }, hold: Hold, first: Probe): Promise<Restarted> {
	const seen = await settleLegacy(ctx, await probe(ctx, deadline), deadline, first);
	const record = seen.record;
	if (record && record.herdr !== ctx.slot.herdr) throw new ServerError("herdr", `the sb server record names another Herdr socket (${record.herdr}), not ${ctx.slot.herdr}`);
	// The server runs in the broker scope it was started in, and a requester in another one would move it there: it uses none, and restarts none.
	if (record && (seen.live || seen.runs === true) && !sameBroker(record.intercom, intercomOf(ctx.env, ctx.platform))) throw new ServerError("scope", "the sb server runs in another pi-intercom scope or transport than this process, so this process does not restart it");
	if (seen.denied) throw new ServerError("unreachable", unreachableText(record!));
	if (seen.runs && !seen.live) throw new ServerError("unreachable", heldText(ctx, seen));
	if (record?.stopped && !seen.live && !boss) throw new ServerError("stopped", "the sb server was stopped on purpose; /boss server or `cli.mjs up` starts it again");
	if (record && newer(record.version, ctx.version) && !downgrade) throw new ServerError("older", `the sb server runs pi-straw-boss ${record.version}, newer than this package's ${ctx.version}; a restart from an older package needs --downgrade`);
	if (boss) clearStopped(ctx.slot, true); // the server's own stop only: a GUI stopped on purpose stays so until /boss gui or `cli.mjs up`
	const done = (found: ServerRecord): Restarted => ({ server: upgrade ? "upgraded" : "restarted", record: found });
	const old = record && { pid: record.pid, secret: record.secret };
	// A server that is down starts, whatever the limit says. A `serve` server down with a fresh `restarting` is between two lives of a supervisor, which another requester is
	// waiting on: this one waits for that serve as well, and launches a detached server only when none came.
	if (!seen.live || !record) {
		if (record?.mode === "serve" && restartingFresh(record, ctx.now())) {
			const back = await supervised(ctx, hold, old!, undefined, deadline);
			if (back) return done(back);
		}
		return { server: "started", record: await launch(ctx, { deadline }) };
	}
	if (limit && !boss && record.lastRestart) {
		const last = Date.parse(record.lastRestart.at);
		if (Number.isFinite(last) && ctx.now() - last < RESTART_EVERY_MS) throw new ServerError("rate", `The sb server was restarted ${Math.round((ctx.now() - last) / 1000)} s ago (${record.lastRestart.reason}, by ${record.lastRestart.by}); restarts are taken once a minute at most.`);
	}
	// The live server is the one that works: it is not given up for a package that npm has not finished, or broke. A look asks again a minute later.
	const gap = packageGap(rootOfCli(ctx.cli));
	if (gap) (ctx.log.line("restart-deferred", { why: `the package is not whole: ${gap}`, by: ctx.by }), refuseGap(ctx, gap));
	const began = await retire(ctx, record, reason, counts, deadline, limit && !boss);
	if (record.mode === "serve") {
		const back = await supervised(ctx, hold, old!, began, deadline);
		if (back) return done(back);
	}
	return { server: upgrade ? "upgraded" : "restarted", record: await launch(ctx, { began, old, deadline }) };
}
/**
 * A supervisor starts a `serve` server again (it exited with the code it restarts on), and that `serve` takes `server.lock` to run: the requester lets go of the lock for the
 * wait, keeps `restarting` fresh (`began` is the restart it asked for; a requester that only waits touches nothing), and takes the lock again only to start a server itself when
 * none came. Gives the server that came, or undefined with the lock held again.
 */
async function supervised(ctx: Ctx, hold: Hold, old: Replaced, began: string | undefined, deadline?: number): Promise<ServerRecord | undefined> {
	void (hold.release(), ctx.log.line("restart-supervisor-wait", { by: ctx.by, pid: old.pid, ms: ctx.timers.supervisor }));
	const back = await waitReady(ctx, ctx.timers.supervisor, { old, began, deadline });
	if (back && "pid" in back) return back;
	try {
		await hold.retake();
	} catch (error) {
		// A `serve` that took the lock holds it while it starts, and may hold it past the budget: the restart has worked if the server it starts answers.
		if (!(error instanceof ServerError && error.code === "busy")) throw error;
		const started = await waitReady(ctx, ctx.timers.start, { old, deadline });
		if (started && "pid" in started) return started;
		throw error;
	}
	const again = await probe(ctx, deadline);
	if (again.live && again.record && again.record.pid !== old.pid) {
		// A `serve` that took the lock in the gap is starting: wait for it as for any new server.
		const started = await waitReady(ctx, ctx.timers.start, { old, began, deadline });
		if (started && "pid" in started) return started;
	}
	return undefined;
}

export interface Stopped { outcome: "stopped" | "already-down" }
/**
 * A stop on purpose: under the lock, the server writes `stopped`, ends its work, and exits. A `serve` server refuses (its supervisor is what stops it). With no server
 * running, a record that is not yet marked is marked, so no session starts the server again unasked.
 */
export async function stop(ctx: Ctx): Promise<Stopped> {
	const t0 = ctx.now();
	// A state folder that is not the caller's (made by an elevated run, say) cannot be protected or locked from here, and a stop cannot be made without the lock: it says so, and where the server can be
	// stopped from, instead of leaving only the ACL text (VM pass 4, F8).
	// A server that is down is marked stopped, which writes into the folder: the owner gate comes first. A live one is stopped with no PowerShell.
	const first = await probe(ctx), gate = needsGate(first);
	const lock = await lockFor(ctx, lockWaitFor(ctx), undefined, gate).catch((error: unknown) => {
		// Only for the refusals that say the folder is another account's (the owner read, or the protect step's exit 5); a link, a foreign ACE, an unreadable lock or a timeout keep their own words.
		if (error instanceof ServerError && error.code === "start-failed" && error.startError?.code === "acl" && /\(protect step, exit (?:5|1307|1314)\b|belongs to another account/.test(error.startError.text)) {
			throw new ServerError("start-failed", `${error.message} (the stop needs the folder: a server that runs in it was started by another account, so stop it from that account, an elevated shell for an elevated run, or end its process)`, error.startError);
		}
		throw error;
	});
	const locked = ctx.now();
	try {
		const seen = await settleLegacy(ctx, await probe(ctx), undefined, first);
		const probed = ctx.now();
		// As for a restart: the server runs in the broker scope it was started in, and a stop from another one is not its requester's to give.
		if (seen.record && (seen.live || seen.runs === true) && !sameBroker(seen.record.intercom, intercomOf(ctx.env, ctx.platform))) throw new ServerError("scope", "the sb server runs in another pi-intercom scope or transport than this process, so this process does not stop it");
		// Running but refused for lack of permission: not down, and not marked stopped.
		if (seen.denied && seen.record) throw new ServerError("unreachable", unreachableText(seen.record));
		// Running and not answering is not down: nothing is marked stopped for it (R13d).
		if (seen.runs && !seen.live && seen.record) throw new ServerError("unreachable", heldText(ctx, seen));
		if (!seen.live || !seen.record) {
			if (seen.record && !seen.record.stopped) await markStopped(ctx);
			return { outcome: "already-down" };
		}
		if (seen.record.mode === "serve") throw new ServerError("serve", "the sb server runs under a supervisor (cli.mjs serve): stop the supervisor instead (launchctl bootout …, systemctl --user stop …)");
		let reply: Reply | undefined;
		try {
			reply = (await callControl(seen.record.socket, seen.record.secret, { cmd: "stop", by: ctx.by }, 5000)).reply;
		} catch (error) {
			throw new ServerError("unreachable", `the sb server did not take the stop: ${(error as Error).message}`);
		}
		if (reply && !reply.ok) throw new ServerError(reply.error === "serve" ? "serve" : "unreachable", `the sb server refused the stop: ${String(reply.error)}`);
		const replied = ctx.now(), end = replied + ctx.timers.exit + (ctx.platform === "win32" ? 8000 : 0); // Windows: the server waits 8 s more for its runs' pi to leave on its own (runs.ts runTimersFor)
		while (ctx.alive(seen.record.pid) && ctx.now() < end) await ctx.sleep(50);
		if (ctx.alive(seen.record.pid)) throw new ServerError("exit-timeout", `the sb server (pid ${seen.record.pid}) did not exit after the stop was asked`);
		// The server marks it itself on its way out; a server that died first leaves the mark to this requester.
		await markStopped(ctx);
		// Where a stop spends its time (a slow one on Windows was 7 to 12 s): the lock, the look at the server, the request, and the wait for the process to be gone.
		ctx.log.line("stop-done", { lockMs: locked - t0, probeMs: probed - locked, replyMs: replied - probed, exitMs: ctx.now() - replied });
		return { outcome: "stopped" };
	} finally {
		lock.release();
	}
}

/**
 * What `serve` does with a live detached server: hands over by the restart path and waits for it to leave. The caller holds `server.lock` and goes on to run as the server.
 * It never replaces a server of a newer package, nor one in another broker scope, as no other restart does.
 */
export async function takeOver(ctx: Ctx, old: ServerRecord): Promise<void> {
	if (!sameBroker(old.intercom, intercomOf(ctx.env, ctx.platform))) throw new ServerError("scope", "the sb server runs in another pi-intercom scope or transport than this serve, so serve does not take it over");
	if (newer(old.version, ctx.version)) throw new ServerError("older", `the sb server runs pi-straw-boss ${old.version}, newer than this serve's ${ctx.version}; serve never replaces a newer server`);
	await retire(ctx, old, "serve takes over", false);
}

/** What is said of a server that runs and refused this process (VM pass 5, F11). */
export const unreachableText = (record: Pick<ServerRecord, "pid" | "detach">) =>
	`the sb server (pid ${record.pid}) runs but this process may not reach it: it was probably started from an elevated pi or shell, and this one is not elevated; stop or restart it from an elevated shell`;

/** The program that ends a process, as the boss types it. */
const endCommand = (platform: NodeJS.Platform, pid: number) => (platform === "win32" ? `taskkill /F /PID ${pid}` : `kill ${pid}, and kill -9 ${pid} if it is still there after a few seconds`);
/**
 * What is said of a server that runs and was left alone: it did not answer this package's handshake (R13b-F001, R13c-F001), or answered nothing at all (R13d). Nothing is started beside it and
 * nothing is signalled. `unread`: its start time could not be read (or not in time), so it is not known whether the process is the record's; a look reads it again by itself. The words name what the
 * boss does when it stays.
 */
export function heldText(ctx: Pick<Ctx, "platform">, seen: Pick<Probe, "record" | "unread">): string {
	const { pid, version } = seen.record!, end = endCommand(ctx.platform, pid);
	return seen.unread
		? `the sb server (pid ${pid}) of pi-straw-boss ${version} did not answer this package's control handshake, and the start time of that process could not be read, so it is not known whether it is the server of the record; it is left alone and nothing is started beside it. The next look reads it again by itself; if this stays, end the process (${end}), then start the server with /boss server or \`cli.mjs up\``
		: `the sb server (pid ${pid}) of pi-straw-boss ${version} runs but did not answer hello; it is left alone and nothing is started beside it. A server that is only slow answers by itself; if this stays, end the process (${end}), then start the server with /boss server or \`cli.mjs up\``;
}

/** The state of the server for a shell, from the files and a hello (docs/specs/2026-10-26-sb-backend.md, States for a shell). */
export type State = "live" | "restarting" | "stopped" | "gui-stopped" | "gone";
export function stateOf(ctx: Pick<Ctx, "now">, seen: Pick<Probe, "record" | "live" | "denied" | "unread" | "runs">): State {
	const { record } = seen, live = seen.live || seen.denied === true || seen.unread === true || seen.runs === true;
	if (!record) return "gone";
	if (record.stopped) return "stopped";
	if (restartingFresh(record, ctx.now())) return "restarting";
	// A server that runs with its GUI stopped on purpose (`/boss gui stop`) is still live, but its URL does not answer: a shell runs `up`, which starts the GUI again.
	return live ? (record.gui?.stopped ? "gui-stopped" : "live") : "gone";
}

/**
 * What `cli.mjs status` prints and `boss_server status` answers: the state, the record's facts a shell may read (never the secret, the socket, or the GUI's token, which opens the boss's page: `url` asks for its address by name), the live server's own account
 * of its work, and, for a server that is gone, the start-error of the last attempt. Works with the server down, from the files.
 */
export async function describe(ctx: Ctx, { url = false } = {}): Promise<Record<string, unknown>> {
	const seen = await probe(ctx), record = seen.record, state = stateOf(ctx, seen);
	// The last start's error is a file of the folder: read only once the folder is judged, and not at all when it was not there to be judged for (b1f-F004, R2-F002).
	let startError: StartError | undefined;
	if (existsSync(fileOf(ctx.slot, "startError"))) {
		await passGate(ctx);
		startError = readStartError(ctx.slot);
	}
	let more: Record<string, unknown> = { towers: [], head: null, link: null };
	if (seen.live && record) {
		try {
			const { reply } = await callControl(record.socket, record.secret, { cmd: "status" }, 3000);
			const { remote, lan } = (reply?.gui ?? {}) as { remote?: unknown; lan?: unknown };
			if (reply?.ok) more = { uptimeMs: reply.uptimeMs, towers: reply.towers ?? [], head: reply.head ?? null, link: reply.link ?? null, ...(remote ? { remote } : {}), ...(lan ? { lan } : {}) };
		} catch { /* the server went while it was asked */ }
	}
	return {
		state, package: ctx.version, primary: ctx.slot.primary, herdr: ctx.slot.herdr, log: fileOf(ctx.slot, "log"),
		...(record ? {
			pid: record.pid, ...(record.started ? { started: record.started } : {}), version: record.version, mode: record.mode, desk: record.desk,
			...(record.stopped ? { stopped: true } : {}), ...(record.restarting ? { restarting: record.restarting } : {}), ...(record.lastError ? { lastError: record.lastError } : {}),
			...(record.lastRestart ? { lastRestart: record.lastRestart } : {}), ...(record.gui ? { gui: { port: record.gui.port, ...(record.gui.stopped === undefined ? {} : { stopped: record.gui.stopped }) }, ...(url ? { url: guiUrl(record) } : {}) } : {}),
			...(record.detach ? { detach: record.detach, ...(record.detachFailure ? { detachFailure: record.detachFailure } : {}) } : {}), ...(detachWarning(record) ? { warning: detachWarning(record) } : {}),
			...(seen.denied ? { reachable: false, warning: unreachableText(record) } : {}),
			...(seen.runs && !seen.live && !seen.denied && !seen.legacy ? { reachable: false, warning: heldText(ctx, seen) } : {}),
			...(seen.legacy ? { reachable: false, warning: `the sb server (pid ${record.pid}) runs pi-straw-boss ${record.version}, whose control protocol this package (${ctx.version}) does not speak; a session start or restart signals it to end and replaces it, unless that cannot be done (its start time is not read in time): then it is left alone and nothing is started beside it, and the process is ended by hand (${endCommand(ctx.platform, record.pid)})` } : {}),
		} : {}),
		...(state === "gone" && startError ? { startError } : {}), ...more,
	};
}
/** What to tell about a server that was started by a plain spawn after the start outside the starter's job failed: it dies with the pane or ssh session that started it. */
export function detachWarning(record: Pick<ServerRecord, "detach" | "detachFailure"> | undefined): string | undefined {
	if (record?.detach === "direct") return `the sb server was started without leaving its starter's job (${record.detachFailure ?? "WMI did not start it"}), so it ends with the pane or ssh session that started it`;
	if (record?.detach === "wmi-in-job") return "the sb server was started through WMI, but the job it is in did not allow it to break away, so it stays in the WMI provider host's job and ends with that job's limits";
	return undefined;
}
/** The GUI's URL; null while the server has not started one. */
export const guiUrl = (record: ServerRecord | undefined) => (record?.gui ? `http://127.0.0.1:${record.gui.port}/${record.gui.token}/` : null);

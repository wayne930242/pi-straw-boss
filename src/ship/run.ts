import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { writeJson } from "../capacity.ts";
import { createProcs, type Look, type Procs, type Tracked } from "../jobs/proc.ts";
import { readLines } from "../lineboard.ts";
import { PRIVATE_KEY, redact } from "../past/line.ts";
import { endGroup, endLeft } from "../procs/group.ts";
import { forgetOwned, noteOwned } from "../procs/killguard.ts";
import { readTable } from "../procs/table.ts";
import { awakeStep, type Stamp } from "../server/awake.ts";
import { beganOf } from "../startof.ts";
import type { Turn } from "./decision.ts";
import { runDir, shipDir } from "./store.ts";
import { TURNS } from "./words.ts";

// The commands of a lane (docs/specs/2027-01-01-ship-registry.md, "How commands run", "Crash of the server"). Each runs detached under a wrapper of its own, `cli.mjs ship exec --id <registry>/<run>`, so a server that goes
// does not take it along: the wrapper keeps the log and the time limit and writes `exit.json`, by which the next server knows how it ended. A guard or gate step runs inside `heavy run`; `merge` holds no slot.

export interface Command { command: string; cwd: string; limitMs: number; /** Takes a heavy slot, under this label. */ heavy?: string;
	/** The turn may come hours later. `ship look` checks the decision again (seen.ts). */ turn?: Turn }
export interface Exit { /** `null`: a signal ended it, so nobody knows how it would have ended. */ code: number | null; /** It was told to end. */ stopped?: true; /** It ran into its limit. */ late?: true; at: number }
export interface Runner {
	start(run: string, c: Command, env: NodeJS.ProcessEnv): void;
	exit(run: string): Exit | undefined;
	/** The process of a run that has no exit yet. */
	look(run: string): Promise<Look["state"]>;
	stop(run: string): Promise<void>;
}
const json = <T>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return undefined; } };
/** The server's own environment without the marks of a session, a turn or a slot it may have been started in. MSBuild's nodes end with their build: one left in a command's group would be lent to another project's build, and ended under it. */
export const commandEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ MSBUILDDISABLENODEREUSE: "1", ...Object.fromEntries(Object.entries(env).filter(([k]) => !/^(GIT_|PI_SUBAGENT_|PI_INTERCOM_|HERDR_|STRAW_BOSS_(RUN_|ROLE|OWNER)|SB_(SESSION_|TOP_SESSION|TURN_|HEAVY_|TODO|TIER))/.test(k))) });

/** The runs of one registry, as processes. `ended` hears of one this server started as it ends. */
export function createRunner(o: { dir: string; id: string; cli: string; ended(): void; procs?: Procs }): Runner {
	const procs = o.procs ?? createProcs(), at = (run: string) => runDir(o.dir, run), owner = (run: string) => `ship-${run}`;
	const find = async (r: Tracked): Promise<Look> => (await procs.look([r]))[0]!;
	/** The wrapper; where that is gone, the command it started and left behind, and where that was a `heavy run` which is gone too, the program in its slot. The wrapper wrote its pid down: the mark they share cannot be read off a system shell on macOS. */
	const seen = async (run: string): Promise<Look & { left?: true }> => {
		const own = json<Tracked>(join(at(run), "proc.json")), look = await find({ ...own, owner: owner(run) });
		if (look.state !== "gone" || own?.pid === undefined) return look;
		const child = await find({ ...json<Tracked>(join(at(run), "child.json")), owner: owner(run) }), program = child.state === "gone" ? json<Tracked>(join(at(run), "slot.json")) : undefined;
		return { ...(program?.pid !== undefined && program.started !== undefined ? await find({ ...program, owner: owner(run) }) : child), left: true };
	};
	return {
		start(run, c, env) {
			mkdirSync(at(run), { recursive: true, mode: 0o700 });
			writeJson(at(run), "command.json", c);
			const keep = (over: Partial<Tracked>) => writeJson(at(run), "proc.json", { ...json<Tracked>(join(at(run), "proc.json")), ...over });
			const child = procs.start({ file: process.execPath, args: [o.cli, "ship", "exec", "--id", `${o.id}/${run}`], cwd: c.cwd, env, pipes: false, owner: owner(run) }, { mark: () => undefined, pid: (pid) => keep({ pid }), started: (started, birth) => keep({ started, ...(birth ? { birth } : {}) }) });
			child.once("error", o.ended).once("exit", o.ended);
		},
		exit: (run) => json<Exit>(join(at(run), "exit.json")),
		async look(run) { const look = await seen(run); if (look.state === "live" && look.left) await procs.stop(look.ref); return look.state; }, // nobody keeps the word of a command without its wrapper: it ends before the step runs again
		async stop(run) { const look = await seen(run); if (look.state === "live") await procs.stop(look.ref); },
	};
}

const SH = "/bin/sh", LOOK_MS = 5000, GRACE_MS = 6000, /** How long what a command left behind may take to end, and its pipes to close. */ LEFT_MS = 2000, OUT_MAX = 64 << 20, PROGRESS = /^\{"progress":/;
export interface ExecIo { stateDir: string; env: NodeJS.ProcessEnv; err(text: string): void; cli?: string; lookMs?: number; signals?(leave: () => void): void; /** Whether the command waits in a line of sb now (`inLine`). */ waits?(): Promise<boolean> }
/** The registry's folder and the run that `ship <verb> --id <registry>/<run>` names. */
export function runAt(argv: readonly string[], verb: string, stateDir: string): { dir: string; run: string } | undefined {
	const [, id, run] = /^([\w.-]+-[0-9a-f]{8})\/(r[0-9a-f]{12})$/.exec(argv[0] === verb && argv[1] === "--id" ? argv[2] ?? "" : "") ?? [];
	return id && run ? { dir: join(shipDir(stateDir), id), run } : undefined;
}
/** `cli.mjs ship exec --id <registry>/<run>`: runs the command the server wrote down, and says how it ended. */
export async function runShipExec(argv: string[], io: ExecIo): Promise<number> {
	const named = runAt(argv, "exec", io.stateDir), run = named?.run, dir = named ? runDir(named.dir, named.run) : "", c = dir ? json<Command>(join(dir, "command.json")) : undefined;
	if (!c) return (io.err("usage: cli.mjs ship exec --id REGISTRY/RUN   (the sb server starts it; nobody else does)\n"), 2);
	(io.signals ?? ((leave) => (["SIGTERM", "SIGINT", "SIGHUP"] as const).forEach((s) => process.on(s, leave))))(() => stop({ stopped: true })); // heard before anything is started
	const log = openSync(join(dir, "out.log"), "a", 0o600), slot = join(dir, "slot.json"), args = ["-c", c.command];
	const child = c.heavy === undefined ? spawn(SH, args, { cwd: c.cwd, env: io.env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
		: spawn(process.execPath, [io.cli ?? process.argv[1]!, "heavy", "run", "--class", "test", "--tier", "urgent", "--session", `ship:${run}`, "--name", c.heavy, "--label", c.heavy, "--", SH, ...args], { cwd: c.cwd, env: { ...io.env, SB_HEAVY_SLOT_FILE: slot, SB_HEAVY_SLOT_BEGAN: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	noteOwned(child.pid);
	if (child.pid !== undefined) writeJson(dir, "child.json", { pid: child.pid, ...beganOf(child.pid) });
	let size = 0, carry = "";
	const write = (text: string) => { if (size < OUT_MAX) size += writeSync(log, text); };
	for (const out of [child.stdout, child.stderr]) out.setEncoding("utf8");
	child.stderr.on("data", write);
	child.stdout.on("data", (chunk: string) => { const lines = (carry + chunk).split("\n"); carry = lines.pop()!; for (const l of lines) if (!PROGRESS.test(l)) write(`${l}\n`); }); // heavy run's own progress is no word of the command
	const ended = new Promise<number | null>((done) => { child.once("exit", done).once("error", (error) => (write(`sb: ${error.message}\n`), done(127))); }), closed = new Promise<void>((done) => child.once("close", () => done()));
	let how: Pick<Exit, "stopped" | "late"> = {}, over = false;
	const stop = (why: typeof how) => { if (!over && !how.stopped && !how.late) (how = why, void endGroup(child, { group: true, graceMs: GRACE_MS })); }; // heavy run ends its program's own group
	const every = io.lookMs ?? LOOK_MS, stamp = (): Stamp => ({ wall: Date.now(), mono: performance.now() }), waits = io.waits ?? (() => inLine(io, process.pid));
	let used = 0, last = stamp(), looking = false;
	const timer = setInterval(() => void (async () => {
		if (looking) return;
		looking = true;
		try {
			const now = stamp(), step = awakeStep(last, now, every);
			last = now;
			if ((c.heavy !== undefined && !json(slot)) || await waits()) return; // it waits for a slot, or its turn on a line
			used += step;
			if (used > c.limitMs && !how.late && !over) (write(`\nsb: stopped after ${Math.round(c.limitMs / 60_000)} minutes, the limit\n`), stop({ late: true }));
		} finally { looking = false; }
	})(), every);
	const code = await ended;
	over = true;
	clearInterval(timer);
	if (child.pid !== undefined) forgetOwned(child.pid);
	// Its shell's end is the command's: a server it left running holds the pipes and would hold the lane. What is in its group ends; what went into a group of its own only loses the log.
	// A `heavy run` that was killed left its program running: that is known by when it started, and ends too.
	const own: { pid?: number | undefined; started?: string; birth?: string } | undefined = c.heavy === undefined ? { pid: child.pid } : json(slot);
	await Promise.all([own?.pid === undefined ? undefined : endLeft(own.pid, LEFT_MS, own).catch((error: Error) => write(`sb: what it left running was not ended: ${error.message}\n`)), new Promise<void>((done) => { const wait = setTimeout(done, LEFT_MS); void closed.then(() => (clearTimeout(wait), done())); })]);
	for (const out of [child.stdout, child.stderr]) out.destroy();
	if (carry && !PROGRESS.test(carry)) write(carry);
	closeSync(log);
	writeJson(dir, "exit.json", { code, ...how, at: Date.now() } satisfies Exit);
	return 0;
}
/** Whether a command below `pid` waits for its turn on a resource line. */
async function inLine(io: Pick<ExecIo, "stateDir" | "env">, pid: number): Promise<boolean> {
	try {
		const waiters = readLines(io.stateDir, io.env).flatMap((l) => l.look.waiters.map((w) => w.entry.pid));
		if (!waiters.length) return false;
		const up = new Map((await readTable() ?? []).map((p) => [p.pid, p.ppid]));
		return waiters.some((w) => { for (let at: number | undefined = w, n = 0; at !== undefined && at > 1 && n < 64; at = up.get(at), n++) if (at === pid) return true; return false; });
	} catch { return false; }
}

/** How much of a log the page gets. */
export const LOG_LINES = 200, LOG_BYTES = 64 << 10;
const TAIL = 256 << 10, LINE = 300, /** What would act on a screen: control characters and line separators. */ CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, /** A name such as `TypeError` counts only at the start of its line: tests that passed are named after errors too. */ FAILS = /\b(errors?|fail(ed|ure|s|ing)?|fatal|panic(ked)?|assert\w*|exception|not ok)\b|^\s*[\w.$]*(error|exception)(?=:| \[|$)|✖|✗|✘|×/i;
/** A line as far as it is read for what may be shown: twice as long, and not ending within a word, so that no piece of a credential on the cut goes unknown. */
const start = (l: string): string => (l.length > 2 * LINE ? l.slice(0, 2 * LINE).replace(/(?<=[^\w+/=-])[\w+/=-]{1,63}$/, "") : l);
/** The end of a run's log as lines of plain text. */
function tailOf(dir: string, run: string): string[] {
	const file = join(runDir(dir, run), "out.log");
	let fd: number | undefined;
	try {
		const size = statSync(file).size, buf = Buffer.alloc(Math.min(size, TAIL));
		fd = openSync(file, "r");
		readSync(fd, buf, 0, buf.length, size - buf.length);
		const text = stripVTControlCharacters(buf.toString("utf8")), rest = size > buf.length ? text.slice(text.search(/[\r\n]/) + 1) : text; // the first line of a tail is a piece of one; it stays where nothing comes after it
		return (rest.trim() ? rest : text).replace(PRIVATE_KEY, "…").split(/\r?\n|\r/).map((l) => l.replace(CONTROLS, "").replace(TURNS, "").trimEnd()).filter(Boolean).map(start);
	} catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}
/** A line as it may be read: by him, and by the agent who is told. Line by line, since `redact` takes seconds for a text that is full of hashes. */
const shown = (l: string): string => redact(l).slice(0, LINE);
/** The end of a run's log, as it may be read. */
export const logLines = (dir: string, run: string, max = 200): string[] => tailOf(dir, run).slice(-max).map(shown);
function idsIn(dir: string, run: string, what: RegExp): string[] {
	let text = "";
	try { text = stripVTControlCharacters(readFileSync(join(runDir(dir, run), "out.log"), "utf8")); } catch { /* it printed nothing */ }
	return [...new Set([...text.toLowerCase().matchAll(what)].map((m) => m[1]!))];
}
/** The words of a log that could be a commit: 7 to 40 hex digits, neither part of a longer word nor of an id with dashes. */
export const hexWords = (dir: string, run: string): string[] => idsIn(dir, run, /(?<![\w-])([0-9a-f]{7,40})(?![\w-])/g);
/** The ids a log names on purpose, each after `ship-cut:` on the same line. */
export const cutWords = (dir: string, run: string): string[] => idsIn(dir, run, /ship-cut:[ \t]*([0-9a-f]{7,40})(?![\w-])/g);
/** The end of a run's log for the page, within its lines and its bytes; undefined when there is no log. */
export function logTail(dir: string, run: string): string[] | undefined {
	if (!existsSync(join(runDir(dir, run), "out.log"))) return undefined;
	const lines = logLines(dir, run, LOG_LINES);
	let bytes = 0;
	const from = lines.findLastIndex((l) => (bytes += Buffer.byteLength(l) + 1) > LOG_BYTES);
	return lines.slice(from + 1);
}
/** The line of a log that says what failed, else its last one. A command that passed or said "not now" is known by its last. */
export function wordOf(dir: string, run: string, failed: boolean): string | undefined {
	const lines = tailOf(dir, run), said = (failed ? lines.find((l) => FAILS.test(l) && !/\b0 (errors?|fail)|\b(fail|errors?):? 0\b/i.test(l)) : undefined) ?? lines.at(-1);
	return said && shown(said);
}

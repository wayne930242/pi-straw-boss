import { basename, resolve } from "node:path";
import { clock } from "../capacity.ts";
import { resolveExe } from "../exe.mjs";
import { heavyOf } from "../heavy.ts";
import { type HeavyHold, holdReader, holdText, idsOf, waitsText } from "../heavyhold.ts";
import type { Holder as SlotHolder } from "../heavyslots.ts";
import { heavyLog, JITTER_MS, ordinal, POLL_MS, readHeavyConfig } from "../heavyslots.ts";
import { able, type Attempt, canTake, type End, type Entry, type Leader, type Line, type LineLook, lineNames, lineOf, ownsIn, Refused, type Ticket, type Turn, type TurnRequest } from "../lines.ts";
import { barredText, forecast, forecastText, heldText, holderText, lineText, leftText, missedText, missText, overrunText, pauseText, rangeText, ranOf, spanText } from "../linetext.ts";
import { carriesText, withCli } from "../lineops.ts";
import { type Left, openFamily } from "../procs/family.ts";
import { endGroup } from "../procs/group.ts";
import { forgetOwned, noteOwned } from "../procs/killguard.ts";
import { codeOf, type Exit, guardProgram, startProgram } from "../procs/program.ts";
import { beganOf } from "../startof.ts";
import { bornAs } from "../procs/proc.ts";
import { prepare, type Result } from "../skylink/travel.ts";
import { UnconfirmedStop } from "../skylink/client.ts";
import { local, reason } from "../skylink/project.ts";
import { heldTurns, TURN_BOSS, TURN_HELD, TURN_TODO } from "../turnmark.ts";
import { awakeStep, type Stamp } from "./awake.ts";
import { answered, heldFor, type HeavyIo, quoted, slotsFull, STOPPED, type Stop, stopOf, takeSlot } from "./heavycli.ts";
import { callServer, type ServerCall } from "../server-call.ts";
import { JOINED, loanText, runJoined } from "./joincli.ts";
import { LOAN, runLoan } from "./loancli.ts";
import { LOCK_NAME } from "./trainlock.ts";
import { cliCommand } from "./version.ts";
import { type Asked, parseTurn, TURN_USAGE } from "./turnargs.ts";

// `cli.mjs turn run` and `turn list` (joincli.ts has the others, turnargs.ts their words; docs/specs/2026-12-23-baton.md): the process waits for its turn on a line (lines.ts), runs the program in a group of its own, stops it at its cap, and passes the turn on
// once all the program started is gone (procs/family.ts). What a program that ended by itself left running is waited for a minute at most (LEFT_MS), not at all when it is in a session of its own, and never killed. It exits with the program's code, 124 at the cap, 125 when another run is to carry its work, 2 on a usage error, 127 for a program that is not found, 143 when it was stopped: a program that did not run never exits 0, but for one that still-green says passed already on the same inputs (heavy/passed.ts): it takes no place, and nothing is kept of it. What it says goes to stderr, so the
// program's stdout stays the program's; MonitorCreate reads its progress lines from both. A line that cannot be read or written runs nothing: a turn is the promise that nobody else runs.
// `SB_TURN_HELD` names the turns a program runs in (`box2:<entry>`): a `turn run` for one of those lines inside it runs at once, since it would wait for itself, and so does one of the session that holds a joined turn there. The name counts only while that turn stands: a server or
// a session started inside a turn carries the name on after it.

export const CAPPED = 124, /** The program did not run: the entry was attached to another run. */ ATTACHED = 125;
const TELL_MS = 60_000, GRACE_MS = 4_000, TICK_MS = 1_000, PASS_MS = 3_000, FIRST_LOOK_MS = 250, LOOK_MS = 5_000;
/** How long, in awake time, a turn waits for what its program left running; it says so 6 times meanwhile, since a monitor without output is stopped. */
const LEFT_MS = 60_000;
/** How long before its cap a turn is told that it will be stopped there, or a fifth of the cap when that is shorter. */
const NEAR_MS = 5 * 60_000;
/** A whole look reads every entry of the line, so a hundred waiters that each look every 2 s cost ten thousand reads. Only the first few of a line that moves need that; the others look this often. */
const FAR_MS = 15_000, NEAR_PLACES = 3;
/** Whether `id` has `NEAR_PLACES` or more before it: of those who can take a turn when it can itself (a sleeping main gives way), else of all who wait, since everybody passes one that waits for a hold, a time or another entry and its place says 1st. */
export function farBack(look: Pick<LineLook, "waiters">, id: string): boolean {
	const at = look.waiters.findIndex((w) => w.entry.id === id), me = look.waiters[at];
	return me !== undefined && look.waiters.slice(0, at).filter((w) => (canTake(me) ? canTake(w) : !w.kept)).length >= NEAR_PLACES;
}
/** The signals somebody else ends a program with. One it brings on itself (SIGSEGV, SIGABRT) is its own end, as an exit code is. */
const KILLED = new Set<NodeJS.Signals>(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGQUIT"]);
export interface TurnIo extends HeavyIo { /** For tests: sends a signal to a group of the program. */ send?(target: number, signal: NodeJS.Signals): void; /** For tests: LEFT_MS. */ leftMs?: number; /** Asks the sb server (loancli.ts); a test gives its own. */ call?: ServerCall }

const usage = (io: TurnIo, why: string) => (io.err(`${why}\n${TURN_USAGE}`), 2);
/** The heavy work a program of a turn is, if any, a local script's included; none inside a heavy slot, which it runs on. */
function heavyIn(program: readonly string[], io: TurnIo) {
	if (io.env.SB_HEAVY_HELD) return undefined;
	try { return heavyOf(quoted(program), readHeavyConfig(io.stateDir).rules, io.cwd, true); } catch { return undefined; }
}
/** The holds that stop the program now, read anew at each call (heavyhold.ts); none where the heavy slots are off. */
function holdsOn({ program, typed, req }: Asked, io: TurnIo): () => HeavyHold[] {
	const found = heavyIn(program, io), reader = found && readHeavyConfig(io.stateDir).slots > 0 ? holdReader(io.stateDir, io.now ?? Date.now, heavyLog(io.stateDir, io.env)) : undefined;
	return () => reader?.over({ class: found!.class, ...heldFor(program, io.env, req.session, typed), boss: Boolean(req.boss) }) ?? [];
}
const realSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export async function runTurn(argv: string[], io: TurnIo): Promise<number> {
	const now = io.now ?? Date.now, [sub, ...rest] = argv, open = (name: string) => lineOf(io.stateDir, name, io.env, now);
	if (sub === "list") return list(rest, io, open, now());
	if (sub !== undefined && JOINED.has(sub)) return runJoined(sub, rest, { ...io, open, now, usage: (why) => usage(io, why) });
	if (sub !== undefined && LOAN.has(sub)) return runLoan(sub, rest, { env: io.env, out: io.out, err: io.err, now, call: io.call ?? callServer(io.env, io.stateDir), usage: (why) => usage(io, why) });
	if (sub !== "run") return usage(io, sub === undefined ? "turn needs run, join, start, end, extend, attach, order, list, lend or back" : `unknown command turn ${sub}`);
	const asked = parseTurn("run", rest, io.env, now(), io.cwd ?? process.cwd());
	if (typeof asked === "string") return usage(io, asked);
	const { program, req, typed: original } = asked;
	// A program nobody can start waits for no turn. A path may be made by a turn ahead of this one, so it is looked for at its own; a relative one is meant from here.
	if (/[\\/]/.test(program[0]!)) program[0] = resolve(io.cwd ?? process.cwd(), program[0]!);
	else try { resolveExe(program[0]!, { env: io.env }); } catch (error) { return (io.err(`${(error as Error).message}\n`), 127); }
	const stop = stopOf(io), holds = holdsOn(asked, io), outer = heldTurns(io.env).find((t) => t.startsWith(`${asked.line}:`))?.slice(asked.line.length + 1);
	let ticket: Ticket, line: Line;
	try {
		line = open(asked.line);
		const look = line.look(), owns = ownsIn(io.stateDir), inside = look.holders.find(({ entry: e }) => e && (e.id === outer || (e.kind === "join" && e.state === "held" && owns(e.session, req.session))))?.entry;
		// What passed already on the same inputs need not wait. Not so when others count on this run, as they may on an entry this session has for it already, or when it is for later (`at` is an `after` too): what it waits for may change the inputs.
		const waits = () => (!inside && (look.pause !== undefined || look.holders.length >= look.width || look.waiters.some(able))) || holds().length > 0 || slotsFull(io), known = [...look.holders, ...look.waiters].some(({ entry: e }) => e?.key === req.key && owns(e.session, req.session));
		if (!known && !req.after && !req.carries && await answered(program, io, stop, waits)) return 0;
		if (stop.came()) return STOPPED;
		if (inside) {
			// Inside a turn it would start now, and in line it would wait for the turn it runs in.
			if (req.booked !== undefined && req.booked > now()) {
				const how = inside.kind === "join" ? `End that turn first with \`cli.mjs turn end ${inside.id}\`` : "That turn ends with its program: book the start outside it";
				return (io.err(withCli(`sb: this runs inside the turn of «${inside.what}» (${inside.id}) on ${asked.line}, so it cannot wait for ${clock(req.booked, now())} there. ${how}, or leave --at out to start now, inside it; the program did not run\n`, cliCommand())), 1);
			}
			if (asked.anywhere) local(io, "already inside a local turn");
			io.err(`sb: this already runs inside a turn on ${asked.line}, so it starts at once\n`);
			return await inTurn(undefined, asked, io, stop, holds) as number;
		}
		if (req.after && "entry" in req.after && !line.stands(req.after.entry)) io.err(`sb: no entry ${req.after.entry} waits or runs, so nothing is waited for\n`);
		const entered = await settle(() => line.enter(req, holds), Infinity, stop);
		if (!entered) return STOPPED;
		ticket = entered;
	} catch (error) {
		if (error instanceof Refused) return (io.err(`sb: ${error.message}; the program did not run\n`), 1);
		return broken(io, asked.line, error);
	}
	const tellLoan = (end?: true) => { const text = loanText(io.stateDir, asked.line, req, now(), end); if (text) io.err(`sb: ${withCli(text, cliCommand())}\n`); };
	tellLoan();
	const hint = missText(line.past(), req.key, req.est), carries = carriesText(line.look(), ticket.entry.id, req.carries);
	if (ticket.back) io.err(`sb: back in its earlier place on ${asked.line}\n`);
	for (const text of [hint, req.booked === undefined ? undefined : missedText(ticket.entry), overrunText(line.look(), ticket.entry.id, now())]) if (text) io.err(`sb: ${text}\n`);
	if (carries) io.err(`sb: ${withCli(carries, cliCommand())}\n`);
	let remote: Result | undefined;
	if (asked.anywhere && !req.after && !req.carries && !stop.came()) {
		try { remote = await borrow(line, ticket, { ...asked, program: [...original] }, io, stop); }
		catch (e) {
			if (e instanceof UnconfirmedStop) return (ticket.leave(), io.err(`skylink: ${e.message}\n`), STOPPED);
			return broken(io, asked.line, e);
		}
		if (stop.came()) return (ticket.leave(), STOPPED);
		if (remote && !remote.compare) return remote.code;
	} else if (asked.anywhere) local(io, "booking, prerequisite, attached work or stop");
	const said = new Set<string>();
	for (;;) {
		const turn = await waitTurn(ticket, asked, io, stop, said, holds);
		if (turn && "state" in turn) { // no turn comes to this process: the entry was attached to another run, started again by another process, or dropped
			const look = line.look(), by = [...look.holders, ...look.waiters].find((x) => x.entry?.id === turn.with)?.entry;
			io.err(`sb: ${turn.with === undefined ? !turn.end ? `the program did not run: another turn run of yours has the place of «${turn.what}» (${turn.id}) now` : turn.news && withCli(turn.news, cliCommand()) || `the entry left the line ${asked.line}` : `the program did not run: «${turn.what}» (${turn.id}) now counts on ${by ? `«${by.what}» of ${by.name ?? by.session}` : "the run of"} (${turn.with}), and sb tells this session how that ended`}\n`);
			return turn.end && turn.end !== "done" ? STOPPED : ATTACHED;
		}
		if (!turn) {
			ticket.leave();
			io.err(`sb: stopped while waiting for ${asked.line}; the place stands 15 minutes for the same session and key\n`);
			return STOPPED;
		}
		let ownExit = false;
		const code = await inTurn(turn, asked, io, stop, holds, () => { ownExit = true; });
		if (code === "back") {
			io.err(`sb: stopped before the program started; the place on ${asked.line} stands 15 minutes for the same session and key\n`);
			return STOPPED;
		}
		if (typeof code === "number") {
			if (remote && ownExit) try { await remote.local(code); } catch (e) { io.err(`skylink: exit ${code}; comparison not saved: ${reason(e)}\n`); }
			tellLoan(true);
			return code;
		}
		if (code === "lost") io.err(`sb: this process stood still and its turn on ${asked.line} went on; the program did not start and waits again\n`);
	}
}
/** Borrow while a local slot is occupied. A ticket keeps its id, age and pins, never a local turn.
 * Only an ordinary unbooked command with no attached work may bypass the local slot. */
async function borrow(line: Line, ticket: Ticket, asked: Asked, io: TurnIo, stop: Stop) {
	const { id, pid } = ticket.entry;
	const busy = (look: ReturnType<Line["look"]>) => !look.pause && look.holders.length >= look.width && look.waiters.some(w => w.entry.id === id && w.entry.pid === pid && able(w));
	if (!busy(line.look())) return local(io, "line not busy or entry not eligible");
	const trip = await prepare(io, asked.program, asked.anywhere!.fresh);
	if (!trip || stop.came()) return;
	const { started, birth } = beganOf(pid);
	ticket.pulse();
	const parked = await settle(() => line.change(t => {
		const e = t.find(id)?.entry;
		if (!e || !busy(t.look()) || e.with || e.stop || e.carries || e.after) return false;
		t.put({ ...e, away: trip.host, ...(started ? { started } : {}), ...bornAs(pid, birth) }); return true;
	}), PASS_MS, stop);
	if (!parked?.done) return local(io, "local turn or line changed");
	const controller = new AbortController(), began = Date.now();
	void stop.asked.then(() => controller.abort());
	const tell = setInterval(() => io.err(progress(`${asked.line}: «${asked.req.what}» runs on ${trip.host}`)), TELL_MS);
	const pulse = setInterval(() => {
		try {
			ticket.pulse();
			line.change(t => {
				const e = t.find(id)?.entry;
				if (!e?.away || e.pid !== pid || e.stop || e.left !== undefined || e.with) controller.abort();
				else t.put(e);
			});
		} catch { controller.abort(); }
	}, 2000);
	let result: Result | undefined;
	try { result = await trip.run(ticket.entry.cap, controller.signal); }
	finally {
		clearInterval(pulse); clearInterval(tell);
		ticket.pulse();
		const release = () => line.change(t => {
			const e = t.find(id)?.entry;
			if (!e || e.pid !== pid) return;
			const { away: _, ...back } = e;
			if (result && !result.compare && !controller.signal.aborted) {
				t.keep(back, endOf(result.code), Date.now() - began); t.out(back);
			} else t.put(back);
		});
		try {
			if (!await settle(release, PASS_MS)) throw new Error("could not return the borrowed entry");
		} catch (e) {
			if (!result || result.compare || controller.signal.aborted) throw e;
			io.err(`skylink: exit ${result.code}; line update failed: ${reason(e)}\n`);
		}
	}
	return controller.signal.aborted ? undefined : result;
}
const broken = (io: TurnIo, line: string, error: unknown) => (io.err(`sb: the line ${line} cannot be read or written (${(error as Error).message}), so the program does not run\n`), 1);

/** Repeats a change of the line while another process is in its step, which lasts a few file calls; undefined after `ms`, or once this process is told to end. */
async function settle<T>(change: () => T | undefined, ms: number, stop?: Stop): Promise<T | undefined> {
	for (const end = performance.now() + ms; ;) {
		const done = change();
		if (done !== undefined) return done;
		if (stop?.came() || performance.now() >= end) return undefined;
		await realSleep(15 + Math.random() * 35);
	}
}

/** Looks every 2 s, or `FAR_MS` while the line is paused or it stands far back (`farBack`), until the turn has come; undefined when this process is told to end first. Says its place at once, when it changes, and once a minute, and once why it waits for a booking or a hold (`said`). */
async function waitTurn(ticket: Ticket, { line, req }: Asked, io: TurnIo, stop: Stop, said: Set<string>, holds: () => HeavyHold[]): Promise<Turn | Entry | undefined> {
	const now = io.now ?? Date.now, sleep = io.sleep ?? realSleep;
	for (let told = -Infinity, was = "", rest = 0; ;) {
		const pause = POLL_MS + Math.floor(Math.random() * JITTER_MS);
		if (rest > 0) {
			ticket.pulse(); // a sleep of the computer is still noticed every 2 s
			await Promise.race([sleep(pause), stop.asked]);
			if (stop.came()) return undefined;
			rest -= pause;
			continue;
		}
		let a: Attempt | undefined, text: string, is: string;
		try {
			a = ticket.try();
			if (a.turn ?? a.over) return a.turn ?? a.over;
			const { look, wake } = a, me = look.waiters.find((w) => w.entry.id === ticket.entry.id), ran = ranOf(now()), front = look.waiters.find(able);
			text = [
				`waiting for ${line}: ${ordinal(a.place)} of ${a.waiting}`, pauseText(look, now()), me && heldText(me, look, now()), wake ? "the computer just woke, so no turn passes for a minute" : undefined,
				...look.holders.map((h) => `now: ${holderText(h, ran)}`), !look.holders.length && front && front !== me ? `next: «${front.entry.what}»` : undefined, forecastText(forecast(look, now(), ran).get(ticket.entry.id)),
			].filter(Boolean).join(" · ");
			is = [a.place, Boolean(look.pause), Boolean(me?.unmet), me?.barred, me?.held, Boolean(wake)].join();
			if (me?.held !== undefined && !said.has(me.held)) { const by = holds(); if (by.length) (said.add(me.held), io.err(`sb: ${waitsText(by, idsOf(io.env, req.session), cliCommand(), now())}\n`)); }
			const why = me?.barred === undefined || said.has(me.barred) ? undefined : barredText(me, look, now());
			if (why) (said.add(me!.barred!), io.err(`sb: ${why}\n`));
		} catch (error) {
			text = is = `waiting for ${line}: the line cannot be read or written (${(error as Error).message}); looking again`;
		}
		if (!a?.busy && (is !== was || now() - told >= TELL_MS)) (was = is, told = now(), io.err(progress(text)));
		await Promise.race([a?.busy ? realSleep(15 + Math.random() * 35) : sleep(pause), stop.asked]);
		if (stop.came()) return undefined;
		if (a && !a.busy && (a.look.pause || farBack(a.look, ticket.entry.id))) rest = FAR_MS - pause;
	}
}
/** A line pi's MonitorCreate reads as the command's progress. */
const progress = (message: string) => `${JSON.stringify({ progress: { message } })}\n`;

/** The awake time since it was made, and a promise that resolves once it reaches `cap`, which may move meanwhile; `near` is called before that, once for each cap. */
function capClock(cap: () => number, now: () => number, near: (cap: number, left: number) => void) {
	const stamp = (): Stamp => ({ wall: now(), mono: performance.now() });
	let last = stamp(), awake = 0, timer: NodeJS.Timeout | undefined, told: number | undefined;
	const count = () => { const at = stamp(); awake += awakeStep(last, at, TICK_MS); last = at; return awake; };
	const reached = new Promise<void>((done) => {
		const next = () => {
			const most = cap(), soon = most - Math.min(NEAR_MS, most / 5);
			timer = setTimeout(() => {
				if (count() >= cap()) return done();
				if (awake >= soon && told !== most && most === cap()) (told = most, near(most, most - awake));
				next();
			}, Math.max(1, Math.min(TICK_MS, most - awake, ...(told === most ? [] : [soon - awake]))));
		};
		next();
	});
	return { reached, count, stop: () => clearTimeout(timer) };
}

/** `stop`, or `other` once it holds, looked at every second until `done`. */
function either(stop: Stop, other: () => boolean): Stop & { done(): void } {
	let came = false, timer: NodeJS.Timeout | undefined;
	const asked = Promise.race([stop.asked, new Promise<void>((yes) => (timer = setInterval(() => { if (other()) (came = true, clearInterval(timer), yes()); }, TICK_MS).unref()))]);
	return { asked, came: () => came || stop.came(), done: () => clearInterval(timer) };
}

/** Runs the program inside its turn: its heavy slot when it needs one, its cap, the end of all it started, and the turn passed on. `lost`: the turn went on while this process stood still, and nothing ran; `barred`: the program would run into a booking by now, and waits again; `back`: this process was
 * told to end before the program started, and the place is kept. No `turn`: the program runs inside an outer one. */
async function inTurn(turn: Turn | undefined, { line, program, typed, req }: Asked, io: TurnIo, stop: Stop, holds: () => HeavyHold[], ownExit?: () => void): Promise<number | "lost" | "back" | "barred"> {
	const now = io.now ?? Date.now;
	const quit = turn ? either(stop, () => turn.stopped()) : { ...stop, done() {} }, bossed = () => Boolean(turn?.stopped()); // the boss's stop, from the roster, is one as a signal is
	const change = async (what: () => unknown) => { try { return await settle(what, PASS_MS) !== undefined; } catch { return false; } };
	const pass = async (how: End, ms?: number, behind?: readonly Left[]) => { if (turn && !(await change(() => turn.end(how, ms, behind)))) await change(() => turn.leave(how, ms)); }; // a turn that cannot be passed on is freed as a dead one's is
	const back = async () => { if (bossed()) return (await pass("stopped"), bossSaid(), STOPPED); if (turn) await change(() => turn.back()); return "back" as const; };
	const bossSaid = () => io.err(`sb: the boss stopped «${req.what}» on ${line}; ask him before you run it again\n`);
	/** A booking came too near, or a hold began, while the turn waited for its heavy slot: the line is the others' again, and nothing ran. */
	const aside = async () => { try { return (await settle(() => turn!.aside(), Infinity, quit)) ? "barred" as const : await back(); } catch { return await back(); } };
	const wait = turn ? either(quit, () => turn.barred() || holds().length > 0) : quit, slot = await slotFor({ program, typed, line, req }, io, wait);
	wait.done();
	if (slot === "stopped") return (quit.came() ? back() : aside()).finally(quit.done);
	const { held, lent, caps } = slot, k = held ?? lent;
	const noted = new Set<number>();
	try {
		const p = await startProgram(program, {
			cwd: io.cwd ?? process.cwd(), platform: io.platform, err: io.err, gate: true,
			env: { ...io.env, ...Object.fromEntries(caps?.set ?? []), ...(turn ? { [TURN_HELD]: [...heldTurns(io.env).filter((t) => !t.startsWith(`${line}:`)), `${line}:${turn.id}`].join(" ") } : {}), [TURN_BOSS]: undefined, [TURN_TODO]: undefined, ...(k ? { SB_HEAVY_HELD: String(k.k), SB_HEAVY_ID: k.id } : {}) },
		});
		if (typeof p === "number") return (held?.release(), await pass("failed"), p);
		noted.add(p.pid);
		const leaderOf = (pid: number): Leader => ({ pid, ...beganOf(pid) }), leader = leaderOf(p.pid), guard = p.group ? guardProgram(leader) : undefined;
		const drop = async () => { p.drop(); await endGroup(p.child, { group: p.group, graceMs: GRACE_MS, sleep: realSleep }); await Promise.race([p.exited, realSleep(500)]); guard?.ended(); };
		let over = false, written = JSON.stringify({ groups: [] });
		/** The program's own end; what it started may run on, till `passBy` at most. */
		let own: { exit: Exit; code: number; ms: number; passBy?: number } | undefined;
		/** What others must know of the running program, and of its end even if this process is killed meanwhile. */
		const facts = () => (own ? { end: endOf(own.code), ran: Math.round(own.ms), ...(own.passBy === undefined ? { groups: family!.groups() } : { groups: family!.groups("near"), behind: family!.left(), passBy: own.passBy }) } : { groups: family!.groups() });
		const write = () => { const f = facts(), text = JSON.stringify(f); if (text === written) return true; if (turn && !turn.note(f)) return undefined; written = text; return true; };
		const family = p.group ? openFamily({
			...leader, held: () => p.child.exitCode === null && p.child.signalCode === null, ...(io.send ? { send: io.send } : {}),
			looked() {
				guard?.tell(family!.known());
				for (const { pid, started } of family!.groups()) if (started && !noted.has(pid)) (noted.add(pid), noteOwned(pid)); // only a test run keeps note
				try { write(); } catch { /* the next look writes it */ }
			},
		}) : undefined;
		try {
			if (turn) {
				let begun: ReturnType<Turn["starts"]>;
				try { begun = await settle(() => turn.starts(leader, guard?.pid === undefined ? undefined : leaderOf(guard.pid)), Infinity, quit); } catch (error) { return (await drop(), held?.release(), await pass("failed"), broken(io, line, error)); }
				if (begun !== "ok") {
					await drop();
					held?.release();
					return begun === "lost" ? "lost" : begun === "barred" ? aside() : back();
				}
			}
			const cap = () => turn?.cap() ?? req.cap, clock = capClock(cap, now, (most, left) => { // the tower may move the cap of a turn that waits or runs
				if (own) return;
				const ends = `«${req.what}» reaches its cap of ${spanText(most)} in ${spanText(left)}, and is stopped then with all it started`;
				io.err(`sb: ${ends}\n`);
				if (turn) void change(() => turn.say(`${ends} (${turn.id} on ${line}). Will it not be done by then? Ask the tower for a higher cap now (call_tower why shared, first line "line: ${line}"), or end it yourself at a safe point.`));
			});
			io.err(progress(`${line}: «${req.what}» runs, ${rangeText(req.est)}, cap ${spanText(cap())}`)); // or a monitor would go on showing its place
			p.go();
			const most = io.leftMs ?? LEFT_MS, rest = () => Math.max(0, Math.min(cap(), own!.ms + most) - clock.count()), near = () => family!.left().filter((x) => !x.apart);
			/** `killed`: somebody ended the program with a signal, and what it started still runs. */
			const ended = (async (): Promise<"ended" | "killed"> => {
				const exit = await p.exited;
				if (over) return "ended";
				own = { exit, code: exit.error ? 1 : codeOf(exit), ms: clock.count() };
				if (exit.signal && KILLED.has(exit.signal)) return !family || (await family.gone(300)) ? "ended" : "killed";
				held?.release(); // as `heavy run` does: what a program leaves running keeps no slot
				own.passBy = now() + rest();
				if (family && turn) await waitForLeft(); // inside an outer turn there is none to pass on: that one waits
				return "ended";
			})();
			/** Waits for what the program left running, but for what is in a session of its own, until LEFT_MS passed or the cap came. */
			async function waitForLeft() {
				await family!.look();
				let quiet = await family!.quiet(300);
				if (over) return;
				const apart = family!.left().filter((x) => x.apart), said = `the program ended with ${own!.code}`;
				if (!quiet || apart.length) await change(write);
				if (apart.length) io.err(`sb: ${said} and left running, in a session of its own: ${leftText(apart)}; ${line} does not wait for that\n`);
				if (!quiet && !over) io.err(`sb: ${said} and left running: ${leftText(near())}; ${line} passes on when that ends, in ${spanText(rest())} at the latest\n`);
				while (!quiet && !over && rest() > 0) {
					io.err(progress(`${line}: ${said} · still running: ${leftText(near())} · passes on in ${spanText(rest())} at the latest`));
					quiet = await family!.quiet(Math.min(rest(), most / 6), 100, LOOK_MS);
				}
			}
			// What it starts in groups of its own is seen while the process that started it still runs.
			void (async () => { for (let ms = FIRST_LOOK_MS; family && !own; ms = Math.min(ms * 2, LOOK_MS)) { await Promise.race([new Promise<void>((done) => setTimeout(done, ms).unref()), ended]); if (over || own) return; await family.look(); } })();
			const first = await Promise.race([ended, quit.asked.then(() => "stopped" as const), clock.reached.then(() => "cap" as const)]), ms = clock.count(), done = own;
			over = true;
			clock.stop();
			let gone = true;
			if (first === "stopped" && bossed()) bossSaid();
			if (first !== "ended" && !(first === "cap" && done?.passBy !== undefined)) { // a program that ended by itself before its cap keeps what it left
				if (first === "cap") io.err(`sb: «${req.what}» reached its cap of ${spanText(cap())} and is stopped\n`);
				if (first === "killed") io.err(`sb: the program was ended by ${done!.exit.signal}, so what it left running is stopped: ${leftText(family!.left())}\n`);
				if (family) gone = await family.end(GRACE_MS); else await endGroup(p.child, { group: false, graceMs: GRACE_MS, sleep: realSleep });
				await Promise.race([p.exited, realSleep(500)]);
			}
			held?.release();
			if (done?.exit.error) io.err(`could not start ${program[0]}: ${done.exit.error.message}\n`);
			const how: End = done ? endOf(done.code) : first === "cap" ? "cap" : "stopped", ran = done?.ms ?? ms;
			if (gone) {
				const behind = done?.passBy === undefined || !family ? [] : family.left(), stay = behind.filter((x) => !x.apart);
				guard?.ended();
				await pass(how, ran, behind);
				if (stay.length && turn) io.err(`sb: ${line} passed on; still running, and not stopped: ${leftText(stay)}\n`);
			}
			else (turn && (await change(() => turn.leave(how, ran))), io.err(`sb: part of «${req.what}» does not end${turn ? `; ${line} passes on once it does` : ""}\n`)); // the guard tries again when this process ends
			if (first === "ended" && done && !done.exit.error && done.exit.code !== null) ownExit?.();
			return done?.code ?? (first === "cap" ? CAPPED : STOPPED);
		} finally {
			over = true;
			for (const pid of noted) forgetOwned(pid);
		}
	} finally {
		quit.done();
		held?.release();
		lent?.release();
	}
}
const endOf = (code: number): End => (code === 0 ? "done" : "failed");

/** The heavy slot of a program that needs one, waited for inside its turn. A command that waits for this same line may hold a slot it does not use (`npm run build && … turn run`): when none is free the program runs on that one, since the
 * two would wait for each other for good. Its holder starts nothing before this turn ends. */
async function slotFor({ program, typed, line, req }: Asked, io: TurnIo, stop: Stop) {
	const found = heavyIn(program, io);
	if (!found) return {};
	const waits = lineOf(io.stateDir, line, io.env, io.now), lend = (holders: readonly SlotHolder[]) => { try { return waits.look().waiters.map((w) => (w.kept ? undefined : w.entry.slot)).flatMap((s) => holders.find((h) => h.k === s?.k && h.id === s?.id) ?? [])[0]; } catch { return undefined; } };
	return takeSlot(program, { typed, class: found.class, tier: "urgent" /* the whole line waits for it (heavyguard.ts `inTurn`) */, session: req.session, ...(req.to !== undefined ? { to: req.to } : {}), name: req.name ?? "", label: `${basename(io.cwd ?? process.cwd())} ${found.program}`.trim(), ...(req.boss ? { bypass: "boss" as const } : {}), lend }, { ...io, out: io.err }, stop);
}

function list(argv: readonly string[], io: TurnIo, open: (name: string) => Line, now: number): number {
	let only: string | undefined, json = false;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--json") json = true;
		else if (argv[i] === "--line" && LOCK_NAME.test(argv[i + 1] ?? "")) only = argv[++i];
		else return usage(io, argv[i] === "--line" ? "--line needs a line's name" : `unknown option ${argv[i]}`);
	}
	const ran = ranOf(now), rows = (only !== undefined ? [only] : lineNames(io.stateDir)).map((name) => { const line = open(name); return { look: line.look(), past: line.past() }; }), standing = holdReader(io.stateDir, () => now).standing();
	if (json) {
		const out = rows.map(({ look: { holds: _h, ...look }, past }) => { const times = forecast(look, now, ran); return { ...look, waiters: look.waiters.map((w) => ({ ...w, forecast: times.get(w.entry.id) ?? null })), past }; });
		io.out(`${JSON.stringify({ at: now, lines: out, ...(standing.length ? { holds: standing } : {}) })}\n`);
	} else io.out(`${standing.map((h) => `${holdText(h, now)}\n`).join("")}${rows.map(({ look, past }) => lineText(look, past, now, ran)).join("") || "no lines yet: cli.mjs turn run makes one\n"}`);
	return 0;
}

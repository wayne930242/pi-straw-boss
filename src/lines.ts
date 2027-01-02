import { mkdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { readItems, readPools } from './pool/store.ts';
import { heldTickets } from './pool/tickets.ts';
import { capDir, clock, readCaps, readDevice } from "./capacity.ts";
import { type HeavyHold, holdReader, type HoldReader } from "./heavyhold.ts";
import { heavyLog, serverLives } from "./heavyslots.ts";
import { ANSWER_MS, able, barrier, bookedAt, canTake, OLD_PASS_MS, SHORT_MS, shortFirst } from "./lineforecast.ts";
import { barredText, clashText, passedText, twinText } from "./linetext.ts";
import { lentText, readLoan, screenLines } from "./loan.ts";
import { lineageHead, lineageOf } from "./pool/lineage.ts";
import { parkedRoles } from "./roles.ts";
import { compareRank, type Edge, isTier, orderKey, type OrderItem, type Rank, type Tier } from "./priority.ts";
import type { Left } from "./procs/family.ts";
import { groupRuns } from "./procs/group.ts";
import type { Stamp } from "./server/awake.ts";
import { LOCK_NAME, lockDirOf, takeLock } from "./server/trainlock.ts";
import { beatWatch, HEARTBEAT_MS, hex, lookInWake, lookWatch, mtimeOf, pidAlive, type SlotLog, slotFiles, WAKE_ROW_MS } from "./slotfiles.ts";
import { bornAs, bornOf } from "./procs/proc.ts";
import { birthsFor, sameNow, startOf as realStartOf } from "./startof.ts";
export { ANSWER_MS, able, bookedAt, canTake } from "./lineforecast.ts";

// Resource lines (docs/specs/2026-12-23-baton.md): who uses a shared machine or database next. One folder per line, `<state dir>/locks/lines/<line>/`, beside the heavy-job slots and with their file steps,
// heartbeats and wake rule (slotfiles.ts): `<k>.lock` is a turn, `wait/<id>.json` a waiter, `line.json` the tower's width and pause, `history.json` the actual times. Unlike a heavy slot a turn is a promise
// that nobody else runs, so three things are stricter here:
// - A turn's number is never above the line's width, so the hard link itself lets only `width` in.
// - Every change of the line (a take, a hand-over, freeing the dead, taking a kept place back) is one step under the line's own lock (`step.lock`, trainlock.ts), so no look acts on what another has just changed.
// - A dead wrapper frees its turn only once its program is gone: the program's process group, the groups of what it started (`groups`, procs/family.ts), and the guard that ends them all. A holder is judged dead as a
//   heavy slot's is (its pid is gone, or its file is over 3 minutes old outside a wake); a holder wrongly judged so (it stood still) either still has its program, which keeps the turn, or has not started it, and
//   `starts` then refuses it.
// Work that is not one command joins with `turn join` (`kind: "join"`, lineops.ts). Its entry has no process of its own: `pid` is the pi of its session, and it lives as long as that does and holds the same session (the sb server sets `left` when it does not), whatever its file's age.
// - When its turn comes, whoever looks at the line first writes the offer (`tend`), which holds the turn like a running one. It lapses after 5 minutes, but only for somebody who can use the turn: the entry then stands
//   behind that one, and after a second miss it leaves the line. A miss counts only when the sb server tried to tell the session, so nobody loses a place while the server is down, and the turn still passes.
// - A turn taken with `turn start` never passes by itself while its session lives. A session that is gone keeps it for 15 minutes, for a revival or a successor to take it back (`adopt`).
// An entry whose process is gone before its program started (it waited in line, or for a heavy slot inside its turn) keeps its place for 15 minutes, is passed over meanwhile, and the same session's next `turn run`
// with the same key takes it back. When its session has a word to hear first, that entry stays for the word, a day at most, and has its 15 minutes from then; past them it holds back nobody (`parted`). An entry names its todo and never touches it.
// An entry may book a time (`booked`, docs/specs/2026-12-23-baton.md "Booked starts"): from it on the entry stands first, and before it no turn begins whose cap reaches into it (`barrier`, lineforecast.ts), which is judged again when a program or a joined turn starts. A booking also
// carries `after` with its time, so a version that knows no bookings starts it no earlier either. It is spent once its turn ran or was missed, or 5 minutes after its time when nobody was there to take it; `unbooked` keeps its time, so the same command started again is an ordinary entry and does not book the next day.
// A short entry goes before longer ones by default (`shortFirst`, lineforecast.ts): an older version orders by age alone, so a command is short only when its own process knows this (`sorts`).
// While a hold on heavy work stands (heavyhold.ts), a command whose program it stops takes no turn. Its own process knows the program, so it marks its entry (`hold`), which keeps its place; the others pass it, and the mark counts only for as long as that hold stands.
// Fields this version does not know are kept when an entry moves on, and a lock it cannot read as an entry counts as held: a newer sb may share the folder.

/** The aging step of a line, in minutes (heavy slots: 10): turns run 10 to 45 minutes, so a `high` entry stands 30 minutes before a `normal` one that came at the same time, and `normal` 30 before `low`. */
export const LINE_STEP_MIN = 30;
export const KEEP_MS = 15 * 60_000, HISTORY_RUNS = 20, HISTORY_KEYS = 50;
/** How long an entry whose process is gone, or a word that one left the line, stays for a word its session could not be told yet. */
export const WORD_MS = 24 * 3600_000;
const LOCK = /^([1-9]\d{0,3})\.lock$/, WAIT = /^[0-9a-f]{8,32}\.json$/, ID = /^[0-9a-f]{8,32}$/;

/** How long a run takes, in ms. */
export interface Est { low: number; high: number }
export type After = { at: number } | { entry: string };
export type End = "done" | "failed" | "cap" | "stopped" | "dead" | "dropped";
/** The process that leads (or led) a process group, and its start time where it could be read. */
export interface Leader { pid: number; started?: string; /** Linux (procs/birth.ts). */ birth?: string }
/** What `turn run` and `turn join` ask for. */
export interface TurnRequest {
	what: string; /** Names a repeated job, for its history and its kept place. */ key: string; session: string; name?: string; est: Est; cap: number; after?: After; /** The time it has booked; `after` says the same. */ booked?: number; /** `booked` was said with its date, so it is no other day's; no entry keeps this. */ dated?: true;
	tier: Tier; /** Why it asks for the front. */ urgent?: string; /** A turn the boss started. */ boss?: true; /** The todo's uid and title; lines never write to it. */ todo?: string; title?: string; head: string;
	/** Where its session is reached, when `session` is not its intercom id (a subagent's run id). */ to?: string; /** The project of its session, whose lead may order it (server/turnargs.ts). */ project?: string; /** The project of the folder it was called in, where that is another; "" where that is none. */ folder?: string;
	/** The main at the top of its session's line of launches, where that is another session (turnmark.ts `TOP_SESSION`): a subagent's turn counts for a loan of its main (server/loanfacts.ts). */ top?: string;
	/** The heavy slot this command itself runs in, idle while it waits here. */ slot?: { k: number; id?: string };
	/** The attached entries whose work its session says this run does too: only for these does its `done` count. */ carries?: string[];
}
/** Put directly before or behind another entry. The line then keeps its whole order (`Order`), by which the place stands once that other one has left. */
export interface Pin { at: number; before?: string; behind?: string; /** The boss did, from the roster; `sb`, after a missed turn or one that made way; `short`: a short one keeps the place it had when somebody placed another. None: the tower or a lead. */ by?: "boss" | "sb" | "short" }
/** The line's order as its last step left it, in `line.json`: an entry that somebody placed (`pin`) stands by it. `at` is later than every place in it; one given since, by a version that keeps no order, counts beside the entry it names. */
export interface Order { at: number; ids: readonly string[]; /** By id, what each one's place by age and tier rested on (`standOf`). */ stand?: Readonly<Record<string, string>> }
/** What an entry's place without anybody's word rests on: the front, its age with its tier's head start, its own or those of who waits for it, and its booking. */
const standOf = ({ key }: Rank, e: Entry) => [Number.isFinite(key.due) ? key.due : "front", key.queuedAt, e.booked ?? ""].join(" ");
/** What became of it since the order was kept, at `at`: up, down, or, when it gave up a booking whose time had come by then, nothing is left of the place it had. */
function movedOf(was: string | undefined, is: string | undefined, at: number): "up" | "down" | "none" | undefined {
	const [due, age, booked] = was?.split(" ") ?? [], [due2, age2, booked2] = is?.split(" ") ?? [], n = (x?: string) => (x === "front" ? -Infinity : Number(x));
	if (!was || is === undefined) return undefined;
	if (booked && booked !== booked2 && Number(booked) <= at) return "none";
	return n(due2) !== n(due) ? (n(due2) < n(due) ? "up" : "down") : n(age2) !== n(age) ? (n(age2) < n(age) ? "up" : "down") : undefined;
}
export interface Entry extends TurnRequest {
	/** A live command trying Skylink: let others pass without giving up its place or marking its process gone. */ away?: string;
	v: 1; id: string; line: string; kind: "command" | "join"; state: "waiting" | "offered" | "held"; pid: number; /** When a joined entry's pi started: another process may have its pid later. */ started?: string; /** Linux: that pi's birth, with its pid (procs/proc.ts `bornAs`). */ born?: string; queuedAt: number;
	/** When its process left the line, or was told to by `turn attach`, or when a joined entry's session was found gone; the place is kept for 15 minutes. */ left?: number;
	takenAt?: number; program?: Leader; /** The process that ends the program when the wrapper dies. */ guard?: Leader; /** The groups that what the program started leads, where they are not the program's own. */ groups?: Leader[];
	/** When the program or the joined turn started: elapsed time and the cap count from it. The server moves it on by the hours the computer slept. */ startedAt?: number; /** How the program ended, and after how long, while something it started still runs. */ end?: End; ran?: number;
	/** What that is, and when the turn passes on whether it runs or not (server/turncli.ts). */ behind?: Left[]; passBy?: number;
	pin?: Pin; /** An older version's: somebody placed it, and the entry beside it has had its turn since. No short one goes before it. */ placed?: true; /** The command's process that puts short entries first (its pid): an older version's waits for its place by age, so nobody may wait for it to go first. */ sorts?: number; /** The command's process that lets no short one pass a high entry or one of 15 minutes (its pid). While one without it waits, the line is read by the older rule, or each could wait for the other. */ rules?: number; /** Its session ended for good: once its process is gone, no place is kept. */ final?: true;
	/** The entry whose run is to carry this one's work too: it stands aside until that ended, a command's without its process, and is back in its old place unless that ended `done` and `carries` it. */ with?: string;
	/** A joined entry's offer, and how many it missed. */ offeredAt?: number; misses?: number;
	/** A word for its session, sent by the sb server (server/linewatch.ts): `told` when it went out last, `unread` when it could not be delivered. */ news?: string; told?: number; unread?: true;
	/** The tower asked the holder to stop at a safe point. */ yield?: { at: number; why: string }; /** How much `turn extend` added. */ extended?: number; /** When the boss stopped its turn: `turn run` ends its program within a second. */ stop?: number;
	/** A joined holder at its cap: when it was asked, and when the tower was told. */ asked?: number; raised?: number; /** When its wait is twice the high end of its first forecast, and when the tower was told so. */ lateAt?: number; late?: number;
	/** Its session was asked whether to drop it, since its todo is closed. */ closed?: true;
	/** The hold on heavy work that its process waits for, and the one the sb server has dealt with for its session (server/linewatch.ts). */ hold?: string; toldHold?: string;
	/** The time of the booking its session was told it waits for. */ toldOf?: number;
	/** The time of a booking it had: spent, missed or given up. The same `--at` said again means that one, never the next day's. */ unbooked?: number;
}
/** `gone`: its wrapper is dead and the program still runs, or its session is gone and its turn stands for 15 minutes. `lapsed`: an offer nobody took in time, so the turn is the next one's. `barred`: a turn that did not start yet and would run into this booking by now. No `entry`: a lock this version cannot read. */
export interface Holder { k: number; entry?: Entry; gone?: true; lapsed?: true; barred?: string }
/** `kept`: its process is gone and its place stands; `parted`: its 15 minutes are over too, and it stays only for a word to its session, so it waits for nothing. `unmet`: its `after` does not hold yet. `carried`: it stands aside for the entry in `with`. `barred`: it would run into this booking. `held`: this hold on heavy work stops its program. All five let others pass. */
export interface Waiter { entry: Entry; kept?: true; parked?: true; /** Since when its main sleeps. */ parkedAt?: number; parted?: true; unmet?: true; carried?: true; barred?: string; held?: string; /** It counts as short, and goes before longer ones (lineforecast.ts `shortFirst`). */ short?: true; /** What waits for it stands at the front, or waits since then: it stands as firmly (`firmOf`). */ front?: true; since?: number; /** How long short ones may pass it, where not 15 minutes (`passOf`). */ passMs?: number; /** Its estimate is short and its last runs were not: how long they took. */ overran?: Est; /** Its number in the order before the short ones went ahead, where any is short. */ base?: number; /** It stands before a longer one that would go first by age and tier. */ jumped?: true }
/** `at`, `by`: when it was set, and the workspace of the tower that did; `boss`: he did, from the roster, and no tower is asked about it. `told`: when the tower was last asked about a pause without an end. */
export interface Pause { why: string; until?: number; at: number; by?: string; boss?: true; told?: number }
/** Whether the entry `id` waits for `other`: by its `after`, behind the run it counts on, or through an entry in between. */
export function waitsFor(look: LineLook, id: string, other: string): boolean {
	const by = new Map(look.waiters.map((w) => [w.entry.id, w.entry])), seen = new Set([id]);
	for (const at of seen) for (const next of ((e) => (e ? [prerequisite(e), e.with] : []))(by.get(at))) if (next !== undefined) seen.add(next); // a set gives what is added while it is read
	return id !== other && seen.has(other);
}
export interface LineLook { line: string; width: number; pause?: Pause; holders: Holder[]; /** In the order of the line. */ waiters: Waiter[]; /** The holds on heavy work that stand. */ holds?: HeavyHold[]; /** On a screen line, whom the boss's Mac is lent to (loan.ts). */ lent?: string }
/** One ended run: what was said, and the awake time it took. */
export interface Past { id: string; key: string; what: string; session: string; est: Est; cap: number; end: End; ms: number; at: number; /** What the program left running when its turn passed on. */ behind?: Left[]; carries?: string[]; todo?: string; top?: string; /** The boss stopped it. */ boss?: true }

export interface Turn {
	id: string; k: number; waitedMs: number;
	/** Refreshes the lock; the timer runs it every 30 s. */ beat(): void; /** The cap as it stands: the tower may move it. */ cap(): number; /** Whether the boss stopped it. */ stopped(): boolean;
	/** Writes the program and its guard into the turn before it may start. `lost`: the turn went to another while this process stood still. Undefined, here and below: another process is in the line's step. */ starts(program: Leader, guard?: Leader): "ok" | "lost" | "barred" | undefined;
	/** Whether it would run into a booking if its program started now. */ barred(): boolean; /** Puts the entry back in the line, still waiting: its program did not start. */ aside(): true | undefined;
	/** A word for its session, which the sb server sends. */ say(news: string): "ok" | "lost" | undefined;
	/** Keeps facts of the running program in the turn, for the looks of others once this process is gone. */ note(facts: Pick<Entry, "groups" | "end" | "ran" | "behind" | "passBy">): "ok" | "lost" | undefined;
	/** Passes the turn on, keeping the time it took and what the program left running. */ end(how: End, ms?: number, behind?: readonly Left[]): true | undefined;
	/** Gives the turn up before its program started; the place is kept. */ back(): true | undefined;
	/** Leaves the lock to what is left of the program: the next look frees the turn once that is gone. Until it is written, the turn would be kept as `dead`. */ leave(how: End, ms?: number): true | undefined;
}
export interface Attempt { turn?: Turn; /** The entry waits here no longer: dropped (`end`), attached to another's run, or in the hands of another process (`pid`). */ over?: Entry; /** 1 for the next; the kept and the unmet are not counted. */ place: number; waiting: number; look: LineLook; /** Another process was in the line's step: look again at once. */ busy?: true; /** The computer just woke: no turn passes yet. */ wake?: true }
export interface Ticket { entry: Entry; /** Its earlier place was taken back. */ back: boolean; /** Notice a wake without trying to take a local turn while borrowing. */ pulse(): void; /** One look: takes the turn when it has come. */ try(): Attempt; /** Leaves the line; the place is kept. */ leave(): void }

import {drainUntil} from './boxstart.ts';
/** Share only within one read sweep. Writers take their own snapshot under the line lock. */
export interface LineOwners { /** The parked mains, and since when. */ sleeping?: Map<string, number> }
export interface LineDeps {
	/** Temporary box-wide hold; never written to the tower's line configuration. */
	stateDir?: string;
	/** The folder of the lines. */ root: string; line: string;
	now?(): number; mono?(): number; pid?: number; alive?(pid: number): boolean; startOf?(pid: number): string | undefined; birthOf?(pid: number): string | undefined;
	/** Whether a program is still there whose wrapper is dead. */ runs?(program: Leader): boolean;
	/** When the sb server wrote its last device row, and whether it lives: the wake rule. */ rowAt?(): number | undefined; writer?(): boolean;
	log?: SlotLog; heartbeatMs?: number; /** The holds on heavy work; none without it. */ holds?: Pick<HoldReader, "standing">; /** What the line says of a loan (`LineLook.lent`). */ lent?(): string | undefined;
	/** Whether what `holder` entered is `session`'s now: its own, or a predecessor's that handed over to it. */ owns?(holder: string, session: string): boolean;
}
/** The line inside its step, what is due in it done: how lineops.ts changes it. */
export interface Table {
	look(): LineLook; past(): Past[]; /** An entry that waits, or has the turn `k`. */ find(id: string): { entry: Entry; k?: number } | undefined;
	/** Rewrites an entry where it is. */ put(entry: Entry, k?: number): void; /** Puts the holder of `k` back into the line. */ back(entry: Entry, k: number, over?: Partial<Entry>): void;
	/** The same for one that makes way: it stands right behind `next`, and is next once that one has the turn. */ makeWay(entry: Entry, k: number, next: Waiter | undefined, over?: Partial<Entry>): void;
	/** A time for the next place given, later than every place that stands. */ stamp(): number;
	/** Takes an entry off the line: its word, when it has one, stays for the server to send. */ out(entry: Entry, k?: number): void;
	/** Enters, or takes the session's own place for this key back. */ place(req: TurnRequest, kind: Entry["kind"], by: Leader): { entry: Entry; back: boolean };
	/** Keeps the time a turn took. */ keep(entry: Entry, end: End, ms: number): void; configure(over: { width?: number; pause?: Pause | undefined }): void;
	/** Whether an entry's process is there. */ here(entry: Entry): boolean;
	/** Removes the line's files; false when somebody is in it. */ remove(): boolean;
}
/** The line's order before the short ones go ahead: what places are given in. */
export const baseOf = (look: LineLook): string[] => look.waiters.map((w, i) => ({ id: w.entry.id, at: w.base ?? i })).sort((a, b) => a.at - b.at).map((x) => x.id);
/** A call the line turns down, which is no fault of its files. */
export class Refused extends Error {}
export type Line = ReturnType<typeof openLine>;

/** The folder of the lines in the folder of the named locks. */
export const linesDirOf = (lockDir: string) => join(lockDir, "lines");
/** Whether what the session `holder` entered is `session`'s now: its own, or a predecessor's that handed over to it. */
export const ownsIn = (stateDir: string, memo?: Parameters<typeof lineageOf>[2]) => (holder: string, session: string): boolean => holder === session || lineageOf(stateDir, holder, memo).at(-1) === session; // `memo`: the records read once, for a caller that asks about many holders in one look; never kept across looks
/** A line of a state folder, with the machine's clocks and processes. */
export const lineOf = (stateDir: string, line: string, env: NodeJS.ProcessEnv, now: () => number = Date.now): Line => {
	const log = heavyLog(stateDir, env);
	return openLine({ stateDir, root: linesDirOf(lockDirOf(stateDir)), line, now, owns: ownsIn(stateDir), rowAt: () => readDevice(capDir(join(stateDir, "board")), now(), WAKE_ROW_MS)?.at, writer: () => serverLives(stateDir), log, holds: holdReader(stateDir, now, log), ...(screenLines(stateDir).includes(line) ? { lent: () => lentText(readLoan(stateDir), now()) } : {}) });
};

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length <= 1000;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isEst = (v: unknown): v is Est => object(v) && num(v.low) && num(v.high);
/** The fields this version works with; the rest is carried along. */
const isEntry = (b: unknown): b is Entry => object(b) && ID.test(String(b.id)) && (b.kind === "command" || b.kind === "join") && Number.isSafeInteger(b.pid) && (b.pid as number) > 0 && str(b.what) && str(b.key) && str(b.session) && isEst(b.est) && num(b.cap) && isTier(b.tier) && num(b.queuedAt);
const isPast = (b: unknown): b is Past => object(b) && str(b.id) && str(b.key) && str(b.what) && isEst(b.est) && num(b.cap) && num(b.ms) && num(b.at);
const condition = (e: Entry) => e.after as { at?: unknown; entry?: unknown } | undefined;
/** The entry this one waits for. */
const prerequisite = (e: Entry) => { const other = condition(e)?.entry; return str(other) ? other : undefined; };
/** All that keeps a dead wrapper's turn: its program and the groups below it. */
const programsOf = (e: Entry) => [e.program, ...(Array.isArray(e.groups) ? e.groups : [])].filter((p): p is Leader => object(p) && Number.isSafeInteger(p.pid) && (p.pid as number) > 1);
/** An entry as it waits: what only a turn has is gone. */
const waiting = ({ takenAt: _t, program: _p, guard: _g, groups: _gs, startedAt: _s, end: _e, ran: _r, behind: _b, passBy: _pb, offeredAt: _o, told: _to, unread: _u, yield: _y, stop: _st, extended: _x, asked: _a, raised: _ra, news, left: _l, pin: _pi, placed: _pl, ...e }: Entry, over: Partial<Entry>): Entry => ({ ...e, ...(e.state !== "held" && news !== undefined ? { news } : {}), state: "waiting", ...over }); // a word to a holder was about its turn
/** What an entry loses with its booking: its lateness counted from that time, so it is measured anew. */
export const spent = (e: Entry): Partial<Entry> => (e.booked === undefined ? {} : { booked: undefined, after: undefined, unbooked: bookedAt(e), lateAt: undefined, late: undefined });
/** Whether an `--at` read as `booked` says again the time that this entry has or had booked and that is past: `08:00` in a command started again at 08:06 is today's, though it reads as tomorrow's. One said with its date is that day's, and an entry that stands since yesterday had yesterday's. */
export const saidAgain = (e: Entry, { booked, dated }: Pick<TurnRequest, "booked" | "dated">, now: number): boolean => ((was) => booked !== undefined && !dated && was !== undefined && was <= now && now - was < 12 * 3600_000 && clock(booked, booked) === clock(was, was))(bookedAt(e) ?? bookedAt({ booked: e.unbooked }));
/** The tier an entry stands at: a reason given with `--urgent` and the boss's own turn go to the front as an urgent todo does, by arrival among themselves. */
export const lineTier = (e: Pick<Entry, "tier" | "urgent" | "boss">): Tier => (e.urgent || e.boss ? "urgent" : e.tier);

/** An entry without the lines of its word that ask for a `--carries` it says by now. */
export function unasked({ news, ...e }: Entry): Entry {
	const left = news?.split("\n").filter((x) => !/--carries ([0-9a-f,]+)/.exec(x)?.[1]!.split(",").every((id) => e.carries?.includes(id)));
	return { ...e, ...(left?.length ? { news: left.join("\n") } : {}) };
}

/** A short one passes no entry of a high todo at all. */
export const passOf = (e: Pick<Entry, "tier" | "urgent" | "boss">): Pick<Waiter, "passMs"> => (lineTier(e) === "high" ? { passMs: 0 } : {});
/** What an entry has from those that wait for it, directly or through others: the front, that no short one passes it, and the earliest time one of them came. */
export function firmOf(items: readonly OrderItem[], edges: readonly Edge[]): (id: string) => Pick<Waiter, "front" | "since" | "passMs"> {
	if (!edges.length) return () => ({});
	const { ranks } = orderKey(items, edges, 0), own = new Map(items.map((x) => [x.id, x])); // with no step for a tier the key is the age alone
	return (id) => ((r, x) => ({ ...(r.tier === "urgent" && x.tier !== "urgent" ? { front: true as const } : {}), ...(r.tier === "high" && x.tier !== "high" ? { passMs: 0 } : {}), ...(r.key.queuedAt < x.queuedAt ? { since: r.key.queuedAt } : {}) }))(ranks.get(id)!, own.get(id)!);
}
/** How long the last runs of a key took, when more than half of the last five took longer than a short entry may. One that failed early says nothing of how long the job takes; one that ran longer does, however it ended. */
export function overranBy(past: readonly Past[], key: string): Est | undefined {
	const last = past.filter((r) => r.key === key && (r.end === "done" || r.end === "cap" || r.ms > SHORT_MS)).slice(-5).map((r) => r.ms);
	return last.filter((ms) => ms > SHORT_MS).length * 2 > last.length ? { low: Math.min(...last), high: Math.max(...last) } : undefined;
}
/** The last runs a line keeps: 20 per key, of the 50 keys that ran last. */
export function trimPast(rows: readonly Past[]): Past[] {
	const seen = new Map<string, number>(), kept: Past[] = [];
	for (const row of [...rows].reverse()) {
		const n = seen.get(row.key) ?? 0;
		if (n >= HISTORY_RUNS || (n === 0 && seen.size >= HISTORY_KEYS)) continue;
		seen.set(row.key, n + 1);
		kept.push(row);
	}
	return kept.reverse();
}

export function openLine(d: LineDeps) {
	if (!LOCK_NAME.test(d.line)) throw new Error(`a line's name is 1 to 32 of a-z, 0-9 and -, not "${d.line}"`);
	const now = d.now ?? Date.now, mono = d.mono ?? (() => performance.now()), alive = d.alive ?? pidAlive, startOf = d.startOf ?? realStartOf, birthOf = birthsFor(d), pid = d.pid ?? process.pid;
	const dir = join(d.root, d.line), waitDir = join(dir, "wait"), pastFile = join(dir, "history.json"), every = d.heartbeatMs ?? HEARTBEAT_MS;
	const { read, parse, list, touch, live, sweep, link, finished } = slotFiles(dir, now, alive), stamp = (): Stamp => ({ wall: now(), mono: mono() });
	const log: SlotLog = (event, facts) => d.log?.(event, { line: d.line, ...facts });
	const wakes = { dir, log, event: "turn-wake", ...(d.writer ? { writer: d.writer } : {}) };
	const runs = d.runs ?? ((p: Leader) => {
		if (process.platform === "win32") return pidAlive(p.pid);
		if (!groupRuns(p.pid)) return false;
		return sameNow(p, { startOf, birthOf }) !== false; // the group's id is another process's by now when that one started at another time
	});
	// A sleeping borrower still owns the result even when another process scans before its first pulse.
	const borrowerAlive = (e: Entry) => alive(e.pid) && sameNow({ pid: e.pid, started: e.started, ...bornOf(e) }, { startOf, birthOf }) !== false;
	const publish = (file: string, folder: string, name: string, value: unknown) => finished(folder, name, JSON.stringify(value), (temp) => renameSync(temp, file));
	const remove = (file: string) => { try { unlinkSync(file); } catch { /* gone */ } };

	let mine: string | undefined; // this process's start time, read once: the step's lock tells a reused pid by it
	/** Runs `change` while no other process changes this line; undefined when one is at it now. Everything in it is a few file calls. */
	// A synchronous line change scans its files repeatedly. Read the parked owners at most once per step.
	let snapshot: LineOwners | undefined;
	function step<T>(change: () => T, readOnly = false): { done: T } | undefined {
		mine ??= startOf(process.pid);
		const lock = takeLock(dir, "step", { train: d.line, step: 0, pid: process.pid, ...(mine ? { started: mine } : {}) }, { startOf, birthOf, alive: pidAlive });
		if (!lock.ok) return undefined;
		try { snapshot = {}; const done = change(); if (!readOnly) record(); return { done }; } finally { snapshot = undefined; lock.release(); }
	}

	interface Dead { k: number; entry?: Entry; at: number }
	/** What a line's folder holds, unordered: its turns, the dead ones among them, the waiters, and the files of the places kept long enough. In a wake nobody is judged by a file's age. */
	function scan(folder: string, wake = false, owners: LineOwners = snapshot ?? {}) {
		const pass = wake ? "wake" : "read", waiters: Waiter[] = [], holders: Holder[] = [], dead: Dead[] = [], expired: string[] = [], waits = join(folder, "wait");
		/** Entries off the line whose session or process is still to hear of it, and joined ones whose session was just found gone. */
		const over: Entry[] = [], away: { entry: Entry; k?: number }[] = [], clearLeft: Entry[] = [];
		// A parked join keeps its rank without taking a turn. Its return, not its old pid's death, starts the ordinary grace period.
		const parked = (e: Entry) => d.stateDir ? (owners.sleeping ??= new Map(parkedRoles(d.stateDir, now()).filter(r => !r.park.failed || r.park.byBoss).map(r => [r.park.session, r.ended.at]))).get(e.session) : undefined;
		// The waiters first: a waiter that took its turn made its lock before it removed its waiter's file, so no look misses it in both.
		for (const name of list(waits)) {
			const file = join(waits, name), at = mtimeOf(file);
			if (at === undefined || !WAIT.test(name)) continue;
			const entry = parse(read(file)), kept = wake || now() - (isEntry(entry) ? entry.left ?? at : at) <= (isEntry(entry) && entry.left !== undefined && entry.news !== undefined ? WORD_MS : KEEP_MS);
			if (!isEntry(entry) || `${entry.id}.json` !== name) { if (entry === undefined && !kept) expired.push(file); continue; } // another version's entry is left alone
			const joined = entry.kind === "join" && entry.left === undefined;
			if (entry.end) { if (kept) over.push(entry); else expired.push(file); }
			else if (entry.kind === "command" && entry.with !== undefined) waiters.push({ entry }); // it has no process any more, and stands for as long as the run that is to carry it
			// The park is published before pi quits. Its old pid may still be alive.
			else if (entry.kind === 'join' && !entry.final && parked(entry) !== undefined) {
				if (entry.left !== undefined) { delete entry.left; clearLeft.push(entry); }
				waiters.push({ entry, parked: true, parkedAt: parked(entry)! });
			}
			else if (joined ? alive(entry.pid) : entry.left === undefined && (live(entry.pid, file, pass) || !!entry.away && borrowerAlive(entry))) waiters.push(entry.away ? { entry, kept: true } : { entry });
			else if (entry.final) expired.push(file);
			else if (kept || joined) {
				delete entry.away; // only a live borrower can still report the remote result
				waiters.push({ entry, kept: true, ...(parted(entry) ? { parted: true } : {}) }); if (joined) away.push({ entry });
			}
			else expired.push(file);
		}
		for (const name of list(folder)) {
			const m = LOCK.exec(name), file = join(folder, name), at = m ? mtimeOf(file) : undefined;
			if (!m || at === undefined) continue;
			const k = Number(m[1]), entry = parse(read(file));
			if (!isEntry(entry)) (entry !== undefined || now() - at <= KEEP_MS ? holders : dead).push({ k, at }); // a newer version's turn is held for as long as its file is there
			else if (entry.kind === "join") {
				const here = entry.left === undefined && alive(entry.pid);
				if (entry.state === "offered") holders.push({ k, entry, ...(!wake && (!here || now() >= Math.max(entry.offeredAt ?? 0, entry.told ?? 0) + ANSWER_MS) ? { lapsed: true } : {}) });
				else if (here || wake || entry.left === undefined || now() - entry.left <= KEEP_MS) { holders.push({ k, entry, ...(here ? {} : { gone: true }) }); if (!here && entry.left === undefined) away.push({ entry, k }); }
				else dead.push({ k, entry, at });
			}
			else if (live(entry.pid, file, pass)) holders.push({ k, entry });
			else if ((!(num(entry.passBy) && now() >= entry.passBy) && programsOf(entry).some(runs)) || (object(entry.guard) && !alive(entry.pid) && runs(entry.guard))) holders.push({ k, entry, gone: true }); // a guard watches a wrapper that merely stood still for as long as that lives
			else dead.push({ k, entry, at });
		}
		// One that crashed while it took its turn, or gave it back, stands in both: it has the turn.
		const turns = new Set(holders.map((h) => h.entry?.id)), both = waiters.filter((w) => turns.has(w.entry.id));
		for (const w of both) (waiters.splice(waiters.indexOf(w), 1), expired.push(join(waits, `${w.entry.id}.json`)));
		return { waiters, holders: holders.map(({ k, entry, gone, lapsed }): Holder => ({ k, ...(entry ? { entry } : {}), ...(gone ? { gone } : {}), ...(lapsed ? { lapsed } : {}) })).sort((a, b) => a.k - b.k), dead, expired, over, away, clearLeft };
	}
	/** Whether an entry whose process is gone had its 15 minutes: it stays only for a word to its session, and nobody waits for it. */
	const parted = (e: Entry) => e.with === undefined && e.left !== undefined && now() - e.left > KEEP_MS;
	/** The entries of every line of this computer, or of every one but this, that still wait, keep their place, or run. It reads all those lines, so one look asks once, and not for its own, which it has read (`based`). */
	const allStanding = (but?: "this") => new Set(list(d.root).filter((name) => LOCK_NAME.test(name) && !(but && join(d.root, name) === dir)).flatMap((name) => ((s) => [...s.waiters.filter((w) => !parted(w.entry)).map((w) => w.entry.id), ...s.holders.flatMap((h) => (h.entry ? [h.entry.id] : []))])(scan(join(d.root, name)))));
	const stands = (id: string) => allStanding().has(id);

	/** The order the last step kept (`Order`). */
	const kept = (): Order | undefined => ((c) => (object(c) && object(c.order) && num(c.order.at) && Array.isArray(c.order.ids) ? { at: c.order.at, ids: c.order.ids.filter((id) => typeof id === "string"), ...(object(c.order.stand) ? { stand: c.order.stand as Record<string, string> } : {}) } : undefined))(parse(read(join(dir, "line.json"))));
	/** Keeps the order while somebody's place hangs on it. Only inside the step. */
	function record() {
		if (removed) return;
		try {
			const file = join(dir, "line.json");
			if (existsNow(file) && parse(read(file)) === undefined) return; // it would lose its width and its pause
			const s = scan(dir, waking()), old = kept(), { all, stand } = based(s, true), next = all.map((w) => w.entry.id), pins = all.map((w) => w.entry.pin?.at ?? 0);
			if (!all.some((w) => w.entry.pin)) { if (old) configure({ order: undefined }); return; }
			const stands = Object.fromEntries(next.map((id) => [id, stand(id) ?? old?.stand?.[id] ?? ""]));
			if (old && old.ids.join() === next.join() && next.every((id) => old.stand?.[id] === stands[id]) && pins.every((at) => at <= old.at)) return;
			configure({ order: { at: Math.max(now(), old?.at ?? 0, ...pins), ids: next, stand: stands } });
		} catch { /* the order before it stands, and the next step keeps this one */ }
	}
	function configure(over: { width?: number; pause?: Pause | undefined; order?: Order | undefined }) {
		const c = parse(read(join(dir, "line.json"))), next = { v: 1, ...(object(c) ? c : {}), ...over };
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		publish(join(dir, "line.json"), dir, "line", next);
	}

	function config(): { width: number; pause?: Pause } {
		const c = parse(read(join(dir, "line.json"))), p = object(c) && object(c.pause) ? c.pause : undefined;
		const width = object(c) && Number.isSafeInteger(c.width) && (c.width as number) >= 1 && (c.width as number) <= 64 ? (c.width as number) : 1;
		const until = typeof p?.until === "string" ? Date.parse(p.until) : p?.until, ends = num(until) ? until : undefined;
		return { width, ...(p && !(ends !== undefined && ends <= now()) ? { pause: { why: str(p.why) ? p.why : "", ...(ends !== undefined ? { until: ends } : {}), at: num(p.at) ? p.at : now(), ...(str(p.by) ? { by: p.by } : {}), ...(p.boss === true ? { boss: true as const } : {}), ...(num(p.told) ? { told: p.told } : {}) } } : {}) };
	}
	/** Whether a waiter counts as short, and what its last runs say against it. */
	function shortOf(e: Entry, ran: () => readonly Past[]): Pick<Waiter, "short" | "overran"> {
		if (e.est.high > SHORT_MS || (e.kind === "command" && e.sorts !== e.pid)) return {};
		const overran = overranBy(ran(), e.key);
		return overran ? { overran } : { short: true };
	}
	/**
	 * The waiters by age and tier and by the places somebody gave, before the short ones go ahead. A prerequisite takes the place of what waits on it (`orderKey`'s inheritance), and so does an entry that carries others.
	 * While somebody's place counts, the kept order is the line: who is in it stays where it is, and only who came, rose or fell since goes to its place, alone (`rise`, `fall`), then whom somebody placed since.
	 * `all`: those who have an offer too, where they stand again when it is withdrawn. `stand`: what an entry's place rests on (`standOf`). `whole`: the order to keep, whatever an older sb reads.
	 */
	function based({ waiters, holders }: Pick<ReturnType<typeof scan>, "waiters" | "holders">, whole = false) {
		const by = new Map(waiters.map((w) => [w.entry.id, w])), edges = waiters.flatMap(({ entry: e }): Edge[] => [prerequisite(e), e.with].flatMap((other): Edge[] => (other === undefined ? [] : [[e.id, other]])));
		const items = waiters.map(({ entry: e }) => ({ id: e.id, queuedAt: e.queuedAt, tier: lineTier(e) })), { ranks } = orderKey(items, edges, LINE_STEP_MIN), firm = firmOf(items, edges);
		let elsewhere: Set<string> | undefined;
		const standsNow = (id: string) => holders.some((h) => h.entry?.id === id) || (elsewhere ??= allStanding("this")).has(id);
		const unmet = (e: Entry) => {
			const booked = bookedAt(e), other = prerequisite(e), { at } = condition(e) ?? {};
			if (booked !== undefined) return booked > now();
			return other !== undefined ? (by.has(other) ? !parted(by.get(other)!.entry) && ranks.get(e.id)!.blocked : standsNow(other)) : Boolean(e.after) && !(num(at) && at <= now()); // a condition this version does not know holds the entry back
		};
		const stopping = waiters.some((w) => w.entry.hold !== undefined) ? new Set(d.holds?.standing().map((h) => h.id)) : undefined;
		const ranked = [...ranks.values()].sort(compareRank).map(({ id }): Waiter => ((w) => ({ ...w, ...(unmet(w.entry) ? { unmet: true as const } : {}), ...(w.entry.hold !== undefined && stopping?.has(w.entry.hold) ? { held: w.entry.hold } : {}), ...(w.entry.with !== undefined ? { carried: true as const } : {}) }))(by.get(id)!));
		// From its time on a booked entry stands first; only a place that somebody gives another before it goes ahead.
		const due = ranked.filter((w) => (bookedAt(w.entry) ?? Infinity) <= now()).sort((a, b) => a.entry.booked! - b.entry.booked!), list = [...due, ...ranked.filter((w) => !due.includes(w))];
		const stand = (id: string) => ((r) => r && standOf(r, by.get(id)!.entry))(ranks.get(id));
		const offers = holders.flatMap(({ entry: e }): Waiter[] => (e && e.startedAt === undefined && !e.program ? [{ entry: e }] : [])).sort((a, b) => (a.entry.takenAt ?? 0) - (b.entry.takenAt ?? 0));
		// A command of an older sb waits for its place by the links alone. While one waits the line is read as it reads it, or each could wait for the other.
		const order = !whole && waiters.some(({ entry: e, kept: k }) => e.kind === "command" && !k && e.with === undefined && e.sorts !== e.pid) ? undefined : kept(), slot = new Map(order?.ids.map((id, i) => [id, i]));
		const moves = new Map(waiters.map(({ entry: { id } }) => [id, movedOf(order?.stand?.[id], stand(id), order?.at ?? 0)]));
		/** Its place in the kept order. None for one that came since or gave its booking up. */
		const at = ({ entry: { id } }: Waiter) => (moves.get(id) === "none" ? undefined : slot.get(id));
		const goesBefore = (a: Waiter, b: Waiter) => compareRank(ranks.get(a.entry.id)!, ranks.get(b.entry.id)!) < 0;
		/** A booking whose time has come stands first, unless somebody gave it another place since. */
		const leads = (x: Waiter) => due.includes(x) && !(x.entry.pin && x.entry.pin.at >= x.entry.booked!);
		/** Those of the kept order as they stand, with who came, rose or fell since. */
		function standing(): Waiter[] {
			const loose = new Set(list.filter((w) => at(w) === undefined || (due.includes(w) ? w.entry.booked! > order!.at : !w.entry.pin && moves.get(w.entry.id) !== undefined)));
			const line = [...list, ...offers].filter((w) => !loose.has(w) && at(w) !== undefined).sort((a, b) => at(a)! - at(b)!), stayed = new Set(line);
			for (const w of loose) if (due.includes(w)) line.splice(line.findLastIndex((x) => leads(x) && x.entry.booked! <= w.entry.booked!) + 1, 0, w);
			for (const w of loose) if (!due.includes(w)) {
				const next = at(w) === undefined ? -1 : line.findIndex((x) => stayed.has(x) && at(x)! > at(w)!), last = line.findLastIndex((x) => stayed.has(x) && at(x)! < at(w)!) + 1;
				line.splice(moves.get(w.entry.id) === "down" ? fall(line, w, last) : rise(line, w, next < 0 ? line.length : next), 0, w);
			}
			return line;
		}
		/** Where one goes that came, or that rises: before all it goes before by age and tier, past the places given among them. An urgent one passes every given place, and an offer. */
		function rise(line: readonly Waiter[], w: Waiter, from: number) {
			const urgent = ranks.get(w.entry.id)!.tier === "urgent";
			let to = from;
			for (let i = from - 1; i >= 0; i--) {
				const x = line[i]!, offered = offers.includes(x), given = x.entry.pin !== undefined || (offered && lineTier(x.entry) !== "urgent");
				if (x.entry.with !== undefined) { if (to === i + 1 && (urgent || !x.entry.pin) && goesBefore(w, x)) to = i; continue; }
				if (leads(x) || (!given && (offered || goesBefore(x, w)))) break;
				if (urgent || !given) to = i;
			}
			return to;
		}
		/** Where one goes that falls: behind all that go before it by age and tier, whoever placed them. */
		function fall(line: readonly Waiter[], w: Waiter, from: number) {
			let to = from;
			for (let i = from; i < line.length; i++) {
				const x = line[i]!;
				if (offers.includes(x)) continue;
				if (x.entry.with !== undefined) { if (to === i && goesBefore(x, w)) to = i + 1; continue; }
				if (leads(x) || goesBefore(x, w)) to = i + 1;
				else if (!x.entry.pin) break;
			}
			return to;
		}
		const all = order ? standing() : list;
		// An offer that no order knows was the first of its line; only an urgent one that came since goes before it.
		let first = 0;
		for (const w of offers) if (at(w) === undefined) {
			while (first < all.length && !offers.includes(all[first]!) && lineTier(all[first]!.entry) === "urgent" && all[first]!.entry.queuedAt > (w.entry.takenAt ?? 0)) first++;
			all.splice(first++, 0, w);
		}
		/** Whether a place given at `at` still counts for this entry: not one from before the time it had booked, once that has come, or it would lose the start it was promised. */
		const holds = (w: Waiter, at: number) => !due.includes(w) || at >= w.entry.booked!;
		// Then each place given since, beside the entry it names, in the order they were given: it moves that one from where it stood, and nobody else.  Beside a command of an older sb only a waiter counts as the one it stands beside, as that one reads it.
		for (const w of all.filter((x) => !offers.includes(x) && x.entry.pin && x.entry.pin.at > (order?.at ?? -1) && holds(x, x.entry.pin.at)).sort((a, b) => a.entry.pin!.at - b.entry.pin!.at)) {
			const pin = w.entry.pin!, target = all.find((x) => x.entry.id === (pin.before ?? pin.behind));
			if (!target || target === w || !holds(target, pin.at) || (!order && !whole && offers.includes(target))) continue;
			all.splice(all.indexOf(w), 1);
			all.splice(all.indexOf(target) + (pin.before === undefined ? 1 : 0), 0, w);
		}
		return { list: all.filter((w) => !offers.includes(w)), all, firm, stand };
	}
	/** The waiters in the line's order, with who is passed over: short ones first (`shortFirst`), else as `based` has them. */
	function ordered(s: Pick<ReturnType<typeof scan>, "waiters" | "holders">): Waiter[] {
		const { list, firm } = based(s);
		let runs: Past[] | undefined;
		const older = s.waiters.some(({ entry: e, kept: k }) => e.kind === "command" && !k && e.with === undefined && e.rules !== e.pid);
		const marked = list.map((w) => ({ ...w, ...passOf(w.entry), ...firm(w.entry.id), ...(older ? { passMs: OLD_PASS_MS } : {}), ...shortOf(w.entry, () => (runs ??= past())) }));
		return marked.some((w) => w.short) ? shortFirst(marked.map((w, base) => ({ ...w, base })), now()) : marked;
	}
	const lookOf = (s: ReturnType<typeof scan>): LineLook => {
		const holds = d.holds?.standing() ?? [], l: LineLook = { line: d.line, ...config(), holders: s.holders, waiters: ordered(s), ...(holds.length ? { holds } : {}), ...((lent) => (lent ? { lent } : {}))(d.lent?.()) };
		const state=d.stateDir,drain=state&&drainUntil(state,now());
		if(state&&drain&&!l.pause){
			// A drain is not a line pause: an existing claim may still need a test turn.
			const caps = readCaps(join(state, 'capacity'), now(), true);
			const own = (c: (typeof caps)[number]) => c.todos?.some(t => !t.blocked && !((t.until ?? 0) > now()) && !c.ready.some(r => r.todo === t.id));
			const begun = new Set(caps.filter(c => c.doing.length || own(c) || c.tickets?.some(t => t.status === 'in_progress')).map(c => c.session));
			for (const c of caps) for (const run of c.runs ?? []) begun.add(run);
			const pools = readPools(state);
			for (const p of pools) for (const it of readItems(state, p.key)) {
				if (it.state === 'claimed' && it.claim && !it.from?.finished) begun.add(lineageHead(state, it.claim.by));
			}
			const holdsTicket = (key: string, session: string) => { try { return heldTickets(state, key, id => lineageHead(state, id) === session, true); } catch { return false; } }; // one bad claim file must not stop every line
			const allowed = (e: Entry) => begun.has(e.session) || pools.some(p => holdsTicket(p.key, e.session));
			l.waiters = l.waiters.map(w => allowed(w.entry) ? w : { ...w, unmet: true });
			l.holders = l.holders.map(h => h.entry?.state === 'offered' && !allowed(h.entry) ? { ...h, barred: 'drain' } : h);
			if (!l.waiters.some(able) && !l.holders.some(h => h.entry && allowed(h.entry))) l.pause = { why: `box draining until ${new Date(drain).toISOString()}`, at: now(), until: drain, boss: true };
		}
		const room = free(l), next: Entry[] = [];
		return {
			...l,
			holders: l.holders.map((h) => ((b) => (b ? { ...h, barred: b.id } : h))(h.entry && h.entry.startedAt === undefined ? barrier({ ...l, holders: l.holders.filter((x) => x !== h) }, h.entry, now()) : undefined)),
			waiters: l.waiters.map((w) => {
				const b = able(w) ? barrier(l, w.entry, now(), next) : undefined;
				if (canTake(w) && !b && next.length < room) next.push(w.entry);
				return b ? { ...w, barred: b.id } : w;
			}),
		};
	};
	/** The waiters whose session has not heard yet that they wait for a booking: a joined entry's, since a command says it itself. */
	const untold = (look: LineLook) => look.waiters.flatMap((w) => ((at) => (w.entry.kind === "join" && at !== undefined && w.entry.toldOf !== at ? [{ ...w, at }] : []))(w.barred === undefined ? undefined : bookedAt(look.waiters.find((x) => x.entry.id === w.barred)!.entry)));
	/** The bookings nobody came for: 5 minutes past their time without their process or session. A process that merely stands still has its own again when it looks. */
	const missed = (look: LineLook) => look.waiters.filter((w) => w.kept && (w.entry.left !== undefined || !alive(w.entry.pid)) && now() >= (bookedAt(w.entry) ?? Infinity) + ANSWER_MS);
	/** The turns nobody has: a lapsed offer's among them, once somebody can use it. */
	const free = (look: LineLook) => (look.pause ? 0 : Math.max(0, look.width - look.holders.filter((h) => !h.lapsed).length));
	/** Where `id` stands in a look, by the same count as `placesOf` (a sleeping main keeps its rank), and whether its turn has come. */
	function judge(look: LineLook, id: string) {
		const at = look.waiters.filter(canTake).findIndex((w) => w.entry.id === id);
		const before = look.waiters.slice(0, Math.max(0, look.waiters.findIndex((w) => w.entry.id === id))).filter(able).length;
		return { place: before + 1, waiting: Math.max(before + 1, look.waiters.filter((w) => !w.kept && !w.carried).length), come: at >= 0 && at < free(look) };
	}
	/** Whether the entry `id` still carries others: not once its process is gone while the line is free or for 15 minutes, or they would wait for nobody. */
	const carrying = (look: LineLook, id: string) => look.holders.some((h) => h.entry?.id === id) || look.waiters.some((w) => w.entry.id === id && !(w.kept && (free(look) > 0 || parted(w.entry))));
	/** Whether `tend` has something to do: a dead turn or an old place to clear, a session just found gone, a carried entry whose run is over, a joined entry to offer to, an offer to withdraw, a booking nobody came for, a session to tell of one. */
	const due = (s: ReturnType<typeof scan>, look: LineLook) => s.clearLeft.length > 0 || s.away.length > 0 || missed(look).length > 0 || untold(look).length > 0 || s.dead.length > 0 || s.expired.length > 0 || look.waiters.some((w) => w.entry.with !== undefined && !carrying(look, w.entry.with)) || look.waiters.filter(canTake).slice(0, free(look)).some((w) => w.entry.kind === "join")
		|| look.holders.some((h) => h.entry?.state === "offered" && (look.pause || h.barred !== undefined || (h.lapsed && (!alive(h.entry.pid) || look.waiters.some(canTake)))));

	const past = (): Past[] => ((h) => (object(h) && Array.isArray(h.ran) ? h.ran.filter(isPast) : []))(parse(read(pastFile)));
	/** Keeps a run's time; a run already there (its turn was freed as dead while it stood still) gets its own word. Only inside the step. */
	function keep(e: Entry, end: End, ms: number, behind: readonly Left[] = []) {
		try {
			const rows = trimPast([...past().filter((r) => r.id !== e.id), { id: e.id, key: e.key, what: e.what, session: e.session, est: e.est, cap: e.cap, end, ms: Math.max(0, Math.round(ms)), at: now(), ...(e.carries ? { carries: e.carries } : {}), ...(e.todo ? { todo: e.todo } : {}), ...(e.top ? { top: e.top } : {}), ...(e.stop !== undefined ? { boss: true as const } : {}), ...(behind.length ? { behind: [...behind] } : {}) }]);
			publish(pastFile, dir, "history", { v: 1, ran: rows });
		} catch { /* a time that cannot be kept holds no turn */ }
	}
	const waitFile = (id: string) => join(waitDir, `${id}.json`);
	const lockFile = (k: number) => join(dir, `${k}.lock`);
	const put = (e: Entry, k?: number) => { if (k !== undefined) return publish(lockFile(k), dir, e.id, e); mkdirSync(waitDir, { recursive: true, mode: 0o700 }); publish(waitFile(e.id), waitDir, e.id, e); };
	/** Puts an entry back in its place, also the one somebody gave it when its turn never began. A command's process is gone or goes: the place is kept from now. Its waiter's file is there before its lock goes, so no look misses it in both. */
	const putBack = (e: Entry, over: Partial<Entry> = {}) => put(waiting(e, { ...(e.kind === "join" ? {} : { left: now() }), ...(e.startedAt !== undefined ? {} : { ...(e.pin ? { pin: e.pin } : {}), ...(e.placed ? { placed: true } : {}) }), ...over }));
	const back = (e: Entry, k: number, over?: Partial<Entry>) => { putBack(e, over); remove(lockFile(k)); };
	/** Takes an entry off the line. What its session has to hear stays as a waiter's file that says `end`, for a day at most. */
	const out = (e: Entry, k?: number) => { if (e.end && e.news !== undefined) put({ ...waiting(e, {}), left: now(), end: e.end, news: e.news }); else remove(waitFile(e.id)); if (k !== undefined) remove(lockFile(k)); };
	const nextStamp = () => Math.max(now(), ...[kept()?.at, ...scan(dir, true).waiters.map((w) => w.entry.pin?.at)].map((at) => (at ?? 0) + 0.001));
	/** Table.makeWay. A short one it lets pass that went ahead of others gets that place for good, or whoever stands behind it would stand behind them too. */
	function makeWay(e: Entry, k: number, next: Waiter | undefined, over: Partial<Entry> = {}) {
		if (next?.jumped) {
			const look = lookOf(scan(dir, waking())), can = new Set(look.waiters.filter(canTake).map((w) => w.entry.id)), long = baseOf(look).find((id) => can.has(id) && id !== next.entry.id);
			if (long !== undefined) put({ ...next.entry, pin: { at: nextStamp(), before: long, by: "short" } });
		}
		back(e, k, { ...spent(e), ...over, ...(next ? { pin: { at: nextStamp(), behind: next.entry.id, by: "sb" } } : {}) });
		record();
	}
	/** Links an entry into the first free number within the width; its waiter's file goes after. */
	function take(e: Entry, width: number): number | undefined {
		record(); // a place given in this step may name the one that leaves now
		const k = finished(dir, e.id, JSON.stringify(e), (temp) => { for (let n = 1; n <= width; n++) if (link(temp, n)) return n; return undefined; });
		if (k === undefined) return undefined;
		remove(waitFile(e.id));
		return k;
	}
	/** Puts the entries back whose process is gone (not one that stood still: it comes back by itself) and whose program never started. Only inside the step. */
	function unstarted(dead: readonly Dead[]) {
		for (const { k, entry: e } of dead) if (e?.kind === "command" && !e.program && !alive(e.pid)) try { putBack(e); remove(join(dir, `${k}.lock`)); log("turn-back", { id: e.id, slot: k, pid: e.pid, why: "gone" }); } catch { /* it is freed below, or at the next look */ }
	}
	/** Frees the dead turns and the places kept long enough, and clears a crashed writer's leftovers. Only inside the step, outside a wake. */
	function clear(s: ReturnType<typeof scan>) {
		unstarted(s.dead);
		for (const { k, entry: e, at } of s.dead) {
			if (!existsNow(join(dir, `${k}.lock`))) continue;
			if (e?.startedAt !== undefined) keep(e, e.end ?? "dead", e.ran ?? at - e.startedAt); // to its last heartbeat
			remove(join(dir, `${k}.lock`));
			log("turn-freed", { id: e?.id, slot: k, pid: e?.pid, end: e?.end ?? "dead", why: !e ? "unreadable" : alive(e.pid) ? "stale" : "gone" });
		}
		for (const file of s.expired) remove(file);
		for (const folder of [dir, waitDir]) for (const name of list(folder)) if (name.endsWith(".tmp")) sweep(join(folder, name));
	}
	/** Whether nobody is to be judged by a file's or an offer's age: the computer just woke. */
	const waking = () => lookInWake(wakes, now(), d.rowAt?.());
	let seen: ReturnType<typeof lookWatch> | undefined; // the sb server's looks, which find a wake as a waiting command's do
	/** Does what is due, whoever looks: frees the dead, marks the sessions that are gone, brings back the entries whose work no run did (theirs did not end `done`, or its session never said that it did their work too), withdraws the offers nobody took, and offers the free turns to the joined entries
	 * whose turn has come. Only inside the step, outside a wake. */
	function tend() {
		clear(scan(dir));
		const { away, clearLeft } = scan(dir);
		for (const entry of clearLeft) put(entry);
		for (const { entry, k } of away) put({ ...entry, left: now() }, k);
		let look = lookOf(scan(dir));
		for (const { entry: { with: carrier, ...e } } of look.waiters) if (carrier !== undefined && !carrying(look, carrier)) {
			const run = past().find((r) => r.id === carrier), done = run?.end === "done", what = run?.what ?? look.waiters.find((w) => w.entry.id === carrier)?.entry.what, name = what === undefined ? `entry ${carrier}` : `«${what}»`;
			if (done && run.carries?.includes(e.id)) out({ ...e, end: "done", news: `${name} ended done on ${d.line}, and its run carried your «${e.what}» too: that has left the line.` });
			else put({ ...e, ...(e.kind === "command" ? { left: now() } : {}), news: `${e.news === undefined ? "" : `${e.news}\n`}The run of ${name}, which was to carry your «${e.what}» on ${d.line}, ${done ? "ended done, but its session never said that it did your work too" : `did not end done${run ? ` (${run.end})` : ""}`}: «${e.what}» is back in its old place for a run of its own. ${e.kind === "join" ? `\`cli.mjs turn end ${e.id}\` drops it` : "Start its turn run again with the same --key within 15 minutes, or it leaves the line"}.` });
			log("turn-uncarried", { id: e.id, by: carrier, end: run?.end ?? "gone" });
		}
		for (const { entry: e } of missed(lookOf(scan(dir)))) (put({ ...e, ...spent(e), left: e.left ?? mtimeOf(waitFile(e.id)) ?? now() }), log("turn-unbooked", { id: e.id }));
		look = lookOf(scan(dir));
		for (const h of look.holders) if (h.entry?.state === "offered") {
			const e = h.entry, next = look.waiters.find(canTake), here = e.left === undefined && alive(e.pid);
			if (look.pause || !here || h.barred !== undefined) { back(e, h.k, here ? {} : { left: now() }); continue; }
			if (!h.lapsed || !next) continue;
			const misses = (e.misses ?? 0) + (e.told !== undefined || e.unread ? 1 : 0);
			if (misses > 1) out({ ...e, end: "dropped", news: `«${e.what}» left the line ${d.line}: its turn came twice and nobody started it. Join again when the work is ready: \`cli.mjs turn join --line ${d.line} …\`.` }, h.k);
			else makeWay(e, h.k, next, misses ? { misses } : {});
			log("turn-missed", { id: e.id, misses, next: next.entry.id });
		}
		look = lookOf(scan(dir));
		for (const { entry: { told: _t, unread: _u, left: _l, ...e } } of look.waiters.filter(canTake).slice(0, free(look))) if (e.kind === "join" && take({ ...e, state: "offered", takenAt: now(), offeredAt: now() }, look.width) !== undefined) log("turn-offered", { id: e.id });
		look = lookOf(scan(dir));
		for (const w of untold(look)) put({ ...w.entry, toldOf: w.at, news: `${w.entry.news === undefined ? "" : `${w.entry.news}\n`}${barredText(w, look, now())!}` });
	}

	function hold(k: number, first: Entry, waitedAwake: number): Turn {
		const file = join(dir, `${k}.lock`), took = now(), beats = beatWatch(wakes, every, stamp(), { id: first.id, slot: k });
		let body = first, over = false, lost = false;
		const current = () => { const e = parse(read(file)); return isEntry(e) && e.id === first.id ? e : undefined; };
		const beat = () => {
			if (over) return;
			beats.beat(stamp());
			if (current()) try { return touch(file); } catch { /* the next beat tries again */ }
			// Taken over while this process stood still, or removed by hand: back at once when nobody has it.
			const again = step(() => (existsNow(file) ? false : finished(dir, first.id, JSON.stringify(body), (temp) => link(temp, k))));
			if (again && lost !== !again.done) (lost = !again.done), log(lost ? "turn-lost" : "turn-retaken", { id: first.id, slot: k });
		};
		const timer = setInterval(() => { try { beat(); } catch { /* the next beat tries again */ } }, every);
		timer.unref?.();
		const stop = () => { over = true; clearInterval(timer); };
		/** Rewrites the turn's file with `over`, inside the step: by then another may have it, and its file is never touched. */
		const write = (over: (e: Entry) => Partial<Entry>): "ok" | "lost" => {
			const e = current();
			if (!e) return "lost";
			publish(file, dir, first.id, (body = { ...e, ...over(e) }));
			return "ok";
		};
		const change = (over: (e: Entry) => Partial<Entry>) => step(() => write(over))?.done;
		const barred = () => lookOf(scan(dir)).holders.some((h) => h.entry?.id === first.id && h.barred !== undefined);
		/** Puts the entry back into the line before its program started, and passes the turn on. */
		const unstart = (event: string, over: Partial<Entry>) => {
			const s = step(() => {
				const e = current();
				putBack(e ?? body, over);
				if (e) remove(file);
			});
			if (!s) return undefined;
			stop();
			log(event, { id: first.id, slot: k });
			return true as const;
		};
		log("turn-taken", { id: first.id, slot: k, tier: lineTier(first), waitedMs: took - first.queuedAt, awakeMs: Math.round(waitedAwake) });
		return {
			id: first.id, k, waitedMs: took - first.queuedAt, beat, cap: () => current()?.cap ?? body.cap, stopped: () => current()?.stop !== undefined,
			starts(program, guard) {
				const done = step(() => (current() && barred() ? "barred" as const : write(() => ({ program, ...(guard ? { guard } : {}), startedAt: now() }))))?.done;
				if (done === "lost") (stop(), log("turn-lost", { id: first.id, slot: k }));
				return done;
			},
			barred, note: (facts) => change(() => facts), say: (news) => change((e) => ({ news: e.news === undefined ? news : `${e.news}\n${news}` })),
			end(how, ms, behind) {
				const s = step(() => {
					const e = current(), yields = e?.yield && e.stop === undefined && how === "stopped", next = yields ? lookOf(scan(dir, waking())).waiters.find(canTake) : undefined;
					if (yields) return makeWay(e, k, next); // it made way: its place stands
					if (ms !== undefined) keep({ ...body, stop: e?.stop }, how, ms, behind);
					if (e) remove(file);
				});
				if (!s) return undefined;
				stop();
				log("turn-ended", { id: first.id, slot: k, end: how, ...(ms !== undefined ? { ranMs: Math.round(ms), lowMs: body.est.low, highMs: body.est.high, capMs: body.cap } : {}) });
				return true;
			},
			back: () => unstart("turn-back", {}), aside: () => unstart("turn-aside", { left: undefined }),
			leave(how, ms) {
				stop();
				if (!change(() => ({ end: how, ...(ms !== undefined ? { ran: Math.round(ms) } : {}) }))) return undefined;
				log("turn-left", { id: first.id, slot: k, end: how });
				return true;
			},
		};
	}

	/** The first booking that one from `at` for `cap` would overlap, where the line has no turn left beside it; `mine`: the entry that books again. */
	function clash(at: number, cap: number, mine?: string): Entry | undefined {
		const look = lookOf(scan(dir)), over = missed(look), all = [...look.holders.flatMap((h) => h.entry ?? []), ...look.waiters.flatMap((w) => (w.parted || over.includes(w) ? [] : [w.entry]))]
			.flatMap((e) => ((from) => (from === undefined || e.id === mine ? [] : [{ e, from, to: Math.max((e.startedAt ?? Math.max(from, now())) + e.cap, now() + 1) }]))(bookedAt(e))).sort((a, b) => a.from - b.from);
		for (const t of [at, ...all.map((x) => x.from).filter((from) => from > at && from < at + cap)]) {
			const then = all.filter((x) => x.from <= t && t < x.to);
			if (then.length >= look.width) return then[0]!.e;
		}
		return undefined;
	}
	/** Enters the line, taking back the place the session (or the one it took over from) has for the same key: a command's once its process is gone, since one that merely stood still comes back by itself, and a joined entry's at any
	 * time, with the new estimate and cap. Whoever joins again runs its own work, so nobody carries it any more. Only inside the step. */
	function place(req: TurnRequest, kind: Entry["kind"], by: Leader): { entry: Entry; back: boolean } {
		unstarted(scan(dir).dead);
		const old = scan(dir).waiters.filter(({ entry: e }) => (d.owns ?? ((a, b) => a === b))(e.session, req.session) && e.key === req.key && (e.left !== undefined || !alive(e.pid) || (kind === "join" && e.kind === "join"))).sort((a, b) => a.entry.queuedAt - b.entry.queuedAt)[0]?.entry;
		if (old && req.after && "entry" in req.after && waitsFor(lookOf(scan(dir)), req.after.entry, old.id)) throw new Refused(`--after ${req.after.entry} waits for «${old.what}» itself, so neither would ever run`);
		// A booking stays the entry's own until another time or an --after is said; and one started again past its time, as after a /reload, means the same 08:00, not tomorrow's: once that was missed, it is an ordinary entry.
		const was = old && !missed(lookOf(scan(dir))).some((w) => w.entry.id === old.id) ? bookedAt(old) : undefined, same = old !== undefined && saidAgain(old, req, now());
		if (was !== undefined && (req.booked === undefined ? !req.after : same)) req = { ...req, booked: was, after: { at: was } };
		else if (same) { const { booked: _b, after: _a, ...plain } = req; req = plain; }
		else if (req.booked !== undefined) { // the same command by hand, while its first process or its turn still stands
			const s = scan(dir), twin = [...s.holders, ...s.waiters].find(({ entry: e }) => e && e.id !== old?.id && !parted(e) && e.key === req.key && (d.owns ?? ((a, b) => a === b))(e.session, req.session) && saidAgain(e, req, now()))?.entry, passed = req.dated || req.booked === was ? undefined : passedText(req.booked, now());
			if (twin) throw new Refused(twinText(twin, d.line));
			if (passed) throw new Refused(passed); // its own booking of today may have run already, as before a /reload
		}
		const other = req.booked === undefined || (req.booked === was && req.cap <= old!.cap) ? undefined : clash(req.booked, req.cap, old?.id);
		if (other) throw new Refused(clashText(other, d.line, now()));
		const { away: _away, after: _a, urgent: _u, boss: _b, todo: _t, title: _ti, slot: _s, left: _l, name: _n, to: _to, top: _top, project: _p, folder: _fo, with: _w, carries: _c, started: _st, born: _bo, booked: _bk, toldOf: _tf, final: _f, unbooked, ...rest } = old ?? ({} as Partial<Entry>), { dated: _d, ...asks } = req, had = _bk ?? unbooked, { lateAt: _la, late: _lt, ...anew } = rest, kept = req.booked === _bk ? rest : anew;
		const entry: Entry = { ...kept, v: 1, id: old?.id ?? hex(4), line: d.line, ...asks, kind, state: "waiting", pid: by.pid, ...(by.started ? { started: by.started } : {}), ...bornAs(by.pid, by.birth), ...(kind === "command" ? { sorts: by.pid, rules: by.pid } : {}), queuedAt: old?.queuedAt ?? now(), ...(req.booked === undefined && had !== undefined ? { unbooked: had } : {}) };
		put(unasked(entry));
		log(old ? "turn-back" : "turn-joined", { id: entry.id, kind, tier: lineTier(entry), key: entry.key, lowMs: entry.est.low, highMs: entry.est.high, capMs: entry.cap });
		return { entry, back: Boolean(old) };
	}
	/** Enters a command. `held`: the holds that stop its program now. Undefined: another process is in the line's step. */
	function enter(req: TurnRequest, held: () => readonly HeavyHold[] = () => []): Ticket | undefined {
		mkdirSync(waitDir, { recursive: true, mode: 0o700 });
		const entered = step(() => place(req, "command", { pid }))?.done;
		if (!entered) return undefined;
		const { entry, back } = entered, { id } = entry, file = waitFile(id);
		let looks = lookWatch(wakes, id);
		return {
			entry, back,
			pulse() { looks.waking(stamp(), d.rowAt?.()); },
			try(): Attempt {
				const wake = looks.waking(stamp(), d.rowAt?.()), waits = parse(read(file)), theirs = isEntry(waits) ? waits : table.find(id)?.entry;
				if (theirs && theirs.pid !== pid) { const look = lookOf(scan(dir, wake)); return { ...judge(look, id), look, over: theirs }; } // attached, and started again before this look
				try { touch(file); } catch { (mkdirSync(waitDir, { recursive: true, mode: 0o700 }), publish(file, waitDir, id, entry)); } // removed, or this turn was lost: its place stands
				const mark = held()[0]?.id;
				if (isEntry(waits) && waits.hold !== mark) step(() => { const e = parse(read(file)); if (isEntry(e) && e.id === id && e.pid === pid) put({ ...e, hold: mark }); }); // in another process's step the next look writes it
				const s = scan(dir, wake), look = lookOf(s), { come, ...at } = judge(look, id), over = s.over.find((e) => e.id === id), aside = s.waiters.find((w) => w.entry.id === id && w.entry.pid === pid && w.entry.left !== undefined)?.entry;
				if (over) return (remove(file), { ...at, look, over });
				if (aside) return { ...at, look, over: aside };
				if (wake || !(come || due(s, look))) return { ...at, look, ...(wake ? { wake } : {}) };
				const took = step((): Turn | undefined => {
					tend();
					const sure = lookOf(scan(dir));
					const disk = parse(read(file));
					if (!judge(sure, id).come || (isEntry(disk) && disk.pid !== pid) || held().length) return undefined;
					const { news: _n, ...rest } = isEntry(disk) && disk.id === id ? disk : entry, body: Entry = { ...rest, state: "held", pid, takenAt: now() }, k = take(body, sure.width); // a word to one that waits asks nothing of a program that runs
					if (k === undefined) return undefined;
					const waited = looks.awake();
					looks = lookWatch(wakes, id); // one that comes back into the line did not look meanwhile, which is no sleep
					return hold(k, body, waited);
				});
				return { ...at, look, ...(!took ? { busy: true as const } : took.done ? { turn: took.done } : {}) };
			},
			leave() {
				const e = parse(read(file));
				if (isEntry(e) && e.id === id && e.pid === pid) try { publish(file, waitDir, id, { ...e, left: now() }); } catch { /* its pid is gone soon */ }
				log("turn-parted", { id });
			},
		};
	}

	let removed = false;
	const table: Table = {
		past, put, back, makeWay, stamp: nextStamp, out, place, keep, look: () => lookOf(scan(dir, waking())),
		find(id) { const s = scan(dir, waking()), h = s.holders.find((x) => x.entry?.id === id), entry = h?.entry ?? s.waiters.find((w) => w.entry.id === id)?.entry; return entry && { entry, ...(h ? { k: h.k } : {}) }; },
		configure,
		here: (e) => alive(e.pid),
		remove() {
			const s = scan(dir);
			if (s.holders.length || s.dead.length || list(waitDir).length) return false;
			for (const name of ["history.json", "line.json", "wake"]) remove(join(dir, name));
			return (removed = true);
		},
	};
	return {
		name: d.line, enter, past,
		/** After publishing a park, fence out an offer writer that read the old owner. A busy step holds the quit. */
		parkedJoin(id: string) {
			for (let attempt = 0; ; attempt++) {
				const result = step(() => scan(dir).waiters.some(w => w.parked && w.entry.id === id), true);
				if (result) return result.done;
				if (attempt === 4) return undefined;
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
			}
		},
		/** What the line holds now, read only. */
		look: (owners?: LineOwners): LineLook => lookOf(scan(dir, false, owners)),
		stands,
		/** The same with what only the sb server acts on: the entries off the line whose session is still to hear of it, and whether something is due. In a wake nothing is. */
		see(owners?: LineOwners) { const wake = (seen ??= lookWatch(wakes, "server")).waking(stamp(), d.rowAt?.()), s = scan(dir, wake, owners), look = lookOf(s); return { look, over: s.over, due: !wake && due(s, look) }; },
		/** Changes the line, what is due in it done before and after; undefined while another process is in its step. */
		change<T>(work: (t: Table) => T): { done: T } | undefined {
			const done = step(() => { if (!waking()) tend(); const done = work(table); record(); if (!waking()) tend(); return done; });
			if (removed) for (const folder of [waitDir, dir]) try { rmdirSync(folder); } catch { /* somebody joined meanwhile, and the line is theirs */ }
			removed = false;
			return done;
		},
	};
}
const existsNow = (file: string) => mtimeOf(file) !== undefined;

/** The lines of a state folder, by name. */
export const lineNames = (stateDir: string): string[] => slotFiles("", Date.now, pidAlive).list(linesDirOf(lockDirOf(stateDir))).filter((n) => LOCK_NAME.test(n)).sort();

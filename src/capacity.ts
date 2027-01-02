import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type Background, backgroundOf } from "./background.ts";
import { placeWords, type QueuePlace } from "./activity/place.ts";
import { dirname, join } from "node:path";
import { BOARD, type BoardItem, clean, cleanPlan, cleanText, type Count, safeSession, STALE_MS } from "./board.ts";
import type { Plan } from "./boardplan.ts";
import { type BoundRow, readBound, readTickets, type TicketRow } from "./ticketindex.ts";
import { askedInstead, type ClaimRow, readClaims } from "./claims.ts";
import { isTier, type Tier } from "./priority.ts";
import { type LaunchTier, readLaunchTiers } from "./queue/tiers.ts";
import { todoDeadlines, waitWords } from "./todoledger.ts";
import type { Todo } from "./items.ts";
import { UID } from "./todo/fields.ts";
import { handedLine, ridingLinks } from "./todo/handed.ts";
import { type PoolFacts, poolCap } from "./pool/cap.ts";
import { readWaitIndex, type WaitIndex } from './pool/waitindex.ts';
import type { Item, Links } from "./pool/rule.ts";
import { readSnoozes, type Snooze, snoozeEnd, snoozeId, type WatchFact } from "./snooze.ts";
import { adjustWho, budgetNow, type CapAdjust } from "./capadjust.ts";
import { type MemorySignal, PRESSURE, type PressureReading, redSpan } from "./pressurefigures.ts";
import { redWhy } from "./redwhy.ts";
export { PRESSURE, type PressureReading } from "./pressurefigures.ts";

// Device capacity on the work board (docs/specs/2026-11-24-capacity.md): what each main has running and ready in points, and the device row the sb server writes once a minute from them, the
// load and the budget. A main's own session writes its facts (capfill.ts); the server joins them with the subagents it sees running (server/capwatch.ts). Points are the box rule's, kept on the todo
// (`metadata.points`); sb only adds them up. The files sit in `<state dir>/capacity/`: `<session>.json` per main, `_device.json` the server's row, `_sent.json` the events' throttle.

const MIN = 60_000;
/** A todo whose owner runs and that names no points counts this many; so does a running worker no in-progress todo names. */
export const DEFAULT_POINTS = 1, WRITER_POINTS = 0.25;
export const STALE_UNATTENDED_MS = 30 * MIN, UNDER_HOLD_MS = 10 * MIN, SILENT_MS = 30 * MIN, THROTTLE_MS = 30 * MIN, LOAD_SHARE = 0.7;
/** A device row older than this is no reading (the server stopped): readers show nothing. */
export const DEVICE_FRESH_MS = 5 * MIN;
/** The pause seam (shared with pi-agent-basic, which emits it; sb imports nothing from it): one in-process `pi.events` channel. */
export const PAUSE_EVENT = "straw-boss:pause";
const JOBS = 50, DETAIL = 120;

/** A main stopped on its model quota: `until` (epoch ms) when it expects to resume, if known. */
export interface Pause { reason: "quota"; at: number; until?: number; detail?: string }
/** A todo as capacity counts it: its owner, when it names one, and its points. */
export interface Job extends PriorityFacts { owner?: string; points: number; until?: number; /** Ready job's id; older files may lack it. */ todo?: number; /** The todo's uid (a pool claim's task is known by it, docs/specs/2026-12-02-todo-pool.md §7). */ uid?: string }
/** An open todo as the stale reminder names it (docs/specs/2026-11-28-stale-snooze.md): `until`, when `metadata.until` or `metadata.waitsOn` defers it (8.64e15 for a wait on a person). */
export interface CapTodo { id: number; subject: string; until?: number; blocked?: true; /** Its uid, by which a place in a queue names it. */ uid?: string; /** What it waits for in words (`waitWords`), the first 80 characters. */ on?: string }
/** A new session that runs on another model than was wanted (modelcheck.ts): both as `provider/id`, and why as far as its pi can tell. */
export interface ModelMiss { wanted: string; runs: string; why: string; at: number }
/**
 * A main's line on the work board (docs/specs/2026-12-02-todo-pool.md §8, B1): derived from its todo list and name (boardauto.ts `deriveBoard`) and kept in its capacity file, so one file per main carries it. `at`: when the line last changed,
 * which the board's age, its `ended` window and a finished list's 30 minutes count from; a pause or a snooze moves `updated`, never `at`.
 */
export interface Line { at: number; now: string; items: BoardItem[]; count?: Count; who?: string; plan?: Plan }
/** What a main writes: its in-progress todos that have an owner (`doing`), its pending todos whose blockers are all done (`ready`), its open todos (the count, and each: `todos`), its pause, and its snoozes of the stale reminder. */
export interface MainCap extends WaitIndex { /** Its open waits in words that name work a link could follow (pool/waitnames.ts). */ named?: number; /** The runs its host's record holds open (a child of an ended process is in none), and the model it could not get. Read as `bound` is. */ runs?: string[]; model?: ModelMiss; /** Its todos in progress that are bound to a branch (samework.ts); like `tickets`, only for a reader that asks for the waits. */ bound?: BoundRow[]; /** Its todos in progress that a child works on now; read as `bound` is. */ worked?: number[]; /** Every ticket an open or riding todo names, folded (claims.ts `ticketsOf`). Only the file has it, never `readCaps`: the server's ticket look goes by it (server/ticketwatch.ts). */ works?: string[]; /** What stands behind each claimed todo (claims.ts), as the main's own look judged it; none from an older session: not known. */ claims?: ClaimRow[]; chat?: true; /** Private: effective tiers of open ledger items, never a device or board field. */ launchTiers?: LaunchTier[]; /** The pi process that has taken a turn; a new `pi -c` can reuse the same session id. */ turnPid?: number; background?: Background; v: 1; session: string; updated: number; doing: Job[]; ready: Job[]; open: number; deadlines?: number[]; pause?: Pause; todos?: CapTodo[]; /** Past the listed todos: the earliest deferral end of the open ones the file does not list, 0 when one of them is not deferred (r3-F004). */ rest?: number; snoozes?: Snooze[]; /** Its board line (B1). */ line?: Line; /** Its todos with a ticket (ticketindex.ts): read only with the local wait index, never in a board or device row. */ tickets?: TicketRow[] }

const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
interface PriorityFacts { tier?: Tier; ticket?: string; labels?: string[] }
/** Absent tier means normal, including in older capacity files. These ticket details stay in the local main file. */
function priorityFacts(tier: unknown, ticket: unknown, labels: unknown): PriorityFacts {
	return { ...(isTier(tier) && { tier }), ...(typeof ticket === "string" && ticket.trim() && { ticket: ticket.trim() }), ...(Array.isArray(labels) && { labels: labels.filter((l): l is string => typeof l === "string") }) };
}
const job = (t: CapTask): Job => ({ ...priorityFacts(t.tier, t.ticket, t.labels), ...(t.owner ? { owner: t.owner } : {}), points: t.points ?? DEFAULT_POINTS, ...(t.uid ? { uid: t.uid } : {}) });

/** A ledger record as capacity counts it. */
export type CapTask = PriorityFacts & Pick<Todo, "id" | "subject" | "status" | "owner" | "blockedBy" | "points" | "uid" | "riding" | "handed">;
const TASK_STATUSES = new Set(["pending", "in_progress", "completed"]);
/** Every record of a todo snapshot as capacity counts it (review r2-F001): the whole ledger, apart from the board's display parser (items.ts `todosOf`) and its 200 rows. */
export function capTasksOf(snapshot: unknown): CapTask[] {
	const tasks = (snapshot as { tasks?: unknown } | null | undefined)?.tasks;
	return (Array.isArray(tasks) ? tasks : []).flatMap((t: Record<string, unknown> | null): CapTask[] => {
		if (!(typeof t?.id === "number" && typeof t.subject === "string" && TASK_STATUSES.has(t.status as string))) return [];
		const md = (typeof t.metadata === "object" && t.metadata !== null ? t.metadata : {}) as Record<string, unknown>, owner = typeof t.owner === "string" ? t.owner.trim().slice(0, 64) : "", points = num(md.points, 0, 10) ?? num(t.points, 0, 10);
		return [{ ...priorityFacts(md.priority, md.ticket, md.labels), id: t.id, subject: t.subject, status: t.status as Todo["status"], ...(owner ? { owner } : {}), ...(typeof t.uid === "string" && /^t_[a-z2-7]{10}$/.test(t.uid) ? { uid: t.uid } : {}), ...(Array.isArray(t.blockedBy) ? { blockedBy: t.blockedBy.filter(Number.isSafeInteger) } : {}), ...(points !== undefined ? { points } : {}), ...(ridingLinks(t).length ? { riding: true as const, handed: handedLine(t) } : {}) }];
	});
}

/** A todo list's capacity facts. A blocker the list no longer holds (deleted) blocks nothing; one handed over blocks until its work has landed. */
export function capOfTodos(list: readonly CapTask[], snapshot?: unknown): Pick<MainCap, "doing" | "ready" | "open" | "deadlines"> {
	const dates = todoDeadlines(snapshot), deadlines = list.flatMap((t) => t.status !== "completed" && dates.has(t.id) ? [dates.get(t.id)!] : []);
	const done = new Set(list.filter((t) => t.status === "completed" && !t.riding).map((t) => t.id)), known = new Set(list.map((t) => t.id));
	const free = (t: CapTask) => (t.blockedBy ?? []).every((id) => done.has(id) || !known.has(id));
	return {
		doing: list.filter((t) => t.status === "in_progress" && t.owner).slice(0, JOBS).map(job),
		ready: list.filter((t) => t.status === "pending" && free(t)).slice(0, deadlines.length ? 200 : JOBS).map(({ uid: _u, ...t }) => ({ ...job(t), todo: t.id, ...(dates.has(t.id) ? { until: dates.get(t.id)! } : {}) })),
		...(deadlines.length ? { deadlines: deadlines.slice(0, 200) } : {}),
		open: list.filter((t) => t.status !== "completed").length,
	};
}

/** Open todos a capacity file lists: every one, for the stale reminder decides on the whole list (review F006); past the bound the file keeps the count, and the ones it does not list are unanswered work (r2-F001). A row shows `SHOWN` of them. */
const TODOS = 5000, OPEN_MAX = 1_000_000, SHOWN = 3, SUBJECT = 80;
/** A todo list's open todos for the stale reminder, each with its deferral's end. */
export const openTodos = (list: readonly CapTask[], snapshot?: unknown, keep: ReadonlySet<number> = new Set()): CapTodo[] => openOf(list, snapshot, keep).todos;
/** `openTodos`, and `rest` (`MainCap.rest`) when the bound leaves some out. */
export function openOf(list: readonly CapTask[], snapshot?: unknown, keep: ReadonlySet<number> = new Set()): { todos: CapTodo[]; rest?: number } {
	const dates = todoDeadlines(snapshot), words = waitWords(snapshot), open = list.filter((t) => t.status !== "completed"), kept = open.filter((t) => keep.has(t.id)).slice(0, TODOS);
	// A todo snoozed on its own stays inside the bound, so the reader honours its snooze (r3-F004); the rest fill the room left, the soonest due first (one not deferred before any deferred),
	// so what is left out is the latest deferred, and `rest` says when the first of it is due: until then none of it is unanswered.
	const due = (t: CapTask) => dates.get(t.id) ?? 0, others = open.filter((t) => !keep.has(t.id)).sort((a, b) => due(a) - due(b)), room = TODOS - kept.length;
	const ids = new Set([...kept, ...others.slice(0, room)].map((t) => t.id)), out = others.slice(room);
	const blockers=new Set(list.filter(t=>t.status!=='completed'||t.riding).map(t=>t.id));
	const todos = open.filter((t) => ids.has(t.id)).map((t) => ({ id: t.id, subject: clean(t.subject, SUBJECT), ...(t.status==='pending'&&t.blockedBy?.some(id=>blockers.has(id))&&{blocked:true as const}), ...(dates.has(t.id) ? { until: dates.get(t.id)! } : {}), ...(t.uid ? { uid: t.uid } : {}), ...(words.has(t.id) ? { on: clean(words.get(t.id), SUBJECT) } : {}) }));
	return { todos, ...(out.length ? { rest: due(out[0]!) } : {}) };
}

/** The seam's payload checked: `{ v: 1, state: "paused" | "resumed", reason: "quota", until?, detail? }`; anything else is ignored. */
export function pauseOf(data: unknown, now: number): { state: "paused"; pause: Pause } | { state: "resumed" } | undefined {
	const d = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
	if (d.v !== 1 || d.reason !== "quota") return undefined;
	if (d.state === "resumed") return { state: "resumed" };
	if (d.state !== "paused") return undefined;
	const until = num(d.until, 0, 8.64e15), detail = clean(d.detail, DETAIL);
	return { state: "paused", pause: { reason: "quota", at: now, ...(until !== undefined ? { until } : {}), ...(detail ? { detail } : {}) } };
}

/** `<state dir>/capacity`, beside the board folder (whose listing the board's readers and purge own). */
export const capDir = (boardDir: string) => join(dirname(boardDir), "capacity");
/** The worker cap: `capacity.budget` of `<state dir>/config.json` (points over 0, at most 1000; none when unset), moved by a standing main's adjustment in force (capadjust.ts, 0 included). Read at each call. */
export const readBudget = budgetNow;
/** How long a main moves nothing before it is stale (docs/specs/2026-11-28-stale-snooze.md): on an attended device and on an unattended one. */
export interface StaleMs { attendedMs: number; unattendedMs: number }
export const STALE_DEFAULTS: StaleMs = { attendedMs: STALE_MS, unattendedMs: STALE_UNATTENDED_MS };
/** An idle main with a todo it can do now is woken this long after its last turn, day or night (boss 2027-01-01: 「系統應該自己有閒置喚醒」); the interval of `StaleMs`, when shorter, comes first, and is what lies between two wakes of one stretch. */
export const IDLE_WAKE_MS = 15 * MIN;
/** `capacity.staleMinutes` and `capacity.staleUnattendedMinutes` of `<state dir>/config.json`: whole minutes, 1 to 1440; anything else keeps today's 120 and 30. Read at each look. */
export function readStale(stateDir: string): StaleMs {
	let c: Record<string, unknown> | undefined;
	try { c = (JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8")) as { capacity?: Record<string, unknown> }).capacity; } catch { /* none, or not JSON: the defaults */ }
	const minutes = (v: unknown, ms: number) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1440 ? (v as number) * MIN : ms);
	return { attendedMs: minutes(c?.staleMinutes, STALE_DEFAULTS.attendedMs), unattendedMs: minutes(c?.staleUnattendedMinutes, STALE_DEFAULTS.unattendedMs) };
}
const DEVICE = "_device.json", SENT = "_sent.json";
export function writeJson(dir: string, name: string, value: unknown): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, name), temp = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}
const readJson = (file: string): Record<string, unknown> | undefined => {
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
};
const jobsOf = (v: unknown, max = JOBS): Job[] => (Array.isArray(v) ? v.slice(0, max).flatMap((j: Record<string, unknown> | null) => {
	const points = num(j?.points, 0, 10), owner = clean(j?.owner, 64);
	return points === undefined ? [] : [{ ...priorityFacts(j?.tier, j?.ticket, j?.labels), ...(owner ? { owner } : {}), points, ...(Number.isSafeInteger(j?.todo) && (j!.todo as number) > 0 ? { todo: j!.todo as number } : {}), ...(num(j?.until, 0, 8.64e15) !== undefined ? { until: j!.until as number } : {}), ...(typeof j?.uid === "string" && /^t_[a-z2-7]{10}$/.test(j.uid) ? { uid: j.uid } : {}) }];
}) : []);

export function writeCap(dir: string, cap: MainCap): void {
	if (!safeSession(cap.session)) throw new Error("This session has no id a capacity file can be named for");
	writeJson(dir, `${cap.session}.json`, cap);
}
export const removeCap = (dir: string, session: string) => void (safeSession(session) && rmSync(join(dir, `${session}.json`), { force: true }));
/** Every main's file that passes the check; the server's own files and anything else are skipped. */
export function readCaps(dir: string, at: number = Date.now(), withWaits = false): MainCap[] {
	let names: string[] = [];
	try { names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith("_")); } catch { /* none yet */ }
	// A file is parsed again only when its stat moved (identity, size, and times to the nanosecond, r4-F001) or ten minutes passed: a main's file lists up to 5,000 todos, and the watch reads every one each minute (Performance in the stale-snooze spec).
	const had = capsSeen, now = new Map<string, Seen>();
	capsSeen = now;
	return names.flatMap((name): MainCap[] => {
		const path = join(dir, name), st = statOf(path), old = had.get(path);
		if (!st) return [];
		const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`, keep = old && old.key === key && at - old.checked < REVALIDATE_MS;
		const read = keep ? old : { key, checked: at, caps: capOf(path, name) };
		now.set(path, read);
		return withWaits ? read.caps : (read.plain ??= read.caps.map(ordinary));
	});
}
/** A main's file without what only a reader that asks for the waits gets: its wait index, and what its todos and its runs are known by. */
function ordinary(c: MainCap): MainCap {
	const { waits: _w, closed: _c, waitTodos: _t, blocks: _bl, tickets: _ids, bound: _b, worked: _r, launchTiers: _tiers, runs: _runs, model: _m, ...rest } = c;
	return rest.todos?.some((t) => t.uid !== undefined || t.on !== undefined) ? { ...rest, todos: rest.todos.map(({ uid: _u, on: _o, ...t }) => t) } : rest;
}
const REVALIDATE_MS = 10 * MIN;
type Seen = { key: string; checked: number; caps: MainCap[]; plain?: MainCap[] };
let capsSeen = new Map<string, Seen>();
const statOf = (path: string) => { try { return statSync(path, { bigint: true }); } catch { return undefined; } };
function capOf(path: string, name: string): MainCap[] {
	const raw = readJson(path), session = name.slice(0, -".json".length);
	if (raw?.v !== 1 || raw.session !== session || !safeSession(session) || num(raw.updated, 0, 8.64e15) === undefined) return [];
	const p = raw.pause as Record<string, unknown> | undefined, at = num(p?.at, 0, 8.64e15), until = num(p?.until, 0, 8.64e15), detail = clean(p?.detail, DETAIL);
	const pause = p?.reason === "quota" && at !== undefined ? { reason: "quota" as const, at, ...(until !== undefined ? { until } : {}), ...(detail ? { detail } : {}) } : undefined;
	const todos = Array.isArray(raw.todos) ? raw.todos.slice(0, TODOS).flatMap((t: Record<string, unknown> | null): CapTodo[] => (Number.isInteger(t?.id) && (t!.id as number) >= 1 ? [{ id: t!.id as number, subject: clean(t!.subject, SUBJECT), ...(t!.blocked===true&&{blocked:true as const}), ...(num(t!.until, 0, 8.64e15) !== undefined ? { until: t!.until as number } : {}), ...(typeof t!.uid === "string" && UID.test(t!.uid) ? { uid: t!.uid } : {}), ...((on) => (on ? { on } : {}))(clean(t!.on, SUBJECT)) }] : [])) : undefined;
	const snoozes = readSnoozes(raw.snoozes), line = lineOf(raw.line), background = backgroundOf(raw.background);
	return [{ ...readWaitIndex(raw), ...readLaunchTiers(raw), ...((n) => n && { named: Math.floor(n) })(num(raw.named, 1, TODOS)), ...(raw.chat === true && { chat: true }), ...(typeof raw.turnPid === "number" && raw.turnPid > 0 && { turnPid: raw.turnPid }), ...(Array.isArray(raw.tickets) && { tickets: readTickets(raw.tickets) }), ...(Array.isArray(raw.bound) && { bound: readBound(raw.bound) }), ...(Array.isArray(raw.worked) && { worked: raw.worked.filter(Number.isSafeInteger).slice(0, 64) as number[] }), ...((claims) => claims && { claims })(readClaims(raw.claims)), ...(Array.isArray(raw.runs) && { runs: raw.runs.filter((x): x is string => typeof x === "string").slice(0, 64) }), ...((model) => model && { model })(missOf(raw.model)), v: 1, session, ...(background && { background }), updated: raw.updated as number, doing: jobsOf(raw.doing), ready: jobsOf(raw.ready, 200), ...(Array.isArray(raw.deadlines) ? { deadlines: raw.deadlines.slice(0, 200).filter((n) => num(n, 0, 8.64e15) !== undefined) } : {}), open: typeof raw.open === "number" && raw.open >= 0 ? Math.min(Math.floor(raw.open), OPEN_MAX) : 0, ...(pause ? { pause } : {}), ...(todos ? { todos } : {}), ...(todos && num(raw.rest, 0, 8.64e15) !== undefined ? { rest: raw.rest as number } : {}), ...(snoozes.length ? { snoozes } : {}), ...(line ? { line } : {}) }];
}
/** A model miss as a session wrote it, one line each. */
function missOf(raw: unknown): ModelMiss | undefined {
	const m = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>, wanted = clean(m.wanted, 120), runs = clean(m.runs, 120), at = num(m.at, 0, 8.64e15);
	return wanted && runs && at !== undefined ? { wanted, runs, why: clean(m.why, 200), at } : undefined;
}
/** The reader's check of a line: the board's caps again by cutting, a count within 0..total..OPEN_MAX (independent of the display cut), a plan through `cleanPlan`; none without a time and a `now`. */
function lineOf(raw: unknown): Line | undefined {
	const l = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>, at = num(l.at, 0, 8.64e15), text = cleanText(l), c = l.count as Partial<Count> | undefined;
	if (at === undefined || !text.now) return undefined;
	const count = Number.isSafeInteger(c?.done) && Number.isSafeInteger(c?.total) && c!.done! >= 0 && c!.done! <= c!.total! && c!.total! <= OPEN_MAX ? { done: c!.done!, total: c!.total! } : undefined, who = clean(l.who, BOARD.label), plan = cleanPlan(l.plan);
	return { at, ...text, ...(count ? { count } : {}), ...(who ? { who } : {}), ...(plan ? { plan } : {}) };
}
/** The files of sessions that are not live and older than a day go. */
export function purgeCaps(dir: string, live: ReadonlySet<string>, now: number): void {
	for (const c of readCaps(dir)) if (!live.has(c.session) && now - c.updated > 24 * 3600_000) removeCap(dir, c.session);
}

/** The todos of a capacity file that could be done now, as one number: it changes when one is done, put off, blocked or added, and with nothing else a main does to its list. While it stays, the wakes of its main come further and further apart
 * (capwatch.ts, AN-F001). A snooze is no part of it, nor what waits; a list the file could not hold counts by how many it left out. */
export function todosKey(c: Pick<MainCap, "open" | "todos" | "rest"> | undefined, now: number): number {
	const ids = c?.todos?.flatMap((t) => (t.blocked || (t.until !== undefined && t.until > now) ? [] : [t.id])).sort((a, b) => a - b) ?? [], unseen = c?.rest !== undefined && c.rest > now ? 0 : (c?.open ?? 0) - (c?.todos?.length ?? 0);
	return [...ids, -Math.max(0, unseen)].reduce((h, n) => Math.imul(h ^ n, 16777619), 2166136261) >>> 0;
}
/** A live main as the server sees it: its workers are the names of the subagents of its pane that run now (and, for any main, the device's live trains). */
export interface MainFacts { session: string; name: string; workspace: string; /** The device its pane says it was opened for (`sb_opened_by=link:<device id>`). */ openedFor?: string; /** A manually opened coordinator and its live pi process. */ manual?: { pid?: number }; /** The workspace's and tab's labels (the owner lookup names them). */ workspaceLabel?: string; tab?: string; role: "main" | "train"; state: string; /** Its Herdr pane's `agent_status`. */ paneStatus?: string; commanding?: boolean; duty?: string; workers: string[]; writers?: string[]; fileMtime?: number; /** Its subagents' run ids, and the places it and they have in a queue now (queued.ts): never idle. `queueLeft`: when a look first saw it in none, the floor of its idle time. */ kids?: string[]; places?: QueuePlace[]; queueLeft?: number; /** The newest entry of its session file that is not its taking of a stale notice (server/worked.ts, r2-F003); unread, `fileMtime` counts. */ worked?: number; /** Its last move lies before the readable tail, of unknown time (worked.ts): the watch takes the episode's (capwatch.ts `knownMoves`, r3-F002). */ movedUnknown?: true; entryUpdated?: number; background?: boolean; /** It says a monitor of it runs, and none does (armedloop.ts `wakesItself`). */ deadMonitors?: true; /** All that runs of it is a loop that fires too late to spare it the reminder (same place). */ farLoops?: true; /** Its children that stand in a pane and are known dead: no part of `workers` (capops.ts, an unattended device). */ dead?: { id: string; name: string }[]; /** A main of kind worker opened for a teammate's device: its own points (its route). */ selfPoints?: number; /** Its `boss_watch` watches, which hold the stale reminder until their first change (docs/specs/2026-11-28-stale-snooze.md). */ watches?: WatchFact[] }
/** One main's row of the device: points in use, its ready todos (the smallest's points), its open todos, its pause, and whether it is stale. */
export interface MainRow { session: string; name: string; workspace: string; points: number; ready: number; minReady?: number; /** Idle with unsnoozed ready work and no running child: a red drop can wake this main. */ idleReady?: true; open: number; paused?: { until?: number; detail?: string }; stale?: true; /** Idle with work it can do now for `IDLE_WAKE_MS`: the server wakes it. Local only. */ wake?: true; standing?: true; /** The running workers sampled, folded (workercap.ts matches a launch to them); the local file only, never on the wire. */ workers?: string[]; /** The deployed units by name and points (the head page's supply tray); local only, like `workers`. */ units?: { name: string; points: number }[];
	/** The stale reminder (docs/specs/2026-11-28-stale-snooze.md), local only like `workers`: a stale main's unanswered todos (the first three, and their count), its last move, the snooze whose end woke the reminder (by its identity), and the snoozes that hold. */
	todos?: { id: number; subject: string }[]; unanswered?: number; moved?: number; woke?: { at: number; why: string; id: string }; snoozes?: Snooze[];
	/** The later of its own move in its session file and its entry's write, and the todos it could do now as one number: what a notice records (capwatch.ts, r2-F002, AN-F001). */
	basis?: number; todosKey?: number; /** Why it is not stale, local only (`StaleFacts.hold`). */ hold?: StaleFacts["hold"]; /** Its nearest place in a queue, in words (`2nd in line mac`): never idle, never under. Local only. */ line?: string; /** Its launches waiting in the launch queue (capqueue.ts), local only like `workers`. */ queued?: string[]; /** `MainCap.named`, local only. */ named?: number }
/** The device row. `under`: since when the device has had room for its smallest ready todo (held 10 minutes before it is flagged). The launch queue (capqueue.ts, docs/specs/2026-12-05-load-gate.md §2.5): since when `pressure` holds, the memory readings a refusal names, and the queued launches by tier. */
export interface DeviceCap { v: 1; at: number; points: number; budget?: number; /** A standing main's move of the cap (capadjust.ts): `budget` is the moved figure, `base` the boss's; local only. */ adjust?: Omit<CapAdjust, "v">; load1: number; cores: number; /** The load monitor's level (server/loadsampler.ts), when a fresh sample gave one. */ pressure?: Pressure; /** Local only. */ redTrialStart?: number; levelSince?: number; busyPct?: number; memPct?: number; swapGrowPct?: number; psiFull60?: number; queued?: Partial<Record<Tier, number>>; ready: number; minReady?: number; open: number; unattended: boolean; under?: number; mains: MainRow[]; /** The work pool's facts (docs/specs/2026-12-02-todo-pool.md §7), and its scripts' units (local only). */ pool?: PoolFacts & { units?: { name: string; points: number }[]; /** The claims in use (local only): a launch of one takes its points over (review F002). */ claims?: { uid: string; by: string; points: number }[] } }

/** A worker's or owner's name as they are matched: case- and space-folded. */ export const nameKey = (name: string) => name.trim().toLowerCase();
const round = (n: number) => Math.round(n * 100) / 100;

/** A main's stale verdict with what the reminder says: the unanswered todos and the snooze that woke it (when stale or to be woken), its last move, and the snoozes that hold now. `stale` is the mark the board and the towers show; `wake`, the reminder is due. */
export interface StaleFacts { stale: boolean; wake?: true; todos?: { id: number; subject: string }[]; /** The unanswered todos' count: the listed ones and those past the file's list (r2-F001). */ unanswered?: number; moved?: number; basis?: number; woke?: { at: number; why: string; id: string }; snoozes: Snooze[]; /** The nearest place it has in a queue, in words. */ line?: string; /** Not stale only because of this, for the server's log (`line`: it waits in a queue; `background`: a monitor or an armed loop; `deferred`: every open todo waits or is snoozed). */ hold?: "line" | "pause" | "background" | "working" | "dialog" | "watch" | "snooze" | "deferred" }
type StaleMain = Pick<MainFacts, "state" | "paneStatus" | "commanding" | "duty" | "fileMtime" | "worked" | "entryUpdated" | "background" | "watches" | "places" | "queueLeft"> & { session?: string; workers?: readonly string[]; points?: number };
type StaleCap = Pick<MainCap, "background" | "open" | "pause" | "deadlines" | "todos" | "rest" | "snoozes" | "claims"> & Partial<Pick<MainCap, "ready">>;
/** The first end the server saw of each snooze, by `snoozeId` (review F001): kept in `_sent.json`, so a later watch line, the snooze's own time, or a restart never moves it. */
export type SnoozeEnds = Record<string, number>;
export const inDialog = (main?: Pick<MainFacts, "paneStatus" | "state">) => main?.paneStatus === "blocked" || main?.state === "waiting";
/**
 * Whether a main is stale. On an unattended device: it has open todos, runs nothing (no running worker or train, no points in use: a main commanding work is never stale), is not paused, and neither its session file nor its board entry moved for 30 minutes (whatever its state). Elsewhere the board's own rule: idle,
 * commanding nothing, not standing, and its entry over 2 hours old. A paused main is never stale, nor one whose Herdr pane is working: it is moving (boss 2026-11-26 「herdr state 還在 working 的 agent 不必被詢問」). An open dialog holds the reminder on either device.
 * The two spans are `capacity.staleUnattendedMinutes` and `capacity.staleMinutes` (`o`); see `staleFacts` for the snoozes (docs/specs/2026-11-28-stale-snooze.md).
 */
export const staleOf = (m: StaleMain, c: StaleCap | undefined, unattended: boolean, now: number, o: StaleMs = STALE_DEFAULTS, ends?: SnoozeEnds): boolean => staleFacts(m, c, unattended, now, o, ends).stale;

/** On an unattended device (boss 2026-12-25): how long a running monitor holds the reminder, from its start, and a `boss_watch` with no first change, from when it was set; and how long a pane that says working does, from the last entry of its session file. */
export const MONITOR_HOLD_MS = 60 * MIN, WORKING_HOLD_MS = 120 * MIN;
/** Whether a pane has said working for `WORKING_HOLD_MS` with no new entry in its session file. */
export const stuckWorking = (m: Pick<MainFacts, "paneStatus" | "fileMtime">, now: number) => m.paneStatus === "working" && m.fileMtime !== undefined && now - m.fileMtime >= WORKING_HOLD_MS;
/** What runs in the background of a main of an unattended device and holds its reminder: a wake that fired and is not handled, and a monitor in its first hour. An armed loop never does. */
const boxHeld = (b: Background | undefined, now: number) => b !== undefined && (b.kind !== "monitor" || b.woken === true || now - (b.last ?? b.at) < MONITOR_HOLD_MS);

/** The todos a main in a queue could start all the same (boss 2026-12-25): ready and due ones that no place was taken for. None when a place names no open todo of the list, for then nobody can tell. */
function besideQueue(places: readonly QueuePlace[], c: StaleCap | undefined, held: ReadonlySet<number>, now: number): { id: number; subject: string }[] {
	const todos = c?.todos ?? [], needed = new Set<number>(), due = (at?: number) => at === undefined || at <= now;
	for (const { todo } of places) {
		const t = todo && todos.find((x) => (todo.uid !== undefined && x.uid !== undefined ? x.uid === todo.uid : todo.id !== undefined ? x.id === todo.id : todo.title !== undefined && x.subject === clean(todo.title, SUBJECT)));
		if (!t) return [];
		needed.add(t.id);
	}
	const ready = new Set((c?.ready ?? []).flatMap((j) => (j.todo !== undefined && due(j.until) ? [j.todo] : [])));
	return todos.filter((t) => ready.has(t.id) && due(t.until) && !needed.has(t.id) && !held.has(t.id)).map(({ id, subject }) => ({ id, subject }));
}

/**
 * `staleOf` with its reasons (docs/specs/2026-11-28-stale-snooze.md). Never stale besides: while one of its watches has sent no line since it started, while a snooze of the whole main holds, or when every open todo is
 * deferred (`metadata.until`, `metadata.waitsOn`) or snoozed on its own. A snooze that ended after the main's last move (the later of its file and its entry) makes it stale at once, without a new span.
 * A claimed todo its main is asked about instead (claims.ts `askedInstead`) is no part of the reminder: one main gets one of the two for it in a day.
 * A main of an older build lists no todos: its open count against its deadlines decides, as before.
 * On an unattended device a loop, a monitor over an hour old, a watch with no first change after an hour, and a pane that has said working for two hours with no new entry hold nothing (boss 2026-12-25).
 * A todo that waits for an open one before it (`blocked`) is no part of it either: when that one can be done now, it is the one named.
 * `wake`: under the same conditions, `IDLE_WAKE_MS` after the last move on either device, never after the board line alone.
 * `ends`: the first end seen of each snooze, read and added to (review F001). The session file counts by `worked`, the main's own last move there, so the delivery of a notice moves nothing (r2-F003).
 */
export function staleFacts(m: StaleMain, c: StaleCap | undefined, unattended: boolean, now: number, o: StaleMs = STALE_DEFAULTS, ends: SnoozeEnds = {}): StaleFacts {
	const ended = (c?.snoozes ?? []).map((s) => {
		const id = snoozeId(m.session ?? "", s), end = ends[id] ?? snoozeEnd(s, m.watches, now);
		if (end !== undefined) ends[id] ??= end;
		return { s, id, end };
	});
	const snoozes = ended.filter((x) => x.end === undefined).map((x) => x.s), queue = m.places?.length ? placeWords(m.places[0]!) : undefined, no: StaleFacts = { stale: false, snoozes, ...(queue ? { line: queue } : {}) };
	const held = new Set([...snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : [])), ...askedInstead(c?.claims, now)]), beside = queue ? besideQueue(m.places!, c, held, now) : [];
	const hold = c?.pause ? "pause" : queue && !beside.length ? "line" : (unattended ? boxHeld(c?.background, now) : m.background) ? "background" : m.paneStatus === "working" && !(unattended && stuckWorking(m, now)) ? "working" : inDialog(m) ? "dialog" : m.watches?.some((w) => w.ended === undefined && w.toldAt <= w.added && !(unattended && now - w.added >= MONITOR_HOLD_MS)) ? "watch" : snoozes.some((s) => s.todo === undefined) ? "snooze" : undefined; if (hold) return { ...no, hold };
	const todos = queue ? beside : c?.todos?.filter((t) => !(t.until !== undefined && t.until > now) && !t.blocked && !held.has(t.id)).map(({ id, subject }) => ({ id, subject }));
	// Open todos the file could not list: work, never "no work" (r2-F001), unless the file says all of them are deferred past now (r3-F004).
	const unseen = !queue && c?.todos && !(c.rest !== undefined && c.rest > now) ? Math.max(0, c.open - c.todos.length) : 0;
	if (c && c.open > 0 && (todos ? !todos.length && !unseen : (c.deadlines ?? []).filter((at) => at > now).length >= c.open)) return { ...no, hold: "deferred" };
	const moved = Math.max(m.worked ?? m.fileMtime ?? 0, m.entryUpdated ?? 0, m.queueLeft ?? 0), woke = ended.filter((x) => x.end !== undefined && x.end > moved).sort((a, b) => b.end! - a.end!)[0];
	const due = (span: number, from: number) => now - from > span || woke !== undefined;
	// Attended, the board entry's time counts; a main with open work and no entry (a finished line the board purged, none written) counts its last move, so it is never without a reminder (r3-F001).
	const since = m.entryUpdated !== undefined ? Math.max(m.entryUpdated, m.queueLeft ?? 0) : (c?.open ?? 0) > 0 && moved > 0 ? moved : undefined;
	// A child that rests on a monitor of its own leaves its main not commanding: the todo is still the child's (AN-F002).
	const rests = !m.commanding && !m.workers?.length && (unattended ? !m.points : m.state === "idle" && m.duty !== "standing"), work = (c?.open ?? 0) > 0 && moved > 0;
	const stale = rests && (unattended ? work && due(o.unattendedMs, moved) : since !== undefined && due(o.attendedMs, since));
	const wake = rests && work && due(Math.min(IDLE_WAKE_MS, unattended ? o.unattendedMs : o.attendedMs), moved), told = stale || wake;
	const last = unattended ? (moved > 0 ? moved : undefined) : since;
	return { stale, ...(wake ? { wake } : {}), snoozes, ...(queue ? { line: queue } : {}), basis: moved, ...(last !== undefined ? { moved: last } : {}), ...(told && todos ? { todos, unanswered: todos.length + unseen } : {}), ...(told && woke ? { woke: { at: woke.end!, why: woke.s.why, id: woke.id } } : {}) };
}

/** The device row: count running owners' todo points, 1 for each unmatched worker or train, nothing for the main itself. Ready: pending with blockers done and no running owner.
 * Waking the main requires a ready job matched by id to a due open todo. Unknown or unlisted jobs are not evidence, whatever the aggregate ready count. */
export function joinCaps(o: { mains: MainFacts[]; caps: MainCap[]; budget?: number | undefined; adjust?: Omit<CapAdjust, "v"> | undefined; load1: number; cores: number; pressure?: Pressure | undefined; unattended: boolean; now: number; stale?: StaleMs; ends?: SnoozeEnds; /** Every pool item of the device: claimable ones are ready work, claimed points in use until a worker runs them; `link`, the store's links of every pool. */ pool?: { items: Item[]; link: Links } }): DeviceCap {
	const caps = new Map(o.caps.map((c) => [c.session, c])), trains = o.mains.filter((m) => m.role === "train").map((m) => nameKey(m.name)), named = new Set<string>();
	const mains = o.mains.filter((m) => m.role === "main").map((m): MainRow => {
		const file = caps.get(m.session), c = m.deadMonitors && file?.background?.kind === "monitor" ? (({ background: _dead, ...rest }): MainCap => rest)(file) : file, own = new Set(m.workers.map(nameKey)), runs = (owner?: string) => owner !== undefined && (own.has(nameKey(owner)) || trains.includes(nameKey(owner)));
		const self = m.duty === "worker" ? (m.selfPoints ?? DEFAULT_POINTS) : undefined; // a worker main counts itself, and its own steps are no ready work of the device
		const doing = self !== undefined ? [] : (c?.doing ?? []).filter((j) => runs(j.owner)), ready = self !== undefined ? [] : (c?.ready ?? []).filter((j) => j.until === undefined || j.until <= o.now).slice(0, JOBS).filter((j) => !runs(j.owner));
		doing.forEach((j) => named.add(nameKey(j.owner!)));
		const writers = new Set(m.writers?.map(nameKey)), weighted = doing.filter(j => !writers.has(nameKey(j.owner!))), fallback = (w: string) => writers.has(nameKey(w)) ? WRITER_POINTS : DEFAULT_POINTS;
		const points = (self ?? 0) + weighted.reduce((n, j) => n + j.points, 0) + [...own].filter(w => !weighted.some(j => nameKey(j.owner!) === w)).reduce((n, w) => n + fallback(w), 0);
		const minReady = ready.length ? Math.min(...ready.map((j) => j.points)) : undefined, units = new Map<string, { name: string; points: number }>();
		for (const j of weighted) units.set(nameKey(j.owner!), { name: clean(j.owner, 40), points: round((units.get(nameKey(j.owner!))?.points ?? 0) + j.points) });
		if (self !== undefined) units.set(nameKey(m.name), { name: clean(m.name, 40), points: self });
		const sf = staleFacts({ ...m, background: (m.background && !m.farLoops) || !!c?.background, points }, c, o.unattended, o.now, o.stale, o.ends);
		const readyIds = new Set(ready.flatMap(j => j.todo ?? []));
		for (const s of sf.snoozes) { if (s.todo === undefined) readyIds.clear(); else readyIds.delete(s.todo); }
		const idle = m.state === "idle" && !sf.line && !["working", "blocked"].includes(m.paneStatus ?? "") && !m.commanding && !own.size && !doing.length && !c?.pause && !c?.background;
		const idleReady = idle && readyIds.size > 0 && c?.todos?.some(t => readyIds.has(t.id) && (t.until === undefined || t.until <= o.now));
		for (const w of m.workers) if (!units.has(nameKey(w))) units.set(nameKey(w), { name: clean(w, 40), points: fallback(w) });
		return {
			session: m.session, name: clean(m.name, 40), workspace: m.workspace, points: round(points), ready: ready.length, ...(idleReady ? { idleReady: true } : {}), ...(minReady !== undefined ? { minReady } : {}), open: c?.open ?? 0,
			...(c?.pause ? { paused: { ...(c.pause.until !== undefined ? { until: c.pause.until } : {}), ...(c.pause.detail ? { detail: c.pause.detail } : {}) } } : {}),
			...(sf.stale ? { stale: true as const } : {}), ...(sf.wake ? { wake: true as const } : {}), ...(sf.hold ? { hold: sf.hold } : {}), ...(sf.line ? { line: sf.line } : {}), ...(m.duty === "standing" ? { standing: true as const } : {}), workers: [...own], units: [...units.values()],
			...(sf.todos ? { todos: sf.todos.slice(0, SHOWN), unanswered: sf.unanswered ?? sf.todos.length } : {}), ...(sf.stale || sf.wake || idleReady ? { ...(sf.basis !== undefined ? { basis: sf.basis } : {}), todosKey: todosKey(c, o.now) } : {}), ...(sf.moved !== undefined ? { moved: sf.moved } : {}), ...(sf.woke ? { woke: sf.woke } : {}), ...(sf.snoozes.length ? { snoozes: sf.snoozes } : {}), ...(c?.named ? { named: c.named } : {}),
		};
	});
	const pool = o.pool && poolCap(o.pool.items, new Set(o.caps.flatMap((c) => c.doing.flatMap((j) => (j.uid ? [j.uid] : [])))), o.now, o.pool.link), loose = trains.filter((t) => !named.has(t)).length * DEFAULT_POINTS + (pool?.facts.claimedPoints ?? 0);
	const smallest = [...mains.flatMap((r) => (r.minReady !== undefined ? [r.minReady] : [])), ...(pool?.minReady !== undefined ? [pool.minReady] : [])];
	return {
		v: 1, at: o.now, points: round(mains.reduce((n, r) => n + r.points, 0) + loose), ...(o.budget !== undefined ? { budget: o.budget } : {}), ...(o.adjust && o.budget !== undefined ? { adjust: o.adjust } : {}), load1: round(o.load1), cores: o.cores, ...(o.pressure ? { pressure: o.pressure } : {}),
		ready: mains.reduce((n, r) => n + r.ready, 0) + (pool?.facts.claimable ?? 0), ...(smallest.length ? { minReady: Math.min(...smallest) } : {}), open: mains.reduce((n, r) => n + r.open, 0), unattended: o.unattended, mains,
		...(pool ? { pool: { ...pool.facts, ...(pool.units.length ? { units: pool.units } : {}), ...(pool.claims.length ? { claims: pool.claims } : {}) } } : {}),
	};
}

/** Device pressure from the load sampler (docs/specs/2026-12-03-priority-load.md §3). */ export type Pressure = "green" | "amber" | "red";
/** The level, since when, the samples in a row at amber or worse (`hot`), since when the red figures have held, and since when the current level's leave figures have. */
export interface PressureState { level: Pressure; since: number; hot: number; redFrom?: number; clearFrom?: number }
const finite = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v);
/** The CPU at or over a figure: the busy share when read, else the load per core; unknown is never over. */
const cpuAt = (r: PressureReading, f: { perCore: number; busy: number }) => (finite(r.busyPct) ? r.busyPct >= f.busy : finite(r.load1) && finite(r.cores) && r.cores > 0 ? r.load1 / r.cores >= f.perCore : false);
export const memoryOver = (r: PressureReading, f: { mem: number; signals: Partial<Record<MemorySignal, number>> }) => (finite(r.memPct) && r.memPct < f.mem) || (Object.keys(f.signals) as MemorySignal[]).some(key => finite(r[key]) && r[key] >= f.signals[key]!);
const over = (r: PressureReading, f: (typeof PRESSURE)["red" | "amber" | "redOut" | "amberOut"]) => cpuAt(r, f) || memoryOver(r, f);
const clearOf = (level: Pressure, r: PressureReading) => level === "red" ? !over(r, PRESSURE.redOut) : level === "amber" ? !over(r, PRESSURE.amberOut) : true;
/**
 * The next level from the last state and one sample at `now`. Amber is entered on 2 samples in a row over its figures, red when its figures have held 3 minutes (from green or amber). Red leaves to amber, never
 * to green, once under its leave figures for 10 minutes and 10 minutes after it was entered (both 5 during the local Mac trial); amber leaves to green after 5 and 5. A sample between a level's leave and enter figures changes nothing and restarts its clear time.
 * A waking sample (taken within 5 awake minutes of a wake, docs/specs/2026-12-09-load-allocation.md §4) changes nothing: the level stays what it was before the sleep.
 */
export function pressureOf(prev: PressureState | undefined, r: PressureReading, now: number): PressureState {
	if (r.waking) return prev ?? { level: "green", since: now, hot: 0 };
	const was = prev ?? { level: "green" as Pressure, since: now, hot: 0 }, hot = over(r, PRESSURE.amber) ? was.hot + 1 : 0, redFrom = over(r, PRESSURE.red) ? (was.redFrom ?? now) : undefined;
	const enter = (level: Pressure): PressureState => ({ level, since: now, hot, ...(redFrom !== undefined ? { redFrom } : {}), ...(clearOf(level, r) ? { clearFrom: now } : {}) });
	if (was.level !== "red" && redFrom !== undefined && now - redFrom >= PRESSURE.redHoldMs) return enter("red");
	if (was.level === "green") return hot >= PRESSURE.amberSamples ? enter("amber") : { level: "green", since: was.since, hot, ...(redFrom !== undefined ? { redFrom } : {}) };
	const clearFrom = clearOf(was.level, r) ? (was.clearFrom ?? now) : undefined, span = was.level === "red" ? redSpan(r.redTrialStart, now) : PRESSURE.amberMs;
	if (clearFrom !== undefined && now - clearFrom >= span && now - was.since >= span) return enter(was.level === "red" ? "amber" : "green");
	return { level: was.level, since: was.since, hot, ...(redFrom !== undefined ? { redFrom } : {}), ...(clearFrom !== undefined ? { clearFrom } : {}) };
}

/** The device has room: a budget is set, its points and its smallest ready todo fit in it, and the load is under 0.7 per core. Not yet held for 10 minutes; see `DeviceCap.under`. */
export const roomFor = (d: Pick<DeviceCap, "budget" | "points" | "minReady" | "load1" | "cores">): boolean =>
	d.budget !== undefined && d.minReady !== undefined && d.points + d.minReady <= d.budget && d.load1 < LOAD_SHARE * d.cores;
/** Flagged under capacity: room for 10 minutes or more. */
export const underFor = (d: Pick<DeviceCap, "under">, now: number): number | undefined => (d.under !== undefined && now - d.under >= UNDER_HOLD_MS ? now - d.under : undefined);

export const writeDevice = (dir: string, d: DeviceCap) => writeJson(dir, DEVICE, d);
/** The device row the server wrote, when it is no older than `maxMs`: 5 minutes, or what a reader that knows better asks (the slot table in a wake's minute, heavyslots.ts). */
export function readDevice(dir: string, now: number, maxMs = DEVICE_FRESH_MS, read: (file: string) => unknown = readJson): DeviceCap | undefined {
	const raw = read(join(dir, DEVICE)) as Partial<DeviceCap> | undefined;
	if (raw?.v !== 1 || num(raw.at, 0, 8.64e15) === undefined || now - raw.at! > maxMs || !Array.isArray(raw.mains)) return undefined;
	return raw as DeviceCap;
}
export const readSent = (dir: string): Record<string, number> => Object.fromEntries(Object.entries(readJson(join(dir, SENT)) ?? {}).filter((e): e is [string, number] => typeof e[1] === "number"));
export const writeSent = (dir: string, sent: Record<string, number>) => writeJson(dir, SENT, sent);

const pts = (n: number) => `${round(n)}`;
/** `HH:MM` local, with the date when it is not today. */
export function clock(at: number, now: number): string {
	const d = new Date(at), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
/** `quota · resumes 16:02`, or `quota` when the time is unknown. */
export const pauseText = (p: { until?: number | undefined }, now: number) => (p.until !== undefined ? `quota · resumes ${clock(p.until, now)}` : "quota");
/** A snooze in words (docs/specs/2026-11-28-stale-snooze.md): `snoozed until 14:30: CI runs`, `#3 snoozed until train-a changes: lands next`. */
export const snoozeLine = (s: Snooze, now: number) => `${s.todo !== undefined ? `#${s.todo} ` : ""}snoozed until ${s.watch !== undefined ? `${s.watch} changes` : clock(s.until, now)}: ${s.why}`;
/** `boss_snooze`'s answer: until when, and what replaces it. */
export const snoozeSaid = (s: Snooze, now: number) => `${s.todo !== undefined ? `Todo #${s.todo}'s reminder` : "Reminder"} snoozed until ${s.watch !== undefined ? `watch ${s.watch} sends its next change (${clock(s.until, now)} at the latest)` : clock(s.until, now)} (${JSON.stringify(s.why)}). If your open todos are still unanswered then, sb reminds you again; a new snooze of ${s.todo !== undefined ? `todo #${s.todo}` : "the main"} replaces this one.`;
/** The device's waits in words that name work a link could follow: 0 is the rule holding. */
export const namedIn = (d: Pick<DeviceCap, "mains">) => d.mains.reduce((n, r) => n + (r.named ?? 0), 0);
/** The device line: `capacity 6 / 20 pts · load 0.24 / 32 cores · ready 5 · under 42 min · 1 paused`; at full load `… · red 12 min (swap +6.3 % RAM/10 min) · 4 queued (1 high, 3 normal) · …`, with the readings that hold red (redwhy.ts). */
export function capLine(d: DeviceCap, now: number): string {
	const under = underFor(d, now), paused = d.mains.filter((r) => r.paused).length;
	const since = d.levelSince !== undefined ? Math.floor((now - d.levelSince) / MIN) : 0, queued = (["high", "normal", "low"] as const).filter((t) => d.queued?.[t]).map((t) => `${d.queued![t]} ${t}`), n = Object.values(d.queued ?? {}).reduce((a, b) => a + b, 0);
	return [`capacity ${pts(d.points)}${d.budget !== undefined ? ` / ${pts(d.budget)}` : ""} pts${d.adjust ? ` (boss ${pts(d.adjust.base)}, ${d.adjust.delta > 0 ? "+" : ""}${pts(d.adjust.delta)} by ${adjustWho(d.adjust)})` : ""}`, `load ${pts(d.load1)} / ${d.cores} cores`, ...(d.pressure && d.pressure !== "green" ? [`${d.pressure}${since >= 1 ? ` ${since} min` : ""}${((held) => (held.length ? ` (${held.join(", ")})` : ""))(d.pressure === "red" ? redWhy(d).short : [])}`] : []), ...(n ? [`${n} queued (${queued.join(", ")})`] : []), `ready ${d.ready}`, ...(under !== undefined ? [`under ${Math.floor(under / MIN)} min`] : []), ...(paused ? [`${paused} paused`] : []), ...((n) => (n ? [`${n} waits in words name work`] : []))(namedIn(d)), ...(d.pool && (d.pool.open || d.pool.claimed) ? [`pool ${d.pool.open} open · ${d.pool.claimed} claimed${d.pool.claimedPoints ? ` (${pts(d.pool.claimedPoints)} pts)` : ""}`] : [])].join(" · ");
}
/** The device row as `board_read` gives it: numbers and times, and the paused mains among `shown` (the sessions of the rows the reader sees) by name. */
export const capSection = (d: DeviceCap, now: number, shown: ReadonlySet<string>) => ({
	points: d.points, ...(d.budget !== undefined ? { budget: d.budget } : {}), ...(d.adjust ? { adjust: { base: d.adjust.base, delta: d.adjust.delta, by: adjustWho(d.adjust), why: d.adjust.why, secondsAgo: Math.max(0, Math.round((now - d.adjust.at) / 1000)) } } : {}), load1: d.load1, cores: d.cores, ...(d.pressure ? { pressure: d.pressure } : {}), ...(d.queued ? { queued: d.queued } : {}), ready: d.ready, ...(namedIn(d) ? { wordWaits: namedIn(d) } : {}), ...(d.minReady !== undefined ? { minReady: d.minReady } : {}), open: d.open, unattended: d.unattended,
	...(underFor(d, now) !== undefined ? { underMinutes: Math.floor(underFor(d, now)! / MIN) } : {}), ...(d.pool ? { pool: (({ units: _u, claims: _c, ...f }) => f)(d.pool) } : {}), paused: d.mains.filter((r) => r.paused && shown.has(r.session)).map((r) => ({ main: r.name, ...(r.paused!.until !== undefined ? { until: new Date(r.paused!.until).toISOString() } : {}) })), secondsAgo: Math.max(0, Math.round((now - d.at) / 1000)),
});
/** A board row's capacity from the device row: its points and ready todos, its pause (`quota · resumes 16:02`), and the stale mark the server judged, which replaces the board's own (a paused main is never stale). Nothing without a row. */
export function rowCap(d: DeviceCap | undefined, session: string, now: number): { points?: number; ready?: number; paused?: string; stale?: boolean; snoozes?: Snooze[]; queued?: string[]; wordWaits?: number } {
	const r = d?.mains.find((x) => x.session === session);
	const snoozes = r?.snoozes?.filter((s) => s.until > now); // the row is up to 5 minutes old: a snooze whose time passed since is shown no longer
	return r ? { points: r.points, ready: r.ready, ...(r.paused ? { paused: pauseText(r.paused, now) } : {}), stale: Boolean(r.stale), ...(snoozes?.length ? { snoozes } : {}), ...(r.queued?.length ? { queued: r.queued } : {}), ...(r.named ? { wordWaits: r.named } : {}) } : {};
}

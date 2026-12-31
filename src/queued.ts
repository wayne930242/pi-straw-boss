import { readdirSync } from "node:fs";
import { join } from "node:path";
import { type Background, label } from "./activity/facts.ts";
import { placeWords, queueActivity, type QueuePlace } from "./activity/place.ts";
import { capDir, capTasksOf } from "./capacity.ts";
import { launchFacts } from './queue/launch.ts';
import { isStarting, liveGrant, placeOf, queueDir, readTickets } from "./capqueue.ts";
import type { HeavyWait } from "./heavy/waits.ts";
import { heavyDirOf, openTable } from "./heavyslots.ts";
import { able, comesNext } from "./lineforecast.ts";
import { type Line, type LineLook, type LineOwners, lineNames, lineOf } from "./lines.ts";
import { artifacts } from "./netdata.ts";
import { lineageOf } from "./pool/lineage.ts";
import { lockDirOf } from "./server/trainlock.ts";
import type { ParkPlace } from './waitparking.ts';
export { placeWords, type QueuePlace } from "./activity/place.ts";

// Whether a session waits in a queue of this computer (boss 2026-12-25 「等待排隊的 agent 現在會被當成 閒置，這是不對的判斷」, docs/specs/2026-11-28-stale-snooze.md "A session in a queue is not idle"): a resource line, the heavy
// slots, a launch the red gate holds. Every place that calls a session idle asks here, and nowhere else.
//
// A place counts while its process or session is there. The tables judge that themselves (lines.ts `scan`, slotfiles.ts `live`): what they show as kept, parted, gone or lapsed holds nothing.

/** The places by the session (a main's id, a subagent's run id) that has them. */
export type Queues = ReadonlyMap<string, readonly QueuePlace[]>;

const rank = (p: QueuePlace) => (p.at === "running" ? -2 : p.at === "offered" ? -1 : p.place ?? Infinity), nearest = (a: QueuePlace, b: QueuePlace) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b));
/** A look at the lines from the files, for a caller the sb server hands none. */
const lookAt = (stateDir: string, now: number): LineLook[] => {
	const owners = {};
	return lineNames(stateDir).flatMap((name) => { try { return [lineOf(stateDir, name, process.env, () => now).look(owners)]; } catch { return []; } });
};

/** Every place of this computer's queues, each session's nearest first. A queue whose files do not read shows nobody. */
export function readQueues(stateDir: string, now: number, lines?: readonly LineLook[], o: { /** False: whether a place is a successor's now is not asked, which saves reading the role records. */ heirs?: false; park?: { session: string; places: ParkPlace[]; todos: Set<string | number>; published: [string, string][]; closing?: boolean; ledger?: () => unknown } } = {}): Queues {
	const by = new Map<string, QueuePlace[]>(), add = (ids: readonly (string | undefined)[], p: QueuePlace) => { for (const id of new Set(ids)) if (id) by.set(id, [...(by.get(id) ?? []), p]); };
	const quiet = (work: () => void) => { try { work(); } catch { /* it shows nobody: today's judgement stands */ } };
	// A command's place stands under the session that entered it even after that one handed over; the server moves a joined one itself.
	const memo = {}, head = (session: string) => { try { return o.heirs === false ? session : lineageOf(stateDir, session, memo).at(-1)!; } catch { return session; } };
	for (const l of lines ?? lookAt(stateDir, now)) quiet(() => {
		const places = l.waiters.filter(able);
		const entry = (e: NonNullable<LineLook["holders"][number]["entry"]>, at: QueuePlace["at"], place?: number) => add([e.session, head(e.session)], { queue: "line", line: l.line, at, ...(place ? { place } : {}), since: e.queuedAt, ...(e.todo || e.title ? { todo: { ...(e.todo ? { uid: e.todo } : {}), ...(e.title ? { title: e.title } : {}) } } : {}) });
		for (const h of l.holders) if (h.entry && !h.gone && !h.lapsed) entry(h.entry, h.entry.state === "offered" ? "offered" : "running");
		for (const w of l.waiters) if (!w.parted) {
			if (w.entry.kind === 'join' && w.entry.session === o.park?.session && (!w.kept || o.park.closing)) {
				o.park.places.push({ id: w.entry.id, line: l.line });
				if (w.parked) o.park.published.push([l.line, w.entry.id]);
				else if (!o.park.closing && comesNext(l, w, now)) entry(w.entry, 'waiting', places.indexOf(w) + 1); // still a wait, but one that needs this session here
				if (w.entry.todo) o.park.todos.add(w.entry.todo);
			}
			else if (!w.kept) entry(w.entry, 'waiting', places.indexOf(w) + 1);
		}
	});
	quiet(() => {
		// A ticket's heartbeat is trusted, as the board and the reminders do: no process is looked at, and nothing is evicted. How many slots there are is not asked.
		const t = openTable({ dir: heavyDirOf(lockDirOf(stateDir)), now: () => now, alive: () => true, slots: () => ({ total: 0, inForce: 0, level: "green" }) }), { holders, waiters: waits } = t.look();
		waits.forEach((w, i) => add([w.unit ?? w.session, w.session], { queue: "heavy", line: "heavy", at: "waiting", place: i + 1, waiting: waits.length, since: w.queuedAt, ...(label(w.matched) ? { matched: label(w.matched) } : {}) }));
		for (const h of holders) add([h.unit ?? h.session, h.session], { queue: "heavy", line: "heavy", at: "running", since: Date.parse(h.since) || now });
	});
	quiet(() => {
		let facts: ReturnType<typeof launchFacts> | undefined;
		const all = readTickets(queueDir(capDir(join(stateDir, "board"))), now), held = all.filter((t) => {
			if (t.session !== o.park?.session) return !(liveGrant(t, now) && !t.granted?.untold);
			if (isStarting(t, now) || liveGrant(t, now)) return true;
			if (!facts && o.park.ledger && t.uid) {
				const snapshot = o.park.ledger();
				facts = launchFacts(snapshot, capTasksOf(snapshot), t.session);
			}
			const needs = facts?.launchTiers?.find(row => row.uid === t.uid && row.id === t.todo)?.needs;
			o.park.places.push({ id: t.id, launch: t.name, ...(needs && { needs }) });
			if (t.uid || t.todo) o.park.todos.add(t.uid ?? t.todo!);
			return false;
		}); // one that was granted and told is its main's to start
		for (const t of held) add([t.session, head(t.session)], { queue: "launch", line: "launch", at: "waiting", place: placeOf(all, t.id, now).place, since: t.queuedAt, ...(t.uid || t.todo !== undefined ? { todo: { ...(t.uid ? { uid: t.uid } : {}), ...(t.todo !== undefined ? { id: t.todo } : {}) } } : {}) });
	});
	for (const list of by.values()) list.sort(nearest);
	return by;
}

/** The one question: the places that `ids` (a session's own id, then its children's) have in a queue now, or none. */
export function queuedIn(queues: Queues, ids: Iterable<string | undefined>): QueuePlace[] | undefined {
	const out = new Set<QueuePlace>();
	for (const id of ids) for (const p of (id !== undefined && queues.get(id)) || []) out.add(p);
	return out.size ? [...out].sort(nearest) : undefined;
}

/** The nearest place of every session, for the board and the net. */
export const queueActivities = (stateDir: string, now: number, lines?: readonly LineLook[]): Map<string, Background> => new Map([...readQueues(stateDir, now, lines)].map(([id, list]) => [id, queueActivity(list[0]!)]));

/** One look at the queues for a reader of several sessions: whether one of `ids` (a session's, then its children's) stands in one. */
export function inQueue(stateDir: string, now: number): (ids: Iterable<string | undefined>) => boolean {
	const queues = readQueues(stateDir, now);
	return (ids) => queues.size > 0 && queuedIn(queues, ids) !== undefined;
}
/** Whether a session waits in a queue, by itself or by a child it launched: what it asks of the files before it wakes itself as idle, or asks a child for its report. */
export const waitsInQueue = (stateDir: string, session: string, file: string | undefined, now: number): boolean => inQueue(stateDir, now)([session, ...(file ? launched(file) : [])]);
/** A joined place or a held launch travels with its own main. Commands, grants and children do not, and a place whose turn comes next counts as a wait but holds the session (`busy`). */
export function parkQueue(stateDir: string, session: string, file: string | undefined, now: number, closing = false, ledger?: () => unknown) {
	const places: ParkPlace[] = [], todos = new Set<string | number>(), published: [string, string][] = [];
	const q = readQueues(stateDir, now, undefined, { park: { session, places, todos, published, closing, ledger } });
	const first = places[0], place = first && ('line' in first ? `line ${first.line}` : `launch ${first.launch}`);
	const changing = published.find(([line, id]) => !lineOf(stateDir, line, process.env, () => now).parkedJoin(id));
	return { place, places, todos, changing: changing?.[0], busy: !!changing || q.size > 0 && !!queuedIn(q, [session, ...(file ? launched(file) : [])]) };
}

/** The queues as one sweep over the parked tabs reads them, each once. */
export interface PlaceSnapshot { tickets?: ReturnType<typeof readTickets>; lines: Map<string, ReturnType<Line['see']>>; owners: LineOwners }
/** Old queue writers may evict a dead pid without leaving the usual notice. */
export function missingPlace(stateDir: string, session: string, places: ParkPlace[], now: number, shot: PlaceSnapshot = { lines: new Map(), owners: {} }) {
	const { lines, owners } = shot;
	for (const p of places) {
		if ('launch' in p) {
			if (!(shot.tickets ??= readTickets(queueDir(capDir(join(stateDir, 'board'))), now)).some(t => t.session === session && t.id === p.id)) return `Your queued launch «${p.launch}» (${p.id}) disappeared. Check before queuing it again.`;
		} else {
			if (!lines.has(p.line)) lines.set(p.line, lineOf(stateDir, p.line, process.env, () => now).see(owners));
			const { look, over } = lines.get(p.line)!;
			if (![...look.waiters, ...look.holders].some(w => w.entry?.id === p.id && w.entry.session === session) && !over.some(e => e.id === p.id && e.news))
				return `Your place on ${p.line} (${p.id}) disappeared. Check the line before joining again.`;
		}
	}
}
/** The run ids of every child a session ever launched: a place names one only while the child is there. */
const launched = (file: string) => { try { return readdirSync(join(artifacts(file), "subagent-activity")).map((name) => name.replace(/\.json$/, "")); } catch { return []; } };

/** The places of the children a session runs, as its widget and its reminders read them. A command that runs in a heavy slot is watched like any other: only a wait holds the child's clocks there. */
export const queueWaits = (stateDir: string, now: number): Map<string, HeavyWait> => new Map([...readQueues(stateDir, now, undefined, { heirs: false })].flatMap(([id, list]) => {
	const p = list.find((x) => x.queue !== "heavy" || x.at === "waiting");
	return p ? [[id, { place: p.place ?? 1, queuedAt: p.since, ...(p.queue === "heavy" ? {} : { words: placeWords(p) }) }] as const] : [];
}));

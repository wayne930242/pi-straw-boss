import { ticketField } from "./boardticket.ts";
import { parseLinks } from "./pool/links.ts";
import { untilOf } from "./pool/timeblock.ts";
import { ledgerSteps, TODO_V1 } from "./todo/replay.ts";
import { slipsInText } from "./train/cars.ts";

// Claimed work that nobody works on (docs/specs/2026-12-24-claims.md). A todo is judged by what changed on it, never by whether its main had a turn: `claimHistory` dates the changes from the session's own branch,
// `judge` says what stands behind each todo now, and `question` words the one message a main gets. Pure: the look in the main's session (claimlook.ts) gathers the facts and sends.

export const HOUR = 3600_000, DAY = 24 * HOUR, WEEK = 7 * DAY;
/** The question as a message of the session, whose `details.asked` is the record of what was asked: each key with the `since` it was asked about; and the entry that carries what the ledger cannot say (`Mark`). */
export const CLAIMS = "straw-boss-claims";
export const STILL_MIN = 5 * 60_000;
const ROWS = 300, ON = 20, ASKS = new Set(["ask_user_question", "ask_user", "boss_wait_ask"]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObject(v) ? v : {}), arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined), num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 8.64e15 ? v : undefined);
const fold = (s: string) => s.trim().toLowerCase();

/** A time in which no clock runs: asleep, a quota pause, a device hold, a wait for a heavy slot, an open dialog. */
export type Span = readonly [from: number, to: number];
const spansOf = (v: unknown): Span[] => arr(v).flatMap((s): Span[] => (Array.isArray(s) && num(s[0]) !== undefined && num(s[1]) !== undefined && s[1] > s[0] ? [[s[0], s[1]]] : []));
/** How long the clock ran in `[from, now)`: its wall time less what the spans cover, each moment once. */
export function ranFor(spans: readonly Span[], from: number, now: number): number {
	let at = from, stood = 0;
	for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
		const start = Math.max(a, at), end = Math.min(b, now);
		if (end > start) { stood += end - start; at = end; }
	}
	return Math.max(0, now - from - stood);
}

const TICKET = /(?<![\w/-])[A-Z]{2,10}-\d+(?![\w-])/g, STANDARD = /^(?:UTF|SHA|ISO|RFC|GPT|HTTP|AES|MD|PEP|CVE)-/;
/** The ticket a todo names: `metadata.ticket`, else the first ticket id in its subject. */
export const ticketOf = (t: { subject: string; metadata?: unknown }) => ticketField(obj(t.metadata).ticket).ticket ?? t.subject.match(TICKET)?.find((id) => !STANDARD.test(id));

/** The short forms of a list: "MP-1/MP-2", and "MP-1／2" or "MP-1、2" for MP-1 and MP-2. */
const SHORT = /(?<![\w-])([A-Z]{2,10}-)(\d+(?:[/／、,]\d+)*)(?![\w-])/g;
/** Every ticket it names there, folded: "MP-1 and MP-2 rollout" is work on both. */
export const ticketsOf = (t: { subject: string; metadata?: unknown }) => { const own = str(obj(t.metadata).ticket) ?? "", ids = [...`${own} ${t.subject}`.matchAll(SHORT)].flatMap(([, team, all]) => (STANDARD.test(team!) ? [] : all!.split(/\D/).map((n) => `${team}${n}`))); return [...new Set([ticketField(own).ticket, ...ids].flatMap((id) => (id ? [fold(id)] : [])))]; };
/** Whether a child's name carries the ticket: `w-mp-12-api` is MP-12's, never MP-1's. */
const carries = (name: string, ticket: string) => /\d$/.test(ticket) && new RegExp(`(?<![a-z0-9])${ticket.split(/[^a-z0-9]+/).join("[^a-z0-9]*")}(?!\\d)`).test(name);

/** One todo as its history knows it. `since`: its last change. `waitAt`: when its wait was set. `rounds`: how many times it got a new `until` since the last change (R6). `freed`: when a wait that counts was taken off it. `fired`: its loop fired, or its monitor ended, after the wait was set. */
export interface Track {
	key: string; id: number; status: string; ticket?: string; tickets: string[]; pool?: string; claim?: number; names: string[]; runs: string[]; blockedBy: number[]; commands: string[];
	wait?: string; until?: number; bound?: { repo: string; ref: string };
	since: number; touched: boolean; waitAt?: number; freed?: number; rounds: number; fired?: number; closed?: number;
}
/** What a session keeps of a todo for the one that takes over from it: the import that restores a list dates nothing. */
export interface Kept { since?: number; waitAt?: number; freed?: number; rounds?: number; asked?: number; about?: number; /** Its pool item and the number of the claim. */ pool?: string; closed?: number; fired?: number }
/** What was asked: when, and the start of the stretch it was about. A stretch that began later is asked about anew, by one comparison for every kind of key. One sb learns of late, a commit while git was silent, began before the question and is covered by it. */
export interface Asked { at: number; about: number }
const covers = (a: Asked | undefined, since: number) => a !== undefined && Math.max(a.at, a.about) >= since;
/** The entry of this feature: a span the clock stood still, since when something has not been known (`World.dark`; 0 when it is known again), when a heavy command ended, or what a predecessor kept. */
export interface Mark { still?: Span; dark?: Record<string, number>; ran?: number; carried?: { from: string; last?: number; ran?: number; still?: Span[]; dark?: Record<string, number>; rows: Record<string, Kept> } }
export interface History { tracks: ReadonlyMap<string, Track>; asked: ReadonlyMap<string, Asked>; /** When the last question went out. */ last?: number; /** When a heavy command last ended, to the hour. */ ran?: number; still: readonly Span[]; dark: ReadonlyMap<string, number>; /** Since when a question to the boss is open in this session. */ dialog?: number; /** The sessions whose record this one took over. */ from: ReadonlySet<string> }

/** Whether its wait is one that counts: a link, a time, a loop or a monitor. Words alone hold nothing. */
const holds = (t: Pick<Track, "wait" | "until">) => t.until !== undefined || isObject(parseLinks(t.wait)) || /(?<!\S)(?:loop|monitor):/.test(t.wait ?? "");
const poolOf = (t: Pick<Track, "pool" | "claim">) => (t.pool ? `${t.pool}#${t.claim ?? ""}` : undefined);
const uidOf = (t: Json) => (typeof t.uid === "string" && /^t_[a-z2-7]{10}$/.test(t.uid) ? t.uid : undefined);
/** What counts as a change: the status, the owner, evidence, a recorded verdict, a child that started or ended. A subject, a note and a wait are none. */
const signature = (t: Json) => {
	const child = obj(obj(t.metadata).herdr), evidence = arr(t.evidence);
	return JSON.stringify([t.status, t.owner ?? "", evidence.length, obj(evidence.at(-1)).at, arr(obj(t.check).recorded).length, child.id, child.older, arr(child.runs).length, obj(child.spend).runs]);
};
function facts(t: Json): Pick<Track, "id" | "status" | "ticket" | "tickets" | "pool" | "claim" | "names" | "runs" | "blockedBy" | "commands" | "wait" | "until" | "bound"> {
	const md = obj(t.metadata), child = obj(md.herdr), bound = obj(md.boundBranch), pool = obj(md.pool), runs = [child, ...arr(child.runs).map(obj)], until = untilOf(md.until), wait = str(md.waitsOn), ticket = ticketOf(t as { subject: string });
	return {
		id: t.id as number, status: t.status as string, tickets: ticketsOf(t as { subject: string }), names: [...new Set([t.owner, ...runs.map((r) => r.name)].flatMap((n) => (str(n) ? [fold(n as string)] : [])))], runs: runs.flatMap((r) => (str(r.id) ? [r.id as string] : [])),
		blockedBy: arr(t.blockedBy).filter((n): n is number => typeof n === "number"), commands: arr(obj(t.check).commands).flatMap((c) => str(c) ?? []), ...(ticket && { ticket }), ...(str(pool.item) && { pool: pool.item as string }), ...(num(pool.claim) !== undefined && { claim: pool.claim as number }), ...(wait && { wait }), ...(until !== undefined && { until }),
		...(str(bound.repo) && str(bound.ref) && { bound: { repo: bound.repo as string, ref: bound.ref as string } }),
	};
}

const timeOf = (entry: unknown) => { const t = obj(entry).timestamp; return typeof t === "string" ? num(Date.parse(t)) : undefined; };
/** How far a clock may step back without a word: what a time server puts right. */
export const STEP = 60_000;
/**
 * The history of a session's branch, oldest entry first. Asked again as the branch grows, it reads only what was appended. Another branch is read anew, and so is one whose clock was turned back: no entry is later than the
 * one after it, nor than the moment the turn was first noticed.
 */
export function claimHistory() {
	let length = 0, leaf: unknown, state = empty(), newest = 0, turned = new Map<number, number>();
	return (entries: readonly unknown[], now: number): History => {
		if (!(length > 0 && entries.length >= length && entries[length - 1] === leaf)) [state, length, newest, turned] = [empty(), 0, 0, new Map()];
		let top = newest, back = false;
		for (const at of [...entries.slice(length).map(timeOf), now]) if (at !== undefined) { back ||= at < top - STEP; top = Math.max(top, at); }
		if (back) { if (newest > now + STEP) turned.set(length, now); [state, length] = [empty(), 0]; }
		const times: number[] = [];
		for (let i = entries.length - 1, limit = now; i >= length; i--) times[i - length] = limit = Math.min(limit, turned.get(i + 1) ?? now, timeOf(entries[i]) ?? now);
		for (const [i, at] of times.entries()) state.take(entries[length + i], at);
		[length, leaf, newest] = [entries.length, entries.at(-1), times.at(-1) ?? newest];
		return state.view();
	};
}
function empty() {
	const step = ledgerSteps(), tracks = new Map<string, Track>(), raw = new Map<string, { row: unknown; sig: string }>(), asked = new Map<string, Asked>(), still: Span[] = [], calls = new Map<string, { at: number; slip?: string }>(), from = new Set<string>(), dark = new Map<string, number>();
	let kept: Record<string, Kept> = {}, last: number | undefined, ran: number | undefined;
	const change = (t: Track, at: number) => { if (at >= t.since) Object.assign(t, { since: at, touched: true, rounds: t.until !== undefined ? 1 : 0 }); };
	/** A todo first seen by an import is as old as the predecessor knew it. Another claim from the pool is a new owner's: its clock is its own. */
	const inherit = (t: Track) => { const k = kept[t.key]; if (k?.closed !== undefined && t.closed === 0) t.closed = k.closed; if (k?.since !== undefined && !t.touched && k.pool === poolOf(t)) Object.assign(t, { since: Math.min(k.since, t.since), ...(k.freed !== undefined && { freed: k.freed }), ...(t.waitAt !== undefined && k.waitAt !== undefined && { waitAt: k.waitAt, ...(k.fired !== undefined && { fired: k.fired }) }), ...(t.until !== undefined && k.rounds && { rounds: k.rounds }) }); };
	function row(t: Json, at: number) {
		const uid = uidOf(t), gone = t.status === "deleted" && isObject(t.moved), key = gone ? `moved:${uid ?? ""}#${String(t.id)}` : uid ?? `#${String(t.id)}`, seen = raw.get(key);
		if (seen?.row === t) return;
		const left = gone && uid !== undefined && tracks.get(uid)?.id === t.id;
		if (left) { tracks.delete(uid); raw.delete(uid); } // moved away: the same todo may come back under a new number
		const sig = signature(t), had = tracks.get(key), f = facts(t), closed = f.status === "completed" || f.status === "deleted";
		raw.set(key, { row: t, sig });
		if (!had) {
			const first: Track = { ...f, key, since: at, touched: false, rounds: f.until !== undefined ? 1 : 0, ...((f.wait || f.until !== undefined) && { waitAt: at }), ...(closed && { closed: left ? at : 0 }) }; // closed before this session saw it: long ago, unless the predecessor says when
			tracks.set(key, first);
			return inherit(first);
		}
		const { since, touched, waitAt, freed, fired, closed: was } = had, rewaited = f.wait !== had.wait || f.until !== had.until, anew = f.until !== undefined && f.until !== had.until;
		const next: Track = { ...f, key, since, touched, rounds: had.rounds, ...(freed !== undefined && { freed }), ...(closed && { closed: was ?? at }), ...(!rewaited && { ...(waitAt !== undefined && { waitAt }), ...(fired !== undefined && { fired }) }) };
		if (sig !== seen!.sig) Object.assign(next, { since: at, touched: true, rounds: !anew && f.until !== undefined ? 1 : 0 });
		if (rewaited && (f.wait || f.until !== undefined)) {
			// A time put right within the hour is the same wait.
			const same = anew && next.rounds > 0 && waitAt !== undefined && at - waitAt < HOUR;
			next.waitAt = same ? waitAt : at;
			if (anew && !same) next.rounds++;
		}
		if (rewaited && holds(had) && !holds(next)) next.freed = at;
		tracks.set(key, next);
	}
	function message(m: Json, at: number) {
		// Every call is answered before the next message of the model or the boss: one that still waits ended with its process.
		if (m.role === "assistant" || m.role === "user") for (const [id, c] of calls) { if (c.slip === undefined && at - c.at >= STILL_MIN) still.push([c.at, at]); calls.delete(id); }
		if (m.role === "assistant") for (const c of arr(m.content).map(obj)) {
			const input = obj(c.arguments);
			if (c.type !== "toolCall" || typeof c.id !== "string") continue;
			if (ASKS.has(String(c.name))) calls.set(c.id, { at });
			else if (c.name === "call_tower" && input.why === "shared" && typeof input.message === "string") calls.set(c.id, { at, slip: input.message });
		}
		if (m.role !== "toolResult" || typeof m.toolCallId !== "string") return;
		const call = calls.get(m.toolCallId);
		if (!call || !calls.delete(m.toolCallId)) return;
		if (call.slip === undefined) return void (at - call.at >= STILL_MIN && still.push([call.at, at]));
		if (m.isError === true) return;
		const sent = new Set(slipsInText(call.slip).flatMap((s) => (s.problems?.length ? [] : s.tickets.map(fold))));
		for (const t of tracks.values()) if (t.closed === undefined && t.tickets.some((x) => sent.has(x))) change(t, at);
	}
	/** `at`: when it was written, by a clock that never went back. A time inside it may be of one that did. */
	function take(entry: unknown, at: number) {
		if (!isObject(entry)) return;
		const past = (v: unknown) => ((n) => (n === undefined ? undefined : Math.min(n, at)))(num(v)), spans = (v: unknown) => spansOf(v).flatMap(([a, b]): Span[] => (a < at ? [[a, Math.min(b, at)]] : []));
		if (entry.type === "message") return message(obj(entry.message), at);
		const d = obj(entry.type === "custom" ? entry.data : entry.details);
		if (entry.type === "custom_message") {
			if (entry.customType === CLAIMS) for (const [k, about] of (last = at, Object.entries(obj(d.asked)))) if (num(about) !== undefined) asked.set(k, { at, about: past(about)! });
			// A child's end or question; a list that never named the run gives nothing.
			if (entry.customType === "subagent_result" || entry.customType === "subagent_ping") for (const t of tracks.values()) if (t.closed === undefined && (t.key === d.item || t.runs.includes(String(d.id)))) change(t, at);
			if (entry.customType === "pi-loop-monitor") for (const w of arr(d.todoWaits).map(obj)) { const t = tracks.get(String(w.uid)); if (t?.waitAt !== undefined && at >= t.waitAt) t.fired ??= at; }
			return;
		}
		if (entry.type !== "custom") return;
		const list = step(entry);
		if (list) {
			for (const t of list.tasks) row(t, at);
			// Only a checkpoint can leave todos out (a clear): what it no longer lists is gone.
			if (entry.customType === TODO_V1) { const held = new Set(list.tasks.map((t) => t.id)), uids = new Set(list.tasks.map(uidOf)); for (const [k, t] of tracks) if (!held.has(t.id) || (k.startsWith("t_") && !uids.has(k))) { tracks.delete(k); raw.delete(k); } }
		} else if (entry.customType === "todo/witness" || entry.customType === "todo/witness-fail") {
			for (const t of tracks.values()) if (t.closed === undefined && (t.commands.includes(String(d.command).trim()) || (t.bound && arr(d.heads).some((h) => obj(h).ref === t.bound!.ref && obj(h).repo === t.bound!.repo)))) change(t, at);
		} else if (entry.customType === "todo/launch") {
			const t = tracks.get(String(d.item));
			if (t && t.closed === undefined) change(t, at);
		} else if (entry.customType === CLAIMS) {
			const mark = d as Mark, carried = isObject(mark.carried) ? mark.carried : undefined;
			still.push(...spans([mark.still]), ...spans(carried?.still));
			for (const [k, since] of Object.entries({ ...obj(mark.dark), ...obj(carried?.dark) })) if (num(since)) dark.set(k, past(since)!); else dark.delete(k);
			ran = Math.max(ran ?? 0, past(mark.ran) ?? 0, past(carried?.ran) ?? 0) || undefined;
			if (!carried) return;
			for (const [k, raw] of Object.entries(obj(carried.rows))) { const v = obj(raw), row: Kept = Object.fromEntries((["since", "waitAt", "freed", "rounds", "asked", "about", "closed", "fired"] as const).flatMap((f) => (num(v[f]) !== undefined ? [[f, f === "rounds" ? v[f] : past(v[f])]] : []))); kept[k] = { ...row, ...(str(v.pool) && { pool: v.pool as string }) }; }
			from.add(carried.from);
			last = Math.max(last ?? 0, past(carried.last) ?? 0) || undefined;
			for (const [k, v] of Object.entries(kept)) if (v.asked !== undefined && v.about !== undefined && !((asked.get(k)?.at ?? -1) >= v.asked)) asked.set(k, { at: v.asked, about: v.about });
			for (const t of tracks.values()) inherit(t);
		}
	}
	const view = (): History => ((dialog) => ({ tracks, asked, still, from, dark, ...(last !== undefined && { last }), ...(ran !== undefined && { ran }), ...(dialog.length && { dialog: Math.min(...dialog) }) }))([...calls.values()].flatMap((c) => (c.slip === undefined ? [c.at] : [])));
	return { take, view };
}
/** Since when each thing `judge` gave back as `dark` has not been known, kept in `seen` from look to look. It answers what the session writes down: what has lasted an hour, so that a restart does not start its time anew, and 0 for what is known again. */
export function darkness(seen: Map<string, number>, h: Pick<History, "dark">, dark: readonly string[], now: number): Record<string, number> | undefined {
	for (const k of seen.keys()) if (!dark.includes(k)) seen.delete(k);
	for (const k of dark) if (!(seen.get(k)! <= now)) seen.set(k, Math.min(h.dark.get(k) ?? now, now)); // none yet, or one of a clock that was turned back since
	const news = [...[...seen].filter(([k, at]) => !h.dark.has(k) && now - at >= HOUR), ...[...h.dark.keys()].filter((k) => !dark.includes(k)).map((k): [string, number] => [k, 0])];
	return news.length ? Object.fromEntries(news) : undefined;
}
/** What the session leaves for the one that takes over its list: each open todo as it stands, when one of the last week closed, and what else was asked about and when. */
export const keptOf = (h: Pick<History, "tracks" | "asked">): Record<string, Kept> => ((newest) => ({
	...Object.fromEntries([...h.asked].map(([k, a]) => [k, { asked: a.at, about: a.about }])),
	...Object.fromEntries([...h.tracks.values()].flatMap((t) => (t.ticket && t.closed && newest - t.closed < WEEK ? [[t.key, { closed: t.closed }]] : []))),
	...Object.fromEntries([...h.tracks.values()].filter((t) => t.closed === undefined).map((t) => [t.key, { since: t.since, ...(t.pool && { pool: poolOf(t)! }), ...(t.waitAt !== undefined && { waitAt: t.waitAt }), ...(t.fired !== undefined && { fired: t.fired }), ...(t.freed !== undefined && { freed: t.freed }), ...(t.rounds && { rounds: t.rounds }), ...(h.asked.has(t.key) && { asked: h.asked.get(t.key)!.at, about: h.asked.get(t.key)!.about }) }])),
}))(Math.max(0, ...[...h.tracks.values()].map((t) => t.closed ?? t.since)));

/** The record as the successor's session takes it, in its `carried` mark. */
export const recordOf = (h: History): Omit<NonNullable<Mark["carried"]>, "from"> => ({ ...(h.last !== undefined && { last: h.last }), ...(h.ran !== undefined && { ran: h.ran }), ...(h.still.length && { still: h.still.slice(-100) as Span[] }), ...(h.dark.size && { dark: Object.fromEntries(h.dark) }), rows: keptOf(h) });

/** What stands behind a link: `idle`, a todo of another main that nobody works on; `unknown`, sb cannot tell. */
export interface LinkFact { state: "open" | "ended" | "idle" | "unknown"; at?: number }
/** A child that runs or waits to be launched, with the todo its launch names. */
export interface Kid { id?: string; name: string; todo?: number; uid?: string; since: number }
/** A heavy command, or a place in a resource line, waiting or running: for the todo it names, else for all of the main's. `since`: when its present stage began; `end`: when it ended. */
export interface Work { todo?: string; since: number; end?: number }
/** What the look found. An absent list means sb could not read it, never that it is empty. */
export interface World {
	now: number; session: string;
	/** The sleeps, and the span that stands still now, if one does. */ spans: readonly Span[];
	/** Its heavy commands and what the resource lines hold for it (`inLine`). */ work?: readonly Work[];
	kids?: readonly Kid[];
	/** The open questions to the boss of this session, with the todo they block when they name one. */ asks?: readonly { id?: number; uid?: string }[];
	/** Its cars on their way, by the todo they stand under and their tickets. */ cars?: readonly { item?: string; tickets: readonly string[]; /** When its present stage began. */ since?: number }[];
	/** Those that landed or came back lately, and when: that end gives a day, as a link's does. */ ended?: readonly { tickets: readonly string[]; at: number }[];
	/** The running monitors and armed loops, as a wait names them (`monitor:<uuid>`, `loop:<uuid>`). */ armed?: ReadonlySet<string>;
	link(t: Track, link: string): LinkFact;
	/** The newest commit of the todo's branch (epoch ms), null without one, undefined when git did not say. Asked only for a todo about to be shown. */ commit(t: Track): number | null | undefined;
	/** The tickets this main holds a local claim on, and since when. */ claims: readonly { ticket: string; at: number }[];
	/** The link waits taken for over a day with no answer and no note (R9), on either side. */ taken?: readonly Taken[];
	/** Since when each thing has not been known, by the keys `judge` gives back: "not known" ends. */ dark?: ReadonlyMap<string, number>;
}
/** What a holder can say in a wait's thread: a note, an answer alone, or nothing, so that it is only closed. */
export type Say = "note" | "answer" | "close";
/** `say`: a holder's, where it is no note. `device`: a raiser's own wait, as `call_tower` withdraws it; without one another session raised it. */
export interface Taken { id: string; key: string; side: "holder" | "raiser"; label: string; at: number; say?: Say; device?: string }
export type ClaimState = "worked" | "waiting" | "unworked" | "lead" | "unknown";
/** A row of the capacity file: a todo in progress, or a pending one with a local claim. `claimed`: it names a ticket or came from the pool, so its main is asked; any other only shows its age. `since`: the start of its clock, to the hour. `on`: the todos it still stands on (`todo:…`), when it waits, or is not known, for nothing but them: another main follows them, so that todos that wait on each other do not look alive. */
export interface ClaimRow { id: number; uid?: string; name?: string; since: number; state: ClaimState; claimed?: true; asked?: number; on?: string[] }
export type ItemKind = "todo" | "pool" | "link" | "ticket" | "holder" | "raiser";
/** One line of the question. `since` is the start of the stretch it is asked about: a later change starts a new one, and so does a wait that counts, set or taken off. */
export interface AskItem { kind: ItemKind; key: string; since: number; text: string; /** The pool item or the ticket, and the link wait, as the call for it takes them. */ ref?: string; wait?: Taken }

const days = (ms: number) => Math.max(1, Math.floor(ms / DAY));
/** What sb cannot tell: where a link leads, or anything it looks at itself (the children, the cars, the questions, the loops, git). Each may silence a todo for so long; after that it counts as nothing. */
const DARK = { link: WEEK, look: DAY };
type Verdict = { state: "worked" | "waiting" | "idle" | "unknown" | "lead"; ended?: number; late?: string; /** Since when, if not since its wait was set. */ from?: number; on?: string[] };
const IDLE: Verdict = { state: "idle" }, WAITING: Verdict = { state: "waiting" }, WORKED: Verdict = { state: "worked" }, FAR: Verdict = { state: "unknown" }, BLIND: Verdict = { state: "unknown" };

/** The rules R1 to R4, R6 and R8 over one session's todos (the spec's table). `dark`: what is not known in this look, for the next one's `World.dark`. */
export function judge(h: History, w: World): { rows: ClaimRow[]; items: AskItem[]; dark: string[] } {
	const open = [...h.tracks.values()].filter((t) => t.closed === undefined && (t.status === "in_progress" || t.status === "pending")), byId = new Map([...h.tracks.values()].filter((t) => !t.key.startsWith("moved:")).map((t) => [t.id, t])), spans = [...w.spans, ...h.still], ran = (from: number) => ranFor(spans, from, w.now);
	const held = new Map(w.claims.map((c) => [fold(c.ticket), c])), me = w.session.slice(0, 8), named = (t: Track, k: Kid) => (k.uid !== undefined ? k.uid === t.key : k.todo === t.id) || (k.id !== undefined && t.runs.includes(k.id)) || t.names.includes(fold(k.name)) || t.tickets.some((x) => carries(fold(k.name), x));
	/** Since when its car stands where it is, of several the one that moved last. After a week there it is asked about once, as a link is, and holds the ticket no more. */
	const riding = (t: Track) => ((all) => (all?.length ? Math.max(...all.map((c) => c.since ?? w.now)) : undefined))(w.cars?.filter((c) => c.item === t.key || c.item === `${me}#${t.id}` || c.tickets.some((x) => t.tickets.includes(fold(x)))));
	const carEnds = (tickets: readonly string[]) => (w.ended ?? []).flatMap((c) => (c.tickets.some((x) => tickets.includes(fold(x))) ? [c.at] : [])), carEnd = (tickets: readonly string[]) => Math.max(0, ...carEnds(tickets).filter((at) => !ahead(at)));
	/** The start of the newest place that is for this todo, or without one for all; a week in one stage is as long as it holds, as with a car. */
	const place = (todo?: string) => Math.max(0, ...(w.work ?? []).flatMap((x) => (x.todo === todo && x.end === undefined ? [x.since] : []))), fresh = (at: number) => at > 0 && w.now - at < WEEK, busy = fresh(place());
	/** Its newest end, which gives a day: one that was for no todo gives none to what has not changed for a week, or a main that runs something each day would never be asked. */
	const over = (since: number, todo?: string) => Math.max(0, ...(w.work ?? []).flatMap((x) => (x.end !== undefined && !ahead(x.end) && (x.todo === undefined ? w.now - since < WEEK : x.todo === todo) ? [x.end] : [])));
	const linkOf = (t: Track) => (t.key.startsWith("t_") ? `todo:${t.key}` : `todo:${me}#${t.id}`);
	const loose = w.kids?.some((k) => !open.some((t) => named(t, k)) && w.now - k.since < DAY), known = new Map<string, Verdict>(), commits = new Map<string, number>();
	const dark = new Set<string>(), hidden = (t: { key: string }, why: keyof typeof DARK): boolean => { const key = `${why} ${t.key}`; dark.add(key); return ran(w.dark?.get(key) ?? w.now) < DARK[why]; };
	/** A time that has not come yet was written by a clock that has been turned back since: when it was, nobody knows. */
	const ahead = (at: number | null | undefined) => typeof at === "number" && at > w.now + HOUR;
	let circles = 0;
	/** What another todo of this list is to one that waits on it. */
	const stand = (v: Verdict): Verdict => (v.state === "worked" || v.state === "waiting" ? WAITING : v.state === "unknown" ? FAR : IDLE);
	const linked = (t: Track, link: string, seen: ReadonlySet<string>): Verdict => {
		const ref = link.startsWith("todo:") ? link.slice(5) : undefined, own = ref && (ref.startsWith("t_") ? h.tracks.get(ref) : ref.startsWith(`${me}#`) ? [...h.tracks.values()].find((x) => x.id === Number(ref.slice(9)) && !x.key.startsWith("moved:")) : undefined);
		if (own) return own.closed !== undefined ? { state: "idle", ended: own.closed } : stand(verdict(own, seen));
		const f = w.link(t, link);
		return f.state === "open" ? WAITING : f.state === "unknown" ? FAR : ahead(f.at) ? (hidden(t, "look") ? FAR : IDLE) : f.state === "ended" && f.at !== undefined ? { state: "idle", ended: f.at } : IDLE;
	};
	const any = (all: Verdict[]): Verdict => all.find((v) => v.state === "waiting") ?? all.find((v) => v.state === "unknown") ?? all.reduce((a, b) => ((b.ended ?? 0) > (a.ended ?? 0) ? b : a), IDLE);
	/** One verdict over what it waits on; `on` when what still holds it is todos alone. */
	const upon = (all: [link: string, Verdict][]): Verdict => {
		const v = any(all.map(([, x]) => x)), holds = all.flatMap(([l, x]) => (x.state === "waiting" || x.state === "unknown" ? [l] : []));
		return { ...v, on: holds.length && holds.length <= ON && holds.every((l) => l.startsWith("todo:")) ? holds : undefined };
	};
	/** R2 and R3: what its wait and its blockers stand on. A blocker that is worked on, or not known, wins over a wait that ended or ran out; a time holds beside anything that does not. */
	const waits = (t: Track, seen: ReadonlySet<string>): Verdict => {
		const parsed = parseLinks(t.wait), links = parsed && parsed !== "invalid" ? parsed.links.map((l): [string, Verdict] => [l, linked(t, l, seen)]) : undefined;
		const blocks = t.blockedBy.flatMap((id) => byId.get(id) ?? []).map((b): [string, Verdict] => [linkOf(b), b.closed !== undefined ? { state: "idle", ended: b.closed } : stand(verdict(b, seen))]);
		const all = upon([...(links ?? []), ...blocks]), set = t.waitAt ?? t.since, over = t.until !== undefined && t.rounds >= 2;
		if (all.state === "waiting") {
			const old = w.now - set >= WEEK && !blocks.some(([, v]) => v.state === "waiting") ? (links ?? []).flatMap(([l, v]) => (v.state === "waiting" && !l.startsWith("todo:") ? [l] : [])) : [];
			return { ...all, ...(old.length && { late: old.join(" ") }) };
		}
		if (t.until !== undefined && t.rounds <= 2 && w.now < Math.min(t.until, set + WEEK)) return WAITING;
		if (links) {
			const lost = links.flatMap(([l, v]) => (v.state === "unknown" ? [l] : []));
			return all.state === "unknown" ? { ...all, ...(lost.length && { late: lost.join(" ") }) } : over && all.ended === undefined ? { state: "lead" } : all;
		}
		const own = t.wait?.split(/\s+/).filter((x) => /^(?:loop|monitor):/.test(x)) ?? [];
		if (own.length && !w.armed && hidden(t, "look")) return BLIND;
		if (own.some((x) => w.armed?.has(x) && (x.startsWith("monitor:") || t.fired === undefined)) && w.now - set < WEEK) return WAITING;
		if (!w.asks && hidden(t, "look")) return BLIND; // it may be a question the boss still has open
		if (w.asks?.some((a) => (a.uid !== undefined ? a.uid === t.key : a.id === t.id))) return WAITING;
		if (w.asks?.some((a) => a.id === undefined && a.uid === undefined) && hidden(t, "look")) return BLIND; // it names no todo: it may be this one's
		if (over && all.state === "idle") return { state: "lead", ended: all.ended };
		return any([all, ...(t.fired !== undefined ? [{ state: "idle" as const, ended: t.fired }] : [])]);
	};
	const asksFor = (t: Track) => (t.ticket !== undefined || t.pool !== undefined) && (t.status === "in_progress" || t.tickets.some((x) => held.has(x))), shown = (t: Track) => t.status === "in_progress" || asksFor(t);
	const verdict = (t: Track, from: ReadonlySet<string> = new Set()): Verdict => {
		const had = known.get(t.key);
		if (had) return had;
		if (from.has(t.key)) return circles++, IDLE; // a circle of waits waits on nothing
		const before = circles;
		const v = ((): Verdict => {
			const car = riding(t), turn = place(t.key);
			if (busy || fresh(turn) || w.kids?.some((k) => named(t, k)) || ran(t.since) < DAY) return WORKED;
			if (car !== undefined && fresh(car)) return WAITING;
			if (car !== undefined || turn) return { state: "waiting", ...(car !== undefined ? { late: "its car", from: car } : { late: "its place in a line", from: turn }) };
			const v = waits(t, new Set([...from, t.key]));
			if (v.state === "waiting") return v;
			const far = v.state === "unknown" && (v === BLIND || hidden(t, "link"));
			if (far && !v.on) return v;
			if ((loose || !w.kids || ((!w.cars || !w.ended) && t.ticket)) && hidden(t, "look")) return BLIND; // a child that names no todo, or a list that did not answer
			const at = shown(t) || from.size ? w.commit(t) : null; // also of one that such a todo waits on
			if ((at === undefined || ahead(at) || carEnds(t.tickets).some(ahead)) && hidden(t, "look")) return BLIND;
			if (at && at > t.since && !ahead(at)) { commits.set(t.key, at); if (ran(at) < DAY) return WORKED; }
			if (v.state === "unknown") return far ? v : { state: "idle", late: v.late }; // nobody knew for a week
			const ended = Math.max(v.ended ?? 0, carEnd(t.tickets), t.freed ?? 0, over(t.since, t.key));
			if (ended && ran(ended) < DAY) return WORKED;
			// A pending one of a ticket that is in work in another todo is what comes after it.
			const own = t.tickets.filter((x) => held.has(x)), mine = t.status !== "pending" ? [] : own.length ? own : t.tickets, twins = open.filter((o) => o !== t && o.tickets.some((x) => mine.includes(x))).map((o) => [o, verdict(o, new Set([...from, t.key]))] as const).filter(([, x]) => x.state !== "idle" && x.state !== "lead");
			return mine.length && mine.every((x) => twins.some(([o]) => o.tickets.includes(x))) ? { state: twins.every(([, x]) => x.state === "unknown") ? "unknown" : "waiting", on: twins.slice(0, ON).map(([o]) => linkOf(o)) } : v;
		})();
		if (!from.size || circles === before) known.set(t.key, v); // inside a circle the answer depends on where one came in
		return v;
	};
	const rows: ClaimRow[] = [], items: AskItem[] = [];
	for (const t of [...open.filter(shown), ...open.filter((x) => !shown(x))]) {
		const claimed = asksFor(t), v = verdict(t);
		if (!shown(t) && (v.state === "idle" || v.state === "lead")) continue; // not started: a row only where something stands behind it, for a main whose todo waits on it
		const since = Math.max(t.since, commits.get(t.key) ?? 0), from = Math.max(since, (holds(t) ? t.waitAt : t.freed) ?? 0), asked = h.asked.get(t.key), name = t.ticket ?? t.pool, state = v.state === "idle" ? "unworked" : v.state, label = `#${t.id}${name ? ` ${name}` : ""}`;
		rows.push({ id: t.id, ...(t.key.startsWith("t_") && { uid: t.key }), ...(name && { name }), since: Math.floor((w.now - ran(since)) / HOUR) * HOUR, state, ...(claimed && { claimed: true as const }), ...(covers(asked, from) && { asked: asked!.at }), ...(v.on && (state === "waiting" || state === "unknown") && { on: v.on }) });
		if (claimed && v.late && state !== "unknown") ((at) => items.push({ kind: "link", key: `wait:${t.key}`, since: at, text: `${label} (${v.late}, ${days(w.now - at)} d)` }))(v.from ?? t.waitAt ?? since);
		else if (claimed && state === "unworked") items.push({ kind: t.pool && !t.tickets.some((x) => held.has(x)) ? "pool" : "todo", key: t.key, since: from, text: `${label} (${days(ran(since))} d)`, ...(t.pool && { ref: t.pool }) }); // nobody could claim an item whose ticket stays held here
	}
	// R8: a local claim whose todos are all closed. A car on its way is what the ticket waits for.
	for (const c of w.claims) {
		const mine = [...h.tracks.values()].filter((t) => t.tickets.includes(fold(c.ticket))), ends = carEnds([fold(c.ticket)]), at = Math.max(ahead(c.at) ? 0 : c.at, carEnd([fold(c.ticket)]), ...mine.map((t) => t.closed ?? 0));
		const key = `ticket:${fold(c.ticket)}`, blind = !w.cars || !w.ended || [c.at, ...ends].some(ahead);
		if (!busy && !mine.some((t) => t.closed === undefined) && !w.cars?.some((x) => w.now - (x.since ?? w.now) < WEEK && x.tickets.some((k) => fold(k) === fold(c.ticket))) && (!blind || !hidden({ key }, "look")) && ran(Math.max(at, over(at))) >= DAY) items.push({ kind: "ticket", key, since: at, text: `${c.ticket}${at ? ` (${days(ran(at))} d)` : ""}`, ref: c.ticket });
	}
	for (const l of w.taken ?? []) {
		const key = `link:${l.key}`, at = ahead(l.at) ? 0 : l.at;
		if ((at || !hidden({ key }, "look")) && ran(at) >= DAY) items.push({ kind: l.side, key, since: at, text: `${l.id} (${l.label}${at ? `, ${days(w.now - at)} d` : ""})`, wait: l });
	}
	return { rows: rows.slice(0, ROWS), items, dark: [...dark] };
}

const HEAD: Record<ItemKind, string> = {
	todo: "Claimed, and nothing changed for a day: ",
	pool: "From the pool, and nothing changed for a day: ",
	link: "Waiting on a link for over a week: ",
	ticket: "Tickets you hold with no open todo here: ",
	holder: "Link waits you took, with no answer or note for a day: ",
	raiser: "Your link waits, taken there with no answer for a day: ",
};
/** What this session can call. `pool`: the pool is on; `team`: it has `team_work`; `lead`: its project has a lead, and that is another main. */
export interface Means { pool?: boolean; team?: boolean; lead?: boolean }
/**
 * A call as it is made, `tool {arguments}`, so that it is taken as it stands and nobody has to confirm it (tests/claim-steps.test.ts makes each of them). Where a call takes one thing, it is written for the first, and the rest
 * are named by what differs.
 */
const call = (tool: string, args: object) => `${tool} ${JSON.stringify(args).replace(/"([A-Za-z]\w*)":/g, "$1: ").replace(/,(?=[A-Za-z]\w*: )/g, ", ")}`;
const others = (ids: readonly string[]) => (ids.length > 1 ? ` (the others: ${ids.slice(1).join(", ")})` : "");
const WAIT = "set its waitsOn to a link or to a name with an `until` (at most 7 days ahead)";
const DO: Record<ItemKind, (of: readonly AskItem[], can: Means) => string> = {
	// The one who gives out work hears of what its main can neither start nor wait for.
	todo: (_of, can) => `Start it, or ${WAIT}. If you can do neither, say so once: ${can.lead ? call("call_peer", { to: "lead", message: "…" }) : call("call_tower", { why: "blocked", message: "…" })}.`,
	pool: (of, can) => (can.pool === false ? DO.todo(of, can) : `Start it, ${WAIT}, or give it back: ${call("pool", { action: "return", item: of[0]!.ref })}${others(of.map((i) => i.ref!))}.`),
	link: () => "Check that it still comes; if not, change the wait.",
	ticket: (of, can) => {
		const ticket = of[0]!.ref!, close = can.team === false ? "close it at its source" : `close it, ${call("team_work", { action: "close", ticket, message: "…" })}, with mergedSha when a work order holds it`;
		return `Acceptance met: ${close}. Not met: add a todo for the rest, ${call("todo", { action: "create", subject: "…", metadata: { ticket } })}.${of.length > 1 ? " Each ticket by its own id." : ""}`;
	},
	holder: (of) => {
		const part = (say: Say, words: string, message: string, state: string) => ((l) => (l.length ? [`${words}: ${call("call_tower", { why: "milestone", message, linkWait: { id: l[0]!.id, state } })}${others(l.map((x) => x.id))}.`] : []))(of.flatMap((i) => (i.wait && (i.wait.say ?? "note") === say ? [i.wait] : [])));
		return [...part("note", "Say how it stands, or answer it with state done or declined", "…", "note"), ...part("answer", "Answer it, done or declined", "…", "done"), ...part("close", "Close it, nothing goes back for it", "", "done")].join(" ");
	},
	raiser: (of) => ((l) => `Ask there${l.length ? `, or withdraw it: ${l.map((x) => call("call_tower", { why: "milestone", message: "…", waitsOn: { device: x.device, cancel: true, wait: x.id } })).join(", ")}` : ""}.`)(of.flatMap((i) => (i.wait?.device ? [i.wait] : []))),
};
/**
 * The one message of a day: all that has not been asked about since its stretch began.
 */
export function question(items: readonly AskItem[], h: Pick<History, "asked" | "last">, now: number, can: Means = {}): { text: string; details: { asked: Record<string, number> } } | undefined {
	if (h.last !== undefined && now - h.last < DAY) return undefined;
	const list = items.filter((i) => !covers(h.asked.get(i.key), i.since));
	if (!list.length) return undefined;
	const parts = (Object.keys(HEAD) as ItemKind[]).flatMap((kind) => ((of) => (of.length ? [`${HEAD[kind]}${of.map((i) => i.text).join(", ")}. ${DO[kind](of, can)}`] : []))(list.filter((i) => i.kind === kind)));
	return { text: [`sb: ${parts[0]}`, ...parts.slice(1), "A change is the answer: work that runs, a commit on the todo's branch, evidence or a new status (todo update), or such a wait. No reply is needed; sb asks again only after one."].join("\n"), details: { asked: Object.fromEntries(list.map((i) => [i.key, i.since])) } };
}

/** What the resource lines (docs/specs/2026-12-23-baton.md) hold for a main: its own places, and those a session that is no main took for a todo, such as its subagent. Another main's say nothing. */
export const inLine = <P extends Work & { session: string }>(places: readonly P[], mine: (session: string) => boolean, main: (session: string) => boolean): Work[] =>
	places.flatMap(({ session, todo, since, end }) => (mine(session) || (todo !== undefined && !main(session)) ? [{ since, ...(todo !== undefined && { todo }), ...(end !== undefined && { end }) }] : []));

/** The claimed todos of a main nobody works on, for its lead: `#12 MP-1 (6 d)`, the first five; `lead` is one whose second named wait ran out (R6). */
export const stillOf = (rows: readonly ClaimRow[] | undefined): ClaimRow[] => (rows ?? []).filter((r) => r.claimed && (r.state === "unworked" || r.state === "lead"));
export const stillText = (rows: readonly ClaimRow[], now: number, waited = ", a second wait ran out"): string => [...rows.slice(0, 5).map((r) => `#${r.id}${r.name ? ` ${r.name}` : ""} (${days(now - r.since)} d${r.state === "lead" ? waited : ""})`), ...(rows.length > 5 ? [`+${rows.length - 5} more`] : [])].join(", ");

const STATES = new Set<string>(["worked", "waiting", "unworked", "lead", "unknown"]);
/** The reader's check of a capacity file's `claims`; undefined when a session of an older sb wrote none: not known, never "worked". */
export function readClaims(raw: unknown): ClaimRow[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	return raw.slice(0, ROWS).flatMap((r: unknown): ClaimRow[] => {
		const x = obj(r), since = num(x.since), asked = num(x.asked), uid = uidOf(x), name = str(x.name)?.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 40), on = arr(x.on), todos = on.length > 0 && on.length <= ON && on.every((l) => typeof l === "string" && /^todo:(?:t_[a-z2-7]{10}|[\w-]{8}#\d{1,9})$/.test(l));
		return Number.isSafeInteger(x.id) && (x.id as number) > 0 && since !== undefined && STATES.has(x.state as string) ? [{ id: x.id as number, ...(uid && { uid }), ...(name && { name }), since, state: x.state as ClaimState, ...(x.claimed === true && { claimed: true as const }), ...(asked !== undefined && { asked }), ...(todos && { on: on as string[] }) }] : [];
	});
}
/** A row's key, as the question and the stale reminder's marks name it. */
export const keyOf = (r: Pick<ClaimRow, "id" | "uid">) => r.uid ?? `#${r.id}`;
/** What a main's board row says: the claimed todos nobody works on and since when the oldest, and `unknown` when sb cannot tell (`older`: a session of an older sb, which judges none). */
export interface ClaimSum { todos?: number; since?: number; unknown?: number; older?: true }
export function sumClaims(rows: readonly ClaimRow[]): ClaimSum | undefined {
	const mine = stillOf(rows), unknown = rows.filter((r) => r.claimed && r.state === "unknown").length;
	return mine.length || unknown ? { ...(mine.length && { todos: mine.length, since: Math.min(...mine.map((r) => r.since)) }), ...(unknown && { unknown }) } : undefined;
}
/** The same as text, for `/boss board` and `board_read`; the page has its own words (gui/board.ts). */
export const claimsText = (c: ClaimSum, now: number): string => [c.todos && `${c.todos === 1 ? "" : `${c.todos} `}claimed, not worked, ${c.todos === 1 ? "" : "up to "}${days(now - c.since!)} d`, c.unknown && c.todos ? `${c.unknown} more claimed, not known` : (c.unknown || c.older) && "claimed work: not known"].filter(Boolean).join(" · ");
/** The todos the stale reminder leaves out: those its main was asked about within the day. One that is only due stays in: its main may be one that cannot be asked now. */
export const askedInstead = (rows: readonly ClaimRow[] | undefined, now: number): ReadonlySet<number> => new Set((rows ?? []).filter((r) => r.claimed && r.asked !== undefined && r.asked <= now && now - r.asked < DAY).map((r) => r.id));

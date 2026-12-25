import { ticketField } from "./boardticket.ts";
import { parseLinks } from "./pool/links.ts";
import { untilOf } from "./pool/timeblock.ts";
import { ridingLinks } from "./todo/handed.ts";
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
	key: string; id: number; status: string; ticket?: string; /** `metadata.ticket` as it stands: the todo is that ticket's work, and no guess from its subject. */ exact?: string; tickets: string[]; pool?: string; claim?: number; names: string[]; runs: string[]; blockedBy: number[]; commands: string[];
	wait?: string; until?: number; bound?: { repo: string; ref: string };
	since: number; touched: boolean; waitAt?: number; freed?: number; rounds: number; fired?: number; closed?: number; /** Where a closed one was handed over to that has not landed as far as the list knows. */ rides?: string[];
}
/** A main's answer that it will do a todo (`pool answer`): the todo is queued behind `after` until `until`. `first`: when this round of answers began, which bounds them; `before`: when the round before it did. */
export interface Keep { until: number; after: string; first: number; before?: number }
/** How long an answer holds when it names no time, and at most. */
export const KEEP = DAY, KEEP_MAX = 3 * DAY;
/** What a session keeps of a todo for the one that takes over from it: the import that restores a list dates nothing. */
export interface Kept { keep?: Keep; since?: number; waitAt?: number; freed?: number; rounds?: number; asked?: number; about?: number; /** Its pool item and the number of the claim. */ pool?: string; closed?: number; fired?: number }
/** What was asked: when, and the start of the stretch it was about. A stretch that began later is asked about anew, by one comparison for every kind of key. One sb learns of late, a commit while git was silent, began before the question and is covered by it. */
export interface Asked { at: number; about: number; /** The message said that sb gives it back without an answer. A successor's own message has to say it again, so this is not carried over. */ back?: true; /** When the turn that took the message last spoke; none while no turn has. */ read?: number }
const covers = (a: Asked | undefined, since: number) => a !== undefined && Math.max(a.at, a.about) >= since;
/** The same without a tie: a clock that was turned back can leave the question and a later change with one time. Nothing goes back on that, and the main is asked once more. */
const after = (a: Asked, since: number) => a.about >= since || a.at > since;
/** The entry of this feature: a span the clock stood still, since when something has not been known (`World.dark`; 0 when it is known again), when a heavy command ended, or what a predecessor kept. */
export interface Mark { /** Written as pi ends. */ off?: true; /** Answers, by the todo's key. */ keep?: Record<string, { until: number; after: string }>; /** Todos sb is about to give back, by uid, and those it could not after all: a crash between the steps is put right by the next look. */ returning?: string[]; stayed?: string[]; still?: Span; dark?: Record<string, number>; ran?: number; carried?: { from: string; last?: number; ran?: number; still?: Span[]; dark?: Record<string, number>; rows: Record<string, Kept> } }
export interface History { tracks: ReadonlyMap<string, Track>; asked: ReadonlyMap<string, Asked>; keeps: ReadonlyMap<string, Keep>; /** The todos sb gave back that the main has not been told of. */ gone: ReadonlySet<string>; /** When the last question went out. */ last?: number; /** When a heavy command last ended, to the hour. */ ran?: number; still: readonly Span[]; dark: ReadonlyMap<string, number>; /** Since when a question to the boss is open in this session. */ dialog?: number; /** The sessions whose record this one took over. */ from: ReadonlySet<string> }

/** Whether its wait is one that counts: a link, a time, a loop or a monitor. Words alone hold nothing. */
const holds = (t: Pick<Track, "wait" | "until">) => t.until !== undefined || isObject(parseLinks(t.wait)) || /(?<!\S)(?:loop|monitor):/.test(t.wait ?? "");
/** When its present stretch began, as far as the session's own branch shows it: with its last change, with a wait that counts, set or taken off, or with the end of its main's answer. */
const stretch = (h: Pick<History, "keeps">, t: Track, now: number) => Math.max(t.since, (holds(t) ? t.waitAt : t.freed) ?? 0, ((k) => (k && now >= k.until ? k.until : 0))(h.keeps.get(t.key)));
/** Whether a question that said so gives `t` back: a turn took it, and since then nobody answered and nothing changed. `from`: when its present stretch began. */
export const announced = (h: Pick<History, "asked" | "keeps">, t: Track, now: number, from = stretch(h, t, now)): Asked | undefined => ((a, k) => (a?.back && a.read !== undefined && a.read <= now && after(a, from) && !(k && now < k.until) ? a : undefined))(h.asked.get(t.key), h.keeps.get(t.key));
const poolOf = (t: Pick<Track, "pool" | "claim">) => (t.pool ? `${t.pool}#${t.claim ?? ""}` : undefined);
const uidOf = (t: Json) => (typeof t.uid === "string" && /^t_[a-z2-7]{10}$/.test(t.uid) ? t.uid : undefined);
/** What counts as a change: the status, the owner, evidence, a recorded verdict, a child that started or ended. A subject, a note and a wait are none. */
const signature = (t: Json) => {
	const child = obj(obj(t.metadata).herdr), evidence = arr(t.evidence);
	return JSON.stringify([t.status, t.owner ?? "", evidence.length, obj(evidence.at(-1)).at, arr(obj(t.check).recorded).length, child.id, child.older, arr(child.runs).length, obj(child.spend).runs]);
};
function facts(t: Json): Pick<Track, "id" | "status" | "ticket" | "exact" | "tickets" | "pool" | "claim" | "names" | "runs" | "blockedBy" | "commands" | "wait" | "until" | "bound" | "rides"> {
	const md = obj(t.metadata), child = obj(md.herdr), bound = obj(md.boundBranch), pool = obj(md.pool), runs = [child, ...arr(child.runs).map(obj)], until = untilOf(md.until), wait = str(md.waitsOn), ticket = ticketOf(t as { subject: string }), rides = ridingLinks(t);
	return {
		id: t.id as number, status: t.status as string, tickets: ticketsOf(t as { subject: string }), names: [...new Set([t.owner, ...runs.map((r) => r.name)].flatMap((n) => (str(n) ? [fold(n as string)] : [])))], runs: runs.flatMap((r) => (str(r.id) ? [r.id as string] : [])),
		blockedBy: arr(t.blockedBy).filter((n): n is number => typeof n === "number"), commands: arr(obj(t.check).commands).flatMap((c) => str(c) ?? []), ...(ticket && { ticket }), ...(str(md.ticket) && { exact: str(md.ticket)! }), ...(str(pool.item) && { pool: pool.item as string }), ...(num(pool.claim) !== undefined && { claim: pool.claim as number }), ...(wait && { wait }), ...(until !== undefined && { until }), ...(rides.length && { rides }),
		...(str(bound.repo) && str(bound.ref) && { bound: { repo: bound.repo as string, ref: bound.ref as string } }),
	};
}

const timeOf = (entry: unknown) => { const t = obj(entry).timestamp; return typeof t === "string" ? num(Date.parse(t)) : undefined; };
/** How far a clock may step back without a word: what a time server puts right. */
export const STEP = 60_000;
/** As a session starts, when its process before this one was last there: its own word as it ended, else, after a crash, its last entry. What this very start has written already is none. */
export const lastThere = (entries: readonly unknown[], now: number) => timeOf(entries.findLast((e) => obj(obj(e).data).off === true || (timeOf(e) ?? now) < now - STEP));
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
	const step = ledgerSteps(), tracks = new Map<string, Track>(), raw = new Map<string, { row: unknown; sig: string }>(), asked = new Map<string, Asked>(), still: Span[] = [], calls = new Map<string, { at: number; slip?: string }>(), from = new Set<string>(), dark = new Map<string, number>(), keeps = new Map<string, Keep>(), /** Asked about since the last answer: by the order of the entries, for their times are one where a clock was turned back. */ reasked = new Set<string>(), gone = new Set<string>();
	let unread: Asked[] = [];
	let kept: Record<string, Kept> = {}, last: number | undefined, ran: number | undefined;
	const change = (t: Track, at: number) => { if (at >= t.since) Object.assign(t, { since: at, touched: true, rounds: t.until !== undefined ? 1 : 0 }); };
	/** The same answer given twice is one: another round begins with another question, a change, or the end of the last answer. */
	const keep = (key: string, v: Json, at: number) => {
		const until = num(v.until), after = str(v.after), had = keeps.get(key), t = tracks.get(key);
		if (until === undefined || !after) return;
		const same = had !== undefined && !(t !== undefined && t.since > had.first) && at < had.until && !reasked.has(key), first = same ? had.first : at, before = same ? had.before : had?.first;
		keeps.set(key, { until: Math.min(until, first + KEEP_MAX), after: after.slice(0, 80), first, ...(before !== undefined && { before }) });
		reasked.delete(key);
	};
	/** A todo first seen by an import is as old as the predecessor knew it. Another claim from the pool is a new owner's: its clock is its own. */
	const inherit = (t: Track) => { const k = kept[t.key]; if (k?.closed !== undefined && t.closed === 0) t.closed = k.closed; if (k?.since !== undefined && !t.touched && k.pool === poolOf(t)) Object.assign(t, { since: Math.min(k.since, t.since), ...(k.freed !== undefined && { freed: k.freed }), ...(t.waitAt !== undefined && k.waitAt !== undefined && { waitAt: k.waitAt, ...(k.fired !== undefined && { fired: k.fired }) }), ...(k.rounds && { rounds: k.rounds }) }); };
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
		// The day to answer runs from the turn that took the message. One that failed, as with the quota gone, took nothing.
		if (m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") for (const a of unread) a.read = at;
		if (m.role === "user" && unread[0]?.read !== undefined) unread = [];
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
			if (unread[0]?.read !== undefined) unread = [];
			if (entry.customType === CLAIMS && isObject(d.asked)) {
				const back = new Set(arr(d.back));
				[last, unread] = [at, []];
				for (const [k, about] of Object.entries(d.asked)) if (num(about) !== undefined) { const a: Asked = { at, about: past(about)!, ...(back.has(k) && { back: true as const }) }; asked.set(k, a); reasked.add(k); unread.push(a); }
			}
			if (entry.customType === CLAIMS) for (const uid of arr(d.returned)) gone.delete(String(uid));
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
			for (const [k, v] of Object.entries(obj(mark.keep))) keep(k, obj(v), at);
			for (const uid of arr(mark.returning)) gone.add(String(uid));
			for (const uid of arr(mark.stayed)) gone.delete(String(uid));
			still.push(...spans([mark.still]), ...spans(carried?.still));
			for (const [k, since] of Object.entries({ ...obj(mark.dark), ...obj(carried?.dark) })) if (num(since)) dark.set(k, past(since)!); else dark.delete(k);
			ran = Math.max(ran ?? 0, past(mark.ran) ?? 0, past(carried?.ran) ?? 0) || undefined;
			if (!carried) return;
			for (const [k, raw] of Object.entries(obj(carried.rows))) { const v = obj(raw), row: Kept = Object.fromEntries((["since", "waitAt", "freed", "rounds", "asked", "about", "closed", "fired"] as const).flatMap((f) => (num(v[f]) !== undefined ? [[f, f === "rounds" ? v[f] : past(v[f])]] : []))); kept[k] = { ...row, ...(str(v.pool) && { pool: v.pool as string }) }; }
			for (const [k, raw] of Object.entries(obj(carried.rows))) { const v = obj(obj(raw).keep), [until, first, before] = [num(v.until), past(v.first), past(v.before)], after = str(v.after); if (until !== undefined && first !== undefined && after && !((keeps.get(k)?.first ?? -1) >= first)) keeps.set(k, { until: Math.min(until, first + KEEP_MAX), after: after.slice(0, 80), first, ...(before !== undefined && { before }) }); }
			from.add(carried.from);
			last = Math.max(last ?? 0, past(carried.last) ?? 0) || undefined;
			for (const [k, v] of Object.entries(kept)) if (v.asked !== undefined && v.about !== undefined && !((asked.get(k)?.at ?? -1) >= v.asked)) { asked.set(k, { at: v.asked, about: v.about }); if (v.asked > (keeps.get(k)?.first ?? -1)) reasked.add(k); }
			for (const t of tracks.values()) inherit(t);
		}
	}
	const view = (): History => ((dialog) => ({ tracks, asked, keeps, gone, still, from, dark, ...(last !== undefined && { last }), ...(ran !== undefined && { ran }), ...(dialog.length && { dialog: Math.min(...dialog) }) }))([...calls.values()].flatMap((c) => (c.slip === undefined ? [c.at] : [])));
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
export const keptOf = (h: Pick<History, "tracks" | "asked" | "keeps">): Record<string, Kept> => ((newest) => ({
	...Object.fromEntries([...h.asked].map(([k, a]) => [k, { asked: a.at, about: a.about }])),
	...Object.fromEntries([...h.tracks.values()].flatMap((t) => (t.ticket && t.closed && newest - t.closed < WEEK ? [[t.key, { closed: t.closed }]] : []))),
	...Object.fromEntries([...h.tracks.values()].filter((t) => t.closed === undefined).map((t) => [t.key, { since: t.since, ...(t.pool && { pool: poolOf(t)! }), ...(t.waitAt !== undefined && { waitAt: t.waitAt }), ...(t.fired !== undefined && { fired: t.fired }), ...(t.freed !== undefined && { freed: t.freed }), ...(t.rounds && { rounds: t.rounds }), ...(h.keeps.has(t.key) && { keep: h.keeps.get(t.key)! }), ...(h.asked.has(t.key) && { asked: h.asked.get(t.key)!.at, about: h.asked.get(t.key)!.about }) }])),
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
	/** The todos and tickets of the slips that wait or ride, as server/carplace.ts says; absent when no server said, and then nothing goes back. */ flying?: readonly { todos: readonly string[]; tickets: readonly string[] }[];
	/** Of a copy of a pool item whose claim is over: who has the work now. */ stray?(t: Track): string | undefined;
	/** Why the todo cannot go back to the pool as it stands (a wait the pool does not know, a train's own), or none. */ stuck?(t: Track): string | undefined;
	/** How the ticket ended at its source, as the local store has it. */ ticketEnd?(ticket: string): "done" | "dropped" | undefined;
	/** Whether that can close the todo; one that it cannot is asked about. */ settles?(t: Track): boolean;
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
export type ClaimState = "worked" | "waiting" | "queued" | "unworked" | "lead" | "unknown";
/** A row of the capacity file: a todo in progress, or a pending one with a local claim. `claimed`: it names a ticket or came from the pool, so its main is asked; any other only shows its age. `since`: the start of its clock, to the hour. `on`: the todos it still stands on (`todo:…`), when it waits, or is not known, for nothing but them: another main follows them, so that todos that wait on each other do not look alive. */
export interface ClaimRow { id: number; uid?: string; name?: string; since: number; state: ClaimState; claimed?: true; asked?: number; on?: string[]; /** What it is queued behind: the main's own words, or what sb sees. */ after?: string; /** Its main answered twice in a row that it will do it, and nothing changed between. */ twice?: true; /** Not known because of a link nobody could read for a day, and its main was asked about it a day ago: the lead hears of it. */ lost?: true }
export type ItemKind = "stray" | "todo" | "pool" | "link" | "ticket" | "holder" | "raiser";
/** One line of the question. `since` is the start of the stretch it is asked about: a later change starts a new one, and so does a wait that counts, set or taken off. */
export interface AskItem { kind: ItemKind; key: string; since: number; text: string; /** The pool item or the ticket, and the link wait, as the call for it takes them. */ ref?: string; wait?: Taken; /** Of a todo: its number here. */ id?: number; /** Why it cannot go back to the pool. */ stays?: string; /** The question said that it goes back, nobody answered and nothing changed for a day: these todos go together, by uid. */ due?: string[] }
/** A todo whose ticket ended at its source (R7). */
export interface Ended { key: string; id: number; ticket: string; how: "done" | "dropped" }

const days = (ms: number) => Math.max(1, Math.floor(ms / DAY));
type Verdict = { after?: string; state: "worked" | "waiting" | "queued" | "idle" | "unknown" | "lead"; ended?: number; late?: string; /** Since when, if not since its wait was set. */ from?: number; on?: string[] };
const IDLE: Verdict = { state: "idle" }, WAITING: Verdict = { state: "waiting" }, WORKED: Verdict = { state: "worked" }, BLIND: Verdict = { state: "unknown" }, /** A link nobody can read. */ UNREAD: Verdict = { state: "unknown" };

/** The rules R1 to R4, R6 and R8 over one session's todos (the spec's table). `dark`: what is not known in this look, for the next one's `World.dark`. */
export function judge(h: History, w: World): { rows: ClaimRow[]; items: AskItem[]; ended: Ended[]; dark: string[]; go(key: string, goes: (x: Track) => boolean): { all: Track[]; no?: string } | undefined } {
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
	/** What sb cannot tell of the things it looks at itself (the children, the cars, the questions, the loops, git) may silence a todo for a day; after that it counts as nothing. */
	const dark = new Set<string>(), hidden = (t: { key: string }): boolean => { const key = `look ${t.key}`; dark.add(key); return ran(w.dark?.get(key) ?? w.now) < DAY; };
	/** A time that has not come yet was written by a clock that has been turned back since: when it was, nobody knows. */
	const ahead = (at: number | null | undefined) => typeof at === "number" && at > w.now + HOUR;
	let circles = 0;
	/** What another todo of this list is to one that waits on it. */
	const stand = (v: Verdict): Verdict => (v.state === "worked" || v.state === "waiting" || v.state === "queued" ? WAITING : v.state === "unknown" ? BLIND : IDLE);
	const linked = (t: Track, link: string, seen: ReadonlySet<string>): Verdict => {
		const ref = link.startsWith("todo:") ? link.slice(5) : undefined, own = ref && (ref.startsWith("t_") ? h.tracks.get(ref) : ref.startsWith(`${me}#`) ? [...h.tracks.values()].find((x) => x.id === Number(ref.slice(9)) && !x.key.startsWith("moved:")) : undefined);
		if (own) return own.closed !== undefined ? { state: "idle", ended: own.closed } : stand(verdict(own, seen));
		const f = w.link(t, link);
		return f.state === "open" ? WAITING : f.state === "unknown" ? UNREAD : ahead(f.at) ? (hidden(t) ? BLIND : IDLE) : f.state === "ended" && f.at !== undefined ? { state: "idle", ended: f.at } : IDLE;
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
			// It stays not known for as long as nobody can read the link; a week after the wait was set its main is asked about it, as about one that is still open then.
			const lost = ran(set) >= WEEK ? links.flatMap(([l, v]) => (v === UNREAD ? [l] : [])) : [];
			return all.state === "unknown" ? { ...all, ...(lost.length && { late: lost.join(" ") }) } : over && all.ended === undefined ? { state: "lead" } : all;
		}
		const own = t.wait?.split(/\s+/).filter((x) => /^(?:loop|monitor):/.test(x)) ?? [];
		if (own.length && !w.armed && hidden(t)) return BLIND;
		if (own.some((x) => w.armed?.has(x) && (x.startsWith("monitor:") || t.fired === undefined)) && w.now - set < WEEK) return WAITING;
		if (!w.asks && hidden(t)) return BLIND; // it may be a question the boss still has open
		if (w.asks?.some((a) => (a.uid !== undefined ? a.uid === t.key : a.id === t.id))) return WAITING;
		if (w.asks?.some((a) => a.id === undefined && a.uid === undefined) && hidden(t)) return BLIND; // it names no todo: it may be this one's
		if (over && all.state === "idle") return { state: "lead", ended: all.ended };
		return any([all, ...(t.fired !== undefined ? [{ state: "idle" as const, ended: t.fired }] : [])]);
	};
	const asksFor = (t: Track) => (t.ticket !== undefined || t.pool !== undefined) && (t.status === "in_progress" || t.tickets.some((x) => held.has(x))), shown = (t: Track) => t.status === "in_progress" || asksFor(t);
	/** The main's answer that it will do it, while that holds. */
	const kept = (t: Track) => ((k) => (k && w.now < k.until ? k : undefined))(h.keeps.get(t.key));
	/** Those not started that are tied to a todo that is asked about. */
	const along = new Set<string>();
	const verdict = (t: Track, from: ReadonlySet<string> = new Set()): Verdict => {
		const had = known.get(t.key);
		if (had) return had;
		if (from.has(t.key)) return circles++, IDLE; // a circle of waits waits on nothing
		const before = circles;
		const judged = ((): Verdict => {
			const car = riding(t), turn = place(t.key);
			if (busy || fresh(turn) || w.kids?.some((k) => named(t, k)) || ran(t.since) < DAY) return WORKED;
			if (car !== undefined && fresh(car)) return WAITING;
			if (car !== undefined || turn) return { state: "waiting", ...(car !== undefined ? { late: "its car", from: car } : { late: "its place in a line", from: turn }) };
			const v = waits(t, new Set([...from, t.key]));
			if (v.state === "waiting") return v;
			if (v.state === "unknown" && !v.on && !v.late) return v;
			if ((loose || !w.kids || ((!w.cars || !w.ended) && t.ticket)) && hidden(t)) return BLIND; // a child that names no todo, or a list that did not answer
			const at = shown(t) || from.size || along.has(t.key) ? w.commit(t) : null; // also of one that such a todo waits on, or that would go back with it
			if ((at === undefined || ahead(at) || carEnds(t.tickets).some(ahead)) && hidden(t)) return BLIND;
			if (at && at > t.since && !ahead(at)) { commits.set(t.key, at); if (ran(at) < DAY) return WORKED; }
			if (v.state === "unknown") return v;
			const ended = Math.max(v.ended ?? 0, carEnd(t.tickets), t.freed ?? 0, over(t.since, t.key));
			if (ended && ran(ended) < DAY) return WORKED;
			// A pending one of a ticket that is in work in another todo is what comes after it.
			const own = t.tickets.filter((x) => held.has(x)), mine = t.status !== "pending" ? [] : own.length ? own : t.tickets, twins = open.filter((o) => o !== t && o.tickets.some((x) => mine.includes(x))).map((o) => [o, verdict(o, new Set([...from, t.key]))] as const).filter(([, x]) => x.state !== "idle" && x.state !== "lead");
			return mine.length && mine.every((x) => twins.some(([o]) => o.tickets.includes(x))) ? { state: twins.every(([, x]) => x.state === "unknown") ? "unknown" : "waiting", on: twins.slice(0, ON).map(([o]) => linkOf(o)) } : v;
		})(), k = kept(t), v: Verdict = k && judged.state !== "worked" && judged.state !== "waiting" ? { state: "queued", after: k.after } : judged;
		if (!from.size || circles === before) known.set(t.key, v); // inside a circle the answer depends on where one came in
		return v;
	};
	const rows: ClaimRow[] = [], items: AskItem[] = [], ended: Ended[] = [], asked = new Map<string, { item: AskItem; from: number; t: Track }>();
	/** What it stands behind, for the board. */
	const behind = (t: Track): string | undefined => (riding(t) !== undefined ? "car" : ((b) => (b.length ? b.map((x) => `#${x.id}`).join(" ") : t.wait))(t.blockedBy.flatMap((id) => byId.get(id) ?? []).filter((b) => b.closed === undefined)))?.slice(0, 60);
	/**
	 * What goes back only together, each with the one it was reached from: what `blockedBy` ties, for the order of the work, and the open todos of one ticket, for nobody else can claim a part of it while this main works on the rest.
	 * A closed todo ties nobody of its own, but the ledger parts no edge, not even a settled one, so it goes along or has to be taken off first.
	 */
	const tied = (t: Track): Map<Track, Track> => {
		const all = new Map([[t, t]]);
		for (const x of all.keys()) for (const y of byId.values()) if (!all.has(y) && y.status !== "deleted" && (x.blockedBy.includes(y.id) || y.blockedBy.includes(x.id) || shared(x, y))) all.set(y, x);
		return all;
	};
	/** The ticket two open todos are both on. */
	const shared = (x: Track, y: Track) => (x.closed === undefined && y.closed === undefined ? x.tickets.find((k) => y.tickets.includes(k)) : undefined);
	/** Why `y`, reached from `x`, holds `t` here. */
	const bond = (t: Track, x: Track, y: Track, others: readonly Track[], from: ReadonlyMap<Track, Track>): string => {
		if (x.closed !== undefined) { const z = from.get(x)!, [a, b] = z.blockedBy.includes(x.id) ? [z, x] : [x, z]; return `the closed #${x.id} ties it to #${y.id}; take that off, ${call("todo", { action: "update", id: a.id, removeBlockedBy: [b.id] })}, and it goes alone`; }
		const ticket = shared(x, y);
		return `it goes back only together with ${others.slice(0, 5).map((o) => `#${o.id}`).join(", ")}: ${ticket ? `#${x.id} and #${y.id} are both on ${ticket.toUpperCase()}` : `blockedBy ties #${y.id} to #${x.id}`}`;
	};
	/** A list without which nothing goes back, neither by sb nor by its main. */
	const blind = (([list]) => list && `sb cannot read ${list} now: try again later`)([...(w.flying ? [] : ["which cars wait or ride"]), ...(w.kids ? [] : ["its children"]), ...(w.asks ? [] : ["the questions to the boss"])]);
	/** What stands behind it by name. */
	const bars = (t: Track): string | undefined => {
		if (w.flying?.some((f) => f.todos.includes(t.key) || f.tickets.some((x) => t.tickets.includes(fold(x))))) return "its car waits or rides";
		if (t.closed !== undefined) return t.rides && `handed over to ${t.rides.join(" ")}, which has not landed`;
		const kid = w.kids?.find((k) => named(t, k));
		return kid ? `its child ${kid.name} runs` : w.asks?.some((a) => (a.uid !== undefined ? a.uid === t.key : a.id === t.id)) ? "a question to the boss is open for it" : place(t.key) ? "its heavy command runs, or has a place in a line" : undefined;
	};
	/** Whether its work may go back to the pool now, where `goes` says of the others whether they go with it, and if not why. The look and the main's own answer both ask here. */
	const go = (t: Track, goes: (x: Track) => boolean): { all: Track[]; no?: string } => {
		const from = tied(t), all = [...from.keys()], others = all.filter((x) => x.closed === undefined && !goes(x)), lost = all.flatMap((x) => x.blockedBy.filter((id) => ((b) => !b || b.status === "deleted")(byId.get(id))).map((id) => [x.id, id] as const))[0], stuck = all.flatMap((x) => { const why = bars(x) ?? (x.closed === undefined ? w.stray?.(x) ?? w.stuck?.(x) : undefined); return why ? [x === t ? why : `#${x.id}, which goes with it: ${why}`] : []; })[0];
		const held = all.flatMap((x) => { const why = x.closed !== undefined && bars(x); return why ? [`#${x.id}, which goes with it: ${why}`] : []; })[0]; // before what ties it: an edge to work that still rides is no leftover to take off
		const no = held ?? (others.length ? bond(t, from.get(others[0]!)!, others[0]!, others, from) : all.some((x) => !x.key.startsWith("t_")) ? "the list gave it no uid" : lost ? `#${lost[0]} is still blockedBy the deleted #${lost[1]}` : stuck);
		return { all, ...(no && { no }) };
	};
	/** Whether nothing else that sb cannot tell might speak for it: enough for the main to give it back, not for sb. */
	const sure = (t: Track) => !blind && !dark.has(`look ${t.key}`) && !w.asks?.some((a) => a.uid === undefined && a.id === undefined);
	const put = (t: Track, from: number, label: string, more: object = {}) => { const item: AskItem = { kind: t.pool ? "pool" : "todo", key: t.key, id: t.id, since: from, text: `${label} (${days(ran(t.since))} d)`, ...more }; items.push(item); asked.set(t.key, { item, from, t }); return item; };
	for (const t of [...open.filter(shown), ...open.filter((x) => !shown(x))]) {
		const lost = asksFor(t) ? w.stray?.(t) : undefined, claimed = asksFor(t) && !lost, v = verdict(t);
		if (!shown(t) && (v.state === "idle" || v.state === "lead")) continue; // not started: a row only where something stands behind it, for a main whose todo waits on it
		const since = Math.max(t.since, commits.get(t.key) ?? 0), answer = h.keeps.get(t.key), from = Math.max(since, stretch(h, t, w.now)), was = h.asked.get(t.key), name = t.ticket ?? t.pool, state = v.state === "idle" ? "unworked" : v.state, label = `#${t.id}${name ? ` ${name}` : ""}`;
		const gone = `lost ${t.key}`, told = h.asked.get(`wait:${t.key}`), unread = claimed && state === "unknown" && v.late !== undefined;
		if (unread) dark.add(gone);
		const lostLink = unread && ran(w.dark?.get(gone) ?? w.now) >= DAY && told !== undefined && ran(told.at) >= DAY;
		rows.push({ id: t.id, ...(t.key.startsWith("t_") && { uid: t.key }), ...(name && { name }), since: Math.floor((w.now - ran(since)) / HOUR) * HOUR, state, ...(claimed && { claimed: true as const }), ...(covers(was, from) && { asked: was!.at }), ...(state === "queued" ? { after: v.after } : state === "waiting" && claimed && behind(t) ? { after: behind(t) } : {}), ...(claimed && answer?.before !== undefined && since <= answer.before && { twice: true as const }), ...(v.on && (state === "waiting" || state === "unknown") && { on: v.on }), ...(lostLink && { lost: true as const }) });
		if (lost && state !== "worked") items.push({ kind: "stray", key: `stray:${t.key}`, since: from, text: `${label}, ${lost}` });
		if (claimed && v.late) ((at) => items.push({ kind: "link", key: `wait:${t.key}`, since: state === "waiting" ? at : Math.max(at, from) /* nobody can read it: a change since begins a stretch, as for any other */, text: `${label} (${v.late}, ${days(w.now - at)} d)` }))(v.from ?? t.waitAt ?? since);
		else if (claimed && state === "unworked") {
			const done = t.tickets.flatMap((x) => { const how = w.ticketEnd?.(x); return how ? [{ x, how }] : []; });
			if (done.length && t.exact !== undefined && !t.pool && t.key.startsWith("t_") && fold(t.exact) === done[0]!.x && t.tickets.length === 1 && w.settles?.(t) !== false && !bars(t) && sure(t)) { ended.push({ key: t.key, id: t.id, ticket: t.exact, how: done[0]!.how }); continue; }
			put(t, from, label, { text: `${label} (${days(ran(since))} d${done.length ? `; ${done.map((d) => `${d.x.toUpperCase()} is ${d.how} at its source`).join(", ")}` : ""})`, ...(t.pool && { ref: t.pool }) });
		}
	}
	// R5. What is tied to such a todo is part of the same work: it is asked about with it, and they go back together or not at all.
	for (const { t } of [...asked.values()]) for (const x of tied(t).keys()) {
		if (x.closed !== undefined || asked.has(x.key) || asksFor(x)) continue;
		along.add(x.key); known.delete(x.key);
		if (verdict(x).state === "idle") put(x, Math.max(stretch(h, x, w.now), commits.get(x.key) ?? 0), `#${x.id}${x.ticket ? ` ${x.ticket}` : ""}`);
	}
	for (const { item, t } of asked.values()) {
		const { all, no } = go(t, (x) => asked.has(x.key));
		if (no) item.stays = no;
		else if (all.every((x) => { if (!sure(x)) return false; if (x.closed !== undefined) return true; const a = announced(h, x, w.now, asked.get(x.key)!.from); return a !== undefined && ran(a.read!) >= DAY; })) item.due = all.map((x) => x.key);
	}
	// R8: a local claim whose todos are all closed. A car on its way is what the ticket waits for.
	for (const c of w.claims) {
		const mine = [...h.tracks.values()].filter((t) => t.tickets.includes(fold(c.ticket))), ends = carEnds([fold(c.ticket)]), at = Math.max(ahead(c.at) ? 0 : c.at, carEnd([fold(c.ticket)]), ...mine.map((t) => t.closed ?? 0));
		if (w.ticketEnd?.(fold(c.ticket))) continue; // it is closed: nothing is left to do for it
		const key = `ticket:${fold(c.ticket)}`, blind = !w.cars || !w.ended || [c.at, ...ends].some(ahead);
		if (!busy && !mine.some((t) => t.closed === undefined) && !w.cars?.some((x) => w.now - (x.since ?? w.now) < WEEK && x.tickets.some((k) => fold(k) === fold(c.ticket))) && (!blind || !hidden({ key })) && ran(Math.max(at, over(at))) >= DAY) items.push({ kind: "ticket", key, since: at, text: `${c.ticket}${at ? ` (${days(ran(at))} d)` : ""}`, ref: c.ticket });
	}
	for (const l of w.taken ?? []) {
		const key = `link:${l.key}`, at = ahead(l.at) ? 0 : l.at;
		if ((at || !hidden({ key })) && ran(at) >= DAY) items.push({ kind: l.side, key, since: at, text: `${l.id} (${l.label}${at ? `, ${days(w.now - at)} d` : ""})`, wait: l });
	}
	return { rows: rows.slice(0, ROWS), items, ended, dark: [...dark], go: (key, goes) => { const t = h.tracks.get(key), r = t && go(t, goes); return r && blind ? { ...r, no: r.no ?? blind } : r; } };
}

const HEAD: Record<ItemKind, string> = {
	stray: "No longer yours: ",
	todo: "Claimed, and nothing changed for a day: ",
	pool: "From the pool, and nothing changed for a day: ",
	link: "Waiting on a link for over a week: ",
	ticket: "Tickets you hold with no open todo here: ",
	holder: "Link waits you took, with no answer or note for a day: ",
	raiser: "Your link waits, taken there with no answer for a day: ",
};
/** What this session can call. `pool`: the pool is on; `team`: it has `team_work`; `lead`: its project has a lead, and that is another main. */
export interface Means { /** sb can give work back: the ledger here moves todos for it, and the server says which cars fly. */ back?: boolean; pool?: boolean; team?: boolean; lead?: boolean }
/**
 * A call as it is made, `tool {arguments}`, so that it is taken as it stands and nobody has to confirm it (tests/claim-steps.test.ts makes each of them). Where a call takes one thing, it is written for the first, and the rest
 * are named by what differs.
 */
const call = (tool: string, args: object) => `${tool} ${JSON.stringify(args).replace(/"([A-Za-z]\w*)":/g, "$1: ").replace(/,(?=[A-Za-z]\w*: |\{)/g, ", ")}`;
const others = (ids: readonly string[]) => (ids.length > 1 ? ` (the others: ${ids.slice(1).join(", ")})` : "");
const WAIT = "set its waitsOn to a link or to a name with an `until` (at most 7 days ahead)";
const DO: Record<ItemKind, (of: readonly AskItem[], can: Means) => string> = {
	stray: () => "Keep and back do nothing for such a copy.",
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
/** The todos of a question where the pool is on: one call answers for all of them. */
function answerPart(of: readonly AskItem[], can: Means): string {
	const goes = of.filter((i) => can.back && !i.stays), stay = of.filter((i) => i.stays);
	return [
		`Claimed, and no sign of work for a day: ${of.map((i) => i.text).join(", ")}. Which of them will you do, and which not? Answer with one call:`,
		call("pool", { action: "answer", keep: of.map((i) => ({ id: i.id, after: "…" })), back: [] }),
		"after: what it is queued behind, in a few words. until: \"2d\" or a date, if you know it, 3 days at most; else sb asks again after one. An id you will not do goes into back instead: sb puts it into the pool at once, for another main (why: the reason). You can answer for some of them.",
		`Starting one is an answer too, and so is a waitsOn that is a link, or a name with an \`until\` at most 7 days ahead. Words in the chat are none.${goes.length ? ` What has no answer and no change a day after this turn, sb gives back to the pool${stay.length ? `: ${goes.map((i) => `#${i.id}`).join(", ")}` : ""}.` : ""}`,
		...(stay.length ? [`Not given back as it stands: ${stay.map((i) => `#${i.id} (${i.stays})`).join(", ")}.`] : []),
	].join("\n");
}
/**
 * The one message of a day: all that has not been asked about since its stretch began.
 */
export function question(items: readonly AskItem[], h: Pick<History, "asked" | "last">, now: number, can: Means = {}): { text: string; details: { asked: Record<string, number>; back?: string[] } } | undefined {
	if (h.last !== undefined && now - h.last < DAY) return undefined;
	// One that was asked about before sb could give it back, or by a predecessor, is asked about once more: nothing goes back that was not announced here.
	const whole = can.pool !== false, todo = (i: AskItem) => i.id !== undefined, goes = (i: AskItem) => Boolean(whole && can.back && todo(i) && !i.stays), list = items.filter((i) => ((a) => !covers(a, i.since) || (goes(i) && !(a!.back && after(a!, i.since))))(h.asked.get(i.key)));
	if (!list.length) return undefined;
	const mine = whole ? list.filter(todo) : [], rest = list.filter((i) => !mine.includes(i)), back = list.filter(goes).map((i) => i.key);
	const parts = (Object.keys(HEAD) as ItemKind[]).flatMap((kind) => ((of) => (of.length ? [`${HEAD[kind]}${of.map((i) => i.text).join(", ")}. ${DO[kind](of, can)}`] : []))(rest.filter((i) => i.kind === kind)));
	const text = [...(mine.length ? [answerPart(mine, can)] : []), ...parts, ...(rest.every((i) => i.kind === "stray") ? [] : mine.length ? ["For these last ones a change is the answer; sb asks again only after one."] : ["A change is the answer: work that runs, a commit on the todo's branch, evidence or a new status (todo update), or such a wait. No reply is needed; sb asks again only after one."])].join("\n");
	return { text: `sb: ${text}`, details: { asked: Object.fromEntries(list.map((i) => [i.key, i.since])), ...(back.length && { back }) } };
}

/** What the resource lines (docs/specs/2026-12-23-baton.md) hold for a main: its own places, and those a session that is no main took for a todo, such as its subagent. Another main's say nothing. */
export const inLine = <P extends Work & { session: string }>(places: readonly P[], mine: (session: string) => boolean, main: (session: string) => boolean): Work[] =>
	places.flatMap(({ session, todo, since, end }) => (mine(session) || (todo !== undefined && !main(session)) ? [{ since, ...(todo !== undefined && { todo }), ...(end !== undefined && { end }) }] : []));

/** The claimed todos of a main nobody works on, for its lead: `#12 MP-1 (6 d)`, the first five; `lead` is one whose second named wait ran out (R6). */
export const stillOf = (rows: readonly ClaimRow[] | undefined): ClaimRow[] => (rows ?? []).filter((r) => r.claimed && (r.state === "unworked" || r.state === "lead"));
/** The same with those its main answered for twice in a row (R6), which are queued, and those behind a link nobody can read: whoever gives out the work hears of them. */
export const leadOf = (rows: readonly ClaimRow[] | undefined): ClaimRow[] => (rows ?? []).filter((r) => r.claimed && (r.state === "unworked" || r.state === "lead" || (r.state === "queued" && r.twice) || (r.state === "unknown" && r.lost)));
export const stillText = (rows: readonly ClaimRow[], now: number, waited = ", a second wait ran out"): string => [...rows.slice(0, 5).map((r) => `#${r.id}${r.name ? ` ${r.name}` : ""} (${days(now - r.since)} d${r.state === "lead" ? waited : r.lost ? ", behind a link nobody can read" : r.twice ? `, kept twice without a change${r.after ? `, after ${r.after}` : ""}` : ""})`), ...(rows.length > 5 ? [`+${rows.length - 5} more`] : [])].join(", ");

const STATES = new Set<string>(["worked", "waiting", "queued", "unworked", "lead", "unknown"]);
/** The reader's check of a capacity file's `claims`; undefined when a session of an older sb wrote none: not known, never "worked". */
export function readClaims(raw: unknown): ClaimRow[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	return raw.slice(0, ROWS).flatMap((r: unknown): ClaimRow[] => {
		const x = obj(r), since = num(x.since), asked = num(x.asked), uid = uidOf(x), clean = (v: unknown, n: number) => str(v)?.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, n), name = clean(x.name, 40), after = clean(x.after, 80), on = arr(x.on), todos = on.length > 0 && on.length <= ON && on.every((l) => typeof l === "string" && /^todo:(?:t_[a-z2-7]{10}|[\w-]{8}#\d{1,9})$/.test(l));
		return Number.isSafeInteger(x.id) && (x.id as number) > 0 && since !== undefined && STATES.has(x.state as string) ? [{ id: x.id as number, ...(uid && { uid }), ...(name && { name }), since, state: x.state as ClaimState, ...(x.claimed === true && { claimed: true as const }), ...(asked !== undefined && { asked }), ...(todos && { on: on as string[] }), ...(after && { after }), ...(x.twice === true && { twice: true as const }), ...(x.lost === true && { lost: true as const }) }] : [];
	});
}
/** A row's key, as the question and the stale reminder's marks name it. */
export const keyOf = (r: Pick<ClaimRow, "id" | "uid">) => r.uid ?? `#${r.id}`;
/** What a main's board row says: the claimed todos nobody works on and since when the oldest, and `unknown` when sb cannot tell (`older`: a session of an older sb, which judges none). */
export interface ClaimSum { todos?: number; since?: number; /** The claimed todos that wait their turn, by their main's answer or by what sb sees; `after` of a single one. */ queued?: number; queuedSince?: number; after?: string; unknown?: number; older?: true }
export function sumClaims(rows: readonly ClaimRow[]): ClaimSum | undefined {
	const mine = stillOf(rows), unknown = rows.filter((r) => r.claimed && r.state === "unknown").length, queue = rows.filter((r) => r.claimed && (r.state === "queued" || r.state === "waiting"));
	return mine.length || unknown || queue.length ? { ...(queue.length && { queued: queue.length, queuedSince: Math.min(...queue.map((r) => r.since)), ...(queue.length === 1 && queue[0]!.after && { after: queue[0]!.after }) }), ...(mine.length && { todos: mine.length, since: Math.min(...mine.map((r) => r.since)) }), ...(unknown && { unknown }) } : undefined;
}
/** The same as text, for `/boss board` and `board_read`; the page has its own words (gui/board.ts). */
export const claimsText = (c: ClaimSum, now: number): string => [c.todos && `${c.todos === 1 ? "" : `${c.todos} with `}no sign of work, ${c.todos === 1 ? "" : "up to "}${days(now - c.since!)} d`, c.queued && `${c.queued === 1 ? "" : `${c.queued} `}queued, ${c.queued === 1 ? "" : "up to "}${days(now - c.queuedSince!)} d${c.after ? ` (after ${c.after === "car" ? "its car" : c.after})` : ""}`, c.unknown && c.todos ? `${c.unknown} more claimed, not known` : (c.unknown || c.older) && "claimed work: not known"].filter(Boolean).join(" · ");
/** The todos the stale reminder leaves out: those its main was asked about within the day. One that is only due stays in: its main may be one that cannot be asked now. */
export const askedInstead = (rows: readonly ClaimRow[] | undefined, now: number): ReadonlySet<number> => new Set((rows ?? []).filter((r) => r.claimed && (r.state === "queued" || (r.asked !== undefined && r.asked <= now && now - r.asked < DAY))).map((r) => r.id));

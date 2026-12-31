import type { After, Est, Pause, Pin } from "./lines.ts";

// What follows from the state of a resource line (lines.ts) and the clock: when each turn comes, where a session stands, and whether a turn waits for somebody. Pure and free of Node, so the page works it out itself (gui/roster.ts) from
// facts that stay the same between two changes of the line, and the server sends nothing just because time passes.

/** How long a joined entry has to start its turn, and a holder to answer at its cap. */
export const ANSWER_MS = 5 * 60_000;
/** Short first: an entry whose high estimate is no longer than `SHORT_MS` goes before longer ones, but before none that has waited `PASS_MS`, and none of a high todo. `OLD_PASS_MS`: what an sb before 0.198.0 waits, which knows no rule for a high one. */
export const SHORT_MS = 3 * 60_000, PASS_MS = 15 * 60_000, OLD_PASS_MS = 30 * 60_000;
export interface ForecastEntry { id: string; est: Est; cap: number; startedAt?: number; passBy?: number; after?: After; with?: string; booked?: number; queuedAt?: number; tier?: string; urgent?: string; boss?: true; pin?: Pin; placed?: true }
/** `kept`, `unmet`, `carried`, `barred`, `held`: why others pass a waiter (lines.ts `Waiter`). */
interface Passed { kept?: true; /** Its main sleeps (lines.ts `scan`). */ parked?: true; /** It left, and holds back nobody. */ parted?: true; unmet?: true; carried?: true; /** The booking it would run into. */ barred?: string; /** The hold on heavy work it waits for. */ held?: string; /** It counts as short. */ short?: true; /** What waits for it stands at the front, or waits since then (lines.ts `firmOf`). */ front?: true; since?: number; /** How long short ones may pass it, where that is not `PASS_MS` (lines.ts `passOf`). */ passMs?: number; /** Its number in the order before the short ones went ahead, where any is short. */ base?: number; /** It stands before a longer one that would go first by age and tier. */ jumped?: true }
export interface ForecastLine<E extends ForecastEntry = ForecastEntry> { width: number; pause?: Partial<Pause>; holders: readonly { entry?: E }[]; waiters: readonly (Passed & { entry: E })[] }

/** The time an entry has booked (`--at`). A value another version wrote in a form of its own is none. */
export const bookedAt = (e: { booked?: unknown }): number | undefined => (typeof e.booked === "number" && Number.isFinite(e.booked) ? e.booked : undefined);
interface Runs { cap: number; startedAt?: number; passBy?: number }
/** Whether a turn may still stand at `t`; over its cap nobody knows until when. */
const past = (x: Runs | undefined, t: number, now: number) => !x || (x.passBy !== undefined ? x.passBy > t : x.startedAt === undefined ? now + x.cap > t : x.startedAt + x.cap > t || x.startedAt + x.cap <= now);
/** The turns that may still hold the whole line at `at` by their caps; none when one is free by then. */
export function heldAt<E extends Runs>(l: { width: number; holders: readonly { entry?: E; lapsed?: true }[] }, at: number, now: number): (E | undefined)[] {
	const held = l.holders.filter((h) => !h.lapsed && past(h.entry, at, now)).map((h) => h.entry);
	return held.length >= l.width ? held : [];
}
/** The first booking whose time is still to come. */
export const aheadOf = <E extends { booked?: number }>(waiters: readonly (Passed & { entry: E })[], now: number): E | undefined => waiters.filter((w) => !w.parted && !w.carried && (bookedAt(w.entry) ?? 0) > now).map((w) => w.entry).sort((a, b) => a.booked! - b.booked!)[0];
/** The booking that `e` would run into if it began now and ran to its cap: from the booking's time on fewer turns than the line has would be free for it. `beside`: waiters ahead of `e` that begin now too. A booking whose process or session is gone or parked
 * stands like its place, until 5 minutes after its time; from its time on one that is there stands first anyway. No booking is held back for another: they do not overlap (lines.ts `place`), so only one that started late reaches into the next. */
export function barrier<E extends ForecastEntry>(l: { width: number; holders: readonly { entry?: E; lapsed?: true }[]; waiters: readonly (Passed & { entry: E })[] }, e: E, now: number, beside: readonly E[] = []): E | undefined {
	if (bookedAt(e) !== undefined) return undefined;
	const booked = l.waiters.flatMap(({ entry: b, kept, parked, parted, carried }) => ((at) => (at === undefined || parted || carried || (at <= now && !((kept || parked) && now < at + ANSWER_MS)) ? [] : [{ b, at, to: Math.max(at, now) + b.cap }]))(bookedAt(b))).sort((x, y) => x.at - y.at);
	return booked.find(({ at }) => now + e.cap > at && l.holders.filter((h) => !h.lapsed && past(h.entry, at, now)).length + beside.filter((x) => past(x, at, now)).length + booked.filter((x) => x.at <= at && at < x.to).length >= l.width)?.b;
}

/** Whether a waiter may take a turn when it is the first. */
export const able = (w: Passed) => !w.kept && !w.unmet && !w.carried && w.barred === undefined && w.held === undefined;
/** The same for a turn that is free now: a sleeping main keeps its rank and takes none. */
export const canTake = (w: Passed) => !w.parked && able(w);
/** How long before a booking its main is awake. */
export const AWAKE_MS = 10 * 60_000;
/** Whether the turn of `w` comes next, or its booking is near: its main then stays awake, or others would pass it at every change of the turn. */
export const comesNext = <W extends Passed & { entry: ForecastEntry }>(l: { width: number; pause?: Partial<Pause>; waiters: readonly W[] }, w: W, now: number) => {
	const at = bookedAt(w.entry), place = l.waiters.filter(able).indexOf(w);
	return !l.pause && ((place >= 0 && place < l.width) || (at !== undefined && !w.parted && !w.carried && at - now <= AWAKE_MS + ANSWER_MS));
};
/** A pin that a person, the tower or a lead set; one without a word is an older version's, or theirs. */
export const byHand = (pin: Pin) => pin.by !== "sb" && pin.by !== "short";
/** The line's order from the one by age, tier and given places (`base`): each short entry goes ahead of the longer ones directly before it. It stops behind another short one, one at the front, a booking that is due, one that somebody placed, and one that
 * has waited its time (`passMs`, else `PASS_MS`); what an entry waits for stands as firmly as the entry. Who cannot take a turn (`can`) is passed and passes nobody. A short one with a place beside another entry keeps that. */
export function shortFirst<W extends Passed & { entry: ForecastEntry }>(base: readonly W[], now: number, can: (w: W) => boolean = able): W[] {
	if (!base.some((w) => w.short)) return [...base];
	const there = new Set(base.map((w) => w.entry.id)), out: { w: W; is: "short" | "long" | "stands" | "aside" }[] = [];
	for (const { jumped: _j, ...rest } of base) {
		// SAFETY: `jumped` is optional in W, so an entry without it is one.
		const w = rest as unknown as W, { entry: e } = w, pin = e.pin, beside = pin !== undefined && there.has((pin.before ?? pin.behind)!);
		const is = !can(w) ? "aside" : w.front || e.urgent || e.boss || e.tier === "urgent" || bookedAt(e) !== undefined ? "stands" : w.short && !beside ? "short" : e.placed || (pin && (byHand(pin) || (beside && pin.by === "short"))) || now - Math.min(w.since ?? now, e.queuedAt ?? now) >= (w.passMs ?? PASS_MS) ? "stands" : "long";
		let at = out.length;
		if (is === "short") for (let i = out.length - 1; i >= 0 && (out[i]!.is === "long" || out[i]!.is === "aside"); i--) if (out[i]!.is === "long") at = i;
		out.splice(at, 0, { w: at < out.length ? { ...w, jumped: true } : w, is });
	}
	return out.map((x) => x.w);
}
/** The waiters as they are listed: a kept place below those who wait. */
export const listed = <W extends { kept?: true }>(waiters: readonly W[]): W[] => [...waiters.filter((w) => !w.kept), ...waiters.filter((w) => w.kept)];

/** When each waiter's turn comes, in ms from now, by the low ends and by the high ends: a forecast, never a promise. Nothing while a pause has no end, nor for what a hold stops and what waits for that: it may end sooner than it says. `ran`: how long a turn's program has run, nothing before it started. */
export function forecast<E extends ForecastEntry>(l: ForecastLine<E>, now: number, ran: (e: E) => number | undefined): Map<string, Est> {
	const out = new Map<string, Est>();
	if (l.pause && l.pause.until === undefined) return out;
	const stuck = new Set(l.waiters.filter((w) => w.held !== undefined).map((w) => w.entry.id));
	for (let n = -1; stuck.size && n < stuck.size;) { // what waits for one of those, or is carried by one, and so on
		n = stuck.size;
		for (const { entry: e } of l.waiters) if ((e.after && "entry" in e.after && stuck.has(e.after.entry)) || (e.with !== undefined && stuck.has(e.with))) stuck.add(e.id);
	}
	const from = Math.max(0, (l.pause?.until ?? now) - now), asc = (a: number, b: number) => a - b;
	const starts = (side: "low" | "high") => {
		const ends = new Map<string, number>(), start = new Map<string, number>();
		const left = l.holders.map(({ entry: e }) => {
			if (!e) return 0;
			const past = ran(e) ?? 0, rest = e.passBy !== undefined ? (side === "low" ? 0 : Math.max(0, e.passBy - now)) : Math.max(0, (side === "low" ? e.est.low : past <= e.est.high ? e.est.high : e.cap) - past); // past its range it may run to its cap
			ends.set(e.id, rest);
			return rest;
		}).sort(asc);
		const free = left.length >= l.width ? left.slice(left.length - l.width) : [...Array<number>(l.width - left.length).fill(0), ...left]; // a narrowed line passes on only once enough turns ended
		let queue = l.waiters.filter((w) => !w.carried && !w.parted && !stuck.has(w.entry.id) && (side === "high" || !w.kept)); // a kept place may come back or not; a carried entry has no turn of its own
		const shorts = queue.some((w) => w.short), base = [...queue].sort((a, b) => (a.base ?? 0) - (b.base ?? 0));
		const ready = ({ entry: { after: a, ...e } }: ForecastLine<E>["waiters"][number]) => (bookedAt(e) !== undefined ? e.booked! - now : !a ? 0 : "at" in a ? a.at - now : ends.get(a.entry) ?? (queue.some((q) => q.entry.id === a.entry) ? Infinity : 0));
		while (queue.length) {
			free.sort(asc);
			const next = Math.max(from, free[0]!), due = queue.filter(({ entry: e }) => (bookedAt(e) ?? Infinity) - now <= next).sort((a, b) => a.entry.booked! - b.entry.booked!)[0]; // a booked one goes first from its time on
			/** Whether it would run into a booking, as `barrier` judges it. */
			const bars = (e: E) => bookedAt(e) === undefined && queue.some(({ entry: b }) => ((at) => at > next && next + e.cap > at && free.slice(1).filter((end) => end > at).length + 1 >= l.width)((bookedAt(b) ?? -Infinity) - now));
			if (shorts) queue = shortFirst(base.filter((w) => !start.has(w.entry.id)), now + next, (w) => ready(w) <= next && !bars(w.entry)); // who goes first is judged at each start: a long one may have waited long enough by then
			const soon = queue.map((w) => (w.entry.id === due?.entry.id ? -Infinity : bars(w.entry) ? Infinity : ready(w))), able = due ? queue.findIndex((w) => w.entry.id === due.entry.id) : soon.findIndex((t) => t <= next), first = able >= 0 ? able : soon.indexOf(Math.min(...soon));
			if (shorts && able < 0 && soon[first]! < Infinity) { free[0] = soon[first]!; continue; } // nobody can go before then
			const at = Math.max(next, Number.isFinite(soon[first]!) ? soon[first]! : 0), [w] = queue.splice(first, 1), end = at + w!.entry.est[side];
			start.set(w!.entry.id, at);
			ends.set(w!.entry.id, end);
			free[0] = end;
		}
		return start;
	};
	const low = starts("low"), high = starts("high");
	for (const { entry: { id }, carried } of l.waiters) if (!carried && high.has(id)) {
		const b = high.get(id)!, a = low.get(id) ?? b;
		out.set(id, { low: Math.min(a, b), high: Math.max(a, b) });
	}
	return out;
}
/** How long a turn has run, by the wall clock. */
export const ranOf = (now: number) => (e: { startedAt?: number }) => (e.startedAt === undefined ? undefined : Math.max(0, now - e.startedAt));
/** A joined turn over its cap whose session did not answer sb's question in 5 minutes, or could not be asked: nobody but a person or the tower ends it. A command is stopped at its cap by itself. */
export const unanswered = ({ entry: e }: { entry?: { kind: "command" | "join"; state: string; cap: number; startedAt?: number; asked?: number } }, now: number): boolean =>
	e?.kind === "join" && e.state === "held" && e.startedAt !== undefined && now - e.startedAt >= e.cap && now - (e.asked ?? e.startedAt + e.cap) >= ANSWER_MS;

/** Where a session stands in a line: it has the turn, its turn is offered to it, or its place among those who can take one; no `place` for an entry that others pass (it waits for a time or another entry, it would run into a booking, a hold stops it, its place is kept, or another run carries it). */
export interface Place { line: string; at: "using" | "offered" | "waiting"; place?: number; entry?: string }
interface PlaceLine { line: string; holders: readonly { entry?: { session: string; state: string } }[]; waiters: readonly (Passed & { entry: { session: string; id?: string } })[] }
/** The places of every session that is in a line, by its id: the turns it has first, then the nearest place. */
export function placesOf(lines: readonly PlaceLine[], withEntry = false): Map<string, Place[]> {
	const by = new Map<string, Place[]>(), rank = (p: Place) => (p.at === "using" ? -2 : p.at === "offered" ? -1 : p.place ?? Infinity);
	for (const l of lines) {
		const seen = new Set<string>(), add = (session: string, p: Omit<Place, "line">) => { if (!seen.has(session)) (seen.add(session), by.set(session, [...(by.get(session) ?? []), { line: l.line, ...p }])); };
		for (const { entry: e } of l.holders) if (e) add(e.session, { at: e.state === "offered" ? "offered" : "using" });
		const waiting = ({ entry }: PlaceLine["waiters"][number], place?: number) => add(entry.session, { at: "waiting", ...(place && { place }), ...(withEntry && entry.id ? { entry: entry.id } : {}) });
		l.waiters.filter(able).forEach((w, i) => waiting(w, i + 1));
		for (const w of l.waiters) if (!w.parted) waiting(w);
	}
	for (const list of by.values()) list.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));
	return by;
}

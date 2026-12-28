import { able, bookedAt, forecast, ranOf, unanswered } from "../src/lineforecast.ts";
import type { Est } from "../src/lines.ts";
import type { EntryView, HolderView, HoldView, LineView, PastView, WaiterView } from "../src/lineview.ts";
import { m } from "./sentences.ts";

// The words of the resource lines on the page (docs/specs/2026-12-23-baton.md, "The roster in the GUI"): the server sends facts (src/lineview.ts), and the times, the forecasts and the reasons are worked out and said here, in the page's language.

const MIN = 60_000;
export function span(ms: number): string {
	const n = Math.round(ms / MIN), h = Math.floor(n / 60);
	return n < 1 ? m.roster_under_min() : n < 60 ? m.roster_min({ n }) : n % 60 ? m.roster_hour_min({ h, n: n % 60 }) : m.roster_hour({ n: h });
}
export function range({ low, high }: { low: number; high: number }): string {
	const [a, b] = [span(low), span(high)], [x, y] = [Math.round(low / MIN), Math.round(high / MIN)];
	return a === b ? a : x > 0 && y < 60 ? m.roster_min_range({ a: x, b: y }) : m.roster_span({ a, b });
}
/** A clock time, with its date when that is not today. */
export const clock = (at: number, now: number) => new Date(at).toLocaleString(undefined, { ...(new Date(at).toDateString() === new Date(now).toDateString() ? {} : { month: "numeric", day: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false });

export type Tone = "bad" | "warn" | "calm";
export interface Fact { text: string; tone?: Tone }
export interface HolderSay { state: "over" | "late" | "busy" | "soon"; facts: Fact[]; notes: Fact[]; /** Nobody answers for a turn over its cap: it is his. */ needs: boolean }

const named = (l: LineView, id: string) => [...l.holders, ...l.waiters].find((x) => x.entry?.id === id)?.entry;
const quote = (e: EntryView) => m.roster_quote({ what: e.what });
const carried = (l: LineView, e: EntryView): Fact[] => {
	const list = l.waiters.filter((w) => w.entry.with === e.id && e.carries?.includes(w.entry.id));
	return list.length ? [{ text: m.roster_carries({ list: list.map((w) => quote(w.entry)).join(m.roster_list_sep()) }) }] : [];
};

/** What a turn says of itself: how long it runs against what it said, and what is wrong with it. */
export function sayHolder(l: LineView, h: HolderView, now: number): HolderSay {
	const e = h.entry;
	if (!e) return { state: "busy", facts: [], notes: [{ text: m.roster_unreadable(), tone: "warn" }], needs: false };
	const ran = ranOf(now)(e), needs = unanswered(h, now), over = ran !== undefined && ran > e.cap, late = ran !== undefined && ran > e.est.high;
	const facts: Fact[] = [
		...(ran === undefined ? [{ text: e.state === "offered" ? m.roster_offered() : m.roster_starting() }] : [{ text: m.roster_ran({ time: span(ran) }) }]),
		{ text: m.roster_expected({ range: range(e.est) }) }, { text: m.roster_cap({ time: span(e.cap) }) },
	];
	const notes: Fact[] = [
		...(over ? [{ text: m.roster_over({ time: span(ran - e.cap) }), tone: "bad" as const }] : late ? [{ text: m.roster_late(), tone: "warn" as const }] : []),
		...(needs ? [{ text: e.asked === undefined ? m.roster_no_reach() : m.roster_no_answer(), tone: "bad" as const }] : []),
		...(e.stop !== undefined ? [{ text: m.roster_stopping(), tone: "warn" as const }] : []),
		...(h.gone ? [{ text: e.kind === "join" ? m.roster_gone_join() : m.roster_gone_command(), tone: "warn" as const }] : []),
		...(e.passBy !== undefined ? [{ text: m.roster_leftover() }] : []),
		...(e.yield ? [{ text: m.roster_yield({ why: e.yield.why }) }] : []),
		...jumped(l, e), ...carried(l, e),
	];
	return { state: over ? "over" : late ? "late" : ran === undefined ? "soon" : "busy", facts, notes, needs };
}

/** Why an entry stands further ahead, or behind, than its age would put it. */
function jumped(l: LineView, e: EntryView): Fact[] {
	const place = (id?: string) => l.waiters.findIndex((w) => w.entry.id === id), beside = e.pin && place(e.pin.before ?? e.pin.behind);
	const other = e.pin && e.pin.by !== "short" && (place(e.id) < beside!) === (e.pin.before !== undefined) && named(l, (e.pin.before ?? e.pin.behind)!);
	return [
		...(e.urgent ? [m.roster_front({ why: e.urgent })] : e.boss ? [m.roster_front_boss()] : e.tier === "urgent" ? [m.roster_front_todo()] : e.tier === "high" ? [m.roster_high()] : []),
		...(other ? [e.pin!.by === "boss" ? m.roster_put_boss({ what: other.what }) : e.pin!.before ? m.roster_put_before({ what: other.what }) : m.roster_put_behind({ what: other.what })] : []),
	].map((text) => ({ text }));
}

/** The same forecast in the roster and the open agent's details. */
export function forecasts(l: LineView, now: number) {
	// A turn over its cap that nobody answers for passes on only once somebody ends it: no time can be told for what waits for it.
	const stuck = l.holders.filter((h) => unanswered(h, now)), width = l.width - stuck.length, when = width > 0 ? forecast({ ...l, width, holders: l.holders.filter((h) => !stuck.includes(h)) }, now, ranOf(now)) : new Map<string, Est>();
	const behind = ({ after: a }: EntryView) => width <= 0 || Boolean(a && "entry" in a && stuck.some((h) => h.entry?.id === a.entry));
	return (w: WaiterView) => {
		const at = when.get(w.entry.id);
		return w.carried || w.held !== undefined ? undefined : l.pause && l.pause.until === undefined ? m.roster_no_forecast() : !at || behind(w.entry) ? m.roster_behind_over() : span(at.high) === m.roster_under_min() ? m.roster_soon() : span(at.low) === m.roster_under_min() ? m.roster_within({ time: span(at.high) }) : m.roster_forecast({ range: range(at) });
	};
}

export interface WaiterSay { /** Its place among those who may take a turn; none for one the others pass. */ place?: number; facts: Fact[]; notes: Fact[] }
/** The waiters of a line in its order: the place, the forecast, and why each stands where it does or is passed over. */
export function sayWaiters(l: LineView, now: number): WaiterSay[] {
	const forecastOf = forecasts(l, now);
	let place = 0;
	return l.waiters.map((w: WaiterView) => {
		const e = w.entry, estimate = forecastOf(w), agreed = e.with !== undefined && named(l, e.with)?.carries?.includes(e.id), carrier = e.with === undefined ? undefined : named(l, e.with);
		const facts: Fact[] = [
			...(estimate === undefined ? [] : [{ text: estimate }]),
			{ text: m.roster_expected({ range: range(e.est) }) }, { text: m.roster_cap({ time: span(e.cap) }) },
		];
		const notes: Fact[] = [
			...jumped(l, e),
			...(w.jumped || (w.short && e.pin?.by === "short") ? [{ text: m.roster_short() }] : w.overran ? [{ text: m.roster_overran({ range: range(w.overran) }) }] : []),
			...(carrier ? [{ text: agreed ? m.roster_joined({ what: carrier.what }) : m.roster_joining({ what: carrier.what }) }] : []),
			...carried(l, e),
			...(w.held !== undefined ? [{ text: m.roster_held(), tone: "calm" as const }] : []),
			...(bookedAt(e) !== undefined ? [{ text: m.roster_booked({ time: clock(bookedAt(e)!, now) }), tone: "calm" as const }] : w.barred !== undefined ? [{ text: ((x) => (x ? m.roster_after({ what: x.what }) : m.roster_after_other()))(named(l, w.barred)), tone: "calm" as const }] : w.unmet && e.after ? [{ text: "at" in e.after ? m.roster_not_before({ time: clock(e.after.at, now) }) : ((x) => (x ? m.roster_after({ what: x.what }) : m.roster_after_other()))(named(l, e.after.entry)), tone: "calm" as const }] : []),
			...(w.kept ? [{ text: e.kind === "join" ? m.roster_kept_join() : m.roster_kept(), tone: "warn" as const }] : []),
			...(e.misses ? [{ text: m.roster_missed() }] : []),
		];
		return { ...(able(w) ? { place: ++place } : {}), facts, notes };
	});
}

export function sayPause({ pause: p }: LineView, now: number): { head: string; ends: string } | undefined {
	return p && { head: `${p.boss ? m.roster_paused_boss() : m.roster_paused()}${p.why ? `${m.roster_colon()}${p.why}` : ""}`, ends: p.until === undefined ? m.roster_paused_open() : m.roster_paused_until({ time: clock(p.until, now) }) };
}
const HELD = { all: m.roster_hold_all, test: m.roster_hold_test, build: m.roster_hold_build, browser: m.roster_hold_browser };
/** A hold on heavy work: whose, why, and when it ends at the latest. */
export const sayHold = (h: HoldView, now: number) => ((x) => (h.boss ? m.roster_hold_boss(x) : m.roster_hold({ name: h.name, ...x })))({ what: HELD[h.scope](), time: clock(h.until, now), why: h.why }) + (h.boss && h.extended && !h.extended.boss ? m.roster_hold_later({ name: h.extended.name }) : "");
export const sayRelated = (l: LineView): string[] => l.related.flatMap(({ a, b, names }) => {
	const [x, y] = [named(l, a), named(l, b)];
	return !x || !y || x.with === y.id || y.with === x.id ? [] : [names ? m.roster_pair_names({ a: x.what, b: y.what, names: names.join(m.roster_list_sep()) }) : m.roster_pair_job({ a: x.what, b: y.what })];
});
const END = { done: m.roster_end_done, failed: m.roster_end_failed, cap: m.roster_end_cap, stopped: m.roster_end_stopped, dead: m.roster_end_dead, dropped: m.roster_end_dropped };
/** An end that a newer sb wrote is only said to have come. */
export const sayPast = (p: PastView) => ({ end: ((END as Partial<Record<string, () => string>>)[p.end] ?? m.roster_end_other)(), took: m.roster_took({ time: span(p.ms), range: range(p.est) }) });

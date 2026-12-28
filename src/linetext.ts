import { clock } from "./capacity.ts";
import { heldBy } from "./heavyhold.ts";
import type { After, Entry, Est, LineLook, Past, Waiter } from "./lines.ts";
import { able, bookedAt, forecast, heldAt, listed } from "./lineforecast.ts";
import type { Left } from "./procs/family.ts";
export { forecast, ranOf } from "./lineforecast.ts";

// The words of the resource lines (lines.ts): the times a person writes (`10-20m`, `30m`, `08:00`), the forecast of a turn, and the text of `turn list`. Pure.

const UNIT: Readonly<Record<string, number>> = { s: 1000, m: 60_000, min: 60_000, h: 3600_000 }, MAX_MS = 7 * 24 * 3600_000;
/** `45s`, `10m`, `1h30m`, `1.5h` in ms. */
export function parseSpan(text: string): number | undefined {
	const parts = [...text.trim().matchAll(/(\d+(?:\.\d+)?)\s*(h|min|m|s)/g)], ms = parts.reduce((n, [, v, u]) => n + Number(v) * UNIT[u!]!, 0);
	return parts.length && parts.map((p) => p[0]).join("") === text.trim() && ms > 0 && ms <= MAX_MS ? Math.round(ms) : undefined;
}
/** `10-20m`, `90s-5m`, `1-2h`, or one figure for both ends; a low end with no unit has the high end's. */
export function parseRange(text: string): Est | undefined {
	const ends = text.trim().split(/\s*[-–]\s*/);
	if (ends.length > 2) return undefined;
	const high = parseSpan(ends.at(-1)!), unit = /(h|min|m|s)$/.exec(ends.at(-1)!)?.[1] ?? "", low = ends.length === 1 ? high : parseSpan(/^[\d.]+$/.test(ends[0]!) ? `${ends[0]}${unit}` : ends[0]!);
	return low !== undefined && high !== undefined && low <= high ? { low, high } : undefined;
}
/** A time of day that passed no more than this long ago is met; longer ago it is tomorrow's. */
const PASSED_MS = 4 * 3600_000;
/** `08:00` (the next one, unless it passed within 4 hours), a date and time (`2026-12-24T08:00`), or another entry's id. */
export function parseAfter(text: string, now: number): After | undefined {
	const t = text.trim(), hm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t);
	if (hm) {
		const day = (n: number) => { const d = new Date(now); d.setDate(d.getDate() + n); d.setHours(Number(hm[1]), Number(hm[2]), 0, 0); return d.getTime(); };
		return { at: [day(-1), day(0), day(1)].find((at) => now - at <= PASSED_MS)! };
	}
	if (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(t)) return ((at) => (Number.isNaN(at) ? undefined : { at }))(Date.parse(t));
	return /^[0-9a-f]{8,32}$/.test(t) ? { entry: t } : undefined;
}

/** The start `--at` books: `08:00`, today's or, once that is past, tomorrow's, or a date and time within a day (`2026-12-24T08:00`; with `Z` or `+08:00` when it is not this machine's); or why it is none. Where the clock is changed, a time that does
 * not come or still comes twice is not guessed. */
export function parseAt(text: string, now: number): { at: number } | string {
	const t = text.trim(), hm = /^(\d{1,2}):(\d\d)$/.exec(t), full = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::00)?(Z|[+-]\d\d:\d\d)?$/.exec(t), what = `--at ${text}`, no = `${what} is not a time such as 08:00 or 2026-12-24T08:00`;
	const [h, mi] = (hm ? hm.slice(1, 3) : full?.slice(4, 6) ?? []).map(Number), today = new Date(now), wall = (d: Date) => [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()].join();
	if (h === undefined || mi === undefined || h > 23 || mi > 59) return no;
	/** The one moment from now on when the machine's clock shows this time on that day; `past` when all of them went by. */
	const on = (year: number, month: number, date: number): number | "past" | string => {
		const day = new Date(year, month, date, 12), says = [day.getFullYear(), day.getMonth(), day.getDate(), h, mi].join(), base = new Date(year, month, date, h, mi).getTime();
		if (full && says !== [year, month, date, h, mi].join()) return no;
		const all = [-120, -60, -30, 0, 30, 60, 120].map((min) => base + min * 60_000).filter((x) => wall(new Date(x)) === says), left = all.filter((x) => x >= now);
		if (left.length === 1) return left[0]!;
		return !left.length && (all.length || base < now) ? "past" : `${what} ${left.length ? "comes twice" : "does not come"} on ${day.getMonth() + 1}/${day.getDate()}, when the clock is changed: name another time, or one with its offset, such as 2026-11-01T01:30-05:00`;
	};
	let at: number | string;
	if (full?.[6]) {
		const utc = new Date(`${t.slice(0, 16)}Z`), said = Date.parse(`${t.slice(0, 16)}${full[6]}`);
		if (Number.isNaN(said) || utc.toISOString().slice(0, 16) !== t.slice(0, 16)) return no;
		at = said < now ? "past" : said;
	} else if (full) at = on(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
	else {
		at = on(today.getFullYear(), today.getMonth(), today.getDate());
		if (at === "past") at = on(today.getFullYear(), today.getMonth(), today.getDate() + 1);
	}
	if (typeof at === "string") return at === "past" ? `${what} is past: leave --at out to start now` : at;
	return at > new Date(now).setDate(today.getDate() + 1) ? `${what} is more than a day away: book it within a day of its time, or wait for it with --after` : { at };
}

/** `45 s`, `22 min`, `1 h 40 min`. */
export function spanText(ms: number): string {
	const s = Math.round(ms / 1000), m = Math.round(s / 60), h = Math.floor(m / 60);
	return s < 100 ? `${s} s` : m < 100 ? `${m} min` : m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
/** `10–20 min`, `1–2 h`, `45 s – 5 min`, or one figure. */
export function rangeText({ low, high }: Est): string {
	const a = spanText(low), b = spanText(high), unit = (t: string) => /^\d+ (s|min|h)$/.exec(t)?.[1];
	return a === b ? a : unit(a) && unit(a) === unit(b) ? `${a.split(" ")[0]}–${b}` : `${a} – ${b}`;
}

const COUNT = ["", "one", "two", "three", "four", "five"];
/** What an estimate misses: said when more than half of the key's last five runs fell outside it. A failed or stopped run may have ended early, so it says nothing of how long the job takes. */
export function missText(past: readonly Past[], key: string, est: Est): string | undefined {
	const last = past.filter((r) => r.key === key && (r.end === "done" || r.end === "cap")).slice(-5), out = last.filter((r) => r.ms < est.low || r.ms > est.high), capped = last.filter((r) => r.end === "cap").length;
	if (out.length * 2 <= last.length) return undefined;
	const took = rangeText({ low: Math.min(...last.map((r) => r.ms)), high: Math.max(...last.map((r) => r.ms)) });
	return `you said ${rangeText(est)}; the last ${last.length === 1 ? "one" : COUNT[last.length]} took ${took}${capped ? ` (${capped} stopped at ${capped === 1 ? "its" : "their"} cap)` : ""}`;
}

export const forecastText = (f: Est | undefined) => (f ? `forecast: in ${rangeText(f)}` : "no forecast");

const untilText = (until: number | undefined, now: number) => (until !== undefined ? ` until ${clock(until, now)}` : "");
export const pauseText = (l: LineLook, now: number) => (l.pause ? `paused${l.pause.boss ? " by the boss" : ""}${untilText(l.pause.until, now)}${l.pause.why ? `: ${l.pause.why}` : ""}` : undefined);
/** `not before 08:00`, `after MP-1 gate`: what an entry waits for besides its turn. */
export function afterText(after: After, l: LineLook, now: number): string {
	if ("at" in after) return `not before ${clock(after.at, now)}`;
	const other = l.waiters.find((w) => w.entry.id === after.entry)?.entry ?? l.holders.find((h) => h.entry?.id === after.entry)?.entry;
	return `after ${other ? `«${other.what}»` : after.entry}`;
}
/** Whose entry it is, as a person or an agent finds it. */
const owned = (e: Entry) => `«${e.what}» of ${e.name ?? e.session} (${e.id})`;
/** The refusal of a booking that would overlap `other`. */
export const clashText = (other: Entry, line: string, now: number) => ((at) => `${owned(other)} has booked ${line} for ${clock(at, now)}, until ${clock((other.startedAt ?? Math.max(at, now)) + other.cap, now)} at the latest: book another time, or join without --at`)(bookedAt(other)!);
/** The refusal of a start whose booking the session's other call of the same key has. */
export const twinText = (e: Entry, line: string) => ((at) => `${owned(e)} has that start of ${clock(at, at)} on ${line} already, and ${e.state === "waiting" ? "still waits" : "has its turn"}: it is not booked a second time, nor for the next day${e.state === "waiting" && e.kind === "command" ? ". If its process hangs, stop its monitor and run this again" : ""}. The next day's takes its date, and another start another --key`)(bookedAt(e) ?? e.unbooked!);
/** The refusal of a time of day that went by so lately that today's is meant as likely as tomorrow's. */
export function passedText(booked: number, now: number): string | undefined {
	const day = new Date(booked), at = clock(booked, booked), ago = now - new Date(booked).setDate(day.getDate() - 1), two = (n: number) => String(n).padStart(2, "0");
	return ago >= 0 && ago <= PASSED_MS ? `${at} went by ${spanText(ago)} ago: leave --at out to start now, or name the date for the next day, --at ${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}T${at}` : undefined;
}
/** What the caller hears whose `--at` is one the entry missed or gave up. */
export const missedText = (e: Entry) => (e.booked === undefined && e.unbooked !== undefined ? `its start booked for ${clock(e.unbooked, e.unbooked)} is over, so it is an ordinary entry now, and no other day is booked (that takes its date)` : undefined);
/** That a booked start may have to wait at its time, by the caps of the turns that run now. */
export function overrunText(l: LineLook, id: string, now: number): string | undefined {
	const at = ((e) => e && bookedAt(e))(l.waiters.find((w) => w.entry.id === id)?.entry), held = at === undefined || at <= now ? [] : heldAt(l, at, now);
	if (!held.length) return undefined;
	const each = held.map((e) => { const end = e && (e.passBy ?? (e.startedAt ?? now) + e.cap); return e ? `«${e.what}» (cap ${spanText(e.cap)}, ${end! <= now ? "passed already" : `so until ${clock(end!, now)} at the latest`})` : "a turn this sb cannot read"; });
	return `${each.join(" and ")} may still hold ${l.line} at ${clock(at!, now)}; nobody stops a running turn for a booking, so the start waits for it then`;
}
/** Why a waiter waits for a booking, and until when: said to its session once. */
export function barredText({ entry: e, barred }: Waiter, l: LineLook, now: number): string | undefined {
	const b = l.waiters.find((w) => w.entry.id === barred)?.entry, at = b && bookedAt(b);
	if (!b || at === undefined) return undefined;
	const fits = Math.floor((at - now) / 60_000);
	return `«${e.what}» (${e.id}) waits until ${owned(b)} is done, which has booked ${l.line} for ${clock(at, now)} and has a cap of ${spanText(b.cap)}, so until about ${clock(Math.max(at, now) + b.cap, now)}: with its own cap of ${spanText(e.cap)} it could run into that. Shorter ones pass meanwhile${fits > 0 && l.width === 1 && !l.pause && !l.holders.some((h) => !h.lapsed) ? `; a cap of ${spanText(fits * 60_000)} would still fit now` : ""}.`;
}
/** What an entry waits for besides its turn: a hold on heavy work, its own time, another entry, a booking it would run into. */
export function heldText({ entry: e, unmet, barred, held }: Waiter, l: LineLook, now: number): string | undefined {
	const hold = held === undefined ? undefined : l.holds?.find((h) => h.id === held);
	if (hold) return heldBy(hold, now);
	const at = bookedAt(e), b = l.waiters.find((w) => w.entry.id === barred)?.entry;
	return at !== undefined ? `booked for ${clock(at, now)}` : b ? `could run into «${b.what}», booked for ${clock(bookedAt(b)!, now)}` : unmet && e.after ? afterText(e.after, l, now) : undefined;
}
/** Who asked for the front, and why. */
export const frontText = (e: Entry) => (e.urgent ? `urgent: ${e.urgent}` : e.boss ? "front: a turn the boss started" : e.tier === "urgent" ? "urgent, by its todo" : undefined);
/** Who was put where, while the other one still waits and it stands so. */
const pinText = (e: Entry, l: LineLook) => { const place = (id?: string) => l.waiters.findIndex((w) => w.entry.id === id), at = place(e.pin?.before ?? e.pin?.behind), other = e.pin?.by === "short" || (place(e.id) < at) !== (e.pin?.before !== undefined) ? undefined : l.waiters[at]?.entry; return other && `${e.pin!.by === "boss" ? "the boss put it" : "put"} ${e.pin!.before === undefined ? "behind" : "before"} «${other.what}»`; };
/** Whether the session of the run an entry counts on said that it does this work too. */
export const agreed = (l: LineLook, e: Entry) => [...l.holders, ...l.waiters].some((x) => x.entry?.id === e.with && x.entry?.carries?.includes(e.id));
/** Why a waiter does not stand where its age and tier put it, or is passed over. */
export function whyText(w: Waiter, l: LineLook, now: number): string[] {
	const { entry: e, kept, carried, overran } = w;
	const carrier = [...l.holders, ...l.waiters].find((x) => x.entry?.id === e.with)?.entry;
	return [frontText(e), pinText(e, l), w.jumped || (w.short && e.pin?.by === "short") ? "short, so before longer ones" : overran ? `counts as long: its last runs took ${rangeText(overran)}` : undefined, e.misses ? "missed its turn once" : undefined, carried ? `carried by ${carrier ? `«${carrier.what}»` : e.with}, ${agreed(l, e) ? "agreed" : "asked"}` : undefined, heldText(w, l, now), e.away && e.left === undefined ? `runs on ${e.away}` : kept ? `its ${e.kind === "join" ? "session is gone" : "turn run ended"}; the place stands ${e.left !== undefined && e.news !== undefined ? "until sb told its session" : "15 minutes"}` : undefined].filter((x) => x !== undefined);
}
const END = { done: "done", failed: "failed", cap: "stopped at its cap", stopped: "stopped", dead: "its turn run died", dropped: "dropped" } as const;
/** `4711 node, 4712 dotnet and 3 more`: what a program left running. */
export function leftText(left: readonly Left[]): string {
	const names = left.slice(0, 5).map((p) => `${p.pid} ${p.program}`), more = left.length - names.length;
	return names.length ? `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : "something it started";
}
/** `«MP-1 gate», 12 min of 10–20 min, cap 30 min`: a turn. */
export function holderText(h: LineLook["holders"][number], ran: (e: Entry) => number | undefined): string {
	const e = h.entry, took = e && ran(e);
	if (!e) return "a turn this sb cannot read";
	return `«${e.what}», ${took === undefined ? `${e.state === "offered" ? "offered" : "not started yet"}, ${rangeText(e.est)}` : `${spanText(took)} of ${rangeText(e.est)}${took > e.cap ? ", past its cap" : took > e.est.high ? ", past its range" : ""}`}, cap ${spanText(e.cap)}${e.ran !== undefined ? `; it ended${e.end ? ` (${END[e.end] ?? e.end})` : ""} and left running: ${leftText(Array.isArray(e.behind) ? e.behind : [])}` : h.gone ? (e.kind === "join" ? "; its session is gone, and the turn stands 15 minutes for it" : "; its turn run is gone and the program still runs") : ""}${e.yield ? `; asked to make way: ${e.yield.why}` : ""}${e.stop !== undefined ? "; the boss stopped it" : ""}`;
}
/** The lines `turn list` prints for one line. */
export function lineText(l: LineLook, past: readonly Past[], now: number, ran: (e: Entry) => number | undefined): string {
	const times = forecast(l, now, ran), whose = (e: Entry) => [e.name ?? e.session.slice(0, 8), ...(e.title ? [`todo «${e.title}»`] : e.todo ? [`todo ${e.todo}`] : []), e.id].join(", ");
	/** A longer one listed behind a short one whose turn comes first all the same. */
	const sooner = (w: Waiter) => ((at) => (w.jumped && at ? l.waiters.slice(l.waiters.indexOf(w) + 1).find((x) => !x.short && able(x) && (times.get(x.entry.id)?.low ?? Infinity) < at.low) : undefined))(times.get(w.entry.id));
	let place = 0;
	const last = past.slice(-3).reverse();
	return [
		`${l.line}${l.width > 1 ? ` (${l.width} at once)` : ""}: ${[...(l.holders.length ? [] : ["free"]), ...(l.pause ? [pauseText(l, now)] : []), ...(l.waiters.length ? [`${l.waiters.length} in line`] : [])].join(", ") || "in use"}`,
		...l.holders.map((h) => `  now: ${holderText(h, ran)}${h.entry ? ` (${whose(h.entry)})` : ""}`),
		...listed(l.waiters).map((w) => ((e) => `  ${w.kept ? "kept" : w.unmet || w.carried || w.barred !== undefined || w.held !== undefined ? "–" : `${++place}.`} «${e.what}» · ${rangeText(e.est)}, cap ${spanText(e.cap)} · ${[...whyText(w, l, now), ...(w.carried || w.held !== undefined ? [] : [forecastText(times.get(e.id))])].join(" · ")}${((x) => (x ? `; «${x.entry.what}» is forecast to go first` : ""))(sooner(w))} (${whose(e)})`)(w.entry)),
		...last.map((r) => `  last: «${r.what}» ${END[r.end] ?? r.end}, ${spanText(r.ms)}; said ${rangeText(r.est)}${Array.isArray(r.behind) && r.behind.length ? `; left running then: ${leftText(r.behind)}` : ""}`),
	].join("\n") + "\n";
}

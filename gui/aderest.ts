import type { Net, Unit } from "../src/contracts/snapshot.ts";
import type { Todo } from "../src/items.ts";
import { type Held, named, type Rest, restNow, standing, stopAt, STOP_MS } from "../src/rest.ts";
import { RETRY_TEXT } from "./adelimits.ts";
import type { SessionPost } from "./answer.ts";
import { h, type Kid, hc } from "./dom.ts";
import { locate } from "./scene.ts";
import { forecasts } from "./rosterwords.ts";
import { noun } from "./nouns.ts";
import { m } from "./sentences.ts";
import { linkTo } from "./tokens.ts";

// Why an agent rests, in ADE's words (docs/specs/2026-12-24-ade.md §4): the server works the reason out (src/rest.ts), and here it is said, in short for its line in the list and in full for the sheet, which also offers to ask a stopped one to go on.

type At = Pick<Unit, "key" | "name" | "mark"> & Partial<Pick<Unit, "rest" | "monitors" | "ended" | "background" | "subs">>;
const DAY = 86_400_000;
/** A time of day, with its day when that is not today's. */
export function whenOf(at: number, now: number): string {
	const date = new Date(at), time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), day = (t: number) => new Date(t).setHours(0, 0, 0, 0), days = Math.round((day(at) - day(now)) / DAY);
	return days === 0 ? time : days === 1 ? m.ade_time_tomorrow({ time }) : days === -1 ? m.ade_time_yesterday({ time }) : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}
export const shortSpan = (ms: number) => ((n) => (n < 1 ? m.ade_just_now() : n < 60 ? m.ade_short_minutes({ n }) : n < 1440 ? m.ade_short_hours({ n: Math.floor(n / 60) }) : m.ade_short_days({ n: Math.floor(n / 1440) })))(Math.max(0, Math.floor(ms / 60_000)));
export const spanOf = (ms: number): string => ((n) => (n < 60 ? m.ade_minutes({ n }) : m.ade_span({ h: Math.floor(n / 60), n: n % 60 })))(Math.max(0, Math.floor(ms / 60_000)));
/** What its monitor watches. */
export const watchedBy = (u: Pick<At, "monitors">): string | undefined => u.monitors?.find((x) => x.status === "running")?.what;

/** What is said of a unit at rest: a short word, all of it for the row's title, and `badge`, the time or the place that no icon can say, which is all its row in the list shows. Nothing for one that has just stopped, has nothing open, or whose reason is not known; the sheet tells these apart. */
export function restWords(r: Rest | undefined, watching: string | undefined, now: number, subs?: readonly { key: string }[]): { say: string; full: string; badge?: string } | undefined {
	const why = restNow(r, now), same = (say: string) => ({ say, full: say });
	if (!r) return undefined;
	switch (why) {
		case "you": return same(m.ade_word_need());
		case "stopped": return { say: m.ade_why_stopped(), full: m.ade_why_stopped_full({ n: r.n ?? 0 }) };
		case "watch": return ((what) => ({ say: m.ade_why_watch(), full: what ? m.ade_why_watch_full({ what }) : m.ade_why_watch() }))(watching ?? r.who);
		case "wake": return ((time) => ({ badge: time, say: m.ade_why_wake({ time }), full: (r.quota ? m.ade_why_quota : m.ade_why_wake_full)({ time }) }))(whenOf(r.at!, now));
		case "line": return r.n === undefined ? { say: m.ade_why_queue(), full: m.ade_why_queue_full({ line: r.who ?? "" }) } : { badge: m.ade_badge_place({ n: r.n }), say: m.ade_why_line({ n: r.n }), full: m.ade_why_line_full({ n: r.n, line: r.who ?? "" }) };
		case "wait": return r.who && subs?.some((c) => c.key === r.key) ? { say: m.ade_why_kid(), full: m.ade_why_kid_full({ who: r.who }) } : r.who || r.at === undefined ? same(r.who ? m.ade_why_wait({ who: r.who }) : m.ade_why_wait_some()) : ((time) => ({ badge: time, ...same(m.ade_why_until({ time })) }))(whenOf(r.at, now));
		default: return undefined;
	}
}
/** When the words of a rest change by time alone: it has just stopped, or a time it names is another day's by then. */
export const restTurns = (r: Rest | undefined, now: number): number => (r?.why === "stopped" && stopAt(r) > now ? stopAt(r) : r?.at !== undefined && r.at > now ? new Date(now).setHours(24, 0, 0, 0) : Infinity);
/** Whether a unit stopped with work it could go on with. */
export const stoppedNow = (u: { rest?: Rest; ended?: boolean }, now: number): boolean => !u.ended && restNow(u.rest, now) === "stopped";

/** One stop: the session and the end of its last turn. The next stop is another. */
export const stopId = (u: Pick<At, "key" | "rest">) => `${u.key}/${u.rest?.end}`;
/** The todos one can go on with, and those that wait. */
export function sortTodos(todos: readonly Todo[], rest: Rest | undefined, at: number): { can: Todo[]; cannot: Held<Todo>[] } {
	const { free, held } = standing(todos, at), off = new Set(rest?.off);
	return { can: free.filter((t) => !off.has(t.id)), cannot: [...held, ...free.filter((t) => off.has(t.id)).map((task) => ({ task }))] };
}

/** So many todos are listed; the rest are counted. */
const TODOS = 12;
/** The rests whose button he pressed, by session and end of its turn. It outlives the sheet: once for each rest, until a turn begins or STOP_MS pass without one. */
interface Sent { at: number; unsure?: true }
const asked = new Map<string, Sent>();
/** What the sheet and the card at the end of the log (adetail.ts) say of one that stopped, and of his press. `kid`: it is under the agent they tell of. `timed`: `say` counts the minutes. */
export function stopOf(u: At, kid: boolean, at: number) {
	const id = stopId(u), sent = asked.get(id), time = whenOf(u.rest!.end!, at), n = String(u.rest!.n ?? 0);
	return { id, waits: Boolean(sent && at < sent.at + STOP_MS), timed: !sent && !kid, label: kid ? m.ade_why_go_kid({ name: u.name }) : m.ade_why_go(), say: (span: string) => (sent ? (sent.unsure ? m.unsure() : m.ade_why_sent({ time: whenOf(sent.at, at) })) : kid ? m.ade_why_kid_more({ name: u.name, time, n }) : m.ade_why_stopped_more({ time, span, n })) };
}
/** Asks one that stopped to go on, once for each stop wherever he presses. `notes`: what a refusal said, by stop; `draw` runs when it is sent and when the answer is there, and the page draws the button that stands elsewhere (`sb-seen`, main.ts). */
export async function goOn(post: SessionPost, id: string, notes: Map<string, string>, draw: () => void, now: () => number = Date.now) {
	const sent: Sent = { at: now() }, was = asked.get(id), all = () => (draw(), document.dispatchEvent(new Event("sb-seen")));
	if (was && sent.at < was.at + STOP_MS) return draw();
	asked.set(id, sent), notes.delete(id), all();
	const r = await post("input", { text: RETRY_TEXT, as: "send", clean: true, confirmed: false }).catch(() => undefined);
	if (!r || r.status === 504) sent.unsure = true;
	else if (!r.ok) {
		asked.delete(id);
		const why = ({ draft: m.cmd_draft, covered: m.cmd_covered, unread: m.cmd_unread, working: m.ade_retry_working } as Record<string, () => string>)[String(r.body.error)];
		notes.set(id, why?.() ?? String(r.body.reason ?? m.refused({ status: r.status })));
	}
	all();
}

export interface RestDeps { post(key: string): SessionPost; now?(): number }
export interface RestState { net?: Net; u?: At & { subs?: Unit[]; role?: string }; todos?: readonly Todo[] | null; /** A message may be sent to its base now. */ live: boolean; /** It is a session of another computer. */ away?: boolean }

/** The part of ADE's sheet that says why the agent rests. */
export function mountRest({ post, now = Date.now }: RestDeps) {
	const el = h("section", { class: "d-rest", hidden: "" }), notes = new Map<string, string>();
	let state: RestState | undefined, drawn = "", clock: ReturnType<typeof setTimeout> | undefined;
	el.hidden = true;
	const link = (who: string, key: string | undefined): Node | string => ((hit) => (hit ? linkTo({ view: "session", ws: hit.base.id, key: key! }, who) : who))(key ? locate(state?.net, key) : undefined);
	// Leave ticking pieces out of the signature. A tick changes their text, not the surrounding selection or focus.
	const times: string[] = [];
	const tick = (text: string) => h("span", { "data-minute": String(times.push(text) - 1) }, "\u0000");
	const elapsed = (say: (span: string) => string, ms: number) => {
		const [before, after] = say("\u0000").split("\u0000");
		return h("span", null, before, tick(spanOf(ms)), after);
	};
	const row = (name: string, value: Kid, more?: Kid) => h("div", null, h("dt", null, name), h("dd", null, value, more && h("small", null, more)));
	const list = (title: string, items: Element[]): Element[] => (items.length ? [h("h4", null, title), h("ul", null, ...items.slice(0, TODOS), items.length > TODOS && h("li", null, m.ade_why_more({ n: items.length - TODOS })))] : []);

	/** One that stopped: since when, and the button that asks this very one to go on. `kid`: it is under the agent of the sheet. */
	function stop(u: At, kid: boolean, at: number): Element[] {
		const { id, waits, timed, label, say } = stopOf(u, kid, at), note = waits ? "" : notes.get(id), go = h("button", { type: "button", class: "ade-act", "data-rest": id }, label);
		go.disabled = waits || !state!.live;
		go.onclick = () => void (go.disabled || goOn(post(u.key), id, notes, draw, now));
		const more = timed ? elapsed(say, at - u.rest!.end!) : say("");
		return [h("p", null, more), hc("div", "d-go", go, timed && h("small", null, m.ade_why_hint({ text: RETRY_TEXT }))), ...(note ? [h("p", { role: "status" }, note)] : [])];
	}
	/** The title and the lines of its own reason. */
	function own(u: At, at: number): [string, Element[]] {
		const r = u.rest, why = restNow(r, at), say = (title: string, more: string): [string, Element[]] => [title, [h("p", null, more)]], words = restWords(r, watchedBy(u), at, u.subs), again = r?.at !== undefined && row(m.ade_why_dt_again(), whenOf(r.at, at));
		const facts = (...rows: (Element | false)[]): [string, Element[]] => [words!.say, rows.some(Boolean) ? [hc("dl", "d-facts", ...rows)] : []];
		switch (why) {
			case "you": return say(m.ade_word_need(), r!.answer === "card" ? m.ade_answer_card() : r!.answer === "terminal" ? m.ade_answer_terminal() : m.ade_answer_conversation());
			case "stopped": return [m.ade_why_stopped(), stop(u, false, at)];
			case "just": return say(m.ade_why_just(), m.ade_why_just_more({ time: whenOf(r!.end!, at), n: String(Math.ceil((stopAt(r!) - r!.end!) / 60_000)) }));
			case "none": return say(m.ade_why_none(), m.ade_why_none_more());
			case "using": return say(m.ade_why_using(), m.ade_why_using_more({ line: r!.who ?? "" }));
			case "lapsed": return say(m.ade_why_unknown(), m.ade_why_lapsed({ tower: noun("role_tower") }));
			case "inherited": return say(m.ade_why_unknown(), m.ade_why_inherited());
			case "memory": return say(m.ade_why_unknown(), m.ade_why_memory({ tower: noun("role_tower") }));
			case "unknown": return say(m.ade_why_unknown(), state!.away ? m.ade_why_away() : m.ade_why_unknown_more());
			case "watch": {
				const mon = u.monitors?.filter((x) => x.status === "running") ?? [], since = (t: number) => elapsed((span) => m.ade_why_since({ time: whenOf(t, at), span }), at - t);
				const seen = mon.length ? mon.map((x) => row(m.ade_why_dt_watch(), x.what, since(x.at))) : r!.who ? [row(m.ade_why_dt_watch(), link(r!.who, r!.key), r!.since === undefined ? undefined : since(r!.since))] : [];
				return seen.length || again ? facts(...seen, again) : say(words!.say, m.ade_why_event());
			}
			case "wake": return r!.quota ? say(words!.say, words!.full) : facts(again);
			case "line": {
				const line = r!.entry ? state?.net?.lines?.lines.find((l) => l.line === r!.who) : undefined;
				const job = line?.waiters.find((w) => w.entry.id === r!.entry), estimate = line && job && forecasts(line, at)(job);
				return facts(row(m.ade_why_dt_line(), r!.who ?? "", r!.n === undefined ? undefined : m.ade_why_place({ n: r!.n })),
					!!estimate && row(m.ade_why_estimate(), tick(estimate)),
					...(u.monitors ?? []).filter((x) => x.status === "running").map((x) => row(m.ade_why_dt_watch(), x.what)));
			}
			case "wait": return facts(Boolean(r!.who) && row(m.ade_why_dt_wait(), link(r!.who!, r!.key)), r!.at !== undefined && row(m.ade_why_dt_until(), whenOf(r!.at, at)));
		}
	}
	function todos(u: At, at: number): Element[] {
		const why = restNow(u.rest, at);
		if (!state?.todos?.length || why === "none" || why === "lapsed" || why === "inherited" || why === "memory" || why === "unknown") return [];
		const { can, cannot } = sortTodos(state.todos, u.rest, at), net = state.net;
		const units = net?.bases.flatMap((b) => [...(b.tower?.subs ?? []), ...[...b.tabs.flatMap((t) => t.units), ...b.outside].flatMap((x) => [x, ...x.subs])]).filter((x) => !x.ended).map((x) => ({ key: x.key, name: x.name, ...(x.todo?.doingUid ? { doing: x.todo.doingUid } : {}) })) ?? [];
		const wait = ({ on, at: until }: Partial<Held<Todo>>): Kid => {
			const to = on ? named(on, { units, ...(net?.pool ? { items: net.pool } : {}) }) : {};
			if (!to.who) return until === undefined ? undefined : h("small", null, m.ade_why_until({ time: whenOf(until, at) }));
			const [before = "", after = ""] = m.ade_why_wait({ who: "\u0000" }).split("\u0000");
			return h("small", null, before, link(to.who, to.key), after);
		};
		return [
			...list(m.ade_why_can({ n: can.length }), can.map((t) => h("li", null, h("span", null, t.subject)))),
			...list(m.ade_why_cannot({ n: cannot.length }), cannot.map((x) => hc("li", "off", h("span", null, x.task.subject), wait(x)))),
		];
	}
	function draw() {
		clearTimeout(clock);
		times.length = 0;
		const u = state?.u, at = now(), rests = u && !u.ended && u.role !== "tower" && (u.rest || u.mark === "idle" || u.mark === "done"), kids = u?.rest?.why === "you" ? [] : (u?.subs ?? []).filter((c) => stoppedNow(c, at)), self = u && rests && stoppedNow(u, at);
		el.hidden = !u || !(rests || kids.length);
		if (el.hidden) return void ((drawn = ""), el.replaceChildren());
		const [title, lines] = rests ? own(u!, at) : ["", []];
		// The one that stopped is what he can do something about, so it comes first, and what the agent itself does stands under it.
		const parts: Element[] = kids.length && !self
			? [h("h3", null, m.ade_why_stopped()), ...kids.flatMap((c) => stop(c, true, at)), ...(rests ? [hc("dl", "d-facts", row(m.ade_why_dt_self(), restWords(u!.rest, watchedBy(u!), at, u!.subs)?.full ?? title))] : [])]
			: [h("h3", null, title), ...lines, ...kids.flatMap((c) => stop(c, true, at))];
		parts.push(...(rests ? todos(u!, at) : []));
		clock = setTimeout(draw, 60_000); // the minutes it has rested, and a press that nothing came of
		const sig = JSON.stringify(parts.map((p) => [p.textContent, ...[...(p as HTMLElement).querySelectorAll<HTMLElement>("a, button")].map((x) => [x.getAttribute("href"), x.dataset.rest, (x as HTMLButtonElement).disabled])]));
		if (sig !== drawn) {
			drawn = sig;
			const on = document.activeElement as HTMLElement | null, held = on && el.contains(on) ? on.dataset.rest : undefined;
			el.replaceChildren(...parts);
			if (held) [...el.querySelectorAll<HTMLElement>("button")].find((b) => b.dataset.rest === held)?.focus({ preventScroll: true });
		}
		for (const node of el.querySelectorAll<HTMLElement>("[data-minute]")) {
			const value = times[Number(node.dataset.minute)]!;
			if (node.textContent !== value) node.textContent = value;
		}
	}
	return {
		el,
		word: (u: Unit) => u.ended ? undefined : restWords(u.rest, watchedBy(u), now(), u.subs)?.say,
		update(next: RestState | undefined) {
			if (next?.u?.key !== state?.u?.key) notes.clear();
			state = next;
			draw();
		},
	};
}

import type { Pending } from "../src/ask.ts";
import type { BossWait, Net } from "../src/contracts/snapshot.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import type { Mark } from "../src/netdata.ts";
import type { Monitor } from "../src/monitors.ts";
import type { Rest, Reason } from "../src/rest.ts";
import { agentOf, sessionOf } from "./agent.ts";
import { DONE_MS, GONE_MS } from "./adelimits.ts";
import type { Put } from "./adeaway.ts";
import { restWords, watchedBy, whenOf } from "./aderest.ts";
import { longWords, markOf, pauseSays, pauseWord } from "./pausewords.ts";
import { getLocale } from "./paraglide/runtime.js";
import { alertsOf, rankOf, unitOf, waitAlerts } from "./alerts.ts";
import { h } from "./dom.ts";
import { prefs } from "./prefs.ts";
import { m } from "./sentences.ts";
import { unitsOf } from "./units.ts";

// ADE's states (docs/specs/2026-12-24-ade.md §4): one table of each state's word, colour, and icon, and the one reading of the state an agent is in. The list (adelist.ts) and the conversation's header (adehead.ts) both read it, so neither has a rule of its own.
// Who waits and who stopped is decided by the rules that were there before: the alerts (`waitsOf`) and the server's record of why it rests (aderest.ts).

export type State = "need" | "error" | "stopped" | "busy" | "watch" | "wake" | "line" | "wait" | "closing" | "done" | "idle" | "term" | "unknown" | "held" | "long";
interface Look {
	word(): string;
	/** The theme's token for its colour. */
	token: string;
	/** A pill in the header: solid, or tinted. */
	loud?: "solid" | "soft";
	/** It stands in 要你處理, in this order. */
	rank?: number;
}
const look = (word: () => string, token = "--waiting"): Look => ({ word, token });
export const STATES: Record<State, Look> = {
	need: { ...look(m.ade_word_need, "--amber"), loud: "solid", rank: 1 },
	error: { ...look(m.ade_word_error, "--err"), loud: "solid", rank: 2 },
	stopped: { ...look(m.ade_why_stopped, "--gold"), loud: "soft", rank: 3 },
	busy: look(m.ade_word_busy, "--working"),
	watch: look(m.ade_why_watch),
	wake: look(m.ade_why_wait_some), // its own words say when
	line: look(m.ade_why_queue),
	wait: look(m.ade_why_wait_some),
	closing: look(m.ade_word_closing),
	done: look(m.ade_word_done, "--ok"),
	idle: look(m.ade_why_none, "--idle"),
	term: look(m.ade_word_term, "--idle"),
	unknown: look(m.ade_word_unknown, "--idle"),
	// Paused work (pausewords.ts): `held` waits for him; `long` has waited a week, and he is asked once.
	held: look(m.pu_wait, "--text"),
	long: { ...look(m.pu_wait, "--amber"), rank: 2.5 },
};

type Shape = [tag: "path" | "circle", attrs: Record<string, string>];
const stroke = (d: string, more: Record<string, string> = {}): Shape => ["path", { d, ...more }];
const dot = (r: string, cy = "0", more: Record<string, string> = {}): Shape => ["circle", { class: "ade-fill", r, cy, ...more }];
const ring = (r: string, more: Record<string, string> = {}): Shape => ["circle", { r, ...more }];
const seal: Shape[] = [stroke("M-4-6.5h8q2.5 0 2.5 2.5v8q0 2.5-2.5 2.5h-8q-2.5 0-2.5-2.5v-8q0-2.5 2.5-2.5z", { class: "ade-solid" }), stroke("M-2-2.8v5.6M2-2.8v5.6", { class: "ade-cut" })];
const hourglass = [stroke("M-4.4-5.8h8.8M-4.4 5.8h8.8M-3.2-5.8c0 3.6 6.4 5 6.4 11.6M3.2-5.8c0 3.6-6.4 5-6.4 11.6")];
/** 14 px icons, drawn around the middle of a 16 px box; ade.css paints them in the state's colour. `ade-solid` is a filled shape with its sign cut out of it (`ade-cut`), which a solid pill shows alone. */
const SHAPES: Record<State | "shut", Shape[]> = {
	shut: [stroke("M-3.6-3.6l7.2 7.2M3.6-3.6l-7.2 7.2")], // no state: the cross of a button
	need: [["circle", { class: "ade-solid", r: "7" }], stroke("M-2-2.2a2 2 0 1 1 2.9 1.8c-.6.4-.9.7-.9 1.4", { class: "ade-cut" }), dot("1", "3.1", { class: "ade-cut-dot" })],
	error: [stroke("M0-6L6.6 5.4H-6.6Z", { class: "ade-solid" }), stroke("M0-2v3", { class: "ade-cut" }), dot("1", "3.6", { class: "ade-cut-dot" })],
	stopped: [stroke("M6 0a6 6 0 1 1-12 0a6 6 0 1 1 12 0M-1.9-2.3v4.6M1.9-2.3v4.6")],
	busy: [ring("5.4", { class: "ade-ring" }), dot("2.4")],
	watch: [stroke("M-6.6 0C-3.8-4.6 3.8-4.6 6.6 0C3.8 4.6-3.8 4.6-6.6 0Z"), dot("1.9")],
	wake: [ring("5.8"), stroke("M0-3.1v3.1l2.2 1.5")],
	line: [stroke("M-5.6-4.4h11.2M-5.6 0h7.6M-5.6 4.4h4")], // the places in a queue
	wait: hourglass,
	closing: hourglass,
	done: [stroke("M-4.8.4l3.2 3.2 6.2-7")],
	idle: [ring("3.2")],
	term: [stroke("M-5.2-3.6l3.6 3.6-3.6 3.6M.6 3.8h4.8")],
	unknown: [ring("5", { "stroke-dasharray": "2.6 2.6" })],
	held: seal,
	long: seal,
};
const SVG = "http://www.w3.org/2000/svg";
/** Where a state's icon is drawn. */
export const iconSlot = () => h("span", { class: "ade-ico", "aria-hidden": "true" });
/** Draws the state's icon into `host`, which a reader does not hear: the word beside it says the same. */
export function drawIcon(host: HTMLElement, state: keyof typeof SHAPES) {
	if (host.dataset.icon === state) return;
	host.dataset.icon = state;
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("viewBox", "-8 -8 16 16");
	svg.setAttribute("focusable", "false");
	for (const [tag, attrs] of SHAPES[state]) {
		const shape = document.createElementNS(SVG, tag);
		for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
		svg.append(shape);
	}
	host.replaceChildren(svg);
}

/** The state's icon in `ico`, and its colour for all of `host`. */
export const drawState = (host: HTMLElement, ico: HTMLElement, state: State) => (drawIcon(ico, state), host.style.setProperty("--ade-state", `var(${STATES[state].token})`));

export interface Asking { /** What it asks him. */ asked?: string; /** Since when. */ since?: number }
/** What a waiting session asks: the question its file shows, else what the dialog it relays says (robot_hand's and a gate's selector have a title alone, on its first line). */
const questionOf = (p: Pending | undefined) => p?.asks?.[0]?.question ?? p?.ask?.question ?? p?.answer?.questions?.[0]?.question ?? p?.answer?.select?.title.split("\n")[0];
/** Who raised a card, a subagent too: the agent whose conversation it stands in (adetail.ts). */
export const raiserOf = (wait: BossWait | undefined) => wait?.card?.from?.key ?? wait?.raiser;
/** The units that wait for him: a question, a dialog, or a card a tower holds, with what each asks. The card is its raiser's, in the session that stands for that agent, and the tower's only once the agent is gone. */
export function waitsOf(net: Net, at: number): Map<string, Asking> {
	const rows = unitsOf(net), here = new Set(rows.map((r) => r.unit.key)), waits = new Map<string, Asking>();
	const asleep = net.away ? [...net.away.needs, ...net.away.rows] : [];
	/** The session that stands for the agent of `key`, where the net has it, or sb put it away. */
	const stands = (key: string | undefined) => ((now) => (now && here.has(now) ? now : asleep.find((r) => r.session === key || (key && r.agent === agentOf(key)))?.session))(key && sessionOf(agentOf(key))?.key);
	const add = (key: string, { asked, since }: Asking) => {
		const had = waits.get(key), from = [had?.since, since].filter((t): t is number => t !== undefined);
		waits.set(key, { asked: had?.asked ?? asked, ...(from.length && { since: Math.min(...from) }) });
	};
	// The head tower's cards are asked for here: the alerts, which Dashboard and Zen count too, have none of them.
	for (const a of [...alertsOf(net, at).values(), ...waitAlerts(HEAD_KEY, net.head, at)]) {
		if (a.trust || a.wait?.entry?.returned || rankOf(a) !== 0) continue;
		add(stands(raiserOf(a.wait?.entry)) ?? unitOf(a), { asked: a.wait ? (a.wait.entry?.card?.do ?? a.wait.text) : questionOf(a.pending), since: a.since });
	}
	// The server's record says that it waits, not since when: `unit.since` is when it began the work it goes on with, and one whose mark waits has its time from its alert.
	for (const { unit } of rows) if ("rest" in unit && unit.rest?.why === "you") add((unit.rest.answer === "card" ? stands(unit.key) : undefined) ?? unit.key, {});
	for (const r of asleep) if (r.need) add(r.session, { asked: r.need });
	if (net.head && rankOf(net.head) === 0) add(net.head.key, {});
	return waits;
}

/** What the rule reads of a unit. `tower`: no server gives a tower a reason to rest, so its mark says all there is. */
export interface Facts { key: string; mark: Mark; ended?: boolean; endedAt?: number; since?: number; rest?: Rest; monitors?: Monitor[]; todo?: { done?: number; total?: number; now?: string }; subs?: readonly { key: string }[]; tower?: boolean; /** sb put it away: no pi runs it. */ put?: Put }
export const putFacts = (put: Put): Facts => ({ key: put.session, mark: "idle", put });
/** When what is finished stops being shown; undefined for what is not, for a run that ended without finishing, and for one whose end nobody knows (a server of before). */
export const over = (r: Pick<Facts, "mark" | "ended" | "endedAt" | "since">) => (r.ended ? r.endedAt && r.endedAt + GONE_MS : r.mark === "done" && r.since !== undefined ? r.since + DONE_MS : undefined);
/** What he has made of the finishes, the same for the list and the header so that both say the same: `seen`, those he has left behind (a session's key with the time it took that state), and `held`, the one he is on, whose finish was news when he got there and stays so while he is there. */
export interface Finishes { seen: Map<string, number | undefined>; held?: { key: string; since?: number } }
export const finishes: Finishes = { seen: new Map() };
const same = (seen: Finishes["seen"], r: Pick<Facts, "key" | "since">) => seen.has(r.key) && seen.get(r.key) === r.since;
/** A finish that still is news: not old, and not one he has left behind. */
const news = (r: Facts, at: number, { seen }: Finishes) => at < (over(r) ?? Infinity) && !same(seen, r);
/** He is on `here` now, `units` being all there are: the finish of the one he left is no news any more, and one that is still news where he is stays so. */
export function attend(units: Facts[], here: string | undefined, at: number, f: Finishes = finishes) {
	const of = (key: string | undefined) => units.find((u) => u.key === key), mine = of(here);
	const held = f.held && of(f.held.key);
	if (f.held && f.held.key !== here) {
		if (held?.mark === "done") f.seen.set(held.key, held.since);
		f.held = undefined;
	}
	for (const key of f.seen.keys()) if (of(key)?.mark !== "done") f.seen.delete(key); // one that went on, or is gone, is news again the next time
	if (mine?.mark !== "done") return void (f.held = undefined);
	if (!f.held || f.held.since !== mine.since) f.held = news(mine, at, f) ? { key: mine.key, since: mine.since } : undefined;
}
/** The stops he has taken note of (`noteStop`, adetail.ts): such a one is out of 要你處理 for as long as it lasts. This browser keeps them, read at each use since another tab writes them too; `noted` has those of a browser that keeps nothing. */
export const noted = new Set<string>();
/** The same stop is dated by its last message after a reload, a little before the end of its turn; a later stop always ends later. */
const seen = ({ key, rest }: Facts) => [...noted, ...prefs.get("adeStops").split(" ")].some((x) => x.startsWith(`${key}/`) && Number(x.slice(key.length + 1)) >= rest!.end!);
/** `say`: the word the header and 要你處理 show. `badge`: what a row under a project shows beside its icon, if anything. `full`: all of it, for a title and a link's name. `told`: the second line of one that stands in 要你處理. `since`: how long it has been so. */
export interface Told { state: State; say: string; badge?: string; full?: string; told?: string; since?: number }
/** When the minutes of `since` next change. */
export const nextMinute = (since: number, at: number) => since + (Math.floor((at - since) / 60_000) + 1) * 60_000;
/** Reasons the server knows it cannot tell: none of them may read as 閒著. */
const UNTOLD = new Set<Reason>(["lapsed", "inherited", "memory"]);

/** One that is paused, in the pane's words (pausewords.ts), and why that takes somebody. */
function putState(p: Put, at: number): Told {
	if (p.kind === "closed") return { state: "done", say: m.ade_put_closed(), full: `${m.board_away_done()} · ${whenOf(p.at, at)}` };
	const same = (state: State, full: string, say = full): Told => ({ state, say, full });
	if (p.state === "failed") return same("error", pauseSays(p, at), STATES.error.word());
	if (p.state === "unmet") return ((told) => ({ ...same("stopped", told, STATES.stopped.word()), told }))(pauseSays(p, at));
	if (p.state === "long") return same("long", p.status === "wake" ? m.board_waking() : longWords(p, at));
	if (p.state !== "overdue" || p.overdue === undefined) return same(markOf(p), pauseSays(p, at), pauseWord(p, at));
	const late = [m.board_park_overdue({ time: whenOf(p.overdue, at) }), p.critical && m.board_park_critical()].filter(Boolean).join(getLocale().startsWith("zh") ? "" : " ");
	return { ...same("stopped", `${p.why} · ${late}`, m.ade_put_late()), told: late };
}

export function stateOf(r: Facts, waits: ReadonlyMap<string, Asking>, at: number, f: Finishes = finishes): Told {
	const is = (state: State, more: Partial<Told> = {}): Told => ({ state, say: STATES[state].word(), ...(r.since !== undefined && state !== "need" && { since: r.since }), ...more }); // how long it waits is the question's to say
	const wait = waits.get(r.key);
	if (wait) return is("need", { ...(wait.since !== undefined && { since: wait.since }), ...(wait.asked && { told: wait.asked, full: `${STATES.need.word()} · ${wait.asked}` }) });
	if (r.put) return putState(r.put, at);
	if (r.ended) return is("done");
	if (r.mark === "error") return is("error");
	if (r.mark === "working") return is("busy");
	const why = restWords(r.rest, watchedBy(r), at, r.subs);
	// Nobody knows why it rests (a tab that still runs an older sb never says): what is left on its list is known all the same.
	const left = r.mark === "unknown" ? 0 : (r.todo?.total ?? 0) - (r.todo?.done ?? 0), untold = () => is("unknown", left > 0 ? { say: m.ade_left({ n: left }), full: [m.ade_why_unknown(), m.ade_left({ n: left }), r.todo!.now].filter(Boolean).join(" · ") } : {});
	if (why) {
		const { why: reason, end, n = 0 } = r.rest!, state = reason === "you" ? "need" : reason as State; // a reason that has words (restWords) is a state of the same name
		if (state !== "stopped") return is(state, why);
		return seen(r) ? is("idle", { ...why, since: end }) : is(state, { ...why, told: m.ade_can_go({ n }), since: end });
	}
	if (r.rest && UNTOLD.has(r.rest.why)) return untold();
	if (r.rest?.why === "using") return is("line", { say: m.ade_why_using() });
	if (r.mark === "done") return is((f.held?.key === r.key && f.held.since === r.since) || news(r, at, f) ? "done" : "idle");
	if (r.mark === "commanding") return is(r.rest ? "idle" : "busy"); // a session of before says only that something of it runs
	return r.mark === "idle" && (r.rest || r.tower) ? is("idle") : untold();
}

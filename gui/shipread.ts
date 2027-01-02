import { ENTRY_WORDS, SHIP_WORDS, type ShipEntryView, type ShipLog, type ShipNet, type ShipStop, type ShipTargetView, type ShipTone, type ShipVersionView, type ShipView, STEP_WORDS, uncheckedWords, type Why, WHY_WORDS } from "../src/contracts/ship.ts";
import { drawState, iconSlot, type State } from "./adestate.ts";
import { agentOf } from "./agent.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { aim } from "./render.ts";
import { m } from "./sentences.ts";
import { type Act, asksOf, code, cut, endsMerged, ICONS, isHis, isRepo, line, places, type Waiting, word } from "./shiplines.ts";

// What the page of 上線清單 (ship.ts) shows of one repository: the list on the left and what stands beside it. An opened piece is shippiece.ts's. Everything an agent, a commit or a command wrote goes in as text. A field that is missing shows nothing.

export type Group = "shipping" | "merged" | "joining" | "ready" | "back";
export type NoteAt = "stop" | "where" | "piece";
/** What the page gives to what it shows. */
export interface Ctx {
	v: ShipView; ship: ShipNet; now: number;
	/** sb is not reached: since when what is shown is old. */
	stale?: number;
	/** A phone; and a window with one column. */
	low: boolean; one: boolean;
	open?: string;
	unfolded(id: string): boolean;
	turn(id: string): void;
	show(piece: string): void;
	/** The group a row stands in: while he is on the list that is the one it had. Undefined for one that waits to be put in. */
	groupOf(e: ShipEntryView): Group | undefined;
	/** A button for one of his presses: off while sb is not reached or a press is on its way. */
	act(words: string, act: Act, cls?: string): HTMLElement;
	button(words: string, focus: string, press: () => void, cls?: string): HTMLElement;
	/** The button that opens an agent in this project, where it has a base here. */
	opener(cls?: string): HTMLElement | undefined;
	/** The end of a command's log; undefined while it is read. */
	log(run: string): ShipLog | "lost" | undefined;
	/** What the last press came to, at the button it was on: in the card of a stopped lane, at 現在就排計畫, or in the opened piece. */
	note(at: NoteAt): Kid;
	/** Whether the plan took the place of one he had open. */
	fresh: boolean;
}

const MIN = 60_000, DAY = 86_400_000;
/** More rows than this are folded on a phone. */
const FEW = 5;
/** 退回: an arrow that turns back, in two strokes of the brush; no icon of the list says it. */
const BACK = "M-56-23c13-1 27 6 39 6 11-1 26-2 35 0 10 1 25 9 29 15 5 5 3 20-2 26-6 7-19 14-31 17-11 2-25 1-38 2-2 0-2 2 0 2 13 0 26 3 39 3 13 0 29-4 40-14 10-11 13-32 5-45-8-13-23-21-37-25-15-4-28-3-41-3-13 1-25 9-38 10-3 1-3 6 0 6zM-26-62c-5 5-14 6-18 10-4 5-8 8-15 13-6 5-7 19-1 24 6 5 13 8 18 12 5 4 11 8 15 13 1 1 3-1 2-2-4-5-7-11-11-16-4-6-11-13-16-16-4-4-3 1 2-2 5-3 15-7 20-13 5-5 4-14 8-19 2-3-2-6-4-4z";
/** A tone of the contract's, or a state of ADE's list where that says more: what waits for another or for a time, and what is lost for good. */
export type Icon = ShipTone | State;
export function mark(tone: Icon): HTMLElement {
	const el = iconSlot();
	if (tone === "quiet-back") {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
		for (const [name, value] of [["viewBox", "-80 -80 160 160"], ["focusable", "false"]] as const) svg.setAttribute(name, value);
		for (const [name, value] of [["d", BACK], ["fill", "currentColor"], ["stroke", "none"]] as const) path.setAttribute(name, value); // on the path itself: ade.css draws every other icon in lines
		svg.append(path);
		el.append(svg);
	} else drawState(el, el, ICONS[tone as ShipTone] ?? (tone as State));
	if (tone.startsWith("quiet")) el.style.setProperty("--ade-state", "var(--dim)");
	return el;
}

/** How long, as short as a row's corner. */
export const span = (ms: number): string => ((n) => (n < 1 ? m.ade_just_now() : n < 60 ? m.ade_short_minutes({ n }) : n < 1440 ? m.ade_short_hours({ n: Math.floor(n / 60) }) : m.ade_short_days({ n: Math.floor(n / 1440) })))(Math.max(0, Math.floor(ms / MIN)));
export const ago = (at: number, now: number): string => ((n) => (now - at < MIN ? n : m.sh_ago({ time: n })))(span(now - at));
/** A time of day, with its day when that is not today's: a weekday in the week to come, a date alone when it is past. */
export function when(at: number, now: number): string {
	const date = new Date(at), time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), day = (t: number) => new Date(t).setHours(0, 0, 0, 0), days = Math.round((day(at) - day(now)) / DAY), on = `${date.getMonth() + 1}/${date.getDate()}`;
	return days === 0 ? time : days === 1 ? m.ade_time_tomorrow({ time }) : days === -1 ? m.ade_time_yesterday({ time }) : days < 0 ? on : `${days < 7 ? date.toLocaleDateString(getLocale(), { weekday: "short" }) : on} ${time}`;
}
/** The reason in one line. A line of a log is never part of it: that has a place of its own. */
export const whyText = (w: Why): string => (w.text ? m.sh_colon({ a: word(WHY_WORDS[w.is]), b: cut(w.text) }) : word(WHY_WORDS[w.is]));
/** Sentences one after another: each ends, and Chinese has no gap between them. Some of them an agent wrote, who may have left the end out. */
export const prose = (...list: (string | false | undefined)[]): string => {
	const all = list.map((x) => (x || "").trim()).filter(Boolean).map((x) => (/[。．.!?！？…」”"]$/.test(x) ? x : `${x}${/[\u3400-\u9fff]/.test(x) ? "。" : "."}`));
	return all.reduce((a, b) => (a && !/[。！？」]$/.test(a) ? `${a} ${b}` : a + b), "");
};

export const part = (text: string, o: { icon?: Icon; strong?: boolean; raw?: boolean; tone?: string } = {}): HTMLElement => {
	const el = hc("span", "sh-part", o.icon && mark(o.icon), h("span", o.raw ? { class: "sh-mono" } : o.strong ? { class: "sh-strong" } : null, text));
	put(el, "data-tone", o.tone);
	return el;
};
interface RowIn { focus: string; num?: string; icon?: Icon; /** What the icon says, for who hears the page. */ says?: string; title: string; at?: string; under?: Kid[]; press?: () => void; to?: string; on?: boolean; cls?: string; whole?: boolean }
/** A row: what it is called, its title, how long; under it the rest. `to`: the session whose conversation it opens. */
export function row(r: RowIn): HTMLElement {
	const cls = `sh-row ${r.cls ?? ""}${r.num === undefined && !r.icon ? " sh-bare" : ""}`.trim(), kids = nodes(r.num !== undefined ? hc("small", "sh-num", r.num) : r.icon && mark(r.icon), hc("span", `sh-name${r.whole ? " sh-whole" : ""}`, r.title), r.says && hc("span", "sh-sr", r.says), r.at && hc("small", "sh-at", r.at), (r.under?.some(Boolean) ?? false) && hc("span", "sh-under", ...r.under!));
	const el = r.to !== undefined ? hc("a", cls, ...kids) : r.press ? tap(cls, ...kids) : hc("div", cls, ...kids);
	if (r.to !== undefined) aim(el, { view: "agent", agent: agentOf(r.to) });
	if (r.press) el.onclick = r.press;
	if (r.to !== undefined || r.press) put(el, "data-focus", r.focus);
	if (r.on) put(el, "aria-current", "true");
	return el;
}
interface HeadIn { focus: string; tone?: ShipTone; title: string; n?: number; note?: string; press?: () => void; open?: boolean }
/** Room for the longest number or version's name among the rows, so that none breaks (ship.css). */
export function roomy(el: HTMLElement): HTMLElement {
	const most = Math.max(0, ...[...el.querySelectorAll(".sh-num")].map((x) => x.textContent!.length));
	if (most > 3) el.style.setProperty("--sh-w", String(most));
	return el;
}
/** A group under its head; the head is a button where it opens something (`open`: it folds the rows). */
export function group(o: HeadIn, ...kids: Kid[]): HTMLElement {
	const inside = nodes(o.tone && mark(o.tone), h("span", null, o.title), o.n !== undefined && h("small", null, String(o.n)), o.note && hc("small", "sh-note-end", o.note)), b = o.press && tap("sh-head", ...inside);
	if (b) {
		b.onclick = o.press!;
		put(b, "data-focus", o.focus);
		put(b, "aria-expanded", o.open === undefined ? undefined : String(o.open));
	}
	return roomy(hc("section", "sh-group", b ? h("h3", null, b) : hc("h3", "sh-head", ...inside), ...kids));
}
export const say = (text: string, cls = "sh-dim") => hc("p", cls, text);
export const facts = (...list: [name: string, text: Kid][]): Kid => {
	const shown = list.filter(([, text]) => text);
	return shown.length > 0 && h("dl", null, ...shown.map(([name, text]) => h("div", null, h("dt", null, name), h("dd", null, text))));
};
/** A state as a pill: what waits for him solid, what stopped tinted. */
export const pill = (tone: "need" | "stopped", words: string) => ((el) => (put(el, "data-tone", tone), el))(hc("b", "sh-pill", mark(tone), words));

/** What waits for him, as a row of its own over everything else. */
function waiting(c: Ctx, w: Waiting): Kid {
	if (!w.piece) return false; // a stopped lane has its card
	const el = row({ focus: `row:${w.piece}`, icon: "need", title: w.name || word(SHIP_WORDS.stopped.words), at: span(c.now - w.since), under: [part(word(SHIP_WORDS.asks.words), { strong: true, tone: "need" }), part(w.told)], press: () => c.show(w.piece), on: c.open === w.piece, cls: "sh-wait" });
	return el;
}
/** What comes next for what stopped. */
export const nextOf = (s: ShipStop, now: number): string => (s.next.is === "repair" ? m.sh_next_repair() : s.next.is === "until" ? (s.his ? ((x) => x[0]!.toUpperCase() + x.slice(1))(m.sh_goes_at({ time: when(s.next.at, now) })) : m.sh_next_until({ time: when(s.next.at, now) })) : m.sh_next_press());
/** On a list that is off a press ends the stop, and nothing new is merged after it. */
const ends = (c: Ctx, s: ShipStop) => c.v.on === "off" && s.next.is === "press";
/** A stopped lane: yellow while an agent has it, orange and his when none could be told. */
function stopped(c: Ctx, s: ShipStop): Kid {
	const his: boolean = isHis(s), why = whyText(s.why), go = c.act(m.sh_go(), { do: "go", body: { on: "lane", since: s.since } }, his ? "" : "sh-solid"), card = h("section", { class: "sh-card", "data-tone": his ? "need" : "stopped" },
		h("header", null, his ? pill("need", word(SHIP_WORDS.asks.words)) : pill("stopped", word(SHIP_WORDS.stopped.words)), h("small", null, span(c.now - s.since))),
		h("h3", null, his ? m.sh_nobody_title() : s.his ? m.sh_lane_his() : why), say(his ? prose(m.sh_nobody_text({ why: word(WHY_WORDS[s.why.is]) }), s.why.text && cut(s.why.text)) : ends(c, s) ? m.sh_stop_off() : s.his ? m.sh_lane_his_text() : s.why.is === "base-red" ? m.sh_stop_text() : m.sh_stop_any()), s.why.raw && hc("p", "sh-mono", cut(code(s.why.raw))),
		facts([m.sh_told(), s.told && cut(s.told.name, 80)], [m.sh_can(), his && m.sh_nobody_do()], [m.sh_next(), ends(c, s) ? m.sh_next_end() : nextOf(s, c.now)]),
		hc("div", "sh-acts", his && c.opener("sh-solid"), go), c.note("stop"));
	return card;
}

/** What an entry waits for, or why it stands where it does, under its title. */
function under(c: Ctx, e: ShipEntryView, g: Group): Kid[] {
	const state = ENTRY_WORDS[e.state], failed = e.state !== "back" && e.why;
	return [
		e.state !== g && part(word(state.words), { icon: state.tone, strong: true }), // it went on while he was on the list
		...(e.state === "back" && e.why ? (e.why.text ? [part(whyText(e.why))] : [part(word(WHY_WORDS[e.why.is]), { strong: true }), e.why.raw && part(cut(code(e.why.raw)), { raw: true })]) : []),
		failed && part(word(SHIP_WORDS.failed.words), { icon: "quiet-failed", strong: true }), failed && e.owner && part(line(m.sh_repairs, { name: cut(e.owner.name, 60) })),
		e.urgent && part(m.sh_urgent({ why: cut(e.urgent) })),
		e.guarding && part(word(SHIP_WORDS.guarding.words), { icon: SHIP_WORDS.guarding.tone }),
		...(e.waits ?? []).map((what) => part(line(m.sh_waits, { what: cut(what, 60) }), { icon: "wait" })),
		e.alone && e.state === "ready" && part(m.sh_alone()),
	];
}
/** One entry. What is under way opens its owner's conversation; what came back or failed, and one whose owner has closed, opens here. */
export function entryRow(c: Ctx, e: ShipEntryView, g: Group, at = span(c.now - e.since)): HTMLElement {
	const piece = `entry:${e.id}`, here = e.state === "back" || Boolean(e.why) || !e.owner || Boolean(e.owner.closed);
	return row({ focus: `row:${piece}`, num: m.sh_num({ n: e.place }), title: cut(e.title, 200), at, under: under(c, e, g), ...(here ? { press: () => c.show(piece) } : { to: e.owner!.session }), on: c.open === piece });
}
function entries(c: Ctx, g: Group): Kid[] {
	const mine = c.v.entries.filter((e) => c.groupOf(e) === g).sort((a, b) => a.place - b.place), fold = c.low && mine.length > FEW && !c.unfolded(g), rows = (fold ? mine.slice(0, FEW) : mine).map((e) => entryRow(c, e, g));
	return fold ? [...rows, turner(c, g, m.sh_more({ n: mine.length - FEW }))] : rows;
}
const turner = (c: Ctx, id: string, words: string) => ((b) => (put(b, "data-focus", `turn:${id}`), put(b, "aria-expanded", "false"), (b.onclick = () => c.turn(id)), b))(tap("sh-more", words));

export const firsts = (v: ShipView): ShipTargetView[] => v.targets.filter((t) => t.kind === "first");
/** What an unchecked version means, in a sentence. */
export const untested = (v: ShipView): string => ((w) => (w === SHIP_WORDS.unchecked ? m.sh_unchecked() : word(w.words)))(uncheckedWords(v));
/** What holds up the newest merged version at the first place it goes to. */
function mergedNote(c: Ctx, version: ShipVersionView | undefined, name: string): string {
	const at = firsts(c.v), last = version?.failed?.at(-1), place = (target: string) => cut(c.v.targets.find((t) => t.target === target)?.name ?? target, 40);
	if (version?.unchecked) return `${name}${m.sh_dot()}${word(uncheckedWords(c.v).words)}`;
	if (at.some((t) => t.yes)) return m.sh_wait_yes({ version: name });
	if (last?.undoneTo) return line(m.sh_back_to, { version: name, place: place(last.target), old: last.undoneTo });
	const held = at.find((t) => t.hold), not = at.find((t) => t.notNow);
	return held ? line(m.sh_wait_place, { version: name, place: cut(held.name, 40), word: word(SHIP_WORDS.held.words) }) : not ? line(m.sh_wait_place, { version: name, place: cut(not.name, 40), word: word(SHIP_WORDS.notNow.words) }) : name;
}
/** What is under way: deploying, merged, being joined, in line. */
function underWay(c: Ctx): Kid[] {
	const { v, now } = c, has = (g: Group) => v.entries.some((e) => c.groupOf(e) === g), count = (g: Group) => v.entries.filter((e) => c.groupOf(e) === g).length, join = v.lane.join, doing = join?.steps.find((s) => s.state === "doing");
	const running = firsts(v).find((t) => t.running), merged = v.versions.find((x) => v.entries.some((e) => e.state === "merged" && e.version !== undefined && (e.version === x.id || e.version === x.name)));
	const head = (g: Group, note?: string, press?: () => void) => ({ focus: `head:${g}`, tone: ENTRY_WORDS[g].tone, title: word(ENTRY_WORDS[g].words), ...(note ? { note } : {}), ...(press ? { press } : {}) });
	const stepNow = join && (doing ? (c.stale ? m.sh_step_was({ version: join.version, time: when(c.stale, now), step: word(stepWords(doing.is)) }) : m.sh_step({ version: join.version, step: word(stepWords(doing.is)), time: span(now - (doing.at ?? join.since)) })) : join.version);
	return [
		has("shipping") && group(head("shipping", running?.running && line(m.sh_to, { version: running.running.version, place: cut(running.name, 40), time: span(now - running.running.since) })), ...entries(c, "shipping")),
		has("merged") && !(endsMerged(v) && !v.targetsLater) && group(head("merged", mergedNote(c, merged, merged?.name ?? "")), merged?.unchecked && say(untested(v)), ...entries(c, "merged"), v.targetsLater && say(m.sh_later())),
		has("joining") && group({ ...head("joining", stepNow, join && (() => c.show("lane"))), ...(count("joining") > FEW ? { n: count("joining") } : {}) }, ...entries(c, "joining")),
		has("ready") && group({ ...head("ready"), n: count("ready") }, ...entries(c, "ready")),
	];
}
export const stepWords = (is: keyof typeof STEP_WORDS | "deploy") => (is === "deploy" ? ENTRY_WORDS.shipping.words : STEP_WORDS[is]);
const cameBack = (c: Ctx): Kid => {
	const rows = entries(c, "back"), n = c.v.entries.filter((e) => c.groupOf(e) === "back").length;
	return n > 0 && group({ focus: "head:back", tone: ENTRY_WORDS.back.tone, title: word(ENTRY_WORDS.back.words), n, note: m.sh_back_note() }, ...rows);
};

/** Where a version is, in one line: what has it and how many do not, who runs it now, or the later one that carried it. */
function whereOf(c: Ctx, x: ShipVersionView): Kid[] {
	const named = (target: string) => c.v.targets.find((t) => t.target === target), now = c.v.targets.filter((t) => t.now?.version !== undefined && (t.now.version === x.id || t.now.version === x.name)), asks = now.filter((t) => t.kind === "ask"), without = x.customersWithout ?? 0, first = x.live.map((l) => named(l.target)?.name ?? l.target);
	return [
		x.inside ? part(m.sh_inside({ version: x.inside })) : without && first.length ? part((without === 1 ? line(m.sh_partly_1, { place: places(first) }) : line(m.sh_partly, { place: places(first), n: without })), { icon: "done" }) : asks.length ? part(line(m.sh_uses, { what: places(asks.map((t) => t.name)) })) : false,
		x.unchecked && part(word(uncheckedWords(c.v).words), { icon: uncheckedWords(c.v).tone }), x.noTests && part(m.sh_untested()), x.greenAfterRerun && part(word(SHIP_WORDS.greenAfterRerun.words)),
	];
}
/** One version: the newest with a line for each change, an older one in one line. */
export function versionRow(c: Ctx, x: ShipVersionView, big = false): HTMLElement {
	const titles = x.entries.map((e) => cut(e.title, 200)), piece = `version:${x.id}`, el = row({ focus: `row:${piece}`, num: x.name, title: big ? (titles[0] ?? "") : titles.join(m.sh_comma()), at: when(x.at, c.now), under: whereOf(c, x), press: () => c.show(piece), on: c.open === piece, cls: big ? "sh-big" : "" });
	if (big) for (const t of titles.slice(1).reverse()) el.querySelector(".sh-name")!.after(hc("span", "sh-name sh-next", t));
	return el;
}
/** The versions that are live; where nothing is deployed, those that are merged. */
function live(c: Ctx): Kid {
	const { v } = c, ends = endsMerged(v) && !v.targetsLater, all = v.versions.filter((x) => ends || x.live.length > 0 || x.inside), whole = !c.one || c.unfolded("live"), more = all.length - 1 + v.older, kind = ENTRY_WORDS[ends ? "merged" : "live"];
	if (!all.length) return false;
	return group({ focus: "turn:live", tone: "done", title: word(kind.words), ...(ends ? { note: m.sh_end_merged() } : {}), ...(c.one && more > 0 ? { note: m.sh_older({ n: more }), press: () => c.turn("live"), open: whole } : {}) },
		...(whole ? all : all.slice(0, 1)).map((x, i) => versionRow(c, x, !i)), whole && v.older > 0 && say(m.sh_older_kept({ n: v.older }), "sh-dim sh-in"));
}

/** What runs at a place now, and since when. */
export const nowAt = (t: ShipTargetView, now: number): string => (!t.now ? t.undoFrom ? m.sh_at({ version: t.undoFrom, time: word(SHIP_WORDS.failed.words) }) : t.said ? cut(t.said, 80) : m.sh_no_version() : t.now.failed ? m.sh_at({ version: t.now.failed, time: word(SHIP_WORDS.failed.words) }) : t.now.foreign || t.now.version === undefined ? m.sh_foreign({ commit: t.now.commit.slice(0, 7) }) : t.kind === "ask" ? t.now.version : m.sh_at({ version: t.now.version, time: when(t.now.at, now) }));
interface At { tone?: Icon; word?: string; why?: string; raw?: boolean }
/** How a place stands: the first thing that holds. */
export function stateAt(c: Ctx, t: ShipTargetView): At {
	const { v, now } = c, join = t.kind === "first" ? v.lane.join?.version : undefined;
	if (t.yes) return { tone: "need", word: m.sh_asks_why({ word: word(SHIP_WORDS.asks.words), why: word(WHY_WORDS[t.yes.why.is]) }), why: cut(code(t.yes.command)), raw: true };
	if (t.hold) return { tone: isHis(t.hold) ? "need" : "stopped", word: word(SHIP_WORDS.held.words), why: t.hold.his ? [m.sh_his(), t.hold.next.is === "until" && m.sh_goes_at({ time: when(t.hold.next.at, now) })].filter(Boolean).join(m.sh_dot()) : whyText(t.hold.why) };
	if (t.running) return { tone: "busy", word: word(ENTRY_WORDS.shipping.words), why: (t.running.undo ? m.sh_undoing : m.sh_since)({ version: t.running.version, time: span(now - t.running.since) }) };
	if (t.agent) return { tone: "busy", word: m.sh_is_deployer() };
	if (t.notNow) return { tone: "wait", word: word(SHIP_WORDS.notNow.words), why: cut(code(t.notNow.line)), raw: true };
	if (t.waits && t.next) return { tone: "wait", word: line(m.sh_wait_for, { place: cut(v.targets.find((x) => x.target === t.after)?.name ?? t.after ?? "", 40) }), why: m.sh_wait_for_more({ version: t.next }) };
	if (t.unread) return { tone: "unknown", word: word(SHIP_WORDS.unread.words), why: m.sh_unread() };
	return { ...(t.kind === "ask" ? {} : { tone: t.now ? "done" : "idle" }), ...(t.next ? { why: m.sh_takes({ version: t.next }) } : join ? { why: m.sh_takes_join({ version: join }) } : {}) };
}
export function targetRow(c: Ctx, t: ShipTargetView): HTMLElement {
	const s = stateAt(c, t), piece = t.yes ? `yes:${t.yes.id}` : `target:${t.target}`;
	return row({ focus: `row:target:${t.target}`, ...(s.tone ? { icon: s.tone } : { num: "" }), title: cut(t.name, 80), at: nowAt(t, c.now), under: [s.word && part(s.word, { strong: true, tone: s.tone }), s.why && part(s.why, { raw: s.raw })], press: () => c.show(piece), on: c.open === piece, cls: "sh-place" });
}
/** Where it goes live: the places that take a version by themselves, then those that need his yes each time. */
function wheres(c: Ctx): Kid {
	const { v, now } = c, own = v.targets.filter((t) => t.kind !== "ask"), asks = v.targets.filter((t) => t.kind === "ask");
	if (v.targetsLater || !v.targets.length) return false;
	const at = Math.min(...asks.flatMap((t) => t.planAt ?? [])), planned = at < Infinity, asked = c.ship.plan?.state === "asking" || c.ship.plan?.state === "running";
	return group({ focus: "where", title: m.sh_where() }, ...own.map((t) => targetRow(c, t)),
		asks.length > 0 && hc("h4", "sh-sub", h("span", null, asks.length === 1 ? m.sh_yours_1() : m.sh_yours({ n: asks.length })), planned && h("small", null, m.sh_asks_at({ time: when(at, now) }))),
		asks.length > 0 && hc("div", asks.length > FEW ? "sh-pairs" : "sh-singles", ...asks.map((t) => targetRow(c, t))),
		asks.length > 0 && !asked && hc("div", "sh-acts sh-in", c.act(m.sh_plan_now(), { do: "plan", body: {} }), h("small", null, planned ? line(m.sh_plan_now_more, { time: when(at, now) }) : m.sh_plan_now_soon())), c.note("where"),
		v.targets.some((t) => t.unread) && say(m.sh_unread_more()), v.versions[0]?.noTests && say(m.sh_untested_more()));
}

/** Nothing was ever sent: what sb found, and what happens once something is. */
export function first(c: Ctx): Kid {
	const { v } = c;
	return hc("div", "sh-none", hc("span", "sh-circle"), h("h2", { tabindex: "-1", "data-focus": "first" }, m.sh_first()), say(m.sh_first_more()), v.on === "asked" && say(m.sh_first_asked()), h("h3", null, m.sh_found()),
		facts([m.sh_found_base(), v.base], [m.sh_found_gate(), v.found.gate.length ? hc("span", "sh-mono", v.found.gate.map((x) => cut(code(x), 300)).join("\n")) : m.sh_found_gate_none()], [m.sh_found_to(), v.found.targets.length ? cut(v.found.targets.join(m.sh_comma()), 300) : m.sh_found_to_none()]), v.targetsLater && say(m.sh_later()));
}
/** What the plan does now, for as long as it is worth a look: a way back to it. */
function planRow(c: Ctx): Kid {
	const plan = c.ship.plan;
	if (!plan || (plan.state !== "running" && plan.state !== "half") || !plan.steps.some((s) => isRepo(c.v, s.repo))) return false;
	const runs = plan.state === "running", n = plan.steps.filter((s) => s.state === "done").length;
	return row({ focus: "row:plan", icon: runs ? "busy" : "stopped", title: runs ? m.sh_plan_runs() : m.sh_plan_half_word(), under: [part(m.sh_plan_did({ n, all: plan.steps.length }))], press: () => c.show("plan"), on: c.open === "plan", cls: "sh-wait" });
}

/** The list: what waits for him, what stopped, what is under way, what came back; in one column also what stands beside it. */
export function listOf(c: Ctx): Kid[] {
	const { v } = c, mine = asksOf(c.ship).filter((w) => w.repo === v.id || (w.of === "plan" && c.ship.plan!.steps.some((s) => isRepo(v, s.repo)))), stop = v.lane.state === "stopped" ? v.lane.stop : undefined, way = underWay(c), back = cameBack(c);
	const none = !mine.length && !stop && !way.some(Boolean) && (back ? m.sh_idle_back() : endsMerged(v) ? m.sh_idle_merged() : m.sh_idle());
	return [...mine.map((w) => waiting(c, w)), planRow(c), stop && stopped(c, stop), none && hc("p", "sh-card", none), ...way, c.one && live(c), back, c.one && wheres(c), c.one && !v.targets.length && !v.targetsLater && say(m.sh_no_place())];
}
/** What stands beside the list while nothing is open. */
export const sideOf = (c: Ctx): Kid[] => [live(c), wheres(c), !c.v.targets.length && !c.v.targetsLater && say(m.sh_no_place())];
/** Whether the list has nothing at all yet. */
export const isNew = (v: ShipView): boolean => !v.entries.length && !v.versions.length && v.lane.state !== "stopped" && !asksOf({ repos: [v] }).length;
/** Whether something on this page waits for him. */
export const waitsHere = (c: Pick<Ctx, "ship" | "v">): boolean => asksOf(c.ship).some((w) => w.repo === c.v.id || (w.of === "plan" && c.ship.plan!.steps.some((s) => isRepo(c.v, s.repo))));

import type { RuleEnd, RulesView, RuleUse, RuleView } from "../src/contracts/rules.ts";
import { drawState, iconSlot, type State } from "./adestate.ts";
import { h, hc, type Kid } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";

// What the page of his rules and preferences (rules.ts) says of one entry: its row in the list and the whole of it. Everything a rule holds comes from the server and goes in as text.

/** An entry as this page draws it. `odd`: its record has something this page does not know, so its words alone stand and nothing can be done to it. */
export type Entry = RuleView & { odd?: true };
/** Whether it is an object that holds each of these names as a string, and each of those as a number. */
const has = (x: unknown, strings = "", numbers = "") => typeof x === "object" && x !== null && [[strings, "string"], [numbers, "number"]].every(([names, type]) => names!.split(" ").every((k) => !k || typeof (x as Record<string, unknown>)[k] === type));
const texts = (x: unknown) => Array.isArray(x) && x.every((t) => typeof t === "string");
const text = (x: unknown) => (typeof x === "string" ? x : "");
export function entryOf(raw: unknown, i = 0): Entry {
	const r = (raw ?? {}) as RuleView;
	if (has(r, "id quote means", "rev since") && /^(rule|preference)$/.test(r.kind) && /^(stop|note|allow)$/.test(r.effect) && /^(in-force|expired|met|lifted|replaced|undone)$/.test(r.state)
		&& has(r.scope, "words") && [r.scope.keys, r.except, r.stops, r.may].every(texts) && has(r.by, "name") && has(r.said, "name", "at") && (!r.ended || has(r.ended, "", "at"))
		&& has(r.end) && ("word" in r.end || has(r.end, "", "at") || has(r.end, "link label")) && [r.uses?.declared, r.uses?.checked].every((u) => Array.isArray(u) && u.every((x) => has(x, "name except what", "at")))) return r;
	// What the list needs to place it and a form open on it to stand against: rowParts and readRule go no further with an odd one, and without `may` no act is offered.
	return { id: text(r.id) || `?${i}`, rev: 0, kind: "rule", state: "in-force", quote: text(r.quote), means: text(r.means) || text(r.quote) || m.ru_odd(), since: 0, scope: { keys: [], words: "" }, except: [], stops: [], end: { word: true }, may: [] as string[], unseen: r.unseen, odd: true } as unknown as Entry;
}
export function viewOf(body: Record<string, unknown>): RulesView {
	const all = (x: unknown) => (Array.isArray(x) ? x : []);
	return { ...(body as unknown as RulesView), rules: all(body.rules).map(entryOf), scopes: all(body.scopes), stoppable: all(body.stoppable), oldSessions: all(body.oldSessions) };
}

const two = (n: number) => String(n).padStart(2, "0");
export const clock = (at: number) => ((d) => `${two(d.getHours())}:${two(d.getMinutes())}`)(new Date(at));
export const dayOf = (at: number, now: number) => ((d) => `${d.getFullYear() === new Date(now).getFullYear() ? "" : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()}`)(new Date(at));
const when = (at: number, now: number) => `${dayOf(at, now)} ${clock(at)}`;
/** The last day of an end: one that comes at midnight closes the day before. */
const lastDay = (at: number, now: number) => (clock(at) === "00:00" ? dayOf(at - 1, now) : /^23:59$/.test(clock(at)) ? dayOf(at, now) : when(at, now));
export const chinese = () => getLocale() === "zh-TW";
/** Several names as one reads them: with 或, with 和, or only parted. */
export const listed = (names: string[], how: "or" | "and" | "" = "") => (how ? new Intl.ListFormat(getLocale(), { type: how === "or" ? "disjunction" : "conjunction" }).format(names) : names.join(chinese() ? "、" : ", "));

export const endWords = (end: RuleEnd, now: number) => ("at" in end ? m.ru_end_at({ day: lastDay(end.at, now) }) : "link" in end ? m.ru_end_link({ what: chinese() && /^\w/.test(end.label) ? ` ${end.label}` : end.label }) : m.ru_end_word());
export const scopeWords = (r: Pick<RuleView, "scope">) => r.scope.words || m.tb_every();
export const actNames = (v: RulesView, acts: string[]) => v.stoppable.filter((s) => acts.includes(s.act)).map((s) => s.label); // one this page has no words for is not named
export const live = (r: RuleView) => r.state === "in-force";

const icon = (state: State) => ((i) => (drawState(i, i, state), i))(iconSlot());
function endPart(r: RuleView, now: number, whole = false): Kid[] {
	const { end } = r, words = endWords(end, now);
	if ("word" in end) return [words];
	return [icon("at" in end ? "wake" : "wait"), !whole ? words : "at" in end ? m.ru_fact_at({ day: lastDay(end.at, now) }) : m.ru_fact_link({ end: words })];
}
/** 會擋下 stands in a pill, since the word alone would read as 只提醒 does. */
const tag = (r: RuleView) => (r.effect === "stop" ? hc("b", "ru-tag", m.ru_stops()) : h("span", null, r.effect === "allow" ? m.ru_allows() : m.ru_notes()));
export const mark = (r: RuleView, said: string = m.ru_new()) => r.unseen && hc("b", said.length > 1 ? "ru-word" : "ade-needs-count ru-new", said); // the ring holds one sign (新), a word takes an outline

export type Ending = "lift" | "undo" | "delete";
/** How it ended. `just`: his own press on this page, a moment ago. */
function endedWords(r: RuleView, just?: Ending) {
	const drop = r.kind === "preference";
	if (just) return just === "undo" ? m.ru_undone() : just === "delete" || drop ? m.ru_deleted() : m.ru_lifted();
	return { "in-force": () => "", lifted: drop ? m.ru_was_deleted : m.ru_was_lifted, undone: m.ru_was_undone, expired: m.ru_was_expired, met: m.ru_was_met, replaced: m.ru_was_replaced }[r.state]();
}
const endedPart = (r: RuleView, now: number, just?: Ending): Kid[] => [just && just !== "undo" && icon("done"), endedWords(r, just), h("time", null, when(r.ended?.at ?? r.changed?.at ?? r.since, now))];

/** What a row says. The whole of the text is in the entry; here it takes two lines at most (rules.css). */
export function rowParts(r: Entry, now: number, just?: Ending): Kid[] {
	const line = (...kids: Kid[]) => hc("span", "ru-line", ...kids), over = !live(r) || just;
	if (r.odd) return [hc("span", "ru-means", r.means), mark(r), line(m.ru_odd())];
	return [
		hc("span", "ru-means", r.means), mark(r),
		over ? line(...endedPart(r, now, just)) : r.kind === "rule" ? line(tag(r), hc("span", "ru-end", ...endPart(r, now)), hc("span", "ru-where", scopeWords(r))) : r.scope.words ? line(m.ru_only({ scope: r.scope.words })) : null,
		r.unseen && !over && line(hc("span", "ru-where", m.ru_said({ quote: r.quote }))),
	];
}

const HOUR = 3_600_000;
const sinceWords = (since: number, now: number) => ((n) => (n < 1 ? m.ru_since_now() : n < 24 ? m.ru_since_hours({ n }) : m.ru_since_days({ n: Math.floor(n / 24) })))(Math.floor((now - since) / HOUR));
const para = (cls: string, text: string) => hc("p", cls, text);
const fact = (name: string, ...kids: Kid[]) => h("div", null, h("dt", null, name), h("dd", null, ...kids));
function whatItDoes(r: RuleView, v: RulesView) {
	if (r.kind === "preference") return r.scope.words ? m.ru_does_pref_in({ scope: r.scope.words }) : m.ru_does_pref();
	if (r.effect !== "stop") return r.effect === "allow" ? m.ru_does_allow() : m.ru_does_note();
	const acts = actNames(v, r.stops);
	return acts.length ? m.ru_does_stop({ acts: listed(acts, "or") }) : m.ru_does_stop_it();
}
/** What follows from what he has just pressed, and how to take it back. */
function outcome(r: RuleView, v: RulesView, just: Ending) {
	const acts = r.effect === "stop" ? actNames(v, r.stops) : [];
	const [now, back] = just === "undo" ? [m.ru_now_unsaid(), m.ru_slip()] : [acts.length ? m.ru_now_free({ acts: listed(acts) }) : m.ru_now_quiet(), r.stops.includes("ticket.create") ? m.ru_regret_tickets() : m.ru_regret()];
	return hc("div", "ru-card", para("", now), r.may.includes("restore") && para("ru-dim", back));
}
/** The whole of an entry, in the order he reads it: what it means, what he said, what it does. `acts` stands under the title on a wide window. */
export function readRule(r: Entry, v: RulesView, now: number, { just, acts, note }: { just?: Ending; acts?: Kid; note?: Kid }): Kid[] {
	const pref = r.kind === "preference", over = !live(r);
	const said = (at: number, words: string) => hc("p", "ru-when", h("time", null, when(at, now)), words), quote = (text: string) => hc("blockquote", "ru-quote", text);
	const top = hc("div", "ru-top", mark(r), h("h2", { tabindex: "-1", "data-focus": "title" }, r.means));
	if (r.odd) return [top, note, para("ru-dim", m.ru_odd_more()), r.quote && quote(r.quote)];
	const uses: [RuleUse, boolean][] = [...r.uses.declared.map((u): [RuleUse, boolean] => [u, false]), ...r.uses.checked.map((u): [RuleUse, boolean] => [u, true])].sort(([a], [b]) => a.at - b.at);
	return [
		top,
		hc("p", "ru-line", ...(over ? endedPart(r, now, just) : pref ? [m.ru_pref()] : [tag(r), h("span", null, sinceWords(r.since, now))])),
		acts, note, over && just && outcome(r, v, just),
		said(r.said.at, r.by.him && !r.about ? m.ru_wrote() : r.about ? m.ru_asked({ who: r.said.name }) : m.ru_told({ who: r.said.name })),
		r.about && para("ru-about", r.about), quote(r.quote),
		r.ended?.words && said(r.ended.at, r.ended.name ? m.ru_told({ who: r.ended.name }) : m.ru_wrote()), r.ended?.words && quote(r.ended.words),
		!over && para("", whatItDoes(r, v)),
		h("dl", null,
			fact(m.tb_scope(), scopeWords(r)), r.except.length > 0 && fact(m.ru_except(), listed(r.except)), !pref && !over && fact(m.ru_end(), ...endPart(r, now, true)),
			fact(m.ru_by(), r.by.him ? m.ru_by_him() : r.by.name), fact(m.ru_id(), hc("span", "ru-dim", r.id))),
		uses.length > 0 && hc("section", "ru-uses", h("h3", null, m.ru_used({ n: uses.length })), ...uses.map(([u, checked]) => h("div", null, h("time", null, when(u.at, now)), h("p", null, m.ru_use({ kind: u.except, what: u.what }), h("small", null, checked ? m.ru_use_checked() : u.why ? m.ru_use({ kind: u.name, what: u.why }) : u.name))))),
	];
}

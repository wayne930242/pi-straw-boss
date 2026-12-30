import type { RuleAdd, RuleChange, RuleEdit, RuleEnd, RulesView, RuleView } from "../src/contracts/rules.ts";
import { drawState, iconSlot } from "./adestate.ts";
import { h, hc, type Kid, tap } from "./dom.ts";
import { chinese, clock, endWords, listed, live } from "./ruleread.ts";
import { m } from "./sentences.ts";

// The form of the page of his rules (rules.ts): 修改 on an entry, and 自己加一條. What he writes is kept in the tab at each change, so leaving the page, a new build or an answer that never came loses none of it; only 取消 and a save that arrived drop it.
// When the entry changed elsewhere meanwhile, a field that only the other side changed takes the new value and says so; one that both changed is asked, with his own first. Nothing is saved but by his press on the button.

/** The longest line the agents are given. */
export const LINE = 80;
type Mode = "me" | "day" | "link";
interface Values { kind: RuleView["kind"]; means: string; scope: string[]; except: string[]; end: { mode: Mode; day: string }; acts: string[] }
const FIELDS = ["means", "scope", "end", "except"] as const;
type Field = (typeof FIELDS)[number];
interface Ask { mine: Values; pick: "mine" | "theirs" }

const two = (n: number) => String(n).padStart(2, "0");
const dateOf = (at: number) => ((d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`)(new Date(at));
/** The day he picks counts whole: it ends as the next one begins. */
const endOfDay = (day: string) => ((d) => new Date(d[0]!, d[1]! - 1, d[2]! + 1).getTime())(day.split("-").map(Number));
const endOf = (end: RuleEnd): Values["end"] => ("at" in end ? { mode: "day", day: dateOf(end.at - 1) } : { mode: "link" in end ? "link" : "me", day: "" });
/** A scope no project can say (a ticket, a folder, a role) stands as `=` and its words. */
const scopeKeys = ({ scope: { keys, words } }: RuleView, view: RulesView) => (words && (keys.length ? keys.some((k) => !view.scopes.some((s) => s.key === k)) : words !== m.tb_every()) ? [`=${words}`] : [...keys]);
const valuesIn = (view: RulesView, r?: RuleView): Values => (r ? { kind: r.kind, means: r.means, scope: scopeKeys(r, view), except: [...r.except], end: endOf(r.end), acts: [...r.stops] } : { kind: "rule", means: "", scope: [], except: [], end: { mode: "me", day: "" }, acts: [] });
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const part = (v: Values, f: Field) => JSON.stringify(f === "means" ? oneLine(v.means) : f === "scope" ? v.scope.toSorted() : f === "except" ? v.except.map(oneLine).filter(Boolean) : v.end);

const kept = {
	at: (run: (s: Storage) => unknown) => { try { return run(sessionStorage); } catch { return null; } }, // a browser that keeps nothing keeps it in the form alone
	read: (slot: string) => { try { return JSON.parse(String(kept.at((s) => s.getItem(slot)))) as { base?: RuleView; now: Values } | null; } catch { return null; } },
};
const slotOf = (id?: string) => `sb-rules:${id ?? "new"}`;
const keep = (slot: string, left?: { base?: RuleView; now: Values }) => void kept.at((s) => (left ? s.setItem(slot, JSON.stringify(left)) : s.removeItem(slot)));
const NAMES: Record<Field, () => string> = { means: m.ru_means, scope: m.tb_scope, end: m.ru_end, except: m.ru_except };
/** What he changed of an entry and did not save, a field's name and his words each: it stays when the entry ends, until he lets it go. */
export function leftOf(id: string, view: RulesView, now: number): [name: string, words: string][] {
	const { base, now: his } = kept.read(slotOf(id)) ?? {};
	if (!base || !his) return [];
	const words: Record<Field, () => string> = {
		means: () => his.means, scope: () => listed(his.scope.map((k) => view.scopes.find((s) => s.key === k)?.label ?? k)) || m.tb_every(), except: () => listed(his.except.map(oneLine).filter(Boolean)) || m.ru_except_none(),
		end: () => (his.end.mode === "day" && !his.end.day ? m.ru_end_day() : endWords(his.end.mode === "day" ? { at: endOfDay(his.end.day) } : { word: true }, now)),
	};
	return FIELDS.filter((x) => part(his, x) !== part(valuesIn(view, base), x)).map((x) => [NAMES[x](), words[x]()]);
}
export const letGo = (id: string) => keep(slotOf(id));

export interface FormDeps { rule?: RuleView; view: RulesView; now(): number; /** Its button, and whether it holds something, may have changed. */ changed(): void }
export function mountForm({ rule, view, now, changed }: FormDeps) {
	const valuesOf = (r?: RuleView) => valuesIn(view, r), slot = slotOf(rule?.id), left = kept.read(slot), adding = !rule;
	let base = left?.now && (adding || left.base) ? left.base : rule, f = left?.now ?? valuesOf(rule), start = valuesOf(base), open: "scope" | "end" | undefined, before = base;
	if (f.scope[0]?.[0] === "=") f.scope = start.scope;
	let asks = new Map<Field, Ask>(), fresh = new Set<Field>(), change: RuleChange | undefined, dropped = false;
	const el = hc("div", "ru-form"), means = h("textarea", { rows: "1", autocomplete: "off", "data-focus": "means", "aria-label": adding ? m.ru_what() : m.ru_means() }), count = h("small", null);
	const touched = () => adding ? Boolean(oneLine(f.means)) || JSON.stringify(f) !== JSON.stringify(valuesOf()) : FIELDS.some((x) => part(f, x) !== part(start, x));
	/** Something he did: it is kept, and the button may say otherwise now. */
	const touch = () => {
		keep(slot, touched() ? { base: asks.size ? before : base, now: f } : undefined);
		changed();
	};
	const tally = () => ((n) => ((count.textContent = `${n}/${LINE}`), count.toggleAttribute("data-over", n > LINE)))([...oneLine(f.means)].length);
	/** Its whole text shows. The sheet does it (field-sizing) where the browser can. */
	const fit = () => {
		if (CSS.supports("field-sizing", "content")) return;
		means.style.height = "";
		means.style.height = `${means.scrollHeight}px`;
	};
	means.oninput = () => ((f.means = means.value), tally(), fit(), touch());
	means.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && e.preventDefault()); // one line: Enter neither breaks it nor saves
	const labelOf = (key: string) => view.scopes.find((s) => s.key === key)?.label;
	/** While he has not changed it the server's words stand, which may say more than the projects. */
	const scopeOf = (v: Values, of = base) => (of && part(v, "scope") === part(valuesOf(of), "scope") ? of.scope.words : listed(v.scope.flatMap((k) => labelOf(k) ?? []))) || m.tb_every();
	const endValue = (v: Values, of = base): RuleEnd => (of && part(v, "end") === part(valuesOf(of), "end") ? of.end : v.end.mode === "day" && v.end.day ? { at: endOfDay(v.end.day) } : { word: true });
	const wordsOf = (x: Field, v: Values, of = base) => (x === "means" ? v.means : x === "scope" ? scopeOf(v, of) : x === "end" ? endWords(endValue(v, of), now()) : listed(v.except) || m.ru_except_none());

	const field = (name: string, note: Kid, ...kids: Kid[]) => hc("div", "ru-field", hc("div", "ru-label", h("span", null, name), note && h("small", null, note)), ...kids);
	const newest = (x: Field, other?: string) => (fresh.has(x) ? m.ru_fresh() : other);
	/** One of several (a round mark), or one to tick. */
	function pick(type: "radio" | "checkbox", group: string, text: string, on: boolean, choose: (on: boolean) => void, note?: Kid, id = `${group}:${text}`) {
		const input = Object.assign(h("input", { type, name: group, "data-focus": id }), { checked: on });
		input.addEventListener("change", () => choose(input.checked));
		return hc("label", "ru-pick", input, h("span", null, text), typeof note === "string" ? h("small", null, note) : note);
	}
	/** A box that opens to its choices, in its own place. */
	function select(which: "scope" | "end", words: string, choices: () => Kid[]) {
		const box = tap("ru-select", words);
		box.setAttribute("data-focus", which);
		box.setAttribute("aria-expanded", String(open === which));
		box.onclick = () => ((open = open === which ? undefined : which), build(which));
		return hc("div", "ru-choices", ...(open === which ? [box, ...choices()] : [box]));
	}
	const scopeField = () => field(m.tb_scope(), newest("scope"), select("scope", scopeOf(f), () => {
		const set = (keys: string[], id: string) => ((f.scope = keys), touch(), build(id));
		const was = start.scope.find((k) => k[0] === "=");
		return [pick("checkbox", "scope", m.tb_every(), !f.scope.length, () => set([], "scope:"), undefined, "scope:"),
			...view.scopes.map(({ key, label }) => pick("checkbox", "scope", label, f.scope.includes(key), (on) => set(on ? [...f.scope.filter((k) => k[0] !== "="), key] : f.scope.filter((k) => k !== key), `scope:${key}`), undefined, `scope:${key}`)),
			was && pick("checkbox", "scope", was.slice(1), f.scope.includes(was), () => set([was], "scope:="), m.ru_end_kept(), "scope:=")];
	}));
	const endField = () => field(m.ru_end(), newest("end"), select("end", f.end.mode === "day" && !f.end.day ? m.ru_end_day() : endWords(endValue(f), now()), () => {
		const set = (mode: Mode) => ((f.end = { mode, day: mode === "day" ? f.end.day || start.end.day : "" }), touch(), build(`end:${mode}`));
		const day = Object.assign(h("input", { type: "date", min: dateOf(now()), "data-focus": "day", "aria-label": m.ru_end_day() }), { value: f.end.day });
		day.addEventListener("change", () => ((f.end = { mode: "day", day: day.value }), touch()));
		return [pick("radio", "end", m.ru_end_me(), f.end.mode === "me", () => set("me"), m.ru_end_week(), "end:me"), pick("radio", "end", m.ru_end_day(), f.end.mode === "day", () => set("day"), f.end.mode === "day" ? day : undefined, "end:day"),
			base && "link" in base.end && pick("radio", "end", endWords(base.end, now()), f.end.mode === "link", () => set("link"), m.ru_end_kept(), "end:link")];
	}));
	function exceptField() {
		const rows = f.except.map((text, i) => {
			const drop = tap("ru-x", "×"), own = !base?.except.includes(text);
			drop.setAttribute("aria-label", m.ru_except_drop({ text }));
			drop.onclick = () => ((f.except = f.except.filter((_, k) => k !== i)), touch(), build("except"));
			const box = own && Object.assign(h("input", { type: "text", autocomplete: "off", "data-focus": `except:${i}`, "aria-label": m.ru_except() }), { value: text });
			if (box) box.oninput = () => ((f.except[i] = box.value), touch());
			return hc("div", "ru-ex", box || h("span", null, text), drop);
		});
		const add = tap("ru-plus", m.ru_except_add());
		add.setAttribute("data-focus", "except");
		add.onclick = () => (f.except.push(""), build(`except:${f.except.length - 1}`));
		return adding && !rows.length ? add : field(m.ru_except(), newest("except"), ...rows, add);
	}
	function actsField() {
		const groups = [...new Set(view.stoppable.map((s) => s.group))];
		return field(m.ru_acts(), m.ru_acts_none(), ...groups.flatMap((g) => [groups.length > 1 && h("small", null, g), hc("div", "ru-pair", ...view.stoppable.filter((s) => s.group === g).map(({ act, label }) => pick("checkbox", "acts", label, f.acts.includes(act), (on) => ((f.acts = on ? [...f.acts, act] : f.acts.filter((a) => a !== act)), touch()), undefined, `act:${act}`)))]));
	}
	/** Who changed it meanwhile, as far as the server says. */
	const how = (c: RuleChange) => ((time) => (c.how === "said" ? m.ru_how_said({ time, who: c.name || "agent", words: c.words ?? "" }) : { page: m.ru_how_page, phone: m.ru_how_phone, command: m.ru_how_command, sb: m.ru_how_sb }[c.how]?.({ time })))(clock(c.at));
	function card() {
		const pill = hc("b", "ade-is"), ico = iconSlot();
		pill.setAttribute("data-look", "solid");
		pill.append(ico, m.ru_choose());
		drawState(pill, ico, "need");
		return hc("section", "ru-ask", h("header", null, pill, h("small", null, m.ru_unsaved())), h("h3", null, m.ru_both()), h("p", null, [change && how(change), m.ru_which()].filter(Boolean).join(chinese() ? "" : " ")),
			...[...asks].map(([x, a]) => {
				const choose = (which: Ask["pick"]) => () => ((a.pick = which), put(x, which === "mine" ? a.mine : valuesOf(base)), touch());
				return h("div", { role: "radiogroup", "aria-label": NAMES[x]() }, asks.size > 1 && h("small", null, NAMES[x]()),
					pick("radio", `ask-${x}`, wordsOf(x, a.mine), a.pick === "mine", choose("mine"), m.ru_mine(), `ask-${x}:mine`), pick("radio", `ask-${x}`, wordsOf(x, valuesOf(base)), a.pick === "theirs", choose("theirs"), m.ru_theirs(), `ask-${x}:theirs`));
			}));
	}
	const put = (x: Field, from: Values) => void (f = { ...f, [x]: structuredClone(from[x]) });
	function build(focus?: string) {
		const rule = f.kind === "rule", shown = (x: Field) => !asks.has(x);
		means.value = f.means;
		tally();
		const line = hc("div", "ru-box", means, count);
		const kinds = () => hc("div", "ru-pair", ...(["rule", "preference"] as const).map((kind) => pick("radio", "kind", kind === "rule" ? m.ru_rule() : m.ru_pref(), f.kind === kind, () => ((f.kind = kind), touch(), build(`kind:${kind}`)), kind === "rule" ? m.ru_rule_note() : m.ru_pref_note(), `kind:${kind}`)));
		el.replaceChildren(...([
			asks.size > 0 && card(),
			base && !asks.size && field(m.ru_quote(), m.ru_quote_note(), hc("blockquote", "ru-quote", base.quote)),
			shown("means") && (adding ? field(m.ru_what(), null, line) : field(m.ru_means(), newest("means", m.ru_means_note()), line)),
			adding && kinds(), shown("scope") && scopeField(), rule && shown("end") && endField(), rule && adding && view.stoppable.length > 0 && actsField(), rule && shown("except") && exceptField(),
		] as Kid[]).filter((x): x is Node => Boolean(x)));
		if (focus) [...el.querySelectorAll<HTMLElement>("[data-focus]")].find((x) => x.dataset.focus === focus)?.focus();
	}
	build();
	return {
		el, touched, fit, id: rule?.id,
		/** Its button in words. */
		go: () => (adding ? m.ru_add_go() : !asks.size ? m.ru_save() : asks.size === 1 && asks.has("means") ? m.ru_save_line() : m.ru_save_pick()),
		title: () => (adding ? m.ru_add() : f.kind === "rule" ? m.ru_edit_rule() : m.ru_edit_pref()),
		line: () => oneLine(f.means),
		/** What is missing before it can go, in words, and where. */
		wrong(): [words: string, focus: string] | undefined {
			const n = [...oneLine(f.means)].length, { mode, day } = f.end;
			if (!n || n > LINE) return [n ? m.ru_long() : m.ru_blank(), "means"];
			if (f.kind === "rule" && mode === "day" && part(f, "end") !== part(start, "end") && (!day || endOfDay(day) <= now())) return (open = "end"), build(), [day ? m.ru_day_over() : m.ru_day_none(), "day"];
		},
		/** What goes to the server: of an entry only what he changed, against the one he saw. */
		body(): RuleAdd | (RuleEdit & { rev: number }) {
			const rule = f.kind === "rule", all: Required<RuleEdit> = { means: oneLine(f.means), scope: f.scope, except: f.except.map(oneLine).filter(Boolean), end: endValue(f) };
			if (!base) return { kind: f.kind, ...all, ...(rule ? { acts: f.acts } : { acts: [], except: [], end: { word: true } }) };
			return { rev: base.rev, ...Object.fromEntries(FIELDS.filter((x) => part(f, x) !== part(start, x)).map((x) => [x, all[x]])) };
		},
		/** What a save takes along: whether he has written on since, and whether an entry says what was sent (a save whose answer was lost). */
		mark() {
			const [sent, from] = [structuredClone(f), start];
			return { same: () => dropped || JSON.stringify(sent) === JSON.stringify(f), done: (r: RuleView) => FIELDS.every((x) => part(sent, x) === part(from, x) || part(sent, x) === part(valuesOf(r), x)) };
		},
		/** It was saved while he wrote on: his words now stand against the entry as it came back. The line he writes in is left alone. */
		rebase(r: RuleView) {
			const theirs = valuesOf(r), old = FIELDS.filter((x) => part(f, x) === part(start, x) && part(theirs, x) !== part(f, x));
			for (const x of old) put(x, theirs);
			[base, start, asks] = [r, theirs, new Map()];
			touch();
			if (old.length) build();
		},
		/** The entry he added is there, and he wrote on: that goes on as a change to it. */
		moveTo: (r: RuleView) => (keep(slotOf(r.id), { base: r, now: f }), keep(slot)),
		/** The entry changed elsewhere: what is there now becomes what his changes stand against. False when it has ended, and takes no change. */
		merge(r: RuleView, c?: RuleChange): boolean {
			if (!live(r)) return false;
			const theirs = valuesOf(r), mine = f, was = start;
			before = base;
			[asks, fresh, change] = [new Map(), new Set(), c ?? r.changed];
			for (const x of FIELDS) {
				if (part(theirs, x) === part(was, x)) continue;
				if (part(mine, x) === part(was, x)) (put(x, theirs), fresh.add(x));
				else if (part(mine, x) !== part(theirs, x)) asks.set(x, { mine: structuredClone(mine), pick: "mine" });
			}
			[base, start, open] = [r, theirs, undefined];
			touch();
			build(asks.size ? `ask-${[...asks.keys()][0]}:mine` : undefined);
			return true;
		},
		asking: () => asks.size > 0,
		/** His words go, for good: a late answer to this form's save writes nothing, nor clears what a later form put there. */
		drop: () => void (dropped || keep(slot), (dropped = true)),
	};
}
export type Form = ReturnType<typeof mountForm>;

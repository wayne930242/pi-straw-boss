import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import { rulesOf } from "./css-rules.ts";
import type { RulesCount, RulesView, RuleView } from "../src/contracts/rules.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { popped } from "../gui/backstack.ts";
import { countOf, demoRulesView, type Reply, rulesFromUrl, rulesServer, type RulesState } from "../gui/demo-rules.ts";
import { m } from "../gui/paraglide/messages.js";
import { mountRules } from "../gui/rules.ts";
import { formatRoute, type Route } from "../gui/router.ts";
import { fold } from "../gui/psheet.ts";

// The page of his rules and preferences (gui/rules.ts, ruleread.ts, ruleform.ts) and the way into it (ruledoor.ts), in ADE's page over the demo's server (gui/demo-rules.ts): docs/specs/2026-12-24-ade.md §4, "Rules and preferences".
sessionGlobals();
const kept = new Map<string, string>(), START = new Date(2026, 11, 29, 17, 20).getTime();
Object.assign(globalThis, {
	sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
	getSelection: () => null,
});
const root = Object.assign(new El("html"), {});
Object.assign(page, { documentElement: root });
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
type Width = "wide" | "compact" | "phone";
type Call = { path: string; body?: Record<string, unknown> };

/** ADE with the page's own loader. `reply` stands before the demo's server: what it answers goes out in its place, `null` never comes. */
async function world(t: TestContext, { state = "list", width = "wide", open = true, server = rulesServer(state, () => at.now) }: { state?: RulesState; width?: Width; open?: boolean; server?: ReturnType<typeof rulesServer> } = {}) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	kept.clear();
	root.dataset.mode = "ade";
	const turned = new Set<() => void>(), w = { width }, listeners = { addEventListener: (_: string, f: () => void) => turned.add(f), removeEventListener: (_: string, f: () => void) => turned.delete(f) };
	Object.assign(globalThis, { matchMedia: (q: string) => ({ get matches() { return w.width === "phone" ? /max-width/.test(q) : w.width === "compact" && /839px/.test(q); }, ...listeners }) });
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), calls: Call[] = [], store = new Map<string, string>();
	page.body.replaceChildren(shell);
	page.focused = undefined;
	shell.append(stage);
	const unit = { id: "billing", key: "billing", control: true, name: "billing", role: "main", mark: "idle", subs: [] } as never;
	const net: Net = { bases: [{ id: "harbor", label: "Harbor API", mark: "idle", tower: null, tabs: [{ id: "t", label: "t", units: [unit] }], outposts: [], outside: [] }], rules: countOf(server.view) };
	const it = { reply: undefined as ((c: Call) => Reply | null | undefined) | undefined, route: { view: "agent", agent: "billing" } as Route };
	const ask = async (path: string, body?: Record<string, unknown>) => {
		const call = { path, ...(body && { body: structuredClone(body) }) };
		calls.push(call);
		const own = it.reply?.(call), got = own === undefined ? server.answer(path.split("/").map(decodeURIComponent).join("/"), body) : (own ?? undefined);
		if (!got) throw new TypeError("no answer");
		return { ok: got.status < 400, ...got };
	};
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: (r) => ((it.route = r), draw()),
		embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => at.now, loadRules: async () => (deps) => mountRules({ ...deps, now: () => at.now, ask }),
	});
	const draw = (on = true) => ade.draw(on, net, it.route, { view: "session", ws: "harbor", key: "billing" });
	draw();
	await tick();
	t.after(() => draw(false));
	const all = (s: string) => page.body.querySelectorAll(s), part = (s: string) => { const el = page.body.querySelector(s); assert.ok(el, `Missing ${s}`); return el; };
	const texts = (s: string) => all(s).map((x) => x.textContent), text = (s: string) => part(s).textContent;
	/** What he can press now, by its words: not what stands in a hidden place. */
	const buttons = () => all("button").filter((b) => b.closest(".ru-page") && !hiddenIn(b)).map((b) => b.textContent);
	const press = async (words: string) => {
		const b = all("button").filter((x) => x.closest(".ru-page") && !hiddenIn(x) && (x.textContent === words || x.getAttribute("aria-label") === words))[0];
		assert.ok(b, `no button «${words}» among ${buttons().join(" | ")}`);
		at.now += 600; // he reads what stands there before he presses it
		b.focus();
		b.click();
		await tick();
	};
	/** A second press at once: on the button that stands last at the foot by then, or on the one that has the focus. */
	const again = async (where: "foot" | "focus" = "foot") => { const b = where === "foot" ? part(".ru-foot").children.at(-1) : (page.focused as El); if (b?.tagName.toLowerCase() === "button") (b.focus(), b.click()); await tick(); };
	const row = (id: string) => part(`[data-rule="${id}"]`), read = async (id: string) => { row(id).click(); await tick(); };
	const opened = async () => { part(".ade-rule").click(); await tick(); };
	if (open) await opened();
	const world = { ...w, it, ade, net, shell, server, calls, draw, all, part, texts, text, buttons, press, again, row, read, opened,
		acts: () => calls.filter((c) => c.body), rule: (id: string) => server.view.rules.find((r) => r.id === id)!,
		pick: (focus: string, on = true) => { const input = part(`[data-focus="${focus}"]`); Object.assign(input, { checked: on }); input.bubble("change"); },
		later: async (ms: number) => { at.now += ms; t.mock.timers.tick(ms); await tick(); },
		turn: (to: Width) => { w.width = to; for (const f of [...turned]) f(); },
	};
	return world;
}
const at = { now: START };
const says = (words: string) => new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const hiddenIn = (el: El) => { for (let x: El | undefined = el; x; x = x.parent) if (x.hidden || x.hasAttribute("hidden")) return true; return false; };
const inForce = (v: RulesView, kind: RuleView["kind"]) => v.rules.filter((r) => r.kind === kind && r.state === "in-force").length;
const GROUP = ".ru-group h3 small";
test.beforeEach(() => void (at.now = START));

// ---------- one press, one act ----------
for (const [name, id, words, sent] of [["儲存", "R12", m.ru_edit, ["rules/R12/edit"]], ["解除", "R12", m.ru_lift, ["rules/R12/lift"]], ["刪掉紀錄", "R11", m.ru_purge, []]] as const) test(`${name} pressed twice at once does one act: the button that takes its place is deaf for a moment, then it works`, async (t) => {
	const w = await world(t, { width: "phone" });
	if (id === "R11") w.part(".ru-turn").click();
	await w.read(id);
	await w.press(words());
	if (name === "儲存") (w.part(".ru-box textarea").type("Mine"), await w.press(m.ru_save()));
	await w.again();
	await w.again();
	assert.deepEqual(w.acts().map((c) => c.path), sent);
	const last = w.part(".ru-foot").children.at(-1)!.textContent;
	await w.press(last);
	assert.equal(w.acts().length + w.all(".ru-form").length, sent.length + 1, `«${last}» works again`);
});
test("Enter held on 解除 lifts and no more: the focus goes to the title, not to 恢復, also when the entry ended elsewhere", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_lift());
	assert.equal(page.focused!.getAttribute("data-focus"), "title");
	let stopped = false;
	w.part(".ru-page").bubble("keydown", { key: "Enter", repeat: true, preventDefault: () => (stopped = true) });
	assert.equal(stopped, true);
	await w.read("R14");
	w.all(".ru-btn").find((b) => b.textContent === m.ru_lift())!.focus();
	Object.assign(w.rule("R14"), { rev: 9, state: "lifted", ended: { at: at.now }, may: ["delete", "restore"] });
	w.server.view.rev++;
	await w.later(10_000);
	assert.equal(page.focused!.getAttribute("data-focus"), "title");
});
test("a snapshot that stops counting rules while the page is open shuts it and is drawn", async (t) => {
	const w = await world(t), rules = w.net.rules;
	delete w.net.rules;
	w.draw();
	assert.deepEqual([w.all(".ru-page").length, w.all(".ade-rule").length], [0, 0]);
	w.net.rules = rules;
});
test("a visit that could not read the list leaves the number of new ones", async (t) => {
	const w = await world(t, { state: "unread" });
	w.ade.escape();
	assert.equal(w.text(".ade-rule"), `${m.ru_short()}1`);
});

// ---------- the way in ----------
test("規定 is first in the list's foot while the snapshot counts rules; an older server's shows none", async (t) => {
	const w = await world(t, { open: false }), foot = () => w.part(".ade-list").children.filter((x) => x.classes.has("ade-set")).map((x) => x.className);
	assert.equal(foot()[0], "ade-set ade-tools ade-item ade-rule");
	assert.equal(w.part(".ade-rule").nextElementSibling!.className, "ade-set ade-tools");
	delete w.net.rules;
	w.draw();
	assert.equal(foot()[0], "ade-set ade-tools");
});
test("its number is of the new ones alone, none at 0; it goes as he opens the page, and stands in neither 要你處理 nor the phone's bar", async (t) => {
	const w = await world(t, { open: false }), rule = () => w.part(".ade-rule");
	assert.equal(rule().textContent, `${m.ru_short()}1`);
	assert.equal(rule().querySelectorAll(".ade-needs-count").length, 1);
	assert.equal(w.part(".ade-needs").textContent.includes(m.ru_short()), false);
	await w.opened();
	assert.equal(rule().textContent, m.ru_short());
	assert.equal(rule().getAttribute("aria-current"), "page");
	w.net.rules = { rev: 41, inForce: 3, unseen: 0 } satisfies RulesCount;
	w.draw();
	assert.equal(rule().textContent, m.ru_short());
	const css = readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8");
	assert.ok(rulesOf(css).filter((r) => /data-act="more"\]::after/.test(r.selector)).every((r) => !/ade-rule/.test(r.selector)), "no dot on 更多");
});
test("on a phone it is 規定和偏好 in 更多, after the button for a new agent, its number in words beside it", async (t) => {
	const w = await world(t, { width: "phone", open: false }), acts = w.part(".ade-acts").children;
	assert.equal(acts[0]!.textContent, m.ade_new());
	assert.equal(acts[1], w.part(".ade-rule"));
	assert.equal(acts[1]!.textContent, m.ru_title() + m.ru_unseen({ n: 1 }));
});
test("a page that could not be loaded says so on its button, and a second press loads it", async (t) => {
	const w = await world(t, { open: false }), shell = w.shell;
	let tries = 0;
	const { ruleDoor } = await import("../gui/ruledoor.ts");
	const door = ruleDoor(async () => { if (!tries++) throw new Error("gone"); return (deps) => mountRules({ ...deps, ask: async () => ({ ok: false, status: 500, body: {} }) }); }, (el) => shell.append(el as never), () => {});
	const tools = new El("button");
	shell.append(tools);
	door.draw({ rev: 1, inForce: 0, unseen: 0 }, tools as never);
	(door.el as unknown as El).click();
	await tick();
	assert.match(door.el.textContent!, says(m.ade_retry()));
	(door.el as unknown as El).click();
	await tick();
	assert.ok(door.page());
	door.page()!.leave();
});

// ---------- the list and an entry ----------
test("the list has the rules and the preferences in force, the new ones first, then the newest; what ended is folded", async (t) => {
	const w = await world(t, { width: "phone" });
	assert.deepEqual(w.all(".ru-row").map((x) => x.dataset.rule), ["R16", "R12", "R14", "R13", "R9", "R17", "R3", "R2"]);
	assert.deepEqual(w.texts(GROUP), ["5", "3"]);
	assert.equal(w.text(".ru-turn"), `${m.ru_ended()}3`);
	w.part(".ru-turn").click();
	assert.deepEqual(w.all(".ru-past .ru-row").map((x) => x.dataset.rule), ["R11", "R10", "R8"]);
	assert.equal(w.row("R12").querySelector(".ru-tag")!.textContent, m.ru_stops());
	assert.equal(w.row("R9").querySelector(".ru-tag"), null, "only what sb stops has the pill");
	assert.match(w.row("R9").textContent, says(m.ru_allows()));
	assert.match(w.row("R16").textContent, says(m.ru_notes()));
	assert.equal(w.row("R16").querySelector(".ru-word")!.textContent, m.ru_new());
	assert.match(w.row("R13").textContent, says(m.ru_end_at({ day: "12/31" })), "an end at midnight closes the day before");
});
test("the mark of a new one is the ring round a single sign, as in Chinese", async () => {
	const { mark } = await import("../gui/ruleread.ts"), classes = (said: string) => (mark({ unseen: true } as RuleView, said) as unknown as El).className;
	assert.deepEqual([classes("新"), classes("New")], ["ade-needs-count ru-new", "ru-word"]);
});
test("an entry shows his words whole, what he answered, what it does, its facts and each exception used", async (t) => {
	const w = await world(t), r = w.rule("R12");
	await w.read("R12");
	const whole = w.text(".ru-read");
	for (const words of [r.means, r.quote, r.about!, r.scope.words, "R12", r.uses.declared[0]!.what, r.uses.checked[0]!.what, m.ru_use_checked(), m.ru_used({ n: 2 }), ...r.except]) assert.ok(whole.includes(words), words);
	assert.equal(w.text(".ru-quote"), r.quote);
	assert.equal(w.part(".ru-read").querySelectorAll("textarea").length + w.part(".ru-read").querySelectorAll("input").length, 0);
	assert.doesNotMatch(whole, /ticket\.create|work\.start|in-force/, "no name of the server's own");
	assert.equal(w.row("R12").getAttribute("aria-current"), "true");
});
test("what the server sends goes in as text", async (t) => {
	const server = rulesServer("list", () => at.now), html = "<img src=x onerror=alert(1)>";
	Object.assign(server.view.rules.find((r) => r.id === "R14")!, { means: html, quote: html, about: html, except: [html] });
	const w = await world(t, { server });
	await w.read("R14");
	assert.equal(w.text(".ru-top h2"), html);
	assert.equal(w.text(".ru-quote"), html);
	assert.equal(w.part(".ru-page").querySelectorAll("img").length, 0);
});

// ---------- his acts ----------
test("解除 sends that entry's act once with its rev; the row stays in its place, the count drops at once, and 恢復 brings it back", async (t) => {
	const w = await world(t, { width: "phone" }), order = w.all(".ru-row").map((x) => x.dataset.rule), n = inForce(w.server.view, "rule");
	await w.read("R12");
	await w.press(m.ru_lift());
	assert.deepEqual(w.acts(), [{ path: "rules/R12/lift", body: { rev: 1 } }]);
	assert.match(w.text(".ru-read"), says(m.ru_lifted()));
	assert.match(w.text(".ru-read .ru-card"), says(m.ru_regret_tickets()));
	assert.deepEqual(w.buttons().filter((x) => ([m.ru_restore(), m.ru_purge(), m.ru_lift(), m.ru_edit()] as string[]).includes(x)), [m.ru_restore()]);
	await w.press(m.ru_all());
	assert.deepEqual(w.all(".ru-row").map((x) => x.dataset.rule), order);
	assert.equal(w.texts(GROUP)[0], String(n - 1));
	assert.equal(w.text(".ru-turn"), `${m.ru_ended()}3`, "it counts what it opens to");
	assert.ok(w.row("R12").hasAttribute("data-over"));
	await w.read("R12");
	await w.press(m.ru_restore());
	assert.deepEqual(w.acts().at(-1), { path: "rules/R12/restore", body: { rev: 2 } });
	assert.equal(w.rule("R12").state, "in-force");
	assert.ok(w.buttons().includes(m.ru_lift()));
	assert.equal(w.row("R12").hasAttribute("data-over"), false);
});
test("我沒說過 sends undo, and is not there for one he added himself", async (t) => {
	const w = await world(t);
	await w.read("R16");
	await w.press(m.ru_unsay());
	assert.deepEqual(w.acts(), [{ path: "rules/R16/undo", body: { rev: 1 } }]);
	assert.match(w.text(".ru-read"), says(m.ru_now_unsaid()));
	await w.read("R2");
	assert.ok(!w.buttons().includes(m.ru_unsay()));
});
test("刪除 on a preference sends lift, so it can be brought back", async (t) => {
	const w = await world(t);
	await w.read("R3");
	assert.ok(!w.buttons().includes(m.ru_lift()));
	await w.press(m.ru_drop());
	assert.deepEqual(w.acts(), [{ path: "rules/R3/lift", body: { rev: 1 } }]);
	assert.match(w.row("R3").textContent, says(m.ru_deleted()));
	assert.ok(w.buttons().includes(m.ru_restore()));
});
test("刪掉紀錄 asks first: 不刪 sends nothing, 刪掉 sends delete, and the row stays until he leaves", async (t) => {
	const w = await world(t);
	w.part(".ru-turn").click();
	await w.read("R11");
	await w.press(m.ru_purge());
	assert.match(w.text(".ru-acts"), says(m.ru_purge_ask()));
	await w.press(m.ru_purge_no());
	assert.deepEqual(w.acts(), []);
	await w.press(m.ru_purge());
	await w.press(m.ru_purge_yes());
	assert.deepEqual(w.acts(), [{ path: "rules/R11/delete", body: { rev: 1 } }]);
	assert.match(w.row("R11").textContent, says(m.ru_deleted()));
	assert.match(w.text(".ru-read"), says(m.ru_is_deleted()));
	await w.later(10_000);
	assert.ok(w.row("R11"));
	await w.press(m.tb_back());
	await w.opened();
	w.part(".ru-turn").click();
	assert.equal(w.all('[data-rule="R11"]').length, 0);
});
test("an act the server does not offer is left out, for each act and for 自己加一條", async (t) => {
	const w = await world(t, { state: "look" });
	for (const id of ["R16", "R12", "R3"]) {
		await w.read(id);
		for (const words of [m.ru_unsay(), m.ru_edit(), m.ru_lift(), m.ru_drop(), m.ru_add()]) assert.ok(!w.buttons().includes(words), `${id} ${words}`);
	}
});
test("恢復 that clashes names the other rule and leads to it; nothing changes", async (t) => {
	const w = await world(t);
	w.part(".ru-turn").click();
	await w.read("R8");
	await w.press(m.ru_restore());
	assert.equal(w.rule("R8").state, "lifted");
	assert.match(w.text(".ru-note"), /R12/);
	assert.equal(w.part(".ru-note").getAttribute("role"), "alert");
	await w.press(m.ru_clash_see());
	assert.equal(w.text(".ru-top h2"), w.rule("R12").means);
});
test("an act on an entry that changed elsewhere does nothing: the newest is shown, and he presses again", async (t) => {
	const w = await world(t, { state: "changed" });
	await w.read("R12");
	await w.press(m.ru_lift());
	assert.equal(w.rule("R12").state, "in-force");
	assert.match(w.text(".ru-note"), says(m.ru_moved()));
	assert.equal(w.text(".ru-top h2"), w.rule("R12").means);
	assert.equal(w.acts().length, 1);
	await w.press(m.ru_lift());
	assert.deepEqual(w.acts().at(-1), { path: "rules/R12/lift", body: { rev: 2 } });
	assert.equal(w.rule("R12").state, "lifted");
});
test("a refusal is told in words, with sb's own reason small beneath; 403 and 404 have words of their own", async (t) => {
	const w = await world(t, { state: "refused" });
	await w.read("R12");
	await w.press(m.ru_lift());
	assert.match(w.text(".ru-note"), says(m.ru_refused()));
	assert.match(w.text(".ru-note small"), /EACCES/);
	for (const [status, words] of [[403, m.ru_not_here()], [404, m.ru_gone()]] as const) {
		w.it.reply = (c) => (c.body ? { status, body: { reason: "raw words" } } : undefined);
		await w.press(m.ru_lift());
		assert.equal(w.text(".ru-note"), words);
	}
});
test("an answer that never came claims nothing; the next read tells whether it was done, and nothing is sent again", async (t) => {
	for (const done of [true, false]) await t.test(done ? "it was done" : "it was not", async (t) => {
		const w = await world(t);
		await w.read("R12");
		w.it.reply = (c) => ((c.body && done ? w.server.answer(c.path, c.body) : undefined), null);
		await w.press(m.ru_lift());
		assert.match(w.text(".ru-note"), says(m.ru_no_reply()));
		assert.doesNotMatch(w.text(".ru-line"), says(m.ru_lifted()));
		assert.equal(w.row("R12").hasAttribute("data-over"), false);
		w.it.reply = undefined;
		await w.later(10_000);
		assert.equal(w.acts().length, 1);
		if (done) assert.match(w.text(".ru-read"), says(m.ru_lifted()));
		else {
			assert.equal(w.text(".ru-note"), m.ru_not_done());
			assert.ok(w.buttons().includes(m.ru_lift()));
		}
	});
});
test("a second press while the first is under way sends nothing", async (t) => {
	const w = await world(t);
	await w.read("R12");
	const lift = w.all(".ru-btn").find((b) => b.textContent === m.ru_lift())!;
	at.now += 600;
	lift.click();
	lift.click();
	w.all(".ru-btn").find((b) => b.textContent === m.ru_lift())!.click();
	await tick();
	assert.equal(w.acts().length, 1);
});

// ---------- the form ----------
const line = (w: Awaited<ReturnType<typeof world>>) => w.part(".ru-box textarea");
test("修改 sends only what he changed, with the rev he saw; his words are shown and cannot be changed", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	assert.equal(line(w).value, w.rule("R12").means);
	assert.equal(w.text(".ru-form .ru-quote"), w.rule("R12").quote);
	assert.equal(w.part(".ru-form").querySelectorAll("textarea").length, 1);
	line(w).type("Only urgent tickets");
	await w.press(m.ru_save());
	assert.deepEqual(w.acts(), [{ path: "rules/R12/edit", body: { rev: 1, means: "Only urgent tickets" } }]);
	assert.equal(w.text(".ru-top h2"), "Only urgent tickets");
	assert.equal(kept.size, 0);
});
test("the picker ticks the projects the board shows; the server's ready words stand until he changes them", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	const box = w.part('[data-focus="scope"]');
	assert.equal(box.textContent, w.rule("R12").scope.words);
	box.click();
	assert.deepEqual(w.all('input[name="scope"]').map((x) => x.dataset.focus), ["scope:", ...w.server.view.scopes.map((s) => `scope:${s.key}`)]);
	w.pick("scope:web", false);
	w.pick("scope:canal");
	assert.equal(w.text('[data-focus="scope"]'), "Harbor API, Canal Site");
	await w.press(m.ru_save());
	assert.deepEqual(w.acts()[0]!.body, { rev: 1, scope: ["harbor", "canal"] });
});
test("the end: until he lifts it, a day that counts whole, or as it is; no other thing to wait for", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	w.part('[data-focus="end"]').click();
	assert.deepEqual(w.all('input[name="end"]').map((x) => x.dataset.focus), ["end:me", "end:day", "end:link"]);
	w.pick("end:day");
	await w.press(m.ru_save());
	assert.equal(w.text(".ru-note"), m.ru_day_none());
	assert.equal(w.acts().length, 0);
	const day = w.part('[data-focus="day"]');
	day.value = "2026-12-31";
	day.bubble("change");
	await w.press(m.ru_save());
	assert.deepEqual(w.acts()[0]!.body, { rev: 1, end: { at: new Date(2027, 0, 1).getTime() } });
});
test("an exception can be added and taken off; one that was there is not rewritten", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	assert.equal(w.all(".ru-ex input").length, 0);
	await w.press(m.ru_except_drop({ text: w.rule("R12").except[1]! }));
	await w.press(m.ru_except_add());
	w.part(".ru-ex input").type("The boss asks");
	const [first, , last] = w.rule("R12").except;
	await w.press(m.ru_save());
	assert.deepEqual(w.acts()[0]!.body, { rev: 1, except: [first, last, "The boss asks"] });
});
test("Enter in the line neither saves nor breaks it, and more than 80 characters are not sent", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	let stopped = 0;
	line(w).bubble("keydown", { key: "Enter", preventDefault: () => stopped++ });
	assert.deepEqual([stopped, w.acts().length], [1, 0]);
	line(w).type("字".repeat(81));
	await w.press(m.ru_save());
	assert.equal(w.text(".ru-note"), m.ru_long());
	line(w).type(" ");
	await w.press(m.ru_save());
	assert.equal(w.text(".ru-note"), m.ru_blank());
	assert.equal(w.acts().length, 0);
	line(w).type("字".repeat(80));
	await w.press(m.ru_save());
	assert.equal(w.acts().length, 1);
});
test("both changed the line: he picks, his own first, and the pick is saved against the newest", async (t) => {
	for (const mine of [true, false]) await t.test(mine ? "his" : "the stored one", async (t) => {
		const w = await world(t, { state: "changed" });
		await w.read("R12");
		await w.press(m.ru_edit());
		line(w).type("Mine");
		await w.press(m.ru_save());
		const theirs = w.rule("R12").means, asked = w.part(".ru-ask");
		assert.match(asked.textContent, says(m.ru_both()));
		assert.ok(asked.textContent.includes(w.rule("R12").changed!.words!), "it says who changed it, and by which words");
		const [first, second] = asked.querySelectorAll("input") as (El & { checked: boolean })[];
		assert.deepEqual([first!.checked, second!.checked], [true, false]);
		assert.ok(asked.querySelectorAll(".ru-pick")[0]!.textContent.startsWith("Mine") && asked.querySelectorAll(".ru-pick")[1]!.textContent.startsWith(theirs));
		if (!mine) w.pick("ask-means:theirs");
		await w.press(m.ru_save_line());
		if (mine) assert.deepEqual(w.acts().at(-1), { path: "rules/R12/edit", body: { rev: 2, means: "Mine" } });
		assert.equal(w.rule("R12").means, mine ? "Mine" : theirs);
		assert.equal(w.all(".ru-ask").length, 0);
	});
});
test("a field only the other side changed takes the new value and says so; what he typed stays, and he saves once more", async (t) => {
	const w = await world(t, { state: "changed" });
	await w.read("R12");
	await w.press(m.ru_edit());
	await w.press(m.ru_except_add());
	w.part(".ru-ex input").type("Mine too");
	await w.press(m.ru_save());
	assert.equal(line(w).value, w.rule("R12").means);
	assert.match(w.text(".ru-form"), says(m.ru_fresh()));
	assert.equal(w.part(".ru-ex input").value, "Mine too");
	assert.equal(w.text(".ru-note"), m.ru_merged());
	await w.press(m.ru_save());
	assert.deepEqual(Object.keys(w.acts().at(-1)!.body!), ["rev", "except"]);
	assert.equal(w.rule("R12").except.at(-1), "Mine too");
});
test("what he wrote outlives a refusal, a lost answer, the page and an entry that ended", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	w.it.reply = (c) => (c.body ? { status: 400, body: {} } : undefined);
	await w.press(m.ru_save());
	assert.equal(line(w).value, "Mine");
	w.it.reply = () => null;
	await w.press(m.ru_save());
	assert.equal(line(w).value, "Mine");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(w.text(".ru-note"), m.ru_not_done());
	w.ade.escape();
	w.ade.escape();
	assert.equal(w.all(".ru-page").length, 0);
	await w.opened();
	await w.read("R12");
	await w.press(m.ru_edit());
	assert.equal(line(w).value, "Mine", "kept in the tab");
	w.server.answer("rules/R12/lift", { rev: 1 });
	await w.press(m.ru_save());
	assert.equal(w.all(".ru-form").length, 0);
	assert.match(w.text(".ru-note"), says(m.ru_over()));
	assert.match(w.text(".ru-note"), /Mine/);
	await w.read("R14");
	assert.equal(w.all(".ru-note").length, 0);
	await w.read("R12");
	assert.match(w.text(".ru-note"), /Mine/, "it stays until he lets it go");
	await w.press(m.ru_over_drop());
	assert.equal(w.all(".ru-note").length, 0);
});
test("an entry that ended while he changed it shows every field he changed, not the line he left alone", async (t) => {
	const w = await world(t), means = w.rule("R12").means;
	await w.read("R12");
	await w.press(m.ru_edit());
	w.part(".ru-plus").click();
	w.part('[data-focus="except:3"]').type("My own exception");
	w.server.answer("rules/R12/lift", { rev: 1 });
	await w.press(m.ru_save());
	assert.match(w.text(".ru-note"), /My own exception/);
	assert.doesNotMatch(w.text(".ru-note"), says(means));
});
/** The answer to the next act waits until it is let go. */
const slow = (w: Awaited<ReturnType<typeof world>>) => {
	const real = w.server.answer.bind(w.server);
	return (then: () => void) => void (w.it.reply = (c) => { if (!c.body) return undefined; const got = real(c.path, c.body); then(); w.it.reply = undefined; return got; });
};
test("what he types while a save is under way stays in the open form, on the entry as it came back", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	slow(w)(() => line(w).type("Mine and more"));
	await w.press(m.ru_save());
	assert.deepEqual([w.rule("R12").means, line(w).value, w.text(".ru-note")], ["Mine", "Mine and more", m.ru_saved_on()]);
	await w.press(m.ru_save());
	assert.deepEqual(w.acts().at(-1)!.body, { rev: w.rule("R12").rev - 1, means: "Mine and more" });
	assert.equal(w.all(".ru-form").length, 0);
});
test("what he types while a new one is being added goes on as a change to it: there is one entry", async (t) => {
	const w = await world(t), n = w.server.view.rules.length;
	await w.press(m.ru_add());
	line(w).type("Mine");
	slow(w)(() => line(w).type("Mine and more"));
	await w.press(m.ru_add_go());
	assert.equal(line(w).value, "Mine and more");
	await w.press(m.ru_save());
	assert.deepEqual([w.server.view.rules.length, w.acts().map((c) => c.path.split("/").length), w.acts().at(-1)!.body!.means], [n + 1, [1, 3], "Mine and more"]);
});
test("a lost save that did arrive is told as done, though he has typed on", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	w.it.reply = (c) => ((c.body && w.server.answer(c.path, c.body)), null);
	await w.press(m.ru_save());
	line(w).type("Mine and more");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.deepEqual([w.text(".ru-note"), line(w).value], [m.ru_saved_on(), "Mine and more"]);
});
test("a lost add says that it may still come, and does not ask for a second press", async (t) => {
	const w = await world(t);
	await w.press(m.ru_add());
	line(w).type("Mine");
	w.it.reply = () => null;
	await w.press(m.ru_add_go());
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(w.text(".ru-note"), m.ru_not_added());
	assert.equal(line(w).value, "Mine");
});
for (const width of ["wide", "phone"] as const) test(`a result is told on its own entry; elsewhere the list names it (${width})`, async (t) => {
	const w = await world(t, { width }), means = w.rule("R12").means;
	await w.read("R12");
	w.it.reply = () => null;
	await w.press(m.ru_lift());
	if (width === "phone") await w.press(m.ru_all());
	else await w.read("R14");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(w.all(".ru-note").length, 0);
	const line = m.ru_of({ means, text: m.ru_not_done() });
	assert.ok(w.buttons().includes(line), w.buttons().join(" | "));
	await w.press(line);
	assert.equal(w.text(".ru-top h2"), means);
	assert.equal(w.text(".ru-note"), m.ru_not_done());
	assert.equal(w.buttons().includes(line), false);
});
test("取消 drops what he wrote, and nothing is sent", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await w.press(m.cancel());
	assert.deepEqual([w.acts().length, kept.size], [0, 0]);
	await w.press(m.ru_edit());
	assert.equal(line(w).value, w.rule("R12").means);
});
test("自己加一條 sends the line, the projects, the ticked acts and the end; the new one stands on top of its group", async (t) => {
	const w = await world(t, { width: "phone" }), before = w.all(".ru-row").map((x) => x.dataset.rule);
	await w.press(m.ru_add());
	line(w).type("No deploys today");
	w.pick("act:deploy");
	await w.press(m.ru_add_go());
	assert.deepEqual(w.acts(), [{ path: "rules", body: { kind: "rule", means: "No deploys today", scope: [], acts: ["deploy"], except: [], end: { word: true } } }]);
	assert.deepEqual(w.all(".ru-row").map((x) => x.dataset.rule), ["R17", ...before].map((id, i) => (i ? id : w.server.view.rules.at(-1)!.id)));
	assert.equal(kept.size, 0);
});
test("a preference of his own takes no end and no acts", async (t) => {
	const w = await world(t);
	await w.press(m.ru_add());
	line(w).type("Short answers");
	w.pick("act:deploy");
	w.pick("kind:preference");
	assert.equal(w.all('[data-focus="act:deploy"]').length, 0);
	assert.equal(w.all('[data-focus="end"]').length, 0);
	await w.press(m.ru_add_go());
	assert.deepEqual(w.acts()[0]!.body, { kind: "preference", means: "Short answers", scope: [], acts: [], except: [], end: { word: true } });
});

test("a new rule can take exceptions, and a preference none", async (t) => {
	const w = await world(t);
	await w.press(m.ru_add());
	line(w).type("No deploys today");
	await w.press(m.ru_except_add());
	w.part(".ru-ex input").type(" A security hole ");
	await w.press(m.ru_except_add());
	await w.press(m.ru_add_go());
	assert.deepEqual([w.acts()[0]!.body!.except, w.server.view.rules.at(-1)!.except], [["A security hole"], ["A security hole"]]);
	await w.press(m.ru_add());
	await w.press(m.ru_except_add());
	w.part(".ru-ex input").type("Typed before");
	w.pick("kind:preference");
	assert.equal(w.all(".ru-ex, .ru-plus").length, 0);
	line(w).type("Short answers");
	await w.press(m.ru_add_go());
	assert.deepEqual(w.acts()[1]!.body!.except, []);
});
test("the card of a clash names the agent he told", async (t) => {
	const w = await world(t, { state: "changed" });
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await w.press(m.ru_save());
	assert.ok(w.rule("R12").changed!.name);
	assert.match(w.text(".ru-ask"), says(w.rule("R12").changed!.name!));
});
test("a scope no project can say is a choice of its own; 所有專案 can still be picked, and the other picked again", async (t) => {
	const w = await world(t);
	w.rule("R14").scope = { keys: [], words: "ticket MP-7139" };
	await w.later(10_000);
	await w.read("R14");
	await w.press(m.ru_edit());
	const ticked = () => w.all('input[name="scope"]').filter((x) => (x as unknown as { checked: boolean }).checked).map((x) => x.dataset.focus);
	w.part('[data-focus="scope"]').click();
	assert.deepEqual(ticked(), ["scope:="]);
	assert.match(w.part('[data-focus="scope:="]').parent!.textContent, says("ticket MP-7139"));
	w.pick("scope:web");
	assert.deepEqual(ticked(), ["scope:web"]);
	w.pick("scope:=");
	assert.deepEqual([ticked(), w.text('[data-focus="scope"]')], [["scope:="], "ticket MP-7139"]);
	w.pick("scope:");
	await w.press(m.ru_save());
	assert.deepEqual(w.acts()[0]!.body, { rev: 1, scope: [] });
});
test("a day that is over is not sent, and the focus goes to what is wrong", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	w.part('[data-focus="end"]').click();
	w.pick("end:day");
	const day = () => w.part('[data-focus="day"]');
	day().value = "2026-12-28";
	day().bubble("change");
	w.part('[data-focus="end"]').click();
	await w.press(m.ru_save());
	assert.deepEqual([w.text(".ru-note"), w.acts().length, page.focused!.getAttribute("data-focus")], [m.ru_day_over(), 0, "day"]);
});
test("Enter in an exception saves nothing", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	await w.press(m.ru_except_add());
	const box = w.part(".ru-ex input").type("Mine");
	(box ?? w.part(".ru-ex input")).bubble("keydown", { key: "Enter", preventDefault() {} });
	await tick();
	assert.deepEqual([w.acts().length, w.all(".ru-form").length], [0, 1]);
});
test("a press on another row saves nothing, and what he wrote is there when he comes back", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await w.read("R14");
	assert.deepEqual([w.acts().length, w.all(".ru-form").length], [0, 0]);
	await w.read("R12");
	await w.press(m.ru_edit());
	assert.equal(line(w).value, "Mine");
});
test("what he kept is not saved over a newer entry: he is asked", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await w.press(m.tb_back());
	Object.assign(w.rule("R12"), { rev: 5, means: "Theirs" });
	w.server.view.rev++;
	await w.opened();
	await w.read("R12");
	await w.press(m.ru_edit());
	await w.press(m.ru_save());
	assert.deepEqual([w.rule("R12").means, w.all(".ru-ask").length], ["Theirs", 1]);
});
test("a turned phone keeps the form and what is in it", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	for (const to of ["wide", "compact", "phone"] as const) {
		w.turn(to);
		assert.equal(line(w).value, "Mine", to);
	}
});

// ---------- each act, once ----------
const ACT = { lift: ["R12", m.ru_lift, m.ru_lifted], undo: ["R12", m.ru_unsay, m.ru_undone], restore: ["R10", m.ru_restore, undefined], delete: ["R10", m.ru_purge, m.ru_deleted] } as const;
for (const what of ["lift", "undo", "restore", "delete"] as const) test(`${what}: pressed twice or held it is sent once; lost or a 5xx it claims nothing`, async (t) => {
	const [id, words, done] = ACT[what], start = async (w: Awaited<ReturnType<typeof world>>) => {
		if (id === "R10") w.part(".ru-turn").click();
		await w.read(id);
		await w.press(words());
		if (what === "delete") await w.press(m.ru_purge_yes());
	};
	const w = await world(t, { width: "phone" });
	await start(w);
	await w.again();
	await w.again("focus");
	assert.deepEqual(w.acts().map((c) => c.path), [`rules/${id}/${what}`]);
	for (const reply of [null, { status: 502, body: { rule: { id: "R1" } } }] as (Reply | null)[]) await t.test(reply ? "a 5xx" : "lost", async (t) => {
		const w = await world(t);
		w.it.reply = (c) => (c.body ? reply : undefined);
		await start(w);
		w.it.reply = undefined;
		await w.later(10_000);
		assert.equal(w.text(".ru-note"), m.ru_not_done());
		if (done) assert.doesNotMatch(w.text(".ru-read .ru-line"), says(done()));
		else assert.match(w.text(".ru-read .ru-line"), says(m.ru_was_lifted()));
	});
});
test("a 5xx is no refusal: it may have arrived", async (t) => {
	const w = await world(t);
	await w.read("R12");
	w.it.reply = () => ({ status: 503, body: { reason: "raw" } });
	await w.press(m.ru_lift());
	assert.equal(w.text(".ru-read .ru-note"), m.ru_no_reply());
});

// ---------- the second review ----------
/** Answers the next act by the demo's server, and does something of his before the answer is there. */
const meanwhile = (w: Awaited<ReturnType<typeof world>>, his: () => void, reply?: Reply | null) => void (w.it.reply = (c) => { if (!c.body) return undefined; w.it.reply = undefined; const got = reply === undefined ? w.server.answer(c.path, c.body) : reply; his(); return got; });
test("a double press over an entry that changed elsewhere does nothing more: he sees the question, or the newest, first", async (t) => {
	for (const what of ["both", "apart", "lift"] as const) await t.test(what, async (t) => {
		const w = await world(t, { state: "changed", width: "phone" });
		await w.read("R12");
		if (what === "lift") await w.press(m.ru_lift());
		else {
			await w.press(m.ru_edit());
			if (what === "both") line(w).type("Mine");
			else (await w.press(m.ru_except_add()), w.part(".ru-ex input").type("Mine too"));
			await w.press(m.ru_save());
		}
		await w.again();
		assert.equal(w.acts().length, 1);
		assert.equal(w.all(".ru-ask").length, what === "both" ? 1 : 0);
		if (what === "lift") await w.press(m.ru_lift());
		else await w.press(what === "both" ? m.ru_save_line() : m.ru_save());
		assert.equal(w.acts().length, 2);
	});
});
test("a read that brings a newer entry under his finger gets no press meant for the old one", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read("R12");
	Object.assign(w.rule("R12"), { rev: 2, means: "Theirs" });
	w.server.view.rev++;
	await w.later(10_000);
	await w.again();
	assert.equal(w.acts().length, 0);
	await w.press(m.ru_lift());
	assert.equal(w.acts().length, 1);
});
test("規定 pressed on a wide window while its page is open leaves the page and his form as they are", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await (w.part(".ade-rule") as unknown as { onclick(): Promise<void> }).onclick();
	await tick();
	assert.equal(line(w).value, "Mine");
});
for (const width of ["wide", "phone"] as const) test(`a refusal that comes while he reads another entry stays told until he has seen it (${width})`, async (t) => {
	const w = await world(t, { width }), told = m.ru_of({ means: w.rule("R12").means, text: m.ru_refused() }), away = () => { if (width === "phone") w.all(".ru-up")[0]!.click(); w.row("R14").click(); };
	await w.read("R12");
	meanwhile(w, away, { status: 400, body: {} });
	await w.press(m.ru_lift());
	await w.press(m.ru_edit());
	line(w).type("Of another entry");
	await w.press(m.cancel());
	if (width === "phone") await w.press(m.ru_all());
	assert.ok(w.buttons().includes(told), w.buttons().join(" | "));
	await w.press(told);
	assert.equal(w.text(".ru-note"), m.ru_refused());
	if (width === "phone") await w.press(m.ru_all());
	else await w.read("R14");
	assert.ok(!w.buttons().includes(told), "seen");
});
test("a save he walked away from that met a newer entry is told, and his next save asks him", async (t) => {
	const w = await world(t, { state: "changed" });
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	meanwhile(w, () => w.row("R14").click());
	await w.press(m.ru_save());
	assert.match(w.text(".ru-held"), says(m.ru_moved()));
	await w.read("R12");
	await w.press(m.ru_edit());
	await w.press(m.ru_save());
	assert.deepEqual([w.all(".ru-ask").length, w.rule("R12").means === "Mine"], [1, false]);
	await w.press(m.tb_back()); // the question left open
	await w.opened();
	await w.read("R12");
	await w.press(m.ru_edit());
	await w.press(m.ru_save());
	assert.deepEqual([w.all(".ru-ask").length, w.rule("R12").means === "Mine"], [1, false], "asked again");
});
test("a save he walked away from whose entry ended is told, and his words stand there", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	w.server.answer("rules/R12/lift", { rev: 1 });
	meanwhile(w, () => w.row("R14").click());
	await w.press(m.ru_save());
	assert.equal(w.all(".ru-held").length, 1);
	w.part(".ru-held").click();
	await tick();
	assert.match(w.text(".ru-read"), /Mine/);
});
test("a form opened again while its add is unknown is the same one: his later words go on as a change, and there is one entry", async (t) => {
	const w = await world(t), n = w.server.view.rules.length;
	await w.press(m.ru_add());
	line(w).type("Mine");
	w.it.reply = (c) => { if (!c.body) return null; w.server.answer(c.path, c.body); w.row("R14").click(); return null; };
	await w.press(m.ru_add_go());
	w.part(".ru-held").click();
	await tick();
	line(w).type("Mine and more");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.deepEqual([w.text(".ru-note"), line(w).value], [m.ru_saved_on(), "Mine and more"]);
	await w.press(m.ru_save());
	assert.deepEqual(w.server.view.rules.slice(n).map((r) => r.means), ["Mine and more"]);
});
test("取消 while an add is unknown drops the words for good; what he writes then is his own", async (t) => {
	const w = await world(t);
	await w.press(m.ru_add());
	line(w).type("Mine");
	w.it.reply = (c) => (c.body && w.server.answer(c.path, c.body), null);
	await w.press(m.ru_add_go());
	await w.press(m.cancel());
	w.all(".ade-rule")[0]!.click();
	const add = () => w.all(".ru-btn").find((b) => b.textContent === m.ru_add())!;
	add().removeAttribute("aria-disabled"); // sb has not answered yet; the form alone is of interest
	at.now += 600;
	add().click();
	await tick();
	assert.equal(line(w).value, "");
	line(w).type("Another");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.match(kept.get("sb-rules:new") ?? "", /Another/);
	assert.equal(line(w).value, "Another");
});
test("不用留了 takes no second press", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	w.server.answer("rules/R12/lift", { rev: 1 });
	await w.press(m.ru_save());
	await w.press(m.ru_all());
	await w.read("R12");
	w.all(".ru-btn").find((b) => b.textContent === m.ru_over_drop())!.click();
	assert.equal(kept.size, 1);
	await w.press(m.ru_over_drop());
	assert.equal(kept.size, 0);
});
test("a scope he did not touch never goes out, though the projects on the board changed since", async (t) => {
	const w = await world(t), scopes = w.server.view.scopes, board = async (these: typeof scopes) => { w.server.view.scopes = these; w.server.view.rev++; await w.later(10_000); };
	await board(scopes.filter((s) => s.key !== "web"));
	await w.read("R14");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await w.read("R12");
	await board(scopes);
	await w.read("R14");
	await w.press(m.ru_edit());
	await w.press(m.ru_save());
	assert.deepEqual(w.acts()[0]!.body, { rev: 1, means: "Mine" });
});
test("an add that sb answers with an entry already there has one row", async (t) => {
	const w = await world(t);
	await w.press(m.ru_add());
	line(w).type("Mine");
	w.it.reply = (c) => (c.body ? { status: 200, body: { rule: structuredClone(w.rule("R12")) as never } } : undefined);
	await w.press(m.ru_add_go());
	assert.equal(w.all('[data-rule="R12"]').length, 1);
	assert.equal(w.text(".ru-top h2"), w.rule("R12").means, "found by the id in the answer");
});
test("a lost add is told on an empty list too", async (t) => {
	const w = await world(t, { state: "empty" });
	await w.press(m.ru_add());
	line(w).type("Mine");
	w.it.reply = () => null;
	await w.press(m.ru_add_go());
	w.ade.escape();
	w.it.reply = undefined;
	await w.later(10_000);
	assert.match(w.text(".ru-held"), says(m.ru_not_added()));
});
test("取消 while a save is unknown holds, also for what he typed after the press", async (t) => {
	const w = await world(t);
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	w.it.reply = (c) => (c.body && w.server.answer(c.path, c.body), null);
	await w.press(m.ru_save());
	line(w).type("Mine and more");
	await w.press(m.cancel());
	w.it.reply = undefined;
	await w.later(10_000);
	assert.deepEqual([kept.size, w.texts(".ru-note"), w.texts(".ru-held")], [0, [], []]);
});
for (const how of ["409", "no answer", "200, and he typed on"] as const) test(`a save that comes back as a record this page cannot read stops nothing (${how})`, async (t) => {
	const w = await world(t), thrown: unknown[] = [], on = (e: unknown) => void thrown.push(e);
	process.on("unhandledRejection", on);
	t.after(() => process.off("unhandledRejection", on));
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	const odd = { ...structuredClone(w.rule("R12")), rev: 2, effect: "later" as never };
	w.it.reply = (c) => {
		if (how === "no answer") return null;
		if (!c.body) return undefined;
		if (how === "409") return { status: 409, body: { rule: odd } };
		line(w).type("Mine and on");
		return { status: 200, body: { rule: odd } };
	};
	await w.press(m.ru_save());
	Object.assign(w.rule("R12"), odd);
	w.server.view.rev++;
	w.it.reply = undefined;
	await w.later(10_000);
	const reads = w.calls.length;
	await w.later(10_000);
	assert.deepEqual([thrown, w.calls.length > reads], [[], true]);
	assert.match(kept.get("sb-rules:R12") ?? "", /Mine/);
});
test("a refusal he has not seen outlives his next act", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read("R12");
	meanwhile(w, () => { w.all(".ru-up")[0]!.click(); w.row("R14").click(); }, { status: 400, body: {} });
	await w.press(m.ru_lift());
	await w.press(m.ru_lift());
	await w.press(m.ru_all());
	assert.match(w.text(".ru-held"), says(w.rule("R12").means));
});
test("a clash that comes while he is elsewhere names its entry", async (t) => {
	const w = await world(t), means = w.rule("R8").means;
	w.part(".ru-turn").click();
	await w.read("R8");
	meanwhile(w, () => w.row("R14").click());
	await w.press(m.ru_restore());
	assert.match(w.text(".ru-held"), says(means));
	assert.equal(w.all(".ru-note").length, 0);
});

// ---------- a record this page cannot read ----------
test("an entry with something missing or unknown is a plain row with its words and no act; the others and the reading go on", async (t) => {
	const w = await world(t), full = (over: object) => ({ ...structuredClone(w.rule("R12")), unseen: undefined, ...over });
	w.server.view.rules.push(...([
		{ id: "R90" }, full({ id: "R91", means: "Odd effect", effect: "melt" }), full({ id: "R92", means: "Odd state", state: "asleep" }), full({ id: "R93", means: "No scope", scope: undefined }), full({ id: "R94", means: "No uses", uses: undefined }),
		full({ id: "R95", means: "Exceptions as objects", except: [{ text: "x" }] }), full({ id: "R96", means: "No end", end: undefined }), full({ id: "R97", means: "No said", said: undefined }), full({ id: "R98", means: "No may", may: undefined }), full({ id: "R99", means: 7, quote: "Only the quote" }), null,
	] as never[]));
	for (const part of ["scopes", "stoppable", "oldSessions"] as const) delete (w.server.view as Partial<RulesView>)[part];
	w.server.view.rev++;
	await w.later(10_000);
	await w.press(m.ru_held({ n: 11 }));
	for (const [id, means] of [["R91", "Odd effect"], ["R92", "Odd state"], ["R93", "No scope"], ["R94", "No uses"], ["R95", "Exceptions as objects"], ["R96", "No end"], ["R97", "No said"], ["R98", "No may"], ["R99", "Only the quote"]] as const) {
		assert.match(w.row(id).textContent, says(means));
		assert.match(w.row(id).textContent, says(m.ru_odd()));
		await w.read(id);
		assert.equal(w.text(".ru-top h2"), means);
		assert.match(w.text(".ru-read"), says(m.ru_odd_more()));
		assert.equal(w.part(".ru-read").querySelectorAll(".ru-btn").filter((b) => !hiddenIn(b)).length, 0, id);
	}
	await w.read("R90");
	assert.match(w.text(".ru-read"), says(m.ru_odd_more()));
	await w.read("R12");
	await w.press(m.ru_lift());
	assert.equal(w.rule("R12").state, "lifted");
	const reads = w.calls.length;
	await w.later(10_000);
	assert.ok(w.calls.length > reads);
});

// ---------- no answer, nothing there, an older sb ----------
test("with no answer every act is dimmed and none is sent; what was read stays, with its time, and it comes back by itself", async (t) => {
	const w = await world(t);
	await w.read("R12");
	w.it.reply = () => null;
	await w.later(10_000);
	assert.match(w.text(".ru-card"), says(m.ru_unread_off()));
	assert.match(w.text(".ru-card"), /17:20/);
	for (const words of [m.ru_unsay(), m.ru_edit(), m.ru_lift(), m.ru_add()]) {
		const b = w.all(".ru-btn").find((x) => x.textContent === words)!;
		assert.equal(b.getAttribute("aria-disabled"), "true", words);
		b.click();
	}
	await tick();
	assert.equal(w.acts().length, 0);
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(w.all(".ru-list .ru-card").length, 0);
	await w.press(m.ru_lift());
	assert.equal(w.acts().length, 1);
});
test("a first read that fails says the rules still hold and offers another try, and an empty list says how one comes in", async (t) => {
	const w = await world(t, { state: "unread" });
	assert.match(w.text(".ru-none"), says(m.ru_unread()));
	assert.ok(w.buttons().includes(m.ade_retry()));
	w.it.reply = (c) => (c.path === "rules" ? { status: 200, body: demoRulesView("empty", at.now) as never } : undefined);
	await w.press(m.ade_retry());
	assert.match(w.text(".ru-none"), says(m.ru_none_more()));
	assert.ok(w.buttons().includes(m.ru_add()));
});
test("agents on an older sb are named; 重新載入 is the toolbox's", async (t) => {
	const w = await world(t, { state: "old" });
	assert.match(w.text(".ru-list .ru-card"), /site-main and images-main/);
	assert.doesNotMatch(w.text(".ru-list .ru-card"), /main · /, "named as in the list");
	await w.press(m.tb_reload());
	assert.deepEqual(w.acts(), [{ path: "toolbox/reload", body: {} }]);
	assert.match(w.text(".ru-list .ru-card"), says(m.tb_now({ names: "site-main" })));
});
test("where the page may not reload them it says what he can do, and the button is gone", async (t) => {
	const w = await world(t, { state: "old" });
	w.it.reply = (c) => (c.path === "toolbox/reload" ? { status: 403, body: {} } : undefined);
	await w.press(m.tb_reload());
	assert.match(w.text(".ru-list .ru-card"), says(m.ru_old_not()));
	assert.ok(!w.buttons().includes(m.tb_reload()));
	await w.press(m.close());
	assert.equal(w.all(".ru-list .ru-card").length, 0);
});

// ---------- while he is there ----------
test("no row moves while he is on the page: what comes in waits for his press, what ends elsewhere stays in its place", async (t) => {
	const w = await world(t), order = () => w.all(".ru-row").map((x) => x.dataset.rule), was = order();
	w.server.answer("rules/R14/lift", { rev: 1 });
	w.server.view.rules.push({ ...structuredClone(w.rule("R12")), id: "R20", since: at.now, unseen: true });
	w.server.view.rev = 50;
	await w.later(10_000);
	assert.deepEqual(order(), was);
	assert.equal(w.texts(GROUP)[0], "5", "the count is what is so now");
	assert.match(w.row("R14").textContent, says(m.ru_was_lifted()));
	assert.equal(w.text(".ru-held"), m.ru_held({ n: 1 }));
	await w.press(m.ru_held({ n: 1 }));
	assert.equal(order()[0], "R20");
	assert.ok(!order().includes("R14"));
});
test("seen is told as he leaves, for the rev he was shown and not for one still waiting; with nothing new nothing is told", async (t) => {
	const w = await world(t);
	assert.equal(w.acts().length, 0);
	w.server.view.rules.push({ ...structuredClone(w.rule("R12")), id: "R20", since: at.now, unseen: true });
	w.server.view.rev = 50;
	await w.later(10_000);
	await w.press(m.tb_back());
	assert.deepEqual(w.acts(), [{ path: "rules/seen", body: { rev: 40 } }]);
	assert.equal(page.focused, w.part(".ade-rule"), "the focus is back on its button");
	for (const r of w.server.view.rules) delete r.unseen;
	await w.opened();
	await w.press(m.tb_back());
	assert.equal(w.acts().length, 1);
});
test("after 又多了 n 條 the mark goes up to what he was shown then", async (t) => {
	const w = await world(t);
	w.server.view.rules.push({ ...structuredClone(w.rule("R12")), id: "R20", since: at.now, unseen: true });
	w.server.view.rev = 50;
	await w.later(10_000);
	await w.press(m.ru_held({ n: 1 }));
	await w.press(m.tb_back());
	assert.deepEqual(w.acts(), [{ path: "rules/seen", body: { rev: 50 } }]);
});
test("no row moves for what comes in: the button stands under the rows, and a card on top is made up for in a list he has scrolled", async (t) => {
	const w = await world(t), make = document.createElement;
	t.after(() => void (document.createElement = make));
	document.createElement = ((tag: string) => {
		const el = make.call(document, tag) as unknown as El;
		return Object.defineProperty(el, "offsetTop", { get: () => (el.classList.contains("ru-group") && el.parent?.children[0]?.classList.contains("ru-card") ? 120 : 0) });
	}) as never;
	w.server.view.rules.push({ ...structuredClone(w.rule("R12")), id: "R20", since: at.now, unseen: true });
	w.server.view.rev = 50;
	const list = w.part(".ru-list");
	list.scrollTop = 200;
	await w.later(10_000);
	assert.equal(list.children.at(-1)!.textContent, m.ru_held({ n: 1 }));
	assert.equal(list.scrollTop, 200);
	w.it.reply = () => null;
	await w.later(10_000);
	assert.ok(list.children[0]!.classList.contains("ru-card"));
	assert.equal(list.scrollTop, 320);
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(list.scrollTop, 200);
	list.scrollTop = 0;
	w.it.reply = () => null;
	await w.later(10_000);
	assert.equal(list.scrollTop, 0, "at the top the card is seen");
});
test("on a phone the list stands where he left it, after 全部 and after 取消", async (t) => {
	const w = await world(t, { width: "phone" }), list = w.part(".ru-list");
	for (const leave of [async () => { await w.read("R12"); list.scrollTop = 0; await w.press(m.ru_all()); }, async () => { await w.press(m.ru_add()); list.scrollTop = 0; await w.press(m.cancel()); }]) {
		list.scrollTop = 150;
		await leave();
		assert.equal(list.scrollTop, 150);
	}
});
test("a read that changes nothing draws nothing: the focus and the place in the list stay", async (t) => {
	const w = await world(t);
	await w.read("R12");
	const row = w.row("R12");
	await w.later(10_000);
	assert.equal(w.row("R12"), row);
	assert.ok(w.calls.filter((c) => c.path === "rules").length > 1);
});
test("on a wide window Escape, 回到對話 and an agent pressed in the list leave it; the list of agents stays", async (t) => {
	const w = await world(t), open = () => w.all(".ru-page").length;
	assert.equal(w.part(".ade-list").hidden, false);
	assert.equal(w.ade.escape(), true);
	assert.equal(open(), 0);
	await w.opened();
	await w.press(m.tb_back());
	assert.equal(open(), 0);
	await w.opened();
	const go = w.all(".ade-go").find((x) => x.getAttribute("data-route") === formatRoute(w.it.route))!;
	go.click();
	assert.equal(open(), 0, "the agent under the page too");
	await w.opened();
	w.it.route = { view: "map" };
	w.draw();
	assert.equal(open(), 0);
	assert.equal(w.ade.escape(), false);
});
test("on a phone Back goes up one level a time, and a form with his words is put aside to a line, by the swipe's way too", async (t) => {
	const h = fakeHistory(popped);
	t.after(() => void delete (globalThis as { history?: unknown }).history);
	const w = await world(t, { width: "phone", open: false }), veils = w.all(".psheet-veil").length, back = async () => { h.history.back(); await rest(); };
	await w.opened();
	await rest();
	assert.equal(h.sheets(), 1);
	await w.read("R12");
	await back();
	assert.deepEqual([w.part(".ru-page").dataset.level, h.sheets()], ["list", 1]);
	await w.read("R12");
	await w.press(m.ru_edit());
	await back();
	assert.deepEqual([w.all(".ru-form").length, w.part(".ru-page").dataset.level], [0, "read"], "a form he left as it was only shuts");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	await back();
	assert.ok(w.part(".ru-page").hasAttribute("data-aside"));
	assert.equal(w.text(".ru-page .psheet-grab"), m.ru_edit_rule());
	assert.equal(h.sheets(), 0);
	assert.equal(w.acts().length, 0);
	w.it.route = { view: "map" };
	w.draw();
	assert.equal(w.all(".ru-page").length, 1, "put aside, it stays while he goes elsewhere");
	assert.ok(fold(w.part(".ru-page") as never, false));
	await rest();
	assert.equal(line(w).value, "Mine");
	await w.press(m.close());
	await rest();
	assert.deepEqual([w.all(".ru-page").length, h.sheets()], [0, 0]);
	assert.equal(w.all(".psheet-veil").length, veils);
});
test("on a phone × gives the focus back to 更多", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.press(m.close());
	assert.equal(page.focused!.getAttribute("data-act"), "more");
});
test("a page he put aside asks nothing until it is back; the veil over a form with his words saves nothing", async (t) => {
	const h = fakeHistory(popped);
	t.after(() => void delete (globalThis as { history?: unknown }).history);
	const w = await world(t, { width: "phone" });
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	const veil = w.part(".ru-page").nextElementSibling!;
	veil.bubble("pointerdown");
	veil.click();
	await rest();
	assert.ok(w.part(".ru-page").hasAttribute("data-aside"));
	const asked = w.calls.length;
	await w.later(10_000);
	await w.later(10_000);
	assert.equal(w.calls.length, asked);
	assert.ok(fold(w.part(".ru-page") as never, false));
	await rest();
	assert.deepEqual([w.calls.length > asked, w.acts().length, line(w).value], [true, 0, "Mine"]);
	assert.ok(h);
});
test("規定和偏好 in 更多 brings a form he put aside back over the page, with 更多 shut", async (t) => {
	const h = fakeHistory(popped);
	t.after(() => void delete (globalThis as { history?: unknown }).history);
	const w = await world(t, { width: "phone" });
	await rest();
	await w.read("R12");
	await w.press(m.ru_edit());
	line(w).type("Mine");
	h.history.back();
	await rest();
	assert.ok(w.part(".ru-page").hasAttribute("data-aside"));
	w.part('.ade-bar [data-act="more"]').click();
	await rest();
	const more = w.part(".ade-rule").closest(".psheet")!;
	assert.equal(more.hidden, false);
	await w.opened();
	await rest();
	assert.deepEqual([w.part(".ru-page").hasAttribute("data-aside"), more.hidden, h.sheets(), line(w).value], [false, true, 1, "Mine"]);
});
test("under 840 px one column shows, with 全部 to go back; turned wide, both do", async (t) => {
	const w = await world(t, { width: "compact" });
	assert.equal(w.part(".ru-page").dataset.level, "list");
	await w.read("R12");
	assert.equal(w.part(".ru-page").dataset.level, "read");
	w.turn("wide");
	assert.equal(w.part(".ru-page").dataset.level, "list");
	assert.equal(w.row("R12").getAttribute("aria-current"), "true");
});

// ---------- the look, the demo ----------
test("更多 is not lit by a page he put aside", () => {
	assert.match(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8"), /\.ade-sheet:not\(\[hidden\], \.ade-pop, \[data-aside\][^)]*\)/);
});
test("its sheet draws nothing outside ADE, and takes the brush by name with a plain ground where a theme has none", () => {
	const css = readFileSync(new URL("../gui/rules.css", import.meta.url), "utf8");
	assert.match(css, /html:not\(\[data-mode="ade"\]\) \.ru-page \{ display: none; \}/);
	for (const [, name] of css.matchAll(/mask: var\(--(dab|outline|ring)(?!, var\(--ru-clear\)\))/g)) assert.fail(`--${name} has no stand-in`);
	assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b(?! 0 0)/i, "no colour of its own");
	assert.doesNotMatch(css, /url\(/);
});
test("the demo puts the count on the net and answers the page's own requests", async (t) => {
	const real = globalThis.fetch;
	t.after(() => void (globalThis.fetch = real));
	let net: Net = { bases: [] };
	rulesFromUrl(net, () => {}, "?ade");
	assert.equal(net.rules, undefined);
	rulesFromUrl(net, (edit) => ((net = structuredClone(net)), edit(net)), "?ade&rules");
	assert.deepEqual([net.rules!.inForce, net.rules!.unseen], [8, 1]);
	const view = (await (await fetch("api/rules")).json()) as RulesView;
	assert.equal(view.rules.length, 11);
	assert.equal((await fetch("api/rules/R14/lift", { method: "POST", body: JSON.stringify({ rev: 1 }) })).status, 200);
	assert.equal(net.rules!.inForce, 7);
	assert.deepEqual(await (await fetch("api/rules/R8/restore", { method: "POST", body: JSON.stringify({ rev: 1 }) })).json(), { clash: "R12" });
});

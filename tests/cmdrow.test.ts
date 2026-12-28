import assert from "node:assert/strict";
import { test } from "node:test";
import { El, page } from "./fake-dom.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";

// The command buttons of the page (gui/cmdrow.ts, composer.ts; docs/specs/2026-12-24-ade.md, "2. Command buttons"): each row of its two tables, the row, the list, and the draft that stays.
const store = new Map<string, string>(), kept = new Map<string, string>();
Object.assign(globalThis, { matchMedia: () => ({ matches: false }), CSS: { supports: () => true }, window: {}, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
Object.assign(document, { removeEventListener() {} });
El.prototype.contains ??= () => false;
const { MAX_ROW, star, starred, stepOf } = await import("../gui/cmdrow.ts");
const { mountComposer } = await import("../gui/composer.ts");
const { composerUnit } = await import("../gui/sessionfacts.ts");
const { PI_COMMANDS } = await import("../src/picommands.ts");
const { m } = await import("../gui/sentences.ts");

const step = (name: string, working = false, source = "builtin") => {
	const s = stepOf({ name, source }, working);
	return s.do !== "send" ? s.do : `${s.ask ? "asks, " : ""}${s.show ? "shows" : "sends"}`;
};
test("each built-in does what its row says, at rest and while the agent works", () => {
	const want: Record<string, [string, string]> = { compact: ["sends", "asks, sends"], copy: ["sends", "sends"], reload: ["asks, sends", "off"], resume: ["asks, shows", "asks, shows"], fork: ["asks, shows", "asks, shows"], name: ["insert", "insert"] };
	for (const name of ["new", "quit", "clone"]) want[name] = ["asks, sends", "asks, sends"];
	for (const name of ["model", "thinking", "tree", "settings", "scoped-models", "login", "logout", "trust", "session", "hotkeys", "changelog"]) want[name] = ["shows", "shows"];
	assert.deepEqual(Object.keys(want).sort(), Object.keys(PI_COMMANDS).sort());
	for (const [name, [idle, working]] of Object.entries(want)) assert.deepEqual([step(name), step(name, true)], [idle, working], name);
	for (const source of ["extension", "prompt", "skill"]) assert.equal(step("review", false, source), "insert", source);
	assert.equal(step("compact", false, "extension"), "insert", "an extension's command of that name is not pi's");
	const said = (working: boolean) => (stepOf({ name: "new", source: "builtin" }, working) as { ask: string }).ask;
	assert.ok(said(true).includes(m.cmd_working()) && !said(false).includes(m.cmd_working()), "it says that work is running");
	assert.equal((stepOf({ name: "reload", source: "builtin" }, false) as { ask: string }).ask, m.cmd_reload_ask(), "it keeps the session, so it does not say that it ends");
});

test("a typed /reload asks with the same words", async () => {
	const w = mounted();
	w.box.value = "/reload";
	w.root.find((el) => el.tag === "form")[0]!.bubble("submit");
	assert.ok(w.note().startsWith(m.cmd_reload_ask()));
});

test("the row is kept per device, at most eight", () => {
	assert.deepEqual(starred(), ["compact", "reload", "model", "new", "tree"]);
	assert.ok(star("tree") && star("review") && star("copy") && star("quit") && star("boss"));
	assert.equal(starred().length, MAX_ROW);
	assert.equal(star("login"), false);
	assert.ok(star("compact"));
	assert.equal(store.get("sb.commands"), "reload model new review copy quit boss");
	store.clear();
});

const nameOf = (el: InstanceType<typeof El>) => (el.kids[0] as InstanceType<typeof El>).textContent;
const ALL = [...Object.keys(PI_COMMANDS).map((name) => ({ name, source: "builtin" })), { name: "review", source: "prompt" }];
type Body = Record<string, unknown>;
let n = 0;
function mounted({ offers = ALL, reply = { ok: true, status: 200, body: {} } as unknown, key = `cmd-${++n}`, row = true, held, ...unit }: Record<string, unknown> & { offers?: typeof ALL; key?: string; row?: boolean; /** What an answer to the list's question waits for. */ held?: (body: Body) => Promise<unknown> | undefined } = {}) {
	const sent: Body[] = [], shows: string[] = [], root = new El("div");
	const post = async (action: string, body: Body) => (action === "commands" ? (await held?.(body), { ok: true, status: 200, body: { commands: offers.filter((c) => (body.names ? (body.names as string[]).includes(c.name) : c.name.includes(String(body.prefix)))) } }) : (sent.push(body), reply));
	page.body.append(root);
	const composer = mountComposer(root as never, key, post as never, undefined, { commands: { row, terminal: () => void shows.push("terminal") } });
	const at = (cls: string) => root.find((el) => el.classes.has(cls)), wait = () => new Promise((r) => setTimeout(r, 5));
	const update = (more = {}) => composer.update({ name: "kid", control: true, live: true, online: true, mark: "idle", commands: true, ...unit, ...more } as never);
	update();
	const buttons = () => (at("cmd-buttons")[0]!.kids as InstanceType<typeof El>[]), named = (name: string) => buttons().find((b) => b.textContent.startsWith(`/${name}`) || b.getAttribute("title")?.split(" ")[0] === `/${name}`)!;
	return { root, composer, sent, shows, at, wait, update, buttons, named, box: composer.box, note: () => at("cmp-note")[0]!.textContent, yes: () => at("cmp-yes")[0] };
}

test("a session that does not say which commands it offers is asked less and less often, never less than every five minutes", async (t) => {
	let now = 1_000_000, asks = 0;
	t.mock.method(Date, "now", () => now);
	const w = mounted({ held: () => (asks++, Promise.reject(new Error("no answer"))) }), count = async (seconds: number) => {
		const before = asks;
		for (let s = 0; s < seconds; s += 2) (now += 2000), w.update(), await null;
		await w.wait();
		return asks - before;
	};
	await w.wait();
	assert.equal(asks, 1);
	assert.equal(await count(60), 3, "after 5, 10 and 20 s");
	assert.ok((await count(3600)) <= 15);
	assert.ok((await count(400)) >= 1, "a session that comes back is found within minutes");
});

test("the row draws the starred commands the session offers; an old bridge that names no built-in gives none, and a tower has no row", async () => {
	const w = mounted({ ctx: 123_456, offers: ALL.filter((c) => c.name !== "tree") });
	assert.equal(w.at("cmd-row")[0]!.hidden, false, "its room is kept before the session answered");
	await w.wait();
	assert.deepEqual(w.buttons().map(nameOf), ["/compact", "/reload", "/model", "/new"]);
	assert.match(w.named("compact").textContent, /123k$/);
	const old = mounted({ offers: ALL.filter((c) => c.source !== "builtin") });
	await old.wait();
	assert.deepEqual(old.buttons(), []);
	for (const u of [{ control: true, role: "tower", service: { state: "standing", allyRuns: [] } }, { control: true, role: "tower" }, { control: false, role: "main" }]) assert.equal(composerUnit(u, { name: "t", mk: "idle", online: true }).commands, false);
	assert.equal(composerUnit({ control: true, role: "main" }, { name: "t", mk: "idle", online: true, head: true }).commands, false);
	assert.equal(composerUnit({ control: true, role: "main" }, { name: "t", mk: "idle", online: true, ctx: 5 }).commands, true);
	w.update({ commands: false });
	assert.equal(w.at("cmd-row")[0]!.hidden, true);
});

test("a press sends past the box: the draft stays, the text goes only into an empty editor, and the terminal shows once it was taken", async () => {
	const w = mounted();
	await w.wait();
	w.box.value = "half a thought";
	w.named("compact").click();
	await w.wait();
	assert.deepEqual(w.sent, [{ text: "/compact", as: "send", clean: true, confirmed: false }]);
	assert.deepEqual([w.box.value, w.shows, w.note()], ["half a thought", [], m.cmd_sent({ command: "/compact" })]);
	w.named("model").click();
	await w.wait();
	assert.deepEqual([w.sent.length, w.shows], [2, ["terminal"]]);
	w.named("new").click();
	await w.wait();
	assert.equal(w.sent.length, 2, "it asks first");
	w.yes()!.click();
	await w.wait();
	assert.deepEqual(w.sent[2], { text: "/new", as: "send", clean: true, confirmed: true });
	assert.equal(w.box.value, "half a thought");
});

test("a refused press says why, keeps the draft, and shows the terminal only on its button", async () => {
	for (const [error, why] of [["draft", m.cmd_draft()], ["covered", m.cmd_covered()], ["unread", m.cmd_unread()]]) {
		const w = mounted({ reply: { ok: false, status: 409, body: { error, reason: "x" } } });
		await w.wait();
		w.box.value = "mine";
		w.named("tree").click();
		await w.wait();
		assert.ok(w.note().startsWith(why!), error);
		assert.deepEqual([w.shows, w.box.value], [[], "mine"]);
		w.yes()!.click();
		assert.deepEqual(w.shows, ["terminal"]);
	}
});

test("a button that is off says why: it waits on a question, or /reload while the agent works", async () => {
	const w = mounted();
	await w.wait();
	w.update({ mark: "waiting" });
	assert.ok(w.buttons().every((b) => b.getAttribute("aria-disabled") === "true"));
	w.named("compact").click();
	assert.equal(w.note(), m.blocked_answer_terminal());
	w.update({ mark: "working" });
	assert.deepEqual(w.buttons().filter((b) => b.getAttribute("aria-disabled")).map(nameOf), ["/reload"]);
	w.named("reload").click();
	assert.equal(w.note(), m.cmd_reload_off());
	assert.deepEqual(w.sent, []);
});

test("a command sb does not know goes into the box in front of the draft, once", async () => {
	store.set("sb.commands", "review name");
	const w = mounted();
	await w.wait();
	w.box.value = "the refund path";
	w.named("review").click();
	assert.equal(w.box.value, "/review the refund path");
	w.named("review").click();
	assert.equal(w.box.value, "/review the refund path");
	assert.deepEqual(w.sent, []);
	assert.deepEqual(w.composer.commands().map((c) => c.name), ["review", "name"], "Zen's palette runs the same ones");
	store.clear();
});

test("More lists what the session offers, finds by name, and its star puts a command into the row", async () => {
	const w = mounted(), items = () => w.at("cmd-item").map(nameOf);
	await w.wait();
	w.at("cmd-more")[0]!.click();
	await w.wait();
	assert.equal(items().length, ALL.length);
	const find = w.at("cmd-find")[0]!;
	find.value = "/copy";
	find.oninput!();
	await w.wait();
	assert.deepEqual(items(), ["/copy"]);
	w.at("cmd-star")[0]!.click();
	await w.wait();
	assert.ok(w.named("copy"), "it is in the row at once");
	w.at("cmd-item")[0]!.click();
	await w.wait();
	assert.deepEqual([w.at("cmd-list")[0]!.hidden, w.sent.at(-1)!.text], [true, "/copy"]);
	store.clear();
});

test("Enter in More runs a command only from the list of what is typed: before that answer came it does nothing", async () => {
	let answer = () => {};
	const w = mounted({ held: (body) => (body.prefix === "copy" ? new Promise<void>((r) => (answer = r)) : undefined) });
	await w.wait();
	w.at("cmd-more")[0]!.click();
	await w.wait();
	const find = w.at("cmd-find")[0]!, enter = () => find.bubble("keydown", { key: "Enter" });
	assert.equal(nameOf(w.at("cmd-item")[0]!), "/compact", "the whole list is drawn, and its first is another command");
	find.type("copy");
	enter();
	await w.wait();
	assert.deepEqual([w.sent, w.at("cmd-list")[0]!.hidden], [[], false]);
	answer();
	await w.wait();
	enter();
	await w.wait();
	assert.deepEqual(w.sent.map((b) => b.text), ["/copy"]);
});

test("/compact that the server finds at work asks then, with the question of a working session", async () => {
	const w = mounted({ reply: { ok: false, status: 409, body: { error: "confirm", reason: "x" } } });
	await w.wait();
	w.named("compact").click();
	await w.wait();
	assert.ok(w.note().startsWith(m.cmd_compact_ask()));
	w.yes()!.click();
	await w.wait();
	assert.deepEqual(w.sent.map((b) => b.confirmed), [false, true]);
});

test("a press whose answer comes after he left the session is told: by the session's box that is there, or by the next one", async () => {
	const refused = { ok: false, status: 409, body: { error: "draft", reason: "x" } }, taken = { ok: true, status: 200, body: {} };
	for (const [reply, says] of [[refused, m.cmd_draft()], [taken, m.cmd_sent({ command: "/compact" })]] as const) for (const back of ["before", "after"]) {
		let answer = (_: unknown) => {};
		const key = `left-${reply.status}-${back}`, w = mounted({ key, reply: new Promise((r) => (answer = r)) });
		await w.wait();
		w.named("compact").click();
		w.root.remove();
		let next = back === "before" ? mounted({ key }) : undefined;
		answer(reply);
		await w.wait();
		next ??= mounted({ key });
		assert.equal(next.note(), says, back);
		next.root.remove();
		assert.equal(mounted({ key }).note(), "", "once");
	}
});

test("More tells a session that did not answer from a name that matches nothing", async () => {
	for (const [commands, find, says] of [[null, "", m.cmd_silent()], [undefined, "", m.cmd_silent()], [[], "", m.pal_none()], [null, "a b", m.pal_none()]] as const) {
		const root = new El("div"), at = (cls: string) => root.find((el) => el.classes.has(cls))[0]!;
		page.body.append(root);
		mountComposer(root as never, `silent-${++n}`, (async () => ({ ok: true, status: 200, body: { commands } })) as never, undefined, { commands: { row: true, terminal() {} } }).update({ name: "kid", control: true, live: true, online: true, mark: "idle", commands: true } as never);
		at("cmd-more").click();
		at("cmd-find").type(find);
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(at("cmd-said").textContent, says, JSON.stringify([commands, find]));
	}
});

test("Zen's composer builds no row and no list, and still knows the starred commands and runs them", async () => {
	const made: string[] = [], create = document.createElement;
	document.createElement = ((tag: string) => (made.push(tag), create.call(document, tag))) as never;
	const w = mounted({ row: false });
	await w.wait();
	document.createElement = create;
	assert.equal(made.filter((tag) => tag === "input").length, 1, "the file input, and no search box");
	assert.deepEqual([w.at("cmd-row"), w.at("cmd-list")], [[], []]);
	assert.deepEqual(w.composer.commands().map((c) => c.name), starred());
	w.composer.commands()[0]!.run();
	await w.wait();
	assert.deepEqual(w.sent.map((b) => b.text), ["/compact"]);
});

test("the server's late question leaves the focus in the box he types in, and takes it otherwise", async () => {
	for (const typing of [true, false]) {
		let answer = (_: unknown) => {};
		const w = mounted({ reply: new Promise((r) => (answer = r)) });
		await w.wait();
		w.named("compact").click();
		typing ? w.box.focus() : w.box.blur();
		answer({ ok: false, status: 409, body: { error: "confirm", reason: "x" } });
		await w.wait();
		assert.ok(w.yes());
		assert.equal(page.focused === (typing ? (w.box as never) : w.yes()), true, String(typing));
	}
});

test("the Enter that ends an IME's composing (key code 229) runs nothing in More", async () => {
	const w = mounted();
	await w.wait();
	w.at("cmd-more")[0]!.click();
	await w.wait();
	w.at("cmd-find")[0]!.bubble("keydown", { key: "Enter", keyCode: 229 });
	await w.wait();
	assert.deepEqual([w.sent, w.at("cmd-list")[0]!.hidden], [[], false]);
});

test("in ADE the compact button shows the tokens only near compaction, and asks in words with the focus on Cancel", async (t) => {
	const root = new El("html");
	Object.assign(document, { documentElement: root });
	root.dataset.mode = "ade";
	t.after(() => void delete root.dataset.mode);
	const w = mounted({ ctx: 150_000 });
	await w.wait();
	assert.equal(w.named("compact").textContent.includes("150k"), false, "the point is not known");
	w.update({ compact: { at: 183_616 } });
	assert.equal(w.named("compact").textContent.includes("150k"), false);
	w.update({ ctx: 170_000, compact: { at: 183_616 } });
	assert.match(w.named("compact").textContent, /170k$/);
	const cancel = () => w.at("cmp-note")[0]!.find((el) => el.classes.has("cmp-link"))[0];
	w.update({ mark: "working" });
	w.named("compact").click();
	assert.deepEqual([w.note().startsWith(m.ade_compact_ask()), w.yes()!.textContent, page.focused === cancel(), w.sent.length], [true, m.ade_compact_yes(), true, 0]);
	w.update({ mark: "commanding", compact: { at: 183_616, running: true } });
	w.named("compact").click();
	assert.deepEqual([w.note().startsWith(m.ade_compact_running()), w.yes()!.textContent], [true, m.ade_compact_again()]);
	w.yes()!.click();
	await w.wait();
	assert.deepEqual(w.sent.map((b) => [b.text, b.confirmed]), [["/compact", true]]);
});

test("in ADE a command button says in words what it does, and its /name is in the title", async (t) => {
	const root = new El("html");
	Object.assign(document, { documentElement: root });
	root.dataset.mode = "ade";
	t.after(() => void delete root.dataset.mode);
	const w = mounted();
	await w.wait();
	const told = () => [w.named("compact").textContent, w.named("compact").getAttribute("title")];
	assert.deepEqual(told(), [m.cmd_compact(), "/compact"]);
	assert.deepEqual(w.buttons().map((b) => b.textContent.includes("/")), [false, false, false, false, false]);
	w.update({ mark: "working" });
	assert.equal(w.named("reload").getAttribute("title"), `/reload ${m.cmd_reload_off()}`, "why it is off follows the name");
	root.dataset.mode = "dashboard";
	w.update({ mark: "idle" });
	assert.deepEqual(told(), [`/compact${m.cmd_compact()}`, m.cmd_compact()]);
});

test("in ADE a question closes the box and every command, and says so in the box; a draft stays, with the reason under it", async (t) => {
	const root = new El("html");
	Object.assign(document, { documentElement: root });
	root.dataset.mode = "ade";
	t.after(() => void delete root.dataset.mode);
	const w = mounted(), form = w.root.find((el) => el.tag === "form")[0]!;
	await w.wait();
	w.update({ mark: "waiting", answerable: true });
	assert.deepEqual([w.box.disabled, (w.box as unknown as { placeholder: string }).placeholder, (w.at("cmd-more")[0] as InstanceType<typeof El>).disabled, form.dataset.why], [true, m.ade_answer_first(), true, undefined]);
	w.update();
	w.box.value = "half a thought";
	w.update({ mark: "waiting", answerable: true });
	assert.deepEqual([w.box.value, form.dataset.why], ["half a thought", m.ade_answer_first()]);
	const wide = globalThis.matchMedia;
	t.after(() => void (globalThis.matchMedia = wide));
	globalThis.matchMedia = (() => ({ matches: true })) as never;
	w.update({ mark: "waiting", answerable: true });
	assert.equal((w.box as unknown as { placeholder: string }).placeholder, m.ade_answer_first_short(), "a phone's box has room for the short sentence");
	globalThis.matchMedia = wide;
	assert.equal(await w.composer.sendText("go on"), "refused", "nothing goes past a question");
	w.update();
	assert.deepEqual([w.box.disabled, form.dataset.why, await w.composer.sendText("go on"), w.box.value], [false, undefined, "went", "half a thought"]);
	assert.deepEqual(w.sent, [{ text: "go on", as: "send", clean: true, confirmed: false }]);
});

test("T3: a message of the page's own goes only into an empty editor of a session at rest, and a refusal is said in the page's words", async () => {
	for (const [status, error, says, went] of [[409, "draft", m.cmd_draft(), "refused"], [409, "covered", m.cmd_covered(), "refused"], [409, "unread", m.cmd_unread(), "refused"], [409, "working", m.ade_retry_working(), "refused"], [504, "timeout", m.unsure(), "unsure"]] as const) {
		const w = mounted({ reply: { ok: false, status, body: { error, reason: "the server's own words" } } });
		w.box.value = "half a thought";
		const how = await w.composer.sendText("go on");
		assert.deepEqual([w.note().startsWith(says), w.note().includes("own words"), w.sent[0]!.clean, w.box.value], [true, false, true, "half a thought"], error);
		assert.equal(how, went, error);
	}
});

test("T5: a typed /compact asks as its button does while the agent works or compacts, in both modes, with its words kept; at rest it goes at once", async (t) => {
	const root = new El("html");
	Object.assign(document, { documentElement: root });
	t.after(() => void delete root.dataset.mode);
	const enter = (w: ReturnType<typeof mounted>, text: string, alt = false) => ((w.box as unknown as InstanceType<typeof El>).type(text), (w.box as unknown as InstanceType<typeof El>).bubble("input"), (w.box as unknown as InstanceType<typeof El>).bubble("keydown", { key: "Enter", altKey: alt }));
	for (const mode of ["dashboard", "ade"]) for (const state of [{ mark: "working" }, { compact: { running: true } }]) for (const text of ["/compact", "/compact ", "/compact keep the plan"]) for (const alt of [false, true]) {
		root.dataset.mode = mode;
		const w = mounted(state), at = JSON.stringify([mode, state, text, alt]), asks = mode === "dashboard" ? m.cmd_compact_ask() : state.mark ? m.ade_compact_ask() : m.ade_compact_running();
		enter(w, text, alt);
		assert.deepEqual([w.sent, w.note().startsWith(asks), w.box.value], [[], true, text], at);
		w.yes()!.click();
		await w.wait();
		assert.deepEqual(w.sent, [{ text, as: "send", confirmed: true }], at);
	}
	for (const [more, text] of [[{}, "/compact"], [{ mark: "working" }, "/compactor"], [{ mark: "working" }, "say /compact"]] as const) {
		const w = mounted(more);
		enter(w, text);
		await w.wait();
		assert.deepEqual(w.sent.map((b) => b.text), [text]);
	}
});

test("a page that opens on a question has the same dimmed commands in ADE as when the question came later; elsewhere it asks once the question is over, as before", async (t) => {
	const root = new El("html");
	Object.assign(document, { documentElement: root });
	t.after(() => void delete root.dataset.mode);
	for (const [mode, shows] of [["ade", ["/compact", "/reload", "/model", "/new", "/tree"]], ["dashboard", []]] as const) {
		root.dataset.mode = mode;
		const w = mounted({ mark: "waiting", answerable: true });
		await w.wait();
		assert.deepEqual(w.buttons().map((b) => (mode === "ade" ? b.getAttribute("title")!.split(" ")[0]! : nameOf(b))), shows, mode); // ADE names each in its title
		assert.ok(w.buttons().every((b) => b.getAttribute("aria-disabled") === "true"));
	}
});

test("in ADE the list of commands is one step of the history: Back shuts it, and so does leaving its session, with no step left", async (t) => {
	const h = fakeHistory(popped), root = new El("html"), was = (document as any).documentElement;
	root.dataset.mode = "ade";
	Object.assign(document, { documentElement: root });
	t.after(() => void Object.assign(document, { documentElement: was }));
	const w = mounted(), list = () => w.at("cmd-list")[0]!;
	await w.wait();
	w.at("cmd-more")[0]!.click();
	await rest();
	assert.deepEqual([list().hidden, h.sheets()], [false, 1]);
	h.history.back();
	await rest();
	assert.deepEqual([list().hidden, h.sheets()], [true, 0]);
	w.at("cmd-more")[0]!.click();
	await rest();
	w.composer.dismiss();
	await rest();
	assert.deepEqual([list().hidden, h.sheets()], [true, 0]);
	store.clear();
});

test("the page says when a touch screen's keyboard is open, for the look to fold by", () => {
	const root = new El("html"), was = (document as any).documentElement, listeners = new Set<() => void>();
	const vv = { width: 390, height: 844, scale: 1, offsetTop: 0, addEventListener: (_: string, on: () => void) => void listeners.add(on) }; // as the browser: the same function twice is one listener
	Object.assign(document, { documentElement: root });
	Object.assign(globalThis, { window: { visualViewport: vv, innerHeight: 844 }, matchMedia: () => ({ matches: true }) });
	try {
		mounted();
		const open = () => root.hasAttribute("data-kbd");
		assert.equal(open(), false);
		vv.height = 480;
		listeners.forEach((on) => on());
		assert.equal(open(), true);
		vv.height = 844;
		listeners.forEach((on) => on());
		assert.equal(open(), false);
		const one = listeners.size;
		for (let i = 0; i < 5; i++) mounted();
		assert.equal(listeners.size, one, "a box that is gone leaves no listener on the window, which would keep its whole conversation");
	} finally {
		Object.assign(document, { documentElement: was });
		Object.assign(globalThis, { window: {}, matchMedia: () => ({ matches: false }) });
	}
});

test("收鍵盤 takes the focus off the box, which keeps it until the press lands", async () => {
	const w = mounted();
	const hide = w.at("cmp-hide")[0]!;
	let blurred = 0, held = false;
	(w.box as unknown as { blur(): void }).blur = () => void blurred++;
	(hide as unknown as { onpointerdown(e: object): void }).onpointerdown({ preventDefault: () => (held = true) });
	hide.click();
	assert.deepEqual([hide.textContent, held, blurred], [m.ade_hide_keyboard(), true, 1]);
});

test("a press on / or ＋ leaves the focus in the box until it lands: ADE hides / over an empty box that has no focus, and the press with it", async () => {
	const w = mounted();
	await w.wait();
	const slash = w.at("cmd-slash")[0]!;
	for (const b of [slash, w.at("cmp-attach")[0]!]) {
		let held = false;
		(b as unknown as { onpointerdown(e: object): void }).onpointerdown({ preventDefault: () => (held = true) });
		assert.ok(held);
	}
	w.box.focus();
	slash.click();
	assert.equal(w.at("cmd-list")[0]!.hidden, false);
	assert.equal(document.activeElement, slash, "then the keyboard gives its room to the list");
});

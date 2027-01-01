import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Answer } from "../gui/post.ts";
import type { NetRoute } from "../gui/router.ts";
import type { Net, Unit } from "../src/net.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// The page follows an agent from session to session (docs/specs/2026-12-24-ade.md §3): the open session page, the route `a/<agent id>`, and the unsent words, which arrive once in the successor's box and are never sent by it.
sessionGlobals();
Object.assign(globalThis, { innerWidth: 1200 });
/** A tab's storage: its keys are the slots, as the browser's are. */
const storage = Object.create({
	getItem(k: string) { return (this as unknown as Record<string, string>)[k] ?? null; },
	setItem(k: string, v: string) { (this as unknown as Record<string, string>)[k] = v; },
	removeItem(k: string) { delete (this as unknown as Record<string, string>)[k]; },
}) as Record<string, string>;
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
/** The page's clock and timers: a test moves them. */
const clock = { now: Date.now(), timers: [] as { at: number; fn(): void }[] };
Date.now = () => clock.now;
Object.assign(globalThis, { setTimeout: (fn: () => void, ms = 0) => { const t = { at: clock.now + ms, fn }; clock.timers.push(t); return t; }, clearTimeout: (t: unknown) => void (clock.timers = clock.timers.filter((x) => x !== t)) });
const pass = (ms: number) => { clock.now += ms; for (const t of clock.timers.filter((x) => x.at <= clock.now)) (clearTimeout(t as never), t.fn()); };
const { learn, sessionOf } = await import("../gui/agent.ts");
const { carryDrafts, draftOf, joinDraft, mountComposer } = await import("../gui/composer.ts");
const { mountFocus } = await import("../gui/views.ts");
const { docHooks } = await import("../gui/doc.ts");
const { hotkeyOf } = await import("../gui/hotkeys.ts");
const { m } = await import("../gui/paraglide/messages.js");
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";

const unit = (key: string, o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: "api-main", role: "main", mark: "idle", subs: [], ...o });
const netOf = (...units: Unit[]): Net => ({ bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units }] }] });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done)); pass(0); };
/** The session after `from` in the line of `agent`. */
const next = (key: string, agent: string, step: number, from: string) => unit(key, { agent, step, from });
const box = (key: string, root = new El("div"), upload?: (file: File) => Promise<Answer>) => {
	const posts: { action: string; reply(status: number, body?: Answer["body"]): Promise<void> }[] = [];
	page.body.append(root);
	const c = mountComposer(root as never, key, (action) => new Promise<Answer>((done) => void posts.push({ action, reply: (status, body = {}) => (done({ ok: status < 400, status, body }), settle()) })), upload);
	c.update({ name: key, control: true, live: true, mark: "idle", online: true });
	const el = c.box as unknown as El;
	return { root, el, posts, take: c.takeQueue, note: () => root.querySelector(".cmp-note")!.textContent, type: (text: string) => { el.value = text; el.bubble("input"); }, enter: () => el.bubble("keydown", { key: "Enter" }) };
};
beforeEach(() => {
	page.body.replaceChildren();
	page.focused = undefined;
	clock.timers = [];
	for (const slot of Object.keys(storage)) delete storage[slot];
});

/** The focus views as main.ts mounts them; `writes` are the requests the page sent, by session. */
async function views(route: NetRoute, first: Net, answer: Answer = { ok: true, status: 200, body: {} }, ade = false, more: { sheet?: Pick<import("../gui/views.ts").FocusDeps, "reading" | "loadSheet">; /** The page before the first. */ older?: object[]; commands?: object[]; /** Answers in place of `answer`, when the test says. */ reply?(): Promise<Answer> } = {}) {
	const ids = ["ws-view", "session-view", "dossier", "crumbs", "stage"].map((id) => { const el = new El("div"); el.setAttribute("id", id); return el; });
	page.body.replaceChildren(...ids); // one page at a time
	const writes: string[] = [], followed: NetRoute[] = [], terminals: string[] = [];
	const data = (key: string) => ({ older: async () => ({ items: more.older ?? [] }), latest: async () => ({ items: [] }), entry: async () => undefined, post: async (action: string) => (action === "commands" ? { ok: true, status: 200, body: more.commands ? { commands: more.commands } : {} } : (writes.push(`${key} ${action}`), more.reply?.() ?? answer)) });
	let now = route;
	const focus = mountFocus({ ...more.sheet, follow: (next) => { followed.push(next); const before = now; focus.show((now = next), before); }, data: data as never, restart() {}, openTile() {}, embedTerminal: async (key, _name, host) => {
		const sink = new El("textarea");
		sink.setAttribute("class", "term-sink");
		(host as unknown as El).replaceChildren(sink);
		return terminals.push(key), () => {};
	}, online: () => true, ade: () => ade });
	const snapshot = async (net: Net) => { learn(net); focus.net(net); await settle(); };
	learn(first);
	focus.show(route, route);
	await snapshot(first);
	const field = () => ids[1]!.querySelector(".composer textarea")!, open = (to: NetRoute) => { const before = now; focus.show((now = to), before); return settle(); };
	return { focus, snapshot, open, view: ids[1]!, sheet: ids[2]!, row: () => ids[1]!.querySelector(".cmp-row")!, crumbs: () => ids[3]!.textContent, enter: () => field().bubble("keydown", { key: "Enter" }), writes, followed, terminals, box: field, note: () => ids[1]!.querySelector(".cmp-note")!.textContent, type: (text: string) => { field().value = text; field().bubble("input"); } };
}

test("a tab that dropped over 200 turns still wakes the dirty context sheet before restarting history", async () => {
	const { mountLoaded } = await import("../gui/loaded.ts");
	let reads = 0;
	const v = await views({ view: "session", ws: "w", key: "loaded" }, netOf(unit("loaded")), undefined, true, { sheet: {
		loadSheet: async () => mountLoaded, reading: { labels: async () => undefined, read: async () => { ++reads; return { old: "pi" }; } },
	} });
	v.focus.details(true); await settle(); assert.equal(reads, 1);
	page.hidden = true;
	try {
		v.sheet.querySelector(".load-open")!.click(); await settle();
		for (let i = 0; i < 201; ++i) v.focus.history({ key: "loaded", items: [{ kind: "assistant", id: String(i) }] });
		assert.equal(reads, 1);
	} finally { page.hidden = false; }
	v.focus.wake(); await settle(); assert.equal(reads, 2); v.focus.details(false);
});

test("a page left open on a main through a rotation and then a handover shows the live session with its draft, and sends nothing", async () => {
	const v = await views({ view: "session", ws: "w", key: "s1" }, netOf(unit("s1")));
	v.type("look at the parser");
	await v.snapshot(netOf()); // the pane is between two sessions
	assert.deepEqual([v.followed, draftOf("s1")], [[], "look at the parser"]);
	await v.snapshot(netOf(next("s2", "s1", 1, "s1")));
	assert.deepEqual([v.followed.at(-1), v.box().value, v.note()], [{ view: "session", ws: "w", key: "s2" }, "look at the parser", m.agent_went_on()]);
	v.type("look at the parser, then the lexer");
	await v.snapshot(netOf(next("s2", "s1", 1, "s1"), next("s3", "s1", 2, "s2")));
	assert.equal(v.followed.length, 1, "the one that hands over keeps its page until it is gone");
	await v.snapshot(netOf(next("s3", "s1", 2, "s2")));
	assert.deepEqual([v.followed.at(-1), v.box().value], [{ view: "session", ws: "w", key: "s3" }, "look at the parser, then the lexer"]);
	assert.deepEqual([draftOf("s1"), draftOf("s2"), draftOf("s3"), v.writes], ["", "", "look at the parser, then the lexer", []]);
});

test("the route a/<agent> shows the successor as soon as it stands, by any session's id, and stays on the last one while none does", async () => {
	const v = await views({ view: "agent", agent: "r1" }, netOf(unit("r1")));
	v.type("half a sentence");
	await v.snapshot(netOf(unit("r1"), next("r2", "r1", 1, "r1")));
	assert.deepEqual([v.box().value, draftOf("r1"), v.followed], ["half a sentence", "", []], "the address stays");
	assert.deepEqual(sessionOf("r2"), { view: "session", ws: "w", key: "r2" });
	await v.snapshot(netOf());
	assert.equal(sessionOf("r1")?.key, "r2");
	assert.equal(v.box().value, "half a sentence");
});

test("the route a/<agent>: a pane that moved to another workspace moves the page's way back; a handover called off brings the page and the words back", async () => {
	const elsewhere = (n: Net): Net => ({ bases: [{ ...n.bases[0]!, id: "w2", label: "other" }] });
	const v = await views({ view: "agent", agent: "c1" }, netOf(unit("c1")));
	await v.snapshot(elsewhere(netOf(unit("c1"))));
	assert.match(v.crumbs(), /other/);
	await v.snapshot(netOf(unit("c1"), next("c2", "c1", 1, "c1")));
	v.type("for the agent");
	await v.snapshot(netOf(unit("c1"), unit("c2")));
	assert.deepEqual([v.box().value, draftOf("c2"), sessionOf("c1")?.key, sessionOf("c2")?.key], ["for the agent", "", "c1", "c2"]);
});

test("after /new the page stays where it is, and so do the words", async () => {
	const v = await views({ view: "session", ws: "w", key: "n1" }, netOf(unit("n1")));
	v.type("for the old one");
	await v.snapshot(netOf(unit("n2")));
	assert.deepEqual([v.followed, draftOf("n1"), draftOf("n2")], [[], "for the old one", ""]);
});

test("F1: an earlier session of the agent that is resumed is not where it goes on: the page and the words stay, for the one right before and for one the page never saw", async () => {
	const v = await views({ view: "session", ws: "w", key: "b2" }, netOf(next("b2", "b1", 1, "b1")));
	v.type("for the new session only");
	await v.snapshot(netOf(unit("b1")));
	assert.deepEqual([v.followed, draftOf("b1"), draftOf("b2")], [[], "", "for the new session only"]);
	const late = await views({ view: "session", ws: "w", key: "q4" }, netOf(next("q4", "q1", 3, "q3")));
	late.type("for q4");
	await late.snapshot(netOf(next("q2", "q1", 1, "q1")));
	assert.deepEqual([late.followed, draftOf("q2"), draftOf("q4")], [[], "", "for q4"]);
});

test("F2: a send Herdr did not confirm comes along as that, never as not sent", async () => {
	const v = await views({ view: "session", ws: "w", key: "g1" }, netOf(unit("g1")), { ok: false, status: 504, body: {} });
	v.type("deploy it");
	v.enter();
	await settle();
	await v.snapshot(netOf(next("g2", "g1", 1, "g1")));
	assert.deepEqual([v.box().value, v.note(), v.writes], ["deploy it", m.unsure(), ["g1 input"]]);
});

test("F3: a page that shows the terminal shows the successor's, without the keyboard, which stays where he types", async () => {
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }) });
	try {
		for (const [i, typing] of [true, false].entries()) {
			const [a, b] = [`t${i}a`, `t${i}b`], v = await views({ view: "session", ws: "w", key: a }, netOf(unit(a)));
			v.focus.terminal(a);
			await settle();
			assert.equal(page.activeElement.className, "term-sink", "his own switch gives it the keyboard");
			const answer = new El("input");
			page.body.append(answer);
			page.focused = typing ? answer : undefined;
			await v.snapshot(netOf(next(b, a, 1, a)));
			assert.deepEqual([v.terminals, page.activeElement === (typing ? answer : page.body)], [[a, b], true]);
		}
	} finally {
		sessionGlobals();
	}
});

test("F3: he types in the terminal while the page goes on: his next keys are neither the new terminal's nor the page's, until he puts the focus somewhere", async () => {
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }) });
	try {
		const v = await views({ view: "session", ws: "w", key: "h1" }, netOf(unit("h1")));
		v.focus.terminal("h1");
		await settle();
		await v.snapshot(netOf(next("h2", "h1", 1, "h1")));
		const at = page.activeElement, press = (key: string) => hotkeyOf({ key, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false, target: page.activeElement }, false);
		assert.deepEqual([v.terminals, at.className === "term-sink", press(" "), press("f")], [["h1", "h2"], false, undefined, undefined]);
		at.bubble("blur"); page.focused = undefined;
		assert.deepEqual([at.getAttribute("data-hush"), at.getAttribute("tabindex"), press(" ")], [null, null, "next"]);
	} finally {
		sessionGlobals();
	}
});

test("F3: the keyboard goes along only from box to box", async () => {
	const v = await views({ view: "session", ws: "w", key: "k1" }, netOf(unit("k1")));
	page.focused = v.box();
	await v.snapshot(netOf(next("k2", "k1", 1, "k1")));
	assert.ok(page.activeElement === v.box(), "he goes on typing");
	page.focused = undefined;
	await v.snapshot(netOf(next("k3", "k1", 2, "k2")));
	assert.ok(page.activeElement === page.body);
});

test("F4: between two sessions the box stays open with one sentence and sends nothing; what is typed then arrives in the successor's", async () => {
	const v = await views({ view: "session", ws: "w", key: "o1" }, netOf(unit("o1")));
	v.focus.history({ key: "o1", state: "live", items: [] } as never);
	v.type("half a ");
	page.focused = v.box();
	const was = v.box();
	await v.snapshot(netOf());
	v.focus.history({ key: "o1", state: "recent", items: [] } as never);
	assert.deepEqual([v.row().hidden, v.box().disabled, v.note(), page.activeElement === was], [false, false, m.blocked_soon(), true]);
	v.type("half a sentence");
	v.enter();
	pass(15_000);
	await v.snapshot(netOf(next("o2", "o1", 1, "o1")));
	assert.deepEqual([v.box().value, v.writes, page.activeElement === v.box()], ["half a sentence", [], true]);
});

test("F4: with no successor after 20 seconds the box closes by itself and keeps the words; a session that is no main closes at once", async () => {
	const v = await views({ view: "session", ws: "w", key: "y1" }, netOf(unit("y1")));
	v.type("kept");
	await v.snapshot(netOf());
	v.focus.history({ key: "y1", state: "recent", items: [] } as never);
	pass(19_000);
	assert.equal(v.row().hidden, false);
	pass(1000);
	assert.deepEqual([v.row().hidden, v.box().disabled, draftOf("y1")], [true, true, "kept"]);
	const other = await views({ view: "session", ws: "w", key: "y2" }, netOf(unit("y2", { role: "member" })));
	await other.snapshot(netOf());
	other.focus.history({ key: "y2", state: "recent", items: [] } as never);
	assert.equal(other.row().hidden, true);
});

test("F5: a file refused around the change is told in the successor's box, whichever came first", async () => {
	const refused: Answer = { ok: false, status: 409, body: { reason: "This session is no longer live in a pane." } }, file = (name: string) => ({ name, size: 9 });
	learn(netOf(unit("u1")));
	const old = box("u1", undefined, async (f) => (f.name === "1.png" ? (learn(netOf(next("u2", "u1", 1, "u1"))), { ok: true, status: 200, body: { path: "/up/1.png" } }) : refused));
	old.type("see these");
	old.el.bubble("paste", { clipboardData: { files: [file("1.png"), file("2.png")] } });
	old.root.remove(); // the page went on
	await settle();
	carryDrafts();
	const at = box("u2");
	assert.match(at.el.value, /see these/);
	assert.match(at.el.value, /\/up\/1\.png/);
	assert.equal(at.note(), refused.body.reason);
	let reply!: (a: Answer) => void;
	learn(netOf(unit("v1")));
	const late = box("v1", undefined, () => new Promise((done) => (reply = done)));
	late.type("what is this?");
	late.el.bubble("paste", { clipboardData: { files: [file("shot.png")] } });
	learn(netOf(next("v2", "v1", 1, "v1")));
	carryDrafts();
	late.root.remove();
	const to = box("v2");
	reply(refused);
	await settle();
	assert.deepEqual([to.el.value, to.note()], ["what is this?", refused.body.reason]);
});

test("F5: a command button's late answer is told in the successor's box", async () => {
	let reply!: (a: Answer) => void;
	learn(netOf(unit("j1")));
	const root = new El("div");
	page.body.append(root);
	const c = mountComposer(root as never, "j1", (action) => (action === "commands" ? Promise.resolve({ ok: true, status: 200, body: { commands: [{ name: "compact", source: "builtin" }] } }) : new Promise<Answer>((done) => (reply = done))), undefined, { commands: { row: false, terminal() {} } });
	c.update({ name: "j1", control: true, live: true, mark: "idle", online: true, commands: true });
	await settle();
	c.commands()[0]!.run();
	root.remove();
	learn(netOf(next("j2", "j1", 1, "j1")));
	const at = box("j2");
	reply({ ok: false, status: 409, body: { reason: "The pane moved to another session." } });
	await settle();
	assert.equal(at.note(), "The pane moved to another session.");
});

test("a file stored, and queued messages taken back, after the page went on: both arrive in the successor's box", async () => {
	let reply!: (a: Answer) => void;
	learn(netOf(unit("w1")));
	const old = box("w1", undefined, () => new Promise((done) => (reply = done)));
	old.el.bubble("paste", { clipboardData: { files: [{ name: "a.png", size: 9 }] } });
	void old.take();
	old.root.remove();
	learn(netOf(next("w2", "w1", 1, "w1")));
	const at = box("w2");
	reply({ ok: true, status: 200, body: { path: "/up/a.png" } });
	await settle();
	assert.match(at.el.value, /\/up\/a\.png/);
	learn(netOf(unit("z1")));
	const queue = box("z1");
	void queue.take();
	queue.root.remove();
	learn(netOf(next("z2", "z1", 1, "z1")));
	const to = box("z2");
	await queue.posts.find((p) => p.action === "dequeue")!.reply(200, { text: "the queued one" });
	assert.equal(to.el.value, "the queued one");
});

test("F6: a session that was over when he opened it stays open, also right after the page went on from it; an entry link whose session ends while it is open goes on", async () => {
	const now = netOf(next("e2", "e1", 1, "e1")), v = await views({ view: "session", ws: "w", key: "e1" }, netOf(unit("e1")));
	await v.snapshot(now);
	assert.equal(v.followed.length, 1);
	await v.open({ view: "session", ws: "w", key: "e1" });
	await v.snapshot(now);
	assert.equal(v.followed.length, 1);
	const link = await views({ view: "session", ws: "w", key: "e1", at: "entry" }, now);
	assert.deepEqual(link.followed, []);
	const lived = await views({ view: "session", ws: "w", key: "e2", at: "entry" }, now);
	await lived.snapshot(netOf(next("e3", "e1", 2, "e2")));
	assert.deepEqual(lived.followed, [{ view: "session", ws: "w", key: "e3" }]);
});

test("F8: of two live successors the page takes the same one in either tab order", () => {
	const a = next("x2", "x1", 1, "x1"), b = next("x3", "x1", 1, "x1");
	learn(netOf(a, b));
	const one = sessionOf("x1")?.key;
	learn(netOf(b, a));
	assert.deepEqual([one, sessionOf("x1")?.key], ["x3", "x3"]);
});

test("words go in front of those the successor's box has, once however many boxes and snapshots there are", () => {
	learn(netOf(unit("d1")));
	const old = box("d1"), second = box("d1");
	old.type("the old words");
	learn(netOf(next("d2", "d1", 1, "d1")));
	const at = box("d2");
	at.type("the new ones");
	for (let i = 0; i < 3; i++) carryDrafts();
	assert.deepEqual([old.el.value, second.el.value, at.el.value], ["", "", "the old words\n\nthe new ones"]);
	assert.deepEqual([old, second, at].flatMap((c) => c.posts.filter((p) => p.action === "input")), []);
});

test("words on their way when the session ends: taken, they are gone; refused, they arrive unsent with the reason", async () => {
	for (const [i, status] of [200, 409].entries()) {
		const [a, b] = [`f${i}a`, `f${i}b`];
		learn(netOf(unit(a)));
		const old = box(a);
		old.type("go");
		old.enter();
		old.type("go\nand then this");
		old.root.remove();
		learn(netOf(next(b, a, 1, a)));
		carryDrafts();
		const at = box(b);
		assert.equal(at.el.value, "and then this", "what was not sent goes at once");
		await old.posts.find((p) => p.action === "input")!.reply(status, { reason: "The pane moved to another session." });
		assert.deepEqual([at.el.value, draftOf(a)], [status === 200 ? "and then this" : "go\n\nand then this", ""]);
		if (status === 409) assert.equal(at.note(), "The pane moved to another session.");
		assert.equal(at.posts.filter((p) => p.action === "input").length, 0);
	}
});

test("a session nobody has open, and a page loaded again: the draft is in the successor's box when that is opened", () => {
	learn(netOf(next("h2", "h1", 1, "h1")));
	joinDraft("h2", "left here");
	storage["sb-draft:i2"] = "from before the reload"; // no snapshot of this load ever named i2
	learn(netOf(next("h3", "h1", 2, "h2"), next("i3", "i1", 2, "i2")));
	carryDrafts();
	assert.deepEqual([box("h3").el.value, box("i3").el.value, draftOf("h2"), draftOf("i2")], ["left here", "from before the reload", "", ""]);
});

const read = (key: string) => ({ key, reset: true, state: "live", items: [] }) as never;
const pageKey = (key: string) => hotkeyOf({ key, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false, target: page.activeElement }, false);

test("F001: in ADE he goes on typing in the box he was in once the new session's conversation is here", async () => {
	const v = await views({ view: "agent", agent: "ty1" }, netOf(unit("ty1")), undefined, true);
	v.focus.history(read("ty1"));
	v.box().focus();
	assert.ok(page.activeElement === v.box());
	await v.snapshot(netOf(next("ty2", "ty1", 1, "ty1")));
	assert.ok(page.activeElement !== v.box(), "the conversation is still on its way");
	await v.snapshot(netOf(next("ty3", "ty1", 2, "ty2")));
	v.focus.history(read("ty3"));
	assert.ok(page.activeElement === v.box(), "through two changes in a row");
});

test("F001: what he types while the new session's box takes nothing yet is no key of the page's", async () => {
	const v = await views({ view: "agent", agent: "tq1" }, netOf(unit("tq1")), undefined, true);
	v.focus.history(read("tq1"));
	v.box().focus();
	await v.snapshot(netOf(next("tq2", "tq1", 1, "tq1")));
	assert.deepEqual([pageKey(" "), pageKey("f")], [undefined, undefined]);
});

test("F001: a place he chose himself meanwhile keeps the focus, and he who was in no box gets none", async () => {
	const v = await views({ view: "agent", agent: "tz1" }, netOf(unit("tz1")), undefined, true), other = new El("input");
	page.body.append(other);
	v.focus.history(read("tz1"));
	v.box().focus();
	await v.snapshot(netOf(next("tz2", "tz1", 1, "tz1")));
	other.focus();
	v.focus.history(read("tz2"));
	assert.ok(page.activeElement === other);
	page.focused = undefined;
	await v.snapshot(netOf(next("tz3", "tz1", 2, "tz2")));
	v.focus.history(read("tz3"));
	assert.ok(page.activeElement === page.body);
});

test("he leaves the box for an empty spot of the page while the agent goes on: the new box takes no focus, and the keys are the page's", async () => {
	const v = await views({ view: "agent", agent: "tv1" }, netOf(unit("tv1")), undefined, true);
	v.focus.history(read("tv1"));
	v.box().focus();
	await v.snapshot(netOf(next("tv2", "tv1", 1, "tv1")));
	page.focused = undefined;
	v.focus.history(read("tv2"));
	assert.deepEqual([page.activeElement === page.body, pageKey(" ")], [true, "next"]);
});

test("RR-F001: a place he chose while the new session is late keeps the focus through one more change", async () => {
	const v = await views({ view: "agent", agent: "tw1" }, netOf(unit("tw1")), undefined, true), other = new El("input");
	page.body.append(other);
	v.focus.history(read("tw1"));
	v.box().focus();
	await v.snapshot(netOf(next("tw2", "tw1", 1, "tw1")));
	other.focus();
	await v.snapshot(netOf(next("tw3", "tw1", 2, "tw2")));
	assert.ok(page.activeElement === other, "while it is late");
	v.focus.history(read("tw3"));
	assert.ok(page.activeElement === other, "and once it is here");
});

test("RR-F002: a new session that opens on a question gives him the box back once the box takes words", async (t) => {
	const html = new El("html");
	Object.assign(page, { documentElement: html });
	html.dataset.mode = "ade";
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }) });
	t.after(() => (sessionGlobals(), void Object.assign(page, { documentElement: undefined })));
	const v = await views({ view: "agent", agent: "tv1" }, netOf(unit("tv1")), undefined, true), other = new El("input");
	page.body.append(other);
	const asks = (key: string, agent: string, step: number, from: string, mark: Unit["mark"]) => netOf({ ...next(key, agent, step, from), mark });
	v.focus.history(read("tv1"));
	v.box().focus();
	await v.snapshot(asks("tv2", "tv1", 1, "tv1", "waiting"));
	v.focus.history(read("tv2"));
	assert.equal(v.box().disabled, true);
	await v.snapshot(asks("tv2", "tv1", 1, "tv1", "idle"));
	assert.ok(page.activeElement === v.box());
	await v.snapshot(asks("tv3", "tv1", 2, "tv2", "waiting"));
	v.focus.history(read("tv3"));
	other.focus();
	await v.snapshot(asks("tv3", "tv1", 2, "tv2", "waiting"));
	page.focused = undefined;
	await v.snapshot(asks("tv3", "tv1", 2, "tv2", "idle"));
	assert.ok(page.activeElement === page.body, "he went somewhere else meanwhile, and left it");
	sessionGlobals();
	v.box().focus();
	await v.snapshot(asks("tv4", "tv1", 3, "tv3", "waiting"));
	v.focus.history(read("tv4"));
	await v.snapshot(asks("tv4", "tv1", 3, "tv3", "idle"));
	assert.ok(page.activeElement !== v.box(), "on a touch screen the keyboard went with the question, and does not open again by itself");
});

test("F005: in ADE the details sheet takes the focus, and gives it back to its button when it closes", async () => {
	const v = await views({ view: "agent", agent: "sh1" }, netOf(unit("sh1")), undefined, true), button = v.view.querySelector(".head-info")!, other = new El("input");
	page.body.append(other);
	v.focus.history(read("sh1"));
	button.focus();
	button.click();
	assert.ok(page.activeElement === v.sheet.querySelector(".d-x"));
	v.focus.details(false);
	assert.ok(page.activeElement === button);
	button.click();
	other.focus();
	v.focus.details(false);
	assert.ok(page.activeElement === other, "he is somewhere else by now");
	const more = Object.assign(new El("button"), { className: "pz-more" }); // beside 掛起 its button stands under ⋯
	page.body.append(more);
	button.click();
	v.focus.details(false);
	assert.ok(page.activeElement === more);
	more.remove();
	const plain = await views({ view: "session", ws: "w", key: "sh2" }, netOf(unit("sh2")));
	page.focused = undefined;
	plain.view.querySelector(".head-info")!.click();
	assert.ok(page.activeElement === page.body, "the other modes' dossier is as before");
});

test("in ADE a document opens in the sheet beside the conversation, covers it only once he enlarges it, and leads back a step at a time", async () => {
	Object.assign(globalThis, { IntersectionObserver: class { observe() {} disconnect() {} } });
	docHooks.load = async () => ({ text: "# Plan\n\nShip it." });
	const card = (cap: string, display: string) => ({ cap, display, kind: "text" as const, reason: "Plan ready", revision: 1, onScreen: true }), docs = [card("plan", "docs/plan.md"), card("notes", "docs/notes.md")];
	const v = await views({ view: "agent", agent: "ds1" }, netOf(unit("ds1", { docs })), undefined, true), at = () => [v.sheet.dataset.doc, v.sheet.classList.contains("full")], part = (cls: string) => v.sheet.querySelector(`.${cls}`)!, row = (n: number) => v.sheet.all((x) => x.classes.has("d-doc"))[n]!;
	v.focus.history(read("ds1"));
	v.view.querySelector(".head-info")!.click();
	row(0).click();
	await settle();
	assert.deepEqual([at(), part("ds-name").textContent, part("d-view").textContent.includes("Ship it.")], [["beside", true], "plan.md", true]);
	assert.ok(page.activeElement === part("ds-back"));
	assert.equal(v.view.querySelectorAll(".comms-in").length, 1, "the conversation stays");
	part("ds-size").click();
	const field = new El("textarea"), body = part("doc-tile");
	body.append(field);
	field.focus();
	const step = () => (assert.equal(v.focus.docStep(), true), at());
	assert.deepEqual([step(), page.activeElement === part("ds-back"), step(), step()], [["wide", true], true, ["beside", true], [undefined, true]], "out of the field, then smaller, then the facts");
	assert.ok(page.activeElement === row(0), "on the document he came from");
	assert.equal(v.focus.docStep(), false, "the next Escape closes the sheet");
	row(0).click();
	assert.ok(part("doc-tile").contains(field), "what he typed is still there");
	await v.snapshot(netOf(unit("ds2", { agent: "ds1", step: 1, from: "ds1", docs })));
	assert.deepEqual([at(), part("doc-tile").contains(field)], [["beside", true], true], "the agent goes on in another session: the document stays");
	part("ds-x").click();
	assert.deepEqual(at(), [undefined, false]);
	await v.open({ view: "session", ws: "w", key: "other" });
	assert.equal(part("d-view").hidden, true, "no document over another agent");
	await v.open({ view: "agent", agent: "ds1" });
	v.focus.history(read("ds2"));
	v.view.querySelector(".head-info")!.click();
	row(1).click();
	const shown = () => v.sheet.all((x) => x.classes.has("doc-tile")).filter((t) => !t.hidden);
	assert.deepEqual([shown().length, shown()[0]!.contains(field)], [1, false], "another document alone");
	part("ds-back").click();
	row(0).click();
	assert.deepEqual([shown().length, shown()[0]!.contains(field)], [1, true], "and what he typed in the first came through all of it");
	const box = v.view.querySelector(".composer textarea")!;
	box.focus();
	assert.deepEqual([step(), page.activeElement === box], [[undefined, true], true], "from the message box a step leaves the focus there");
	const on = row(1);
	on.focus();
	const redrawn = async (cards: typeof docs) => (await v.snapshot(netOf(unit("ds2", { agent: "ds1", step: 1, from: "ds1", docs: cards }))), page.activeElement);
	assert.ok((await redrawn([...docs])) === on, "a snapshot that changes no row draws none");
	assert.ok((await redrawn([card("new", "docs/new.md"), ...docs])) === row(2) && row(2).textContent.includes("notes.md"), "one that does keeps his place");
	await redrawn([docs[1]!]);
	assert.equal(v.sheet.all((x) => x.classes.has("doc-tile")).length, 2, "an agent that loads again lists its documents again: nothing goes yet");
	row(0).click();
	assert.equal(v.sheet.all((x) => x.classes.has("doc-tile")).length, 1, "a document that is no longer listed goes");
	part("ds-size").click();
	Object.assign(part("ds-size"), { offsetWidth: 0 });
	assert.deepEqual(step(), [undefined, true], "in a window made narrow the larger size is no step of its own");
	row(0).click();
	part("ds-x").click();
	v.focus.history({ key: "ds2", items: [{ id: "sd", kind: "assistant", text: "", at: "2026-12-25T06:00:00.000Z", tools: [{ id: "t-sd", name: "show_doc", summary: "docs/notes.md", args: "{}" }] }] } as never);
	const link = v.view.querySelector("button.open")!;
	link.focus();
	link.click();
	assert.deepEqual(at(), ["beside", true], "from the conversation it opens in the same sheet");
	assert.deepEqual([step(), page.activeElement === link], [[undefined, false], true], "and a step leads back to where he pressed");
	delete docHooks.load;
});

/** He types: each key goes to what has the focus, as a browser sends it. Those that nothing takes are given back. */
const keys = (text: string) => [...text].filter((ch) => {
	const at = page.activeElement;
	if (at.tagName !== "textarea" || at.disabled || at.closest("[inert]")) return true;
	at.value = at.value.slice(0, at.selectionStart) + ch + at.value.slice(at.selectionEnd);
	at.selectionStart = at.selectionEnd = at.selectionStart + 1;
	at.bubble("input");
	return false;
}).join("");
/** ADE on `key`, with the focus in its box. */
async function typing(key: string, more?: Parameters<typeof views>[4]) {
	const v = await views({ view: "agent", agent: key }, netOf(unit(key)), undefined, true, more), pages = () => v.view.querySelectorAll(".comms-in").length;
	v.focus.history(read(key));
	v.box().focus();
	return { ...v, pages, /** A snapshot, and nothing of what follows from it. */ told: (net: Net) => (learn(net), v.focus.net(net)), here: () => page.activeElement === v.box() && pages() === 1 };
}

test("P2-1: every key he presses while the agent goes on in a new session is in its box, in order, and none is sent", async () => {
	const v = await typing("kl1");
	let lost = keys("of th");
	v.told(netOf(next("kl2", "kl1", 1, "kl1")));
	lost += keys("e");
	await settle();
	lost += keys(" ses");
	page.activeElement.bubble("keydown", { key: "Enter" });
	v.focus.history(read("kl2"));
	lost += keys("sio");
	await settle();
	lost += keys("n");
	assert.deepEqual([lost, v.box().value, v.writes, v.here(), draftOf("kl1"), draftOf("kl2")], ["", "of the session", [], true, "", "of the session"]);
});

test("P2-1: the caret stays where it was in his words, through two changes in a row", async () => {
	const v = await typing("km1");
	keys("abcd");
	v.box().selectionStart = v.box().selectionEnd = 2;
	v.told(netOf(next("km2", "km1", 1, "km1")));
	let lost = keys("1");
	await settle();
	lost += keys("2");
	v.told(netOf(next("km3", "km1", 2, "km2")));
	lost += keys("3");
	await settle();
	v.focus.history(read("km3"));
	lost += keys("4");
	assert.deepEqual([lost, v.box().value, v.here(), v.note()], ["", "ab1234cd", true, m.agent_went_on()]);
});

test("P2-1: a composition that is open while the agent goes on ends in the box it began in, which nothing touches, and its words come along", async () => {
	const v = await typing("kn1");
	keys("先看");
	const was = page.activeElement, now = netOf(next("kn2", "kn1", 1, "kn1"));
	was.bubble("compositionstart");
	was.value = "先看退";
	await v.snapshot(now);
	v.focus.history(read("kn2"));
	await v.snapshot(now);
	assert.deepEqual([page.activeElement === was, was.isConnected, was.value], [true, true, "先看退"]);
	[was.value, was.selectionStart, was.selectionEnd] = ["先看退款", 4, 4];
	was.bubble("compositionend");
	await settle();
	assert.deepEqual([v.here(), page.activeElement === was, keys("吧"), v.box().value], [true, false, "", "先看退款吧"]);
});

test("P2-1: he goes to another agent before the new session is here: his words are in the one his agent went on in", async () => {
	const v = await typing("ko1"), both = netOf(next("ko2", "ko1", 1, "ko1"), unit("kp1"));
	keys("for ko");
	await v.snapshot(both);
	await v.open({ view: "session", ws: "w", key: "kp1" });
	v.focus.history(read("kp1"));
	assert.deepEqual([draftOf("ko2"), v.box().value, v.pages(), v.writes], ["for ko", "", 1, []]);
});

test("P2-1: a send that is refused while the agent goes on is told in the new session's box, with its words", async () => {
	let reply!: (a: Answer) => void;
	const v = await typing("kq1", { reply: () => new Promise((done) => (reply = done)) });
	keys("deploy it");
	v.enter();
	await v.snapshot(netOf(next("kq2", "kq1", 1, "kq1")));
	reply({ ok: false, status: 409, body: { reason: "The pane moved to another session." } });
	await settle();
	v.focus.history(read("kq2"));
	assert.deepEqual([v.box().value, v.note(), v.writes, v.here()], ["deploy it", "The pane moved to another session.", ["kq1 input"], true]);
});

/** The page in ADE on one agent whose last answer is `items`' last: its error card, and what the /compact button says. */
async function stopped(t: { after(fn: () => void): void }, key: string, items: object[], more: { older?: object[]; commands?: object[] } = {}) {
	const html = new El("html");
	Object.assign(page, { documentElement: html, createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment") });
	html.dataset.mode = "ade";
	t.after(() => void Object.assign(page, { documentElement: undefined }));
	const v = await views({ view: "agent", agent: key }, netOf(unit(key)), undefined, true, more);
	v.focus.history({ ...(read(key) as object), items, ...(more.older && { before: "older" }) } as never);
	const card = () => v.view.all((el) => el.classes.has("ade-error"))[0];
	return { ...v, card, again: () => card()?.all((el) => el.tagName === "button" && el.textContent === m.ade_retry())[0], add: (item: object) => v.focus.history({ key, items: [item] } as never) };
}
const failed = { id: "x1", kind: "assistant", text: "", at: "2026-12-24T08:00:00.000Z", stop: "error", error: "529 overloaded" };

test("the error card shows while the agent does nothing, and `Try again` posts to the session on the page, once", async (t) => {
	const v = await stopped(t, "er1", [failed]);
	for (const [mark, shows] of [["idle", true], ["error", true], ["unknown", true], ["working", false], ["commanding", false], ["waiting", false], ["idle", true]] as const) {
		await v.snapshot(netOf(unit("er1", { mark })));
		assert.equal(Boolean(v.card()), shows, mark);
	}
	v.again()!.click();
	await settle();
	assert.deepEqual(v.writes, ["er1 input"]);
	v.again()!.click();
	await settle();
	assert.deepEqual(v.writes, ["er1 input"]);
});

test("T6: a message of his or a compaction after the error takes its card away", async (t) => {
	for (const [key, item] of [["er2", { id: "u1", kind: "user", text: "go on" }], ["er3", { id: "d1", kind: "divider", type: "compaction", text: "gone" }]] as const) {
		const v = await stopped(t, key, [failed]);
		assert.ok(v.card(), key);
		v.add(item);
		assert.equal(v.card(), undefined, key);
	}
});

test("T7: the tokens show near pi's point; while the end of the log is not mounted, or after a compaction, nobody knows them", async (t) => {
	const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [], watcher = globalThis.IntersectionObserver;
	Object.assign(globalThis, { IntersectionObserver: class { constructor(on: (typeof seen)[number]) { seen.push(on); } observe() {} disconnect() {} } });
	t.after(() => void Object.assign(globalThis, { IntersectionObserver: watcher }));
	const said = { id: "a1", kind: "assistant", text: "", at: "2026-12-24T08:00:00.000Z", ctx: 170_000 }, near = { compact: { at: 183_616 } }, commands = [{ name: "compact", source: "builtin" }];
	const drawn = async (key: string, older?: object[]) => {
		const v = await stopped(t, key, [said], { commands, ...(older && { older }) }), told = () => v.view.all((el) => el.classes.has("cmd")).map((b) => b.textContent.includes("170k"));
		await v.snapshot(netOf(unit(key, near)));
		await v.snapshot(netOf(unit(key, near)));
		return { ...v, told, look: () => v.snapshot(netOf(unit(key, near))) };
	};
	const v = await drawn("tk1");
	assert.ok(v.told().includes(true));
	v.add({ id: "d1", kind: "divider", type: "compaction", text: "gone" });
	assert.ok(v.told().length && !v.told().includes(true), "after a compaction");
	seen.length = 0;
	const far = await drawn("tk2", Array.from({ length: 600 }, (_, i) => ({ id: `o${i}`, kind: "user", text: "old" })));
	assert.ok(far.told().includes(true), "its end is mounted still");
	seen.forEach((on) => on([{ isIntersecting: true }])); // he scrolls to the top: the page before pushes the end out
	await settle();
	await far.look();
	assert.ok(far.told().length && !far.told().includes(true), "the end is not mounted");
});

test("in ADE a question that shuts the box he types in gives it back once it is answered, from the answer's button too; not when he went elsewhere, and not in the other modes", async (t) => {
	const html = new El("html"), other = new El("input");
	Object.assign(page, { documentElement: html });
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }) });
	t.after(() => (sessionGlobals(), void Object.assign(page, { documentElement: undefined })));
	const asked = async (key: string, mode: string, meanwhile: (v: Awaited<ReturnType<typeof views>>) => void) => {
		html.dataset.mode = mode;
		const v = await views({ view: "agent", agent: key }, netOf(unit(key)), undefined, mode === "ade"), box = () => page.activeElement === v.box();
		page.body.append(other);
		v.focus.history(read(key));
		v.box().focus();
		await v.snapshot(netOf(unit(key, { mark: "waiting", pending: { callId: "q", tool: "ask_user_question", answer: { dialog: "d", digest: "0".repeat(64), questions: [{ question: "Go?", options: [{ title: "Yes" }], multiple: false }] } } as never })));
		meanwhile(v);
		await v.snapshot(netOf(unit(key, { mark: "working" })));
		return box();
	};
	const falls = () => assert.ok(page.activeElement === page.body, "a browser takes the focus off the box it was shut in, a moment later");
	assert.equal(await asked("cu1", "ade", falls), true);
	assert.equal(await asked("cu2", "ade", (v) => v.view.querySelector(".ask-root")!.querySelector("button")!.focus()), true);
	assert.equal(await asked("cu3", "ade", () => other.focus()), false);
	assert.equal(await asked("cu4", "dashboard", () => void (page.focused = undefined)), false, "there a question leaves the box open: he took the focus off it himself");
	sessionGlobals();
	assert.equal(await asked("cu5", "ade", () => undefined), false, "on a touch screen that would open the keyboard over what he reads");
});

test("P3-1, P3-7: he types, a question comes, he answers it with the mouse: the card is no longer one that waits for him at once, and the focus is in his box again once the agent works", async (t) => {
	const html = new El("html");
	Object.assign(page, { documentElement: html });
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }) });
	t.after(() => (sessionGlobals(), void Object.assign(page, { documentElement: undefined })));
	html.dataset.mode = "ade";
	const v = await views({ view: "agent", agent: "cv1" }, netOf(unit("cv1")), { ok: true, status: 200, body: { outcome: "accepted" } }, true), card = () => v.view.querySelector(".ask-root")!.querySelector(".ask");
	v.focus.history(read("cv1"));
	v.box().focus();
	keys("draft");
	await v.snapshot(netOf(unit("cv1", { mark: "waiting", pending: { callId: "q", tool: "robot_hand", answer: { dialog: "d", digest: "0".repeat(64), select: { title: "Go?", choices: [{ label: "No, thanks" }] } } } as never })));
	const press = async (el: El) => { el.focus(); el.click(); await settle(); };
	await press(card()!.all((el) => el.getAttribute("role") === "radio")[0]!);
	assert.equal(card()!.hasAttribute("data-over"), false);
	assert.equal(card()!.querySelector(".ask-send")!.getAttribute("tabindex"), "0", "Safari focuses a clicked button only with one, and else the log around the card");
	await press(card()!.querySelector(".ask-send")!);
	assert.deepEqual([card()!.hasAttribute("data-over"), page.activeElement === page.body], [true, true], "Send is off now, and lets go of the focus");
	await v.snapshot(netOf(unit("cv1", { mark: "working" })));
	assert.deepEqual([page.activeElement === v.box(), keys("ed"), v.box().value], [true, "", "drafted"]);
});

test("in ADE the agent's facts are one step of the history: Back shuts them and the page stays on the agent", async (t) => {
	const h = fakeHistory(popped), html = new El("html");
	html.dataset.mode = "ade";
	Object.assign(page, { documentElement: html });
	t.after(() => (sessionGlobals(), void Object.assign(page, { documentElement: undefined })));
	const v = await views({ view: "session", ws: "w", key: "c1" }, netOf(unit("c1")), undefined, true), sheet = page.body.find((el) => el.id === "dossier")[0]!;
	v.focus.details(true);
	await rest();
	assert.deepEqual([sheet.classes.has("full"), h.sheets()], [true, 1]);
	h.history.back();
	await rest();
	assert.deepEqual([sheet.classes.has("full"), h.sheets()], [false, 0]);
});

test("ADE's header names the project alone; elsewhere it says the squad and the unit's state too", async () => {
	for (const ade of [true, false]) {
		const w = await views({ view: "session", ws: "w", key: "a" }, netOf(unit("a")), undefined, ade);
		// The fake page's parser leaves the header's own markup out: the parts the session view writes into are stood in.
		const part = (tag: string, cls: string, ...kids: El[]) => { const el = new El(tag); el.setAttribute("class", cls); el.append(...kids); return el; };
		const head = part("header", "comms-head", part("div", "head-id", part("h2", "", part("span", "head-title")), part("p", "head-line")), part("div", "comms-allies"), part("span", "chan", part("b", "")), part("button", "head-main"), part("button", "head-viewer"), part("button", "head-quit"), part("a", "head-back"));
		w.view.querySelector(".comms-in")!.prepend(head);
		await w.snapshot(netOf(unit("a")));
		const said = head.querySelector("p")!.textContent;
		assert.equal(said, ade ? "w" : `w · ${m.squad_label({ label: "t" })}`, String(ade));
	}
});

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
const { learn, laterOf, sessionOf } = await import("../gui/agent.ts");
const { carryDrafts, draftOf, joinDraft, mountComposer } = await import("../gui/composer.ts");
const { mountFocus } = await import("../gui/views.ts");
const { m } = await import("../gui/paraglide/messages.js");

const unit = (key: string, o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: "api-main", role: "main", mark: "idle", subs: [], ...o });
const netOf = (...units: Unit[]): Net => ({ bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units }] }] });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done)); };
const box = (key: string, root = new El("div")) => {
	const posts: { action: string; reply(status: number, body?: Answer["body"]): Promise<void> }[] = [];
	page.body.append(root);
	const c = mountComposer(root as never, key, (action) => new Promise<Answer>((done) => void posts.push({ action, reply: (status, body = {}) => (done({ ok: status < 400, status, body }), settle()) })));
	c.update({ name: key, control: true, live: true, mark: "idle", online: true });
	const el = c.box as unknown as El;
	return { root, el, posts, note: () => root.querySelector(".cmp-note")!.textContent, type: (text: string) => { el.value = text; el.bubble("input"); }, enter: () => el.bubble("keydown", { key: "Enter" }) };
};
beforeEach(() => {
	page.body.replaceChildren();
	for (const slot of Object.keys(storage)) delete storage[slot];
});

/** The focus views as main.ts mounts them; `writes` are the requests the page sent, by session. */
async function views(route: NetRoute, first: Net) {
	const ids = ["ws-view", "session-view", "dossier", "crumbs", "stage"].map((id) => { const el = new El("div"); el.setAttribute("id", id); return el; });
	page.body.append(...ids);
	const writes: string[] = [], followed: NetRoute[] = [], terminals: string[] = [];
	const data = (key: string) => ({ older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async () => undefined, post: async (action: string) => (action === "commands" || writes.push(`${key} ${action}`), { ok: true, status: 200, body: {} }) });
	let now = route;
	const focus = mountFocus({ follow: (next) => { followed.push(next); const before = now; focus.show((now = next), before); }, data: data as never, restart() {}, openTile() {}, embedTerminal: async (key) => (terminals.push(key), () => {}), online: () => true });
	const snapshot = async (net: Net) => { learn(net); focus.net(net); await settle(); };
	learn(first);
	focus.show(route, route);
	await snapshot(first);
	const field = () => ids[1]!.querySelector("textarea")!;
	return { focus, snapshot, writes, followed, terminals, box: field, note: () => ids[1]!.querySelector(".cmp-note")!.textContent, type: (text: string) => { field().value = text; field().bubble("input"); } };
}

test("a page left open on a main through a rotation and then a handover shows the live session with its draft, and sends nothing", async () => {
	const v = await views({ view: "session", ws: "w", key: "s1" }, netOf(unit("s1")));
	v.type("look at the parser");
	await v.snapshot(netOf()); // the pane is between two sessions
	assert.deepEqual([v.followed, draftOf("s1")], [[], "look at the parser"]);
	await v.snapshot(netOf(unit("s2", { agent: "s1", from: "s1" })));
	assert.deepEqual([v.followed.at(-1), v.box().value, v.note()], [{ view: "session", ws: "w", key: "s2" }, "look at the parser", m.agent_went_on()]);
	v.type("look at the parser, then the lexer");
	await v.snapshot(netOf(unit("s2", { agent: "s1", from: "s1" }), unit("s3", { agent: "s1", from: "s2" })));
	assert.equal(v.followed.length, 1, "the one that hands over keeps its page until it is gone");
	await v.snapshot(netOf(unit("s3", { agent: "s1", from: "s2" })));
	assert.deepEqual([v.followed.at(-1), v.box().value], [{ view: "session", ws: "w", key: "s3" }, "look at the parser, then the lexer"]);
	assert.deepEqual([draftOf("s1"), draftOf("s2"), draftOf("s3"), v.writes], ["", "", "look at the parser, then the lexer", []]);
});

test("the route a/<agent> shows the successor as soon as it stands, by any session's id, and stays on the last one while none does", async () => {
	const v = await views({ view: "agent", agent: "r1" }, netOf(unit("r1")));
	v.type("half a sentence");
	await v.snapshot(netOf(unit("r1"), unit("r2", { agent: "r1", from: "r1" })));
	assert.deepEqual([v.box().value, draftOf("r1"), v.followed], ["half a sentence", "", []], "the address stays");
	assert.deepEqual(sessionOf("r2"), { view: "session", ws: "w", key: "r2" });
	assert.equal(laterOf("r1")?.key, "r2");
	await v.snapshot(netOf());
	assert.equal(sessionOf("r1")?.key, "r2");
	assert.equal(v.box().value, "half a sentence");
});

test("after /new the page stays where it is, and so do the words", async () => {
	const v = await views({ view: "session", ws: "w", key: "n1" }, netOf(unit("n1")));
	v.type("for the old one");
	await v.snapshot(netOf(unit("n2")));
	assert.deepEqual([v.followed, draftOf("n1"), draftOf("n2")], [[], "for the old one", ""]);
});

test("a link to an entry of a session that is over stays on that session", async () => {
	const now = netOf(unit("e2", { agent: "e1", from: "e1" })), v = await views({ view: "session", ws: "w", key: "e1", at: "entry" }, now);
	assert.deepEqual(v.followed, []);
	const plain = await views({ view: "session", ws: "w", key: "e1" }, now);
	assert.deepEqual(plain.followed, [{ view: "session", ws: "w", key: "e2" }]);
});

test("a page that shows the terminal shows the successor's terminal", async () => {
	const v = await views({ view: "session", ws: "w", key: "t1" }, netOf(unit("t1")));
	v.focus.terminal("t1");
	await settle();
	await v.snapshot(netOf(unit("t2", { agent: "t1", from: "t1" })));
	assert.deepEqual(v.terminals, ["t1", "t2"]);
});

test("words go in front of those the successor's box has, once however many boxes and snapshots there are", () => {
	learn(netOf(unit("d1")));
	const old = box("d1"), second = box("d1");
	old.type("the old words");
	learn(netOf(unit("d2", { agent: "d1", from: "d1" })));
	const next = box("d2");
	next.type("the new ones");
	for (let i = 0; i < 3; i++) carryDrafts();
	assert.deepEqual([old.el.value, second.el.value, next.el.value], ["", "", "the old words\n\nthe new ones"]);
	assert.deepEqual([old, second, next].flatMap((c) => c.posts.filter((p) => p.action === "input")), []);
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
		learn(netOf(unit(b, { agent: a, from: a })));
		carryDrafts();
		const next = box(b);
		assert.equal(next.el.value, "and then this", "what was not sent goes at once");
		await old.posts.find((p) => p.action === "input")!.reply(status, { reason: "The pane moved to another session." });
		assert.deepEqual([next.el.value, draftOf(a)], [status === 200 ? "and then this" : "go\n\nand then this", ""]);
		if (status === 409) assert.equal(next.note(), "The pane moved to another session.");
		assert.equal(next.posts.filter((p) => p.action === "input").length, 0);
	}
});

test("a session nobody has open: its draft is in the successor's box when that is opened, and is kept with its agent", () => {
	learn(netOf(unit("k2", { agent: "k1", from: "k1" })));
	joinDraft("k2", "left here");
	assert.equal(storage["sb-draft:k2:agent"], "k1");
	learn(netOf(unit("k3", { agent: "k1", from: "k2" })));
	carryDrafts();
	assert.deepEqual([box("k3").el.value, Object.keys(storage).filter((k) => k.startsWith("sb-draft:k2"))], ["left here", []]);
});

test("a page loaded again after two handovers still knows whose words it kept", async () => {
	Object.assign(storage, { "sb-draft:q2": "from before", "sb-draft:q2:agent": "q1" }); // no snapshot of this load ever named q2
	const reloaded: string = "../gui/composer.ts?again", again = (await import(reloaded)) as typeof import("../gui/composer.ts");
	learn(netOf(unit("q4", { agent: "q1", from: "q3" })));
	again.carryDrafts();
	assert.deepEqual([again.draftOf("q4"), again.draftOf("q2")], ["from before", ""]);
});

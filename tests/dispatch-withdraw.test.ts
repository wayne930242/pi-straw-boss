import assert from "node:assert/strict";
import { test } from "node:test";
import { writeHeir } from "../src/carry.ts";
import { convert, type Dispatched, mayOpen, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { claimItem, poolKey, postItem, postItemOnce, putItem, readItem } from "../src/pool/store.ts";
import { dispatchLook, type LookHost } from "../src/server/dispatch.ts";
import { World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";

// Tower dispatch D7, withdrawal (docs/specs/2026-12-11-tower-dispatch.md §11; the boss, A2: 「允許撤回」): the requester's lineage drops its own dispatched item while no main holds it; a pending offer's
// main hears one void line and the logbook records it; a held item goes through its holder, except a converted pool_waits item, whose poster keeps today's drop.

const T = "sb-tower-wa";
async function setup(t: { after(fn: () => unknown): void }) {
	const w = new World(), r = repos(); t.after(() => w.stopAll());
	const agent = async (id: string, n: number) => { const a = w.agent({ id, pane: `wA:p${n}`, tab: `wA:t${n}` }); a.cwd = w.stateDir; await a.start(); await a.promote(); return a; };
	const dispatch = (requester: string, offerTo?: string) => {
		const d = newDispatch({ event: `e-${Math.random()}`, requester: { id: requester }, tower: T, body: "Port it", cwd: r.sb, project: poolKey(r.sb).project, now: Date.now(), uid: "t_dddddddddd" });
		return postItemOnce(w.stateDir, offerTo ? withOffer(d, { to: offerTo, at: Date.now(), by: "run", dlv: "0123456789abcdef", tower: T }) : d).item as Dispatched;
	};
	const host = (notes: [string, string][], books: unknown[]): LookHost => ({ stateDir: w.stateDir, now: () => Date.now(), live: () => new Set(["main-a"]), note: async (s, x) => (notes.push([s, x]), true), tellTower: async () => true, log: () => {}, book: (e) => void books.push(e) });
	return { w, r, key: poolKey(r.sb).key, agent, dispatch, host };
}

test("the requester drops an offered item: the offered main hears one void line, its claim is refused, the logbook records it, and no open takes it", async (t) => {
	const { w, key, agent, dispatch, host } = await setup(t);
	const req = await agent("req", 1), a = await agent("main-a", 2), it = dispatch("req", "main-a");
	const out = await req.call("pool", { action: "drop", item: it.id });
	assert.equal(out.isError, false, JSON.stringify(out));
	assert.match(JSON.stringify(out), new RegExp(`Withdrew ${it.id}`));
	const now = readItem(w.stateDir, key, it.id) as Dispatched;
	assert.equal(now.state, "dropped");
	assert.equal(now.dispatch.withdrawn?.by, "req");
	const notes: [string, string][] = [], books: { text?: string }[] = [];
	await dispatchLook(host(notes, books)); await dispatchLook(host(notes, books));
	assert.deepEqual(notes.map(([s]) => s), ["main-a"], "one void line, to the offered main");
	assert.match(notes[0]![1], /is void: its requester withdrew it/);
	assert.equal(books.filter((b) => /withdrawn/.test(b.text ?? "")).length, 1);
	assert.equal((await a.call("pool", { action: "claim", item: it.id })).isError, true);
	assert.ok(mayOpen(now, T), "a withdrawn item cannot be opened");
	assert.ok("refusal" in claimItem(w.stateDir, key, it.id, { by: "main-x", now: Date.now(), opening: Date.now() + 60_000 }));
});

test("the requester's successor may drop it; another main may not", async (t) => {
	const { w, key, agent, dispatch } = await setup(t);
	writeHeir(w.stateDir, "req", "req-2", Date.now());
	const succ = await agent("req-2", 1), other = await agent("main-b", 2), it = dispatch("req", "main-a");
	const no = await other.call("pool", { action: "drop", item: it.id });
	assert.equal(no.isError, true, JSON.stringify(no));
	assert.equal(readItem(w.stateDir, key, it.id)?.state, "open");
	assert.equal((await succ.call("pool", { action: "drop", item: it.id })).isError, false);
	assert.equal(readItem(w.stateDir, key, it.id)?.state, "dropped");
});

test("a held item's drop is refused, naming the holder; a converted pool_waits item held by a main is dropped by its poster-requester as today", async (t) => {
	const { w, r, key, agent, dispatch } = await setup(t);
	const req = await agent("req", 1), it = dispatch("req", "main-a");
	assert.ok(!("refusal" in claimItem(w.stateDir, key, it.id, { by: "main-a", now: Date.now() })));
	const held = await req.call("pool", { action: "drop", item: it.id });
	assert.equal(held.isError, true);
	assert.match(JSON.stringify(held), /held by .*\(session main-a.*\): ask it to return or finish it \(call_peer\)/);
	assert.equal(readItem(w.stateDir, key, it.id)?.state, "claimed");
	const waits = postItem(w.stateDir, { project: r.sb, task: { subject: "a waiting item" }, by: "session:req", now: Date.now() });
	putItem(w.stateDir, r.sb, waits.id, (x) => x && withOffer(convert(x, { tower: T, requester: { id: "req" }, now: Date.now() }), { to: "main-a", at: Date.now(), by: "run", dlv: "0123456789abcdee", tower: T }));
	assert.ok(!("refusal" in claimItem(w.stateDir, key, waits.id, { by: "main-a", now: Date.now() })));
	const out = await req.call("pool", { action: "drop", item: waits.id });
	assert.equal(out.isError, false, JSON.stringify(out));
	assert.equal(readItem(w.stateDir, key, waits.id)?.state, "dropped");
});

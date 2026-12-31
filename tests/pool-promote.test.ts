import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { bindOp, releaseOp } from "@weihung1017/work-store/rules";
import type { MainCap, MainFacts } from "../src/capacity.ts";
import { writeHeir } from "../src/carry.ts";
import { closeoutPath } from "../src/closeout.ts";
import { pushItem } from "../src/pool/away.ts";
import { bossPool } from "../src/pool/boss.ts";
import { reservePromotion } from "../src/pool/promote.ts";
import { claimItem, poolKey, postItem, readItem, returnItem, updateItem, type PostInput } from "../src/pool/store.ts";
import { promotionWorkspace } from "../src/server/promotewatch.ts";
import { changeRules } from "../src/server/ruleops.ts";
import { runTool } from "../src/server/runtools.ts";
import { createPoolWatch, type PoolWatchDeps } from "../src/server/poolwatch.ts";
import { type Agent, World } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

const DAY = 86_400_000;
const text = (r: Awaited<ReturnType<Agent["call"]>>) => r.result.content.map(c => c.text).join("");
const promote = (m: Agent, item: string, extra = {}) => m.call("pool", { action: "promote", item, ...extra });
interface Request { v: 1; cwd: string; item: string; priority: number; out?: unknown }

async function rig(t: TestContext, bound = true) {
	const w = new World(), dir = w.stateDir, r = repos(), key = poolKey(r.sb).key, clock = fakeClock(), now = clock.now();
	t.after(async () => { await w.stopAll(); rmSync(r.root, { recursive: true, force: true }); });
	const store = openStore(storeDirFor(r.sb).dir, { waitMs: 0 });
	store.init({ root: r.sb });
	if (bound) store.setBinding({ source: "linear", targets: ["APP"] });
	const m = w.agent({ id: "worker-a", pane: "wA:p1", tab: "wA:t1", deps: { now: clock.now } });
	m.cwd = r.wt;
	const ledger = attachLedger(m, join(dir, "moves"));
	await m.start(); await m.promote(); await m.run();
	const post = (opts: Partial<PostInput> = {}) => postItem(dir, { project: r.sb, by: `session:${m.id}`, now, task: { subject: "Port the parser" }, ...opts }).id;
	const get = (id: string) => readItem(dir, key, id)!;
	const take = (id: string, holder = m.id, imported = true) => {
		const got = claimItem(dir, key, id, { by: holder, now: clock.now() });
		assert.ok("item" in got);
		if (imported) updateItem(dir, key, id, got.n, x => ({ ...x, claim: { ...x.claim!, imported: clock.now() } }));
		return got;
	};
	const bind = (item: string, ticket = "APP-1") => {
		store.transactSteps(item, "sync", [record => bindOp(record, { id: ticket, source: "linear", target: "APP", cache: { type: "unstarted" } }, store.info()!, clock.now())]);
		return { ticket };
	};
	const calls: Request[] = [];
	const listen = (reply: (item: string) => unknown = bind, agent = m) => agent.on("teamwork:create", value => {
		const req = value as Request;
		calls.push(structuredClone(req));
		if (req.out === undefined) req.out = Promise.resolve().then(() => reply(req.item));
	});
	const live = new Set([m.id, "poster", "waiter"]), messages: { to: string; text: string }[] = [];
	const tell = async (to: string, text: string) => (messages.push({ to, text }), true);
	const deps: PoolWatchDeps = { stateDir: dir, now: clock.now, live: () => live, cwdOf: () => r.sb, log: () => {}, tell, tellHead: async () => false,
		tellTower: (ws, msg) => tell(`tower:${ws}`, msg), waitDelivery: async () => ({ live, tell, tower: async () => false }) };
	const near: MainFacts = { session: m.id, name: m.id, role: "main", workspace: "wA", state: "busy", workers: [], paneStatus: "working" };
	const tick = (caps: MainCap[] = []) => createPoolWatch(deps).tick([near], caps); // each minute reads the on-disk marks anew
	const notices = (id: string) => messages.filter(x => x.text.includes(id) && /"action":"promote"|finish, drop, or keep/i.test(x.text));
	return { w, m, r, dir, key, ledger, store, clock, now, post, get, take, bind, calls, listen, live, messages, deps, tick, notices };
}

test("D7/D8: age starts at availability, holder and poster follow lineage, tower is last; one ready call even after restart", async t => {
	const a = await rig(t), held = a.post({ by: "session:poster" }), open = a.post({ by: "session:old" }), loose = a.post({ by: "boss" });
	const timed = a.post({ until: a.now + DAY - 1 }), long = a.post({ until: a.now + 2 * DAY });
	a.take(held, "former");
	writeHeir(a.dir, "former", a.m.id, a.now); writeHeir(a.dir, "old", "poster", a.now);
	a.clock.advance(DAY - 1); await a.tick();
	assert.deepEqual(a.notices(held), []); assert.deepEqual(a.notices(open), []);
	a.clock.advance(1); await a.tick(); await a.tick();
	assert.deepEqual(a.notices(held).map(x => x.to), [a.m.id]);
	assert.ok(a.notices(held)[0]!.text.includes(`pool {"action":"promote","item":"${held}"}`));
	assert.deepEqual(a.notices(open).map(x => x.to), ["poster"]);
	assert.deepEqual(a.notices(loose).map(x => x.to), ["tower:wA"]);
	assert.equal(a.notices(long).length, 1, 'a long park itself qualifies');
	a.clock.advance(DAY - 2); await a.tick(); assert.deepEqual(a.notices(timed), []);
	a.clock.advance(1); await a.tick(); await a.tick(); assert.equal(a.notices(timed).length, 1);
	a.clock.advance(DAY + 1); await a.tick(); assert.equal(a.notices(long).length, 1);
});

test("a local tower run can execute the parked item's notice itself, only for its project and with no live poster or holder", async t => {
	const a = await rig(t), id = a.post({ by: "boss", until: a.now + 2 * DAY }), mine = a.post({ now: a.now - DAY });
	await a.tick();
	const notice = a.notices(id)[0]!;
	assert.equal(notice.to, "tower:wA");
	const args = JSON.parse(notice.text.split("Create its ticket: pool ")[1]!.slice(0, -1));
	const ps = [{ workspace_id: "wB", cwd: a.r.wt }];
	assert.equal(promotionWorkspace(a.key, "wA", ["wA"], ps), undefined);
	assert.equal(promotionWorkspace(a.key, "wA", ["wA", "wB"], ps), "wB");
	const host = { boardDir: join(a.dir, "board"), identity: "sb-tower-wa", now: a.clock.now, who: { workspace: "wA" }, reach: { read: async () => ({ ps, sessions: Array.from(a.live, id => ({ id })) }) } } as never;
	const run = a.w.agent({ id: "run1", pane: "wA:p8", tab: "wA:t8", deps: { now: a.clock.now, runSide: { ask: async q => {
		if (q.cmd === "claim") return { ok: true, token: "TOKEN", kind: "local", run: "RUN", workspace: "wA", identity: "sb-tower-wa", label: "Alpha", brief: "test" };
		if (q.cmd === "run-tool") return { ok: true, ...await runTool(host, "local", String(q.tool), q.args as Record<string, unknown>) };
		return { ok: true };
	} } } });
	run.flags.set("sb-run", "RUN"); await run.start(); a.listen(a.bind, run);
	assert.ok(run.tools.has("pool"), "the tool named by the promotion notice must be available");
	for (const kind of ["head", "ally"] as const) await assert.rejects(runTool(host, kind, "pool", args), /local/);
	assert.match(text(await run.call("pool", args)), /own workspace/);
	ps[0]!.workspace_id = "wA";
	assert.match(text(await run.call("pool", { ...args, item: mine })), /live holder/);
	assert.match(text(await run.call("pool", { ...args, item: a.post({ by: "boss" }) })), /notice/);
	assert.match(text(await run.call("pool", { ...args, action: "drop" })), /promote/);
	assert.deepEqual(a.calls, []);
	const result = await run.call("pool", args);
	assert.equal(result.isError, false, text(result));
	assert.equal(a.get(id).source?.id, "APP-1");
	assert.equal((await run.call("pool", args)).isError, true);
	assert.deepEqual(a.calls, [{ v: 1, cwd: a.r.sb, item: id, priority: 3 }]);
});

test("D10: no binding means only the poster, only at 24 h, no automatic drop or T5; a failed delivery is not a receipt", async t => {
	const a = await rig(t, false), id = a.post({ by: "session:poster" });
	a.take(id); a.listen();
	a.clock.advance(DAY - 1); await a.tick(); assert.deepEqual(a.notices(id), []);
	const tell = a.deps.tell; a.deps.tell = async () => false;
	a.clock.advance(1); await a.tick(); a.deps.tell = tell; await a.tick();
	a.clock.advance(DAY); await a.tick();
	assert.deepEqual(a.notices(id).map(x => x.to), ["poster"]);
	assert.match(a.notices(id)[0]!.text, /finish, drop, or keep/i);
	assert.equal(a.get(id).state, "claimed"); assert.match(text(await promote(a.m, id)), /binding/i); assert.equal(a.calls.length, 0);
});

test("D7: an imported return, not an unimported one or a reason string, and a closed-out holder qualify immediately", async t => {
	const a = await rig(t), used = a.post(), unused = a.post(), closed = a.post();
	for (const id of [used, unused]) {
		const { n } = a.take(id, "taker", id === used);
		returnItem(a.dir, a.key, id, { n, now: a.now, why: "its holder was closed for good and nobody took its work" });
	}
	a.take(closed, "gone", false);
	const file = join(a.dir, "old_gone.jsonl");
	mkdirSync(join(a.dir, "closeouts"), { recursive: true });
	writeFileSync(closeoutPath(a.dir, file), JSON.stringify({ v: 1, at: a.now, step: "closed", expired: true, main: { session: "gone", file, name: "gone", workspace: "wA" }, role: null, lineage: [file], runs: [] }));
	await a.tick(); await a.tick();
	assert.equal(a.notices(used).length, 1); assert.deepEqual(a.notices(unused), []);
	assert.equal(a.get(closed).state, "open"); assert.equal(a.notices(closed).length, 1);
});

test("D7: actual worker push, stored car, sent slip and /boss request, not a device preference, an unrelated slip or a car wait", async t => {
	const a = await rig(t), worker = { branch: "fix/parser" }, pushed = a.post({ device: { to: "box", worker } }), plain = a.post({ device: { to: "box" } });
	const queued = a.post({ device: { to: "auto", worker } }), waiting = a.post({ waitsOn: ["car:1234567"] }), car = a.post(), ask = a.post(), slip = a.post({ by: "session:poster" });
	for (const id of [pushed, plain]) await pushItem({ id, stateDir: a.dir, key: a.key, now: a.now, target: { team: "test", device: "box", label: "box" }, send: async () => {} });
	a.store.transact(car, "pool", r => ({ ...r, local: { ...r.local, cars: ["1234567"] } }));
	a.take(slip);
	const send = (ticket: string, isError: boolean) => a.m.fire("tool_result", { toolName: "call_tower", isError, input: { why: "shared", message: `car: parser | tickets: ${ticket} | branch: fix/parser | head: ${"a".repeat(40)} | coordinator: ${a.m.id}` } });
	await send(slip, true); await send("APP-42", false); await a.tick();
	assert.deepEqual(a.notices(slip), []);
	await send(slip, false);
	assert.match(bossPool(`promote ${ask}`, a.dir, a.r.wt, a.now), /promot/i);
	await a.tick(); await a.tick();
	for (const id of [plain, queued, waiting]) assert.deepEqual(a.notices(id), []);
	for (const id of [pushed, car, ask, slip]) assert.deepEqual(a.notices(id).map(x => x.to), [a.m.id], id);
	assert.equal(a.get(pushed).state, "sending");
});

test("before T5: no early write, standing, reach without dispatch, ticket hint, bound, ended, or other project; no notice for excluded items", async t => {
	const a = await rig(t), early = a.post(), old = { now: a.now - DAY };
	const standing = a.post({ ...old, every: DAY }), reached = a.post(old), hint = a.post({ ...old, task: { subject: "ticket", metadata: { ticket: "APP-2" } } });
	const bound = a.post(old), ended = a.post(old), other = a.post({ ...old, project: a.r.ttt });
	a.store.transact(reached, "pool", r => ({ ...r, local: { ...r.local, reach: "offered" } }));
	a.bind(bound);
	a.store.transactSteps(ended, "pool", [r => releaseOp(r, { outcome: "done", now: a.now, why: "finished locally" })]);
	a.listen(); await a.tick();
	for (const [id, reason] of [[early, /notice/], [standing, /standing/], [reached, /No promotable pool item/], [hint, /already has a ticket/], [bound, /already has a ticket/], [ended, /ended done/]] as const) {
		const refused = await promote(a.m, id);
		assert.equal(refused.isError, true); assert.match(text(refused), reason); assert.deepEqual(a.notices(id), []);
	}
	assert.match(text(await promote(a.m, other, { project: a.r.ttt })), /own project's pool/);
	assert.match(text(await promote(a.m, early, { why: "boss" })), /why unused for pool promote; .*only item project/);
	assert.deepEqual(a.calls, []);
});

test("D8: the poster cannot displace a live holder; only that head may act, and only the project's tower can fill in", async t => {
	const a = await rig(t), old = { now: a.now - DAY }, mine = a.post(old), orphan = a.post({ ...old, by: "boss" });
	const holder = a.w.agent({ id: "holder", pane: "wA:p2", tab: "wA:t2", deps: { now: a.clock.now } });
	holder.cwd = a.r.wt; await holder.start(); await holder.promote(); await holder.run();
	a.live.add(holder.id); a.take(mine, holder.id);
	const tower = a.w.tower("tower-wA", "wA:t7", "wA:p7"); await tower.start();
	for (const pane of a.w.herdr.panes) if (pane.pane_id === "wA:p1") pane.cwd = a.r.wt;
	a.listen(); a.listen(id => a.bind(id, "APP-2"), tower); await a.tick();
	assert.equal((await promote(a.m, mine)).isError, true); assert.equal((await promote(a.m, orphan)).isError, true);
	assert.equal((await promote(tower, mine, { project: a.r.sb })).isError, true);
	assert.equal((await promote(tower, orphan, { project: a.r.ttt })).isError, true);
	assert.equal(a.calls.length, 0);
	writeHeir(a.dir, holder.id, a.m.id, a.now);
	assert.equal((await promote(a.m, mine)).isError, false);
	assert.equal((await promote(tower, orphan, { project: a.r.sb })).isError, false);
	assert.equal(a.calls[1]?.cwd, a.r.sb);
});

test("T5 binds as sync outside the lock. Same item, claim, ledger UID, wait links and usable todo update; both waiters wake only on closure", async t => {
	const a = await rig(t), id = a.post({ by: "session:poster", now: a.now - DAY });
	const got = a.take(id, a.m.id, false);
	await a.m.tool("todo", { action: "create", subject: "other" });
	await a.m.tool("todo", { action: "import", path: got.file, append: true });
	await a.m.tool("todo", { action: "update", id: 2, metadata: { waitsOn: "ticket:APP-3" } });
	const before = a.get(id), waiting = a.post({ waitsOn: [`item:${id}`, "ticket:APP-1"] });
	const caps: MainCap[] = [{ session: "waiter", v: 1, open: 2, ready: [], doing: [], updated: a.now, waits: [{ id: 4, links: [`item:${id}`] }, { id: 5, links: ["ticket:APP-1"] }] }];
	const wakes = () => a.messages.filter(x => x.to === "waiter").map(x => x.text);
	a.listen(); await a.tick(caps);
	const result = await promote(a.m, id);
	assert.equal(result.isError, false, text(result));
	assert.deepEqual(result.result.details, { item: id, ticket: "APP-1" });
	assert.deepEqual(a.calls, [{ v: 1, cwd: a.r.wt, item: id, priority: 3 }]);
	assert.equal(a.store.get(id)?.remote?.id, "APP-1");
	const after = a.get(id);
	assert.equal(after.id, before.id); assert.equal(after.task.uid, before.task.uid); assert.equal(after.state, "claimed");
	assert.deepEqual(after.claim, before.claim); assert.deepEqual(after.waitsOn, ["ticket:APP-3"]);
	assert.equal(a.ledger.state.tasks[1]?.metadata?.ticket, undefined);
	const update = { action: "update", id: 2, metadata: { ticket: "APP-1" } };
	assert.ok(text(result).includes(`todo ${JSON.stringify(update)}`), text(result));
	assert.equal((await a.m.call("todo", update)).isError, false);
	assert.equal(a.ledger.state.tasks[1]?.uid, before.claim?.uid); assert.ok(a.ledger.state.tasks[1]?.metadata?.pool);
	assert.ok(JSON.stringify((await a.m.call("pool", { action: "list", all: true })).result.details).includes(id));
	await a.tick(caps); assert.deepEqual(wakes(), []);
	assert.equal((await promote(a.m, id)).isError, true); assert.equal(a.calls.length, 1);
	a.store.transactSteps(id, "sync", [r => releaseOp(r, { now: a.clock.now(), outcome: "done", why: "closed at source" })]);
	await a.tick(caps); await a.tick(caps);
	assert.equal(wakes().length, 1, "one message, a line for each wait"); assert.match(wakes().join(" "), /item:p_.*clear waitsOn/); assert.match(wakes().join(" "), /ticket:APP-1.*clear waitsOn/);
	assert.deepEqual(a.get(waiting).waitsOn, [`item:${id}`, "ticket:APP-1"]);
});

test("a boss turn qualifies the caller's young post, not its urgent label; priority is exactly the ranking priority", async t => {
	const a = await rig(t);
	const ids = ["urgent", "high", "normal", "low", "urgent"].map((priority, i) => a.post({ task: { subject: "Test", metadata: { priority } }, ...(i === 0 && { priorityProof: "boss-turn" }) }));
	a.listen(id => a.bind(id, `APP-${ids.indexOf(id) + 1}`));
	const prompt = `Promote ${ids.join(" ")}`;
	await a.m.fire("input", { source: "rpc", text: prompt }); await a.m.fire("before_agent_start", { messageType: "user", prompt, systemPromptOptions: { sections: {} } });
	for (const id of ids) { const got = await promote(a.m, id); assert.equal(got.isError, false, text(got)); }
	assert.deepEqual(a.calls.map(x => x.priority), [1, 2, 3, 4, 3]);
});

test("no listener or unsupported version: no fake success and a later supported listener may take the call", async t => {
	const a = await rig(t), id = a.post({ now: a.now - DAY }); await a.tick();
	assert.match(text(await promote(a.m, id)), /pi-team-work/);
	const off = a.listen(() => ({ refusal: "ttt 4.1.0 does not support the shared pool. It needs both work-store and create-item (ttt 4.2.0)." }));
	assert.match(text(await promote(a.m, id)), /ttt 4.1.0/); off();
	a.listen(); assert.equal((await promote(a.m, id)).isError, false); assert.equal(a.get(id).source?.id, "APP-1");
});

test("R-F001: a ticket added only to the holder's todo suppresses both the notice and creation, including on a prior notice", async t => {
	const a = await rig(t), ids = [a.post({ by: "session:poster" }), a.post({ by: "session:poster", now: a.now - DAY })];
	for (const id of ids) {
		const { file } = a.take(id, a.m.id, false);
		await a.m.tool("todo", { action: "import", path: file, append: true });
	}
	await a.tick();
	for (const id of [1, 2]) assert.equal((await a.m.call("todo", { action: "update", id, metadata: { ticket: `APP-${id}` } })).isError, false);
	a.clock.advance(DAY); await a.tick(); a.listen();
	for (const id of ids) assert.match(text(await promote(a.m, id)), /already has a ticket/);
	assert.deepEqual(a.calls, []); assert.deepEqual(a.notices(ids[0]!), []); assert.equal(a.notices(ids[1]!).length, 1);
	assert.equal(a.get(ids[0]!).task.metadata?.ticket, undefined, "a private todo edit does not publish a ticket id to the board");
});

test("R-F002: only definite pre-write replies permit a second request, never an arbitrary create failure", async t => {
	const a = await rig(t);
	const safe = ["ttt was not found (ttt). Install it with npm.", "ttt create (exit 3): Issue not created: User not found", "Cannot verify ttt config show (exit 1). Check the tracker before retrying.",
		"ttt (version unknown) has no `ttt capabilities --toon`; team_work needs ttt >= 3.18.0.", "The workspace's source foo is not one ttt 4.2.1 supports (linear).", "The pool request needs an absolute cwd.",
		"Pool create needs an item uid and a priority from 1 to 4.", "ttt capabilities did not finish within 180 s.", "ttt config did not finish within 180 s.", "ttt config show (exit 1): failure"];
	const unknown = ["Cannot verify ttt create (exit 3). Check the tracker before retrying.", "ttt create returned no ticket id. Check the tracker before retrying.",
		"ttt did not complete. Check the tracker before retrying.", "ttt create did not finish within 180 s.", "ttt create (exit 3): network error", "ttt create (exit 3): ttt was not found (ttt)."];
	for (const [index, refusal] of [...safe, ...unknown].entries()) {
		const id = a.post({ now: a.now - DAY }); await a.tick();
		const stop = a.listen(() => ({ refusal }));
		const first = await promote(a.m, id); stop();
		assert.equal(first.isError, true); assert.ok(text(first).includes(refusal));
		const next = a.listen(item => a.bind(item, `APP-${index + 1}`));
		const second = await promote(a.m, id); next();
		assert.equal(second.isError, unknown.includes(refusal), refusal);
		assert.equal(a.calls.filter(r => r.item === id).length, unknown.includes(refusal) ? 1 : 2);
	}
});

test("R-F003: the proven urgent holder gets a read before the update; the priority guard still requires its proof", async t => {
	const a = await rig(t), id = a.post({ by: "session:poster", now: a.now - DAY, task: { subject: "Hot fix", metadata: { priority: "urgent" } }, priorityProof: "boss-turn" });
	const { file } = a.take(id, a.m.id, false);
	assert.equal((await a.m.call("todo", { action: "import", path: file, append: true })).isError, false);
	await a.tick(); a.listen();
	const res = await promote(a.m, id), pickup = { action: "pickup", ticket: "APP-1" }, update = { action: "update", id: 1, metadata: { ticket: "APP-1" } };
	assert.equal(res.isError, false, text(res));
	assert.equal((await a.m.call("todo", update)).isError, true);
	const hint = text(res).split(`team_work ${JSON.stringify(pickup)}`)[1];
	assert.ok(hint?.includes(`todo ${JSON.stringify(update)}`) && /urgent/i.test(hint), text(res));
	a.m.transcript.push({ type: "message", message: { role: "toolResult", toolName: "team_work", isError: false, details: { ...pickup, priority: 1 } } });
	assert.equal((await a.m.call("todo", update)).isError, false);
});

test("R-F004: a later boss request reports the earlier notice without promising a second one", async t => {
	const a = await rig(t), id = a.post({ now: a.now - DAY }); await a.tick();
	assert.match(bossPool(`promote ${id}`, a.dir, a.r.wt, a.now), /already sent/i);
	await a.tick(); assert.equal(a.notices(id).length, 1);
});

test("R-F005: a reported ticket with a missing bind is named for verification and a holder update, never another create", async t => {
	const a = await rig(t), id = a.post({ by: "session:poster", now: a.now - DAY });
	const { file } = a.take(id, a.m.id, false);
	await a.m.tool("todo", { action: "import", path: file, append: true });
	await a.tick(); a.listen(() => ({ ticket: "APP-7" }));
	const res = await promote(a.m, id);
	assert.equal(res.isError, true); assert.match(text(res), /APP-7.*check the tracker/i);
	assert.ok(text(res).includes('todo {"action":"update","id":1,"metadata":{"ticket":"APP-7"}}'));
	assert.equal((await promote(a.m, id)).isError, true); assert.equal(a.calls.length, 1);
});

test("one durable attempt even across overlapping calls and lost, malformed, contradictory or unbound replies", async t => {
	const a = await rig(t);
	for (const reply of [undefined, null, {}, { ticket: "" }, { ticket: "APP-1" }, { ticket: "APP-1", refusal: "no" }, { ticket: "bad id" }, { refusal: "Cannot verify ttt create (exit 3). Check the tracker before retrying." }]) {
		const id = a.post({ now: a.now - DAY }); await a.tick();
		let overlap: boolean | undefined;
		const off = a.listen(async () => {
			if (reply === undefined) throw new Error("lost response");
			if (overlap === undefined) {
				overlap = false;
				overlap = (await promote(a.m, id)).isError;
			}
			return reply;
		});
		const before = a.calls.length;
		assert.match(text(await promote(a.m, id)), /check the tracker/i);
		await a.tick(); assert.equal((await promote(a.m, id)).isError, true);
		if (reply !== undefined) assert.equal(overlap, true);
		assert.equal(a.calls.length, before + 1); assert.equal(a.get(id).source, undefined); off();
	}
});

test("a rule of the boss against new tickets holds the promotion and its notice until the lift; one he asked for himself passes", async t => {
	const a = await rig(t), id = a.post(), his = a.post();
	changeRules(a.dir, f => void f.rules.push({ id: "R1", rev: 1, kind: "rule", effect: "stop", quote: "先不開新票", means: "先不開新票", acts: ["ticket.create"], scope: {}, since: 1, end: {}, said: { via: "typed", at: 1, session: "s" }, by: { session: "s", name: "s" } }));
	a.listen(); a.take(id); a.take(his);
	a.clock.advance(DAY);
	await a.tick();
	assert.deepEqual(a.notices(id), []);
	bossPool(`promote ${his}`, a.dir, a.r.sb, a.clock.now());
	await a.tick();
	assert.equal(a.notices(his).length, 1);
	await promote(a.m, his);
	assert.deepEqual(a.calls.map(c => c.item), [his]);
	changeRules(a.dir, f => void (f.rules[0]!.ended = { at: 2, why: "lifted" }));
	await a.tick();
	assert.equal(a.notices(id).length, 1);
	changeRules(a.dir, f => void delete f.rules[0]!.ended);
	assert.match(text(await promote(a.m, id)), /Not promoted: sb: the boss's rule R1 .*stays in the pool/);
	changeRules(a.dir, f => void (f.rules[0]!.ended = { at: 2, why: "lifted" }));
	const loose = a.post({ by: "boss", now: a.now });
	await a.tick();
	changeRules(a.dir, f => { delete f.rules[0]!.ended; f.rules[0]!.except = [{ text: "客戶回報" }]; });
	assert.throws(() => reservePromotion(a.dir, { key: a.key, project: a.r.sb, id: loose, cwd: a.r.sb }, a.live, a.clock.now(), "tower-run"), (e: Error) => /R1/.test(e.message) && !/boss_rule/.test(e.message), "a tower run has no such tool");
});

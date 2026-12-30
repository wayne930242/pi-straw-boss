import assert from "node:assert/strict";
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Agent, until, World } from "./fakes.ts";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { attachLedger, type Ledger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";
import { sweepMoves } from "../src/pool/post.ts";
import { claimItem, poolKey, poolsDir, postItem, readItem, readItems, storeOf } from "../src/pool/store.ts";
import { recordPath, rolesDir } from "../src/roles.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";

// The `pool` tool (docs/specs/2026-12-02-todo-pool.md §3, §4): posting fresh work and moves, the turn's-end and start-sweep ingest of a move nobody posted, the claim's pick and its topic test, return and drop.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const text = (r: { result: { content: { text?: string }[] } }) => r.result.content.map((c) => c.text).join("");
async function mainAt(id: string, cwd: string, pane = `w${id}:p1`, now = Date.now): Promise<{ m: Agent; ledger: Ledger; moves: string }> {
	const moves = mkdtempSync(join(tmpdir(), "sb-pool-moves-")), m = world.agent({ id, name: `main ${id}`, pane, tab: `w${id}:t1`, deps: { now } });
	m.cwd = cwd;
	const ledger = attachLedger(m, moves);
	await m.start();
	await m.promote();
	await m.run();
	return { m, ledger, moves };
}

test('a worker post carries the entire brief to the box', async () => {
	const r = repos(), { m } = await mainAt('poster', r.sb), brief = 'first\n' + '文'.repeat(4100) + '\nlast';
	const sent = await m.call('pool', { action: 'post', device: 'auto', what: 'build', worker: { branch: 'fix/work' }, brief });
	assert.equal(sent.isError, false, text(sent));
	const [it] = readItems(world.stateDir, poolKey(r.sb).key);
	assert.ok(it?.task.description === brief);
	assert.ok((await import('../src/server/poolbox.ts')).poolBrief(it).includes(brief));
});

test('pool names an unused field before acting', async () => {
	const { m } = await mainAt('poster', repos().sb);
	for (const action of ['accept','rule','drain','post','wait','claim','done','return','offer','drop','unplaceable','list','promote','answer','help']) {
		const reply = await m.call('pool', { action, branch: 'misplaced' });
		assert.match(text(reply), /branch.*(remove|omit|use)/i, action);
	}
});

test('no form of a post drops a brief silently', async () => {
	const { checkPoolFields: check } = await import('../src/pool/fields.ts');
	assert.throws(() => check({ action: 'post', what: 'build', for: 'x', worker: { branch: 'b' }, brief: 'long' }, 'tower'), /worker, brief unused.*move a todo/);
	assert.throws(() => check({ action: 'post', what: 'build', brief: 'long' }), /brief unused.*move a todo/);
	assert.throws(() => check({ action: 'post', device: 'auto', what: 'build', worker: { branch: 'b', brief: 'long' } }), /not brief; brief stands beside worker/);
	check({ action: 'post', what: 'build', for: 'x' }, 'tower'); check({ action: 'post', device: 'auto', what: 'build', worker: { branch: 'b' }, brief: 'long' });
});

test('blocked named-device work: fresh posts refuse, moves stay here with an explanation',async()=>{
 const r=repos(),{m}=await mainAt('poster',r.sb),key=poolKey(r.sb).key;
 assert.match(text(await m.call('pool',{action:'post',device:'box',what:'timed',until:'2h'})),/blocked.*without device/);assert.equal(readItems(world.stateDir,key).length,0);
 await m.call('todo',{action:'create',subject:'move me'});const moved=await m.call('todo',{action:'move',ids:[1],to:'pool'}), move=(moved.result.details as {movePath:string}).movePath;
 assert.match(text(await m.call('pool',{action:'post',device:'box',move,until:'2h'})),/p_[a-z2-7]+ stays here: blocked until/);assert.equal(readItems(world.stateDir,key).length,1);
});
test('pool describes remote pulls and approvals',async()=>{const r=repos(),{m}=await mainAt('poster',r.sb);const desc=m.tools.get('pool')!.description;assert.match(desc,/claim.*item.*device.*pull/i);assert.match(desc,/post.*item.*device.*approv/i);});
test("a main posts fresh work to its own project; a started binding is refused; members and children can post", async () => {
	const r = repos(), { m } = await mainAt("m1", r.wt);
	const ok = await m.call("pool", { action: "post", what: "Port the parser", points: 2 });
	assert.equal(ok.isError, false, text(ok));
	const key = poolKey(r.sb).key, [it] = readItems(world.stateDir, key);
	assert.equal(it!.task.subject, "Port the parser");
	assert.equal(it!.posted.by, "session:m1");
	const bound = await m.call("pool", { action: "post", task: { subject: "x", metadata: { boundBranch: { repo: "r", ref: "b", start: "abc" } } } });
	assert.match(text(bound), /what.*instead of task/);
	const away = await m.call("pool", { action: "post", project: r.ttt, what: "x" });
	assert.match(text(away), /own project/);
	const member = world.agent({ id: "mem", pane: "wm1:p2", tab: "wm1:t1" });
	member.cwd = r.sb;
	await member.start();
	const refused = await member.call("pool", { action: "post", what: "x" });
	assert.equal(refused.isError, false);
	const child = world.agent({ id: "kid", pane: "wk:p1", tab: "wk:t1", env: { PI_SUBAGENT_ID: "kid" } });
	await child.start();
	assert.equal(child.tools.has("pool"), true, "a subagent gets the short pool tool");
});

test("fresh urgent pool posts require the poster's current proof; caller priorityProof never grants it", async () => {
	const r = repos(), { m } = await mainAt("poster", r.sb), key = poolKey(r.sb).key;
	const task = { subject: "verify", priorityProof: "ledger", metadata: { priority: "urgent", ticket: "web-7", priorityProof: "ledger" } };
	const { postTask } = await import('../src/pool/post.ts');
	let proof: 'boss-turn'|'ticket'|undefined;
	const post = () => postTask(world.stateDir,task,{project:r.sb,by:'session:poster',now:Date.now()},()=>proof);
	await m.fire("agent_settled");
	assert.throws(post,/needs.*boss.*Urgent ticket/);
	assert.equal(readItems(world.stateDir, key).length, 0);
	await m.fire("input", { source: "rpc", text: "verify" }); await m.fire("before_agent_start", { messageType: "user", prompt: "verify", systemPromptOptions: { sections: {} } });
	proof = 'boss-turn'; post();
	await m.fire("agent_settled");
	m.transcript.push({ type: "message", message: { role: "toolResult", toolName: "ttt", isError: false, details: { action: "show", ticket: "web-7", priority: "Urgent" } } });
	proof = 'ticket'; post();
	const items = readItems(world.stateDir, key); assert.deepEqual(items.map(i => i.priorityProof).sort(), ["boss-turn", "ticket"]);
	for (const i of items) { assert.equal(i.task.priorityProof, undefined); assert.equal(i.task.metadata?.priorityProof, undefined); }
	const { m: receiver, ledger } = await mainAt("receiver", r.sb);
	for (const i of items) { const claim = await receiver.call("pool", { action: "claim", item: i.id }); assert.equal(claim.isError, false, text(claim)); const imported = await receiver.call("todo", JSON.parse(/todo (\{.*\})\.$/.exec(text(claim))![1]!)); assert.equal(imported.isError, false, text(imported)); }
	assert.deepEqual(ledger.state.tasks.map(t => t.metadata?.priority), ["urgent", "urgent"]);
});

test("a moved urgent pool todo needs the source ledger's move, and keeps its proof through claim", async () => {
	const r = repos(), { m, moves } = await mainAt("poster", r.sb), key = poolKey(r.sb).key;
	await m.fire("input", { source: "rpc", text: "verify" }); await m.fire("before_agent_start", { messageType: "user", prompt: "verify", systemPromptOptions: { sections: {} } });
	assert.equal((await m.call("todo", { action: "create", subject: "verify", metadata: { priority: "urgent", ticket: "web-7" } })).isError, false);
	await m.fire("agent_settled");
	const moved = await m.call("todo", { action: "move", ids: [1], to: "pool" }); assert.equal(moved.isError, false, text(moved));
	const source = (moved.result.details as { movePath: string }).movePath;
	const unrelated = join(moves, "unrelated.json"); writeFileSync(unrelated, JSON.stringify({ ...JSON.parse(readFileSync(source, "utf8")), moveId: "different" }));
	assert.equal((await m.call("pool", { action: "post", move: unrelated })).isError, true);
	assert.equal((await m.call("pool", { action: "post", move: source })).isError, false);
	const [it] = readItems(world.stateDir, key); assert.equal(it!.priorityProof, "ledger");
	const { m: receiver, ledger } = await mainAt("receiver", r.sb), claim = await receiver.call("pool", { action: "claim", item: it!.id }); assert.equal(claim.isError, false, text(claim));
	const imported = await receiver.call("todo", JSON.parse(/todo (\{.*\})\.$/.exec(text(claim))![1]!)); assert.equal(imported.isError, false, text(imported));
	assert.equal(ledger.state.tasks[0]?.metadata?.priority, "urgent");
});

test("the offline pool sweep checks a moved urgent uid against the role record's source ledger", () => {
	const r = repos(), moves = mkdtempSync(join(tmpdir(), "sb-pool-moves-")), from = "poster", file = join(world.stateDir, `old_${from}.jsonl`), moveId = "one";
	mkdirSync(rolesDir(world.stateDir), { recursive: true });
	writeFileSync(recordPath(world.stateDir, file), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "w", file, at: 1 }));
	const task = { id: 1, uid: "t_aaaaaaaaaa", subject: "verify", status: "pending", metadata: { priority: "urgent", ticket: "web-7" } };
	writeFileSync(file, [ { type: "session", id: from }, { type: "custom", id: "leaf", parentId: null, customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ ...task, status: "deleted", moved: { moveId, from, to: "pool" } }] } } ].map(e => JSON.stringify(e)).join("\n"));
	const move = { kind: "todo/move-v1", moveId, from, to: "pool", tasks: [task] };
	writeFileSync(join(moves, "one.json"), JSON.stringify(move)); writeFileSync(join(moves, "two.json"), JSON.stringify({ ...move, moveId: "another" }));
	assert.equal(sweepMoves(world.stateDir, moves, Date.now(), () => r.sb), 1);
	assert.deepEqual(readItems(world.stateDir, poolKey(r.sb).key).map(it => it.priorityProof), ["ledger"]);
});

test("a move to pool becomes one item per todo, its blockedBy their after; a move nobody posted is posted at the turn's end, and by the server's start sweep", async () => {
	const r = repos(), { m, moves } = await mainAt("m1", r.sb), key = poolKey(r.sb).key;
	await m.call("todo", { action: "create", tasks: [{ subject: "first" }, { subject: "second", blockedBy: [1] }] });
	const moved = await m.call("todo", { action: "move", ids: [1, 2], to: "pool" });
	const path = (moved.result.details as { movePath: string }).movePath;
	const posted = await m.call("pool", { action: "post", move: path });
	assert.equal(posted.isError, false, text(posted));
	const items = readItems(world.stateDir, key).sort((a, b) => a.posted.at - b.posted.at || (a.after ? 1 : -1));
	const first = items.find((i) => i.task.subject === "first")!, second = items.find((i) => i.task.subject === "second")!;
	assert.deepEqual(second.after, [first.id]);
	// Not posted: the turn's end posts it.
	await m.call("todo", { action: "create", tasks: [{ subject: "third" }] });
	await m.call("todo", { action: "move", ids: [3], to: "pool" });
	await m.fire("agent_end", {});
	assert.ok(readItems(world.stateDir, key).some((i) => i.task.subject === "third"));
	// A move left from a session that ended: the server's start sweep.
	writeFileSync(join(moves, "left.json"), JSON.stringify({ kind: "todo/move-v1", moveId: "left-1", from: "gone-1", to: "pool", tasks: [{ id: 9, subject: "left over", status: "pending" }] }));
	assert.equal(sweepMoves(world.stateDir, moves, Date.now(), (from) => (from === "gone-1" ? r.sb : undefined)), 1);
	assert.ok(readItems(world.stateDir, key).some((i) => i.task.subject === "left over"));
	assert.equal(sweepMoves(world.stateDir, moves, Date.now(), () => r.sb), 0, "posted once");
});

const hour = 3_600_000, start = Date.parse("2026-12-12T01:02:03.456Z");
async function timedMove(bound = true) {
	const clock = { now: start };
	const r = repos(), dir = world.stateDir, { key } = poolKey(r.sb), { m, ledger, moves } = await mainAt("poster", r.wt, undefined, () => clock.now);
	const store = storeOf(r.sb);
	store.init({ root: r.sb });
	if (bound) store.setBinding({ source: "linear", targets: ["EX"] });
	const later = start + 23.5 * hour;
	await m.call("todo", { action: "create", tasks: [{ subject: "ready" }, { subject: "later", metadata: { until: new Date(later).toISOString() }, blockedBy: [1] }] });
	const moveAgain = () => m.call("todo", { action: "move", ids: [1, 2], to: "pool" });
	const moved = await moveAgain(); assert.equal(moved.isError, false, text(moved));
	const move = (moved.result.details as { movePath: string }).movePath, original = readFileSync(move, "utf8");
	assert.deepEqual(ledger.state.tasks.map(t => t.status), ["deleted", "deleted"]);
	const post = (until?: string, file = move) => m.call("pool", { action: "post", move: file, until });
	const rows = () => readItems(dir, key).sort((a, b) => a.after ? 1 : b.after ? -1 : 0);
	const sweep = (now: number, project = r.sb) => sweepMoves(dir, moves, now, from => from === m.id ? project : undefined);
	const pending = () => { assert.deepEqual(rows(), []); assert.equal(readFileSync(move, "utf8"), original); };
	const posted = (deadline: number) => {
		const items = rows(), [first, second] = items;
		assert.deepEqual(items.map(i => i.task.uid), ledger.state.tasks.map(t => t.uid));
		assert.deepEqual(items.map(i => i.until), [deadline, Math.max(later, deadline)]);
		assert.deepEqual(second!.after, [first!.id]); assert.equal(existsSync(move), false);
		assert.ok("refusal" in claimItem(dir, key, first!.id, { by: "other", now: deadline - 1 }));
		assert.ok("item" in claimItem(dir, key, first!.id, { by: "other", now: deadline }));
	};
	// Before long moves could bind, an explicit post left this receipt and the untouched ledger file.
	const hold = (hours = 25, placement = {}) => {
		const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
		const { from, moveId, tasks } = JSON.parse(original), path = join(poolsDir(dir), 'move-posts', 'pending');
		const receipt = { key, project: r.sb, file: `${moveId}.json`, batch: hash([[1, tasks[0].uid, []], [2, tasks[1].uid, [0]]]),
			post: { until: start + hours * hour, ...placement }, carried: [null, later] };
		mkdirSync(path, { recursive: true }); writeFileSync(join(path, hash([from, moveId])), JSON.stringify(receipt));
		pending();
	};
	return { r, m, ledger, moves, move, original, rows, sweep, pending, posted, post, moveAgain, clock, hold };
}

async function enableAutoWrap() {
	world.herdr.workspaces.push({ workspace_id: "wposter", label: "Poster", tokens: {} });
	world.herdr.addTab("wposter:t1", "main");
	await world.tower("tower-wposter", "wposter:t9", "wposter:p9").start();
	writeFileSync(join(world.stateDir, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date(start).toISOString(), by: { via: "pi", name: "test" } })));
}

for (const recovery of ["agent_end", "boss_wrap", "startup sweep"]) test(`a legacy hold keeps its absolute deadline through ${recovery} and restart`, async () => {
	if (recovery === "boss_wrap") await enableAutoWrap();
	const w = await timedMove();
	w.hold();
	if (recovery === "agent_end") await w.m.fire("agent_end");
	if (recovery === "boss_wrap") {
		const open = postItem(world.stateDir, { project: w.r.sb, now: start, by: `session:${w.m.id}`, task: { subject: "Unclaimed" } });
		const result = await w.m.call("boss_wrap", { summary: "Handoff." });
		assert.equal(result.isError, false, text(result)); assert.deepEqual(result.result.details, { wrapped: false });
		const question = world.broker.delivered.find(d => d.message.includes("why=blocked"))?.message ?? "";
		assert.ok(question.includes(open.id) && question.includes(new Date(start + 25 * hour).toISOString()), question);
		assert.deepEqual(w.rows().map(i => i.id), [open.id]); assert.equal(readFileSync(w.move, "utf8"), w.original);
		assert.equal(w.sweep(start + hour), 0); assert.equal(w.sweep(start + hour + 1), 2);
		assert.deepEqual(w.rows().filter(i => i.id !== open.id).map(i => i.until), [start + 25 * hour, start + 25 * hour]);
		return;
	}
	if (recovery === "startup sweep") assert.equal(w.sweep(start), 0);
	w.pending();
	assert.equal(w.sweep(start + hour), 0, "exactly 24h still needs ttt"); w.pending();
	assert.equal(w.sweep(start + hour + 1), 2); w.posted(start + 25 * hour);
	assert.equal(w.sweep(start + hour + 2), 0);
	await w.moveAgain(); assert.match(text(await w.post("23h")), /posted already/);
	assert.equal(w.rows().length, 2);
});

test("a recovered move queues behind work posted before its deadline, even for the original poster", async () => {
	const w = await timedMove(), deadline = start + 25 * hour;
	w.hold();
	assert.equal(w.sweep(start + 2 * hour), 2);
	const waiting = postItem(world.stateDir, { project: w.r.sb, by: "boss", now: deadline - 1, task: { subject: "already waiting" } });
	w.clock.now = deadline;
	for (const expected of [waiting.id, w.rows().find(i => i.task.subject === "ready")!.id]) {
		const got = await w.m.call("pool", { action: "claim" });
		assert.equal(got.isError, false, text(got)); assert.equal((got.result.details as { item: string }).item, expected);
	}
	assert.equal((await w.m.call("pool", { action: "claim" })).isError, true, "the second move still waits on the first");
});

test("a held move appears in the wrap summary but does not prevent auto wrap or later recovery", async () => {
	await enableAutoWrap();
	const w = await timedMove(), deadline = start + 72 * hour;
	w.hold(72);
	await w.m.fire("agent_end"); w.clock.now += 47 * hour;
	const wrap = await w.m.call("boss_wrap", { summary: "Handoff." });
	assert.equal(wrap.isError, false, text(wrap)); assert.deepEqual(wrap.result.details, { wrapped: true, auto: true }, text(wrap));
	assert.equal(world.broker.delivered.some(d => d.message.includes("why=blocked")), false);
	const summary = world.broker.delivered.find(d => d.message.includes("why=milestone"))?.message ?? "";
	assert.match(summary, /Handoff\..*held.*#1.*#2/is); assert.ok(summary.includes(new Date(deadline).toISOString()));
	await until(() => world.gone.has(w.m.id), "wrapped session closed"); w.pending();
	assert.equal(w.sweep(deadline - 24 * hour), 0); assert.equal(w.sweep(deadline - 24 * hour + 1), 2); w.posted(deadline);
});

for (const retry of [undefined, "26h", "25h"]) test(`a verified retry adds a link without shortening the hold (until: ${retry})`, async () => {
	const w = await timedMove(), link = "car:abcdef1";
	w.hold(26);
	const add = await w.m.call("pool", { action: "post", move: w.move, waitsOn: [link], until: retry });
	assert.equal(add.isError, true); assert.match(text(add), /listener/i); assert.equal(w.sweep(start + 2 * hour), 0);
	assert.equal(w.rows().length, 2); assert.equal(w.sweep(start + 2 * hour + 1), 0);
	assert.ok(w.rows().every(i => i.waitsOn?.includes(link) && i.until === start + 26 * hour));
});

test("a named-device move stays local on recovery, as on an explicit post while blocked", async () => {
	const w = await timedMove();
	const result = await w.m.call("pool", { action: "post", move: w.move, until: "25h", device: "box" });
	assert.match(text(result), /stays here: blocked until/); assert.match(text(result), /listener/); await w.m.fire("agent_end");
	w.clock.now += 2 * hour; await w.m.fire("agent_end");
	assert.deepEqual(w.rows().map(i => i.device), [undefined, undefined]); w.posted(start + 25 * hour);
});

test("a restart after writing the posted mark clears the outstanding receipt without another post", async () => {
	const w = await timedMove(), pending = join(poolsDir(world.stateDir), "move-posts", "pending");
	w.hold();
	const receipt = join(pending, readdirSync(pending)[0]!), saved = readFileSync(receipt);
	assert.equal(w.sweep(start + 2 * hour), 2); w.posted(start + 25 * hour);
	writeFileSync(receipt, saved); writeFileSync(w.move, w.original);
	assert.equal(w.sweep(start + 2 * hour), 0); assert.equal(w.rows().length, 2); assert.equal(existsSync(receipt), false);
});

test("another turn can recover without a restart once the wait is under 24 hours", async () => {
	const w = await timedMove();
	w.hold(); await w.m.fire("agent_end");
	w.clock.now = start + hour; await w.m.fire("agent_end"); w.pending();
	w.clock.now++; await w.m.fire("agent_end"); await w.m.fire("agent_end"); w.posted(start + 25 * hour);
});

test("a running server retries only held moves, not unrelated fresh files, without needing another turn", async () => {
	const w = await timedMove(), dir = world.stateDir, file = join(dir, `date_${w.m.id}.jsonl`);
	mkdirSync(rolesDir(dir), { recursive: true });
	writeFileSync(recordPath(dir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: start }));
	writeFileSync(file, [{ type: "session", id: w.m.id }, { type: "custom", id: "leaf", parentId: null, customType: "todo/v1", data: { v: 1, ...w.ledger.state } }].map(v => JSON.stringify(v)).join("\n"));
	w.hold(); await w.m.fire("agent_end");
	const watch = createPoolWatch({ stateDir: dir, now: () => w.clock.now, ledgerMoves: w.moves, cwdOf: () => w.r.sb, live: () => new Set([w.m.id]),
		log: event => assert.doesNotMatch(event, /error/), tell: async () => false, tellTower: async () => false, tellHead: async () => false });
	await watch.tick([], []); w.pending();
	const fresh = join(w.moves, "fresh.json");
	writeFileSync(fresh, JSON.stringify({ ...JSON.parse(w.original), moveId: "fresh", tasks: [{ id: 3, subject: "this turn" }] }));
	w.clock.now += hour; await watch.tick([], []); w.pending();
	w.clock.now++; await watch.tick([], []); await watch.tick([], []); w.posted(start + 25 * hour);
	assert.deepEqual(w.rows().map(i => i.movedUid), w.ledger.state.tasks.map(t => t.uid));
	assert.ok(existsSync(fresh)); await w.m.fire("agent_end"); assert.equal(w.rows().length, 2);
});

for (const mode of ["turn", "sweep", "correction"]) test(`a held move keeps its post links and placement at ${mode}`, async () => {
	const w = await timedMove(), target = await mainAt("recipient", w.r.sb), link = "car:abcdef1";
	const placement = mode === "turn" ? { every: "1h" } : { device: { to: "auto" } };
	w.hold(25, { waitsOn: [link], for: target.m.id, ...placement }); await w.m.fire("agent_end");
	w.clock.now += 2 * hour;
	if (mode === "turn") await w.m.fire("agent_end");
	if (mode === "sweep") assert.equal(w.sweep(w.clock.now), 2);
	if (mode === "correction") assert.equal((await w.post("22h")).isError, false);
	const [first, second] = w.rows(); assert.ok(first && second);
	assert.equal(first.until, start + (mode === "correction" ? 24 : 25) * hour);
	assert.deepEqual(first.waitsOn, [link]); assert.ok(second.waitsOn?.includes(link));
	assert.equal(first.for?.session, target.m.id);
	if (mode === "turn") assert.equal(first.every, hour); else assert.equal(first.device?.to, "auto");
	assert.ok("refusal" in claimItem(world.stateDir, poolKey(w.r.sb).key, first.id, { by: target.m.id, now: start + 30 * hour }));
});

test("only an authorized sweep may use the held project's path when the source topic has changed", async () => {
	const w = await timedMove(); w.hold();
	assert.equal(sweepMoves(world.stateDir, w.moves, start + 2 * hour, () => undefined), 0); w.pending();
	w.m.cwd = w.r.ttt;
	assert.equal((await w.post("1h")).isError, true, "no cross-project explicit retry"); w.pending();
	assert.equal(w.sweep(start + 2 * hour, w.r.ttt), 2); w.posted(start + 25 * hour);
	assert.deepEqual(readItems(world.stateDir, poolKey(w.r.ttt).key), []);
	assert.equal(w.rows()[0]!.task.metadata?.cwd, w.r.sb);
});

test("a sweep and a session resolving different projects cannot publish the same move twice", async () => {
	const w = await timedMove(); assert.equal(w.sweep(start, w.r.ttt), 2);
	await w.moveAgain(); await w.m.fire("agent_end");
	assert.deepEqual(w.rows(), []);
	assert.equal(readItems(world.stateDir, poolKey(w.r.ttt).key).length, 2);
});

test("only the poster can correct a refused deadline; the later carried wait and source proof survive", async () => {
	const w = await timedMove();
	w.hold(24);
	const { m: other } = await mainAt("other", w.r.sb);
	assert.match(text(await other.call("pool", { action: "post", move: w.move, until: "1h" })), /another session/);
	assert.match(text(await w.m.call("pool", { action: "post", move: w.move, project: w.r.ttt, until: "1h" })), /own project/);
	assert.equal(w.sweep(start, w.r.ttt), 0, "a different project must not consume the pending move"); w.pending();
	w.pending();
	const ok = await w.post("23h"); assert.equal(ok.isError, false, text(ok));
	await w.m.fire("agent_end"); assert.equal(w.sweep(start), 0); w.posted(start + 23 * hour);
	assert.deepEqual(w.rows().map(i => i.movedUid), w.ledger.state.tasks.map(t => t.uid));
});

test("a refused batch cannot be partially posted or gain urgent proof through an edited retry", async () => {
	const w = await timedMove(), file = join(world.stateDir, "retry.json"), batch = JSON.parse(w.original);
	w.hold();
	writeFileSync(file, JSON.stringify({ ...batch, tasks: batch.tasks.slice(0, 1) }));
	assert.equal((await w.post("1h", file)).isError, true); w.pending();
	batch.tasks[1].metadata.priority = "urgent"; batch.tasks[1].priorityProof = "ledger";
	writeFileSync(file, JSON.stringify(batch));
	assert.match(text(await w.post("1h", file)), /urgent todo/); w.pending();
	assert.equal(w.sweep(start), 0); assert.equal(w.sweep(start + 2 * hour), 2); w.posted(start + 25 * hour);
});

test("neither a foreign poster nor a mismatched source todo can impose a wait on an untouched move", async () => {
	const w = await timedMove(), batch = JSON.parse(w.original), file = join(world.stateDir, "unrelated.json");
	const { m: other } = await mainAt("other", w.r.sb);
	assert.match(text(await other.call("pool", { action: "post", move: w.move, until: "25h" })), /another session/);
	batch.tasks[0].id = 3; batch.tasks[0].movedUid = batch.tasks[0].uid;
	writeFileSync(file, JSON.stringify(batch));
	assert.equal((await w.post("25h", file)).isError, true); w.pending();
	await w.m.fire("agent_end");
	assert.deepEqual(w.rows().map(i => i.until), [undefined, start + 23.5 * hour]);
});

test("a broken second task on recovery writes no first item, and the repaired batch posts once", async () => {
	const w = await timedMove(), batch = JSON.parse(w.original);
	w.hold();
	delete batch.tasks[1].subject;
	writeFileSync(w.move, JSON.stringify(batch));
	assert.equal(w.sweep(start + 2 * hour), 0); assert.deepEqual(w.rows(), []);
	writeFileSync(w.move, w.original); assert.equal(w.sweep(start + 2 * hour), 2); w.posted(start + 25 * hour);
});

test("a restored move file cannot erase a later carried deadline on the corrected retry", async () => {
	const w = await timedMove(), batch = JSON.parse(w.original);
	w.hold();
	delete batch.tasks[1].metadata.until;
	writeFileSync(w.move, JSON.stringify(batch));
	const retry = await w.post("23h"); assert.equal(retry.isError, false, text(retry));
	w.posted(start + 23 * hour);
});

test("a long explicit move in an unbound store posts once with its full wait", async () => {
	const w = await timedMove(false), ok = await w.post("25h"); assert.equal(ok.isError, false, text(ok));
	await w.m.fire("agent_end"); w.posted(start + 25 * hour);
});

test("a deadline and its posted mark belong to one source, even when a different move repeats the id", async () => {
	const w = await timedMove(), file = join(world.stateDir, "another.json"), batch = JSON.parse(w.original);
	w.hold();
	const { m } = await mainAt("another", w.r.sb);
	writeFileSync(file, JSON.stringify({ ...batch, from: m.id, tasks: [{ id: 1, subject: "independent" }] }));
	assert.equal((await m.call("pool", { action: "post", move: file })).isError, false);
	assert.deepEqual(w.rows().map(i => [i.task.subject, i.until]), [["independent", undefined]]);
	assert.equal(w.sweep(start), 0); assert.equal(w.sweep(start + 2 * hour), 2);
	assert.equal(w.rows().filter(i => i.until === start + 25 * hour).length, 2);
});

test("claim with no item takes the oldest its topic covers, breaking a time tie in favor of this main's directed item", async () => {
	const r = repos(), { m, ledger } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, now = Date.now();
	const older = postItem(world.stateDir, { project: r.sb, task: { subject: "older" }, by: "boss", now: now - 60_000 });
	postItem(world.stateDir, { project: r.sb, task: { subject: "same age" }, by: "boss", now });
	const directed = postItem(world.stateDir, { project: r.sb, task: { subject: "mine" }, by: "boss", now, for: { session: "m1", until: now + 600_000 } });
	const far = postItem(world.stateDir, { project: r.sb, task: { subject: "elsewhere", anchor: `cd ${r.ttt} && npm test` }, by: "boss", now: now - 120_000 });
	const first = await m.call("pool", { action: "claim" });
	assert.equal((first.result.details as { item: string }).item, older.id, "age precedes direction (shared-pool §6)");
	const got = await m.call("pool", { action: "claim" });
	assert.equal(got.isError, false, text(got));
	assert.equal((got.result.details as { item: string }).item, directed.id);
	const call = JSON.parse(/todo (\{.*\})\.$/.exec(text(got))![1]!);
	await m.call("todo", call);
	assert.equal(ledger.state.tasks.at(-1)!.subject, "mine");
	const next = await m.call("pool", { action: "claim" });
	assert.equal(readItem(world.stateDir, key, (next.result.details as { item: string }).item)!.task.subject, "same age", "the oldest covered, not the uncovered older one");
	const refused = await m.call("pool", { action: "claim", item: far.id });
	assert.match(text(refused), /topic/);
});

test("return keeps the evidence and clears the owner; drop only by the poster or a tower", async () => {
	const r = repos(), { m } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "work" }, by: "boss", now });
	const got = await m.call("pool", { action: "claim", item: it.id });
	await m.call("todo", JSON.parse(/todo (\{.*\})\.$/.exec(text(got))![1]!));
	await m.call("todo", { action: "update", id: 1, owner: "w1", status: "in_progress", metadata: { note: "half" } });
	const back = await m.call("pool", { action: "return", item: it.id, why: "blocked on review" });
	assert.equal(back.isError, false, text(back));
	const after = readItem(world.stateDir, key, it.id)!;
	assert.equal(after.state, "open");
	assert.equal(after.task.owner, undefined);
	assert.equal((after.task.metadata as Record<string, unknown>).note, "half");
	assert.equal((after.task.metadata as Record<string, unknown>).pool, undefined);
	assert.equal(after.history.at(-1)!.why, "blocked on review");
	const theirs = await m.call("pool", { action: "drop", item: it.id });
	assert.match(text(theirs), /poster/);
	await m.call("pool", { action: "post", what: "own" });
	const own = readItems(world.stateDir, key).find((i) => i.task.subject === "own")!;
	const dropped = await m.call("pool", { action: "drop", item: own.id, why: "not needed" });
	assert.equal(dropped.isError, false, text(dropped));
	assert.equal(readItem(world.stateDir, key, own.id)!.state, "dropped");
});

test("a workspace tower posts only to the projects of its own workspace's panes", async () => {
	const r = repos(), m = world.agent({ id: "m1", name: "main m1", pane: "wT:p1", tab: "wT:t1" });
	await m.start();
	const tower = world.tower("tower-wT", "wT:t7", "wT:p7");
	await tower.start();
	for (const p of world.herdr.panes) if (p.pane_id === "wT:p1") p.cwd = r.wt;
	assert.ok(tower.tools.has("pool"), "a pi tower has the pool tool");
	const req={item:'p_abcdefghij', device:'ci-box'};
	assert.match(text(await tower.call('pool',{action:'post',...req})),/Straw Link is not set up/, 'a local tower approval reaches the link holder');
	assert.match(text(await tower.call('pool',{action:'claim',...req})),/main/, 'a tower still cannot request work');
	const ok = await tower.call("pool", { action: "post", project: r.sb, what: "in its workspace" });
	assert.equal(ok.isError, false, text(ok));
	const out = await tower.call("pool", { action: "post", project: r.ttt, what: "elsewhere" });
	assert.equal(out.isError, true);
	assert.match(text(out), /workspace/);
	assert.equal(readItems(world.stateDir, poolKey(r.ttt).key).length, 0);
	void m;
});

test("a member may hand off an unrelated todo without claiming pool work", async () => {
	const r = repos(), moves = mkdtempSync(join(tmpdir(), "sb-pool-f3-")), member = world.agent({ id: "mem3", pane: "wf3:p2", tab: "wf3:t1" });
	member.cwd = r.sb;
	const ledger = attachLedger(member, moves), lead = world.agent({ id: "lead3", pane: "wf3:p1", tab: "wf3:t1" });
	await lead.start();
	await lead.promote(); // the tab has a main, so the member's first todo does not promote it (src/chatter.ts)
	await member.start();
	await member.call("todo", { action: "create", tasks: [{ subject: "teammate work" }] });
	assert.equal(member.tokens.sb_role, "member");
	const moved = await member.call("todo", { action: "move", ids: [1], to: "pool" });
	assert.equal(moved.isError, false, text(moved));
	assert.equal(ledger.state.tasks[0]!.status, "deleted");
	await member.fire("agent_end", {});
	assert.equal(readItems(world.stateDir, poolKey(r.sb).key).length, 1);
});

test("F009: a workspace tower drops only items of its own workspace's projects", async () => {
	const r = repos(), m = world.agent({ id: "m9", name: "main m9", pane: "wD:p1", tab: "wD:t1" });
	await m.start();
	const tower = world.tower("tower-wD", "wD:t7", "wD:p7");
	await tower.start();
	for (const p of world.herdr.panes) if (p.pane_id === "wD:p1") p.cwd = r.wt;
	const there = postItem(world.stateDir, { project: r.ttt, task: { subject: "elsewhere" }, by: "boss", now: Date.now() });
	const out = await tower.call("pool", { action: "drop", project: r.ttt, item: there.id });
	assert.equal(out.isError, true, text(out));
	assert.equal(readItem(world.stateDir, poolKey(r.ttt).key, there.id)!.state, "open");
	const here = postItem(world.stateDir, { project: r.sb, task: { subject: "here" }, by: "boss", now: Date.now() });
	const ok = await tower.call("pool", { action: "drop", project: r.sb, item: here.id });
	assert.equal(ok.isError, false, text(ok));
	void m;
});

test("F017: a teammate's turn takes no pool action: claim, drop and list are refused as post is", async () => {
	const { createPool } = await import("../src/pool/tool.ts");
	const r = repos(), tools = new Map<string, { execute: (...a: unknown[]) => Promise<unknown> }>();
	const pi = { registerTool: (t: { name: string; execute: (...a: unknown[]) => Promise<unknown> }) => tools.set(t.name, t), on: () => {}, events: { on: () => {}, emit: () => {} }, getSessionName: () => "m17", getActiveTools: () => [], setActiveTools: () => {} };
	const kit = { pi, cfg: { now: () => Date.now(), cwd: () => r.sb, env: {} }, s: { isTower: false, isTrain: false, branch: () => [], saved: {} }, me: () => "m17", role: () => "main", guiDir: world.stateDir } as never;
	const pool = createPool(kit, { duty: () => "coordinator", remote: () => true, topic: () => undefined, attended: () => true });
	pool.addTool();
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "session:m17", now: Date.now() });
	for (const p of [{ action: "list" }, { action: "claim" }, { action: "drop", item: it.id }]) await assert.rejects(tools.get("pool")!.execute("c", p, undefined, undefined, { cwd: r.sb }), /teammate/, JSON.stringify(p));
	assert.equal(readItem(world.stateDir, poolKey(r.sb).key, it.id)!.state, "open");
});

test("small gap: an item directed at a main that handed over is claimable by its successor; an unknown after id is refused at post", async () => {
	const { recordPath } = await import("../src/roles.ts");
	const { mkdirSync } = await import("node:fs");
	const r = repos(), { m } = await mainAt("succ", r.sb), now = Date.now();
	const file = join(world.stateDir, "sessions", "2026-12-02T00-00-00-000Z_pred.jsonl");
	mkdirSync(join(world.stateDir, "roles"), { recursive: true });
	writeFileSync(recordPath(world.stateDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to: "succ" } }));
	const directed = postItem(world.stateDir, { project: r.sb, task: { subject: "for pred" }, by: "boss", now, for: { session: "pred", until: now + 600_000 } });
	const got = await m.call("pool", { action: "claim" });
	assert.equal(got.isError, false, text(got));
	assert.equal((got.result.details as { item: string }).item, directed.id);
	const bad = await m.call("pool", { action: "post", what: "w", after: ["p_abcdefghij"] });
	assert.equal(bad.isError, true, text(bad));
	assert.match(text(bad), /after/);
});

test("R2-F005: a claim returned for no room on the device does not count toward a standing item's hold", async () => {
	const { createPool } = await import("../src/pool/tool.ts");
	const { writeDevice, capDir } = await import("../src/capacity.ts");
	const { mkdirSync } = await import("node:fs");
	const r = repos(), tools = new Map<string, { execute: (...a: unknown[]) => Promise<unknown> }>();
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ capacity: { budget: 1 } }));
	const cap = capDir(join(world.stateDir, "board"));
	mkdirSync(cap, { recursive: true });
	writeDevice(cap, { v: 1, at: Date.now(), points: 1, budget: 1, load1: 0, cores: 8, ready: 0, open: 0, unattended: true, mains: [] });
	const emitted: string[] = [];
	const pi = { registerTool: (t: { name: string; execute: (...a: unknown[]) => Promise<unknown> }) => tools.set(t.name, t), on: () => {}, events: { on: () => {}, emit: (event: string) => emitted.push(event) }, getSessionName: () => "m5", getActiveTools: () => [], setActiveTools: () => {} };
	const kit = { pi, cfg: { now: () => Date.now(), cwd: () => r.sb, env: {} }, s: { isTower: false, isTrain: false, branch: () => [], saved: {} }, me: () => "m5", role: () => "main", guiDir: world.stateDir } as never;
	const pool = createPool(kit, { duty: () => "coordinator", remote: () => false, topic: () => undefined, attended: () => false });
	pool.addTool();
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "nightly" }, by: "boss", now: Date.now() - 1000, every: 86_400_000 });
	for (let i = 0; i < 3; i++) await assert.rejects(tools.get("pool")!.execute("c", { action: "claim", item: it.id }, undefined, undefined, { cwd: r.sb }), /capacity points/);
	const back = readItem(world.stateDir, poolKey(r.sb).key, it.id)!;
	assert.equal(back.returns ?? 0, 0);
	assert.equal(back.held, undefined);
	assert.ok(!emitted.includes("todo:import"), "a claim without room never reaches the ledger");
});

test("R2-F007: a subagent child's move to pool is refused and tombstones nothing", async () => {
	const r = repos(), kid = world.agent({ id: "kid7", pane: "wk:p3", tab: "wk:t1", env: { PI_SUBAGENT_ID: "sub-7" } });
	kid.cwd = r.sb;
	const ledger = attachLedger(kid, mkdtempSync(join(tmpdir(), "sb-pool-kid-")));
	await kid.start();
	await kid.call("todo", { action: "create", tasks: [{ subject: "child work" }] });
	const mv = await kid.call("todo", { action: "move", ids: [1], to: "pool" });
	assert.equal(mv.isError, true, text(mv));
	assert.equal(ledger.state.tasks[0]!.status, "pending");
});

test("post: a task with no target says the tower decides who takes it; one with a target does not", async () => {
	const r = repos(), { m } = await mainAt("m1", r.sb);
	const loose = await m.call("pool", { action: "post", what: "release pi-roundtable" });
	assert.match(text(loose), /no target: the tower decides who takes it; add metadata\.cwd or an anchor path/);
	const aimed = await m.call("pool", { action: "post", what: "fe2", check: `cd ${r.sb}/apps/fe2 && npm test` });
	assert.doesNotMatch(text(aimed), /no target/);
});

test("decline: an offered main records it once, and the item stays open for the next; a tower declines nothing", async () => {
	const r = repos(), { m } = await mainAt("m1", r.sb), key = poolKey(r.sb).key;
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "w", metadata: { cwd: r.sb } }, by: "boss", now: Date.now() });
	const no = await m.call("pool", { action: "return", item: it.id, why: "not my scope" });
	assert.equal(no.isError, false, text(no));
	await m.call("pool", { action: "return", item: it.id, why: "again" });
	const after = readItem(world.stateDir, key, it.id)!;
	assert.equal(after.state, "open");
	assert.deepEqual(after.declines?.map((d) => [d.by, d.round, d.why]), [["m1", 0, "not my scope"]]);
	const tower = world.tower("tower-wm1", "wm1:t7", "wm1:p7");
	await tower.start();
	assert.equal((await tower.call("pool", { action: "return", project: r.sb, item: it.id })).isError, true);
});

test("unplaceable: a tower of the project marks it and the head tower is told once; a main's mark is refused", async () => {
	const { createPoolWatch } = await import("../src/server/poolwatch.ts");
	const r = repos(), { m } = await mainAt("m1", r.sb), key = poolKey(r.sb).key;
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "nobody's" }, by: "boss", now: Date.now() });
	const refused = await m.call("pool", { action: "unplaceable", item: it.id, why: "x" });
	assert.equal(refused.isError, true);
	assert.match(text(refused), /tower/);
	assert.equal(readItem(world.stateDir, key, it.id)!.unplaceable, undefined);
	const tower = world.tower("tower-wm1", "wm1:t7", "wm1:p7");
	await tower.start();
	for (const p of world.herdr.panes) if (p.pane_id === "wm1:p1") p.cwd = r.sb;
	assert.equal((await tower.call("pool", { action: "unplaceable", project: r.sb, item: it.id })).isError, true, "a why is needed");
	const ok = await tower.call("pool", { action: "unplaceable", project: r.sb, item: it.id, why: "no main covers billing" });
	assert.equal(ok.isError, false, text(ok));
	const head: string[] = [];
	const watch = createPoolWatch({ stateDir: world.stateDir, now: () => Date.now(), log: () => {}, tell: async () => true, tellTower: async () => true, tellHead: async (t) => (head.push(t), true), live: () => new Set(), cwdOf: () => r.sb });
	await watch.tick([], []);
	await watch.tick([], []);
	assert.equal(head.length, 1);
	assert.match(head[0]!, /no main covers billing/);
});

test("drop: a main's open replacement retires only that project's unclaimed one-off item", async () => {
	const r = repos(), { m } = await mainAt("replacement", r.wt), key = poolKey(r.sb).key;
	const make = () => postItem(world.stateDir, { project: r.sb, by: "session:gone", task: { subject: "Watch build" }, now: Date.now(), until: Date.now() + 86400000 });
	const a = make(), b = make(), drop = (item: string) => m.call("pool", { action: "drop", item, why: "watch covered" });
	assert.equal((await drop(a.id)).isError, true);
	await m.call("todo", { action: "create", subject: "Watch build", metadata: { replacesPool: a.id } });
	assert.equal((await drop(b.id)).isError, true);
	const retired = await drop(a.id);
	assert.equal(retired.isError, false, text(retired));
	assert.equal(readItem(world.stateDir, key, a.id)?.state, "dropped");
	assert.match(readItem(world.stateDir, key, a.id)?.history.at(-1)?.why ?? "", /#1/);
	assert.equal((await drop(a.id)).isError, true);
	await m.call("todo", { action: "create", subject: "Watch build", metadata: { replacesPool: b.id } });
	assert.ok("item" in claimItem(world.stateDir, key, b.id, { by: "elsewhere", now: b.until! }));
	assert.equal((await drop(b.id)).isError, true);
	assert.equal(readItem(world.stateDir, key, b.id)?.state, "claimed");
});

test("pool_unplaceable: a tower run marks an item of its workspace's project; another project's is refused", async () => {
	const { runTool } = await import("../src/server/runtools.ts");
	const r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const here = postItem(world.stateDir, { project: r.sb, task: { subject: "here" }, by: "boss", now }), there = postItem(world.stateDir, { project: r.ttt, task: { subject: "there" }, by: "boss", now });
	const elsewhere = [{ pane_id: "wT:p1", workspace_id: "wT", cwd: r.ttt }];
	const host = { boardDir: join(world.stateDir, "board"), identity: "tower-wR", now: () => now, who: { workspace: "wR" }, took: () => undefined, reach: { read: async () => ({ ps: [{ pane_id: "wR:p1", workspace_id: "wR", cwd: r.wt }, ...elsewhere] }) } } as never;
	await assert.rejects(runTool(host, "local", "pool_unplaceable", { item: there.id, why: "x" }), /own workspace's panes/);
	assert.equal(readItem(world.stateDir, poolKey(r.ttt).key, there.id)!.unplaceable, undefined);
	elsewhere.length = 0; // no workspace has a pane in it, so this tower got its notice and is the one to mark it
	assert.match((await runTool(host, "local", "pool_unplaceable", { item: there.id, why: "nobody works there" })).text, /Marked/);
	const ok = await runTool(host, "local", "pool_unplaceable", { item: here.id, why: "no main covers billing" });
	assert.match(ok.text, /head tower/);
	assert.deepEqual([readItem(world.stateDir, key, here.id)!.unplaceable?.by, readItem(world.stateDir, key, here.id)!.unplaceable?.why], ["tower-wR", "no main covers billing"]);
	await assert.rejects(runTool(host, "local", "pool_unplaceable", { item: here.id, why: "again" }), /already/);
	const drop = (item: string, kind: "ally" | "head" | "local") => runTool(host, kind, "pool_drop", { item, why: "duplicate" });
	for (const kind of ["ally", "head"] as const) await assert.rejects(drop(here.id, kind), /local/);
	await assert.rejects(drop(there.id, "local"), /own workspace's panes/);
	assert.equal(readItem(world.stateDir, poolKey(r.ttt).key, there.id)?.state, "open");
	assert.match((await drop(here.id, "local")).text, /Dropped/);
	assert.equal(readItem(world.stateDir, key, here.id)?.state, "dropped");
	await assert.rejects(drop(here.id, "local"), /not dropped/i);
});

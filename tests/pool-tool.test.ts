import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Agent, World } from "./fakes.ts";
import { attachLedger, type Ledger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";
import { sweepMoves } from "../src/pool/post.ts";
import { poolKey, postItem, readItem, readItems } from "../src/pool/store.ts";
import { recordPath, rolesDir } from "../src/roles.ts";

// The `pool` tool (docs/specs/2026-12-02-todo-pool.md §3, §4): posting fresh work and moves, the turn's-end and start-sweep ingest of a move nobody posted, the claim's pick and its topic test, return and drop.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const text = (r: { result: { content: { text?: string }[] } }) => r.result.content.map((c) => c.text).join("");
async function mainAt(id: string, cwd: string, pane = `w${id}:p1`): Promise<{ m: Agent; ledger: Ledger; moves: string }> {
	const moves = mkdtempSync(join(tmpdir(), "sb-pool-moves-")), m = world.agent({ id, name: `main ${id}`, pane, tab: `w${id}:t1` });
	m.cwd = cwd;
	const ledger = attachLedger(m, moves);
	await m.start();
	await m.promote();
	await m.run();
	return { m, ledger, moves };
}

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

test("claim with no item takes the item directed at this main, then the oldest its topic covers; one its topic does not cover is refused", async () => {
	const r = repos(), { m, ledger } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, now = Date.now();
	postItem(world.stateDir, { project: r.sb, task: { subject: "old" }, by: "boss", now: now - 60_000 });
	const directed = postItem(world.stateDir, { project: r.sb, task: { subject: "mine" }, by: "boss", now, for: { session: "m1", until: now + 600_000 } });
	const far = postItem(world.stateDir, { project: r.sb, task: { subject: "elsewhere", anchor: `cd ${r.ttt} && npm test` }, by: "boss", now: now - 120_000 });
	const got = await m.call("pool", { action: "claim" });
	assert.equal(got.isError, false, text(got));
	assert.equal((got.result.details as { item: string }).item, directed.id);
	const call = JSON.parse(/todo (\{.*\})\.$/.exec(text(got))![1]!);
	await m.call("todo", call);
	assert.equal(ledger.state.tasks.at(-1)!.subject, "mine");
	const next = await m.call("pool", { action: "claim" });
	assert.equal(readItem(world.stateDir, key, (next.result.details as { item: string }).item)!.task.subject, "old", "the oldest covered, not the uncovered older one");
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
	const pi = { registerTool: (t: { name: string; execute: (...a: unknown[]) => Promise<unknown> }) => tools.set(t.name, t), on: () => {}, events: { on: () => {}, emit: () => {} }, getSessionName: () => "m5", getActiveTools: () => [], setActiveTools: () => {} };
	const kit = { pi, cfg: { now: () => Date.now(), cwd: () => r.sb, env: {} }, s: { isTower: false, isTrain: false, branch: () => [], saved: {} }, me: () => "m5", role: () => "main", guiDir: world.stateDir } as never;
	const pool = createPool(kit, { duty: () => "coordinator", remote: () => false, topic: () => undefined, attended: () => false });
	pool.addTool();
	const it = postItem(world.stateDir, { project: r.sb, task: { subject: "nightly" }, by: "boss", now: Date.now() - 1000, every: 86_400_000 });
	for (let i = 0; i < 3; i++) await assert.rejects(tools.get("pool")!.execute("c", { action: "claim", item: it.id }, undefined, undefined, { cwd: r.sb }), /capacity points/);
	const back = readItem(world.stateDir, poolKey(r.sb).key, it.id)!;
	assert.equal(back.returns ?? 0, 0);
	assert.equal(back.held, undefined);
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

test("pool_unplaceable: a tower run marks an item of its workspace's project; another project's is refused", async () => {
	const { runTool } = await import("../src/server/runtools.ts");
	const r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const here = postItem(world.stateDir, { project: r.sb, task: { subject: "here" }, by: "boss", now }), there = postItem(world.stateDir, { project: r.ttt, task: { subject: "there" }, by: "boss", now });
	const host = { boardDir: join(world.stateDir, "board"), identity: "tower-wR", now: () => now, who: { workspace: "wR" }, took: () => undefined, reach: { read: async () => ({ ps: [{ pane_id: "wR:p1", workspace_id: "wR", cwd: r.wt }] }) } } as never;
	await assert.rejects(runTool(host, "local", "pool_unplaceable", { item: there.id, why: "x" }), /own workspace's panes/);
	assert.equal(readItem(world.stateDir, poolKey(r.ttt).key, there.id)!.unplaceable, undefined);
	const ok = await runTool(host, "local", "pool_unplaceable", { item: here.id, why: "no main covers billing" });
	assert.match(ok.text, /head tower/);
	assert.deepEqual([readItem(world.stateDir, key, here.id)!.unplaceable?.by, readItem(world.stateDir, key, here.id)!.unplaceable?.why], ["tower-wR", "no main covers billing"]);
	await assert.rejects(runTool(host, "local", "pool_unplaceable", { item: here.id, why: "again" }), /already/);
});

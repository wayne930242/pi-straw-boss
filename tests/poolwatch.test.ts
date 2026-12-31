import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { openStore, storeDirFor, type WorkRecord } from "@weihung1017/work-store";
import { bindOp, releaseOp } from "@weihung1017/work-store/rules";
import { readSide, sideFile, writeSide } from "../src/pool/side.ts";
import { pushItem } from "../src/pool/away.ts";
import { join } from "node:path";
import { test } from "node:test";
import { repos } from "./topic-fixture.ts";
import type { MainCap, MainFacts } from "../src/capacity.ts";
import { writeHeir } from "../src/carry.ts";
import { closeoutPath } from "../src/closeout.ts";
import { parkRole, recordPath } from "../src/roles.ts";
import { claimItem, finishItem, homeOf, poolDir, poolKey, postItem, readItem, returnItem, updateItem } from "../src/pool/store.ts";
import { staleText } from "../src/pool/rule.ts";
import { CarBook } from "../src/server/carbook.ts";
import { diskFate } from "../src/server/carfate.ts";
import { backWord, slipsOfFiles } from "../src/server/carplace.ts";
import { whereAt } from "./where.ts";
import { emptyCar } from "../src/train/cars.ts";
import { topicsDir } from "../src/topic.ts";
import { changeRules } from "../src/server/ruleops.ts";
import { createPoolWatch, type PoolWatchDeps } from "../src/server/poolwatch.ts";
import { startCap } from "../src/server/capops.ts";
import { until } from "./server-world.ts";

// The server's look at the pools (docs/specs/2026-12-02-todo-pool.md §4): an item is offered once to one idle main whose topic covers its own targets, then after 30 minutes or a decline to the next; an item with no
// target goes to the project's tower at once; none to a working pane; a 15-minute wait raises one `pool_waits` to the project's tower; an item a tower marked unplaceable reaches the head tower once; the lease: a dead holder's claim returns at 30 minutes with the progress its journal recorded, a journal that shows it completed marks it done, a closed-out holder's claim waits for `taken` or 24 h, a claim
// not imported is reminded at 10 minutes and returned at 30, and a script whose pid ended is returned. The clock is the test's own.

const MIN = 60_000;
function world() {
	const r = repos(), dir = mkdtempSync(join(tmpdir(), "sb-poolwatch-")), key = poolKey(r.sb).key;
	let now = 1_764_633_600_000;
	const told: { to: string; text: string }[] = [], towers: { workspace?: string; text: string }[] = [], head: { text: string; key: string }[] = [];
	const facts: MainFacts[] = [], caps: MainCap[] = [];
	const deps: PoolWatchDeps = {
		stateDir: dir, now: () => now, log: () => {}, tell: async (to, text) => (told.push({ to, text }), true), tellTower: async (workspace, text) => (towers.push({ workspace, text }), true),
		tellHead: async (text, key) => (head.push({ text, key }), true), cwdOf: () => r.sb, live: () => new Set(facts.map((f) => f.session)),
	};
	const main = (session: string, o: Partial<MainFacts> = {}) => { facts.push({ session, name: `main ${session}`, workspace: "w1", role: "main", state: "idle", workers: [], paneStatus: "idle", duty: "coordinator", worked: now - 20 * MIN, ...o }); caps.push({ v: 1, session, updated: now, doing: [], ready: [], open: 0 }); };
	/** The topic of a main, as a tower records it. */
	const topic = (session: string, repos: string[]) => (mkdirSync(topicsDir(dir), { recursive: true }), writeFileSync(join(topicsDir(dir), `${session}.json`), JSON.stringify({ v: 1, session, name: session, scope: "test", repos, by: "tower", at: now })));
	/** A task with a target of its own: its `metadata.cwd`. */
	const at = (subject: string, cwd = r.sb) => ({ subject, metadata: { cwd } });
	return { r, dir, key, deps, told, towers, head, facts, caps, main, topic, at, now: () => now, step: (ms: number) => void (now += ms) };
}
/** A session file with one `todo/v1` entry holding the claimed task, and the role record that names it. */
function journal(w: ReturnType<typeof world>, session: string, task: Record<string, unknown>) {
	const file = join(w.dir, "sessions", `2026-12-02T00-00-00-000Z_${session}.jsonl`);
	mkdirSync(join(w.dir, "sessions"), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [task] } })}\n`);
	mkdirSync(join(w.dir, "roles"), { recursive: true });
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: "main", pane: "w1:p9", tab: "w1:t9", workspace: "w1", file, at: 1 }));
	return file;
}

test("the pool skips the poster's successor and offers its item to another main", async () => {
	const w = world(); w.main("successor"); w.main("other");
	writeHeir(w.dir, "old", "middle", w.now()); writeHeir(w.dir, "middle", "successor", w.now());
	postItem(w.dir, { project: w.r.sb, task: w.at("Review"), by: "session:old", now: w.now() });
	await createPoolWatch(w.deps).tick(w.facts, w.caps);
	assert.deepEqual(w.told.map(t => t.to), ["other"]);
});

for (const recipient of ["poster", "successor"]) test(`an elapsed item wakes its ${recipient} and offers it once, only after the last link lands`, async () => {
	const w = world(), until = w.now() + 60 * MIN;
	w.main(recipient);
	if (recipient !== "poster") { writeHeir(w.dir, "poster", "middle", w.now()); writeHeir(w.dir, "middle", recipient, w.now()); }
	const dep = postItem(w.dir, { project: w.r.sb, task: w.at("dependency"), by: "boss", now: w.now() });
	const held = claimItem(w.dir, w.key, dep.id, { by: "script:busy", pid: process.pid, lease: until + MIN, now: w.now() });
	assert.ok("n" in held);
	const it = postItem(w.dir, { project: w.r.sb, task: w.at("later"), by: "session:poster", now: w.now(), until, after: [dep.id] });
	const bound = syncTicket(w, "MP-1", { until: new Date(until).toISOString(), cwd: w.r.sb });
	const wakes: string[] = [];
	w.deps.waitDelivery = async () => ({ live: w.deps.live(), tell: async (to, text) => { if (text.includes("time reached")) wakes.push(to); return true; }, tower: async () => false });
	const tick = () => createPoolWatch(w.deps).tick(w.facts, w.caps);
	w.step(60 * MIN - 1); await tick(); assert.equal(w.told.length, 0); assert.equal(wakes.length, 0);
	w.step(1); await tick(); assert.equal(w.told.length, 0); assert.deepEqual(wakes, [recipient]);
	finishItem(w.dir, w.key, dep.id, { n: held.n, now: w.now() });
	w.step(MIN); await tick(); await tick();
	assert.deepEqual(w.told.map(t => t.to), [recipient]); assert.ok(w.told[0]!.text.includes(it.id));
	assert.deepEqual(wakes, [recipient]); assert.ok(!w.towers.some(t => t.text.includes(bound.uid)));
});

test('a handed-over main left open by a watch gets no pool offer',async()=>{
 const w=world();w.main('old');writeHeir(w.dir,'old','next',w.now());
 postItem(w.dir,{project:w.r.sb,task:w.at('Review'),by:'boss',now:w.now()});
 await createPoolWatch(w.deps).tick(w.facts,w.caps);assert.deepEqual(w.told,[]);
});
test("one offer to one idle main, never again to it; none to a working pane", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-1");
	w.main("busy-1", { paneStatus: "working", worked: w.now() - 90 * MIN });
	const it = postItem(w.dir, { project: w.r.sb, task: { ...w.at("Port the parser"), points: 2 }, by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["idle-1"]);
	assert.ok(w.told[0]!.text.includes(it.id) && w.told[0]!.text.includes('pool {"action":"claim"') && w.told[0]!.text.includes('pool {"action":"return"'));
	w.step(10 * MIN);
	await watch.tick(w.facts, w.caps);
	w.step(21 * MIN);
	await watch.tick(w.facts, w.caps);
	w.step(5 * 60 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.length, 1, "no repeat offer to the same main, even hours later");
});

test("an item with no target is offered to no main and goes to the project's tower at once, once per 2 hours", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-u");
	w.topic("idle-u", [w.r.sb]);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "pi-roundtable release" }, by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told, [], "a main whose topic covers the project is not offered it");
	assert.equal(w.towers.length, 1, "at once");
	assert.ok(w.towers[0]!.text.startsWith(`pool_waits: ${it.id}`) && /no target/.test(w.towers[0]!.text));
	w.step(60 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 1);
	w.step(61 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 2, "again after 2 hours");
	assert.deepEqual(w.told, []);
});

test("a targeted item goes only to a main whose topic covers its target; a main with no topic only by its folder", async () => {
	const w = world(), watch = createPoolWatch({ ...w.deps, cwdOf: (s) => (s === "loose" ? w.r.ttt : w.r.sb) });
	w.main("sb-main", { worked: w.now() - 90 * MIN });
	w.topic("sb-main", [w.r.sb]);
	w.main("ttt-main", { worked: w.now() - 5 * MIN });
	w.topic("ttt-main", [join(w.r.ttt, "apps", "fe2")]);
	w.main("loose", { worked: w.now() - 80 * MIN });
	const it = postItem(w.dir, { project: w.r.ttt, task: w.at("fe2 work", join(w.r.ttt, "apps", "fe2")), by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["loose"], "longest idle of the covering: the topic-less main in ttt");
	w.step(31 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["loose", "ttt-main"], "then the main whose topic covers apps/fe2; never sb-main");
	w.step(31 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.length, 2);
	assert.equal(w.towers.filter((t) => t.text.includes(it.id)).length, 1, "none is left: the tower");
});

test("a decline moves the item on at once: the next covering main, then the tower", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("d1", { worked: w.now() - 90 * MIN });
	w.main("d2", { worked: w.now() - 5 * MIN });
	const it = postItem(w.dir, { project: w.r.sb, task: w.at("w"), by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["d1"]);
	const decline = (by: string) => updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, declines: [...(x.declines ?? []), { by, at: w.now(), round: 0, why: "not my scope" }] }));
	decline("d1");
	w.step(MIN);
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["d1", "d2"]);
	decline("d2");
	w.step(MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.length, 2, "no repeat to either");
	assert.equal(w.towers.length, 1);
	assert.match(w.towers[0]!.text, /not my scope/);
});

test("R-F002: an unplaceable mark of an earlier round sends the head nothing", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "back again" }, by: "boss", now: w.now() });
	updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, claims: 1, unplaceable: { at: w.now(), by: "tower-w1", why: "old", round: 0 } }));
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.head, []);
	assert.equal(w.towers.length, 1, "the new round's pool_waits goes to the project's tower");
});

test("an item for a main is offered to that main only", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("other", { worked: w.now() - 99 * MIN });
	w.main("named", { worked: w.now() - MIN });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "yours" }, by: "boss", now: w.now(), for: { session: "named", until: w.now() + 15 * MIN } });
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.to), ["named"]);
	assert.ok(w.told[0]!.text.includes(it.id));
	assert.equal(w.towers.length, 0);
});

test("an item a tower marked unplaceable reaches the head tower once, and raises no more pool_waits", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "nobody's" }, by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 1);
	updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, unplaceable: { at: w.now(), by: "tower-w1", why: "no main covers billing", round: 0 } }));
	w.step(MIN);
	await watch.tick(w.facts, w.caps);
	const told = w.now();
	w.step(3 * 60 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.head.length, 1);
	assert.ok(w.head[0]!.text.startsWith(`pool_unplaceable: ${it.id}`) && w.head[0]!.text.includes("no main covers billing"));
	assert.equal(readItem(w.dir, w.key, it.id)!.unplaceable!.told, told);
	assert.equal(w.towers.length, 1, "the project's tower is not asked again");
});

test("a 15-minute wait with no idle main raises one pool_waits to the project's tower", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("busy-1", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: w.at("w"), by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 0);
	w.step(16 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 1);
	assert.equal(w.towers[0]!.workspace, "w1");
	assert.ok(w.towers[0]!.text.startsWith(`pool_waits: ${it.id}`));
	w.step(30 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.towers.length, 1, "once per 2 hours");
});

test('a parked holder retains its claim after the ordinary revive window, including a server restart', async () => {
	const w = world(), task = { subject: 'Build' }, id = 'parked-1';
	const item = postItem(w.dir, { project: w.r.sb, task, by: 'boss', now: w.now() });
	claimItem(w.dir, w.key, item.id, { by: id, now: w.now() });
	updateItem(w.dir, w.key, item.id, 1, x => ({ ...x, claim: { ...x.claim!, imported: w.now() } }));
	const file = journal(w, id, { id: 1, ...task, status: 'pending', metadata: { pool: { key: w.key, item: item.id, claim: 1 } } });
	parkRole(w.dir, file, 'w1:p9', w.now(), { session: id, name: 'Build', until: w.now() + 4 * 60 * MIN, why: 'CI', links: [], tickets: [] });
	for (let i = 0; i < 3; ++i) {
		await createPoolWatch(w.deps).tick(w.facts, w.caps);
		const held = readItem(w.dir, w.key, item.id)!;
		assert.equal(held.state, 'claimed'); assert.equal(held.claim?.deadSince, undefined);
		w.step(45 * MIN);
	}
});

test("a dead holder's claim returns at 30 minutes with its journal's progress; a completed one is marked done", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() }), c = claimItem(w.dir, w.key, it.id, { by: "dead-1", now: w.now() });
	assert.ok(!("refusal" in c));
	updateItem(w.dir, w.key, it.id, 1, (x) => ({ ...x, claim: { ...x.claim!, imported: w.now() } }));
	journal(w, "dead-1", { id: 1, subject: "w", status: "in_progress", owner: "w1", evidence: [{ command: "npm test", sha: "abc", result: "fail", at: "2026-12-02T00:00:00Z" }], metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)!.state, "claimed", "inside the revive window");
	w.step(31 * MIN);
	await watch.tick(w.facts, w.caps);
	const back = readItem(w.dir, w.key, it.id)!;
	assert.equal(back.state, "open");
	assert.deepEqual(back.task.evidence, [{ command: "npm test", sha: "abc", result: "fail", at: "2026-12-02T00:00:00Z" }]);
	assert.equal(back.task.owner, undefined);
	const it2 = postItem(w.dir, { project: w.r.sb, task: { subject: "w2" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it2.id, { by: "dead-2", now: w.now() });
	journal(w, "dead-2", { id: 1, subject: "w2", status: "completed", evidence: [{ command: "npm test", sha: "def", result: "pass", at: "2026-12-02T00:00:00Z" }], metadata: { pool: { key: w.key, item: it2.id, claim: 1 } } });
	w.step(31 * MIN);
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	const done = readItem(w.dir, w.key, it2.id)!;
	assert.equal(done.state, "done");
	assert.equal(done.last!.sha, "def");
});

for (const end of ["landed", "returned", "none"] as const) test(`a holder that wrapped while its car rides keeps the item off the pool until the car has its end: ${end}`, async () => {
	const w = world(), head = "a".repeat(40), it = postItem(w.dir, { project: w.r.sb, task: { subject: "rides" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "gone-9", now: w.now() });
	const file = journal(w, "gone-9", { id: 1, subject: "rides", status: "completed", handedOver: { to: `car:${head}`, receipt: "r", line: "l", at: "2026-12-24T00:00:00Z" }, metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	rmSync(recordPath(w.dir, file));
	mkdirSync(join(w.dir, "closeouts"), { recursive: true });
	writeFileSync(closeoutPath(w.dir, file), JSON.stringify({ v: 1, at: w.now(), step: "closed", main: { session: "gone-9", file, name: "gone", workspace: "w1" }, role: null, lineage: [file], runs: [] }));
	const car = emptyCar({ project: "acme", app: "web", tickets: ["MP-1"], branch: "fix", head, coordinator: "gone-9" }), by = { session: "integ", name: "integ", role: "main" as const };
	car.states.push({ state: "received", at: "2026-12-24T00:00:00Z", by, train: "2026-12-24-ha", departs: "next" });
	const cars = [car];
	w.deps.fate = CarBook.prototype.fate.bind({ slips: () => slipsOfFiles(cars) } as never);
	const watch = createPoolWatch(w.deps), look = async () => { w.step(MIN); await watch.tick(w.facts, w.caps); return readItem(w.dir, w.key, it.id)!; };
	assert.equal((await look()).state, "claimed", "the car rides");
	if (end === "landed") car.states.push({ state: "landed", at: "2026-12-24T01:00:00Z", by, version: "1", commit: head });
	else if (end === "returned") car.states.push({ state: "returned", at: "2026-12-24T01:00:00Z", by, reason: "gate red: api" });
	else cars.length = 0;
	const after = await look();
	assert.equal(after.state, end === "landed" ? "done" : "open");
	if (end === "returned") assert.match(after.history.at(-1)!.why!, /gate red: api/);
	if (end === "none") assert.match(String(after.task.description), /nothing here says how car:a{40} ended: look whether it landed/, "a car nobody knows is no proof of a landing");
});

test("a live holder whose copy is gone: the item is done half an hour after the landing, not before, and not when the claim rides in no car", async () => {
	const w = world(), uid = "t_zyxwvutsrq", post = (subject: string) => postItem(w.dir, { project: w.r.sb, task: { subject }, by: "boss", now: w.now() }), rides = post("rides"), plain = post("plain");
	for (const it of [rides, plain]) {
		claimItem(w.dir, w.key, it.id, { by: "main-1", now: w.now() });
		updateItem(w.dir, w.key, it.id, 1, (x) => ({ ...x, claim: { ...x.claim!, uid, imported: w.now(), ...(it === rides ? { cars: [`car:${"a".repeat(40)}`] } : {}) } }));
	}
	const landed = whereAt("landed", new Date(w.now()).toISOString());
	Object.assign(w.deps, { live: () => new Set(["main-1"]), fate: () => landed });
	const watch = createPoolWatch(w.deps), look = async (ms: number) => { w.step(ms); await watch.tick(w.facts, w.caps); return [rides, plain].map((it) => readItem(w.dir, w.key, it.id)!.state); };
	assert.deepEqual(await look(29 * MIN), ["claimed", "claimed"], "its own list has the time to settle it");
	assert.deepEqual(await look(2 * MIN), ["done", "claimed"]);
});

for (const end of ["landed", "back"] as const) test(`a holder that deleted the handed-over copy and then died: the item ends with its car, ${end}`, async () => {
	const w = world(), it = postItem(w.dir, { project: w.r.sb, task: { subject: "rides" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "gone-8", now: w.now() });
	updateItem(w.dir, w.key, it.id, 1, (x) => ({ ...x, claim: { ...x.claim!, imported: w.now(), cars: [`car:${"a".repeat(40)}`] } }));
	journal(w, "gone-8", { id: 1, subject: "rides", status: "deleted", handedOver: { to: `car:${"a".repeat(40)}`, receipt: "r", line: "l", at: "2026-12-24T00:00:00Z" }, metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	w.deps.fate = () => whereAt(end, "2026-12-24T00:00:00Z");
	const watch = createPoolWatch(w.deps);
	for (const ms of [MIN, 31 * MIN]) { w.step(ms); await watch.tick(w.facts, w.caps); }
	const now = readItem(w.dir, w.key, it.id)!;
	assert.equal(now.state, end === "landed" ? "done" : "open");
	if (end === "back") assert.match(now.history.at(-1)!.why!, /its car came back after its holder closed: returned: gate red/);
});

test("a holder that only reloads when its car comes back keeps its item: the todo is its own again; one that stays away 30 minutes gives it back with what the next one needs", async () => {
	const w = world(), head = "a".repeat(40), it = postItem(w.dir, { project: w.r.sb, task: { subject: "rides", description: "Port it." }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "away-1", now: w.now() });
	journal(w, "away-1", { id: 1, subject: "rides", description: "Port it, tests first.", status: "completed", handedOver: { to: `car:${head}`, receipt: "r", line: "l", at: "2026-12-24T00:00:00Z" }, metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	w.deps.fate = () => whereAt("back", "2026-12-24T00:00:00Z");
	const watch = createPoolWatch(w.deps), look = async (ms: number) => { w.step(ms); await watch.tick(w.facts, w.caps); return readItem(w.dir, w.key, it.id)!; };
	assert.equal((await look(MIN)).state, "claimed");
	assert.equal((await look(29 * MIN)).state, "claimed");
	const back = await look(2 * MIN);
	assert.equal(back.state, "open");
	assert.equal(back.task.description, "Port it, tests first.\n\nsb: its car came back after its holder closed: returned: gate red (branch fix, head aaaaaaaaaaaa).");
});

test("where a car is that the book does not hold: its file, else the archive; a landing counts once, whatever came before it", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-carfate-")), head = "a".repeat(40), link = `car:${head.slice(0, 12)}`, cars = join(dir, "trainboard", "acme", "cars");
	const by = { session: "integ", name: "integ", role: "main" as const }, file = (app: string) => emptyCar({ project: "acme", app, tickets: ["MP-1"], branch: "fix", head, coordinator: "gone-9" });
	const put = (f: ReturnType<typeof file>) => (mkdirSync(cars, { recursive: true }), writeFileSync(join(cars, `${f.app}-${head.slice(0, 12)}.json`), JSON.stringify(f)));
	assert.equal(diskFate(dir, link), undefined);
	const web = file("web"), api = file("api"), got = { state: "received" as const, at: "2026-12-24T00:00:00Z", by, train: "2026-12-24-ha", departs: "next" };
	web.states.push(got); put(web);
	assert.equal(diskFate(dir, link)?.is, "rides");
	web.states.push({ state: "landed", at: "2026-12-24T01:00:00Z", by, version: "1", commit: head }); put(web);
	assert.equal(diskFate(dir, link)?.is, "landed");
	api.states.push(got, { state: "returned", at: "2026-12-24T01:00:00Z", by, reason: "gate red" }); put(api);
	assert.equal(backWord(diskFate(dir, link)!), "returned: gate red (branch fix, head aaaaaaaaaaaa)", "the same head in another app still has to land");
});

test("a closed-out holder's claim waits for taken or 24 h; a claim not imported is reminded at 10 and returned at 30; a script whose pid ended returns", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const a = postItem(w.dir, { project: w.r.sb, task: { subject: "closed" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, a.id, { by: "gone-1", now: w.now() });
	const file = journal(w, "gone-1", { id: 1, subject: "closed", status: "pending", metadata: { pool: { key: w.key, item: a.id, claim: 1 } } });
	mkdirSync(join(w.dir, "closeouts"), { recursive: true });
	writeFileSync(closeoutPath(w.dir, file), JSON.stringify({ v: 1, at: w.now(), step: "closed", main: { session: "gone-1", file, name: "gone", workspace: "w1" }, role: null, lineage: [file], runs: [] }));
	w.main("live-1", { paneStatus: "working" });
	const b = postItem(w.dir, { project: w.r.sb, task: { subject: "unimported" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, b.id, { by: "live-1", now: w.now() });
	const s = postItem(w.dir, { project: w.r.sb, task: { subject: "script" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, s.id, { by: "script:cron", now: w.now(), pid: 2_147_483_000, lease: w.now() + 3_600_000 });
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, s.id)!.state, "open", "the script's pid is gone");
	w.step(11 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.filter((t) => t.to === "live-1" && t.text.includes(b.id)).length, 1, "reminded once at 10 min");
	w.step(20 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, b.id)!.state, "open", "returned at 30");
	assert.equal(readItem(w.dir, w.key, a.id)!.state, "claimed", "closed out under 24 h: held");
	w.step(24 * 60 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, a.id)!.state, "open", "24 h");
});

test("a standing item held after three returns in a row tells its poster and the project's tower once", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("poster-1", { paneStatus: "working" });
	const s = postItem(w.dir, { project: w.r.sb, task: { subject: "nightly" }, by: "session:poster-1", now: w.now(), every: 86_400_000 });
	for (let i = 0; i < 3; i++) {
		claimItem(w.dir, w.key, s.id, { by: "script:cron", now: w.now(), pid: 2_147_483_000, lease: w.now() + 60_000 });
		await watch.tick(w.facts, w.caps);
	}
	const held = readItem(w.dir, w.key, s.id)!;
	assert.equal(held.returns, 3);
	assert.ok(held.due! >= w.now() + 2 * 3_600_000 - 1);
	const poster = w.told.filter((t) => t.to === "poster-1" && t.text.includes(s.id)), tower = w.towers.filter((t) => t.text.includes(s.id) && t.text.startsWith("pool_held"));
	assert.equal(poster.length, 1);
	assert.equal(tower.length, 1);
	assert.equal(tower[0]!.workspace, "w1");
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.filter((t) => t.to === "poster-1" && t.text.includes(s.id)).length, 1, "once");
});

test("F005: an item whose after is done is offered, and raises no false pool_waits", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-5");
	const a = postItem(w.dir, { project: w.r.sb, task: { subject: "first" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, a.id, { by: "x", now: w.now() });
	finishItem(w.dir, w.key, a.id, { n: 1, now: w.now() });
	const b = postItem(w.dir, { project: w.r.sb, task: w.at("second"), by: "boss", now: w.now(), after: [a.id] });
	await watch.tick(w.facts, w.caps);
	assert.ok(w.told.some((t) => t.to === "idle-5" && t.text.includes(b.id)));
});

import {saveReportMarks} from '../src/server/boxnotice.ts';
test('a drain does not spend a dead local holder’s lease before it can revive',async()=>{
 const w=world(),watch=createPoolWatch(w.deps),it=postItem(w.dir,{project:w.r.sb,task:{subject:'work'},by:'boss',now:w.now()});
 claimItem(w.dir,w.key,it.id,{by:'local',now:w.now()});
 updateItem(w.dir,w.key,it.id,1,x=>({...x,claim:{...x.claim!,imported:w.now()}}));
 journal(w,'local',{id:1,subject:'work',status:'in_progress',metadata:{pool:{key:w.key,item:it.id,claim:1}}});
 saveReportMarks(join(w.dir,'capacity'),{night:{clocks:{},sent:[],received:[],drain:{device:'mac',at:w.now(),until:w.now()+60*MIN}}});
 for(let i=0;i<60;i++){await watch.tick(w.facts,w.caps);w.step(MIN);}
 w.main('local');await watch.tick(w.facts,w.caps);assert.equal(readItem(w.dir,w.key,it.id)?.claim?.by,'local');
});
test("a dead holder's private wait does not block the next offer", async () => {
	const w = world(), watch = createPoolWatch(w.deps); w.main("next");
	const it = postItem(w.dir, { project: w.r.sb, task: w.at("review"), by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "gone", now: w.now() });
	journal(w, "gone", { id: 1, ...w.at("review"), status: "pending", metadata: { cwd: w.r.sb, pool: { key: w.key, item: it.id, claim: 1 }, waitsOn: "CI" } });
	await watch.tick(w.facts, w.caps); w.step(31 * MIN); await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)?.state, "open");
	assert.deepEqual(w.told.map(t => t.to), ["next"]);
	assert.ok(!("refusal" in claimItem(w.dir, w.key, it.id, { by: "next", now: w.now() })));
});

test("F006: a revived holder's dead mark clears, so a second death gets its own 30 minutes", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h6", now: w.now() });
	updateItem(w.dir, w.key, it.id, 1, (x) => ({ ...x, claim: { ...x.claim!, imported: w.now() } }));
	journal(w, "h6", { id: 1, subject: "w", status: "pending", metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	await watch.tick(w.facts, w.caps);
	w.step(10 * MIN);
	w.main("h6", { paneStatus: "working" });
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)!.claim!.deadSince, undefined, "cleared when seen live");
	w.facts.length = 0;
	w.step(110 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)!.state, "claimed", "a new death waits its 30 minutes");
});

test("F007: a claim made for a main still opening is held until its opening deadline", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "reserved-7", now: w.now(), opening: w.now() + 15 * MIN });
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)!.state, "claimed", "the new pi has not joined yet");
	w.step(16 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, it.id)!.state, "open", "past the deadline with no main");
});

test("F015: the holder of a dropped item is told once, and the item keeps no claim after", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("h15", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h15", now: w.now() });
	updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, state: "dropped", history: [...x.history, { at: w.now(), what: "dropped", by: "boss" }] }));
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.filter((t) => t.to === "h15" && t.text.includes(it.id)).length, 1);
	assert.equal(readItem(w.dir, w.key, it.id)!.claim, undefined);
	assert.doesNotMatch(staleText(readItem(w.dir, w.key, it.id)!), /claimed by/);
});

test("R2-F004: an item stuck behind a live lock is skipped at once, and the look goes on to offer the others", async () => {
	const { startedLater, startOf } = await import("../src/startof.ts");
	await startedLater(process.pid);
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-r4");
	const stuck = postItem(w.dir, { project: w.r.sb, task: { subject: "stuck" }, by: "boss", now: w.now() - 3 * MIN });
	claimItem(w.dir, w.key, stuck.id, { by: "gone", now: w.now() });
	updateItem(w.dir, w.key, stuck.id, undefined, (x) => ({ ...x, state: "dropped" }));
	const other = postItem(w.dir, { project: w.r.sb, task: w.at("other"), by: "boss", now: w.now() });
	const lock = join(storeDirFor(w.r.sb).dir, "locks", `${stuck.id}.lock`); // the work store's record lock (docs/specs/2026-12-11-work-store.md §5)
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "busy", host: hostname(), start: { kind: "ps-lstart-utc", value: startOf(process.pid) } }));
	const t0 = Date.now();
	await watch.tick(w.facts, w.caps);
	assert.ok(Date.now() - t0 < 1000, "no spin");
	assert.ok(w.told.some((t) => t.to === "idle-r4" && t.text.includes(other.id)));
});

test("R2-F007: the start sweep posts only moves from a main (a role record or a topic), not a child's", async () => {
	const w = world(), moves = mkdtempSync(join(tmpdir(), "sb-poolwatch-moves-"));
	writeFileSync(join(moves, "kid.json"), JSON.stringify({ kind: "todo/move-v1", moveId: "kid", from: "child-1", to: "pool", tasks: [{ id: 1, subject: "child", status: "pending" }] }));
	const file = join(w.dir, "sessions", "2026-12-02T00-00-00-000Z_main-7.jsonl");
	mkdirSync(join(w.dir, "roles"), { recursive: true });
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1 }));
	writeFileSync(join(moves, "main.json"), JSON.stringify({ kind: "todo/move-v1", moveId: "main", from: "main-7", to: "pool", tasks: [{ id: 1, subject: "main's", status: "pending" }] }));
	const watch = createPoolWatch({ ...w.deps, ledgerMoves: moves });
	await watch.tick(w.facts, w.caps);
	const { readItems } = await import("../src/pool/store.ts");
	assert.deepEqual(readItems(w.dir, w.key).map((i) => i.task.subject), ["main's"]);
	assert.equal((readItems(w.dir, w.key)[0]!.task.metadata as { cwd?: string } | undefined)?.cwd, w.r.sb, "R-F001: a swept task with no target gets its main's place as its target");
});

// docs/specs/2026-12-05-load-gate.md §2.1: at an attended device's red the server offers no pool item but an urgent one; an unattended device's red offers as before (its points gate the claim).
test("at an attended device's red only an item whose urgent tier the pool verified is offered", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-1");
	w.main("idle-2");
	const red = (unattended: boolean) => ({ v: 1 as const, at: w.now(), points: 0, load1: 30, cores: 8, pressure: "red" as const, ready: 0, open: 0, unattended, mains: [] });
	const plain = postItem(w.dir, { project: w.r.sb, task: w.at("Port the parser"), by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps, red(false));
	assert.equal(w.told.length, 0, "a plain item waits while the device is red");
	const urgent = postItem(w.dir, { project: w.r.sb, task: { ...w.at("Fix the outage"), metadata: { ...w.at("").metadata, priority: "urgent" } }, by: "boss", now: w.now(), priorityProof: "boss-turn" });
	await watch.tick(w.facts, w.caps, red(false));
	assert.deepEqual(w.told.map((t) => t.text.includes(urgent.id)), [true]);
	await watch.tick(w.facts, w.caps, red(true));
	assert.ok(w.told.at(-1)!.text.includes(plain.id), "an unattended device's red offers it");
});

// Review of 69399faf, RV-F002: an item held back for an attended device's red is no item nobody takes, so no tower is asked to place it (or open a main for it).
test("at an attended device's red an item held back raises no pool_waits; an unattended device's red still does", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const red = (unattended: boolean) => ({ v: 1 as const, at: w.now(), points: 0, load1: 30, cores: 8, pressure: "red" as const, ready: 0, open: 0, unattended, mains: [] });
	postItem(w.dir, { project: w.r.sb, task: w.at("Port the parser"), by: "boss", now: w.now() });
	postItem(w.dir, { project: w.r.sb, task: { subject: "No target" }, by: "boss", now: w.now() });
	await watch.tick(w.facts, w.caps, red(false));
	w.step(20 * MIN);
	await watch.tick(w.facts, w.caps, red(false));
	assert.equal(w.towers.length, 0, "held back for red: nothing for a tower to place");
	await watch.tick(w.facts, w.caps, red(true));
	assert.equal(w.towers.filter((t) => t.text.startsWith("pool_waits:")).length, 2);
});

// The pool on the work store (docs/specs/2026-12-11-work-store.md §6, Order; B2): the look's repairs of a record and its sidecar, each under the record's lock with no wait, and a drop through ttt.
const storeOf = (w: ReturnType<typeof world>) => openStore(storeDirFor(w.r.sb).dir);
const sideOf = (w: ReturnType<typeof world>, id: string) => readSide(poolDir(w.dir, w.key), id);
const tttDrop = (w: ReturnType<typeof world>, id: string, why = "canceled in ttt") => storeOf(w).transact(id, "ttt", (r) => releaseOp(r, { now: w.now(), why, outcome: "dropped" }) as WorkRecord);

test("a session-held record whose sidecar claim is gone returns to the pool as an expired lease", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h-gone", now: w.now() });
	rmSync(sideFile(poolDir(w.dir, w.key), it.id));
	assert.deepEqual([readItem(w.dir, w.key, it.id)!.state, readItem(w.dir, w.key, it.id)!.holder?.kind], ["claimed", "session"]);
	await watch.tick(w.facts, w.caps);
	const back = readItem(w.dir, w.key, it.id)!;
	assert.deepEqual([back.state, back.holder, storeOf(w).get(it.id)!.local.holder], ["open", undefined, undefined]);
	assert.equal(back.history.at(-1)?.why, "its claim record is missing");
});

test("a sidecar claim on an open record (a crash between the two writes) is removed", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	writeSide(poolDir(w.dir, w.key), it.id, { v: 1, claim: { n: 1, by: "crashed", at: w.now() }, claims: 1 });
	assert.equal(readItem(w.dir, w.key, it.id)!.claim?.by, "crashed");
	await watch.tick(w.facts, w.caps);
	assert.equal(sideOf(w, it.id)?.claim, undefined);
	assert.equal(storeOf(w).get(it.id)!.local.state, "open");
});

test("a look run between a claim's sidecar write and its record write changes nothing: the record is busy and skipped", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	// The claim in flight: its sidecar written under the record's lock, the record not yet.
	const lock = join(storeDirFor(w.r.sb).dir, "locks", `${it.id}.lock`);
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "claim-in-flight", host: hostname() }));
	writeSide(poolDir(w.dir, w.key), it.id, { v: 1, claim: { n: 1, by: "claimer", at: w.now() }, claims: 1 });
	const before = JSON.stringify(storeOf(w).get(it.id));
	await watch.tick(w.facts, w.caps);
	assert.equal(JSON.stringify(storeOf(w).get(it.id)), before, "the record is untouched");
	assert.deepEqual(sideOf(w, it.id)?.claim, { n: 1, by: "claimer", at: w.now() }, "and so is the sidecar");
	rmSync(lock, { recursive: true });
});

test("a ttt drop of a session-held record sends pool_dropped once, before the sidecar claim is removed", async () => {
	const w = world(), watch = createPoolWatch(w.deps), seen: { text: string; claimed: boolean }[] = [];
	w.main("h-ttt", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h-ttt", now: w.now() });
	tttDrop(w, it.id, "the boss canceled it");
	w.deps.tell = async (to, text) => (to === "h-ttt" && seen.push({ text, claimed: sideOf(w, it.id)?.claim !== undefined }), true);
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.equal(seen.length, 1, "once");
	assert.ok(seen[0]!.claimed, "while the sidecar still named the claim");
	assert.match(seen[0]!.text, new RegExp(`^pool_dropped: pool item ${it.id}.*the boss canceled it`));
	assert.equal(sideOf(w, it.id)?.claim, undefined);
	assert.equal(readItem(w.dir, w.key, it.id)!.state, "dropped");
});

test("a ttt drop of a device-held record sends the device the take-back cancel and tells the poster, once", async () => {
	const w = world(), cancels: { pushId: string; item: string; device: string }[] = [];
	w.deps.cancelPush = async (a, item) => (cancels.push({ pushId: a.pushId, item, device: a.device }), true);
	const watch = createPoolWatch(w.deps);
	w.main("poster-dev", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "for the box" }, by: "session:poster-dev", now: w.now() });
	const pushed = await pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: "t1", device: "dev-box", label: "box" }, now: w.now(), send: async () => {} });
	assert.deepEqual(storeOf(w).get(it.id)!.local.holder, { kind: "device", device: "dev-box", label: "box" });
	tttDrop(w, it.id);
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(cancels, [{ pushId: pushed.away!.pushId, item: it.id, device: "dev-box" }]);
	const told = w.told.filter((t) => t.to === "poster-dev" && t.text.includes(it.id));
	assert.equal(told.length, 1);
	assert.match(told[0]!.text, /^pool_dropped: .*pushed to box, was dropped/);
	assert.equal(sideOf(w, it.id)?.away, undefined);
});

test("a record a person holds or is assigned through ttt is never offered (B1, Q4)", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-b1");
	postItem(w.dir, { project: w.r.sb, task: { subject: "the pool exists", metadata: { cwd: join(w.r.sb, "apps") } }, by: "boss", now: w.now() - 20 * MIN }).id;
	const s = storeOf(w), at = join(w.r.sb, "apps");
	const held = s.create("ttt", { local: { state: "claimed", title: "mine", cwd: at, holder: { kind: "user", user: "weihung" } } });
	const assigned = s.create("ttt", { local: { state: "open", title: "for weihung", cwd: at, for: { user: "weihung" } } });
	await watch.tick(w.facts, w.caps);
	assert.ok(!w.told.some((t) => t.text.includes(held.uid) || t.text.includes(assigned.uid)), JSON.stringify(w.told));
	assert.equal(w.told.filter((t) => t.to === "idle-b1").length, 1, "the main is offered the item sb may give");
	assert.equal(readItem(w.dir, w.key, held.uid)!.state, "claimed", "the look leaves a person's claim alone");
});

/** A record `ttt sync` made for a ticket, in a store ttt bound to Linear (docs/specs/2026-12-11-work-store.md §13.1). */
const syncTicket = (w: ReturnType<typeof world>, id: string, local: Record<string, unknown> = {}, cache: Record<string, unknown> = { type: "unstarted" }) => {
	const s = storeOf(w);
	if (!s.info()?.binding) s.setBinding({ source: "linear", targets: ["MP"] });
	return s.create("sync", { local: { state: "open", title: `ticket ${id}`, ...local } as WorkRecord["local"], remote: { source: "linear", target: "MP", id, created: "2026-12-01T00:00:00Z", cache } });
};

test("P1: a free ticket record is neither offered to an idle main nor raised to a tower (Q2); the plain item still is", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("idle-q2a"); w.main("idle-q2b");
	const plain = postItem(w.dir, { project: w.r.sb, task: w.at("plain"), by: "boss", now: w.now() });
	const targeted = syncTicket(w, "MP-1", { cwd: w.r.sb }), loose = syncTicket(w, "MP-2");
	w.step(20 * MIN);
	await watch.tick(w.facts, w.caps);
	w.step(20 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => t.text.includes(plain.id)), [true], JSON.stringify(w.told));
	assert.ok(!w.towers.some((t) => t.text.includes(targeted.uid) || t.text.includes(loose.uid)), JSON.stringify(w.towers));
});

// Ends made by the remote (docs/specs/2026-12-11-work-store.md §13.3, slice P2): a record sb held, bound to a ticket while held (a promotion), that `ttt sync` ends when the ticket closes.
const syncBind = (w: ReturnType<typeof world>, id: string, ticket = "MP-1") => {
	const s = storeOf(w);
	if (!s.info()?.binding) s.setBinding({ source: "linear", targets: ["MP"] });
	return s.transact(id, "sync", (r) => bindOp(r, { source: "linear", target: "MP", id: ticket, cache: { type: "started" } }, s.info()!, w.now()) as WorkRecord);
};
const syncEnd = (w: ReturnType<typeof world>, id: string, outcome: "done" | "dropped", why = "closed in Linear") => storeOf(w).transact(id, "sync", (r) => releaseOp(r, { now: w.now(), why, outcome }) as WorkRecord);
/** A session-held item bound to MP-1, then ended by sync. */
const heldThenEnded = (w: ReturnType<typeof world>, holder: string, outcome: "done" | "dropped" = "done") => {
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "promoted" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: holder, now: w.now() });
	syncBind(w, it.id);
	w.step(MIN);
	syncEnd(w, it.id, outcome);
	return it;
};

test("P2: a session-held record ended done by sync tells its holder pool_closed once, before its sidecar claim goes; a second look sends nothing", async () => {
	const w = world(), watch = createPoolWatch(w.deps), seen: { text: string; claimed: boolean }[] = [];
	w.main("h-closed", { paneStatus: "working" });
	const it = heldThenEnded(w, "h-closed");
	w.deps.tell = async (to, text) => (to === "h-closed" && seen.push({ text, claimed: sideOf(w, it.id)?.claim !== undefined }), true);
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.equal(seen.length, 1, "once");
	assert.ok(seen[0]!.claimed, "while the sidecar still named the claim");
	assert.match(seen[0]!.text, new RegExp(`^pool_closed: pool item ${it.id} .*closed at its source \\(ticket MP-1\\); your claim on it is released`));
	assert.equal(sideOf(w, it.id)?.claim, undefined);
	assert.equal(storeOf(w).get(it.id)!.local.state, "done");
});

test("P2: a holder whose latest copy is completed is not told, and its claim is still removed", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("h-finished", { paneStatus: "working" });
	const it = heldThenEnded(w, "h-finished");
	journal(w, "h-finished", { id: 1, subject: "promoted", status: "completed", metadata: { pool: { key: w.key, item: it.id, claim: 1 } } });
	await watch.tick(w.facts, w.caps);
	assert.ok(!w.told.some((t) => t.text.includes(it.id)), JSON.stringify(w.told));
	assert.equal(sideOf(w, it.id)?.claim, undefined);
});

test("P2: a record busy at the look stays as it is until the next look", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("h-busy", { paneStatus: "working" });
	const it = heldThenEnded(w, "h-busy"), lock = join(storeDirFor(w.r.sb).dir, "locks", `${it.id}.lock`);
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "busy", host: hostname() }));
	await watch.tick(w.facts, w.caps);
	assert.ok(!w.told.some((t) => t.text.includes(it.id)));
	assert.equal(sideOf(w, it.id)?.claim?.by, "h-busy");
	rmSync(lock, { recursive: true });
	await watch.tick(w.facts, w.caps);
	assert.equal(w.told.filter((t) => t.to === "h-busy" && t.text.startsWith("pool_closed:")).length, 1);
	assert.equal(sideOf(w, it.id)?.claim, undefined);
});

test("P2: a sync drop of a session-held record still sends pool_dropped", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	w.main("h-sync-drop", { paneStatus: "working" });
	const it = heldThenEnded(w, "h-sync-drop", "dropped");
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	const told = w.told.filter((t) => t.to === "h-sync-drop" && t.text.includes(it.id));
	assert.equal(told.length, 1);
	assert.match(told[0]!.text, /^pool_dropped: /);
	assert.equal(sideOf(w, it.id)?.claim, undefined);
});

test("P2: a device-held record ended done by sync is not taken back: the push stays as awayEnded and the poster is told once (Q3)", async () => {
	const w = world(), cancels: string[] = [];
	w.deps.cancelPush = async (_a, item) => (cancels.push(item), true);
	const watch = createPoolWatch(w.deps);
	w.main("poster-q3", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "for the box" }, by: "session:poster-q3", now: w.now() });
	const pushed = await pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: "t1", device: "dev-box", label: "box" }, now: w.now(), send: async () => {} });
	syncBind(w, it.id);
	w.step(MIN);
	syncEnd(w, it.id, "done");
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(cancels, [], "no cancel to the device");
	const told = w.told.filter((t) => t.to === "poster-q3" && t.text.includes(it.id));
	assert.equal(told.length, 1);
	assert.match(told[0]!.text, /^pool_closed: .*pushed to box.*MP-1/);
	assert.equal(sideOf(w, it.id)?.away, undefined);
	assert.equal(sideOf(w, it.id)?.awayEnded?.pushId, pushed.away!.pushId);
});

test("P2: a pushed item its device reported done is no end made elsewhere: nobody is told twice and the push stays", async () => {
	const w = world(), cancels: string[] = [];
	w.deps.cancelPush = async (_a, item) => (cancels.push(item), true);
	const watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "done there" }, by: "session:poster-dt", now: w.now() });
	const pushed = await pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: "t1", device: "dev-box", label: "box" }, now: w.now(), send: async () => {} });
	updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, state: "done", runs: 1, last: { at: w.now(), outcome: "done", by: "box" }, history: [...x.history, { at: w.now(), what: "done", by: "box" }] }));
	await watch.tick(w.facts, w.caps);
	assert.deepEqual([cancels, w.told], [[], []]);
	assert.equal(sideOf(w, it.id)?.away?.pushId, pushed.away!.pushId);
});

// Review round 1 of the pool on the store (RV-F001, RV-F005, RV-F008).
const WAYDOSOFT = { team: "91347f343c0c58fcc29b39a5eb91cc9b", device: "n2knna6dkfud5sura2vst4gsee", label: "waydosoft", pushId: "d82c9fbe651b0c7302ab6a9774628891" };
test("RV-F001: an item dropped while pushed, moved from an old pool, sends no cancel and no notice at the first look", async () => {
	const w = world(), cancels: string[] = [];
	w.deps.cancelPush = async (_a, item) => (cancels.push(item), true);
	const watch = createPoolWatch(w.deps), dir = poolDir(w.dir, w.key), id = "p_7bnewhyw7i", project = poolKey(w.r.sb).project;
	w.main("poster-old", { paneStatus: "working" });
	mkdirSync(join(dir, "items"), { recursive: true });
	writeFileSync(join(dir, "project.json"), JSON.stringify({ project, key: w.key }));
	writeFileSync(join(dir, "items", `${id}.json`), JSON.stringify({ v: 1, id, project, kind: "once", task: { uid: "t_6htdqlt6qx", subject: "Review rest-api-v3", metadata: { ticket: "MP-6550" } }, posted: { by: "session:poster-old", at: w.now() - 60 * MIN }, device: { to: "waydosoft" }, state: "dropped", runs: 0,
		history: [{ at: w.now() - 59 * MIN, what: "sent", by: "waydosoft" }, { at: w.now() - 5 * MIN, what: "dropped", by: "someone-else", why: "box 1 never acked overnight" }], away: { ...WAYDOSOFT, at: w.now() - 60 * MIN, acked: w.now() - 59 * MIN, remote: { state: "open", at: w.now() - 10 * MIN } } }));
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, id)?.state, "dropped", "it moved and stayed dropped");
	assert.deepEqual(cancels, [], "no cancel to the device");
	assert.ok(!w.told.some((t) => t.text.includes(id)), JSON.stringify(w.told));
});

test("RV-F001: a poster's own drop of a pushed item cancels the device and tells the poster nothing", async () => {
	const w = world(), cancels: string[] = [];
	w.deps.cancelPush = async (_a, item) => (cancels.push(item), true);
	const watch = createPoolWatch(w.deps);
	w.main("poster-self", { paneStatus: "working" });
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "for the box" }, by: "session:poster-self", now: w.now() });
	await pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: "t1", device: "dev-box", label: "box" }, now: w.now(), send: async () => {} });
	updateItem(w.dir, w.key, it.id, undefined, (x) => ({ ...x, state: "dropped", history: [...x.history, { at: w.now(), what: "dropped", by: "poster-self" }] }));
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(cancels, [it.id]);
	assert.ok(!w.told.some((t) => t.to === "poster-self" && t.text.includes(it.id)), JSON.stringify(w.told));
});

test("RV-F005: a record held by a session of another sb state folder is left alone, like a person's claim", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h-here", now: w.now() });
	assert.equal(storeOf(w).get(it.id)!.ext?.sb?.home, homeOf(w.dir), "sb stamps what it claims");
	storeOf(w).transact(it.id, "pool", (r) => ({ ...r, ext: { ...r.ext, sb: { ...r.ext!.sb, home: "0123456789abcdef" } } }));
	rmSync(sideFile(poolDir(w.dir, w.key), it.id));
	await watch.tick(w.facts, w.caps);
	const seen = readItem(w.dir, w.key, it.id)!;
	assert.deepEqual([seen.state, seen.claim, seen.holder?.kind], ["claimed", undefined, "session"]);
	assert.deepEqual(storeOf(w).get(it.id)!.local.holder, { kind: "session", session: "h-here" });
});

test("RV2-F005: a claim of another sb state folder is never returned by the lease, even with its sidecar claim here and its holder dead past 30 minutes", async () => {
	const w = world(), watch = createPoolWatch(w.deps);
	const it = postItem(w.dir, { project: w.r.sb, task: { subject: "w" }, by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "h-elsewhere", now: w.now() });
	storeOf(w).transact(it.id, "pool", (r) => ({ ...r, ext: { ...r.ext, sb: { ...r.ext!.sb, home: "0123456789abcdef" } } }));
	for (let i = 0; i < 4; i++) { await watch.tick(w.facts, w.caps); w.step(31 * MIN); }
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(storeOf(w).get(it.id)!.local.holder, { kind: "session", session: "h-elsewhere" });
	assert.equal(storeOf(w).get(it.id)!.local.state, "claimed");
	assert.equal(sideOf(w, it.id)?.claim?.by, "h-elsewhere", "its sidecar claim is not repaired away either");
	assert.ok(readItem(w.dir, w.key, it.id)!.foreign);
});

test("RV-F008: a pool whose migration is busy is logged once, not every minute", async () => {
	const w = world(), logs: string[] = [];
	w.deps.log = (event) => void logs.push(event);
	const watch = createPoolWatch(w.deps), dir = poolDir(w.dir, w.key), project = poolKey(w.r.sb).project;
	mkdirSync(join(dir, "items"), { recursive: true });
	writeFileSync(join(dir, "project.json"), JSON.stringify({ project, key: w.key }));
	const lock = join(storeDirFor(w.r.sb).dir, "locks", "_store.lock");
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "busy", host: hostname() }));
	await watch.tick(w.facts, w.caps);
	await watch.tick(w.facts, w.caps);
	assert.equal(logs.filter((e) => e === "pool-migrate-busy").length, 1, logs.join(","));
	rmSync(lock, { recursive: true });
});

test("a rule of the boss against starting work holds the pool's offers until its end", async () => {
	const w = world(); w.main("idle");
	postItem(w.dir, { project: w.r.sb, task: w.at("Review"), by: "session:old", now: w.now() });
	changeRules(w.dir, (f) => void f.rules.push({ id: "R1", rev: 1, kind: "rule", effect: "stop", quote: "先不派工", means: "先不派工", acts: ["work.start"], scope: {}, since: 1, end: {}, said: { via: "typed", at: 1, session: "s" }, by: { session: "s", name: "s" } }));
	const tick = () => createPoolWatch(w.deps).tick(w.facts, w.caps);
	await tick();
	assert.equal(w.told.length, 0);
	changeRules(w.dir, (f) => void (f.rules[0]!.ended = { at: 2, why: "lifted" }));
	await tick();
	assert.deepEqual(w.told.map((t) => t.to), ["idle"]);
});

test('only released or uncounted claims leave an item offerable while the car book is unread', async () => {
	const w = world(), blocked: string[] = [];
	w.deps.unread = () => true;
	const post = (subject: string) => postItem(w.dir, { project: w.r.sb, task: w.at(subject), by: 'boss', now: w.now() });
	const retry = post('open failed'), worked = post('work returned'), released = post('no room');
	const back = (id: string, n: number, flags: { release?: true; uncounted?: true }) => {
		const got = claimItem(w.dir, w.key, id, { by: 'alpha', now: w.now() });
		assert.ok('n' in got && got.n === n);
		assert.ok(returnItem(w.dir, w.key, id, { n, now: w.now(), why: 'try again', ...flags }));
	};
	back(retry.id, 1, { uncounted: true }); back(retry.id, 2, { release: true });
	back(released.id, 1, { release: true });
	back(worked.id, 1, {}); back(worked.id, 2, { uncounted: true });
	w.deps.auto = async (_, held) => {
		for (const it of [retry, worked, released]) if (held(readItem(w.dir, w.key, it.id)!)) blocked.push(it.id);
		return 0;
	};
	await createPoolWatch(w.deps).tick(w.facts, w.caps);
	assert.deepEqual(blocked, [worked.id]);
});

test("R3-F001: while the car book cannot be read, an unclaimed item is still offered and a claimed one keeps its lease; no item claimed before is offered or asked to be placed, and all of it goes on once the book reads", async () => {
	const w = world();
	let unread = true;
	const asked: string[] = [];
	w.deps.unread = () => unread;
	w.deps.auto = async (_round, held) => { asked.push(...[fresh, before, claimed].filter((it) => held(readItem(w.dir, w.key, it.id)!)).map((it) => it.id)); return 0; };
	const post = (subject: string) => postItem(w.dir, { project: w.r.sb, task: w.at(subject), by: "boss", now: w.now() });
	const before = post("Claimed before"), claimed = post("Its holder closed");
	const n = claimItem(w.dir, w.key, before.id, { by: "gone-0", now: w.now() });
	assert.ok("n" in n);
	returnItem(w.dir, w.key, before.id, { n: n.n, now: w.now(), why: "not now" });
	claimItem(w.dir, w.key, claimed.id, { by: "gone-1", now: w.now() });
	const fresh = post("Never claimed"), watch = createPoolWatch(w.deps);
	w.main("idle-1");
	w.main("idle-2");
	await watch.tick(w.facts, w.caps);
	assert.deepEqual(w.told.map((t) => [fresh, before, claimed].findIndex((it) => t.text.includes(it.id))), [0]);
	w.step(3 * 60 * MIN);
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, claimed.id)!.state, "claimed");
	assert.ok(![...w.told, ...w.towers].some((t) => t.text.includes(before.id)), "nobody is asked to take or place it");
	assert.deepEqual(asked, [before.id, before.id], "nor does a teammate's box get it");
	unread = false;
	await watch.tick(w.facts, w.caps);
	assert.equal(readItem(w.dir, w.key, claimed.id)!.state, "open", "its lease ends now");
	assert.ok([...w.told, ...w.towers].some((t) => t.text.includes(before.id)));
	assert.equal(asked.length, 2);
});

test("R3-F001: the server's minute look reaches the pool while the car book cannot be read, and ends no lease then", async () => {
	const w = world(), it = postItem(w.dir, { project: w.r.sb, task: w.at("Its holder closed"), by: "boss", now: w.now() });
	claimItem(w.dir, w.key, it.id, { by: "gone-1", now: w.now() });
	let looks = 0;
	const book: { unread?: string; onState(): () => void } = { unread: "book.json cannot be read (EACCES)", onState: () => () => {} };
	const stop = startCap({
		stateDir: w.dir, now: w.now, log: () => {}, run: async () => '{"result":{"panes":[]}}', sessions: async () => [], towers: () => undefined, unattended: () => false, monitorPanes: () => new Set(), watches: () => [], allies: () => [],
		tellSession: async () => false, over: {}, every: 20, cars: { book } as never, box: { tick: async () => void looks++ },
	});
	try {
		await until(() => looks >= 2, "the pool's look, box work included");
		assert.equal(readItem(w.dir, w.key, it.id)!.state, "claimed");
		book.unread = undefined;
		await until(() => readItem(w.dir, w.key, it.id)!.state === "open", "the lease to end once the book reads");
	} finally { stop?.(); }
});

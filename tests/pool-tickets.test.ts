import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { claimOp, releaseOp } from "@weihung1017/work-store/rules";
import { clearHeir, writeHeir } from "../src/carry.ts";
import type { MainCap, MainFacts } from "../src/capacity.ts";
import type { OwnerAnswer } from "../src/owner.ts";
import { handOnClaims } from "../src/pool/lineage.ts";
import { DEAD_HOLD_MS } from "../src/pool/rule.ts";
import { poolDir, poolKey, readPools } from "../src/pool/store.ts";
import { type CarFile, emptyCar } from "../src/train/cars.ts";
import { recordPath, rolesDir } from "../src/roles.ts";
import { ownerReply } from "../src/server/ownerops.ts";
import { createPoolWatch, type PoolWatchDeps } from "../src/server/poolwatch.ts";
import { slipsOf, slipsOfFiles } from "../src/server/carplace.ts";
import { fakeClock } from "./fake-clock.ts";
import { type Agent, World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";

const MIN = 60_000;
function rig(t: TestContext) {
	const world = new World(), stateDir = world.stateDir, r = repos(), clock = fakeClock();
	t.after(async () => { await world.stopAll(); rmSync(r.root, { recursive: true, force: true }); });
	const key = poolKey(r.sb).key, folder = join(poolDir(stateDir, key), "tickets"), file = join(folder, "mp-1.json");
	const agent = (id: string) => world.agent({ id, tab: `w${id}:t1`, pane: `w${id}:p1`, deps: { now: clock.now } });
	const first = agent("first"), second = agent("second"), live = new Set([first.id, second.id]);
	function start(a: Agent, ticket = "MP-1", cwd = r.sb) {
		const out: { refuse?: string } = {};
		a.emit("teamwork:claiming", { v: 1, sessionId: a.id, cwd, ticket, out });
		return out.refuse; // pi-team-work 0.7 reads this before yielding to any promise
	}
	const store = openStore(storeDirFor(r.sb).dir);
	store.init({ root: r.sb }); store.setBinding({ source: "linear", targets: ["MP"] });
	const record = (id = "MP-1") => store.create("sync", { local: { title: "Issue", state: "open" }, remote: { id, target: "MP", source: "linear", cache: { type: "unstarted" } } }).uid;
	const claim = (uid: string) => store.transactSteps(uid, "ttt", [x => claimOp(x, { kind: "user", user: "me" }, { now: clock.now(), who: { user: "me" }, link: () => undefined })]);
	const release = (uid: string, outcome: "returned" | "done" | "dropped") => store.transactSteps(uid, outcome === "returned" ? "ttt" : "sync", [x => releaseOp(x, { outcome, now: clock.now(), why: "handoff or sync" })]);
	const told: { to: string; text: string }[] = [], towers: { workspace?: string; text: string; key: string }[] = [];
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const deps: PoolWatchDeps = { stateDir, now: clock.now, log: () => {}, live: () => live, cwdOf: () => r.sb, tell, tellHead: async () => false,
		tellTower: async (workspace, text, key) => (towers.push({ workspace, text, key }), true), waitDelivery: async () => ({ live, tell, tower: async () => false }) };
	const near: MainFacts = { session: second.id, name: second.id, role: "main", workspace: "near", state: "idle", workers: [], paneStatus: "idle" };
	const tick = (caps: MainCap[] = []) => createPoolWatch(deps).tick([near], caps); // restart each minute: no process-local marks
	const owners = async (ticket: string) => ((await ownerReply({ stateDir, now: clock.now }, { cmd: "owner", ticket })) as unknown as OwnerAnswer).owners;
	return { stateDir, r, key, folder, file, clock, first, second, start, store, record, claim, release, told, towers, tick, live, owners, deps };
}

test("T2 reserves a ticket even in a project with no pool yet; the owner op and the next start follow the handover", async t => {
	const w = rig(t), { first, second, start, clock, stateDir, file } = w;
	assert.equal(start(first), undefined);
	assert.match(start(second, "mp-1", join(w.r.wt, "src")) ?? "", /first/);
	assert.deepEqual(readPools(stateDir), [{ key: w.key, project: w.r.sb }]);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { v: 1, ticket: "MP-1", session: first.id, at: clock.now() });
	assert.equal(start(first), undefined);
	writeHeir(stateDir, first.id, second.id, clock.now());
	assert.equal(start(second), undefined);
	assert.match(start(first) ?? "", /second/);
	const owner = (await w.owners("mP-1")).find(o => o.session === second.id);
	assert.equal(owner?.match, "ticket");
	handOnClaims(stateDir, first.id, second.id, clock.now()); clearHeir(stateDir, first.id);
	assert.match(start(first) ?? "", /second/, "the old main's role can go");
	assert.equal(start(first, "mp-1", w.r.ttt), undefined, "different projects can repeat an id");
});

test("folded ticket names keep separators inside one filename without conflating distinct ids", t => {
	const { first, second, start, folder } = rig(t);
	const ids = ["acme/api#9", "acme-api#9", "acme_api#9", "../api#9", "#9", "acme#9", "con", "a.b", "a/b", "a#b"];
	for (const id of ids) {
		assert.equal(start(first, id), undefined);
		assert.match(start(second, id.toUpperCase()) ?? "", /first/);
	}
	assert.deepEqual(readdirSync(folder).map(n => JSON.parse(readFileSync(join(folder, n), "utf8")).ticket).sort(), ids.sort());
});

test("a failed local write refuses synchronously; no bad or partial reservation is treated as a free ticket", t => {
	const { start, first, file, folder } = rig(t);
	mkdirSync(join(folder, ".."), { recursive: true }); writeFileSync(folder, "not a directory");
	assert.ok(start(first));
	rmSync(folder); mkdirSync(folder); writeFileSync(file, "{");
	assert.ok(start(first));
	assert.equal(readFileSync(file, "utf8"), "{");
	rmSync(file); assert.equal(start(first), undefined);
	assert.ok(existsSync(file));
});

test("F003: a damaged ticket claim stays exclusive and names its path on refusal and once in the watch log", async t => {
	const w = rig(t), errors: string[] = [];
	w.start(w.first); writeFileSync(w.file, "{");
	w.deps.log = (event, facts) => { if (event === "pool-error") errors.push(String(facts.text)); };
	const look = createPoolWatch(w.deps);
	await look.tick([], []); await look.tick([], []);
	assert.ok(w.start(w.second)?.includes(w.file));
	assert.equal(errors.filter(e => e.includes(w.file)).length, 1);
	assert.equal(readFileSync(w.file, "utf8"), "{");
});

test("the responder leaves an earlier refusal, other protocol versions and a disabled pool alone", t => {
	const { stateDir, first, folder, start, r } = rig(t);
	for (const [v, out] of [[2, {}], [1, { refuse: "already refused" }]] as const) {
		first.emit("teamwork:claiming", { v, out, ticket: "MP-1", sessionId: first.id, cwd: r.sb });
		assert.deepEqual(out, v === 2 ? {} : { refuse: "already refused" });
	}
	writeFileSync(join(stateDir, "config.json"), JSON.stringify({ pool: { enabled: false } }));
	assert.equal(start(first), undefined); assert.equal(existsSync(folder), false);
});

test("ttt holds the record as a user; sync ends the local claim and wakes the ticket waiter once with no follow-up event", async t => {
	const w = rig(t), uid = w.record();
	assert.equal(w.start(w.first), undefined); w.claim(uid);
	const held = w.store.get(uid);
	const waiter: MainCap = { session: w.second.id, v: 1, open: 1, ready: [], doing: [], updated: w.clock.now(), waits: [{ id: 9, links: ["ticket:MP-1"] }] };
	w.clock.advance(11 * MIN); await w.tick([waiter]);
	assert.ok(existsSync(w.file)); assert.deepEqual(w.store.get(uid), held);
	assert.deepEqual([w.told, w.towers], [[], []]);
	assert.ok((await w.owners("MP-1")).some(o => o.session === w.first.id));
	w.release(uid, "done"); await w.tick([waiter]); await w.tick([waiter]);
	assert.equal(existsSync(w.file), false);
	assert.deepEqual(w.told.map(x => x.to).sort(), ["first", "second"]);
	assert.match(w.told.find(x => x.to === "second")!.text, /ticket:MP-1.*clear waitsOn/);
	assert.match(w.told.find(x => x.to === "first")!.text, /pool_closed.*MP-1/);
	assert.ok(!(await w.owners("MP-1")).some(o => o.session === w.first.id));
});

for (const outcome of ["done", "dropped"] as const) for (const completed of [true, false]) {
	test(`a ${outcome} before the first look tells the successor once unless its indexed todo is completed (${completed})`, async t => {
		const w = rig(t), uid = w.record(); w.start(w.first); w.claim(uid);
		writeHeir(w.stateDir, w.first.id, w.second.id, w.clock.now());
		const dir = join(w.stateDir, "capacity"); mkdirSync(dir, { recursive: true });
		const row = (todo: number, status: string) => ({ todo, id: "mp-1", status, since: w.clock.now() });
		writeFileSync(join(dir, "second.json"), JSON.stringify({ session: "second", tickets: [...(completed ? [] : [row(2, "in_progress")]), row(1, "completed")] }));
		w.release(uid, outcome); assert.ok(existsSync(w.file));
		await Promise.all([w.tick(), w.tick()]); await w.tick();
		assert.equal(existsSync(w.file), false); assert.deepEqual(w.told.map(x => x.to), completed ? [] : ["second"]);
		if (!completed) assert.match(w.told[0]!.text, outcome === "done" ? /pool_closed.*MP-1/ : /pool_dropped.*MP-1/);
	});
}

test("a pool refusal frees its own reservation but cannot free a newer start", async t => {
	const w = rig(t), { reserveTicket, ticketTaken } = await import("../src/pool/tickets.ts");
	const options = { session: w.first.id, cwd: w.r.sb, ticket: "MP-1", now: w.clock.now() };
	const held = reserveTicket(w.stateDir, options);
	assert.ok("release" in held);
	assert.ok(ticketTaken(w.stateDir, w.key, "mp-1"));
	assert.ok("refusal" in reserveTicket(w.stateDir, options));
	w.clock.advance(1);
	assert.equal(w.start(w.first), undefined, "T2 may re-enter, unlike another pool claim");
	assert.equal(held.release(), true, "the pool can still roll back after T2 renews the start");
	assert.equal(w.start(w.second), undefined);
	assert.equal(held.release(), false);
	assert.match(w.start(w.first) ?? "", /second/);
});

test("an explicit return is immediate, even between looks; an older return does not cancel a later attempt", async t => {
	const w = rig(t), uid = w.record(); w.start(w.first); w.claim(uid);
	w.clock.advance(MIN); w.release(uid, "returned"); await w.tick(); w.clock.advance(1);
	assert.equal(w.start(w.second), undefined); assert.ok(existsSync(w.file));
	w.clock.advance(MIN); await w.tick(); assert.ok(existsSync(w.file));
	w.claim(uid); await w.tick(); w.release(uid, "returned"); await w.tick();
	assert.equal(existsSync(w.file), false); assert.deepEqual([w.told, w.towers], [[], []]);
});

test("unconfirmed starts (missing or open record) last ten minutes, never offered or raised", async t => {
	const w = rig(t); w.record(); w.start(w.first); w.start(w.first, "MP-2");
	w.clock.advance(10 * MIN - 1); await w.tick();
	assert.match(w.start(w.second) ?? "", /first/); assert.match(w.start(w.second, "MP-2") ?? "", /first/);
	w.clock.advance(1); await w.tick();
	assert.deepEqual(readdirSync(w.folder), []); assert.deepEqual([w.told, w.towers], [[], []]);
});

test("F001: a bad record elsewhere in the project cannot pin an unconfirmed ticket", async t => {
	const w = rig(t); w.start(w.first);
	writeFileSync(join(storeDirFor(w.r.sb).dir, "records", "p_bbbbbbbbbb.json"), '{"v":2}');
	assert.equal(w.store.list().bad.length, 1);
	w.clock.advance(10 * MIN); await w.tick();
	assert.equal(w.start(w.second), undefined);
});

for (const missing of [true, false]) test(`F002: a retry gets its own ten minutes (missing record: ${missing})`, async t => {
	const w = rig(t), uid = missing ? undefined : w.record();
	assert.equal(w.start(w.first), undefined);
	w.clock.advance(10 * MIN - 10_000);
	assert.equal(w.start(w.first), undefined);
	w.clock.advance(10_000); await w.tick();
	assert.match(w.start(w.second) ?? "", /first/);
	w.claim(uid ?? w.record()); w.clock.advance(MIN); await w.tick();
	assert.match(w.start(w.second) ?? "", /first/);
});

test("F002: a late pool refusal cannot release a later retry by its own session", async t => {
	const w = rig(t), { reserveTicket } = await import("../src/pool/tickets.ts");
	const held = reserveTicket(w.stateDir, { session: w.first.id, cwd: w.r.sb, ticket: "MP-1", now: w.clock.now() });
	assert.ok("release" in held);
	w.clock.advance(1); assert.equal(w.start(w.first), undefined); // pool's own T2
	w.clock.advance(1); assert.equal(w.start(w.first), undefined); // explicit retry
	assert.equal(held.release(), false);
	assert.match(w.start(w.second) ?? "", /first/);
});

test("a busy record waits for another look; a stale end never frees a new claim", async t => {
	const w = rig(t), uid = w.record(); w.start(w.first); w.claim(uid); await w.tick(); w.release(uid, "done");
	const lock = join(storeDirFor(w.r.sb).dir, "locks", `${uid}.lock`);
	mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, "owner"), "busy");
	await w.tick(); assert.ok(existsSync(w.file)); assert.deepEqual(w.told, []);
	rmSync(lock, { recursive: true });
	w.deps.tell = async (to, text) => { w.told.push({ to, text }); w.clock.advance(1); assert.equal(w.start(w.second), undefined); return true; };
	await w.tick(); await w.tick();
	assert.equal(w.told.length, 1); assert.match(w.start(w.first) ?? "", /second/);
});

import {saveReportMarks} from '../src/server/boxnotice.ts';
for(const before of [5,20])test(`a drain pauses ticket expiry even if the main died ${before} minutes earlier`,async t=>{
 const w=rig(t),uid=w.record();w.start(w.first);w.claim(uid);await w.tick();w.live.delete(w.first.id);await w.tick();
 w.clock.advance(before*MIN);const at=w.clock.now();
 saveReportMarks(join(w.stateDir,'capacity'),{night:{clocks:{},sent:[],received:[],drain:{at,device:'desk',until:at+60*MIN}}});
 w.clock.advance(59*MIN);await w.tick();w.clock.advance(MIN);await w.tick();
 assert.ok(existsSync(w.file),'the main can still revive');assert.deepEqual(w.towers,[]);
 w.clock.advance(DEAD_HOLD_MS);await w.tick();assert.ok(!existsSync(w.file));assert.equal(w.towers.length,1);
});
test("only continuous absence of the lineage head counts, across restarts; the tower hears once and the source stays claimed", async t => {
	const w = rig(t), uid = w.record(); w.start(w.first); w.claim(uid); const held = w.store.get(uid);
	w.clock.advance(2 * DEAD_HOLD_MS); w.live.delete(w.first.id); await w.tick();
	w.clock.advance(DEAD_HOLD_MS - 1); await w.tick(); assert.ok(existsSync(w.file));
	w.live.add(w.first.id); await w.tick(); w.live.delete(w.first.id); await w.tick();
	w.clock.advance(2); await w.tick(); assert.equal(w.towers.length, 0);
	w.clock.advance(DEAD_HOLD_MS); await w.tick(); await w.tick();
	assert.equal(existsSync(w.file), false); assert.deepEqual(w.store.get(uid), held);
	assert.equal(w.towers.length, 1); assert.equal(w.towers[0]!.workspace, "near");
	assert.match(w.towers[0]!.text, /MP-1.*In Progress.*team_work pickup/);
});

test("a main that sb put away holds its ticket until its wait ends, also one that took over from the holder; nobody is told to close it", async t => {
	const w = rig(t), uid = w.record(), file = "/sessions/2026_second.jsonl".replace("second", w.second.id), until = w.clock.now() + 9 * DEAD_HOLD_MS;
	w.start(w.first); w.claim(uid); await w.tick();
	writeHeir(w.stateDir, w.first.id, w.second.id, w.clock.now());
	const role = (over: object) => { mkdirSync(rolesDir(w.stateDir), { recursive: true }); writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ v: 1, file, role: "main", pane: "w2:p1", tab: "w2:t1", workspace: "near", at: w.clock.now(), ...over })); };
	role({ ended: { reason: "parked", at: w.clock.now() }, park: { session: w.second.id, name: "second", why: "a review", until, links: [], tickets: [] } });
	w.live.clear(); await w.tick();
	w.clock.advance(3 * DEAD_HOLD_MS); await w.tick(); await w.tick();
	assert.ok(existsSync(w.file), "still claimed"); assert.deepEqual(w.towers, []);
	role({ ended: { reason: "gone", at: w.clock.now() } });
	await w.tick(); w.clock.advance(DEAD_HOLD_MS + 1); await w.tick();
	assert.equal(existsSync(w.file), false, "one that really is gone lets go"); assert.equal(w.towers.length, 1);
});

test("a ticket whose holder wrapped once its car rode stays claimed until the car's end; the tower is not told to pick it up meanwhile, and hears of a landing that left it open; a return frees it at once for whoever reworks the car", async t => {
	const by = { session: "train", name: "train", role: "train" as const, workspace: "ws" };
	for (const end of ["landed", "returned"] as const) {
		const w = rig(t), uid = w.record(); w.start(w.first); w.claim(uid);
		const at = () => new Date(w.clock.now()).toISOString(), cars: CarFile[] = [emptyCar({ project: "mp", app: "web", tickets: ["mp-1"], branch: "b", head: "a".repeat(40), coordinator: w.first.id })];
		cars[0]!.states.push({ state: "received", at: at(), by: { ...by, role: "main" }, train: "2026-12-24-ha" });
		w.deps.slips = () => slipsOfFiles(cars);
		w.live.delete(w.first.id);
		await w.tick(); w.clock.advance(3 * DEAD_HOLD_MS); await w.tick();
		assert.deepEqual([existsSync(w.file), w.towers], [true, []], "the work rides in the car: nobody picks it up again");
		cars[0]!.states.push({ state: end, at: at(), by, ...(end === "landed" ? { version: "1.68.0", commit: "9".repeat(40) } : { reason: "gate red" }) });
		await w.tick();
		assert.equal(existsSync(w.file), end === "landed");
		w.clock.advance(DEAD_HOLD_MS + 1); await w.tick(); await w.tick();
		assert.deepEqual([existsSync(w.file), w.towers.length], [false, end === "landed" ? 1 : 0], "the tower has the return itself");
		if (end === "landed") assert.match(w.towers[0]!.text, /MP-1 .* still In Progress .* its car landed 1\.68\.0 @ 999999999: close it at the source if nothing is left of it\.$/);
		else assert.equal(w.start(w.second), undefined);
	}
	// R4-F003: a rework sent before the first car came back holds the ticket, from its slip on and whichever is answered first.
	for (const first of ["return", "receipt"] as const) {
		const w = rig(t); w.claim((w.start(w.first), w.record()));
		const at = () => new Date(w.clock.now()).toISOString(), car = (head: string) => emptyCar({ project: "mp", app: "web", tickets: ["MP-1"], branch: "b", head: head.repeat(40), coordinator: w.first.id });
		const cars = [car("a")], got = () => ({ state: "received" as const, at: at(), by, train: "2026-12-24-ha", departs: "next" });
		cars[0]!.states.push(got());
		w.clock.advance(MIN);
		const asked = { fwd: "e".repeat(16), from: w.first.id, to: ["integ"], at: w.clock.now(), slips: [{ app: "web", tickets: ["MP-1"], branch: "b", head: "b".repeat(40), coordinator: w.first.id }] };
		w.deps.slips = () => slipsOf(cars.map((file) => ({ project: "mp", key: "", file })), [asked]);
		w.live.delete(w.first.id);
		const back = () => void cars[0]!.states.push({ state: "returned", at: at(), by, reason: "superseded" }), received = () => { const b = { ...car("b"), sent: new Date(asked.at).toISOString() }; b.states.push(got()); cars.push(b); };
		for (const step of first === "return" ? [back, received] : [received, back]) {
			w.clock.advance(MIN); step(); await w.tick(); w.clock.advance(DEAD_HOLD_MS + 1); await w.tick();
			assert.deepEqual([existsSync(w.file), w.towers.length, w.start(w.second) === undefined], [true, 0, false], `${first} first`);
		}
	}
	// car-orders-F002: a slip that a start holds without its answer keeps no ticket, and no landing of another car of the ticket speaks for it.
	{
		const w = rig(t); w.claim((w.start(w.first), w.record()));
		const at = () => new Date(w.clock.now()).toISOString(), slip = (head: string) => ({ tickets: ["MP-1"], branch: head, head: head.repeat(40) }), car = emptyCar({ project: "mp", app: "web", ...slip("a"), coordinator: w.first.id });
		car.states.push({ state: "received", at: at(), by, train: "2026-12-24-ha", departs: "next" }, { state: "landed", at: at(), by, version: "1.68.0", commit: "9".repeat(40) });
		const asked = { fwd: "e".repeat(16), from: w.first.id, to: ["integ"], at: w.clock.now(), held: true as const, slips: [{ app: "web", ...slip("b") }] };
		w.deps.slips = () => slipsOf([{ project: "mp", key: "", file: car }], [asked]).map((s) => (s.held ? { ...s, unread: true as const } : s));
		w.live.delete(w.first.id); await w.tick(); w.clock.advance(DEAD_HOLD_MS + 1); await w.tick();
		assert.match(w.towers[0]!.text, /team_work pickup MP-1/);
	}
	// Somebody else's car for the same ticket is not this holder's work, and neither is a car of its own that came back before it took the ticket.
	for (const old of [false, true]) {
		const w = rig(t); w.claim((w.start(w.first), w.record()));
		const car = emptyCar({ project: "mp", app: "web", tickets: ["MP-1"], branch: "b", head: "a".repeat(40), coordinator: old ? w.first.id : w.second.id });
		if (old) car.states.push({ state: "returned", at: new Date(w.clock.now() - MIN).toISOString(), by, reason: "gate red" });
		else car.states.push({ state: "received", at: new Date(w.clock.now()).toISOString(), by, train: "2026-12-24-ha", departs: "next" });
		w.deps.slips = () => slipsOfFiles([car]);
		w.live.delete(w.first.id); await w.tick(); w.clock.advance(DEAD_HOLD_MS + 1); await w.tick();
		assert.match(w.towers[0]!.text, /team_work pickup MP-1/);
	}
});

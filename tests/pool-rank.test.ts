import { changeRules } from "../src/server/ruleops.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { claimOp, type Local, type Remote } from "@weihung1017/work-store/rules";
import { writeJson } from "../src/capacity.ts";
import { claimItem, movesDir, poolDir, poolKey, postItem, readItem, returnItem, type PostInput } from "../src/pool/store.ts";
import { reserveTicket, ticketTaken } from "../src/pool/tickets.ts";
import { admitPoints, createWorkerCap, deviceRoom } from "../src/workercap.ts";
import { type Agent, World } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

type Result = Awaited<ReturnType<Agent["call"]>>;
const text = (r: Result) => r.result.content.map(c => c.text).join("");
const details = (r: Result) => r.result.details as { item: string; ticket?: string; path: string; todo?: number };
const seed = (ticket: string) => ({ metadata: { ticket, ticketSource: "linear" }, subject: `${ticket}: fix the parser`, description: "Read the spec", anchor: "<replace: the check>", next: "Run the parser" });
const ok = (ticket: string) => ({ ok: true, seed: seed(ticket) });
const refused = { ok: false, refusal: "ttt claim APP-1 refused (exit 8)" };
const iso = (ms: number) => new Date(ms).toISOString();

async function rig(t: TestContext, unattended = false) {
	const w = new World(), dir = w.stateDir, r = repos(), clock = fakeClock(), now = clock.now();
	t.after(async () => { await w.stopAll(); rmSync(r.root, { recursive: true, force: true }); });
	const policy = { read: () => JSON.stringify({ unattended }), stat: () => ({ uid: 0, symlink: false }), writable: () => false, uid: 1000 };
	const m = w.agent({ id: "taker", pane: "wA:p1", tab: "wA:t1", deps: { now: clock.now, link: { policy } } });
	m.cwd = r.wt;
	const ledger = attachLedger(m, join(dir, "ledger moves"));
	await m.start(); await m.promote(); await m.run();
	const key = poolKey(r.sb).key, db = storeDirFor(r.sb).dir, store = openStore(db);
	store.init({ root: r.sb }); store.setBinding({ source: "linear", targets: ["APP"] });
	const post = (subject: string, at = now, o: Partial<PostInput> = {}) => postItem(dir, { by: "boss", project: r.sb, now: at, task: { subject }, ...o });
	const ticket = (id = "APP-1", priority = 2, at = now, local: Partial<Local> = {}, cache: Remote["cache"] = {}) => store.create("sync", {
		local: { title: id, state: "open", ...local }, remote: { source: "linear", target: "APP", id, created: iso(at), cache: { type: "unstarted", priority, ...cache } },
	}).uid;
	const bytes = (uid: string) => readFileSync(join(db, "records", `${uid}.json`), "utf8");
	const claim = (item?: string) => m.call("pool", { action: "claim", ...(item !== undefined && { item }) });
	const take = async (item?: string) => { const got = await claim(item); assert.equal(got.isError, false, text(got)); return details(got).item; };
	const taken = (id = "APP-1") => ticketTaken(dir, key, id);
	const events: string[] = [], asks: unknown[] = [], starts: unknown[] = [], t2: unknown[] = [];
	const point = (answer: (id: string) => Record<string, unknown>) => {
		w.ask = async (request, options) => {
			if (request.cmd !== "owner-point") return { ok: false, error: "no server" };
			const id = String(request.ticket);
			asks.push([request, options]); events.push(`point ${id} reserved=${taken(id)}`);
			return { ok: true, ...answer(id) };
		};
	};
	point(() => ({}));
	const start = (answer: (id: string) => unknown = ok) => m.on("teamwork:start", request => {
		const slot = request as { ticket: string; out?: Promise<unknown> };
		starts.push(structuredClone(request));
		slot.out = Promise.resolve().then(() => {
			events.push(`start ${slot.ticket}`);
			const out: { refuse?: string } = {};
			m.emit("teamwork:claiming", { v: 1, sessionId: m.id, cwd: m.cwd, ticket: slot.ticket, out });
			t2.push(out);
			return out.refuse ? { ok: false, refusal: out.refuse } : answer(slot.ticket);
		});
	});
	const index = (id: string, status = "pending") => writeJson(join(dir, "capacity"), "other.json", { session: "other", tickets: [{ todo: 2, id, since: now, status }] });
	return { r, dir, clock, now, m, ledger, key, store, post, ticket, bytes, claim, take, taken, events, asks, starts, t2, point, start, index };
}

test("one claim ranks High above an older item, reserves before a fresh point query, reenters T2 and imports exactly the ticket seed", async t => {
	const a = await rig(t), plain = a.post("older", a.now - 86_400_000), uid = a.ticket(), before = a.bytes(uid);
	a.start();
	a.m.on("todo:import", request => {
		const { path } = request as { path: string };
		a.events.push("import");
		Object.assign(request as object, { out: a.m.tool("todo", { action: "import", path, append: true }).then(() => ({ ok: true, ids: [a.ledger.state.tasks.at(-1)!.id] })) });
	});
	const got = await a.claim();
	assert.equal(got.isError, false, text(got));
	assert.equal(details(got).item, uid);
	assert.deepEqual(a.asks, [[{ cmd: "owner-point", ticket: "APP-1", pool: a.key }, { start: "never" }]]);
	assert.deepEqual(a.starts, [{ v: 1, sessionId: a.m.id, cwd: a.r.wt, ticket: "APP-1" }]);
	assert.deepEqual(a.events, ["point APP-1 reserved=true", "start APP-1", "import"]);
	assert.deepEqual(a.t2, [{}]);
	assert.equal(a.taken(), true); assert.equal(a.bytes(uid), before);
	assert.equal(readItem(a.dir, a.key, plain.id)?.state, "open");
	const { path } = details(got), move = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(details(got), { item: uid, ticket: "APP-1", todo: 1, path });
	assert.match(text(got), /as todo #1/);
	assert.equal(move.kind, "todo/move-v1"); assert.equal(move.to, a.m.id);
	assert.deepEqual(a.ledger.state.receivedMoves, [move.moveId]);
	assert.deepEqual(a.ledger.state.tasks[0]?.metadata, seed("APP-1").metadata);
	assert.equal(move.tasks.length, 1); assert.match(move.tasks[0].uid, /^t_[a-z2-7]{10}$/);
	assert.deepEqual(move.tasks[0], { ...seed("APP-1"), id: 1, uid: move.tasks[0].uid, status: "pending" });
});

test("a claim of a ticket says what branch the ticket's work in the pool has already: the last to come back, and only of an open item with a branch", async t => {
	const a = await rig(t), code = join(a.r.root, "code"), git = (...args: string[]) => execFileSync("git", ["-C", code, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
	mkdirSync(code); git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "x");
	for (const ref of ["feat/old", "feat/new", "feat/held"]) git("branch", ref);
	const left = (ref: string | undefined, at: number, ticket: string) => a.post(`left on ${ref}`, at, { task: { subject: "left", metadata: { ticket, ...(ref && { boundBranch: { repo: join(code, ".git"), ref } }) } } }).id;
	const back = (id: string, now: number) => { const got = claimItem(a.dir, a.key, id, { by: "gone", now: now - 1 }); assert.ok("n" in got); returnItem(a.dir, a.key, id, { n: got.n, now, why: "no sign of work" }); };
	back(left("feat/new", a.now - 9000, "app-1"), a.now - 1000); back(left("feat/old", a.now - 8000, "APP-1"), a.now - 5000);
	left("feat/held", a.now - 500, "APP-2"); left(undefined, a.now - 400, "APP-1");
	a.ticket(); a.start();
	const got = await a.claim("APP-1");
	assert.equal(got.isError, false, text(got));
	assert.deepEqual(text(got).split("\n").filter(l => l.startsWith("sb: ")).map(l => l.replace(/\(.*?\)/, "()")), ["sb: This work was begun before, on branch feat/new (). Nobody works there now. Look there first instead of starting anew."]);
});

test("tier before age, then direction: ticket 0 is normal, only proved local urgency competes with a tracker Urgent", async t => {
	const a = await rig(t), at = a.now - 10_000;
	const urgent = a.ticket("APP-1", 1, at + 1), high = a.ticket("APP-2", 2, at + 3);
	const low = a.ticket("APP-4", 4, at - 86_400_000, { priority: "urgent" });
	const none = a.ticket("APP-5", 0, at + 2), normal = a.ticket("APP-3", 3, at + 4);
	const local = (proof?: "boss-turn") => a.post("local", at, { priorityProof: proof, task: { subject: "local", metadata: { priority: "urgent" } } }).id;
	const proved = local("boss-turn"), unproved = local(), directed = a.post("for me", at + 4, { for: { session: a.m.id, until: a.now + 1000 } }).id;
	const mid = a.post("middle", at + 3).id;
	a.start();
	for (const id of [proved, urgent, high, unproved, none, mid, directed, normal, low]) assert.equal(await a.take(), id);
});

test("at equal tier a parked ticket and post join the queue at their respective deadlines", async t => {
	const a = await rig(t), hour = 3_600_000, first = a.now + hour, second = first + hour;
	const ticket = a.ticket("APP-1", 3, a.now - 10 * hour, { until: iso(second) });
	const parked = a.post("parked", a.now - hour, { until: first });
	const waiting = a.post("already waiting", a.now + 60_000), between = a.post("between", first + 60_000);
	a.start(); a.clock.advance(2 * hour);
	const listed = await a.m.call("pool", { action: "list" });
	const rows = (listed.result.details as { items: { id: string; age: string }[] }).items;
	const order = [waiting.id, parked.id, between.id, ticket];
	for (const id of order) assert.equal(await a.take(), id);
	assert.deepEqual(rows.map(r => r.id), order);
	assert.deepEqual(rows.map(r => r.age), ["119m", "60m", "59m", "0m"]);
});

test("a named ticket explains its deadline, then its remaining waits, without printing the links or making a reservation", async t => {
	const a = await rig(t), until = iso(a.now + 60_000), secret = "ticket:PRIVATE-998";
	const uid = a.ticket("APP-1", 2, a.now, { title: "private title", until, waits: [secret] });
	a.start();
	for (const id of [uid, "app-1"]) {
		const result = await a.claim(id);
		assert.ok(result.isError); assert.ok(text(result).includes(`blocked until ${until}`), text(result));
		assert.doesNotMatch(text(result), /private/i);
	}
	a.clock.advance(60_000);
	for (const id of [uid, "app-1"]) {
		const result = await a.claim(id);
		assert.ok(result.isError); assert.match(text(result), /waits.*not done/i);
		assert.doesNotMatch(text(result), /private|until/i);
	}
	assert.deepEqual(a.events, []); assert.equal(a.taken(), false);
});

test("a named ticket rechecks item waits after the point query and keeps unrelated refusals generic", async t => {
	const a = await rig(t), dep = a.post("prerequisite"), uid = a.ticket();
	const until = iso(a.now + 60_000), waits = [`item:${dep.id}`];
	for (const [n, to] of [{ user: "private" }, { session: "private", until }].entries()) {
		const other = a.ticket(`APP-${n + 2}`, 2, a.now, { until, waits, for: to });
		const result = await a.claim(other);
		assert.ok(result.isError); assert.match(text(result), /not claimable now\./); assert.doesNotMatch(text(result), /private|until|waits/i);
	}
	a.point(() => { a.store.transact(uid, "ttt", r => ({ ...r, local: { ...r.local, waits } })); return {}; });
	a.start();
	const result = await a.claim(uid);
	assert.ok(result.isError); assert.match(text(result), /waits.*not done/i); assert.ok(!text(result).includes(dep.id));
	assert.deepEqual(a.events, ["point APP-1 reserved=true"]); assert.equal(a.taken(), false);
});

test("a ttt-only store is available on the first claim; naming either uid or ticket never substitutes a higher tier", async t => {
	const a = await rig(t), top = a.ticket(), pick = a.ticket("APP-2", 4), other = a.ticket("APP-3", 3);
	a.start();
	assert.equal(await a.take(pick), pick);
	assert.equal(await a.take("app-3"), other);
	assert.equal((await a.claim("")).isError, true);
	assert.equal(await a.take(), top);
});

test("both claim forms exclude unavailable, held, indexed, blocked, out-of-topic and off-project work before the point query", async t => {
	const a = await rig(t), old = a.now - 100_000;
	const ids = [a.ticket("APP-1", 1, old, {}, { type: "started", mine: true }), a.ticket("APP-2", 1, old, {}, { assignee: "someone" }),
		a.ticket("APP-3", 1, old, { until: iso(a.now + 60_000) }), a.ticket("APP-4", 1, old, { waits: ["ticket:APP-42"] }),
		a.ticket("APP-5", 1, old, { cwd: a.r.ttt }), a.ticket("APP-6", 1, old), a.ticket("APP-7", 1, old),
		a.post("waiting for sync", old, { task: { subject: "waiting for sync", metadata: { ticket: "APP-7" } } }).id,
		a.post("other project", old, { project: a.r.ttt }).id];
	const held = reserveTicket(a.dir, { cwd: a.r.sb, session: "first", now: a.now, ticket: "app-7" });
	assert.ok(!("refusal" in held));
	a.index("app-6", "in_progress");
	const mine = a.ticket("APP-8", 2, a.now, {}, { mine: true, assignee: "me" });
	a.start();
	for (const id of ids) assert.equal((await a.claim(id)).isError, true, id);
	assert.deepEqual(a.events, []);
	assert.equal(await a.take(), mine);
	assert.deepEqual(a.events, ["point APP-8 reserved=true", "start APP-8"]);
	assert.equal(a.taken("APP-7"), true);
	a.index("APP-6", "completed");
	await a.m.tool("boss_duty", { duty: "standing", reason: "watch" });
	assert.match(text(await a.claim(ids[5])), /standing/);
	await a.m.tool("boss_duty", { duty: "coordinator", reason: "back" });
	assert.equal(await a.take(), ids[5]);
});

test("a fresh hit refuses before T4; only an unnamed claim can continue after a hit or a source refusal", async t => {
	const a = await rig(t), first = a.ticket("APP-1", 1), second = a.ticket("APP-2", 2), last = a.post("fallback");
	a.point(id => ({ peers: [{ device: "box", hit: id === "APP-1", relation: "waiting", name: "api" }] }));
	a.start(() => refused);
	assert.match(text(await a.claim(first)), /box/);
	assert.deepEqual(a.starts, []); assert.equal(a.taken(), false);
	assert.match(text(await a.claim(second)), /exit 8/);
	assert.equal(a.taken("APP-2"), false);
	assert.equal(await a.take(), last.id);
	assert.deepEqual(a.events.slice(-3), ["point APP-1 reserved=true", "point APP-2 reserved=true", "start APP-2"]);
	assert.equal(a.taken(), false); assert.equal(a.taken("APP-2"), false);
});

test("unknown is reported, not a hit or a claim that every peer answered; no ledger still gives the exact import", async t => {
	const a = await rig(t), uid = a.ticket(); a.start();
	a.point(() => ({ unknown: [{ device: "box", why: "no answer" }] }));
	const result = await a.claim(uid);
	assert.equal(result.isError, false, text(result));
	assert.match(text(result), /unknown/i); assert.match(text(result), /box/);
	assert.match(text(result), /todo \{/);
	assert.equal((await a.m.call("todo", { action: "import", path: details(result).path, append: true })).isError, false);
	assert.equal(a.ledger.state.tasks.length, 1);
});

test("PR2-F006: the tool names the return action and what list all adds", async t => {
	const a = await rig(t), description = a.m.tools.get("pool")!.description;
	assert.match(description, /return: release\/decline/); assert.match(description, /all adds (?:taken|claimed)/);
});

test("a ticket on another main's list elsewhere starts, and the claimant hears whose list it is on", async t => {
	const a = await rig(t); a.ticket(); a.start();
	a.point(() => ({ peers: [{ device: "box", hit: false, listed: "api" }, { device: "mac", hit: false }] }));
	const result = await a.claim("APP-1");
	assert.equal(result.isError, false, text(result));
	assert.match(text(result), /APP-1 is on the list of "api" on box, not claimed there\./);
	assert.doesNotMatch(text(result), /unknown/);
});

test("PR2-F005: an older server's refusal and a reply without peer reports never imply availability", async t => {
	const a = await rig(t); a.ticket(); a.ticket("APP-2"); a.start();
	a.point(() => ({ ok: false, error: "unknown cmd: owner-point" }));
	const result = await a.claim("APP-1");
	assert.equal(result.isError, false); assert.match(text(result), /unknown cmd: owner-point/);
	a.point(() => ({}));
	assert.match(text(await a.claim("APP-2")), /unknown: no peer reports/i);
});

test("PR2-F004: a claimed post with the same ticket excludes a bound record even before the holder imports", async t => {
	const a = await rig(t), uid = a.ticket(), fallback = a.post("fallback");
	const posted = a.post("linked", a.now, { task: { subject: "linked", metadata: { ticket: "app-1" } } });
	assert.ok("item" in claimItem(a.dir, a.key, posted.id, { by: "other", now: a.now }));
	a.start();
	assert.match(text(await a.claim(uid)), /APP-1.*claimed/i);
	assert.equal(await a.take(), fallback.id);
	assert.deepEqual(a.events, []); assert.equal(a.taken(), false);
});

test("PR2-F003: a missing responder costs one query per pool instance, with the right manual alternative on later calls", async t => {
	const a = await rig(t); a.ticket("APP-1", 1); a.ticket("APP-2");
	const fallback = a.post("fallback");
	assert.equal(await a.take(), fallback.id);
	assert.match(text(await a.claim("APP-2")), /team_work start APP-2/);
	const again = a.post("again");
	assert.equal(await a.take(), again.id);
	assert.deepEqual(a.events, ["point APP-1 reserved=true"]);
	assert.equal(a.taken(), false); assert.equal(a.taken("APP-2"), false);
});

for (const refusal of ["No ttt workspace at /repo: run `ttt init` there first.", "The workspace's source linear is not one ttt 4.2.0 supports (github).", "ttt 3.0.0 has no `ttt capabilities --toon`; team_work needs ttt >= 3.5.0."]) test(`PR2-F002: skip other tickets this call only: ${refusal}`, async t => {
	const a = await rig(t), first = a.ticket("APP-1", 1); a.ticket("APP-2");
	let ready = false;
	a.start(id => ready ? ok(id) : { ok: false, refusal });
	const result = await a.claim();
	assert.equal(result.isError, true); assert.ok(text(result).includes(refusal)); assert.doesNotMatch(text(result), /team_work start/);
	assert.deepEqual(a.events, ["point APP-1 reserved=true", "start APP-1"]); assert.equal(a.taken(), false);
	ready = true;
	assert.equal(await a.take(), first);
});

test("the query holds no item lock: recheck the source and pending main todos before starting; skip a local race too", async t => {
	const a = await rig(t), first = a.ticket("APP-1", 1), second = a.ticket("APP-2"), raced = a.post("raced", a.now - 2), last = a.post("last");
	a.point(id => {
		if (id === "APP-1") a.store.transact(first, "sync", r => ({ ...r, remote: { ...r.remote!, cache: { type: "started" } } }));
		else a.index(id);
		if (id === "APP-1") claimItem(a.dir, a.key, raced.id, { by: "other", now: a.now });
		return {};
	});
	a.start();
	assert.equal(await a.take(), last.id);
	assert.equal(a.asks.length, 2); assert.deepEqual(a.starts, []);
	assert.equal(a.taken(), false); assert.equal(a.taken("APP-2"), false);
	assert.equal(readItem(a.dir, a.key, second)?.state, "open");
});

test("an unattended main checks capacity before starting and a refusal frees its points for the next candidate", async t => {
	const a = await rig(t, true), big = a.ticket("APP-1", 1, a.now, { points: 2 });
	a.ticket("APP-2", 2); const last = a.post("fits");
	writeJson(a.dir, "config.json", { capacity: { budget: 1 } });
	a.start(() => refused);
	assert.match(text(await a.claim(big)), /capacity points/); assert.equal(a.taken(), false);
	assert.equal(await a.take(), last.id);
	assert.deepEqual(a.events.filter(e => e.startsWith("start")), ["start APP-2"]);
	assert.equal(a.taken("APP-2"), false);
});

for (const by of ["owner", "uid"] as const) test(`PR2-F001: a worker launched by ${by} takes over only its own ticket's reservation, only on admission`, async t => {
	const a = await rig(t, true); a.ticket("APP-1", 1, a.now, { points: 2 }); a.start();
	writeJson(a.dir, "config.json", { capacity: { budget: 3 } });
	const result = await a.claim(); assert.equal(result.isError, false, text(result));
	await a.m.tool("todo", { action: "import", path: details(result).path, append: true });
	await a.m.tool("todo", { action: "update", id: 1, owner: "fix" });
	const uid = a.ledger.state.tasks[0]!.uid!, branch = () => a.m.entries.map(e => ({ type: "custom", ...e }));
	let points = 0;
	const device = { ...deviceRoom(a.dir, () => a.m.id, () => false), room: () => ({ points, mains: [{ session: a.m.id }] }) };
	const held = () => device.store.live(-Infinity, () => false).map(r => [r.session, r.worker, r.points]);
	const claim = [[a.m.id, `pool:${uid}`, 2]];
	assert.deepEqual(held(), claim);
	assert.ok("refusal" in admitPoints(device, 3, 2, { session: "other", worker: "fix" }, undefined, uid));
	points = 2;
	const cap = createWorkerCap(device);
	assert.ok("refusal" in admitPoints(device, 3, 2, { session: a.m.id, worker: "fix" }, undefined, uid));
	assert.deepEqual(held(), claim);
	points = 0;
	const got = by === "owner" ? cap.admit("fit", { agent: "worker", name: "fix" }, branch) : admitPoints(device, 3, 2, { session: a.m.id, worker: "fix" }, undefined, uid);
	assert.ok(!got || "id" in got, JSON.stringify(got));
	assert.deepEqual(held(), [[a.m.id, "fix", 2]]);
});

test("a refused start cannot delete a later reservation, even a same-session retry", async t => {
	const a = await rig(t), uid = a.ticket();
	a.start(ticket => {
		a.m.emit("teamwork:claiming", { v: 1, sessionId: a.m.id, cwd: a.m.cwd, ticket, out: {} });
		return refused;
	});
	assert.match(text(await a.claim(uid)), /exit 8/);
	assert.equal(a.taken(), true);
});

for (const failure of ["reject", "wrong ticket", "uncertain", "write", "import"] as const) test(`a ${failure} failure after T4 keeps the reservation, never claims another item`, async t => {
	const a = await rig(t), uid = a.ticket(), last = a.post("not mine"), moves = movesDir(a.dir, a.key);
	a.start(id => {
		if (failure === "reject") throw new Error("lost reply");
		if (failure === "wrong ticket") return ok("APP-9");
		if (failure === "uncertain") return { ok: false, refusal: "ttt did not complete. Check the tracker before retrying." };
		a.store.transactSteps(uid, "ttt", [r => claimOp(r, { kind: "user", user: "me" }, { now: a.now, who: { user: "me" }, link: () => undefined })]);
		if (failure === "write") { mkdirSync(poolDir(a.dir, a.key), { recursive: true }); writeFileSync(moves, "blocked"); }
		return ok(id);
	});
	a.m.on("todo:import", data => Object.assign(data as object, { out: Promise.reject(new Error("lost receipt")) }));
	const result = await a.claim();
	assert.equal(result.isError, true, text(result)); assert.match(text(result), /do not claim again/i);
	assert.equal(readItem(a.dir, a.key, last.id)?.state, "open"); assert.equal(a.taken(), true);
	if (failure === "import") {
		const { path } = details(result);
		assert.deepEqual(readdirSync(moves).map(n => join(moves, n)), [path]);
		assert.ok(text(result).includes(JSON.stringify({ action: "import", path, append: true })));
		assert.equal((await a.claim(uid)).isError, true); assert.equal(a.starts.length, 1);
		assert.equal(a.store.get(uid)?.local.holder?.kind, "user");
	} else assert.equal(a.m.emitted.some(([name]) => name === "todo:import"), false);
	if (failure !== "write" && existsSync(moves)) assert.ok(readdirSync(moves).length <= 1);
});

test("a rule of the boss against starting work refuses the claim of a ticket record before its tracker is asked", async t => {
	const a = await rig(t), uid = a.ticket();
	a.start();
	changeRules(a.dir, f => void f.rules.push({ id: "R1", rev: 1, kind: "rule", effect: "stop", quote: "先不派工", means: "先不派工", acts: ["work.start"], scope: {}, since: 1, end: {}, said: { via: "typed", at: 1, session: "s" }, by: { session: "s", name: "s" } }));
	assert.match(text(await a.claim(uid)), /R1 「先不派工」/);
	assert.deepEqual([a.events, a.taken()], [[], false]);
});

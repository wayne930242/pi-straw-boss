import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, type Pressure, writeDevice } from "../src/capacity.ts";
import { createQueue, createQueueWatch, QUEUE, queueDir } from "../src/capqueue.ts";
import { createReservations, RES_EXPIRE_MS, type Reservations } from "../src/capres.ts";
import { type Admission, admitPoints, createWorkerCap, deviceRoom, type Room } from "../src/workercap.ts";
import { admittedExports } from "../src/host/jobenv.ts";
import { fakeClock } from "./fake-clock.ts";

// docs/specs/2026-11-24-capacity.md, The cap: sb holds back no worker by count. On an attended device (the boss's own) nothing gates a worker; on an unattended one the device's points gate it,
// against `capacity.budget` read from config.json at each admission (none set: no cap), and a launch holds its points in a reservation every main of the device sees until a device row sampled
// after its launch shows that worker under its main, its call fails, or it expires.
const REGISTRY = Symbol.for("pi-subagents/runtime");
const MIN = 60_000;
/** pi-herdr-agents' registry of this process: `n` running workers named w0, w1, ..., or the names given. */
const registry = (workers: number | string[]) => {
	const running = new Map<string, { id: string; agent: string; name: string }>();
	for (const name of typeof workers === "number" ? Array.from({ length: workers }, (_, i) => `w${i}`) : workers) running.set(name, { id: name, agent: "worker", name });
	(globalThis as Record<symbol, unknown>)[REGISTRY] = { runningSubagents: running };
};
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
/** The mains the server sampled, with the running workers it saw: `s-a` and `s-b` unless named. */
const sampled = (a: string[] = [], b: string[] = []) => [{ session: "s-a", workers: a }, { session: "s-b", workers: b }];
/** One unattended device: its capacity folder, a clock, its budget, and the device row every main reads (`row`, which the test replaces as the server would; undefined: no fresh row). */
function device(row: (Partial<Room> & { points: number }) | undefined, given: number | "none" = 2) {
	const dir = mkdtempSync(join(tmpdir(), "psb-wcap-")), clock = fakeClock(Date.parse("2026-11-24T10:00:00Z"));
	dirs.push(dir);
	const d = { dir, clock, budget: given === "none" ? undefined : given, attended: false, row: row && ({ mains: sampled(), ...row, at: row.at ?? clock.now() } as Room | undefined) };
	/** A main: its own cap and its own store over the shared folder, as a second process would have; `room` is its own read of the row (a test may lag it). */
	const main = (session = "s-a", room = () => d.row, store: Reservations = createReservations(dir, clock.now)) => createWorkerCap({ room, store, session: () => session, budget: () => d.budget, attended: () => d.attended });
	return { d, main, held: () => { try { return readdirSync(join(dir, "_reserved")).filter((n) => n.endsWith(".json")).length; } catch { return 0; } } };
}
const worker = (name?: string) => ({ agent: "worker", ...(name ? { name } : {}) });
const todos = (tasks: { id: number; owner?: string; status?: string; points?: number }[]) => () => [{ type: "custom", customType: "rpiv-todo-state", data: { nextId: 99, tasks: tasks.map((t) => ({ id: t.id, subject: `t${t.id}`, status: t.status ?? "pending", ...(t.owner ? { owner: t.owner } : {}), ...(t.points !== undefined ? { metadata: { points: t.points } } : {}) })) } }];

// Boss 2026-11-24: 「本來就不該有上限，我自己盯。只有無人塔台要有點數上限，而且不該寫死」.
test("an attended device caps no worker, with or without a budget: the budget there is for the board only", () => {
	registry(10);
	for (const budget of ["none", 2] as const) {
		const { d, main, held } = device({ points: 10 }, budget);
		d.attended = true;
		const cap = main();
		for (let i = 0; i < 8; i++) assert.equal(cap.admit(`c${i}`, worker(`x${i}`)), undefined, `worker ${i + 11} with budget ${budget}`);
		assert.equal(held(), 0, "no reservation");
	}
	assert.equal(createWorkerCap().admit("c1", worker()), undefined, "no device side: no cap");
});

test("an unattended device with no budget configured caps no worker and reserves nothing", () => {
	registry(10);
	const { main, held } = device({ points: 10 }, "none"), cap = main();
	for (let i = 0; i < 8; i++) assert.equal(cap.admit(`c${i}`, worker(`x${i}`)), undefined);
	assert.equal(held(), 0);
});

test("on an unattended device the device's points gate a worker, whatever their count, and a light worker weighs its 0.25", () => {
	registry(6);
	const { d, main } = device({ points: 6 }, 8), cap = main();
	assert.equal(cap.admit("c1", worker()), undefined, "6 + 1 fits 8, though 6 workers run");
	assert.equal(cap.admit("c2", worker()), undefined, "6 + 1 held + 1 fits 8");
	assert.match(cap.admit("c3", worker())?.reason ?? "", /^sb: the device runs 6 of its 8 capacity points, 2 more held by launches it does not count yet: this worker needs 1\. Wait for a result/);
	assert.equal(cap.admit("c-s", { agent: "scout" }), undefined, "a scout is no worker");
	cap.settle();
	d.row = { points: 8, at: d.clock.now(), mains: sampled() };
	assert.match(cap.admit("c4", worker())?.reason ?? "", /8 of its 8 capacity points/);

	registry(0);
	const light = device({ points: 0 }, 2).main(), names = Array.from({ length: 9 }, (_, i) => `api${i}`);
	const branch = todos(names.map((owner, i) => ({ id: i + 1, owner, points: 0.25 })));
	for (const name of names.slice(0, 8)) assert.equal(light.admit(name, worker(name), branch), undefined, `${name}: 0.25 each, 8 of them fit 2`);
	assert.match(light.admit("api8", worker("api8"), branch)?.reason ?? "", /runs 0 of its 2 capacity points, 2 more held by launches it does not count yet: this worker needs 0\.25\./);
});

test("the budget is read at each admission: a change in config.json applies without a restart", () => {
	registry(0);
	const dir = mkdtempSync(join(tmpdir(), "psb-wcap-cfg-"));
	dirs.push(dir);
	const config = (budget?: number) => writeFileSync(join(dir, "config.json"), JSON.stringify(budget === undefined ? {} : { capacity: { budget } }));
	writeDevice(capDir(join(dir, "board")), { v: 1, at: Date.now(), points: 1, load1: 0, cores: 8, ready: 0, open: 0, unattended: true, mains: [{ session: "s-a", name: "a", workspace: "w", points: 1, ready: 0, open: 0, workers: [] }] });
	const cap = createWorkerCap(deviceRoom(dir, () => "s-a", () => false));
	config(1);
	assert.match(cap.admit("c1", worker("x"))?.reason ?? "", /runs 1 of its 1 capacity points/);
	config(3);
	assert.equal(cap.admit("c2", worker("y")), undefined, "the raised budget applies at once");
	assert.equal(cap.admit("c3", worker("z")), undefined);
	assert.match(cap.admit("c4", worker("w"))?.reason ?? "", /runs 1 of its 3 capacity points, 2 more held/);
	config();
	assert.equal(cap.admit("c5", worker("v")), undefined, "the budget removed: no cap");
	assert.equal(createWorkerCap(deviceRoom(dir, () => "s-a", () => true)).admit("c6", worker("u")), undefined, "attended");
});

// Review prompts-review F001: one device row (sampled once a minute, usable for 5) let every launch through, turn after turn and main after main, because a launch that returned forgot its points.
test("two mains, several turns, one snapshot: the device's reservations hold the budget until a later row shows their workers, a failed call frees its points, an unlaunched one goes at the turn's end, and one expires", () => {
	registry(0);
	const { d, main, held } = device({ points: 0 }), a = main("s-a"), b = main("s-b");
	for (const id of ["a1", "a2"]) {
		assert.equal(a.admit(id, worker(id)), undefined, `${id} fits`);
		a.ran(id, false);
		a.settle();
		d.clock.advance(10_000);
	}
	assert.match(a.admit("a3", worker("a3"))?.reason ?? "", /runs 0 of its 2 capacity points, 2 more held/, "a third launch of the same main in a later turn");
	assert.match(b.admit("b1", worker("b1"))?.reason ?? "", /runs 0 of its 2 capacity points, 2 more held/, "another main sees the same reservations");
	assert.equal(held(), 2);

	d.row = { points: 2, at: d.clock.now(), mains: sampled([" A1", "a2"]) }; // the server's next row, sampled after both launches, shows both workers under main s-a
	assert.match(b.admit("b2", worker("b2"))?.reason ?? "", /runs 2 of its 2 capacity points, 0 more held/);

	d.row = { points: 1, at: d.clock.now(), mains: sampled(["a1"]) }; // a2 ended
	assert.equal(b.admit("b3", worker("b3")), undefined, "a2's reservation, shown by an earlier row, is not counted again by a newer one");
	b.ran("b3", true); // its call failed: no worker started
	assert.equal(b.admit("b4", worker("b4")), undefined, "a failed call frees its points");
	assert.match(a.admit("a4", worker("a4"))?.reason ?? "", /runs 1 of its 2 capacity points, 1 more held/, "b4 holds its point while its call runs");
	b.settle(); // b4's turn ended without its result (another extension blocked it)
	assert.equal(a.admit("a5", worker("a5")), undefined, "an unlaunched reservation goes with its turn");
	a.ran("a5", false);
	a.settle();
	d.clock.advance(MIN);
	d.row = { ...d.row, at: d.clock.now(), mains: sampled(["a1"]) }; // sampled after a5's launch, without a5 (its pane not marked yet)
	assert.match(b.admit("b5", worker("b5"))?.reason ?? "", /1 more held/, "a newer row that does not show a5 retires nothing: a timestamp alone never does");
	d.clock.advance(RES_EXPIRE_MS + 1);
	assert.equal(b.admit("b6", worker("b6")), undefined, "a reservation no row showed expires after 10 minutes");
});

// Re-review of F001, hole 1: a reader whose row lags must still count a launch a newer row showed to another reader; and the row is read after the reservation is published.
test("a lagging reader counts a launch only a newer row shows, and admission reads the row after it published its reservation", () => {
	registry(0);
	const { d, main } = device({ points: 0 }), lagging = d.row;
	const a = main("s-a", () => lagging), b = main("s-b");
	assert.equal(a.admit("a1", worker("a1")), undefined);
	a.ran("a1", false);
	a.settle();
	d.clock.advance(MIN);
	d.row = { points: 1, at: d.clock.now(), mains: sampled(["a1"]) }; // B reads the server's newer row, which counts a1
	assert.equal(b.admit("b1", worker("b1")), undefined, "1 used (a1) + b1 fits 2");
	assert.match(a.admit("a2", worker("a2"))?.reason ?? "", /runs 0 of its 2 capacity points, 2 more held/, "A's row predates a1: a1 and b1 both count");

	const { d: d2, main: main2, held } = device({ points: 0 });
	const store = createReservations(d2.dir, d2.clock.now);
	// The server writes a newer row between the first read and the reservation: the admission must decide on the row read after it published.
	const racing: Reservations = { ...store, add: (points, who) => ((d2.row = { points: 2, at: d2.clock.now(), mains: sampled() }), store.add(points, who)) };
	const c = main2("s-a", undefined, racing);
	assert.match(c.admit("c1", worker("c1"))?.reason ?? "", /runs 2 of its 2 capacity points/, "decided on the row read after publishing");
	assert.equal(held(), 0, "the refused launch leaves nothing");
});

// Re-review of F001, hole 2: only the primary server's Herdr slot is sampled. A main the row does not list (another slot, or not sampled yet), and every main while no fresh row exists, takes the
// points path all the same: it reserves device-wide, and counts its own running workers from its registry (no row counts them) in place of its own launched reservations.
test("a main the device row does not list, or no fresh row at all, takes the points path: device-wide reservations plus its own running workers", () => {
	registry(0);
	const { d, main, held } = device({ points: 1 }, 3), other = main("s-other"), a = main("s-a");
	assert.equal(other.admit("o1", worker("o1")), undefined, "1 used + o1 fits 3");
	assert.equal(held(), 1, "it reserves device-wide");
	assert.equal(a.admit("a1", worker("a1")), undefined, "1 used + o1 + a1 fits 3");
	assert.match(other.admit("o2", worker("o2"))?.reason ?? "", /^sb: the device runs 1 of its 3 capacity points, 2 more held by launches it does not count yet: this worker needs 1\./);
	other.ran("o1", false);
	other.settle();
	a.settle();
	registry(["o1"]); // s-other's registry holds o1 now; no row will ever show it
	assert.equal(other.admit("o3", worker("o3")), undefined, "o1 counts once, by the registry: 1 + 1 + o3 fits 3");
	other.settle();
	d.clock.advance(RES_EXPIRE_MS + 1);
	assert.equal(other.admit("o4", worker("o4")), undefined, "o1's reservation expired");
	assert.match(other.admit("o5", worker("o5"))?.reason ?? "", /runs 2 of its 3 capacity points, 1 more held/, "o1 still counts, from the registry");

	registry(0);
	const none = device(undefined, 1).main("s-a");
	assert.equal(none.admit("n1", worker("n1")), undefined, "no fresh row: 0 + n1 fits 1");
	assert.match(none.admit("n2", worker("n2"))?.reason ?? "", /runs 0 of its 1 capacity points, 1 more held/, "not the count: the points");
});

// Review prompts-review F002: the board's headroom weighs the ready todo's points, so admission weighs the todo the subagent's name owns, not 1 per worker.
test("admission weighs the todo whose owner is the subagent's name (case- and space-folded), else 1", () => {
	registry(0);
	const { d, main } = device({ points: 1.5 }), cap = main();
	const branch = todos([{ id: 1, owner: "Ready One", points: 0.5 }, { id: 2, owner: "big", points: 2 }, { id: 3, owner: "done one", status: "completed", points: 0.5 }]);
	assert.equal(cap.admit("c1", worker(" ready one"), branch), undefined, "1.5 used + 0.5 ready fits 2");
	assert.match(cap.admit("c1b", worker("x"), branch)?.reason ?? "", /runs 1\.5 of its 2 capacity points, 0\.5 more held by launches it does not count yet: this worker needs 1\./, "c1 holds its 0.5");
	cap.settle();
	d.row = { points: 1, at: d.clock.now(), mains: sampled() };
	assert.match(cap.admit("c2", worker("BIG"), branch)?.reason ?? "", /runs 1 of its 2 capacity points, 0 more held by launches it does not count yet: this worker needs 2\./, "a 2-point ticket at 1 point of headroom");
	assert.equal(cap.admit("c3", worker("done one"), branch), undefined, "a completed todo weighs nothing: the default 1 fits");
	assert.match(cap.admit("c4", worker(), branch)?.reason ?? "", /1 more held by launches it does not count yet: this worker needs 1\./, "no name: 1");
});

test("a worker main's self reservation counts until a row lists its session, whatever workers that row shows (docs/specs/2026-11-26-ally-workers.md)", () => {
	const { d, main } = device({ points: 0 }, 3);
	const store = createReservations(d.dir, d.clock.now);
	const got = admitPoints({ room: () => d.row, store }, 3, 2, { session: "", worker: "", self: true });
	assert.ok("id" in got);
	assert.ok(main().admit("c1", worker("u")) === undefined, "1 more fits beside the 2 held");
	assert.ok(main().admit("c2", worker("v")), "a third point does not fit");
	store.claim(got.id, "w-1");
	d.clock.advance(MIN);
	d.row = { points: 2, at: d.clock.now(), mains: [{ session: "w-1", workers: [] }] };
	assert.deepEqual(store.live(d.row.at!, (h) => h.self === true && d.row!.mains!.some((m) => m.session === h.session)).map((r) => r.session), ["s-a"], "the worker's row shows it: only s-a's launch still counts");
	assert.ok("refusal" in admitPoints({ room: () => d.row, store }, 3, 1, { session: "", worker: "", self: true }), "the row's 2 and s-a's 1 fill the budget");
});

// docs/specs/2026-12-05-load-gate.md §2: on an attended device a `worker` launch waits in the launch queue while the device row reads red, unless it is exempt (§2.2); at green and amber, and
// with no fresh row, everything passes. Running work never stops; only a new start waits.
/** An attended device at `pressure` (`none`: no fresh device row), the launch queue every main of it shares, and the lines its mains log. */
function attended(pressure: Pressure | "none" = "red") {
	const dir = mkdtempSync(join(tmpdir(), "psb-wcap-red-")), clock = fakeClock(Date.parse("2026-12-05T08:00:00Z")), logs: string[] = [];
	dirs.push(dir);
	const queue = createQueue(queueDir(dir), clock.now);
	const d = { dir, clock, logs, queue, row: (pressure === "none" ? undefined : { points: 3, at: clock.now(), unattended: false, load1: 31, cores: 14, pressure, levelSince: clock.now() - 12 * MIN, memPct: 9, swapGrowPct: 6.5, mains: sampled() }) as Room | undefined };
	const main = (session = "s-a", side: Admission = {}) => createWorkerCap({ room: () => d.row, store: createReservations(dir, clock.now), session: () => session, budget: () => undefined, attended: () => true, queue: d.queue, now: clock.now, log: (event, facts) => void logs.push(`${event} ${Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(" ")}`) }, side);
	return { d, main };
}
/** A pi-todo-ledger branch: one `todo/v1` snapshot of these todos. */
const ledger = (tasks: { id: number; owner?: string; status?: string; priority?: string; blockedBy?: number[]; points?: number; uid?: string }[]) => () => [{ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 99, tasks: tasks.map((t) => ({ id: t.id, subject: `t${t.id}`, status: t.status ?? "pending", ...(t.uid ? { uid: t.uid } : {}), ...(t.owner ? { owner: t.owner } : {}), ...(t.blockedBy ? { blockedBy: t.blockedBy } : {}), ...(t.points !== undefined ? { points: t.points } : {}), metadata: t.priority ? { priority: t.priority } : {} })) } }];

test("on an attended device at red a normal worker gets a ticket whose block reason names its place, while an urgent one, a scout, a reviewer, a resume, and a launch from a subagent session pass", () => {
	const { d, main } = attended("red"), a = main("s-a"), b = main("s-b");
	const branch = ledger([{ id: 1, owner: "web-schema" }, { id: 2, owner: "web-hotfix", priority: "urgent", blockedBy: [1] }, { id: 3, owner: "web-test" }]);
	const refused = a.admit("c1", worker("web-test"), branch);
	assert.equal(refused?.block, true);
	// What holds red comes first, with its red and clear figures, then how red clears and which memory figure is meant (boss 2026-12-09: a red held by swap read as a broken gate when the load led).
	assert.match(refused!.reason, /^sb: this computer is under full load \(red for 12 min\)\. Holding it red: swap grew 6\.5 % of RAM \(\d+(\.\d)? GB\) in 10 min \(red ≥ 5, clears < 2\.5\); memory available 9 % \(red < 10, clears ≥ 13\); load 31 on 14 cores \(2\.21 per core; red ≥ 2, clears < 1\.75\)\. Red leaves to amber once every reading stays under its clear figure for 10 min\. Memory available is Node's process\.availableMemory\(\) [^«]* reads higher\. The launch of «web-test» \(normal\) waits as 1st of 1\. Do other work; sb sends a grant when it may start, then call subagent again with the same name, or subagent_cancel with that name to withdraw it\.$/);
	assert.match(d.logs.at(-1)!, /^admit-queued id=q_[0-9a-f]{10} tier=normal points=1 session=s-a$/);
	d.clock.advance(MIN);
	assert.match(b.admit("c2", worker("api-fix"))?.reason ?? "", /The launch of «api-fix» \(normal\) waits as 2nd of 2\./, "another main's launch queues behind it");

	assert.equal(a.admit("c3", worker("web-hotfix"), branch), undefined, "an urgent todo's launch passes (its tier was checked when the todo was written)");
	assert.equal(a.admit("c4", worker("web-schema"), branch), undefined, "so does the launch of its prerequisite, which counts as urgent");
	for (const agent of ["reader", "scout", "planner", "reviewer", "media-tester", "visual-tester"]) assert.equal(a.admit(`c-${agent}`, { agent, name: agent }), undefined, `${agent} is no worker`);
	assert.equal(a.admit("c5", worker("web-test"), branch, "subagent_resume"), undefined, "a resume passes");
	assert.equal(main("s-child", { delegated: true }).admit("c6", worker("child-step")), undefined, "a subagent's own launch passes: its parent waits on it");
	assert.match(d.logs.at(-1)!, /^admit-delegated session=s-child name=child-step$/);
	assert.equal(main("s-t", { train: () => true }).admit("c7", worker("train-step")), undefined, "a train's own step passes");
	assert.deepEqual(d.queue.all().map((t) => [t.session, t.name, t.tier]).sort(), [["s-a", "web-test", "normal"], ["s-b", "api-fix", "normal"]], "only the two queued");
});

test("a writer passes CPU red but queues on the sampler's red memory signals", () => {
	const { d, main } = attended(), cap = main(), writer = { agent: "writer", name: "manual" };
	for (const [facts, waits] of [[{}, false], [{ memPct: 13, swapGrowPct: 2.49, psiFull60: 1.99 }, false], [{ memPct: 12.9 }, true], [{ memPct: 10 }, true], [{ memPct: 9.9 }, true], [{ memPct: 17, swapGrowPct: 2.5 }, true], [{ psiFull60: 2 }, true]] as const) {
		d.row = { points: 1, pressure: "red", cores: 8, load1: 24, ...facts };
		const refusal = cap.admit("write", writer);
		assert.equal(Boolean(refusal), waits, JSON.stringify(facts));
		if ("memPct" in facts && facts.memPct === 12.9) assert.match(refusal!.reason, /Holding it red: memory available 12\.9 % \(red < 10, clears ≥ 13\)/);
		if ("psiFull60" in facts && waits) assert.match(refusal!.reason, /memory PSI full avg60 2/);
		assert.equal(Boolean(d.queue.find("s-a", "manual")), waits);
		assert.equal(cap.admit("scout", { agent: "scout", name: "survey" }), undefined);
	}
	d.row = { points: 1, pressure: "red", memPct: 13, swapGrowPct: 0, load1: 24, cores: 8 };
	assert.equal(cap.admit("retry", writer), undefined, "13% free releases the writer while CPU stays red");
	cap.ran("retry");
	assert.deepEqual(d.queue.all(), [], "a CPU-only retry consumes its old memory ticket");
	assert.ok(cap.admit("code", worker("code")));
});

test("an unattended writer reserves a quarter point by default", () => {
	const cap = device({ points: 0.75 }, 1).main();
	assert.equal(cap.admit("w", { agent: "writer", name: "manual" }), undefined);
	assert.match(cap.admit("w2", { agent: "writer", name: "notes" })?.reason ?? "", /0\.25 more held.*needs 0\.25/);
});

test("at green and amber every launch passes with no ticket; a stale or missing device row, an unattended one, and a queue that cannot be written pass", () => {
	for (const level of ["green", "amber", "none"] as const) {
		const { d, main } = attended(level), cap = main();
		for (let i = 0; i < 5; i++) assert.equal(cap.admit(`c${i}`, worker(`web-${i}`)), undefined, `${level}: launch ${i}`);
		assert.deepEqual(d.queue.all(), [], `${level}: no ticket`);
	}
	const { d, main } = attended("red");
	d.row = { ...d.row!, pressure: undefined }; // the row's sample was stale: no level
	assert.equal(main().admit("c1", worker("web-a")), undefined);
	d.row = { ...d.row!, pressure: "red", unattended: true };
	assert.equal(main().admit("c2", worker("web-b")), undefined, "the row says unattended: not this gate");
	d.row = { ...d.row!, unattended: false };
	writeFileSync(join(d.dir, "blocker"), "");
	const broken = createWorkerCap({ room: () => d.row, store: createReservations(d.dir, d.clock.now), session: () => "s-a", budget: () => undefined, attended: () => true, queue: createQueue(join(d.dir, "blocker", "_queue"), d.clock.now), now: d.clock.now, log: (event) => void d.logs.push(event) });
	assert.equal(broken.admit("c3", worker("web-c")), undefined, "a ticket that cannot be written fails open");
	assert.equal(d.logs.at(-1), "admit-error");
	assert.deepEqual(d.queue.all(), []);
});

test("a grant lets the next call with that name pass: a launch that fails keeps it, one that starts takes the ticket, and an expired grant queues again", () => {
	const { d, main } = attended("red"), cap = main("s-a");
	assert.ok(cap.admit("c1", worker("web-test")));
	const queuedAt = d.queue.all()[0]!.queuedAt, watch = createQueueWatch(queueDir(d.dir));
	d.clock.advance(5 * MIN);
	watch.tick({ now: d.clock.now(), level: "amber", live: new Set(["s-a"]), caps: [], log: () => {} });
	assert.equal(cap.admit("c2", worker(" Web-Test")), undefined, "granted: it passes, though the device reads red again");
	cap.ran("c2", true);
	assert.equal(d.queue.all().length, 1, "the launch failed: its ticket and grant stay");
	assert.equal(cap.admit("c3", worker("web-test")), undefined);
	cap.ran("c3", false);
	assert.deepEqual(d.queue.all(), [], "it started: the ticket goes");
	assert.match(d.logs.at(-1)!, /^admit-started id=q_[0-9a-f]{10}$/);

	assert.ok(cap.admit("c4", worker("web-test")), "queued anew");
	watch.tick({ now: d.clock.now(), level: "green", live: new Set(["s-a"]), caps: [], log: () => {} });
	d.clock.advance(QUEUE.grantMs);
	assert.match(cap.admit("c5", worker("web-test"))?.reason ?? "", /waits as 1st of 1/, "a grant older than 10 minutes lets nothing pass");
	assert.notEqual(d.queue.all()[0]!.queuedAt, queuedAt);
	cap.settle();
});

test("a grant is checked again at each call: a todo that gained an open prerequisite, and a second call while the first launch of that name is starting, do not pass on it", () => {
	const { d, main } = attended("red"), cap = main("s-a"), watch = createQueueWatch(queueDir(d.dir));
	const free = ledger([{ id: 1, owner: "web-schema" }, { id: 2, owner: "web-test" }]), blocked = ledger([{ id: 1, owner: "web-schema" }, { id: 2, owner: "web-test", blockedBy: [1] }]);
	assert.ok(cap.admit("c1", worker("web-test"), free));
	d.clock.advance(5 * MIN);
	watch.tick({ now: d.clock.now(), level: "amber", live: new Set(["s-a"]), caps: [], log: () => {} });
	assert.ok(d.queue.all()[0]!.granted, "granted while its todo was free");
	assert.match(cap.admit("c2", worker("web-test"), blocked)?.reason ?? "", /starts only after todo #1 is done/, "a prerequisite added after the grant holds the launch");
	assert.equal(cap.admit("c3", worker("web-test"), free), undefined, "with the prerequisite gone the live grant passes");
	assert.match(cap.admit("c4", worker("web-test"), free)?.reason ?? "", /«web-test» is already starting/, "a second call of the same name before the first launch ends does not pass on the same grant");
	cap.ran("c3", false);
	assert.deepEqual(d.queue.all(), [], "the first launch started: the ticket goes");
	cap.settle();
});

test("a launch in a turn the boss started queues as high, and a second call keeps the ticket, its queue time and the todo's facts", () => {
	const { d, main } = attended("red"), cap = main("s-a", { bossTurn: () => true });
	const branch = ledger([{ id: 1, owner: "web-schema" }, { id: 4, owner: "web-fixture" }, { id: 2, owner: "web-test", blockedBy: [1], points: 2 }, { id: 3, owner: "web-page", blockedBy: [2], priority: "high" }]);
	assert.match(cap.admit("c1", worker("web-test"), branch)?.reason ?? "", /«web-test» \(high\) waits as 1st of 1/, "its own tier is normal; its dependent's high, and the boss's turn, would raise it anyway");
	const t = d.queue.all()[0]!;
	assert.deepEqual([t.todo, t.needs, t.points], [2, [1], 2], "the todo, its open prerequisites, and its points");
	d.clock.advance(MIN);
	const plain = main("s-a").admit("c2", worker("web-fixture"), branch);
	assert.match(plain?.reason ?? "", /«web-fixture» \(normal\) waits as 2nd of 2/, "outside a boss turn its own tier");
	assert.ok(main("s-a").admit("c3", worker("web-test"), branch));
	assert.deepEqual(d.queue.all().map((x) => [x.name, x.queuedAt]).sort((a, b) => Number(a[1]) - Number(b[1])), [["web-test", t.queuedAt], ["web-fixture", t.queuedAt + MIN]], "one ticket per name; the queue time stays");
});

// load-gate §4.3, §5: a worker's launch script exports the admission's effective tier and its todo (SB_TIER, SB_TODO), so its heavy commands wait in the slot line by the tier of the work.
test("each admitted worker launch notes its effective tier and todo for its launch script, attended or not, at any level", () => {
	const { main } = attended("green"), cap = main("s-a");
	const branch = ledger([{ id: 1, owner: "env-schema", uid: "t_aaaaaaaaaa" }, { id: 2, owner: "env-page", blockedBy: [1], priority: "high", uid: "t_bbbbbbbbbb" }, { id: 3, owner: "env-plain" }]);
	assert.equal(cap.admit("c1", worker("env-schema"), branch), undefined);
	assert.equal(admittedExports("cd '/w' && PI_SUBAGENT_NAME='env-schema' PI_SUBAGENT_AGENT='worker' pi"), "export SB_TIER=high\nexport SB_TODO='t_aaaaaaaaaa'", "a prerequisite of high work carries high");
	assert.equal(cap.admit("c2", worker("env-plain"), branch), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-plain' pi"), "export SB_TIER=normal", "a todo with no uid: no SB_TODO");
	assert.equal(main("s-a", { bossTurn: () => true }).admit("c3", worker("env-boss")), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-boss' pi"), "export SB_TIER=high", "a launch in a boss turn is high");
	assert.equal(main("s-child", { delegated: true, tier: "high" }).admit("c4", worker("env-child")), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-child' pi"), "export SB_TIER=high", "a subagent's own launch inherits at least its own tier");
	assert.equal(cap.admit("c5", { agent: "scout", name: "env-scout" }), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-scout' pi"), undefined, "a scout is no admitted worker");
	const red = attended("red").main("s-a");
	assert.equal(red.admit("c6", worker("env-urgent"), ledger([{ id: 5, owner: "env-urgent", priority: "urgent", uid: "t_cccccccccc" }])), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-urgent' pi"), "export SB_TIER=urgent\nexport SB_TODO='t_cccccccccc'");
	const box = device({ points: 0 }, 4).main();
	assert.equal(box.admit("c7", worker("env-box"), ledger([{ id: 6, owner: "env-box", priority: "low", uid: "t_dddddddddd" }])), undefined);
	assert.equal(admittedExports("PI_SUBAGENT_NAME='env-box' pi"), "export SB_TIER=low\nexport SB_TODO='t_dddddddddd'", "an unattended device's launch too");
	box.settle();
});

// Review of 69399faf, RV-F001: a ticket whose todo waits on an open prerequisite is never granted, so its refusal says what it waits on.
test("a launch whose todo waits on an open prerequisite says so in its refusal", () => {
	const { d, main } = attended("red"), cap = main("s-a");
	const branch = ledger([{ id: 1, owner: "web-schema", status: "in_progress" }, { id: 3, owner: "web-api" }, { id: 5, status: "completed" }, { id: 2, owner: "web-test", blockedBy: [1, 3, 5] }, { id: 4, owner: "web-page", blockedBy: [3] }, { id: 6, owner: "web-free", blockedBy: [5] }]);
	assert.match(cap.admit("c1", worker("web-test"), branch)?.reason ?? "", /waits as 1st of 1\. It starts only after todos #1 and #3 are done; finish them or removeBlockedBy, then call subagent again\. Do other work; /);
	d.clock.advance(MIN); // a later ticket: two at one instant would be ordered by their random ids
	assert.match(cap.admit("c2", worker("web-page"), branch)?.reason ?? "", /waits as 2nd of 2\. It starts only after todo #3 is done; finish it or removeBlockedBy, then call subagent again\. Do other work; /);
	assert.doesNotMatch(cap.admit("c3", worker("web-free"), branch)?.reason ?? "", /starts only after/, "a done prerequisite holds nothing");
});

// RV-F004: a launch that passes on its ticket marks it starting, so the server neither grants it again nor counts its grant unused while the launch runs.
test("a launch that passes marks its ticket starting until it ends: the server sends it no grant and counts none unused; a mark its session left behind lapses", () => {
	const { d, main } = attended("red"), cap = main("s-a"), watch = createQueueWatch(queueDir(d.dir));
	const look = (level: Pressure) => watch.tick({ now: d.clock.now(), level, live: new Set(["s-a"]), caps: [], log: () => {} }).notices.map((n) => n.text.match(/«(.+)»/)![1]);
	assert.ok(cap.admit("c1", worker("web-test")));
	assert.deepEqual(look("green"), ["web-test"]);
	d.clock.advance(QUEUE.grantMs - MIN);
	assert.equal(cap.admit("c2", worker("web-test")), undefined, "granted: it passes");
	assert.ok(d.queue.all()[0]!.starting, "marked starting");
	d.clock.advance(2 * MIN); // its grant's 10 minutes end while the launch runs
	assert.deepEqual(look("green"), [], "no second grant to a launch that is starting");
	assert.equal(d.queue.all()[0]!.unused, undefined, "and its grant is not counted unused");
	cap.ran("c2", true);
	assert.equal(d.queue.all()[0]!.starting, undefined, "the launch failed: the mark goes and the ticket waits on");

	assert.ok(cap.admit("c3", worker("web-lint")));
	d.row = { ...d.row!, pressure: "green" };
	assert.equal(cap.admit("c4", worker("web-lint")), undefined, "green: it passes on no grant");
	assert.ok(!look("green").includes("web-lint"), "and the server sends no grant for the ticket it takes");
	cap.settle(); // its turn ended without its result
	assert.equal(d.queue.find("s-a", "web-lint")!.starting, undefined);

	assert.equal(cap.admit("c5", worker("web-lint")), undefined);
	d.clock.advance(QUEUE.startMs); // its session died with the mark
	assert.ok(look("green").includes("web-lint"), "a mark older than a launch takes lapses");
});

// RV-F005: a session id no ticket file can carry, and a name longer than a ticket keeps, must not hold a launch for good.
test("a session id a ticket cannot carry fails open, and a long name finds its own ticket and grant", () => {
	const { d, main } = attended("red");
	assert.equal(main("not a safe id").admit("c1", worker("web-test")), undefined);
	assert.deepEqual(d.queue.all(), []);
	const long = `web-${"x".repeat(130)}`, cap = main("s-a");
	assert.ok(cap.admit("c2", worker(long)));
	assert.ok(cap.admit("c3", worker(long)));
	assert.equal(d.queue.all().length, 1, "one ticket for the name");
	createQueueWatch(queueDir(d.dir)).tick({ now: d.clock.now(), level: "green", live: new Set(["s-a"]), caps: [], log: () => {} });
	assert.equal(cap.admit("c4", worker(long)), undefined, "its grant passes it");
});

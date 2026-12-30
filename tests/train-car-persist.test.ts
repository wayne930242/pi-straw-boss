import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { createReturnWatch, type ReturnWait } from "../src/carwait.ts";
import { CarBook } from "../src/server/carbook.ts";
import { MAX_HELD_ROWS, MAX_RESTART_READ, savedOf } from "../src/server/carkeep.ts";
import type { Intercom } from "../src/server/carnotices.ts";
import { rehydrator } from "../src/server/carrehydrate.ts";
import { savedCarNames } from "../src/server/archivesweep.ts";
import { carBranches, savedHolders } from "../src/server/wrapprune.ts";
import { writeBoard, writeEnd } from "../src/train/board.ts";
import { startCars } from "../src/server/carops.ts";
import { bookPath, carStore, keyPath, type SavedBook, type SavedForward } from "../src/server/carstore.ts";
import { type CarView, noticeSatisfied, receivedTold } from "../src/train/cars.ts";
import { type CarCtx, type CarParams, type CarToolDeps, trainCar } from "../src/traincar.ts";
import { carWorld, type CarWorld, COORD, INTEG, repo, startOf, TRAIN } from "./train-car-rig.ts";
import { CODE, SHA_A, SHA_B, SHA_C } from "./train-fixtures.ts";
import { cleanup, forwardEntry, slipBlock } from "./train-guard-rig.ts";

// The car book's saved copy (todo #189, review round 4): a restart keeps only a private resend list, pulled, never pushed. Nothing is sent at the start. The car slips the server held before it (received and not ended, or forwarded and not set
// yet) are listed only to the session they name, in the `restart` section of `cars-read` (`train_car state=restart`): the coordinator (the forward's sender, never the slip's own field) and the integrator; any other session gets none. The
// tower's brief carries one count line and no car data. Nothing in the copy authorizes anything: a car shows its saved states as history, `unconfirmed (restart)`, its notices are pending, and no `dropped` or `landed` comes back. The
// coordinator's resend and the tower's forward set everything again. A copy that is corrupt, whose seal does not match, or that is no regular file loads as an empty book, and the copy keeps under one byte cap read and write share.

const worlds: CarWorld[] = [];
const world = () => { const w = carWorld({ store: true }); worlds.push(w); return w; };
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup()));

type Reply = { ok: boolean; error?: string; [k: string]: unknown } | undefined;
const COORD2 = "sess-coord-2", STRANGER = "sess-other-1";
const integratorDeps = (w: CarWorld): CarToolDeps => ({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root });
const integratorCtx = (...entries: unknown[]): CarCtx => ({ cwd: "/", sessionManager: { getBranch: () => entries } });
const received = (car = "T-15") => ({ car, state: "received", train: CODE, departs: "next train", project: "acme" }) satisfies CarParams;
const register = (w: CarWorld, session: string, pid: number, pane: string): Promise<Reply> => w.call({ cmd: "cars-register", session, pid, pane, started: startOf(pid) });
const set = (w: CarWorld, secret: unknown, state: string, head: string, fields: Record<string, unknown>): Promise<Reply> => w.call({ cmd: "cars-set", secret, state, car: { project: "acme", app: "web", head }, fields });
const states = (views: readonly CarView[]) => views.map((v) => `${v.file.car.tickets[0]}:${v.file.states.map((s) => s.state).join(",")}${v.unconfirmed ? ` (${v.unconfirmed})` : ""}`).sort();
const logged = (w: CarWorld, event: string) => w.logs.filter((l) => l.startsWith(`${event} `));
const B_SLIP = slipBlock({ tickets: "T-16", head: SHA_B, branch: "fix/t-16" });
const C_SLIP = slipBlock({ tickets: "T-17", head: SHA_C, branch: "fix/t-17", coordinator: COORD2 });
/** A main session of the world (a coordinator, or one that coordinates nothing), as Herdr and the broker list it, and its car client. */
function main(w: CarWorld, session: string, pid: number) {
	const pane = `wA:p${pid}`;
	w.looks.set(session, { id: session, name: session, role: "main", pane, workspace: "wA", cwd: w.work, foreground: [pid] });
	w.panes.set(pane, { role: "main" });
	return w.client(session, pid, pane);
}
const lines = (section: { entries: { app: string; tickets: string[]; head: string; coordinator: string; integrator: string; state: string }[] } | undefined) =>
	section?.entries.map((e) => `${e.tickets[0]} ${e.head.slice(0, 4)} ${e.coordinator}->${e.integrator} ${e.state}`) ?? [];

/** The sb server starts again on the same folder: a new book on the same store, Herdr and git. */
async function restart(w: CarWorld) {
	const book = new CarBook({ ...w.deps, secret: () => `secret-restart-${Math.random()}` } as never);
	w.cars.book = book;
	(w as { book: CarBook }).book = book;
	await book.restored;
	return { book };
}
/** B's slip is forwarded to the integrator first and not set; a minute later the integrator receives T-15 (head A) for train CODE; a minute after that a second coordinator's T-17 (head C) is forwarded. */
async function riding() {
	const w = world();
	const r = repo(w);
	await w.opened("develop", [SHA_A, SHA_B]);
	w.book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [INTEG], text: B_SLIP });
	w.tick(60_000);
	w.forwarded();
	await trainCar(integratorDeps(w), received(), integratorCtx(forwardEntry(COORD)));
	w.tick(60_000);
	w.book.noteForward({ fwd: "c".repeat(16), from: COORD2, to: [INTEG], text: C_SLIP });
	w.book.flush();
	return { w, ...r };
}
/** A saved copy no server wrote: a forward of B's slip to the integrator, and car A received for train CODE, then landed, its notices delivered. */
function forged(w: CarWorld): SavedBook {
	const at = new Date(w.now()).toISOString(), by = { role: "main" as const, name: "integ acme", session: INTEG };
	return {
		v: 3, savedAt: at,
		forwards: [{ fwd: "f".repeat(16), from: COORD, to: [INTEG], at: w.now(), slips: [{ app: "web", tickets: ["T-16"], head: SHA_B }] }],
		cars: [{
			project: "acme", key: `web-${SHA_A.slice(0, 12)}.json`,
			file: { v: 1, project: "acme", app: "web", car: { tickets: ["T-15"], branch: "fix/t-15", head: SHA_A }, coordinator: COORD, states: [{ state: "received", at, by, train: CODE, departs: "next" }, { state: "landed", at, by: { role: "train", name: "train", session: TRAIN }, version: "1.0.0", commit: SHA_B }] },
			notice: { v: 1, states: { received: { attempts: [{ at, outcome: "delivered", answer: "socket_delivered" }], deliveredAt: at }, landed: { attempts: [], deliveredAt: at, escalatedAt: at } } },
		}],
	};
}

test("todo #189 R4: only the session a held slip names reads it, in the restart section of cars-read, oldest first: its coordinator and its integrator; any other session gets none", async () => {
	const { w } = await riding();
	await restart(w);
	const coord = main(w, COORD, 333), coord2 = main(w, COORD2, 444), stranger = main(w, STRANGER, 555);
	const mine = await coord.restart();
	assert.deepEqual(lines(mine), [`T-16 bbbb ${COORD}->${INTEG} forwarded`, `T-15 aaaa ${COORD}->${INTEG} received`], "oldest first");
	assert.match(mine!.note, /resend list[^]*not facts/);
	assert.deepEqual(mine!.entries[1], { app: "web", tickets: ["T-15"], head: SHA_A, coordinator: COORD, integrator: INTEG, at: new Date(Date.parse("2026-11-07T08:01:00Z")).toISOString(), state: "received", project: "acme" });
	assert.deepEqual(lines(await coord2.restart()), [`T-17 cccc ${COORD2}->${INTEG} forwarded`]);
	assert.deepEqual(lines(await w.integ.restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`, `T-15 aaaa ${COORD}->${INTEG} received`, `T-17 cccc ${COORD2}->${INTEG} forwarded`]);
	assert.equal(await stranger.restart(), undefined, "a session no slip names gets no section");
	// The tool reads the same list, as a resend list; a project read carries none (the guard's reads stay as they were).
	const out = await trainCar({ role: () => "main", train: () => undefined, manifest: () => undefined, client: coord, home: w.root }, { state: "restart" }, integratorCtx());
	assert.match(out.text, /^2 car slips the sb server held before its restart name you[^]*1\. web \| tickets: T-16 \| head b{40} \| coordinator sess-coord-1 \| integrator sess-integ-1 \(forwarded [^)]+\)\n2\. web \| tickets: T-15[^]*send each slip you coordinate to the tower again/);
	assert.match((await trainCar({ role: () => "main", train: () => undefined, manifest: () => undefined, client: stranger, home: w.root }, { state: "restart" }, integratorCtx())).text, /^No car slip the sb server held before its restart names this session\./);
	assert.equal(((await w.call({ cmd: "cars-read", project: "acme", secret: await w.integ.ensure() })) as { restart?: unknown }).restart, undefined);
	// Once the coordinator sends T-15 again and the integrator receives it from the tower's new forward, it leaves the list.
	w.forwarded();
	await trainCar(integratorDeps(w), received(), integratorCtx(forwardEntry(COORD)));
	assert.deepEqual(lines(await coord.restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`]);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received"]);
});

for (const fate of ["forwarded", "received", "dropped", "returned"] as const) test(`restart: a corrected slip that was ${fate}`, async () => {
	const w = world();
	w.book.noteForward({ fwd: "b".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ head: SHA_B }) });
	w.tick(1000);
	w.forwarded();
	w.book.flush();
	const store = carStore(w.dir), saved = store.load().book as SavedBook;
	if (fate !== "forwarded") {
		const life = forged(w).cars[0]!;
		const { at, by } = life.file.states[0]!;
		life.file.states.splice(1);
		if (fate === "dropped") life.file.states.push({ state: fate, at, by, round: 1, reason: "red", evidence: "/r/log" });
		if (fate === "returned") life.file.states.push({ state: fate, at, by, reason: "rework" });
		saved.cars.push(life);
		store.save(saved);
	}
	await restart(w);
	const active = fate === "received" || fate === "forwarded";
	assert.deepEqual(lines(await w.integ.restart()), [`T-15 ${active ? "aaaa" : "bbbb"} ${COORD}->${INTEG} ${active ? fate : "forwarded"}`]);
});

for (const state of ["landed", "dropped"] as const) test(`restart never asks for a ${state} car when the byte cap keeps the forward but not its car file`, async () => {
	const w = world(), saved = forged(w), life = saved.cars[0]!, end = life.file.states[1]!;
	life.file.states[0]!.train = "2026-11-06-x";
	life.file.states[1] = { state, at: end.at, by: end.by, carrier: CODE, ...(state === "landed" ? { version: "1", commit: SHA_C } : { round: 1, reason: "red", evidence: "/log" }) };
	const forward = saved.forwards[0]!;
	forward.slips.push({ app: "web", head: SHA_A, tickets: ["T-15"] });
	const capped = savedOf(w.now(), { lives: [life], forwards: [forward], unconfirmed: [], held: [] }, 4096 + 520);
	assert.equal(capped.cars.length, 0);
	carStore(w.dir).save(capped);
	await restart(w);
	assert.deepEqual(lines(await w.integ.restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`]);
});

test("restart reads an older save with a finished slip forwarded to two integrators; neither should resend it", async () => {
	const w = world(), saved = forged(w), mixed = saved.forwards[0]!;
	mixed.to.push(STRANGER);
	mixed.slips.push({ app: "web", head: SHA_A, tickets: ["T-15"] });
	carStore(w.dir).save(saved);
	await restart(w);
	assert.deepEqual(lines(await main(w, STRANGER, 555).restart()), [`T-16 bbbb ${COORD}->${STRANGER} forwarded`]);
});

test("restart: only a strictly later forward with the same sender, recipient, app, branch and ticket set supersedes a slip", async () => {
	const w = world(), at = w.now(), store = carStore(w.dir);
	const slip = { tickets: ["X", "Y"], app: "web", head: SHA_A, branch: "fix/xy" };
	const first = { fwd: "a".repeat(16), at: at - 1, from: COORD, to: [INTEG], slips: [slip] };
	const next = { ...first, fwd: "b".repeat(16), at, slips: [{ ...slip, head: SHA_B, tickets: ["Y", "X"] }] };
	const cases: [string, SavedForward, boolean][] = [
		["reordered tickets", next, true], ["same time", { ...next, at: first.at }, false],
		["another sender", { ...next, from: COORD2 }, false], ["another integrator", { ...next, to: [STRANGER] }, false],
		...[{ app: "api" }, { branch: "fix/y" }, { branch: undefined }, { tickets: ["X"] }].map((change): [string, SavedForward, boolean] => [JSON.stringify(change), { ...next, slips: [{ ...next.slips[0]!, ...change }] }, false]),
	];
	for (const [label, forward, replaces] of cases) {
		store.save({ v: 3, savedAt: new Date(at).toISOString(), forwards: [forward, first], cars: [] });
		await restart(w);
		assert.equal((await w.integ.restart())?.entries.some((e) => e.head === SHA_A), !replaces, label);
	}
});

test("restart: slips on different branches show distinguishable heads even if their first 39 digits match", async () => {
	const w = world(), other = SHA_A.slice(0, -1) + "b";
	w.forwarded();
	w.tick(1000);
	w.book.noteForward({ fwd: "b".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ head: other, branch: "fix/another" }) });
	w.book.flush();
	await restart(w);
	const out = await trainCar(integratorDeps(w), { state: "restart" }, integratorCtx());
	assert.deepEqual([...out.text.matchAll(/\| head (\w+) \|/g)].map((m) => m[1]), [SHA_A, other]);
});

test("todo #189 R4: a forwarded slip's coordinator is the forward's sender (fwd-from), never the slip's own coordinator field", async () => {
	const w = world();
	repo(w);
	w.book.noteForward({ fwd: "a".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-18", head: SHA_C, coordinator: COORD2 }) });
	w.book.flush();
	await restart(w);
	const coord = main(w, COORD, 333), coord2 = main(w, COORD2, 444);
	assert.deepEqual(lines(await coord.restart()), [`T-18 cccc ${COORD}->${INTEG} forwarded`]);
	assert.equal(await coord2.restart(), undefined);
	// A copy that carries a coordinator field on its slip changes nothing either.
	const saved = carStore(w.dir).load().book as SavedBook;
	saved.forwards = [{ fwd: "b".repeat(16), from: COORD, to: [INTEG], at: w.now(), slips: [{ app: "web", tickets: ["T-19"], head: SHA_B, coordinator: COORD2 } as never] }];
	carStore(w.dir).save(saved);
	await restart(w);
	assert.deepEqual(lines(await coord.restart()), [`T-19 bbbb ${COORD}->${INTEG} forwarded`]);
	assert.equal(await coord2.restart(), undefined);
});

test("todo #189 R4: nothing is sent at the start: no notice, no forward; the start logs one line and the tower's brief gets one count line with no car data", async () => {
	const { w } = await riding();
	const sent: string[] = [], stops: (() => void)[] = [];
	const ic: Intercom = { listSessions: async () => [{ id: COORD }, { id: COORD2 }, { id: INTEG }] as never, send: async (to) => (sent.push(to), { id: "m", delivered: true, delivery: "socket_delivered" as const }) };
	const cars = startCars({ slot: { stateDir: w.stateDir, dir: w.dir, herdr: "/nowhere", primary: true, hash: "0".repeat(16), slot8: "0".repeat(8) }, run: async () => "{}", now: w.now, client: () => ic as never, startOf, log: (event, facts) => void w.logs.push(`${event} ${JSON.stringify(facts)}`), stops, over: { look: w.deps.look, paneOf: w.deps.paneOf, git: w.deps.git, exists: w.deps.exists } as never });
	try {
		await cars.notices.tick();
		assert.deepEqual(sent, [], "nothing goes out");
		assert.equal(cars.book.forwardOf(SHA_B, INTEG), undefined, "and nothing is forwarded");
		assert.equal(cars.book.forwardOf(SHA_A, INTEG), undefined);
		assert.equal(logged(w, "cars-store-restored").length, 1);
		assert.match(logged(w, "cars-store-restored")[0]!, /"slips":3/);
		const hint = cars.book.restartHint();
		assert.equal(hint.length, 1);
		assert.match(hint[0]!, /^3 held car slips from before the sb server's restart at \S+; their coordinators can list them with train_car state=restart/);
		assert.doesNotMatch(hint[0]!, /T-1|aaaa|bbbb|cccc|sess-/, "no car data");
	} finally { stops.forEach((stop) => stop()); }
	const { book } = await restart(w);
	const coord = main(w, COORD, 333);
	await coord.restart();
	assert.equal(book.restartHint().length, 1, "a read changes nothing");
	w.forwarded();
	await trainCar(integratorDeps(w), received(), integratorCtx(forwardEntry(COORD)));
	assert.match(book.restartHint()[0]!, /^2 held car slips/);
});

test("todo #189 R4: a forged copy can change only the text of a private list: no forward, no train, no notice, no landed, its cars unconfirmed", async () => {
	const w = world();
	carStore(w.dir).save(forged(w));
	const { book } = await restart(w);
	assert.equal(book.forwardOf(SHA_B, INTEG), undefined);
	assert.equal(book.forwardOf(SHA_A, INTEG), undefined);
	assert.equal(book.trainOf("acme", CODE), undefined, "no train's open comes from disk");
	assert.deepEqual(book.read("acme"), [], "nothing is in the book as a fact");
	assert.deepEqual(book.pending(), [], "no notice of a car state is sent from disk");
	// The landed car is not listed (it ended), the forwarded B is, to its coordinator only.
	assert.deepEqual(lines(await main(w, COORD, 333).restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`]);
	await assert.rejects(w.integ.set({ state: "returned", car: { project: "acme", app: "web", head: SHA_B }, fields: { reason: "x" } }), /no forward by a tower carries head [^]*train_car state=restart/);
	const shell = (await register(w, TRAIN, 222, "wA:p2"))?.secret;
	assert.match(String((await set(w, shell, "returned", SHA_A, { reason: "x" }))?.error), /this server did not open train/);
	const views = await w.integ.read("acme");
	assert.deepEqual(states(views), ["T-15:received (restart)"]);
	assert.equal(views[0]!.notice?.states.received?.deliveredAt, undefined, "a delivered notice on disk is pending");
	assert.equal(views[0]!.notice?.states.received?.attempts.length, 1, "its attempts stay as history");
	assert.equal(views[0]!.notice?.states.landed, undefined);
	for (const words of [noticeSatisfied(views, ["T-15"], "landed"), receivedTold(views, { app: "web", head: SHA_A, ticket: "T-15" })]) assert.match(words.join(), /car T-15 is unconfirmed \(restart\)/);
});

test("todo #189 F013: the resend list expires: a line goes when its own forward or car ages out, and a day after the start the list is unreadable, train_car state=restart says it expired, and the brief's count line goes", async () => {
	const { w } = await riding();
	const { book } = await restart(w);
	const integ = w.integ, coord = main(w, COORD, 333);
	// B was forwarded two minutes before the start: a day after that forward it is no line, while A (received) and C (forwarded a minute later) still are.
	w.tick(24 * 3600_000 - 60_000);
	assert.deepEqual(lines(await integ.restart()), [`T-15 aaaa ${COORD}->${INTEG} received`, `T-17 cccc ${COORD2}->${INTEG} forwarded`]);
	assert.match(book.restartHint()[0]!, /^2 held car slips/);
	w.tick(2 * 60_000);
	const gone = await coord.restart();
	assert.deepEqual(gone?.entries, [], "an expired list names nothing");
	assert.match(String(gone?.expired), /^2026-11-08T08:02:00\.000Z$/);
	const out = await trainCar({ role: () => "main", train: () => undefined, manifest: () => undefined, client: coord, home: w.root }, { state: "restart" }, integratorCtx());
	assert.match(out.text, /^The resend list the sb server kept at its restart at \S+ expired at 2026-11-08T08:02:00\.000Z: nothing is listed/);
	assert.doesNotMatch(out.text, /T-1[57]/);
	assert.deepEqual(book.restartHint(), []);
});

test("todo #189 F013: finished history does not come back after a second restart: a car landed or dropped before the first is shown once as history, never listed, and not saved again", async () => {
	const w = world();
	const saved = forged(w), at = new Date(w.now()).toISOString(), by = { role: "main" as const, name: "integ acme", session: INTEG };
	saved.cars.push({ project: "acme", key: `web-${SHA_C.slice(0, 12)}.json`, file: { v: 1, project: "acme", app: "web", car: { tickets: ["T-17"], branch: "fix/t-17", head: SHA_C }, coordinator: COORD, states: [{ state: "received", at, by, train: CODE, departs: "next" }, { state: "dropped", at, by, round: 1, reason: "red", evidence: "/r/log" }] } });
	carStore(w.dir).save(saved);
	await restart(w);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received (restart)", "T-17:received (restart)"], "shown once, as history");
	assert.deepEqual(lines(await main(w, COORD, 333).restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`], "and never listed");
	w.tick(60_000);
	const { book } = await restart(w);
	assert.deepEqual(states(await w.integ.read("acme")), [], "a second restart does not bring it back");
	assert.deepEqual(lines(await main(w, COORD, 333).restart()), [`T-16 bbbb ${COORD}->${INTEG} forwarded`]);
	assert.match(book.restartHint()[0]!, /^1 held car slips/);
	assert.deepEqual((carStore(w.dir).load().book as SavedBook).cars, []);
});

test("todo #189 R4: the bounds hold: the rows a copy expands to are capped and the rest counted, and a read lists at most its cap with the rest counted", async () => {
	const w = world();
	const at = w.now(), forwards = Array.from({ length: 60 }, (_, i) => ({ fwd: i.toString(16).padStart(16, "0"), from: COORD, to: Array.from({ length: 20 }, (_, k) => (k ? `sess-i-${k}` : INTEG)), at: at - 60 + i, slips: Array.from({ length: 20 }, (_, j) => ({ app: "web", tickets: [`X-${i}-${j}`], head: (i * 20 + j + 1).toString(16).padStart(40, "0") })) }));
	carStore(w.dir).save({ v: 3, savedAt: new Date(at).toISOString(), forwards, cars: [] });
	const { book } = await restart(w);
	const total = 60 * 20 * 20;
	assert.match(logged(w, "cars-store-restored")[0]!, new RegExp(`"slips":${MAX_HELD_ROWS},"omitted":${total - MAX_HELD_ROWS}`));
	const mine = await main(w, COORD, 333).restart();
	assert.equal(mine!.entries.length, MAX_RESTART_READ);
	assert.equal(mine!.omitted, MAX_HELD_ROWS - MAX_RESTART_READ);
	assert.equal(mine!.entries[0]!.tickets[0], "X-0-0", "oldest first");
	assert.match(book.restartHint()[0]!, new RegExp(`^${MAX_HELD_ROWS} held car slips`));
});

test("todo #189 R3 (F005): a FIFO at the copy's path or the key's does not hang the start: the file is opened without blocking and refused as no regular file", async () => {
	const w = world();
	const load = () => spawnSync(process.execPath, ["--input-type=module", "-e", `import { carStore } from ${JSON.stringify(new URL("../src/server/carstore.ts", import.meta.url).href)}; process.stdout.write(JSON.stringify(carStore(${JSON.stringify(w.dir)}).load()));`], { encoding: "utf8", timeout: 15_000 });
	mkdirSync(dirname(bookPath(w.dir)), { recursive: true });
	spawnSync("mkfifo", [bookPath(w.dir)]);
	let r = load();
	assert.equal(r.signal, null, "the load returned");
	assert.match(r.stdout, /not a regular file/);
	rmSync(bookPath(w.dir));
	carStore(w.dir).save(forged(w));
	rmSync(keyPath(w.dir));
	spawnSync("mkfifo", [keyPath(w.dir)]);
	r = load();
	assert.equal(r.signal, null, "the load returned");
	assert.match(r.stdout, /no seal key/);
	rmSync(keyPath(w.dir));
	rmSync(bookPath(w.dir));
	spawnSync("mkfifo", [bookPath(w.dir)]);
	const { book } = await restart(w);
	assert.deepEqual([book.read("acme"), book.restartHint()], [[], []]);
	assert.match(logged(w, "cars-store-refused").join("\n"), /not a regular file/);
});


test("todo #189 R2 (F004): the integrator's wait sees an unconfirmed car and keeps waiting for it alone; a car the book does not hold at all is still handed to the tower", async () => {
	const at = "2026-11-07T08:00:00.000Z", by = { role: "main" as const, name: "integ", session: INTEG };
	// The integrator dropped T-15 after its train was gone; the restart keeps no dropped, so the unconfirmed history shows its receipt alone.
	const file = (ticket: string, head: string) => ({ v: 1 as const, project: "acme", app: "web", car: { tickets: [ticket], branch: "b", head }, coordinator: COORD, states: [{ state: "received" as const, at, by, train: CODE, departs: "next" }] });
	const views: CarView[] = [{ file: file("T-15", SHA_A), notice: { v: 1, states: { received: { attempts: [] } } }, unconfirmed: "restart" }];
	const waits: ReturnWait[] = [], calls: string[] = [];
	const watch = createReturnWatch({ session: () => INTEG, now: () => Date.parse(at), waits, read: async () => views, callTower: async (text) => void calls.push(text) });
	for (const [ticket, head] of [["T-15", SHA_A], ["T-16", SHA_B]] as const) watch.add({ state: "dropped", project: "acme", app: "web", head, ticket, coordinator: COORD, at, line: `dropped: ${ticket}` });
	await watch.tick();
	assert.equal(calls.length, 1);
	assert.match(calls[0]!, /^car T-16 is dropped/);
	assert.equal(watch.size(), 1, "T-15 is still waited for");
	await watch.tick();
	assert.equal(calls.length, 1, "and not handed while it is unconfirmed");
});


test("todo #189 R2 (F005): one byte cap holds for the write and the read: the save keeps the newest records that fit, a copy over it is never written, and a file or key over it is refused without being read whole", async () => {
	const w = world();
	const cap = 64 * 1024, store = carStore(w.dir, cap), slips = (i: number) => [{ app: "web", tickets: Array.from({ length: 20 }, (_, k) => `T-${i}-${k}-${"x".repeat(40)}`), head: i.toString(16).padStart(2, "0").repeat(20), branch: "b" }];
	const forwards = Array.from({ length: 200 }, (_, i) => ({ fwd: i.toString(16).padStart(16, "0"), from: COORD, to: [INTEG], slips: slips(i), at: w.now() + i }));
	const saved = savedOf(w.now() + 300, { forwards, lives: [], unconfirmed: [], held: [] }, cap);
	assert.ok(Buffer.byteLength(JSON.stringify(saved)) < cap - 1024, "the copy fits under the cap with its envelope");
	assert.ok(saved.forwards.length > 0 && saved.forwards.length < 200);
	assert.equal(saved.forwards.at(-1)!.fwd, (199).toString(16).padStart(16, "0"), "the newest are kept");
	store.save(saved);
	const before = readFileSync(bookPath(w.dir), "utf8");
	assert.throws(() => store.save({ ...saved, forwards: forwards.map((f) => ({ ...f, slips: f.slips.map(({ branch: _b, ...s }) => s) })) }), /bytes, more than/);
	assert.equal(readFileSync(bookPath(w.dir), "utf8"), before, "the copy over the cap is not written");
	writeFileSync(bookPath(w.dir), `${before}${" ".repeat(cap)}`);
	assert.match(String(store.load().refused), /more than 65536/);
	writeFileSync(bookPath(w.dir), before);
	writeFileSync(keyPath(w.dir), "a".repeat(10_000));
	assert.match(String(store.load().refused), /no seal key/);
});


test("todo #189 R2 (F005): the book reclaims what aged out of its memory: an ended car three days after its end, a forward a day after it was made, a train three days after its open with no car of its own", async () => {
	const { w } = await riding();
	const shell = (await register(w, TRAIN, 222, "wA:p2"))?.secret;
	assert.equal((await set(w, shell, "returned", SHA_A, { reason: "unit red" }))?.ok, true);
	w.tick(25 * 3600_000);
	w.book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-17", head: "c".repeat(40) }) });
	w.book.flush();
	assert.equal(w.book.forwardOf(SHA_B, INTEG), undefined);
	assert.equal(w.book.read("acme").length, 1, "an ended car is kept three days");
	w.tick(3 * 24 * 3600_000);
	w.book.noteForward({ fwd: "b".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-18", head: "d".repeat(40) }) });
	w.book.flush();
	assert.deepEqual(w.book.read("acme"), []);
	assert.equal(w.book.trainOf("acme", CODE), undefined);
	const saved = carStore(w.dir).load().book as SavedBook;
	assert.deepEqual([saved.cars.length, saved.forwards.map((f) => f.fwd)], [0, ["b".repeat(16)]]);
});


test("todo #189 R2: a tampered or corrupt copy loads as an empty book with a log line and no list, and the next save writes a good one", async () => {
	const { w } = await riding();
	const file = bookPath(w.dir), text = readFileSync(file, "utf8");
	writeFileSync(file, text.replaceAll(COORD, "sess-coord-9"));
	let { book } = await restart(w);
	assert.deepEqual([book.restartHint().length, (await w.integ.read("acme")).length], [0, 0]);
	assert.match(logged(w, "cars-store-refused").join("\n"), /seal/);
	for (const junk of ["{not json", "", "null", '{"v":3,"mac":"00","book":"{"}', '{"v":1}', "\u0000\u0001"]) {
		writeFileSync(file, junk);
		({ book } = await restart(w));
		assert.deepEqual(await w.integ.read("acme"), [], JSON.stringify(junk));
	}
	assert.equal(logged(w, "cars-store-refused").length, 7);
	w.forwarded();
	book.flush();
	assert.ok(carStore(w.dir).load().book, "the next save is a good copy");
});


test("#199: a saved book cut short is kept under a name of its own, said once in the log and once to a tower, and never written over", async () => {
	const { w } = await riding();
	const file = bookPath(w.dir), cut = readFileSync(file, "utf8").slice(0, 300), kept = () => readdirSync(dirname(file)).filter((n) => n.startsWith("book.refused-"));
	writeFileSync(file, cut);
	const { book } = await restart(w);
	assert.equal(kept().length, 1);
	w.forwarded();
	book.flush();
	assert.equal(readFileSync(join(dirname(file), kept()[0]!), "utf8"), cut, "the next save leaves it alone");
	assert.ok(carStore(w.dir).load().book);
	assert.equal(logged(w, "cars-store-refused").length, 1);
	assert.ok(logged(w, "cars-store-refused")[0]!.includes(kept()[0]!));
	await restart(w);
	assert.deepEqual([kept().length, logged(w, "cars-store-refused").length], [1, 1], "a later start has a good book");
});

for (const which of ["book.json", "seal.key"] as const) test(`CR-F003: a ${which} that cannot be read is no corrupt book: nothing is moved, replaced or saved, the server starts, and the cars of both sides come back once it reads`, async (t) => {
	const { w } = await riding();
	const file = bookPath(w.dir), key = keyPath(w.dir), before = [file, key].map((f) => readFileSync(f, "utf8")), jammed = which === "book.json" ? file : key;
	const names = () => readdirSync(dirname(file)).filter((n) => /^(book|seal)/.test(n)).sort();
	chmodSync(jammed, 0);
	t.after(() => existsSync(jammed) && chmodSync(jammed, 0o600));
	const { book } = await restart(w);
	assert.deepEqual([logged(w, "cars-store-unread").length, logged(w, "cars-store-refused").length], [1, 0]);
	assert.match(book.lostCopy!, /cannot be read \(EACCES\).*reads it again/s);
	assert.match(book.lostCopy!, /no pool claim is ended, no ticket is freed, and no pool item that was claimed before is offered/);
	const look = rehydrator({ book, now: w.now, sessions: async () => [COORD, COORD2, INTEG], successor: (id) => id, integrator: async () => INTEG, checkout: async () => w.checkout, check: () => [] });
	assert.equal(await look.tick(), false, "the looks go on although no car is held yet");
	// Work goes on meanwhile, and is not saved over the file.
	w.tick(1000);
	book.noteForward({ fwd: "a".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-40", head: D, branch: "fix/t-40" }) });
	await w.integ.set({ state: "received", car: { project: "acme", app: "web", head: D }, fields: { train: "2026-11-06-z", departs: "next" } });
	book.flush();
	chmodSync(jammed, 0o600);
	assert.deepEqual([[file, key].map((f) => readFileSync(f, "utf8")), names()], [before, ["book.json", "seal.key"]]);
	w.tick(5000);
	assert.equal(await look.tick(), true);
	assert.equal(book.lostCopy, undefined);
	assert.deepEqual((await w.integ.read("acme")).map((v) => `${v.file.car.tickets[0]} ${v.file.states.at(-1)!.state} ${v.unconfirmed ?? ""}`).sort(), ["T-15 received ", "T-40 received "]);
	assert.equal((await main(w, COORD, 333).restart())?.entries.length, 1, "the slip that waited is on the resend list again");
	book.flush();
	const saved = carStore(w.dir).load().book as SavedBook;
	assert.deepEqual(saved.cars.map((c) => c.file.car.tickets[0]).sort(), ["T-15", "T-40"]);
	assert.equal(readFileSync(key, "utf8"), before[1]);
});

test("CR-F003: a car taken again while the book could not be read stays the car it is now, and a book that turns out bad is set aside then", async (t) => {
	const { w } = await riding();
	const file = bookPath(w.dir);
	chmodSync(file, 0);
	t.after(() => existsSync(file) && chmodSync(file, 0o600));
	const { book } = await restart(w);
	w.tick(1000);
	w.forwarded();
	await trainCar(integratorDeps(w), received(), integratorCtx(forwardEntry(COORD)));
	const at = book.viewOf("acme", "web", SHA_A)!.file.states[0]!.at;
	chmodSync(file, 0o600);
	assert.equal(book.reread(), true);
	assert.deepEqual([book.heldCars().length, book.viewOf("acme", "web", SHA_A)!.file.states.map((s) => s.at)], [0, [at]]);
	book.flush();
	chmodSync(file, 0);
	const next = (await restart(w)).book;
	w.forwarded();
	chmodSync(file, 0o600);
	writeFileSync(file, "{cut");
	assert.equal(next.reread(), true);
	assert.match(next.lostCopy!, /book\.refused-/);
	next.flush();
	assert.ok(carStore(w.dir).load().book);
	assert.deepEqual(readdirSync(dirname(file)).filter((n) => n.startsWith("book.refused-")).map((n) => readFileSync(join(dirname(file), n), "utf8")), ["{cut"]);
});

/** The start could not read the saved book, and work went on: `meanwhile` runs before it can be read again. */
async function lateRead(t: { after(fn: () => void): void }, meanwhile: (w: CarWorld, book: CarBook) => unknown) {
	const { w, pushed } = await riding(), file = bookPath(w.dir);
	chmodSync(file, 0);
	t.after(() => existsSync(file) && chmodSync(file, 0o600));
	const { book } = await restart(w);
	w.tick(1000);
	await meanwhile(w, book);
	book.flush();
	chmodSync(file, 0o600);
	w.tick(5000);
	const look = rehydrator({ book, now: w.now, sessions: async () => [COORD, COORD2, INTEG], successor: (id) => id, integrator: async () => INTEG, checkout: async () => w.checkout, check: () => [] });
	return { w, book, look, pushed, file };
}
const D = "d".repeat(40);
const receiveD = async (w: CarWorld, book: CarBook, tickets = "T-40", branch = "fix/t-40") => {
	book.noteForward({ fwd: "a".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets, head: D, branch }) });
	await w.integ.set({ state: "received", car: { project: "acme", app: "web", head: D }, fields: { train: "2026-11-06-z", departs: "next" } });
};
const landedBoard = (w: CarWorld) => ((at) => writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [{ head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" }], steps: [{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: "passed" }] } as never))(new Date(w.now()).toISOString());

test("R2-F002: after a late read a head received meanwhile counts as another live head", async (t) => {
	const { book, look } = await lateRead(t, (w, b) => receiveD(w, b, "T-15", "fix/t-15"));
	assert.equal(await look.tick(), false);
	assert.deepEqual([book.viewOf("acme", "web", SHA_A), book.heldCars().map((u) => u.file.car.head)], [undefined, [SHA_A]]);
});

test("R2-F002: a train that landed before the late read sets landed when this server knows its open; else the car stays on the list", async (t) => {
	const open = await lateRead(t, async (w) => { await w.opened("develop", [SHA_A]); landedBoard(w); });
	assert.equal(await open.look.tick(), true);
	open.w.merged(open.pushed);
	await open.w.train.set({ state: "landed", car: { head: SHA_A }, fields: { version: "1", commit: open.pushed } });
	assert.equal(open.book.viewOf("acme", "web", SHA_A)!.file.states.at(-1)!.state, "landed");
	const unknown = await lateRead(t, (w) => landedBoard(w));
	await unknown.look.tick();
	assert.match(String((await unknown.w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), /landed with this head while/);
});

for (const found of ["bad", "gone"] as const) test(`R2-F003: a book that is ${found} at the late read leaves the cars received meanwhile saved at once`, async (t) => {
	const { w, book, file } = await lateRead(t, (x, b) => receiveD(x, b));
	if (found === "bad") writeFileSync(file, "{cut"); else rmSync(file);
	assert.equal(book.reread(), true);
	book.flush();
	assert.deepEqual((carStore(w.dir).load().book as SavedBook | undefined)?.cars.map((c) => c.file.car.head), [D]);
});

test("R2-F004: a book that cannot be read is no empty one for who removes what it names, and no train leaves for the archive meanwhile", async (t) => {
	const { w } = await riding(), file = bookPath(w.dir), at = new Date(w.now()).toISOString();
	mkdirSync(dirname(bookPath(w.stateDir)), { recursive: true });
	writeFileSync(bookPath(w.stateDir), "{}");
	for (const path of [file, bookPath(w.stateDir)]) { chmodSync(path, 0); t.after(() => existsSync(path) && chmodSync(path, 0o600)); }
	const reads: [string, () => unknown][] = [["savedHolders", () => savedHolders(w.dir, w.now())], ["carBranches", () => carBranches(w.dir, w.now())], ["savedCarNames", () => savedCarNames(w.stateDir)]];
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: "gone", pid: 99999999, started: at }, updated: at, round: 1, cars: [], steps: [] });
	writeEnd(w.stateDir, "acme", CODE, { v: 1, outcome: "none", reason: "stopped", evidence: "/r/end.log", by: INTEG, at });
	w.tick(24 * 3600_000);
	const stops: (() => void)[] = [];
	const cars = startCars({ slot: { stateDir: w.stateDir, dir: w.dir, herdr: "/nowhere", primary: true, hash: "0".repeat(16), slot8: "0".repeat(8) }, run: async () => "{}", now: w.now, client: () => undefined, startOf, log: (event: string, facts: unknown) => void w.logs.push(`${event} ${JSON.stringify(facts)}`), stops, over: { look: w.deps.look } } as never);
	try {
		const empty = [...reads, ["carHolders", () => cars.book.carHolders()] as const, ["carNames", () => cars.book.carNames()] as const].flatMap(([name, read]) => { try { read(); return [name]; } catch (error) { assert.match((error as Error).message, /cannot be read/); return []; } });
		if (await cars.archiver!.look()) empty.push("archiver");
		assert.deepEqual(empty, []);
		chmodSync(file, 0o600);
		assert.equal(cars.book.reread(), true);
		assert.ok(cars.book.carHolders().has(INTEG));
		assert.ok(cars.book.carNames().length);
		assert.equal(await cars.archiver!.look(), 1, w.logs.filter((l) => l.includes("archive")).join());
	} finally { stops.forEach((stop) => stop()); }
});

test("CR-F003: a seal key that cannot be read stops a save in the middle of a run too, and is never replaced", async (t) => {
	const { w } = await riding();
	const key = keyPath(w.dir), before = readFileSync(key, "utf8"), store = carStore(w.dir), book = store.load().book as SavedBook;
	chmodSync(key, 0);
	t.after(() => existsSync(key) && chmodSync(key, 0o600));
	assert.throws(() => store.save(book));
	chmodSync(key, 0o600);
	assert.equal(readFileSync(key, "utf8"), before);
});

test("#199: a refused book that cannot be moved stops every save until it can be", async () => {
	const { w } = await riding();
	const file = bookPath(w.dir), store = carStore(w.dir), book = store.load().book as SavedBook;
	writeFileSync(file, "{cut");
	assert.match(String(store.load().refused), /not JSON/);
	chmodSync(dirname(file), 0o500);
	try {
		assert.throws(() => store.setAside());
		assert.throws(() => store.save(book));
	} finally { chmodSync(dirname(file), 0o700); }
	assert.equal(readFileSync(file, "utf8"), "{cut");
	store.save(book);
	assert.deepEqual(readdirSync(dirname(file)).filter((n) => n.startsWith("book.refused-")).map((n) => readFileSync(join(dirname(file), n), "utf8")), ["{cut"]);
	assert.ok(store.load().book);
});

test("#199: a tower that is not there yet is asked again, and one that took the word is not told twice", async (t) => {
	const { w } = await riding();
	writeFileSync(bookPath(w.dir), "");
	t.mock.timers.enable({ apis: ["setInterval"] });
	const told: string[] = [], stops: (() => void)[] = [];
	let there = false;
	startCars({ slot: { stateDir: w.stateDir, dir: w.dir, herdr: "/nowhere", primary: true, hash: "0".repeat(16), slot8: "0".repeat(8) }, run: async () => "{}", now: w.now, client: () => undefined, startOf, log: () => {}, stops, tellTower: (text) => there && told.push(text) > 0, over: { look: w.deps.look, paneOf: w.deps.paneOf, git: w.deps.git, exists: w.deps.exists } as never });
	try {
		t.mock.timers.tick(5000);
		there = true;
		for (let i = 0; i < 3; i++) t.mock.timers.tick(5000);
		assert.equal(told.length, 1);
		assert.match(told[0]!, /saved car book could not be read.*book\.refused-/);
	} finally { stops.forEach((stop) => stop()); }
});

test("todo #189 R2: the copy is private and whole (folder 700, file 600, no temp file), a missing one is no refusal, and the journal under the trainboard is never read back", async () => {
	const { w } = await riding();
	const file = bookPath(w.dir);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(statSync(keyPath(w.dir)).mode & 0o777, 0o600);
	assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
	assert.deepEqual(readdirSync(dirname(file)).filter((n) => n.endsWith(".tmp")), []);
	const cars = join(w.stateDir, "trainboard", "acme", "cars"), name = `web-${SHA_A.slice(0, 12)}.json`;
	const car = JSON.parse(readFileSync(join(cars, name), "utf8"));
	writeFileSync(join(cars, `web-${SHA_B.slice(0, 12)}.json`), `${JSON.stringify({ ...car, car: { ...car.car, head: SHA_B, tickets: ["T-16"] } })}\n`);
	await restart(w);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received (restart)"]);
	const fresh = world();
	assert.equal(existsSync(bookPath(fresh.dir)), false);
	mkdirSync(dirname(bookPath(fresh.dir)), { recursive: true });
	await restart(fresh);
	assert.deepEqual(logged(fresh, "cars-store-refused"), []);
});

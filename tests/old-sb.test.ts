import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { registerCarRows } from "../src/carrows.ts";
import { slipsOf } from "../src/sliptodo.ts";
import { CarBook } from "../src/server/carbook.ts";
import { type Cars, carsReply } from "../src/server/carops.ts";
import { rehydrator } from "../src/server/carrehydrate.ts";
import { CarTodos } from "../src/server/cartodos.ts";
import { deliverSlip } from "../src/server/towerdirect.ts";
import { noOldSb, OLD, oldSb } from "./old-sb.ts";
import { carWorld, COORD, INTEG, repo, startOf } from "./train-car-rig.ts";
import { CODE, SHA_A, slip } from "./train-fixtures.ts";

// docs/specs/2026-12-23-car-settle.md, "Beside an older sb": a car goes through while the other side still runs 0.186.0, and a rollback to it loses no car.

const skip = noOldSb(), T1 = "t_k7wrx2jzfq", STEPS = ["check that ws01 runs it | log in", "close T-15"];
const NEW_SLIP = `${slip({ accept: "none" })}\n${STEPS.map((s) => `then: ${s}`).join("\n")}`;
const doing = [{ id: 3, uid: T1, subject: "T-15 fix", status: "in_progress" as const }];

/** The slip as a session sends it while `answer` is the sb server's handler. */
async function sent(file: string, answer: (request: never) => Promise<unknown> | undefined) {
	const rows = registerCarRows({ pi: { on() {}, events: { on() {}, emit() {} }, sendMessage() {} } as never, me: () => COORD, enabled: () => true, call: (async (r: never) => await answer(r)) as never, branch: () => [], lang: () => "en", now: () => 0, every: 0, held: new Map() });
	return slipsOf({ rides: rows.rides, todos: () => doing, me: () => COORD })(NEW_SLIP.replace('\nthen:', `\nhandoff: ${file}\nthen:`));
}

test('F012: a 0.194 server still receives each then line and the selected todo, not the handoff path', async () => {
	const old = await sent('/unused/handoff.md', async () => ({ ok: true, cars: [], takes: ['then', 'todo'] }));
	assert.equal(old.message, `${NEW_SLIP}\ntodo: ${T1}`);
	assert.match(old.note!, /steps stay yours/);
});

test(`F002 a slip of this sb passes the door of an sb ${OLD} server, and its sender is told what stays its own`, { skip }, async () => {
	type Ops = typeof import("../src/server/carops.ts"); type Accept = typeof import("../src/train/accept.ts"); type Check = typeof import("../src/train/slipcheck.ts");
	const [ops, accept, check] = [await oldSb<Ops>("src/server/carops.ts"), await oldSb<Accept>("src/train/accept.ts"), await oldSb<Check>("src/train/slipcheck.ts")];
	const w = carWorld();
	repo(w);
	const door = (text: string) => [...accept.missingReceiptFields(text), ...(check.slipRefusals(text, COORD, w.checkout) as string[])];
	const file = join(w.root, 'handoff.md');
	writeFileSync(file, 'Visit the test page; expect the saved row.');
	const now = await sent(file, (r) => carsReply({ book: w.book } as Cars, r));
	assert.match(now.message, new RegExp(`then: ${STEPS[1]}\ntodo: ${T1}`));
	assert.match(door(now.message).join("\n"), /not a slip field/, "the control: the old door refuses these lines");
	for (const answer of [(r: never) => ops.carsReply({ book: w.book } as never, r), async () => undefined]) {
		const old = await sent(file, answer);
		assert.deepEqual(door(old.message), []);
		assert.equal(old.message, slip({ accept: "none" }), "and nothing else of the slip changed");
		assert.match(old.note!, /keep the todo open, and do those steps yourself/);
	}
	w.done();
});

test(`F002 a car this server forwards departs with an integrator of sb ${OLD}, whether its sender is there or not; the book keeps the sender's lines`, { skip }, async () => {
	type Rig = typeof import("./train-guard-rig.ts");
	const old = await oldSb<Rig>("tests/train-guard-rig.ts"), { createCarClient } = await oldSb<typeof import("../src/traincar.ts")>("src/traincar.ts");
	for (const absent of [undefined, "recordedAt", "waivedAt"] as const) {
		const w = carWorld(), text = NEW_SLIP + `\ntodo: ${T1}`;
		repo(w);
		let posted = "";
		const { body, stamped } = await deliverSlip({ stateDir: w.stateDir, identity: "tower-1", openIntegrator: async () => ({ main: INTEG, integrator: "acme", repeated: true }), openedFor: () => undefined, reach: { post: async (_to: string, sent: string) => ((posted = sent), { status: "sent" }) } } as never, { event: { fwd: "e".repeat(16), from: { id: COORD, name: "docs" }, text } }, false);
		w.book.noteForward({ fwd: stamped.fwd, from: COORD, to: [INTEG], text: body });
		const held = new Map<string, string>(), integ = w.client(INTEG, 111, "wA:p1", held);
		await integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD }, fields: { train: CODE, departs: "next" } });
		const [life] = w.book.todoRead().lives;
		assert.deepEqual([life!.file.todo, life!.file.then], [T1, STEPS]);
		w.book.updateNotice("acme", life!.key, life!.file.states[0]!, (n) => { n[absent ?? "deliveredAt"] = "2026-11-07T08:01:00Z"; });
		const r = old.rig({ main: true, train: false, cars: { views: await createCarClient({ call: w.call, session: () => INTEG, pane: () => "wA:p1", pid: 111, held, started: startOf }).read("acme") } });
		r.entries.push(old.forwardEntry(COORD, posted));
		assert.equal((await r.create({ v: 1, project: "acme", app: "web", train: CODE, kind: "train", spec: { cars: [{ tickets: ["T-15"], branch: "fix/t-15", head: SHA_A, coordinator: COORD, departs: "next", accept: "none" }] } })).ok, true);
		assert.deepEqual(await r.update(1, "in_progress"), { ok: true }, absent ?? "told");
		assert.equal((await integ.read("acme"))[0]!.notice!.states.received!.escalatedAt, undefined, "a session of this sb reads the record as it is");
		w.done();
	}
	old.cleanup();
});

test(`F012 a rollback to sb ${OLD}: its server takes back every car the new one saved, and the new one finds the sender's lines again`, { skip }, async () => {
	type Book = typeof import("../src/server/carbook.ts"); type Store = typeof import("../src/server/carstore.ts"); type Cars1 = typeof import("../src/train/cars.ts"); type Back = typeof import("../src/server/carrehydrate.ts");
	const [book, store, cars, back] = [await oldSb<Book>("src/server/carbook.ts"), await oldSb<Store>("src/server/carstore.ts"), await oldSb<Cars1>("src/train/cars.ts"), await oldSb<Back>("src/server/carrehydrate.ts")];
	const w = carWorld({ store: true });
	repo(w);
	w.book.noteForward({ fwd: "e".repeat(16), from: COORD, to: [INTEG], text: `${NEW_SLIP}\ntodo: ${T1}` });
	await w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD }, fields: { train: CODE, departs: "next" } });
	Object.assign(w.book.todoRead().lives[0]!.file, { bumped: CODE, effectiveTier: "medium" });
	const first = new CarTodos({ book: w.book, now: w.now, successor: (id) => id }), [over] = (await first.ask(COORD, [])).moves;
	await first.moved(COORD, over!.id, { ok: true, id: 3, uid: T1 });
	w.book.flush();
	const whole = structuredClone(w.book.todoRead().lives[0]!.file), folder = join(w.stateDir, "trainboard", "acme", "cars");
	for (const name of readdirSync(folder).filter((n) => !n.endsWith(".notice.json"))) assert.deepEqual(cars.validateCarFile(JSON.parse(readFileSync(join(folder, name), "utf8"))), [], "its board reads the car");
	const saved = readFileSync(join(w.dir, "carbook", "book.json"), "utf8"), logs: string[] = [];
	const older = new book.CarBook({ ...w.deps, store: store.carStore(w.dir), log: (e: string, f: object) => void logs.push(`${e} ${JSON.stringify(f)}`) } as never);
	assert.deepEqual([older.heldCars().length, logs.filter((l) => l.startsWith("cars-restore-dropped"))], [1, []]);
	const look = back.rehydrator({ book: older, now: w.now, sessions: async () => [INTEG], successor: (id) => id, integrator: async () => INTEG, checkout: async () => w.checkout, log: (e, f) => void logs.push(`${e} ${JSON.stringify(f)}`) });
	assert.equal(await look.tick(), true);
	assert.match(logs.at(-1)!, /cars-rehydrated.*"outcome":"kept"/, "and its door still passes the slip");
	// What the spec says a rollback costs, once the old server has saved its book: after the next update the car still has its todo, and its landing asks for what that todo names in place of the steps.
	(older as unknown as { dirty(): void }).dirty(); older.flush();
	const again = new CarBook(w.deps as never), todos = new CarTodos({ book: again, now: w.now, successor: (id) => id });
	assert.equal(await rehydrator({ book: again, now: w.now, sessions: async () => [INTEG], successor: async (id) => id, integrator: async () => INTEG, checkout: async () => w.checkout, log: () => {} }).tick(), true);
	const [life] = again.todoRead().lives;
	assert.deepEqual([life!.file.car.head, life!.file.then, life!.file.todo, life!.notice?.todo?.uid], [SHA_A, undefined, undefined, T1]);
	w.tick(60_000);
	assert.deepEqual((await todos.ask(COORD, [])).moves, [], "its todo went with it already");
	life!.file.states.push({ state: "landed", at: new Date(w.now()).toISOString(), by: life!.file.states[0]!.by, version: "1.68.0", commit: "9".repeat(40) });
	const due = await todos.ask(COORD, [`car:${SHA_A}`]);
	assert.deepEqual([due.landed.map((l) => l.link), due.moves.map((m) => [m.event, m.item])], [[`car:${SHA_A}`], [["todo:settle", T1], ["todo:follow-up", undefined]]]);
	assert.match(JSON.stringify(due.moves[1]!.fields.lines), /did not say what comes after the landing\. Do what todo #3 still names/);
	writeFileSync(join(w.dir, "carbook", "book.json"), saved);
	const newer = new CarBook(w.deps as never);
	assert.deepEqual(newer.heldCars()[0]!.file, whole);
	w.done();
});

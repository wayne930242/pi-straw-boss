import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { returnItem } from "../src/pool/store.ts";
import type { SavedBook } from "../src/server/carstore.ts";
import { endOf } from "../src/train/cars.ts";
import { departureTargets } from "../src/train/targets.ts";
import { HOUR, type Main, main, MIN, scene, type Scene, SEC, settleDown } from "./car-scene.ts";
import { INTEG, noTargets, TRAIN } from "./train-car-rig.ts";
import { CODE } from "./train-fixtures.ts";
import { slipBlock } from "./train-guard-rig.ts";

// Three rare orders of a sent car (docs/specs/2026-12-23-car-settle.md): a todo two sessions have, a slip a server start holds without its answer, and one head for two apps.

const A = "a".repeat(40), B = "b".repeat(40), [LA, LB] = [`car:${A}`, `car:${B}`], open: Scene[] = [];
afterEach(() => open.splice(0).forEach((t) => t.w.done()));
const started = async () => { const t = await scene(); open.push(t); return t; };
const away = async (t: Scene, ms: number) => { for (let at = 0; at < ms; at += 5 * MIN) { await t.tick(5 * MIN); await t.look(); } };
const over = (m: Main, n: number) => [m.task(n).status, m.task(n).handedOver?.to.split(" ").sort() ?? []];

// ---- F001

for (const first of ["wrapped", "live", "live, its copy deleted"] as const) test(`F001 the item went on to a second main while the first one's car was on the way, and that car is received last (the first main: ${first}): the todo of the second goes with both cars`, async () => {
	const t = await started(), item = t.post("T-15 the fix"), m1 = await main(t), n1 = await m1.claim(item);
	m1.send(A, { todo: `#${n1}`, branch: "one" });
	returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "the other half is left" });
	if (first === "live, its copy deleted") await m1.call({ action: "delete", id: n1 });
	if (first === "wrapped") m1.wrap();
	const m2 = await main(t, "sess-second-1"), n2 = await m2.claim(item), uid = m2.task(n2).uid!, mains = first === "wrapped" ? [m2] : [m1, m2];
	m2.record();
	m2.send(B, { todo: `#${n2}`, branch: "two" });
	await t.set("received", B); await settleDown(t, mains);
	assert.equal(m2.task(n2).status, "in_progress", "the first car has no answer yet");
	await t.set("received", A); await settleDown(t, mains);
	assert.deepEqual(over(m2, n2), ["completed", [LA, LB]]);
	if (first === "live") assert.deepEqual(over(m1, n1), ["completed", [LA, LB]], "so does the copy the first one still has");
	const how = (head: string) => t.lives().find((l) => l.file.car.head === head)!.notice!.todo!.done.received!.how;
	assert.deepEqual([how(A), how(B)], [first === "wrapped" ? "wrapped" : first === "live" ? "moved" : "unknown", "moved"], "each answers for its own car");
	assert.equal(t.w.cars.book.todoFate(uid)?.where?.is, "rides", "a list without the todo does not speak for the one that has it");
	await t.set("landed", B); await settleDown(t, mains);
	assert.equal(t.item(item).state, "claimed", "one of the two is still on its train");
	await t.set("landed", A); await settleDown(t, mains); await away(t, 40 * MIN);
	assert.deepEqual([m2.task(n2).settled?.map((s) => s.link).sort(), t.item(item).state], [[LA, LB], "done"]);
});

// ---- F002

async function twoCars() {
	const t = await started(), item = t.post("T-15 the fix"), m = await main(t), n = await m.claim(item);
	m.send(A, { todo: `#${n}`, branch: "one" }); m.send(B, { todo: `#${n}`, branch: "two" });
	await t.set("received", A); await settleDown(t, [m]);
	m.record();
	assert.equal(m.task(n).status, "in_progress");
	return { t, item, m, n };
}
test("F002 a server start between the receipts of a todo's two cars: the todo goes only with both, once the second slip is sent again", async () => {
	const { t, item, m, n } = await twoCars();
	await t.restart(); await settleDown(t, [m]);
	assert.equal(m.task(n).status, "in_progress", "the second car is not in");
	await t.restart(); await settleDown(t, [m]);
	assert.equal(m.task(n).status, "in_progress", "nor after another start");
	await t.set("landed", A); await settleDown(t, [m]); await away(t, 40 * MIN);
	assert.deepEqual([m.task(n).status, t.item(item).state], ["in_progress", "claimed"], "nothing is done with one of two");
	assert.match(t.sent.filter((s) => s.to === m.id).at(-1)!.text, /^landed in .*Its todo stays open until your car at b{12} is received too: the sb server has started since that slip, so send it again\.$/);
	m.send(B, { todo: `#${n}`, branch: "two" });
	await t.set("received", B); await settleDown(t, [m]);
	assert.deepEqual(over(m, n), ["completed", [LA, LB]]);
	await t.set("landed", B); await settleDown(t, [m]); await away(t, 40 * MIN);
	assert.equal(t.item(item).state, "done");
});
test("F002 the first of two cars lands before the second has an answer: its sender is told in a note that the todo stays open", async () => {
	const { t, m } = await twoCars();
	await t.set("landed", A); await settleDown(t, [m]);
	assert.match(t.sent.filter((s) => s.to === m.id).at(-1)!.text, /^landed in .*Its todo stays open until your car at b{12} is received too\.$/);
});
test("F002 the sender is gone when the first of two cars lands after a start: its item is not done", async () => {
	const { t, item, m } = await twoCars();
	t.live.delete(m.id);
	await t.restart(); await t.tick(SEC);
	await t.set("landed", A); await away(t, 45 * MIN);
	assert.equal(t.item(item).state, "open");
});
test("F002 a slip nobody sends again holds the todo for a day after it was sent, no longer", async () => {
	const { t, m, n } = await twoCars();
	await t.restart(); await settleDown(t, [m]);
	t.w.tick(24 * HOUR); await settleDown(t, [m]);
	assert.deepEqual(over(m, n), ["completed", [LA]]);
});
test("F002 a head that came back and was sent again before the start: its new slip counts too, and is on the resend list", async () => {
	const { t, m, n } = await twoCars();
	await t.set("returned", B); await settleDown(t, [m]);
	m.send(B, { todo: `#${n}`, branch: "two" });
	m.send("c".repeat(40), { todo: `#${n}`, branch: "three" });
	await t.set("received", "c".repeat(40));
	await t.restart(); await settleDown(t, [m]);
	assert.equal(m.task(n).status, "in_progress");
	assert.deepEqual((await t.w.integ.restart())?.entries.map((e) => [e.head, e.state]), [[B, "forwarded"]]);
});
test("F002 a slip whose branch and todo were corrected before the start holds the todo it named last", async () => {
	const t = await started(), m = await main(t);
	for (const subject of ["T-15 the fix", "T-15 the other half"]) await m.call({ action: "create", subject });
	for (const [head, todo, branch] of [[A, "#1", "typo"], [A, "#2", "one"], [B, "#1", "two"]] as const) m.send(head, { todo, branch });
	await t.set("received", B);
	await t.restart(); await settleDown(t, [m]);
	assert.deepEqual([over(m, 1), m.task(2).status], [["completed", [LB]], "pending"]);
	m.send(A, { todo: "#2", branch: "one" }); await t.set("received", A); await settleDown(t, [m]);
	assert.deepEqual(over(m, 2), ["completed", [LA]]);
});
test("F002 a book of 0.187.0, whose slips say nothing of the todo, still loads: the slip is on the resend list and holds no todo", async () => {
	const { t, m, n } = await twoCars(), store = t.w.deps.store!;
	t.w.cars.book.flush();
	const saved = store.load().book as SavedBook, slips = saved.forwards.flatMap((f) => f.slips);
	assert.ok(slips.every((s) => s.todo === m.task(n).uid));
	for (const s of slips) delete s.todo;
	store.save(saved);
	await t.restart(); await settleDown(t, [m]);
	assert.deepEqual((await t.w.integ.restart())?.entries.map((e) => e.head), [B]);
	assert.deepEqual(over(m, n), ["completed", [LA]]);
});

// ---- F003

const both = (...apps: string[]) => apps.map((car) => slipBlock({ head: A, car })).join("\n\n");
const states = (t: Scene) => t.lives().filter((l) => l.file.car.head === A).map((l) => `${l.file.app} ${endOf(l.file)?.state ?? "received"}`).sort();

test("F003 one message with a head's slips for two apps: a start takes both cars back", async () => {
	const t = await started();
	t.slip(both("web", "api"));
	await t.set("received", A, "web"); await t.set("received", A, "api");
	await t.restart(); await settleDown(t, []);
	assert.deepEqual(states(t), ["api received", "web received"]);
});
test("F003 one head sent for two apps, one received before a start: the other slip is on the resend list, also after a second start, and its receipt says to send it again", async () => {
	const t = await started();
	t.slip(both("web", "api"));
	await t.set("received", A, "web");
	for (let i = 0; i < 2; i++) {
		await t.restart(); await settleDown(t, []);
		assert.deepEqual((await t.w.integ.restart())?.entries.map((e) => [e.app, e.state]), [["api", "forwarded"]]);
	}
	await assert.rejects(t.set("received", A, "api"), /app differs from what the slip the tower forwarded says\. The sb server started at .*ask the car's coordinator to send its slip to the tower again/);
	t.slip(both("api"));
	await t.set("received", A, "api");
	assert.equal(await t.w.integ.restart(), undefined);
	assert.deepEqual(states(t), ["api received", "web received"]);
});
test("F003 two slips of one head that both wait at a start are both held, also after a second start", async () => {
	const t = await started();
	t.slip(both("web", "api"));
	for (let i = 0; i < 2; i++) { await t.restart(); assert.deepEqual((await t.w.integ.restart())?.entries.map((e) => e.app).sort(), ["api", "web"]); }
});
test("F003 one head received for two apps: the train of each departs with its own receipt", async () => {
	const t = await started(), codes = { web: "2026-11-20-a", api: "2026-11-20-b" };
	t.slip(both("web", "api"));
	for (const app of ["web", "api"] as const) await t.set("received", A, app, { train: codes[app] });
	for (const app of ["web", "api"] as const) {
		const receipts = t.w.cars.book.deploymentReceipts("acme", codes[app], INTEG, [A], app), manifest = `train:\n  project: acme\n  app: ${app}\n  code: ${codes[app]}\n\n${both(app)}\n`;
		assert.equal(receipts.length, 1);
		assert.deepEqual(departureTargets(manifest, app, { stages: ["merge"] }, receipts), { deployment: noTargets([A], app) });
	}
	assert.equal(t.w.cars.book.deploymentReceipts("acme", codes.web, INTEG, [A]).length, 2, "an open that names no app reads them as before");
});
test("F003 a train that took over a head another app has too ends its own app's car", async () => {
	const t = await started();
	t.slip(both("web", "api"));
	await t.set("received", A, "web", { train: "2026-11-20-a" }); t.w.tick(SEC);
	await t.set("received", A, "api", { train: "2026-11-20-b" });
	t.w.cars.book.noteTrain({ project: "acme", code: CODE, session: TRAIN, pane: "wA:p2", integrator: INTEG, app: "web", heads: [A] });
	const evidence = `${t.w.root}/red`;
	t.w.freeze(evidence);
	await t.w.train.set({ car: { head: A }, state: "dropped", fields: { reason: "gate red", round: 1, evidence, carrier: CODE } });
	assert.deepEqual(states(t), ["api received", "web dropped"]);
});

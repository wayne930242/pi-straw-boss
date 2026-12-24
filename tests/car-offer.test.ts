import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Dispatched, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { claimItem, poolKey, postItem, postItemOnce, readItem, returnItem, updateItem } from "../src/pool/store.ts";
import { checkObligations } from "../src/pool/wrapobligations.ts";
import { COORD } from "./train-car-rig.ts";
import { handOnClaims } from "../src/pool/lineage.ts";
import { type Main, main, MIN, scene, type Scene, SEC, settleDown } from "./car-scene.ts";

// settle6-F002 (docs/specs/2026-12-23-car-settle.md, "Work whose holder has left"): a car came back while its sender was away, so its pool item was opened again; then the sender returns to its old copy and sends the rework from it.

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), open: Scene[] = [];
afterEach(() => open.splice(0).forEach((t) => t.w.done()));
const away = async (t: Scene, ms: number) => { for (let at = 0; at < ms; at += 5 * MIN) { await t.tick(5 * MIN); await t.look(); } };
const claimBy = (t: Scene, item: string, by = "sess-second-1") => { const got = claimItem(t.w.stateDir, t.key, item, { by, now: t.w.now() }); return "refusal" in got ? got.refusal : "claimed"; };
/** The item is on offer again, and its first main is still away. */
async function reopened(post = (t: Scene) => t.post("T-15 the fix")) {
	const t = await scene(), item = (open.push(t), post(t)), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` });
	m.record(); t.live.delete(m.id);
	await t.set("received", A); await t.set("returned", A, "web", { reason: "gate red" });
	await away(t, 45 * MIN);
	assert.equal(t.item(item).state, "open");
	return { t, m, item, id };
}
const comeBack = async (t: Scene, m: Main) => { t.live.add(m.id); await settleDown(t, [m], 2); };

for (const answer of ["none yet", "received"] as const) test(`a rework sent from the old copy, answer: ${answer}: nobody is offered the item, a claim is refused with who has it and what to do, and the landing ends it`, async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	assert.equal(t.item(item).state, "open", "coming back alone takes nothing");
	m.send(B, { todo: `#${id}` });
	await t.tick(SEC);
	assert.match(claimBy(t, item), new RegExp(`${item} is claimed by ${m.id} \\(claim 1\\).*[Ll]eave it.*offers it again`), "at once, before the look of the minute");
	if (answer === "received") { await t.set("received", B); await settleDown(t, [m]); assert.equal(m.task(id).status, "completed"); }
	await away(t, 2 * 60 * MIN);
	assert.deepEqual([t.item(item).state, t.item(item).claim?.by], ["claimed", m.id]);
	if (answer !== "received") await t.set("received", B);
	await t.set("landed", B); await settleDown(t, [m]);
	assert.equal(t.item(item).state, "done");
});

test("a car that rides without a todo is sent again to name the one of the open item: the item is held at once", async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	m.send(B, { todo: "none" }); await t.set("received", B); await settleDown(t, [m]);
	assert.equal(t.item(item).state, "open");
	m.send(B, { todo: `#${id}` }); await t.tick(SEC);
	assert.notEqual(claimBy(t, item), "claimed");
});

test("the rework comes back too while its main is there: the item and its copy are that main's, and it can go on", async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	await assert.rejects(m.call({ action: "update", id, owner: "me" }), /stale/);
	m.send(B, { todo: `#${id}` }); await t.set("received", B); await settleDown(t, [m]);
	await t.set("returned", B, "web", { reason: "red again" }); await settleDown(t, [m]);
	await away(t, 60 * MIN);
	assert.deepEqual([t.item(item).state, t.item(item).claim?.by, m.task(id).status], ["claimed", m.id, "in_progress"]);
	await m.call({ action: "update", id, owner: "me" });
	m.send(C, { todo: `#${id}` }); await t.set("received", C); await t.set("landed", C); await settleDown(t, [m]);
	assert.equal(t.item(item).state, "done");
});

for (const end of ["landed", "returned"] as const) test(`the main that sent the rework is gone for good: ${end}`, async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	m.send(B, { todo: `#${id}` }); await t.set("received", B); await settleDown(t, [m]);
	m.wrap();
	await away(t, 60 * MIN);
	assert.equal(t.item(item).state, "claimed");
	await t.set(end, B, "web", end === "returned" ? { reason: "red again" } : {}); await away(t, 10 * MIN);
	assert.equal(t.item(item).state, end === "landed" ? "done" : "open");
	if (end === "returned") { assert.match(String(t.item(item).task.description), /its car came back[^\n]*returned: red again/); assert.equal(claimBy(t, item), "claimed"); }
});

test("over a server start: a received rework still holds the item; a slip the start forgets holds it only while its main is there", async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	m.send(B, { todo: `#${id}` }); await t.set("received", B); await settleDown(t, [m]);
	m.record(); t.live.delete(m.id);
	await t.restart(); await away(t, 60 * MIN);
	assert.equal(t.item(item).state, "claimed");
	await t.set("landed", B); await away(t, 10 * MIN);
	assert.equal(t.item(item).state, "done");

	const x = await reopened();
	await comeBack(x.t, x.m);
	x.m.send(B, { todo: `#${x.id}` }); await x.t.tick(SEC);
	x.m.record();
	await x.t.restart(); await away(x.t, 60 * MIN);
	assert.equal(x.t.item(x.item).state, "claimed", "it is in the list of a main that is there");
	x.t.live.delete(x.m.id); await away(x.t, 45 * MIN);
	assert.equal(x.t.item(x.item).state, "open");
});

test("an item of another project goes with its own todo alone", async () => {
	const { t, m, item, id } = await reopened(), folder = join(t.w.root, "other"), { key } = (mkdirSync(folder, { recursive: true }), poolKey(folder));
	const post = (subject: string, uid?: string) => postItem(t.w.stateDir, { project: folder, task: { subject, ...(uid ? { uid } : {}) }, by: "boss", now: t.w.now() }).id, state = (x: string) => readItem(t.w.stateDir, key, x)!.state;
	const plain = post("something else"), moved = post("a todo of that main, moved to the pool of another project", "t_abcdefghij");
	await comeBack(t, m);
	m.send(B, { todo: `#${id}` }); await t.tick(SEC);
	assert.deepEqual([t.item(item).state, state(plain), state(moved)], ["claimed", "open", "open"]);
	t.slip(m.send(C, { branch: "other", todo: "none" }).replace("todo: none", "todo: t_abcdefghij"), m.id); await t.tick(SEC);
	assert.deepEqual([state(plain), state(moved)], ["open", "claimed"]);
	await t.set("received", C); await away(t, 40 * MIN);
	assert.equal(state(moved), "claimed");
	await t.set("returned", C, "web", { reason: "gate red" }); await away(t, 10 * MIN);
	assert.equal(state(moved), "open", "no list has a copy of it, though its sender is there");
});

test("an item a tower handed on: the rework holds it in its second round, and its landing ends it", async () => {
	const { t, m, item, id } = await reopened((x) => {
		const made = newDispatch({ event: "e1", requester: { id: "sess-asks-1" }, tower: "sb-tower-wa", body: "T-15 the fix", cwd: x.project, project: x.project, now: x.w.now(), uid: "t_abcdefghij" });
		return postItemOnce(x.w.stateDir, withOffer(made, { to: COORD, at: x.w.now(), by: "sb", dlv: "d1", tower: "sb-tower-wa" })).item.id;
	});
	assert.equal(t.item(item).dispatch!.round, 2);
	await comeBack(t, m);
	assert.match(m.msgs.join("\n"), new RegExp(`its pool item ${item} is with its tower again, which places it: do not rework it, and delete this copy`), "F005");
	assert.notEqual(claimBy(t, item, m.id), "claimed", "it cannot claim it, so it is not told to");
	t.live.add("sess-second-1");
	updateItem(t.w.stateDir, t.key, item, undefined, (x) => withOffer(x as Dispatched, { to: "sess-second-1", at: t.w.now(), by: "run", dlv: "d2", tower: "sb-tower-wa" }));
	m.send(B, { todo: `#${id}` }); await t.tick(SEC);
	assert.equal(t.item(item).claim?.by, m.id);
	assert.deepEqual(t.item(item).dispatch!.offers.at(-1)!.outcome, "closed", "F005: the other main's offer is over");
	assert.match(t.sent.filter((s) => s.to === "sess-second-1").map((s) => s.text).join("\n"), new RegExp(`the offer of pool item ${item} .* is void: the main that had it sent the rework`));
	await t.set("received", B); await away(t, 60 * MIN); await t.set("landed", B); await settleDown(t, [m]);
	assert.equal(t.item(item).state, "done");
});

for (const how of ["waits", "rides"] as const) test(`F002: a main that gives its item back while its slip ${how}: that stands, it may wrap, and what it left is still open after the landing`, async () => {
	const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` });
	if (how === "rides") { await t.set("received", A); await settleDown(t, [m]); }
	returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "part 2 is left for another main", copy: { ...m.task(id), description: "left: part 2" } });
	await m.call({ action: "delete", id });
	const wraps = () => checkObligations({ s: { branch: () => [], saved: {} }, guiDir: t.w.stateDir, me: () => m.id, cfg: { now: t.w.now } } as never, m.id);
	await away(t, 10 * MIN); await settleDown(t, [m]);
	assert.deepEqual([t.item(item).state, t.item(item).last?.outcome], ["open", "returned"]);
	assert.doesNotThrow(wraps);
	if (how === "waits") await t.set("received", A);
	await t.set("landed", A); await settleDown(t, [m]);
	assert.deepEqual([t.item(item).state, t.item(item).task.description], ["open", "left: part 2"]);
	assert.equal(claimBy(t, item), "claimed");
});

test("what a main left when it gave its item back stays, though the next holder is gone when that car lands; a slip of the next one ends it", async () => {
	for (const sends of [false, true]) {
		const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
		m.send(A, { todo: `#${id}` }); await t.set("received", A); await settleDown(t, [m]);
		returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "part 2 is left", copy: { ...m.task(id), description: "left: part 2" } });
		const z = await main(t, "sess-second-1"), theirs = await z.claim(item);
		if (sends) z.send(B, { todo: `#${theirs}`, branch: "two" });
		z.record(); t.live.delete(z.id);
		if (sends) await t.set("received", B);
		await t.set("landed", A); if (sends) await t.set("landed", B);
		await away(t, 45 * MIN);
		assert.equal(t.item(item).state, sends ? "done" : "open");
		assert.match(String(t.item(item).task.description), /left: part 2/);
	}
});

test("F002: an item given back is not taken again by a slip that takes the place of the first one without its todo, and is by one that carries it", async () => {
	const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` });
	t.w.tick(SEC); returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "part 2 is left" });
	m.send(B, { todo: "none" }); await away(t, 5 * MIN);
	assert.equal(t.item(item).state, "open");
	m.send(C, { todo: `#${id}` }); await t.tick(SEC);
	assert.deepEqual([t.item(item).state, t.item(item).claim?.by, t.item(item).claim?.cars], ["claimed", m.id, [`car:${C}`]]);
});

test("F002: an item is taken back for the main that sent the later slip, not for the one whose older car still waits", async () => {
	const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}`, branch: "one" });
	returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "not now" });
	const other = await main(t, "sess-second-1"), theirs = await other.claim(item);
	assert.equal(other.task(theirs).uid, m.task(id).uid, "its list did not have the uid");
	t.w.tick(SEC); returnItem(t.w.stateDir, t.key, item, { n: 2, now: t.w.now(), why: "not now either" });
	other.record(); other.send(B, { todo: `#${theirs}`, branch: "two" }); await t.set("received", B); await t.tick(SEC); await t.look();
	assert.deepEqual([t.item(item).claim?.by, t.item(item).claim?.n], [other.id, 2]);
});

test("F002: a car that comes back after its item was given back: its main is told that the item is on offer", async () => {
	const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` });
	returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "not now" });
	await t.set("received", A); await t.set("returned", A, "web", { reason: "gate red" }); await settleDown(t, [m]);
	assert.equal(t.item(item).state, "open");
	assert.match(t.sent.filter((s) => s.to === m.id && /gate red/.test(s.text)).at(-1)!.text, new RegExp(`its pool item ${item} is on offer again`));
});

test("a main that returns to a reopened todo is told in the same message that the item is on offer, or who has it", async () => {
	const { t, m, item, id } = await reopened();
	await comeBack(t, m);
	assert.match(m.msgs.join("\n"), new RegExp(`#${id} is open again \\(returned: gate red.*\\), but its pool item ${item} is on offer again: .*"action":"claim"`));
	const x = await reopened();
	await (await main(x.t, "sess-second-1")).claim(x.item);
	await comeBack(x.t, x.m);
	assert.match(x.m.msgs.join("\n"), new RegExp(`#${x.id} is open again \\(.*\\), but its pool item ${x.item} is with sess-second-1 now: do not rework it`));
	// The same when it is there as the car comes back: it had sent one more from the old copy.
	x.m.send(B, { todo: `#${x.id}` }); await x.t.set("received", B); await settleDown(x.t, [x.m]);
	await x.t.set("returned", B, "web", { reason: "red again" }); await settleDown(x.t, [x.m]);
	const notice = x.t.sent.filter((s) => s.to === x.m.id && /red again/.test(s.text)).at(-1)!.text;
	assert.match(notice, new RegExp(`Todo #${x.id} is open again, but its pool item ${x.item} is with sess-second-1 now: do not rework it`));
	assert.doesNotMatch(notice, /Rework the car/);
});

for (const [now, whom, words] of [
	["is claimed by another main", "sess-second-1", /is with sess-second-1 now/], ["was finished by another main", "tower", /was finished by sess-second-1/],
	["is with its tower again", "tower", /is with its tower again/], ["went on to the heir of its main, which is still open", "sess-rot-1", /went on to sess-rot-1/],
] as const) test(`R2-F001: a car comes back and its item ${now}: its sender is asked to pass that on, and by which call`, async () => {
	const t = await scene(), item = (open.push(t), now === "is with its tower again" ? postItemOnce(t.w.stateDir, withOffer(newDispatch({ event: "e1", requester: { id: "sess-asks-1" }, tower: "sb-tower-wa", body: "T-15 the fix", cwd: t.project, project: t.project, now: t.w.now(), uid: "t_abcdefghij" }), { to: COORD, at: t.w.now(), by: "sb", dlv: "d1", tower: "sb-tower-wa" })).item.id : t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` }); await t.set("received", A); await settleDown(t, [m]);
	if (whom === "sess-rot-1") {
		m.record({ handedOver: { at: t.w.now(), to: whom, rotated: true } });
		await (await main(t, whom)).call({ action: "import", session: m.file });
	} else returnItem(t.w.stateDir, t.key, item, { n: 1, now: t.w.now(), why: "part 2 is left" });
	if (/another main/.test(now)) {
		const z = await main(t, "sess-second-1"), theirs = await z.claim(item);
		if (whom === "tower") { await z.call({ action: "update", id: theirs, status: "completed" }); z.wrap(); }
	}
	await t.set("returned", A, "web", { reason: "gate red" }); await settleDown(t, [m]);
	const notice = t.sent.filter((s) => s.to === m.id && /gate red/.test(s.text)).at(-1)!.text;
	assert.match(notice, words);
	assert.match(notice, whom === "tower" ? /Tell the tower that this car came back: call_tower \{"why":"blocked",/ : new RegExp(`Tell ${whom} that this car came back: call_peer \\{"to":"main","of":"${whom}",.*If it is gone, tell the tower: call_tower \\{`));
	assert.doesNotMatch(notice, /Rework the car/);
});

for (const moved of [false, true]) test(`F001: a car that comes back after a rotation: the heir holds the item${moved ? ", also in its record," : ""} and is told to rework it`, async () => {
	const t = await scene(), item = (open.push(t), t.post("T-15 the fix")), m = await main(t), id = await m.claim(item);
	m.send(A, { todo: `#${id}` }); await t.set("received", A); await settleDown(t, [m]);
	m.record({ handedOver: { at: t.w.now(), to: "sess-rot-1", rotated: true } }); t.heirs[m.id] = "sess-rot-1";
	const heir = await main(t, "sess-rot-1");
	await heir.call({ action: "import", session: m.file }); t.live.delete(m.id); heir.record();
	if (moved) handOnClaims(t.w.stateDir, m.id, heir.id, t.w.now());
	await settleDown(t, [heir], 2);
	await t.set("returned", A, "web", { reason: "gate red" }); await settleDown(t, [heir], 8);
	assert.deepEqual([t.item(item).state, t.item(item).claim?.by], ["claimed", moved ? heir.id : m.id]);
	const notice = t.sent.filter((s) => s.to === heir.id && /gate red/.test(s.text)).at(-1)!.text;
	assert.match(notice, new RegExp(`Rework the car, then send a new car slip\\. Todo #${id} is open again`));
	assert.doesNotMatch(notice, /do not rework|delete/);
	await heir.call({ action: "update", id, owner: "me" });
});

test("F003: a main that returns to an item that was dropped is told so, and again when one more car of it comes back", async () => {
	const { t, m, item, id } = await reopened(), says = new RegExp(`its pool item ${item} was dropped \\(not wanted any more\\): do not rework it, and delete this copy`);
	updateItem(t.w.stateDir, t.key, item, undefined, (x) => ({ ...x, state: "dropped", history: [...x.history, { at: t.w.now(), what: "dropped", by: "boss", why: "not wanted any more" }] }));
	await comeBack(t, m);
	assert.match(m.msgs.join("\n"), says);
	m.send(B, { todo: `#${id}` }); await t.set("received", B); await settleDown(t, [m]);
	await t.set("returned", B, "web", { reason: "red again" }); await settleDown(t, [m]);
	const notice = t.sent.filter((s) => s.to === m.id && /red again/.test(s.text)).at(-1)!.text;
	assert.match(notice, says);
	assert.doesNotMatch(notice, /Rework the car/);
});

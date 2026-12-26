import assert from "node:assert/strict";
import { join } from 'node:path';
import { afterEach, test } from "node:test";
import type { LedgerRow } from "../src/opener.ts";
import { run } from "../src/server/cli.ts";
import type { Slot } from "../src/server/record.ts";
import { putLedger, trainOpenOf } from "../src/server/towerstore.ts";
import { type Board, writeBoard, writeEnd } from "../src/train/board.ts";
import { type CarCtx, type CarParams, type CarToolDeps, trainCar } from "../src/traincar.ts";
import { appBase, carWorld, type CarWorld, COORD, git, INTEG, PUBLIC_URL, repo, TRAIN } from "./train-car-rig.ts";
import { CODE, SHA_A, SHA_B } from "./train-fixtures.ts";
import { cleanup, forwardEntry, slipBlock } from "./train-guard-rig.ts";

// A train lost in an sb server restart (live, 2026-12-03: FE2 train 2026-12-02-d). Its integrator ended it with `cli.mjs train end --outcome landed --commit …`, which returned ok, and then every
// `train_car landed` of its five received cars was refused ("this server holds no open of train …"), with or without carrier: the cars stayed received and their coordinators never heard they landed.
// Now the integrator sets the fates of a train `train end` ended itself, on its registered path, once no pane carries the train's code; `train end --outcome landed` lists the cars it received for
// that train and their coordinators, and lands none: `end.json` is a file any process of the user can write (review trainrestart-F001).

const worlds: CarWorld[] = [];
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup()));

const integratorDeps = (w: CarWorld): CarToolDeps => ({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root });
const integratorCtx = (...entries: unknown[]): CarCtx => ({ cwd: "/", sessionManager: { getBranch: () => entries } });
const received = { car: "T-15", state: "received", train: CODE, departs: "next train", project: "acme" } satisfies CarParams;
const landed = (commit: string, more: Partial<CarParams> = {}) => ({ car: "T-15", state: "landed", version: "4.2.0", commit, project: "acme", ...more }) as CarParams;
const board: Board = {
	v: 1, project: "acme", app: "web", code: CODE, writer: { session: TRAIN, pid: 4242, started: "2026-11-07T06:00:00.000Z" }, updated: "2026-11-07T07:00:00.000Z", round: 1,
	cars: [{ tickets: ["T-15"], branch: "fix/t-15", head: SHA_A, coordinator: COORD, departs: "next", accept: "none" }],
	steps: [{ id: 1, kind: "merge", name: "merge", status: "completed", round: 1, outcome: "passed" }, { id: 2, kind: "land", name: "land", status: "pending", round: 1 }],
};
const ending = (commit: string) => ({ v: 1 as const, outcome: "landed" as const, commit, reason: "the train was lost in an sb server restart after its merge", evidence: "git merge-base --is-ancestor on origin/develop", by: "cli train end (tester)", at: "2026-11-07T08:30:00.000Z" });

/** The server holds no open of train CODE (it started again since the open), its integrator received car T-15 (head A) for that train in this server's life, and the train's pi has ended. */
async function lost() {
	const w = carWorld();
	worlds.push(w);
	const r = repo(w);
	w.forwarded();
	await trainCar(integratorDeps(w), received, integratorCtx(forwardEntry(COORD)));
	assert.equal(w.book.trainOf("acme", CODE), undefined);
	// The tower's opener ledger keeps the open: its session, its integrator, and the base, heads and remote the server read before the train existed.
	w.opens.set(`acme/${CODE}`, { main: TRAIN, sender: INTEG, pane: "wA:p2", train: { project: "acme", code: CODE }, kept: { base: "develop", heads: [SHA_A], url: PUBLIC_URL } });
	w.gone(TRAIN);
	writeBoard(w.stateDir, board);
	return { w, ...r };
}
const states = (w: CarWorld) => w.book.read("acme").map((v) => v.file.states.map((s) => s.state).join(","));

test("the integrator lands a car of a train that train end ended, with or without carrier, checked on the base's remote branch; without the end it is refused as before", async () => {
	const { w, pushed, local } = await lost();
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD))), /this server holds no open of train 2026-11-06-m[^]*train end/);
	writeEnd(w.stateDir, "acme", CODE, ending(pushed));
	await assert.rejects(trainCar(integratorDeps(w), landed(local), integratorCtx(forwardEntry(COORD))), /is not on develop/, "a commit that is not on the base's remote branch has not landed");
	w.merged(pushed);
	const out = await trainCar(integratorDeps(w), landed(pushed, { carrier: CODE }), integratorCtx(forwardEntry(COORD)));
	assert.match(out.text, /^Car T-15 is landed/);
	assert.deepEqual(states(w), ["received,landed"]);
	assert.deepEqual(w.book.pending().map((p) => p.entry.state), ["received", "landed"], "its coordinator is told");
});

test("trainrestart-F002: an ended train's landed is checked only on the base and remote its open's ledger row keeps, never on what the checkout names now", async () => {
	const { w, pushed, local } = await lost();
	writeEnd(w.stateDir, "acme", CODE, ending(pushed));
	// The train pushed its unmerged commit to a branch and pointed the shared checkout's apps.json at it (the reviewer's repro): the ledger's base is still develop.
	git(w.work, "push", "origin", "HEAD:scratch");
	appBase(w, "scratch");
	await assert.rejects(trainCar(integratorDeps(w), landed(local), integratorCtx(forwardEntry(COORD))), /is not on develop/);
	// The checkout's remote moved too: the ledger's remote is the one fetched.
	git(w.checkout, "remote", "set-url", "origin", "https://evil.example.test/acme.git");
	w.merged(pushed);
	assert.match((await trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD)))).text, /^Car T-15 is landed/);
});

test("a car that joined the ended train before its first assemble lands from the open's ledger row as a car of its manifest does (boss 2026-12-05)", async () => {
	const { w, pushed } = await lost();
	w.opens.set(`acme/${CODE}`, { main: TRAIN, sender: INTEG, pane: "wA:p2", train: { project: "acme", code: CODE }, kept: { base: "develop", heads: [SHA_B], url: PUBLIC_URL, joined: [SHA_A] } });
	w.merged(pushed);
	writeEnd(w.stateDir, "acme", CODE, ending(pushed));
	assert.match((await trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD)))).text, /^Car T-15 is landed/);
});

for (const problem of ['running receipt', 'nothing landed', 'foreign drop']) test(`restart: a named carrier cannot bypass ${problem}`, async () => {
	const { w, pushed } = await lost(), other = '2026-11-06-z', ctx = integratorCtx(forwardEntry(COORD));
	w.opens.set(`acme/${other}`, { main: 'other', sender: problem === 'foreign drop' ? 'someone-else' : INTEG, pane: 'wA:p8', train: { project: 'acme', code: other }, kept: { base: 'develop', heads: [SHA_B], url: PUBLIC_URL } });
	writeEnd(w.stateDir, 'acme', CODE, ending(pushed)); writeBoard(w.stateDir, { ...board, code: other });
	writeEnd(w.stateDir, 'acme', other, problem === 'nothing landed' ? { ...ending(pushed), outcome: 'none', commit: undefined } : ending(pushed));
	w.merged(pushed, SHA_A, other);
	if (problem === 'running receipt') w.panes.set('wA:p2', { role: 'train', train: { project: 'acme', code: CODE } });
	const evidence = join(w.root, 'red.log'); w.freeze(evidence);
	const fate: CarParams = problem === 'foreign drop' ? { car: 'T-15', project: 'acme', state: 'dropped', round: 1, reason: 'red', evidence, carrier: other } : landed(pushed, { carrier: other });
	await assert.rejects(trainCar(integratorDeps(w), fate, ctx), problem === 'running receipt' ? /pane wA:p2 carries train/ : /holds no open|did not land/);
	assert.deepEqual(states(w), ['received']);
});

test("a receipt whose ticket landed at a newer head on another, ended train is landed there: git says whether the merge holds the received head, not that train's list of heads", async () => {
	const { w, pushed } = await lost(), other = "2026-11-06-z", ctx = integratorCtx(forwardEntry(COORD));
	w.opens.set(`acme/${other}`, { main: "sess-other", sender: INTEG, pane: "wA:p8", train: { project: "acme", code: other }, kept: { base: "develop", heads: [SHA_B], url: PUBLIC_URL } });
	writeBoard(w.stateDir, { ...board, code: other, cars: [{ ...board.cars[0]!, head: SHA_B }] });
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed, { carrier: other }), ctx), /holds no open of train 2026-11-06-z/, "a train that has not ended");
	// It finished as trains do, by its land step: no end.json.
	writeBoard(w.stateDir, { ...board, code: other, cars: [{ ...board.cars[0]!, head: SHA_B }], steps: [board.steps[0]!, { ...board.steps[1]!, status: "completed", outcome: "passed" }] });
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed, { carrier: other }), ctx), /received head .* is not an ancestor/, "the newer head left the received one behind");
	w.merged(pushed, SHA_A, other);
	assert.match((await trainCar(integratorDeps(w), landed(pushed, { carrier: other }), ctx)).text, /^Car T-15 is landed/);
	assert.deepEqual(states(w), ["received,landed"]);
});

for (const [what, row] of [["no open on record", undefined], ["an open whose row keeps no remote (written before 0.136.0)", { main: TRAIN, sender: INTEG, train: { project: "acme", code: CODE }, kept: { base: "develop", heads: [SHA_A] } }], ["an open of another integrator", { main: TRAIN, sender: "sess-integ-9", train: { project: "acme", code: CODE }, kept: { base: "develop", heads: [SHA_A], url: PUBLIC_URL } }]] as const) test(`trainrestart-F002: an ended train with ${what} lands nothing`, async () => {
	const { w, pushed } = await lost();
	if (row) w.opens.set(`acme/${CODE}`, row as never);
	else w.opens.clear();
	writeEnd(w.stateDir, "acme", CODE, ending(pushed));
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD))), /sb: the open of train 2026-11-06-m/);
	assert.deepEqual(states(w), ["received"]);
});

test("train end --outcome landed lists the cars the integrator received for that train and their coordinators, and lands none of them", async () => {
	const { w, pushed } = await lost();
	// A car received for another train is not this train's.
	const other = slipBlock({ tickets: "T-16", head: SHA_B, branch: "fix/t-16" });
	w.book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [INTEG], text: other });
	await trainCar(integratorDeps(w), { ...received, car: "T-16", train: "2026-11-06-x" }, integratorCtx(forwardEntry(COORD, other)));
	const out: string[] = [], err: string[] = [];
	const code = await run(["train", "end", "--project", "acme", "--train", CODE, "--outcome", "landed", "--commit", pushed, "--reason", "lost in a restart", "--evidence", "merge-base on origin/develop"], {
		out: (t) => out.push(t), err: (t) => err.push(t), stateDir: w.stateDir, train: { now: () => Date.parse("2026-11-07T08:30:00Z"), alive: () => false, user: "tester" },
	});
	assert.equal(code, 0, err.join(""));
	const said = JSON.parse(out.join(""));
	assert.equal(said.ok, true);
	assert.deepEqual(said.cars, [{ ticket: "T-15", app: "web", head: SHA_A, coordinator: COORD }]);
	assert.match(said.next, new RegExp(`its integrator sets each car with train_car landed \\(commit ${pushed}\\)`));
	assert.deepEqual(states(w).sort(), ["received", "received"], "nothing landed");
	assert.deepEqual(w.book.pending().filter((p) => p.entry.state === "landed"), []);
});

test("trust: a raw shell of the same user that forges end.json lands nothing: the server has no command for it, and the integrator's own landed is refused while a pane carries the train's code", async () => {
	const { w, pushed } = await lost();
	writeEnd(w.stateDir, "acme", CODE, { ...ending(pushed), by: "forged" });
	assert.match(String((await w.call({ cmd: "cars-ended", project: "acme", train: CODE }))?.error), /unknown command cars-ended/);
	// The train still runs (its pane carries the code), whatever end.json says.
	w.panes.set("wA:p2", { role: "train", train: { project: "acme", code: CODE } });
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD))), /pane wA:p2 carries train 2026-11-06-m/);
	w.herdr.down = true;
	await assert.rejects(trainCar(integratorDeps(w), landed(pushed), integratorCtx(forwardEntry(COORD))), /cannot tell whether train 2026-11-06-m is live/);
	assert.deepEqual(states(w), ["received"]);
});

test("trainrestart-F002: trainOpenOf reads a train's newest open from any tower's opener ledger, with what it went on", () => {
	const w = carWorld();
	worlds.push(w);
	const slot: Slot = { stateDir: w.stateDir, dir: w.dir, herdr: "/nowhere", primary: true, hash: "h", slot8: "h" }, now = Date.parse("2026-11-07T08:00:00Z");
	const row = (key: string, at: number, main: string, code = CODE): LedgerRow => ({ key, sender: INTEG, outcome: "opened", at, opened: { tab: "t", pane: "wA:p2", main, sender: INTEG, train: { project: "acme", code }, kept: { base: "develop", heads: [SHA_A], url: PUBLIC_URL } } });
	putLedger(slot, "wA", row("k1", now - 60_000, "sess-old"), now);
	putLedger(slot, "wB", row("k2", now - 1000, TRAIN), now);
	putLedger(slot, "wB", row("k3", now, "sess-other", "2026-11-06-x"), now);
	assert.deepEqual(trainOpenOf(slot, "acme", CODE, now)?.main, TRAIN);
	assert.deepEqual(trainOpenOf(slot, "acme", CODE, now)?.kept, { base: "develop", heads: [SHA_A], url: PUBLIC_URL });
	assert.equal(trainOpenOf(slot, "acme", "2026-11-06-y", now), undefined);
});

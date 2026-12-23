import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import type { Net } from "../src/net.ts";
import { trainHits } from "../src/owner/trains.ts";
import { sweepCars } from "../src/server/archivesweep.ts";
import { factsOf as watchFacts } from "../src/server/autowatch.ts";
import { run } from "../src/server/cli.ts";
import { rideTier } from "../src/server/carretake.ts";
import { carStore } from "../src/server/carstore.ts";
import type { Slot } from "../src/server/record.ts";
import { archivedOpen, archivedOpens, putLedger, trainOpenOf, writeDurable } from "../src/server/towerstore.ts";
import { sweepTrainboards } from "../src/server/trainsweep.ts";
import { endedSlip, readYards } from "../src/server/trainyard.ts";
import { waitResolver } from "../src/server/waitresolve.ts";
import type { LedgerRow } from "../src/opener.ts";
import { archiveIndex, archivePath, indexPath, isArchived, liveFolder } from "../src/train/archive.ts";
import { carsDir, readTrainboards, trainboardDir, writeYard, type Yard } from "../src/train/board.ts";
import { carFileName, emptyCar } from "../src/train/cars.ts";
import { departedApp, departedBase, readDeparture } from "../src/train/departure.ts";
import { unusedBoard } from "../src/train/preflight.ts";
import { ago, archiver, cleanStates, DAY, filesOf, liveCodes, MIN, newState, NOW, plantCar, plantTrain, row, sha, step } from "./train-archive-rig.ts";

// What reads a finished train after it left the live folder (docs/specs/2026-12-23-train-archive.md, "Who reads what"): a listing reads live trains only, a lookup by code, car or ticket finds the archived one, and the page shows what it showed.

afterEach(cleanStates);
const A = "2026-11-20-a", B = "2026-11-20-b", C = "2026-11-20-c", one = sha(1), two = sha(2);
const code = (n: number) => `2026-11-${String(1 + Math.floor(n / 26)).padStart(2, "0")}-${String.fromCharCode(97 + (n % 26))}`;
/** One landed train in the archive. */
async function left() {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	assert.equal(await archiver(dir).look(), 1);
	return dir;
}

test("the page's trains, and the cars the auto watch tells as landed, are the same before the first move, at every train of it and after, with more ended trains than the page lists; no reading then opens a finished train's files", async () => {
	const dir = newState();
	for (let i = 0; i < 70; i++) (plantTrain(dir, code(i), [sha(i + 1)], { updated: ago((100 - i) * MIN) }), plantCar(dir, sha(i + 1), { end: i % 2 ? "landed" : "returned", train: code(i), at: ago((100 - i) * MIN) }));
	plantTrain(dir, C, [sha(80)], { steps: [step(1, "merge", "in_progress")] });
	plantCar(dir, sha(80), { train: C });
	const yard: Yard = { v: 1, project: "acme", updated: ago(MIN), writer: { session: "s-integ", pid: 1, started: ago(DAY) }, trains: [{ code: code(69), app: "web", status: "opened", session: "s", cars: [row(sha(70))] }, { code: "2026-11-21-a", app: "web", status: "forming", cars: [row(sha(90))] }] };
	writeYard(dir, yard);
	const look = () => readYards({ stateDir: dir, now: () => NOW, alive: () => false }, { trains: [], mains: new Set(), integrators: new Set(["s-integ"]) })!;
	const landed = () => watchFacts({ bases: [{ id: "wA", label: "Alpha", outside: [], tabs: [{ units: [{ key: "s-integ", name: "integ", role: "main", subs: [] }] }] }], yards: look() } as unknown as Net, { now: NOW, since: NOW - 40 * MIN, notes: [], stalls: [], idleBefore: new Set() }).workspaces[0]!.landed;
	const before = look(), told = landed();
	assert.deepEqual([before.projects[0]!.trains.length, told.length], [64, 5]);
	let moved = 0;
	const same = () => (assert.deepEqual(look(), before, `with ${moved} trains moved`), assert.deepEqual(landed(), told));
	assert.equal(await archiver(dir, { step: (name) => { if (name === "out") same(); }, pause: async () => { moved++; same(); } }).look(), 70);
	assert.equal(moved, 70);
	same();
	for (let i = 0; i < 70; i++) writeFileSync(archivePath(dir, "acme", code(i)), "{");
	assert.deepEqual(look(), before, "from memory");
});

test("the page says there are more trains when finished ones are cut to make room for the open ones, and not before", async () => {
	const dir = newState(), look = () => readYards({ stateDir: dir, now: () => NOW, alive: () => false }, { trains: [], mains: new Set(), integrators: new Set() })!;
	for (let i = 0; i < 60; i++) plantTrain(dir, code(i), []);
	assert.equal(await archiver(dir).look(), 60);
	for (let i = 0; i < 4; i++) plantTrain(dir, `2026-11-20-${"wxyz"[i]}`, [], { steps: [step(1, "merge", "in_progress")] });
	assert.deepEqual([look().projects[0]!.trains.length, look().truncated], [64, undefined]);
	plantTrain(dir, "2026-11-20-v", [], { steps: [step(1, "merge", "in_progress")] });
	assert.deepEqual([look().projects[0]!.trains.length, look().truncated], [64, true]);
	const all = newState(), of = () => readYards({ stateDir: all, now: () => NOW, alive: () => false }, { trains: [], mains: new Set(), integrators: new Set() })!;
	for (let i = 0; i < 65; i++) plantTrain(all, code(i), []);
	assert.equal(await archiver(all).look(), 65);
	assert.deepEqual([of().projects[0]!.trains.length, of().truncated], [64, true], "with no live train at all");
});

test("a listing of the trainboards reads the live trains only, and an archived code cannot be used again", async () => {
	const dir = await left();
	assert.deepEqual(readTrainboards(dir).trains, []);
	assert.equal(unusedBoard(dir, { project: "acme", code: A }), false);
	assert.equal(unusedBoard(dir, { project: "acme", code: B }), true);
});

test("the settings a train departed with are found by its code; the listing of trains with no board reads the live ones only", async () => {
	const dir = await left();
	assert.deepEqual(departedBase(dir, "acme", A, "web"), { base: "develop" });
	assert.equal(departedApp(dir)("acme", A), undefined);
	writeFileSync(archivePath(dir, "acme", A), "{");
	assert.match((readDeparture(dir, "acme", A) as { refusal: string }).refusal, /archive of train 2026-11-20-a cannot be read/, "unknown is a refusal, never the funnel");
});

test("a wait for a finished train is satisfied from the index, and an owner lookup by ticket finds its cars", async () => {
	const dir = await left();
	assert.equal((await waitResolver(dir, [], [], [])(`train:${A}`)).state, "landed");
	const hits = await trainHits({ stateDir: dir, now: NOW }, "T-1", 64, () => {});
	assert.deepEqual(hits.map((h) => [h.train, h.relation, h.head]), [[A, "landed", one]]);
});

test("the reminder of an overdue slip stops for a car that landed on a train that has left; an index that does not read is unknown", async () => {
	const dir = await left(), ask = (session: string) => endedSlip(dir, undefined, session, { app: "web", head: one });
	assert.equal(ask("s-coord"), true);
	assert.equal(ask("s-other"), false);
	rmSync(indexPath(dir, "acme"));
	mkdirSync(indexPath(dir, "acme"));
	assert.equal(ask("s-coord"), null);
});

test("train status lists live trains; a finished one shows with its code or with --state ended, and its cars with train notices --train", async () => {
	const dir = await left(), ask = async (...args: string[]) => {
		const out: string[] = [];
		assert.equal(await run(["train", ...args, "--json"], { out: (t) => out.push(t), err: () => {}, stateDir: dir, train: { now: () => NOW, alive: () => false, load: () => undefined } }), 0);
		return JSON.parse(out.join("")) as { trains: { code: string; state: string }[]; cars: { head: string }[] };
	};
	const codes = async (...args: string[]) => (await ask("status", ...args)).trains.map((t) => [t.code, t.state]);
	assert.deepEqual(await codes(), []);
	assert.deepEqual(await codes("--train", A), [[A, "ended"]]);
	assert.deepEqual(await codes("--train", B), []);
	assert.deepEqual(await codes("--state", "ended"), [[A, "ended"]]);
	assert.deepEqual((await ask("notices", "--train", A)).cars.map((c) => c.head), [one]);
	assert.deepEqual((await ask("notices")).cars, []);
});

test("train status --state ended lists the newest finished trains while they are being moved", async () => {
	const dir = newState(), out: string[] = [];
	for (let i = 0; i < 70; i++) plantTrain(dir, code(i), []);
	let moved = 0;
	assert.equal(await archiver(dir, { skip: () => moved === 3, pause: async () => { moved++; } }).look(), 3);
	assert.equal(await run(["train", "status", "--state", "ended", "--json"], { out: (t) => out.push(t), err: () => {}, stateDir: dir, train: { now: () => NOW, alive: () => false, load: () => undefined } }), 0);
	const said = JSON.parse(out.join("")) as { trains: { code: string }[]; truncated: boolean };
	assert.deepEqual([said.trains.map((t) => t.code).sort(), said.truncated], [Array.from({ length: 64 }, (_, i) => code(i + 6)).sort(), true]);
});

test("train end of a finished train says it has ended, as when it was live", async () => {
	const dir = await left(), err: string[] = [];
	assert.equal(await run(["train", "end", "--project", "acme", "--train", A, "--outcome", "none", "--reason", "r", "--evidence", "e"], { out: () => {}, err: (t) => err.push(t), stateDir: dir, train: { now: () => NOW, alive: () => false } }), 1);
	assert.match(err.join(""), /train 2026-11-20-a has ended already/);
});

// ---- the opener's ledger

const slotAt = (dir: string): Slot => ({ stateDir: dir, dir, herdr: "", primary: true, hash: "0".repeat(16), slot8: "00000000" });
test("the row of a train's open leaves the opener's ledger with the train, is found by its code, and comes back with it", async () => {
	const dir = newState(), slot = slotAt(dir), at = NOW - 3 * DAY;
	const opened = { tab: "t", pane: "p", main: "s-train", sender: "s-integ", train: { project: "acme", code: A }, kept: { base: "develop", heads: [one] } }, entry = { key: "k", sender: "s-integ", outcome: "opened", at, opened } as unknown as LedgerRow;
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	putLedger(slot, "w1", entry, NOW);
	const ledger = join(dir, "tower", "w1", "opened.json"), rows = () => (JSON.parse(readFileSync(ledger, "utf8")) as { entries: LedgerRow[] }).entries;
	const w = archiver(dir, { opens: archivedOpens(slot, () => NOW) });
	await w.look();
	assert.deepEqual(rows(), []);
	assert.equal(trainOpenOf(slot, "acme", A, NOW), undefined);
	assert.deepEqual(archivedOpen(dir, "acme", A), opened);
	w.keep("acme", A)();
	assert.deepEqual(rows(), [entry]);
	assert.deepEqual(trainOpenOf(slot, "acme", A, NOW), opened);
});

test("the opener's ledger is flushed off the main thread when rows leave it, and a row written meanwhile stays", async (t) => {
	const dir = newState(), slot = slotAt(dir), ledger = join(dir, "tower", "w1", "opened.json"), keys = () => (JSON.parse(readFileSync(ledger, "utf8")) as { entries: LedgerRow[] }).entries.map((e) => e.key);
	const entry = (key: string, at: number) => ({ key, sender: "s-integ", outcome: "opened", at, opened: { tab: "t", pane: "p", main: "m", sender: "s-integ", train: { project: "acme", code: B }, kept: { base: "develop", heads: [one], note: "x".repeat(2000) } } }) as unknown as LedgerRow;
	const full = JSON.stringify({ entries: [...Array.from({ length: 577 }, (_, i) => entry(`old-${i}`, NOW - 3 * DAY)), entry("today", NOW - MIN)] }), opens = archivedOpens(slot, () => NOW);
	mkdirSync(dirname(ledger), { recursive: true });
	writeFileSync(ledger, full);
	const flushes = t.mock.method(fs, "fsyncSync");
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	let last = performance.now(), longest = 0, on = true;
	const beat = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (on) setImmediate(beat); };
	beat();
	await opens.prune();
	beat();
	on = false;
	assert.deepEqual([keys(), flushes.mock.callCount()], [["today"], 0]);
	const flushed = performance.now();
	writeDurable(join(dir, "same.json"), { entries: [entry("today", NOW - MIN)] });
	t.diagnostic(`the main thread was held for ${longest.toFixed(1)} ms at most, for a ledger of ${Math.round(full.length / 1024)} KB; one flush of what stays takes ${(performance.now() - flushed).toFixed(1)} ms here`);

	writeFileSync(ledger, full);
	const pruned = opens.prune();
	putLedger(slot, "w1", entry("meanwhile", NOW), NOW);
	await pruned;
	assert.deepEqual([keys(), readdirSync(dirname(ledger))], [["today", "meanwhile"], ["opened.json"]]);
});

test("a train that comes back while the opener's ledger is flushed keeps its row", async () => {
	const dir = newState(), slot = slotAt(dir), ledger = join(dir, "tower", "w1", "opened.json"), T = "2026-11-17-a";
	mkdirSync(dirname(ledger), { recursive: true });
	writeFileSync(ledger, JSON.stringify({ entries: [{ key: "k", sender: "s-integ", outcome: "opened", at: NOW - 3 * DAY, opened: { tab: "t", pane: "p", main: "m", sender: "s-integ", train: { project: "acme", code: T } } }] }));
	const opens = archivedOpens(slot, () => NOW), open = opens.of("acme", T)!, pruned = opens.prune();
	plantTrain(dir, T, []);
	opens.put(open); // the ledger still holds the row, so nothing is written here
	await pruned;
	assert.deepEqual([(JSON.parse(readFileSync(ledger, "utf8")) as { entries: LedgerRow[] }).entries.map((e) => e.key), trainOpenOf(slot, "acme", T, NOW)?.main], [["k"], "m"]);
	rmSync(liveFolder(dir, "acme", T), { recursive: true });
	await opens.prune();
	assert.deepEqual(JSON.parse(readFileSync(ledger, "utf8")), { entries: [] }, "it goes once the train has left again");
});

test("the tier a car rode with is the one its yard row gives while it rides, else the car's own", () => {
	const file = { ...plantCar(newState(), one, { end: "returned", train: A }), effectiveTier: "light" as const }, bare = { ok: true as const, yard: { trains: [{ code: A, app: "web", cars: [{ ...row(one), risk: { tier: "medium" } }] }] } };
	assert.deepEqual(rideTier(() => bare as never, file), { effectiveTier: "medium" });
	assert.deepEqual(rideTier(() => ({ ok: false, reason: "cannot read: ENOENT" }) as never, file), {});
	assert.deepEqual(rideTier(() => bare as never, emptyCar({ project: "acme", app: "web", tickets: [], branch: "b", head: one, coordinator: "c" })), {});
});

// ---- how long it stays

const sweep = (dir: string, now: number, over: object = {}) => sweepTrainboards({ stateDir: dir, now: () => now, alive: () => false, ...over });
test("an archived train goes 30 days after its end, with its ledger file; one a yard lists or an index names by its path stays", async () => {
	const dir = newState();
	for (const c of [A, B, C]) plantTrain(dir, c, []);
	await archiver(dir).look();
	writeYard(dir, { v: 1, project: "acme", updated: ago(MIN), writer: { session: "s", pid: 1, started: ago(DAY) }, trains: [{ code: B, app: "web", status: "opened", session: "s", cars: [] }] });
	mkdirSync(join(dir, "trains", "acme"), { recursive: true });
	writeFileSync(join(dir, "trains", "acme", "web.json"), JSON.stringify({ last: `x/trainboard/acme/${C}/board.json` }));
	assert.deepEqual(sweep(dir, NOW + 29 * DAY).archived, []);
	assert.deepEqual(sweep(dir, NOW + 31 * DAY, { dryRun: true }).archived, [{ project: "acme", code: A }]);
	assert.equal(isArchived(dir, "acme", A), true, "a dry run removes nothing");
	assert.deepEqual(sweep(dir, NOW + 31 * DAY).archived, [{ project: "acme", code: A }]);
	assert.deepEqual([A, B, C].map((c) => isArchived(dir, "acme", c)), [false, true, true]);
	assert.deepEqual([...archiveIndex(dir, "acme").lines.keys()], [B, C]);
});

test("the sweep writes the index again from the archive when a line is lost, and drops a line whose train is gone", async () => {
	const dir = newState();
	for (const c of [A, B]) plantTrain(dir, c, []);
	await archiver(dir).look();
	const lines = readFileSync(indexPath(dir, "acme"), "utf8").split("\n").filter((l) => l && !l.includes(A));
	writeFileSync(indexPath(dir, "acme"), `${lines.join("\n")}\n{"v":1,"co`);
	rmSync(archivePath(dir, "acme", B));
	assert.deepEqual(sweep(dir, NOW).problems, []);
	assert.deepEqual([...archiveIndex(dir, "acme").lines.keys()], [A]);
});

test("a car no train or yard carries goes 30 days after its last state with its notice, never one a board, a yard or a book names", () => {
	const dir = newState(), old = { at: ago(31 * DAY) }, heads = [1, 2, 3, 4, 5, 6].map(sha);
	for (const head of heads) plantCar(dir, head, old);
	plantCar(dir, heads[5]!, { at: ago(29 * DAY) });
	plantTrain(dir, A, [heads[0]!], { steps: [step(1, "merge", "in_progress")] });
	writeYard(dir, { v: 1, project: "acme", updated: ago(MIN), writer: { session: "s", pid: 1, started: ago(DAY) }, trains: [{ code: "2026-11-21-a", app: "web", status: "forming", cars: [row(heads[1]!)] }] });
	carStore(dir).save({ v: 1, cars: [{ project: "acme", key: carFileName("web", heads[2]!) }] } as never);
	const out = sweep(dir, NOW, { named: () => [`acme/${carFileName("web", heads[3]!)}`] });
	assert.equal(out.orphans, 1);
	assert.deepEqual(heads.map((h) => existsSync(join(carsDir(dir, "acme"), carFileName("web", h)))), [true, true, true, true, false, true]);
	assert.equal(existsSync(join(carsDir(dir, "acme"), carFileName("web", heads[4]!).replace(/\.json$/, ".notice.json"))), false);
});

test("no car goes while a saved book, a board or the yard does not read", () => {
	const dir = newState(), name = carFileName("web", one), still = () => existsSync(join(carsDir(dir, "acme"), name));
	plantCar(dir, one, { at: ago(31 * DAY) });
	const loose = () => sweepCars({ stateDir: dir, now: NOW }, readTrainboards(dir).trains);
	const server = join(dir, "servers", "0123456789abcdef");
	carStore(server).save({ v: 1, cars: [] } as never);
	const book = join(server, "carbook", "book.json"), text = readFileSync(book, "utf8");
	writeFileSync(book, "{");
	assert.match(loose().problems.join(), /saved car book/);
	writeFileSync(book, text);
	mkdirSync(join(trainboardDir(dir), "acme", A));
	assert.equal(loose().cars, 0);
	rmSync(join(trainboardDir(dir), "acme", A), { recursive: true });
	writeFileSync(join(trainboardDir(dir), "acme", "yard.json"), "{");
	assert.equal(loose().cars, 0);
	assert.ok(still());
	rmSync(join(trainboardDir(dir), "acme", "yard.json"));
	assert.equal(loose().cars, 1);
	assert.ok(!still());
});

// ---- the way back

test("train archive --off puts every train back as it was and stops the archiving; --on starts it again", async () => {
	const dir = newState(), slot = slotAt(dir), env = { HOME: dir };
	for (const [c, head] of [[A, one], [B, two]] as const) (plantTrain(dir, c, [head]), plantCar(dir, head, { end: "landed", train: c }));
	putLedger(slot, "w1", { key: "k", sender: "s", outcome: "opened", at: NOW - 3 * DAY, opened: { tab: "t", pane: "p", main: "m", sender: "s", train: { project: "acme", code: A } } } as unknown as LedgerRow, NOW);
	const before = filesOf(trainboardDir(dir)), ledger = readFileSync(join(dir, "tower", "w1", "opened.json"), "utf8"), w = archiver(dir, { opens: archivedOpens(slot, () => NOW) });
	assert.equal(await w.look(), 2);
	const ask = async (...args: string[]) => { const out: string[] = []; const exit = await run(["train", "archive", ...args, "--json"], { out: (t) => out.push(t), err: () => {}, stateDir: dir, env }); return { exit, ...JSON.parse(out.join("")) as object }; };
	assert.deepEqual(await ask(), { exit: 0, on: true, trains: 2, projects: [{ project: "acme", trains: 2 }] });
	assert.deepEqual(await ask("--off"), { exit: 0, on: false, back: 2, failed: [] });
	assert.deepEqual(filesOf(trainboardDir(dir)), before);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "tower", "w1", "opened.json"), "utf8")), JSON.parse(ledger));
	assert.equal(await w.look(), 0);
	assert.deepEqual([liveCodes(dir), archiveIndex(dir, "acme").lines.size], [[A, B], 0]);
	assert.deepEqual(await ask("--on"), { exit: 0, on: true, trains: 0, projects: [] });
	assert.equal(await w.look(), 2);
	assert.equal(await run(["train", "archive", "--off", "--on"], { out: () => {}, err: () => {}, stateDir: dir, env }), 2);
});

test("train archive --off names a train it cannot put back, and leaves it", async () => {
	const dir = await left(), out: string[] = [];
	writeFileSync(archivePath(dir, "acme", A), "{");
	assert.equal(await run(["train", "archive", "--off"], { out: (t) => out.push(t), err: () => {}, stateDir: dir, env: { HOME: dir } }), 1);
	assert.match(out.join(""), /not put back: acme 2026-11-20-a/);
	assert.ok(existsSync(archivePath(dir, "acme", A)));
});

import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { BACK_MS, LONGEST_WAIT_MS } from "../src/server/trainarchive.ts";
import { birthOf } from "../src/procs/birth.ts";
import { startOf } from "../src/startof.ts";
import { startMs } from "../src/server/traingate.ts";
import { trainSettled } from "../src/server/trainsettled.ts";
import { archiveIndex, archivePath, indexPath, leavingDir, liveFolder, offMarker, readArchived, readTrain, restoreTrain } from "../src/train/archive.ts";
import { type BoardRead, carsDir, readTrainboards, trainboardDir, writeBoard, writeEnd } from "../src/train/board.ts";
import { carFileName } from "../src/train/cars.ts";
import { writeStack } from "../src/train/stack.ts";
import { ago, archiver, boardOf, cleanStates, filesOf, HOUR, liveCodes, MIN, newState, NOW, plantCar, plantTrain, sha, step, Stopped } from "./train-archive-rig.ts";

// Finished trains leave the live folder (docs/specs/2026-12-23-train-archive.md): when they go, what goes with them, and that a stop at any point leaves each train whole in one place.

afterEach(cleanStates);
const A = "2026-11-20-a", B = "2026-11-20-b", C = "2026-11-20-c";
const one = sha(1), two = sha(2);
const live = (dir: string) => readTrainboards(dir).trains;
const strip = (read: BoardRead | undefined) => read && { ...read, file: "" };

// ---- when a train goes

test("a train whose cars all have an end and whose notices are told leaves at the next look, whole: nothing of it stays live, and the archive reads as the live folder did", async () => {
	const dir = newState();
	plantTrain(dir, A, [one, two]);
	plantCar(dir, one, { end: "landed" });
	plantCar(dir, two, { end: "returned", told: "escalated" });
	const before = filesOf(trainboardDir(dir)), read = live(dir)[0]!, w = archiver(dir);
	assert.equal(await w.look(), 1);
	assert.deepEqual(filesOf(trainboardDir(dir)), {}, "no file of the train is left in the live folder");
	const kept = readArchived(dir, "acme", A);
	assert.ok(kept && "train" in kept);
	const folder = Object.fromEntries(Object.entries(before).filter(([n]) => n.startsWith(`acme/${A}/`)).map(([n, t]) => [n.slice(`acme/${A}/`.length), t]));
	assert.deepEqual(kept.train.files, folder, "byte for byte");
	assert.equal(kept.train.departure, before[`acme/departures/${A}.json`]);
	assert.deepEqual(Object.keys(kept.train.cars).sort(), Object.keys(before).filter((n) => n.startsWith("acme/cars/")).map((n) => n.slice("acme/cars/".length)).sort());
	assert.equal(kept.train.missing, undefined);
	assert.deepEqual(strip(readTrain(dir, "acme", A)), strip(read), "a lookup by code gives the same train");
	assert.deepEqual(w.events(), ["train-archive"]);
	const line = archiveIndex(dir, "acme").lines.get(A)!;
	assert.deepEqual([line.app, line.outcome, line.cars.map((c) => [c.head, c.coordinator, c.state, c.at])], ["web", "landed", [[one, "s-coord", "landed", ago(4 * MIN)], [two, "s-coord", "returned", ago(4 * MIN)]]]);
	assert.equal(existsSync(join(leavingDir(dir, "acme"), A)), false);
	assert.equal(await w.look(), 0, "nothing more to do");
});

for (const [what, plan, words] of [["a car with no end", { }, /car T-1 has no end/], ["a notice that is not delivered", { end: "landed", told: "pending" }, /the landed notice of car T-1 is not delivered/], ["a car with no record", undefined, /car T-1 has no record/]] as const) test(`${what} keeps an ended train live, and an hour after its end it goes all the same with what is missing in the log`, async () => {
	const dir = newState();
	plantTrain(dir, A, [one], { updated: ago(LONGEST_WAIT_MS - MIN) });
	if (plan) plantCar(dir, one, { at: ago(LONGEST_WAIT_MS), ...plan });
	let now = NOW;
	const w = archiver(dir, { at: () => now });
	assert.equal(await w.look(), 0);
	assert.deepEqual([liveCodes(dir), w.logs], [[A], []]);
	now += 2 * MIN;
	assert.equal(await w.look(), 1);
	assert.deepEqual(liveCodes(dir), []);
	const missing = w.logs.find((l) => l.event === "train-archive-missing")!;
	assert.match(String(missing.facts.missing), words);
	const kept = readArchived(dir, "acme", A);
	assert.match((kept as { train: { missing: string[] } }).train.missing.join(), words);
});

test("a train that has not ended never goes, however old", async () => {
	const dir = newState();
	plantTrain(dir, A, [one], { updated: ago(20 * 24 * HOUR), steps: [step(1, "merge", "in_progress")] });
	plantCar(dir, one, { end: "landed" });
	assert.equal(await archiver(dir).look(), 0);
	assert.deepEqual(liveCodes(dir), [A]);
});

test("trainSettled: a car that went on to a train that has not ended is over here; a notice no longer tried is over", () => {
	const file = (state: "received" | "returned", at: string) => ({ v: 1 as const, project: "acme", app: "web", car: { tickets: ["T-1"], branch: "b", head: one }, coordinator: "c", states: [{ state, at, by: { role: "main" as const, name: "i", session: "s" } }] });
	assert.deepEqual(trainSettled([{ ticket: "T-1", life: { file: file("received", ago(MIN)) }, elsewhere: true }], NOW), []);
	assert.deepEqual(trainSettled([{ ticket: "T-1", life: { file: file("returned", ago(MIN)) } }], NOW), ["the returned notice of car T-1 is not delivered"]);
	assert.deepEqual(trainSettled([{ ticket: "T-1", life: { file: file("returned", ago(25 * HOUR)) } }], NOW), []);
	const todos = { car: () => ["its todo has not moved (returned)"], departure: ["its departure todo has not moved"] };
	assert.deepEqual(trainSettled([{ ticket: "T-1", life: { file: file("returned", ago(25 * HOUR)) } }], NOW, todos), ["its departure todo has not moved", "of car T-1, its todo has not moved (returned)"], "a todo that has not moved is part of the end (car settle, 2026-12-23)");
	assert.deepEqual(trainSettled([{ ticket: "T-1", life: { file: file("received", ago(MIN)) }, elsewhere: true }], NOW, { ...todos, departure: [] }), []);
});

test("the server's book decides a car before its file does, and by the life it lived for this train", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	const landed = plantCar(dir, one, { end: "landed" }), open = { ...landed, states: landed.states.slice(0, 1) };
	assert.equal(await archiver(dir, { book: { lifeOn: () => ({ file: open }), viewOf: () => ({ file: open }) } }).look(), 0, "the book holds it open");
	assert.equal(await archiver(dir, { book: { lifeOn: () => undefined, viewOf: () => undefined } }).look(), 1);
});

// ---- the guards

test("guard session: a train whose writer still runs stays, however long ago it ended, and that is logged once", async () => {
	const dir = newState();
	plantTrain(dir, A, [one], { updated: ago(5 * HOUR) });
	plantCar(dir, one, { end: "landed" });
	let runs = true;
	const w = archiver(dir, { alive: () => runs });
	await w.look(); await w.look();
	assert.deepEqual(w.logs.map((l) => [l.event, l.facts.guard]), [["train-archive-held", "session"]]);
	runs = false;
	assert.equal(await w.look(), 1);
});

test("guard session, with the real look at the writer: a clock step after the last board write does not make a running session's train leave", { skip: process.platform === "linux" ? false : "the birth is read on Linux only" }, async () => {
	const dir = newState(), pid = process.pid, wrote = { session: "s-train", pane: "p", pid, started: new Date(startMs(startOf(pid)!) - 30_000).toISOString() };
	plantTrain(dir, A, [one], { writer: { ...wrote, birth: birthOf(pid)! }, updated: ago(5 * HOUR) });
	plantCar(dir, one, { end: "landed" });
	const w = archiver(dir, { alive: undefined });
	assert.equal(await w.look(), 0);
	assert.deepEqual([liveCodes(dir), w.logs.map((l) => l.facts.guard)], [[A], ["session"]]);
	plantTrain(dir, B, [two], { writer: { ...wrote, birth: "another-boot:1" }, updated: ago(5 * HOUR) });
	plantCar(dir, two, { end: "landed" });
	assert.equal(await w.look(), 1, "a pid that another process has now holds nothing");
	assert.deepEqual(liveCodes(dir), [A]);
});

test("guard stack: a base stays while an open train is stacked on it, or while a board or stack of the project does not read", async () => {
	const dir = newState();
	plantTrain(dir, A, [one], { updated: ago(5 * HOUR) });
	plantCar(dir, one, { end: "landed" });
	const top = plantTrain(dir, B, [two], { steps: [step(1, "merge", "in_progress")] });
	writeStack(dir, "acme", B, { v: 1, app: "web", updated: top.updated, round: 1, ready: false, merged: false, red: false, removedUnknown: false, removedHeads: [], stack: { on: A, round: 1, head: sha(7), state: "stacked" } });
	const w = archiver(dir), stack = join(liveFolder(dir, "acme", B), "stack.json");
	assert.equal(await w.look(), 0);
	assert.deepEqual(w.logs.map((l) => l.facts.guard), ["stack"]);
	writeFileSync(stack, "{");
	assert.equal(await w.look(), 0, "it may name any base");
	rmSync(stack);
	writeFileSync(join(liveFolder(dir, "acme", B), "board.json"), "{");
	assert.equal(await w.look(), 0, "a board that does not read");
	writeBoard(dir, top);
	assert.equal(await w.look(), 1);
	assert.deepEqual(liveCodes(dir), [B]);
});

test("guard unreadable: a train with an end.json that does not read, or with something that is not a small regular file, stays whole", async () => {
	const dir = newState();
	plantTrain(dir, A, []); plantTrain(dir, B, []);
	writeFileSync(join(liveFolder(dir, "acme", A), "end.json"), "{");
	symlinkSync("/etc/hosts", join(liveFolder(dir, "acme", B), "notes.json"));
	const w = archiver(dir);
	assert.equal(await w.look(), 0);
	assert.deepEqual(w.logs.map((l) => l.facts.guard), ["unreadable", "unreadable"]);
	assert.deepEqual(liveCodes(dir), [A, B]);
});

test("guard back: a train brought back stays 10 minutes, whichever server brought it back, and goes again after", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	const w = archiver(dir), before = filesOf(trainboardDir(dir));
	await w.look();
	const done = w.keep("acme", A);
	assert.deepEqual(filesOf(trainboardDir(dir)), before, "back byte for byte, with its cars and its departure");
	const board = join(liveFolder(dir, "acme", A), "board.json"), at = (ms: number) => utimesSync(board, new Date(NOW - ms), new Date(NOW - ms));
	at(BACK_MS + MIN);
	assert.equal(await w.look(), 0, "a set under way keeps it");
	done();
	at(MIN);
	assert.equal(await archiver(dir).look(), 0, "another server sees when it came back");
	at(BACK_MS + MIN);
	assert.equal(await w.look(), 1);
	assert.deepEqual(filesOf(trainboardDir(dir)), {});
});

// ---- the move

test("a stop at any step leaves the train whole in one place or in both with the live one winning, and the next server ends the move", async () => {
	for (const at of ["written", "listed", "out", "departure", "cars"] as const) {
		const dir = newState();
		plantTrain(dir, A, [one]);
		plantCar(dir, one, { end: "landed" });
		const read = strip(live(dir)[0]), whole = filesOf(liveFolder(dir, "acme", A)), stopped = archiver(dir, { step: (name) => { if (name === at) throw new Stopped(); } });
		assert.equal(await stopped.look(), 0, at);
		assert.deepEqual(strip(readTrain(dir, "acme", A)), read, `${at}: a lookup finds it as it was`);
		const isLive = liveCodes(dir).length === 1, kept = readArchived(dir, "acme", A);
		assert.equal(isLive, at === "written" || at === "listed", at);
		if (isLive) assert.deepEqual(filesOf(liveFolder(dir, "acme", A)), whole);
		else assert.deepEqual((kept as { train: { files: object } }).train.files, whole);
		const next = archiver(dir);
		await next.look();
		assert.deepEqual([filesOf(trainboardDir(dir)), existsSync(join(leavingDir(dir, "acme"), A)), archiveIndex(dir, "acme").lines.size], [{}, false, 1], at);
		assert.deepEqual(strip(readTrain(dir, "acme", A)), read);
		const again = readArchived(dir, "acme", A) as { train: { files: object; cars: object; departure?: string } };
		assert.deepEqual([again.train.files, Object.keys(again.train.cars).length, typeof again.train.departure], [whole, 2, "string"], at);
	}
});

test("a folder on its way out with no whole archive file comes back live", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	await archiver(dir, { step: (name) => { if (name === "out") throw new Stopped(); } }).look();
	writeFileSync(archivePath(dir, "acme", A), "{");
	const w = archiver(dir, { alive: () => true });
	await w.look();
	assert.deepEqual([liveCodes(dir), w.events()[0]], [[A], "train-archive-undone"]);
});

test("a late word that comes while the train is on its way out takes it back whole", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	const before = filesOf(trainboardDir(dir)), w = archiver(dir, { step: (name) => { if (name === "out") w.keep("acme", A)(); } });
	assert.equal(await w.look(), 0);
	assert.deepEqual([filesOf(trainboardDir(dir)), w.events()], [before, ["train-archive-back"]]);
});

test("a write before the train leaves keeps it for the next look; one that slips in as it leaves is in the archive", async () => {
	const dir = newState(), note = (name: string) => writeFileSync(join(name === "listed" ? liveFolder(dir, "acme", A) : join(leavingDir(dir, "acme"), A), `${name}.json`), "late");
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	assert.equal(await archiver(dir, { step: (name) => { if (name === "listed") note(name); } }).look(), 0);
	assert.deepEqual([liveCodes(dir), existsSync(archivePath(dir, "acme", A))], [[A], false], "the copy of what was before is taken back");
	assert.equal(await archiver(dir, { step: (name) => { if (name === "out") note(name); } }).look(), 1);
	const { train } = readArchived(dir, "acme", A) as { train: { files: Record<string, string> } };
	assert.deepEqual([train.files["listed.json"], train.files["out.json"]], ["late", "late"]);
});

test("a car file a live train or a forming train carries, or that says something new, stays; the archive has its copy", async () => {
	const dir = newState();
	plantTrain(dir, A, [one, two, sha(3)]);
	for (const head of [one, two, sha(3)]) plantCar(dir, head, { end: "returned" });
	plantTrain(dir, B, [one], { steps: [step(1, "merge", "in_progress")] });
	const cars = carsDir(dir, "acme"), third = join(cars, carFileName("web", sha(3)));
	assert.equal(await archiver(dir, { step: (name) => { if (name === "departure") appendFileSync(third, "\n"); } }).look(), 1);
	assert.deepEqual([existsSync(join(cars, carFileName("web", one))), existsSync(join(cars, carFileName("web", two))), existsSync(third)], [true, false, true]);
	assert.equal(Object.keys((readArchived(dir, "acme", A) as { train: { cars: object } }).train.cars).length, 6);
});

test("a car the book still holds open keeps its file when its train goes at the longest wait", async () => {
	const dir = newState();
	plantTrain(dir, A, [one], { updated: ago(2 * HOUR) });
	const open = plantCar(dir, one, { at: ago(2 * HOUR) }), car = join(carsDir(dir, "acme"), carFileName("web", one));
	assert.equal(await archiver(dir, { book: { lifeOn: () => ({ file: open }), viewOf: () => ({ file: open }) } }).look(), 1);
	assert.equal(existsSync(car), true);
});

test("a session that writes its board after the train left makes a live train that wins, and the next move joins the two", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	await archiver(dir).look();
	writeBoard(dir, boardOf(A, [one], { round: 2 }));
	assert.equal((readTrain(dir, "acme", A) as { board: { round: number } }).board.round, 2);
	utimesSync(join(liveFolder(dir, "acme", A), "board.json"), new Date(NOW - HOUR), new Date(NOW - HOUR));
	assert.equal(await archiver(dir).look(), 1);
	const { train } = readArchived(dir, "acme", A) as { train: { files: Record<string, string>; cars: object; departure?: string } };
	assert.deepEqual([JSON.parse(train.files["board.json"]!).round, "step-1.json" in train.files, Object.keys(train.cars).length, typeof train.departure], [2, true, 2, "string"]);
	assert.equal(archiveIndex(dir, "acme").lines.get(A)!.round, 2, "the last line of a code counts");
});

test("restoreTrain writes over nothing live and refuses an archive that does not read", async () => {
	const dir = newState();
	plantTrain(dir, A, [one]);
	plantCar(dir, one, { end: "landed" });
	await archiver(dir).look();
	const car = join(carsDir(dir, "acme"), carFileName("web", one));
	mkdirSync(carsDir(dir, "acme"), { recursive: true });
	writeFileSync(car, "newer");
	restoreTrain(dir, "acme", A);
	assert.equal(readFileSync(car, "utf8"), "newer");
	assert.equal(existsSync(car.replace(/\.json$/, ".notice.json")), false, "a newer car file keeps its own notice");
	assert.equal(restoreTrain(dir, "acme", B), undefined);
	writeFileSync(archivePath(dir, "acme", C), "{");
	assert.throws(() => restoreTrain(dir, "acme", C), /archive of train 2026-11-20-c cannot be read/);
});

test("while the switch is off, or the server says so, nothing moves", async () => {
	const dir = newState();
	plantTrain(dir, A, []);
	assert.equal(await archiver(dir, { skip: () => true }).look(), 0);
	mkdirSync(join(dir, "trainarchive"), { recursive: true });
	writeFileSync(offMarker(dir), "");
	assert.equal(await archiver(dir).look(), 0);
	rmSync(offMarker(dir));
	assert.equal(await archiver(dir).look(), 1);
});

test("a train that train end ended goes too, and its line says so", async () => {
	const dir = newState();
	const board = plantTrain(dir, A, [], { steps: [step(1, "merge", "completed", { outcome: "passed" }), step(2, "land", "pending")] });
	writeEnd(dir, "acme", A, { v: 1, outcome: "none", reason: "lost", evidence: "none merged", by: "cli train end (t)", at: new Date(Date.parse(board.updated) + 1000).toISOString() });
	assert.equal(await archiver(dir).look(), 1);
	const line = archiveIndex(dir, "acme").lines.get(A)!;
	assert.deepEqual([line.by, line.outcome], ["end", "none"]);
});

test("the index: a line a crash cut short does not take the next one with it", async () => {
	const dir = newState();
	plantTrain(dir, A, []);
	await archiver(dir).look();
	appendFileSync(indexPath(dir, "acme"), '{"v":1,"code":"2026-11-2');
	plantTrain(dir, B, []);
	await archiver(dir).look();
	assert.deepEqual([...archiveIndex(dir, "acme").lines.keys()].sort(), [A, B]);
});

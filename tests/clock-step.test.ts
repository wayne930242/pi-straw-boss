import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { claimHeld, forkClaim } from "../src/forkproof.ts";
import { answersLive } from "../src/handover.ts";
import { holderAlive as linkHolderAlive, LinkElection } from "../src/link/election.ts";
import { LinkStore } from "../src/link/store.ts";
import { birthIn, birthOf, bootId } from "../src/procs/birth.ts";
import { sameBegan } from "../src/procs/proc.ts";
import { runs } from "../src/remote.ts";
import { runsAs } from "../src/server/client.ts";
import { holderAlive as serverLockAlive, readLock, slotOf, takeLock as takeServerLock } from "../src/server/record.ts";
import { startMs, writerAlive } from "../src/server/traingate.ts";
import { holderAlive, holderOf, takeLock } from "../src/server/trainlock.ts";
import { beganOf, sameLater, sameNow, startOf } from "../src/startof.ts";
import { type Board, readBoard, readYard, validateBoard, writeBoard, writeYard } from "../src/train/board.ts";
import { lives, requestOf } from "../src/trust/files.ts";
import { digestOf } from "../src/trust/found.ts";

// The wall clock of a Linux computer is corrected while a process runs (WSL2: every minute or so), and `ps` then gives a live process another start time text. A record of it (a lock, server.json, a claim) was written before
// that step. Its birth, which /proc tells, did not move: the process is still the one the record names. A pid whose birth differs is another process, even with the same text.

const WAS = "Fri Dec 25 11:52:22 2026", NOW = "Fri Dec 25 11:52:56 2026", BIRTH = "boot:93", OTHER = "boot:4711";
const pid = process.pid, linux = { skip: process.platform === "linux" ? false : "the birth is read on Linux only" };
/** The process as the machine tells it after the step. */
const stepped = { startOf: () => NOW, birthOf: () => BIRTH };
/** Another process under the pid, with the text the record has. */
const reused = { startOf: () => WAS, birthOf: () => OTHER };
/** A record of an older version, and one of this. */
const old = { pid, started: WAS }, rec = { ...old, birth: BIRTH };
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "psb-step-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("sameNow: the birth decides where the record has one and /proc answers, else the start time text; nothing to compare is no answer", async () => {
	const cases: [string, Parameters<typeof sameNow>[0], Parameters<typeof sameNow>[1], boolean | undefined][] = [
		["stepped", rec, stepped, true], ["reused, same text", rec, reused, false],
		["a record of an older version, before a step", old, { ...stepped, startOf: () => WAS }, true], ["and after one", old, stepped, false],
		["a birth that cannot be read now", rec, { startOf: () => WAS, birthOf: () => undefined }, true], ["with another text", rec, { startOf: () => NOW, birthOf: () => undefined }, false],
		["a birth and no text", { pid, birth: BIRTH }, stepped, true], ["gone", rec, { startOf: () => undefined, birthOf: () => undefined }, undefined], ["neither", { pid }, stepped, undefined],
		["another boot", rec, { startOf: () => WAS, birthOf: () => "other:93" }, false],
	];
	for (const [name, r, d, want] of cases) {
		assert.equal(sameNow(r, d), want, name);
		assert.equal(await sameLater(r, { startedLater: async (n) => d!.startOf!(n), birthOf: d!.birthOf }), want, `${name}, later`);
	}
	assert.equal(sameNow(rec, { startOf: () => WAS }), true, "a start time reader alone: no birth of the real process with that number mixes in");
	assert.equal(sameNow(rec, { birthOf: () => BIRTH, startOf: () => assert.fail("no ps when the birth decides") }), true);
	assert.equal(sameBegan({ birth: BIRTH }, { started: WAS }), undefined);
});

test("birthOf reads /proc: this process's own does not change, a pid that is gone has none, and a program name with parentheses is passed over", linux, () => {
	assert.match(birthOf(pid)!, /^[0-9a-f-]{36}:\d+$/);
	assert.equal(birthOf(pid), birthOf(pid));
	assert.deepEqual([birthOf(-1), birthOf(0), birthOf(2 ** 22 + 1), birthOf(Number.NaN)], [undefined, undefined, undefined, undefined]);
	assert.equal(birthIn("b", 7, () => `7 (a) b (c) S ${Array.from({ length: 18 }, (_, i) => i).join(" ")} 182350 5 6`), "b:182350");
	assert.equal(bootId(() => { throw new Error("ENOENT"); }), undefined);
	assert.deepEqual(beganOf(pid), { started: startOf(pid), birth: birthOf(pid) });
	assert.deepEqual(beganOf(pid, { startOf: () => WAS }), { started: WAS });
});

test("a train lock and its marker outlast a step; a reused pid loses the lock, and an old body is judged by its text", () => {
	assert.deepEqual([holderAlive(rec, stepped), holderAlive(rec, reused), holderAlive(old, stepped), holderAlive(old, { startOf: () => WAS })], [true, false, false, true]);
	const mine = takeLock(dir, "heavy", { train: "t", step: 1 }, { startOf: () => WAS, birthOf: () => BIRTH });
	assert.ok(mine.ok);
	assert.deepEqual([mine.holder.started, mine.holder.birth], [WAS, BIRTH], "the text stays as it was, for an older version");
	assert.equal(holderOf(dir, "heavy", stepped)?.train, "t");
	const second = takeLock(dir, "heavy", { train: "u", step: 2 }, stepped);
	assert.deepEqual([second.ok, second.ok ? "" : second.why], [false, "held"]);
	writeFileSync(join(dir, "dead.lock"), JSON.stringify({ train: "t", step: 1, pid: 2 ** 22 + 1, since: new Date().toISOString() }));
	writeFileSync(join(dir, "dead.lock.looking.1"), JSON.stringify({ pid, started: WAS, birth: BIRTH }));
	const third = takeLock(dir, "dead", { train: "u", step: 2 }, stepped);
	assert.deepEqual([third.ok, third.ok ? "" : third.why], [false, "looking"], "a live looker keeps its marker");
	let marker: { started?: string; birth?: string } | undefined;
	const beforeReplace = () => void (marker = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((n) => /^dead\.lock\.looking\.\d+$/.test(n))!), "utf8")));
	rmSync(join(dir, "dead.lock.looking.1"));
	assert.ok(takeLock(dir, "dead", { train: "u", step: 2 }, { startOf: () => WAS, birthOf: () => BIRTH, beforeReplace }).ok);
	assert.deepEqual([marker?.started, marker?.birth], [WAS, BIRTH], "its own marker says both");
	assert.ok(takeLock(dir, "heavy", { train: "u", step: 2 }, reused).ok, "the pid is another process's");
});

test("server.lock outlasts a step, and is taken over from a reused pid", async () => {
	assert.deepEqual([serverLockAlive({ ...rec, by: "x", since: "" }, stepped), serverLockAlive({ ...rec, by: "x", since: "" }, reused), serverLockAlive({ ...old, by: "x", since: "" }, stepped)], [true, false, false]);
	const slot = slotOf(dir, { HOME: dir, HERDR_SOCKET_PATH: join(dir, "h.sock") });
	const lock = await takeServerLock(slot, "a", { startOf: () => WAS, birthOf: () => BIRTH, self: { pid, started: async () => WAS } });
	assert.deepEqual([readLock(slot)?.started, readLock(slot)?.birth], [WAS, BIRTH]);
	await assert.rejects(takeServerLock(slot, "b", { ...stepped, self: { pid, started: async () => NOW } }), /under way \(a/);
	(await takeServerLock(slot, "c", { ...reused, self: { pid, started: async () => WAS } })).release();
	lock.release();
});

test("server.json names a server that still runs after a step", () => {
	const alive = () => true;
	assert.deepEqual([runsAs({ alive, ...stepped }, rec), runsAs({ alive, ...reused }, rec), runsAs({ alive, ...stepped }, old), runsAs({ alive: () => false, ...stepped }, rec)], [true, false, false, false]);
});

test("the link holder keeps its record after a step, and the record carries the birth beside the start time", async () => {
	const holder = { session: "s", version: "1.0.0", tower: true, since: 1, ...rec };
	const up = (d: { startOf: () => string; birthOf: () => string }) => linkHolderAlive(() => true, d.startOf, undefined, d.birthOf);
	assert.deepEqual([up(stepped)(holder), up(reused)(holder), up(stepped)({ ...holder, birth: undefined })], [true, false, false]);
	const store = new LinkStore(join(dir, "link"));
	store.ensure();
	const election = new LinkElection({ store, self: () => ({ session: "s", version: "1.0.0", tower: true, ...rec }), onGain: () => {}, onLose: () => {} });
	assert.equal(await election.tick(), "holder");
	assert.deepEqual([store.readHolder()?.started, store.readHolder()?.birth], [WAS, BIRTH]);
});

test("a holder.lock past its age stays its owner's after a step", async () => {
	const link = join(dir, "link"), over = (d: { startOf: () => string; birthOf: () => string }) => new LinkStore(link, { alive: () => true, start: d.startOf, birth: d.birthOf, staleMs: 0 });
	const store = over({ startOf: () => WAS, birthOf: () => BIRTH });
	await store.withLock(async () => {
		const body = JSON.parse(readFileSync(join(link, "holder.lock"), "utf8"));
		assert.deepEqual([body.started, body.birth], [WAS, BIRTH]);
		await new Promise((done) => setTimeout(done, 5));
		await assert.rejects(over(stepped).withLock(() => {}, 60), /lock/i);
	});
	mkdirSync(link, { recursive: true });
	writeFileSync(join(link, "holder.lock"), JSON.stringify({ ...rec, token: "x", t: 1 }));
	await new Promise((done) => setTimeout(done, 5));
	await over(reused).withLock(() => {}, 1000);
});

test("remote.json, a trust request and a fork's claim keep their process after a step", linux, async () => {
	const birth = birthOf(pid)!, mine = { pid, started: WAS, birth };
	assert.deepEqual([runs(rec, 0, stepped.startOf, stepped.birthOf), runs(rec, 0, reused.startOf, reused.birthOf), runs(old, 0, stepped.startOf, stepped.birthOf)], [true, false, false]);
	assert.equal(runs(mine, 0), true);
	const id = "3f2a1b9c-0000-4000-8000-000000000000", found: never[] = [];
	const request = requestOf({ version: 1, id, ...mine, herdr: "h", pane: "p", role: "none", cwd: dir, at: 1, found, digest: digestOf(dir, found) }, id);
	assert.equal(request?.birth, birth);
	assert.equal(lives(request!, 0), true);
	assert.equal(requestOf({ ...request, birth: "x".repeat(65) }, id), undefined);
	const claim = await forkClaim();
	assert.equal(claim.birth, birth);
	assert.deepEqual([claimHeld({ ...claim, started: WAS }), claimHeld({ ...claim, birth: OTHER })], [true, false]);
});

test("gui.json: a server whose start time text stepped still gets its page asked, a reused pid gets nothing", async () => {
	const { createServer } = await import("node:http");
	let asked = 0;
	const server = createServer((_, res) => (asked++, res.end("ok")));
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	try {
		const gui = { ...rec, port: (server.address() as { port: number }).port, token: "t", owner: "o" };
		assert.equal(await answersLive(gui, { later: async () => NOW, birthOf: () => BIRTH }), true);
		assert.equal(await answersLive(gui, { later: async () => WAS, birthOf: () => OTHER }), false);
		assert.equal(asked, 1);
	} finally {
		await new Promise((done) => server.close(done));
	}
});

test("a train's writer outlives any number of steps; one that says no birth is judged by its time, as before", () => {
	const writer = { session: "s", pid, started: new Date(startMs(WAS)).toISOString() };
	assert.deepEqual([writerAlive({ ...writer, birth: BIRTH }, stepped.startOf, stepped.birthOf), writerAlive({ ...writer, birth: BIRTH }, reused.startOf, reused.birthOf)], [true, false]);
	assert.deepEqual([writerAlive(writer, stepped.startOf, stepped.birthOf), writerAlive(writer, reused.startOf, reused.birthOf)], [false, true]);
});

test("the birth of a board's and a yard's writer lies beside the file, which keeps the schema every version reads", linux, () => {
	const at = "2026-12-25T12:00:00.000Z", birth = birthOf(pid)!, writer = { session: "s", pid, started: new Date(startMs(WAS)).toISOString(), birth };
	const board: Board = { v: 1, project: "acme", app: "web", code: "2026-12-25-a", writer, updated: at, round: 1, cars: [], steps: [] };
	const file = writeBoard(dir, board), raw = () => JSON.parse(readFileSync(file, "utf8"));
	assert.deepEqual([validateBoard(raw()), Object.keys(raw().writer)], [[], ["session", "pid", "started"]], "a version that knows no birth reads it");
	const read = readBoard(file);
	assert.ok(read.ok);
	assert.deepEqual(read.board, board);
	assert.equal(writerAlive(read.board.writer), true, "its start time text is of another day; the birth is this process's");
	writeBoard(dir, { ...read.board, updated: "2026-12-25T12:01:00.000Z" }); // `train clear` writes back a board it read
	assert.deepEqual(Object.keys(raw().writer), ["session", "pid", "started"]);
	writeBoard(dir, { ...board, writer: { ...writer, session: "other", birth: undefined } });
	const other = readBoard(file);
	assert.equal(other.ok && other.board.writer.birth, undefined, "a writer of an older version is not given the birth of the one before");
	const yard = readYard(writeYard(dir, { v: 1, project: "acme", writer, updated: at, trains: [] }));
	assert.equal(yard.ok && yard.yard.writer.birth, birth);
});

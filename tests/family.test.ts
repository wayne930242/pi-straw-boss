import assert from "node:assert/strict";
import { test } from "node:test";
import { type FamilyDeps, type FamilySignal, familyOf, innerFirst, openFamily } from "../src/procs/family.ts";
import type { Proc } from "../src/procs/proc.ts";
import { fakeClock } from "./fake-clock.ts";

// What belongs to a program, and its end, on a process table of this test's own: no process starts and no signal goes out. The real ones are in tests/turncli.test.ts.

const row = (pid: number, ppid: number, pgid: number, over: Partial<Proc> = {}): Proc => ({ pid, ppid, pgid, uid: 501, started: `start ${pid}`, cpu: 0, comm: "x", zombie: false, ...over });
const pids = (rows: readonly Proc[]) => rows.map((p) => p.pid).sort((a, b) => a - b);
const known = (...list: number[]) => new Map(list.map((pid) => [pid, { started: `start ${pid}` }]));

test("a program's processes: what the parent links show, what was seen before and stands under another parent now, and what stands in a group with one of them", () => {
	const table = [row(1, 0, 1), row(50, 1, 50), row(100, 50, 100), row(101, 100, 101), row(102, 101, 101), row(103, 1, 101), row(104, 103, 104), row(200, 1, 200), row(201, 200, 200)];
	assert.deepEqual(pids(familyOf(table, known(100), new Set())), [100, 101, 102, 103, 104], "103 lost its parent, stands in 101's group, and started 104");
	assert.deepEqual(pids(familyOf(table.filter((p) => p.pid !== 100 && p.pid !== 101), known(100, 101, 104), new Set())), [104], "what was seen stays known by its own pid");
	assert.deepEqual(pids(familyOf(table.filter((p) => ![100, 101].includes(p.pid)), new Map(), new Set([101]))), [102, 103, 104], "a group of the look before, whose leader ended");
});

test("a pid given out again is nobody of the program's: neither the process nor its group, as a known one or as a known group", () => {
	const reused = [row(1, 0, 1), row(101, 1, 101, { started: "later" }), row(102, 101, 101)];
	assert.deepEqual(familyOf(reused, known(100, 101), new Set([100, 101])), []);
	assert.deepEqual(pids(familyOf([...reused, row(100, 50, 100)], known(100, 101), new Set([100, 101]))), [100]);
});

/** A computer of a few processes: `on` runs at each signal, before it takes effect. */
function world(rows: Proc[], over: Partial<FamilyDeps> = {}, on: (signal: FamilySignal, pgid: number, w: { rows: Proc[] }) => void = () => {}) {
	const clock = fakeClock(0), w = { rows, clock, sent: [] as string[], looks: 0, held: true };
	const family = openFamily({
		pid: 100, started: "start 100", held: () => w.held && w.rows.some((p) => p.pid === 100), now: clock.now, sleep: clock.sleep, read: async () => (w.looks++, [...w.rows]), answers: (g) => w.rows.some((p) => p.pgid === g),
		send(target, signal) { w.sent.push(`${signal} ${-target}`); on(signal, -target, w); if (signal === "SIGKILL") w.rows = w.rows.filter((p) => p.pgid !== -target); }, ...over,
	});
	return { ...w, get rows() { return w.rows; }, set rows(r) { w.rows = r; }, get looks() { return w.looks; }, get held() { return w.held; }, set held(v: boolean) { w.held = v; }, family };
}

test("a child started between the look and the signal, in a group of its own, is stopped before anything gets SIGTERM", async () => {
	const w = world([row(100, 50, 100)], {}, (signal, pgid, at) => {
		if (signal === "SIGSTOP" && pgid === 100) at.rows = [...at.rows, row(110, 100, 110)]; // started as the signal was on its way
		if (signal === "SIGSTOP" && pgid === 110) at.rows = [...at.rows, row(120, 110, 120)];
		if (signal === "SIGCONT") at.rows = at.rows.filter((p) => p.pgid !== pgid); // SIGTERM ends it once it runs again
	});
	assert.equal(await w.family.end(4000), true);
	assert.deepEqual(w.sent, ["SIGSTOP 100", "SIGSTOP 110", "SIGSTOP 120", "SIGTERM 120", "SIGCONT 120", "SIGTERM 110", "SIGCONT 110", "SIGTERM 100", "SIGCONT 100"], "an inner group runs again before the one it was started from ends: a stopped group that loses its last parent gets SIGHUP");
});

test("the groups stand inner ones first, whatever the order of the table, and two that started each other end the walk", () => {
	assert.deepEqual(innerFirst([row(5, 9, 5), row(100, 50, 100), row(9, 100, 9), row(101, 100, 100)]), [5, 9, 100]);
	assert.deepEqual(innerFirst([row(100, 50, 100), row(110, 100, 110), row(111, 110, 100)]).sort(), [100, 110]);
});

test("what ignores SIGTERM, and what a SIGTERM handler started in a group of its own, gets SIGKILL after the grace", async () => {
	const w = world([row(100, 50, 100), row(110, 100, 110)], {}, (signal, pgid, at) => {
		if (signal === "SIGCONT" && pgid === 100) at.rows = [row(110, 1, 110), row(130, 110, 130)];
	});
	await w.family.look();
	assert.equal(await w.family.end(4000), true);
	assert.deepEqual(w.sent.slice(-2), ["SIGKILL 130", "SIGKILL 110"]);
	assert.ok(w.clock.now() >= 4000 && w.clock.now() < 4600, `${w.clock.now()} ms`);
});

test("one seen under its parent is still ended when it stands under pid 1; the number of a group that ended and was given out again gets no signal", async () => {
	const w = world([row(100, 50, 100), row(110, 100, 110), row(120, 100, 120)]);
	await w.family.look();
	assert.deepEqual(w.family.groups(), [{ pid: 110, started: "start 110" }, { pid: 120, started: "start 120" }]);
	w.held = false;
	w.rows = [row(110, 1, 110), row(120, 1, 120, { started: "another's" }), row(121, 120, 120)];
	assert.equal(await w.family.gone(300), false);
	assert.deepEqual(w.family.groups(), [{ pid: 110, started: "start 110" }]);
	assert.equal(await w.family.end(1000), true);
	assert.deepEqual([...new Set(w.sent.map((s) => s.split(" ")[1]))], ["110"]);
	assert.deepEqual(pids(w.rows), [120, 121]);
});

test("after a stand-still, a group whose leader ended and in which nobody is known counts as running and gets no signal", async () => {
	const w = world([row(100, 50, 100), row(110, 100, 110)]);
	await w.family.look();
	w.held = false;
	w.clock.advance(10 * 60_000);
	w.rows = [row(115, 1, 110)];
	assert.equal(await w.family.end(500), false);
	assert.deepEqual([w.sent, w.family.groups()], [[], [{ pid: 110 }]]);
	w.rows = [];
	assert.equal(await w.family.gone(100), true);
});

test("without a process table only the program's own group is signalled, and it is gone once it answers no signal", async () => {
	const w = world([row(100, 50, 100)], { read: async () => { throw new Error("no ps"); } });
	assert.equal(await w.family.end(300), true);
	assert.deepEqual([w.sent, w.family.known()], [["SIGTERM 100", "SIGCONT 100", "SIGKILL 100"], [{ pid: 100, started: "start 100" }]]);
});

/** A program that ended and whose number leads a stranger's group by now, with a server of the program's in group 110; `ps` works till `broken`. */
async function reused(on?: Parameters<typeof world>[2]) {
	const state = { broken: false }, w: ReturnType<typeof world> = world([row(100, 50, 100), row(110, 100, 110)], { read: async () => { if (state.broken) throw new Error("no ps"); return [...w.rows]; } }, on);
	await w.family.look();
	w.held = false;
	w.rows = [row(110, 1, 110), row(100, 1, 100, { started: "a stranger's" })];
	assert.equal(await w.family.look(), true);
	return { w, state };
}

test("when ps fails, the groups of the last good look are signalled, never the number the program had (review 2, F002)", async () => {
	const { w, state } = await reused();
	state.broken = true;
	assert.equal(await w.family.end(300), true);
	assert.deepEqual(w.sent, ["SIGTERM 110", "SIGCONT 110", "SIGKILL 110"]);
});

test("past the age limit of the last good look only the program's own number is signalled, and only while the child is still held (review 2, F002)", async () => {
	for (const held of [true, false]) {
		const state = { broken: false }, w: ReturnType<typeof world> = world([row(100, 50, 100), row(110, 100, 110)], { held: () => held, read: async () => { if (state.broken) throw new Error("no ps"); return [...w.rows]; } });
		await w.family.look();
		state.broken = true;
		w.clock.advance(61_000);
		await w.family.end(300);
		assert.deepEqual(w.sent, held ? ["SIGTERM 100", "SIGCONT 100", "SIGKILL 100"] : [], `held: ${held}`);
		assert.deepEqual(w.family.known().map((p) => p.pid), held ? [100, 110] : [110], "the guard is told that the program's number proves nothing");
	}
});

test("a look that fails inside the freeze leaves no group stopped: each one stopped gets SIGTERM and SIGCONT, after a stand-still too (review 2, F002)", async () => {
	for (const still of [0, 120_000]) {
		const { w, state } = await reused((signal, _pgid, at) => { if (signal === "SIGSTOP") (state.broken = true, (at as ReturnType<typeof world>).clock.advance(still)); if (signal === "SIGCONT") at.rows = at.rows.filter((p) => p.pgid !== 110); });
		assert.equal(await w.family.end(300), true);
		assert.deepEqual(w.sent, ["SIGSTOP 110", "SIGTERM 110", "SIGCONT 110"], `${still} ms`);
	}
});

test("no signal goes to group 1 or to the group this process is in, whatever the table says (review 2, F008)", async () => {
	const w = world([row(100, 50, 100), row(110, 100, 1), row(120, 100, 140), row(130, 100, 130), row(process.pid, 50, 140)]);
	assert.equal(await w.family.end(300), false);
	assert.deepEqual([...new Set(w.sent.map((s) => s.split(" ")[1]))].sort(), ["100", "130"]);
});

test("what is left after the program's end: a group in the program's session is waited for, one in a session of its own is not, nor what that one started, also once its leader ended", async () => {
	const w = world([row(100, 50, 100, { session: true }), row(101, 100, 100, { comm: "/bin/sleep" }), row(110, 100, 110, { session: true, comm: "node" }), row(111, 110, 111), row(120, 100, 120)]);
	await w.family.look();
	w.held = false;
	w.rows = w.rows.filter((p) => p.pid !== 100 && p.pid !== 110).map((p) => ({ ...p, ppid: 1 })).concat(row(112, 111, 110));
	await w.family.look();
	assert.deepEqual(w.family.left(), [{ pid: 101, program: "sleep" }, { pid: 111, program: "x", apart: true }, { pid: 112, program: "x", apart: true }, { pid: 120, program: "x" }]);
	assert.deepEqual(w.family.groups("near").map((g) => g.pid), [120]);
	assert.equal(await w.family.quiet(300), false);
	w.rows = w.rows.filter((p) => p.pid === 111 || p.pid === 112);
	assert.equal(await w.family.quiet(300), true);
	assert.deepEqual([await w.family.gone(300), w.sent], [false, []]);
});

test("a zombie nobody reaps does not run, and a program whose start time could not be read is known while it is this process's child", async () => {
	const w = world([row(100, 50, 100, { zombie: true }), row(110, 100, 110)], { started: undefined });
	await w.family.look();
	assert.deepEqual(w.family.known(), [{ pid: 100, started: "start 100" }, { pid: 110, started: "start 110" }]);
	w.rows = [row(100, 50, 100, { zombie: true })];
	assert.equal(await w.family.gone(300), true);
});

test("a wait is measured by a clock that never steps back: the computer's clock set back an hour does not lengthen it (review 3, F004)", async (t) => {
	const w = world([row(100, 50, 100), row(110, 100, 110)]), slept: number[] = [];
	let hour = 0;
	t.mock.method(Date, "now", () => 1e12 - hour++ * 3600_000);
	const family = openFamily({ pid: 100, started: "start 100", held: () => true, read: async () => [...w.rows], answers: () => true, sleep: async (ms) => { assert.ok(slept.push(ms) < 100, "it still waits"); await new Promise((done) => setTimeout(done, ms)); } });
	assert.equal(await family.quiet(200), false);
	assert.ok(slept.length >= 2);
});

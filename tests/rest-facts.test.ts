import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { computeJitter, cronToNextFire, isValidCronExpression } from "../node_modules/pi-loop-monitor/dist/loop-parse.js";
import { PAUSE_EVENT } from "../src/capacity.ts";
import { delayOf, loopsOf, nextCron } from "../src/loopnext.ts";
import type { Bus } from "../src/owners.ts";
import { trackRest } from "../src/restfacts.ts";
import { HELD_EVENT } from "../src/snooze.ts";

// File and dynamic cases checked against pi-todo-monitor 0.2.0 (runtime/scope.ts, types.ts, index.ts and scheduler.ts).
// CI has pi-loop-monitor for the shared cron and jitter functions.

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const NOW = new Date(2026, 11, 25, 14, 20, 30).getTime(), MIN = 60_000;

test("the next minute of a cron is the package's own, weekdays, months and steps included", () => {
	for (const cron of ["*/5 * * * *", "0 9 * * 1-5", "30 8 28 12 *", "0 10 9 1 *", "15,45 0-6/2 * * 0,6", "* * * * *", "0 0 1 * *", "59 23 31 12 *", "7 3 * 2 1"]) for (const from of [NOW, NOW + 29 * MIN, new Date(2027, 1, 28, 23, 59, 59).getTime()]) {
		assert.ok(isValidCronExpression(cron), cron);
		assert.equal(nextCron(cron, from), cronToNextFire(cron, new Date(from)).getTime(), `${cron} from ${new Date(from).toISOString()}`);
	}
	for (const bad of ["", "* * * *", "61 * * * *", "a * * * *", "*/0 * * * *", "0 0 31 2 *"]) assert.equal(nextCron(bad, NOW), undefined, bad);
});

test("the delay of a loop is the package's own", () => {
	for (const id of ["1", "42", "loop-abc", "9f8e7d6c"]) for (const [cron, minutes] of [["*/5 * * * *", 5], ["*/45 * * * *", 45], ["0 9 * * *", 30]] as const) for (const recurring of [true, false]) assert.equal(delayOf(id, recurring, cron), computeJitter(id, recurring, minutes), `${id} ${cron} ${recurring}`);
});

const loop = (over: Record<string, unknown> = {}) => ({ id: "1", status: "active", recurring: false, createdAt: NOW - MIN, expiresAt: NOW + 864e5 * 7, trigger: { type: "cron", schedule: "0 15 * * *" }, ...over });
test("the loops of a file: the first one to fire; paused, over, spent, or due only after its end wakes nobody", () => {
	const at = new Date(2026, 11, 25, 15).getTime() + delayOf("1", false, "0 15 * * *");
	assert.deepEqual(loopsOf({ loops: [loop()] }, NOW), { n: 1, at });
	for (const [name, over] of [["paused", { status: "paused" }], ["over", { expiresAt: NOW }], ["spent", { maxFires: 2, fireCount: 2 }], ["ends first", { expiresAt: at - 1 }]] as const) assert.deepEqual(loopsOf({ loops: [loop(over)] }, NOW), { n: 0 }, name);
	assert.deepEqual(loopsOf({ loops: [loop({ trigger: { type: "event", source: "monitor:done" } })] }, NOW), { n: 1 }, "an event has no time, and still wakes it");
	assert.deepEqual(loopsOf({ loops: [loop({ trigger: { type: "hybrid", cron: "0 15 * * *", event: {} } }), loop({ id: "2", trigger: { type: "dynamic" }, dynamic: { nextWakeAt: NOW + MIN } })] }, NOW), { n: 2, at: NOW + MIN });
	assert.deepEqual(loopsOf({ loops: [loop({ trigger: { type: "cron", schedule: "nonsense" } })] }, NOW), { n: 1 }, "a time that cannot be told is no time, and the loop counts");
	assert.equal(loopsOf({}, NOW), undefined);
});

test("a fired dynamic loop awaiting an update is not armed", () => {
	const dynamic = loop({ trigger: { type: "dynamic" }, dynamic: { awaitingUpdate: true } });
	assert.deepEqual(loopsOf({ loops: [dynamic] }, NOW), { n: 0 });
});

test("an unfamiliar loop status makes the reading unknown", () => {
	for (const status of [undefined, "scheduled", null]) assert.equal(loopsOf({ loops: [loop(), loop({ status })] }, NOW), undefined);
});

test("until releases a named wait too, at the deadline, without a todo edit", () => {
	const { s, rest } = tracked({ tasks: [{ id: 1, subject: "Docs", status: "pending", metadata: { waitsOn: "review", until: new Date(NOW + MIN).toISOString() } }] });
	assert.equal(rest.wire().todo?.free, 0);
	s.now += MIN; rest.look();
	assert.deepEqual(rest.wire().todo, { open: 1, free: 1 });
});

function tracked({ loops = [] as unknown[], tasks = [{ id: 1, subject: "Refund page", status: "pending" }] as unknown[] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "psb-rest-"));
	dirs.push(dir);
	const handlers = new Map<string, ((d: unknown) => void)[]>(), bus = { on: (ch: string, h: (d: unknown) => void) => (handlers.set(ch, [...(handlers.get(ch) ?? []), h]), () => {}), emit: (ch: string, d: unknown) => handlers.get(ch)?.forEach((h) => h(d)) } as unknown as Bus;
	const s = { now: NOW, idle: true, gone: false, kids: 0, reads: 0, snapshot: { tasks, nextId: 9 } as unknown, session: "S1" as string | undefined };
	const file = (list: unknown[] | string, id = "S1") => writeFileSync(join(dir, `loops-${id}.json`), typeof list === "string" ? list : JSON.stringify({ loops: list }));
	file(loops);
	const rest = trackRest(bus, { loopsDir: dir, session: () => s.session, branch: () => (s.reads++, [{ type: "message", timestamp: new Date(NOW - 7 * MIN).toISOString() }, { type: "custom" }]), snapshot: () => s.snapshot, idle: () => s.idle, kids: () => s.kids, gone: () => s.gone, now: () => s.now });
	rest.start();
	rest.look();
	return { s, bus, rest, file };
}

test("the end of the last turn is its own time: read from the branch at the start, set when the run settles, moved by nothing else", () => {
	const { s, rest, bus } = tracked();
	assert.equal(rest.wire().end, NOW - 7 * MIN, "a session that starts at rest");
	rest.began();
	assert.deepEqual([rest.wire().turn, rest.wire().end], [true, NOW - 7 * MIN]);
	s.now += MIN;
	rest.settled();
	assert.deepEqual([rest.wire().turn, rest.wire().end], [undefined, NOW + MIN]);
	assert.equal(rest.look(), true, "told to the server");
	s.now += MIN;
	bus.emit("monitor:started", { monitorId: "1", description: "CI" });
	assert.equal(rest.look(), false, "nothing to send");
	assert.equal(rest.wire().end, NOW + MIN, "a monitor that starts does not move it");
});

test("a turn whose end pi never told is over at the second look at rest", () => {
	const { s, rest } = tracked();
	rest.began();
	s.idle = false;
	rest.look(), rest.look();
	assert.equal(rest.wire().turn, true);
	s.idle = true;
	rest.look();
	assert.equal(rest.wire().turn, true, "one look may fall before the turn begins");
	rest.look();
	assert.equal(rest.wire().turn, undefined);
});

test("the loop file is found by pi's own session id, read when it changed or its time passed; one that does not read is not known", () => {
	const { s, rest, file } = tracked({ loops: [loop()] }), at = rest.wire().loops!.at!;
	assert.ok(at > NOW);
	s.now = at + 1;
	rest.look();
	assert.ok((rest.wire().loops?.at ?? Infinity) > at, "the next time after the one that passed, or none");
	file("{ half");
	assert.equal(rest.look(), true);
	assert.equal(rest.wire().loops, undefined);
	file([]);
	rest.look();
	assert.deepEqual(rest.wire().loops, { n: 0 });
	s.session = "nobody";
	rest.look();
	assert.deepEqual(rest.wire().loops, { n: 0 }, "a session without a file has no loop");
	s.session = undefined;
	rest.look();
	assert.equal(rest.wire().loops, undefined, "a session without an id is not known");
});

test("the todos in short: read again when told or when a time passes, not at each look", () => {
	const { s, rest } = tracked({ tasks: [{ id: 1, subject: "Refund page", status: "pending", metadata: { until: new Date(NOW + 2 * MIN).toISOString() } }, { id: 2, subject: "Docs", status: "pending", blockedBy: [1] }] });
	assert.deepEqual(rest.wire().todo, { open: 2, free: 0, wait: { at: NOW + 2 * MIN } });
	const reads = s.reads;
	rest.look(), rest.look();
	assert.equal(s.reads, reads, "the branch is not walked while nothing changed");
	s.now += 3 * MIN;
	assert.equal(rest.look(), true);
	assert.deepEqual(rest.wire().todo, { open: 2, free: 1, wait: { on: "Refund page" } });
	s.snapshot = { tasks: [], nextId: 9 };
	rest.touched();
	rest.look();
	assert.deepEqual(rest.wire().todo, { open: 0, free: 0 });
	s.snapshot = undefined;
	rest.touched();
	rest.look();
	assert.deepEqual(rest.wire().todo, { open: 0, free: 0 }, "a session that never made a list");
	s.snapshot = { tasks: "?" };
	rest.touched();
	rest.look();
	assert.equal(rest.wire().todo, undefined, "a list that does not read is not known");
});

test("snoozes, a quota pause and its subagents go along; a new turn ends the pause; a main that handed over has no todos", () => {
	const { s, rest, bus } = tracked();
	bus.emit(HELD_EVENT, { snoozes: [{ at: NOW, why: "CI", until: NOW + MIN, todo: 1 }, { at: NOW, why: "gone", until: NOW + MIN, todo: 7 }], paused: NOW + 5 * MIN });
	s.kids = 2;
	rest.look();
	assert.deepEqual([rest.wire().held, rest.wire().paused, rest.wire().kids], [[{ at: NOW, until: NOW + MIN, todo: 1 }], NOW + 5 * MIN, 2], "a snooze of a todo it could go on with");
	rest.began();
	assert.equal(rest.wire().paused, undefined);
	bus.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota" });
	assert.equal(rest.wire().paused, undefined, "a pause without an end is no wake");
	bus.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota", until: NOW + 9 * MIN });
	assert.equal(rest.wire().paused, NOW + 9 * MIN);
	s.now += 2 * MIN;
	assert.equal(rest.wire().held, undefined, "a snooze that is over");
	s.gone = true;
	rest.look();
	assert.deepEqual(rest.wire().todo, { open: 0, free: 0 });
});

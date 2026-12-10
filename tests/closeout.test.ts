import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FakeHerdr } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";
import { closeoutPath, createCloseout, type CloseoutDeps, readCloseout } from "../src/closeout.ts";
import { createClosing } from "../src/closing.ts";
import { CLOSED_OUT_NOTE, markClosedOut, parkedResult } from "../src/host/park.ts";
import { readRecord } from "../src/stragglerrecord.ts";
import type { Surveyed } from "../src/stragglers.ts";
import type { Kit } from "../src/state.ts";

// The close-out of a main closed for good (docs/specs/2026-12-01-straggler-rescue.md §5): the record first, each open run stopped as its state says, a foreign pane never, the records marked.

function world() {
	const dir = mkdtempSync(join(tmpdir(), "psb-closeout-")), state = join(dir, "state"), clock = fakeClock(Date.now()), id = "01a2b3c4";
	const file = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`);
	writeFileSync(file, "{}\n");
	mkdirSync(join(dir, "artifacts", id), { recursive: true });
	const herdr = new FakeHerdr();
	herdr.addPane("wA:p1", "wA:t1", "pi");
	const order: string[] = [];
	const run = (rid: string, state: Surveyed["verdict"]["state"], pane?: { id: string; shape: "script" | "plain" | "unknown" }): Surveyed => {
		if (pane) herdr.addPane(pane.id, "wA:t1");
		return { run: { id: rid, launcher: file, session: join(dir, `x_${rid}.jsonl`), name: `w-${rid}`, agent: "worker", autoExit: true, persistent: false, activityMs: clock.now(), resume: false, script: "/x.sh" }, verdict: { state, reason: state, ...(state === "restored" && pane ? { adopt: pane.id } : {}) }, panes: pane ? [{ pane: pane.id, shape: pane.shape, status: "idle" }] : [] };
	};
	const make = (surveyed: Surveyed[], o: Partial<CloseoutDeps> = {}) => createCloseout({
		run: herdr.runFor("wA:p1"), sleep: clock.sleep, now: clock.now, stateDir: state,
		main: () => ({ session: id, file, name: "api work", workspace: "wA" }), role: () => "main", roleRecord: () => ({ role: "main" } as never), successor: () => false,
		survey: async () => surveyed, children: () => [], todos: () => [{ id: 3, uid: "t_ABCDEFGHIJ", subject: "port the parser", status: "in_progress", runs: ["r1"] }], itemOf: (todos, rid) => todos?.find((t) => t.runs?.includes(rid))?.uid,
		mark: (ids) => markClosedOut(ids), cancel: async (rid) => (order.push(`cancel ${rid} ${existsSync(closeoutPath(state, file))}`), { details: { status: "confirmed" } }), git: async () => undefined, ...o,
	});
	return { dir, state, file, clock, herdr, order, run, make, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the record is on disk before the first stop; a tracked run is cancelled and its result reworded with no turn; a proven pane is closed; a foreign pane stays and is listed; the records say closed-out", async () => {
	const w = world();
	const surveyed = [w.run("r1", "tracked"), w.run("r2", "idle-own", { id: "wA:p4", shape: "script" }), w.run("r3", "foreign", { id: "wB:p3", shape: "plain" }), w.run("r4", "straggler"), w.run("r5", "ended")];
	assert.equal(await w.make(surveyed).run(), "closed");
	assert.deepEqual(w.order, ["cancel r1 true"], "the record first");
	assert.deepEqual(w.herdr.closed, ["wA:p4"]);
	assert.ok(w.herdr.panes.some((p) => p.pane_id === "wB:p3"), "a foreign pane is never closed");
	const rec = readCloseout(closeoutPath(w.state, w.file))!;
	assert.equal(rec.step, "closed");
	assert.deepEqual(rec.runs.map((r) => [r.id, r.outcome]), [["r1", "cancelled"], ["r2", "pane closed"], ["r3", "left running in pane wB:p3, which someone started by hand; it is offered once that pi ends"], ["r4", "already stopped"]]);
	assert.equal(rec.runs[0]!.item, "t_ABCDEFGHIJ");
	assert.equal(rec.runs[0]!.subject, "port the parser");
	assert.deepEqual(Object.entries(readRecord(w.file).runs).map(([k, v]) => [k, v.state]), [["r1", "closed-out"], ["r2", "closed-out"], ["r3", "closed-out"], ["r4", "closed-out"]]);
	const out = parkedResult({ customType: "subagent_result", content: "cancelled", details: { id: "r1", name: "w-r1", error: "cancelled" } })!;
	assert.match(JSON.stringify(out.content), new RegExp(CLOSED_OUT_NOTE.replace(/[.;]/g, ".")));
	w.close();
});

test("a main with a successor, one that handed over, one with no open run, and a member write nothing", async () => {
	const w = world(), open = [w.run("r1", "tracked")];
	assert.equal(await w.make(open, { successor: () => true }).run(), "none");
	assert.equal(await w.make(open, { roleRecord: () => ({ handedOver: { at: 1, to: "x" } }) }).run(), "none");
	assert.equal(await w.make([w.run("r2", "ended"), w.run("r3", "reported")]).run(), "none");
	assert.equal(await w.make(open, { role: () => "member" }).run(), "none");
	assert.equal(existsSync(closeoutPath(w.state, w.file)), false);
	assert.deepEqual(w.order, []);
	w.close();
});

test("a close-out that hangs lets the close quit after 20 s, its record left at step closing", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const w = world(), out = w.make([w.run("r1", "tracked")], { cancel: () => new Promise(() => {}) });
	let quit = 0, slept = 0;
	const kit = { cfg: { env: {}, run: w.herdr.runFor("wA:p1"), sleep: async (ms: number) => { slept += ms; if (ms < 20_000) return; await new Promise<void>((r) => setImmediate(r)); } }, s: { quit: () => void quit++ } } as unknown as Kit;
	assert.equal(createClosing(kit, () => out.run())(false), undefined);
	for (let i = 0; i < 20 && !quit; i++) (await new Promise<void>((r) => setImmediate(r)), t.mock.timers.tick(50));
	assert.equal(quit, 1);
	assert.ok(slept >= 20_000, "it waited for the close-out's 20 s");
	assert.equal(readCloseout(closeoutPath(w.state, w.file))?.step, "closing");
	w.close();
});

test("SR-F001: a second close while the close-out runs waits for it as the first does", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let quit = 0, release: () => void = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const kit = { cfg: { env: {}, run: async () => "{}", sleep: (ms: number) => (ms >= 20_000 ? gate : Promise.resolve()) }, s: { quit: () => void quit++ } } as unknown as Kit;
	const close = createClosing(kit, () => new Promise(() => {}));
	close(false);
	close(false);
	for (let i = 0; i < 10; i++) (await new Promise<void>((r) => setImmediate(r)), t.mock.timers.tick(50));
	assert.equal(quit, 0, "neither call quits before the close-out's wait");
	release();
	for (let i = 0; i < 10 && !quit; i++) (await new Promise<void>((r) => setImmediate(r)), t.mock.timers.tick(50));
	assert.equal(quit, 1, "one quit");
});

test("SR-F002: a minimal closing record is on disk before the survey; a main with no open run leaves none; a record that cannot be written keeps the role", async () => {
	const w = world();
	let seen: string | undefined;
	const path = closeoutPath(w.state, w.file);
	await w.make([w.run("r1", "tracked")], { survey: async () => ((seen = readCloseout(path)?.step), [w.run("r1", "tracked")]) }).run();
	assert.equal(seen, "closing");
	rmSync(path);
	assert.equal(await w.make([w.run("r2", "ended")]).run(), "none");
	assert.equal(existsSync(path), false);
	const flags: boolean[] = [];
	const blocked = join(w.dir, "blocked");
	mkdirSync(blocked);
	writeFileSync(join(blocked, "closeouts"), "not a folder");
	await assert.rejects(w.make([w.run("r3", "tracked")], { stateDir: blocked, started: (on) => void flags.push(on) }).run());
	assert.deepEqual(flags, [true], "started, never cleared: the shutdown keeps the role record");
	w.close();
});

test("live-2: a wrap-up, a handover's close and a tower's close after a done report are normal ends: no close-out runs", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const why of ["wrap", "handover", "done"] as const) {
		let ran = 0, quit = 0;
		const kit = { cfg: { env: {}, run: async () => "{}", sleep: async () => {} }, s: { quit: () => void quit++ }, me: () => "s-1" } as unknown as Kit;
		createClosing(kit, async () => void ran++)(false, why);
		for (let i = 0; i < 10 && !quit; i++) (await new Promise<void>((r) => setImmediate(r)), t.mock.timers.tick(50));
		assert.equal(ran, 0, why);
		assert.equal(quit, 1, why);
	}
});

test("the record names the open todos that carry a ticket (the owner lookup, docs/specs/2026-12-09-owner-lookup.md S2); a done one or one with none is left out", async () => {
	const w = world();
	const todos = () => [{ id: 3, subject: "port", status: "in_progress" as const, ticket: "MP-3" }, { id: 4, subject: "docs", status: "pending" as const, ticket: "MP-4" }, { id: 5, subject: "old", status: "completed" as const, ticket: "MP-5" }, { id: 6, subject: "none", status: "pending" as const }];
	assert.equal(await w.make([w.run("r1", "tracked")], { todos }).run(), "closed");
	assert.deepEqual(readCloseout(closeoutPath(w.state, w.file))!.tickets, [{ id: "MP-3", todo: 3, status: "in_progress" }, { id: "MP-4", todo: 4, status: "pending" }]);
	w.close();
});

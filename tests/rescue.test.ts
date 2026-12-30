import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FakeHerdr } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";
import { createRescue, LOOP_REFUSAL, type RescueDeps } from "../src/host/rescue.ts";
import { RESCUE_HEAD } from "../src/straggler.ts";
import { readRecord, updateRecord } from "../src/stragglerrecord.ts";
import { adoption, closeoutPath, writeCloseout } from "../src/closeout.ts";

// The rescue call (docs/specs/2026-12-01-straggler-rescue.md §3): the two-pis guard widened to adopt a proven pane, the loop guard, and the records after the call.

const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
function world() {
	const dir = mkdtempSync(join(tmpdir(), "psb-rescue-")), id = "aaaa0001", clock = fakeClock(Date.now());
	const main = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`), art = join(dir, "artifacts", id);
	writeFileSync(main, `${JSON.stringify({ type: "session", id })}\n`);
	mkdirSync(join(art, "subagent-activity"), { recursive: true });
	mkdirSync(join(art, "subagent-scripts"), { recursive: true });
	const herdr = new FakeHerdr();
	herdr.addPane("wA:p1", "wA:t1", "pi");
	const told: string[] = [];
	const run = (rid: string, autoExit = 1) => {
		const session = join(dir, `x_${rid}.jsonl`);
		writeFileSync(join(art, "subagent-scripts", `w-${rid}.sh`), `#!/bin/bash\n# Subagent launch script for w\n# Session: ${session}\n# Surface: wA:p4\nPI_SUBAGENT_NAME='w' PI_SUBAGENT_SESSION=${q(session)} PI_SUBAGENT_ID=${q(rid)} PI_SUBAGENT_AUTO_EXIT=${autoExit} pi\n`);
		writeFileSync(join(art, "subagent-activity", `${rid}.json`), JSON.stringify({ updatedAt: clock.now() }));
		writeFileSync(session, "{}\n");
		return session;
	};
	const restoredPane = (session: string) => Object.assign(herdr.addPane("wA:p4", "wA:t1"), { terminal_id: "t-new", agent_status: "idle", agent_session: { value: session }, processes: [{ pid: 9, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const offer = (rid: string, session: string, pane?: string) => updateRecord(main, (r) => {
		r.runs[rid] = { file: session, name: "w", state: "offered", at: "t", to: id, ...(pane ? { pane } : {}) };
		r.notes[rid] = { pane: "wA:p4", terminal: "t-old" };
	});
	const make = (o: Partial<RescueDeps> = {}) => createRescue({ run: herdr.runFor("wA:p1"), sleep: clock.sleep, now: clock.now, stateDir: join(dir, "state"), file: () => main, active: () => true, tracked: () => new Set(), tell: (t) => void told.push(t), windows: false, ...o });
	return { dir, main, herdr, clock, told, run, restoredPane, offer, make, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a restored pane an offer names is closed after its proof, and the resume goes through", async () => {
	const w = world(), s = w.run("r1");
	w.restoredPane(s);
	w.offer("r1", s, "wA:p4");
	assert.equal(await w.make().call({ sessionPath: s }), undefined);
	assert.deepEqual(w.herdr.closed, ["wA:p4"]);
	assert.equal(readRecord(w.main).runs.r1?.state, "adopting");
	w.close();
});

for (const [pane, state] of [["core:worker", "partial"], ["wA:p4", "partial"], ["core:worker", "ending"], ["core:worker", "ended"]] as const) test(`after closing ${pane}, verify the file is free: ${state}`, async t => {
	const w = world(), id = "abcddcba", file = w.run(id, 0);
	t.after(w.close); w.offer(id, file, pane);
	const holder = { ...w.restoredPane(file), pane_id: pane };
	const script = join(w.dir, "artifacts", "aaaa0001", "subagent-scripts", `w-${id}.sh`);
	let closed = false;
	const guard = w.make({ sessions: async () => [], terminal: { closePane: async () => { closed = true; } }, run: async args => {
		if (args[1] === "list") return JSON.stringify({ result: { coreRead: closed && state === "partial" ? "partial" : "ok", panes: closed ? [] : [holder],
			coreRows: pane.startsWith("core:") && (!closed || state === "ending") ? [{ pane, file, state: closed ? "ending" : "running" }] : [] } });
		assert.equal(args[1], "process-info");
		return JSON.stringify({ result: { process_info: { foreground_processes: [{ pid: 9, argv: ["bash", script] }] } } });
	} });
	const answer = await guard.call({ sessionPath: file });
	assert.ok(closed); assert.equal(!!answer, pane.startsWith("core:") && state !== "ended");
});

test("a foreign pane still blocks; a pane whose proof failed, a failed close and a pane that stays open block too", async () => {
	const w = world(), s = w.run("r2");
	const pane = w.restoredPane(s);
	assert.match((await w.make().call({ sessionPath: s }))!.reason, /pane wA:p4 runs that session file now, and two pis on one file corrupt it/);
	w.offer("r2", s, "wA:p4");
	pane.agent_status = "working";
	assert.match((await w.make().call({ sessionPath: s }))!.reason, /no longer shows the proof/);
	pane.agent_status = "idle";
	const throwing = w.make({ run: async (args) => (args[0] === "pane" && args[1] === "close" ? Promise.reject(new Error("herdr down")) : w.herdr.runFor("wA:p1")(args)) });
	assert.match((await throwing.call({ sessionPath: s }))!.reason, /could not close pane wA:p4/);
	const stuck = w.make({ run: async (args) => (args[0] === "pane" && args[1] === "close" ? "{}" : w.herdr.runFor("wA:p1")(args)) });
	assert.match((await stuck.call({ sessionPath: s }))!.reason, /still open after 5 s/);
	assert.deepEqual(w.herdr.closed, []);
	w.close();
});

test("a resume needs control before reading the inventory and after the last pane lookup", async t => {
	const w = world(), s = w.run("lost");
	t.after(w.close);
	let active = false, reads = 0;
	const r = w.make({active: () => active, tracked: () => { reads++; return new Set(); }, run: async args => {
		active = false;
		return w.herdr.runFor("wA:p1")(args);
	}});
	assert.equal((await r.call({sessionPath: s}))?.block, true);
	assert.equal(reads, 0);
	active = true;
	assert.equal((await r.call({sessionPath: s}))?.block, true);
	assert.equal(reads, 1);
});

test("the loop rule blocks a resume and never a new launch", async () => {
	const w = world(), s = w.run("r3");
	const at = (ms: number) => new Date(w.clock.now() - ms).toISOString();
	w.run("q1");
	w.run("q2");
	updateRecord(w.main, (r) => void (r.rescues[s] = [{ at: at(9 * 60_000), run: "q1" }, { at: at(5 * 60_000), run: "q2" }]));
	assert.equal((await w.make().call({ sessionPath: s }))?.reason, LOOP_REFUSAL);
	assert.equal(await w.make().call({ agent: "worker", task: "x" }), undefined, "a launch has no sessionPath");
	assert.equal(await w.make({ entries: () => [{ type: "custom_message", customType: "subagent_result", details: { id: "q2", exitCode: 0 } }] }).call({ sessionPath: s }), undefined, "a rescue that reported is no loop");
	w.close();
});

test("a started rescue marks its offered run rescued and notes the rescue; a failed one stays offered; an unrelated resume is untouched", async () => {
	const w = world(), s = w.run("r4"), other = w.run("r5");
	w.offer("r4", s);
	const r = w.make();
	r.result({ toolName: "subagent_resume", input: { sessionPath: s, message: "x" }, details: { error: "boom" }, isError: true });
	assert.equal(readRecord(w.main).runs.r4?.state, "offered");
	assert.match(w.told.join("\n"), /did not start \(boom\)/);
	r.result({ toolName: "subagent_resume", input: { sessionPath: s, message: `${RESCUE_HEAD} (x)` }, details: { id: "n4" } });
	assert.equal(readRecord(w.main).runs.r4?.state, "rescued");
	assert.equal(readRecord(w.main).runs.r4?.rescuedBy, "n4");
	assert.deepEqual(readRecord(w.main).rescues[s]?.map((x) => x.run), ["n4"]);
	r.result({ toolName: "subagent_resume", input: { sessionPath: other, message: "a follow-up" }, details: { id: "n5" } });
	assert.equal(readRecord(w.main).rescues[other], undefined);
	assert.equal(readRecord(w.main).runs.r5, undefined);
	assert.equal(await r.call({ sessionPath: other }), undefined);
	w.close();
});

test("an adopter's rescue of a closed-out file is refused before its import and passes after it", async () => {
	const w = world(), s = w.run("r6"), entries: unknown[] = [];
	const closed = join(w.dir, "2026-12-01T00-00-00-000Z_cccc0001.jsonl"), me = w.main.split("_").pop()!.replace(".jsonl", "");
	writeCloseout(closeoutPath(join(w.dir, "state"), closed), { v: 1, at: Date.now(), step: "closed", main: { session: "cccc0001", file: closed, name: "x", workspace: "wA" }, role: null, lineage: [closed], runs: [{ id: "r6", name: "w", session: s, state: "tracked" }], taken: { how: "adopt", by: me, at: Date.now() } });
	const a = adoption(join(w.dir, "state"), () => w.main, () => entries, Date.now);
	const r = w.make({ importRefusal: a.importRefusal, heads: a.heads });
	assert.match((await r.call({ sessionPath: s }))!.reason, /^sb: import the closed main's todos first: todo \{"action":"import","session":".*cccc0001\.jsonl"\}/);
	entries.push({ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "w", status: "pending", metadata: { herdr: { name: "w", id: "r6", runs: [{ name: "w", id: "r6", session: s }] } } }] } });
	assert.equal(await r.call({ sessionPath: s }), undefined);
	w.close();
});

test("SR-F003: a closed main's run with no todo is rescued once the import is done", async () => {
	const w = world(), s = w.run("r7"), entries: unknown[] = [];
	const closed = join(w.dir, "2026-12-01T00-00-00-000Z_cccc0002.jsonl"), me = w.main.split("_").pop()!.replace(".jsonl", "");
	writeCloseout(closeoutPath(join(w.dir, "state"), closed), { v: 1, at: Date.now(), step: "closed", main: { session: "cccc0002", file: closed, name: "x", workspace: "wA" }, role: null, lineage: [closed], runs: [{ id: "r7", name: "w", session: s, state: "tracked" }], taken: { how: "adopt", by: me, at: Date.now() } });
	const a = adoption(join(w.dir, "state"), () => w.main, () => entries, Date.now);
	assert.match(a.importRefusal(s)!, /import the closed main's todos first/);
	assert.equal(a.hold([{ session: s }]), "hold");
	entries.push({ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "other", status: "pending", origin: { session: "cccc0002" }, metadata: { herdr: { name: "x", id: "o1", runs: [{ name: "x", id: "o1", session: "/s/other.jsonl" }] } } }] } });
	assert.equal(a.importRefusal(s), undefined);
	assert.equal(a.hold([{ session: s }]), undefined);
	w.close();
});

test("SR-F007: a rescue refused by the import guard closes no pane", async () => {
	const w = world(), s = w.run("r8");
	w.restoredPane(s);
	w.offer("r8", s, "wA:p4");
	const r = w.make({ importRefusal: () => "sb: import the closed main's todos first" });
	assert.match((await r.call({ sessionPath: s }))!.reason, /import the closed main's todos first/);
	assert.deepEqual(w.herdr.closed, []);
	assert.equal(readRecord(w.main).runs.r8?.state, "offered");
	w.close();
});

test("RD3-F001: a pi in the run's restarted pane blocks the rescue before Herdr names its session, a bare shell there does not", async () => {
	const w = world(), s = w.run("ra"), pane = w.restoredPane(s);
	Object.assign(pane, { agent_session: undefined });
	w.offer("ra", s);
	assert.match((await w.make().call({ sessionPath: s }))!.reason, /does not say yet which session/);
	Object.assign(pane, { processes: [{ pid: 9, name: "zsh", argv0: "zsh", argv: ["zsh"] }] });
	assert.equal(await w.make().call({ sessionPath: s }), undefined);
	assert.deepEqual(w.herdr.closed, []);
	w.close();
});

test("a rescue called between a reopened worker's own report and the look that reads it waits: the new run would take that .exit for its own end", async () => {
	const w = world(), s = w.run("r9");
	w.offer("r9", s, "wA:p4");
	writeFileSync(`${s}.exit`, JSON.stringify({ type: "done" }));
	assert.match((await w.make().call({ sessionPath: s }))!.reason, /its report comes to you/);
	updateRecord(w.main, (r) => void (r.runs.r9!.state = "delivered"));
	assert.equal(await w.make().call({ sessionPath: s }), undefined, "read: free to resume");
	updateRecord(w.main, (r) => void (r.runs.r9!.state = "offered"));
	w.clock.advance(6 * 60_000);
	assert.equal((await w.make({ importRefusal: () => "not yet" }).call({ sessionPath: s }))?.block, true);
	const holder = w.herdr.addPane("wA:p7", "wA:t1", "pi");
	Object.assign(holder, { agent_session: { value: s } });
	assert.equal((await w.make().call({ sessionPath: s }))?.block, true);
	assert.equal(existsSync(`${s}.exit`), true, "RD3-F005: a refused call removes nothing");
	w.herdr.panes = w.herdr.panes.filter((p) => p.pane_id !== "wA:p7");
	assert.equal(await w.make().call({ sessionPath: s }), undefined, "RD3-F002: nobody read it for minutes");
	assert.equal(existsSync(`${s}.exit`), false, "and the new run does not take it for its own end");
	w.close();
});

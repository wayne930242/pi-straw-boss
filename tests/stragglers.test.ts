import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FakeHerdr } from "./fakes.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { createRescue } from "../src/host/rescue.ts";
import { createWardRead } from "../src/server/ward.ts";
import { fakeClock } from "./fake-clock.ts";
import { recordPath } from "../src/roles.ts";
import { readRecord, updateRecord } from "../src/stragglerrecord.ts";
import { writeMark } from "../src/workermark.ts";
import { adoption, closeoutKey, closeoutPath, createCloseout, readCloseout, writeCloseout } from "../src/closeout.ts";
import { monitorDue } from "../src/reopened.ts";
import { type StragglerDeps, stragglers } from "../src/stragglers.ts";
import type { Session } from "../src/herdr.ts";
import { scanReads } from "../src/stragglerscan.ts";

// The straggler look (docs/specs/2026-12-01-straggler-rescue.md S2 to S7): a main's start scan and its confirm looks, told once, with the record written before each send.

const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
const MIN = 61_000;

function world() {
	const dir = mkdtempSync(join(tmpdir(), "psb-strays-")), state = join(dir, "state"), clock = fakeClock(Date.now());
	const herdr = new FakeHerdr();
	herdr.addPane("wA:p1", "wA:t1", "pi");
	const sent: { text: string; details: unknown }[] = [], told: string[] = [], notes: string[] = [], events: unknown[] = [], sessions: Session[] = [];
	const mainFile = (id: string) => {
		const f = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`);
		writeFileSync(f, `${JSON.stringify({ type: "session", id })}\n`);
		mkdirSync(join(dir, "artifacts", id, "subagent-activity"), { recursive: true });
		mkdirSync(join(dir, "artifacts", id, "subagent-scripts"), { recursive: true });
		return f;
	};
	const old = (ms = 10 * 60_000) => (clock.now() - ms) / 1000;
	/** A run of the launcher `launcherId`: its script, its activity, and its session (a task and a tool call left open). */
	const run = (launcherId: string, id: string, name: string, o: { autoExit?: boolean; surface?: string } = {}) => {
		const session = join(dir, `2026-12-01T00-01-00-000Z_${id}-aaaaaaaa-bbbbbbbb-cccc.jsonl`), art = join(dir, "artifacts", launcherId), script = join(art, "subagent-scripts", `${name}-${id}.sh`);
		writeFileSync(script, `#!/bin/bash\n# Subagent launch script for ${name}\n# Generated: ${new Date(clock.now() - 20 * 60_000).toISOString()}\n# Session: ${session}\n# Surface: ${o.surface ?? "wA:p9"}\nPI_SUBAGENT_NAME=${q(name)} PI_SUBAGENT_AGENT='worker' PI_SUBAGENT_SESSION=${q(session)} PI_SUBAGENT_ID=${q(id)} PI_SUBAGENT_AUTO_EXIT=${o.autoExit === false ? 0 : 1} pi --session ${q(session)}\n`);
		writeFileSync(join(art, "subagent-activity", `${id}.json`), JSON.stringify({ updatedAt: clock.now() - 10 * 60_000 }));
		writeFileSync(session, [{ type: "session", id: `kid-${id}`, cwd: dir }, { type: "message", timestamp: new Date(clock.now() - 11 * 60_000).toISOString(), message: { role: "user", content: [{ type: "text", text: "do it" }] } }, { type: "message", timestamp: new Date(clock.now() - 10 * 60_000 - 5000).toISOString(), message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }] } }].map((r) => JSON.stringify(r)).join("\n") + "\n");
		utimesSync(session, old(), old());
		return { session, script };
	};
	const record = (file: string, to?: string) => {
		mkdirSync(join(state, "roles"), { recursive: true });
		writeFileSync(recordPath(state, file), JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, at: 1, ...(to ? { handedOver: { at: 2, to, rotated: true } } : {}) }));
	};
	const make = (file: string, o: Partial<StragglerDeps> = {}) => stragglers({
		run: herdr.runFor("wA:p1"), now: clock.now, stateDir: state, file: () => file, active: () => true, entries: () => [], sessions: async () => sessions, children: () => [], todos: () => undefined,
		deliver: (text, details) => void sent.push({ text, details }), tell: (t) => void told.push(t), note: (t) => void notes.push(t), emit: (_e, p) => void events.push(p), windows: false, ...o,
	});
	return { dir, state, clock, herdr, sent, told, notes, events, sessions, mainFile, run, record, make, close: () => rmSync(dir, { recursive: true, force: true }) };
}

for (const listed of [true, false]) test(`a restarted main watches its quiet script until exit, broker lists it=${listed}`, async t => {
	const w = world(), main = w.mainFile("aaaa0001"), f = await fixture(t, fakeCore), { run } = f.host();
	t.after(w.close);
	const pane = "core:worker", worker = "kid-r1", { session: file, script } = w.run("aaaa0001", "r1", "worker", { surface: pane });
	await f.core.request({ op: "open", key: "worker", id: "worker", argv: ["/bin/bash", script], cwd: w.dir, on_loss: "tell", labels: { file } });
	await f.away(); await f.back();
	if (listed) w.sessions.push({ id: worker });
	const deps = { run, now: w.clock.now, stateDir: w.state, file: () => main, sessions: async () => w.sessions };
	const rescue = createRescue({ ...deps, sleep: w.clock.sleep, active: () => true, tracked: () => new Set(), tell: () => {} });
	assert.equal((await rescue.call({ sessionPath: file }))?.block, true);
	const look = w.make(main, { run }); await look.start();
	assert.equal(readRecord(main).runs.r1?.why, "running"); assert.match(w.sent[0]!.text, /Still running in their panes/);
	w.sessions.length = 0; await f.core.request({ op: "end", id: "worker" });
	assert.equal(await rescue.call({ sessionPath: file }), undefined);
	const ward = createWardRead({ ...deps, loopsDir: w.dir, monitorPanes: () => new Set() });
	assert.equal((await ward.read({ ward: { pane, file, worker, offset: 0, main: { id: "m" } } })).state, "dead");
	await look.poll(); w.clock.advance(MIN); await look.poll();
	assert.equal(readRecord(main).runs.r1?.state, "offered"); assert.match(w.sent[1]!.text, /subagent_resume/);
});

test("a lost worker releases the file only on a complete list, a lost main still holds it", async t => {
	const w = world(), main = w.mainFile("aaaa0001"), f = await fixture(t, fakeCore), { run } = f.host(); t.after(w.close);
	const { session: file } = w.run("aaaa0001", "r1", "worker", { surface: "core:worker" });
	await f.core.request({ op: "open", id: "worker", key: "worker", argv: ["pi"], cwd: w.dir, on_loss: "restore", labels: { file } });
	const row = f.server.rows.get("worker")!; row.state = "lost";
	const rescue = createRescue({ run, now: w.clock.now, stateDir: w.state, file: () => main, sessions: async () => [], sleep: w.clock.sleep, active: () => true, tracked: () => new Set(), tell: () => {} });
	const check = () => rescue.call({ sessionPath: file });
	assert.equal((await check())?.block, true);
	row.on_loss = "tell";
	const back = await f.server.silence(row); assert.equal((await check())?.block, true); await back();
	assert.equal(await check(), undefined);
	const look = w.make(main, { run }); await look.start(); w.clock.advance(MIN); await look.poll();
	assert.equal(readRecord(main).runs.r1?.state, "offered");
});

test("an incomplete list gives no verdict for a stopped core worker; a Herdr run still gets its offer", async t => {
	const w = world(), main = w.mainFile("aaaa0001"); t.after(w.close);
	w.run("aaaa0001", "r1", "worker", { surface: "core:worker" }); w.run("aaaa0001", "r2", "peer");
	let coreRead = "stale";
	const run = async () => JSON.stringify({ result: { panes: [], coreRead, coreRows: [] } });
	const look = w.make(main, { run });
	await look.start(); w.clock.advance(MIN); await look.poll();
	assert.equal(readRecord(main).runs.r1, undefined); assert.equal(readRecord(main).runs.r2?.state, "offered");
	assert.equal(w.sent.length, 1); assert.doesNotMatch(w.sent[0]!.text, /someone else/);
	const surveyed = await w.make(main, { run }).survey();
	assert.equal(surveyed?.find(r => r.run.id === "r1")?.verdict.state, "confirming");
	coreRead = "ok"; await look.poll(); w.clock.advance(MIN); await look.poll();
	assert.equal(readRecord(main).runs.r1?.state, "offered");
});

test("close-out with core away cancels a tracked peer and names the unconfirmed worker", async t => {
	const w = world(), main = w.mainFile("aaaa0001"); t.after(w.close);
	w.run("aaaa0001", "r1", "worker", { surface: "core:worker" });
	const run = async () => JSON.stringify({ result: { panes: [], coreRead: "never" } });
	const cancelled: string[] = [], children = () => [{ id: "r2", name: "peer", sessionFile: "peer.jsonl" }];
	const close = createCloseout({ run, stateDir: w.state, sleep: w.clock.sleep, now: w.clock.now, active: () => true,
		main: () => ({ file: main, session: "aaaa0001", name: "main", workspace: "wA" }), role: () => "main", roleRecord: () => undefined, successor: () => false,
		survey: w.make(main, { run, children }).survey, children, todos: () => [], itemOf: () => undefined, git: async () => undefined,
		mark() {}, cancel: async id => { cancelled.push(id); return { details: { status: "confirmed" } }; } });
	assert.equal(await close.run(), "closed"); assert.deepEqual(cancelled, ["r2"]);
	const record = readCloseout(closeoutPath(w.state, main))!;
	assert.equal(record.runs.find(r => r.id === "r1")?.outcome, "not confirmed");
});

for (const parent of [true, false]) test(`no rescue offer while core recovers the ${parent ? "predecessor" : "worker"}`, async t => {
	const w = world(), main = w.mainFile("aaaa0001"), pred = w.mainFile("aaaa0002");
	t.after(w.close); w.record(pred, "aaaa0001");
	const { session } = w.run(parent ? "aaaa0002" : "aaaa0001", "r1", "worker");
	const run = async () => JSON.stringify({ result: { panes: [], coreRead: "ok", coreRows: [{ pane: "core:x", state: "lost", file: parent ? pred : session }] } });
	const look = w.make(main, { run }); await look.start(); w.clock.advance(MIN); await look.poll();
	if (parent) assert.deepEqual(w.sent, []);
	else assert.equal(readRecord(main).runs.r1?.state, "watching");
});

test("a main restarted with a gone run is told once, after two looks a minute apart; a /reload tells nothing new", async () => {
	const w = world(), main = w.mainFile("aaaa0001"), r = w.run("aaaa0001", "0accb6d1", "api-worker"), look = w.make(main);
	await look.start();
	assert.equal(w.sent.length, 0, "seen gone once");
	w.clock.advance(15_000);
	await look.poll();
	assert.equal(w.sent.length, 0, "not a minute yet");
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 1);
	const line = w.sent[0]!.text.split("\n").find((l) => l.trim().startsWith("subagent_resume "))!;
	const call = JSON.parse(line.trim().slice("subagent_resume ".length));
	assert.deepEqual([call.sessionPath, call.name], [r.session, "api-worker"]);
	assert.match(call.message, /Your last turn was cut: the tool call `bash` got no result/);
	assert.equal(readRecord(main).runs["0accb6d1"]?.state, "offered");
	assert.match(w.told.join("\n"), /1 subagent run of this main stopped without reporting/);
	assert.equal(w.notes.length, 1);
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 1, "once");
	const again = w.make(main);
	await again.start();
	w.clock.advance(MIN);
	await again.poll();
	assert.equal(w.sent.length, 1, "a reload tells nothing new");
	w.close();
});

test("a look losing control during the session list cannot note a tracked terminal", async t => {
	const w = world(), main = w.mainFile("aaaa0010"), { session } = w.run("aaaa0010", "kid", "scout");
	t.after(w.close);
	Object.assign(w.herdr.addPane("wA:p9", "wA:t1"), { agent_session: { value: session }, terminal_id: "old" });
	let active = true, lists = 0;
	const look = w.make(main, { active: () => active, children: () => [{id: "kid", name: "scout", sessionFile: session}],
		sessions: async () => { if (++lists === 2) active = false; return []; } });
	await look.start();
	assert.equal(active, false);
	assert.deepEqual(readRecord(main).notes, {});
	active = true;
	await look.poll();
	assert.equal(readRecord(main).notes.kid?.terminal, "old");
});

test("a look losing control during pane proof neither writes nor sends an offer, and can retry after abort", async t => {
	const w = world(), main = w.mainFile("aaaa0011"), r = w.run("aaaa0011", "idle", "scout", { autoExit: false });
	t.after(w.close);
	Object.assign(w.herdr.addPane("wA:p9", "wA:t1"), { agent_status: "idle", agent_session: { value: r.session }, processes: [{name: "bash", argv: ["bash", r.script]}] });
	let active = true, first = true;
	const look = w.make(main, { active: () => active, run: async args => {
		if (first && args[1] === "process-info") { first = false; active = false; }
		return w.herdr.runFor("wA:p1")(args);
	} });
	await look.start();
	assert.equal(active, false);
	assert.deepEqual(readRecord(main).runs, {});
	assert.deepEqual([...w.sent, ...w.told, ...w.notes, ...w.events], []);
	active = true;
	await look.poll();
	assert.equal(w.sent.length, 1);
	assert.equal(readRecord(main).runs.idle?.state, "offered");
});

test("a .exit is delivered encoded, with subagent:run-end emitted once", async () => {
	const w = world(), main = w.mainFile("aaaa0002"), r = w.run("aaaa0002", "r2", "scout-a");
	writeFileSync(r.session, `${JSON.stringify({ type: "message", timestamp: new Date(w.clock.now() - 10 * 60_000).toISOString(), message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "found it\n\x1b[31mred" }] } })}\n`, { flag: "a" });
	utimesSync(r.session, (w.clock.now() - 10 * 60_000) / 1000, (w.clock.now() - 10 * 60_000) / 1000);
	writeFileSync(`${r.session}.exit`, JSON.stringify({ type: "done" }));
	const look = w.make(main);
	await look.start();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /Finished while you were away[\s\S]*<<< the text of subagent scout-a[\s\S]*\| found it\n\| \\x1b\[31mred/);
	assert.deepEqual(w.events, [{ v: 1, id: "r2", kind: "result", name: "scout-a", sessionFile: r.session }]);
	w.clock.advance(MIN);
	await look.poll();
	await w.make(main).start();
	assert.equal(w.events.length, 1);
	assert.equal(w.sent.length, 1);
	w.close();
});

test("a running run is watched and its .exit delivered; a foreign pane is listed, then offered once its pi is gone", async () => {
	const w = world(), main = w.mainFile("aaaa0003"), a = w.run("aaaa0003", "ra", "runner"), b = w.run("aaaa0003", "rb", "doc-fix");
	Object.assign(w.herdr.addPane("wA:p7", "wA:t1"), { agent_status: "working", agent_session: { value: a.session }, processes: [{ pid: 11, name: "bash", argv0: "bash", argv: ["bash", a.script] }] });
	Object.assign(w.herdr.addPane("wB:p3", "wB:t1"), { agent_status: "idle", agent_session: { value: b.session }, processes: [{ pid: 12, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const look = w.make(main);
	await look.start();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /Still running in their panes, watched by Straw Boss.*runner \(pane wA:p7\)/);
	assert.match(w.sent[0]!.text, /someone else in pane wB:p3, not offered while that pi runs: doc-fix/);
	assert.doesNotMatch(w.sent[0]!.text, /subagent_resume \{/);
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 1, "each listed once");
	w.herdr.panes = w.herdr.panes.filter((p) => p.pane_id === "wA:p1");
	writeFileSync(`${a.session}.exit`, JSON.stringify({ type: "done" }));
	await look.poll();
	assert.equal(w.sent.length, 2);
	assert.match(w.sent[1]!.text, /Finished while you were away[\s\S]*runner/);
	assert.doesNotMatch(w.sent[1]!.text, /doc-fix/, "the foreign run waits for two looks");
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 3);
	assert.match(w.sent[2]!.text, /- doc-fix .*its pi is gone/);
	assert.equal(w.herdr.closed.length, 0, "nothing was closed");
	w.close();
});

/** A run whose pane Herdr restarted: its note, its plain pi, and what its session holds since. */
function reopened(w: ReturnType<typeof world>, launcher: string, id: string) {
	const main = w.mainFile(launcher), r = w.run(launcher, id, "builder");
	updateRecord(main, (rec) => void (rec.notes[id] = { pane: "wA:p9", terminal: "t-old" }));
	const pane = Object.assign(w.herdr.addPane("wA:p9", "wA:t1"), { terminal_id: "t-new", agent_status: "working", agent_session: { value: r.session }, processes: [{ pid: 9, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const says = (stopReason: string, content: unknown[]) => writeFileSync(r.session, `${JSON.stringify({ type: "message", timestamp: new Date(w.clock.now()).toISOString(), message: { role: "assistant", stopReason, content } })}\n`, { flag: "a" });
	return { main, session: r.session, pane, mark: (o = {}) => writeMark(r.session, { run: id, launcher, pane: "wA:p9", terminal: "t-new", at: "t", ...o }),
		answers: (text: string) => says("stop", [{ type: "text", text }]), calls: () => says("toolUse", [{ type: "toolCall", id: "c2", name: "bash", arguments: {} }]) };
}

test("a reopened worker that works on is told as watched once, and its report comes once it ends itself", async (t) => {
	const w = world(), r = reopened(w, "aaaa0021", "k1"), look = w.make(r.main);
	t.after(w.close);
	r.calls();
	await look.start();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /^Still running in their panes, watched by Straw Boss; their reports come here: builder \(pane wA:p9\)\.$/);
	r.mark();
	r.answers("all green");
	r.pane.agent_status = "idle";
	for (let i = 0; i < 3; i++) (w.clock.advance(MIN), await look.poll());
	assert.equal(w.sent.length, 1, "at rest on an answer: its own sb is about to end it");
	writeFileSync(`${r.session}.exit`, JSON.stringify({ type: "done" }));
	w.herdr.panes = w.herdr.panes.filter((p) => p.pane_id !== "wA:p9");
	await look.poll();
	assert.equal(w.sent.length, 2);
	assert.match(w.sent[1]!.text, /Finished while you were away[\s\S]*\| all green/);
	assert.equal(w.events.length, 1);
	assert.equal(existsSync(`${r.session}.exit`), false, "no stale end for a later resume of the same file");
	w.clock.advance(MIN);
	await look.poll();
	await w.make(r.main).start();
	assert.equal(w.sent.length, 2, "once each");
});

test("a reopened worker whose turn is cut is offered with adoption after a minute at rest, once, and its later report still comes", async (t) => {
	const w = world(), r = reopened(w, "aaaa0022", "k2"), look = w.make(r.main);
	t.after(w.close);
	r.mark();
	r.calls();
	await look.start();
	r.pane.agent_status = "idle";
	w.clock.advance(15_000);
	await look.poll();
	assert.equal(w.sent.length, 1, "it may go on by itself");
	w.clock.advance(MIN);
	await look.poll();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 2);
	assert.match(w.sent[1]!.text, /Herdr restarted it in pane wA:p9[\s\S]*subagent_resume \{/);
	assert.equal(readRecord(r.main).runs.k2?.pane, "wA:p9");
	r.pane.agent_status = "working";
	await look.poll();
	r.answers("done after all");
	writeFileSync(`${r.session}.exit`, JSON.stringify({ type: "done" }));
	w.herdr.panes = w.herdr.panes.filter((p) => p.pane_id !== "wA:p9");
	await look.poll();
	assert.equal(w.sent.length, 3);
	assert.match(w.sent[2]!.text, /\| done after all/);
});

test("the launcher that looks before its reopened worker went on offers nothing, and a pane still booting is not someone else's", async (t) => {
	const w = world(), r = reopened(w, "aaaa0023", "k3"), look = w.make(r.main);
	t.after(w.close);
	r.pane.agent_status = "idle";
	r.pane.processes = [];
	await look.start();
	r.pane.processes = [{ pid: 9, name: "pi", argv0: "pi", argv: ["pi"] }];
	w.clock.advance(15_000);
	await look.poll();
	assert.equal(w.sent.length, 0);
	r.calls();
	r.pane.agent_status = "working";
	w.clock.advance(15_000);
	await look.poll();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /^Still running/);
});

test("a reopened worker the boss made a main, or one closed with its main, is no longer the launcher's to wait for", async (t) => {
	const w = world(), r = reopened(w, "aaaa0024", "k4"), look = w.make(r.main);
	t.after(w.close);
	r.mark();
	assert.deepEqual((await look.survey())?.map((x) => [x.verdict.state, x.verdict.adopt]), [["running", "wA:p9"]], "a close-out closes its pane");
	await look.start();
	r.mark({ main: true });
	r.answers("hello boss");
	await look.poll();
	assert.equal(w.sent.length, 2, "RC-F005: its main waits for no report that cannot come");
	assert.match(w.sent[1]!.text, /^The boss made a worker of yours a main of its own[^\n]*\n- builder \(run k4, pane wA:p9\): its work so far stands in its session file \S+k4-\S+\.jsonl$/);
	assert.doesNotMatch(w.sent[1]!.text, /subagent_resume/);
	assert.equal(readRecord(r.main).runs.k4?.state, "skipped");
	assert.match(readRecord(r.main).runs.k4!.why!, /the boss made it a main/);
	w.clock.advance(MIN);
	await look.poll();
	await w.make(r.main).start();
	assert.equal(w.sent.length, 2, "once");
	assert.equal(look.open(), 0);
	assert.equal(w.herdr.closed.length, 0);
});

test("RC-F005: an offered worker the boss takes is told too, and its pane is no longer the rescue's to close", async (t) => {
	const w = world(), r = reopened(w, "aaaa0026", "k6"), look = w.make(r.main);
	t.after(w.close);
	r.mark();
	r.calls();
	r.pane.agent_status = "idle";
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(readRecord(r.main).runs.k6?.state, "offered");
	r.mark({ main: true });
	const rescue = createRescue({ run: w.herdr.runFor("wA:p1"), now: w.clock.now, stateDir: w.state, file: () => r.main, sleep: w.clock.sleep, active: () => true, tracked: () => new Set(), tell: () => {}, windows: false });
	assert.equal((await rescue.call({ sessionPath: r.session }))?.block, true);
	assert.deepEqual(w.herdr.closed, []);
	await look.poll();
	assert.match(w.sent.at(-1)!.text, /^The boss made a worker of yours a main/);
	assert.equal(readRecord(r.main).runs.k6?.state, "skipped");
});

test("RC-F006: a session the boss once made a main is offered like any other when a later run of it stops unseen", async (t) => {
	const w = world(), main = w.mainFile("aaaa0027"), r = w.run("aaaa0027", "k7", "builder"), look = w.make(main);
	t.after(w.close);
	writeMark(r.session, { run: "k0", launcher: "aaaa0027", pane: "wA:p2", terminal: "t0", at: "t", main: true });
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.match(w.sent[0]!.text, /subagent_resume \{/);
	assert.equal(readRecord(main).runs.k7?.state, "offered");
});

/** The activity file of a run, as Maestro leaves it. */
const activity = (w: ReturnType<typeof world>, launcher: string, id: string, a: object) => writeFileSync(join(w.dir, "artifacts", launcher, "subagent-activity", `${id}.json`), JSON.stringify({ version: 1, runningChildId: id, updatedAt: w.clock.now() - 5000, ...a }));

test("RC-F001: the launcher watches a worker the restart shut down seconds ago, and still offers one whose pane is gone", async (t) => {
	const w = world(), r = reopened(w, "aaaa0028", "k8"), look = w.make(r.main);
	t.after(w.close);
	w.run("aaaa0028", "k9", "gone");
	for (const id of ["k8", "k9"]) activity(w, "aaaa0028", id, { phase: "done", latestEvent: "session_shutdown" });
	await look.start();
	assert.match(w.sent[0]!.text, /^Still running[^\n]*: builder \(pane wA:p9\)\.$/);
	w.clock.advance(MIN);
	await look.poll();
	assert.match(w.sent[1]!.text, /- gone .*its pi is gone/);
});

test("RC-F002: a run whose child starts slowly still gets its terminal noted; one that never starts is asked for ten minutes only", async (t) => {
	const w = world(), main = w.mainFile("aaaa0029"), kids = ["slow", "never"].map((id) => ({ id, name: id, sessionFile: w.run("aaaa0029", id, id, { surface: id === "slow" ? "wA:p9" : "wA:p8" }).session }));
	t.after(w.close);
	const act = (id: string) => join(w.dir, "artifacts", "aaaa0029", "subagent-activity", `${id}.json`);
	for (const k of kids) rmSync(act(k.id));
	Object.assign(w.herdr.addPane("wA:p9", "wA:t1"), { terminal_id: "t-first", agent_session: { value: kids[0]!.sessionFile } });
	const look = w.make(main, { children: () => kids });
	await look.start();
	for (let i = 0; i < 3; i++) (w.clock.advance(15_000), await look.poll());
	assert.equal(readRecord(main).notes.slow, undefined);
	activity(w, "aaaa0029", "slow", { phase: "active", latestEvent: "session_start" });
	w.clock.advance(15_000);
	await look.poll();
	assert.deepEqual(readRecord(main).notes.slow, { pane: "wA:p9", terminal: "t-first" });
	w.clock.advance(10 * MIN);
	await look.poll();
	const lists = w.herdr.commands("pane", "list").length;
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.herdr.commands("pane", "list").length, lists, "no look for it any more");
});

test("RD-F001: Herdr names the session of a reopened pane only after the run was offered as gone: its report still comes, once, and no rescue takes its .exit", async (t) => {
	const w = world(), r = reopened(w, "aaaa0030", "ka"), look = w.make(r.main), named = r.pane.agent_session;
	t.after(w.close);
	Object.assign(r.pane, { agent_session: undefined, agent_status: "idle" });
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.match(w.sent[0]!.text, /- builder .*its pi is gone/);
	const lists = () => w.herdr.commands("pane", "list").length, before = lists();
	for (let i = 0; i < 3; i++) (w.clock.advance(15_000), await look.poll());
	assert.equal(lists(), before, "RD-F006: a told run is asked for once a minute");
	w.clock.advance(15_000);
	await look.poll();
	assert.equal(lists(), before + 1);
	r.pane.agent_session = named;
	r.mark();
	r.answers("late but whole");
	writeFileSync(`${r.session}.exit`, JSON.stringify({ type: "done" }));
	const rescue = createRescue({ run: w.herdr.runFor("wA:p1"), now: w.clock.now, stateDir: w.state, file: () => r.main, sleep: w.clock.sleep, active: () => true, tracked: () => new Set(), tell: () => {}, windows: false });
	assert.match((await rescue.call({ sessionPath: r.session }))!.reason, /its report comes to you/);
	w.herdr.panes = w.herdr.panes.filter((p) => p.pane_id !== "wA:p9");
	await look.poll();
	assert.equal(w.sent.length, 2);
	assert.match(w.sent[1]!.text, /\| late but whole/);
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 2, "once");
	assert.equal(look.open(), 0);
});

test("RD-F002: until its first look is done, a start says that a run may still report here", async (t) => {
	const w = world(), main = w.mainFile("aaaa0031");
	t.after(w.close);
	let list = (_: Session[]) => {};
	const look = w.make(main, { sessions: () => new Promise((r) => (list = r)) }), started = look.start();
	assert.equal(look.waits(), true);
	await new Promise((r) => setImmediate(r));
	list([]);
	await started;
	assert.equal(look.waits(), false);
});

test("RD-F004: a pane in a new terminal that nobody can prove holds nobody once it rests, look after look", async (t) => {
	const w = world(), r = reopened(w, "aaaa0032", "kb"), look = w.make(r.main);
	t.after(w.close);
	r.calls();
	Object.assign(r.pane, { agent_status: "idle", processes: [{ pid: 9, name: "pi", argv0: "pi", argv: ["pi"] }, { pid: 10, name: "vim", argv0: "vim", argv: ["vim"] }] });
	await look.start();
	assert.equal(look.waits(), true, "it may still boot");
	w.clock.advance(MIN);
	for (let i = 0; i < 6; i++) {
		await look.poll();
		assert.equal(look.waits(), false, `look ${i}`);
		w.clock.advance(15_000);
	}
});

test("RD-F005: a loop file that cannot be read may name a monitor, a missing one names none", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "psb-loops-")), at = (text: string) => (writeFileSync(join(dir, "loops-s1.json"), text), monitorDue(dir, "s1", 1));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	assert.equal(monitorDue(dir, "s1", 1), false);
	for (const text of ["{", "null", "{}"]) assert.equal(at(text), true, text);
	assert.equal(at('{"loops":[]}'), false);
	assert.equal(at('{"loops":[{"monitorWaitId":"m","status":"active","trigger":{"source":"monitor:done"}}]}'), true);
});

test("a watched worker outlives a day: its activity file moves no more", async (t) => {
	const w = world(), r = reopened(w, "aaaa0025", "k5");
	t.after(w.close);
	await w.make(r.main).start();
	const old = (w.clock.now() - 30 * 3600_000) / 1000;
	utimesSync(join(w.dir, "artifacts", "aaaa0025", "subagent-activity", "k5.json"), old, old);
	r.mark();
	r.answers("a day later");
	writeFileSync(`${r.session}.exit`, JSON.stringify({ type: "done" }));
	await w.make(r.main).start();
	assert.match(w.sent[1]!.text, /\| a day later/);
});

test("offers are held while the park waits, and come after the unpark", async () => {
	const w = world(), main = w.mainFile("aaaa0004");
	w.run("aaaa0004", "r4", "api-worker");
	const park = join(w.dir, "artifacts", "aaaa0004", "straw-boss-park.json");
	writeFileSync(park, JSON.stringify({ v: 1, parked: [{ id: "px", name: "other", session: "/s/other.jsonl", at: "t" }] }));
	const look = w.make(main);
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 0);
	assert.match(w.told.join("\n"), /1 stopped subagent run of this main wait for \/boss unpark/);
	writeFileSync(park, JSON.stringify({ v: 1, parked: [{ id: "px", name: "other", session: "/s/other.jsonl", at: "t", asked: "t2" }] }));
	await look.poll();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /api-worker/);
	w.close();
});

test("after a rotation the successor is told of its predecessor's runs, and the record is written in the predecessor's folder", async () => {
	const w = world(), pred = w.mainFile("aaaa0005"), succ = w.mainFile("aaaa0006");
	w.record(pred, "aaaa0006");
	w.run("aaaa0005", "r5", "api-worker");
	const look = w.make(succ);
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 1);
	assert.equal(readRecord(pred).runs.r5?.state, "offered");
	assert.equal(readRecord(pred).runs.r5?.to, "aaaa0006");
	assert.equal(readRecord(succ).runs.r5, undefined);
	w.close();
});

test("nothing runs off sb's host, and a send that throws is warned once and not repeated", async () => {
	const w = world(), main = w.mainFile("aaaa0007");
	w.run("aaaa0007", "r7", "api-worker");
	const off = w.make(main, { active: () => false });
	await off.start();
	w.clock.advance(MIN);
	await off.poll();
	assert.equal(w.sent.length + w.told.length, 0);
	const broken = w.make(main, { deliver: () => { throw new Error("session replaced"); } });
	await broken.start();
	w.clock.advance(MIN);
	await broken.poll();
	w.run("aaaa0007", "r8", "second");
	w.clock.advance(MIN);
	await broken.poll();
	assert.equal(w.told.filter((t) => /could not tell/.test(t)).length, 1);
	assert.equal(readRecord(main).runs.r7?.state, "offered", "the record was written first");
	w.close();
});

// Adopt (docs/specs/2026-12-01-straggler-rescue.md §5): the adopter's lineage includes the closed main, and its notice waits for its import.
test("an adopter is offered the closed main's runs at once, its notice held until the import, and sent after 10 minutes with the missing-import line", async () => {
	const w = world(), closed = w.mainFile("cccc0001"), adopter = w.mainFile("aaaa0009");
	const r = w.run("cccc0001", "rc", "api-worker");
	const cpath = closeoutPath(w.state, closed);
	writeCloseout(cpath, { v: 1, at: w.clock.now() - 60_000, step: "closed", main: { session: "cccc0001", file: closed, name: "api work", workspace: "wA" }, role: null, lineage: [closed], runs: [{ id: "rc", name: "api-worker", session: r.session, state: "tracked", outcome: "cancelled" }], taken: { how: "adopt", by: "aaaa0009", at: w.clock.now() } });
	updateRecord(closed, (rec) => void (rec.runs.rc = { file: r.session, name: "api-worker", state: "closed-out", at: "t", closeout: closeoutKey(closed) }));
	const entries: unknown[] = [{ type: "custom_message", customType: "subagent_result", details: { id: "rc", error: "cancelled" } }];
	const look = w.make(adopter, { ...adoption(w.state, () => adopter, () => entries, w.clock.now), entries: () => entries });
	await look.start();
	assert.equal(w.sent.length, 0, "held until the import");
	entries.push({ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "port", status: "in_progress", metadata: { herdr: { name: "api-worker", id: "rc", runs: [{ name: "api-worker", id: "rc", session: r.session }] } } }] } });
	await look.poll();
	assert.equal(w.sent.length, 1, "sent once the import is there");
	assert.match(w.sent[0]!.text, /- api-worker .*its pi is gone/);
	assert.doesNotMatch(w.sent[0]!.text, /not imported yet/);

	const w2 = world(), closed2 = w2.mainFile("cccc0002"), adopter2 = w2.mainFile("aaaa0010"), r2 = w2.run("cccc0002", "rd", "doc-fix");
	writeCloseout(closeoutPath(w2.state, closed2), { v: 1, at: w2.clock.now(), step: "closed", main: { session: "cccc0002", file: closed2, name: "x", workspace: "wA" }, role: null, lineage: [closed2], runs: [{ id: "rd", name: "doc-fix", session: r2.session, state: "straggler" }], taken: { how: "adopt", by: "aaaa0010", at: w2.clock.now() } });
	updateRecord(closed2, (rec) => void (rec.runs.rd = { file: r2.session, name: "doc-fix", state: "closed-out", at: "t", closeout: closeoutKey(closed2) }));
	const look2 = w2.make(adopter2, adoption(w2.state, () => adopter2, () => [], w2.clock.now));
	await look2.start();
	w2.clock.advance(5 * 60_000);
	await look2.poll();
	assert.equal(w2.sent.length, 0);
	w2.clock.advance(6 * 60_000);
	await look2.poll();
	assert.equal(w2.sent.length, 1);
	assert.match(w2.sent[0]!.text, /todos are not imported yet, so these rescues are refused until you import them: todo \{"action":"import","session":/);
	w.close();
	w2.close();
});

test("SR-F004: a close-out's survey counts a run offered and not rescued as open, and an adopter's own closed-out run too", async () => {
	const w = world(), main = w.mainFile("aaaa0011");
	w.run("aaaa0011", "ro", "api-worker");
	const look = w.make(main);
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(readRecord(main).runs.ro?.state, "offered");
	assert.ok(["straggler", "confirming"].includes((await w.make(main).survey())!.find((x) => x.run.id === "ro")!.verdict.state));
	const closed = w.mainFile("cccc0011"), adopter = w.mainFile("aaaa0012"), r = w.run("cccc0011", "rx", "doc-fix");
	writeCloseout(closeoutPath(w.state, closed), { v: 1, at: w.clock.now(), step: "closed", main: { session: "cccc0011", file: closed, name: "x", workspace: "wA" }, role: null, lineage: [closed], runs: [{ id: "rx", name: "doc-fix", session: r.session, state: "straggler" }], taken: { how: "adopt", by: "aaaa0012", at: w.clock.now() } });
	updateRecord(closed, (rec) => void (rec.runs.rx = { file: r.session, name: "doc-fix", state: "closed-out", at: "t", closeout: closeoutKey(closed) }));
	const a = adoption(w.state, () => adopter, () => [], w.clock.now);
	assert.equal((await w.make(adopter, { heads: a.heads, mine: a.mine }).survey())!.find((x) => x.run.id === "rx")?.verdict.state, "straggler");
	w.close();
});

test("SR-F005: a mark another writer made while the look waited on Herdr survives the look's write", async () => {
	const w = world(), main = w.mainFile("aaaa0013"), a = w.run("aaaa0013", "ra", "runner");
	w.run("aaaa0013", "rb", "gone");
	updateRecord(main, (r) => void (r.runs.rz = { file: "/s/z.jsonl", name: "z", state: "offered", at: "t" }));
	Object.assign(w.herdr.addPane("wB:p3", "wB:t1"), { agent_status: "idle", agent_session: { value: a.session }, processes: [{ pid: 12, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const run = w.herdr.runFor("wA:p1");
	const look = w.make(main, { run: async (args) => { if (args[1] === "process-info") updateRecord(main, (r) => void (r.runs.rz = { ...r.runs.rz!, state: "rescued", rescuedBy: "n1" })); return run(args); } });
	await look.start();
	assert.equal(readRecord(main).runs.ra?.state, "watching");
	assert.equal(readRecord(main).runs.rz?.state, "rescued", "the rescue's mark stays");
	w.close();
});

test("SR-F006: after a failed send no later run is recorded as told", async () => {
	const w = world(), main = w.mainFile("aaaa0014");
	w.run("aaaa0014", "r1", "first");
	const b = w.run("aaaa0014", "r2", "second");
	utimesSync(b.session, (w.clock.now() + 90_000) / 1000, (w.clock.now() + 90_000) / 1000); // moving until after the failed send
	const look = w.make(main, { deliver: () => { throw new Error("session replaced"); } });
	await look.start();
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(readRecord(main).runs.r1?.state, "offered");
	assert.equal(readRecord(main).runs.r2, undefined, "still confirming at the failed send");
	w.clock.advance(3 * MIN);
	await look.poll();
	await look.poll();
	assert.equal(readRecord(main).runs.r2, undefined);
	w.close();
});

test("SR-F008: an ended or tracked run reads no session file and asks Herdr nothing; a kid launched by a rotated predecessor is noted in its folder", async () => {
	const w = world(), pred = w.mainFile("aaaa0015"), succ = w.mainFile("aaaa0016");
	w.record(pred, "aaaa0016");
	const e = w.run("aaaa0016", "re", "ended");
	Object.assign(w.herdr.addPane("wB:p5", "wB:t1"), { agent_status: "idle", agent_session: { value: e.session }, processes: [{ pid: 5, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const k = w.run("aaaa0015", "rk", "kid");
	Object.assign(w.herdr.addPane("wA:p9", "wA:t1"), { agent_status: "working", agent_session: { value: k.session } });
	const before = scanReads.sessions;
	const look = w.make(succ, { entries: () => [{ type: "custom_message", customType: "subagent_result", details: { id: "re", exitCode: 0 } }], children: () => [{ id: "rk", name: "kid", sessionFile: k.session }] });
	await look.start();
	assert.equal(scanReads.sessions, before, "no session file read");
	assert.equal(w.herdr.commands("pane", "process-info").length, 0);
	assert.equal(readRecord(pred).notes.rk?.pane, "wA:p9", "noted in the launcher's folder");
	w.close();
});

test("SR-F010: a reopened main's parked run stays parked for /boss unpark, and its other closed-out runs are offered while the park waits", async () => {
	const w = world(), main = w.mainFile("aaaa0017"), p = w.run("aaaa0017", "rp", "parked"), q = w.run("aaaa0017", "rq", "other");
	writeCloseout(closeoutPath(w.state, main), { v: 1, at: w.clock.now(), step: "closed", main: { session: "aaaa0017", file: main, name: "x", workspace: "wA" }, role: null, lineage: [main], runs: [], taken: { how: "reopen", by: "tower", at: w.clock.now() } });
	for (const [id, s] of [["rp", p.session], ["rq", q.session]] as const) updateRecord(main, (rec) => void (rec.runs[id] = { file: s, name: id, state: "closed-out", at: "t", closeout: closeoutKey(main) }));
	writeFileSync(join(w.dir, "artifacts", "aaaa0017", "straw-boss-park.json"), JSON.stringify({ v: 1, parked: [{ id: "rp", name: "parked", session: p.session, at: "t" }] }));
	const look = w.make(main, adoption(w.state, () => main, () => [], w.clock.now));
	await look.start();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /- other /);
	assert.doesNotMatch(w.sent[0]!.text, /- parked /);
	w.close();
});

test("live-1: sb's session_start runs before the host's, so the start scan waits until the host is active and the timer runs it then", async () => {
	const w = world(), main = w.mainFile("aaaa0018");
	w.run("aaaa0018", "rl", "late-host");
	let active = false;
	const look = w.make(main, { active: () => active });
	await look.start(); // the placement answered while the host was still pending
	await look.poll();
	assert.equal(w.sent.length, 0);
	active = true; // the host's own session_start made it active
	await look.poll(); // the timer runs the start scan now
	w.clock.advance(MIN);
	await look.poll();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /late-host/);
	w.close();
});

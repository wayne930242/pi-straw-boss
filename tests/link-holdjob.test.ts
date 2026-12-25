import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, test } from "node:test";
import { readAsks, readRun, type RunRecord } from "../src/jobs/ledger.ts";
import { LinkHolder } from "../src/link/holder.ts";
import { JOB_CAP, type JobWire } from "../src/link/jobwire.ts";
import { addEntry, createEntry, type RosterEntry } from "../src/link/roster.ts";
import { LinkStore } from "../src/link/store.ts";
import { createJobs, type KindHandler } from "../src/server/jobops.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { until } from "./link/fakes.ts";
import { clientFor, netOf, TEAM_HEX, writeDevice, writeTeam } from "./link/holder-world.ts";
import { DEVICES, det, LABELS, TEAM, teamKey, view } from "./link/scenario.ts";

// The wire between two holders (docs/specs/2026-12-06-straw-link-later.md §0, §1): a request recorded on both sides, a redelivered run answered from the ledger and not run twice, the answers told to
// the session that asked, a result's file written mode 600. The decision on a `run` itself is tested as a table in jobadmit.test.ts.

const { alice, dave, carol } = DEVICES;
// ---- two holders: alice (attended, the controller), dave (an unattended box that declares v3-unit) ------------------------------------------------

let root = "", relay: FakeRelay;
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "psb-link-holdjob-"));
	relay = new FakeRelay();
});
afterEach(async () => {
	for (const stop of cleanup.splice(0)) await stop();
	rmSync(root, { recursive: true, force: true });
});
const entries: RosterEntry[] = (() => {
	const log: RosterEntry[] = [createEntry({ team: TEAM, founder: alice, label: LABELS.alice, teamKey: teamKey(1), ...det("create") })];
	for (const who of ["dave", "carol"] as const) log.push(addEntry({ state: view(log), signer: alice, record: DEVICES[who], label: LABELS[who], attended: false, ...det(`add-${who}`) }));
	return log;
})();
function rig(who: "alice" | "dave" | "carol", o: { handler?: KindHandler } = {}) {
	const keys = DEVICES[who], dir = join(root, who, "link"), project = join(root, `${who}-projects`), stateDir = join(root, who, "state");
	mkdirSync(project, { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	writeFileSync(join(stateDir, "config.json"), "{}");
	const store = new LinkStore(dir, { alive: () => true });
	store.ensure();
	writeDevice(store, keys, LABELS[who]);
	writeTeam(store, entries, keys);
	const lines: { to: string; text: string; quiet: boolean }[] = [];
	let holder: LinkHolder | undefined;
	const jobs = createJobs({ stateDir, now: () => Date.now(), log: () => {}, holder: () => holder, attended: () => who === "alice", deliver: { deliver: async (a, text, q) => (lines.push({ to: a.session, text, quiet: q?.quiet === true }), a.session) }, ...(o.handler ? { handlers: { job: o.handler } } : {}) });
	holder = new LinkHolder({
		runsOn: () => true, store, isHolder: () => true, attended: () => who === "alice", net: async () => netOf([[`tower-${who}`, `w-${who}`, `label-${who}`, project]]), relay: clientFor(relay),
		config: () => ({ teams: new Map([[TEAM_HEX, { project, share: "status" as const, name: "moldplan" }]]), trust: new Map([[alice.id, "dispatch" as const]]), problems: [] }),
		offer: () => {}, notify: () => {}, backoff: () => 5, drainMs: 20, presenceMs: 60_000, postWaitMs: 2000, capsMs: 3600_000, capsMinMs: 5, jobs: jobs.sink,
	});
	cleanup.push(() => holder!.stop());
	return { holder, stateDir, jobs, lines };
}
/** A job handler that queues what it is given and remembers it. */
function fakeRunner() {
	const admitted: RunRecord[] = [], stopped: string[] = [];
	const h: KindHandler = { names: () => ["v3-unit"], admit: (rec) => (admitted.push(rec), { op: "queued", id: rec.id, position: admitted.length, wait: "room" }), stop: (rec, why) => void stopped.push(`${rec.id}:${why}`) };
	return { h, admitted, stopped };
}
const caller = { session: "s-work-on", name: "work-on", ws: "w1" };

test("a job crosses: sent and recorded, queued as a quiet note, the result's file written mode 600 and told in one line; a redelivered run is answered again and not run twice", async () => {
	relay.addTeam(TEAM, [alice.id, dave.id, carol.id], entries);
	const runner = fakeRunner(), a = rig("alice"), d = rig("dave", { handler: runner.h });
	await Promise.all([a.holder.start(), d.holder.start()]);
	await until(() => a.holder.capsFor(TEAM_HEX, dave.id).includes(JOB_CAP), 3000, "the box's caps");
	const sent = await a.jobs.op({ action: "run", device: "ci-box", job: "v3-unit", ref: "feat/x", why: "full unit gate", tier: "high" }, caller);
	assert.equal(sent.ok, true, JSON.stringify(sent));
	assert.match(String(sent.text), /^J1 sent to ci-box \([0-9a-z]{6}\)\./);
	await until(() => a.lines.length === 1, 3000, "the queued note");
	assert.ok(a.jobs.waking?.().has(caller.session), "a queued job will wake its requester");
	assert.deepEqual(a.lines[0], { to: "s-work-on", text: "link_job J1 «v3-unit» on ci-box: queued 1st, waits for room on the box.", quiet: true });
	const id = String(sent.id), rec = readRun(d.stateDir, id)!;
	assert.deepEqual([rec.state, rec.from, rec.request.name, rec.request.ref, rec.request.tier, rec.request.by, rec.last?.op], ["queued", alice.id, "v3-unit", "feat/x", "high", "work-on", "queued"]);
	// The relay delivers the run again: the box sends its last answer and admits nothing.
	assert.deepEqual(d.jobs.sink.ledger(alice.id, id).existing, { from: alice.id, last: { op: "queued", id, position: 1, wait: "room" } });
	const gz = gzipSync(Buffer.from("...\nFailed! 3 failed, 812 passed\n"));
	d.jobs.send(rec, { op: "result", id, outcome: "fail", exit: 1, ms: 372_000, sha: "a1b2c3d4e5f6".padEnd(40, "0"), line: "Failed! 3 failed, 812 passed", file: { name: "out", bytes: 33, sha256: createHash("sha256").update(gz).digest("hex"), gz, truncated: false } });
	await until(() => a.lines.length === 2, 3000, "the result");
	assert.match(a.lines[1]!.text, /^link_job J1 «v3-unit» on ci-box @a1b2c3d4e5f6: fail \(exit 1\) in 6m12s · Failed! 3 failed, 812 passed · log \S+\/jobs\/in\/[0-9a-f]{32}\/out\.log$/);
	assert.equal(a.lines[1]!.quiet, false, "a result wakes the session");
	assert.ok(!a.jobs.waking().has(caller.session));
	const ask = readAsks(a.stateDir)[0]!, path = ask.result!.file!.path;
	assert.equal(readFileSync(path, "utf8"), "...\nFailed! 3 failed, 812 passed\n");
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(runner.admitted.length, 1);
	const status = await a.jobs.op({ action: "status", id: "J1" }, caller);
	assert.match(String(status.text), /fail \(exit 1\)/);
	assert.match(String((await a.jobs.op({ action: "cancel", id: "J1" }, caller)).error), /J1 has ended/);
});

test("refused before anything goes: a device with no job.v1, an attended device, no why; refused by the box with its reason, which the session is told; cancel reaches the runner's handler", async () => {
	relay.addTeam(TEAM, [alice.id, dave.id, carol.id], entries);
	const runner = fakeRunner(), a = rig("alice"), d = rig("dave", { handler: runner.h }), c = rig("carol");
	await Promise.all([a.holder.start(), d.holder.start(), c.holder.start()]);
	await until(() => a.holder.capsFor(TEAM_HEX, dave.id).includes(JOB_CAP) && a.holder.capsFor(TEAM_HEX, carol.id).includes(JOB_CAP), 3000, "the caps");
	assert.match(String((await d.jobs.op({ action: "run", device: "alice-mac", job: "v3-unit", ref: "main", why: "x" }, caller)).error), /unattended device sends no jobs/);
	assert.match(String((await a.jobs.op({ action: "run", device: "ci-box", job: "v3-unit", ref: "main", why: " " }, caller)).error), /say why/);
	const none = await a.jobs.op({ action: "run", device: "carol-pc", job: "v3-unit", ref: "main", why: "x" }, caller);
	assert.equal(none.ok, true, "carol takes the wire but declares no jobs");
	await until(() => a.lines.some((l) => /refused/.test(l.text)), 3000, "carol's refusal");
	assert.match(a.lines.find((l) => /refused/.test(l.text))!.text, /^link_job J1 «v3-unit» on carol-pc: refused · that box declares no jobs \(config\.json jobs\)$/);
	const sent = await a.jobs.op({ action: "run", device: "ci-box", job: "build", ref: "main", why: "x" }, caller);
	await until(() => a.lines.filter((l) => /refused/.test(l.text)).length === 2, 3000, "dave's refusal");
	assert.match(a.lines.at(-1)!.text, /J2 «build» on ci-box: refused · that box declares no job build; it declares v3-unit/);
	assert.ok(sent.ok);
	const third = await a.jobs.op({ action: "run", device: "ci-box", job: "v3-unit", ref: "main", why: "x" }, caller);
	await until(() => runner.admitted.length === 1, 3000, "admitted");
	assert.match(String((await a.jobs.op({ action: "cancel", id: "J3" }, { ...caller, session: "someone-else" })).error), /You sent no request J3/);
	assert.ok((await a.jobs.op({ action: "cancel", id: "J3" }, caller)).ok);
	await until(() => runner.stopped.length === 1, 3000, "the cancel");
	assert.deepEqual(runner.stopped, [`${String(third.id)}:cancelled`]);
	const listed = await a.jobs.op({ action: "list", device: "ci-box" }, caller);
	assert.match(String(listed.text), /^ci-box \([0-9a-z]{6}\) serves: v3-unit \(job\)\.$/);
});

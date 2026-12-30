import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, test } from "node:test";
import { readRun, type RunRecord, runWork, transition, writeRun } from "../src/jobs/ledger.ts";
import type { JobWire } from "../src/link/jobwire.ts";
import { capDir, type DeviceCap } from "../src/capacity.ts";
import { createReservations } from "../src/capres.ts";
import { claimItem, findItem, poolKey, postItem, returnItem } from "../src/pool/store.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { admitPoints } from "../src/workercap.ts";
import type { Look, Procs, Tracked } from "../src/jobs/proc.ts";
import { createJobRunner, jobEnv, jobOwner, QUEUE_MS, summaryOf } from "../src/server/jobrun.ts";

// A box's runner (docs/specs/2026-12-06-straw-link-later.md §1): admission against the device's budget leaves a job queued, the queue goes by tier then time, the fetch and worktree come before the
// detached `job exec`, which a pool script claim counts; an exit.json ends it (pass or fail, the worktree removed either way), the time limit reaps it, a restarted runner adopts a live process
// (by pid and start time, or by its owner marker) and ends one that died without an exit code. Git, the process lifecycle (jobs/proc.ts, tested in jobproc.test.ts) and the clock are the test's.

import {saveReportMarks} from '../src/server/boxnotice.ts';
function drain(){const at=Date.now();saveReportMarks(join(stateDir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:FROM,at,until:at+600000}}});}
test('a drain refuses a queued job with the deadline, not a running job',async()=>{
 const r=rig(),first=queue(r);await r.runner.tick();const second=queue(r);drain();await r.runner.tick();
 assert.equal(readRun(stateDir,first.id)?.state,'running');assert.equal(r.starts.length,1);assert.equal(r.stops.length,0);
 assert.equal(readRun(stateDir,second.id)?.state,'refused');assert.match(JSON.stringify(r.sent),/drain.*until/);
});
test('a drain during fetch refuses before spawn and cleans the worktree',async()=>{
 let finish!:()=>void;const r=rig({fetchGate:new Promise<void>(resolve=>{finish=resolve;})}),job=queue(r),pass=r.runner.tick();
 await settle();drain();finish();await pass;assert.equal(r.starts.length,0);assert.equal(readRun(stateDir,job.id)?.state,'refused');assert.equal(r.git.at(-1)?.[1],'remove');
});
const SHA = "a1b2c3d4e5f6".padEnd(40, "0"), FROM = "gr2q7gf5lh6pzfdnurnkvputhe";
let root = "", stateDir = "", project = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "psb-jobrun-"));
	stateDir = join(root, "state");
	project = join(root, "rest-api-v3");
	mkdirSync(stateDir, { recursive: true });
	mkdirSync(project, { recursive: true });
	config(4, { points: 2 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function config(budget: number | undefined, job: Record<string, unknown> = {}) {
	writeFileSync(join(stateDir, "config.json"), JSON.stringify({ ...(budget !== undefined ? { capacity: { budget } } : {}), jobs: { "v3-unit": { repo: "rest-api-v3", argv: ["scripts/agent/gate.sh", "unit"], class: "test", timeoutMin: 1, summary: "^(Passed|Failed)!.*", ...job } } }));
}
/** The records that were looked at. */
const asked: Tracked[] = [];
/** The process table of the test: each live pid with its start time, and the processes carrying an owner marker. */
function fakeProcs(live: Map<number, string>, owned: Map<string, number>, starts: string[][], vars: NodeJS.ProcessEnv[], atStart: (RunRecord | undefined)[], stops: { pid: number; started: string }[]): Procs {
	let pid = 4000;
	const lookOne = (r: Tracked): Look => {
		asked.push(r);
		if (r.pid !== undefined && r.started !== undefined) return live.get(r.pid) === r.started ? { state: "live", ref: { pid: r.pid, started: r.started } } : { state: "gone" };
		const p = owned.get(r.owner);
		return p !== undefined && live.has(p) && (r.pid === undefined || r.pid === p) ? { state: "live", ref: { pid: p, started: live.get(p)! } } : { state: "gone" };
	};
	return {
		start: (spec, on) => {
			on.mark();
			starts.push(spec.args.slice(0, 5));
			vars.push(spec.env);
			atStart.push(readRun(stateDir, spec.args[4]!));
			live.set(++pid, `start-${pid}`);
			owned.set(spec.owner, pid);
			on.pid(pid);
			on.started(`start-${pid}`);
			return { pid, on: () => undefined } as never;
		},
		look: async (recs) => recs.map(lookOne),
		stop: async (ref) => void stops.push(ref),
		stopChild: () => {},
	};
}
function rig(o: { fetchFails?: boolean; live?: Map<number, string>; owned?: Map<string, number>; fetchGate?: Promise<void>; owners?: { hellos: unknown[]; byes: string[] } } = {}) {
	let t = Date.now();
	const sent: JobWire[] = [], git: string[][] = [], starts: string[][] = [], vars: NodeJS.ProcessEnv[] = [], atStart: (RunRecord | undefined)[] = [], stops: { pid: number; started: string }[] = [];
	const live = o.live ?? new Map<number, string>(), owned = o.owned ?? new Map<string, number>();
	const runner = createJobRunner({
		stateDir, now: () => t, log: () => {}, send: (_rec, m) => void sent.push(m), project: () => project, allowed: () => undefined, cli: "cli.mjs", env: { PATH: "/bin", PI_SUBAGENT_ID: "x", HERDR_PANE_ID: "p", KEEP: "1" },
		git: async (args) => { git.push(args); if (args[0] === "fetch" && o.fetchGate) await o.fetchGate; if (o.fetchFails && args[0] === "fetch") throw new Error("git fetch failed: couldn't find remote ref"); return args[0] === "rev-parse" ? SHA : ""; },
		procs: fakeProcs(live, owned, starts, vars, atStart, stops), worktreeOf: (_repo, id) => join(root, "wt", id.slice(0, 8)),
		...(o.owners ? { owner: { hello: (h: unknown) => void o.owners!.hellos.push(h), bye: (id: string) => void o.owners!.byes.push(id) } } : {}),
	});
	return { runner, sent, git, starts, stops, live, owned, envs: vars, atStart, advance: (ms: number) => void (t += ms) };
}
let n = 0;
const settle = () => new Promise((done) => setImmediate(done));
function queue(r: ReturnType<typeof rig>, tier: RunRecord["request"]["tier"] = "normal"): RunRecord {
	const id = (++n).toString(16).padStart(32, "0"), rec: RunRecord = { v: 1, id, kind: "job", team: "t", from: FROM, fromLabel: "alice-mac", request: { kind: "job", name: "v3-unit", ref: "feat/x", why: "gate", tier, by: "work-on" }, sentAt: Date.now(), at: Date.now() + n, state: "queued" };
	writeRun(stateDir, rec);
	assert.equal(r.runner.admit(rec).op, "queued");
	return rec;
}
const ended = (id: string, code: number | null, out: string) => {
	mkdirSync(runWork(stateDir, id), { recursive: true });
	writeFileSync(join(runWork(stateDir, id), "out.log"), out);
	writeFileSync(join(runWork(stateDir, id), "exit.json"), JSON.stringify({ code, signal: null, at: Date.now() + 372_000 }));
};

test("a job runs: fetch, worktree, detached job exec without pi's variables, a pool claim; its exit ends it with the summary line and the log, the worktree removed and the claim done", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	assert.deepEqual(r.git.map((a) => a.slice(0, 2)), [["fetch", "--no-tags"], ["rev-parse", "FETCH_HEAD"], ["worktree", "add"]]);
	assert.deepEqual(r.starts, [["cli.mjs", "job", "exec", "--id", rec.id]]);
	assert.deepEqual([r.atStart[0]?.state, typeof r.atStart[0]?.starting, r.atStart[0]?.pid], ["running", "number", undefined], "marked starting before the spawn, with no pid yet");
	assert.deepEqual([r.envs[0]!.PI_SUBAGENT_ID, r.envs[0]!.HERDR_PANE_ID, r.envs[0]!.KEEP, r.envs[0]!.SB_TIER, r.envs[0]!.STRAW_BOSS_OWNER], [undefined, undefined, "1", "normal", `job-${rec.id.slice(0, 8)}`]);
	const running = readRun(stateDir, rec.id)!;
	assert.deepEqual([running.state, running.sha, running.pid, running.started, running.starting, running.job?.argv], ["running", SHA, 4001, "start-4001", undefined, ["scripts/agent/gate.sh", "unit"]]);
	assert.equal(findItem(stateDir, running.claim!.item)?.item.claim?.by, `script:job-${rec.id.slice(0, 8)}`, "the device row counts it as a script claim");
	await r.runner.tick();
	assert.equal(r.sent.length, 0, "running, nothing to say");
	ended(rec.id, 0, "build\nPassed! 812 passed\ncleanup\n");
	await r.runner.tick();
	const m = r.sent[0] as Extract<JobWire, { op: "result" }>;
	assert.deepEqual([m.outcome, m.exit, m.sha, m.line], ["pass", 0, SHA, "Passed! 812 passed"]);
	assert.ok(m.ms >= 372_000 && m.ms < 400_000, `${m.ms} ms: from the start to the exit`);
	assert.equal(gunzipSync(m.file!.gz).toString(), "build\nPassed! 812 passed\ncleanup\n");
	assert.deepEqual(r.git.at(-1)!.slice(0, 3), ["worktree", "remove", "--force"]);
	assert.equal(readRun(stateDir, rec.id)!.state, "done");
	assert.equal(findItem(stateDir, running.claim!.item)?.item.state, "done");
});

test("a failing job says fail with its exit code and still removes its worktree; a fetch that fails refuses the job with the ref named", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	ended(rec.id, 1, "Failed! 3 failed, 812 passed\n");
	await r.runner.tick();
	assert.deepEqual([(r.sent[0] as { outcome: string }).outcome, (r.sent[0] as { exit: number }).exit, (r.sent[0] as { line: string }).line], ["fail", 1, "Failed! 3 failed, 812 passed"]);
	assert.equal(r.git.at(-1)![1], "remove");
	await new Promise((done) => setImmediate(done));
	await r.runner.tick(); // the first runner's last look, before a second runner shares the folder
	const f = rig({ fetchFails: true }), bad = queue(f);
	await f.runner.tick();
	assert.deepEqual(f.sent, [{ op: "refused", id: bad.id, why: "ref feat/x not found on origin of rest-api-v3" }]);
	assert.equal(f.starts.length, 0);
});

test("admission: no room leaves the job queued, the queue goes by tier then time, and a job queued past 120 minutes is refused with the admission's words", async () => {
	config(1, { points: 2 });
	const r = rig(), low = queue(r, "low");
	await r.runner.tick();
	assert.equal(readRun(stateDir, low.id)!.state, "queued");
	assert.equal(r.starts.length, 0);
	config(2, { points: 2 });
	const high = queue(r, "high");
	await r.runner.tick();
	assert.deepEqual(r.starts.map((a) => a[4]), [high.id], "the high job first, though it came later; the low one waits behind it for room");
	assert.equal(readRun(stateDir, low.id)!.state, "queued");
	r.advance(QUEUE_MS + 60_000);
	await r.runner.tick();
	const refused = r.sent.find((m) => m.op === "refused") as { why: string } | undefined;
	assert.match(refused!.why, /^not started in 120 minutes: the device runs .* capacity points/);
});

const holdsSlot = (id: string, at: number) => (mkdirSync(runWork(stateDir, id), { recursive: true }), writeFileSync(join(runWork(stateDir, id), "slot.json"), JSON.stringify({ at })));

test("the time limit reaps the job's process by its pid and start time and says timeout once it is gone; a cancel of a queued job refuses it", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	holdsSlot(rec.id, Date.now());
	r.advance(61_000);
	await r.runner.tick();
	assert.deepEqual(r.stops, [{ pid: 4001, started: "start-4001" }]);
	assert.equal(readRun(stateDir, rec.id)!.stopped, "timeout");
	r.live.delete(4001);
	await r.runner.tick();
	assert.deepEqual([(r.sent[0] as { outcome: string }).outcome, r.sent[0]!.op], ["timeout", "result"]);
	config(0.5);
	const waiting = queue(r);
	r.runner.stop(readRun(stateDir, waiting.id)!, "cancelled");
	assert.deepEqual(r.sent.at(-1), { op: "refused", id: waiting.id, why: "cancelled by its sender" });
});

test("a restarted runner adopts a live job, ends one whose pid died without an exit code, and a cancel of a running one reads error: cancelled", async () => {
	const r = rig(), a = queue(r);
	await r.runner.tick();
	const again = rig();
	again.live.set(4001, "start-4001");
	await again.runner.tick();
	assert.equal(again.sent.length, 0, "alive: waits for its exit.json");
	again.live.delete(4001);
	await again.runner.tick();
	assert.deepEqual([(again.sent[0] as { outcome: string }).outcome, (again.sent[0] as { line: string }).line], ["error", "the runner ended without an exit code"]);
	const b = queue(r);
	await r.runner.tick();
	r.runner.stop(readRun(stateDir, b.id)!, "cancelled");
	await r.runner.tick();
	assert.deepEqual(r.stops.at(-1), { pid: readRun(stateDir, b.id)!.pid, started: readRun(stateDir, b.id)!.started });
	ended(b.id, null, "half\n");
	await r.runner.tick();
	const m = r.sent.at(-1) as { outcome: string; line: string };
	assert.deepEqual([m.outcome, m.line], ["error", "cancelled · half"]);
	void a;
});

test("a pid another process holds now is not the job's: its start time differs, so nothing is stopped and the job ends as gone (review RV-F001)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	const again = rig({ live: new Map([[4001, "start-of-another-process"]]) }); // a reboot or a long sleep: the pid was reused
	again.runner.stop(readRun(stateDir, rec.id)!, "cancelled");
	again.advance(61_000);
	await again.runner.tick();
	assert.deepEqual(again.stops, [], "no signal reaches the other process");
	assert.deepEqual([(again.sent[0] as { outcome: string }).outcome, (again.sent[0] as { line: string }).line], ["error", "cancelled"]);
});

test("a server that stopped between the spawn and the pid's record: the next one finds job exec by its owner marker and adopts it, or ends the job when none carries it (review RV-F006)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	const { pid: _p, started: _s, ...lost } = readRun(stateDir, rec.id)!;
	writeRun(stateDir, { ...lost, starting: lost.startedAt });
	const again = rig({ live: new Map([[4001, "start-4001"]]), owned: new Map([[jobOwner(rec), 4001]]) });
	await again.runner.tick();
	assert.deepEqual([readRun(stateDir, rec.id)!.pid, readRun(stateDir, rec.id)!.started, readRun(stateDir, rec.id)!.starting, again.sent.length], [4001, "start-4001", undefined, 0]);
	writeRun(stateDir, { ...lost, starting: lost.startedAt });
	const none = rig();
	await none.runner.tick();
	assert.deepEqual([(none.sent[0] as { outcome: string }).outcome, (none.sent[0] as { line: string }).line], ["error", "the runner ended without an exit code"]);
});

test("a running job's points count once: the admission's reservation is held under its pool claim's key, which a row that counts the claim retires (review RV-F002)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	const claim = findItem(stateDir, readRun(stateDir, rec.id)!.claim!.item)!.item.claim!, dir = capDir(join(stateDir, "board"));
	const booked = readdirSync(join(dir, "_reserved")).map((f) => JSON.parse(readFileSync(join(dir, "_reserved", f), "utf8")) as { worker: string; launched: boolean; points: number });
	assert.deepEqual(booked.map((b) => [b.worker, b.launched, b.points]), [[`pool:${claim.uid}`, true, 2]]);
	const row = { at: Date.now() + 1000, points: 2, pool: { claims: [{ uid: claim.uid, by: claim.by, points: 2 }] } } as DeviceCap;
	assert.ok("id" in admitPoints({ room: () => row, store: createReservations(dir, Date.now) }, 4, 2, { session: "s", worker: "w" }), "the job's 2 points once, so 2 more fit a budget of 4");
});

test("a record changes only from the states its writer expects: one that moved on is not written back over (review RV2-F003)", async () => {
	const r = rig(), rec = queue(r);
	assert.ok(transition(stateDir, rec.id, ["queued"], { state: "refused", endedAt: 1 }));
	assert.equal(transition(stateDir, rec.id, ["queued"], { state: "running" }), undefined);
	assert.equal(readRun(stateDir, rec.id)!.state, "refused");
});

test("a cancel during the fetch wins: the job is refused once, nothing starts, the worktree goes and the reservation is dropped (review RV2-F003)", async () => {
	let open: () => void = () => {};
	const gate = new Promise<void>((done) => (open = done)), r = rig({ fetchGate: gate }), rec = queue(r);
	const pass = r.runner.tick();
	await settle();
	assert.equal(readRun(stateDir, rec.id)!.state, "queued", "fetching");
	r.runner.stop(readRun(stateDir, rec.id)!, "cancelled");
	open();
	await pass;
	await r.runner.tick();
	assert.deepEqual(r.sent, [{ op: "refused", id: rec.id, why: "cancelled by its sender" }]);
	assert.deepEqual([r.starts.length, readRun(stateDir, rec.id)!.state, r.git.at(-1)!.slice(0, 3)], [0, "refused", ["worktree", "remove", "--force"]]);
	const dir = capDir(join(stateDir, "board"));
	assert.deepEqual((() => { try { return readdirSync(join(dir, "_reserved")); } catch { return []; } })(), [], "the admission's reservation is dropped");
});

test("one owner ends a job's pool claim: the pool watch leaves it whatever its pid and lease, the runner's end finishes it, and an item returned open with the job's uid is removed (review RV2-F001)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	const claim = readRun(stateDir, rec.id)!.claim!;
	const watch = createPoolWatch({ stateDir, now: () => Date.now() + 3 * 3_600_000, log: () => {}, tell: async () => true, tellTower: async () => true, tellHead: async () => true, live: () => new Set(), cwdOf: () => project });
	await watch.tick([], []);
	assert.equal(findItem(stateDir, claim.item)!.item.state, "claimed", "its lease ran out and its pid is not this machine's, yet the watch leaves a job's claim");
	r.live.delete(4001);
	await r.runner.tick();
	assert.equal(findItem(stateDir, claim.item)!.item.state, "done");
	const b = queue(r);
	await r.runner.tick();
	const bc = readRun(stateDir, b.id)!.claim!;
	assert.ok(returnItem(stateDir, bc.key, bc.item, { n: bc.n, now: Date.now(), why: "returned by an older build's watch" }));
	r.live.delete(readRun(stateDir, b.id)!.pid!);
	await r.runner.tick();
	assert.equal(findItem(stateDir, bc.item), undefined, "no open item is left to be offered as work");
});

test("the time limit counts from when heavy run holds the slot, not from the start of the slot wait (review RV2-F009)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	r.advance(30 * 60_000); // 30 minutes waiting for a heavy slot, with a limit of 1 minute
	await r.runner.tick();
	assert.deepEqual([r.stops.length, readRun(stateDir, rec.id)!.stopped], [0, undefined]);
	holdsSlot(rec.id, Date.now() + 30 * 60_000);
	r.advance(30_000);
	await r.runner.tick();
	assert.equal(r.stops.length, 0, "30 s into its minute");
	r.advance(31_000);
	await r.runner.tick();
	assert.equal(readRun(stateDir, rec.id)!.stopped, "timeout");
});

test("a box's job rows go to the team's controllers only when its policy shares status, as other unit rows (review RV2-F008)", async () => {
	const r = rig();
	queue(r);
	assert.deepEqual(r.runner.units("t", "presence"), []);
	assert.deepEqual(r.runner.units("t", undefined), []);
	assert.deepEqual(r.runner.units("t", "status").map((u) => u.unit), ["job v3-unit"]);
});

test("job exec is an owner in the server's registry once its start time is known, and says bye at its end, so what it started is reaped (review RV2-F007)", async () => {
	const owners = { hellos: [] as unknown[], byes: [] as string[] }, r = rig({ owners }), rec = queue(r);
	await r.runner.tick();
	assert.deepEqual(owners.hellos, [{ pid: 4001, started: "start-4001", id: jobOwner(rec), cwd: join(root, "wt", rec.id.slice(0, 8)) }]);
	ended(rec.id, 0, "Passed!\n");
	await r.runner.tick();
	assert.deepEqual(owners.byes, [jobOwner(rec)]);
});

test("the runner's look ends a job claim whose run record is gone or ended, the fallback the pool watch no longer gives; a running job's claim stays (review RV3-F002)", async () => {
	const r = rig(), live = queue(r);
	await r.runner.tick();
	const claimOf = (id8: string) => {
		const it = postItem(stateDir, { project, task: { subject: "job v3-unit", points: 1 }, by: `script:job-${id8}`, now: Date.now() });
		claimItem(stateDir, poolKey(project).key, it.id, { by: `script:job-${id8}`, now: Date.now(), pid: 4999, lease: Date.now() + 60_000 });
		return it.id;
	};
	const gone = claimOf("deadbeef"), ended = `cafe${(++n).toString(16).padStart(28, "0")}`;
	writeRun(stateDir, { v: 1, id: ended, kind: "job", team: "t", from: FROM, fromLabel: "a", request: { kind: "job", name: "v3-unit", ref: "x", why: "", tier: "low", by: "" }, sentAt: 0, at: 0, state: "refused" });
	const refused = claimOf(ended.slice(0, 8));
	await r.runner.tick();
	assert.deepEqual([findItem(stateDir, gone)!.item.state, findItem(stateDir, refused)!.item.state, findItem(stateDir, gone)!.item.claim?.by], ["done", "done", undefined]);
	assert.equal(findItem(stateDir, readRun(stateDir, live.id)!.claim!.item)!.item.state, "claimed", "the running job's own claim is left");
});

test("a job adopted by its owner marker becomes an owner in the registry then (review RV3-F002 follow-up)", async () => {
	const r = rig(), rec = queue(r);
	await r.runner.tick();
	const { pid: _p, started: _s, ...lost } = readRun(stateDir, rec.id)!;
	writeRun(stateDir, { ...lost, starting: lost.startedAt });
	const owners = { hellos: [] as unknown[], byes: [] as string[] };
	await rig({ live: new Map([[4001, "start-4001"]]), owned: new Map([[jobOwner(rec), 4001]]), owners }).runner.tick();
	assert.deepEqual(owners.hellos, [{ pid: 4001, started: "start-4001", id: jobOwner(rec), cwd: join(root, "wt", rec.id.slice(0, 8)) }]);
});

test("summaryOf takes the last line the regex matches, else the last line; jobEnv keeps SB_TIER", () => {
	assert.equal(summaryOf("Passed! 1\nx\nFailed! 2\ny\n", "^(Passed|Failed)!"), "Failed! 2");
	assert.equal(summaryOf("a\n\nb\n\n"), "b");
	assert.equal(summaryOf("a\n", "(bad"), "a");
	assert.equal(jobEnv({ SB_TIER: "low" }, { request: { tier: "urgent" }, id: "0".repeat(32) } as RunRecord).SB_TIER, "urgent");
	assert.equal(Object.keys(jobEnv({ SB_SESSION_PROJECT: "web", SB_SESSION_PID: "42", SB_TOP_SESSION: "main-1" }, { request: { tier: "low" }, id: "0".repeat(32) } as RunRecord)).some((k) => /^SB_(?:SESSION_|TOP_)/.test(k)), false, "a job is of no session, nor of its project");
});

test("job exec runs the program through heavy run in the worktree, logs its output without heavy run's progress lines, and writes exit.json", async () => {
	const { runJobExec } = await import("../src/jobs/exec.ts");
	const cli = join(root, "fake-cli.mjs"), wt = join(root, "wt");
	mkdirSync(wt, { recursive: true });
	writeFileSync(cli, `const a = process.argv.slice(2); console.log(JSON.stringify({ progress: { message: "waiting" } })); console.log("args " + a.slice(0, 2).join(" ") + " -- " + a.slice(a.indexOf("--") + 1).join(" ")); console.log("cwd " + process.cwd()); console.log("slot " + process.env.SB_HEAVY_SLOT_FILE); console.error("warn"); process.exit(3);\n`);
	const id = "f".repeat(32);
	const item = postItem(stateDir, { project, task: { subject: "job v3-unit", points: 1 }, by: "script:job-ffffffff", now: Date.now() }), key = poolKey(project).key;
	const got = claimItem(stateDir, key, item.id, { by: "script:job-ffffffff", now: Date.now(), pid: process.pid, lease: Date.now() + 60_000 }) as { n: number };
	writeRun(stateDir, { v: 1, id, kind: "job", team: "t", from: FROM, fromLabel: "a", request: { kind: "job", name: "v3-unit", ref: "main", why: "", tier: "low", by: "" }, sentAt: 0, at: 0, state: "running", worktree: wt, job: { repo: "r", argv: ["gate.sh", "unit"], class: "test", points: 1, timeoutMin: 1, keep: false }, claim: { key, item: item.id, n: got.n } });
	mkdirSync(runWork(stateDir, id), { recursive: true });
	const errs: string[] = [];
	assert.equal(await runJobExec(["exec", "--id", id], { stateDir, env: { PATH: process.env.PATH }, err: (t) => void errs.push(t), cli, signals: () => {} }), 0);
	const { readFileSync, realpathSync } = await import("node:fs");
	const log = readFileSync(join(runWork(stateDir, id), "out.log"), "utf8");
	assert.ok(!log.includes("progress"), log);
	assert.match(log, /^args heavy run -- gate\.sh unit$/m);
	assert.ok(log.includes(`cwd ${realpathSync(wt)}`) || log.includes(`cwd ${wt}`), log);
	assert.match(log, /warn/);
	assert.ok(log.includes(`slot ${join(runWork(stateDir, id), "slot.json")}`), "heavy run is told where to write the end of its wait (review RV3-F001)");
	assert.equal(JSON.parse(readFileSync(join(runWork(stateDir, id), "exit.json"), "utf8")).code, 3);
	assert.equal(findItem(stateDir, item.id)!.item.state, "done", "job exec finishes its own pool claim right after exit.json (review RV2-F001)");
	assert.equal(await runJobExec(["exec", "--id", "0".repeat(32)], { stateDir, env: {}, err: (t) => void errs.push(t) }), 1);
	assert.equal(await runJobExec(["run"], { stateDir, env: {}, err: (t) => void errs.push(t) }), 2);
});

test("a job's record keeps its birth, a look is given it, and a start time text that stepped is no new process to the owner registry", async () => {
	const owners = { hellos: [] as unknown[], byes: [] as string[] }, r = rig({ owners }), rec = queue(r);
	await r.runner.tick();
	writeRun(stateDir, { ...readRun(stateDir, rec.id)!, birth: "b:1" });
	asked.length = 0;
	const hellos = owners.hellos.length, stepped: Procs["look"] = async (recs) => recs.map((x) => (asked.push(x), { state: "live", ref: { pid: 4001, started: "stepped", birth: "b:1" } }));
	const runner = createJobRunner({ stateDir, now: Date.now, log: () => {}, send: () => {}, project: () => project, allowed: () => undefined, cli: "cli.mjs", env: {}, git: async () => "", procs: { start: () => assert.fail("no start"), look: stepped, stop: async () => {}, stopChild: () => {} }, owner: { hello: (h) => void owners.hellos.push(h), bye: () => {} } });
	await runner.tick();
	assert.deepEqual(asked.map((x) => [x.pid, x.started, x.birth]), [[4001, "start-4001", "b:1"]]);
	assert.deepEqual([owners.hellos.length, readRun(stateDir, rec.id)!.started], [hellos, "start-4001"]);
	writeRun(stateDir, { ...readRun(stateDir, rec.id)!, started: undefined, birth: undefined });
	await runner.tick();
	assert.deepEqual([(owners.hellos.at(-1) as { birth?: string }).birth, readRun(stateDir, rec.id)!.birth], ["b:1", "b:1"], "found by its marker: the record and the registry get the birth");
});

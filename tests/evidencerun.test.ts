import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, test } from "node:test";
import { readEvidence } from "../src/jobs/config.ts";
import { jobsDir, readRun, readRuns, type RunRecord, runWork, writeRun } from "../src/jobs/ledger.ts";
import type { JobWire } from "../src/link/jobwire.ts";
import { createApproval } from "../src/server/evidenceapprove.ts";
import { createProcs } from "../src/jobs/proc.ts";
import { birthOf } from "../src/procs/birth.ts";
import { createEvidence, evidenceOwner, fitGzip, type EvidenceDeps } from "../src/server/evidencerun.ts";
import { until } from "./link/fakes.ts";

// The device that serves evidence runs an approved query (docs/specs/2026-12-06-straw-link-later.md §2 "Who runs it"): the target's program with the query on stdin or in `{file}`, stdout cut at
// maxBytes with a marker, stderr's first line on a failure (URL userinfo blanked), a time limit, two at a time, a header on the result file, and an audit line with no query text. The programs are
// small Node scripts.

let root = "", stateDir = "", n = 0;
const sent: { rec: RunRecord; m: JobWire }[] = [];
beforeEach(() => {
	root = mkdtempSync(join(process.env.SB_TEST_ROOT ?? tmpdir(), "psb-evidencerun-")); // inside the run's root: the kill guard lets its children be signalled
	stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	sent.length = 0;
	const script = (name: string, body: string) => (writeFileSync(join(root, name), body), join(root, name));
	const echo = script("echo.mjs", `let q = ""; process.stdin.on("data", (b) => (q += b)); process.stdin.on("end", () => { console.log("rows for: " + q.trim()); for (let i = 0; i < 3; i++) console.log("row " + i); });\n`);
	const file = script("file.mjs", `import { readFileSync } from "node:fs"; console.log("file says: " + readFileSync(process.argv[2], "utf8").trim());\n`);
	const big = script("big.mjs", `process.stdout.write("x".repeat(5000));\n`);
	const fail = script("fail.mjs", `console.error("psql: could not connect to postgres://reader:hunter2@db.example/ws01"); console.error("second"); process.exit(2);\n`);
	const stubborn = script("stubborn.mjs", `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);\n`);
	const slow = script("slow.mjs", `setInterval(() => {}, 1000);\n`), quick = script("quick.mjs", `setTimeout(() => console.log("done"), 400);\n`);
	const node = process.execPath;
	writeFileSync(join(stateDir, "config.json"), JSON.stringify({ evidence: { targets: {
		echo: { argv: [node, echo], approve: "auto" }, file: { argv: [node, file, "{file}"], stdin: "file", approve: "auto" }, big: { argv: [node, big], approve: "auto", maxBytes: 2048 },
		fail: { argv: [node, fail], approve: "auto" }, slow: { argv: [node, slow], approve: "auto", timeoutSec: 1 }, quick: { argv: [node, quick], approve: "auto" },
		bad: { argv: [node, echo, "{file}"], approve: "auto" }, std: { argv: [node, echo], approve: "standing" }, stubborn: { argv: [node, stubborn], approve: "auto", timeoutSec: 60 }, prod: { argv: [node, echo], approve: "never" },
	} } }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function rig(o: Partial<Pick<EvidenceDeps, "killAfterMs" | "procs" | "label">> = {}) {
	const log: string[] = [];
	const approval = createApproval({ stateDir, now: Date.now, log: (e) => void log.push(e), send: (rec, m) => void sent.push({ rec, m }), standing: async () => [], tell: async () => false, cards: { raise: () => undefined, pressed: () => undefined, close: () => {} } });
	return createEvidence({ stateDir, now: Date.now, log: (e) => void log.push(e), send: (rec, m) => void sent.push({ rec, m }), approval, allowed: () => undefined, label: () => "mac", env: { PATH: process.env.PATH }, ...o });
}
function ask(ev: ReturnType<typeof rig>, target: string, query = "select 1;"): RunRecord {
	const rec: RunRecord = { v: 1, id: (++n).toString(16).padStart(32, "e"), kind: "evidence", team: "t", from: "gr2q7gf5lh6pzfdnurnkvputhe", fromLabel: "box-2", request: { kind: "evidence", name: target, query, why: "slip", tier: "normal", by: "worker" }, sentAt: Date.now(), at: Date.now() + n, state: "queued" };
	writeRun(stateDir, rec);
	assert.deepEqual(ev.admit(rec), { op: "queued", id: rec.id, position: 1, wait: "slot" });
	return rec;
}
const resultOf = async (id: string) => {
	await until(() => sent.some((s) => s.m.id === id && s.m.op === "result"), 5000, `the result of ${id.slice(0, 8)}`);
	return sent.find((s) => s.m.id === id && s.m.op === "result")!.m as Extract<JobWire, { op: "result" }>;
};

import {saveReportMarks} from '../src/server/boxnotice.ts';
test('a drain refuses an approved evidence query before it starts',async()=>{
 const ev=rig(),rec=ask(ev,'echo'),at=Date.now();
 saveReportMarks(join(stateDir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:'desk',at,until:at+3600000}}});
 await ev.tick();const answer=sent.find(s=>s.m.id===rec.id)?.m;
 if(!answer)await resultOf(rec.id);
 assert.ok(answer?.op==='refused');assert.match(answer.why,/draining until .*Z/);assert.equal(readRun(stateDir,rec.id)?.startedAt,undefined);
});
test("the query goes on stdin, the result file carries a header and the rows, mode 600, and the line counts them and names the approver; the audit line has no query text", async () => {
	const ev = rig(), rec = ask(ev, "echo", "select count(*) from orders;");
	const m = await resultOf(rec.id);
	assert.equal(m.outcome, "pass");
	assert.match(m.line, /^4 lines, 57 B · approved by auto$/);
	const text = gunzipSync(m.file!.gz).toString();
	assert.match(text, /^# evidence «echo»\n# query sha256: [0-9a-f]{64}\n# provider: mac\n# approved by: auto \(auto\)\n# ran: \S+Z\n# exit: 0\n# bytes: 57\n\nrows for: select count\(\*\) from orders;\nrow 0\n/);
	assert.equal(m.file!.truncated, false);
	assert.equal(statSync(join(runWork(stateDir, rec.id), "result.txt")).mode & 0o777, 0o600);
	const audit = readFileSync(join(jobsDir(stateDir), "evidence.log"), "utf8");
	assert.ok(!audit.includes("orders"), "no query text");
	assert.deepEqual(((l) => [l.target, l.outcome, l.approval.via])(JSON.parse(audit)), ["echo", "pass", "auto"]);
});

test("{file} mode writes query.sql and passes its path; stdout past maxBytes is cut with a marker; a failure returns its first stderr line with the userinfo blanked", async () => {
	const ev = rig(), f = ask(ev, "file", "select 2;"), b = ask(ev, "big");
	assert.match(gunzipSync((await resultOf(f.id)).file!.gz).toString(), /file says: select 2;/);
	const big = gunzipSync((await resultOf(b.id)).file!.gz).toString();
	assert.match(big, /# bytes: 2048 \(cut at maxBytes\)/);
	assert.match(big, /x{2048}\n\[sb: cut here at the target's maxBytes/);
	const bad = ask(ev, "fail"), m = await resultOf(bad.id);
	assert.deepEqual([m.outcome, m.exit, m.line, m.file], ["fail", 2, "psql: could not connect to postgres://***@db.example/ws01", undefined]);
});

test("a look after child close but before result.txt is written must not report a provider restart", async () => {
	const looked = Promise.withResolvers<void>();
	const ev = rig({
		// The header asks for the label after close, immediately before the asynchronous result write.
		label: () => { void ev.tick().then(looked.resolve); return "mac"; },
		procs: { ...createProcs(), look: async recs => recs.map(() => ({ state: "gone" })) },
	});
	const rec = ask(ev, "file", "select 2;");
	await looked.promise;
	const result = await resultOf(rec.id);
	assert.equal(result.outcome, "pass", result.line);
	assert.match(gunzipSync(result.file!.gz).toString(), /file says: select 2;/);
	assert.equal(sent.filter(s => s.m.id === rec.id && s.m.op === "result").length, 1);
});

test("a query past its time limit is ended and says timeout; two run at once and the third waits for a slot", async () => {
	const ev = rig(), slow = ask(ev, "slow");
	const m = await resultOf(slow.id);
	assert.deepEqual([m.outcome, m.line], ["timeout", "timed out after 1s"]);
	const three = [ask(ev, "quick"), ask(ev, "quick"), ask(ev, "quick")];
	await until(() => readRuns(stateDir).filter((r) => r.state === "running").length === 2, 3000, "two running");
	assert.equal(readRun(stateDir, three[2]!.id)!.state, "queued", "the third waits");
	for (const r of three) assert.equal((await resultOf(r.id)).outcome, "pass");
});

test("a target removed meanwhile is refused at run time; a restarted provider ends a query it was running; the config reader drops a malformed target", async () => {
	const ev = rig(), rec = ask(ev, "quick");
	writeRun(stateDir, { ...readRun(stateDir, rec.id)!, request: { ...rec.request, name: "gone" } });
	await until(() => sent.some((s) => s.m.op === "refused"), 3000, "the refusal");
	assert.deepEqual(sent.at(-1)!.m, { op: "refused", id: rec.id, why: "target no longer declared" });
	writeRun(stateDir, { ...rec, id: "d".repeat(32), state: "running", startedAt: Date.now() });
	await rig().tick();
	assert.deepEqual([(sent.at(-1)!.m as { outcome: string }).outcome, (sent.at(-1)!.m as { line: string }).line], ["error", "the provider's sb server restarted while the query ran"]);
	const targets = [...readEvidence(stateDir).targets.keys()];
	assert.ok(!targets.includes("bad") && !targets.includes("prod") && targets.includes("file"), "a {file} without stdin file, an approval that is no mode");
});

test("fitGzip keeps the head that fits", async () => {
	const noise = (await import("node:crypto")).randomBytes(400_000);
	const fit = await fitGzip(noise, 64 * 1024);
	assert.ok(fit.gz.length <= 64 * 1024 && fit.kept < noise.length && fit.kept > 0);
	assert.equal(gunzipSync(fit.gz).length, fit.kept);
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a stop is SIGTERM to the query's group and SIGKILL after the grace: a program that ignores SIGTERM still ends, and the run says cancelled (review RV-F005)", async () => {
	const ev = rig({ killAfterMs: 200 }), rec = ask(ev, "stubborn");
	await until(() => readRun(stateDir, rec.id)?.started !== undefined, 5000, "the query's start time");
	const pid = readRun(stateDir, rec.id)!.pid!;
	ev.stop(readRun(stateDir, rec.id)!, "cancelled");
	const m = await resultOf(rec.id);
	assert.deepEqual([m.outcome, m.line], ["error", "cancelled"]);
	assert.equal(alive(pid), false);
});

test("a query a stopped server left running is found by its pid and start time and reaped by the next server, which ends the run (review RV-F006)", async () => {
	// The last server's query, as it left it: running, with its pid and start time; that server is gone, so nothing here holds the child's pipes.
	const rec: RunRecord = { v: 1, id: (++n).toString(16).padStart(32, "e"), kind: "evidence", team: "t", from: "gr2q7gf5lh6pzfdnurnkvputhe", fromLabel: "box-2", request: { kind: "evidence", name: "stubborn", query: "q", why: "", tier: "normal", by: "w" }, sentAt: Date.now(), at: Date.now(), state: "running", startedAt: Date.now(), approval: { by: "auto", at: Date.now(), via: "auto" } };
	const marks: { pid?: number; started?: string } = {}, procs = createProcs();
	const child = procs.start({ file: process.execPath, args: [join(root, "stubborn.mjs")], cwd: root, env: { PATH: process.env.PATH }, pipes: false, owner: evidenceOwner(rec) }, { mark: () => {}, pid: (p) => void (marks.pid = p), started: (t) => void (marks.started = t) });
	await until(() => marks.started !== undefined, 5000, "the stray's start time");
	writeRun(stateDir, { ...rec, pid: marks.pid!, started: marks.started! });
	const pid = child.pid!;
	await rig({ killAfterMs: 200 }).tick();
	await until(() => !alive(pid), 5000, "the stray reaped");
	assert.ok(sent.some((x) => x.m.id === rec.id && x.m.op === "result" && x.m.line === "the provider's sb server restarted while the query ran"));
});

test("a standing approval is not put on the boss's list while its standing main is being asked: the evidence look during a slow ask raises no card (review RV2-F002)", async () => {
	let answer: (v: string[]) => void = () => {};
	const raised: string[] = [], told: string[] = [];
	const standing = new Promise<string[]>((done) => (answer = done));
	const approval = createApproval({ stateDir, now: Date.now, log: () => {}, send: (rec, m) => void sent.push({ rec, m }), standing: () => standing, tell: async (to) => (told.push(to), true), cards: { raise: (rec) => (raised.push(rec.id), { ws: "w", id: "c" }), pressed: () => undefined, close: () => {} } });
	const ev = createEvidence({ stateDir, now: Date.now, log: () => {}, send: (rec, m) => void sent.push({ rec, m }), approval, allowed: () => undefined, label: () => "mac", env: { PATH: process.env.PATH } });
	const rec: RunRecord = { v: 1, id: (++n).toString(16).padStart(32, "e"), kind: "evidence", team: "t", from: "gr2q7gf5lh6pzfdnurnkvputhe", fromLabel: "box-2", request: { kind: "evidence", name: "std", query: "select 1;", why: "slip", tier: "normal", by: "worker" }, sentAt: Date.now(), at: Date.now(), state: "queued" };
	writeRun(stateDir, rec);
	assert.deepEqual(ev.admit(rec), { op: "queued", id: rec.id, position: 1, wait: "approval" });
	await ev.tick();
	assert.deepEqual(raised, [], "the ask has not answered yet: no card");
	answer(["s-standing"]);
	await until(() => told.length === 1, 2000, "the standing main told");
	await ev.tick();
	assert.deepEqual([raised.length, readRun(stateDir, rec.id)!.state], [0, "approval"]);
});

test("the record of a running query names its process's birth, and the look of a server started meanwhile is given it", { skip: process.platform === "linux" ? false : "the birth is read on Linux only" }, async () => {
	const looked: (string | undefined)[] = [], rec = ask(rig(), "slow");
	await until(() => Boolean(readRun(stateDir, rec.id)?.started), 5000, "the start time");
	const { pid, birth } = readRun(stateDir, rec.id)!;
	assert.equal(birth, birthOf(pid!));
	await rig({ procs: { ...createProcs(), look: async (recs) => recs.map((r) => (looked.push(r.birth), { state: "unknown" })) } }).tick();
	assert.ok(birth);
	assert.deepEqual(looked, [birth]);
	await resultOf(rec.id);
});

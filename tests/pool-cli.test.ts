import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { repos } from "./topic-fixture.ts";
import { writeDevice } from "../src/capacity.ts";
import { runPool } from "../src/pool/cli.ts";
import { findItem, readItems, poolKey, postItem, returnItem } from "../src/pool/store.ts";
import { setRecording, takeWork } from "../src/work/store.ts";

// The pool's CLI (docs/specs/2026-12-02-todo-pool.md §3, §7 "Scripts"): post as a script, `pool run` posts and claims for `script:<label>` in one step and is refused with the admission's words on a full
// unattended device, `done` ends it.

const io = () => { const o = { out: "", err: "" }; return { o, io: { out: (t: string) => void (o.out += t), err: (t: string) => void (o.err += t) } }; };

test("pool run exits 1 with the admission's refusal on a full unattended device", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-cli-")), r = repos(), now = Date.now();
	writeFileSync(join(dir, "config.json"), JSON.stringify({ capacity: { budget: 2 } }));
	mkdirSync(join(dir, "capacity"), { recursive: true });
	writeDevice(join(dir, "capacity"), { v: 1, at: now, points: 2, budget: 2, load1: 0, cores: 8, ready: 0, open: 0, unattended: true, mains: [] });
	const { o, io: sink } = io();
	assert.equal(runPool(["run", "--project", r.sb, "--subject", "nightly", "--points", "1", "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, ...sink, now: () => now }), 1);
	assert.match(o.err, /capacity points/);
	assert.equal(readItems(dir, poolKey(r.sb).key).length, 0, "nothing posted");
});

test("pool run on an attended device posts and claims for script:<label>; done ends it", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-cli-")), r = repos(), now = Date.now();
	const { o, io: sink } = io();
	assert.equal(runPool(["run", "--project", r.sb, "--subject", "nightly", "--points", "1", "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	const id = JSON.parse(o.out).item as string, found = findItem(dir, id)!;
	assert.equal(found.item.state, "claimed");
	assert.equal(found.item.claim!.by, "script:cron");
	assert.equal(found.item.claim!.pid, process.pid);
	assert.ok(found.item.claim!.lease! > now);
	assert.equal(runPool(["done", "--item", id, "--claim", "1"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.equal(findItem(dir, id)!.item.state, "done");
	assert.equal(runPool(["post", "--project", r.sb, "--subject", "x", "--every", "1d"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.equal(readItems(dir, poolKey(r.sb).key).filter((i) => i.kind === "standing").length, 1);
	assert.equal(runPool(["post", "--project", r.sb], { stateDir: dir, ...sink, now: () => now }), 2, "a usage error");
});

test("pool list says nothing of whom an item's poster served", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-cli-")), r = repos(), now = Date.now(), { o, io: sink } = io();
	setRecording(dir, true, now);
	takeWork(dir, { owner: { kind: "session", id: "main-1" }, part: { origin: { kind: "message", device: "desk", ref: "m1" } }, now });
	const it = postItem(dir, { project: r.sb, task: { subject: "x" }, by: "session:main-1", now });
	assert.equal(findItem(dir, it.id)!.item.work?.ref, "m1");
	assert.equal(runPool(["list", "--project", r.sb], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.deepEqual([o.out.includes(it.id), o.out.includes("m1")], [true, false]);
});

test("/boss pool posts as the boss, lists, and drops", async () => {
	const { bossPool } = await import("../src/pool/boss.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-boss-")), r = repos(), now = Date.now();
	assert.match(bossPool("post Port the parser --points 2 --every 1d", dir, r.wt, now), /^Posted p_/);
	const [it] = readItems(dir, poolKey(r.sb).key);
	assert.deepEqual([it!.posted.by, it!.kind, it!.task.points, it!.task.subject], ["boss", "standing", 2, "Port the parser"]);
	assert.match(bossPool("", dir, r.sb, now), /Port the parser/);
	assert.match(bossPool(`drop ${it!.id}`, dir, r.sb, now), /^Dropped/);
	assert.match(bossPool("post --bogus x", dir, r.sb, now), /^Usage/);
});

test("F010: done, return and renew need the claim number, and a script whose claim was returned and retaken finishes nothing", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-cli-f10-")), r = repos(), now = Date.now();
	const { o, io: sink } = io();
	assert.equal(runPool(["run", "--project", r.sb, "--subject", "nightly", "--points", "1", "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	const id = JSON.parse(o.out).item as string;
	assert.equal(runPool(["done", "--item", id], { stateDir: dir, ...sink, now: () => now }), 2, "no --claim: a usage error");
	const { key } = findItem(dir, id)!;
	returnItem(dir, key, id, { n: 1, now, why: "lease" });
	assert.equal(runPool(["claim", "--item", id, "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.equal(runPool(["done", "--item", id, "--claim", "1"], { stateDir: dir, ...sink, now: () => now }), 1, "the old claim finishes nothing");
	assert.equal(findItem(dir, id)!.item.state, "claimed");
	assert.equal(runPool(["done", "--item", id, "--claim", "2"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.equal(findItem(dir, id)!.item.state, "done");
});

test("R2-F003: pool run's reservation is marked launched, so a row that lists the claim retires it", async () => {
	const { createReservations } = await import("../src/capres.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-cli-r2f3-")), r = repos(), now = Date.now();
	writeFileSync(join(dir, "config.json"), JSON.stringify({ capacity: { budget: 4 } }));
	mkdirSync(join(dir, "capacity"), { recursive: true });
	writeDevice(join(dir, "capacity"), { v: 1, at: now, points: 0, budget: 4, load1: 0, cores: 8, ready: 0, open: 0, unattended: true, mains: [] });
	const { o, io: sink } = io();
	assert.equal(runPool(["run", "--project", r.sb, "--subject", "nightly", "--points", "1", "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	const held = createReservations(join(dir, "capacity"), Date.now).live(-Infinity, () => false).filter((x) => x.worker.startsWith("pool:"));
	assert.equal(held.length, 1);
	assert.equal(held[0]!.launched, true);
});

test("R-F001: a boss or script post that names no target gets its --project folder as its target; the boss without --project is told the tower decides", async () => {
	const { bossPool } = await import("../src/pool/boss.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-target-")), r = repos(), now = Date.now(), fe2 = join(r.sb, "apps", "fe2");
	const { o, io: sink } = io();
	assert.equal(runPool(["post", "--project", fe2, "--subject", "fe2 nightly"], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	const script = findItem(dir, JSON.parse(o.out).item as string)!.item;
	assert.equal((script.task.metadata as { cwd?: string } | undefined)?.cwd, fe2);
	o.out = "";
	assert.equal(runPool(["post", "--project", r.sb, "--subject", "ttt check", "--anchor", `cd ${r.ttt} && npm test`], { stateDir: dir, ...sink, now: () => now }), 0, o.err);
	assert.equal(findItem(dir, JSON.parse(o.out).item as string)!.item.task.metadata, undefined, "a task with a target of its own keeps it");
	const aimed = bossPool(`post billing export --project ${fe2}`, dir, r.sb, now);
	assert.doesNotMatch(aimed, /no target/);
	assert.equal((readItems(dir, poolKey(r.sb).key).find((i) => i.task.subject === "billing export")!.task.metadata as { cwd?: string }).cwd, fe2);
	assert.match(bossPool("post release notes", dir, r.sb, now), /no target: the tower decides who takes it; add --project DIR/);
});

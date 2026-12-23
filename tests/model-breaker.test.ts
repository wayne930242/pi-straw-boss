import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { noticeRows } from "../gui/towermodel.ts";
import { resolveCliModel } from "@earendil-works/pi-coding-agent";
import { StartUnproven } from "../src/herdr.ts";
import { fileOf } from "../src/server/record.ts";
import { classifyModelError, modelErrorOf, providerId, resetHint } from "../src/server/modelerror.ts";
import { createModelBreaker, holdUntil } from "../src/server/modelbreaker.ts";
import { createFallbackLedger, overCeiling, pinOf, readBreakAfter, readClaudeUsage, readTowerFallback, stampOf } from "../src/server/towerfallback.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { HEAD_KEY, readQueue, towerDir } from "../src/server/towerstore.ts";
import { INFRA_FREE, nextBackoff, type Backoff } from "../src/server/runinfra.ts";
import { type Running, until } from "./server-world.ts";
import { type FakeKid, TowerWorld } from "./tower-world.ts";
import { fakeClock } from "./fake-clock.ts";

// The model breaker (src/server/runroutes.ts, docs/how-it-works.md, The model breaker). A provider that refuses every call fails each tower and head run at its first model call, and new events wake
// the next one for ever. With `towerRuns.modelBreaker` (or a fallback model) set, such a run ends at once, three in a row hold the provider for every tower and the head, and a fallback model may run
// meanwhile within its limits. The provider is the one the run reports, never one read off the model reference. Unset, nothing changes.

const MIN = 60_000, NOW = Date.UTC(2026, 11, 20, 4, 0);

// --- the error's class ---------------------------------------------------------------------------------------------------------------------------------------------------

test("a failed model call's class: a usage limit (with the reset its text names), a login, anything else", () => {
	const codex = classifyModelError("You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min.", NOW);
	assert.deepEqual(codex, { kind: "usage", resetAt: NOW + 158 * MIN });
	assert.deepEqual(classifyModelError(`Claude AI usage limit reached|${NOW / 1000 + 3 * 3600}`, NOW), { kind: "usage", resetAt: NOW + 3 * 3_600_000 });
	assert.deepEqual(classifyModelError("429 insufficient_quota: You exceeded your current quota", NOW), { kind: "usage" }, "no reset named: none");
	assert.equal(classifyModelError("Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.", NOW).kind, "auth");
	assert.equal(classifyModelError("401 Unauthorized", NOW).kind, "auth");
	assert.equal(classifyModelError("OAuth token expired; run /login", NOW).kind, "auth");
	assert.equal(classifyModelError("529 overloaded", NOW).kind, "other");
	assert.equal(classifyModelError(undefined, NOW).kind, "other");
	assert.equal(resetHint("Try again in ~0 min.", NOW), undefined, "a reset that is now or past is none");
	assert.equal(resetHint("resets in 30 hours", NOW), undefined, "nor one more than a day away");
	assert.equal(resetHint("usage limit, resets at 2026-12-20T07:30:00Z", NOW), Date.UTC(2026, 11, 20, 7, 30));
	assert.deepEqual(modelErrorOf({ kind: "usage", resetAt: NOW + MIN }, NOW), { kind: "usage", resetAt: NOW + MIN });
	assert.deepEqual(modelErrorOf({ kind: "auth", resetAt: NOW + MIN }, NOW), { kind: "auth" }, "a reset only for a usage limit");
	assert.equal(modelErrorOf({ kind: "boom" }, NOW), undefined);
	assert.equal(modelErrorOf("usage", NOW), undefined);
});

// --- the breaker -------------------------------------------------------------------------------------------------------------------------------------------------------

const breakerOf = (threshold = 3) => {
	let now = NOW, stamp = "a";
	const b = createModelBreaker({ now: () => now, threshold: () => threshold, timers: () => ({ hold: 30 * MIN, recheck: 30 * MIN }), stamp: () => stamp });
	return { b, at: (ms: number) => void (now = NOW + ms), now: () => now, login: () => void (stamp = `${stamp}+`) };
};

test("how long each hold lasts", () => {
	const t = { hold: 30 * MIN, recheck: 30 * MIN };
	assert.equal(holdUntil({ kind: "usage" }, 1, NOW, t), NOW + 30 * MIN);
	assert.equal(holdUntil({ kind: "usage" }, 2, NOW, t), NOW + 60 * MIN, "a failed probe: twice as long");
	assert.equal(holdUntil({ kind: "usage", resetAt: NOW + 158 * MIN }, 1, NOW, t), NOW + 158 * MIN, "the reset the provider named");
	assert.equal(holdUntil({ kind: "auth" }, 3, NOW, t), NOW + 30 * MIN, "a login is looked at again every recheck");
	assert.deepEqual([1, 2, 3, 4].map((n) => (holdUntil({ kind: "other" }, n, NOW, t) - NOW) / MIN), [15, 30, 60, 60]);
});

test("a usage reset that passes before the hold is applied is ignored", () => {
	const t = { hold: 30 * MIN, recheck: 30 * MIN };
	assert.equal(holdUntil({ kind: "usage", resetAt: NOW }, 1, NOW, t), NOW + 30 * MIN);
	assert.equal(holdUntil({ kind: "usage", resetAt: NOW - 1 }, 2, NOW, t), NOW + 60 * MIN);
	assert.equal(holdUntil({ kind: "usage", resetAt: NOW + 25 * 60 * MIN }, 1, NOW, t), NOW + 30 * MIN);
});

test("breaker model retries have their own finite backoff budget", () => {
	let previous: Backoff | undefined;
	for (let n = 1; n <= INFRA_FREE; n++) previous = nextBackoff(NOW, "busy", 20, previous);
	assert.equal(previous?.n, INFRA_FREE);
	for (let n = 1; n <= INFRA_FREE; n++) {
		previous = nextBackoff(NOW, "model", 20, previous, true);
		assert.equal(previous?.n, n);
	}
	assert.equal(nextBackoff(NOW, "model", 20, previous, true), undefined);
	assert.equal(nextBackoff(NOW, "unclaimed", 20, previous)?.n, 1);
});

test("a future-dated usage reading cannot permit fallback", () => {
	assert.equal(overCeiling(80, { sevenDay: 0.1, at: NOW + 1 }, NOW), "usage");
});

test("three failures in a row hold a provider once; the hold ends into one probe, a failed probe holds it longer without a second notice, and a call that gets through ends it", () => {
	const { b, at } = breakerOf();
	assert.deepEqual(b.failed("p", "r1", { kind: "usage" }), { held: false, tripped: false });
	assert.deepEqual(b.failed("p", "r2", { kind: "usage" }), { held: false, tripped: false });
	const third = b.failed("p", "r3", { kind: "usage" });
	assert.equal(third.tripped, true);
	assert.equal(third.hold?.until, NOW + 30 * MIN);
	assert.deepEqual(b.gate("q", "x"), { open: true }, "another provider is not held");
	assert.equal(b.gate("p", "r4").open, false);
	assert.deepEqual({ ...b.failed("p", "late", { kind: "usage" }), hold: undefined }, { held: true, tripped: false, hold: undefined }, "a run begun before the hold that fails after it: owned, no second notice");
	at(30 * MIN);
	assert.deepEqual(b.gate("p", "probe"), { open: true, probe: true });
	assert.equal(b.gate("p", "other").open, false, "one probe at a time");
	const again = b.failed("p", "probe", { kind: "usage" });
	assert.equal(again.tripped, false);
	assert.equal(again.hold?.until, NOW + 90 * MIN, "held again, twice as long");
	assert.equal(again.hold?.since, NOW, "the same hold");
	at(90 * MIN);
	assert.equal(b.gate("p", "probe2").open, true);
	assert.equal(b.release("p", "probe2"), true, "a probe that said nothing of its model gives it back");
	assert.equal(b.gate("p", "probe3").open, true);
	assert.deepEqual(b.ok("p"), { recovered: true });
	assert.deepEqual(b.gate("p", "r5"), { open: true });
	assert.deepEqual(b.ok("p"), { recovered: false }, "once per hold");
});

test("what was counted under a reference moves to its provider: no failure twice, none lost, a success in between still starts the count over, and the probe goes along", () => {
	const { b, at } = breakerOf();
	b.failed("ref", "1", { kind: "other" });
	at(1);
	b.failed("p", "2", { kind: "other" });
	assert.equal(b.merge("ref", "p"), false, "no hold moved");
	assert.equal(b.merge("ref", "p"), false, "nothing is left to move twice");
	at(2);
	assert.equal(b.failed("p", "3", { kind: "other" }).hold?.fails, 3);
	const between = breakerOf();
	between.b.failed("ref", "1", { kind: "other" });
	between.b.failed("ref", "2", { kind: "other" });
	between.at(1);
	between.b.ok("p");
	between.b.merge("ref", "p");
	assert.equal(between.b.failed("p", "3", { kind: "other" }).held, false, "the provider answered after those two");
	const probe = breakerOf(1);
	probe.b.failed("ref", "1", { kind: "usage" });
	probe.at(30 * MIN);
	assert.deepEqual(probe.b.gate("ref", "2"), { open: true, probe: true });
	assert.equal(probe.b.merge("ref", "p"), true);
	assert.equal(probe.b.gate("p", "3").open, false, "the probe is out under the provider");
	assert.deepEqual(probe.b.gate("ref", "3"), { open: true }, "nothing stays under the reference");
	assert.equal(probe.b.release("p", "2"), true);
	assert.equal(probe.b.gate("p", "3").open, true);
	const both = breakerOf(1);
	both.b.failed("ref", "1", { kind: "usage", resetAt: NOW + 5 * 60 * MIN });
	both.b.failed("p", "2", { kind: "other" });
	both.b.merge("ref", "p");
	both.at(60 * MIN);
	assert.equal(both.b.gate("p", "3").open, false, "of two holds the later end stands");
});

test("a hold whose failures all came before the provider last answered ends when it moves there; one with a failure since goes along", () => {
	const over = breakerOf(1);
	over.b.failed("ref", "1", { kind: "usage", resetAt: NOW + 5 * 60 * MIN });
	over.at(1);
	over.b.ok("p");
	assert.equal(over.b.merge("ref", "p"), true, "the hold left the reference");
	assert.deepEqual(over.b.gate("p", "2"), { open: true });
	assert.deepEqual(over.b.holds(), []);
	const since = breakerOf(1);
	since.b.failed("ref", "1", { kind: "usage" });
	since.at(1);
	since.b.ok("p");
	since.at(2);
	since.b.failed("ref", "2", { kind: "usage" });
	since.b.merge("ref", "p");
	assert.equal(since.b.gate("p", "3").open, false);
});

test("a provider's name may have spaces inside, as Pi allows: lower-cased, at most 64 characters, and nothing else let in", () => {
	assert.equal(providerId("My Gateway"), "my gateway");
	assert.equal(pinOf("My Gateway/m"), "my gateway");
	assert.equal(pinOf("My Gateway / m"), "my gateway");
	assert.equal(providerId(`a${" ".repeat(62)}b`)?.length, 64);
	for (const bad of [" a", "a ", "a\tb", "a\nb", "a\u00a0b", "--provider x", "a:b", "a/b", `a${" ".repeat(63)}b`, " ", ""]) assert.equal(providerId(bad), undefined, JSON.stringify(bad));
});

test("a success in between starts the count over; a login or config edit ends a hold early; the boss's word ends it now; off holds nothing", () => {
	const { b, at, login } = breakerOf();
	b.failed("p", "1", { kind: "auth" });
	b.failed("p", "2", { kind: "auth" });
	b.ok("p");
	assert.equal(b.failed("p", "3", { kind: "auth" }).held, false, "the count started over");
	b.failed("p", "4", { kind: "auth" });
	assert.equal(b.failed("p", "5", { kind: "auth" }).tripped, true);
	at(5 * MIN);
	assert.equal(b.lapsed(), false);
	login();
	assert.equal(b.lapsed(), true, "a new login ends the hold");
	assert.equal(b.gate("p", "probe").open, true);
	b.failed("p", "probe", { kind: "auth" });
	assert.equal(b.gate("p").open, false);
	assert.equal(b.lift("p"), true);
	assert.equal(b.gate("p", "boss").open, true, "the boss's word: the next run probes");
	const off = breakerOf(0).b;
	for (const r of ["1", "2", "3", "4"]) assert.equal(off.failed("p", r, { kind: "usage" }).held, false);
	assert.deepEqual(off.gate("p", "x"), { open: true });
});

// --- the settings and the fallback's limits ------------------------------------------------------------------------------------------------------------------------------

test("login and config stamps do not release a usage hold before its reset", () => {
	const { b, at, login } = breakerOf(1);
	b.failed("p", "r", { kind: "usage", resetAt: NOW + 20 * MIN });
	at(5 * MIN);
	login();
	assert.equal(b.lapsed(), false);
	assert.equal(b.gate("p", "r2").open, false);
});

test("the settings: off unless set, the breaker capped at five, the fallback's limits and ceiling, the Claude reading and the stamp", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-fallback-"));
	try {
		const write = (v: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(v));
		assert.equal(readBreakAfter(dir), 0, "no config: off");
		write({ towerRuns: { modelBreaker: true } });
		assert.equal(readBreakAfter(dir), 3);
		write({ towerRuns: { modelBreaker: 9 } });
		assert.equal(readBreakAfter(dir), 5, "cap the configured threshold at five");
		write({ towerFallback: { model: "claude-bridge/claude-sonnet-5-5" } });
		assert.equal(readBreakAfter(dir), 3, "a fallback model turns it on");
		write({ towerRuns: { modelBreaker: false }, towerFallback: { model: "x/y" } });
		assert.equal(readBreakAfter(dir), 0, "unless it is turned off");
		assert.deepEqual(readTowerFallback(dir), { model: "x/y", perHour: 4, perDay: 24 });
		write({ towerFallback: { model: " a/b ", headModel: "c/d", perHour: 2, perDay: 0, usageCeiling: 80 } });
		assert.deepEqual(readTowerFallback(dir), { model: "a/b", headModel: "c/d", perHour: 2, perDay: 0, usageCeiling: 80 });
		write({ towerFallback: { model: 3, perHour: -1, usageCeiling: 400 } });
		assert.deepEqual(readTowerFallback(dir), { perHour: 4, perDay: 24 });
		assert.equal(readClaudeUsage(dir), undefined);
		writeFileSync(join(dir, "claude-usage.json"), JSON.stringify({ "7d": 0.21, "7d_reset": NOW / 1000 + 3600, at: NOW / 1000 }));
		assert.deepEqual(readClaudeUsage(dir), { sevenDay: 0.21, at: NOW, reset: NOW + 3_600_000 });
		const before = stampOf(join(dir, "agent"), dir);
		mkdirSync(join(dir, "agent"));
		writeFileSync(join(dir, "agent", "auth.json"), "{}");
		assert.notEqual(stampOf(join(dir, "agent"), dir), before, "a new auth.json moves the stamp");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	const reading = { sevenDay: 0.5, at: NOW };
	assert.equal(overCeiling(undefined, undefined, NOW), undefined, "no ceiling: allowed");
	assert.equal(overCeiling(80, reading, NOW), undefined);
	assert.equal(overCeiling(50, reading, NOW), "usage", "at the ceiling");
	assert.equal(overCeiling(80, undefined, NOW), "usage", "no reading");
	assert.equal(overCeiling(80, reading, NOW + 7 * 3_600_000), "usage", "a stale reading");
	assert.equal(overCeiling(80, { ...reading, reset: NOW - 1 }, NOW), "usage", "a reading past its own reset");
});

test("the fallback's count: per hour and per day, kept in its file, and a run that never started gives its place back", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-ledger-"));
	try {
		let now = NOW;
		const file = join(dir, "tower-fallback.json"), l = createFallbackLedger(file, () => now);
		assert.equal(l.freeAt(2, 3), NOW);
		l.add("a");
		now += 10 * MIN;
		l.add("b");
		assert.equal(l.freeAt(2, 3), NOW + 60 * MIN, "the hour is full until the first leaves it");
		l.drop("b");
		assert.equal(l.freeAt(2, 3), now);
		l.add("c");
		now += 61 * MIN;
		l.add("d");
		assert.equal(l.freeAt(2, 3), NOW + 24 * 60 * MIN, "the day is full until the first leaves it");
		assert.equal(createFallbackLedger(file, () => now).freeAt(2, 3), NOW + 24 * 60 * MIN, "a restart keeps the count");
		assert.equal(l.freeAt(0, 3), Infinity, "0 per hour: never");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fallback quota requires trustworthy history and a durable reservation", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-ledger-fault-"));
	try {
		const file = join(dir, "missing", "quota.json");
		assert.equal(createFallbackLedger(file, () => NOW).add("not-written"), false);
		assert.equal(createFallbackLedger(file, () => NOW).add("after-restart"), false);
		for (const text of ['not JSON', '{"runs":[{"at":null,"run":"lost"}]}', '{}']) {
			const corrupt = join(dir, "corrupt.json");
			writeFileSync(corrupt, text);
			assert.equal(createFallbackLedger(corrupt, () => NOW).add("must-not-replace"), false);
			assert.equal(readFileSync(corrupt, "utf8"), text);
		}
		assert.equal(createFallbackLedger(dir, () => NOW).add("cannot-read-directory"), false);
		const removed = join(dir, "removed.json"), warm = createFallbackLedger(removed, () => NOW);
		assert.equal(warm.add("written"), true);
		rmSync(removed);
		assert.equal(warm.add("must-not-recreate"), false, "a ledger lost after the first reservation is not first use");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// --- the server ----------------------------------------------------------------------------------------------------------------------------------------------------------

let world: TowerWorld;
/** The provider the fake Pi of a pane run resolves a model reference to, where that is not the text before its slash; null: a run extension from before the provider was reported. */
const resolves = new Map<string, string | null>();
beforeEach(() => void ((world = new TowerWorld()), resolves.clear()));
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean; error?: string; command?: { type?: string; text?: string; offer?: number } };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }, 15_000).then((x) => x.reply as Reply);
const log = () => readFileSync(fileOf(world.slot, "log"), "utf8");
const status = () => world.expose!.runs.status("wA")!;
const from = { id: "main-1", name: "docs-main" };
const config = (v: Record<string, unknown>) => {
	mkdirSync(world.stateDir, { recursive: true });
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ towerModel: "prim/model-1", ...v, towerRuns: { enabled: true, ...(v.towerRuns as object) } }));
};
const start = async () => {
	const s = await world.start();
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await until(() => world.client("sb-tower-wa"), "the tower identity");
	return s;
};
let sent = 0;
const event = (workspace = "wA") => world.client(`sb-tower-${workspace.toLowerCase()}`)!.incoming(from, { id: `m${++sent}`, content: { text: `event ${sent}` } });
const USAGE = { kind: "usage" };
const option = (run: string, name: string) => ((args) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined))(world.pis.get(run)!.args);
const modelOf = (run: string) => option(run, "--model");
/** What the run says of the provider Pi used: as `resolves` has it, else the pinned provider, else the text before the slash. */
const reported = (run: string): Record<string, unknown> => {
	const model = modelOf(run) ?? "", told = resolves.get(model);
	return told === null ? {} : { modelProvider: told ?? option(run, "--provider") ?? model.split("/")[0]! };
};
/** The `n`th pane run: it claims, takes what it is offered, and then ends well (a call reached the server, then tower_done) or fails at its model call (its idle poll says so). Returns its id and what its failing poll was answered. */
const paneRun = async (s: Running, n: number, end: "done" | "failed" | "reached", error: Record<string, unknown> = USAGE, workspace = "wA", before?: (token: string) => Promise<void>) => {
	const runs = () => [...world.pis].filter(([, pi]) => pi.pane.startsWith(`${workspace}:`));
	await until(() => runs().length >= n, `${workspace}'s run ${n} to start`);
	const [run, pi] = runs()[n - 1]!;
	await until(() => readRun(world.slot, workspace, run)?.pid, "the run's pid");
	const token = String((await ask(s, { cmd: "claim", runId: run, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token);
	for (let e = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string } | undefined; e; e = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string } | undefined)
		assert.equal((await ask(s, { cmd: "run-taken", token, id: e.id })).ok, true);
	let answer: Reply | undefined;
	if (end !== "failed") {
		assert.equal((await ask(s, { cmd: "run-tool", token, tool: "tower_list", args: {} })).ok, true);
		assert.equal((await ask(s, { cmd: "run-poll", token, idle: false, modelFailed: false, ...reported(run) })).ok, true);
		await before?.(token);
		if (end === "done") assert.equal((await ask(s, { cmd: "run-done", token, note: "handled" })).ok, true);
	} else {
		answer = await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true, modelFailed: true, modelError: error, ...reported(run) });
		if (answer.command?.type === "fast-quit") await ask(s, { cmd: "run-done", token, left: true, fastQuit: answer.command.offer });
		else if (answer.command?.type === "quit") await ask(s, { cmd: "run-done", token, left: true });
		else return { run, token, answer };
	}
	world.live.delete(pi.pid);
	await until(() => readRun(world.slot, workspace, run)?.endedAt, `run ${n}'s end`);
	return { run, token, answer };
};
const healthNotices = () => readQueue(world.slot, HEAD_KEY).filter((e) => e.messageId?.startsWith("model-health:"));

test("unset, nothing changes: a run whose model failed is not ended at once, and three in a row hold nothing", async () => {
	config({});
	world.runTimers = { backoff: 20 };
	const s = await start();
	event();
	for (let n = 1; n <= 3; n++) {
		const { run, answer } = await paneRun(s, n, "failed");
		assert.equal(answer?.command, undefined, "the poll does not fast-quit");
		assert.ok(!world.pis.get(run)!.args.includes("--provider"), "disabled mode doesn't change Pi model selection");
		world.live.delete(world.pis.get(run)!.pid);
		await until(() => readRun(world.slot, "wA", run)?.endedAt, `disabled-mode failure ${n} ends`);
		assert.equal(readRun(world.slot, "wA", run)?.outcome, "crashed");
	}
	assert.doesNotMatch(log(), /run-model-failed|run-model-hold/);
	assert.equal(held(), undefined);
});

test("with the breaker on, a pane run whose model failed before any call ends at once: the run accepts a quit offer, a note says why, its event goes back uncounted", async () => {
	config({ towerRuns: { modelBreaker: 3 } });
	world.runTimers = { backoff: 20 };
	const s = await start();
	event();
	const { run, answer } = await paneRun(s, 1, "failed", { kind: "usage", resetAt: Date.now() + 158 * MIN });
	assert.equal(answer?.command?.type, "fast-quit", "no idle steer, no 6-minute wait");
	assert.equal(readRun(world.slot, "wA", run)?.outcome, "quit");
	assert.match(log(), new RegExp(`run-model-failed workspace=wA run=${run} kind=usage`));
	assert.match(log(), new RegExp(`run-backoff .*run=${run} cause=model n=1`), "one failure: the tower's own short backoff, as before");
	assert.deepEqual(readQueue(world.slot, "wA").map((e) => [e.flag, e.crashes]), [["crash", undefined]]);
	assert.equal(status().crashes, undefined);
});

test("with the breaker on, the server closes headless stdin without a receipt, using the error class from the stream", async () => {
	config({ towerRuns: { modelBreaker: true, headless: true } });
	world.runTimers = { backoff: 20 };
	const s = await start();
	event();
	await until(() => world.kids.size === 1, "the headless run");
	const k: FakeKid = [...world.kids.values()][0]!;
	const token = String((await ask(s, { cmd: "claim", runId: k.run, pane: "", pid: k.pid, nonce: k.nonce, liveBrief: true })).token);
	const e = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string };
	await ask(s, { cmd: "run-taken", token, id: e.id });
	k.say({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "Your refresh token has expired. Please /login again." } });
	const command = (await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true })).command;
	assert.equal(command?.type, "quit");
	assert.equal(k.stdinEnded, true);
	k.exit(0);
	await until(() => readRun(world.slot, "wA", k.run)?.endedAt, "the run's end");
	assert.match(log(), new RegExp(`run-model-failed workspace=wA run=${k.run} kind=auth`));
});

test("a headless run's failure after its last clean poll is still a model failure, on the provider its stream names", async () => {
	config({ towerRuns: { modelBreaker: 1, headless: true } });
	const s = await start();
	event();
	await until(() => world.kids.size === 1, "the headless run");
	const k = [...world.kids.values()][0]!;
	const token = String((await ask(s, { cmd: "claim", runId: k.run, pane: "", pid: k.pid, nonce: k.nonce, liveBrief: true })).token);
	k.say({ type: "message_end", message: { role: "assistant", provider: "Gateway", content: [], stopReason: "stop" } });
	assert.equal((await ask(s, { cmd: "run-poll", token, idle: false, modelFailed: false })).ok, true);
	k.say({ type: "message_end", message: { role: "assistant", provider: "Gateway", content: [], stopReason: "error", errorMessage: "401 Unauthorized" } });
	k.exit(1);
	await until(() => readRun(world.slot, "wA", k.run)?.endedAt, "the run's end");
	assert.match(log(), new RegExp(`run-model-hold workspace=wA run=${k.run} provider=gateway kind=auth n=1`));
	assert.equal(status().crashes, undefined);
	assert.deepEqual(readQueue(world.slot, "wA").map((e) => e.crashes), [undefined]);
});

test("a successful headless retry poll overrides a stale stdout error both at poll and at end", async () => {
	config({ towerRuns: { modelBreaker: 1, headless: true } });
	const s = await start();
	event();
	await until(() => world.kids.size === 1, "the headless run");
	const k = [...world.kids.values()][0]!;
	const token = String((await ask(s, { cmd: "claim", runId: k.run, pane: "", pid: k.pid, nonce: k.nonce, liveBrief: true })).token);
	k.say({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 Unauthorized" } });
	const answer = await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true, modelFailed: false });
	assert.equal(answer.command, undefined);
	k.exit(1);
	await until(() => readRun(world.slot, "wA", k.run)?.endedAt, "the child is recorded as crashed");
	assert.doesNotMatch(log(), /run-model-failed| model-hold |run-backoff .*cause=model/);
});

test("a fast-quit offer does not terminate the run and cannot override boss presence", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	const s = await start();
	event();
	await until(() => world.pis.size === 1, "the pane run");
	const [run, pi] = [...world.pis.entries()][0]!;
	await until(() => readRun(world.slot, "wA", run)?.pid, "the run's pid");
	const token = String((await ask(s, { cmd: "claim", runId: run, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token);
	const legacy = await ask(s, { cmd: "run-poll", token, idle: true, modelFailed: true });
	assert.equal(legacy.command, undefined, "a client that cannot accept still gets ordinary polls");
	assert.ok(legacy.event, "an unrecognized command does not starve delivery");
	const offer = (await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true, modelFailed: true })).command;
	assert.equal(offer?.type, "fast-quit");
	assert.doesNotMatch(log(), /run-model-failed|run-quit-keys/);
	assert.equal(typeof (await ask(s, { cmd: "run-boss", token })).idleMs, "number", "server has not committed termination");
	const poll = await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true, modelFailed: true });
	assert.equal(poll.command, undefined);
	await ask(s, { cmd: "run-done", token, left: true, fastQuit: offer?.offer });
	assert.doesNotMatch(log(), /run-model-failed|run-quit-keys/);
});

test("after a native tool the model failure neither fast-quits nor trips the breaker", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	const s = await start();
	event();
	await until(() => world.pis.size === 1, "the pane run");
	const [run, pi] = [...world.pis.entries()][0]!;
	await until(() => readRun(world.slot, "wA", run)?.pid, "the run's pid");
	const token = String((await ask(s, { cmd: "claim", runId: run, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token);
	assert.equal((await ask(s, { cmd: "run-poll", token, idle: true, canFastQuit: true, modelFailed: true, localToolUsed: true })).command, undefined);
	world.live.delete(pi.pid);
	await until(() => readRun(world.slot, "wA", run)?.endedAt, "the run ends without a fast-quit receipt");
	assert.doesNotMatch(log(), /run-model-failed| model-hold |run-backoff .*cause=model/);
});

// The holds below run on a clock the test moves (`runClock`): a hold ends only when the test says so, so "no run starts" is no race with a timer.
/** `n` runs from `first` that each fail at their model call; the clock moves past each short backoff after them (the third's hold is longer: 200 ms of the clock). */
const failRuns = async (s: Running, clock: ReturnType<typeof fakeClock>, first: number, last: number, error: Record<string, unknown> = USAGE) => {
	for (let n = first; n <= last; n++) (await paneRun(s, n, "failed", error)), clock.advance(50);
};
const held = () => status().notices.find((n) => n.id === "model");

test("success on another tower cannot keep one tower retrying model errors forever", async () => {
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 10, loop: 60_000 };
	const s = await start();
	await ask(s, { cmd: "ensure-tower", workspace: "wB" });
	await until(() => world.client("sb-tower-wb"), "the second tower identity");
	event();
	for (let i = 1; i <= INFRA_FREE + 3; i++) {
		const failing = await paneRun(s, i, "failed");
		assert.equal(failing.answer?.command?.type, "fast-quit");
		assert.equal(status().crashes ?? 0, Math.max(0, i - INFRA_FREE), `tower A's crash count after failure ${i}`);
		event("wB");
		await paneRun(s, i, "done", USAGE, "wB");
		if (i < INFRA_FREE + 3) {
			// An event can be parked after two counted crashes; give the tower work for its last attempt.
			if (i > INFRA_FREE) event();
			clock.advance(200);
		}
	}
	assert.equal(status().state, "held");
	assert.ok(status().notices.some((n) => n.id === "loop"));
	assert.doesNotMatch(log(), / model-hold /, "tower B keeps the shared provider healthy");
});

test("a reached call resets the breaker backoff even if the run later crashes", async () => {
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20 };
	const s = await start();
	event();
	await paneRun(s, 1, "failed");
	clock.advance(100);
	const reached = await paneRun(s, 2, "reached");
	assert.equal(readRun(world.slot, "wA", reached.run)?.outcome, "crashed");
	const next = await paneRun(s, 3, "failed");
	assert.match(log(), new RegExp(`run-backoff .*run=${next.run} cause=model n=1`));
});

test("three failures in a row hold the provider: no run starts for new events, they stay queued, the card says until when, and the head is told once", async () => {
	config({ towerRuns: { modelBreaker: 3 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 3);
	assert.match(log(), / model-hold provider=prim/);
	assert.match(log(), /run-model-hold workspace=wA .*provider=prim kind=usage n=3/);
	for (let i = 0; i < 3; i++) event();
	await until(() => held()?.level === "warning" && readQueue(world.slot, "wA").length === 4, "the wake is refused and the events are queued");
	assert.equal(world.pis.size, 3, "no fourth run");
	assert.equal(readQueue(world.slot, "wA").length, 4, "the returned event and the three new ones wait");
	assert.ok(readQueue(world.slot, "wA").every((e) => !e.crashes), "none counted against");
	assert.equal(status().crashes, undefined);
	const notice = held()!;
	assert.deepEqual([notice.provider, notice.cause, notice.n, notice.level], ["prim", "usage", 3, "warning"]);
	assert.equal(status().notices.some((n) => n.id === "backoff"), false, "the tower's own backoff notice is not left beside it");
	const rows = (locale: "en" | "zh-TW") => noticeRows({ state: "standing", queued: 4, allyRuns: [], notices: [notice], parked: [] } as never, { locale });
	assert.match(rows("en")[0]!.text, /^Runs on prim are held: 3 in a row failed at their first model call \(a usage limit\)\. The queue is kept; the next try is at \d\d:\d\d\. A new message from you, or \/boss tower retry, tries now\.$/);
	assert.match(rows("zh-TW")[0]!.text, /用量已達上限/);
	assert.equal(healthNotices().length, 1, "one notice for the head, not one per event");
	assert.match(healthNotices()[0]!.text, /are held: 3 in a row failed .*usage limit.*Their events stay queued/);
});

test("the hold ends into one probe run on the provider; a failed probe holds it again without a second notice, one that gets through ends it and the head is told", async () => {
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2);
	event();
	await until(() => held()?.n === 2, "the provider hold has blocked a wake");
	assert.equal(world.pis.size, 2);
	clock.advance(200);
	const probe = await paneRun(s, 3, "failed");
	assert.match(log(), new RegExp(`run-model-hold workspace=wA run=${probe.run} provider=prim kind=usage n=3`), "the failed probe holds it again");
	assert.equal([...log().matchAll(/ model-hold provider=prim/g)].length, 1, "without a second notice");
	await until(() => held()?.n === 3, "the failed probe's hold has blocked a wake");
	assert.equal(world.pis.size, 3, "held again, twice as long");
	clock.advance(450);
	const good = await paneRun(s, 4, "done");
	assert.equal(readRun(world.slot, "wA", good.run)?.outcome, "done");
	assert.match(log(), / model-recovered provider=prim/);
	assert.equal(held(), undefined, "the card's notice goes");
	assert.deepEqual(healthNotices().map((e) => /work again/.test(e.text)), [false, true]);
});

test("a prelaunch run-record write failure releases the slot and provider probe", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runMax = 1;
	world.runTimers = { modelHold: 200, refuse: 100 };
	const s = await start();
	event();
	await paneRun(s, 1, "failed");
	const dir = join(towerDir(world.slot, "wA"), "runs");
	renameSync(dir, `${dir}-saved`);
	writeFileSync(dir, "not a directory");
	clock.advance(250);
	await until(() => log().includes("run-begin"), "the run record could not be written");
	assert.equal(status().run, undefined, "run and slot are not stranded before spawn");

	rmSync(dir);
	renameSync(`${dir}-saved`, dir);
	clock.advance(150);
	event();
	await paneRun(s, 2, "done");
	assert.match(log(), / model-recovered provider=prim/, "the next run owns the released probe");
});

test("a new message from the boss ends the hold at once: its run is the probe", async () => {
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2);
	await until(() => held()?.n === 2, "the provider hold has blocked a wake");
	assert.equal(world.pis.size, 2);
	world.expose!.runs.boss("wA", "are you there?");
	await paneRun(s, 3, "done");
	assert.match(log(), /model-lift workspace=wA/);
	assert.match(log(), / model-recovered provider=prim/);
});

test("a new login ends a failed login's hold at once, before its recheck", async () => {
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelRecheck: 60_000 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2, { kind: "auth" });
	await until(() => held()?.cause === "auth", "the login hold has blocked a wake");
	assert.equal(world.pis.size, 2);
	mkdirSync(world.env.PI_CODING_AGENT_DIR!, { recursive: true });
	writeFileSync(join(world.env.PI_CODING_AGENT_DIR!, "auth.json"), "{}"); // the boss ran /login: only its stat is read
	clock.advance(10_001); // the look at the stamp comes at most every 10 s, at a held service's wake or event
	event();
	await paneRun(s, 3, "done");
	assert.match(log(), / model-recovered provider=prim/);
});

test("while the provider is held, runs use the fallback model within its hourly limit; then they wait for the hold's end, which probes the tower's own model again", async () => {
	config({ towerRuns: { modelBreaker: 2 }, towerFallback: { model: "fb/model-2", perHour: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2);
	const fallback = await paneRun(s, 3, "done");
	assert.equal(modelOf(fallback.run), "fb/model-2");
	const args = world.pis.get(fallback.run)!.args;
	assert.equal(args[args.indexOf("--provider") + 1], "fb", "Pi resolves even slash-shaped bare model IDs within the chosen provider only");
	assert.match(log(), new RegExp(`run-fallback workspace=wA run=${fallback.run} provider=prim model=fb/model-2 n=1`));
	assert.match(healthNotices()[0]!.text, /use fb\/model-2 meanwhile within its limits/);
	assert.doesNotMatch(log(), /model-recovered/, "a fallback run that works says nothing of the provider held");
	event();
	await until(() => held()?.blocked === "limit", "the hour's cap has blocked a wake");
	assert.equal(world.pis.size, 3, "the hour's one fallback run is used");
	const notice = held()!;
	assert.deepEqual([notice.blocked, notice.fallback], ["limit", "fb/model-2"]);
	assert.match(noticeRows({ state: "standing", queued: 1, allyRuns: [], notices: [notice], parked: [] } as never, { locale: "en" })[0]!.text, /The fallback model fb\/model-2 is not used now: its runs for this hour or day are used up\.$/);
	clock.advance(200);
	const probe = await paneRun(s, 4, "done");
	assert.equal(modelOf(probe.run), "prim/model-1", "the hold's end probes the tower's own model");
	assert.match(log(), / model-recovered provider=prim/);
	assert.ok(JSON.parse(readFileSync(join(world.slot.dir, "tower-fallback.json"), "utf8")).runs.some((r: { run: string }) => r.run === fallback.run), "the count is kept in the server's folder");
});

test("a refused fallback start refunds its slot and replans a quota-blocked tower", async () => {
	config({ towerRuns: { modelBreaker: 1 }, towerFallback: { model: "fb/model-2", perHour: 1 } });
	world.runClock = fakeClock();
	const s = await start();
	await ask(s, { cmd: "ensure-tower", workspace: "wB" });
	await until(() => world.client("sb-tower-wb"), "the second tower identity");
	const startPi = world.herdr.onAgentStart!;
	world.herdr.onAgentStart = (pane, args) => {
		if (pane.workspace_id === "wA" && args.includes("fb/model-2")) throw new StartUnproven("not_available: seat was lost before spawn");
		startPi(pane, args);
	};
	event("wB");
	await paneRun(s, 1, "done", USAGE, "wB"); // its workspace learns its model's provider
	event();
	await until(() => world.pis.size === 2, "the primary run");
	let allow!: () => void;
	world.settingsHold = new Promise<void>((resolve) => (allow = resolve));
	await paneRun(s, 1, "failed");
	await until(() => world.settingsCalls === 3, "the fallback reserved its quota");
	const refused = status().run!.id;
	event("wB");
	await until(() => world.expose!.runs.status("wB")?.notices.some((n) => n.blocked === "limit"), "the second tower waits on that quota");
	allow();
	await until(() => readRun(world.slot, "wA", refused)?.endedAt, "the first tower's seat refusal is recorded");
	await until(() => world.pis.size === 3, "refunded quota immediately wakes the second tower (clock not advanced)");
	const [run, pi] = [...world.pis.entries()][2]!;
	assert.equal(modelOf(run), "fb/model-2");
	assert.ok(pi.pane.startsWith("wB:"));
	const ledger = JSON.parse(readFileSync(join(world.slot.dir, "tower-fallback.json"), "utf8")) as { runs: { run: string }[] };
	assert.deepEqual(ledger.runs.map((r) => r.run), [run]);
});

for (const [title, primary, says, fallback, reason, words] of [
	["on the provider the primary's run reported, whatever its reference looks like", "acme/model-1", "FB", "fb/model-2", "same", /it is on the same provider/],
	["while the primary's provider was never reported", "prim/model-1", null, "fb/model-2", "unknown", /has not said which provider/],
	["with no provider in its reference", "prim/model-1", undefined, "model-2:high", "format", /write it as provider\/model-id/],
	["with nothing before its slash", "prim/model-1", undefined, "/model-2", "format", /write it as provider\/model-id/],
] as const) {
	test(`a fallback is refused ${title}`, async () => {
		config({ towerModel: primary, towerRuns: { modelBreaker: 1 }, towerFallback: { model: fallback } });
		if (says !== undefined) resolves.set(primary, says);
		world.runClock = fakeClock();
		const s = await start();
		event();
		await paneRun(s, 1, "failed");
		await until(() => held()?.blocked === reason, "the fallback is blocked rather than launched");
		assert.match(held()!.text, words);
		assert.match(noticeRows({ state: "standing", queued: 1, allyRuns: [], notices: [held()!], parked: [] } as never, { locale: "en" })[0]!.text, words);
		assert.equal(world.pis.size, 1);
		assert.doesNotMatch(log(), /run-fallback/);
	});
}

// --- the provider a run reports ----------------------------------------------------------------------------------------------------------------------------------------

test("an ordinary openai/... tower model is never pinned, and its fallback runs pinned on its own provider", async () => {
	config({ towerModel: "openai/gpt-5.5", towerRuns: { modelBreaker: 1 }, towerFallback: { model: "Gateway/moonshotai/kimi-k2.6" } });
	world.runClock = fakeClock();
	const s = await start();
	event();
	const first = await paneRun(s, 1, "failed");
	assert.equal(option(first.run, "--provider"), undefined);
	const second = await paneRun(s, 2, "done");
	assert.deepEqual([option(second.run, "--provider"), modelOf(second.run)], ["gateway", "Gateway/moonshotai/kimi-k2.6"]);
	assert.match(log(), / model-hold provider=openai/);
});

test("providers an extension registers work with no models.json: the primary is held by the name its run reports, and the fallback runs", async () => {
	config({ towerModel: "my-extension/large", towerRuns: { modelBreaker: 1 }, towerFallback: { model: "other-extension/small" } });
	world.runClock = fakeClock();
	const s = await start();
	event();
	await paneRun(s, 1, "failed");
	const second = await paneRun(s, 2, "done");
	assert.equal(option(second.run, "--provider"), "other-extension");
	assert.match(log(), new RegExp(`run-fallback workspace=wA run=${second.run} provider=my-extension`));
});

for (const [title, a, b] of [["that report their providers", "gateway-a", "gateway-b"], ["that report none", null, null]] as const) {
	test(`two models whose references both look like gateway ids are held separately (runs ${title})`, async () => {
		const first = "zai-org/GLM-5.1-FP8", second = "moonshotai/kimi-k2.6";
		resolves.set(first, a), resolves.set(second, b);
		config({ towerModel: first, towerRuns: { modelBreaker: 1 } });
		world.runClock = fakeClock();
		const s = await start();
		event();
		await paneRun(s, 1, "failed");
		await until(held, "the first one's hold");
		assert.equal(held()!.provider, a ?? first, "the reference itself while no run reported its provider");
		config({ towerModel: second, towerRuns: { modelBreaker: 1 } });
		event();
		await paneRun(s, 2, "failed");
		assert.equal([...log().matchAll(/ model-hold provider=/g)].length, 2, "each with its own count and hold");
		await until(() => held()?.provider === (b ?? second), "the second one's hold");
	});
}

test("a reference that looks like another provider's learns its provider from a run and shares the hold of every other reference on it", async () => {
	resolves.set("zai-org/GLM-5.1-FP8", "gateway"), resolves.set("moonshotai/kimi-k2.6", "gateway");
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20 };
	config({ towerModel: "moonshotai/kimi-k2.6", towerRuns: { modelBreaker: 2 } });
	const s = await start();
	event();
	await paneRun(s, 1, "done"); // a success teaches it too
	config({ towerModel: "zai-org/GLM-5.1-FP8", towerRuns: { modelBreaker: 2 } });
	event();
	await failRuns(s, clock, 2, 3);
	await until(() => held()?.provider === "gateway", "the gateway's hold");
	config({ towerModel: "moonshotai/kimi-k2.6", towerRuns: { modelBreaker: 2 } });
	event();
	await new Promise((resolve) => setTimeout(resolve, 200)); // several wakes of 40 ms
	assert.equal(world.pis.size, 3, "the other reference is on the held provider");
	assert.equal([...log().matchAll(/ model-hold provider=/g)].length, 1);
});

test("a run extension that reports no provider keeps the breaker, on the reference; the first run that reports one moves the count and its probe to the provider", async () => {
	resolves.set("prim/model-1", null);
	config({ towerRuns: { modelBreaker: 2 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2);
	await until(() => held()?.provider === "prim/model-1", "held on the reference");
	resolves.set("prim/model-1", "elsewhere");
	clock.advance(200);
	const probe = await paneRun(s, 3, "failed");
	assert.match(log(), new RegExp(`run-model-hold workspace=wA run=${probe.run} provider=elsewhere kind=usage n=3`), "both failures counted, once each, and the probe's hold again");
	assert.equal(healthNotices().length, 1, "no second notice for the same hold");
	await until(() => held()?.provider === "elsewhere", "the card names the provider now");
	clock.advance(450);
	await paneRun(s, 4, "done");
	assert.match(log(), / model-recovered provider=elsewhere/);
	assert.equal(held(), undefined);
});

test("a probe that ends without a word of its model gives back the probe of the provider it reported", async () => {
	resolves.set("prim/model-1", null);
	config({ towerRuns: { modelBreaker: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await paneRun(s, 1, "failed");
	clock.advance(250);
	await until(() => world.pis.size === 2, "the probe");
	const [run, pi] = [...world.pis.entries()][1]!;
	await until(() => readRun(world.slot, "wA", run)?.pid, "the run's pid");
	const token = String((await ask(s, { cmd: "claim", runId: run, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token);
	await ask(s, { cmd: "run-poll", token, idle: false, modelFailed: false, modelProvider: "prim" });
	world.live.delete(pi.pid);
	await until(() => readRun(world.slot, "wA", run)?.endedAt, "the probe's end");
	clock.advance(200);
	event();
	await paneRun(s, 3, "done");
	assert.match(log(), / model-recovered provider=prim/);
});

test("a model switched inside a run teaches nothing of the tower's own model", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	world.runClock = fakeClock();
	const s = await start();
	event();
	await paneRun(s, 1, "reached", USAGE, "wA", async (t) => void (await ask(s, { cmd: "run-poll", token: t, idle: false, modelFailed: false, modelProvider: "elsewhere" })));
	resolves.set("prim/model-1", null);
	event();
	await paneRun(s, 2, "failed");
	await until(() => held()?.provider === "prim", "held on what the first run's reference resolved to");
});

test("what a run says of its provider is checked: anything that is no provider id is as if it said nothing", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	world.runClock = fakeClock();
	const s = await start();
	for (const [n, bad] of ["x".repeat(65), "two\twords", "a\nb", "", 7, { id: "prim" }].entries()) {
		resolves.set(`prim/bad-${n}`, bad as string);
		config({ towerModel: `prim/bad-${n}`, towerRuns: { modelBreaker: 1 } });
		event();
		await paneRun(s, n + 1, "failed");
		await until(() => held()?.provider === `prim/bad-${n}`, `held on its reference: ${JSON.stringify(bad)}`);
	}
});

test("Pi resolves a pinned provider/model-id on that provider only, an id with a slash too, and refuses a provider it does not know", () => {
	const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: false }), models = [model("moonshotai", "kimi-k2.6"), model("gateway", "moonshotai/kimi-k2.6"), model("gateway", "small")];
	const pin = (provider: string, reference: string) => resolveCliModel({ cliProvider: provider, cliModel: reference, modelRuntime: { getModels: () => models, hasConfiguredAuth: (id: string) => id === "moonshotai" } as never });
	const got = (provider: string, reference: string) => ((m) => m && `${m.provider} ${m.id}`)(pin(provider, reference).model);
	assert.equal(got("gateway", "gateway/moonshotai/kimi-k2.6"), "gateway moonshotai/kimi-k2.6");
	assert.equal(got("moonshotai", "moonshotai/kimi-k2.6"), "moonshotai kimi-k2.6");
	assert.equal(got("gateway", "Gateway/small"), "gateway small");
	assert.equal(got("gateway", "gateway/not-listed"), "gateway not-listed", "an id Pi does not list stays on the provider");
	assert.match(pin("nowhere", "nowhere/kimi-k2.6").error ?? "", /Unknown provider "nowhere"/);
});

test("a provider and a fallback whose names have spaces are held and pinned as any other", async () => {
	config({ towerModel: "My Gateway/m", towerRuns: { modelBreaker: 1 }, towerFallback: { model: "Other GW/x" } });
	world.runClock = fakeClock();
	const s = await start();
	event();
	await paneRun(s, 1, "failed");
	const second = await paneRun(s, 2, "done");
	assert.deepEqual([option(second.run, "--provider"), modelOf(second.run)], ["other gw", "Other GW/x"]);
	assert.match(log(), / model-hold provider="my gateway"/);
});

// --- several workspaces ------------------------------------------------------------------------------------------------------------------------------------------------------

const DAY_USAGE = () => ({ kind: "usage", resetAt: Date.now() + 20 * 60 * MIN });
const startTwo = async () => {
	const s = await start();
	await ask(s, { cmd: "ensure-tower", workspace: "wB" });
	await until(() => world.client("sb-tower-wb"), "the second tower identity");
	return s;
};
const heldB = () => world.expose!.runs.status("wB")!.notices.find((n) => n.id === "model");
/** The `n`th run of a workspace, claimed and left at work. */
const claimed = async (s: Running, workspace: string, n = 1) => {
	const nth = () => [...world.pis].filter(([, pi]) => pi.pane.startsWith(`${workspace}:`))[n - 1];
	await until(nth, `${workspace}'s run ${n}`);
	const [run, pi] = nth()!;
	await until(() => readRun(world.slot, workspace, run)?.pid, "the run's pid");
	const token = String((await ask(s, { cmd: "claim", runId: run, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token);
	return { token, end: async () => (world.live.delete(pi.pid), void (await until(() => readRun(world.slot, workspace, run)?.endedAt, "the run's end"))) };
};

test("with no towerModel, a dead provider in one project holds no tower of a project whose default model is on another", async () => {
	config({ towerModel: undefined, towerRuns: { modelBreaker: 1 } });
	world.runClock = fakeClock();
	const s = await startTwo();
	resolves.set("", "healthy");
	event("wB");
	await paneRun(s, 1, "done", USAGE, "wB");
	resolves.set("", "dead");
	event();
	await paneRun(s, 1, "failed", DAY_USAGE());
	await until(() => held()?.provider === "dead", "the first tower's hold");
	resolves.set("", "healthy");
	event("wB");
	await paneRun(s, 2, "done", USAGE, "wB");
	assert.equal(held()?.provider, "dead", "the first tower still waits");
});

test("with no towerModel and no provider reported, each workspace has a count and a hold of its own, and the head is told which", async () => {
	config({ towerModel: undefined, towerRuns: { modelBreaker: 1 } });
	resolves.set("", null);
	const clock = (world.runClock = fakeClock());
	const s = await startTwo();
	event();
	await paneRun(s, 1, "failed", DAY_USAGE());
	await until(() => held()?.provider === "Pi's default model", "the first tower's hold");
	assert.match(noticeRows({ state: "standing", queued: 1, allyRuns: [], notices: [held()!], parked: [] } as never, { locale: "zh-TW" })[0]!.text, /^Pi 的預設模型 /);
	event("wB");
	await paneRun(s, 1, "failed", DAY_USAGE(), "wB");
	await until(heldB, "the second tower's hold, after a run of its own");
	assert.equal(new Set(healthNotices().map((e) => e.text)).size, 2);
	for (const e of healthNotices()) assert.match(e.text, /^Tower and head runs on Pi's default model in workspace .+ are held/);
	clock.advance(1000);
	world.expose!.runs.boss("wB", "try now");
	await paneRun(s, 2, "done", USAGE, "wB");
	assert.equal(heldB(), undefined);
	assert.equal(held()?.provider, "Pi's default model", "the first tower's hold and its notice stand");
	event();
	await new Promise((resolve) => setTimeout(resolve, 200)); // several wakes of 40 ms
	assert.equal([...world.pis.values()].filter((pi) => pi.pane.startsWith("wA:")).length, 1);
});

test("a probe refused before launch is given back though another run moved its hold to the provider meanwhile", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	resolves.set("prim/model-1", null);
	const clock = (world.runClock = fakeClock());
	world.runTimers = { modelHold: 200, refuse: 100 };
	const s = await startTwo();
	event("wB");
	const b = await claimed(s, "wB");
	event();
	await paneRun(s, 1, "failed");
	await until(held, "the hold on the reference");
	let allow!: () => void;
	const calls = world.settingsCalls;
	world.settingsHold = new Promise<void>((resolve) => (allow = resolve));
	clock.advance(250);
	await until(() => world.settingsCalls > calls, "the probe waits on its settings check");
	await ask(s, { cmd: "run-poll", token: b.token, idle: false, modelFailed: false, modelProvider: "prim" });
	const dir = join(towerDir(world.slot, "wA"), "runs");
	renameSync(dir, `${dir}-saved`);
	writeFileSync(dir, "not a directory");
	allow();
	await until(() => log().includes("run-begin"), "the probe could not start");
	rmSync(dir);
	renameSync(`${dir}-saved`, dir);
	await b.end();
	resolves.set("prim/model-1", "prim");
	event("wB"); // its workspace learned the provider, so its next run needs the probe
	clock.advance(1000);
	await paneRun(s, 2, "done", USAGE, "wB");
	assert.match(log(), / model-recovered provider=prim/);
});

test("a probe that another run's word moved is given back when its own run then names a third provider", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	resolves.set("prim/model-1", null);
	const clock = (world.runClock = fakeClock());
	world.runTimers = { modelHold: 200, refuse: 100 };
	const s = await startTwo();
	event("wB");
	const b = await claimed(s, "wB");
	event();
	await paneRun(s, 1, "failed");
	await until(held, "the hold on the reference");
	clock.advance(250);
	const probe = await claimed(s, "wA", 2);
	await ask(s, { cmd: "run-poll", token: b.token, idle: false, modelFailed: false, modelProvider: "prim" });
	await ask(s, { cmd: "run-poll", token: probe.token, idle: false, modelFailed: false, modelProvider: "other" });
	await b.end();
	resolves.set("prim/model-1", "prim");
	event("wB");
	clock.advance(1000);
	await paneRun(s, 2, "done", USAGE, "wB"); // the provider's next probe, while the run that named another still works
	assert.match(log(), / model-recovered provider=prim/);
});

test("a run that says late which provider its reference is on moves no hold there that is older than the provider's last answer", async () => {
	config({ towerModel: "a/m", towerRuns: { modelBreaker: 1 } });
	resolves.set("a/m", null), resolves.set("b/m", "gateway");
	const clock = (world.runClock = fakeClock());
	const s = await startTwo();
	event("wB");
	const b = await claimed(s, "wB");
	event();
	await paneRun(s, 1, "failed", DAY_USAGE());
	await until(() => held()?.provider === "a/m", "the hold on the reference");
	clock.advance(1000);
	config({ towerModel: "b/m", towerRuns: { modelBreaker: 1 } });
	event();
	await paneRun(s, 2, "done");
	await ask(s, { cmd: "run-poll", token: b.token, idle: false, modelFailed: false, modelProvider: "gateway" });
	event();
	await paneRun(s, 3, "done");
	assert.deepEqual(healthNotices().map((e) => /work again/.test(e.text)), [false, true], "the head is told that the reference's hold is over");
});

// --- a hold and a computer that slept -----------------------------------------------------------------------------------------------------------------------------------------

for (const [what, act] of [
	["a new event", () => event()],
	["a message from the boss", () => void world.expose!.runs.boss("wA", "try now")],
	["Retry", () => world.expose!.runs.retry("wA")],
] as const) {
	test(`after a sleep in which the clock passed the hold's end and its timer stood still, ${what} starts a run`, async () => {
		config({ towerRuns: { modelBreaker: 1 } });
		const clock = (world.runClock = fakeClock());
		const s = await start();
		event();
		await paneRun(s, 1, "failed", { kind: "usage", resetAt: Date.now() + 60 * MIN });
		await until(held, "the hold");
		clock.advance(8 * 60 * MIN);
		act();
		await paneRun(s, 2, "done");
		assert.match(log(), / model-recovered provider=prim/);
	});
}

test("after such a sleep a held tower starts by itself: its timer never waits for the whole hold", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { modelHold: 200 }; // the look at a held wake: every minute, or this when it is shorter
	const s = await start();
	event();
	await paneRun(s, 1, "failed", { kind: "usage", resetAt: Date.now() + 60 * MIN });
	await until(held, "the hold");
	clock.advance(8 * 60 * MIN);
	await paneRun(s, 2, "done");
});

test("a new login is noticed at a held tower's own look, with no event", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { modelHold: 200, modelRecheck: 30 * MIN };
	const s = await start();
	event();
	await paneRun(s, 1, "failed", { kind: "auth" });
	await until(() => held()?.cause === "auth", "the login hold");
	mkdirSync(world.env.PI_CODING_AGENT_DIR!, { recursive: true });
	writeFileSync(join(world.env.PI_CODING_AGENT_DIR!, "auth.json"), "{}");
	clock.advance(1000);
	await paneRun(s, 2, "done");
});

// --- a hold and the settings that made it ----------------------------------------------------------------------------------------------------------------------------------

for (const [what, act] of [
	["a new event", () => event()],
	["a message from the boss", () => void world.expose!.runs.boss("wA", "try now")],
	["Retry", () => world.expose!.runs.retry("wA")],
] as const) {
	test(`after towerModel moves off a held provider, ${what} starts a run on the new model`, async () => {
		config({ towerRuns: { modelBreaker: 1 } });
		world.runClock = fakeClock();
		const s = await start();
		event();
		await paneRun(s, 1, "failed", DAY_USAGE());
		await until(held, "the hold");
		config({ towerModel: "other/model-9", towerRuns: { modelBreaker: 1 } });
		act();
		const next = await paneRun(s, 2, "done");
		assert.equal(modelOf(next.run), "other/model-9");
		assert.equal(held(), undefined, "the card's notice goes");
	});
}

test("after the breaker is switched off during a hold, a new event starts a run on the tower's own model", async () => {
	config({ towerRuns: { modelBreaker: 1 } });
	world.runClock = fakeClock();
	const s = await start();
	event();
	await paneRun(s, 1, "failed", DAY_USAGE());
	await until(held, "the hold");
	config({ towerRuns: { modelBreaker: false } });
	event();
	const next = await paneRun(s, 2, "done");
	assert.equal(modelOf(next.run), "prim/model-1");
	assert.equal(held(), undefined);
});

test("a tower moved from one held provider to another waits for that one's hold, not for the first one's", async () => {
	config({ towerModel: "other/model-9", towerRuns: { modelBreaker: 1 } });
	const clock = (world.runClock = fakeClock());
	world.runTimers = { modelHold: 200 };
	const s = await start();
	event();
	await paneRun(s, 1, "failed", { kind: "other" }); // held for 100 ms of the clock
	config({ towerRuns: { modelBreaker: 1 } });
	event();
	await paneRun(s, 2, "failed", DAY_USAGE());
	await until(() => held()?.provider === "prim", "the long hold");
	config({ towerModel: "other/model-9", towerRuns: { modelBreaker: 1 } });
	event();
	await until(() => held()?.provider === "other", "the other provider's hold");
	clock.advance(150);
	const next = await paneRun(s, 3, "done");
	assert.equal(modelOf(next.run), "other/model-9");
});

for (const [what, act] of [
	["a new event", (ws: string) => void world.expose!.runs.notice(ws, "something happened", "k1")],
	["a message from the boss", (ws: string) => void world.expose!.runs.boss(ws, "try now")],
	["Retry", (ws: string) => world.expose!.runs.retry(ws)],
] as const) {
	test(`the head: after headModel moves off a held provider, ${what} starts a run on the new model`, async () => {
		config({ headModel: "head/model-1", towerRuns: { modelBreaker: 1 } });
		world.runClock = fakeClock();
		const s = await start(), { workspace: ws } = await world.expose!.head.ensure();
		const shown = () => world.expose!.runs.status(ws)!.notices.find((n) => n.id === "model");
		world.expose!.runs.notice(ws, "wake up", "k0");
		await paneRun(s, 1, "failed", DAY_USAGE(), ws);
		await until(() => shown()?.provider === "head", "the head's hold");
		config({ headModel: "other/model-9", towerRuns: { modelBreaker: 1 } });
		act(ws);
		const next = await paneRun(s, 2, "reached", USAGE, ws);
		assert.equal(modelOf(next.run), "other/model-9");
		assert.equal(shown(), undefined);
	});
}

test("an unreadable quota ledger leaves an explicit fallback-blocked notice", async () => {
	config({ towerRuns: { modelBreaker: 1 }, towerFallback: { model: "fb/model-2" } });
	world.runClock = fakeClock();
	const s = await start();
	writeFileSync(join(world.slot.dir, "tower-fallback.json"), "{broken");
	event();
	await paneRun(s, 1, "failed");
	await until(() => held()?.blocked === "ledger", "the fallback is blocked rather than launched");
	assert.equal(world.pis.size, 1);
	assert.match(held()?.text ?? "", /quota history could not be read or saved/);
});

test("no fallback run while the Claude usage reading is at the ceiling; under it, the fallback runs", async () => {
	config({ towerRuns: { modelBreaker: 2 }, towerFallback: { model: "claude-bridge/claude-sonnet-5-5", usageCeiling: 50 } });
	const clock = (world.runClock = fakeClock());
	const reading = (share: number) => writeFileSync(join(world.stateDir, "claude-usage.json"), JSON.stringify({ "7d": share, at: clock.now() / 1000 }));
	reading(0.6);
	world.runTimers = { backoff: 20, modelHold: 200 };
	const s = await start();
	event();
	await failRuns(s, clock, 1, 2);
	await until(() => held()?.blocked === "usage", "the ceiling has blocked a wake");
	assert.equal(world.pis.size, 2, "no fallback run");
	reading(0.3);
	clock.advance(200);
	const probe = await paneRun(s, 3, "failed");
	assert.equal(modelOf(probe.run), "prim/model-1", "the hold's end probes the tower's own model first");
	const fallback = await paneRun(s, 4, "done");
	assert.equal(modelOf(fallback.run), "claude-bridge/claude-sonnet-5-5", "under the ceiling, the fallback runs");
	assert.equal(held()?.level, "info", "the card says the fallback runs");
});

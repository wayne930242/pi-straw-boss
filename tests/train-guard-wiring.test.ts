import assert from "node:assert/strict";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { recordPath } from "../src/roles.ts";
import { cliCommand } from "../src/server/version.ts";
import { registerTrainGuard, signsOfTrain } from "../src/trainguard.ts";
import { until, World, type Agent, type AgentOptions } from "./fakes.ts";
import { sb } from "./train-fixtures.ts";
import { requestKey } from "../src/train/preflight.ts";

// The guard as the extension wires it (docs/specs/2026-11-07-train-workers.md §7, task 4): a train opened by a tower is guarded and briefed as a train, a main is not touched, and with the merge train off nothing is registered.

// The guard reads the contract the loaded `integrating` and `deploying` skills declare (train/contract.ts): the run's agent folder holds the two, and every session's pi lists them.
const SKILLS = ["integrating", "deploying"].map((name) => {
	const file = join(process.env.PI_CODING_AGENT_DIR!, "skills", name, "SKILL.md");
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, `---\nname: ${name}\ndescription: Use when testing ${name}.\nmetadata:\n  merge-train-contract: "1"\n---\n`);
	return { name: `skill:${name}`, source: "skill", sourceInfo: { path: file } };
});
const fresh = () => Object.assign(new World(), { commands: SKILLS });
let world = fresh();
afterEach(async () => {
	await world.stopAll();
	world = fresh();
});
const MANIFEST = "train:\n  project: acme\n  app: web\n  code: 2026-11-06-m\n";
type Blocked = { block?: boolean; reason?: string } | undefined;

async function withTrain(deps?: AgentOptions["deps"]) {
	world.herdr.onAgentStart = (pane) => void Object.assign(world.agent({ id: "train-1", name: "train 1106m", deps, pane: pane.pane_id, env: { STRAW_BOSS_ROLE: pane.env?.find((e) => e.startsWith("STRAW_BOSS_ROLE="))?.slice(16) ?? "" } }), { file: "/sessions/train-1.jsonl" }).start();
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const sender = world.agent({ id: "sender-1", name: "integ-acme", pane: "wA:p1", tab: "wA:t1" });
	await sender.start();
	await sender.promote();
	await tower.tool("boss_open_main", { role: "train", request: MANIFEST, sender: "integ-acme" });
	const pane = world.herdr.panes.find((p) => p.tokens.sb_role === "train")!;
	return { tower, sender, train: world.agents.find((a) => a.pane === pane.pane_id)! };
}
async function call(agent: Agent, toolName: string, input: Record<string, unknown>) {
	// Pi stops at the first block. A later train refusal must not mask an earlier startup refusal.
	const replies = await agent.fireAll("tool_call", { toolName, toolCallId: "c1", input });
	assert.ok(replies.length <= 1, `competing guards: ${JSON.stringify(replies)}`);
	const reply = replies[0] as Blocked;
	if (reply) assert.equal(reply.block, true);
	return reply;
}

test("a train opened by the tower is guarded: a todo without a step is blocked, a step passes, a monitor that is no step's is blocked", async () => {
	const { train } = await withTrain();
	await world.quiet();
	assert.equal(train.tokens.sb_role, "train");
	assert.match((await call(train, "todo", { action: "create", subject: "plain" }))?.reason ?? "", /^sb: every todo of a train is a step/);
	assert.equal(await call(train, "todo", { action: "create", subject: "step", metadata: { sb: sb({}, {}) } }), undefined);
	assert.match((await call(train, "MonitorCreate", { command: "npm test" }))?.reason ?? "", /^sb: a train's monitor runs one step: describe it "train 1106m #<id> <kind>"/);
	assert.equal(await call(train, "bash", { command: "ls" }), undefined, "its other tools are none of the guard's");
});

test("retire-train needs the live guard's explicit declaration and the exact handed-off request", async () => {
	const { train, tower, sender } = await withTrain();
	await world.quiet();
	const handoff = world.broker.delivered.find(d => d.to === train.id)!.message;
	const manifest = { type: 'custom_message', customType: 'intercom_message', content: handoff };
	train.transcript.push(manifest);
	const reg = train.regs.get("straw-boss/control")!;
	const ask = async (reqId: string, request: string) => {
		const proof = { train: "acme/2026-11-06-m", pane: train.pane, sender: sender.id, key: requestKey(sender.id, request) };
		reg.onEvent({ type: "message", fromSessionId: tower.id, payload: { version: 1, type: "retire-train", to: train.id, reqId, proof } });
		await world.quiet();
		const answer = world.broker.published.map(p => p.payload as { reqId: string; accepted: boolean; reason?: string }).find(p => p.reqId === reqId);
		assert.ok(answer);
		return answer;
	};
	assert.match((await ask("before", MANIFEST)).reason ?? "", /no matching abort/);
	assert.equal(await call(train, "call_tower", { why: "blocked", reply: false, message: "abort-before-assembly" }), undefined);
	assert.match((await ask("different", MANIFEST + " ")).reason ?? "", /no matching abort/);
	train.transcript.push({ type: 'message', message: { role: 'user', content: 'Stop. I changed the order.' } }, { type: 'message', message: { role: 'assistant', stopReason: 'error' } });
	assert.match((await ask('unanswered', MANIFEST)).reason ?? '', /unanswered/);
	train.transcript.splice(-2); // the manifest alone needs no answer
	const reply = await ask("original", MANIFEST);
	assert.equal(reply.accepted, true, reply.reason ?? "retirement declined");
});

test("an idle train with a finished check and no onDone delivery gets one turn, never a manufactured pass", async () => {
	let now = Date.now(), look!: () => Promise<void>;
	const { train } = await withTrain({ now: () => now, idleLook: fn => (look = fn, () => {}) });
	await world.quiet();
	const step = sb();
	train.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, subject: "tests", status: "in_progress", metadata: { sb: step } }], nextId: 2 } });
	const input = { description: "train 1106m #1 full-check", command: "npm test" };
	assert.equal(await call(train, "MonitorCreate", input), undefined);
	train.emit("monitor:started", { ...input, monitorId: "7" });
	const wakes = () => train.sent.filter(m => m.customType === "straw-boss-train-step");
	now += 600_000; await look(); assert.equal(wakes().length, 0, "a long-running check is not stuck");
	train.emit("monitor:finished", { monitorId: "7", status: "stopped", reason: "displaced" });
	for (let i = 0; i < 2; i++) { now += 600_000; await look(); } assert.equal(wakes().length, 0, "a check that another pi took over has not ended");
	train.emit("monitor:finished", { monitorId: "7", status: "error", exitCode: 1 });
	await look(); assert.equal(wakes().length, 0, "give the ordinary wake its turn");
	now += 120_000; train.pending = true; await look(); train.pending = false;
	train.idle = false; await look(); train.idle = true; assert.equal(wakes().length, 0);
	await look(); await look(); assert.equal(wakes().length, 1, "one fallback for this finished run");
	assert.match(wakes()[0]!.content, /#1 full-check.*failed/); assert.equal(wakes()[0]!.triggerTurn, true);
});

test("the local board reports what an idle train is waiting for, through the turn handling its completion", async () => {
	const { train, sender } = await withTrain(); await world.quiet();
	const row = async () => ((await sender.tool("board_read", { scope: "local" })).details as { local: { main: string; state: string; activity?: string }[] }).local.find(r => r.main === "train 1106m")!;
	train.emit("monitor:started", { monitorId: "7", command: "private-command", description: "merge check" });
	await world.quiet(); assert.equal((await row()).state, "commanding"); assert.match((await row()).activity!, /waiting on monitor merge check, /);
	train.emit("monitor:finished", { monitorId: "7", status: "completed", exitCode: 0 });
	train.emit("loop:fire", { loopId: "8", timestamp: Date.now(), monitorOutcome: { monitorId: "7" } });
	await world.quiet(); assert.match((await row()).activity!, /wake.*monitor merge check/);
	await train.fire("message_start", { message: { role: "custom", customType: "pi-loop-monitor", details: { loopId: "8" } } });
	assert.equal((await row()).state, "commanding", "the broker can still say idle during the wake's turn");
	await train.fire("agent_settled"); await world.quiet(); assert.equal((await row()).state, "idle");
});

test("the guard asks the session's pi which skills it loaded: a train whose pi lists no `deploying` is refused, and with both it passes", async () => {
	world.commands = SKILLS.slice(0, 1);
	const { train } = await withTrain();
	await world.quiet();
	const step = { action: "create", subject: "step", metadata: { sb: sb({}, {}) } };
	assert.match((await call(train, "todo", step))?.reason ?? "", /^sb: the merge train needs the skills `integrating` and `deploying` to declare merge-train contract 1, and pi loaded no skill named `deploying`/);
	world.commands = SKILLS;
	assert.equal(await call(train, "todo", step), undefined);
});

test("a main is not touched, and an integrator's train todo is checked", async () => {
	const { sender } = await withTrain();
	assert.equal(await call(sender, "todo", { action: "create", subject: "plain" }), undefined);
	assert.equal(await call(sender, "MonitorCreate", { command: "npm test", description: "tests" }), undefined);
	const train = { action: "create", subject: "train", metadata: { sb: { v: 1, kind: "merge" } } };
	assert.match((await call(sender, "todo", train))?.reason ?? "", /a train todo is the integrator's: call boss_duty/, "a coordinator holds no train todo");
	await sender.tool("boss_duty", { duty: "integrator", reason: "runs the project's trains" });
	assert.match((await call(sender, "todo", train))?.reason ?? "", /metadata\.sb\.kind must be train/);
});

test("a train's run starts with the train's own prompt, not the main's", async () => {
	const { train } = await withTrain();
	await world.quiet();
	const sections = await train.run();
	const text = Object.values(sections).join("\n");
	assert.match(text, /^You are a train\b/m);
	assert.match(text, /not a tab main/);
	assert.match(text, /`train:` manifest/);
	// The checkout path in the CLI command can itself contain “dispatch”.
	assert.doesNotMatch(text.replaceAll(cliCommand(), "{{cli}}"), /You are (?:a|the) main agent|dispatch/i);
});

test("with the merge train off, nothing is registered: no handler, no guard", () => {
	const handlers: string[] = [];
	const kit = {
		pi: { on: (name: string) => void handlers.push(name), events: { on: () => () => {} } },
		cfg: { env: { STRAW_BOSS_INTEGRATION: "off" }, now: Date.now }, guiDir: "/nonexistent/state", s: { isTrain: false, train: undefined, at: undefined }, role: () => "main", me: () => "x", tell: () => {},
	};
	assert.equal(registerTrainGuard(kit as never, undefined, { now: () => "integrator" } as never), undefined);
	assert.deepEqual(handlers, []);
	const on = { ...kit, cfg: { env: { STRAW_BOSS_INTEGRATION: "on" }, now: Date.now } };
	assert.ok(registerTrainGuard(on as never, undefined, { now: () => "integrator" } as never));
	assert.deepEqual([...new Set(handlers)].sort(), ["session_start", "session_tree", "tool_call", "tool_result", "turn_end"], "session_start and session_tree: the context of each session, for pi-todo-ledger's changes");
});

// ---- SB4-F001: the guard is closed while the role is unsettled (§22)

const UNSETTLED = /^sb: this session's train role is not settled yet/;
/** Pi awaits all session_start handlers on reload, but not the background train identity check. */
async function reloading(train: Agent, options: { env?: Record<string, string>; paneListGate?: Promise<void> } = {}) {
	const pane = world.herdr.panes.find((p) => p.tokens.sb_role === "train")!;
	await train.stop("reload");
	await world.quiet();
	const again = world.agent({ id: "train-1b", pane: pane.pane_id, env: options.env ?? { STRAW_BOSS_ROLE: "train" }, entries: train.entries, deps: { couple: false } });
	world.herdr.paneListGate = options.paneListGate;
	await again.fire("session_start", { reason: "reload" });
	return again;
}

test("after a /reload the train's tools stay closed until its role is settled, in the window before Herdr answers", async () => {
	const { train } = await withTrain();
	await world.quiet();
	const gate = Promise.withResolvers<void>();
	const again = await reloading(train, { paneListGate: gate.promise });
	try {
		await until(() => world.herdr.gated > 0, "Herdr to hold the pane list");
		assert.match((await call(again, "todo", { action: "create", subject: "x", metadata: { sb: sb({}, {}) } }))?.reason ?? "", UNSETTLED, "before the answer, a step cannot be made");
		assert.match((await call(again, "todo", { action: "update", id: 1, status: "completed", metadata: { sb: sb({}, {}) } }))?.reason ?? "", UNSETTLED);
		assert.match((await call(again, "MonitorCreate", { command: "npm test" }))?.reason ?? "", UNSETTLED);
		assert.equal(await call(again, "bash", { command: "ls" }), undefined, "its other tools are none of the guard's");
	} finally {
		world.herdr.paneListGate = undefined;
		gate.resolve();
	}
	await world.quiet();
	assert.match((await call(again, "todo", { action: "create", subject: "plain" }))?.reason ?? "", /^sb: every todo of a train is a step/, "settled: the guard of the train");
	assert.equal(await call(again, "todo", { action: "create", subject: "step", metadata: { sb: sb({}, {}) } }), undefined);
});

test("a Herdr that never answers leaves the window open: the tools stay closed", async () => {
	const { train } = await withTrain();
	await world.quiet();
	world.herdr.failReads = true;
	const stuck = await reloading(train);
	await world.quiet();
	assert.match((await call(stuck, "todo", { action: "create", subject: "x", metadata: { sb: sb({}, {}) } }))?.reason ?? "", UNSETTLED);
	assert.match((await call(stuck, "MonitorCreate", { command: "npm test" }))?.reason ?? "", UNSETTLED);
});

test("each local sign of a train closes the window alone: the saved entry without the env, the env without the entry", async () => {
	const { train } = await withTrain();
	await world.quiet();
	world.herdr.failReads = true;
	const entryOnly = await reloading(train, { env: {} });
	assert.match((await call(entryOnly, "todo", { action: "create", subject: "x" }))?.reason ?? "", UNSETTLED, "the entry");
	await entryOnly.stop("reload");
	const pane = world.herdr.panes.find((p) => p.tokens.sb_role === "train")!;
	const envOnly = world.agent({ id: "train-1c", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "train" }, entries: [], deps: { couple: false } });
	await envOnly.fire("session_start", { reason: "startup" });
	assert.match((await call(envOnly, "MonitorCreate", { command: "npm test" }))?.reason ?? "", UNSETTLED, "the env");
});

test("a session with no sign of a train is untouched while Herdr does not answer: a main's todo and monitor pass", async () => {
	world.herdr.failReads = true;
	const plain = world.agent({ id: "plain-1", name: "plain", pane: "wA:p9", tab: "wA:t9" });
	await plain.fire("session_start", { reason: "startup" });
	assert.equal(await call(plain, "todo", { action: "create", subject: "plain" }), undefined);
	assert.equal(await call(plain, "MonitorCreate", { command: "npm test", description: "tests" }), undefined);
});

test("the pending word is the sign taken at the start, and a settled session is not asked", async () => {
	const handlers = new Map<string, (event: Record<string, unknown>, ctx: unknown) => unknown>();
	const s = { isTrain: false, train: undefined, trainSettled: false, trainSign: false, at: undefined, saved: {} };
	const kit = {
		pi: { on: (name: string, fn: never) => void handlers.set(name, fn), events: { on: () => () => {} } },
		cfg: { env: {} as Record<string, string>, now: Date.now }, guiDir: "/nonexistent/state", s, role: () => undefined, me: () => "x", tell: () => {},
	};
	registerTrainGuard(kit as never, undefined, { now: () => "integrator" } as never);
	const ctx = { cwd: "/", sessionManager: { getBranch: () => [] } };
	const todo = async () => (await handlers.get("tool_call")!({ toolName: "todo", toolCallId: "c", input: { action: "create", subject: "x" } }, ctx)) as { reason?: string } | undefined;
	assert.equal(await todo(), undefined, "no sign");
	s.trainSign = true;
	assert.match((await todo())?.reason ?? "", UNSETTLED, "a sign");
	s.trainSettled = true;
	assert.equal(await todo(), undefined, "settled as no train");
});

test("the signs are read from the env, the saved entry and the pane's record, once", () => {
	const entry = (train: unknown) => [{ type: "custom", customType: "straw-boss", data: { openedPane: "wA:p2", train } }];
	const id = { project: "acme", code: "2026-11-06-m" };
	assert.equal(signsOfTrain({}, [], undefined), false, "no evidence");
	assert.equal(signsOfTrain({}, [], id), true, "the pane's role record");
	assert.equal(signsOfTrain({ STRAW_BOSS_ROLE: "train" }, [], undefined), true, "the env");
	assert.equal(signsOfTrain({ STRAW_BOSS_ROLE: "main" }, [], undefined), false);
	assert.equal(signsOfTrain({}, entry(id), undefined), true, "the saved entry");
	assert.equal(signsOfTrain({}, entry({ project: "../x", code: "bad" }), undefined), false, "an entry that names no train proves nothing");
});

test("a pi in a train's old shell that is no train settles as none once Herdr answers: its todo and monitor pass again", async () => {
	const stray = world.agent({ id: "stray-1", name: "stray", pane: "wA:p9", tab: "wA:t9", env: { STRAW_BOSS_ROLE: "train" } });
	// Hold the actual answer: session_start and tool handlers can yield long enough for an ungated lookup to settle.
	const gate = Promise.withResolvers<void>();
	world.herdr.paneListGate = gate.promise;
	try {
		await stray.fire("session_start", { reason: "startup" });
		await until(() => world.herdr.gated > 0, "Herdr to hold the pane list");
		assert.match((await call(stray, "todo", { action: "create", subject: "x" }))?.reason ?? "", UNSETTLED, "while unsettled");
		assert.match((await call(stray, "MonitorCreate", { command: "npm test", description: "tests" }))?.reason ?? "", UNSETTLED, "while unsettled");
	} finally {
		world.herdr.paneListGate = undefined;
		gate.resolve();
	}
	await world.quiet();
	assert.equal(await call(stray, "todo", { action: "create", subject: "x" }), undefined, "settled as no train");
	assert.equal(await call(stray, "MonitorCreate", { command: "npm test", description: "tests" }), undefined);
});

test("a reload captures the train record before the first session_start handler yields", async () => {
	const { train } = await withTrain();
	await world.quiet();
	await train.stop("reload");
	await world.quiet();
	world.herdr.failReads = true;
	const again = world.agent({ id: "record-only", pane: train.pane, deps: { couple: false } });
	assert.ok(train.file);
	again.file = train.file;
	const path = recordPath(world.stateDir, train.file);
	const started = again.fire("session_start", { reason: "reload" });
	renameSync(path, `${path}.away`);
	await started;
	assert.match((await call(again, "todo", { action: "create", subject: "plain" }))?.reason ?? "", UNSETTLED);
	assert.match((await call(again, "MonitorCreate", { command: "npm test" }))?.reason ?? "", UNSETTLED);
});

test("SB4R-F001: the signs are taken once at the start: moving the role record away mid-window does not open the guard", async () => {
	const { train } = await withTrain();
	await world.quiet();
	world.herdr.failReads = true;
	const pane = world.herdr.panes.find((p) => p.tokens.sb_role === "train")!;
	await train.stop("reload");
	await world.quiet();
	const again = world.agent({ id: "train-1d", pane: pane.pane_id, env: {}, entries: [], deps: { couple: false } });
	again.file = train.file;
	void again.fire("session_start", { reason: "reload" });
	await world.quiet();
	assert.match((await call(again, "todo", { action: "create", subject: "x" }))?.reason ?? "", UNSETTLED, "the record alone is a sign");
	const dir = join(world.stateDir, "roles");
	const moved = readdirSync(dir).map((name) => [join(dir, name), join(dir, `${name}.away`)] as const);
	assert.ok(moved.length > 0, "a record exists");
	for (const [from, to] of moved) renameSync(from, to);
	assert.match((await call(again, "todo", { action: "create", subject: "x" }))?.reason ?? "", UNSETTLED, "still refused with the record gone");
});

test("a manifest row keeps every ticket of a slip with 24 tickets", async () => {
	const { parseManifest } = await import("../src/trainguard.ts");
	const { MANIFEST_HEADER, slipBlock } = await import("./train-guard-rig.ts");
	const tickets = Array.from({ length: 24 }, (_, i) => `MP-${3600 + i}`);
	const m = parseManifest(`${MANIFEST_HEADER}  base: develop\n${slipBlock({ tickets: tickets.join(", ") })}\n`, () => undefined, { config: () => ({ ok: true, accept: [] }), exists: () => true, isAncestor: () => false });
	assert.deepEqual(m.cars[0]?.row?.tickets, tickets);
});

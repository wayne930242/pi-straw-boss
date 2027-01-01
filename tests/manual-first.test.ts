import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_EVENT } from "../src/background.ts";
import { joinCaps, readCaps, writeCap } from "../src/capacity.ts";
import { postItem } from "../src/pool/store.ts";
import { tellVia } from "../src/server/boardpanel.ts";
import { mainFacts } from "../src/server/capops.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";

async function setup(t: TestContext, prior?: "startup" | "reload" | "resume") {
	const world = new World(), { stateDir, herdr, broker } = world, project = repos().sb;
	t.after(() => world.stopAll());
	let now = Date.now(), auto = false;
	const a = world.agent({ id: "manual", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { now: () => now, cwd: () => project } });
	a.cwd = project;
	if (prior) {
		a.transcript.push({ type: "message", id: "a1", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } });
		await a.fire("session_start", { reason: prior });
		await world.quiet();
	} else await a.start();
	if (a.tokens.sb_role !== "main") await a.promote();
	assert.equal(a.tokens.sb_role, "main");
	const pane = herdr.pane(a.pane), sent: { to: string; text: string; noWake?: boolean }[] = [];
	const tell = tellVia(() => ({ isConnected: () => true, send: async (to, message) => {
		sent.push({ to, ...message });
		return { id: message.messageId!, delivered: true, delivery: "socket_delivered" };
	} }), "sb-server", stateDir, "capacity_notice");
	const deps = { stateDir, now: () => now, live: () => new Set([a.id]), cwdOf: () => project, autoOn: () => auto,
		tell: async (to: string, text: string) => (await tell(to, text)) === "delivered", tellTower: async () => false, tellHead: async () => false,
		log: (event: string) => assert.doesNotMatch(event, /error/) };
	const tick = async (unattended = false) => {
		const mains = mainFacts((await broker.sessionList()).map(s => ({ ...s, pid: process.pid })), herdr.panes, join(stateDir, "board"), now, file => statSync(file, { throwIfNoEntry: false })?.mtimeMs);
		assert.deepEqual(mains.map(m => [m.session, m.state]), [[a.id, "idle"]]);
		const caps = readCaps(join(stateDir, "capacity"), now, true);
		await createPoolWatch(deps).tick(mains, caps, joinCaps({ mains, caps, unattended, now, cores: 4, load1: 0 }));
		now += 60_000;
	};
	const post = (directed = false) => postItem(stateDir, { project, now, by: "session:poster", task: { subject: "Review another change", metadata: { cwd: project } },
		...(directed && { for: { session: a.id, until: now + 600_000 } }) });
	return { a, pane, sent, post, tick, stateDir, enableAuto: () => { auto = true; } };
}

test("an idle manual main gets no pool wake before its first turn, then the same item once, even across server restarts", async t => {
	const w = await setup(t), it = w.post();
	await w.tick();
	assert.equal(w.sent.length, 0, "joining a tab is not an assignment");
	w.a.emit(BACKGROUND_EVENT, undefined); // an empty capacity refresh is no turn either
	await w.tick();
	assert.equal(w.sent.length, 0);
	assert.equal(readCaps(join(w.stateDir, "capacity"))[0]?.open, 0);
	await w.a.fire("turn_start");
	await w.a.fire("turn_end");
	await w.tick(); await w.tick();
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, new RegExp(`kind=capacity_notice.*has work you can take: ${it.id}`));
});

test("pi -c protects the launch prompt even with its own conversation file and an old process's capacity record", async t => {
	const w = await setup(t, "startup"); w.post();
	writeCap(join(w.stateDir, "capacity"), { v: 1, session: w.a.id, updated: Date.now(), open: 0, doing: [], ready: [], turnPid: process.pid + 1 });
	for (const id of ["prior", w.a.id]) {
		const value = join(w.stateDir, `2026-12-13T00-00-00-000Z_${id}.jsonl`);
		writeFileSync(value, JSON.stringify({ type: "message", message: { role: "user", content: "Continue" } }) + "\n");
		w.pane.agent_session = { value };
		await w.tick();
		assert.equal(w.sent.length, 0, id);
	}
	w.a.emit(BACKGROUND_EVENT, undefined);
	await w.tick();
	assert.equal(w.sent.length, 0, "the new process did not inherit the old turn");
	await w.a.fire("turn_start"); await w.a.fire("turn_end");
	await w.tick();
	assert.equal(w.sent.length, 1);
});

for (const reason of ["reload", "resume"] as const) test(`/${reason} recognizes a prior assistant turn when the main rejoins`, async t => {
	const w = await setup(t, reason); w.post();
	await w.tick();
	assert.equal(w.sent.length, 1);
});

for (const mode of ["directed", "tower-opened", "ongoing", "unattended", "auto"] as const) test(`first-turn protection still delivers ${mode} work`, async t => {
	const w = await setup(t), it = w.post(mode === "directed");
	if (mode === "tower-opened") w.pane.tokens.sb_opened_by = "requester";
	if (mode === "ongoing") {
		w.a.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, status: "in_progress", subject: "Prior assignment" }], nextId: 2 } });
		w.a.emit(BACKGROUND_EVENT, undefined);
	}
	if (mode === "auto") w.enableAuto();
	await w.tick(mode === "unattended");
	assert.deepEqual(w.sent.map(m => [m.to, m.text.includes(it.id), Boolean(m.noWake)]), [[w.a.id, true, false]]);
});

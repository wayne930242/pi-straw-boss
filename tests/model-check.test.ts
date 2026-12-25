import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, readCaps } from "../src/capacity.ts";
import { defaultModel, givenModel, lastModel, modelMiss } from "../src/modelcheck.ts";
import { type Agent, World } from "./fakes.ts";
import { boxWorld } from "./box-world.ts";

// A new main of an unattended device that runs on another model than was wanted says so (boss 2026-12-25, docs/specs/2026-11-24-capacity.md "The model a main runs on"): pi falls back to its provider's default with no word.

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const agentDir = (settings: object) => { const d = mkdtempSync(join(process.env.SB_TEST_ROOT!, "agent-")); writeFileSync(join(d, "settings.json"), JSON.stringify(settings)); return d; };
const WANT = { defaultProvider: "acme", defaultModel: "big-2" }, small = { provider: "acme", id: "small-1" };
const registry = (knows: boolean, auth = true) => ({ find: () => (knows ? { provider: "acme", id: "big-2" } : undefined), hasConfiguredAuth: () => auth }) as never;
const unattended = (yes: boolean) => ({ home: "/", policy: { path: "/etc/straw-link/policy.json", uid: 1000, stat: () => ({ uid: 0, symlink: false }), writable: () => false, read: () => JSON.stringify({ unattended: yes }) } }) as never;

test("the default is settings.json's, a trusted project's before the agent folder's; none when it cannot be read", () => {
	const dir = agentDir(WANT), project = mkdtempSync(join(process.env.SB_TEST_ROOT!, "project-"));
	mkdirSync(join(project, ".pi"));
	writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ defaultModel: "big-3" }));
	assert.equal(defaultModel(dir), "acme/big-2");
	assert.equal(defaultModel(dir, project), "acme/big-3");
	assert.equal(defaultModel(agentDir({})), undefined);
	assert.equal(defaultModel("/nowhere"), undefined);
});

test("a --model of pi's start comes first; a pattern is pi's to resolve", () => {
	assert.equal(givenModel(["node", "pi", "--name", "x"]), undefined);
	assert.equal(givenModel(["node", "pi", "--model", "acme/big-2:high"]), "acme/big-2");
	assert.equal(givenModel(["node", "pi", "--model", "router/acme/big:free"]), "router/acme/big:free");
	for (const pattern of ["big", "acme/*"]) assert.equal(givenModel(["node", "pi", "--model", pattern]), null);
	assert.equal(givenModel(["node", "pi", "--provider", "acme", "--model", "a/b"]), null);
});

test("a session with a history wants the model it last ran on", () => {
	const chose = { type: "model_change", provider: "acme", modelId: "big-1" }, said = { type: "message", message: { role: "assistant", provider: "acme", model: "small-1" } };
	assert.equal(lastModel([chose]), undefined, "a session pi just made has only pi's own choice");
	assert.equal(lastModel([chose, said]), "acme/big-1");
	assert.equal(lastModel([said]), "acme/small-1");
	assert.equal(lastModel([chose, said, { ...chose, modelId: "big-9" }]), "acme/big-9");
});

test("a miss names both models and why, as far as this pi can tell", () => {
	const o = { wanted: "acme/big-2", model: small, now: 5, upMs: 8 * 86_400_000 };
	assert.deepEqual(modelMiss({ ...o, registry: registry(false) }), { wanted: "acme/big-2", runs: "acme/small-1", why: "the pi of this pane, started 8 d ago, does not know that model", at: 5 });
	assert.match(modelMiss({ ...o, registry: registry(true, false) })!.why, /no login for its provider/);
	assert.match(modelMiss({ ...o, registry: registry(true) })!.why, /pi chose another/);
	assert.equal(modelMiss({ ...o, model: undefined })!.runs, "no model");
	assert.equal(modelMiss({ ...o, model: { provider: "acme", id: "big-2" } }), undefined);
	assert.equal(modelMiss({ ...o, wanted: undefined }), undefined);
});

async function opened(o: { box: boolean; tokens?: Record<string, string>; before?(a: Agent): void; settings?: object }) {
	world.herdr.addTab("wA:t5", "opened");
	world.herdr.addPane("wA:p5", "wA:t5").tokens = { sb_open_main: "1", sb_opened_by: "s1", ...o.tokens };
	const m = world.agent({ id: "opened-1", pane: "wA:p5", tab: "wA:t5", env: { STRAW_BOSS_ROLE: "main", PI_CODING_AGENT_DIR: agentDir(o.settings ?? WANT) }, deps: { link: unattended(o.box) } });
	Object.assign((m as unknown as { ctx: object }).ctx, { model: small, modelRegistry: registry(false) });
	o.before?.(m);
	await m.start();
	await world.quiet();
	return m;
}
const heard = (m: Agent) => m.sent.filter((x) => x.customType === "straw-boss-model");
const cap = () => readCaps(capDir(join(world.stateDir, "board")), Date.now(), true).find((c) => c.session === "opened-1");

test("a main sb opened, or that takes over, reads the miss before its first prompt and keeps it in its capacity file until it runs on another model", async () => {
	for (const tokens of [{}, { sb_handover_from: "old-main" }] as Record<string, string>[]) {
		const m = await opened({ box: true, tokens });
		assert.equal(m.tokens.sb_role, "main");
		assert.equal(heard(m).length, 1);
		assert.match(heard(m)[0]!.content, /^sb: you run on acme\/small-1, not on acme\/big-2, the model this main should have: the pi of this pane does not know that model\. Your tower is told\./);
		assert.equal(heard(m)[0]!.triggerTurn, false, "the first prompt starts its turn");
		await m.fire("turn_start");
		assert.deepEqual([cap()?.model?.wanted, cap()?.model?.runs], ["acme/big-2", "acme/small-1"]);
		await m.fire("model_select", { source: "set", model: { provider: "acme", id: "big-2" } });
		assert.equal(cap()?.model, undefined);
		await world.stopAll();
		world = new World();
	}
});

test("a reopened main is compared with the model it last ran on", async () => {
	const m = await opened({ box: true, before: (a) => a.transcript.push({ type: "message", message: { role: "assistant", provider: "acme", model: "big-1", content: [] } }) });
	assert.match(heard(m)[0]!.content, /not on acme\/big-1/);
});

test("nothing is said on an attended device, or where the model is the wanted one or none is named", async () => {
	for (const o of [{ box: false }, { box: true, settings: { defaultProvider: "acme", defaultModel: "small-1" } }, { box: true, settings: {} }]) {
		assert.deepEqual(heard(await opened(o)), []);
		await world.stopAll();
		world = new World();
	}
});

test("the server tells the tower, the standing main and the controller's side once; a server that starts again repeats nothing", async () => {
	const sent: string[] = [], { w, make, pass } = boxWorld({ unattended: true, over: () => ({ toDelegate: async (t: string) => void sent.push(t) }) });
	w.cap("s-a", [{ id: 1 }], { model: { wanted: "acme/big-2", runs: "acme/small-1", why: "the pi of this pane does not know that model", at: w.clock.now() } });
	w.mains[0]!.paneStatus = "working";
	await pass(make(), 2);
	await pass(make(), 60);
	const text = 'capacity model · main "api" · runs on acme/small-1, not on acme/big-2: the pi of this pane does not know that model';
	assert.deepEqual(w.of("s-a", "model").map((e) => [e.text, e.workspace, e.standing, e.main]), [[text, "w1", "s-st", undefined]]);
	assert.equal(sent.length, 1);
	assert.ok(sent[0]!.includes(text));
});

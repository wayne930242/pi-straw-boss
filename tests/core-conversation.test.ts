import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { type ExtensionUIContext, createAgentSession, DefaultResourceLoader, ModelRuntime, SettingsManager, SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createStrawBoss } from "../src/panefull.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { World, PROMPT_DIR, type Peer, until } from "./fakes.ts";

for (const [duty, working, cut] of [["coordinator", true, true], ["standing", true, true], ["standing", true, false], ["standing", false, false], ["coordinator", true, false]] as const) test(`a core restore keeps the ${duty} main's prompt and tools in its first model request, working=${working}, cut=${cut}`, async t => {
	const f = await fixture(t, fakeCore), world = new World(), { herdr, broker, stateDir } = world;
	const agentDir = realpathSync(f.cwd), cwd = join(agentDir, "project"), root = join(agentDir, "sessions");
	mkdirSync(cwd); mkdirSync(root);
	herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	await f.core.request({ op: "open", id: "m1", key: "m1", cwd, argv: ["pi"], on_loss: "restore", labels: { group: "wA", "token:sb_open_main": "first\n1", "token:sb_open_duty": `first\n${duty}` } });
	const row = f.server.rows.get("m1")!; row.pid = process.pid; row.started = 1;
	t.after(() => world.stopAll());
	const start = async (file?: string) => {
		const manager = file ? SessionManager.open(file) : SessionManager.create(cwd, root), id = manager.getSessionId();
		if (file && cut) manager.appendMessage({ role: "user", content: [{ type: "text", text: "Go on." }], timestamp: 1 });
		const quiet = !!file && !cut && duty === "coordinator"; // core counts work that ended within 5 s; the reply was complete
		const pair: Peer = { id, name: "Build", pane: "core:m1", regs: new Map() };
		broker.connect(pair);
		const env = { SBCORE_ID: "m1", SBCORE_HOME: f.cwd, PI_INTERCOM_SESSION_ID: id, PI_CODING_AGENT_DIR: agentDir, STRAW_BOSS_ROLE: "main" };
		const faux = createFauxCore({ models: [{ id: "faux-1" }] });
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
		runtime.registerProvider("faux", { api: faux.api as never, baseUrl: "http://faux.invalid", apiKey: "x", streamSimple: faux.streamSimple as never, models: [{ id: "faux-1", name: "faux", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 4000 }] });
		let settled = false, called = false, main = false;
		const removed: string[] = [];
		faux.setResponses([context => {
			main = getCurrentSystemPrompt(context.messages).includes(duty === "standing" ? "You are the standing main of Herdr tab" : "You are the main agent of Herdr tab");
			for (const m of context.messages) if (m.role === "system") removed.push(...(m.toolsRemoved ?? []).map(tool => tool.name));
			return fauxAssistantMessage([fauxToolCall("late_tool", {})], { stopReason: "toolUse" });
		}, fauxAssistantMessage("Done.")]);
		const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [pi => {
			pi.events.on("intercom:extension-register", value => broker.register(pair, value as never));
			pi.events.on("intercom:outbox-request", value => broker.outbox({ ...pair, emit: (key: string, data: unknown) => pi.events.emit(key, data) } as never, value as never));
			createStrawBoss({ env, stateDir, promptDir: PROMPT_DIR, run: herdr.runFor("none"), api: herdr.api, watch: world.watch, events: herdr.events, autoTower: false, cwd: () => cwd, server: null,
				ask: async r => r.cmd === "gui-lan-face" ? { ok: true, face: "test" } : { ok: true, rows: [], towers: [], watches: [] } })(pi);
		}, pi => {
			pi.on("session_start", () => pi.registerTool({ name: "late_tool", label: "late", description: "late", parameters: Type.Object({}), execute: async () => {
				called = true; return { content: [{ type: "text", text: "ok" }], details: undefined };
			} }));
			pi.on("agent_settled", () => { settled = true; });
		}] });
		await loader.reload();
		const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model: runtime.getModel("faux", "faux-1")!, resourceLoader: loader, sessionManager: manager, settingsManager: SettingsManager.inMemory({}) });
		const uiContext = { confirm: async () => true, custom: async () => true, getEditorText: () => "", notify() {}, setStatus() {}, setWidget() {}, setEditorText() {} } as unknown as ExtensionUIContext;
		try {
			await session.bindExtensions({ mode: "tui", uiContext });
			if (!file) {
				await until(() => row.labels["token:sb_role"]?.endsWith("\nmain"), "first main joined");
				await session.prompt("Start.");
			}
			if (quiet) {
				await until(() => row.labels.file === file && row.labels["token:sb_role"]?.endsWith("\nmain"), "main joined again"); await new Promise(done => setTimeout(done, 100));
				assert.equal(session.messages.filter(m => m.role === "custom" && m.customType === "sb_core_restored").length, 0); assert.equal(called, false);
				return file;
			}
			await until(() => settled, "model completed");
			assert.deepEqual(removed, []); assert.ok(main); assert.ok(called);
			assert.equal(session.messages.filter(m => m.role === "custom" && m.customType === "sb_core_restored").length, Number(!!file));
			assert.ok(!session.messages.some(m => m.role === "custom" && String(m.content).includes("Herdr restart")));
			if (file && duty === "standing") {
				const text = session.messages.filter(m => m.role === "custom").map(m => String(m.content)).join("\n");
				assert.match(text, /Re-arm your watches/); assert.equal(/mid-turn|核心已復原這次工作/.test(text), cut);
			}
			return manager.getSessionFile()!;
		} finally { broker.disconnect(pair); session.dispose(); }
	};
	const file = await start();
	row.started++; row.life.restored = working; row.life.losses = [1];
	await start(file);
});

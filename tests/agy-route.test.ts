import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createHost } from "../src/host/index.ts";
import { fakePi } from "./host-fake.ts";

// An agy child (Maestro's `harness: "agy"`) is reached through Maestro's run session, which types into its Herdr pane; a Pi child keeps pi-intercom.
// No real agy and no real Herdr: the run session is a fake that records the sends and refuses on demand.
const root = fileURLToPath(new URL("..", import.meta.url));
type Runtime = { runningSubagents: Map<string, unknown>; session?: unknown };
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function world() {
	const f = fakePi(`${root}src/host/index.ts`), dir = mkdtempSync(join(tmpdir(), "agy-route-")), entries: unknown[] = [];
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pi-intercom", version: "0.19.0" }));
	writeFileSync(join(dir, "index.ts"), ""); f.foreign(join(dir, "index.ts"), { tool: "intercom" });
	Object.assign(f.ctx.sessionManager, { getEntries: () => entries, getSessionDir: () => dir, getSessionId: () => "parent", getSessionFile: () => join(dir, "now_parent.jsonl") });
	let presence: ((e: object) => void) | undefined;
	f.pi.events.on("intercom:extension-register", raw => {
		const r = raw as { namespace: string; onEvent(e: object): void; onReady(c: object): void };
		if (r.namespace !== "sb.agy-route") return;
		presence = r.onEvent; r.onReady({ listSessions: async () => [], unregister() {} }); presence({ type: "connection", connected: true, supported: true });
	});
	createHost({ choice: () => ({ host: "sb", from: "test" }), root })(f.pi);
	await f.emit("session_start");
	const steer = f.tools.findLast(t => t.name === "subagent_steer")?.tool;
	assert.ok(steer, "the active host must expose subagent_steer");
	const runtime = (globalThis as unknown as Record<symbol, Runtime>)[Symbol.for("pi-subagents/runtime")]!, before = runtime.session;
	const sends: { control: string; text: string }[] = [];
	let refusal: string | undefined;
	runtime.session = { getControlTaskId: (id: string) => (runtime.runningSubagents.has(id) ? `control-${id}` : undefined), send: async (control: string, text: string) => { if (refusal) throw new Error(refusal); sends.push({ control, text }); } };
	cleanup = async () => { runtime.runningSubagents.clear(); runtime.session = before; await f.emit("session_shutdown", { reason: "quit" }); rmSync(dir, { recursive: true, force: true }); };
	const add = (name: string, { owner = "parent", agy = true, harness = "agy" } = {}) => {
		const id = randomUUID(), art = join(dir, "artifacts", owner), sessionFile = join(dir, `now_${id}.jsonl`), activityFile = join(art, "subagent-activity", `${id}.json`), launchScriptFile = join(art, "subagent-scripts", `${name}-${id}.sh`);
		mkdirSync(join(art, "subagent-activity"), { recursive: true }); writeFileSync(activityFile, JSON.stringify({ phase: "active" }));
		entries.push({ type: "message", message: { role: "toolResult", toolName: "subagent", details: { id, name, launchScriptFile, sessionFile } } });
		runtime.runningSubagents.set(id, { id, name, sessionFile, launchScriptFile, lifecycle: { process: { kind: "running" } }, ...(agy ? { harness } : { activityFile }) });
		return { id, name };
	};
	const call = (args: { id?: string; name?: string }, message = "Check the units.") => steer.execute("call", { ...args, message }, undefined, undefined, f.ctx) as Promise<{ details: { status: string }; content: { text: string }[] }>;
	const guard = async (to: string, action = "send") => {
		for (const h of f.handlers.get("tool_call") ?? []) { const r = await h({ type: "tool_call", toolName: "intercom", input: { action, to } }, f.ctx); if (r !== undefined) return r; }
	};
	return { f, add, call, sends, guard, exit: (id: string) => { (runtime.runningSubagents.get(id) as { lifecycle: { process: { kind: string } } }).lifecycle.process.kind = "exited"; }, presence: (e: object) => presence?.(e), refuse: (text: string | undefined) => { refusal = text; } };
}

test("intercom guards only this session's live agy addresses and yields a shared name to pi", async () => {
	const w = await world(), run = w.add("gemini"), blocked = { block: true, reason: "gemini is an agy child; intercom cannot reach it — use subagent_steer (it types into its pane through Herdr)" };
	assert.deepEqual(await w.guard(run.id), blocked); assert.deepEqual(await w.guard(run.name, "ask"), blocked);
	w.presence({ type: "session_joined", session: { id: "main", name: "Gemini" } });
	assert.equal(await w.guard(run.name), undefined); assert.deepEqual(await w.guard(run.id), blocked);
	assert.equal(await w.guard(w.add("foreign", { owner: "another" }).id), undefined);
	assert.equal(await w.guard(w.add("reader", { agy: false }).id), undefined); assert.deepEqual(w.sends, []);
});

test("codex refuses steer and intercom without sending", async () => {
	const w = await world(), run = w.add("video", { harness: "codex" });
	const r = await w.call({ id: run.id });
	const reason = "a codex child takes no messages; cancel and resume it with the message";
	assert.equal(r.details.status, "refused"); assert.equal(r.content[0]!.text, reason);
	assert.deepEqual(await w.guard(run.id), { block: true, reason }); assert.deepEqual(w.sends, []);
});

test("a disconnected roster yields names but not an owned live run id", async () => {
	const w = await world(), run = w.add("gemini");
	w.presence({ type: "connection", connected: false, supported: false });
	assert.equal(await w.guard(run.name), undefined); assert.equal((await w.guard(run.id) as { block: boolean }).block, true);
});

test("an exited agy run no longer intercepts its id", async () => {
	const w = await world(), run = w.add("gemini"); w.exit(run.id);
	assert.equal(await w.guard(run.id), undefined);
});

test("intercom matches an agy name regardless of case unless pi holds that name", async () => {
	const w = await world(), run = w.add("Gemini");
	assert.deepEqual(await w.guard("GEMINI"), await w.guard(run.id));
	w.presence({ type: "session_joined", session: { id: "main", name: "gemini" } });
	assert.equal(await w.guard("GEMINI"), undefined);
});

test("a steer to an agy child goes through the run session and is confirmed", async () => {
	const w = await world(), run = w.add("gemini");
	let registrations = 0; w.f.pi.events.on("intercom:extension-register", () => registrations++);
	const r = await w.call({ name: "gemini" });
	assert.equal(r.details.status, "delivered"); assert.match(r.content[0]!.text, /agy child "gemini".*Herdr pane/);
	assert.deepEqual(w.sends, [{ control: `control-${run.id}`, text: "Check the units." }]);
	assert.equal(registrations, 0, "no pi-intercom channel for an agy child");
});

test("the run session's refusal comes back as the steer's error text", async () => {
	const w = await world(), run = w.add("gemini");
	w.refuse(`agy child "gemini" is waiting on its own prompt in pane w1-3; the message was not sent. Its prompt is answered in that pane; send the message again once it is past it.`);
	const r = await w.call({ id: run.id });
	assert.equal(r.details.status, "refused"); assert.match(r.content[0]!.text, /Not sent to agy child "gemini".*waiting on its own prompt.*send the message again/);
	assert.deepEqual(w.sends, []);
});

test("a Pi child still steers through pi-intercom, never the run session", async () => {
	const w = await world(), run = w.add("reader", { agy: false });
	let registered = ""; w.f.pi.events.on("intercom:extension-register", raw => { registered = (raw as { namespace: string }).namespace; });
	const r = await w.call({ id: run.id });
	assert.equal(registered, `sb.steer.${run.id}`); assert.notEqual(r.details.status, "delivered"); assert.deepEqual(w.sends, []);
});

test("another session's agy child is not reachable by steer", async () => {
	const w = await world(), other = w.add("foreign", { owner: "another" });
	const r = await w.call({ id: other.id });
	assert.equal(r.details.status, "refused"); assert.match(r.content[0]!.text, /No such child of this session/); assert.deepEqual(w.sends, []);
});

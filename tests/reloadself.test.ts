import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Dialogs, guiNamespace, REGISTER, startBridge, type ToHub } from "../src/bridge.ts";
import { createReloadSelf, type InProcess, RELOAD_COMMAND } from "../src/reloadself.ts";
import type { Kit } from "../src/state.ts";

// A session's own part of the reload pass (src/reloadself.ts) and its bridge verb (src/bridge.ts `reload`): docs/specs/2026-12-09-command-center.md §5, How a session is reloaded.

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const calm: InProcess = { busy: false, queued: false, dialog: false, editor: "", monitors: 0 };
const ask = { pass: "r3", armed: false };

/** A pi with the events, commands, and messages a reload uses; the clock owned. */
function world({ kids = 0, loops = false, refusal = undefined as string | undefined, isTower = false, keeps = false } = {}) {
	const handlers = new Map<string, ((e: unknown, ctx: unknown) => void)[]>(), commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
	const sent: string[] = [], messages: { content: string; options: unknown }[] = [], notices: string[] = [];
	const w = { t: 1_000_000, reloads: 0, changed: 0 };
	const pi = {
		on: (type: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(type, [...(handlers.get(type) ?? []), h]),
		registerCommand: (name: string, c: { handler(args: string, ctx: unknown): Promise<void> }) => commands.set(name, c),
		events: { emit: (name: string, q: { out?: unknown }) => void (keeps && name === "todo-monitor:reload" && (q.out = { ok: true, keeps: true })), on: () => () => {} },
		sendUserMessage: (text: string) => sent.push(text),
		sendMessage: (m: { content: string }, options: unknown) => messages.push({ content: m.content, options }),
	} as unknown as ExtensionAPI;
	const guiDir = mkdtempSync(join(tmpdir(), "sb-reloadself-"));
	const kit = { pi, cfg: { version: "1.0.0", now: () => w.t }, s: { isTower }, guiDir, me: () => "sess-1", tell: (text: string) => notices.push(text) } as unknown as Kit;
	const make = (version = "1.0.0") => {
		(kit.cfg as { version: string }).version = version;
		const self = createReloadSelf(kit, { subagents: async () => kids, loops: () => loops, refusal: () => refusal, changed: () => void w.changed++ });
		self.register();
		return self;
	};
	const fire = (type: string, e: Record<string, unknown> = {}) => (handlers.get(type) ?? []).forEach((h) => h({ type, ...e }, {}));
	const run = async (line: string) => {
		const [name, ...rest] = line.slice(1).split(" ");
		await commands.get(name!)!.handler(rest.join(" "), { reload: async () => void w.reloads++, ui: { notify: (t: string) => notices.push(t) } });
	};
	return { w, kit, make, fire, run, sent, messages, notices, guiDir, handlers };
}

test('a pending rotation fences the reload pass and a command already queued before prepare', async () => {
	const w = world(), self = w.make();
	assert.equal((await self.ask(ask, calm)).accepted, true);
	w.kit.s.fence = { reason: 'rotation pending' };
	assert.equal((await self.ask(ask, calm)).accepted, false);
	await w.run(w.sent[0]!);
	assert.equal(w.w.reloads, 0);
});

test('CH4-F004: an approved close blocks both a new reload and a command already queued', async () => {
	const w = world(), self = w.make();
	assert.equal((await self.ask(ask, calm)).accepted, true);
	Object.assign(w.kit.s, { saved: { pendingClose: { session: 'sess-1', kind: 'wrap' } } });
	assert.equal((await self.ask(ask, calm)).accepted, false);
	await w.run(w.sent[0]!); assert.equal(w.w.reloads, 0);
});

test("each guard in process refuses the ask with its reason, and nothing is queued", async () => {
	const cases: [string, Parameters<typeof world>[0], Partial<InProcess>, boolean, string][] = [
		["a turn runs", {}, { busy: true }, false, "busy"],
		["a message waits in the queue", {}, { queued: true }, false, "busy"],
		["a dialog is open", {}, { dialog: true }, false, "busy"],
		["the boss types in the editor", {}, { editor: "half a sentence" }, false, "editor"],
		["the editor cannot be read", {}, { editor: undefined }, false, "editor"],
		["a monitor runs", {}, { monitors: 1 }, false, "monitor"],
		["a loop is active", { loops: true }, {}, false, "loop"],
		["a subagent runs", { kids: 1 }, {}, false, "subagents"],
		["a tower run", { refusal: "a tower run loads the new code with its next run" }, {}, false, "a tower run loads the new code with its next run"],
		["a tower", { isTower: true }, {}, false, "a tower loads the new code with its next run"],
	];
	for (const [name, opts, facts, armed, reason] of cases) {
		const w = world(opts), self = w.make();
		assert.deepEqual(await self.ask({ ...ask, armed }, { ...calm, ...facts }), { accepted: false, reason }, name);
		assert.deepEqual(w.sent, [], name);
		assert.equal(existsSync(join(w.guiDir, "reload-self", "sess-1.json")), false, name);
	}
	const armed = world({ loops: true }), self = armed.make();
	assert.deepEqual(await self.ask({ ...ask, armed: true }, { ...calm, monitors: 2 }), { accepted: true }, "--include-armed");
});

test("a move asks for a fresh idle check, never a reload, even with kept monitors", async () => {
	const move = { pass: "move", movePid: process.pid, noteOnly: true, armed: false };
	for (const [why, extra, opts] of [
		["busy", { busy: true }, {}], ["busy", { queued: true }, {}], ["question", { dialog: true }, {}], ["question", { dialog: true, busy: true }, {}],
		["editor", { editor: " " }, {}], ["editor", { editor: undefined }, {}], ["monitor", { monitors: 1 }, {}],
		["loop", {}, { loops: true }], ["subagents", {}, { kids: 1 }], [undefined, {}, {}],
	] as const) {
		const w = world({ ...opts, keeps: true }), self = w.make();
		w.kit.s.isMain = true;
		assert.deepEqual(await self.ask(move, { ...calm, ...extra }), why ? { accepted: false, reason: why } : { accepted: true });
		assert.equal((await self.ask({ ...move, movePid: 1 }, calm)).accepted, false);
		assert.deepEqual(w.sent, []);
	}
});

test("the session guard uses the pass deadline too, not the default deadline or the presence of any loop", async () => {
	const w = world();
	const self = createReloadSelf(w.kit, { subagents: async () => 0, loops: deadline => deadline === undefined || deadline >= w.w.t + 600_000 });
	assert.deepEqual(await self.ask({ ...ask, deadline: w.w.t + 120_000 }, calm), { accepted: true });
});

test("a taken ask tells its note, queues sb's own command once pi settled, and the command reloads; another token does nothing", async () => {
	const w = world(), self = w.make();
	w.fire("session_start", { reason: "startup" });
	w.fire("agent_start");
	assert.deepEqual(await self.ask({ ...ask, note: "reload r3 ended · 2 reloaded" }, calm), { accepted: true });
	assert.equal(self.pending?.(), true, "the reload holds off a stopped verdict");
	assert.deepEqual(w.notices, ["reload r3 ended · 2 reloaded"]);
	assert.deepEqual(w.sent, [], "pi has not settled");
	assert.deepEqual(await self.ask(ask, calm), { accepted: true }, "asked again while it is scheduled");
	w.fire("agent_settled");
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!, new RegExp(`^/${RELOAD_COMMAND} [0-9a-f-]{36}$`));
	await w.run(`/${RELOAD_COMMAND} not-the-token`);
	assert.equal(w.w.reloads, 0);
	await w.run(w.sent[0]!);
	assert.equal(w.w.reloads, 1);
	await w.run(w.sent[0]!);
	assert.equal(w.w.reloads, 1, "a token is spent once");
	assert.equal(self.pending?.(), false);
});

test("an idle settled session queues at once; the reloaded runtime reports the pass and the version it came from, and leaves one line in the context", async () => {
	const old = world(), self = old.make("1.0.0");
	old.fire("session_start", { reason: "startup" });
	assert.deepEqual(self.facts(), { version: "1.0.0", start: "startup" });
	assert.deepEqual(await self.ask({ ...ask, armed: true }, calm), { accepted: true });
	assert.equal(old.sent.length, 1);
	// The new runtime: the same session, the code on disk; the old runtime's handlers are gone with it.
	old.handlers.clear();
	const fresh = createReloadSelf({ ...old.kit, cfg: { ...old.kit.cfg, version: "1.1.0" } } as Kit, { subagents: async () => 0, loops: () => false, changed: () => void old.w.changed++ });
	assert.equal(old.handlers.size, 0, "nothing listens until the composition root registers it, after the train's sign");
	fresh.register();
	const before = old.w.changed;
	old.fire("session_start", { reason: "reload" });
	assert.deepEqual(fresh.facts(), { version: "1.1.0", start: "reload", reloaded: { pass: "r3", from: "1.0.0" } });
	assert.equal(old.w.changed, before + 1, "the bridge is told to relay the new facts");
	assert.equal(existsSync(join(old.guiDir, "reload-self", "sess-1.json")), false, "the record is spent");
	assert.equal(old.messages.length, 1);
	assert.equal(old.messages[0]!.content, "sb: reloaded by the command center (pass r3, sb 1.0.0 → 1.1.0). Its monitors and loops stopped with the reload: arm again what this session minds.");
	assert.deepEqual(old.messages[0]!.options, { triggerTurn: false });
});

test("monitors and loops that go on over a reload hold nothing: the monitor extension says so at the moment of the ask", async () => {
	const w = world({ loops: true, keeps: true }), self = w.make();
	assert.deepEqual(self.facts(), { version: "1.0.0", start: "startup", keeps: true });
	assert.deepEqual(await self.ask(ask, { ...calm, monitors: 2 }), { accepted: true });
	w.fire("session_start", { reason: "reload" });
	assert.equal(w.messages.length, 1);
	assert.equal(w.messages[0]!.content, "sb: reloaded by the command center (pass r3, sb 1.0.0 → 1.0.0).");
	const armed = world({ keeps: true }), other = armed.make();
	assert.deepEqual(await other.ask({ ...ask, armed: true }, { ...calm, monitors: 1 }), { accepted: true });
	armed.fire("session_start", { reason: "reload" });
	assert.doesNotMatch(armed.messages[0]!.content, /stopped/);
});

test("a reload with no record, or an old one, reports only its start", async () => {
	const w = world(), self = w.make();
	w.fire("session_start", { reason: "reload" });
	assert.deepEqual(self.facts(), { version: "1.0.0", start: "reload" });
	const stale = world(), s2 = stale.make();
	await s2.ask(ask, calm);
	stale.w.t += 11 * 60_000;
	stale.fire("session_start", { reason: "reload" });
	assert.deepEqual(s2.facts(), { version: "1.0.0", start: "reload" });
	assert.equal(stale.messages.length, 0);
});

test("a note alone is told and nothing is scheduled", async () => {
	const w = world(), self = w.make();
	assert.deepEqual(await self.ask({ ...ask, note: "reload r3 ended · 0 reloaded", noteOnly: true }, { ...calm, busy: true }), { accepted: false, reason: "note" });
	assert.deepEqual(w.notices, ["reload r3 ended · 0 reloaded"]);
	assert.deepEqual(w.sent, []);
});

test("the bridge: a reload from G for this bridge is checked in process and answered; its list says it answers a reload and what its sb is", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-reload-bridge-"));
	writeFileSync(join(dir, "gui.json"), JSON.stringify({ pid: process.pid, port: 1, token: "t", owner: "x", ownerSession: "G" }));
	const handlers = new Map<string, ((e: unknown, ctx: unknown) => void)[]>(), bus = new Map<string, ((d: unknown) => void)[]>();
	const published: ToHub[] = [], regs: { namespace: string; onEvent(e: Record<string, unknown>): void }[] = [], owners = new Map<string, { sessionId: string; epoch: string }>();
	const events = { on: (ch: string, h: (d: unknown) => void) => (bus.set(ch, [...(bus.get(ch) ?? []), h]), () => {}), emit: (ch: string, d: unknown) => [...(bus.get(ch) ?? [])].forEach((h) => h(d)) };
	events.on(REGISTER, (raw) => {
		const r = raw as { namespace: string; onEvent(e: Record<string, unknown>): void; onReady(c: unknown): void };
		regs.push(r);
		r.onReady({ snapshot: () => ({ connected: true, owner: owners.get(r.namespace) }), publish: (payload: ToHub) => void published.push(payload) });
	});
	const pi = { events, getCommands: () => [], on: (type: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(type, [...(handlers.get(type) ?? []), h]) } as unknown as ExtensionAPI;
	const asked: [unknown, InProcess][] = [];
	startBridge(pi, { env: { HERDR_PANE_ID: "wA:p1", PI_INTERCOM_SESSION_ID: "S" }, dir, local: () => undefined, close: () => undefined, reload: { register: () => {}, ask: async (a, f) => (asked.push([a, f]), { accepted: false, reason: "editor" }), facts: () => ({ version: "1.0.0", start: "reload", reloaded: { pass: "r3", from: "0.9.0" } }) } });
	const ctx = { hasUI: true, isIdle: () => true, hasPendingMessages: () => false, ui: { notify: () => {}, getEditorText: () => "draft" }, sessionManager: { getSessionFile: () => "/s/S.jsonl", getBranch: () => [] } };
	(handlers.get("session_start") ?? []).forEach((h) => h({ type: "session_start" }, ctx));
	owners.set(guiNamespace("G"), { sessionId: "G", epoch: "e1" });
	regs.find((r) => r.namespace === guiNamespace("G"))!.onEvent({ type: "owner", owner: { sessionId: "G", epoch: "e1" } });
	const list = published.filter((p) => p.type === "dialogs").at(-1) as Dialogs;
	assert.deepEqual(list.can, ["reload"]);
	assert.deepEqual(list.sb, { pi:(await import('@earendil-works/pi-coding-agent')).VERSION,version: "1.0.0", start: "reload", reloaded: { pass: "r3", from: "0.9.0" } });
	const message = (payload: unknown, from = "G") => regs.find((r) => r.namespace === guiNamespace("G"))!.onEvent({ type: "message", fromSessionId: from, owner: { sessionId: "G", epoch: "e1" }, payload });
	message({ version: 1, type: "reload", to: list.bridgeId, reqId: "q1", pass: "r3", armed: false, deadline: 123, note: "n" });
	message({ version: 1, type: "reload", to: list.bridgeId, reqId: "q2", pass: "r3", armed: false }, "X");
	message({ version: 1, type: "reload", to: list.bridgeId, reqId: "q3", pass: "r".repeat(17), armed: false });
	message({ version: 1, type: "reload", to: "another", reqId: "q4", pass: "r3", armed: false });
	await tick();
	assert.deepEqual(asked, [[{ pass: "r3", armed: false, deadline: 123, note: "n" }, { busy: false, queued: false, dialog: false, editor: "draft", monitors: 0 }]], "only G's, for this bridge, in shape");
	assert.deepEqual(published.filter((p) => p.type === "reload-result"), [{ version: 1, type: "reload-result", bridgeId: list.bridgeId, reqId: "q1", accepted: false, reason: "editor" }]);
});

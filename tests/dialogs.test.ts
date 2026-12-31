import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withPending } from "../src/ask.ts";
import { type Ack, type AnswerMessage, type Dialogs, type FormMessage, type FormReply, guiNamespace, REGISTER } from "../src/bridge.ts";
import type { Doc } from "../src/documents.ts";
import { checkAnswer, createHub, PROBE_AGAIN_MS, PROBE_MS, PULL_BUDGET_MS, PULL_MS } from "../src/dialogs.ts";
import { canonical } from "../src/history.ts";
import { type Net, netSource, type Ref } from "../src/net.ts";
import { type Dialog, secretDigest, selectDigest } from "../src/owners.ts";
import type { Pull } from "../src/pull.ts";
import { newKeys } from "../src/seal.ts";
import type { Editor } from "../src/probe.ts";
import { assistant, call, header, lines, user } from "./sessions.ts";

const scratch = mkdtempSync(join(tmpdir(), "psb-dialogs-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
/** A session file whose newest assistant message has these open calls (none: the user spoke last). */
function file(calls: [string, string][]) {
	const path = join(scratch, `f${++n}_S.jsonl`);
	writeFileSync(path, lines(calls.length ? [header(), user("u1", null, "go"), assistant("a1", "u1", calls.map(([id, name]) => call(id, name, { command: "ls", reason: "r", label: "secret" })))] : [header(), user("u1", null, "go")]));
	return canonical(path)!;
}
const SELECT = { title: "Robot Hand — r\n\n  ! ls", choices: [{ label: "Run it" }, { label: "No, thanks" }] };
const dialog = (extra: Partial<Dialog> = {}): Dialog => ({ owner: "robot-hand", id: "d1", toolCallId: "c1", digest: selectDigest(SELECT), select: SELECT, ...extra });
const net = (): Net => ({ bases: [{ id: "wA", label: "Alpha", mark: "working", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "work", units: [{ id: "S", key: "S", control: true, name: "s", role: "main", mark: "working", subs: [] }] }] }] });

/** A hub for session G with a fake intercom channel, a local bridge that records what it was handed, and session S on pane wA:p1. */
function hub({ me = "G", owner = "G" } = {}) {
	const published: { payload: unknown; options: unknown }[] = [], delivered: AnswerMessage[] = [], changes: number[] = [];
	let reg: { onEvent(e: Record<string, unknown>): void } | undefined, reply: ((a: AnswerMessage) => Ack | undefined) | undefined, editor: Editor | ((nonce?: string) => Editor) = { editor: "empty" };
	const forms: FormMessage[] = [];
	let pullReply: (step: "begin" | "finish", ref?: string, deadline?: number) => Pull | Promise<Pull> = () => ({ reason: "no_editor" });
	let formReply: ((m: FormMessage) => FormReply | undefined) | undefined;
	const events = { emit: (ch: string, r: never) => ch === REGISTER && ((reg = r), (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: owner, epoch: "e1" } }), publish: (payload: unknown, options: unknown) => void published.push({ payload, options }) })), on: () => () => {} };
	const local = { deliver: (m: AnswerMessage, r: (a: Ack) => void) => { delivered.push(m); const a = reply?.(m); if (a) r(a); }, sync: () => {}, probe: (nonce?: string) => (typeof editor === "function" ? editor(nonce) : editor), commands: () => [], close: () => ({ accepted: true }), closeCheck: () => undefined, pull: (step: "begin" | "finish", ref?: string, deadline?: number) => pullReply(step, ref, deadline), form: (m: FormMessage, r: (x: FormReply) => void) => { forms.push(m); const x = formReply?.(m); if (x) r(x); } };
	const h = createHub({ events } as unknown as ExtensionAPI, me, local);
	h.start(() => changes.push(1));
	const list = (dialogs: Dialog[], extra: Partial<Dialogs> = {}): Dialogs => ({ version: 1, type: "dialogs", bridgeId: "B", pane: "wA:p1", file: null, dialogs, closed: [], ...extra });
	return { h, published, delivered, changes, list, forms, event: (e: Record<string, unknown>) => reg?.onEvent(e), answerWith: (f: typeof reply) => (reply = f), editorIs: (e: Editor | ((nonce?: string) => Editor)) => (editor = e), formWith: (f: typeof formReply) => (formReply = f), pullWith: (f: typeof pullReply) => (pullReply = f) };
}
/** The snapshot as the server reads it: S is the unit on pane wA:p1 with session file `path`. */
async function read(x: ReturnType<typeof hub>, path: string | undefined, { pane = "wA:p1", from = "S", unitPane = "wA:p1" } = {}) {
	const refs = new Map<string, Ref>([["S", { key: "S", base: "wA", name: "s", role: "main", file: path, pane: unitPane }]]);
	const out = net();
	await withPending(out, (key) => refs.get(key)?.file, x.h.relayed([{ id: from, herdrLocation: { status: "current", paneId: pane } }], refs));
	return { base: out.bases[0]!, unit: out.bases[0]!.tabs[0]!.units[0]! };
}

test("a relayed dialog binds to the unit on its pane with its file: it waits at once, and the page may answer it", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]);
	x.h.receive("S", x.list([dialog()], { file: path }));
	assert.equal(x.changes.length, 1, "a change is pushed at once");
	const { base, unit } = await read(x, path);
	assert.deepEqual([unit.mark, unit.note, base.mark], ["waiting", "waiting on a question", "waiting"], "waiting before Herdr reports the pane blocked");
	assert.deepEqual(unit.pending, { callId: "c1", tool: "robot_hand", answer: { dialog: "d1", digest: selectDigest(SELECT), select: SELECT } });
	assert.deepEqual(x.h.target("S"), { from: "S", bridgeId: "B", answer: unit.pending!.answer });
	for (const [what, opts] of [["another pane", { pane: "wA:p2" }], ["another session on the pane", { from: "T" }]] as const) {
		const other = await read(x, path, opts);
		assert.deepEqual([other.unit.mark, other.unit.pending, x.h.target("S")], ["working", undefined, undefined], what);
	}
	x.h.receive("S", x.list([dialog()], { file: join(scratch, "elsewhere_S.jsonl") }));
	assert.equal((await read(x, path)).unit.pending, undefined, "a list naming another file is not this unit's");
});

test("ade-next-F001: while a reading has not come to the unit yet, a quick answer goes by the last one, as long as the same bridge lists the same one dialog; a key does not", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]), other = { ...SELECT, title: "Another" };
	const again = (paneId = "wA:p1") => void x.h.relayed([{ id: "S", herdrLocation: { status: "current", paneId } }], new Map<string, Ref>([["S", { key: "S", base: "wA", name: "s", role: "main", file: path, pane: "wA:p1" }]])); // a reading that got no further
	const first = async () => (x.h.receive("S", x.list([dialog()], { file: path })), await read(x, path), x.h.target("S"));
	const had = await first();
	again();
	assert.deepEqual([x.h.target("S"), x.h.target("S", true)], [undefined, had]);
	for (const [what, list] of [["another question", x.list([dialog({ id: "d2" })], { file: path })], ["other words", x.list([dialog({ select: other, digest: selectDigest(other) })], { file: path })], ["two at once", x.list([dialog(), dialog({ id: "d2" })], { file: path })], ["another bridge", x.list([dialog()], { file: path, bridgeId: "C" })], ["none", x.list([], { file: path })]] as const) {
		await first();
		x.h.receive("S", list);
		again();
		assert.equal(x.h.target("S", true), undefined, what);
	}
	await first();
	again("wA:p2");
	assert.equal(x.h.target("S", true), undefined, "another pane");
	await first();
	const unreadable = file([["c9", "bash"]]);
	x.h.receive("S", x.list([dialog()], { file: unreadable }));
	await read(x, unreadable);
	assert.equal(x.h.target("S", true), undefined, "a reading that came to the unit and refused it has the last word");
});

test("why a session rests is bound to its unit with the session that said it; an older bridge says nothing, and a word out of shape is none", async () => {
	const x = hub(), path = file([]), refs = new Map<string, Ref>([["S", { key: "S", base: "wA", name: "s", role: "main", file: path, pane: "wA:p1" }]]);
	const said = () => x.h.relayed([{ id: "S", herdrLocation: { status: "current", paneId: "wA:p1" } }], refs).restOf!("S");
	x.h.receive("S", x.list([], { file: path }));
	assert.equal(said(), undefined);
	x.h.receive("S", x.list([], { file: path, rest: { end: 5, loops: { n: 0 }, todo: { open: 1, free: 1 } } }));
	assert.deepEqual(said(), { session: "S", rest: { end: 5, loops: { n: 0 }, todo: { open: 1, free: 1 } } });
	x.h.receive("S", x.list([], { file: path, rest: { end: "5" } as never }));
	assert.equal(said(), undefined);
});

// Only S is on the net. A handed over to B, then B to S. Their last reports can arrive between readings.
function successor() {
	const x = hub(), path = file([]), now = Date.now(), waking = new Set<string>();
	const source = netSource({
		run: async () => { throw new Error("the world supplies the panes"); }, hub: x.h, sessionDir: canonical(scratch),
		world: async () => ({ workspaces: [{ workspace_id: "wA", label: "Alpha" }], tabs: [], panes: [{ pane_id: "wA:p1", tab_id: "wA:t1", tokens: { sb_role: "main" }, agent: "pi", agent_status: "idle", agent_session: { value: path } }] }),
		sessions: async () => [{ id: "S", status: "idle", herdrLocation: { status: "current", paneId: "wA:p1", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "work" } } }],
		agents: { look: async () => {}, of: (id) => id === "S" ? { agent: "A", from: "B", step: 2 } : id === "B" ? { agent: "A", from: "A", step: 1 } : {}, heir: () => undefined },
		watches: () => ({ facts: () => [], list: () => ({}) }), lines: () => ({ lines: [] }), waking: () => waking,
	});
	x.h.receive("S", x.list([], { file: path, rest: { started: now - 600_000, end: now - 360_000, todo: { open: 1, free: 1 }, loops: { n: 0 } } }));
	const last = (id: string, replyUntil?: number, started = now - 720_000) => {
		x.h.receive(id, x.list([], { rest: { started, replyUntil } }));
		x.h.receive(id, x.list([])); // final list on shutdown
		x.event({ type: "session_left", sessionId: id });
	};
	return { last, now, waking, why: async () => (await source.read()).bases[0]!.tabs[0]!.units[0]!.rest?.why };
}

test("netSource follows a wake even from an intermediate session no longer listed", async () => {
	const s = successor();
	s.waking.add("B");
	assert.equal(await s.why(), "watch");
});

test("netSource carries only outstanding replies down the agent's line, even between net readings", async () => {
	const s = successor();
	s.last("A", 0); s.last("B", 0);
	assert.equal(await s.why(), "stopped", "neither waits");
	s.last("A", s.now + 60_000); s.last("B", s.now - 1);
	assert.equal(await s.why(), "inherited", "the earlier session still waits");
	s.last("A", 0); s.last("B", s.now + 60_000);
	assert.equal(await s.why(), "inherited", "the later session still waits");
	s.last("B", 0);
	assert.equal(await s.why(), "stopped", "the later session heard back");
	s.last("B");
	assert.equal(await s.why(), "inherited", "an older bridge");
	const fresh = successor();
	assert.equal(await fresh.why(), "inherited", "another server has heard neither");
	fresh.last("B", 0, fresh.now - 2 * 864e5);
	assert.equal(await fresh.why(), "stopped", "the unknown A's day runs from B, not S");
});

test("a relayed queue goes to its unit, oldest first; one out of shape is left out while the dialogs still go", async () => {
	const x = hub(), path = file([]);
	const queued = [{ text: "also check refunds", as: "steer" as const }, { text: "then summarize", as: "followUp" as const }];
	x.h.receive("S", x.list([], { file: path, queued }));
	assert.deepEqual((await read(x, path)).unit.queued, queued);
	for (const bad of [[{ text: "x", as: "later" }], [{ text: 1, as: "steer" }], [{ text: "x".repeat(201), as: "steer" }], Array.from({ length: 6 }, () => ({ text: "x", as: "steer" }))]) {
		x.h.receive("S", x.list([dialog()], { file: path, queued: bad as never }));
		const { unit } = await read(x, path);
		assert.deepEqual([unit.queued, unit.mark], [undefined, "waiting"], JSON.stringify(bad).slice(0, 40));
	}
	x.h.receive("S", x.list([], { file: path }));
	assert.equal((await read(x, path)).unit.queued, undefined, "an emptied queue clears");
});

test("a relayed monitor list goes to its unit; one out of shape is left out while the dialogs still go", async () => {
	const x = hub(), path = file([]);
	const monitors = [{ id: "2", what: "vite --port 5199", status: "running" as const, lines: 3, at: 2, last: "ready" }, { id: "1", what: "npm test", status: "error" as const, exit: 1, lines: 9, at: 1, ended: 5 }];
	x.h.receive("S", x.list([], { file: path, monitors }));
	assert.deepEqual(JSON.parse(JSON.stringify((await read(x, path)).unit.monitors)), monitors);
	x.h.receive("S", x.list([dialog()], { file: path, monitors: [{ ...monitors[0], status: "odd" }] as never }));
	const { unit } = await read(x, path);
	assert.deepEqual([unit.monitors, unit.mark], [undefined, "waiting"]);
});

test("a relayed monitor keeps its progress load to its unit; a load out of shape leaves the whole list out", async () => {
	const x = hub(), path = file([]);
	const gate = { id: "3", what: "train 1106m #4 full-check", status: "running" as const, lines: 5, at: 3, last: "waiting: load <=30 (now 42)", load: { max: 30, now: 42 } };
	x.h.receive("S", x.list([], { file: path, monitors: [gate] }));
	assert.deepEqual(JSON.parse(JSON.stringify((await read(x, path)).unit.monitors)), [gate]);
	x.h.receive("S", x.list([], { file: path, monitors: [{ ...gate, load: { max: "30", now: 42 } }] as never }));
	assert.equal((await read(x, path)).unit.monitors, undefined, "a hostile load is not passed on");
});

test("a relayed todo summary goes to its unit; one out of shape is left out while the dialogs still go", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, todo: { done: 2, total: 5, now: "Fixing the rounding" } }));
	assert.deepEqual((await read(x, path)).unit.todo, { done: 2, total: 5, now: "Fixing the rounding" });
	for (const bad of [{ done: 6, total: 5 }, { done: 0, total: 0 }, { done: 1, total: 2, now: "a\u001b[31mred" }, { done: 1, total: 2, now: "x".repeat(121) }, { done: -1, total: 2 }]) {
		x.h.receive("S", x.list([dialog()], { file: path, todo: bad as never }));
		const { unit } = await read(x, path);
		assert.deepEqual([unit.todo, unit.mark], [undefined, "waiting"], JSON.stringify(bad));
	}
});

test("a bridge's plan graph reaches the unit through the hub's rebuild, and an unknown one is refused (agent-kinds AK6-F004)", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, todo: { done: 0, total: 2, graph: "fan-out/fan-in" } }));
	assert.deepEqual((await read(x, path)).unit.todo, { done: 0, total: 2, graph: "fan-out/fan-in" });
	x.h.receive("S", x.list([dialog()], { file: path, todo: { done: 0, total: 2, graph: "chain" } as never }));
	assert.equal((await read(x, path)).unit.todo, undefined, "a graph outside GRAPHS refuses the summary");
});

test("a dialog on another call than the question's never takes the question's words, answerable or not", async () => {
	const x = hub(), gate = dialog({ owner: "pi-code", toolCallId: "c1" }), path = file([["c1", "bash"], ["c2", "ask_user_question"]]);
	const seen = async (d: Dialog) => { x.h.receive("S", x.list([d], { file: path })); const p = (await read(x, path)).unit.pending!; return [p.callId, p.tool, p.ask ?? p.asks, Boolean(p.answer)]; };
	assert.deepEqual(await seen(gate), ["c1", "bash", undefined, true]);
	assert.deepEqual(await seen({ ...gate, busy: true }), ["c1", "bash", undefined, false], "the panel that sent the answer stays");
	assert.deepEqual(await seen({ ...gate, big: true, select: undefined }), ["c1", "bash", undefined, false]);
	assert.deepEqual(await seen({ ...gate, digest: "0".repeat(64) }), ["c1", "bash", undefined, false]);
	assert.deepEqual(await seen(dialog({ owner: "pi-mcp-adapter", toolCallId: undefined })), ["d1", "dialog", undefined, true], "one that names no call is itself, not the question");
	x.h.receive("S", x.list([gate, dialog({ id: "d2", toolCallId: "c3" })], { file: path }));
	assert.equal((await read(x, path)).unit.pending?.ask, undefined, "two dialogs, neither the question's");
});

test("a waiting session no bridge has spoken for in a minute says so, while others are connected; it is told no more once its bridge is back", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const x = hub(), path = file([["c1", "bash"], ["c2", "ask_user_question"]]), other = file([]), from = [["S", "wA:p1"], ["O", "wA:p2"]];
	const look = async () => {
		const refs = new Map<string, Ref>([["S", { key: "S", base: "wA", name: "s", role: "main", file: path, pane: "wA:p1" }], ["O", { key: "O", base: "wA", name: "o", role: "main", file: other, pane: "wA:p2" }]]), out = net(), u = out.bases[0]!.tabs[0]!.units[0]!;
		u.mark = "waiting"; // Herdr says the pane is blocked
		await withPending(out, (key) => refs.get(key)?.file, x.h.relayed(from.map(([id, paneId]) => ({ id: id!, herdrLocation: { status: "current" as const, paneId: paneId! } })), refs));
		return u.pending!;
	};
	await look();
	t.mock.timers.tick(120_000);
	assert.equal((await look()).unlinked, undefined, "no bridge at all speaks yet: the server itself has just started");
	x.h.receive("O", x.list([], { bridgeId: "BO", pane: "wA:p2", file: other }));
	assert.equal((await look()).unlinked, undefined, "the minute starts when the first bridge is back");
	t.mock.timers.tick(60_000);
	const seen = await look();
	assert.deepEqual([seen.callId, seen.unlinked], ["c2", true], "and the question beside the finished call is the one shown");
	x.h.receive("S", x.list([], { file: path }));
	assert.equal((await look()).unlinked, undefined);
	x.h.receive("S", x.list([], { file: null })); // it lost its place: the minute starts anew
	assert.equal((await look()).unlinked, undefined);
	t.mock.timers.tick(59_999);
	assert.equal((await look()).unlinked, undefined);
	t.mock.timers.tick(1);
	assert.equal((await look()).unlinked, true);
});

test("each rule that keeps a dialog in the terminal says why", async () => {
	const x = hub(), robot = file([["c1", "robot_hand"]]), two = file([["c1", "robot_hand"], ["c2", "bash"]]), secret = file([["c1", "secret_drop"]]);
	const why = async (dialogs: Dialog[], path: string | undefined = robot) => {
		x.h.receive("S", x.list(dialogs, { file: path ?? robot }));
		const { unit } = await read(x, path);
		assert.equal(unit.pending?.answer, undefined);
		assert.equal(x.h.target("S"), undefined);
		return unit.pending?.why;
	};
	assert.equal(await why([dialog(), dialog({ id: "d2" })]), "It waits on more than one dialog.");
	x.h.receive("S", x.list([dialog({ busy: true })], { file: robot }));
	const busy = (await read(x, robot)).unit.pending;
	assert.deepEqual([busy?.answer, busy?.why], [undefined, "An answer is on its way; check the terminal."]);
	assert.equal(x.h.target("S")?.answer.dialog, "d1", "read-only, but an answer resent (Check again) still reaches the bridge, which replays it or says busy");
	assert.match(String(await why([{ ...dialog({ big: true }), select: undefined }])), /too long to show here/);
	assert.equal(await why([dialog({ owner: "someone-else" })]), "It waits on a dialog.", "an owner no adapter knows");
	assert.equal(await why([dialog({ toolCallId: "c9" })]), "It waits on a dialog.", "not the file's open call: the file's own reading, read-only");
	assert.match(String(await why([dialog({ toolCallId: "c2" })], two)), /more than one dialog/, "the dialog names a call that is not its owner's tool");
	assert.match(String(await why([dialog({ toolCallId: "c9" })], two)), /more than one dialog/, "the dialog names a call that is not open");
	assert.match(String(await why([dialog({ digest: "0".repeat(64) })])), /differs from the one in the terminal/);
	assert.equal(await why([dialog()], secret), "It waits for a secret.", "a secret_drop is never answerable, whatever a bridge says");
	x.h.receive("S", x.list([dialog()], { file: robot }));
	assert.equal((await read(x, undefined)).unit.pending, undefined, "a unit without a readable session file binds no list (it cannot be answered or typed into)");
});

const GATE = { title: "Allow edit?\n\n  src/a.ts", choices: [{ label: "Allow" }, { label: "Deny" }] };
const gate = (extra: Partial<Dialog> = {}): Dialog => ({ owner: "pi-code", id: "g1", toolCallId: "c2", digest: selectDigest(GATE), select: GATE, ...extra });

test("a pi-code gate dialog binds to the call it names, whatever the tool, also when the file holds several open calls", async () => {
	const x = hub(), one = file([["c2", "edit"]]), two = file([["c1", "bash"], ["c2", "edit"]]);
	x.h.receive("S", x.list([gate()], { file: one }));
	assert.deepEqual((await read(x, one)).unit.pending, { callId: "c2", tool: "edit", answer: { dialog: "g1", digest: selectDigest(GATE), select: GATE } });
	x.h.receive("S", x.list([gate()], { file: two }));
	const { unit } = await read(x, two);
	assert.deepEqual(unit.pending, { callId: "c2", tool: "edit", answer: { dialog: "g1", digest: selectDigest(GATE), select: GATE } }, "the call it gates, not the file's first");
	assert.deepEqual(x.h.target("S"), { from: "S", bridgeId: "B", answer: unit.pending!.answer });
	x.h.receive("S", x.list([gate({ toolCallId: "c1" })], { file: two }));
	assert.equal((await read(x, two)).unit.pending?.callId, "c1", "the first call too");
	const mixed = file([["c1", "robot_hand"], ["c2", "bash"]]);
	x.h.receive("S", x.list([dialog()], { file: mixed }));
	assert.equal((await read(x, mixed)).unit.pending?.answer?.dialog, "d1", "an owner of one tool binds to its own call among several");
});

test("a gate dialog stays in the terminal with two relayed dialogs, a call that is not open, a digest mismatch, no call, or a secret_drop open", async () => {
	const x = hub(), two = file([["c1", "bash"], ["c2", "edit"]]), secret = file([["c1", "bash"], ["c2", "secret_drop"]]);
	const why = async (dialogs: Dialog[], path = two) => {
		x.h.receive("S", x.list(dialogs, { file: path }));
		const { unit } = await read(x, path);
		assert.equal(unit.pending?.answer, undefined);
		assert.equal(x.h.target("S"), undefined);
		return unit.pending?.why;
	};
	assert.equal(await why([gate(), gate({ id: "g2", toolCallId: "c1" })]), "It waits on more than one dialog.");
	assert.equal(await why([gate({ toolCallId: "c9" })]), "It waits on more than one dialog.", "bound to no open call");
	assert.match(String(await why([gate({ digest: "0".repeat(64) })])), /differs from the one in the terminal/);
	assert.equal(await why([{ ...gate(), toolCallId: undefined }]), "It waits on more than one dialog.", "a gate must name its call");
	assert.equal(await why([gate({ toolCallId: "c1" })], secret), "It waits for a secret.", "secret_drop open: never answerable");
	assert.equal(await why([gate({ toolCallId: "c2" })], file([["c2", "secret_drop"]])), "It waits for a secret.");
	assert.equal(await why([gate({ toolCallId: "c9" })], file([["c1", "edit"]])), "It waits on a dialog.", "one open call, not the one named");
});

test("a dialog of no tool call (an MCP approval) answers on a unit with no open call; malformed lists are dropped; a session that leaves takes its dialogs along", async () => {
	const x = hub(), path = file([]), mcp = { ...dialog({ owner: "pi-mcp-adapter", id: "m1" }), toolCallId: undefined };
	x.h.receive("S", x.list([mcp], { file: path }));
	assert.deepEqual((await read(x, path)).unit.pending, { callId: "m1", tool: "dialog", answer: { dialog: "m1", digest: mcp.digest, select: SELECT } });
	for (const bad of [{ ...mcp, select: { title: "T", choices: "x" } }, { ...mcp, digest: "nothex" }, { ...mcp, select: { title: "T", choices: [{ label: "A", next: "everywhere" }] } }, { ...mcp, questions: [{ question: "Q", multiple: "no", options: [] }] }, null])
		x.h.receive("S", x.list([bad as Dialog], { file: path }));
	x.h.receive("S", { ...x.list([mcp], { file: path }), version: 2 } as never);
	assert.equal(x.changes.length, 1, "nothing malformed or of another version was taken");
	x.h.receive("S", x.list([], { file: path, closed: Array(17).fill({ id: "m0", by: "local" }) }));
	assert.equal(x.changes.length, 1, "at most 16 closed dialogs");
	x.event({ type: "session_left", sessionId: "S" });
	assert.equal((await read(x, path)).unit.pending, undefined);
	assert.equal(x.changes.length, 2);
});

test("answers go to the bridge in-process or over the channel (ownerOnly, from the owner), wait for the ack, and final outcomes replay", async () => {
	const x = hub({ me: "S" }), path = file([["c1", "robot_hand"]]);
	x.h.receive("S", x.list([dialog()], { file: path }));
	await read(x, path);
	x.answerWith((m) => ({ version: 1, type: "ack", bridgeId: m.to, id: m.id, answerId: m.answerId, outcome: "accepted" }));
	const t = x.h.target("S")!, a = { id: "d1", answerId: "a".repeat(16), digest: t.answer.digest, choice: 0 };
	assert.deepEqual(await x.h.send("S", t, a), { status: 200, body: { outcome: "accepted" } });
	assert.deepEqual(x.delivered, [{ version: 1, type: "answer", to: "B", ...a }]);
	assert.deepEqual(x.h.replay("a".repeat(16), "S"), { status: 200, body: { outcome: "accepted" } });
	assert.equal(x.h.replay("a".repeat(16), "T"), undefined, "a replay is for its own session only");

	const y = hub();
	y.event({ type: "owner", owner: { sessionId: "G", epoch: "e1" } });
	const sync = y.published.find((p) => (p.payload as { type: string }).type === "sync");
	assert.deepEqual(sync?.options, { audience: "capable", ownerOnly: true }, "a sync goes out once it owns the channel");
	y.h.receive("S", y.list([dialog()], { file: path }));
	await read(y, path);
	const pending = y.h.send("S", y.h.target("S")!, a);
	const out = y.published.at(-1)!;
	assert.deepEqual(out, { payload: { version: 1, type: "answer", to: "B", ...a }, options: { audience: "capable", ownerOnly: true } });
	y.event({ type: "message", fromSessionId: "T", payload: { version: 1, type: "ack", bridgeId: "B", id: "d1", answerId: a.answerId, outcome: "accepted" } });
	y.event({ type: "message", fromSessionId: "S", payload: { version: 1, type: "ack", bridgeId: "B", id: "d1", answerId: a.answerId, outcome: "stale", by: "local" } });
	assert.deepEqual(await pending, { status: 200, body: { outcome: "stale", by: "local" } }, "only the bridge's own session can ack it");

	const z = hub({ owner: "X" });
	z.h.receive("S", z.list([dialog()], { file: path }));
	await read(z, path);
	assert.equal((await z.h.send("S", z.h.target("S")!, a)).status, 503, "not the channel's owner: nothing is sent");
	assert.equal(z.published.filter((p) => (p.payload as { type: string }).type === "answer").length, 0);
});

test("a dialog closed a moment ago tells a late answer who closed it, and a resent winning answer that it won", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]);
	x.h.receive("S", x.list([], { file: path, closed: [{ id: "d1", by: "local" }, { id: "d2", by: "remote", answerId: "w".repeat(16) }, { id: "d3", by: "unconfirmed", answerId: "w".repeat(16) }] }));
	const { unit } = await read(x, path);
	assert.deepEqual([unit.mark, unit.pending], ["working", undefined], "closed dialogs do not make it wait");
	assert.deepEqual(x.h.ended("S", "d1", "a".repeat(16)), { status: 200, body: { outcome: "stale", by: "local" } });
	assert.deepEqual(x.h.ended("S", "d2", "w".repeat(16)), { status: 200, body: { outcome: "accepted" } });
	assert.deepEqual(x.h.ended("S", "d2", "a".repeat(16)), { status: 200, body: { outcome: "stale", by: "remote" } });
	assert.deepEqual(x.h.ended("S", "d3", "w".repeat(16)), { status: 200, body: { outcome: "unknown" } }, "closed unconfirmed: the page keeps its recheck (asks-r4-F001)");
	assert.equal(x.h.ended("S", "d9", "a".repeat(16)), undefined);
	assert.equal(x.h.ended("T", "d1", "a".repeat(16)), undefined);
});

test("no ack within 5 s is unknown and is not stored, so Check again asks the bridge again; stopping the server ends a wait", async () => {
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const x = hub(), path = file([["c1", "robot_hand"]]);
		x.h.receive("S", x.list([dialog()], { file: path }));
		await read(x, path);
		const a = { id: "d1", answerId: "a".repeat(16), digest: x.h.target("S")!.answer.digest, choice: 0 };
		const pending = x.h.send("S", x.h.target("S")!, a);
		mock.timers.tick(5000);
		assert.equal((await pending).status, 504);
		assert.equal(x.h.replay(a.answerId, "S"), undefined);
		const stopped = x.h.send("S", x.h.target("S")!, a);
		x.h.stop();
		assert.equal((await stopped).status, 504);
		assert.equal(x.h.running, false);
	} finally {
		mock.timers.reset();
	}
	assert.match(guiNamespace("G"), /^straw-boss\/gui\//);
});

test("probe: the hub asks the bridge bound to the unit's pane and file, a bridge with no dialog too, and takes only its matching, well-formed answer", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path }));
	await read(x, path);
	const asked = x.h.probe("S"), sent = x.published.at(-1)!;
	const probe = sent.payload as { version: number; type: string; to: string; probeId: string };
	assert.deepEqual([probe.version, probe.type, probe.to, sent.options], [1, "probe", "B", { audience: "capable", ownerOnly: true }]);
	const result = (extra: Record<string, unknown>): Record<string, unknown> => ({ version: 1, type: "probe-result", bridgeId: "B", probeId: probe.probeId, editor: "text", ...extra });
	x.h.receive("X", result({ ending: "new" }) as never);
	x.h.receive("S", result({ bridgeId: "B2", ending: "new" }) as never);
	x.h.receive("S", result({ probeId: "other", ending: "new" }) as never);
	x.h.receive("S", result({ ending: "reload" }) as never);
	assert.deepEqual(await asked, { editor: "text", ending: "reload" }, "the answer of another session, bridge, or probe is not this one");
	for (const [bad, why] of [[{ editor: "draft" }, "an unknown class"], [{ ending: "rm" }, "an ending that is not one"], [{ editor: "empty", ending: "quit" }, "an ending on an empty editor"], [{ ending: "reload now" }, "anything beyond the name"]] as const) {
		const again = x.h.probe("S"), id = (x.published.at(-1)!.payload as { probeId: string }).probeId;
		x.h.receive("S", { ...result(bad), probeId: id } as never);
		assert.equal(await again, undefined, why);
	}
});

test("probe (OT-F004): a nonce goes to the bridge in the probe message only when one is given, and in-process to the session's own bridge; the MAC comes back on a command", async () => {
	const x = hub(), path = file([]), nonce = "0123456789abcdef0123456789abcdef";
	x.h.receive("S", x.list([], { file: path }));
	await read(x, path);
	void x.h.probe("S");
	assert.equal("nonce" in (x.published.at(-1)!.payload as object), false, "none asked, none sent");
	const asked = x.h.probe("S", nonce), sent = x.published.at(-1)!.payload as { probeId: string; nonce?: string };
	assert.equal(sent.nonce, nonce);
	const mac = "a".repeat(64);
	x.h.receive("S", { version: 1, type: "probe-result", bridgeId: "B", probeId: sent.probeId, editor: "command", mac } as never);
	assert.deepEqual(await asked, { editor: "command", mac });
	const own = hub({ me: "S", owner: "S" }), seen: (string | undefined)[] = [];
	own.h.receive("S", own.list([], { file: path }));
	await read(own, path);
	own.editorIs((nonce?: string) => (seen.push(nonce), { editor: "command" }));
	await own.h.probe("S", nonce);
	await own.h.probe("S");
	assert.deepEqual(seen, [nonce, undefined]);
});

test("probe: a bridge busy past the first second is asked once more under the same id, and its answer at 1.5 s is taken; the late answer to the first ask counts too", async () => {
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const x = hub(), path = file([]);
		x.h.receive("S", x.list([], { file: path }));
		await read(x, path);
		const asked = x.h.probe("S", undefined, true), first = x.published.at(-1)!.payload as { probeId: string; flags?: boolean }, sent = x.published.length;
		mock.timers.tick(PROBE_MS);
		const again = x.published.at(-1)!.payload as { probeId: string; flags?: boolean };
		assert.deepEqual([x.published.length - sent, again.probeId, again.flags], [1, first.probeId, true], "the same probe, sent again");
		mock.timers.tick(500);
		x.h.receive("S", { version: 1, type: "probe-result", bridgeId: "B", probeId: first.probeId, editor: "empty" } as never);
		assert.deepEqual(await asked, { editor: "empty" });
		mock.timers.tick(PROBE_AGAIN_MS);
		assert.equal(x.published.length - sent, 1, "nothing more is asked once it answered");
		const quick = x.h.probe("S");
		x.h.receive("S", { version: 1, type: "probe-result", bridgeId: "B", probeId: (x.published.at(-1)!.payload as { probeId: string }).probeId, editor: "text" } as never);
		assert.deepEqual(await quick, { editor: "text" });
		mock.timers.tick(PROBE_MS);
		assert.equal(x.published.length - sent, 2, "an answer within the second asks nothing again");
	} finally {
		mock.timers.reset();
	}
});

test("probe: a session whose pane moved (Herdr gives it a new pane id; its bridge still names the one it started in) is reached where intercom places it now, and only there", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path })); // the bridge's pane: wA:p1, from HERDR_PANE_ID at its start
	await read(x, path, { pane: "wB:p4", unitPane: "wB:p4" });
	const asked = x.h.probe("S"), sent = x.published.at(-1)?.payload as { type: string; to: string; probeId: string } | undefined;
	assert.deepEqual([sent?.type, sent?.to], ["probe", "B"], "asked where it is now");
	x.h.receive("S", { version: 1, type: "probe-result", bridgeId: "B", probeId: sent!.probeId, editor: "empty" } as never);
	assert.deepEqual(await asked, { editor: "empty" });
	assert.equal(x.h.has("S", "robot-hand", { pane: "wB:p4", file: path }), false);
	x.h.receive("S", x.list([dialog()], { file: path }));
	assert.equal(x.h.has("S", "robot-hand", { pane: "wB:p4", file: path }), true, "a dialog relayed since the reading counts on the pane it is on now");
	const before = x.published.length;
	for (const [what, opts] of [["the unit is on the old pane, intercom places the session on the new one", { pane: "wB:p4", unitPane: "wA:p1" }], ["intercom places the session on the old pane, the unit is on the new one", { pane: "wA:p1", unitPane: "wB:p4" }], ["another session on the new pane", { pane: "wB:p4", unitPane: "wB:p4", from: "T" }]] as const) {
		await read(x, path, opts);
		assert.equal(await x.h.probe("S"), undefined, what);
	}
	await read(x, file([]), { pane: "wB:p4", unitPane: "wB:p4" });
	assert.equal(await x.h.probe("S"), undefined, "the unit on the new pane runs another file");
	assert.equal(x.published.length, before, "none of them was asked");
});

test("monitors: a moved session's running monitor is reported on the pane intercom places it on now, and on its bridge's pane before any reading", async () => {
	const x = hub(), path = file([]), monitors = [{ id: "1", what: "vite", status: "running" as const, lines: 1, at: 1 }];
	x.h.receive("S", x.list([], { file: path, monitors }));
	assert.deepEqual(x.h.monitors(), [{ pane: "wA:p1", what: "vite", at: 1 }]);
	await read(x, path, { pane: "wB:p4", unitPane: "wB:p4" });
	assert.deepEqual(x.h.monitors(), [{ pane: "wB:p4", what: "vite", at: 1 }]);
});

test("commands: the hub asks the bound bridge for a prefix and takes only its matching, well-formed list", async () => {
	const x = hub(), path = file([]);
	assert.equal(await x.h.commands("S", "re"), undefined, "no bridge at all");
	x.h.receive("S", x.list([], { file: path }));
	await read(x, path);
	const asked = x.h.commands("S", "re"), sent = x.published.at(-1)!, req = sent.payload as { type: string; to: string; reqId: string; prefix: string };
	assert.deepEqual([req.type, req.to, req.prefix, sent.options], ["commands", "B", "re", { audience: "capable", ownerOnly: true }]);
	const result = (commands: unknown, extra: Record<string, unknown> = {}) => ({ version: 1, type: "commands-result", bridgeId: "B", reqId: req.reqId, commands, ...extra }) as never;
	x.h.receive("X", result([{ name: "rm", source: "prompt" }]));
	x.h.receive("S", result([{ name: "rm", source: "prompt" }], { reqId: "other" }));
	x.h.receive("S", result([{ name: "review", source: "prompt", description: "Review it", extra: 1 }]));
	assert.deepEqual(await asked, [{ name: "review", source: "prompt", description: "Review it" }], "only its fields, and only this request's answer");
	for (const [bad, why] of [[[{ name: "a b", source: "prompt" }], "a name with a space"], [[{ name: "a", source: "builtin" }], "an unknown source"], [Array(31).fill({ name: "a", source: "skill" }), "more than 30"], ["x", "not a list"]] as const) {
		const again = x.h.commands("S", ""), id = (x.published.at(-1)!.payload as { reqId: string }).reqId;
		x.h.receive("S", { ...(result(bad) as object), reqId: id } as never);
		assert.equal(await again, undefined, why);
	}
});

test("close check: the hub asks the bound bridge and takes only this request's answer, a reason or none", async () => {
	const x = hub(), path = file([]);
	assert.equal(await x.h.closeCheck("S"), undefined, "no bridge at all");
	x.h.receive("S", x.list([], { file: path }));
	await read(x, path);
	const asked = x.h.closeCheck("S"), req = x.published.at(-1)!.payload as { type: string; to: string; reqId: string };
	assert.deepEqual([req.type, req.to], ["close-check", "B"]);
	const result = (extra: Record<string, unknown> = {}) => ({ version: 1, type: "close-check-result", bridgeId: "B", reqId: req.reqId, ...extra }) as never;
	x.h.receive("X", result({ reason: "from someone else" }));
	x.h.receive("S", result({ reqId: "other" }));
	x.h.receive("S", result({ reason: "a turn is running" }));
	assert.deepEqual(await asked, { reason: "a turn is running" });
	const again = x.h.closeCheck("S");
	x.h.receive("S", { ...(result() as object), reqId: (x.published.at(-1)!.payload as { reqId: string }).reqId } as never);
	assert.deepEqual(await again, {}, "no reason: it can go");
	const long = x.h.closeCheck("S");
	x.h.receive("S", { ...(result({ reason: "x".repeat(513) }) as object), reqId: (x.published.at(-1)!.payload as { reqId: string }).reqId } as never);
	assert.equal(await long, undefined, "a reason too long is no answer");
});

test("probe: no bound bridge, another pane or file, a hub that does not own the channel, or a silent bridge is unknown; in its own session the hub asks its bridge in-process", async () => {
	const x = hub(), path = file([]);
	assert.equal(await x.h.probe("S"), undefined, "no bridge at all");
	x.h.receive("S", x.list([], { file: path }));
	await read(x, path, { pane: "wA:p9" });
	const before = x.published.length;
	assert.equal(await x.h.probe("S"), undefined, "intercom places the bridge's session on another pane");
	await read(x, file([]));
	assert.equal(await x.h.probe("S"), undefined, "the unit's file is another one");
	assert.equal(x.published.length, before, "nothing was asked");
	await read(x, path);
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const silent = x.h.probe("S"), first = x.published.length;
		mock.timers.tick(PROBE_MS);
		assert.equal(x.published.length, first + 1, "asked once more at 1 s");
		mock.timers.tick(PROBE_AGAIN_MS);
		assert.equal(await silent, undefined, "a bridge that never answers");
	} finally {
		mock.timers.reset();
	}
	const other = hub({ owner: "Z" });
	other.h.receive("S", other.list([], { file: path }));
	await read(other, path);
	assert.equal(await other.h.probe("S"), undefined, "not the channel's owner: nothing can be asked");
	const own = hub({ me: "S", owner: "S" });
	own.h.receive("S", own.list([], { file: path }));
	await read(own, path);
	own.editorIs({ editor: "text", ending: "new" });
	assert.deepEqual(await own.h.probe("S"), { editor: "text", ending: "new" });
	own.editorIs({ editor: "command" });
	assert.deepEqual(await own.h.probe("S"), { editor: "command" });
	own.h.stop();
	assert.equal(await own.h.probe("S"), undefined, "a stopped hub asks nobody");
});

test("pull: the hub asks the bound bridge in two steps and takes only its matching, well-formed answer; in its own session it asks in-process; `finish` waits longer than `begin`", async () => {
	const x = hub(), path = file([]);
	assert.equal(await x.h.pull("S", "begin"), undefined, "no bridge at all");
	x.h.receive("S", x.list([], { file: path }) as never);
	await read(x, path);
	const asked = x.h.pull("S", "begin", "take-1"), sent = x.published.at(-1)!, req = sent.payload as { type: string; to: string; reqId: string; step: string; take?: string; ticket?: string; deadline?: number };
	assert.deepEqual([req.type, req.to, req.step, req.take, sent.options], ["pull", "B", "begin", "take-1", { audience: "capable", ownerOnly: true }]);
	assert.equal("deadline" in req, false, "begin changes nothing, so it has no deadline");
	const result = (extra: Record<string, unknown>, id = req.reqId) => ({ version: 1, type: "pull-result", bridgeId: "B", reqId: id, ...extra }) as Record<string, unknown>;
	x.h.receive("X", result({ pending: false }) as never);
	x.h.receive("S", { ...result({ pending: false }), bridgeId: "B2" } as never);
	x.h.receive("S", result({ pending: false }, "other") as never);
	x.h.receive("S", result({ pending: true, ticket: "T1", extra: 1 }) as never);
	assert.deepEqual(await asked, { pending: true, ticket: "T1" });
	const t0 = Date.now(), finish = x.h.pull("S", "finish", "T1"), fin = x.published.at(-1)!.payload as { reqId: string; step: string; ticket: string; deadline: number };
	assert.deepEqual([fin.step, fin.ticket], ["finish", "T1"]);
	assert.ok(fin.deadline >= t0 + 2000 && fin.deadline <= Date.now() + 3000, `R-F002: the bridge is told when the hub stops waiting for it (${fin.deadline - t0} ms from the request)`);
	x.h.receive("S", result({ text: "one\n\ntwo" }, fin.reqId) as never);
	assert.deepEqual(await finish, { text: "one\n\ntwo" });
	for (const bad of [{ text: 3 }, { reason: "rm -rf" }, { empty: false }, { ticket: "x".repeat(65) }]) {
		const again = x.h.pull("S", "begin"), id = (x.published.at(-1)!.payload as { reqId: string }).reqId;
		x.h.receive("S", result(bad, id) as never);
		assert.equal(await again, undefined, JSON.stringify(bad));
	}
	const own = hub({ me: "S", owner: "S" });
	own.h.receive("S", own.list([], { file: path }));
	await read(own, path);
	let seen: number | undefined;
	own.pullWith(async (step, ref, deadline) => (step === "begin" ? { pending: true, ticket: "L" } : ((seen = deadline), { text: `got ${ref}` })));
	assert.deepEqual(await own.h.pull("S", "begin"), { pending: true, ticket: "L" });
	assert.deepEqual(await own.h.pull("S", "finish", "L"), { text: "got L" }, "this session's bridge is asked in-process, and may take time");
	assert.ok(seen !== undefined && seen > Date.now(), "and gets the same deadline");
	const other = hub({ owner: "Z" });
	other.h.receive("S", other.list([], { file: path }));
	await read(other, path);
	assert.equal(await other.h.pull("S", "begin"), undefined, "not the channel's owner: nothing can be asked");
	assert.ok(PULL_MS >= PULL_BUDGET_MS + 1000, "R-F002: the hub waits for `finish` longer than the deadline it gives the bridge, with time for the answer to travel");
});

/** A document as pi-herdr-doc-review 0.4.x lists it (its README's "Browser viewers"). */
const doc = (extra: Partial<Doc> = {}): Doc => ({ id: "0b5c7d0e-6a2e-4d43-9a8e-1d2f3a4b5c6d", path: "/work/docs/plan.html", kind: "html", display: "docs/plan.html", reason: "Plan ready", revision: 1, onScreen: true, ...extra });

test("documents: a bridge's list binds to the unit on its pane with its file, each by a capability; paths and owner ids never reach the snapshot", async () => {
	const x = hub(), path = file([]), two = doc({ id: "second", path: "/work/notes.md", kind: "text", display: "notes.md", revision: 3, onScreen: false });
	x.h.receive("S", x.list([], { file: path, documents: [doc(), two] }));
	const { unit } = await read(x, path);
	assert.equal(unit.docs?.length, 2);
	for (const card of unit.docs!) assert.match(card.cap, /^[0-9a-f]{32}$/, "128 random bits");
	assert.notEqual(unit.docs![0]!.cap, unit.docs![1]!.cap);
	assert.deepEqual(unit.docs!.map((card) => ({ ...card, cap: undefined })), [{ cap: undefined, display: "docs/plan.html", kind: "html", reason: "Plan ready", revision: 1, onScreen: true }, { cap: undefined, display: "notes.md", kind: "blocks", reason: "Plan ready", revision: 3, onScreen: false }]);
	assert.ok(!JSON.stringify(unit).includes("/work") && !JSON.stringify(unit).includes(doc().id), "no path or owner id in the snapshot");
	assert.deepEqual(x.h.doc(unit.docs![0]!.cap), { key: "S", doc: doc() }, "the server finds the document, path and all, by its capability");
	assert.equal(x.h.doc("f".repeat(32)), undefined, "an unknown capability finds nothing");
	for (const [what, opts] of [["another pane", { pane: "wA:p2" }], ["another session on the pane", { from: "T" }]] as const) {
		const other = await read(x, path, opts);
		assert.equal(other.unit.docs, undefined, what);
		assert.equal(x.h.doc(unit.docs![0]!.cap), undefined, `${what}: its capability no longer serves`);
	}
	assert.equal((await read(x, file([]))).unit.docs, undefined, "a unit with another file");
});

test("documents: capabilities stay with their document across readings and revisions, change with the bridge, and go when the list drops it, the session leaves, or the server stops", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, documents: [doc()] }));
	const cap = (await read(x, path)).unit.docs![0]!.cap;
	x.h.receive("S", x.list([], { file: path, documents: [doc({ revision: 2, onScreen: false })] }));
	const again = (await read(x, path)).unit.docs![0]!;
	assert.deepEqual([again.cap, again.revision, again.onScreen], [cap, 2, false], "the revision passes through, the capability stays");
	assert.equal(x.h.doc(cap)?.doc.revision, 2);
	x.h.receive("S", x.list([], { file: path, documents: [] }));
	assert.equal(x.h.doc(cap), undefined, "a list without it serves it no more, before the next reading");
	assert.equal((await read(x, path)).unit.docs, undefined);
	x.h.receive("S", x.list([], { file: path, documents: [doc()] }));
	const fresh = (await read(x, path)).unit.docs![0]!.cap;
	assert.notEqual(fresh, cap, "listed again: a new capability");
	x.h.receive("S", x.list([], { file: path, documents: [doc()], bridgeId: "B2" }));
	assert.notEqual((await read(x, path)).unit.docs![0]!.cap, fresh, "another bridge (pi restarted on the pane): another capability");
	x.event({ type: "session_left", sessionId: "S" });
	assert.equal((await read(x, path)).unit.docs, undefined, "the session left");
	x.h.receive("S", x.list([], { file: path, documents: [doc()], bridgeId: "B2" }));
	const before = (await read(x, path)).unit.docs![0]!.cap;
	x.h.stop();
	x.h.start(() => {});
	x.h.receive("S", x.list([], { file: path, documents: [doc()], bridgeId: "B2" }));
	const after = (await read(x, path)).unit.docs![0]!.cap;
	assert.notEqual(after, before, "a new server mints new capabilities");
	assert.equal(x.h.doc(before), undefined);
});

test("documents: a list that is not contract v1 drops only the documents (as if cut), the dialogs stay; a list cut for size says so on the unit", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]);
	for (const bad of [[doc({ path: "relative/plan.html" })], [doc({ kind: "pdf" as never })], [doc({ revision: 0 })], [doc(), doc()], Array.from({ length: 33 }, (_, i) => doc({ id: `d${i}` }))]) {
		x.h.receive("S", x.list([dialog()], { file: path, documents: bad }));
		const { unit } = await read(x, path);
		assert.deepEqual([unit.docs, unit.docsCut, unit.pending?.answer?.dialog], [undefined, true, "d1"], JSON.stringify(bad).slice(0, 80));
	}
	x.h.receive("S", x.list([], { file: path, documents: [], docsCut: true }));
	const { unit } = await read(x, path);
	assert.deepEqual([unit.docs, unit.docsCut], [undefined, true]);
});

test("documents: a form answer goes to the bound bridge (ownerOnly over the channel, or in-process), and only its own result counts, within 5 s", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, documents: [doc()] }));
	const cap = (await read(x, path)).unit.docs![0]!.cap, answerId = "n".repeat(32), fields: [string, string][] = [["choice", "b"]];
	const sent = x.h.form(cap, answerId, fields), out = x.published.at(-1)!;
	assert.deepEqual(out, { payload: { version: 1, type: "form", to: "B", id: doc().id, answerId, fields }, options: { audience: "capable", ownerOnly: true } });
	const result = (extra: Record<string, unknown> = {}) => ({ version: 1, type: "form-result", bridgeId: "B", id: doc().id, answerId, accepted: true, ...extra }) as never;
	x.h.receive("T", result());
	x.h.receive("S", result({ bridgeId: "B2" }));
	x.h.receive("S", result({ answerId: "m".repeat(32) }));
	x.h.receive("S", result({ id: "other" }));
	x.h.receive("S", result({ accepted: false, reason: "empty" }));
	assert.deepEqual(await sent, { accepted: false, reason: "empty" }, "another session's, bridge's, answer's, or document's result is not this one");
	assert.deepEqual(await x.h.form("f".repeat(32), answerId, fields), { accepted: false, reason: "closed" }, "an unknown capability sends nothing");
	const count = x.published.length;
	for (const [id, f] of [["short", fields], ["n".repeat(65), fields], [answerId, [["a", 1]]]] as const) assert.deepEqual(await x.h.form(cap, id, f as never), { accepted: false, reason: "invalid" }, `${id.slice(0, 8)} ${JSON.stringify(f)}`);
	assert.equal(x.published.length, count, "a malformed answer is refused here, not left to time out");
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const silent = x.h.form(cap, "s".repeat(32), fields);
		mock.timers.tick(4999);
		await Promise.resolve();
		mock.timers.tick(1);
		assert.equal(await silent, undefined, "no result within 5 s: not confirmed");
	} finally {
		mock.timers.reset();
	}
	const own = hub({ me: "S", owner: "S" });
	own.h.receive("S", own.list([], { file: path, documents: [doc()] }));
	const mine = (await read(own, path)).unit.docs![0]!.cap;
	own.formWith((m) => ({ version: 1, type: "form-result", bridgeId: "B", id: m.id, answerId: m.answerId, accepted: true }));
	assert.deepEqual(await own.h.form(mine, answerId, fields), { accepted: true }, "in its own session the hub hands it to its bridge");
	assert.deepEqual(own.forms.map((m) => [m.to, m.id, m.answerId]), [["B", doc().id, answerId]]);
	const other = hub({ owner: "Z" });
	other.h.receive("S", other.list([], { file: path, documents: [doc()] }));
	assert.equal(await other.h.form((await read(other, path)).unit.docs![0]!.cap, answerId, fields), undefined, "not the channel's owner: nothing can be sent");
});

test("documents: a tower carries its documents too, in the snapshot's JSON", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, documents: [doc()] }));
	const refs = new Map<string, Ref>([["S", { key: "S", base: "wA", name: "tower", role: "tower", file: path, pane: "wA:p1" }]]);
	const out: Net = { bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: { name: "tower", mark: "idle", key: "S", control: true, subs: [] }, outposts: [], outside: [], tabs: [] }] };
	await withPending(out, (key) => refs.get(key)?.file, x.h.relayed([{ id: "S", herdrLocation: { status: "current", paneId: "wA:p1" } }], refs));
	const tower = JSON.parse(JSON.stringify(out)).bases[0].tower;
	assert.deepEqual(tower.docs.map((d: { display: string }) => d.display), ["docs/plan.html"]);
	assert.equal(tower.docsCut, undefined);
});

const SECRET = { label: "Deploy token", instructions: ["Open the link.", "Create a token."], url: "https://example.com/tokens", destination: ".env.local" };
const secretDialog = (extra: Partial<Dialog> = {}): Dialog => ({ owner: "robot-hand-secret", id: "s1", toolCallId: "c1", digest: secretDigest(SECRET), secret: SECRET, ...extra });

test("secret_drop (SB-F001): the page never gets a way to answer it, whatever a bridge relays: a key, the one dialog, a matching digest, the right call", async () => {
	const x = hub(), one = file([["c1", "secret_drop"]]), two = file([["c1", "secret_drop"], ["c2", "secret_drop"]]), hand = file([["c1", "robot_hand"], ["c2", "secret_drop"]]);
	const why = async (dialogs: Dialog[], path = one) => {
		x.h.receive("S", x.list(dialogs, { file: path }));
		const { unit } = await read(x, path);
		assert.equal(unit.pending?.answer, undefined);
		assert.equal(x.h.target("S"), undefined);
		return unit.pending?.why;
	};
	const withKey = { key: newKeys().pub } as Partial<Dialog>; // what an older bridge relayed with a secret dialog; nothing reads it now
	assert.equal(await why([secretDialog(withKey)]), "It waits for a secret.", "the one secret dialog, bound to the one open secret_drop call, with a matching digest and a key");
	assert.equal(await why([secretDialog()]), "It waits for a secret.", "without a key");
	assert.equal(await why([secretDialog({ toolCallId: "c2" })], hand), "It waits for a secret.", "among several open calls, the one it names");
	assert.equal(await why([secretDialog({ digest: "0".repeat(64) })]), "It waits for a secret.");
	assert.equal(await why([secretDialog(), secretDialog({ id: "s2" })]), "It waits for a secret.", "two dialogs");
	assert.equal(await why([secretDialog(), dialog()]), "It waits for a secret.", "a secret beside a selector");
	assert.equal(await why([secretDialog()], two), "It waits on more than one dialog.", "two secret_drop calls");
	assert.equal(await why([secretDialog({ toolCallId: "c1" })], hand), "It waits for a secret.", "it names a call that is not a secret_drop");
	assert.equal(await why([secretDialog({ toolCallId: "c9" })]), "It waits for a secret.", "it names a call that is not open");
	assert.equal(await why([dialog()], hand), "It waits for a secret.", "a selector beside a secret_drop");
	assert.equal(await why([gate({ toolCallId: "c2" })], hand), "It waits for a secret.", "a gate beside a secret_drop");
	assert.equal(await why([{ ...secretDialog({ big: true }), secret: undefined }], one), "It waits for a secret.", "too long to relay");
	assert.equal(await why([secretDialog({ busy: true })]), "It waits for a secret.");
	x.h.receive("S", x.list([secretDialog()], { file: one }));
	assert.equal((await read(x, undefined)).unit.pending?.answer, undefined, "no readable session file binds nothing");
});

test("a secret's value is never sent: send refuses it with nothing published or delivered, and checkAnswer refuses a value for any dialog", async () => {
	const value = "tok-never-leaves";
	for (const me of ["S", "G"]) {
		const x = hub({ me }), path = file([["c1", "robot_hand"]]);
		x.h.receive("S", x.list([dialog()], { file: path }));
		await read(x, path);
		const t = x.h.target("S")!, r = await x.h.send("S", t, { id: t.answer.dialog, answerId: "a".repeat(16), digest: t.answer.digest, value });
		assert.deepEqual([r.status, r.body.outcome], [409, "unsent"]);
		assert.equal(JSON.stringify([r, x.delivered, x.published]).includes(value), false);
		assert.deepEqual([x.delivered, x.published.filter((p) => (p.payload as { type?: string }).type === "answer")], [[], []], "nothing reached any bridge");
	}
	const t = { dialog: "d", digest: "0".repeat(64), select: { title: "t", choices: [{ label: "a" }] } };
	assert.match(String(checkAnswer(t, { choice: 0, value })), /terminal/);
	assert.equal(String(checkAnswer(t, { choice: 0, value })).includes(value), false);
	assert.deepEqual(checkAnswer(t, { choice: 0 }), { choice: 0 }, "other answers are unchanged");
});

test("RR3-F001: a relayed link-request dialog counts for has() at once, before any net reading binds it, on its own pane and file only", () => {
	const x = hub(), path = file([["c1", "link_request"]]);
	x.h.receive("S", x.list([dialog({ owner: "straw-link-request" })], { file: path }));
	assert.equal(x.h.has("S", "straw-link-request"), false, "not bound yet without the place");
	assert.equal(x.h.has("S", "straw-link-request", { pane: "wA:p1", file: path }), true, "read from the bridges at once");
	assert.equal(x.h.has("S", "straw-link-request", { pane: "wA:p2", file: path }), false, "another pane");
	assert.equal(x.h.has("S", "straw-link-request", { pane: "wA:p1", file: join(scratch, "elsewhere_S.jsonl") }), false, "another file");
	assert.equal(x.h.has("S", "robot-hand", { pane: "wA:p1", file: path }), false, "another owner");
});

test("a gate or approval that closes with an explicit yes is told to the server, with what it was about; a deny, a close without a verdict, another pane, and a session that left are not", () => {
	const notes: unknown[] = [];
	const published: unknown[] = [];
	const events = { emit: (ch: string, r: never) => ch === REGISTER && (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: "G", epoch: "e1" } }), publish: (p: unknown) => published.push(p) }), on: () => () => {} };
	const local = { deliver() {}, sync() {}, probe: () => ({ editor: "empty" as const }), commands: () => [], close: () => ({ accepted: true }), closeCheck: () => undefined, pull: async () => ({ reason: "no_editor" as const }), form() {} };
	const h = createHub({ events } as unknown as ExtensionAPI, "G", local as never, (note) => void notes.push(note));
	h.start(() => {});
	const GATE = { title: "Remote request from bob-mac (abcdef): bash\n\n{\n  \"command\": \"ls\"\n}", choices: [{ label: "Allow" }, { label: "Deny" }] };
	const gate = (id: string, call: string): Dialog => ({ owner: "straw-link-gate", id, toolCallId: call, digest: selectDigest(GATE), select: GATE });
	const list = (dialogs: Dialog[], closed: { id: string; by: string; allow?: true }[] = [], pane = "wA:p9"): Dialogs => ({ version: 1, type: "dialogs", bridgeId: "B", pane, file: null, dialogs, closed });
	h.receive("S1", list([gate("g1", "tc-1"), gate("g2", "tc-2"), gate("g3", "tc-3")]));
	h.receive("S1", list([], [{ id: "g1", by: "remote", allow: true }, { id: "g2", by: "remote" }]));
	assert.deepEqual(notes.map((n) => (n as { dialogId: string }).dialogId), ["g1"], "only the yes");
	assert.deepEqual(notes[0], { from: "S1", pane: "wA:p9", owner: "straw-link-gate", dialogId: "g1", toolCallId: "tc-1", title: GATE.title, at: (notes[0] as { at: number }).at });
	h.receive("S1", list([], [{ id: "g1", by: "remote", allow: true }]));
	assert.equal(notes.length, 1, "a close is told once: the dialog is no longer open here");
	h.receive("S1", list([], [{ id: "g3", by: "remote", allow: true }], "wA:p1"));
	assert.equal(notes.length, 1, "a close that names another pane than the dialog was relayed for");
	h.receive("S1", list([gate("g4", "tc-4")]));
	h.receive("S1", { ...list([], [{ id: "g4", by: "remote", allow: "yes" as never }]) });
	assert.equal(notes.length, 1, "an allow that is not true malforms the list");
	h.receive("S2", list([{ owner: "robot-hand", id: "r1", toolCallId: "c1", digest: selectDigest(SELECT), select: SELECT }]));
	h.receive("S2", list([], [{ id: "r1", by: "remote", allow: true }]));
	assert.equal(notes.length, 1, "other owners' dialogs are no Allow");
});

test("RV6-F004: a hub that only tracks (no page listening) still notes a gate closing with a yes, keeps doing so across the page's stop and start, and one that never tracked notes nothing after its stop", () => {
	const mk = () => {
		const notes: unknown[] = [], published: unknown[] = [];
		const events = { emit: (ch: string, r: never) => ch === REGISTER && (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: "G", epoch: "e1" } }), publish: (p: unknown) => published.push(p) }), on: () => () => {} };
		const local = { deliver() {}, sync() {}, probe: () => ({ editor: "empty" as const }), commands: () => [], close: () => ({ accepted: true }), closeCheck: () => undefined, pull: async () => ({ reason: "no_editor" as const }), form() {} };
		return { notes, published, h: createHub({ events } as unknown as ExtensionAPI, "G", local as never, (note) => void notes.push(note)) };
	};
	const GATE = { title: "Remote request from bob-mac (abcdef): bash\n\n{\n  \"command\": \"ls\"\n}", choices: [{ label: "Allow" }, { label: "Deny" }] };
	const gate = (id: string, call: string): Dialog => ({ owner: "straw-link-gate", id, toolCallId: call, digest: selectDigest(GATE), select: GATE });
	const list = (dialogs: Dialog[], closed: { id: string; by: string; allow?: true }[] = []): Dialogs => ({ version: 1, type: "dialogs", bridgeId: "B", pane: "wA:p9", file: null, dialogs, closed });
	const yes = (h: ReturnType<typeof mk>["h"], id: string, call: string) => (h.receive("S1", list([gate(id, call)])), h.receive("S1", list([], [{ id, by: "terminal", allow: true }])));

	const tracked = mk();
	tracked.h.track();
	yes(tracked.h, "g1", "tc-1");
	assert.deepEqual(tracked.notes.map((n) => (n as { toolCallId: string }).toolCallId), ["tc-1"], "no page was ever started");
	assert.ok(tracked.published.some((p) => (p as { type?: string }).type === "sync"), "bridges are asked to relay again");
	// The page starts and stops: the hub keeps tracking, and asks the bridges to relay what is open now.
	tracked.h.start(() => {});
	yes(tracked.h, "g2", "tc-2");
	tracked.published.length = 0;
	tracked.h.receive("S1", list([gate("g3", "tc-3")]));
	tracked.h.stop();
	assert.ok(tracked.published.some((p) => (p as { type?: string }).type === "sync"), "a stop that goes on tracking asks for the open dialogs again");
	tracked.h.receive("S1", list([gate("g4", "tc-4")]));
	tracked.h.receive("S1", list([], [{ id: "g4", by: "terminal", allow: true }]));
	assert.deepEqual(tracked.notes.map((n) => (n as { toolCallId: string }).toolCallId), ["tc-1", "tc-2", "tc-4"]);

	const plain = mk();
	plain.h.start(() => {});
	plain.h.stop();
	yes(plain.h, "g1", "tc-1");
	assert.equal(plain.notes.length, 0, "a hub that only served a page listens to nothing once it stopped");
});

test("F004: Cancel is offered only when the bridge says its owner takes one: a dialog from an older bridge (no cancellable flag) shows none", async () => {
	const x = hub(), path = file([["c2", "edit"]]), ui = (extra: Partial<Dialog> = {}): Dialog => ({ owner: "pi-ui", id: "u1", toolCallId: "c2", digest: selectDigest(GATE), select: GATE, ...extra });
	x.h.receive("S", x.list([ui()], { file: path }));
	assert.equal((await read(x, path)).unit.pending?.answer?.cancel, undefined, "an older bridge sends no flag");
	x.h.receive("S", x.list([ui({ cancellable: true })], { file: path }));
	assert.equal((await read(x, path)).unit.pending?.answer?.cancel, true, "a bridge that advertises it");
	const hand = file([["c1", "robot_hand"]]);
	x.h.receive("S", x.list([dialog({ cancellable: true })], { file: hand }));
	assert.equal((await read(x, hand)).unit.pending?.answer?.cancel, true, "robot_hand takes a cancel since pi-robot-hand 0.8.0 (#140 task 6); its bridge sets the flag only when the dialog's pending said so");
	const mcp = file([["c3", "mcp"]]);
	x.h.receive("S", x.list([dialog({ owner: "pi-mcp-adapter", id: "m1", toolCallId: undefined, cancellable: true })], { file: mcp }));
	assert.equal((await read(x, mcp)).unit.pending?.answer?.cancel, undefined, "a flag on an owner with no cancel path changes nothing");
});

test("a dialog whose choice is tagged (robot_hand 0.4.0) stays valid and visible, and the stored answer keeps tagged (ATP3-F001, mutant T10)", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]);
	const select = { title: SELECT.title, choices: [{ label: "Run it", next: "pane" as const, tagged: true as const }, { label: "No, thanks" }] };
	x.h.receive("S", x.list([dialog({ select, digest: selectDigest(select) })], { file: path }));
	const { unit } = await read(x, path);
	assert.equal(unit.pending?.answer?.dialog, "d1", "the dialog is visible");
	assert.equal(x.h.target("S")?.answer.select?.choices[0]?.tagged, true);
	const bad = { title: SELECT.title, choices: [{ label: "Run it", next: "terminal" as const, tagged: true as const }] };
	const y = hub();
	y.h.receive("S", y.list([dialog({ select: bad as never, digest: selectDigest(bad) })], { file: path }));
	assert.equal(y.h.target("S"), undefined, "tagged without next: pane is not a dialog");
});

test("hub subscribers hear every bridge change with no page listening; answerable lists what a page could answer, never a secret_drop; outcome reads the bridges' own lists", async () => {
	const x = hub(), path = file([["c1", "robot_hand"]]), heard: number[] = [];
	x.h.stop(); // no page: only the tracking keeps the hub reading
	assert.equal(x.h.running, false);
	x.h.track();
	const off = x.h.onChange(() => heard.push(1));
	x.h.receive("S", x.list([dialog()], { file: path }));
	assert.deepEqual([heard.length, x.changes.length, x.h.running], [1, 0, false], "the subscriber hears it, the page's callback does not");
	assert.deepEqual(x.h.answerable(), [], "nothing is bound before a reading");
	await read(x, path);
	assert.deepEqual(x.h.answerable(), [{ key: "S", owner: "robot-hand", target: { from: "S", bridgeId: "B", answer: { dialog: "d1", digest: selectDigest(SELECT), select: SELECT } } }]);
	assert.deepEqual(x.h.outcome("d1"), { open: true });
	x.h.receive("S", x.list([], { file: path, closed: [{ id: "d1", by: "remote", answerId: "a".repeat(16) }] }));
	assert.deepEqual(x.h.outcome("d1"), { open: false, by: "remote" });
	assert.deepEqual(x.h.outcome("never"), { open: false, by: "gone" });
	const secret = file([["c1", "secret_drop"]]);
	x.h.receive("S", x.list([dialog()], { file: secret }));
	await read(x, secret);
	assert.deepEqual(x.h.answerable(), [], "a secret_drop open is never offered");
	off();
	x.h.receive("S", x.list([dialog()], { file: path }));
	assert.equal(heard.length, 3, "an unsubscribed callback hears nothing more");
});

test("what a bridge says of its session's compaction goes to its unit, in shape only", async () => {
	const x = hub(), path = file([]);
	x.h.receive("S", x.list([], { file: path, compact: { at: 183_616, running: true } }));
	assert.deepEqual((await read(x, path)).unit.compact, { at: 183_616, running: true });
	x.h.receive("S", x.list([], { file: path, compact: { at: "soon", running: 1 } as never }));
	assert.equal((await read(x, path)).unit.compact, undefined);
});

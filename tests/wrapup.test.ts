import assert from "node:assert/strict";
import { endedByWrap, wrapPath } from "../src/wraprecord.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { recordPath } from "../src/roles.ts";
import { artifacts } from "../src/netdata.ts";
import { postItem, claimItem, poolKey } from "../src/pool/store.ts";
import { ledgerFile } from "../src/server/ledger.ts";
import { createRemoteTurns } from "../src/link/hooks.ts";
import { MESSAGE_TYPE } from "../src/link/turn.ts";
import { ARM_IDLE_MS, ARM_MESSAGE } from "../src/idlewake.ts";
import { STOP_MS } from "../src/rest.ts";
import { ARM_TEXT, AWAY_NUDGE, HELD_ARM_TEXT, HELD_CAP_HINT, HELD_NUDGE, NUDGE_TEXT, WORKER_NUDGE, WRAP_DESCRIPTION } from "../src/moments.ts";
import { writeHold } from "../src/hold.ts";
import { IDLE_MS, idleClock, WORKER_IDLE_MS, WRAP_MESSAGE } from "../src/wrapup.ts";
import { type Agent, PROMPT_DIR, settle, until, World } from "./fakes.ts";
import { bob, TEAM_HEX } from "./link/holder-world.ts";

// Idle wrap-up (docs/specs/2026-11-25-idle-wrap-up.md, part 1): a coordinator or integrator main idle 30 minutes is asked once whether its work is done, and boss_wrap asks the boss in its pane before it
// reports to the tower and closes the session. The clock is the test's own (`now`), and the look runs when the test calls it (`idleLook`).

let world = new World();
async function reset() {
	try { await world.stopAll(); }
	finally { world = new World(); }
}
afterEach(reset);
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");

test("the clock: due once after 30 idle minutes, the nudge's own turn is no new work, a new turn opens a new period", () => {
	let t = 0;
	const c = idleClock(() => t);
	t = IDLE_MS - 1;
	assert.equal(c.due(false), false);
	t = IDLE_MS;
	assert.equal(c.due(false), true);
	c.sent();
	assert.equal(c.due(false), false);
	c.start(); // the turn the nudge started
	assert.equal(c.due(false), false, "not while a turn runs");
	t += 5000;
	c.settle();
	t += 3 * IDLE_MS;
	assert.equal(c.due(false), false, "once per idle period");
	c.start(); // new work
	c.settle();
	t += IDLE_MS - 1;
	assert.equal(c.due(false), false);
	t += 1;
	assert.equal(c.due(false), true, "a new period after new work");
});

test("the clock: auto mode stops it and it starts again when the boss is back; the boss's no holds it until new work", () => {
	let t = 0;
	const c = idleClock(() => t);
	t = 2 * IDLE_MS;
	assert.equal(c.due(true), false, "no nudge while the boss is away");
	assert.equal(c.due(false), false, "the clock starts again when he is back");
	t += IDLE_MS;
	assert.equal(c.due(false), true);
	c.hold();
	t += IDLE_MS;
	assert.equal(c.due(false), false, "the boss said not yet");
	c.start();
	c.settle();
	t += IDLE_MS;
	assert.equal(c.due(false), true);
});

/** A session whose clock and look the test drives. */
function rig(options: { id: string; pane: string; tab: string; env?: Record<string, string>; entries?: { customType: string; data: unknown }[]; watches?: () => string[] }) {
	let off = 0;
	const looks: (() => Promise<void>)[] = [];
	const { watches, ...agent } = options;
	// `watches`: the keys the sb server's watch-list answers for this session (none: no server answers).
	const ask = watches && (async (r: Record<string, unknown>) => (r.cmd === "watch-list" ? { ok: true, watches: watches().map((key) => ({ key })) } : { ok: false, error: "not in this test" }));
	const a = world.agent({ ...agent, ui: true, deps: { now: () => Date.now() + off, idleLook: (fn) => (looks.push(fn), () => {}), ...(ask ? { ask } : {}) } });
	return {
		a,
		advance: (ms: number) => void (off += ms),
		look: async () => (await looks.at(-1)!(), await settle()),
		nudges: () => a.sent.filter((m) => m.customType === WRAP_MESSAGE),
		arms: () => a.sent.filter((m) => m.customType === ARM_MESSAGE),
	};
}
async function mainRig() {
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1" });
	await r.a.start();
	await r.a.call("boss_promote"); // pi's run of the call: its tool_result marks the session engaged (src/engaged.ts)
	await settle();
	return r;
}
const turn = async (a: Agent) => (await a.fire("agent_start"), await a.fire("agent_settled"));
const auto = (on: boolean, rev: number) => writeFileSync(join(world.stateDir, AUTO_FILE), `${JSON.stringify(seal({ v: 1, rev, on, ...(on ? { since: "2026-11-25T00:00:00Z" } : {}), by: { via: "pi", name: "test" } }))}\n`);

test('CH4-F001: explicit wrap after show_doc and a final question still checks unfinished forms', async () => {
	await world.tower('tower-wA', 'wA:t7', 'wA:p7').start();
	const { a } = await mainRig(); auto(true, 1);
	a.transcript.push({ type: 'message', message: { role: 'toolResult', toolName: 'show_doc' } }, { type: 'message', message: { role: 'assistant', content: 'Anything else?', stopReason: 'stop' } });
	a.transcript.push({ type: 'message', message: { role: 'toolResult', toolName: 'ask_user_question', details: { unanswered: [1] } } });
	await assert.rejects(a.tool('boss_wrap', { summary: 'Done.' }), /unanswered/);
	a.transcript.pop();
	assert.match(textOf(await a.tool('boss_wrap', { summary: 'Done.' })), /Wrapped up/);
});

for (const outcome of ['retry', 'broadcast', 'pending wrap', 'approval withdrawn', 'failed reminder', 'new draft', 'reload', 'park:false']) test(`CH4: accepted wrap: ${outcome}`, async () => {
	await world.tower('tower-wA', 'wA:t7', 'wA:p7').start();
	const { a } = await mainRig(); auto(true, 1);
	const editor = a.terminalEditor(); if (outcome === 'new draft') await a.fire('session_start', { reason: 'reload' }); // pi listens to the keys from there
	const refused = () => a.sent.filter(m => m.customType === 'straw-boss-close-refused');
	a.idle = false; await a.fire('agent_start');
	const wrap = () => a.tool('boss_wrap', { summary: 'Done.' });
	assert.match(JSON.stringify(await wrap()), /Wrap accepted/);
	if (outcome === 'pending wrap') {
		const again = await wrap();
		assert.match(textOf(again), /already accepted.*after/); assert.equal((again.details as { pending?: boolean }).pending, true); assert.doesNotMatch(textOf(again), /Cancel the pending/);
	}
	if (outcome === 'retry') {
		a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'error' } }); await a.fire('agent_start');
	}
	if (outcome === 'approval withdrawn') auto(false, 2);
	if (outcome === 'broadcast') await a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', content: 'FYI' } });
	if (outcome === 'park:false') await a.tool('boss_wrap', { park: false });
	if (outcome === 'reload') {
		await a.fire('session_shutdown', { reason: 'reload' }); await a.fire('session_start', { reason: 'reload' });
	}
	a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: outcome === 'failed reminder' ? 'error' : 'stop' } });
	a.idle = true; await a.fire('agent_settled'); await world.quiet();
	if (outcome === 'park:false') { assert.equal(refused().length, 0); assert.equal(a.stopped, false); return; }
	if (outcome === 'new draft') {
		await until(() => world.broker.delivered.some(d => d.message.includes('wrapped up')), 'milestone sent');
		editor.key('x', 'new draft'); await new Promise(r => setTimeout(r, 120)); assert.equal(a.stopped, false); assert.equal(refused().length, 0);
		editor.key('\x7f', '');
	}
	await until(() => a.stopped || refused().length > 0, 'a request closes or gives the model a reason');
	const closes = outcome === 'retry' || outcome === 'pending wrap' || outcome === 'new draft';
	assert.equal(a.stopped, closes);
	assert.equal(refused().length, closes ? 0 : 1);
	if (outcome === 'new draft') assert.equal(world.broker.delivered.filter(d => d.message.includes('wrapped up')).length, 1, 'the milestone goes out once');
	if (outcome === 'broadcast') assert.match(String(refused()[0]!.content), /message from another session/);
	if (outcome === 'approval withdrawn') assert.match(String(refused()[0]!.content), /Automatic approval changed/);
	if (outcome === 'failed reminder') assert.match(String(refused()[0]!.content), /without a normal answer/);
});

// 2026-12-29: a finished tab was accepted three times, and each time a wake of a monitor that had ended hours before cancelled it.
const ownWake = (id: string) => ({ role: 'custom', customType: 'pi-loop-monitor', content: `Loop #${id} fired`, details: { loopId: id } });
const roleNote = { role: 'custom', customType: 'straw-boss', content: '<straw-boss>\nYour kind is now coordinator.\n</straw-boss>', details: { briefed: { name: 'main', duty: 'coordinator' }, base: null } };
/** A main whose wrap was accepted in a turn that still runs. `settle` ends the turn; with `more`, pi starts the next queued message at once. */
async function acceptedWrap() {
	await world.tower('tower-wA', 'wA:t7', 'wA:p7').start();
	const { a } = await mainRig(); auto(true, 1);
	a.idle = false; await a.fire('agent_start');
	assert.match(textOf(await a.tool('boss_wrap', { summary: 'Done.' })), /Wrap accepted/);
	const refused = () => a.sent.filter(m => m.customType === 'straw-boss-close-refused').map(m => String(m.content));
	const settle = async ({ more = false, stop = 'stop', aborted = false } = {}) => {
		a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: stop } });
		a.idle = !more; await a.fire('agent_settled', { aborted }); await new Promise(r => setImmediate(r)); await world.quiet();
	};
	const begin = async (...messages: object[]) => { a.idle = false; await a.fire('agent_start'); for (const message of messages) await a.fire('message_start', { message }); };
	const ended = () => until(() => a.stopped || refused().length > 0, 'the tab closes or says why not');
	const milestones = () => world.broker.delivered.filter(m => m.message.includes('wrapped up')).length;
	return { a, refused, settle, begin, ended, milestones };
}
test('an accepted wrap stands through queued wakes of its own monitors, one after another, and closes once', async () => {
	const w = await acceptedWrap(); await w.settle({ more: true });
	for (const id of ['12', '13', '14']) {
		await w.begin(ownWake(id), ...(id === '12' ? [roleNote] : []));
		assert.deepEqual(w.refused(), [], id); assert.equal(w.a.stopped, false, id); assert.equal(w.milestones(), 0, id);
		await w.settle({ more: id !== '14' });
	}
	await w.ended(); assert.equal(w.a.stopped, true); assert.deepEqual(w.refused(), []); assert.equal(w.milestones(), 1);
});
test('a wake that enters the turn of the wrap itself does not cancel it', async () => {
	const w = await acceptedWrap(); await w.a.fire('message_start', { message: ownWake('12') });
	await w.settle(); await w.ended(); assert.equal(w.a.stopped, true); assert.deepEqual(w.refused(), []);
});
test('messages pi holds back do not cancel the wrap: the one that starts decides', async () => {
	for (const next of ['wake', 'agent'] as const) {
		const w = await acceptedWrap(); w.a.pending = true; await w.settle();
		assert.deepEqual(w.refused(), [], next); assert.equal(w.a.stopped, false, next);
		w.a.pending = false; await w.begin(next === 'wake' ? ownWake('12') : { role: 'custom', customType: 'intercom_message', content: 'FYI', details: { from: { id: 'b1', name: 'Build\nwatch' } } });
		await w.settle(); await w.ended();
		assert.equal(w.a.stopped, next === 'wake', next); if (next === 'agent') assert.match(w.refused()[0]!, /message from Build watch/);
		await reset();
	}
});
test('an accepted wrap whose queue emptied without a turn closes at the next look', async () => {
	const looks: (() => Promise<void>)[] = [];
	await world.tower('tower-wA', 'wA:t7', 'wA:p7').start();
	const a = world.agent({ id: 'main-1', pane: 'wA:p1', tab: 'wA:t1', ui: true, deps: { idleLook: fn => (looks.push(fn), () => {}) } });
	await a.start(); await a.call('boss_promote'); await settle(); auto(true, 1);
	a.idle = false; await a.fire('agent_start'); await a.tool('boss_wrap', { summary: 'Done.' });
	a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'stop' } });
	await a.fire('agent_settled'); await new Promise(r => setImmediate(r)); assert.equal(a.stopped, false); // pi still compacts
	a.idle = true; await looks.at(-1)!(); await until(() => a.stopped, 'closed at the look');
});
for (const [work, why] of [['todo', /not completed|#1|todo/i], ['monitor', /monitor/]] as const) test(`a wake whose turn makes a ${work} keeps the tab open and says so`, async () => {
	const w = await acceptedWrap(); await w.settle({ more: true }); await w.begin(ownWake('12'));
	if (work === 'monitor') w.a.emit('monitor:started', { monitorId: '1', command: 'npm test' });
	else w.a.entries.push({ customType: 'todo/v1', data: { v: 1, nextId: 2, tasks: [{ id: 1, uid: 't_aaaaaaaaaa', subject: 'Fix the red run', status: 'pending' }] } });
	await w.settle(); await w.ended();
	assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); assert.match(w.refused()[0]!, why); assert.equal(w.milestones(), 0);
});
test("the boss's words between two wakes cancel the wrap, and the next wake does not bring it back", async () => {
	const w = await acceptedWrap(); await w.settle({ more: true }); await w.begin(ownWake('12')); await w.settle({ more: true });
	await w.a.fire('input', { source: 'interactive', text: 'Fix the footer first.' }); await w.begin({ role: 'user', content: 'Fix the footer first.' });
	w.a.transcript.push({ type: 'message', message: { role: 'user', content: 'Fix the footer first.' } });
	await w.settle({ more: true }); await w.begin(ownWake('13')); await w.settle();
	assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); assert.match(w.refused()[0]!, /the boss/); assert.equal(w.milestones(), 0);
});
for (const how of ['failed', 'aborted'] as const) test(`a wake turn that ${how} cancels the wrap`, async () => {
	const w = await acceptedWrap(); await w.settle({ more: true }); await w.begin(ownWake('12'));
	await w.settle(how === 'failed' ? { stop: 'error' } : { aborted: true }); await w.ended();
	assert.equal(w.a.stopped, false); assert.match(w.refused()[0]!, /without a normal answer/);
});
test('a subagent_result message still cancels the wrap, by name', async () => {
	const w = await acceptedWrap(); await w.settle({ more: true }); await w.begin({ role: 'custom', customType: 'subagent_result', content: 'x' }); await w.settle();
	assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); assert.match(w.refused()[0]!, /subagent_result/);
});
test('a notice of sb about its own cards only delays the wrap: the checks after its turn find an open card', async () => {
	const w = await acceptedWrap(); await w.settle({ more: true }); await w.begin({ role: 'custom', customType: 'straw-boss-cards', content: 'x' }); await w.a.fire('message_start', { message: { role: 'custom', customType: 'sb-rules', content: 'x' } }); assert.equal(w.milestones(), 0);
	await w.settle(); await w.ended(); assert.deepEqual(w.refused(), []); assert.equal(w.milestones(), 1);
});

test("a coordinator main idle 30 minutes gets one nudge; its own turn does not count, a new turn does", async () => {
	const r = await mainRig();
	r.advance(IDLE_MS - 60_000);
	await r.look();
	assert.equal(r.nudges().length, 0, "not before 30 minutes");
	r.advance(60_000);
	await r.look();
	assert.deepEqual(r.nudges().map((m) => [m.content, m.triggerTurn]), [[NUDGE_TEXT, true]]);
	// An idle main with ready todos hears the dispatch rule here, since main.md no longer carries it (docs/specs/2026-11-26-just-in-time-prompts.md).
	for (const term of ["metadata.waitsOn", "boss_wrap", "daily memory entry", "clean up stale todos", "dispatch your ready todos now", "none ready, take your next eligible work"]) assert.ok(NUDGE_TEXT.includes(term), term);
	await turn(r.a); // the nudge's turn
	r.advance(2 * IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 1, "once per idle period");
	await turn(r.a); // new work
	r.advance(IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 2);
});

test("a plain-text question with free work: one wrap nudge before ADE's row, fresh only after the boss writes", async () => {
	let now = Date.now(), end = now, stopped = true, during = () => {};
	const looks: (() => Promise<void>)[] = [];
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, deps: {
		now: () => now, idleLook: fn => (looks.push(fn), () => {}),
		ask: async r => {
			if (r.cmd === "asks-rows") { during(); return { ok: true, rows: [], ...(stopped && { stopped: end }) }; }
			if (r.cmd === "watch-list") return { ok: true, watches: [] };
			return { ok: true, towers: [] };
		},
	} });
	const editor = a.terminalEditor(), nudges = () => a.sent.filter(m => m.customType === WRAP_MESSAGE);
	const look = async (ms: number) => { now += ms; await looks.at(-1)!(); };
	await a.start(); await a.call("boss_promote"); await settle();
	writeFileSync(join(world.stateDir, 'config.json'), '{}'); // the tower service can reopen this coordinator
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 3, tasks: [{ id: 1, uid: "t_aaaaaaaaaa", subject: "Choose a port", status: "in_progress" }, { id: 2, subject: 'Wait for CI', status: 'pending', metadata: { waitsOn: 'CI' } }] } });
	const stop = async (content: string) => {
		a.transcript.push({ type: "message", message: { role: "assistant", content, stopReason: "stop", timestamp: now } });
		end = now; await a.fire("agent_settled");
	};
	await a.fire("agent_start"); await stop("還在等你回答：要用哪個連接埠？");
	await look(60_000); assert.equal(nudges().length, 0, "not right after the reply");
	stopped = false; await look(2 * 60_000); assert.equal(nudges().length, 0, "the server does not see a stop");
	stopped = true; auto(true, 1); await look(0); assert.equal(nudges().length, 0, "auto keeps the old schedule");
	auto(false, 2); during = () => editor.key("x", "typing"); await look(0);
	assert.equal(nudges().length, 0, "a draft arrived during the check");
	during = () => {}; editor.key("", ""); await look(STOP_MS - 3 * 60_000 - 1);
	assert.equal(nudges().length, 1);
	const nudge = nudges()[0]!;
	assert.equal(nudge.triggerTurn, true);
	for (const word of ["ask_user_question", "boss_wait_ask", "waitsOn", "free todo", "#1", "#2", "boss_wrap"]) assert.ok(nudge.content.includes(word), `${word}: ${nudge.content}`);
	a.transcript.push({ type: "custom_message", customType: WRAP_MESSAGE, details: nudge.details });
	await a.fire("agent_start"); await stop("Still waiting."); await look(2 * IDLE_MS);
	assert.equal(nudges().length, 1, "not even the ordinary half-hour wake");
	a.transcript.push({ type: "custom_message", customType: "intercom_message" });
	await a.fire("agent_start"); await stop("Same work."); await look(2 * IDLE_MS);
	assert.equal(nudges().length, 1, "an unrelated turn with unchanged free work must not restart the loop");
	const message = { role: "user", content: "Try the second one.", timestamp: now };
	await a.fire("input", { source: "interactive", text: message.content }); await a.fire("agent_start");
	await a.fire("message_start", { message }); a.transcript.push({ type: "message", message });
	await stop("I still need the server name."); await look(0); assert.equal(nudges().length, 1);
	await look(STOP_MS - 1); assert.equal(nudges().length, 2, "his own message opens a new stop, punctuation or not");
	a.transcript.push({ type: "custom_message", customType: WRAP_MESSAGE, details: nudges()[1]!.details });
	await a.fire("agent_start");
	const steer = { ...message, content: "Also check the staging host.", timestamp: now };
	await a.fire("message_start", { message: steer }); a.transcript.push({ type: "message", message: steer });
	await stop("We still need the staging address."); await look(STOP_MS - 1);
	assert.equal(nudges().length, 3, "his message inside the nudge turn also starts afresh");
});

for (const [name, failed] of [["a stop from before this start", false], ["a turn that failed on his message", true]] as const) test(`${name} waits for the half-hour wake`, async () => {
	let now = Date.now();
	const end = now, looks: (() => Promise<void>)[] = [];
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, deps: {
		now: () => now, idleLook: fn => (looks.push(fn), () => {}),
		ask: async r => r.cmd === "asks-rows" ? { ok: true, rows: [], stopped: end } : r.cmd === "watch-list" ? { ok: true, watches: [] } : { ok: true, towers: [] },
	} });
	const nudges = () => a.sent.filter(m => m.customType === WRAP_MESSAGE), look = async (ms: number) => { now += ms; await looks.at(-1)!(); };
	await a.start(); await a.call("boss_promote"); await settle();
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, uid: "t_aaaaaaaaaa", subject: "Choose a port", status: "in_progress" }] } });
	if (failed) {
		const message = { role: "user", content: "Use the second port.", timestamp: now };
		await a.fire("input", { source: "interactive", text: message.content }); await a.fire("agent_start"); await a.fire("message_start", { message });
		a.transcript.push({ type: "message", message }, { type: "message", message: { role: "assistant", content: [], stopReason: "error", timestamp: now } });
		await a.fire("agent_settled");
	} else await look(0);
	await look(STOP_MS); assert.equal(nudges().length, 0);
	await look(IDLE_MS); assert.equal(nudges().length, 1);
});

// The sb-engaged gate (src/engaged.ts; boss 2026-12-05): a plain chat session the guard crowned its tab's main gets no nudge until it enters sb's workflow, and the mark outlives a reload.
async function crownedRig(entries?: { customType: string; data: unknown }[]) {
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ...(entries ? { entries } : {}) });
	await r.a.start();
	await r.a.promote(); // the tool alone, with no tool_result: the role the guard gives a tab's first pi when a tower is live (guard.ts), and no sb call
	return r;
}
const result = (a: Agent, toolName: string, input: Record<string, unknown>, isError = false) => a.fire("tool_result", { toolName, toolCallId: "c1", input, content: [], isError });

test("a guard-crowned main that did no sb work gets no nudge; an engaging call marks it, and a reload keeps the mark", async () => {
	const r = await crownedRig();
	r.advance(2 * IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 0, "plain chat");
	await result(r.a, "pool", { action: "list" });
	await result(r.a, "todo", { action: "list" });
	await result(r.a, "call_tower", { why: "milestone" }, true);
	await r.look();
	assert.equal(r.nudges().length, 0, "a pool list, a todo list, and a call that failed are no sb work");
	await result(r.a, "pool", { action: "claim" });
	const marks = r.a.entries.filter((e) => (e.data as { engaged?: number }).engaged);
	assert.equal(marks.length, 1, "the mark is written once");
	await result(r.a, "subagent", { name: "x", task: "y" });
	assert.equal(r.a.entries.filter((e) => (e.data as { engaged?: number }).engaged).length, 1);
	await r.look();
	assert.equal(r.nudges().length, 1, "engaged now");
	await reset();
	const again = await crownedRig(marks);
	again.advance(2 * IDLE_MS);
	await again.look();
	assert.equal(again.nudges().length, 1, "the entry keeps it");
});

test("a main that only waits is told once of finished todos and old waits, also beside a watch", async () => {
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", watches: () => ["x"] });
	await r.a.start();
	await r.a.call("boss_promote");
	await settle();
	const uid = (c: string) => `t_${c.repeat(10)}`, open = (id: number, c: string, waitsOn?: string) => ({ id, uid: uid(c), subject: c, status: "pending", ...(waitsOn && { metadata: { waitsOn } }) });
	const list = [open(1, "a"), open(2, "b", "his reply"), open(3, "c", "monitor:9e30b182-285c-4358-97b6-5c0357ede80d"), open(4, "d"), open(5, "e", "car:aabbccd")];
	r.a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 6, tasks: list } });
	let shown: string[] = [];
	r.a.bus.set("todo:phase", [(q) => { const e = q as { items: string[]; out?: unknown }; e.out = Promise.resolve({ items: Object.fromEntries(e.items.map((i) => [i, { phase: shown.includes(i) ? "shown" : "armed", bound: true, completable: shown.includes(i), missing: { commands: [], red: [], verdicts: [] } }])) }); }]);
	r.advance(IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 0, "a watch runs and nothing is finished or old");
	shown = [uid("a"), uid("e")]; // #5 has every check and waits for its car: it is not done, and nobody is asked to close it
	r.advance(12 * 3600_000);
	await r.look();
	assert.equal(r.nudges().length, 1);
	const text = String(r.nudges()[0]!.content);
	assert.match(text, /still open: #1 "a"\. .*past their date: #2 "b"\./);
	assert.doesNotMatch(text, /#3|#4|#5/);
	await turn(r.a);
	await turn(r.a); // new work, a new idle period
	r.advance(25 * 3600_000);
	await r.look();
	assert.equal(r.nudges().length, 1, "each todo is named once");
	shown = [uid("d")];
	r.advance(3600_000);
	await r.look();
	assert.equal(r.nudges().length, 2);
	assert.match(String(r.nudges()[1]!.content), /still open: #4 "d"\. Complete them\. Tell/);
});

test("a todo create engages it", async () => {
	const r = await crownedRig();
	await result(r.a, "todo", { action: "create", subject: "x" });
	r.advance(2 * IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 1);
});

test("the idle nudge fires once under auto mode", async () => {
	const r = await mainRig();
	auto(true, 1);
	r.advance(2 * IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 1);
	r.advance(IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 1);
});

test("no nudge for a standing main, a member, or a tower", async () => {
	const r = await mainRig();
	await r.a.tool("boss_duty", { duty: "standing", reason: "it minds the box" });
	const m = rig({ id: "mem-1", pane: "wA:p2", tab: "wA:t1" });
	await m.a.start();
	const t = rig({ id: "tower-wA", pane: "wA:p9", tab: "wA:t9", env: { STRAW_BOSS_ROLE: "tower" } });
	await t.a.start();
	for (const x of [r, m, t]) (x.advance(2 * IDLE_MS), await x.look());
	assert.deepEqual([r, m, t].map((x) => x.nudges().length), [0, 0, 0]);
});

test("no nudge while a monitor, a loop, or a subagent runs", async () => {
	const r = await mainRig();
	r.advance(IDLE_MS);
	r.a.emit("monitor:started", { monitorId: "1", command: "npm test" });
	await r.look();
	assert.equal(r.nudges().length, 0, "a monitor");
	r.a.emit("monitor:finished", { monitorId: "1", status: "done", exitCode: 0 });
	const loops = join(homedir(), ".pi", "loops"), loopFile = join(loops, "loops-main-1.json");
	mkdirSync(loops, { recursive: true });
	writeFileSync(loopFile, JSON.stringify({ loops: [{ status: "active", expiresAt: Date.now() + 10 * IDLE_MS }] }));
	await r.look();
	assert.equal(r.nudges().length, 0, "a loop");
	writeFileSync(loopFile, JSON.stringify({ loops: [] }));
	// A subagent that works: pi-herdr-agents' activity file under the main's session artifacts, and a pane running the child.
	const dir = mkdtempSync(join(tmpdir(), "psb-wrap-")), art = join(dir, "artifacts", "main1", "subagent-activity");
	mkdirSync(art, { recursive: true });
	writeFileSync(join(art, "kid1.json"), JSON.stringify({ phase: "working" }));
	world.herdr.pane("wA:p1").agent_session = { value: join(dir, "main_main1.jsonl") };
	world.herdr.addTab("wA:t55", "kid", "wA:p55");
	Object.assign(world.herdr.pane("wA:p55"), { agent: "pi", agent_session: { value: join(dir, "kid_kid1.jsonl") }, agent_status: "working" });
	await r.look();
	assert.equal(r.nudges().length, 0, "a subagent");
	auto(true, 1);
	await assert.rejects(r.a.tool("boss_wrap", { summary: "Done." }), /1 subagent is running/);
	writeFileSync(join(art, "kid1.json"), JSON.stringify({ phase: "done" }));
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== "wA:p55");
	await r.look();
	assert.equal(r.nudges().length, 1, "nothing runs any more");
});

// A standing main idle 2 hours with nothing armed (docs/specs/2026-11-26-standing-prompt.md; boss 2026-11-26 「閒置喚醒的條件也應該不同」): one wake per idle period, under auto mode too, never for another kind.
async function standingRig(watches: string[] = []) {
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", watches: () => watches });
	await r.a.start();
	await r.a.promote();
	await r.a.tool("boss_duty", { duty: "standing", reason: "it minds box 2" });
	return r;
}

/** The box's `_hold.json` as the sb server's capacity watch writes it (docs/specs/2026-11-26-device-hold.md), fresh at `at`. */
const holdHere = (at: number) => writeHold(join(world.stateDir, "capacity"), { v: 1, at, held: { team: TEAM_HEX, device: bob.id, label: "mac", short: bob.shortId, by: "0123456789abcdef", byName: "work-on", since: at } });

test("on a held box the coordinator's nudge takes the held words", async () => {
	const r = await mainRig();
	r.advance(IDLE_MS);
	holdHere(Date.now() + IDLE_MS);
	await r.look();
	assert.deepEqual(r.nudges().map((m) => m.content), [HELD_NUDGE]);
	for (const term of ["take no next eligible work", "metadata.waitsOn", "boss_wrap"]) assert.ok(HELD_NUDGE.includes(term), term);
	for (const text of [NUDGE_TEXT, AWAY_NUDGE, HELD_NUDGE, HELD_CAP_HINT]) assert.match(text, /metadata\.waitsOn`? (?:\(who\) )?and [`a-z.]*until/, "a bare name would count as unworked after a day (claims.ts)");
});

test("a held box's standing main gets the held wake", async () => {
	const st = await standingRig();
	st.advance(ARM_IDLE_MS);
	holdHere(Date.now() + ARM_IDLE_MS);
	await st.look();
	assert.deepEqual(st.arms().map((m) => m.content), [HELD_ARM_TEXT]);
});

test("a hold file 6 minutes old is no hold: the usual wake", async () => {
	const st = await standingRig();
	st.advance(ARM_IDLE_MS);
	holdHere(Date.now() + ARM_IDLE_MS - 6 * 60_000);
	await st.look();
	assert.deepEqual(st.arms().map((m) => m.content), [ARM_TEXT]);
});

test("a standing main with nothing armed gets one wake after 2 idle hours, under auto mode too; again only after a turn and 2 more hours", async () => {
	const r = await standingRig();
	auto(true, 1);
	r.advance(ARM_IDLE_MS - 60_000);
	await r.look();
	assert.equal(r.arms().length, 0, "not before 2 hours");
	r.advance(60_000);
	await r.look();
	assert.deepEqual(r.arms().map((m) => [m.content, m.triggerTurn]), [[ARM_TEXT, true]], "under auto mode: a standing main runs unattended");
	assert.equal(r.nudges().length, 0, "never the coordinator's nudge");
	await turn(r.a); // the wake's own turn
	r.advance(3 * ARM_IDLE_MS);
	await r.look();
	assert.equal(r.arms().length, 1, "once per idle period");
	await turn(r.a); // new work
	r.advance(ARM_IDLE_MS - 60_000);
	await r.look();
	assert.equal(r.arms().length, 1);
	r.advance(60_000);
	await r.look();
	assert.equal(r.arms().length, 2, "a new period after a turn and 2 more hours");
});

test("T4 review F002: no wake while the watch list does not answer (the sb server down): its watches cannot be counted; one comes once it answers", async () => {
	let up = false;
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", watches: () => { if (!up) throw new Error("the sb server is down"); return []; } });
	await r.a.start();
	await r.a.promote();
	await r.a.tool("boss_duty", { duty: "standing", reason: "it minds box 2" });
	r.advance(ARM_IDLE_MS);
	await r.look();
	assert.equal(r.arms().length, 0, "a watch list that does not answer is no empty one");
	up = true;
	await r.look();
	assert.equal(r.arms().length, 1, "it answers: nothing armed");
});

test("no wake for a standing main with a watch (a link: key too), a monitor, or a loop of any trigger (a cron one too), and never for a coordinator", async () => {
	const keys: string[] = ["link:yixv3j"];
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", watches: () => keys });
	await r.a.start();
	await r.a.promote();
	await r.a.tool("boss_duty", { duty: "standing", reason: "it minds box 2" });
	r.advance(ARM_IDLE_MS);
	await r.look();
	assert.equal(r.arms().length, 0, "a link: watch");
	keys.length = 0;
	r.a.emit("monitor:started", { monitorId: "1", command: "tail -f log" });
	await r.look();
	assert.equal(r.arms().length, 0, "a monitor");
	r.a.emit("monitor:finished", { monitorId: "1", status: "done", exitCode: 0 });
	const loops = join(homedir(), ".pi", "loops"), loopFile = join(loops, "loops-main-1.json");
	mkdirSync(loops, { recursive: true });
	writeFileSync(loopFile, JSON.stringify({ loops: [{ status: "active", trigger: { type: "cron", schedule: "0 */2 * * *" }, expiresAt: Date.now() + 10 * ARM_IDLE_MS }] }));
	await r.look();
	assert.equal(r.arms().length, 0, "a cron loop");
	writeFileSync(loopFile, JSON.stringify({ loops: [] }));
	await r.look();
	assert.equal(r.arms().length, 1, "nothing armed any more");
	const c = await mainRig();
	c.advance(ARM_IDLE_MS);
	await c.look();
	assert.equal(c.arms().length, 0, "a coordinator gets its nudge, never this wake");
	assert.equal(c.nudges().length, 1);
});

test("boss_wrap refuses with an open todo, a running monitor (also under auto mode), for a standing main, a member, and a tower", async () => {
	const r = await mainRig();
	const wrap = (a: Agent) => a.tool("boss_wrap", { summary: "Shipped MP-1." });
	r.a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 4, tasks: [{ id: 1, subject: "done", status: "completed" }, { id: 2, subject: "gone", status: "deleted" }, { id: 3, subject: "open", status: "pending" }] } });
	auto(true, 1);
	await assert.rejects(wrap(r.a), /Not ready to wrap up: open todos #3: complete or delete each/);
	r.a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 4, tasks: [{ id: 3, subject: "open", status: "completed" }] } });
	r.a.emit("monitor:started", { monitorId: "1", command: "npm test" });
	await assert.rejects(wrap(r.a), /Not ready to wrap up: a background monitor is running/);
	r.a.emit("monitor:finished", { monitorId: "1", status: "done", exitCode: 0 });
	await assert.rejects(r.a.tool("boss_wrap", { summary: " " }), /summary is required/);
	assert.equal(r.a.dialogs.length, 0, "the boss is not asked for any of these");
	await r.a.tool("boss_duty", { duty: "standing", reason: "it minds the box" });
	await assert.rejects(wrap(r.a), /A standing main has no end: only the boss closes it/);
	const m = world.agent({ id: "mem-1", pane: "wA:p2", tab: "wA:t1" });
	await m.start();
	await assert.rejects(wrap(m), /Only a tab's main agent wraps up/);
	const t = world.tower("tower-wA", "wA:t9", "wA:p9");
	await t.start();
	assert.ok(!t.tools.has("boss_wrap"), "a tower has no boss_wrap");
});

test("boss_wrap in a teammate's remote turn is refused before the tool runs", async () => {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const root = mkdtempSync(join(tmpdir(), "psb-wrap-remote-"));
	const pi = { events: { on: () => () => {}, emit: () => {} }, on: (t: string, h: (e: unknown, ctx: unknown) => unknown) => void handlers.set(t, h) } as unknown as ExtensionAPI;
	createRemoteTurns({
		pi, now: Date.now, config: () => ({ teams: new Map([[TEAM_HEX, { project: root, share: "status" as const, name: "t" }]]), trust: new Map([[bob.id, "dispatch" as const]]), problems: [] }),
		policy: { read: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } }, home: root, agentDir: root, linkDir: root, gateMs: 40,
		setOrigin: () => {}, tower: () => "tower", log: () => {}, tell: () => {}, ask: async () => ({ ok: false, error: "none" }),
	});
	handlers.get("message_start")!({ message: { role: "custom", customType: MESSAGE_TYPE, details: { id: bob.id.padStart(32, "0"), team: TEAM_HEX, from: bob.id, label: "bob", short: bob.id.slice(0, 6) } } }, {});
	const blocked = (await handlers.get("tool_call")!({ toolName: "boss_wrap", toolCallId: "c", input: { summary: "x" } }, { cwd: root, hasUI: false })) as { block?: boolean; reason?: string };
	assert.equal(blocked.block, true);
	assert.match(String(blocked.reason), /a remote turn cannot wrap up this main/);
});

test("boss_wrap asks the boss in the pane: no closes nothing and holds the nudge; yes tells the tower and closes the pane (its line goes with it)", async () => {
	const tower = world.tower("tower-wA", "wA:t9", "wA:p9");
	await tower.start();
	const r = await mainRig();
	r.a.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, subject: "shipping MP-1", status: "completed" }], nextId: 2 } });
	await r.a.fire("turn_end");
	const entry = join(world.stateDir, "capacity", "main-1.json"); // the board line is in the capacity file (todo pool B1)
	assert.ok(existsSync(entry));
	const first = r.a.tool("boss_wrap", { summary: "Shipped MP-1:\n the fix and its test." });
	await until(() => r.a.dialogs.length === 1, "the boss is asked");
	assert.deepEqual([r.a.dialogs[0]!.kind, r.a.dialogs[0]!.title, r.a.dialogs[0]!.second], ["confirm", "Wrap up main-1?", "Shipped MP-1: the fix and its test."]);
	r.a.dialogs[0]!.settle(false);
	assert.match(textOf(await first), /The boss said not now: nothing closed/);
	assert.equal(r.a.stopped, false);
	const marker = wrapPath(world.stateDir, "main-1");
	assert.equal(existsSync(marker), false, "a declined wrap is not an end");
	assert.equal(world.broker.delivered.filter((d) => d.to === "tower-wA").length, 0, "nothing sent on a no");
	r.advance(2 * IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 0, "no nudge this idle period after the boss's no");
	const second = r.a.tool("boss_wrap", { summary: "Shipped MP-1." });
	await until(() => r.a.dialogs.length === 2, "asked again");
	r.a.dialogs[1]!.settle(true);
	assert.match(textOf(await second), /Wrapped up: the tower has your summary: your board line goes with this session, which quits when this turn ends/);
	const told = world.broker.delivered.filter((d) => d.to === "tower-wA");
	assert.equal(told.length, 1);
	assert.match(told[0]!.message, /why=milestone/);
	assert.match(told[0]!.message, /main-1 \(session main-1\) wrapped up, the boss agreeing: Shipped MP-1\./);
	await until(() => !existsSync(entry), "the line goes with the session");
	await until(() => r.a.stopped, "the session quit");
	await until(() => world.herdr.calls.some((c) => c[0] === "pane" && c[1] === "close" && c[2] === "wA:p1"), "its pane closed");
	assert.ok(existsSync(marker), "a completed boss_wrap leaves a durable end record");
	assert.equal(readFileSync(marker, "utf8"), "", "no summary or session content");
	assert.equal(await endedByWrap(world.stateDir, r.a.id), true, "readable by a restarted sb server");
});

test("own unclaimed posts and same-turn moves need the boss even under auto; only existing worktrees are listed", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true });
	a.file = join(world.stateDir, "date_main-1.jsonl");
	await a.start(); await a.promote(); auto(true, 1);
	const dir = join(artifacts(a.file), "worktree-runs"), wt = join(world.stateDir, "parser-wt"), bound = join(world.stateDir, "bound-wt");
	for (const path of [dir, wt, bound]) mkdirSync(path, { recursive: true });
	for (const [id, path] of [["kid", wt], ["gone", `${wt}-gone`]]) writeFileSync(join(dir, `${id}.json`), JSON.stringify({ path, branch: "not-for-display" }));
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, status: "deleted", subject: "ws02", metadata: { boundBranch: { worktree: bound } } }] } });
	const post = (subject: string, by = `session:${a.id}`) => postItem(world.stateDir, { by, now: Date.now(), project: world.stateDir, task: { subject }, for: { session: "ws02-owner", until: 0 } });
	const own = post("Review backup"), taken = post("Already taken");
	claimItem(world.stateDir, poolKey(taken.project).key, taken.id, { by: "holder", now: Date.now() }); post("Not mine", "session:else");
	const movePath = join(world.stateDir, "move.json");
	writeFileSync(movePath, JSON.stringify({ kind: "todo/move-v1", moveId: "move1", from: a.id, to: "pool", tasks: [{ id: 1, subject: "Move ws02" }] }));
	await a.fire("tool_result", { toolName: "todo", input: { action: "move", to: "pool" }, details: { movePath }, isError: false });
	for (const yes of [false, true]) {
		const count = a.dialogs.length, done = a.call("boss_wrap", { summary: "Handoff." });
		await until(() => a.dialogs.length > count || a.stopped, "asked or wrapped");
		assert.equal(a.stopped, false, "must not auto-approve");
		const dialog = a.dialogs[count]!, question = String(dialog.second);
		for (const fact of [own.id, "Review backup", "ws02-owner", "Move ws02", wt, bound]) assert.ok(question.includes(fact), fact);
		assert.doesNotMatch(question, /Already taken|Not mine|parser-wt-gone|not-for-display/);
		dialog.settle(yes); const result = await done;
		assert.equal((result.result.details as { wrapped: boolean }).wrapped, yes);
	}
	assert.ok(world.broker.delivered.some(d => d.message.includes("the boss agreeing: Handoff.")));
	await until(() => world.gone.has(a.id), "wrap shutdown finished");
});

test("after rotation the successor needs the boss for its predecessor's unclaimed post", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start(); const { a } = await mainRig();
	const file = join(world.stateDir, "date_old.jsonl"); mkdirSync(join(world.stateDir, "roles"), { recursive: true });
	writeFileSync(recordPath(world.stateDir, file), JSON.stringify({ file, role: "main", pane: "old:p", workspace: "wA", tab: "old:t", at: 1, handedOver: { to: a.id, rotated: true, at: 2 } }));
	const it = postItem(world.stateDir, { by: "session:old", now: Date.now(), project: world.stateDir, task: { subject: "ws02" } });
	auto(true, 1); const done = a.tool("boss_wrap", { summary: "Done." });
	await until(() => a.dialogs.length || a.stopped, "asked or auto-approved"); assert.ok(a.dialogs[0]); assert.ok(String(a.dialogs[0].second).includes(it.id));
	a.dialogs[0].settle(false); assert.deepEqual((await done).details, { wrapped: false });
});

test("without a terminal an unclaimed post sends the question through the tower, never a wrap milestone", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" });
	await a.start(); await a.promote(); auto(true, 1);
	const it = postItem(world.stateDir, { by: `session:${a.id}`, now: Date.now(), project: world.stateDir, task: { subject: "Check ws02" } });
	const result = await a.tool("boss_wrap", { summary: "Handoff." });
	assert.equal((result.details as { wrapped: boolean }).wrapped, false);
	const again = await a.tool("boss_wrap", { summary: "Another try." });
	assert.equal(world.broker.delivered.filter(d => d.to === "tower-wA" && d.message.includes("why=blocked")).length, 1);
	assert.match(textOf(again), /answer.*message.*(claim|drop).*reassign.*again/i);
	assert.ok(world.broker.delivered.some(d => d.to === "tower-wA" && d.message.includes("why=blocked") && d.message.includes(it.id) && d.message.includes("Check ws02")));
	assert.equal(a.stopped, false);
});

test("quitting a coordinator without boss_wrap leaves no wrap end", async () => {
	const { a } = await mainRig();
	await a.stop("quit");
	assert.equal(existsSync(wrapPath(world.stateDir, a.id)), false);
});

for (const during of [false, true]) test(`auto approves wrap ${during ? "during confirmation" : "without a UI"}`, async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: during });
	await a.start();
	await a.promote();
	if (!during) auto(true, 1);
	const done = a.tool("boss_wrap", { summary: "Done." });
	if (during) {
		await until(() => a.dialogs.length === 1, "confirm opened");
		auto(true, 1);
		a.dialogs[0]!.settle(false);
	}
	assert.match(textOf(await done), /Wrapped up/);
	assert.equal(a.dialogs.length, during ? 1 : 0);
	assert.ok(world.broker.delivered.some((d) => d.to === "tower-wA" && d.message.includes("auto mode approving: Done.")));
	assert.match(readFileSync(ledgerFile(world.stateDir, Date.now()), "utf8"), /"why":"auto-wrapped"/);
	await until(() => world.gone.has(a.id), "session shutdown finished");
});

test("A1: on an unattended device boss_wrap approves without a dialog (no boss sits at it); an open todo still refuses", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const unattended = { read: () => JSON.stringify({ unattended: true }), stat: () => ({ uid: 0, symlink: false }), writable: () => false };
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { link: { policy: unattended } } });
	await a.start();
	await a.promote();
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "open", status: "pending" }] } });
	await assert.rejects(a.tool("boss_wrap", { summary: "Done." }), /Not ready to wrap up: open todos #1/);
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "open", status: "completed" }] } });
	let done: Awaited<ReturnType<typeof a.tool>> | undefined;
	void a.tool("boss_wrap", { summary: "Done." }).then((r) => (done = r));
	await until(() => done !== undefined || a.dialogs.length > 0, "wrapped or asked");
	assert.equal(a.dialogs.length, 0, "no dialog on an unattended device");
	assert.match(textOf(done!), /Wrapped up/);
	assert.ok(world.broker.delivered.some((d) => d.to === "tower-wA" && d.message.includes("the unattended device approving: Done.")));
	await until(() => a.stopped, "session closed");
});

// A main a tower opened used to report done and wait for the tower's close (docs/specs/2026-12-23-car-settle.md): its wrap is the word and the close, and the session that asked for the work hears nothing.
test("a main a tower opened wraps with no dialog, tells the tower in a milestone that wakes no run, and tells the session that asked nothing; once the boss wrote in its pane, or a draft of his waits in its editor (F009), he is asked", async () => {
	for (const typed of [undefined, "sent", "draft"]) {
		await world.tower("tower-wA", "wA:t9", "wA:p9").start();
		const asker = world.agent({ id: "asker-1", pane: "wA:p3", tab: "wA:t3" });
		await asker.start();
		const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, env: { STRAW_BOSS_ROLE: "main" } });
		world.herdr.pane("wA:p1").tokens = { ...world.herdr.pane("wA:p1").tokens, sb_open_main: "1", sb_opened_by: "asker-1" };
		await a.start();
		await settle();
		if (typed === 'sent') {
			a.transcript.push({ type: 'message', message: { role: 'user', content: 'also look at the footer' } });
			await assert.rejects(a.tool('boss_wrap', { summary: 'Done.' }), /unanswered/);
			a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: 'Checked the footer.' } });
		}
		const editor = typed === 'draft' ? a.terminalEditor() : undefined;
		editor?.key('a', 'also look at the foo');
		const wrapped = a.tool("boss_wrap", { summary: "Shipped MP-3." });
		if (typed) { await until(() => a.dialogs.length === 1, "the boss is asked"); a.dialogs[0]!.settle(true); }
		if (editor) {
			assert.match(textOf(await wrapped), /did not close/);
			assert.equal(a.stopped, false); assert.equal(editor.read(), 'also look at the foo');
			await reset(); continue;
		}
		assert.match(textOf(await wrapped), /Wrapped up: the tower has your summary: your board line/);
		assert.equal(a.dialogs.length, typed ? 1 : 0);
		const told = world.broker.delivered.filter((d) => d.message.includes("wrapped up"));
		assert.deepEqual(told.map((d) => d.to), ["tower-wA"]);
		assert.match(told[0]!.message, / why=milestone wrapped=yes\]/);
		await until(() => a.stopped, "the session quit");
		await reset();
	}
});

test("F009 a draft begun while the milestone went keeps the pane open", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, env: { STRAW_BOSS_ROLE: "main" } }), { delivered } = world.broker, push = delivered.push.bind(delivered);
	world.herdr.pane("wA:p1").tokens = { ...world.herdr.pane("wA:p1").tokens, sb_open_main: "1", sb_opened_by: "asker-1" };
	await a.start();
	await settle();
	const editor = a.terminalEditor();
	delivered.push = (...all) => { if (all.some((d) => d.message.includes("wrapped up"))) editor.key("a", "also look at the foo"); return push(...all); };
	assert.match(textOf(await a.tool("boss_wrap", { summary: "Shipped MP-3." })), /^Milestone sent to the tower, but the session did not close: the boss is writing in this pane\./);
	await settle();
	assert.deepEqual([a.stopped, a.dialogs.length, editor.read()], [false, 0, "also look at the foo"]);
});

test("boss_wrap closes only its own pane: a sibling pane and the tab stay (boss 2026-11-27: Herdr closes a tab its last pane leaves)", async () => {
	const tower = world.tower("tower-wA", "wA:t9", "wA:p9");
	await tower.start();
	const r = await mainRig();
	world.herdr.addPane("wA:p5", "wA:t1", "shell"); // the boss's split beside the main
	const done = r.a.tool("boss_wrap", { summary: "Shipped MP-2." });
	await until(() => r.a.dialogs.length === 1, "the boss is asked");
	r.a.dialogs[0]!.settle(true);
	assert.match(textOf(await done), /Wrapped up/);
	await until(() => r.a.stopped, "the session quit");
	await until(() => world.herdr.commands("pane", "close").some((c) => c[2] === "wA:p1"), "its pane closed");
	await settle();
	assert.deepEqual(world.herdr.commands("tab", "close"), [], "no tab close");
	assert.deepEqual(world.herdr.commands("workspace", "close"), [], "no workspace close");
	assert.ok(world.herdr.panes.some((p) => p.pane_id === "wA:p5"), "the sibling pane stays");
	assert.ok(world.herdr.tabs.some((t) => t.tab_id === "wA:t1"), "the tab stays");
});

test("RV-F001: a message queued or a monitor started while the boss was asked: his yes closes nothing and sends nothing", async () => {
	const tower = world.tower("tower-wA", "wA:t9", "wA:p9");
	await tower.start();
	const r = await mainRig();
	r.a.pending = true;
	await assert.rejects(r.a.tool("boss_wrap", { summary: "Shipped MP-1." }), /Not ready to wrap up: messages wait in your queue: read them first/);
	r.a.pending = false;
	const first = r.a.tool("boss_wrap", { summary: "Shipped MP-1." });
	await until(() => r.a.dialogs.length === 1, "the boss is asked");
	r.a.pending = true; // an intercom request arrived meanwhile
	r.a.dialogs[0]!.settle(true);
	assert.match(textOf(await first), /The boss said yes, but while he was asked: messages wait in your queue: read them first\. Nothing closed and nothing was sent/);
	r.a.pending = false;
	const second = r.a.tool("boss_wrap", { summary: "Shipped MP-1." });
	await until(() => r.a.dialogs.length === 2, "asked again");
	r.a.emit("monitor:started", { monitorId: "7", command: "npm test" }); // a parallel call started one
	auto(true, 1);
	r.a.dialogs[1]!.settle(false);
	assert.match(textOf(await second), /while he was asked: a background monitor is running\. Nothing closed/);
	await settle();
	assert.equal(world.broker.delivered.filter((d) => d.to === "tower-wA").length, 0, "no milestone");
	assert.equal(r.a.stopped, false);
});

// 0.91.0 (boss 2026-11-25: 「收工規則也可以在提示收工的時候再給」): the wrap-up steps reach the main with the nudge and boss_wrap's own description and results; main.md's done line is 0.89.0's again.
test("main.md holds no wrap-up rule: the nudge carries every step, and boss_wrap's description says what it does", () => {
	const main = readFileSync(join(PROMPT_DIR, "main.md"), "utf8");
	assert.ok(!main.includes("daily memory entry")); // the receipt names boss_wrap; the wrap procedure stays in the nudge
	assert.ok(!main.includes("leave the board cleared."), "todo pool B4: the line goes with the todos and the session");
	for (const step of ["answer the intercom asks you owe", "remove the worktrees you made", "complete or delete every todo", "stop your monitors and loops", "write a daily memory entry if you have a memory tool", "call boss_wrap with a summary"]) assert.ok(NUDGE_TEXT.includes(step), step);
	assert.match(WRAP_DESCRIPTION, /auto mode approves/);
	assert.doesNotMatch(WRAP_DESCRIPTION, /show_doc/);
});

// A worker opened for a teammate's device (docs/specs/2026-11-26-ally-workers.md): idle 15 minutes with nothing running, one nudge to finish or send its final report, under auto mode too; never the coordinator's.
test("a worker main idle 15 minutes gets the worker nudge once per idle period, under auto mode too", async () => {
	const r = rig({ id: "main-1", pane: "wA:p1", tab: "wA:t1", env: { STRAW_BOSS_ROLE: "main" }, watches: () => [] });
	world.herdr.pane("wA:p1").tokens = { ...world.herdr.pane("wA:p1").tokens, sb_open_main: "1", sb_opened_by: "link:dev123", sb_open_duty: "worker" };
	await r.a.start();
	await until(() => world.herdr.pane("wA:p1").tokens.sb_duty === "worker", "the claim made it a worker");
	auto(true, 1);
	r.advance(WORKER_IDLE_MS - 60_000);
	await r.look();
	assert.equal(r.nudges().length, 0, "not before 15 minutes");
	r.advance(60_000);
	await r.look();
	assert.deepEqual(r.nudges().map((m) => m.content), [WORKER_NUDGE]);
	r.advance(IDLE_MS);
	await r.look();
	assert.equal(r.nudges().length, 1, "once per idle period, and never the coordinator's");
});

test("recheck-3: boss_wrap never names the main by pi-intercom's subagent-chat id", async () => {
	const r = await mainRig();
	(r.a as unknown as { name: string }).name = "subagent-chat-01a232a3-b2b4-7728";
	const first = r.a.tool("boss_wrap", { summary: "Shipped." });
	await until(() => r.a.dialogs.length === 1, "the boss is asked");
	assert.doesNotMatch(r.a.dialogs[0]!.title, /subagent-chat/);
	r.a.dialogs[0]!.settle(false);
	await first;
});

// boss_wrap and pi-todo-ledger (its CONTRACT.md, "Event `todo:phase`" and "Branch state and cleanup"): the open todos' completion read afresh, and the merged branches' cleanup lines, listed and never run.
test("boss_wrap names what each open todo lacks, by the ledger's todo:phase read afresh, and lists the cleanup lines of merged branches without running them", async () => {
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const unattended = { read: () => JSON.stringify({ unattended: true }), stat: () => ({ uid: 0, symlink: false }), writable: () => false };
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { link: { policy: unattended } } });
	await a.start();
	await a.promote();
	const asked: Record<string, unknown>[] = [];
	const reports: Record<string, unknown> = {
		t_aaaaaaaaaa: { phase: "armed", bound: true, completable: false, missing: { commands: ["npm test"], red: ["npm run test:one -- tests/x.test.ts"], verdicts: [{ index: 0, kind: "review", text: "fresh reviewer" }] }, reason: "#1 …" },
		t_bbbbbbbbbb: { phase: "shown", bound: true, completable: true, missing: { commands: [], red: [], verdicts: [] } },
		t_cccccccccc: { phase: "none", bound: true, completable: false, missing: { commands: [], red: [], verdicts: [] }, reason: "no check on a branch with commits of its own" },
	};
	const cleanup = ["git -C '/r/app/.git' worktree remove '/w/feat-a'", "git -C '/r/app/.git' branch -d 'feat/a'"];
	a.bus.set("todo:phase", [(req) => { const r = req as { session: string; items: string[]; fresh?: boolean; out?: unknown }; asked.push({ ...r }); r.out = Promise.resolve({ items: Object.fromEntries(r.items.map((u) => [u, reports[u]])) }); }]);
	a.bus.set("todo:branches", [(req) => { const r = req as { session: string; fresh?: boolean; out?: unknown }; asked.push({ ...r }); r.out = Promise.resolve({ branches: [
		{ session: r.session, id: 4, subject: "done", status: "completed", repo: "/r/app/.git", ref: "feat/a", worktree: "/w/feat-a", state: "merged", head: "5f0c2a9", cleanup },
		{ session: r.session, id: 1, subject: "open", status: "pending", repo: "/r/app/.git", ref: "feat/b", state: "unpushed", head: "1234567", cleanup: [] },
	] }); }]);
	const tasks = [{ id: 1, uid: "t_aaaaaaaaaa", subject: "a", status: "in_progress" }, { id: 2, uid: "t_bbbbbbbbbb", subject: "b", status: "pending" }, { id: 3, uid: "t_cccccccccc", subject: "c", status: "pending" }, { id: 4, uid: "t_dddddddddd", subject: "d", status: "completed" }];
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 5, tasks } });
	const refused = await a.tool("boss_wrap", { summary: "Done." }).then(() => "", (e: Error) => e.message);
	assert.match(refused, /^Not ready to wrap up: open todos #1, #2, #3: complete or delete each \(a task you reported blocked to its owner: delete it\); the ledger now: #1 lacks a green run of `npm test` on the head; a failing run first of `npm run test:one -- tests\/x\.test\.ts`; a review verdict \(fresh reviewer\) \| #2 completable now \| #3 not completable: no check on a branch with commits of its own\./);
	assert.ok(refused.includes(`\nMerged branches of your todos, to clean up yourself (sb runs none of these; git refuses what is not merged):\n${cleanup.join("\n")}\nKept (not merged, a todo still open, or unread): feat/b (#1, unpushed).`), refused);
	assert.deepEqual(asked.map((r) => [r.session, r.fresh, r.items]), [["main-1", true, ["t_aaaaaaaaaa", "t_bbbbbbbbbb", "t_cccccccccc"]], ["main-1", true, undefined]], "the open todos' uids, and every bound todo's branch, read afresh");
	a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 5, tasks: tasks.map((t) => ({ ...t, status: "completed" })) } });
	let done: Awaited<ReturnType<typeof a.tool>> | undefined;
	void a.tool("boss_wrap", { summary: "Done." }).then((r) => (done = r));
	await until(() => done !== undefined, "wrapped");
	assert.match(textOf(done!), /Wrapped up[\s\S]*end your turn now\.\nMerged branches of your todos[\s\S]*branch -d 'feat\/a'/);
	await until(() => a.stopped, "session closed");
});

test("a failed reset reports its error but leaves the next test a fresh world", async () => {
	const { a } = await mainRig();
	const failed = new Error("service failed to stop");
	world.stoppers.push(async () => { throw failed; });
	await assert.rejects(reset(), failed);
	assert.equal(world.gone.has(a.id), false, "the next main has the same id but no previous role");
	assert.equal(world.herdr.panes.length, 0);
});

test("boss_wrap without a ledger answering says what it said before", async () => {
	const r = await mainRig();
	r.a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, uid: "t_aaaaaaaaaa", subject: "open", status: "pending" }] } });
	await assert.rejects(r.a.tool("boss_wrap", { summary: "Done." }), (e: Error) => e.message === "Not ready to wrap up: open todos #1: complete or delete each (a task you reported blocked to its owner: delete it).");
});

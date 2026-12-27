import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { handovers } from "../src/peertargets.ts";
import { lineEntries } from "../src/boardline.ts";
import { createRotationClose, ROT_CAP_MS } from "../src/rotclose.ts";
import { ENTRY, type PendingHandoff } from "../src/state.ts";
import { loadRecord, recordPath } from '../src/roles.ts';
import { active, adopted, manual, monitor, transferId, type Query } from './transfer-world.ts';
import { heirOf, readCarry } from '../src/carry.ts';
import { capDir, readCaps } from '../src/capacity.ts';
import { type Agent, settle, until, World } from "./fakes.ts";

// A main that handed over closes itself (docs/specs/2026-11-26-rotation-close.md; the boss's request relayed by the old skald main, 2026-11-26): once its successor's own extension says it took over and nothing of
// the old main runs, sb clears its board and closes it and its pane, under auto mode too; a running subagent holds the close, and its result goes to the successor; after 6 hours the tower hears it, once.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const NEW = { tab: "wA:t100", pane: "wA:p101", main: "opened-wA-p101" }; // a valid capacity file id

/** Alpha with a tower and the boss's standing main, whose minute look and clock the test drives. */
async function town() {
	world.autoMains({}, () => NEW.main);
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	let off = 0;
	const looks: (() => Promise<void>)[] = [];
	// The sb server's watch list answers (none): one that does not answer holds the close (RV6-F001).
	const ask = async (r: Record<string, unknown>) => (r.cmd === "watch-list" ? { ok: true, watches: [] } : { ok: false, error: "not in this test" });
	const m = world.agent({ id: "main-1", name: "box watch", pane: "wA:p1", tab: "wA:t1", deps: { now: () => Date.now() + off, idleLook: (fn) => (looks.push(fn), () => {}), ask } });
	m.file = join(mkdtempSync(join(tmpdir(), "psb-rot-s-")), "2026-11-26T00-00-00-000Z_main-1.jsonl");
	await Promise.all(world.agents.map((a) => a.start()));
	await m.promote();
	await m.tool("boss_duty", { duty: "standing", reason: "it minds the box" });
	const handoff = join(mkdtempSync(join(tmpdir(), "psb-rot-h-")), "handoff-box-watch.md");
	writeFileSync(handoff, "# Handoff\n- goal: mind the box\n");
	return { tower, m, handoff, advance: (ms: number) => void (off += ms), look: async () => (await looks.at(-1)!(), await settle()) };
}
const successorOf = () => world.agents.find((a) => a.id === NEW.main)!;
/** The successor's own send to the old main by intercom, as pi reports the tool's result. */
const tellOld = async (successor: Agent, to = "main-1", isError = false) => (await successor.fire("tool_result", { toolName: "intercom", toolCallId: "c", input: { action: "send", to, message: "took over" }, content: [], isError }), await world.quiet());
const took = (m: Agent) => m.entries.some((e) => e.customType === ENTRY && typeof (e.data as { successor?: { took?: number } }).successor?.took === "number");
const closing = () => world.herdr.calls.some((c) => c[1] === "report-metadata" && c[2] === "wA:p1" && c.includes("sb_closing=1"));
const closed = (m: Agent) => m.stopped && world.herdr.calls.some((c) => c[0] === "pane" && c[1] === "close" && c[2] === "wA:p1");
const auto = (on: boolean, rev: number) => writeFileSync(join(world.stateDir, AUTO_FILE), `${JSON.stringify(seal({ v: 1, rev, on, ...(on ? { since: "2026-11-26T00:00:00Z" } : {}), by: { via: "pi", name: "test" } }))}\n`);

for (const mode of ['running', 'failed later', 'Esc', 'two before', 'two after', 'picture'] as const) test(`CH4-F002/F003: handover owes only settled failed requests: ${mode}`, async () => {
	const { m, handoff, look } = await town();
	const user = (id: string, content: unknown) => ({ type: 'message', id, message: { role: 'user', content } });
	const bot = (stopReason: string) => ({ type: 'message', message: { role: 'assistant', stopReason } });
	const mail = () => world.broker.delivered.filter(d => d.to === NEW.main).map(d => d.message).join('\n');
	const two = () => m.transcript.push(user('a', 'Header.  '), bot('error'), user('b', '  Also\nthe footer.'), bot('error'));
	if (mode === 'two before') two();
	if (mode === 'picture') m.transcript.push(user('image', [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }]), bot('error'));
	if (mode === 'Esc') m.transcript.push(user('esc', 'Delete the branches.'), bot('aborted'));
	if (mode === 'running' || mode === 'failed later') {
		await m.fire('agent_start'); m.transcript.push(user('run', 'Merge then hand over.'), bot('toolUse'));
	}
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	assert.doesNotMatch(mail(), /Merge then hand over|Delete the branches/);
	if (mode === 'running' || mode === 'failed later') {
		m.transcript.push(bot(mode === 'running' ? 'stop' : 'error')); await m.fire('agent_settled');
	}
	await tellOld(successorOf());
	if (mode === 'two after') two();
	await look(); await look();
	if (mode === 'picture') {
		assert.equal(closing(), false); assert.ok(m.notices.some(n => /no text|without text/.test(n.text))); return;
	}
	await until(() => m.stopped, 'retirement');
	if (mode.startsWith('two')) {
		assert.match(mail(), /Header\.  [\s\S]*  Also\nthe footer\./);
		assert.equal(mail().match(/Header\.|the footer\./g)?.length, 2);
	}
	assert.equal(mail().split('Merge then hand over.').length, mode === 'failed later' ? 2 : 1);
});

for (const mode of ['Esc during retry', 'failed without a final message', 'picture then words', 'late picture then words']) test(`CH4-F003: ${mode}`, async () => {
	const { m, handoff, look } = await town();
	const words = 'Also the footer.';
	const picture = () => m.transcript.push({ type: 'message', id: 'picture', message: { role: 'user', content: [{ type: 'image', data: 'AAAA' }] } }, { type: 'message', message: { role: 'assistant', stopReason: 'error' } });
	const failed = async () => {
		await m.fire('agent_start');
		m.transcript.push({ type: 'message', id: 'words', message: { role: 'user', content: words } });
		if (!mode.includes('without')) m.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'error' } });
		if (mode.startsWith('Esc')) await m.fire('agent_start');
		await m.fire('agent_settled', { aborted: mode.startsWith('Esc') });
	};
	if (mode === 'picture then words') picture();
	if (!mode.startsWith('late')) await failed();
	await m.tool('boss_handover', { handoff, reason: 'rotate' }); await tellOld(successorOf());
	if (mode.startsWith('late')) { picture(); await failed(); }
	await look(); await look();
	const delivered = world.broker.delivered.filter(d => d.to === NEW.main).map(d => d.message).join('\n');
	assert.equal(delivered.split(words).length, mode.startsWith('Esc') ? 1 : 2);
	if (mode.includes('picture')) assert.equal(closing(), false);
	else await until(() => m.stopped, 'answered or cancelled');
});

test('CH5-F004: a failed request finished in the turn that hands over is not passed on', async () => {
	const { m, handoff, look } = await town();
	const user = (id: string, content: string) => ({ type: 'message', id, message: { role: 'user', content } }), bot = (stopReason: string) => ({ type: 'message', message: { role: 'assistant', stopReason } });
	m.transcript.push(user('a', 'Merge and deploy.'), bot('error'));
	await m.fire('agent_start'); m.transcript.push(user('b', 'Go on, then hand over.'), bot('toolUse'));
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	m.transcript.push(bot('stop')); await m.fire('agent_settled'); await tellOld(successorOf());
	await look(); await look(); await until(() => m.stopped, 'retirement');
	assert.doesNotMatch(world.broker.delivered.filter(d => d.to === NEW.main).map(d => d.message).join('\n') + JSON.stringify(world.herdr.calls), /Merge and deploy/);
});

for (const when of ['before', 'after']) test(`CH3-F007: an unanswered message ${when} takeover goes to the successor verbatim once`, async () => {
	const { m, handoff, look } = await town(), text = 'Wait!  Please fix\n  the footer too.  ';
	const wrote = () => m.transcript.push({ type: 'message', message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text }] } }, { type: 'message', message: { role: 'assistant', stopReason: 'error' } });
	if (when === 'before') wrote();
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	await tellOld(successorOf());
	if (when === 'after') wrote();
	await look(); await look(); await until(() => m.stopped, 'old main retires');
	const mail = world.broker.delivered.filter(d => d.to === NEW.main).map(d => d.message);
	assert.equal(mail.join('').split(text).length, 2); assert.ok(mail[when === 'before' ? 0 : 1]!.includes(text));
});

test('an uncertain receipt for a late message neither repeats his words nor lets the old main quit', async () => {
	const { m, handoff, look } = await town();
	await m.tool('boss_handover', { handoff, reason: 'rotate' }); await tellOld(successorOf());
	m.transcript.push({ type: 'message', id: 'late', message: { role: 'user', content: 'Also fix the header.' } }, { type: 'message', message: { role: 'assistant', stopReason: 'error' } });
	let attempts = 0;
	world.broker.outbox = (from, r) => {
		attempts++;
		from.emit('intercom:outbox-result', { version: 1, requestId: r.requestId, status: 'failed', detail: 'Send timeout' });
	};
	await look(); await m.fire('session_start', { reason: 'reload' }); await look();
	assert.equal(attempts, 1); assert.equal(closing(), false);
});

test("the successor's own send to the old main is its takeover: the idle old main closes itself and its pane, under auto mode too", async () => {
	const { m, handoff, look } = await town();
	auto(true, 1);
	await m.tool("boss_handover", { handoff, reason: "rotate" });
	const successor = successorOf();
	assert.equal(successor.entries.some((e) => e.customType === ENTRY && (e.data as { handoverFrom?: string }).handoverFrom === "main-1"), true, "the successor knows whom it took over from");
	await look();
	assert.equal(m.stopped, false, "no confirmation, no close");
	await tellOld(successor, "someone-else");
	await tellOld(successor, "main-1", true);
	await successor.fire("tool_result", { toolName: "intercom", toolCallId: "c", input: { action: "ask", to: "main-1", message: "where is the train record?" }, content: [], isError: false });
	await world.quiet();
	assert.equal(took(m), false, "a send to another session, one that failed, or an ask (a question before the takeover; RV6-F004) is no takeover");
	m.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, subject: "minding the box", status: "in_progress" }], nextId: 2 } });
	await m.fire("turn_end");
	assert.equal(lineEntries(join(world.stateDir, "board")).some((e) => e.session === "main-1"), false, "a main that handed over has no line: its successor's carries the list (G4)");
	const { readHolds, setHold } = await import("../src/link/holds.ts"), linkDir = join(world.stateDir, "link");
	setHold(linkDir, Date.now(), { team: "0f".repeat(16), device: "a".repeat(26), session: "main-1", since: 5 });
	await tellOld(successor);
	assert.equal(took(m), true);
	assert.deepEqual(readHolds(linkDir, Date.now()).holds.map((h) => [h.session, h.since]), [[successor.id, 5]], "the boxes it held are the successor's (docs/specs/2026-11-26-device-hold.md)");
	assert.equal(successor.entries.some((e) => e.customType === ENTRY && (e.data as { handoverFrom?: unknown }).handoverFrom === null), true, "told once: the successor forgets it");
	await look();
	await until(() => closed(m), "the old main quit and its pane closed");
	assert.equal(lineEntries(join(world.stateDir, "board")).some((e) => e.session === "main-1"), false, "no line after its close");
	assert.equal(successor.stopped, false, "the successor runs on");
	assert.equal(handovers(world.stateDir).get(m.id), successor.id, "cars and pool posts still find their successor after the old main closes");
});

function receive(answer: (q: Query) => unknown) {
	const start = world.herdr.onAgentStart!;
	world.herdr.onAgentStart = (pane, args) => { const out = start(pane, args); monitor(successorOf(), answer); return out; };
}
const roleMark = (m: Agent) => loadRecord(recordPath(world.stateDir, m.file!))?.handedOver;

test('handover: only the live heir claims, before the role mark; tower and automatic close check the durable receipt again', async () => {
	const { m, handoff, tower, look } = await town();
	m.entries.push({ customType: 'todo/v1', data: manual });
	let claimed = false, valid = true, early = false;
	const calls: Query[] = [];
	monitor(m, q => {
		calls.push({ ...q });
		if (q.op === 'probe') return { ok: true, active: !claimed };
		if (q.op === 'receipt') { if (!claimed || !valid) return { ok: false, unresolved: ['receipt unavailable'] }; }
		return adopted;
	});
	receive(q => { early ||= !!roleMark(m); calls.push({ ...q }); claimed = true; return adopted; });
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	assert.equal(early, false);
	assert.deepEqual(calls.filter(q => q.op !== 'probe').slice(0, 3).map(q => [q.op, q.mode, q.from, q.to, q.transferId]), [
		['prepare', 'handover', m.id, NEW.main, undefined], ['claim', 'handover', m.id, NEW.main, undefined], ['receipt', 'handover', m.id, NEW.main, transferId],
	]);
	assert.equal(roleMark(m)?.to, NEW.main);
	const next = successorOf(), first = world.broker.delivered.find(d => d.to === next.id)!.message;
	assert.match(first, /manual.*#1/i);
	assert.doesNotMatch(first, /recreate|re-arm.*monitors/i);
	assert.equal(readCarry(world.stateDir, next.id)?.from, m.id);
	next.entries.push({ customType: 'todo/v1', data: manual });
	await next.fire('turn_end');
	const cap = readCaps(capDir(join(world.stateDir, 'board')), Date.now(), true).find(c => c.session === next.id);
	assert.deepEqual(cap?.waits?.map(w => w.id), [2], 'only explicit sb links, not prose or monitor waits');
	await tellOld(next);
	assert.equal(took(m), true);
	valid = false;
	world.herdr.pane(m.pane).agent_status = 'idle';
	await assert.rejects(tower.tool('boss_close_main', { main: m.id }), /receipt/i);
	await look();
	assert.equal(closing(), false);
	valid = true;
	await next.stop();
	await look();
	assert.equal(closing(), false, 'a dead successor cannot retire the old main');
});

for (const fail of ['send', 'no claim', 'wrong receipt', 'late ack', 'dead successor'] as const) test(`handover: ${fail} cannot retire or tell the tower to close`, async () => {
	const { m, handoff, advance, look } = await town();
	m.entries.push({ customType: 'todo/v1', data: manual });
	let claimed = false;
	const calls = monitor(m, q => {
		if (q.op === 'probe') return active;
		if (q.op === 'receipt') return claimed ? fail === 'wrong receipt' ? { ok: true, transferId: '354e8f04-84f2-4af2-b1f7-3b256156cc64' } : adopted : { ok: false };
		if (q.op === 'abort') return { ok: !claimed };
		return adopted;
	});
	if (fail === 'send') world.broker.failing.add(NEW.main);
	receive(() => {
		if (fail === 'no claim') return { ok: true };
		if (fail === 'late ack') advance(60_000);
		if (fail === 'dead successor') world.herdr.panes = world.herdr.panes.filter(p => p.pane_id !== NEW.pane);
		claimed = true;
		return adopted;
	});
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /unresolved|did not take/i);
	assert.equal(roleMark(m), undefined);
	assert.equal(world.broker.delivered.some(d => d.to === 'tower-wA' && /handed-to/.test(d.message)), false);
	if (!claimed) {
		assert.deepEqual(calls.filter(q => q.op === 'abort').map(q => q.transferId), [transferId]);
		assert.equal(heirOf(world.stateDir, m.id), undefined);
		if (fail === 'no claim') assert.equal(readCarry(world.stateDir, NEW.main)?.from, m.id, 'the live recipient still owes its import');
		else assert.equal(readCarry(world.stateDir, NEW.main), undefined);
	}
	if (fail !== 'send' && fail !== 'dead successor') await tellOld(successorOf());
	await look();
	assert.equal(closing(), false);
	assert.equal(took(m), false);
	assert.equal(m.stopped, false);
});

test('handover: a duplicate acknowledgement cannot claim a second time or send a second handover notice', async () => {
	const { m, handoff, look } = await town();
	m.emit('monitor:started', { monitorId: '1', command: 'transferred' });
	const calls = monitor(m, q => q.op === 'probe' ? active : adopted);
	receive(() => adopted);
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	const frame = world.broker.published.find(p => (p.payload as { type: string }).type === 'take-handoff-result')!;
	m.regs.get(frame.ns)!.onEvent({ type: 'message', fromSessionId: frame.from, payload: frame.payload });
	assert.equal(calls.filter(q => q.op === 'receipt').length, 1);
	assert.equal(world.broker.delivered.filter(d => d.to === 'tower-wA' && /handed-to/.test(d.message)).length, 1);
	await tellOld(successorOf());
	await look();
	await until(() => closed(m), 'a transferred monitor is not work the old main must stop');
});

test('handover: a lost control reply after adoption leaves both sessions and recovery data; a late frame never commits it', async () => {
	const { m, handoff, look } = await town();
	let claimed = 0;
	monitor(m, q => q.op === 'probe' ? active : q.op === 'abort' ? { ok: false } : adopted);
	receive(() => { claimed++; return adopted; });
	world.broker.hold = (sender, message) => sender === NEW.main && (message as { type: string }).type === 'take-handoff-result';
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /unresolved.*MonitorList.*LoopList/i);
	world.broker.release();
	await tellOld(successorOf());
	await look();
	assert.equal(claimed, 1);
	assert.equal(roleMark(m), undefined);
	assert.equal(took(m), false);
	assert.equal(closing(), false);
	assert.equal(world.herdr.closed.includes(NEW.pane), false);
	assert.ok(m.entries.some(e => e.customType === ENTRY && (e.data as { pendingTransfer?: { transferId: string } }).pendingTransfer?.transferId === transferId));
	await m.tool('boss_handover', { handoff, reason: 'recover' });
	assert.equal(roleMark(m)?.to, NEW.main, 'only an explicit fresh exchange can confirm adoption');
	assert.equal(world.herdr.commands('tab', 'create').length, 1, 'no new tab');
	assert.equal(world.broker.delivered.filter(d => d.to === NEW.main && /opened this tab/.test(d.message)).length, 1, 'no second prompt');
});

test('handover: a lost delivery reply with no offer cannot open a second live successor', async () => {
	const { m, handoff } = await town();
	world.broker.hold = (_, message) => (message as { type: string }).type === 'take-handoff-result';
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /unresolved.*opened-wA-p101/i);
	world.broker.release();
	assert.equal(roleMark(m), undefined);
	await m.tool('boss_handover', { handoff, reason: 'retry' });
	assert.equal(world.herdr.commands('tab', 'create').length, 1);
	assert.equal(roleMark(m)?.to, NEW.main);
});

const pendingOf = (a: Agent) => (a.entries.findLast(e => e.customType === ENTRY && 'pendingTransfer' in (e.data as object))?.data as { pendingTransfer: PendingHandoff | null } | undefined)?.pendingTransfer;
const retry = (a: Agent, handoff: string) => a.tool('boss_handover', { handoff, reason: 'recover' });
async function resume(m: Agent, pendingTransfer: PendingHandoff, answer: (q: Query) => unknown, id = m.id, file = m.file) {
	await m.stop();
	const again = world.agent({ id, name: m.name, pane: m.pane, entries: [{ customType: ENTRY, data: { pendingTransfer } }] });
	again.file = file;
	const calls = monitor(again, answer);
	await again.start();
	await again.fire('resources_discover', { reason: 'startup' });
	await again.promote();
	return { again, calls };
}

test('handover: a refused transfer is cancelled only when both intercom and Herdr confirm the successor is gone', async () => {
	const { m, handoff } = await town();
	monitor(m, q => q.op === 'probe' ? active : q.op === 'receipt' ? { ok: false } : adopted);
	receive(() => ({ ok: false, unresolved: ['destination occupied'] }));
	await assert.rejects(retry(m, handoff), /destination occupied/);
	assert.equal(pendingOf(m)?.delivered, true);
	const next = successorOf();
	await next.stop();
	await world.quiet();
	const blocked = async () => {
		await assert.rejects(retry(m, handoff), /unresolved/i);
		assert.equal(pendingOf(m)?.to, NEW.main);
	};
	await blocked(); // intercom lost the session but the pane still exists
	world.herdr.panes = world.herdr.panes.filter(p => p.pane_id !== NEW.pane);
	world.broker.sessions.set(NEW.main, next);
	await blocked(); // intercom still lists the session, even if not placed
	world.broker.sessions.delete(NEW.main);
	world.herdr.pane('wA:p7').agent_session = { value: `/tmp/moved_${NEW.main}.jsonl` };
	await blocked(); // the successor's file now appears in another pane
	delete world.herdr.pane('wA:p7').agent_session;
	world.herdr.failPanes = true;
	await blocked();
	world.herdr.failPanes = false;
	world.broker.listErrors.push('broker timed out');
	await blocked();
	world.broker.connected = false;
	await blocked();
	world.broker.connected = true;
	await assert.rejects(retry(m, handoff), /cancelled.*no (new )?(tab|successor)/i);
	assert.equal(pendingOf(m), null);
	assert.equal(roleMark(m), undefined);
	assert.equal(world.herdr.commands('tab', 'create').length, 1);
	assert.equal(world.broker.delivered.filter(d => d.to === NEW.main).length, 1);
	assert.equal(world.broker.delivered.some(d => /handed-to/.test(d.message)), false);
	assert.deepEqual((await m.tool('boss_rotate', { reason: 'prepare' })).details, { prepared: true });
});

test('handover: live retries preserve the todo carry, use the original successor and never replay the handoff', async () => {
	const { m, handoff, advance } = await town();
	m.entries.push({ customType: 'todo/v1', data: manual });
	let claimed = false;
	monitor(m, q => q.op === 'probe' ? active : q.op === 'receipt' && !claimed ? { ok: false } : adopted);
	receive(() => claimed ? adopted : { ok: false, unresolved: ['busy'] });
	await assert.rejects(retry(m, handoff), /busy/);
	advance(10);
	await assert.rejects(retry(m, handoff), /busy/);
	const carry = readCarry(world.stateDir, NEW.main);
	assert.equal(carry?.from, m.id);
	advance(10);
	claimed = true;
	await retry(m, handoff);
	assert.deepEqual(readCarry(world.stateDir, NEW.main), carry);
	assert.equal(roleMark(m)?.to, NEW.main);
	assert.equal(world.herdr.commands('tab', 'create').length, 1);
	assert.equal(world.broker.delivered.filter(d => d.to === NEW.main).length, 1);
});

test('handover: exact source restart after prepare restores monitoring even when delivery is uncertain', async () => {
	const { m, handoff } = await town();
	const pending = { from: m.id, to: NEW.main, tab: NEW.tab, pane: NEW.pane, through: 0, handoff, transferId, delivered: false, todos: { written: false, path: null, count: 0, reason: 'no tasks remain' } } as const;
	let frozen = true;
	const { again, calls } = await resume(m, pending, q => {
		if (q.op === 'probe') return { ...active, ...(frozen && { transferId }) };
		if (q.op === 'abort' && q.transferId === transferId && q.to === NEW.main) frozen = false;
		return adopted;
	});
	assert.equal(frozen, false, 'the original monitor runtime can resume without a tool call');
	assert.deepEqual(calls.filter(q => q.op === 'abort').map(q => [q.from, q.to, q.transferId]), [[m.id, NEW.main, transferId]]);
	assert.match(again.notices.map(n => n.text).join(' '), /delivery is uncertain.*boss_handover/i);
	await assert.rejects(retry(again, handoff), /cancelled/i);
	assert.equal(pendingOf(again), null);
	assert.equal(world.herdr.commands('tab', 'create').length, 0);
	assert.equal(world.broker.published.some(p => (p.payload as { type: string }).type === 'take-handoff'), false);
});

test('handover: the prepare intent survives a crash before the id is saved; neither a fork nor a different file may reclaim it', async () => {
	const { m, handoff } = await town();
	let intent: PendingHandoff | undefined;
	monitor(m, q => {
		if (q.op === 'prepare') intent = pendingOf(m) ?? undefined;
		return q.op === 'probe' ? active : adopted;
	});
	world.broker.failing.add(NEW.main);
	await assert.rejects(retry(m, handoff));
	assert.equal(intent?.to, NEW.main, 'the source names the exact destination before prepare');
	for (const [id, file] of [['other', m.file], [m.id, `/tmp/copy_${m.id}.jsonl`], [m.id, m.file]] as const) {
		const { again, calls } = await resume(m, intent!, q => q.op === 'probe' ? { ...active, transferId } : adopted, id, file);
		const original = id === m.id && file === m.file;
		assert.deepEqual(calls.filter(q => q.op === 'abort').map(q => [q.to, q.transferId]), original ? [[NEW.main, transferId]] : []);
		if (!original) {
			await assert.rejects(retry(again, handoff), /unresolved/i);
			assert.equal(pendingOf(again)?.to, NEW.main);
			assert.equal(calls.filter(q => q.op === 'abort').length, 0);
		}
		await again.stop();
	}
});

for (const claimed of [true, false]) test(`handover: ${claimed ? 'a durable claim' : 'an unverifiable abort'} cannot be cleared after restart, even with the successor gone`, async () => {
	const { m, handoff } = await town();
	const pending = { from: m.id, to: NEW.main, tab: NEW.tab, pane: NEW.pane, through: 0, handoff, transferId, delivered: true, todos: { written: false, path: null, count: 0, reason: 'no tasks remain' } } as const;
	const { again, calls } = await resume(m, pending, q => {
		if (q.op === 'probe') return { ...active, transferId };
		if (q.op === 'receipt' && claimed) return adopted;
		if (q.op === 'abort' && !claimed) return { ok: true, transferId: '354e8f04-84f2-4af2-b1f7-3b256156cc64' };
		return { ok: false };
	});
	assert.ok(calls.some(q => q.op === 'receipt' && q.to === NEW.main && q.transferId === transferId));
	await assert.rejects(retry(again, handoff), /unresolved/i);
	assert.equal(pendingOf(again)?.transferId, transferId);
	await again.command('close');
	await world.quiet();
	assert.equal(again.stopped, false);
	assert.equal(roleMark(again), undefined);
	assert.equal(world.herdr.commands('tab', 'create').length, 0);
});

test('handover: an idle legacy monitor installation does not prevent handoff or retirement', async () => {
	const { m, handoff, look } = await town();
	m.tools.set('LoopCreate', { ...m.tools.get('boss_handover')!, name: 'LoopCreate' });
	await m.tool('boss_handover', { handoff, reason: 'rotate' });
	await tellOld(successorOf());
	await look();
	await until(() => closed(m), 'the original closes');
});

test('handover: new work after an empty probe cannot bypass custody', async () => {
	const { m, handoff } = await town();
	let running = false;
	monitor(m, () => ({ ok: true, active: running }));
	world.broker.hold = (_, message) => {
		if ((message as { type: string }).type === 'take-handoff') running = true;
		return false;
	};
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /work started during handover/i);
	assert.equal(roleMark(m), undefined);
	assert.equal(m.stopped, false);
});

test('handover: a legacy monitor without custody support, or an unsafe probe, keeps the original', async () => {
	const { m, handoff } = await town();
	m.emit('monitor:started', { monitorId: '1', command: 'secret command' });
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /monitor/i);
	monitor(m, () => ({ ok: false, unresolved: ['loop #2', 'monitor #1'] }));
	await assert.rejects(m.tool('boss_handover', { handoff, reason: 'rotate' }), /loop #2.*monitor #1/);
	assert.equal(world.herdr.commands('tab', 'create').length, 0);
});

test("the successor's call_peer to its caller, the old main, is its takeover too; a call_peer ask, or one to another session, is not", async () => {
	const { m, handoff } = await town();
	await m.tool("boss_handover", { handoff, reason: "rotate" });
	const successor = successorOf();
	const sent = (await successor.tool("call_peer", { to: "caller", message: "took over" })) as { content: unknown[]; details: { id: string } };
	assert.equal(sent.details.id, "main-1", "the caller of a successor is the main that handed over");
	const result = async (input: Record<string, unknown>, details: unknown) => (await successor.fire("tool_result", { toolName: "call_peer", toolCallId: "c", input, content: [], details, isError: false }), await world.quiet());
	await result({ to: "caller", ask: true, message: "where?" }, sent.details);
	await result({ to: "sender", message: "x" }, { id: "someone-else" });
	assert.equal(took(m), false);
	await result({ to: "caller", message: "took over" }, sent.details);
	assert.equal(took(m), true);
});

test("a running subagent holds the close; its result goes to the successor quoted as the child's; the close follows once nothing runs", async () => {
	const { m, handoff, look } = await town();
	await m.tool("boss_handover", { handoff, reason: "rotate" });
	// A subagent that works: pi-herdr-agents' activity file under the old main's session artifacts, and a pane running the child.
	const dir = mkdtempSync(join(tmpdir(), "psb-rot-k-")), art = join(dir, "artifacts", "main1", "subagent-activity");
	mkdirSync(art, { recursive: true });
	writeFileSync(join(art, "kid1.json"), JSON.stringify({ phase: "working" }));
	world.herdr.pane("wA:p1").agent_session = { value: join(dir, "main_main1.jsonl") };
	world.herdr.addTab("wA:t55", "kid", "wA:p55");
	Object.assign(world.herdr.pane("wA:p55"), { agent: "pi", agent_session: { value: join(dir, "kid_kid1.jsonl") }, agent_status: "working" });
	await tellOld(successorOf());
	await look();
	assert.equal(m.stopped, false, "a subagent runs");
	world.herdr.failPanes = true; // RV6-F001: a pane list that fails says nothing of the subagent: no close
	await look();
	await world.quiet();
	assert.equal(closing(), false, "a failed read is no proof that nothing runs");
	world.herdr.failPanes = false;
	world.broker.delivered.length = 0;
	await m.fire("message_end", { message: { role: "custom", customType: "subagent_result", content: [{ type: "text", text: "kid1: MP-5666 car ready on agent/mp-5666" }], display: true } });
	await world.quiet();
	const forwarded = world.broker.delivered.filter((d) => d.to === NEW.main);
	assert.equal(forwarded.length, 1);
	for(const text of ['first watch line','second watch line'])await m.fire('message_end',{message:{role:'custom',customType:'straw-boss-watch',content:text}});
	await world.quiet();assert.deepEqual(world.broker.delivered.filter(d=>d.to===NEW.main&&d.message.includes('watch line')).map(d=>d.message.split('«').at(-1)),['first watch line»','second watch line»']);
	assert.match(forwarded[0]!.message, /a subagent's result reached box watch \(session main-1\) after you took over its work, so it is yours\. The child's result as it came, its words and not the boss's:\n«kid1: MP-5666 car ready on agent\/mp-5666»/);
	writeFileSync(join(art, "kid1.json"), JSON.stringify({ phase: "done" }));
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== "wA:p55");
	m.idle = false; // the turn the result started
	await look();
	assert.equal(m.stopped, false, "not while a turn runs");
	m.idle = true;
	await look();
	await until(() => closed(m), "closed once nothing runs");
});

test("still blocked 6 hours after the takeover: the tower hears it once, as blocked, and nothing closes", async () => {
	const { m, handoff, look, advance } = await town();
	await m.tool("boss_handover", { handoff, reason: "rotate" });
	await tellOld(successorOf());
	m.emit("monitor:started", { monitorId: "1", command: "npm test" });
	await look();
	advance(ROT_CAP_MS);
	world.broker.delivered.length = 0;
	await look();
	await look();
	const told = world.broker.delivered.filter((d) => d.to === "tower-wA");
	assert.equal(told.length, 1);
	assert.match(told[0]!.message, /why=blocked\]/);
	assert.match(told[0]!.message, /box watch \(session main-1\) handed over to session opened-wA-p101 6 h ago, which took over, and still cannot close itself: a background monitor is running\. sb waits no longer/);
	m.emit("monitor:finished", { monitorId: "1", status: "done", exitCode: 0 });
	await look();
	assert.equal(m.stopped, false, "it waits no longer: the tower or the boss closes it");
});

test("a coordinator that never handed over is unaffected: its idle nudge comes as before and nothing closes it", async () => {
	const { m, look, advance } = await town();
	await m.tool("boss_duty", { duty: "coordinator", reason: "back to work" });
	advance(31 * 60_000);
	await look();
	assert.equal(m.stopped, false);
	assert.equal(m.sent.filter((x) => x.customType === "straw-boss-wrap").length, 1, "the nudge");
	// A send to it by intercom from a session that is not its successor is no takeover.
	const other = world.agent({ id: "x-1", pane: "wA:p9", tab: "wA:t9" });
	await other.start();
	await tellOld(other);
	await look();
	assert.equal(m.stopped, false);
});

test("a took-over from a session that is not the successor is refused, and the boss's reopen of the old session is never closed by it", async () => {
	const { m, handoff, look } = await town();
	await m.tool("boss_handover", { handoff, reason: "rotate" });
	// A session that claims to be a successor of main-1: its extension sends took-over, and main-1 refuses it.
	const forger = world.agent({ id: "x-1", pane: "wA:p9", tab: "wA:t9", entries: [{ customType: ENTRY, data: { handoverFrom: "main-1" } }] });
	await forger.start();
	await tellOld(forger);
	assert.equal(took(m), false, "only the successor its own entry names");
	await tellOld(successorOf());
	assert.equal(took(m), true);
	// RV6-F003: the old file opened again by the boss (`pi --session`, a fork, a resume) is his session: it starts with took in its entries and is never closed by this.
	const looks: (() => Promise<void>)[] = [];
	const ask = async (r: Record<string, unknown>) => (r.cmd === "watch-list" ? { ok: true, watches: [] } : { ok: false, error: "not in this test" });
	const again = world.agent({ id: "main-1b", name: "box watch", pane: "wA:p3", tab: "wA:t3", entries: m.entries.filter((e) => e.customType === ENTRY), deps: { idleLook: (fn) => (looks.push(fn), () => {}), ask } });
	await again.start();
	await again.promote();
	await looks.at(-1)!();
	await settle();
	assert.equal(again.stopped, false);
	// The old main's own /reload keeps it armed.
	await m.fire("session_start", { reason: "reload" });
	await world.quiet();
	await look();
	await until(() => closed(m), "the reloaded old main closes");
});

test("RV6-F002: the successor's send in a teammate's turn is no takeover", async () => {
	const handlers = new Map<string, (event: unknown) => void>(), notified: string[] = [];
	const s = { saved: { handoverFrom: "main-1" } as Record<string, unknown>, remoteOrigin: undefined as string | undefined, isTower: false, closing: undefined, ownName: "" };
	const pi = { on: (type: string, h: (event: unknown) => void) => void handlers.set(type, h), appendEntry: () => {}, getSessionName: () => "box watch" };
	let remote = true;
	createRotationClose({ pi, cfg: { now: Date.now }, s, me: () => "succ" } as never, { control: { register() {}, onTook() {}, notify: async (to: string) => (notified.push(to), true) } as never, running: async () => [], reach: {} as never, closeSelf: () => undefined, remote: () => remote });
	const send = async () => (handlers.get("tool_result")!({ toolName: "intercom", input: { action: "send", to: "main-1" }, isError: false }), await settle());
	await send();
	s.remoteOrigin = "link:bob";
	remote = false;
	await send();
	assert.deepEqual(notified, [], "a remote turn, by the link's scope or the session's origin");
	s.remoteOrigin = undefined;
	await send();
	assert.deepEqual(notified, ["main-1"], "its own turn");
});

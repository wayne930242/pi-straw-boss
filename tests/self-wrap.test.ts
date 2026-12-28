import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { closedTabs } from '../src/selfwrap.ts';
import { REOPENED } from '../src/waitparking.ts';
import type { Agent } from './fakes.ts';
import { confirm, Factory, MIN } from './factory-world.ts';

// A tab whose waits have ended and whose todos are all closed wraps by itself (docs/specs/2026-12-26-wait-parking.md, "A tab that is done").
let w: Factory;
beforeEach(() => { w = new Factory(); });
afterEach(() => w.stopAll());

const task = (id: number, status: string, metadata?: object) => ({ id, uid: `t_aaaaaaaaa${'abcdefgh'[id]}`, subject: `Task ${id}`, status, ...(metadata && { metadata }) });
const wait = { waitsOn: 'timer', until: '2030-01-01T00:00:00Z' };
const list = (...tasks: object[]) => ({ type: 'custom', customType: 'todo/v1', data: { v: 1, tasks, nextId: 9 } });
const say = (content = 'Noted.') => ({ type: 'message', message: { role: 'assistant', content, stopReason: 'stop' } });
const boss = (at: number) => ({ type: 'message', message: { role: 'user', content: 'How is it going', timestamp: at } });
const wake = { type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: 'The build is green.' } } } };
const again = (at: number) => ({ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(at).toISOString(), details: { message: { content: { text: `${REOPENED}yesterday: its waits had ended.` } } } });
/** The usual story: it waits, a message wakes it, it closes its last todo. */
const story = (...end: object[]) => [list(task(1, 'completed'), task(2, 'pending', wait)), say(), wake, list(task(1, 'completed'), task(2, 'completed')), say(), ...end];

async function rig(branch: (now: number) => object[], questions: string[] = []) {
	w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'watch-list' ? { ok: true, watches: [] } : { ok: true, rows: questions.map(subject => ({ mine: true, subject })) };
	await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
	const a = await w.tab('main', 2), start = w.now, own = a.entries.filter(e => e.customType !== 'todo/v1').length, said = branch(start);
	const manager = (a['ctx'] as { sessionManager: { getBranch(): object[] } }).sessionManager;
	manager.getBranch = () => [...said, ...a.entries.filter(e => e.customType !== 'todo/v1').slice(own).map(e => ({ type: 'custom', ...e })), ...a.transcript];
	await a.fire('session_start', { reason: 'reload' });
	return a;
}
const wraps = () => w.broker.delivered.filter(m => m.message.includes('wrapped up'));
const asked = (a: Agent) => confirm(a).length;

test('waits ended and every todo closed: the tab wraps after ten idle minutes with no dialog and no turn, and can be found', async () => {
	const a = await rig(() => story());
	await w.look(9); assert.equal(wraps().length, 0);
	await w.look(1); assert.equal(wraps().length, 1); assert.equal(asked(a), 0);
	assert.match(wraps()[0]!.message, /sb closed it by itself at \d{4}-\d\d-\d\d \d\d:\d\d [+-]\d\d:\d\d: its waits ended and every todo is closed/); assert.match(wraps()[0]!.message, /Task 2/);
	assert.equal(a.sent.length, 0); await a.stop('quit');
	const [row] = closedTabs(w.stateDir, w.now);
	assert.equal(row?.session, 'main'); assert.equal(row?.at, w.now); assert.deepEqual(row?.done, ['Task 1', 'Task 2']); assert.equal(row?.role.file, a.file); assert.match(row!.why, /waits ended/);
	assert.equal(closedTabs(w.stateDir, w.now + 14 * 24 * 60 * MIN - 1).length, 1); assert.equal(closedTabs(w.stateDir, w.now + 14 * 24 * 60 * MIN).length, 0);
});
test('his message five minutes before keeps it until thirty minutes have passed', async () => {
	const a = await rig(now => [list(task(1, 'pending', wait)), boss(now - 5 * MIN), say(), wake, list(task(1, 'completed')), say()]);
	await w.look(10); await w.look(14); assert.equal(wraps().length, 0);
	await w.look(1); assert.equal(wraps().length, 1); assert.equal(asked(a), 0);
});
const stays: Record<string, (now: number) => object[]> = {
	'a question in its last answer': () => story(say('Shall I deploy?')),
	'a page shown to him': () => story({ type: 'message', message: { role: 'toolResult', toolName: 'show_doc' } }, say()),
	'his message in the turn that closed the last todo': now => [list(task(1, 'pending', wait)), say(), boss(now - 90 * MIN), list(task(1, 'completed')), say()],
	'his message after that': now => story(boss(now - 90 * MIN), say()),
	'no todo that waited': () => [list(task(1, 'pending')), say(), wake, list(task(1, 'completed')), say()],
	'no todo that waited since he last wrote': now => [list(task(1, 'pending', wait)), say(), wake, list(task(1, 'completed'), task(2, 'pending')), say(), boss(now - 90 * MIN), say(), wake, list(task(1, 'completed'), task(2, 'completed')), say()],
	'a todo deleted while it waited': () => [list(task(1, 'pending', wait), task(2, 'pending')), say(), wake, list(task(1, 'deleted'), task(2, 'pending')), say(), wake, list(task(1, 'deleted'), task(2, 'completed')), say()],
	'an open todo deleted in the turn that closed the list': () => [list(task(1, 'pending', wait), task(2, 'pending')), say(), wake, list(task(1, 'completed'), task(2, 'deleted')), say()],
	'a tab opened again by hand': now => story(again(now - 90 * MIN), say()),
	'an open todo': () => story(list(task(1, 'completed'), task(2, 'completed'), task(3, 'pending'))),
};
for (const [what, branch] of Object.entries(stays)) test(`${what} keeps the tab`, async () => {
	const a = await rig(branch);
	for (const m of [10, 15, 10, 60]) await w.look(m);
	assert.equal(wraps().length, 0); assert.equal(a.stopped, false); assert.equal(asked(a), 0);
	assert.equal(closedTabs(w.stateDir, w.now).length, 0);
});
test('an early deletion of a todo that never waited, and a wait handed to another session, do not keep it', async () => {
	const moved = { ...task(3, 'deleted', wait), moved: { moveId: 'm', to: 'other' } };
	const a = await rig(() => [list(task(1, 'pending', wait), task(2, 'pending'), task(3, 'pending', wait)), say(), wake, list(task(1, 'pending', wait), task(2, 'deleted'), moved), say(), wake, list(task(1, 'completed'), task(2, 'deleted'), moved), say()]);
	await w.look(10); assert.equal(wraps().length, 1); assert.equal(asked(a), 0);
});
for (const how of ['draft', 'queued message', 'open question', 'loop', 'unmerged branch', 'no branch answer', 'lead', 'last-moment draft'] as const) test(`${how}: the tab stays open and nothing is sent`, async t => {
	const a = await rig(() => story(), how === 'open question' ? ['Which date'] : []);
	let draft = how === 'draft' ? 'wait' : '';
	Object.assign(a.ui, { getEditorText: () => draft });
	if (how === 'queued message') a.pending = true;
	if (how === 'unmerged branch') a.bus.set('todo:branches', [r => Object.assign(r as object, { out: Promise.resolve({ v: 1, sessionId: 'main', branches: [{ session: 'main', cleanup: [], id: 1, repo: w.stateDir, ref: 'refs/heads/x', head: 'a'.repeat(40), state: 'ahead' }] }) })]);
	if (how === 'no branch answer') a.bus.set('todo:branches', []);
	const loops = join(homedir(), '.pi', 'loops', 'loops-main.json');
	if (how === 'loop') { mkdirSync(dirname(loops), { recursive: true }); writeFileSync(loops, JSON.stringify({ loops: [{ id: '1', status: 'active', expiresAt: w.now + 864e5, trigger: { type: 'cron', schedule: '0 9 * * *' } }] })); t.after(() => rmSync(loops)); }
	if (how === 'lead') await a.tool('boss_duty', { duty: 'standing', reason: 'watch' });
	if (how === 'last-moment draft') { await w.look(10); assert.equal(wraps().length, 1); draft = 'wait'; await new Promise(r => setTimeout(r, 100)); assert.equal(a.stopped, false); assert.equal(closedTabs(w.stateDir, w.now).length, 0); assert.equal(a.notices.at(-1)?.text, 'Not closed: Stay open: unsent draft', 'a close nobody asked for says that it was one, once'); return; }
	await w.look(10); await w.look(11);
	assert.equal(wraps().length, 0); assert.equal(a.stopped, false); assert.equal(asked(a), 0);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeReason, conversation, mustStayForBoss } from '../src/waitparking.ts';
import { Factory, MIN } from './factory-world.ts';
import { scene } from './car-scene.ts';
import { SHA_A, slip } from './train-fixtures.ts';
import { slipsOf } from '../src/sliptodo.ts';
import { postItem } from '../src/pool/store.ts';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { ledgerFile } from '../src/server/ledger.ts';
import { until } from './fakes.ts';

const rows: [boolean, number, number, boolean, string | undefined][] = [
	[true, 9, 30, true, 'idle'], [true, 10, 29, true, 'recent'], [true, 10, 30, true, undefined],
	[true, 60, 60, false, 'unanswered'], [true, 1, 1, false, 'unanswered'],
	[false, 0, 0, true, undefined], [false, 0, 0, false, 'unanswered'], [false, 60, 60, false, 'unanswered'],
];
test('CH2-F001/F002: one close rule for automatic and explicit park and wrap', () => {
	for (const [automatic, idle, since, answered, reason] of rows) assert.equal(closeReason({ automatic, idle: idle * MIN, since: since * MIN, answered }), reason);
});
const msg = (message: object) => ({ type: 'message', timestamp: new Date(50).toISOString(), message });
const answer = (stopReason: string) => msg({ role: 'assistant', content: 'Noted.', stopReason });
const inputs = [msg({ role: 'user' }), { type: 'custom_message', customType: 'better-show', timestamp: new Date(50).toISOString() },
	msg({ role: 'toolResult', toolName: 'ask_user_question', details: { by: 'phone' } }), msg({ role: 'toolResult', toolName: 'boss_wait_ask', details: { answered: true } }),
	{ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(50).toISOString(), details: { message: { content: { text: '[straw net from=tower id=sb-tower-wa role=tower kind=wait_card wait=W1] done' } } } }];
test('CH2-F006: keyboard, page, phone, form and card need a successful answer, including on reload', () => {
	for (const input of inputs) {
		for (const stop of ['error', 'aborted', 'toolUse', 'length']) assert.equal(conversation([answer('stop'), input, answer(stop)]).answered, false);
		assert.equal(conversation([input, msg({ role: 'assistant', content: 'partial' })]).answered, false);
		assert.equal(conversation([input, answer('stop')]).answered, true);
		assert.equal(conversation([input, answer('stop')]).at, 50);
		assert.equal(conversation([input, answer('stop'), input]).answered, false);
	}
});
test('CH2-F004: a sentence addressed to the boss, not a URL, code or quotation', () => {
	const why = (content: string) => mustStayForBoss({ questions: [], branch: [msg({ role: 'assistant', content })] });
	for (const text of ['Preview: https://shop.example/list?page=2', '`x ? y : z`', '```ts\na?.b\n```', 'He wrote “Ready?”', '> What now?', 'It says 「可以嗎？」。']) assert.equal(why(text), undefined, text);
	for (const text of ['Proceed?', '要繼續嗎？我等你。', 'See `x?` first. Continue?', 'Would you like “blue”?']) assert.match(why(text)!, /unanswered/);
});
for (const kind of ['error', 'page', 'unclaimed', 'bound', 'reload', 'last moment'] as const) test(`automatic wrap: ${kind}`, async () => {
	const t = await scene({ duty: { lead: 'lead' } }), w = new Factory(), author = `coordinator-${kind.replace(' ', '-')}`;
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'asks-rows' ? { ok: true, rows: [] } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const task = { id: 1, uid: 't_aaaaaaaaaa', subject: 'T-15 work', status: 'completed', metadata: { boundBranch: { repo: '/r', ref: 'refs/heads/fix/t-15' } } };
		const a = await w.tab(author, 1, 'coordinator', kind === 'bound' ? [task] : []);
		if (kind === 'bound') a.bus.set('todo:branches', [r => Object.assign(r as object, { out: Promise.resolve({ v: 1, sessionId: author, branches: [{ session: author, cleanup: [], id: 1, repo: '/r', ref: 'refs/heads/fix/t-15', state: 'ahead' }] }) })]);
		const text = `${slip({ head: SHA_A, coordinator: author, accept: 'none' })}\nthen: none\ntodo: none`;
		const send = slipsOf({ rides: async () => new Set(), todos: () => [], me: () => author });
		t.slip((await send(text)).message, author);
		await a.fire('tool_result', { toolName: 'call_tower', input: { why: 'shared', message: text }, isError: false });
		await t.set('received', SHA_A); await t.tick();
		const wraps = () => w.broker.delivered.filter(m => m.message.includes('wrapped up')).length;
		if (kind === 'unclaimed') {
			postItem(w.stateDir, { project: join(w.stateDir, author), task: { subject: 'other work' }, by: `session:${author}`, now: w.now });
			await w.look(31, author); await w.look(1, author);
			assert.equal(a.sent.filter(m => m.customType === 'straw-boss-wrap').length, 1);
			assert.equal(a.notices.filter(m => /unclaimed pool work/i.test(JSON.stringify(m))).length, 1);
			const ledger = readFileSync(ledgerFile(w.stateDir, w.now), 'utf8');
			assert.equal(ledger.match(/"why":"refused"/g)?.length, 1);
			assert.equal(wraps(), 0); return;
		}
		if (kind === 'last moment') {
			await w.look(10, author); assert.equal(wraps(), 1);
			a.transcript.push(msg({ role: 'user', content: 'One more correction' }));
			await until(() => a.stopped || a.notices.some(m => /unanswered/.test(JSON.stringify(m))), 'recheck before quit');
			assert.equal(a.stopped, false); return;
		}
		if (kind !== 'bound') {
			const page = { type: 'custom_message', customType: 'better-show', timestamp: new Date(w.now).toISOString(), content: 'Also fix the header' };
			a.transcript.push(page, answer(kind === 'error' ? 'error' : 'stop'));
			if (kind === 'reload') {
				await a.fire('session_shutdown', { reason: 'reload' }); await a.fire('session_start', { reason: 'reload' });
			} else await a.fire('agent_settled', {});
			await w.look(29, author); assert.equal(wraps(), 0);
		}
		await w.look(10, author); assert.equal(wraps(), kind === 'error' ? 0 : 1);
	} finally { await w.stopAll(); t.w.done(); }
});

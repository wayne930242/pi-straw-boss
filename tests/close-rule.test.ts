import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeReason, conversation, mustStayForBoss } from '../src/waitparking.ts';
import { Factory, MIN } from './factory-world.ts';
import { scene } from './car-scene.ts';
import { SHA_A, slip } from './train-fixtures.ts';
import { slipsOf } from '../src/sliptodo.ts';
import { postItem } from '../src/pool/store.ts';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
	for (const text of ['Preview: https://shop.example/list?page=2', '`x ? y : z`', '```ts\na?.b\n```', 'He wrote “Ready?”', '> What now?', 'It says 「可以嗎？」。',
		'use a?.b here', 'const x = a ? b : c;', 'Regex /colou?r/ works', '已修好 user?.name 的錯誤', 'GET /list?page=2 回 200']) assert.equal(why(text), undefined, text);
	for (const text of [
		'Proceed?', '要繼續嗎？我等你。', 'See `x?` first. Continue?', 'Would you like “blue”?',
		'要繼續嗎？', '**要直接部署到正式機嗎？**', '要直接部署嗎？（預設不部署）', '（要我直接合併嗎？）', '要用哪一個？A 或 B 都可以。', '要合併嗎？MP-123 已經過了。', '要合併嗎？1. 合併 2. 不合併',
		'預覽在 https://shop.example/list，可以上線嗎？', '預覽：https://shop.example/list。可以上線嗎？', 'Preview https://shop.example/list - ship it?', '**Should I deploy to production?**',
		'Should I deploy? (Default: no.)', 'Deploy now (yes/no)?', 'Is this fine?)', '- [ ] 上線嗎？<br>', '| 要上線嗎？| 是 |', '要上線嗎？👉 回覆「好」', '_Ship it?_', 'Ship it?…', '要上線嗎？～',
		'要上線嗎？」我會等你。', '1. 要上線嗎？；2. 要通知客戶嗎？；', 'Which one? `a` or `b`', '要用「藍色」還是「紅色」？', '你要的是 "blue" 嗎？', '```ts\n```\n要上線嗎？\n```ts\nx\n```',
		'要上線嗎？**請回覆**', 'Do you want me to merge?\u200b', "Don't merge? It's ready", '請問這個 bug 要不要一起修？[連結](https://x.example)', '?', 'https://site.example/path?',
	]) assert.match(why(text) ?? '', /unanswered/, text);
});
for (const kind of ['error', 'page', 'unclaimed', 'bound', 'other repo', 'new head', 'reload', 'last moment', 'draft', 'bash', 'slash', 'status', 'reloaded shell', 'reloaded slash'] as const) test(`automatic wrap: ${kind}`, async () => {
	const t = await scene({ duty: { lead: 'lead' } }), w = new Factory(), author = `coordinator-${kind.replace(' ', '-')}`;
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'asks-rows' ? { ok: true, rows: [] } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const binding = { repo: join(w.stateDir, kind === 'other repo' ? 'api' : author, '.git'), ref: 'refs/heads/fix/t-15' };
		const task = { id: 1, uid: 't_aaaaaaaaaa', subject: 'T-15 work', status: 'completed', metadata: { boundBranch: binding } };
		const bound = ['bound', 'other repo', 'new head'].includes(kind);
		const a = await w.tab(author, 1, 'coordinator', bound ? [task] : []);
		if (bound) for (const dir of [binding.repo, join(w.stateDir, author, '.git')]) {
			mkdirSync(join(dir, 'objects'), { recursive: true }); writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/fix/t-15\n');
		}
		if (bound) a.bus.set('todo:branches', [r => Object.assign(r as object, { out: Promise.resolve({ v: 1, sessionId: author, branches: [{ session: author, cleanup: [], id: 1, ...binding, head: kind === 'new head' ? 'b'.repeat(40) : SHA_A, state: 'ahead' }] }) })]);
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
		if (kind === 'reloaded shell' || kind === 'reloaded slash') {
			if (kind === 'reloaded shell') a.transcript.push(msg({ role: 'bashExecution', command: 'npm test', timestamp: w.now }));
			else await a.command('status');
			await a.fire('session_shutdown', { reason: 'reload' }); await a.fire('session_start', { reason: 'reload' });
			await w.look(11, author); assert.equal(wraps(), 0); await w.look(19, author); assert.equal(wraps(), 1); return;
		}
		if (kind === 'bash' || kind === 'slash' || kind === 'status') {
			const submit = a.terminalEditor(); await a.fire('session_start', { reason: 'reload' });
			await w.look(9, author);
			if (kind === 'bash') {
				await a.fire('user_bash', { command: 'npm test' }); await w.look(40, author); assert.equal(wraps(), 0);
				a.transcript.push(msg({ role: 'bashExecution', command: 'npm test', timestamp: w.now }));
			} else if (kind === 'status') await a.command('status'); else submit('/model');
			await w.look(1, author); assert.equal(wraps(), 0);
			await w.look(29, author); assert.equal(wraps(), 1); return;
		}
		if (kind === 'draft') {
			const editor = a.terminalEditor(); await w.look(10, author); assert.equal(wraps(), 1);
			editor.key('w', 'wait'); await until(() => a.stopped || a.notices.some(m => /draft/i.test(m.text)), 'draft at quit');
			assert.equal(a.stopped, false); return;
		}
		if (kind === 'last moment') {
			await w.look(10, author); assert.equal(wraps(), 1);
			a.transcript.push(msg({ role: 'user', content: 'One more correction' }));
			await until(() => a.stopped || a.notices.some(m => /unanswered/.test(JSON.stringify(m))), 'recheck before quit');
			assert.equal(a.stopped, false); return;
		}
		if (!bound) {
			const page = { type: 'custom_message', customType: 'better-show', timestamp: new Date(w.now).toISOString(), content: 'Also fix the header' };
			a.transcript.push(page, answer(kind === 'error' ? 'error' : 'stop'));
			if (kind === 'reload') {
				await a.fire('session_shutdown', { reason: 'reload' }); await a.fire('session_start', { reason: 'reload' });
			} else await a.fire('agent_settled', {});
			await w.look(29, author); assert.equal(wraps(), 0);
		}
		await w.look(10, author); assert.equal(wraps(), ['error', 'other repo', 'new head'].includes(kind) ? 0 : 1);
	} finally { await w.stopAll(); t.w.done(); }
});

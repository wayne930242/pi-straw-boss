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
test('CH4-F001: automatic suggestions consider every normal answer and page since the boss spoke', () => {
	const why = (...branch: object[]) => mustStayForBoss({ questions: [], branch });
	const thought = msg({ role: 'assistant', stopReason: 'toolUse', content: 'What broke? Let me look.' });
	const page = msg({ role: 'toolResult', toolName: 'show_doc' });
	assert.equal(why(answer('stop'), thought), undefined);
	for (const content of ['Proceed?', '要上線嗎？', 'Is it https://example.test/a?', 'https://example.test/?q=1 好嗎？', '看[這頁](https://example.test/?q=1)要嗎？', '網址 https://example.test/?q=1要上線嗎？', 'Run `npm t` now?', '```sh\nls\n```\nShall I?', '```\nunclosed?', 'a ` b?', '```a``` is it?\nx\n```', 'one ` tick\n\nIs it? another ` tick', '「要嗎？」他問', '"Why?" is what he asked', '```\n`x`\n```\n要`a`還是`b`？']) {
		const question = msg({ role: 'assistant', stopReason: 'stop', content });
		assert.match(why(question, thought, answer('error'))!, /question/);
		assert.match(why(question, answer('stop'))!, /question/); assert.equal(why(question, msg({ role: 'user' }), answer('stop')), undefined);
	}
	for (const content of ['See https://example.test/?q=1', '[page](https://example.test/a?q=1&b=2), done.', 'The filter is `a ? b : c`.', '``a ` ?`` is code', 'Done:\n```ts\nconst a = b?.c;\n```\nMerged.', '~~~\nReally?\n~~~', '1. Ran\n   ```sh\n   ls a?\n   ```'])
		assert.equal(why(msg({ role: 'assistant', stopReason: 'stop', content })), undefined, content);
	assert.match(why(page, answer('stop'))!, /page/);
	assert.equal(why(page, msg({ role: 'user' }), answer('stop')), undefined);
});
for (const kind of ['error', 'page', 'unclaimed', 'bound', 'other repo', 'new head', 'reload', 'last moment', 'draft', 'bash', 'slash', 'status', 'reloaded shell', 'reloaded slash', 'bash failed to start', 'bash still running', 'question with ready work', 'last question', 'shown page'] as const) test(`automatic wrap: ${kind}`, async () => {
	const t = await scene({ duty: { lead: 'lead' } }), w = new Factory(), author = `coordinator-${kind.replaceAll(' ', '-')}`;
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'asks-rows' ? { ok: true, rows: [] } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const binding = { repo: join(w.stateDir, kind === 'other repo' ? 'api' : author, '.git'), ref: 'refs/heads/fix/t-15' };
		const task = { id: 1, uid: 't_aaaaaaaaaa', subject: 'T-15 work', status: 'completed', metadata: { boundBranch: binding } };
		const bound = ['bound', 'other repo', 'new head'].includes(kind);
		const a = await w.tab(author, 1, 'coordinator', bound ? [task] : kind === 'question with ready work' ? [{ id: 1, uid: 't_aaaaaaaaaa', subject: 'Build the footer', status: 'pending' }] : []);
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
		if (kind === 'last question' || kind === 'shown page') {
			a.transcript.push(kind === 'last question' ? msg({ role: 'assistant', content: 'Merge?', stopReason: 'stop' }) : msg({ role: 'toolResult', toolName: 'show_doc' }));
			await w.look(31, author); assert.equal(wraps(), 0);
			assert.equal(a.sent.some(m => m.customType === 'straw-boss-wrap'), false); return;
		}
		if (kind === 'bash failed to start') {
			await a.fire('user_bash', { command: 'ls', cwd: join(w.stateDir, 'gone') });
			await w.look(30, author); assert.equal(wraps(), 1); return;
		}
		if (kind === 'bash still running') { // CH5-F001: a later turn does not end his command
			await a.fire('user_bash', { command: 'npm run dev', cwd: w.stateDir });
			await a.fire('agent_start'); a.transcript.push(msg({ role: 'user', content: 'Explain the footer', timestamp: w.now }), answer('stop')); await a.fire('agent_settled');
			await w.look(40, author); assert.equal(wraps(), 0); return;
		}
		if (kind === 'question with ready work') { // CH5-F002: only a close is held back, never the reminder to go on
			a.transcript.push(msg({ role: 'assistant', content: 'Go on with the footer?', stopReason: 'stop' }));
			await w.look(31, author); assert.equal(wraps(), 0);
			assert.equal(a.sent.filter(m => m.customType === 'straw-boss-wrap').length, 1); return;
		}
		if (kind === 'reloaded shell' || kind === 'reloaded slash') {
			if (kind === 'reloaded shell') a.transcript.push(msg({ role: 'bashExecution', command: 'npm test', timestamp: w.now }));
			else {
				await a.command('status');
				assert.ok(a.entries.some(e => (e.data as { commandAt?: number })?.commandAt === w.now), 'a fresh runtime can recover the slash command time');
			}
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

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { visibleWidth } from '@earendil-works/pi-tui';
import { loadRecord } from '../src/roles.ts';
import { DRAFT_MS, READ_MS } from '../src/parkmain.ts';
import { postItem } from '../src/pool/store.ts';
import { until, World } from './fakes.ts';
import { hour, link, loop, loopFile, minuteOf, parkRig, said } from './park-rig.ts';

// One call closes a tab that only waits, its todos say when it comes back, and typing while it closes neither loses the close nor his words (the boss, 2026-12-29: 「收工應該可以只寫一個反工條件就好吧？」).

/** What a park that only a time ends says beside its reason. */
const CLOCK = ' — fixed date; no preceding work linked.';
let world = new World();
const reset = async () => { await world.stopAll(); loopFile([]); world = new World(); };
afterEach(reset);
/** A coordinator in a turn that still runs, as it is when the model calls a tool. */
async function turn(wait = 'timer', hours = 6, { card = false, locale = 'en' } = {}) {
	const w = await parkRig(world, wait, hours, card), { a } = w;
	writeFileSync(join(w.dir, 'config.json'), JSON.stringify({ locale }));
	a.idle = false; await a.fire('agent_start');
	const wrap = (input: Record<string, unknown> = { summary: 'Watching the build window.' }) => a.tool('boss_wrap', input).then(r => r.content.map(c => (c as { text?: string }).text).join(''));
	/** The turn ends with this answer. */
	const answer = async (content = 'Noted.', stopReason = 'stop') => { a.transcript.push(said({ role: 'assistant', content, stopReason })); a.idle = true; await a.fire('agent_settled'); await quiet(); };
	/** He sends what is in the box, and the turn it starts runs. */
	const sends = async (text: string) => {
		await a.fire('input', { source: 'interactive', text }); const told = await a.fireAll('before_agent_start', { prompt: text, systemPromptOptions: { sections: {} } });
		a.idle = false; await a.fire('agent_start'); const message = { role: 'user', content: text, timestamp: w.clock.now };
		await a.fire('message_start', { message }); a.transcript.push(said(message)); return JSON.stringify(told);
	};
	/** A minute passes, and the session looks. */
	const minute = async (ms = READ_MS) => { w.clock.now += ms; await w.tick(); await quiet(); };
	const refused = () => a.sent.filter(m => m.customType === 'straw-boss-close-refused').map(m => String(m.content));
	const pane = (width = 200) => a.components.get('straw-boss-closing')?.render(width).join('').replace(/\x1b\[[\d;]*m/g, '') ?? '';
	const parked = async () => { await until(() => a.stopped || refused().length > 0, 'parked or refused'); assert.deepEqual(refused(), []); await a.stop('quit'); return loadRecord(w.role)!.park!; };
	return { ...w, wrap, answer, sends, minute, refused, pane, parked };
}
const quiet = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 2)); };

test('one call closes a tab whose todos all wait, and the todos say when it comes back and why', async () => {
	const at = minuteOf(Date.now() + 3 * hour);
	for (const [wait, hours, back] of [['timer', 6, 6 * hour], ['car:aabbccd', 4, 4 * hour], [link, 0, at - 5 * 60_000]] as const) {
		const w = await turn(wait, hours); if (wait === link) loopFile([loop(at)]);
		assert.match(await w.wrap(), /Parking accepted.*comes back/); assert.equal(w.a.stopped, false, 'not before the answer');
		await w.answer(); const park = await w.parked();
		assert.equal(park.until, wait === link ? back : w.now + back, wait); assert.equal(park.why, `Watching the build window.${wait === 'timer' ? CLOCK : wait === link ? CLOCK.replace('fixed date', 'time loop') : ''}`); assert.deepEqual(park.links, wait.startsWith('car') ? [wait] : []);
		assert.deepEqual(w.a.dialogs, [], 'he is asked nothing'); assert.equal(park.auto, undefined);
		await reset();
	}
});
test('without a date or a readable wait the call names the todo and the one thing to write', async () => {
	const w = await turn('timer', 0); await assert.rejects(w.wrap(), /#1 Build window.*#1: waits on timer: write its until/);
	w.ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'loop:11111111-2222-4333-8444-000000000000' } }]); await assert.rejects(w.wrap(), /#1 Build window.*loop:<uuid> that LoopList shows/);
	w.ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'Luna replies' } }]); await assert.rejects(w.wrap(), /unclear wait: #1 Build window.*waitsOn pointing to/);
	w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }]); await assert.rejects(w.wrap(), /open todos #1.*complete or delete each/);
	w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }, { id: 2, subject: 'Its car', status: 'pending', metadata: { waitsOn: 'car:aabbccd' } }]); await assert.rejects(w.wrap(), /complete or delete #1 only/, 'the one that waits is not to be deleted');
	assert.equal(w.a.stopped, false);
});
test('park needs no until and no why when the todos say them, and takes the summary as its why', async () => {
	for (const [input, why, hours] of [[{ park: {} }, 'Build window', 6], [{ park: {}, summary: 'Waiting\nfor the window.' }, 'Waiting for the window.', 6], [{ park: { why: 'CI' }, summary: 'Long story.' }, 'CI', 6], [{ park: { until: 3 }, summary: 'x' }, 'x', 3]] as const) {
		const w = await turn(), park = 'until' in input.park ? { until: w.when(3) } : input.park;
		await w.wrap({ ...input, park }); await w.answer(); const got = await w.parked();
		assert.equal(got.why, why + CLOCK); assert.equal(got.until, w.now + hours * hour); await reset();
	}
	const w = await turn(); await assert.rejects(w.wrap({ park: {}, mode: 'save' }), /without mode/);
});
test('what kept a tab open still does: a card, running work, an unclaimed post, his unanswered words', async () => {
	for (const [how, why] of [['card', /W7/], ['monitor', /monitor/], ['post', /p_\w+: Build it/], ['unanswered', /unanswered/]] as const) {
		const w = await turn('timer', 6, { card: how === 'card' });
		if (how === 'monitor') w.a.emit('monitor:started', { monitorId: '1', command: 'npm test' });
		if (how === 'post') postItem(w.dir, { project: w.cwd, task: { subject: 'Build it' }, by: `session:${w.a.id}`, now: w.now });
		if (how === 'unanswered') { await w.wrap(); w.a.transcript.push(said({ role: 'user', content: 'And the logs?' })); await w.answer('', 'error'); assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); }
		else await assert.rejects(w.wrap(), why, how);
		if (how === 'post') { await w.wrap({ park: {} }); await w.answer(); await w.parked(); } // as before: a pause leaves its posts to others
		await reset();
	}
});
test('asked twice, the first call stands; with every todo done the same call wraps as before', async () => {
	const w = await turn(); await w.wrap(); assert.match(await w.wrap(), /already accepted/); await w.wrap({ park: false });
	w.ledger.commit([]); w.a.idle = true; w.a.transcript.push(said({ role: 'assistant', content: 'Done.', stopReason: 'stop' }));
	const call = w.wrap({ summary: 'Done.' }); await until(() => w.a.dialogs.length, 'the wrap asks him'); w.a.dialogs[0]!.settle(false); assert.match(await call, /not now/);
});

test('one line in the pane says that it closes, when it comes back and what typing does, until the tab is gone', async () => {
	for (const [locale, words] of [['zh-TW', /正在收起這個分頁.*\d\d:\d\d 回來，等：Watching the build window.*縮短對話最多一分鐘.*打字時不會關/], ['en', /Closing this tab.*back at .*\d\d:\d\d for: Watching the build window.*up to a minute.*typing holds it/]] as const) {
		const w = await turn('timer', 6, { locale }); let during = '';
		Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 300_000 }), compact: (o: { onComplete(): void }) => { during = w.pane(); o.onComplete(); } });
		assert.equal(w.pane(), ''); await w.wrap(); assert.match(w.pane(), words); await w.answer(); await w.parked();
		assert.match(during, words, 'while the conversation is shortened'); await reset();
	}
	const w = await turn('car:aabbccd', 6, { locale: 'zh-TW' }); await w.wrap(); assert.match(w.pane(), /最晚 .*回來/); await w.wrap({ park: false }); assert.equal(w.pane(), '', 'withdrawn');
});

test('a draft delays the close: the line says so once, an emptied box closes at once', async () => {
	const w = await turn('timer', 6, { locale: 'zh-TW' }); w.editor.key('x', '等'); await w.wrap(); await w.answer();
	assert.equal(w.a.stopped, false); assert.match(w.pane(), /等你的草稿/); assert.equal(loadRecord(w.role)?.ended, undefined);
	await w.minute(5 * 60_000); assert.equal(w.a.stopped, false); assert.deepEqual(w.refused(), []);
	w.editor.key('\x7f', ''); await w.parked();
});
test('a draft begun while the conversation is shortened, or in the last second, holds the close too', async () => {
	for (const how of ['shortening', 'last second'] as const) {
		const w = await turn(); let done = () => {};
		if (how === 'shortening') Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 300_000 }), compact: (o: { onComplete(): void }) => { done = o.onComplete; } });
		await w.wrap();
		if (how === 'last second') { w.a.transcript.push(said({ role: 'assistant', content: 'Noted.', stopReason: 'stop' })); w.a.idle = true; await w.a.fire('agent_settled'); await until(() => loadRecord(w.role)?.park, 'about to quit'); w.editor.key('x', 'wait'); }
		else { await w.answer(); w.editor.key('x', 'wait'); await quiet(); assert.match(w.pane(), /your draft/); done(); }
		await new Promise(r => setTimeout(r, 120)); assert.equal(w.a.stopped, false, how); assert.match(w.pane(), /your draft/); assert.equal(loadRecord(w.role)?.park, undefined); assert.deepEqual(w.refused(), []);
		w.editor.key('\x7f', ''); if (how === 'shortening') { await quiet(); done(); } await w.parked(); await reset();
	}
});
test('a draft nobody touches for thirty minutes ends the wait with one line; one that changes starts them anew', async () => {
	const w = await turn('timer', 9, { locale: 'zh-TW' }); w.editor.key('x', 'a'); await w.wrap(); await w.answer();
	await w.minute(DRAFT_MS - 60_000); w.editor.key('x', 'ab'); await quiet(); await w.minute(DRAFT_MS - 60_000); assert.deepEqual(w.refused(), []);
	await w.minute(60_000); assert.equal(w.refused().length, 1); assert.equal(w.a.notices.filter(n => /30 分鐘/.test(n.text)).length, 1); assert.equal(w.pane(), '');
	w.editor.key('\x7f', ''); await w.minute(60_000); assert.equal(w.a.stopped, false);
});

test('what he sends is answered first; then the close goes on by itself, after a minute to read the answer', async () => {
	const w = await turn('timer', 6, { locale: 'zh-TW' }); await w.wrap(); w.editor.key('x', '那個'); await w.answer(); w.editor('那個版本號是多少？');
	const told = await w.sends('那個版本號是多少？'); assert.match(told, /Answer him first.*park:false/s); assert.match(w.pane(), /先回答你/);
	await w.a.fire('message_start', { message: { role: 'custom', customType: 'some-memory', content: 'x' } }); // what other extensions add to his turn
	await w.answer('是 0.206.0。'); assert.equal(w.a.stopped, false); assert.match(w.pane(), /一分鐘後收起/);
	await w.minute(READ_MS - 1000); assert.equal(w.a.stopped, false); await w.minute(1000); assert.equal((await w.parked()).until, w.now + 6 * hour);
	assert.doesNotMatch(JSON.stringify(await (await turn()).a.fireAll('before_agent_start', { prompt: 'x', systemPromptOptions: { sections: {} } })), /close goes on/, 'no close, no word of one');
});
test('his message in the turn of the call itself, and in the last second before the quit, stands the same way', async () => {
	for (const how of ['steer', 'last second'] as const) {
		const w = await turn(); await w.wrap();
		if (how === 'steer') { const message = { role: 'user', content: 'And the logs?', timestamp: w.clock.now }; await w.a.fire('input', { source: 'interactive', text: 'And the logs?' }); await w.a.fire('message_start', { message }); w.a.transcript.push(said(message)); }
		else { w.a.transcript.push(said({ role: 'assistant', content: 'Noted.', stopReason: 'stop' })); w.a.idle = true; await w.a.fire('agent_settled'); await until(() => loadRecord(w.role)?.park, 'about to quit'); await w.sends('And the logs?'); assert.equal(loadRecord(w.role)?.park, undefined); }
		await w.answer('They are clean.'); assert.equal(w.a.stopped, false, how); await w.minute(); await w.parked(); await reset();
	}
});
for (const [how, why] of [['new work', /ready/], ['a question back', /question/], ['a failed answer', /without a normal answer/], ['a monitor', /monitor/]] as const) test(`${how} after his message keeps the tab, and says why`, async () => {
	const w = await turn(); await w.wrap(); w.editor.key('x', 'One'); await w.answer(); w.editor('One more thing.'); await w.sends('One more thing.');
	if (how === 'new work') w.ledger.commit([{ id: 1, subject: 'Fix the footer', status: 'pending' }]);
	if (how === 'a monitor') w.a.emit('monitor:started', { monitorId: '1', command: 'npm test' });
	await w.answer(how === 'a question back' ? 'Which one do you mean?' : 'Fine.', how === 'a failed answer' ? 'error' : 'stop'); await w.minute();
	assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); assert.match(w.refused()[0]!, why); assert.equal(w.pane(), ''); assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('the main withdraws the close when his message changes the plan; another agent’s message cancels it as before', async () => {
	const w = await turn(); await w.wrap(); await w.sends('Keep this tab open.'); await w.wrap({ park: false }); await w.answer('It stays.'); await w.minute();
	assert.equal(w.a.stopped, false); assert.deepEqual(w.refused(), []); await reset();
	const b = await turn(); await b.wrap(); await b.a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', content: 'FYI', details: { from: { name: 'Build' } } } }); await b.answer(); await b.minute();
	assert.equal(b.a.stopped, false); assert.match(b.refused()[0]!, /message from Build cancelled/);
});

test('at 58 and 87 columns only the reason gets shorter: when it comes back, the shortening and the typing stay readable', async () => {
	for (const [locale, notes] of [['zh-TW', /縮短對話.*打字就不關$/], ['en', /shortens ~1 min.*typing holds it$/]] as const) for (const wait of ['timer', 'car:aabbccd']) {
		const w = await turn(wait, 30, { locale }); await w.wrap({ summary: locale === 'en' ? 'Watching the weekly release window of the shop' : '等下週五的正式版更新時段開始再回來看' });
		for (const width of [58, 87]) { const line = w.pane(width); assert.ok(visibleWidth(line) <= width, line); assert.match(line, notes, `${locale} ${wait} ${width}`); if (locale === 'zh-TW' || width === 87) assert.match(line, /\d\d-\d\d \d\d:\d\d/); }
		assert.match(w.pane(87), locale === 'en' ? /for: Watching/ : /等：等下週五/); assert.match(w.pane(), locale === 'en' ? /up to a minute/ : /最多一分鐘/); await reset();
	}
});
for (const how of ['/model', '!ls', '/boss'] as const) test(`${how} sent while it closes delays the close, and leaves what it shows on the screen for a minute`, async () => {
	const w = await turn('timer', 6); w.editor.key('x', how); await w.wrap(); await w.answer(); assert.match(w.pane(), /your draft/);
	const submit = () => w.editor(how); submit();
	if (how === '!ls') {
		await w.a.fire('user_bash', { command: 'ls', cwd: w.cwd }); await quiet(); assert.match(w.pane(), /your command/); await w.minute(5 * 60_000); assert.equal(w.a.stopped, false, 'it still runs');
		w.a.transcript.push(said({ role: 'bashExecution', command: 'ls', timestamp: w.clock.now }));
	} else if (how === '/boss') await w.a.command('status');
	await quiet(); await w.minute(READ_MS - 5000); assert.equal(w.a.stopped, false); assert.match(w.pane(), /about a minute/); assert.deepEqual(w.refused(), []);
	if (how === '/model') { w.editor.key('down', ''); await w.minute(READ_MS - 5000); assert.equal(w.a.stopped, false, 'he moves in the picker'); }
	await w.minute(); await w.parked();
});
test('a shell command with no execution entry gives up the close after thirty minutes', async () => {
	const w = await turn(); w.editor.key('x', '!ls'); await w.wrap(); await w.answer(); w.editor('!ls');
	await w.a.fire('user_bash', { command: 'ls', cwd: w.cwd }); await w.minute(DRAFT_MS - 1);
	assert.match(w.pane(), /your command/); await w.minute(1); assert.equal(w.a.stopped, false);
	assert.equal(w.pane(), ''); assert.match(w.refused().join(''), /30 minutes/);
	await w.minute(); assert.equal(loadRecord(w.role)?.park, undefined, 'no self-park over the running command');
	await assert.rejects(w.wrap(), /command is running/);
	w.a.transcript.push(said({ role: 'bashExecution', command: 'ls', timestamp: w.clock.now }));
	assert.match(await w.wrap(), /Parking accepted/);
});
test('a command in the last second before the quit holds the close too', async () => {
	const w = await turn(); await w.wrap(); w.a.transcript.push(said({ role: 'assistant', content: 'Noted.', stopReason: 'stop' })); w.a.idle = true; await w.a.fire('agent_settled'); await until(() => loadRecord(w.role)?.park, 'about to quit');
	w.editor('/model'); await new Promise(r => setTimeout(r, 120)); assert.equal(w.a.stopped, false); assert.equal(loadRecord(w.role)?.park, undefined); assert.deepEqual(w.refused(), []); await w.minute(); await w.parked(); await reset();
});
for (const [work, reason] of [['nothing', undefined], ['todo', /open todos #5/], ['monitor', /monitor/], ['child', /1 subagent is running/]] as const) test(`after the milestone a notice starts ${work}: check again without another milestone`, async () => {
	const f = await turn(); f.ledger.commit([]); const call = f.wrap({ summary: 'Done.' }); await until(() => f.a.dialogs.length, 'the wrap asks him'); f.a.dialogs[0]!.settle(true); await call;
	f.a.transcript.push(said({ role: 'assistant', content: 'Done.', stopReason: 'stop' })); f.a.idle = true; await f.a.fire('agent_settled'); await until(() => f.a.entries.some(e => (e.data as { wrapped?: number })?.wrapped), 'the milestone went out');
	await until(() => f.a.tokens.sb_closing, 'about to quit'); f.editor('/model'); await until(() => !f.a.tokens.sb_closing && /about a minute/.test(f.pane()), 'the picker holds the close');
	f.a.idle = false; await f.a.fire('agent_start'); await f.a.fire('message_start', { message: { role: 'custom', customType: work === 'monitor' ? 'pi-loop-monitor' : 'straw-boss-cards', content: 'x' } });
	if (work === 'todo') f.ledger.commit([{ id: 5, subject: 'Fix the footer', status: 'pending' }]);
	if (work === 'monitor') f.a.emit('monitor:started', { monitorId: '1', command: 'npm test' });
	if (work === 'child') {
		const art = join(f.root, 'sessions', 'artifacts', f.a.id, 'subagent-activity'); mkdirSync(art, { recursive: true });
		writeFileSync(join(art, 'kid1.json'), JSON.stringify({ phase: 'working' }));
		world.herdr.pane('wA:p1').agent_session = { value: f.file };
		world.herdr.addTab('wA:t55', 'kid', 'wA:p55');
		Object.assign(world.herdr.pane('wA:p55'), { agent: 'pi', agent_session: { value: join(f.root, 'sessions', 'kid_kid1.jsonl') }, agent_status: 'working' });
	}
	await f.answer(); await f.minute(); await until(() => f.a.stopped || f.refused().length, 'wrapped or refused');
	assert.equal(f.a.stopped, !reason); if (reason) { assert.match(f.refused().join(''), reason); assert.ok(!loadRecord(f.role)?.wrapped); }
	assert.equal(world.broker.delivered.filter(m => m.message.includes('wrapped up')).length, 1, 'only one milestone despite the notice');
});
test('sb’s own notice delays a close he asked for and never cancels it, also in the last second', async () => {
	for (const type of ['straw-boss-claims', 'straw-boss-cards', 'straw-boss-wrap', 'straw-boss-arm']) for (const last of [false, true]) {
		const w = await turn(); await w.wrap(); if (!last) w.editor.key('x', 'draft');
		if (last) { w.a.transcript.push(said({ role: 'assistant', content: 'Noted.', stopReason: 'stop' })); w.a.idle = true; await w.a.fire('agent_settled'); await until(() => loadRecord(w.role)?.park, 'about to quit'); } else await w.answer();
		w.a.idle = false; await w.a.fire('agent_start'); for (const customType of [type, 'sb-rules']) await w.a.fire('message_start', { message: { role: 'custom', customType, content: 'x' } });
		await new Promise(r => setTimeout(r, 80)); assert.equal(w.a.stopped, false); if (!last) w.editor.key('\x7f', '');
		await w.answer('Nothing to do.'); await w.parked(); await reset();
	}
	const b = await turn(); await b.wrap(); await b.a.fire('message_start', { message: { role: 'custom', customType: 'straw-boss-claims', content: 'x' } });
	await b.a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', content: 'FYI', details: { from: { name: 'Build' } } } }); await b.answer(); assert.match(b.refused()[0]!, /message from Build cancelled/);
});
test('a car handed over in the turn after the milestone is kept with the closed tab, so its return can bring the tab back', async () => {
	const row = (id: string) => ({ id, app: 'shop', head: id, ticket: 'none', landed: false }), cars = [row('car1')], make = world.agent.bind(world);
	world.agent = ((o: { deps?: { ask?: (r: { cmd: string; handoffs?: boolean }, x: unknown) => unknown } }) => {
		const ask = o.deps?.ask; if (ask) o.deps!.ask = (r, x) => r.cmd === 'cars-rows' ? Promise.resolve({ ok: true, cars: [], receipts: r.handoffs ? [...cars] : undefined }) : ask(r, x);
		return make(o as never);
	}) as typeof world.agent;
	const f = await turn(); f.ledger.commit([]); const call = f.wrap({ summary: 'Done.' }); await until(() => f.a.dialogs.length, 'the wrap asks him'); f.a.dialogs[0]!.settle(true); await call;
	f.a.transcript.push(said({ role: 'assistant', content: 'Done.', stopReason: 'stop' })); f.a.idle = true; await f.a.fire('agent_settled');
	await until(() => f.a.tokens.sb_closing, 'about to quit'); f.editor('/model'); await until(() => !f.a.tokens.sb_closing, 'the picker holds the close');
	f.a.idle = false; await f.a.fire('agent_start'); await f.a.fire('message_start', { message: { role: 'custom', customType: 'straw-boss-cards', content: 'x' } });
	cars.push(row('car2'));
	await f.answer(); await f.minute(); await until(() => f.a.stopped, 'wrapped'); await f.a.stop('quit');
	assert.deepEqual((loadRecord(f.role)?.ended as { cars?: string[] } | undefined)?.cars, ['car1', 'car2']);
});

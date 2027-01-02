import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Factory, confirm, ready } from './factory-world.ts';
import { until, World } from './fakes.ts';
import { artifacts } from '../src/netdata.ts';
import { attachLedger } from './ledger-fake.ts';
import { receiptId } from '../src/train/cars.ts';
import { runTrain } from '../src/server/traincmds.ts';
import { carBranches } from '../src/server/wrapprune.ts';
import { mayOffer } from '../src/pool/dispatch.ts';
import { claimItem, finishItem, missingAcceptance, returnItem } from '../src/pool/store.ts';
import { loadRecord, recordPath } from '../src/roles.ts';
import { checkParked } from '../src/server/parkwatch.ts';
import { slipsOf } from '../src/sliptodo.ts';
import { HOUR, main, scene, type Scene, TOWER } from './car-scene.ts';
import { SHA_A as A, SHA_B as B, slip } from './train-fixtures.ts';

const code = '2026-12-26-a', author = 'beefface-0000-4000-8000-000000000000', worlds: Scene[] = [];
afterEach(() => worlds.splice(0).forEach(t => t.w.done()));
async function world(lead?: string) {
	const duty = { lead }, t = await scene({ duty }); worlds.push(t);
	if (lead) t.live.add(lead);
	const m = await main(t, author), file = join(t.w.root, 'how to check.md');
	writeFileSync(file, 'Open the list as a reader. Expect the saved row.');
	async function receive(head = A, step = 'verify saved row', legacy = false) {
		const id = m.tasks().length + 1;
		await m.call({ action: 'create', subject: `T-15 change ${id}` });
		await m.call({ action: 'update', id, status: 'in_progress' });
		m.send(head, { then: step, todo: `#${id}`, ...(!legacy && { handoff: file }) });
		await t.set('received', head, 'web', { train: code });
		await m.look(); await t.tick();
	}
	return { t, m, file, duty, receive };
}

test('train check and new senders require a readable file and give the template, not a password', async () => {
	const { t, file } = await world(), cwd = t.project, path = join(cwd, 'slip');
	mkdirSync(join(cwd, '.straw-boss'), { recursive: true });
	writeFileSync(join(cwd, '.straw-boss/apps.json'), JSON.stringify({ apps: [{ name: 'web', dir: '.', integration: { base: 'main' } }] }));
	const send = slipsOf({ rides: async () => new Set(), todos: () => [], me: () => author });
	for (const name of [undefined, 'relative', join(cwd, 'missing'), cwd, file]) {
		const text = `${slip({ accept: 'none' })}\nthen: check result${name ? `\nhandoff: ${name}` : ''}`;
		writeFileSync(path, text); let out = '';
		const result = await runTrain({ sub: 'check', accept: 'none', slip: path }, { cwd, stateDir: cwd, env: {}, out: x => out += x, err: () => {}, hasCommit: () => true, remoteTip: () => ({ sha: A }) });
		assert.equal(result, name === file ? 0 : 2, out);
		if (name !== file) { assert.match(out, /handoff:.*password.*expected.*rollback.*approvals.*ticket.*session/i); await assert.rejects(send(text), /handoff:/); }
		else assert.match((await send(text)).message, /handoff:/);
	}
	for (const then of ['', '\nthen: none']) {
		const text = `${slip({ accept: 'none', coordinator: author })}${then}\nhandoff: ${file}`;
		await assert.rejects(send(text), /then:.*handoff:/s);
		t.slip(text, author); await assert.rejects(t.set('received', A), /then:.*handoff:/s);
		assert.equal(t.lives().length, 0);
	}
	const forwarded = await send(`${slip({ coordinator: author, accept: 'none' })}\nthen: inspect page\nhandoff: ${file}`);
	t.slip(forwarded.message, author); unlinkSync(file);
	await assert.rejects(t.set('received', A), /handoff:/);
	assert.equal(t.lives().length, 0, 'no receipt when the server cannot keep a copy');
});

test('receipt releases the author, a restart before posting keeps both cars and both targets in one item', async () => {
	const { t, m, file, receive, duty } = await world('lead');
	await receive(); await receive(B, 'check filters');
	assert.ok(m.tasks().every(task => task.status === 'completed'));
	const copy = t.lives()[0]!.file.handoff!;
	assert.ok(copy && copy !== file); unlinkSync(file);
	assert.match(readFileSync(copy, 'utf8'), /saved row/);
	m.wrap(); await t.set('landed', A); await t.tick(); assert.equal(t.items().length, 0);
	await t.set('landed', B);
	// The deployment guard owns verified; supply its two-target read-back in this transport fixture.
	for (const l of t.lives()) {
		const end = l.file.states.at(-1)!;
		end.verified = ['stage', 'preview'];
		t.w.cars.book.updateTodo(l.project, l.key, end, () => {}); // include the simulated read-back in the sealed copy
	}
	await t.restart(); await t.tick(); await t.tick();
	assert.equal(t.items().length, 1);
	const item = t.items()[0]!, body = item.task.description!;
	for (const word of ['stage', 'preview', 'verify saved row', 'check filters', copy]) assert.ok(body.includes(word), word);
	assert.equal(t.sent.filter(s => s.to === 'lead' && s.text.includes(item.id)).length, 1);
	assert.ok(!t.sent.some(s => s.to === author && /landed/.test(s.text)));
	t.live.delete('lead'); t.live.add(duty.lead = 'next'); await t.tick();
	assert.ok(t.sent.some(s => s.to === 'next' && s.text.includes(item.id)));
	assert.equal(mayOffer(item, author, TOWER, x => [x], t.w.now()), 'a car author cannot accept this landing');
	await t.look(); await t.tick(2 * HOUR); await t.look(); await t.restart(); await t.tick();
	assert.ok(!t.sent.some(s => s.to === TOWER && s.text.includes(item.id)), 'only the lead places an outstanding acceptance');
	const board = () => t.w.cars.book.acceptances().get(`acme/${code}`)!;
	assert.equal(board().late, true);
	assert.equal(t.sent.filter(s => s.to === 'next' && /unclaimed/i.test(s.text)).length, 1);
	assert.equal(t.items().length, 1);
	const take = (by: string) => claimItem(t.w.stateDir, t.key, item.id, { by, now: t.w.now() });
	assert.ok('refusal' in take(author)); const got = take('next'); assert.ok('n' in got);
	await t.tick(); assert.equal(board().by, 'next'); assert.equal(board().state, 'checking');
	returnItem(t.w.stateDir, t.key, item.id, { n: got.n, now: t.w.now(), why: 'missing row on preview' });
	await t.look(); await t.tick(); assert.equal(board().state, 'failed');
	assert.ok(!t.sent.some(s => s.to === TOWER && s.text.includes(item.id)), 'only the lead places a failed acceptance');
	assert.ok(t.sent.some(s => s.to === 'next' && s.text.includes('missing row on preview')));
	const retry = take('next'); assert.ok('n' in retry);
	assert.equal(finishItem(t.w.stateDir, t.key, item.id, { n: retry.n, now: t.w.now() }), undefined);
	assert.equal(finishItem(t.w.stateDir, t.key, item.id, { n: retry.n, now: t.w.now(), why: 'checked independently', evidence: [{ command: 'preview and backstage', result: 'pass' }] }), undefined);
	assert.match(missingAcceptance(item, [{ command: 'preview and backstage', result: 'pass' }])!, /stage$/);
	assert.equal(missingAcceptance(item, [{ command: 'preview', result: 'pass' }, { command: 'stage', result: 'pass' }]), undefined);
	assert.match(missingAcceptance(item, [{ command: 'stage ok', result: 'pass' }, { command: 'stage broken', result: 'fail' }, { command: 'preview', result: 'pass' }])!, /stage$/);
	assert.match(missingAcceptance(item, [{ command: 'stage and preview', result: 'pass' }, { command: 'STAGE broken', result: 'fail' }, { command: 'preview', result: 'pass' }])!, /stage$/);
	assert.equal(missingAcceptance(item, [{ command: '已在STAGE驗收 https://Preview.example.test', result: 'pass' }]), undefined);
	const done = finishItem(t.w.stateDir, t.key, item.id, { n: retry.n, now: t.w.now(), evidence: [{ command: 'independent reader checked stage and preview', result: 'pass', at: new Date(t.w.now()).toISOString() }] });
	assert.equal(done?.state, 'done'); await t.tick(); assert.equal(t.items().length, 1);
	assert.equal(board().state, 'accepted'); assert.equal(t.items()[0]!.task.evidence?.length, 1);
});

test('no lead: tower places it. Busy sender keeps other work and only the old slip comes back', async () => {
	const { t, m, receive } = await world(); await receive(); await receive(B, 'legacy action', true);
	await m.call({ action: 'create', subject: 'another task' });
	await t.set('landed', A); await t.set('landed', B); await m.look(); await t.tick(); await t.tick(180_000);
	assert.equal(m.task(3).status, 'pending');
	assert.equal(m.tasks().filter(x => x.subject.includes('legacy action')).length, 1);
	assert.ok(!m.tasks().some(x => x.subject.includes('verify saved row')));
	assert.ok(t.sent.some(s => s.to === TOWER && s.text.includes(t.items()[0]!.id)));
});

test('the idle main checks its receipt, wraps without a dialog and retains only the car role; other work prevents a wrap', async () => {
	const { t, m, receive } = await world('lead'); await receive();
	await receive(B, 'inspect update');
	const w = new Factory(); w.stateDir = t.w.stateDir;
	writeFileSync(join(w.stateDir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false } }));
	const questions: object[] = [{ mine: true, subject: 'Confirm the change' }], towers: object[] = [];
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers } : r.cmd === 'asks-rows' ? { ok: true, rows: questions } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const a = await w.tab(author, 1, 'coordinator', [...m.tasks(), { ...ready, id: 3 }]);
		writeFileSync(a.file!, JSON.stringify({ type: 'session', id: author, cwd: t.project }) + '\n');
		questions.length = 0;
		await w.look(11, author); assert.ok(!a.stopped);
		a.entries.push({ customType: 'todo/v1', data: { v: 1, tasks: m.tasks(), nextId: 3 } });
		questions.push({ mine: true, subject: 'Confirm the change' });
		await w.look(1, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')));
		questions.length = 0;
		towers.push({ workspace: 'wA', label: 'Alpha', waits: [{ id: 'W7', text: 'question', state: 'open', card: { type: 'action', from: { id: author, name: 'Author', role: 'main' } } }] });
		await w.look(1, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')), 'open card');
		towers.length = 0;
		const children = join(artifacts(a.file!), 'subagent-activity'); mkdirSync(children, { recursive: true });
		writeFileSync(join(children, 'child.json'), JSON.stringify({ phase: 'working' }));
		w.herdr.addTab('wA:t5', 'child', 'wA:p5');
		Object.assign(w.herdr.pane('wA:p5'), { agent: 'pi', agent_session: { value: join(w.stateDir, 'time_child.jsonl') }, agent_status: 'working' });
		await w.look(1, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')), 'running child');
		unlinkSync(join(children, 'child.json'));
		await w.look(1, author);
		assert.ok(w.broker.delivered.some(msg => msg.to === 'tower-wA' && msg.message.includes(A) && msg.message.includes('wrapped up')));
		await until(() => a.stopped, 'automatic car wrap'); await a.stop(); assert.equal(confirm(a).length, 0);
		const role = () => loadRecord(recordPath(w.stateDir, a.file!));
		assert.equal(role()?.ended?.reason, 'handed-over-car');
		assert.deepEqual(role()?.ended?.cars, t.lives().map(l => receiptId(l.file)));
		assert.ok(carBranches(t.w.dir, t.w.now()).has(t.lives()[0]!.file.car.branch));
		t.live.delete(author); t.wrapped.add(author);
		await t.set('landed', A); await t.tick();
		assert.equal(role()?.ended?.cars?.length, 1);
		await t.set('returned', B); await t.restart(); await t.tick();
		assert.equal(t.items().length, 1); assert.ok(t.sent.some(s => s.to === 'lead' && s.text.includes(t.items()[0]!.id)));
		assert.ok(t.items()[0]!.task.description?.includes(t.lives().find(l => l.file.car.head === A)!.file.handoff!));
		assert.equal(carBranches(t.w.dir, t.w.now()).size, 0);
		assert.match(role()?.park?.wake ?? '', /gate red/);
		await reopenOnce(t, a.file!);
	} finally { await w.stopAll(); }
});

test('CH2-F003: explicit wrap after a reload keeps an open receipt even without local slip or todo history', async () => {
	const { t } = await world('lead'), w = new Factory();
	const text = `${slip({ coordinator: author, accept: 'none' })}\nthen: none\ntodo: none`;
	const send = slipsOf({ rides: async () => new Set(), todos: () => [], me: () => author });
	t.slip((await send(text)).message, author); await t.set('received', A); await t.tick();
	try {
		w.carReply = async r => r.cmd === 'cars-rows' ? (await t.w.call(r)) ?? { ok: false } : { ok: true, rows: [], towers: [], watches: [] };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start(); const a = await w.tab(author, 1, 'coordinator', []);
		const wrap = a.tool('boss_wrap', { summary: 'Handed over.' });
		await until(() => a.dialogs.length, 'wrap confirmation'); a.dialogs.at(-1)!.settle(true); await wrap;
		await until(() => a.stopped, 'explicit wrap'); await a.stop();
		assert.deepEqual(loadRecord(recordPath(w.stateDir, a.file!))?.ended?.cars, t.lives().map(l => receiptId(l.file)));
	} finally { await w.stopAll(); }
});

test('a receipt leaves a separate date wait parked, not wrapped or posted', async () => {
	const { t, m, receive } = await world('lead'); await receive();
	const w = new World(), root = t.w.root, cwd = t.project; let now = Date.now();
	const file = join(root, 'sessions', `time_${author}.jsonl`), looks: (() => Promise<void>)[] = [];
	mkdirSync(join(root, 'sessions'), { recursive: true });
	writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: author, cwd }) + '\n');
	w.herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	try {
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const a = w.agent({ id: author, name: 'Build window', pane: 'wA:p1', tab: 'wA:t1', ui: true,
			env: { PI_CODING_AGENT_DIR: root }, deps: { now: () => now, idleLook: f => (looks.push(f), () => {}),
				ask: async r => r.cmd === 'cars-rows' ? (await t.w.call(r)) ?? { ok: false } : { ok: true, rows: [], watches: [], towers: [] } } });
		a.cwd = cwd; a.file = file;
		const ledger = attachLedger(a, join(w.stateDir, 'moves'));
		await a.start(); await a.call('boss_promote'); writeFileSync(join(w.stateDir, 'config.json'), '{}');
		const untilAt = now + 4 * HOUR;
		ledger.commit([...m.tasks(), { id: 2, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'timer', until: new Date(untilAt).toISOString() } }]);
		await a.fire('input', { source: 'interactive', text: 'Fix the header.' });
		a.transcript.push({ type: 'message', message: { role: 'user', timestamp: now, content: 'Fix the header.' } }, { type: 'message', message: { role: 'assistant', stopReason: 'error', content: [] } });
		await a.fire('agent_settled', {}); now += HOUR; await looks.at(-1)!(); assert.ok(!a.stopped);
		a.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: 'Done.' } }); await a.fire('agent_settled', {});
		now += 9 * 60_000; await looks.at(-1)!(); assert.ok(!a.stopped);
		now += 60_000; await looks.at(-1)!();
		await until(() => a.stopped, 'park after the receipt'); await a.stop();
		const role = loadRecord(recordPath(w.stateDir, file));
		assert.equal(role?.ended?.reason, 'parked'); assert.equal(role?.park?.until, untilAt); assert.match(role?.park?.why ?? '', /^Build window/, 'its own wait is named, as when sb pauses it without a car');
		assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up'))); assert.equal(t.items().length, 0);
	} finally { await w.stopAll(); }
});

test('a new slip with then: none hands over even without a todo; a fast landing needs no role or dispatch', async () => {
	const { t } = await world('lead'), w = new Factory();
	const text = `${slip({ coordinator: author, accept: 'none' })}\nthen: none\ntodo: none`;
	const sent = await slipsOf({ rides: async () => new Set(), todos: () => [], me: () => author })(text);
	assert.match(sent.message, /handoff: none/);
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'asks-rows' ? { ok: true, rows: [] } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const a = await w.tab(author, 1, 'coordinator');
		t.slip(sent.message, author);
		await a.fire('tool_result', { toolName: 'call_tower', input: { why: 'shared', message: text }, isError: false });
		await w.look(1, author); assert.ok(!a.stopped);
		await t.set('received', A, 'web', { train: code }); await t.set('landed', A); await t.tick();
		await w.look(8, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')));
		await a.fire('input', { source: 'interactive', text: 'Question' });
		a.transcript.push({ type: 'message', message: { role: 'user', content: 'Question', timestamp: w.now } }, { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: 'Done.' } });
		await w.look(29, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')));
		await a.fire('agent_settled', {}); await w.look(9, author);
		assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')));
		await w.look(1, author);
		assert.ok(w.broker.delivered.some(msg => msg.to === 'tower-wA' && msg.message.includes(A) && msg.message.includes('wrapped up')));
		await until(() => a.stopped, 'automatic wrap after fast landing'); await a.stop();
		assert.equal(loadRecord(recordPath(w.stateDir, a.file!)), undefined); assert.equal(t.items().length, 0);
	} finally { await w.stopAll(); }
});

test('F005: the second slip is not even forwarded yet; keep its author open after the quiet period', async () => {
	const { t, m, receive } = await world('lead'); await receive(); const w = new Factory();
	try {
		w.carReply = async r => r.cmd === 'boss-waits' ? { ok: true, auto: { on: false }, towers: [] } : r.cmd === 'asks-rows' ? { ok: true, rows: [] } : (await t.w.call(r)) ?? { ok: false };
		await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
		const a = await w.tab(author, 1, 'coordinator', m.tasks());
		const second = `${slip({ head: B, coordinator: author, accept: 'none' })}\nthen: none\ntodo: none`;
		await a.fire('tool_result', { toolName: 'call_tower', input: { why: 'shared', message: second }, isError: false });
		await w.look(40, author); assert.ok(!w.broker.delivered.some(msg => msg.message.includes('wrapped up')));
	} finally { await w.stopAll(); }
});

test('a returned second car reopens the wrapped conversation once, never for its landed sibling', async () => {
	const { t, m, receive } = await world('lead'); await receive(); await receive(B);
	m.wrap(); m.record({ ended: { at: t.w.now(), reason: 'handed-over-car', cars: t.lives().map(l => receiptId(l.file)) }, wrapped: t.w.now() });
	writeFileSync(m.file, JSON.stringify({ type: 'session', id: author, cwd: t.project }) + '\n');
	const path = recordPath(t.w.stateDir, m.file);
	await t.set('landed', A); await t.tick(); assert.ok(existsSync(path));
	await t.set('returned', B); await t.tick(); await t.restart(); await t.tick();
	const record = loadRecord(path)!;
	assert.match(record.park?.wake ?? '', /gate red/); assert.ok(record.park?.wake?.includes(B.slice(0, 12)));
	await reopenOnce(t, m.file); assert.ok(t.sent.some(s => s.to === 'lead' && /gate red/.test(s.text)));
	assert.equal(t.sent.filter(s => s.to === author && /gate red/.test(s.text)).length, 0);
});

async function reopenOnce(t: Scene, file: string) {
	const calls: string[] = [];
	for (let i = 0; i < 2; i++) {
		const record = { ...loadRecord(recordPath(t.w.stateDir, file))!, file };
		await checkParked({ stateDir: t.w.stateDir, now: t.w.now, recovering: () => false, notice: () => false,
			parking: { red: () => false, answered: () => false, revive: async (_, r) => calls.push(r.session) } },
			[{ file, session: author, record, verdict: { state: 'quit', reason: 'parked' } }], []);
	}
	assert.deepEqual(calls, [author]);
}

import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../src/server/cli.ts';
import { ServerWorld } from './server-world.ts';
import { until, World } from './fakes.ts';

const at = '2026-12-24T06:01:02.000Z';
const task = { id: 1, subject: 'Finish MP-721', status: 'completed', uid: 't_abcdefghij', description: '珍珠奶茶'.repeat(250), metadata: { result: 'landed' } };
const message = (message: object) => ({ type: 'message', message });
const result = (toolName: string, details: object, toolCallId = 'q') => message({ role: 'toolResult', toolName, toolCallId, details, isError: false, content: [{ type: 'text', text: 'CANARY' }] });
const form = (content: string) => ({ type: 'custom_message', customType: 'better-show', content });
const snapshot = (tasks: object[]) => ({ type: 'custom', customType: 'todo/v1', data: { v: 1, tasks, nextId: 50, sessionId: 'main' } });
const main = { type: 'custom_message', customType: 'straw-boss', details: { briefed: { name: 'main' } } };
function session(sw: ServerWorld, id: string, entries: object[]) {
	const dir = join(sw.root, 'agent', 'sessions', '--fruit--');
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${at.replaceAll(':', '-')}_${id}.jsonl`);
	writeFileSync(file, [{ type: 'session', id, cwd: join(sw.root, 'fruit') }, ...entries].map((e, i) => JSON.stringify({ timestamp: at, id: `e${i}`, ...e })).join('\n') + '\n');
	return file;
}
async function past(sw: ServerWorld, ...args: string[]) {
	let out = '', err = '';
	const code = await run(['past', ...args], { env: sw.env, ctx: sw.ctx(), out: s => { out += s; }, err: s => { err += s; } });
	assert.equal(code, 0, err.slice(0, 150));
	return out;
}
const rows = (dir: string) => readdirSync(join(dir, 'past')).filter(f => f.endsWith('.jsonl')).flatMap(f => readFileSync(join(dir, 'past', f), 'utf8').trim().split('\n').map(line => JSON.parse(line)));

test('fill counts without writing, resumes through the server and keeps only answered fields, completed tasks and accepted wraps', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const answers = [{ questionIndex: 0, question: 'Buy tea?', kind: 'multi', selected: ['紅茶', '綠茶'], answer: '微糖', preview: 'CANARY' }];
	const done = snapshot([task, { ...task, uid: 't_deletedabc', id: 2, status: 'deleted', subject: 'CANARY' }]);
	const file = session(sw, 'main', [main, done, done, message({ role: 'user', content: 'CANARY' }),
		result('ask_user_question', { answers, cancelled: false }), result('ask_user_question', { answers, cancelled: true }, 'cancel'),
		form('User submitted a form in the HTML review pane:\n- size: large'), form('CANARY'),
		message({ role: 'assistant', content: [{ type: 'toolCall', name: 'boss_wrap', id: 'w', arguments: { summary: 'All shipped' } }] }),
		result('boss_wrap', { wrapped: true }, 'w'), result('boss_wrap', { wrapped: false }, 'other'),
		snapshot([{ ...task, id: 3, uid: 't_secretabcd', subject: 'Secret task', description: 'a'.repeat(850) + ' password=CANARY019', metadata: { result: 'CANARY' } }]),
		{ type: 'custom', customType: 'todo/delta-v1', data: { v: 1, base: 'e12', sessionId: 'main', nextId: 50, changes: [{ id: 4, status: 'completed', uid: 't_klmnopqrst', subject: 'From delta' }] } },
	]);
	session(sw, 'child', [{ ...done, data: { ...done.data, parent: { session: 'main', item: task.uid } } }, form('User picked "CANARY".')]);
	const preview = JSON.parse(await past(sw, 'fill', '--dry-run'));
	assert.deepEqual([preview.todos, preview.wraps, preview.answers], [3, 1, 2]);
	assert.equal(existsSync(join(sw.stateDir, 'past')), false);
	await (await sw.start({ gui: false })).handle.ready;
	const filled = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([filled.todos, filled.wraps, filled.answers], [3, 1, 2]);
	const month = join(sw.stateDir, 'past', '2026-12.jsonl');
	if (process.platform !== 'win32') assert.equal(statSync(month).mode & 0o777, 0o600);
	const first = readFileSync(month, 'utf8');
	assert.doesNotMatch(first, /CANARY/);
	assert.match(first, /Secret task/); assert.match(first, /紅茶.*綠茶.*微糖/); assert.match(first, /size: large/);
	assert.equal(rows(sw.stateDir).find(r => r.uid === task.uid).text.length, 800);
	assert.match(await past(sw, 'shipped'), /2026-12-24.*fruit.*main.*All shipped/);
	const again = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([again.todos, again.wraps, again.answers], [0, 0, 0]);
	assert.equal(readFileSync(month, 'utf8'), first);
	appendFileSync(file, JSON.stringify({ ...form('User picked "小杯" for "份量".'), timestamp: at, id: 'new' }) + '\n');
	assert.equal(JSON.parse(await past(sw, 'fill')).answers, 1);
	assert.equal(rows(sw.stateDir).length, 7);
});

test('the durable wrap mark may precede a quit with no result; only confirmed dialog replies survive', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const call = (name: string, id: string, args: object) => message({ role: 'assistant', content: [{ type: 'toolCall', name, id, arguments: args }] });
	const answer = (id: string, boss: string) => message({ role: 'toolResult', toolName: 'call_tower', toolCallId: id, details: { boss }, content: [{ type: 'text', text: `The boss chose: "yellow". This is the boss's answer, asked in this pane; nothing was sent to the tower.` }] });
	session(sw, 'offline', [main, call('call_tower', 'a', { boss: { question: 'Which colour?' } }), answer('a', 'answered'),
		call('call_tower', 'b', { boss: { question: 'CANARY' } }), answer('b', 'unconfirmed'),
		call('boss_wrap', 'wrap', { summary: 'Ready to ship' }), { type: 'custom', customType: 'straw-boss', data: { wrapped: Date.parse(at) } }]);
	await (await sw.start({ gui: false })).handle.ready;
	const counts = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([counts.wraps, counts.answers], [1, 1]);
	assert.match(await past(sw, 'yellow'), /Which colour\?.*yellow/);
	assert.doesNotMatch(JSON.stringify(rows(sw.stateDir)), /CANARY/);
});

test('a main can finish and quit offline: startup drains its work once, even across a replay', async t => {
	const sw = new ServerWorld(), world = new World(); t.after(async () => { await world.stopAll(); await sw.close(); });
	mkdirSync(sw.stateDir, { recursive: true });
	writeFileSync(join(sw.stateDir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false } }));
	const deps = { stateDir: sw.stateDir, server: null };
	const tower = world.tower('tower-wA', 'wA:t9', 'wA:p9', false, deps);
	await tower.start();
	const a = world.agent({ id: 'main', pane: 'wA:p1', tab: 'wA:t1', deps, ui: true });
	await a.start(); await a.promote();
	for (let i = 0; i < 2; ++i) a.emit('todo:changed', { v: 1, sessionId: 'main', tasks: [task, { ...task, uid: 't_deletedabc', status: 'deleted' }] });
	const wrap = a.tool('boss_wrap', { summary: 'Proof delivered' });
	await until(() => a.dialogs.length === 1, 'asked before wrapping');
	a.dialogs[0]!.settle(true);
	assert.equal(((await wrap).details as { wrapped: boolean }).wrapped, true);
	assert.equal(existsSync(join(sw.stateDir, 'past')), false);
	const inbox = join(sw.stateDir, 'past-inbox'), queued = readdirSync(inbox);
	assert.equal(queued.length, 2);
	writeFileSync(join(inbox, 'abcd.json'), readFileSync(join(inbox, queued[0]!))); // a lost acknowledgement
	assert.ok(await (await sw.start({ gui: false })).handle.ready);
	assert.deepEqual(rows(sw.stateDir).map(r => r.kind).sort(), ['todo', 'wrap']);
	assert.match(JSON.stringify((await tower.tool('find_past', { query: 'delivered' })).content), /Proof delivered/);
});

test('local main searches old daily bullets and recent work: weighted words, filters, safe snippets and the byte ceiling', async t => {
	const sw = new ServerWorld(), world = new World(); t.after(async () => { await world.stopAll(); await sw.close(); });
	const daily = join(sw.root, 'agent', 'memory', 'daily'); mkdirSync(daily, { recursive: true });
	writeFileSync(join(daily, '2026-10-09.md'), '- old bananas\n- secret token=CANARY123\n- old bananas and pears\n');
	const dir = join(sw.stateDir, 'past'); mkdirSync(dir, { recursive: true });
	const data = Array.from({ length: 14 }, (_, i) => JSON.stringify({ v: 1, at: Date.parse(at), session: 'session-' + i, project: i === 1 ? 'home' : 'away', kind: 'todo', title: i === 1 ? 'green bananas' : 'bananas', text: '茶🥤'.repeat(300) }));
	writeFileSync(join(dir, '2026-12.jsonl'), data.join('\n') + '\n{"torn":');
	const a = world.agent({ id: 'main', tab: 'wA:t1', pane: 'wA:p1', env: { PI_CODING_AGENT_DIR: sw.env.PI_CODING_AGENT_DIR! }, deps: { stateDir: sw.stateDir, server: null, now: () => Date.parse(at) } });
	await a.start(); await a.promote();
	const find = async (query: string, other = {}) => ((await a.tool('find_past', { query, ...other })).content[0] as { text: string }).text;
	assert.match(await find('BANANAS green pears'), /green bananas/);
	assert.doesNotMatch(await find('bananas', { kinds: ['daily'], limit: 1 }), /CANARY|session-1|\n.*old/);
	assert.match(await find('pears'), /2026-10-09.*pears/);
	assert.doesNotMatch(await find('old', { days: 2 }), /old bananas/);
	assert.doesNotMatch(await find('CANARY'), /CANARY/);
	assert.doesNotMatch(await find('茶', { project: 'home' }), /away/);
	const many = await find('茶', { limit: 12 });
	assert.match(many, /茶/); assert.doesNotMatch(many, /�/); assert.ok(Buffer.byteLength(many) <= 2048);
	assert.equal(await run(['past', 'bananas'], { env: { ...sw.env, SB_TURN_REMOTE: '1' }, err: () => {} }), 1);
});

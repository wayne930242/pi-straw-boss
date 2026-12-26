import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerLinkGuard } from '../src/pool/linkguard.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { snapshotOfBranch } from '../src/todo.ts';
import type { LedgerChange } from '../src/todoledger.ts';
import { World, type Agent } from './fakes.ts';

interface Guard { v: number; id: string; imports: boolean; moves: boolean; check(change: LedgerChange): string | undefined }
interface Namespace { v: number; ns: string; validate(value: unknown, task: unknown, op: string): string | undefined }
const task = (id: number, waitsOn?: string, status = 'pending') => ({ id, subject: 'ship', status, metadata: { waitsOn } });
const change = (op: LedgerChange['op'], params: LedgerChange['params'], after: unknown[], before: unknown[] = []): LedgerChange =>
	({ op, params: { action: op, ...params }, before, after, sessionId: 'main', cwd: '/work' });
const create = (waitsOn: string) => change('create', { subject: 'ship', waitsOn }, [task(1, waitsOn)]);

test('a delegated box refuses 13 silent waits and dead links, bounds prose, preserves imports and unrelated updates', async () => {
	let check!: Guard['check'];
	const now = Date.now(), until = new Date(now + 86400000).toISOString();
	registerLinkGuard({ emit: (_event, data) => { check = (data as Guard).check; } }, {
		active: () => true, now: () => now, known: async links => links.every(l => l === 'wait:123456abcdef'),
	});
	assert.match(String(await check(change('create',{subject:'x',until:new Date(now+86400001).toISOString()},[]))), /24 h/);
	assert.equal(await check(change('update',{id:1,waitsOn:null},[{...task(1),metadata:{until:new Date(now+7*86400000).toISOString()}}])),undefined);
	for (let i=0;i<13;i++) assert.match(String(await check(create(`person ${i}`))), /call_tower.*blocked.*wait:/);
	for (const link of ['car:1234567','item:p_abcdefghij','ticket:EX-1','todo:12345678#1','train:2026-01-01-a','release:demo/test@1','wait:000000000000']) assert.match(String(await check(create(link))), /24 h/, link);
	assert.equal(await check(create('wait:123456abcdef')), undefined);
	assert.equal(await check(create('monitor:12345678-1234-4000-8000-123456789abc')), undefined);
	assert.match(String(await check(create('monitor:missing'))), /24 h/);
	assert.equal(await check(change('create',{subject:'x', waitsOn:'someone', until},[])), undefined);
	assert.match(String(await check(change('create',{subject:'x', waitsOn:'someone', until:new Date(now+86400001).toISOString()},[]))), /24 h/);
	assert.equal(await check(change('create',{action:'import',tasks:[task(1,'old')]},[])), undefined);
	assert.equal(await check(change('update',{id:1,subject:'new'},[task(1,'old')])), undefined);
	assert.match(String(await check(change('update',{id:1,until:null},[task(1,'old')]))), /24 h/);
});

// The ledger hears only registrations emitted after it loads (CONTRACT §4).
function registrations(agent: Agent, since = 0) {
	return agent.emitted.slice(since).flatMap(([event, data]) => {
		const entry = data as Guard;
		return event === 'todo:guard' && entry.v === 1 && entry.id === 'sb-wait-links' ? [entry] : [];
	});
}

for (const first of ['ledger', 'sb']) test(`todo waitsOn with ${first} first: only a known initial prefix opts into a whole list`, () => {
	const a = new World().agent({ id: 'main', pane: 'p1' });
	const since = first === 'ledger' ? 0 : a.emitted.length;
	if (first === 'sb') a.emit('todo:ready', { v: 1 });
	const heard = registrations(a, since);
	assert.equal(heard.length, 1, 'one wait guard reaches the ledger');
	const { check, imports, moves } = heard[0]!;
	assert.deepEqual([imports, moves], [true, true], 'without opt-ins the ledger refuses transfers before calling the guard');
	for (const value of ['car:zz', '  car:817d7ebf1 later', 'todo:t_abcdefghij\nother:x', 'ticket:', 'train:bad', 'item:bad', 'release:app']) {
		const reason = check(create(value));
		assert.ok(reason, value);
		for (const hint of ['car:<sha>', '7', '40', 'hex', 'train:', 'ticket:', 'release:', 'todo:', 'item:']) assert.ok(reason.includes(hint), reason);
	}
	for (const value of [
		' car:817D7EBF1\ttrain:2026-12-09-a item:p_abcdefghij todo:01a253b4#38 todo:t_abcdefghij ticket:org/repo#2 release:web/prod@1.2 ',
		'Wei Hung', 'CI', 'review: car:zz', 'after 817d7ebf1 2026-12-09-a',
	]) assert.equal(check(create(value)), undefined, value);
});

const legacy = 'train:2026-12-11-b — ready', old = task(2, legacy);
for (const [name, call] of [
	['snapshot import', change('create', { action: 'import', path: 'snapshot' }, [old])],
	['adoption', change('create', { action: 'import', session: 'former' }, [old])],
	['append import', change('create', { action: 'import', append: true, path: 'move' }, [task(1), old], [task(1)])],
	['status update', change('update', { id: 2, status: 'in_progress' }, [task(2, legacy, 'in_progress')], [old])],
	['bookkeeping', change('update', { id: 2, metadata: { herdr: { id: 'run' } } }, [old], [old])],
] as const) test(`F001: a legacy wait does not block ${name}`, () => {
	const a = new World().agent({ id: 'main', pane: 'p1' });
	// The ledger runs namespaces first, including on unchanged fields; even an import looks like a create.
	for (const [event, data] of a.emitted) {
		const ns = data as Namespace;
		if (event === 'todo:namespace' && ns.ns === 'waitsOn') assert.equal(ns.validate(legacy, call.after.at(-1), call.op), undefined);
	}
	assert.equal(registrations(a)[0]!.check(call), undefined);
});

test('F001: validate only the wait written, including batch members and metadata, with top-level waits taking precedence', () => {
	const a = new World().agent({ id: 'main', pane: 'p1' });
	const { check } = registrations(a)[0]!;
	for (const fields of [{ waitsOn: 'car:zz' }, { metadata: { waitsOn: 'car:zz' } }]) {
		const spec = { subject: 'ship', ...fields };
		assert.ok(check(change('create', spec, [task(1, 'car:zz')])));
		assert.ok(check(change('create', { tasks: [{ subject: 'build' }, spec] }, [task(1), task(2, 'car:zz')])));
		assert.ok(check(change('update', { id: 2, ...fields }, [task(2, 'car:zz')], [old])));
	}
	assert.equal(check(change('create', { subject: 'build' }, [old, task(3)], [old])), undefined);
	assert.equal(check(change('update', { id: 3, waitsOn: 'CI' }, [old, task(3, 'CI')], [old, task(3)])), undefined);
	const override = { waitsOn: 'CI', metadata: { waitsOn: 'car:zz' } };
	assert.equal(check(change('create', { subject: 'ship', ...override }, [task(1, 'CI')])), undefined);
	assert.equal(check(change('update', { id: 2, ...override }, [task(2, 'CI')], [old])), undefined);
	for (const fields of [{ waitsOn: null }, { metadata: { waitsOn: null } }, { ...override, waitsOn: null }]) {
		assert.equal(check(change('update', { id: 2, ...fields }, [task(2)], [old])), undefined);
	}
	for (const status of ['completed', 'deleted']) {
		assert.equal(check(change('update', { id: 2, status, waitsOn: legacy }, [task(2, undefined, status)], [old])), undefined);
	}
	assert.equal(check(change('move', { ids: [2], to: 'next' }, [task(2, undefined, 'deleted')], [old])), undefined);
	assert.equal(check(change('clear', {}, [], [old])), undefined);
});

test('F002: name only the first bad token and keep the diagnostic on one line', () => {
	const a = new World().agent({ id: 'main', pane: 'p1' });
	const { check } = registrations(a)[0]!;
	const reason = check(create('car:817d7ebf1\nlater train:oops'))!;
	assert.match(reason, /later/);
	assert.doesNotMatch(reason, /train:oops|\n/);
	assert.match(check(create('car:zz'))!, /car:zz/);
	const long = check(create(`car:1234567 other:\x1b${'x'.repeat(5000)}`))!;
	assert.doesNotMatch(long, /\x1b/);
	assert.ok(long.length < 600);
});

test('a child with the pool tool validates waits even without a pane; a plain pi outside Herdr stays inactive', () => {
	const w = new World();
	const child = w.agent({ id: 'worker', pane: '', outsideHerdr: true, env: { PI_SUBAGENT_ID: 'worker' } });
	assert.ok(child.tools.has('pool'));
	assert.ok(registrations(child)[0]?.check(create('car:zz')));
	assert.deepEqual(registrations(w.agent({ id: 'plain', pane: '', outsideHerdr: true })), []);
});

test('no ledger or an older event bus needs no fallback writer', () => {
	registerLinkGuard(undefined);
	registerLinkGuard({ on: (_channel, handler) => { handler({ v: 1 }); return () => {}; } });
	const sent: string[] = [];
	registerLinkGuard({ emit: channel => sent.push(channel) });
	assert.deepEqual(sent, ['todo:guard']);
	const a = new World().agent({ id: 'main', pane: 'p1' });
	const since = a.emitted.length;
	for (const data of [null, {}, { v: 2 }]) a.emit('todo:ready', data);
	assert.deepEqual(registrations(a, since), []);
});

test('old waits stay readable: infer whole heads and train codes in prose, never part of a broken list', () => {
	const tasks = ['Wei Hung', 'CI: 817D7EBF1 2026-12-09-a BUG-42', 'car:zz 817D7EBF1'].map((waitsOn, i) => task(i + 1, waitsOn));
	const data = { v: 1, tasks, nextId: 4 };
	const snapshot = snapshotOfBranch([{ type: 'custom', customType: 'todo/v1', data }]);
	assert.deepEqual(snapshot, data);
	const links = ['car:817d7ebf1', 'train:2026-12-09-a'];
	assert.deepEqual(waitIndexer()(snapshot, 50), { waits: [{ id: 2, inferred: true, links, since: Object.fromEntries(links.map(l => [l, 50])) }] });
});

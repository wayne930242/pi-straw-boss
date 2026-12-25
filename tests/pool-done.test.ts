import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { postItem, poolKey, readItem, claimItem, updateItem } from '../src/pool/store.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import {writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import { readBook } from '../src/server/logbook.ts';
import { ridingLinks } from '../src/todo/handed.ts';
import { attachLedger } from './ledger-fake.ts';

test('a release is scoped by app and env, monotone across restarts, and audited with the main’s identity', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); await m.start(); await m.promote();
	const release = 'release:v3/yuchiun-prod@1.66', r = await m.call('pool', { action: 'done', item: release });
	assert.deepEqual(r.result.details, { link: release, state: 'landed' });
	const told: string[] = [], deps = { stateDir: w.stateDir, now: Date.now, log: () => {}, live: () => new Set(['main-a']), tell: async () => true, tellTower: async () => false, tellHead: async () => false, waitDelivery: async () => ({ live: new Set(['main-a']), tell: async (_s: string, msg: string) => (told.push(msg), true), tower: async () => false }) };
	const cap = { v: 1 as const, session: 'main-a', doing: [], ready: [], open: 1, updated: Date.now(), waits: [{ id: 2, links: ['release:v3/yuchiun-prod@1.65', 'release:v3/yuchiun-prod@1.70', 'release:v3/dev@1.65'] }] };
	const pending=join(w.stateDir,'pool','_releases','pending'), bad='0'.repeat(36);await writeFile(join(pending,bad),'not JSON');
	await createPoolWatch(deps).tick([], [cap]); await createPoolWatch(deps).tick([], [cap]);
	assert.ok(!(await readdir(pending)).includes(bad),'bad receipt moved aside');
	assert.equal(told.length, 1); assert.match(told[0]!, /@1.65.*1 of 3/);
	assert.deepEqual(readBook(w.stateDir, Date.now()).entries.filter(e => e.text.includes(release)).map(e => e.from.id), ['main-a']);
});
test('only the poster or holder can finish an unimported item; imported work ends at its todo', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); m.cwd = w.stateDir; await m.start(); await m.promote();
	const post = (by: string) => postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by, task: { subject: 'render' } }); const own = post('session:main-a'), theirs = post('session:main-b'), key = poolKey(w.stateDir).key;
	const done = (item: string) => m.call('pool', { action: 'done', item });
	assert.equal((await done(own.id)).isError, false); assert.equal(readItem(w.stateDir, key, own.id)?.state, 'done');
	assert.equal((await done(theirs.id)).isError, true); claimItem(w.stateDir, key, theirs.id, { by: 'main-a', now: Date.now() });
	updateItem(w.stateDir, key, theirs.id, 1, x => ({ ...x, claim: { ...x.claim!, imported: Date.now() } })); assert.equal((await done(theirs.id)).isError, true); assert.equal(readItem(w.stateDir,key,theirs.id)?.state,'claimed');
});
test('RV-F006: pool done on an unheld open item ends it done in one write, with no claim on the way (row 18)', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); m.cwd = w.stateDir; await m.start(); await m.promote();
	const own = postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by: 'session:main-a', task: { subject: 'render' }, until: Date.now() + 3600_000 }), key = poolKey(w.stateDir).key;
	assert.equal((await m.call('pool', { action: 'done', item: own.id })).isError, false);
	const it = readItem(w.stateDir, key, own.id)!;
	assert.deepEqual([it.state, it.claims, it.claim, it.history.map(h => h.what)], ['done', undefined, undefined, ['posted', 'done']]);
});
/** A main holding an item it imported, with the ledger's own writes. */
async function holder(t: import('node:test').TestContext) {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); m.cwd = w.stateDir;
	const ledger = attachLedger(m, join(w.stateDir, 'moves')); await m.start(); await m.promote();
	const key = poolKey(w.stateDir).key, it = postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by: 'session:main-b', task: { subject: 'ship the fix' } });
	const got = claimItem(w.stateDir, key, it.id, { by: 'main-a', now: Date.now() }); assert.ok(!('refusal' in got));
	assert.equal((await m.call('todo', { action: 'import', path: got.file, append: true })).isError, false);
	assert.ok(readItem(w.stateDir, key, it.id)!.claim!.imported);
	const done = (why?: string) => m.call('pool', { action: 'done', item: it.id, ...(why && { why }) }).then(r => ({ error: r.isError, text: r.result.content.map(c => c.text).join('') }));
	return { w, m, ledger, key, id: it.id, done, item: () => readItem(w.stateDir, key, it.id)! };
}
test('finished work whose todo cannot close: the holder ends the item with its evidence, the history keeps it, and the todo goes with it', async t => {
	const h = await holder(t), why = 'merged as 4744daf582; its gate asks for a browser run the box no longer has';
	const got = await h.done(why); assert.equal(got.error, false, got.text);
	const it = h.item(); assert.deepEqual([it.state, it.claim, it.last?.outcome, it.last?.by, it.last?.sha], ['done', undefined, 'done', 'main-a', '4744daf582']);
	assert.equal(it.history.at(-1)!.why, why); assert.equal(it.history.at(-1)!.what, 'done');
	const todo = h.ledger.state.tasks[0]!; assert.equal(todo.status, 'completed'); assert.deepEqual(ridingLinks(todo), [], 'what waited on the todo goes on');
	assert.ok(!it.history.some(x => x.what === 'returned'), 'nothing returns to the pool');
});
test('without evidence an imported item is refused as before: no why, no commit or release, no reason, and another session', async t => {
	const h = await holder(t);
	for (const why of [undefined, 'it is finished, the gate is broken', '4744daf582', 'release:v3/ws01@1.66', 'on 20261225 the gate broke']) { const got = await h.done(why); assert.equal(got.error, true, String(why)); assert.match(got.text, /finish the imported todo instead/); }
	const other = h.w.agent({ id: 'main-c', pane: 'wB:p1', tab: 'wB:t1' }); other.cwd = h.w.stateDir; await other.start(); await other.promote();
	assert.equal((await other.call('pool', { action: 'done', item: h.id, why: 'merged as 4744daf582, the gate cannot run' })).isError, true);
	assert.equal(h.item().state, 'claimed'); assert.equal(h.ledger.state.tasks[0]!.status, 'pending');
	assert.equal((await h.done('release:v3/ws01@1.66 holds it; the gate needs a removed machine')).error, false);
});
test('a ledger that takes no hand-over: the item is done all the same, and deleting the todo returns nothing', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); m.cwd = w.stateDir; await m.start(); await m.promote();
	const key = poolKey(w.stateDir).key, it = postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by: 'session:main-b', task: { subject: 'x' } }); claimItem(w.stateDir, key, it.id, { by: 'main-a', now: Date.now() });
	updateItem(w.stateDir, key, it.id, 1, x => ({ ...x, claim: { ...x.claim!, imported: Date.now() } }));
	m.entries.push({ customType: 'todo/v1', data: { v: 1, sessionId: 'main-a', nextId: 2, tasks: [{ id: 1, uid: 't_aaaaaaaaaa', subject: 'x', status: 'pending', metadata: { pool: { key, item: it.id, claim: 1 } } }] } });
	const got = await m.call('pool', { action: 'done', item: it.id, why: 'merged as 4744daf582, the gate cannot run' });
	assert.equal(got.isError, false); assert.match(got.result.content[0]!.text!, /Todo #1 is still open: delete it; nothing returns to the pool/); assert.equal(readItem(w.stateDir, key, it.id)?.state, 'done');
});

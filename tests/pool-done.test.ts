import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { postItem, poolKey, readItem, claimItem, updateItem } from '../src/pool/store.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import {writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import { readBook } from '../src/server/logbook.ts';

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

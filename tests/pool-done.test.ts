import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { postItem, poolKey, readItem, claimItem, updateItem } from '../src/pool/store.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import {writeFile,readdir} from 'node:fs/promises';
import { rmSync } from 'node:fs';
import {join} from 'node:path';
import { readBook } from '../src/server/logbook.ts';
import { ridingLinks } from '../src/todo/handed.ts';
import { attachLedger } from './ledger-fake.ts';
import { execFileSync } from 'node:child_process';
import type { CarRowV1 } from '../src/carline.ts';

test('a release is scoped by app and env, monotone across restarts, and audited with the main’s identity', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); await m.start(); await m.promote();
	const release = 'release:v3/acme-prod@1.66', r = await m.call('pool', { action: 'done', item: release });
	assert.deepEqual(r.result.details, { link: release, state: 'landed' });
	const told: string[] = [], deps = { stateDir: w.stateDir, now: Date.now, log: () => {}, live: () => new Set(['main-a']), tell: async () => true, tellTower: async () => false, tellHead: async () => false, waitDelivery: async () => ({ live: new Set(['main-a']), tell: async (_s: string, msg: string) => (told.push(msg), true), tower: async () => false }) };
	const cap = { v: 1 as const, session: 'main-a', doing: [], ready: [], open: 1, updated: Date.now(), waits: [{ id: 2, links: ['release:v3/acme-prod@1.65', 'release:v3/acme-prod@1.70', 'release:v3/dev@1.65'] }] };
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
/** A repository in `dir` with one commit; its short name, which holds a letter and a digit as a hash in prose does. */
function repo(dir: string) {
	const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', windowsHide: true }).trim();
	git('init', '-q');
	for (let n = 0; ; n++) { git('commit', '-q', '--allow-empty', '-m', `work ${n}`); const sha = git('rev-parse', 'HEAD').slice(0, 10); if (/[a-f]/.test(sha) && /\d/.test(sha)) return sha; }
}
/** A main holding an item it imported, with the ledger's own writes. */
async function holder(t: import('node:test').TestContext, cars: () => CarRowV1[] | undefined = () => []) {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1', deps: { claims: { cars } } }), sha = repo(w.stateDir); m.cwd = w.stateDir;
	const ledger = attachLedger(m, join(w.stateDir, 'moves')); await m.start(); await m.promote();
	const key = poolKey(w.stateDir).key, it = postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by: 'session:main-b', task: { subject: 'ship the fix' } });
	const got = claimItem(w.stateDir, key, it.id, { by: 'main-a', now: Date.now() }); assert.ok(!('refusal' in got));
	assert.equal((await m.call('todo', { action: 'import', path: got.file, append: true })).isError, false);
	assert.ok(readItem(w.stateDir, key, it.id)!.claim!.imported);
	const done = (why?: string) => m.call('pool', { action: 'done', item: it.id, ...(why && { why }) }).then(r => ({ error: r.isError, text: r.result.content.map(c => c.text).join('') }));
	return { w, m, ledger, key, sha, id: it.id, done, item: () => readItem(w.stateDir, key, it.id)! };
}
test('finished work whose todo cannot close: the holder ends the item with its evidence, the history keeps it, and the todo goes with it', async t => {
	const h = await holder(t), why = `merged as ${h.sha}; its gate asks for a browser run the box no longer has`;
	const got = await h.done(why); assert.equal(got.error, false, got.text);
	const it = h.item(); assert.deepEqual([it.state, it.claim, it.last?.outcome, it.last?.by, it.last?.sha], ['done', undefined, 'done', 'main-a', h.sha]);
	assert.equal(it.history.at(-1)!.why, why); assert.equal(it.history.at(-1)!.what, 'done');
	const todo = h.ledger.state.tasks[0]!; assert.equal(todo.status, 'completed'); assert.deepEqual(ridingLinks(todo), [], 'what waited on the todo goes on');
	assert.ok(!it.history.some(x => x.what === 'returned'), 'nothing returns to the pool');
});
test('without evidence an imported item is refused as before: no why, no commit or release, no reason, and another session', async t => {
	const h = await holder(t);
	for (const why of [undefined, 'it is finished, the gate is broken', h.sha, 'release:v3/dev@1.66', 'on 20261225 the gate broke']) { const got = await h.done(why); assert.equal(got.error, true, String(why)); assert.match(got.text, /finish the imported todo instead/); }
	const other = h.w.agent({ id: 'main-c', pane: 'wB:p1', tab: 'wB:t1' }); other.cwd = h.w.stateDir; await other.start(); await other.promote();
	assert.equal((await other.call('pool', { action: 'done', item: h.id, why: `merged as ${h.sha}, the gate cannot run` })).isError, true);
	assert.equal(h.item().state, 'claimed'); assert.equal(h.ledger.state.tasks[0]!.status, 'pending');
});
test('a ledger that takes no hand-over: the item is done all the same, and deleting the todo returns nothing', async t => {
	const w = new World(); t.after(() => w.stopAll()); const m = w.agent({ id: 'main-a', pane: 'wA:p1', tab: 'wA:t1' }); m.cwd = w.stateDir; const sha = repo(w.stateDir); await m.start(); await m.promote();
	const key = poolKey(w.stateDir).key, it = postItem(w.stateDir, { project: w.stateDir, now: Date.now(), by: 'session:main-b', task: { subject: 'x' } }); claimItem(w.stateDir, key, it.id, { by: 'main-a', now: Date.now() });
	updateItem(w.stateDir, key, it.id, 1, x => ({ ...x, claim: { ...x.claim!, imported: Date.now() } }));
	m.entries.push({ customType: 'todo/v1', data: { v: 1, sessionId: 'main-a', nextId: 2, tasks: [{ id: 1, uid: 't_aaaaaaaaaa', subject: 'x', status: 'pending', metadata: { pool: { key, item: it.id, claim: 1 } } }] } });
	const got = await m.call('pool', { action: 'done', item: it.id, why: `merged as ${sha}, the gate cannot run` });
	assert.equal(got.isError, false); assert.match(got.result.content[0]!.text!, /Todo #1 is still open: delete it; nothing returns to the pool/); assert.equal(readItem(w.stateDir, key, it.id)?.state, 'done');
});

test('R-F005: the commit has to be in the project and the release on record; nine digits, a hash from nowhere and a release nobody recorded end nothing', async t => {
	const h = await holder(t);
	for (const [why, says] of [['merged as 4744daf582, the gate cannot run', /4744daf582 is no commit of /], ['the build 123456789 has it, the gate cannot run', /123456789 is no commit of /], ['release:v3/dev@1.66 holds it; the gate needs a removed machine', /release:v3\/dev@1\.66 is not on record/], [`release:v3/dev@1.66 holds ${h.sha}; the gate needs a removed machine`, /not on record/]] as const) {
		const got = await h.done(why); assert.equal(got.error, true, why); assert.match(got.text, says);
	}
	assert.equal(h.item().state, 'claimed'); assert.equal(h.ledger.state.tasks[0]!.status, 'pending');
	assert.equal((await h.m.call('pool', { action: 'done', item: 'release:v3/dev@1.66' })).isError, false);
	const got = await h.done('The gate needs a removed machine; the work is in release:v3/dev@1.66.'); assert.equal(got.error, false, got.text);
	assert.equal(h.item().state, 'done');
});
test('R-F005: work whose car still rides is not finished: by the car rows, by the car the todo went with, and while no server says', async t => {
	let rows: CarRowV1[] | undefined;
	const h = await holder(t, () => rows), why = `merged as ${h.sha}, the gate cannot run`, uid = h.ledger.state.tasks[0]!.uid!;
	const row = (phase: CarRowV1['phase'], more: Partial<CarRowV1> = {}): CarRowV1 => ({ id: 'c1', tickets: ['APP-12'], phase, tone: 'ok', line: 'x', since: 0, item: uid, ...more });
	const refused = async (says: RegExp) => { const got = await h.done(why); assert.equal(got.error, true); assert.match(got.text, says); assert.equal(h.item().state, 'claimed'); };
	await refused(/does not say whether a car of this work rides/);
	for (const phase of ['sent', 'waiting', 'riding'] as const) { rows = [row(phase)]; await refused(/its car .*still rides/); }
	rows = [row('landed'), row('returned'), row('riding', { item: 't_aaaaaaaaaa' })];
	const over: Record<string, unknown> = { v: 1, sessionId: 'main-a', item: uid, to: `car:${h.sha}`, receipt: 'sent', line: 'its car', at: new Date().toISOString() };
	h.m.emit('todo:hand-over', over); assert.equal(((await over.out) as { ok: boolean }).ok, true);
	await refused(/its car .*still rides/);
});
test('R-F005: a riding car whose row names no todo holds up the work of its ticket, and no other work', async t => {
	let rows: CarRowV1[] = [];
	const h = await holder(t, () => rows), why = `merged as ${h.sha}, the gate cannot run`, row = (ticket: string): CarRowV1 => ({ id: 'c1', tickets: [ticket], phase: 'riding', tone: 'ok', line: 'x', since: 0 });
	assert.equal((await h.m.call('todo', { action: 'update', id: h.ledger.state.tasks[0]!.id, metadata: { ticket: 'APP-12' } })).isError, false);
	rows = [row('APP-12')];
	const got = await h.done(why); assert.equal(got.error, true); assert.match(got.text, /its car \(APP-12\) still rides/); assert.equal(h.item().state, 'claimed');
	rows = [row('APP-13')];
	assert.equal((await h.done(why)).error, false);
});
test('R-F005: a project that is no git repository is told so, not to try again', async t => {
	const h = await holder(t); rmSync(join(h.w.stateDir, '.git'), { recursive: true, force: true });
	const got = await h.done('merged as 4744daf582, the gate cannot run'); assert.equal(got.error, true); assert.match(got.text, /no git repository.*name the release/); assert.doesNotMatch(got.text, /try again/);
});
test('R-F005: a car that landed or came back, and one of other work, hold nothing up', async t => {
	const h = await holder(t, () => [{ id: 'c1', tickets: [], phase: 'landed', tone: 'ok', line: 'x', since: 0, item: h.ledger.state.tasks[0]!.uid! }, { id: 'c2', tickets: ['APP-12'], phase: 'riding', tone: 'ok', line: 'x', since: 0, item: 't_aaaaaaaaaa' }]);
	const got = await h.done(`merged as ${h.sha}, the gate cannot run`); assert.equal(got.error, false, got.text);
});

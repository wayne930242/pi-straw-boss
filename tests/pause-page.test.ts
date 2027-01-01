import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { awayOf } from '../src/away.ts';
import { createControl } from '../src/control.ts';
import type { Away, AwayRow } from '../src/contracts/pause.ts';
import { readLedger, takeLock } from '../src/revive.ts';
import { changePark, loadRecord, parkRole, recordPath } from '../src/roles.ts';
import { noteClosed } from '../src/selfwrap.ts';
import { DAY, HOUR, type Parked } from '../src/waitparking.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { id, pauseRig, type PauseRig } from './pause-rig.ts';
import { pauseAway } from './pause-samples.ts';

// The routes and the order of paused work (src/contracts/pause.ts, docs/specs/2027-01-01-one-pause.md section 8).

function routes(w: PauseRig, live: readonly string[] = []) {
	let kicks = 0;
	const control = createControl({ stateDir: w.dir, tower: { sweepParked: () => void kicks++ }, lookup: (key: string) => live.includes(key) ? { live: true } : undefined, csrf: 'x', canonical: () => undefined } as never);
	const post = (key: string, json: Record<string, unknown>, flags: object = {}) => control.run(['board', key, ''], json, { remote: false, secure: false, ...flags } as never) as Promise<{ status: number; body: Record<string, any> }>;
	return { post, kicks: () => kicks };
}
/** One more put-away main in the same store. */
function add(w: PauseRig, name: string, more: Partial<Parked> = {}) {
	const session = `${name.padEnd(8, '0').slice(0, 8)}-0000-4000-8000-000000000000`, file = join(w.dir, 'sessions', `stamp_${session}.jsonl`);
	mkdirSync(join(w.dir, 'sessions'), { recursive: true }); writeFileSync(file, `${JSON.stringify({ type: 'session', id: session, cwd: w.dir })}\n`);
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at: w.at }));
	parkRole(w.dir, file, 'p', w.at, { session, name, why: 'wait', until: w.at + 5 * DAY, tickets: [], links: [], ...more });
	return { session, file };
}

test('board/pause, board/keep and board/wake: 掛起, 先放著 and 繼續', async () => {
	const w = pauseRig(), { post, kicks } = routes(w), until = Date.now() + 2 * DAY;
	const done = await post('pause', { session: id, until, why: 'after the demo' });
	assert.deepEqual([done.status, done.body.accepted, done.body.hold.until, done.body.hold.why, done.body.hold.stopping, done.body.hold.due], [200, true, until, 'after the demo', true, w.at + 10 * DAY]);
	assert.equal((await post('pause', { session: id })).body.hold.until, undefined, 'another press, without a time'); assert.equal(w.read()?.byBoss?.until, undefined);
	assert.deepEqual(((r) => [r.status, r.body.error, r.body.why])(await post('keep', { session: id })), [409, 'refused', undefined], 'nobody asked yet'); assert.equal(w.read()?.byBoss?.kept, undefined);
	changePark(w.dir, w.file, loadRecord(w.path)!.ended!.at, p => ({ ...p, byBoss: { ...p.byBoss!, at: Date.now() - 8 * DAY } }));
	assert.deepEqual((await post('keep', { session: id })).body, { accepted: true }); const { kept } = w.read()!.byBoss!; assert.ok(kept); await post('keep', { session: id }); assert.equal(w.read()!.byBoss!.kept, kept);
	assert.equal(kicks(), 0);
	assert.deepEqual((await post('wake', { session: id, text: 'Go on' })).body, { accepted: true, status: 'asked' }); assert.equal(kicks(), 1);
	assert.equal(w.read()?.pressed, true); assert.deepEqual(readLedger(w.dir, w.file).missed.map(m => [m.from, m.text]), [['the boss', 'Go on']]);
	assert.deepEqual((await post('wake', { session: id })).body, { accepted: true, status: 'already asked' });
	assert.equal((await post('look', { session: id })).body.look.session, id);
});
test('what a route refuses, with the code the page has words for', async () => {
	const w = pauseRig(), why = async (key: string, session: string, post = routes(w).post) => ((r) => [r.status, r.body.error, r.body.why])(await post(key, { session }));
	for (const key of ['pause', 'keep', 'wake', 'look']) assert.deepEqual(await why(key, 'nobody'), [409, 'refused', 'gone'], key);
	assert.deepEqual(await why('keep', id), [409, 'refused', 'open']); assert.deepEqual(await why('pause', 'alive', routes(w, ['alive']).post), [409, 'refused', 'running']);
	const release = takeLock(w.dir, w.file, Date.now()); assert.deepEqual(await why('pause', id), [409, 'refused', 'busy']); release();
	const shut = add(w, 'aaaa1111'); noteClosed(w.dir, shut.file, { at: w.at, session: shut.session, name: 'done', why: 'its waits ended', done: [] }); rmSync(recordPath(w.dir, shut.file));
	assert.deepEqual(await why('pause', shut.session), [409, 'refused', 'closed']);
	const { post } = routes(w), now = Date.now();
	for (const bad of [{ until: now - 1 }, { until: now + 31 * DAY }, { until: 'tomorrow' }, { why: 'x'.repeat(301) }, { why: 'two\nlines' }, { why: 7 }]) assert.equal((await post('pause', { session: id, ...bad })).status, 400, JSON.stringify(bad));
	for (const key of ['pause', 'keep', 'wake', 'look']) { assert.equal((await post(key, {})).status, 400); assert.equal((await post(key, { session: id }, { operate: true })).status, 404, 'an operate session uses none'); }
	assert.equal((await post('finish', { session: id })).status, 404, 'ending for good comes with slice 4'); assert.equal((await post('constructor', { session: id })).status, 404);
	assert.equal(w.read()?.byBoss, undefined); assert.equal((await post('pause', { session: id }, { remote: true })).status, 200, 'a paired phone is his hand');
});
test('order: without a condition first, the oldest first; then by the next time, whoever paused it', () => {
	const w = pauseRig({ until: Date.now() + 9 * DAY }), now = w.at + 2 * DAY, hold = (s: { file: string }, at: number, until?: number) => changePark(w.dir, s.file, w.at, p => ({ ...p, pressed: undefined, away: w.at, byBoss: { at, due: p.until, ...(until && { until }) } }));
	hold(add(w, 'bbbb0001'), w.at + HOUR); hold(add(w, 'bbbb0002'), w.at); hold(add(w, 'bbbb0003'), w.at, now + HOUR);
	add(w, 'bbbb0004', { byHim: true, until: now + 2 * DAY }); add(w, 'bbbb0005', { auto: true, until: now + 30 * 60_000 });
	const a = awayOf(w.dir, now); assert.deepEqual(a.rows.map(r => [r.name, !!r.condition, r.by]), [['bbbb0002', false, 'boss'], ['bbbb0001', false, 'boss'], ['bbbb0005', true, 'sb'], ['bbbb0003', true, 'boss'], ['bbbb0004', true, 'tab'], ['Build', true, 'sb']]);
	assert.equal(a.next, now + 30 * 60_000); assert.deepEqual(a.needs, []);
	assert.deepEqual(awayOf(w.dir, w.at + 7 * DAY + HOUR).needs.filter(r => r.state === 'long').map(r => r.name), ['bbbb0002', 'bbbb0001'], 'asked after 7 days, above'); assert.ok(loadRecord(w.path));
});
test('the samples stand in that order', () => {
	const now = Date.now(), { needs, rows, next, room }: Away = pauseAway(now), key = (r: AwayRow) => [r.condition ? 1 : 0, r.condition?.until ?? r.since];
	for (const list of [needs, rows]) assert.deepEqual(list.map(key), list.map(key).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!));
	assert.equal(room, rows.filter(r => r.status === 'red').length); assert.equal(next, Math.min(...rows.filter(r => r.condition && r.status === 'waiting').map(r => r.condition!.until)));
	assert.ok(needs.every(r => r.state !== 'waits') && rows.every(r => r.state === 'waits'));
});

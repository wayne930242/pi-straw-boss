import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type MainCap, capDir, readCaps, removeCap, writeCap } from '../src/capacity.ts';
import { registerLinkGuard } from '../src/pool/linkguard.ts';
import { recordRelease, settleReleases } from '../src/pool/releases.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { countNamed, nameWorld, waitedWords } from '../src/pool/waitnames.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import type { Kit } from '../src/state.ts';
import { tidy } from '../src/tidy.ts';
import type { LedgerChange } from '../src/todoledger.ts';
import { trainboardDir } from '../src/train/board.ts';
import { carFileName, emptyCar } from '../src/train/cars.ts';

const me = '01a2b1d5-0000-7000-8000-000000000001', rm = '01a29cc3-0000-7000-8000-000000000002', old = '01a29c6a-0000-7000-8000-000000000003', NOW = Date.parse('2026-12-29T04:00:00Z');
const uid = (n: number) => `t_${'abcdefghij'.slice(0, 9)}${'abcdefghijklmnopqrstuvwxyz234567'[n]}`;
type Row = { id: number; uid: string; subject: string; status: string; metadata?: Record<string, unknown> };
const row = (id: number, subject: string, status = 'pending', metadata?: Record<string, unknown>): Row => ({ id, uid: uid(id), subject, status, ...(metadata && { metadata }) });

/** A computer with a waiting main, the main it waits for, and the session file its todos are read from. */
function computer(rows: Row[], name = '常駐發布|每週切版') {
	const dir = mkdtempSync(join(tmpdir(), 'wait-names-')), caps = capDir(join(dir, 'board'));
	const main = (session: string, who: string, tasks: Row[], more: Partial<MainCap> = {}) => {
		const file = join(dir, `2026-12-29_${session}.jsonl`);
		writeFileSync(file, `${JSON.stringify({ type: 'session', id: session })}\n${JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks, nextId: 99 } })}\n`);
		mkdirSync(rolesDir(dir), { recursive: true });
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', pane: `p-${who}`, tab: 't', workspace: 'w', at: NOW, file }));
		writeCap(caps, { v: 1, session, updated: NOW, open: tasks.length, doing: [], ready: [], ...waitIndexer()({ tasks }, NOW), line: { at: NOW, now: 'x', items: [], who }, ...more });
		return file;
	};
	main(me, 'integ moldplan', []);
	main(rm, name, rows);
	return { dir, caps, main };
}
function guard(dir: string) {
	let check!: (change: LedgerChange) => unknown;
	registerLinkGuard({ emit: (_e, data) => { check = (data as { check: typeof check }).check; } }, undefined, () => nameWorld(dir, me, NOW));
	const change = (op: 'create' | 'update', params: Record<string, unknown>, after: unknown[], before: unknown[] = []) => ({ op, params: { action: op, ...params }, before, after, sessionId: me, cwd: dir }) as LedgerChange;
	return {
		create: async (waitsOn: string, more: Record<string, unknown> = {}) => await check(change('create', { subject: 'ship', waitsOn, ...more }, [{ id: 1, subject: 'ship', status: 'pending', metadata: { waitsOn } }])) as string | undefined,
		check: async (op: 'create' | 'update', params: Record<string, unknown>, after: unknown[], before?: unknown[]) => await check(change(op, params, after, before)) as string | undefined,
	};
}

test('words that name a session are refused with that main\'s open todos, best match first, and a way when none fits', async () => {
	const w = computer([row(1, 'Tidy the notes'), row(2, 'Release v3 1.70.0 to staging'), row(3, 'Old release', 'completed'), row(4, 'a'), row(5, 'b'), row(6, 'c'), row(7, 'd')]), g = guard(w.dir);
	const said = await g.create('等常駐發布 01a29cc3 通知 release 1.70.0 好了', { until: '2026-12-29T09:30:00+08:00' });
	assert.match(said!, new RegExp(`todo:${uid(2)} \\(#2 "Release v3 1\\.70\\.0 to staging"\\)`));
	const links = said!.match(/todo:t_[a-z2-7]{10}/g)!;
	assert.equal(links[0], `todo:${uid(2)}`); assert.equal(links.length, 5); assert.ok(!said!.includes(uid(3)), 'a finished todo is nothing to wait for');
	assert.match(said!, /call_peer.*"01a29cc3".*ask/); assert.match(said!, /only named: </);
	assert.equal(await g.create(`todo:${uid(2)}`), undefined, 'the second call is right');
	assert.match((await g.create('after 01a29cc3 #2 is out'))!, new RegExp(`todo:${uid(2)}`));
	assert.equal(((await g.create('after 01a29cc3 #2 is out'))!.match(/todo:t_/g) ?? []).length, 1, 'a numbered todo needs no list');
});

test('the exact name of one live main counts; a part of it, a name two mains share, and one\'s own do not', async () => {
	const w = computer([row(2, 'Weekly cut')], 'release desk'), g = guard(w.dir);
	assert.match((await g.create('when release desk says so'))!, new RegExp(uid(2)));
	assert.equal(await g.create('when the release is out'), undefined);
	assert.equal(await g.create('release desks everywhere'), undefined);
	assert.equal(await g.create('integ moldplan 01a2b1d5: next round'), undefined);
	w.main('01a2ffff-0000-7000-8000-000000000009', 'release desk', []);
	assert.equal(await guard(w.dir).create('when release desk says so again'), undefined);
});

test('a parked main is still there: its name and its id give its open todos', async () => {
	const w = computer([row(2, 'Weekly cut')], 'release desk'), g = guard(w.dir), file = join(w.dir, `2026-12-29_${rm}.jsonl`);
	removeCap(w.caps, rm); writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: 1, file, ended: { at: NOW, reason: 'parked' }, park: { session: rm, name: 'release desk', why: 'waits', until: NOW + 86_400_000, links: [], tickets: [] } }));
	for (const words of ['release desk finishes the cut', '01a29cc3 finishes the cut']) assert.match((await g.create(words)) ?? 'passed', new RegExp(`main 01a29cc3 "release desk": todo:${uid(2)}`), words);
});

test('a session that handed over stands for its successor, and one that is gone for nothing', async () => {
	const w = computer([row(2, 'Weekly cut')]), g = guard(w.dir);
	const file = w.main(old, 'old desk', []); writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: NOW, file, handedOver: { at: NOW, to: rm } }));
	assert.match((await g.create('01a29c6a says go'))!, new RegExp(uid(2)));
	assert.equal(await g.create('01a11111 says go'), undefined);
});

test('a car, a train and another main\'s ticket give their link while they are open; ended or unknown ones pass', async () => {
	const w = computer([]), g = guard(w.dir);
	w.main(rm, 'release desk', [row(2, 'MP-7001 the importer', 'in_progress', { ticket: 'MP-7001' })], { tickets: [{ id: 'MP-7001', todo: 2, status: 'in_progress', since: NOW }] });
	const cars = join(trainboardDir(w.dir), 'mp', 'cars'); mkdirSync(cars, { recursive: true });
	const by = { role: 'main' as const, name: 'integ', session: me, workspace: 'w' }, head = '817d7ebf1'.padEnd(40, '0'), done = 'a2e6a6c1e'.padEnd(40, '0');
	for (const h of [head, done]) {
		const car = emptyCar({ project: 'mp', app: 'v3', tickets: ['MP-6804'], branch: 'uat', head: h, coordinator: rm });
		car.states.push({ state: 'received', at: '2026-12-28T12:00:00Z', by, train: '2026-12-30-gj', departs: '2026-12-30T12:00:00Z' } as never);
		if (h === done) car.states.push({ state: 'landed', at: '2026-12-28T13:00:00Z', by, commit: 'f'.repeat(40), version: '1.0.0' } as never);
		writeFileSync(join(cars, carFileName('v3', h)), JSON.stringify(car));
	}
	assert.match((await g.create('817d7ebf1 rides, then the page'))!, /car:817d7ebf1/);
	assert.equal(await g.create('main a2e6a6c1e is live; only the check is left'), undefined);
	assert.equal(await g.create('main b562e800b is live'), undefined);
	assert.match((await g.create('after MP-7001 lands'))!, new RegExp(`todo:${uid(2)}`));
	assert.equal(await g.create('after MP-9999 lands'), undefined);
	writeFileSync(join(trainboardDir(w.dir), 'mp', 'yard.json'), JSON.stringify({ v: 1, project: 'mp', writer: { session: rm, pid: 1, started: '2026-12-28T12:00:00Z' }, updated: '2026-12-28T12:00:00Z', trains: [{ code: '2026-12-30-gj', app: 'v3', status: 'forming', cars: [] }] }));
	assert.match((await g.create('after train 2026-12-30-gj'))!, /train:2026-12-30-gj/);
	for (const path of ['the boss deletes pre-dev/2026-12-30-gj', 'then the ticket from scratch/mp-7001/aside.md', 'see notes/817d7ebf1']) assert.equal(await g.create(path), undefined, 'a path names no work');
	assert.equal(await g.create('the reviewer of MP-7001', { subject: 'MP-7001 page' }), undefined, 'a todo\'s own ticket is not what it waits for');
});

test('a release gives its link once that app and environment have a release on record', async () => {
	const w = computer([]), g = guard(w.dir), from = { id: rm, name: 'rm' };
	assert.equal(await g.create('rest-api 1.70.0 on prod'), undefined);
	await recordRelease(w.dir, { link: 'release:rest-api/prod@1.69.0', at: NOW, workspace: 'w', from }); await settleReleases(w.dir, NOW);
	assert.match((await g.create('rest-api 1.70.0 on prod'))!, /release:rest-api\/prod@1\.70\.0/);
	assert.match((await g.create('until rest-api/prod@1.71.0'))!, /release:rest-api\/prod@1\.71\.0/);
	assert.equal(await g.create('rest-api 1.69.0 on prod is out, now the notes'), undefined);
});

test('the way out is one phrase with its reason, kept in the wait; the same words are refused twice at most', async () => {
	const w = computer([row(2, 'Weekly cut')]), g = guard(w.dir);
	assert.equal(await g.create('Luna replies (01a29cc3 asked her), only named: a person answers'), undefined);
	assert.ok(await g.create('Luna replies (01a29cc3 asked her), only named:'));
	const words = '01a29cc3 tells me';
	assert.ok(await g.create(words)); assert.ok(await g.create(words)); assert.equal(await g.create(words), undefined);
});

test('plain waits pass, and so does whatever a call did not write', async () => {
	const w = computer([row(2, 'Weekly cut')]), g = guard(w.dir);
	for (const words of ['客戶提供試用場域與資料授權', 'Molly\'s reply on PM-1375', 'timer', '12/30 cut taken', 'monitor:254e8f04-84f2-4af2-b1f7-3b256156cc64']) assert.equal(await g.create(words), undefined, words);
	const task = { id: 5, subject: 's', status: 'pending', metadata: { waitsOn: '01a29cc3 tells me' } };
	assert.equal(await g.check('update', { id: 5, status: 'in_progress' }, [task], [task]), undefined);
	assert.equal(await g.check('update', { id: 5, waitsOn: '01a29cc3 tells me' }, [task], [task]), undefined, 'the same words again');
	assert.equal(await g.check('create', { action: 'import', tasks: [task] }, [task]), undefined);
	const batch = await g.check('create', { tasks: [{ subject: 'a', waitsOn: 'Luna' }, { subject: 'b', waitsOn: '01a29cc3 tells b' }] }, []);
	assert.match(batch!, /"b"/);
	assert.match((await g.check('update', { id: 5, metadata: { waitsOn: '01a29cc3 tells c' } }, [{ ...task, metadata: { waitsOn: '01a29cc3 tells c' } }], [{ ...task, metadata: {} }]))!, new RegExp(uid(2)));
});

test('the count of waits in words that name work goes into the main\'s file', async () => {
	const w = computer([row(2, 'Weekly cut')]);
	const tasks = [row(1, 'a', 'pending', { waitsOn: '01a29cc3 tells me' }), row(3, 'b', 'pending', { waitsOn: 'Luna' }), row(4, 'c', 'pending', { waitsOn: '01a29cc3, only named: she decides' }), row(5, 'd', 'completed', { waitsOn: '01a29cc3' })];
	const named = await countNamed({ tasks }, nameWorld(w.dir, me, NOW));
	assert.equal(named, 1);
	w.main(me, 'integ moldplan', [], { named });
	assert.equal(readCaps(w.caps, NOW, true).find((c) => c.session === me)!.named, 1);
});

test('the tidy notice names an old wait in words once, with the link that replaces it, also before its date', async () => {
	const w = computer([row(2, 'Weekly cut')], 'release desk'), until = '2026-12-31T00:00:00Z';
	const tasks = [row(7, 'Ship the page', 'pending', { waitsOn: 'release desk says so', until }), row(8, 'Ask', 'pending', { waitsOn: 'Luna', until })];
	let now = NOW;
	const kit = { pi: { events: { emit() {} } }, cfg: { now: () => now }, guiDir: w.dir, me: () => me, s: { branch: () => [{ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: me, tasks, nextId: 9 } }] } } as unknown as Kit;
	const look = tidy(kit);
	assert.equal(await look.found(), true);
	const said = look.take()!;
	assert.match(said, new RegExp(`#7 "Ship the page" → todo:${uid(2)}`)); assert.doesNotMatch(said, /#8/);
	now += 25 * 3_600_000;
	assert.equal(await look.found(), false, 'once');
});

test('a wait on a loop that expired or was deleted is named once; one that is there, or a file that does not read, is not', async () => {
	const w = computer([]), gone = 'loop:254e8f04-84f2-4af2-b1f7-3b256156cc64', there = 'loop:354e8f04-84f2-4af2-b1f7-3b256156cc64', paused = 'loop:454e8f04-84f2-4af2-b1f7-3b256156cc64', old = 'loop:554e8f04-84f2-4af2-b1f7-3b256156cc64';
	const loops = join(homedir(), '.pi', 'loops'), file = join(loops, `loops-${me}.json`); mkdirSync(loops, { recursive: true });
	const tasks = [gone, there, paused, old].map((waitsOn, i) => row(7 + i, `Loop ${7 + i}`, 'pending', { waitsOn }));
	const kit = { pi: { events: { emit() {} } }, cfg: { now: () => NOW }, guiDir: w.dir, me: () => me, s: { branch: () => [{ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: me, tasks, nextId: 12 } }] } } as unknown as Kit;
	try {
		writeFileSync(file, '{"loops":'); assert.equal(await tidy(kit).found(), false);
		writeFileSync(file, JSON.stringify({ loops: [{ waitId: there, status: 'active', expiresAt: NOW + 1 }, { waitId: paused, status: 'paused', expiresAt: NOW + 1 }, { waitId: old, status: 'active', expiresAt: NOW }] }));
		const look = tidy(kit); assert.equal(await look.found(), true);
		const said = look.take()!; assert.match(said, /loop that is over.*#7 "Loop 7", #10 "Loop 10"/); assert.doesNotMatch(said, /#8|#9/);
	} finally { rmSync(file, { force: true }); }
});

test('a batch hears of all its words at once', async () => {
	const w = computer([row(2, 'Weekly cut')]); w.main('01a2ffff-0000-7000-8000-000000000009', 'other desk', [row(5, 'Fix')]);
	const said = await guard(w.dir).check('create', { tasks: [{ subject: 'first', waitsOn: '01a29cc3 tells' }, { subject: 'second', waitsOn: '01a2ffff tells' }] }, []);
	assert.match(said!, /of "first"/); assert.match(said!, /of "second"/);
});

test('a name the words set aside, or that belongs to the next step, is no name to wait for; the same name as the doer is', async () => {
	const w = computer([row(2, 'Weekly cut')]), g = guard(w.dir);
	for (const words of ['政鈺確認；不擋 01a29cc3', '不以 01a29cc3 先完成為條件', 'the box is free, then tell 01a29cc3', '備份完成，告訴 01a29cc3', 'dev servers allowed; then the notes of 01a29cc3', 'Luna answers. Then the page with 01a29cc3'])
		assert.equal(await g.create(words), undefined, words);
	for (const words of ['Luna answers; then 01a29cc3 releases', 'slice 3 live, then the genres of 01a29cc3', '等老闆決定；01a29cc3 上線', 'the slip went to 01a29cc3', 'backup of the box (01a29cc3)'])
		assert.match(await g.create(words) ?? 'passed', /names work/, words);
});

test('a later step that begins with a name is waited for, whatever the name stands for', async () => {
	const w = computer([row(2, 'Weekly cut')]), g = guard(w.dir); w.main('01a2ffff-0000-7000-8000-000000000009', 'integ desk', [row(5, 'Fix')]);
	for (const words of ['Luna answers; then the main 01a29cc3 releases', 'Luna answers; then integ desk releases']) assert.match(await g.create(words) ?? 'passed', /names work/, words);
	for (const words of ['Luna answers; then MP-7700 closes', 'backup done; then car 817d7ebf1 lands', 'backup done. Then train 2026-12-30-gj lands', 'Luna answers; then todo:t_abcdefghij ends', 'Luna 回覆；然後 MP-7700 結案', 'x; then p_abcdefghij is done', 'x; then t_abcdefghij is done', 'x; then release:api/prod@1.2.0 is out'])
		assert.equal(waitedWords(words), words);
	assert.doesNotMatch(waitedWords('Luna answers; then tell her about MP-7700'), /MP-7700/);
});

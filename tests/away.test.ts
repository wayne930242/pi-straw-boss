import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { awayOf, lookAway, wakeAway } from '../src/away.ts';
import { boardCommand } from '../src/boardcmd.ts';
import { boardSeam } from '../src/boardview.ts';
import { netSource } from '../src/net.ts';
import { writeCap } from '../src/capacity.ts';
import { classify } from '../src/dead.ts';
import type { ReviveRequest } from '../src/opener.ts';
import { awayCommand, awaySection, awayText, shortTime } from '../src/parkboard.ts';
import { type DeadRow, parkWelcome, readLedger } from '../src/revive.ts';
import { poolKey, postItem, updateItem } from '../src/pool/store.ts';
import { changePark, loadRecord, parkedRoles, parkRole, recordPath, type RoleRecord, rolesDir } from '../src/roles.ts';
import { closedTabs, noteClosed } from '../src/selfwrap.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { headTool, type HeadHost } from '../src/server/headtools.ts';
import { createControl } from '../src/control.ts';
import { addState, emptyCar } from '../src/train/cars.ts';
import { BOSS, BY_HAND, byHisHand, DAY, HOUR, type Parked, returnedAt } from '../src/waitparking.ts';
import { until, World } from './fakes.ts';

// The put-away list (docs/specs/2026-12-26-wait-parking.md, "The list"): one folded line, a look that wakes nobody, a wake by hand, and the tabs that closed by themselves.
const dirs: string[] = [];
let world: World | undefined;
afterEach(async () => { await world?.stopAll(); world = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const at = Date.now(), uuid = (n: number) => `${n.toString(16).padStart(8, 'a')}-0000-4000-8000-000000000000`;
const line = (o: object) => JSON.stringify(o) + '\n';
function store(dir = mkdtempSync(join(tmpdir(), 'sb-away-'))) {
	if (!dirs.includes(dir)) dirs.push(dir);
	const root = join(dir, 'sessions');
	mkdirSync(root, { recursive: true }); mkdirSync(rolesDir(dir), { recursive: true });
	/** One main with a conversation: it answered, and its list holds a todo that waits. */
	const session = (n: number, workspace: string, project: string) => {
		const id = uuid(n), file = join(root, `stamp_${id}.jsonl`), cwd = join(dir, project);
		mkdirSync(cwd, { recursive: true });
		const tasks = [{ id: 1, subject: 'Write it', status: 'completed' }, { id: 2, subject: 'Release it', status: 'pending', metadata: { waitsOn: 'timer', until: '2030-01-01T00:00:00Z' } }];
		writeFileSync(file, line({ type: 'session', id, cwd }) + line({ type: 'custom', id: 'e1', parentId: null, customType: 'todo/v1', data: { v: 1, tasks, nextId: 3 } }) + line({ type: 'message', id: 'e2', parentId: 'e1', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: `Answer ${n}: the draft is ready.` }] } }));
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace, tab: 't', pane: 'p', file, at }));
		return { id, file, cwd };
	};
	const park = (n: number, more: Partial<Parked> = {}, workspace = 'wA', project = 'api') => {
		const { id, file, cwd } = session(n, workspace, project);
		parkRole(dir, file, 'p', at, { session: id, name: `main ${n}`, cwd, why: `wait ${n}`, until: at + 2 * HOUR + n * 60_000, links: [], tickets: [], ...more });
		return { id, file, cwd };
	};
	const closed = (n: number, when = at, workspace = 'wA', project = 'api') => {
		const s = session(n, workspace, project);
		noteClosed(dir, s.file, { at: when, session: s.id, name: `main ${n}`, cwd: s.cwd, why: 'its waits ended and every todo is closed', done: ['Write it'] });
		rmSync(recordPath(dir, s.file));
		return s;
	};
	const red = (now = at) => { mkdirSync(join(dir, 'capacity', 'load'), { recursive: true }); writeFileSync(join(dir, 'capacity', 'load', 'pressure.json'), JSON.stringify({ at: now, state: { level: 'red' } })); };
	return { dir, root, park, closed, red, board: () => boardCommand({ dir: join(dir, 'board'), now: at, net: { sessions: [], ps: [] } }) };
}
/** The server's minute sweep over a store, with a launcher that only counts. */
function sweeper(w: ReturnType<typeof store>) {
	const clock = { now: at }, calls: ReviveRequest[] = [], data = { red: false, live: [] as string[] };
	const d = { stateDir: w.dir, root: w.root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => data.live.map(id => ({ id })), recovering: () => false,
		workspaces: async () => [{ workspace: 'wA' }], notice: () => true, log(event: string, f: { why?: string }) { if (event === 'dead-sweep-failed') assert.fail(f.why); },
		parking: { red: () => data.red, answered: () => false, revive: async (_: string, r: ReviveRequest) => { calls.push(r); data.live.push(r.session); } } } as unknown as DeadWatchDeps;
	const watch = createDeadWatch(d);
	return { clock, calls, data, sweep: async () => { await watch.sweep(); await watch.checksSettled(); } };
}

test('thirty parked mains add one line to the board; one whose wake failed and one that waits for his answer stand outside it', () => {
	const w = store();
	const bare = w.board().split('\n').length;
	for (let n = 1; n <= 30; n++) w.park(n);
	const text = w.board();
	assert.equal(text.split('\n').length, bare + 1); assert.ok(text.endsWith(`Paused: 30 · next ${shortTime(at + 2 * HOUR + 60_000, at)} · /boss board away`), text);
	w.park(31, { failed: 'launcher down' }); w.park(32, { boss: { need: 'the file path', next: at } });
	const more = w.board();
	assert.match(more, /main 31 · parked · .*Reopen failed: launcher down\. .*pi --session/); assert.match(more, /main 32 · parked · Waits for you: the file path/);
	assert.match(more, /Paused: 32 /); assert.doesNotMatch(more, /main 7 /);
});

test('waiting for room is a word on the folded line; a wait that can no longer be met stands outside it until the tab is open', async () => {
	const w = store(), s = sweeper(w); s.data.red = true;
	w.park(1, { wake: 'A message arrived.', red: true });
	assert.match(w.board(), /Paused: 1 · 1 waiting for room \(device red\)/); assert.doesNotMatch(w.board(), /main 1/);
	const post = (subject: string) => postItem(w.dir, { project: w.dir, task: { subject }, by: 'boss', now: at }), dropped = post('Old plan'), done = post('New plan');
	const unmet = w.park(2, { links: [`item:${dropped.id}`] }), met = w.park(3, { links: [`item:${done.id}`] });
	assert.deepEqual(lookAway(w.dir, 'main 2', at)?.waits, [`item:${dropped.id} «Old plan» in ${dropped.project}`]);
	updateItem(w.dir, poolKey(w.dir).key, dropped.id, undefined, x => ({ ...x, state: 'dropped' })); updateItem(w.dir, poolKey(w.dir).key, done.id, undefined, x => ({ ...x, state: 'done' }));
	await s.sweep();
	assert.match(w.board(), new RegExp(`main 2 · parked · Its wait can no longer be met: item:${dropped.id}: dropped, not done\\.`)); assert.match(w.board(), /Paused: 3 · 2 waiting for room/);
	assert.deepEqual(awayOf(w.dir, at).needs.map(r => r.session), [unmet.id]); assert.match(loadRecord(recordPath(w.dir, met.file))!.park!.wake!, /landed/);
});

test('the opened list has its groups with their counts, soonest first, one line each with its project', () => {
	const w = store();
	w.park(3); w.park(1); w.park(2, {}, 'wB', 'web'); w.closed(9);
	const lines = awayText(w.dir, at, new Set()).split('\n');
	assert.deepEqual(lines.slice(1, 6), ['With a condition (3)', `  main 1 · api · wait 1 · ${shortTime(at + 2 * HOUR + 60_000, at)}`, `  main 2 · web · wait 2 · ${shortTime(at + 2 * HOUR + 120_000, at)}`, `  main 3 · api · wait 3 · ${shortTime(at + 2 * HOUR + 180_000, at)}`, 'Closed by themselves: 1 (/boss board away closed)']);
	assert.doesNotMatch(awayText(w.dir, at, new Set(), 'WEB'), /main 1|main 9/); assert.match(awayText(w.dir, at, new Set(), 'closed'), /api \(1\)\n {2}main 9 · its waits ended/);
	assert.doesNotMatch(awayText(w.dir, at, new Set([uuid(1)])), /main 1/, 'one he opened himself is not put away');
});

test('a look shows the last answer, the todos, the waits by name and the file, and changes nothing', () => {
	const w = store(), owner = '0badf00d-0000-4000-8000-000000000000';
	writeCap(join(w.dir, 'capacity'), { v: 1, session: owner, updated: at, doing: [], ready: [], open: 1, todos: [{ id: 4, subject: 'Merge the API' }], waitTodos: [{ id: 4, uid: `t_${'b'.repeat(10)}` }], line: { at, now: 'x', items: [], who: 'api owner' } });
	const { id, file } = w.park(1, { links: ['todo:0badf00d#4', `todo:t_${'b'.repeat(10)}`, 'ticket:MP-1'] }), role = readFileSync(recordPath(w.dir, file), 'utf8'), said = readFileSync(file, 'utf8');
	const look = lookAway(w.dir, 'main 1', at, 'wA')!;
	assert.equal(look.answer, 'Answer 1: the draft is ready.'); assert.deepEqual([look.session, look.file, look.kind, look.state], [id, file, 'parked', 'waits']);
	assert.deepEqual(look.todos.map(t => [t.id, t.status, t.waitsOn]), [[1, 'completed', undefined], [2, 'pending', 'timer']]);
	assert.deepEqual(look.waits, ['todo:0badf00d#4 «Merge the API» of api owner', `todo:t_${'b'.repeat(10)} «Merge the API» of api owner`, 'ticket:MP-1']);
	assert.equal(readFileSync(recordPath(w.dir, file), 'utf8'), role); assert.equal(readFileSync(file, 'utf8'), said); assert.deepEqual(readLedger(w.dir, file).missed, []);
	assert.equal(lookAway(w.dir, 'main 1', at)!.session, id, 'the head and the boss see every workspace'); assert.throws(() => lookAway(w.dir, 'main 1', at, 'wB'), /belongs to workspace wA/);
});

test('a row says what it waits for and by when at the latest: a todo of a paused main by its subject, a car by its tickets, what nothing here names as what its own todo waits for, and a train as one', () => {
	const w = store(), held = w.park(1), uid = `t_${'c'.repeat(10)}`, head = 'abcdef01'.padEnd(40, '0'), by = { role: 'main' as const, name: 'i', session: 's', workspace: 'w' };
	const list = (file: string, id: string, cwd: string, tasks: object[]) => writeFileSync(file, line({ type: 'session', id, cwd }) + line({ type: 'custom', id: 'e1', parentId: null, customType: 'todo/v1', data: { v: 1, tasks, nextId: 9 } }));
	list(held.file, held.id, held.cwd, [{ id: 4, uid, subject: 'Save format 2', status: 'pending', metadata: { waitsOn: 'timer', until: '2030-01-01T00:00:00Z' } }]);
	const cars = join(w.dir, 'trainboard', 'demo', 'cars'); mkdirSync(cars, { recursive: true });
	writeFileSync(join(cars, `api-${head.slice(0, 12)}.json`), JSON.stringify(addState(emptyCar({ project: 'demo', app: 'api', tickets: ['APP-12'], branch: 'fix/save', head, coordinator: 's' }), { state: 'received', at: '2027-01-01T00:00:00Z', by, fields: { train: '2027-01-01-a', departs: 'next' } } as never)));
	const links = [`todo:${uid}`, 'car:abcdef01', 'car:1234567', 'train:2027-01-01-a'], mine = w.park(2, { links, why: 'Convert the old files (+1)' });
	list(mine.file, mine.id, mine.cwd, [{ id: 1, subject: 'Convert the old files', status: 'pending', metadata: { waitsOn: `todo:${uid}` } }, { id: 2, subject: 'Publish the tool', status: 'pending', metadata: { waitsOn: 'car:abcdef01 car:1234567 train:2027-01-01-a' } }]);
	const on = ['Save format 2', 'APP-12'], until = at + 2 * HOUR + 120_000, row = awayOf(w.dir, at).rows.find(r => r.session === mine.id)!;
	assert.deepEqual(row.condition, { by: 'work', until, on, trains: ['2027-01-01-a'], unnamed: ['Publish the tool'] });
	assert.match(awayText(w.dir, at, new Set()), new RegExp(`main 2 · api · Convert the old files \\(\\+1\\) · waits for «Save format 2», «APP-12», train 2027-01-01-a and 1 more · at the latest ${shortTime(until, at)}\n`));
	const look = lookAway(w.dir, 'main 2', at)!; assert.deepEqual(look.waitsFor, [{ link: links[0], name: on[0] }, { link: links[1], name: on[1] }, { link: links[2], name: 'Publish the tool', unnamed: true }, { link: links[3], name: '2027-01-01-a' }]); assert.deepEqual(look.waits.slice(0, 2), [`todo:${uid} «Save format 2» of main 1`, 'car:abcdef01 (APP-12)']);
});

test('what nothing here names is never said as if the waiting todo were the condition', () => {
	const w = store(), mine = w.park(1, { links: ['car:1234567'], why: 'Publish the tool' });
	writeFileSync(mine.file, line({ type: 'session', id: mine.id, cwd: mine.cwd }) + line({ type: 'custom', id: 'e1', parentId: null, customType: 'todo/v1', data: { v: 1, tasks: [{ id: 1, subject: 'Publish the tool', status: 'pending', metadata: { waitsOn: 'car:1234567' } }], nextId: 9 } }));
	assert.match(awayText(w.dir, at, new Set()), /main 1 · api · Publish the tool · waits for what «Publish the tool» waits for · at the latest/);
	assert.match(JSON.stringify(awaySection(w.dir, at, new Set(), { name: 'main 1' })), /"waitsFor":\["what «Publish the tool» waits for"\]/);
});

test('a check pause comes back after seven days of checks at the latest, or on its own date before that', () => {
	const w = store(), check = { command: 'x', cwd: w.dir, minutes: 5 };
	w.park(2, { check, until: at + 30 * DAY }); w.park(3, { check, until: at + 2 * DAY }); w.park(4, { check, until: at + 30 * DAY, links: ['ticket:APP-9'] });
	assert.deepEqual([2, 3, 4].map(n => awayOf(w.dir, at).rows.find(r => r.session === uuid(n))!.condition!.until), [at + 7 * DAY, at + 2 * DAY, at + 7 * DAY]);
});

test('board_read: counts by default, the list for a project or a name, a look for a name in the reader’s own workspace only', async () => {
	world = new World(); const w = store(world.stateDir), tower = world.tower('tower-a', 'wA:t9', 'wA:p9'); await tower.start();
	const read = async (args: object) => (await tower.tool('board_read', { scope: 'local', ...args })).details as Record<string, never> & { local?: { main: string }[]; counts: { away: { count: number; closedByThemselves: number } }; away: { count?: number; list?: { main: string }[]; needSomebody?: { main: string }[]; closedByThemselves?: { main: string }[] & number; answer?: string }; refused?: string };
	const before = (await tower.tool('board_read', { scope: 'local' })).content.map(c => c.type === 'text' ? c.text : '').join('').split('\n').length;
	for (let n = 1; n <= 30; n++) w.park(n);
	w.park(40, {}, 'wB', 'web'); w.closed(50);
	const text = (await tower.tool('board_read', { scope: 'local' })).content.map(c => c.type === 'text' ? c.text : '').join('');
	assert.equal(text.split('\n').length, before, 'no row for each parked main'); const list = await read({});
	assert.equal(list.counts.away.count, 31); assert.equal(list.counts.away.closedByThemselves, 1); assert.deepEqual(list.local?.filter(r => r.main.startsWith('main')), []);
	w.park(41, { failed: 'launcher down' }); assert.deepEqual((await read({})).local?.filter(r => r.main.startsWith('main')).map(r => r.main), ['main 41']);
	const waits = (await read({ only: 'waits' })).away; assert.equal(waits.count, 32, 'it counts with the others'); assert.equal(waits.list, undefined); assert.deepEqual(waits.needSomebody?.map(r => r.main), ['main 41']);
	assert.deepEqual((await read({ only: 'waits', repo: 'web' })).away.list?.map(r => r.main), ['main 40']); assert.deepEqual((await read({ only: 'waits', name: 'main 50' })).away.closedByThemselves?.map(r => r.main), ['main 50']);
	assert.deepEqual((await read({ level: 'query', repo: 'web' })).local?.map(r => r.main), ['main 40']);
	assert.equal((await read({ level: 'detail', name: 'main 7' })).away.answer, 'Answer 7: the draft is ready.'); assert.equal((await read({ level: 'detail', name: 'main 50' })).away.answer, 'Answer 50: the draft is ready.');
	const other = await read({ level: 'detail', name: 'main 40' }); assert.match(other.refused!, /belongs to workspace wB/); assert.doesNotMatch(JSON.stringify(other), /the draft is ready/);
});

test('a plain main reads of a put-away main what it reads of a live one: its row, never its last answer, file or folder', async () => {
	world = new World(); const w = store(world.stateDir); await world.tower('tower-a', 'wA:t9', 'wA:p9').start(); world.herdr.addTab('wA:t3', 'live');
	const main = world.agent({ id: 'asking-main', name: 'asking', pane: 'wA:p1', tab: 'wA:t1', ui: true }), live = world.agent({ id: 'live-main', name: 'live one', pane: 'wA:p3', tab: 'wA:t3', ui: true });
	for (const a of [main, live]) { await a.start(); await a.call('boss_promote'); }
	live.transcript.push({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: 'the draft is ready' } } as never);
	const { cwd } = w.park(1); w.park(2, {}, 'wB', 'web'); w.closed(3);
	const read = async (name: string) => (await main.tool('board_read', { scope: 'local', level: 'detail', name })).details as { away?: unknown; local?: { main: string }[] };
	for (const name of ['live one', 'main 1', 'main 2']) {
		const got = await read(name), text = JSON.stringify(got);
		assert.equal(got.away, undefined, name); assert.equal(got.local?.[0]?.main, name); assert.doesNotMatch(text, /the draft is ready|\.jsonl/, name); assert.ok(!text.includes(cwd), name);
	}
	await assert.rejects(read('main 3'), /No matching main/, 'a tab that ended is no row either');
});

test('a tower wakes a main of its own workspace with what to do, not one of another; the head wakes any', async () => {
	world = new World(); const w = store(world.stateDir), tower = world.tower('tower-a', 'wA:t9', 'wA:p9'); await tower.start();
	const mine = w.park(1), other = w.park(2, {}, 'wB'), wake = (session: string) => tower.tool('boss_revive_main', { action: 'revive', session, reason: 'answer the review' });
	assert.match(JSON.stringify(await tower.tool('boss_revive_main', { action: 'list' })), /Paused: 1 /);
	assert.match(JSON.stringify(await wake('main 1')), /Wake requested for main 1\..*Its waits stay as they were/);
	const park = loadRecord(recordPath(w.dir, mine.file))!.park!; assert.match(park.wake!, /^tower .* opened it by hand\.$/); assert.deepEqual(readLedger(w.dir, mine.file).missed.map(m => m.text), ['answer the review']);
	await assert.rejects(wake('main 2'), /Not revived: main 2 .*belongs to workspace wB/); assert.equal(loadRecord(recordPath(w.dir, other.file))?.park?.wake, undefined);
	const head = { boardDir: join(w.dir, 'board'), now: () => at } as unknown as HeadHost;
	assert.match((await headTool(head, 'boss_revive_main', { action: 'revive', session: other.id, reason: 'he asks for it' })).text, /Wake requested/); assert.match(loadRecord(recordPath(w.dir, other.file))!.park!.wake!, /head tower/);
	await assert.rejects(headTool(head, 'boss_revive_main', { action: 'revive', session: 'nobody', reason: 'x' }), /revives no dead main/);
});

test('pressed twice, and pressed as its timer fires: one reopening, every word kept once, and the waits are said to stay', async () => {
	const w = store(), s = sweeper(w), { id, file } = w.park(1);
	assert.equal(wakeAway(w.dir, id, { by: BOSS, words: 'Check the log' }, at)?.status, 'asked'); assert.equal(wakeAway(w.dir, id, { by: BOSS, words: 'Check the log' }, at)?.status, 'already asked');
	const row = { record: loadRecord(recordPath(w.dir, file)) } as unknown as DeadRow, text = parkWelcome(row, readLedger(w.dir, file).missed, at);
	assert.equal(text.match(/Check the log/g)?.length, 1); assert.match(text, /The boss opened it by hand\.\nThat settles none of your waits/); assert.match(text, /^Message from the boss: Check the log$/m);
	s.clock.now = at + 3 * HOUR; await Promise.all([s.sweep(), s.sweep()]); await s.sweep();
	assert.deepEqual(s.calls.map(c => c.session), [id]);
	const timer = w.park(2, { wake: 'The wake deadline arrived.' }); wakeAway(w.dir, timer.id, { by: BOSS, words: 'And this' }, at);
	const park = loadRecord(recordPath(w.dir, timer.file))!.park!; assert.equal(park.wake, 'The wake deadline arrived. The boss opened it by hand.', 'the first cause stays, and his press counts as his input'); assert.equal(park.hand, undefined); assert.equal(readLedger(w.dir, timer.file).missed[0]?.text, 'And this');
	assert.equal(returnedAt([{ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(at).toISOString(), details: { message: { content: { text } } } }]), at, 'the hour before sb may park it again starts');
});

test('a red device: a tower’s wake says that it waits for room; his own press opens now and says what alone can hold it', () => {
	const w = store(), { id, file } = w.park(1); w.red();
	const woke = wakeAway(w.dir, id, { by: 'tower' }, at)!;
	assert.equal(woke.status, 'waiting for room'); assert.match(woke.text, /device is red, so it waits up to 10 minutes for room/);
	changePark(w.dir, file, at, p => ({ ...p, red: true }));
	const his = wakeAway(w.dir, id, { by: BOSS }, at)!, park = loadRecord(recordPath(w.dir, file))!.park!;
	assert.equal(his.status, 'already asked'); assert.doesNotMatch(his.text, /10 minutes/); assert.match(his.text, /checks now; only critically short memory/);
	assert.deepEqual([park.pressed, park.red, awayOf(w.dir, at).room], [true, undefined, 0]);
	changePark(w.dir, file, at, p => ({ ...p, critical: true })); assert.match(wakeAway(w.dir, id, { by: BOSS }, at)!.text, /Memory is critically short, so nothing opens now/);
	const late = w.closed(5); wakeAway(w.dir, late.id, { by: BOSS }, at); assert.equal(loadRecord(recordPath(w.dir, late.file))!.park!.pressed, true, 'a finished tab too');
	const back = w.park(6); wakeAway(w.dir, back.id, { by: BOSS, why: 'Something arrived while it closed.' }, at); assert.equal(loadRecord(recordPath(w.dir, back.file))!.park!.pressed, undefined, 'sb’s own reopening is no press');
});

test('his press on a tab that is already due counts as his hand, once; that of a tower or of sb does not', () => {
	const w = store(), due = 'The wake deadline arrived.', said = (o: { by: string; why?: string }, wake = due) => {
		const { id, file } = w.park(1, { wake }); wakeAway(w.dir, id, o, at); wakeAway(w.dir, id, o, at); const record = loadRecord(recordPath(w.dir, file))! as RoleRecord & { file: string };
		return byHisHand({ type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: parkWelcome({ session: id, file, record, verdict: { state: 'live', reason: '' } }, [], at) } } } }) && record.park!.wake;
	};
	assert.equal(said({ by: BOSS }), `${due} ${BY_HAND}`); assert.equal(said({ by: BOSS }, BY_HAND), BY_HAND); assert.equal(said({ by: 'tower' }), false); assert.equal(said({ by: BOSS, why: 'Something arrived.' }), false);
});
test('a tab that closed by itself while a car of it still rides can be opened again', () => {
	const w = store(), { id, file } = w.closed(3); writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at, ended: { reason: 'handed-over-car', at, cars: ['c1'] } }));
	assert.match(wakeAway(w.dir, id, { by: BOSS }, at)!.text, /^Opening main 3 again/); assert.equal(parkedRoles(w.dir)[0]?.park.session, id); assert.equal(awayOf(w.dir, at).closed.length, 0);
});
test('a plain main learns that a reopening failed, never the path of its file or folder, at any level; its tower learns why', async () => {
	world = new World(); const w = store(world.stateDir), tower = world.tower('tower-a', 'wA:t9', 'wA:p9'); await tower.start();
	const main = world.agent({ id: 'asking-main', name: 'asking', pane: 'wA:p1', tab: 'wA:t1', ui: true }); await main.start(); await main.call('boss_promote');
	const { file } = w.park(1, { failed: 'session file: its working folder (/x/secret) is outside the checkout' }); w.park(2, { failed: 'No tower serves workspace wA' });
	const read = async (from: typeof main, args: object) => JSON.stringify((await from.tool('board_read', { scope: 'local', ...args })).details);
	for (const args of [{}, { level: 'query', name: 'main' }, { level: 'detail', name: 'main 1' }, { only: 'waits' }, { only: 'waits', name: 'main' }]) {
		const text = await read(main, args); assert.match(text, /main 1/); assert.match(text, /its tower or the boss can say why/); assert.ok(!text.includes(file) && !text.includes('/x/secret'), JSON.stringify(args));
	}
	assert.match(await read(main, { only: 'waits' }), /No tower serves workspace wA/); assert.match(await read(tower, { only: 'waits' }), /\/x\/secret/); assert.ok((await read(tower, { level: 'query', name: 'main' })).includes(file));
});
test('a time that has passed is overdue, never still "until": inside the fold at first, outside it after fifteen minutes', () => {
	const w = store(), one = w.park(1), due = at + 2 * HOUR + 60_000; w.park(2, { until: at + 9 * HOUR });
	const board = (now: number) => boardCommand({ dir: join(w.dir, 'board'), now, net: { sessions: [], ps: [] } });
	assert.equal(awayOf(w.dir, due - 1).rows[0]?.overdue, undefined);
	const soon = awayOf(w.dir, due + 60_000); assert.equal(soon.needs.length, 0); assert.equal(soon.rows[0]?.overdue, due); assert.equal(soon.next, at + 9 * HOUR, 'the next wake lies ahead');
	assert.match(awayText(w.dir, due + 60_000, new Set()), new RegExp(`main 1 · api · wait 1 · overdue since ${shortTime(due, due + 60_000)}`));
	const late = awayOf(w.dir, due + 15 * 60_000); assert.deepEqual(late.needs.map(r => [r.session, r.state, r.status]), [[one.id, 'overdue', 'waiting']]); assert.equal(late.rows.length, 1);
	const row = board(due + 15 * 60_000).split('\n').find(l => l.includes('main 1'))!; assert.match(row, /Overdue: it should have reopened at/); assert.doesNotMatch(row, /; until/);
});

test('a wake he asked for that brings nothing back for fifteen minutes is overdue too', () => {
	const w = store(), { id } = w.park(1), when = at + 60_000; wakeAway(w.dir, id, { by: BOSS }, when);
	assert.deepEqual(awayOf(w.dir, when + 60_000).rows.map(r => [r.status, r.overdue]), [['wake', undefined]]); assert.deepEqual(awayOf(w.dir, when + 15 * 60_000).needs.map(r => [r.state, r.status, r.overdue]), [['overdue', 'wake', when]]);
});

test('a tab that closed by itself is opened again by the ordinary wake, once; it leaves the list then, or after 14 days', async () => {
	const w = store(), s = sweeper(w), { id, file } = w.closed(1);
	assert.match(w.board(), /Paused: 0 · 1 closed by themselves/); assert.equal(lookAway(w.dir, id, at)?.kind, 'closed');
	assert.match(wakeAway(w.dir, 'main 1', { by: BOSS, words: 'One more thing' }, at)!.text, /^Opening main 1 again/);
	const back = parkWelcome({ record: loadRecord(recordPath(w.dir, file)) } as unknown as DeadRow, readLedger(w.dir, file).missed, at); assert.match(back, /One more thing/);
	assert.equal(returnedAt([{ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(at).toISOString(), details: { message: { content: { text: back } } } }]), at, 'an hour open before sb may park it');
	assert.deepEqual(closedTabs(w.dir, at), []); await s.sweep(); await s.sweep(); assert.deepEqual(s.calls.map(c => c.session), [id]);
	const old = w.closed(2, at - 14 * DAY); assert.equal(wakeAway(w.dir, old.id, { by: BOSS }, at), undefined);
	const lost = w.closed(3); rmSync(lost.cwd, { recursive: true }); assert.throws(() => wakeAway(w.dir, lost.id, { by: BOSS }, at), /folder of main 3 is gone/); assert.equal(existsSync(recordPath(w.dir, lost.file)), false);
	assert.equal(existsSync(file), true);
});

test('put away is one status: neither quit, dead nor stale, whatever the age of its file', () => {
	const w = store(), { file } = w.park(1), record = loadRecord(recordPath(w.dir, file));
	assert.equal(classify({ now: at + 9 * DAY, record, mtimeMs: at, held: false, listed: false, recovering: false }).state, 'parked');
	assert.equal(classify({ now: at + 9 * DAY, record, mtimeMs: at, held: true, listed: false, recovering: false }).state, 'live');
});

test('Wake now and board wake start the ordinary sweep without waiting for a minute tick', async () => {
	for (const page of [true, false]) {
		const w = store(), s = sweeper(w), { id } = w.park(1);
		let pending: Promise<void> | undefined;
		const sweepParked = () => { pending = s.sweep(); };
		if (page) {
			const control = createControl({ stateDir: w.dir, tower: { sweepParked }, csrf: 'x' } as never);
			const post = (op: string, session: string) => control.run(['board', op, ''], { session }, { remote: false, secure: false } as never);
			await post('look', id); await post('wake', 'nobody'); assert.equal(pending, undefined);
			await post('wake', id);
		} else {
			awayCommand(w.dir, 'show', id, at, sweepParked); awayCommand(w.dir, 'wake', 'nobody', at, sweepParked); assert.equal(pending, undefined);
			awayCommand(w.dir, 'wake', id, at, sweepParked);
		}
		await pending;
		assert.deepEqual(s.calls.map(c => c.session), [id]);
	}
});

/** Sweeps with a launcher that `open`s or throws, on a device that is `red` or not. */
function presses(w: ReturnType<typeof store>, red: boolean, open: (session: string) => Promise<void> = async () => {}) {
	const calls: string[] = [], live: string[] = [];
	const watch = createDeadWatch({ stateDir: w.dir, root: w.root, now: () => at, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => live.map(id => ({ id })), recovering: () => false, workspaces: async () => [{ workspace: 'wA' }], notice: () => true, log() {},
		parking: { red: () => red, answered: () => false, revive: async (_: string, r: ReviveRequest) => { calls.push(r.session); await open(r.session); live.push(r.session); } } } as unknown as DeadWatchDeps);
	return { calls, watch, press: (id: string) => { wakeAway(w.dir, id, { by: BOSS }, at); watch.kick(); } };
}
test('a press opens its own tab only: on a red device the waiting ones keep their turn of one a minute', async () => {
	const w = store(), s = presses(w, true), due = [1, 2, 3].map(n => w.park(n, { wakeAt: at - 20 * 60_000 + n, wake: 'due' }).id), his = [11, 12].map(n => w.park(n).id);
	for (const id of his) { s.press(id); await until(() => s.calls.includes(id), 'his tab opens'); }
	await new Promise(r => setTimeout(r, 50));
	assert.deepEqual(s.calls, his);
	await s.watch.sweep(); assert.deepEqual(s.calls, [...his, due[0]]);
});
test('a press during a sweep costs no other tab its second try', async () => {
	const w = store(), bad = w.park(1, { wake: 'due', wakeAt: at }), a = w.park(2);
	let go = () => {}; const gate = new Promise<void>(r => (go = r));
	const s = presses(w, false, async id => { if (id === bad.id) { await gate; throw new Error('Herdr is busy'); } }), first = s.watch.sweep();
	await until(() => s.calls.length > 0, 'the first try');
	s.press(a.id); s.press(a.id); go(); await first;
	await until(() => s.calls.includes(a.id), 'his tab opens');
	await new Promise(r => setTimeout(r, 50));
	assert.deepEqual(s.calls, [bad.id, a.id]);
	const park = loadRecord(recordPath(w.dir, bad.file))!.park!;
	assert.deepEqual([park.failures, park.failed], [1, undefined]);
});

test('the page looks and wakes through the server, with his words; a session that is not put away is refused', async () => {
	const w = store(), { id, file } = w.park(1), control = createControl({ stateDir: w.dir, lookup: () => undefined, csrf: 'x', canonical: () => undefined } as never);
	const post = (key: string, json: Record<string, unknown>) => control.run(['board', key, ''], json, { remote: false, secure: false } as never) as Promise<{ status: number; body: { look?: { answer?: string }; reason?: string } }>;
	assert.equal((await post('look', { session: id })).body.look?.answer, 'Answer 1: the draft is ready.'); assert.equal(loadRecord(recordPath(w.dir, file))?.park?.wake, undefined);
	assert.equal((await post('wake', { session: id, text: 'Go on' })).status, 200); assert.equal(readLedger(w.dir, file).missed[0]?.text, 'Go on'); assert.equal(loadRecord(recordPath(w.dir, file))?.park?.hand, true);
	assert.equal((await post('wake', { session: 'nobody' })).status, 409); assert.equal((await post('wake', { session: id, text: 7 })).status, 400);
});

test('for ADE: the snapshot names each put-away main with its agent, state, words and next wake, and its history is found by key while no pi runs', async () => {
	const w = store(), { id, file } = w.park(1), bad = w.park(2, { failed: 'launcher down' }), asks = w.park(3, { boss: { need: 'the file path', next: at } }), over = w.closed(4);
	const net = netSource({ run: async () => '{}', sessions: async () => [], world: async () => ({ panes: [], tabs: [], workspaces: [] }), agents: { look: async () => {}, of: (s: string) => ({ agent: s === id ? 'first-session' : s }), heir: () => undefined }, board: boardSeam({ dir: join(w.dir, 'board'), now: () => at }) } as never);
	assert.equal(net.lookup('nobody'), undefined);
	const { away } = await net.read(), pick = (r: { session: string; agent?: string; kind: string; state?: string }) => [r.session, r.agent, r.kind, r.state];
	assert.deepEqual(away!.rows.map(pick), [[id, 'first-session', 'parked', 'waits']]); assert.deepEqual(away!.needs.map(pick), [[bad.id, bad.id, 'parked', 'failed'], [asks.id, asks.id, 'parked', 'boss']]); assert.deepEqual(away!.closed.map(pick), [[over.id, over.id, 'closed', undefined]]);
	const { name, project, workspace, why, until } = away!.rows[0]!; assert.deepEqual([name, project, workspace, why, until], ['main 1', 'api', 'wA', 'wait 1', at + 2 * HOUR + 60_000]);
	const { key, live, file: at1 } = net.lookup(id)!; assert.deepEqual([key, live, at1], [id, false, file]); assert.equal(net.lookup(over.id)?.file, over.file);
});

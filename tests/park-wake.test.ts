import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { changePark, loadRecord, parkedRoles, parkRole, recordPath, rolesDir, wakeParked } from '../src/roles.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { redRoom } from '../src/server/parkwatch.ts';
import { noteMissed, parkWelcome, readLedger, takeLock, type DeadRow } from '../src/revive.ts';
import { writeCap } from '../src/capacity.ts';
import { directRoute } from '../src/server/towerdirect.ts';
import { boardSeam } from '../src/boardview.ts';
import { awayOf, wakeAway } from '../src/away.ts';
import { boardCommand } from '../src/boardcmd.ts';
import { awayText } from '../src/parkboard.ts';
import { keepAnswer } from '../src/parkboss.ts';
import { lookupOwners } from '../src/ownersources.ts';
import { purgeTopics, readTopic, topicsDir, writeTopic } from '../src/topic.ts';
import { BOSS, BY_HAND, DAY, HOUR, type Parked } from '../src/waitparking.ts';
import { opener, type ReviveRequest } from '../src/opener.ts';

const id = 'beefface-0000-4000-8000-000000000000';
function rig(check?: string) {
	const dir = mkdtempSync(join(tmpdir(), 'sb-park-wake-')), root = join(dir, 'sessions'), file = join(root, `stamp_${id}.jsonl`), path = recordPath(dir, file);
	mkdirSync(root); mkdirSync(rolesDir(dir));
	const at = Date.now(), clock = { now: at }, notices: string[] = [], calls: ReviveRequest[] = [], data = { red: false, live: false, fail: false, recovering: false, settled: false };
	writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: dir }) + '\n');
	writeFileSync(path, JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
	const park: Parked = { session: id, name: 'Build', why: 'CI', until: at + 10 * DAY, tickets: [], links: [], ...(check && { check: { command: check, cwd: dir, minutes: 5 }, next: at }) };
	parkRole(dir, file, 'p', at, park);
	const d = { stateDir: dir, root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => data.live ? [{ id, name: 'Build' }] : [], recovering: () => data.recovering,
		workspaces: async () => [{ workspace: 'wA', checkout: dir }], notice: (_ws: string, text: string) => !!notices.push(text), log(event: string, fields: { why?: string }) { if (event === 'dead-sweep-failed') assert.fail(fields.why); },
		parking: { red: () => data.red, answered: () => data.settled, revive: async (_ws: string, request: ReviveRequest) => {
			calls.push(request); if (data.fail) throw new Error('launcher down'); data.live = true;
		} },
	} as unknown as DeadWatchDeps;
	const restart = () => {
		const server = createDeadWatch(d);
		return { sweep: async () => { await server.sweep(); await server.checksSettled(); } };
	}, read = () => loadRecord(path)?.park;
	return { d, data, calls, clock, at, restart, read, file, dir, notices, edit: (patch: Partial<Parked>) => changePark(dir, file, at, p => ({ ...p, ...patch })) };
}
const boardText = (w: ReturnType<typeof rig>) => boardCommand({ dir: join(w.dir, 'board'), now: w.clock.now, net: { sessions: [], ps: [] } });

test('each parked record ends with the same conversation open and every kept message delivered, or one recovery notice, never silence', async () => {
	for (const how of ['gone', 'unserved']) {
		const w = rig(), notices: string[] = [];
		w.d.workspaces = async () => []; w.d.head = () => 'head'; w.d.existing = async () => new Set(how === 'gone' ? [] : ['wA']);
		w.d.notice = (ws, text) => !!notices.push(`${ws}: ${text}`);
		await w.restart().sweep(); assert.deepEqual(notices, []);
		if (how === 'gone') w.clock.now += 12 * DAY; else wakeParked(w.dir, id, 'Wake now');
		await w.restart().sweep(); w.clock.now += 59999; await w.restart().sweep();
		assert.deepEqual(notices, []); assert.equal(w.read()?.failed, undefined);
		w.clock.now++; await w.restart().sweep(); await w.restart().sweep();
		assert.equal(notices.length, 1, how); assert.match(notices[0]!, /^head: .*pi --session/); assert.equal(w.calls.length, 0);
		assert.ok(w.read()?.failed); assert.equal(w.read()?.told, true);
	}
});

test('the welcome says which time loop is still to come and which was missed', () => {
	const at = Date.parse('2026-01-02T03:00:00Z'), due = at + 3 * HOUR, park: Parked = { session: id, name: 'Build', why: 'CI', auto: true, loops: [{ id: '1', at: due, kind: 'once', what: 'look', ends: due + DAY }], until: due - 300_000, tickets: [], links: [] };
	const row = { record: { park, ended: { at, reason: 'parked' } } } as unknown as DeadRow;
	assert.match(parkWelcome(row, [], due - 300_000), /by itself.*\n.*will wake you.*1 \(2026-01-02T06:00:00.000Z: "look"\)/);
	assert.match(parkWelcome(row, [], due + 1), /passed while this tab was closed/);
	delete park.loops; delete park.auto; assert.doesNotMatch(parkWelcome(row, [], due), /by itself|will wake you|One-shot/);
});

test('an unserved wait tells the next head just once and retries when its own tower returns', async () => {
	const w = rig(), served = w.d.workspaces;
	w.d.workspaces = async () => []; wakeParked(w.dir, id, 'Start');
	await w.restart().sweep(); w.clock.now += 60000; await w.restart().sweep();
	assert.match(w.read()?.failed ?? '', /No tower/); assert.deepEqual(w.notices, []); assert.ok(!w.read()?.told);
	w.d.head = () => 'head'; await w.restart().sweep(); await w.restart().sweep(); assert.equal(w.notices.length, 1);
	w.d.workspaces = served; await w.restart().sweep(); await w.restart().sweep();
	assert.equal(w.calls.length, 1); assert.equal(w.read(), undefined);
});

test('the local board, owner lookup and topic purge still see the parked main after a week', async () => {
	const w = rig('echo not-for-display'); w.edit({ tickets: ['DEMO-23'] });
	const dir = topicsDir(w.dir); writeTopic(dir, { v: 1, name: 'Build', scope: 'CI', repos: ['demo'], session: id, at: w.at, by: 'tower' });
	w.clock.now += 6 * DAY;
	const seam = boardSeam({ dir: join(w.dir, 'board'), now: () => w.clock.now });
	assert.deepEqual(seam.rows({ bases: [] })?.filter(r => r.state === 'parked') ?? [], [], 'behind the fold: it needs nobody'); assert.equal(seam.away()?.rows[0]?.session, id);
	w.clock.now += 2 * DAY; purgeTopics(dir, new Set(), w.clock.now);
	assert.equal(readTopic(dir, id)?.name, 'Build');
	const text = awayText(w.dir, w.clock.now, new Set());
	assert.match(text, /Build.*CI/); assert.doesNotMatch(text, /not-for-display/);
	const got = await lookupOwners({ ticket: 'DEMO-23', key: 'demo-23' }, { stateDir: w.dir, live: new Map(), now: w.clock.now });
	assert.ok(got.owners.some(o => o.session === id && o.state === 'parked' && o.relation === 'waiting'));
});

test('a route for the parked topic wakes its owner and keeps the original event until a confirmed delivery', async () => {
	const w = rig(), notices: string[] = [];
	writeTopic(topicsDir(w.dir), { v: 1, name: 'Build', scope: 'CI', repos: ['demo/api'], session: id, at: w.at, by: 'tower' });
	await directRoute({ stateDir: w.dir, read: async () => ({ sessions: [], ps: [] }), handOff: async () => assert.fail('no offline hand-off'), book: () => assert.fail('nothing delivered') },
		{ ws: 'wA', from: { id: 'sender' }, message: { id: 'req-1', text: 'Run checks.' }, reply: async () => {}, queue: note => notices.push(note), seen: () => assert.fail('still pending'), log() {} }, 'demo/api');
	assert.match(w.read()?.wake ?? '', /route/i); assert.equal(notices.length, 1);
	assert.ok(notices[0]!.includes(id)); assert.doesNotMatch(notices[0]!, /open one with boss_open_main/);
});

test('a second request for the parked topic wakes its owner and cannot create a duplicate', async () => {
	const w = rig();
	writeTopic(topicsDir(w.dir), { v: 1, name: 'Build', scope: 'CI', repos: ['demo'], session: id, at: w.at, by: 'tower' });
	const open = opener({ stateDir: w.dir, workspaceId: 'wA', cwd: w.dir, sessions: async () => [{ id: 'sender' }], tower: () => ({ id: 'tower', name: 'Tower' }), sleep: async () => {}, send: async () => ({ status: 'sent' }),
		run: async args => { assert.equal(args.join(' '), 'workspace list'); return JSON.stringify({ result: { workspaces: [{ workspace_id: 'wA', label: 'Demo' }] } }); } });
	await assert.rejects(open({ request: 'Continue after CI', topic: { name: 'Build' }, sender: 'sender' }), /waking|wake requested/i);
	assert.match(w.read()?.wake ?? '', /Build/);
});

test('the command survives restart, returns 75 then 0, and wakes once even on concurrent looks', async () => {
	const w = rig('echo look >> count; if [ -f flag ]; then echo "done"; exit 0; fi; touch flag; exit 75');
	const server = w.restart(); await Promise.all([server.sweep(), server.sweep()]);
	assert.ok(existsSync(join(w.dir, 'flag'))); assert.equal(w.calls.length, 0);
	await w.restart().sweep(); assert.equal(w.calls.length, 0);
	w.clock.now += HOUR; await w.restart().sweep(); await server.sweep();
	assert.equal(readFileSync(join(w.dir, 'count'), 'utf8'), 'look\nlook\n'); assert.equal(w.calls.length, 1);
	assert.equal(w.calls[0]?.session, id); assert.equal(w.read(), undefined);
});
test('time and message together, red pressure, restore and sleep: remember the first cause, one reopen', async () => {
	const w = rig(); w.clock.now += 10 * DAY + 60_000; w.data.red = true;
	noteMissed(w.dir, w.file, w.clock.now, 'tower', 'finish build');
	await w.restart().sweep(); assert.equal(w.read()?.red, true); assert.equal(w.calls.length, 0);
	w.data.red = false; w.data.recovering = true; await w.restart().sweep(); assert.equal(w.calls.length, 0);
	w.data.recovering = false; await w.restart().sweep(); assert.equal(w.calls.length, 1);
});
test('red: a due wake waits ten minutes for room, then opens, one tab a look, the longest due first; critical memory keeps it closed and overdue', async () => {
	const w = rig(), due = w.at + HOUR, more = ['cafe0001', 'cafe0002'].map(n => `${n}-0000-4000-8000-000000000000`); w.edit({ until: due + 120_000 }); w.data.red = true;
	for (const [i, s] of more.entries()) {
		const file = join(w.dir, 'sessions', `stamp_${s}.jsonl`); writeFileSync(file, JSON.stringify({ type: 'session', id: s, cwd: w.dir }) + '\n');
		writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at: w.at })); parkRole(w.dir, file, 'p', w.at, { session: s, name: s, why: 'window', until: due + i * 60_000, tickets: [], links: [] });
	}
	const live: string[] = [], opened = () => w.calls.map(c => c.session); w.d.sessions = async () => live.map(id => ({ id })) as never;
	const revive = w.d.parking!.revive; w.d.parking!.revive = async (ws, r) => { await revive(ws, r); live.push(r.session); };
	const server = w.restart(), look = async (minute: number) => { w.clock.now = due + minute * 60_000; await server.sweep(); };
	let critical = true; w.d.parking!.critical = async () => critical;
	await look(2); await look(9); assert.deepEqual(opened(), []); assert.equal(awayOf(w.dir, w.clock.now).needs.length, 0);
	await look(12); assert.deepEqual(opened(), []); assert.deepEqual(awayOf(w.dir, w.clock.now).needs.map(r => [r.state, r.status, r.critical]), Array(3).fill(['overdue', 'red', true]));
	assert.match(boardText(w), /Overdue: .*memory is critically short/);
	critical = false; await look(13); assert.deepEqual(opened(), [more[0]]); await look(14); assert.deepEqual(opened(), more); await look(15); assert.deepEqual(opened(), [...more, id]);
});
test('red: a tab that has joined and only waits for its first message does not hold the turn of the next one', () => {
	const w = rig(); w.edit({ wake: 'x', wakeAt: w.at, joined: true }); w.clock.now += HOUR; assert.equal(redRoom(w.d, new Set([id])).next, undefined);
	assert.equal(redRoom(w.d, new Set()).next, id, 'it joined and closed again'); w.edit({ failed: 'gone' }); assert.equal(redRoom(w.d, new Set()).next, undefined);
});
test('red: a reopening that joined and then failed takes its turn again', async () => {
	const w = rig(), due = w.at + HOUR; w.edit({ until: due }); w.data.red = true; let tries = 0; w.d.parking!.critical = async () => false;
	w.d.parking!.revive = async () => { tries++; w.edit({ joined: true }); if (tries === 1) throw new Error('It did not take its message'); w.data.live = true; };
	const s = w.restart(); for (let m = 0; m <= 12; m++) { w.clock.now = due + m * 60_000; await s.sweep(); }
	assert.equal(tries, 2);
});
test('red: one whose old pi still hangs in its pane does not hold the turn of the others', async () => {
	const w = rig(), due = w.at + HOUR; w.edit({ until: due - 60_000 }); w.data.red = true; w.d.parking!.critical = async () => false; const next = 'b'.repeat(36), live = [{ id, herdrLocation: { paneId: 'p' } }] as object[], opened: string[] = [];
	const file = w.file.replace(id, next); writeFileSync(file, JSON.stringify({ type: 'session', id: next, cwd: w.dir }) + '\n');
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't2', pane: 'p2', file, at: w.at })); parkRole(w.dir, file, 'p2', w.at, { session: next, name: 'next', why: 'x', until: due, links: [], tickets: [] });
	w.d.sessions = async () => live as never; w.d.parking!.revive = async (_ws, r) => { opened.push(r.session); live.push({ id: r.session }); };
	const s = w.restart(); for (let m = 0; m <= 12; m++) { w.clock.now = due + m * 60_000; await s.sweep(); }
	assert.deepEqual(opened, [next]);
});
test('red: the memory is asked about only for a wake that has waited ten minutes', async () => {
	const w = rig(); let asked = 0; w.data.red = true; w.d.parking!.critical = async () => { asked++; return false; };
	w.clock.now = Date.now(); wakeParked(w.dir, id, 'Wake now'); await w.restart().sweep(); w.clock.now += 9 * 60_000; await w.restart().sweep(); assert.equal(asked, 0); assert.equal(w.calls.length, 0);
	w.clock.now += 61_000; await w.restart().sweep(); assert.equal(asked, 1); assert.equal(w.calls.length, 1);
});
test('red: his own press opens at the next look and takes no other’s turn; a tower’s wake, whatever it is called, still waits', async () => {
	const w = rig(), other = 'cafe0001-0000-4000-8000-000000000000', file = join(w.dir, 'sessions', `stamp_${other}.jsonl`); w.data.red = true;
	writeFileSync(file, JSON.stringify({ type: 'session', id: other, cwd: w.dir }) + '\n'); writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't2', pane: 'p2', file, at: w.at }));
	parkRole(w.dir, file, 'p2', w.at, { session: other, name: 'Other', why: 'window', until: w.at + HOUR, tickets: [], links: [] });
	const live: string[] = [], opened = () => w.calls.map(c => c.session); w.d.sessions = async () => live.map(id => ({ id })) as never; w.d.parking!.critical = async () => false;
	const revive = w.d.parking!.revive; w.d.parking!.revive = async (ws, r) => { await revive(ws, r); live.push(r.session); };
	const server = w.restart(); w.clock.now = w.at + HOUR + 11 * 60_000;
	wakeAway(w.dir, id, { by: 'tower The boss' }, w.clock.now); assert.ok(w.read()!.wake!.endsWith(BY_HAND), 'the text alone would pass for his'); assert.equal(w.read()!.pressed, undefined);
	w.d.parking!.critical = async () => true; await server.sweep(); assert.deepEqual(opened(), []); assert.equal(w.read()!.red, true);
	w.d.parking!.critical = async () => false; wakeAway(w.dir, id, { by: BOSS }, w.clock.now);
	await server.sweep(); assert.deepEqual(opened().sort(), [id, other].sort(), 'his press beside the one whose turn it is');
});
test('red: critically short memory holds his press too, the board says why, and it opens once that passes', async () => {
	const w = rig(); let critical = true; w.data.red = true; w.d.parking!.critical = async () => critical; w.clock.now = w.at + 60_000;
	wakeAway(w.dir, id, { by: BOSS }, w.clock.now); assert.equal(awayOf(w.dir, w.clock.now).rows[0]?.status, 'wake');
	await w.restart().sweep(); assert.equal(w.calls.length, 0); assert.match(boardText(w), /Overdue: .*memory is critically short, so nothing opens/);
	assert.deepEqual(awayOf(w.dir, w.clock.now).needs.map(r => [r.state, r.critical]), [['overdue', true]]);
	critical = false; w.clock.now += 60_000; await w.restart().sweep(); assert.equal(w.calls.length, 1);
});
test('red: a press whose reopening failed for good is not carried into another’s wake', async () => {
	const w = rig(); wakeAway(w.dir, id, { by: BOSS }, w.at); assert.equal(w.read()!.pressed, true); w.edit({ failed: 'gone' });
	wakeParked(w.dir, id, 'A message arrived.'); assert.equal(w.read()!.pressed, undefined);
	wakeAway(w.dir, id, { by: BOSS }, w.at); w.edit({ failed: 'gone' }); keepAnswer(w.dir, parkedRoles(w.dir)[0]!, 'outside', 'done', w.at); assert.equal(w.read()!.pressed, undefined, 'an answer after his press failed waits as before');
	wakeAway(w.dir, id, { by: BOSS }, w.at); w.edit({ failed: 'gone' }); wakeAway(w.dir, id, { by: 'tower a' }, w.at); assert.equal(w.read()!.pressed, undefined);
});
test('the look once a minute gives a parked main’s derived topic its name; a tower’s stays', async () => {
	const w = rig(), dir = topicsDir(w.dir), bad = `subagent-chat-${id.slice(0, 8)}`, put = (by: 'derived' | 'tower') => writeTopic(dir, { v: 1, session: id, name: bad, scope: 'x', repos: ['demo'], by, at: w.at });
	put('derived'); await w.restart().sweep(); assert.equal(readTopic(dir, id)?.name, 'Build'); assert.equal(readTopic(dir, id)?.at, w.at);
	put('tower'); await w.restart().sweep(); assert.equal(readTopic(dir, id)?.name, bad);
	w.data.live = true; put('derived'); w.d.sessions = async () => [{ id, name: 'Renamed' }] as never; await w.restart().sweep(); assert.equal(readTopic(dir, id)?.name, 'Renamed', 'open now: the name it has now');
});
test('a closed todo link wakes once without the deadline or a pool copy', async () => {
	const w = rig(); w.edit({ links: ['todo:t_abcdefghij'] });
	await w.restart().sweep(); assert.equal(w.calls.length, 0);
	writeCap(join(w.dir, 'capacity'), { v: 1, session: 'project-a', updated: w.clock.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid: 't_abcdefghij' }] });
	await w.restart().sweep(); assert.equal(w.calls.length, 1);
});

test('a message alone and a settled card each wake before the deadline', async () => {
	for (const how of ['message', 'card', 'click']) {
		const w = rig();
		if (how === 'message') noteMissed(w.dir, w.file, w.clock.now, 'tower', 'hello');
		else if (how === 'card') w.data.settled = true;
		else wakeParked(w.dir, id, 'Wake now');
		await w.restart().sweep(); assert.equal(w.calls.length, 1, how);
	}
});
test('two bad checks wake; the seven-day cutoff does not run a stale command', async () => {
	const w = rig('echo error >&2; exit 3'); await w.restart().sweep(); assert.equal(w.calls.length, 0);
	w.clock.now += HOUR; await w.restart().sweep(); assert.equal(w.calls.length, 1);
	const stale = rig('touch stale; exit 75'); stale.clock.now += 8 * DAY; await stale.restart().sweep();
	assert.equal(stale.calls.length, 1); assert.equal(existsSync(join(stale.dir, 'stale')), false);
});
test('an occupied revive lock is not a failed wake, even on the second sweep', async () => {
	const w = rig(), release = takeLock(w.dir, w.file, w.at); wakeParked(w.dir, id, 'Wake now');
	w.d.parking!.revive = async (_ws, request) => { const done = takeLock(w.dir, w.file, w.clock.now); w.calls.push(request); done(); };
	try {
		await w.restart().sweep(); w.clock.now += 60000; await w.restart().sweep();
		assert.equal(w.read()?.failures ?? 0, 0); assert.deepEqual(w.notices, []);
	} finally { release(); }
	await w.restart().sweep(); assert.equal(w.calls.length, 1);
});

test('a handed-over todo wakes on the car book’s landing before the deadline', async () => {
	const w = rig(), uid = 't_abcdefghij'; w.edit({ links: [`todo:${uid}`] });
	w.d.parking!.todoFate = ref => ref === uid ? { holder: 'other', where: { is: 'landed', at: w.at, slip: { from: 'other', app: 'demo', branch: 'topic', head: 'acbacba', tickets: [], at: w.at } } } : undefined;
	await w.restart().sweep(); assert.equal(w.calls.length, 1);
});

test('two checks can run beside the sweep without blocking a wake or starting the same session twice', async () => {
	const w = rig('exit 75'), gate = Promise.withResolvers<void>(), running: string[] = [];
	for (const n of [1, 2, 3]) {
		const session = id.slice(0, -1) + n, file = w.file.replace(id, session), r = loadRecord(recordPath(w.dir, w.file))!;
		writeFileSync(file, JSON.stringify({ type: 'session', id: session, cwd: w.dir }) + '\n');
		writeFileSync(recordPath(w.dir, file), JSON.stringify({ ...r, file, park: { ...r.park, session, check: { ...r.park!.check, command: `exit 75 #${n}` }, ...(n === 3 && { wake: 'ready' }) } }));
	}
	// This world has four sessions: only the one the opener actually returned is live.
	w.d.sessions = async () => w.calls.map(({ session }) => ({ id: session, name: 'Build' }));
	w.d.parking!.run = async check => { running.push(check.command); await gate.promise; return { code: 75, output: '' }; };
	const server = createDeadWatch(w.d);
	try {
		await server.sweep(); assert.equal(w.calls.length, 1); assert.equal(running.length, 2);
		w.clock.now += HOUR; await server.sweep(); assert.equal(new Set(running).size, 2); assert.equal(running.length, 2);
	} finally { gate.resolve(); await server.checksSettled(); }
	await server.sweep(); await server.checksSettled(); assert.equal(new Set(running).size, 3);
});

test('normal check exit kills the remaining process group even with output redirected', async () => {
	const w = rig('sleep 60 </dev/null >/dev/null 2>&1 & echo $! > child; exit 75');
	const server = createDeadWatch(w.d); await server.sweep(); await server.checksSettled();
	const pid = Number(readFileSync(join(w.dir, 'child'), 'utf8').trim()); assert.ok(pid > 1);
	const gone = () => { try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; } };
	try { for (let i = 0; i < 100 && !gone(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(gone()); } // the kernel reaps an orphan a moment after SIGKILL
	finally { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
});

test('a failed launch retries once then notifies the workspace and leaves recovery on the board', async () => {
	const w = rig(); w.data.fail = true; wakeParked(w.dir, id, 'Wake now');
	for (let i = 0; i < 4; i++) { w.clock.now += HOUR; await w.restart().sweep(); }
	assert.equal(w.calls.length, 2); assert.equal(w.notices.length, 1); assert.match(w.notices[0]!, /pi --session/); assert.match(w.read()?.failed ?? '', /launcher down/);
});
test('the original pane is draining; a non-main outside it with the same id gets the kept message', async () => {
	const w = rig(), seen: string[] = [];
	noteMissed(w.dir, w.file, w.at, 'tower', 'For the current owner');
	w.d.parking!.deliver = async (_ws, to, text) => { assert.equal(to, id); seen.push(text); return { status: 'sent' }; };
	w.d.sessions = async () => [{ id, herdrLocation: { status: 'current', paneId: 'p' } }]; await w.restart().sweep(); assert.equal(seen.length, 0);
	w.d.sessions = async () => [{ id }]; await w.restart().sweep(); await w.restart().sweep();
	assert.equal(seen.length, 1); assert.match(seen[0]!, /For the current owner/); assert.equal(w.read(), undefined);
});

test('a lost receipt and a new arrival retry the exact original batch and id, then send the new one', async () => {
	const w = rig(), sent: { text: string; key: string }[] = [];
	w.edit({ joined: true }); w.data.live = true; noteMissed(w.dir, w.file, w.at, 'tower', 'Blue.');
	w.d.parking!.deliver = async (_ws, _to, text, key) => {
		sent.push({ text, key });
		if (sent.length === 1) { noteMissed(w.dir, w.file, w.at + 1, 'tower', 'Green.'); return { status: 'failed' }; }
		return { status: 'sent' };
	};
	await w.restart().sweep(); w.clock.now += 60000; await w.restart().sweep();
	assert.deepEqual(sent[1], sent[0]); assert.match(sent[1]!.text, /Blue\./); assert.doesNotMatch(sent[1]!.text, /Green\./);
	assert.match(sent[2]!.text, /Green\./); assert.notEqual(sent[2]!.key, sent[1]!.key);
	assert.deepEqual(readLedger(w.dir, w.file).missed, []); assert.equal(w.read(), undefined);
});

test('a late tower reply during hand delivery is not discarded; a restart does not repeat the welcome', async () => {
	const w = rig(), seen: string[] = [];
	const path = recordPath(w.dir, w.file);
	writeFileSync(path, JSON.stringify({ ...loadRecord(path), at: w.at + 1 }));
	w.data.live = true; noteMissed(w.dir, w.file, w.at, 'tower', 'One.');
	w.d.parking!.deliver = async (_ws, _to, text) => {
		assert.ok(w.read(), 'hold until confirmed'); seen.push(text);
		if (seen.length === 1) noteMissed(w.dir, w.file, w.at + 1, 'tower', 'Two.');
		return { status: 'sent' };
	};
	await w.restart().sweep(); await w.restart().sweep();
	assert.equal(seen.join('').match(/parked this conversation/g)?.length, 1);
	assert.equal(seen.join('').match(/One\./g)?.length, 1); assert.equal(seen.join('').match(/Two\./g)?.length, 1);
	assert.equal(w.read(), undefined);
});

test('a moved or damaged session file and an already-open session never start a command or another pi', async () => {
	for (const how of ['moved', 'damaged', 'live']) {
		const w = rig('touch ran');
		if (how === 'moved') renameSync(w.file, w.file + '.moved');
		if (how === 'damaged') writeFileSync(w.file, '{');
		if (how === 'live') w.data.live = true;
		await w.restart().sweep(); w.clock.now += HOUR; await w.restart().sweep();
		assert.equal(w.calls.length, 0); assert.equal(existsSync(join(w.dir, 'ran')), false);
		if (how !== 'live') assert.match(w.read()?.failed ?? '', /file/);
	}
});

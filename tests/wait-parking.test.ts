import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, test } from 'node:test';
import { World, until } from './fakes.ts';
import { attachLedger } from './ledger-fake.ts';
import { loadRecord, recordPath, parkRole } from '../src/roles.ts';
import { resolveExe } from '../src/exe.mjs';
import { execFileSync } from 'node:child_process';
import { IDLE_MS, WRAP_MESSAGE } from '../src/wrapup.ts';
import { readItems, poolKey } from '../src/pool/store.ts';

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const id = 'faceb00c-0000-4000-8000-000000000000', hour = 3600000;
async function rig(wait = '', hours = 4, card = false) {
	const dir = world.stateDir, root = mkdtempSync(join(tmpdir(), 'sb-park-')), cwd = join(root, 'checkout'), now = Date.now(), clock = { now };
	mkdirSync(cwd); mkdirSync(join(root, 'sessions'));
	world.herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	const file = join(root, 'sessions', `time_${id}.jsonl`), role = recordPath(dir, file), looks: (() => Promise<void>)[] = [];
	writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n');
	await world.tower('tower-wA', 'wA:t9', 'wA:p9').start();
	const a = world.agent({ id, name: 'Release watch', pane: 'wA:p1', tab: 'wA:t1', ui: true, env: { PI_CODING_AGENT_DIR: root }, deps: {
		now: () => clock.now, idleLook: f => (looks.push(f), () => {}),
		ask: async (r: Record<string, unknown>) => r.cmd === 'watch-list' ? { ok: true, watches: [] } : { ok: true, towers: card ? [{ workspace: 'wA', label: 'Alpha', waits: [{ id: 'W7', text: 'question', at: new Date().toISOString(), state: 'open', card: { type: 'action', lang: 'en', happened: 'Build', do: 'Select', from: { id, name: 'Release watch', role: 'main' } } }] }] : [], rows: [] },
	} });
	a.cwd = cwd; a.file = file;
	const ledger = attachLedger(a, join(dir, 'moves'));
	await a.start(); await a.call('boss_promote');
	writeFileSync(join(dir, 'config.json'), '{}');
	const when = (h: number) => new Date(now + h * hour).toISOString();
	ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { ...(wait && { waitsOn: wait }), ...(hours && { until: when(hours) }) } }]);
	const ask = (options: Record<string, unknown> = {}) => a.tool('boss_wrap', { park: { until: when(8), why: 'build window', ...options } });
	const look = async () => { clock.now = now + IDLE_MS; await looks.at(-1)!(); return a.sent.filter(m => m.customType === WRAP_MESSAGE); };
	return { a, ask, look, when, cwd, now, clock, ledger, file, role, dir, root };
}

test('one idle notice for long waits, with the parking call; nothing is posted', async () => {
	const w = await rig('car:aabbccd');
	assert.match(String((await w.look())[0]?.content), /boss_wrap.*park/);
	assert.equal((await w.look()).length, 1);
	assert.equal(readItems(w.dir, poolKey(w.cwd).key).length, 0);
});
test('a known end one hour away stays; an overdue timer or ready work cannot park', async () => {
	const w = await rig('', 1.5); assert.equal((await w.look()).length, 0);
	await assert.rejects(w.ask(), /hour/);
	w.clock.now += 2 * hour; await assert.rejects(w.ask(), /ready|due/);
	w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }]); await assert.rejects(w.ask(), /ready/);
});
for (const wait of ['customer choice through the boss', '等客戶回覆，由老闆轉達', 'unknown', 'approval', 'plain CLI reply', 'direct broker on another machine']) test(`stay reachable: ${wait}`, async () => {
	const w = await rig(wait);
	assert.match(String((await w.look())[0]?.content), /#1/);
	await assert.rejects(w.ask(), /CLI|broker/.test(wait) ? /broker|CLI/ : /boss|unclear/);
	assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('a main with an unanswered card neither parks nor wraps, even after clearing its ledger', async () => {
	const w = await rig('', 4, true);
	await assert.rejects(w.ask(), /W7/);
	w.ledger.commit([]);
	await assert.rejects(w.a.tool('boss_wrap', { summary: 'Done' }), /W7/);
});
test('one failed compaction still parks the same file with all links and the earliest timer, without a pool post', async () => {
	const w = await rig('train:2026-12-26-a ticket:DEMO-23'); let attempts = 0;
	Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 100001 }), compact: (o: { onError(e: Error): void }) => { attempts++; o.onError(new Error('model offline')); } });
	await w.ask(); await w.a.fire('agent_settled');
	await until(() => w.a.stopped, 'parked'); await w.a.stop('quit');
	const r = JSON.parse(readFileSync(w.role, 'utf8'));
	assert.equal(attempts, 1); assert.equal(r.ended.reason, 'parked'); assert.equal(r.park.until, w.now + 4 * hour);
	assert.deepEqual(r.park.links, ['train:2026-12-26-a', 'ticket:DEMO-23']);
	assert.equal(readItems(w.dir, poolKey(w.cwd).key).length, 0); assert.ok(existsSync(w.file));
});
test('cancel an accepted pause with new input or an explicit withdrawal', async () => {
	const w = await rig(); await w.ask(); await w.a.tool('boss_wrap', { park: false }); await w.a.fire('agent_settled');
	await w.ask(); await w.a.fire('input', { source: 'interactive', text: 'correction' }); await w.a.fire('agent_settled');
	assert.equal(w.a.stopped, false); assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('a queued local intercom message asks to wake the parked owner but is not copied into the role', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, 'other.jsonl'), path = recordPath(w.dir, file);
	writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wA', tab: 'wA:t10', file, at: w.now }));
	parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Build', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] });
	await w.a.fire('tool_result', { toolName: 'intercom', input: { action: 'send', to, message: 'private text' }, details: { delivery: 'queued' } });
	assert.match(loadRecord(path)?.park?.wake ?? '', /intercom/); assert.doesNotMatch(readFileSync(path, 'utf8'), /private text/);
});

test('an uncommitted file known only to this session blocks parking', async () => {
	const w = await rig(); execFileSync(resolveExe('git'), ['init', '-q', w.cwd]);
	writeFileSync(join(w.cwd, 'pending.txt'), 'draft');
	await assert.rejects(w.ask(), /uncommitted/);
});

test('the workspace must have a second pane and its own live tower', async () => {
	const w = await rig(), { herdr } = world, ws = herdr.workspaces[0]!;
	ws.tokens = { tower: 'missing-service' };
	await assert.rejects(w.ask(), /live tower/);
});

test('closing the last pane cannot strand the parked records', async () => {
	const w = await rig(), { herdr } = world;
	herdr.panes.splice(0, herdr.panes.length, herdr.pane('wA:p1'));
	await assert.rejects(w.ask(), /last pane/);
});

test('late input after the quit request does not undo an ordinary wrap', async () => {
	const w = await rig(); w.ledger.commit([]);
	const call = w.a.tool('boss_wrap', { summary: 'Done' });
	await until(() => w.a.dialogs.length, 'confirm wrap'); w.a.dialogs.at(-1)!.settle(true); await call;
	await until(() => w.a.stopped, 'irreversible quit');
	await w.a.fire('input', { source: 'interactive', text: 'late' }); await w.a.fire('agent_start');
	assert.ok(loadRecord(w.role)?.wrapped);
});

test('a pure timer has no waiting words; an outside reply or an unanswered question stays here', async () => {
	const w = await rig();
	for (const subject of ['等業主回信', '等廠商報價', '等 Molly 給檔案', '待主管決定', '等負責人看過', "wait for the vendor’s quote", 'after the owner decides', 'until the other side answers', 'await the quote', 'quote pending']) {
		w.ledger.commit([{ id: 1, subject, metadata: { until: w.when(6) }, status: 'pending' }]);
		await assert.rejects(w.ask(), /waitsOn/, subject);
	}
	w.ledger.commit([{ id: 1, subject: 'Build window', metadata: { until: w.when(6) }, status: 'pending' }]);
	const text = String((await w.look())[0]?.content);
	assert.match(text, /outside person/); assert.match(text, /last.*question/);
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '你想用哪一份？' }] } });
	await assert.rejects(w.ask(), /unanswered question/);
	w.a.transcript.push({ type: 'message', message: { role: 'user', content: '第二份。' } });
	await w.ask(); await w.a.tool('boss_wrap', { park: false });
	w.ledger.commit([{ id: 1, subject: '等待建置', metadata: { waitsOn: 'car:abcd123' }, status: 'pending' }]);
	await w.ask();
});

test('a tower that cannot reopen this file never lets it close', async () => {
	const w = await rig();
	writeFileSync(join(w.dir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false } }));
	await assert.rejects(w.ask(), /tower runs/);
	writeFileSync(join(w.dir, 'config.json'), '{}');
	world.herdr.workspaces[0]!.worktree = { checkout_path: join(w.root, 'different') };
	await assert.rejects(w.ask(), /outside/);
});
test('a queued message or local draft blocks parking, and input undoes a wrap before pi quits', async () => {
	const w = await rig();
	w.a.pending = true; await assert.rejects(w.ask(), /queued/); w.a.pending = false;
	Object.assign(w.a.ui, { getEditorText: () => 'wait a moment' }); await assert.rejects(w.ask(), /draft/);
	Object.assign(w.a.ui, { getEditorText: () => '' }); w.ledger.commit([]);
	const call = w.a.tool('boss_wrap', { summary: 'Done' });
	await until(() => w.a.dialogs.length, 'confirm wrap'); w.a.dialogs.at(-1)!.settle(true); await call;
	await w.a.fire('input', { source: 'interactive', text: 'one more correction' });
	assert.equal(loadRecord(w.role)?.wrapped, undefined); assert.equal(w.a.stopped, false);
});
test('no deadline past 30 days, bad link, out-of-range interval or check in another folder', async () => {
	const w = await rig();
	await assert.rejects(w.ask({ until: w.when(721) }), /30 days/);
	await assert.rejects(w.ask({ watch: ['item:bad'] }), /link/);
	await assert.rejects(w.ask({ watch: { command: 'exit 75', cwd: w.cwd, minutes: 4 } }), /5.*60/);
	await assert.rejects(w.ask({ watch: { command: 'exit 75', cwd: w.root, minutes: 5 } }), /folder/);
});

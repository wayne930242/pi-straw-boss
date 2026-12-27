import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, test } from 'node:test';
import { World, until } from './fakes.ts';
import { attachLedger } from './ledger-fake.ts';
import { loadRecord, recordPath, parkRole } from '../src/roles.ts';
import { commandRecord } from '../src/seat.ts';
import { resolveExe } from '../src/exe.mjs';
import { writeCap } from '../src/capacity.ts';
import { keptText, readLedger } from '../src/revive.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { execFileSync } from 'node:child_process';
import { openStore, storeDirFor } from '@weihung1017/work-store';
import { claimOp } from '@weihung1017/work-store/rules';
import { parkRequest, waiting } from '../src/waitparking.ts';
import { IDLE_MS, WRAP_MESSAGE } from '../src/wrapup.ts';
import { postItem, readItems, poolKey } from '../src/pool/store.ts';

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const id = 'faceb00c-0000-4000-8000-000000000000', hour = 3600000;
async function rig(wait = 'timer', hours = 4, card = false, legacy = false, unreadable = false) {
	const dir = world.stateDir, root = mkdtempSync(join(tmpdir(), 'sb-park-')), cwd = join(root, 'checkout'), now = Date.now(), clock = { now };
	mkdirSync(cwd); mkdirSync(join(root, 'sessions'));
	world.herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	const file = join(root, 'sessions', `time_${id}.jsonl`), role = recordPath(dir, file), looks: (() => Promise<void>)[] = [];
	writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n');
	await world.tower('tower-wA', 'wA:t9', 'wA:p9').start();
	const a = world.agent({ id, name: 'Release watch', pane: 'wA:p1', tab: 'wA:t1', ui: true, env: { PI_CODING_AGENT_DIR: root }, deps: {
		now: () => clock.now, idleLook: f => (looks.push(f), () => {}),
		ask: async (r: Record<string, unknown>) => r.cmd === 'asks-rows' && unreadable ? { ok: false } : r.cmd === 'park-links' ? legacy ? { ok: true } : claimsReply({ slot: { stateDir: dir } as never, cars: () => [{ car: { head: 'aabbccd' }, states: [] }, { car: { head: 'abcd123' }, states: [] }, { project: 'demo', car: { head: 'eeeeeee' }, states: [{ state: 'received', train: '2026-12-26-a', by: { role: 'main' } }] }] as never }, r as never)! : r.cmd === 'watch-list' ? { ok: true, watches: [] } : { ok: true, towers: card ? [{ workspace: 'wA', label: 'Alpha', waits: [{ id: 'W7', text: 'question', at: new Date().toISOString(), state: 'open', card: { type: 'action', lang: 'en', happened: 'Build', do: 'Select', from: { id, name: 'Release watch', role: 'main' } } }] }] : [], rows: [] },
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
	const w = await rig('timer', 1.5); assert.equal((await w.look()).length, 0);
	await assert.rejects(w.ask(), /hour/);
	w.clock.now += 2 * hour; await assert.rejects(w.ask(), /ready|due/);
	w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }]); await assert.rejects(w.ask(), /ready/);
});
for (const wait of ['customer choice through the boss', '等客戶回覆，由老闆轉達', 'unknown', 'approval', 'plain CLI reply', 'direct broker on another machine']) test(`stay reachable: ${wait}`, async () => {
	const w = await rig(wait);
	assert.match(String((await w.look())[0]?.content), /#1/);
	await assert.rejects(w.ask(), /unclear.*timer/i);
	assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('a main with an unanswered card neither parks nor wraps, even after clearing its ledger', async () => {
	const w = await rig('timer', 4, true);
	await assert.rejects(w.ask(), /W7/);
	w.ledger.commit([]);
	await assert.rejects(w.a.tool('boss_wrap', { summary: 'Done' }), /W7/);
});
const boss = { need: '請交付檔案。' };
test('ordinary wrap keeps the known open card when the other questions are unreadable', async () => {
	const w = await rig('timer', 4, true, false, true); w.ledger.commit([]);
	const wrap = w.a.tool('boss_wrap', { summary: 'Done' });
	await Promise.race([assert.rejects(wrap, /W7/), until(() => w.a.dialogs.length, 'unexpected confirm').then(() => assert.fail('offered wrap'))]);
});
test('a holder without round support cannot receive a delegated wait', async t => {
	const w = await rig(); t.after(seat(w.dir)); commandRecord(w.dir).write({ at: w.now, holder: 'holder' });
	await assert.rejects(w.ask({ boss: { ...boss, for: 'Release watch' } }), /command center/);
});
test('a late first ask is brought forward for a night deadline, but an unspecified time still waits half an hour', () => {
	const now = new Date(2026, 11, 25, 15).getTime(), until = new Date(now + 8 * hour).toISOString();
	const next = (at: number, askAt?: string) => parkRequest({ until, why: 'sample', boss: { need: 'File?', askAt } }, waiting([], at, false, {}), at, '/', id, 'Test').boss?.next;
	assert.equal(next(now, until), now + 5 * hour);
	assert.equal(next(now + 5.75 * hour), now + 6.25 * hour);
});
test('a parked reply through the command center covers the earlier question, ordinary mail does not', async () => {
	const w = await rig();
	const mail = (text: string, dlv?: string) => ({ type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: `sb: you parked this conversation at noon.\n${keptText([{ from: 'center', at: w.now, text, dlv }])}` } } } });
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: 'Which file?' } }, mail('Other news.'));
	await assert.rejects(w.ask(), /unanswered/);
	w.a.transcript.push(mail(`The boss's words through the command center at noon: "blue.csv"`, '0123456789abcdef'));
	await assert.rejects(w.ask(), /unanswered/); w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: 'Got it.', stopReason: 'stop' } });
	await w.ask(); await w.a.tool('boss_wrap', { park: false });
});
test('card alone gets an idle parking hint', async t => {
	const w = await rig('timer', 4, true); t.after(seat(w.dir)); w.ledger.commit([]); await w.look();
	assert.ok(w.a.sent.some(m => /boss_wrap.*boss:.*card/.test(m.content)));
});
function seat(dir: string) {
	const r = commandRecord(dir), lock = r.lock('holder'); assert.ok(lock.ok);
	r.write({ at: Date.now(), holder: 'holder', parkRounds: true }); return lock.release;
}
test('only his named wait moves to the seat; an uncovered question, another todo, or vacancy keeps the tab', async t => {
	const w = await rig('boss'), input = { boss: { ...boss, todo: 1, askAt: w.when(3) } };
	await assert.rejects(w.ask(input), /command center/i);
	const leave = seat(w.dir); t.after(leave);
	await assert.rejects(w.ask(), /unclear/);
	await assert.rejects(w.ask({ boss: { ...boss, todo: 1, need: '' } }), /need/);
	await assert.rejects(w.ask({ boss }), /unclear/);
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: 'Which file?\nWhich account?' } });
	await assert.rejects(w.ask({ boss: { ...input.boss, need: 'Which file?' } }), /unanswered/);
	await w.ask({ boss: { ...input.boss, need: 'Which file?\nWhich account?' } });
	leave(); await w.a.fire('agent_settled'); await until(() => w.a.notices.some(x => x.text.includes('Not parked')), 'seat rechecked');
	assert.equal(loadRecord(w.role)?.park, undefined);
});
test('the open card is a wait even with no todo; only naming that card covers it', async t => {
	const w = await rig('timer', 4, true); t.after(seat(w.dir)); w.ledger.commit([]);
	await assert.rejects(w.ask({ boss }), /W7/);
	await assert.rejects(w.ask({ boss: { ...boss, card: 'W3' } }), /W7/);
	await w.ask({ boss: { ...boss, card: 'W7' } }); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'card parked');
	assert.equal(loadRecord(w.role)?.park?.boss?.card, 'W7');
	assert.equal(loadRecord(w.role)?.park?.boss?.next, w.now + hour / 2);
});
test('an old server does not close a tab with a delegated wait, even when there are no links', async t => {
	const w = await rig('timer', 4, false, true); t.after(seat(w.dir));
	await assert.rejects(w.ask({ boss }), /server.*boss wait/);
});

test('one failed compaction still parks the same file with all links and the earliest timer, without a pool post', async () => {
	const w = await rig('train:2026-12-26-a car:aabbccd'); let attempts = 0;
	Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 100001 }), compact: (o: { onError(e: Error): void }) => { attempts++; o.onError(new Error('model offline')); } });
	await w.ask(); await w.a.fire('agent_settled');
	await until(() => w.a.stopped, 'parked'); await w.a.stop('quit');
	const r = JSON.parse(readFileSync(w.role, 'utf8'));
	assert.equal(attempts, 1); assert.equal(r.ended.reason, 'parked'); assert.equal(r.park.until, w.now + 4 * hour);
	assert.deepEqual(r.park.links, ['train:2026-12-26-a', 'car:aabbccd']);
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

test('local send to a pruned parked session keeps the message before waking it', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, 'other.jsonl'), path = recordPath(w.dir, file);
	writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wA', tab: 'wA:t10', file, at: w.now }));
	parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Build', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] });
	await w.a.fire('tool_result', { toolName: 'intercom', input: { action: 'send', to, message: 'private text' }, details: { delivery: 'failed', reason: 'Session not found' } });
	assert.match(loadRecord(path)?.park?.wake ?? '', /message/); assert.deepEqual(readLedger(w.dir, file).missed.map(m => m.text), ['private text']);
});

test('settled todo links block the reminder and the call, including extra watch links', async () => {
	const w = await rig('todo:t_abcdefghij');
	writeCap(join(w.dir, 'capacity'), { v: 1, session: 'project-a', updated: w.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid: 't_abcdefghij' }] });
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	await assert.rejects(w.ask(), /already settled/);
	w.ledger.commit([{ id: 1, subject: 'timer', metadata: { until: w.when(6), waitsOn: 'timer' }, status: 'pending' }]);
	await assert.rejects(w.ask({ watch: ['todo:t_abcdefghij'] }), /already settled/);
	await assert.rejects(w.ask({ watch: ['car:dead777'] }), /unknown|unclear/);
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
	// The role record goes with this close, so only the session's own marks say whether the wrap stands.
	const marks = w.a.entries.flatMap(e => e.data && typeof e.data === 'object' && 'wrapped' in e.data ? [e.data.wrapped] : []);
	assert.equal(typeof marks.at(-1), 'number');
});

test('both reviews: prose cannot prove a timer, in either language or even for dates', async () => {
	const w = await rig(''), accepted: string[] = [];
	for (const subject of [
		'等業主回信', '等廠商報價', '等 Molly 給檔案', '待主管決定', '等洪偉看過', '等窗口回報', "waiting on Molly's email", '等客戶回信', 'waiting for approval', "wait for the vendor's quote", 'after the owner decides', '業主簽約後接續',
		'業主週五給圖檔後匯入', '跟 Molly 拿新版報價單', '收到廠商報價後更新成本表', '催林經理簽核報銷單', '1/6 問業主圖面改好了沒',
		'Import the CAD files once Molly sends them', 'Hear back from Acme on the contract', 'Follow up with Legal on the NDA', '等客戶確認樣品照片', "Wait for Kevin's go-ahead before the migration",
		'1/5 早上看夜間備份有沒有成功', '元旦後把維護公告撤下', '下週一重跑效能測試，比對數字', 'Check the error rate a week into the rollout', 'Rotate the staging certificate on Jan 8', '1/8 更新 staging 憑證',
		'等 1/5 凌晨備份跑完再看結果', '1/10 檢查使用者註冊數', 'After the Jan 5 release window, check the logs', 'Re-run the login e2e on Jan 5', 'Build window',
	]) {
		w.ledger.commit([{ id: 1, subject, metadata: { until: w.when(6) }, status: 'pending' }]);
		try { await w.ask(); accepted.push(subject); await w.a.tool('boss_wrap', { park: false }); }
		catch (e) { assert.match((e as Error).message, /waitsOn/); }
	}
	assert.deepEqual(accepted, []);
	const text = String((await w.look())[0]?.content); assert.match(text, /timer/); assert.doesNotMatch(text, /boss_wrap/);
	await w.ask({ watch: { command: 'exit 75', cwd: w.cwd, minutes: 5 } });
});

test('a timer requires until; a timer or a valid link decides without reading the words', async () => {
	const w = await rig('timer', 0); await assert.rejects(w.ask(), /timer.*until/);
	for (const waitsOn of ['timer', 'car:abcd123']) {
		w.ledger.commit([{ id: 1, subject: '檢查使用者註冊數', description: 'login', status: 'pending', metadata: { waitsOn, until: w.when(6) } }]);
		await w.ask({ why: 'login' }); await w.a.tool('boss_wrap', { park: false });
	}
});

for (const texts of [['要直接部署到正式機嗎？', '收到，車已落地。'], ['要直接部署到正式機嗎？', '好，我留著等。'], ['要用哪個方案？\n1. A\n2. B'], ['要直接部署到正式機嗎？你決定後我就動手。'], ['請決定：\n1. 部署\n    - 要直接部署到正式機嗎？'], ['請決定：\n- 部署\n\t- 要直接部署到正式機嗎？'], ['```npm run x```\n要部署到正式機嗎？'], ['```\nnpm run x\n要部署到正式機嗎？'], ['1. ```sh\n   x\n   ```\n   要部署到正式機嗎？\n2. ```sh\n   y\n   ```']]) test(`an unanswered question survives other messages: ${texts.join(' ')}`, async () => {
	const w = await rig();
	for (const text of texts) w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }] } }, { type: 'custom_message', customType: 'intercom' });
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	await assert.rejects(w.ask(), /unanswered question/);
	w.a.transcript.push({ type: 'message', message: { role: 'user', content: '第二份。' } }); await assert.rejects(w.ask(), /unanswered/);
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: '收到。', stopReason: 'stop' } }); await w.ask();
});

test('a page opened for the boss keeps the tab until his answer comes back; a skipped question is not answered', async () => {
	const w = await rig(), say = (message: unknown) => w.a.transcript.push({ type: 'message', message });
	say({ role: 'toolResult', toolName: 'show_doc', content: [] }); say({ role: 'assistant', content: '表單已經開在瀏覽器，請填完送出。' });
	await assert.rejects(w.ask(), /open page/);
	w.a.transcript.push({ type: 'custom_message', customType: 'better-show' }); await assert.rejects(w.ask(), /unanswered/); say({ role: 'assistant', content: 'Thanks.', stopReason: 'stop' }); await w.ask(); await w.a.tool('boss_wrap', { park: false });
	say({ role: 'assistant', content: 'Which?' }); say({ role: 'toolResult', toolName: 'ask_user_question', details: { answers: [], unanswered: [1] } });
	await assert.rejects(w.ask(), /unanswered question/);
	say({ role: 'toolResult', toolName: 'ask_user', details: {} }); say({ role: 'assistant', content: 'Thanks.', stopReason: 'stop' }); await w.ask();
});

test('a ticket or pool item without a record here is refused; an open one with a record parks, a claimed ticket too', async () => {
	const w = await rig(), item = postItem(w.dir, { project: w.cwd, task: { subject: 'Build' }, by: 'boss', now: w.now });
	for (const link of ['ticket:DEMO-99999', 'item:p_abcdefghij']) await assert.rejects(w.ask({ watch: [link] }), /no record on this computer/);
	const store = openStore(storeDirFor(w.cwd).dir), bound = { target: 'EX', source: 'linear' as const, cache: { type: 'unstarted' } };
	store.setBinding({ source: 'linear', targets: ['EX'] });
	const [, claimed] = ['EX-4', 'EX-5'].map(id => store.create('sync', { local: { title: 'Issue', state: 'open' }, remote: { id, ...bound } }).uid);
	store.transactSteps(claimed!, 'ttt', [x => claimOp(x, { kind: 'user', user: 'me' }, { now: w.now, who: { user: 'me' }, link: () => undefined })]);
	for (const link of [`item:${item.id}`, 'ticket:EX-4', 'ticket:EX-5']) { await w.ask({ watch: [link] }); await w.a.tool('boss_wrap', { park: false }); }
});

test('quotations are not questions; a real tool or card answer counts, a cancellation does not', async () => {
	const w = await rig();
	const say = (message: unknown) => w.a.transcript.push({ type: 'message', message });
	const accept = async () => { say({ role: 'assistant', content: 'Noted.', stopReason: 'stop' }); await w.ask(); await w.a.tool('boss_wrap', { park: false }); };
	say({ role: 'assistant', content: '```ts\na + b\n```\n> 何時？' }); await accept();
	for (const toolName of ['ask_user_question', 'boss_wait_ask']) {
		say({ role: 'assistant', content: 'Why?' }); say({ role: 'toolResult', toolName, details: { cancelled: true } });
		await assert.rejects(w.ask(), /unanswered question/);
		say({ role: 'toolResult', toolName, details: { answered: true } }); await accept();
	}
	say({ role: 'assistant', content: 'Proceed?' });
	w.a.transcript.push({ type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: '[straw net from=tower id=sb-tower-wa role=tower kind=wait_card wait=W1] done' } } } });
	await accept();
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

test('the last ask before a deadline leaves room for a retry, and a morning deadline is asked about at nine', async () => {
	const { lastAsk } = await import('../src/waitparking.ts'), at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
	assert.equal(lastAsk(at(10, 6)), at(9, 20)); assert.equal(lastAsk(at(10, 23)), at(10, 20)); assert.equal(lastAsk(at(10, 9)), at(9, 20));
	assert.equal(lastAsk(at(10, 9, 45)), at(10, 9)); assert.equal(lastAsk(at(10, 15)), at(10, 14));
});

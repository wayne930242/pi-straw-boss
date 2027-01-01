import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../src/server/cli.ts';
import { findPast } from '../src/past/find.ts';
import { pastWriter, readPast } from '../src/past/store.ts';
import { completed, redact } from '../src/past/line.ts';
import { ServerWorld } from './server-world.ts';
import { until, World } from './fakes.ts';

const at = '2026-12-24T06:01:02.000Z';
const task = { id: 1, subject: 'Finish MP-721', status: 'completed', uid: 't_abcdefghij', description: '珍珠奶茶'.repeat(250), metadata: { result: 'landed' } };
const message = (message: object) => ({ type: 'message', message });
const result = (toolName: string, details: object, toolCallId = 'q') => message({ role: 'toolResult', toolName, toolCallId, details, isError: false, content: [{ type: 'text', text: 'CANARY' }] });
const form = (content: string) => ({ type: 'custom_message', customType: 'better-show', content });
const snapshot = (tasks: object[]) => ({ type: 'custom', customType: 'todo/v1', data: { v: 1, tasks, nextId: 50, sessionId: 'main' } });
const main = { type: 'custom_message', customType: 'straw-boss', details: { briefed: { name: 'main' } } };
function session(sw: ServerWorld, id: string, entries: object[]) {
	const dir = join(sw.root, 'agent', 'sessions', '--fruit--');
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${at.replaceAll(':', '-')}_${id}.jsonl`);
	writeFileSync(file, [{ type: 'session', id, cwd: join(sw.root, 'fruit') }, ...entries].map((e, i) => JSON.stringify({ timestamp: at, id: `e${i}`, ...e })).join('\n') + '\n');
	return file;
}
async function past(sw: ServerWorld, ...args: string[]) {
	let out = '', err = '';
	const code = await run(['past', ...args], { env: sw.env, cwd: sw.root, ctx: sw.ctx(), out: s => { out += s; }, err: s => { err += s; } });
	assert.equal(code, 0, err.slice(0, 150));
	return out;
}
const rows = (dir: string) => readdirSync(join(dir, 'past')).filter(f => f.endsWith('.jsonl')).flatMap(f => readFileSync(join(dir, 'past', f), 'utf8').trim().split('\n').map(line => JSON.parse(line)));

test('fill counts without writing, resumes through the server and keeps only answered fields, completed tasks and accepted wraps', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const answers = [{ questionIndex: 0, question: 'Buy tea?', kind: 'multi', selected: ['紅茶', '綠茶'], answer: '微糖', preview: 'CANARY' }];
	const done = snapshot([task, { ...task, uid: 't_deletedabc', id: 2, status: 'deleted', subject: 'CANARY' }]);
	const file = session(sw, 'main', [main, done, done, message({ role: 'user', content: 'CANARY' }),
		result('ask_user_question', { answers, cancelled: false }), result('ask_user_question', { answers, cancelled: true }, 'cancel'),
		form('User submitted a form in the HTML review pane:\n- size: large'), form('CANARY'),
		message({ role: 'assistant', content: [{ type: 'toolCall', name: 'boss_wrap', id: 'w', arguments: { summary: 'All shipped' } }] }),
		result('boss_wrap', { wrapped: true }, 'w'), result('boss_wrap', { wrapped: false }, 'other'),
		snapshot([{ ...task, id: 3, uid: 't_secretabcd', subject: 'Secret task', description: 'a'.repeat(850) + ' password=CANARY019', metadata: { result: 'token=CANARY123' } }]),
		{ type: 'custom', customType: 'todo/delta-v1', data: { v: 1, base: 'e12', sessionId: 'main', nextId: 50, changes: [{ id: 4, status: 'completed', uid: 't_klmnopqrst', subject: 'From delta' }] } },
	]);
	session(sw, 'child', [{ ...done, data: { ...done.data, parent: { session: 'main', item: task.uid } } }, form('User picked "CANARY".')]);
	const preview = JSON.parse(await past(sw, 'fill', '--dry-run'));
	assert.deepEqual([preview.todos, preview.wraps, preview.answers], [3, 1, 2]);
	assert.equal(existsSync(join(sw.stateDir, 'past')), false);
	await (await sw.start({ gui: false })).handle.ready;
	const filled = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([filled.todos, filled.wraps, filled.answers], [3, 1, 2]);
	const month = join(sw.stateDir, 'past', '2026-12.jsonl');
	if (process.platform !== 'win32') assert.equal(statSync(month).mode & 0o777, 0o600);
	const first = readFileSync(month, 'utf8');
	assert.doesNotMatch(first, /CANARY/);
	assert.match(first, /Secret task/); assert.match(first, /紅茶.*綠茶.*微糖/); assert.match(first, /size.*large/);
	assert.equal(rows(sw.stateDir).find(r => r.uid === task.uid).text.length, 800);
	assert.match(await past(sw, 'shipped'), /2026-12-24.*fruit.*main.*All shipped/);
	const again = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([again.todos, again.wraps, again.answers], [0, 0, 0]);
	assert.equal(readFileSync(month, 'utf8'), first);
	appendFileSync(file, JSON.stringify({ ...form('User picked "小杯" for "份量".'), timestamp: at, id: 'new' }) + '\n');
	assert.equal(JSON.parse(await past(sw, 'fill')).answers, 1);
	assert.equal(rows(sw.stateDir).length, 7);
});

test('the durable wrap mark may precede a quit with no result; only confirmed dialog replies survive', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const call = (name: string, id: string, args: object) => message({ role: 'assistant', content: [{ type: 'toolCall', name, id, arguments: args }] });
	const answer = (id: string, boss: string) => message({ role: 'toolResult', toolName: 'call_tower', toolCallId: id, details: { boss }, content: [{ type: 'text', text: `The boss chose: "yellow". This is the boss's answer, asked in this pane; nothing was sent to the tower.` }] });
	session(sw, 'offline', [main, call('call_tower', 'a', { boss: { question: 'Which colour?' } }), answer('a', 'answered'),
		call('call_tower', 'b', { boss: { question: 'CANARY' } }), answer('b', 'unconfirmed'),
		call('boss_wrap', 'wrap', { summary: 'Ready to ship' }), { type: 'custom', customType: 'straw-boss', data: { wrapped: Date.parse(at) } }]);
	await (await sw.start({ gui: false })).handle.ready;
	const counts = JSON.parse(await past(sw, 'fill'));
	assert.deepEqual([counts.wraps, counts.answers], [1, 1]);
	assert.match(await past(sw, 'yellow'), /yellow.*Which colour\?/);
	assert.doesNotMatch(JSON.stringify(rows(sw.stateDir)), /CANARY/);
});

test('a main can finish and quit offline: startup drains its work once, even across a replay', async t => {
	const sw = new ServerWorld(), world = new World(); t.after(async () => { await world.stopAll(); await sw.close(); });
	mkdirSync(sw.stateDir, { recursive: true });
	writeFileSync(join(sw.stateDir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false } }));
	const deps = { stateDir: sw.stateDir, server: null };
	const tower = world.tower('tower-wA', 'wA:t9', 'wA:p9', false, deps);
	await tower.start();
	const a = world.agent({ id: 'main', pane: 'wA:p1', tab: 'wA:t1', deps, ui: true });
	await a.start(); await a.promote();
	for (let i = 0; i < 2; ++i) a.emit('todo:changed', { v: 1, sessionId: 'main', tasks: [task, { ...task, uid: 't_deletedabc', status: 'deleted' }] });
	const wrap = a.tool('boss_wrap', { summary: 'Proof delivered' });
	await until(() => a.dialogs.length === 1, 'asked before wrapping');
	a.dialogs[0]!.settle(true);
	assert.equal(((await wrap).details as { wrapped: boolean }).wrapped, true);
	assert.equal(existsSync(join(sw.stateDir, 'past')), false);
	const inbox = join(sw.stateDir, 'past-inbox'), queued = readdirSync(inbox);
	assert.equal(queued.length, 2);
	writeFileSync(join(inbox, 'abcd.json'), readFileSync(join(inbox, queued[0]!))); // a lost acknowledgement
	assert.ok(await (await sw.start({ gui: false })).handle.ready);
	assert.deepEqual(rows(sw.stateDir).map(r => r.kind).sort(), ['todo', 'wrap']);
	assert.match(JSON.stringify((await tower.tool('find_past', { query: 'delivered' })).content), /Proof delivered/);
});

test('local main searches old daily bullets and recent work: weighted words, filters, safe snippets and the byte ceiling', async t => {
	const sw = new ServerWorld(), world = new World(); t.after(async () => { await world.stopAll(); await sw.close(); });
	const daily = join(sw.root, 'agent', 'memory', 'daily'); mkdirSync(daily, { recursive: true });
	writeFileSync(join(daily, '2026-10-09.md'), '- old bananas\n- secret token=CANARY123\n- old bananas and pears\n');
	const dir = join(sw.stateDir, 'past'); mkdirSync(dir, { recursive: true });
	const data = Array.from({ length: 14 }, (_, i) => JSON.stringify({ v: 1, at: Date.parse(at), session: 'session-' + i, project: i === 1 ? 'home' : 'away', kind: 'todo', title: i === 1 ? 'green bananas' : 'bananas', text: '茶🥤'.repeat(300) }));
	writeFileSync(join(dir, '2026-12.jsonl'), data.join('\n') + '\n{"torn":');
	const a = world.agent({ id: 'main', tab: 'wA:t1', pane: 'wA:p1', env: { PI_CODING_AGENT_DIR: sw.env.PI_CODING_AGENT_DIR! }, deps: { stateDir: sw.stateDir, server: null, now: () => Date.parse(at) } });
	await a.start(); await a.promote();
	const find = async (query: string, other = {}) => ((await a.tool('find_past', { query, ...other })).content[0] as { text: string }).text;
	assert.match(await find('BANANAS green pears'), /green bananas/);
	assert.doesNotMatch(await find('bananas', { kinds: ['daily'], limit: 1 }), /CANARY|session-1|\n.*old/);
	assert.match(await find('pears'), /2026-10-09.*pears/);
	assert.doesNotMatch(await find('old', { days: 2 }), /old bananas/);
	assert.doesNotMatch(await find('CANARY'), /CANARY/);
	assert.doesNotMatch(await find('茶', { project: 'home' }), /away/);
	assert.equal((await find('茶')).split('\n').length, 5, 'long non-ASCII entries leave room for the other four sources');
	const many = await find('茶', { limit: 12 });
	assert.match(many, /茶/); assert.doesNotMatch(many, /�/); assert.ok(Buffer.byteLength(many) <= 2048);
	assert.equal(await run(['past', 'bananas'], { env: { ...sw.env, SB_TURN_REMOTE: '1' }, err: () => {} }), 1);
});

const src = { at: Date.parse(at), project: 'fruit', name: 'farmer', session: 'orig' };
const row = (title: string) => completed(src, { ...task, subject: title, description: '' })!;

test('a copied list cannot move the completion to the handover; a later import corrects the month once', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const earlier = '2026-11-20T00:00:00.000Z';
	session(sw, 'successor', [main, snapshot([task])]);
	await (await sw.start({ gui: false })).handle.ready;
	await past(sw, 'fill');
	session(sw, 'original', [main, { ...snapshot([task]), timestamp: earlier }]);
	await past(sw, 'fill'); await past(sw, 'fill');
	assert.deepEqual(readPast(sw.stateDir).map(x => [x.session, x.at]), [['original', Date.parse(earlier)]]);
	assert.equal(rows(sw.stateDir).length, 2);
	assert.doesNotMatch(await past(sw, 'MP-721'), /successor/);
	const earlierStill = '2026-11-18T00:00:00.000Z';
	session(sw, 'first', [main, { ...snapshot([task]), timestamp: earlierStill }]);
	await past(sw, 'fill');
	assert.doesNotMatch(await past(sw, 'original'), /todo fruit original/, 'same-month correction excludes a match unique to its superseded session');
});

test('rejoining a tab uses the ledger timestamp, never today', async t => {
	const world = new World(); t.after(() => world.stopAll());
	const a = world.agent({ id: 'main', pane: 'wA:p1', tab: 'wA:t1', deps: { server: null, now: () => Date.parse(at) + 86400000 } });
	a.entries.push({ ...snapshot([task]), timestamp: at }); await a.start(); await a.promote();
	const dir = join(world.stateDir, 'past-inbox');
	assert.equal(JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8'))[0].at, Date.parse(at));
});

test('a long mixed query keeps the ticket and shows weaker matches; archived global and project facts stay searchable', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const archive = join(sw.root, 'archive'), project = join(sw.root, 'fruit');
	mkdirSync(archive); mkdirSync(join(project, '.pi', 'memory'), { recursive: true });
	writeFileSync(join(archive, 'MEMORY.md'), '- IPv6 2001:db8::5\n- shipment pending\n- shipment picked\n- shipment held\n- shipment ready\n- shipment bounced\n');
	writeFileSync(join(project, '.pi', 'memory', 'MEMORY.md'), '- MP-3213 checkout\n');
	const env = { ...sw.env, SB_PAST_MEMORY_DIRS: archive };
	const out = findPast(sw.stateDir, env, { query: 'MP-3213 shipment unknown nowhere 2025 absent' }, 'fruit', Date.now(), project);
	assert.match(out.split('\n')[0]!, /MP-3213/); assert.match(out, /weak/); assert.equal(out.split('\n').length, 5);
	assert.match(findPast(sw.stateDir, env, { query: 'IPv6' }, 'fruit', Date.now(), project), /2001:db8/);
});

test('the matched secret alone disappears, not paths, digests, questions or safe answers', () => {
	const safe = 'abc01234'.repeat(8) + ' /Users/me/Docs/Repo-1/very-long-safe-file-name.json 55667788-1234-1234-1234-123456789abc';
	const x = completed(src, { ...task, subject: 'Which build?', description: safe + ' password=CANARY123 picked green ghp_ABCDEFGHIJKLMNOPQRST', metadata: { result: 'kept' } })!;
	assert.ok(x.text.includes(safe)); assert.match(x.text, /picked green/); assert.equal(x.result, 'kept'); assert.doesNotMatch(JSON.stringify(x), /CANARY|ghp_/);
});

test('page captions are not answers; human feedback and labelled forms survive copied messages once', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const doc = join(sw.root, 'page.md'); writeFileSync(doc, '```form\n{"questions":[{"name":"q","label":"Which fruit?","choices":[{"label":"Grape","value":"a"}]}]}\n```');
	const show = message({ role: 'assistant', content: [{ type: 'toolCall', name: 'show_doc', arguments: { paths: [doc] } }] });
	const filled = form('User submitted a form in the HTML review pane:\n- form: Order\n- q: a\n- portions: two\n- CANARY: (no answer)\n\nOther comments: Ripe');
	session(sw, 'main', [main, show, form('User reviewed "CANARY":\nNo feedback on: CANARY'), filled, filled, form('User feedback on the page "Plan":\nOverall: More grapes')]);
	await (await sw.start({ gui: false })).handle.ready; await past(sw, 'fill');
	const answers = readPast(sw.stateDir); assert.equal(answers.length, 2); assert.doesNotMatch(JSON.stringify(answers), /CANARY/);
	assert.ok(answers.some(a => a.title === 'Order' && /Which fruit\?: Grape.*portions: two.*Ripe/.test(a.text)));
	assert.ok(answers.some(a => a.title === 'Plan' && a.text === 'More grapes'));
});

test('review and page titles identify the feedback; only identical submissions in the same session collapse', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const review = form('User reviewed "Orchard":\nPicked (Fruit): pear\n- Tree: ok\n\nOther comments: ok');
	const overall = form('User reviewed "Orchard":\n\nOther comments: ok');
	const pick = form('User picked "ok" for "Delivery".');
	const page = form('User feedback on the page "Plan":\n> Costs\nok\n\n> Costs\nok\n\nOverall: ok');
	for (const id of ['one', 'two']) session(sw, id, [main, review, overall, pick, page, review, pick, page]);
	await (await sw.start({ gui: false })).handle.ready; await past(sw, 'fill');
	for (const id of ['one', 'two']) {
		const answers = readPast(sw.stateDir).filter(r => r.session === id);
		assert.deepEqual(answers.map(r => [r.title, r.text]).sort(), [
			['Orchard: Fruit', 'pear'], ['Orchard: Tree', 'ok'], ['Orchard', 'ok'], ['Orchard', 'ok'],
			['Delivery', 'ok'], ['Plan: Costs', 'ok'], ['Plan: Costs', 'ok'], ['Plan', 'ok'],
		].sort());
	}
});

test('the session and entire submission identify one form, never a field or its title alone', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const submission = (value: string) => form(`User submitted a form in the HTML review pane:\n- form: Review\n- decision: approve\n- scope: ${value}`);
	session(sw,'one',[main,submission('a'),submission('a'),submission('b'),form('User submitted a form in the HTML review pane:\n- form: Empty\n- no: (no answer)')]);
	session(sw,'two',[main,submission('a')]);
	await (await sw.start({gui:false})).handle.ready; await past(sw,'fill'); await past(sw,'fill');
	assert.deepEqual(readPast(sw.stateDir).map(r=>[r.session,r.title,r.text]).sort(),[
		['one','Review','decision: approve; scope: a'],['one','Review','decision: approve; scope: b'],['two','Review','decision: approve; scope: a'],
	]);
});

test('long questions leave the actual answer first in each snippet, even for a late search word', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const answers = Array.from({length:5},(_,i)=>({question:`${'說明'.repeat(130)}orchard`,answer:`pear-${i}`}));
	session(sw,'main',[main,result('ask_user_question',{answers})]);
	await (await sw.start({gui:false})).handle.ready; await past(sw,'fill');
	const out = await past(sw,'orchard'); assert.ok(Buffer.byteLength(out)<=2048);
	const snippets=out.trim().split('\n'); assert.equal(snippets.length,5);
	for (const line of snippets) assert.match(line,/main: pear-\d.*orchard/);
});

test('slashes alone do not exempt mixed keys; paths, ordinary branches, URLs and hashes survive', () => {
	const part = 'AbcD01234xyzPQRS7190', key = `${part.slice(0,9)}/${part}/${part.slice(0,9)}`;
	for (const prefix of ['fix/','feat/','release/','chore/','docs/','train/','agent/','/tmp/','./src/','../local/','~/','https://example.org/']) {
		const safe = `${prefix}MP-1234-long-branch-with-a-meaningful-name`;
		assert.equal(redact(safe),safe);
	}
	for(let i=1;i<=18;i++) {
		const random = `${part.slice(0,i)}/${part}/${part.slice(i+2)}`;
		assert.equal(redact(`before ${random} after`),'before … after');
	}
	assert.equal(redact('0123AbCd'.repeat(5)), '0123AbCd'.repeat(5));
	assert.doesNotMatch(redact(`https://example.org/path?token=${key}&q=fruit`), /AbcD/);
});

test('memory facts are undated and outside any dated window', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const notes=join(sw.root,'agent','memory'); mkdirSync(notes,{recursive:true}); writeFileSync(join(notes,'MEMORY.md'),'- durable orchard');
	const search=(days?:number)=>findPast(sw.stateDir, sw.env, {query:'orchard',days},'fruit',Date.now());
	assert.match(search(),/^memory - MEMORY.md: - durable orchard/);
	assert.equal(search(9999),'No matching past entries.');
});

test('a slightly better matched memory rule survives five newer project hits', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const notes = join(sw.root, 'agent', 'memory'), dir = join(sw.stateDir, 'past');
	mkdirSync(notes, { recursive: true }); mkdirSync(dir, { recursive: true });
	writeFileSync(join(notes, 'MEMORY.md'), Array.from({ length: 5 }, (_, i) => `- orchard rule ${i}`).join('\n'));
	const data = Array.from({ length: 6 }, (_, i) => JSON.stringify({ ...row('planting'), uid: `plant${i}` }));
	writeFileSync(join(dir, '2026-12.jsonl'), data.join('\n') + '\n');
	const out = findPast(sw.stateDir, sw.env, { query: 'orchard planting' }, 'fruit', src.at);
	assert.match(out, /^memory - MEMORY\.md \[weak\]: - orchard rule/);
});

test('recency resolves the same words, not fewer words in the current project', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const dir = join(sw.stateDir,'past'); mkdirSync(dir,{recursive:true});
	const full = { ...row('apple sweet plum pear'), uid:'full', project:'away' };
	const newer = { ...row('sweet plum pear'), uid:'part', at:full.at+86400000 };
	const rest = Array.from({length:18},(_,i)=>({...row('apple'),uid:`other${i}`}));
	writeFileSync(join(dir,'2026-12.jsonl'),[full,newer,...rest].map(x=>JSON.stringify(x)).join('\n')+'\n');
	const out=findPast(sw.stateDir,sw.env,{query:'apple sweet plum pear'},'fruit',newer.at);
	assert.match(out.split('\n')[0]!,/apple sweet plum pear/);
});

test('a similarly relevant later decision outranks the shorter superseded one', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const dir = join(sw.stateDir,'past'); mkdirSync(dir,{recursive:true});
	const before = { ...row('orchard policy'),uid:'old',text:'reject' }, after = {...before,uid:'new',at:before.at+86400000,text:'approve '+ '理由'.repeat(200)};
	writeFileSync(join(dir,'2026-12.jsonl'),[before,after].map(x=>JSON.stringify(x)).join('\n')+'\n');
	assert.match(findPast(sw.stateDir,sw.env,{query:'orchard policy'},'fruit',after.at).split('\n')[0]!,/approve/);
});

test('G07: rule card results preserve choices, including the whole lift, not ordinary rule replies', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const rule = (text:string) => message({role:'toolResult',toolName:'boss_rule',details:{id:'R1',rev:1},content:[{type:'text',text}]});
	session(sw,'main',[main,rule('W1: the boss chose "Keep" (then: hold); the tower was told.\nR1 stands.'),rule('He ended R1, everywhere. The sessions in scope read it at their next run: message nobody about it.'),rule('Recorded R1: W2: the boss chose "Wrong"')]);
	await (await sw.start({gui:false})).handle.ready; await past(sw,'fill');
	assert.deepEqual(readPast(sw.stateDir).map(x=>x.text).sort(),['He ended R1, everywhere.', 'Keep']);
});

test('R6-F004: a rule press is titled with the meaning of the rule, and two presses on one rule stay two answers', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const rule = (toolCallId:string,text:string) => message({role:'toolResult',toolName:'boss_rule',toolCallId,details:{id:'R1',rev:1,means:'先不開新票'},content:[{type:'text',text}]});
	session(sw,'main',[main,rule('c1','W1: the boss chose "Keep" (then: hold); the tower was told.\nR1 stands.'),rule('c2','He ended R1, everywhere. x'),rule('c3','He ended R1, everywhere. x')]);
	await (await sw.start({gui:false})).handle.ready; await past(sw,'fill');
	assert.deepEqual(readPast(sw.stateDir).map(x=>x.title),Array(3).fill('R1 先不開新票'));
});

test('legacy wait results keep the actual question and need answers come from the server, not its acknowledgement', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close());
	const waits = message({role:'toolResult', toolName:'board_read', details:{ waits:[{card:'W3',do:'Which field?'}] }});
	const ask = message({role:'toolResult',toolName:'boss_wait_ask', toolCallId:'c1', details:{asked:2},content:[{type:'text',text:'W3: the boss chose "West" (then: CANARY); the tower was told.\nQ1: answered by the boss; the server sends you his words in a message.'}]});
	const need = {type:'custom_message', customType:'intercom_message',details:{from:{id:'sb-server-12345678'},message:{content:{text:'[straw net id=sb-server-12345678 kind=auto_notice] The boss answered at 14:00 (his own answer, sent by sb from the card, word for word):\nQ1 「Pick a day?」 → 「Monday」 (as you recommended) A decision: it stays.'}}}};
	session(sw,'main',[main,waits,ask,need]); await (await sw.start({gui:false})).handle.ready; await past(sw,'fill');
	assert.deepEqual(readPast(sw.stateDir).map(x=>[x.title,x.text]).sort(),[['Pick a day?','Monday'],['Which field?','West']]);
});

test('the search tool and each main and tower brief say where earlier decisions live', async t => {
	const world = new World(); t.after(() => world.stopAll());
	const a = world.agent({ id:'main',pane:'wA:p1', tab:'wA:t1', deps:{server:null} }); await a.start(); await a.promote();
	const description = a.tools.get('find_past')!.description!;
	for (const word of ['memory','past','decision','earlier','history','what happened','記憶','決定','之前','以前','紀錄']) assert.ok(description.includes(word), word);
	const role = (name: string) => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
	assert.match(role('main'), /^- History: before briefing a new kind of work, `find_past` the boss's words, in his language\. A line from another project's brief is not his rule\.$/m);
	assert.match(role('standing'), /only the boss closes you\. Before a new kind of work, `find_past` with his own words\./);
	assert.match(role('tower'), /^- Before new work: `find_past`\.$/m);
	assert.match(role('tower-run'), /^- Before a new kind of work or decision, `find_past` the boss's words, in his language\.$/m);
	assert.match(role('head-run'), /^Before a new kind of request, `find_past` his words, in his language\.$/m);
	for (const file of ['main','standing','tower','tower-run','head-run']) assert.match(readFileSync(new URL(`../prompts/${file}.md`, import.meta.url), 'utf8'), /find_past/);
});

test('a cold server lookup yields before scanning and recent results do not need the old months', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close()); const dir = join(sw.stateDir,'past'); mkdirSync(dir,{recursive:true});
	const file = join(dir,'2026-12.jsonl'); writeFileSync(file, Array.from({length:5},(_,i)=>JSON.stringify({...row('bananas'),uid:'fresh'+i})).join('\n')+'\n');
	writeFileSync(join(dir,'2025-01.jsonl'), JSON.stringify({...row('bananas'),uid:'old',at:0,project:'own'})+'\n');
	const w = pastWriter(sw.stateDir, assert.fail); const saving = w.reply({cmd:'past-append',lines:[row('pears')]});
	assert.ok(saving instanceof Promise); await saving;
	const search = (query:string) => findPast(sw.stateDir,sw.env,{query},'own',Date.now());
	assert.doesNotMatch(search('bananas'), /1970|1969/); assert.match(search('pears'), /pears/);
	assert.match(search('bananas own'), /1970|1969/, 'common matches must not hide the rarer term in an older month');
	appendFileSync(file, JSON.stringify({...row('apples'),uid:'extra'})+'\n'); assert.match(search('apples'), /apples/);
});

test('app folders use the checkout name; daily notes survive a project filter and rank below its hits', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close()); const cwd = join(sw.root, 'fruit', 'apple-app');
	mkdirSync(join(sw.root,'fruit','.git'), {recursive:true}); mkdirSync(cwd);
	mkdirSync(join(sw.root,'fruit','.straw-boss')); writeFileSync(join(sw.root,'fruit','.straw-boss','apps.json'),'{}');
	const subdir = join(cwd, 'src'); mkdirSync(subdir);
	const file = session(sw,'main',[main,snapshot([task])]); writeFileSync(file,readFileSync(file,'utf8').replace(join(sw.root,'fruit'),subdir));
	const daily = join(sw.root,'agent','memory','daily'); mkdirSync(daily,{recursive:true}); writeFileSync(join(daily,'2026-12-25.md'),'- apple-app notebook');
	await (await sw.start({gui:false})).handle.ready; await past(sw,'fill');
	const out = findPast(sw.stateDir,sw.env,{query:'apple-app',project:'fruit'},'fruit',Date.now()); assert.match(out,/todo fruit.*\n.*daily/);
});

test('display dates use the local day even just after midnight', async t => {
	const sw = new ServerWorld(); t.after(() => sw.close()); const old = process.env.TZ; process.env.TZ='Asia/Taipei';
	try {const dir=join(sw.stateDir,'past'); mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'2026-12.jsonl'),JSON.stringify({...row('bananas'),at:Date.parse('2026-12-24T17:00:00Z')})+'\n'); assert.match(await past(sw,'bananas'), /^2026-12-25/);}
	finally { if(old===undefined)delete process.env.TZ;else process.env.TZ=old; }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createLinkWaits, readWaits, type WaitsDeps } from '../src/server/linkwaits.ts';
import { slotOf } from '../src/server/record.ts';
import { loadMemory } from '../src/server/towermemory.ts';
import { writeSlept } from '../src/server/awake.ts';
import { startLinkWaits } from '../src/server/linkwaitsops.ts';
import { writeService } from '../src/server/towerstore.ts';
import { createAsks } from '../src/server/asks.ts';
import { parkResolver } from '../src/server/waitresolve.ts';
import { registerReportWaits } from '../src/pool/reportwait.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { waiting } from '../src/waitparking.ts';
import { takeLock } from '../src/server/trainlock.ts';
import type { InboxItem } from '../src/link/store.ts';

const hour = 3600000;
function rig(t: TestContext, standing = false, extra: Partial<WaitsDeps> = {}) {
	const root = mkdtempSync(join(tmpdir(), 'duty-')), slot = slotOf(root, { HOME: root });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const posts: { to: string[]; text: string }[] = [], sends: string[] = [];
	let now = Date.now(), seq = 0;
	const d: WaitsDeps = {
		slot, now: () => now, log() {}, locale: () => 'en', workspaces: () => ['w1', 'w2'],
		deviceId: () => 'local', selfLabel: () => 'local', caps: () => ['tower.wait', 'tower.standing'],
		box: (_, device) => device === 'box',
		net: async () => ({ sessions: ['alpha','beta','gamma'].map(id => ({ id, name: id, herdrLocation: { paneId: id } })) as never,
			ps: ['alpha','beta','gamma'].map(id => ({ pane_id: id, workspace_id: id === 'alpha' ? 'w1' : 'w2', tokens: {sb_role: 'main', sb_duty: id !== 'alpha' || standing ? 'standing' : 'coordinator'} })) as never }),
		post: async (_, to, text) => (posts.push({ to, text }), true), send: async (ws) => (sends.push(ws), { ok: true }), ...extra,
	};
	const router = createLinkWaits(d);
	const seat = (id = 'beta') => {
		const lock = takeLock(join(root, 'boxes', 'local'), 'main', {train: id, step: 0});
		assert.ok(lock.ok); return lock.release;
	};
	const take = (kind = 'question', from = 'box', owner = '') => router.take({ team: 'team', from, fromShort: 'peer', fromLabel: 'secret-label', text: 'secret-text', wait: { id: (++seq).toString(16).padStart(32, '0'), state: 'open', kind: kind || undefined, owner, what: 'secret-topic', handle: '' } } as InboxItem, 'w1');
	return { root, slot, router, seat, take, posts, sends, entries: () => readWaits(slot, 'w1').entries, cards: () => loadMemory(slot, 'w1').memory.entries,
		step: (ms: number) => { now += ms; }, sleep: (ms: number) => { writeSlept(join(root,'capacity'), [[now, now + ms]]); now += ms; } };
}

test('old box, two standing mains: only the seat gets unowned matters across workspaces; named and attended waits stay local', async t => {
	const r = rig(t, true), leave = r.seat();
	await r.take(); await r.take('notice'); await r.take('approval'); await r.take('', 'box', 'alpha'); await r.take('question', 'peer');
	assert.deepEqual(r.posts.map(p => p.to), [['beta'],['beta'],['beta'],['alpha'],['alpha']]);
	assert.match(r.posts[0]!.text, /L1@w1/);
	assert.deepEqual((await r.router.boxes('beta')).map(w => w.id), ['L1@w1','L2@w1','L3@w1']);
	await assert.rejects(r.router.boxes('gamma'));
	await assert.rejects(r.router.act('gamma','L1@w1','done'));
	await assert.rejects(r.router.act('alpha','L1','done'));
	await assert.rejects(r.router.act('beta','L4@w1','done'));
	await assert.rejects(r.router.act('beta','L5@w1','done'));
	await r.router.act('beta','L1@w1','done','yes'); assert.equal(r.sends.at(-1), 'w1');
	assert.equal((await r.router.boxes('beta')).length, 2);
	leave(); r.seat('gamma'); await r.router.tick();
	assert.deepEqual(r.posts.at(-1)?.to, ['gamma']); assert.equal(r.posts.length, 6);
	assert.deepEqual(r.entries().slice(1,3).map(w => w.toldTo?.[0]?.id), ['gamma','gamma']);
});

test('a delegate addresses a box main without a standing main in the receiving workspace; another teammate cannot', async t => {
	const r = rig(t, false, {unattended:()=>true, report:(id,_opener,_team,device)=>id === 'beta' && device === 'controller'});
	assert.equal(await r.take('notice','controller','beta'),true);
	assert.deepEqual(r.posts.map(p=>p.to),[['beta']]);
	assert.equal(await r.take('notice','peer','beta'),false);
	assert.equal(await r.take('notice','controller','gamma'),false);
	assert.equal(r.posts.length,1);
});

test('no holder: no bounce, no expiry, one anonymous card and one catch-up for the new seat', async t => {
	const r = rig(t); await r.take(); await r.take('approval'); await r.take('notice');
	assert.equal(r.cards().length, 0); r.step(2*hour); await r.router.tick();
	r.step(8*24*hour); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/); assert.equal(r.entries().filter(w => w.state === 'open').length, 3);
	r.seat(); await r.router.tick(); assert.equal(r.posts.length, 1); assert.deepEqual(r.posts[0]!.to, ['beta']);
});

test('a parked report waits for a real wire answer, not a told receipt; its question never ages out', async t => {
	const r = rig(t), wire = '123456abcdef' + '0'.repeat(20), link = `wait:${wire.slice(0,12)}`;
	r.router.sent('w1', {wait:wire, device:'controller', team:'team',label:'controller',short:'ctrl',raiser:{id:'alpha',name:'alpha'}, owner:'', what:'choose', plain:false, kind:'question', report:true});
	const list = waiting([{id:1,subject:'choose',status:'pending',metadata:{waitsOn:link}}], Date.now());
	assert.deepEqual(list.links,[link]); assert.equal(list.refusal, undefined);
	const answer = (state:string) => r.router.take({team:'team',from:'controller',text:'answer',wait:{id:wire,state,owner:'',what:'choose',handle:''}} as InboxItem,'w1');
	await answer('told'); r.step(8*24*hour); await r.router.tick();
	const fact = () => parkResolver(r.root, Date.now(), [])(link);
	assert.equal((await fact()).knownOpen,true); assert.equal(r.posts.length, 1);
	let before!: () => Promise<void>;
	const todo = {status:'pending', metadata:{waitsOn:`${link} car:1234567`}};
	const pi = {on: (_:string,fn:typeof before) => {before=fn;}, events:{emit: (name:string, q:Record<string,unknown>) => {
		if (name === 'todo:waits') q.out = {sessionId:'alpha', waits:[todo.metadata]};
		if (name === 'todo:settle') {
			assert.equal(q.sessionId,'alpha'); assert.equal(q.link,link);
			todo.metadata.waitsOn = todo.metadata.waitsOn.split(' ').filter(v => v !== q.link).join(' ');
			q.out = Promise.resolve({ok:true});
		}
	}}};
	registerReportWaits({pi,cfg:{now:Date.now},me:()=> 'alpha'} as never, ()=>'controller', async request => (await claimsReply({slot:r.slot,cars:()=>[]},request as never))!);
	await before(); assert.equal(todo.metadata.waitsOn,`${link} car:1234567`);
	await answer('done'); assert.equal((await fact()).state,'landed');
	await before(); assert.equal(todo.metadata.waitsOn,'car:1234567');
	assert.equal((await parkResolver(r.root,Date.now(),[])('wait:111111111111')).unknown,true);
});

test('new box uses ordinary standing questions for an old controller, durable questions and approvals for a new one, and checks dispatch again', async t => {
	const {slot} = rig(t), device = 'a'.repeat(26), who = 'main-one', caps = ['tower.wait','tower.standing','tower.approval'];
	let dispatch = true, now = Date.now();
	const sent: Record<string,unknown>[] = [];
	const link = {policyMode: () => 'unattended', config: () => ({delegate:{device}}), levelOf: () => dispatch ? 'dispatch' : 'reply',
		holder: {deviceId:'box', resolveTeammate: () => ({ok:true,id:device,team:'a',label:'desk',short:'aaaaaa'}), member: () => ({attended:true}), attendedOf: () => true, capsFor: () => caps},
		request: async (body:Record<string,unknown>) => {sent.push(body);return {ok:true,details:{team:'a',device,id:'1'.repeat(32),waited:true,asked:!!body.awaitsReply}};}};
	writeService(slot,{workspace:'w1',id:'test-tower',label:'unit',name:'tower',pane:'p0',tab:'t0',created:new Date().toISOString(),seq:1});
	const panes = [{pane_id:'p',workspace_id:'w1',tokens:{sb_role:'main',sb_duty:'coordinator'}}];
	const hub = startLinkWaits({slot,env:{},now:()=>now,log(){},run:(async()=>JSON.stringify({result:{panes}})) as never,sessions:async()=>[{id:who,herdrLocation:{paneId:'p'}}] as never,
		towers:()=>({identityOf:()=> 'test-tower',post:async()=>true}) as never,link:()=>link as never,stops:[],asks:createAsks(slot),tickMs:false});
	const ask = (kind:string) => hub.op({op:'standing-send',report:true,kind,device,message:'choose'},who);
	assert.equal((await ask('question')).ok,true); assert.ok(sent[0]!.awaitsReply);
	assert.equal((await ask('approval')).legacy,true); assert.equal(sent.length,1);
	caps.push('report.v1');
	const question = await ask('question'); assert.match(String(question.text), /wait:[a-f0-9]{12}/); assert.equal(sent[1]!.awaitsReply,undefined);
	assert.match(String((await ask('approval')).text), /wait:[a-f0-9]{12}/);
	now += 11*60000; await hub.router.tick(); assert.equal(readWaits(slot,'w1').entries[2]?.state,'open');
	assert.equal(loadMemory(slot,'w1').memory.entries.length,0);
	dispatch=false; assert.equal((await ask('question')).ok,false); assert.equal(sent.length,3);
});

test('sleep does not count toward the two-hour reminder or the four-hour card', async t => {
	const r = rig(t); r.seat(); await r.take(); r.step(hour); r.sleep(6*hour); await r.router.tick();
	assert.equal(r.posts.length, 1); assert.equal(r.cards().length, 0);
	r.step(hour); await r.router.tick(); await r.router.tick(); assert.equal(r.posts.length, 2);
	r.step(2*hour); await r.router.tick(); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/);
});

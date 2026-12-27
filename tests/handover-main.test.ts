import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { handedOver } from '../src/pool/lineage.ts';
import { until, World } from "./fakes.ts";
import { createRemoteTurns } from "../src/link/hooks.ts";
import { MESSAGE_TYPE } from "../src/link/turn.ts";
import { bob, TEAM_HEX } from "./link/holder-world.ts";

// A main rotates its own session (docs/specs/2026-11-23-tower-revive.md §8): boss_handover opens its successor in a new tab of its workspace through the opener's safe start, with the handoff file as the new pi's
// first prompt and the old main's kind and name. No /new, no boss.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text).join("");
const todosOfResult = (result: { details: unknown }) => (result.details as { todos: { written: boolean; path: string | null; count: number; reason?: string } }).todos;
const NEW = { tab: "wA:t100", pane: "wA:p101", main: "opened-wA:p101" };

import {targetTake} from '../src/link/pool.ts';
import {CONTROL} from '../src/closemain.ts';
import {findItem,putItem,updateItem} from '../src/pool/store.ts';
import {readTopic,topicsDir} from '../src/topic.ts';
import {giveWorld,deskId,team} from './box-ledger.ts';
import {lineOf} from '../src/lines.ts';
import {giveOf} from '../src/pool/give.ts';
import {receiveNight,nightHead} from '../src/server/boxnight.ts';
import {switchReceipts} from '../src/server/seatdigest.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {seatReporter} from '../src/server/seatdigest.ts';
import {active,adopted,monitor} from './transfer-world.ts';
for(const mode of ['plain','watch','monitor','legacy','fails','unused','worked','withdraw unused','withdraw worked','withdraw twice worked','silent unused','silent worked','unresponsive worked'])test(`the box minute waits for a turn and a dialog, then uses the real handover: ${mode}`, async()=>{
 const home=world.stateDir,id='p_abcdefghij',model='prov/small';let look!:()=>Promise<void>;
 const env=giveWorld(home,Date.now,['alpha']);env.trust('dispatch',[model]);
 const policy={path:'/etc/straw-link/policy.json',uid:501,stat:()=>({uid:0,symlink:false}),writable:()=>false,read:()=>JSON.stringify({unattended:true,trust:{[deskId]:'dispatch'},delegate:{device:deskId},teams:{}})};
 const unused=mode.endsWith('unused'),worked=mode.endsWith('worked'),refused=unused||worked,silent=mode.startsWith('silent')||mode.startsWith('unresponsive'),withdraw=mode.startsWith('withdraw');let clock=Date.now(),starts=0;if(mode!=='fails')world.autoMains({},()=> ++starts===1?'next':'later');
 // No tower runs in this fixture. Its guard would demote the main when the fake clock jumps five minutes.
 const m=world.agent({id:'alpha',name:'alpha',pane:'wA:p1',tab:'wA:t1',deps:{...((mode==='fails'||refused)&&{couple:false,now:()=>clock,...(mode==='fails'&&{sleep:async()=>{}})}),idleLook:fn=>(look=fn,()=>{}),ask:async q=>q.cmd==='watch-list'?{ok:true,watches:mode==='watch'?[{key:'build'}]:[]}:{ok:false,error:'test'},link:{home,policy,tickMs:1e6,ask:async()=>({ok:true})}}});
 m.file=join(home,'2026-11-23T00-00-00-000Z_alpha.jsonl');await m.start();await m.promote();
 if(refused){
  let offered=false;
  if(!silent)monitor(m,q=>{
   if(q.op==='probe')return offered?{...active,transferId:adopted.transferId}:active;
   if(q.op==='prepare')offered=true;if(q.op==='abort')offered=false;
   return q.op==='receipt'&&starts===1?{ok:false}:adopted;
  });
  const start=world.herdr.onAgentStart!;
  world.herdr.onAgentStart=(pane,args)=>{
   const result=start(pane,args),heir=world.agents.at(-1)!;if(!silent)monitor(heir,()=>starts===1?{ok:false}:adopted);
   if(silent&&starts===1){
    const set=heir.regs.set.bind(heir.regs);
    heir.regs.set=(ns,r)=>set(ns,ns===CONTROL||mode.startsWith('unresponsive')&&ns==='straw-boss/switch'?{...r,onEvent:()=>{}}:r);
   }
   return result;
  };
 }
 if(mode==='monitor'||mode==='legacy'||refused&&!silent)m.emit('monitor:started',{monitorId:'1',command:'fixture'});
 const transfers=mode==='monitor'?monitor(m,q=>q.op==='probe'?active:adopted):[];
 if(mode==='monitor'){
  const start=world.herdr.onAgentStart!;
  world.herdr.onAgentStart=(pane,args)=>{const result=start(pane,args);monitor(world.agents.find(a=>a.id==='next')!,()=>adopted);return result;};
 }
 const now=Date.now(),give=giveOf({to:'new',model,replaces:'alpha',brief:'check'});
 const open=(id:string,pushId:string)=>putItem(home,home,id,()=>({v:1,id,project:home,state:'open',kind:'once',task:{subject:'check'},posted:{at:now,by:'link:desk'},history:[],runs:0,from:{device:deskId,label:'desk',team,pushId,at:now,confirmed:now,give,switching:{id:'alpha',why:'waiting'}}}));
 open(id,'c'.repeat(32));
 const pending=()=>findItem(home,id)!.item.from!.switching!;
 if(refused){
  await look();const heir=world.agents.find(a=>a.id==='next')!;assert.ok(heir);
  if(worked)await heir.fire('agent_start',{});
  if(withdraw){
   if(mode.includes('twice')){clock+=300000;await look();}
   assert.equal(pending().failures,mode.includes('twice')?2:1);
   const {key,item}=findItem(home,id)!;
   updateItem(home,key,id,undefined,()=>targetTake(item,{op:'cancel',pushId:item.from!.pushId,item:id},deskId,clock).item);
  }
  for(let i=1;i<=11;i++){clock+=60000;await look();}await world.quiet();
  const reason=findItem(home,id)!.item.from!.ending!;
  assert.equal(starts,1,reason);assert.match(reason??'',withdraw?/withdrew/:worked?/next.*continu/i:/next.*closed/i);
  if(unused)await until(()=>heir.stopped,reason);assert.equal(heir.stopped,unused,reason);
  assert.equal(!!m.entries.find(e=>(e.data as {successor?:{main:string}})?.successor?.main==='next'),worked);
  if(worked)assert.ok(handedOver(home,m.id),'the old main cannot take new work');
  if(unused){
   assert.ok(!handedOver(home,m.id));const fresh='p_bbbbbbbbbb';open(fresh,'b'.repeat(32));
   await look();assert.equal(findItem(home,fresh)?.item.from?.switching?.to,'later');
  }
  return;
 }
 if(mode==='fails'){
  for(let i=0;i<20;i++){await look();clock+=60000;assert.equal(world.herdr.commands('agent','start').length,Math.min(3,1+Math.floor(i/5)));}
  assert.match(findItem(home,id)!.item.from?.ending??'',/three tries.*did not become/);assert.equal(pending().to,undefined);assert.ok(!m.stopped);return;
 }
 const tasks=[{id:1,subject:'pending question',status:'pending',metadata:{waitsOn:'wait:111111111111',pool:{key:'a'.repeat(16),item:'p_bcdefghijk',claim:2}}},{id:2,subject:'ride',status:'completed',handedOver:{to:'car:1234567',line:'rides',at:new Date(now).toISOString()}}];
 m.entries.push({customType:'todo/v1',data:{v:1,nextId:3,tasks}});
 m.idle=false;await look();assert.match(pending().why,/turn/);
 m.idle=true;world.herdr.pane(m.pane).agent_status='blocked';await look();assert.match(pending().why,/dialog/);assert.equal(world.herdr.commands('tab','create').length,0);
 world.herdr.pane(m.pane).agent_status='idle';
 const art=join(home,'artifacts','alpha','subagent-activity');mkdirSync(art,{recursive:true});writeFileSync(join(art,'kid.json'),JSON.stringify({phase:'working'}));
 world.herdr.pane(m.pane).agent_session={value:m.file};world.herdr.addTab('wA:t55','kid','wA:p55');Object.assign(world.herdr.pane('wA:p55'),{agent:'pi',agent_session:{value:join(home,'kid_kid.jsonl')},agent_status:'working'});
 await look();assert.match(pending().why,/subagent/);world.herdr.pane('wA:p55').agent=undefined;world.herdr.pane(m.pane).agent_session=undefined;
 const turn=lineOf(home,'lab',{}).enter({what:'gate',key:'test',session:'alpha',est:{low:60000,high:120000},cap:300000,tier:'normal',head:''})!;
 const holder=turn.try().turn!;assert.ok(holder);
 try{await look();assert.match(pending().why,/line turn/);}finally{holder.end('done');}
 if(mode==='watch'||mode==='legacy'){
  const expected=mode==='watch'?/switch notice: .*watch/:/switch notice: .*monitor/;
  await look();assert.equal(world.herdr.commands('tab','create').length,0);assert.match(pending().why,expected);
  const row={name:'alpha',handle:handleOf('box','alpha'),stop:pending().why,why:'watch',workers:0,moved:clock,ready:0,todos:[]};
  const p={rows:[row],sb:'1',points:0,more:0};const notices:string[]=[];
  m.idle=false;await look();assert.equal(pending().why,row.stop,'a new turn cannot overwrite the outstanding notice');m.idle=true;
  await seatReporter(home)('seat',clock,{device:'box',label:'lab',at:clock,reports:p},async()=>false);
  assert.deepEqual(switchReceipts(home,'seat','box',p),[],'an offline seat has not acknowledged the notice');
  await seatReporter(home)('seat',clock,{device:'box',label:'lab',at:clock,reports:p},async text=>{notices.push(text);return true;});assert.match(notices[0]!,expected);
  await look();assert.equal(world.herdr.commands('tab','create').length,0,'posting a status does not acknowledge the notice');
  const signals=switchReceipts(home,'seat','box',p);assert.equal(signals.length,1);
  receiveNight(home,{team,from:deskId,fromLabel:'desk',fromAttended:true,level:'dispatch',message:{...nightHead(),op:'got',what:'status',signals,seat:'b'.repeat(16),lines:[]}},true,false,clock,undefined,'box');
 }
 await look();await look();assert.equal(world.herdr.commands('tab','create').length,1,pending().why);
 assert.deepEqual(world.herdr.commands('agent','start')[0]!.slice(-2),['--model',model]);assert.equal(pending().to,'next');
 assert.equal(readTopic(topicsDir(home),'next')?.pick?.model,model);assert.equal(world.broker.delivered.filter(x=>x.to==='next').length,1);
 const file=join(home,'give-files',id,`switch-${'c'.repeat(32)}.todos.json`);
 if(mode==='watch'){
  const ws=world.herdr.workspaces.find(w=>w.workspace_id==='wA')!;ws.tokens={...ws.tokens,tower:'towerid'};
  const line=()=>m.regs.get(CONTROL)!.onEvent({type:'message',fromSessionId:'towerid',payload:{version:1,type:'watch',to:m.id,reqId:'r1',id:'event1',key:'build',state:'blocked',text:'fixture before the first takeover reply'}});
  line();await until(()=>world.broker.published.some(e=>(e.payload as {reqId:string}).reqId==='r1'),'watch acknowledged');line();await world.quiet();
  assert.equal(m.sent.filter(x=>x.customType==='straw-boss-watch').length,0,'only the successor takes a turn');
  assert.equal(world.broker.delivered.filter(x=>x.to==='next'&&x.message.includes('fixture before')).length,1);
  world.broker.failing.add('next');
  m.regs.get(CONTROL)!.onEvent({type:'message',fromSessionId:'towerid',payload:{version:1,type:'watch',to:m.id,reqId:'r2',id:'event2',key:'build',state:'changed',text:'undeliverable watch'}});
  await until(()=>world.broker.published.some(e=>(e.payload as {reqId:string}).reqId==='r2'),'fallback acknowledged');
  const kept=m.sent.filter(x=>x.customType==='straw-boss-watch');assert.equal(kept.length,1);assert.equal(kept[0]!.content,'undeliverable watch');
  world.broker.failing.delete('next');await m.fire('message_end',{message:{...kept[0],role:'custom'}});await world.quiet();
  assert.ok(!world.broker.delivered.some(x=>x.to==='next'&&x.message.includes('undeliverable watch')),'the fallback has one reader too');
 }
 if(mode==='monitor')assert.equal(transfers.filter(q=>q.op==='receipt').length,1);
 if(mode==='legacy')assert.match(readFileSync(file.replace('.todos.json','.md'),'utf8'),/leaves monitor.*lines stay on the old main/);
 if(mode==='watch')assert.match(readFileSync(file.replace('.todos.json','.md'),'utf8'),/boss_watch.*build/);
 assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).tasks,tasks);assert.ok(world.broker.delivered.find(x=>x.to==='next')!.message.includes(file));
});
async function main() {
	world.autoMains();
	const m = world.agent({ id: "main-1", name: "box watch", pane: "wA:p1", tab: "wA:t1" });
	m.file = join(mkdtempSync(join(tmpdir(), "psb-handover-s-")), "2026-11-23T00-00-00-000Z_main-1.jsonl");
	await m.start();
	await m.promote();
	await m.tool("boss_duty", { duty: "standing", reason: "it minds the box" });
	const handoff = join(mkdtempSync(join(tmpdir(), "psb-handover-")), "handoff-box-watch.md");
	writeFileSync(handoff, "# Handoff\n- goal: mind the box\n");
	return { m, handoff };
}

test("a main's handover opens one successor tab in its workspace with its name and kind, and the handoff path is the new pi's first prompt", async () => {
	const { m, handoff } = await main();
	const result = await m.tool("boss_handover", { handoff, reason: "pi-session-doctor measured repeated stalls" });
	assert.deepEqual(world.herdr.commands("tab", "create"), [["tab", "create", "--workspace", "wA", "--label", "box watch", "--cwd", process.cwd(), "--no-focus", "--env", "STRAW_BOSS_ROLE=main"]]);
	const [start] = world.herdr.commands("agent", "start");
	assert.deepEqual(start!.slice(-2), ["--name", "box watch"], "the successor takes the old main's name");
	const tokens = world.herdr.calls.find((c) => c[1] === "report-metadata" && c[2] === NEW.pane && c.includes("sb_open_main=1"))!;
	assert.ok(tokens.includes("sb_open_duty=standing"), "and its kind");
	assert.ok(tokens.includes("sb_handover_from=main-1"));
	const successor = world.agents.find((a) => a.id === NEW.main)!;
	assert.equal(successor.tokens.sb_role, "main");
	assert.equal(world.herdr.pane(NEW.pane).tokens.sb_duty, "standing");
	await successor.run();
	for (const name of ["call_peer", "boss_topic", "sb_ward", "boss_close_wrapped"]) assert.ok(successor.active?.includes(name), name);
	assert.ok(!successor.active?.includes("boss_promote"));
	const prompt = world.broker.delivered.filter((d) => d.to === NEW.main);
	assert.equal(prompt.length, 1);
	assert.doesNotMatch(prompt[0]!.message, /"action":"import"|drop completed todos/);
	assert.equal(existsSync(handoff.replace(/\.md$/, ".todos.json")), false);
	assert.match(prompt[0]!.message, /main box watch \(session main-1\) opened this tab for you with boss_handover .* its reason: pi-session-doctor measured repeated stalls\./s);
	assert.match(prompt[0]!.message, new RegExp(`Read the handoff file ${handoff.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} now`));
	assert.match(prompt[0]!.message, /tell box watch with call_peer \(to: caller\) that you took over/);
	assert.match(textOf(result), /Opened your successor in tab wA:t100 .* give up your role as your rule says: boss_duty coordinator .* boss_rename to "old box watch \(handed over to opened-w\)"/s);
	assert.deepEqual(world.herdr.commands("tab", "focus"), [], "the boss's focus stays where it is");
});

test("F008 a successor knows that the boss wrote to the main before it, so its wrap asks him", async () => {
	for (const typed of [false, true]) {
		const { m, handoff } = await main();
		if (typed) m.transcript.push({ type: "message", message: { role: "user", content: "mind the other box too" } } as never);
		await m.tool("boss_handover", { handoff, reason: "rotate" });
		const next = world.agents.find((a) => a.id === NEW.main)!;
		assert.equal(next.entries.some((e) => (e.data as { bossWrote?: boolean }).bossWrote === true), typed);
		assert.equal(world.herdr.pane(NEW.pane).tokens.sb_boss_wrote, undefined, "the token is spent with the claim");
		await world.stopAll();
		world = new World();
	}
});

test("the successor imports the saved branch todos first, keeping completed evidence and surviving dependencies", async () => {
	const { m, handoff } = await main();
	const path = handoff.replace(/\.md$/, ".todos.json");
	writeFileSync(path, "stale");
	const done = { id: 2, subject: "checked", status: "completed", anchor: "npm test", evidence: [{ command: "npm test", sha: "abc1234", result: "pass", at: "2026-11-25T00:00:00Z" }], metadata: { points: 3 } };
	const doing = { id: 8, subject: "next", status: "in_progress", owner: "me" };
	m.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 4, tasks: [{ ...done, blockedBy: [1] }, { id: 1, status: "deleted", subject: "gone" }, { ...doing, blockedBy: [1, 2, 99] }] } });
	const result = await m.tool("boss_handover", { handoff: relative(process.cwd(), handoff), reason: "rotate" });
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { v: 1, nextId: 9, tasks: [done, { ...doing, blockedBy: [2] }] });
	assert.deepEqual(todosOfResult(result), { written: true, path, count: 2 });
	assert.ok(textOf(result).includes(path));
	const prompt = world.broker.delivered.find((d) => d.to === NEW.main)!.message;
	assert.ok(prompt.includes(JSON.stringify({ action: "import", path })));
	assert.match(prompt, /sb refuses new todos/);
	assert.ok(prompt.includes(JSON.stringify({ action: "import", session: m.file })), "and the session file's import as its fallback (G2)");
	assert.doesNotMatch(prompt, /recreate the todos/i);
	assert.doesNotMatch(prompt, /drop completed todos/);
});

for (const invalid of [false, true]) test(`no import for ${invalid ? "an incompatible legacy snapshot" : "a tombstone-only list"}`, async () => {
	const { m, handoff } = await main();
	m.entries.push({ customType: "rpiv-todo-state", data: { nextId: 2, tasks: [{ id: 1, subject: "one", status: invalid ? "pending" : "deleted", anchor: 42 }] } });
	const result = await m.tool("boss_handover", { handoff, reason: "rotate" });
	const { written, path, count, reason } = todosOfResult(result);
	assert.deepEqual([written, path, count], [false, null, 0]);
	assert.match(reason!, invalid ? /not.*todo\/v1/ : /no tasks/i);
	assert.match(textOf(result), invalid ? /not.*todo\/v1/ : /no tasks/i);
	assert.equal(existsSync(join(dirname(handoff), "handoff-box-watch.todos.json")), false);
	assert.doesNotMatch(world.broker.delivered.find((d) => d.to === NEW.main)!.message, /"action":"import"|\.todos\.json/);
});

test("an unwritable todos path does not prevent the handover; the successor imports by the session file", async () => {
	const { m, handoff } = await main();
	mkdirSync(handoff.replace(/\.md$/, ".todos.json"));
	m.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "one", status: "pending" }] } });
	const result = await m.tool("boss_handover", { handoff, reason: "rotate" });
	const { written, path, count, reason } = todosOfResult(result);
	assert.deepEqual([written, path, count], [false, null, 0]);
	assert.ok(reason && textOf(result).includes(reason));
	const prompt = world.broker.delivered.find((d) => d.to === NEW.main)!.message;
	assert.ok(prompt.includes(JSON.stringify({ action: "import", session: m.file })), "the session file's import stands in for the file (G2)");
	assert.doesNotMatch(prompt, /"path"/);
});

test("RVR-F004: a main that handed over marks its role record, keeps the mark through its step-down, and is never raised as dead or revived", async () => {
	const { m, handoff } = await main();
	const { recordPath } = await import("../src/roles.ts");
	const { readFileSync } = await import("node:fs");
	const record = () => JSON.parse(readFileSync(recordPath(world.stateDir, m.file!), "utf8")) as { role: string; handedOver?: { to: string; at: number } };
	assert.equal(record().handedOver, undefined);
	await m.tool("boss_handover", { handoff, reason: "stalls" });
	assert.equal(record().handedOver?.to, NEW.main, "the record names the successor");
	await m.tool("boss_duty", { duty: "coordinator", reason: "stepping down after the handover" });
	assert.equal(record().role, "main");
	assert.equal(record().handedOver?.to, NEW.main, "a rewrite of the record keeps the mark");
	assert.ok(handedOver(world.stateDir,m.id),'the old main cannot take new work after its own boss_handover');
	const { REVIVABLE } = await import("../src/revive.ts");
	assert.ok(!REVIVABLE.includes("handed"));
});

test("a second handover while the successor lives is refused; once its pane is gone another is allowed", async () => {
	const { m, handoff } = await main();
	await m.tool("boss_handover", { handoff, reason: "stalls" });
	await assert.rejects(m.tool("boss_handover", { handoff, reason: "again" }), /Your successor in pane wA:p101 \(tab wA:t100\) is still live: one at a time/);
	assert.equal(world.herdr.commands("tab", "create").length, 1);
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== NEW.pane);
	await m.tool("boss_handover", { handoff, reason: "the first one never took over" });
	assert.equal(world.herdr.commands("tab", "create").length, 2);
});

test("RVR-F006: two handovers at once open one successor, and one is refused while Herdr cannot say whether the last successor lives", async () => {
	const { m, handoff } = await main();
	const both = await Promise.allSettled([m.tool("boss_handover", { handoff, reason: "stalls" }), m.tool("boss_handover", { handoff, reason: "stalls too" })]);
	assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
	assert.match(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /A handover of this main is under way: one at a time/);
	assert.equal(world.herdr.commands("tab", "create").length, 1);
	world.herdr.failPanes = true;
	await assert.rejects(m.tool("boss_handover", { handoff, reason: "again" }), /Herdr cannot say whether your successor in pane wA:p101 \(tab wA:t100\) is still live/);
	world.herdr.failPanes = false;
	assert.equal(world.herdr.commands("tab", "create").length, 1);
});

test("a member, a missing handoff file, and a tower are refused; nothing opens", async () => {
	const { handoff } = await main();
	const member = world.agent({ id: "member-1", name: "helper", pane: "wA:p2", tab: "wA:t1" });
	await member.start();
	await assert.rejects(member.tool("boss_handover", { handoff, reason: "x" }), /Only a tab's main agent hands over; a chatter has no role to pass on/);
	const m = world.agents.find((a) => a.id === "main-1")!;
	await assert.rejects(m.tool("boss_handover", { handoff: "/nowhere/handoff.md", reason: "x" }), /does not exist .*: write it first/);
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	assert.ok(!tower.tools.has("boss_handover"), "a tower has no such tool: it hands over by itself");
	assert.equal(world.herdr.commands("tab", "create").length, 0);
	const { RUN_TOWER_TOOLS } = await import("../src/runallow.ts");
	assert.ok(!(RUN_TOWER_TOOLS as readonly string[]).includes("boss_handover"), "nor does a tower run");
});

test("RVR-F002: a main opened for a teammate's device does not hand over: its successor would run outside the device's revoke and signed stop", async () => {
	world.autoMains();
	world.herdr.addTab("wA:t5", "peer work");
	world.herdr.addPane("wA:p5", "wA:t5").tokens = { sb_open_main: "1", sb_opened_by: "link:DEVICE01" };
	const m = world.agent({ id: "peer-main", name: "peer work", pane: "wA:p5", tab: "wA:t5", env: { STRAW_BOSS_ROLE: "main" } });
	await m.start();
	assert.equal(m.tokens.sb_opened_by, "link:DEVICE01", "the claim took the device's mark");
	const handoff = join(mkdtempSync(join(tmpdir(), "psb-handover-")), "handoff-peer.md");
	writeFileSync(handoff, "# Handoff\n");
	await assert.rejects(m.tool("boss_handover", { handoff, reason: "stalls" }), /A main opened for a teammate's device \(link:DEVICE01\) does not hand over: .*the device asks again/);
	assert.equal(world.herdr.commands("tab", "create").length, 0);
});

test("a remote turn cannot open a successor, whatever its sender's level", async () => {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const root = mkdtempSync(join(tmpdir(), "psb-handover-remote-"));
	const pi = { events: { on: () => () => {}, emit: () => {} }, on: (t: string, h: (e: unknown, ctx: unknown) => unknown) => void handlers.set(t, h) } as unknown as ExtensionAPI;
	createRemoteTurns({
		pi, now: Date.now, config: () => ({ teams: new Map([[TEAM_HEX, { project: root, share: "status" as const, name: "t" }]]), trust: new Map([[bob.id, "dispatch" as const]]), problems: [] }),
		policy: { read: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } }, home: root, agentDir: root, linkDir: root, gateMs: 40,
		setOrigin: () => {}, tower: () => "tower", log: () => {}, tell: () => {}, ask: async () => ({ ok: false, error: "none" }),
	});
	const call = () => handlers.get("tool_call")!({ toolName: "boss_handover", toolCallId: "c", input: { handoff: "/x", reason: "a peer asks" } }, { cwd: root, hasUI: false });
	assert.equal(await call(), undefined, "a local turn is let through to the tool's own checks");
	handlers.get("message_start")!({ message: { role: "custom", customType: MESSAGE_TYPE, details: { id: bob.id.padStart(32, "0"), team: TEAM_HEX, from: bob.id, label: "bob", short: bob.id.slice(0, 6) } } }, {});
	const blocked = (await call()) as { block?: boolean; reason?: string };
	assert.equal(blocked.block, true);
	assert.match(String(blocked.reason), /a remote turn cannot open a successor of this main/);
	// A review thread (0.84.0, docs/specs/2026-11-23-lite-b2-d-e-f.md §2.3) is refused the same way, before any gate asks the boss.
	const pair = (await handlers.get("tool_call")!({ toolName: "boss_pair", toolCallId: "c2", input: { worker: "w", reviewer: "r" } }, { cwd: root, hasUI: false })) as { block?: boolean; reason?: string };
	assert.deepEqual(pair, { block: true, reason: "a remote turn cannot open a review thread, whatever its sender's level" });
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {claimOp} from '@weihung1017/work-store/rules';
import {poolKey,storeOf} from '../src/pool/store.ts';
import {userClaims,confirmedIds} from '../src/pool/claimwatch.ts';
import {startLinkWaits} from '../src/server/linkwaitsops.ts';
import {slotOf} from '../src/server/record.ts';
import {createAsks} from '../src/server/asks.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {tmpdir} from 'node:os';
import {claimIds,claimCommands} from '../src/pool/night.ts';
import {nightLook,nightState,receiveNight,untoldClaims,type NightRow} from '../src/server/boxnight.ts';
import {seatReporter} from '../src/server/seatdigest.ts';
import {capTasksOf,openOf,readCaps,writeCap,capOfTodos} from '../src/capacity.ts';
const tmp=()=>mkdtempSync(join(tmpdir(),'box-facts-')),min=60000;
const rows=['a','b','c'].map(id=>({id,handle:id,free:true,open:false}));
const look=(dir:string,i:number,heard:number,rows:NightRow[],tell:(id:string)=>Promise<boolean>,revive=async(_:string)=>{})=>nightLook(dir,{device:'mac',capable:true,now:i*min,heard,rows,tell,revive});
for(const period of [1,3,5,6,10,30])test(`controller heard every ${period} minutes`,async()=>{
 const dir=tmp(),wakes:string[]=[];
 for(let i=0;i<95;i++)await look(dir,i,(i-i%period)*min,rows,async id=>{wakes.push(id);return true;});
 assert.deepEqual(wakes,period===1?[]:['a','b','c']);
});
test('an unreachable main waits behind its peers',async()=>{
 const dir=tmp(),calls:string[]=[];
 for(let i=0;i<10;i++)await look(dir,i,0,rows,async id=>{calls.push(id);return id!=='a';});
 assert.deepEqual(calls,['a','b']);
});
test('a failed join changes the death key but never gets a fourth attempt',async()=>{
 const dir=tmp(),at:number[]=[];for(let i=0;i<40;i++)await look(dir,i,0,[{id:'a',handle:'a',free:false,open:true,death:`d-${i}`}],async()=>true,async()=>{at.push(i);throw Error('join failed');});
 assert.deepEqual(at,[5,10,15]);assert.equal(nightState(dir).clocks.a?.failed,true);
});
test('a blocked ticket behind a wait stays deferred in the capacity file',()=>{
 const dir=tmp(),s={v:1,tasks:[{id:1,status:'pending',subject:'question',metadata:{waitsOn:'wait:abcdef123456'}},{id:2,status:'pending',subject:'work',blockedBy:[1],metadata:{ticket:'LAB-4'}}]},list=capTasksOf(s);
 writeCap(dir,{v:1,session:'a',updated:1,...capOfTodos(list,s),...openOf(list,s)});assert.equal(readCaps(dir,1,true)[0]!.todos?.[1]?.blocked,true);
});
test('only claim results, never a quoted description, confirm a claim',()=>{
 for(const cmd of ['ttt claim LAB-1 | tail -3','(ttt claim LAB-1)','ttt --json claim \\\n LAB-1'])assert.deepEqual(claimIds(cmd,'Next: bun type-check && bun lint'),['LAB-1']);
 assert.deepEqual(claimIds('ttt claim LAB-1','⚠ Not claimed: LAB-1\nNext: bun type-check && bun lint'),[]);
 assert.deepEqual(claimIds('ttt claim LAB-1 LAB-2','Local: LAB-2 → in-progress\n═════\nclaimed: LAB-1 by x'),['LAB-2']);
 assert.deepEqual(claimIds('for id in LAB-1 LAB-2; do ttt claim "$id"; done','Local: LAB-2 → in-progress'),['LAB-2']);
 assert.deepEqual(claimCommands('ttt --json claim LAB-1'),['LAB-1']);
});
test('an actual new user claim survives discarded stdout; an existing claim is not attributed to a later command',()=>{
 const dir=tmp(),root=poolKey(dir).project,store=storeOf(root);store.init({root});store.setBinding({source:'linear',targets:['LAB']});
 const {uid}=store.create('sync',{local:{title:'test',state:'open'},remote:{id:'LAB-3',target:'LAB',source:'linear',cache:{type:'unstarted'}}});
 const before=userClaims(dir);store.transactSteps(uid,'ttt',[x=>claimOp(x,{kind:'user',user:'tester'},{now:Date.now(),who:{user:'tester'},link:()=>undefined})]);
 const after=userClaims(dir);assert.deepEqual(confirmedIds('ttt claim lab-3 | tail','',before,after),['LAB-3']);assert.deepEqual(confirmedIds('ttt claim "$id" | tail','',before,after),['LAB-3']);assert.deepEqual(confirmedIds('ttt claim LAB-3','❌ Not claimed: LAB-3',before,after),[]);assert.deepEqual(confirmedIds('ttt claim LAB-3','',after,after),[]);
});
test('a child claim names the verified parent, not a caller-supplied session',async()=>{
 const root=tmp(),slot=slotOf(root,{HOME:root}),session=join(root,'sessions','child.jsonl'),art=join(root,'sessions','artifacts','parent'),activityFile=join(art,'subagent-activity','kid.json');
 for(const sub of ['subagent-activity','subagent-scripts'])mkdirSync(join(art,sub),{recursive:true});
 writeFileSync(activityFile,'{}');writeFileSync(session,'{}');writeFileSync(join(art,'subagent-scripts','test-kid.sh'),`PI_SUBAGENT_ID='kid' PI_SUBAGENT_SESSION='${session}' PI_SUBAGENT_NAME='test' pi`);
 const holder={deviceId:'box',resolveTeammate:()=>({ok:true,id:'mac',team:'t'}),attendedOf:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),deviceOnline:()=>false,boxPeers:()=>[],sendPool:async()=>{}};
 const link={holder,policyMode:()=> 'unattended',levelOf:()=> 'dispatch',config:()=>({delegate:{device:'mac'}})};
 const hub=startLinkWaits({slot,env:{PI_CODING_AGENT_DIR:root},now:Date.now,log(){},run:async()=>JSON.stringify({result:{panes:[{pane_id:'p',tokens:{sb_role:'main'}}]}}),sessions:async()=>['parent','other'].map(id=>({id,herdrLocation:{paneId:'p'}})) as never,towers:()=>undefined,link:()=>link as never,stops:[],asks:createAsks(slot),tickMs:false});
 const body={op:'box-self',child:'kid',activityFile,session,ticket:'LAB-1'};
 assert.equal((await hub.op(body,'other')).ok,false);const answer=await hub.op(body,'kid');assert.ok(answer.ok,String(answer.error));assert.equal(nightState(root).sent[0]!.message.main,handleOf('box','parent'));
 const second=await hub.op({op:'box-self',device:'mac',ticket:'lab-1'},'other');
 assert.match(String(second.text),/^Stop lab-1: another main of this box has it.*Take the next ticket/);assert.equal(nightState(root).sent.length,1);
});
test('missing trust and failed pickup stop the box and are logged only once each',async()=>{
 const dir=tmp(),messages:string[]=[];
 for(let i=0;i<20;i++)await nightLook(dir,{device:'mac',now:i*min,capable:true,rows,untrusted:i<10?['peer']:[],log:(_,v)=>messages.push(v.message!),pickup:async()=>{throw Error('missing');},tell:async()=>assert.fail('no pickup'),revive:async()=>{}});
 assert.deepEqual(messages,['Missing dispatch trust for box peer','tower-mode missing or failed']);assert.equal(nightState(dir).warning,messages[1]);
});
test('the returning duty hears a claim and its end once even across restarts',async()=>{
 const dir=tmp(),main='a'.repeat(16),q={op:'self' as const,pushId:'b'.repeat(32),item:'p_aaaaaaaaaa',round:1,main,at:1,ticket:'LAB-4'};
 for(const message of [q,{...q,ended:true as const,done:true as const,round:2}])receiveNight(dir,{message,from:'b',fromAttended:false,fromLabel:'test',level:'dispatch',team:'t'},false,true,2);
 const seen:string[]=[];for(let i=0;i<2;i++)for(const r of untoldClaims(dir))await seatReporter(dir)('desk',10,{device:'b',label:'test',at:10,reports:{rows:[],sb:'',points:0,more:0}},undefined,(s,ack)=>{seen.push(s);ack();},r.message);
 assert.equal(seen.length,1);assert.match(seen[0]!,/LAB-4.*ended/);
});

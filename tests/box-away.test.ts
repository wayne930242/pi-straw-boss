import {test} from 'node:test';
import assert from 'node:assert/strict';
import {boxLook} from '../src/server/boxlook.ts';
import {slotOf} from '../src/server/record.ts';
import {writeCap} from '../src/capacity.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {awayFor,advance,resend,ruleText,type AwayFacts} from '../src/pool/night.ts';
import {nightState,receiveNight,sendSelf,nightLook,ownTicket,flushSelf} from '../src/server/boxnight.ts';
import {decodePool,encodePool,type PoolWire} from '../src/link/pool.ts';
const minute=60000;
const base:AwayFacts={capable:true,free:true,missing:5*minute,looks:2};
for(const [title,patch,answer] of [
 ['before five minutes',{missing:299999},'stay'],['five minutes',{},'wake'],['first missed look',{looks:1},'stay'],
 ['old controller',{capable:false},'stay'],['working',{free:false},'stay'],['already woken',{woken:true},'stay'],['freeze',{frozen:true},'stay'],
 ['silent 29 minutes',{missing:0,silent:29*minute},'stay'],['silent 30 minutes',{missing:0,silent:30*minute},'wake'],
 ['vacant 4:59',{missing:0,vacant:299999},'stay'],['vacant 5:00',{missing:0,vacant:300000},'wake'],
 ['dead free main',{dead:true},'stay'],['dead busy main',{dead:true,open:true,free:false},'revive'],['same death',{dead:true,open:true,revived:true},'stay'],
 ['restart with work',{dead:true,open:true,restart:true,missing:0},'revive'],['restart with no work',{dead:true,open:false,restart:true,missing:0},'stay'],
 ['back with a holder',{dead:true,open:true,missing:0},'stay'],['old peer death',{dead:true,open:true,capable:false},'stay'],
] as const)test(title,()=>assert.equal(awayFor({...base,...patch}).kind,answer));
for(const [last,got,now,want] of [[undefined,false,0,true],[0,false,599999,false],[0,false,600000,true],[0,true,600000,false],[0,true,2*86400000,false],[0,false,2*86400000,true]] as const)test(`send ${last} ${got} at ${now}`,()=>assert.equal(resend(last,got,now),want));
test('sleep is not elapsed absence',()=>{assert.equal(advance(120000,0,8*3600000),120000);assert.equal(advance(120000,0,180000),300000);});
const tmp=()=>mkdtempSync(join(tmpdir(),'night-'));
const wire=(m:PoolWire)=>decodePool(encodePool(m));
const head={item:'p_aaaaaaaaaa',pushId:'a'.repeat(32),round:1};
test('only the delegate sets a rule; replacement survives a restart and a late retransmission',()=>{
 const dir=tmp(),put=(at:number,text:string,allowed=true)=>receiveNight(dir,{team:'a',from:'mac',fromLabel:'desk',fromAttended:true,level:'dispatch',message:wire({...head,op:'rule',text,at})},allowed,false,at);
 put(10,'narrow');put(20,'new');put(10,'old');put(30,'intruder',false);assert.equal(nightState(dir).rule?.text,'new');assert.throws(()=>ruleText('界'.repeat(342)));assert.throws(()=>ruleText(' '));
});
for(const got of [false,true])test(`a tracker claim waits for got or ten seconds, got=${got}`,async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const dir=tmp();let started=false;
 const hand=sendSelf(dir,'a','mac','a'.repeat(16),'DEMO-1',1,async(_team,_device,m)=>{
  if(got)receiveNight(dir,{team:'a',from:'mac',fromLabel:'desk',fromAttended:true,level:'dispatch',message:{op:'got',what:'self',pushId:m.pushId,item:m.item,round:1}},true,false,2);
 },true).then(()=>{started=true;});
 if(!got){t.mock.timers.tick(9999);await Promise.resolve();assert.equal(started,false);t.mock.timers.tick(1);}
 await hand;assert.equal(started,true);assert.equal(!!nightState(dir).sent[0]?.got,got);
});
test('two nights, lost receipt, retry through disk, competing ticket at the Mac',async()=>{
 const box=tmp(),mac=tmp();let now=1;const sent:PoolWire[]=[];
 const send=async(_t:string,_d:string,m:PoolWire)=>{sent.push(wire(m));};
 const take=(m:PoolWire)=>receiveNight(mac,{team:'a',from:'box',fromLabel:'lab',fromAttended:false,level:'reply',message:m},false,true,now);
 await sendSelf(box,'a','mac','aaaaaaaaaaaaaaaa','DEMO-4',now,send);const first=sent[0]!;const got=take(first)[0]!;assert.ok(ownTicket(mac,'demo-4'));assert.deepEqual(take(first),[got]);
 now+=599999;await flushSelf(box,now,send);assert.equal(sent.length,1);now++;await flushSelf(box,now,send);assert.deepEqual(sent[1],first);
 receiveNight(box,{team:'a',from:'mac',fromLabel:'desk',fromAttended:true,level:'dispatch',message:wire(got)},true,false,now);now+=2*86400000;await flushSelf(box,now,send);assert.equal(sent.length,2);assert.equal(nightState(mac).received.length,1);
});
test('real minute look: stale versions, capacity, pauses, queue, dialog, work, two nights and a reboot',async()=>{
 const root=tmp(),slot=slotOf(root,{HOME:root}),dir=join(slot.stateDir,'capacity');mkdirSync(dir,{recursive:true});
 const said:string[]=[],revived:string[]=[],handle=handleOf('box','main');let now=Date.now(),capable=false;
 const h={deviceId:'box',resolveTeammate:()=>({ok:true,team:'a'}),lastHeard:()=>0,reportDelegate:()=>true,capsFor:()=>capable?['report.v1']:[],policyOf:()=>({share:'status'})};
 const towers={reportDeaths:()=>[{session:'main',record:{role:'main',workspace:'w'},verdict:{state:'dead'},key:'first'}],reviveReport:async(_:string,id:string)=>{revived.push(id);}};
 let look=boxLook(slot,()=>now);
 const tick=async(budget=1,block='',dead=false)=>{
  const session='main',open=block==='work'?1:0;
  writeCap(dir,{v:1,session,updated:now,doing:[],ready:open?[{points:1}]:[],open,todos:[]});
  writeFileSync(join(dir,'_device.json'),JSON.stringify({v:1,at:now,points:0,budget,load1:0,cores:8,ready:0,open,unattended:true,mains:[{session,name:'m',workspace:'w',points:0,ready:0,open,moved:now,...(block==='quota'&&{paused:{detail:'quota'}}),...(block==='line'&&{line:'busy'})}]}));
  await look(h as never,'mac',dead?[]:[{session,name:'m',workspace:'w',role:'main',state:'idle',paneStatus:block==='dialog'?'blocked':'idle',workers:block==='worker'?['w']:[]}],towers as never,()=>true,async(_,text)=>{said.push(text);return 'delivered';});now+=minute;
 };
 for(let i=0;i<8;i++)await tick();assert.equal(said.length,0);capable=true;
 for(let i=0;i<5;i++)await tick();assert.equal(said.length,0);await tick(0);for(const block of ['quota','line','dialog','worker','work'])await tick(1,block);
 assert.equal(said.length,0);await tick();assert.equal(said.length,1);assert.match(said[0]!,/claim=yes/);now+=2*86400000;await tick();assert.equal(said.length,2);
 look=boxLook(slot,()=>now);await tick(1,'',true);assert.equal(nightState(slot.stateDir).clocks[handle]?.closed,true);assert.deepEqual(revived,[]);
 await tick(1,'work');look=boxLook(slot,()=>now);await tick(1,'',true);await tick(1,'',true);assert.deepEqual(revived,['main']);
});
test('vacancy and silence clocks follow a handover and do not overwrite an existing free spell',async()=>{
 const dir=tmp(),main='a'.repeat(16),said:string[]=[];let now=Date.now();
 const take=(seat:string)=>receiveNight(dir,{team:'a',from:'mac',fromLabel:'desk',fromAttended:true,level:'dispatch',message:wire({...head,op:'got',what:'status',seat,signals:[{main,token:'idle:1'}],lines:['mac']})},true,false,now);
 const tick=async()=>{await nightLook(dir,{device:'mac',now,heard:now,capable:true,rows:[{id:'m',handle:main,free:true,open:false}],tell:async(_,s)=>{said.push(s);return true;},revive:async()=>{assert.fail();}});now+=minute;};
 take('-');for(let i=0;i<5;i++)await tick();assert.equal(said.length,0);take(main);await tick();for(let i=1;i<30;i++){take(main);await tick();}assert.equal(said.length,0);await tick();assert.equal(said.length,1);assert.match(said[0]!,/silent.*mac/);take('b'.repeat(16));for(let i=0;i<35;i++)await tick();assert.equal(said.length,2);
});
test('a free spell survives restart, activity rearms it; a new death is a new revive',async()=>{
 const dir=tmp(),said:string[]=[],revived:string[]=[];let now=1000;
 const look=async(free=true,death?:string)=>{await nightLook(dir,{device:'mac',now,heard:0,capable:true,rows:[{id:'main',handle:'aaaaaaaaaaaaaaaa',free,open:!!death,death}],tell:async(_id,text)=>{said.push(text);return true;},revive:async id=>{revived.push(id);}});now+=minute;};
 for(let i=0;i<10;i++)await look();assert.equal(said.length,1);await look(false);await look();assert.equal(said.length,2);await look(false,'first');await look(false,'first');await look(false,'second');assert.equal(revived.length,2);
});

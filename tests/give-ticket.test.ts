import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPool} from '../src/pool/tool.ts';
import {registerTicketClaims} from '../src/pool/teamwork.ts';
import {readItems,poolKey,storeOf} from '../src/pool/store.ts';
import {ticketTaken} from '../src/pool/tickets.ts';
import {poolList} from '../src/pool/list.ts';
import {pushItem} from '../src/pool/away.ts';
import type {Kit} from '../src/state.ts';
import {changeRules} from '../src/server/ruleops.ts';
const ticket='LAB-93',request={action:'post',device:'lab',to:'alpha',ticket,check:'run the tests'};
import {reverted} from '../src/link/pool.ts';
import {updateItem} from '../src/pool/store.ts';
import {changeTicket,ticketOwner} from '../src/pool/tickets.ts';
import {ticketLook} from '../src/server/ticketwatch.ts';
import {boxRecord} from '../src/seat.ts';
import {claimOp,releaseOp} from '@weihung1017/work-store/rules';
function rig(options:{hit?:boolean;missing?:boolean;fail?:boolean;race?:boolean;lost?:boolean}={}){
 const root=mkdtempSync(join(tmpdir(),'give-')),dir=join(root,'state'),key=poolKey(root).key,events:string[]=[];
 const bus=new Map<string,(data:unknown)=>void>();let call!:(id:string,p:object)=>Promise<{content:{text:string}[]}>;
 const pi={events:{on:(e:string,f:(data:unknown)=>void)=>bus.set(e,f),emit:(e:string,data:unknown)=>bus.get(e)?.(data)},registerTool:(t:{execute:typeof call})=>{call=t.execute;},on(){},getSessionName:()=> 'seat'};
 let session='seat';const kit={pi,guiDir:dir,me:()=>session,role:()=> 'main',s:{saved:{},branch:()=>[]},cfg:{cwd:()=>root,now:()=>1000,env:{}}} as unknown as Kit;
 registerTicketClaims(kit);
 if(!options.missing)bus.set('teamwork:start',q=>{
  events.push('start');const r=q as {out:Promise<unknown>},out:{refuse?:string}={};pi.events.emit('teamwork:claiming',{...r,out});
  if(options.lost){
   r.out=(async()=>{
    if(options.race){const c=(await ticketOwner(dir,key,ticket))!;assert.ok(changeTicket(dir,key,c,{...c,poolStart:undefined,uid:storeOf(root).list().records[0]!.uid}));}
    return {};
   })();return;
  }
  r.out=Promise.resolve(out.refuse?{ok:false,refusal:out.refuse}:{ok:true,seed:{metadata:{ticket},subject:'Run parser',description:'Spec and fixture',anchor:'seed',next:''}});
 });
 createPool(kit,{linked:()=>true,remote:()=>false,duty:()=> 'standing',attended:()=>true,topic:()=>undefined,
  give:async q=>{events.push(String(q.op));return 'ready';},ask:async q=>{events.push(String(q.cmd));return {ok:true,peers:[{device:'other',hit:!!options.hit}]};},
  push:async id=>{events.push('push');if(options.race&&!options.lost){const seen=(await ticketOwner(dir,key,ticket))!;assert.ok(changeTicket(dir,key,seen,{...seen,uid:'p_abcdefghij'}));}await pushItem({stateDir:dir,key,id,target:{device:'lab',label:'lab',team:'team'},now:1000,send:async()=>{if(options.fail){options.fail=false;throw Error('offline');}}});return 'sent';}
 }).addTool();
 return {root,dir,key,events,as:(id:string)=>{session=id;},drop:(item:string)=>call('id',{action:'drop',item}),post:(p:object={})=>call('id',{...request,...p}),taken:()=>ticketTaken(dir,key,ticket),items:()=>readItems(dir,key)};
}
test('repeating after a refusal replaces the open give rather than claiming again',async()=>{
 const w=rig();await w.post();const it=w.items()[0]!;updateItem(w.dir,w.key,it.id,undefined,x=>reverted(x,1100,'box held'));
 await w.post();assert.equal(w.events.filter(e=>e==='start').length,1);assert.deepEqual(w.items().map(x=>x.state).sort(),['dropped','sending']);
 const live=w.items().find(x=>x.away)!;assert.equal(live.task.description,it.task.description);
 updateItem(w.dir,w.key,live.id,undefined,x=>reverted(x,1200,'box held'));assert.match((await w.drop(live.id)).content[0]!.text,/LAB-93.*In Progress/);
});
for(const fail of [true,false])test(`a ticket look adding a uid during a push cannot lose the ${fail?'seed':'release'}`,async()=>{
 const w=rig({race:true,fail});if(fail){await assert.rejects(w.post(),/claimed, not sent/);assert.ok((await ticketOwner(w.dir,w.key,ticket))?.giveSeed);}
 else {await w.post();assert.equal(w.taken(),false);}
});
test('a confirmed give seed survives a missing work-store record',async()=>{
 const w=rig({fail:true});await assert.rejects(w.post(),/claimed, not sent/);
 await ticketLook({stateDir:w.dir,live:()=>new Set(['seat']),log(){}} as never,w.key,w.root,[],2000000,new Map(),()=>undefined);
 assert.ok(w.taken());await w.post();assert.equal(w.events.filter(e=>e==='start').length,1);
});
for(const race of [false,true])test(`an unconfirmed give needs a confirmed user claim, concurrent ticket look: ${race}`,async()=>{
 const w=rig({lost:true,race}),store=storeOf(w.root);store.init({root:w.root});store.setBinding({source:'linear',targets:['LAB']});
 const uid=store.create('sync',{local:{title:'Run parser',body:'Spec and fixture',state:'open'},remote:{id:ticket,target:'LAB',source:'linear',cache:{type:'started'}}}).uid;
 await assert.rejects(w.post(),/unconfirmed/);await assert.rejects(w.post());assert.equal(w.events.filter(e=>e==='start').length,1);
 store.transactSteps(uid,'ttt',[x=>claimOp(x,{kind:'user',user:'fixture'},{now:1100,who:{user:'fixture'},link:()=>undefined})]);
 await w.post();assert.equal(w.events.filter(e=>e==='start').length,1);assert.equal(w.items().find(i=>i.away)?.task.subject,'Run parser');assert.match(w.items().find(i=>i.away)!.away!.give!.brief,/Spec and fixture/);assert.ok(!w.taken());
});
test('a recovered give with only a tracker title tells the recipient where to read the ticket',async()=>{
 const w=rig({lost:true}),store=storeOf(w.root);store.init({root:w.root});store.setBinding({source:'linear',targets:['LAB']});
 await assert.rejects(w.post(),/unconfirmed/);
 const uid=store.create('sync',{local:{title:'Run parser',state:'open'},remote:{id:ticket,target:'LAB',source:'linear',cache:{type:'started'}}}).uid;
 store.transactSteps(uid,'ttt',[x=>claimOp(x,{kind:'user',user:'fixture'},{now:1100,who:{user:'fixture'},link:()=>undefined})]);
 await w.post();const it=w.items().find(i=>i.away)!;assert.equal(it.task.subject,'Run parser');
 assert.match(it.away!.give!.brief,/Read LAB-93 first[\s\S]*already claimed/i);assert.equal(w.events.filter(e=>e==='start').length,1);
});
test('a replacement duty gets the unsent seed even while the old main lives',async()=>{
 const w=rig({fail:true});await assert.rejects(w.post(),/claimed, not sent/);const lock=boxRecord(w.dir).lock('next');assert.ok(lock.ok);
 try{await ticketLook({stateDir:w.dir,live:()=>new Set(['seat','next']),log(){}} as never,w.key,w.root,[],26*3600000,new Map(),()=>undefined);
 const c=await ticketOwner(w.dir,w.key,ticket);assert.equal(c?.session,'next');assert.equal(c?.giveSeed?.description,'Spec and fixture');
 w.as('next');await w.post();assert.equal(w.events.filter(e=>e==='start').length,1);assert.ok(!w.taken());
 assert.match(w.items().find(i=>i.away)!.away!.give!.brief,/Spec and fixture/);}finally{lock.release();}
});
test('a ticket closed while the seat is gone cannot pass a stale seed to its replacement',async()=>{
 const w=rig({fail:true}),store=storeOf(w.root);store.init({root:w.root});store.setBinding({source:'linear',targets:['LAB']});
 const uid=store.create('sync',{local:{title:'Done',state:'open'},remote:{id:ticket,target:'LAB',source:'linear',cache:{type:'started'}}}).uid;
 await assert.rejects(w.post(),/claimed, not sent/);
 store.transactSteps(uid,'ttt',[x=>claimOp(x,{kind:'user',user:'fixture'},{now:1100,who:{user:'fixture'},link:()=>undefined})]);
 store.transactSteps(uid,'sync',[x=>releaseOp(x,{outcome:'done',now:1200,why:'closed'})]);
 const lock=boxRecord(w.dir).lock('next');assert.ok(lock.ok);
 try{await ticketLook({stateDir:w.dir,live:()=>new Set(['next']),log(){}} as never,w.key,w.root,[],1300,new Map(),()=>undefined);assert.ok(!w.taken());}
 finally{lock.release();}
});
for(const next of [true,false])test(`a gone seat's seed ${next?'moves to the replacement duty':'is reported once after a day'}`,async()=>{
 const w=rig({fail:true});await assert.rejects(w.post(),/claimed, not sent/);const told:string[]=[];
 const lock=next?boxRecord(w.dir).lock('next'):undefined;
 const look=(hours:number)=>ticketLook({stateDir:w.dir,live:()=>new Set(['next']),log(){},tellTower:async(_:string,text:string)=>{told.push(text);return true;}} as never,w.key,w.root,[],1000+hours*3600000,new Map(),()=>undefined);
 try{await look(1);assert.deepEqual(told,[]);await look(24);await look(25);
 if(next){assert.equal((await ticketOwner(w.dir,w.key,ticket))?.session,'next');assert.deepEqual(told,[]);}else{assert.equal(told.length,1);assert.match(told[0]!,/LAB-93/);assert.ok(!w.taken());}}
 finally{if(lock?.ok)lock.release();}
});
test('a peer hit stops the give before the tracker and frees the reservation',async()=>{
 const w=rig({hit:true});await assert.rejects(w.post(),/owner on other/);assert.deepEqual(w.events,['give-check','owner-point']);assert.equal(w.taken(),false);
});
test('a ticket give needs pi-team-work',async()=>{
 const w=rig({missing:true});await assert.rejects(w.post(),/pi-team-work/);assert.equal(w.taken(),false);assert.equal(w.items().length,0);
});
test('a failed push retries with one tracker claim, one give and no seat claim after dispatch',async()=>{
 const w=rig({fail:true});await assert.rejects(w.post(),/LAB-93 is claimed, not sent: offline.*Repeat/);assert.ok(w.taken());
 await w.post();assert.equal(w.taken(),false);assert.equal(w.events.filter(e=>e==='start').length,1);assert.equal(w.items().length,1);
 const it=w.items()[0]!;assert.equal(it.task.subject,'Run parser');assert.equal(it.task.anchor,request.check);assert.equal(it.away?.give?.brief,it.task.description);assert.match(it.task.description!,/Spec and fixture.*\nAlready claimed for you; do not call team_work start/);
 await assert.rejects(w.post(),/already/);assert.equal(w.items().length,1);
});
test('an explicit brief and title still claim first and the worker does not claim again',async()=>{
 const w=rig();await w.post({what:'Short',brief:'Do this'});assert.deepEqual(w.events.slice(0,3),['give-check','owner-point','start']);assert.match(w.items()[0]!.task.description!,/^Do this\nAlready claimed/);assert.equal(w.taken(),false);
});
test('the list uses the tracker priority without local metadata',async()=>{
 const w=rig();await w.post({ticket:undefined,what:'Short',brief:'Do this'});
 storeOf(w.root).create('sync',{local:{title:'source',state:'open'},remote:{source:'linear',target:'LAB',id:ticket,cache:{type:'unstarted',priority:2}}});
 assert.equal(poolList(w.dir,1000,true).items.find(x=>x.what==='source')?.priority,'high');
});

const stopWork=(dir:string)=>changeRules(dir,f=>void f.rules.push({id:'R1',rev:1,kind:'rule',effect:'stop',quote:'先不派工',means:'先不派工',acts:['work.start'],scope:{},since:1,end:{},said:{via:'typed',at:1,session:'s'},by:{session:'s',name:'s'}}));
test('a rule of the boss against starting work stops a give before it claims or posts anything',async()=>{
 const w=rig();stopWork(w.dir);await assert.rejects(w.post(),/R1 「先不派工」/);assert.deepEqual([w.events.filter(e=>e!=='give-check'),w.items(),w.taken()],[[],[],false]);
});

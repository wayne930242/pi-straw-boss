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
const ticket='LAB-93',request={action:'post',device:'lab',to:'alpha',ticket,check:'run the tests'};
function rig(options:{hit?:boolean;missing?:boolean;fail?:boolean}={}){
 const root=mkdtempSync(join(tmpdir(),'give-')),dir=join(root,'state'),key=poolKey(root).key,events:string[]=[];
 const bus=new Map<string,(data:unknown)=>void>();let call!:(id:string,p:object)=>Promise<{content:{text:string}[]}>;
 const pi={events:{on:(e:string,f:(data:unknown)=>void)=>bus.set(e,f),emit:(e:string,data:unknown)=>bus.get(e)?.(data)},registerTool:(t:{execute:typeof call})=>{call=t.execute;},on(){},getSessionName:()=> 'seat'};
 const kit={pi,guiDir:dir,me:()=> 'seat',role:()=> 'main',s:{saved:{},branch:()=>[]},cfg:{cwd:()=>root,now:()=>1000}} as unknown as Kit;
 registerTicketClaims(kit);
 if(!options.missing)bus.set('teamwork:start',q=>{
  events.push('start');const r=q as {out:Promise<unknown>},out:{refuse?:string}={};pi.events.emit('teamwork:claiming',{...r,out});
  r.out=Promise.resolve(out.refuse?{ok:false,refusal:out.refuse}:{ok:true,seed:{metadata:{ticket},subject:'Run parser',description:'Spec and fixture',anchor:'seed',next:''}});
 });
 createPool(kit,{linked:()=>true,remote:()=>false,duty:()=> 'standing',attended:()=>true,topic:()=>undefined,
  give:async q=>{events.push(String(q.op));return 'ready';},ask:async q=>{events.push(String(q.cmd));return {ok:true,peers:[{device:'other',hit:!!options.hit}]};},
  push:async id=>{events.push('push');await pushItem({stateDir:dir,key,id,target:{device:'lab',label:'lab',team:'team'},now:1000,send:async()=>{if(options.fail){options.fail=false;throw Error('offline');}}});return 'sent';}
 }).addTool();
 return {root,dir,events,post:(p:object={})=>call('id',{...request,...p}),taken:()=>ticketTaken(dir,key,ticket),items:()=>readItems(dir,key)};
}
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

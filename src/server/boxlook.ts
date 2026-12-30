import {execFile} from 'node:child_process';
import {uptime} from 'node:os';
import {startRefusal} from '../pool/night.ts';
import {heldHere} from '../hold.ts';
import {saveReportMarks} from './boxnotice.ts';
import {handedOver,lineageHead} from '../pool/lineage.ts';
import {closeoutOf} from '../closeout.ts';
import {readTopic,topicsDir} from '../topic.ts';
import {join} from 'node:path';
import {readCaps,readDevice,type MainFacts} from '../capacity.ts';
import type {LinkHolder} from '../link/holder.ts';
import {devicePool} from '../pool/store.ts';
import {handleOf} from './unitstop.ts';
import {isOpen,readWaits} from './linkwaits.ts';
import {waitFolders} from './boxwaits.ts';
import type {Slot} from './record.ts';
import type {Towers} from './towertypes.ts';
import {flushSelf,nightLook,nightState,type NightRow} from './boxnight.ts';

/** Called after the capacity and give look; never infer idle from a missing cap. */
export function pickupResult(out:string,failed:boolean){
 const m=/^mode=(run|pause|unknown) claim=(yes|no) read=\S+ board=".*"\s*$/.exec(out);
 if(m?.[1]==='pause'&&m[2]==='no')return false; // tower-mode exits 1 for a normal pause.
 if(!m||m[2]==='no'||failed||/ read=(error|file) /.test(out))throw Error('tower-mode missing or failed');
 return m[1]!=='pause';
}
export const pickupOn=()=>new Promise<boolean>((resolve,reject)=>execFile('tower-mode',[],{timeout:10000,maxBuffer:4096},(err,out)=>{
 try{resolve(pickupResult(out,!!err));}catch(e){reject(e);}
}));
export function boxLook(slot:Slot,now:()=>number,pickup?:()=>Promise<boolean>,log?:(event:string,facts:Record<string,string>)=>void){
 const dir=slot.stateDir,cap=join(dir,'capacity');
 const saved=nightState(dir),boot=now()-uptime()*1000;
 const prior=new Set(Object.keys(saved.clocks));let startup=true;
 // Death confirmation can take longer than this server instance lives.
 if((saved.last??Infinity)<boot&&Object.values(saved.clocks).some(c=>c.work&&!c.restart)){
  for(const c of Object.values(saved.clocks))if(c.work)c.restart=true;
  saveReportMarks(cap,{night:saved});
 }
 return async(h:LinkHolder|undefined,device:string|undefined,facts:MainFacts[],towers:Towers|undefined,allowed:(id:string,opened?:string)=>boolean,tell:(id:string,text:string)=>Promise<unknown>)=>{
  if(!h?.deviceId||!device)return;
  const t=h.resolveTeammate(device);
  if(!t.ok||!h.reportDelegate(t.team,device)||!h.capsFor(t.team,device,true).includes('report.v1')||h.policyOf(t.team)?.share!=='status')return;
  const at=now(),box=h.deviceId,dev=readDevice(cap,at),caps=readCaps(cap,at,true),items=devicePool(dir)??[],rows:NightRow[]=[];
  const questions=waitFolders(slot).flatMap(ws=>{
   const entries=readWaits(slot,ws).entries.filter(w=>w.device===device&&w.team===t.team);
   return entries.filter(w=>w.report&&w.dir==='out').map(w=>({...w,noted:Math.max(w.noted??0,...entries.filter(n=>n.dir==='in'&&n.re===w.n).map(n=>n.since))||undefined}));
  });
  const work=(id:string)=>items.filter(it=>it.from?.device===device&&it.from.give&&it.claim?.by===id&&it.state==='claimed'&&!it.from.finished);
  const outstanding=nightState(dir).sent;
  const open=(id:string)=>work(id).length>0||outstanding.some(r=>r.message.main===handleOf(box,id)&&!r.message.ended)||questions.some(w=>w.raiser?.id===id&&isOpen(w));
  for(const f of facts){
   if(f.role!=='main'||f.duty==='worker'||!allowed(f.session,f.openedFor))continue;
   const id=f.session,handle=handleOf(box,id),c=caps.find(x=>x.session===id),r=dev?.mains.find(x=>x.session===id);
   prior.delete(handle);
   if(!dev||!c||!r)continue;
   const own=c.tickets?.filter(x=>x.status==='pending'||x.status==='in_progress').map(x=>x.id)??[];
   const waiting=(c.todos??[]).filter(x=>x.blocked||(x.until??0)>at);
   const active=(j:{todo?:number;uid?:string;until?:number})=>(j.until??0)<=at&&!waiting.some(x=>x.id===j.todo||!!j.uid&&j.uid===x.uid);
   const job=!!(c.tickets?.some(x=>['pending','in_progress'].includes(x.status)&&!waiting.some(w=>w.id===x.todo))||work(id).some(it=>!it.claim?.imported||!waiting.some(x=>x.uid===it.claim?.uid)));
   const busy=!!(job||f.workers.length||c.doing.some(active)||c.ready.some(active)||c.open>waiting.length);
   const queued=items.some(it=>it.state==='open'&&it.from?.give&&(!it.from.give.line||it.from.granted)&&(it.from.switching?.id===id||it.from.give.to===id||it.from.give.to===f.name||handle.startsWith(it.from.give.to)));
   const free=!busy&&!queued&&!startRefusal({now:at,paused:!!(r.paused||c.pause)})&&!r.line&&!f.places?.length&&!f.commanding&&!['blocked','working'].includes(f.paneStatus??'')&&f.state==='idle'&&(dev.budget===undefined||dev.points+1<=dev.budget);
   const contact=Math.max(0,...items.filter(it=>it.from?.device===device&&it.from.give&&(it.claim?.by===id||it.from.recipient===id)).map(it=>Math.max(it.claim?.at??0,it.from?.reported??0)),...questions.filter(w=>w.raiser?.id===id&&(!isOpen(w)||w.noted)).map(w=>w.noted??w.at));
   const topic=readTopic(topicsDir(dir),id);
   const exclude=!!(handedOver(dir,id)||f.duty&&f.duty!=='coordinator'||r.standing||topic?.narrowed||topic?.by==='tower'&&topic.why!=='opened by the tower');
   // Count only todos not accounted for by a give or ticket that can subsequently be returned.
   const assigned=new Set(work(id).map(it=>it.claim?.uid));
   const controlled=new Set(c.todos?.filter(t=>t.uid&&assigned.has(t.uid)).map(t=>t.id));
   for(const t of c.tickets??[])if(own.includes(t.id)&&outstanding.some(r=>!r.message.ended&&r.message.main===handle&&r.message.ticket===t.id))controlled.add(t.todo);
   rows.push({id,name:f.name,handle,free,exclude,frozen:!!heldHere(dir,at),rest:r.moved??f.worked??f.fileMtime,job,localWork:c.open>controlled.size,open:c.open>0||open(id),own,completed:c.tickets?.filter(x=>x.status==='completed').map(x=>x.id),contact});
  }
  const deaths=towers?.reportDeaths?.()??[];
  const stillOpen=(id:string,local:boolean)=>{
   if(!allowed(id)||facts.some(f=>f.session===id)||!local&&!open(id))return false;
   const out=closeoutOf(dir,id)?.record;
   return out?.step!=='closed'||out.taken?.how==='reopen';
  };
  for(const d of deaths){
   if(d.record.role!=='main'||d.kind==='worker'||!['dead','stale'].includes(d.verdict.state)||!allowed(d.session,d.openedBy?.startsWith('link:')?d.openedBy.slice(5):undefined))continue;
   const id=d.session,handle=handleOf(box,id),clock=nightState(dir).clocks[handle];
   if((!clock&&!open(id))||facts.some(f=>f.session===id))continue;
   rows.push({id,name:d.name,handle,free:false,working:false,open:stillOpen(id,!!(clock?.localWork??clock?.work)),death:d.key??`stale:${id}`,stale:d.verdict.state==='stale',restart:prior.has(handle)&&(!clock?.work&&!open(id)||(saved.last??Infinity)<boot)});
  }
  const peers=h.boxPeers?.(t.team)??[],roster=h.boxRoster?.(t.team)??peers;
  const missing=roster.filter(p=>!h.dispatchPeer?.(p)&&!peers.includes(p));
  await nightLook(dir,{device,now:at,pickup,startup,log,stillOpen,untrusted:missing,offset:roster.filter(p=>p<box).length,room:dev?(dev.budget??Infinity)-dev.points:0,present:id=>facts.some(f=>f.session===id)||deaths.some(d=>d.session===id&&d.verdict.state==='restoring'),successor:id=>lineageHead(dir,id),heard:h.lastHeard(t.team,device),capable:true,rows,tell:async(id,text)=>['delivered','queued'].includes(String(await tell(id,text))),revive:async id=>{
   const d=deaths.find(x=>x.session===id);if(!d?.key||!towers?.reviveReport||!h.reportDelegate(t.team,device))throw Error('report opener unavailable');
   await towers.reviveReport(d.record.workspace,id,device,d.key);
  }});
  startup=false;
  await flushSelf(dir,at,(team,to,m)=>team===t.team&&(to===device||peers.includes(to))?h.sendPool(team,to,m):Promise.reject(Error('delegate changed')));
 };
}

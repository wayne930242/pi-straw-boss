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
export function boxLook(slot:Slot,now:()=>number){
 const dir=slot.stateDir,cap=join(dir,'capacity');
 const prior=new Set(Object.keys(nightState(dir).clocks));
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
   if(!dev||!c||!r||r.stale)continue;
   const own=c.tickets?.filter(x=>x.status==='pending'||x.status==='in_progress').map(x=>x.id)??[];
   const busy=!!(own.length||f.workers.length||c.doing.length||c.ready.length||c.open>(c.todos??[]).filter(t=>t.on).length||work(id).some(it=>!it.claim?.imported||!c.todos?.some(x=>x.uid===it.claim?.uid&&x.on)));
   const queued=items.some(it=>it.state==='open'&&it.from?.give&&(it.from.give.to===id||it.from.give.to===f.name||handle.startsWith(it.from.give.to)));
   const free=!busy&&!queued&&!r.paused&&!c.pause&&!r.line&&!f.places?.length&&!f.commanding&&!['blocked','working'].includes(f.paneStatus??'')&&f.state==='idle'&&(dev.budget===undefined||dev.points+1<=dev.budget);
   const contact=Math.max(0,...items.filter(it=>it.from?.device===device&&it.from.give&&(it.claim?.by===id||it.from.recipient===id)).map(it=>Math.max(it.claim?.at??0,it.from?.reported??0)),...questions.filter(w=>w.raiser?.id===id&&(!isOpen(w)||w.noted)).map(w=>w.noted??w.at));
   rows.push({id,name:f.name,handle,free,working:busy,open:c.open>0||open(id),own,contact});
  }
  const deaths=towers?.reportDeaths?.()??[];
  for(const d of deaths){
   if(d.record.role!=='main'||d.kind==='worker'||d.verdict.state!=='dead'||!d.key||!allowed(d.session,d.openedBy?.startsWith('link:')?d.openedBy.slice(5):undefined))continue;
   const id=d.session,handle=handleOf(box,id),clock=nightState(dir).clocks[handle];
   if((!clock&&!open(id))||facts.some(f=>f.session===id))continue;
   rows.push({id,handle,free:false,working:false,open:!!clock?.work||open(id),death:d.key,restart:prior.has(handle)});
  }
  await nightLook(dir,{device,now:at,heard:h.lastHeard(t.team,device),capable:true,rows,tell:async(id,text)=>['delivered','queued'].includes(String(await tell(id,text))),revive:async id=>{
   const d=deaths.find(x=>x.session===id);if(!d?.key||!towers?.reviveReport||!h.reportDelegate(t.team,device))return;
   await towers.reviveReport(d.record.workspace,id,device,d.key);
  }});
  await flushSelf(dir,at,(team,to,m)=>team===t.team&&to===device?h.sendPool(team,to,m):Promise.reject(Error('delegate changed')));
 };
}

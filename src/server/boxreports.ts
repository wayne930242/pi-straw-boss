import {drainUntil} from '../boxstart.ts';
import {readRuns} from '../jobs/ledger.ts';
import {isJobClaim,isScript} from '../pool/rule.ts';
import {join} from 'node:path';
import {readCaps,readDevice,type MainFacts} from '../capacity.ts';
import {reason,reportIdle,type Reports,type ReportRow} from '../link/reports.ts';
import type {Session} from '../herdr.ts';
import {nightState} from './boxnight.ts';
import {handleOf} from './unitstop.ts';
import {waitFolders} from './boxwaits.ts';
import {readWaits,isOpen} from './linkwaits.ts';
import type {Slot} from './record.ts';
import {readReportMarks,saveReportMarks} from './boxnotice.ts';
import {devicePool,findItem,updateItem} from '../pool/store.ts';

/** Only a row actually sent to this delegate permits the main to leave named watches behind. */
export function postedSwitchNotices(dir:string,box:string,device:string,reports:Reports){
 const sent=reports.rows.filter(r=>r.stop?.startsWith('switch notice: '));if(!sent.length)return;
 for(const item of devicePool(dir)??[]){
  const pin=item.from?.switching;
  if(!pin||item.state!=='open'||item.from?.device!==device||!sent.some(r=>r.handle===handleOf(box,pin.id)&&r.stop===pin.why))continue;
  const rec=findItem(dir,item.id);if(!rec)continue;
  updateItem(dir,rec.key,item.id,undefined,x=>x.from?.pushId===item.from?.pushId&&x.from?.switching?.why===pin.why?{...x,from:{...x.from,switching:{...x.from.switching,announced:pin.why}}}:undefined);
 }
}

/** The same sampling pass feeds the box board and the idle threshold. No separate watch. */
export function boxSampler(slot:Slot,version:string,now:()=>number,stops:ReadonlyMap<string,string>=new Map(),piOf?:(session:string)=>string|undefined,towerRuns:()=>number=()=>0){
 const folder=join(slot.stateDir,'capacity'),marks=readReportMarks(folder);
 const idle=new Map<string,number>(marks.idle), told=new Map<string,number>(marks.told), ages=new Map<string,number>(marks.ages);
 let room:number|undefined=marks.room;
 return async (box:string,device:string,facts:readonly MainFacts[],sessions:Session[],allowed:(f:MainFacts)=>boolean,tell:(id:string,text:string)=>Promise<unknown>,monitors:ReadonlySet<string>):Promise<Reports|undefined>=>{
 const dir=join(slot.stateDir,'capacity'),at=now(),dev=readDevice(dir,at);if(!dev)return;
 const caps=readCaps(dir,at,true), rows:ReportRow[]=[], pool=devicePool(slot.stateDir)??[];
 const drain=drainUntil(slot.stateDir,at);
 const jobs=readRuns(slot.stateDir).filter(r=>r.state==='running'||r.state==='queued').length+pool.filter(i=>i.state==='claimed'&&i.claim&&isScript(i.claim.by)&&!isJobClaim(i.claim.by)).length;
 // The sender's clock orders requests. Only the local receipt can date the first fresh sample.
 const request=nightState(slot.stateDir).drain;
 const stale=!!drain&&dev.at<=(request?.received??request?.at??0);
 const idleOpen=dev.mains.filter(m=>m.open&&facts.some(f=>f.session===m.session&&f.state==='idle'&&!f.workers.length)).length;
 const busy=stale||jobs>0||towerRuns()>0||dev.points>0||monitors.size>0||dev.mains.some(m=>m.line)||facts.some(f=>f.state!=='idle'||f.workers.length||f.places?.length||f.commanding||f.background||['working','blocked'].includes(f.paneStatus??''))||pool.some(i=>i.state==='claimed'&&!i.from?.finished);
 const current=new Set<string>(),listed=new Set<string>();
 const retained=new Set([...sessions.map(s=>s.id),...caps.map(c=>c.session)]);
 room=dev.points<(dev.budget??1)?room??at:undefined;
 for(const f of facts){
 if(f.role!=='main'||f.duty==='worker'||!allowed(f))continue;
 const s=sessions.find(x=>x.id===f.session);
 if(!s)continue;
 const r=dev.mains.find(x=>x.session===f.session), c=caps.find(x=>x.session===f.session);
 const why=r&&c?reason(f,r,c,at,monitors.has(s.herdrLocation?.paneId??'')):'unknown',moved=r?.moved??f.worked??f.fileMtime??at;
 const since=Math.max(moved,idle.get(s.id)??moved);
 if(['none','wake','watch','wait','stopped'].includes(why)&&!f.workers.length&&!r?.line&&!r?.paused)idle.set(s.id,since);else if(why!=='turn'||told.get(s.id)!==since)idle.set(s.id,at);
 const resting=!r?.paused&&reportIdle(why,since,at,f.workers.length,!!r?.line);
 if(!drain&&resting&&told.get(s.id)!==since){const result=await tell(s.id,`capacity idle · No progress for ${Math.floor((at-since)/60000)} min (${why}). Check ready work and outstanding questions. Your duty has the same report.`);if(result==='delivered'||result==='queued')told.set(s.id,since);}
 if(c)listed.add(s.id);
 const todos=(c?.todos??[]).map(t=>{const k=`${s.id}:${t.uid??t.id}:${t.subject}`,first=ages.get(k)??c!.updated;current.add(k);ages.set(k,first);return {id:t.id,subject:t.subject,at:first,on:t.on};}).sort((a,b)=>a.at-b.at);
 const lastGive=Math.max(0,...pool.filter(it=>it.from?.device===device&&it.from.give).flatMap(it=>[...(it.claim?.by===s.id?[it.claim.at]:[]),...it.history.filter(h=>h.what==='claimed'&&h.by===s.id).map(h=>h.at)]));
 const switching=pool.find(i=>i.state==='open'&&i.from?.switching?.id===s.id)?.from?.switching;
 rows.push({stop:switching?.why??stops.get(s.id),handle:handleOf(box,s.id),name:f.name,why,workers:f.workers.length,ready:r?.ready??0,moved,...(resting&&{idle:since}),lastGive:lastGive||undefined,model:s.model,pi:piOf?.(s.id),started:s.startedAt,line:r?.line,doing:todos.find(t=>t.id===c?.doing[0]?.todo)?.subject,todos,old:todos.filter(t=>at-t.at>=7*86400000).length});
 }
 for(const marks of [idle,told])for(const session of marks.keys())if(!retained.has(session))marks.delete(session);
 for(const k of ages.keys()){
  const session=k.slice(0,k.indexOf(':'));
  if(!retained.has(session)||(listed.has(session)&&!current.has(k)))ages.delete(k);
 }
 saveReportMarks(folder,{idle:[...idle],told:[...told],ages:[...ages],room});
 const absent=waitFolders(slot).flatMap(ws=>readWaits(slot,ws).entries.filter(w=>w.report&&w.device===device&&w.raiser&&!sessions.some(s=>s.id===w.raiser!.id)));
 const missing=absent.filter(isOpen).map(w=>w.handle!).filter(Boolean),undelivered=absent.filter(w=>w.pendingLine&&!isOpen(w)).map(w=>w.handle!).filter(Boolean);
 rows.sort((a,b)=>Number(!!b.idle)-Number(!!a.idle));
 const closed=Object.entries(nightState(slot.stateDir).clocks).filter(([,c])=>c.closed||c.failed).map(([h,c])=>`${h} ${(c.name??'').slice(0,40)}${c.failed?' (open work needs manual revival)':''}`).slice(0,40);
 const warning=nightState(slot.stateDir).warning?.slice(0,180);
 const report:Reports={jobs,drain,empty:!busy,...(idleOpen&&{idleOpen}),...(warning&&{warning}),...(closed.length&&{closed}),sb:version,points:dev.points,budget:dev.budget,room,rows:rows.slice(0,20),more:Math.max(0,rows.length-20),missing,undelivered};
 while(report.rows.length&&Buffer.byteLength(JSON.stringify(report))>48000){const longest=report.rows.reduce((a,b)=>a.todos.length>b.todos.length?a:b);if(!longest.todos.pop())break;}
 return report;
 };
}

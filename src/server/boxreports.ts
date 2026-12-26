import {join} from 'node:path';
import {readCaps,readDevice,type MainFacts} from '../capacity.ts';
import {reason,reportIdle,type Reports,type ReportRow} from '../link/reports.ts';
import type {Session} from '../herdr.ts';
import {handleOf} from './unitstop.ts';
import {waitFolders} from './boxwaits.ts';
import {readWaits,isOpen} from './linkwaits.ts';
import type {Slot} from './record.ts';
import {devicePool} from '../pool/store.ts';

/** The same sampling pass feeds the box board and the idle threshold. No separate watch. */
export function boxSampler(slot:Slot,version:string,now:()=>number){
 const idle=new Map<string,number>(), told=new Map<string,number>(), ages=new Map<string,number>();
 let room:number|undefined;
 return async (box:string,device:string,facts:readonly MainFacts[],sessions:Session[],allowed:(f:MainFacts)=>boolean,tell:(id:string,text:string)=>Promise<unknown>,monitors:ReadonlySet<string>):Promise<Reports|undefined>=>{
 const dir=join(slot.stateDir,'capacity'),at=now(),dev=readDevice(dir,at);if(!dev)return;
 const caps=readCaps(dir,at,true), rows:ReportRow[]=[], pool=devicePool(slot.stateDir)??[];
 room=dev.points<(dev.budget??1)?room??at:undefined;
 for(const f of facts){
 if(f.role!=='main'||f.duty==='worker'||!allowed(f))continue;
 const s=sessions.find(x=>x.id===f.session) as (Session & {model?:string|{id:string};piVersion?:string;startedAt?:number})|undefined;
 if(!s)continue;
 const r=dev.mains.find(x=>x.session===f.session), c=caps.find(x=>x.session===f.session);
 const why=r&&c?reason(f,r,c,at,monitors.has(s.herdrLocation?.paneId??'')):'unknown',moved=r?.moved??f.worked??f.fileMtime??at;
 const since=Math.max(moved,idle.get(s.id)??moved);
 if(['none','wake','watch','wait','stopped'].includes(why)&&!f.workers.length&&!r?.line&&!r?.paused)idle.set(s.id,since);else idle.set(s.id,at);
 const resting=!r?.paused&&reportIdle(why,since,at,f.workers.length,!!r?.line);
 if(resting&&told.get(s.id)!==since){const result=await tell(s.id,`No progress for ${Math.floor((at-since)/60000)} min (${why}). Check ready work and outstanding questions. Your duty has the same report.`);if(result==='delivered'||result==='queued')told.set(s.id,since);}
 const todos=(c?.todos??[]).map(t=>{const k=`${s.id}:${t.uid??t.id}:${t.subject}`,first=ages.get(k)??c!.updated;ages.set(k,first);return {id:t.id,subject:t.subject,at:first,on:t.on};}).sort((a,b)=>a.at-b.at);
 const lastGive=Math.max(0,...pool.filter(it=>it.from?.device===device&&it.claim?.by===s.id).map(it=>it.posted.at));
 rows.push({handle:handleOf(box,s.id),name:f.name,why,workers:f.workers.length,ready:r?.ready??0,moved,...(resting&&{idle:since}),lastGive:lastGive||undefined,model:typeof s.model==='string'?s.model:s.model?.id,pi:s.piVersion,started:s.startedAt,line:r?.line,doing:todos.find(t=>t.id===c?.doing[0]?.todo)?.subject,todos,old:todos.filter(t=>at-t.at>=7*86400000).length});
 }
 const absent=waitFolders(slot).flatMap(ws=>readWaits(slot,ws).entries.filter(w=>w.report&&w.device===device&&w.raiser&&!sessions.some(s=>s.id===w.raiser!.id)));
 const missing=absent.filter(isOpen).map(w=>w.handle!).filter(Boolean),undelivered=absent.filter(w=>w.pendingLine&&!isOpen(w)).map(w=>w.handle!).filter(Boolean);
 rows.sort((a,b)=>Number(!!b.idle)-Number(!!a.idle));
 const report:Reports={sb:version,points:dev.points,budget:dev.budget,room,rows:rows.slice(0,20),more:Math.max(0,rows.length-20),missing,undelivered};
 while(report.rows.length&&Buffer.byteLength(JSON.stringify(report))>48000){const longest=report.rows.reduce((a,b)=>a.todos.length>b.todos.length?a:b);if(!longest.todos.pop())break;}
 return report;
 };
}

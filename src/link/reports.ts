import { restOf } from '../rest.ts';
import type { MainRow, MainFacts, MainCap } from '../capacity.ts';

export interface ReportRow {
 handle:string; name:string; why:string; workers:number; ready:number; moved:number; idle?:number; lastGive?:number;
 stop?:string; model?:string; pi?:string; started?:number; doing?:string; line?:string; old?:number;
 todos:{id:number;subject:string;at:number;on?:string}[];
}
export interface Reports {rows:ReportRow[]; more:number; sb:string; points:number; budget?:number; room?:number; missing?:string[]; undelivered?:string[]}
const minute=60000;
export const reportIdle=(why:string,since:number,now:number,workers:number,line:boolean)=>!workers&&!line&&now-since>=(why==='watch'?60:20)*minute&&['none','wait','stopped','wake','watch'].includes(why);
export function reason(f:MainFacts,r:MainRow,c:MainCap,now:number,monitor=false){
 if(r.line||f.places?.length)return 'line';
 const rest=restOf({turn:f.paneStatus==='working'||f.state==='thinking'||f.state.startsWith('tool:'),end:r.moved??f.worked,monitor,loops:{n:Number(!!f.background),...(f.background&&!monitor&&{at:now})},watches:f.watches??[],places:[],kids:f.workers.map(w=>({who:w})),todo:{open:c.open,free:c.ready.length},paused:r.paused?.until},now);
 return typeof rest==='string'?rest:rest?.why??'unknown';
}
const safe=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ');
const clip=(s:string,n:number)=>{let out='';for(const c of safe(s)){if(Buffer.byteLength(out+c)>n)break;out+=c;}return out;};
export function reportList(label:string,p:Reports,now:number,main?:string){
 const age=(at:number)=>`${Math.max(0,Math.floor((now-at)/minute))}m`;
 const rows=p.rows.filter(r=>!main||r.handle.startsWith(main)||r.name===main);
 if(main){if(rows.length!==1)throw Error('Name one report by a unique handle');const r=rows[0]!;return JSON.stringify({...r,sb:p.sb,todos:[...r.todos].sort((a,b)=>a.at-b.at).map(t=>({...t,age:age(t.at)}))});}
 const header=`${label} · sb ${p.sb} · ${p.points}/${p.budget??'?'} pts · room ${p.room?age(p.room):'none'} · ${rows.filter(r=>r.idle).length} idle · +${p.more} more`;
 return [clip(header,180),...rows.sort((a,b)=>Number(!!b.idle)-Number(!!a.idle)).map(r=>{
 const old=r.old??r.todos.filter(t=>now-t.at>=7*86400000).length;
 return clip(`${r.handle} ${clip(r.name,32)} ${r.idle?'idle '+age(r.idle)+' ':''}${r.stop??r.why} ${r.ready} ready ${old} old · ${r.workers} workers · moved ${age(r.moved)} · give ${r.lastGive?age(r.lastGive):'-'} ${r.line??r.doing??''}`,190);
 })].join('\n');
}
/** Untrusted unit data. Only display it after checking every field used by the receiver. */
export function parseReports(text:string):Reports {
 const p=JSON.parse(text) as Reports;
 if(!p||!Array.isArray(p.rows)||p.rows.length>20||typeof p.sb!=='string'||![p.more,p.points,p.budget??0,p.room??0].every(Number.isFinite)||[p.missing,p.undelivered].some(a=>a!==undefined&&(!Array.isArray(a)||a.some(x=>typeof x!=='string'))))throw Error('bad report header');
 for(const r of p.rows)if(!r||Math.abs(r.idle??0)>8640000000000000||!/^[a-f0-9]{16}$/.test(r.handle)||typeof r.handle!=='string'||![r.name,r.why,r.stop??'',r.line??'',r.doing??''].every(x=>typeof x==='string')||![r.ready,r.workers,r.moved,r.idle??0,r.lastGive??0].every(Number.isFinite)||!Array.isArray(r.todos)||r.todos.some(t=>!t||typeof t.subject!=='string'||!Number.isFinite(t.at)))throw Error('bad report row');
 return p;
}
export function seatDigest(){
 const seen=new Map<string,{at:number;lines:Set<string>}>();
 return (key:string,now:number,lines:string[])=>{
 const old=seen.get(key),fresh=lines.filter(x=>!old?.lines.has(x));
 if(old&&now-old.at<minute&&fresh.length)return;
 seen.set(key,{at:fresh.length?now:old?.at??0,lines:new Set(lines)});
 if(fresh.length)return clip(fresh.join('; '),1800);
 };
}

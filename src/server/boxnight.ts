import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import type {PoolIn} from '../link/holdertypes.ts';
import type {PoolWire} from '../link/pool.ts';
import {devicePool,findItem,updateItem} from '../pool/store.ts';
import {digestId} from '../link/reports.ts';
import {handleOf} from './unitstop.ts';
import {lineageHead} from '../pool/lineage.ts';
import {untilInput} from '../pool/timeblock.ts';
import {drainUntil} from '../boxstart.ts';
import {MAX_DRAIN,startRefusal,advance,awayFor,chooseNight,firstClaim,resend,ticketPattern,type Candidate} from '../pool/night.ts';
import {readReportMarks,saveReportMarks} from './boxnotice.ts';

type Self=Extract<PoolWire,{op:'self'}>;
type RecordOfSelf={team:string;device:string;label?:string;message:Self;sent?:number;got?:boolean;worked?:boolean;lost?:boolean;session?:string;endedAt?:number;told?:number;absent?:number;checked?:number};
type Send=(team:string,device:string,message:PoolWire)=>Promise<void>;
interface Clock {
 id?:string;name?:string;last?:number;silent?:number;token?:string;death?:string;work?:boolean;contact?:number;closed?:boolean;restart?:boolean;localWork?:boolean;
 dismissed?:boolean;deferUntil?:number;failures?:number;retryAt?:number;failed?:boolean;wake?:number;reserved?:number;job?:boolean;rest?:number;
}
interface StopNotice {pushId:string;id:string;ticket:string;last:number;at:number;worked?:boolean;absent?:number;checked?:number}
interface Night {
 stops?:StopNotice[];probe?:number;modeFault?:boolean;
 presentSince?:number;asked?:string;wake?:number;warning?:string;
 device?:string;heard?:number;last?:number;missing?:number;looks?:number;vacant?:number;vacantAt?:number;seat?:string;lines?:string[];
 drain?:{device:string;at:number;received?:number;until:number};
 rule?:{device:string;text:string;at:number};clocks:Record<string,Clock>;sent:RecordOfSelf[];received:RecordOfSelf[];
 rules?:{team:string;device:string;message:Extract<PoolWire,{op:'rule'|'drain'}>;sent?:number;got?:boolean}[];
}
const day=86400000,minute=60000;
export function nightState(dir:string):Night {
 return readReportMarks(join(dir,'capacity')).night??{clocks:{},sent:[],received:[]};
}
function change(dir:string,fn:(state:Night)=>void){
 const state=nightState(dir);fn(state);saveReportMarks(join(dir,'capacity'),{night:state});
}
export function dismissReport(dir:string,device:string,handle:string){
 let dismissed=false;
 change(dir,n=>{
  const c=n.clocks[handle];if(n.device!==device||!c?.failed)return;
  c.failed=false;c.dismissed=dismissed=true;
 });
 return dismissed;
}
export const nightHead=()=>({pushId:randomBytes(16).toString('hex'),item:'p_aaaaaaaaaa',round:1});
const same=(a:string,b:string)=>a.toUpperCase()===b.toUpperCase();
export const ownTicket=(dir:string,ticket:string)=>nightState(dir).received.find(r=>!r.message.ended&&same(r.message.ticket,ticket));
export const untoldClaims=(dir:string)=>nightState(dir).received.filter(r=>(r.told??0)<r.message.round&&!r.message.lost);
export function markClaimTold(dir:string,device:string,message:Self){
 change(dir,n=>{const r=n.received.find(r=>r.device===device&&r.message.pushId===message.pushId);if(r)r.told=Math.max(r.told??0,message.round);});
}
const waiting=new Map<string,(lost?:boolean)=>void>();
export function claimLine(m:Self){
 const status=!m.ended?'':m.done?' and ended it':`, end unknown (${m.name||m.main}, ${m.alive===true?'alive':m.alive===false?'absent':'presence unknown'})`;
 return `${m.main} claimed ${m.ticket} at ${new Date(m.at).toISOString()}${status}`;
}
function end(r:RecordOfSelf,now:number,reason:Partial<Self>={}){
 r.message={...r.message,ended:true,round:2,...reason,...(r.lost&&{lost:true})};r.sent=undefined;r.got=false;r.endedAt=now;
}
export function pruneNight(dir:string,now:number){
 const n=nightState(dir);
 if(n.received.some(r=>r.message.ended&&now-(r.endedAt??r.message.at)>=7*day))change(dir,s=>{s.received=s.received.filter(r=>!r.message.ended||now-(r.endedAt??r.message.at)<7*day);});
}
async function tellStop(dir:string,r:StopNotice,tell:(id:string,text:string)=>unknown){
 try{
  const result=await tell(r.id,`Another box won ${r.ticket}. Stop this ticket and take the next. Do not release it at the tracker.`);
  if(result===true||result==='delivered'||result==='queued')change(dir,n=>{n.stops=n.stops?.filter(x=>x.pushId!==r.pushId);});
 }catch{/* The next eligible look tries again. */}
}
export function receiveNight(dir:string,m:PoolIn,delegate:boolean,controller:boolean,now:number,peer?:{box:string;tell?:(id:string,text:string)=>unknown},box?:string):PoolWire[]{
 const {message:q,team,from:device}=m;
 if(q.op==='drain'){
  if(!delegate||!m.fromAttended||m.level!=='dispatch'||q.until!==0&&(q.until<=q.at||q.until-q.at>MAX_DRAIN))return [];
  change(dir,n=>{if(n.drain?.device!==device||n.drain.at<q.at)n.drain={device,at:q.at,received:now,until:Math.min(q.until,now+MAX_DRAIN)};});
  return [{op:'got',what:'drain',item:q.item,pushId:q.pushId,round:q.round}];
 }
 if(q.op==='got'&&(q.what==='rule'||q.what==='drain')&&controller){
  change(dir,n=>{const r=n.rules?.find(x=>x.device===device&&x.team===team&&x.message.op===q.what&&x.message.pushId===q.pushId);if(r)r.got=true;});return [];
 }
 if(q.op==='self'&&(controller||peer)&&!m.fromAttended){
  const losers=new Map<string,StopNotice>();
  change(dir,n=>{
   const old=n.received.find(r=>r.device===device&&r.team===team&&r.message.pushId===q.pushId);
   if(old){if(q.round>old.message.round){old.message=q;old.endedAt=now;}}
   else n.received.push({team,device,label:m.fromLabel,message:q,...(q.ended&&{endedAt:now})});
   if(peer&&!q.ended&&!old?.message.ended)for(const r of n.sent){
    if(r.team!==team||r.message.ended||!same(r.message.ticket,q.ticket)||!firstClaim(q.at,device,r.message.at,peer.box))continue;
    const id=r.session??n.clocks[r.message.main]?.id;
    if(id&&!losers.has(r.message.pushId)){
     const notice={id:lineageHead(dir,id),ticket:r.message.ticket,pushId:r.message.pushId,at:now,last:now,worked:r.worked};
     losers.set(notice.pushId,notice);(n.stops??=[]).push(notice);
    }
    r.lost=true;end(r,now);waiting.get(r.message.pushId)?.(true);
   }
  });
  pruneNight(dir,now);
  if(peer?.tell)for(const notice of losers.values())void tellStop(dir,notice,peer.tell);
  return [{op:'got',what:'self',item:q.item,pushId:q.pushId,round:q.round}];
 }
 if(!delegate&&!peer)return [];
 if(q.op==='rule'&&delegate){
  change(dir,n=>{if(n.rule?.device!==device||n.rule.at<=q.at)n.rule={device,text:q.text,at:q.at};});
  return [{op:'got',what:'rule',item:q.item,pushId:q.pushId,round:q.round}];
 }
 if(q.op==='got'&&q.what==='status'&&delegate)change(dir,n=>{
  if(n.device&&n.device!==device){n.clocks={};n.last=undefined;n.missing=0;n.looks=0;}
  n.device=device;n.lines=q.lines;
  if(n.seat!==q.seat){n.vacant=q.seat==='-'?0:undefined;n.vacantAt=now;for(const c of Object.values(n.clocks)){c.silent=undefined;c.token=undefined;}}
  n.seat=q.seat;
  for(const {main,token} of q.signals??[]){
   if(token.startsWith('switch:')){
    if(box&&q.seat!=='-')ackSwitch(dir,box,device,main,token);
    continue;
   }
   const c=n.clocks[main]??={};if(c.token!==token){c.token=token;c.silent=0;c.last=now;}
  }
 });
 if(q.op==='got'&&q.what==='self')change(dir,n=>{
  const row=n.sent.find(r=>r.team===team&&r.device===device&&r.message.pushId===q.pushId&&r.message.round===q.round);
  if(row){row.got=true;if(row.message.ended)n.sent=n.sent.filter(r=>r!==row);}
  if(!n.sent.some(r=>r.message.pushId===q.pushId&&!r.got))waiting.get(q.pushId)?.();
 });
 return [];
}
export async function flushRules(dir:string,now:number,send:Send){
 pruneNight(dir,now);
 for(const r of nightState(dir).rules??[]){
  if(!resend(r.sent,!!r.got,now))continue;
  change(dir,n=>{const x=n.rules?.find(x=>x.message.pushId===r.message.pushId);if(x)x.sent=now;});
  try{await send(r.team,r.device,r.message);}catch{/* retry at the next due look */}
 }
}
export async function queueDrain(dir:string,team:string,device:string,value:unknown,now:number,send:Send){
 const until=value==='now'?0:untilInput(value,now);
 if(until===undefined||value!=='now'&&(until<=now||until-now>MAX_DRAIN))throw Error('drain needs until: now to end, or up to 4 hours ahead');
 change(dir,n=>{
  const prior=n.rules?.find(r=>r.device===device&&r.message.op==='drain');
  const at=Math.max(now,(prior?.message.at??-1)+1);
  n.rules=[...(n.rules??[]).filter(r=>r!==prior),{team,device,message:{...nightHead(),op:'drain',at,until}}];
 });
 await flushRules(dir,now,send);return until;
}
export async function queueRule(dir:string,team:string,device:string,text:string,now:number,send:Send){
 change(dir,n=>{n.rules=[...(n.rules??[]).filter(x=>x.device!==device||x.message.op!=='rule'),{team,device,message:{...nightHead(),op:'rule',text,at:now}}];});
 await flushRules(dir,now,send);
}
/** A live status post isn't a receipt. Only the seat's committed digest echoes the exact notice. */
function ackSwitch(dir:string,box:string,device:string,main:string,token:string){
 for(const item of devicePool(dir)??[]){
  const pin=item.from?.switching;
  if(!pin||item.state!=='open'||item.from?.device!==device||!pin.why?.startsWith('switch notice: ')||handleOf(box,pin.id)!==main||token!==`switch:${digestId(`${main} ${pin.why}`)}`)continue;
  const rec=findItem(dir,item.id);if(!rec)continue;
  updateItem(dir,rec.key,item.id,undefined,x=>x.from?.pushId===item.from?.pushId&&x.from?.switching?.why===pin.why?{...x,from:{...x.from,switching:{...x.from.switching,announced:pin.why}}}:undefined);
 }
}
export async function flushSelf(dir:string,now:number,send:Send){
 await Promise.all(nightState(dir).sent.map(async r=>{
  if(!resend(r.sent,!!r.got,now))return;
  change(dir,n=>{const old=n.sent.find(x=>x.device===r.device&&x.message.pushId===r.message.pushId&&x.message.round===r.message.round);if(old)old.sent=now;});
  try{await send(r.team,r.device,r.message);}catch{/* the durable record retries even after restart */}
 }));
}
export async function sendSelf(dir:string,team:string,device:string,main:string,ticket:string,at:number,send:Send,online=false,peers:string[]=[],session?:string,box?:string,localLoss?:()=>void){
 if(!ticketPattern.test(ticket))throw Error('invalid ticket');
 const n=nightState(dir);
 if(box&&n.received.some(r=>r.team===team&&!r.message.ended&&same(r.message.ticket,ticket)&&firstClaim(r.message.at,r.device,at,box)))return false;
 const old=n.sent.find(r=>r.team===team&&r.device===device&&same(r.message.ticket,ticket)&&!r.message.ended);
 if(old){
  const owner=old.session??n.clocks[old.message.main]?.id;
  if(owner&&session?lineageHead(dir,owner)!==session:old.message.main!==main){localLoss?.();return false;}
 }
 const message:Self=old?.message??{...nightHead(),op:'self',main,ticket,at};
 if(!old)change(dir,n=>{
  for(const to of new Set([device,...peers]))n.sent.push({team,device:to,message,session});
  const c=n.clocks[main]??={};c.reserved=undefined;c.job=true;n.wake=undefined;if(session)c.id=session;
 });
 if(old?.got&&!n.sent.some(r=>r.message.pushId===message.pushId&&!r.got))return true;
 if(!online&&!peers.length){await flushSelf(dir,at,send);return true;}
 const lost=await new Promise<boolean>(resolve=>{
  const finish=(lost=false)=>{clearTimeout(timer);waiting.delete(message.pushId);resolve(lost);};
  const timer=setTimeout(finish,10000);waiting.set(message.pushId,finish);
  void flushSelf(dir,at,send).catch(()=>undefined);
 });
 return !lost&&!nightState(dir).sent.some(r=>r.message.pushId===message.pushId&&r.lost);
}
export function noteContact(dir:string,handle:string,now:number,receipt=false){
 change(dir,n=>{const c=n.clocks[handle]??={};c.silent=receipt?0:undefined;c.last=now;});
}
export interface NightRow {id:string;name?:string;handle:string;free:boolean;open:boolean;death?:string;frozen?:boolean;contact?:number;working?:boolean;own?:string[];completed?:string[];restart?:boolean;exclude?:boolean;rest?:number;job?:boolean;stale?:boolean;localWork?:boolean}
export interface NightLook {device:string;now:number;heard?:number;capable:boolean;rows:NightRow[];room?:number;offset?:number;startup?:boolean;untrusted?:string[];log?:(event:string,facts:Record<string,string>)=>void;successor?:(session:string)=>string;present?:(session:string)=>boolean;stillOpen?:(session:string,local:boolean)=>boolean;pickup?:()=>Promise<boolean>;tell:(id:string,text:string)=>Promise<boolean>;revive:(id:string)=>Promise<void>}
export async function nightLook(dir:string,o:NightLook){
 if(!o.capable)return;
 const {device,now}=o,draining=drainUntil(dir,now)!==undefined,choices:Candidate[]=[],retry:StopNotice[]=[];
 pruneNight(dir,now);
 change(dir,n=>{
  if(n.device&&n.device!==device){n.clocks={};n.last=undefined;n.asked=undefined;n.wake=undefined;n.presentSince=undefined;n.vacant=undefined;n.seat=undefined;n.lines=undefined;n.heard=undefined;n.missing=0;n.looks=0;}
  n.device=device;
  const heard=o.heard!==undefined&&o.heard>(n.heard??0);
  n.heard=o.heard??n.heard;
  n.presentSince=heard?(n.last!==undefined&&now-n.last<=3*minute?n.presentSince??now:now):undefined;
  const steady=n.presentSince!==undefined&&now-n.presentSince>=5*minute;
  n.looks=steady?0:(n.looks??0)+Number(!heard);
  n.missing=steady?0:heard?n.missing??0:advance(n.missing??0,n.last,now);
  if(n.vacant!==undefined)n.vacant=advance(n.vacant,Math.max(n.vacantAt??0,n.last??now),now);
  n.last=now;
  const visible=new Set(o.rows.map(r=>r.handle));
  for(const [handle,c] of Object.entries(n.clocks))if(!visible.has(handle)){
   if(c.failed&&c.id&&o.stillOpen?.(c.id,!!c.localWork))continue;
   c.failed=false;c.closed=false;
  }
  n.stops=n.stops?.filter(r=>{
   r.id=o.successor?.(r.id)??r.id;
   const row=o.rows.find(x=>x.id===r.id),active=row?.own?.some(id=>same(id,r.ticket));
   r.absent=!row&&!o.present?.(r.id)?advance(r.absent??0,r.checked,now):0;r.checked=now;
   if(active)r.worked=true;
   else if(r.absent>=15*minute||row?.completed?.some(id=>same(id,r.ticket))||r.worked&&row?.own&&!row.death||!r.worked&&now-r.at>=30*minute)return false;
   if(now-r.last>=5*minute){r.last=now;retry.push(r);}
   return true;
  });
  for(const r of n.sent){
   if(r.message.ended)continue;
   const owner=r.session??n.clocks[r.message.main]?.id,head=owner&&o.successor?.(owner);
   const row=o.rows.find(x=>head?x.id===head:x.handle===r.message.main);
   if(row&&head){r.session=head;r.message.main=row.handle;}
   const absent=(!row||row.death)&&owner&&o.successor&&!o.present?.(head||owner);
   r.absent=absent?(draining?r.absent??0:advance(r.absent??0,r.checked,now)):0;r.checked=now;
   if(row?.own?.some(id=>same(id,r.message.ticket)))r.worked=true;
   else if(r.worked&&row?.completed?.some(id=>same(id,r.message.ticket)))end(r,now,{done:true});
   else if(r.absent>=15*minute||(!row?.death&&row?.own&&r.worked)||(!r.worked&&!absent&&now-r.message.at>=30*minute))end(r,now,{name:row?.name??n.clocks[r.message.main]?.name,alive:row?!row.death:!!(owner&&o.present?.(head||owner))});
  }
  for(const row of o.rows){
   const {id,handle}=row,c=n.clocks[handle]??={};c.id=id;c.name=row.name??c.name;
   c.closed=!!(row.death&&!row.open&&(row.restart||c.closed));
   if(row.contact!==undefined&&row.contact>(c.contact??0)){c.contact=row.contact;if(row.contact>=(c.last??0))c.silent=undefined;}
   if(c.silent!==undefined)c.silent=advance(c.silent,c.last,now);c.last=now;
   // A failed join can move the file. Only a live main starts a new retry budget.
   if(row.restart)c.restart=true;
   if(row.death)c.localWork??=!!c.work;
   if(!row.death){c.dismissed=undefined;c.restart=undefined;c.localWork=row.localWork??row.open;c.death=undefined;c.failures=0;c.retryAt=undefined;c.failed=false;}
   if(!row.open||c.dismissed)c.failed=false;
   else if(row.stale||row.death&&(c.failures??0)>=3)c.failed=true;
   const facts:Candidate={id,capable:true,free:row.free,missing:n.missing,looks:n.looks,silent:c.silent,vacant:n.vacant,frozen:row.frozen,dead:!!row.death,open:row.open,revived:c.death===row.death||row.stale,restart:row.restart||c.restart,exclude:row.exclude,offset:o.offset,rest:c.rest??row.rest??0,failures:c.failures,retryAt:c.retryAt};
   const job=row.job??row.working??!row.free;
   if(c.job&&!job&&!row.death)n.wake=undefined;
   if(job||c.job){c.reserved=undefined;c.rest=now;}
   c.work=row.open;c.job=job;
   choices.push({...facts,deferUntil:c.deferUntil,lastAsked:n.asked===handle,reserved:c.reserved,rest:Math.max(c.rest??0,facts.rest,c.wake??0)});
  }
  if(!choices.some(f=>awayFor({...f,free:true,dead:false,frozen:false}).kind==='wake')&&steady)n.wake=undefined;
  for(const r of choices)r.wake=n.wake;
 });
 for(const stop of retry)await tellStop(dir,stop,o.tell);
 const action=chooseNight(choices,now,o.room??Infinity);
 const last=nightState(dir),hourly=o.startup||last.probe===undefined||now-last.probe>=60*minute||now<last.probe;
 let enabled=true,fault=last.modeFault;
 if(hourly||action?.kind==='wake'){
  try{if(o.pickup)enabled=await o.pickup();fault=false;}catch{fault=true;enabled=false;}
  if(hourly||fault!==last.modeFault)change(dir,n=>{if(hourly)n.probe=now;n.modeFault=fault;});
 }
 const warning=o.untrusted?.length?`Missing dispatch trust for box ${o.untrusted.map(x=>x.slice(0,8)).join(', ')}`:fault?'tower-mode missing or failed':undefined;
 if(last.warning!==warning){change(dir,n=>{n.warning=warning;});if(warning)o.log?.('box-pickup-blocked',{message:warning});}
 if(!action||startRefusal({now,until:drainUntil(dir,now),pickup:action.kind==='wake'?enabled:undefined}))return;
 const row=o.rows.find(x=>x.id===action.id)!,{id,handle}=row;
 if(action.kind==='revive'){
  try{await o.revive(id);change(dir,n=>{n.clocks[handle]!.death=row.death;});}
  catch{change(dir,n=>{const c=n.clocks[handle]!;c.failures=(c.failures??0)+1;c.retryAt=now+5*minute;c.failed=c.failures>=3;});}
  return;
 }
 if(warning)return;
 const n=nightState(dir),rule=n.rule?.device===device?` Rule ${new Date(n.rule.at).toISOString()}: ${JSON.stringify(n.rule.text)}.`:'';
 const text=`Duty away: ${action.reason}.${rule} Run tower-mode; only on claim=yes take the next eligible Todo ticket under the box ticket rules. Never create or lift a skipped ticket. Claim first with team_work start or ttt claim, then work. Respect freezes and limits. Do not start work needing a busy line. Last busy turn lines: ${n.lines?.join(', ')||'none'}.`;
 if(await o.tell(id,text).catch(()=>false))change(dir,s=>{const c=s.clocks[handle]!;s.asked=handle;s.wake=c.wake=c.reserved=now;});
 else change(dir,s=>{s.clocks[handle]!.deferUntil=now+30*minute;});
}

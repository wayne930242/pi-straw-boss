import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import type {PoolIn} from '../link/holdertypes.ts';
import type {PoolWire} from '../link/pool.ts';
import {advance,awayFor,resend,ticketPattern} from '../pool/night.ts';
import {readReportMarks,saveReportMarks} from './boxnotice.ts';

type Self=Extract<PoolWire,{op:'self'}>;
type RecordOfSelf={team:string;device:string;label?:string;message:Self;sent?:number;got?:boolean;listed?:boolean;worked?:boolean};
type Send=(team:string,device:string,message:PoolWire)=>Promise<void>;
interface Clock {id?:string;name?:string;last?:number;silent?:number;token?:string;woken?:boolean;death?:string;work?:boolean;contact?:number;closed?:boolean}
interface Night {
 device?:string;heard?:number;last?:number;missing?:number;looks?:number;vacant?:number;vacantAt?:number;seat?:string;lines?:string[];
 rule?:{device:string;text:string;at:number};clocks:Record<string,Clock>;sent:RecordOfSelf[];received:RecordOfSelf[];
}
export function nightState(dir:string):Night {
 return readReportMarks(join(dir,'capacity')).night??{clocks:{},sent:[],received:[]};
}
function change(dir:string,fn:(state:Night)=>void){
 const state=nightState(dir);fn(state);saveReportMarks(join(dir,'capacity'),{night:state});
}
export const nightHead=()=>({pushId:randomBytes(16).toString('hex'),item:'p_aaaaaaaaaa',round:1});
export const ownTicket=(dir:string,ticket:string)=>nightState(dir).received.find(r=>!r.message.ended&&r.message.ticket.toLowerCase()===ticket.toLowerCase());
const waiting=new Map<string,()=>void>();
export function receiveNight(dir:string,m:PoolIn,delegate:boolean,controller:boolean,now:number):PoolWire[]{
 const {message:q,team,from:device}=m;
 if(q.op==='self'&&controller&&!m.fromAttended){
  change(dir,n=>{
   const old=n.received.find(r=>r.device===device&&r.team===team&&r.message.pushId===q.pushId);
   if(old){if(q.round>old.message.round)old.message=q;}
   else n.received.push({team,device,label:m.fromLabel,message:q});
  });
  return [{op:'got',what:'self',item:q.item,pushId:q.pushId,round:q.round}];
 }
 if(!delegate)return [];
 if(q.op==='rule')change(dir,n=>{if(n.rule?.device!==device||n.rule.at<=q.at)n.rule={device,text:q.text,at:q.at};});
 if(q.op==='got'&&q.what==='status')change(dir,n=>{
  if(n.device&&n.device!==device){n.clocks={};n.last=undefined;n.missing=0;n.looks=0;}
  n.device=device;n.lines=q.lines;
  if(n.seat!==q.seat){n.vacant=q.seat==='-'?0:undefined;n.vacantAt=now;for(const c of Object.values(n.clocks)){c.silent=undefined;c.token=undefined;}}
  n.seat=q.seat;
  for(const {main,token} of q.signals??[]){const c=n.clocks[main]??={};if(c.token!==token){c.token=token;c.silent=0;c.last=now;}}
 });
 if(q.op==='got'&&q.what==='self')change(dir,n=>{
  const row=n.sent.find(r=>r.team===team&&r.device===device&&r.message.pushId===q.pushId&&r.message.round===q.round);
  if(row){row.got=true;waiting.get(q.pushId)?.();if(row.message.ended)n.sent=n.sent.filter(r=>r!==row);}
 });
 return [];
}
export async function flushSelf(dir:string,now:number,send:Send){
 for(const r of nightState(dir).sent){
  if(!resend(r.sent,!!r.got,now))continue;
  change(dir,n=>{const old=n.sent.find(x=>x.message.pushId===r.message.pushId&&x.message.round===r.message.round);if(old)old.sent=now;});
  try{await send(r.team,r.device,r.message);}catch{/* the durable record retries even after restart */}
 }
}
export async function sendSelf(dir:string,team:string,device:string,main:string,ticket:string,at:number,send:Send,online=false){
 if(!ticketPattern.test(ticket))throw Error('invalid ticket');
 const old=nightState(dir).sent.find(r=>r.team===team&&r.device===device&&r.message.ticket===ticket&&!r.message.ended);
 const message:Self=old?.message??{...nightHead(),op:'self',main,ticket,at};
 if(!old)change(dir,n=>{n.sent.push({team,device,message});});
 if(old?.got)return;
 if(!online){await flushSelf(dir,at,send);return;}
 // The ordinary ticket start waits for its own receipt, not for a relay write.
 await new Promise<void>(resolve=>{
  const finish=()=>{clearTimeout(timer);waiting.delete(message.pushId);resolve();};
  const timer=setTimeout(finish,10000);waiting.set(message.pushId,finish);
  void flushSelf(dir,at,send).catch(()=>undefined);
 });
}
export function noteContact(dir:string,handle:string,now:number,receipt=false){
 change(dir,n=>{const c=n.clocks[handle]??={};c.silent=receipt?0:undefined;c.last=now;});
}
export interface NightRow {id:string;name?:string;handle:string;free:boolean;open:boolean;death?:string;frozen?:boolean;contact?:number;working?:boolean;own?:string[];restart?:boolean}
export interface NightLook {device:string;now:number;heard?:number;capable:boolean;rows:NightRow[];tell:(id:string,text:string)=>Promise<boolean>;revive:(id:string)=>Promise<void>}
export async function nightLook(dir:string,o:NightLook){
 if(!o.capable)return;
 const {device,now}=o;
 change(dir,n=>{
  if(n.device&&n.device!==device){n.clocks={};n.last=undefined;n.vacant=undefined;n.seat=undefined;n.lines=undefined;n.heard=undefined;n.missing=0;n.looks=0;}
  n.device=device;
  const heard=o.heard!==undefined&&o.heard>(n.heard??0);
  n.heard=o.heard??n.heard;n.looks=heard?0:(n.looks??0)+1;n.missing=heard?0:advance(n.missing??0,n.last,now);
  if(n.vacant!==undefined)n.vacant=advance(n.vacant,Math.max(n.vacantAt??0,n.last??now),now);
  n.last=now;
 });
 for(const row of o.rows){
  const {id,handle}=row;
  change(dir,n=>{
   const c=n.clocks[handle]??={};c.id=id;c.name=row.name??c.name;
   c.closed=!!(row.death&&!row.open&&(row.restart||c.closed));
   if(row.contact!==undefined&&row.contact>(c.contact??0)){c.contact=row.contact;if(row.contact>=(c.last??0))c.silent=undefined;}
   if(c.silent!==undefined)c.silent=advance(c.silent,c.last,now);c.last=now;
   if(row.working??!row.free){c.woken=false;c.closed=false;}
   c.work=row.open;
   if(!row.death&&row.own)for(const r of n.sent){
    if(r.message.main!==handle||r.message.ended)continue;
    if(row.own.includes(r.message.ticket))r.worked=true;
    else if(r.worked){r.message={...r.message,ended:true,round:2};r.sent=undefined;r.got=false;}
   }
  });
  const n=nightState(dir),c=n.clocks[handle]!;
  const action=awayFor({capable:o.capable,free:row.free&&!n.sent.some(r=>r.message.main===handle&&!r.message.ended),missing:n.missing??0,looks:n.looks??0,silent:c.silent,vacant:n.vacant,woken:c.woken,frozen:row.frozen,dead:!!row.death,open:row.open,revived:c.death===row.death,restart:row.restart});
  if(action.kind==='revive'){
   change(dir,s=>{s.clocks[handle]!.death=row.death;});await o.revive(id);
  }else if(action.kind==='wake'){
   const rule=n.rule?.device===device?` Rule ${new Date(n.rule.at).toISOString()}: ${JSON.stringify(n.rule.text)}.`:'';
   const text=`Duty away: ${action.reason}.${rule} Run tower-mode; only on claim=yes take the next eligible Todo ticket under the box ticket rules. Never create or lift a skipped ticket. Claim first with team_work start or a single ttt claim command, then work. Respect freezes and limits. Do not start work needing a busy line. Last busy turn lines: ${n.lines?.join(', ')||'none'}.`;
   if(await o.tell(id,text))change(dir,s=>{s.clocks[handle]!.woken=true;});
  }
 }
}

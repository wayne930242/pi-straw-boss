import {nightState} from './boxnight.ts';
import {lineOf} from '../lines.ts';
import {adopt,changed,join,start,end} from '../lineops.ts';
import {parseTurn} from './turnargs.ts';
import type {Give} from '../pool/give.ts';
import type {Item} from '../pool/rule.ts';
import {devicePool,findItem,updateItem} from '../pool/store.ts';
import type {LinkHolder} from '../link/holder.ts';

export function requestFor(g:Give,session:string,what:string,now:number){
 const turn=parseTurn('join',['--line',g.line!,'--est',g.est!,'--cap',g.cap!,'--what',what,'--key',session],{PI_INTERCOM_SESSION_ID:session},now);
 if(typeof turn==='string')throw Error(turn);return {...turn.req,name:g.to};
}
/** One line entry per push and round. The server is its process; the report is its name. */
export const grantReady=(box:{device:string;at:number;reports:{drain?:number}},id:string,now:number)=>box.device===id&&now-box.at<180000&&(box.reports.drain??0)<=now;
export async function giveTurns(dir:string,now:()=>number,h:LinkHolder,online:(id:string)=>boolean){
 for(const it of devicePool(dir)??[]){
 const a=it.away,g=a?.give??it.device?.give;if(!g?.line)continue;
 const rec=findItem(dir,it.id);if(!rec)continue;
 const line=g.line,round=a?.round??1,session=`give-${it.id}-${round}`,by={session,pid:process.pid,owns:(s:string)=>s===session};
 const choice=await changed(lineOf(dir,line,process.env,now),t=>{
 adopt(t,by);
 const look=t.look(),all=[...look.holders.flatMap(x=>x.entry??[]),...look.waiters.map(x=>x.entry)],prior=all.find(x=>x.session===session);
 if(!a||it.state==='done'||a.finished||it.state==='dropped'||(prior?.startedAt&&now()-prior.startedAt>=prior.cap)){
 if(prior)end(t,line,by,prior.id,a?.finished?'done':'failed',now());return;
 }
 if(a.granted)return;
 const drain=nightState(dir).rules?.find(r=>r.device===a.device&&r.team===a.team&&r.message.op==='drain')?.message;
 if(!prior?.startedAt&&drain?.op==='drain'&&drain.until>now())return;
 const id=prior?.id??join(t,line,requestFor(g,session,it.task.subject,now()),by,now()).id;
 return it.state==='sent'&&online(a.device)&&start(t,line,by,id,now()).started?id:undefined;
 });
 if(!choice||!a)continue;
 await h.sendPool(a.team,a.device,{op:'grant',item:it.id,pushId:a.pushId,round});
 updateItem(dir,rec.key,it.id,undefined,(x:Item)=>x.away?.pushId===a.pushId&&x.away.round===a.round?{...x,away:{...x.away,granted:now(),turn:choice}}:undefined);
 }
}

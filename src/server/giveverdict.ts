import {verdictFor} from '../pool/give.ts';
import {findItem,updateItem} from '../pool/store.ts';
import type {LinkHolder} from '../link/holder.ts';
import type {Item} from '../pool/rule.ts';

type Send=Pick<LinkHolder,'sendPool'>;
/** Save the decision before sending. A crashed sender repeats the same round, never a second decision. */
export function decide(dir:string,id:string,decision:'accept'|'return',why?:string){
 const rec=findItem(dir,id);if(!rec)throw Error('no such give');
 const it=updateItem(dir,rec.key,id,undefined,x=>{
  verdictFor(x,decision,why);
  if(x.away!.pending)throw Error('a decision is already queued');
  return {...x,away:{...x.away!,pending:decision,reason:why}};
 });
 if(!it)throw Error('give no longer available');return it;
}
export async function sendDecision(dir:string,it:Item,h:Send,now:()=>number){
 const rec=findItem(dir,it.id),a=it.away;
 if(!rec||!a?.pending||!a.finished||it.state!=='sent')return;
 await h.sendPool(a.team,a.device,verdictFor(it,a.pending,a.reason));
 updateItem(dir,rec.key,it.id,undefined,x=>{
  if(x.state!=='sent'||x.away?.pushId!==a.pushId||x.away.round!==a.round||x.away.pending!==a.pending)return;
  const away={...x.away,pending:undefined};
  return a.pending==='accept'?{...x,away,state:'done',runs:x.runs+1,last:{at:now(),outcome:'done',by:it.posted.by}}:
   {...x,away:{...away,round:(a.round??1)+1,carBack:undefined,begun:undefined,finished:undefined,granted:undefined,turn:undefined,online:0,seen:undefined,acked:now()}};
 });
}

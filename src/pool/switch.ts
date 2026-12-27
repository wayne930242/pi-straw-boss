import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {draining} from '../boxstart.ts';
import {readLines} from '../lineboard.ts';
import {readWorkers} from '../server/workeropen.ts';
import {readTopic,topicsDir} from '../topic.ts';
import type {Probe} from '../stillruns.ts';
import {commitHandoff} from '../transfer/handoff.ts';
import {heirStatus} from '../transfer/receipt.ts';
import {recoverOffer,releaseHeir,savePending} from '../transfer/pending.ts';
import {monitorSource} from '../transfer/monitor.ts';
import type {Kit} from '../state.ts';
import {devicePool,findItem,updateItem} from './store.ts';
import {startRefusal} from './night.ts';
import {receivedRefusal} from './target.ts';

/** The server pins the validated give to a report. Only that pi can see its live turn and do its own handover. */
export async function switchReport({guiDir:dir,cfg,me,s,pi}:Kit,ctx:ExtensionContext,delegate:()=>string|undefined,probe:Probe,handover:(path:string,model:string,check:()=>void,retained:{loop:boolean;monitor:boolean})=>Promise<string|undefined>,settle?:(id:string)=>Promise<'closed'|'worked'|undefined>,took?:(id:string)=>boolean){
 const device=delegate(),id=me();if(!device||s.closing||s.stopped||s.handing)return false;
 const end=async(pending:NonNullable<typeof s.saved.pendingTransfer>)=>{
  const kit={guiDir:dir,cfg,me,s,pi},heir={main:pending.to,tab:pending.tab,pane:pending.pane};
  const current=()=>s.saved.pendingTransfer===pending&&me()===id&&!s.stopped&&!s.closing&&(pending.file===undefined||pending.file===(s.file??null));
  const status=await heirStatus(kit,heir);
  if(status==='unknown'||!current())throw Error('unconfirmed successor');
  const h=recoverOffer(kit,pending);if(h!==pending)savePending(kit,h);
  let outcome=status==='gone'?'closed':h.transferId?'worked':await settle!(h.to);
  const silent=!outcome;
  if(silent){
   // An unanswered close is not proof that the successor quit. Never replay a delivered prompt.
   const after=await heirStatus(kit,heir);
   if(after==='gone')outcome='closed';
   else if(after==='live'&&h.delivered)outcome='worked';
  }
  if(s.saved.pendingTransfer!==h||me()!==id||s.stopped||s.closing||!outcome)throw Error('unconfirmed successor');
  if(outcome==='closed'){if(h.transferId)throw Error('successor has custody');releaseHeir(kit,h,true);savePending(kit,null);}
  else{commitHandoff(kit,{main:h.to,tab:h.tab,pane:h.pane},h.transferId,h.forwardedInput);took!(h.to);}
  return {outcome,to:h.to,silent};
 };
 const left=s.saved.pendingTransfer,mark=/give-files[\\/](p_[a-z2-7]+)[\\/]switch-([0-9a-f]+)\.md$/.exec(left?.handoff??''),owner=mark&&findItem(dir,mark[1]!)?.item;
 if(left&&mark&&left.handoff===join(dir,'give-files',mark[1]!,`switch-${mark[2]}.md`)&&left.from===id&&settle&&took&&!(owner?.state==='open'&&!owner.from?.ending&&owner.from?.pushId===mark[2])){
  // The give that ordered this hand-over is gone: nobody else will settle the successor it opened.
  try{await end(left);}catch{/* the next minute asks again */}
  return true;
 }
 const item=devicePool(dir)?.find(x=>x.state==='open'&&x.from?.device===device&&!x.from.ending&&x.from.switching?.id===id&&!x.from.switching.to);
 if(!item)return false;
 const f=item.from!,model=f.give?.model,rec=findItem(dir,item.id);if(!rec||!model)return false;
 const pin=f.switching!;
 const note=(why:string,to?:string,failed=false,stop=false)=>updateItem(dir,rec.key,item.id,undefined,x=>{
  const from=x.from,p=from?.switching;
  if(x.state!=='open'||from?.pushId!==f.pushId||from.ending||p?.id!==id||p.to)return;
  const failures=(p.failures??0)+Number(failed);
  if(!failed&&!stop&&!to&&p.why===why)return;
  const ending=stop?why:failures>=3?`switch failed after three tries: ${why}`:undefined;
  return {...x,from:{...from,ending,switching:{...p,why,to,...(failed&&{failures,retryAt:cfg.now()+300000})}}};
 });
 if(s.duty==='standing'){note('the duty cannot switch a standing main',undefined,false,true);return false;}
 if((pin.retryAt??0)>cfg.now())return true;
 if(s.saved.successor?.main){
  const to=s.saved.successor.main;
  if(readTopic(topicsDir(dir),to)?.pick?.model===model)note('switch: handed over',to);
  return true;
 }
 // Live status can be replaced while the seat is asleep. Keep the same notice until its digest is acknowledged.
 if(pin.why.startsWith('switch notice: ')&&pin.announced!==pin.why)return true;
 let opening=false;
 const check=()=>{
  opening=false;
  const live=findItem(dir,item.id)?.item;
  if(s.stopped||s.closing||s.duty==='standing'||me()!==id||delegate()!==device||live?.state!=='open'||live.from?.pushId!==f.pushId||live.from.switching?.id!==id||live.from.give?.model!==model)throw Error('request changed');
  const now=cfg.now(),why=draining(dir,now)??receivedRefusal(dir,f,now)??startRefusal({now,model,models:readWorkers(dir)?.models});
  if(why)throw Error(why);
  if(!ctx.isIdle()||ctx.hasPendingMessages())throw Error('turn or queued message');
  if(readLines(dir,cfg.env,cfg.now).some(r=>r.look.holders.some(h=>h.entry?.session===id))||devicePool(dir)?.some(x=>x.state==='claimed'&&x.claim?.by===id&&x.from?.granted&&!x.from.finished))throw Error('line turn');
  opening=true;
 };
 try{
  check();opening=false;
  const transfers=monitorSource(pi,'handover',id).active();
  const {busy,keys,loop,monitor}=await probe.switching(transfers);
  if(busy.length)throw Error(busy.join(', '));
  const left=[keys.length&&`${keys.length} boss_watch`,loop&&'loop',monitor&&'monitor'].filter(Boolean).join(', ');
  const notice=`switch notice: ${item.id} leaves ${left} on the old main`;
  if(left&&pin.announced!==notice){note(notice);return true;}
  const detail=left?`${notice}. Do not duplicate retained loops or monitors; their lines stay on the old main. Re-arm these watches; the old main forwards boss_watch lines to you. Watch keys: ${JSON.stringify(keys)}.\n`:'';
  const folder=join(dir,'give-files',item.id),path=join(folder,`switch-${f.pushId}.md`);mkdirSync(folder,{recursive:true,mode:0o700});
  writeFileSync(path,`The duty asked you to continue this main's work on ${model}. Resume its existing work, including pending waits and cars. The box delivers give ${item.id} separately.\n${detail}`,{mode:0o600});
  check();
  const to=await handover(path,model,check,{loop,monitor});if(to)note('switch: handed over',to);
 }catch(error){
  const pending=s.saved.pendingTransfer;
  if(opening&&(pin.failures??0)>=2&&pending&&pending.from===id&&pending.handoff===join(dir,'give-files',item.id,`switch-${f.pushId}.md`)&&settle&&took){
   // Never abandon a delivered prompt on a timeout. Dispose of this exact successor, not a new tab.
   try{
    const {outcome,to,silent}=await end(pending);
    const why=outcome==='closed'?`successor ${to} closed without working; original main continues`:
     `successor ${to} ${silent?'did not answer but is live':'has worked'} and continues; original main stepped down`;
    note(why,undefined,true);
   }catch{note(`switch waiting: verify successor ${pending.to}`);}
  }else note(`switch waiting: ${String((error as Error).message).slice(0,100)}`,undefined,opening);
 }
 return true;
}

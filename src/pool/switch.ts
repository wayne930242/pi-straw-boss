import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {draining} from '../boxstart.ts';
import {readLines} from '../lineboard.ts';
import {readWorkers} from '../server/workeropen.ts';
import {readTopic,topicsDir} from '../topic.ts';
import type {Kit} from '../state.ts';
import {devicePool,findItem,updateItem} from './store.ts';
import {startRefusal} from './night.ts';
import {receivedRefusal} from './target.ts';

/** The server pins the validated give to a report. Only that pi can see its live turn and do its own handover. */
export async function switchReport({guiDir:dir,cfg,me,s}:Kit,ctx:ExtensionContext,delegate:()=>string|undefined,running:()=>Promise<string[]>,handover:(path:string,model:string,check:()=>void)=>Promise<string|undefined>){
 const device=delegate(),id=me();if(!device||s.closing||s.stopped||s.handing)return false;
 const item=devicePool(dir)?.find(x=>x.state==='open'&&x.from?.device===device&&x.from.switching?.id===id&&!x.from.switching.to);
 if(!item)return false;
 const f=item.from!,model=f.give?.model,rec=findItem(dir,item.id);if(!rec||!model)return false;
 const note=(why:string,to?:string)=>updateItem(dir,rec.key,item.id,undefined,x=>x.state==='open'&&x.from?.pushId===f.pushId&&x.from.switching?.id===id&&!x.from.switching.to&&(to||x.from.switching.why!==why)?{...x,from:{...x.from,switching:{id,why,to}}}:undefined);
 if(s.saved.successor?.main){
  const to=s.saved.successor.main;
  if(readTopic(topicsDir(dir),to)?.pick?.model===model)note('switch: handed over',to);
  return true;
 }
 const check=()=>{
  const live=findItem(dir,item.id)?.item;
  if(s.stopped||s.closing||me()!==id||delegate()!==device||live?.state!=='open'||live.from?.pushId!==f.pushId||live.from.switching?.id!==id||live.from.give?.model!==model)throw Error('request changed');
  const now=cfg.now(),why=draining(dir,now)??receivedRefusal(dir,f,now)??startRefusal({now,model,models:readWorkers(dir)?.models});
  if(why)throw Error(why);
  if(!ctx.isIdle()||ctx.hasPendingMessages())throw Error('turn or queued message');
  if(readLines(dir,cfg.env,cfg.now).some(r=>r.look.holders.some(h=>h.entry?.session===id))||devicePool(dir)?.some(x=>x.state==='claimed'&&x.claim?.by===id&&x.from?.granted&&!x.from.finished))throw Error('line turn');
 };
 try{
  check();const busy=await running();if(busy.length)throw Error(busy.join(', '));check();
  const folder=join(dir,'give-files',item.id),path=join(folder,`switch-${f.pushId}.md`);mkdirSync(folder,{recursive:true,mode:0o700});
  writeFileSync(path,`The duty asked you to continue this main's work on ${model}. Resume its existing work, including pending waits and cars. The box delivers give ${item.id} separately.\n`,{mode:0o600});
  const to=await handover(path,model,check);if(to)note('switch: handed over',to);
 }catch(error){note(`switch waiting: ${String((error as Error).message).slice(0,100)}`);}
 return true;
}

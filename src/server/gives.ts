import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readTopic,topicsDir,topicCovers,taskTargets} from '../topic.ts';
import {claimItem,devicePool,findItem,poolKey,updateItem} from '../pool/store.ts';
import {receivedRefusal} from '../pool/target.ts';
import type {Item} from '../pool/rule.ts';
import {handleOf} from './unitstop.ts';
import type {PoolBoxDeps} from './poolbox.ts';
import {readWorkers,modelRefusal} from './workeropen.ts';
import type {MainFacts} from '../capacity.ts';
import {OPENING_MS} from '../pool/open.ts';
import {lineageHead} from '../pool/lineage.ts';

export interface GiveDeps {box:string; facts:readonly Pick<MainFacts,'session'|'role'|'duty'|'name'|'openedFor'>[];allowed(id:string,opener?:string):boolean;cwd(id:string):string|undefined;tell(id:string,text:string):Promise<unknown>}
export async function giveTick(d:PoolBoxDeps,it:Item,home:(it:Item,why:string)=>Promise<void>){
 const f=it.from!,g=f.give!,dir=d.stateDir,now=d.now(),local=d.reports?.(f.team,f.device),found=findItem(dir,it.id);
 if(!found||!local)return;
 const {key}=found,no=(d.checkReceived??receivedRefusal)(dir,f,now);
 if(no)return home(it,no);
 if(g.line&&!f.granted)return;
 const targets=local.facts.filter(m=>m.role==='main'&&m.duty!=='worker'&&local.allowed(m.session,m.openedFor));
 const main=it.claim?.by,existing=main&&lineageHead(dir,main);
 if(it.claim){
 const c=it.claim;
 if(f.finished||f.begun){
 if(f.delivered===2)return;
 if(!f.delivered||f.finished){
 const last=!devicePool(dir)?.some(x=>x.id!==it.id&&x.from?.give&&x.claim?.by===main&&!x.from.finished);
 await d.send(f.team,f.device,{op:f.finished?'finished':'begun',pushId:f.pushId,item:it.id,round:c.n,...(f.finished&&{report:{...f.finished,...(last&&{last:true})}})});
 updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,delivered:f.finished?2:1}}));if(f.finished)return;
 }
 }
 const who=targets.find(m=>m.session===existing);
 if(!who){if(now-c.at>=OPENING_MS&&local.facts.length)await home(it,'its main closed');return;}
 if(!f.begun&&(!f.warned||now-f.warned>600000)){
 const sent=await local.tell(who.session,`Given ${it.id}: ${it.task.subject}. The ledger imports the claim on this turn. Complete with evidence and metadata.report {branch,sha,review,open}.`);
 if(sent==='queued'||sent==='delivered')updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,warned:now}}));
 }
 return;
 }
 const fresh=g.to==='new',matches=targets.filter(m=>m.session===g.to||m.name===g.to||handleOf(local.box,m.session).startsWith(g.to));
 if(!fresh&&matches.length!==1){if(local.facts.length||now-f.confirmed!>=OPENING_MS)await home(it,'no unique report matches the requested main');return;}
 if(!fresh){
 const target=matches[0]!,topic=readTopic(topicsDir(dir),target.session),cwd=local.cwd(target.session),paths=taskTargets({...it.task},it.project);
 if((target.duty&&target.duty!=='coordinator'&&target.duty!=='standing')||!(paths.length?paths:[it.project]).every(path=>topic?topicCovers(topic,path):cwd&&poolKey(cwd).project===poolKey(path).project))return home(it,'the report does not cover this task or its project');
 }
 const models=readWorkers(dir)?.models??[],model=g.model??models[0];
 if(fresh&&(!model||modelRefusal(models,model)))return home(it,'choose a model in workers.models');
 if(g.files?.length){const folder=join(dir,'give-files',it.id,f.pushId);mkdirSync(folder,{recursive:true,mode:0o700});for(const file of g.files){const path=join(folder,file.name);try{writeFileSync(path,file.text,{flag:'wx',mode:0o400});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST'||readFileSync(path,'utf8')!==file.text)throw e;}}
 updateItem(dir,key,it.id,undefined,x=>({...x,task:{...x.task,metadata:{...x.task.metadata,files:folder}}}));}
 const id=fresh?randomUUID():matches[0]!.session,got=claimItem(dir,key,it.id,{by:id,give:f.pushId,now,checkReceived:d.checkReceived,...(fresh&&{opening:now+OPENING_MS})});
 if('refusal' in got)return;
 if(fresh){try{await d.open({project:it.project,team:f.team,device:f.device,label:f.label,brief:`${g.brief}\nComplete with evidence and metadata.report {branch,sha,review,open}.`,spec:{label:g.name??it.task.subject,branch:g.branch??'main',model,points:it.task.points??1},claim:{...got,id,key}});}catch(e){await home(got.item,(e as Error).message);}}
 else await giveTick(d,got.item,home);
}

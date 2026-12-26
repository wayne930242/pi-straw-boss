import {mkdirSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readTopic,topicsDir,topicCovers,taskTargets} from '../topic.ts';
import {claimItem,devicePool,findItem,poolKey,updateItem} from '../pool/store.ts';
import type {Pane} from '../herdr.ts';
import {subagentsOfAll} from '../netdata.ts';
import {living} from './living.ts';
import {holdsPark} from '../waitparking.ts';
import {backWord,inFlight,type Where} from './carplace.ts';
import {receivedRefusal,rosterSender,heldRefusal} from '../pool/target.ts';
import {DEAD_HOLD_MS,type Item} from '../pool/rule.ts';
import {handleOf} from './unitstop.ts';
import type {PoolBoxDeps} from './poolbox.ts';
import {readWorkers,modelRefusal} from './workeropen.ts';
import type {MainFacts} from '../capacity.ts';
import {OPENING_MS} from '../pool/open.ts';
import {lineageHead} from '../pool/lineage.ts';
import {closeoutOf} from '../closeout.ts';
import {readRecords} from '../roles.ts';
import {idOfFile} from '../stragglerscan.ts';
import {finishOf} from '../pool/give.ts';
import {handItem} from '../pool/store.ts';
export function reportChildren(pane:Pane,all:Pane[],now:number,runs?:readonly string[]){
 const rows=subagentsOfAll(all,now,Infinity)(pane).filter(r=>!r.ended);
 return living(rows,all,runs,now,file=>{try{return statSync(file).mtimeMs;}catch{return undefined;}}).live.length>0;
}
export class NoTowerYet extends Error {}
export const TOWER_WAIT_MS=15*60000;

/** The lease supplies evidence only. A give is never released into the ordinary pool. */
export function recoveredGive(dir:string,key:string,it:Item,copy:Record<string,unknown>|undefined,cars:readonly string[],place:Where|undefined,now:number){
 const f=it.from,c=it.claim;
 if(!c||!f?.give||f.finished||f.ending)return;
 const open=copy&&copy.status!=='deleted'&&copy.status!=='completed';
 const inCar=!!cars.length||!!place;
 const carHeld=inFlight(place)||undefined,carBack=place?.is==='back'?backWord(place):undefined;
 let finished:ReturnType<typeof finishOf>|undefined;
 if(!open&&(!inCar||place?.is==='landed')){
  if(copy?.status==='completed')try{finished=finishOf(copy);}catch(e){if(!cars.length)throw e;}
  if(!finished&&cars.length&&place?.is==='landed'&&now-place.at>=DEAD_HOLD_MS)
   finished={branch:'none',sha:'none',review:'car landed',open:'',results:`Landed: ${cars.join(', ')}`};
 }
 if(finished||carHeld!==f.carHeld||carBack!==f.carBack)updateItem(dir,key,it.id,c.n,x=>{
  if(x.from?.finished||x.from?.ending||x.claim?.by!==c.by||JSON.stringify(x.claim.cars)!==JSON.stringify(c.cars))return;
  return {...x,from:{...x.from!,carHeld,carBack,finished}};
 });
}

export interface GiveDeps {box:string; facts:readonly Pick<MainFacts,'session'|'role'|'duty'|'name'|'openedFor'>[];allowed(id:string,opener?:string):boolean;cwd(id:string):string|undefined;tell(id:string,text:string):Promise<unknown>}
export async function giveTick(d:PoolBoxDeps,it:Item,home:(it:Item,why:string)=>Promise<void>){
 const f=it.from!,g=f.give!,dir=d.stateDir,now=d.now(),local=d.reports?.(f.team,f.device),found=findItem(dir,it.id);
 if(!found)return;
 const {key}=found;
 if(it.state==='dropped'||it.state==='done'){
  if(f.recipient&&!f.notified&&(local||d.tellEnded)){
   const who=lineageHead(dir,f.recipient);
   const tell=local?.facts.some(m=>m.session===who)?local.tell:d.tellEnded;
   if(tell){
    const sent=await tell(who,`Give ${it.id} ended: ${JSON.stringify(f.ending)}. Do not continue this claim.`).catch(()=>undefined);
    if(sent==='queued'||sent==='delivered')updateItem(dir,key,it.id,undefined,x=>x.from?.pushId===f.pushId?{...x,from:{...x.from,notified:true}}:undefined);
   }
  }
  if(f.reported===undefined&&f.ending){
   if(rosterSender(dir,f)!=='absent')await d.send(f.team,f.device,{op:'refuse',item:it.id,pushId:f.pushId,why:f.ending});
   updateItem(dir,key,it.id,undefined,x=>x.from?.pushId===f.pushId?{...x,from:{...x.from,reported:now}}:undefined);
  }
  return;
 }
 if(it.state!=='claimed'&&it.state!=='open')return;
 // Unreadable is not a verified removal; keep the claim until a roster can be read.
 if(!d.checkReceived&&!f.ending&&rosterSender(dir,f)===undefined)return;
 const no=(d.checkReceived??receivedRefusal)(dir,f,now);
 const end=f.ending??(it.claim&&heldRefusal(no)?undefined:no);
 if(end)return home(it,end);
 if(!local)return;
 const missing=(session?:string)=>{
  const since=it.claim?.at??f.at,out=session&&closeoutOf(dir,session)?.record;
  const rec=session?readRecords(dir).find(r=>idOfFile(r.record.file)===session)?.record:undefined;
  if(rec?.park&&rec.park.session===session&&holdsPark(rec.park,now))return present();
  if(f.carBack)return home(it,`its car came back: ${f.carBack}`);
  if((out&&out.at>=since&&out.step==='closed'&&out.taken?.how!=='reopen')||(rec?.wrapped!==undefined&&rec.wrapped>=since))return home(it,'its main closed');
  const gap=Math.max(0,now-(f.missingSince??now)),absentMs=(f.absentMs??0)+(gap<=180000?gap:0);
  if(absentMs>=OPENING_MS)return home(it,'its main was absent for 15 minutes');
  updateItem(dir,key,it.id,it.claim?.n,x=>x.from?.pushId===f.pushId&&!x.from.finished?{...x,from:{...x.from,missingSince:now,absentMs}}:undefined);
 };
 const present=()=>{if(f.missingSince!==undefined)updateItem(dir,key,it.id,it.claim?.n,x=>x.from?.pushId===f.pushId?{...x,from:{...x.from,missingSince:undefined,absentMs:undefined}}:undefined);};
 if(g.line&&!f.granted&&!it.claim)return;
 const targets=local.facts.filter(m=>m.role==='main'&&m.duty!=='worker'&&local.allowed(m.session,m.openedFor));
 const main=it.claim?.by,existing=main&&lineageHead(dir,main);
 if(it.claim){
 const c=it.claim;
 const who=targets.find(m=>m.session===existing);
 if(!f.finished){
  if(!who&&!f.carHeld)return missing(existing);
  if(who){
   present();
   if(who.session!==c.by)handItem(dir,key,it.id,c.n,who.session,now,c.by);
  }
 }
 if(f.finished||f.begun){
 if(f.delivered===2)return;
 if(!f.delivered||f.finished){
 const last=!devicePool(dir)?.some(x=>x.id!==it.id&&x.from?.give&&x.claim?.by===main&&!x.from.finished);
 await d.send(f.team,f.device,{op:f.finished?'finished':'begun',pushId:f.pushId,item:it.id,round:c.n,...(f.finished&&{report:{...f.finished,...(last&&{last:true})}})});
 updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,delivered:f.finished?2:1}}));if(f.finished)return;
 }
 }
 if(!who||c.cars?.length||g.line&&!f.granted)return;
 if(!f.begun&&!f.reminded&&(f.warned===undefined||now-f.warned>=600000)){
 const sent=await local.tell(who.session,`Given ${it.id}: ${it.task.subject}. The ledger imports the claim on this turn. Complete with evidence and metadata.report {branch,sha,review,open}.`);
 if(sent==='queued'||sent==='delivered')updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,warned:now,reminded:f.warned!==undefined}}));
 }
 return;
 }
 const fresh=g.to==='new';
 const original=readRecords(dir).flatMap(({record})=>record.role==='main'&&record.file?[idOfFile(record.file)]:[]).filter(id=>id===g.to||handleOf(local.box,id).startsWith(g.to));
 const targetId=lineageHead(dir,original.length===1?original[0]!:g.to);
 const matches=targets.filter(m=>m.session===targetId||m.name===g.to||handleOf(local.box,m.session).startsWith(g.to));
 if(!fresh&&!matches.length)return missing(targetId);
 if(!fresh&&matches.length>1)return home(it,'no unique report matches the requested main');
 present();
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
 if(fresh){try{await d.open({project:it.project,team:f.team,device:f.device,label:f.label,brief:`${g.brief}\nComplete with evidence and metadata.report {branch,sha,review,open}.`,spec:{label:g.name??it.task.subject,branch:g.branch??'main',model,points:it.task.points??1},claim:{...got,id,key}});}catch(e){
  if(e instanceof NoTowerYet&&d.now()-f.confirmed!<TOWER_WAIT_MS){
   updateItem(dir,key,it.id,got.n,x=>x.claim?.by===id&&!x.claim.imported?{...x,state:'open',claim:undefined,claims:got.n-1}:undefined);return;
  }
  await home(got.item,(e as Error).message);
 }}
 else await giveTick(d,got.item,home);
}

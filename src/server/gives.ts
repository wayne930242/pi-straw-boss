import {mkdirSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readTopic,topicsDir,topicCovers,taskTargets} from '../topic.ts';
import {claimItem,devicePool,findItem,poolKey,updateItem} from '../pool/store.ts';
import type {Pane} from '../herdr.ts';
import {subagentsOfAll} from '../netdata.ts';
import {living} from './living.ts';
import {backWord,inFlight,type Where} from './carplace.ts';
import {receivedRefusal,rosterSender,heldRefusal} from '../pool/target.ts';
import {draining} from '../boxstart.ts';
import {resend,startRefusal} from '../pool/night.ts';
import {nightState} from './boxnight.ts';
import {linksIn,ridingLinks} from '../todo/handed.ts';
import type {Item} from '../pool/rule.ts';
import {handleOf} from './unitstop.ts';
import type {PoolBoxDeps} from './poolbox.ts';
import {readWorkers} from './workeropen.ts';
import type {MainFacts} from '../capacity.ts';
import {OPENING_MS} from '../pool/open.ts';
import {handedOver,lineageHead} from '../pool/lineage.ts';
import {closeoutOf} from '../closeout.ts';
import { readRecords } from '../roles.ts';
import { putAway } from '../waitparking.ts';
import {idOfFile} from '../stragglerscan.ts';
import {finishOf,type GiveObservation,type Finish} from '../pool/give.ts';
import {handItem} from '../pool/store.ts';
import {dropWork} from '../work/store.ts';
export function reportChildren(pane:Pane,all:Pane[],now:number,runs?:readonly string[]){
 const rows=subagentsOfAll(all,now,Infinity)(pane).filter(r=>!r.ended);
 return living(rows,all,runs,now,file=>{try{return statSync(file).mtimeMs;}catch{return undefined;}}).live.length>0;
}
export class NoTowerYet extends Error {}
export const TOWER_WAIT_MS=15*60000;

export interface GiveFacts extends GiveObservation {
 main:'present'|'parked'|'brief'|'absent'|'closed'|'succeeded';
 /** An explicit return, deletion or refusal to open, not an inferred absence. */
 refused?:string;
}
type End={kind:'hold'}|{kind:'finish';report:Finish}|{kind:'home';why:string};

/** The sole decision for the end of a give. See the 120 cells in give-end.test.ts. */
export function giveEnd({car,copy,main,name,reason,report,refused}:GiveFacts):End {
 if(refused)return {kind:'home',why:refused};
 if(car==='flying')return {kind:'hold'};
 const gone=main==='closed'||main==='absent';
 if(copy==='open'&&!gone)return {kind:'hold'};
 if(car==='landed'&&copy!=='open'){
  const landing={branch:'none',sha:'none',review:'car landed',open:'',results:`Landed: ${name}`};
  const combined=report&&{...report,results:`${landing.results}; ${report.results}`};
  return {kind:'finish',report:combined&&Buffer.byteLength(JSON.stringify(combined))<=32000?combined:landing};
 }
 if(copy==='completed'||(copy==='linked'&&car!=='back'&&car!=='unknown')){
  if(!report)throw Error('completed give lacks a report');
  if(car==='back'){
   const note=`${name} came back: ${reason}`;
   const combined={...report,results:`${report.results}; ${note}`};
   return {kind:'finish',report:Buffer.byteLength(JSON.stringify(combined))<=32000?combined:
    {branch:'none',sha:'none',review:'see the original report',open:'',results:note}};
  }
  return {kind:'finish',report};
 }
 if(!gone)return {kind:'hold'};
 const why=car==='back'?`its car came back: ${reason}`:car==='unknown'?`check whether it landed: ${name}`:
  main==='closed'?'its main closed':'its main was absent for 15 minutes';
 return {kind:'home',why};
}

/** The lease supplies evidence only. A give is never released into the ordinary pool. */
export function recoveredGive(dir:string,key:string,it:Item,copy:Record<string,unknown>|undefined,cars:readonly string[],place:Where|undefined){
 const f=it.from,c=it.claim;
 if(!c||!f?.give||f.finished||f.ending)return;
 const car=inFlight(place)?'flying':place?.is==='landed'?'landed':place?.is==='back'?'back':cars.length?'unknown':'none';
 const observed:GiveObservation={car,copy:'none'};
 if(cars.length)observed.name=cars.join(', ');
 else if(place?.slip?.head)observed.name=`car:${place.slip.head}`;
 if(place?.is==='back'){
  observed.reason=backWord(place);
  observed.name=`car:${place.slip.head}`;
 }
 if(!copy||(copy.status==='deleted'&&f.observed?.copy==='completed')){
  // Absence says nothing about the last copy; deletion cannot revoke a completion.
  // A new car result still counts even when the old copy has been tidied away.
  if(!place&&!cars.length&&f.observed&&f.observed.car!=='flying')return;
  if(f.observed){observed.copy=f.observed.copy;observed.report=f.observed.report;}
 }else if(copy.status==='completed'){
  observed.copy=ridingLinks(copy).length?'linked':'completed';
  try{observed.report=finishOf(copy);}catch(e){
   // A handover needs no report. Even after settlement it still names its car.
   const hand=copy.handedOver;
   const name=observed.name??(hand&&typeof hand==='object'&&'to' in hand?linksIn(hand.to).join(', '):undefined);
   if(!name)throw e;
   observed.name=name;
   observed.report={branch:'none',sha:'none',review:'none',open:'',results:car==='landed'?'no report was written':`${name}: no report was written`};
  }
 }else if(copy.status!=='deleted')observed.copy='open';
 if(JSON.stringify(observed)===JSON.stringify(f.observed))return;
 updateItem(dir,key,it.id,c.n,x=>{
  if(x.from?.finished||x.from?.ending||x.claim?.by!==c.by||JSON.stringify(x.claim.cars)!==JSON.stringify(c.cars)||JSON.stringify(x.from?.observed)!==JSON.stringify(f.observed))return;
  return {...x,from:{...x.from!,observed,carHeld:undefined,carBack:undefined}};
 });
}

export interface GiveDeps {box:string; facts:readonly Pick<MainFacts,'session'|'role'|'duty'|'name'|'openedFor'>[];allowed(id:string,opener?:string):boolean;cwd(id:string):string|undefined;tell(id:string,text:string):Promise<unknown>}
export async function giveTick(d:PoolBoxDeps,it:Item,home:(it:Item,why:string)=>Promise<void>,bookUnread?:boolean){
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
 const observation=f.observed??{car:f.carHeld?'flying':f.carBack?'back':'none',copy:'none',reason:f.carBack} as const;
 // Do not apply a look after a concurrent journal event or a handover.
 const settle=async(main:GiveFacts['main'],refused?:string,item=it)=>{
  // The lease keeps no observation while the car book cannot be read: a car may ride unseen. Only a refusal ends the give then.
  if(!refused&&(bookUnread??d.unread?.()))return false;
  const answer=giveEnd({...observation,main,refused});
  if(answer.kind==='hold')return false;
  if(answer.kind==='home')await home(item,answer.why);
  else if(item.claim){
   const done=updateItem(dir,key,item.id,item.claim.n,x=>{
    if(x.from?.ending||x.from?.finished||x.claim?.by!==item.claim?.by||JSON.stringify(x.from?.observed)!==JSON.stringify(f.observed))return;
    return {...x,from:{...x.from!,observed:undefined,finished:answer.report}};
   });
   if(done)await giveTick(d,done,home,bookUnread);
  }
  return true;
 };
 const refuse=async(why:string,item=it)=>{await settle('present',why,item);};
 if(no&&!(it.claim&&heldRefusal(no)))return refuse(no);
 if(f.ending)return refuse(f.ending);
 if(it.state==='claimed'&&!it.claim){
  const why='its claim record is missing';
  d.log('give-claim-missing',{item:it.id,why});return refuse(why);
 }
 if(!local)return;
 if(!f.begun&&!f.finished&&!f.observed?.report&&draining(dir,now))return;
 const missing=(session?:string):GiveFacts['main']=>{
  const since=it.claim?.at??f.at,out=session&&closeoutOf(dir,session)?.record;
  const rec=session?readRecords(dir).find(r=>idOfFile(r.record.file)===session)?.record:undefined;
  if(putAway(rec,now)?.park.session===session){present();return 'parked';}
  if((out&&out.at>=since&&out.step==='closed'&&out.taken?.how!=='reopen')||(rec?.wrapped!==undefined&&rec.wrapped>=since))return 'closed';
  const gap=draining(dir,now)?0:Math.max(0,now-(f.missingSince??now)),absentMs=(f.absentMs??0)+(gap<=180000?gap:0);
  if(absentMs>=OPENING_MS)return 'absent';
  updateItem(dir,key,it.id,it.claim?.n,x=>x.from?.pushId===f.pushId&&!x.from.finished?{...x,from:{...x.from,missingSince:now,absentMs}}:undefined);
  return 'brief';
 };
 const present=()=>{if(f.missingSince!==undefined)updateItem(dir,key,it.id,it.claim?.n,x=>x.from?.pushId===f.pushId?{...x,from:{...x.from,missingSince:undefined,absentMs:undefined}}:undefined);};
 if(g.line&&!f.granted&&!it.claim)return;
 const targets=local.facts.filter(m=>m.role==='main'&&m.duty!=='worker'&&local.allowed(m.session,m.openedFor));
 const main=it.claim?.by,existing=main&&lineageHead(dir,main);
 if(it.claim){
 const c=it.claim;
 const who=targets.find(m=>m.session===existing);
 if(!f.finished){
  if(await settle(who?(who.session===main?'present':'succeeded'):missing(existing)))return;
  if(who){
   present();
   if(who.session!==c.by)handItem(dir,key,it.id,c.n,who.session,now,c.by);
  }
 }
 if(who&&!f.finished&&observation.car==='back'&&observation.copy==='none'&&observation.reason&&f.backTold!==observation.reason){
  await d.send(f.team,f.device,{op:'begun',item:it.id,pushId:f.pushId,round:c.n,back:observation.reason});
  updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,backTold:observation.reason,delivered:1}}));
 }
 if(f.finished||f.begun){
 if(f.delivered===2&&!resend(f.sentFinish,f.gotFinish!==undefined,now))return;
 if(!f.delivered||f.finished){
 const last=!devicePool(dir)?.some(x=>x.id!==it.id&&x.from?.give&&x.claim?.by===main&&!x.from.finished);
 await d.send(f.team,f.device,{op:f.finished?'finished':'begun',pushId:f.pushId,item:it.id,round:c.n,...(f.finished&&{report:{...f.finished,...(last&&{last:true})}})});
 updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,delivered:f.finished?2:1,...(f.finished&&{sentFinish:now})}}));if(f.finished)return;
 }
 }
 if(!who||c.cars?.length||g.line&&!f.granted)return;
 if(!f.begun&&!f.reminded&&(f.warned===undefined||now-f.warned>=600000)){
 const sent=await local.tell(who.session,`Given ${it.id}: ${it.task.subject}. The ledger imports the claim on this turn. Complete with evidence and metadata.report {branch,sha,review,open}.`);
 if(sent==='queued'||sent==='delivered')updateItem(dir,key,it.id,c.n,x=>({...x,from:{...x.from!,warned:now,reminded:f.warned!==undefined}}));
 }
 return;
 }
 const fresh=g.to==='new'&&!g.replaces;
 const models=readWorkers(dir)?.models??[],model=g.model??models[0];
 if(g.to==='new'&&(!model||startRefusal({now,model,models})))return refuse('choose a model in workers.models');
 const records=readRecords(dir).filter(({record})=>record.role==='main'&&record.file);
 const query=g.replaces??g.to,original=records.map(({record})=>idOfFile(record.file)).filter(id=>id===query||handleOf(local.box,id).startsWith(query));
 // The temporary heir mark is written *before* delivery. Wait for the permanent handover, not a reversible offer.
 const pin=f.switching,successor=pin&&(pin.to??records.find(({record})=>idOfFile(record.file)===pin.id)?.record.handedOver?.to);
 if(pin&&!successor){if(!targets.some(m=>m.session===pin.id))await settle(missing(pin.id));else present();return;}
 const targetId=lineageHead(dir,successor??(original.length===1?original[0]!:query));
 const matches=targets.filter(m=>(m.session===targetId||!pin&&(m.name===query||handleOf(local.box,m.session).startsWith(query)))&&!handedOver(dir,m.session));
 if(!fresh&&!matches.length){
  await settle(missing(targetId));
  return;
 }
 if(!fresh&&matches.length>1)return refuse('no unique report matches the requested main');
 present();
 if(!fresh){
 const target=matches[0]!;
 if(g.replaces&&target.duty==='standing')return refuse('the duty cannot switch a standing main');
 if(!g.urgent&&(!g.replaces||successor)&&nightState(dir).sent.some(r=>!r.message.ended&&(r.message.main===handleOf(local.box,target.session)||pin&&r.message.main===handleOf(local.box,pin.id))))return;
 const topic=readTopic(topicsDir(dir),target.session),cwd=local.cwd(target.session),paths=taskTargets({...it.task},it.project);
 if((target.duty&&target.duty!=='coordinator'&&target.duty!=='standing')||!(paths.length?paths:[it.project]).every(path=>topic?topicCovers(topic,path):cwd&&poolKey(cwd).project===poolKey(path).project))return refuse('the report does not cover this task or its project');
 }
 // An unrelated rotation can win while the switch waits. Keep the request on that lineage, not the old name.
 if(g.replaces&&(!pin||!pin.to&&readTopic(topicsDir(dir),targetId)?.pick?.model!==model)){
  const id=matches[0]!.session;
  updateItem(dir,key,it.id,undefined,x=>x.state==='open'&&x.from?.pushId===f.pushId&&x.from.switching?.id===pin?.id&&!x.from.switching?.to?{...x,from:{...x.from,switching:{id,why:'switch: waiting for handover'}}}:undefined);
  return;
 }
 if(g.files?.length){const folder=join(dir,'give-files',it.id,f.pushId);mkdirSync(folder,{recursive:true,mode:0o700});for(const file of g.files){const path=join(folder,file.name);try{writeFileSync(path,file.text,{flag:'wx',mode:0o400});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST'||readFileSync(path,'utf8')!==file.text)throw e;}}
 updateItem(dir,key,it.id,undefined,x=>({...x,task:{...x.task,metadata:{...x.task.metadata,files:folder}}}));}
 const id=fresh?randomUUID():matches[0]!.session,got=claimItem(dir,key,it.id,{by:id,give:f.pushId,now,checkReceived:d.checkReceived,...(fresh&&{opening:now+OPENING_MS})});
 if('refusal' in got)return;
 if(fresh){try{await d.open({project:it.project,team:f.team,device:f.device,label:f.label,brief:`${g.brief}\nComplete with evidence and metadata.report {branch,sha,review,open}.`,spec:{label:g.name??it.task.subject,branch:g.branch??'main',model,points:it.task.points??1},claim:{...got,id,key}});}catch(e){
  dropWork(dir,id);
  if(e instanceof NoTowerYet&&d.now()-f.confirmed!<TOWER_WAIT_MS){
   updateItem(dir,key,it.id,got.n,x=>x.claim?.by===id&&!x.claim.imported?{...x,state:'open',claim:undefined,claims:got.n-1}:undefined);return;
  }
  await refuse((e as Error).message,got.item);
 }}
 else await giveTick(d,got.item,home,bookUnread);
}

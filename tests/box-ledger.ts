import './pkg-loader.ts';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {join} from 'node:path';
import {attachReal} from './ledger-real.ts';
import {registerPoolFence} from '../src/pool/fence.ts';
import {importGives} from '../src/pool/giveimport.ts';
import {mainFacts} from '../src/server/capops.ts';
import {LinkStore} from '../src/link/store.ts';
import {writeFileSync} from 'node:fs';
import {writeHold} from '../src/hold.ts';
import {alice,bob,carol,writeDevice,writeTeam,rosterOf,TEAM_HEX} from './link/holder-world.ts';
export const deskId=bob.id,team=TEAM_HEX;
const source=join(import.meta.dirname,'../node_modules/pi-todo-ledger');
export function giveWorld(dir:string,now:()=>number,mains:string[]){
 const store=new LinkStore(join(dir,'link'));writeDevice(store,alice,'box');
 function trust(level='dispatch',models:string[]=[]){writeFileSync(join(dir,'config.json'),JSON.stringify({link:{trust:{[deskId]:level}},workers:{models}}));}
 function roster(member=true){writeTeam(store,rosterOf(member?['bob']:[]),alice);}
 roster();trust();
 const hold=()=>writeHold(join(dir,'capacity'),{v:1,at:now(),held:{team,device:carol.id,label:'other',short:'other',by:'third',byName:'third',since:now()}});
 function facts(){
  const sessions=mains.map(id=>({id,name:id,herdrLocation:{status:'ok',paneId:id,workspace:{id:'w',label:'w'},tab:{id:'t',label:'t'}}}));
  const ps=mains.map(pane_id=>({pane_id,workspace_id:'w',tab_id:'t',tokens:{sb_role:'main'},agent:'pi',agent_status:'idle'}));
  return mainFacts(sessions,ps,dir,now(),()=>undefined);
 }
 return {facts,hold,trust,roster};
}
/** Import, guard, commit, changed events and receipts belong to the installed ledger. */
export async function boxLedger(guiDir:string,project:string,session:string,now:()=>number){
 const events=new EventEmitter(),tools=new Map();
 const {branch}=await attachReal({id:session,tools,on:events.on.bind(events),emit:events.emit.bind(events)} as never,join(guiDir,'sessions'),project,source);
 const kit={pi:{events},cfg:{now,cwd:()=>project},guiDir,me:()=>session,s:{branch}} as never;
 registerPoolFence(kit);
 const execute=async(args:Record<string,unknown>)=>{const res=await tools.get('todo').execute('give-ledger',args);assert.ok(!res.isError&&!res.details?.error,JSON.stringify(res.content));return res.details;};
 let receipt:Promise<{ok:boolean;refusal?:string}>|undefined;
 events.on('todo:import',r=>{receipt=r.out;});
 return {begin:async()=>{await importGives(kit,deskId);const reply=await receipt;assert.ok(reply?.ok,reply?.refusal??'no receipt');},execute,branch};
}

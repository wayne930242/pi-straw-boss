import type {Kit} from '../state.ts';
import {claimFile,devicePool,findItem,updateItem} from './store.ts';
import {draining} from '../boxstart.ts';
import {importClaim} from './claim-import.ts';
import {receivedRefusal,heldRefusal} from './target.ts';

/** Reusing the same claim file after a lost reply replays the ledger receipt, not the todo. */
export async function importGives({guiDir,me,cfg,pi}:Kit,delegate:string){
 const by=me();
 for(const it of devicePool(guiDir)??[]){
 const f=it.from,c=it.claim;
 if(!f?.give||f.device!==delegate||!c||c.by!==by||it.state!=='claimed'||f.ending||f.begun||f.finished||(f.give.line&&!f.granted))continue;
 if(draining(guiDir,cfg.now()))return;
 const refusal=receivedRefusal(guiDir,f,cfg.now());if(refusal&&!heldRefusal(refusal))continue;
 const found=findItem(guiDir,it.id);if(!found)continue;
 if(c.imported===undefined){
 const result=await importClaim(pi.events,by,it.task.subject,{item:it.id,claim:c.n,path:claimFile(guiDir,found.key,it.id,c.n)});
 if(!('todo' in result.details)&&!result.text.includes('verified the receipt'))continue;
 }
 updateItem(guiDir,found.key,it.id,c.n,x=>x.claim?.by===by&&x.from?.pushId===f.pushId?{...x,claim:{...x.claim,imported:cfg.now()},from:{...x.from,begun:cfg.now()}}:undefined);
 }
}

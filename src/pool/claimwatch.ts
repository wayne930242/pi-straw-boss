import type {Kit} from '../state.ts';
import {claimCommands,claimIds,claimParts,ticketPattern} from './night.ts';
import {draining} from '../boxstart.ts';
import {reportedClaim} from './tickets.ts';
import {poolKey,storeOf} from './store.ts';

// ttt records a user, not a pi session. Compare the bound records on either side of
// this tool call. A re-claim by the same account need not write anything at all.
export function userClaims(cwd:string){
 const ids=new Set<string>();
 try{
  const store=storeOf(poolKey(cwd).project),binding=store.info()?.binding;
  if(binding)for(const {remote,local} of store.list({reach:true}).records){
   if(remote?.source===binding.source&&binding.targets.includes(remote.target)&&local.state==='claimed'&&local.holder?.kind==='user')ids.add(remote.id.toUpperCase());
  }
 }catch{/* A local board or an unbound workspace has only the tracker result. */}
 return ids;
}
export function confirmedIds(cmd:unknown,output:string,before?:Set<string>,after?:Set<string>){
 const ids=new Set(claimIds(cmd,output));
 if(before&&after&&claimParts(cmd).length&&!/❌|⚠|not claimed|refused/i.test(output)){
  const named=claimCommands(cmd);
  const added=[...after].filter(id=>!before.has(id));
  if(named.length){for(const id of added)if(named.includes(id))ids.add(id);}
  else if(!ids.size&&added.length===1)ids.add(added[0]!);
 }
 return [...ids];
}
export function watchClaims({pi,guiDir,cfg}:Kit,active:()=>boolean,report:(id:string)=>Promise<string|undefined>){
 const pending=new Map<string,{cwd:string;before:Set<string>}>();
 pi.on('tool_call',(e,ctx)=>{
  if(!active())return;
  const p=e.input as Record<string,unknown>,cmd=e.toolName==='bash'?p.command:undefined;
  const blocked=(claimParts(cmd).length||e.toolName==='team_work'&&p.action==='start')&&draining(guiDir,cfg.now());
  if(blocked)return {block:true,reason:blocked};
  const ticket=cmd?claimCommands(cmd).find(id=>reportedClaim(guiDir,id)):e.toolName==='team_work'&&p.action==='start'?p.ticket:undefined;
  if(typeof ticket==='string'&&reportedClaim(guiDir,ticket))return {block:true,reason:`A box already claimed ${ticket}. Read the box report.`};
  if(claimParts(cmd).length){const cwd=ctx.cwd??cfg.cwd();pending.set(e.toolCallId,{cwd,before:userClaims(cwd)});}
 });
 pi.on('tool_result',async e=>{
  const start=pending.get(e.toolCallId);pending.delete(e.toolCallId);
  if(!active()||(e.isError&&e.toolName!=='bash')||!['pool','team_work','bash'].includes(e.toolName))return;
  const p=e.input as Record<string,unknown>,detail=e.details as Record<string,unknown>|undefined;
  const tickets=e.toolName==='bash'?confirmedIds(p.command,e.content.map(c=>c.type==='text'?c.text:'').join('\n'),start?.before,start&&userClaims(start.cwd)):[e.toolName==='team_work'?detail?.claimed===true&&detail.action==='start'&&detail.ticket:p.action==='claim'&&detail?.ticket];
  const lost:string[]=[];
  for(const ticket of tickets)if(typeof ticket==='string'&&ticketPattern.test(ticket)){
   const answer=await report(ticket);if(answer?.startsWith('Stop '))lost.push(answer);
  }
  if(lost.length)return {content:[...e.content,{type:'text' as const,text:lost.join('\n')}],isError:true};
 });
}

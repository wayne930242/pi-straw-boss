export interface AwayFacts {
 capable:boolean; free:boolean; missing:number; looks:number; silent?:number; vacant?:number;
 woken?:boolean; frozen?:boolean; dead?:boolean; open?:boolean; revived?:boolean; restart?:boolean;
}
const minute=60000;
export function advance(elapsed:number,last:number|undefined,now:number){
 const gap=now-(last??now);
 return elapsed+(gap>0&&gap<=3*minute?gap:0);
}
export function awayFor(f:AwayFacts):{kind:'stay'|'revive'}|{kind:'wake';reason:string}{
 const reason=f.missing>=5*minute&&f.looks>=2?'controller not heard for five minutes':
  (f.vacant??0)>=5*minute?'duty seat vacant for five minutes':(f.silent??0)>=30*minute?'duty silent for thirty minutes':undefined;
 if(!f.capable)return {kind:'stay'};
 if(f.dead)return {kind:(f.restart||reason)&&f.open&&!f.revived?'revive':'stay'};
 if(!reason)return {kind:'stay'};
 return f.free&&!f.frozen&&!f.woken?{kind:'wake',reason}:{kind:'stay'};
}
export const resend=(sent:number|undefined,got:boolean,now:number)=>!got&&(sent===undefined||now-sent>=10*minute);
export function ruleText(text:unknown){
 if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>1024)throw Error('A pickup rule needs 1–1024 bytes of text');
 return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').trim();
}
export const ticketPattern=/^[a-zA-Z0-9_#./-]{1,120}$/;
export interface Candidate extends AwayFacts {
 id:string;rest:number;offset?:number;exclude?:boolean;wake?:number;tries?:number;ended?:boolean;failures?:number;retryAt?:number;reserved?:number;
}
export function chooseNight(rows:Candidate[],now:number,room:number){
 const ordered=[...rows].sort((a,b)=>a.rest-b.rest||a.id.localeCompare(b.id));
 for(const r of ordered)if(awayFor(r).kind==='revive'&&(r.failures??0)<3&&(r.retryAt??0)<=now)return {kind:'revive' as const,id:r.id};
 const reserved=rows.filter(r=>r.reserved!==undefined&&now-r.reserved<10*minute&&!r.ended).length;
 if(room-reserved<1)return;
 for(const r of ordered){
  if(r.exclude||r.dead)continue;
  const delay=r.wake===undefined?(r.offset??0)*minute:0;
  const action=awayFor({...r,missing:r.missing-delay,vacant:(r.vacant??0)-delay,silent:(r.silent??0)-delay});
  if(action.kind!=='wake')continue;
  if(!r.ended&&r.wake!==undefined&&now-r.wake<(r.tries===1?60:120)*minute)continue;
  return {...action,id:r.id};
 }
}
export const firstClaim=(a:number,one:string,b:number,two:string)=>a<b||a===b&&one<two;
const id=/^[a-z][a-z0-9_]*-\d+$/i;
export function claimCommands(value:unknown){
 if(typeof value!=='string')return [];
 const ids=new Set<string>();
 for(const part of value.split(/[;&|\n]/)){
  const words=part.replace(/["']/g,'').trim().split(/\s+/),i=words.findIndex(w=>/(^|\/)ttt$/.test(w));
  if(i<0||!['claim','start','work-on'].includes(words[i+1]!)||words.some(w=>['--dry-run','--help','-h','next'].includes(w)))continue;
  for(const w of words.slice(i+2))if(id.test(w))ids.add(w.toUpperCase());
 }
 return [...ids];
}
export function claimIds(command:unknown,output:string){
 const requested=new Set(claimCommands(command)),found=new Set<string>();
 const add=(s:unknown)=>{if(typeof s==='string'&&requested.has(s.toUpperCase()))found.add(s.toUpperCase());};
 const text=output.replace(/\x1b\[[0-9;]*m/g,'');
 for(const line of text.split('\n'))add(/^\s*(?:👷\s+|(?:✅\s*)?(?:claimed|started)[: ]+)([\w-]+)(?:\s|:|$)/i.exec(line)?.[1]);
 for(const s of [text,...text.split('\n')])if(s.trimStart().startsWith('{'))try{
  const obj=JSON.parse(s),data=obj.data??obj;if(data.dryRun)continue;
  for(const key of ['claimed','alreadyInProgress'])if(Array.isArray(data[key]))for(const t of data[key])add(t?.id??t);
 }catch{/* plain output */}
 return [...found];
}

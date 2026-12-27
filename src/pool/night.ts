export const MAX_DRAIN=4*3600000;
export interface StartFacts {now:number;until?:number;held?:boolean;frozen?:boolean;paused?:boolean;pickup?:boolean;model?:string;models?:readonly string[]}
/** Callers supply only the restrictions of this kind of start. Never use this to revoke running work. */
export function startRefusal(f:StartFacts){
 if(f.until!==undefined&&f.until>f.now)return `box draining until ${new Date(f.until).toISOString()}`;
 if(f.held)return "this computer is held by another controller: its capacity is that device's";
 if(f.frozen)return 'pickup frozen';
 if(f.paused)return 'main paused';
 if(f.pickup===false)return 'tower-mode refuses pickup';
 if(f.model!==undefined&&!f.models?.includes(f.model))return 'choose a model in workers.models';
 return undefined;
}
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
 return f.free&&!startRefusal({now:0,frozen:f.frozen})&&!f.woken?{kind:'wake',reason}:{kind:'stay'};
}
export const resend=(sent:number|undefined,got:boolean,now:number)=>!got&&(sent===undefined||now-sent>=10*minute);
export function ruleText(text:unknown){
 if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>1024)throw Error('A pickup rule needs 1–1024 bytes of text');
 return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').trim();
}
export const ticketPattern=/^[a-zA-Z0-9_#./-]{1,120}$/;
export interface Candidate extends AwayFacts {
 id:string;rest:number;lastAsked?:boolean;deferUntil?:number;offset?:number;exclude?:boolean;wake?:number;tries?:number;ended?:boolean;failures?:number;retryAt?:number;reserved?:number;
}
export function chooseNight(rows:Candidate[],now:number,room:number){
 const ordered=[...rows].sort((a,b)=>Number(!!a.lastAsked)-Number(!!b.lastAsked)||a.rest-b.rest||a.id.localeCompare(b.id));
 for(const r of ordered)if(awayFor(r).kind==='revive'&&(r.failures??0)<3&&(r.retryAt??0)<=now)return {kind:'revive' as const,id:r.id};
 const reserved=rows.filter(r=>r.reserved!==undefined&&now-r.reserved<10*minute&&!r.ended).length;
 if(room-reserved<1)return;
 for(const r of ordered){
  if(r.exclude||r.dead||(r.deferUntil??0)>now)continue;
  const delay=r.wake===undefined?(r.offset??0)*minute:0;
  const action=awayFor({...r,missing:r.missing-delay,vacant:(r.vacant??0)-delay,silent:(r.silent??0)-delay});
  if(action.kind!=='wake')continue;
  if(!r.ended&&r.wake!==undefined&&now-r.wake<30*minute)continue;
  return {...action,id:r.id};
 }
}
export const firstClaim=(a:number,one:string,b:number,two:string)=>a<b||a===b&&one<two;
const id=/^[a-z][a-z0-9_]*-\d+$/i;
export function claimParts(value:unknown){
 if(typeof value!=='string')return [];
 return value.replace(/\\\r?\n/g,' ').split(/[;&|\n]/).flatMap(part=>{
  const words=part.replace(/["'()]/g,' ').trim().split(/\s+/),i=words.findIndex(w=>/(^|\/)ttt$/.test(w));
  if(i<0||words.some(w=>['--dry-run','--help','-h','next'].includes(w)))return [];
  const args=words.slice(i+1).filter(s=>s!=='--json');
  return ['claim','start','work-on'].includes(args[0]!)?[args.slice(1)]:[];
 });
}
export const claimCommands=(value:unknown)=>[...new Set(claimParts(value).flat().filter(w=>id.test(w)).map(s=>s.toUpperCase()))];
export function claimIds(command:unknown,output:string){
 const parts=claimParts(command);if(!parts.length)return [];
 const requested=new Set(claimCommands(command)),found=new Set<string>();
 const add=(s:unknown)=>{if(typeof s==='string'&&id.test(s)&&(!requested.size||requested.has(s.toUpperCase())))found.add(s.toUpperCase());};
 const text=output.replace(/\x1b\[[0-9;]*m/g,'');
 const header=text.split(/═{3,}/,1)[0]!;
 for(const line of header.split('\n'))add(/^\s*Local:\s+([\w-]+)\s+→\s+in-progress\b/i.exec(line)?.[1]);
 // Accept a full task header or the first line of a truncated header, never prose inside a task.
 const lines=text.split('\n');
 for(const [i,line] of lines.entries())if(i===0||/^═{3,}/.test(lines[i-1]!))add(/^\s*👷\s+([\w-]+):/.exec(line)?.[1]);
 if(parts.length===1&&!/❌|⚠|not claimed|refused/i.test(text)&&/^Next: bun type-check && bun lint\s*$/m.test(text))for(const ticket of requested)add(ticket);
 for(const s of [header,...header.split('\n')])if(s.trimStart().startsWith('{'))try{
  const obj=JSON.parse(s),data=obj.data??obj;if(data.dryRun)continue;
  for(const key of ['claimed','alreadyInProgress'])if(Array.isArray(data[key]))for(const t of data[key])add(t?.id??t);
 }catch{/* plain output */}
 return [...found];
}

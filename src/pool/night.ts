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

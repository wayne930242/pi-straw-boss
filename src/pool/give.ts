import type {PoolWire} from '../link/pool.ts';
import type {Item} from './rule.ts';

export interface Give {to:string;replaces?:string;brief:string;urgent?:true;name?:string;model?:string;branch?:string;base?:string;limits?:string;files?:{name:string;text:string}[];line?:string;est?:string;cap?:string}
export interface Finish {branch:string;sha:string;review:string;open:string;results:string;last?:true}
export interface GiveObservation {
 car:'none'|'flying'|'landed'|'back'|'unknown';
 copy:'none'|'open'|'linked'|'completed';
 name?:string; reason?:string; report?:Finish;
}
export interface Progress { switching?:{id:string;why:string;to?:string;failures?:number;retryAt?:number;announced?:string}; backTold?:string;sentFinish?:number;gotFinish?:number;observed?:GiveObservation; missingSince?:number; absentMs?:number; carBack?:string; carHeld?:boolean; reminded?:boolean; ending?:string; recipient?:string; notified?:boolean; give?:Give; round?:number; begun?:number; finished?:Finish; warned?:number; delivered?:number; pending?:'accept'|'return'; reason?:string; turn?:string; online?:number; seen?:number; granted?:number}
type Fields=Record<string,unknown>;
const object=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&!Array.isArray(v);
const required=(p:Fields,k:string)=>{const value=p[k];if(typeof value!=='string'||!value.trim())throw Error(`missing ${k}`);return value.trim();};
export function giveOf(p:Fields):Give{
 const g:Give={to:required(p,'to'),brief:required(p,'brief'),...(p.urgent===true&&{urgent:true})};
 for(const key of ['name','model','replaces','branch','base','limits','line','est','cap'] as const)if(p[key]!==undefined)g[key]=required(p,key);
 if(g.to.length>100||Buffer.byteLength(g.brief)>30000)throw Error('give target or brief too large');
 if(g.base&&!/^[a-f0-9]{40}$/.test(g.base))throw Error('base needs a full SHA');
 if(g.to!=='new'&&(g.model||g.name))throw Error('model and name require to:new');
 if(g.replaces&&(g.to!=='new'||g.replaces==='new'||!g.model||g.name||g.replaces.length>100))throw Error('replaces needs to:new and model; the successor keeps its name');
 if(g.line||g.est||g.cap){if(!g.line||!g.est||!g.cap||!/^[a-z0-9_-]{1,40}$/.test(g.line))throw Error('a turn needs line, est and cap');}
 if(p.files!==undefined){if(!Array.isArray(p.files))throw Error('files is a list');const names=new Set<string>();g.files=[];
 for(const f of p.files){if(!object(f)||typeof f.text!=='string'||typeof f.name!=='string'||!/^[-_a-zA-Z0-9][-_a-zA-Z0-9.]{0,99}$/.test(f.name)||names.has(f.name.toLowerCase()))throw Error('unsafe or repeated file name');names.add(f.name.toLowerCase());g.files.push({name:f.name,text:f.text});if(Buffer.byteLength(JSON.stringify(g))>65536)throw Error(`${f.name} exceeds link size; push a commit instead`);}}
 return g;
}
export const giveRefusal=(from:string,delegate:string|undefined,capable:boolean)=>from!==delegate?'only the delegate may give work':!capable?'that box needs a newer sb':undefined;
export const reportCloseRefusal=(facts:Record<string,boolean|undefined>)=>{const busy=Object.keys(facts).find(k=>facts[k]);return busy?`busy: ${busy}`:undefined;};
export function finishOf(task:Fields):Finish{
 const report=object(task.metadata)&&object(task.metadata.report)?task.metadata.report:{};
 const branch=required(report,'branch'),sha=required(report,'sha'),review=required(report,'review');
 if(sha!=='none'&&!/^[a-f0-9]{7,64}$/i.test(sha))throw Error('report needs sha or none');
 if(typeof report.open!=='string')throw Error('missing report.open (may be empty)');
 const results=Array.isArray(task.evidence)?task.evidence.filter(object).filter(e=>typeof e.command==='string'&&e.command.trim()&&['pass','fail'].includes(String(e.result))).map(e=>`${e.command}: ${e.result}`).join('; '):'';
 const out={branch,sha,review,open:report.open,results:results||required(report,'results')};if(Buffer.byteLength(JSON.stringify(out))>32000)throw Error('report too large');return out;
}
export function verdictFor(it:Item,decision:'accept'|'return',why?:string):PoolWire{
 const a=it.away;if(!a?.give||!a.finished||it.state!=='sent')throw Error('no finished give to judge');
 if(decision==='return'&&!why?.trim())throw Error('return needs why');
 return {op:'verdict',pushId:a.pushId,item:it.id,round:a.round??1,decision,...(why&&{why})};
}
/** Round fences are stored with the push, so replay after either process restarts is harmless. */
export function applyGive(it:Item,m:PoolWire,from:string,now:number):Item|undefined{
 if(m.item!==it.id||!('round' in m))return;
 const a=it.away,f=it.from;
 if(m.op==='line'&&a?.give&&it.state==='sent'&&!a.give.line&&!a.finished&&a.device===from&&a.pushId===m.pushId&&m.round===(a.round??1))return {...it,away:{...a,give:{...a.give,line:m.line,est:m.est,cap:m.cap,to:m.name}}};
 if(m.op==='begun'||m.op==='finished'){
 if(it.state!=='sent'||!a?.give||a.device!==from||a.pushId!==m.pushId||(a.round??1)!==m.round||a.finished)return;
 if(m.op==='begun')return a.begun&&(!m.back||a.carBack===m.back)?undefined:{...it,away:{...a,begun:a.begun??now,...(m.back&&{carBack:m.back})}};
 if(!m.report)return;return {...it,away:{...a,begun:a.begun??now,finished:m.report}};
 }
 if(m.op==='grant'&&f?.give?.line&&f.device===from&&f.pushId===m.pushId&&(f.round??1)===m.round&&!f.granted)return {...it,from:{...f,granted:now}};
 if(m.op!=='verdict'||!f?.give||!f.finished||it.state!=='claimed'||it.claim?.n!==m.round||f.device!==from||f.pushId!==m.pushId)return;
 if(m.decision==='accept')return {...it,state:'done',claim:undefined,runs:it.runs+1,last:{at:now,outcome:'done',by:it.claim.by},from:{...f,reported:now,recipient:it.claim.by,ending:'the duty accepted your report'}};
 if(!m.why?.trim())return;
 return {...it,state:'open',claim:undefined,task:{...it.task,uid:undefined,evidence:undefined,description:`${f.give.brief}\nReturned: ${m.why}`},from:{...f,give:{...f.give,to:it.claim.by,model:undefined,name:undefined,replaces:undefined},switching:undefined,round:m.round+1,backTold:undefined,sentFinish:undefined,gotFinish:undefined,observed:undefined,missingSince:undefined,absentMs:undefined,carBack:undefined,carHeld:undefined,warned:undefined,reminded:undefined,begun:undefined,finished:undefined,delivered:undefined,granted:undefined}};
}

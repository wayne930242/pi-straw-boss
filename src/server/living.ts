import type {Pane} from '../herdr.ts';
import type {Row} from '../netdata.ts';

/** A restored pane alone is not a live worker. Keep an unreadable child or one with fresh activity, an active host run or a live pane. */
export function living(rows:Row[],ps:readonly Pane[],runs:readonly string[]|undefined,now:number,mtime:(file:string)=>number|undefined){
 const proven=(r:Row)=>r.mark==='working'||ps.find(p=>p.pane_id===r.pane)?.tokens?.piha_delegated_v1==='live'||(r.id!==undefined&&runs?.includes(r.id));
 const dead=rows.filter(r=>{
  if(proven(r)||!r.file)return false;
  const at=mtime(r.file);return at!==undefined&&now-at>=86400000;
 });
 return {live:rows.filter(r=>!dead.includes(r)),dead};
}

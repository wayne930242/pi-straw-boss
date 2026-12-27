import {join} from 'node:path';
import {claimLine,markClaimTold} from './boxnight.ts';
import {digestId,seatDigest,type DigestMarks,type Reports} from '../link/reports.ts';
import {restrictLabel} from '../link/text.ts';
import {devicePool,findItem,updateItem} from '../pool/store.ts';
import {readReportMarks,saveReportMarks} from './boxnotice.ts';

type Sample={device:string;label:string;reports:Reports;at:number};
/** The minute look calls this with the seat it just verified. A failed post retains all unsent lines. */
export function switchReceipts(dir:string,duty:string,device:string,reports:Reports){
 const marks:DigestMarks=readReportMarks(join(dir,'capacity')).digest??[];
 const sent=new Map(marks).get(`${device}:${duty}`)?.lines;
 return reports.rows.flatMap(row=>{
  if(!row.stop?.startsWith('switch notice: '))return [];
  const id=digestId(`${row.handle} ${row.stop}`);
  return sent?.includes(id)?[{main:row.handle,token:`switch:${id}`}]:[];
 });
}
export function seatReporter(dir:string){
 const folder=join(dir,'capacity');
 const digest=seatDigest(readReportMarks(folder).digest,marks=>saveReportMarks(folder,{digest:marks}));
 return async function tellSeat(duty:string,now:number,{device,label,reports:p,at}:Sample,post:((text:string)=>Promise<boolean>|undefined)|undefined,batch?:(text:string,commit:()=>void)=>void,self?:Extract<import('../link/pool.ts').PoolWire,{op:'self'}>){
  if(now-at>180000)return;
  const events=self?[claimLine(self)]:(devicePool(dir)??[]).flatMap(it=>{
   const a=it.away;
   if(!a?.give||a.device!==device||it.state!=='sent'){
    const last=it.history.at(-1);
    return it.device?.give&&last?.what==='returned'&&last.by===label?[`${it.id} refused: ${last.why}`]:[];
   }
   if(p.sb&&!a.begun&&at!==(a.seen??0)){
    const rec=findItem(dir,it.id),elapsed=Math.max(0,at-(a.seen??a.acked??a.at));
    if(rec)updateItem(dir,rec.key,it.id,undefined,x=>x.away?.pushId===a.pushId?{...x,away:{...x.away,seen:at,online:(a.online??0)+(elapsed<=180000?elapsed:0)}}:undefined);
   }
   if(a.finished)return [`${it.id} #${a.round} finished ${a.finished.last?'(last item) ':''}${a.finished.branch}@${a.finished.sha}: ${a.finished.results}; review ${a.finished.review}; open ${a.finished.open}`];
   if(a.carBack)return [`${it.id} #${a.round} car came back: ${a.carBack}; main still holds the work`];
   if(!a.begun&&(a.online??0)>=900000)return [`${it.id} #${a.round} not begun`];
   return a.reason?[`${it.id} #${a.round} returned: ${a.reason}`]:[];
  });
  let commit:(()=>void)|undefined;
  const text=digest(`${device}${self?'-'+self.pushId:''}:${duty}`,now,[...events,...p.rows.flatMap(r=>r.stop?.startsWith('switch notice: ')?[`${r.handle} ${r.stop}`]:[]),...(p.warning?[p.warning]:[]),...p.rows.filter(r=>r.idle).map(r=>`${r.handle} idle since ${new Date(r.idle!).toISOString()}`),...(p.closed??[]).map(h=>`${h} stayed closed after restart`),...(p.missing??[]).map(h=>`${h} absent`),...(p.undelivered??[]).map(h=>`${h} absent: nobody received the answer`)],ack=>commit=ack);
  if(!text||!commit)return;
  const line=`${JSON.stringify(restrictLabel(label))}: ${text}. Read board_read {only:"boxes"}.`;
  const accepted=()=>{commit!();if(self)markClaimTold(dir,device,self);};
  if(batch)batch(line,accepted);else if(await post?.(line))accepted();
 };
}

import {timeBlocked} from '../pool/timeblock.ts';
import type { Item } from '../pool/rule.ts';
import { tierOf, isTier, type Tier } from '../priority.ts';
import {stripVTControlCharacters} from 'node:util';
import {clean} from '../boardtext.ts';
const title=(s:string)=>clean(stripVTControlCharacters(s),120);
import { CanonError } from './canon.ts';
export interface PoolHeadline {id:string;what:string;points:number;priority:Tier;waits:string[]}
export interface PoolReport {count:number;items?:PoolHeadline[]}
export const POOL_LIST='pool.list';
export function poolHeadlines(items: readonly Item[], trust:string,now=Date.now()):PoolReport {
 // A dispatched item reaches no peer, nor its count (A1, 「維持現在的範圍」); nor does a ticket record, which no teammate may pull (the boss, 12/12: 「拿掉，隊友只看得到能拉的項目」).
 const open=items.filter(i=>i.state==='open' && !i.dispatch && !i.source); return trust!=='dispatch' ? {count:open.length} : {count:open.length,items:open.slice(0,12).map(i=>({id:i.id,what:title(i.task.subject),points:i.task.points??1,priority:tierOf(i.task.metadata?.priority),waits:[...(i.after?.length?['item']:[]),...(timeBlocked(i.until,now)?['time']:[])]}))};
}
export function readPoolReport(raw:string):PoolReport {
 if(Buffer.byteLength(raw)>16_384) throw new CanonError('pool report too large'); const p=JSON.parse(raw);
 if(!p || !Number.isSafeInteger(p.count)||p.count<0) throw new CanonError('invalid pool count'); if(p.items===undefined)return {count:p.count};
 if(!Array.isArray(p.items)||p.items.length>12||p.items.length>p.count) throw new CanonError('invalid pool rows');
 return {count:p.count,items:p.items.map((r:PoolHeadline)=>{ if(!r || typeof r.id!=='string'||!/^p_[a-z2-7]{10}$/.test(r.id)||typeof r.what!=='string'||!Number.isFinite(r.points)||r.points<0||r.points>10||!isTier(r.priority)||!Array.isArray(r.waits)||!r.waits.every(k=>['item','time'].includes(k)))throw new CanonError('invalid pool headline'); return {id:r.id,what:title(r.what),points:r.points,priority:r.priority,waits:[...new Set(r.waits)]}; })};
}

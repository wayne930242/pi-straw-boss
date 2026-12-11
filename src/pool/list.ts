import {timeBlocked} from './timeblock.ts';
import { tierOf } from '../priority.ts';
import { devicePool } from './store.ts';
import { urgentProven } from './rule.ts';

export function poolList(dir: string, now: number, all = false, limit = Infinity) {
	const items = devicePool(dir) ?? [], states = new Map(items.map(i => [i.id,i.state]));
	const open = items.filter(i=>i.state==='open'), claimed = items.filter(i=>i.state==='claimed');
	const rows = [...open,...(all ? claimed : [])].sort((a,b)=>Number(urgentProven(b))-Number(urgentProven(a)) || a.posted.at-b.posted.at).slice(0,limit).map(i=>({ id:i.id, ...(timeBlocked(i.until,now) && {blocked:true,until:new Date(i.until!).toISOString()}), what:i.task.subject.slice(0,120), by:i.posted.name ?? i.posted.by, points:i.task.points ?? 1, priority:tierOf(i.task.metadata?.priority), age:`${Math.max(0,Math.floor((now-i.posted.at)/60_000))}m`, ...(i.claim && {holder:i.claim.by}), ...(typeof i.task.metadata?.ticket==='string' && {ticket:i.task.metadata.ticket}), ...(i.after?.length && { waitsOn:i.after.map(id=>`item:${id} ${states.get(id)==='done'?'landed':states.get(id)==='dropped'?'dropped':'open'}`) }) }));
	return {items:rows,counts:{pool:open.length,claimed:claimed.length}};
}

import {timeBlocked} from './timeblock.ts';
import { dirname, join } from 'node:path';
import { capDir, readCaps, readSent } from '../capacity.ts';
import { devicePool } from './store.ts';
import { projectLinks } from './waitstore.ts';
import { itemWaits, manualWait, waitStates } from './waits.ts';
import { waitResolver } from '../server/waitresolve.ts';

export async function readerWaits(boardDir: string, reader: string, now: number) {
	const dir = dirname(boardDir), caps = readCaps(capDir(boardDir),now,true), items = devicePool(dir) ?? [], resolve = waitResolver(dir,caps,items,[]), sent=readSent(join(dir,'pool'));
	const own = caps.find(c=>c.session===reader)?.waits ?? [];
	const todos = await Promise.all(own.map(async w => ({todo:w.id,...(timeBlocked(w.until,now) && {until:new Date(w.until!).toISOString(),blocked:true}),links:(await Promise.all(w.links.map(async link=>{
		const state = await resolve(link), prefix=`wake:${reader}:${w.uid ?? `#${w.id}`}:${link}:`, last=Object.entries(sent).filter(([k])=>k.startsWith(prefix)).sort((a,b)=>b[1]-a[1])[0]?.[0].slice(prefix.length);
		if (w.inferred && state.unknown && !last) return []; return [`${link} ${state.state==='open' && !state.knownOpen && last ? last : state.state}`];
	}))).flat()})));
	const links = projectLinks();
	const mine = items.filter(i => (i.state === 'open' || i.state === 'claimed') && (i.posted.by === `session:${reader}` || i.claim?.by === reader) && (itemWaits(i).length || manualWait(i) || timeBlocked(i.until, now)));
	return [...todos.filter(w => w.links.length || w.blocked), ...mine.map(i => ({ item: i.id,
		...(timeBlocked(i.until, now) && { until: new Date(i.until!).toISOString(), blocked: true }),
		links: waitStates(i, links(i.project)).map(({link, state}) => `${link} ${state}`),
	}))];
}

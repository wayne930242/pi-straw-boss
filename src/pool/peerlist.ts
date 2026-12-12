import {realpath} from 'node:fs/promises';
import {inside} from '../link/routing.ts';
import type {Item} from './rule.ts';
import {poolEnabled, readItems, readPools} from './store.ts';
/** Read only the project folders within this team's binding; the local board never relays another team's report. The open items come through the pool's store; a ticket record is no item a teammate could pull,
 * so it is in neither the headlines nor the count (the boss, 12/12: 「拿掉，隊友只看得到能拉的項目」). */
export async function peerItems(dir:string,bound:string|undefined):Promise<Item[]> {
 if(!bound)return []; const base=await realpath(bound).catch(()=>undefined); if(!base || !poolEnabled(dir))return [];
 return readPools(dir).filter(p=>inside(p.project,base)).flatMap(p=>readItems(dir,p.key).filter(it=>it.state==='open' && !it.dispatch && !it.source));
}

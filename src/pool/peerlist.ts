import {realpath} from 'node:fs/promises';
import {inside} from '../link/routing.ts';
import type {Item} from './rule.ts';
import {poolEnabled, readItems, readPools} from './store.ts';
/** Read only the project folders within this team's binding; the local board never relays another team's report. The open items come through the pool's store. */
export async function peerItems(dir:string,bound:string|undefined):Promise<Item[]> {
 if(!bound)return []; const base=await realpath(bound).catch(()=>undefined); if(!base || !poolEnabled(dir))return [];
 return readPools(dir).filter(p=>inside(p.project,base)).flatMap(p=>readItems(dir,p.key).filter(it=>it.state==='open' && !it.dispatch));
}

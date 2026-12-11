import {readdir,readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {inside} from '../link/routing.ts';
import type {Item} from './rule.ts';
/** Read only the project folders within this team's binding; the local board never relays another team's report. */
export async function peerItems(dir:string,bound:string|undefined):Promise<Item[]> {
 if(!bound)return []; const root=join(dir,'pool'), base=await realpath(bound).catch(()=>undefined); if(!base)return [];
 const config=await readFile(join(dir,'config.json'),'utf8').catch(()=> '{}'); if(JSON.parse(config).pool?.enabled===false)return [];
 const out:Item[]=[];
 for(const key of await readdir(root).catch(()=>[])) { if(!/^[a-f0-9]{16}$/.test(key))continue;
  const pool=join(root,key), project=await readFile(join(pool,'project.json'),'utf8').then(s=>JSON.parse(s).project).catch(()=>undefined);
  if(typeof project!=='string'||!inside(project,base))continue;
  for(const file of await readdir(join(pool,'items')).catch(()=>[])) { if(!/^p_[a-z2-7]{10}\.json$/.test(file))continue; const it:Item|undefined=await readFile(join(pool,'items',file),'utf8').then(s=>JSON.parse(s)).catch(()=>undefined); if(it?.project===project && it.state==='open' && file===it.id+'.json' && typeof it.task?.subject==='string')out.push(it); }
 } return out;
}

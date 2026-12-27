import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {startRefusal} from './pool/night.ts';

/** Shared by the server, the CLI and pi. Only the holder writes this part of the capacity journal. */
export function drainUntil(dir:string,now:number):number|undefined{
 try{
  const until=JSON.parse(readFileSync(join(dir,'capacity','_box.json'),'utf8')).reports?.night?.drain?.until;
  return Number.isSafeInteger(until)&&until>now&&until<=8.64e15?until:undefined;
 }catch{return;}
}
export const draining=(dir:string,now:number)=>startRefusal({now,until:drainUntil(dir,now)});

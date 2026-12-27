import {draining} from '../boxstart.ts';
import {holdsFor} from '../pool/lineage.ts';
import {randomBytes} from 'node:crypto';
import type {LinkHolder} from '../link/holder.ts';
import {findItem,isItemId,poolLinks,readItems} from '../pool/store.ts';
import {claimable,offerRound,type Item} from '../pool/rule.ts';
import {placeItem,type PlaceDeps} from '../pool/place.ts';

/** Neither a list result nor a pull request is a claim. Directed transfers need approval by the poster’s current lineage head. */
export async function pullOp(holder:Pick<LinkHolder,'resolveTeammate'|'capsFor'|'sendPool'|'dispatchPeer'>|undefined,d:PlaceDeps,q:{from:string;device:string;item:string;approve:boolean;duty?:boolean}) {
 if(!holder||!isItemId(q.item))throw new Error('pull needs a pool item id and a linked device');
 const target=holder.resolveTeammate(q.device); if(!target.ok)return target;
 if(!holder.capsFor(target.team,target.id).includes('pool.list'))throw new Error('unknown: the peer does not advertise pool.list');
 const blocked=!q.approve&&draining(d.stateDir,d.now());if(blocked)throw Error(blocked);
 if(!q.approve){await holder.sendPool(target.team,target.id,{op:'pull',item:q.item,pushId:randomBytes(16).toString('hex')});return {ok:true,text:`${q.item}: requested, not claimed. The home checks eligibility; directed work needs its poster’s approval.`};}
 const found=findItem(d.stateDir,q.item),peer=d.targets().find(t=>t.team===target.team&&t.device===target.id);
 if(!found||!peer)throw new Error('no such local item or teammate');
 const allow=(it:Item)=>!it.dispatch && holder.dispatchPeer(peer.device) && it.posted.by.startsWith('session:') && (holdsFor(d.stateDir,it.posted.by.slice(8),q.from)||(q.duty===true&&!peer.attended&&!!it.task.metadata?.ticket)) && !it.device && !it.from && it.kind==='once' && claimable(it,readItems(d.stateDir,found.key),d.now(),it.for?.session,poolLinks(d.stateDir,found.key)) && it.history.some(h=>h.what==='pull'&&h.by===peer.device&&h.why===peer.team&&h.n===offerRound(it));
 if(!allow(found.item))throw new Error('approval requires the home poster, its open claimable item and a current dispatch peer request');
 await placeItem(d,found.key,q.item,peer,undefined,allow);return {ok:true,text:`Approved ${q.item} for ${peer.label}; awaiting the push acknowledgement.`};
}

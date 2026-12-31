import { statSync } from "node:fs";
import { basename, join } from "node:path";
import type { PoolIn, PoolSink } from "../link/holdertypes.ts";
import { inside } from "../link/routing.ts";
import {draining} from '../boxstart.ts';
import {applyGive} from './give.ts';
import { doneText, homeTake, type PoolWire, receivedItem, reverted, targetTake } from "../link/pool.ts";
import { physical } from "../procs/worktree.ts";
import type { Item } from "./rule.ts";
import { archivedHere, findItem, poolEnabled, poolKey, poolLinks, putItem, readItems, readPools, updateItem } from "./store.ts";
import { reservePush, type PushRequest } from "./transfer.ts";

const BOARD_POOL = 24;

// The work pool across devices, its files (docs/specs/2026-12-02-todo-pool.md §8, Phase C): the link holder's sink for pool messages (the home's side of an ack or a refusal, the target's side of a push, a
// confirm or a cancel) and the home's push. Each change is one write under the item's lock (store.ts); the rules are link/pool.ts. An item has one home at a time: the target's copy is offered only after the
// home wrote `sent` and confirmed it.

type Log = (event: string, facts: Record<string, string | number | boolean>) => void;
export interface PoolLinkDeps {
	stateDir: string; now(): number; log: Log;
	/** The folder `team` binds on this computer. */ project(team: string): string | undefined;
	/** Why this computer takes no push from the sender (place.ts), or none. */ refuse?(m: PoolIn): string | undefined;
	giveAllowed?(m:PoolIn):boolean;
	night?(m:PoolIn):PoolWire[];
	contact?(session:string,receipt:boolean):void;
	pullRefusal?(m: PoolIn,it: Item): string | undefined;
	/** A pushed item was confirmed here: it may be offered, and a worker opened for it. */ confirmed?(it: Item): void;
	/** The record of what goes to a machine (server/sentrecord.ts), written before it goes: a throw stops the push. */ sent?: SentNote;
	/** One message to a live session of this computer: a pushed item's poster, told once it is done there. */ tell?(session: string, text: string): void;
}

/** Notes that `it` goes to `to` now; the answer takes the note back. */
export type SentNote = (it: Item, to: { team: string; device: string }, now: number) => () => void;

const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
/** The target's project for a push: the folder its team binds when that is the repository named, else the folder of that name inside it; or why there is none. Either stays inside the bound folder, where
 * each really is (review RV-F003): a symlink that leads out, or the repository above a bound subfolder, is refused. */
export function mapProject(bound: string | undefined, repo: string): { project: string } | { refusal: string } {
	if (!bound) return { refusal: "this computer binds no project for the team" };
	const own = poolKey(bound).project, project = basename(own) === repo ? own : isDir(join(bound, repo)) ? poolKey(join(bound, repo)).project : undefined;
	if (!project) return { refusal: `this computer holds no project ${repo} in the folder its team binds (${basename(own)})` };
	return inside(project, physical(bound)) ? { project } : { refusal: `the project ${repo} there is outside the folder its team binds (${basename(physical(bound))})` };
}

import {lineageHead} from './lineage.ts';
import {peerItems} from './peerlist.ts';
import {claimable, droppedText, offerRound, withHistory as addHistory} from './rule.ts';
export function createPoolLink(d: PoolLinkDeps): PoolSink {
	const reply = (m: PoolWire, op: "ack" | "refuse", why?: string): PoolWire[] => [op === "ack" ? { op, pushId: m.pushId, item: m.item } : { op, pushId: m.pushId, item: m.item, why: why ?? "refused" }];
	function push(m: PoolIn & { message: Extract<PoolWire, { op: "push" }> }): PoolWire[] {
		const msg = m.message, now = d.now();
		if (!poolEnabled(d.stateDir)) return reply(msg, "refuse", "the work pool is off on that computer");
		const no = d.refuse?.(m);
		if (no) return (d.log("pool-push-refused", { item: msg.item, from: m.from.slice(0, 6), why: no.slice(0, 160) }), reply(msg, "refuse", no));
		if(msg.push.give&&!d.giveAllowed?.(m))return reply(msg,'refuse','only the attended dispatch delegate may give work');
		const mapped = mapProject(d.project(m.team), msg.push.repo);
		if ("refusal" in mapped) return reply(msg, "refuse", mapped.refusal);
		// An id is one item on this computer (review RV-F005): one in another pool here is refused, unless it is this same push again.
		const elsewhere = findItem(d.stateDir, msg.item);
		if (!elsewhere && archivedHere(mapped.project, msg.item)) return reply(msg, "refuse", `pool item ${msg.item} ended here before and its record is archived; this computer takes it no more`);
		if (elsewhere && elsewhere.key !== poolKey(mapped.project).key) return elsewhere.item.from?.device === m.from && elsewhere.item.from.pushId === msg.pushId ? reply(msg, "ack") : reply(msg, "refuse", `this computer holds a pool item ${msg.item} already`);
		let out = reply(msg, "ack");
		const fresh = () => receivedItem(msg.push, { item: msg.item, pushId: msg.pushId, team: m.team, device: m.from, label: m.fromLabel, project: mapped.project, now });
		putItem(d.stateDir, mapped.project, msg.item, (was) => {
			if (!was) return fresh();
			if (was.from?.device === m.from && was.from.pushId === msg.pushId) return undefined; // the same push again: acked again
			// An earlier push of it that was taken back, or ran to its end here: the new push replaces it.
			// The work store keeps an ended record ended (docs/specs/2026-12-11-work-store.md §4), so only a copy never confirmed here is replaced.
			if (was.from?.device === m.from && was.from.confirmed === undefined) return fresh();
			out = reply(msg, "refuse", `this computer holds a pool item ${msg.item} already`);
			return undefined;
		});
		d.log("pool-received", { item: msg.item, from: m.from.slice(0, 6), refused: out[0]!.op === "refuse" });
		return out;
	}
	return {
		listing:team=>peerItems(d.stateDir,d.project(team)),
		take(m: PoolIn): PoolWire[] {
			const msg = m.message, now = d.now();
			if (msg.op === "push") return push(m as PoolIn & { message: typeof msg });
			if(msg.op==='drain'||msg.op==='rule'||msg.op==='self'||msg.op==='got'&&msg.what!=='finished')return d.night?.(m)??[];
			const found = findItem(d.stateDir, msg.item);
			if('round' in msg){
				if(!found)return [];
				const box=msg.op==='verdict'||msg.op==='grant'||msg.op==='got';
				if(box?(!d.giveAllowed?.(m)||found.item.from?.team!==m.team):found.item.away?.team!==m.team)return [];
				if(msg.op==='got'){
					const got=updateItem(d.stateDir,found.key,msg.item,msg.round,it=>it.from?.device===m.from&&it.from.pushId===msg.pushId&&it.from.finished&&it.from.gotFinish===undefined?{...it,from:{...it.from,gotFinish:now}}:undefined);
					if(got?.claim)d.contact?.(got.claim.by,true);
					return [];
				}
				const changed=updateItem(d.stateDir,found.key,msg.item,undefined,it=>applyGive(it,msg,m.from,now));
				if(msg.op==='finished'){
					const a=(changed??found.item).away;
					if(a?.finished&&a.device===m.from&&a.pushId===msg.pushId&&a.round===msg.round)return [{op:'got',what:'finished',item:msg.item,pushId:msg.pushId,round:msg.round}];
				}
				if(changed&&msg.op==='verdict'&&found.item.claim)d.contact?.(found.item.claim.by,false);
				if(changed&&msg.op==='grant'&&changed.claim&&!draining(d.stateDir,now))d.tell?.(changed.claim.by,`Controller granted ${changed.from?.give?.line} for ${changed.id}. You may start.`);
				if(changed&&(msg.op==='grant'||msg.op==='verdict')&&changed.state==='open')d.confirmed?.(changed);
				return [];
			}
			if(msg.op==='pull') {
				const bound=d.project(m.team); if(m.level!=='dispatch'||!bound||!found||!d.tell||!poolEnabled(d.stateDir)||!inside(found.item.project,physical(bound)))return [];
				if(!found.item.for){
					const target = { team: m.team, device: m.from, label: m.fromLabel };
					const refuse = d.pullRefusal?.bind(d, m);
					const reserved = refuse && reservePush({ stateDir: d.stateDir, key: found.key, id: msg.item, target, now }, { refuse });
					if (reserved) try { d.sent?.(reserved.next, target, now); } catch (error) {
						d.log("pool-sent-unrecorded", { item: msg.item, error: (error as Error).message.slice(0, 160) });
						updateItem(d.stateDir, found.key, msg.item, undefined, (it) => (it.state === "sending" && it.away?.pushId === reserved.pushId ? reverted(it, now, "not sent: its record could not be written") : undefined));
						return reply(msg, 'refuse', 'item is not available for transfer');
					}
					return reserved ? [{ op: 'push', pushId: reserved.pushId, item: reserved.next.id, push: reserved.body, approvedPull: true }] : reply(msg, 'refuse', 'item is not available for transfer');
				}
				const noted=updateItem(d.stateDir,found.key,msg.item,undefined,it=>{ if(it.dispatch||it.source||!it.posted.by.startsWith('session:')||it.from||it.device||it.kind!=='once'||!claimable(it,readItems(d.stateDir,found.key),now,it.for?.session,poolLinks(d.stateDir,found.key))||it.history.some(h=>h.what==='pull'&&h.by===m.from&&h.why===m.team&&h.n===offerRound(it)))return; return {...it,history:addHistory(it,{what:'pull',by:m.from,why:m.team,n:offerRound(it),at:now})}; });
				if(noted)d.tell(lineageHead(d.stateDir,noted.posted.by.slice(8)),`Pool pull requested, not claimed. Approve with pool ${JSON.stringify({action:'post',item:msg.item,device:m.from})}.`); return [];
			}
			if (msg.op === "ack" || msg.op === "refuse" || msg.op === "done") {
				// The home's side: the ack of a push still out writes `sent`; one of a push no longer out (taken back, or another push since) is cancelled. A done tells the poster, once.
				if (!found) return msg.op === "ack" ? [{ op: "cancel", pushId: msg.pushId, item: msg.item }] : [];
				let back: PoolWire | undefined, done = false;
				const next = updateItem(d.stateDir, found.key, msg.item, undefined, (it) => { const r = homeTake(it, msg, m.from, now); back = r.reply; done = r.done === true; return r.item; });
				if (next?.away?.autoPull && msg.op==='ack' && next.state==='sent' && next.posted.by.startsWith('session:')) d.tell?.(next.posted.by.slice(8),`Pool item ${next.id} was claimed by ${next.away.label}.`);
				if (next && done && next.posted.by.startsWith("session:")) d.tell?.(next.posted.by.slice(8), doneText(next));
				if (next && done) d.log("pool-done-there", { item: next.id, by: m.from.slice(0, 6) });
				return back ? [back] : [];
			}
			if (msg.op === "confirm" || msg.op === "cancel") {
				if (!found) return [];
				if(found.item.from?.give&&(found.item.from.team!==m.team||!d.giveAllowed?.(m)))return [];
				let confirmed = false;
				// A copy dropped while a main here held it is marked told in the same write, so the server's look never tells it twice (RV-F011).
				const next = updateItem(d.stateDir, found.key, msg.item, undefined, (it) => { const r = targetTake(it, msg, m.from, now); confirmed = r.confirmed === true; return r.item?.state === "dropped" && r.item.claim && d.tell ? { ...r.item, dropTold: now } : r.item; });
				if (next && confirmed) d.confirmed?.(next);
				// Taken back while a main here held it: that main is told now, then the claim goes (the server's look tells it when this computer has no session line).
				if (next?.state === "dropped" && next.claim && d.tell) { d.tell(lineageHead(d.stateDir, next.claim.by), droppedText(next, next.project)); updateItem(d.stateDir, found.key, msg.item, undefined, (it) => (it.state === "dropped" ? (({ claim: _c, dropTold: _t, ...rest }) => rest)(it) : undefined)); }
				return [];
			}
			return [];
		},
		// The items this computer received from the devices of `team`, for its board to that team: id, state, the holder's name and the sha; nothing of the task.
		board: (team, names) => readPools(d.stateDir).flatMap((p) => readItems(d.stateDir, p.key)).filter((it) => it.from?.team === team && it.from.confirmed !== undefined).sort((a, b) => b.from!.at - a.from!.at).slice(0, BOARD_POOL)
			.map((it) => ({ item: it.id, state: it.state, holder: (it.claim && names(it.claim.by)) ?? "", ...(it.last?.sha ? { sha: it.last.sha } : {}) })),
	};
}

/** The home pushes an open item to a teammate: `sending` first, then the message; a message that cannot go takes it back at once with the reason. */
export async function pushItem(o: PushRequest & { send(team: string, device: string, m: PoolWire): Promise<void>; sent?: SentNote }): Promise<Item> {
	const reserved = reservePush(o);
	if (!reserved) throw new Error(`Pool item ${o.id} is not open here, so it was not pushed`);
	const { next, pushId, body } = reserved;
	let undo: (() => void) | undefined;
	try {
		undo = o.sent?.(next, o.target, o.now);
		await o.send(o.target.team, o.target.device, { op: "push", pushId, item: o.id, push: body, ...(o.allow && {approvedPull:true}) });
	} catch (error) {
		try { undo?.(); } catch { /* the record then says more than went; the item says so */ }
		updateItem(o.stateDir, o.key, o.id, undefined, (it) => (it.state === "sending" && it.away?.pushId === pushId ? reverted(it, o.now, `not sent: ${(error as Error).message.slice(0, 160)}`) : undefined));
		throw error;
	}
	return next;
}

import {draining} from '../boxstart.ts';
import { randomBytes } from "node:crypto";
import { heldHere } from "../hold.ts";
import type { LinkHolder } from "../link/holder.ts";
import {handleOf} from './unitstop.ts';
import {noteContact,receiveNight} from './boxnight.ts';
import { createPoolLink, type SentNote } from "../pool/away.ts";
import type { Remote } from "./remote.ts";
import { homeRefusal, type PlaceDeps, placeItem, targetOf, targetRefusal } from "../pool/place.ts";
import type { Item } from "../pool/rule.ts";
import { findItem } from "../pool/store.ts";
import { ASK_KEEP_MS, type Asks } from "./asks.ts";

// The work pool across devices wired into the sb server (docs/specs/2026-12-02-todo-pool.md §8, Phase C), kept out of main.ts: the link holder's sink for pool messages, which judges a
// push by this computer's trust of its sender and its hold (place.ts `targetRefusal`), and the placement's view of the holder for a push and the capacity minute's `auto` look.

type Log = (event: string, facts: Record<string, string | number | boolean>) => void;
interface Wire { stateDir: string; now(): number; log: Log; holder(): LinkHolder | undefined; /** What was sent to the machines (remote.ts). */ remote?(): Pick<Remote, "keeps" | "note"> | undefined }
/** An item that goes to an unattended machine is on record first, under its poster's tab. */
const sentOf = (o: Wire): SentNote | undefined => o.remote && ((it, to, now) => { const r = o.remote!(); return r?.keeps(to.device) ? r.note({ id: it.id, kind: "item", title: it.task.subject, ...(it.posted.name ? { tab: it.posted.name } : {}), team: to.team, device: to.device, at: now }) : () => undefined; });

/** The holder's `pool` option: pushes judged by trust and hold, mapped into the project the team binds here. */
export const poolSink = (o: Wire & { attended():boolean; confirmed?(it: Item): void; tell?(session: string, text: string): unknown }) => createPoolLink({
	...((sent) => (sent ? { sent } : {}))(sentOf(o)),
	contact:(id,receipt)=>{const box=o.holder()?.deviceId;if(box)noteContact(o.stateDir,handleOf(box,id),o.now(),receipt);},
	night:m=>{
		const h=o.holder();if(!h?.capsFor(m.team,m.from,true).includes('report.v1'))return [];
		const peer=!o.attended()&&h.deviceId&&h.boxPeers(m.team).includes(m.from)?{box:h.deviceId,tell:o.tell}:undefined;
		return receiveNight(o.stateDir,m,!o.attended()&&h.reportDelegate(m.team,m.from),o.attended()&&h.attendedOf(m.team,m.from)===false&&h.policyOf(m.team)?.share==='status',o.now(),peer,h.deviceId);
	},
	giveAllowed:m=>!o.attended()&&m.fromAttended&&m.level==='dispatch'&&o.holder()?.reportDelegate(m.team,m.from)===true,
	stateDir: o.stateDir, now: o.now, log: o.log, project: (team) => o.holder()?.policyOf(team)?.project,
	pullRefusal:(m,item)=>{ const h=o.holder(), target=h?.poolTargets().find(t=>t.device===m.from && t.team===m.team); return h?.deviceId && target && h.dispatchPeer(m.from) ? homeRefusal({attended:o.attended(),self:h.deviceId,target,item,teamProject:h.policyOf(m.team)?.project}) : 'no dispatch peer'; },
	refuse: (m) => targetRefusal(m, heldHere(o.stateDir, o.now())?.device)??draining(o.stateDir,o.now()), ...(o.confirmed ? { confirmed: o.confirmed } : {}), ...(o.tell ? { tell: o.tell } : {}),
});
/** What the placement reads of the holder: this device, whether it is attended, its teammates, a team's folder, and the send. */
export const placeOf = (o: Wire & { attended(): boolean }): PlaceDeps => ({
	stateDir: o.stateDir, now: o.now, log: o.log, self: () => o.holder()?.deviceId, attended: o.attended, targets: () => o.holder()?.poolTargets() ?? [], teamProject: (team) => o.holder()?.policyOf(team)?.project,
	send: (team, device, m) => { const h = o.holder(); return h ? h.sendPool(team, device, m) : Promise.reject(new Error("This computer's link holder is not running")); },
	remote: (team, device) => o.holder()?.poolBoard(team, device), ...((sent) => (sent ? { sent } : {}))(sentOf(o)),
});
/**
 * A main's `pool post` with `device` (the `pool-push` holder op): its own item, pushed by code. A worker item carries an ask for the main, opened before the push goes: the box's
 * refusal, the worker's final report and its receipts come back to the main as a `link_reply`.
 */
export async function pushOp(d: PlaceDeps, q: { from: string; name: string; item: string; ws?: string; identity?: string; asks?: Pick<Asks, "open"> }): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	const found = findItem(d.stateDir, q.item), to = found?.item.device?.to;
	if (!found || found.item.posted.by !== `session:${q.from}`) return { ok: false, error: `No pool item ${q.item} you posted is on this computer` };
	if (!to || to === "auto") return { ok: false, error: `Pool item ${q.item} names no teammate's device` };
	const target = targetOf(d.targets(), to, found.item.project, d.teamProject);
	if ("refusal" in target) return { ok: false, error: target.refusal };
	const ask = found.item.device?.worker && q.ws && q.identity && q.asks ? randomBytes(16).toString("hex") : undefined;
	if (ask) q.asks!.open({ ask, envelope: `pool:${q.item}`, device: target.device, team: target.team, for: q.from, forName: q.name, workspace: q.ws!, tower: q.identity!, at: d.now(), expires: d.now() + 7 * ASK_KEEP_MS });
	await placeItem(d, found.key, q.item, target, ask);
	return { ok: true, text: `Pushed ${q.item} to ${target.label} (${target.short}). It is that computer's once it acks; a refusal there, or no ack in 10 minutes, brings it back here with the reason (pool list shows it).${ask ? " Its worker's report comes to you as a link_reply." : ""}` };
}

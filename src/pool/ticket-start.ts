import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isPromise } from "node:util/types";
import { writeJson } from "../capacity.ts";
import type { Ask } from "../host.ts";
import type { Kit } from "../state.ts";
import { admitPoints, deviceRoom } from "../workercap.ts";
import { boundRefusal } from "./bound.ts";
import { itemStop, ruleStop, ticketKey } from "../rules/gate.ts";
import { importClaim } from "./claim-import.ts";
import type { Item, ItemSource } from "./rule.ts";
import { storeOf, movesDir, newUid, readItem, readItems, poolKey, updateItem } from "./store.ts";
import { changeTicket, settleGive, reserveTicket, ticketOwner } from "./tickets.ts";

type Bound = Item & { source: ItemSource };
interface StartRequest { v: 1; sessionId: string; cwd: string; ticket: string; out?: unknown }
interface StartSide {
	kit: Kit; key: string; cwd: string; session: string; ask: Ask | undefined; attended(): boolean;
	/** Re-read local eligibility after the point query, before starting any tracker work. */
	recheck(): Promise<string | undefined>;
}
interface Refusal { refusal: string; unsupported?: "call" | "session" }
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** The server owns dispatch trust, recipients and the five-second clock. Only a hit refuses; a missing answer is never a negative answer. */
async function point(ask: Ask | undefined, ticket: string, pool: string) {
	const reply = await ask?.({ cmd: "owner-point", ticket, pool }, { start: "never" }).catch(() => undefined);
	const peers: unknown[] = Array.isArray(reply?.peers) ? reply.peers : [];
	for (const p of peers) if (object(p) && p.hit === true) return { refusal: `Ticket ${ticket} already has an owner on ${p.device}.` };
	const missing: unknown[] = Array.isArray(reply?.unknown) ? reply.unknown : [];
	const unknown = missing.filter(object).map(p => `${p.device} (${p.why})`);
	if (reply?.ok !== true) unknown.push(reply?.error || "sb server unavailable");
	else if (peers.some(p => !object(p) || p.hit !== false) || unknown.length !== missing.length || (reply.peers !== undefined && !Array.isArray(reply.peers)) || (reply.unknown !== undefined && !Array.isArray(reply.unknown))) unknown.push("invalid owner reply");
	else if (!peers.length && !unknown.length) unknown.push("no peer reports");
	// Somebody plans it there and nobody holds it: the claimant hears whose list it is on, and may ask.
	const lists = peers.flatMap(p => object(p) && nonempty(p.listed) ? [`${ticket} is on the list of "${p.listed}" on ${p.device}, not claimed there.\n`] : []);
	return { note: `${lists.join("")}${unknown.length ? `Peer ownership of ${ticket} unknown: ${unknown.join(", ")}.\n` : ""}` };
}

/** Only pi-team-work's TodoSeed fields enter the ledger, never a pool mark, a caller's proof or a session claim. */
function todoSeed(seed: unknown, ticket: string) {
	if (!object(seed) || !object(seed.metadata) || !nonempty(seed.metadata.ticket) || seed.metadata.ticket.toLowerCase() !== ticket.toLowerCase()) return;
	const { subject, description, anchor, next } = seed, { ticketSource } = seed.metadata;
	if (!nonempty(subject) || typeof description !== "string" || !nonempty(anchor) || typeof next !== "string" || (ticketSource !== undefined && !nonempty(ticketSource))) return;
	return { subject, description, anchor, next, metadata: { ticket: seed.metadata.ticket, ...(ticketSource !== undefined && { ticketSource }) } };
}

/** A responder reserves out synchronously, before any I/O. A throw (even from a second listener) can arrive after start ran. */
type StartResult = Refusal | { seed: NonNullable<ReturnType<typeof todoSeed>> };
async function start(events: Kit["pi"]["events"], request: StartRequest, it?: Bound): Promise<StartResult | undefined> {
	try { events.emit("teamwork:start", request); }
	catch {
		if (isPromise(request.out)) await request.out.catch(() => {});
		return;
	}
	const unsupported = it ? boundRefusal(it) : 'Giving a ticket requires pi-team-work with teamwork:start.';
	if (request.out === undefined) return { refusal: unsupported, unsupported: "session" };
	if (!isPromise(request.out)) return;
	const reply: unknown = await request.out.catch(() => undefined);
	if (!object(reply) || "error" in reply) return;
	if (reply.ok === true && !("refusal" in reply)) {
		const seed = todoSeed(reply.seed, request.ticket);
		return seed && { seed };
	}
	if (reply.ok !== false || "seed" in reply || !nonempty(reply.refusal)) return;
	// The v1 responder also uses a refusal envelope for a lost write result and a killed command.
	if (/check the tracker before retrying|did not (?:complete|finish within)/i.test(reply.refusal)) return;
	// No pool support still permits a manual start; a broken ttt or workspace does not. Both can change between calls.
	if (/does not support the shared pool/i.test(reply.refusal)) return { refusal: `${reply.refusal} ${unsupported}`, unsupported: "call" };
	if (/^No ttt workspace at |^The workspace's source .+ is not one ttt |^ttt .*has no `ttt capabilities --toon`|^ttt .*too old for team_work|^ttt was not found/i.test(reply.refusal)) return { refusal: reply.refusal, unsupported: "call" };
	return { refusal: reply.refusal };
}

/** The seat holds the reservation only until the item takes over. Keep a confirmed seed for a retry, never infer success from a timeout. */
export async function giveTicket<T extends {text:string}>(kit:Kit,ask:Ask|undefined,cwd:string,ticket:string,post:(seed:{subject:string;description:string})=>Promise<T>){
 const {guiDir:dir,pi,cfg}=kit,session=kit.me(),key=poolKey(cwd).key;
 const old=await ticketOwner(dir,key,ticket);
 if(readItems(dir,key).some(i=>i.away?.give&&['sending','sent'].includes(i.state)&&String(i.task.metadata?.ticket).toLowerCase()===ticket.toLowerCase()))throw Error(`${ticket} is already given to a box.`);
 const {project}=poolKey(cwd),stop=old?.session!==session&&ruleStop(dir,'work.start',{projects:[project],path:cwd,role:'main',ticket,sessions:[session],now:cfg.now(),key:ticketKey(ticket)});
 if(stop)throw Error(stop);
 const back=!old&&readItems(dir,key).find(i=>i.state==='open'&&!i.away&&i.device?.give&&String(i.task.metadata?.ticket).toLowerCase()===ticket.toLowerCase());
 if(back){
  const out=await post({subject:back.task.subject,description:back.task.description??''});
  updateItem(dir,key,back.id,undefined,x=>x.state==='open'&&!x.away?{...x,state:'dropped',history:[...x.history,{at:cfg.now(),what:'dropped',by:session,why:'given again'}]}:undefined);
  return out;
 }
 let seed=old?.session===session?old.giveSeed:undefined;
 if(old?.session===session&&old.unconfirmedGive){
  const store=storeOf(poolKey(cwd).project),binding=store.info()?.binding;
  const matches=store.list().records.filter(r=>r.remote?.id.toLowerCase()===ticket.toLowerCase()&&(!binding||binding.source===r.remote.source&&binding.targets.includes(r.remote.target)));
  const r=matches.length===1?matches[0]:undefined;
  if(!r||r.local.state!=='claimed'||r.local.holder?.kind!=='user'||old.uid&&old.uid!==r.uid)throw Error(`Claim of ${ticket} is unconfirmed. Check the tracker. Do not claim again.`);
  seed={subject:r.local.title,description:r.local.body?.trim()?r.local.body:`Read ${ticket} first.`};
  if(!changeTicket(dir,key,old,{...old,uid:r.uid,giveSeed:seed,unconfirmedGive:undefined,poolStart:undefined}))throw Error('The ticket reservation changed. Read it again.');
 }
 const held=seed?undefined:reserveTicket(dir,{session,cwd,ticket,now:cfg.now()});
 if(held&&'refusal' in held)throw Error(held.refusal);
 const check=await point(ask,ticket,key);
 if(check.refusal||kit.me()!==session){held?.release(true);throw Error(check.refusal??'Duty changed');}
 if(!seed){
  if(!held?.beginGive?.())throw Error(`The reservation for ${ticket} changed.`);
  const result=await start(pi.events,{v:1,sessionId:session,cwd,ticket});
  if(!result)throw Error(`Claim of ${ticket} is unconfirmed. Check the tracker. Do not claim again.`);
  if('refusal' in result){held.release();throw Error((check.note??'')+result.refusal);}
  seed={subject:result.seed.subject,description:result.seed.description};
 }
 const claim=await ticketOwner(dir,key,ticket);
 if(!claim||claim.session!==session||kit.me()!==session||seed===old?.giveSeed&&claim.at!==old?.at)throw Error(`${ticket} is claimed, not sent: the reservation changed. Check the tracker.`);
 try{
  const out=await post(seed);
  settleGive(dir,key,claim);
  out.text=(check.note??'')+out.text;
  return out;
 }catch(error){
  settleGive(dir,key,claim,seed);
  throw Error(`${ticket} is claimed, not sent: ${(error as Error).message.replace(/^Nothing was posted: /,'')}. Repeat this call.`);
 }
}

/** Definite refusals may advance the queue. Once a write might have taken, neither the ticket nor the choice of work is rolled back. */
export async function startTicket(it: Bound, side: StartSide): Promise<Refusal | Awaited<ReturnType<typeof importClaim>>> {
	const { kit: { guiDir: dir, pi, cfg }, session, cwd, key } = side, ticket = it.source.id;
	const stop = itemStop(dir, it, cfg.now(), session, true);
	if (stop) return { refusal: stop };
	const held = reserveTicket(dir, { session, cwd, ticket, now: cfg.now(), title: it.task.subject });
	if ("refusal" in held) return held;
	const uid = newUid(), device = deviceRoom(dir, () => session, side.attended);
	let reservation: string | undefined, sent = false, keep = false, note = "";
	try {
		if (held.key !== key) return { refusal: `The project for ${ticket} changed.` };
		const check = await point(side.ask, ticket, held.key);
		if (check.refusal) return { refusal: check.refusal };
		note = check.note ?? "";
		const refusal = await side.recheck();
		if (refusal || !held.pending()) return { refusal: refusal ?? `The reservation for ${ticket} changed.` };
		const budget = device.budget(), points = it.task.points ?? 1;
		if (!device.attended() && budget !== undefined) {
			const room = admitPoints(device, budget, points, { session, worker: `pool:${uid}` });
			if ("refusal" in room) return { refusal: `${room.refusal}: this item needs ${points}` };
			reservation = room.id;
		}
		sent = keep = true;
		const result = await start(pi.events, { v: 1, sessionId: session, cwd, ticket }, it);
		if (result && "refusal" in result && readItem(dir, key, it.id)?.state === "open") {
			keep = false;
			return { ...result, refusal: note + result.refusal };
		}
		if (!result || !("seed" in result)) throw new Error(`${note}Claim of ${ticket} is unconfirmed. Check the tracker. Do not claim again.`);
		const moveId = randomUUID(), folder = movesDir(dir, key), file = `${it.id}-${moveId}.json`, path = join(folder, file);
		const task = { ...result.seed, uid, id: 1, status: "pending", ...(it.task.points !== undefined && { points }) };
		try { writeJson(folder, file, { kind: "todo/move-v1", moveId, from: `pool:${key}`, to: session, tasks: [task] }); }
		catch { throw new Error(`${note}Claimed ${ticket}, but could not write ${path}. Do not claim again. Use team_work pickup ${ticket} to recover.`); }
		const imported = await importClaim(pi.events, session, task.subject, { item: it.id, ticket, path });
		return { ...imported, text: note + imported.text };
	} finally {
		if (!keep) held.release(!sent);
		if (reservation) {
			if (!keep) device.store.drop(reservation);
			else try { device.store.launched(reservation); } catch { /* expires like a regular claim */ }
		}
	}
}

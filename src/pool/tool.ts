import { poolHelp, registerHelp } from '../toolhelp.ts';
import { checkReceiver, passDispatch } from './pass.ts';
import type { Reach } from '../reach.ts';
import { poolList } from './list.ts';
import {watchClaims} from './claimwatch.ts';
import { ticketField } from '../boardticket.ts';
import { checkPushWaits, postWaits, poolWait, postWhat } from './waittool.ts';
import { done } from './done.ts';
import { dropPost } from './drop.ts';
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Type } from "typebox";
import { ledgerList } from "../forkimport.ts";
import { panes } from "../herdr.ts";
import { foldName } from "../namefold.ts";
import type { Kit } from "../state.ts";
import type { TurnProof } from "../todoledger.ts";
import { type Topic, taskTargets, topicCovers } from "../topic.ts";
import type { Ask } from "../host.ts";
import { holdsFor, lineageHead, lineageOf } from "./lineage.ts";
import { PendingMoves, postMove, postTask } from "./post.ts";
import { declinedAnswer, isDispatched, mayWithdraw, newDispatch, pendingOffer, withOffer, withWithdrawn } from "./dispatch.ts";
import { claimWork } from "./claim.ts";
import { promote, promoteParks, recordPoolSlips } from "./promote.ts";
import { claimable, HISTORY, type Item, nextDue, offerRound, type PoolMain, withHistory } from "./rule.ts";
import { findItem, newUid, postItemOnce, markUnplaceable, poolEnabled, poolKey, poolLinks, readItem, readItems, removeItem, returnItem, updateItem } from "./store.ts";
import { timeBlocked } from './timeblock.ts';
import { dropBackNotes, noteBack } from "./backnote.ts";
import { poolMark } from "./waits.ts";
import { ledgerOfBranch } from "../todo/replay.ts";
import { poolTodoResult } from './timehint.ts';
import { waitedBy } from './waitedby.ts';
import { branchProblem } from "../workerslip.ts";
import type { CarRowV1 } from "../carline.ts";

// The pool tool (docs/specs/2026-12-11-shared-pool.md §1): only a local claim imports the move into the caller's ledger.

import {giveTicket} from './ticket-start.ts';
import {checkTask} from './task.ts';
import { checkPoolFields } from './fields.ts';
import {giveOf} from './give.ts';
import {importGives} from './giveimport.ts';
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const POOL_DESCRIPTION = "post what/move; claim item; wait item/#todo. {item,device}: claim pulls, post approves. return: release/decline. list: all adds taken. promote only on notice/boss request. help: topic = action.";
export const poolParameters = (linked=false) => Type.Object({
	action: Type.String({ enum: [...(linked?['accept','rule','drain']:[]),"post", "wait", "claim", "done", "return", "offer", "drop", "unplaceable", "list", "promote", "answer", "help"] }), topic: Type.Optional(Type.String()),
	what: Type.Optional(Type.String({ maxLength:120 })), check: Type.Optional(Type.String()), points: Type.Optional(Type.Number()), ticket: Type.Optional(Type.String()), all: Type.Optional(Type.Boolean()),
	move: Type.Optional(Type.String()), project: Type.Optional(Type.String()), every: Type.Optional(Type.String()), for: Type.Optional(Type.String()),
	until: Type.Optional(Type.String()), waitsOn: Type.Optional(Type.Array(Type.String())), item: Type.Optional(Type.String()), why: Type.Optional(Type.String()),
	...(linked?{urgent:Type.Optional(Type.Boolean()),...Object.fromEntries(['to','replaces','brief','branch','base','limits','model','name','line','est','cap','text'].map(k=>[k,Type.Optional(Type.String())])),files:Type.Optional(Type.Array(Type.Object({name:Type.String(),text:Type.String()})))}:{}),
	device: Type.Optional(Type.String()), worker: Type.Optional(Type.Object({ branch: Type.String(), base: Type.Optional(Type.String()), model: Type.Optional(Type.String()) })),
	keep: Type.Optional(Type.Array(Type.Object({ id: Type.Number(), after: Type.String(), until: Type.Optional(Type.String()) }))), back: Type.Optional(Type.Array(Type.Number())),
});

/** A local tower run has no `pool` tool: the mark `pool {action: "unplaceable"}` makes in a pi tower, checked and written by the sb server (server/runtools.ts). */
export const POOL_UNPLACEABLE_DESCRIPTION = "A pool_waits item no main of your workspace can take, and none you can open for it: mark it with why (what you tried); the head tower is told once.";
export const poolUnplaceableParameters = () => Type.Object({ item: Type.String({ description: "The pool item id from the pool_waits notice." }), why: Type.String({ description: "One line: what you tried and why no main here can take it." }) });

/** The offered (or holding) session of `session`'s lineage on a dispatched item: its `for`, its claim, or an offer of this round (a late accept, RV-F022); `offered` asks for the offer's session alone. */
function dispatchMine(it: Item, session: string, lineage: (s: string) => readonly string[], offered = false): string | undefined {
	const d = it.dispatch!, ours = (s: string) => s === session || lineage(s).includes(session);
	const offer = d.offers.filter((o) => o.round === d.round && o.outcome !== "failed").map((o) => o.to).find(ours);
	if (offered) return offer;
	return [it.for?.session, it.claim?.by, offer].find((s): s is string => s !== undefined && ours(s));
}
export interface PoolDeps {
	read?: Reach["read"];
	ask?: Ask | undefined;
	linked?():boolean;
	reportTo?():string|undefined;
	give?(op:Json):Promise<string>;
	pull?(item:string,device:string,approve:boolean):Promise<string>;
	priorityProof?: TurnProof;
	/** `answer`: which todos this main keeps and which it gives back (claimback.ts). */ answer?(p: Json, cwd: string): Promise<{ text: string; details: unknown }>;
	/** This main's kind (mainduty.ts), none for a tower. */ duty(): string | undefined;
	/** A teammate's turn runs here. */ remote(): boolean;
	/** This main's topic, none for a session that holds none. */ topic(cwd: string): Topic | undefined;
	/** Whether a person is at this device: on an unattended one with a budget, a claim holds its points in a reservation (§7). */ attended(): boolean;
	/** This main's cars as the sb server has them now (carrows.ts); undefined when it does not say. */ cars?(): Promise<readonly CarRowV1[] | undefined>;
	/** Phase C (§3): the sb server pushes this main's item to the teammate's device it names (the `pool-push` holder op); its answer, or a throw with the refusal. */ push?(item: string): Promise<string>;
}

export function createPool(kit: Kit, d: PoolDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit;
	const pending = new PendingMoves(), ledger = () => ledgerList(s.branch())?.tasks ?? [];
	const responder = { missing: false }; // Listeners change on reload, when this pool instance is replaced.
	let registered = false;
	const who = () => (s.isTower || role() === "tower" ? "tower" : role() === "main" && !s.isTrain ? "main" : undefined);
	const mine = (holder: string) => holdsFor(guiDir, holder, me());
	const lineage = (session: string) => lineageOf(guiDir, session);
	const name = () => pi.getSessionName() || s.ownName || me().slice(0, 8);
	/** A poster's refusal, or none (§3, "Who may post"). */
	const refusePoster = () => {
		if (d.remote()) return "a teammate's turn posts no pool work: its work arrives through its ally run";
		if (!role()) return 'a local agent session is required';
		return undefined;
	};
	const projectOf = (cwd: string, given?: string) => {
		const own = poolKey(cwd);
		if (!given) return own;
		const there = poolKey(resolve(cwd, given));
		if (who() !== "tower" && there.key !== own.key) throw new Error(`a main posts to its own project's pool (${own.project}); work in another project goes through call_tower why: route`);
		return there;
	};
	/** A workspace tower posts only to the projects its workspace's panes are in (§3, "Who may post"). */
	const towerMay = async (key: string, project: string) => {
		if (who() !== "tower") return;
		const ps = await panes(cfg.run, s.at.workspaceId).catch(() => []), keys = new Set(ps.flatMap((p) => (p.cwd ? [poolKey(p.cwd).key] : [])));
		if (!keys.has(key)) throw new Error(`a workspace tower posts to and drops from only the projects its own workspace's panes are in, and none is in ${project}; ask that workspace's tower (tower_send)`);
	};
	/** `device` and `worker` of a post (Phase C): where it goes and the worker opened there; a worker's branch is checked here as a slip's is, and again on the box. */
	const deviceOf = (p: Json): Item["device"] => {
		if (p.device === undefined) { if (p.worker !== undefined) throw new Error("worker goes with device: the teammate's device that opens it"); return undefined; }
		if (typeof p.device !== "string" || !p.device.trim()) throw new Error("device names a teammate's device by its label, short id or id, or is \"auto\"");
		if (who() !== "main" || p.every !== undefined || !d.push) throw new Error(p.every !== undefined ? "a standing item stays on this computer: post it without device" : "only a tab's main of a computer with Straw Link pushes pool work to a teammate's device");
		const w = isObject(p.worker) ? p.worker : undefined, problem = w ? branchProblem(String(w.branch ?? "")) : undefined;
		if (problem) throw new Error(`worker.branch ${problem}`);
		return { to: p.device.trim(), ...(p.to!==undefined&&{give:giveOf(p)}), ...(w ? { worker: { branch: String(w.branch), ...(typeof w.base === "string" && w.base ? { base: w.base } : {}), ...(typeof w.model === "string" && w.model ? { model: w.model } : {}) } } : {}) };
	};
	const forOf = async (text?: string) => {
		if (!text) return undefined;
		const sessions = await s.c.listSessions().catch(() => []), f = foldName(text);
		const hit = sessions.filter((x) => x.id === text || (text.length >= 8 && x.id.startsWith(text)) || (x.name !== undefined && foldName(x.name) === f));
		if (hit.length !== 1) throw new Error(`for names ${hit.length ? "several sessions" : "no live session"} (${JSON.stringify(text)}): give its session id`);
		return hit[0]!.id;
	};
	const self = (cwd: string): PoolMain => {
		const topic = d.topic(cwd), list = ledgerList(s.branch())?.tasks ?? [];
		return {
			session: me(), name: name(), kind: d.duty() ?? "coordinator", tabMain: role() === "main" && !s.isTrain && !s.isTower, closing: Boolean(s.closing || s.saved.successor), doing: 0, ready: list.filter((t) => t.status === "pending").length, runs: 0,
			covers: (it) => !topic || ((t) => !t.length || t.every((p) => topicCovers(topic, p)))(taskTargets(it.task as Json, it.project).concat(taskTargets(it.task as Json, it.project).length ? [] : [it.project])),
			fits: () => true, // the room is the claim's reservation, taken below
		};
	};
	const giving=new Set<string>();
	async function body(p: Json, cwd: string, claimed=false): Promise<{ text: string; details?: unknown; isError?: boolean }> {
		const now = cfg.now();
		const caller = (key: string, project: string) => ({ key, project, cwd: who() === 'tower' ? project : cwd, role: who, remote: d.remote, towerMay, bossTurn: () => d.priorityProof?.(undefined) === 'boss-turn' });
		if(p.action==='drain'){
			if(!d.give||d.remote()||who()!=='main'||typeof p.device!=='string'||!p.device.trim()||p.device==='auto')throw Error('Only the local duty drains one box');
			return {text:await d.give({op:'box-drain',device:p.device,until:p.until})};
		}
		if(p.action==='rule'){
			if(!d.give||d.remote()||who()!=='main'||typeof p.device!=='string'||!p.device.trim())throw Error('Only the local duty sets a rule for one box');
			return {text:await d.give({op:'box-rule',device:p.device,text:p.text})};
		}
		if(p.action==='wait'&&p.line!==undefined){
			if(!d.reportTo?.()||!d.give||!p.item)throw Error('a report requests a turn for its given item');
			return {text:await d.give({op:'give-line',item:p.item,line:p.line,est:p.est,cap:p.cap})};
		}
		if(p.action==='accept'||(p.action==='return'&&typeof p.item==='string'&&findItem(guiDir,p.item)?.item.away?.give)){
			if(!d.give||d.remote()||who()!=='main')throw Error('Only the local box duty judges a give');
			return {text:await d.give({op:'give-verdict',item:p.item,decision:p.action,why:p.why})};
		}
		if(p.to!==undefined){
			if(!d.give||d.remote()||who()!=='main'||p.action!=='post'||!p.device||p.device==='auto'||(!p.what&&!p.ticket)||p.worker||p.for||p.move||p.every||p.item!==undefined||p.task!==undefined)throw Error('give needs a local main, one task and a named device');
			if(p.ticket!==undefined&&!claimed){
				const ticket=p.ticket;
				if(typeof ticket!=='string'||ticketField(ticket).ticket!==ticket)throw Error('invalid ticket');
				const key=projectOf(cwd,p.project as string|undefined).key,what=postWhat(p.what??ticket);
				const claimedLine='Already claimed for you; do not call team_work start.';
				const brief=(text:unknown)=>{const body=String(text??'').trim();return body.endsWith(claimedLine)?body:[body,claimedLine].filter(Boolean).join('\n');};
				const give=deviceOf({...p,brief:brief(p.brief)})!.give;
				checkTask({subject:what,anchor:p.check,points:p.points});checkPushWaits(guiDir,key,postWaits(guiDir,key,p,now),now);
				await d.give({op:'give-check',device:p.device,give,what,check:p.check,ticket});
				const id=ticket.toLowerCase();if(giving.has(id))throw Error(`${ticket} is already being given`);
				giving.add(id);
				try{return await giveTicket(kit,d.ask??cfg.ask,cwd,ticket,seed=>body({...p,what:p.what??Array.from(seed.subject.replace(/\s+/g,' ').trim()).slice(0,120).join(''),brief:brief(p.brief??seed.description)},cwd,true));}
				finally{giving.delete(id);}
			}
			await d.give({op:'give-check',device:p.device,give:giveOf(p),what:p.what,check:p.check});
		}
		if ((p.action==='claim' && p.device!==undefined) || (p.action==='post' && p.item!==undefined)) {
			if(d.remote()||!(who()==='main' || p.action==='post' && who()==='tower')||!d.pull||typeof p.item!=='string'||typeof p.device!=='string'||Object.keys(p).some(k=>!['action','device','item'].includes(k)))throw new Error('use only item and device: a local main requests a pull; the posting main or tower approves');
			return {text:await d.pull(p.item,p.device,p.action==='post'),details:{item:p.item,requested:p.action==='claim'}};
		}
		if (p.action === "post") {
			const refusal = refusePoster();
			if (refusal) throw new Error(`Nothing was posted: ${refusal}`);
			const { project, key: at } = projectOf(cwd, p.project as string | undefined);
			await towerMay(at, project);
			if (p.task !== undefined) throw new Error('post takes what, check, points and ticket instead of task');
			if (p.what !== undefined) {
				const subject=postWhat(p.what);
				if (p.ticket !== undefined && (typeof p.ticket!=='string' || ticketField(p.ticket).ticket!==p.ticket)) throw new Error('invalid ticket');
				p = {...p,task:{subject,anchor:p.check,points:p.points,...(p.brief!==undefined&&{description:p.brief}),metadata:{...(p.to?{branch:p.branch,base:p.base,limits:p.limits}:{}),...(p.ticket ? {ticket:p.ticket} : {})}}};
			}
			const waits = postWaits(guiDir, at, p, now);
			// A pi tower's directed post is a dispatched item (docs/specs/2026-12-11-tower-dispatch.md §4, the resident tower): the tower is its requester and places it; the server's look sends the offer.
			if (who() === "tower" && typeof p.for === "string" && p.task !== undefined && p.every === undefined && p.device === undefined) {
				const to = await forOf(p.for), task = p.task as Json, body = [String(task.subject), typeof task.anchor === "string" ? `check: ${task.anchor}` : ""].filter(Boolean).join("\n");
				const made = newDispatch({ event: `post:${me()}:${now}:${String(task.subject)}`, requester: { id: me(), name: name(), tower: true, workspace: s.at.workspaceId }, tower: me(), body, cwd: resolve(cwd, typeof (task.metadata as Json | undefined)?.cwd === "string" ? String((task.metadata as Json).cwd) : project), project, now, uid: newUid() });
				const it = withOffer(made, { to: to!, at: now, by: "run", dlv: createHash("sha256").update(`${made.dispatch.event}\ndispatch\n${to}`).digest("hex").slice(0, 16), tower: me() });
				postItemOnce(guiDir, { ...it, ...waits, dispatch: { ...it.dispatch, offers: it.dispatch.offers.map((o) => ({ ...o, queued: true as const })) } });
				return { text: `Posted ${it.id} «${it.task.subject}» as a dispatched item offered to ${to!.slice(0, 8)}: the sb server sends the offer; a decline or 15 minutes returns it to you.`, details: { items: [it.id] } };
			}
			const device = deviceOf(p), by = `session:${me()}`, o = { project, by, name: name(), now, ...waits, ...(device ? { device } : {}), ...(typeof p.every === "string" ? { every: p.every } : {}), ...(await forOf(p.for as string | undefined).then((f) => (f ? { for: f } : {}))) };
			if ((p.task === undefined) === (p.move === undefined)) throw new Error("post takes what (fresh work) or move (a movePath from todo move to \"pool\"), one of them");
			const named=device && device.to!=='auto';
			if (named && p.task !== undefined) checkPushWaits(guiDir, at, waits, now);
			const items = p.task !== undefined ? [postTask(guiDir, p.task, o, d.priorityProof)] : postMove(guiDir, resolve(cwd, p.move as string), { ...o, from: me(), ledger });
			if (typeof p.move === "string") pending.delete(resolve(cwd, p.move));
			const away: string[] = [];
			// A push the server refuses: fresh work is taken back (nothing was posted); a move's items stay in this pool, since the move already tombstoned them in the list.
			if(named) for(const i of items){
				if(!claimable(i,readItems(guiDir,at),now,i.for?.session,poolLinks(guiDir,at))){updateItem(guiDir,at,i.id,undefined,x=>({...x,device:undefined}));away.push(`${i.id} stays here: blocked until ${timeBlocked(i.until,now)?new Date(i.until!).toISOString():'its dependencies finish'}.`);continue;}
				away.push(await d.push!(i.id).catch((error: Error) => { if (p.task !== undefined) throw (removeItem(guiDir, at, i.id), new Error(`Nothing was posted: ${error.message}`)); return `${i.id} stays in this pool: ${error.message}`; }));
			}
			const auto = device?.to === "auto" ? " Only unticketed items can be pushed automatically, once ready and unclaimed for 5 minutes." : "";
			const text = items.length ? `Posted ${items.map((i) => `${i.id} «${i.task.subject}»`).join(", ")} to the pool of ${project}.${auto}${away.length ? ` ${away.join(" ")}` : ""}` : "That move was posted already.";
			return promoteParks(kit, caller(at, project), items, { text, details: { items: items.map(i => i.id) } }, local => {
				const loose = o.for || named ? [] : local.filter(i => !taskTargets(i.task as Json, i.project).length).map(i => i.id);
				return loose.length ? ` ${loose.join(", ")}: no target: the tower decides who takes it; add metadata.cwd or an anchor path to have it offered to the main whose topic covers it.` : "";
			});
		}
		if (d.remote()) throw new Error("a teammate's turn takes no pool action here: this computer's pool is its own"); // review F017
		if (!who() && p.action !== 'wait') throw new Error('this agent may only post or wait; only a tab main claims');
		if (p.action === 'answer') {
			if (who() !== 'main' || !d.answer) throw new Error('answer is for a main that sb asked about its todos');
			return d.answer(p, cwd);
		}
		// A dispatched item named explicitly is found across pools when it is the caller's lineage's offer or claim (docs/specs/2026-12-11-tower-dispatch.md §5, RV-F001, RV-F022), or its requester's to withdraw (A2).
		const named = typeof p.item === "string" && ["claim", "return", "offer", "drop"].includes(String(p.action)) ? findItem(guiDir, p.item) : undefined;
		const across = named && named.item.dispatch && (dispatchMine(named.item, me(), lineage) || (p.action === "drop" && (named.item.dispatch.requester.id === me() || lineage(named.item.dispatch.requester.id).includes(me())))) ? named : undefined;
		const { key, project } = across ? { key: across.key, project: across.item.project } : projectOf(cwd, who() === "tower" ? (p.project as string | undefined) : undefined);
		if (p.action === 'wait') {
			const session = me(), file = s.file, item = readItem(guiDir, key, String(p.item));
			const net = item?.state === 'open' && item.posted.by !== `session:${session}` && who() === 'main' && file && d.read ? await d.read().catch(() => undefined) : undefined;
			if (session !== me() || file !== s.file || d.remote()) throw new Error('the waiting session changed');
			const reply = poolWait(guiDir, key, session, ledger(), p, now, net && file ? { ...net, file } : undefined);
			const it = p.until !== undefined && 'links' in reply.details && !reply.details.item.startsWith('#') && readItem(guiDir, key, reply.details.item);
			return it && it.posted.by === `session:${session}` ? promoteParks(kit, caller(key, project), [it], reply) : reply;
		}
		if (p.action === 'list') { const {items:rows} = poolList(guiDir,now,p.all===true,Infinity,{ id: me(), tower: who() === 'tower' }); return {text:rows.map(r=>JSON.stringify(r)).join('\n') || 'No open pool items.',details:{items:rows}}; }
		const id = typeof p.item === "string" ? p.item : undefined, why = typeof p.why === "string" && p.why.trim() ? p.why.trim() : undefined;
		if (p.action === "claim") {
			const as = (x: Item) => (x.dispatch ? (dispatchMine(x, me(), lineage, true) ?? me()) : x.for && lineageHead(guiDir, x.for.session) === me() ? x.for.session : me()); // a directed item, and a dispatched item's offer, follow its main's lineage
			return claimWork(kit, { key, project, cwd, id, responder, main: () => self(cwd), as, attended: d.attended, remote: d.remote, ask: d.ask ?? cfg.ask });
		}
		if (!id) throw new Error(`${String(p.action)} needs item`);
		if (p.action === 'done') return done(kit, key, id, who() === 'main', mine, why, d.cars);
		if (p.action === "promote") {
			if (Object.keys(p).some(k => !["action", "item", "project"].includes(k))) throw new Error("promote takes only an item id and project");
			const target = projectOf(cwd, p.project as string | undefined);
			return promote(kit, { ...caller(target.key, target.project), id });
		}
		const it = readItem(guiDir, key, id);
		if (!it) throw new Error(`No pool item ${id} in the pool of ${project}`);
		if (p.action === 'decline') throw new Error('use return to decline an offer');
		if (p.action === 'return' && it.state === 'open') {
			if (who() !== "main") throw new Error("only a tab's main declines a pool offer");
			if (it.state !== "open") throw new Error(`Pool item ${id} is ${it.state}: there is nothing to decline`);
			updateItem(guiDir, key, id, undefined, (x) => (x.state !== "open" || (x.declines ?? []).some((d) => d.by === me() && d.round === offerRound(x)) ? undefined : { ...x, declines: [...(x.declines ?? []), { by: me(), at: now, round: offerRound(x), ...(why ? { why } : {}) }].slice(-HISTORY), history: withHistory(x, { at: now, what: "declined", by: me(), ...(why ? { why } : {}) }) }));
			return { text: it.dispatch ? declinedAnswer(id) : `Declined ${id}; sb offers it to the next main whose topic covers it, or to the tower.`, details: { item: id } };
		}
		if (p.action === "unplaceable") {
			if (who() !== "tower") throw new Error(`Only a tower of the project marks pool item ${id} unplaceable; a main declines it (pool {action: "return"})`);
			await towerMay(key, project);
			const refusal = markUnplaceable(guiDir, key, id, { by: me(), why: why ?? "", now });
			if (refusal) throw new Error(`Not marked: ${refusal}`);
			return { text: `Marked ${id} unplaceable; the sb server tells the head tower once at its next look.`, details: { item: id } };
		}
		if (p.action === "offer" || p.action === "return") {
			if (it.state !== "claimed" || !it.claim || !mine(it.claim.by)) throw new Error(`Pool item ${id} is not yours to return`);
			const copy = (ledgerList(s.branch())?.tasks ?? []).filter((t) => isObject(t.metadata) && isObject(t.metadata.pool) && t.metadata.pool.item === id && t.metadata.pool.claim === it.claim!.n).at(-1);
			if (p.action === "offer") {
				if (!d.read || who() !== "main" || s.openedBy?.startsWith("link:") || !it.dispatch || typeof p.for !== "string" || !p.for.trim() || Object.keys(p).some(k => !["action", "item", "for"].includes(k))) throw new Error("offer takes a dispatched item you hold and for: a local main's session id");
				const by = me(), to = (await forOf(p.for))!, net = await d.read();
				if (by !== me() || d.remote() || who() !== "main" || s.closing || s.saved.successor) throw new Error("The holding main changed");
				checkReceiver(guiDir, net, it, to);
				passDispatch(guiDir, key, it, by, cfg.now(), to, copy);
				return { text: `Offered ${id} on to ${to}. Delete your old todo copy. A decline, failed send or silence for 15 minutes goes to the tower.`, details: { item: id, to } };
			}
			const returned=returnItem(guiDir, key, id, { n: it.claim.n, now, returner: me(), why: why ?? "given back", ...(copy ? { copy } : {}), ...(it.kind === "standing" ? { due: nextDue(it, now, "returned") } : {}) });
			if(it.from?.give){
				if(!returned)throw Error('The give changed or has already finished.');
				return {text:`Return queued for the duty. Delete your own todo copy of ${id}.`,details:{item:id}};
			}
			return { text: `Returned ${id} to the pool with your latest copy. Delete your own copy of it (todo update status deleted).`, details: { item: id } };
		}
		if (p.action === "drop" && isDispatched(it) && (it.dispatch.requester.id === me() || lineage(it.dispatch.requester.id).includes(me())) && !(it.state === "claimed" && it.posted.by === `session:${me()}`)) {
			// The requester's lineage withdraws its own request while no main holds it (the boss, A2: 「允許撤回」); a converted pool_waits item's poster keeps today's drop of a held item (RV-F025).
			const refusal = mayWithdraw(it, me(), lineage);
			if (refusal) throw new Error(`Not dropped: ${refusal}`);
			const next = updateItem(guiDir, key, id, undefined, (x) => (isDispatched(x) && !mayWithdraw(x, me(), lineage) ? withWithdrawn(x, me(), now) : undefined));
			if (!next) throw new Error(`Not dropped: pool item ${id} changed meanwhile; read it again`);
			const offer = pendingOffer(it.dispatch);
			return { text: `Withdrew ${id}${offer ? `; its offered main ${offer.to.slice(0, 8)} is told the offer is void at the server's next look` : ""}.`, details: { item: id } };
		}
		if (p.action === "drop") {
			const tower = who() === "tower", by = me();
			if (tower && it.posted.by !== `session:${by}`) await towerMay(key, project);
			if (by !== me() || d.remote() || (tower && who() !== "tower")) throw new Error("The dropping session changed");
			return dropPost(guiDir, key, id, { by, now, why, tower, todos: who() === "main" ? ledger() : undefined });
		}
		throw new Error(`unknown action ${String(p.action)}`);
	}
	pi.on('before_agent_start',async()=>{const delegate=d.reportTo?.();if(delegate&&role()==='main'&&!s.isTower&&!d.attended()&&me()&&poolEnabled(guiDir))await importGives(kit,delegate);});
	pi.on("before_agent_start", () => {
		if (!registered) return;
		const active = pi.getActiveTools(), want = role() && poolEnabled(guiDir) ? [...new Set([...active, "pool"])] : active.filter((n) => n !== "pool");
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	// A successful tracker call, not a claim attempt, is the event reported home.
	watchClaims(kit,()=>!d.remote()&&!!d.linked?.(),async ticket=>{
		const device=d.reportTo?.();if(device&&d.give)return d.give({op:'box-self',device,ticket});
	});
	// Unposted moves get the defaults at turn end. A held move stays pending until this session or the server posts it.
	pi.on("tool_result", (event, ctx) => {
		const input = event.input as Json | undefined;
		if (event.toolName === "call_tower" && !event.isError && input?.why === "shared" && typeof input.message === "string" && who() === "main" && !d.remote() && poolEnabled(guiDir)) recordPoolSlips(guiDir, ctx.cwd, me(), input.message);
		if (event.toolName === "todo" && !event.isError && !refusePoster()) return withWaiters(event, poolTodoResult(kit, ctx.cwd ?? cfg.cwd(), event, pending, d.duty() === "standing"));
	});
	/** The todo result with who waits for this list, beside the advice on its own waits. */
	const withWaiters = async (event: { content: unknown[]; structuredContent?: unknown }, advice: ReturnType<typeof poolTodoResult>) => {
		const said = await advice, who = role() === "main" && !d.remote() ? waitedBy(kit) : undefined;
		return who ? { content: [...(said?.content ?? event.content), { type: "text" as const, text: who }] as NonNullable<typeof said>["content"], structuredContent: event.structuredContent as NonNullable<typeof said>["structuredContent"] } : said;
	};
	const flushMoves = (cwd: string, wrapping = false) => {
		if (!poolEnabled(guiDir)) { pending.clear(); return ""; }
		return pending.flush(wrapping, file => postMove(guiDir, file, {
			project: poolKey(cwd).project, by: `session:${me()}`, name: name(), now: cfg.now(), from: me(), ledger, automatic: true,
		}));
	};
	pi.on("agent_end", (_event, ctx) => { flushMoves(ctx?.cwd ?? cfg.cwd()); });
	/** The item a todo of this list became, by its uid. */
	const itemOfTodo = (cwd: string, uid: string) => readItems(guiDir, poolKey(cwd).key).filter((i) => i.movedUid === uid || (i.task.uid === uid && i.posted.by === `session:${me()}`)).at(-1);
	/** Gives todos of this list back to the pool in one move of the ledger, which refuses the whole of it or none, and posts them. Todos that moved and were not posted (a crash between the two) are posted now. */
	async function giveBack(cwd: string, uids: readonly string[], why: string): Promise<{ items: Record<string, Item> } | { refusal: string }> {
		const no = !poolEnabled(guiDir) ? "the pool is off" : refusePoster(), list = ledgerOfBranch(s.branch())?.tasks ?? [], live = (t: Json) => t.status !== "deleted" || (isObject(t.moved) && t.moved.to === "pool");
		if (no) return { refusal: no };
		const named = list.filter((t) => typeof t.uid === "string" && uids.includes(t.uid) && live(t)), gone = named.flatMap((t) => (isObject(t.moved) ? [t.moved.moveId] : [])), batch = gone.length ? list.filter((t) => isObject(t.moved) && t.moved.moveId === gone[0]) : named;
		if (named.length !== new Set(uids).size) return { refusal: "the list changed meanwhile" };
		const marks = Object.fromEntries(batch.flatMap((t) => ((m) => (m ? [[t.uid as string, m.item]] : []))(poolMark(t)))), req: { v: 1; sessionId: string; ids: number[]; to: string; expected: unknown; out?: Promise<{ ok: boolean; movePath?: string; refusal?: string }> } = { v: 1, sessionId: me(), ids: batch.map((t) => t.id), to: "pool", expected: list };
		if (!gone.length) noteBack(guiDir, uids, { by: me(), at: cfg.now(), why });
		s.giving = new Set(req.ids);
		let moved: { ok: boolean; movePath?: string; refusal?: string } | undefined;
		try { pi.events.emit("todo:move", req); moved = await req.out; } catch (error) { moved = { ok: false, refusal: (error as Error).message }; } finally { delete s.giving; }
		if (!moved?.ok || !moved.movePath) {
			if (!gone.length && !(ledgerOfBranch(s.branch())?.tasks ?? []).some((t) => uids.includes(String(t.uid)) && t.moved)) dropBackNotes(guiDir, uids);
			return { refusal: moved?.refusal?.slice(0, 300) ?? "the todo list here moves nothing for sb (pi-todo-ledger 0.20 or later does)" };
		}
		pending.add(moved.movePath); flushMoves(cwd);
		const items = Object.fromEntries(uids.flatMap((uid) => ((it) => (it ? [[uid, it]] : []))(marks[uid] ? readItem(guiDir, poolKey(cwd).key, marks[uid]) : itemOfTodo(cwd, uid))));
		if (Object.keys(items).length) dropBackNotes(guiDir, uids);
		return { items };
	}
	return { flushMoves, giveBack, itemOfTodo,
		/** Why this session may not post now, or none: the guard sb-pool refuses its move to `pool` on it (fence.ts). */
		refusal: refusePoster,
		addTool() {
			if (registered) return;
			registered = true;
			const linked = d.linked?.();
			registerHelp(pi, linked ? 'linked' : 'local');
			pi.registerTool({
				name: "pool", label: "pool", description: POOL_DESCRIPTION + (linked ? ' Box duty: post device,to,ticket claims it.' : ''), parameters: poolParameters(linked), defaultActive: false,
				execute: async (_id, params, _signal, _update, ctx) => {
					if (params.action !== 'help' && !poolEnabled(guiDir)) throw new Error("The work pool is off on this computer (config.json pool.enabled: false)");
					checkPoolFields(params, who() === 'tower' ? 'tower' : undefined);
					if (params.action === 'help') return { content: [{ type: 'text', text: poolHelp(linked ? 'linked' : 'local', params.topic) }], details: undefined };
					const { text, details, isError } = await body(params as Json, (ctx as { cwd?: string } | undefined)?.cwd ?? cfg.cwd());
					return { content: [{ type: "text" as const, text }], details, ...(isError && { isError }) };
				},
			});
		},
	};
}

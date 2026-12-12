import { poolList } from './list.ts';
import { ticketField } from '../boardticket.ts';
import { itemAfter, poolWait, postWhat } from './waittool.ts';
import { done } from './done.ts';
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Type } from "typebox";
import { ledgerList } from "../forkimport.ts";
import { panes } from "../herdr.ts";
import { foldName } from "../namefold.ts";
import type { Kit } from "../state.ts";
import type { TurnProof } from "../todoledger.ts";
import { type Topic, taskTargets, topicCovers } from "../topic.ts";
import { claimReservation, deviceRoom } from "../workercap.ts";
import { holdsFor, lineageHead, lineageOf } from "./lineage.ts";
import { postMove, postTask } from "./post.ts";
import { declinedAnswer, isDispatched, mayWithdraw, newDispatch, pendingOffer, withOffer, withWithdrawn } from "./dispatch.ts";
import { claimable, claimedText, HISTORY, type Item, mayClaim, nextDue, offerRound, type PoolMain, withHistory } from "./rule.ts";
import { claimItem, findItem, newUid, postItemOnce, markUnplaceable, poolEnabled, poolKey, poolLinks, readItem, readItems, removeItem, returnItem, updateItem } from "./store.ts";
import {untilInput,timeBlocked} from './timeblock.ts';
import { branchProblem } from "../workerslip.ts";
import { boundRefusal } from "./bound.ts";

// The `pool` tool (docs/specs/2026-12-02-todo-pool.md §3, §4): post fresh work or a move to `pool`, claim (the claim file to import), return, drop, list. A main posts to its own project's pool; a tower to any
// project by path. A move to `pool` that no `pool post` took is posted with the defaults at the end of the session's turn.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const POOL_DESCRIPTION = "post what or move; claim then import. claim {item,device}: pull; post {item,device}: approve. wait: item/#todo, until ISO/2h. done: item/release. return: release/decline. list: open; all adds claimed.";
export const poolParameters = () => Type.Object({
	action: Type.Union([Type.Literal("post"), Type.Literal("wait"), Type.Literal("claim"), Type.Literal("done"), Type.Literal("return"), Type.Literal("drop"), Type.Literal("unplaceable"), Type.Literal("list")]),
	what: Type.Optional(Type.String({ maxLength:120 })), check: Type.Optional(Type.String()), points: Type.Optional(Type.Number()), ticket: Type.Optional(Type.String()), all: Type.Optional(Type.Boolean()),
	move: Type.Optional(Type.String()), project: Type.Optional(Type.String()), every: Type.Optional(Type.String()), for: Type.Optional(Type.String()),
	until: Type.Optional(Type.String()), waitsOn: Type.Optional(Type.Array(Type.String())), after: Type.Optional(Type.Array(Type.String())), item: Type.Optional(Type.String()), why: Type.Optional(Type.String()),
	device: Type.Optional(Type.String()), worker: Type.Optional(Type.Object({ branch: Type.String(), base: Type.Optional(Type.String()), model: Type.Optional(Type.String()) })),
});

/** A local tower run's one pool call (it has no `pool` tool): the mark `pool {action: "unplaceable"}` makes in a pi tower, checked and written by the sb server (server/runtools.ts). */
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
	pull?(item:string,device:string,approve:boolean):Promise<string>;
	priorityProof?: TurnProof;
	/** This main's kind (mainduty.ts), none for a tower. */ duty(): string | undefined;
	/** A teammate's turn runs here. */ remote(): boolean;
	/** This main's topic, none for a session that holds none. */ topic(cwd: string): Topic | undefined;
	/** Whether a person is at this device: on an unattended one with a budget, a claim holds its points in a reservation (§7). */ attended(): boolean;
	/** Phase C (§3): the sb server pushes this main's item to the teammate's device it names (the `pool-push` holder op); its answer, or a throw with the refusal. */ push?(item: string): Promise<string>;
}

export function createPool(kit: Kit, d: PoolDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit;
	const pending = new Set<string>(), ledger = () => ledgerList(s.branch())?.tasks ?? [];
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
		return { to: p.device.trim(), ...(w ? { worker: { branch: String(w.branch), ...(typeof w.base === "string" && w.base ? { base: w.base } : {}), ...(typeof w.model === "string" && w.model ? { model: w.model } : {}) } } : {}) };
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
	async function body(p: Json, cwd: string): Promise<{ text: string; details?: unknown }> {
		const now = cfg.now();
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
				p = {...p,task:{subject,anchor:p.check,points:p.points,metadata:{...(p.ticket ? {ticket:p.ticket} : {})}}};
			}
			// A pi tower's directed post is a dispatched item (docs/specs/2026-12-11-tower-dispatch.md §4, the resident tower): the tower is its requester and places it; the server's look sends the offer.
			if (who() === "tower" && typeof p.for === "string" && p.task !== undefined && p.every === undefined && p.device === undefined) {
				const to = await forOf(p.for), task = p.task as Json, body = [String(task.subject), typeof task.anchor === "string" ? `check: ${task.anchor}` : ""].filter(Boolean).join("\n");
				const made = newDispatch({ event: `post:${me()}:${now}:${String(task.subject)}`, requester: { id: me(), name: name(), tower: true, workspace: s.at.workspaceId }, tower: me(), body, cwd: resolve(cwd, typeof (task.metadata as Json | undefined)?.cwd === "string" ? String((task.metadata as Json).cwd) : project), project, now, uid: newUid() });
				const it = withOffer(made, { to: to!, at: now, by: "run", dlv: createHash("sha256").update(`${made.dispatch.event}\ndispatch\n${to}`).digest("hex").slice(0, 16), tower: me() });
				postItemOnce(guiDir, { ...it, dispatch: { ...it.dispatch, offers: it.dispatch.offers.map((o) => ({ ...o, queued: true as const })) } });
				return { text: `Posted ${it.id} «${it.task.subject}» as a dispatched item offered to ${to!.slice(0, 8)}: the sb server sends the offer; a decline or 15 minutes returns it to you.`, details: { items: [it.id] } };
			}
			const after = itemAfter(p), device = deviceOf(p), by = `session:${me()}`, o = { project, by, name: name(), now, until:untilInput(p.until,now), ...(device ? { device } : {}), ...(typeof p.every === "string" ? { every: p.every } : {}), ...(await forOf(p.for as string | undefined).then((f) => (f ? { for: f } : {}))), ...(after && { after }) };
			const unknown = (o.after ?? []).filter((a) => !readItem(guiDir, at, a));
			if (unknown.length) throw new Error(`after names no item of the pool of ${project}: ${unknown.join(", ")}`);
			if ((p.task === undefined) === (p.move === undefined)) throw new Error("post takes what (fresh work) or move (a movePath from todo move to \"pool\"), one of them");
			const named=device && device.to!=='auto';
			if(named && p.task!==undefined && (timeBlocked(o.until,now) || after?.some(id=>readItem(guiDir,at,id)?.state!=='done')))throw new Error('blocked: post without device, or post when due');
			const items = p.task !== undefined ? [postTask(guiDir, p.task, o, d.priorityProof)] : postMove(guiDir, resolve(cwd, p.move as string), { ...o, from: me(), ledger });
			if (typeof p.move === "string") pending.delete(resolve(cwd, p.move));
			const away: string[] = [];
			// A push the server refuses: fresh work is taken back (nothing was posted); a move's items stay in this pool, since the move already tombstoned them in the list.
			if(named) for(const i of items){
				if(!claimable(i,readItems(guiDir,at),now,i.for?.session,poolLinks(guiDir,at))){updateItem(guiDir,at,i.id,undefined,x=>({...x,device:undefined}));away.push(`${i.id} stays here: blocked until ${timeBlocked(i.until,now)?new Date(i.until!).toISOString():'its dependencies finish'}.`);continue;}
				away.push(await d.push!(i.id).catch((error: Error) => { if (p.task !== undefined) throw (removeItem(guiDir, at, i.id), new Error(`Nothing was posted: ${error.message}`)); return `${i.id} stays in this pool: ${error.message}`; }));
			}
			const auto = device?.to === "auto" ? " If no main here claims it in 5 minutes, the sb server pushes it to a teammate box with room." : "";
			// An item with no target of its own is offered to no main: the project's tower decides who takes it (§4).
			const loose = o.for || (device && device.to !== "auto") ? [] : items.filter((i) => !taskTargets(i.task as Json, i.project).length).map((i) => i.id);
			const hint = loose.length ? ` ${loose.join(", ")}: no target: the tower decides who takes it; add metadata.cwd or an anchor path to have it offered to the main whose topic covers it.` : "";
			return { text: items.length ? `Posted ${items.map((i) => `${i.id} «${i.task.subject}»`).join(", ")} to the pool of ${project}.${auto}${hint}${away.length ? ` ${away.join(" ")}` : ""}` : "That move was posted already.", details: { items: items.map((i) => i.id) } };
		}
		if (d.remote()) throw new Error("a teammate's turn takes no pool action here: this computer's pool is its own"); // review F017
		if (!who() && p.action !== 'wait') throw new Error('this agent may only post or wait; only a tab main claims');
		// A dispatched item named explicitly is found across pools when it is the caller's lineage's offer or claim (docs/specs/2026-12-11-tower-dispatch.md §5, RV-F001, RV-F022), or its requester's to withdraw (A2).
		const named = typeof p.item === "string" && ["claim", "return", "drop"].includes(String(p.action)) ? findItem(guiDir, p.item) : undefined;
		const across = named && named.item.dispatch && (dispatchMine(named.item, me(), lineage) || (p.action === "drop" && (named.item.dispatch.requester.id === me() || lineage(named.item.dispatch.requester.id).includes(me())))) ? named : undefined;
		const { key, project } = across ? { key: across.key, project: across.item.project } : projectOf(cwd, who() === "tower" ? (p.project as string | undefined) : undefined), items = readItems(guiDir, key);
		if (p.action === 'wait') return poolWait(guiDir,key,me(),ledger(),p,now);
		if (p.action === 'list') { const {items:rows} = poolList(guiDir,now,p.all===true,Infinity,{ id: me(), tower: who() === 'tower' }); return {text:rows.map(r=>JSON.stringify(r)).join('\n') || 'No open pool items.',details:{items:rows}}; }
		const id = typeof p.item === "string" ? p.item : undefined, why = typeof p.why === "string" && p.why.trim() ? p.why.trim() : undefined;
		if (p.action === "claim") {
			const m = self(cwd), as = (x: Item) => (x.dispatch ? (dispatchMine(x, me(), lineage, true) ?? me()) : x.for && lineageHead(guiDir, x.for.session) === me() ? x.for.session : me()); // a directed item, and a dispatched item's offer, follow its main's lineage
			const links = poolLinks(guiDir, key), it = id ? items.find((x) => x.id === id) : [...items].filter((x) => !x.source && claimable(x, items, now, as(x), links) && !mayClaim(m, x)).sort((a, b) => Number(as(b) !== me()) - Number(as(a) !== me()) || Number(b.for?.session === me()) - Number(a.for?.session === me()) || a.posted.at - b.posted.at)[0];
			if (!it) throw new Error(id ? `No pool item ${id} in the pool of ${project}` : `Nothing in the pool of ${project} is yours to claim now`);
			if (it.source) throw new Error(`Not claimed: ${boundRefusal({ ...it, source: it.source })}`); // a ticket record only through pi-team-work's T4, which this pool has not yet (docs/specs/2026-12-11-work-store.md §13.2)
			const refusal = mayClaim(m, it);
			if (refusal) throw new Error(`Not claimed: ${refusal}`);
			const uids = new Set((ledgerList(s.branch())?.tasks ?? []).flatMap((t) => (typeof t.uid === "string" ? [t.uid] : [])));
			const got = claimItem(guiDir, key, it.id, { by: me(), now, uids, who: as(it) });
			if ("refusal" in got) throw new Error(`Not claimed: ${got.refusal}`);
			// On an unattended device with a budget the claim holds its points under its task's uid, which the launch takes over; no room gives it back.
			const room = claimReservation(deviceRoom(guiDir, me, d.attended), it.task.points ?? 1, got.item.claim!.uid!);
			if (room) throw (returnItem(guiDir, key, it.id, { n: got.n, now, why: "no room on the device", uncounted: true, release: true }), new Error(`Not claimed: ${room}`));
			return { text: claimedText(got.item, got.n, got.file), details: { item: it.id, claim: got.n, path: got.file } };
		}
		if (!id) throw new Error(`${String(p.action)} needs item`);
		if (p.action === 'done') return done(kit, key, id, who() === 'main', mine);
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
		if (p.action === "return") {
			if (it.state !== "claimed" || !it.claim || !mine(it.claim.by)) throw new Error(`Pool item ${id} is not yours to return`);
			const copy = (ledgerList(s.branch())?.tasks ?? []).filter((t) => isObject(t.metadata) && isObject(t.metadata.pool) && t.metadata.pool.item === id && t.metadata.pool.claim === it.claim!.n).at(-1);
			returnItem(guiDir, key, id, { n: it.claim.n, now, why: why ?? "given back", ...(copy ? { copy } : {}), ...(it.kind === "standing" ? { due: nextDue(it, now, "returned") } : {}) });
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
			if (!(it.posted.by === `session:${me()}` || who() === "tower")) throw new Error(`Pool item ${id} is dropped by its poster, a tower of the project, or the boss`);
			if (it.posted.by !== `session:${me()}`) await towerMay(key, project); // a tower of the project: its workspace's panes are in it (review F009)
			updateItem(guiDir, key, id, undefined, (x) => (x.state === "done" || x.state === "dropped" ? undefined : { ...x, state: "dropped", history: [...x.history, { at: now, what: "dropped", by: me(), ...(why ? { why } : {}) }].slice(-20) }));
			return { text: `Dropped ${id}${it.state === "claimed" ? `; its holder ${it.claim?.by.slice(0, 8)} is told once at the server's next look` : ""}.`, details: { item: id } };
		}
		throw new Error(`unknown action ${String(p.action)}`);
	}
	// Registered inactive with the net tools, and active only while the session is a tab's main or a tower (a chatter promotes first), as boss_topic is.
	pi.on("before_agent_start", () => {
		if (!registered) return;
		const active = pi.getActiveTools(), want = role() && poolEnabled(guiDir) ? [...new Set([...active, "pool"])] : active.filter((n) => n !== "pool");
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	// A move to `pool` this turn that no `pool post` took: posted with the defaults when the turn ends.
	pi.on("tool_result", (event) => {
		const input = event.input as Json | undefined, details = event.details as Json | undefined;
		if (event.toolName === "todo" && !event.isError && input?.action === "move" && input.to === "pool" && typeof details?.movePath === "string" && !refusePoster()) pending.add(details.movePath); // a poster the spec refuses records nothing (review F003)
	});
	const flushMoves = (cwd: string, wrapping = false) => {
		if (!poolEnabled(guiDir)) return void pending.clear();
		for (const file of pending) {
			try { postMove(guiDir, file, { project: poolKey(cwd).project, by: `session:${me()}`, name: name(), now: cfg.now(), from: me(), ledger }); }
			catch (error) { if (wrapping) throw error; /* the server's sweep tries again */ }
			pending.delete(file);
		}
	};
	pi.on("agent_end", (_event, ctx) => flushMoves(ctx?.cwd ?? cfg.cwd()));
	return { flushMoves,
		/** Why this session may not post now, or none: the guard sb-pool refuses its move to `pool` on it (fence.ts). */
		refusal: refusePoster,
		addTool() {
			if (registered) return;
			registered = true;
			pi.registerTool({
				name: "pool", label: "pool", description: POOL_DESCRIPTION, parameters: poolParameters(), defaultActive: false,
				execute: async (_id, params, _signal, _update, ctx) => {
					if (!poolEnabled(guiDir)) throw new Error("The work pool is off on this computer (config.json pool.enabled: false)");
					const { text, details } = await body(params as Json, (ctx as { cwd?: string } | undefined)?.cwd ?? cfg.cwd());
					return { content: [{ type: "text" as const, text }], details };
				},
			});
		},
	};
}

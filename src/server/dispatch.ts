import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { dispatchFolder, mainFacts, openTarget } from "../host/main-facts.ts";
import type { MainLaunch } from "../host/main-launch.ts";
import { clean } from "../board.ts";
import { closeoutOf } from "../closeout.ts";
import type { Pane, Session } from "../herdr.ts";
import { netMembers } from "../reach.ts";
import type { WorkEvent } from "./runevents.ts";
import { routeMatch, towerSender } from "./topicroute.ts";
import { lineageHead, lineageOf } from "../pool/lineage.ts";
import { TAKES, clock, convert, type Dispatch, type Dispatched, isDispatched, mayOffer, mayOpen, newDispatch, type Requester, withHanded, OFFER_MS, offeredLine, offerNotice, ruledLine, pendingOffer, resultWanted, returnedNotice, takenLine, handedNotice, textReplyLine, voidLine, withOffer, withOutcome } from "../pool/dispatch.ts";
import { type Item, WAITS_EVERY_MS, withHistory } from "../pool/rule.ts";
import { poolRound } from "../pool/round.ts";
import { findItem, newUid, poolEnabled, poolKey, postItemOnce, readItem, readItems, readPools, updateItem } from "../pool/store.ts";
import { dispatchWaiting } from "../pool/waitstore.ts";
import { itemStop } from "../rules/gate.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import { checkRepos, readTopic, type Topic, topicCovers, topicsDir, targetName } from "../topic.ts";
import { DELIVERY_UNKNOWN } from "./confirmsend.ts";
import { cutText } from "./logbook.ts";
import { deliveryId } from "./towerseen.ts";

// Tower dispatch in the sb server (docs/specs/2026-12-11-tower-dispatch.md §4, §7): the offer of a dispatched item to one main under the tower identity, the requester's lines, and the minute look's outcomes
// (decline, the 15-minute timeout, a closed lineage, accept, an opened main's claim, a give-back) with `dispatch_returned` to the placing tower. The pure rules are src/pool/dispatch.ts. Nothing here spawns or
// sleeps: the look reads files and sends through the server's own intercom.

export interface OfferHost {
	stateDir: string; now(): number; identity: string;
	/** The offer under the tower identity, `kind=dispatch item=<id>`, which its target confirms. */
	post(to: string, text: string, extra: { item: string; dlv: string }): Promise<{ status: string; code?: string; detail?: string }>;
	/** A code-written line to a session, noWake. */
	note(session: string, text: string): Promise<unknown>;
	/** The logbook entry of the offer (`route`) or an outcome (`dispatch`). */
	book?(e: { kind: "route" | "dispatch"; from: { id: string; name: string }; to: { id: string; name: string }; route: string; text: string }): void;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** The requester tower's host expects the main's milestone (§4 step 4). */
	expect?(requesterTower: string, main: string): void;
}
export type OfferResult = { status: "sent" | "unknown"; item: Dispatched; until: number } | { status: "held"; item: Dispatched; stop: string } | { status: "failed"; item: Dispatched; detail: string };
export const lineageFn = (stateDir: string) => { const memo = {}; return (s: string) => lineageOf(stateDir, s, memo); };
/** The delivery id of an offer: from the item's event and its target, so a repeat keeps one copy at the main (§4 step 2). */
export const offerDlv = (it: Dispatched, to: string) => deliveryId(it.dispatch.event, `dispatch\n${to}`);

/**
 * Posts the item (create-if-absent) and offers it to `to` (§4 steps 2 and 3): the item's own refusals are checked under its lock, the offer written before the send and marked failed when the delivery failed
 * outright (it does not count, RV-F016); a retry to the same main under the same delivery id is the same offer. The requester gets its first line, the logbook a `route` entry.
 */
export async function offerDispatch(h: OfferHost, made: Dispatched, to: { id: string; name: string }, o: { by: "sb" | "run"; topic?: Topic; place: string; route?: string }): Promise<OfferResult> {
	const stand = postItemOnce(h.stateDir, made).item;
	if (!isDispatched(stand)) throw new Error(`pool item ${stand.id} is not a dispatched item`);
	const key = poolKey(stand.project).key, dlv = offerDlv(stand, to.id), now = h.now();
	let refusal: string | undefined;
	const stop = itemStop(h.stateDir, stand, now, to.id); // a rule of the boss: the offer is written and waits for the look after the rule's end
	const offered = updateItem(h.stateDir, key, stand.id, undefined, (x) => {
		if (!isDispatched(x)) return void (refusal = "not a dispatched item");
		if (dispatchWaiting(x, now)) return void (refusal = `pool item ${x.id} is still waiting`);
		const p = pendingOffer(x.dispatch);
		if (p && p.dlv === dlv) return x; // the same offer again: resent, not a second one
		refusal = mayOffer(x, to.id, h.identity, lineageFn(h.stateDir), now);
		if (refusal) return undefined;
		const next = withOffer(x, { to: to.id, at: now, by: o.by, dlv, tower: h.identity });
		return { ...(stop ? holdOffer(next) : next), history: withHistory(x, { at: now, what: "offered", by: to.id }) };
	}) as Dispatched | undefined;
	if (!offered) throw new Error(refusal ?? `pool item ${stand.id} is busy; try again`);
	const r = offered.dispatch.requester;
	if (stop) {
		if (!r.tower) await h.note(r.id, ruledLine(offered, to, stop)).catch(() => undefined);
		h.log("dispatch-offer", { item: offered.id, to: to.id, outcome: "held" });
		return { status: "held", item: offered, stop };
	}
	const until = pendingOffer(offered.dispatch)!.at + OFFER_MS;
	const sent = await h.post(to.id, offerNotice(offered, o.topic, until, o.place), { item: offered.id, dlv }).catch((e: Error) => ({ status: "failed", code: "error", detail: e.message }));
	if (sent.status !== "sent" && sent.code !== DELIVERY_UNKNOWN) {
		const back = updateItem(h.stateDir, key, offered.id, undefined, (x) => (isDispatched(x) ? withOffer(x, { to: to.id, at: now, by: o.by, dlv, tower: h.identity, failed: true }) : undefined)) as Dispatched | undefined;
		h.log("dispatch-offer", { item: offered.id, to: to.id, outcome: "failed" });
		return { status: "failed", item: back ?? offered, detail: cutText(`${sent.code ?? sent.status} ${sent.detail ?? ""}`, 160) };
	}
	if (r.tower) { if (resultWanted(offered.dispatch)) h.expect?.(r.id, to.id); }
	else await h.note(r.id, offeredLine(offered, to, until, o.by === "sb", o.route)).catch(() => undefined);
	try { h.book?.({ kind: "route", from: { id: r.id, name: r.name ?? r.id }, to, route: o.route ?? o.place, text: `${offered.id} «${offered.task.subject}»` }); } catch (e) { h.log("dispatch-error", { item: offered.id, text: cutText((e as Error).message, 200) }); }
	h.log("dispatch-offer", { item: offered.id, to: to.id, outcome: sent.status === "sent" ? "sent" : "unknown" });
	return { status: sent.status === "sent" ? "sent" : "unknown", item: offered, until };
}

/** The pending offer waits for the end of a rule, or for the car book: the look sends it then, as it sends a queued one. */
const holdOffer = (it: Dispatched): Dispatched => ((p) => ({ ...it, dispatch: { ...it.dispatch, offers: it.dispatch.offers.map((o) => (o === p ? { ...o, queued: true as const, ruled: true as const } : o)) } }))(pendingOffer(it.dispatch));

/** What the minute look reads and sends through (poolwatch.ts passes its own deps). */
export interface LookHost {
	stateDir: string; now(): number;
	live(): ReadonlySet<string>;
	note(session: string, text: string): Promise<boolean>;
	/** A message that wakes its session (a queued offer). */ tell?(session: string, text: string): Promise<boolean>;
	/** A queued offer under the server's name, `kind=dispatch item=<id>` (TD-F004). */ offer?(session: string, text: string, item: string): Promise<boolean>;
	tellTower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
	/** An item that may not be offered now (poolwatch.ts): its offer that was not sent yet waits, with no timeout, and no tower is asked to place it. */ held?(it: Dispatched): boolean;
	towerWorkspace?(identity: string): string | undefined;
	nameOf?(session: string): string | undefined;
	expect?(requesterTower: string, main: string): void;
	book?(e: { kind: "dispatch"; tower: string; from: { id: string; name: string }; to: { id: string; name: string }; route: string; text: string }): void;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}

/** Whether the offered lineage is closed by the lease's holder facts (RV-F013): its head is not live, has no role record and no close-out; a broker gap (nobody live) is never closed. */
function closedLineage(h: LookHost, session: string): boolean {
	const live = h.live();
	if (!live.size) return false;
	const head = lineageHead(h.stateDir, session);
	if (live.has(head)) return false;
	return !readRecords(h.stateDir).some((r) => idOfFile(r.record.file) === head) && !closeoutOf(h.stateDir, head);
}

/** One look at every dispatched item (§7): offer outcomes, accepts, opened mains' claims, and the notices to the placing tower, each told once per round and outcome (a returned item again every 2 hours). */
export async function dispatchLook(h: LookHost, round = poolRound(h.stateDir)): Promise<void> {
	const now = h.now(), lineage = lineageFn(h.stateDir), name = (s: string) => h.nameOf?.(s) ?? s.slice(0, 8);
	const book = (it: Dispatched, outcome: string, to: string) => { try { h.book?.({ kind: "dispatch", tower: it.dispatch.tower, from: { id: it.dispatch.requester.id, name: it.dispatch.requester.name ?? it.dispatch.requester.id }, to: { id: to, name: name(to) }, route: it.dispatch.route ?? "", text: `${outcome} ${it.id} «${it.task.subject}»` }); } catch { /* the logbook is best effort */ } };
	const towerOf = (it: Dispatched) => h.towerWorkspace?.(it.dispatch.tower);
	/** To the placing tower: its service, or with none (the resident pi tower, TD-F004) its own session. */
	const toTower = async (it: Dispatched, text: (pi: boolean) => string, key: string) => (await h.tellTower(towerOf(it), text(false), key).catch(() => false)) || (towerOf(it) === undefined && (await (h.tell ?? h.note)(it.dispatch.tower, text(true)).catch(() => false))); // a pi tower gets the calls it has (TD-F014)
	for await (const { key, items } of round.projects()) for (const raw of items) {
		if (!isDispatched(raw)) continue;
		try { await lookOne(raw, key); } catch (e) { h.log("dispatch-error", { item: raw.id, text: cutText((e as Error).message, 200) }); }
	}
	async function lookOne(it: Dispatched, key: string): Promise<void> {
		const d = it.dispatch, p = pendingOffer(d);
		const wait = () => { if (!p!.ruled) updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.state === "open" && pendingOffer(x.dispatch)?.dlv === p!.dlv ? holdOffer(x) : undefined)); };
		if (it.state === "dropped" && !d.withdrawn) { // dropped by a tower or the boss (TD-F012): a pending offer's main hears once that the offer is void
			if (!p || d.noted?.void !== undefined || !(await h.note(p.to, voidLine(it, "a tower or the boss dropped it")).catch(() => false))) return;
			updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) ? { ...x, dispatch: { ...x.dispatch, noted: { ...x.dispatch.noted, void: now } } } : undefined));
			return void h.log("dispatch", { item: it.id, outcome: "dropped", to: p.to });
		}
		if (d.withdrawn) { // withdrawn by its requester (the boss, A2: 「允許撤回」): a pending offer's main hears one void line, and the logbook records it once
			if (d.withdrawn.told !== undefined) return;
			if (p && !(await h.note(p.to, voidLine(it)).catch(() => false))) return;
			updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.withdrawn ? { ...x, dispatch: { ...x.dispatch, withdrawn: { ...x.dispatch.withdrawn, told: now } } } : undefined));
			h.log("dispatch", { item: it.id, outcome: "withdrawn", ...(p ? { to: p.to } : {}) });
			return void book(it, "withdrawn", p?.to ?? d.withdrawn.by);
		}
		// An offer's outcome: accepted by its lineage's claim, declined (pool return on the open item), closed by the holder facts, or 15 minutes with no answer.
		// A rule of the boss stops the work: the offer waits, with no timeout, until the rule ends. A decline still counts.
		if (p && it.state === "open" && itemStop(h.stateDir, it, now, p.to) && !(it.declines ?? []).some((x) => x.at >= p.at && (x.by === p.to || lineage(p.to).includes(x.by)))) {
			return wait();
		}
		if (p?.queued && it.state === "open" && (p.ruled || now - p.at < OFFER_MS) && !closedLineage(h, p.to)) { // a pi tower's directed post (§4, the resident tower): the offer goes now, as kind=dispatch under the server's name, unless 15 min passed since the post or its main closed (TD-F004)
			if (dispatchWaiting(it, now)) return;
			if (h.held?.(it)) return wait();
			const send = (to: string, text: string) => (h.offer ? h.offer(to, text, it.id) : (h.tell ?? h.note)(to, text));
			const receiver = lineageHead(h.stateDir, p.to);
			const sent = await send(receiver, offerNotice(it, readTopic(topicsDir(h.stateDir), receiver), now + OFFER_MS, typeof it.task.metadata?.cwd === "string" ? targetName(it.task.metadata.cwd) : it.project)).catch(() => false);
			// Another holder may already have passed it on while the send was in flight.
			const next = updateItem(h.stateDir, key, it.id, undefined, x => {
				if (!isDispatched(x) || x.state !== "open" || x.dispatch.round !== p.round || pendingOffer(x.dispatch)?.dlv !== p.dlv) return;
				if (!sent && p.from) return withOutcome(x, "failed", now, "offer delivery failed");
				const { queued: _queued, ruled, ...delivered } = p;
				if (!sent) return ruled ? { ...x, dispatch: { ...x.dispatch, offers: x.dispatch.offers.map(o => o.dlv === p.dlv && o.round === p.round ? { ...delivered, queued: true as const, at: now } : o) } } : undefined; // the usual 15 minutes start
				return { ...x, for: { session: p.to, until: now + OFFER_MS }, dispatch: { ...x.dispatch, offers: x.dispatch.offers.map(o => o.dlv === p.dlv && o.round === p.round ? { ...delivered, at: now } : o) } };
			});
			if (next && isDispatched(next) && (p.from || (p.ruled && sent))) {
				book(next, !sent ? "delivery failed" : p.from ? "offered on" : "offered", receiver);
				if (sent && d.requester.tower && resultWanted(d)) h.expect?.(d.requester.id, receiver);
				if (!sent) await returned(next, key, "failed");
			}
			return;
		}
		if (p) {
			const mine = (s: string) => s === p.to || lineage(p.to).includes(s);
			let outcome: "accepted" | "declined" | "closed" | "timeout" | undefined, why: string | undefined;
			if (it.state === "claimed" && it.claim && it.claim.opening === undefined && mine(it.claim.by)) outcome = "accepted";
			else if (it.state === "open") {
				const dec = (it.declines ?? []).filter((x) => x.at >= p.at && mine(x.by)).at(-1);
				if (dec) (outcome = "declined", why = dec.why);
				else if (closedLineage(h, p.to)) outcome = "closed";
				else if (now - p.at >= OFFER_MS) outcome = "timeout";
			}
			if (!outcome) return;
			const next = updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.state === it.state && x.dispatch.round === p.round && pendingOffer(x.dispatch)?.dlv === p.dlv ? withOutcome(x, outcome!, now, why) : undefined)) as Dispatched | undefined;
			if (!next) return;
			h.log("dispatch", { item: it.id, outcome, to: p.to });
			book(next, outcome, p.to);
			if (outcome === "accepted") return void (await taken(next, key, it.claim!.by));
			return void (await returned(next, key, outcome));
		}
		// A late accept (TD-F006): a lineage offered it this round claims after its decline or timeout; taken as an accept.
		if (it.state === "claimed" && it.claim && it.claim.opening === undefined && d.noted?.outcome === undefined && d.offers.some((o) => o.round === d.round && o.outcome !== undefined && o.outcome !== "failed" && o.outcome !== "accepted" && (o.to === it.claim!.by || lineage(o.to).includes(it.claim!.by)))) {
			h.log("dispatch", { item: it.id, outcome: "accepted", to: it.claim.by });
			book(it, "accepted", it.claim.by);
			return void (await taken(it, key, it.claim.by));
		}
				// An opened main's claim: the requester hears once, when the opened main runs.
		if (it.state === "claimed" && it.claim && d.opened?.main === it.claim.by && d.noted?.outcome === undefined && h.live().has(it.claim.by)) {
			book(it, "opened", it.claim.by);
			return void (await taken(it, key, it.claim.by));
		}
		if (it.state !== "open" || h.held?.(it)) return;
		if (d.handed && d.handed.round === d.round && d.handed.told === undefined) {
			const from = d.handed.from, ok = await toTower(it, (pi) => handedNotice(it, from, pi), `dispatch:${it.id}#${d.round}:handed`);
			if (ok) updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.handed ? { ...x, dispatch: { ...x.dispatch, handed: { ...x.dispatch.handed, told: now } } } : undefined));
			return;
		}
		// A returned item not yet told (a give-back, a lapsed lease, a failed open), or still returned 2 hours after the last notice; never once marked unplaceable this round.
		if (d.returned && (d.returned.told === undefined || (!d.held && now - d.returned.told >= WAITS_EVERY_MS)) && !(it.unplaceable && it.unplaceable.at >= d.returned.at)) await returned(it, key, d.held ? "held" : d.returned.told === undefined ? "returned" : "again");
	}
	async function taken(it: Dispatched, key: string, by: string): Promise<void> {
		const r = it.dispatch.requester;
		if (r.tower) { if (resultWanted(it.dispatch)) h.expect?.(r.id, by); }
		else await h.note(r.id, takenLine(it, { id: by, name: name(by) })).catch(() => false);
		updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.round === it.dispatch.round && x.claim?.by === by ? { ...x, dispatch: { ...x.dispatch, noted: { ...x.dispatch.noted, outcome: now } } } : undefined));
	}
	async function returned(it: Dispatched, key: string, outcome: string): Promise<void> {
		const d = it.dispatch, at = d.returned?.at ?? now;
		// The car book routes a lead's offer timeout and an acceptor's give-back to the current duty.
		// A tower's own placement, a failed open and a hold still use the normal dispatch route.
		if (h.held?.(it)) return; // a later look tells it
		if (d.authors?.length && !d.held && !d.handed && (d.returned?.giveBack || (!d.opened && d.offers.at(-1)?.by === 'sb'))) return;
		const ok = await toTower(it, (pi) => returnedNotice(it, pi), `dispatch:${it.id}#${d.round}:${outcome}:${at}${outcome === "again" ? `:${now}` : ""}`);
		if (ok) updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.round === d.round && x.dispatch.returned?.at === at ? { ...x, dispatch: { ...x.dispatch, returned: { ...x.dispatch.returned, told: now } } } : undefined));
		if (outcome === "held" || outcome === "returned") book(it, outcome, it.claim?.by ?? d.offers.at(-1)?.to ?? d.tower);
	}
}

// --- the tower side (§4): tower_reply {forward} offers, boss_open_main {forward}/{pool}/plain opens -----------------------------------------------------------------------------

/** What a run's dispatch calls read (runtools.ts passes its host). */
export interface RunSide {
	stateDir: string; identity: string; label: string; workspace: string; now(): number;
	reach: { read(): Promise<{ sessions: Session[]; ps: Pane[] }>; post(to: string, message: string, kind: "dispatch", scope: string, reply: boolean, origin?: string, why?: undefined, extra?: { item: string; dlv: string }, confirm?: boolean): Promise<{ status: string; code?: string; detail?: string }> };
	/** A session opened for a teammate's device (either witness). */
	peer(id: string): boolean;
	/** This tower expects a main's reply (its own workspace's expects). */
	expect(to: string, name: string, text: string): void;
	/** Another tower of this slot expects it (a hand-over's requester tower, RV-F020). */
	expectFor?(tower: string, main: string): void;
	/** The workspace's checkout. */
	checkout?(): Promise<string | undefined>;
	/** The tower identity of a workspace of this slot. */
	towerIdOf?(workspace: string): string;
	book?: OfferHost["book"];
	/** A code-written noWake line to a session (the requester's first line). */
	note?(session: string, text: string): Promise<unknown>;
	log?(event: string, facts: Record<string, string | number | boolean>): void;
}
export const openEvent = (sender: string, request: string) => `open:${createHash("sha256").update(`${sender}\n${request}`).digest("hex").slice(0, 16)}`;
const towerRequester = (h: RunSide): Requester => ({ id: h.identity, name: `tower of ${h.label}`, tower: true, workspace: h.label });
/** The requester of a work event (§3): its sender when that is a session, else the forwarding tower. */
export function requesterOf(h: RunSide, ev: WorkEvent): Requester {
	return ev.kind === "route" && !towerSender(ev.from.id) ? { id: ev.from.id, ...(ev.from.name ? { name: ev.from.name } : {}) } : towerRequester(h);
}
/**
 * Why a pool_waits item stays as it is and is not converted (coordinator, 2026-12-11): a person's directed item is never offered to agents (boss B1), and an item bound to a ticket or a teammate's device stays
 * that binding's; the work store refuses offered reach on such records. The run falls back to today's text forward.
 */
export function unconvertible(it: Item): string | undefined {
	if (it.for) return `it is directed at ${it.for.session.slice(0, 8)}`;
	if (it.forUser !== undefined) return `it is assigned to ${it.forUser.slice(0, 40)}`;
	if (typeof it.task.metadata?.ticket === "string") return `it is bound to ticket ${it.task.metadata.ticket}`;
	if (it.device || it.from || it.away) return "it is bound to a teammate's device";
	return undefined;
}
/** The item a work event makes (posted lazily by the offer or the open), or the one a pool notice names (a pool_waits item converted, RV-F007). */
export function itemOfEvent(h: RunSide, ev: WorkEvent, cwd: string): Dispatched {
	if (ev.item) {
		const found = findItem(h.stateDir, ev.item);
		if (!found) throw new Error(`No pool item ${ev.item} on this computer any more`);
		if (isDispatched(found.item)) return found.item;
		if (ev.kind !== "waits") throw new Error(`pool item ${ev.item} is no dispatched item`);
		const taken = (it: Item | undefined) => { if (it?.state !== "open") throw new Error(`pool item ${ev.item} needs nobody any more: ${it?.state === "claimed" && it.claim ? `main ${it.claim.by.slice(0, 8)} claimed it` : it ? `it is ${it.state}` : "it is gone"}. Nothing is left to hand on.`); };
		taken(found.item);
		const stays = unconvertible(found.item);
		if (stays) throw new Error(`pool item ${ev.item} stays as it is and is not dispatched: ${stays}. Hand it on as before: a tower_reply to the main that should take it, without forward, naming pool {"action":"claim","item":"${ev.item}"}.`);
		const by = found.item.posted.by, requester: Requester = by.startsWith("session:") ? { id: by.slice(8), ...(found.item.posted.name ? { name: found.item.posted.name } : {}) } : towerRequester(h);
		const made = convert(found.item, { tower: h.identity, requester, now: h.now() });
		const wrote = updateItem(h.stateDir, found.key, ev.item, undefined, (x) => (x.dispatch || x.state !== "open" ? undefined : made));
		if (!wrote) taken(readItem(h.stateDir, found.key, ev.item));
		return (wrote ?? readItem(h.stateDir, found.key, ev.item)) as Dispatched;
	}
	const boss: Dispatch["boss"] = ev.kind === "boss" ? { own: true } : ev.kind === "relay" && ev.ask ? { relayed: ev.ask } : undefined;
	// A route the direct path tried first keeps that try's key (its derived id), so the direct try, the run's forward and a retry name one item (§3, `id`).
	return newDispatch({ event: ev.dlv ?? ev.id, requester: requesterOf(h, ev), tower: h.identity, ...(ev.route ? { route: ev.route } : {}), ...(boss ? { boss } : {}), body: ev.body, cwd, project: poolKey(cwd).project, now: h.now(), uid: newUid() });
}
/** Where a work event's work is (§3, `metadata.cwd`): the route's path as its sender gave it; else the offered main's topic entry or folder, the topic the run records, or the workspace's checkout. */
async function cwdOf(h: RunSide, ev: WorkEvent, net: { sessions: Session[]; ps: Pane[] }, o: { main?: string; project?: string; repos?: readonly string[]; checkout?: string }): Promise<string> {
	const at = ev.route ? routeMatch({ stateDir: h.stateDir, net, workspace: h.workspace, from: ev.from, route: ev.route }).at : undefined;
	if (o.main) {
		const own = readTopic(topicsDir(h.stateDir), o.main)?.repos.find(r => isAbsolute(r));
		const session = net.sessions.find(s => s.id === o.main);
		return at ?? own ?? (session?.cwd || net.ps.find(p => p.pane_id === session?.herdrLocation?.paneId)?.cwd) ?? (await h.checkout?.().catch(() => undefined)) ?? h.stateDir;
	}
	return openTarget({ at, route: ev.route, project: o.project, repos: o.repos, checkout: o.checkout ?? await h.checkout?.() ?? h.stateDir });
}

/** A local run needs the future checkout and requester before it can check its picker. Reuse the routing lookup, never itemOfEvent (it can write). */
export async function runMainFacts(h: RunSide, args: Record<string, unknown>, ev?: WorkEvent) {
	const net = await h.reach.read(), checkout = await h.checkout?.() ?? h.stateDir;
	const str = (key: string) => typeof args[key] === "string" ? args[key] : undefined;
	const pool = str("pool") ?? ev?.item, fork = str("fork"), adopt = str("adopt"), sender = str("sender") ?? "";
	if (args.project !== undefined && typeof args.project !== "string") throw new Error("project must be a checkout path");
	const project = args.project;
	const source = { stateDir: h.stateDir, workspace: h.workspace, checkout, net, pool, fork, adopt, sender, project, converting: ev?.kind === "waits" };
	if (pool || fork || adopt || args.duty === "standing" || !poolEnabled(h.stateDir)) return mainFacts(source);
	const event = ev ?? { id: "", kind: "tower", from: { id: h.identity }, body: "" };
	const cwd = await cwdOf(h, event, net, { checkout, project, repos: args.repos === undefined ? undefined : checkRepos(args.repos) });
	const session = net.sessions.find(s => s.id === sender || s.name === sender);
	const requester = ev ? requesterOf(h, ev) : session && !towerSender(session.id) ? session : towerRequester(h);
	return mainFacts({ ...source, dispatch: { cwd, sender: requester } });
}

/** `tower_reply {to, forward}` on a work event (§4): the refusals of step 1, the offer (step 2), the requester's line (step 3) and the run's answer (step 4). */
export async function forwardWork(h: RunSide, ev: WorkEvent, target: Session): Promise<{ text: string; details: Record<string, unknown>; settles: string[] }> {
	const net = await h.reach.read(), name = clean(target.name ?? target.id, 40);
	if (h.peer(target.id) || (ev.from.id !== "boss" && ev.from.id !== "sb" && h.peer(ev.from.id))) throw new Error(`${h.peer(target.id) ? `Session ${name}` : `${clean(ev.from.id, 40)}, the sender,`} was opened for a teammate's device, so no dispatched work goes to it or from it.`);
	const m = netMembers(net.sessions, net.ps).find((x) => x.s.id === target.id);
	if (!m || m.role !== "main" || !TAKES.has(m.duty)) throw new Error(`${name} is ${m ? (m.role === "member" ? "a chatter" : m.role === "main" ? `a main of kind ${m.duty}` : `a ${m.role}`) : "no main of this computer"}: only a coordinator or standing main takes dispatched work: open a main with boss_open_main {forward: "${ev.id}"}`);
	const head = lineageHead(h.stateDir, target.id);
	if (head !== target.id) throw new Error(`${name} handed over to session ${head}: forward the work there`);
	const cwd = await cwdOf(h, ev, net, { main: target.id }), made = itemOfEvent(h, ev, cwd);
	const at = typeof made.task.metadata?.cwd === "string" ? made.task.metadata.cwd : cwd, topic = readTopic(topicsDir(h.stateDir), target.id);
	if (topic && !topicCovers(topic, at)) throw new Error(`${name}'s topic does not cover ${targetName(at)}: open a main, or widen its topic only if it asks`);
	const host: OfferHost = { stateDir: h.stateDir, now: h.now, identity: h.identity, post: (to, text, extra) => h.reach.post(to, text, "dispatch", "session", false, undefined, undefined, extra, true), note: (session, text) => h.note?.(session, text) ?? Promise.resolve(), log: h.log ?? (() => {}), ...(h.book ? { book: h.book } : {}), expect: (tower, main) => (tower === h.identity ? h.expect(main, name, `dispatched work ${made.id}`) : h.expectFor?.(tower, main)) };
	const done = await offerDispatch(host, made, { id: target.id, name }, { by: "run", ...(topic ? { topic } : {}), place: targetName(at), ...(ev.route ? { route: ev.route } : {}) });
	if (done.status === "failed") throw new Error(`${name} did not take the offer of ${done.item.id} (${done.detail}); it does not count: offer it again, or open a main for it.`);
	if (done.status === "held") return { text: `${done.item.id} «${done.item.task.subject}» waits for ${name} (session ${target.id}): sb offers it by itself once the rule ends. Do not offer it again. ${done.stop}`, details: { item: done.item.id, to: target.id, held: true }, settles: [ev.id] };
	const r = done.item.dispatch.requester;
	return { text: `Offered ${done.item.id} «${done.item.task.subject}» to ${name} (session ${target.id}) until ${clock(done.until)}. ${r.tower ? (resultWanted(done.item.dispatch) ? "Relay the outcome when the main reports" : "It is that main's once it takes it, and no report comes") : `sb tells ${clean(r.name ?? r.id, 40)} where it went and who takes it`}; a decline or no answer comes back to you as dispatch_returned.`, details: { item: done.item.id, to: target.id, until: done.until }, settles: [ev.id] };
}

/** A topic the run gives must cover the item's target, checked before anything is posted or opened (spec §4; TD-F003, TD-F016). */
export function topicMiss(repos: readonly unknown[] | undefined, it: Item): string | undefined {
	const list = (repos ?? []).filter((x): x is string => typeof x === "string"), target = typeof it.task.metadata?.cwd === "string" ? it.task.metadata.cwd : it.project;
	return list.length && !topicCovers({ repos: list }, target) ? `Nothing opened: the topic's repos do not cover pool item ${it.id}'s target ${targetName(target)}; record a topic whose repos cover it` : undefined;
}
/**
 * The item a `boss_open_main` dispatches (§4): `forward` makes it from a work event, `pool` names a dispatched item (refused while offered, after this round's open, held, or withdrawn), and a plain open posts it
 * from `request` and `sender` (the tower's own words). The opener then claims it for the reserved id (pool/open.ts); a repository another workspace holds hands it to that workspace's tower (M11).
 */
export async function dispatchForOpen(h: RunSide, o: { ev?: WorkEvent; pool?: string; request?: string; sender?: string; project?: string; repos?: readonly string[] }): Promise<Dispatched | undefined> {
	if (o.pool !== undefined) {
		const found = findItem(h.stateDir, o.pool);
		if (!found || !isDispatched(found.item)) return undefined;
		return checked(found.item);
	}
	const net = await h.reach.read();
	if (o.ev?.item) {
		const item = findItem(h.stateDir, o.ev.item)?.item;
		if (item) validateTarget(item); // before converting a pool_waits item
		return checked(itemOfEvent(h, o.ev, item?.project ?? h.stateDir));
	}
	if (!o.ev && !o.request?.trim()) throw new Error("Nothing opened: request is required unless forward or pool is given (TD-F010)");
	const cwd = await cwdOf(h, o.ev ?? { id: "", kind: "tower", from: { id: h.identity }, body: "" }, net, o);
	if (o.ev) return post(itemOfEvent(h, o.ev, cwd));
	const sender = net.sessions.find((s) => s.id === o.sender || s.name === o.sender);
	const requester: Requester = sender && !towerSender(sender.id) ? { id: sender.id, ...(sender.name ? { name: sender.name } : {}) } : towerRequester(h);
	const event = openEvent(requester.id, o.request!);
	return post(newDispatch({ event, requester, tower: h.identity, body: o.request!, cwd, project: poolKey(cwd).project, now: h.now(), uid: newUid() }));

	function validateTarget(item: Item) {
		if (o.project !== undefined) dispatchFolder(item.project, item.task.metadata?.cwd ?? item.project, false, item.project, o.project);
		const miss = topicMiss(o.repos, item);
		if (miss) throw new Error(miss);
	}
	function checked(item: Dispatched) {
		const refusal = mayOpen(item, h.identity);
		if (refusal) throw new Error(`Nothing opened: ${refusal}`);
		validateTarget(item);
		return item;
	}
	function post(fresh: Dispatched): Dispatched {
		validateTarget(fresh);
		return checked(postForOpen(h.stateDir, fresh));
	}
}
/** The event id survives retries across pools and openers. Never post a second copy under another project. */
export function postForOpen(stateDir: string, fresh: Dispatched): Dispatched {
	const previous = findItem(stateDir, fresh.id)?.item;
	if (previous && (previous.project !== fresh.project || dispatchFolder(previous.project, previous.task.metadata?.cwd, false, previous.project) !== dispatchFolder(fresh.project, fresh.task.metadata?.cwd, false, fresh.project)))
		throw new Error(`Pool item ${fresh.id} already targets ${previous.task.metadata?.cwd ?? previous.project}; a retry cannot change its project`);
	const stand = postItemOnce(stateDir, fresh).item;
	if (!isDispatched(stand)) throw new Error(`Pool item ${fresh.id} is not dispatched`);
	return stand;
}
/** The hand-over to the workspace that holds the item's repository (M11): `dispatch.tower` and `handed` set; the minute look sends that tower `dispatch_handed`. */
export function handOver(h: Pick<RunSide, "stateDir" | "towerIdOf" | "now" | "log">, it: Dispatched, workspace: string, launch?: MainLaunch): Dispatched {
	const to = h.towerIdOf?.(workspace) ?? workspace, key = poolKey(it.project).key;
	const next = updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) ? { ...withHanded(x, to, h.now(), launch), history: withHistory(x, { at: h.now(), what: "handed", by: to }) } : undefined)) as Dispatched | undefined;
	if (!next) throw new Error(`pool item ${it.id} is busy; try again`);
	h.log?.("dispatch", { item: it.id, outcome: "handed", to });
	return next;
}
/** The intake's line to a main that writes to the tower while it holds an open offer (RV-F009): once per offer, noWake. */
export async function hintOffers(stateDir: string, from: string, now: number, send: (text: string) => Promise<unknown>): Promise<void> {
	for (const { key } of readPools(stateDir)) for (const it of readItems(stateDir, key)) {
		const p = isDispatched(it) ? pendingOffer(it.dispatch) : undefined;
		if (!p || p.to !== from || p.hinted !== undefined || p.queued) continue;
		const marked = updateItem(stateDir, key, it.id, undefined, (x) => (isDispatched(x) && pendingOffer(x.dispatch)?.dlv === p.dlv && pendingOffer(x.dispatch)?.hinted === undefined ? { ...x, dispatch: { ...x.dispatch, offers: x.dispatch.offers.map((o) => (o.dlv === p.dlv && o.round === p.round ? { ...o, hinted: now } : o)) } } : undefined));
		if (marked) await send(textReplyLine(it.id)).catch(() => undefined);
	}
}

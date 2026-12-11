import { closeoutOf } from "../closeout.ts";
import { lineageHead, lineageOf } from "../pool/lineage.ts";
import { type Dispatched, isDispatched, mayOffer, OFFER_MS, offeredLine, offerNotice, pendingOffer, returnedNotice, takenLine, handedNotice, withOffer, withOutcome } from "../pool/dispatch.ts";
import { WAITS_EVERY_MS, withHistory } from "../pool/rule.ts";
import { poolKey, postItemOnce, readItems, readPools, updateItem } from "../pool/store.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import type { Topic } from "../topic.ts";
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
export type OfferResult = { status: "sent" | "unknown"; item: Dispatched; until: number } | { status: "failed"; item: Dispatched; detail: string };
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
	const offered = updateItem(h.stateDir, key, stand.id, undefined, (x) => {
		if (!isDispatched(x)) return void (refusal = "not a dispatched item");
		const p = pendingOffer(x.dispatch);
		if (p && p.dlv === dlv) return x; // the same offer again: resent, not a second one
		refusal = mayOffer(x, to.id, h.identity, lineageFn(h.stateDir), now);
		return refusal ? undefined : { ...withOffer(x, { to: to.id, at: now, by: o.by, dlv, tower: h.identity }), history: withHistory(x, { at: now, what: "offered", by: to.id }) };
	}) as Dispatched | undefined;
	if (!offered) throw new Error(refusal ?? `pool item ${stand.id} is busy; try again`);
	const until = pendingOffer(offered.dispatch)!.at + OFFER_MS;
	const sent = await h.post(to.id, offerNotice(offered, o.topic, until, o.place), { item: offered.id, dlv }).catch((e: Error) => ({ status: "failed", code: "error", detail: e.message }));
	if (sent.status !== "sent" && sent.code !== DELIVERY_UNKNOWN) {
		const back = updateItem(h.stateDir, key, offered.id, undefined, (x) => (isDispatched(x) ? withOffer(x, { to: to.id, at: now, by: o.by, dlv, tower: h.identity, failed: true }) : undefined)) as Dispatched | undefined;
		h.log("dispatch-offer", { item: offered.id, to: to.id, outcome: "failed" });
		return { status: "failed", item: back ?? offered, detail: cutText(`${sent.code ?? sent.status} ${sent.detail ?? ""}`, 160) };
	}
	const r = offered.dispatch.requester;
	if (r.tower) h.expect?.(r.id, to.id);
	else await h.note(r.id, offeredLine(offered, to, until, o.by === "sb", o.route)).catch(() => undefined);
	try { h.book?.({ kind: "route", from: { id: r.id, name: r.name ?? r.id }, to, route: o.route ?? o.place, text: `${offered.id} «${offered.task.subject}»` }); } catch (e) { h.log("dispatch-error", { item: offered.id, text: cutText((e as Error).message, 200) }); }
	h.log("dispatch-offer", { item: offered.id, to: to.id, outcome: sent.status === "sent" ? "sent" : "unknown" });
	return { status: sent.status === "sent" ? "sent" : "unknown", item: offered, until };
}

/** What the minute look reads and sends through (poolwatch.ts passes its own deps). */
export interface LookHost {
	stateDir: string; now(): number;
	live(): ReadonlySet<string>;
	note(session: string, text: string): Promise<boolean>;
	tellTower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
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
export async function dispatchLook(h: LookHost): Promise<void> {
	const now = h.now(), lineage = lineageFn(h.stateDir), name = (s: string) => h.nameOf?.(s) ?? s.slice(0, 8);
	const book = (it: Dispatched, outcome: string, to: string) => { try { h.book?.({ kind: "dispatch", tower: it.dispatch.tower, from: { id: it.dispatch.requester.id, name: it.dispatch.requester.name ?? it.dispatch.requester.id }, to: { id: to, name: name(to) }, route: it.dispatch.route ?? "", text: `${outcome} ${it.id} «${it.task.subject}»` }); } catch { /* the logbook is best effort */ } };
	const towerOf = (it: Dispatched) => h.towerWorkspace?.(it.dispatch.tower);
	for (const { key } of readPools(h.stateDir)) for (const raw of readItems(h.stateDir, key)) {
		if (!isDispatched(raw)) continue;
		try { await lookOne(raw, key); } catch (e) { h.log("dispatch-error", { item: raw.id, text: cutText((e as Error).message, 200) }); }
	}
	async function lookOne(it: Dispatched, key: string): Promise<void> {
		const d = it.dispatch, p = pendingOffer(d);
		if (d.withdrawn) return;
		// An offer's outcome: accepted by its lineage's claim, declined (pool return on the open item), closed by the holder facts, or 15 minutes with no answer.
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
			const next = updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && pendingOffer(x.dispatch)?.dlv === p.dlv ? withOutcome(x, outcome!, now, why) : undefined)) as Dispatched | undefined;
			if (!next) return;
			h.log("dispatch", { item: it.id, outcome, to: p.to });
			book(next, outcome, p.to);
			if (outcome === "accepted") return void (await taken(next, key, it.claim!.by));
			return void (await returned(next, key, outcome));
		}
		// An opened main's claim: the requester hears once, when the opened main runs.
		if (it.state === "claimed" && it.claim && d.opened?.main === it.claim.by && d.noted?.outcome === undefined && h.live().has(it.claim.by)) {
			book(it, "opened", it.claim.by);
			return void (await taken(it, key, it.claim.by));
		}
		if (it.state !== "open") return;
		if (d.handed && d.handed.round === d.round && d.handed.told === undefined) {
			const ok = await h.tellTower(towerOf(it), handedNotice(it, d.handed.from), `dispatch:${it.id}#${d.round}:handed`).catch(() => false);
			if (ok) updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.handed ? { ...x, dispatch: { ...x.dispatch, handed: { ...x.dispatch.handed, told: now } } } : undefined));
			return;
		}
		// A returned item not yet told (a give-back, a lapsed lease, a failed open), or still returned 2 hours after the last notice; never once marked unplaceable this round.
		if (d.returned && (d.returned.told === undefined || (!d.held && now - d.returned.told >= WAITS_EVERY_MS)) && !(it.unplaceable && it.unplaceable.at >= d.returned.at)) await returned(it, key, d.held ? "held" : d.returned.told === undefined ? "returned" : "again");
	}
	async function taken(it: Dispatched, key: string, by: string): Promise<void> {
		const r = it.dispatch.requester;
		if (r.tower) h.expect?.(r.id, by);
		else await h.note(r.id, takenLine(it, { id: by, name: name(by) })).catch(() => false);
		updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) ? { ...x, dispatch: { ...x.dispatch, noted: { ...x.dispatch.noted, outcome: now } } } : undefined));
	}
	async function returned(it: Dispatched, key: string, outcome: string): Promise<void> {
		const d = it.dispatch, at = d.returned?.at ?? now;
		const ok = await h.tellTower(towerOf(it), returnedNotice(it), `dispatch:${it.id}#${d.round}:${outcome}:${at}${outcome === "again" ? `:${now}` : ""}`).catch(() => false);
		if (ok) updateItem(h.stateDir, key, it.id, undefined, (x) => (isDispatched(x) && x.dispatch.returned ? { ...x, dispatch: { ...x.dispatch, returned: { ...x.dispatch.returned, told: now } } } : undefined));
		if (outcome === "held" || outcome === "returned") book(it, outcome, it.claim?.by ?? d.offers.at(-1)?.to ?? d.tower);
	}
}

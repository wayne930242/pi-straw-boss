import { createHash } from "node:crypto";
import type { MainLaunch } from "../host/main-launch.ts";
import { handedNote, wantsResult, YOURS_NOTE } from "../moments.ts";
import { FOR_MS, type Item, type PoolTask } from "./rule.ts";

// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §3): every work a tower hands on is a pool item with `dispatch`, offered to one main or claimed by a main the tower opens. The pure rules: the item's id,
// the item made from an event, its description (always rebuilt from `dispatch`), who may be offered it, the transitions, who reads it, and the texts. No IO (tests/pure-imports.test.ts). The server's side is
// src/server/dispatch.ts; both stay apart from the pool's other modules so the move onto the work store stays mechanical.

const MIN = 60_000;
/** Offer timeout N (M5): equal to FOR_MS, the window in which a directed item is its main's alone. */
export const OFFER_MS = FOR_MS;
/** At most three rounds (M8): a give-back that would make round 4 holds the item for the boss. */
export const MAX_ROUND = 3;
/** Older coordinator sessions publish no kind. */
export const TAKES: ReadonlySet<string | undefined | null> = new Set([undefined, null, "coordinator", "standing"]);
export type OfferOutcome = "accepted" | "declined" | "timeout" | "closed" | "failed";
export interface Offer { /** Session which held the previous round, if it offered on. */ from?: string; to: string; at: number; round: number; by: "sb" | "run"; dlv: string; outcome?: OfferOutcome; why?: string; /** The tower identity that made it (a hand-over's receiver gets one of its own, M11). */ tower?: string; /** A pi tower's directed post or a holder's offer: the server's look sends it, and its 15 minutes start then. */ queued?: true; /** A rule of the boss holds it (src/rules/gate.ts): it is offered once the rule ends, whatever time passed. */ ruled?: true; /** The intake told its main once that a text reply does not take it (RV-F009). */ hinted?: number }
export interface Requester { id: string; name?: string; tower?: true; /** A tower requester's workspace, named in the result line (RV-F018). */ workspace?: string }
export interface Dispatch {
	v: 1;
	/** A landing must be accepted outside these author sessions. */
	authors?: string[];
	/** Immutable after claim: the receipts actually shown and the deployment targets their evidence must name. */
	receipts?: string[];
	targets?: string[];
	requester: Requester;
	/** What the item was made from: a route call's derived id, the run's event id, or `item:<id>` for a converted pool_waits item. */
	event: string;
	/** The tower identity that places it. */
	tower: string;
	route?: string;
	/** Provenance of the text, from the event's header, never from the run. */
	boss?: { own: true } | { relayed: string };
	/** The request as it came (RV-F004). */
	body: string;
	holderCopy?: string;
	/** `1 + give-backs`, 1 to 3. */
	round: number;
	held?: { at: number };
	offers: Offer[];
	/** Give-backs outlive the rolling history and the last opened main. */
	past?: string[];
	opened?: MainLaunch & { main: string; at: number; round: number; failed?: number };
	/** `giveBack`: a holder gave it back and this round starts fresh (TD-F002); a decline, timeout or failed open leaves it out. */ returned?: { at: number; round: number; why: string; told?: number; giveBack?: true };
	handed?: MainLaunch & { to: string; from: string; at: number; round: number; told?: number };
	/** `told`: when the pending offer's main heard the void line and the logbook got it (D7). */ withdrawn?: { by: string; at: number; told?: number };
	/** `void`: when a pending offer's main heard that a tower or the boss dropped the item (TD-F012). */ noted?: { offered?: number; outcome?: number; void?: number };
}
export type Dispatched = Item & { dispatch: Dispatch };
export const isDispatched = (it: Item): it is Dispatched => it.dispatch !== undefined;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
/** The item's id for an event: `p_` and the first 10 base32 characters of sha256("dispatch:" + event), so a direct try, a run's forward and a retry name one item. */
export function dispatchId(event: string): string {
	const h = createHash("sha256").update(`dispatch:${event}`).digest();
	return `p_${[...h.subarray(0, 10)].map((b) => B32[b % 32]).join("")}`;
}
/** The request's first non-empty line, cut to 120 characters. */
export const whatOf = (body: string) => ((l) => (Array.from(l).length > 120 ? `${Array.from(l).slice(0, 119).join("")}…` : l))((body.split("\n").map((x) => x.trim()).find(Boolean) ?? "dispatched work").replace(/[\p{Cc}\p{Cf}]/gu, " "));
/** The request's `check:` line, when it has one. */
export const checkLine = (body: string) => /^\s*check:\s*(.+)$/im.exec(body)?.[1]?.trim() || undefined;
const id8 = (id: string) => id.slice(0, 8);
/** Whether the requester asked for the result in so many words: a `result: wanted` line, or an ask of the head tower, which waits for its answer. Else the work is its holder's, who reports to nobody (docs/specs/2026-12-23-car-settle.md). */
export const resultWanted = (d: Pick<Dispatch, "body" | "boss">) => wantsResult(d.body) || (d.boss !== undefined && "relayed" in d.boss);
/** The task's check: the request's `check:` line, else that the result reached a requester that wants it, else that the work itself is done. */
export const checkOf = (d: Pick<Dispatch, "body" | "requester" | "boss">) => checkLine(d.body) ?? (resultWanted(d) ? `verdict: result sent to ${d.requester.name ?? d.requester.id} (${id8(d.requester.id)})` : "verdict: the request is done as it is written");
/** Whom the result goes to: handedNote for a session requester; a tower that wants it, a milestone to its workspace's tower (RV-F018). */
export const resultLine = (d: Pick<Dispatch, "body" | "requester" | "boss">) => ((r, wanted) => (!r.tower ? handedNote(r.id, wanted) : wanted ? `Send the result with call_tower {why: "milestone", workspace: "${r.workspace ?? ""}"}.` : YOURS_NOTE))(d.requester, resultWanted(d));
/** sb's provenance line, written from the event's header. */
export function provenance(d: Pick<Dispatch, "requester" | "boss" | "event">): string {
	const who = `Requested by «${d.requester.name ?? d.requester.id}» (session ${d.requester.id})`;
	if (!d.boss) return who;
	return "own" in d.boss ? `${who}; the boss's own words to the tower (event ${d.event})` : `${who}; the boss's words relayed by the head tower (ask ${d.boss.relayed})`;
}
/** The task's description, always rebuilt from `dispatch` (RV-F004): provenance, the body as it came, the result line, then the last holder's notes under their own heading. */
export const describe = (d: Dispatch) => [provenance(d), "", d.body, "", resultLine(d), ...(d.holderCopy ? ["", "Last holder's notes (not the requester's words):", d.holderCopy] : [])].join("\n");
/** The task of a dispatched item: subject, rebuilt description, check, and its target. */
export const dispatchTask = (d: Dispatch, cwd: string, task: Partial<PoolTask> = {}): PoolTask => ({ ...task, subject: whatOf(d.body), description: describe(d), anchor: checkOf(d), metadata: { ...(task.metadata ?? {}), cwd } });

export interface DispatchInput { event: string; requester: Requester; tower: string; route?: string; boss?: Dispatch["boss"]; body: string; cwd: string; project: string; now: number; uid: string }
/** A new dispatched item, open in round 1, posted by the tower identity. */
export function newDispatch(i: DispatchInput): Dispatched {
	const dispatch: Dispatch = { v: 1, requester: i.requester, event: i.event, tower: i.tower, ...(i.route ? { route: i.route } : {}), ...(i.boss ? { boss: i.boss } : {}), body: i.body, round: 1, offers: [] };
	return { v: 1, id: dispatchId(i.event), project: i.project, kind: "once", task: { ...dispatchTask(dispatch, i.cwd), uid: i.uid }, posted: { by: `session:${i.tower}`, at: i.now }, state: "open", runs: 0, history: [{ at: i.now, what: "posted", by: `session:${i.tower}` }], dispatch };
}
/** A pool_waits item converted (RV-F007): its poster becomes the requester, its id and poster stay. */
export function convert(it: Item, o: { tower: string; requester: Requester; now: number }): Dispatched {
	const body = [it.task.subject, it.task.description].filter(Boolean).join("\n\n");
	const dispatch: Dispatch = { v: 1, requester: o.requester, event: `item:${it.id}`, tower: o.tower, body, round: 1, offers: [] };
	const cwd = typeof it.task.metadata?.cwd === "string" ? it.task.metadata.cwd : it.project;
	return { ...it, task: { ...it.task, ...dispatchTask(dispatch, cwd, it.task), subject: it.task.subject, anchor: it.task.anchor ?? checkOf(dispatch) }, dispatch, history: [...it.history, { at: o.now, what: "dispatched", by: `session:${o.tower}` }].slice(-20) };
}

/** Where a dispatched item stands (§3, Transitions). */
export type DState = "fresh" | "offered" | "returned" | "opening" | "claimed" | "handed" | "held" | "withdrawn" | "done" | "dropped";
const counted = (o: Offer) => o.outcome !== "failed";
/** The offer still waiting for its main, if any. */
export const pendingOffer = (d: Dispatch) => d.offers.find((o) => o.round === d.round && o.outcome === undefined);
/** The offers that count toward one per round, by the placing tower (after a hand-over in this round, only the receiver's). */
const roundOffers = (d: Dispatch) => d.offers.filter((o) => o.round === d.round && counted(o) && (!d.handed || d.handed.round !== d.round || (o.tower ? o.tower === d.handed.to && o.at >= d.handed.at : o.at > d.handed.at)));
export function stateOf(it: Item): DState | undefined {
	const d = it.dispatch;
	if (!d) return undefined;
	if (d.withdrawn || it.state === "dropped") return d.withdrawn ? "withdrawn" : "dropped";
	if (it.state === "done") return "done";
	if (it.state === "claimed") return it.claim?.opening !== undefined ? "opening" : "claimed";
	if (d.held) return "held";
	if (pendingOffer(d)) return "offered";
	if (d.handed && d.handed.round === d.round && !roundOffers(d).length && !(d.opened && d.opened.round === d.round && d.opened.at >= d.handed.at)) return "handed";
	if (roundOffers(d).length || d.returned?.round === d.round || (d.opened && d.opened.round === d.round)) return "returned";
	return "fresh";
}

/** The sessions an item was offered to (failed deliveries aside), held by, or opened for: never offered it again (M4). */
export const touched = (it: Item) => [...new Set([...(it.dispatch?.offers ?? []).filter(counted).map((o) => o.to), ...it.history.filter((h) => h.what === "claimed" && h.by).map((h) => h.by!), ...(it.claim ? [it.claim.by] : []), ...(it.dispatch?.opened ? [it.dispatch.opened.main] : [])])];
/** Lineage of a session: itself, then each successor (pool/lineage.ts `lineageOf`), the caller's IO. */
export type LineageOf = (session: string) => readonly string[];
const related = (a: string, b: string, lineage: LineageOf) => a === b || lineage(a).includes(b) || lineage(b).includes(a);

/** Why `tower` may not offer `it` to `to` now, or none (§4 step 1, the refusals that depend on the item alone). */
export function mayOffer(it: Item, to: string, tower: string, lineage: LineageOf, now: number): string | undefined {
	if (it.dispatch?.authors?.some(id => id === to || lineage(id).includes(to))) return 'a car author cannot accept this landing';
	const d = it.dispatch;
	if (!d) return "not a dispatched item";
	const st = stateOf(it)!;
	if (st === "withdrawn") return `pool item ${it.id} was withdrawn by its requester`;
	if (st === "held") return `pool item ${it.id} is held for the boss after ${MAX_ROUND} rounds: record a wait for the boss`;
	if (st === "done" || st === "dropped" || st === "claimed" || st === "opening") return `pool item ${it.id} is ${st}`;
	const p = pendingOffer(d);
	if (p) return `pool item ${it.id} is offered to ${id8(p.to)} until ${hhmm(p.at + OFFER_MS)}; a dispatch_returned notice comes if it declines`;
	if (d.tower !== tower) return `pool item ${it.id} is placed by another tower (${d.tower})`;
	if (roundOffers(d).length) return "offered once this round: open a main with the boss_open_main call in the notice";
	if (d.opened && d.opened.round === d.round && (!d.handed || d.opened.at >= d.handed.at)) return "a main was opened for it this round: open again with boss_open_main {pool} if that open failed";
	// The extra no-return history changes placement only, never the readership of an item.
	const before = [...touched(it), ...(d.past ?? [])].find((s) => related(s, to, lineage));
	if (before) return `${id8(to)} or its lineage was offered or held pool item ${it.id} before: open a main for it`;
	void now;
	return undefined;
}
/** Why `tower` may not open a main for `it` now, or none (§4, `boss_open_main {pool}`). */
export function mayOpen(it: Item, tower: string): string | undefined {
	const d = it.dispatch;
	if (!d) return undefined;
	const st = stateOf(it)!, p = pendingOffer(d);
	if (st === "withdrawn") return `pool item ${it.id} was withdrawn by its requester`;
	if (st === "held") return `pool item ${it.id} is held for the boss after ${MAX_ROUND} rounds: record a wait for the boss`;
	if (p) return `offered to ${id8(p.to)} until ${hhmm(p.at + OFFER_MS)}; a dispatch_returned notice comes if it declines`;
	if (st !== "fresh" && st !== "returned" && st !== "handed") return `pool item ${it.id} is ${st}`;
	if (d.opened && d.opened.round === d.round && d.opened.failed === undefined && (!d.handed || d.opened.at >= d.handed.at)) return `a main was opened for pool item ${it.id} this round already`;
	if (d.tower !== tower) return `pool item ${it.id} is placed by another tower (${d.tower})`;
	return undefined;
}

/** The offer made (§4 step 2). `failed`: the delivery failed outright, so it does not count (RV-F016). */
export function withOffer(it: Dispatched, o: { to: string; at: number; by: "sb" | "run"; dlv: string; tower: string; failed?: boolean }): Dispatched {
	const d = it.dispatch, same = d.offers.findIndex((x) => x.dlv === o.dlv && x.round === d.round);
	const offer: Offer = { to: o.to, at: o.at, round: d.round, by: o.by, dlv: o.dlv, tower: o.tower, ...(o.failed ? { outcome: "failed" as const } : {}) };
	const offers = same >= 0 ? d.offers.map((x, i) => (i === same ? offer : x)) : [...d.offers, offer];
	return { ...it, ...(o.failed ? { for: undefined } : { for: { session: o.to, until: o.at + OFFER_MS } }), dispatch: { ...d, offers } };
}
/** A pending offer's outcome (§7): accepted, or returned to the tower (declined, timeout, closed). */
export function withOutcome(it: Dispatched, outcome: OfferOutcome, now: number, why?: string): Dispatched {
	const d = it.dispatch, p = pendingOffer(d);
	if (!p) return it;
	const offers = d.offers.map((x) => (x === p ? { ...x, outcome, ...(why ? { why: why.slice(0, 200) } : {}) } : x));
	const { for: _f, ...rest } = it;
	return { ...rest, dispatch: { ...d, offers, ...(outcome === "accepted" ? {} : { returned: { at: now, round: d.round, why: why ?? outcome } }) } };
}
/** An opener's claim for its reserved id (§4): opened in this round. */
export const withOpened = (it: Dispatched, main: string, now: number, launch?: MainLaunch): Dispatched => ({ ...it, dispatch: { ...it.dispatch, opened: { main, at: now, round: it.dispatch.round, ...launch } } });
/** The open failed (`poolOpenFailed`): returned, not a new round; the run may open again. */
export const withOpenFailed = (it: Dispatched, now: number): Dispatched => ((d) => ({ ...it, dispatch: { ...d, ...(d.opened ? { opened: { ...d.opened, failed: now } } : {}), returned: { at: now, round: d.round, why: "the open failed" } } }))(it.dispatch);
/** Handed to another workspace's tower (M11): that tower places it from here on, with one offer of its own this round. */
export const withHanded = (it: Dispatched, to: string, now: number, launch?: MainLaunch): Dispatched => ((d) => ({ ...it, dispatch: { ...d, tower: to, handed: { to, from: d.tower, at: now, round: d.round, ...launch } } }))(it.dispatch);
/**
 * A holder's give-back or a lapsed lease (M8): round + 1 with the holder's copy kept apart; a give-back in round 3 holds the item for the boss instead. The task's description is rebuilt, so the requester's
 * words stay as they came.
 */
export function withGiveBack(it: Dispatched, now: number, why: string, holderCopy?: string, returner?: string): Dispatched {
	const { for: _for, dispatch, ...rest } = it;
	// A holder may give it back before the minute look has observed its claim.
	const { noted: _noted, ...prior } = (it.claim && pendingOffer(dispatch) ? withOutcome(it, "accepted", now).dispatch : dispatch);
	const d = it.claim ? { ...prior, past: [...new Set([...(prior.past ?? []), it.claim.by, returner ?? it.claim.by])] } : prior, copy = holderCopy && holderCopy !== it.task.description ? holderCopy.slice(0, 4000) : d.holderCopy;
	const next: Dispatch = d.round >= MAX_ROUND ? { ...d, ...(copy ? { holderCopy: copy } : {}), held: { at: now }, returned: { at: now, round: d.round, why } } : { ...d, ...(copy ? { holderCopy: copy } : {}), round: d.round + 1, returned: { at: now, round: d.round + 1, why, giveBack: true } };
	const cwd = typeof it.task.metadata?.cwd === "string" ? it.task.metadata.cwd : it.project;
	return { ...rest, task: { ...it.task, ...dispatchTask(next, cwd, it.task), subject: it.task.subject, anchor: it.task.anchor }, dispatch: next };
}
/** Back to the pool with no holder's give-back (TD-F007): an opener that never joined is a failed open; a pending offer is declined; else returned in the same round. */
export const withRelease = (it: Dispatched, now: number, why: string): Dispatched => (releasesOnClose(it) ? withOpenFailed(it, now) : pendingOffer(it.dispatch) ? withOutcome(it, "declined", now, why) : { ...it, dispatch: { ...it.dispatch, returned: { at: now, round: it.dispatch.round, why } } });
/** Whether a closed holder's claim goes back as a failed open, keeping the round (TD-F007, TD-F015). */
export const releasesOnClose = (it: Item): boolean => Boolean(it.dispatch && it.claim?.opening !== undefined && it.claim.imported === undefined); // a main that joined and imported, then closed, gives it back
/** Withdrawn by its requester (A2). */
export const withWithdrawn = (it: Dispatched, by: string, now: number): Dispatched => ((x) => ({ ...x, state: "dropped" as const, dispatch: { ...it.dispatch, withdrawn: { by, at: now } }, history: [...it.history, { at: now, what: "withdrawn", by }].slice(-20) }))((({ for: _f, ...r }) => r)(it));

// Who may claim (`claimable`) and the refusal of a withdrawn or held item (`mayClaim`) are in rule.ts, which this module imports (no import back).

/**
 * Who may read a dispatched item (A1, boss 12/11: 「維持現在的範圍」): the towers, the offered main or its holder and their lineage, and the requester's lineage (it wrote the text and needs the id to withdraw,
 * A2). The boss's GUI reads the pool apart from this. Any other item is everyone's.
 */
export function mayRead(it: Item, reader: { id?: string; tower?: boolean }, lineage: LineageOf): boolean {
	const d = it.dispatch;
	if (!d || reader.tower) return true;
	if (!reader.id) return false;
	return [...touched(it), d.requester.id].some((s) => s === reader.id || lineage(s).includes(reader.id!));
}
/** The requester's lineage may withdraw (A2) while no main holds the item: offered, returned, fresh after a failed delivery, or handed. */
export function mayWithdraw(it: Item, by: string, lineage: LineageOf, name: (session: string) => string = (s) => s.slice(0, 8)): string | undefined {
	const d = it.dispatch;
	if (!d) return "not a dispatched item";
	if (!(by === d.requester.id || lineage(d.requester.id).includes(by))) return `pool item ${it.id} is withdrawn only by its requester's lineage`;
	const st = stateOf(it)!;
	if (st === "claimed" || st === "opening") return `held by ${it.claim ? `${name(it.claim.by)} (session ${it.claim.by.slice(0, 8)})` : "a main"}: ask it to return or finish it (call_peer)`;
	if (st === "withdrawn" || st === "done" || st === "dropped") return `pool item ${it.id} is ${st}`;
	return undefined;
}

/**
 * The transitions (§3), one table in code: each row is walked by tests/dispatch-rule.test.ts. `via` names the function that makes it.
 */
export const TRANSITIONS: readonly { from: DState | "none"; to: DState; via: string }[] = [
	{ from: "none", to: "offered", via: "offer" },
	{ from: "none", to: "opening", via: "open" },
	{ from: "none", to: "handed", via: "hand" },
	{ from: "offered", to: "fresh", via: "deliveryFailed" },
	{ from: "offered", to: "claimed", via: "accept" },
	{ from: "offered", to: "returned", via: "decline" },
	{ from: "offered", to: "returned", via: "timeout" },
	{ from: "offered", to: "returned", via: "closed" },
	{ from: "offered", to: "withdrawn", via: "withdraw" },
	{ from: "returned", to: "opening", via: "open" },
	{ from: "returned", to: "claimed", via: "lateAccept" },
	{ from: "returned", to: "handed", via: "hand" },
	{ from: "opening", to: "handed", via: "releaseAndHand" },
	{ from: "handed", to: "offered", via: "offer" },
	{ from: "handed", to: "opening", via: "open" },
	{ from: "returned", to: "withdrawn", via: "withdraw" },
	{ from: "fresh", to: "withdrawn", via: "withdraw" },
	{ from: "opening", to: "claimed", via: "join" },
	{ from: "opening", to: "returned", via: "openFailed" },
	{ from: "claimed", to: "done", via: "done" },
	{ from: "claimed", to: "returned", via: "giveBack" },
	{ from: "claimed", to: "held", via: "giveBack3" },
];

const hhmm = (at: number) => new Date(at).toTimeString().slice(0, 5);
export { hhmm as clock };
/** "in 15 min" style minutes left. */
export const minutesLeft = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / MIN));

// --- texts (§5, §6, §7) -------------------------------------------------------------------------------------------------------------------------------------------------------------
const who = (r: Requester) => `«${r.name ?? r.id}» (session ${r.id})`;
const cwdOf = (it: Item) => (typeof it.task.metadata?.cwd === "string" ? it.task.metadata.cwd : it.project);
/** The offer to a main (§5): one intercom message under the tower identity, `kind=dispatch item=<id> reply=none`. */
export function offerNotice(it: Dispatched, topic: { name: string; scope: string } | undefined, until: number, place: string): string {
	const claim = JSON.stringify({ action: "claim", item: it.id }), ret = JSON.stringify({ action: "return", item: it.id, why: "not my scope: <one line>" });
	return [
		`sb dispatch: pool item ${it.id} «${it.task.subject}» for ${who(it.dispatch.requester)}, work in ${place}.`,
		`${topic ? `Your topic «${topic.name}»: ${topic.scope}. ` : ""}Take it only if that scope fits:`,
		`  pool ${claim}   (it lands in your todos with the request as it came, the requester, and its check)`,
		"Once claimed, choose how to do it: yourself, with subagents (including nested ones), or offer it on with pool {action: \"offer\", item, for: <main id>}. For a new main, ask the tower or, as project lead, use boss_open_main {pool: <item>}.",
		"Not your scope:",
		`  pool ${ret}`,
		`A text reply does not take it, and neither does starting the work: only pool claim does. No answer by ${hhmm(until)} (15 min) returns it to the tower, which opens another main.`,
		"",
		it.dispatch.body,
	].join("\n");
}
/** The requester's first line (§6). */
export const offeredLine = (it: Dispatched, to: { id: string; name: string }, until: number, direct: boolean, route?: string) =>
	direct
		? `sb: your work in ${route ?? cwdOf(it)} became pool item ${it.id} «${it.task.subject}», offered to ${to.name} (session ${to.id}), whose topic covers it; it answers by ${hhmm(until)}. sb tells you who takes it. No tower run woke.`
		: `sb: the tower offered your work as pool item ${it.id} «${it.task.subject}» to ${to.name} (session ${to.id}); it answers by ${hhmm(until)}. sb tells you who takes it.`;
/** The requester's first line when a rule of the boss holds the offer. */
export const ruledLine = (it: Dispatched, to: { id: string; name: string }, stop: string) => `sb: your work became pool item ${it.id} «${it.task.subject}» for ${to.name} (session ${to.id}). It waits: sb offers it by itself once the rule ends. ${stop}`;
/** The requester's second line (§6): the offered main took it, or an opened main did (after a decline or timeout, or with no offer before). */
export function takenLine(it: Dispatched, taker: { id: string; name: string }): string {
	const d = it.dispatch, last = [...d.offers].reverse().find((o) => o.round === d.round && o.outcome !== undefined && o.outcome !== "failed"), then = resultWanted(d) ? "; it sends you the result" : ", and it is that main's now";
	if (!d.opened || d.opened.main !== taker.id) return `sb: ${taker.name} took pool item ${it.id} «${it.task.subject}» as a todo${then}.`;
	const opened = `the tower opened main ${taker.name} (session ${taker.id})`;
	if (!last) return `sb: ${opened} for your work, pool item ${it.id} «${it.task.subject}»; it took it as a todo${then}.`;
	const before = last.outcome === "timeout" ? `${id8(last.to)} did not answer in 15 min` : `${id8(last.to)} declined pool item ${it.id} «${it.task.subject}»${last.why ? ` (${last.why})` : ""}`;
	return `sb: ${before}; ${opened}, which took it as a todo${then}.`;
}
export const dispatchLaunch = (d: Dispatch): MainLaunch | undefined => [d.opened, d.handed].find(x => x?.round === d.round && x.model);
const openCall = (it: Dispatched, pi = false) => `boss_open_main ${JSON.stringify({ ...(pi ? { request: `Take pool item ${it.id}` } : {}), pool: it.id, sender: it.dispatch.requester.id, model: dispatchLaunch(it.dispatch)?.model, thinking: dispatchLaunch(it.dispatch)?.thinking, topic: { name: "…", scope: "…", repos: [cwdOf(it)] } })}`;
/** `dispatch_returned` to the placing tower (§7): why it came back, and the ready calls. */
export function returnedNotice(it: Dispatched, pi = false): string {
	const d = it.dispatch, last = [...d.offers].reverse().find((o) => o.round === (d.returned?.round ?? d.round) && o.outcome !== undefined && o.outcome !== "failed" && o.outcome !== "accepted");
	const head = `dispatch_returned: ${it.id} «${it.task.subject}» for ${who(d.requester)}:`;
	if (d.held) return `${head} its holder gave it back in round ${MAX_ROUND} (${d.returned?.why ?? "given back"}), so it is held for the boss: record a wait for the boss on it; no offer or open is taken.`;
	const why = d.returned?.giveBack
		? pi ? `its holder gave it back (${d.returned.why}), so round ${d.round} starts. Open a main for it:` : `its holder gave it back (${d.returned.why}), so round ${d.round} starts: you may offer it once to a main whose scope fits (tower_reply {to, forward: "<this notice's event id>"}) or open one:`
		: last?.outcome === "timeout" ? `${id8(last.to)} did not answer in 15 min. It is never offered again this round. Open a main for it:`
		: last?.outcome === "closed" ? `${id8(last.to)} closed before answering. It is never offered again this round. Open a main for it:`
		: last ? `${id8(last.to)} declined it${last.why ? ` (${last.why})` : ""}. It is never offered again this round. Open a main for it:`
		: `${d.returned?.why ?? "it came back"}. Open a main for it:`;
	return `${head} ${why} ${openCall(it, pi)}; nobody here: ${pi ? `pool ${JSON.stringify({ action: "unplaceable", item: it.id, why: "…" })}` : `pool_unplaceable ${JSON.stringify({ item: it.id, why: "…" })}`}.`;
}
/** `dispatch_handed` to the tower that holds the item's repository (M11): one offer of its own this round, or an open. */
export const handedNotice = (it: Dispatched, fromLabel: string, pi = false) =>
	`dispatch_handed: ${it.id} «${it.task.subject}» for ${who(it.dispatch.requester)} came from the tower of ${fromLabel}: its work is in ${cwdOf(it)}, which your workspace holds. ${pi || dispatchLaunch(it.dispatch) ? `Open a main for it: ${openCall(it, pi)}.` : `Offer it once to a main of yours whose scope fits: tower_reply {to: <session id>, forward: "<this notice's event id>"}; none fits: ${openCall(it)}.`}`;
/** The answer to a main's decline of a dispatched item (RV-F015). */
export const declinedAnswer = (id: string) => `Declined ${id}; it goes back to the tower, which opens a main for it.`;
/** The intake's line to a main that answers an offer in text (RV-F009). */
export const textReplyLine = (id: string) => `sb: you hold an open offer, ${id}; only pool ${JSON.stringify({ action: "claim", item: id })} takes it, and pool {"action":"return",…} declines it.`;
/** To a main whose pending offer was withdrawn (A2). */
export const voidLine = (it: Item, why = "its requester withdrew it") => `sb: the offer of pool item ${it.id} «${it.task.subject}» is void: ${why}. Do not claim it.`;

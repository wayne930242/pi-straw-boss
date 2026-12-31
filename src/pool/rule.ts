// Pool items, claims, idle mains, offers and leases (docs/specs/2026-12-02-todo-pool.md §2, §4, §6). Sessions, server and CLI share these rules without I/O (tests/pure-imports.test.ts).
import { parkedUntil, queueAt } from './timeblock.ts';
import { blocks, type Holder, type LinkState, type WorkRecord } from "@weihung1017/work-store/rules";
import { itemWaits, manualWait, type ItemWaits } from './waits.ts';
import type { Dispatch } from './dispatch.ts';
import type { PromotionFacts } from './promotion-facts.ts';
const MIN = 60_000, HOUR = 60 * MIN;
/** Unimported claims and dead holders (§4): remind after 10 minutes, return after 30. */
export const CLAIM_REMIND_MS = 10 * MIN, CLAIM_IMPORT_MS = 30 * MIN, DEAD_HOLD_MS = 30 * MIN;
/** A closed-out holder's claim waits this long for a reopen or an adopt (the straggler spec's 24 h). */
export const CLOSEOUT_HOLD_MS = 24 * HOUR;
/** Default windows: exclusive direction, reply to an offer, first notice of a targeted item with no offer, and repeat notices to the tower. */
export const FOR_MS = 15 * MIN, OFFER_WAIT_MS = 30 * MIN, WAITS_AFTER_MS = 15 * MIN, WAITS_EVERY_MS = 2 * HOUR;
/** A standing item's cadence bounds, and the hold after three returns in a row. */
export const EVERY_MIN_MS = 5 * MIN, EVERY_MAX_MS = 7 * 24 * HOUR, RETURN_HOLD_MS = 2 * HOUR, RETURNS_HELD = 3;
/** A script's claim lasts this long unless renewed. */
export const SCRIPT_LEASE_MS = 2 * HOUR;
/** An item's history keeps this many transitions. */
export const HISTORY = 20;

type Json = Record<string, unknown>;
export interface Evidence { command: string; sha?: string; result: "pass" | "fail"; at: string; ref?: string }
/** A pi-todo-ledger task without `id`, `status`, `blockedBy`, `origin` and `moved`: every other field passes through as it is (§2). */
export interface PoolTask { uid?: string; subject: string; description?: string; activeForm?: string; anchor?: string; points?: number; owner?: string; graph?: string; metadata?: Json; evidence?: Evidence[]; [key: string]: unknown }
export interface Claim { n: number; by: string; at: number; /** Satisfied at claim and still on the copy. Absent on older claims. */ inherited?: string[]; /** The uid of the claim file's task. */ uid?: string; imported?: number; /** The copy carries a ticket. Its id stays in the holder's ledger. */ ticketed?: true; pid?: number; /** A script's lease end. */ lease?: number; /** When the server first saw the holder dead. */ deadSince?: number; /** When the import reminder went. */ reminded?: number; /** A main opened for the claim (`boss_open_main {pool}`): held until then while its pi starts (review F007). */ opening?: number; /** An unconfirmed core launch must be absent before this lease can lapse. */ corePane?: string; coreWorkspace?: string; coreTold?: true; /** The `car:` links the copy was handed over to and that have not landed (docs/specs/2026-12-23-car-settle.md): what the server goes by once the holder is gone, since a wrap leaves no list to read. */ cars?: string[] }
/** Phase C (§8): `sending` while a teammate's device has not acked the push, `sent` once it did; both on the item's home only. */
export type ItemState = "open" | "claimed" | "done" | "dropped" | "sending" | "sent";
export const ITEM_STATES: readonly ItemState[] = ["open", "claimed", "done", "dropped", "sending", "sent"];
/** A worker main the target opens for the item (§8, Phase C): its branch, base and model, checked there as a worker slip is. */
export interface PoolWorker { branch: string; base?: string; model?: string }
/** On the item's home: the teammate's device it was pushed to, the push, and what that device's board last said of it. */
import type {Give,Progress} from './give.ts';
import type { Origin } from '../work/piece.ts';
export interface Away extends Progress { autoPull?:true; team: string; device: string; label: string; pushId: string; at: number; acked?: number; ask?: string; remote?: { state: string; holder?: string; sha?: string; at: number; /** Local only; a changed observation resets the warning. */ warnedBy?: string } }
/** On the target: the device that pushed the item here and the push; offered only once `confirmed`; `reported` once its done went home. */
export interface From extends Progress { team: string; device: string; label: string; pushId: string; at: number; confirmed?: number; reported?: number; worker?: PoolWorker; ask?: string }
/** A ticket record's facts at its source (docs/specs/2026-12-11-work-store.md §13.2): its id and what ttt's last read cached (`remote.cache`), and when the ticket was made (`remote.created`). */
export interface ItemSource { id: string; type?: string; mine?: boolean; assignee?: string; priority?: number; created?: number }
export interface Item extends ItemWaits {
	v: 1; id: string; project: string; kind: "once" | "standing"; task: PoolTask; promotion?: PromotionFacts;
	/** A record bound to a remote ticket (`remote`, which only ttt's sync writes): taken through pi-team-work, never offered, raised or claimed as a pool item (pool/bound.ts). */ source?: ItemSource;
	/** Local proofs from the poster's ledger or turn, never from a task. The original UID can differ from the claim's. */
	movedUid?: string; priorityProof?: "ledger" | "boss-turn" | "ticket";
	posted: { by: string; name?: string; at: number };
	/** Whom its poster served when it posted it (work/settled.ts `servedBy`), where work is recorded. Kept in the sidecar and never sent or listed; none on an item that an older sb or another program wrote. */ work?: Origin;
	/** Queue entry retained across a claim or an explicit lift, never an offer exemption. */ queueSince?: number;
	for?: { session: string; until: number };
	every?: number; due?: number; state: ItemState; claim?: Claim; /** Claims taken over the item's life: the next is `claims + 1`. */ claims?: number;
	/** Consecutive releases or uncounted returns starting at claim 1. Never reuse a claim number. */ releasedThrough?: number;
	runs: number; last?: { at: number; outcome: "done" | "returned" | "dropped"; by?: string; sha?: string };
	/** Returns in a row of a standing item (three hold it), and when it was held and its poster and tower told (§6). */ returns?: number; held?: { at: number; told?: number };
	history: { at: number; what: string; n?: number; by?: string; why?: string }[];
	/** Where the post sends it (Phase C): a teammate's device id or `auto`, and a worker for it there. */ device?: { to: string; worker?: PoolWorker; give?:Give };
	away?: Away; from?: From;
	/** A record assigned to a person through ttt (`for {user}`): never offered or claimable (B1). */ forUser?: string;
	/** When the holder or the poster of an item someone else ended was told: dropped (B2, docs/specs/2026-12-11-work-store.md §6, Order) or closed at its ticket's source (§13.3); the sidecar claim or push goes after the notice. */ dropTold?: number;
	/** Claimed through another sb state folder (its record's `ext.sb.home` is not this one's, RV-F005): left alone like a person's claim. */ foreign?: true;
	/** The holder of a claimed record sb does not act for: a person, a device with no push from here, or a session claim its sidecar lost (docs/specs/2026-12-11-work-store.md §6). */ holder?: Holder;
	/** Mains that declined it (`pool decline`), each in the offer round it was offered in: a claim starts a new round. */ declines?: { by: string; at: number; round: number; why?: string }[];
	/** A tower handed it on (docs/specs/2026-12-11-tower-dispatch.md §3): written by sb only; the tower places it, never the generic offer (M9). */ dispatch?: Dispatch;
	/** A tower of the project could not place it (`pool unplaceable`): the head tower is told once (`told`), and the project's tower hears no more `pool_waits` of it this round. */ unplaceable?: { at: number; by: string; why: string; round: number; told?: number };
}

/** The holder a claim's `by` names: a session id, or `script:<label>`. */
export const isScript = (by: string) => by.startsWith("script:");
/** A link job's claim (server/jobrun.ts): a script unit the pool counts, whose end its runner and its `job exec` own; the pool watch never returns it by its pid. */
export const isJobClaim = (by: string) => /^script:job-[0-9a-f]{8}$/.test(by);

/** The store's poolLinks includes tombs for swept items (RV-F002, RV2-F002). */
export type Links = (token: string) => LinkState | undefined;
/** Claimable means open, confirmed if pushed, due, past any time block and all waits met. Never claim a person's item (work-store §6).
 * `who` is the claimant's lineage head. Without it, a directed item can be taken only after its reservation expires. Pass `poolLinks` so swept `item:` tombs still count.
 * Other blocks take precedence over waits. Return only a category, never the store's raw text or tokens. */
export function claimBlock(it: Item, pool: readonly Item[], now: number, who: string | undefined, link: Links, opening = false): "other" | "time" | "waits" | undefined {
	// A dispatched item (tower dispatch D2, rule kept as today, RV-F019): only the offered lineage while its offer is pending or after its return, else only an opener's claim; never once withdrawn or held.
	if (who && it.dispatch?.authors?.includes(who)) return 'other';
	if (it.dispatch && (it.state !== "open" || it.dispatch.withdrawn || it.dispatch.held || (opening ? it.dispatch.offers.some((o) => o.round === it.dispatch!.round && o.outcome === undefined) : !it.dispatch.offers.some((o) => o.round === it.dispatch!.round && o.outcome !== "failed" && o.to === who)))) return "other";
	if (it.state !== "open" || (it.from && it.from.confirmed === undefined)) return "other";
	const states = new Map(pool.map((x) => [x.id, x.state]));
	const reasons = blocks(blockRecord(it), { now, ...(it.dispatch ? { offered: offeredTo1(it.dispatch, who, opening) } : {}), ...(who !== undefined ? { who: { session: who } } : {}), link: (t) => (t.startsWith("item:") && states.has(t.slice(5)) ? itemLink(states.get(t.slice(5))) : link(t)) });
	if (!reasons.length) return manualWait(it) ? 'waits' : undefined;
	if (reasons.some(b => b.kind !== "time" && b.kind !== "after" && b.kind !== "link")) return "other";
	return reasons.some(b => b.kind === "time") ? "time" : "waits";
}
export const claimable = (...args: Parameters<typeof claimBlock>): boolean => claimBlock(...args) === undefined;
/** An item's state as an `item:` link: done is landed, dropped dropped, unknown none (the rules count it open). */
const itemLink = (s: ItemState | undefined): LinkState | undefined => (s === undefined ? undefined : s === "done" ? "landed" : s === "dropped" ? "dropped" : "open");
const iso = (ms: number) => new Date(ms).toISOString();
/** The part of a record the blocks read, from the item. */
const blockRecord = (it: Item): WorkRecord => ({ v: 1, uid: it.id, alias: "L-1", aliases: [], created: iso(it.posted.at), updated: iso(it.posted.at), local: { state: "open", title: it.task.subject,
	waits: itemWaits(it), reached: it.reached, ...(it.until !== undefined ? { until: iso(it.until) } : {}), ...(it.every !== undefined ? { every: it.every, due: iso(it.due ?? 0) } : {}),
	...(it.forUser !== undefined ? { for: { user: it.forUser } } : it.for ? { for: { session: it.for.session, until: iso(it.for.until) } } : {}), ...(it.dispatch ? { reach: "offered" as const } : {}) } });
/** `ctx.offered` of a dispatched record (docs/specs/2026-12-11-tower-dispatch.md §8): the lineages offered it this round, the opened main, and an opener's reserved session; the boss, A1: 「維持現在的範圍」. */
const offeredTo1 = (d: Dispatch, who: string | undefined, opening: boolean): string[] => [...d.offers.filter((o) => o.round === d.round && o.outcome !== "failed").map((o) => o.to), ...(d.opened && d.opened.round === d.round ? [d.opened.main] : []), ...(opening && who !== undefined ? [who] : [])];

/** A standing item's next `due` after a run's end: done plus `every`; a return at once, the third in a row held two hours (§6). A once item's `due` is unused. */
export function nextDue(it: Pick<Item, "every" | "returns">, at: number, outcome: "done" | "returned"): { due: number; returns: number; held?: true } {
	if (outcome === "done") return { due: at + (it.every ?? 0), returns: 0 };
	const returns = (it.returns ?? 0) + 1;
	return returns >= RETURNS_HELD ? { due: at + RETURN_HOLD_MS, returns, held: true } : { due: at, returns };
}

/** What the pool knows of a main to judge a claim and an offer (§4, "Who claims, and idle"). */
export interface PoolMain {
	session: string; name: string; kind?: string;
	/** It is its tab's main. */ tabMain: boolean;
	/** Closing, handed over or rotating. */ closing?: boolean;
	paused?: boolean; held?: boolean;
	paneStatus?: string; brokerIdle?: boolean;
	/** Points in use, and ready todos that do not wait. */ doing: number; ready: number;
	/** Subagents, trains, monitors and loops it runs. */ runs: number;
	covers(it: Item): boolean; fits(it: Item): boolean;
	/** Its topic covers the item's own targets (with no topic, its folder's project holds each); false for an item with none. Only the server's look sets it: a main without it is offered only items directed at it. */
	offers?(it: Item): boolean;
	idleSince?: number;
}
/** Why `m` may not claim `it`, or none (§4): a coordinator; a standing main for standing items and items for it; never an integrator, train, worker, tower, member or subagent. */
export function mayClaim(m: PoolMain, it: Item): string | undefined {
	if (!m.tabMain) return "only its tab's main claims pool work";
	if (it.dispatch?.withdrawn) return "this dispatched item was withdrawn by its requester";
	if (it.dispatch?.held) return "this dispatched item is held for the boss";
	if (it.from?.give) return 'a give is claimed by the named report only';
	if (it.from?.worker) return "a pushed item with a worker is opened by the sb server for its worker (Phase C)";
	const kind = m.kind ?? "coordinator";
	if (kind === "standing") { if (it.kind !== "standing" && it.for?.session !== m.session) return "a standing main claims standing items and items for it only"; }
	else if (kind !== "coordinator") return `a main of kind ${kind} claims no pool work`;
	if (m.closing) return "this main is closing, handed over or rotating";
	if (m.paused) return "this main is paused on its model quota";
	if (m.held) return "this device is held by another controller";
	if (!m.covers(it)) return "this main's topic does not cover the item's targets";
	if (!m.fits(it)) return "the item's points do not fit the device's room";
	return undefined;
}
/** Idle, so offered work: it may claim, its pane is not working and the broker shows it idle, nothing doing or ready, nothing running. */
export const idleFor = (m: PoolMain): boolean => m.tabMain && !m.closing && !m.paused && !m.held && m.paneStatus !== "working" && m.brokerIdle !== false && m.doing === 0 && m.ready === 0 && m.runs === 0;

/** The offer round of an item: each claim starts a new one, so a returned item, or a standing item's next run, is offered afresh. */
export const offerRound = (it: Pick<Item, "claims">) => it.claims ?? 0;
/** The key of the offer of `it` to `session` in the server's `_sent.json`, in the item's current round. */
export const offerKey = (it: Pick<Item, "id" | "claims">, session: string) => `${it.id}#${offerRound(it)}:${session}`;
/** The mains offered `it` this round, and when. */
export function offeredTo(it: Pick<Item, "id" | "claims">, sent: Readonly<Record<string, number>>): { session: string; at: number }[] {
	const p = `${it.id}#${offerRound(it)}:`;
	return Object.entries(sent).flatMap(([k, at]) => (k.startsWith(p) ? [{ session: k.slice(p.length), at }] : []));
}
/** The mains that declined `it` this round. */
export const declinedBy = (it: Pick<Item, "claims" | "declines">) => new Set((it.declines ?? []).filter((x) => x.round === offerRound(it)).map((x) => x.by));
/** An offer of `it` still waits for its main: sent under 30 minutes ago and not declined. */
const pending = (it: Item, sent: Readonly<Record<string, number>>, now: number) => ((no) => offeredTo(it, sent).some((o) => !no.has(o.session) && now - o.at < OFFER_WAIT_MS))(declinedBy(it));
const directed = (it: Item, now: number) => Boolean(it.for && now < it.for.until);
/** An item whose urgent tier the pool verified at post: the only kind an attended device at full load is offered (docs/specs/2026-12-05-load-gate.md §2.1). */ export const urgentProven = (it: Item) => it.priorityProof !== undefined && it.task.metadata?.priority === "urgent";
/** Longest idle first, one offer per main per look. Directed items go first to their own main; others go by queue age to a main whose topic covers their targets. No target, no offer.
 * Offer an item to each main once per round. After a decline or 30 minutes, try the next main. At `red` only `urgentProven` items qualify.
 * Only a time-parked item can be offered back to its poster's lineage (shared-pool §1). Towers place dispatches; tickets get no offers. */
export function pickOffer(items: readonly Item[], mains: readonly PoolMain[], now: number, sent: Readonly<Record<string, number>>, link: Links, pool: readonly Item[] = items, red = false, posters?: ReadonlyMap<string, readonly string[]>): { item: Item; main: PoolMain }[] {
	const out: { item: Item; main: PoolMain }[] = [], taken = new Set<string>();
	const idle = mains.filter(idleFor).sort((a, b) => (a.idleSince ?? now) - (b.idleSince ?? now));
	const order = items.filter(it => !it.dispatch && !it.source && (!red || urgentProven(it))).sort((a, b) => Number(directed(b, now)) - Number(directed(a, now)) || queueAt(a) - queueAt(b));
	for (const it of order) {
		if (pending(it, sent, now)) continue;
		const asked = new Set(offeredTo(it, sent).map((o) => o.session)), no = declinedBy(it);
		const until = parkedUntil(it), arrived = until !== undefined && until <= now;
		const m = idle.find(x => (arrived || (it.posted.by !== `session:${x.session}` && !posters?.get(it.posted.by)?.includes(x.session)))
			&& !taken.has(x.session) && !asked.has(x.session) && !no.has(x.session)
			&& claimable(it, pool, now, x.session, link) && !mayClaim(x, it) && (directed(it, now) || x.offers?.(it) === true));
		if (m) (taken.add(m.session), out.push({ item: it, main: m }));
	}
	return out;
}
const waited = (it: Item, now: number) => now - Math.max(queueAt(it), it.due ?? 0);
export type WaitsWhy = "untargeted" | "unclaimed" | "waited";
/** Notify the tower (§4) for no target, for offers declined or left unanswered for 30 minutes, or after 15 minutes with no offer.
 * A teammate's push naming the project counts as targeted. Skip a new or pending offer and an item marked unplaceable this round. */
export function waitsWhy(it: Item, now: number, sent: Readonly<Record<string, number>>, o: { offered: boolean; targeted: boolean }): WaitsWhy | undefined {
	if (it.dispatch || o.offered || pending(it, sent, now) || (it.unplaceable && it.unplaceable.round === offerRound(it))) return undefined;
	if (!directed(it, now) && !o.targeted) return "untargeted";
	if (offeredTo(it, sent).length || declinedBy(it).size) return "unclaimed";
	return waited(it, now) >= WAITS_AFTER_MS ? "waited" : undefined;
}

/** A claim's holder as the server reads it (§4, the lease table). `completed`: its journal shows the claimed task completed. */
export type HolderFacts = { claim: Claim; completed?: boolean } & (
	| { kind: "live" | "handed" | "closed" }
	| { kind: "dead"; deadSince: number }
	| { kind: "closedout"; closeout: { at: number; taken?: boolean; expired?: boolean } }
	| { kind: "script"; pidAlive: boolean });
export type LeaseVerdict = "held" | "remind" | "return" | "done";
export function leaseVerdict(h: HolderFacts, now: number): LeaseVerdict {
	if (h.completed) return "done";
	switch (h.kind) {
		case "live": return h.claim.imported !== undefined ? "held" : now - h.claim.at >= CLAIM_IMPORT_MS ? "return" : now - h.claim.at >= CLAIM_REMIND_MS && h.claim.reminded === undefined ? "remind" : "held";
		case "handed": return "held";
		case "dead": return now - h.deadSince >= DEAD_HOLD_MS ? "return" : "held";
		case "closedout": return h.closeout.taken ? "held" : h.closeout.expired || now - h.closeout.at >= CLOSEOUT_HOLD_MS ? "return" : "held";
		case "closed": return "return";
		case "script": return h.pidAlive && (h.claim.lease ?? 0) > now ? "held" : "return";
	}
}

const ago = (it: Item, now: number, at = queueAt(it)) => `${at === it.posted.at ? "" : ", queued"} ${Math.max(0, Math.floor((now - at) / MIN))} min ago`;
const pts = (it: Item) => `${it.task.points ?? 1} pt${(it.task.points ?? 1) === 1 ? "" : "s"}`;
/** The offer to one idle main (§4, "The offer"): once per round; a decline moves the item on. */
export const offerText = (it: Item, project: string, now: number) =>
	`sb: the pool of ${project} has work you can take: ${it.id} «${it.task.subject}» (${pts(it)}, posted by «${it.posted.name ?? it.posted.by}»${ago(it, now)}). Claim it with pool ${JSON.stringify({ action: "claim", item: it.id })}; import manually only if asked. Not yours: pool ${JSON.stringify({ action: "return", item: it.id, why: "…" })}.`;
const waitsWords: Record<WaitsWhy, (it: Item, now: number) => string> = {
	untargeted: () => "has no target (no metadata.cwd or anchor path), so sb offers it to no main",
	unclaimed: (it) => ((d) => `was offered to the mains whose topic covers it and none took it${d?.why ? ` (last decline: ${d.why})` : ""}`)((it.declines ?? []).filter((x) => x.round === offerRound(it)).at(-1)),
	waited: (it, now) => `has waited ${Math.floor(waited(it, now) / MIN)} min and no main whose topic covers it is idle`,
};
/** The notice to the project's tower (§4, "When nobody claims"): the tower decides who takes it, or marks it unplaceable for the head tower. */
export const waitsText = (it: Item, project: string, now: number, why: WaitsWhy) =>
	`pool_waits: ${it.id} «${it.task.subject}» in ${project} ${waitsWords[why](it, now)}. Offer it to the main whose scope fits (tower_reply {to, forward: <this notice's event id>}), or open one: boss_open_main ${JSON.stringify({ pool: it.id, request: `Take pool item ${it.id}.` })}; nobody here: pool ${JSON.stringify({ action: "unplaceable", item: it.id, why: "…" })}.`;
/** The notice to the head tower of an item a project's tower could not place. */
export const unplaceableText = (it: Item, project: string) =>
	`pool_unplaceable: ${it.id} «${it.task.subject}» in ${project}: its tower could not place it (${it.unplaceable?.why ?? "no reason given"}). Route it to the tower of another workspace whose mains cover its work; none fits: a wait for the boss to open a workspace for it.`;
/** A standing item held after three returns in a row (§6), to its poster and the project's tower. */
/** To the holder of an item dropped while it held it (review F015). */
export const droppedText = (it: Item, project: string) => `pool_dropped: pool item ${it.id} «${it.task.subject}» in ${project} was dropped${it.history.at(-1)?.why ? ` (${it.history.at(-1)!.why})` : ""}; stop its work and delete your copy of it.`;
/** To the holder of an item its ticket closed at the source while it held it, or to the poster of one pushed to a device, which sb does not take back (docs/specs/2026-12-11-work-store.md §13.3, Q3). */
export const closedText = (it: Item, project: string) => `pool_closed: pool item ${it.id} «${it.task.subject}» in ${project}${it.away ? `, pushed to ${it.away.label},` : ""} was closed at its source${it.source ? ` (ticket ${it.source.id})` : ""}; ${it.away ? "sb does not take it back from that device." : "your claim on it is released: finish or delete your copy of it."}`;
/** To the poster of a pushed item dropped while its device had it (B2): sb sends the device the take-back cancel. */
export const takenBackText = (it: Item, project: string) => `pool_dropped: pool item ${it.id} «${it.task.subject}» in ${project}, pushed to ${it.away?.label ?? "a teammate's device"}, was dropped${it.history.at(-1)?.why ? ` (${it.history.at(-1)!.why})` : ""}; sb takes it back from that device.`;
export const heldText = (it: Item, project: string) => `pool_held: standing item ${it.id} «${it.task.subject}» in ${project} went back to the pool ${it.returns ?? RETURNS_HELD} times in a row (last: ${it.history.at(-1)?.why ?? "returned"}); it is held until ${new Date(it.due ?? 0).toISOString()}. Find why its runs do not finish, or drop it with pool ${JSON.stringify({ action: "drop", item: it.id })}.`;
export const importCall = (path: string) => `todo ${JSON.stringify({ action: "import", path, append: true })}`;
export const claimedText = (it: Item, n: number, file: string) => `Claimed ${it.id} «${it.task.subject}» (claim ${n}). Now call ${importCall(file)}.`;
/** The fence's refusal of a stale copy. */
export const staleText = (it: Pick<Item, "id" | "history" | "claim">, holder?: string) => `sb: pool item ${it.id} was ${it.history.at(-1)?.what ?? "returned"}${it.claim ? ` and claimed by ${holder ?? it.claim.by.slice(0, 8)}` : ""}: this copy is stale; delete it`;
/** A history line kept to the last 20. */
export const withHistory = (it: Item, line: Item["history"][number]): Item["history"] => [...it.history, line].slice(-HISTORY);

/** `every` as `5m`, `2h`, `1d`: milliseconds between 5 minutes and 7 days, else a thrown reason. */
export function everyOf(text: string): number {
	const m = /^(\d+)\s*(m|h|d)$/.exec(text.trim());
	const ms = m ? Number(m[1]) * { m: MIN, h: HOUR, d: 24 * HOUR }[m[2] as "m" | "h" | "d"] : NaN;
	if (!(ms >= EVERY_MIN_MS && ms <= EVERY_MAX_MS)) throw new Error(`every has to be 5m to 7d (like "30m", "2h", "1d"), not ${JSON.stringify(text)}`);
	return ms;
}

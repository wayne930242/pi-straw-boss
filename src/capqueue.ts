import { activeFiles, reclaim, withdraw } from "./queue/withdraw.ts";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { type MainCap, nameKey, type Pressure, writeJson } from "./capacity.ts";
import { compareRank, type Edge, isTier, orderKey, type Rank, type Tier } from "./priority.ts";
import { awakeBetween, type Slept } from "./server/awake.ts";

// Launch queue (docs/specs/2026-12-05-load-gate.md §2.3–4): mains write their own tickets and may withdraw them until starting.
// The server grants eligible tickets in priority order each capacity look. Withdrawn live grants pass to the next eligible ticket.

const MIN = 60_000;
/** A grant's life, the maximum wait and its pace, the unused grants that drop a ticket, the grants a green look makes, amber's pace, how long a main is missing before its tickets go, and how long a `starting` mark holds. */
export const QUEUE = { grantMs: 10 * MIN, maxWaitMs: 60 * MIN, maxWaitEveryMs: 15 * MIN, unusedDrop: 2, green: 3, amberEveryMs: MIN, goneMs: 5 * MIN, startMs: 5 * MIN } as const;
/** A timer may fire a little before the minute: a pace is met this much early. */
const EARLY_MS = 1_000;
/** A queued launch: its main and worker name (`key` folded), the tier it queued at (its todo's effective tier, `high` at least in a boss turn), its points, and the todo with its open prerequisites by id. */
export interface Ticket { v: 1; id: string; session: string; name: string; key: string; tier: Tier; points: number; queuedAt: number; todo?: number; needs?: number[]; unused?: number; granted?: { at: number; level: Pressure; why?: "maxwait"; /** Its notice reached nobody yet. */ untold?: true }; /** Its launch passed and has not ended. */ starting?: number }
export const queueDir = (capacityDir: string) => join(capacityDir, "_queue");
const ID = /^q_[0-9a-f]{10}$/, STATE = "_grants.json", NEEDS = 50, NAME = 120;
/** A worker name as a ticket keeps it (at most 120 characters) and matches it, folded. */
const keep = (name: string) => name.trim().slice(0, NAME), keyOf = (name: string) => nameKey(keep(name));
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isSafeInteger(n) && n >= 1).slice(0, NEEDS) : []);
const read = (file: string): Record<string, unknown> | undefined => { try { const v = JSON.parse(readFileSync(file, "utf8")) as unknown; return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined; } catch { return undefined; } };

function readTicket(dir: string, n: string, id: string): Ticket | undefined {
	const t = read(join(dir, n)), g = t?.granted as Record<string, unknown> | undefined, needs = ids(t?.needs);
	if (t?.v !== 1 || t.id !== id || typeof t.session !== "string" || !safeSession(t.session) || typeof t.name !== "string" || !isTier(t.tier) || !fin(t.queuedAt) || !fin(t.points)) return undefined;
	const granted = g && fin(g.at) && (g.level === "green" || g.level === "amber" || g.level === "red") ? { at: g.at, level: g.level as Pressure, ...(g.why === "maxwait" ? { why: "maxwait" as const } : {}), ...(g.untold === true ? { untold: true as const } : {}) } : undefined;
	return { v: 1, id, session: t.session, name: keep(t.name), key: keyOf(t.name), tier: t.tier, points: t.points, queuedAt: t.queuedAt, ...(Number.isSafeInteger(t.todo) ? { todo: t.todo as number } : {}), ...(needs.length ? { needs } : {}), ...(fin(t.unused) && t.unused > 0 ? { unused: t.unused } : {}), ...(granted ? { granted } : {}), ...(fin(t.starting) ? { starting: t.starting } : {}) };
}
/** Every active ticket that passes the check, oldest first. */
export function readTickets(dir: string): Ticket[] {
	return activeFiles(dir).filter(n => ID.test(n.slice(0, -5))).map(n => readTicket(dir, n, n.slice(0, -5))).filter((t): t is Ticket => !!t).sort((a, b) => a.queuedAt - b.queuedAt || (a.id < b.id ? -1 : 1));
}
const tierRank = { low: 1, normal: 2, high: 3, urgent: 4 } as const;
/** A main's side of the queue in one folder: its tickets, one per main and folded name. */
export function createQueue(dir: string, now: () => number = Date.now) {
	const find = (session: string, name: string) => readTickets(dir).find((t) => t.session === session && t.key === keyOf(name));
	/** Rewrites a ticket read afresh, if it is still there and the change changes it. */
	const update = (id: string, change: (t: Ticket) => Ticket) => { const t = readTickets(dir).find((x) => x.id === id), next = t && change(t); if (t && next !== t) writeJson(dir, `${id}.json`, next); };
	return {
		all: () => readTickets(dir),
		find,
		withdraw(session: string, name: string) { const t = find(session, name), at = now(); return t && !isStarting(t, at) ? withdraw(dir, t, at) : undefined; },
		/** Queues a launch, or refreshes its ticket: the queue time, unused grants and a grant stay, the tier only rises (an insert reorders nothing else), the todo's facts are the latest. Throws when it cannot write. */
		add(o: Pick<Ticket, "session" | "name" | "tier" | "points" | "todo" | "needs">): { ticket: Ticket; created: boolean } {
			const had = find(o.session, o.name), facts = { points: o.points, ...(o.todo !== undefined ? { todo: o.todo } : {}), ...(o.needs?.length ? { needs: o.needs.slice(0, NEEDS) } : {}) };
			if (had) {
				const { todo: _t, needs: _n, ...rest } = had, next: Ticket = { ...rest, ...facts, tier: tierRank[o.tier] > tierRank[had.tier] ? o.tier : had.tier };
				if (next.tier !== had.tier || next.points !== had.points || next.todo !== had.todo || String(next.needs) !== String(had.needs)) writeJson(dir, `${had.id}.json`, next);
				return { ticket: next, created: false };
			}
			const ticket: Ticket = { v: 1, id: `q_${randomBytes(5).toString("hex")}`, session: o.session, name: keep(o.name), key: keyOf(o.name), tier: o.tier, queuedAt: now(), ...facts };
			writeJson(dir, `${ticket.id}.json`, ticket);
			return { ticket, created: true };
		},
		remove: (id: string) => void (ID.test(id) && rmSync(join(dir, `${id}.json`), { force: true })),
		/** Marks a ticket's launch as starting now, or with no time clears the mark (the launch failed, or its turn ended without a result). */
		mark: (id: string, at?: number) => update(id, (t) => (at !== undefined ? { ...t, starting: at } : t.starting !== undefined ? (({ starting: _s, ...rest }) => rest)(t) : t)),
		/** Whether a grant's notice reached its main: an untold grant is sent again while it lives, and lapses without counting as unused. */
		told: (id: string, ok: boolean) => update(id, (t) => (t.granted && ok === Boolean(t.granted.untold) ? { ...t, granted: (({ untold: _u, ...g }) => (ok ? g : { ...g, untold: true as const }))(t.granted) } : t)),
	};
}
export type Queue = ReturnType<typeof createQueue>;
export const liveGrant = (t: Pick<Ticket, "granted">, now: number) => t.granted !== undefined && now - t.granted.at < QUEUE.grantMs;
export const isStarting = (t: Pick<Ticket, "starting">, now: number) => t.starting !== undefined && now - t.starting < QUEUE.startMs;

/**
 * The tickets in grant order: `orderKey` over all of them, with an edge from a ticket to each prerequisite still open. A prerequisite another ticket of the same main launches gives that ticket its
 * dependent's place (`key*`), so a chain is never inverted; any other open one blocks it. `open`: a main's open todo ids, undefined when they cannot be known, and then every prerequisite counts open.
 */
export function ordered(tickets: readonly Ticket[], open: (session: string) => ReadonlySet<number> | undefined = () => undefined): { ticket: Ticket; rank: Rank }[] {
	const launches = new Map(tickets.flatMap((t) => (t.todo !== undefined ? [[`${t.session}#${t.todo}`, t.id] as const] : []))), edges: Edge[] = [];
	for (const t of tickets) for (const n of t.needs ?? []) if (open(t.session)?.has(n) ?? true) edges.push([t.id, launches.get(`${t.session}#${n}`) ?? `${t.session}#${n}`]);
	const { ranks } = orderKey(tickets.map(({ id, queuedAt, tier }) => ({ id, queuedAt, tier })), edges);
	return tickets.map((ticket) => ({ ticket, rank: ranks.get(ticket.id)! })).sort((a, b) => compareRank(a.rank, b.rank));
}
/** A ticket's place in the queue and the queue's size, as its refusal says them: tickets granted and not yet started stand first. */
export function placeOf(tickets: readonly Ticket[], id: string, now: number): { place: number; size: number } {
	const list = ordered(tickets).sort((a, b) => Number(liveGrant(b.ticket, now)) - Number(liveGrant(a.ticket, now)));
	return { place: list.findIndex((x) => x.ticket.id === id) + 1, size: list.length };
}
/** The device line's and the rows' share of the queue: tickets by tier, and each main's queued names in grant order. */
export function queueSummary(tickets: readonly Ticket[]): { tiers: Partial<Record<Tier, number>>; names: Map<string, string[]> } {
	const tiers: Partial<Record<Tier, number>> = {}, names = new Map<string, string[]>();
	for (const { ticket: t } of ordered(tickets)) (tiers[t.tier] = (tiers[t.tier] ?? 0) + 1, names.set(t.session, [...(names.get(t.session) ?? []), t.name]));
	return { tiers, names };
}

/** What the server tells a main: its grant, or why its ticket went (a start is no drop). */
export interface QueueNotice { id: string; session: string; kind: "grant" | "drop"; text: string }
/** One look's facts: the level (undefined when no fresh sample: green), the live sessions, and the mains' capacity files, whose open todos say which todos are done. `slept`: the spans the computer slept
 * (server/awake.ts), which a wait does not count (docs/specs/2026-12-09-load-allocation.md Q6): the maximum wait is 60 awake minutes, and its pace 15 awake minutes (decided 2026-12-10); a grant's life is wall time. */
export interface QueueLook { now: number; slept?: readonly Slept[]; level: Pressure | undefined; live: ReadonlySet<string>; caps: readonly Pick<MainCap, "session" | "open" | "todos">[]; log(event: string, facts: Record<string, string | number | boolean>): void }
const grantText = (t: Ticket, why?: "maxwait") => `sb: «${t.name || "unnamed"}» may start now${why ? " (it waited over 60 min at full load)" : ""}; call subagent with that name within 10 min.`;

/** The server's side, once per capacity look. The last grant and the last maximum-wait grant are kept in `_grants.json`, so a restart keeps their pace. */
export function createQueueWatch(dir: string) {
	const missing = new Map<string, number>(), file = (id: string) => join(dir, `${id}.json`);
	return {
		active: (id: string) => activeFiles(dir).includes(`${id}.json`), // recheck just before an asynchronous send
		told: createQueue(dir).told,
		tick(o: QueueLook): { notices: QueueNotice[]; tickets: Ticket[] } {
			const notices: QueueNotice[] = [], kept: Ticket[] = [], level = o.level ?? "green", awake = (t: Ticket) => awakeBetween(o.slept ?? [], t.queuedAt, o.now);
			// A capacity file that lists every open todo says which are done; one that lists none, or only some, says nothing.
			const openOf = new Map(o.caps.map((c) => [c.session, c.todos && c.todos.length >= c.open ? new Set(c.todos.map((t) => t.id)) : undefined])), open = (s: string) => openOf.get(s);
			const drop = (t: Ticket, why: string, told?: string) => {
				rmSync(file(t.id), { force: true });
				o.log("admit-dropped", { id: t.id, why, session: t.session });
				if (told) notices.push({ id: t.id, session: t.session, kind: "drop", text: `sb: the queued launch of «${t.name || "unnamed"}» was dropped: ${told}` });
			};
			const released = reclaim(dir, (n, id, at) => { const t = readTicket(dir, n, id); return !!t && liveGrant(t, at); }), tickets = readTickets(dir);
			for (const s of [...missing.keys()]) if (o.live.has(s) || !tickets.some((t) => t.session === s)) missing.delete(s);
			for (const t of tickets) {
				// A main missing from one reading (a /reload, a slow broker) keeps its tickets 5 minutes.
				if (!o.live.has(t.session) && o.now - (missing.get(t.session) ?? (missing.set(t.session, o.now), o.now)) >= QUEUE.goneMs) { drop(t, "main"); continue; }
				if (t.todo !== undefined && open(t.session)?.has(t.todo) === false) { drop(t, "todo", "its todo is done or was deleted."); continue; }
				if (t.granted && o.now - t.granted.at >= QUEUE.grantMs && !isStarting(t, o.now)) {
					const unused = (t.unused ?? 0) + (t.granted.untold ? 0 : 1), { granted: _g, unused: _u, ...back } = t, next: Ticket = { ...back, ...(unused ? { unused } : {}) };
					if (unused >= QUEUE.unusedDrop) { drop(t, "unused", `its grant went unused ${unused} times; call subagent again with that name to queue it anew.`); continue; }
					if (existsSync(file(t.id))) (writeJson(dir, `${t.id}.json`, next), kept.push(next));
					continue;
				}
				// A live grant nobody was told of yet is sent again.
				if (t.granted?.untold && !isStarting(t, o.now)) notices.push({ id: t.id, session: t.session, kind: "grant", text: grantText(t, t.granted.why) });
				kept.push(t);
			}
			const state = read(join(dir, STATE)) ?? {}, last = fin(state.last) ? state.last : -Infinity, maxwait = fin(state.maxwait) ? state.maxwait : -Infinity;
			const waiting = ordered(kept, open).filter((x) => !x.ticket.granted && !x.rank.blocked && !isStarting(x.ticket, o.now)).map((x) => x.ticket), picks: { t: Ticket; why?: "maxwait" }[] = [];
			if (level === "green") picks.push(...waiting.slice(0, QUEUE.green).map((t) => ({ t })));
			else if (level === "amber") { if (waiting[0] && o.now - last >= QUEUE.amberEveryMs - EARLY_MS) picks.push({ t: waiting[0] }); }
			else if (awakeBetween(o.slept ?? [], maxwait, o.now) >= QUEUE.maxWaitEveryMs - EARLY_MS) ((t) => t && picks.push({ t, why: "maxwait" }))(waiting.find((t) => awake(t) >= QUEUE.maxWaitMs));
			if (released) for (const t of waiting.filter(t => !picks.some(p => p.t.id === t.id)).slice(0, released)) picks.push({ t });
			const grants = picks.filter(({ t }) => existsSync(file(t.id))); // a launch that started in the meantime took its ticket
			// The pace first: a server that dies between the two never grants again before its time.
			if (grants.length) writeJson(dir, STATE, { last: o.now, ...(grants.some((p) => p.why) ? { maxwait: o.now } : fin(state.maxwait) ? { maxwait: state.maxwait } : {}) });
			for (const { t, why } of grants) {
				const next: Ticket = { ...t, granted: { at: o.now, level, ...(why ? { why } : {}) } };
				writeJson(dir, `${t.id}.json`, next);
				kept.splice(kept.indexOf(t), 1, next);
				o.log("admit-granted", { id: t.id, tier: t.tier, waitedMs: o.now - t.queuedAt, awakeMs: awake(t), level, ...(why ? { why } : {}), session: t.session });
				notices.push({ id: t.id, session: t.session, kind: "grant", text: grantText(t, why) });
			}
			const live = notices.length ? new Set(activeFiles(dir)) : undefined;
			return live ? { notices: notices.filter(n => n.kind !== "grant" || live.has(`${n.id}.json`)), tickets: kept.filter(t => live.has(`${t.id}.json`)) } : { notices, tickets: kept };
		},
	};
}

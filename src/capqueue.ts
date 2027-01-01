import { activeFiles, reclaim, withdraw } from "./queue/withdraw.ts";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { safeSession } from "./board.ts";
import { parkedRoles, wakeParked } from "./roles.ts";
import { nameKey, type Pressure, readCaps, writeJson } from "./capacity.ts";
import { projectTickets, type QueueCap, raise } from "./queue/tiers.ts";
import { UID } from "./todo/fields.ts";
import { compareRank, type Edge, isTier, orderKey, type Rank, type Tier } from "./priority.ts";
import { awakeBetween, type Slept } from "./server/awake.ts";
// Launch queue (docs/specs/2026-12-05-load-gate.md §2.3–4): mains own tickets; the server grants each look.
const MIN = 60_000;
/** A grant's life, the maximum wait and its pace, the unused grants that drop a ticket, the grants a green look makes, amber's pace, how long a main is missing before its tickets go, and how long a `starting` mark holds. */
export const QUEUE = { grantMs: 10 * MIN, maxWaitMs: 60 * MIN, maxWaitEveryMs: 15 * MIN, unusedDrop: 2, green: 3, amberEveryMs: MIN, goneMs: 5 * MIN, startMs: 5 * MIN } as const;
/** A timer may fire a little before the minute: a pace is met this much early. */
const EARLY_MS = 1_000;
/** A queued launch: its main and worker name (`key` folded), the tier it queued at (its todo's effective tier, `high` at least in a boss turn), its points, and the todo with its open prerequisites by id. */
export interface Ticket { v: 1; launch?: "main"; id: string; session: string; name: string; key: string; tier: Tier; points: number; queuedAt: number; todo?: number; uid?: string; needs?: number[]; unused?: number; granted?: { at: number; level: Pressure; why?: "maxwait"; /** Its notice reached nobody yet. */ untold?: true; /** Start the ten minutes on return. */ parked?: true }; /** Its launch passed and has not ended. */ starting?: number }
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
	const granted = g && fin(g.at) && (g.level === "green" || g.level === "amber" || g.level === "red") ? { at: g.at, level: g.level as Pressure, ...(g.why === "maxwait" ? { why: "maxwait" as const } : {}), ...(g.parked === true && { parked: true as const }), ...(g.untold === true ? { untold: true as const } : {}) } : undefined;
	return { v: 1, ...(t.launch === "main" && { launch: "main" }), id, session: t.session, name: keep(t.name), key: keyOf(t.name), tier: t.tier, points: t.points, queuedAt: t.queuedAt, ...(Number.isSafeInteger(t.todo) ? { todo: t.todo as number } : {}), ...(typeof t.uid === "string" && UID.test(t.uid) && { uid: t.uid }), ...(needs.length ? { needs } : {}), ...(fin(t.unused) && t.unused > 0 ? { unused: t.unused } : {}), ...(granted ? { granted } : {}), ...(fin(t.starting) ? { starting: t.starting } : {}) };
}
/** A shortcut around the boss's confirm needs positive evidence, not the UI's best-effort queue read. */
export function launchQueueClear(dir: string, session: string): boolean {
	let names: string[];
	try { names = readdirSync(dir); } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
	for (const name of activeFiles(dir, names)) {
		const id = name.slice(0, -5);
		if (!ID.test(id)) continue;
		const ticket = readTicket(dir, name, id);
		if (!ticket || ticket.session === session) return false;
	}
	return true;
}
/** Storage reads for mutations: never persist a borrowed tier as the ticket's floor. */
function stored(dir: string): Ticket[] {
	return activeFiles(dir).filter(n => ID.test(n.slice(0, -5))).map(n => readTicket(dir, n, n.slice(0, -5))).filter((t): t is Ticket => !!t).sort((a, b) => a.queuedAt - b.queuedAt || (a.id < b.id ? -1 : 1));
}
export function readTickets(dir: string, now = Date.now()): Ticket[] {
	const tickets = stored(dir);
	return tickets.some(t => t.uid) ? projectTickets(tickets, readCaps(dirname(dir), now, true), now) : tickets;
}
/** A main's side of the queue in one folder: its tickets, one per main and folded name. */
export function createQueue(dir: string, now: () => number = Date.now, launch?: Ticket["launch"]) {
	const find = (session: string, name: string) => stored(dir).find(t => t.launch === launch && t.session === session && t.key === keyOf(name));
	const update = (id: string, change: (t: Ticket) => Ticket) => { const t = stored(dir).find((x) => x.id === id), next = t && change(t); if (t && next !== t) writeJson(dir, `${id}.json`, next); };
	return {
		all: () => readTickets(dir, now()), find: (session: string, name: string) => readTickets(dir, now()).find(t => t.launch === launch && t.session === session && t.key === keyOf(name)),
		withdraw(session: string, name: string) { const t = find(session, name), at = now(); return t && !isStarting(t, at) ? withdraw(dir, t, at) : undefined; },
		/** Queues a launch, or refreshes its ticket: the queue time, unused grants and a grant stay, the tier only rises (an insert reorders nothing else), the todo's facts are the latest. Throws when it cannot write. */
		add(o: Pick<Ticket, "session" | "name" | "tier" | "points" | "todo" | "uid" | "needs">): { ticket: Ticket; created: boolean } {
			const had = find(o.session, o.name), facts = { points: o.points, ...(o.todo !== undefined ? { todo: o.todo } : {}), ...(o.uid && { uid: o.uid }), ...(o.needs?.length ? { needs: o.needs.slice(0, NEEDS) } : {}) };
			if (had) {
				const { todo: _t, uid: _u, needs: _n, ...rest } = had, next: Ticket = { ...rest, ...facts, tier: raise(had.tier, o.tier) };
				if (next.tier !== had.tier || next.points !== had.points || next.todo !== had.todo || next.uid !== had.uid || String(next.needs) !== String(had.needs)) writeJson(dir, `${had.id}.json`, next);
				return { ticket: next, created: false };
			}
			const ticket: Ticket = { v: 1, ...(launch && { launch }), id: `q_${randomBytes(5).toString("hex")}`, session: o.session, name: keep(o.name), key: keyOf(o.name), tier: o.tier, queuedAt: now(), ...facts };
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

/** A queued prerequisite takes its dependent's place; an unqueued one blocks it. Without an open list every prerequisite counts open. */
export function ordered(tickets: readonly Ticket[], open: (session: string) => ReadonlySet<number> | undefined = () => undefined): { ticket: Ticket; rank: Rank }[] {
	const launches = new Map(tickets.flatMap((t) => (t.todo !== undefined ? [[`${t.session}#${t.todo}`, t.id] as const] : []))), edges: Edge[] = [];
	for (const t of tickets) for (const n of t.needs ?? []) if (open(t.session)?.has(n) ?? true) edges.push([t.id, launches.get(`${t.session}#${n}`) ?? `${t.session}#${n}`]);
	const { ranks } = orderKey(tickets.map(({ id, queuedAt, tier }) => ({ id, queuedAt, tier })), edges);
	return tickets.map((ticket) => ({ ticket, rank: ranks.get(ticket.id)! })).sort((a, b) => compareRank(a.rank, b.rank));
}
/** The order a refusal and the agent list show: tickets granted and not yet started stand first. */
export const launchOrder = (tickets: readonly Ticket[], now: number) => ordered(tickets).sort((a, b) => Number(liveGrant(b.ticket, now)) - Number(liveGrant(a.ticket, now)));
export function placeOf(tickets: readonly Ticket[], id: string, now: number): { place: number; size: number } {
	const list = launchOrder(tickets, now);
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
export interface QueueLook { now: number; slept?: readonly Slept[]; level: Pressure | undefined; live: ReadonlySet<string>; caps: readonly QueueCap[]; log(event: string, facts: Record<string, string | number | boolean>): void }
const wakeText = (t: Ticket) => `Your queued launch «${t.name || 'unnamed'}» is next. Wait for the fresh grant notice before starting.`;
const grantText = (t: Ticket, why?: "maxwait") => `sb: «${t.name || "unnamed"}» may start now${why ? " (it waited over 60 min at full load)" : ""}; ${t.launch === "main" ? "repeat the same boss_open_main call" : "call subagent with that name"} within 10 min.`;

/** The server's side, once per capacity look. The last grant and the last maximum-wait grant are kept in `_grants.json`, so a restart keeps their pace. */
export function createQueueWatch(dir: string, stateDir?: string) {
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
			const released = reclaim(dir, (n, id, at) => { const t = readTicket(dir, n, id); return !!t && liveGrant(t, at); }), tickets = stored(dir);
			// A parked owner is not missing. Keep the grant untold until its pi is back, even across a restart.
			const parked = new Map(stateDir && tickets.length ? parkedRoles(stateDir, o.now).filter(r => !r.park.failed || r.park.byBoss).map(r => [r.park.session, r.park] as const) : []);
			for (const s of [...missing.keys()]) if (o.live.has(s) || parked.has(s) || !tickets.some((t) => t.session === s)) missing.delete(s);
			for (const t of tickets) {
				// The park carries the last ledger reading. Keep ticket writes with the grant writer.
				const place = parked.get(t.session)?.places?.find(p => p.id === t.id && 'launch' in p);
				if (place && 'launch' in place && place.needs && String(place.needs) !== String(t.needs ?? [])) {
					t.needs = place.needs;
					if (existsSync(file(t.id))) writeJson(dir, `${t.id}.json`, t);
				}
				// A main missing from one reading (a /reload, a slow broker) keeps its tickets 5 minutes.
				if (!parked.has(t.session) && !o.live.has(t.session) && o.now - (missing.get(t.session) ?? (missing.set(t.session, o.now), o.now)) >= QUEUE.goneMs) { drop(t, "main"); continue; }
				if (t.todo !== undefined && open(t.session)?.has(t.todo) === false) { drop(t, "todo", "its todo is done or was deleted."); continue; }
				if (t.granted && !isStarting(t, o.now) && (parked.has(t.session) || t.granted.parked)) {
					const asleep = parked.has(t.session) || !o.live.has(t.session);
					if (!!t.granted.parked !== asleep) {
						const { parked: _p, ...grant } = t.granted;
						t.granted = { ...grant, at: o.now, untold: true, ...(asleep && { parked: true }) };
						writeJson(dir, `${t.id}.json`, t);
					}
					if (asleep) { kept.push(t); if (stateDir && parked.has(t.session)) wakeParked(stateDir, t.session, wakeText(t)); continue; }
				}
				if (t.granted && o.now - t.granted.at >= QUEUE.grantMs && !isStarting(t, o.now)) {
					const unused = (t.unused ?? 0) + (t.granted.untold ? 0 : 1), { granted: _g, unused: _u, ...back } = t, next: Ticket = { ...back, ...(unused ? { unused } : {}) };
					if (unused >= QUEUE.unusedDrop) { drop(t, "unused", `its grant went unused ${unused} times; ${t.launch === "main" ? "repeat boss_open_main" : "call subagent again with that name"} to queue it anew.`); continue; }
					if (existsSync(file(t.id))) (writeJson(dir, `${t.id}.json`, next), kept.push(next));
					continue;
				}
				// A live grant nobody was told of yet is sent again.
				if (t.granted?.untold && !isStarting(t, o.now)) notices.push({ id: t.id, session: t.session, kind: "grant", text: grantText(t, t.granted.why) });
				kept.push(t);
			}
			const view = projectTickets(kept, o.caps.filter(c => o.live.has(c.session)), o.now);
			const state = read(join(dir, STATE)) ?? {}, last = fin(state.last) ? state.last : -Infinity, maxwait = fin(state.maxwait) ? state.maxwait : -Infinity;
			const waiting = ordered(view, open).filter((x) => !x.ticket.granted && !x.rank.blocked && !isStarting(x.ticket, o.now)).map((x) => x.ticket), picks: { t: Ticket; why?: "maxwait" }[] = [];
			if (level === "green") picks.push(...waiting.slice(0, QUEUE.green).map((t) => ({ t })));
			else if (level === "amber") { if (waiting[0] && o.now - last >= QUEUE.amberEveryMs - EARLY_MS) picks.push({ t: waiting[0] }); }
			else if (awakeBetween(o.slept ?? [], maxwait, o.now) >= QUEUE.maxWaitEveryMs - EARLY_MS) ((t) => t && picks.push({ t, why: "maxwait" }))(waiting.find((t) => awake(t) >= QUEUE.maxWaitMs));
			if (released) for (const t of waiting.filter(t => !picks.some(p => p.t.id === t.id)).slice(0, released)) picks.push({ t });
			const grants = picks.filter(({ t }) => existsSync(file(t.id))); // a launch that started in the meantime took its ticket
			// The pace first: a server that dies between the two never grants again before its time.
			if (grants.length) writeJson(dir, STATE, { last: o.now, ...(grants.some((p) => p.why) ? { maxwait: o.now } : fin(state.maxwait) ? { maxwait: state.maxwait } : {}) });
			for (const { t, why } of grants) {
				const next: Ticket = { ...t, granted: { at: o.now, level, ...(why ? { why } : {}), ...(parked.has(t.session) && { untold: true, parked: true }) } };
				const i = view.indexOf(t);
				writeJson(dir, `${t.id}.json`, { ...kept[i]!, granted: next.granted });
				view[i] = next;
				o.log("admit-granted", { id: t.id, tier: t.tier, waitedMs: o.now - t.queuedAt, awakeMs: awake(t), level, ...(why ? { why } : {}), session: t.session });
				notices.push({ id: t.id, session: t.session, kind: "grant", text: parked.has(t.session) ? wakeText(t) : grantText(t, why) });
			}
			if (stateDir && parked.size) for (const n of notices) {
				if (parked.has(n.session) && (n.kind !== "grant" || existsSync(file(n.id)))) wakeParked(stateDir, n.session, n.text);
			}
			const live = notices.length ? new Set(activeFiles(dir)) : undefined;
			return live ? { notices: notices.filter(n => !parked.has(n.session) && (n.kind !== "grant" || live.has(`${n.id}.json`))), tickets: view.filter(t => live.has(`${t.id}.json`)) } : { notices, tickets: view };
		},
	};
}

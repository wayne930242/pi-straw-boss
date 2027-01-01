import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { clean } from "./boardtext.ts";
import { heirsDir } from "./carry.ts";
import { closeoutPath, closeoutsDir } from "./closeout.ts";
import type { CloseoutRecord } from "./closeoutrule.ts";
import { OWED_MS, owedDir } from "./owed.ts";
import { type Hit, type Live, type OwnerAnswer, ownersOf, type Relation, sameTicket, tokenIn } from "./owner.ts";
import { lineageOf } from "./pool/lineage.ts";
import { poolHits, type PoolHits } from "./pool/owner.ts";
import { roleFiles } from "./roles.ts";
import { putAway } from "./waitparking.ts";
import { readTickets } from "./ticketindex.ts";
import { bookHits, type CarRead, reconcile, resendHint } from "./owner/rides.ts";
import { trainHits } from "./owner/trains.ts";
import { shipHits } from "./owner/ship.ts";

// On-demand owner lookup (docs/specs/2026-12-09-owner-lookup.md §1, §6). server/ownerops.ts adds the car book and net look; boardowner.ts falls back to files alone. Cuts at FILES or DEADLINE_MS are partial.
export type Source = "capacity" | "owed" | "closeouts" | "pool" | "trainboard" | "jobs" | "cars";
export const DEADLINE_MS = 2000, FILES = 64;
export type { CarRead } from "./owner/rides.ts";
export interface PoolScope {
	/** A peer may only learn about pools inside its team's project. */
	includePool?(project: string): Promise<boolean>;
	/** Local routing evidence from the same read, never a field of an owner or its JSON. */
	ticketProject?(project: string | undefined): void;
}
export interface OwnerDeps extends PoolScope {
	stateDir: string; now: number;
	/** The car book, or why there is none (`cars` in the answer). */
	cars?: CarRead; carsWhy?: string;
	/** The live mains of the net's look; none: nothing is said live or dead (`net` says why). */
	live?: ReadonlyMap<string, Live>; netWhy?: string;
	/** The deadline's wait (a test's clock); default a real timer. */
	sleep?(ms: number): Promise<void>;
	sources?: Partial<Record<Source, (key: string) => Promise<Hit[]>>>; // Test overrides.
}
const json = async (file: string): Promise<Record<string, unknown> | undefined> => { try { const v = JSON.parse(await readFile(file, "utf8")) as unknown; return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined; } catch { return undefined; } };
const list = async (dir: string, keep: (name: string) => boolean = (n) => n.endsWith(".json")) => { try { return (await readdir(dir)).filter(keep).sort(); } catch { return []; } };
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const todoRelation = (status: unknown): Relation => (status === "in_progress" ? "doing" : status === "completed" ? "done" : "next");
/** A main's capacity file: its ticket index (an older file's plan nodes), and its open todos whose subject names the id. The ledger's and the opener's files there are no mains; past 64 mains, the 64 newest, the cut named (review R-F004). */
async function capacity(dir: string, key: string, cut: (source: Source) => void): Promise<Hit[]> {
	const all = await list(dir, (n) => n.endsWith(".json") && !n.startsWith("_") && !/^(?:ledger|workspace-open)-/.test(n) && safeSession(n.slice(0, -5)));
	const names = all.length <= FILES ? all : (cut("capacity"), (await Promise.all(all.map(async (n) => [n, (await stat(join(dir, n)).catch(() => undefined))?.mtimeMs ?? 0] as const))).sort((a, b) => b[1] - a[1]).slice(0, FILES).map(([n]) => n));
	return (await Promise.all(names.map(async (n) => {
		const session = n.slice(0, -5), c = await json(join(dir, n));
		return c?.session === session && safeSession(session) ? capacityHits(session, c, key) : [];
	}))).flat();
}
/** Also used on the minute look's own local snapshot, without a second directory scan. */
export function capacityHits(session: string, c: { line?: unknown; tickets?: unknown; todos?: unknown }, key: string): Hit[] {
	const line = (c.line ?? {}) as { who?: unknown; plan?: { nodes?: unknown } }, name = clean(line.who, 40), nodes = arr(line.plan?.nodes), base = { kind: "main" as const, session, ...(name ? { name } : {}) };
	const indexed = Array.isArray(c.tickets) ? readTickets(c.tickets) : nodes.map((x) => ({ todo: num(x.id), status: x.status, id: x.ticket, since: undefined, owner: str(x.owner) }));
	const hits: Hit[] = indexed.filter((t) => sameTicket(t.id, key)).map((t) => ({ ...base, relation: todoRelation(t.status), match: "ticket", ...(t.since !== undefined ? { at: t.since } : {}), ...(t.owner ? { child: { name: clean(t.owner, 64) } } : {}), evidence: [{ source: "todo", todo: t.todo, status: String(t.status) }] }));
	const had = new Set(hits.map((h) => h.evidence[0]!.todo));
	for (const t of arr(c.todos)) if (!had.has(num(t.id)) && tokenIn(t.subject, key)) hits.push({ ...base, relation: todoRelation(nodes.find((x) => x.id === t.id)?.status), match: "subject", evidence: [{ source: "todo", todo: num(t.id) }] });
	return hits;
}
/** The replies a main owes whose first words name the id. */
async function owed(dir: string, key: string, now: number): Promise<Hit[]> {
	return (await Promise.all((await list(dir)).map(async (n) => {
		const o = await json(join(dir, n)), session = str(o?.session);
		if (!session || `${session}.json` !== n) return [];
		return arr(o!.items).filter((i) => tokenIn(i.text, key) && now - (num(i.at) ?? 0) <= OWED_MS).map((i): Hit => ({ kind: "main", relation: "owes", match: "subject", session, at: num(i.at)!, evidence: [{ source: "owed", from: clean(i.from, 40) }] }));
	}))).flat();
}
/** A main closed with open work: its open todos with a ticket at the close, and who took them. */
async function closeouts(dir: string, key: string): Promise<Hit[]> {
	return (await Promise.all((await list(dir)).map(async (n) => {
		const r = await json(join(dir, n)), main = (r?.main ?? {}) as Record<string, unknown>, session = str(main.session), taken = r?.taken as { how?: unknown; by?: unknown; at?: unknown } | undefined;
		if (!session || r?.v !== 1) return [];
		return arr(r.tickets).filter((t) => sameTicket(t.id, key)).map((t): Hit => ({ kind: "closeout", relation: todoRelation(t.status), match: "ticket", session, name: clean(main.name, 40), ...(str(main.workspaceLabel) ? { workspace: clean(main.workspaceLabel, 40) } : {}), state: "closed", ...(num(r.at) !== undefined ? { at: num(r.at)! } : {}),
			...(taken && typeof taken.by === "string" ? { taken: { how: String(taken.how), by: taken.by, at: new Date(num(taken.at) ?? 0).toISOString() } } : {}), evidence: [{ source: "closeout", todo: num(t.id), ...(r.expired !== undefined ? { expired: true } : {}) }] }));
	}))).flat();
}
/** The link jobs this device runs for a teammate that name the ticket. */
async function jobs(dir: string, key: string): Promise<Hit[]> {
	return (await Promise.all((await list(dir, (n) => /^[0-9a-f]{32}\.json$/.test(n))).map(async (n) => {
		const r = await json(join(dir, n)), req = (r?.request ?? {}) as { ticket?: unknown; name?: unknown }, state = str(r?.state);
		if (!r || !state || !["queued", "approval", "running"].includes(state) || !sameTicket(req.ticket, key)) return [];
		return [{ kind: "job", relation: state === "running" ? "doing" : "waiting", match: "ticket", device: clean(r.fromLabel, 40), state, ...(num(r.startedAt ?? r.at) !== undefined ? { at: num(r.startedAt ?? r.at)! } : {}), evidence: [{ source: "job", id: String(r.id).slice(0, 8), name: clean(req.name, 64) }] } satisfies Hit];
	}))).flat();
}
type Memo = NonNullable<Parameters<typeof lineageOf>[2]>;
const KEYED = (n: string) => /^[0-9a-f]{32}\.json$/.test(n);
/** The heir marks of the handovers under way: the session that hands over, and its successor (carry.ts). */
export async function heirMarks(s: string): Promise<Map<string, string>> {
	return new Map((await Promise.all((await list(heirsDir(s))).map(async (n) => ((from, to) => (from && typeof to === "string" ? [[from, to] as const] : []))((() => { try { return decodeURIComponent(n.slice(0, -5)); } catch { return ""; } })(), (await json(join(heirsDir(s), n)))?.to)))).flat());
}
/** The role records, close-outs and heir marks the lineage follows (pool/lineage.ts), read once per request with fs/promises and checked as their sync readers check them (review R-F003, RR-F001). */
export async function lineageFiles(s: string): Promise<Required<Memo>> {
	const outs = closeoutsDir(s), records = await roleFiles(s);
	const closeouts = (await Promise.all((await list(outs, KEYED)).map(async (n) => ((path, r) => (r?.v === 1 && typeof r.at === "number" && typeof r.main?.session === "string" && typeof r.main.file === "string" && Array.isArray(r.runs) && path === closeoutPath(s, r.main.file) ? [{ path, record: r }] : []))(join(outs, n), (await json(join(outs, n))) as CloseoutRecord | undefined)))).flat();
	return { records, closeouts, heirs: await heirMarks(s) };
}
/** The car book alone, without trainboard observations. */
export function carHits(c: CarRead, key: string, now = Date.now()): Hit[] {
	return reconcile(bookHits(c, key, now));
}

/** The answer for one query: every source started at once, each cut off at the deadline (`partial`), the hits joined by the core. */
export async function lookupOwners(q: { ticket: string; key: string }, d: OwnerDeps): Promise<OwnerAnswer> {
	const s = d.stateDir, cuts = new Set<Source>(), cut = (source: Source) => void cuts.add(source), read: Record<Source, (key: string) => Promise<Hit[] | PoolHits>> = {
		capacity: (k) => capacity(join(s, "capacity"), k, cut), owed: (k) => owed(owedDir(s), k, d.now), closeouts: (k) => closeouts(closeoutsDir(s), k), pool: (k) => poolHits(s, k, d.includePool),
		trainboard: (k) => trainHits(d, k, FILES, () => cut("trainboard")), jobs: (k) => jobs(join(s, "jobs", "run"), k), cars: async (k) => (d.cars ? bookHits(d.cars, k, d.now) : []), ...d.sources,
	};
	const files = lineageFiles(s).catch(() => ({ records: [], closeouts: [], heirs: new Map<string, string>() })), late = (d.sleep ?? ((ms) => new Promise<void>((r) => void setTimeout(r, ms).unref())))(DEADLINE_MS).then(() => undefined);
	const got = await Promise.all((Object.keys(read) as Source[]).map(async name => {
		const result = await Promise.race([read[name](q.key).catch(() => name === "trainboard" || name === "cars" ? undefined : []), late]);
		// Only the race winner can start a point lookup. Other sources keep their own deadlines.
		if (name === "pool") d.ticketProject?.(!Array.isArray(result) && !cuts.has(name) ? result?.project : undefined);
		return [name, Array.isArray(result) ? result : result?.hits] as const;
	}));
	const memo = await Promise.race([files, late]), lineage = new Map<string, string[]>(), partial = [...got.filter(([name, h]) => h === undefined || cuts.has(name)).map(([name]) => name), ...(memo ? [] : ["lineage"])]; // late, or cut at its cap
	const hits = reconcile(got.flatMap(([, h]) => h ?? []));
	for (const { record } of memo?.records ?? []) {
		const p = putAway(record, d.now)?.park;
		if (!p || d.includePool || !p.tickets.some(ticket => ticket.toLowerCase() === q.key)) continue;
		hits.push({ kind: 'main', relation: 'waiting', match: 'ticket', state: 'parked', session: p.session, name: p.name, workspace: record.workspace, at: record.ended?.at, evidence: [{ source: 'parked' }] });
	}
	const resend = resendHint(q.ticket, hits, !d.cars || partial.includes("cars") || partial.includes("trainboard"));
	if (!d.includePool) hits.push(...shipHits(s, q.key));
	const answer = ownersOf({ ticket: q.ticket, at: d.now, hits, lineage: (x) => lineage.get(x) ?? (lineage.set(x, lineageOf(s, x, memo ?? { records: [], closeouts: [], heirs: new Map() })), lineage.get(x)!), ...(d.live ? { live: d.live } : {}) });
	return { ...answer, ...(resend ? { resend } : {}), ...(partial.length ? { partial } : {}), ...(d.cars ? {} : { cars: `unknown (${d.carsWhy ?? "sb server not running"})` }), ...(d.live ? {} : { net: `unknown (${d.netWhy ?? "no recent look of the net"}): no main is said live or dead` }) };
}

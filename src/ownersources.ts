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
import { poolsDir } from "./pool/store.ts";
import { parseRecord, recordPath, rolesDir, type RoleRecord } from "./roles.ts";
import { readTickets } from "./ticketindex.ts";
import { trainboardDir } from "./train/board.ts";
import { compareCodes, isCode } from "./train/spec.ts";

// Who owns ticket X now (docs/specs/2026-12-09-owner-lookup.md §1, §6): the sources this computer holds, read on request only, with fs/promises, at most 64 capacity files and 64 train boards, and cut off at 2 s (`partial`).
// The sb server answers with its car book and its latest look of the net (server/ownerops.ts); a session whose server is down reads the files alone and says the cars are unknown (boardowner.ts).

export type Source = "capacity" | "owed" | "closeouts" | "pool" | "trainboard" | "jobs" | "cars";
export const DEADLINE_MS = 2000, FILES = 64;
interface CarFileLike { app: string; coordinator: string; car: { tickets: string[]; head: string }; states: { state: string; at: string; train?: unknown }[] }
/** What the owner lookup reads of the car book (server/carbook.ts `ownerRead`): its forwards, each car life with whether its train holds its head, and the history a start took back. */
export interface CarRead { forwards: readonly { from: string; to: string[]; at: number; slips: readonly { app: string; tickets: string[]; head: string }[] }[]; lives: readonly { project: string; file: CarFileLike; riding: boolean }[]; unconfirmed: readonly { project: string; file: CarFileLike }[] }
export interface OwnerDeps {
	stateDir: string; now: number;
	/** The car book, or why there is none (`cars` in the answer). */
	cars?: CarRead; carsWhy?: string;
	/** The live mains of the net's look; none: nothing is said live or dead (`net` says why). */
	live?: ReadonlyMap<string, Live>; netWhy?: string;
	/** Linked devices this lookup cannot see into (§5). */
	unknown?: { device: string; why: string }[];
	/** The deadline's wait (a test's clock); default a real timer. */
	sleep?(ms: number): Promise<void>;
	/** Replaces a source (tests). */
	sources?: Partial<Record<Source, (key: string) => Promise<Hit[]>>>;
}

const json = async (file: string): Promise<Record<string, unknown> | undefined> => { try { const v = JSON.parse(await readFile(file, "utf8")) as unknown; return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined; } catch { return undefined; } };
const list = async (dir: string, keep: (name: string) => boolean = (n) => n.endsWith(".json")) => { try { return (await readdir(dir)).filter(keep).sort(); } catch { return []; } };
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const todoRelation = (status: unknown): Relation => (status === "in_progress" ? "doing" : status === "completed" ? "done" : "next");
const at = (iso: unknown) => ((t) => (Number.isFinite(t) ? t : undefined))(Date.parse(String(iso)));

/** A main's capacity file: its ticket index (an older file's plan nodes), and its open todos whose subject names the id. The ledger's and the opener's files there are no mains; past 64 mains, the 64 newest, the cut named (review R-F004). */
async function capacity(dir: string, key: string, cut: (source: Source) => void): Promise<Hit[]> {
	const all = await list(dir, (n) => n.endsWith(".json") && !n.startsWith("_") && !/^(?:ledger|workspace-open)-/.test(n) && safeSession(n.slice(0, -5)));
	const names = all.length <= FILES ? all : (cut("capacity"), (await Promise.all(all.map(async (n) => [n, (await stat(join(dir, n)).catch(() => undefined))?.mtimeMs ?? 0] as const))).sort((a, b) => b[1] - a[1]).slice(0, FILES).map(([n]) => n));
	return (await Promise.all(names.map(async (n) => {
		const session = n.slice(0, -5), c = await json(join(dir, n));
		if (!c || c.session !== session || !safeSession(session)) return [];
		const line = (c.line ?? {}) as { who?: unknown; plan?: { nodes?: unknown } }, name = clean(line.who, 40), nodes = arr(line.plan?.nodes), base = { kind: "main" as const, session, ...(name ? { name } : {}) };
		const indexed = Array.isArray(c.tickets) ? readTickets(c.tickets).map((t) => ({ todo: t.todo, status: t.status, id: t.id, since: t.since, owner: t.owner })) : nodes.map((x) => ({ todo: num(x.id), status: x.status, id: x.ticket, since: undefined, owner: str(x.owner) }));
		const hits: Hit[] = indexed.filter((t) => sameTicket(t.id, key)).map((t) => ({ ...base, relation: todoRelation(t.status), match: "ticket", ...(t.since !== undefined ? { at: t.since } : {}), ...(t.owner ? { child: { name: clean(t.owner, 64) } } : {}), evidence: [{ source: "todo", todo: t.todo, status: String(t.status) }] }));
		const had = new Set(hits.map((h) => h.evidence[0]!.todo));
		for (const t of arr(c.todos)) if (!had.has(num(t.id)) && tokenIn(t.subject, key)) hits.push({ ...base, relation: todoRelation(nodes.find((x) => x.id === t.id)?.status), match: "subject", evidence: [{ source: "todo", todo: num(t.id) }] });
		return hits;
	}))).flat();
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
const POOL: Record<string, Relation> = { open: "open", claimed: "claimed", sending: "sent", sent: "sent", done: "done", dropped: "dropped" };
/** The work pool's items whose task carries the ticket (or names it in its subject): open, claimed and by whom, sent to a device and what it said, or ended. */
async function pool(dir: string, key: string): Promise<Hit[]> {
	const keys = await list(dir, (n) => /^[0-9a-f]{16}$/.test(n));
	return (await Promise.all(keys.map(async (k) => (await Promise.all((await list(join(dir, k, "items"))).map(async (n) => {
		const it = await json(join(dir, k, "items", n)), task = (it?.task ?? {}) as { subject?: unknown; metadata?: { ticket?: unknown } }, relation = POOL[String(it?.state)];
		const match = sameTicket(task.metadata?.ticket, key) ? "ticket" : tokenIn(task.subject, key) ? "subject" : undefined;
		if (!it || !relation || !match) return [];
		const claim = it.claim as { by?: unknown; at?: unknown } | undefined, away = it.away as { label?: unknown; at?: unknown; remote?: { state?: unknown; holder?: unknown } } | undefined, from = it.from as { label?: unknown } | undefined;
		const holder = relation === "claimed" && typeof claim?.by === "string" && !claim.by.startsWith("script:") ? claim.by : undefined, when = relation === "claimed" ? num(claim?.at) : relation === "sent" ? num(away?.at) : num((it.posted as { at?: unknown } | undefined)?.at);
		return [{ kind: "pool", relation, match, ...(holder ? { session: holder } : {}), ...(relation === "sent" && away ? { device: clean(away.label, 40) } : {}), item: String(it.id), ...(when !== undefined ? { at: when } : {}),
			evidence: [{ source: "pool", state: String(it.state), ...(typeof claim?.by === "string" && !holder ? { by: clean(claim.by, 40) } : {}), ...(away?.remote ? { remote: clean(away.remote.state, 20), ...(away.remote.holder ? { holder: clean(away.remote.holder, 40) } : {}) } : {}), ...(from ? { from: clean(from.label, 40) } : {}) }] } satisfies Hit];
	}))).flat()))).flat();
}
/** The train boards: the cars a train rides (or dropped), and the integrator's forming trains; the 64 newest boards in departure order, the cut named (review R-F001: boards are kept 30 days). */
async function trainboard(dir: string, key: string, cut: (source: Source) => void): Promise<Hit[]> {
	const out: Hit[] = [], projects = await list(dir, (n) => !n.startsWith("."));
	const all = (await Promise.all(projects.map(async (project) => (await list(join(dir, project), isCode)).map((code) => ({ project, code }))))).flat().sort((a, b) => compareCodes(b.code, a.code));
	if (all.length > FILES) cut("trainboard");
	const read = new Set(all.slice(0, FILES).map((x) => `${x.project}/${x.code}`));
	for (const project of projects) {
		const yard = await json(join(dir, project, "yard.json")), writer = str((yard?.writer as { session?: unknown } | undefined)?.session);
		for (const t of arr(yard?.trains)) for (const c of arr(t.cars)) if (Array.isArray(c.tickets) && c.tickets.some((x) => sameTicket(x, key)))
			out.push({ kind: "integrator", relation: "waiting", match: "ticket", ...(writer ? { session: writer } : {}), train: clean(t.code, 40), app: clean(t.app, 40), head: clean(c.head, 40), state: clean(t.status, 20), ...(at(yard!.updated) !== undefined ? { at: at(yard!.updated)! } : {}), evidence: [{ source: "yard", status: clean(t.status, 20) }] });
		for (const code of await list(join(dir, project), (n) => read.has(`${project}/${n}`))) {
			const b = await json(join(dir, project, code, "board.json")), end = await json(join(dir, project, code, "end.json")), session = str((b?.writer as { session?: unknown } | undefined)?.session);
			if (!b) continue;
			const base = { kind: "train" as const, match: "ticket" as const, ...(session ? { session } : {}), train: clean(b.code, 40), app: clean(b.app, 40) };
			for (const c of arr(b.cars)) if (Array.isArray(c.tickets) && c.tickets.some((x) => sameTicket(x, key)))
				out.push({ ...base, relation: end ? (end.outcome === "landed" ? "landed" : "dropped") : "riding", head: clean(c.head, 40), ...(at(b.updated) !== undefined ? { at: at(b.updated)! } : {}), evidence: [{ source: "trainboard", round: num(b.round), ...(end ? { ended: clean(end.outcome, 20) } : {}) }] });
			for (const r of arr(b.removed)) if (sameTicket(r.ticket, key)) out.push({ ...base, relation: "dropped", ...(str(r.head) ? { head: clean(r.head, 40) } : {}), evidence: [{ source: "trainboard", why: clean(r.why, 120) }] });
		}
	}
	return out;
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
/** The role records, close-outs and heir marks the lineage follows (pool/lineage.ts), read once per request with fs/promises and checked as their sync readers check them (review R-F003, RR-F001). */
async function lineageFiles(s: string): Promise<Required<Memo>> {
	const [roles, outs] = [rolesDir(s), closeoutsDir(s)], text = (file: string) => readFile(file, "utf8").catch(() => "");
	const records = (await Promise.all((await list(roles, KEYED)).map(async (n) => ((path, r) => (r?.file && path === recordPath(s, r.file) ? [{ path, record: r as RoleRecord & { file: string } }] : []))(join(roles, n), parseRecord(await text(join(roles, n))))))).flat();
	const closeouts = (await Promise.all((await list(outs, KEYED)).map(async (n) => ((path, r) => (r?.v === 1 && typeof r.at === "number" && typeof r.main?.session === "string" && typeof r.main.file === "string" && Array.isArray(r.runs) && path === closeoutPath(s, r.main.file) ? [{ path, record: r }] : []))(join(outs, n), (await json(join(outs, n))) as CloseoutRecord | undefined)))).flat();
	const heirs = new Map((await Promise.all((await list(heirsDir(s))).map(async (n) => ((from, to) => (from && typeof to === "string" ? [[from, to] as const] : []))((() => { try { return decodeURIComponent(n.slice(0, -5)); } catch { return ""; } })(), (await json(join(heirsDir(s), n)))?.to)))).flat());
	return { records, closeouts, heirs };
}
const END: Record<string, Relation> = { landed: "landed", returned: "returned", dropped: "dropped" };
/** The car book: each car life of the ticket (its last state, riding when its train holds its head), the history a restart took back, and the forwards no life took up yet. */
export function carHits(c: CarRead, key: string): Hit[] {
	const out: Hit[] = [], lived = new Set<string>();
	const life = (file: CarFileLike, riding: boolean, unconfirmed: boolean) => {
		lived.add(file.car.head);
		const last = file.states.at(-1), received = file.states.find((s) => s.state === "received");
		if (!last || !file.car.tickets.some((t) => sameTicket(t, key))) return;
		const relation = END[last.state] ?? (riding ? "riding" : "waiting"), train = received ? clean(received.train, 40) : undefined;
		out.push({ kind: "car", relation, match: "ticket", session: file.coordinator, ...(train ? { train } : {}), app: file.app, head: file.car.head, state: unconfirmed ? "unconfirmed (restart)" : last.state, ...(at(last.at) !== undefined ? { at: at(last.at)! } : {}), evidence: [{ source: "carbook", state: last.state, ...(train ? { train } : {}), ...(unconfirmed ? { unconfirmed: "restart" } : {}) }] });
	};
	for (const l of c.lives) life(l.file, l.riding, false);
	for (const u of c.unconfirmed) if (!lived.has(u.file.car.head)) life(u.file, false, true);
	for (const f of c.forwards) for (const s of f.slips) if (!lived.has(s.head) && s.tickets.some((t) => sameTicket(t, key)))
		out.push({ kind: "car", relation: "forwarded", match: "ticket", session: f.from, app: s.app, head: s.head, state: "forwarded", at: f.at, evidence: [{ source: "carbook", state: "forwarded", ...(f.to[0] ? { to: f.to[0] } : {}) }] });
	return out;
}

/** The answer for one query: every source started at once, each cut off at the deadline (`partial`), the hits joined by the core. */
export async function lookupOwners(q: { ticket: string; key: string }, d: OwnerDeps): Promise<OwnerAnswer> {
	const s = d.stateDir, cuts = new Set<Source>(), cut = (source: Source) => void cuts.add(source), read: Record<Source, (key: string) => Promise<Hit[]>> = {
		capacity: (k) => capacity(join(s, "capacity"), k, cut), owed: (k) => owed(owedDir(s), k, d.now), closeouts: (k) => closeouts(closeoutsDir(s), k), pool: (k) => pool(poolsDir(s), k),
		trainboard: (k) => trainboard(trainboardDir(s), k, cut), jobs: (k) => jobs(join(s, "jobs", "run"), k), cars: async (k) => (d.cars ? carHits(d.cars, k) : []), ...d.sources,
	};
	const files = lineageFiles(s).catch(() => ({ records: [], closeouts: [], heirs: new Map<string, string>() })), late = (d.sleep ?? ((ms) => new Promise<void>((r) => void setTimeout(r, ms).unref())))(DEADLINE_MS).then(() => undefined);
	const got = await Promise.all((Object.keys(read) as Source[]).map(async (name) => [name, await Promise.race([read[name](q.key).catch((): Hit[] => []), late])] as const));
	const memo = await Promise.race([files, late]), lineage = new Map<string, string[]>(), partial = [...got.filter(([name, h]) => h === undefined || cuts.has(name)).map(([name]) => name), ...(memo ? [] : ["lineage"])]; // late, or cut at its cap
	const answer = ownersOf({ ticket: q.ticket, at: d.now, hits: got.flatMap(([, h]) => h ?? []), lineage: (x) => lineage.get(x) ?? (lineage.set(x, lineageOf(s, x, memo ?? { records: [], closeouts: [], heirs: new Map() })), lineage.get(x)!), ...(d.live ? { live: d.live } : {}) });
	return { ...answer, ...(d.unknown?.length ? { unknown: d.unknown } : {}), ...(partial.length ? { partial } : {}), ...(d.cars ? {} : { cars: `unknown (${d.carsWhy ?? "sb server not running"})` }), ...(d.live ? {} : { net: `unknown (${d.netWhy ?? "no recent look of the net"}): no main is said live or dead` }) };
}

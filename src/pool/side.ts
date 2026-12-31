import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StoreBusy } from "@weihung1017/work-store";
import type { Holder, Local, NewRecord, WorkRecord } from "@weihung1017/work-store/rules";
import type { Claim, Item, ItemState, PoolTask } from "./rule.ts";
import { type Dispatch, describe } from "./dispatch.ts";
import { sourceOf } from "./bound.ts";
import { promotionFields, promotionView } from "./promotion-facts.ts";
import { itemWaits, sharedWaits, waitFields, waitStarts } from './waits.ts';
// The pool item as sb reads it: a record of the work store (docs/specs/2026-12-11-work-store.md §4) and this computer's sidecar (§6, "What stays in sb's sidecar"), `<pool>/side/<uid>.json`. `itemOf` builds the
// `Item` view the pool's modules read, and `splitItem` takes an `Item` they wrote apart again: what the record holds goes to the record, the rest of sb's process facts to the sidecar. The same fact is never kept
// twice: the task's subject, description, anchor, points, priority, cwd and ticket live in `local` and `remote`, the rest of the task in `ext.sb.task`.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** A claim as the sidecar keeps it: who holds it now (`by`, which a hand-on moves while the record's holder stays its claimant) and the process facts. `imported` is the record's `holder.todo`. */
export type SideClaim = Omit<Claim, "imported">;
export interface Side {
	v: 1; claim?: SideClaim; claims?: number; releasedThrough?: number; away?: Item["away"]; from?: Item["from"]; work?: Item["work"]; declines?: Item["declines"]; unplaceable?: Item["unplaceable"]; movedUid?: string; priorityProof?: Item["priorityProof"];
	runs?: number; returns?: number; held?: Item["held"]; device?: Item["device"];
	/** A pushed item its home has not confirmed: kept here whole, since it gets its record only at the confirm (§6). */ pending?: Item;
	/** Taken back at once (`removeItem`): dropped in the store, gone from sb's view. */ removed?: true;
	/** When the holder of a record someone else ended was told: dropped (B2), or closed `done` at its ticket's source by `sync` (docs/specs/2026-12-11-work-store.md §13.3). The sidecar claim goes after the notice, and a busy record is not told twice. */ dropTold?: number;
	/** The push of an item that was dropped before the move into the store (RV-F001): kept as it was, and never taken back. */ awayEnded?: Item["away"];
	/** A dispatched item's process facts (docs/specs/2026-12-11-tower-dispatch.md §8): its offers and what became of them; the rest of `dispatch` is the record's `ext.sb.dispatch`. */ dispatch?: SideDispatch;
}
/** The dispatch facts the sidecar keeps (§8): offers and declines are sidecar facts (work store §1). */
const SIDE_KEYS = ["offers", "past", "opened", "returned", "handed", "withdrawn", "noted"] as const;
export type SideDispatch = Pick<Dispatch, (typeof SIDE_KEYS)[number]>;
const SIDE_ONLY = ["removed", "pending", "awayEnded"] as const;
export const sideFile = (pool: string, id: string) => join(pool, "side", `${id}.json`);
export function readSide(pool: string, id: string): Side | undefined {
	try { const s = JSON.parse(readFileSync(sideFile(pool, id), "utf8")) as Side; return s?.v === 1 ? s : undefined; } catch { return undefined; }
}
export function writeSide(pool: string, id: string, s: Side | undefined): void {
	const file = sideFile(pool, id);
	if (!s || Object.keys(s).every((k) => k === "v")) return void rmSync(file, { force: true });
	mkdirSync(join(pool, "side"), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, `${JSON.stringify(s)}\n`, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
type Owner = { pid: number; token: string };
const ownerOf = (lock: string): Owner | undefined => { try { const o = JSON.parse(readFileSync(join(lock, "owner"), "utf8")); return Number.isSafeInteger(o?.pid) && o.pid > 0 && typeof o.token === "string" ? o : undefined; } catch { return undefined; } };
/** `path` made whole with this call's owner in one rename; false when another folder is there. */
function make(path: string, token: string): boolean {
	const made = `${path}.${token}.new`;
	mkdirSync(made, { mode: 0o700 });
	try { writeFileSync(join(made, "owner"), JSON.stringify({ pid: process.pid, token }), { mode: 0o600 }); renameSync(made, path); return true; } catch { rmSync(made, { recursive: true, force: true }); return false; }
}
/** A folder removed by moving it aside first, so a reader never sees half of it. */
const drop = (path: string, token: string) => { try { renameSync(path, `${path}.${token}.gone`); } catch { return; } rmSync(`${path}.${token}.gone`, { recursive: true, force: true }); };
const exited = (pid: number) => pid !== process.pid && (() => { try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code !== "EPERM"; } })();
/** `<lock>.break`, which one taker at a time holds to break a dead owner's lock; itself taken over from an exited owner only by moving it aside and checking it moved the owner it read (as the package's §5). */
function takeBreak(brk: string, token: string): boolean {
	for (let tries = 0; tries < 3; tries++) {
		if (make(brk, token)) return true;
		const held = ownerOf(brk);
		if (!held) { if (existsSync(brk)) return false; continue; }
		if (!exited(held.pid)) return false;
		const aside = `${brk}.${token}.gone`;
		try { renameSync(brk, aside); } catch { continue; }
		if (ownerOf(aside)?.token === held.token) { rmSync(aside, { recursive: true, force: true }); continue; }
		try { renameSync(aside, brk); } catch { /* a third taker made a new break meanwhile */ }
		return false;
	}
	return false;
}
/**
 * sb's lock on a uid that has no record (`<dir>/<id>.lock`): a pushed item waiting for its home's confirm lives in the sidecar alone, and its record is created under this lock, so two writers never both create
 * it. Made whole in one rename (an older sb's `items/<id>.lock` has the same shape). An owner whose pid exited is broken under `<lock>.break`, and only while the lock still has the owner read (RV2-F003); a live
 * one is retried with no sleep, as the store's record lock is, up to `waitMs`, then busy. Its holders write one file, so a wait is short. Reads no pid's start.
 */
export function sideLock<T>(dir: string, id: string, fn: () => T, waitMs = 0): T {
	const lock = join(dir, `${id}.lock`), brk = `${lock}.break`, token = randomUUID(), until = Date.now() + waitMs;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (;;) {
		if (make(lock, token)) break;
		const held = ownerOf(lock);
		if (!held && !existsSync(lock)) continue;
		if (held && exited(held.pid) && takeBreak(brk, token)) {
			try { if (ownerOf(lock)?.token === held.token && ownerOf(brk)?.token === token) drop(lock, token); } finally { if (ownerOf(brk)?.token === token) drop(brk, token); }
			continue;
		}
		if (Date.now() >= until) throw new StoreBusy(lock, `by process ${held?.pid ?? "unknown"}`);
	}
	try { return fn(); } finally { if (ownerOf(lock)?.token === token) drop(lock, token); }
}
/** The sidecar's own fields of `was`, which no `Item` carries, kept under the facts of `next`. */
export const keepSide = (was: Side | undefined, next: Side): Side => ({ ...Object.fromEntries(SIDE_ONLY.flatMap((k) => (was?.[k] !== undefined ? [[k, was[k]]] : []))), ...next });

const iso = (ms: number) => new Date(ms).toISOString();
/** A time as the record had it when it is the same instant (a ttt-written `…:00Z` stays byte-equal), else ISO. */
const keepIso = (was: unknown, at: number | undefined) => (at === undefined ? undefined : typeof was === "string" && Date.parse(was) === at ? was : iso(at));
const TIERS = ["urgent", "high", "normal", "low"];
const put = <T extends object>(o: T, k: string, v: unknown) => { if (v === undefined) delete (o as Json)[k]; else (o as Json)[k] = v; };
/** Who posted it: sb's own `by` (`sb`), a session, or a ttt user. */
function postedOf(r: WorkRecord): Item["posted"] {
	const b = r.by ?? {}, by = typeof b.sb === "string" ? b.sb : typeof b.session === "string" ? `session:${b.session}` : typeof b.user === "string" ? `user:${b.user}` : "ttt";
	return { by, ...(typeof b.name === "string" ? { name: b.name } : {}), at: Date.parse(r.created) };
}
/** The `Item` of a record and its sidecar, or none for a backlog record (never sb's) or one sb took back. A claimed record whose holder sb cannot act for (a person, a device with no push from here, a session
 * claim the sidecar lost, or a session of another sb state folder: its `ext.sb.home` is not `home`, RV-F005) is `claimed` with `holder` and no `claim`. */
export function itemOf(r: WorkRecord, s: Side | undefined, project: string, home?: string): Item | undefined {
	const l = r.local, side = s ?? { v: 1 };
	if (l.state === "backlog" || side.removed) return undefined;
	const sb = r.ext?.sb ?? {}, queueSince = sb.queueSince ?? sb.available, xt = isObject(sb.task) ? sb.task : {}, ticket = r.remote?.id ?? (typeof sb.ticket === "string" ? sb.ticket : undefined);
	const mapped = { ...(l.priority !== undefined ? { priority: l.priority } : {}), ...(l.cwd !== undefined ? { cwd: l.cwd } : {}), ...(ticket !== undefined ? { ticket } : {}) };
	const metadata = isObject(xt.metadata) || Object.keys(mapped).length ? { ...(isObject(xt.metadata) ? xt.metadata : {}), ...mapped } : undefined;
	const dispatch = isObject(sb.dispatch) ? ({ ...sb.dispatch, ...(side.dispatch ?? {}), offers: side.dispatch?.offers ?? [] } as Dispatch) : undefined;
	const task = { ...xt, subject: l.title } as PoolTask;
	// A dispatched record keeps no body: its description is rebuilt from `dispatch` (§8, RV-F023).
	put(task, "description", dispatch ? describe(dispatch) : (l.body ?? xt.description)); put(task, "anchor", l.check ?? xt.anchor); put(task, "points", l.points ?? xt.points); put(task, "metadata", metadata);
	const h = l.holder, waitSince = sb.waitSince && l.waits ? waitStarts(l.waits, sb.waitSince) : undefined;
	let state: ItemState = l.state as ItemState, claim: Claim | undefined = side.claim ? { ...side.claim, ...(h?.kind === "session" && h.todo ? { imported: side.claim.at } : {}) } : undefined, holder: Holder | undefined;
	if (l.state === "claimed") {
		if (h?.kind === "device" && side.away) state = side.away.acked !== undefined ? "sent" : "sending";
		else if (h?.kind !== "session" || !side.claim || (home !== undefined && sb.home !== home)) (holder = h, claim = undefined);
	}
	const foreign = l.state === "claimed" && home !== undefined && sb.home !== home && !(h?.kind === "device" && side.away);
	const fo = l.for as { session?: string; until?: string; user?: string } | undefined;
	return {
		v: 1, id: r.uid, project, ...promotionView(r), kind: l.every !== undefined ? "standing" : "once", task, ...(r.remote ? { source: sourceOf(r.remote) } : {}), ...(side.movedUid && side.movedUid === task.uid && { movedUid: side.movedUid }), ...(side.priorityProof ? { priorityProof: side.priorityProof } : {}), posted: postedOf(r),
		...(fo?.session !== undefined ? { for: { session: fo.session, until: Date.parse(fo.until ?? "") } } : {}), ...(fo?.user !== undefined ? { forUser: fo.user } : {}),
		...(l.waits && waitFields(l.waits, l.reached)), ...(waitSince && { waitSince }), ...(l.reached && { reached: l.reached }), ...(l.until !== undefined ? { until: Date.parse(l.until) } : {}), ...(l.every !== undefined ? { every: l.every } : {}), ...(l.due !== undefined ? { due: Date.parse(l.due) } : {}),
		state, ...(typeof queueSince === 'number' && Number.isSafeInteger(queueSince) && { queueSince }), ...(claim ? { claim } : {}), ...(holder ? { holder } : {}), ...(foreign ? { foreign: true as const } : {}), ...(side.claims !== undefined ? { claims: side.claims } : {}), ...(side.releasedThrough !== undefined && { releasedThrough: side.releasedThrough }), runs: side.runs ?? 0, ...(isObject(sb.last) ? { last: sb.last as Item["last"] } : {}),
		...(side.returns !== undefined ? { returns: side.returns } : {}), ...(side.held ? { held: side.held } : {}), history: (l.log ?? []).map((e) => ({ ...e, at: Date.parse(e.at) })),
		...(side.device ? { device: side.device } : {}), ...(side.away ? { away: side.away } : {}), ...(side.from ? { from: side.from } : {}), ...(side.work ? { work: side.work } : {}), ...(side.declines ? { declines: side.declines } : {}), ...(side.unplaceable ? { unplaceable: side.unplaceable } : {}), ...(side.dropTold !== undefined ? { dropTold: side.dropTold } : {}), ...(dispatch ? { dispatch } : {}),
	};
}

/** The task's fields the record holds, and the rest for `ext.sb.task` (a field of another type stays in the task). */
function splitTask(t: PoolTask) {
	const { subject, description, anchor, points, metadata, ...rest } = t, out: Json = { ...rest }, m = isObject(metadata) ? { ...metadata } : undefined;
	const body = typeof description === "string" ? description : (put(out, "description", description), undefined);
	const check = typeof anchor === "string" ? anchor : (put(out, "anchor", anchor), undefined);
	const pts = typeof points === "number" && Number.isFinite(points) && points >= 0 ? points : (put(out, "points", points), undefined);
	const priority = m && typeof m.priority === "string" && TIERS.includes(m.priority) ? (m.priority as Local["priority"]) : undefined, cwd = m && typeof m.cwd === "string" ? m.cwd : undefined, ticket = m && typeof m.ticket === "string" ? m.ticket : undefined;
	if (m) { for (const [k, v] of [["priority", priority], ["cwd", cwd], ["ticket", ticket]] as const) if (v !== undefined) delete m[k]; if (Object.keys(m).length || !Object.keys(metadata as Json).length) out.metadata = m; }
	else if (metadata !== undefined) out.metadata = metadata;
	return { title: subject, body, check, points: pts, priority, cwd, ticket, rest: out };
}
const ended = (s: string) => s === "done" || s === "dropped";
const sessionHolder = (base: Holder, imported: boolean): Holder => { const { todo: _t, ...h } = base as Json; return (imported ? { ...h, todo: true } : h) as Holder; };

/** An `Item` taken apart against the record it replaces (none for a new one): the record (its unknown fields, `reached`, `notes`, `cars`, `trains`, `remote` and other `ext` namespaces kept) and the sidecar.
 * `home` stamps `ext.sb.home` on a record sb makes or claims (RV-F005). */
export function splitItem(it: Item, was?: WorkRecord, home?: string): { record: NewRecord & { local: Local }; side: Side } {
	const l0 = was?.local, t = splitTask(it.task), state = it.state === "sending" || it.state === "sent" ? "claimed" : it.state;
	const local = { ...(l0 ?? {}), state, title: t.title } as Local;
	for (const k of ["body", "check", "points", "priority", "cwd"] as const) put(local, k, t[k]);
	if (it.dispatch) { put(local, "body", undefined); delete t.rest.description; (local as Local & { reach?: "offered" }).reach = "offered"; } // offered to named sessions only, never removed (§8; the boss, A1: 「維持現在的範圍」)
	let holder: Holder | undefined;
	if (state === "claimed") {
		if (it.away && (it.state === "sending" || it.state === "sent")) holder = l0?.holder?.kind === "device" && l0.holder.device === it.away.device ? l0.holder : { kind: "device", device: it.away.device, label: it.away.label };
		else if (it.claim) holder = sessionHolder(l0?.state === "claimed" && l0.holder?.kind === "session" ? l0.holder : { kind: "session", session: it.claim.by }, it.claim.imported !== undefined);
		else holder = it.holder ?? l0?.holder;
		if (!holder) throw new Error(`pool item ${it.id} is claimed with no holder`);
	}
	put(local, "holder", holder);
	// Missing means unchanged on an unrelated write. Only an explicit [] clears the record's waits.
	const waits = sharedWaits(it, it.waitsOn ?? l0?.waits ?? itemWaits(it));
	put(local, "waits", waits.length || l0?.waits?.length === 0 ? waits : undefined);
	put(local, "until", keepIso(l0?.until, it.until));
	const f0 = l0?.for as { session?: string; until?: string } | undefined;
	put(local, "for", it.forUser !== undefined ? f0 : it.for ? (f0?.session === it.for.session && Date.parse(f0.until ?? "") === it.for.until ? f0 : { session: it.for.session, until: iso(it.for.until) }) : undefined);
	put(local, "every", it.every); put(local, "due", keepIso(l0?.due, it.due));
	const logs = new Map((l0?.log ?? []).map((e) => [JSON.stringify({ ...e, at: Date.parse(e.at) }), e]));
	put(local, "log", it.history.map((h) => logs.get(JSON.stringify(h)) ?? { ...h, at: iso(h.at) }));
	put(local, "ended", ended(state) ? (l0 && ended(l0.state) && l0.state === state && l0.ended ? l0.ended : iso((it.last?.outcome === state ? it.last.at : undefined) ?? it.history.at(-1)?.at ?? Date.now())) : undefined);
	const { task: _t, ticket: _k, last: _l, dispatch: _d, ...sb0 } = was?.ext?.sb ?? {};
	const dRecord = it.dispatch ? Object.fromEntries(Object.entries(it.dispatch).filter(([k]) => !(SIDE_KEYS as readonly string[]).includes(k))) : undefined;
	const dSide = it.dispatch ? (Object.fromEntries(SIDE_KEYS.flatMap((k) => (it.dispatch![k] !== undefined ? [[k, it.dispatch![k]]] : []))) as SideDispatch) : undefined;
	const sb = { ...sb0, ...promotionFields(it), ...(it.queueSince !== undefined && { queueSince: it.queueSince }), ...(home !== undefined && (!was || (state === "claimed" && l0?.state !== "claimed")) ? { home } : {}), task: t.rest, ...(t.ticket !== undefined && t.ticket !== was?.remote?.id ? { ticket: t.ticket } : {}), ...(it.last ? { last: it.last } : {}), ...(dRecord ? { dispatch: dRecord } : {}) };
	if (it.waitSince || sb0.waitSince) put(sb, 'waitSince', waitStarts(waits, it.waitSince));
	const posted = it.posted.by.startsWith("session:") ? { session: it.posted.by.slice(8) } : { sb: it.posted.by };
	const record = { ...(was ?? { uid: it.id, created: iso(it.posted.at), by: { ...posted, ...(it.posted.name ? { name: it.posted.name } : {}) } }), local, ext: { ...(was?.ext ?? {}), sb } };
	const { imported: _i, ...claim } = it.claim ?? ({} as Claim);
	const side: Side = { v: 1, ...(it.claim ? { claim: claim as SideClaim } : {}), ...(it.claims !== undefined ? { claims: it.claims } : {}), ...(it.releasedThrough !== undefined && { releasedThrough: it.releasedThrough }), ...(it.away ? { away: it.away } : {}), ...(it.from ? { from: it.from } : {}), ...(it.work ? { work: it.work } : {}),
		...(it.declines ? { declines: it.declines } : {}), ...(it.unplaceable ? { unplaceable: it.unplaceable } : {}), ...(it.movedUid && { movedUid: it.movedUid }), ...(it.priorityProof ? { priorityProof: it.priorityProof } : {}), ...(it.runs ? { runs: it.runs } : {}),
		...(it.returns !== undefined ? { returns: it.returns } : {}), ...(it.held ? { held: it.held } : {}), ...(it.device ? { device: it.device } : {}), ...(it.dropTold !== undefined ? { dropTold: it.dropTold } : {}), ...(dSide ? { dispatch: dSide } : {}) };
	return { record: record as NewRecord & { local: Local }, side };
}

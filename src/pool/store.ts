import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { openStore, OwnershipError, projectRoot, StepRefused, StoreBusy, storeDirFor, storeKey, type Store, type WorkRecord } from "@weihung1017/work-store";
import { allowed, changedFields, handOp, isRefusal, type LinkState, phase, step, type TimeEvent } from "@weihung1017/work-store/rules";
import { receivedRefusal, type ReceivedCheck, refuseClaim } from "./target.ts";
import { itemOf, keepSide, readSide, type Side, sideLock, splitItem, writeSide } from "./side.ts";
import type { MainLaunch } from "../host/main-launch.ts";
import { type Dispatched, dispatchLaunch, isDispatched, withGiveBack, withOpened, withRelease } from "./dispatch.ts";
import { claimable, type Claim, type Evidence, type Item, nextDue, offerRound, type PoolTask, withHistory } from "./rule.ts";
import { queueStamp, timeBlocked } from "./timeblock.ts";
import { boundRefusal } from "./bound.ts";
import { backTask, claimMetadata, itemWaits, returnedCopy, taskWaits, waitFields } from './waits.ts';
import { forgetBossNotice } from "./bossreceipts.ts";
import { handovers, successorOf } from '../peertargets.ts';
export { backTask } from './waits.ts';
// The pool's store (docs/specs/2026-12-02-todo-pool.md §2; docs/specs/2026-12-11-work-store.md §5, §6): each item is a record of the work store shared with ttt, keyed by the project's main checkout, and a
// sidecar of this computer's process facts under `<state dir>/pool/<key>/side/`, written inside the record's `transact`, under its lock, before the record. The claim files stay under `moves/`: `todo/move-v1`
// files the claimant imports with `todo {action: "import", path, append: true}`. No pi imports: the server and the CLI write here too.
const LOCK_WAIT_MS = 2000, B32 = "abcdefghijklmnopqrstuvwxyz234567";
/** sb reads every record of its pool, those offered to named sessions only (`local.reach`, work-store 0.2.1) included: who may claim one is the rules' `reach` block, not the read. */
const REACH = { reach: true } as const;
const mint = (prefix: string) => `${prefix}${[...randomBytes(10)].map((b) => B32[b % 32]).join("")}`;
export const newItemId = () => mint("p_"), newUid = () => mint("t_");
const ITEM_ID = /^p_[a-z2-7]{10}$/, KEY = /^[0-9a-f]{16}$/;
export const isItemId = (id: unknown): id is string => typeof id === "string" && ITEM_ID.test(id);
const needId = (id: string) => { if (!isItemId(id)) throw new Error(`not a pool item id: ${String(id).slice(0, 20)}`); };

/** The project of a folder (its main checkout, a submodule's superproject, else its own real path; found from files alone) and its pool key, the first 16 hex of the store key (§3). */
export function poolKey(folder: string): { project: string; key: string } {
	const project = projectRoot(folder).root;
	return { project, key: storeKey(project).slice(0, 16) };
}
export const poolsDir = (stateDir: string) => join(stateDir, "pool");
export const poolDir = (stateDir: string, key: string) => { if (!KEY.test(key)) throw new Error(`not a pool key: ${key.slice(0, 20)}`); return join(poolsDir(stateDir), key); };
export const movesDir = (stateDir: string, key: string) => join(poolDir(stateDir, key), "moves");
export const claimFile = (stateDir: string, key: string, id: string, n: number) => join(movesDir(stateDir, key), `${id}-${n}.json`);

function put(file: string, value: unknown): void {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
/** How long a held lock (the store's record lock, sb's `sideLock`) is retried, spinning with no sleep: a pi session or the CLI waits up to 2 s on a live holder, which writes for milliseconds; the server's look sets 0 and skips a busy item until the next minute (review R2-F004, RV2-F004). */
export const lockWait = { ms: LOCK_WAIT_MS };
interface Pool { store: Store; project: string; folder: string }
const stores = new Map<string, Store>(), dirs = new Map<string, string>();
export const storeDir = (project: string) => dirs.get(project) ?? ((d) => (dirs.set(project, d), d))(storeDirFor(project).dir);
/** The store of a project, opened once per folder and wait (its tombs are cached by mtime). */
export function storeOf(project: string, waitMs = lockWait.ms): Pool["store"] {
	const dir = storeDir(project), at = `${dir}\0${waitMs}`;
	return stores.get(at) ?? ((s) => (stores.set(at, s), s))(openStore(dir, { waitMs }));
}
/** This sb state folder's stamp on the records it makes or claims (`ext.sb.home`, RV-F005): a second state folder of the same account leaves the first one's claims alone. */
const homes = new Map<string, string>(), real = (p: string) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
export const homeOf = (stateDir: string) => homes.get(stateDir) ?? ((h) => (homes.set(stateDir, h), h))(createHash("sha256").update(real(stateDir)).digest("hex").slice(0, 16));
/** Whether the project's store is bound to a remote (store.json's binding, which ttt sets). */
export const storeBound = (project: string) => Boolean(storeOf(poolKey(project).project).info()?.binding);
/** The pool of `key` in the state folder, or none before anything was posted to it. */
function poolAt(stateDir: string, key: string): Pool | undefined {
	const folder = poolDir(stateDir, key);
	const project = poolProject(folder);
	if (project === undefined) return undefined;
	return { store: storeOf(project), project, folder };
}
/** sb's lock on an id with no record yet (side.ts `sideLock`), under the pool's `side/`. */
const noRecordLock = <T,>(p: Pool, id: string, fn: () => T) => sideLock(join(p.folder, "side"), id, fn, lockWait.ms);
/** A busy item, in the pool's words for an agent; the lock's path, host and pid (`detail`) are for the server's log only (RV2-F006). */
export class PoolBusy extends Error {
	readonly detail: string;
	constructor(id: string, detail: string) { super(`pool item ${id} stays locked by another sb or ttt process; try again`); this.name = "PoolBusy"; this.detail = detail; }
}
const busy = (id: string, error: unknown) => (error instanceof StoreBusy ? new PoolBusy(id, error.message) : error);

/** The transition a write makes, checked against the time-block table (§6); a change of no state passes. */
function checkStep(before: WorkRecord, after: WorkRecord, now: number): void {
	const a = before.local.state, b = after.local.state;
	const event: TimeEvent | undefined = a === b ? undefined : b === "done" || b === "dropped" ? "end" : b === "claimed" ? "claim" : a === "claimed" ? "return" : undefined;
	if (!event) return;
	const to = step(phase(before, now), event, { now, until: after.local.until === undefined ? null : Date.parse(after.local.until), bound: Boolean(after.remote) });
	if (isRefusal(to)) throw new Error(`pool item ${before.uid}: ${to.reason}`);
	if (phase(after, now) !== to) throw new Error(`pool item ${before.uid}: ${event} lands on ${phase(after, now)}, not ${to}`);
}
/**
 * The one write of an item: `change` sees what the pool holds under `id` and returns the item to write, or none. A record is changed by `transact` as the `pool` writer; the sidecar is written inside it, after the
 * ownership and transition checks and before the record (§6, Order). With no record, a pushed item its home has not confirmed stays in the sidecar, and anything else is created. `patch` sets sidecar-only facts.
 */
function mutate(stateDir: string, key: string, id: string, change: (was: Item | undefined) => Item | undefined, patch: Partial<Side> = {}): Item | undefined {
	needId(id);
	const p = poolAt(stateDir, key);
	if (!p) return change(undefined) && undefined;
	try {
		for (;;) {
			let out: Item | undefined, seen = false;
			if (p.store.get(id, REACH)) {
				p.store.transact(id, "pool", (r) => {
					seen = true;
					const side = readSide(p.folder, id), next = change(itemOf(r, side, p.project, homeOf(stateDir)));
					if (!next) return undefined;
					const { record, side: s } = splitItem(next, r, homeOf(stateDir)), after = record as WorkRecord, fields = changedFields(r, after), may = allowed("pool", r, after), refused = fields.filter((f) => !may.has(f));
					if (refused.length) throw new OwnershipError("pool", refused);
					checkStep(r, after, next.history.at(-1)?.at ?? Date.now());
					const { pending: _p, ...kept } = keepSide(side, s);
					writeSide(p.folder, id, { ...kept, ...patch });
					out = next;
					return fields.length ? after : undefined;
				});
				if (seen) return out;
			}
			// No record: sb's own lock on the id, so a pushed item's sidecar and the record's creation never race; the sidecar is written by create's `before`, under the new record's lock (§6, Order).
			const made = noRecordLock(p, id, () => {
				if (p.store.get(id, REACH)) return "again" as const;
				if (p.store.get(id, { archived: true, reach: true })) throw new Error(`pool item ${id} ended here before and its record is archived; it is not taken again`);
				const side = readSide(p.folder, id), next = change(side && !side.removed ? side.pending : undefined);
				if (!next) return undefined;
				if (next.from && next.from.confirmed === undefined) return (writeSide(p.folder, id, { ...(side ?? { v: 1 }), pending: next, ...patch }), next);
				const { record, side: s } = splitItem(next.from ? next : { ...next, ...workOf(stateDir, posterOf(next), next.posted.at) }, undefined, homeOf(stateDir)), { pending: _p, removed: _r, ...was } = side ?? { v: 1 as const };
				if (!p.store.info()) p.store.init({ root: p.project });
				p.store.create("pool", record, { before: () => writeSide(p.folder, id, { ...keepSide(was as Side, s), ...patch }) });
				return next;
			});
			if (made !== "again") return made;
		}
	} catch (error) { throw busy(id, error); }
}

/** One item as the pool holds it: its record and sidecar, or a pushed item still waiting for its home's confirm; none when it fails the record's check. */
export function readItem(stateDir: string, key: string, id: string): Item | undefined {
	if (!isItemId(id)) return undefined;
	const p = poolAt(stateDir, key);
	if (!p) return undefined;
	const r = p.store.get(id, REACH), side = readSide(p.folder, id);
	return r ? itemOf(r, side, p.project, homeOf(stateDir)) : side && !side.removed ? side.pending : undefined;
}
/** An item written as it is (a received item refused at its claim). */
export const writeItem = (stateDir: string, key: string, it: Item) => void mutate(stateDir, key, it.id, () => it);
/** Every item of one pool: its records, and the pushed items here not yet confirmed. */
export function readItems(stateDir: string, key: string): Item[] {
	const p = poolAt(stateDir, key);
	if (!p) return [];
	return itemsFrom(stateDir, p.project, p.store.list(REACH).records, id => readSide(p.folder, id), () => sideIds(p.folder));
}
export function sideIds(folder: string): string[] {
	try { return readdirSync(join(folder, "side")).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5)); } catch { return []; }
}
/** Same projection for a one-off read and a watch's file-by-file refresh. Records precede pending pushes. */
export function itemsFrom(stateDir: string, project: string, records: WorkRecord[], side: (id: string) => Side | undefined, pending: () => string[]): Item[] {
	const seen = new Set(records.map(r => r.uid));
	const out = records.flatMap(r => ((it) => it ? [it] : [])(itemOf(r, side(r.uid), project, homeOf(stateDir))));
	for (const id of pending()) if (!seen.has(id)) { const s = side(id); if (s?.pending && !s.removed) out.push(s.pending); }
	return out;
}
/** How the store answers a link (`item:`, `ticket:`): `linkStates`, over its records (offered ones included), the tombs of the swept ones, and `ticket:` only from a record bound to it (§5, §7; RV-F002, RV-F010). One pool's, or every pool's. */
export function poolLinks(stateDir: string, key?: string): (token: string) => LinkState | undefined {
	const each = (key ? [key] : readPools(stateDir).map((x) => x.key)).flatMap((k) => ((p) => (p ? [p.store.linkStates()] : []))(poolAt(stateDir, k)));
	return (token) => { for (const f of each) { const got = f(token); if (got !== undefined) return got; } return undefined; };
}

/** Whether item `id` ended in the project's pool here and was swept to the archive (RV-F009). */
export const archivedHere = (project: string, id: string) => isItemId(id) && !storeOf(poolKey(project).project).get(id, REACH) && Boolean(storeOf(poolKey(project).project).get(id, { archived: true, reach: true }));
export function poolKeys(stateDir: string): string[] {
	try { return readdirSync(poolsDir(stateDir)).filter(n => KEY.test(n)); } catch { return []; }
}
export function poolProject(folder: string): string | undefined {
	try { const p = JSON.parse(readFileSync(join(folder, "project.json"), "utf8")); return typeof p?.project === "string" ? p.project : undefined; } catch { return undefined; }
}
/** Every pool of the state folder: its key and project. */
export function readPools(stateDir: string): { key: string; project: string }[] {
	return poolKeys(stateDir).flatMap(key => {
		const project = poolProject(poolDir(stateDir, key));
		return project === undefined ? [] : [{ key, project }];
	});
}
/** The marker an older sb trips on: a regular file where it made its `items/` folder, so its write fails loudly instead of landing where nobody reads (§8). */
export const ITEMS_MARKER = "items";
export const markerText = (what: string) => `${JSON.stringify({ v: 1, store: "@weihung1017/work-store", note: `This pool's items live in the work store (${what}); an older sb that writes here fails until its /reload.` })}\n`;
/** A pool's folder, its project named, and the marker in place of `items/` (an `items/` still there waits for the server's migration). */
export function openPool(stateDir: string, project: string): string {
	const { project: at, key } = poolKey(project);
	put(join(poolDir(stateDir, key), "project.json"), { project: at, key });
	const items = join(poolDir(stateDir, key), ITEMS_MARKER);
	if (!existsSync(items)) try { writeFileSync(items, markerText("a pool made by this sb"), { mode: 0o600, flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; } // another post made it first
	return key;
}

export interface PostInput { waitsOn?: string[]; until?:number; movedUid?: string; /** Why it came to the pool. */ why?: string; priorityProof?: Item["priorityProof"]; project: string; task: PoolTask; by: string; name?: string; now: number; kind?: Item["kind"]; every?: number; for?: { session: string; until: number }; after?: string[]; device?: Item["device"] }
/** A new item, open, with a uid minted when its task has none; a standing one is due at once. */
export function postItem(stateDir: string, o: PostInput): Item {
	const it = preparePost(o, newItemId());
	mutate(stateDir, openPool(stateDir, it.project), it.id, () => it); return it;
}
export function preparePost(o: PostInput, id: string): Item {
	const project = poolKey(o.project).project, kind = o.every !== undefined ? "standing" : (o.kind ?? "once");
	const carried = taskWaits(o.task), until = Math.max(o.until ?? -Infinity, carried.until ?? -Infinity);
	const waits = [...new Set([...(carried.waitsOn ?? []), ...(o.waitsOn ?? []), ...(o.after ?? []).map(a => `item:${a}`)])];
	return { v: 1, id, project, kind, ...(o.movedUid && { movedUid: o.movedUid }), ...(timeBlocked(until, o.now) && { until }), ...(o.priorityProof ? { priorityProof: o.priorityProof } : {}), task: { ...carried.task, uid: o.task.uid ?? newUid() }, posted: { by: o.by, ...(o.name ? { name: o.name } : {}), at: o.now }, ...(o.for ? { for: o.for } : {}), ...(waits.length && waitFields(waits)), ...(kind === "standing" ? { every: o.every!, due: o.now } : {}), ...(o.device ? { device: o.device } : {}), state: "open", runs: 0, history: [{ at: o.now, what: "posted", by: o.by, ...(o.why && { why: o.why.slice(0, 200) }) }] };
}
/** A move or dispatch (docs/specs/2026-12-11-tower-dispatch.md §3) written under its own id only where none is (D2): the item that stands, and whether this call made it. A direct try, a run's forward and a retry name one item. */
export function postItemOnce(stateDir: string, it: Item): { item: Item; created: boolean } {
	let was: Item | undefined;
	const made = putItem(stateDir, it.project, it.id, (x) => ((was = x), x ? undefined : it));
	return made ? { item: made, created: true } : { item: was!, created: false };
}
/** An item written as it is into its project's pool (one a teammate pushed here, Phase C); `fn` sees what the pool holds under that id first and returns the item to write, or none. */
export function putItem(stateDir: string, project: string, id: string, fn: (was: Item | undefined) => Item | undefined): Item | undefined {
	return mutate(stateDir, openPool(stateDir, project), id, fn);
}
/** A priority mark belongs to one pool item. Bind it to the current recipient, claim number and claim uid (which may differ from the posted uid). */
export function claimSource(state: string, file: string, recipient: string): PoolTask[] {
	const key = basename(dirname(dirname(file))), match = /^(p_[a-z2-7]{10})-([1-9]\d*)\.json$/.exec(basename(file));
	if (!KEY.test(key) || !match) return [];
	const id = match[1]!, n = Number(match[2]);
	if (file !== claimFile(state, key, id, n)) return [];
	const it = readItem(state, key, id), claim = it?.claim;
	if (it?.state !== "claimed" || !claim?.uid || claim.by !== recipient || claim.n !== n || !(it.priorityProof === "boss-turn" || it.priorityProof === "ticket" || it.priorityProof === "ledger")) return [];
	return [{ ...it.task, uid: claim.uid }];
}
export const holderName = (it: Item) => it.claim?.by ?? (it.holder ? (it.holder.kind === "session" ? it.holder.session : it.holder.kind === "user" ? `user ${it.holder.user}` : `device ${it.holder.label}`) : "another");
import {draining} from '../boxstart.ts';
import { itemStop } from '../rules/gate.ts';
import type { Origin } from "../work/piece.ts";
import { type HeldBy, servedBy, settleWork } from "../work/settled.ts";
import { posterOf, takeItem } from "../work/ways.ts";
export interface ClaimInput { give?:string; checkReceived?: ReceivedCheck; by: string; now: number; /** A main opened for this claim: held until then (review F007). */ opening?: number; launch?: MainLaunch; /** The uids the claimant's list holds: one of them gets a fresh uid. */ uids?: ReadonlySet<string>; pid?: number; lease?: number; /** The claimant's lineage head, for a directed item. */ who?: string }
/** The claim (§4, "The call"): under the item's lock it must be claimable; the claim file is written first, then the sidecar, then the record `claimed`. */
export function claimItem(stateDir: string, key: string, id: string, o: ClaimInput): { item: Item; file: string; n: number } | { refusal: string } {
	const blocked=draining(stateDir,o.now);if(blocked)return {refusal:blocked};
	let refusal = `no pool item ${id}`, file = "", n = 0;
	const next = mutate(stateDir, key, id, (it) => {
		if (!it) return undefined;
		if (it.state === "claimed") return void (refusal = `pool item ${id} is claimed by ${holderName(it)} (claim ${it.claim?.n ?? "?"}). Leave it to that holder: sb offers it again if it comes back`);
		if(it.from?.give && it.from.pushId!==o.give)return void(refusal='a give is reserved for its report');
		if (it.source) return void (refusal = boundRefusal({ ...it, source: it.source })); // a ticket is claimed at its source first, through pi-team-work (docs/specs/2026-12-11-work-store.md §13.2)
		if (it.dispatch?.authors?.length) {
			const map = handovers(stateDir), head = (s: string) => successorOf(s, map, '');
			if (it.dispatch.authors.some(a => head(a) === head(o.by) || o.who && head(a) === head(o.who))) return void (refusal = 'A car author or successor cannot accept this landing');
		}
		if (!claimable(it, readItems(stateDir, key), o.now, o.who ?? o.by, poolLinks(stateDir, key), o.opening !== undefined)) return void (refusal = `pool item ${id} is not claimable now (${it.state !== "open" ? it.state : it.dispatch ? (it.dispatch.withdrawn ? "withdrawn by its requester" : it.dispatch.held ? "held for the boss" : "a tower's dispatched item: only the main it was offered to, or a main the tower opens, claims it") : timeBlocked(it.until,o.now) ? `blocked until ${new Date(it.until!).toISOString()}` : it.kind === "standing" && (it.due ?? 0) > o.now ? "not due yet" : it.forUser !== undefined ? `assigned to ${it.forUser}` : it.for && o.now < it.for.until ? `directed at ${it.for.session.slice(0, 8)}` : "its waits are not done"})`);
		let rejected: Item | undefined;
		const why = refuseClaim(stateDir, it, o.now, o.checkReceived ?? receivedRefusal, (x) => (rejected = x));
		if (why) return ((refusal = why), rejected);
		const ruled = o.give ? undefined : itemStop(stateDir, it, o.now, o.by, true); // the boss's rules (src/rules/gate.ts); a teammate's give keeps its own path
		if (ruled) return void (refusal = ruled);
		const required = o.opening !== undefined && it.dispatch ? dispatchLaunch(it.dispatch) : undefined;
		if (required && (o.launch?.model !== required.model || o.launch?.thinking !== required.thinking)) return void (refusal = `Open this main with model ${JSON.stringify(required.model)} and ${required.thinking ?? "no fixed"} thinking as requested`);
		n = (it.claims ?? it.claim?.n ?? 0) + 1;
		const uid = it.kind === "standing" || (it.task.uid && o.uids?.has(it.task.uid)) || !it.task.uid ? newUid() : it.task.uid;
		file = claimFile(stateDir, key, id, n);
		put(file, { kind: "todo/move-v1", moveId: randomUUID(), from: `pool:${key}`, to: o.by, tasks: [{ ...it.task, uid, id: 1, status: "pending", metadata: { ...claimMetadata(it), pool: { key, item: id, claim: n } } }] });
		const claim: Claim = { n, by: o.by, at: o.now, uid, inherited: itemWaits(it), ...(o.pid !== undefined ? { pid: o.pid } : {}), ...(o.lease !== undefined ? { lease: o.lease } : {}), ...(o.opening !== undefined ? { opening: o.opening } : {}) };
		return { ...(o.opening !== undefined && isDispatched(it) ? withOpened(it, o.by, o.now, required?.thinkingBias ? { ...o.launch, thinkingBias: required.thinkingBias } : o.launch) : it), ...queueStamp(it, o.now), state: "claimed", claim, claims: n, history: withHistory(it, { at: o.now, what: "claimed", n, by: o.by }) };
	});
	if (next?.state !== "claimed" || !file) return { refusal };
	takeItem(stateDir, next, o); // who sent the work, on an unattended machine (work/ways.ts); it never fails a claim
	return { item: next, file, n };
}
/** Under the item lock, only for the given claim number if supplied. */
export function updateItem(stateDir: string, key: string, id: string, n: number | undefined, change: (it: Item) => Item | undefined, patch?: Partial<Side>): Item | undefined {
	return mutate(stateDir, key, id, (it) => (!it || (n !== undefined && (it.state !== "claimed" || it.claim?.n !== n)) ? undefined : change(it)), patch);
}
// Hand claim n to a closing main's successor: transactSteps moves the record holder (row 22) then its sidecar under one lock.
// Nothing changes if the claim number or state folder differs or the successor already holds it.
export function handItem(stateDir: string, key: string, id: string, n: number, to: string, now: number, from?: string): Item | undefined {
	const p = poolAt(stateDir, key), mine = (r: WorkRecord) => ((it) => (it?.state === "claimed" && it.claim?.n === n && it.claim.by !== to && (!from || it.claim.by === from) && r.local.holder?.kind === "session" ? it : undefined))(p && itemOf(r, readSide(p.folder, id), p.project, homeOf(stateDir)));
	const was = p && isItemId(id) ? p.store.get(id, REACH) : undefined;
	if (!p || !was || !mine(was)) return undefined;
	let out: Item | undefined;
	try {
		p.store.transactSteps(id, "pool", [
			(r) => (mine(r) && r.local.holder?.kind === "session" ? handOp(r, { ...r.local.holder, session: to }, now) : { refused: true as const, code: "holder" as const, reason: `claim ${n} changed meanwhile` }),
			(r) => {
				const side = readSide(p.folder, id)!;
				writeSide(p.folder, id, { ...side, claim: { ...side.claim!, by: to } });
				out = itemOf(r, readSide(p.folder, id), p.project, homeOf(stateDir));
				// A factory exit also hands over claims with no ledger row yet. Keep the move id and the original task so a retry uses the same receipt.
				if ((from || out?.from?.give) && out?.claim && out.claim.imported === undefined) {
					const file = claimFile(stateDir, key, id, n), move = JSON.parse(readFileSync(file, "utf8"));
					if (move?.kind !== "todo/move-v1" || move.from !== `pool:${key}` || move.tasks?.[0]?.uid !== out.claim.uid) throw new Error(`Invalid pool claim file ${file}`);
					put(file, { ...move, to });
				}
				return r;
			},
		]);
	} catch (error) { if (error instanceof StepRefused) return undefined; throw busy(id, error); }
	return out;
}
/** A claim given back (`pool return`, the lease, a delete of the holder's copy): open again with the latest copy; a standing item due as `nextDue` says. `drop` drops it instead. */
export function returnItem(stateDir: string, key: string, id: string, o: { /** Place this give-back under the same claim lock, or throw to leave the claim intact. */ place?: (next: Dispatched, holder: string) => Dispatched; returner?: string; /** Pool items it waits for from now on. */ after?: readonly string[]; n: number; now: number; why: string; copy?: Record<string, unknown>; closeout?: true; drop?: boolean; due?: { due: number; returns: number; held?: true }; /** A return for "not imported": none when the import landed meanwhile (review F019). */ unlessImported?: true; emptyPane?: string; /** Not the work's failure (no room on the device): a standing item's returns are not counted (review R2-F005). */ uncounted?: true; /** Not a holder's give-back (no room on the device, an opener that never joined): a dispatched item keeps its round (TD-F007). */ release?: true }): Item | undefined {
	return updateItem(stateDir, key, id, o.n, (it) => {
		if (o.place && (!it.dispatch || o.drop || o.release || !it.claim)) return undefined;
		if (o.unlessImported && it.claim?.imported !== undefined) return undefined;
		if (o.emptyPane !== undefined && (it.claim?.corePane !== o.emptyPane || it.claim.opening === undefined || o.now < it.claim.opening)) return undefined;
		// Keep the claim fenced until the give tick tells its home. A return is not another offer.
		if(it.from?.give)return it.from.ending||it.from.finished||it.from.observed?.copy==='completed'?undefined:{...it,from:{...it.from,ending:o.why,recipient:it.claim?.by}};
		const ticket = it.task.metadata?.ticket;
		if (!o.drop) it = { ...it, ...queueStamp(it, o.now) };
		// A failed opening cannot have sent a car. A later failure must not erase an earlier real claim.
		if ((o.release || o.uncounted) && o.n === (it.releasedThrough ?? 0) + 1) it = { ...it, releasedThrough: o.n };
		if (o.copy && !o.drop) it = returnedCopy(it, o.copy);
		if (o.after?.length) it = { ...it, ...waitFields([...new Set([...itemWaits(it), ...o.after.map((a) => `item:${a}`)])], it.reached) };
		if (!o.drop && it.kind === "once" && (o.closeout || it.claim?.imported !== undefined)) it = { ...it, promotion: { ...it.promotion, returned: true } };
		if (it.dispatch && !o.drop) { // a give-back of a dispatched item (M8): round + 1, or held for the boss after round 3; the holder's copy kept apart (RV-F004)
			const { claim: _c, priorityProof: _p, ...r } = o.release ? withRelease(it as Dispatched, o.now, o.why.slice(0, 200)) : withGiveBack(it as Dispatched, o.now, o.why.slice(0, 200), typeof o.copy?.description === "string" ? o.copy.description : undefined, o.returner);
			const next: Dispatched = { ...r, state: "open", last: { at: o.now, outcome: "returned", by: it.claim?.by }, history: withHistory(it, { at: o.now, what: "returned", n: o.n, by: it.claim?.by, why: o.why.slice(0, 200) }) };
			return o.place ? o.place(next, it.claim!.by) : next;
		}
		const { claim: _c, priorityProof, ...rest } = it, task = o.drop ? backTask(it, o.copy) : it.task, due = o.due ?? (it.kind === "standing" && !o.drop && !o.uncounted ? nextDue(it, o.now, "returned") : undefined); // every return path counts a standing item's returns (review F014)
		return { ...rest, ...(priorityProof && task.metadata?.priority === "urgent" && task.metadata.ticket === ticket ? { priorityProof } : {}), task, state: o.drop ? "dropped" : "open", ...(due ? { due: due.due, returns: due.returns, ...(due.held ? { held: { at: o.now } } : {}) } : {}), last: { at: o.now, outcome: o.drop ? "dropped" : "returned", by: it.claim?.by }, history: withHistory(it, { at: o.now, what: o.drop ? "dropped" : "returned", n: o.n, by: it.claim?.by, why: o.why.slice(0, 200) }) };
	});
}
/** A session-held record whose sidecar claim is gone (a hand-edited or partly restored folder): an expired lease, so it goes back to the pool (§6, Order). */
export const returnUnheld = (stateDir: string, key: string, id: string, now: number, why: string) => updateItem(stateDir, key, id, undefined, (it) => {
	if (it.from?.give || it.state !== "claimed" || it.claim || it.foreign || it.holder?.kind !== "session") return undefined;
	const { holder: _h, ...rest } = it, by = it.holder.session;
	return { ...rest, state: "open", last: { at: now, outcome: "returned", by }, history: withHistory(it, { at: now, what: "returned", by, why }) };
});
const dropMoves = (stateDir: string, key: string, id: string) => { try { for (const f of readdirSync(movesDir(stateDir, key))) if (f.startsWith(`${id}-`)) rmSync(join(movesDir(stateDir, key), f), { force: true }); } catch { /* no moves */ } };
/** An item and its claim files gone at once: a `pool run` the device had no room for (review F002). The store keeps no delete, so its record is dropped and leaves sb's view. */
export function removeItem(stateDir: string, key: string, id: string): void {
	const p = poolAt(stateDir, key);
	if (p && !p.store.get(id, REACH)) noRecordLock(p, id, () => p.store.get(id, REACH) || writeSide(p.folder, id, undefined));
	else updateItem(stateDir, key, id, undefined, (it) => (({ claim: _c, ...rest }) => (it.state === "done" || it.state === "dropped" ? rest : { ...rest, state: "dropped" as const, history: withHistory(it, { at: Date.now(), what: "removed" }) }))(it), { removed: true });
	dropMoves(stateDir, key, id);
}
const PURGE_MS = 7 * 24 * 3600_000;
/** The sweep (§5): every pool's `done` and `dropped` records past 7 days leave the store's live folder, each with its sidecar and claim files; so do pushed items that ended here before their confirm. */
export function purgeItems(stateDir: string, now: number): void {
	for (const { key } of readPools(stateDir)) {
		const p = poolAt(stateDir, key);
		if (!p) continue;
		let gone: string[] = [];
		try { const s = p.store.sweep(now); gone = [...s.archived, ...s.removed]; } catch (error) { if (!(error instanceof StoreBusy)) throw error; }
		for (const it of readItems(stateDir, key)) if (it.from?.confirmed === undefined && it.from && (it.state === "done" || it.state === "dropped") && now - (it.history.at(-1)?.at ?? 0) >= PURGE_MS) gone.push(it.id);
		for (const id of gone) (writeSide(p.folder, id, undefined), dropMoves(stateDir, key, id), isItemId(id) && forgetBossNotice(p.folder, id));
	}
}
/** The car acceptance belongs to a different session; its final observation must travel with the item. */
export function missingAcceptance(item: Item, evidence: unknown): string | undefined {
	if (!item.dispatch?.authors?.length) return;
	const entries: unknown[] = Array.isArray(evidence) ? evidence : [];
	const passing = (e: unknown) => e && typeof e === 'object' && 'result' in e && e.result === 'pass' && 'command' in e && typeof e.command === 'string' ? e.command.trim() : '';
	const verdicts = new Map<string, boolean>();
	for (const e of entries) {
		if (!e || typeof e !== 'object' || !('command' in e) || typeof e.command !== 'string') continue;
		for (const name of e.command.toLowerCase().split(/[^a-z0-9_.-]+/)) {
			if (!name) continue;
			// Names are ASCII. Recognise a host label and words beside CJK text, not substrings like stage in backstage.
			for (const key of [name, name.replace(/\.$/, ''), ...name.split('.')]) verdicts.set(key, !!passing(e));
		}
	}
	const missing = item.dispatch.targets?.filter(t => !verdicts.get(t.toLowerCase()));
	if (missing?.length) return `Add passing acceptance evidence for: ${missing.join(', ')}`;
	if (!passing(entries.at(-1))) return 'Add passing evidence for the landing, or return the item with your observations.';
}

/** The claim's task completed (§4, "Done"): `done`, or for a standing item open again at its next due; `last` names who and the newest passing sha. Nothing when the claim is no longer `n`. */
export function finishItem(stateDir: string, key: string, id: string, o: { n: number; now: number; sha?: string; /** The holder's words for an end past its todo's own gate (done.ts). */ why?: string; /** The holder's evidence, kept on the item (a pushed item's done carries it home). */ evidence?: unknown }): Item | undefined {
	return updateItem(stateDir, key, id, o.n, (x) => {
		if(x.from?.give)return;
		if (missingAcceptance(x, o.evidence)) return;
		const it = Array.isArray(o.evidence) && o.evidence.length ? { ...x, task: { ...x.task, evidence: o.evidence as Evidence[] } } : x;
		const { claim: _c, ...rest } = it, last = { at: o.now, outcome: "done" as const, by: it.claim?.by, ...(o.sha ? { sha: o.sha } : {}) };
		const line = withHistory(it, { at: o.now, what: "done", n: o.n, by: it.claim?.by, ...(o.why ? { why: o.why } : {}) });
		return it.kind === "standing" ? { ...rest, state: "open", due: o.now + (it.every ?? 0), returns: 0, runs: it.runs + 1, last, history: line } : { ...rest, state: "done", runs: it.runs + 1, last, history: line };
	});
}
/** A script's claim of the item it just posted (`pool run`, a link job's runner): the claim, the item's key and the claim's uid, or the refusal. */
export function scriptClaim(stateDir: string, it: Item, o: { by: string; now: number; pid: number; lease: number }): { item: Item; n: number; key: string; uid?: string } | { refusal: string } {
	const key = poolKey(it.project).key, got = claimItem(stateDir, key, it.id, o);
	return "refusal" in got ? got : { item: got.item, n: got.n, key, ...(got.item.claim?.uid ? { uid: got.item.claim.uid } : {}) };
}
/** A tower's mark that no main of the item's project can take it (§4, "When nobody claims"): the sb server tells the head tower once at its next look. The caller checks it is a tower of the project. */
export function markUnplaceable(stateDir: string, key: string, id: string, o: { by: string; why: string; now: number }): string | undefined {
	const why = o.why.trim().slice(0, 300);
	if (!why) return "unplaceable needs why: what you tried and why no main here can take it";
	let refusal: string | undefined;
	updateItem(stateDir, key, id, undefined, (x) => {
		if (x.state !== "open") return void (refusal = `pool item ${id} is ${x.state}, not waiting for a main`);
		if (x.unplaceable && x.unplaceable.round === offerRound(x)) return void (refusal = `pool item ${id} was marked unplaceable already; the head tower is told once`);
		return { ...x, unplaceable: { at: o.now, by: o.by, why, round: offerRound(x) }, history: withHistory(x, { at: o.now, what: "unplaceable", by: o.by, why }) };
	});
	return refusal;
}
/** The pool that holds item `id`, searched over every pool of the state folder. */
export function findItem(stateDir: string, id: string): { key: string; item: Item } | undefined {
	for (const { key } of readPools(stateDir)) { const item = readItem(stateDir, key, id); if (item) return { key, item }; }
	return undefined;
}
/** The `work` of what `id` posts now (work/settled.ts). */
export const workOf = (stateDir: string, id: string, now: number): { work?: Origin } => { const work = servedBy(stateDir, id, now, itemsOf(stateDir)); return work ? { work } : {}; };
/** Before `id` hands its work on: what it has finished is marked so (work/settled.ts). */
export const settleFor = (stateDir: string, id: string, now: number) => void settleWork(stateDir, id, now, itemsOf(stateDir));
const itemsOf = (stateDir: string): HeldBy => ({ item: (x) => findItem(stateDir, x)?.item });
/** `pool.enabled` of `<state dir>/config.json`: false turns the pool off (§8, Removability); anything else, or no file, leaves it on. Read at each call. */
export function poolEnabled(stateDir: string): boolean {
	try { return (JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8")) as { pool?: { enabled?: unknown } }).pool?.enabled !== false; } catch { return true; }
}
/** `pool.noTickets` of `<state dir>/config.json`: the projects (their folders) where sb opens no tracker ticket for a pool item by itself; `/boss pool promote` still does. */
export function ticketsOff(stateDir: string, project: string): boolean {
	try { const off = (JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8")) as { pool?: { noTickets?: unknown } }).pool?.noTickets; return Array.isArray(off) && off.includes(project); } catch { return false; }
}
/** Every pool item of the device for its capacity row, or none while the pool is off. */
export const devicePool = (stateDir: string): Item[] | undefined => (poolEnabled(stateDir) ? readPools(stateDir).flatMap((p) => readItems(stateDir, p.key)) : undefined);

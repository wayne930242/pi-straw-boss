import {draining} from '../boxstart.ts';
import { finishOf } from './give.ts';
import type { Kit } from "../state.ts";
import { snapshotOfBranch } from "../todo.ts";
import { CHANGED_EVENT, GUARD_EVENT, type LedgerChange, READY_EVENT } from "../todoledger.ts";
import { ridingLinks } from "../todo/handed.ts";
import { holdsFor } from "./lineage.ts";
import { type Item, nextDue, staleText } from "./rule.ts";
import { finishItem, handItem, missingAcceptance, readItem, returnItem, updateItem } from "./store.ts";
import { mirrorCopy } from './waitstore.ts';
import { poolMark, type PoolMark } from './waits.ts';
import { changedWaitRefusal, moveWaitRefusal } from './waitguard.ts';
export { poolMark, type PoolMark };

// Only the holder or its lineage head changes a claim. Deletion returns it; a fork hands it on (§4).

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const shaOf = (t: Json) => (Array.isArray(t.evidence) ? t.evidence : []).filter((e: Json) => isObject(e) && e.result === "pass" && typeof e.sha === "string").map((e: Json) => e.sha as string).at(-1);

/** Whether the copy of claim `m` may change in `session`: the claim is current and held by it or its lineage, or the claim ended done by it. */
export function current(stateDir: string, it: Item | undefined, m: PoolMark, session: string): boolean {
	if (!it) return true; // purged: nothing to fence
	if (it.state === "claimed" && it.claim?.n === m.claim) return holdsFor(stateDir, it.claim.by, session);
	return (it.claims ?? 0) === m.claim && it.last?.outcome === "done" && it.last.by !== undefined && holdsFor(stateDir, it.last.by, session);
}
const holder = (it: Item) => it.claim?.by.slice(0, 8);
/** The item whose claim the copy `t` is, while `session` holds it. */
function heldBy(stateDir: string, t: unknown, session: string): { m: PoolMark; it: Item } | undefined {
	const m = poolMark(t), it = m && readItem(stateDir, m.key, m.item);
	return m && it?.state === "claimed" && it.claim?.n === m.claim && holdsFor(stateDir, it.claim.by, session) ? { m, it } : undefined;
}
/** The claim says which cars its work rides in, as its copy does. */
function noteCars(stateDir: string, { m, it }: { m: PoolMark; it: Item }, cars: string[]): void {
	if (JSON.stringify(it.claim!.cars ?? []) === JSON.stringify(cars)) return;
	updateItem(stateDir, m.key, m.item, m.claim, (x) => (({ cars: _c, ...claim }) => ({ ...x, ...(x.from?.give&&{from:{...x.from,observed:{copy:cars.length?'linked':'open',car:cars.length?'flying':'none'},carHeld:undefined,carBack:undefined}}), claim: { ...claim, ...(cars.length ? { cars } : {}) } }))(x.claim!));
}
/** A closing session's last word on its claims: its list goes with it, and a write that was busy at the hand-over is made now. Throws when one still cannot be written. */
export function keepCars(stateDir: string, session: string, branch: readonly unknown[]): void {
	const tasks = (snapshotOfBranch(branch) as { tasks?: unknown } | undefined)?.tasks;
	for (const t of Array.isArray(tasks) ? tasks : []) {
		const cars = ridingLinks(t), held = cars.length ? heldBy(stateDir, t, session) : undefined;
		if (held) noteCars(stateDir, held, cars);
	}
}

export function registerPoolFence(kit: Kit, poster: () => string | undefined = () => undefined): void {
	const { pi, cfg, guiDir, me } = kit;
	const check = (change: LedgerChange) => {
		if (change.op === 'move' && change.params.to === 'pool') {
			const no = poster(); if (no) return `sb: nothing moved to the pool: ${no}`;
			const ids = new Set(Array.isArray(change.params.ids) ? change.params.ids : []), tasks = change.before.filter(isObject).filter(t => ids.has(t.id));
			if (tasks.some(t => poolMark(t) && !kit.s.giving?.has(t.id))) return 'sb: a claimed pool task is not moved to the pool: give it back with `pool return` (or delete its copy).';
			return moveWaitRefusal(guiDir, change.cwd || cfg.cwd(), tasks, cfg.now());
		}
		// A clear would drop a claimed copy with no tombstone, leaving its item claimed (review F011).
		if (change.op === "clear" && (Array.isArray(change.before) ? change.before : []).some((t) => isObject(t) && t.status !== "deleted" && t.status !== "completed" && ((m) => m !== undefined && current(guiDir, readItem(guiDir, m.key, m.item), m, change.sessionId || me()))(poolMark(t)))) return "sb: the list holds a claimed pool task: give it back with `pool return` (or delete its copy) before a clear.";
		if (change.op === "move" || change.op === "delete" || change.op === "clear" || !Array.isArray(change.after)) return undefined;
		const was = (Array.isArray(change.before) ? change.before : []).filter(isObject), session = change.sessionId || me(), before = new Map(was.map((t) => [t.id, JSON.stringify(t)]));
		for (const t of change.after) {
			const prior = was.find(b => isObject(t) && b.id === t.id), m = poolMark(t) ?? poolMark(prior); // F013: a cleared mark is judged by its prior value
			if (!m || !isObject(t) || t.status === "deleted" || before.get(t.id) === JSON.stringify(t)) continue;
			const it = readItem(guiDir, m.key, m.item);
			if(it?.from?.give&&!it.from.begun){const why=draining(guiDir,cfg.now());if(why)return why;}
			if(it?.from?.give&&t.status==='completed'){
				if(!it.from.begun)return 'wait for the give to start';
				try{finishOf(t);}catch(e){return (e as Error).message;}
			}
			if (!current(guiDir, it, m, session)) return staleText(it!, holder(it!));
			if (it && t.status === 'completed') { const why = missingAcceptance(it, t.evidence); if (why) return why; }
			if (change.op === 'update') { const no = changedWaitRefusal(guiDir, m, prior, t); if (no) return no; }
		}
		return undefined;
	};
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-pool", imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) register(); });
	pi.events?.on(CHANGED_EVENT, (data) => {
		if (!isObject(data) || !Array.isArray(data.tasks) || !me() || (data.sessionId !== undefined && data.sessionId !== me())) return;
		const now = cfg.now();
		for (const t of data.tasks) {
			const held = isObject(t) ? heldBy(guiDir, t, me()) : undefined;
			if (!held || !isObject(t)) continue;
			const { m, it } = held, cars = ridingLinks(t);
			try {
				if (t.status === "deleted" && isObject(t.moved) && typeof t.moved.to === "string") {
					const to = t.moved.to;
					if (to === "pool") continue; // sb gives it back: the post ends the claim, with the order of the batch (pool/movejournal.ts)
					handItem(guiDir, m.key, m.item, m.claim, to, now); // the record's holder moves with the claim (handOp, RV2-F001)
				} else if (t.status === "deleted" && it.claim!.cars?.length) continue; // tidied away while its work rides: the item ends with the car (server/poolwatch.ts)
				else if (t.status === "deleted") returnItem(guiDir, m.key, m.item, { n: m.claim, now, why: "its holder deleted its copy", copy: t, ...(it.kind === "standing" ? { due: nextDue(it, now, "returned") } : {}) });
				else if (cars.length) noteCars(guiDir, held, cars); // handed over with its car: what waits for the item waits until the landing, and a return opens the copy again
				else if(t.status==='completed'&&it.from?.give)updateItem(guiDir,m.key,m.item,m.claim,x=>{
					if(!x.from?.give||x.from.ending||x.from.finished)return;
					// The ledger updates the copy, not the fate of a slip the lease observed.
					return {...x,from:{...x.from,observed:{car:'none',...x.from.observed,copy:'completed',report:finishOf(t)}}};
				});
				else if (t.status === "completed") finishItem(guiDir, m.key, m.item, { n: m.claim, now, ...((sha) => (sha ? { sha } : {}))(shaOf(t)), evidence: t.evidence });
				else noteCars(guiDir, held, []), mirrorCopy(guiDir, m.key, it, { subject: it.task.subject, metadata: isObject(t.metadata) ? t.metadata : undefined }, now);
			} catch { /* the server's lease look reads the journal */ }
		}
	});
}
/** A subagent child posts no pool work (spec §3): its move to `pool` is refused before anything is tombstoned (review R2-F007). Imports and other moves pass. */
export function registerChildPoolGuard(pi: Kit["pi"]): void {
	const check = (change: LedgerChange) => (change.op === "move" && isObject(change.params) && change.params.to === "pool" ? "sb: use pool post with what for new work; a subagent cannot post a todo move" : undefined);
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-pool", imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) register(); });
}

import { cutBytes } from "../link/canon.ts";
import { type receivedRefusal, rosterSender } from "../pool/target.ts";
import { PUSH_ACK_MS, type PoolWire, reportOf } from "../link/pool.ts";
import { type PoolOpen, poolOpenPlan } from "../pool/open.ts";
import { type Item, withHistory } from "../pool/rule.ts";
import { findItem, returnItem, updateItem } from "../pool/store.ts";
import { poolRound } from "../pool/round.ts";
import { dropWork } from "../work/store.ts";
import { type WorkerSpec, workerSpec } from "../workerslip.ts";

// The box's side of the work pool across devices (docs/specs/2026-12-02-todo-pool.md §8, Phase C; the boss's decision 2, 「核准，三項都照建議」): a confirmed item with `worker` fields is claimed for a reserved
// session id and its worker main opened by code, through the worker door of a tower of the item's project (workerwire.ts), with no ally run and so no model hop. The claim checks the push's sender and the box's hold again,
// and the door checks the config, the hold, the budget and the branch as for a slip. A refusal or a failed open sends the item home with the reason, and
// the box keeps no copy. Each minute the box sends home what ended here, once it went: `done` with its sha and evidence, or a refusal for an item dropped here; and it acks again a copy whose confirm has not come (RV-F001). An item with no worker is its idle mains' (poolwatch.ts).

type Log = (event: string, facts: Record<string, string | number | boolean>) => void;
/** What the door gets for a pool item's worker. */
export interface PoolWorkerOpen { project: string; team: string; device: string; label: string; spec: WorkerSpec; brief: string; ask?: string; claim: PoolOpen }
/** No tower of the item's project runs here yet: the open asked for one, and the item waits for the next minute. */
export {NoTowerYet,TOWER_WAIT_MS} from './gives.ts';
/** How long a confirmed worker item waits for a tower of its project before it goes home. */

/** An unconfirmed copy is acked again this long after it came (then every PUSH_ACK_MS). */
const REACK_FIRST_MS = 60_000;

import {NoTowerYet,TOWER_WAIT_MS,giveTick,type GiveDeps} from './gives.ts';
export interface PoolBoxDeps {
	reports?(team:string,device:string):GiveDeps|undefined;
	tellEnded?:GiveDeps['tell'];
	stateDir: string; now(): number; log: Log;
	checkReceived?: typeof receivedRefusal;
	/** While the saved car book cannot be read, no give ends by what its main or its cars look like (gives.ts). */ unread?(): boolean;
	send(team: string, device: string, m: PoolWire): Promise<void>;
	/** Opens the worker main for the claim (towers.ts `poolWorker`); throws NoTowerYet when no tower of the project runs here. */ open(o: PoolWorkerOpen): Promise<{ main: string }>;
}

/** The worker's brief: the task as its home posted it; the claim's import follows in the handoff (pool/open.ts `poolRequest`). */
export const poolBrief = (it: Item) => [
	`Pool item ${it.id} from ${it.from?.label ?? "a teammate"}: ${it.task.subject}`, ...(it.task.description ? ["", it.task.description] : []), ...(it.task.anchor ? ["", `Anchor: ${it.task.anchor}`] : []),
	"", "When the anchor passes, complete the todo the claim brings, with its evidence: the item's done goes home with it. Then report with call_tower (why: milestone).",
].join("\n");

export function createPoolBox(d: PoolBoxDeps) {
	const opening = new Set<string>();
	const markReported = (key: string, id: string) => updateItem(d.stateDir, key, id, undefined, (x) => (x.from && x.from.reported === undefined ? { ...x, from: { ...x.from, reported: d.now() } } : undefined));
	/** The item goes home with `why`; the box drops its copy, marked reported only once the refusal went, so a refusal that could not go is sent again by the minute (`reportOf`). */
	async function sendHome(it: Item, why: string): Promise<void> {
		why = cutBytes(why, 300);
		const found = findItem(d.stateDir, it.id), f = it.from!, now = d.now();
		if(!found)return;
		const dropped=updateItem(d.stateDir,found.key,it.id,undefined,x=>x.state==='done'||x.state==='dropped'||x.from?.pushId!==f.pushId||x.claim?.n!==it.claim?.n||(!f.finished&&x.from.finished)||(f.give&&(x.claim?.by!==it.claim?.by||JSON.stringify(x.from.observed)!==JSON.stringify(f.observed)))?undefined:{...x,claim:undefined,state:'dropped',from:f.give?{...x.from,recipient:x.claim?.by,ending:why}:x.from,history:withHistory(x,{at:now,what:f.give?'refused':'dropped',by:f.label,why:f.give?why:`sent home: ${why}`.slice(0,200)})});
		if(!dropped)return;
		if(f.give)return giveTick(d,dropped,sendHome);
		d.log("pool-sent-home", { item: it.id, why: why.slice(0, 160) });
		try { await d.send(f.team, f.device, { op: "refuse", pushId: f.pushId, item: it.id, why }); } catch (error) { return void d.log("pool-report-failed", { item: it.id, text: (error as Error).message.slice(0, 160) }); }
		if (found) markReported(found.key, it.id);
	}
	const acked = new Map<string, number>();
	/** A copy still unconfirmed a minute after it came is acked again, then every 10 minutes: the home confirms it, or cancels a push it took back, so a lost confirm strands no `sent` item. */
	async function reack(it: Item): Promise<void> {
		const f = it.from!, now = d.now();
		if (now - Math.max(f.at, acked.get(it.id) ?? -Infinity) < (acked.has(it.id) ? PUSH_ACK_MS : REACK_FIRST_MS)) return;
		acked.set(it.id, now);
		try { await d.send(f.team, f.device, { op: "ack", pushId: f.pushId, item: it.id }); d.log("pool-reack", { item: it.id }); } catch (error) { d.log("pool-reack-failed", { item: it.id, text: (error as Error).message.slice(0, 160) }); }
	}
	/** A confirmed item with worker fields: claimed for a reserved id, then its worker opened. Nothing when it is no longer open and unclaimed (another look took it). */
	async function confirmed(it: Item, bookUnread?: boolean): Promise<void> {
		const f = it.from, found = findItem(d.stateDir, it.id), now = d.now();
		if(f?.give&&f.confirmed!==undefined&&found&&!opening.has(it.id)){
			opening.add(it.id);try{await giveTick(d,found.item,sendHome,bookUnread);}finally{opening.delete(it.id);}return;
		}
		if (!f?.worker || f.confirmed === undefined || opening.has(it.id) || !found || found.item.state !== "open" || found.item.claim) return;
		let spec: WorkerSpec;
		try { spec = workerSpec({ branch: f.worker.branch, ...(f.worker.base ? { base: f.worker.base } : {}), ...(f.worker.model ? { model: f.worker.model } : {}), points: it.task.points ?? 1 }); } catch (error) { return sendHome(found.item, (error as Error).message.replace(/^sb: /, "")); }
		const plan = poolOpenPlan(d.stateDir, it.id, now, d.checkReceived);
		if ("refusal" in plan) {
			const dropped = findItem(d.stateDir, it.id)?.item;
			if (dropped?.state === "dropped" && dropped.from?.reported === undefined) await report(found.key, dropped);
			return;
		}
		opening.add(it.id);
		try {
			const opened = await d.open({ project: found.item.project, team: f.team, device: f.device, label: f.label, spec, brief: poolBrief(found.item), ...(f.ask ? { ask: f.ask } : {}), claim: plan });
			d.log("pool-worker-opened", { item: it.id, main: opened.main.slice(0, 8), branch: spec.branch });
		} catch (error) {
			dropWork(d.stateDir, plan.id);
			try { returnItem(d.stateDir, plan.key, it.id, { n: plan.n, now: d.now(), why: "open failed", uncounted: true }); } catch { /* its opening deadline returns it */ }
			if (error instanceof NoTowerYet && d.now() - f.confirmed < TOWER_WAIT_MS) return void d.log("pool-worker-waits", { item: it.id, why: error.message.slice(0, 160) });
			await sendHome(found.item, error instanceof NoTowerYet ? `no tower of its project could be opened there in ${TOWER_WAIT_MS / 60_000} min` : (error as Error).message);
		} finally { opening.delete(it.id); }
	}
	async function report(key: string, it: Item): Promise<void> {
		const message = reportOf(it);
		if (!message) return;
		if (rosterSender(d.stateDir, it.from!) === "absent") {
			if (markReported(key, it.id)) d.log("pool-report-dropped", { item: it.id, why: "sender left the team" });
			return;
		}
		try { await d.send(it.from!.team, it.from!.device, message); markReported(key, it.id); } catch (error) { d.log("pool-report-failed", { item: it.id, text: (error as Error).message.slice(0, 160) }); }
	}
	return {
		confirmed: (it: Item) => confirmed(it).catch((error: Error) => d.log("pool-error", { item: it.id, text: error.message.slice(0, 200) })),
		/** The minute (poolwatch.ts): what ended here goes home once; a worker item that waits for a tower is tried again. */
		async tick(round = poolRound(d.stateDir), held?: (it: Item) => boolean, bookUnread = d.unread?.() ?? false): Promise<void> {
			for await (const { key, items } of round.projects()) for (const it of items) {
				if (held?.(it)) continue;
				if ((it.state === 'dropped'||it.state==='done') && it.from?.give && it.from.ending&&(it.from.reported===undefined||it.from.recipient&&!it.from.notified))await giveTick(d,it,sendHome,bookUnread).catch((e:Error)=>d.log('give-retry',{item:it.id,text:e.message}));
				else if (it.state === "dropped" || it.state === "done") await report(key, it);
				else if (it.from && it.from.confirmed === undefined && it.state === "open") await reack(it);
				else if(it.from?.give&&it.from.confirmed!==undefined)await confirmed(it,bookUnread).catch((e:Error)=>d.log('give-error',{item:it.id,text:e.message}));
				else if (it.from?.worker && it.from.confirmed !== undefined && it.state === "open" && !it.claim) await confirmed(it).catch((error: Error) => d.log("pool-error", { item: it.id, text: error.message.slice(0, 200) }));
			}
		},
	};
}

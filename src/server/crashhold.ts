import { readdirSync } from "node:fs";
import { join } from "node:path";
import { sameStart } from "../procstart.ts";
import { holdFault, validRun } from "./queuehold.ts";
import { directory, pending, quarantineCount } from "./queuejournal.ts";
import type { RunCore } from "./runcore.ts";
import type { Svc } from "./runtypes.ts";
import { listRuns, type RunRecord, saveExitWait, waitingExit, withCovers } from "./towerrunstore.ts";
import { readQueue, safe, towerDir } from "./towerstore.ts";

/** The service and activation loop are shared; a bad record must stop only its own local queue. */
export function showQuarantine(c: RunCore, svc: Svc) {
	try {
		const { count: n, at } = quarantineCount(towerDir(c.slot, svc.ref.workspace));
		svc.quarantine = n ? { id: "quarantine", kind: "late", level: "warning", at, text: `${n} quarantined ${n === 1 ? 'event awaits' : 'events await'} review.` } : undefined;
	} catch { svc.quarantine = { id: 'quarantine', kind: 'late', level: 'warning', at: 0, text: 'Cannot read quarantine count; check the queue archive.' }; }
}

export function blockQueue(c: RunCore, svc: Svc, reason: "evidence" | "exit" = "evidence") {
	if (svc.queueBlocked === reason) return;
	svc.queueBlocked = reason;
	svc.state = "held";
	if (reason === "exit") c.hub.ensureWatcher();
	const text = reason === "exit" ? "Waiting for the old tower process to exit." : "The server could not verify this tower's queue. Keep its files for local review.";
	c.noticeOf(svc, { id: "queue", kind: "start", level: "error", text });
	c.log.line("queue-recovery-blocked", { workspace: svc.ref.workspace });
}

/** Status can skip malformed files; recovery cannot assume that what remains is the
 * last run, nor return a claim whose owner disappeared. Check before restoring leases. */
export function verifiedHistory(c: RunCore, svc: Svc, records: RunRecord[]) {
	if (c.isHeadSvc(svc)) return true;
	const ws = svc.ref.workspace, dir = join(towerDir(c.slot, ws), "runs");
	try {
		if (records.some(r => !validRun(r, ws) || !Number.isFinite(Date.parse(r.startedAt)))) return false;
		const names = new Set(records.map(r => `${safe(r.id)}.json`));
		if (directory(dir) && readdirSync(dir).some(n => n.endsWith(".json") && !names.has(n))) return false;
		const local = records.filter(r => r.kind === "local");
		const waiting = waitingExit(c.slot, ws, local);
		if (local.filter(r => !r.outcome).length > (waiting ? 0 : 1)) return false;
		const owners = new Set(local.map(r => r.id));
		return readQueue(c.slot, ws).every(e => e.taken === undefined || e.drop || owners.has(e.taken?.run));
	} catch { return false; }
}
const failedClaim = (r: RunRecord) => !!r.claimed && (r.outcome === "crashed" || r.outcome === "timeout");

/** Never infer a boundary from event dates or the time a process last polled. The release
 * of a loop includes everything received during the hold, before the boss's new message. */
export function recoverQueue(c: RunCore, svc: Svc, trigger: "attach" | "release" | "exit", known?: RunRecord[]): boolean {
	if (svc.queueBlocked && !(trigger === "exit" && svc.queueBlocked === "exit")) return false;
	if (c.isHeadSvc(svc) || svc.run || (trigger === "release" && svc.recovery?.due === undefined)) return true;
	const ws = svc.ref.workspace, slot = c.slot;
	try {
		const active = pending(towerDir(slot, ws));
		const resuming = active?.operation === "quarantine" && active.fault;
		const loop = svc.recovery?.due !== undefined;
		if (loop && trigger === "attach" && !resuming) return true; // the load gate still holds
		const records = (known ?? withCovers(slot, ws, listRuns(slot, ws))).filter(r => r.kind === "local");
		const waiting = waitingExit(slot, ws, records);
		if (svc.queueBlocked === "exit" && !waiting) throw new Error("Lost tower exit wait");
		const id = resuming ? resuming.id : loop ? svc.recovery?.run : undefined;
		const last = id ? records.find(r => r.id === id) : records.at(-1);
		if (waiting && last !== waiting) throw new Error("Changed tower exit evidence");
		if (!loop && !resuming) {
			if (!last) return true;
			if (records.some(r => r.startedAt === last.startedAt && failedClaim(r) !== failedClaim(last))) throw new Error("Ambiguous latest run");
			if (!failedClaim(last)) return true;
		}
		if (!last || !last.outcome || !last.endedAt || !Number.isFinite(Date.parse(last.endedAt)) || !Number.isFinite(Date.parse(last.startedAt))) throw new Error("Missing exit evidence");
		if (last.pid !== undefined && (!Number.isSafeInteger(last.pid) || last.pid <= 0)) throw new Error("Ambiguous process");
		const wait = () => {
			if (!waiting) saveExitWait(slot, ws, last);
			blockQueue(c, svc, "exit");
			return false;
		};
		if (last.pid !== undefined && c.alive(last.pid)) {
			const current = last.started && c.startOf(last.pid);
			if (!current || sameStart(current, last.started)) return wait();
		}
		// No backlog at exit: an untaken row is an ordinary return or a later arrival.
		// Neither belongs in a snapshot. A claim still needs the run's evidence.
		if (!loop && !resuming && last.retryOwn && readQueue(slot, ws).every(e => e.drop || e.taken === undefined || last.events.includes(e.id))) {
			if (waiting) saveExitWait(slot, ws);
			return true;
		}
		if ([...c.heldRuns.values()].some(a => a.rec.workspace === ws && a.rec.kind === "local" && !a.graced)) return loop ? false : wait();
		const batch = holdFault(slot, ws, last, c.now());
		if (waiting) saveExitWait(slot, ws);
		if (batch && "count" in batch) {
			showQuarantine(c, svc);
			svc.ref.quarantined?.();
			c.log.line("queue-recovered", { workspace: ws, count: batch.count });
		}
		return true;
	} catch {
		blockQueue(c, svc);
		return false;
	}
}

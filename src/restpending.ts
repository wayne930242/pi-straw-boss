import { lstatSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { OWED_MS } from "./owed.ts";
import { isObject, str } from "./owedreceipt.ts";
import type { Loops } from "./rest.ts";

/** What pi-todo-monitor's custody record holds of a session: its unfinished monitors, and whether it holds its work at all. A runtime that lost its place there (another one of the same session took it, and closed) leaves none, and
 *  fires no loop and ends no monitor any more, while the session it runs in still says both are there. */
export interface Custody { jobs: Set<string>; work: boolean }
/** Undefined when nobody can tell now; null when the record has no row of the session (none yet, or an older package). One read of one row: a session looks at its own once, the capacity watch only at one that says it waits for a monitor. */
export function custodyOf(dir: string, session: string | undefined): Custody | null | undefined {
	if (!session || !safeSession(session)) return;
	try {
		const path = join(dir, "monitor-v1", "custody.sqlite"), stat = lstatSync(path, { throwIfNoEntry: false });
		if (!stat) return null;
		if (!stat.isFile() || stat.nlink !== 1) return;
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite"), db = new DatabaseSync(path, { readOnly: true });
		try {
			db.exec("PRAGMA busy_timeout = 5"); // milliseconds; retry on the next settled turn, never spin on a look
			const row = db.prepare("SELECT work, installing FROM owners WHERE id = ?").get(session);
			if (!row) return null;
			const saved = row.installing ?? row.work;
			if (saved == null) return { jobs: new Set(), work: false };
			const work: unknown = JSON.parse(String(saved));
			if (!isObject(work) || !Array.isArray(work.jobs)) return;
			const pending = new Set<string>();
			for (const job of work.jobs) {
				if (!isObject(job) || typeof job.id !== "string") return;
				if (job.handled !== true) pending.add(job.id);
			}
			return { jobs: pending, work: true };
		} finally { db.close(); }
	} catch { return undefined; }
}
// pi-todo-monitor 0.2.0 (runtime/custody.ts, jobs/manager.ts) emits no start for a restored job.
// Look once at startup and once after a claim or rollback. Only this session's
// unfinished ids matter: a saved ref alone is not proof that a process is still running.
export const restoredJobs = (dir: string, session: string | undefined): Set<string> | undefined => ((c) => (c === null ? new Set<string>() : c?.jobs))(custodyOf(dir, session));

const goalStates = new Set(["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"]);
/** A goal wait is a second source of wakes. Only the newest checkpoint on this branch counts. */
export function goalWake(entries: readonly unknown[]): Loops | undefined {
	const entry = entries.findLast((e) => isObject(e) && e.type === "custom" && e.customType === "goal-state");
	if (!isObject(entry)) return { n: 0 };
	const g = isObject(entry.data) ? entry.data.goal : undefined;
	if (g === null) return { n: 0 };
	if (!isObject(g) || typeof g.status !== "string" || !goalStates.has(g.status)) return;
	if (g.status !== "active" || g.waiting === undefined) return { n: 0 };
	if (!isObject(g.waiting) || !str(g.waiting.reason)?.trim()) return;
	const at = g.waiting.resumeAt;
	if (at === undefined) return { n: 1 };
	if (typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && at <= 8.64e15) return { n: 1, at };
	return;
}

/** Local sb calls request a reply but don't reserve a wake. Until the sender writes back we
 * cannot prove a stop. Match by exact sender, as for sb's owed replies, never by display name. */
export function replyDue(entries: readonly unknown[], now: number): number | undefined {
	const heard = new Set<string>(), towers = new Map<string, number>();
	let due: number | undefined;
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (!isObject(e)) continue;
		if (e.type === "custom_message" && e.customType === "intercom_message" && isObject(e.details) && isObject(e.details.from) && typeof e.details.from.id === "string") heard.add(e.details.from.id);
		if (e.type !== "message" || !isObject(e.message)) continue;
		const m = e.message;
		if (m.role === "assistant" && towers.size && Array.isArray(m.content)) {
			for (const call of m.content) {
				if (!isObject(call) || typeof call.id !== "string" || call.name !== "call_tower" || !isObject(call.arguments)) continue;
				const found = towers.get(call.id), a = call.arguments;
				if (found === undefined) continue;
				towers.delete(call.id);
				// Unlike the transport's plain-mode default, a shared notice alone promises no reply in ADE.
				if (a.reply ?? !(a.why === "shared" || a.why === "route" || a.route || a.linkWait || (isObject(a.waitsOn) && a.waitsOn.cancel))) due = Math.max(due ?? 0, found);
			}
			if (due !== undefined && !towers.size) return due;
		}
		if (m.role !== "toolResult" || m.isError || !isObject(m.details) || m.details.status !== "sent") continue;
		const until = Date.parse(String(e.timestamp)) + OWED_MS;
		if (until <= now) continue;
		const d = m.details, sender = str(m.toolName === "call_peer" ? d.id : d.towerId);
		if (!sender || heard.has(sender)) continue;
		if (m.toolName === "call_peer" && d.ask === true) {
			// A later tower result in the same turn still needs its call's reply flag.
			if (!towers.size) return until;
			due = Math.max(due ?? 0, until);
		}
		if (m.toolName === "call_tower" && typeof m.toolCallId === "string") towers.set(m.toolCallId, until);
	}
	return due;
}

import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {untilOf} from './pool/timeblock.ts';
export {untilOf};
import { isTier } from "./priority.ts";

// pi-todo-ledger's public contract, version 1 (its CONTRACT.md and schema/todo-v1.schema.json; docs/specs/2026-11-24-todo-ledger.md): the names and shapes sb reads and registers through, with no import of that package.
// A session's list is the newest valid `todo/v1` entry on its branch; the ledger asks registered guards before a change commits.
export const TODO_V1 = "todo/v1";
export const READY_EVENT = "todo:ready", CHANGED_EVENT = "todo:changed", GUARD_EVENT = "todo:guard";

/** One call that would change the list, as a guard's `check` receives it (`$defs/change`). */
export interface LedgerChange { /** `move` (pi-todo-ledger 0.12.0) reaches a guard that registered `moves: true` only. */ op: "create" | "update" | "delete" | "clear" | "move"; params: Record<string, unknown>; before: unknown[]; after: unknown[]; sessionId: string; cwd: string; noop?: true }

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A successful tracker read, never the model's arguments, a label, bash output, or prose. A newer reading without priority supplies no proof. */
function ticketReading(entry: unknown): { id: string; urgent: boolean } | undefined {
	if (!isObject(entry) || entry.type !== "message" || !isObject(entry.message)) return;
	const m = entry.message, d = m.details;
	if (m.role !== "toolResult" || m.isError !== false || !isObject(d)) return;
	if (!(m.toolName === "ttt" && d.action === "show") && !(m.toolName === "team_work" && (d.action === "start" || d.action === "pickup"))) return;
	const ticket = isObject(d.ticket) ? d.ticket : d;
	const id = isObject(d.ticket) ? ticket.id : d.ticket;
	if (typeof id !== "string" || !id.trim()) return;
	const seed = m.toolName === "team_work" && d.action === "start" && isObject(d.todoSeed) ? d.todoSeed.metadata : undefined;
	const priority = ticket.priority ?? (isObject(seed) && seed.ticket === id ? seed.priority : undefined);
	return { id, urgent: priority === 1 || priority === "Urgent" || priority === "urgent" };
}

const urgent = (t: unknown): t is Json & { metadata: Json } => isObject(t) && isObject(t.metadata) && t.metadata.priority === "urgent";
export const urgentRefusal = "sb: raising a todo to urgent needs a turn started by the boss or a matching Urgent ticket from the tracker on this session branch";
export type TurnProof = (ticket: unknown) => "boss-turn" | "ticket" | undefined;
/** The namespace validates the scalar on every write. Only the guard knows whether this is a promotion, a changed ticket, or work handed over with proof. */
export function registerPriority(pi: ExtensionAPI, d: { childSubmit?: (text: string) => boolean; handed?: (change: LedgerChange) => readonly unknown[] } = {}): TurnProof {
	let session: ExtensionContext["sessionManager"] | undefined, bossInput = false, bossTurn = false, first = true;
	const reset = () => { bossInput = bossTurn = false; };
	pi.on("session_start", (_e, ctx) => { reset(); first = true; session = ctx.sessionManager; });
	pi.on("session_tree", (_e, ctx) => { reset(); session = ctx.sessionManager; });
	pi.on("session_shutdown", () => { reset(); session = undefined; });
	// The boss-insert sources (planhint.ts), at an idle start as in runmode.ts. A steer cannot lend its provenance to the running turn; a custom wake never consumes an earlier user input as its own.
	pi.on("input", (e, ctx) => {
		const own = d.childSubmit ? e.source === "interactive" && d.childSubmit(e.text) && !first : e.source === "interactive" || e.source === "rpc";
		if (e.source === "interactive") first = false;
		bossInput = ctx.isIdle() && own;
	});
	pi.on("before_agent_start", e => { bossTurn = e.messageType === "user" && bossInput; bossInput = false; });
	pi.on("agent_settled", reset);
	const trackerProves = (tickets: unknown[]): boolean => {
		if (!tickets.length) return true;
		if (!session || !tickets.every((t): t is string => typeof t === "string" && !!t.trim())) return false;
		const need = new Set(tickets.map(t => t.trim())), branch = session.getBranch();
		for (let i = branch.length - 1; i >= 0 && need.size; i--) {
			const read = ticketReading(branch[i]);
			if (read && need.delete(read.id) && !read.urgent) return false;
		}
		return need.size === 0;
	};
	const prove: TurnProof = ticket => bossTurn ? "boss-turn" : trackerProves([ticket]) ? "ticket" : undefined;
	const check = (change: LedgerChange): string | undefined => {
		if (change.op !== "create" && change.op !== "update") return;
		const before = new Map(change.before.filter(urgent).map(t => [t.id, t]));
		const need = change.after.filter(urgent).filter(t => { const was = before.get(t.id); return !was || was.uid !== t.uid || was.metadata.ticket !== t.metadata.ticket; });
		if (!need.length) return;
		if (!session || session.getSessionId() !== change.sessionId) return urgentRefusal;
		if (bossTurn) return;
		const source = change.params.action === "import" && change.params.flow === undefined ? (d.handed?.(change) ?? []).filter(urgent) : [];
		const carried = new Map(source.filter(t => typeof t.uid === "string" && t.uid).map(t => [t.uid, t]));
		const tickets = need.filter(t => { const was = carried.get(t.uid); return !was || was.metadata.ticket !== t.metadata.ticket; }).map(t => t.metadata.ticket);
		return trackerProves(tickets) ? undefined : urgentRefusal;
	};
	const register = () => {
		pi.events?.emit?.("todo:namespace", { v: 1, ns: "priority", validate: (v: unknown) => v === undefined || isTier(v) ? undefined : "use urgent, high, normal or low" });
		pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-priority", imports: true, moves: true, check });
	};
	register(); pi.events?.on(READY_EVENT, d => { if (isObject(d) && d.v === 1) register(); });
	return prove;
}

/** The same source as a ledger `session` import: the newest valid snapshot on the last entry's parent chain, never a sibling branch. Only sb-owned references reach this reader. */
export function sessionTasks(file: string, session: string): Json[] {
	const entries = new Map<string, { parent: unknown; tasks?: Json[] }>();
	let header: unknown, leaf: unknown;
	try {
		for (const line of readFileSync(file, "utf8").split("\n")) {
			let e: unknown; try { e = JSON.parse(line); } catch { continue; }
			if (!isObject(e) || typeof e.id !== "string") continue;
			if (e.type === "session") { header ??= e.id; continue; }
			const snapshot = v1Of(e) as { tasks: Json[] } | undefined;
			entries.set(e.id, { parent: e.parentId, tasks: snapshot?.tasks }); leaf = e.id;
		}
	} catch { return []; }
	if (header !== session) return [];
	while (typeof leaf === "string") {
		const e = entries.get(leaf); if (!e) break;
		if (e.tasks) return e.tasks;
		entries.delete(leaf); leaf = e.parent;
	}
	return [];
}
/** Capacity-only deadlines by todo id, over the whole ledger (r2-F001). Date-only means midnight UTC; reject dates Date.parse would roll into the following month. */
export function todoDeadlines(snapshot: unknown): Map<number, number> {
	const dates = new Map<number, number>();
	if (isObject(snapshot) && Array.isArray(snapshot.tasks)) for (const t of snapshot.tasks) {
		const s = t?.metadata?.until, who = t?.metadata?.waitsOn;
		if (typeof who === "string" && who.trim()) { dates.set(t.id, 8.64e15); continue; } // No scheduled return: last representable instant.
		const at = untilOf(s);
		if (at !== undefined) dates.set(t.id, at);
	}
	return dates;
}
const STATUSES = new Set(["pending", "in_progress", "completed", "deleted"]);
const id = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const str = (v: unknown) => typeof v === "string";
const evidence = (e: unknown) => isObject(e) && typeof e.command === "string" && e.command.length > 0 && opt(e.sha, str) && (e.result === "pass" || e.result === "fail") && typeof e.at === "string";
/** A task as `$defs/task` defines it; properties it does not name are allowed (later v1 releases may add optional ones). */
const task = (t: unknown) => isObject(t) && id(t.id) && typeof t.subject === "string" && STATUSES.has(t.status as string)
	&& opt(t.description, str) && opt(t.activeForm, str) && opt(t.owner, str) && opt(t.metadata, isObject)
	&& opt(t.blockedBy, (b) => Array.isArray(b) && b.every(id))
	&& opt(t.points, (p) => typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 10)
	&& opt(t.anchor, (a) => typeof a === "string" && a.length > 0)
	&& opt(t.evidence, (e) => Array.isArray(e) && e.every(evidence));
/** Whether `data` is a `todo/v1` snapshot (the schema's root): `v` 1, every task valid, and `nextId` an integer of at least 1. */
export const isSnapshotV1 = (data: unknown): boolean => isObject(data) && data.v === 1 && Array.isArray(data.tasks) && data.tasks.every(task) && id(data.nextId);
/** pi-todo-ledger's snapshot entry on a branch: its data when it matches the schema, else nothing (an invalid entry is skipped for an older one). */
export const v1Of = (entry: unknown): unknown => { const e = entry as { type?: unknown; customType?: unknown; data?: unknown } | null; return e?.type === "custom" && e.customType === TODO_V1 && isSnapshotV1(e.data) ? e.data : undefined; };

/** A todo's run spend as the page shows it: tokens, cost in US dollars, wall time, the runs that ended, and up to 8 `provider/model` ids. */
export interface TodoSpend { tokens: number; cost: number; ms: number; runs: number; models?: string[] }
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
/** The ledger's `metadata.herdr.spend` (pi-todo-ledger 0.10.0 CONTRACT.md "Run spend") checked: finite totals of at least one ended run, else none; never its session paths or run ids. */
export function spendOf(s: unknown): TodoSpend | undefined {
	if (typeof s !== "object" || s === null || Array.isArray(s)) return undefined;
	const v = s as Record<string, unknown>;
	if (!finite(v.tokens) || !finite(v.cost) || !finite(v.ms) || !(Number.isSafeInteger(v.runs) && (v.runs as number) >= 1)) return undefined;
	const models = (Array.isArray(v.models) ? v.models : []).filter((m): m is string => typeof m === "string" && m.length > 0).slice(0, 8).map((m) => m.slice(0, 80));
	return { tokens: v.tokens, cost: v.cost, ms: v.ms, runs: v.runs as number, ...(models.length && { models }) };
}

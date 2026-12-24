import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clean } from "./boardtext.ts";
import { ticketField } from "./boardticket.ts";
import type { Todo } from "./items.ts";

// The ticket index of a main's capacity file (docs/specs/2026-12-09-owner-lookup.md §1, S2): its todos that carry a ticket, which the owner lookup reads (ownersources.ts). The board line keeps 8 items and 20 plan nodes; this keeps
// every open todo with a ticket, then the done ones, 64 at most. It stays in this computer's file: only the local wait watch opts into those facts in `readCaps`, so no board, device row or ally wire carries them.

export const TICKETS = 64;
/** One todo with a ticket: its status, its owner and bound child, and when its ticket was first seen on it (epoch ms). */
export interface TicketRow { id: string; todo: number; status: Todo["status"]; owner?: string; agent?: string; since: number }
const STATUS = new Set(["pending", "in_progress", "completed"]), AGENT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const keyOf = (r: Pick<TicketRow, "id" | "todo">) => `${r.todo}\0${r.id.toLowerCase()}`;

/** A namespace object, so a test can count the builds (capfill builds it only when the todo list changed). */
export const ticketIndex = {
	build(todos: readonly Todo[], prior: readonly TicketRow[], now: number): TicketRow[] {
		const seen = new Map(prior.map((r) => [keyOf(r), r.since])), open = todos.filter((t) => t.ticket && t.status !== "completed"), done = todos.filter((t) => t.ticket && t.status === "completed");
		return [...open, ...done].slice(0, TICKETS).map((t) => ({ id: t.ticket!, todo: t.id, status: t.status, ...(t.owner && !t.ownerCut ? { owner: t.owner } : {}), ...(t.agent ? { agent: t.agent } : {}), since: seen.get(keyOf({ id: t.ticket!, todo: t.id })) ?? now }));
	},
};

/** The reader's check of a file's `tickets`: known fields only, the id through ticketField, at most 64 rows. */
export function readTickets(raw: unknown): TicketRow[] {
	return (Array.isArray(raw) ? raw.slice(0, TICKETS) : []).flatMap((r: Record<string, unknown> | null): TicketRow[] => {
		const id = ticketField(r?.id).ticket, owner = clean(r?.owner, 64), since = r?.since;
		if (!id || !Number.isSafeInteger(r?.todo) || (r!.todo as number) < 1 || !STATUS.has(r!.status as string) || typeof since !== "number" || !Number.isFinite(since) || since < 0) return [];
		return [{ id, todo: r!.todo as number, status: r!.status as Todo["status"], ...(owner ? { owner } : {}), ...(typeof r!.agent === "string" && AGENT.test(r!.agent) ? { agent: r!.agent } : {}), since }];
	});
}
/** The index a session's own file holds (its /reload keeps each first sight); none when the file is missing or holds none. */
export function ownTickets(dir: string, session: string): TicketRow[] {
	try { return readTickets((JSON.parse(readFileSync(join(dir, `${session}.json`), "utf8")) as { tickets?: unknown }).tickets); } catch { return []; }
}

/** A todo in progress that is bound to a branch (`metadata.boundBranch`), so that whoever starts work on the same branch hears of it (samework.ts). */
export interface BoundRow { todo: number; repo: string; ref: string }
/** The reader's check of a file's `bound`: known fields only, 64 rows at most. */
export const readBound = (raw: unknown): BoundRow[] => (Array.isArray(raw) ? raw : []).flatMap((r: Record<string, unknown> | null): BoundRow[] =>
	(Number.isSafeInteger(r?.todo) && typeof r!.repo === "string" && r!.repo && typeof r!.ref === "string" && /^[^\s\p{Cc}]{1,200}$/u.test(r!.ref) ? [{ todo: r!.todo as number, repo: r!.repo, ref: r!.ref }] : [])).slice(0, TICKETS);
export const boundRows = (snapshot: unknown): BoundRow[] => ((tasks) => readBound((Array.isArray(tasks) ? tasks : []).flatMap((t) => (t?.status === "in_progress" ? [{ ...t.metadata?.boundBranch, todo: t.id }] : []))))((snapshot as { tasks?: unknown } | null | undefined)?.tasks);
/** The todos in progress whose launch (`metadata.herdr`, the ledger's record of it) is one of the children that run now. */
export const workedRows = (snapshot: unknown, running: ReadonlyMap<string, unknown> | undefined): number[] => !running?.size ? [] : ((tasks) => (Array.isArray(tasks) ? tasks : []).flatMap((t) =>
	(t?.status === "in_progress" && [t.metadata?.herdr, ...(Array.isArray(t.metadata?.herdr?.runs) ? t.metadata.herdr.runs : [])].some((r) => running.has(r?.id)) ? [t.id as number] : [])).slice(0, TICKETS))((snapshot as { tasks?: unknown } | null | undefined)?.tasks);

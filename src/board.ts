import { BOARD, clean, fold } from "./boardtext.ts";
export { BOARD, clean, cleanText } from "./boardtext.ts";
import type { Background } from "./background.ts";
import type { ClaimSum } from "./claims.ts";
import { createHash } from "node:crypto";
import { ticketField } from "./boardticket.ts";
import { isGraph, type MainKind } from "./duty.ts";
import { PLAN, type Plan, type PlanNode } from "./boardplan.ts";

// The work board (docs/specs/2026-10-25-straw-link.md, Work board): each main's line about its own work, and towers read them all. Since phase B of the work pool (docs/specs/2026-12-02-todo-pool.md §8) a main's own
// session derives its line from its todo list and name and keeps it in its capacity file (capfill.ts, boardline.ts); the folder `<state dir>/board/` is no longer read or written. This file holds the entry's shape, the text and plan
// checks, and the reader's join with the live net. It knows nothing of Straw Link: the holder sends the entries to allies (link/holder.ts) and the tower's tool reads them (tools.ts).

/** An entry whose session is gone shows as `ended` for this long after its last update, then not at all. */
export const ENDED_MS = 30 * 60_000;
/** A live main that is idle now, and whose entry was last updated this long ago, shows the entry as `stale`: the text is probably not what it works on now. A main that commands work (a subagent of it runs) is never stale. */
export const STALE_MS = 2 * 3600_000;

export interface BoardItem { t: string; done: boolean; ticket?: string }
export const withoutTickets = (items: readonly BoardItem[]) => items.map(({ t, done }) => ({ t, done }));
/** What a main writes. */
export interface BoardText { now: string; items: BoardItem[] }
/** Who wrote an entry: the derivation from the main's todo list (`todo`, every line since todo pool B2), or a hand-written line (`set`, which no writer makes any more). Local only, never on the wire to allies. */
export type Src = "todo" | "set";
/** The todo list's tasks done and in all, kept with an auto entry. */
export interface Count { done: number; total: number }
/** What the file holds. `count`, `who` (the scrubbed session name, the only text an ally gets of an auto entry), and `plan` go with `src: "todo"` only. */
export interface Entry extends BoardText { v: 1; session: string; updated: number; src: Src; count?: Count; who?: string; plan?: Plan; /** Its claimed work that stands still (claims.ts); this computer only. */ claims?: ClaimSum }

// Control and format characters (escapes, bidi overrides, zero-width joiners) are refused on write and removed on read.
const BAD = /[\p{Cc}\p{Cf}]/u;
const SAFE_SESSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** `text` with whitespace folded to one space and trimmed; refused with the reason when it is empty, too long, or holds a control or format character. */
export function checkText(what: string, text: unknown, max: number): string {
	if (typeof text !== "string") throw new Error(`${what} has to be text`);
	// Whitespace folds first, so a newline or tab is a space; any other control or format character is refused.
	const folded = fold(text);
	if (BAD.test(folded)) throw new Error(`${what} may not hold control or format characters (escapes, bidi overrides, zero-width marks)`);
	if (!folded) throw new Error(`${what} is empty`);
	const length = Array.from(folded).length;
	if (length > max) throw new Error(`${what} has ${length} characters; at most ${max} fit`);
	return folded;
}
const id = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0, AGENT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** The reader's check of a plan: known fields only, the caps again by cutting, a node without an id, a subject, or a status left out, `until` only as a date; nothing for anything but a plan with a node. A file without one (an older main's) has none. */
export function cleanPlan(raw: unknown): Plan | undefined {
	const p = raw as { nodes?: unknown; graph?: unknown; cut?: unknown } | null;
	if (typeof p !== "object" || p === null || !Array.isArray(p.nodes)) return undefined;
	const nodes = p.nodes.slice(0, PLAN.nodes).flatMap((n: { id?: unknown; t?: unknown; ticket?: unknown; status?: unknown; owner?: unknown; agent?: unknown; after?: unknown; wait?: { on?: unknown; until?: unknown } } | null): PlanNode[] => {
		const t = clean(n?.t, PLAN.text), owner = clean(n?.owner, PLAN.label), agent = typeof n?.agent === "string" && AGENT.test(n.agent) ? n.agent : undefined, after = Array.isArray(n?.after) ? [...new Set(n.after.filter(id))].slice(0, PLAN.after) : [];
		const on = clean(n?.wait?.on, PLAN.label), at = typeof n?.wait?.until === "string" && n.wait.until.length <= 64 ? Date.parse(n.wait.until) : NaN, until = Number.isFinite(at) ? new Date(at).toISOString() : undefined;
		if (!id(n?.id) || !t || (n.status !== "pending" && n.status !== "in_progress")) return [];
		return [{ id: n.id, t, ...ticketField(n.ticket), status: n.status, ...(owner ? { owner } : {}), ...(owner && (n as { ownerCut?: unknown }).ownerCut === true ? { ownerCut: true as const } : {}), ...(agent ? { agent } : {}), ...(after.length ? { after } : {}), ...(on || until ? { wait: { ...(on ? { on } : {}), ...(until ? { until } : {}) } } : {}) }];
	});
	return nodes.length ? { nodes, ...(isGraph(p.graph) ? { graph: p.graph } : {}), ...(id(p.cut) && p.cut > 0 && p.cut <= 1_000_000 ? { cut: p.cut } : {}) } : undefined;
}

export const safeSession = (session: string) => SAFE_SESSION.test(session);

/** An auto entry whose todo list is all done (`<name>: done (n/n)`): it is said once, and goes 30 minutes after it was written. */
export const finished = (e: { src: Src; count?: Count | undefined }): boolean => e.src === "todo" && e.count !== undefined && e.count.total > 0 && e.count.done === e.count.total;

/**
 * What allies' towers get of an entry (spec, Work board, Sharing; boss decision 2026-10-28): a hand-written entry whole (none since todo pool B2); an auto entry only the main's name and the done count
 * (`<name> (3/5)`), never a task's text and no items.
 */
export function forAllies(e: { now: string; items: BoardItem[]; src: Src; count?: Count | undefined; who?: string | undefined }, shareTickets = false): BoardText {
	if (e.src !== "todo") return { now: e.now, items: shareTickets ? e.items : withoutTickets(e.items) };
	const tail = e.count ? `(${e.count.done}/${e.count.total})` : "", who = clean(e.who, BOARD.now - tail.length - 1);
	return { now: [who, tail].filter(Boolean).join(" "), items: [] };
}

/** The id an entry has on the wire: the first 8 bytes of sha256(device id ‖ session id), hex. No local session id leaves the computer. */
export const wireId = (device: string, session: string): string => createHash("sha256").update(device).update(session).digest().subarray(0, 8).toString("hex");

/** A live main as the join needs it (the net reading `tower_list` already does). `role`: "train" for a train, whose line fills from its todos as a main's does. */
export interface LiveMain { background?: Background; activity?: string; steers?: { name: string; at: string }[]; role?: "train"; session: string; name: string; workspaceId: string; workspace: string; tab: string; state: string; cwd?: string; /** It commands work (a subagent of it runs): its entry is not stale. */ commanding?: boolean; /** Its kind (`sb_duty`): a standing main minds one system with no end, so its entry is never stale (docs/specs/2026-11-09-agent-kinds.md Phase 2). */ duty?: MainKind; /** Its Herdr pane shows `agent_status` working: its entry is not stale, whatever the broker says (boss 2026-11-26 「herdr state 還在 working 的 agent 不必被詢問」). */ paneWorking?: boolean }
export interface ParkLine {
	need?: string;
	why: string; until: number; status: 'waiting' | 'red' | 'wake' | 'failed'; error?: string; command?: string; unserved?: boolean;
	/** The wake's own words, when they say that its wait can no longer be met. */ unmet?: string;
	/** When it should have reopened, once that has passed. */ overdue?: number;
	/** Nothing opens: memory is critically short. */ critical?: true;
	project?: string; since?: number;
}
export interface LocalRow {
	parked?: ParkLine;
	activity?: string; role?: "train";
	session: string;
	workspaceId?: string;
	workspace: string;
	tab: string;
	main: string;
	state: string;
	now?: string;
	items: BoardItem[];
	lineChangedSecondsAgo?: number;
	/** A live main idle now whose entry is over 2 hours old: the text may no longer be true. */
	stale?: true;
	cwd?: string;
	src?: Src;
	count?: Count;
	who?: string;
	claims?: ClaimSum;
}

/**
 * The local board: the entries joined with the live mains. A live main shows with its name and tab and the entry it wrote, if any; an entry whose session
 * is not a live main shows as `ended` until 30 minutes after its last update, then not at all. A finished auto entry (all todos done) of a live main is not shown
 * 30 minutes after it was written, and the entry of a main that is idle now (its Herdr pane not working), commands nothing, and is not standing shows as `stale` once it is over 2 hours old.
 * `keepEnded` (the boss's own view, docs/specs/2026-11-09-board-view.md): an ended entry shows for as long as its file exists, not 30 minutes; what towers get does not change.
 */
export function joinLocal(entries: Entry[], mains: LiveMain[], now: number, o: { keepEnded?: boolean } = {}): LocalRow[] {
	const byId = new Map(entries.map((e) => [e.session, e]));
	const live = mains.map((m): LocalRow => {
		const found = byId.get(m.session), e = found && finished(found) && now - found.updated > ENDED_MS ? undefined : found;
		return {
			session: m.session, ...(m.activity && { activity: m.activity }), ...(m.role ? { role: m.role } : {}), workspaceId: m.workspaceId, workspace: m.workspace, tab: m.tab, main: m.name, state: m.state, items: e?.items ?? [], ...(e?.claims && { claims: e.claims }),
			...(e ? { now: e.now, src: e.src, ...(e.count ? { count: e.count } : {}), ...(e.who ? { who: e.who } : {}), lineChangedSecondsAgo: Math.max(0, Math.round((now - e.updated) / 1000)), ...(m.state === "idle" && !m.paneWorking && !m.commanding && m.duty !== "standing" && now - e.updated > STALE_MS ? { stale: true as const } : {}) } : {}), ...(m.cwd ? { cwd: m.cwd } : {}),
		};
	});
	const gone = entries.filter((e) => !mains.some((m) => m.session === e.session) && (o.keepEnded || now - e.updated <= ENDED_MS)).map((e): LocalRow => ({
		session: e.session, workspace: "", tab: "", main: "", state: "ended", now: e.now, items: e.items, src: e.src, ...(e.count ? { count: e.count } : {}), ...(e.who ? { who: e.who } : {}), lineChangedSecondsAgo: Math.max(0, Math.round((now - e.updated) / 1000)),
	}));
	return [...live, ...gone];
}

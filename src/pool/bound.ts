import type { Remote } from "@weihung1017/work-store/rules";
import type { Item, ItemSource } from "./rule.ts";

// A pool record bound to a remote ticket (docs/specs/2026-12-11-work-store.md §13.2, §13.3): what the record's `remote` says of the ticket, whether the ticket is free at the source, and whether a record sb
// held was ended by someone else. Pure: no IO (tests/pure-imports.test.ts).

/** The ticket facts of a record's `remote` as the `Item` view carries them: its id, `cache.{type, mine, assignee, priority}` and `created`, each only when it has its type. */
export function sourceOf(r: Remote): ItemSource {
	const c = r.cache ?? {}, created = typeof r.created === "string" ? Date.parse(r.created) : NaN;
	return { id: r.id, ...(typeof c.type === "string" ? { type: c.type } : {}), ...(typeof c.priority === "number" ? { priority: c.priority } : {}), ...(typeof c.assignee === "string" ? { assignee: c.assignee } : {}), ...(typeof c.mine === "boolean" ? { mine: c.mine } : {}), ...(Number.isFinite(created) ? { created } : {}) };
}
/**
 * Whether the record is free at its source (§13.2): bound to nothing, or a ticket still `unstarted` that nobody is assigned or that is the user's (`mine: true`, which ttt 4.2 writes). Started or later,
 * completed or canceled before a sync ends it, an unknown or missing type, someone else's, or an assignee whose `mine` is unknown (a cache ttt 4.1 wrote) is taken (the boss, Q1:
 * 「已開始的都算，加上指派給別人的待辦」).
 */
export const sourceFree = (it: { source?: ItemSource }): boolean => !it.source || (it.source.type === "unstarted" && (it.source.assignee === undefined || it.source.mine === true));
/** The refusal of a ticket record to a claim of the pool's own: a ticket is taken through pi-team-work, which claims it at the source first (shared-pool §5). */
export const boundRefusal = (it: Pick<Item, "id"> & { source: ItemSource }) => `pool item ${it.id} is the record of ticket ${it.source.id}; take it with team_work start ${it.source.id}, which claims it at the source first`;
/**
 * A record sb held (a session's sidecar claim or a push to a device) that someone else ended (§13.3): dropped, or `done` by the remote's sync. sb's own done (a holder's completed copy, `pool done`, a device's
 * done report) writes `last` at the end's own time and clears a claim, so it is never one.
 */
export const endedElsewhere = (it: Item): boolean => (it.claim !== undefined || it.away !== undefined) && (it.state === "dropped" || (it.state === "done" && !(it.last?.outcome === "done" && it.last.at === it.history.at(-1)?.at)));

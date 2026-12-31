import { repoName } from "../link/pool.ts";
import { withHistory, type Item } from "./rule.ts";
import { updateItem } from "./store.ts";

interface Actor { by: string; now: number; why?: string; tower?: boolean; todos?: readonly Record<string, unknown>[] }

/** A replacement is an explicit reference in a live todo, not a shared word in two titles or the caller's assertion in `why`. */
function replacement(it: Item, actor: Actor) {
	if (it.state !== "open" || it.kind !== "once" || it.dispatch || it.from || it.device || it.foreign || it.forUser || it.for && it.for.session !== actor.by) return;
	return actor.todos?.find(t => (t.status === "pending" || t.status === "in_progress") && t.metadata && typeof t.metadata === "object" && "replacesPool" in t.metadata && t.metadata.replacesPool === it.id);
}

/** The caller checks the tower's workspace or the main's project. Recheck the item and the authority to retire it together under the store lock. */
export function tryDrop(dir: string, key: string, id: string, actor: Actor) {
	let warning: string | undefined;
	const next = updateItem(dir, key, id, undefined, it => {
		if (it.state === "done" || it.state === "dropped") return;
		if (it.from?.give) throw new Error('Ask the duty to withdraw this give.');
		let why = actor.why;
		if (!actor.tower && it.posted.by !== `session:${actor.by}`) {
			const todo = replacement(it, actor);
			if (!todo) throw new Error(`Pool item ${id} is dropped by its poster, a tower of the project, or the boss. For a one-off post nobody holds, its replacement main names it in an open todo's metadata.replacesPool.`);
			why = `replaced by #${todo.id}${why ? `: ${why}` : ""}`;
		}
		const away = it.away, remote = away?.remote, branch = it.device?.worker?.branch;
		if (it.state === 'sent' && branch && away && remote?.state === 'claimed' && remote.warnedBy !== actor.by) {
			const folder = `~/.herdr/worktrees/${repoName(it.project)}/${branch.replaceAll('/', '-')}`;
			warning = `Not dropped: this device last saw ${away.label} holding ${id}${remote.holder ? ` (${remote.holder})` : ''}, observed since ${new Date(remote.at).toISOString()}. Dropping stops the worker. Any uncommitted files stay on that box in the worktree of branch ${branch} (expected folder: ${folder}). Drop ${id} again to proceed anyway.`;
			return { ...it, away: { ...away, remote: { ...remote, warnedBy: actor.by } } };
		}
		return { ...it, state: "dropped", history: withHistory(it, { at: actor.now, what: "dropped", by: actor.by, ...(why && { why }) }) };
	});
	if (warning) throw new Error(warning);
	return next;
}

export function dropPost(dir: string, key: string, id: string, actor: Actor) {
	const next = tryDrop(dir, key, id, actor);
	if (!next) throw new Error(`Not dropped: ${id} is already closed or changed meanwhile`);
	const ticket=next.device?.give&&next.task.metadata?.ticket;
	return { text: `Dropped ${id}${ticket?`; ticket ${ticket} remains In Progress at the source`:''}${next.claim ? `; its holder ${next.claim.by.slice(0, 8)} is told once at the server's next look` : ""}.`, details: { item: id } };
}

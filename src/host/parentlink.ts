import { isAbsolute } from "node:path";

// The parent link of a launch with `item` (pi-todo-ledger CONTRACT.md, Nested ledger; its 2026-12-10 todo-anchor spec, sb section "Brief header"): sb sets PI_SUBAGENT_PARENT_ITEM and
// PI_SUBAGENT_PARENT_SESSION in the child's environment, both or neither, and prepends one block to its task, the child's read-only view of the parent todo. The child's ledger writes `parent`
// from the variables; sb never writes the child's list.

export const HEADER_START = "Parent item (read-only; your list starts from it):", HEADER_END = "(end of the parent item)";
const SUBDIVIDE = "Your own todos only subdivide this item: create one only for a step smaller than it, with a check that covers that step. Working the whole item, create none and show this check.";

export interface ParentLink { item: string; session: string }
/** The link a launch gives its child: the parent todo (its uid, else `<session8>#<id>`) and the parent's session file, which must be absolute; none without both. */
export function parentLink(item: string | undefined, session: string | undefined): ParentLink | undefined {
	return item && session && isAbsolute(session) ? { item, session } : undefined;
}

/** The block before the child's task: the parent todo's subject, its check as the ledger renders it (`todo get`'s text), and the link. */
export function parentHeader(id: number, subject: string, rendered: string | undefined, link: ParentLink | undefined): string {
	return [HEADER_START, `#${id} ${subject.trim() || "(no subject)"}`, ...(rendered ? [rendered.trimEnd()] : []), ...(link ? [`parent: ${JSON.stringify({ session: link.session, item: link.item })}`] : []), SUBDIVIDE, HEADER_END].join("\n");
}
/** A task without the header a launch put before it (a fresh launch in place of a resume restates the original task). */
export function withoutHeader(task: string): string {
	if (!task.startsWith(`${HEADER_START}\n`)) return task;
	const end = task.indexOf(`\n${HEADER_END}`);
	return end < 0 ? task : task.slice(end + HEADER_END.length + 1).replace(/^\n+/, "");
}

/** The links noted for the launches about to start, by the run's name (its `PI_SUBAGENT_NAME`): a global slot, so a host kept across a /reload reads what the reloaded surface noted. */
const LINKS = Symbol.for("pi-straw-boss/parent-links"), KEEP_MS = 10 * 60_000;
const links = () => ((globalThis as Record<symbol, Map<string, ParentLink & { at: number }> | undefined>)[LINKS] ??= new Map());
/** Notes the link of the launch `name` (none: a launch of that name without one), for its launch script (`parentExports`). */
export function noteParent(name: string, link: ParentLink | undefined, now = Date.now()): void {
	const map = links();
	for (const [key, l] of map) if (now - l.at > KEEP_MS) map.delete(key);
	if (link) map.set(name, { ...link, at: now });
	else map.delete(name);
}
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** The exports of the parent link for the launch `command` names, taken once: both variables, or none. */
export function parentExports(command: string, now = Date.now()): string | undefined {
	const name = /(?:^|\s)PI_SUBAGENT_NAME='((?:[^']|'\\'')*)'/.exec(command)?.[1]?.replaceAll("'\\''", "'"), map = links(), l = name === undefined ? undefined : map.get(name);
	if (!l || name === undefined) return undefined;
	map.delete(name);
	return now - l.at > KEEP_MS ? undefined : `export PI_SUBAGENT_PARENT_ITEM=${q(l.item)} PI_SUBAGENT_PARENT_SESSION=${q(l.session)}`;
}

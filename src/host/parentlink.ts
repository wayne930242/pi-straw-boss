import { closeSync, openSync, readSync } from "node:fs";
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

/**
 * The links noted for the launches about to start, by the run's name (its `PI_SUBAGENT_NAME`): a global slot, so a host kept across a /reload reads what the reloaded surface noted. Two launches
 * may share a name (two resumes named "Resume"), so a name holds a list and a launch script takes the one its own first message names in its header (RV-F004): a launch without that header, and
 * a header sb did not note, link nothing.
 */
const LINKS = Symbol.for("pi-straw-boss/parent-links"), KEEP_MS = 10 * 60_000, HEAD_BYTES = 64 * 1024;
type Noted = ParentLink & { at: number };
const links = () => ((globalThis as Record<symbol, Map<string, Noted[]> | undefined>)[LINKS] ??= new Map<string, Noted[]>());
/** Notes the link of a launch named `name`, for its launch script (`parentExports`); none: nothing to note. */
export function noteParent(name: string, link: ParentLink | undefined, now = Date.now()): void {
	const map = links();
	for (const [key, list] of map) { const kept = list.filter((l) => now - l.at <= KEEP_MS); if (kept.length) map.set(key, kept); else map.delete(key); }
	if (link) map.set(name, [...(map.get(name) ?? []), { ...link, at: now }]);
}
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`, unq = (s: string) => s.replaceAll("'\\''", "'");
/** The first 64 KB of a launch's first message. */
function head(file: string): string {
	let fd: number | undefined;
	try { fd = openSync(file, "r"); const buf = Buffer.alloc(HEAD_BYTES); return buf.subarray(0, readSync(fd, buf, 0, HEAD_BYTES, 0)).toString("utf8"); } catch { return ""; } finally { if (fd !== undefined) closeSync(fd); }
}
/** The link the header of a first message names: the `parent:` line of the first parent-item block. */
function linkOf(text: string): ParentLink | undefined {
	const start = text.indexOf(`${HEADER_START}\n`), end = start < 0 ? -1 : text.indexOf(`\n${HEADER_END}`, start);
	const line = end < 0 ? undefined : text.slice(start, end).split("\n").find((l) => l.startsWith("parent: "));
	try { const l = line && (JSON.parse(line.slice("parent: ".length)) as Partial<ParentLink>); return l && typeof l.item === "string" && typeof l.session === "string" ? { item: l.item, session: l.session } : undefined; } catch { return undefined; }
}
/** The exports of the parent link for the launch `command` runs, taken once: both variables, or none. Its first message is the `@` file the command names. */
export function parentExports(command: string, now = Date.now()): string | undefined {
	const name = /(?:^|\s)PI_SUBAGENT_NAME='((?:[^']|'\\'')*)'/.exec(command)?.[1], list = name === undefined ? undefined : links().get(unq(name));
	const file = list?.length ? /(?:^|\s)'@((?:[^']|'\\'')*)'/.exec(command)?.[1] : undefined, link = file ? linkOf(head(unq(file))) : undefined;
	const at = link ? list!.findIndex((l) => l.item === link.item && l.session === link.session && now - l.at <= KEEP_MS) : -1;
	if (at < 0) return undefined;
	list!.splice(at, 1);
	return `export PI_SUBAGENT_PARENT_ITEM=${q(link!.item)} PI_SUBAGENT_PARENT_SESSION=${q(link!.session)}`;
}

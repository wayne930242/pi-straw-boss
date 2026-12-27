// A todo handed over with its work (pi-todo-ledger CONTRACT.md, "Hand a todo over"; docs/specs/2026-12-23-car-settle.md) is completed for its session, but the work rides on and can still come back. Until every link it went to has
// landed it holds what it blocks, as an open todo does, so each reader of `completed` that frees a dependent asks here. Pure, and free of Node: the page reads todos too.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const LINK = /^(?:(?:car|train|item|todo|ticket|release):\S+|wait:[a-f\d]{12})$/;
const spell = (token: string) => (token.startsWith("car:") ? token.toLowerCase() : token);
/** A car may be named by a shorter sha in one place than in another. */
export const sameLink = (a: string, b: string): boolean => a === b || (a.startsWith("car:") && b.startsWith("car:") && (a.startsWith(b) || b.startsWith(a)));
/** The links of a value that holds nothing else, else none. */
export function linksIn(value: unknown): string[] {
	if (typeof value !== "string") return [];
	const links = value.trim().split(/\s+/).map(spell);
	return links.every((l) => LINK.test(l)) ? [...new Set(links)] : [];
}
/** The links a completed todo was handed over to that have not landed as far as its list knows. */
export function ridingLinks(task: unknown): string[] {
	if (!isObject(task) || task.status !== "completed" || !isObject(task.handedOver)) return [];
	const settled = (Array.isArray(task.settled) ? task.settled : []).flatMap((s) => (isObject(s) && typeof s.link === "string" ? [spell(s.link)] : []));
	return linksIn(task.handedOver.to).filter((link) => !settled.some((s) => sameLink(s, link)));
}
/** Where a handed-over todo went, in the words of whoever took it. */
export const handedLine = (task: unknown): string | undefined => (isObject(task) && task.status === "completed" && isObject(task.handedOver) && typeof task.handedOver.line === "string" && task.handedOver.line.trim() ? task.handedOver.line.replace(/\s+/g, " ").trim().slice(0, 120) : undefined);

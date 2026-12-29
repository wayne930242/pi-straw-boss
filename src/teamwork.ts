import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
type Registry = Pick<ExtensionAPI, "getAllTools">;
export const hasTeamWork = (pi: Registry): boolean => pi.getAllTools().some(({ name }) => name === "team_work");
/** The lead's daily look at tickets nobody works (docs/specs/2026-12-24-claims.md): only for a `team_work` whose schema has the action, which pi-team-work 0.7.0 lacks. */
export const CLAIMS_LINE = "- Once a day read `team_work` `claims`, tickets nobody works; if empty or unchanged, do nothing.\n";
export function claimsLine(pi: Registry): string {
	const { parameters } = pi.getAllTools().find(({ name }) => name === "team_work") ?? {};
	const { action } = (parameters as { properties?: { action?: { enum?: unknown } } } | undefined)?.properties ?? {};
	return Array.isArray(action?.enum) && action.enum.includes("claims") ? CLAIMS_LINE : "";
}
/** The tickets the open todos are bound to (`metadata.ticket`), once each; none while no `team_work` tool is registered. */
export function boundTickets(pi: Registry, tasks: readonly Record<string, unknown>[] = []): string[] {
	const ids = new Set<string>();
	for (const { status, metadata } of hasTeamWork(pi) ? tasks : []) {
		if (status !== "pending" && status !== "in_progress") continue;
		if (metadata && typeof metadata === "object" && "ticket" in metadata && typeof metadata.ticket === "string" && metadata.ticket.trim()) ids.add(metadata.ticket.trim());
	}
	return [...ids];
}
export const ticketsLine = (ids: readonly string[]): string => (ids.length ? ` Its tickets: ${ids.join(", ")}. The next session is the same owner: write their state, head and next step in the handoff; no tracker post is needed (team_work handoff is for another user or machine).` : "");
export const ticketHandoff = (pi: Registry, tasks: readonly Record<string, unknown>[] = []): string => ticketsLine(boundTickets(pi, tasks));

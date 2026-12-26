import type { Mark } from "../src/netdata.ts";
import type { Activity, Unit as Facts } from "./composer.ts";
import { activityKind } from "./unitstate.ts";
import { liveNote } from "./unitwords.ts";
import { closed } from "./scene.ts";

export const wakeOf = (service?: { state: string; run?: unknown; allyRuns: unknown[]; conversation?: { closing?: boolean }; bossIn?: unknown }): Pick<Facts, "wakes" | "held" | "conversation" | "allyLive" | "eventRun"> => ({ eventRun: Boolean(service?.bossIn && !service.conversation), wakes: Boolean(service), held: service?.state === "held", conversation: Boolean(service?.conversation && !service.conversation.closing), allyLive: Boolean(service?.allyRuns.length && !service.run) });

type U = { commandHolder?: string; compact?: Facts["compact"]; role?: string; control?: boolean; ended?: boolean; note?: string; pending?: { answer?: unknown }; service?: Parameters<typeof wakeOf>[0] & { headless?: boolean } };
export const composerUnit = (u: U | undefined, { name, mk, state, online, away, role, head, ctx, soon }: { name: string; mk: Mark; state?: string; /** It left the net a moment ago and may go on in a new session (agent.ts). */ soon?: boolean; online: boolean; away?: boolean; role?: string; head?: boolean; ctx?: number }): Facts => ({ name, control: Boolean(u?.control), live: !closed(u, state) || Boolean(soon), ...(soon ? { soon } : {}), mark: mk, online, away, answerable: Boolean(u?.pending?.answer), ...wakeOf(u?.service ?? (head ? { state: "absent", allyRuns: [] } : undefined)), head: Boolean(head), ...(head && u?.commandHolder && { commandHolder: u.commandHolder }), ...(u?.service?.headless ? { headless: true } : {}), activity: activityOf(u, state, mk), ally: !u && (role === "ally" || role === "run"), run: !u && role === "run", commands: Boolean(u?.control && !u.service && !head && u.role !== "tower" && u.role !== "head"), ctx, ...(u?.compact ? { compact: u.compact } : {}) });
/** The ring follows the original note even when the line says only that the unit waits or failed. */
export function activityOf(u: U | undefined, state: string | undefined, mk: Mark): Activity | undefined {
	const text = liveNote(u, state, mk);
	return text ? { text, mark: mk, kind: activityKind(u?.note) } : undefined;
}

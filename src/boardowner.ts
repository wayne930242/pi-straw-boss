import { clean } from "./boardtext.ts";
import { liveMains } from "./boardread.ts";
import type { Pane, Session } from "./herdr.ts";
import type { Ask } from "./host.ts";
import { queueActivities } from "./queued.ts";
import { type Live, type OwnerAnswer, ownerLines, ownerQuery } from "./owner.ts";
import { lookupOwners } from "./ownersources.ts";

// A pi session's side of the owner lookup (docs/specs/2026-12-09-owner-lookup.md §2): `board_read {ticket}` (section `owners`) and `/boss owner <id>` ask the sb server's `owner`, which holds the car book. When no server answers,
// the session reads the files of this computer itself, with its own look of the net, and says the cars are unknown.

export interface OwnerSide { ask?: Ask | undefined; stateDir: string; now: number; net(): Promise<{ sessions: Session[]; ps: Pane[] }> }

/** The answer for `ticket`; a refused id throws with the allowed form. */
export async function ownersFor(ticket: unknown, d: OwnerSide): Promise<OwnerAnswer> {
	const q = ownerQuery(ticket);
	if ("refusal" in q) throw new Error(q.refusal);
	const r = await d.ask?.({ cmd: "owner", ticket }, { start: "never" }).catch(() => undefined); // A clipped id is not proof for an outbound query.
	if (r?.ok) return (({ ok: _ok, ...a }) => a as unknown as OwnerAnswer)(r);
	// A server of an older build answers `unknown command owner`: the files are read here, as when none runs.
	const why = r && /unknown command/.test(String(r.error)) ? "the sb server runs an older pi-straw-boss" : "sb server not running", net = await d.net().catch(() => undefined);
	const live = net ? new Map<string, Live>(liveMains(net, d.now, (t) => clean(t, 40), [], queueActivities(d.stateDir, d.now)).map((m) => [m.session, { name: m.name, state: m.state, workspace: m.workspace, tab: m.tab }])) : undefined;
	return lookupOwners(q, { stateDir: d.stateDir, now: d.now, carsWhy: why, ...(live ? { live } : { netWhy: "this session could not read the net" }) });
}
/** `/boss owner <id>`: the CLI's lines, or how to ask. */
export const bossOwner = async (args: string, d: OwnerSide): Promise<string> => (args.trim() ? ownerLines(await ownersFor(args.trim(), d)).join("\n") : "Usage: /boss owner <ticket id>, such as /boss owner ABC-123: local owners and trusted peers' replies for one ticket. Check again in 5 seconds for pending replies.");

import { type Hit, sameTicket } from "../owner.ts";
import { whereOf } from "../server/carplace.ts";
import { shipSlips } from "../ship/fate.ts";

/** The ship entries that name the ticket (docs/specs/2027-01-01-ship-registry.md), as the cars they stand for; the list itself says more (`/boss ship`). */
export function shipHits(stateDir: string, key: string): Hit[] {
	const slips = shipSlips(stateDir), named = slips.filter((s) => s.tickets.some((t) => sameTicket(t, key)));
	return named.filter((s) => named.findLast((t) => t.project === s.project && t.branch === s.branch) === s).flatMap((s): Hit[] => {
		const is = whereOf(s, slips)?.is, [relation, state] = is === "landed" ? ["landed", "merged"] as const : is === "back" ? ["returned", "back"] as const : ["waiting", "ready"] as const;
		return [{ kind: "car", relation, match: "ticket", session: s.from, app: s.app, head: s.head, state, at: Date.parse(s.life!.file.states.at(-1)!.at), evidence: [{ source: "ship", state }] }];
	});
}

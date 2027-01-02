import { createHash } from "node:crypto";
import type { Body, Pressed } from "./events.ts";
import type { State } from "./fold.ts";
import { type Asks, place, targetsOf, yesFor } from "./targets.ts";

// His yes to a target (docs/specs/2027-01-01-ship-registry.md, "His yes to a target"): what he is asked, and the event that a press on the page, on sb's card (server/shipcard.ts) or `/boss ship on` writes. Each yes is to the very commands he saw, and to what each target waits for.

/** What he is asked at once. `id` changes with the targets, their names, the commands in it and what they wait for. `was`: he allowed another `after` last, or none. */
export interface Question { id: string; asks: { target: string; name: string; why: Asks; command: string; before?: string; after?: string; was?: { after?: string }; since: number }[] }
/** New and changed commands together, and each target that no longer asks him by itself: from that yes on versions reach a customer without him. */
export function questions(s: State): Question[] {
	const all = Object.entries(targetsOf(s)).flatMap(([target, t]) => {
		const why = yesFor(s, target, t), p = place(s, target);
		return why ? [{ target, name: t.name, why, command: t.deploy!, ...(p.allowed !== undefined && p.allowed !== t.deploy ? { before: p.allowed } : {}), ...(t.after ? { after: t.after } : {}), ...(p.allowed !== undefined && p.allowedAfter !== t.after ? { was: p.allowedAfter === undefined ? {} : { after: p.allowedAfter } } : {}), since: p.wants?.at ?? s.onAt ?? 0 }] : [];
	});
	const free = all.filter((x) => x.why === "asked-before"), rest = all.filter((x) => x.why !== "asked-before");
	return [...(rest.length ? [rest] : []), ...free.map((x) => [x])].map((asks) => ({ id: `y${createHash("sha256").update(JSON.stringify(asks.map(({ since: _since, ...x }) => x))).digest("hex").slice(0, 12)}`, asks }));
}
export const yesTo = (q: Question, mark: Pressed = {}): Extract<Body, { ev: "allow" }> => ({ ev: "allow", id: q.id, targets: q.asks.map((x) => ({ target: x.target, deploy: x.command, ...(x.after === undefined ? {} : { after: x.after }) })), ...mark });

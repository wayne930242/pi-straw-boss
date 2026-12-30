import { nextOf, type Place, standsFor } from "../src/agentline.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";
import { type Row, unitsOf } from "./units.ts";

// The page's side of "the agent is the unit" (docs/specs/2026-12-24-ade.md §3): the server says of each session where in which agent's line it stands (server/agents.ts), and here is asked in which session an agent goes on.
// It is only where the page looks and where unsent words lie. Every write names its session, and the server refuses one that is no longer in its pane.

type At = { view: "session"; ws: string; key: string };
/** Where each session the page was told about stands, a session that left the net too; one that is not here is the first of its own agent. */
const line = new Map<string, Place>();
/** Where each agent was last, for a page that is on it while no session stands for it. */
const places = new Map<string, At>();
/** When each main left the net. */
const left = new Map<string, number>();
let net: Net | undefined;
const placeOf = (key: string): Place => line.get(key) ?? { agent: key, step: 0 };
/** The id of the agent a session is part of: its address and its row stay while its sessions change. */
export const agentOf = (key: string): string => placeOf(key).agent;
/** Every snapshot comes here first (pagecore.ts). */
export function learn(next: Net) {
	const units = unitsOf(next).map((r) => r.unit as Unit), here = new Set(units.map((u) => u.key));
	for (const { unit } of net ? unitsOf(net) : []) if ((unit as Unit).role === "main" && !here.has(unit.key)) left.set(unit.key, Date.now());
	for (const key of here) left.delete(key);
	net = next;
	for (const { agent, step = 1, from } of units) if (agent && from) line.set(from, { agent, step: step - 1 });
	for (const { key, agent, step = 1 } of units) agent ? line.set(key, { agent, step }) : line.delete(key);
}
const live = () => (net ? unitsOf(net) : []).filter((r) => !r.sub).map((row) => ({ row, key: row.unit.key, ...placeOf(row.unit.key) }));
const at = (x?: { row: Row }): At | undefined => x && { view: "session", ws: x.row.base.id, key: x.row.unit.key };
/** Where the route `a/<agent>` is now: the session that stands for the agent, else the last one that did. */
export function sessionOf(named: string): At | undefined {
	if (!net) return undefined;
	const { agent } = placeOf(named), now = at(standsFor(agent, live()));
	if (now) places.set(agent, now);
	return now ?? places.get(agent) ?? { view: "session", ws: "", key: agent };
}
/** The session in which the agent of `key` goes on, once `key` has left the net: until then the one that hands over keeps its page and its words. */
export const goesOn = (key: string): At | undefined => (net && unitsOf(net).some((r) => r.unit.key === key) ? undefined : at(nextOf(placeOf(key), live())));
/** A rotation names its successor seconds after the session before it has left. */
const SOON_MS = 20_000;
/** For how many ms more a main that left the net may still go on in a session nobody has named yet: its box stays open meanwhile. */
export const soon = (key: string): number => (goesOn(key) ? 0 : Math.max(0, (left.get(key) ?? -SOON_MS) + SOON_MS - Date.now()));

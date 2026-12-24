import type { Net, Unit } from "../src/contracts/snapshot.ts";
import { unitsOf } from "./units.ts";

// The page's side of "the agent is the unit" (docs/specs/2026-12-24-ade.md §3): the server says of each session which agent it is part of (server/agents.ts), and here is asked in which session an agent goes on.
// It is only where the page looks and where unsent words lie. Every write names its session, and the server refuses one that is no longer in its pane.

type At = { view: "session"; ws: string; key: string };
/** The agent of each session the page was told about that is not an agent of its own: a session that left the net is still known by it. */
const agents = new Map<string, string>();
/** Where each agent was last, for a page that is on it while no session stands for it. */
const places = new Map<string, At>();
let net: Net | undefined;
export const agentOf = (key: string) => agents.get(key) ?? key;
/** The agent of a session as an earlier load of the page knew it. */
export const recallAgent = (key: string, agent: string) => void (agents.has(key) || agents.set(key, agent));
/** Every snapshot comes here first (pagecore.ts). */
export function learn(next: Net) {
	net = next;
	for (const { unit } of unitsOf(next)) {
		const { key, agent, from } = unit as Unit;
		agent ? agents.set(key, agent) : agents.delete(key);
		if (agent && from && from !== agent) agents.set(from, agent);
	}
}
/** The session that stands for an agent: the last of its line, so the successor and not the one that hands over to it. */
function standing(agent: string): At | undefined {
	const mine = net ? unitsOf(net).filter((r) => !r.sub && agentOf(r.unit.key) === agent) : [], at = mine.filter((r) => !mine.some((x) => (x.unit as Unit).from === r.unit.key)).at(-1);
	return at && { view: "session", ws: at.base.id, key: at.unit.key };
}
/** Where the route `a/<agent>` is now: the session that stands for the agent, else the last one that did. The id of any session of the agent will do. */
export function sessionOf(named: string): At | undefined {
	if (!net) return undefined;
	const agent = agentOf(named), at = standing(agent);
	if (at) places.set(agent, at);
	return at ?? places.get(agent) ?? { view: "session", ws: "", key: agent };
}
/** The session that stands for the agent of `key`, when it is another one. */
export const laterOf = (key: string): At | undefined => ((at) => (at?.key === key ? undefined : at))(standing(agentOf(key)));
/** The session in which the agent of `key` goes on, once `key` has left the net: until then the one that hands over keeps its page and its words. */
export const goesOn = (key: string): At | undefined => (net && unitsOf(net).some((r) => r.unit.key === key) ? undefined : laterOf(key));

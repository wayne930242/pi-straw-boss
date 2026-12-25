// Who comes after whom among the sessions of an agent (docs/specs/2026-12-24-ade.md §3): the one rule, for the server (server/agents.ts) and the page (gui/agent.ts) alike.

/** Where a session stands: the agent it is part of, by the id of its first session, and how many sessions of it came before. */
export interface Place { agent: string; step: number }
/** The session in which an agent goes on after `at`: the one furthest along its line, and of two as far the one with the later id, whatever order they are read in. Never one that stands no further than `at`: an agent does not go back. */
export function nextOf<T extends Place & { key: string }>(at: Place, live: Iterable<T>): T | undefined {
	let best: T | undefined;
	for (const x of live) if (x.agent === at.agent && x.step > at.step && (!best || x.step > best.step || (x.step === best.step && x.key > best.key))) best = x;
	return best;
}
/** The session that stands for an agent now: any of its sessions will do. */
export const standsFor = <T extends Place & { key: string }>(agent: string, live: Iterable<T>): T | undefined => nextOf({ agent, step: -1 }, live);

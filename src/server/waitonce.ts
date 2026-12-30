import { createHash } from "node:crypto";

// One wait event goes to its device once (docs/specs/2026-11-24-capacity.md, box mains), whoever sends it: the first try by code, its retries (waitunsent.ts), or a tower run's `waitsOn.event` (runtools.ts).

/** What a sent wait is called when the ledger could not number it. */
export const UNNUMBERED = "a wait sb could not record";
const KEPT = 2000;
/** A wait's id on the wire, made from its event: a send repeated after a restart that forgot the first is one wait at the device, which takes an id once. */
export const wireIdOf = (identity: string, event: string) => createHash("sha256").update(`${identity}\n${event}`).digest("hex").slice(0, 32);

/** `held`: the `L<n>` the ledger has for an event. */
export function waitOnce(held: (ws: string, event: string) => string | undefined) {
	const went = new Set<string>(), turns = new Map<string, Promise<unknown>>(), key = (ws: string, event: string) => `${ws}\n${event}`;
	return {
		/** What the wait of `event` is called when it went, whether or not the ledger took it. */
		eventSent: (ws: string, event: string): string | undefined => held(ws, event) ?? (went.has(key(ws, event)) ? UNNUMBERED : undefined),
		/** The holder accepted the wait of `event`: from here on nobody sends it again, whatever becomes of its record. */
		took(ws: string, event: string): void {
			went.add(key(ws, event));
			for (const k of went) if (went.size > KEPT) went.delete(k); else break;
		},
		/** Runs `send` after every other send of the same event has ended. */
		inTurn<T>(ws: string, event: string, send: () => Promise<T>): Promise<T> {
			const k = key(ws, event), mine = (turns.get(k) ?? Promise.resolve()).then(send), settled = mine.then(() => undefined, () => undefined);
			turns.set(k, settled);
			void settled.then(() => { if (turns.get(k) === settled) turns.delete(k); });
			return mine;
		},
	};
}

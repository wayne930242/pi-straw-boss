import { createHash } from "node:crypto";
import { stamp } from "../header.ts";
import { confirmSend, DELIVERY_UNKNOWN } from "./confirmsend.ts";
import type { IntercomLike } from "./kit.ts";

// One message of the server to one session, taken once (docs/specs/2026-12-25-auto-alert.md): what the round tells the mains and what the boss answered. The caller keeps the message's id on disk before the send, so a server
// that restarts in the middle sends the same message under the same id: the broker answers a repeated id with what it did the first time, and the receiver drops one it has.

/**
 * `delivered`: this very session took it (confirmsend.ts). `unknown`: it may have it, so a retry keeps the id. `failed`: it does not have it, and the broker answers this id with that failure for an hour, so a retry
 * takes a new one. `offline`: the server has no intercom connection, so nothing was sent.
 */
export type Took = "delivered" | "unknown" | "failed" | "offline";

/** Four messages at a time, five seconds apart: 36 mains in under a minute, and no more turns starting at once than that. */
export const AT_ONCE = 4, PACE_MS = 5000;
/** A message that did not arrive is tried again this much later. */
export const RETRY_MS = 15_000;
/** One message's id, from what it is: a server that restarted before it knew what became of a send makes the same one again. */
export const messageId = (...parts: (string | number)[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

export const tellOnce = (client: () => IntercomLike | undefined, serverId: string, sleep?: (ms: number) => Promise<void>) => async (to: string, body: string, messageId: string, /** It is read at the receiver's next turn, and starts none. */ quiet = false): Promise<Took> => {
	const c = client();
	if (!c?.isConnected()) return "offline";
	const target = await c.listSessions().then((all) => all.find((s) => s.id === to) ?? null, () => undefined);
	if (target === undefined) return "offline";
	if (!target) return "failed";
	const text = stamp({ from: { name: "straw boss", id: serverId, role: "session" }, kind: "auto_notice", scope: "session", to: [{ name: to, id: to, role: "session" }], reply: false }, body);
	try {
		const done = await confirmSend(c, target, messageId, () => c.send(to, { text, messageId, ...(quiet ? { noWake: true } : {}) }), sleep);
		return done.status === "sent" ? "delivered" : done.code === DELIVERY_UNKNOWN || done.code === "unconfirmed" || done.kept ? "unknown" : "failed";
	} catch {
		return "unknown"; // the client's send threw once it had the message
	}
};

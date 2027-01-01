import { randomUUID } from "node:crypto";
import type { IntercomLike } from "./kit.ts";
import { keepParked } from "./parkedsend.ts";
import type { Reply } from "../control.ts";
import { stamp } from "../header.ts";
import type { Net } from "../net.ts";
import { dirname } from "node:path";
import { tryDrop } from "../pool/drop.ts";
import { findItem, isItemId } from "../pool/store.ts";

// The head page's work board acts (docs/specs/2026-11-09-board-view.md, Server routes): `pool/drop {item}`. Clear (`board/clear`) went with the board line (docs/specs/2026-12-02-todo-pool.md §8, B3): a main's line is its todo list's,
// and a row leaves with its main's capacity file at quit. `tellVia` is the server's one-message tell, which the auto and capacity notices use.

export interface BoardPanelDeps {
	/** The board's folder. */
	dir: string;
	/** A fresh reading of the net with its board rows (the server's own, as the pages get it). */
	read(): Promise<Net>;
	/** One message to a live session, from the server; see `Told`. */
	tell(session: string, text: string): Promise<Told>;
}

/** What became of a notice: `delivered` (the writer's connection took it), `queued` (the broker holds it for a session that is not connected), `false` (not sent, failed, or no word on how). */
export type Told = "delivered" | "queued" | false;

const no = (status: number, error: string, reason: string): Reply => ({ status, body: { error, reason } });

export function createBoardPanel(d: BoardPanelDeps) {
	return {
		/** `pool/drop {item}` (docs/specs/2026-12-02-todo-pool.md, A9): the boss drops a pool item from the head page; it is never offered again. */
		async drop(json: Record<string, unknown>): Promise<Reply> {
			if (!isItemId(json.item)) return no(400, "bad_request", "Name the pool item to drop.");
			const found = findItem(dirname(d.dir), json.item), now = Date.now();
			if (!found) return no(404, "not_found", "No such pool item.");
			try {
				const done = tryDrop(dirname(d.dir), found.key, found.item.id, { by: 'boss', tower: true, now });
				return done ? { status: 200, body: { dropped: true } } : no(409, "refused", `That item is ${found.item.state} already.`);
			} catch (error) { return no(409, 'refused', (error as Error).message); }
		},
	};
}
export type BoardPanel = ReturnType<typeof createBoardPanel>;

/**
 * The server's way to tell a live session: one intercom message under a `board_clear` header (or the kind given, or a call's own `as`), from the server's own session id; `noWake` makes it a note the
 * session reads on its next turn (the job wire's `queued`). `delivered` only when the session's connection took it, `queued` when the broker holds it, `false` while it is not connected, when the send
 * fails, or when the broker says nothing of how. What the boss has paused is `queued` too: sb keeps the text until he continues (parkedsend.ts).
 */
export const tellVia = (client: () => Pick<IntercomLike, "isConnected" | "send" | "cancelMessage"> | undefined, serverId: string, stateDir: string, given: "board_clear" | "auto_notice" | "capacity_notice" | "car_notice" | "link_job" | "evidence_request" | "line_notice" = "board_clear") => async (to: string, text: string, as?: "capacity_grant" | "dispatch", o: { noWake?: boolean; item?: string; /** The same for every try of one message, so that a receiver drops a copy it has; else each send has its own. */ messageId?: string } = {}): Promise<Told> => {
	const kind = as ?? given;
	const c = client();
	if (!c?.isConnected()) return false;
	const message = stamp({ from: { name: "straw boss", id: serverId, role: "session" }, kind, scope: "session", to: [{ name: to, id: to, role: "session" }], reply: false, ...(o.item ? { item: o.item } : {}) }, text); // a queued dispatch offer carries its item (TD-F004)
	const sent = await c.send(to, { text: message, messageId: o.messageId ?? `${kind.replace("_", "-")}-${randomUUID()}`, ...(o.noWake ? { noWake: true } : {}) }).catch(() => undefined);
	if (sent) try { if (await keepParked(stateDir, c, to, serverId, message, sent)) return "queued"; } catch { return false; /* not kept: the broker alone would forget it */ }
	return sent?.delivered !== true ? false : sent.delivery === "socket_delivered" ? "delivered" : sent.delivery === "queued" ? "queued" : false;
};

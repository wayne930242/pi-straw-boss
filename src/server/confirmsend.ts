import type { IntercomLike } from "./kit.ts";

// A send of the sb server that must reach the one session it is for (FWD-F003/F005 of fix/forward-loss): a car slip's forward and a reply that settles one. The outbox (kit.ts) has already found that session by
// its id, but pi-intercom 0.19's client looks the target up again when the id has gone (by name, then prefix), and its broker hands a message for a session that just left to the one live session of the same name
// and folder (`findUniqueLiveSessionForDisconnectedSession`). Its `delivered` frame names no receiver (`writeDeliverySuccess`: messageId, delivery, retryable, outcomeKnown). The receiver's receipt does: the broker
// passes it on to the sender as `message_receipt` with `from` the receiving session's info, right after `delivered`, for every receiver that promised receipts (pi-intercom's sessions and the tower identities).
// pi-intercom is upstream, so sb checks here and does not change it.

/** How long a confirmed send waits for the receipt after `delivered`; one that comes from no session is checked by the target's identity after the send instead. */
export const RECEIPT_MS = 2000;
/** The wait for a receipt that has not come yet; unref'd, so it holds no process open. A test passes its own (createHeadlessKit `receiptWait`). */
export const receiptSleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref?.());

type Sent = Awaited<ReturnType<IntercomLike["send"]>>;
export interface Confirmed { id: string; status: "sent" | "failed"; code?: string; detail?: string; /** The broker keeps a queued copy it could not take back: the session may still get it. */ kept?: true }
/**
 * The code of a send pi-intercom did not deliver: `delivery_unknown` when the outcome is unknown, so the session may have it (pi-intercom says so: a receipt the broker never got, a broker that went; or the client's send threw
 * once it had it, kit.ts), else `delivery_failed`. A sender that keeps state for the message (the head's ask, MIDRUN5-F002) keeps it for an unknown one, whose retry goes under the same delivery id.
 */
export const DELIVERY_UNKNOWN = "delivery_unknown";
export const failedCode = (sent: Pick<Sent, "delivery" | "outcomeKnown">) => (sent.delivery === "unknown" || sent.outcomeKnown === false ? DELIVERY_UNKNOWN : "delivery_failed");
const epochOf = (session: unknown) => (session as { endpointEpoch?: unknown } | undefined)?.endpointEpoch;

/**
 * `send` (the client's send of request `requestId` to `target`, the session the outbox picked) counted only when `target` itself took it. A message the broker only queued (the session left before the send) is
 * withdrawn and fails; a receipt from any other session is a redirect and fails; with no receipt at all (a receiver of an older pi-intercom sends none) the target must still be the same live session after the send,
 * by its id and its endpoint epoch (none known is unconfirmed), and the receipts are read again after that look (FWD-F006). What remains open is a docs/how-it-works.md known limit: a redirected message has reached that other session, and a receiver without receipts is
 * trusted on the look after the send.
 */
export async function confirmSend(active: IntercomLike, target: { id: string }, requestId: string, send: () => Promise<Sent>, sleep: (ms: number) => Promise<void> = receiptSleep): Promise<Confirmed> {
	const from: string[] = [];
	let heard: (() => void) | undefined;
	const off = active.onBrokerMessage((m) => {
		const receipt = m.receipt as { messageId?: unknown } | undefined, by = m.from as { id?: unknown } | undefined;
		if (m.type === "message_receipt" && receipt?.messageId === requestId && typeof by?.id === "string") (from.push(by.id), heard?.());
	});
	try {
		const sent = await send();
		if (!sent.delivered) return { id: sent.id, status: "failed", code: failedCode(sent), detail: sent.reason ?? "Delivery failed" };
		if (sent.delivery === "queued") {
			const withdrawn = await (active.cancelMessage?.(sent.id) ?? Promise.resolve({ delivered: false })).then((x) => x.delivered, () => false);
			return { id: sent.id, status: "failed", code: "target_offline", ...(withdrawn ? {} : { kept: true as const }), detail: `Session "${target.id}" went offline before delivery; the broker's queued copy ${withdrawn ? "was withdrawn" : "could not be withdrawn and may reach it when it reconnects"}` };
		}
		const heardFrom = (): Confirmed | undefined => {
			const other = from.find((x) => x !== target.id);
			if (other) return { id: sent.id, status: "failed", code: "redirected", detail: `The broker handed it to session ${other}, not to ${target.id}: it did not reach the session it was for` };
			return from.length ? { id: sent.id, status: "sent" } : undefined;
		};
		if (!from.length) await Promise.race([sleep(RECEIPT_MS), new Promise<void>((resolve) => (heard = resolve))]);
		const early = heardFrom();
		if (early) return early;
		const now = (await active.listSessions().catch(() => [])).find((x) => x.id === target.id);
		// A receipt that came during the look counts as much as one before it: one from another session is a redirect (FWD-F006).
		const late = heardFrom();
		if (late) return late;
		const gone = `Session ${target.id} sent no receipt and is no longer the same live session after the send: the broker may have handed the message to another session`;
		if (!now) return { id: sent.id, status: "failed", code: "unconfirmed", detail: gone };
		// A live id alone proves nothing: a successor may carry it. The broker gives every session an endpoint epoch when it registers; without one on both sides nothing shows it is the same session.
		if (epochOf(target) === undefined || epochOf(now) === undefined) return { id: sent.id, status: "failed", code: "unconfirmed", detail: `Session ${target.id} sent no receipt, and no endpoint epoch shows it is the same live session after the send: the broker may have handed the message to another session` };
		return epochOf(now) === epochOf(target) ? { id: sent.id, status: "sent" } : { id: sent.id, status: "failed", code: "unconfirmed", detail: gone };
	} finally {
		off();
	}
}

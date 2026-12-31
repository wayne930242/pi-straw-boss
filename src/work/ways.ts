import { bodyOf, fieldsOf } from "../headerfields.ts";
import type { Item } from "../pool/rule.ts";
import { type Origin, runOwner } from "./piece.ts";
import { openPieces, passWork, pieceFor, recording, senderOf, takeWork } from "./store.ts";

// The ways work comes in, each with what the code holds of its sender (docs/specs/2026-12-31-remote-machines.md, "Where the sender comes from"). A way whose sender nobody recorded is `unknown`, never a guess.

const DEVICE = /^[a-z2-7]{26}$/;
/** The device a `link:<device>` names, the prefix possibly doubled. */
export const linkDevice = (id: string | undefined) => (id?.startsWith("link:") ? id.replace(/^(link:)+/, "") : undefined);

/** Who a pool item comes from: the device that sent it, else the session that posted it here, else the ticket it is bound to. */
export function itemOrigin(stateDir: string, it: Item): Origin {
	if (it.from) return { kind: it.from.give ? "give" : "item", device: it.from.device, team: it.from.team, ref: it.id };
	const by = it.dispatch?.requester.id ?? it.posted.by, device = linkDevice(by);
	if (device) return { kind: "message", device };
	const from = senderOf(stateDir, by.replace(/^session:/, "")), ticket = ticketOf(it);
	return from ?? (ticket ? { kind: "ticket", ref: ticket } : { kind: "unknown" });
}
const ticketOf = (it: Item) => { const t = it.source?.id ?? it.task.metadata?.ticket; return typeof t === "string" && t ? t : undefined; };

/** Called by the claim itself (pool/store.ts), so that no way to a claim is without it: `by` is a session, one that is only reserved (`opening`), or a script. */
export function takeItem(stateDir: string, it: Item, o: { by: string; now: number; opening?: number }): void {
	if (!recording(stateDir)) return;
	const owner = { kind: o.by.startsWith("script:") ? ("script" as const) : ("session" as const), id: o.by };
	const mine = pieceFor(stateDir, o.by), own = it.posted.by === o.by || it.posted.by === `session:${o.by}`;
	// What a session or a script posts and takes itself is work it has already: its item says when that is finished, and is no second sender.
	const origin = own ? (mine ? mine.parts[0]!.origin : { kind: "self" as const }) : itemOrigin(stateDir, it), ticket = ticketOf(it);
	takeWork(stateDir, { owner, part: { origin, title: it.task.subject, item: it.id, ...(ticket ? { ticket } : {}) }, now: o.now, ...(o.opening !== undefined ? { opening: o.opening } : {}) });
}

/** The text of an intercom message as pi keeps it in the session. */
export const mailOf = (message: unknown): { from: string; text: string } | undefined => {
	const m = message as { role?: string; customType?: string; details?: { from?: { id?: unknown }; message?: { content?: { text?: unknown } }; bodyText?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== "intercom_message" || typeof m.details?.from?.id !== "string") return undefined;
	const text = m.details.message?.content?.text ?? m.details.bodyText;
	return { from: m.details.from.id, text: typeof text === "string" ? text : "" };
};
/** Work the tower hands on for another session (`fwd-from`) joins the piece its new main has open, as a part of its sender's. */
export function takeForward(stateDir: string, me: string, mail: { from: string; text: string }, now: number): void {
	if (!recording(stateDir)) return;
	const f = fieldsOf(mail.text), from = f?.["fwd-from"];
	if (from && /^sb-(tower|head)/.test(mail.from) && f?.kind === "tower_reply") passWork(stateDir, { from, to: me, now, join: true });
}
/** Who a turn that a message began works for: the sender of the piece that wrote it; for a tower's, the one it writes for. */
export function mailOrigin(stateDir: string, mail: { from: string; text: string }): Origin {
	const f = fieldsOf(mail.text), device = /^remote:(.+)$/.exec(f?.origin ?? "")?.[1];
	if (/^sb-(tower|head)/.test(mail.from)) {
		if (device && DEVICE.test(device)) {
			const run = openPieces(stateDir).findLast((p) => p.owners.at(-1)!.kind === "run" && p.parts[0]!.origin.device === device);
			return run ? { ...run.parts[0]!.origin, parent: run.id } : { kind: "message", device };
		}
		return (f?.["fwd-from"] && senderOf(stateDir, f["fwd-from"])) || { kind: "unknown" };
	}
	// The server's own notices (capacity, a wait that ended) are the machine's, not a person's.
	return /^sb-server-/.test(mail.from) ? { kind: "self" } : senderOf(stateDir, mail.from) ?? { kind: "unknown" };
}
/** The messages an ally run takes: its piece, and one part for each. An answer of a session here is none: it belongs to work that has its piece already. */
export function takeRun(stateDir: string, workspace: string, run: string, items: readonly { id: string; device: string; team?: string | undefined; text: string; local?: unknown }[], now: number): void {
	for (const x of items) if (!x.local) takeWork(stateDir, { owner: { kind: "run", id: runOwner(workspace, run) }, part: { origin: { kind: "message", device: x.device, ...(x.team ? { team: x.team } : {}), ref: x.id }, title: bodyOf(x.text) }, now });
}

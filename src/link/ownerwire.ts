import { allyLabel } from "../boardauto.ts";
import { ticketField } from "../boardticket.ts";
import { CanonError, dec, enc, readStr, str } from "./canon.ts";

// Tower extension, ninth field. Probe and ready carry no ticket: caps announce a codec, not a peer's trust.
// `owner.listed`: this build also reads "on a list, not claimed"; an asker without it hears a plain no.
export const OWNER_CAP = "owner.point", OWNER_LIST_CAP = "owner.listed", OWNER_TAG = "owner", OWNER_MS = 5000;
export type PeerRelation = "doing" | "waiting" | "car";
/** `listed`: a main there has it on its list without a claim, which holds nobody up. */
export type PeerOwner = { hit: false; listed?: string } | { hit: true; relation: PeerRelation; name: string };
export interface OwnerReports { peers?: ({ device: string } & PeerOwner)[]; unknown?: { device: string; why: string }[] }
// Local only. An unresolved project yields not asked. A claim's five seconds include project resolution.
export interface OwnerScope { project: string | undefined; freshUntil?: number }
export interface OwnerPoint { read(): OwnerReports; done: Promise<OwnerReports> }
export interface OwnerSink { answer(ticket: string, project: string): Promise<PeerOwner | undefined>; sleep?(ms: number): Promise<void> }
export type OwnerWire = { id: string } & (
	| { op: "probe" | "ready" | "no" }
	| { op: "ask"; ticket: string }
	| { op: "yes"; relation: PeerRelation; name: string }
	| { op: "listed"; name: string });

export const singleTicket = (v: unknown): v is string => typeof v === "string" && ticketField(v).ticket === v;
function message([op, id, a, b, ...rest]: string[]): OwnerWire {
	if (id && /^[0-9a-f]{32}$/.test(id) && !rest.length) {
		if ((op === "probe" || op === "ready" || op === "no") && a === undefined) return { op, id };
		if (op === "ask" && singleTicket(a) && b === undefined) return { op, id, ticket: a };
		if (op === "yes" && (a === "doing" || a === "waiting" || a === "car") && b) return { op, id, relation: a, name: allyLabel(b, 40) || "?" };
		if (op === "listed" && a && b === undefined) return { op, id, name: allyLabel(a, 40) || "?" };
	}
	throw new CanonError("invalid owner point message");
}
export function encodeOwner(m: OwnerWire): Buffer {
	const fields = [m.op, m.id, ...(m.op === "ask" ? [m.ticket] : m.op === "yes" ? [m.relation, allyLabel(m.name, 40) || "?"] : m.op === "listed" ? [allyLabel(m.name, 40) || "?"] : [])];
	message(fields);
	return enc(...fields.map(str));
}
export function decodeOwner(bytes: Buffer): OwnerWire {
	if (bytes.length > 256) throw new CanonError("owner point message too long");
	return message(dec(bytes).map(readStr));
}

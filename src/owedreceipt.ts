// Delivery evidence on a pi branch. pi-intercom's intercom_sent often has only a display name;
// a delivered tool result and its own tool call, or the outbox result, retain the address across a rename.
import type { Owed } from "./owed.ts";
import { closedReply, type Dropped } from "./owed/closure.ts";

type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown) => typeof v === "string" && v ? v : undefined;
/** An intercom call of the last assistant message: a send's address and text, and for a reply (or a send with replyTo) the ask it answers, as the call named it. */
interface Send { to?: string; text?: string; reply?: true; replyTo?: string }
export type Sends = Map<string, Send>;

/** Only a confirmed delivery clears an item. For an ordinary send, keep the tool's requested address until its result arrives. */
export function applyReceipt(e: Json, open: Map<string, Owed & { seq: number }>, sends: Sends, last: number): Dropped | void {
	const byAddress = (to: string, mode: "exact" | "address" | "label", before = Infinity) => {
		// Duplicate names get a broker label ending in its full disambiguating id prefix (sometimes longer than eight).
		const prefix = mode === "label" ? / \(([\w.:-]{8,})\)$/.exec(to)?.[1] : undefined;
		const items = [...open.values()].filter((o) => !o.native && o.seq < before);
		let matches = items.filter((o) => o.from.id === to);
		if (!matches.length && mode !== "exact" && (prefix ?? to).length >= 8) matches = items.filter((o) => o.from.id.startsWith(prefix ?? to));
		if (!matches.length && mode === "label" && !prefix) matches = items.filter((o) => o.from.name?.toLowerCase() === to.toLowerCase());
		if (new Set(matches.map((o) => o.from.id)).size === 1) for (const o of matches) open.delete(o.id);
	};
	if (e.type === "custom" && isObject(e.data)) {
		const d = e.data, to = str(d.to);
		if (e.customType === "intercom_outbox_result" && d.status === "sent" && to) byAddress(to, d.extensionId === "pi-straw-boss" ? "exact" : "label");
		if (e.customType !== "intercom_sent" || !isObject(d.message)) return;
		const reply = str(d.message.replyTo), text = d.message.text;
		if (reply) open.delete(reply);
		// Extension sends have a separate outbox result. Tool sends have a delivered result keyed by toolCallId.
		// Don't also clear a different asker that used to have the display name in this receipt.
		else if (to && !d.extension && !(d.messageId && [...sends.values()].some((s) => s.text === text))) byAddress(to, "label");
		return;
	}
	const m = e.type === "message" && isObject(e.message) ? e.message : undefined;
	if (m?.role === "assistant") {
		sends.clear();
		for (const c of Array.isArray(m.content) ? m.content : []) if (isObject(c) && c.type === "toolCall" && c.name === "intercom" && typeof c.id === "string" && isObject(c.arguments) && (c.arguments.action === "send" || c.arguments.action === "reply")) {
			const a = c.arguments, replyTo = str(a.replyTo);
			sends.set(c.id, { to: a.cwd ? undefined : str(a.to), text: str(a.message), ...(a.action === "reply" ? { reply: true as const } : {}), ...(replyTo ? { replyTo } : {}) });
		}
		return;
	}
	if (m?.role !== "toolResult") return;
	const id = m.toolName === "intercom" ? str(m.toolCallId) : undefined, call = id ? sends.get(id) : undefined;
	if (id) sends.delete(id);
	const d = isObject(m.details) ? m.details : {};
	if (call && (call.reply || call.replyTo)) {
		const drop = closedReply(m, d, call, open);
		if (drop) return drop;
	}
	if (m.isError === true || d.error === true || d.delivered === false) return;
	if (m.toolName === "call_peer" && d.status === "sent" && typeof d.id === "string") byAddress(d.id, "exact", last < 0 ? Infinity : last);
	if (m.toolName === "call_tower" && (d.status === undefined || d.status === "sent")) for (const o of open.values()) if (o.tower && o.from.id === d.towerId) open.delete(o.id);
	if (m.toolName !== "intercom") return;
	if (typeof d.replyTo === "string") open.delete(d.replyTo);
	else if (call && d.delivered === true) {
		const to = call.to, label = str(d.recipientLabel);
		// For an id-addressed send the label may be unrelated to the name in the ask. For a name or cwd the broker supplies the resolved label.
		const address = to && (/^[\da-f]{8}[\da-f-]*$/i.test(to) || [...open.values()].some((o) => o.from.id === to || (to.length >= 8 && o.from.id.startsWith(to))));
		if (address) byAddress(to, "address", last);
		else if (label) byAddress(label, "label", last);
		else if (to) byAddress(to, "label", last);
	}
}

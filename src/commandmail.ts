import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandOwner } from "./seat.ts";
import { handovers, successorOf } from "./peertargets.ts";
import { fieldsOf, stampedBody } from "./headerfields.ts";

// The broker alone keeps messages. These marks contain no text: a receipt for the page and a fingerprint of what the receiving session must see.
export const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
export interface Receipt { dlv: string; from: string; to: string; name: string; at: number; hash: string; received?: number; pending?: string[] }
const folder = (dir: string) => join(dir, "command", "local");
const path = (dir: string, kind: string) => join(folder(dir), `${kind}.json`);
function save(dir: string, kind: string, data: Receipt) {
	mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
	const file = path(dir, kind), temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
	renameSync(temp, file);
}
function read(dir: string, kind: string): Receipt | undefined {
	try { return JSON.parse(readFileSync(path(dir, kind), "utf8")) as Receipt; } catch { return; }
}
/** The broker keeps a disconnected session's mailbox for 24 hours. Keep the proof at least that long, but not an ever-growing history of where the boss wrote. */
let pruned = 0;
function prune(dir: string, at: number) {
	if (at - pruned < 86_400_000) return;
	pruned = at;
	try {
		for (const name of readdirSync(folder(dir))) {
			if (!/^(in|out)-[a-f0-9]{16}\.json$/.test(name)) continue;
			const key = name.slice(0, -5), r = read(dir, key);
			if (r && at - r.at > 2 * 86_400_000) unlinkSync(path(dir, key));
		}
	} catch { /* Cleanup must not lose a send. */ }
}
/** Only the sender writes the index. The recipient updates its individual proof, even if the send has not returned yet. */
function outstanding(dir: string, key: string, index?: Receipt) {
	return (index?.pending ?? []).flatMap(id => {
		const r = /^[0-9a-f]{16}$/.test(id) && read(dir, `${key}-${id}`);
		return r && !r.received ? [r] : [];
	});
}
export function sending(dir: string, from: string, target: { id: string; name?: string }, text: string, at: number, head = false) {
	const mark: Receipt = { dlv: randomBytes(8).toString("hex"), from, to: target.id, name: target.name || target.id.slice(0, 8), at, hash: fingerprint(text) };
	const key = head ? "in" : "out";
	prune(dir, at);
	save(dir, `${key}-${mark.dlv}`, mark);
	return { dlv: mark.dlv, sent: () => {
		// A display write after delivery cannot be a failed send: the caller must not try the same message again.
		try {
			const last = read(dir, key), pending = outstanding(dir, key, last);
			pending.push(mark);
			save(dir, key, { ...(last && last.at > at ? last : mark), pending: pending.sort((a, b) => a.at - b.at).map(r => r.dlv) });
		} catch { /* unconfirmed on this page */ }
	} };
}
export function received(dir: string, me: string, event: unknown, now: number, name: string, accept: (text: string, at: number) => boolean) {
	const m = event as { customType?: string; details?: { from?: { id?: string }; message?: { content?: { text?: string } }; bodyText?: string } } | undefined;
	if (m?.customType !== "intercom_message") return;
	const text = m.details?.message?.content?.text ?? m.details?.bodyText;
	if (typeof text !== "string") return;
	const header = fieldsOf(text), dlv = header?.dlv;
	if (!dlv || !/^[0-9a-f]{16}$/.test(dlv) || !["command-in", "command-out"].includes(header?.scope ?? "")) return;
	const incoming = header!.scope === "command-in", key = `${incoming ? "in" : "out"}-${dlv}`, mark = read(dir, key), body = stampedBody(text);
	if (!mark || mark.received || body === undefined || mark.from !== m.details?.from?.id || mark.hash !== fingerprint(body)) return;
	// The broker can replace the old id by the same-named successor while a rotation is in flight.
	if (mark.to !== me && (!incoming || commandOwner(dir, now) !== me || successorOf(mark.to, handovers(dir), "") !== me)) return;
	if (incoming) {
		const owner = commandOwner(dir, now);
		if (!owner) return;
		if (owner !== me) {
			// Keep the same proof and timestamp. Move the address before sending, so the
			// second pi hook for this message cannot forward it a second time.
			save(dir, key, { ...mark, from: me, to: owner, name: owner.slice(0, 8) });
			return { forward: owner, dlv, text: body };
		}
		if (!accept(body, mark.at)) return;
	}
	save(dir, key, { ...mark, to: me, ...(incoming && name && { name }), received: now });
}
/** A parked tab accepted the kept batch by id under its revive lock. */
export function keptReceipt(dir: string, to: string, dlv: string, text: string, now: number) {
	if (!/^[a-f0-9]{16}$/.test(dlv)) return;
	const key = `out-${dlv}`, mark = read(dir, key);
	if (mark?.to === to && mark.hash === fingerprint(text) && !mark.received) save(dir, key, { ...mark, received: now });
}
export function latestReceipt(dir: string, key: "in" | "out") {
	const mark = read(dir, key);
	if (!mark || !/^[0-9a-f]{16}$/.test(mark.dlv)) return;
	const r = outstanding(dir, key, mark)[0] ?? read(dir, `${key}-${mark.dlv}`);
	return r && { name: r.name, at: r.at, received: !!r.received };
}

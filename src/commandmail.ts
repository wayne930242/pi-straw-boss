import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bodyOf, fieldsOf } from "./headerfields.ts";

// The broker alone keeps messages. These marks contain no text: a receipt for the page and a fingerprint of what the receiving session must see.
export const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
export interface Receipt { dlv: string; from: string; to: string; name: string; at: number; hash: string; received?: number }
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
/** One latest outgoing mark per recipient. Separate receipt marks keep an earlier delivery from erasing a later one. */
export function sending(dir: string, from: string, target: { id: string; name?: string }, text: string, at: number, head = false) {
	const mark: Receipt = { dlv: randomBytes(8).toString("hex"), from, to: target.id, name: target.name || target.id.slice(0, 8), at, hash: fingerprint(text) };
	const key = head ? "in" : "out";
	save(dir, `${key}-${mark.dlv}`, mark);
	return { dlv: mark.dlv, sent: () => save(dir, key, mark) };
}
export function received(dir: string, me: string, event: unknown, now: number) {
	const m = event as { customType?: string; details?: { from?: { id?: string }; message?: { content?: { text?: string } }; bodyText?: string } } | undefined;
	if (m?.customType !== "intercom_message") return;
	const text = m.details?.message?.content?.text ?? m.details?.bodyText;
	if (typeof text !== "string") return;
	const header = fieldsOf(text), dlv = header?.dlv;
	if (!dlv || !/^[0-9a-f]{16}$/.test(dlv) || !["command-in", "command-out"].includes(header?.scope ?? "")) return;
	const incoming = header!.scope === "command-in", key = `${incoming ? "in" : "out"}-${dlv}`, mark = read(dir, key), body = bodyOf(text);
	if (!mark || mark.from !== m.details?.from?.id || mark.to !== me || mark.hash !== fingerprint(body)) return;
	if (!mark.received) save(dir, key, { ...mark, received: now });
	return incoming ? { text: body, at: mark.at } : undefined;
}
export function latestReceipt(dir: string, key: "in" | "out") {
	const mark = read(dir, key);
	if (!mark || !/^[0-9a-f]{16}$/.test(mark.dlv)) return;
	const r = read(dir, `${key}-${mark.dlv}`);
	return r && { name: r.name, at: r.at, received: !!r.received };
}

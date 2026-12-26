import { type LoadedReply, type LoadedRow, TEXT_LIMIT } from "./contracts/loaded.ts";

// Intercom admits 16 KiB, including JSON escaping. Base64 carries any cut of the UTF-8 bytes.
// A reader belongs to exactly one outstanding request; a missing or reordered part fails it.
const WIDTH = 14_000, MAX = 128;
export interface LoadedPart { version: 1; type: "loaded-result"; bridgeId: string; reqId: string; index: number; last: boolean; data: string }
export const rowId = (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
export function sendParts(value: LoadedReply | undefined, send: (part: Pick<LoadedPart, "index" | "last" | "data">) => void) {
	const bytes = value && Buffer.from(JSON.stringify(value)).toString("base64");
	if (!bytes || bytes.length > MAX * WIDTH) return send({ index: 0, last: true, data: "" });
	for (let i = 0; i < bytes.length; i += WIDTH) send({ index: i / WIDTH, last: i + WIDTH >= bytes.length, data: bytes.slice(i, i + WIDTH) });
}
const count = (x: number) => Number.isSafeInteger(x) && x >= 0;
function valid(r: LoadedRow) {
	const t = r?.target;
	return rowId(r?.id) && count(r.tokens) && typeof r.name === "string" && (r.source === undefined || typeof r.source === "string") &&
		["user", "assistant", "result", "summary", "package", "skill", "rule", "extension"].includes(r.kind) &&
		(r.preview === undefined || (typeof r.preview === "string" && r.preview.length <= 400)) && (r.time === undefined || count(r.time)) &&
		(!t || (["rules", "skills", "packages"].includes(t.kind) && typeof t.name === "string" && (t.id === undefined || rowId(t.id)) &&
			(t.project === undefined || rowId(t.project)) && (t.folder === undefined || typeof t.folder === "string")));
}
export function readParts(full: boolean) {
	const pieces: string[] = [];
	return (p: LoadedPart): LoadedReply | undefined | "more" => {
		if (p.index !== pieces.length || pieces.length >= MAX || typeof p.last !== "boolean" || typeof p.data !== "string" || !p.data || p.data.length > WIDTH) return;
		pieces.push(p.data);
		if (!p.last) return "more";
		try {
			const v = JSON.parse(Buffer.from(pieces.join(""), "base64").toString()) as LoadedReply;
			if ("old" in v) return v.old === "pi" ? { old: "pi", ...(v.window && count(v.window) && { window: v.window }), ...(v.total !== undefined && count(v.total) && { total: v.total }), ...(v.at !== undefined && count(v.at) && { at: v.at }) } : undefined;
			if ("text" in v) return full && typeof v.text === "string" && v.text.length <= TEXT_LIMIT && typeof v.cut === "boolean" ? { text: v.text, cut: v.cut } : undefined;
			if (!full && count(v.total) && count(v.window) && v.window && (v.at === undefined || count(v.at)) && typeof v.estimated === "boolean" && (v.opening === undefined || v.opening === true) &&
				Array.isArray(v.groups) && v.groups.every(g => ["talk", "tools", "skills", "rules", "extensions", "rest"].includes(g.kind) && count(g.tokens) && Array.isArray(g.rows) && g.rows.every(valid))) return v;
		} catch { /* A parse error can quote the message. */ }
	};
}

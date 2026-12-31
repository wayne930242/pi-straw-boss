import { cutLine, type OriginKind, ORIGINS, PIECE_ID, TITLE_BYTES } from "../work/piece.ts";

// The list of its work that an unattended machine sends a granted device: the fourth field of `unit-status` (docs/specs/2026-12-31-remote-machines.md, "The report"), written only against `WORK_CAP`. It is JSON, as the reports are, and
// the reader trusts none of it: every field is checked and cut here, what does not fit is left out, and a row that names no piece counts in `more`. Its paths and names are for reading; nothing opens them. No pi imports.

export const WORK_CAP = "machine.v1";
/** The most bytes of a list, of its open rows, and of what a row names. */
export const WORK_BYTES = 48_000, WORK_ROWS = 40, WORK_ENDED = 100, ROW_PARTS = 8, ROW_SENDERS = 20, ROW_NAMES = 12, ROW_REFS = 100;
/** The ids a row keeps when the list is too long. */
const THIN_REFS = 20;
export const WORK_STATES = ["working", "monitoring", "asking", "idle", "parked", "away", "queued"] as const;
export type WireState = (typeof WORK_STATES)[number];
/** Who a part is from, as the machine knows it: the device, and the id of what came from it (the Mac finds its tab by that) or the ticket. `several`: it serves more than one thing of that device, each of them in the row's `refs`. */
export interface WireOrigin { kind: OriginKind; device?: string; ref?: string; several?: true }
export interface WireStays { folder?: string; branch?: string; head?: string; unpushed?: number; dirty?: number }
/** `refs`: the ids of all that the reader itself sent and that this piece serves, those of parts the row only counts too; `refsMore` counts those left out. An older sb sends no `refs` with an open row. */
export interface WireRow {
	id: string; parts: { title: string; by: WireOrigin }[]; partsMore?: number; project?: string; since: number; state: WireState; place?: number;
	helpers: { name: string; state: "working" | "idle" }[]; helpersMore?: number; commands: { name: string; since: number }[]; commandsMore?: number; stays?: WireStays; refs?: string[]; refsMore?: number;
}
/** `refs`, `refsMore`: as of an open row. */
export interface WireEnded { id: string; title: string; by: WireOrigin; refs: string[]; refsMore?: number; project?: string; since: number; at: number; how: "done" | "lost" }
/** `at`: the machine's clock when it wrote the list. `more`: open pieces that did not fit. `hidden`: those the reader may not see. `endedMore`: ended ones that did not fit. */
export interface WorkList { at: number; sb: string; can: string[]; rows: WireRow[]; more: number; hidden: number; ended: WireEnded[]; endedMore?: number }

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const line = (v: unknown, max: number): string | undefined => (typeof v === "string" ? cutLine(v.slice(0, max * 4), max) || undefined : undefined);
const TIME_MAX = 8.64e15;
const time = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= TIME_MAX ? Math.floor(v) : undefined);
const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? Math.min(v, 100_000) : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const some = <K extends string, T>(key: K, value: T | undefined): { [P in K]?: T } => (value === undefined ? {} : { [key]: value }) as { [P in K]?: T };
const DEVICE = /^[a-z2-7]{26}$/, REF = /^[A-Za-z0-9][A-Za-z0-9._:#/-]{0,127}$/, HEAD = /^[0-9a-f]{7,40}$/;
const ref = (v: unknown) => (typeof v === "string" && REF.test(v) ? v : undefined);

function originOf(v: unknown): WireOrigin {
	const kind = object(v) ? ORIGINS.find((k) => k === v.kind) : undefined;
	if (!object(v) || !kind) return { kind: "unknown" };
	return { kind, ...some("device", typeof v.device === "string" && DEVICE.test(v.device) ? v.device : undefined), ...some("ref", ref(v.ref)), ...(v.several === true ? { several: true as const } : {}) };
}
/** The ids of a row, and how many the sender left out or are left out here: with one missing, nobody can say that a thing is not in it. */
function refsOf(v: unknown, more: unknown): { refs: string[]; refsMore?: number } {
	const all = list(v), refs = [...new Set(all.slice(0, ROW_REFS).flatMap((r) => ref(r) ?? []))], valid = all.slice(0, ROW_REFS).filter((r) => ref(r) !== undefined).length, gone = (count(more) ?? 0) + all.length - valid;
	return { refs, ...(gone ? { refsMore: gone } : {}) };
}
function staysOf(v: unknown): WireStays | undefined {
	if (!object(v)) return undefined;
	const out: WireStays = { ...some("folder", line(v.folder, 300)), ...some("branch", line(v.branch, 200)), ...some("head", typeof v.head === "string" && HEAD.test(v.head) ? v.head : undefined), ...some("unpushed", count(v.unpushed)), ...some("dirty", count(v.dirty)) };
	return Object.keys(out).length ? out : undefined;
}
/** `total` counts what the sender left out and what is left out here. */
const cut = (v: unknown, max: number, more: unknown): [unknown[], number | undefined] => { const all = list(v), n = (count(more) ?? 0) + Math.max(0, all.length - max); return [all.slice(0, max), n || undefined]; };
function rowOf(v: unknown): WireRow | undefined {
	if (!object(v) || typeof v.id !== "string" || !PIECE_ID.test(v.id)) return undefined;
	const since = time(v.since), state = WORK_STATES.find((s) => s === v.state), [parts, partsMore] = cut(v.parts, ROW_SENDERS, v.partsMore), [helpers, helpersMore] = cut(v.helpers, ROW_NAMES, v.helpersMore), [commands, commandsMore] = cut(v.commands, ROW_NAMES, v.commandsMore);
	if (since === undefined || !state || !parts.length) return undefined;
	return {
		id: v.id, parts: parts.map((p) => ({ title: (object(p) && line(p.title, TITLE_BYTES)) || "", by: originOf(object(p) ? p.by : undefined) })), ...some("partsMore", partsMore), ...some("project", line(v.project, 100)), since, state,
		...(state === "queued" ? { place: Math.max(1, count(v.place) ?? 1) } : {}),
		helpers: helpers.flatMap((h) => { const name = object(h) ? line(h.name, 100) : undefined; return name ? [{ name, state: object(h) && h.state === "working" ? ("working" as const) : ("idle" as const) }] : []; }), ...some("helpersMore", helpersMore),
		commands: commands.flatMap((c) => { const name = object(c) ? line(c.name, 200) : undefined, at = object(c) ? time(c.since) : undefined; return name && at !== undefined ? [{ name, since: at }] : []; }), ...some("commandsMore", commandsMore),
		...some("stays", staysOf(v.stays)), ...(Array.isArray(v.refs) ? refsOf(v.refs, v.refsMore) : {}),
	};
}
function endedOf(v: unknown): WireEnded | undefined {
	if (!object(v) || typeof v.id !== "string" || !PIECE_ID.test(v.id)) return undefined;
	const since = time(v.since), at = time(v.at);
	if (since === undefined || at === undefined || (v.how !== "done" && v.how !== "lost")) return undefined;
	return { id: v.id, title: line(v.title, TITLE_BYTES) ?? "", by: originOf(v.by), ...refsOf(v.refs, v.refsMore), ...some("project", line(v.project, 100)), since, at, how: v.how };
}
const once = <T extends { id: string }>(rows: T[], seen: Set<string>) => rows.filter((r) => !seen.has(r.id) && seen.add(r.id));

/** The list in a machine's `unit-status`, or nothing when it is none: too long, no JSON, or without a time and a version. */
export function readWork(text: string): WorkList | undefined {
	if (Buffer.byteLength(text) > WORK_BYTES) return undefined;
	let v: unknown;
	try { v = JSON.parse(text); } catch { return undefined; }
	if (!object(v)) return undefined;
	const at = time(v.at), sb = typeof v.sb === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(v.sb) ? v.sb : undefined;
	if (at === undefined || !sb) return undefined;
	const seen = new Set<string>(), all = list(v.rows), rows = once(all.slice(0, WORK_ROWS).flatMap((r) => rowOf(r) ?? []), seen), done = list(v.ended), ended = once(done.slice(0, WORK_ENDED).flatMap((r) => endedOf(r) ?? []), seen);
	const endedMore = (count(v.endedMore) ?? 0) + done.length - ended.length;
	return {
		at, sb, can: list(v.can).flatMap((c) => (typeof c === "string" && /^[a-z]{1,20}$/.test(c) ? [c] : [])).slice(0, 16),
		rows, more: (count(v.more) ?? 0) + all.length - rows.length, hidden: count(v.hidden) ?? 0, ended, ...(endedMore > 0 ? { endedMore } : {}),
	};
}
export const writeWork = (w: WorkList) => JSON.stringify(w);

/** The list within `max` bytes: first the rows' further titles go (one stays for each sender), then all but 20 of a row's ids, then rows from the end, and last what ended. What went is counted. */
export function fitWork(w: WorkList, max = WORK_BYTES): WorkList {
	const size = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
	const key = (o: WireOrigin) => `${o.kind}\0${o.device ?? ""}`;
	const thin = (r: WireRow): WireRow => {
		const parts = r.parts.filter((p, i) => r.parts.findIndex((q) => key(q.by) === key(p.by)) === i), gone = r.parts.length - parts.length;
		return { ...r, parts, ...(gone || r.partsMore ? { partsMore: (r.partsMore ?? 0) + gone } : {}) };
	};
	const short = (r: WireRow): WireRow => (r.refs && r.refs.length > THIN_REFS ? { ...r, refs: r.refs.slice(-THIN_REFS), refsMore: (r.refsMore ?? 0) + r.refs.length - THIN_REFS } : r);
	let out: WorkList = { ...w, more: w.more + Math.max(0, w.rows.length - WORK_ROWS), rows: w.rows.slice(0, WORK_ROWS), ended: [] };
	for (const less of [thin, short]) if (size(out) > max - 40) out = { ...out, rows: out.rows.map(less) };
	// 40 bytes keep the counts from pushing it over.
	for (let bytes = size(out); out.rows.length && bytes > max - 40;) { const gone = out.rows.at(-1)!; bytes -= size(gone) + 1; out = { ...out, rows: out.rows.slice(0, -1), more: out.more + 1 }; }
	let room = max - 40 - size(out);
	const ended = w.ended.slice(0, WORK_ENDED).filter((r) => { room -= size(r) + 1; return room >= 0; }), left = (w.endedMore ?? 0) + w.ended.length - ended.length;
	return { ...out, ended, ...(left ? { endedMore: left } : {}) };
}

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clean, safeSession } from "./board.ts";
import { fieldsOf, bodyOf } from "./header.ts";
import { applyReceipt, isObject, str, type Sends } from "./owedreceipt.ts";
import { handedNote } from "./moments.ts";
import { DROPPED_ENTRY, isDrop, type Dropped } from "./owed/closure.ts";

// Owed replies (docs/specs/2026-11-30-topic-mains.md, Owed replies): an intercom ask that reached a main, or a message whose sb header says `reply=expected` (a tower's forward or handoff, any message marked reply), is
// owed (a tower's hand-off stamped `fwd-from` to that session, docs/specs/2026-12-02-tower-direct.md §4) until the main answers it, its asker supersedes it, or 24 hours pass. sb reads them from the main's own branch (no store of its own), reminds the main once at the start of a turn of each one an earlier
// turn ended without answering, and writes them to `<state>/owed/<session>.json` for the board and the tower's brief. A confirmed drop stays on the branch; the board file projects the open items and the reasons for recent drops.

export const OWED_MS = 24 * 3600_000;
export const OWED_MESSAGE = "straw-boss-owed";
/** A fork's entry on a branch (fork.ts, docs/specs/2026-11-30-boss-fork.md): `owed` names the replies the source handed over, `owes` the ones the new main took, each answered by a send to its asker. */
export const FORK_OWED_ENTRY = "straw-boss-fork";
export interface Owed { senderPid?: number; id: string; from: { id: string; name?: string }; at: number; text: string; /** An sb message of a tower: a call_tower to that tower answers it. A native ask is never one, even from a tower: pi-intercom answers it by its id. */ tower: boolean; /** A native intercom ask (pi-intercom's `expectsReply`), which `intercom reply` answers; else an sb message marked reply=expected, which pi-intercom has no reply for. */ native: boolean; /** An earlier turn ended with it unanswered. */ waited: boolean }

/** A scan of a branch, kept between turns (F012): the open items with the place each came at, the place of the last assistant message, how many entries it read, and the id of the last one. */
export interface OwedScan { drops: Map<string, Dropped>; open: Map<string, Owed & { seq: number }>; last: number; count: number; tip?: string; sends: Sends; /** The replies handed to a fork: never owed here again, wherever on the branch their message stands. */ handed?: Set<string> }
const idOf = (e: unknown) => (isObject(e) && typeof e.id === "string" ? e.id : undefined);

/**
 * The owed items of a branch. A delivered reply (owedreceipt.ts) clears a native ask by message id or an sb request by sender; a later message can supersede or retry one. A reply to one sender never clears another's
 * (F011). Past `OWED_MS` it lapses. `prior` is the last scan of the same branch: when the branch still holds what it read, only the entries after it are read; else the whole branch is read again.
 */
export function scanOwed(entries: readonly unknown[], me: string, now: number, prior?: OwedScan): OwedScan {
	const same = prior && prior.count <= entries.length && (prior.count === 0 || idOf(entries[prior.count - 1]) === prior.tip) && prior.tip !== undefined;
	// A resumed scan drops what lapsed since (review F012): an item past OWED_MS is never copied or walked again.
	const open = same ? new Map([...prior.open].filter(([, o]) => now - o.at <= OWED_MS).map(([k, o]) => [k, { ...o }])) : new Map<string, Owed & { seq: number }>();
	const drops = new Map(same ? [...prior.drops].filter(([, d]) => now - d.at <= OWED_MS) : []);
	const drop = (d: Dropped) => { drops.set(d.id, d); if (open.get(d.id)?.from.id === d.from) open.delete(d.id); };
	let last = same ? prior.last : -1;
	const handed = new Set(same ? prior.handed : []);
	const sends = new Map(same ? prior.sends : []);
	for (let i = same ? prior.count : 0; i < entries.length; i++) {
		const e = entries[i];
		if (!isObject(e)) continue;
		if (e.type === "custom_message" && e.customType === "intercom_message" && isObject(e.details) && isObject(e.details.message) && isObject(e.details.from)) {
			const m = e.details.message, from = { id: str(e.details.from.id) ?? "", ...(str(e.details.from.name) ? { name: str(e.details.from.name)! } : {}) };
			if (!from.id || from.id === me || typeof m.id !== "string") continue;
			for (const old of [m.supersedes, m.retryOf]) if (typeof old === "string") open.delete(old);
			const text = isObject(m.content) && typeof m.content.text === "string" ? m.content.text : "", head = fieldsOf(text);
			// Work a tower handed on for a session (`fwd-from`: docs/specs/2026-12-02-tower-direct.md §4) is owed to that session, answered with a send to it, to itself to nobody; only the broker's id says a tower sent it (towerroute-F001).
			const tower = m.expectsReply !== true && (head?.role === "tower" || from.id.startsWith("sb-tower-") || from.id.startsWith("sb-head")), forFrom = m.expectsReply !== true && (from.id.startsWith("sb-tower-") || from.id.startsWith("sb-head")) ? head?.["fwd-from"] : undefined;
			// A handoff (a tower's open, a successor's) expects the done report the work ends with, which the opener tracks: reminding it every turn would only ask for an early one.
			if ((m.expectsReply !== true && head?.reply !== "expected") || head?.kind === "handoff" || forFrom === me) continue;
			const at = [m.receiverReceivedAt, m.injectedAt, m.timestamp].find((t): t is number => typeof t === "number" && Number.isFinite(t)) ?? now;
			if (now - at > OWED_MS) continue; // lapsed already: never held, never walked again
			const body = bodyOf(text), note = forFrom ? `\n\n${handedNote(forFrom)}` : "";
			const pid = e.details.from.pid, senderPid = !forFrom && !tower && !m.crossMachine && e.details.from.trustedLocal === true && typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
			open.set(m.id, { id: m.id, ...(senderPid && { senderPid }), from: forFrom ? { id: forFrom } : from, at, text: clean(note && body.endsWith(note) ? body.slice(0, -note.length) : body, 120), tower: tower && !forFrom, native: m.expectsReply === true, waited: false, seq: i });
			continue;
		}
		if (e.type === "custom" && e.customType === FORK_OWED_ENTRY && isObject(e.data)) {
			for (const id of Array.isArray(e.data.owed) ? e.data.owed : []) if (typeof id === "string") handed.add(id);
			for (const r of Array.isArray(e.data.owes) ? e.data.owes : []) if (isObject(r) && typeof r.id === "string" && isObject(r.from) && typeof r.from.id === "string" && typeof r.at === "number" && now - r.at <= OWED_MS) open.set(r.id, { id: r.id, from: { id: r.from.id, ...(str(r.from.name) ? { name: str(r.from.name)! } : {}) }, at: r.at, text: clean(String(r.text ?? ""), 120), tower: r.tower === true, native: false, waited: false, seq: i });
			continue;
		}
		if (e.type === "message" && isObject(e.message) && e.message.role === "assistant") last = i;
		if (e.type === "custom" && e.customType === DROPPED_ENTRY && Array.isArray(e.data)) for (const d of e.data) if (isDrop(d) && now - d.at <= OWED_MS) drop(d);
		if (!open.size) { sends.clear(); continue; }
		const receipt = applyReceipt(e, open, sends, last);
		if (receipt) drop(receipt);
	}
	for (const id of handed) open.delete(id);
	for (const d of drops.values()) if (open.get(d.id)?.from.id === d.from) open.delete(d.id);
	return { open, drops, last, sends, count: entries.length, ...(idOf(entries.at(-1)) ? { tip: idOf(entries.at(-1))! } : {}), ...(handed.size ? { handed } : {}) };
}
/** The items of a scan, oldest first: those still within `OWED_MS`, each `waited` when an assistant message came after it. */
export const owedList = (scan: OwedScan, now: number): Owed[] => [...scan.open.values()].filter((o) => now - o.at <= OWED_MS).map(({ seq, ...o }) => ({ ...o, waited: scan.last > seq }));
export const owedOf = (entries: readonly unknown[], me: string, now: number): Owed[] => owedList(scanOwed(entries, me, now), now);

/** The reminder at the start of a turn: the items an earlier turn ended without answering. */
export function reminder(items: readonly Owed[], now: number): string | undefined {
	const due = items.filter((o) => o.waited);
	if (!due.length) return undefined;
	const age = (o: Owed) => `${Math.max(1, Math.round((now - o.at) / 60_000))} min ago`;
	return [
		`sb: you owe ${due.length === 1 ? "a reply" : `${due.length} replies`} to message${due.length === 1 ? "" : "s"} that asked for one:`,
		// F011: the way that reaches the asker. pi-intercom refuses a replyTo for a message that was no ask of its own, so an sb message marked reply=expected is answered by a send to its sender.
		...due.map((o) => `- ${clean(o.from.name ?? o.from.id, 40)} (${o.from.id.slice(0, 8)}), ${age(o)}: «${o.text}» (message ${o.id}): ${o.native ? `answer with intercom reply (replyTo: "${o.id}")` : o.tower ? "answer with call_tower" : `answer with intercom send (to: "${o.from.id}") without replyTo; this is an sb request, not an intercom pending ask`}`),
		"Answer each now, even to say you cannot; an ask lapses 24 h after it came.",
	].join("\n");
}

export const owedDir = (stateDir: string) => join(stateDir, "owed");
export interface OwedFile { v: 1; session: string; dropped?: Dropped[]; items: { from: string; at: number; text: string }[] }
/** The owed items of every session that wrote some, by session. */
export function readOwed(dir: string, now: number): Map<string, OwedFile["items"]> {
	let names: string[] = [];
	try { names = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { /* nothing owed */ }
	return new Map(names.flatMap((n) => {
		try {
			const raw = JSON.parse(readFileSync(join(dir, n), "utf8")) as OwedFile;
			if (raw?.v !== 1 || `${raw.session}.json` !== n || !Array.isArray(raw.items)) return [];
			const items = raw.items.filter((i) => typeof i?.from === "string" && typeof i.at === "number" && typeof i.text === "string" && now - i.at <= OWED_MS).map((i) => ({ from: clean(i.from, 40), at: i.at, text: clean(i.text, 120) }));
			return items.length ? [[raw.session, items] as const] : [];
		} catch { return []; }
	}));
}
export function writeOwed(dir: string, session: string, items: readonly Owed[], drops: Dropped[]): void {
	if (!safeSession(session)) return;
	const file = join(dir, `${session}.json`);
	if (!items.length && !drops.length) return void rmSync(file, { force: true });
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ v: 1, session, ...(drops.length && { dropped: drops }), items: items.map((o) => ({ from: o.from.name ?? o.from.id, at: o.at, text: o.text })) } satisfies OwedFile)}\n`, { mode: 0o600 });
	renameSync(temp, file);
}

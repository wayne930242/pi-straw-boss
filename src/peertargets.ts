import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import type { Pane, Session } from "./herdr.ts";
import { readRecords } from "./roles.ts";
import { readBack } from "./todo/readback.ts";

// call_peer's targets as sb finds them at the call (callpeer.ts; the boss, 2026-11-26: 「agent 在同一個 sb net 找彼此，應該都可以有語法糖包好吧？intercom 直接呼叫通常是備用的」). The reads here are the ones the
// targets need beyond the net reading: the last writer on the session's own branch, the handover marks of the role records, and a main's todo list from its session file. No pi imports.

/** The other sessions that wrote to this one since its last turn ended, newest first; where none did, the one that wrote last. A message may come while it works on another one's, so the newest alone may be the wrong one to answer. The server's notices ask for no answer. */
export function lastWriters(entries: readonly unknown[], me: string): { id: string; name?: string }[] {
	const found = new Map<string, { id: string; name?: string }>();
	for (let i = entries.length - 1, ended = false; i >= 0 && !(ended && found.size); i--) {
		const e = entries[i] as { type?: unknown; customType?: unknown; details?: { from?: { id?: unknown; name?: unknown } }; message?: { role?: unknown; stopReason?: unknown } } | null;
		if (e?.type === "message" && e.message?.role === "assistant" && e.message.stopReason === "stop") ended = true;
		if (e?.type !== "custom_message" || e.customType !== "intercom_message") continue;
		const from = e.details?.from;
		if (typeof from?.id === "string" && from.id && from.id !== me && !from.id.startsWith("sb-server-") && !found.has(from.id)) found.set(from.id, { id: from.id, ...(typeof from.name === "string" && from.name ? { name: from.name } : {}) });
	}
	return [...found.values()];
}

/** A pi session file's session id: pi names it `<timestamp>_<id>.jsonl`, and pi-intercom's id is pi's. */
export const fileId = (file: string) => basename(file, ".jsonl").split("_").pop()!;

/** Each main that handed over (roles.ts `handedOver`, written once its successor took the handoff), by session id: the successor's id. */
export function handovers(stateDir: string, records = readRecords(stateDir)): Map<string, string> {
	return new Map(records.flatMap(({ record }) => (record.role === "main" && record.handedOver ? [[fileId(record.file), record.handedOver.to] as const] : [])));
}
/** `id`, or the main its work went to by one handover after another; never `me` (a successor asking after the main it took over from gets that main). */
export function successorOf(id: string, handed: ReadonlyMap<string, string>, me: string, path?: string[]): string {
	for (let at = id, seen = new Set([id]); ;) {
		const next = handed.get(at);
		if (next === undefined || next === me || seen.has(next)) return at;
		path?.push(next); seen.add((at = next));
	}
}

/** An item key as the todo tool names one: a task's uid (`t_` and ten base32 characters), or `<session8>#<id>`. */
export function itemKey(of: string): { uid: string } | { session: string; id: number } | undefined {
	if (/^t_[a-z2-7]{10}$/.test(of)) return { uid: of };
	const m = /^([A-Za-z0-9._-]{1,64})#([1-9]\d{0,8})$/.exec(of);
	return m ? { session: m[1]!, id: Number(m[2]) } : undefined;
}

/** How far back a list is looked for. */
export const LIST_BYTES = 64 << 20;
/** The active branch's ledger, back to its checkpoint within the last 64 MB. A sibling in the window cannot supply a missing base. */
export function todoSnapshot(file: string): { tasks: { id: number; uid?: string }[] } | undefined {
	try { return readBack(file, s => s, LIST_BYTES).found; } catch { return undefined; }
}

const CHUNK = 1 << 20, MAX = 64 << 20;
/** What `read` finds in the whole lines at the end of a session file, looking further back (to 64 MB) while it finds nothing. */
export function fromTail<T>(file: string, read: (text: string) => T | undefined): T | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(file, "r");
		const size = fstatSync(fd).size;
		for (let span = Math.min(size, CHUNK); ; span = Math.min(size, span * 4)) {
			const buf = Buffer.alloc(span);
			if (readSync(fd, buf, 0, span, size - span) !== span) return undefined;
			const offset = span === size ? 0 : buf.indexOf(10) + 1;
			if (offset || span === size) {
				const data = read(buf.toString("utf8", offset));
				if (data !== undefined) return data;
			}
			if (span >= size || span >= MAX) return undefined;
		}
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** A live main as the selector sees it. */
export interface MainSeen { id: string; name: string; tab: { id: string; label: string }; file?: string }
export const mainsOf = (sessions: readonly Session[], ps: readonly Pane[]): MainSeen[] =>
	sessions.flatMap((s) => {
		const loc = s.herdrLocation, pane = ps.find((p) => p.pane_id === loc?.paneId);
		return pane?.tokens?.sb_role === "main" && loc?.tab ? [{ id: s.id, name: s.name ?? s.id, tab: { id: loc.tab.id, label: loc.tab.label }, ...(pane.agent_session?.value ? { file: pane.agent_session.value } : {}) }] : [];
	});
/** Item keys are reserved. Otherwise check session IDs, names and tabs together, counting distinct destinations after handovers. */
export function selectMains(of: string, mains: readonly MainSeen[], handed: ReadonlyMap<string, string>, me: string, knownIds: () => string[], snapshot = todoSnapshot): MainSeen[] | "ambiguous" {
	if (!of) return [];
	const key = itemKey(of), query = of.toLowerCase();
	if (key && "uid" in key) return mains.filter((m) => m.file && snapshot(m.file)?.tasks.some((t) => t.uid === key.uid));
	const byId = (id: string) => key ? id.startsWith(key.session) : id.toLowerCase() === query || (query.length >= 8 && id.toLowerCase().startsWith(query));
	const hits = new Set([...handed.keys()].filter(byId));
	for (const m of mains) if (byId(m.id) || (!key && (m.name === of || m.tab.id === of || m.tab.label === of))) hits.add(m.id);
	// A train, chatter or ended board row can rule out a prefix, never become a recipient or appear in the candidates.
	if (!key && hits.size) for (const id of knownIds()) if (byId(id)) hits.add(id);
	// Let the tool refuse self, even if the caller is the successor and the old main is still listed.
	const now = new Set([...hits].map((id) => id === me ? me : successorOf(id, handed, "")));
	const live = mains.filter((m) => now.has(m.id));
	return !key && live.length === 1 && now.size > 1 ? "ambiguous" : live;
}
/** Up to five candidates for a refusal: name, tab, and the first 8 of the id. */
export const candidates = (mains: readonly MainSeen[]) => mains.slice(0, 5).map((m) => `${m.name} (tab ${m.tab.label}, ${m.id.slice(0, 8)})`).join("; ") || "none";

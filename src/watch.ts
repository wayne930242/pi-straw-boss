import { stat } from "node:fs/promises";
import { pageThrough } from "./headhistory.ts";
import { type readers as makeReaders, PAGE, type Reader } from "./history.ts";
import { type EventReader, readerKey } from "./history/file.ts";
import { foundOf, stillReadable } from "./history/requests.ts";
import { lastLine } from "./items.ts";
import type { Found, Ref, RunDialog } from "./net.ts";

export { api, image } from "./history/requests.ts";

/** Only the box's operate hub has transcripts. A `t<id>` key is looked up here and nowhere else. */
export interface Transcripts { has(key: string): boolean; lookup(key: string): Found | undefined; list(query: URLSearchParams): Promise<{ status: number; body: unknown }> }
/** A tower's or the head's headless runs: the text the live run writes now, and the dialogs its runs wait on. */
export interface RunSide { live(): string; dialogs(): RunDialog[] }
export interface Hub { lookup(key: string): Found | undefined; workspace(id: string): Ref[]; readers: ReturnType<typeof makeReaders>; transcripts?: Transcripts; /** The runs behind a tower's or the head's key, under headless runs. */ run?(key: string): RunSide | undefined }
/** A sink that defers delivery checks the original managed file again, per key, before sending. */
export type Send = (event: string, data: unknown, current?: (key: string) => boolean) => void;
/** `refresh` runs after every net reading: it retries what could not attach yet and reports changes the file events missed. */
export interface Watch { refresh(): Promise<void>; stop(): void }
const refreshing = new WeakSet<object>();
/** Refreshes what a page watches and waits for none of it: a long conversation on a loaded computer takes minutes, and a net reading that waits for it holds every page and every answer (12/31: 577 s). A watch still at it is left to finish; the next reading asks again. */
export function refreshPages(watches: Iterable<Watch | undefined>, timed: Timed = (_part, work) => work()): void {
	for (const w of watches) if (w && !refreshing.has(w)) (refreshing.add(w), void timed("page", () => w.refresh()).catch(() => {}).finally(() => refreshing.delete(w)));
}
/** Runs one part of a net reading, and says so when it took long. */
export type Timed = <T>(part: "read" | "page" | "operate", work: () => Promise<T>) => Promise<T>;
export const SLOW_MS = 10_000;
export const timedParts = (slow?: (part: string, ms: number) => void, now: () => number = Date.now, over = SLOW_MS): Timed => async (part, work) => {
	const at = now();
	try { return await work(); } finally { const ms = now() - at; if (ms > over) slow?.(part, ms); }
};

interface Subscription { reader: Reader; file: string; guard?: EventReader; unsub(): void }

/** The newest page, then live changes. Losing the file releases the reader even when the key itself is still live. */
export function watchSession(hub: Hub, key: string, send: Send, { local = false }: { local?: boolean } = {}): Watch {
	let held: Subscription | undefined, signature: string | undefined, stopped = false, attaching = false;
	// A paired device never gets an approval card.
	let liveWas = "", dialogsWas = "[]";
	const runSide = () => {
		const side = hub.run?.(key);
		if (!side) return;
		const live = side.live(), dialogs = local ? JSON.stringify(side.dialogs()) : "[]";
		if (live !== liveWas) (liveWas = live), send("history", { key, items: [], live });
		if (dialogs !== dialogsWas) (dialogsWas = dialogs), send("history", { key, items: [], dialogs: JSON.parse(dialogs) as RunDialog[] });
	};
	const meta = (f?: Found) => ({ key, state: f ? (f.live ? "live" : "recent") : "unknown", successor: f?.successor, base: f?.base, name: f?.name, role: f?.role });
	function detach() {
		if (!held) return;
		held.unsub();
		hub.readers.release(held.file, held.guard);
		held = undefined;
	}
	async function refresh() {
		if (stopped || attaching) return;
		runSide();
		const found = foundOf(hub, key), sig = JSON.stringify(meta(found)), file = found?.file;
		if (held && !stillReadable(found, held.file, held.guard)) detach();
		if (!held && found && file) {
			attaching = true;
			try {
				const guard = found.guard, reader = hub.readers.acquire(file, guard), queued: unknown[] = [];
				let ready = false;
				const deliver = (data: unknown) => {
					if (stopped || held?.reader !== reader) return;
					if (!stillReadable(foundOf(hub, key), file, guard)) return detach();
					send("history", data, guard && (() => !stopped && stillReadable(foundOf(hub, key), file, guard)));
				};
				const unsub = reader.subscribe(change => {
					if (change.lost) return detach();
					if (ready) deliver({ key, ...change });
					else queued.push({ key, ...change });
				});
				held = { reader, file, guard, unsub };
				const { items, before } = await pageThrough(hub, found, undefined, PAGE, reader);
				if (stopped || !held) return;
				const todos = await reader.todos();
				deliver({ ...meta(found), reset: true, items, before, header: reader.header(), unreadable: reader.unreadable(), todos });
				ready = true;
				queued.forEach(deliver);
				if (held) signature = sig;
			} catch {
				detach();
			} finally {
				attaching = false;
			}
		} else if (sig !== signature) {
			send("history", { ...meta(found), reset: signature === undefined, items: [] });
			signature = sig;
		}
	}
	return { refresh, stop() { stopped = true; detach(); } };
}

/** The last assistant line of each workspace session, resent only when its file changed. */
export function watchWorkspace(hub: Hub, id: string, send: Send): Watch {
	const seen = new Map<string, string>();
	let stopped = false;
	return {
		async refresh() {
			const lines = await Promise.all(hub.workspace(id).map(async ({ key, file, guard }) => {
				if (!file) return;
				const s = await stat(file).catch(() => undefined), sig = s ? `${readerKey(file, guard)}:${s.ino}:${s.size}:${s.mtimeMs}` : "";
				if (seen.get(key) !== sig) return { key, file, guard, sig, line: s ? await lastLine(file, guard) : "" };
			}));
			if (stopped) return;
			const out: Record<string, string> = {}, current = new Map(hub.workspace(id).map(r => [r.key, r]));
			const managed = new Map<string, { file: string; guard: EventReader }>();
			for (const row of lines) if (row && stillReadable(current.get(row.key), row.file, row.guard)) {
				out[row.key] = row.line;
				if (row.guard) managed.set(row.key, { file: row.file, guard: row.guard });
				seen.set(row.key, row.sig);
			}
			if (Object.keys(out).length) send("cards", out, key => {
				const row = managed.get(key);
				return !stopped && (!row || stillReadable(foundOf(hub, key), row.file, row.guard));
			});
		},
		stop() { stopped = true; },
	};
}

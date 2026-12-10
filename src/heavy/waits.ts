import { queueFact, type HeavyActivity } from "../activity/facts.ts";
import { heavyDirOf, openTable, ordinal, slotCountOf } from "../heavyslots.ts";
import { lockDirOf } from "../server/trainlock.ts";

/** A 1-hour prompt cache stays warm without the usual idle reminders. */
export const QUEUE_WARM_MS = 50 * 60_000;
export interface HeavyWait { place: number; queuedAt: number }

/** One read of wait/ for the whole tick. A reminder trusts the ticket's heartbeat (never inspects a process or evicts a ticket). No holder, config or load reads. */
const waiters = (stateDir: string, now: number) => openTable({ dir: heavyDirOf(lockDirOf(stateDir)), now: () => now, alive: () => true, slots: () => slotCountOf(stateDir, now) }).waiters();
export function queueFacts(stateDir: string, now: number) {
	const waits = waiters(stateDir, now), rows = new Map<string, HeavyActivity>();
	for (const [i, w] of waits.entries()) {
		const fact = queueFact(w.matched, w.queuedAt, i + 1, waits.length), key = w.unit ?? w.session;
		if (fact && !rows.has(key)) rows.set(key, fact);
	}
	return rows;
}
export function heavyWaits(stateDir: string, now: number): Map<string, HeavyWait> {
	const rows = new Map<string, HeavyWait>();
	for (const [i, w] of waiters(stateDir, now).entries()) {
		// Concurrent commands count once per session. Show its first place and count the uninterrupted wait from its oldest ticket.
		const prior = rows.get(w.session);
		rows.set(w.session, { place: prior?.place ?? i + 1, queuedAt: Math.min(prior?.queuedAt ?? w.queuedAt, w.queuedAt) });
	}
	return rows;
}
/** The host ticks every second. Reuse one snapshot, even an empty one, for five seconds; the server's minute watch reads directly. */
export function cachedWaits<T>(stateDir: string, read: (dir: string, now: number) => ReadonlyMap<string, T>) {
	let at: number, rows: ReadonlyMap<string, T>;
	return (now: number) => {
		if (!rows || now < at || now - at >= 5_000) { rows = read(stateDir, now); at = now; }
		return rows;
	};
}
export const cachedHeavyWaits = (dir: string) => cachedWaits(dir, heavyWaits);
export const waitDetail = (w: HeavyWait, now: number) => `${ordinal(w.place)}, ${Math.max(0, Math.floor((now - w.queuedAt) / 60_000))} min`;
export const waitNotice = (name: string, w: HeavyWait, now: number) => `${name} still queued for a heavy slot, ${waitDetail(w, now)}; no action needed`;

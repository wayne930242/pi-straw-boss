import type { DeviceCap, MainFacts } from "../capacity.ts";
import type { CapEvent } from "./capwatch.ts";

// A confirmed red -> amber/green transition is a dispatch opportunity, independent of the budget's `under` flag and the stale timer. Snapshot the eligible mains at the drop, never at a later look.
// The events come longest idle first, and one look sends only as many as it may (capwatch.ts `WAKES_A_LOOK`): _sent.json holds a single red mark and the recipients not told yet. An unknown reading neither invents a drop nor forgets red (including across a server restart).
export const RED_SEEN = "recovery:red";
const PENDING = "recovery:pending:", TOLD = "recovery:told:", DAY = 24 * 3600_000;
/** Its wake for the end of a red is still to come, so the stale reminder does not wake it for the first time. */
export const recovering = (sent: Record<string, number>, session: string) => sent[PENDING + session] !== undefined;
export const recoveryMark = (key: string) => key === RED_SEEN || key.startsWith(PENDING) || key.startsWith(TOLD);
/** The ready work it was told of: a main that left just that lying has its reasons, and the next end of a red is no news to it for a day (2027-01-02: one integrator with nothing to open yet was woken at each, and said so each time). */
const toldKey = (r: { session: string; todosKey?: number }) => `${TOLD}${r.session}:${r.todosKey}`;
export const recovered = (sent: Record<string, number>, session: string, dev: DeviceCap) => {
	delete sent[PENDING + session];
	const row = dev.mains.find(r => r.session === session);
	if (row?.todosKey !== undefined) sent[toldKey(row)] = dev.at;
};

export function recoveryEvents(dev: DeviceCap, facts: ReadonlyMap<string, MainFacts>, held: boolean, sent: Record<string, number>, woken: ReadonlySet<string>): CapEvent[] {
	const level = dev.pressure, drop = level !== undefined && level !== "red" && sent[RED_SEEN] !== undefined;
	if (level === "red") sent[RED_SEEN] = dev.at;
	else if (drop) delete sent[RED_SEEN];
	for (const k of Object.keys(sent)) if (k.startsWith(TOLD) && dev.at - sent[k]! >= DAY) delete sent[k];
	const pending = Object.keys(sent).filter(k => k.startsWith(PENDING));
	if (!drop && !pending.length) return [];
	const eligible = new Set(held || level === "red" ? [] : dev.mains.filter(r => r.idleReady && !woken.has(r.session) && sent[toldKey(r)] === undefined).sort((a, b) => (a.basis ?? 0) - (b.basis ?? 0)).map(r => r.session));
	for (const k of pending) {
		const session = k.slice(PENDING.length), main = facts.get(session), moved = Math.max(main?.entryUpdated ?? 0, main?.worked ?? main?.fileMtime ?? 0);
		if (!eligible.has(session) || moved > sent[k]!) delete sent[k]; // a snooze, a new turn or a child cancels the retry
	}
	if (level === undefined || level === "red") return [];
	const events: CapEvent[] = [];
	for (const session of eligible) {
		const k = PENDING + session;
		if (drop) sent[k] = dev.at;
		const at = sent[k];
		if (at === undefined) continue;
		const text = `capacity recovered · device pressure is no longer red (now ${level}) · dispatch your ready work now; leave unrelated waits deferred. To defer this reminder, use boss_snooze.`;
		events.push({ kind: "recovered", key: session, tag: String(at), main: session, mainOnly: true, text, mainText: text });
	}
	return events;
}

import type { MainFacts } from "../capacity.ts";
import { heavyWaits, QUEUE_WARM_MS, waitNotice } from "../heavy/waits.ts";
import { queuedIn, readQueues } from "../queued.ts";
import { line } from "../safetext.ts";
import type { CapDeps } from "./capwatch.ts";

// In _sent.json: the last look that saw a main, or a child of it, in a queue (queued.ts) and the first that did not; and of a heavy slot's queue the last ticket's queuedAt and the last delivered wake.
// Silence can mean a missed heartbeat or a missing main, not a new ticket.
const TICKET = "heavy-ticket:", WARM = "heavy-warm:", IN = "queue-in:", END = "queue-end:", GONE_MS = 24 * 3600_000;
export const queueMark = (key: string) => [TICKET, WARM, IN, END].some(p => key.startsWith(p));
/** The mains with the places they have in a queue now, or with when a look first saw them in none; a main whose own command waits for a heavy slot hears so every 50 minutes. */
export async function queueMainFacts(d: CapDeps, mains: MainFacts[], sent: Record<string, number>, now: number): Promise<MainFacts[]> {
	if (!d.stateDir) return mains;
	const waits = heavyWaits(d.stateDir, now), queues = readQueues(d.stateDir, now, d.lines?.()), live = new Map(mains.filter(m => m.role === "main").map(m => [m.session, m]));
	// Follow known waits even while the broker omits their main, so the release floor is the look that saw the ticket leave, not the main's return.
	const sessions = new Set([...live.keys(), ...Object.keys(sent).flatMap(k => [WARM, IN].filter(p => k.startsWith(p)).map(p => k.slice(p.length)))]), places = new Map<string, NonNullable<MainFacts["places"]>>();
	for (const session of sessions) {
		const m = live.get(session), w = waits.get(session), ticket = TICKET + session, warm = WARM + session, end = END + session, stands = queuedIn(queues, [session, ...(m?.kids ?? [])]);
		if (stands) { sent[IN + session] = now; delete sent[end]; places.set(session, stands); }
		else if (sent[IN + session] !== undefined) sent[end] ??= now;
		if (w) {
			const last = sent[warm] = sent[ticket] === undefined || sent[ticket] === w.queuedAt ? Math.max(sent[warm] ?? w.queuedAt, w.queuedAt) : w.queuedAt;
			sent[ticket] = w.queuedAt;
			if (m && m.paneStatus !== "working" && now - last >= QUEUE_WARM_MS) {
				const text = waitNotice(line(m.name.slice(0, 80)), w, now);
				if (await d.tell({ kind: "heavy-wait", key: session, text, mainText: text, main: session, mainOnly: true }).catch(() => false)) sent[warm] = now;
			}
		}
		if (!m && sent[end] !== undefined && now - sent[end] >= GONE_MS) for (const key of [ticket, warm, IN + session, end]) delete sent[key];
	}
	// An older watch could have persisted only the end mark. Let those expire too.
	for (const key of Object.keys(sent)) if (key.startsWith(END) && !sessions.has(key.slice(END.length)) && now - sent[key]! >= GONE_MS) delete sent[key];
	return mains.map(m => m.role !== "main" ? m : places.has(m.session) ? { ...m, places: places.get(m.session)! } : sent[END + m.session] !== undefined ? { ...m, queueLeft: sent[END + m.session]! } : m);
}

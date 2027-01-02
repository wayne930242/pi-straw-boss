import type { ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { boundRuns, childLine } from "../fork.ts";
import { liveFacts } from "../forkmain.ts";
import { ENTRY, type Kit } from "../state.ts";
import { ledgerOfBranch, type Snapshot } from "../todo/replay.ts";
import type { PendingMoves } from "./movejournal.ts";
import { poolEnabled } from "./store.ts";
import { untilOf } from "./timeblock.ts";
import { moveWaitRefusal } from "./waitguard.ts";
import { poolMark } from "./waits.ts";
import { unclearRefusal } from './waitnames.ts';
import { waiting } from '../waitparking.ts';
import { loopWaits } from '../parkloops.ts';

type Task = Snapshot["tasks"][number];
const metadata = (t: Task) => t.metadata as Record<string, unknown> | undefined;
export const farWait = (at: number | undefined, now: number) => at !== undefined && at - now > 30 * 60_000;

/** A move may not cut even a settled edge. Keep every connected group with a noncandidate on the list. */
function wholeGroups(tasks: Task[], candidates: Task[]) {
	const ids = new Set(candidates.map(t => t.id)), edges = new Map<number, number[]>();
	const add = (a: number, b: number) => {
		const list = edges.get(a);
		if (list) list.push(b); else edges.set(a, [b]);
	};
	for (const t of tasks) if (t.status !== "deleted" && Array.isArray(t.blockedBy)) {
		for (const dep of t.blockedBy) { add(t.id, dep); add(dep, t.id); }
	}
	const keep = [...edges.keys()].filter(id => !ids.has(id));
	for (const id of keep) for (const other of edges.get(id)!) if (ids.delete(other)) keep.push(other);
	return [...ids].sort((a, b) => a - b);
}

/** Advice only. The move still goes through every guard. Only wrap checks panes and child artifacts. */
export async function timedMoves(kit: Kit, cwd: string, tasks: Task[], now: number, mode: "result" | "wrap") {
	const { s, guiDir } = kit, reasons = new Map<number, string>();
	const far = tasks.filter(t => (t.status === "pending" || t.status === "in_progress") && farWait(untilOf(metadata(t)?.until), now) && !poolMark(t));
	if (!far.length) return { reasons };
	try {
		if (!s.file || s.isTrain || (!s.trainSettled && s.trainSign) || kit.me() === "pool" || !poolEnabled(guiDir)) return { reasons };
		const facts = mode === "wrap" && far.some(t => t.owner || boundRuns(t).length) ? await liveFacts(kit) : { panes: "unknown" as const };
		const free = far.filter(t => {
			const reason = metadata(t)?.sb !== undefined ? "train work stays in its ledger" : childLine(t, facts);
			if (reason) reasons.set(t.id, reason);
			return !reason;
		});
		const candidates = moveWaitRefusal(guiDir, cwd, free, now) ? free.filter(t => {
			const reason = moveWaitRefusal(guiDir, cwd, [t], now);
			if (reason) reasons.set(t.id, reason);
			return !reason;
		}) : free;
		const ids = wholeGroups(tasks, candidates), selected = new Set(ids);
		for (const t of candidates) if (!selected.has(t.id)) reasons.set(t.id, "a dependency would cross the move; resolve it first");
		const list = waiting(tasks, now, false, undefined, loopWaits(undefined, kit.me(), now), undefined, kit.me());
		const hint = !ids.length ? undefined : list.keep.length ? await unclearRefusal(list, guiDir, kit.me(), now) : list.earliest <= now + 3600000 ? 'sb: A timer is due within one hour. Stay open.' : list.ready.length ? 'sb: Finish ready work first; keep the waits in this conversation.' : `sb: Only long waits remain (${ids.map(id => `#${id}`).join(', ')}). sb closes an idle coordinator’s tab by itself and reopens it when a wait ends. To stay reachable for an outside reply, name that wait in waitsOn in words.`;
		return { reasons, hint, selected, about: [...new Set([...ids, ...list.unclear])] };
	} catch { return { reasons }; } // A failed eligibility read must not turn a successful todo into an error.
}

/** Every word of the advice is reread with each later request, so a wait it was given for brings it back no sooner than this. */
const SAY_AGAIN_MS = 24 * 3_600_000;

/** Remember the transfer before looking up advice for waits still on the list. The advice comes once for the same waits, and again when another joins them; a standing main (`standing`) keeps its waits, so it gets none. */
export async function poolTodoResult(kit: Kit, cwd: string, event: ToolResultEvent, pending: PendingMoves, standing: boolean) {
	const details = event.details as { movePath?: unknown; error?: unknown } | undefined;
	if (event.input?.action === "move" && event.input.to === "pool" && typeof details?.movePath === "string") pending.add(details.movePath);
	if (details?.error) return;
	if (standing) return;
	const { cfg, pi, s } = kit, now = cfg.now();
	// Read the ledger, not the display rows in details.partial.
	const { hint, about = [] } = await timedMoves(kit, cwd, ledgerOfBranch(s.branch())?.tasks ?? [], now, "result");
	if (!hint) return;
	const told = Object.fromEntries(Object.entries(s.saved.waitHint ?? {}).filter(([, at]) => now - at < SAY_AGAIN_MS));
	if (about.every((id) => told[id] !== undefined)) return;
	pi.appendEntry(ENTRY, { waitHint: (s.saved.waitHint = { ...told, ...Object.fromEntries(about.map((id) => [id, now])) }) }); // in the session file, so a reload keeps it
	return { content: [...event.content, { type: "text" as const, text: hint }], structuredContent: event.structuredContent };
}

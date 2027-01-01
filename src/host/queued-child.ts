import { encodeHostValue } from "@weihung1017/maestro/core/host-text";
import { projectLifecycle } from "@weihung1017/maestro/core/lifecycle";
import { normalizeStatusName } from "@weihung1017/maestro/core/status";
import type { RunningSubagent } from "@weihung1017/maestro/pi/subagents/state";
import type { Observation } from "@weihung1017/maestro/pi/subagents/observation";
import { type HeavyWait, waitNotice } from "../heavy/waits.ts";
import { sessionHeader } from "../revive.ts";

// On the adopted run row, not the controller: a host reload can't forget the end of the wait.
const STATE = Symbol.for("pi-straw-boss/queued-child/v1");
interface QueueState { session?: string; wait?: HeavyWait; ended?: number }
type Row = RunningSubagent & { [STATE]?: QueueState };
export const queueState = (row: Row) => row[STATE];
export function observeQueue(row: Row, waits: ReadonlyMap<string, HeavyWait>, now: number) {
	if (!waits.size && !row[STATE]?.wait) return;
	const s = row[STATE] ??= {};
	// heavyguard writes the pi session id, not Maestro's launch id (its fallback). A resumed child's file need not have pi's naming convention.
	if (waits.size && !s.session) {
		const id = sessionHeader(row.sessionFile)?.id;
		if (id) s.session = id;
	}
	const w = (s.session && waits.get(s.session)) || waits.get(row.id);
	if (w) {
		const entered = !s.wait;
		s.wait = w;
		delete row.noProgressEpisode;
		delete row.lastProjectedKind;
		return { entered, notice: row.interactive ? undefined : waitNotice(encodeHostValue(normalizeStatusName(row.name)), w, now) };
	}
	if (s.wait) { delete s.wait; s.ended = now; }
}

/** Post-queue reminder clocks are views, not writes to Maestro's observations. A failed pane read needs a fresh minute to become a stall; a waiting turn starts a new nudge stretch. */
export function childProjection(row: Row, now: number) {
	const ended = row[STATE]?.ended, l = row.lifecycle, p = l.pane;
	const projection = projectLifecycle(ended !== undefined && p.kind === "read-error" && p.firstFailedAt < ended ? { ...l, pane: { ...p, firstFailedAt: ended } } : l, now);
	if (ended !== undefined && projection.stateDurationSince !== undefined) projection.stateDurationSince = Math.max(projection.stateDurationSince, ended);
	return projection;
}
export function childAdvisory(evaluate: Observation["evaluateNoProgressAdvisory"], row: Row, projection: ReturnType<typeof projectLifecycle>, now: number, minutes: number) {
	const ended = row[STATE]?.ended;
	if (ended !== undefined && now - ended <= minutes * 60_000) return;
	const event = evaluate(row, projection, now, minutes);
	if (event && ended !== undefined) {
		event.idleMs = Math.min(event.idleMs, now - ended);
		if (row.noProgressEpisode) Object.assign(row.noProgressEpisode, { idleMs: event.idleMs, progressAt: now - event.idleMs });
	}
	return event;
}

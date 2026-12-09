import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../capacity.ts";

// Awake time (docs/specs/2026-12-09-load-allocation.md §4, Q6): waits and holds count only the time the computer was awake. The clocks cannot tell it alone: Linux's monotonic clock stops in a suspend,
// but on macOS Node's (`performance.now()`, CLOCK_MONOTONIC_RAW) runs on while the Mac sleeps (measured 28.8 h ahead of CLOCK_UPTIME_RAW; review RV-W2-F001). So each looker uses the spec's "Per
// process" rule: a step more than 60 s past its expected interval means the process slept or stood still, and counts no awake time, unless the monotonic clock visibly stopped in it (Linux), where
// its own gap is the awake part. An on-time step counts the smaller of the two gaps. The cost on the Mac: the last interval before a sleep, and any stall over the interval + 60 s, count as asleep;
// in waits, holds and the red notice that only makes a grant or a notice later, never earlier (the sampler's waking minutes start only on a real sleep: loadsampler.ts). Across processes the sb server keeps the spans it saw asleep in `<state dir>/capacity/_slept.json` (written only when it finds one), and
// a wait that began before a span counts the wall time less the sleep in it. No spawn, one small file read.

export interface Stamp { wall: number; mono: number }
/** A holder's elapsed time: a clock correction cannot erase time already measured awake. */
export const heldDuration = (wallSpan: number, awakeMs = 0) => Math.max(wallSpan || 0, awakeMs);
/** A span the computer slept (or the server stood still): wall-clock start and end. */
export type Slept = readonly [from: number, to: number];
/** A step this far past its expected interval is a sleep or a stand-still (the spec's "Per process" rule). */
export const LATE_MS = 60_000;
/** The awake part of the step between two looks `every` ms apart: the smaller gap when on time, or when the monotonic clock visibly stopped (Linux); else none. Never below 0. */
export function awakeStep(from: Stamp, to: Stamp, every: number): number {
	const wall = to.wall - from.wall, mono = to.mono - from.mono, both = Math.max(0, Math.min(wall, mono));
	return wall <= every + LATE_MS || mono <= wall - LATE_MS ? both : 0;
}
/** The asleep part of the same step: the wall gap less its awake part. */
export const asleepStep = (from: Stamp, to: Stamp, every: number) => Math.max(0, to.wall - from.wall - awakeStep(from, to, every));
/** The sleep inside `[from, to)`. */
export const asleepIn = (slept: readonly Slept[], from: number, to: number) => slept.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
/** The awake time of `[from, to)`: its wall time less the sleep in it. */
export const awakeBetween = (slept: readonly Slept[], from: number, to: number) => Math.max(0, to - from - asleepIn(slept, from, to));

/** A step asleep shorter than this is clock noise, not a sleep; spans are kept 14 days (as the load files), 500 at most. */
export const SLEPT_FILE = "_slept.json", SLEPT_MIN_MS = 5_000, SLEPT_KEEP_MS = 14 * 24 * 3600_000, SLEPT_MAX = 500;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** At most `SLEPT_MAX` spans in time order: past it the two oldest merge into one, so no sleep is dropped (the gap between them then counts asleep, which only delays; RV-W2-F002). */
function bounded(spans: readonly Slept[]): Slept[] {
	const out = [...spans].sort((a, b) => a[0] - b[0]);
	while (out.length > SLEPT_MAX) out.splice(0, 2, [out[0]![0], Math.max(out[0]![1], out[1]![1])]);
	return out;
}
/** The spans of `<capacity dir>/_slept.json`; none when it is missing or does not read. */
export function readSlept(dir: string): Slept[] {
	try {
		const raw = (JSON.parse(readFileSync(join(dir, SLEPT_FILE), "utf8")) as { slept?: unknown } | null)?.slept;
		return Array.isArray(raw) ? bounded(raw.flatMap((s): Slept[] => (Array.isArray(s) && fin(s[0]) && fin(s[1]) && s[1] > s[0] ? [[s[0], s[1]]] : []))) : [];
	} catch {
		return [];
	}
}
/** `slept` with `span` added and the spans older than 14 days dropped. */
export const addSlept = (slept: readonly Slept[], span: Slept, now: number): Slept[] => bounded([...slept.filter(([, to]) => now - to <= SLEPT_KEEP_MS), span]);
/** Writes the spans to the file (it may throw: the caller logs it and keeps its list). */
export const writeSlept = (dir: string, slept: readonly Slept[]) => writeJson(dir, SLEPT_FILE, { v: 1, slept });
/** `addSlept`, written; returns the new list. */
export function noteSlept(dir: string, slept: readonly Slept[], span: Slept, now: number): Slept[] {
	const next = addSlept(slept, span, now);
	writeSlept(dir, next);
	return next;
}

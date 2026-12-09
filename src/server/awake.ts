import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../capacity.ts";

// Awake time (docs/specs/2026-12-09-load-allocation.md §4, Q6): waits and holds count only the time the computer was awake. Within one process a step between two looks counts the smaller of the wall
// clock's gap and the monotonic clock's (`performance.now()`, which stops while macOS or Linux sleeps). Across processes the sb server keeps the spans it saw the computer asleep in
// `<state dir>/capacity/_slept.json` (written only when it finds one), and a wait that began before a span counts the wall time less the sleep in it. No spawn, one small file read.

export interface Stamp { wall: number; mono: number }
/** A span the computer slept: wall-clock start and end. */
export type Slept = readonly [from: number, to: number];
/** The awake part of the step between two looks: the smaller of the two clocks' gaps, never below 0. */
export const awakeStep = (from: Stamp, to: Stamp) => Math.max(0, Math.min(to.wall - from.wall, to.mono - from.mono));
/** The asleep part of the same step: the wall gap less its awake part. */
export const asleepStep = (from: Stamp, to: Stamp) => Math.max(0, to.wall - from.wall - awakeStep(from, to));
/** The sleep inside `[from, to)`. */
export const asleepIn = (slept: readonly Slept[], from: number, to: number) => slept.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
/** The awake time of `[from, to)`: its wall time less the sleep in it. */
export const awakeBetween = (slept: readonly Slept[], from: number, to: number) => Math.max(0, to - from - asleepIn(slept, from, to));

/** A step asleep shorter than this is clock noise, not a sleep; spans are kept two days, 500 at most. */
export const SLEPT_FILE = "_slept.json", SLEPT_MIN_MS = 5_000, SLEPT_KEEP_MS = 48 * 3600_000, SLEPT_MAX = 500;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** The spans of `<capacity dir>/_slept.json`; none when it is missing or does not read. */
export function readSlept(dir: string): Slept[] {
	try {
		const raw = (JSON.parse(readFileSync(join(dir, SLEPT_FILE), "utf8")) as { slept?: unknown } | null)?.slept;
		return Array.isArray(raw) ? raw.flatMap((s): Slept[] => (Array.isArray(s) && fin(s[0]) && fin(s[1]) && s[1] > s[0] ? [[s[0], s[1]]] : [])).slice(-SLEPT_MAX) : [];
	} catch {
		return [];
	}
}
/** `slept` with `span` added and the spans older than two days dropped, written to the file; returns the new list (the file write may throw: the caller logs it). */
export function noteSlept(dir: string, slept: readonly Slept[], span: Slept, now: number): Slept[] {
	const next = [...slept.filter(([, to]) => now - to <= SLEPT_KEEP_MS), span].slice(-SLEPT_MAX);
	writeJson(dir, SLEPT_FILE, { v: 1, slept: next });
	return next;
}

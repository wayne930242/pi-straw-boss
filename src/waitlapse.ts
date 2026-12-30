// One clock for a boss wait, on either tower. A due may shorten the day, never extend it.
/** Server only: keep raisers across summary copies without putting session ids in JSON. */
export const restRaisers = Symbol("restRaisers");
export const WAIT_FRESH_MS = 86_400_000;
type Wait = { at: string; due?: string };
export const lapseAt = (w: Wait): number => Math.min(Date.parse(w.at) + WAIT_FRESH_MS, w.due ? Date.parse(w.due) : Infinity);
export const lapsedWait = (w: Wait, now: number): boolean => now >= lapseAt(w);

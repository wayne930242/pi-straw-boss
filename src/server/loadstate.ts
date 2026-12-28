import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson, type PressureState } from "../capacity.ts";

// Only the hysteresis history survives a short sampler restart, not stale measurements. `at` is the sample time, never the file mtime or the restart time.
const FILE = "pressure.json";
export const freshPressure = (at: number, now: number) => at <= now && now - at < 10 * 60_000;
interface Saved { at: number; state: PressureState }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const time = (v: unknown, at: number): v is number => integer(v) && v <= at;
function decode(v: unknown): Saved | undefined {
	if (!object(v) || v.v !== 1 || !integer(v.at) || !object(v.state)) return;
	const { level, since, hot, redFrom, clearFrom } = v.state;
	if ((level !== "green" && level !== "amber" && level !== "red") || !time(since, v.at) || !integer(hot)) return;
	if ((redFrom !== undefined && !time(redFrom, v.at)) || (clearFrom !== undefined && !(time(clearFrom, v.at) && clearFrom >= since))) return;
	return { at: v.at, state: { level, since, hot, ...(redFrom !== undefined && { redFrom }), ...(clearFrom !== undefined && { clearFrom }) } };
}
export function restorePressure(dir: string, now: number, log: (event: string, facts: { reason: string }) => void): Saved | undefined {
	try {
		const saved = decode(JSON.parse(readFileSync(join(dir, FILE), "utf8")));
		if (saved && freshPressure(saved.at, now)) return saved;
		log("load-state-reset", { reason: saved ? "sample outside restart window" : "invalid checkpoint" });
	} catch (e) { log("load-state-reset", { reason: (e as NodeJS.ErrnoException).code ?? "invalid checkpoint" }); }
	return undefined;
}
/** The time of the last sample the checkpoint names, however old, and the CPU ticks per core then: a restart tells the gap since it (RV-W2-F004), and whether the computer slept in it (RV3-F001). */
export function checkpointAt(dir: string): { at: number; ticks?: number } | undefined {
	try {
		const v = JSON.parse(readFileSync(join(dir, FILE), "utf8")) as { at?: unknown; ticks?: unknown } | null;
		return integer(v?.at) ? { at: v.at, ...(typeof v.ticks === "number" && Number.isFinite(v.ticks) && v.ticks >= 0 ? { ticks: v.ticks } : {}) } : undefined;
	} catch { return undefined; }
}
export const savePressure = (dir: string, at: number, state: PressureState, ticks?: number) => writeJson(dir, FILE, { v: 1, at, state, ...(ticks !== undefined ? { ticks } : {}) });
/** Whether the load monitor's last sample (fresh, under 10 minutes) says red. */
export function redNow(stateDir: string, now: number): boolean {
	try {
		const saved = JSON.parse(readFileSync(join(stateDir, "capacity", "load", "pressure.json"), "utf8")) as { at?: unknown; state?: { level?: unknown } };
		return typeof saved.at === "number" && freshPressure(saved.at, now) && saved.state?.level === "red";
	} catch {
		return false;
	}
}

import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Slot } from "./record.ts";
import { providerId } from "./modelerror.ts";
import type { RunsOptions } from "./runtypes.ts";
import { writeDurable } from "./towerstore.ts";

// The settings of the model breaker and its fallback (docs/how-it-works.md, The model breaker), read from `config.json` at each run start, so an edit needs no restart:
//   "towerRuns": { "modelBreaker": 3 }    // or true (3); unset, false or 0: off (unless a fallback model is set, which turns it on at 3)
//   "towerFallback": { "model": "provider/model-id", "headModel": "...", "perHour": 4, "perDay": 24, "usageCeiling": 80 }
// Unset, nothing changes: no breaker, no fast end of a failed run, no fallback.

export const BREAK_AFTER = 3, FALLBACK_PER_HOUR = 4, FALLBACK_PER_DAY = 24;
const MAX_BREAK_AFTER = 5;
/** A Claude usage reading older than this is not believed: the fallback is not used under a ceiling it cannot check. */
export const USAGE_FRESH_MS = 6 * 3_600_000;
const HOUR = 3_600_000, DAY = 24 * HOUR;

export interface TowerFallback {
	/** The model tower runs use while their own model's provider is held; unset: none. */
	model?: string;
	/** The head's, else `model`. */
	headModel?: string;
	/** Fallback runs started in the last hour, and in the last 24 hours, at most. */
	perHour: number;
	perDay: number;
	/** No fallback run while the 7-day Claude usage reading is at or over this percentage, or is missing or stale. */
	usageCeiling?: number;
}
const config = (stateDir: string): Record<string, unknown> => {
	try {
		const v = JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8")) as unknown;
		return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
};
const section = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const count = (v: unknown, fallback: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1000 ? v : fallback);
const model = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** The provider a fallback model is started on, with `--provider`: the text before its first slash. None when it is not written `provider/model-id`: it is not used (runroutes.ts). */
export const pinOf = (reference: string | undefined): string | undefined => providerId(/^([^/]+?)\s*\/\s*\S/.exec(reference ?? "")?.[1]);

/** `towerFallback` from config.json; anything unreadable means no fallback. */
export function readTowerFallback(stateDir: string): TowerFallback {
	const s = section(config(stateDir).towerFallback), m = model(s.model), head = model(s.headModel), ceiling = s.usageCeiling;
	return {
		...(m ? { model: m } : {}), ...(head ? { headModel: head } : {}),
		perHour: count(s.perHour, FALLBACK_PER_HOUR), perDay: count(s.perDay, FALLBACK_PER_DAY),
		...(typeof ceiling === "number" && Number.isFinite(ceiling) && ceiling > 0 && ceiling <= 100 ? { usageCeiling: ceiling } : {}),
	};
}
/**
 * The failures in a row that hold a provider: `towerRuns.modelBreaker` (`true` is 3, a whole number capped at 5), else 3 when a fallback model is set, else 0 (off).
 */
export function readBreakAfter(stateDir: string): number {
	const c = config(stateDir), v = section(c.towerRuns).modelBreaker;
	if (v === true) return BREAK_AFTER;
	if (typeof v === "number" && Number.isInteger(v) && v >= 1) return Math.min(v, MAX_BREAK_AFTER);
	if (v === false || v === 0) return 0;
	return model(section(c.towerFallback).model) || model(section(c.towerFallback).headModel) ? BREAK_AFTER : 0;
}

/** The Claude usage reading in the state folder: `claude-usage.json` is an optional input that sb only reads, and something of the user's must write (`7d`: the 7-day share, 0 to 1; `at` and `7d_reset`: when it was read and when it resets, epoch seconds). */
export interface ClaudeUsage { sevenDay: number; at: number; reset?: number }
export function readClaudeUsage(stateDir: string): ClaudeUsage | undefined {
	try {
		const v = JSON.parse(readFileSync(join(stateDir, "claude-usage.json"), "utf8")) as Record<string, unknown>;
		const share = v["7d"], at = v.at, reset = v["7d_reset"];
		if (typeof share !== "number" || !Number.isFinite(share) || share < 0 || typeof at !== "number" || !Number.isFinite(at)) return undefined;
		return { sevenDay: share, at: at * 1000, ...(typeof reset === "number" && Number.isFinite(reset) ? { reset: reset * 1000 } : {}) };
	} catch {
		return undefined;
	}
}
/** Why the ceiling keeps the fallback off, or undefined when it allows it: a reading that is missing, older than `USAGE_FRESH_MS` or past its own reset, or at or over the ceiling. */
export function overCeiling(ceiling: number | undefined, usage: ClaudeUsage | undefined, now: number): "usage" | undefined {
	if (ceiling === undefined) return undefined;
	if (!usage || usage.at > now || now - usage.at > USAGE_FRESH_MS || (usage.reset !== undefined && usage.reset <= now)) return "usage";
	return usage.sevenDay * 100 >= ceiling ? "usage" : undefined;
}

/** What moves when the boss logs in again or edits config.json: the stat of pi's auth.json and of config.json (never their contents). */
export function stampOf(agentDir: string, stateDir: string): string {
	const one = (file: string) => {
		try {
			const s = statSync(file);
			return `${s.mtimeMs}:${s.size}`;
		} catch {
			return "-";
		}
	};
	return `${one(join(agentDir, "auth.json"))}|${one(join(stateDir, "config.json"))}`;
}

interface Reservation { at: number; run: string }
const reservation = (v: unknown): v is Reservation => {
	if (typeof v !== "object" || v === null) return false;
	const { at, run } = v as Partial<Reservation>;
	return typeof at === "number" && Number.isFinite(at) && at >= 0 && typeof run === "string" && run.length > 0;
};
const missingLedger = (file: string) => {
	try { lstatSync(file); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
};

/** The hour/day ledger reserves before launch. Errors latch closed for this server rather than treating lost evidence as free quota. */
export function createFallbackLedger(file: string | undefined, now: () => number) {
	let runs: Reservation[] | undefined, stored: string | undefined, bad = false;
	const trusted = () => {
		if (bad || !file) return false;
		try {
			if (!lstatSync(file).isFile()) throw new Error("not a regular fallback ledger");
			const text = readFileSync(file, "utf8");
			if (runs) {
				if (stored === text) return true;
				throw new Error("fallback ledger was replaced");
			}
			const v: unknown = JSON.parse(text);
			const entries = v && typeof v === "object" ? (v as { runs?: unknown }).runs : undefined;
			if (!Array.isArray(entries) || !entries.every(reservation) || new Set(entries.map((r) => r.run)).size !== entries.length) throw new Error("invalid fallback ledger");
			runs = entries.sort((a, b) => a.at - b.at);
			stored = text;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT" || stored !== undefined || !missingLedger(file)) {
				bad = true;
				return false;
			}
			runs = [];
		}
		return true;
	};
	const save = (next: Reservation[]) => {
		if (!file || bad) return false;
		next = next.filter((r) => r.at > now() - DAY).sort((a, b) => a.at - b.at);
		try {
			writeDurable(file, { runs: next });
			// writeDurable syncs the file; on POSIX sync the directory entry created by the rename too.
			if (process.platform !== "win32") {
				const fd = openSync(dirname(file), "r");
				try { fsyncSync(fd); } finally { closeSync(fd); }
			}
		} catch {
			bad = true;
			return false;
		}
		runs = next;
		stored = JSON.stringify({ runs });
		return true;
	};
	return {
		trusted,
		/** When the next fallback run may start under the limits (Infinity: disabled or untrusted). */
		freeAt(perHour: number, perDay: number): number {
			if (!trusted()) return Infinity;
			const t = now(), hour = runs!.filter((r) => r.at > t - HOUR), day = runs!.filter((r) => r.at > t - DAY);
			const out = (list: Reservation[], span: number, max: number) => (list.length < max ? t : max === 0 ? Infinity : list[list.length - max]!.at + span);
			return Math.max(out(hour, HOUR, perHour), out(day, DAY, perDay));
		},
		add(run: string): boolean {
			return trusted() && save([...runs!, { at: now(), run }]);
		},
		/** Refund only once the new ledger is durable too. A failed refund leaves the place spent. */
		drop(run: string): boolean {
			return trusted() && runs!.some((r) => r.run === run) && save(runs!.filter((r) => r.run !== run));
		},
		count: () => runs?.length ?? 0,
	};
}
export type FallbackLedger = ReturnType<typeof createFallbackLedger>;

/** The model breaker's options of the run hub (towers.ts): read from the slot's config.json at each run start; its one notice of a hold, and of its end, goes to the head (`head`, as the tower's health does). */
export function modelRoutes(slot: Slot, env: NodeJS.ProcessEnv, head: (text: string, key: string) => unknown): Pick<RunsOptions, "breakAfter" | "fallback" | "usage" | "stamp" | "fallbackLedger" | "modelHealth"> {
	const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return {
		breakAfter: () => readBreakAfter(slot.stateDir), fallback: () => readTowerFallback(slot.stateDir), usage: () => readClaudeUsage(slot.stateDir), fallbackLedger: join(slot.dir, "tower-fallback.json"),
		stamp: () => stampOf(agentDir, slot.stateDir),
		modelHealth: async (_state, text, key) => void head(text, key),
	};
}

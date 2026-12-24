import { randomBytes } from "node:crypto";
import { linkSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEVICE_FRESH_MS } from "./capacity.ts";
import { knownStart } from "./procstart.ts";
import { awakeStep, type Stamp } from "./server/awake.ts";
import type { Fact } from "./server/log.ts";

// What the machine-wide tables under `<state dir>/locks/` share: the heavy-job slots (heavyslots.ts) and the resource lines (lines.ts). A held slot is `<k>.lock`, the hard link of a finished file, so it is
// never seen half written and one process wins a number. A holder and a waiter are judged alive by their pid and their file's mtime, which they refresh; no process is spawned for it. A look or a beat
// that comes far too late means the machine slept or stood still: it marks the wake in the table's folder, and for a minute (five while the server has not written its row) nobody is judged by age.

export const HEARTBEAT_MS = 30_000, STALE_MS = 3 * 60_000, POLL_MS = 2_000, JITTER_MS = 500;
/** A look over `WAKE_MS` past its interval (`POLL_MS + JITTER_MS`) is a wake, which lasts `WAKE_MS`, or up to `WAKE_MAX_MS` until the server writes a row; in it a device row up to `WAKE_ROW_MS` old gives its level, an older one green (fail open). */
export const WAKE_MS = 60_000, WAKE_MAX_MS = 5 * 60_000, WAKE_ROW_MS = 6 * 3600_000;
const WAKE = "wake";

export type SlotLog = (event: string, facts: Record<string, Fact>) => void;
/** A pass over the table: `evict` frees the dead, `read` frees nothing, `wake` frees nothing and counts every entry whose pid lives, whatever its file's age. */
export type Pass = "evict" | "read" | "wake";

export const hex = (bytes: number) => randomBytes(bytes).toString("hex");
/** `1st`, `2nd`, `11th`: a waiter's place. */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
export const pidAlive = (pid: number) => {
	try { return process.kill(pid, 0); }
	catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};
export const mtimeOf = (file: string) => { try { return statSync(file).mtimeMs; } catch { return undefined; } };

// ---- the wake

/** `event`: the log's name for a wake found here. */
export interface WakeDeps { dir: string; /** Whether the server that writes the device row lives; unknown ends a wake at its minute. */ writer?(): boolean; log?: SlotLog; event?: string }
/** A mark up to a minute ahead counts as now after a clock rollback. */
const wakeMark = (dir: string, wall: number) => { const m = mtimeOf(join(dir, WAKE)); return m !== undefined && m - wall > WAKE_MS ? undefined : m; };
export function markWake(d: WakeDeps, wall: number, facts: Record<string, Fact>) {
	d.log?.(d.event ?? "heavy-wake", facts);
	const file = join(d.dir, WAKE);
	try { if ((wakeMark(d.dir, wall) ?? -Infinity) < wall) (writeFileSync(file, "", { mode: 0o600 }), utimesSync(file, wall / 1000, wall / 1000)); } catch { /* unmarked */ }
}
/** A reservation can be the first look after sleep, before any slot request. Mark an old row only once, even if the server is gone. */
export function lookInWake(d: WakeDeps, wall: number, rowAt: number | undefined, firstId?: string): boolean {
	let mark = wakeMark(d.dir, wall);
	if (firstId && rowAt !== undefined && wall - rowAt > DEVICE_FRESH_MS && wall - rowAt <= WAKE_ROW_MS && (mark === undefined || mark <= rowAt)) {
		markWake(d, wall, { id: firstId, rowAgeMs: wall - rowAt, why: "row" });
		mark = wakeMark(d.dir, wall);
	}
	return mark !== undefined && (wall - mark < WAKE_MS || (wall - mark < WAKE_MAX_MS && !(rowAt !== undefined && rowAt > mark) && !!d.writer?.()));
}
/** The larger of the two clocks' gaps, so a stall the wall clock hides (it was set back) still counts. */
const gapOf = (from: Stamp, to: Stamp) => Math.max(to.wall - from.wall, to.mono - from.mono);

/** One waiter's looks, `POLL_MS + JITTER_MS` apart at most: whether each falls in a wake (a late one marks it), and the awake time of the wait. */
export function lookWatch(d: WakeDeps, id: string) {
	let last: Stamp | undefined, awake = 0;
	return {
		awake: () => awake,
		waking(at: Stamp, rowAt: number | undefined): boolean {
			const first = !last, gap = last ? gapOf(last, at) : 0;
			if (last) awake += awakeStep(last, at, POLL_MS + JITTER_MS);
			if ((last = at), gap > POLL_MS + JITTER_MS + WAKE_MS) markWake(d, at.wall, { id, gapMs: Math.round(gap), why: "look" });
			return lookInWake(d, at.wall, rowAt, first ? id : undefined);
		},
	};
}
/** One holder's heartbeats, `every` ms apart: a late one marks the wake, and each adds its awake time. */
export function beatWatch(d: WakeDeps, every: number, from: Stamp, facts: Record<string, Fact>) {
	let last = from, awake = 0;
	return {
		beat(at: Stamp) {
			const gap = gapOf(last, at);
			awake += awakeStep(last, at, every);
			if ((last = at), gap > every + WAKE_MS) markWake(d, at.wall, { ...facts, gapMs: Math.round(gap), why: "beat" });
		},
		/** The awake time held up to `at`. */
		awake: (at: Stamp) => awake + awakeStep(last, at, every),
	};
}

// ---- the files

export function slotFiles(dir: string, now: () => number, alive: (pid: number) => boolean) {
	const touch = (file: string) => { const t = now() / 1000; utimesSync(file, t, t); };
	return {
		read: (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } },
		parse: (raw: string | undefined): unknown => { try { return raw === undefined ? undefined : JSON.parse(raw, knownStart); } catch { return undefined; } },
		list: (folder: string) => { try { return readdirSync(folder); } catch { return []; } },
		touch,
		live: (pid: number, file: string, pass: Pass) => { const at = mtimeOf(file); return at !== undefined && (pass === "wake" || now() - at <= STALE_MS) && alive(pid); },
		/** Removes a crashed writer's leftover: a file nobody finished for 3 minutes. */
		sweep(file: string) { if (now() - (mtimeOf(file) ?? now()) > STALE_MS) try { unlinkSync(file); } catch { /* gone */ } },
		/** Writes `raw` whole under a name of its own in `folder` and hands that file to `use`, which links or renames it into place; the name is gone afterwards. */
		finished<T>(folder: string, id: string, raw: string, use: (temp: string) => T): T {
			const temp = join(folder, `.${id}.${hex(4)}.tmp`);
			try {
				writeFileSync(temp, raw, { mode: 0o600 });
				touch(temp);
				return use(temp);
			} finally {
				try { unlinkSync(temp); } catch { /* renamed into place, or never made */ }
			}
		},
		/** `<k>.lock` made from the finished file `temp`; false when another process holds that number. */
		link(temp: string, k: number): boolean {
			try {
				linkSync(temp, join(dir, `${k}.lock`));
				return true;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
				throw error;
			}
		},
	};
}

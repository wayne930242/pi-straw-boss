import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

// A child's progress on the todo it was launched on, as the Subagents widget shows it (pi-todo-ledger CONTRACT.md, Nested ledger, "Rollup files"): the child's ledger writes one small file per child
// under `<agentDir>/todo-ledger/rollup/<parentUid>/`, and this reads that folder, cached by its modification time and looked at no more than every two seconds, never the child's session.
// What it reads stays on this device: nothing here goes over Straw Link, where a remote parent sees only "<who> (done/total)".

export interface Rollup { done: number; total: number; phase: string }
interface Noted { uid: string; session: string }
interface Read { at: number; mtimeMs: number; files: { run?: string; session?: string; rollup: Rollup }[] }

const RUNS = Symbol.for("pi-straw-boss/rollup-runs"), READS = Symbol.for("pi-straw-boss/rollup-reads"), LOOK_MS = 2000, MAX_FILES = 32, MAX_BYTES = 4096, UID = /^t_[a-z2-7]{10}$/;
const slot = <T>(key: symbol, make: () => T): T => ((globalThis as Record<symbol, T | undefined>)[key] ??= make());
const runs = () => slot(RUNS, () => new Map<string, Noted>()), reads = () => slot(READS, () => new Map<string, Read>());

/** Notes that the run `runId` works on the parent todo `uid` of the session file `session` (a launch with `item`); a todo without a uid has no rollup. */
export function noteRun(runId: string, uid: string, session: string): void {
	if (!runId || !UID.test(uid) || !session) return;
	const map = runs();
	map.delete(runId);
	map.set(runId, { uid, session });
	while (map.size > 200) map.delete(map.keys().next().value!);
}

const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
/** One rollup file, read to at most 4 KB; undefined when it is not one. */
function readRollup(file: string): Read["files"][number] | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(file, "r");
		const buf = Buffer.alloc(MAX_BYTES), n = readSync(fd, buf, 0, MAX_BYTES, 0);
		const d = JSON.parse(buf.subarray(0, n).toString("utf8")) as { v?: unknown; parent?: { session?: unknown }; run?: unknown; done?: unknown; total?: unknown; phase?: unknown };
		if (d?.v !== 1 || !whole(d.done) || !whole(d.total) || typeof d.phase !== "string") return undefined;
		return { ...(typeof d.run === "string" ? { run: d.run } : {}), ...(typeof d.parent?.session === "string" ? { session: d.parent.session } : {}), rollup: { done: d.done, total: d.total, phase: d.phase.slice(0, 12) } };
	} catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

/** The rollup of the run `runId`, when a launch noted its parent todo and the child's ledger wrote a file for it naming that parent's session; read again only when the folder changed. */
export function rollupOf(runId: string, now = Date.now(), agentDir: () => string = getAgentDir): Rollup | undefined {
	const noted = runs().get(runId);
	if (!noted) return undefined;
	const cache = reads(), dir = join(agentDir(), "todo-ledger", "rollup", noted.uid);
	let read = cache.get(dir);
	if (!read || now - read.at >= LOOK_MS) {
		let mtimeMs = -1;
		try { mtimeMs = statSync(dir).mtimeMs; } catch { /* no rollup yet */ }
		if (read && read.mtimeMs === mtimeMs) read.at = now;
		else {
			let names: string[] = [];
			try { if (mtimeMs >= 0) names = readdirSync(dir).filter((n) => n.endsWith(".json")).slice(0, MAX_FILES); } catch { /* gone meanwhile */ }
			read = { at: now, mtimeMs, files: names.flatMap((n) => readRollup(join(dir, n)) ?? []) };
			cache.set(dir, read);
			while (cache.size > 100) cache.delete(cache.keys().next().value!);
		}
	}
	return read.files.find((f) => f.run === runId && f.session === noted.session)?.rollup;
}

/** A row's words for it: `child 3/5, shown`. */
export const rollupText = (r: Rollup) => `child ${r.done}/${r.total}, ${r.phase}`;

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifacts, readJson } from "./netdata.ts";

// The straggler record (docs/specs/2026-12-01-straggler-rescue.md S5): `straw-boss-stragglers.json` in the artifacts folder of a run's launcher, beside the launch records and the park record.
// It says what was told of each run (so a notice is said once, a /reload and a successor included), the terminal each tracked run had (the restore proof), and the rescues of each session file
// (the loop rule). A successor after a rotation reads its predecessor's folder; only the head of the lineage writes.

export const RECORD = "straw-boss-stragglers.json";
/** What became of a run: told in a notice (`offered`, `delivered`, `watching`), left (`skipped`, `stale`), its pane being closed for a rescue (`adopting`), rescued, or stopped by a close-out. */
export type RecordState = "offered" | "delivered" | "watching" | "skipped" | "stale" | "adopting" | "rescued" | "closed-out";
export interface RunEntry { file: string; name: string; state: RecordState; at: string; to?: string; why?: string; rescuedBy?: string; pane?: string; /** The close-out record's key, for `closed-out`. */ closeout?: string }
export interface StragglerRecord { v: 1; runs: Record<string, RunEntry>; notes: Record<string, { pane: string; terminal: string }>; rescues: Record<string, { at: string; run: string }[]> }

const empty = (): StragglerRecord => ({ v: 1, runs: {}, notes: {}, rescues: {} });
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** The record of the launcher whose session file is `launcher`. */
export const recordFile = (launcher: string) => join(artifacts(launcher), RECORD);

/** The record, or an empty one when it is missing or unreadable. */
export function readRecord(launcher: string): StragglerRecord {
	try {
		const r = JSON.parse(readFileSync(recordFile(launcher), "utf8")) as Partial<StragglerRecord>;
		return { v: 1, runs: obj(r.runs) ? (r.runs as StragglerRecord["runs"]) : {}, notes: obj(r.notes) ? (r.notes as StragglerRecord["notes"]) : {}, rescues: obj(r.rescues) ? (r.rescues as StragglerRecord["rescues"]) : {} };
	} catch {
		return empty();
	}
}

/** Writes the record whole: a temporary file renamed over it, mode 0600. */
export function writeRecord(launcher: string, record: StragglerRecord): void {
	const f = recordFile(launcher);
	mkdirSync(join(f, ".."), { recursive: true });
	const temp = `${f}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
	renameSync(temp, f);
}

/** Reads the record, applies `change`, and writes it back. */
export function updateRecord(launcher: string, change: (r: StragglerRecord) => void): StragglerRecord {
	const r = readRecord(launcher);
	change(r);
	writeRecord(launcher, r);
	return r;
}

/** What a reopened worker's own sb leaves beside its session file (reopened.ts): the run it still is, and the pane and terminal it runs in now. Only that pi writes it. `main`: the boss made it a main, so it is no worker any more. */
export interface WorkerMark { run: string; launcher: string; pane: string; terminal: string; at: string; main?: true }
const markFile = (session: string) => `${session}.sb-worker.json`;
export function readMark(session: string): WorkerMark | undefined {
	const m = readJson(markFile(session)) as Partial<WorkerMark>;
	return [m.run, m.launcher, m.pane, m.terminal].every((v) => typeof v === "string") ? (m as WorkerMark) : undefined;
}
export function writeMark(session: string, mark: WorkerMark): void {
	const temp = `${markFile(session)}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(mark), { mode: 0o600 });
	renameSync(temp, markFile(session));
}

import { readFileSync, renameSync, writeFileSync } from "node:fs";

// Its own module: the tree reader (netdata.ts) reads the mark, and stragglerrecord.ts imports the tree reader.

/** What a reopened worker's own sb leaves beside its session file (reopened.ts): the run it still is, and the pane and terminal it runs in now. Only that pi writes it. `main`: the boss made it a main, so it is no worker any more. */
export interface WorkerMark { run: string; launcher: string; pane: string; terminal: string; at: string; main?: true }
const markFile = (session: string) => `${session}.sb-worker.json`;
export function readMark(session: string): WorkerMark | undefined {
	let m: Partial<WorkerMark>;
	try { m = (JSON.parse(readFileSync(markFile(session), "utf8")) ?? {}) as Partial<WorkerMark>; } catch { return undefined; }
	return [m.run, m.launcher, m.pane, m.terminal].every((v) => typeof v === "string") ? (m as WorkerMark) : undefined;
}
export function writeMark(session: string, mark: WorkerMark): void {
	const temp = `${markFile(session)}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(mark), { mode: 0o600 });
	renameSync(temp, markFile(session));
}

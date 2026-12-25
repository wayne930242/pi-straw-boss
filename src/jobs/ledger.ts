import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { knownStart, storedStart } from "../procstart.ts";
import { type JobKind, type JobRun, type JobWait, type JobWire, jobIdOk, NAME, type Outcome } from "../link/jobwire.ts";

// The ledgers of the job wire (docs/specs/2026-12-06-straw-link-later.md §0): one JSON file per job on each side, under `<state dir>/jobs/`, outside `link/` so a local session can `read` them (a remote
// turn cannot: the state folder is under the agent folder, on its deny list). Only the sb server writes a record, by rename (the pool store's pattern without its lock: there is one writer); `job exec`
// writes its own `out.log` and `exit.json` beside the runner's record. No pi imports.
//   run/<id>.json   the runner's record: the request, its state, the process, the last answer sent (for a redelivered `run`)
//   run/<id>/       the run's folder: out.log, exit.json, result.txt, query.sql (7 days; the query text in the record 14)
//   ask/<id>.json   the requester's record: the session, the device, what was sent, the states received, the result
//   in/<id>/        the file a result carried (mode 600, 7 days)

export const DAY = 24 * 3600_000, FILES_KEEP_MS = 7 * DAY, QUERY_KEEP_MS = 14 * DAY;
export const RUN_STATES = ["queued", "approval", "running", "done", "refused"] as const;
export type RunState = (typeof RUN_STATES)[number];
/** A JobWire as JSON keeps it: a result's file bytes in base64. */
export type StoredWire = Omit<Extract<JobWire, { op: "result" }>, "file"> & { file?: { name: string; bytes: number; sha256: string; gz: string; truncated: boolean } } | Exclude<JobWire, { op: "result" }>;
export interface RunRecord {
	v: 1; id: string; kind: JobKind; team: string; from: string; fromLabel: string; request: JobRun; sentAt: number; at: number; state: RunState;
	/** What the run waits for while queued: room on the device, an approval (evidence), or a slot of the runner. */
	wait?: JobWait;
	/** Evidence: who approved and how; when the standing main was told; the boss's card (its workspace and id) once it fell back to one. */
	approval?: { by: string; at: number; via: "auto" | "standing" | "boss" }; toldAt?: number; card?: { ws: string; id: string };
	/** The running process (`job exec` or the evidence command), as jobs/proc.ts keeps it: `starting` is written before the spawn, the pid right after it, its start time as `ps` gives it once read (the
	 * pid's identity), and when it started. */
	starting?: number; pid?: number; started?: string; startedAt?: number;
	/** A4: the box's checkout of `repo`, the worktree the job runs in, the sha it fetched, and the pool claim that counts its points. */
	checkout?: string; worktree?: string; sha?: string; claim?: { key: string; item: string; n: number; uid?: string };
	/** A4: the job's definition as it was when the run started (a later change of config.json does not move a running job), and the summary regex's source. */
	job?: { repo: string; argv: string[]; class: "test" | "build" | "browser"; points: number; timeoutMin: number; summary?: string; keep: boolean };
	/** Why a running or queued run was stopped: `cancelled` by its sender, `revoked` by a roster, trust or hold change, `timeout` at its limit (its group is reaped: jobs/proc.ts `stop`). */
	stopped?: "cancelled" | "revoked" | "timeout";
	last?: StoredWire; endedAt?: number;
}
export interface AskState { op: "sent" | "queued" | "refused" | "result" | "note" | "stale"; at: number; wait?: JobWait; position?: number; why?: string }
export interface AskRecord {
	v: 1; id: string; n: number; kind: JobKind; session: string; sessionName: string; ws?: string; team: string; device: string; deviceLabel: string; sent: JobRun; at: number; states: AskState[];
	result?: { outcome: Outcome; exit?: number; ms: number; sha?: string; line: string; file?: { path: string; bytes: number; truncated: boolean } };
	/** The session the line reached in the end (its successor, the workspace's standing main), or `logged` when none was live. */
	delivered?: string;
}

export const jobsDir = (stateDir: string) => join(stateDir, "jobs");
const checked = (id: string) => { if (!jobIdOk(id)) throw new Error(`not a job id: ${String(id).slice(0, 40)}`); return id; };
export const runFile = (stateDir: string, id: string) => join(jobsDir(stateDir), "run", `${checked(id)}.json`);
export const runWork = (stateDir: string, id: string) => join(jobsDir(stateDir), "run", checked(id));
export const askFile = (stateDir: string, id: string) => join(jobsDir(stateDir), "ask", `${checked(id)}.json`);
export const inDir = (stateDir: string, id: string) => join(jobsDir(stateDir), "in", checked(id));

function put(file: string, value: unknown): void {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, `${JSON.stringify(value, storedStart)}\n`, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
const readJson = <T>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8"), knownStart) as T; } catch { return undefined; } };
const ids = (dir: string) => { try { return readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)).map((n) => n.slice(0, 32)); } catch { return []; } };

export const writeRun = (stateDir: string, r: RunRecord) => put(runFile(stateDir, r.id), r);
/**
 * The one way a runner changes a record it already wrote: `change` is applied only while the record is in one of the states `from`, read fresh from the file. Undefined when it moved on (a cancel, a
 * refusal or an end got there first), so the caller does nothing further: a stale copy is never written back over a newer state.
 */
export function transition(stateDir: string, id: string, from: readonly RunState[], change: Partial<RunRecord>): RunRecord | undefined {
	const now = readRun(stateDir, id);
	if (!now || !from.includes(now.state)) return undefined;
	const next = { ...now, ...change };
	writeRun(stateDir, next);
	return next;
}
export function readRun(stateDir: string, id: string): RunRecord | undefined {
	const r = jobIdOk(id) ? readJson<RunRecord>(runFile(stateDir, id)) : undefined;
	return r?.v === 1 && r.id === id && (RUN_STATES as readonly string[]).includes(r.state) ? r : undefined;
}
export const readRuns = (stateDir: string): RunRecord[] => ids(join(jobsDir(stateDir), "run")).flatMap((id) => ((r) => (r ? [r] : []))(readRun(stateDir, id)));
export const writeAsk = (stateDir: string, a: AskRecord) => put(askFile(stateDir, a.id), a);
export function readAsk(stateDir: string, id: string): AskRecord | undefined {
	const a = jobIdOk(id) ? readJson<AskRecord>(askFile(stateDir, id)) : undefined;
	return a?.v === 1 && a.id === id ? a : undefined;
}
export const readAsks = (stateDir: string): AskRecord[] => ids(join(jobsDir(stateDir), "ask")).flatMap((id) => ((a) => (a ? [a] : []))(readAsk(stateDir, id)));
/** The requester's next number of a kind: `J<n>` for a job, `E<n>` for evidence. */
export const nextAskN = (stateDir: string, kind: JobKind) => Math.max(0, ...readAsks(stateDir).filter((a) => a.kind === kind).map((a) => a.n)) + 1;
export const askLabel = (a: Pick<AskRecord, "kind" | "n">) => `${a.kind === "job" ? "J" : "E"}${a.n}`;
/** A requester's record by `J7`, `E4`, or the id or its first 8 hex. */
export function findAsk(stateDir: string, key: string): AskRecord | undefined {
	const k = key.trim(), all = readAsks(stateDir);
	return all.find((a) => askLabel(a) === k.toUpperCase()) ?? all.find((a) => a.id === k) ?? (k.length >= 8 ? all.find((a) => a.id.startsWith(k.toLowerCase())) : undefined);
}

/** The file a result carried, written mode 600 under `in/<id>/` as `<name>.<ext>`; its path. */
export function writeIn(stateDir: string, id: string, name: string, ext: string, bytes: Buffer): string {
	if (!NAME.test(name) || !/^[a-z]{1,8}$/.test(ext)) throw new Error("a result file is named by a config key and a short extension");
	const dir = inDir(stateDir, id);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, `${name}.${ext}`);
	writeFileSync(file, bytes, { mode: 0o600 });
	chmodSync(file, 0o600);
	return file;
}
export function writeMeta(stateDir: string, id: string, meta: Record<string, unknown>): void { put(join(inDir(stateDir, id), "meta.json"), meta); }

export const storeWire = (m: JobWire): StoredWire => (m.op === "result" && m.file ? { ...m, file: { ...m.file, gz: m.file.gz.toString("base64") } } : (m as StoredWire));
export const loadWire = (m: StoredWire): JobWire => (m.op === "result" && m.file ? { ...m, file: { ...m.file, gz: Buffer.from(m.file.gz, "base64") } } : (m as JobWire));

const age = (path: string, now: number) => { try { return now - statSync(path).mtimeMs; } catch { return -1; } };
/**
 * What is past its keep goes: a run's folder (its log and result) and a requester's received file after 7 days from their last change; an ended run's record after 14 (with its query text); a requester's
 * record after 14. Live runs are never touched.
 */
export function purgeJobs(stateDir: string, now: number): number {
	let gone = 0;
	const drop = (path: string) => { rmSync(path, { recursive: true, force: true }); gone++; };
	for (const r of readRuns(stateDir)) {
		if (r.state !== "done" && r.state !== "refused") continue;
		const end = r.endedAt ?? r.at;
		if (now - end > FILES_KEEP_MS && age(runWork(stateDir, r.id), now) >= 0) drop(runWork(stateDir, r.id));
		if (now - end > QUERY_KEEP_MS) drop(runFile(stateDir, r.id));
	}
	for (const a of readAsks(stateDir)) {
		if (age(inDir(stateDir, a.id), now) > FILES_KEEP_MS) drop(inDir(stateDir, a.id));
		const last = a.states.at(-1)?.at ?? a.at;
		if (now - last > QUERY_KEEP_MS && (a.result || a.states.some((s) => s.op === "refused" || s.op === "stale"))) drop(askFile(stateDir, a.id));
	}
	return gone;
}

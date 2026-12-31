import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { expireSessions, type SessionCheck } from "./eventexpiry.ts";
import type { EventSession } from "./eventsession.ts";
import { changeHistory, fenceExpiry } from "./historylock.ts";
import { join } from "node:path";
import type { ConversationInfo } from "./bossconv.ts";
import { readRecovery } from "./crashretry.ts";
import { digest, directory, owned, parse, stat } from "./queuejournal.ts";
import type { Slot } from "./record.ts";
import { ensureDir, safe, towerDir, writeDurable, writeDurableText } from "./towerstore.ts";

// What a tower service keeps about its runs (docs/specs/2026-10-26-sb-backend.md, State): `runs/<run id>.json` (the last 50), `notes.jsonl` (handoff notes: the last 10 of each kind), and `timer.json`
// (the one pending `wakeAfter`). Each file is written by rename, flushed, mode 600, in the service's 700 folder.

export const KEEP_RUNS = 50;
export const KEEP_NOTES = 10;
export type Outcome = "done" | "timeout" | "crashed" | "quit" | "herdr-restart";
/** One run: a pi session the service started (older records can describe a pi the boss started by hand). */
export interface RunRecord {
	id: string;
	workspace: string;
	kind: "local" | "ally";
	/** An ally run: the device, its label, the team, and the level it was claimed at (B6). */
	device?: string;
	deviceLabel?: string;
	deviceShort?: string;
	team?: string;
	teamName?: string;
	level?: string;
	pane: string;
	/** The Herdr agent name the run was started under; unique per run (the broker treats a name and cwd as one mailbox identity). */
	agent: string;
	/** pi's PID and its start time, read from Herdr's process list right after the start: a claim must match them. */
	pid?: number;
	started?: string;
	/** On Linux the start of that process as /proc tells it (procs/birth.ts), which a corrected wall clock does not move: where a record has it, it decides. */
	birth?: string;
	/** A headless run (towerRuns.headless): the server's child, which dies with the server that started it, so a later server takes nothing back from it. */
	headless?: true;
	/** The processes between Herdr's listed one and pi's own, when pi was started through a wrapper (`cmd.exe /c pi.cmd`): the listed one first. A kill takes pi's own and then the listed one. */
	via?: number[];
	/** An ally run: the terminal its pane ran in when it was split off; a recovered run proves its pane by it (RVSEAT5-F002). */
	terminal?: string;
	/** Only a new, server-launched workspace event has a private session. */
	eventSession?: EventSession;
	/** The pi session file, once the pane reports it. */
	file?: string;
	startedAt: string;
	endedAt?: string;
	outcome?: Outcome;
	/** The ids of the events the run took. */
	events: string[];
	/**
	 * The ones of them its tool calls settled, each by the call's own word (runtools.ts `ToolResult.settles`): its end, whatever it was, hands none of them to another run. A run of this build starts with `[]`; a record without it is
	 * of a build before the acks (`legacyRecord`).
	 */
	acted?: string[];
	/**
	 * The ones its `tower_done` note covers, a copy of the note's own row (`NoteRow.covers`), kept before the server answered the call: a restart after that ends the run as done and hands none of them on (MIDRUN-F006). A record
	 * that lost the copy reads it off the row (`withCovers`).
	 */
	covered?: string[];
	/** An ally run: the ids of the inbox messages it was given at its start (at most 5); a message that comes later waits for the next run. */
	admitted?: string[];
	/** Claimed once: a second claim for the same run is refused (a server restart's reconnect is the one exception). */
	claimed?: true;
	/** No backlog at a transient exit. This verdict and the outcome commit together, never on a loop hold. */
	retryOwn?: true;
	/** Pane run only. Last owner contact (epoch ms, adjusted for measured sleep), sleep credit against the run cap, and an observed loss pending process exit. Never a token. */
	lease?: { at: number; slept?: number; lostAtLoad?: number };
	/** A Windows stop left the run's pi alone: the next server finds the record without an outcome and records `quit` when that pi is gone. */
	left?: true;
	/** Legacy records only: the boss started pi in the standing pane by hand. */
	hand?: true;
	/** A boss conversation (bossconv.ts): the run a present boss event woke when no local run was live. How it began; absent on an event run. */
	conversation?: ConversationInfo;
	/** An event run the boss spoke in (a present boss event reached it, or they typed in it): when they first did. The next conversation's brief names the run. */
	bossIn?: string;
	/** A conversation whose session file was reported before pi wrote it: still waiting for the file. A server restart takes the wait up again (a refused file is not waited for). */
	deferred?: true;
	/** The boss turns of that conversation so far, kept while the file is awaited (no pointer is the run's yet to hold them). */
	turns?: number;
	/** The boss asked for a new session while the file was awaited: the pointer is marked fresh when it is kept, also after a restart. */
	fresh?: true;
	/** The head tower's run: which chapter of its one conversation it resumes or begins, since when, and the boss turns so far; a chapter that begins says why and carries the recap of the last lines (headchapters.ts). */
	chapter?: { n: number; since: string; turns: number; resumed: boolean; why?: string; recap?: string[] };
	/** A short word on why it ended (the quit failed, the pane vanished). */
	detail?: string;
}
export interface NoteRow {
	kind: "local" | "ally";
	device?: string;
	run: string;
	at: string;
	note: string;
	/** A `tower_done` note: the events of the run it covers, in the one row that commits both (MIDRUN-F006). A note that could not be written covers nothing. */
	covers?: string[];
}

const runsDir = (slot: Slot, workspace: string) => join(towerDir(slot, workspace), "runs");
const readJson = <T>(file: string): T | undefined => {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return undefined;
	}
};

export function writeRun(slot: Slot, run: RunRecord): void {
	ensureDir(towerDir(slot, run.workspace));
	ensureDir(runsDir(slot, run.workspace));
	changeHistory(slot, () => writeDurable(join(runsDir(slot, run.workspace), `${safe(run.id)}.json`), run));
}
/** The events a run settled: what its calls settled and what its accepted `tower_done` covers, of the ones it took. */
export const settledOf = (rec: Pick<RunRecord, "events" | "acted" | "covered">): Set<string> => new Set([...(rec.acted ?? []), ...(rec.covered ?? [])].filter((id) => rec.events.includes(id)));
/**
 * What an ally run's end says of its messages (work/piece.ts): done only when it had settled every one it was given or took, however it ended, since its end hands on none of these (runend.ts `allyEnd`); an earlier build's record holds no acks, so its
 * `done` stands. A message it left goes to the next run or is dropped, and nobody has done it. `settled` are the ones it did finish with; the record does not tell an answer from a word that the work is under way.
 */
export function runFate(rec: Pick<RunRecord, "outcome" | "events" | "admitted" | "acted" | "covered">): { how: "done" | "lost"; settled: Set<string> } {
	const settled = settledOf(rec), all = [...(rec.admitted ?? []), ...rec.events];
	return { how: (rec.outcome === "done" && legacyRecord(rec)) || (all.length > 0 && all.every((id) => settled.has(id))) ? "done" : "lost", settled };
}
/** A record of a build before the acks: it says nothing of what its run settled, so the car slip guard's restart rule of 0.117.3 still holds for it (runevents.ts `unforwardedSlip`). */
export const legacyRecord = (rec: Pick<RunRecord, "acted" | "covered">): boolean => rec.acted === undefined && rec.covered === undefined;
export const readRun = (slot: Slot, workspace: string, id: string) => readJson<RunRecord>(join(runsDir(slot, workspace), `${safe(id)}.json`));
/** Every run record of a workspace, oldest first (by start). */
export function listRuns(slot: Slot, workspace: string): RunRecord[] {
	let names: string[] = [];
	try {
		names = readdirSync(runsDir(slot, workspace)).filter((n) => n.endsWith(".json"));
	} catch { return []; }
	return names.flatMap((n) => {
		const run = readJson<RunRecord>(join(runsDir(slot, workspace), n));
		return run && typeof run.id === "string" && typeof run.startedAt === "string" ? [run] : [];
	}).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

// Keep the wait apart from the run files (*.json). A restart must distinguish a
// missing record from a tower that has never run. Late calls can still add acks.
const exitFile = (slot: Slot, workspace: string) => join(runsDir(slot, workspace), "queue-exit");
const exitKey = (r: RunRecord) => digest(JSON.stringify([r.workspace, r.id, r.kind, r.startedAt, r.pid, r.started, r.claimed, r.endedAt, r.outcome, r.retryOwn, r.events, r.lease]));
export function waitingExit(slot: Slot, workspace: string, records: RunRecord[]) {
	const file = exitFile(slot, workspace);
	if (!directory(runsDir(slot, workspace)) || !stat(file)) return;
	const key = parse<unknown>(owned(file));
	const match = records.find(r => r.kind === "local" && exitKey(r) === key);
	if (!match) throw new Error("Missing tower exit evidence");
	return match;
}
export function saveExitWait(slot: Slot, workspace: string, run?: RunRecord) {
	const file = exitFile(slot, workspace);
	if (run) writeDurable(file, exitKey(run));
	else rmSync(file);
}

/** Keeps the last KEEP_RUNS records; a run that has not ended is never removed. */
export function pruneRuns(slot: Slot, workspace: string, check?: SessionCheck) {
	if (!existsSync(runsDir(slot, workspace))) return;
	const dropped: RunRecord[] = [];
	const commit = changeHistory(slot, () => {
		const all = listRuns(slot, workspace);
		if (all.length <= KEEP_RUNS) return;
		// Ally runs continue during an exit wait or a local crash loop. Keep the
		// evidence for both, including a hold written before it named its run.
		const hold = readRecovery(slot, workspace), exit = waitingExit(slot, workspace, all);
		const pinned = hold?.due === undefined ? undefined : hold.run ?? all.findLast(r => r.kind === "local")?.id;
		for (const run of all.filter(r => r.id !== pinned && r !== exit).slice(0, all.length - KEEP_RUNS)) if (run.outcome) {
			const file = join(runsDir(slot, workspace), `${safe(run.id)}.json`);
			if (JSON.stringify(readJson(file)) !== JSON.stringify(run)) continue;
			unlinkSync(file);
			dropped.push(run);
		}
		if (check && dropped.some(r => r.eventSession?.seal)) return fenceExpiry(slot);
	});
	if (check && commit) return expireSessions(slot, workspace, dropped, check, commit).catch(() => { /* no proof, leave the files */ });
}

const notesFile = (slot: Slot, workspace: string) => join(towerDir(slot, workspace), "notes.jsonl");
export function readNotes(slot: Slot, workspace: string): NoteRow[] {
	try {
		return readFileSync(notesFile(slot, workspace), "utf8").split("\n").flatMap((line) => {
			try {
				const row = JSON.parse(line) as NoteRow;
				if (row?.covers !== undefined && !(Array.isArray(row.covers) && row.covers.every((x) => typeof x === "string"))) delete row.covers;
				return typeof row?.note === "string" && (row.kind === "local" || row.kind === "ally") ? [row] : [];
			} catch { return []; }
		});
	} catch { return []; }
}
/** Adds a handoff note and keeps the last KEEP_NOTES of its kind (an ally's notes per device); local and ally notes never cross. */
export function addNote(slot: Slot, workspace: string, row: NoteRow): void {
	ensureDir(towerDir(slot, workspace));
	const same = (r: NoteRow) => r.kind === row.kind && r.device === row.device;
	const all = [...readNotes(slot, workspace), row], mine = all.filter(same);
	if (mine.length <= KEEP_NOTES) return void appendFileSync(notesFile(slot, workspace), `${JSON.stringify(row)}\n`, { mode: 0o600 });
	const drop = new Set(mine.slice(0, mine.length - KEEP_NOTES));
	writeDurableText(notesFile(slot, workspace), all.filter((r) => !drop.has(r)).map((r) => JSON.stringify(r)).join("\n") + "\n");
}
/** The run records with what each one's `tower_done` note covers: a record that lost its copy (`covered`) gets it back from the note's row, which is the commit of both (MIDRUN-F006). */
export function withCovers(slot: Slot, workspace: string, records: RunRecord[]): RunRecord[] {
	const covers = new Map(readNotes(slot, workspace).flatMap((n) => (n.covers ? [[n.run, n.covers] as const] : [])));
	return records.map((r) => (r.covered === undefined && covers.has(r.id) ? { ...r, covered: [...covers.get(r.id)!] } : r));
}
/** The last note of a kind (for an ally, of a device). */
export const lastNote = (slot: Slot, workspace: string, kind: "local" | "ally", device?: string) => readNotes(slot, workspace).filter((r) => r.kind === kind && r.device === device).at(-1);

const timerFile = (slot: Slot, workspace: string) => join(towerDir(slot, workspace), "timer.json");
/** The pending `wakeAfter`: one per workspace; a later one replaces it. */
export const readTimer = (slot: Slot, workspace: string) => readJson<{ at: number; asked: string }>(timerFile(slot, workspace));
export function writeTimer(slot: Slot, workspace: string, value: { at: number; asked: string }): void {
	ensureDir(towerDir(slot, workspace));
	writeDurable(timerFile(slot, workspace), value);
}
export const clearTimer = (slot: Slot, workspace: string) => rmSync(timerFile(slot, workspace), { force: true });

// Replies a run is waiting for: a send with `reply` expected whose answer has not come. The brief lists them as open obligations; a message from the one it was asked of clears it. 24 h, at most 20.
export interface Expect { to: string; name: string; at: number; first: string }
const expectsFile = (slot: Slot, workspace: string) => join(towerDir(slot, workspace), "expects.json");
export const EXPECT_KEEP_MS = 24 * 3600_000;
export function readExpects(slot: Slot, workspace: string, now: number): Expect[] {
	const found = readJson<{ entries?: Expect[] }>(expectsFile(slot, workspace));
	return (Array.isArray(found?.entries) ? found.entries : []).filter((e) => typeof e?.to === "string" && typeof e.at === "number" && now - e.at <= EXPECT_KEEP_MS);
}
export function addExpect(slot: Slot, workspace: string, row: Expect, now: number): void {
	ensureDir(towerDir(slot, workspace));
	writeDurable(expectsFile(slot, workspace), { entries: [...readExpects(slot, workspace, now).filter((e) => e.to !== row.to), row].slice(-20) });
}
export function clearExpect(slot: Slot, workspace: string, from: string, now: number): void {
	const was = readExpects(slot, workspace, now);
	if (was.some((e) => e.to === from)) writeDurable(expectsFile(slot, workspace), { entries: was.filter((e) => e.to !== from) });
}

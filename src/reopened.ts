import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { turnEnded } from "./cut.ts";
import { readJson } from "./netdata.ts";
import { lineageOf, sessionFile } from "./pool/lineage.ts";
import { sessionNotes } from "./revive.ts";
import { plain } from "./safetext.ts";
import { newTerminal } from "./straggler.ts";
import { readRecord, RECORD } from "./stragglerrecord.ts";
import { readMark, writeMark } from "./workermark.ts";
import { endsOfFile, idOfFile, noEnds, runsOf } from "./stragglerscan.ts";

// A worker's side of a Herdr restart (docs/specs/2026-12-01-straggler-rescue.md §4a). Herdr reopens a subagent's pane by its session file, without the launch environment, so its pi loads all of a main's code.
// Here it finds out that it still is a worker: its launcher's own records name its session file, its pane, and the terminal it had before. It then joins no net, and ends as a finished worker does: with an
// `.exit` its launcher reads (stragglers.ts), and with its pane. Anything less than that proof leaves the session what it was: a main taken for a worker is worse than a worker taken for a main.

/** The custom message that tells a reopened worker who it is. */
export const WORKER = "straw-boss-worker";
const POLICY = ".pi-herdr-subagent-policy.json";
/** The states of a run its launcher still waits for; none is a run it was not told of yet, `adopting` one whose pane did not close. */
const WAITED = [undefined, "watching", "offered", "adopting"];

export interface Worker { run: string; launcher: string; /** The main at the top, from its launch script. */ top?: string; name: string; main: string; interactive: boolean; /** The tools its launch denied it. */ denied: string[]; /** This start is the first in this terminal: it was not told yet. */ fresh: boolean }
interface Seat { sessions: string; stateDir: string; file: string; pane?: string; terminal?: string; now: number }

const dirs = (path: string) => { try { return readdirSync(path); } catch { return []; } };

/** The run this session still is, or undefined: unknown is no worker. The search costs one read of each launcher's record, and only a session with a subagent's policy beside it pays that. */
export function workerOf(seat: Seat): Worker | undefined {
	try { return find(seat); } catch { return undefined; }
}
function find({ sessions, stateDir, file, pane, terminal, now }: Seat): Worker | undefined {
	const policy = readJson(`${file}${POLICY}`), mark = readMark(file);
	if (!pane || !terminal || policy.owner !== "public" || policy.persistent === true) return undefined;
	const at = { pane, terminal, shape: "plain" as const };
	for (const project of dirs(sessions)) for (const id of dirs(join(sessions, project, "artifacts"))) {
		const folder = join(sessions, project), { notes, runs: told } = readRecord(join(folder, `${id}.jsonl`));
		const noted = Object.keys(notes).filter((run) => newTerminal({ surface: pane, noted: notes[run], pane: at }));
		const launcher = noted.length ? dirs(folder).find((n) => n.endsWith(`_${id}.jsonl`)) : undefined;
		if (!launcher) continue;
		const own = join(folder, launcher), mine = runsOf(own, now).filter((r) => r.session === file).sort((a, b) => (b.generated ?? b.activityMs) - (a.generated ?? a.activityMs))[0];
		if (!mine || mine.surface !== pane || !noted.includes(mine.id) || mine.done || mine.persistent || (mark?.main && mark.run === mine.id) || !WAITED.includes(told[mine.id]?.state)) continue;
		const heads = lineageOf(stateDir, id), ends = noEnds();
		for (const f of new Set([own, ...heads.flatMap((h) => sessionFile(stateDir, h) ?? [])])) endsOfFile(f, ends);
		if (ends.ids.has(mine.id) || ends.cancels.has(mine.id)) continue;
		const head = heads.at(-1)!, main = sessionNotes(sessionFile(stateDir, head) ?? own).name;
		return { run: mine.id, launcher: own, ...(mine.top ? { top: mine.top } : {}), name: one(mine.name), main: `${main ? `«${one(main)}» ` : ""}(session ${head.slice(0, 8)})`, interactive: !mine.autoExit, denied: Array.isArray(policy.deniedTools) ? policy.deniedTools.filter((t): t is string => typeof t === "string") : [], fresh: mark?.run !== mine.id || mark.terminal !== terminal };
	}
	return undefined;
}
const one = (text: string) => plain(text).replace(/\n/g, " ");

/** Leaves the mark its launcher goes by (stragglers.ts). `main`: the boss made it a main, for good. */
export const markWorker = (w: Worker, d: Pick<Seat, "file" | "pane" | "terminal" | "now">, main = false): void =>
	writeMark(d.file, { run: w.run, launcher: idOfFile(w.launcher), pane: d.pane!, terminal: d.terminal!, at: new Date(d.now).toISOString(), ...(main ? { main: true as const } : {}) });

export const workerText = (w: Worker) => `Straw Boss: Herdr restarted and reopened this pane. You are still the worker «${w.name}» of main ${w.main}, not a tab's main agent, whatever an earlier message says. Go on with your task. Your monitors, loops and background processes may be gone: check the current state first. `
	+ (w.interactive ? "When you are done, write your report as your last message: Straw Boss shows it to your main, which takes you back. " : "The end of your turn is your end, as before: stay in the turn until all you started has returned, then write your report as your last message. Straw Boss brings it to your main and closes this pane. If you need a decision, end with the question: your main answers by resuming you. ")
	+ "Do not ask the boss about ticket tracking or setup, and do not wrap up, hand over or take other work.";
/** `alone`: no session of this workspace can become a main, so nothing says it could. */
export const barText = (w: Worker, alone: boolean) => `Herdr reopened this worker: it still is «${w.name}» of main ${w.main}, so it joins no net${alone ? "" : ". /boss makes it this tab's main instead"}`;
export const stayText = (w: Worker, why: string) => `${why}. This session is still the worker «${w.name}» of main ${w.main}`;

/** Whether a monitor of `session` still runs whose end wakes it (pi-todo-monitor's own loop file): the restart may have spared its runner, and a lost one is told as an end too. */
export function monitorDue(dir: string, session: string, now: number): boolean {
	const path = join(dir, `loops-${session}.json`);
	if (!existsSync(path)) return false;
	const loops = readJson(path)?.loops;
	return !Array.isArray(loops) || loops.some((l) => l?.monitorWaitId && l.status === "active" && l.trigger?.source === "monitor:done" && !(l.expiresAt <= now)); // a file that cannot be read may name one
}

/** Ends a reopened worker once it rested on a finished turn for two looks in a row, so a wake that is on its way still finds it. An interactive one ends only by its main or the boss. */
export function tendWorker(w: Worker, file: string, d: { resting(): boolean; end(): void }) {
	let rested = false, ended = false;
	return () => {
		if (ended || w.interactive) return;
		const rests = d.resting() && turnEnded(file);
		if (rests && rested) {
			try { writeFileSync(`${file}.exit`, JSON.stringify({ type: "done" })); } catch { return; } // tried again at the next look
			ended = true;
			d.end();
		}
		rested = rests;
	};
}

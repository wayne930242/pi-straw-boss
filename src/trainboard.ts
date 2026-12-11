import {points, type Sizing} from "./train/risk.ts";
import { chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Board, type BoardRemoved, type BoardStep, type CarRow, MAX_CARS, MAX_REMOVED, MAX_STEPS, MAX_TRAINS, readJsonFile, type ReadBudget, type Writer, type Yard, type YardTrain, trainboardDir, carsDir } from "./train/board.ts";
import { type CarFile, carFileName, type NoticeRecord, validateCarFile, validateNoticeRecord } from "./train/cars.ts";
import { compareCodes, isCode, isName, isObject, type Json, KINDS, type Kind } from "./train/spec.ts";
import type { StepStatus, Wait } from "./train/waits.ts";
import type { Acceptance } from "./train/accept.ts";

// The files a train's session writes (docs/specs/2026-11-07-train-workers.md §10) and the small readers around them: the frozen step the gate wrapper reads, the board derived from the todo list, the integrator's yard derived
// from its `train` todos, the sidebar's step token (§12), and the car files the `notice` check reads (§5.5). Pure but for the files: the guard (trainguard.ts) decides when to call them.

export interface Row { id: number; status: string; metadata?: Record<string, unknown> }
const STATUSES = new Set(["pending", "in_progress", "completed"]);
const sbOf = (row: Row): Json | undefined => (isObject(row.metadata?.sb) ? (row.metadata!.sb as Json) : undefined);

let counter = 0;
/** Writes `file` whole or not at all: a private temp file in its folder, renamed over it; the folders are 700 and the file 600. */
export function writePrivate(file: string, text: string, root: string): void {
	const folders: string[] = [];
	for (let dir = dirname(file); ; dir = dirname(dir)) {
		folders.unshift(dir);
		if (dir === root || dir === dirname(dir)) break;
	}
	for (const dir of folders) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
	}
	const temp = `${file}.${process.pid}.${counter++}.tmp`;
	try {
		writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
		renameSync(temp, file);
	} catch (error) {
		try { unlinkSync(temp); } catch { /* nothing was written */ }
		throw error;
	}
}

/** `<state>/trainboard/<project>/<code>/step-<id>.json`: the frozen step the wrapper runs (mode 600). */
export const stepFile = (stateDir: string, project: string, code: string, id: number) => {
	if (!isName(project) || !isCode(code) || !Number.isInteger(id) || id < 1) throw new Error(`sb: no step file for ${project}/${code} #${id}`);
	return join(trainboardDir(stateDir), project, code, `step-${id}.json`);
};
export function freezeStep(stateDir: string, project: string, code: string, id: number, text: string): string {
	const file = stepFile(stateDir, project, code, id);
	writePrivate(file, text, trainboardDir(stateDir));
	return file;
}

// ---- the board

export interface BoardInput { project: string; code: string; app: string; rows: readonly Row[]; cars: CarRow[]; /** The head of each manifest car by ticket: the removed cars carry it. */ heads?: ReadonlyMap<string, string>; writer: Writer; now: number; clears?: Board["clears"]; waits?: (step: BoardStep) => Wait[] }

/** The step of a row, as the board shows it; a row that is not a well-formed step is left out (the guard would have refused it, and a board must stay readable). */
function stepOf(row: Row): BoardStep | undefined {
	const sb = sbOf(row);
	if (!sb || !STATUSES.has(row.status) || !(KINDS as readonly string[]).includes(sb.kind as string) || typeof sb.name !== "string" || !Number.isInteger(sb.round) || (sb.round as number) < 1) return undefined;
	const spec = isObject(sb.spec) ? sb.spec : {}, result = isObject(sb.result) ? sb.result : undefined;
	const holds = isObject(spec.holds) ? (Object.fromEntries(Object.entries(spec.holds).filter(([k, v]) => (k === "lane" || k === "target") && isName(v))) as BoardStep["holds"]) : undefined;
	const load = isObject(spec.load) ? (Object.fromEntries(Object.entries(spec.load).filter(([k, v]) => ["max", "perCore", "weight"].includes(k) && typeof v === "number")) as BoardStep["load"]) : undefined;
	return {
		id: row.id, kind: sb.kind as Kind, name: sb.name.slice(0, 64), status: row.status as StepStatus, round: sb.round as number,
		...(holds && Object.keys(holds).length ? { holds } : {}), ...(load && Object.keys(load).length ? { load } : {}),
		...(typeof spec.lock === "string" && /^[a-z0-9-]{1,32}$/.test(spec.lock) ? { lock: spec.lock } : {}),
		...(row.status === "completed" && result && ["passed", "failed", "void"].includes(result.outcome as string) ? { outcome: result.outcome as "passed" | "failed" | "void" } : {}),
		...(row.status === "completed" && result?.outcome === "void" && ["superseded", "skipped"].includes(result.why as string) ? { why: result.why as "superseded" | "skipped" } : {}),
	};
}

/** The cars the current round's assemble step left out (its `spec.removed`, §3.5): the lowest such step of the round, well-formed entries only (a ticket without spaces, a reason), at most 32, a reason cut to the board's cap. */
function removedOf(rows: readonly Row[], round: number, heads?: ReadonlyMap<string, string>): BoardRemoved[] {
	const assemble = rows.filter((row) => { const sb = sbOf(row); return sb?.kind === "assemble" && sb.round === round; }).sort((a, b) => a.id - b.id)[0];
	const spec = assemble && isObject(sbOf(assemble)?.spec) ? (sbOf(assemble)!.spec as Json) : undefined;
	if (!Array.isArray(spec?.removed)) return [];
	return spec.removed.flatMap((car): BoardRemoved[] => {
		if (!isObject(car) || typeof car.ticket !== "string" || !car.ticket || car.ticket.length > 64 || /\s/.test(car.ticket) || typeof car.why !== "string" || !car.why.slice(0, 600).trim()) return [];
		return [{ ticket: car.ticket, why: car.why.slice(0, 600), ...(heads?.has(car.ticket) ? { head: heads.get(car.ticket)! } : {}) }];
	}).slice(0, MAX_REMOVED);
}

/** A train's board from its todo list: steps, the current round, its cars, the cars the round left out, and the waits of the steps in progress. The writer's `clears` are kept. */
export function buildBoard(i: BoardInput): Board {
	const steps = i.rows.flatMap((row) => stepOf(row) ?? []).slice(-MAX_STEPS).map((s) => {
		// A base wait (stacked trains §2) is never written: an older reader would refuse the board, as it would a lock wait.
		const waits = s.status === "in_progress" ? (i.waits?.(s) ?? []).filter((w) => !("base" in w)) : [];
		return waits.length ? { ...s, waits: waits.slice(0, 8) } : s;
	});
	const round = steps.reduce((top, s) => Math.max(top, s.round), 1);
	const removed = removedOf(i.rows, round, i.heads);
	return { v: 1, project: i.project, app: i.app, code: i.code, writer: i.writer, updated: new Date(i.now).toISOString(), round, cars: i.cars.slice(0, MAX_CARS), steps, ...(removed.length ? { removed } : {}), ...(i.clears?.length ? { clears: i.clears } : {}) };
}

const GLYPH = { waiting: "\uF254", running: "\uF04B", passed: "\uF00C", failed: "\uF00D", rollback: "\uF0E2" };
/** The sidebar's `sb_step` token (§12): a glyph for the current step's state and its kind, at most 24 characters. The current step is the lowest one in progress, else the newest that completed. */
export function stepToken(steps: readonly Pick<BoardStep, "id" | "kind" | "status" | "outcome" | "waits">[]): string | undefined {
	const going = steps.filter((s) => s.status === "in_progress").sort((a, b) => a.id - b.id)[0];
	const done = steps.filter((s) => s.status === "completed").sort((a, b) => b.id - a.id)[0];
	const step = going ?? done;
	if (!step) return undefined;
	const glyph = going ? (going.waits?.length ? GLYPH.waiting : going.kind === "rollback" ? GLYPH.rollback : GLYPH.running) : done!.outcome === "failed" ? GLYPH.failed : GLYPH.passed;
	return Array.from(`${glyph} ${step.kind}`).slice(0, 24).join("");
}

// ---- the integrator's yard (§7.4, §10)

/** What the code verified of a car's acceptance (`acceptanceOf`); a word a model wrote on the car is never read. */
export type Acceptor = (car: CarRow, app: string) => Acceptance;
export interface YardInput { sizing?: (app: string) => Sizing | undefined; project: string; rows: readonly Row[]; writer: Writer; now: number; /** Left out, no car claims anything (`unverified`). */ acceptance?: Acceptor }

/** The car as the yard shows it: whatever `accepted` or `unverified` the todo carried is dropped, and the verified state is put in its place. */
export function carWith(car: CarRow, app: string, acceptance: Acceptor | undefined): CarRow {
	const { accepted: _accepted, unverified: _unverified, ...rest } = car;
	return { ...rest, ...(acceptance ? acceptance(car, app) : { unverified: true as const }) };
}

/** The yard of the project: one train per `train` todo, forming while it is pending, departing while its manifest is with the tower, opened (with the train's session) or refused when it completed. */
export function buildYard(i: YardInput): Yard {
	const byCode = new Map<string, YardTrain>();
	for (const row of i.rows) {
		const sb = sbOf(row);
		if (!sb || sb.kind !== "train" || !STATUSES.has(row.status) || sb.project !== i.project || !isCode(sb.train) || !isName(sb.app) || !isObject(sb.spec) || !Array.isArray(sb.spec.cars)) continue;
		const result = isObject(sb.result) ? sb.result : undefined;
		const status = row.status === "pending" ? "forming" : row.status === "in_progress" ? "departing" : result?.outcome === "passed" ? "opened" : "refused";
		let departs = isObject(sb.spec.departs) ? (sb.spec.departs as YardTrain["departs"]) : undefined;
		const limits = i.sizing?.(sb.app), cars = sb.spec.cars as CarRow[];
		if (limits?.budget !== undefined) departs = {maxCars:limits.maxCars,maxWaitMin:limits.maxWaitMin,oldest:cars.find(c=>c.arrived)?.arrived ?? new Date(i.now).toISOString(),...departs,budget:limits.budget,points:cars.reduce((n,c)=>n+(c.risk ? points[c.risk.tier] : 0),0)};
		byCode.set(sb.train, { code: sb.train, app: sb.app, status, ...(status === "opened" && typeof result?.session === "string" ? { session: result.session } : {}), cars: (sb.spec.cars as CarRow[]).slice(0, MAX_CARS).map((c) => carWith(c, String(sb.app), i.acceptance)), ...(departs ? { departs } : {}) });
	}
	const trains = [...byCode.values()].sort((a, b) => compareCodes(a.code, b.code)).slice(-MAX_TRAINS);
	return { v: 1, project: i.project, writer: i.writer, updated: new Date(i.now).toISOString(), trains };
}

// ---- the car files (§5.5)

// The car files are the server's display journal (CR-F003): what the disk holds, which a train could have written. Every read is bounded and strict, and a file that fails is told with its reason, never skipped or guessed.

export const MAX_CAR_FILES = 256, MAX_CAR_BYTES = 64 * 1024, MAX_CAR_NAMES = 4096;
const noticeFile = (name: string) => name.replace(/\.json$/, ".notice.json");
const plainReason = (list: string[]) => list.map((r) => r.replace(/^sb: /, "")).join("; ");
const missing = (reason: string) => reason === "cannot read: ENOENT";

export type CarRead = { ok: true; file: CarFile; notice?: NoticeRecord; /** The notice file failed (not its absence): the car is real, what was told of it is not known. */ noticeProblem?: string } | { ok: false; reason: string; /** The file is not there at all. */ gone?: true };

/** One car file of a project by its name, with its notice record: a link, a FIFO, a file over 64 KB, one out of shape, one that says it belongs to another project or whose name is not its own is `ok: false` with the reason. */
export function readCar(stateDir: string, project: string, name: string, budget?: ReadBudget): CarRead {
	const dir = carsDir(stateDir, project), read = readJsonFile(join(dir, name), MAX_CAR_BYTES, budget);
	if (!read.ok) return missing(read.reason) ? { ok: false, reason: read.reason, gone: true } : { ok: false, reason: read.reason };
	const refusals = validateCarFile(read.value);
	if (refusals.length) return { ok: false, reason: plainReason(refusals) };
	const file = read.value as CarFile;
	if (file.project !== project) return { ok: false, reason: `project ${file.project} is not the folder's ${project}` };
	if (carFileName(file.app, file.car.head) !== name) return { ok: false, reason: `the file name is not ${carFileName(file.app, file.car.head)}` };
	const notice = readJsonFile(join(dir, noticeFile(name)), MAX_CAR_BYTES, budget);
	if (!notice.ok) return { ok: true, file, ...(missing(notice.reason) ? {} : { noticeProblem: `notice file: ${notice.reason}` }) };
	const problems = validateNoticeRecord(notice.value);
	return problems.length ? { ok: true, file, noticeProblem: `notice record: ${problems[0]}` } : { ok: true, file, notice: notice.value as NoticeRecord };
}

/** Whether the project's `cars` folder is a real folder: a link is not followed, so what it leads to is never read. */
export function carsFolderOk(stateDir: string, project: string): boolean {
	try { return lstatSync(carsDir(stateDir, project)).isDirectory(); } catch { return false; }
}

export interface CarListing { cars: { name: string; file: CarFile; notice?: NoticeRecord; noticeProblem?: string }[]; unreadable: { file: string; reason: string }[]; truncated: boolean }

/**
 * The car files of a project: the newest `max` (256) by modification time, whatever their names (a count of files must not cut the car changed last), each read with `readCar`. `truncated` when there are more files than were read
 * (or more names than are looked at: 4096). A `cars` folder that is a link, or is not there, has none.
 */
export function listCars(stateDir: string, project: string, o: { max?: number; budget?: ReadBudget } = {}): CarListing {
	const dir = carsDir(stateDir, project), out: CarListing = { cars: [], unreadable: [], truncated: false }, max = o.max ?? MAX_CAR_FILES;
	let names: string[];
	try {
		if (!carsFolderOk(stateDir, project)) return out;
		names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.endsWith(".notice.json")).sort();
	} catch { return out; }
	if (names.length > MAX_CAR_NAMES) (out.truncated = true, names = names.slice(0, MAX_CAR_NAMES));
	const aged = names.map((name) => { try { return { name, at: lstatSync(join(dir, name)).mtimeMs }; } catch { return { name, at: 0 }; } });
	aged.sort((a, b) => b.at - a.at || (a.name < b.name ? -1 : 1));
	if (aged.length > max) out.truncated = true;
	for (const { name } of aged.slice(0, max).sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const read = readCar(stateDir, project, name, o.budget);
		if (read.ok) out.cars.push({ name, file: read.file, ...(read.notice ? { notice: read.notice } : {}), ...(read.noticeProblem ? { noticeProblem: read.noticeProblem } : {}) });
		else out.unreadable.push({ file: name, reason: read.reason });
	}
	return out;
}

import { appendFileSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stamp } from "../displayfiles.ts";
import { type Board, type BoardEnd, type BoardRead, boardFrom, boardPath, boardReadOf, carsDir, endFrom, endOf, factsOf, type FileRead, MAX_BOARD_BYTES, readBoard, readEnd, stackFrom, trainboardDir, writePrivate } from "./board.ts";
import { type CarFile, carFileName, endOf as carEnd, type NoticeRecord, type TerminalState, validateCarFile, validateNoticeRecord } from "./cars.ts";
import { isCode, isName, isObject, isoTime } from "./spec.ts";
import { STACK_FILE } from "./stackfile.ts";

// The archive of finished trains (docs/specs/2026-12-23-train-archive.md): `<state>/trainarchive/<project>/`, beside the trainboard and in no listing of it. A train is one file, `<code>.json`, with every file of its folder as text, its cars
// and their notices, and the settings it departed with; `index.jsonl` has one line per train for a lookup by car or ticket. The live folder wins wherever both hold a train. server/trainarchive.ts moves trains in; this module reads the
// archive by key, and puts one train back. It is used by sessions too, so it knows nothing of the server.

/** A file of a train's folder, and one train's whole archive, are refused over these. A folder's own files are far smaller (64 KB a board, 256 steps). */
const MAX_FILE_BYTES = 256 * 1024, MAX_ARCHIVE_BYTES = 16 * 1024 * 1024, MAX_INDEX_BYTES = 64 * 1024 * 1024;
const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
/** What a write in progress leaves (`writePrivate`): never part of a train. */
export const isTemp = (name: string) => name.endsWith(".tmp");

/** A train's open as a tower's ledger kept it: the ledger's path under the state folder, and its row. */
export interface ArchivedOpen { ledger: string; row: Record<string, unknown> }
export interface ArchivedTrain {
	v: 1; project: string; code: string; app: string;
	/** When it ended and when it left the live folder. */
	ended: string; archived: string;
	/** What was still open when it left at the longest wait. */
	missing?: string[];
	/** Every file of its folder by name, and its car and notice files by name, as text. */
	files: Record<string, string>; cars: Record<string, string>;
	/** `departures/<code>.json`. */
	departure?: string;
	open?: ArchivedOpen;
}
export interface ArchiveCar { tickets: string[]; head: string; coordinator?: string; /** The car's own end and when, when its file has one. */ state?: TerminalState; at?: string }
/** One line of `index.jsonl`: what is asked of a train that is not opened. The last line of a code counts. */
export interface ArchiveLine {
	v: 1; code: string; app: string; session: string; round: number; updated: string; ended: string; archived: string;
	outcome?: "landed" | "none"; /** `train end` ended it. */ by?: "end";
	cars: ArchiveCar[]; removed?: (ArchiveCar & { ticket: string; why: string })[];
}

// ---- paths

export const archiveDir = (stateDir: string) => join(stateDir, "trainarchive");
export function archiveProject(stateDir: string, project: string): string {
	if (!isName(project)) throw new Error(`sb: project "${project}" is not a path-safe name`);
	return join(archiveDir(stateDir), project);
}
export function archivePath(stateDir: string, project: string, code: string): string {
	if (!isCode(code)) throw new Error(`sb: code "${code}" is not a train code (YYYY-MM-DD-<letters>)`);
	return join(archiveProject(stateDir, project), `${code}.json`);
}
export const indexPath = (stateDir: string, project: string) => join(archiveProject(stateDir, project), "index.jsonl");
/** Where a train's live folder stands between the rename that takes it out and its removal. */
export const leavingDir = (stateDir: string, project: string) => join(archiveProject(stateDir, project), ".leaving");
const backDir = (stateDir: string, project: string) => join(archiveProject(stateDir, project), ".back");
/** `train archive --off`: while this file is there no train is moved. No project can have the name: `isName` takes no `~`. */
export const offMarker = (stateDir: string) => join(archiveDir(stateDir), "archive~off");
export const archiveOff = (stateDir: string) => lstatSync(offMarker(stateDir), { throwIfNoEntry: false }) !== undefined;

export const there = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
/** The folder of a train while it is live. */
export const liveFolder = (stateDir: string, project: string, code: string) => dirname(boardPath(stateDir, project, code));
export const departurePath = (stateDir: string, project: string, code: string) => join(trainboardDir(stateDir), project, "departures", `${code}.json`);
export const noticeFile = (name: string) => name.replace(/\.json$/, ".notice.json");
/** The heads of every car a board names: the ones it carries and the ones a round left out. */
export const headsOf = (board: Board): string[] => [...new Set([...board.cars.map((c) => c.head), ...(board.removed ?? []).flatMap((r) => (r.head ? [r.head] : []))])];
/** Whether the archive holds this train: one look at one path. Throws what the look throws (a caller that decides on absence must not read a failed look as absence). */
export const isArchived = (stateDir: string, project: string, code: string): boolean => there(archivePath(stateDir, project, code));

// ---- reading

/** A regular file as text, whole: no link followed, no wait for a writer. A refusal when it is not text the archive gives back byte for byte. */
export function readText(file: string, max = MAX_FILE_BYTES): { text: string } | { refusal: string; gone?: true } {
	let fd: number | undefined;
	try {
		if (constants.O_NOFOLLOW === undefined && !lstatSync(file).isFile()) return { refusal: "not a regular file" };
		fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		const stat = fstatSync(fd);
		if (!stat.isFile()) return { refusal: "not a regular file" };
		if (stat.size > max) return { refusal: `file is more than ${max / 1024} KB` };
		const buffer = Buffer.allocUnsafe(stat.size + 1);
		let length = 0;
		while (length < buffer.length) {
			const n = readSync(fd, buffer, length, buffer.length - length, length);
			if (n === 0) break;
			length += n;
		}
		if (length > stat.size) return { refusal: "it changed while it was read" };
		const bytes = buffer.subarray(0, length), text = bytes.toString("utf8");
		return Buffer.from(text).equals(bytes) ? { text } : { refusal: "not UTF-8 text" };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return { refusal: code === "ELOOP" ? "not a regular file" : `cannot read: ${code ?? (error as Error).message}`, ...(code === "ENOENT" ? { gone: true as const } : {}) };
	} finally { if (fd !== undefined) closeSync(fd); }
}

/** The files of a train's folder as text, writes in progress left out; a refusal when it holds anything else than small regular files. */
export function folderText(dir: string): { files: Record<string, string> } | { refusal: string } {
	const files: Record<string, string> = {};
	try {
		for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
			if (isTemp(entry.name)) continue;
			if (!entry.isFile() || !FILE_RE.test(entry.name)) return { refusal: `${entry.name.slice(0, 60)} is not a file of a train` };
			const read = readText(join(dir, entry.name));
			if ("refusal" in read) return { refusal: `${entry.name}: ${read.refusal}` };
			files[entry.name] = read.text;
		}
	} catch (error) { return { refusal: `cannot list it: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}` }; }
	return { files };
}

const texts = (value: unknown): value is Record<string, string> => isObject(value) && Object.entries(value).every(([name, text]) => FILE_RE.test(name) && typeof text === "string");
/** One archived train by its key; undefined when the archive has none, a refusal when its file is there and does not read. */
export function readArchived(stateDir: string, project: string, code: string): { train: ArchivedTrain } | { refusal: string } | undefined {
	const read = readText(archivePath(stateDir, project, code), MAX_ARCHIVE_BYTES);
	if ("refusal" in read) return read.gone ? undefined : { refusal: read.refusal };
	let value: unknown;
	try { value = JSON.parse(read.text); } catch (error) { return { refusal: `not JSON (${(error as Error).message})` }; }
	if (!isObject(value) || value.v !== 1 || value.project !== project || value.code !== code || !isName(value.app) || !isoTime(value.ended) || !isoTime(value.archived) || !texts(value.files) || !texts(value.cars) || (value.departure !== undefined && typeof value.departure !== "string") || (value.open !== undefined && !(isObject(value.open) && typeof value.open.ledger === "string" && isObject(value.open.row))))
		return { refusal: "it is no archived train of that code" };
	return { train: value as unknown as ArchivedTrain };
}

const parsed = (text: string | undefined): unknown => { try { return text === undefined ? undefined : JSON.parse(text); } catch { return undefined; } };
/** The board of an archived train, through the checks a live one passes. `file` is where it was live: nothing is read there. */
export function archivedRead(stateDir: string, train: Pick<ArchivedTrain, "project" | "code" | "files">): BoardRead {
	const { project, code, files } = train, at = { project, code, file: boardPath(stateDir, project, code) }, text = files["board.json"];
	if (text === undefined) return { ...at, ok: false, reason: "no board.json" };
	if (Buffer.byteLength(text) > MAX_BOARD_BYTES) return { ...at, ok: false, reason: "its archived board is too big" };
	try {
		const board = boardFrom(parsed(text), project, code);
		if (!board.ok) return { ...at, ...board };
		const end = files["end.json"] === undefined ? {} : endFrom(parsed(files["end.json"])), stack = files[STACK_FILE] === undefined ? {} : stackFrom(parsed(files[STACK_FILE]));
		return { ...at, ...board, ...(end.end ? { end: end.end } : {}), ...(end.problem ? { endProblem: end.problem } : {}), ...(stack.stack ? { stack: stack.stack } : {}), ...(stack.problem ? { stackProblem: stack.problem } : {}) };
	} catch (error) { return { ...at, ok: false, reason: `cannot read: ${(error as Error).message}` }; }
}

/** One named train: its live folder, else the archive. Undefined when neither has it. */
export function readTrain(stateDir: string, project: string, code: string): BoardRead | undefined {
	const live = () => (there(liveFolder(stateDir, project, code)) ? boardReadOf(trainboardDir(stateDir), project, code) : undefined), now = live();
	if (now) return now;
	const kept = readArchived(stateDir, project, code);
	// The folder is looked at again: a train that came back between the two looks is live.
	if (!kept) return live();
	return "refusal" in kept ? { project, code, file: boardPath(stateDir, project, code), ok: false, reason: `its archive cannot be read (${kept.refusal})` } : archivedRead(stateDir, kept.train);
}
/** The board and the end of one named train, each as its own reader answers; those of a train in the archive when it has no live folder. */
export function namedTrain(stateDir: string, project: string, code: string): { board: FileRead<{ board: Board }>; ending: { end?: BoardEnd; problem?: string } } {
	const file = boardPath(stateDir, project, code), live = { board: readBoard(file), ending: readEnd(file) };
	if (live.board.ok || live.board.reason !== "cannot read: ENOENT" || live.ending.end || live.ending.problem) return live;
	const read = there(dirname(file)) ? undefined : readTrain(stateDir, project, code);
	if (!read) return live;
	return read.ok ? { board: read, ending: { ...(read.end ? { end: read.end } : {}), ...(read.endProblem ? { problem: read.endProblem } : {}) } } : { board: read, ending: {} };
}

/** A car of an archived train by its file name, checked as `readCar` checks a live one (trainboard.ts). */
export function archivedCar(train: Pick<ArchivedTrain, "project" | "cars">, name: string): { file: CarFile; notice?: NoticeRecord } | undefined {
	const file = parsed(train.cars[name]), notice = parsed(train.cars[noticeFile(name)]);
	if (file === undefined || validateCarFile(file).length || (file as CarFile).project !== train.project || carFileName((file as CarFile).app, (file as CarFile).car.head) !== name) return undefined;
	return { file: file as CarFile, ...(notice !== undefined && !validateNoticeRecord(notice).length ? { notice: notice as NoticeRecord } : {}) };
}

// ---- the index

export interface ArchiveIndex { lines: ReadonlyMap<string, ArchiveLine>; /** The index is there and does not read: what it holds is unknown. */ problem?: string }
const NONE: ArchiveIndex = { lines: new Map() }, indexes = new Map<string, { key: string; index: ArchiveIndex }>();
/** The index of a project, by code. The parsed index is kept while the file does not change, so a reader pays one look at the file. */
export function archiveIndex(stateDir: string, project: string): ArchiveIndex {
	const file = indexPath(stateDir, project);
	let key: string;
	try {
		const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
		if (!stat) return (indexes.delete(file), NONE);
		key = stamp(stat);
	} catch (error) { return { lines: NONE.lines, problem: `cannot read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}` }; }
	const held = indexes.get(file);
	if (held?.key === key) return held.index;
	const read = readText(file, MAX_INDEX_BYTES);
	if ("refusal" in read) return { lines: NONE.lines, problem: read.refusal };
	const lines = new Map<string, ArchiveLine>();
	for (const line of read.text.split("\n")) {
		const value = line ? parsed(line) : undefined; // a line cut short by a crash is healed by the daily sweep (server/archivesweep.ts)
		if (isObject(value) && value.v === 1 && isCode(value.code) && isName(value.app) && isoTime(value.ended) && Array.isArray(value.cars)) (lines.delete(value.code), lines.set(value.code, value as unknown as ArchiveLine));
	}
	const index = { lines };
	indexes.set(file, { key, index });
	return index;
}

/** The index line of an archived train, from its own files. */
export function lineOf(stateDir: string, train: ArchivedTrain): ArchiveLine | undefined {
	const read = archivedRead(stateDir, train);
	if (!read.ok) return undefined;
	const { board } = read, outcome = factsOf(read, { now: Date.parse(train.archived), alive: () => false }).ended;
	const ownEnd = (head: string) => ((car) => ({ ...(car ? { coordinator: car.file.coordinator } : {}), ...((end) => (end ? { state: end.state as TerminalState, at: end.at } : {}))(car && carEnd(car.file)) }))(archivedCar(train, carFileName(board.app, head)));
	return {
		v: 1, code: train.code, app: board.app, session: board.writer.session, round: board.round, updated: board.updated, ended: train.ended, archived: train.archived, ...(outcome ? { outcome } : {}), ...(endOf(board, read.end) ? { by: "end" as const } : {}),
		cars: board.cars.map((c) => ({ tickets: c.tickets, head: c.head, coordinator: c.coordinator, ...ownEnd(c.head) })),
		...(board.removed?.length ? { removed: board.removed.map((r) => ({ ticket: r.ticket, why: r.why, tickets: [r.ticket], head: r.head ?? "", ...(r.head ? ownEnd(r.head) : {}) })) } : {}),
	};
}

const own = (dir: string) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); };
/** Adds a train's line. The leading newline keeps a line that a crash cut short from taking this one with it. */
export function addLine(stateDir: string, project: string, line: ArchiveLine): void {
	own(archiveProject(stateDir, project));
	appendFileSync(indexPath(stateDir, project), `\n${JSON.stringify(line)}\n`, { mode: 0o600 });
}
export function writeIndex(stateDir: string, project: string, lines: Iterable<ArchiveLine>): void {
	writePrivate(indexPath(stateDir, project), [...lines].map((l) => `${JSON.stringify(l)}\n`).join(""), [archiveDir(stateDir), archiveProject(stateDir, project)]);
}

// ---- writing one train

/** Writes a train's archive whole and on the disk before its name exists. The write, the flush and the rename, which can wait hundreds of milliseconds for the disk after a flush, do not hold the event loop. */
export async function writeArchived(stateDir: string, train: ArchivedTrain): Promise<string> {
	const file = archivePath(stateDir, train.project, train.code), text = `${JSON.stringify(train)}\n`, temp = `${file}.${process.pid}.tmp`;
	if (Buffer.byteLength(text) > MAX_ARCHIVE_BYTES) throw new Error(`the train is more than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB`);
	own(archiveDir(stateDir));
	own(dirname(file));
	rmSync(temp, { force: true });
	const handle = await open(temp, "wx", 0o600);
	try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
	await rename(temp, file);
	return file;
}

/** Takes back the folder of a train that was on its way out: whole, by one rename, or only the files that a live folder which is there by now lacks. */
export function stayLive(stateDir: string, project: string, code: string): void {
	const leaving = join(leavingDir(stateDir, project), code), live = liveFolder(stateDir, project, code);
	if (!there(leaving)) return;
	if (!there(live)) return renameSync(leaving, live);
	for (const name of readdirSync(leaving)) if (!there(join(live, name))) renameSync(join(leaving, name), join(live, name));
	rmSync(leaving, { recursive: true });
}

/** A live file is never written over. */
const fill = (file: string, text: string, folders: string[]) => { if (!there(file)) writePrivate(file, text, folders); };
/**
 * Puts one archived train back into the live folder, by one rename, and fills in what a live folder that is there already lacks (a session that came back and wrote its board anew). Nothing live is written over, and the archive file stays:
 * the live train wins until it is moved again. Returns the archived train, or undefined when the archive has none; throws when it cannot be put back whole.
 */
export function restoreTrain(stateDir: string, project: string, code: string): ArchivedTrain | undefined {
	if (!isArchived(stateDir, project, code)) return undefined;
	const kept = readArchived(stateDir, project, code);
	if (!kept) return undefined;
	if ("refusal" in kept) throw new Error(`the archive of train ${code} cannot be read (${kept.refusal})`);
	const { train } = kept, root = trainboardDir(stateDir), live = liveFolder(stateDir, project, code), folders = [root, join(root, project)];
	stayLive(stateDir, project, code);
	if (!there(live)) {
		const temp = join(backDir(stateDir, project), `${code}.${process.pid}`);
		rmSync(temp, { recursive: true, force: true });
		own(backDir(stateDir, project));
		own(temp);
		for (const [name, text] of Object.entries(train.files)) writeFileSync(join(temp, name), text, { mode: 0o600, flag: "wx" });
		for (const dir of folders) own(dir);
		try { renameSync(temp, live); } catch (error) {
			rmSync(temp, { recursive: true, force: true });
			if (!there(live)) throw error;
		}
	}
	// The board last: until it is there, a folder that lacks one reads as it did.
	for (const [name, text] of Object.entries(train.files).sort(([a], [b]) => Number(a === "board.json") - Number(b === "board.json"))) fill(join(live, name), text, [live]);
	const cars = carsDir(stateDir, project);
	for (const [name, text] of Object.entries(train.cars)) {
		if (name.endsWith(".notice.json") || there(join(cars, name))) continue; // a car file that is there keeps its own notice
		const notice = noticeFile(name);
		if (train.cars[notice] !== undefined) fill(join(cars, notice), train.cars[notice], [...folders, cars]);
		fill(join(cars, name), text, [...folders, cars]);
	}
	const departure = departurePath(stateDir, project, code);
	if (train.departure !== undefined) fill(departure, train.departure, [...folders, dirname(departure)]);
	return train;
}

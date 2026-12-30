import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { archiveDir, archiveIndex, type ArchiveLine, archivePath, archiveProject, headsOf, isTemp, lineOf, liveFolder, noticeFile, readArchived, there, writeIndex } from "../train/archive.ts";
import { type BoardRead, carsDir, KEEP_MS, readYard, trainboardDir, yardPath } from "../train/board.ts";
import { carFileName } from "../train/cars.ts";
import { isCode, isName, isObject } from "../train/spec.ts";
import { carsFolderOk, readCar } from "../trainboard.ts";
import { carStore } from "./carstore.ts";
import { type LedgerIndexes, ledgerOf } from "./trainledger.ts";

// The daily sweep's part for what has left the live folder (docs/specs/2026-12-23-train-archive.md): archived trains go 30 days after their end, the index is mended where a crash left it short, and a car file that no live train and no yard carries goes
// 30 days after the car's last state. The live trains are trainsweep.ts's.

const listed = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } };
const folders = (dir: string) => listed(dir).filter((e) => e.isDirectory() && isName(e.name)).map((e) => e.name);

export interface ArchiveSwept { removed: { project: string; code: string }[]; trains: number; files: number; ledgerFiles: number; problems: string[] }

export function sweepArchive(d: { stateDir: string; now: number; dryRun?: boolean }, indexes: LedgerIndexes): ArchiveSwept {
	const { stateDir, now } = d, out: ArchiveSwept = { removed: [], trains: 0, files: 0, ledgerFiles: 0, problems: [] };
	for (const project of folders(archiveDir(stateDir))) try {
		const dir = archiveProject(stateDir, project), names = listed(dir).filter((e) => e.isFile()).map((e) => e.name), codes = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).filter(isCode).sort();
		const index = archiveIndex(stateDir, project), lines = new Map<string, ArchiveLine>(), yard = readYard(yardPath(stateDir, project));
		let changed = [...index.lines.keys()].some((code) => !codes.includes(code)) || index.problem !== undefined;
		for (const code of codes) {
			out.trains++;
			let line = index.lines.get(code);
			if (!line) {
				const kept = readArchived(stateDir, project, code);
				line = kept && "train" in kept ? lineOf(stateDir, kept.train) : undefined;
				if (!line) { out.problems.push(`archive of ${project}/${code} does not read`); continue; }
				changed = true;
			}
			lines.set(code, line);
			// A train that is live again is its live folder's to end. One a yard lists stays, and so does every train of a yard that does not read.
			if (now < Date.parse(line.ended) + KEEP_MS || there(liveFolder(stateDir, project, code))) continue;
			if (yard.ok ? yard.yard.trains.some((t) => t.code === code && t.app === line.app) : yard.reason !== "cannot read: ENOENT") continue;
			try {
				const ledger = ledgerOf(stateDir, { project, app: line.app, code }, now, indexes);
				if (ledger === "keep") continue;
				if (ledger.drop) (d.dryRun || rmSync(ledger.drop), out.ledgerFiles++);
				if (!d.dryRun) rmSync(archivePath(stateDir, project, code));
				lines.delete(code);
				changed = true;
				out.files++;
				out.removed.push({ project, code });
			} catch (error) { out.problems.push(`${project}/${code}: ${(error as Error).message}`); }
		}
		if (d.dryRun) continue;
		if (changed) writeIndex(stateDir, project, lines.values());
		for (const name of names) if (isTemp(name) && now - (lstatSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? now) > 24 * 60 * 60_000) rmSync(join(dir, name), { force: true });
	} catch (error) { out.problems.push(`archive of ${project}: ${(error as Error).message}`); }
	return out;
}

/** The car files a server's saved book names, of every server on this state folder, as `<project>/<file name>`. Throws when a copy is there and does not read: what it names is then unknown. */
export function savedCarNames(stateDir: string): Set<string> {
	const out = new Set<string>();
	for (const dir of [stateDir, ...folders(join(stateDir, "servers")).map((name) => join(stateDir, "servers", name))]) {
		const { book, refused, unread } = carStore(dir).load(), why = refused ?? unread;
		if (why !== undefined) throw new Error(`the saved car book in ${dir === stateDir ? "the state folder" : "servers/"} cannot be read: ${why}`);
		if (book === undefined) continue;
		if (!isObject(book) || !Array.isArray(book.cars)) throw new Error("the saved car book is not of this version");
		for (const car of book.cars) if (isObject(car) && typeof car.key === "string") out.add(`${String(car.project)}/${car.key.replace(/#\d+$/, "")}`);
	}
	return out;
}

/** The car files that nothing carries: on no live board, in no yard, named by no book, and 30 days past their last state. */
export function sweepCars(d: { stateDir: string; now: number; dryRun?: boolean; named?: () => Iterable<string> }, trains: readonly BoardRead[]): { cars: number; files: number; problems: string[] } {
	const { stateDir, now } = d, out = { cars: 0, files: 0, problems: [] as string[] };
	let named: Set<string>;
	try { named = new Set([...savedCarNames(stateDir), ...(d.named?.() ?? [])]); } catch (error) { return { ...out, problems: [(error as Error).message] }; }
	for (const project of folders(trainboardDir(stateDir))) try {
		const boards = trains.filter((t) => t.project === project), yard = readYard(yardPath(stateDir, project)), dir = carsDir(stateDir, project);
		// What a board or a yard that does not read carries is unknown: no car file of the project goes.
		if (!carsFolderOk(stateDir, project) || boards.some((t) => !t.ok) || (!yard.ok && yard.reason !== "cannot read: ENOENT")) continue;
		const carried = new Set([...boards.flatMap((t) => (t.ok ? headsOf(t.board).map((head) => carFileName(t.board.app, head)) : [])), ...(yard.ok ? yard.yard.trains.flatMap((t) => t.cars.map((c) => carFileName(t.app, c.head))) : [])]);
		for (const { name } of listed(dir).filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.endsWith(".notice.json"))) {
			if (carried.has(name) || named.has(`${project}/${name}`)) continue;
			const read = readCar(stateDir, project, name), last = read.ok ? Date.parse(read.file.states.at(-1)?.at ?? "") : Number.NaN;
			if (!(now - last >= KEEP_MS)) continue;
			for (const path of [join(dir, noticeFile(name)), join(dir, name)]) {
				if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
				if (!d.dryRun) rmSync(path);
				out.files++;
			}
			out.cars++;
		}
	} catch (error) { out.problems.push(`cars of ${project}: ${(error as Error).message}`); }
	return out;
}

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { archivedCar, archiveDir, archiveIndex, readArchived } from "../train/archive.ts";
import { trainboardDir } from "../train/board.ts";
import { carFileName, type CarFile, endOf } from "../train/cars.ts";
import { shipFate } from "../ship/fate.ts";
import { readState, registries, shipDir } from "../ship/store.ts";
import { isName } from "../train/spec.ts";
import { slipsOfFiles, type Where, whereIs } from "./carplace.ts";
import { carsFolderOk, readCar } from "../trainboard.ts";

// Where a car is, for work that waits on it or rides in it (docs/specs/2026-12-23-car-settle.md): the car book answers for what it holds (carbook.ts `fate`), and these files for a car that has left it or that a start did not take back.

const names = (dir: string): string[] => { try { return readdirSync(dir).filter(isName); } catch { return []; } };
/** The cars of a `car:` link as the files keep them, live or archived: of each app its landing, else its newest life. */
function carsOnDisk(stateDir: string, link: string): CarFile[] {
	const head = link.slice(4), found = new Map<string, CarFile>();
	const add = (file: CarFile | undefined) => {
		if (!file?.car.head.startsWith(head)) return;
		const key = `${file.project}/${file.app}/${file.car.head}`, had = found.get(key), last = (f: CarFile) => Date.parse(f.states.at(-1)!.at);
		if (!had || (endOf(had)?.state !== "landed" && (endOf(file)?.state === "landed" || last(file) >= last(had)))) found.set(key, file);
	};
	for (const project of names(archiveDir(stateDir))) for (const line of archiveIndex(stateDir, project).lines.values()) for (const car of line.cars) {
		if (!car.head.startsWith(head)) continue;
		const kept = readArchived(stateDir, project, line.code);
		if (kept && "train" in kept) add(archivedCar(kept.train, carFileName(line.app, car.head))?.file);
	}
	const root = trainboardDir(stateDir);
	for (const project of names(root)) if (carsFolderOk(stateDir, project)) {
		// `<app>-<first 12 hex of the head>.json`: only the files of this link are read.
		for (const name of names(join(root, project, "cars"))) if ((/-([a-f\d]{12})\.json$/.exec(name)?.[1] ?? "").startsWith(head.slice(0, 12))) { const read = readCar(stateDir, project, name); if (read.ok) add(read.file); }
	}
	return [...found.values()];
}
/** Of one head only: a link two heads share says nothing. A head no car has may be a ship entry's. */
export function diskFate(stateDir: string, link: string): Where | undefined {
	const slips = slipsOfFiles(carsOnDisk(stateDir, link));
	return new Set(slips.map((s) => s.head)).size === 1 ? whereIs(slips, slips) : slips.length ? undefined : shipFate(stateDir, link);
}
/** Every folder was read and none names this head. A file that is there and does not read, a head two cars share, or a folder that is out of reach is no such answer. */
export function carNowhere(stateDir: string, link: string): boolean {
	const head = link.slice(4), listed = (dir: string): string[] => { try { return readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } };
	try {
		for (const project of listed(archiveDir(stateDir)).filter(isName)) {
			const index = archiveIndex(stateDir, project);
			if (index.problem || [...index.lines.values()].some((line) => line.cars.some((car) => car.head.startsWith(head)))) return false;
		}
		for (const id of registries(stateDir)) readState(join(shipDir(stateDir), id)); // its entries are no cars, but one that does not read may hold this head
		const root = trainboardDir(stateDir);
		return !listed(root).filter(isName).some((project) => listed(join(root, project, "cars")).some((name) => (/-([a-f\d]{12})\.json$/.exec(name)?.[1] ?? "").startsWith(head.slice(0, 12))));
	} catch { return false; }
}
/** The todo that a car which came back needs again. One that waits, rides or has landed needs its todo no more. */
export function backTodo(stateDir: string, head: string): string | undefined {
	const at = diskFate(stateDir, `car:${head}`);
	return at?.is === "back" ? at.slip.todo : undefined;
}

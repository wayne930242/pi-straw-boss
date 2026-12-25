import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldNow, setTimeout as sleep } from "node:timers/promises";
import { addLine, type ArchivedOpen, type ArchivedTrain, archivedCar, archiveDir, archivedRead, archiveOff, archivePath, departurePath, folderText, headsOf, lineOf, leavingDir, liveFolder, noticeFile, readArchived, readText, restoreTrain, stayLive, there, writeArchived } from "../train/archive.ts";
import { type Board, boardPath, type BoardRead, boardReadOf, born, carsDir, endOf as boardEnd, hasEnded, readYard, trainboardDir, trainFiles, type Writer, yardPath } from "../train/board.ts";
import { type CarFile, carFileName, type CarView, endOf as carEnd } from "../train/cars.ts";
import { compareCodes, FOLDER_CODE_RE, isCode, isName } from "../train/spec.ts";
import { carsFolderOk } from "../trainboard.ts";
import { lockArchive } from "./archivelock.ts";
import { writerAlive } from "./traingate.ts";
import type { Taken } from "./trainlock.ts";
import { type SettledCar, trainSettled } from "./trainsettled.ts";

// Moves finished trains out of the live folder (docs/specs/2026-12-23-train-archive.md). A train goes once it is settled (trainsettled.ts), or an hour after its end with what is missing in the log; five guards keep it longer. The move writes
// the archive file, then takes the live folder out by one rename, so a stop at any point leaves the train whole in the live folder or in the archive. The primary server alone runs it, a slice of a few milliseconds at a time.

/** How often the server looks. */
export const LOOK_MS = 60_000;
/** The longest an ended train waits for what is still open of it. */
export const LONGEST_WAIT_MS = 60 * 60_000;
/** How long a train with something open stays after a late word: one that brought it back, or that set one of its cars. */
export const BACK_MS = 10 * 60_000;
/** The main thread is given back after this much work, and between two trains the server waits this long. */
const SLICE_MS = 5, PAUSE_MS = 200;

export interface ArchiverDeps {
	stateDir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** Whether a board's writer still runs. */
	alive?(writer: Writer, board: Board): boolean;
	/** The server's book of cars: the life a car lived for a train, and the life it lives now. A car it does not hold is read from its file. */
	book?: { lifeOn(project: string, code: string, app: string, head: string): CarView | undefined; viewOf(project: string, app: string, head: string): CarView | undefined };
	/** The train's row in the towers' opener ledgers (towerstore.ts): read before the move, and put back when the train comes back. */
	opens?: { of(project: string, code: string): ArchivedOpen | undefined; put(open: ArchivedOpen): void };
	/** The todo moves that are due: of one car's life, and of a train's departure (cartodos.ts). */
	todos?: { open(file: CarFile): string[]; openTrain(project: string, code: string): string[] };
	/** The merge train is off, or the server is leaving: nothing is moved. */
	skip?(): boolean;
	pause?(): Promise<void>;
	/** Called after each step of a move (tests stop the server there). */
	step?(name: "written" | "listed" | "out" | "departure" | "cars"): void;
}
type Guard = "session" | "stack" | "unreadable" | "back" | "lock";
interface Snapshot { files: Record<string, string>; cars: Record<string, string>; departure?: string; read: BoardRead & { ok: true } }
/** What the other live trains of a project and its yard say: the codes that have not ended, the bases they stand on, and every car file one of them carries. `unsure` when a board or a stack does not read, `yardUnsure` when the yard does not. */
interface Others { codes: Set<string>; bases: Set<string>; cars: Set<string>; unsure?: string; yardUnsure?: true }
type Ended = ReadonlyMap<string, BoardRead & { ok: true }>;

const names = (dir: string): string[] => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } };
const sameTexts = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([name, text]) => b[name] === text);
const holdsAll = (whole: Record<string, string>, part: Record<string, string>) => Object.entries(part).every(([name, text]) => whole[name] === text);
const carNames = (board: Board) => headsOf(board).map((head) => carFileName(board.app, head));

export function trainArchiver(d: ArchiverDeps) {
	const { stateDir } = d, root = trainboardDir(stateDir), alive = d.alive ?? ((writer: Writer) => writerAlive(writer)), pause = d.pause ?? (() => sleep(PAUSE_MS, undefined, { ref: false }));
	const using = new Map<string, number>(), told = new Map<string, string>(), begin = trainFiles(), beginOthers = trainFiles();
	const keyOf = (project: string, code: string) => `${project}/${code}`;
	const stopped = () => Boolean(d.skip?.()) || archiveOff(stateDir);
	const inUse = (project: string, code: string) => (using.get(keyOf(project, code)) ?? 0) > 0;
	/** Whether a train that is in the archive too was put back a moment ago, by this server or another on the state folder: its live board was written then. */
	const cameBack = (project: string, code: string, now: number) => { const at = lstatSync(join(liveFolder(stateDir, project, code), "board.json"), { throwIfNoEntry: false })?.mtimeMs; return at !== undefined && Math.abs(now - at) < BACK_MS; };
	let looking: Promise<number> | undefined, sliceAt = 0, lock: Taken | undefined;
	/** The archive's lock (archivelock.ts), asked for once a look, at the first train that goes, and held until the look ends. */
	const locked = async (): Promise<boolean> => (lock ??= await lockArchive(stateDir)).ok;
	const unlock = () => { if (lock?.ok) lock.release(); lock = undefined; };
	const breathe = async () => { if (performance.now() - sliceAt >= SLICE_MS) (await yieldNow(), sliceAt = performance.now()); };

	/** Says once why an ended train stays. */
	function hold(project: string, code: string, guard: Guard, why?: string): false {
		const key = keyOf(project, code);
		if (told.get(key) !== guard) (told.set(key, guard), d.log("train-archive-held", { project, code, guard, ...(why ? { why: why.slice(0, 200) } : {}) }));
		return false;
	}

	/** The files a train is made of now, or why they cannot be taken whole. */
	function snapshot(project: string, code: string): Snapshot | { refusal: string } | undefined {
		const folder = folderText(liveFolder(stateDir, project, code));
		if ("refusal" in folder) return folder;
		if (folder.files["board.json"] === undefined) return undefined;
		const read = archivedRead(stateDir, { project, code, files: folder.files });
		if (!read.ok) return undefined;
		read.board.writer = born(boardPath(stateDir, project, code), read.board.writer); // the archived text has no birth, and this train's writer may still run
		const out: Snapshot = { files: folder.files, cars: {}, read };
		if (carsFolderOk(stateDir, project)) for (const name of carNames(read.board)) for (const file of [name, noticeFile(name)]) {
			const text = readText(join(carsDir(stateDir, project), file));
			if ("text" in text) out.cars[file] = text.text;
			else if (!text.gone) return { refusal: `${file}: ${text.refusal}` };
		}
		const departure = readText(departurePath(stateDir, project, code));
		if ("text" in departure) out.departure = departure.text;
		else if (!departure.gone) return { refusal: `its departure: ${departure.refusal}` };
		return out;
	}
	const unchanged = (a: Snapshot, b: ReturnType<typeof snapshot>): boolean => b !== undefined && !("refusal" in b) && sameTexts(a.files, b.files) && sameTexts(a.cars, b.cars) && a.departure === b.departure;

	/** The live trains of a project but `leaving`; the ended ones already read are in `ended`. */
	function othersOf(project: string, leaving: string, ended: Ended): Others {
		const out: Others = { codes: new Set(), bases: new Set(), cars: new Set() }, files = beginOthers();
		for (const code of names(join(root, project)).filter((c) => FOLDER_CODE_RE.test(c) && c !== leaving && !ended.has(c))) {
			const read = boardReadOf(root, project, code, files);
			out.codes.add(code);
			if (!read.ok) {
				// A train that has written no board yet stands on none.
				if (!read.unwritten) out.unsure ??= `the board of ${code} does not read`;
				continue;
			}
			if (read.stackProblem) out.unsure ??= `the stack of ${code} does not read`;
			if (read.stack?.stack) out.bases.add(read.stack.stack.on);
			for (const name of carNames(read.board)) out.cars.add(name);
		}
		for (const [code, read] of ended) if (code !== leaving) for (const name of carNames(read.board)) out.cars.add(name);
		const yard = readYard(yardPath(stateDir, project), files);
		if (!yard.ok) return yard.reason === "cannot read: ENOENT" ? out : { ...out, yardUnsure: true };
		// The yard lists the trains it opened too, long after they left: those carry nothing, unless one has written no board yet.
		for (const t of yard.yard.trains) if (t.code !== leaving && (t.status !== "opened" || out.codes.has(t.code))) {
			if (t.status !== "refused") out.codes.add(t.code);
			for (const c of t.cars) out.cars.add(carFileName(t.app, c.head));
		}
		return out;
	}

	function settledCars(board: Board, files: Snapshot["cars"], others: Others): SettledCar[] {
		const { project, code, app } = board, ticketOf = new Map([...board.cars.map((c) => [c.head, c.tickets[0]] as const), ...(board.removed ?? []).map((r) => [r.head, r.ticket] as const)]);
		return headsOf(board).map((head): SettledCar => {
			const file = archivedCar({ project, cars: files }, carFileName(app, head)), life = d.book?.lifeOn(project, code, app, head) ?? (file && file.file.car.head === head ? file : undefined);
			const rides = life?.file.states.find((s) => s.state === "received")?.train, end = life && carEnd(life.file);
			return { ticket: ticketOf.get(head) ?? head.slice(0, 12), ...(life ? { life } : {}), ...(typeof rides === "string" && rides !== code && end?.carrier !== code && others.codes.has(rides) ? { elsewhere: true } : {}) };
		});
	}

	/** When the last word about one of its cars came. */
	const lastWord = (cars: readonly SettledCar[]) => Math.max(0, ...cars.flatMap((c) => c.life?.file.states.map((s) => Date.parse(s.at)) ?? []));
	/** Why a train may not leave yet for the sake of the open ones: one is stacked on it, or cannot be read, so it may be. */
	const stackedOn = (others: Others, code: string) => others.unsure ?? (others.bases.has(code) ? "an open train is stacked on it" : undefined);

	/** One ended train: moved (true), or left where it is. */
	async function move(project: string, code: string, ended: Ended): Promise<boolean> {
		if (!there(liveFolder(stateDir, project, code))) return false; // another server moved it
		const snap = snapshot(project, code);
		if (!snap) return false;
		if ("refusal" in snap) return hold(project, code, "unreadable", snap.refusal);
		const { read } = snap, { board } = read, now = d.now();
		if (!hasEnded(read)) return false;
		if (read.endProblem ?? read.stackProblem) return hold(project, code, "unreadable", read.endProblem ?? read.stackProblem);
		if (alive(board.writer, board)) return hold(project, code, "session");
		const others = othersOf(project, code, ended), why = stackedOn(others, code);
		if (why) return hold(project, code, "stack", why);
		// A session that came back wrote a live folder of its own: what it lacks is in the archive of the first move.
		const before = readArchived(stateDir, project, code), kept = before && "train" in before ? before.train : undefined;
		const endedAt = boardEnd(board, read.end)?.at ?? board.updated, cars = settledCars(board, { ...kept?.cars, ...snap.cars }, others), missing = trainSettled(cars, now, d.todos && { car: (file) => d.todos!.open(file), departure: d.todos.openTrain(project, code) });
		if (missing.length && now - Date.parse(endedAt) < LONGEST_WAIT_MS) return false;
		if ((before && cameBack(project, code, now)) || (missing.length && now - lastWord(cars) < BACK_MS)) return hold(project, code, "back", missing.join("; "));
		const first = !lock;
		if (!(await locked())) return hold(project, code, "lock", "`train archive --off` or another server is at work on the archive");
		// What was read before the lock may be another server's move by now: it is all read again under it.
		if (first) return move(project, code, ended);
		await breathe();
		const open = d.opens?.of(project, code) ?? kept?.open;
		const train: ArchivedTrain = {
			v: 1, project, code, app: board.app, ended: endedAt, archived: new Date(now).toISOString(), ...(missing.length ? { missing: missing.slice(0, 32) } : {}),
			files: { ...kept?.files, ...snap.files }, cars: { ...kept?.cars, ...snap.cars }, ...((departure) => (departure !== undefined ? { departure } : {}))(snap.departure ?? kept?.departure), ...(open ? { open } : {}),
		};
		await writeArchived(stateDir, train);
		d.step?.("written");
		addLine(stateDir, project, lineOf(stateDir, train)!);
		d.step?.("listed");
		await breathe();
		// The last look and the rename are one step: nothing of this process comes between them, and a write of another process is caught after it. The switch is asked last. When `train archive --off` turns it after that, the command waits for the
		// lock, so it finds this train whole in the archive.
		if (inUse(project, code) || alive(board.writer, board) || stackedOn(othersOf(project, code, ended), code) || !unchanged(snap, snapshot(project, code)) || stopped()) {
			if (!before) rmSync(archivePath(stateDir, project, code), { force: true });
			return false;
		}
		mkdirSync(leavingDir(stateDir, project), { recursive: true, mode: 0o700 });
		renameSync(liveFolder(stateDir, project, code), join(leavingDir(stateDir, project), code));
		d.step?.("out");
		await breathe();
		if (!(await clear(project, code, ended))) return false;
		if (missing.length) d.log("train-archive-missing", { project, code, missing: missing.join("; ").slice(0, 400) });
		return true;
	}

	/** The rest of a move, also of one an earlier server began: a write that slipped in goes into the archive, then the departure, the car files and the folder go. False when it came back instead. */
	async function clear(project: string, code: string, ended: Ended): Promise<boolean> {
		const dir = join(leavingDir(stateDir, project), code);
		if (!there(dir)) return false; // a late word took it back
		const live = liveFolder(stateDir, project, code), kept = readArchived(stateDir, project, code), now = folderText(dir);
		if (!kept || "refusal" in kept || "refusal" in now) {
			stayLive(stateDir, project, code); // nothing whole says it left
			d.log("train-archive-undone", { project, code });
			return false;
		}
		let { train } = kept;
		if (!holdsAll(train.files, now.files)) {
			train = { ...train, files: { ...train.files, ...now.files } };
			await writeArchived(stateDir, train);
			addLine(stateDir, project, lineOf(stateDir, train)!);
		}
		await breathe();
		if (!there(dir)) return false;
		if (!there(live)) {
			const departure = departurePath(stateDir, project, code), text = readText(departure);
			if ("text" in text && text.text === train.departure) rmSync(departure);
			d.step?.("departure");
			clearCars(project, code, train, ended);
			d.step?.("cars");
		}
		rmSync(dir, { recursive: true });
		return true;
	}
	/** Removes the car files of a train that left, but for one that a live train or the yard carries, that the book still holds open, or that says something new since. */
	function clearCars(project: string, code: string, train: ArchivedTrain, ended: Ended): void {
		if (!carsFolderOk(stateDir, project)) return;
		const others = othersOf(project, code, ended), dir = carsDir(stateDir, project);
		if (others.unsure || others.yardUnsure) return; // what they carry is unknown: the files stay, and the daily sweep looks at them again
		for (const name of Object.keys(train.cars).filter((n) => !n.endsWith(".notice.json"))) {
			if (others.cars.has(name)) continue;
			const car = archivedCar(train, name)?.file, now = car && d.book?.viewOf(project, car.app, car.car.head);
			if (now && !carEnd(now.file)) continue;
			const files = [noticeFile(name), name].map((n) => ({ path: join(dir, n), text: readText(join(dir, n)), was: train.cars[n] }));
			if (files.some(({ text, was }) => "text" in text ? text.text !== was : !text.gone)) continue;
			for (const { path, text } of files) if ("text" in text) rmSync(path);
		}
	}

	async function look(): Promise<number> {
		let moved = 0;
		sliceAt = performance.now();
		if (stopped()) return moved;
		const files = begin(), seen = new Set<string>(), failed = (project: string, code: string, error: unknown) => d.log("train-archive-error", { project, code, error: (error as Error).message.slice(0, 200) });
		for (const project of new Set([...names(root), ...names(archiveDir(stateDir))].filter(isName))) {
			const ended = new Map<string, BoardRead & { ok: true }>();
			// The newest first, so the page reads the trains it lists from the archive once and early. It shows the same rows at any point of the move, since it cuts the live and the archived ones together (archivedtrains.ts).
			for (const code of names(join(root, project)).filter(isCode).sort((a, b) => compareCodes(b, a))) {
				const read = boardReadOf(root, project, code, files);
				if (hasEnded(read)) (ended.set(code, read), seen.add(keyOf(project, code)));
				await breathe();
			}
			// What an earlier server left on its way out.
			for (const code of names(leavingDir(stateDir, project)).filter(isCode)) try { if (await locked()) await clear(project, code, ended); } catch (error) { failed(project, code, error); }
			for (const code of [...ended.keys()]) {
				if (stopped()) return moved;
				let gone = false;
				try { gone = await move(project, code, ended); } catch (error) { failed(project, code, error); }
				if (gone) (moved++, ended.delete(code), told.delete(keyOf(project, code)), await pause());
				await breathe();
			}
		}
		for (const key of told.keys()) if (!seen.has(key)) told.delete(key);
		if (moved) d.log("train-archive", { moved });
		return moved;
	}

	return {
		/** One look over the live trains; a look under way is waited for instead. Returns how many left. */
		look: (): Promise<number> => (looking ??= look().finally(() => { unlock(); looking = undefined; })),
		/**
		 * Keeps a train live while the book sets one of its cars, and brings it back first when it is in the archive: every check of a late word then reads the live folder, as it did before the train left. The caller ends the use. Throws when a train
		 * that is in the archive cannot be put back whole.
		 */
		keep(project: string, code: string): (() => void) {
			const key = keyOf(project, code);
			using.set(key, (using.get(key) ?? 0) + 1);
			const done = () => { const n = (using.get(key) ?? 1) - 1; if (n > 0) using.set(key, n); else using.delete(key); };
			try {
				if (isName(project) && isCode(code) && !there(liveFolder(stateDir, project, code))) {
					const train = restoreTrain(stateDir, project, code);
					if (train) {
						if (train.open) d.opens?.put(train.open);
						d.log("train-archive-back", { project, code });
					}
				}
			} catch (error) { done(); throw error; }
			return done;
		},
	};
}
export type TrainArchiver = ReturnType<typeof trainArchiver>;

/** Calls `look` every `ms` and gives the way to stop it (tests give their own and call it themselves). */
export type Every = (look: () => Promise<void>, ms: number) => () => void;
const timed: Every = (look, ms) => { const timer = setInterval(() => void look(), ms); timer.unref(); return () => clearInterval(timer); };
/** Looks at once and then once a minute until the server stops. A look that is slow is not joined by a second one. */
export function startArchiver(archiver: Pick<TrainArchiver, "look">, log: ArchiverDeps["log"], every: Every = timed): () => void {
	const look = async () => { try { await archiver.look(); } catch (error) { log("train-archive-error", { error: (error as Error).message.slice(0, 200) }); } };
	const stop = every(look, LOOK_MS);
	void look();
	return stop;
}

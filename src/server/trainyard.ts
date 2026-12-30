import { readdirSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { displayFiles } from "../displayfiles.ts";
import { SWITCH, type SwitchState, switchState } from "../trainswitch.ts";
import { type ArchiveIndex, archiveIndex } from "../train/archive.ts";
import { type BoardRead, type BoardStep, type CarRow, factsOf, hasEnded, MAX_TRAINS, readJsonFile, type ReadBudget, readTrainboards, readYard, trainboardDir, trainFiles, type TrainFiles, type Writer, yardPath } from "../train/board.ts";
import { departedApp } from "../train/departure.ts";
import { carFacts, type CarFact, type Life } from "../train/carfacts.ts";
import { carFileName, type CarState, type CarView, noticeStatus } from "../train/cars.ts";
import { compareCodes, isName, isObject, isoTime, MAX_TICKET_CHARS, SHA_RE } from "../train/spec.ts";
import { type FactStep, holding, stepWaits, type TrainFacts, type Wait, waitingTrains } from "../train/waits.ts";
import type { NetLoad, ProjectYard, ReasonKind, YardAccepted, YardCar, YardFormingRow, YardJoin, YardNotice, Yards, YardStep, YardTrainRow } from "../train/yardview.ts";
import { carsFolderOk, readCar } from "../trainboard.ts";
import { type KeptTrain, recentTrains } from "./archivedtrains.ts";
import { plain } from "./operatesanitize.ts";
import { readGate, writerAlive } from "./traingate.ts";

// The yards of the net snapshot (docs/specs/2026-11-07-train-workers.md §11.1): what the page draws of the trains, read from `<state>/trainboard/*/` on every reading of the net. The finished trains it still lists come from memory (archivedtrains.ts). The files are written by train sessions and the
// integrator, which are models, so nothing in them is trusted: a board is read with the writer's own validator and bounds (at most 64 trains, 64 KB a file, regular files only, no link followed), a file that fails shows as
// unreadable with its reason and nothing else of it is guessed, and every string that reaches the page is plain text cut to its length. Which unit of the net is a train is told by the net's own pane tokens, never by a file.
// `yards` stay on this computer: nothing here is reachable from the board message, a remote turn or the operate slice (tests/train-yard-net.test.ts).

export const MAX_PROJECTS = 64, MAX_VIEW_STEPS = 64, MAX_VIEW_CARS = 16, MAX_PROBLEMS = 8;
const MAX_EVIDENCE_COPIES = 32, MAX_EVIDENCE_BYTES = 32 * 1024;
/** What one reading of the net may read from the files of the trains (car files, notice records, evidence copies, gate files): the 2-second poll must not read without end whatever a train wrote (TY-F003). */
export const READ_BUDGET_BYTES = 4 * 1024 * 1024;

type BookView = CarView & { holder?: string };
export interface YardDeps {
	stateDir: string;
	now?: () => number;
	/** Whether a board's writer is still running (see `writerAlive`). */
	alive?: (writer: Writer) => boolean;
	/** The load now: waits on the load of a step are made only with a reading. */
	load?: NetLoad;
	/** The server's own book of cars (§5.5): a car it holds is told from its record, which a train cannot write. A car it has not seen (the server restarted) is told from the journal on disk and marked so. Left out, the journal alone is read. */
	book?: { acceptances?(): Map<string, NonNullable<YardTrainRow['acceptance']>>; viewOf(project: string, app: string, head: string): CarView | undefined; /** Every life of every car of a project the book holds (the car rows' source of cars no board lists). */ read?(project: string): BookView[] };
	/** When a step in progress was first seen, by key (a step whose gate recorded no start); the process's own memory when left out. */
	seen?: (key: string, now: number) => number;
	/** Bytes one reading may read from car, notice, evidence and gate files (`READ_BUDGET_BYTES`; tests give less). */
	budget?: number;
}

/** What kind of failure a reader's reason text says (`ReasonKind`): read from the readers' own wording, through the prefixes this file adds; a refusal of the validators, whatever it names, is a `shape`. */
export function reasonKind(reason: string): ReasonKind {
	const inner = reason.replace(/^(yard\.json|notice file): /, "");
	if (inner !== reason) return reasonKind(inner);
	if (/^notice record: /.test(reason)) return "shape";
	if (/^the (car|train) could not be (read|shown)/.test(reason)) return "failed";
	if (/^cannot (read|list)\b/.test(reason)) return "io";
	if (reason === "not a regular file") return "notfile";
	if (/^file is (.* KB, )?more than \d+ KB$/.test(reason)) return "toobig";
	if (reason.startsWith("the byte budget")) return "budget";
	if (reason.startsWith("not JSON")) return "notjson";
	if (/ is not the folder's |^the file name is not /.test(reason)) return "misplaced";
	return "shape";
}

/** Plain text for the page: controls, escapes and bidi marks become spaces, cut to `max`; the state folder's path never leaves (a reason may name it). */
const text = (stateDir: string) => (value: string, max: number) => plain(value.split(stateDir).join("<state>"), max);

const listDirs = (path: string): { names: string[]; failed?: string } => {
	try {
		return { names: readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory() && isName(e.name)).map((e) => e.name).sort() };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT" || code === "ENOTDIR" ? { names: [] } : { names: [], failed: `cannot list ${path}: ${code ?? (error as Error).message}` };
	}
};

/** One overdue slip, for the coordinator's reminder only: display rows expire after 30 minutes. Never make a journal entry a car-book fact. */
export function endedSlip(stateDir: string, book: YardDeps["book"], session: string, slip: unknown): boolean | null {
	if (!isObject(slip) || !isName(slip.app) || typeof slip.head !== "string" || !SHA_RE.test(slip.head)) return null;
	const projects = listDirs(trainboardDir(stateDir)), budget = { left: READ_BUDGET_BYTES };
	let unknown = !!projects.failed || projects.names.length > MAX_PROJECTS;
	for (const project of projects.names.slice(0, MAX_PROJECTS)) {
		let file: CarView["file"] | undefined = book?.viewOf(project, slip.app, slip.head)?.file;
		if (!file && carsFolderOk(stateDir, project)) {
			const r = readCar(stateDir, project, carFileName(slip.app, slip.head), budget);
			if (r.ok) file = r.file; else if (!r.gone) unknown = true;
		}
		// A car whose train has left the live folder: the archive's index keeps how the car ended.
		const index: ArchiveIndex | undefined = file ? undefined : archiveIndex(stateDir, project);
		if (index?.problem) unknown = true;
		for (const line of index?.lines.values() ?? []) if (line.app === slip.app && [...line.cars, ...line.removed ?? []].some((c) => c.head === slip.head && c.coordinator === session && (c.state === "landed" || c.state === "dropped"))) return true;
		if (file?.coordinator === session && file.app === slip.app && file.car.head === slip.head && file.states.some((s) => s.state === "landed" || s.state === "dropped")) return true;
	}
	return unknown ? null : false;
}

/** The boss's words in the train's own copies of the evidence (`car-<n>.json`, §5.3), by car head and kind: regular files under 32 KB, at most 32 of them, shaped as an evidence file. Anything else adds nothing. */
function nodsOf(folder: string, clean: (value: string, max: number) => string, budget: ReadBudget): Map<string, Map<string, string>> {
	let names: string[] = [];
	try { names = readdirSync(folder).filter((n) => /^car-\d{1,3}\.json$/.test(n)).sort().slice(0, MAX_EVIDENCE_COPIES); } catch { return new Map(); }
	return nodsIn(names.flatMap((name) => { const read = readJsonFile(join(folder, name), MAX_EVIDENCE_BYTES, budget); return read.ok ? [read.value] : []; }), clean);
}
function nodsIn(copies: readonly unknown[], clean: (value: string, max: number) => string): Map<string, Map<string, string>> {
	const out = new Map<string, Map<string, string>>();
	for (const value of copies) {
		if (!isObject(value) || !isObject(value.car) || !SHA_RE.test(String(value.car.head)) || !Array.isArray(value.accepted)) continue;
		const kinds = out.get(value.car.head as string) ?? new Map<string, string>();
		for (const entry of value.accepted.slice(0, 8)) if (isObject(entry) && typeof entry.kind === "string" && typeof entry.nod === "string" && entry.nod.trim() && !kinds.has(entry.kind)) kinds.set(entry.kind, clean(entry.nod, 300));
		out.set(value.car.head as string, kinds);
	}
	return out;
}

/** What the car file of a car says of its notice: only the car's own file is read (`<app>-<head12>.json`, however many files the project holds), from a real `cars` folder. No file is no notice; a file or record that fails is `unreadable`. */
function noticeLookup(stateDir: string, project: string, budget: ReadBudget, clean: (value: string, max: number) => string, book?: YardDeps["book"]) {
	const real = carsFolderOk(stateDir, project), seen = new Map<string, YardNotice | undefined>();
	/** The notice line of a car file or the book's record of it: the newest state and whether its coordinator was told. */
	const lineOf = (view: CarView): Exclude<YardNotice, { status: "unreadable" }> | undefined => {
		const latest = view.file.states.at(-1);
		if (!latest) return undefined;
		const state: CarState = latest.state, status = noticeStatus(view.notice, state);
		return status.kind === "pending" ? { state, status: "pending", attempts: status.attempts, ...(status.last ? { last: clean(status.last, 120) } : {}) } : { state, status: status.kind, attempts: status.attempts, at: status.at };
	};
	return (app: string, head: string, kept?: KeptTrain): YardNotice | undefined => {
		const key = `${app}\n${head}`;
		if (!kept && seen.has(key)) return seen.get(key);
		// The server's own record first (TB-F005): the disk is what a train could have written, so it speaks only for a car the book has never seen, and says so.
		const held = book?.viewOf(project, app, head);
		if (held) {
			const told = lineOf(held);
			seen.set(key, told);
			return told;
		}
		// A finished train's car is told by the copy that left with it.
		if (kept) {
			const car = kept.car(app, head), told = car && lineOf(car);
			return told && book ? { ...told, journal: true as const } : told;
		}
		if (!real) return undefined;
		// A throw out of one car's file is that car's `unreadable`, not the snapshot's (TY-F001).
		const found = ((): YardNotice | undefined => {
			try {
				let name: string;
				try { name = carFileName(app, head); } catch { return undefined; }
				const read = readCar(stateDir, project, name, budget);
				if (!read.ok) return read.gone ? undefined : { status: "unreadable", reason: clean(read.reason, 200), kind: reasonKind(read.reason) };
				// Another car whose head starts alike shares the name: it is not this car's file.
				if (read.file.app !== app || read.file.car.head !== head) return undefined;
				if (read.noticeProblem) return { status: "unreadable", reason: clean(read.noticeProblem, 200), kind: reasonKind(read.noticeProblem) };
				const told = lineOf(read.notice ? { file: read.file, notice: read.notice } : { file: read.file });
				return told && book ? { ...told, journal: true as const } : told;
			} catch (error) {
				return { status: "unreadable", reason: clean(`the car could not be read: ${(error as Error).message}`, 200), kind: "failed" };
			}
		})();
		seen.set(key, found);
		return found;
	};
}

function cleanWait(wait: Wait, clean: (value: string, max: number) => string): Wait {
	if ("load" in wait) return { load: { max: wait.load.max, now: wait.load.now } };
	if ("lock" in wait) return { lock: { name: clean(wait.lock.name, 32), ...(wait.lock.holder ? { holder: { train: clean(wait.lock.holder.train, 32), step: wait.lock.holder.step } } : {}) } };
	if ("base" in wait) return { base: { train: clean(wait.base.train, 32), round: wait.base.round, head: clean(wait.base.head, 40), ...(wait.base.broken ? { broken: clean(wait.base.broken, 300) } : {}), ...(wait.base.unknown ? { unknown: true as const } : {}) } };
	if ("lane" in wait) return { lane: { app: clean(wait.lane.app, 64), holder: clean(wait.lane.holder, 32), ...(wait.lane.why ? { why: wait.lane.why } : {}) } };
	return { target: { target: clean(wait.target.target, 128), holder: clean(wait.target.holder, 32), ...(wait.target.why ? { why: wait.target.why } : {}) } };
}

/** When this process first saw each step in progress (a review runs no command, so its gate records no start): kept a day, at most 4096 keys. */
const firstSeen = new Map<string, number>();
export function seenAt(key: string, now: number): number {
	const at = firstSeen.get(key);
	if (at !== undefined) return at;
	if (firstSeen.size >= 4096) for (const [k, t] of firstSeen) if (now - t > 24 * 3600_000) firstSeen.delete(k);
	if (firstSeen.size >= 4096) firstSeen.delete(firstSeen.keys().next().value!); // the oldest first: a Map keeps insertion order
	firstSeen.set(key, now);
	return now;
}

const latestAt = (v: CarView) => v.file.states.at(-1)?.at ?? "";
/** The current life of a car for its row: the book's (with how many lives it has had), else the journal's own file, read once and within the budget, else what a finished train took with it; nothing for a file that fails. */
function lifeLookup(stateDir: string, project: string, budget: ReadBudget, kept: readonly KeptTrain[], book?: YardDeps["book"]) {
	const held = new Map<string, BookView[]>();
	for (const v of book?.read?.(project) ?? []) held.set(`${v.file.app}\n${v.file.car.head}`, [...(held.get(`${v.file.app}\n${v.file.car.head}`) ?? []), v]);
	const current = (lives: BookView[]): Life => {
		const { file, holder } = lives.reduce((top, v) => (latestAt(v) > latestAt(top) ? v : top));
		return { file, lives: lives.length, ...(holder ? { holder } : {}) };
	};
	const others = [...held.values()].map(current);
	const real = carsFolderOk(stateDir, project);
	const life = (app: string, head: string): Life | undefined => {
		const lives = held.get(`${app}\n${head}`);
		if (lives?.length) return current(lives);
		const one = book?.viewOf(project, app, head);
		if (one) return { file: one.file, lives: 1 };
		if (!real) return undefined;
		try {
			const read = readCar(stateDir, project, carFileName(app, head), budget);
			if (!read.ok && read.gone) for (const train of kept) { const car = train.car(app, head); if (car) return { file: car.file, lives: 1 }; }
			return read.ok && read.file.app === app && read.file.car.head === head ? { file: read.file, lives: 1 } : undefined;
		} catch { return undefined; }
	};
	return { life, others };
}

/** Which unit of the net is a train: the one whose pane's token names it. With two claims the one that is the board's own writer wins; with no way to tell, none. */
function unitOf(join: YardJoin, project: string, code: string, writer?: string): string | undefined {
	const claims = join.trains.filter((u) => u.project === project && u.code === code);
	return claims.length === 1 ? claims[0]!.key : claims.find((u) => u.key === writer)?.key;
}

/**
 * The yards of the snapshot: per project the forming trains of its `yard.json`, its open trains and the newest finished ones, live or in the archive (64 in all), with the unit of the net that runs each. `undefined` when there is nothing to show (no trainboard folder, or no project in
 * it has a train or a yard). Never throws on what a file holds; a folder that cannot be listed is told in `problems`.
 */
export function readYards(deps: YardDeps, join_: YardJoin, files?: TrainFiles): Yards | undefined {
	const { stateDir } = deps, now = (deps.now ?? Date.now)(), isAlive = deps.alive ?? ((w: Writer) => writerAlive(w)), clean = text(stateDir);
	const root = trainboardDir(stateDir), listed = listDirs(root), problems = listed.failed ? [listed.failed] : [];
	const names = listed.names.slice(0, MAX_PROJECTS), { trains: here, truncated, unlisted } = readTrainboards(stateDir, { files });
	problems.push(...unlisted);
	const open = here.filter((r) => !hasEnded(r)), { waiting, trains: finished, more, left } = recentTrains(stateDir, names, new Set(here.map((r) => `${r.project}/${r.code}`)), here.filter(hasEnded), MAX_TRAINS - open.length);
	const keptOf = new Map(finished.map((k) => [k.read, k])), reads = [...open, ...waiting, ...finished.map((k) => k.read)].sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : compareCodes(a.code, b.code)));
	// A board's writer is asked once, however many ways its liveness is used.
	const lives = new Map<BoardRead, boolean>(), opened = departedApp(stateDir, files);
	const live = (read: BoardRead & { ok: true }) => (keptOf.has(read) ? false : lives.has(read) ? lives.get(read)! : (lives.set(read, isAlive(read.board.writer)), lives.get(read)!));
	const facts: TrainFacts[] = reads.map((read) => factsOf(read, { now, alive: () => (read.ok ? live(read) : false), ...(keptOf.has(read) ? {} : { opened }) }));
	const load = deps.load ? { now: deps.load.now, cores: deps.load.cores } : undefined;
	const budget: ReadBudget = { left: deps.budget ?? READ_BUDGET_BYTES, files };
	const projects: ProjectYard[] = [], acceptances = deps.book?.acceptances?.();
	for (const project of names) {
		const mine = reads.flatMap((read, i) => (read.project === project ? [{ read, fact: facts[i]! }] : []));
		const yard = readYard(yardPath(stateDir, project), files), missing = !yard.ok && yard.reason === "cannot read: ENOENT";
		const lives = lifeLookup(stateDir, project, budget, finished.filter((k) => k.project === project), deps.book), seen = deps.seen ?? seenAt;
		if (!mine.length && missing && !lives.others.some(l => l.holder)) continue;
		const noticeOf = noticeLookup(stateDir, project, budget, clean, deps.book);
		const carView = (row: CarRow, app: string, nods?: Map<string, Map<string, string>>, kept?: KeptTrain): YardCar => {
			const accepted = (row.accepted ?? []).slice(0, 8).map((kind): YardAccepted => ((nod) => (nod ? { kind: clean(kind, 32), nod } : { kind: clean(kind, 32) }))(nods?.get(row.head)?.get(kind)));
			const notice = noticeOf(app, row.head, kept);
			return { tickets: row.tickets.map((t) => clean(t, MAX_TICKET_CHARS)), branch: clean(row.branch, 255), head: row.head, departs: clean(row.departs, 300), ...(row.arrived ? { arrived: row.arrived } : {}), accepted, ...(row.unverified ? { unverified: true as const } : {}), ...(notice ? { notice } : {}) };
		};
		const trainRow = (read: BoardRead, fact: TrainFacts): YardTrainRow => {
			if (!read.ok) {
				const key = unitOf(join_, project, read.code);
				return { code: read.code, state: "unreadable", reason: clean(read.reason, 200), reasonKind: reasonKind(read.reason), ...(key ? { key } : {}), cars: [], steps: [] };
			}
			const { board } = read, key = unitOf(join_, project, board.code, board.writer.session), kept = keptOf.get(read), nods = kept ? nodsIn(kept.evidence, clean) : nodsOf(dirname(read.file), clean, budget);
			const factSteps = new Map<number, FactStep>(fact.steps.map((s) => [s.id, s]));
			const view = (s: BoardStep): YardStep => {
				const recorded = s.status === "in_progress" ? (s.waits ?? []).filter((w) => "lock" in w) : [];
				const waits = s.status === "in_progress" ? [...stepWaits(fact, factSteps.get(s.id)!, { trains: facts, ...(load ? { load } : {}) }), ...recorded].slice(0, 8).map((w) => cleanWait(w, clean)) : [];
				const gate = s.status !== "in_progress" ? undefined : kept ? kept.gate(s.id) : readGate(join(dirname(read.file), `gate-${s.id}.json`), budget);
				const gateOk = gate && gate.train === board.code && gate.step === s.id && isoTime(gate.since) && isoTime(gate.updated);
				return {
					id: s.id, kind: s.kind, name: clean(s.name, 64), status: s.status, round: s.round, ...(s.outcome ? { outcome: s.outcome } : {}), ...(s.why ? { why: s.why } : {}),
					...(s.load ? { load: { ...s.load } } : {}), ...(s.holds ? { holds: { ...s.holds } } : {}), waits, ...(gateOk ? { gate: { state: gate.state, since: gate.since, updated: gate.updated } } : {}),
				};
			};
			const steps = board.steps.toSorted((a, b) => a.id - b.id), shown = steps.slice(-MAX_VIEW_STEPS), held = holding(fact);
			return {
				...(acceptances?.has(`${project}/${board.code}`) && { acceptance: acceptances.get(`${project}/${board.code}`) }),
				code: board.code, app: board.app, state: fact.state === "unreadable" ? "unreadable" : fact.state, ...(key ? { key } : {}), writerLive: live(read), round: board.round, updated: board.updated,
				...(board.removed?.length ? { removed: board.removed.slice(0, MAX_VIEW_CARS).map((r) => ((notice) => ({ ticket: clean(r.ticket, 64), why: clean(r.why, 300), ...(notice ? { notice } : {}) }))(r.head ? noticeOf(board.app, r.head, kept) : undefined)) } : {}),
				cars: board.cars.slice(0, MAX_VIEW_CARS).map((c) => carView(c, board.app, nods, kept)), steps: shown.map(view), ...(steps.length > shown.length ? { stepsCut: steps.length - shown.length } : {}),
				...(held.lanes.length || held.targets.length ? { holds: { lanes: held.lanes, targets: held.targets } } : {}),
				...((p) => (p ? { stack: { on: clean(p.on, 32), state: p.state, ...(p.tree ? { tree: p.tree } : {}), ...(p.onto ? { onto: p.onto } : {}), ...(p.why ? { why: clean(p.why, 300) } : {}) } } : {}))(fact.stack?.stack),
			};
		};
		// One train that cannot be shown is that train's `unreadable`, not the whole snapshot's (TY-F001).
		const trains = mine.map(({ read, fact }): YardTrainRow => {
			try {
				return trainRow(read, fact);
			} catch (error) {
				return { code: read.code, state: "unreadable", reason: clean(`the train could not be shown: ${(error as Error).message}`, 200), reasonKind: "failed", cars: [], steps: [] };
			}
		});
		const forming = yard.ok ? yard.yard.trains.filter((t) => t.status !== "opened").map((t): YardFormingRow => ({
			code: t.code, app: t.app, status: t.status as YardFormingRow["status"], cars: t.cars.slice(0, MAX_VIEW_CARS).map((c) => carView(c, t.app)), ...(t.departs ? { departs: { ...t.departs } } : {}),
		})) : [];
		// The car rows are extra: a throw while they are joined leaves the yard as it was, with no rows (TY-F001's rule).
		const cars = ((): CarFact[] => { try { return carFacts({
			project, now, ...(yard.ok ? { yard: { writer: yard.yard.writer.session, trains: yard.yard.trains } } : {}), life: lives.life, others: lives.others, seen: (key) => seen(key, now),
			left: (code) => left(project, code),
			trains: mine.flatMap(({ read }, i) => (read.ok ? [{ view: trains[i]!, cars: read.board.cars, removed: (read.board.removed ?? []).flatMap((r) => (r.head ? [r.head] : [])) }] : [])),
		}).map((c): CarFact => ({ ...c, tickets: c.tickets.map((t) => clean(t, MAX_TICKET_CHARS)), coordinator: clean(c.coordinator, 128), ...(c.integrator ? { integrator: clean(c.integrator, 128) } : {}), ...(c.version ? { version: clean(c.version, 128) } : {}), ...(c.reason ? { reason: clean(c.reason, 200) } : {}) })); } catch { return []; } })();
		projects.push({
			project, ...(yard.ok ? { integrator: { ...(join_.integrators.has(yard.yard.writer.session) ? { key: yard.yard.writer.session } : {}), live: isAlive(yard.yard.writer), ...(join_.mains.has(yard.yard.writer.session) && !join_.integrators.has(yard.yard.writer.session) ? { switched: true as const } : {}) } } : {}),
			...(!yard.ok && !missing ? { problem: clean(`yard.json: ${yard.reason}`, 200), problemKind: reasonKind(yard.reason) } : {}), forming, trains, waiting: waitingTrains(mine.map((m) => m.fact)), ...(cars.length ? { cars } : {}),
		});
	}
	const cut = truncated || more || listed.names.length > MAX_PROJECTS;
	if (!projects.length && !problems.length && !cut) return undefined;
	return { projects, ...(cut ? { truncated: true as const } : {}), ...(problems.length ? { problems: problems.slice(0, MAX_PROBLEMS).map((p) => clean(p, 200)) } : {}) };
}

export interface TrainyardOptions {
	env: NodeJS.ProcessEnv;
	stateDir: string;
	platform?: NodeJS.Platform;
	/** The 1-minute load average and the core count (tests give their own). */
	load?: () => { now: number; cores: number };
	now?: () => number;
	alive?: (writer: Writer) => boolean;
	/** The server's book of cars; read when the page is drawn (it exists only after the server has built it). */
	book?: () => YardDeps["book"] | undefined;
}

/**
 * What the net reads the trains through. With the merge train off (`trainswitch.ts`, checked at every reading, so a switch turned on or off shows at once) nothing is read at all. A reader that fails is told in `problems`, not thrown:
 * the net stays up. The load is a whole number (a tenth moves almost every reading, and every move is a new snapshot for every page); there is none on Windows, where the system gives no load average (§16).
 */
export function trainyardSeam(o: TrainyardOptions) {
	const reading = (): NetLoad | undefined => {
		if ((o.platform ?? process.platform) === "win32") return undefined;
		const now = o.load?.() ?? { now: loadavg()[0]!, cores: availableParallelism() };
		return Number.isFinite(now.now) && now.cores > 0 ? { now: Math.round(now.now), cores: now.cores } : undefined;
	};
	const begin = trainFiles(), config = displayFiles<SwitchState>(s => !s.problem);
	const off = () => config()(join(o.stateDir, "config.json"), () => switchState(o.env, o.stateDir), JSON.stringify([o.env[SWITCH], o.env.STRAW_BOSS_DESK])).off;
	return {
		yards(join_: YardJoin): Yards | undefined {
			if (off()) return undefined;
			try {
				const load = reading();
				const book = o.book?.();
				return readYards({ stateDir: o.stateDir, ...(o.now ? { now: o.now } : {}), ...(o.alive ? { alive: o.alive } : {}), ...(load ? { load } : {}), ...(book ? { book } : {}) }, join_, begin());
			} catch (error) {
				return { projects: [], problems: [plain(`the trains could not be read: ${(error as Error).message}`.split(o.stateDir).join("<state>"), 200)] };
			}
		},
		load(): NetLoad | undefined {
			try {
				return off() ? undefined : reading();
			} catch {
				return undefined; // told once, in `yards`' problems, by the reading that failed
			}
		},
	};
}
export type Trainyard = ReturnType<typeof trainyardSeam>;

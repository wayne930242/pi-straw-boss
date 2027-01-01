import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { checkoutOf, commonDir, physical, realDisk, repositoryOf } from "../procs/worktree.ts";
import { writeDurable } from "../server/towerstore.ts";
import { enclosingAppsDir, projectAppsDir, readApps } from "../train/appsconfig.ts";
import { type Body, parse, type ShipEvent, type Unknown } from "./events.ts";
import { EMPTY, fold, foldAll, type State, trim } from "./fold.ts";
import { remoteOf } from "./git.ts";

// The record of one repository's ship list (docs/specs/2027-01-01-ship-registry.md, "The record"): `<state>/ship/<name>-<8 hex>/events.jsonl`, one line per event, on the disk before anybody is answered. The primary sb server
// is its one writer. `base.json` is the state up to an event, so the lines before it can go to `old/`.

const ROTATE_BYTES = 2 << 20, DAY = 24 * 3600_000, OLD_DAYS = 180, RUN_DAYS = 14;
export const shipDir = (stateDir: string): string => join(stateDir, "ship");
export const runDir = (dir: string, run: string): string => join(dir, "runs", run);

/** The address of a repository as every clone of it writes it: no user, no port of its own, no `.git`. */
export function addressOf(url: string, root: string): string {
	const remote = /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)(?::\d+(?=\/)|:)?\/*(.+)$/i, local = /^file:\/\/|^[/.~]/.test(url) || !/[:]/.test(url);
	if (local) return physical(resolve(root, url.replace(/^file:\/\//, ""))).replace(/\/+$/, "").replace(/\.git$/, "");
	const m = remote.exec(url.trim());
	return m ? `${m[1]!.toLowerCase()}/${m[2]!.replace(/\/+$/, "").replace(/\.git$/, "")}` : url;
}
/** A repository as a folder in it says: its registry's folder name, its main checkout, and the project whose apps.json speaks for it, if any. */
export interface Repo { id: string; name: string; root: string; remote: boolean; address: string; /** The project has apps that go by the merge train. */ trains: boolean }
export async function repoOf(stateDir: string, folder: string): Promise<Repo | undefined> {
	const at = checkoutOf(folder);
	if (at.kind === "none") return undefined;
	const root = repositoryOf(at, realDisk), url = await remoteOf(at.root), address = url ? addressOf(url, root) : commonDir(at, realDisk) ?? root;
	const hex = createHash("sha256").update(address).digest("hex").slice(0, 8), known = list(shipDir(stateDir)).find((n) => n.endsWith(`-${hex}`));
	const { app, trains } = appAt(root), name = known?.slice(0, -9) ?? (String(app ?? basename(root)).replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "").slice(0, 60) || "repo");
	return { id: `${name}-${hex}`, name, root, remote: url !== undefined, address, trains };
}
const byTrain = (a: Record<string, unknown>): boolean => typeof a.integration === "object" && a.integration !== null;
/** The apps.json that speaks for a main checkout, and the folder its apps are named from. */
const spoken = (root: string) => ((speaker) => speaker === undefined ? undefined : { speaker, read: readApps(speaker) })(projectAppsDir(root) ?? enclosingAppsDir(root));
/** The app that lies at the root of a main checkout, and whether its project has apps that go by the merge train; one whose file does not read may have some. */
function appAt(root: string): { app?: string; trains: boolean } {
	const at = spoken(root), apps = at?.read.ok ? at.read.apps : [], app = apps.find((a) => typeof a.name === "string" && typeof a.dir === "string" && physical(resolve(at!.speaker, a.dir)) === physical(root));
	return { ...(app ? { app: String(app.name) } : {}), trains: at !== undefined && (!at.read.ok || apps.some(byTrain)) };
}
/** A project's apps as one of its repositories sees them. */
export interface Apps {
	/** The apps in this repository: several folders of it may be apps, and one without `dir` is the whole project's folder. */ mine: string[];
	/** One of them goes by the merge train. */ trains: boolean;
	/** The apps of other repositories that do. */ others: string[];
	/** The project has no other repository, so every train of it is this one's, whatever app it names. */ whole: boolean;
}
/** Undefined while apps.json does not read: what was known of it stays. */
export function appsOf(root: string): Apps | undefined {
	const at = spoken(root);
	if (!at) return { mine: [], trains: false, others: [], whole: true };
	if (!at.read.ok) return undefined;
	const home = physical(root), here = (a: Record<string, unknown>) => { const c = checkoutOf(resolve(at.speaker, typeof a.dir === "string" ? a.dir : ".")); return c.kind !== "none" && physical(repositoryOf(c, realDisk)) === home; };
	const mine = at.read.apps.filter(here), others = at.read.apps.filter((a) => !mine.includes(a)), names = (xs: Record<string, unknown>[]) => xs.flatMap((a) => (typeof a.name === "string" ? [a.name] : []));
	return { mine: names(mine), trains: mine.some(byTrain), others: names(others.filter(byTrain)), whole: !others.length };
}
const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
/** The registries there are. */
export const registries = (stateDir: string): string[] => list(shipDir(stateDir)).filter((n) => /-[0-9a-f]{8}$/.test(n) && existsSync(join(shipDir(stateDir), n, "events.jsonl")));

export interface Store { dir: string; readonly state: State; /** Writes events and folds them in: all of them are on the disk when it returns. */ append(by: string, ...bodies: Body[]): ShipEvent[]; /** The server leaves: from now on another one writes here. */ close(): void; readonly closed: boolean }
export function openStore(dir: string, o: { now(): number; wrote?(e: ShipEvent): void; rotateBytes?: number }): Store {
	const file = join(dir, "events.jsonl"), kept = join(dir, "base.json");
	let state = load(file, kept), closed = false;
	prune(dir, o.now());
	/** The state goes to `base.json`, then the lines it holds go to `old/`. A crash between the two leaves lines the fold has already: it passes them over. */
	const rotate = () => {
		state = trim(state, o.now());
		writeDurable(kept, state);
		mkdirSync(join(dir, "old"), { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "old", `events-${state.n}.jsonl.gz`), gzipSync(readFileSync(file)), { mode: 0o600 });
		durably(file, "w", "");
	};
	return {
		dir,
		get state() { return state; },
		close: () => void (closed = true),
		get closed() { return closed; },
		append(by, ...bodies) {
			if (closed) throw new Error("this server is leaving");
			if (!bodies.length) return [];
			const at = o.now(), events = bodies.map((body, i) => ({ v: 1, n: state.n + 1 + i, at, by, ...body }) as ShipEvent);
			mkdirSync(join(dir, "runs"), { recursive: true, mode: 0o700 }); // a repository that was only asked about leaves nothing here
			const size = existsSync(file) ? statSync(file).size : 0;
			try { durably(file, "a", events.map((e) => `${JSON.stringify(e)}\n`).join("")); } catch (error) { cut(file, size); throw error; } // a full disk: half a line would spoil the next one
			state = events.reduce<State>(fold, state);
			if (!state.unknown && statSync(file).size > (o.rotateBytes ?? ROTATE_BYTES)) rotate(); // a line this sb cannot read stays for the one that can
			for (const e of events) o.wrote?.(e);
			return events;
		},
	};
}
function durably(file: string, flag: "a" | "w", text: string): void {
	const fd = openSync(file, flag, 0o600);
	try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
}
function cut(file: string, size: number): void {
	const fd = openSync(file, "r+");
	try { ftruncateSync(fd, size); fsyncSync(fd); } finally { closeSync(fd); }
}
/** The state the disk gives. A last line without its end was never answered for: it is cut off. */
function load(file: string, kept: string): State {
	const from = existsSync(kept) ? (JSON.parse(readFileSync(kept, "utf8")) as State) : EMPTY;
	if (!existsSync(file)) return from;
	const bytes = readFileSync(file), end = bytes.lastIndexOf(0x0a) + 1;
	if (end < bytes.length) cut(file, end);
	return foldAll(bytes.subarray(0, end).toString("utf8").split("\n").filter(Boolean).map((line): ShipEvent | Unknown => parse(line)), from);
}
/** The state as another process reads it: nothing is cut, and the lines are read first, so a rotation in between loses none. Throws where a file is there and does not read. */
export function readState(dir: string): State {
	const text = (name: string): string => { try { return readFileSync(join(dir, name), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; } }, lines = text("events.jsonl").split("\n").slice(0, -1), kept = text("base.json");
	return foldAll(lines.filter(Boolean).map(parse), kept ? (JSON.parse(kept) as State) : EMPTY);
}
/** The logs of 14 days stay, and the old lines of 180. */
export function prune(dir: string, now: number): void {
	for (const [sub, days] of [["runs", RUN_DAYS], ["old", OLD_DAYS]] as const) for (const name of list(join(dir, sub))) {
		const path = join(dir, sub, name);
		try { if (now - statSync(path).mtimeMs > days * DAY) rmSync(path, { recursive: true, force: true }); } catch { /* gone */ }
	}
}

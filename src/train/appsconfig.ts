import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { commonDirOf, gitdirLine } from "../gitdir.ts";
import { sizing, type Sizing } from './risk.ts';
import { checkStages, parseAppAccept } from "./accept.ts";
import { versionSourceOf } from "./needs.ts";
import { isName, isObject } from "./spec.ts";

// The one read funnel of a project's `.straw-boss/apps.json` (docs/specs/2026-12-06-integration-advisor.md B.1): every reader in the extension, the server and the CLI reads the file here, at each use, and nothing else parses
// it (tests/appsconfig-main.test.ts checks that no other module names its path). The file is the repository's main checkout's: from a linked worktree the funnel follows the worktree's `.git` file to its git dir and that one's
// `commondir` to the common dir, whose folder is the main checkout (gitdir.ts; file reads only, no git process), so every worktree of a repository reads one file and a branch's own copy is not read; a linked worktree of a
// submodule, whose common dir is in its project's `.git/modules`, reads the project's main checkout's. That lookup is kept per
// checkout root; the file never is. What the code reads of an app before it lets a car depart (docs/specs/2026-11-07-train-workers.md §14, TB-F001, TB-F002): the kinds of acceptance the app requires (`integration.accept`)
// and its `stages`, which may no longer list `uat`. A file or an app that cannot be read is a refusal naming the file, never an empty list. `validateApps` holds every check of the file, which `train check` and the train open share.

const MIGRATION = "see docs/how-it-works.md, Moving a project to 0.65.0";

/** The git root of `dir` (the nearest folder at or above it holding `.git`), else `dir` itself. */
export function gitRoot(dir: string): string {
	for (let d = dir; ; d = dirname(d)) {
		if (existsSync(join(d, ".git"))) return d;
		if (dirname(d) === d) return dir;
	}
}

/** The apps.json of the project at `dir`, in the order `prompts/apps-config.md` gives: `<main checkout>/.straw-boss/apps.json`, else `<main checkout>/.claude/straw-boss/apps.json`. When neither exists the first is returned, and `both` names the two for the refusal. */
function appsFile(dir: string): { file: string; exists: boolean; both: string } {
	const root = mainCheckout(dir).main, first = join(root, ".straw-boss", "apps.json"), second = join(root, ".claude", "straw-boss", "apps.json");
	const file = existsSync(first) || !existsSync(second) ? first : second;
	return { file, exists: existsSync(file), both: `${first} or ${second}` };
}
/** Where the project at `dir` keeps its apps.json, both places in words, for a refusal that found none. */
export const appsPlaces = (dir: string): string => appsFile(dir).both;

/** Each checkout root's main checkout, kept while the root's `.git` is the same entry (its inode and mtime): a worktree removed and its path checked out again is looked up anew. At most `MAX_MAINS`; the file itself is never kept. */
const mains = new Map<string, { sig: string; main: string; outer: boolean }>();
const MAX_MAINS = 256;
/**
 * The folder whose apps.json speaks for the checkout at `dir` (B.1): the repository's main checkout when the git root of `dir` is a linked worktree whose common dir is a main checkout's `.git`; the project's main checkout
 * (`outer`) when it is a linked worktree of a submodule, wherever it is (its common dir is the submodule's git dir under the project's `.git`, `superprojectOf`); else that git root (a main checkout, a submodule inside its project,
 * a worktree of a bare repository, which has no main checkout, or no repository at all, where it is `dir`).
 */
function mainCheckout(dir: string): { main: string; outer: boolean } {
	const root = gitRoot(dir), st = statSync(join(root, ".git"), { throwIfNoEntry: false });
	if (!st) return { main: root, outer: false };
	const sig = `${st.ino}:${st.mtimeMs}`, kept = mains.get(root);
	if (kept?.sig === sig) return kept;
	const common = linkedCommon(root), project = common === undefined || basename(common) === ".git" ? undefined : superprojectOf(common);
	const main = common !== undefined && basename(common) === ".git" ? dirname(common) : project ?? root;
	if (mains.size >= MAX_MAINS) mains.clear();
	const found = { sig, main, outer: project !== undefined };
	mains.set(root, found);
	return found;
}
/**
 * The project checkout whose `.git` holds the submodule git dir `common`: `<checkout>/.git/modules/<name>`, or `<checkout>/.git/worktrees/<id>/modules/<name>` for a submodule a linked worktree of the project checked out. Undefined
 * for any other git dir, such as a bare repository's, even one kept in another checkout's folder.
 */
function superprojectOf(common: string): string | undefined {
	for (let d = dirname(common); dirname(d) !== d; d = dirname(d)) {
		if (basename(d) !== ".git") continue;
		const [first, , third] = relative(d, common).split(sep);
		return first === "modules" || (first === "worktrees" && third === "modules") ? dirname(d) : undefined;
	}
	return undefined;
}

/** The one read of a project's apps.json: its text parsed, or why it was not (the error as fs or JSON.parse threw it). Every reader of the file reads it here. */
type Config = { file: string; both: string } & ({ config: unknown } | { unread: NodeJS.ErrnoException } | { unparsed: Error });
function readConfig(dir: string): Config {
	const { file, both } = appsFile(dir);
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch (error) { return { file, both, unread: error as NodeJS.ErrnoException }; }
	try { return { file, both, config: JSON.parse(text.replace(/^\uFEFF/, "")) }; } catch (error) { return { file, both, unparsed: error as Error }; }
}

export type Apps = { ok: true; file: string; defaults?: Record<string, unknown>; apps: Record<string, unknown>[]; missing?: undefined } | { ok: false; file: string; refusal: string; missing?: true };

/** The `apps` list of `<dir>/.straw-boss/apps.json` (empty when the file names none). A file that is not there is `missing`; one that cannot be read or parsed, or whose `apps` is no list, is a refusal. */
export function readApps(dir: string): Apps {
	const read = readConfig(dir), { file, both } = read;
	if ("unread" in read) {
		const missing = read.unread.code === "ENOENT";
		return { ok: false, file: missing ? both : file, refusal: `${missing ? both : file} ${missing ? "is not there" : `cannot be read (${read.unread.message})`}, so integration.accept of the app is unknown`, ...(missing ? { missing: true as const } : {}) };
	}
	if ("unparsed" in read) return { ok: false, file, refusal: `${file} cannot be parsed (${read.unparsed.message}), so integration.accept of the app is unknown` };
	const { config } = read, apps = isObject(config) ? config.apps : undefined;
	if (apps !== undefined && !Array.isArray(apps)) return { ok: false, file, refusal: `${file}: apps must be a list, so integration.accept of the app is unknown` };
	return { ok: true, file, ...(isObject(config) && isObject(config.integration) ? {defaults:config.integration} : {}), apps: (apps ?? []).filter(isObject) };
}

/**
 * The stamp of the apps.json `hasIntegrationApp` reads for `dir` (the project's above a submodule's folder too): its path, inode, mtime and size, or `none` and the path. A session compares it at each run's start and reads the file
 * again only when it moved (traincar.ts, B.1); stats, never a read.
 */
export function appsStamp(dir: string): string {
	const { file } = appsFile(speakerOf(dir) ?? dir), st = statSync(file, { throwIfNoEntry: false });
	return st ? `${file}:${st.ino}:${st.mtimeMs}:${st.size}` : `none:${file}`;
}

/** What a train keeps of apps.json when it departs (train/departure.ts, B.5): the file and its revision (mtime), the top-level `integration`, and the `integration` of `app`, or of every app that has one when none is named. Undefined without a readable file. */
export interface AppsSnapshot { file: string; revision: number; defaults?: Record<string, unknown>; apps: Record<string, Record<string, unknown>> }
export function appsSnapshot(dir: string, app: string | undefined): AppsSnapshot | undefined {
	const read = readApps(dir);
	if (!read.ok) return undefined;
	const revision = statSync(read.file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
	const apps = read.apps.flatMap((a) => (typeof a.name === "string" && isObject(a.integration) && (app === undefined || a.name === app) ? [[a.name, a.integration] as const] : []));
	return { file: read.file, revision, ...(read.defaults ? { defaults: read.defaults } : {}), apps: Object.fromEntries(apps) };
}

/** `maxTrains` of the project's apps.json (top-level `integration`) when it names none (D4). */
export const DEFAULT_MAX_TRAINS = 3;
const MAX_TRAINS_CAP = 32;
/** `integration.maxTrains` as apps.json gives it: absent is the default; anything but a whole number from 1 to 32 is a refusal naming the field. */
export function maxTrainsOf(value: unknown): number | { refusal: string } {
	if (value === undefined) return DEFAULT_MAX_TRAINS;
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_TRAINS_CAP ? value : { refusal: `apps.json: integration.maxTrains must be a whole number from 1 to ${MAX_TRAINS_CAP}, not ${JSON.stringify(value)?.slice(0, 40)}` };
}
/** `maxTrains` of the project in `dir` (`.straw-boss/apps.json`): the default when the file is not there; a file that cannot be read or does not say it right is a refusal, not a guess. */
export function readMaxTrains(dir: string): number | { refusal: string } {
	const read = readConfig(dir), { file } = read;
	if ("unread" in read) return read.unread.code === "ENOENT" ? DEFAULT_MAX_TRAINS : { refusal: `${file} cannot be read (${read.unread.message}), so maxTrains is unknown` };
	if ("unparsed" in read) return { refusal: `${file} cannot be parsed (${read.unparsed.message}), so maxTrains is unknown` };
	const integration = isObject(read.config) ? read.config.integration : undefined;
	if (integration === undefined) return DEFAULT_MAX_TRAINS;
	if (!isObject(integration)) return { refusal: `${file}: integration must be an object` };
	return maxTrainsOf(integration.maxTrains);
}

/** The refusals of one app's `integration`: `stages` that list `uat` (or are otherwise wrong) and an `accept` that is not a list of kind names. */
function integrationRefusals(file: string, name: string, integration: Record<string, unknown>): string[] {
	const out = checkStages(integration.stages).map((r) => `${file}: app ${name}: ${r.replace(/^sb: /, "")} (${MIGRATION}, step 2)`);
	const accept = parseAppAccept(integration.accept);
	if (!accept.ok) out.push(`${file}: app ${name}: ${accept.refusal.replace(/^sb: /, "")}`);
	out.push(...stackRefusals(integration).map((r) => `${file}: app ${name}: ${r}`));
	return out;
}

/** Most entries `integration.recutIgnore` may list (docs/specs/2026-12-11-stacked-trains.md §6). */
const MAX_RECUT_IGNORE = 16;
const RECUT_KEY = /^[A-Za-z0-9_$@-]{1,64}$/;
/** Why one `recutIgnore` entry is wrong, or undefined: a relative path with no `..`, `\` or empty part, optionally `#` and a top-level JSON key. */
function recutEntryRefusal(entry: unknown): string | undefined {
	const shown = String(JSON.stringify(entry)).slice(0, 80);
	if (typeof entry !== "string" || !entry || entry.length > 512) return `integration.recutIgnore entries must be paths, not ${shown}`;
	const [path, key, ...rest] = entry.split("#");
	if (rest.length || (key !== undefined && !RECUT_KEY.test(key))) return `integration.recutIgnore entry ${shown} must be relative/path or relative/path#<top-level key>`;
	if (path!.startsWith("/") || path!.includes("\\") || path!.split("/").some((part) => part === "" || part === "." || part === "..")) return `integration.recutIgnore entry ${shown} must be a relative path with no leading /, no .., no \\`;
	return undefined;
}
/** The refusals of an app's stacking fields (§6): `overlap` 0 or 1, `recutIgnore` up to 16 path entries and only with `overlap: 1`. */
function stackRefusals(integration: Record<string, unknown>): string[] {
	const out: string[] = [], { overlap, recutIgnore } = integration;
	if (overlap !== undefined && overlap !== 0 && overlap !== 1) out.push(`integration.overlap must be 0 or 1, not ${String(JSON.stringify(overlap)).slice(0, 40)}`);
	if (recutIgnore === undefined) return out;
	if (!Array.isArray(recutIgnore) || recutIgnore.length > MAX_RECUT_IGNORE) return [...out, `integration.recutIgnore must be a list of at most ${MAX_RECUT_IGNORE} paths`];
	if (recutIgnore.length && overlap !== 1) out.push("integration.recutIgnore needs integration.overlap 1");
	for (const entry of recutIgnore) { const why = recutEntryRefusal(entry); if (why) out.push(why); }
	return out;
}

export type AppIntegration = { ok: true; accept: string[]; sizing?: Sizing; /** Stacked trains (§6): 1 lets the next train gate on this one's head; absent is 0. */ overlap?: 0 | 1; /** Paths, or `path#key`, a re-cut's tree verdict looks past; absent is none. */ recutIgnore?: string[] } | { ok: false; refusal: string };

/** `integration.accept` of the app `app` in `<dir>/.straw-boss/apps.json`, after its `stages` and `accept` passed. Fails closed: a file, an app, or an `integration` that is not there is a refusal. */
export function readAppIntegration(dir: string, app: string): AppIntegration {
	const read = readApps(dir);
	return read.ok ? appIntegrationOf(read.file, read.defaults, read.apps.find((a) => a.name === app), app) : { ok: false, refusal: `sb: ${read.refusal}` };
}
/** The integration of the app `app` given as its entry of the apps.json `file` names, with the file's top-level `integration` as `defaults`; the checks of `readAppIntegration`, on content already read. */
export function appIntegrationOf(file: string, defaults: Record<string, unknown> | undefined, entry: Record<string, unknown> | undefined, app: string): AppIntegration {
	if (!entry) return { ok: false, refusal: `sb: ${file} has no app named ${app}, so integration.accept of the app is unknown` };
	if (!isObject(entry.integration)) return { ok: false, refusal: `sb: ${file}: app ${app} has no integration, so it takes no train` };
	const refusals = integrationRefusals(file, app, entry.integration), accept = parseAppAccept(entry.integration.accept);
	const limits = sizing(defaults ?? {}, entry.integration);
	if (typeof limits === 'string') return {ok:false,refusal:`sb: ${file}: app ${app}: ${limits}`};
	return refusals.length || !accept.ok ? { ok: false, refusal: `sb: ${refusals.join("; ")}` } : { ok: true, accept: accept.accept, sizing: limits, ...(entry.integration.overlap === 1 ? { overlap: 1 as const } : {}), ...(Array.isArray(entry.integration.recutIgnore) && entry.integration.recutIgnore.length ? { recutIgnore: entry.integration.recutIgnore as string[] } : {}) };
}

/** The refusal of a car slip's apps for the merge train: an `apps.json` that is not there or cannot be read, an app it does not name, and an app with no `integration` (it keeps today's flow, and takes no integrator). Fails closed. */
export function noTrainRefusal(dir: string, apps: readonly string[]): string | undefined {
	const read = readApps(dir);
	if (!read.ok) return `sb: ${read.refusal.replace(/, so integration\.accept of the app is unknown$/, "")}, so no app here takes the merge train`;
	for (const app of apps) {
		const entry = read.apps.find((a) => a.name === app);
		if (!entry) return `sb: ${read.file} has no app named ${app}, so its car takes no train (the slip's car: names the car's app as apps.json names it, not a ticket)`;
		if (!isObject(entry.integration)) return `sb: ${read.file}: app ${app} has no integration, so it takes no train`;
	}
	return undefined;
}

/** What a skill name must be (`integration.skill`, top level and per app): a path-safe name, as `gitWorkflowSkill` is. */
const skillRefusal = (at: string, value: unknown) => (value === undefined || isName(value) ? [] : [`${at}integration.skill must be a skill's name (letters, digits, ".", "_" and "-", at most 64), not ${String(JSON.stringify(value)).slice(0, 80)}`]);

/**
 * Every refusal of an apps.json's content, `file` naming it (B.3): the top-level `integration` (an object; `maxTrains`, `project` and `skill`), the `apps` list, and each app's `integration` (`stages` and `accept`, the sizes,
 * `skill`, and the version source of each auto target). With `app`, the top level and that app only; without, every app. `train check`, the train open and `sb config validate` call it, so they cannot disagree. Empty when the
 * content is right. A file that cannot be read or parsed is the reader's refusal, before this.
 */
export function validateApps(config: unknown, file: string, app?: string): string[] {
	if (!isObject(config)) return [`${file} must hold an object, such as {"apps": []}`];
	const out: string[] = [], top = config.integration;
	if (top !== undefined && !isObject(top)) out.push(`${file}: integration must be an object`);
	if (isObject(top)) {
		const max = maxTrainsOf(top.maxTrains);
		if (typeof max !== "number") out.push(`${file}: ${max.refusal.replace(/^apps\.json: /, "")}`);
		if (top.project !== undefined && !isName(top.project)) out.push(`${file}: integration.project must be a path-safe name, not ${String(JSON.stringify(top.project)).slice(0, 80)}`);
		out.push(...skillRefusal(`${file}: `, top.skill));
		for (const key of ["overlap", "recutIgnore"]) if (top[key] !== undefined) out.push(`${file}: integration.${key} is set per app`);
	}
	if (config.apps !== undefined && !Array.isArray(config.apps)) return [...out, `${file}: apps must be a list`];
	for (const entry of (config.apps ?? []) as unknown[]) {
		if (!isObject(entry) || !isObject(entry.integration) || (app !== undefined && entry.name !== app)) continue;
		const name = String(entry.name), integration = entry.integration, at = `${file}: app ${name}: `, limits = sizing(isObject(top) ? top : {}, integration);
		if (typeof limits === "string") out.push(`${at}${limits}`);
		out.push(...integrationRefusals(file, name, integration), ...skillRefusal(at, integration.skill));
		for (const [target, value] of Object.entries(isObject(integration.targets) ? integration.targets : {})) {
			const source = versionSourceOf(target, value, `${at}integration.targets.${target}.version`, dirname(file));
			if (source && "refusal" in source) out.push(source.refusal.replace(/^sb: /, ""));
		}
	}
	return out;
}

/**
 * The refusal of a train open (§14.2) and of `train check`: `validateApps` for the manifest's app (with the top level), or for every app when the manifest names none. A file that is not there refuses nothing here (the open
 * reads `maxTrains` the same way, and the guard of the integrator refuses a car whose app it cannot read); one that exists and cannot be read or parsed refuses.
 */
export function openRefusal(dir: string, app: string | undefined): string | undefined {
	const read = readConfig(dir);
	if ("unread" in read) return read.unread.code === "ENOENT" ? undefined : `sb: ${read.file} cannot be read (${read.unread.message}), so integration.accept of the app is unknown`;
	if ("unparsed" in read) return `sb: ${read.file} cannot be parsed (${read.unparsed.message}), so integration.accept of the app is unknown`;
	const out = validateApps(read.config, read.file, app);
	return out.length ? `sb: ${out.join("; ")}` : undefined;
}

/**
 * The folder whose apps.json speaks for the project at `dir`: `dir` when the funnel finds one for it (the main checkout's, also from a linked worktree whose own folder has none, or an untracked `.claude/straw-boss/apps.json`
 * only the main checkout keeps); the project's main checkout for a linked worktree of a submodule, whose folder is none of the project's (the app's `dir` and the `.gitmodules` are read from the project's root); else undefined:
 * no apps.json is found, and nothing that needs one can be checked.
 */
export function projectAppsDir(dir: string): string | undefined {
	if (!appsFile(dir).exists) return undefined;
	const { main, outer } = mainCheckout(dir);
	return outer ? main : dir;
}

/** The folder whose apps.json a session at `dir` goes by: `projectAppsDir`, else the nearest above it (`enclosingAppsDir`: a submodule's folder inside its project). */
const speakerOf = (dir: string): string | undefined => projectAppsDir(dir) ?? enclosingAppsDir(dir);

/** Whether the project at `dir` (its apps.json as `projectAppsDir`, else the nearest above it, finds it) names an app with an `integration` object: the sessions there may need `train_car`. A file that cannot be read names none. */
export function hasIntegrationApp(dir: string): boolean {
	const at = speakerOf(dir);
	if (at === undefined) return false;
	const read = readApps(at);
	return read.ok && read.apps.some((app) => isObject(app.integration));
}

/**
 * The nearest folder above `dir` whose apps.json is there (0.80.17, A6): `train check` run in an app's folder that is a repository of its own (a submodule of the project) finds no apps.json at that repository's root nor in its main
 * checkout, and the project's is above it. Undefined when no folder up to the file system's root has one.
 */
export function enclosingAppsDir(dir: string): string | undefined {
	for (let d = dirname(resolve(dir)); ; d = dirname(d)) {
		if (appsFile(d).exists) return d;
		if (dirname(d) === d) return undefined;
	}
}

/** The repository `dir` is a checkout of, as its main checkout's real folder: a linked worktree's `.git` is a file naming its git dir, whose `commondir` leads to the repository's own `.git`. Two worktrees of one repository answer the same; anything else answers its git root. */
export function repoRoot(dir: string): string {
	const root = gitRoot(dir), common = linkedCommon(root);
	return real(common === undefined ? root : basename(common) === ".git" ? dirname(common) : common);
}
const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
/** The common dir of the linked worktree checked out at `root` (gitdir.ts), or undefined when `root` is none: its `.git` (followed when a symlink) is no file naming a git dir that has a `commondir` it can read. */
function linkedCommon(root: string): string | undefined {
	try {
		const dot = join(root, ".git");
		if (!statSync(dot).isFile()) return undefined;
		const named = gitdirLine(readFileSync(dot, "utf8")), gitdir = named === undefined ? undefined : resolve(root, named);
		return gitdir !== undefined && existsSync(join(gitdir, "commondir")) ? commonDirOf(gitdir) : undefined;
	} catch { return undefined; }
}

/** The git dir of the checkout at `root` and the common dir that one names, as real paths: its `.git` when that is a folder, else the git dir its `.git` file names (a linked worktree, a submodule of another repository, `--separate-git-dir`). None when it cannot be read. */
function gitDirs(root: string): string[] {
	try {
		const dot = join(root, ".git"), named = statSync(dot).isFile() ? gitdirLine(readFileSync(dot, "utf8"))! : dot, gitdir = realpathSync(resolve(root, named));
		return [gitdir, commonOf(gitdir)];
	} catch { return []; }
}
/** The common dir of a git dir, as a real path (gitdir.ts `commonDirOf`); throws when its `commondir` cannot be read or names a folder that is not there. git reads the objects and refs there. */
function commonOf(gitdir: string): string {
	const common = commonDirOf(gitdir);
	if (common === undefined || !existsSync(common)) throw new Error(`${gitdir}: its commondir cannot be read`);
	return common;
}

/**
 * The folders of the repository of `app` when the app is a repository of its own (a git submodule of the project, or a clone inside it), none when its commits are the project's (0.80.1, 0.80.2). They are the nearest folder holding a `.git`, from the app's `dir` of the
 * apps.json of `dir` up to below the root (R0801-F002: an app may be a folder inside a submodule), under the git root of `dir` and under the main checkout of that repository: in a linked worktree of the project the submodule may not be checked out, or keeps objects of
 * its own. No folder outside the project answers (R0801-F001, RD0801-F001, RD0801-F002): the folder is inside the root after realpath; the git dir its `.git` is or names (a folder, a `gitdir:` file, or a symlink to one), and the common dir that one names, are after realpath inside the checkout,
 * the main checkout, or the project's own git dir or common dir (a project that is itself a submodule, or was cloned with `--separate-git-dir`, keeps its submodules' git dirs there and not in its folder). A `.git` that is no git dir (it holds no `HEAD`: git walks past it
 * to the project's) and a git dir whose common dir is the project's own (a linked worktree of the project inside it: its commits and its remote are the project's) answer none (R0802-F004).
 */
export function appRepos(dir: string, app: string | undefined): string[] {
	const read = readApps(dir), at = read.ok ? read.apps.find((a) => a.name === app)?.dir : undefined;
	if (typeof at !== "string") return [];
	const top = resolve(gitRoot(dir)), home = repoRoot(dir);
	const inside = (path: string, root: string) => path.startsWith(root + sep);
	const own = (root: string): string[] => {
		const folder = resolve(root, at);
		if (!inside(folder, root)) return [];
		try {
			const real = realpathSync(root), mine = gitDirs(top), allowed = [real, home, ...mine], within = (path: string) => allowed.some((a) => path === a || inside(path, a));
			for (let d = realpathSync(folder); inside(d, real); d = dirname(d)) {
				const dot = join(d, ".git"), stat = statSync(dot, { throwIfNoEntry: false });
				if (!stat) continue;
				const named = stat.isDirectory() ? dot : stat.isFile() ? gitdirLine(readFileSync(dot, "utf8")) : undefined;
				if (named === undefined) return [];
				const gitdir = realpathSync(resolve(d, named)), common = commonOf(gitdir);
				if (common === mine[1] || !existsSync(join(gitdir, "HEAD"))) return [];
				return within(gitdir) && within(common) ? [d] : [];
			}
		} catch { /* a folder or a git dir that is not there answers nothing */ }
		return [];
	};
	return [...new Set([...own(top), ...own(home)])];
}

/**
 * Where the project's own git would hold a gitlink for `app` (R0802-F002): the git root of `dir`, and the app's `dir` of its apps.json with every folder above it below that root, as the index names them (relative, with `/`). None when the app names no folder inside the root, or the root itself.
 * A submodule that is not checked out has no `.git` for `appRepos` to find, and the index (mode 160000) and `.gitmodules` still say that the app's commits are not the project's.
 */
export function appLinkPaths(dir: string, app: string | undefined): { root: string; paths: string[] } {
	const read = readApps(dir), at = read.ok ? read.apps.find((a) => a.name === app)?.dir : undefined, root = resolve(gitRoot(dir)), paths: string[] = [];
	if (typeof at !== "string") return { root, paths };
	for (let d = resolve(root, at); d.startsWith(root + sep); d = dirname(d)) paths.push(relative(root, d).split(sep).join("/"));
	return { root, paths };
}
/** The `path` of each submodule the `.gitmodules` of the checkout at `root` names; none when the file is not there or cannot be read. */
export function gitmodulesPaths(root: string): string[] {
	let text: string;
	try { text = readFileSync(join(root, ".gitmodules"), "utf8"); } catch { return []; }
	return [...text.matchAll(/^[ \t]*path[ \t]*=[ \t]*(.*?)[ \t]*$/gm)].map((m) => m[1]!.replace(/^"(.*)"$/, "$1").replace(/\/+$/, "")).filter(Boolean);
}

/**
 * The folders git is asked in about the commits of a car of `app` (0.80.1): the app's own repository when it is one (`appRepos`), else `fallback`, where git was asked before, because the app's commits are then the project's (its folder holds no `.git` of its own, is the
 * root, or leaves it; no app is named). Whether a delta's `on.head` is an ancestor of the car's head was asked in the project's root, where a submodule's commits do not exist. Which folder answers decides only whether git knows the two commits: a commit's ancestors are
 * fixed by its hash, and the callers ask with replace refs off (`--no-replace-objects`), no graft file (`GIT_GRAFT_FILE` is the null device; R0802-F003) and no commit-graph (`core.commitGraph=false`; R0802D-F002), the three ways a repository can give a commit other parents.
 */
export function carRepos(dir: string, app: string | undefined, fallback = dir): string[] {
	const found = appRepos(dir, app);
	return found.length ? found : [fallback];
}

export type CheckoutProject = { ok: true; project: string; /** Where the name is from, in words. */ from: string; file: string } | { ok: false; refusal: string };

/**
 * The project of the checkout at `dir`, as its integrator is named (`integ <project>`): the top-level `integration.project` of its apps.json, else the folder name of its repository (R151-F002), the one whose main checkout holds the file
 * (a linked worktree of a submodule is its project's). The code reads it, so a checkout has one project whatever a caller words, and a slip of its apps reaches no other project's integrator. Fails closed: a file that cannot be read, a `project` that is no path-safe name, and a folder name that is none are refusals.
 */
export function checkoutProject(dir: string): CheckoutProject {
	const read = readConfig(dir), { file } = read;
	if (!("config" in read)) return { ok: false, refusal: `sb: ${file} cannot be read (${("unread" in read ? read.unread : read.unparsed).message}), so the project of this checkout is unknown` };
	const config = read.config, integration = isObject(config) ? config.integration : undefined, named: unknown = isObject(integration) ? integration.project : undefined, shown = String(JSON.stringify(named)).slice(0, 80);
	if (named !== undefined) return isName(named) ? { ok: true, project: named, from: `integration.project in ${file}`, file } : { ok: false, refusal: `sb: ${file}: integration.project must be a path-safe name, not ${shown}` };
	const folder = basename(repoRoot(mainCheckout(dir).main)), odd = folder.slice(0, 80);
	return isName(folder) ? { ok: true, project: folder, from: `the folder name of its repository; ${file} names no integration.project`, file } : { ok: false, refusal: `sb: ${file} names no integration.project, and the folder name of its repository (${odd}) is not a path-safe name: set integration.project` };
}

import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { reapOwned } from "../src/procs/killguard.ts";
import { consumeRefusals, PIDS_DIR, TEST_ROOT } from "../src/server/testguard.ts";
import { sameNow } from "../src/startof.ts";

// A test process never touches the developer's machine (tests/setup.ts installs this before any module loads; a test file is a process of its own, so each has a root): HOME, USERPROFILE, the agent folder, and the temp folder point into a root made for the
// run (the temp folder too, so the folders a test makes go with it and a socket path in one stays short), nothing of the session the run was started from (its Herdr pane, its intercom identity, its subagent role) is inherited, and the Herdr socket is a path nobody listens on. The root is
// short on purpose (a unix socket path is limited to about 100 characters). The process that made the root removes it at exit; every process kills the servers it noted in `pids/` and, when
// one was still running, makes the run fail. A run also fails when an entry appeared at the top of the checkout (or of the folder it ran in) that was not there when it started, and when a `~` is there at all:
// npm run with an empty HOME (or `~`) writes its cache and logs to a literal `~/.npm` below the folder it runs in, and the `npm test` that starts the run does it before this file loads (`strays`).

/** The folders go derives its caches and telemetry from (os.UserCacheDir, os.UserConfigDir): isolation points them into the root, and `goEnv` gives go the real ones back. */
const GO_DIRS = ["APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"] as const;

/**
 * What a test must not inherit from the shell or the pi session that started it. STRAW_BOSS_OWNER stays: it is the marker of the owner whose tests these are, so their children carry it (the owner marker, src/procs/marker.ts).
 * still-green leaves the marks of a session out of what it compares (a pass in one session holds in another), so each of them that src/ reads goes here too, or a red in a worker's session shows as the main's green (tests/still-green.test.ts).
 * TTT_CONFIG_HOME goes: it would point the work store (docs/specs/2026-12-11-work-store.md §3) at the account's ttt folder, and without it the store falls back to the root's XDG_CONFIG_HOME.
 */
export const INHERITED = /^(SB_TOP_SESSION|TERM|TERM_PROGRAM|ORCA_.*|NO_COLOR|FORCE_COLOR|GIT_OPTIONAL_LOCKS|PIFY_TRUST_PROJECT|UV_THREADPOOL_SIZE|SSH_.*|PI_(INTERCOM|SUBAGENT|HERDR_AGENTS)_.*|PI_SESSION_(FILE|ID)|PI_(MODEL|PROVIDER|REASONING_LEVEL|DENY_TOOLS)|SB_(HEAVY|TURN|SESSION)_.*|SB_(TIER|TODO|JOB_THREADS)|STRAW_BOSS_(?!OWNER$).*|HERDR_.*|SB_TEST_REAL_SERVER|TTT_CONFIG_HOME)$/;

export interface Isolation { root: string; owner: boolean }

export function installIsolation(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Isolation {
	const given = env[TEST_ROOT];
	if (given && existsSync(given)) return { root: given, owner: false };
	// Read before HOME changes: a checkout that the account has and a test uses (link-relay-live.large.test.ts) stays where it is. The Go toolchain is not asked for its folders: `goEnv` runs it with the real home, and a
	// synchronous `go env` in every test process (150 in a run, 100 ms to 1.6 s each on a loaded machine) held the machine for nothing.
	const home = env.HOME || homedir(), relay = join(home, "projects", "straw-relay");
	if (!env.STRAW_RELAY_DIR && existsSync(join(relay, ".git"))) env.STRAW_RELAY_DIR = relay;
	env.SB_TEST_REAL_HOME = home;
	for (const key of GO_DIRS) if (env[key] !== undefined) env[`SB_TEST_REAL_${key}`] = env[key];
	const root = mkdtempSync(join(platform === "win32" ? tmpdir() : "/tmp", "sbt-")), fake = join(root, "h");
	for (const key of Object.keys(env)) if (INHERITED.test(key)) delete env[key];
	const agent = join(fake, ".pi", "agent"), notes = join(root, GIT_NOTES);
	mkdirSync(agent, { recursive: true });
	mkdirSync(notes);
	Object.assign(env, {
		[TEST_ROOT]: root, HOME: fake, USERPROFILE: fake, PI_CODING_AGENT_DIR: agent, APPDATA: join(fake, "AppData", "Roaming"), LOCALAPPDATA: join(fake, "AppData", "Local"),
		XDG_CONFIG_HOME: join(fake, ".config"), XDG_CACHE_HOME: join(fake, ".cache"), XDG_DATA_HOME: join(fake, ".local", "share"), XDG_STATE_HOME: join(fake, ".local", "state"), HERDR_SOCKET_PATH: join(root, "herdr.sock"), TMPDIR: root, TEMP: root, TMP: root, GIT_TRACE2_EVENT: notes,
	});
	return { root, owner: true };
}

/**
 * The environment for the go toolchain: the home and the config and cache folders (APPDATA, LOCALAPPDATA, XDG_CONFIG_HOME, XDG_CACHE_HOME) the run started from, where go keeps its build cache and telemetry
 * (a child of `go` outlives the command, and would write into the root after it is removed; a build in the root would be cold every time). A folder the shell did not set is unset for go too, so it falls back to the real home.
 */
export const goEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
	if (!env.SB_TEST_REAL_HOME) return env;
	const out: NodeJS.ProcessEnv = { ...env, HOME: env.SB_TEST_REAL_HOME, USERPROFILE: env.SB_TEST_REAL_HOME };
	for (const key of GO_DIRS) {
		const real = env[`SB_TEST_REAL_${key}`];
		if (real === undefined) delete out[key];
		else out[key] = real;
	}
	return out;
};

/** Entries a run may make at the top of the checkout: what git ignores by name, and the state of tools that watch the folder. */
const TOOL_STATE = [".git", ".metadata_cache"];

/** The folders a run must leave as it found them: the checkout the tests are in, and the folder the run was started from when that is another. */
export const watchedDirs = (cwd = process.cwd(), checkout = fileURLToPath(new URL("..", import.meta.url))): string[] => [...new Set([resolve(checkout), resolve(cwd)])];

/** The names at the top of each folder, now. */
export function topLevel(dirs: string[] = watchedDirs()): Map<string, Set<string>> {
	return new Map(dirs.map((dir) => [dir, new Set(existsSync(dir) ? readdirSync(dir) : [])]));
}

/**
 * The top-level names that were not in `before` and that nothing allows: the entries a test left in the checkout. Names that `.gitignore` lists as a plain top-level name or folder (`dist/`, `scratch/`) are allowed.
 * A `~` is reported whenever it is there: the `npm test` or `pretest` that started the run makes it before any test loads (an empty or `~` HOME in the shell that ran it), so no snapshot taken here has it as new.
 */
export function strays(before: Map<string, Set<string>>): string[] {
	const found: string[] = [];
	for (const [dir, known] of before) {
		let allowed = new Set(TOOL_STATE);
		try {
			allowed = new Set([...allowed, ...readFileSync(join(dir, ".gitignore"), "utf8").split("\n").map((l) => l.trim().replace(/^\/|\/$/g, "")).filter((l) => l && !l.startsWith("#") && !/[*?[\]!/]/.test(l))]);
		} catch { /* no .gitignore: only the tools' own state is allowed */ }
		if (!existsSync(dir)) continue;
		for (const name of readdirSync(dir)) if (name === "~" || (!known.has(name) && !allowed.has(name))) found.push(join(dir, name));
	}
	return found;
}

/** Where each git process of the run, and of the programs it starts, notes the repository it works on (git's own trace; src/ hands git a few environments without it). */
const GIT_NOTES = "git";

/** The repositories the run asked git about that are not its own: this checkout, or one beside it. What a test makes is in a temp folder. */
export function askedGit(root: string): string[] {
	const dir = join(root, GIT_NOTES), checkout = realpathSync(fileURLToPath(new URL("..", import.meta.url))), temp = realpathSync(dirname(root));
	if (!existsSync(dir)) return [];
	const found = readdirSync(dir).flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n").filter((line) => line.includes('"def_repo"')).map((line) => resolve((JSON.parse(line) as { worktree: string }).worktree)));
	return [...new Set(found)].filter((repo) => repo === checkout || relative(temp, repo).startsWith("..") || isAbsolute(relative(temp, repo)));
}

/**
 * Notes each read of this checkout's `.git` or `.straw-boss` in the process: the way to its branch, and to the apps.json of the main checkout beside it (its own, where it is the main checkout), which a session takes when a test hands it this folder to work in. The load stamp of the subagent host
 * (src/host/load-stamp.ts) reads HEAD at each load, and no test asks for it.
 */
function watchCheckout(root: string): string[] {
	// Hide both the fixed policy and the folder watchPolicy watches. No production env override.
	const policy = resolve('/etc/straw-link');
	const from = [".git", ".straw-boss"].map((name) => fileURLToPath(new URL(`../${name}`, import.meta.url))), seen: string[] = [];
	type Calls = Record<string, (path: unknown, ...rest: unknown[]) => unknown>;
	const watch = (at: Calls, names: string[]) => {
		for (const name of names) {
			const real = at[name]!, call = function (this: unknown, path: unknown, ...rest: unknown[]) {
				const asked = path instanceof URL && path.protocol === "file:" ? fileURLToPath(path) : typeof path === "string" ? resolve(path) : "";
				if (asked === policy || asked.startsWith(policy + sep)) path = join(root, 'absent-policy', relative(policy, asked));
				if (asked && from.some((dir) => asked === dir || asked.startsWith(dir + sep))) {
					const stack = new Error().stack ?? "";
					if (!stack.includes("load-stamp.ts")) seen.push(stack.split("\n").filter((line) => line.includes("/src/") || line.includes("/tests/")).slice(1, 9).map((line) => line.trim()).join("\n    "));
				}
				return real.call(this, path, ...rest);
			};
			at[name] = Object.assign(call, real); // realpathSync.native and the like stay
		}
	};
	watch(fs as unknown as Calls, ["watch", "accessSync", "readFileSync", "readFile", "existsSync", "statSync", "lstatSync", "readdirSync", "openSync"]);
	watch(fs.promises as unknown as Calls, ["readFile", "readdir", "stat", "lstat", "open", "access"]);
	syncBuiltinESMExports();
	return seen;
}

/** Whether still-green runs a test file every time: still-green.json has it in `noReuse`, because its answer may hang on more than the files of the checkout, or in the large tier. */
export function alwaysRuns(file: string): boolean {
	const checkout = fileURLToPath(new URL("..", import.meta.url)), path = relative(checkout, file).split(sep).join("/");
	const { noReuse, tiers } = JSON.parse(readFileSync(join(checkout, "still-green.json"), "utf8")) as { noReuse: string[]; tiers: { large: { files: string[] } } };
	return [...noReuse, ...tiers.large.files].some((glob) => posix.matchesGlob(path, glob));
}

/** Whether the process noted for `pid` still runs: the pid answers, it is one this account may signal (EPERM is another account's process), and its birth, else its start time, is the one noted when it is known. */
const alive = (pid: number, root: string, platform: NodeJS.Platform = process.platform) => {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	try {
		const [, noted, birth] = readFileSync(join(root, PIDS_DIR, String(pid)), "utf8").split("\n").map((line) => line.trim());
		// Windows answers from a cache that a background call fills, and it can still hold the time of a server that ended before another process took the pid: a timed note is never judged against it, so nothing is killed on it.
		if (noted && platform === "win32") return false;
		return !noted || sameNow({ pid, started: noted, birth }) === true;
	} catch {
		return false; // forgotten meanwhile: the process ended
	}
};
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The servers the run noted that still run; `by` limits it to those one process started. */
export function leftover(root: string, by?: number, platform: NodeJS.Platform = process.platform): number[] {
	const dir = join(root, PIDS_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((name) => /^\d+$/.test(name) && (by === undefined || Number(readFileSync(join(dir, name), "utf8").split("\n")[0]) === by)).map(Number).filter((pid) => alive(pid, root, platform));
}

/** Servers whose note carries a start time, on Windows: the pid answers, but the cache cannot say it is the same process, so they are reported and never killed. */
export function unjudged(root: string, by?: number, platform: NodeJS.Platform = process.platform): number[] {
	const dir = join(root, PIDS_DIR);
	if (platform !== "win32" || !existsSync(dir)) return [];
	return readdirSync(dir).filter((name) => {
		if (!/^\d+$/.test(name)) return false;
		const [owner, noted] = readFileSync(join(dir, name), "utf8").split("\n");
		if (by !== undefined && Number(owner) !== by) return false;
		try {
			process.kill(Number(name), 0);
		} catch {
			return false;
		}
		return Boolean(noted?.trim());
	}).map(Number);
}

/** Kills what `leftover` lists (its process group first: a detached server leads its own) and waits up to a second for it to go. Returns the pids that were running. */
export function reap(root: string, by?: number, platform: NodeJS.Platform = process.platform): number[] {
	const found = leftover(root, by, platform);
	for (const pid of found) {
		for (const target of [-pid, pid]) {
			try { process.kill(target, "SIGKILL"); } catch { /* gone already, or not a group */ }
		}
	}
	for (let waited = 0; waited < 1000 && found.some((pid) => alive(pid, root, platform)); waited += 20) pause(20);
	return found;
}

/** Ends the run's part in this process: kills its servers, fails the process when any still ran, and, in the process that made the root, removes it. */
export function finish({ root, owner }: Isolation, watched?: Map<string, Set<string>>, gitReads: string[] = []): number[] {
	const left = reap(root, owner ? undefined : process.pid);
	if (left.length) {
		process.stderr.write(`test isolation: the run left sb server processes running (${left.join(", ")}); they were killed\n`);
		process.exitCode = 1;
	}
	// A process the kill guard knows (a test noted it to be killed) that still runs is a leak too.
	const owned = reapOwned(root, owner ? undefined : process.pid);
	if (owned.length) {
		process.stderr.write(`test isolation: the run left processes running that it noted for the kill guard (${owned.join(", ")}); they were killed\n`);
		process.exitCode = 1;
	}
	const unsure = unjudged(root, owner ? undefined : process.pid);
	if (unsure.length) process.stderr.write(`test isolation: pid(s) ${unsure.join(", ")} answer and carry a start time that Windows cannot judge here: they may be a server this run left (not killed)\n`);
	const refused = consumeRefusals(root, owner ? undefined : process.pid);
	if (refused.length) {
		process.stderr.write(`test isolation: the guard refused ${refused.length} start(s) nobody asserted (a test that expects a refusal takes it with consumeRefusals):\n${refused.map((text) => `  ${text}`).join("\n")}\n`);
		process.exitCode = 1;
	}
	const strayed = watched ? strays(watched) : [];
	if (strayed.length) {
		process.stderr.write(`test isolation: the run left entries at the top of the checkout (a ~ is npm run with an empty or ~ HOME, here or in the shell that started the run: remove it, and set HOME):\n${strayed.map((path) => `  ${path}`).join("\n")}\n`);
		process.exitCode = 1;
	}
	// still-green compares files, not history, so a pass of such a test must never stand in for a run (tests/still-green.test.ts).
	const file = process.argv[1] ?? "", asked = owner ? askedGit(root) : [];
	if (asked.length && !alwaysRuns(file)) {
		process.stderr.write(`test isolation: ${file} asked git about ${asked.join(", ")}, which is more than the files still-green compares: add it to noReuse in still-green.json\n`);
		process.exitCode = 1;
	}
	if (gitReads.length && !alwaysRuns(file)) {
		process.stderr.write(`test isolation: ${file} read this checkout's .git or .straw-boss, so its answer may hang on the branch or on the main checkout's apps.json: give the session a folder of its own (cwd), or add the file to noReuse in still-green.json\n    ${gitReads[0]}\n`);
		process.exitCode = 1;
	}
	if (owner) rmSync(root, { recursive: true, force: true });
	return left;
}

/** Installs the isolation and the exit check, once per process. */
export function setup(): Isolation {
	const isolation = installIsolation(), watched = topLevel(), gitReads = watchCheckout(isolation.root);
	process.once("exit", () => void finish(isolation, watched, gitReads));
	for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.once(signal, () => process.exit(code));
	return isolation;
}

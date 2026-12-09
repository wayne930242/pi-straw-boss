import type { Pressure } from "./capacity.ts";
import { heavyOf, type HeavyRules, segments } from "./heavy.ts";

// Runner caps by level (docs/specs/2026-12-09-load-allocation.md §1): when a heavy command takes its slot, sb sets its runner's worker count for that command only, from the level of that moment:
// `T` (the job threads, floor(cores / slots)) at green, half of it at amber, 1 at red. Each runner gets the variables it reads; a runner behind a package script, or a program sb does not know, gets
// every one. The value only lowers: a whole number the session already has and that is no higher stays, and an assignment in the command itself is the agent's choice and is kept. Pure.

const VITEST = ["VITEST_MAX_WORKERS", "VITEST_MAX_THREADS", "VITEST_MAX_FORKS", "VITEST_MIN_THREADS", "VITEST_MIN_FORKS"], CARGO = ["CARGO_BUILD_JOBS", "RUST_TEST_THREADS", "NEXTEST_TEST_THREADS"], DOTNET = ["DOTNET_PROCESSOR_COUNT"];
/** The variables each runner reads, by the program `heavyOf` names (checked against installed copies in tests/heavycaps.test.ts). Jest, Playwright, Mocha and `node --test` read none: their flags are slice C2's. */
export const RUNNER_VARS: Readonly<Record<string, readonly string[]>> = {
	vitest: VITEST, pytest: ["PYTEST_XDIST_AUTO_NUM_WORKERS"], "cargo test": CARGO, "cargo build": ["CARGO_BUILD_JOBS"], "go test": ["GOMAXPROCS"], "go build": ["GOMAXPROCS"],
	"dotnet test": DOTNET, "dotnet build": DOTNET, "dotnet publish": DOTNET, make: ["MAKEFLAGS", "CMAKE_BUILD_PARALLEL_LEVEL"], jest: [], "playwright test": [], mocha: [], "node --test": [], tsc: [], "vue-tsc": [],
};
/** Programs that run on one thread: no variable, not even `SB_JOB_THREADS`. */
const ONE_THREAD = new Set(["tsc", "vue-tsc"]);
/** Every variable, in the order a result line names them: what an unseen runner may read. */
export const CAP_VARS: readonly string[] = ["SB_JOB_THREADS", ...VITEST.slice(0, 3), "PYTEST_XDIST_AUTO_NUM_WORKERS", ...DOTNET, "GOMAXPROCS", ...CARGO, "CMAKE_BUILD_PARALLEL_LEVEL", "MAKEFLAGS", "RAYON_NUM_THREADS", "OMP_NUM_THREADS", ...VITEST.slice(3)];
/** Vitest 2 and 3 default a pool's minimum to cores - 1 and refuse one above its maximum (tinypool's RangeError; review RV-F001): a lowered maximum brings a minimum of 1, unless the session's is already no higher. */
export const MIN_OF: Readonly<Record<string, string>> = { VITEST_MAX_THREADS: "VITEST_MIN_THREADS", VITEST_MAX_FORKS: "VITEST_MIN_FORKS" };
const MINS = new Set(Object.values(MIN_OF)), whole = (v: string | undefined) => (/^\d+$/.test((v ?? "").trim()) ? Number(v) : 0);

/** The workers a heavy command gets at a level: `threads` at green, half at amber, 1 at red; never under 1. */
export const levelCap = (threads: number, level: Pressure) => (level === "red" ? 1 : Math.max(1, level === "amber" ? Math.floor(threads / 2) : threads));

export interface Caps { level: Pressure; workers: number; /** The variables to export, with their values. */ set: [string, string][]; /** The variables the command assigns itself, with the values it gives. */ kept: [string, string][] }
type Env = Readonly<Record<string, string | undefined>>;
const quoteWord = (w: string) => `'${w.replaceAll("'", `'\\''`)}'`;

/** The variables a command's runners read: each heavy segment's runner's, `SB_JOB_THREADS` unless all run on one thread, every one for a script or a program sb does not know (or no runner seen). */
function varsOf(command: string, rules: HeavyRules): readonly string[] {
	const programs = segments(command).flatMap((words) => heavyOf(words.map(quoteWord).join(" "), rules)?.program ?? []);
	if (!programs.length || programs.some((p) => !RUNNER_VARS[p])) return CAP_VARS;
	const names = new Set(programs.flatMap((p) => RUNNER_VARS[p]!));
	if (programs.some((p) => !ONE_THREAD.has(p))) names.add("SB_JOB_THREADS");
	return [...names];
}

/** The value to export for `name` at `cap`, or nothing when what the session has is already no higher. */
function lowered(name: string, cap: number, current: string | undefined): string | undefined {
	if (name === "MAKEFLAGS") {
		const now = (current ?? "").trim(), m = /(^|\s)-j(\d+)(?=\s|$)/.exec(now);
		if (m) return Number(m[2]) >= 1 && Number(m[2]) <= cap ? undefined : now.replace(/(^|\s)-j\d+(?=\s|$)/, `$1-j${cap}`);
		return now ? `${now.replace(/(^|\s)-j(?=\s|$)/, "$1").trim()} -j${cap}`.trim() : `-j${cap}`;
	}
	const n = whole(current);
	return n >= 1 && n <= cap ? undefined : String(cap);
}

/** The caps of `command` at `level`, against the session's `env`; nothing when the job threads are off (`capacity.jobThreads: 0`). */
export function capsOf(command: string, o: { level: Pressure; threads: number; env: Env; rules?: HeavyRules }): Caps | undefined {
	if (!Number.isSafeInteger(o.threads) || o.threads <= 0) return undefined;
	const workers = levelCap(o.threads, o.level), names = varsOf(command, o.rules ?? {}), assigned = new Map<string, string>();
	for (const words of segments(command)) for (const word of words) {
		const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/s.exec(word);
		if (m && names.includes(m[1]!) && !assigned.has(m[1]!)) assigned.set(m[1]!, m[2]!);
	}
	const set = names.flatMap((name): [string, string][] => {
		if (assigned.has(name) || MINS.has(name)) return [];
		const value = lowered(name, workers, o.env[name]);
		return value === undefined ? [] : [[name, value]];
	});
	for (const [name, value] of [...set]) {
		const min = MIN_OF[name], n = min ? whole(o.env[min]) : 0;
		if (min && !assigned.has(min) && !(n >= 1 && n <= Number(value))) set.push([min, "1"]);
	}
	return { level: o.level, workers, set, kept: [...assigned] };
}

/** The shell lines that export the caps (for a `bash` call's prefix). */
export const capExports = (c: Caps) => c.set.map(([name, value]) => `export ${name}=${/^[\w.-]+$/.test(value) ? value : quoteWord(value)}`).join("\n");
/** The first line of the result: `sb: red, so this run gets 1 worker (VITEST_MAX_WORKERS=1).`; nothing when nothing was set. */
export function capLine(c: Caps): string | undefined {
	if (!c.set.length) return undefined;
	const list = c.set.map(([name, value]) => `${name}=${value}`), shown = list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");
	return `sb: ${c.level}, so this run gets ${c.workers} worker${c.workers === 1 ? "" : "s"} (${shown}).`;
}

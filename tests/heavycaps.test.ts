import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { Pressure } from "../src/capacity.ts";
import { CAP_VARS, type Caps, capExports, capLine, capsOf, levelCap, RUNNER_VARS } from "../src/heavycaps.ts";
import { heavyGuard } from "../src/heavyguard.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { jobExports, jobThreads } from "../src/host/jobenv.ts";
import { runHeavy } from "../src/server/heavycli.ts";

// Runner caps by level (docs/specs/2026-12-09-load-allocation.md §1, slice C1): when a heavy command takes its slot, sb sets its runner's worker count for that command only, from the level of that
// moment (green T, amber half, red 1), never above a value the session already has, and never over an assignment the command makes itself. The boss's own turns and towers get none. Generic names only.

/** A bash call's prefix without its holder id (SB_HEAVY_ID, random; tests/slotuse.test.ts checks it). */
const noId = (command: string) => command.replace(/ SB_HEAVY_ID=[0-9a-f]{16}\n/, "\n");
const ROOT = process.env.SB_TEST_ROOT!;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) try { fn(); } catch { /* best effort */ } });
const fast = () => new Promise<void>((done) => setTimeout(done, 2));

test("the cap per heavy command is T at green, half of it at amber and 1 at red: 4, 2 and 1 on 14 cores and 3 slots", () => {
	const T = jobThreads({ heavySlots: 3 }, 14, 48);
	assert.equal(T, 4);
	assert.deepEqual((["green", "amber", "red"] as const).map((level) => levelCap(T, level)), [4, 2, 1]);
	assert.deepEqual((["green", "amber", "red"] as const).map((level) => levelCap(1, level)), [1, 1, 1], "never under one");
	for (const [level, n] of [["green", "4"], ["amber", "2"], ["red", "1"]] as const) {
		const caps: Caps = capsOf("npx vitest run", { level, threads: T, env: {} })!;
		assert.equal(caps.workers, Number(n));
		assert.deepEqual(caps.set, [["VITEST_MAX_WORKERS", n], ["VITEST_MAX_THREADS", n], ["VITEST_MAX_FORKS", n], ["SB_JOB_THREADS", n], ["VITEST_MIN_THREADS", "1"], ["VITEST_MIN_FORKS", "1"]]);
	}
	assert.equal(capsOf("npx vitest run", { level: "red", threads: 0, env: {} }), undefined, "capacity.jobThreads 0 turns the caps off with the launch exports");
});

test("only lower: a session value of 2 at green stays 2, one of 8 at red becomes 1; MAKEFLAGS keeps its other flags", () => {
	const green = capsOf("vitest run", { level: "green", threads: 4, env: { VITEST_MAX_WORKERS: "2", VITEST_MAX_THREADS: "4", VITEST_MAX_FORKS: "9" } })!;
	assert.deepEqual(green.set, [["VITEST_MAX_FORKS", "4"], ["SB_JOB_THREADS", "4"], ["VITEST_MIN_FORKS", "1"]], "2 stays 2 and 4 is already the cap: neither is exported");
	const red = capsOf("vitest run", { level: "red", threads: 4, env: { VITEST_MAX_WORKERS: "8", SB_JOB_THREADS: "4" } })!;
	assert.deepEqual(red.set, [["VITEST_MAX_WORKERS", "1"], ["VITEST_MAX_THREADS", "1"], ["VITEST_MAX_FORKS", "1"], ["SB_JOB_THREADS", "1"], ["VITEST_MIN_THREADS", "1"], ["VITEST_MIN_FORKS", "1"]]);
	const odd = capsOf("vitest run", { level: "amber", threads: 4, env: { VITEST_MAX_WORKERS: "50%", VITEST_MAX_THREADS: "0" } })!;
	assert.deepEqual(odd.set.slice(0, 2), [["VITEST_MAX_WORKERS", "2"], ["VITEST_MAX_THREADS", "2"]], "a value that is no whole number above 0 is replaced");
	const make = (MAKEFLAGS: string | undefined) => capsOf("make all", { level: "red", threads: 4, env: { MAKEFLAGS } })!.set.find(([name]) => name === "MAKEFLAGS")?.[1];
	assert.deepEqual([make(undefined), make("-j8"), make("-s -j8 -k"), make("-s"), make("-j1")], ["-j1", "-j1", "-s -j1 -k", "-s -j1", undefined]);
});

test("a lowered Vitest pool maximum brings a minimum of 1, since Vitest 2 and 3 default the minimum to cores - 1 and refuse one above the maximum (review RV-F001)", () => {
	const set = (env: Record<string, string>, command = "vitest run") => capsOf(command, { level: "amber", threads: 4, env })!.set.filter(([name]) => /^VITEST_M(?:IN|AX)_(?:THREADS|FORKS)$/.test(name));
	assert.deepEqual(set({}), [["VITEST_MAX_THREADS", "2"], ["VITEST_MAX_FORKS", "2"], ["VITEST_MIN_THREADS", "1"], ["VITEST_MIN_FORKS", "1"]]);
	assert.deepEqual(set({ VITEST_MIN_THREADS: "2", VITEST_MIN_FORKS: "3" }), [["VITEST_MAX_THREADS", "2"], ["VITEST_MAX_FORKS", "2"], ["VITEST_MIN_FORKS", "1"]], "a session minimum no higher than the new maximum stays; one above it goes to 1");
	assert.deepEqual(set({ VITEST_MAX_THREADS: "1", VITEST_MAX_FORKS: "2", VITEST_MIN_FORKS: "9" }), [], "no maximum exported, no minimum touched");
	assert.deepEqual(set({}, "VITEST_MIN_FORKS=2 VITEST_MAX_THREADS=3 vitest run"), [["VITEST_MAX_FORKS", "2"]], "the command's own assignments are kept");
});

test("each runner gets its own variables; tsc gets none; a package script or a program sb does not know gets every one", () => {
	const names = (command: string) => capsOf(command, { level: "red", threads: 4, env: {} })?.set.map(([name]) => name);
	assert.deepEqual(names("uv run pytest -n auto tests"), ["PYTEST_XDIST_AUTO_NUM_WORKERS", "SB_JOB_THREADS"]);
	assert.deepEqual(names("cargo test --workspace"), ["CARGO_BUILD_JOBS", "RUST_TEST_THREADS", "NEXTEST_TEST_THREADS", "SB_JOB_THREADS"]);
	assert.deepEqual(names("cd api && go test ./..."), ["GOMAXPROCS", "SB_JOB_THREADS"]);
	assert.deepEqual(names("python3 <<'PY'\ncargo build\nPY\nbash -c 'dotnet test'"), ["DOTNET_PROCESSOR_COUNT", "SB_JOB_THREADS"], "the renderer and caps see the same executable commands");
	assert.deepEqual(names("dotnet test Api.sln"), ["DOTNET_PROCESSOR_COUNT", "SB_JOB_THREADS"]);
	assert.deepEqual(names("npx playwright test"), ["SB_JOB_THREADS"], "Playwright reads no variable; its project config may read SB_JOB_THREADS");
	assert.deepEqual(names("npx tsc --noEmit -p packages/x"), [], "one thread");
	assert.deepEqual(names("npx tsc --noEmit && npx vitest run"), ["VITEST_MAX_WORKERS", "VITEST_MAX_THREADS", "VITEST_MAX_FORKS", "SB_JOB_THREADS", "VITEST_MIN_THREADS", "VITEST_MIN_FORKS"], "every segment counts, not only the first heavy one");
	assert.deepEqual(names("bun run test:e2e"), [...CAP_VARS], "a runner behind a script is unseen");
	assert.deepEqual(names("scripts/agent/gate.sh unit"), [...CAP_VARS], "so is a program sb does not know");
	for (const list of Object.values(RUNNER_VARS)) for (const name of list) assert.ok(CAP_VARS.includes(name), name);
});

test("an assignment in the command itself is the agent's choice: kept and not exported", () => {
	for (const command of ["VITEST_MAX_WORKERS=8 npx vitest run", "env VITEST_MAX_WORKERS=8 vitest run", "export VITEST_MAX_WORKERS=8; vitest run"]) {
		const caps = capsOf(command, { level: "red", threads: 4, env: { VITEST_MAX_WORKERS: "2" } })!;
		assert.deepEqual(caps.kept, [["VITEST_MAX_WORKERS", "8"]], command);
		assert.deepEqual(caps.set.map(([name]) => name), ["VITEST_MAX_THREADS", "VITEST_MAX_FORKS", "SB_JOB_THREADS", "VITEST_MIN_THREADS", "VITEST_MIN_FORKS"], command);
	}
});

test("the result line says the level and the worker count and names what was set; nothing set, no line", () => {
	const one = capsOf("pytest -n auto", { level: "red", threads: 4, env: { SB_JOB_THREADS: "1" } })!;
	assert.equal(capLine(one), "sb: red, so this run gets 1 worker (PYTEST_XDIST_AUTO_NUM_WORKERS=1).");
	const four = capsOf("npx vitest run", { level: "green", threads: 4, env: {} })!;
	assert.equal(capLine(four), "sb: green, so this run gets 4 workers (VITEST_MAX_WORKERS=4, VITEST_MAX_THREADS=4, VITEST_MAX_FORKS=4 and 3 more).");
	assert.equal(capLine(capsOf("pytest", { level: "green", threads: 4, env: { PYTEST_XDIST_AUTO_NUM_WORKERS: "4", SB_JOB_THREADS: "3" } })!), undefined);
	assert.equal(capExports(capsOf("make", { level: "red", threads: 4, env: { MAKEFLAGS: "-s" } })!), "export MAKEFLAGS='-s -j1'\nexport CMAKE_BUILD_PARALLEL_LEVEL=1\nexport SB_JOB_THREADS=1");
});

test("each variable is one its runner reads: the installed copies checked for this slice, by version", () => {
	// Checked 2026-12-09 on the boss's Mac. This repository installs none of these runners, so the copies are the ones its projects install, and the docs where none is installed.
	const readBy: Record<string, string> = {
		SB_JOB_THREADS: "sb's own: a project's config reads it (Playwright's workers, a script's pool)",
		VITEST_MAX_WORKERS: "vitest 4.0.18, 4.1.10 and 5.1.0 dist: `resolved.maxWorkers = Number.parseInt(process.env.VITEST_MAX_WORKERS)`",
		VITEST_MAX_THREADS: "vitest 2.1.9 and 3.2.4 dist: poolOptions.threads.maxThreads",
		VITEST_MAX_FORKS: "vitest 2.1.9 and 3.2.4 dist: poolOptions.forks.maxForks; alone it crashes them (tinypool's RangeError: minForks defaults to cores - 1), so a minimum of 1 goes with it",
		VITEST_MIN_THREADS: "vitest 2.1.9 and 3.2.4 dist: poolOptions.threads.minThreads; 1 passes on 2.1.9, 3.2.4, 4.0.8 and 5.1.0 (review RV-F001)",
		VITEST_MIN_FORKS: "vitest 2.1.9 and 3.2.4 dist: poolOptions.forks.minForks; 1 passes on 2.1.9, 3.2.4, 4.0.8 and 5.1.0 (review RV-F001)",
		PYTEST_XDIST_AUTO_NUM_WORKERS: "pytest-xdist: the count of -n auto and -n logical (none installed here; its docs)",
		DOTNET_PROCESSOR_COUNT: ".NET 6 and later, 8.0.31 here: Environment.ProcessorCount, which MSBuild's nodes and xUnit's parallelism follow",
		GOMAXPROCS: "go 1.25.1: `go help build` -p and `go help testflag` -parallel default to GOMAXPROCS (so GOFLAGS=-p is not needed)",
		CARGO_BUILD_JOBS: "cargo 1.87.0: build.jobs, set by CARGO_BUILD_JOBS",
		RUST_TEST_THREADS: "libtest of rust stable: library/test/src/helpers/concurrency.rs reads RUST_TEST_THREADS",
		NEXTEST_TEST_THREADS: "cargo-nextest: --test-threads, set by NEXTEST_TEST_THREADS (none installed here; its docs)",
		CMAKE_BUILD_PARALLEL_LEVEL: "CMake 3.12 and later: cmake --build's parallel level",
		MAKEFLAGS: "GNU make: -j<n> in MAKEFLAGS",
		RAYON_NUM_THREADS: "rayon: the global pool's size",
		OMP_NUM_THREADS: "OpenMP: the team size",
	};
	assert.deepEqual([...CAP_VARS].sort(), Object.keys(readBy).sort());
	const launch = jobExports(4)!;
	for (const name of CAP_VARS) assert.ok(launch.includes(`export ${name}`), `the launch exports ${name} too, as the fallback`);
	for (const name of ["VITEST_MIN_THREADS", "VITEST_MIN_FORKS"]) assert.ok(launch.includes(`: "\${${name}:=1}"; export ${name}`), `the launch's ${name} is 1, never above its maximum`);
});

// ---- where the caps are applied

/** `level` for the first `flipAfter` reads of the slot count, `later` after them: a level that changes right after the take. */
interface World { base: string; dir: string; t: number; total: number; level: Pressure; later: Pressure; reads: number; flipAfter: number; logs: string[]; table(): ReturnType<typeof openTable> }
function world(total = 1): World {
	const base = mkdtempSync(join(ROOT, "hc-"));
	cleanup.push(() => rmSync(base, { recursive: true, force: true }));
	const w: World = {
		base, dir: join(base, "locks", "heavy"), t: Date.parse("2026-12-09T08:00:00Z"), total, level: "red", later: "green", reads: 0, flipAfter: Infinity, logs: [],
		table: () => openTable({ dir: w.dir, now: () => w.t, slots: () => { const level = w.reads++ < w.flipAfter ? w.level : w.later; return { total: w.total, inForce: slotsInForce(w.total, level), level }; }, log: (event, facts) => w.logs.push(`${event} ${JSON.stringify(facts)}`) }),
	};
	return w;
}
type Fired = { content?: { type: string; text?: string }[] };
function fakePi() {
	const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
	return {
		on(event: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
		getSessionName: () => "web-test",
		async fire(event: string, payload: Record<string, unknown>, ctx: unknown): Promise<Fired | undefined> {
			let out: Fired | undefined;
			for (const h of handlers.get(event) ?? []) out = ((await h({ type: event, ...payload }, ctx)) as Fired | undefined) ?? out;
			return out;
		},
	};
}
const ctx = { cwd: "/work/web", sessionManager: { getSessionId: () => "sess-1" } };
function guard(w: World, o: { env?: NodeJS.ProcessEnv; boss?: boolean; tower?: boolean } = {}) {
	const pi = fakePi();
	heavyGuard(pi as never, { env: o.env ?? {}, stateDir: w.base, table: w.table(), config: () => ({ slots: w.total, rules: {} }), bossTurn: () => Boolean(o.boss), tower: () => Boolean(o.tower), now: () => w.t, sleep: fast, node: "/node", cli: "/cli.mjs", threads: () => 4, log: (event, facts) => w.logs.push(`${event} ${JSON.stringify(facts)}`) });
	return pi;
}
const call = (pi: ReturnType<typeof fakePi>, id: string, input: { command: string }) => pi.fire("tool_call", { toolName: "bash", toolCallId: id, input }, ctx);
const result = (pi: ReturnType<typeof fakePi>, id: string, input: { command: string }) => pi.fire("tool_result", { toolName: "bash", toolCallId: id, input, content: [{ type: "text", text: "ok" }], isError: false }, ctx);

test("a heavy bash call gets the caps of the level it took its slot at, in its prefix, and its result begins with what was set; a call sharing that slot keeps that level", async () => {
	const w = world(1), pi = guard(w, { env: { SB_JOB_THREADS: "4" } });
	const a = { command: "npx vitest run" };
	await call(pi, "a", a);
	assert.equal(noId(a.command), "export SB_HEAVY_HELD=1\nexport VITEST_MAX_WORKERS=1\nexport VITEST_MAX_THREADS=1\nexport VITEST_MAX_FORKS=1\nexport SB_JOB_THREADS=1\nexport VITEST_MIN_THREADS=1\nexport VITEST_MIN_FORKS=1\nnpx vitest run");
	w.level = "green";
	const b = { command: "pytest -n auto" };
	await call(pi, "b", b);
	assert.equal(noId(b.command), "export SB_HEAVY_HELD=1\nexport PYTEST_XDIST_AUTO_NUM_WORKERS=1\nexport SB_JOB_THREADS=1\npytest -n auto", "the batch's slot was taken at red");
	assert.equal((await result(pi, "a", a))?.content?.[0]?.text, "sb: red, so this run gets 1 worker (VITEST_MAX_WORKERS=1, VITEST_MAX_THREADS=1, VITEST_MAX_FORKS=1 and 3 more).\nok");
	await result(pi, "b", b);
	const c = { command: "npx tsc --noEmit" };
	await call(pi, "c", c);
	assert.equal(noId(c.command), "export SB_HEAVY_HELD=1\nnpx tsc --noEmit", "a new slot at green, and tsc gets nothing");
	assert.equal(await result(pi, "c", c), undefined, "nothing set, no line");
});

test("an assignment in the command is kept and logged heavy-cap-kept; boss and tower calls get no caps", async () => {
	const w = world(3), pi = guard(w);
	const inline = { command: "VITEST_MAX_WORKERS=8 npx vitest run" };
	await call(pi, "i", inline);
	assert.equal(noId(inline.command), "export SB_HEAVY_HELD=1\nexport VITEST_MAX_THREADS=1\nexport VITEST_MAX_FORKS=1\nexport SB_JOB_THREADS=1\nexport VITEST_MIN_THREADS=1\nexport VITEST_MIN_FORKS=1\nVITEST_MAX_WORKERS=8 npx vitest run");
	assert.ok(w.logs.some((l) => l.startsWith("heavy-cap-kept ") && l.includes('"var":"VITEST_MAX_WORKERS"') && l.includes('"value":"8"')), w.logs.join("\n"));
	await result(pi, "i", inline);
	for (const who of [{ boss: true }, { tower: true }]) {
		const input = { command: "npx vitest run" }, own = guard(w, who);
		await call(own, "x", input);
		assert.match(input.command, /^export SB_HEAVY_HELD=\d SB_HEAVY_ID=[0-9a-f]{16}\nnpx vitest run$/, JSON.stringify(who));
		assert.equal(await result(own, "x", input), undefined);
	}
});

test("heavy run sets the caps in its program's environment at the level it took the slot at and prints the line first; a bypass run gets none", async () => {
	const w = world(1), out: string[] = [], seen = join(w.base, "seen");
	const io = { stateDir: w.base, env: { PATH: process.env.PATH, VITEST_MAX_WORKERS: "8" }, out: (t: string) => out.push(t), err: (t: string) => out.push(t), table: w.table(), now: () => w.t, sleep: fast, cwd: w.base, signals: () => {}, threads: () => 4, log: (event: string, facts: Record<string, unknown>) => w.logs.push(`${event} ${JSON.stringify(facts)}`) };
	const program = ["sh", "-c", `echo "$VITEST_MAX_WORKERS $SB_JOB_THREADS $GOMAXPROCS" > '${seen}'`];
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--", ...program], io), 0);
	assert.equal(readFileSync(seen, "utf8"), "1 1 1\n", "a program sb does not know gets every variable, 8 lowered to 1");
	assert.equal(out.join(""), "sb: red, so this run gets 1 worker (SB_JOB_THREADS=1, VITEST_MAX_WORKERS=1, VITEST_MAX_THREADS=1 and 13 more).\n");
	out.length = 0;
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--bypass", "boss", "--", ...program], io), 0);
	assert.equal(readFileSync(seen, "utf8"), "8  \n", "the boss's own run is left as it is");
	assert.deepEqual(out, []);
	out.length = 0;
	const inline = ["sh", "-c", `GOMAXPROCS=6 sh -c 'echo "$GOMAXPROCS $SB_JOB_THREADS"' > '${seen}'`];
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--", ...inline], io), 0);
	assert.equal(readFileSync(seen, "utf8"), "6 1\n");
	assert.ok(w.logs.some((l) => l.startsWith("heavy-cap-kept ") && l.includes('"var":"GOMAXPROCS"')), w.logs.join("\n"));
});

test("the caps are those of the level the take itself read, which the held slot carries, not of a later read (review RV-F002)", async () => {
	const w = world(1), held = w.table().ticket({ session: "s", name: "n", label: "web vitest", class: "test", tier: "normal", head: "vitest run" }).try().held!;
	assert.equal(held.level, "red", "the held slot carries the level its take read");
	held.release();
	const boss = w.table().ticket({ session: "s", name: "n", label: "l", class: "test", tier: "normal", head: "h", bypass: "boss" }).try().held!;
	assert.equal(boss.level, undefined, "a bypass reads no level");
	boss.release();
	w.reads = 0;
	w.flipAfter = 1; // the take's own look reads red; any read after it reads green
	const pi = guard(w), input = { command: "pytest -n auto" };
	await call(pi, "f", input);
	assert.equal(noId(input.command), "export SB_HEAVY_HELD=1\nexport PYTEST_XDIST_AUTO_NUM_WORKERS=1\nexport SB_JOB_THREADS=1\npytest -n auto");
	assert.ok(w.logs.some((l) => l.startsWith("heavy-taken ") && l.includes('"level":"red"')), "the logged level is the cap's");
	await result(pi, "f", input);
	w.reads = 0;
	w.flipAfter = 2; // heavy run reads the count once before its take
	const out: string[] = [], seen = join(w.base, "seen");
	const io = { stateDir: w.base, env: { PATH: process.env.PATH }, out: (t: string) => out.push(t), err: (t: string) => out.push(t), table: w.table(), now: () => w.t, sleep: fast, cwd: w.base, signals: () => {}, threads: () => 4 };
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--", "sh", "-c", `pytest --version >/dev/null 2>&1; echo "$PYTEST_XDIST_AUTO_NUM_WORKERS" > '${seen}'`], io), 0);
	assert.equal(readFileSync(seen, "utf8"), "1\n");
});

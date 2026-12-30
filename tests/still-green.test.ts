import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { CAP_VARS } from "../src/heavycaps.ts";
import { alwaysRuns, INHERITED } from "./isolation.ts";

// Every test run of this repository goes through `still-green` (still-green.json), which keeps a record of it and does not run again what already passed on the same files. A red shown as green would come from here: from a run in CI that
// did not run, or from a test that reads something the comparison does not see. These tests hold both.

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const config = () => JSON.parse(read("still-green.json")) as { git: string; inputs: string[]; outputs: string[]; ignoreEnv: string[]; noReuse: string[]; facts: string[][]; tiers: { large: { files: string[] } }; budget: string };
const workflows = readdirSync(join(root, ".github/workflows")).map((name) => `.github/workflows/${name}`);

/** The commands of a text that start node's test runner. */
const testRuns = (text: string) => text.split(/\n|&&|\|\||;/).map((command) => command.replace(/^\s*(?:- )?(?:run: )?/, "").trim()).filter((command) => !command.startsWith("#") && /\snode\s.*--test\b|^node\s.*--test\b/.test(command));

test("every test run of the scripts and the workflows goes through still-green, and CI never answers from a record", () => {
	const scripts = Object.values((JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts).flatMap(testRuns);
	assert.equal(scripts.length, 2);
	for (const command of scripts) assert.match(command, /^still-green node /);
	const inCi = workflows.flatMap((file) => testRuns(read(file)));
	assert.ok(inCi.length >= 6, "the reader found the runs of test, windows and lan");
	// On Windows by its file: npx is a .cmd there, and cmd reads the `|` of a name pattern.
	for (const command of inCi) assert.match(command, /^(npx still-green|node node_modules\/still-green\/dist\/cli\.js) --fresh "[^"]+" node /);
	for (const file of workflows) assert.doesNotMatch(read(file), /actions\/cache|STILL_GREEN=|--tier/, `${file}: no records of another run, and the whole suite`);
});

test("a shard hands in its records, and the job that sums them up cannot turn the run red", () => {
	const [, shards = "", report = ""] = /\n {2}test:\n([^]*)\n {2}report:\n([^]*)$/.exec(read(".github/workflows/test.yml")) ?? [];
	assert.match(shards, /STILL_GREEN_DIR:/);
	assert.match(shards, /if: \$\{\{ !cancelled\(\) \}\}\n\s+continue-on-error: true\n\s+uses: actions\/upload-artifact@/);
	assert.match(report, /^ {4}needs: test$/m);
	assert.match(report, /^ {4}continue-on-error: true$/m);
	assert.match(report, /still-green report /);
	assert.equal(config().budget, "10m");
});

/** `npm run test:one -- <args>` as an agent types it, on its own store, with no trace of the run this test is in. */
function one(store: string, ...args: string[]) {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(STILL_GREEN|NODE_TEST_CONTEXT|SB_TEST_|npm_)/.test(name)));
	const ran = spawnSync("npm", ["run", "--silent", "test:one", "--", ...args], { cwd: root, encoding: "utf8", env: { ...env, STILL_GREEN_DIR: store } });
	const records = existsSync(store) ? readdirSync(store, { recursive: true, encoding: "utf8" }).filter((name) => /runs.*\.json$/.test(name)) : [];
	return { code: ran.status, out: ran.stdout, err: ran.stderr, verdicts: records.map((name) => (JSON.parse(readFileSync(join(store, name), "utf8")) as { verdict: string }).verdict).sort() };
}

test("test:one takes node's options and files as before, and its exit code is the tests' own", () => {
	const dir = mkdtempSync(join(tmpdir(), "still-green-")), store = join(dir, "store"), file = join(dir, "two.test.ts");
	writeFileSync(file, `import { test } from "node:test";\ntest("good", () => {});\ntest("bad", () => { throw new Error("no"); });\nsetInterval(() => {}, 1000);\n`);
	const red = one(store, "--test-force-exit", file);
	assert.deepEqual([red.code, red.verdicts], [1, ["red"]], red.err);
	assert.match(red.out, /✔ good[^]*✖ bad/);
	const green = one(store, "--test-force-exit", "--test-name-pattern=good", file);
	assert.deepEqual([green.code, green.verdicts], [0, ["green", "red"]], green.err);
	assert.equal(one(store, "--test-force-exit", "--test-name-pattern=nothing", file).code, 126, "a name that matches no test is no pass");
});

const testFiles = readdirSync(join(root, "tests"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".test.ts")).map((name) => join("tests", name).split(sep).join("/"));

test("every test file lies where npm test and CI look for it", () => {
	const [all = ""] = testRuns((JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts.test!), shards = testRuns(read(".github/workflows/test.yml")).join("\n");
	for (const command of [all, shards]) assert.match(command, /\stests\/\*\.test\.ts\b/);
	assert.deepEqual(testFiles.filter((file) => !/^tests\/[^/]+$/.test(file)), [], "a test in a folder below tests/ runs in no gate: move it up");
});

/** A file and everything of tests/, scripts/ and site/ it loads: a helper that looks outside speaks for each test that uses it. src/ is held by its own tests, which hand it the folders it reads. */
function loads(file: string, seen = new Set<string>()): Set<string> {
	if (seen.has(file)) return seen;
	seen.add(file);
	for (const [, path = ""] of read(file).matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+\.m?[jt]s)["']/g)) {
		const next = relative(root, resolve(root, dirname(file), path)).split(sep).join("/");
		if (/^(tests|scripts|site)\//.test(next) && existsSync(join(root, next))) loads(next, seen);
	}
	return seen;
}

/** They only speak of those ways out: the isolation, its test, and this file. */
const speaksOf = new Set(["tests/isolation.ts", "tests/test-isolation.test.ts", "tests/still-green.test.ts"]);

/** What in a test's source leads out of the checkout and its temp root (isolation.ts takes away the account's home, so a path has to be asked for). */
function leadsOut(file: string, text: string): string | undefined {
	const named = /\bSB_TEST_REAL_(?!SERVER)\w+|\bgoEnv\b|\bSTRAW_RELAY_DIR\b|\bresolvePi\(process\.env\b|\bprocess\.env\.PATH\b[^;\n]*\.split\(/.exec(text)?.[0];
	if (named) return named;
	for (const line of text.split("\n")) {
		if (!/\bimport\.meta\.(dirname|url)\b/.test(line)) continue;
		for (const [, path = ""] of line.matchAll(/["'`]((?:\.\.\/)+[^"'`]*)["'`]/g)) if (relative(root, resolve(root, dirname(file), path)).startsWith("..")) return path;
	}
	return undefined;
}

test("a test that looks outside the checkout is never answered from a record", () => {
	assert.equal(leadsOut("tests/x.test.ts", `const dir = resolve(import.meta.dirname, "../../other/checkout");`), "../../other/checkout");
	assert.equal(leadsOut("tests/link/x.ts", `const dir = resolve(import.meta.dirname, "../../src");`), undefined);
	const hits = testFiles.flatMap((file) => [...loads(file)].filter((path) => !speaksOf.has(path)).flatMap((path) => { const how = leadsOut(path, read(path)); return how ? [{ file, how: `${path}: ${how}` }] : []; }));
	assert.ok(hits.length >= 5, "the reader finds the live relay, the ledger beside the worktree, and the pi on the PATH");
	assert.deepEqual(hits.filter(({ file }) => !alwaysRuns(join(root, file))), [], "name the file in noReuse of still-green.json, or make it a *.large.test.ts");
	// The one variable that may name another checkout for a small test: a run that has it is never reused.
	const check = config().facts.find((fact) => fact.join(" ").includes("SB_LEDGER"))!;
	assert.deepEqual(["", "/elsewhere"].map((SB_LEDGER) => spawnSync(check[0]!, check.slice(1), { env: { ...process.env, SB_LEDGER } }).status), [0, 1]);
});

test("a test that asks git about this checkout fails unless it always runs, also through a program it starts", () => {
	const dir = mkdtempSync(join(tmpdir(), "still-green-")), file = join(dir, "asks.test.ts");
	const run = (git: string, name = file) => {
		writeFileSync(name, `import { execFileSync } from "node:child_process";\nimport { test } from "node:test";\ntest("asks", () => void execFileSync("/bin/sh", ["-c", ${JSON.stringify(git)}]));\n`);
		return one(join(dir, "store"), name);
	};
	const asks = run(`git -C '${root}' rev-parse HEAD`);
	assert.equal(asks.code, 1);
	assert.match(asks.err + asks.out, /asked git about .*noReuse/);
	// The same through a session that takes this checkout as its folder: no git runs, but the main checkout's apps.json answers.
	writeFileSync(file, `import { test } from "node:test";\nimport { leadProject } from ${JSON.stringify(join(root, "src/lead.ts"))};\ntest("asks", () => void leadProject(${JSON.stringify(root)}));\n`);
	const reads = one(join(dir, "store"), file);
	assert.equal(reads.code, 1);
	assert.match(reads.err + reads.out, /read this checkout's \.git or \.straw-boss/);
	for (const read of [`fs.existsSync(at)`, `fs.readdirSync(at)`, `fs.promises.stat(at)`, `(await import("node:fs/promises")).readFile(at + "/HEAD", "utf8").catch(() => "")`]) {
		writeFileSync(file, `import * as fs from "node:fs";\nimport { test } from "node:test";\nconst at = ${JSON.stringify(join(root, ".git"))};\ntest("asks", async () => void await ${read});\n`);
		const looked = one(join(dir, "store"), file);
		assert.equal(looked.code, 1, read);
		assert.match(looked.err + looked.out, /read this checkout's \.git/, read);
	}
	const own = run(`git init -q '${dir}/repo' && git -C '${dir}/repo' status`);
	assert.equal(own.code, 0, own.out);
});

test("which files always run comes from still-green.json: those of noReuse and the large tier", () => {
	const at = (name: string) => alwaysRuns(join(root, "tests", name));
	assert.deepEqual(["twin.test.ts", "old-sb.test.ts", "any.large.test.ts", "heavy.test.ts"].map(at), [true, true, true, false]);
	// Large by its place, by what it drives: the real relay, or a package installed from the registry.
	const large = testFiles.filter((file) => [...loads(file)].some((path) => !speaksOf.has(path) && /\bSTRAW_RELAY_DIR\b|\bSB_PACKAGED\b/.test(read(path))));
	assert.equal(large.length, 5);
	for (const file of large) assert.match(file, /\.large\.test\.ts$/);
});

/** The code a test runs, apart from this file, which names what the others must not. */
const sources = () => ["tests", "src", "scripts"].flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).filter((name) => /\.(ts|mts|mjs)$/.test(name)).map((name) => join(dir, name))).filter((file) => file !== join("tests", "still-green.test.ts"));

test("a variable that ignoreEnv leaves out reaches no test: isolation.ts takes or replaces it, or it says how npm was called and nothing reads that", () => {
	assert.equal(process.env.TMPDIR, process.env.SB_TEST_ROOT);
	for (const name of config().ignoreEnv.filter((name) => name !== "TMPDIR" && !INHERITED.test(name))) {
		assert.match(name, /^npm_/);
		assert.deepEqual(sources().filter((file) => read(file).includes(name)), [], name);
	}
});

test("a mark of the session that still-green does not compare is taken from the tests, so a pass in one session holds in another", async () => {
	const { environment } = await import(join(root, "node_modules/still-green/dist/env.js")) as { environment(env: Record<string, string>): unknown[] };
	const passes = (name: string) => environment({ [name]: "x" }).length === 0;
	assert.deepEqual(["SB_TIER", "SB_RELEASE"].map(passes), [true, false]);
	// PATH: `facts` ask the programs for their versions. The worker caps: CI has none and the Mac's heavy queue sets them, so the suite holds with and without. STRAW_BOSS_OWNER: isolation.ts says why it stays. LINES, PWD: names in the code only.
	const known = new Set(["PATH", "STRAW_BOSS_OWNER", "LINES", "PWD", ...CAP_VARS]);
	const names = new Set(sources().flatMap((file) => read(file).match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []));
	assert.deepEqual([...names].filter((name) => passes(name) && !INHERITED.test(name) && !known.has(name)), [], "add it to INHERITED in tests/isolation.ts");
});

test("what git ignores is compared, or no test reads it", () => {
	const { git, inputs, outputs } = config();
	assert.equal(git, "tree");
	// `dist` as a whole: whether a built server is in it decides which program a session starts and which command a prompt quotes (src/server/version.ts), so its absence has to count too.
	assert.deepEqual(inputs, ["dist", "gui/paraglide"]);
	// What inlang writes beside its settings.json, which git has. A line here says that no test reads the path, and a wrong one shows a red as green: prove it, or leave the path out, and such a checkout just runs its tests.
	for (const output of outputs) {
		assert.match(output, /^gui\/project\.inlang\/\.?\w+(\.md|\.json)?$/, "a test that walks gui/ takes .ts and .css files only");
		assert.deepEqual(sources().filter((file) => read(file).includes(output)), [], output);
	}
});

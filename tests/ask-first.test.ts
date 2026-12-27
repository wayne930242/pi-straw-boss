import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { allPassed, passed, questions } from "../src/heavy/passed.ts";
import { heavyGuard } from "../src/heavyguard.ts";
import { openTable } from "../src/heavyslots.ts";
import { lineOf } from "../src/lines.ts";
import { runHeavy } from "../src/server/heavycli.ts";
import { runTurn } from "../src/server/turncli.ts";
import { sleep, until } from "./server-world.ts";

// A test run that still-green would not run again takes no heavy slot and no place in a line (src/heavy/passed.ts). The still-green here is a stand-in: it says what it was asked and, asked for a run, counts it. npm is the real one, but
// for the cases that must start nothing: there every program that could run a test only writes down that it was started.

const SKIP = process.platform === "win32" ? "npm is a .cmd there, which sb does not start" : false;
const LINE = `still-green: not run: passed 14 min ago on the same inputs (run 7f3a9c11, 3 files, 41 tests, 12 s). Again: --fresh "<why>"`;
const GREEN = `#!${process.execPath}
const fs = require("node:fs"), dir = process.env.WORLD, asked = process.env.STILL_GREEN === "reuse-only";
fs.appendFileSync(dir + "/calls", JSON.stringify({ asked, argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + "\\n");
if (fs.existsSync(dir + "/slow") && asked) setInterval(() => {}, 1000);
else if (fs.existsSync(dir + "/green")) { console.error(${JSON.stringify(LINE)}); process.exitCode = 0; }
else process.exitCode = asked ? 75 : 3;
`;
const SCRIPTS = {
	"test:one": "still-green node --import ./tests/setup.ts --test", "test:files": "SUITE='a b' still-green node --test tests/*.test.ts", unit: "still-green vitest run", "test:both": "still-green node --test", "posttest:both": "node after.mjs",
	pretest: "npm run build", test: "still-green node --test", "test:chain": "still-green node --test && node more.mjs", "test:pipe": "still-green node --test | tee log", "test:plain": "node --test", "test:off": "STILL_GREEN=off still-green node --test",
	"test:env": "env A=1 still-green node --test", "test:sub": "still-green node --test $(ls)", "test:var": "still-green $TESTS", "test:cd": "cd sub && still-green node --test", "test:echo": "echo still-green", "test:back": "still-green node --test &",
};

function world(t: TestContext, version = "0.2.0") {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "ask-")), app = join(base, "app"), state = join(base, "state");
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const write = (name: string, text: string) => { mkdirSync(dirname(join(base, name)), { recursive: true }); writeFileSync(join(base, name), text); if (text.startsWith("#!")) chmodSync(join(base, name), 0o755); };
	const install = (at: string, v: string) => {
		write(`${at}/node_modules/still-green/package.json`, JSON.stringify({ name: "still-green", version: v }));
		write(`${at}/node_modules/still-green/dist/cli.js`, GREEN);
		mkdirSync(join(base, at, "node_modules/.bin"), { recursive: true });
		symlinkSync("../still-green/dist/cli.js", join(base, at, "node_modules/.bin/still-green"));
	};
	mkdirSync(state);
	write("app/package.json", JSON.stringify({ name: "app", version: "1.0.0", scripts: SCRIPTS }));
	mkdirSync(join(app, "sub"));
	install("app", version);
	for (const name of ["npm", "pnpm", "npx", "still-green", "node", "timeout", "tee"]) write(`shims/${name}`, `#!/bin/sh\necho "${name} $*" >> "$WORLD/started"\n`);
	// None of the run this test is in.
	const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(STILL_GREEN|NODE_TEST_CONTEXT|npm_|SB_(HEAVY|TURN|TIER|TODO)|PI_)/.test(name))), WORLD: base, HOME: base };
	const shims = { ...env, PATH: [join(base, "shims"), "/usr/bin", "/bin"].join(delimiter) };
	const table = () => openTable({ dir: join(base, "heavy"), slots: () => ({ total: 1, inForce: 1, level: "green", rowAt: Date.now() }) });
	const said: string[] = [], took: string[] = [];
	return {
		base, app, env, shims, write, install, table, said, took,
		green: () => write("green", ""),
		calls: () => (existsSync(join(base, "calls")) ? readFileSync(join(base, "calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { asked: boolean; argv: string[]; cwd: string; env: NodeJS.ProcessEnv }) : []),
		started: () => (existsSync(join(base, "started")) ? readFileSync(join(base, "started"), "utf8").trim().split("\n") : []),
		/** What the wrappers of the command line get. `terminal` is false: a person may run this test on one. */
		io: { stateDir: state, env, cwd: app, out: (x: string) => void said.push(x), err: (x: string) => void said.push(x), table: table(), sleep: (ms: number) => sleep(Math.min(ms, 20)), threads: () => 0, signals: () => {}, terminal: false, askMs: 60_000 },
		line: () => lineOf(state, "mac", env),
		/** Another's hold on the only slot. */
		busy: () => table().ticket({ session: "other", name: "other", label: "web", class: "test", tier: "normal", head: "vitest" }).try().held!,
	};
}
const sh = (command: string) => ["bash", "-c", command];
const RUN = "npm run test:one -- tests/a.test.ts";

test("a command that is not surely a still-green is never started for the question", { skip: SKIP }, async (t) => {
	const w = world(t);
	w.green();
	const unsure = [
		// More than one simple command.
		`${RUN} && echo done`, `${RUN}; echo done`, `${RUN} | tail -5`, `${RUN} || true`, `${RUN} &`, `(${RUN})`, `{ ${RUN}; }`, `! ${RUN}`, `time ${RUN}`, `${RUN}\n${RUN}`, `${RUN} > log`, `${RUN} 2>&1`, `if true; then ${RUN}; fi`,
		`cd sub; ${RUN}`, `cd sub || ${RUN}`, `cd nowhere || ${RUN}`, `cd sub && cd .. && ${RUN}`, `cd - && ${RUN}`, `cd $DIR && ${RUN}`, `mkdir x && ${RUN}`, `${RUN} "`, `${RUN}\n)`,
		// Words only the shell knows.
		`${RUN} $(ls)`, `${RUN} \`ls\``, `${RUN} $FILES`, `${RUN} "$FILES"`, "$NPM run test:one", "npm run {test:one,test:plain}", `A=$(ls) ${RUN}`,
		// Something around or before it.
		`timeout 60 ${RUN}`, `env A=1 ${RUN}`, `exec ${RUN}`, `eval "${RUN}"`, `sh -c '${RUN}'`, `PATH=/x ${RUN}`, `STILL_GREEN=off ${RUN}`, `npm_config_workspaces=true ${RUN}`, `export A=1`,
		// npm told to look elsewhere, or a script that is more or less than one still-green.
		"npm --prefix ../other run test:one", "npm run test:one --workspaces", "npm run -w web test:one", "npm test", "npm run test:both", "npm run missing", "npm run constructor", "npm run", "npm install", "npm exec still-green node --test", "yarn test:one", "bun run test:one", "pnpm unit", "pnpm --filter web test:one", "pnpm exec still-green node --test",
		...["chain", "pipe", "plain", "off", "env", "sub", "var", "cd", "echo", "back"].map((name) => `npm run test:${name}`),
		"npx vitest run", "npx --yes still-green node --test", "npx still-green@0.1.0 node --test", "node --test", "vitest run", "echo still-green", "node node_modules/still-green/dist/cli.js node --test",
	];
	for (const command of unsure) assert.equal(await passed(sh(command), { cwd: w.app, env: w.shims }), undefined, command);
	for (const program of [["npm", "test"], ["sh", "-lc", RUN], ["zsh", "-c", RUN], ["bash", "-c", RUN, "x"], ["timeout", "60", "npm", "run", "test:one"], []]) assert.equal(await passed(program, { cwd: w.app, env: w.shims }), undefined, program.join(" "));
	// An environment that bends the command or answers for still-green, a folder of no package, and a package with no still-green, or one that does not know the switch and would run.
	for (const more of [{ STILL_GREEN: "off" }, { STILL_GREEN: "reuse-only" }, { STILL_GREEN_RUN: "outer" }, { BASH_ENV: "/x" }, { CDPATH: "/x" }, { "BASH_FUNC_npm%%": "() { node --test; }" }, { npm_config_workspaces: "true" }]) assert.equal(await passed(sh(RUN), { cwd: w.app, env: { ...w.shims, ...more } }), undefined, JSON.stringify(more));
	assert.equal(await passed(sh(RUN), { cwd: w.base, env: w.shims }), undefined);
	w.write("bare/package.json", JSON.stringify({ scripts: SCRIPTS }));
	assert.equal(await passed(sh(RUN), { cwd: join(w.base, "bare"), env: w.shims }), undefined);
	for (const [i, version] of ["0.1.0", "0.1.12", "0.2.0-beta.1", "0.0.3", "next"].entries()) {
		w.write(`old${i}/package.json`, JSON.stringify({ scripts: SCRIPTS }));
		w.install(`old${i}`, version);
		for (const command of [RUN, "npx still-green node --test", "./node_modules/.bin/still-green node --test"]) assert.equal(await passed(sh(command), { cwd: join(w.base, `old${i}`), env: w.shims }), undefined, `${version}: ${command}`);
	}
	// The one on the PATH is of no known version, and a relative folder there may hold another.
	assert.equal(await passed(sh("still-green node --test"), { cwd: w.app, env: w.shims }), undefined);
	assert.equal(await passed(sh("still-green node --test"), { cwd: w.app, env: { ...w.shims, PATH: ["bin", join(w.app, "node_modules/.bin"), "/usr/bin", "/bin"].join(delimiter) } }), undefined);
	assert.equal(await passed(sh(RUN), { cwd: w.app, env: w.shims, terminal: true }), undefined, "a pass seen on a terminal is not asked for through a pipe");
	assert.deepEqual([w.started(), w.calls()], [[], []]);
	// The shims do tell: this one is asked.
	await passed(sh(RUN), { cwd: w.app, env: w.shims, ms: 60_000 });
	assert.deepEqual(w.started(), ["npm run test:one -- tests/a.test.ts"]);
});

test("a still-green, and a script that is nothing else, is asked in the run's own folder and environment, and answers with its line", { skip: SKIP }, async (t) => {
	const w = world(t);
	w.write("app/sub/x.txt", "");
	w.write("app/deep/package.json", JSON.stringify({ scripts: { "test:deep": "still-green node --test" } })); // its still-green is the one above it
	const asked = async (program: string[], cwd = w.app, env = w.env) => { const answer = await passed(program, { cwd, env, ms: 60_000 }); return [answer, w.calls().at(-1)!] as const; };
	assert.equal((await asked(sh(RUN)))[0], undefined, "75: nothing to reuse");
	w.green();
	const bin = join(w.app, "node_modules/.bin");
	for (const [program, argv, cwd = w.app, from = w.app, env = w.env] of [
		[sh(RUN), ["node", "--import", "./tests/setup.ts", "--test", "tests/a.test.ts"]],
		[sh("npm run --silent test:one -- --test-name-pattern='a b' x"), ["node", "--import", "./tests/setup.ts", "--test", "--test-name-pattern=a b", "x"]],
		[["npm", "run", "test:one", "--", "$x;y"], ["node", "--import", "./tests/setup.ts", "--test", "$x;y"]],
		[sh("cd ~/app && MODE='x y' npm run unit"), ["vitest", "run"], w.app, w.base],
		[sh("cd .. && npm run unit # again"), ["vitest", "run"], w.app, join(w.app, "sub")],
		[sh("npm run test:deep"), ["node", "--test"], join(w.app, "deep"), join(w.app, "deep")],
		[sh("npm run test:files"), ["node", "--test", "tests/*.test.ts"]],
		[sh("npx still-green node --test"), ["node", "--test"]],
		[sh("./node_modules/.bin/still-green node --test"), ["node", "--test"]],
		[sh("still-green node --test"), ["node", "--test"], w.app, w.app, { ...w.env, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) }],
	] as [string[], string[], string?, string?, NodeJS.ProcessEnv?][]) {
		const before = w.calls().length, [answer, call] = await asked(program, from, env);
		assert.equal(answer, LINE, program.join(" "));
		assert.deepEqual([w.calls().length - before, call.asked, call.argv, call.cwd.replace(/^\/private/, "")], [1, true, argv, cwd.replace(/^\/private/, "")], program.join(" "));
	}
	assert.equal(w.calls().some((c) => c.env.MODE === "x y"), true);
	// pnpm would install first, and gives its scripts the variable that keeps it from that. Its links in .bin are scripts beside the package.
	w.write("shims/pnpm", `#!/bin/sh\necho "pnpm $* $pnpm_config_verify_deps_before_run" >> "$WORLD/started"\necho '${LINE}' >&2\n`);
	rmSync(join(bin, "still-green"));
	w.write("app/node_modules/.bin/still-green", "#!/bin/sh\n");
	for (const command of ["pnpm run test:one x", "pnpm test:one x"]) assert.equal(await passed(sh(command), { cwd: w.app, env: w.shims, ms: 60_000 }), LINE);
	assert.deepEqual(w.started(), ["pnpm run test:one x false", "pnpm test:one x false"]);
});

test("the question and the run of one command have one environment, but for the switch", { skip: SKIP }, async (t) => {
	const w = world(t);
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s", "--", "sh", "-c", RUN], w.io), 3);
	const [question, run] = w.calls(), differ = Object.keys({ ...question!.env, ...run!.env }).filter((name) => question!.env[name] !== run!.env[name]);
	assert.deepEqual([question!.asked, run!.asked, question!.argv, question!.cwd], [true, false, run!.argv, run!.cwd]);
	// still-green leaves out those of sb by their names (`environment` in its src/env.ts).
	assert.deepEqual(differ.sort(), ["SB_HEAVY_HELD", "SB_HEAVY_ID", "STILL_GREEN"]);
});

test("an answer without still-green's line, an error, a slow one and a stop are no answer", { skip: SKIP }, async (t) => {
	const w = world(t);
	w.write("shims/npm", "#!/bin/sh\necho 'up to date' >&2\n");
	assert.equal(await passed(sh(RUN), { cwd: w.app, env: w.shims }), undefined, "0 from something else");
	w.write("shims/npm", `#!/bin/sh\necho '${LINE}' >&2; exit 1\n`);
	assert.equal(await passed(sh(RUN), { cwd: w.app, env: w.shims }), undefined);
	w.write("shims/npm", `#!/bin/sh\necho '${LINE}' >&2; echo $$ > "$WORLD/pid"; exec sleep 60\n`);
	assert.equal(await passed(sh(RUN), { cwd: w.app, env: w.shims, ms: 400 }), undefined);
	const stop = new AbortController(), asked = passed(sh(RUN), { cwd: w.app, env: w.shims, signal: stop.signal, ms: 60_000 });
	stop.abort();
	assert.equal(await asked, undefined);
	if (existsSync(join(w.base, "pid"))) await until(() => { try { return !process.kill(Number(readFileSync(join(w.base, "pid"), "utf8")), 0); } catch { return true; } }, "its end");
});

test("a bash text: each heavy command is asked by itself, in its own words and folder, with quiet programs before it and anything light after it", { skip: SKIP }, (t) => {
	const w = world(t), sub = join(w.app, "sub"), A = "npm run test:one -- tests/a.test.ts", B = "npm run test:one -- tests/b.test.ts";
	for (const [text, ...asks] of [
		[A, A], [`${A} 2>&1 | grep -E '^✖|^ℹ' | head -20`, A], [`${A} |& tail -5`, A], [`${A} > /tmp/x.log 2>&1; rc=$?; grep -E '^✖' /tmp/x.log | cut -c1-170; exit "$rc"`, A],
		[`set -o pipefail; ${A} | awk '{print}'`, A], [`set -euo pipefail\nnice -n 15 ${A} 2>/dev/null`, A], [`MODE='x y' ${A} >"$TMPDIR/log"`, `MODE='x y' ${A}`], [`! time ${A}`, A], [`${A} || true`, A], [`${A}; cp a b; node x.mjs & for f in a; do rm $f; done`, A],
		[`L=/tmp/x-$$; log=$(mktemp -d -t x); echo "$log \${L}" > /dev/null; ${A} > "$log/a" 2>&1`, A], [`ls tests | head -3 && git -C /x status --short; git log --oneline -3; sed -n 1,9p a | sort -u | wc -l; rg -n x <a; ${A}`, A], [`cat a || exit 1; ${A}`, A],
		[`cd sub; ${A}`, [A, sub]], [`cd sub && ${A} | tail -3; cd ..; ${B}`, [A, sub], B], [`${A} > /tmp/a 2>&1; tail -3 /tmp/a; ${B} | tail -3; echo done; ${A}`, A, B, A],
	] as [string, ...(string | [string, string])[]][]) assert.deepEqual(questions(text, w.app, w.env), asks.map((a) => (typeof a === "string" ? { text: a, cwd: w.app } : { text: a[0], cwd: a[1] })), text);
	assert.deepEqual(questions(`make-all x; ${A}`, w.app, w.env), []);
	assert.deepEqual(questions(`${A}; make-all x`, w.app, w.env, { add: ["^make-all"] }), [], "heavy by the rules of config.json, which the guard passes on");
});

test("a bash text with one doubt starts nothing for the question", { skip: SKIP }, async (t) => {
	const w = world(t), A = "npm run test:one -- a", all = (text: string, env: NodeJS.ProcessEnv = w.shims) => allPassed(text, { cwd: w.app, env });
	w.green();
	for (const text of [
		// A heavy command that is no sure one, wherever it stands.
		`${A}; npm run test:plain`, `npm run test:chain | tail; ${A}`, `${A} | tail; npx tsc --noEmit`, `${A} && node --test b`, `timeout 60 ${A} | tail`, `nice -15 ${A}`, `nice -n 5 timeout 60 ${A}`, `${A} $(ls) | tail`, `${A} "$FILES" | tail`, `echo "$(${A})"`, `cat list | ${A}`, `${A} | xargs npm test`,
		`${A} & wait`, `(${A}) | tail`, `{ ${A}; } | tail`, `for i in 1 2; do ${A}; done`, `while ${A}; do :; done`, `if true; then ${A}; fi`, `run() { ${A}; }; run`, `run() { npm test; }; ${A}; run`, `printf 'npm test' > /tmp/x.sh; ${A}; sh /tmp/x.sh`, `printf 'npm test' | sh; ${A}`, `${A} | tail\n)`, `${A}; ${A}; ${A}; ${A}`,
		// Something before it that may change an input, the folder or the environment.
		...["node gen.mjs", "touch a", "rm a", "sed -i '' s/a/b/ a", "sed -ni p a", "sed --in-place s/a/b/ a", "sort -o a a", "sort --output=a a", "rg --pre ./x a", "git checkout b", "git -C ../b switch c", "git diff --output=a", "git log --ext-diff", "echo x > a", "echo x >> tests/a.ts", `echo x > ${join(w.app, "a")}`, "echo x > ../app/a", "ls | tee a", "echo $(rm a)", "cat <(rm a)", "cat <<E\nx\nE", "sleep 1 &", "(cd sub)", "f() { :; }",
			"export A=1", "PATH=/x", "WORLD=/x", "STILL_GREEN=off", "x=$(node y)", "set -a", "set -n", "set -- a", "set -o noexec", "source x", "alias npm=x", "cd", "cd -", "cd $DIR", "cd nowhere", "ls && cd sub", "cd sub | cat", "eval x", "$CMD"].map((before) => `${before}\n${A} | tail`),
		// Its own output, or that of the one before, becomes a file of the checkout.
		`${A} > log`, `${A} 2>> tests/log | tail`, `${A} | tee log; ${A}`, `${A} > log; ${A} | tail`, `${A} <<< x`,
	]) assert.equal(await all(text), false, text);
	assert.equal(await all(`${A} | tail`, { ...w.shims, npm_config_workspaces: "true" }), false);
	assert.deepEqual([w.started(), w.calls()], [[], []]);
	await allPassed(`echo x; ${A} | tail`, { cwd: w.app, env: w.shims, ms: 60_000 });
	assert.deepEqual(w.started(), ["npm run test:one -- a"], "the sure command alone, and not what stands around it");
});

test("a bash call of several needs no slot only when each of them passed", { skip: SKIP }, async (t) => {
	const w = world(t), text = "npm run test:one -- a | tail; npm run test:one -- b | tail";
	w.write("shims/npm", `#!/bin/sh\necho "$*" >> "$WORLD/started"\ncase "$*" in *" b") [ -e "$WORLD/b" ] || exit 75;; esac\necho '${LINE}' >&2\n`);
	const all = () => allPassed(text, { cwd: w.app, env: w.shims, ms: 60_000 });
	assert.equal(await all(), false);
	w.write("b", "");
	assert.equal(await all(), true);
	assert.deepEqual(w.started().sort(), ["run test:one -- a", "run test:one -- a", "run test:one -- b", "run test:one -- b"]);
});

const heavy = ["run", "--class", "test", "--tier", "normal", "--session", "s", "--", "sh", "-c"];
test("heavy run: a pass ends it with 0 and still-green's line once, with every slot taken; anything else waits as before", { skip: SKIP }, async (t) => {
	const w = world(t), other = w.busy();
	w.green();
	assert.equal(await runHeavy([...heavy, RUN], w.io), 0);
	assert.deepEqual(w.said, [`${LINE}\n`]);
	assert.deepEqual(w.calls().map((c) => c.asked), [true]);
	assert.equal(w.table().look().waiters.length, 0);
	rmSync(join(w.base, "green"));
	const run = runHeavy([...heavy, RUN], w.io);
	await until(() => w.said.some((l) => l.includes("waiting for a heavy slot")), "its wait");
	other.release();
	assert.equal(await run, 3, "the run's own code");
	assert.deepEqual(w.calls().map((c) => c.asked), [true, true, false], "asked once, and the run decides again");
	// In a command that holds a slot nothing waits, so nothing is asked.
	assert.equal(await runHeavy([...heavy, RUN], { ...w.io, env: { ...w.env, SB_HEAVY_HELD: "1" } }), 3);
	assert.deepEqual(w.calls().map((c) => c.asked), [true, true, false, false]);
});

test("heavy run and turn run asked to end during the question end, and start nothing", { skip: SKIP }, async (t) => {
	const w = world(t), signals = (leave: (signal: string) => void) => void until(() => w.calls().length > 0, "the question").then(() => leave("SIGTERM"));
	w.write("slow", "");
	assert.equal(await runHeavy([...heavy, RUN], { ...w.io, signals }), 143);
	rmSync(join(w.base, "calls"));
	assert.equal(await runTurn([...turn, "--", ...sh(RUN)], { ...w.io, signals }), 143);
	assert.deepEqual(w.calls().map((c) => c.asked), [true]);
	assert.deepEqual([w.line().look().waiters, w.line().look().holders, w.table().look().holders], [[], [], []]);
});

const turn = ["run", "--line", "mac", "--what", "unit tests", "--est", "1-2m"];
test("turn run: a pass takes no place in a busy line and keeps no time; work for later, or that others count on, enters the line", { skip: SKIP }, async (t) => {
	const w = world(t);
	w.green();
	const first = runTurn([...turn, "--", "sh", "-c", "while [ ! -e ../free ]; do sleep 0.05; done"], w.io);
	await until(() => w.line().look().holders.length > 0, "the turn before");
	w.said.length = 0;
	assert.equal(await runTurn([...turn, "--", ...sh(RUN)], w.io), 0);
	assert.equal(await runTurn([...turn, "--", "npm", "run", "test:one"], w.io), 0);
	assert.deepEqual(w.said.filter((l) => !l.startsWith("{")), [`${LINE}\n`, `${LINE}\n`]);
	assert.deepEqual([w.line().look().waiters, w.line().past(), w.calls().map((c) => c.asked)], [[], [], [true, true]]);
	const later = [["--after", w.line().look().holders[0]!.entry!.id], ["--carries", "ab12cd34"]].map((args) => runTurn([...turn, "--key", args[0]!, ...args, "--", ...sh(RUN)], w.io));
	await until(() => w.line().look().waiters.length === 2, "both in line");
	assert.equal(w.calls().length, 2, "not asked");
	w.write("free", "");
	assert.deepEqual(await Promise.all([first, ...later]), [0, 0, 0]);
	assert.deepEqual(w.calls().map((c) => c.asked), [true, true, false, false], "each decides at its own turn");
	assert.equal(w.line().past().length, 3);
});

test("a bash call: a pass takes no slot and leaves the command as it was written, so its result is still-green's own; else it waits", { skip: SKIP }, async (t) => {
	const w = world(t), handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>(), waits: string[] = [], other = w.busy();
	heavyGuard({ on: (e: string, h: (event: unknown, ctx: unknown) => unknown) => void handlers.set(e, h) } as never, { env: w.env, stateDir: w.base, table: w.table(), config: () => ({ slots: 1, rules: { add: ["^gen-all"] } }), bossTurn: () => false, tower: () => false, threads: () => 0, askMs: 60_000, sleep: (ms) => sleep(Math.min(ms, 20)) });
	const ctx = { cwd: w.app, ui: { setStatus: (_: string, text?: string) => void (text && waits.push(text)) }, sessionManager: { getSessionId: () => "s" } };
	const call = async (id: string, command: string) => { const input = { command }; assert.equal(await handlers.get("tool_call")!({ toolName: "bash", toolCallId: id, input }, ctx), undefined); return input.command; };
	w.green();
	assert.equal(await call("a", RUN), RUN);
	assert.deepEqual([waits, w.calls().map((c) => c.asked)], [[], [true]]);
	assert.equal(await handlers.get("tool_result")!({ toolCallId: "a", content: [] }, ctx), undefined);
	const real = `set -o pipefail; nice -n 15 ${RUN} 2>&1 | grep -E "^✖" | head; rc=$?; exit $rc`;
	assert.equal(await call("r", real), real, "it runs as written, so its output and its exit code stay");
	assert.deepEqual([waits, w.calls().map((c) => c.asked), w.calls()[1]!.argv.at(-1)], [[], [true, true], "tests/a.test.ts"]);
	rmSync(join(w.base, "green"));
	const next = call("b", RUN);
	await until(() => waits.length > 0, "its wait");
	other.release();
	assert.match(await next, /^export SB_HEAVY_HELD=1 SB_HEAVY_ID=[0-9a-f]+\nnpm run test:one -- tests\/a\.test\.ts$/);
	await handlers.get("agent_end")!({}, ctx);
	w.green();
	assert.match(await call("c", `${RUN} | tail; gen-all`), /^export SB_HEAVY_HELD=1 /, "heavy by config.json, and no still-green");
	await handlers.get("agent_end")!({}, ctx);
	assert.deepEqual(w.table().look().holders, []);
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { shellCalls } from "../src/heavy/commands.ts";
import { heavyOf, heavySlots } from "../src/heavy.ts";
import { jobThreads } from "../src/host/jobenv.ts";

// Heavy commands (docs/specs/2026-12-05-load-gate.md §4.1): `heavyOf` reads a shell command, segment by segment, with the usual prefixes unwrapped, and says whether it runs a test runner, a build, or a
// browser automation run. The table is generic: the apps here are `api` and `web`.

const classOf = (command: string, rules?: Parameters<typeof heavyOf>[1]) => heavyOf(command, rules)?.class;

test("the table: test runners, builds and browser runs, with their subcommands", () => {
	const table: [string, "test" | "build" | "browser"][] = [
		["vitest run", "test"], ["jest", "test"], ["mocha test/", "test"], ["pytest -q", "test"], ["playwright test e2e", "test"], ["go test ./...", "test"], ["cargo test", "test"], ["dotnet test api.sln", "test"],
		["mvn verify", "test"], ["mvn -q clean test", "test"], ["gradle check", "test"], ["./gradlew test", "test"], ["node --test tests/", "test"],
		["npm test", "test"], ["npm run test:one -- tests/x.test.ts", "test"], ["pnpm test", "test"], ["pnpm run test:unit", "test"], ["yarn test", "test"], ["yarn run test", "test"], ["bun test", "test"], ["bun run test:e2e", "test"],
		["tsc -p web", "build"], ["vue-tsc --noEmit", "build"], ["dotnet build api.sln", "build"], ["dotnet publish -c Release", "build"], ["cargo build --release", "build"], ["go build ./...", "build"], ["mvn package", "build"],
		["gradle build", "build"], ["make", "build"], ["make -j4 all", "build"], ["docker build -t api .", "build"], ["docker compose build web", "build"], ["next build", "build"], ["vite build", "build"],
		["npm run build", "build"], ["npm run build:web", "build"], ["pnpm run check", "build"], ["npm run typecheck", "build"], ["yarn run lint:fix", "build"], ["pnpm build", "build"],
		["playwright screenshot https://example.test shot.png", "browser"], ["google-chrome --headless --dump-dom https://example.test", "browser"], ["chromium --headless=new https://example.test", "browser"],
	];
	for (const [command, expected] of table) assert.equal(classOf(command), expected, command);
});

test("prefixes are unwrapped: VAR=value, cd, env, time, nice, npx, pnpm exec and dlx, yarn dlx, bunx, uv run", () => {
	for (const command of ["CI=1 vitest run", "env CI=1 vitest run", "time vitest run", "nice -n 10 vitest run", "nice vitest run", "npx vitest run", "npx -y vitest run", "pnpm exec vitest", "pnpm dlx vitest", "yarn dlx vitest", "bunx vitest", "uv run pytest", "env -i PATH=/usr/bin time nice -n 5 npx vitest", "./node_modules/.bin/vitest run"]) {
		assert.equal(classOf(command), "test", command);
	}
	for (const wrapper of ["still-green", "npx still-green", 'npx still-green --fresh "a reason"', "npx still-green --tier large", "node node_modules/still-green/dist/cli.js --fresh=again"]) {
		assert.equal(classOf(`${wrapper} node --import ./tests/setup.ts --test tests/a.test.ts`), "test", wrapper);
		assert.equal(classOf(`${wrapper} -- vitest run`), "test", wrapper);
	}
	for (const command of ["npx still-green why node --test tests/a.test.ts", "npx still-green report", "npx still-green --help"]) assert.equal(classOf(command), undefined, command);
	assert.equal(heavyOf("npx vitest run src")?.program, "vitest");
	assert.equal(heavyOf("CI=1 dotnet build api.sln")?.program, "dotnet build");
	assert.equal(heavyOf("npm run test:one -- tests/a.test.ts")?.program, "npm run test:one");
	// A flag may stand between `run` and the script's name.
	for (const command of ["npm run -s test:one -- a", "npm run --silent test:one", "npm run-script -s test:one", "npm run -w web test:one", "npm -s run -s test:one"]) assert.equal(heavyOf(command)?.program, "npm run test:one", command);
	assert.deepEqual(["pnpm run -w build", "pnpm run -w dev && pnpm test", "bun run --hot test-server.ts", "bun --hot test-server.ts", "bun run --hot build.ts"].map((c) => classOf(c)), ["build", undefined, undefined, undefined, undefined]);
	assert.deepEqual(["pnpm run -s test", "yarn run -s test", "bun run --silent test", "npm run -s build", "npm run -s dev", "npm run -s", "npm run -w test"].map((c) => classOf(c)), ["test", "test", "test", "build", undefined, undefined, undefined]);
	assert.equal(heavyOf("uv run pytest -q")?.program, "pytest");
});

test("every segment counts: &&, ||, ;, |, newlines; a quoted separator is not one, and a comment is not a command", () => {
	assert.equal(classOf("cd web && npm test"), "test");
	assert.equal(classOf("git pull; cargo build"), "build");
	assert.equal(classOf("git fetch || make"), "build");
	assert.equal(classOf("npm test 2>&1 | tail -n 20"), "test");
	assert.equal(classOf("echo start\ngo test ./..."), "test");
	assert.equal(classOf("(cd api && dotnet test)"), "test");
	assert.equal(classOf("vitest run > out.txt 2>&1"), "test");
	assert.equal(classOf(`echo "a; vitest run"`), undefined, "inside quotes");
	assert.equal(classOf("echo 'npm test && make'"), undefined);
	assert.equal(classOf("# npm test\nls"), undefined, "a comment");
	assert.equal(classOf("cd web"), undefined);
});

test("not heavy: version and help reads, watchers and dev servers, plain browsers, agent-browser, everyday commands", () => {
	for (const command of [
		"tsc --version", "tsc -v", "vue-tsc --help", "npx vitest --version", "jest --help", "ls -la", "git status", "echo vitest", "cat jest.config.js", "grep -r vitest src",
		"vitest --watch", "vitest watch", "vitest dev", "jest --watch", "jest --watchAll", "tsc -w", "tsc --watch -p web", "npm test -- --watch", "npm run test:watch", "next dev", "vite", "vite --port 5173", "storybook dev", "npm run dev",
		"google-chrome https://example.test", "agent-browser open https://example.test", "agent-browser snapshot", "playwright --version", "npm install", "pnpm install", "docker ps", "go vet ./...",
	]) assert.equal(classOf(command), undefined, command);
});

test("a server, a watcher or an interactive mode anywhere in a command makes the whole command not heavy: its slot would be held for as long as it runs (review F002)", () => {
	for (const command of [
		"next", "next dev", "next start -p 3000", "vite", "vite web", "vite dev", "vite serve", "vite preview", "storybook dev -p 6006",
		"npm start", "npm run start", "npm run dev", "npm run dev:web", "npm run-script serve", "npm run preview", "pnpm dev", "pnpm run start", "yarn serve", "yarn preview", "bun dev", "bun run dev",
		"docker compose up", "docker compose -f compose.yml up web", "docker-compose up --build", "dotnet run", "dotnet run --project api", "dotnet watch test", "cargo run", "go run ./cmd/api",
		"playwright show-report", "playwright show-trace trace.zip", "playwright codegen https://example.test", "playwright open https://example.test", "vitest --ui", "npx playwright test --ui", "vitest --ui=true",
		"npm run build && npm run start", "npm test && npm run dev", "vite build && vite preview", "dotnet build && dotnet run", "docker compose build && docker compose up", "cargo build && cargo run", "tsc -p web && vitest --watch", "npm run dev & npm test",
	]) assert.equal(classOf(command), undefined, command);
	assert.equal(classOf("docker compose up -d && npm test"), "test", "a detached compose returns at once: no server holds the slot");
	assert.equal(classOf("echo 'npm run dev' && npm test"), "test", "a server named in quotes runs nothing");
	assert.equal(classOf("vite --version && vite build"), "build", "a version read serves nothing");
	assert.ok(classOf("playwright install && playwright test"), "an install is no server");
});

test("--watch=false, --watchAll=false and --watch=0 are not watching: the command is heavy (review F006)", () => {
	for (const command of ["vitest --watch=false", "vitest run --watch=0", "jest --watchAll=false", "jest --watch-all=false", "npm test -- --watch=false", "tsc --watch=false -p web", "vitest --no-watch"]) assert.ok(classOf(command), command);
	for (const command of ["vitest --watch=true", "jest --watchAll=1", "vitest --watch"]) assert.equal(classOf(command), undefined, command);
});

// 1207zu, reduced to the script writer: the nested quotes in str.replace used to expose the semicolon to the segment splitter.
const writer = `cd /work; S=scripts; sed -e 's/old/new/g' old/full.sh > $S/full.sh; python3 - <<'EOF'
p='scripts/full.sh'; s=open(p).read()
s=s.replace('''exit "$c"''','''"$runner" --run 'set -o pipefail; dotnet test app.csproj 2>&1 | grep Failed'; d=$?
exit "$d"''')
open(p,'w').write(s)
EOF
cat $S/full.sh | head -12; ls tests | grep Unit`;
test("existing local scripts are parsed one file deep, at most 64 KiB, only when invoked", t => {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "script-")), file = join(dir, "x.sh");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(file, "#!/bin/bash\nbash -c 'vitest run'\n");
	for (const cmd of [`bash '${file}'`, `sh -e '${file}'`, `'${file}'`]) assert.equal(classOf(cmd), "test", cmd);
	assert.equal(classOf(`cat '${file}'`), undefined);
	assert.equal(classOf(`echo 'echo nothing' > '${file}'; sh '${file}'`), undefined);
	assert.equal(classOf(`unknown > '${file}'; sh '${file}'`), undefined);
	const nested = join(dir, "nested.sh");
	writeFileSync(nested, `sh '${file}'`);
	assert.equal(classOf(`bash '${nested}'`), undefined);
	for (const body of ["npm test\n\0", "npm test\n#".padEnd(65537), "npm test && npm start"]) {
		writeFileSync(file, body);
		assert.equal(classOf(`bash '${file}'`), undefined);
	}
	writeFileSync(file, "npm test\n#".padEnd(65536));
	assert.equal(classOf(`bash '${file}'`), "test");
});

test("a local script is read from the folder its command runs in", t => {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "script-")), here = join(base, "here"), tree = join(base, "tree");
	t.after(() => rmSync(base, { recursive: true, force: true }));
	mkdirSync(here); mkdirSync(tree);
	writeFileSync(join(tree, "run.sh"), "npm test\n"); writeFileSync(join(tree, "dev.sh"), "echo hi\n"); writeFileSync(join(here, "dev.sh"), "npm test\n");
	const run = (command: string) => heavyOf(command, {}, here)?.program;
	for (const command of [`cd ${tree} && bash run.sh`, `cd ../tree; ./run.sh`, `(cd ${tree}; sh run.sh)`, `cd "$X"; bash ${tree}/run.sh`, `cd "$X"; cd ${tree}; sh run.sh`, `(cd ${tree}); bash dev.sh`, `cd ${tree} | cat; bash dev.sh`,
		`V=$(cd ${tree} && pwd); bash dev.sh`, `cat <(cd ${tree}; ls); bash dev.sh`, `cd ${tree} & bash dev.sh`, // a folder of their own
		`cd "$(git rev-parse --show-toplevel)" && bash dev.sh`, `cd "$X" && bash dev.sh`, `cd - && bash dev.sh`]) assert.equal(run(command), "npm test", command);
	for (const command of [`cd ${tree} && bash dev.sh`, `pushd ${tree}; bash dev.sh`]) assert.equal(run(command), undefined, command);
});
test("a script that takes its own turn on a line holds no slot while it waits there, and a skip rule speaks for the whole script", t => {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "script-")), run = (command: string, skip?: string[]) => heavyOf(command, skip && { skip }, dir)?.program;
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "look.sh"), 'SB="node $HOME/pi-straw-boss/dist/server/cli.mjs"\nif [ "$1" = build ]; then npm run build; exit; fi\n$SB turn run --line mac --est 20s -- bash "$0" build\n');
	writeFileSync(join(dir, "plain.sh"), "npm test\n");
	assert.equal(run("bash look.sh"), undefined);
	assert.equal(run("bash look.sh; npm test"), "npm test", "what stands beside it counts");
	assert.equal(run("bash look.sh; bash plain.sh"), "npm test", "each script speaks for itself");
	assert.equal(heavyOf("bash look.sh build", {}, dir, true)?.program, "npm run build", "as the program of the turn it takes the slot");
	writeFileSync(join(dir, "rel.sh"), "npm test\nnode /x/cli.mjs turn run --line box2 --est 20s -- ./deploy.sh\n");
	assert.equal(run("bash rel.sh"), "npm test", "heavy work outside the turn");
	assert.equal(run("bash plain.sh"), "npm test");
	assert.equal(run("bash plain.sh", ["plain\\.sh"]), undefined);
	assert.equal(run("bash plain.sh", ["other\\.sh"]), "npm test");
});

test("1207zu writes a script, but runs no test", () => {
	assert.equal(heavyOf(writer), undefined);
	assert.equal(heavyOf(writer, { add: ["dotnet test"] }), undefined);
});
test("only executable shell words, not data, select a runner", () => {
	for (const cmd of ['echo "dotnet test"', 'git commit -m "run npm test"', "# npm test", "node <<-END\n\tnpm test\n\tEND", "cat <<EOF | sh -c ':'\nnpm test\nEOF", 'echo \'$(npm test)\'']) assert.equal(heavyOf(cmd, { add: ["npm test|dotnet test"] }), undefined, cmd);
	for (const cmd of ['bash -c "npm test"', 'cd x && npm test', 'bash <<EOF\nnpm test\nEOF', 'eval "cd x && npm test"', 'echo "$(npm test)"', 'echo `npm test`', '(env CI=1 sudo -u build nice -n 4 timeout 2m xargs -n 1 npm test)', 'sh -ec "npm test"', 'npm te\\st']) assert.equal(heavyOf(cmd)?.program, 'npm test', cmd);
	assert.equal(heavyOf("bash script.sh <<EOF\nnpm test\nEOF"), undefined, "a script operand, not a shell reading commands from stdin");
	for (const malformed of ["echo 'unterminated; dotnet test", "echo 'unterminated text mentions dotnet test", "python <<END\ndotnet test"]) assert.equal(heavyOf(malformed)?.program, "dotnet test", "invalid syntax falls back conservatively");
	assert.equal(heavyOf('echo "--watch" && npm test')?.program, 'npm test');
	assert.equal(heavyOf("bash <<A <<B\nnpm test\nA\ntrue\nB"), undefined, "only the last stdin redirection feeds the shell");
});

const reviewHeavy = [
	"npm test\necho 'next", "npm test && echo 'next", 'npm test; echo "vite', 'bash <<EOF\nnpm test\necho "next\n',
	"cat <<EOF | sh\nnpm test\nEOF", "cat <<'EOF' | bash -s\ncd x && dotnet test\nEOF",
	"cat > /tmp/x.sh <<'EOF'\nnpm test\nEOF\nsh /tmp/x.sh",
	...["bash x.sh", "./x.sh", "x.sh", "source x.sh", ". x.sh"].map(cmd => `cat > x.sh <<'EOF'\nnpm test\nEOF\n${cmd}`),
	"f() { npm test; }; f", "function run { npm test; }; run",
	"cat > r.md <<EOF\n$(npm test 2>&1 | tail -20)\nEOF",
	"nohup npm test", "exec npm test", "command npm test", "builtin eval 'npm test'", "zsh -c 'npm test'", "bash <<< 'npm test'", "echo 'npm test' | sh", "printf '%s\\n' 'npm test' | sh",
];
for (const cmd of reviewHeavy) test(`executed shell work: ${JSON.stringify(cmd)}`, () => assert.equal(heavyOf(cmd)?.class, "test"));
test("data without a shell consumer remains light", () => {
	for (const cmd of ["cat > x.sh <<'EOF'\nnpm test\nEOF", "sh x.sh", "echo 'npm test' | cat", "cat <<'EOF' | bash -c ':'\nnpm test\nEOF", "cat <<'EOF' | bash </dev/null\nnpm test\nEOF", "cat > r.md <<'EOF'\n$(npm test)\nEOF", "f() { npm test; }; true", "command -v npm test"]) assert.equal(heavyOf(cmd), undefined, cmd);
});

// A function named `make` held the only heavy slot of a busy machine at 0.0 cores while 17 waited: a name the command or script defines as a function is not the program of that name.
test("a name defined as a function is not that program; its body, and the program past the function, still count", () => {
	for (const cmd of ['make() { echo "$1"; }; x=$(make a)', "function make { :; }; make", "make() ( cd x ); make -j4 | tail", 'make() { :; }; X=1 time make; "make"; ! make', "jest() { :; }; jest", "vitest() { :; }; (vitest run)", "make() { make; }; make", 'make() { curl "$@"; }; make a b', "make() { :; }; if make; then make || make; fi"]) assert.equal(heavyOf(cmd), undefined, cmd);
	for (const cmd of ["make() { :; }; command make", "make() { :; }; \\make", "make() { :; }; /usr/bin/make", 'make() { command make "$@"; }; make', "make() { :; }; env make", "make() { :; }; sudo make", "make() { :; }; echo a | xargs make", "make; make() { :; }", "make() { :; }; bash -c make", "make() { :; }; make\necho 'unterminated"]) assert.equal(classOf(cmd), "build", cmd);
	assert.equal(heavyOf("make() { vitest run; }; make")?.program, "vitest");
	for (const [name, args] of [["cargo", "build"], ["dotnet", "test"], ["npm", "test"], ["npm", "run build"], ["go", "test ./..."], ["docker", "build ."], ["pnpm", "test"], ["node", "--test"]]) {
		const bare = heavyOf(`${name} ${args}`);
		assert.ok(bare, `${name} ${args}`);
		for (const words of ['"$@"', "$@", "${@}", "$*", ...(args!.includes(" ") ? [] : ['"$1"'])]) assert.deepEqual(heavyOf(`${name}() { command ${name} ${words}; }; ${name} ${args}`), bare, `what the call gave goes with it: ${name} ${args}, ${words}`);
		for (const maybe of [`command -v ${name} >/dev/null || ${name}() { echo no; }`, `if [ -n "$DRY" ]; then ${name}() { echo no; }; fi`, `case $x in a) ${name}() { :; };; esac`, `( ${name}() { :; } )`, `x=$(${name}() { :; })`, `${name}() { :; } | cat`, `${name}() { :; }; unset -f ${name}`]) assert.equal(classOf(`${maybe}; ${name} ${args}`), bare.class, `perhaps never defined: ${maybe}`);
	}
	for (const cmd of ['pnpm() { corepack pnpm "$@"; }; pnpm build', 'docker() { command docker --context ci "$@"; }; docker build .', 'npm() { mise exec -- npm "$@"; }; npm test', 'cargo() { command cargo +nightly "$@"; }; cargo build', 'npm() { bash -lc "npm $*"; }; npm test', 'npm() { corepack npm@10 "${@:1}"; }; npm test', 'docker() { /usr/local/bin/docker --context ci "$@"; }; docker build .']) assert.ok(heavyOf(cmd), `through another tool, or behind an option: ${cmd}`);
	for (const cmd of ['make() { echo make "$@"; }; make a', 'make() { curl https://x.test/make "$@"; }; make a', 'pnpm() { corepack pnpm "$@"; }; pnpm build && pnpm preview', 'vite() { npx vite@6 "$@"; }; vite dev']) assert.equal(heavyOf(cmd), undefined, cmd);
	assert.equal(heavyOf("vite() { command vite build; }; vite")?.program, heavyOf("vite build")?.program, "the name alone is no dev server");
	let puts = 0;
	shellCalls(`f() { ${'echo "$@"; '.repeat(400)} }; f ${"word ".repeat(100)}`, (w) => { if (w[0] === "echo" && w.length > 1) puts++; return w; }, () => [], 10_000);
	assert.ok(puts > 0 && puts < 20, `words put in spend the budget: ${puts} of 400`);
	assert.equal(heavyOf('a() { b "$@"; }; b() { docker compose "$@"; }; a build')?.class, "build", "through two functions");
	assert.equal(heavyOf('if x; then npm() { vitest run; }; fi; npm install')?.program, "vitest", "a body that may run is read");
	assert.equal(classOf("vite() { :; }; vite; npm test"), "test", "a function is no dev server");
	assert.equal(classOf('run() { vitest "$@"; }; run --watch'), undefined, "its flags still say it watches");
});
test("a script's own functions are no programs either", t => {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "script-")), run = (body: string) => (writeFileSync(join(dir, "look.sh"), body), heavyOf("bash look.sh", {}, dir)?.program);
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const look = '#!/bin/bash\nset -e\nmake() {\n  printf \'{"id":"%s"}\' "$1"\n}\nfunction build_all { make all; }\nbody=$(make one)\nbuild_all\nssh box2 "run-look $body"\n';
	assert.equal(run(look), undefined);
	assert.equal(run(`${look}command make\n`), "make");
	assert.equal(run(`${look}vitest run\n`), "vitest");
});

const made = "cat > run.sh <<'EOF'\nnpm test\nEOF\n";
for (const check of ["bash -n run.sh", "bash -en run.sh", "bash -o noexec run.sh"]) test(`syntax check only: ${check}`, () => {
	assert.equal(heavyOf(`${made}chmod +x run.sh && ${check} && echo ok`), undefined);
});
test("noexec does not read stdin or -c as executable source", () => {
	assert.equal(heavyOf("sh -n <<EOF\nnpm test\nEOF"), undefined);
	assert.equal(heavyOf("bash -nc 'npm test'"), undefined);
	assert.equal(heavyOf("bash -c 'npm test' -- -n")?.program, "npm test", "an argument after the script is not a shell flag");
});
test("function and script expansions spend the same source budget before walking a body", () => {
	const body = "{ echo ok; }", source = `f() ${body}; sh -c 'echo ok'; f; f`;
	const recovered: string[] = []; let walks = 0;
	shellCalls(source, w => { if (w[0] === "echo") walks++; return w; }, s => { recovered.push(s); return []; }, body.length + "echo ok".length);
	assert.deepEqual(recovered, [source]);
	assert.equal(walks, 2, "one shell string and the first function body fit; the second body is never walked");
});
for (const cmd of ["cat <<EOF | (cd x; sh)\nnpm test\nEOF", "cat <<EOF | { cd x; bash; }\nnpm test\nEOF", "tee x.sh <<'EOF' >/dev/null\nnpm test\nEOF\nbash x.sh", `${made}cat run.sh | sh`]) test(`literal stdin transfer: ${JSON.stringify(cmd)}`, () => assert.equal(heavyOf(cmd)?.program, "npm test"));
test("only the remaining pipe input feeds a group shell", () => {
	for (const cmd of ["cat <<EOF | { cat >/dev/null; sh; }\nnpm test\nEOF", "cat <<EOF | (sh </dev/null)\nnpm test\nEOF", "tee x.sh <<'EOF' >/dev/null\nnpm test\nEOF", `${made}cat unrelated.sh | sh`]) assert.equal(heavyOf(cmd), undefined, cmd);
});

test("slots come from cores and memory, one function for the slot table and the job threads (review F005)", () => {
	assert.equal(heavySlots({}, 14, 48), 3);
	assert.equal(heavySlots({ heavySlots: 64 }, 14, 48), 64);
	assert.equal(heavySlots({ heavySlots: 65 }, 14, 48), 3, "over 64: automatic");
	assert.equal(heavySlots({ heavySlots: 2.5 }, 14, 48), 3);
	for (const cap of [{}, { heavySlots: 2 }, { heavySlots: 65 }, { heavySlots: -1 }, { heavySlots: 7 }]) {
		assert.equal(jobThreads(cap, 14, 48), Math.max(1, Math.floor(14 / heavySlots(cap, 14, 48))), JSON.stringify(cap));
	}
	assert.equal(jobThreads({ heavySlots: 0 }, 14, 48), 4, "slots off keep the per-job cap at the automatic slots");
});

test("capacity.heavy add and skip extend or trim the table per machine; a regex that does not compile is left out", () => {
	assert.equal(classOf("./run-tests.sh unit"), undefined, "a project script is a miss");
	assert.equal(classOf("./run-tests.sh unit", { add: ["^\\./run-tests\\.sh"] }), "build", "added: a build unless the table says more");
	assert.equal(classOf("git pull && ./run-tests.sh", { add: ["^\\./run-tests\\.sh"] }), "build", "per segment");
	assert.equal(classOf("make docs", { skip: ["^make docs"] }), undefined);
	assert.equal(classOf("make", { skip: ["^make docs"] }), "build", "the rest of the table stays");
	assert.equal(classOf("make docs && npm test", { skip: ["^make docs"] }), "test", "a skip trims only its own segment");
	assert.equal(classOf("ls", { add: ["("], skip: ["["] }), undefined);
	assert.equal(classOf("npm test", { add: ["("], skip: ["["] }), "test");
});

test("the name of a heavy command, which goes into labels and notices, holds no value of an option", () => {
	const names: Record<string, string> = {
		"gradle --password hunter2 test": "gradle test", "gradle -P token=hunter2 :app:check": "gradle check", "./gradlew -u hunter2 assemble": "gradle build",
		"mvn --token testhunter2 verify": "mvn verify", "mvn -Dx=1 clean install": "mvn package",
		"pnpm --token testhunter2 build": "pnpm test", "npm run --token testhunter2 build": "npm run test", "yarn test:unit": "yarn test:unit", "npm run -w web test:unit": "npm run test:unit", "pnpm --filter=web build:web": "pnpm build:web", "pnpm -r build:web": "pnpm build:web",
		"playwright hunter2 test": "playwright", "playwright screenshot a b": "playwright screenshot",
	};
	for (const [cmd, want] of Object.entries(names)) assert.equal(heavyOf(cmd)?.program, want, cmd);
	assert.equal(heavyOf("npx --token hunter2 suite.sh", { add: ["suite\\.sh"] })?.program, "command", "a rule of config.json: a word it does not name may be a value");
	assert.equal(heavyOf("./suite.sh --token hunter2", { add: ["suite\\.sh"] })?.program, "suite.sh");
});

test("a turn run whose cli.mjs stands in a variable of the same command waits in its line without a slot, as one that names it", () => {
	const run = 'turn run --line mac --what "probes" --est 1m -- node --test tests/a.test.ts';
	assert.equal(heavyOf(`node /x/dist/server/cli.mjs ${run}`), undefined);
	assert.equal(heavyOf(`cd /x; SB=~/.pi/dist/server/cli.mjs; node $SB ${run}`), undefined);
	assert.equal(heavyOf(`SB="$HOME/dist/server/cli.mjs"; node "${'${SB}'}" ${run}`), undefined);
	assert.equal(heavyOf(`node $SB ${run}`)?.class, "test", "a variable of unknown content is no turn run");
	assert.equal(heavyOf(`SB=/x/other.mjs; node $SB ${run}`)?.class, "test");
	assert.equal(heavyOf(`SB=/x/cli.mjs; node $SB ${run}; node --test tests/b.test.ts`)?.class, "test", "what runs beside it still needs a slot");
});

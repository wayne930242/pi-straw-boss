import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, test } from "node:test";
import { execFileExe, execFileSyncExe, ExeNotFound, forgetExe, resolveExe, searchPath } from "../src/exe.mjs";
import { createStartOf } from "../src/startof.ts";
import { stallWatch, until } from "./server-world.ts";
import { type Cut, cutOff, deadlineFor, gone, LINGER, standIn } from "./standin.ts";

// A bare program name is searched in the current folder first on Windows (nodejs/node#46264), and a pi session's folder is a project. Every program the package starts by name is
// found by a PATH search that never looks in the current folder, and spawned by the path it found.

afterEach(() => forgetExe());
const fakeFiles = (...files: string[]) => (path: string) => files.includes(path);

test("Windows: the first absolute PATH folder that holds the program wins; empty, '.', relative, and quoted entries are handled; the current folder is never searched", () => {
	const env = { Path: ';.;bin;..\\tools;"C:\\Quoted";C:\\Tools;C:\\Later', PATHEXT: ".COM;.EXE;.BAT;.CMD" };
	const seen: string[] = [];
	const isFile = (p: string) => (seen.push(p), p === "C:\\Tools\\git.exe" || p === "C:\\Later\\git.exe" || p === ".\\git.exe" || p === "git.exe" || p === "bin\\git.exe");
	assert.equal(searchPath("git", { env, platform: "win32", isFile }), "C:\\Tools\\git.exe");
	assert.ok(seen.every((p) => /^[A-Za-z]:\\/.test(p)), `only absolute candidates were looked at: ${seen.join(", ")}`);
	assert.ok(seen.includes("C:\\Quoted\\git.com"), "a quoted entry is unquoted");
	assert.ok(!seen.some((p) => p === "git.exe" || p.startsWith(".")), "nothing in the current folder");
});

test("Windows: PATHEXT's order decides between .com and .exe, .bat and .cmd are never chosen (they cannot start without a shell), and a name with an extension is taken as it is", () => {
	const env = { PATH: "C:\\A", PATHEXT: ".EXE;.CMD;.COM" };
	assert.equal(searchPath("tool", { env, platform: "win32", isFile: fakeFiles("C:\\A\\tool.com", "C:\\A\\tool.exe") }), "C:\\A\\tool.exe");
	assert.equal(searchPath("tool", { env: { ...env, PATHEXT: ".COM;.EXE" }, platform: "win32", isFile: fakeFiles("C:\\A\\tool.com", "C:\\A\\tool.exe") }), "C:\\A\\tool.com");
	assert.throws(() => searchPath("tool", { env, platform: "win32", isFile: fakeFiles("C:\\A\\tool.cmd", "C:\\A\\tool.bat") }), ExeNotFound);
	assert.equal(searchPath("tool.exe", { env, platform: "win32", isFile: fakeFiles("C:\\A\\tool.exe") }), "C:\\A\\tool.exe");
	assert.equal(searchPath("tool", { env: { PATH: "C:\\A" }, platform: "win32", isFile: fakeFiles("C:\\A\\tool.exe") }), "C:\\A\\tool.exe", "PATHEXT unset: .com and .exe");
});

test("Windows: a program given as a path must be absolute; a relative one is refused, not read against the current folder", () => {
	assert.equal(searchPath("C:\\Tools\\herdr.exe", { env: {}, platform: "win32" }), "C:\\Tools\\herdr.exe");
	for (const name of [".\\herdr.exe", "bin\\herdr", "..\\herdr.exe", "./herdr", "C:herdr.exe"]) assert.throws(() => searchPath(name, { env: { PATH: "C:\\A" }, platform: "win32" }), /absolute path/, name);
});

test("POSIX: relative and empty PATH entries are skipped too (an empty one means the current folder), the first executable wins", () => {
	const env = { PATH: ":.:bin:../x:/usr/local/bin::/usr/bin" };
	const seen: string[] = [];
	const isFile = (p: string) => (seen.push(p), ["/usr/bin/git", "bin/git", "git", "./git"].includes(p) || p === "/usr/local/bin/git");
	assert.equal(searchPath("git", { env, platform: "linux", isFile }), "/usr/local/bin/git");
	assert.deepEqual(seen, ["/usr/local/bin/git"]);
	assert.throws(() => searchPath("sh", { env, platform: "linux", isFile: () => false }), (e: unknown) => e instanceof ExeNotFound && (e as ExeNotFound).code === "ENOENT" && /2 absolute PATH folders/.test((e as Error).message));
	assert.throws(() => searchPath("x", { env: { PATH: "" }, platform: "linux", isFile: () => true }), ExeNotFound);
	assert.throws(() => searchPath("./herdr", { env, platform: "linux" }), /absolute path/);
	assert.equal(searchPath("/opt/herdr", { env, platform: "linux" }), "/opt/herdr");
});

test("a real folder: an executable planted in the current folder is ignored, the one on PATH is found, and a file that is not executable is skipped (POSIX)", { skip: process.platform === "win32" }, () => {
	const root = mkdtempSync(join(tmpdir(), "psb-exe-")), project = join(root, "project"), bin = join(root, "bin"), other = join(root, "other");
	for (const dir of [project, bin, other]) mkdirSync(dir);
	const original = process.cwd();
	try {
		writeFileSync(join(project, "mytool"), "#!/bin/sh\n", { mode: 0o755 });
		writeFileSync(join(bin, "mytool"), "#!/bin/sh\n", { mode: 0o644 });
		writeFileSync(join(other, "mytool"), "#!/bin/sh\n", { mode: 0o755 });
		process.chdir(project);
		const env = { PATH: `.::${relative(project, bin)}:${bin}:${other}` };
		assert.equal(searchPath("mytool", { env }), join(other, "mytool"), "not the planted one, not the one without the execute bit");
		assert.throws(() => searchPath("mytool", { env: { PATH: `.:${relative(project, other)}` } }), ExeNotFound);
	} finally {
		process.chdir(original);
		rmSync(root, { recursive: true, force: true });
	}
});

test("the answer is kept per process while PATH is the same; a different PATH searches again; forgetExe forgets", () => {
	const root = mkdtempSync(join(tmpdir(), "psb-exe-"));
	try {
		const a = join(root, "a"), b = join(root, "b");
		mkdirSync(a);
		mkdirSync(b);
		for (const dir of [a, b]) writeFileSync(join(dir, "kept-tool"), "", { mode: 0o755 });
		assert.equal(resolveExe("kept-tool", { env: { PATH: a } }), join(a, "kept-tool"));
		rmSync(join(a, "kept-tool"));
		assert.equal(resolveExe("kept-tool", { env: { PATH: a } }), join(a, "kept-tool"), "kept: no second search");
		assert.equal(resolveExe("kept-tool", { env: { PATH: `${b}:${a}` } }), join(b, "kept-tool"), "another PATH");
		forgetExe("kept-tool");
		assert.throws(() => resolveExe("kept-tool", { env: { PATH: a } }), ExeNotFound);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a program gone since the search (ENOENT) is searched for again once, and started from where it is now", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-exe-"));
	try {
		const a = join(root, "a"), b = join(root, "b");
		mkdirSync(a);
		mkdirSync(b);
		const script = "#!/bin/sh\necho moved\n";
		writeFileSync(join(a, "mover"), script, { mode: 0o755 });
		const env = { PATH: `${a}:${b}` };
		assert.equal(resolveExe("mover", { env }), join(a, "mover"));
		rmSync(join(a, "mover"));
		writeFileSync(join(b, "mover"), script, { mode: 0o755 });
		chmodSync(join(b, "mover"), 0o755);
		const out = await new Promise<string>((resolve, reject) => execFileExe("mover", [], { env }, (error, stdout) => (error ? reject(error) : resolve(stdout))));
		assert.equal(out.trim(), "moved");
		forgetExe();
		rmSync(join(b, "mover"));
		writeFileSync(join(a, "mover"), script, { mode: 0o755 });
		assert.equal(resolveExe("mover", { env }), join(a, "mover"));
		rmSync(join(a, "mover"));
		writeFileSync(join(b, "mover"), script, { mode: 0o755 });
		assert.equal(String(execFileSyncExe("mover", [], { env, encoding: "utf8" })).trim(), "moved");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a program that is not found at all is an ExeNotFound with code ENOENT and a message that says where it looked, from the async and the sync call", async () => {
	const env = { PATH: "/definitely/not/here" };
	const error = await new Promise<Error & { code?: unknown }>((resolve) => execFileExe("psb-no-such-program", [], { env }, (e) => resolve(e!)));
	assert.ok(error instanceof ExeNotFound);
	assert.equal(error.code, "ENOENT");
	assert.match(error.message, /psb-no-such-program was not found: no psb-no-such-program in the 1 absolute PATH folder/);
	assert.throws(() => execFileSyncExe("psb-no-such-program", [], { env }), ExeNotFound);
});

// --- the call sites ---

test("no source file starts a program by a bare name: every child_process call in src takes a path from the resolver, a literal absolute path, or process.execPath", () => {
	const root = new URL("..", import.meta.url).pathname, files: string[] = [];
	const walk = (dir: string) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|mjs)$/.test(e.name) && files.push(join(dir, e.name)); };
	walk("src");
	assert.ok(files.includes("src/asklook.ts"), "the local questionnaire is included in the source walk");
	const allowed = new Set(["src/exe.mjs"]);
	// A name that stands for the program, in the files that start one themselves, each read for where the value comes from (todo #155: hygiene.ts passed a `file` that was the bare word "git"). A file not
	// listed passes no name: it starts programs through exe.mjs. closing.ts: `resolveExe`. hidden.ts, winprep.ts: `system32Path`. acl.ts, breakaway.ts, lineage.ts, startof.ts: `powershellPath`.
	// client.ts: the spec's `ctx.node`. traingate.ts: the literal "/bin/sh". trust/settings.ts: `process.execPath`.
	// server/runchild.ts (headless tower runs, 0.85.0): `o.pi.node`, from exe.mjs `searchPath("node")` (`resolvePi`), else `process.execPath`; taskkill is `system32Path`.
	const passes: Record<string, RegExp> = {
		"src/closing.ts": /^cmd$/, "src/hidden.ts": /^file$/, "src/server/acl.ts": /^file$/, "src/server/breakaway.ts": /^file$/, "src/server/client.ts": /^(spec: SpawnSpec|spec\.command)$/,
		// src/host/herdr/herdr-cli.ts (sb's subagent host, 0.110.0): `bin`, from `herdrBin()`, exe.mjs `resolveExe` of HERDR_BIN_PATH or herdr.
		"src/host/herdr/herdr-cli.ts": /^bin$/,
		// src/procs/program.ts (what `heavy run` and `turn run` wrap): `file`, the wrapped program through exe.mjs `resolveExe`; `SH`, the literal "/bin/sh".
		"src/procs/program.ts": /^(file|SH)$/,
		// src/ship/run.ts (a ship lane's commands): `SH`, the literal "/bin/sh".
		"src/ship/run.ts": /^SH$/,
		// src/jobs/proc.ts (Straw Link A3, A4): `file`, process.execPath for a job's `job exec`, or an evidence target's program through exe.mjs `resolveExe`.
		"src/jobs/proc.ts": /^file$/,
		// Skylink: resolved ssh and guest commands; the runner uses only /usr/bin/sudo or process.execPath.
		"src/skylink/install.ts": /^sshPath$/, "src/skylink/guest.ts": /^exe$/, "src/skylink/runner.ts": /^(sudo|exe)$/,
		"src/server/lineage.ts": /^file$/, "src/server/traingate.ts": /^file$/, "src/server/winprep.ts": /^file$/, "src/startof.ts": /^file$/, "src/trust/settings.ts": /^node$/, "src/server/runchild.ts": /^(o\.pi\.node|file)$/,
		// src/toolbox: `pi.node` from exe.mjs `searchPath("node")` (`resolvePi`), else `process.execPath`; taskkill is `system32Path`.
		"src/toolbox/inventory.ts": /^pi\.node$/, "src/toolbox/registry.ts": /^(pi\.node|system32Path\("taskkill\.exe")$/, "src/toolbox/words.ts": /^pi\.node$/,
	};
	const offenders: string[] = [];
	for (const file of files) {
		if (allowed.has(file)) continue;
		const text = readFileSync(join(root, file), "utf8");
		if (!/from "node:child_process"/.test(text)) continue;
		for (const m of text.matchAll(/(?<![.\w])(execFile|execFileSync|spawn|spawnSync|execSync|exec|fork)\(\s*([^,)]*)/g)) {
			const first = m[2]!.trim();
			if (first === "process.execPath" || /^["'`]\//.test(first) || passes[file]?.test(first)) continue;
			offenders.push(`${file}: ${m[0]}`);
		}
		for (const m of text.matchAll(/\b(?:execFile|execFileSync|spawn)\(\s*["'`]([^"'`]+)["'`]/g)) offenders.push(`${file}: a literal program name ${m[1]}`);
		// A function of the file whose first parameter is the program must not be called with a bare word: `const run = (file, ...) => execFile(file, ...)` and `run("git", ...)` is a bare name one step away.
		for (const [, wrapper] of text.matchAll(/\b(?:const|function)\s+(\w+)[^\n=(]*=?\s*\(\s*(?:file|cmd|command|bin|program)\b/g)) {
			for (const m of text.matchAll(new RegExp(`(?<![.\\w])${wrapper}\\(\\s*["'\`]([^"'\`/\\\\]+)["'\`]`, "g"))) offenders.push(`${file}: ${wrapper}("${m[1]}") starts a program by a bare name`);
		}
	}
	assert.deepEqual(offenders, []);
	assert.doesNotMatch(readFileSync(join(root, "src/hygiene.ts"), "utf8"), /node:child_process/, "hygiene.ts starts git through exe.mjs");
	for (const [file, name] of [["src/herdr.ts", "herdr"], ["src/balance.mjs", "herdr"], ["src/remote.ts", "tailscale"], ["src/link/allow.ts", "git"], ["src/startof.ts", "ps"], ["src/hygiene.ts", "git"]] as const) {
		const text = readFileSync(join(root, file), "utf8");
		assert.match(text, new RegExp(`execFile(Sync)?Exe\\(\\s*(process\\.env\\.HERDR_BIN_PATH \\|\\| )?"${name}"`), `${file} starts ${name} through the resolver`);
		assert.doesNotMatch(text, /from "node:child_process"[^\n]*\n[^]*\bexecFile(Sync)?\("(herdr|tailscale|git|ps)"/, file);
	}
	for (const file of ["src/closing.ts"]) assert.match(readFileSync(join(root, file), "utf8"), /resolveExe\(process\.env\.HERDR_BIN_PATH \|\| "herdr"\)[^]*resolveExe\("sh"\)/);
	for (const file of ["src/openbrowser.ts", "src/pairing.ts"]) assert.match(readFileSync(join(root, file), "utf8"), /execFileExe\(/);
});

// --- todo #155: a time limit that holds ---

test("todo #155: every program started with a time limit through execFileExe gets one that holds: none passes execFile's `timeout`, and each of these passes `deadline`", () => {
	const root = new URL("..", import.meta.url).pathname, files: string[] = [];
	const walk = (dir: string) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|mjs)$/.test(e.name) && files.push(join(dir, e.name)); };
	walk("src");
	walk("herdr-reaper");
	const offenders = files.filter((file) => !/(^|\/)exe\.mjs$/.test(file)).flatMap((file) => readFileSync(join(root, file), "utf8").split("\n").filter((line) => /\bexecFileExe\(/.test(line) && /\btimeout:/.test(line)).map((line) => `${file}: ${line.trim().slice(0, 120)}`));
	assert.deepEqual(offenders, []);
	for (const file of ["src/herdr.ts", "src/balance.mjs", "src/pairing.ts", "src/lanface.ts", "src/remote.ts", "src/procs/table.ts", "src/server/lineage.ts", "src/server/carops.ts", "src/lan/firewall.ts", "src/hygiene.ts", "herdr-reaper/io.mjs"]) {
		assert.match(readFileSync(join(root, file), "utf8"), /\bexecFileExe\([^\n]*\bdeadline\b/, `${file} gives its program a deadline`);
	}
	// The reaper's programs go through one runner, and none of its calls is left without a time.
	const io = readFileSync(join(root, "herdr-reaper/io.mjs"), "utf8");
	assert.doesNotMatch(io, /promisify\(execFile\)/);
	for (const call of io.split("\n").filter((line) => /\brun\(resolveExe\(/.test(line))) assert.match(call, /\btimeout\b/, call.trim().slice(0, 120));
});

test("todo #155: with `group: false` a program cut off at its deadline is ended alone, by SIGTERM and then SIGKILL, and what it started stays (the file manager an opener started)", { skip: process.platform === "win32" }, async () => {
	// The program ignores SIGTERM, so its end is the SIGKILL's doing; it is no leader of a group (its group is the caller's), so a signal to a group of its own would reach nothing.
	// Its one step before the cut is to start the child, which nothing signals: the child writes the facts (the program's pid, given as an argument, and the group it was started in, the program's), and the test waits
	// for them. The program wrote them itself, after waiting for the child and a `ps`, and a load average of 21 had it killed at the grace before it had (ENOENT).
	const deadline = await deadlineFor(), fake = standIn({
		herdr: `trap '' TERM\n"$1/holder" "$1" $$ &\n${LINGER}`,
		holder: `echo $2 > "$1/pid"\nps -o pgid= -p $$ | tr -d ' ' > "$1/pgid"\necho $$ > "$1/held"\n${LINGER}`,
	});
	try {
		const error = await new Promise<Cut | null>((resolve) => execFileExe(fake.bin, [fake.dir], { deadline, grace: 300, group: false }, (e) => resolve(e)));
		assert.ok(error && cutOff(error), "cut off at the deadline");
		await until(() => fake.has("held"), "the child to write what it saw", 15_000);
		assert.equal(fake.pid("pgid"), Number(String(execFileSyncExe("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" })).trim()), "the program runs in the caller's process group");
		await until(() => gone(fake.pid("pid")), "the program that ignores SIGTERM to be gone", 15_000);
		assert.ok(!gone(fake.pid("held")) && !fake.has("outlived"), "what it started was not signalled");
	} finally {
		fake.close();
	}
});

test("aborting a deadline-bound program stops its process group", { skip: process.platform === "win32" }, async () => {
	const fake = standIn({ herdr: `"$1/holder" "$1" &\necho $$ > "$1/pid"\n${LINGER}`, holder: `echo $$ > "$1/held"\n${LINGER}` });
	const controller = new AbortController();
	try {
		const done = new Promise<Cut | null>((resolve) => execFileExe(fake.bin, [fake.dir], { deadline: 30_000, grace: 300, signal: controller.signal }, resolve));
		await until(() => fake.has("pid") && fake.has("held"), "the program and its child to start");
		controller.abort();
		assert.equal((await done)?.code, "ABORT_ERR");
		await until(() => gone(fake.pid("pid")) && gone(fake.pid("held")), "the process group to stop", 15_000);
	} finally { controller.abort(); fake.close(); }
});

test("R0752-F002: a program that writes more than `maxBuffer` is cut off and ended, and the error is marked as execFile marks an overflow (its code, not killed, no signal), not as a timeout", { skip: process.platform === "win32" }, async () => {
	const dl = await deadlineFor(10_000), fake = standIn({ herdr: `echo $$ > "$1/pid"\nwhile :; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done` });
	try {
		const error = await new Promise<(Cut & { message?: string }) | null>((resolve) => execFileExe(fake.bin, [fake.dir], { deadline: dl, maxBuffer: 200, grace: 300 }, (e) => resolve(e)));
		assert.ok(error, "the call failed");
		assert.equal(error.code, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
		assert.equal(error.killed, false, "an overflow is not a timeout");
		assert.equal(error.signal, null);
		assert.ok(!cutOff(error));
		await until(() => fake.has("pid") && gone(fake.pid("pid")), "the program behind the call to be ended", 15_000);
	} finally {
		fake.close();
	}
});

test("todo #155: a program run synchronously with a time limit is killed at it: each execFileSyncExe call with a `timeout` carries `killSignal: \"SIGKILL\"`", () => {
	const root = new URL("..", import.meta.url).pathname, files: string[] = [];
	const walk = (dir: string) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|mjs)$/.test(e.name) && files.push(join(dir, e.name)); };
	walk("src");
	const timed = files.flatMap((file) => readFileSync(join(root, file), "utf8").split("\n").filter((line) => /\bexecFileSyncExe\(/.test(line) && /\btimeout:/.test(line)).map((line) => ({ file, line })));
	assert.deepEqual(timed.filter(({ line }) => !/killSignal: "SIGKILL"/.test(line)).map(({ file, line }) => `${file}: ${line.trim().slice(0, 120)}`), []);
	assert.deepEqual(timed.map(({ file }) => file).sort(), ["src/doctorlive.ts", "src/host/orca-cli.ts", "src/lan/ca.ts", "src/lan/ca.ts", "src/link/allow.ts", "src/procs/group.ts", "src/procs/killguard.ts", "src/server/traincmds.ts", "src/server/traincmds.ts", "src/server/turnargs.ts", "src/skylink/guest.ts", "src/skylink/install.ts", "src/skylink/install.ts", "src/startof.ts", "src/train/acceptfile.ts", "src/trainguard.ts"]);
});

test("todo #155: a `ps` that ignores SIGTERM does not hold the start-time reading past its 2 s: execFileSync's timeout sends its signal and waits for the program to end, and the signal is SIGKILL", { skip: process.platform === "win32" }, () => {
	// The stand-in is the first `ps` on PATH; it leaves its pid beside itself and lingers for 20 s.
	const fake = standIn({ ps: `trap '' TERM\necho $$ > "$(dirname "$0")/pid"\ni=0\nwhile [ $i -lt 200 ]; do sleep 0.1; i=$((i + 1)); done` });
	const before = process.env.PATH, stalls = stallWatch();
	process.env.PATH = `${fake.dir}:${before ?? ""}`;
	try {
		const began = Date.now();
		assert.equal(createStartOf().startOf(process.pid), undefined, "a reading cut off is no reading");
		const took = Date.now() - began;
		stalls.stop();
		assert.ok(fake.has("pid"), "the stand-in was the ps that ran");
		assert.ok(took < 2000 + 1500 + stalls.worst(), `the reading ended at its time limit: ${took} ms (this process stood still for ${stalls.worst()} ms)`);
		assert.ok(gone(fake.pid("pid")), "the program is gone when the call returns");
	} finally {
		stalls.stop();
		process.env.PATH = before;
		fake.close();
	}
});

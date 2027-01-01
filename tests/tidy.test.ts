import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHygiene } from "../src/hygiene.ts";
import type { Session } from "../src/intercom/session.ts";
import { type CliDeps, run } from "../src/server/cli.ts";
import { linkPlaces, measure, usersOf } from "../src/server/tidy.ts";
import { inspectIgnored } from "../src/server/worktreepruneignored.ts";

// `cli.mjs tidy` (src/server/tidy.ts) deletes, so every folder here is one the test made below the temp root of its process (tests/setup.ts).

const ID = "01a2d25e-0000-7000-8000-000000000001", CHILD = "23473db6-0000-4000-8000-000000000002";
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=a@example.org", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** A build folder with one file in it. */
const build = (path: string) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "made.js"), "x".repeat(5000)); return path; };

/** A project with the caller's worktree `mine`, its child's `childs` and another session's `theirs`; `sessions` is who is live. */
function world(t: TestContext) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "tidy-"))), agent = join(home, ".pi", "agent"), main = join(home, "projects", "app"), stateDir = join(agent, "straw-boss"), trees = join(home, ".herdr", "worktrees", "app");
	const kids: ChildProcess[] = [];
	let calls = 0;
	t.after(() => { for (const kid of kids) kid.kill("SIGKILL"); rmSync(home, { recursive: true, force: true }); });
	mkdirSync(main, { recursive: true });
	git(main, "init", "-q", "-b", "main");
	writeFileSync(join(main, ".gitignore"), "target/\nnode_modules/\ndist\nnotes/\nbin/\n.venv/\n");
	git(main, "add", "."); git(main, "commit", "-qm", "base");
	const add = (name: string) => { git(main, "worktree", "add", "-q", "-b", name, join(trees, name)); return join(trees, name); };
	const mine = add("mine"), childs = add("childs"), theirs = add("theirs"), scratch = join(agent, "scratch", "trial");
	mkdirSync(scratch, { recursive: true });
	const sessions = join(agent, "sessions"), record = (id: string, cwd: string) => { const file = join(sessions, `2027-01-02T00-00-00-000Z_${id}.jsonl`); writeFileSync(file, `${JSON.stringify({ type: "session", id, cwd })}\n`); return file; };
	const scripts = join(sessions, "artifacts", ID, "subagent-scripts");
	mkdirSync(scripts, { recursive: true });
	const file = record(ID, mine);
	const given = (id: string, cwd: string) => writeFileSync(join(scripts, `build-${id}.sh`), `#!/bin/bash\n# Subagent launch script for build\n# Session: ${record(id, cwd)}\n`);
	given(CHILD, childs);
	const live: Session[] = [{ id: ID, cwd: mine }];
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PI_SESSION_FILE: file, PI_SESSION_ID: ID };
	/** The same call as a process of its own, for what its callers or its end bring about; `ends`: it stops for good at the second look. */
	const script = (path: string, ends = false) => `import(${JSON.stringify(TIDY)}).then(async ({ tidy, usersOf }) => { let n = 0; const told = await tidy([${JSON.stringify(path)}], false, { env: ${JSON.stringify({ PI_CODING_AGENT_DIR: agent, PI_SESSION_FILE: file, PI_SESSION_ID: ID })}, cwd: "/", stateDir: ${JSON.stringify(stateDir)}, sessions: async () => [], places: [], users: async (f) => ${ends} && n++ ? process.kill(process.pid, "SIGKILL") : usersOf(f) }); console.log(told[0].line); })`;
	const tidy = async (args: string[], over: NonNullable<CliDeps["tidy"]> = {}, cwd = home) => {
		let out = "", err = "";
		const code = await run(["tidy", ...args], { env, cwd, stateDir, pruneSessions: async () => live, out: (text) => void (out += text), err: (text) => void (err += text), tidy: { places: [join(home, ".herdr"), join(agent, "scratch")], ...over } });
		return { code, out, err };
	};
	/** Runs node in `cwd` until the test ends; resolves once it says it is there. */
	const start = (cwd: string, ...args: string[]) => new Promise<number>((ready, failed) => {
		const kid = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "inherit"] });
		kids.push(kid);
		kid.once("error", failed);
		kid.stdout.once("data", () => ready(kid.pid!));
	});
	/** The folder stays whole, nothing is left beside it, and the one line says `why`. */
	const kept = async (path: string, why: RegExp, over?: NonNullable<CliDeps["tidy"]>) => {
		const before = readdirSync(path), beside = readdirSync(dirname(path)), { code, out } = await tidy([path], over);
		assert.match(out, why);
		assert.equal(out.trim().split("\n").length, 1);
		assert.ok(out.startsWith(`kept ${path}: `), out);
		assert.equal(code, 1);
		assert.deepEqual(readdirSync(path), before);
		assert.deepEqual(readdirSync(dirname(path)), beside);
	};
	/** A call of the caller's `bash` in its session file, around what `work` does; `over` changes its result. */
	const called = async (command: string, work: () => void, over: Record<string, unknown> = {}) => {
		const id = `toolu_${++calls}`, row = (message: object) => appendFileSync(file, `${JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message })}\n`), pause = () => new Promise((next) => setTimeout(next, 20)); // a file system's clock is coarser than ours
		row({ role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] });
		await pause(); work(); await pause();
		row({ role: "toolResult", toolCallId: id, toolName: "bash", isError: false, content: [], ...over });
	};
	return { file, home, main, trees, mine, childs, theirs, scratch, agent, stateDir, live, env, tidy, start, kept, given, record, called, add, script };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const TIDY = new URL("../src/server/tidy.ts", import.meta.url).href;
const signed = "Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by";
const WAITS = "console.log('up'); setInterval(() => {}, 1000)";

test("the caller's own target goes, with a line in the log; --look only says so", async (t) => {
	const w = world(t), target = build(join(w.mine, "target")), linked = join(w.mine, "packages", "a");
	mkdirSync(linked, { recursive: true });
	symlinkSync(linked, join(target, "a")); // as a workspace's package in node_modules
	writeFileSync(join(linked, "source.ts"), "mine");
	const look = await w.tidy(["--look", target]);
	assert.match(look.out, /^would delete .*\/mine\/target \(/);
	assert.equal(look.code, 0);
	assert.ok(existsSync(join(target, "made.js")) && !existsSync(join(w.stateDir, "tidy.jsonl")));
	const done = await w.tidy(["target"], {}, w.mine);
	assert.equal(done.out.replace(/\(.*\)/, "()"), `deleted ${target} ()\n`);
	assert.equal(done.code, 0);
	assert.deepEqual(readdirSync(w.mine).sort(), [".git", ".gitignore", "packages"]);
	assert.ok(existsSync(join(linked, "source.ts")), "what a link in it points at stays");
	const [line, ...rest] = readFileSync(join(w.stateDir, "tidy.jsonl"), "utf8").trim().split("\n"), row = JSON.parse(line!) as Record<string, unknown>;
	assert.deepEqual([rest.length, row.session, row.path], [0, ID, target]);
	assert.ok(Number(row.bytes) >= 5000 && Number.isFinite(Date.parse(String(row.at))));
});

test("a child's worktree and a scratch folder a child was given count, its own repository too; each path has its line", async (t) => {
	const w = world(t), own = join(w.agent, "scratch", "window"), loose = build(join(w.scratch, "node_modules")), childs = build(join(w.childs, "target")), named = build(join(w.childs, "notes"));
	w.given("23473db6-0000-4000-8000-000000000003", w.scratch);
	mkdirSync(own); git(own, "init", "-q"); writeFileSync(join(own, ".gitignore"), "target/\n"); w.given("23473db6-0000-4000-8000-000000000004", own);
	const target = build(join(own, "target")), { out, code } = await w.tidy([childs, named, loose, target]);
	assert.deepEqual(out.trim().split("\n").map((l) => l.split(" ")[0]), ["deleted", "kept", "deleted", "deleted"]);
	assert.deepEqual([childs, named, loose, target].map(existsSync), [false, true, false, false]);
	assert.equal(code, 1);
});

test("a folder no build makes, or only beside its project file, stays", async (t) => {
	const w = world(t), bin = build(join(w.mine, "bin")), venv = build(join(w.mine, ".venv"));
	await w.kept(build(join(w.mine, "notes")), /no build/);
	await w.kept(bin, /no build/);
	await w.kept(venv, /no build/);
	writeFileSync(join(w.mine, "App.csproj"), ""); writeFileSync(join(w.mine, "uv.lock"), "");
	assert.equal((await w.tidy([bin, venv])).code, 0);
});

test("a folder of another name goes when it holds the cache tag that Cargo writes", async (t) => {
	const w = world(t), target = build(join(w.mine, "notes")), tag = join(target, "CACHEDIR.TAG");
	for (const text of ["created by cargo", `${signed} huggingface_hub.\n`]) { writeFileSync(tag, text); await w.kept(target, /no build/); } // a download of hours is no build
	writeFileSync(tag, `${signed} cargo.\n`);
	assert.equal((await w.tidy([target])).code, 0);
	assert.ok(!existsSync(target));
});

test("a tracked file in it, a folder Git does not ignore, and a repository in it keep it", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	git(w.mine, "add", "-f", "target/made.js");
	await w.kept(target, /Git tracks/);
	await w.kept(build(join(w.mine, "build")), /does not ignore/);
	const dist = build(join(w.mine, "dist"));
	git(dist, "init", "-q");
	await w.kept(dist, /repository/);
});

test("another session's worktree, a main checkout and a folder outside the own ones stay", async (t) => {
	const w = world(t);
	await w.kept(build(join(w.theirs, "target")), /was given/);
	await w.kept(build(join(w.main, "target")), /main checkout/);
	await w.kept(build(join(w.scratch, "target")), /was given/); // nobody was given it
	await w.kept(build(join(w.home, "dist")), /was given/);
	writeFileSync(w.env.PI_SESSION_FILE!, `${JSON.stringify({ type: "session", id: ID, cwd: w.main })}\n`);
	await w.kept(join(w.main, "target"), /main checkout/);
	delete w.env.PI_SESSION_FILE;
	await w.kept(build(join(w.mine, "target")), /no pi session/);
});

test("the own worktree stays while another live session works in it, or when the live ones are not known", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	w.live.push({ id: "other", name: "review", cwd: join(w.mine, "packages") });
	await w.kept(target, /review/);
	w.live[1] = { id: "other" };
	await w.kept(target, /other/);
});

test("a folder a process sits in, has a file of open, or runs from stays", async (t) => {
	const w = world(t), odd = join(w.mine, "測 試"), target = build(join(odd, "target")), dist = build(join(odd, "dist")), modules = build(join(w.mine, "node_modules")), named = build(join(odd, "node_modules"));
	for (const path of [modules, named]) writeFileSync(join(path, "serve.cjs"), WAITS);
	const pids = [await w.start(target, "-e", WAITS), await w.start(w.home, "-e", `require("fs").openSync(${JSON.stringify(join(dist, "made.js"))}); ${WAITS}`), await w.start(w.mine, "node_modules/serve.cjs"), await w.start(w.home, join(named, "serve.cjs"))];
	for (const [i, path] of [target, dist, modules, named].entries()) await w.kept(path, new RegExp(`process ${pids[i]} `));
});

test("a folder that comes into use between the two looks is put back", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	let looks = 0, pid = 0;
	await w.kept(target, /process \d+ /, { users: async (folders) => {
		const found = await usersOf(folders);
		if (++looks === 1) { assert.equal(found, undefined); pid = await w.start(target, "-e", WAITS); } else assert.match(String(found), new RegExp(`process ${pid} `));
		return found;
	} });
	assert.equal(looks, 2);
	await w.kept(target, /childs\/target links to it/, { users: async () => void symlinkSync(target, join(w.childs, "target")) });
});

test("links are searched once, right before the folder is moved, and not at all for a folder in use", async (t) => {
	const w = world(t), target = build(join(w.mine, "target")), real = fs.readdir;
	// The search is the minute of a call, and a second one, with the folder in its box, is where a time limit cut it off.
	let searches = 0;
	t.after(() => { fs.readdir = real; syncBuiltinESMExports(); });
	fs.readdir = ((path: string, ...rest: unknown[]) => { if (path === w.childs) searches++; return (real as (...a: unknown[]) => unknown)(path, ...rest); }) as typeof real;
	syncBuiltinESMExports();
	await w.kept(target, /process 1 /, { users: async () => "process 1 (x) works in it" });
	assert.equal(searches, 0);
	assert.match((await w.tidy([target])).out, /^deleted /);
	assert.equal(searches, 1);
});

test("a path through a symlink, and a folder another worktree links to, stay", async (t) => {
	const w = world(t), modules = build(join(w.mine, "node_modules")), lib = build(join(w.mine, "lib", "dist")), theirs = build(join(w.theirs, "node_modules")), way = join(w.home, "way");
	symlinkSync(w.mine, way);
	await w.kept(join(way, "node_modules"), /link/);
	const link = join(w.mine, "app", "node_modules");
	mkdirSync(dirname(link)); symlinkSync(modules, link);
	await w.kept(link, /link/);
	symlinkSync("../../mine/lib", join(theirs, "lib"));
	await w.kept(lib, /theirs\/node_modules\/lib/); // its package is used through the link, so what it built is too
	mkdirSync(join(w.childs, "app"));
	symlinkSync(modules, join(w.childs, "app", "node_modules"));
	await w.kept(modules, /childs\/app\/node_modules/);
	assert.match((await w.tidy(["--look", modules])).out, /^kept /);
	rmSync(join(w.childs, "app", "node_modules"));
	symlinkSync(link, join(w.childs, "app", "node_modules"));
	await w.kept(modules, /childs\/app\/node_modules/); // by way of the link in the own worktree, which alone keeps nothing
	rmSync(join(w.childs, "app", "node_modules"));
	assert.equal((await w.tidy([modules])).code, 0, "a link in the same worktree does not keep it");
});

test("a link out of the worktree, which no install makes again, keeps the folder", async (t) => {
	const w = world(t), modules = build(join(w.mine, "node_modules"));
	symlinkSync(w.main, join(modules, "app"));
	await w.kept(modules, /links out/);
});

test("an empty, a root-like and a climbing path are refused, and no path is a usage error", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	for (const path of ["", "/", ".", w.home, `${w.mine}/packages/../target`, "../mine/target"]) {
		const { code, out } = await w.tidy([path], {}, w.mine);
		assert.equal(code, 1, path);
		assert.match(out, /^kept .*: .+\n$/, path);
	}
	assert.equal((await w.tidy([""], {}, target)).code, 1);
	assert.ok(existsSync(join(target, "made.js")) && existsSync(w.home));
	for (const args of [[], ["--look"], ["--force", target]]) assert.equal((await w.tidy(args)).code, 2);
});

test("where processes cannot be read, it says so", async (t) => {
	const w = world(t);
	await w.kept(build(join(w.mine, "target")), /win32/, { users: (folders) => usersOf(folders, "win32") });
});

test("what a call left that was cut off is no change for Git, and the next call on the old path names it", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	assert.equal(spawnSync(process.execPath, ["-e", w.script(target, true)]).signal, "SIGKILL");
	assert.equal(existsSync(target), false);
	assert.equal(git(w.mine, "status", "--porcelain"), "");
	const left = (out: string) => join(w.mine, /left .*\/(\.sb-tidy-[^/\s]+\/target)\b/.exec(out)?.[1] ?? "-");
	const gone = await w.tidy([target]);
	assert.match(gone.out, /^kept .*not there/);
	build(target);
	const again = await w.tidy([target]); // a new build has the old name
	assert.match(again.out, /^deleted /);
	assert.equal(left(again.out), left(gone.out));
	assert.equal((await w.tidy([left(gone.out)])).code, 0);
	assert.deepEqual(readdirSync(w.mine).sort(), [".git", ".gitignore"]);
});

test("a tracked file keeps the folder when Git's list spells the path in another case", async (t) => {
	const w = world(t);
	writeFileSync(join(w.mine, ".gitignore"), "build/\n");
	for (const [listed, now] of [["Tools", "tools"], ["ÉTÉ", "été"], ["same/Build", "same/build"]] as const) { // the last one is the folder's own name
		const old = join(w.mine, listed, ...(listed.endsWith("Build") ? [] : ["build"]));
		build(old); git(w.mine, "add", "-f", old); git(w.mine, "commit", "-qm", listed);
		renameSync(join(w.mine, listed), join(w.mine, "between")); renameSync(join(w.mine, "between"), join(w.mine, now));
		const path = now.endsWith("build") ? join(w.mine, now) : join(w.mine, now, "build");
		writeFileSync(join(path, "made.js"), "a day's work");
		await w.kept(path, /Git tracks/);
	}
});

test("where Git's rules do not speak of the folder, a name a person uses too proves nothing", async (t) => {
	const w = world(t), copy = join(w.scratch, "copy", "src");
	w.given("23473db6-0000-4000-8000-000000000003", w.scratch);
	writeFileSync(join(w.mine, ".gitignore"), "notes/\nobj/\n");
	mkdirSync(copy, { recursive: true }); mkdirSync(join(w.mine, "notes"));
	for (const dir of [copy, join(w.mine, "notes")]) { // in no repository; in a folder that is ignored whole
		writeFileSync(join(dir, "App.csproj"), ""); writeFileSync(join(dir, "uv.lock"), "");
		for (const name of ["build", "dist", "target", "coverage", "bin", "obj"]) await w.kept(build(join(dir, name)), /nothing proves/);
		writeFileSync(join(dir, "target", "CACHEDIR.TAG"), `${signed} cargo.\n`);
		assert.equal((await w.tidy(["target", "node_modules", "__pycache__", ".next", ".venv"].map((name) => build(join(dir, name))), { users: async () => undefined })).code, 0);
	}
});

test("a process that names a file of the folder in another spelling keeps it", async (t) => {
	const w = world(t), way = join(w.home, "way"), modules = build(join(w.mine, "node_modules"));
	symlinkSync(w.mine, way); writeFileSync(join(modules, "serve.cjs"), WAITS);
	const spellings = [join(way, "node_modules", "serve.cjs")], upper = join(dirname(w.mine), "MINE", "node_modules", "serve.cjs");
	if (existsSync(upper)) spellings.push(upper); // only where the disk takes both for one
	for (const path of spellings) {
		const pid = await w.start(w.home, path);
		await w.kept(modules, new RegExp(`process ${pid} `));
		process.kill(pid, "SIGKILL");
		while (alive(pid)) await new Promise((next) => setTimeout(next, 10));
	}
	assert.equal((await w.tidy([modules])).code, 0);
});

test("a caller that runs from the folder or works in it keeps it, one that only names it does not", async (t) => {
	const w = world(t), dist = build(join(w.mine, "dist")), agent = join(dist, "agent.cjs"), code = `console.log(require("child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(w.script(dist))}], { cwd: "/", encoding: "utf8" }).stdout)`;
	writeFileSync(agent, code);
	const call = (cwd: string, ...args: string[]) => execFileSync(process.execPath, args, { cwd, encoding: "utf8" }).trim();
	assert.match(call(w.home, agent), /^kept .*process \d+ /);
	assert.match(call(w.mine, "dist/agent.cjs"), /^kept .*process \d+ /);
	assert.match(call(dist, "-e", code), /^kept .*process \d+ .*works in it/);
	assert.ok(existsSync(agent));
	assert.match(call(w.home, "-e", code, dist), /^deleted /);
});

test("a worktree that is gone gives nobody the one it lay in", async (t) => {
	const w = world(t), inner = join(w.theirs, ".worktrees", "tmp"), target = build(join(w.theirs, "target"));
	git(w.main, "worktree", "add", "-q", "-b", "tmp", inner); w.given("23473db6-0000-4000-8000-000000000005", inner);
	await w.kept(target, /was given/);
	git(w.main, "worktree", "remove", inner);
	await w.kept(target, /was given/);
});

test("of nested paths in one call the outer one is judged, and the inner one shares its answer", async (t) => {
	const w = world(t), modules = build(join(w.mine, "node_modules")), inner = build(join(modules, "foo", "dist"));
	for (const paths of [[inner, modules], [modules, inner]]) {
		let looks = 0;
		const { out } = await w.tidy(paths, { users: async () => (++looks === 2 ? "process 1 (x) works in it" : undefined) });
		assert.deepEqual(out.trim().split("\n").map((l) => /^kept (.+?): .*process 1 /.exec(l)?.[1]), paths);
		assert.ok(existsSync(join(inner, "made.js")));
	}
	const { out, code } = await w.tidy([inner, modules]);
	assert.deepEqual([out.trim().split("\n").map((l) => l.split(" ").slice(0, 2).join(" ")), code, existsSync(modules)], [[`deleted ${inner}`, `deleted ${modules}`], 0, false]);
});

test("a session that comes between the looks, a bare repository inside and a disk of its own keep the folder", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	await w.kept(target, /late/, { users: async () => void (w.live[1] = { id: "late", cwd: w.mine }) });
	w.live.pop();
	git(target, "init", "-q", "--bare", "remote.git");
	await w.kept(target, /repository/);
	assert.throws(() => measure("/dev", "/"), /disk of its own/);
});

test("a folder whose name the list of open files cannot show stays", { skip: process.platform !== "darwin" }, async (t) => {
	const w = world(t), odd = build(join(w.mine, "tar\\get"));
	writeFileSync(join(w.mine, ".gitignore"), "*\n"); writeFileSync(join(odd, "CACHEDIR.TAG"), `${signed} cargo.\n`);
	await w.kept(odd, /does not show/);
});

test("the guard's refusal of a recursive delete names the command, for a build folder only", async () => {
	const handlers: ((event: unknown, ctx: unknown) => unknown)[] = [];
	createHygiene({ env: {}, platform: "darwin", argv: ["node", "pi"], cli: () => "node '/sb/cli.mjs'" })({ on: (name: string, fn: never) => void (name === "message_end" && handlers.push(fn)) } as never);
	const refused = (segment: string, rule = "rm.recursive-force-outside-cwd") => `BLOCKED by CC Safety Net\n\nReason: rm -rf outside cwd is blocked.\n\nRule: ${rule}\n\nCommand: cd /w; ${segment}; ls\n\nSegment: ${segment}\n\nRetry with a narrower, explicit target as described above.`;
	const after = async (text: string, over = {}) => {
		const message = { role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text }], ...over };
		for (const fn of handlers) { const answer = await fn({ type: "message_end", message }, {}) as { message: { content: { text: string }[] } } | undefined; if (answer) return answer.message.content.map((c) => c.text); }
		return undefined;
	};
	const text = refused("rm -rf /w/a/target /w/b/node_modules/ /w/notes"), [kept, line, ...rest] = (await after(text))!;
	assert.equal(kept, text);
	assert.match(line!, /node '\/sb\/cli\.mjs' tidy \/w\/a\/target \/w\/b\/node_modules\/$/);
	assert.ok(!line!.includes("\n") && rest.length === 0);
	assert.match(line!, /no short time limit/);
	// After a `cd` or with a variable the words of the refusal can mean another folder than they do here.
	for (const path of ["target", "./target", "../b/node_modules/", "run/target-web"]) assert.ok((await after(refused(`rm -rf ${path}`)))![1]!.endsWith(` tidy <absolute path of ${path}>`), path);
	for (const path of ["$T/target", "/w/$d/target", "~/x/target", "/w/*/target"]) assert.ok((await after(refused(`rm -rf ${path}`)))![1]!.endsWith(` tidy <absolute path of '${path}'>`), path);
	assert.match((await after(text.replaceAll(/^Segment: .*\n\n/gm, "").replace(/^Command: .*$/m, "Command: rm -rf /w/a/target")))![1]!, /tidy \/w\/a\/target$/);
	assert.equal(await after(`$ cat notes.md\n${text}`), undefined, "a command that only prints a refusal");
	assert.equal(await after(refused("rm -rf /w/dist-old")), undefined, "tidy refuses it too");
	assert.equal(await after(refused("rm -rf /w/notes")), undefined);
	assert.equal(await after(refused("git clean -fdx target", "git.clean-force")), undefined);
	assert.equal(await after(refused("rm -rf /w/target"), { isError: false }), undefined);
	assert.equal(await after(refused("rm -rf /w/target"), { toolName: "read" }), undefined);
});

test("a box that was left empty goes with the next call in the worktree, and the cleaner of worktrees counts one as build output", async (t) => {
	const w = world(t), target = build(join(w.mine, "target")), far = join(w.mine, "packages", "a", ".sb-tidy-dist-9"), near = join(w.mine, ".sb-tidy-target-9"), theirs = join(w.theirs, ".sb-tidy-target-9"), full = join(w.mine, ".sb-tidy-dist-9");
	for (const box of [far, near, theirs]) { mkdirSync(box, { recursive: true }); writeFileSync(join(box, ".gitignore"), "*\n"); }
	build(join(full, "dist")); writeFileSync(join(full, ".gitignore"), "*\n");
	const status = git(w.mine, "status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all");
	assert.match(status, /\.sb-tidy-/);
	assert.deepEqual((await inspectIgnored(w.mine, status)).ignored, []);
	await w.tidy(["--look", target]);
	assert.ok([far, near, theirs].every(existsSync), "--look changes nothing");
	assert.equal((await w.tidy([target])).code, 0);
	assert.deepEqual([far, near, theirs, full].map(existsSync), [false, false, true, true]);
	const notes = join(w.home, "notes"), link = join(w.mine, ".sb-tidy-bin-9");
	mkdirSync(notes); writeFileSync(join(notes, ".gitignore"), "x\n"); symlinkSync(notes, link);
	mkdirSync(near);
	assert.match((await w.tidy([target])).out, /not there/); // cut off at the very end: the same call again
	assert.deepEqual([near, link, join(notes, ".gitignore")].map(existsSync), [false, true, true], "a link of such a name is no box");
});

test("a worktree the session made itself is its own, proven by the call and by when the worktree came to be", async (t) => {
	const w = world(t), at = (name: string) => join(w.trees, name), target = (name: string) => build(join(at(name), "target")), make = (name: string) => () => void w.add(name);
	await w.called(`cd /w && git fetch -q; git -C ${w.main} worktree add -q -b made "${at("made")}" main 2>&1 | tail -1`, make("made"));
	await w.called("git worktree add -q -b short \\\n  ~/.herdr/worktrees/app/short", make("short"));
	await w.called(`W=${at("named")}\ncd /w && git worktree add -q --detach "$W" main; cd $W`, make("named"));
	for (const name of ["made", "short", "named"]) assert.match((await w.tidy([target(name)])).out, /^deleted /, name);

	await w.called(`T=${w.trees}; git worktree add $T/variable`, make("variable")); // the whole path is nowhere in it
	await w.called(`W=${at("twice")}; W=/w/other; git worktree add $W`, make("twice"));
	await w.called(`git worktree add ${at("failed")}`, make("failed"), { isError: true });
	await w.called(`echo git worktree add ${at("told")}`, make("told"));
	w.add("before");
	await new Promise((next) => setTimeout(next, 20));
	await w.called(`git worktree add ${at("before")}; true`, () => {}); // it was there, and the call ended well all the same
	for (const name of ["variable", "twice", "failed", "told", "before"]) await w.kept(target(name), /was given/);

	const calls = readFileSync(w.env.PI_SESSION_FILE!, "utf8").split("\n").slice(1).join("\n"), head = { type: "session", id: ID, cwd: w.mine, timestamp: new Date().toISOString() };
	const fork = join(w.home, "fork.jsonl");
	writeFileSync(fork, `${JSON.stringify(head)}\n${calls}`); // pi copies the parent's calls with their times
	w.env.PI_SESSION_FILE = fork;
	await w.kept(target("made"), /was given/);
	w.env.PI_SESSION_FILE = w.file;

	const other = w.record("23473db6-0000-4000-8000-000000000006", join(at("made"), "packages"));
	await w.kept(target("made"), /session 23473db6-0000-4000-8000-000000000006 was started in it/);
	mkdirSync(join(dirname(other), "--w--"));
	renameSync(other, join(dirname(other), "--w--", "a.jsonl")); // where pi keeps it
	await w.kept(join(at("made"), "target"), /was started in it/);
	writeFileSync(join(dirname(other), "--w--", "a.jsonl"), "");
	await w.kept(join(at("made"), "target"), /cannot be read/);
});

test("a rule that names nothing, as of a whitelist, is no proof for a name a person uses too", async (t) => {
	const w = world(t), tools = build(join(w.mine, "build"));
	for (const rule of ["*", "/*", "**/*"]) { writeFileSync(join(w.mine, ".gitignore"), `${rule}\n!src/\n`); await w.kept(tools, /only by the rule/); }
	assert.equal((await w.tidy([build(join(w.mine, "node_modules"))])).code, 0);
	writeFileSync(join(w.mine, ".gitignore"), "*\n!src/\nbuild/\n");
	assert.equal((await w.tidy([tools])).code, 0);
});

test("a repository with commits whose index is gone keeps the folder", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	git(w.mine, "add", "-f", "target/made.js"); git(w.mine, "commit", "-qm", "kept");
	rmSync(git(w.mine, "rev-parse", "--path-format=absolute", "--git-path", "index").trim());
	await w.kept(target, /index/);
});

test("a box and the new folder of its name go in one call, and the rest of a folder that only its tag proved goes too", async (t) => {
	const w = world(t), box = join(w.mine, ".sb-tidy-dist-9"), other = join(w.mine, ".sb-tidy-notes-9"), paths = [build(join(box, "dist")), build(join(w.mine, "dist")), build(join(other, "notes"))];
	for (const at of [box, other]) writeFileSync(join(at, ".gitignore"), "*\n");
	const { out, code } = await w.tidy(paths);
	assert.equal(code, 0, out);
	assert.deepEqual(readdirSync(w.mine).sort(), [".git", ".gitignore"]);
});

test("a folder that cannot go back says why", { skip: process.getuid?.() === 0 }, async (t) => {
	const w = world(t), dir = join(w.mine, "a"), target = build(join(dir, "target"));
	let looks = 0;
	const { out } = await w.tidy([target], { users: async () => (++looks === 2 ? (chmodSync(dir, 0o555), "process 1 (x) works in it") : undefined) }).finally(() => chmodSync(dir, 0o755));
	assert.match(out, /process 1 .*could not go back \(EACCES.*stays as .*\.sb-tidy-target-/);
});

test("links are looked for in the worktrees, scratch, ~/.local/share and /tmp", async (t) => {
	const w = world(t), target = build(join(w.mine, "target")), at = join(w.home, ".local", "share", "trial");
	mkdirSync(at, { recursive: true }); symlinkSync(target, join(at, "target"));
	const places = linkPlaces(w.env);
	assert.ok(places.includes("/tmp") && places.includes(join(w.home, ".herdr", "worktrees")) && places.includes(join(w.agent, "scratch")));
	await w.kept(target, /\.local\/share\/trial\/target links to it/, { places: places.filter((p) => p !== "/tmp") });
});

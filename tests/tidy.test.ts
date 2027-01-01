import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHygiene } from "../src/hygiene.ts";
import type { Session } from "../src/intercom/session.ts";
import { type CliDeps, run } from "../src/server/cli.ts";
import { usersOf } from "../src/server/tidy.ts";

// `cli.mjs tidy` (src/server/tidy.ts) deletes, so every folder here is one the test made below the temp root of its process (tests/setup.ts).

const ID = "01a2d25e-0000-7000-8000-000000000001", CHILD = "23473db6-0000-4000-8000-000000000002";
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=a@example.org", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** A build folder with one file in it. */
const build = (path: string) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "made.js"), "x".repeat(5000)); return path; };

/** A project with the caller's worktree `mine`, its child's `childs` and another session's `theirs`; `sessions` is who is live. */
function world(t: TestContext) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "tidy-"))), agent = join(home, ".pi", "agent"), main = join(home, "projects", "app"), stateDir = join(agent, "straw-boss"), trees = join(home, ".herdr", "worktrees", "app");
	const kids: ChildProcess[] = [];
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
	return { home, main, mine, childs, theirs, scratch, agent, stateDir, live, env, tidy, start, kept, given };
}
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
	const w = world(t), own = join(w.agent, "scratch", "window"), loose = build(join(w.scratch, "dist")), childs = build(join(w.childs, "target")), named = build(join(w.childs, "notes"));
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
	const signed = "Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by";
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

test("where processes cannot be read, and where an earlier call was cut off, it says so", async (t) => {
	const w = world(t), target = build(join(w.mine, "target"));
	await w.kept(target, /win32/, { users: (folders) => usersOf(folders, "win32") });
	const aside = join(w.mine, ".sb-tidy-target-77");
	build(aside); rmSync(target, { recursive: true });
	assert.match((await w.tidy([target])).out, /not there.*\.sb-tidy-target-77/);
	assert.equal((await w.tidy([aside])).code, 0);
	assert.ok(!existsSync(aside));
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
	const [kept, line, ...rest] = (await after(refused("rm -rf /w/a/target ../b/node_modules/ /w/notes")))!;
	assert.equal(kept, refused("rm -rf /w/a/target ../b/node_modules/ /w/notes"));
	assert.match(line!, /node '\/sb\/cli\.mjs' tidy \/w\/a\/target \.\.\/b\/node_modules\/$/);
	assert.ok(!line!.includes("\n") && rest.length === 0);
	assert.match((await after(refused("rm -rf run/target-web")))![1]!, /tidy run\/target-web$/);
	assert.equal(await after(refused("rm -rf /w/notes")), undefined);
	assert.equal(await after(refused("git clean -fdx target", "git.clean-force")), undefined);
	assert.equal(await after(refused("rm -rf /w/target"), { isError: false }), undefined);
	assert.equal(await after(refused("rm -rf /w/target"), { toolName: "read" }), undefined);
});

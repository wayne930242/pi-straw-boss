import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { run } from "../src/server/cli.ts";
import { formatWorktrees, scanWorktrees } from "../src/server/worktreeprune.ts";
import { startPrunes, worktreeScope } from "../src/server/worktreeprunedaily.ts";
import { slotOf } from "../src/server/record.ts";
import { parkRole, recordPath } from "../src/roles.ts";

const old = new Date(2020, 0, 1), now = new Date(2025, 0, 20, 6, 30).getTime();
function git(cwd: string, ...args: string[]) {
	return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Example", GIT_AUTHOR_EMAIL: "a@example.org", GIT_COMMITTER_NAME: "Example", GIT_COMMITTER_EMAIL: "a@example.org", GIT_AUTHOR_DATE: old.toISOString(), GIT_COMMITTER_DATE: old.toISOString() } }).trim();
}
function world(t: TestContext) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "prune-"))), root = join(home, ".herdr/worktrees"), repo = join(root, "example", "primary"), stateDir = join(home, "state");
	t.after(() => rmSync(home, { recursive: true, force: true })); mkdirSync(repo, { recursive: true }); mkdirSync(stateDir);
	git(repo, "init", "-q", "-b", "main"); writeFileSync(join(repo, "file"), "base"); writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules/\n*.private\nbin\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "base");
	const add = (name: string) => { const p = join(root, "example", name); git(repo, "worktree", "add", "-q", "-b", name, p); return p; };
	const age = (p: string, recent = "") => { for (const file of ["index", "HEAD"]) { const time = file === recent ? new Date(now - 1000) : old; utimesSync(join(git(p, "rev-parse", "--absolute-git-dir"), file), time, time); } };
	return { home, repo, add, age, stateDir, root, now: () => now, panes: async () => [], sessions: async () => [] };
}

test('F014: an otherwise removable branch stays until its car lands', async t => {
	const { main, scene } = await import('./car-scene.ts'), { SHA_A } = await import('./train-fixtures.ts');
	const w = world(t), p = w.add('ready'), train = await scene({ duty: {} }); t.after(() => train.w.done());
	const m = await main(train, 'author'); w.age(p);
	m.send(SHA_A, { branch: 'ready', todo: 'none', then: 'none', handoff: 'none' });
	await train.set('received', SHA_A); await train.tick();
	const scan = () => scanWorktrees({ ...w, now: train.w.now, slot: { dir: train.w.dir } });
	assert.equal((await scan()).skipped.find(r => r.path === p)?.reason, 'car on train');
	await train.set('landed', SHA_A); await train.tick(); assert.ok((await scan()).candidates.some(r => r.path === p));
});

test("the clean merged worktree of a parked main stays: its conversation cannot reopen without the folder", async t => {
	const w = world(t), p = w.add("parked"), file = join(w.home, "s_1.jsonl"); w.age(p); mkdirSync(join(w.stateDir, "roles"));
	const scan = () => scanWorktrees({ ...w, slot: { dir: w.stateDir } });
	assert.deepEqual((await scan()).candidates.map(r => r.branch), ["parked"]);
	writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ role: "main", workspace: "wA", tab: "t", pane: "p", file, at: now }));
	parkRole(w.stateDir, file, "p", now, { session: "s1", name: "Build", why: "CI", cwd: join(p, "sub"), until: now + 7_200_000, links: [], tickets: [] });
	assert.equal((await scan()).skipped.find(r => r.path === p)?.reason, "live");
});

test("CLI reports one clean idle merged worktree; each independent veto keeps a checkout", async (t) => {
	const w = world(t), ready = w.add("ready"); mkdirSync(join(ready, "dist")); writeFileSync(join(ready, "dist", "compiled"), "build"); w.age(ready);
	for (const name of ["staged", "unstaged", "untracked", "index", "HEAD-time", "pane", "foreground", "session", "diverged", "locked"]) {
		const p = w.add(name);
		if (name === "staged" || name === "unstaged") writeFileSync(join(p, "file"), "changed");
		if (name === "staged") git(p, "add", "file");
		if (name === "untracked") { git(p, "config", "status.showUntrackedFiles", "no"); writeFileSync(join(p, "draft"), "keep"); }
		if (name === "diverged") git(p, "commit", "-q", "--allow-empty", "-m", "unpublished");
		if (name === "locked") git(w.repo, "worktree", "lock", p);
		w.age(p, name === "HEAD-time" ? "HEAD" : name);
	}
	const recent = w.add("commit-time"); execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=a@example.org", "commit", "--allow-empty", "-qm", "recent"], { cwd: recent, env: { ...process.env, GIT_COMMITTER_DATE: new Date(now).toISOString() } });
	// A new commit merged in the base, with old index and HEAD mtimes. Use its timestamp as the inspection clock.
	git(w.repo, "merge", "--ff-only", "commit-time"); w.age(recent);
	const p = (name: string) => join(w.root, "example", name), pane = { pane_id: "p", tab_id: "t", cwd: p("pane"), foreground_cwd: join(p("foreground"), "sub") };
	let out = "";
	const code = await run(["worktrees", "prune", "--json"], { stateDir: w.stateDir, env: { ...process.env, HOME: w.home, HERDR_SOCKET_PATH: undefined, HERDR_SESSION: undefined }, ctx: { now: w.now }, herdrCli: async () => JSON.stringify({ result: { panes: [pane] } }), pruneSessions: async () => [{ id: "s", cwd: join(p("session"), "sub") }], out: s => { out += s; }, err: () => {} });
	assert.equal(code, 0); assert.deepEqual(JSON.parse(out).candidates.map((r: { branch: string }) => r.branch), ["ready"]);
	const { scanWorktrees } = await import("../src/server/worktreeprune.ts");
	const report = await scanWorktrees({ ...w, panes: async () => [pane], sessions: async () => [{ id: "s", cwd: join(p("session"), "sub") }] });
	assert.deepEqual(report.candidates.map(row => row.branch).sort(), ["ready"]);
	const reasons = Object.fromEntries(report.skipped.map(row => [basename(row.path), row.reason]));
	assert.deepEqual(reasons, { primary: "main checkout", "commit-time": "recent", staged: "dirty", unstaged: "dirty", untracked: "dirty", index: "recent", "HEAD-time": "recent", pane: "live", foreground: "live", session: "live", diverged: "unmerged", locked: "locked" });
	assert.ok(existsSync(ready));
});

test("ignored files outside rebuildable directories veto apply, report five examples and count their latest mtime", async t => {
	const w = world(t), p = w.add("private");
	for (const name of ["a.private", "b.private", "c.private", "d.private", "e.private", "f.private"]) { const file = join(p, name); writeFileSync(file, "local only"); const stamp = name === "f.private" ? new Date(now - 1000) : old; utimesSync(file, stamp, stamp); }
	const named = w.add("file-not-directory"); writeFileSync(join(named, "bin"), "local only"); w.age(named); w.age(p);
	const report = await scanWorktrees(w, true), row = report.skipped.find(r => r.path === p);
	assert.equal(row?.reason, "ignored files"); assert.equal(row?.ignoredPaths?.length, 5); assert.equal(row?.lastActivity, new Date(now - 1000).toISOString());
	for (const name of row.ignoredPaths!) assert.ok(formatWorktrees(report).includes(name));
	assert.equal(report.skipped.find(r => r.path === named)?.reason, "ignored files"); assert.deepEqual(report.removed, []);
});

test("ignored nested repos survive even below allowlisted directories, for both .git files and directories", async t => {
	const w = world(t), allowed = w.add("ok"); mkdirSync(join(allowed, "app/node_modules/pkg"), { recursive: true }); writeFileSync(join(allowed, "app/node_modules/pkg/file"), "compiled"); w.age(allowed);
	for (const kind of ["file", "directory"]) { const p = w.add(kind), nested = join(p, "app/node_modules/pkg/repo"); mkdirSync(nested, { recursive: true }); if (kind === "file") writeFileSync(join(nested, ".git"), "gitdir: elsewhere"); else git(nested, "init", "-q"); w.age(p); }
	const report = await scanWorktrees(w); assert.deepEqual(report.candidates.map(c => c.branch), ["ok"]);
	for (const branch of ["file", "directory"]) { const row = report.skipped.find(r => r.branch === branch); assert.equal(row?.reason, "ignored nested repo"); assert.ok(row?.ignoredPaths?.some(p => p.includes("node_modules"))); }
});

function scheduled(t: TestContext, w: ReturnType<typeof world>, time: () => number) {
	const log: string[] = [], env = { HOME: w.home }, slot = slotOf(w.stateDir, env);
	let tick: (() => Promise<void>) | undefined, interval: number | undefined;
	const handle = startPrunes({ ...w, slot, env, now: time, workspaces: async () => [], log: (event, facts) => { if (event === "worktree-prune") log.push(JSON.stringify(facts)); } }, (fn: () => Promise<void>, ms: number) => { tick = fn; interval = ms; return () => {}; });
	t.after(handle.stop); return { log, slot, interval, tick: async () => { assert.ok(tick, "a periodic worktree check was armed"); await tick(); }, first: handle.first };
}
test("15-minute checks catch a wake after 06:30, once per date and never before 06:30", async t => {
	const w = world(t); let time = now - 60_000; const s = scheduled(t, w, () => time); await s.first;
	assert.equal(s.interval, 15 * 60_000); await s.tick(); assert.deepEqual(s.log, []);
	time = now + 6 * 3_600_000; await s.tick(); await s.tick(); assert.equal(s.log.length, 1); assert.ok(existsSync(join(w.stateDir, "worktrees/2025-01-20.json")));
	time = now + 86_400_000; await s.tick(); assert.equal(s.log.length, 2);
});
test("secondary Herdr skip names the state path in the daily file and its single log line", async t => {
	const w = world(t), secondary = join(w.stateDir, "servers/0123456789abcdef"); mkdirSync(secondary, { recursive: true });
	const s = scheduled(t, w, w.now); await s.first; const reason = `skipped: secondary Herdr server state found at ${secondary}`;
	assert.throws(() => worktreeScope(s.slot), e => e instanceof Error && e.message === reason);
	await s.tick(); const file = JSON.parse(readFileSync(join(w.stateDir, "worktrees/2025-01-20.json"), "utf8")); assert.deepEqual(file.problems, [reason]); assert.ok(s.log.length === 1 && s.log[0]!.includes(reason));
});

test("initialized submodules are listed separately; a tracked upstream is gone only when its local ref goes", async (t) => {
	const w = world(t), module = w.add("module"); git(module, "-c", "protocol.file.allow=always", "submodule", "add", "-q", w.repo, "lib"); git(module, "commit", "-qam", "add library"); git(w.repo, "merge", "--ff-only", "module"); w.age(module);
	const p = w.add("topic"); git(p, "commit", "--allow-empty", "-qm", "new"); git(p, "remote", "add", "origin", w.repo); git(p, "update-ref", "refs/remotes/origin/topic", "HEAD"); git(p, "branch", "--set-upstream-to=origin/topic"); w.age(p);
	const { scanWorktrees } = await import("../src/server/worktreeprune.ts");
	const first = await scanWorktrees(w); assert.deepEqual(first.candidates, []); assert.equal(first.skipped.find(r => r.path === module)?.reason, "submodules");
	git(p, "update-ref", "-d", "refs/remotes/origin/topic"); assert.deepEqual((await scanWorktrees(w)).candidates.map(r => r.branch), ["topic"]);
});

test("origin/HEAD wins over local main; master is the fallback when neither exists", async (t) => {
	const w = world(t), p = w.add("topic"); git(p, "commit", "--allow-empty", "-qm", "topic"); git(w.repo, "update-ref", "refs/remotes/origin/stable", "main"); git(w.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable"); git(w.repo, "merge", "--ff-only", "topic"); w.age(p);
	const { scanWorktrees } = await import("../src/server/worktreeprune.ts");
	assert.deepEqual((await scanWorktrees(w)).candidates, []);
	git(w.repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD"); git(w.repo, "branch", "-m", "master");
	assert.deepEqual((await scanWorktrees(w)).candidates.map(c => c.branch), ["topic"]);
});

test("an incomplete core list stops worktree pruning, including at the final recheck", async t => {
	const w = world(t), p = w.add("idle"); w.age(p);
	for (const coreRead of ["never", "stale", "partial"]) {
		const report = await scanWorktrees({ ...w, panes: async () => Object.assign([], { coreRead }) });
		assert.match(report.problems.join(), /incomplete core/); assert.deepEqual(report.candidates, []);
	}
	let reads = 0;
	const report = await scanWorktrees({ ...w, panes: async () => Object.assign([], { coreRead: ++reads === 1 ? "ok" : "partial" }) }, true);
	assert.match(report.failures[0]?.reason ?? "", /incomplete core/); assert.ok(existsSync(p));
});

test("apply fails closed when live data is unavailable or a pane arrives after inspection", async (t) => {
	const w = world(t), p = w.add("idle"); w.age(p); const { scanWorktrees } = await import("../src/server/worktreeprune.ts");
	const offline = await scanWorktrees({ ...w, sessions: async () => { throw new Error("broker unavailable"); } }, true);
	assert.deepEqual(offline.problems, ["broker unavailable"]); assert.ok(existsSync(p));
	let reads = 0; const busy = await scanWorktrees({ ...w, panes: async () => ++reads === 1 ? [] : [{ pane_id: "new", tab_id: "one", cwd: p }] }, true);
	assert.deepEqual(busy.removed, []); assert.equal(busy.failures[0]?.reason, "recheck: live"); assert.ok(existsSync(p));
});

test("apply uses only safe git removal and reports a branch deletion refusal", async (t) => {
	const w = world(t); w.age(w.add("merged")); const p = w.add("unmerged"); git(p, "commit", "--allow-empty", "-qm", "save me"); git(p, "remote", "add", "origin", w.repo); git(p, "config", "branch.unmerged.remote", "origin"); git(p, "config", "branch.unmerged.merge", "refs/heads/unmerged"); w.age(p);
	const { scanWorktrees, pruneGit } = await import("../src/server/worktreeprune.ts"); const seen: string[][] = [];
	const r = await scanWorktrees({ ...w, git: (cwd, args) => { seen.push(args); return pruneGit(cwd, args); } }, true);
	assert.equal(seen.some(args => args.includes("--force") || args.includes("-D") || args.includes("-f") || args.includes("fetch")), false);
	assert.equal(seen.filter(a => a.includes("remove")).length, 2); assert.equal(seen.filter(a => a.includes("branch") && a.includes("-d")).length, 2);
	assert.deepEqual(r.failures.map(f => f.branch), ["unmerged"]); assert.ok(!existsSync(p)); assert.ok(git(w.repo, "rev-parse", "refs/heads/unmerged"));
});

test("daily config defaults to report, keeps 14 local dates, never removes unrelated files, and off writes nothing", async (t) => {
	const w = world(t), p = w.add("idle"); w.age(p); const dir = join(w.stateDir, "worktrees"); mkdirSync(dir);
	for (const file of ["2025-01-06.json", "2025-01-07.json", "notes.json"]) writeFileSync(join(dir, file), "{}");
	const { dailyPrune } = await import("../src/server/worktreeprunedaily.ts"); await dailyPrune(w);
	const report = JSON.parse(readFileSync(join(dir, "2025-01-20.json"), "utf8")); assert.equal(report.candidates[0].branch, "idle"); assert.ok(existsSync(p)); assert.ok(!existsSync(join(dir, "2025-01-06.json"))); assert.ok(existsSync(join(dir, "2025-01-07.json"))); assert.ok(existsSync(join(dir, "notes.json")));
	writeFileSync(join(w.stateDir, "config.json"), JSON.stringify({ worktrees: { prune: "off" } })); await dailyPrune({ ...w, now: () => now + 86_400_000 }); assert.ok(!existsSync(join(dir, "2025-01-21.json")));
	writeFileSync(join(w.stateDir, "config.json"), JSON.stringify({ worktrees: { prune: "apply" } })); await dailyPrune({ ...w, now: () => now + 86_400_000 }); assert.ok(!existsSync(p)); assert.deepEqual(JSON.parse(readFileSync(join(dir, "2025-01-21.json"), "utf8")).removed, [p]);
});

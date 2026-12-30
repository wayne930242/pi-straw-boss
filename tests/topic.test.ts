import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, test } from "node:test";
import { World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";
import { covers, entryName, targetName, deriveTopic, followNames, narrowTopic, pathsIn, readTopic, repoAt, revOf, topicCovers, topicScoped, TopicConflict, topicsDir, withTopicLock, writeTopic, type Topic } from "../src/topic.ts";
import { towerTopic } from "../src/topictower.ts";
import { realDisk } from "../src/procs/worktree.ts";
import { routeCovered, routeMatch, routeNotice } from "../src/server/topicroute.ts";

// A main's topic (docs/specs/2026-11-30-topic-mains.md): the store, the repository identity, the migration of a main without one, boss_topic (reword and narrow, never widen), and the tower's records
// (tower_topic, boss_open_main's topic). The tower decides topics (the boss, relayed 2026-11-29); a promotion only proposes one.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");

test("a linked worktree is the repository it belongs to: an entry of the main checkout covers it, an app folder covers only itself, and a bare name covers the repository of that folder name", () => {
	const r = repos();
	assert.equal(repoAt(join(r.wt, "src"))?.repo, r.sb);
	assert.equal(repoAt(join(r.wt, "src"))?.rel, "src");
	assert.ok(covers(r.sb, join(r.wt, "src")), "the repository covers its worktree");
	assert.ok(!covers(r.sb, r.ttt), "another repository is not covered");
	assert.ok(covers(join(r.sb, "apps", "fe2"), join(r.sb, "apps", "fe2", "x")), "an app folder covers what is below it");
	assert.ok(!covers(join(r.sb, "apps", "fe2"), join(r.sb, "src")), "and nothing else of its repository");
	assert.ok(covers("pi-straw-boss", r.wt) && covers("ttt/apps/fe2", join(r.ttt, "apps", "fe2")) && !covers("ttt/apps/fe2", r.ttt), "names and name/app");
	assert.ok(covers(r.plain, join(r.plain, "a")) && !covers(r.plain, r.sb), "a folder in no checkout covers what is below it");
	assert.ok(routeCovered({ repos: [r.sb] }, "pi-straw-boss") && routeCovered({ repos: ["ttt"] }, r.ttt) && !routeCovered({ repos: ["ttt"] }, r.sb), "a route by name or by path");
	// F003: one way only, the topic covers the route: an app topic covers its app, never the whole repository, by name or by path.
	assert.ok(routeCovered({ repos: ["ttt"] }, "ttt/apps/fe2") && routeCovered({ repos: [r.ttt] }, "ttt/apps/fe2"), "a repository covers its app");
	assert.ok(!routeCovered({ repos: ["ttt/apps/fe2"] }, "ttt") && !routeCovered({ repos: [join(r.ttt, "apps", "fe2")] }, "ttt") && !routeCovered({ repos: [join(r.ttt, "apps", "fe2")] }, r.ttt), "an app topic does not cover the repository");
	assert.ok(routeCovered({ repos: [join(r.ttt, "apps", "fe2")] }, "ttt/apps/fe2") && !routeCovered({ repos: ["ttt/apps/fe2"] }, "ttt/apps/web"), "the same app, and not another");
});

test("origin name covers a differently named clone and its linked worktree without changing repository identity", (t) => {
	const { root, common, linked } = linkedModuleFixture(t, "");
	const clone = join(root, "project"), file = join(common, "config");
	let reads = 0;
	const disk = { ...realDisk, read(p: string) { if (p.endsWith("/config")) reads++; return realDisk.read(p); } };
	for (const url of ["git@git.example:group/Ai-Eval.git", "https://git.example/nested/AI-EVAL.git", "ssh://git@git.example:22/ai-eval"]) {
		writeFileSync(file, `[remote "origin"]\n URL = "${url}" ; note\n`);
		const before = reads;
		for (const path of [clone, linked]) {
			assert.ok(covers("ai-eval/app", join(path, "app/src"), disk), url);
			assert.ok(!covers("ai-eval/app", path, disk));
			assert.ok(covers("project", path, disk) && covers(clone, path, disk));
			assert.equal(repoAt(path)!.repo, repoAt(clone)!.root);
			assert.equal(entryName(path), "project");
		}
		assert.equal(reads - before, 1);
	}
	for (const config of ['[remote "upstream"]\nurl = git@host:ai-eval.git', '[remote "origin"]\nurl = garbage/ai-eval.git', '[remote "origin"]\nurl = "https://host/ai-eval.git', '']) {
		writeFileSync(file, config);
		assert.ok(!covers("ai-eval", linked, disk) && covers("project", linked, disk));
	}
});

for (const configured of [false, true]) test(`submodule worktrees use the submodule checkout (core.worktree: ${configured})`, (t) => {
	const temp = mkdtempSync(join(tmpdir(), "sb-submodule-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const parent = join(temp, "moldplan-center"), name = "moldplan-framework";
	const checkout = join(parent, "apps", name), linked = join(temp, "feature");
	const common = join(parent, ".git/modules/apps", configured ? "custom-id" : name), admin = join(common, "worktrees/feature");
	for (const dir of [admin, checkout, linked]) mkdirSync(dir, { recursive: true });
	if (configured) writeFileSync(join(common, "config"), `[core]\n\tworktree = "${relative(common, checkout)}"\n`);
	writeFileSync(join(checkout, ".git"), `gitdir: ${relative(checkout, common)}\n`);
	writeFileSync(join(linked, ".git"), `gitdir: ${admin}\n`);
	writeFileSync(join(admin, "gitdir"), `${join(linked, ".git")}\n`);
	for (const path of [linked, checkout]) {
		assert.equal(entryName(path), name);
		assert.equal(targetName(join(path, "src")), `${name}/src`);
		for (const entry of [name, checkout]) assert.ok(covers(entry, path), entry);
		for (const entry of [parent, "moldplan-center", "apps"]) assert.ok(!covers(entry, path), entry);
	}
	let walks = 0, reads = 0;
	const gitfile = join(repoAt(linked)!.root, ".git");
	const counted = { ...realDisk, kind(p: string) { if (p === gitfile) walks++; return realDisk.kind(p); }, read(p: string) { if (p.endsWith("/config")) reads++; return realDisk.read(p); } };
	assert.ok(topicCovers({ repos: ["first", "second", name] }, linked, counted));
	assert.equal(walks, 1);
	if (configured) {
		assert.ok(covers(name, linked, counted));
		assert.equal(reads, 1);
		writeFileSync(join(common, "config"), "[core]\nworktree = /different-checkout\n");
		assert.ok(!covers(name, linked, counted));
		assert.equal(reads, 2);
	}
	assert.equal(entryName(name), name);
});

function linkedModuleFixture(t: { after(fn: () => void): void }, layout: string) {
	const root = mkdtempSync(join(tmpdir(), "sb-module-layout-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const common = join(root, "project/.git", layout), admin = join(common, "worktrees/feature"), linked = join(root, "feature");
	for (const dir of [admin, linked]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(linked, ".git"), `gitdir: ${admin}\n`);
	writeFileSync(join(admin, "gitdir"), `${join(linked, ".git")}\n`);
	return { root, common, linked };
}

test("a linked superproject owns its own submodule checkout", (t) => {
	const { root, common, linked } = linkedModuleFixture(t, "worktrees/outer/modules/apps/module-id");
	const checkout = join(root, "outer-checkout/apps/framework");
	mkdirSync(checkout, { recursive: true });
	writeFileSync(join(checkout, ".git"), `gitdir: ${common}\n`);
	writeFileSync(join(common, "config"), `[core]\nworktree = ${relative(common, checkout)}\n`);
	assert.equal(entryName(linked), "framework");
	assert.ok(covers(checkout, linked));
});

test("nested submodule fallback uses checkout paths rather than admin directories", (t) => {
	const { root, common, linked } = linkedModuleFixture(t, "modules/apps/framework/modules/libs/leaf");
	const checkout = join(root, "project/apps/framework/libs/leaf");
	mkdirSync(checkout, { recursive: true });
	writeFileSync(join(checkout, ".git"), `gitdir: ${common}\n`);
	assert.ok(covers(checkout, linked));
});

for (const setting of ["worktree", 'worktree = "unterminated']) test(`unusable core.${setting} falls back to the submodule checkout`, (t) => {
	const { root, common, linked } = linkedModuleFixture(t, "modules/apps/framework");
	const checkout = join(root, "project/apps/framework");
	mkdirSync(checkout, { recursive: true });
	writeFileSync(join(checkout, ".git"), `gitdir: ${common}\n`);
	writeFileSync(join(common, "config"), `[core]\n${setting}\n`);
	assert.ok(covers(checkout, linked));
	assert.equal(entryName(linked), "framework");
});

test("the paths a command or an anchor names: absolute and ~ words, and the folder after cd, -C, --prefix and --dir; a relative word is the caller's own folder", () => {
	assert.deepEqual(pathsIn("cd /w/ttt && npm test", "/here"), ["/w/ttt"]);
	assert.deepEqual(pathsIn("git -C ../ttt status; npm --prefix=/w/x run check", "/w/sb"), ["/w/ttt", "/w/x"]);
	assert.deepEqual(pathsIn("npm test -- tests/a.test.ts", "/w/sb"), []);
	assert.deepEqual(pathsIn("curl https://x.example/a $HOME/y", "/w/sb"), []);
});

test("a derived topic keeps the repositories the main already works in: its folder and its open todos' anchors; a completed todo's do not count", () => {
	const r = repos();
	const t = deriveTopic({ session: "s1", name: "sb + ttt", cwd: r.wt, paths: [join(r.ttt, "src"), r.wt], now: 1 });
	assert.deepEqual([t.by, t.name, t.repos], ["derived", "sb + ttt", [r.sb, r.ttt]]);
	assert.match(t.scope, /provisional/);
	assert.equal(deriveTopic({ session: "s1", tab: "work", cwd: r.plain, now: 1 }).name, "main of work");
	assert.deepEqual(deriveTopic({ session: "s1", cwd: r.plain, now: 1 }).repos, [r.plain]);
});

test("the store: a topic file is named for its session, a derivation never replaces the tower's record, and a file that fails the check is none", () => {
	const dir = topicsDir(mkdtempSync(join(tmpdir(), "sb-topics-")));
	const tower: Topic = { v: 1, session: "s1", name: "sb", scope: "sb releases", repos: ["/w/sb"], by: "tower", at: 1, tower: "sb-tower-wa" };
	writeTopic(dir, tower);
	assert.deepEqual(writeTopic(dir, { ...tower, name: "derived", by: "derived" }, { exclusive: true }), tower, "the derivation finds the record and stands down");
	assert.deepEqual(readTopic(dir, "s1"), tower);
	writeFileSync(join(dir, "s2.json"), JSON.stringify({ ...tower, session: "s2", repos: [] }));
	assert.equal(readTopic(dir, "s2"), undefined);
	assert.throws(() => writeTopic(dir, { ...tower, name: "x".repeat(41) }), /at most 40/);
	assert.throws(() => writeTopic(dir, { ...tower, repos: ["../up"] }), /neither an absolute path nor a repository name/);
	assert.throws(() => writeTopic(dir, { ...tower, session: "a:b" }), /no id a topic file can be named for/);
});

test("narrowing keeps within the topic: a reworded name, an app folder of a repository it has, a subset; a repository it lacks is a widening, which it may not do", () => {
	const r = repos(), t: Topic = { v: 1, session: "s1", name: "sb", scope: "sb", repos: [r.sb, "ttt"], by: "tower", at: 1 };
	const narrowed = narrowTopic(t, { name: "sb tower", repos: [join(r.sb, "apps", "fe2"), "ttt"] }, 2);
	assert.ok("topic" in narrowed && narrowed.topic.name === "sb tower" && narrowed.topic.narrowed === 2 && narrowed.topic.by === "tower");
	assert.deepEqual(narrowTopic(t, { repos: [r.sb, join(r.root, "other")] }, 2), { widens: [join(r.root, "other")] });
	assert.deepEqual(narrowTopic(t, { repos: ["evals"] }, 2), { widens: ["evals"] });
	assert.ok(topicCovers(t, join(r.ttt, "x")), "a name entry covers its repository");
});

/** A promoted main of workspace Alpha working in `cwd`. */
async function mainIn(cwd: string, id = "main-1", name = "sb main") {
	const a = world.agent({ id, name, pane: "wA:p1", tab: "wA:t1" });
	a.cwd = cwd;
	await a.start();
	await a.promote();
	return a;
}

test("migration: a main with no topic keeps working; sb derives a provisional topic from its name and folder at its next turn, the board flags it, and boss_topic shows it", async () => {
	const r = repos();
	const a = await mainIn(r.wt);
	assert.equal(readTopic(topicsDir(world.stateDir), "main-1"), undefined, "nothing before a turn");
	await a.run();
	const t = readTopic(topicsDir(world.stateDir), "main-1")!;
	assert.deepEqual([t.by, t.name, t.repos], ["derived", "sb main", [r.sb]]);
	for (const filter of [{repo:"pi-straw-boss"}, {topic:"SB main"}]) {
		const q = (await a.tool("board_read", {level:"query", ...filter})).details as {local: {main:string}[]};
		assert.deepEqual(q.local.map(row => row.main), ["sb main"]);
	}
	const board = (await a.tool("board_read", { level: "detail", name: "sb main" })).details as { local: { main: string; topic?: { name: string; repos: string[]; provisional?: string } }[] };
	assert.deepEqual(board.local.find((x) => x.main === "sb main")?.topic, { name: "sb main", scope: t.scope, repos: ["pi-straw-boss"], provisional: "derived" });
	assert.ok(a.active?.includes("boss_topic"), "boss_topic is active for a main");
	assert.match(a.tools.get("boss_topic")!.description, /Workers, worktrees and todos outside it proceed with a notice\./, "the description names the notice");
	assert.match(textOf(await a.tool("boss_topic", {})), /Your topic: «sb main» \(pi-straw-boss\) \[provisional: derived\].*call_tower why blocked/);
});

test("a derived topic never takes pi-intercom's stand-in name, and follows the main's name from its first one on; a name the main worded itself stays", async () => {
	const r = repos(), a = await mainIn(r.wt), dir = topicsDir(world.stateDir), name = () => readTopic(dir, "main-1")!.name, rename = (to: string) => { a.name = to; return a.fire("session_info_changed", { name: to }); };
	assert.match(deriveTopic({ session: "s1", name: "subagent-chat-01a2bc1a", tab: "api", cwd: r.sb, now: 1 }).name, /^main of api$/);
	a.name = "subagent-chat-main-1"; await a.run();
	assert.doesNotMatch(name(), /subagent-chat/);
	await rename("Patreon 公告與 Discord 通知"); assert.equal(name(), "Patreon 公告與 Discord 通知", "its first name");
	a.name = "Patreon posts"; await a.run(); assert.equal(name(), "Patreon posts", "a later rename, at its next turn");
	await a.tool("boss_topic", { name: "posts" }); await rename("Something else"); await a.run(); assert.equal(name(), "posts");
});

test("topics follow the names sb knows: a stand-in heals, also with no name known; a tower's, a proposed and a reworded topic stay, and the file keeps its age", () => {
	const dir = topicsDir(mkdtempSync(join(tmpdir(), "sb-topics-"))), id = (n: number) => `01a2bc1${n}-f4c0-7397-ad01-8192c131fdd7`, bad = "subagent-chat-01a2bc1a";
	const put = (n: number, by: Topic["by"], name: string, more: Partial<Topic> = {}) => writeTopic(dir, { v: 1, session: id(n), name, scope: "x", repos: ["/w/sb"], by, at: 5, ...more });
	put(1, "derived", bad); put(2, "derived", "old name"); put(3, "tower", "releases"); put(4, "proposed", "posts"); put(5, "derived", "posts", { narrowed: 6 }); put(6, "derived", bad); put(7, "derived", "kept"); put(8, "derived", bad, { narrowed: 6 }); put(9, "derived", bad, { narrowed: 6 });
	followNames(dir, new Map([[id(1), "Patreon"], [id(2), "new name"], [id(3), "x3"], [id(4), "x4"], [id(5), "x5"], [id(6), bad], [id(7), id(7).slice(0, 8)], [id(8), "x8"]]));
	const got = (n: number) => readTopic(dir, id(n))!;
	assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => got(n).name), ["Patreon", "new name", "releases", "posts", "posts", "main of 01a2bc16", "kept", "x8"]);
	assert.equal(got(9).name, bad, "narrowed, and no name known yet"); followNames(dir, new Map([[id(9), "x9"]])); assert.equal(got(9).name, "x9", "so its first name still reaches it");
	assert.deepEqual([got(1).at, got(1).by, got(1).repos], [5, "derived", ["/w/sb"]]);
	const rev = got(1).rev; followNames(dir, new Map([[id(1), "Patreon"]])); assert.equal(got(1).rev, rev, "nothing to change, nothing written");
});

test("a tower that confirms a topic derived under the stand-in name records the main's own name", async () => {
	const r = repos(), a = await mainIn(r.wt), dir = topicsDir(world.stateDir);
	writeTopic(dir, { v: 1, session: "main-1", name: "subagent-chat-main-1", scope: "x", repos: [r.sb], by: "derived", at: 1 });
	const net = { sessions: await world.broker.sessionList(), ps: world.herdr.panes } as unknown as Parameters<typeof towerTopic>[0]["net"];
	assert.equal(towerTopic({ dir, net, workspace: "wA", tower: "t", now: 2 }, { main: a.id, why: "confirmed" }).details.name, "sb main");
});

test("boss_topic rewords and narrows the topic, and refuses a widening with the call_tower args that ask the tower; a member has no topic", async () => {
	const r = repos();
	const a = await mainIn(r.wt);
	await a.run();
	assert.match(textOf(await a.tool("boss_topic", { name: "sb tower", scope: "tower and releases" })), /Your topic is now «sb tower» \(pi-straw-boss\).*: tower and releases/);
	await assert.rejects(a.tool("boss_topic", { repos: [r.sb, r.ttt] }), (e: Error) => {
		assert.match(e.message, /Only the tower widens a topic, and .*ttt is outside yours/);
		assert.deepEqual(JSON.parse(e.message.split("call_tower ")[1]!), { why: "blocked", reply: true, message: `widen my topic to take ${r.ttt}: <why>` });
		return true;
	});
	assert.deepEqual(readTopic(topicsDir(world.stateDir), "main-1")?.repos, [r.sb], "nothing widened");
	const b = world.agent({ id: "member-1", name: "helper", pane: "wA:p2", tab: "wA:t1" });
	await b.start();
	await assert.rejects(b.tool("boss_topic", {}), /Only a tab's main has a topic/);
});

test("the tower records topics: tower_topic confirms a provisional one, widens it, and words what it did; another workspace's main is refused", async () => {
	const r = repos();
	const a = await mainIn(r.wt);
	await a.run();
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const confirmed = await tower.tool("tower_topic", { main: "sb main", why: "routed sb work" });
	assert.match(textOf(confirmed), /Recorded the topic of sb main \(main-1\): «sb main» \(pi-straw-boss\)\./);
	assert.equal(readTopic(topicsDir(world.stateDir), "main-1")?.by, "tower");
	const widened = await tower.tool("tower_topic", { main: "main-1", repos: [r.sb, "ttt"], why: "route from main ttt-fix: the boss put ttt here" });
	assert.match(textOf(widened), /Widened the topic of sb main/);
	assert.deepEqual((widened.details as { widened: string[] }).widened, ["ttt"]);
	assert.deepEqual(readTopic(topicsDir(world.stateDir), "main-1"), { v: 1, session: "main-1", name: "sb main", scope: readTopic(topicsDir(world.stateDir), "main-1")!.scope, repos: [r.sb, "ttt"], by: "tower", at: readTopic(topicsDir(world.stateDir), "main-1")!.at, tower: "tower-wA", why: "route from main ttt-fix: the boss put ttt here", rev: 2 }, "the third write of its file");
	await assert.rejects(tower.tool("tower_topic", { main: "nobody", why: "x" }), /No main of this workspace matches "nobody"; its mains: sb main \(main-1\)/);
	const towers = (await tower.tool("tower_list")).details as { towers: { tabs: { main: string | null; topic?: string }[] }[] };
	assert.equal(towers.towers.flatMap((t) => t.tabs).find((t) => t.main === "sb main")?.topic, "«sb main» (pi-straw-boss, ttt)");
});

test("a tower may record a first list without explicitly removing a cwd that was never recorded", async () => {
	await mainIn(repos().wt);
	world.herdr.pane("wA:p1").cwd = "/checkout";
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	assert.equal(readTopic(topicsDir(world.stateDir), "main-1"), undefined);
	await tower.tool("tower_topic", { main: "main-1", scope: "handbook", repos: ["notes"], why: "first assignment" });
	assert.deepEqual(readTopic(topicsDir(world.stateDir), "main-1")?.repos, ["notes"]);
});

test("tower_topic keeps or removes a stored app by the displayed name, without widening the app to its repo", async () => {
	const r = repos(), folder = join(r.ttt, "apps", "web"), dir = topicsDir(world.stateDir);
	mkdirSync(folder, { recursive: true });
	await mainIn(r.wt);
	const before = writeTopic(dir, { v: 1, session: "main-1", name: "docs", scope: "app docs", repos: [folder], by: "tower", at: 1 });
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const change = (args: Record<string, unknown>) => tower.tool("tower_topic", { main: before.session, why: "assign notes", ...args });
	const display = entryName(folder);
	assert.equal(display, "ttt/apps/web");
	await change({ repos: [display, "notes"] });
	const kept = readTopic(dir, before.session)!;
	assert.deepEqual(kept.repos, [folder, "notes"]);
	for (const path of [folder, join(folder, "src"), r.ttt, join(r.ttt, "apps", "fe2")]) assert.equal(topicCovers(kept, path), topicCovers(before, path));
	await change({ repos: ["notes"], removeRepos: [display] });
	assert.deepEqual(readTopic(dir, before.session)?.repos, ["notes"]);
});

test("a shared display label never picks a checkout; a literal legacy entry still round-trips", async () => {
	const r = repos(), twin = join(r.root, "second", "ttt"), dir = topicsDir(world.stateDir);
	mkdirSync(join(twin, ".git"), { recursive: true });
	await mainIn(r.wt);
	const legacy = "core/apps/reader", initial = writeTopic(dir, { v: 1, session: "main-1", name: "docs", scope: "app docs", repos: [r.ttt, twin, legacy], by: "tower", at: 1 });
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const change = (args: Record<string, unknown>) => tower.tool("tower_topic", { main: initial.session, why: "assign notes", ...args });
	await assert.rejects(change({ repos: ["ttt", legacy] }), /several.*stored.*verbatim/i);
	await assert.rejects(change({ repos: [legacy], removeRepos: ["ttt"] }), /several.*stored.*verbatim/i);
	assert.deepEqual(readTopic(dir, initial.session), initial);
	await change({ repos: [legacy], removeRepos: [r.ttt, twin] });
	assert.deepEqual(readTopic(dir, initial.session)?.repos, [legacy]);
});

test("tower_topic refuses ambiguous new relative paths and explains both repository and subfolder readings", async () => {
	const r = repos(), a = await mainIn(r.wt);
	await a.run();
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	await assert.rejects(tower.tool("tower_topic", { main: "main-1", repos: [r.sb, "apps/editor"], why: "edit the guide" }), /write the repo name, e.g. editor.*subfolder of apps.*absolute path.*verbatim/i);
	// A legacy entry means the app inside its repository, never a grant on a different repository named for its last segment.
	assert.equal(entryName("ttt/apps/fe2"), "ttt/apps/fe2");
	assert.ok(covers("ttt/apps/fe2", join(r.ttt, "apps/fe2")) && !covers("apps/ttt", r.ttt));
});

for (const defect of ["annotation", "implicit removal"]) test(`tower_topic refuses ${defect} without changing the stored revision`, async () => {
	const r = repos(), a = await mainIn(r.wt);
	await a.run();
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const update = (args: Record<string, unknown>) => tower.tool("tower_topic", { main: "main-1", why: "request from the editor", ...args });
	const dir = topicsDir(world.stateDir), before = readTopic(dir, "main-1");
	if (defect === "annotation") {
		for (const entry of [r.ttt + " (review only)", "notes (review only)"]) await assert.rejects(update({ repos: [r.sb, entry] }), /scope/i);
	} else {
		await assert.rejects(update({ repos: ["notes"] }), /removeRepos/);
		await assert.rejects(update({ repos: ["notes"], removeRepos: ["unrelated"] }), /removeRepos/);
	}
	assert.deepEqual(readTopic(dir, "main-1"), before);
	await update({ repos: ["notes"], removeRepos: [r.sb] });
	assert.deepEqual(readTopic(dir, "main-1")?.repos, ["notes"]);
});

test("a promotion proposes a topic, flagged provisional; it never replaces the tower's record", async () => {
	const r = repos();
	const a = world.agent({ id: "main-1", name: "evals", pane: "wA:p1", tab: "wA:t1" });
	a.cwd = r.ttt;
	await a.start();
	const promoted = await a.tool("boss_promote", { topic: { name: "box 2 evals", scope: "evals on box 2", repos: [r.ttt] } });
	assert.match(textOf(promoted), /Proposed topic «box 2 evals»: the tower records it/);
	assert.deepEqual([readTopic(topicsDir(world.stateDir), "main-1")?.by, readTopic(topicsDir(world.stateDir), "main-1")?.name], ["proposed", "box 2 evals"]);
});

test("boss_open_main records the tower's topic for the main it opens, before the handoff, which names it; without one, the label and the folder it opens in", async () => {
	world.autoMains({}, (pane) => `opened-${pane.pane_id.replace(/:/g, "-")}`);
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const sender = world.agent({ id: "sender-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1" });
	await sender.start();
	await sender.promote();
	const r = repos();
	const opened = await tower.tool("boss_open_main", { request: "fix ttt", sender: "docs-main", label: "ttt", topic: { name: "ttt fixes", scope: "ttt and pi-team-work", repos: [r.ttt, "pi-team-work"] } });
	const id = (opened.details as { main: string }).main, t = readTopic(topicsDir(world.stateDir), id)!;
	assert.deepEqual([t.by, t.name, t.scope, t.repos, t.tower], ["tower", "ttt fixes", "ttt and pi-team-work", [r.ttt, "pi-team-work"], "tower-wA"]);
	const handoff = world.broker.delivered.find((d) => d.to === id)!.message;
	assert.match(handoff, /Topic \(recorded by the tower; sb flags work outside it without blocking it, and boss_topic narrows it\): «ttt fixes» \(ttt, pi-team-work\): ttt and pi-team-work\nmodel: pi default \(no categories\)\nRequest, verbatim:\nfix ttt$/);
	const other = world.agent({ id: "sender-2", name: "other", pane: "wA:p2", tab: "wA:t2" });
	await other.start();
	await other.promote();
	const plain = await tower.tool("boss_open_main", { request: "docs", sender: "other", label: "docs" });
	const d = readTopic(topicsDir(world.stateDir), (plain.details as { main: string }).main)!;
	assert.deepEqual([d.by, d.name, d.repos], ["tower", "docs", ["/w/alpha"]], "the label and the workspace's checkout");
	await assert.rejects(tower.tool("boss_open_main", { request: "again", sender: "docs-main", topic: { repos: ["../x"] } }), /neither an absolute path nor a repository name/);
});

// F005: one predicate (topic.ts holdsTopic) on every side: an integrator gets no topic derived, none shown, none recorded by tower_topic, and is no route's candidate.
test("an integrator holds no topic: none derived at its turn, none on the board, boss_topic and tower_topic refuse it, and a route never names it", async () => {
	const r = repos();
	const integ = await mainIn(r.wt, "integ-1", "integ FE2");
	await integ.run();
	await world.quiet();
	assert.equal(world.herdr.pane("wA:p1").tokens.sb_duty, "integrator", "the name migrated it to an integrator");
	assert.equal(readTopic(topicsDir(world.stateDir), "integ-1"), undefined, "no topic derived");
	await assert.rejects(integ.tool("boss_topic", {}), /an integrator/);
	assert.ok(!integ.active?.includes("boss_topic"), "boss_topic is not active for it");
	// A topic file left from before (an older sb derived one): never shown, never a candidate.
	writeTopic(topicsDir(world.stateDir), { v: 1, session: "integ-1", name: "integ FE2", scope: "x", repos: [r.ttt], by: "derived", at: Date.now() });
	const board = (await integ.tool("board_read", { level: "detail", name: "integ FE2" })).details as { local: { main: string; topic?: unknown }[] };
	assert.equal(board.local.find((x) => x.main === "integ FE2")?.topic, undefined, "the board shows no topic for it");
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	await assert.rejects(tower.tool("tower_topic", { main: "integ FE2", why: "x" }), /integ FE2 \(integ-1\) is an integrator: .* it has no topic/);
	const towers = (await tower.tool("tower_list")).details as { towers: { tabs: { main: string | null; topic?: string }[] }[] };
	assert.equal(towers.towers.flatMap((t) => t.tabs).find((t) => t.main === "integ FE2")?.topic, undefined, "tower_list shows none");
	const at = (id: string, pane: string) => ({ id, name: id, herdrLocation: { status: "idle", workspace: { id: "wA", label: "Alpha" }, tab: { id: `t-${pane}`, label: id }, paneId: pane } });
	const net = { sessions: [at("integ-1", "p3")] as never[], ps: [{ pane_id: "p3", tokens: { sb_role: "main", sb_duty: "integrator" } }] as never[] };
	const notice = routeNotice({ stateDir: world.stateDir, net, workspace: "wA", from: { id: "main-x", name: "x" }, route: r.ttt });
	assert.match(notice, /No live main's topic covers it/, notice);
});

// F002: a rotation keeps the topic the tower recorded; the successor derives none of its own from the folder it opens in.
test("boss_handover hands the recorded topic to the successor before the handoff, with its scope, app folder, by and tower kept", async () => {
	const r = repos();
	world.autoMains({}, (pane) => `opened-${pane.pane_id.replace(/:/g, "-")}`);
	const a = await mainIn(r.wt, "main-1", "fe2 main");
	const recorded: Topic = { v: 1, session: "main-1", name: "fe2 + ttt", scope: "fe2 screens and ttt claims", repos: [join(r.sb, "apps", "fe2"), "ttt"], by: "tower", at: Date.now() - 1000, tower: "sb-tower-wa", why: "routed" };
	writeTopic(topicsDir(world.stateDir), recorded);
	const handoff = join(mkdtempSync(join(tmpdir(), "sb-topic-handoff-")), "handoff.md");
	writeFileSync(handoff, "# Handoff\n");
	const seen = new Map<string, Topic | undefined>();
	const deliver = world.broker.outbox.bind(world.broker);
	world.broker.outbox = (from, request) => (seen.has(request.to) || seen.set(request.to, readTopic(topicsDir(world.stateDir), request.to)), deliver(from, request));
	const result = await a.tool("boss_handover", { handoff, reason: "rotate" });
	const next = (result.details as { main: string }).main;
	assert.deepEqual(seen.get(next), { ...recorded, session: next }, "the topic was the successor's before the handoff reached it");
	const successor = world.agents.find((x) => x.id === next)!;
	await successor.run();
	assert.deepEqual(readTopic(topicsDir(world.stateDir), next), { ...recorded, session: next }, "its first turn derives nothing over it");
});

// F009: a first record is published whole or not at all, and an update that read an older version is refused, so a proposal or a narrowing never writes over a tower's record that landed meanwhile.
test("a topic's first record is published whole by a link, and an update names the version it read", () => {
	const dir = topicsDir(mkdtempSync(join(tmpdir(), "sb-topics-")));
	const base: Topic = { v: 1, session: "s1", name: "sb", scope: "sb", repos: ["/w/sb"], by: "derived", at: 1 };
	const first = writeTopic(dir, base, { exclusive: true });
	assert.equal(revOf(readTopic(dir, "s1")), 0);
	assert.deepEqual(readdirSync(dir), ["s1.json"], "no temporary file left, and the file was never written in place");
	assert.equal(statSync(join(dir, "s1.json")).nlink, 1, "the link's temporary name is gone");
	const tower = writeTopic(dir, { ...base, by: "tower", tower: "sb-tower-wa" }, { expect: revOf(first) });
	assert.equal(tower.rev, 1);
	assert.throws(() => writeTopic(dir, { ...first, name: "narrowed" }, { expect: revOf(first) }), (e: Error) => e instanceof TopicConflict && /changed meanwhile \(now the tower's record, «sb»\)/.test(e.message));
	assert.equal(readTopic(dir, "s1")?.by, "tower", "the tower's record stands");
	assert.throws(() => writeTopic(dir, { ...base, session: "s2" }, { expect: 0 }), TopicConflict, "a version of a file that is not there");
	assert.equal(writeTopic(dir, { ...tower, name: "sb tower" }, { expect: revOf(tower) }).rev, 2);
});

// F002 (P2): a topic that cannot be written for the successor stops the handover; the successor would otherwise guess its own.
test("a handover whose topic cannot be written for the successor stops, closes the successor's pane, and says why", async () => {
	const r = repos();
	world.autoMains({}, (pane) => `opened-${pane.pane_id.replace(/:/g, "-")}`);
	const a = await mainIn(r.wt, "main-1", "fe2 main");
	writeTopic(topicsDir(world.stateDir), { v: 1, session: "main-1", name: "fe2", scope: "fe2", repos: [r.sb], by: "tower", at: Date.now() });
	mkdirSync(join(topicsDir(world.stateDir), "opened-wA-p101.json"), { recursive: true }); // the successor's file cannot be written
	const handoff = join(mkdtempSync(join(tmpdir(), "sb-topic-handoff-")), "handoff.md");
	writeFileSync(handoff, "# Handoff\n");
	await assert.rejects(a.tool("boss_handover", { handoff, reason: "rotate" }), /Your topic could not be handed to the successor \(.*\), so the handover stopped and its pane was closed; nothing was handed over/);
	assert.equal(world.broker.delivered.filter((d) => d.to === "opened-wA-p101").length, 0, "no handoff reached it");
	assert.ok(world.herdr.commands("pane", "close").some((c) => c.includes("wA:p101")), "its pane was closed");
});

function releaseFixtureLock(lock: string) {
	const retired = `${lock}.fixture`;
	renameSync(lock, retired);
	rmSync(retired, { recursive: true });
}

// F009 (P2): the first record takes the same lock as an update. A tower that holds the lock (it read "no record" and is about to write) is never overtaken by a derivation: the derivation waits, then finds the
// tower's record and stands down.
test("a derivation that comes while a tower writes waits for its lock, then finds the tower's record and leaves it", async () => {
	const dir = topicsDir(mkdtempSync(join(tmpdir(), "sb-topics-")));
	mkdirSync(dir, { recursive: true });
	const lock = join(dir, "s1.json.lock");
	mkdirSync(lock); // the tower holds the lock (its owner is this live process): it read no record
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "the tower's write" }));
	const derived: Topic = { v: 1, session: "s1", name: "derived", scope: "derived", repos: ["/w/sb"], by: "derived", at: 1 };
	const src = new URL("../src/topic.ts", import.meta.url).href;
	// Release only once the child actually contends for the lock, not after guessing how long it needs to start.
	const child = spawn(process.execPath, ["--input-type=module", "-e", `
		import { writeTopic } from ${JSON.stringify(src)};
		const wait = Atomics.wait;
		Atomics.wait = (...args) => { Atomics.wait = wait; process.stderr.write("waiting\\n"); return wait(...args); };
		const t = writeTopic(${JSON.stringify(dir)}, ${JSON.stringify(derived)}, { exclusive: true });
		process.stdout.write(JSON.stringify(t));
	`], { stdio: ["ignore", "pipe", "pipe"] });
	let out = "", err = "";
	child.stdout.on("data", (b) => (out += b));
	const done = new Promise<number | null>((resolve, reject) => child.on("error", reject).on("close", resolve));
	const waiting = new Promise<true>((resolve) => child.stderr.on("data", (b) => { err += b; if (err.includes("waiting\n")) resolve(true); }));
	assert.ok(await Promise.race([waiting, done.then(() => false)]), err || "the derivation waits for the lock the tower holds");
	assert.equal(readTopic(dir, "s1"), undefined, "nothing published while the tower holds the lock");
	const tower: Topic = { ...derived, name: "sb", scope: "sb", by: "tower", tower: "sb-tower-wa" };
	writeFileSync(join(dir, "s1.json"), `${JSON.stringify(tower)}\n`); // the tower's rename, in its lock
	releaseFixtureLock(lock);
	assert.equal(await done, 0, err);
	assert.equal((JSON.parse(out) as Topic).by, "tower", "the derivation returned the record that stands");
	assert.deepEqual(readTopic(dir, "s1"), tower, "and left it");
});

test("a successor can publish its topic lock between unlinking the old owner and removing the old directory", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-topic-release-")), file = join(dir, "s1.json"), lock = `${file}.lock`;
	const next = join(dir, "next"), owner = JSON.stringify({ pid: process.pid, token: "successor" });
	mkdirSync(next);
	writeFileSync(join(next, "owner"), owner);
	const remove = fs.rmSync;
	try {
		withTopicLock(file, () => {
			// Split recursive removal into its two filesystem operations. A waiting writer can rename over an empty directory.
			fs.rmSync = (path, options) => {
				if (typeof path !== "string" || !path.startsWith(lock) || !options?.recursive) return remove(path, options);
				unlinkSync(join(path, "owner"));
				renameSync(next, lock);
				rmdirSync(path);
			};
			syncBuiltinESMExports();
		});
	} finally { fs.rmSync = remove; syncBuiltinESMExports(); }
	assert.equal(readFileSync(join(lock, "owner"), "utf8"), owner);
	assert.deepEqual(readdirSync(dir), ["s1.json.lock"]);
});

for (const race of ["after the owner read", "at the rename"]) test(`a late taker waits for a live writer that replaced the dead topic lock ${race}`, (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sb-topic-takeover-")), file = join(dir, "s1.json"), lock = `${file}.lock`;
	const next = join(dir, "next"), live = JSON.stringify({ pid: process.pid, token: "writer B" });
	mkdirSync(next);
	writeFileSync(join(next, "owner"), live);
	mkdirSync(lock);
	const dead = process.pid + 1, kill = process.kill, rename = fs.renameSync;
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: dead, token: "dead" }));
	const replace = () => {
		rename(lock, `${lock}.fixture`);
		rmSync(`${lock}.fixture`, { recursive: true });
		rename(next, lock);
	};
	t.mock.method(process, "kill", (pid: number, signal: number) => {
		if (pid !== dead || signal !== 0) return kill(pid, signal);
		if (race === "after the owner read") replace();
		throw Object.assign(new Error("exited"), { code: "ESRCH" });
	});
	// A writer on the old protocol can still race the rename itself. Never delete the directory it just published.
	let moved = false;
	fs.renameSync = (from, to) => {
		if (from === lock && existsSync(next)) replace();
		if (from === lock) moved = true;
		rename(from, to);
	};
	syncBuiltinESMExports();
	t.after(() => { fs.renameSync = rename; syncBuiltinESMExports(); });
	let released = false;
	t.mock.method(Atomics, "wait", () => {
		assert.equal(moved, race === "at the rename", "a stale observation alone must not even temporarily move the live lock");
		assert.equal(readFileSync(join(lock, "owner"), "utf8"), live);
		releaseFixtureLock(lock);
		released = true;
		return "ok";
	});
	withTopicLock(file, () => assert.ok(released, "A moved B's live lock and entered before B released it"));
	assert.deepEqual(readdirSync(dir), []);
});

test("a taker that dies before retiring a dead topic lock does not strand it", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sb-topic-break-")), file = join(dir, "s1.json");
	const writer = process.pid + 1, taker = process.pid + 2, kill = process.kill;
	for (const [lock, pid] of [[`${file}.lock`, writer], [`${file}.break.lock`, taker]] as const) {
		mkdirSync(lock);
		writeFileSync(join(lock, "owner"), JSON.stringify({ pid, token: lock }));
	}
	let exited = false;
	t.mock.method(process, "kill", (pid: number, signal: number) => {
		if (pid === taker && !exited) return true;
		if (pid !== writer && pid !== taker) return kill(pid, signal);
		throw Object.assign(new Error("exited"), { code: "ESRCH" });
	});
	t.mock.method(Atomics, "wait", () => {
		assert.ok(existsSync(`${file}.lock`), "the first taker still has the exclusive right to retire the dead writer");
		exited = true;
		return "ok";
	});
	withTopicLock(file, () => assert.ok(exited, "no second taker while the first is alive"));
	assert.deepEqual(readdirSync(dir), []);
});

// F009 (P2): a lock is taken over only when its owner process has exited, never for its age (a live writer can be paused past any timeout), and released only while it is still the caller's.
test("a topic lock of a live owner is never taken over however old, a dead owner's is, and a lock that changed hands is not released", async () => {
	const dir = topicsDir(mkdtempSync(join(tmpdir(), "sb-topics-")));
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "s1.json"), lock = `${file}.lock`;
	const ownerOf = (l: string) => (JSON.parse(readFileSync(join(l, "owner"), "utf8")) as { token: string }).token;
	const own = (pid: number, token: string) => (mkdirSync(lock, { recursive: true }), writeFileSync(join(lock, "owner"), JSON.stringify({ pid, token })));
	own(process.pid, "a live writer"); // this test's own process: alive
	utimesSync(lock, new Date(0), new Date(0)); // an hour-old lock, far past any timeout
	assert.throws(() => withTopicLock(file, () => "taken"), /stays locked by process \d+/);
	assert.equal(ownerOf(lock), "a live writer", "the live owner's lock stands");
	releaseFixtureLock(lock);
	const dead = spawn(process.execPath, ["-e", ""]);
	await new Promise((resolve) => dead.on("exit", resolve));
	own(dead.pid!, "a writer that died");
	assert.equal(withTopicLock(file, () => "taken"), "taken", "a dead owner's lock is taken over");
	assert.equal(existsSync(lock), false, "and released");
	withTopicLock(file, () => own(process.pid, "someone who took it meanwhile"));
	assert.equal(ownerOf(lock), "someone who took it meanwhile", "a lock no longer ours is left to its owner");
});

// A route path relative to its sender (skald main, 2026-12-09): `apps/web/...` sent from the skald checkout went to an MP Center main whose topic names a bare `apps`. A relative route is a path in its sender's
// folder when its first folder is there; a bare entry is a folder of its own main's when its first folder is there; either way they meet as paths, by repository, never by text.
test("a relative route resolves against its sender's folder and a bare topic entry against its own main's, so a path in one repository never reaches the main of another", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "sb-route-rel-")));
	const mk = (name: string, ...dirs: string[]) => (mkdirSync(join(root, name, ".git", "worktrees"), { recursive: true }), dirs.forEach((d) => mkdirSync(join(root, name, d), { recursive: true })), join(root, name));
	const skald = mk("skald", "apps/web/modules/notebooks", "apps/web/data/dnd5e-2024"), mp = mk("moldplan-center", "apps/fe2");
	const stateDir = mkdtempSync(join(tmpdir(), "sb-route-rel-state-")), dir = topicsDir(stateDir);
	const topic = (session: string, repos: string[]) => writeTopic(dir, { v: 1, session, name: session, scope: "x", repos, by: "tower", at: Date.now() });
	topic("mp-main", ["apps"]);
	topic("skald-web", [join(skald, "apps", "web")]);
	topic("skald-x", [join(skald, "apps", "web", "data")]);
	const at = (id: string, pane: string, cwd: string) => ({ id, name: id, cwd, herdrLocation: { status: "idle", workspace: { id: pane === "p1" ? "wMP" : "wS", label: id }, tab: { id: `t-${pane}`, label: id }, paneId: pane } });
	const net = { sessions: [at("mp-main", "p1", mp), at("skald-web", "p2", skald), at("skald-x", "p3", skald)] as never[], ps: ["p1", "p2", "p3"].map((p) => ({ pane_id: p, tokens: { sb_role: "main" } })) as never[] };
	const match = (from: string, route: string) => routeMatch({ stateDir, net, workspace: "wS", from: { id: from, name: from }, route });
	for (const route of ["apps/web/modules/notebooks", "apps/web/data/dnd5e-2024"]) {
		const m = match("skald-x", route);
		assert.deepEqual(m.covering.map((c) => c.s.id), ["skald-web"], `${route} from skald goes to the skald main, never to MP Center's bare apps`);
		assert.ok(!routeNotice({ stateDir, net, workspace: "wS", from: { id: "skald-x" }, route }).includes("mp-main"), "nor does the notice name it");
	}
	assert.ok(match("skald-web", "apps/web/data/dnd5e-2024").covering.some((c) => c.s.id === "skald-x") && match("skald-web", "apps/web/data/dnd5e-2024").ownCovers, "the sender's own topic covers its own relative path");
	assert.deepEqual(match("skald-x", "apps/fe2").covering.map((c) => c.s.id), [], "apps/fe2 from skald is skald's apps/fe2, which no main here covers");
	assert.ok(routeNotice({ stateDir, net, workspace: "wS", from: { id: "skald-x" }, route: "apps/fe2" }).includes(`repos: [${JSON.stringify(join(skald, "apps", "fe2"))}]`), "a main opened for it gets the path, not a bare name another repository could match");
	assert.deepEqual(match("skald-x", join(mp, "apps", "fe2")).covering.map((c) => c.s.id), ["mp-main"], "MP Center's bare apps covers its own apps folder by path");
	assert.deepEqual(match("skald-x", "moldplan-center/apps/fe2").covering.map((c) => c.s.id), ["mp-main"], "and by its repository's name");
	// D1 (docs/specs/2026-12-11-tower-dispatch.md): whether the matching entry is narrower than a repository root.
	assert.deepEqual(match("skald-x", "apps/web/modules/notebooks").covering.map((c) => [c.s.id, c.narrow]), [["skald-web", true]], "an app entry is narrow");
	topic("skald-root", [skald]);
	const rootNet = { sessions: [...net.sessions, at("skald-root", "p4", skald)] as never[], ps: ["p1", "p2", "p3", "p4"].map((p) => ({ pane_id: p, tokens: { sb_role: "main" } })) as never[] };
	const rm = routeMatch({ stateDir, net: rootNet, workspace: "wS", from: { id: "skald-x" }, route: "apps/web/modules/notebooks" });
	assert.equal(rm.covering.find((c) => c.s.id === "skald-root")?.narrow, false, "a repository root is not");
	assert.ok(routeNotice({ stateDir, net: rootNet, workspace: "wS", from: { id: "skald-x" }, route: "apps/web/modules/notebooks" }).includes("«skald-root»: x ("), "the notice shows the scope");
	topic("skald-name", ["skald"]);
	const nameNet = { sessions: [at("skald-name", "p1", mp), at("skald-x", "p3", skald)] as never[], ps: ["p1", "p3"].map((p) => ({ pane_id: p, tokens: { sb_role: "main" } })) as never[] };
	assert.equal(routeMatch({ stateDir, net: nameNet, workspace: "wS", from: { id: "skald-x" }, route: "skald/apps/web" }).covering.find((c) => c.s.id === "skald-name")?.narrow, false, "a bare repository name is not");
	assert.ok(!routeCovered({ repos: ["apps"] }, join(skald, "apps", "web")), "a bare entry with no main's folder is a repository name only");
	assert.ok(routeCovered({ repos: ["apps"] }, "apps/web", {}) && !routeCovered({ repos: ["apps"] }, "apps/web", { from: skald, own: mp }), "a name route stays a name without folders; with them, a path");
});

// Review of the relative route (RV-F001..F003, 2026-12-09): a route sb cannot read as a path still meets a bare entry by its text; a main opened for a route in a linked worktree gets the main checkout's path; the
// sender's folder and each main's are looked up once per route, not once per main or entry.
test("a route that is no path of its sender's still meets a bare entry by name, a worktree route is suggested as its main checkout's path, and each folder is looked up once per route", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "sb-route-rv-")));
	const mk = (name: string, ...dirs: string[]) => (mkdirSync(join(root, name, ".git", "worktrees"), { recursive: true }), dirs.forEach((d) => mkdirSync(join(root, name, d), { recursive: true })), join(root, name));
	const skald = mk("skald", "apps/web"), mp = mk("moldplan-center", "apps/fe2"), towerDir = join(root, "state");
	mkdirSync(towerDir);
	// RV-F001: no sender folder, or one without the route's first folder (a tower run in its state folder): the bare entry's text still matches, as before the fix.
	assert.ok(routeCovered({ repos: ["apps/approval-api"] }, "apps/approval-api", { own: mp }), "no sender folder: the bare entry by name");
	assert.ok(routeCovered({ repos: ["apps/approval-api"] }, "apps/approval-api", { from: towerDir, own: mp }), "a sender folder without apps: the bare entry by name");
	assert.ok(!routeCovered({ repos: ["apps"] }, "apps/web", { from: skald, own: mp }), "a route that is a path of its sender's never meets another main's bare entry by text");
	const stateDir = mkdtempSync(join(tmpdir(), "sb-route-rv-state-")), dir = topicsDir(stateDir);
	const topic = (session: string, repos: string[]) => writeTopic(dir, { v: 1, session, name: session, scope: "x", repos, by: "tower", at: Date.now() });
	topic("mp-main", ["apps/approval-api"]);
	const at = (id: string, pane: string, cwd: string) => ({ id, name: id, cwd, herdrLocation: { status: "idle", workspace: { id: "wS", label: id }, tab: { id: `t-${pane}`, label: id }, paneId: pane } });
	const ps = (n: number) => Array.from({ length: n }, (_, k) => ({ pane_id: `p${k + 1}`, tokens: { sb_role: "main" } })) as never[];
	const towerNet = { sessions: [at("mp-main", "p1", mp), at("sb-tower-ws", "p2", towerDir)] as never[], ps: ps(1) };
	assert.deepEqual(routeMatch({ stateDir, net: towerNet, workspace: "wS", from: { id: "sb-tower-ws" }, route: "apps/approval-api" }).covering.map((c) => c.s.id), ["mp-main"], "a tower's route still finds the main");
	// RV-F002: a sender in a linked worktree of skald; the suggested topic is skald's own path, which outlives the worktree.
	const wt = join(root, "worktrees", "skald", "feat"), admin = join(skald, ".git", "worktrees", "feat");
	mkdirSync(join(wt, "apps", "web"), { recursive: true });
	mkdirSync(admin, { recursive: true });
	writeFileSync(join(wt, ".git"), `gitdir: ${admin}\n`);
	writeFileSync(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
	const wtNet = { sessions: [at("mp-main", "p1", mp), at("skald-wt", "p2", wt)] as never[], ps: ps(2) };
	const notice = routeNotice({ stateDir, net: wtNet, workspace: "wS", from: { id: "skald-wt" }, route: "apps/web/new" });
	assert.ok(notice.includes(`repos: [${JSON.stringify(join(skald, "apps", "web", "new"))}]`), notice);
	// RV-F003: the sender's first folder and each main's checkout are looked up once per route, however many mains and bare entries there are.
	topic("mp-main", ["zz1", "zz2", "zz3"]);
	["m2", "m3"].forEach((m) => topic(m, ["zz4"]));
	const probes = new Map<string, number>(), disk = { ...realDisk, kind(p: string) { probes.set(p, (probes.get(p) ?? 0) + 1); return realDisk.kind(p); } };
	const many = { sessions: [at("mp-main", "p1", mp), at("m2", "p2", mp), at("m3", "p3", mp), at("skald-s", "p4", skald)] as never[], ps: ps(4) };
	routeMatch({ stateDir, net: many, workspace: "wS", from: { id: "skald-s" }, route: "apps/web/x", disk });
	assert.equal(probes.get(join(skald, "apps")), 1, "the route's first folder in its sender's folder: once");
	assert.equal(probes.get(join(mp, ".git")), 3, "each main's checkout: once per main, not once per entry");
});

test("topicScoped shows the scope, cut to 80 characters, between the name and the repos (tower dispatch D1)", () => {
	const t = { v: 1 as const, session: "s1", name: "web", scope: "x".repeat(100), repos: ["skald/apps/web"], by: "tower" as const, at: 1 };
	assert.equal(topicScoped(t), `«web»: ${"x".repeat(79)}… (skald/apps/web)`);
	assert.equal(topicScoped({ ...t, scope: "Skald web app", by: "derived" }), "«web»: Skald web app (skald/apps/web) [provisional: derived]");
});

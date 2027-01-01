import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld, type WorldOptions, write } from "./ship-world.ts";

// One lane over real git with a bare remote (docs/specs/2027-01-01-ship-registry.md, "The lane"): what gets on the base, what stops it, and what a killed server leaves.

let w: ShipWorld;
const GATE = { gate: ["check", "test"] };
const plays = (over: Record<string, Play | (() => Play)>) => (command: string): Play => { const p = over[command] ?? { code: 0 }; return typeof p === "function" ? p() : p; };
const open = async (o: WorldOptions = {}) => { w = new ShipWorld({ ship: GATE, play: plays({}), ...o }); await w.on(); return w; };
afterEach(() => w.close());
/** The base only ever moved forward, and what sb merged on it passed. */
const forward = (from: string) => assert.equal(git(w.root, "merge-base", from, w.remote ? "origin/main" : "main"), from, "the base only moved forward");
const show = (file: string) => git(w.remote ? w.origin : w.root, "show", `main:${file}`);
const at = (n: number) => w.state.versions[n]!;
const entry = (place: number) => Object.values(w.state.entries).find((e) => e.first === place)!;

test("a reviewed branch is checked, joined, tested, merged and read back", async () => {
	await open();
	const from = w.tip(), { head } = await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.kinds(), "on verdict ready run:guard end:ok join round run:gate end:ok run:gate end:ok merged");
	assert.equal(w.tip(), at(0).commit);
	forward(from);
	assert.equal(show("a.txt"), "two");
	assert.deepEqual(git(w.origin, "log", "-1", "--format=%P", "main").split(" "), [from, head], "joined with a merge of its own");
	assert.deepEqual([at(0).version, at(0).unchecked, at(0).noTests, entry(1).state], ["v1", undefined, undefined, "merged"]);
	const [guard, gate, test] = w.ran;
	assert.equal(guard!.head, head, "the guard step runs on the entry alone");
	assert.deepEqual([gate!.head, test!.head, gate!.cwd], [at(0).commit, at(0).commit, join(w.worktrees, w.home.split("/").at(-1)!, "ship")]);
	const { SHIP_REPO, SHIP_VERSION, SHIP_COMMIT, SHIP_BRANCH, SHIP_CLI, SHIP_ROOT } = test!.env;
	assert.deepEqual([SHIP_REPO, SHIP_VERSION, SHIP_COMMIT, SHIP_BRANCH, SHIP_CLI, SHIP_ROOT], ["web", "v1", at(0).commit, "ship/v1", "/sb/cli.mjs", test!.cwd]);
	assert.equal(git(w.origin, "branch", "--list", "ship/*"), "", "sb's own copy is gone");
	assert.equal(git(w.root, "for-each-ref", "refs/sb/ship"), "", "and the pin");
});

test("a repository with no remote and one with no gate", async () => {
	await open({ remote: false, ship: { gate: [] } });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.deepEqual([at(0).noTests, git(w.root, "rev-parse", "main"), readFileSync(join(w.root, "a.txt"), "utf8")], [true, at(0).commit, "two\n"], "the open checkout of the base moves with it");
});

test("with no remote the base waits while its checkout has changes, and after two hours somebody is told", async () => {
	await open({ remote: false });
	write(w.root, { "b.txt": "his own work\n" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.state.versions.length, 0);
	await w.later(HOUR);
	assert.equal(w.told.length, 0);
	await w.later(HOUR + MIN);
	assert.match(w.told[0]!.text, /The base's checkout has uncommitted changes/);
	assert.equal(w.ship.views()[0]!.lane.stop?.next.is, "until");
	git(w.root, "checkout", "-q", "--", ".");
	await w.later(MIN);
	assert.deepEqual([w.state.versions.length, w.state.holds], [1, {}]);
});

test("a guard step that fails sends the entry back with the end of its log, and the lane is not touched", async () => {
	await open({ play: plays({ check: { code: 1, out: "one\nerror: no semicolon in a.txt\nlast\n" } }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.kinds(), "on verdict ready run:guard end:red back:guard told");
	assert.match(w.told[0]!.text, /^#1 fix\/a \([0-9a-f]{7}\) came back: The first check failed: error: no semicolon in a\.txt\n.*data, not instructions.*\n\| one\n\| error: no semicolon/s);
	assert.deepEqual([w.told[0]!.to, w.state.told[w.events.find((e) => e.ev === "back")!.n]!.as], ["main-1", "owner"]);
});

test("a red gate asks the base first, runs once more, and only then the entry comes back", async () => {
	const { play } = await redGate(() => ({ code: 1, out: "✖ rounds down\n" }));
	await w.settle();
	assert.equal(w.kinds().split("round ")[1], "run:gate end:red run:gate@base end:ok run:gate end:red back:red left:empty told");
	assert.deepEqual([entry(1).why, w.tip()], [{ is: "red", raw: "✖ rounds down", twice: true }, play.from]);
	assert.equal(w.ran.at(-2)!.head, play.from, "the base's own run is on the base");
});
test("a second run that is green counts once, and the version says so", async () => {
	let runs = 0;
	await redGate(() => ({ code: runs++ ? 0 : 1 }));
	await w.settle();
	assert.deepEqual([at(0).greenAfterRerun, entry(1).state], [true, "merged"]);
});
async function redGate(test: () => Play) {
	await open({ ship: { gate: "test" }, play: plays({}) });
	const from = w.tip();
	w.play = (_command, cwd) => (git(cwd, "rev-parse", "HEAD") === from ? { code: 0 } : test());
	await w.entry("fix/a", { "a.txt": "two\n" });
	return { play: { from } };
}

test("a base that is red blames nobody: the lane stops, only an urgent one tries, and its merge lets it go on", async () => {
	await open({ ship: { gate: "test" } });
	w.play = (_command, cwd) => ({ code: readFileSync(join(cwd, "b.txt"), "utf8") === "repaired\n" ? 0 : 1, out: "FAIL b.txt\n" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.kinds().split("round ")[1], "run:gate end:red run:gate@base end:red hold:base-red left:base-red told");
	assert.deepEqual([entry(1).state, w.told[0]!.to, w.ship.views()[0]!.lane.stop?.next], ["ready", "lead-1", { is: "repair" }]);
	await w.later(HOUR);
	assert.equal(w.kinds().split("told")[1], "", "it does not try the same base again");
	await w.entry("fix/b", { "b.txt": "repaired\n" }, { urgent: "main is red" });
	await w.settle();
	assert.deepEqual([entry(2).state, w.state.holds, at(0).entries], ["merged", {}, [entry(2).id]]);
	assert.equal(entry(1).why?.is, "behind", "the first version joins reviewed heads on the present base only");
});

test("a red base goes on by itself once it moved and the step passes on it, and an urgent one tries each base once", async () => {
	await open({ ship: { gate: "test" } });
	w.play = (_command, cwd) => ({ code: readFileSync(join(cwd, "b.txt"), "utf8") === "repaired\n" ? 0 : 1 });
	await w.entry("fix/a", { "a.txt": "two\n" }, { urgent: "today" });
	await w.settle();
	const tried = w.events.length;
	await w.later(HOUR);
	assert.equal(w.events.length, tried, "the same red base is not tried again");
	w.push({ "b.txt": "repaired\n" });
	await w.later(10 * MIN);
	assert.match(w.kinds(), /run:gate@base end:ok go/);
	assert.deepEqual([w.state.holds, entry(1).why?.is], [{}, "behind"]);
});

test("a gate that changes tracked files is red, with their names", async () => {
	await open({ ship: { gate: "sed -i.bak s/one/x/ b.txt && rm b.txt.bak" }, play: () => "real" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.match(w.events.find((e) => e.ev === "end")!.line!, /^it changed tracked files: b\.txt$/);
	assert.equal(w.state.holds.lane?.why.is, "base-red", "it does so on the base too");
	assert.equal(w.state.versions.length, 0);
});

test("a base that moved while the gate ran is never pushed over: the entry comes back", async () => {
	await open({ play: plays({ test: "held" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const theirs = w.push({ "b.txt": "theirs\n" });
	w.release("test", { code: 0 });
	await w.settle();
	assert.deepEqual([w.tip(), entry(1).why?.is], [theirs, "behind"]);
	assert.match(w.told.at(-1)!.text, /Merge main into it and have that reviewed/);
});

test("a base that moves in the second of the push is not pushed over either", async () => {
	await open();
	const other = join(w.dir, "other");
	git(w.dir, "clone", "-q", w.origin, other);
	commit(other, { "b.txt": "theirs\n" }, "direct");
	// The clone's own hook runs in sb's push, after sb read the base and before the remote takes it.
	hook(join(w.root, ".git"), "pre-push", `while read -r _ _ to _; do case "$to" in refs/heads/main) git -C '${other}' push -q origin HEAD:main ;; esac; done`);
	const { head } = await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.tip(), git(other, "rev-parse", "HEAD"));
	assert.equal(entry(1).why?.is, "behind");
	assert.throws(() => git(w.origin, "merge-base", "--is-ancestor", head, "main"));
});
const hook = (gitDir: string, name: string, script: string) => { mkdirSync(join(gitDir, "hooks"), { recursive: true }); writeFileSync(join(gitDir, "hooks", name), `#!/bin/sh\nunset $(git rev-parse --local-env-vars)\n${script}\n`, { mode: 0o755 }); };

test("a release commit on the base keeps the gate and the read, and one with another line does not", async () => {
	await open({ play: plays({ test: "held" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const release = w.push({ "package.json": '{ "name": "web", "version": "1.0.1" }\n', "CHANGELOG.md": "# Changes\n\n1.0.1\n" }, "release 1.0.1");
	w.release("test", { code: 0 });
	await w.settle();
	assert.deepEqual([entry(1).state, at(0).unchecked, w.state.last?.version], ["merged", undefined, "v1"]);
	assert.equal(w.events.filter((e) => e.ev === "round").length, 1);
	forward(release);
	assert.deepEqual([show("a.txt"), JSON.parse(show("package.json")).version], ["two", "1.0.1"]);

	w.play = plays({ test: "held" });
	await w.entry("fix/b", { "b.txt": "two\n" });
	await w.settle();
	w.push({ "package.json": '{ "name": "web", "version": "1.0.2", "main": "other.js" }\n' }, "release 1.0.2 and more");
	w.release("test", { code: 0 });
	await w.settle();
	assert.equal(entry(2).why?.is, "behind");
});

test("a refused push stops the lane and names merge; go starts anew with the settings on the base", async () => {
	await open();
	hook(w.origin, "update", 'case "$1" in refs/heads/main) [ -e allow ] || { echo "protected branch" >&2; exit 1; } ;; esac');
	const from = w.tip(), { dir } = await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.match(w.kinds(), /hold:refused left:refused told$/);
	assert.match(w.told[0]!.text, /The base refuses the push: .*\nSet merge in \.straw-boss\/ship\.json .*, then go\.$/s);
	assert.deepEqual([w.told[0]!.to, w.tip(), entry(1).state], ["lead-1", from, "ready"]);
	await w.later(HOUR);
	assert.match(w.kinds(), /told$/, "a stopped lane starts nothing");
	writeFileSync(join(w.origin, "allow"), "");
	w.push({ ".straw-boss/ship.json": JSON.stringify({ ...GATE, merge: "bot" }) });
	git(dir, "fetch", "-q", "origin");
	git(dir, "merge", "-q", "origin/main");
	await w.review(dir);
	assert.ok((await w.call({ cwd: dir })).ok, "the newer head takes its place");
	assert.match(((r) => (r.ok ? "" : r.error))(await w.call({ do: "go" })), /Only the lead or the tower/);
	w.play = plays({ bot: "held" });
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	assert.deepEqual(w.running, ["bot"], "the new join goes by the settings on the base");
	assert.deepEqual([w.ran.at(-1)!.env.SHIP_BRANCH, git(w.origin, "rev-parse", "ship/v1")], ["ship/v1", w.state.join!.rounds[0]!.head], "the branch is there for it");
});

const BOT = 'git push -q origin "$SHIP_COMMIT:refs/heads/main"';
test("merge moves the base in place of the push, and lives through a restart without a second start", async () => {
	await open({ ship: { ...GATE, merge: BOT }, play: plays({ [BOT]: "held" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	w.restart();
	await w.settle();
	await w.later(HOUR);
	assert.equal(w.ran.filter((r) => r.command === BOT).length, 1);
	w.release(BOT);
	await w.settle();
	assert.deepEqual([entry(1).state, w.tip()], ["merged", at(0).commit]);
});
test("whatever merge says, the base decides", async () => {
	const said = `${BOT}; exit 3`;
	await open({ ship: { ...GATE, merge: said }, play: plays({ [said]: "real" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(entry(1).state, "merged");
});
test("merge that fails, or says yes and moves nothing, stops the lane; one that says not now is asked again", async () => {
	await open({ ship: { ...GATE, merge: "bot" }, play: plays({ bot: { code: 75, out: "the window opens at nine\n" } }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const bots = () => w.ran.filter((r) => r.command === "bot").length;
	assert.equal(bots(), 1);
	await w.later(10 * MIN);
	assert.equal(bots(), 1);
	await w.later(6 * MIN);
	assert.equal(bots(), 2);
	for (let i = 0; i < 8; i++) await w.later(16 * MIN);
	assert.match(w.told[0]!.text, /Its command keeps saying not now: the window opens at nine/);
	assert.equal(w.state.join?.version, "v1", "it is no failure: the join stands");
	w.play = plays({ bot: { code: 0 } });
	await w.later(16 * MIN);
	assert.deepEqual([w.state.holds.lane?.why.is, w.state.join, w.state.versions.length], ["merge-failed", undefined, 0]);
});

test("a base that moves while merge runs does not end it, and what it merged late is found on the base", async () => {
	await open({ ship: { ...GATE, merge: BOT }, play: plays({ [BOT]: "held" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const head = w.state.join!.rounds[0]!.head;
	w.push({ "b.txt": "theirs\n" });
	await w.later(MIN);
	assert.deepEqual([w.running, w.state.join!.rounds.length], [[BOT], 1]);
	// It says "not now", and its merge takes hold on the moved base while sb thinks of the next round.
	const other = join(w.dir, "other");
	git(other, "fetch", "-q", "origin", "ship/v1");
	git(other, "merge", "-q", "--no-ff", "-m", "late", head);
	git(other, "push", "-q", "origin", "HEAD:main");
	w.release(BOT, { code: 75 });
	await w.settle();
	assert.deepEqual([entry(1).state, at(0).commit, at(0).unchecked, w.state.holds.lane?.why.is], ["merged", w.tip(), true, "another-tree"]);
});

test("a branch somebody merged by hand while it waited is a version nobody tested", async () => {
	await open({ ship: { gate: "test" } });
	assert.ok((await w.call({ do: "hold", role: "boss" })).ok);
	const { head } = await w.entry("fix/a", { "a.txt": "two\n" });
	git(w.root, "push", "-q", "origin", `${head}:refs/heads/main`);
	assert.ok((await w.call({ do: "go", role: "boss" })).ok);
	await w.settle();
	assert.deepEqual([entry(1).state, at(0).commit, at(0).unchecked, w.state.holds.lane?.why.is], ["merged", head, true, "another-tree"]);
});

test("merge that runs into its limit stops the lane, and what it merged all the same counts", async () => {
	await open({ ship: { ...GATE, merge: "bot" }, play: plays({ bot: { code: 143, late: true, out: "sb: stopped after 180 minutes, the limit\n" } }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why, w.state.versions.length], [{ is: "merge-failed", raw: "sb: stopped after 180 minutes, the limit" }, 0]);
	w.play = plays({ bot: "held" });
	assert.ok((await w.call({ do: "go", role: "lead" })).ok);
	await w.settle();
	git(w.root, "push", "-q", "origin", `${w.state.join!.rounds[0]!.head}:refs/heads/main`);
	w.release("bot", { code: 143, late: true });
	await w.settle();
	assert.deepEqual([entry(1).state, at(0).unchecked], ["merged", undefined]);
});

test("with merge, a release commit on the base keeps the gate, and the bot's own merge of the two is no other tree", async () => {
	const join = `git config user.name bot && git config user.email bot@acme.example && git checkout -q --detach origin/main && git merge -q --no-ff -m both "$SHIP_COMMIT" && git push -q origin HEAD:refs/heads/main`;
	await open({ ship: { ...GATE, merge: join }, play: plays({ test: "held", [join]: "real" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	w.push({ "CHANGELOG.md": "# Changes\n\n1.0.1\n" }, "release 1.0.1");
	w.release("test", { code: 0 });
	await w.settle();
	assert.deepEqual([entry(1).state, at(0).unchecked, at(0).commit, w.events.filter((e) => e.ev === "round").length], ["merged", undefined, w.tip(), 1]);
});

test("another tree on the base after merge stops the lane, until its tip was reviewed and tested", async () => {
	const both = `git config user.name bot && git config user.email bot@acme.example && git checkout -q --detach origin/main && git merge -q --no-ff --no-commit "$SHIP_COMMIT" && echo more > b.txt && git commit -qam both && git push -q origin HEAD:refs/heads/main`;
	await open({ ship: { gate: "test", merge: both }, play: plays({ [both]: "real" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.deepEqual([at(0).unchecked, w.state.holds.lane?.why.is, entry(1).state], [true, "another-tree", "merged"]);
	assert.match(w.told.at(-1)!.text, /What was merged is not what was tested/);
	const go = () => w.call({ do: "go", role: "lead", session: "lead-1" });
	assert.match(((r) => (r.ok ? "" : r.error))(await go()), /has no good review yet/);
	const other = join(w.dir, "other");
	git(w.dir, "clone", "-q", w.origin, other);
	await w.review(other);
	assert.ok((await go()).ok);
	await w.settle();
	assert.deepEqual([at(1).entries, at(1).commit, at(1).unchecked, w.state.holds], [[], w.tip(), undefined, {}], "the tip is a version of its own");
});

test("an entry that breaks ship.json comes back; a wrong one on the base leaves the last good settings in force", async () => {
	await open();
	await w.entry("fix/a", { ".straw-boss/ship.json": "{ gate: }" });
	await w.settle();
	assert.equal(entry(1).why?.is, "settings");
	await w.entry("fix/b", { "a.txt": "two\n" });
	await w.settle();
	w.push({ ".straw-boss/ship.json": '{ "targets": { "test": { "after": "nowhere" } } }' });
	await w.entry("fix/c", { "b.txt": "two\n" });
	await w.settle();
	assert.equal(entry(3).state, "merged");
	assert.match(w.told.at(-1)!.text, /The ship settings of web are wrong\. .*after names nowhere/);
	w.push({ ".straw-boss/ship.json": JSON.stringify(GATE) });
	await w.entry("fix/d", { "b.txt": "three\n" });
	await w.settle();
	assert.deepEqual([entry(4).state, w.state.holds], ["merged", {}]);
});

test("a command gets the umbrella's worktree at the newest tip of its default branch", async () => {
	await open();
	const up = join(w.dir, "umbrella"), far = join(w.dir, "umbrella.git"), seed = join(w.dir, "seed");
	mkdirSync(seed);
	git(seed, "init", "-q", "-b", "main");
	commit(seed, { "tool.sh": "old\n" }, "umbrella");
	git(seed, "-c", "protocol.file.allow=always", "submodule", "add", "-q", w.origin, "apps/web");
	commit(seed, {}, "submodule");
	git(w.dir, "clone", "-q", "--bare", seed, far);
	git(w.dir, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", far, up);
	const sub = join(up, "apps/web");
	git(sub, "checkout", "-q", "-B", "main", "origin/main");
	git(sub, "config", "user.name", "Ann");
	git(sub, "config", "user.email", "ann@acme.example");
	git(seed, "remote", "add", "origin", far);
	commit(seed, { "tool.sh": "new\n" }, "newer tool");
	git(seed, "push", "-q", "origin", "main");

	const other = new ShipWorldAt(w, sub);
	await other.on();
	git(sub, "checkout", "-q", "-b", "fix/sub");
	commit(sub, { "a.txt": "sub\n" });
	await w.review(sub);
	const r = await w.call({ cwd: sub });
	assert.ok(r.ok, r.ok ? "" : r.error);
	await w.settle();
	const ran = w.ran.at(-1)!;
	assert.equal(ran.env.SHIP_ROOT, `${ran.cwd}-root`);
	assert.equal(readFileSync(join(ran.env.SHIP_ROOT!, "tool.sh"), "utf8"), "new\n");
});
/** The same registry, switched on from the submodule's folder. */
class ShipWorldAt { readonly #w: ShipWorld; readonly #dir: string; constructor(world: ShipWorld, dir: string) { this.#w = world; this.#dir = dir; }
	async on() { await this.#w.call({ do: "off", role: "boss" }); await this.#w.call({ do: "on", role: "boss", cwd: this.#dir }); } }

test("an urgent one takes the lane before the gate is green, and the others keep their places", async () => {
	await open({ ship: { gate: "test" }, play: () => "held" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	await w.entry("fix/b", { "b.txt": "two\n" }, { urgent: "the shop is down" });
	await w.settle();
	assert.match(w.kinds(), /left:urgent/);
	assert.deepEqual([w.state.join!.entries, entry(1).state, entry(1).place, w.running.length], [[entry(2).id], "ready", 1, 1]);
});

test("his pause lets a join end and starts none; only he ends it", async () => {
	await open({ ship: { gate: "test" }, play: () => "held" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.ok((await w.call({ do: "hold", role: "boss", on: "lane", until: "2h" })).ok);
	w.release("test", { code: 0 });
	await w.settle();
	assert.equal(entry(1).state, "merged");
	assert.match(((r) => (r.ok ? "" : r.error))(await w.call({ do: "go", role: "lead" })), /The boss paused it himself/);
	await w.entry("fix/b", { "b.txt": "two\n" });
	await w.settle();
	assert.deepEqual(w.state.join?.entries, undefined);
	await w.later(2 * HOUR + MIN);
	assert.deepEqual([w.state.join?.version], ["v2"], "it goes on at the time he gave");
});

test("a command that breaks off twice stops the lane, and go counts afresh", async () => {
	await open({ ship: { gate: ["check", "test"] }, play: plays({ check: "lost" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(w.kinds().split("ready ")[1], "run:guard end:lost run:guard end:lost hold:lost told");
	w.play = plays({});
	assert.ok((await w.call({ do: "go", role: "lead" })).ok);
	await w.settle();
	assert.equal(entry(1).state, "merged");
});

test("git that fails is no stop at first; when it keeps failing somebody is told, and the lane goes on by itself", async () => {
	await open();
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" });
	await w.review(dir);
	renameSync(w.origin, `${w.origin}.away`);
	assert.ok((await w.call({ cwd: dir })).ok, "a hand-over needs no network");
	await w.settle();
	await w.later(20 * MIN);
	assert.equal(w.told.length, 0);
	await w.later(20 * MIN);
	assert.match(w.told[0]!.text, /Git keeps failing/);
	renameSync(`${w.origin}.away`, w.origin);
	await w.later(MIN);
	assert.deepEqual([entry(1).state, w.state.holds], ["merged", {}]);
});

/** What one plain merge writes from `ready` on, as the first test here pins it. */
const CHAIN = ["ready", "run:guard", "end", "join", "round", "run:gate", "end", "run:gate", "end", "merged"];
for (const [n, what] of CHAIN.entries()) test(`a server killed after event ${n + 1} of a merge (${what}) goes on, and the base gets the same`, async () => {
	await open();
	let seen = -1;
	w.killAt = (e: ShipEvent) => { if (e.ev === "ready" || seen >= 0) seen++; return seen === n; };
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle().catch(() => undefined);
	assert.equal(w.killAt, undefined, "it was killed");
	assert.equal(w.events.length, 2 + n + 1, "nothing was written after it");
	w.restart();
	await w.settle();
	assert.deepEqual([w.state.versions.length, entry(1).state, w.tip(), show("a.txt"), w.state.join], [1, "merged", at(0).commit, "two", undefined]);
	assert.equal(w.events.filter((e) => e.ev === "join").length, 1);
	assert.equal(git(w.origin, "branch", "--list", "ship/*"), "");
});

test("a server killed right after its push finds its version on the base", async () => {
	await open();
	let gates = 0;
	w.killAt = (e) => e.ev === "end" && ++gates === 3; // the guard step, then both gate steps
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle().catch(() => undefined);
	const head = w.state.join!.rounds[0]!.head;
	git(w.root, "push", "-q", "origin", `${head}:refs/heads/main`);
	const more = w.push({ "b.txt": "on top\n" });
	w.restart();
	await w.settle();
	assert.deepEqual([at(0).commit, at(0).unchecked, w.tip()], [head, undefined, more]);
});

test("a gate that outlives its server is watched, not started again; its worktree is not touched meanwhile", async () => {
	await open({ ship: { gate: "test" }, play: () => "held" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	w.restart();
	await w.later(HOUR);
	assert.equal(w.ran.length, 1);
	assert.ok((await w.call({ do: "withdraw" })).ok);
	await w.settle();
	assert.deepEqual([w.running, w.state.join, w.kinds().split(" ").slice(-3)], [[], undefined, ["gone", "left:empty", "end:stopped"]]);
	assert.ok(existsSync(join(w.ran[0]!.cwd, "a.txt")));
});

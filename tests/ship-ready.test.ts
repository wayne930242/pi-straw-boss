import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { commit, git, ShipWorld, type WorldOptions, write } from "./ship-world.ts";

// `ship` without arguments and its answers (docs/specs/2027-01-01-ship-registry.md, "The tool" and "Answers"), over a real repository. The lane's commands are held, so an entry stays where `ready` put it.

let w: ShipWorld;
const open = (o: WorldOptions = {}) => (w = new ShipWorld({ ship: { gate: ["check", "test"] }, play: () => "held", ...o }));
afterEach(() => w.close());
const text = (r: Awaited<ReturnType<ShipWorld["call"]>>) => (r.ok ? r.text : r.error);

test("the first call only tells what will happen, and the second one turns it on and registers", async () => {
	open();
	const { dir, head } = w.branch("fix/rounding", { "a.txt": "two\n" });
	await w.review(dir);
	const first = await w.call({ cwd: dir });
	assert.equal(first.ok, false);
	assert.match(text(first), /^First ship in web\. From now on sb joins into main of .*origin, gate: check, test, no target\. The gate runs in a worktree that starts empty, so it installs what it needs itself\. Nothing was registered\. Call ship again if that is meant\.$/);
	assert.equal(w.state.on, "asked");
	assert.deepEqual(w.state.entries, {});
	const second = await w.call({ cwd: dir });
	assert.ok(second.ok, text(second));
	assert.match(second.text.split("\n")[0]!, new RegExp(`^#1 waits to be joined: fix/rounding ${head.slice(0, 7)} → main, 1 files, 2 lines, light`));
	assert.ok(second.text.split("\n").length <= 5);
	assert.equal(w.state.on, "on");
	assert.equal(git(w.root, "rev-parse", `refs/sb/ship/${String(second.entry)}`), head, "the commit is pinned");
});

test("a first call older than a day only tells again", async () => {
	open();
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" });
	await w.review(dir);
	await w.call({ cwd: dir });
	w.now += 25 * 3600_000;
	assert.match(text(await w.call({ cwd: dir })), /^First ship in web/);
});

test("without arguments a main ships the branch its todo in progress is bound to, from its own folder", async () => {
	open();
	await w.on();
	const { dir, head } = w.branch("feat/dates", { "a.txt": "two\n" });
	await w.review(dir);
	const todo = w.todo({ id: 7, uid: "u7", subject: "Dates in the export APP-12", branch: "feat/dates", repo: join(w.root, ".git"), worktree: dir, check: { shown: true, bound: true, head } });
	const r = await w.call({ todos: [todo, w.todo({ id: 9 })] });
	assert.ok(r.ok, text(r));
	assert.match(r.text, /Todo #7 follows it\. Seen: its check, a review of this head\./);
	const e = Object.values(w.state.entries)[0]!;
	assert.deepEqual([e.title, e.branch, e.tickets, e.owner], ["Dates in the export APP-12", "feat/dates", ["APP-12"], { session: "main-1", todo: { id: 7, uid: "u7" } }]);
	assert.deepEqual([e.tier, e.files, e.lines, e.seen], ["light", 1, 2, { todo: "check", review: "session:rev1" }]);
});

test("the same head twice writes one entry, and a field alone corrects that field", async () => {
	open();
	await w.on();
	const { dir, reply } = await w.entry("fix/a", { "a.txt": "two\n" });
	assert.ok(reply.ok, text(reply));
	const before = w.events.length;
	const [again, twice] = await Promise.all([w.call({ cwd: dir }), w.call({ cwd: dir })]);
	assert.ok(again.ok && twice.ok && again.entry === reply.entry);
	assert.equal(w.events.filter((e) => e.ev === "ready").length, 1);
	assert.equal(w.events.filter((e) => e.ev === "set").length, 0);
	assert.ok((await w.call({ cwd: dir, note: "for the Friday demo" })).ok);
	assert.ok((await w.call({ cwd: dir, note: "for the Friday demo" })).ok);
	assert.equal(w.events.filter((e) => e.ev === "set").length, 1);
	assert.equal(w.state.entries[String(reply.entry)]!.note, "for the Friday demo");
	assert.ok(before > 0);
});

test("a newer head keeps the place and the todo of the one that waits", async () => {
	open();
	await w.on();
	const first = w.branch("fix/a", { "a.txt": "two\n" }), todo = (head: string) => w.todo({ id: 4, uid: "u4", branch: "fix/a", worktree: first.dir, check: { shown: true, bound: true, head } });
	await w.review(first.dir);
	assert.ok((await w.call({ todos: [todo(first.head)] })).ok);
	assert.ok((await w.entry("fix/b", { "b.txt": "two\n" })).reply.ok);
	const head = commit(first.dir, { "a.txt": "three\n" });
	await w.review(first.dir);
	const r = await w.call({ cwd: first.dir });
	assert.ok(r.ok, text(r));
	const e = w.state.entries[String(r.entry)]!;
	assert.deepEqual([e.place, e.head, e.owner.todo], [1, head, { id: 4, uid: "u4" }]);
	assert.equal(Object.values(w.state.entries).filter((x) => x.branch === "fix/a" && x.state === "ready").length, 1);
});

test("an entry that came back or was withdrawn is made anew by the same head", async () => {
	open();
	await w.on();
	const { dir, reply } = await w.entry("fix/a", { "a.txt": "two\n" });
	assert.match(text(await w.call({ do: "withdraw", session: "main-2" })), /Nothing of yours waits/);
	assert.match(text(await w.call({ do: "withdraw", session: "main-2", entry: "#1" })), /another session's/);
	assert.ok((await w.call({ do: "withdraw" })).ok);
	const again = await w.call({ cwd: dir });
	assert.ok(again.ok && again.entry !== reply.ok && again.place === 2, text(again));
});

test("a main hands over a branch of another repository by its folder or name; a branch the base holds is no choice", async () => {
	open();
	await w.on();
	const { dir, head } = w.branch("fix/a", { "a.txt": "two\n" }), shown = { shown: true, bound: true, head }, elsewhere = w.stateDir, todos = [w.todo({ id: 1, uid: "u1", branch: "fix/old", merged: true }), w.todo({ id: 2, uid: "u2", branch: "fix/a", worktree: dir, check: shown })];
	assert.match(await w.call({ cwd: elsewhere, branch: "fix/a", repo: "/no/such" }).then(text), /Give repo as the full path of its folder/);
	assert.match(await w.call({ cwd: elsewhere, branch: "fix/a", repo: w.root, todos }).then(text), /^#1 /);
	assert.equal(Object.values(w.state.entries)[0]!.owner.todo?.uid, "u2", "its todo follows it");
	assert.match(await w.call({ cwd: elsewhere, branch: "fix/a", repo: "web" }).then(text), /^#1 /, "a known list by its name");
	assert.match(await w.call({ todos }).then(text), /^#1 /, "of two todos only one has something to hand over");
});

test("with `repo` the caller's own todo there decides, not the branch that folder is on; a merged one stays its own", async () => {
	open();
	await w.on();
	const { dir, head } = w.branch("fix/mine", { "a.txt": "mine\n" }), mine = w.todo({ id: 2, uid: "u2", branch: "fix/mine", worktree: dir, check: { shown: true, bound: true, head } }), elsewhere = w.stateDir;
	git(w.root, "checkout", "-q", "-b", "wip/theirs");
	commit(w.root, { "theirs.txt": "half\n" });
	assert.match(await w.call({ cwd: elsewhere, repo: w.root, todos: [mine] }).then(text), /^#1 .*fix\/mine/);
	assert.deepEqual(Object.values(w.state.entries).map((e) => e.branch), ["fix/mine"]);
	const other = w.todo({ id: 3, uid: "u3", branch: "fix/other", repo: join(w.root, ".git") });
	assert.match(await w.call({ cwd: elsewhere, repo: "web", todos: [mine, other] }).then(text), /^2 branches fit: fix\/mine, fix\/other\./);
	git(w.root, "branch", "-q", "fix/done", "main");
	const done = w.todo({ id: 4, uid: "u4", branch: "fix/done", merged: true, repo: join(w.root, ".git") });
	assert.match(await w.call({ cwd: w.root, todos: [done] }).then(text), /^fix\/done holds nothing that main does not have/);
	assert.match(await w.call({ cwd: elsewhere, repo: "web", todos: [done] }).then(text), /^fix\/done holds nothing that main does not have/);
	assert.equal(Object.keys(w.state.entries).length, 1);
	assert.match(await w.call({ do: "list", cwd: elsewhere, repo: w.root }).then(text), /fix\/mine|Ship list · web/, "a path names a list too");
});

test("a refusal names one thing to do", async () => {
	open();
	await w.on();
	const { dir, head } = w.branch("fix/a", { "a.txt": "two\n" }), at = (over: object = {}) => w.call({ cwd: dir, ...over }).then(text), sha = head.slice(0, 7);

	write(dir, { "a.txt": "dirty\n", "b.txt": "dirty\n", "loose.txt": "x" });
	assert.equal(await at(), "Not committed: a.txt, b.txt. Commit or stash them, then call ship again.");
	git(dir, "checkout", "-q", "--", ".");

	const check = (over: object) => at({ todos: [w.todo({ id: 7, branch: "fix/a", worktree: dir, check: { shown: false, bound: true, head, ...over } })] });
	assert.equal(await check({ command: "npm test" }), `Todo #7's check is not shown on ${sha}: npm test has not run there. Run it, then call ship again.`);
	assert.match(await check({ verdict: "seen on the page" }), /"seen on the page" is not recorded\. Record it\. If only the live version can show it, move it to a todo that waits for #7\./);
	assert.match(await check({ shown: true, head: "f".repeat(40) }), /check is not shown on/, "shown on another head");

	assert.equal(await at({ needs: ["#3"] }), "There is no #3.");
	assert.equal(await w.call({ todos: [w.todo({ id: 1, branch: "fix/a", worktree: dir }), w.todo({ id: 2, branch: "fix/b" })] }).then(text), "2 branches fit: fix/a, fix/b. Call ship with branch.");
	assert.match(await w.call({ branch: "fix/none" }).then(text), /web has no branch fix\/none/);
	assert.match(await w.call({}).then(text), /^main holds nothing that main does not have\.$/);
	git(dir, "checkout", "-q", "--detach");
	assert.match(await at(), /No branch is checked out here/);
	git(dir, "checkout", "-q", "fix/a");
	assert.match(await w.call({ cwd: w.dir }).then(text), /in no git repository/);
	assert.deepEqual(w.state.entries, {}, "nothing was registered on the way");

	const good = await w.call({ cwd: dir });
	assert.ok(good.ok, text(good));
	assert.match(good.text, /Not committed, so not in it: loose\.txt/);
});

test("something that cannot be undone is proposed as alone, and taking that back needs undo", async () => {
	open();
	await w.on();
	const { dir } = w.branch("feat/drop", { "migrations/0042.sql": "ALTER TABLE bills DROP COLUMN x;\n" });
	await w.review(dir);
	assert.match(text(await w.call({ cwd: dir, alone: false })), /^The diff holds "ALTER TABLE bills DROP COLUMN x;"\. Say in undo/);
	const r = await w.call({ cwd: dir });
	assert.ok(r.ok, text(r));
	assert.match(r.text, /strict \(it changes migrations\/0042\.sql\)/);
	assert.equal(w.state.entries[String(r.entry)]!.alone, true);
});

test("no review counts but the newest good one of that very head, by a reviewer child", async () => {
	open();
	await w.on();
	const { dir, head } = w.branch("fix/a", { "auth.ts": "two\n" }), refused = async (why: string) => assert.match(text(await w.call({ cwd: dir })), /needs a review|found something to repair/, why);
	await w.review(dir, { ok: true, findings: [{ level: "P1", text: "It rounds down" }] });
	await refused("ok with a P1 is no yes");
	await w.review(dir, { ok: true });
	await w.review(dir, { ok: false });
	await refused("the older good one");
	const next = commit(dir, { "auth.ts": "three\n" });
	await w.review(dir, { head, ok: true });
	await refused("a commit made while it read");
	assert.match(text(await w.review(dir, { agent: "worker" })), /Only a reviewer/);
	assert.match(text(await w.review(dir, { head: "0123456" })), /is no commit of this repository/);
	await refused("no reviewer said so");
	assert.ok((await w.review(dir, { head: next.slice(0, 10), findings: [{ level: "P2", text: "A name" }] })).ok);
	assert.ok((await w.call({ cwd: dir })).ok);
	const verdicts = w.events.filter((e) => e.ev === "verdict").length;
	await w.review(dir, { head: next, findings: [{ level: "P2", text: "A name" }] });
	assert.equal(w.events.filter((e) => e.ev === "verdict").length, verdicts, "the same word twice is one event");
});

test("a project on merge trains stays on them, and nothing of ship is made for it", async () => {
	open();
	write(w.root, { ".straw-boss/apps.json": JSON.stringify({ version: 1, apps: [{ name: "web", dir: ".", integration: { base: "main" } }] }) });
	commit(w.root, {}, "apps");
	git(w.root, "push", "-q", "origin", "main");
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" });
	assert.match(text(await w.review(dir)), /does not use ship/);
	assert.match(text(await w.call({ cwd: dir })), /^This project is on merge trains\. Send the slip as before\./);
	assert.match(text(await w.call({ do: "on", role: "boss" })), /merge trains/);
	assert.equal(existsSync(join(w.stateDir, "ship")), false);
});

test("a branch built on another one that the base lacks asks for the base, at the first call only", async () => {
	open({ ship: undefined, files: { "package.json": '{ "scripts": { "test": "node --test" } }' } });
	git(w.root, "checkout", "-q", "-b", "develop");
	commit(w.root, { "c.txt": "one\n" }, "develop");
	git(w.root, "push", "-q", "origin", "develop");
	git(w.root, "checkout", "-q", "main");
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" }, { from: "origin/develop" });
	git(dir, "push", "-q", "origin", "fix/a");
	assert.equal(text(await w.call({ cwd: dir })), 'fix/a is built on develop, which main lacks. Put "base": "develop" in .straw-boss/ship.json, then call ship again.');
	write(w.root, { ".straw-boss/ship.json": '{ "base": "develop" }' });
	assert.match(text(await w.call({ cwd: dir })), /sb joins into develop of .*, gate: npm test, /);
});

test("a repository whose tests sb cannot run by itself is asked for its gate, and nothing is made for it", async () => {
	open({ ship: undefined, files: { "package.json": '{ "scripts": { "test": "runner" }, "devDependencies": { "runner": "1.0.0" } }', "pnpm-lock.yaml": "x\n" } });
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" }), asks = /^sb does not guess the test command: \.straw-boss\/ship\.json needs "gate": pnpm-lock\.yaml is not npm's\. .*starts empty.*\[\] means no tests/;
	assert.match(text(await w.call({ cwd: dir })), asks);
	assert.match(text(await w.call({ do: "on", role: "boss" })), asks);
	assert.deepEqual(w.events, []);
	write(w.root, { ".straw-boss/ship.json": '{ "gate": "pnpm install --frozen-lockfile && pnpm test" }' });
	assert.match(text(await w.call({ cwd: dir })), /^First ship in web\..* gate: pnpm install --frozen-lockfile && pnpm test, /);
});

test("a branch is named by its whole name: a commit reached from one is none", async () => {
	open();
	await w.on();
	const a = w.branch("fix/a", { "a.txt": "two\n" });
	commit(a.dir, { "a.txt": "three\n" });
	await w.review(a.dir, { head: a.head });
	for (const branch of ["fix/a~1", "fix/a^", "fix", "fix/*"]) assert.match(text(await w.call({ cwd: a.dir, branch })), /has no branch/, branch);
	assert.deepEqual(w.state.entries, {});
});

test("off refuses, sends home what waits and tells its owner; on again takes it", async () => {
	open();
	await w.on();
	const { dir } = await w.entry("fix/a", { "a.txt": "two\n" });
	assert.match(text(await w.call({ do: "off" })), /Only the boss/);
	assert.ok((await w.call({ do: "off", role: "boss" })).ok);
	await w.settle();
	assert.match(w.told.at(-1)!.text, /#1 fix\/a \([0-9a-f]{7}\) was not merged: ship is off in web/);
	assert.match(text(await w.call({ cwd: dir })), /^ship is off in web/);
	await w.on();
	assert.ok((await w.call({ cwd: dir })).ok);
});

test("a clone of the same repository ships into the same list, and its commit is fetched by path", async () => {
	open();
	await w.on();
	const clone = join(w.dir, "clone");
	git(w.dir, "clone", "-q", w.origin, clone);
	git(clone, "config", "user.name", "Ben");
	git(clone, "config", "user.email", "ben@acme.example");
	git(clone, "checkout", "-q", "-b", "fix/far");
	const head = commit(clone, { "a.txt": "far\n" });
	await w.review(clone);
	const r = await w.call({ cwd: clone });
	assert.ok(r.ok, text(r));
	assert.equal(git(w.root, "cat-file", "-t", head), "commit");
	assert.equal(w.ship.views().length, 1);
});

test("the list says what waits, and an event of a newer sb stops everything", async () => {
	open();
	await w.on();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const list = await w.call({ do: "list" });
	assert.ok(list.ok);
	assert.match(list.text, /^Ship list · web · main\nWaiting #1 change fix\/a · 0 min · First check/);
	const view = w.ship.views()[0]!;
	assert.deepEqual([view.repo, view.base, view.on, view.lane.state, view.found, view.entries.map((e) => [e.place, e.state, e.guarding, e.owner?.name])], ["web", "main", "on", "idle", { gate: ["check", "test"], targets: [] }, [[1, "ready", true, "main-1"]]]);
	const file = join(w.home, "events.jsonl"), n = w.events.length;
	mkdirSync(join(w.home, "runs"), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ v: 1, n: n + 1, at: w.now, by: "sb", ev: "teleport" })}\n`, { flag: "a" });
	w.restart();
	await w.settle();
	assert.deepEqual([w.ship.views()[0]!.lane.state, w.ship.views()[0]!.lane.stop?.why.is], ["stopped", "unknown-event"]);
	assert.match(text(await w.call({ do: "go", role: "lead" })), /Update sb/);
});

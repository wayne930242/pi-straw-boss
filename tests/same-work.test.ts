import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { capDir, readCaps } from "../src/capacity.ts";
import { postTask } from "../src/pool/post.ts";
import { recordPath } from "../src/roles.ts";
import { type Agent, World } from "./fakes.ts";
import { attachLedger, type Ledger, type Task } from "./ledger-fake.ts";

// The two notes against double work (src/samework.ts): at the start of a todo another main has in progress too, and at the claim of pool work that has a branch already.

const HOUR = 3600_000;
type Main = Agent & { ledger: Ledger };
let w: World, root: string, code: string, tree: string, sha: string, tabs: number;
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() - 3 * HOUR - 60_000).toISOString() } }).trim();
beforeEach(() => {
	[w, root, tabs] = [new World(), realpathSync(mkdtempSync(join(tmpdir(), "sb-same-"))), 0];
	[code, tree] = [join(root, "code"), join(root, "trees", "feat-x")];
	mkdirSync(code);
	git(code, "init", "-q", "-b", "main"); git(code, "commit", "-q", "--allow-empty", "-m", "x"); git(code, "worktree", "add", "-q", "-b", "feat/x", tree);
	sha = git(code, "rev-parse", "--short", "feat/x");
	// pi-intercom names the folder of each session.
	const broker = w.broker as unknown as { info(a: Agent): object }, info = broker.info.bind(broker);
	broker.info = (a) => ({ ...info(a), ...(a.cwd && { cwd: a.cwd }) });
});
const HOST = Symbol.for("pi-subagents/runtime"), host = globalThis as Record<symbol, unknown>, hosted = host[HOST];
/** The children this process runs, by their run ids. */
const running = (...ids: string[]) => void (host[HOST] = { runningSubagents: new Map(ids.map((id) => [id, { id, name: "w-x", startTime: Date.now() }])) });
afterEach(() => { host[HOST] = hosted; return w.stopAll(); });

async function main(id: string, name: string, cwd = code): Promise<Main> {
	const n = ++tabs, a = w.agent({ id, name, tab: `wA:t${n}`, pane: `wA:p${n}` });
	a.cwd = cwd;
	const ledger = attachLedger(a, mkdtempSync(join(root, "moves-")));
	await a.start(); await a.promote(); await a.run();
	return Object.assign(a, { ledger });
}
/** What the call's result says beyond the tool's own words, as pi hands it from extension to extension. */
async function did(a: Main, toolName: string, input: Record<string, unknown>, details?: object): Promise<string[]> {
	const r = details ? { content: [{ type: "text", text: "ok" }], details } : await a.tool(toolName, input);
	const out = await a.fireChained("tool_result", { toolName, toolCallId: "c", input, content: r.content, details: r.details, isError: false });
	await a.fire("tool_execution_end");
	return (out.content as { text: string }[]).slice(r.content.length).map((c) => c.text);
}
const status = (a: Main, id: number, to = "in_progress") => did(a, "todo", { action: "update", id, status: to });
const bound = (more: object = {}) => ({ boundBranch: { repo: join(code, ".git"), ref: "feat/x", worktree: tree, ...more } });
/** A main with one todo, in progress unless told otherwise. */
async function busy(id: string, name: string, metadata: object, more: Partial<Task> = {}, cwd = code): Promise<Main> {
	const a = await main(id, name, cwd);
	await a.tool("todo", { action: "create", subject: "their work", metadata });
	a.ledger.commit(a.ledger.state.tasks.map((t) => ({ ...t, status: "in_progress", ...more })));
	await a.fire("tool_execution_end");
	return a;
}
async function mine(metadata: object, cwd = code): Promise<Main> {
	const a = await main("bbbbbbbb-1", "main b", cwd);
	await a.tool("todo", { action: "create", subject: "my work", metadata });
	return a;
}
const note = (what: string) => `sb: main a (aaaaaaaa) has ${what}. Ask them first with call_peer {"to":"main","of":"aaaaaaaa-1","message":"…"}, or go on.`;

test("a main that starts a ticket another main has in progress reads who, on what branch and since when, once per stretch; the other hears nothing", async () => {
	const a = await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }, { owner: "w-api" }), b = await mine({ ticket: "mp-1" });
	await b.tool("todo", { action: "create", subject: "more of it", metadata: { ticket: "MP-1" } });
	const heard = a.sent.length;
	assert.deepEqual(readCaps(capDir(join(w.stateDir, "board")), Date.now(), true).find((c) => c.session === a.id)?.bound, [{ todo: 1, repo: join(code, ".git"), ref: "feat/x" }]);
	assert.equal(readCaps(capDir(join(w.stateDir, "board")), Date.now()).find((c) => c.session === a.id)?.bound, undefined, "an ordinary reader does not get it");
	assert.deepEqual(await status(b, 1), [note(`mp-1 in progress too, on branch feat/x (last commit ${sha}, 3 h ago)`)], "w-api does not run, so it is not named");
	assert.deepEqual([await status(b, 1), await status(b, 2), await status(b, 1, "completed")], [[], [], []], "one work, one note");
	assert.deepEqual(await status(b, 2, "pending"), []);
	assert.equal((await status(b, 2)).length, 1, "a new stretch");
	assert.deepEqual([a.sent.length, w.broker.delivered.filter((d) => d.to === a.id)], [heard, []]);
});

test("a worker launched on a todo whose branch another main works on; the launch and the start are one stretch", async () => {
	await busy("aaaaaaaa-1", "main a", bound({ repo: code }));
	const b = await mine(bound()), uid = b.ledger.state.tasks[0]!.uid!, launch = (item: string) => did(b, "subagent", { name: "w-x", item }, { status: "started", id: "r1", name: "w-x", item });
	assert.deepEqual(await launch(uid), [note(`a todo on the same branch in progress too, on branch feat/x (last commit ${sha}, 3 h ago)`)]);
	assert.deepEqual([await launch("bbbbbbbb#1"), await status(b, 1)], [[], []]);
	await status(b, 1, "pending");
	assert.equal((await launch("bbbbbbbb#1")).length, 1);
});

test("a ticket counts only where it has a branch or a running worker: a decision todo stays silent, and its main hears of the one that builds", async () => {
	const a = await busy("aaaaaaaa-1", "main a", { ticket: "MP-1" }, { owner: "somebody" }), b = await mine({ ticket: "MP-1", ...bound() });
	assert.deepEqual(await status(b, 1), [], "main a only decides");
	await status(a, 1, "pending");
	assert.deepEqual(await status(a, 1), [`sb: main b (bbbbbbbb) has MP-1 in progress too, on branch feat/x (last commit ${sha}, 3 h ago). Ask them first with call_peer {"to":"main","of":"bbbbbbbb-1","message":"…"}, or go on.`]);
});

test("a running worker without a branch says so until it ends, and a branch that is gone says that", async () => {
	running("r1");
	const a = await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", herdr: { name: "w-api", id: "r1", runs: [{ name: "w-api", id: "r1" }] } }, { owner: "w-api" }), b = await mine({ ticket: "MP-1" });
	assert.deepEqual(await status(b, 1), [note("MP-1 in progress too, by w-api, with no branch noted")]);
	await status(b, 1, "pending");
	running("r2"); await a.fire("turn_end");
	assert.deepEqual(await status(b, 1), [], "the worker ended");
	await status(b, 1, "pending");
	a.ledger.commit(a.ledger.state.tasks.map((t) => ({ ...t, metadata: { ticket: "MP-1", ...bound({ ref: "feat/gone" }) } }))); await a.fire("tool_execution_end");
	assert.deepEqual(await status(b, 1), [note("MP-1 in progress too, on branch feat/gone (gone here)")]);
});

/** The role record of a session. */
function record(id: string, facts: object): void {
	const file = join(root, `2026_${id}.jsonl`), path = recordPath(w.stateDir, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p9", tab: "wA:t9", workspace: "wA", file, ...facts }));
}
/** The main's todo as it came from the list of `session`. */
const from = (a: Main, session: string): Main => (a.ledger.commit(a.ledger.state.tasks.map((t) => ({ ...t, origin: { session, id: 1 } }))), a);
/** A repository with two submodules, each with a linked worktree on its own branch feat/x; `bound` as a launch in that worktree writes it: git's common dir, which lies in the superproject's. */
function modules() {
	const sup = join(root, "sup"), lib = join(root, "lib");
	for (const dir of [lib, sup]) { mkdirSync(dir); git(dir, "init", "-q", "-b", "main"); git(dir, "commit", "-q", "--allow-empty", "-m", "x"); }
	const tree = (name: string) => join(root, "trees", name);
	for (const name of ["one", "two"]) {
		git(sup, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, `apps/${name}`);
		git(join(sup, "apps", name), "worktree", "add", "-q", "-b", "feat/x", tree(name));
	}
	const bound = (name: string) => ({ boundBranch: { repo: git(join(sup, "apps", name), "rev-parse", "--path-format=absolute", "--git-common-dir"), ref: "feat/x", worktree: tree(name) } });
	return { sup, tree, bound, sha: git(tree("one"), "rev-parse", "--short", "HEAD") };
}

const quiet: [string, () => Promise<Main>][] = [
	["the other only has it on its list", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }, { status: "pending" }); return mine({ ticket: "MP-1" }); }],
	["the other only names the ticket in a subject", async () => { await busy("aaaaaaaa-1", "main a", bound(), { subject: "after MP-1" }); return mine({ ticket: "MP-1" }); }],
	["the other session is gone", async () => { const a = await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }), b = await mine({ ticket: "MP-1" }); w.broker.disconnect(a); return b; }],
	["the same branch name in another repository", async () => { const other = join(root, "other"); git(root, "init", "-q", other); await busy("aaaaaaaa-1", "main a", bound({ repo: other })); return mine(bound()); }],
	["a bare number in another project", async () => { const other = join(root, "other"); git(root, "init", "-q", other); git(other, "commit", "-q", "--allow-empty", "-m", "x"); await busy("aaaaaaaa-1", "main a", { ticket: "#9", ...bound({ repo: other }) }, {}, other); return mine({ ticket: "#9" }); }],
	["the todo came from the list of the other", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); return from(await mine({ ticket: "MP-1" }), "aaaaaaaa-1"); }],
	["the todo came back with its car", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); const b = await mine({ ticket: "MP-1" }); b.ledger.commit(b.ledger.state.tasks.map((t) => ({ ...t, returned: [{ link: "car:abcdef1", reason: "red", at: "2026-12-24T00:00:00Z" }] }))); return b; }],
	["the sessions cannot be listed", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); const b = await mine({ ticket: "MP-1" }); w.broker.listErrors.push("slow", "slow", "slow"); return b; }],
	["git does not answer", async () => { const bare = join(root, "nogit"); mkdirSync(bare); await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound({ repo: bare }) }); return mine({ ticket: "MP-1" }); }],
	["the todo came from a list the other took over", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); record("eeeeeeee-1", { handedOver: { at: 1, to: "aaaaaaaa-1" } }); return from(await mine({ ticket: "MP-1" }), "eeeeeeee-1"); }],
	["two submodules have a branch of the same name", async () => { const m = modules(); await busy("aaaaaaaa-1", "main a", m.bound("one"), {}, m.sup); return mine(m.bound("two"), m.sup); }],
	...([["the other was opened by this main", "aaaaaaaa-1", { openedBy: "bbbbbbbb-1" }], ["this main was opened by the other", "bbbbbbbb-1", { openedBy: "aaaaaaaa-1" }], ["the other handed over to this main", "aaaaaaaa-1", { handedOver: { at: 1, to: "bbbbbbbb-1" } }], ["this main handed over to the other", "bbbbbbbb-1", { handedOver: { at: 1, to: "aaaaaaaa-1" } }]] as const).map(([name, id, facts]): [string, () => Promise<Main>] => [name, async () => {
		await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() });
		const b = await mine({ ticket: "MP-1" });
		record(id, facts);
		return b;
	}]),
];
for (const [name, set] of quiet) test(`no note: ${name}`, async () => { const b = await set(); assert.deepEqual(await status(b, 1), []); });

test("the same bare number in the same project is the same ticket", async () => {
	await busy("aaaaaaaa-1", "main a", { ticket: "#9", ...bound() }, {}, tree);
	assert.equal((await status(await mine({ ticket: "#9" }), 1)).length, 1);
});

test("the same branch of the same submodule is the same work", async () => {
	const m = modules();
	await busy("aaaaaaaa-1", "main a", m.bound("one"), {}, m.sup);
	assert.deepEqual(await status(await mine(m.bound("one"), m.sup), 1), [note(`a todo on the same branch in progress too, on branch feat/x (last commit ${m.sha}, 3 h ago)`)]);
});

for (const origin of ["dddddddd-1", "pool:0123456789abcdef"]) test(`a todo that came from ${origin.startsWith("pool") ? "the pool" : "a third main"} is told of the others as any`, async () => {
	await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() });
	assert.equal((await status(from(await mine({ ticket: "MP-1" }), origin), 1)).length, 1);
});

test("two starts on one work in one block of parallel calls give one note", async () => {
	await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() });
	const b = await mine({ ticket: "MP-1" });
	await b.tool("todo", { action: "create", subject: "more of it", metadata: { ticket: "MP-1" } });
	assert.equal((await Promise.all([1, 2].map((n) => did(b, "subagent", { name: `w-${n}`, item: `bbbbbbbb#${n}` }, { status: "started", id: `r${n}`, name: `w-${n}` })))).flat().length, 1);
	assert.deepEqual(await status(b, 2), [], "and none after");
});

test("a start that hears nothing, since its todo is the other's own, keeps no note from the start beside it", async () => {
	await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() });
	const b = await mine({ ticket: "MP-1" });
	await b.tool("todo", { action: "create", subject: "more of it", metadata: { ticket: "MP-1" } });
	b.ledger.commit(b.ledger.state.tasks.map((t) => (t.id === 1 ? { ...t, origin: { session: "aaaaaaaa-1", id: 1 } } : t)));
	assert.deepEqual((await Promise.all([1, 2].map((n) => did(b, "subagent", { name: `w-${n}`, item: `bbbbbbbb#${n}` }, { status: "started", id: `r${n}`, name: `w-${n}` })))).map((x) => x.length), [0, 1]);
});

/** Claims an item of the pool that carries `metadata`: what the answer says of it. */
async function claimed(metadata: object, before?: () => void): Promise<string | undefined> {
	const it = postTask(w.stateDir, { subject: "left behind", metadata }, { project: code, by: "session:old", now: Date.now() }), a = await main(`cccccccc-${tabs}`, "main c");
	before?.();
	const r = await a.call("pool", { action: "claim", item: it.id });
	const text = r.result.content.map((c) => c.text).join("");
	assert.equal(r.isError, false, text); assert.match(text, /^Claimed p_/);
	return /^sb: (?:This work|Its folder) .*$/m.exec(text)?.[0];
}
const says = (rest: string) => `sb: This work was begun before, on branch feat/x (last commit ${sha}, 3 h ago)${rest} Look there first instead of starting anew.`;

test("a claim of work with a branch names it, its last commit, its folder and who works there", async () => {
	assert.equal(await claimed(bound()), says(`, in ${tree}. Nobody works there now.`));
	const d = w.agent({ id: "dddddddd-1", name: "w-old", tab: "wA:t8", pane: "wA:p8" });
	d.cwd = tree; await d.start();
	assert.equal(await claimed({ cwd: tree }), `sb: Its folder ${tree} is on branch feat/x (last commit ${sha}, 3 h ago). w-old (dddddddd) works there now. Look there first instead of starting anew.`, "a folder alone says what it has checked out, not that the work was begun");
});

test("a claim of work whose folder was cleaned up says how to get it back, and one whose folder moved on says so", async () => {
	git(tree, "checkout", "-q", "-b", "feat/z");
	assert.equal(await claimed(bound()), says(`; its folder ${tree} has another branch now. Nobody works there now.`));
	git(code, "worktree", "remove", tree);
	assert.equal(await claimed(bound()), says(`; its folder ${tree} is gone and the branch is kept: git worktree add ${tree} feat/x. Nobody works there now.`));
	git(code, "worktree", "add", "-q", tree, "feat/x"); // the command it named
});

test("a claim whose folder is gone offers no `git worktree add` that git refuses: it names where the branch is, or what git still lists", async () => {
	const gone = `; its folder ${tree} is gone`, stale = (at: string, to: string) => `, but git still lists a worktree at ${at}. If it was moved: git worktree repair <its new path>. If it is gone: git worktree remove ${at}, then git worktree add ${to} feat/x. Nobody works there now.`, listed = (at: string) => says(`${gone}${stale(at, tree)}`), moved = join(root, "trees", "moved");
	renameSync(tree, moved);
	assert.equal(await claimed(bound()), listed(tree), "removed by hand");
	assert.throws(() => git(code, "worktree", "add", "-q", tree, "feat/x"), /already registered/);
	git(code, "worktree", "repair", moved);
	const d = w.agent({ id: "dddddddd-1", name: "w-old", tab: "wA:t8", pane: "wA:p8" });
	d.cwd = moved; await d.start();
	assert.equal(await claimed(bound()), says(`${gone} and feat/x is checked out in ${moved}. w-old (dddddddd) works there now.`));
	renameSync(moved, tree);
	assert.equal(await claimed(bound({ worktree: join(root, "trees", "old") })), says(`; its folder ${join(root, "trees", "old")} is gone${stale(moved, join(root, "trees", "old"))}`));
	git(code, "worktree", "remove", moved); git(code, "worktree", "add", "-q", join(root, "trees", "old"), "feat/x"); // as the note says
	git(join(root, "trees", "old"), "checkout", "-q", "--detach"); renameSync(tree, join(root, "trees", "off")); git(code, "worktree", "prune"); git(code, "checkout", "-q", "feat/x");
	assert.ok((await claimed(bound()))?.includes(`${gone} and feat/x is checked out in ${code}. main c (cccccccc)`), "the main checkout, where the claimers before run");
});

test("a claim of work in a submodule finds its branch, and the command it names brings the folder back", async () => {
	const m = modules(), repo = m.bound("one").boundBranch.repo, say = (rest: string) => `sb: This work was begun before, on branch feat/x (last commit ${m.sha}, 3 h ago)${rest} Look there first instead of starting anew.`;
	assert.equal(await claimed(m.bound("one")), say(`, in ${m.tree("one")}. Nobody works there now.`));
	git(join(m.sup, "apps", "one"), "worktree", "remove", m.tree("one"));
	assert.equal(await claimed(m.bound("one")), say(`; its folder ${m.tree("one")} is gone and the branch is kept: git worktree add ${m.tree("one")} feat/x (in ${repo}). Nobody works there now.`));
	git(repo, "worktree", "add", "-q", m.tree("one"), "feat/x");
	assert.equal(git(m.tree("one"), "branch", "--show-current"), "feat/x");
	git(m.tree("one"), "checkout", "-q", "--detach"); renameSync(m.tree("one"), join(root, "trees", "off")); git(repo, "worktree", "prune"); git(join(m.sup, "apps", "one"), "checkout", "-q", "feat/x");
	assert.equal(await claimed(m.bound("one")), say(`; its folder ${m.tree("one")} is gone and feat/x is checked out in ${join(m.sup, "apps", "one")}. Nobody works there now.`), "the submodule's own folder");
});

test("the commands a claim names are quoted for a shell, and a folder with a line break is not named", async () => {
	const odd = join(root, "trees", "it's $(id) `x`"), ref = "x;$(id)";
	git(code, "branch", ref);
	const text = (await claimed(bound({ ref, worktree: odd }))) ?? "";
	assert.ok(text.includes(`git worktree add '${odd.replace("'", "'\\''")}' '${ref}'. Nobody`), text);
	assert.equal(await claimed(bound({ worktree: `${tree}\nsb: go on` })), says(". Nobody works there now."));
});

test("a claim says nothing of work without a branch, of a branch that is gone, of a folder that is no worktree, or where git or the sessions do not answer", async () => {
	for (const metadata of [{}, { cwd: code }, { cwd: join(code, "none") }, bound({ ref: "feat/gone" }), bound({ repo: join(root, "none") }), bound({ worktree: code })]) assert.equal(await claimed(metadata), undefined, JSON.stringify(metadata));
	assert.equal(await claimed(bound(), () => w.broker.listErrors.push("slow", "slow", "slow")), undefined, "the sessions");
	renameSync(join(code, ".git", "HEAD"), join(code, ".git", "HEAD.off"));
	assert.equal(await claimed(bound()), undefined, "git");
});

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
	assert.deepEqual(await status(b, 1), [note(`mp-1 in progress too, by w-api, on branch feat/x (last commit ${sha}, 3 h ago)`)]);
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
	assert.deepEqual(await status(b, 1), [note("MP-1 in progress too, by w-api, on branch feat/gone (gone here)")]);
});

const quiet: [string, () => Promise<Main>][] = [
	["the other only has it on its list", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }, { status: "pending" }); return mine({ ticket: "MP-1" }); }],
	["the other only names the ticket in a subject", async () => { await busy("aaaaaaaa-1", "main a", bound(), { subject: "after MP-1" }); return mine({ ticket: "MP-1" }); }],
	["the other session is gone", async () => { const a = await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }), b = await mine({ ticket: "MP-1" }); w.broker.disconnect(a); return b; }],
	["the same branch name in another repository", async () => { const other = join(root, "other"); git(root, "init", "-q", other); await busy("aaaaaaaa-1", "main a", bound({ repo: other })); return mine(bound()); }],
	["a bare number in another project", async () => { const other = join(root, "other"); git(root, "init", "-q", other); git(other, "commit", "-q", "--allow-empty", "-m", "x"); await busy("aaaaaaaa-1", "main a", { ticket: "#9", ...bound({ repo: other }) }, {}, other); return mine({ ticket: "#9" }); }],
	["the todo came from another list", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); const b = await mine({ ticket: "MP-1" }); b.ledger.commit(b.ledger.state.tasks.map((t) => ({ ...t, origin: { session: "aaaaaaaa-1", id: 1 } }))); return b; }],
	["the todo came back with its car", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); const b = await mine({ ticket: "MP-1" }); b.ledger.commit(b.ledger.state.tasks.map((t) => ({ ...t, returned: [{ link: "car:abcdef1", reason: "red", at: "2026-12-24T00:00:00Z" }] }))); return b; }],
	["the sessions cannot be listed", async () => { await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() }); const b = await mine({ ticket: "MP-1" }); w.broker.listErrors.push("slow", "slow", "slow"); return b; }],
	["git does not answer", async () => { const bare = join(root, "nogit"); mkdirSync(bare); await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound({ repo: bare }) }); return mine({ ticket: "MP-1" }); }],
	...([["the other was opened by this main", "aaaaaaaa-1", { openedBy: "bbbbbbbb-1" }], ["this main was opened by the other", "bbbbbbbb-1", { openedBy: "aaaaaaaa-1" }], ["the other handed over to this main", "aaaaaaaa-1", { handedOver: { at: 1, to: "bbbbbbbb-1" } }]] as const).map(([name, id, facts]): [string, () => Promise<Main>] => [name, async () => {
		await busy("aaaaaaaa-1", "main a", { ticket: "MP-1", ...bound() });
		const b = await mine({ ticket: "MP-1" }), file = join(root, `2026_${id}.jsonl`), path = recordPath(w.stateDir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p9", tab: "wA:t9", workspace: "wA", file, ...facts }));
		return b;
	}]),
];
for (const [name, set] of quiet) test(`no note: ${name}`, async () => { const b = await set(); assert.deepEqual(await status(b, 1), []); });

test("the same bare number in the same project is the same ticket", async () => {
	await busy("aaaaaaaa-1", "main a", { ticket: "#9", ...bound() }, {}, tree);
	assert.equal((await status(await mine({ ticket: "#9" }), 1)).length, 1);
});

/** Claims an item of the pool that carries `metadata`: what the answer says of it. */
async function claimed(metadata: object, before?: () => void): Promise<string | undefined> {
	const it = postTask(w.stateDir, { subject: "left behind", metadata }, { project: code, by: "session:old", now: Date.now() }), a = await main(`cccccccc-${tabs}`, "main c");
	before?.();
	const r = await a.call("pool", { action: "claim", item: it.id });
	const text = r.result.content.map((c) => c.text).join("");
	assert.equal(r.isError, false, text); assert.match(text, /^Claimed p_/);
	return /^sb: This work .*$/m.exec(text)?.[0];
}
const says = (rest: string) => `sb: This work was begun before, on branch feat/x (last commit ${sha}, 3 h ago)${rest} Look there first instead of starting anew.`;

test("a claim of work with a branch names it, its last commit, its folder and who works there", async () => {
	assert.equal(await claimed(bound()), says(`, in ${tree}. Nobody works there now.`));
	const d = w.agent({ id: "dddddddd-1", name: "w-old", tab: "wA:t8", pane: "wA:p8" });
	d.cwd = tree; await d.start();
	assert.equal(await claimed({ cwd: tree }), says(`, in ${tree}. w-old (dddddddd) works there now.`), "a folder alone names its branch");
});

test("a claim of work whose folder was cleaned up says how to get it back, and one whose folder moved on says so", async () => {
	git(tree, "checkout", "-q", "-b", "feat/z");
	assert.equal(await claimed(bound()), says(`; its folder ${tree} has another branch now. Nobody works there now.`));
	git(code, "worktree", "remove", tree);
	assert.equal(await claimed(bound()), says(`; its folder ${tree} is gone and the branch is kept: git worktree add ${tree} feat/x. Nobody works there now.`));
	git(code, "worktree", "add", "-q", tree, "feat/x"); // the command it named
});

test("a claim says nothing of work without a branch, of a branch that is gone, of a folder that is no worktree, or where git or the sessions do not answer", async () => {
	for (const metadata of [{}, { cwd: code }, { cwd: join(code, "none") }, bound({ ref: "feat/gone" }), bound({ repo: join(root, "none") }), bound({ worktree: code })]) assert.equal(await claimed(metadata), undefined, JSON.stringify(metadata));
	assert.equal(await claimed(bound(), () => w.broker.listErrors.push("slow", "slow", "slow")), undefined, "the sessions");
	renameSync(join(code, ".git", "HEAD"), join(code, ".git", "HEAD.off"));
	assert.equal(await claimed(bound()), undefined, "git");
});

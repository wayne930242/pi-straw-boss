import assert from "node:assert/strict";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { launchPiSubagent } from "@weihung1017/maestro/adapters/pi/launch";
import { launchOperationsFromSurface } from "@weihung1017/maestro/adapters/pi/launch-operations";
import { shellQuote } from "@weihung1017/maestro/core/shell";
import { hostSurfaceBinding as binding, registerOrcaQuit } from "../src/host/host-surface.ts";
import { OrcaNetLinks } from "../src/host/orca-net-links.ts";
import { fakePi } from "./host-fake.ts";

const config = { mode: "grouped", maxPerTab: 8, direction: "right" } as const;
const key = (id: string) => ({ handle: `term_${id}`, worktreeId: "repo::/工作", incarnationId: `inc-${id}` });
const pane = (id: string) => ({ ...key(id), tabId: "tab", executionHostId: "local", worktreePath: "/canary", leafId: `leaf-${id}`,
	ptyId: `pty-${id}`, writable: true, connected: true, title: "canary" });
const parent = pane("parent"), one = pane("one"), two = pane("two");
const owner = () => binding.createProvider({ backend: "legacy" }, config, () => "/bin/bash");

// Only this fake executable is reachable. Never run the sent line, read a session, or use a real agent directory.
function world(t: TestContext) {
	const env = process.env, root = mkdtempSync(join(env.SB_TEST_ROOT!, "net-")), agent = join(root, "agent"), state = join(root, "state");
	mkdirSync(agent);
	process.env = { ...env, PATH: root, PI_CODING_AGENT_DIR: agent, TERM_PROGRAM: "Orca", ORCA_TERMINAL_HANDLE: parent.handle, ORCA_WORKTREE_ID: parent.worktreeId };
	t.after(() => { owner(); process.env = env; });
	writeFileSync(join(root, "orca"), `#!${process.execPath}
const fs = require('node:fs'), file = ${JSON.stringify(state)}, s = JSON.parse(fs.readFileSync(file));
const op = process.argv[3], arg = k => process.argv[process.argv.indexOf(k)+1];
let result;
if (op === 'list') result = {terminals:s.rows,totalCount:s.rows.length,truncated:false,hostScope:{hostIds:['local'],omittedHostIds:[]}};
if (op === 'split') { s.rows.push(s.next); result = {split:s.next}; }
if (op === 'send') result = {send:{handle:arg('--terminal'),accepted:!s.fail,bytesWritten:Buffer.byteLength(arg('--text'))+1}};
if (op === 'close') { s.rows = s.rows.filter(r => r.handle !== arg('--terminal')); result = {close:{handle:arg('--terminal')}}; }
fs.writeFileSync(file, JSON.stringify(s));
console.log(JSON.stringify({ok:true,result}));
`, { mode: 0o700 });
	const rows = (rows: object[], next = one, fail = false) => writeFileSync(state, JSON.stringify({ rows, next, fail }));
	rows([parent]);
	const host = owner(), dir = join(agent, "straw-boss", "orca-net");
	assert.equal(host.name, "orca");
	const files = () => existsSync(dir) ? readdirSync(dir) : [];
	const record = () => {
		const names = files();
		assert.equal(names.length, 1, "one atomic snapshot per owner with dispatched children");
		assert.match(names[0]!, /^[0-9a-f-]{36}\.json$/);
		const path = join(dir, names[0]!);
		assert.equal(statSync(dir).mode & 0o777, 0o700);
		assert.equal(statSync(path).mode & 0o777, 0o600);
		const raw = readFileSync(path, "utf8");
		assert.doesNotMatch(raw, /canary/);
		return JSON.parse(raw) as { updatedAt: number; children: unknown[] };
	};
	const create = () => host.createSurface({ cwd: root, name: "canary title" });
	const send = (id: string, command = "pi") => host.runScript(id, command, {
		scriptPath: join(root, `canary-${id}.sh`), scriptPreamble: "# Subagent resume script for canary\n# Session: canary",
	});
	return { host, root, dir, files, record, rows, create, send };
}

test("a real Maestro launch publishes only verified identities and labels, atomically; final absence unlinks", async t => {
	const w = world(t);
	const run = await launchPiSubagent({
		kind: "fresh", name: "審查-1", agent: "reviewer", cwd: w.root, task: "canary PI_SUBAGENT_NAME='canary'",
		parent: { cwd: w.root, sessionDir: w.root, sessionId: "canary", sessionFile: join(w.root, "canary.jsonl") },
		behavior: { deniedTools: [], autoExit: true, interactive: false, sessionMode: "standalone" },
		runtimePlan: { model: "test/canary", modelId: "canary", provider: "test", modelSource: "parent", thinking: "low", thinkingSource: "parent" },
	}, launchOperationsFromSurface(w.host, config));
	const first = w.record(), child = { ...key("one"), name: "審查-1", role: "reviewer" };
	assert.ok(Number.isSafeInteger(first.updatedAt) && first.updatedAt > 0);
	assert.deepEqual(first, { version: 1, pid: process.pid, updatedAt: first.updatedAt, parent: key("parent"), children: [child] });
	const path = join(w.dir, w.files()[0]!);
	w.rows([parent, one], two);
	const id = await w.create();
	assert.deepEqual(w.record().children, [child]);
	// Held open: Linux gives the number of a freed inode to the next file at once.
	const before = openSync(path, "r"), inode = fstatSync(before).ino;
	t.after(() => closeSync(before));
	await w.send(id, `PI_SUBAGENT_NAME=${shellQuote("x".repeat(300))} PI_SUBAGENT_AGENT='canary\n' pi " PI_SUBAGENT_NAME='canary' "`);
	assert.deepEqual(w.record().children, [child, key("two")]);
	assert.notEqual(statSync(path).ino, inode);
	await w.host.closeSurface(run.surface);
	assert.deepEqual(w.record().children, [key("two")]);
	w.rows([parent]);
	assert.equal((await w.host.inspectSurface(id)).kind, "missing");
	assert.deepEqual(w.files(), []);
});

test("a split or uncertain send never publishes, even on later observations", async t => {
	const w = world(t);
	w.rows([parent], one, true);
	const id = await w.create();
	assert.deepEqual(w.files(), []);
	await assert.rejects(async () => w.send(id), /unconfirmed/);
	await w.host.listSurfaces();
	assert.deepEqual(w.files(), []);
});

test("only fresh local identity evidence renews a lease; replacement cannot be relinked by handle", async t => {
	const w = world(t), id = await w.create();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 });
	await w.send(id, `PI_SUBAGENT_NAME='review' pi --message " PI_SUBAGENT_AGENT='canary' "`);
	assert.deepEqual(w.record().children, [{ ...key("one"), name: "review" }]);
	t.mock.timers.tick(15_000);
	await w.host.listSurfaces();
	assert.equal(w.record().updatedAt, 115_000);
	t.mock.timers.tick(30_001);
	assert.deepEqual(w.files(), []);
	await w.host.listSurfaces();
	assert.equal(w.record().updatedAt, 145_001);
	w.rows([parent, { ...one, incarnationId: "reused" }]);
	assert.equal((await w.host.inspectSurface(id)).kind, "unavailable");
	assert.deepEqual(w.files(), []);
	w.rows([parent, one]);
	assert.equal((await w.host.inspectSurface(id)).kind, "present");
	assert.deepEqual(w.files(), []);
});

test("parent invalidation withdraws the display without changing owned surface inspection", async t => {
	const w = world(t), id = await w.create();
	await w.send(id);
	assert.deepEqual(w.record().children, [key("one")]);
	w.rows([{ ...parent, executionHostId: "ssh" }, one]);
	assert.equal((await w.host.inspectSurface(id)).kind, "present");
	assert.deepEqual(w.files(), []);
});

test("a retired owner cannot refresh its record, including after a change of profile", async t => {
	const w = world(t), id = await w.create();
	await w.send(id);
	w.record();
	const other = mkdtempSync(join(w.root, "other-"));
	process.env.PI_CODING_AGENT_DIR = other;
	await w.host.listSurfaces();
	assert.deepEqual(w.files(), []);
	assert.deepEqual(readdirSync(other), []);
});

test("owner replacement and process exit unlink just that owner, without reviving an old one", async t => {
	const w = world(t), before = new Set(process.listeners("exit"));
	await w.send(await w.create());
	w.record();
	const first = w.files()[0];
	const successor = owner();
	assert.deepEqual(w.files(), []);
	await w.host.listSurfaces();
	assert.deepEqual(w.files(), []);
	w.rows([parent, one], two);
	const id = await successor.createSurface({ name: "two", cwd: w.root });
	await successor.runScript(id, "pi", { scriptPath: join(w.root, "second"), scriptPreamble: "# Subagent launch script for two" });
	assert.deepEqual(w.record().children, [key("two")]);
	assert.notEqual(w.files()[0], first);
	const exits = process.listeners("exit").filter(fn => !before.has(fn));
	assert.equal(exits.length, 1);
	exits[0]!(0);
	assert.deepEqual(w.files(), []);
});

test("reload keeps the current owner, quit retires it and subsequent inspections cannot write", async t => {
	const w = world(t), f = fakePi("host");
	registerOrcaQuit(f.pi);
	await w.send(await w.create());
	const first = w.record();
	await f.emit("session_shutdown", { reason: "reload" });
	assert.deepEqual(w.record(), first);
	const next = fakePi("host");
	registerOrcaQuit(next.pi);
	await next.emit("session_shutdown", { reason: "quit" });
	await w.host.listSurfaces();
	assert.deepEqual(w.files(), []);
});

test("canaries outside the assignment prefix never become labels, even across quotes; retirement wins over late receipts", t => {
	const w = world(t), links = new OrcaNetLinks();
	t.after(links.stop);
	const canary = ` PI_SUBAGENT_NAME='canary' PI_SUBAGENT_AGENT='canary' `;
	for (const prefix of ["", "'", "\\", "\n", " /", "密", "a".repeat(512)]) {
		const value = shellQuote(prefix + canary);
		const finish = links.begin(parent, one);
		finish(`cd ${value} && PI_CODING_AGENT_DIR=${value} PI_SUBAGENT_NAME=${shellQuote("O'Brien")} pi ${value} ${canary}`);
		assert.deepEqual(w.record().children, [{ ...key("one"), name: "O'Brien" }]);
		links.forget(one);
	}
	const finish = links.begin(parent, two);
	links.stop();
	finish("pi");
	assert.deepEqual(w.files(), []);
});

test("a filesystem failure leaves launch, inspection and close intact", async t => {
	const w = world(t);
	writeFileSync(join(w.dir, ".."), "not a directory");
	const id = await w.create();
	await w.send(id);
	assert.equal((await w.host.inspectSurface(id)).kind, "present");
	await w.host.closeSurface(id);
	assert.deepEqual(w.files(), []);
});

test("a redirected record directory neither receives data nor interferes with launch and close", async t => {
	const w = world(t), other = mkdtempSync(join(w.root, "other-"));
	mkdirSync(join(w.dir, ".."), { recursive: true });
	symlinkSync(other, w.dir);
	const id = await w.create();
	await w.send(id);
	assert.equal((await w.host.inspectSurface(id)).kind, "present");
	await w.host.closeSurface(id);
	assert.deepEqual(readdirSync(other), []);
});

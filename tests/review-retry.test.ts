import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setHostState } from "../src/host/state.ts";
import { simpleApi } from "../src/host/surface.ts";
import { checkReview } from "../src/review/start.ts";
import { createThreads, SWEEP_MS, type ThreadsDeps } from "../src/server/threads.ts";
import { THREAD_TOOLS } from "../src/threadtools.ts";
import { type Agent, until } from "./fakes.ts";
import { fakePi } from "./host-fake.ts";
import { computer, heard, launch, thread, toolsFor } from "./thread-world.ts";

// Exercise Pi admission, the sb-owned tool and the real control socket. Only the engine and Herdr are stand-ins.
type Args = Record<string, unknown>;
const started = (id: string) => ({ content: [], details: { status: "started", id } });
function engine(p: Agent, execute: (args: Args) => Promise<unknown>) {
	const f = fakePi("review-retry");
	f.pi.events.emit = (channel, data) => p.emit(channel, data);
	simpleApi(f.pi, { persistentRole: () => false }).registerTool({
		name: "subagent", parameters: {}, execute: (_id: string, args: Args) => execute(args),
	} as never);
	p.tools.set("subagent", f.tools[0]!.tool as never);
}
const board = async (p: Agent) => (await p.tool("board_read", { thread: "T1" })).details as { review?: string; progress: { phase: string; reason: string }; closed?: { tag: string } };
async function ready() {
	const c = await computer(), p = c.parent;
	await p.tool("boss_pair", { worker: "w", reviewer: "r" });
	const w = launch(c, p.id, { id: "kid-w", name: "w", agent: "worker" });
	await w.start();
	await thread(w, "thread_post", { tag: "review", to: ["reviewer"], text: "ready" });
	const { review } = await board(p);
	assert.ok(review);
	return { c, p, args: { name: "r", agent: "reviewer", review, task: "Thread: T1" } };
}
async function reload(p: Agent) {
	const { world, id, pane, name } = p;
	await p.stop("reload");
	const next = world.agent({ id, pane, name, entries: p.entries });
	await next.start(); await next.promote();
	return next;
}

for (const failure of ["throw", "isError", "isError with error status"] as const) test(`pre-provider ${failure} lets the corrected request start exactly one reviewer`, async () => {
	const { p, args } = await ready();
	let starts = 0;
	engine(p, async input => {
		if (input.model === "typo/model") {
			if (failure === "throw") throw new Error("Unknown model: typo/model");
			return { isError: true, content: [{ type: "text", text: "invalid launch" }], details: failure === "isError" ? {} : { status: "error" } };
		}
		await checkReview(false); await checkReview(true);
		starts++;
		return started("kid-r");
	});
	const failed = await p.call("subagent", { ...args, model: "typo/model" });
	assert.equal(failed.isError, true);
	assert.match(failed.result.content[0]!.text!, /Unknown model|invalid launch/);
	assert.equal(starts, 0);
	const results = await Promise.all([p.call("subagent", args), p.call("subagent", args)]);
	assert.equal(results.filter(r => !r.isError).length, 1, JSON.stringify(results));
	assert.equal(starts, 1);
	assert.equal((await board(p)).progress.phase, "running");
});

test("the next owner turn reconciles a lost refusal without needing a blind subagent call", async () => {
	const { c, p, args } = await ready(), ask = c.world.ask;
	c.world.ask = (q, options) => q.op === "release" ? Promise.reject(new Error("lost")) : ask(q, options);
	engine(p, async () => { throw new Error("Unknown model"); });
	assert.equal((await p.call("subagent", args)).isError, true);
	assert.equal((await board(p)).review, undefined);
	c.world.ask = ask;
	await p.run();
	assert.equal((await board(p)).review, args.review);
});

test("a confirmed refusal survives a lost release and both restarts; its receipt cannot release the next attempt", async () => {
	const { c, p, args } = await ready(), ask = c.world.ask;
	let lost = 0, starts = 0;
	c.world.ask = async (q, options) => {
		if (q.cmd === "thread-launch" && q.op === "release") { lost++; return { ok: false, error: "disconnected" }; }
		return ask(q, options);
	};
	engine(p, async () => ({ content: [], details: { error: "herdr not available" } }));
	assert.deepEqual((await p.call("subagent", args)).result.details, { error: "herdr not available" });
	assert.ok(lost > 0);
	assert.match((await board(p)).progress.reason, /unconfirmed/);
	await c.restart();
	const next = await reload(p);
	engine(next, async () => { await checkReview(true); starts++; throw new Error("lost acknowledgement"); });
	const retried = await next.call("subagent", args);
	assert.match(retried.result.content[0]!.text!, /lost acknowledgement/);
	assert.equal(starts, 1);
	await c.restart();
	const again = await reload(next);
	engine(again, async () => { await checkReview(true); starts++; return started("duplicate"); });
	assert.equal((await again.call("subagent", args)).isError, true);
	assert.equal((await board(again)).review, undefined);
	assert.match((await board(again)).progress.reason, /unconfirmed/);
	assert.equal(starts, 1);
});

test("a lost claim response is not a refusal receipt; no release on owner or server restart", async () => {
	const { c, p, args } = await ready(), ask = c.world.ask;
	let starts = 0;
	const run = async () => { starts++; return started("unexpected"); };
	engine(p, run);
	c.world.ask = async (q, options) => {
		const response = await ask(q, options);
		if (q.op === "claim" && response.ok) throw new Error("lost claim response");
		return response;
	};
	assert.match((await p.call("subagent", args)).result.content[0]!.text!, /lost claim response/);
	await c.restart();
	const next = await reload(p);
	engine(next, run);
	await next.run();
	assert.equal((await next.call("subagent", args)).isError, true);
	assert.match((await board(next)).progress.reason, /unconfirmed/);
	assert.equal(starts, 0);
});

test("a child in the host registry takes precedence over a failure before the engine returned its id", async t => {
	const { c, p, args } = await ready(), key = Symbol.for("pi-subagents/runtime"), old = Object.getOwnPropertyDescriptor(globalThis, key);
	const runs = new Map<string, { name: string; id: string; sessionFile: string }>();
	Object.defineProperty(globalThis, key, { configurable: true, value: { runningSubagents: runs } });
	t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
	engine(p, async () => {
		runs.set("kid-r", { name: args.name, id: "kid-r", sessionFile: join(c.sessions, "kid-r.jsonl") });
		throw new Error("lost response");
	});
	assert.equal((await p.call("subagent", args)).isError, true);
	const meta = JSON.parse(readFileSync(join(c.world.stateDir, "threads", p.id, "T1.json"), "utf8"));
	assert.equal(meta.gate.launch.child, "kid-r");
	runs.clear();
	await c.restart();
	assert.equal((await p.call("subagent", args)).isError, true);
	assert.equal(runs.size, 0);
});

for (const outcome of ["abort", "isError", "uncertain", "missing ack", "child on error"] as const) test(`${outcome}: no replay from silence or an empty registry`, async () => {
	const { c, p, args } = await ready();
	let attempts = 0;
	engine(p, async () => {
		attempts++;
		await checkReview(false);
		if (outcome === "uncertain") return { isError: true, content: [], details: { status: "uncertain", launchFailure: "unknown" } };
		if (outcome === "missing ack") return { content: [], details: {} };
		if (outcome === "child on error") return { isError: true, content: [], details: { id: "acquired", error: "no ack" } };
		await checkReview(true);
		if (outcome === "abort") throw new DOMException("aborted", "AbortError");
		return { isError: true, content: [], details: { error: "Unknown model: typo/model" } };
	});
	await p.call("subagent", args);
	await c.restart();
	assert.equal((await p.call("subagent", args)).isError, true);
	assert.equal(attempts, 1);
	const row = await board(p);
	assert.equal(row.review, undefined);
	assert.match(row.progress.reason, /unconfirmed/);
});

test("a delayed fallback cannot use an in-flight validation after a confirmed refusal, even if release was lost", async () => {
	const { c, p, args } = await ready(), ask = c.world.ask;
	const validated = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
	let fallback: Promise<void> | undefined;
	c.world.ask = async (q, options) => {
		if (q.op === "release") throw new Error("connection lost");
		const reply = await ask(q, options);
		if (q.op === "validate") { validated.resolve(); await proceed.promise; }
		return reply;
	};
	engine(p, async () => {
		fallback = checkReview(true);
		await validated.promise;
		return { content: [], details: { error: "refused" } };
	});
	try { await p.call("subagent", args); } finally { proceed.resolve(); }
	assert.ok(fallback);
	await assert.rejects(fallback, /refused|no longer|closed|expired/);
});

for (const state of ["off", "stood-down", "failed", "pending"] as const) test(`host ${state}: refuse new pairs before reservation; keep existing members and ordinary launches`, async () => {
	const c = await computer(), p = c.parent;
	await p.tool("boss_pair", { worker: "w", reviewer: "r" });
	const reviewer = launch(c, p.id, { id: "kid-r", name: "r", agent: "reviewer", allow: toolsFor("reviewer") });
	await reviewer.start();
	setHostState({ state, from: "test", why: "another extension", others: [], error: "load error" });
	let pairs = 0;
	const ask = c.world.ask;
	c.world.ask = (q, options) => { if (q.cmd === "thread-pair") pairs++; return ask(q, options); };
	const denied = await p.call("boss_pair", { worker: "new-w", reviewer: "new-r" });
	assert.equal(pairs, 0, "never reserve names that this host cannot serve");
	assert.equal(denied.isError, true);
	assert.match(denied.result.content[0]!.text!, /sb host.*doctor/i);
	assert.equal((await board(p)).progress.phase, "running");
	assert.ok((await thread(reviewer, "thread_post", { tag: "done", to: ["worker"], text: "done" })).closed);
	engine(p, async () => started("ordinary"));
	assert.equal((await p.call("subagent", { name: "new-r", agent: "reader", task: "unpaired" })).isError, false);
});

test("a failed reconciliation save is visible, isolated and retried, including at server startup", t => {
	const dir = mkdtempSync(join(tmpdir(), "review-save-")), owner = "P", thread = "T1";
	const meta = join(dir, owner, "T1.json"), tmp = `${meta}.tmp`;
	let tick: (() => void) | undefined, evidence = false, now = 1_000_000;
	const logged: string[] = [], seen: string[] = [];
	const d: ThreadsDeps = { dir, now: () => now, ended: () => false,
		timer(ms, fn) { assert.equal(ms, SWEEP_MS); tick = fn; return () => { tick = undefined; }; },
		recorded(row) {
			seen.push(row.id);
			if (evidence && row.id === thread && !row.seen.reviewer) return { parent: owner, name: "r", child: "kid-r", activityFile: "/r" };
		},
		log(event, facts) { logged.push(`${event} ${facts.thread}`); },
	};
	let server = createThreads(d), stop = server.start();
	t.after(() => { stop(); rmSync(dir, { recursive: true, force: true }); });
	assert.ok(server.pair({ owner, worker: "w", reviewer: "r" }).ok);
	assert.ok(server.pair({ owner, worker: "w2", reviewer: "r2" }).ok);
	server.post({ parent: owner, name: "w", child: "kid-w", activityFile: "/w" }, { thread, tag: "review", to: ["reviewer"], text: "ready" });
	const claim = () => server.launch(owner, { cmd: "thread-launch", op: "claim", name: "r", review });
	const review = server.read(owner, thread).review;
	assert.ok(claim().claim);
	const advance = () => { const next = tick; tick = undefined; now += SWEEP_MS; assert.ok(next); next(); };
	const saved = () => JSON.parse(readFileSync(meta, "utf8"));
	mkdirSync(tmp); // writeFileSync must fail, regardless of uid
	evidence = true; seen.length = 0;
	assert.doesNotThrow(advance);
	assert.ok(logged.some(line => /failed T1/.test(line)), JSON.stringify(logged));
	assert.ok(seen.includes("T2"), "another thread still gets its sweep");
	assert.equal(saved().gate.launch.state, "claimed");
	assert.equal(saved().seen.reviewer, undefined);
	assert.match(JSON.stringify(server.read(owner, thread).progress), /save failed.*do not start/i);
	assert.equal(server.read(owner, thread).review, undefined);
	assert.doesNotThrow(advance, "the failed sweep rearmed its timer");
	stop(); server = createThreads(d);
	assert.doesNotThrow(() => { stop = server.start(); });
	evidence = false; // a positive observation is retained for retry, not inferred from the next scan
	rmSync(tmp, { recursive: true });
	advance();
	assert.deepEqual(saved().gate.launch, { state: "running", child: "kid-r" });
	assert.equal(saved().seen.reviewer, "/r");
	assert.equal(claim().ok, false);
	stop(); server = createThreads(d); stop = server.start();
	assert.equal(claim().ok, false, "the observed start survived a restart without the original evidence");
});

for (const role of ["writer", "reader"]) test(`the packaged ${role} can use both thread tools only as a member`, async () => {
	const c = await computer(), allow = toolsFor(role);
	await c.parent.tool("boss_pair", { worker: "author", reviewer: "critic" });
	const name = role === "writer" ? "author" : "critic";
	for (const [owner, childName] of [["P", name], ["P", "outsider"], ["Q", name]] as const) {
		const child = launch(c, owner, { id: `kid-${owner}-${childName}`, name: childName, agent: role, allow });
		await child.start();
		assert.deepEqual(THREAD_TOOLS.filter(tool => child.state.active.includes(tool)), owner === "P" && childName === name ? THREAD_TOOLS : []);
		assert.equal(child.state.active.includes("edit"), role === "writer");
	}
});

for (const changed of [false, true]) test(`writer/reader: only explicit handoff starts one reader (${changed ? "uncommitted draft" : "unchanged existing file"})`, async () => {
	const c = await computer(), p = c.parent, item = "t_abcdefghij", cwd = join(c.env.PI_CODING_AGENT_DIR, "drafts");
	mkdirSync(cwd);
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Writer", "-c", "user.email=writer@example.org", ...args], { cwd, encoding: "utf8" }).trim();
	const path = join(cwd, "article.md");
	git("init", "-q"); writeFileSync(path, "existing text"); git("add", "article.md"); git("commit", "-qm", "existing text");
	const head = git("rev-parse", "HEAD"), starts: Args[] = [], drafts: string[] = [];
	p.entries.push({ customType: "todo/v1", data: { v: 1, tasks: [{ uid: item, id: 1, subject: "Read article.md", status: "in_progress", check: { verdicts: [{ kind: "review", text: "read the draft" }] } }] } });
	engine(p, async input => {
		await checkReview(false); await checkReview(true);
		starts.push(input);
		if (input.agent === "reader") drafts.push(readFileSync(path, "utf8"));
		return started(input.agent === "writer" ? "kid-w" : "kid-r");
	});
	p.cwd = cwd;
	await p.tool("boss_pair", { worker: "author", reviewer: "critic", item });
	const write = { name: "author", agent: "writer", item, cwd, task: "Thread: T1\nFinish article.md." };
	const read = { name: "critic", agent: "reader", item, cwd, task: "Thread: T1\nRead article.md as a first-time reader. Do not edit." };
	const [early, writer] = await Promise.all([p.call("subagent", read), p.call("subagent", write)]);
	assert.equal((early.result.details as Args).state, "deferred", JSON.stringify(early));
	assert.equal(writer.isError, false, JSON.stringify(writer));
	assert.deepEqual(starts.map(s => s.agent), ["writer"]);
	const w = launch(c, p.id, { id: "kid-w", name: "author", agent: "writer", allow: toolsFor("writer") });
	await w.start();
	assert.ok(THREAD_TOOLS.every(tool => w.state.active.includes(tool)), "writer must be able to hand off without editing Git state");
	const mark = { delivered: c.world.broker.delivered.length, sent: p.sent.length };
	const post = (tag: string) => thread(w, "thread_post", { to: ["reviewer"], tag, text: `Draft: ${path}` });
	if (changed) writeFileSync(path, "finished draft");
	assert.equal((await post("note")).n, 1);
	assert.equal(((await p.call("subagent", read)).result.details as Args).state, "deferred");
	assert.deepEqual(heard(c, p, mark), []);
	assert.deepEqual(drafts, []);
	assert.equal((await board(p)).review, undefined);
	assert.equal((await post("review")).n, 2);
	await until(() => heard(c, p, mark).length, "review notice");
	const notice = heard(c, p, mark)[0]!, { review } = await board(p);
	assert.ok(review && notice.includes(review));
	assert.match(notice, /reader/);
	assert.equal((await p.call("subagent", { ...read, review: "stale" })).isError, true);
	const results = await Promise.all([p.call("subagent", { ...read, review }), p.call("subagent", { ...read, review })]);
	assert.equal(results.filter(r => !r.isError).length, 1, JSON.stringify(results));
	assert.deepEqual(starts.map(s => [s.agent, s.item, s.cwd]), [["writer", item, cwd], ["reader", item, cwd]]);
	assert.ok(String(starts[1]!.task).includes(read.task));
	assert.deepEqual(drafts, [changed ? "finished draft" : "existing text"]);
	assert.equal(git("rev-parse", "HEAD"), head);
	assert.equal(git("status", "--porcelain"), changed ? "M article.md" : "");
	const r = launch(c, p.id, { id: "kid-r", name: "critic", agent: "reader", allow: toolsFor("reader") });
	await r.start();
	assert.deepEqual(((await thread(r, "thread_wait", {})).posts as Args[]).map(x => x.tag), ["note", "review"]);
	await thread(r, "thread_post", { tag: "done", to: ["worker", "main"], text: "clear" });
	assert.equal((await thread(w, "thread_wait", {})).state, "closed");
});

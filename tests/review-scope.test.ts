import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { simpleApi } from "../src/host/surface.ts";
import { createThreads, KEEP_MS, SWEEP_MS, type ThreadsDeps } from "../src/server/threads.ts";
import { fakePi } from "./host-fake.ts";
import { computer, launch, thread } from "./thread-world.ts";

for (const tool of ["subagent", "subagent_resume"]) test(`a review result wakes a fresh ${tool} but cannot start its own fallback`, async () => {
	const c = await computer(), p = c.parent, f = fakePi("review-scope");
	await p.tool("boss_pair", { worker: "w", reviewer: "r" });
	const w = launch(c, p.id, { id: "kid-w", name: "w", agent: "worker" });
	await w.start();
	await thread(w, "thread_post", { tag: "review", to: ["reviewer"], text: "ready" });
	const { review } = (await p.tool("board_read", { thread: "T1" })).details as { review: string };
	assert.ok(review);
	const sessionPath = join(c.sessions, "ordinary.jsonl");
	writeFileSync(sessionPath, JSON.stringify({ type: "session", cwd: p.cwd, id: "ordinary" }) + "\n");
	const input = tool === "subagent" ? { name: "other", agent: "scout", task: "new work" } : { name: "other", sessionPath, message: "continue" };
	const ask = c.world.ask, dispatched: string[] = [], deliver = Promise.withResolvers<void>();
	let validations = 0, background: Promise<void> | undefined, next: ReturnType<typeof p.call> | undefined;
	c.world.ask = (q, options) => { if (q.op === "validate") validations++; return ask(q, options); };
	f.pi.events.emit = (channel, data) => p.emit(channel, data);
	f.pi.sendMessage = (_message, options) => {
		if (options?.triggerTurn) next = p.run().then(() => p.call(tool, input));
	};
	const api = simpleApi(f.pi, { persistentRole: () => false });
	// The provider can survive a reload of the tool. Use a separate module instance at its two boundaries.
	const provider: typeof import("../src/review/start.ts") = await import(new URL("../src/review/start.ts?provider", import.meta.url).href);
	for (const name of ["subagent", "subagent_resume"]) {
		api.registerTool({ name, parameters: {}, execute: async (_id: string, args: { name: string }) => {
			await provider.checkReview(false);
			await provider.checkReview(true);
			dispatched.push(args.name);
			const id = `kid-${args.name}`;
			if (args.name === "r") background = deliver.promise.then(async () => {
				api.sendMessage({ customType: "subagent_result", content: "finished", display: true, details: { id, name: args.name } }, { triggerTurn: true, deliverAs: "steer" });
				assert.ok(next);
				const result = await next;
				await assert.rejects(provider.checkReview(false), /closed.*no automatic replacement/);
				await assert.rejects(provider.checkReview(true), /closed.*no automatic replacement/);
				assert.equal(result.isError, false, JSON.stringify(result));
			});
			return { content: [], details: { status: "started", id } };
		} } as never);
		p.tools.set(name, f.tools.at(-1)!.tool as never);
	}
	const first = await p.call("subagent", { name: "r", agent: "reviewer", review, task: "Thread: T1" });
	assert.equal(first.isError, false, JSON.stringify(first));
	assert.ok(background);
	deliver.resolve(); // Maestro started supervision inside execute, but delivery outlives permit.finish.
	await background;
	assert.deepEqual(dispatched, ["r", "other"]);
	assert.equal(validations, 2, "only the reviewer needs validation, at both boundaries");
});

const owner = "P", first = "T1";
function server(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "review-scope-")), notices: string[] = [], failures: string[] = [];
	let tick: (() => void) | undefined, now = 1_000_000;
	const d: ThreadsDeps = {
		dir, now: () => now, ended: () => false,
		timer(ms, fn) { assert.equal(ms, SWEEP_MS); tick = fn; return () => { tick = undefined; }; },
		async notify(to, text) { assert.equal(to, owner); notices.push(text); return true; },
		log(event, facts) { if (event.endsWith("failed")) failures.push(`${facts.thread} ${facts.error}`); },
	};
	let api = createThreads(d), stop = api.start();
	t.after(() => { stop(); rmSync(dir, { recursive: true, force: true }); });
	const post = (n: number, tag: "review" | "blocked") => api.post({ parent: owner, name: `w${n}`, child: `kid-w${n}`, activityFile: `/w${n}` }, { thread: `T${n}`, tag, to: ["reviewer"], text: tag });
	for (const n of [1, 2]) {
		assert.ok(api.pair({ owner, worker: `w${n}`, reviewer: `r${n}` }).ok);
		assert.ok(post(n, "review").ok);
	}
	const review = api.read(owner, first).review;
	assert.ok(review);
	return {
		d, notices, failures, post, path: (file: string) => join(dir, owner, file),
		read: (id = first) => api.read(owner, id),
		claim: () => api.launch(owner, { cmd: "thread-launch", op: "claim", name: "r1", review }),
		recover: () => api.launch(owner, { cmd: "thread-launch", op: "recover", epoch: "new-owner-session" }),
		advance(ms = SWEEP_MS) { const run = tick; tick = undefined; now += ms; assert.ok(run, "the sweep must rearm"); run(); },
		restart() { stop(); api = createThreads(d); stop = api.start(); },
		pair: () => api.pair({ owner, worker: "next", reviewer: "another" }),
	};
}

// A directory blocks file writes and non-recursive removal even for a privileged test process.
function obstruct(path: string) {
	const saved = `${path}.saved`;
	if (existsSync(path)) renameSync(path, saved);
	mkdirSync(path);
	return () => {
		rmSync(path, { recursive: true });
		if (existsSync(saved)) renameSync(saved, path);
	};
}

for (const failure of ["save", "append"]) test(`a failed ${failure} during owner recovery cannot suppress another review notice`, async t => {
	const s = server(t);
	await new Promise<void>(resolve => setImmediate(resolve)); // settle both initial delivery receipts
	assert.equal(s.notices.length, 2);
	s.notices.length = 0;
	if (failure === "save") {
		assert.ok(s.claim().claim);
		s.d.recorded = row => row.id === first ? { parent: owner, name: "r1", child: "kid-r1", activityFile: "/r1" } : undefined;
	} else s.d.ended = path => path === "/w1";
	const restore = obstruct(s.path(failure === "save" ? "T1.json.tmp" : "T1.jsonl"));
	assert.doesNotThrow(s.recover);
	assert.equal(s.failures.length, 1);
	assert.match(s.failures[0]!, /^T1 .*T1\.json/);
	assert.equal(s.notices.length, 1);
	assert.match(s.notices[0]!, /^T2: .*requested review/);
	if (failure === "save") assert.equal(s.read().review, undefined);
	delete s.d.recorded; // retry the positive observation, not a guess from a now-empty scan
	restore();
	s.advance();
	assert.equal((s.read().progress as { phase: string }).phase, failure === "save" ? "running" : "closed");
	assert.equal(s.claim().ok, false);
	assert.ok(s.notices.every(text => !text.includes("T1:")));
});

for (const file of ["T1.json", "T1.jsonl"]) test(`retention retries a failed ${file} removal, still closed, and sweeps later threads`, t => {
	const s = server(t);
	for (const n of [1, 2]) assert.ok(s.post(n, "blocked").closed);
	const restore = obstruct(s.path(file));
	assert.doesNotThrow(() => s.advance(KEEP_MS));
	assert.equal(s.failures.length, 1);
	assert.match(s.failures[0]!, /^T1 .*T1\.json/);
	assert.ok(s.read().closed);
	assert.equal(s.claim().ok, false);
	assert.equal(s.read("T2").ok, false);
	assert.equal(existsSync(s.path("T2.jsonl")), false);
	restore();
	s.advance();
	assert.equal(s.read().ok, false);
	for (const path of ["T1.json", "T1.jsonl"]) assert.equal(existsSync(s.path(path)), false);
});

test("a restart between failed retention and retry never hands old posts to a new pair", t => {
	const s = server(t);
	for (const n of [1, 2]) assert.ok(s.post(n, "blocked").closed);
	const restore = obstruct(s.path("T1.jsonl"));
	assert.doesNotThrow(() => s.advance(KEEP_MS));
	restore();
	s.restart();
	const pair = s.pair();
	assert.ok(pair.ok);
	s.restart();
	const fresh = s.read(String(pair.thread));
	assert.equal(fresh.posts, 0);
	assert.equal(fresh.open, true);
});

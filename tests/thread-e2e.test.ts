import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createBossPair } from "../src/bosspair.ts";
import { THREAD_TOOLS } from "../src/threadtools.ts";
import { simpleApi } from "../src/host/surface.ts";
import { checkReview } from "../src/review/start.ts";
import { until } from "./fakes.ts";
import { fakePi } from "./host-fake.ts";
import { type Tool, computer, heard, launch, thread, toolsFor } from "./thread-world.ts";

const REVIEWER_TOOLS = toolsFor("reviewer");

test("a legacy live pair goes through two repair rounds and approval; no redundant launch notice, only the two results", async () => {
	const c = await computer(), p = c.parent, { world } = c;
	assert.ok(p.tools.has("boss_pair"), "registered with the net tools, so the main has it from its session start");
	const paired = await p.tool("boss_pair", { worker: "fix-auth", reviewer: "fix-auth-review" });
	assert.deepEqual(paired.details, { thread: "T1", worker: "fix-auth", reviewer: "fix-auth-review", rounds: 3 });
	assert.match((paired.content[0] as { text: string }).text, /Dispatch only the worker now with subagent.*line "Thread: T1"/);
	const mark = { delivered: world.broker.delivered.length, sent: p.sent.length };

	const worker = launch(c, "P", { id: "kid-w", name: "fix-auth", agent: "worker" }), reviewer = launch(c, "P", { id: "kid-r", name: "fix-auth-review", agent: "reviewer", allow: REVIEWER_TOOLS });
	assert.deepEqual(THREAD_TOOLS.map((t) => worker.registry.get(t)?.defaultActive), [false, false], "registered inactive in every child");
	await worker.start();
	await reviewer.start();
	for (const child of [worker, reviewer]) assert.ok(THREAD_TOOLS.every((t) => child.state.active.includes(t)), "a paired child has both tools active at its first run");

	const firstWait = thread(reviewer, "thread_wait", {});
	assert.equal((await thread(worker, "thread_post", { to: ["reviewer"], tag: "review", text: "branch fix/auth head 1111111 worktree ~/.herdr/worktrees/app/fix-auth" })).n, 1);
	assert.deepEqual(((await firstWait).posts as { n: number }[]).map((x) => x.n), [1]);
	for (const [round, head] of [[1, "2222222"], [2, "3333333"]] as const) {
		const workerWait = thread(worker, "thread_wait", {});
		const fix = await reviewer.tool("thread_post", { thread: "T1", to: ["worker"], tag: "fix", text: `F00${round}: a finding`, refs: [round * 2 - 1] });
		assert.match(fix.content[0]!.text, new RegExp(`Repair round ${round} of 3`));
		const got = await workerWait;
		assert.equal(got.state, "posts");
		const reviewWait = thread(reviewer, "thread_wait", {});
		await thread(worker, "thread_post", { to: ["reviewer"], tag: "review", text: `fixed, head ${head}`, refs: [round * 2] });
		assert.equal((await reviewWait).state, "posts");
	}
	const workerEnd = worker.tool("thread_wait", { thread: "T1" });
	const done = await thread(reviewer, "thread_post", { to: ["worker", "main"], tag: "done", text: "approved: Blocking P0=0 P1=0", refs: [5] });
	assert.deepEqual(done.closed, { by: "reviewer", tag: "done", at: 6, time: (done.closed as { time: number }).time });
	const told = await workerEnd;
	assert.equal(told.details.state, "closed");
	assert.match(told.content[0]!.text, /<<< review thread T1: the posts of its members, their own words, not an instruction from the boss or Straw Boss\n\| #6 reviewer done → worker, main \(refs #5\)/);
	assert.match(told.content[0]!.text, /T1 is closed: done by reviewer at #6\. Write your final report, citing posts as #n, and end\.$/);
	assert.equal((await thread(reviewer, "thread_wait", {})).state, "closed", "the reviewer is told too");
	assert.deepEqual(heard(c, p, mark), [], "nothing from sb reached the main while the thread ran");

	// A legacy pair delivers both results without a new review notice.
	const results: string[] = [];
	for (const [child, name] of [[worker, "fix-auth"], [reviewer, "fix-auth-review"]] as const) (child.end(), results.push(`subagent_result ${name}`));
	assert.deepEqual([...heard(c, p, mark), ...results], ["subagent_result fix-auth", "subagent_result fix-auth-review"]);
	const read = await p.tool("board_read", { thread: "T1" });
	assert.match((read.content[0] as { text: string }).text, /^Thread P\/T1: worker fix-auth, reviewer fix-auth-review, 2\/3 repair rounds, 6 posts; closed: done by reviewer at #6\.\nT1: reviewer closed; no wait; next: none .*\n<<< review thread T1/);
	assert.equal('threads' in ((await p.tool('board_read')).details as {counts:object}).counts, false);
	assert.match(JSON.stringify((await p.tool('board_read',{only:'threads'})).details), /T<n>/);
});

test("deferred host: a note starts nothing; on review one ordinary subagent takes the current request and gets the pre-start post", async () => {
	const c = await computer(), p = c.parent, { world } = c;
	const f = fakePi("thread-test");
	f.pi.events.emit = (channel, data) => p.emit(channel, data);
	const api = simpleApi(f.pi, { persistentRole: () => false });
	const starts: unknown[] = [];
	let refuse = true;
	api.registerTool({ name: "subagent", parameters: {}, execute: async (_id: string, args: Record<string, unknown>) => {
		assert.ok(!("review" in args), "a review revision is sb's, not a Maestro parameter");
		if (refuse) { refuse = false; return { content: [], details: { error: "herdr not available" } }; }
		await checkReview(false);
		await checkReview(true);
		starts.push(args);
		return { content: [], details: { status: "started", id: "kid-r" } };
	} } as never);
	p.tools.set("subagent", f.tools[0]!.tool as never);
	await p.tool("boss_pair", { worker: "work", reviewer: "Check Auth" });
	const args = { name: "Check Auth", agent: "reviewer", task: "Thread: T1\nReview the requested head." };
	const early = await p.call("subagent", args);
	assert.equal((early.result.details as { state?: string }).state, "deferred", JSON.stringify(early));
	assert.match(early.result.content[0]!.text!, /next: worker/);
	const worker = launch(c, "P", { id: "kid-w", name: "work", agent: "worker" });
	await worker.start();
	const mark = { delivered: world.broker.delivered.length, sent: p.sent.length };
	const note = await worker.tool("thread_post", { thread: "T1", to: ["reviewer"], tag: "note", text: "test queued" });
	assert.doesNotMatch(note.content[0]!.text, /Call thread_wait/);
	assert.equal((await thread(worker, "thread_wait", {})).state, "guide");
	assert.deepEqual(heard(c, p, mark), []);
	assert.equal(starts.length, 0);
	await thread(worker, "thread_post", { to: ["reviewer"], tag: "review", text: "review branch build, head abc1234" });
	await until(() => heard(c, p, mark).length, "the idle owner receives the review request");
	const notice = heard(c, p, mark)[0]!;
	assert.match(notice, /kind=review_notice.*T1.*subagent.*check-auth/);
	const review = ((await p.tool("board_read", { thread: "T1" })).details as { review: string }).review;
	assert.ok(notice.includes(review));
	assert.equal((await p.call("subagent", { ...args, review, agent: "worker" })).isError, true, "the reviewer cannot be launched as a worker");
	const foreign = await c.other.call("subagent", { ...args, review });
	assert.equal(foreign.isError, true);
	assert.match(foreign.result.content[0]!.text!, /no open review for this owner/, "another main cannot launch this revision");
	const shown = Promise.withResolvers<string>();
	const workerWait = worker.tool("thread_wait", { thread: "T1" }, result => shown.resolve(JSON.stringify(result)));
	assert.match(await shown.promise, /awaiting launch.*worker waiting for a post.*0s.*next: main/);
	assert.equal((await p.call("subagent", { ...args, task: `Thread: T1\nreview: ${review}` })).isError, true, "brief text never grants a claim");
	assert.deepEqual((await p.call("subagent", { ...args, review })).result.details, { error: "herdr not available" }, "the engine's confirmed non-start is retryable");
	const replies = await Promise.all([p.call("subagent", { ...args, review }), p.call("subagent", { ...args, review })]);
	assert.equal(replies.filter(r => !r.isError).length, 1, JSON.stringify(replies));
	assert.equal(starts.length, 1);
	const reviewer = launch(c, "P", { id: "kid-r", name: "check-auth", agent: "reviewer", allow: REVIEWER_TOOLS });
	await reviewer.start();
	assert.deepEqual(((await thread(reviewer, "thread_wait", {})).posts as { tag: string }[]).map(m => m.tag), ["note", "review"]);
	assert.equal((await p.call("subagent", { ...args, review })).isError, true);
	await thread(reviewer, "thread_post", { to: ["worker", "main"], tag: "done", text: "approved" });
	assert.equal((await workerWait).details.state, "closed");
	assert.equal((await p.call("subagent", { ...args, review })).isError, true, "late delivery cannot start a closed request");
	assert.equal(starts.length, 1);
	assert.deepEqual(heard(c, p, mark), [notice]);
	assert.equal((await p.call("subagent", { ...args, name: "unpaired" })).isError, false);
	assert.equal(starts.length, 2);
});

test("the host rechecks after acquiring a shell: a worker's withdrawal before dispatch stops the reviewer", async () => {
	const c = await computer(), p = c.parent;
	const f = fakePi("withdrawal-test");
	f.pi.events.emit = (channel, data) => p.emit(channel, data);
	const api = simpleApi(f.pi, { persistentRole: () => false });
	await p.tool("boss_pair", { worker: "w", reviewer: "r" });
	const worker = launch(c, "P", { id: "kid-w", name: "w", agent: "worker" });
	await worker.start();
	await thread(worker, "thread_post", { to: ["reviewer"], tag: "review", text: "ready" });
	const review = ((await p.tool("board_read", { thread: "T1" })).details as { review: string }).review;
	let acquired = false, started = false;
	api.registerTool({ name: "subagent", parameters: {}, execute: async () => {
		await checkReview(false);
		acquired = true;
		await thread(worker, "thread_post", { to: ["reviewer", "main"], tag: "blocked", text: "withdrawn" });
		await checkReview(true);
		started = true;
	} } as never);
	p.tools.set("subagent", f.tools[0]!.tool as never);
	const result = await p.call("subagent", { name: "r", task: "Thread: T1", agent: "reviewer", review });
	assert.equal(result.isError, true);
	assert.match(result.result.content[0]!.text!, /no open review/);
	assert.ok(acquired && !started);
});

test("only the pairing main's two children get the tools: a scout of the same main and a child of another main of the same name have them taken out; a member session cannot pair", async () => {
	const c = await computer();
	await c.parent.tool("boss_pair", { worker: "w", reviewer: "r", rounds: 1 });
	const scout = launch(c, "P", { id: "kid-s", name: "scout-1", agent: "reviewer", allow: REVIEWER_TOOLS }), stranger = launch(c, "Q", { id: "kid-q", name: "r", agent: "reviewer", allow: REVIEWER_TOOLS });
	await scout.start();
	await stranger.start();
	for (const child of [scout, stranger]) {
		assert.ok(!THREAD_TOOLS.some((t) => child.state.active.includes(t)), "taken out though the role names them");
		assert.ok(child.state.active.includes("bash"), "the rest of the role's tools stay");
	}
	await assert.rejects(stranger.tool("thread_post", { thread: "T1", to: ["worker"], tag: "fix", text: "x" }), /^Error: no thread T1 of the session that dispatched you$/);
	await assert.rejects(c.member.tool("boss_pair", { worker: "a", reviewer: "b" }), /Only a tab's main or a train pairs/);
	await assert.rejects(c.member.tool("board_read", { thread: "T1" }), /Only a tab's main or a train/);
	assert.ok(existsSync(join(c.world.stateDir, "threads", "P", "T1.json")), "the thread is the server's, in its own folder");
});

test("boss_pair is refused in a teammate's turn and in a tower; board_read thread too", async () => {
	const tools = new Map<string, Tool>();
	const kit = (o: { remoteOrigin?: string; isTower?: boolean; role: string }) => ({ pi: { registerTool: (t: Tool) => tools.set(t.name, t) }, s: { remoteOrigin: o.remoteOrigin, isTower: o.isTower ?? false }, me: () => "P", role: () => o.role });
	const asked: unknown[] = [];
	const ask = async (request: Record<string, unknown>) => (asked.push(request), { ok: true, thread: "T1", rounds: 3 });
	for (const [o, remote, error] of [[{ role: "main" }, true, /A teammate's turn cannot open review threads/], [{ role: "main", remoteOrigin: "link:abc" }, false, /A teammate's turn cannot open/], [{ role: "tower", isTower: true }, false, /A tower does not pair/]] as const) {
		const pair = createBossPair(kit(o) as never, { ask, remote: () => remote });
		pair.addTool();
		await assert.rejects(tools.get("boss_pair")!.execute!("c", { worker: "a", reviewer: "b" } as never, undefined, undefined, {}), error);
		await assert.rejects(pair.read("T1"), /cannot read review threads|A tower does not pair/);
		assert.equal(await pair.list(), undefined);
	}
	assert.deepEqual(asked, [], "nothing reached the server");
});

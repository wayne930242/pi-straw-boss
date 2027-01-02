import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { registerWithdrawal } from "../src/queue/withdraw-bus.ts";
import { createQueue, createQueueWatch } from "../src/capqueue.ts";
import { createHost } from "../src/host/index.ts";
import { DROPPED_PARAMS, droppedParamError } from "../src/host/surface.ts";
import { hostState } from "../src/host/state.ts";
import { fakePi } from "./host-fake.ts";

// The simple surface (surface.ts) over the real Maestro engine: the kept tools under their names and parameters, `/subagent`, and nothing of
// persistent specialists, interrupts, worktrees, accept checks or the task-model writer. A call that passes a dropped parameter is refused clearly.

const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function loaded(scopedModels?: { model: { provider: string; id: string; reasoning: boolean } }[]) {
	const f = fakePi(`${ROOT}src/host/index.ts`);
	Object.assign(f.ctx, { scopedModels });
	createHost({ choice: () => ({ host: "sb", from: "default" }), root: ROOT })(f.pi);
	await f.emit("session_start");
	assert.equal(hostState()?.state, "active", JSON.stringify(hostState()));
	const tool = (name: string) => f.tools.findLast((t) => t.name === name)!.tool!;
	return { ...f, tool };
}

test("the real engine registers subagent, subagent_cancel, subagent_resume, subagent_steer and subagents_list, and /subagent, and nothing else of Maestro's", async () => {
	const w = await loaded();
	assert.deepEqual([...new Set(w.tools.map((t) => t.name))].sort(), ["subagent", "subagent_cancel", "subagent_resume", "subagent_steer", "subagents_list"]);
	assert.deepEqual(w.commands.map((c) => c.name), ["subagent"]);
	const props = Object.keys((w.tool("subagent").parameters as { properties: object }).properties);
	for (const kept of ["name", "task", "agent", "model", "thinking", "cwd", "item", "solutionSpace", "review"]) assert.ok(props.includes(kept), kept);
	for (const dropped of Object.keys(DROPPED_PARAMS.subagent!)) assert.ok(!props.includes(dropped), dropped);
	assert.deepEqual(Object.keys((w.tool("subagent_resume").parameters as { properties: object }).properties).sort(), ["autoExit", "item", "message", "name", "sessionPath", "topicOverride"], "a resume is judged by the topic gate too, so it takes the boss's words as a launch does");
	assert.doesNotMatch(w.tool("subagent").description ?? "", /worktree|Core|persistent/i);
	// sb lighter, part 4 (2027-01-02; measured): 3,199 characters with Maestro's own words, the longest tool a coordinator carries.
	const launch = w.tool("subagent"), chars = (launch.description ?? "").length + JSON.stringify(launch.parameters).length;
	assert.ok(chars <= 2_260, `subagent holds ${chars} characters`);
	const said = (launch.parameters as unknown as { properties: Record<string, { description?: string; enum?: string[] }> }).properties;
	assert.deepEqual(said.thinking!.enum, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
	for (const [field, rule] of [["model", /task:<category>.*models\.agents.*parent/], ["thinking", /overrides task category, role and parent.*solutionSpace/], ["solutionSpace", /not the work itself/], ["interactive", /does not wake you/], ["topicOverride", /needs none/], ["review", /board_read thread/]] as const) assert.match(said[field]!.description!, rule, field);
	assert.match(launch.description ?? "", /Do not poll or guess it.*fresh child with the original brief/);
});

test("cancel by name withdraws only an unstarted ticket of this main, handing a live grant to the next eligible ticket", async () => {
	const w = await loaded(), dir = join(process.env.PI_CODING_AGENT_DIR!, "cancel-queue");
	const q = createQueue(dir), watch = createQueueWatch(dir), session = "stable-main", peer = "peer";
	const add = (owner: string, name: string, tier: "high" | "normal" = "normal") => q.add({ session: owner, name, tier, points: 1 }).ticket;
	const look = (level: "red" | "amber") => watch.tick({ now: Date.now(), level, live: new Set([session, peer]), caps: [], log() {} }).notices.map(n => n.id);
	const cancel = async (input: { name?: string; id?: string }) => (await w.tool("subagent_cancel").execute("c", input, undefined, undefined, w.ctx) as { content: { text: string }[] }).content[0]!.text;
	// The admission side owns the queue and the intercom identity, not the model's tool arguments.
	registerWithdrawal(w.pi, { queue: q, session: () => session });
	add(peer, "draft");
	assert.doesNotMatch(await cancel({ name: "draft" }), /withdrew/);
	add(session, "draft");
	assert.doesNotMatch(await cancel({ id: "missing", name: "draft" }), /withdrew/);
	assert.match(await cancel({ name: "Draft" }), /withdrew the queued launch «draft»/);
	assert.ok(q.find(peer, "draft"));
	assert.equal(q.find(session, "draft"), undefined);
	const granted = add(session, "notes", "high");
	const { __test__ } = await import("../src/host/engine.ts");
	__test__.runningSubagents.set("live-notes", { id: "live-notes", name: "notes", persistent: true } as never);
	try { assert.match(await cancel({ name: "notes" }), /persistent specialist/, "the live child's actual cancel result takes precedence"); }
	finally { __test__.runningSubagents.delete("live-notes"); }
	assert.ok(q.find(session, "notes"));
	assert.deepEqual(look("amber"), [granted.id]);
	q.mark(granted.id, Date.now());
	assert.doesNotMatch(await cancel({ name: "notes" }), /withdrew/);
	q.mark(granted.id);
	assert.match(await cancel({ name: "notes" }), /withdrew the queued launch «notes»/);
	assert.deepEqual(look("red"), [q.find(peer, "draft")!.id], "the surrendered grant transfers even at red");
	add(peer, "later");
	assert.deepEqual(look("red"), [], "one surrender cannot release two grants");
});

test("the registered launch rules point to the authenticated catalog returned by subagents_list", async () => {
	const w = await loaded();
	const guidelines = w.tool("subagent").promptGuidelines!.join("\n");
	assert.doesNotMatch(guidelines, /Authenticated subagent models/);
	assert.match(guidelines, /subagents_list/);
	assert.match(guidelines, /Run coordinating; brief by agent-terse/);
	assert.match(guidelines, /Accept each result by coordinating section 5/);
	assert.doesNotMatch(guidelines, /authoring family|For non-review work|clamped per candidate|Omitting model uses|separator row/);
	assert.match(guidelines, /<task>-<role>\[-n\][^]*only plan, research, ui, api, build, test, review, browser, security, perf, merge\. Leave existing names unchanged[^]*\| name \| agent kind \| role \| model \| worktree \|`, one row per child \(worktree `none` when there is none\)[^]*each name in prompts, handoffs, and results/);
	assert.match(guidelines, /Children do not push, merge, deploy, or launch further agents unless their task allows it/);
	assert.ok(guidelines.length <= 1_329, `the launch rules hold ${guidelines.length} characters`);
	assert.doesNotMatch(JSON.stringify(w.tool("subagent").parameters), /different authenticated model family/);
	const result = await w.tool("subagents_list").execute("list", {}, undefined, undefined, w.ctx) as { content: { text: string }[]; details: { agents: unknown[] } };
	assert.ok(Array.isArray(result.details.agents));
	assert.match(result.content.map((part) => part.text).join("\n"), /Authenticated subagent models[\s\S]*none discovered/);
});

test("subagents_list returns the session's scoped model catalog, not the previous session's", async () => {
	for (const id of ["first", "second"]) {
		const w = await loaded([{ model: { provider: "test-provider", id, reasoning: false } }]);
		assert.ok(!w.tool("subagent").promptGuidelines!.join("\n").includes(`test-provider/${id}`));
		const result = await w.tool("subagents_list").execute("list", {}, undefined, undefined, w.ctx) as { content: { text: string }[] };
		const text = result.content.map((part) => part.text).join("\n");
		assert.ok(text.includes(`test-provider/${id}`), text);
		assert.ok(!text.includes(`test-provider/${id === "first" ? "second" : "first"}`), text);
	}
});

for (const [param, value, hint] of [["worktree", { branch: "x" }, /git worktree add/], ["persistent", true, /fresh child with the original brief/], ["notify", true, /no notices/], ["accept", { run: "true" }, /verify the result yourself/]] as const) {
	test(`a subagent call with \`${param}\` is refused with what to do instead, before Maestro sees it`, async () => {
		const w = await loaded();
		await assert.rejects(Promise.resolve().then(() => w.tool("subagent").execute("c1", { name: "x", task: "t", [param]: value }, undefined, undefined, w.ctx)), (error: Error) => {
			assert.match(error.message, new RegExp(`simple mode and does not take \`${param}\``));
			assert.match(error.message, hint);
			return true;
		});
	});
}

test("a dropped parameter passed as null or false is no use of it, and a call without one reaches Maestro", async () => {
	assert.equal(droppedParamError("subagent", { name: "x", task: "t", worktree: null, persistent: false, notify: false }), undefined);
	const w = await loaded();
	// Outside Herdr Maestro answers that it needs Herdr: the call got past the simple surface.
	const result = (await w.tool("subagent").execute("c2", { name: "scout-1", task: "look", worktree: null }, undefined, undefined, w.ctx)) as { content: { text: string }[] };
	assert.match(result.content[0]!.text, /herdr|session file/i);
});

test("a role defined as a persistent specialist is refused, and an explicit persistent: false launches it as one task", async () => {
	const agents = join(process.env.PI_CODING_AGENT_DIR!, "agents");
	mkdirSync(agents, { recursive: true });
	writeFileSync(join(agents, "watcher.md"), "---\nname: watcher\ndescription: watches\npersistent: true\n---\nWatch.\n");
	const w = await loaded();
	await assert.rejects(Promise.resolve().then(() => w.tool("subagent").execute("c3", { name: "w", task: "t", agent: "watcher" }, undefined, undefined, w.ctx)), /role `watcher` is defined as a persistent specialist/);
	const result = (await w.tool("subagent").execute("c4", { name: "w", task: "t", agent: "watcher", persistent: false }, undefined, undefined, w.ctx)) as { content: { text: string }[] };
	assert.match(result.content[0]!.text, /herdr|session file/i, "past the simple surface");
});

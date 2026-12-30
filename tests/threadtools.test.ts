import assert from "node:assert/strict";
import test from "node:test";
import { registerThreadTools, THREAD_TOOLS } from "../src/threadtools.ts";

/** A child's pi with only what the tools need; `answers` are the server's replies to `thread-member`, in order, undefined for none in time. */
function child(answers: ({ ok: boolean; [key: string]: unknown } | undefined)[]) {
	const handlers = new Map<string, (event: unknown) => unknown>();
	let active = ["bash", ...THREAD_TOOLS], asked = 0;
	registerThreadTools({ on: (type: string, handler: (event: unknown) => unknown) => void handlers.set(type, handler), registerTool() {}, getActiveTools: () => [...active], setActiveTools: (names: string[]) => void (active = names) } as never,
		{ PI_SUBAGENT_SESSION: "/s", PI_SUBAGENT_ID: "kid", PI_SUBAGENT_ACTIVITY_FILE: "/a" },
		{ call: async () => { const reply = answers[asked++]; if (!reply) throw new Error("no answer in time"); return reply; } });
	return { run: async (prompt: string) => { await handlers.get("before_agent_start")!({ prompt }); return THREAD_TOOLS.every((t) => active.includes(t)); }, asked: () => asked };
}
const no = { ok: true, member: null }, yes = { ok: true, member: { thread: "T1", as: "reviewer", rounds: 3 } };

test("a server that does not answer is no \"no\": a child whose task names a thread keeps the tools, and the next run asks again", async () => {
	const paired = child([undefined, yes, no]);
	assert.equal(await paired.run("Thread: T143\nEntry: inspecting. Review the candidate."), true, "no answer: the task's own thread line decides, and the server still checks every post");
	assert.equal(await paired.run("go on"), true);
	assert.equal(paired.asked(), 2, "asked again, then settled");
	assert.equal(await paired.run("go on"), true);
	assert.equal(paired.asked(), 2);
	const other = child([undefined, no]);
	assert.equal(await other.run("Look at the logs of thread pools."), false);
	const refused = child([no]);
	assert.equal(await refused.run("Thread: T143\nreview"), false, "a server that says no is believed");
});

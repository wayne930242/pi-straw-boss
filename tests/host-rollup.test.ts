import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createLifecycle } from "@weihung1017/maestro/core/lifecycle";
import { __test__ } from "../src/host/engine.ts";
import { createHost } from "../src/host/index.ts";
import { noteRun, rollupOf } from "../src/host/rollup.ts";
import { simpleApi } from "../src/host/surface.ts";
import { fakePi } from "./host-fake.ts";

// A child's progress on its parent todo in the Subagents widget (pi-todo-ledger CONTRACT.md, Nested ledger, "Rollup files"): sb reads `<agentDir>/todo-ledger/rollup/<parentUid>/`, cached by the
// folder's modification time, and never opens the child's session.

const PARENT = "/s/parent.jsonl", UID = "t_abcdefghij";
const write = (dir: string, child: string, body: Record<string, unknown>) => {
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.${child}.tmp`);
	writeFileSync(tmp, JSON.stringify(body));
	renameSync(tmp, join(dir, `${child}.json`)); // as the child's ledger writes it: by atomic rename
};
const body = (run: string, done: number, total: number, phase: string, session = PARENT) => ({ v: 1, parent: { session, item: UID }, run, done, total, phase, head: null, at: "2026-12-11T00:00:00.000Z" });

test("a noted run's rollup is read from its parent's folder: its own file, of this parent session, re-read only when the folder changed and at most every two seconds", () => {
	const agent = mkdtempSync(join(getAgentDir(), "roll-")), dir = join(agent, "todo-ledger", "rollup", UID), at = () => agent;
	try {
		assert.equal(rollupOf("run-a", 0, at), undefined, "a run no launch noted");
		noteRun("run-a", UID, PARENT);
		assert.equal(rollupOf("run-a", 0, at), undefined, "no folder yet");
		write(dir, "child-a", body("run-a", 3, 5, "armed"));
		write(dir, "child-x", body("run-x", 1, 1, "shown"));
		write(dir, "child-o", body("run-a", 9, 9, "shown", "/s/other.jsonl"));
		assert.equal(rollupOf("run-a", 1000, at), undefined, "within two seconds of the last look: the cached read");
		assert.deepEqual(rollupOf("run-a", 2000, at), { done: 3, total: 5, phase: "armed" }, "its own file, not another run's or one naming another parent session");
		writeFileSync(join(dir, "child-a.json"), JSON.stringify(body("run-a", 4, 5, "armed"))); // in place, which no ledger does: the folder's time stays
		assert.deepEqual(rollupOf("run-a", 4000, at), { done: 3, total: 5, phase: "armed" }, "folder unchanged: the cache stands");
		write(dir, "child-a", body("run-a", 5, 5, "shown"));
		assert.deepEqual(rollupOf("run-a", 6000, at), { done: 5, total: 5, phase: "shown" }, "a rename changed the folder: read again");
		noteRun("run-b", "not-a-uid", PARENT);
		assert.equal(rollupOf("run-b", 9000, at), undefined, "a todo without a uid has no rollup");
	} finally { rmSync(agent, { recursive: true, force: true }); }
});

test("a launch on a todo with a uid notes its run, and the widget row shows the child's done/total and the check's phase", async (t) => {
	const dir = join(getAgentDir(), "todo-ledger", "rollup", UID), parent = join(mkdtempSync(join(getAgentDir(), "p-")), "parent.jsonl");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const f = fakePi("test"), api = simpleApi(f.pi, { persistentRole: () => false });
	api.registerTool({ name: "subagent", parameters: {}, execute: () => ({ content: [], details: { id: "run-w", status: "started" } }) } as never);
	Object.assign(f.ctx.sessionManager, { getSessionId: () => "1234abcd-0000", getSessionFile: () => parent, getBranch: () => [{ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, uid: UID, subject: "Port the parser", status: "in_progress" }] } }] });
	await f.tools[0]!.tool!.execute("call", { name: "w", task: "t", item: UID }, undefined, undefined, f.ctx);
	write(dir, "child-w", body("run-w", 2, 3, "armed", parent));
	t.mock.timers.enable({ apis: ["Date"], now: 61_000 });
	const h = fakePi(fileURLToPath(new URL("../src/host/index.ts", import.meta.url)));
	createHost({ choice: () => ({ host: "sb", from: "default" }), root: fileURLToPath(new URL("..", import.meta.url)) })(h.pi);
	await h.emit("session_start");
	const runs = [{ id: "run-w", name: "w", task: "", surface: "s1", startTime: 1000, sessionFile: "unused", interactive: false, lifecycle: createLifecycle(1000), runtimePlan: undefined }, { id: "run-z", name: "z", task: "", surface: "s2", startTime: 1000, sessionFile: "unused", interactive: false, lifecycle: createLifecycle(1000), runtimePlan: undefined }];
	const draw = __test__.renderSubagentWidgetLines(runs as never, 100).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
	assert.match(draw, /│ w +· starting… · child 2\/3, armed · 01:00 │/);
	assert.match(draw, /│ z +· starting… · 01:00 │/, "a run with no todo shows none");
});

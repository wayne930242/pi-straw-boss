import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { projectExports } from "../src/host/jobenv.ts";
import { projectOf } from "../src/lead.ts";
import { registerLineEnd } from "../src/lineend.ts";
import { lineOf } from "../src/lines.ts";
import { parseTurn } from "../src/server/turnargs.ts";
import { noteSignal } from "../src/signalseen.ts";
import { registerSession } from "../src/session.ts";
import { type Config, createKit } from "../src/state.ts";
import { SESSION_PID, SESSION_PROJECT, turnMark } from "../src/turnmark.ts";
import { fakePi } from "./host-fake.ts";

// What a session tells the resource lines as it starts and as it ends (docs/specs/2026-12-23-baton.md, "Whose project" and "Passing on").

function world(t: TestContext) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "line-end-")), state = join(base, "state");
	mkdirSync(state);
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const line = lineOf(state, "box2", {});
	return {
		base, state, waits: () => line.look().waiters.map((x) => x.entry.what),
		/** A place that session keeps: its `turn run` was stopped. */
		kept(session: string, what: string) { const asked = parseTurn("run", ["--line", "box2", "--what", what, "--est", "10m", "--", "make"], { PI_SESSION_ID: session }, Date.now()); assert.ok(typeof asked === "object"); line.enter(asked.req)!.leave(); },
		repo(name: string) { const dir = join(base, name); mkdirSync(dir); execFileSync("git", ["init", "-q", dir]); return dir; },
	};
}
type Handler = (event: Record<string, unknown>, ctx?: unknown) => unknown;
function listeners() {
	const on = new Map<string, Handler[]>();
	return { pi: { on: (e: string, h: Handler) => void on.set(e, [...(on.get(e) ?? []), h]) } as never, fire: async (e: string, event: Record<string, unknown> = {}) => { for (const h of on.get(e) ?? []) await h(event); } };
}

test("a subagent whose run is over leaves no kept place; one that asked its parent, was ended by a signal or reloads keeps it, and other sessions always do", async (t) => {
	t.after(() => noteSignal(undefined));
	const cases: [string, boolean, string | undefined, "SIGHUP" | undefined, string][] = [["done", false, "subagent_done", undefined, "quit"], ["ended by itself", false, undefined, undefined, "quit"], ["done, and its pane closed meanwhile", false, "subagent_done", "SIGHUP", "quit"], ["asked", true, "caller_ping", undefined, "quit"], ["pane closed", true, undefined, "SIGHUP", "quit"], ["reload", true, undefined, undefined, "reload"]];
	for (const [name, stays, tool, signal, reason] of cases) {
		const w = world(t), l = listeners();
		registerLineEnd(l.pi, { run: "run-1", stateDir: w.state, env: {} });
		w.kept("run-1", "mine");
		w.kept("other", "theirs");
		if (tool) await l.fire("tool_execution_end", { toolName: tool, toolCallId: "1", isError: false });
		noteSignal(signal);
		await l.fire("session_shutdown", { reason });
		assert.deepEqual(w.waits().sort(), stays ? ["mine", "theirs"] : ["theirs"], name); // two of one millisecond stand in no set order
	}
});

test("a main that closes on purpose leaves no kept place; one that handed over, quits without a close, or reloads keeps it", async (t) => {
	for (const kind of ["close", "handover", "quit", "reload"]) {
		const w = world(t), pi = fakePi("session"), id = pi.ctx.sessionManager.getSessionId(), none = async () => assert.fail("no Herdr here");
		const kit = createKit(pi.pi, { run: none, stateDir: w.state, env: {} } as unknown as Config);
		if (kind !== "quit") kit.s.closing = { keepPane: true };
		if (kind === "handover") kit.s.saved.successor = { main: "next" } as never;
		registerSession(kit, { runMode: { mode: "normal" }, roles: { forget() {}, markEnded() {} }, presence: { stop() {}, settled: async () => {} }, guard: { stop() {} }, integration: { stop() {} } } as unknown as Parameters<typeof registerSession>[1]);
		w.kept(id, "mine");
		await pi.emit("session_shutdown", { reason: kind === "reload" ? "reload" : "quit" });
		assert.deepEqual(w.waits(), kind === "close" ? [] : ["mine"], kind);
	}
});

const projectIn = (env: NodeJS.ProcessEnv, cwd: string) => { const asked = parseTurn("join", ["--line", "box2", "--what", "x", "--est", "1m"], env, 0, cwd); assert.ok(typeof asked === "object"); return asked.req.project; };

test("an entry is of its session's project wherever its command runs, a subagent's of its main's; without a session it is its folder's, and a linked worktree is its repository's", (t) => {
	const w = world(t), web = w.repo("web"), clone = w.repo("ai-eval-wt"), tree = join(w.base, "box2-20261225");
	execFileSync("git", ["-C", web, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
	execFileSync("git", ["-C", web, "worktree", "add", "-q", tree]);
	const main: NodeJS.ProcessEnv = { [SESSION_PROJECT]: "inherited" };
	turnMark({ on() {} } as never, { env: main, bossTurn: () => false, project: () => projectOf(tree) });
	assert.equal(main[SESSION_PROJECT], "web", "a main in a linked worktree is its repository's");
	assert.deepEqual([projectIn(main, web), projectIn(main, clone), projectIn(main, w.base)], ["web", "web", "web"]);
	assert.equal(projectExports(main), "export SB_SESSION_PROJECT='web'");
	const child: NodeJS.ProcessEnv = { [SESSION_PROJECT]: "web", PI_SUBAGENT_ID: "run-1" };
	turnMark({ on() {} } as never, { env: child, bossTurn: () => false });
	assert.equal(projectIn(child, clone), "web");
	assert.equal(projectExports(child), "export SB_SESSION_PROJECT='web'", "and so is what it launches itself");
	assert.deepEqual([projectIn({}, tree), projectIn({}, clone)], ["web", "ai-eval-wt"]);
	assert.equal(projectIn({ [SESSION_PROJECT]: "web" }, clone), "ai-eval-wt", "the word of no living session counts for nothing");
	assert.equal(projectIn({ ...main, [SESSION_PID]: "0" }, clone), "ai-eval-wt");
	const folder = (env: NodeJS.ProcessEnv, cwd: string) => { const asked = parseTurn("join", ["--line", "box2", "--what", "x", "--est", "1m"], env, 0, cwd); assert.ok(typeof asked === "object"); return asked.req.folder; };
	assert.deepEqual([folder(main, web), folder(main, clone), folder(main, w.base), folder({}, clone)], [undefined, "ai-eval-wt", projectOf(w.base) ?? "", undefined], "the repository it works in, where that is not its project's");
	const nowhere: NodeJS.ProcessEnv = { [SESSION_PROJECT]: "inherited" };
	turnMark({ on() {} } as never, { env: nowhere, bossTurn: () => false, project: () => undefined });
	assert.equal(nowhere[SESSION_PROJECT], undefined);
	assert.equal(projectExports({ [SESSION_PROJECT]: "a'; rm x" }), undefined);
});


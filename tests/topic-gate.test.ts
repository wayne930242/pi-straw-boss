import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { getKeybindings, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { type Agent, World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";
import { createControl } from "../src/control.ts";
import { HerdrError } from "../src/herdr.ts";
import { createTargets, LEDGER_TOPIC_GUARD, TOPIC_GATE_EVENT, type TopicGateQuery } from "../src/topicgate.ts";
import { readTopic, topicsDir, writeTopic } from "../src/topic.ts";
import { GUARD_EVENT, type LedgerChange } from "../src/todoledger.ts";

// The topic gate (docs/specs/2026-11-30-topic-mains.md, The gate): a main's writing subagent, the worktree or branch it creates, and a todo whose anchor or cwd is in a repository outside its topic are refused
// with the call_tower args that hand the work to the tower; read-only work passes; an override passes only with the boss's own words, and is logged; a tower, a train, an integrator and a member are not gated.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
type Block = { block?: boolean; reason?: string } | undefined;

/** A promoted main in pi-straw-boss's worktree whose topic the tower recorded as pi-straw-boss. */
async function sbMain(name = "sb main", id = "main-1", entries?: Agent["entries"]) {
	const r = repos();
	const a = world.agent({ id, name, pane: "wA:p1", tab: "wA:t1", ui: true, entries });
	a.cwd = r.wt;
	a.file = join(world.stateDir, `session_${id}.jsonl`);
	const submit = a.terminalEditor();
	await a.start();
	await a.promote();
	writeTopic(topicsDir(world.stateDir), { v: 1, session: id, name: "sb tower and releases", scope: "pi-straw-boss", repos: [r.sb], by: "tower", at: Date.now(), tower: "sb-tower-wa" });
	const boss = async (draft: string, input = draft, expanded = input) => {
		submit(draft);
		await a.fire("input", { source: "interactive", text: input });
		userMessage(a, expanded);
	};
	return { a, r, boss, submit };
}
/** A launch as sb's host asks about it: the child's folder, and the launching session's own (`home`). */
const launch = (a: Agent, q: Omit<TopicGateQuery, "v" | "home">) => ((query: TopicGateQuery) => (a.emit(TOPIC_GATE_EVENT, query), query.refusal))({ v: 1, ...q, ...(a.cwd ? { home: a.cwd } : {}) });
const bash = (a: Agent, command: string) => a.fireResult("tool_call", { toolName: "bash", toolCallId: "b1", input: { command } }) as Promise<Block>;
const todo = (a: Agent, input: Record<string, unknown>) => a.fireResult("tool_call", { toolName: "todo", toolCallId: "t1", input }) as Promise<Block>;
const userMessage = (a: Agent, text: string) => a.transcript.push({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
/** The call_tower line of a refusal, parsed. */
const routeOf = (reason: string) => JSON.parse(/^call_tower (\{.*\})$/m.exec(reason)![1]!) as Record<string, unknown>;

test("a worker launched outside the topic is refused with the topic, the place, and ready call_tower args (why route, the repository); a bare launch is a writing one", async () => {
	const { a, r } = await sbMain();
	assert.match(launch(a, { agent: "isolated", cwd: r.ttt })!, /outside this main's topic/);
	const refusal = launch(a, { agent: "worker", cwd: join(r.ttt, "apps", "fe2") })!;
	// F003: the app folder stays in the place and in the route, so the tower never reads it as the whole repository.
	assert.match(refusal, /^sb: outside this main's topic\. Topic «sb tower and releases» covers pi-straw-boss; this worker subagent works in ttt\/apps\/fe2 \(.*\/ttt\/apps\/fe2\), so sb refused it\.$/m);
	assert.deepEqual(routeOf(refusal), { why: "route", route: join(r.ttt, "apps", "fe2"), reply: false, message: "<the work, with the boss's words verbatim>" });
	assert.deepEqual(JSON.parse(refusal.split("\ncall_tower ")[2]!.split("\n")[0]!), { why: "blocked", reply: true, message: "widen my topic to take ttt/apps/fe2: <why>" });
	assert.match(refusal, /If the boss said to do it here, repeat the call with topicOverride holding his words verbatim\./);
	assert.match(launch(a, { cwd: r.ttt })!, /this bare subagent works in ttt/);
	assert.match(launch(a, { agent: "planner", cwd: r.ttt })!, /this planner subagent/);
});

test("read-only work passes: a scout, a reviewer or a research role anywhere, and a worker inside the topic (its worktree is the repository) or in a folder of no repository", async () => {
	const { a, r } = await sbMain();
	for (const agent of ["reader", "scout", "reviewer", "adversarial-reviewer", "media-tester", "visual-tester", "web-research"]) assert.equal(launch(a, { agent, cwd: r.ttt }), undefined, agent);
	assert.equal(launch(a, { agent: "worker", cwd: join(r.wt, "src") }), undefined);
	assert.equal(launch(a, { agent: "worker", cwd: r.sb }), undefined);
	assert.equal(launch(a, { agent: "worker", cwd: r.plain }), undefined, "no repository: not judged");
});

test("a worktree or branch created in another repository is refused at bash, with the route; one in the topic, and reads and status commands, pass", async () => {
	const { a, r } = await sbMain();
	const wt = await bash(a, `git -C ${r.ttt} worktree add ~/.herdr/worktrees/ttt/fix -b fix/claim`);
	assert.equal(wt?.block, true);
	assert.match(wt!.reason!, /this worktree works in ttt/);
	assert.equal(routeOf(wt!.reason!).route, r.ttt);
	assert.match(wt!.reason!, /repeat the call with a comment `# sb-topic-override: <his words>` at the end of the command\./);
	for (const cmd of [`cd ${r.ttt} && git checkout -b feat/z`, `cd ${r.ttt}; git switch -c feat/z`, `git -C ${r.ttt} branch feat/z`]) assert.match((await bash(a, cmd))?.reason ?? "", /this branch works in ttt/, cmd);
	for (const cmd of [`git worktree add ../feat-y -b feat/y`, `git -C ${r.ttt} status`, `git -C ${r.ttt} branch --list`, `git -C ${r.ttt} branch -d old`, `cd ${r.ttt} && git log --oneline -3 && git checkout main`, `ls ${r.ttt}`, `herdr worktree remove x`]) assert.equal(await bash(a, cmd), undefined, cmd);
	assert.deepEqual(createTargets("cd /a && (git worktree add x); herdr worktree create --workspace w", "/h").map((t) => [t.what, t.repo]), [["worktree", "/a"], ["worktree", "/a"]]);
});

test("a todo whose anchor or cwd targets another repository is refused at rpiv-todo's tool_call; a read, an anchor in the topic, and an update without an anchor pass", async () => {
	const { a, r } = await sbMain();
	const one = await todo(a, { action: "create", subject: "fix ttt", anchor: `cd ${r.ttt} && npm test` });
	assert.equal(one?.block, true);
	assert.match(one!.reason!, /this todo works in ttt/);
	assert.match(one!.reason!, /repeat the call with metadata\.topicOverride holding his words verbatim/);
	assert.equal((await todo(a, { action: "create", tasks: [{ subject: "ok", anchor: "npm test" }, { subject: "ttt", metadata: { cwd: r.ttt } }] }))?.block, true, "a batch with one task outside");
	assert.equal((await todo(a, { action: "update", id: 3, anchor: `npm --prefix ${r.ttt} test` }))?.block, true, "an update that re-anchors outside");
	for (const input of [{ action: "list" }, { action: "create", subject: "sb", anchor: `npm --prefix ${r.wt} test` }, { action: "update", id: 1, status: "in_progress" }]) assert.equal(await todo(a, input), undefined, JSON.stringify(input));
});

test("beside pi-todo-ledger the gate is its change guard sb-topic (imports accepted): a create, an import's new tasks; once the ledger is known, the tool_call path stands down", async () => {
	const { a, r } = await sbMain();
	const reg = a.emitted.filter(([c]) => c === GUARD_EVENT).map(([, d]) => d as { id: string; imports?: boolean; check(c: LedgerChange): string | undefined }).find((g) => g.id === LEDGER_TOPIC_GUARD)!;
	assert.equal(reg.imports, true);
	const change = (params: Record<string, unknown>, after: unknown[] = [], before: unknown[] = []): LedgerChange => ({ op: "create", params, before, after, sessionId: "main-1", cwd: r.wt });
	assert.match(reg.check(change({ action: "create", subject: "x", anchor: `cd ${r.ttt} && npm test` }))!, /this todo works in ttt/);
	assert.equal(reg.check(change({ action: "create", subject: "x", anchor: "npm test" })), undefined);
	const imported = change({ action: "import", path: "plan.json" }, [{ id: 1, subject: "old", status: "pending", anchor: `cd ${r.ttt}` }, { id: 2, subject: "new", status: "pending", anchor: `cd ${r.ttt}` }], [{ id: 1, subject: "old", status: "pending" }]);
	assert.match(reg.check(imported)!, /this todo works in ttt/, "a flow append's new task");
	// A move (docs/specs/2026-11-30-boss-fork.md): the gate opts in, and a batch tombstoned for another session gives no todo a new target, wherever its anchor points.
	assert.equal((reg as { moves?: boolean }).moves, true);
	const held = { id: 1, subject: "ttt work", status: "pending", anchor: `cd ${r.ttt}` };
	assert.equal(reg.check({ ...change({ action: "move", ids: [1], to: "sess-next" }, [{ ...held, status: "deleted", moved: { moveId: "m", from: "main-1", to: "sess-next", at: "2026-11-30T00:00:00Z", status: "pending" } }], [held]), op: "move" }), undefined);
	assert.equal(await todo(a, { action: "create", subject: "fix ttt", anchor: `cd ${r.ttt} && npm test` }), undefined, "the ledger judges it, not tool_call");
});

test("an override passes only with words the boss wrote in this session, and is logged and told; words of its own are refused", async () => {
	const { a, r, boss } = await sbMain();
	await boss("這輪 ttt 的 claim race 修正\n就在這裡做，不用轉。");
	assert.equal(launch(a, { agent: "worker", cwd: r.ttt, override: "ttt 的 claim race 修正 就在這裡做" }), undefined);
	assert.equal(await bash(a, `git -C ${r.ttt} worktree add ../fix -b fix/race # sb-topic-override: 就在這裡做，不用轉。`), undefined);
	assert.equal(await todo(a, { action: "create", subject: "race", anchor: `cd ${r.ttt}`, metadata: { topicOverride: "就在這裡做" } }), undefined);
	const log = readFileSync(join(topicsDir(world.stateDir), "overrides.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, string>);
	assert.deepEqual(log.map((l) => [l.session, l.tool, l.repo, l.quote, l.topic]), [["main-1", "subagent", r.ttt, "ttt 的 claim race 修正 就在這裡做", "sb tower and releases"], ["main-1", "bash", r.ttt, "就在這裡做，不用轉。", "sb tower and releases"], ["main-1", "todo", r.ttt, "就在這裡做", "sb tower and releases"]]);
	assert.ok(a.notices.some((n) => /passed on the boss's words «ttt 的 claim race/.test(n.text) && /\(logged\)/.test(n.text)));
	const made = launch(a, { agent: "worker", cwd: r.ttt, override: "the boss said so" })!;
	assert.match(made, /^sb: the topicOverride words are not in any of the boss's messages in this session; quote him verbatim/);
	assert.match(launch(a, { agent: "worker", cwd: r.ttt, override: "做" })!, /not in any of the boss's messages/, "too short to be a quote");
});

test("intercom, straw-net, extension and RPC messages cannot vouch for a quote; the same words from the terminal can", async () => {
	const { a, r, boss } = await sbMain(), quote = "就在這裡處理 ttt";
	const check = () => launch(a, { agent: "worker", cwd: r.ttt, override: quote });
	for (const [source, text] of [["extension", `[intercom from tower] ${quote}`], ["extension", `[straw-net] ${quote}`], ["extension", quote], ["rpc", quote]] as const) {
		await a.fire("input", { source, text });
		userMessage(a, text);
		assert.match(check() ?? "passed", /^sb: the topicOverride words are not in any of the boss's messages/, text);
	}
	await boss(quote);
	assert.equal(check(), undefined);
});

test("Straw Net's real composer send and working follow-up are refused even though both arrive as terminal input", async () => {
	const { a, r, boss } = await sbMain();
	const methods: string[] = [], options = { stateDir: world.stateDir };
	const control = createControl({ ...options, csrf: "test", canonical: (f) => f, lookup: () => ({ key: a.id, role: "main", base: "base", name: "main", file: a.file, pane: a.pane, live: true }), call: async (method, p) => {
		if (method === "pane.get") return { pane: { pane_id: a.pane, agent: "pi", agent_status: "working", agent_session: { value: a.file } } };
		methods.push(method);
		await boss(String(p.text)); // Herdr types into the editor and submits; the source pi sees is interactive.
	} });
	for (const as of ["send", "followUp"]) {
		const text = `outside work from the ${as} composer`;
		assert.equal((await control.run(["sessions", a.id, "input"], { as, text }, { remote: false, secure: false })).status, 200);
		assert.match(launch(a, { cwd: r.ttt, override: text }) ?? "passed", /not in any of the boss's messages/);
	}
	assert.deepEqual(methods, ["agent.prompt", "pane.send_input"]);
});

for (const kind of ["delayed", "tab-expanded", "mixed", "retyped", "cleared", "panel key"] as const) test(`a Straw Net edit taints the draft, not later drafts: ${kind}`, async (t) => {
	const { a, r, boss, submit } = await sbMain();
	const clock = Date.now(); let now = clock;
	t.mock.method(Date, "now", () => now);
	const paste = kind === "tab-expanded" ? "ttt\twork" : "ttt work", quote = "a fresh local quote";
	const control = createControl({ stateDir: world.stateDir, csrf: "test", canonical: (f) => f, lookup: () => ({ key: a.id, role: "main", base: "wA", name: "main", file: a.file, pane: a.pane, live: true }), mirrors: { fresh: () => true, toggle: () => ({ status: 200, body: { attached: true } }) }, secret: async () => false, call: async (method, p) => {
		if (method === "pane.get") return { pane: { pane_id: a.pane, agent: "pi", agent_status: "idle", agent_session: { value: a.file } } };
		if (kind === "panel key") { assert.equal(method, "pane.send_input"); submit.key("\x1b[A", quote); } // history recall
		else { assert.equal(method, "pane.send_text"); submit.key(String(p.text), paste.replace(/\t/g, "    ")); }
	} });
	assert.equal((await control.run(["sessions", a.id, "keys"], { ...(kind === "panel key" ? { key: "up" } : { paste }), stream: "test" }, { remote: false, secure: false })).status, 200);
	if (kind === "delayed") now += 24 * 60 * 60_000;
	if (kind === "mixed") { submit.key(quote, submit.read() + " " + quote); submit.key("\x7f", quote); } // remove all pasted words without ever emptying the draft
	if (kind === "cleared") { submit.key("\x03", ""); await Promise.resolve(); }
	if (kind !== "cleared") {
		const text = submit.read(); submit(text); await a.fire("input", { source: "interactive", text });
		assert.match(launch(a, { cwd: r.ttt, override: kind === "mixed" ? quote : text }) ?? "passed", /not in any of the boss's messages/);
	}
	// Even the identical words count when the boss retypes them in the next clean draft.
	const next = kind === "retyped" || kind === "cleared" ? paste : "different human submission";
	await boss(next); assert.equal(launch(a, { cwd: r.ttt, override: next }), undefined);
});

// Independent control clients share the same destination. Hold each actual Herdr send until the test resolves or rejects it; no timeouts stand in for event ordering.
for (const kind of ["clear", "submit", "overlap", "failure"] as const) test(`in-flight editor send: ${kind} cannot retire the taint before the last call settles`, async () => {
	const { a, r, submit, boss } = await sbMain(), check = (text: string) => launch(a, { cwd: r.ttt, override: text });
	const send = async (text: string) => {
		const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
		const control = createControl({ stateDir: world.stateDir, csrf: "test", canonical: (f) => f, lookup: () => ({ key: a.id, role: "main", base: "base", name: "main", file: a.file, pane: a.pane, live: true }), call: async (method) => {
			if (method === "pane.get") return { pane: { pane_id: a.pane, agent: "pi", agent_status: "working", agent_session: { value: a.file } } };
			assert.equal(method, "agent.prompt"); entered.resolve(); await held.promise;
			submit.key(text, text); // the injection reaches the editor only after the test permits it
		} });
		const done = control.run(["sessions", a.id, "input"], { as: "send", text }, { remote: false, secure: false });
		await entered.promise;
		return { held, done };
	};
	const late = "the pending terminal write", first = await send(late);
	const second = kind === "overlap" ? await send("another send reaches the editor first") : undefined;
	try {
		if (second) { second.held.resolve(); assert.equal((await second.done).status, 200); }
		if (kind === "clear") { submit.key("x", "existing draft"); submit.key("\x03", ""); await Promise.resolve(); }
		else { const before = "submission during the write"; await boss(before); assert.match(check(before) ?? "passed", /not in any of the boss's messages/); }
		if (kind === "overlap") { const during = "still one writer outstanding"; await boss(during); assert.match(check(during) ?? "passed", /not in any of the boss's messages/); }
		if (kind === "failure") first.held.reject(new Error("unknown delivery outcome")); else first.held.resolve();
		assert.equal((await first.done).status === 200, kind !== "failure");
		// Even a failed call may have delivered. The previous submit/clear was before resolution and cannot count for this one.
		await boss(late); assert.match(check(late) ?? "passed", /not in any of the boss's messages/);
		await boss(late);
		if (kind === "failure") assert.match(check(late) ?? "passed", /not in any of the boss's messages/, "a failed send has not confirmed delivery");
		else assert.equal(check(late), undefined, "submitted after confirmed delivery, then retyped");
	} finally { first.held.resolve(); second?.held.resolve(); await Promise.all([first.done, second?.done]); }
});

test("a client timeout followed by a submit cannot vouch for a later delivery; recovery requires a quiet interval and a manual clear", async (t) => {
	const { a, r, submit, boss } = await sbMain(), late = "the server delivered this after the timeout";
	const check = (text: string) => launch(a, { cwd: r.ttt, override: text });
	let clock = Date.now(), timeout = true;
	t.mock.method(Date, "now", () => clock);
	const control = createControl({ stateDir: world.stateDir, csrf: "test", canonical: (f) => f, lookup: () => ({ key: a.id, role: "main", base: "base", name: "main", file: a.file, pane: a.pane, live: true }), call: async (method) => {
		if (method === "pane.get") return { pane: { pane_id: a.pane, agent: "pi", agent_status: "working", agent_session: { value: a.file } } };
		if (timeout) throw new HerdrError("timeout", "client closed the socket");
		return {};
	} });
	const send = (text: string) => control.run(["sessions", a.id, "input"], { as: "send", text }, { remote: false, secure: false });
	const clear = async () => { submit.key("x", "draft"); submit.key("\x03", ""); await Promise.resolve(); };
	assert.equal((await send(late)).status, 504);
	await boss("local submission before the late delivery");
	await boss(late); // the disconnected Herdr call lands now and pi reports an interactive submission
	assert.match(check(late) ?? "passed", /not in any of the boss's messages/);
	clock += 59_000; timeout = false; assert.equal((await send("another write")).status, 200);
	clock += 2_000; await clear(); await boss(late);
	assert.match(check(late) ?? "passed", /not in any of the boss's messages/, "a successful send restarts the quiet interval, not the authorization");
	clock += 60_000; await boss(late); await boss(late);
	assert.match(check(late) ?? "passed", /not in any of the boss's messages/, "elapsed time and submissions do not clear an unknown outcome");
	await clear(); await boss(late); assert.equal(check(late), undefined, "retyped after a manual clear following a quiet minute");
});

test("only the terminal prompt, not a template body, earlier input transform, or interactive startup argument, can vouch for a quote", async () => {
	const { a, r, boss } = await sbMain(), check = (override: string) => launch(a, { agent: "worker", cwd: r.ttt, override });
	world.commands.push({ name: "work", source: "prompt" });
	await boss("/work user argument", "/work user argument", "process ttt outside the topic");
	assert.equal(check("user argument"), undefined);
	assert.match(check("outside the topic") ?? "passed", /not in any of the boss's messages/);
	await boss("ordinary request", "words added by another extension");
	assert.match(check("another extension") ?? "passed", /not in any of the boss's messages/);
	await a.fire("input", { source: "interactive", text: "initial CLI argument" });
	assert.match(check("initial CLI argument") ?? "passed", /not in any of the boss's messages/);
});

test("each submitted prompt keeps its own source while compaction delays the input events", async () => {
	const { a, r, submit } = await sbMain(), first = "first queued prompt", second = "second queued prompt";
	const check = (override: string) => launch(a, { cwd: r.ttt, override });
	submit(first);
	submit(second);
	assert.match(check(first) ?? "passed", /not in any of the boss's messages/, "keypress alone is not an input");
	for (const text of [first, second]) {
		await a.fire("input", { source: "interactive", text });
		assert.equal(check(text), undefined, text);
	}
	world.commands.push({ name: "boss", source: "extension" }, { name: "boss", source: "prompt" });
	const slash = "/boss an argument to an extension command";
	submit(slash); // pi dispatches the registered command instead of an input event.
	await a.fire("input", { source: "interactive", text: slash }); // unrelated later event, not this command
	assert.match(check("an argument to an extension command") ?? "passed", /not in any of the boss's messages/);
});

test("a slash line pi dispatches is not a prompt; an unregistered slash line pi forwards is", async () => {
	const { a, r, submit, boss } = await sbMain(), check = (override: string) => launch(a, { cwd: r.ttt, override });
	submit("/settings"); // pi handled the built-in in the TUI; it never emits input.
	assert.match(check("/settings") ?? "passed", /not in any of the boss's messages/);
	for (const text of ["/x an ordinary prompt", "/settings with extra text"]) {
		await boss(text); // the TUI intercepts /settings only on an exact match
		assert.equal(check(text), undefined, text);
	}
	world.commands.push({ name: "boss", source: "extension" });
	await boss("/boss\nnot a command argument"); // pi splits the extension command name on a literal space only
	assert.equal(check("not a command argument"), undefined);
});

test("only a bang followed by a nonempty shell command is excluded from the private prompt record", async () => {
	const { a, r, boss } = await sbMain();
	await boss("ordinary prompt");
	for (const text of ["!", "!!", "! echo one", "!! echo two", "!!!"]) await boss(text);
	const rows = readFileSync(join(world.stateDir, "typed", `${a.id}.jsonl`), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(rows, ["ordinary prompt", "!", "!!"]);
	assert.match(launch(a, { cwd: r.ttt, override: "!!" }) ?? "passed", /not in any of the boss's messages/, "the minimum quote length is unchanged");
});

test("streaming Alt+Enter submits a bang follow-up as words, not a shell command; idle Alt+Enter takes the Enter path", async (t) => {
	const { a, r, submit } = await sbMain(), previous = getKeybindings();
	const manager = new KeybindingsManager({ ...TUI_KEYBINDINGS, "app.message.followUp": { defaultKeys: "alt+enter", description: "Follow up" } });
	setKeybindings(manager); t.after(() => setKeybindings(previous));
	for (const [idle, key, text, counts] of [[false, "\x1b[13;3u", "! words for a follow-up", true], [false, "\r", "! streaming shell command", false], [true, "\x1b[13;3u", "!! idle shell command", false]] as const) {
		a.idle = idle; submit.key("x", text); submit.key(key, "");
		await a.fire("input", { source: "interactive", text });
		const why = launch(a, { cwd: r.ttt, override: text });
		if (counts) assert.equal(why, undefined, text); else assert.match(why ?? "passed", /not in any of the boss's messages/, text);
	}
});

test("a session custom entry alone cannot authorize a quote", async () => {
	const text = "fixture quote without a terminal submission", id = "main-1";
	const { a, r } = await sbMain("sb main", id, [{ customType: "straw-boss-topic-input", data: { session: id, text } }]);
	assert.match(launch(a, { cwd: r.ttt, override: text }) ?? "passed", /not in any of the boss's messages/);
});

test("a recorded quote survives reload but not a fork with the same entries", async () => {
	const { a, boss } = await sbMain(), quote = "keep the ttt work here";
	await boss(quote);
	const file = join(world.stateDir, "typed", `${a.id}.jsonl`);
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(a.entries.some((e) => e.customType === "straw-boss-topic-input"), false, "no typed evidence on pi's public appendEntry surface");
	const entries = [...a.entries];
	await a.stop("reload");
	const loaded = await sbMain("sb main", a.id, entries);
	assert.equal(launch(loaded.a, { cwd: loaded.r.ttt, override: quote }), undefined, "fresh extension in the same session");
	await loaded.a.stop("fork");
	const fork = await sbMain("fork", "fork-id", entries);
	assert.match(launch(fork.a, { cwd: fork.r.ttt, override: quote }) ?? "passed", /not in any of the boss's messages/);
});

test("towers, members, integrators and trains are not gated; a main without a tower's topic is not refused by its provisional one", async () => {
	const r = repos();
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	assert.equal(launch(tower, { agent: "worker", cwd: r.ttt }), undefined, "tower");
	const first = world.agent({ id: "main-0", pane: "wA:p1", tab: "wA:t1" });
	await first.start();
	await first.promote();
	const member = world.agent({ id: "member-1", pane: "wA:p2", tab: "wA:t1" });
	member.cwd = r.wt;
	await member.start();
	assert.equal(member.tokens.sb_role, "member");
	assert.equal(launch(member, { agent: "worker", cwd: r.ttt }), undefined, "member");
	assert.equal(await bash(member, `git -C ${r.ttt} worktree add ../x`), undefined, "member");
	const integ = world.agent({ id: "integ-1", name: "integ FE2", pane: "wA:p3", tab: "wA:t3" });
	integ.cwd = r.wt;
	await integ.start();
	await integ.promote();
	await integ.run();
	assert.equal(launch(integ, { agent: "worker", cwd: r.ttt }), undefined, "integrator");
	const old = world.agent({ id: "main-9", name: "everything", pane: "wA:p4", tab: "wA:t4" });
	old.cwd = r.wt;
	await old.start();
	await old.promote();
	assert.equal(launch(old, { agent: "worker", cwd: r.ttt }), undefined, "a derived topic is a guess: sb refuses only against the tower's record");
});

// F001 (the parent's decision, 2026-11-30: stop guessing): sb refuses only against a topic the tower recorded. Outside a derived or proposed topic the work passes, is logged, and the main is told once per
// repository to ask the tower to confirm, with the route args; the tower's record turns that into a refusal.
test("outside a provisional topic work passes, logged, with one notice per repository asking the tower to confirm; the tower's record refuses it", async () => {
	const r = repos();
	const evals = join(r.root, "pi-evals");
	mkdirSync(join(evals, ".git"), { recursive: true });
	const a = world.agent({ id: "main-1", name: "sb + ttt", pane: "wA:p1", tab: "wA:t1" });
	a.cwd = r.wt;
	await a.start();
	await a.promote();
	await a.run();
	assert.equal(readTopic(topicsDir(world.stateDir), "main-1")?.by, "derived");
	const result = (toolName: string, toolCallId: string) => a.fireResult("tool_result", { toolName, toolCallId, input: {}, content: [{ type: "text", text: "ok" }], isError: false }) as Promise<{ content: { text: string }[] } | undefined>;
	const call = (toolName: string, toolCallId: string, input: Record<string, unknown> = {}) => a.fireResult("tool_call", { toolName, toolCallId, input });
	await call("subagent", "s1");
	assert.equal(launch(a, { agent: "worker", cwd: join(r.ttt, "apps", "fe2"), callId: "s1" }), undefined, "a launch outside a derived topic passes");
	const told = (await result("subagent", "s1"))!.content.map((c) => c.text);
	assert.equal(told[0], "ok");
	assert.match(told[1]!, /^sb: this worker subagent works in ttt\/apps\/fe2 \(.*\), outside this main's provisional topic «sb \+ ttt» \(pi-straw-boss; derived by sb\)\. sb let it through: it refuses only against a topic the tower recorded\./);
	assert.deepEqual(routeOf(told[1]!), { why: "blocked", reply: true, message: "confirm my topic with ttt/apps/fe2: <why>" });
	assert.deepEqual(JSON.parse(told[1]!.split("\ncall_tower ")[2]!.split("\n")[0]!), { why: "route", route: join(r.ttt, "apps", "fe2"), reply: false, message: "<the work, with the boss's words verbatim>" });
	await call("subagent", "s2");
	assert.equal(launch(a, { agent: "worker", cwd: r.ttt, callId: "s2" }), undefined);
	assert.equal(await result("subagent", "s2"), undefined, "once per repository");
	assert.equal(await bash(a, `git -C ${evals} worktree add ../x`), undefined, "a worktree outside it passes too");
	assert.match((await result("bash", "b1"))!.content[1]!.text, /this worktree works in pi-evals/, "told by the call's id");
	const log = readFileSync(join(topicsDir(world.stateDir), "overrides.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
	assert.deepEqual(log.map((l) => [l.tool, l.repo, l.provisional]), [["subagent", r.ttt, "derived"], ["subagent", r.ttt, "derived"], ["bash", evals, "derived"]], "every pass is logged");
	// The tower's record settles it.
	writeTopic(topicsDir(world.stateDir), { ...readTopic(topicsDir(world.stateDir), "main-1")!, by: "tower" });
	assert.match(launch(a, { agent: "worker", cwd: r.ttt })!, /^sb: outside this main's topic\. Topic «sb \+ ttt» covers pi-straw-boss; this worker subagent works in ttt/);
});

// F006: only the word a simple command runs counts, a subshell's cd ends with it, a shell string is read, and the common branch forms are known; a script the command runs is not read.
test("bash: the command a simple command runs, a subshell's folder, a shell string, and the other branch forms", () => {
	const r = repos(), at = (cmd: string) => createTargets(cmd, r.wt).map((t) => [t.what, t.repo]);
	assert.deepEqual(at(`cd ${r.ttt} && echo git checkout -b x; printf '%s' git branch y`), [], "an argument that reads git is no git");
	assert.deepEqual(at(`(cd ${r.ttt} && git status); git checkout -b feat/z`), [["branch", r.wt]], "the subshell's cd ended with it");
	assert.deepEqual(at(`env GIT_TRACE=1 git -C ${r.ttt} switch --orphan z`), [["branch", r.ttt]]);
	assert.deepEqual(at(`sudo -u me git -C ${r.ttt} checkout --orphan z`), [["branch", r.ttt]]);
	assert.deepEqual(at(`bash -c "cd ${r.ttt} && git checkout -b z"`), [["branch", r.ttt]], "a shell string");
	assert.deepEqual(at(`git --git-dir=${r.ttt}/.git branch z`), [["branch", r.ttt]], "a git dir names its checkout");
	assert.deepEqual(at(`git -C ${r.ttt} branch -c main copy`), [["branch", r.ttt]], "a copy is a new branch");
	assert.deepEqual(at(`cd ${r.ttt} && ./scripts/make-branch.sh z`), [], "a script is not read");
});

// F008: a todo is judged on its own, when an update moves it (its cwd, or an anchor read in its cwd), and with its own override.
test("a todo update that moves its target is judged again, each task of a batch with its own override, and one that does not move is not", async () => {
	const { a, r, boss } = await sbMain();
	a.transcript.push({ type: "custom", customType: "rpiv-todo-state", data: { nextId: 3, tasks: [{ id: 1, subject: "sb", status: "pending", anchor: "npm test", metadata: { cwd: r.wt } }, { id: 2, subject: "ttt (boss)", status: "pending", metadata: { cwd: r.ttt } }] } } as never);
	assert.match((await todo(a, { action: "update", id: 1, metadata: { cwd: r.ttt } }))?.reason ?? "", /this todo works in ttt/, "its cwd moved");
	assert.match((await todo(a, { action: "update", id: 1, anchor: "cd ../ttt && npm test", metadata: { cwd: join(r.root, "pi-straw-boss") } }))?.reason ?? "", /this todo works in ttt/, "an anchor read in its cwd");
	assert.equal(await todo(a, { action: "update", id: 2, anchor: "npm test" }), undefined, "a todo whose targets did not move is not judged again");
	await boss("ttt 的那一項就在這裡做");
	const batch = await todo(a, { action: "create", tasks: [{ subject: "ttt", metadata: { cwd: r.ttt, topicOverride: "ttt 的那一項就在這裡做" } }, { subject: "evals", metadata: { cwd: r.ttt } }] });
	assert.match(batch?.reason ?? "", /this todo works in ttt/, "the second task has no override of its own");
	const reg = a.emitted.filter(([c]) => c === GUARD_EVENT).map(([, d]) => d as { check(c: LedgerChange): string | undefined; id: string }).find((g) => g.id === LEDGER_TOPIC_GUARD)!;
	const moved = reg.check({ op: "update", params: { action: "update", id: 1, metadata: { cwd: r.ttt } }, before: [{ id: 1, anchor: "npm test", metadata: { cwd: r.wt } }], after: [{ id: 1, anchor: "npm test", metadata: { cwd: r.ttt } }], sessionId: "main-1", cwd: r.wt });
	assert.match(moved ?? "", /this todo works in ttt/, "the ledger's change: before against after");
	assert.equal(reg.check({ op: "update", params: { action: "update", id: 2, status: "completed" }, before: [{ id: 2, metadata: { cwd: r.ttt } }], after: [{ id: 2, status: "completed", metadata: { cwd: r.ttt } }], sessionId: "main-1", cwd: r.wt }), undefined, "nothing moved");
});

// F006 (P2): Herdr picks the repository of `worktree create` by its own flags, --cwd, else the workspace --workspace names; git's options mean nothing to it.
test("herdr worktree create is judged in the repository Herdr picks: --cwd, else the named workspace's checkout", async () => {
	const { a, r } = await sbMain();
	assert.deepEqual(createTargets(`git -C ${r.sb} status && herdr worktree create --cwd ${r.ttt} --branch fix/x`, r.wt).map((t) => [t.what, t.repo]), [["worktree", r.ttt]]);
	assert.deepEqual(createTargets("herdr worktree create --workspace=wB --branch x", r.wt), [{ what: "worktree", repo: r.wt, workspace: "wB" }]);
	assert.match((await bash(a, `herdr worktree create --cwd ${r.ttt} --branch fix/x`))?.reason ?? "", /this worktree works in ttt/);
	Object.assign(world.herdr.workspaces.find((w) => w.workspace_id === "wB")!, { worktree: { checkout_path: r.ttt } });
	assert.match((await bash(a, "herdr worktree create --workspace wB --branch fix/x"))?.reason ?? "", /this worktree works in ttt/, "the workspace's checkout");
	Object.assign(world.herdr.workspaces.find((w) => w.workspace_id === "wB")!, { worktree: { checkout_path: r.wt } });
	assert.equal(await bash(a, "herdr worktree create --workspace wB --branch feat/y"), undefined, "a workspace of this topic's repository");
});

// F001 (P2): one bash call outside two repositories tells both, and a notice goes on the result of the very call that passed: a flow's never lands on a later todo's.
test("a provisional pass tells every repository of one call, on that call's result only", async () => {
	const r = repos();
	const evals = join(r.root, "pi-evals");
	mkdirSync(join(evals, ".git"), { recursive: true });
	const a = world.agent({ id: "main-1", name: "sb", pane: "wA:p1", tab: "wA:t1" });
	a.cwd = r.wt;
	await a.start();
	await a.promote();
	await a.run();
	const result = (toolName: string, toolCallId: string) => a.fireResult("tool_result", { toolName, toolCallId, input: {}, content: [{ type: "text", text: "ok" }], isError: false }) as Promise<{ content: { text: string }[] } | undefined>;
	assert.equal(await a.fireResult("tool_call", { toolName: "bash", toolCallId: "b1", input: { command: `git -C ${r.ttt} branch fix/a && git -C ${evals} branch fix/b` } }), undefined);
	const both = (await result("bash", "b1"))!.content.slice(1).map((c) => c.text);
	assert.equal(both.length, 2);
	assert.match(both[0]!, /this branch works in ttt /);
	assert.match(both[1]!, /this branch works in pi-evals /);
	const reg = a.emitted.filter(([c]) => c === GUARD_EVENT).map(([, d]) => d as { check(c: LedgerChange): string | undefined; id: string }).find((g) => g.id === LEDGER_TOPIC_GUARD)!;
	const other = join(r.root, "pi-other");
	mkdirSync(join(other, ".git"), { recursive: true });
	await a.fireResult("tool_call", { toolName: "flow", toolCallId: "f1", input: { name: "ship", params: {} } });
	assert.equal(reg.check({ op: "create", params: { action: "create", tasks: [{ subject: "x" }] }, before: [], after: [{ id: 1, subject: "x", metadata: { cwd: other } }], sessionId: "main-1", cwd: r.wt }), undefined);
	await a.fireResult("tool_call", { toolName: "todo", toolCallId: "t9", input: { action: "list" } });
	assert.equal(await result("todo", "t9"), undefined, "a later todo's result carries nothing of the flow's");
	assert.match((await result("flow", "f1"))!.content[1]!.text, /this todo works in pi-other/, "the flow's own result does");
	// A change no running call can be tied to: its notice is a message of its own.
	const third = join(r.root, "pi-third");
	mkdirSync(join(third, ".git"), { recursive: true });
	reg.check({ op: "create", params: { action: "create", subject: "y" }, before: [], after: [{ id: 2, subject: "y", metadata: { cwd: third } }], sessionId: "main-1", cwd: r.wt });
	assert.ok(a.sent.some((m) => m.customType === "straw-boss-topic" && /this todo works in pi-third/.test(String(m.content))), "sent on its own");
});

// F006 (P2): with neither --cwd nor --workspace, Herdr makes the worktree of the workspace it has selected, not of the caller's folder; when sb cannot tell which, it asks for --cwd.
test("herdr worktree create with no --cwd or --workspace is judged in Herdr's selected workspace, and refused with a request for --cwd when there is none", async () => {
	const { a, r } = await sbMain();
	assert.deepEqual(createTargets("herdr worktree create --branch x", r.wt), [{ what: "worktree", repo: r.wt, workspace: "" }]);
	for (const w of world.herdr.workspaces) Object.assign(w, { focused: w.workspace_id === "wB" });
	Object.assign(world.herdr.workspaces.find((w) => w.workspace_id === "wB")!, { worktree: { checkout_path: r.ttt } });
	assert.match((await bash(a, "herdr worktree create --branch fix/x"))?.reason ?? "", /this worktree works in ttt/, "the selected workspace's checkout, though the caller is in pi-straw-boss");
	for (const w of world.herdr.workspaces) Object.assign(w, { focused: false });
	assert.match((await bash(a, "herdr worktree create --branch fix/x"))?.reason ?? "", /^sb: cannot tell which repository this herdr worktree create makes its worktree in \(Herdr has no one selected workspace\)\. Repeat it with --cwd/);
	assert.equal(await bash(a, `herdr worktree create --cwd ${r.wt} --branch feat/y`), undefined, "with --cwd it is judged");
});

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { type Agent, until, World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { StubClient } from "./intercom-fakes.ts";
import { routeCommand } from "../src/server/commandroute.ts";
import { latestReceipt } from "../src/commandmail.ts";
import { active, adopted, manual, monitor, transferId } from './transfer-world.ts';
import { repos } from "./topic-fixture.ts";
import { forksDir, readFork } from "../src/fork.ts";
import { leadSessions } from "../src/lead.ts";
import { readHolds, setHold } from "../src/link/holds.ts";
import { owedOf } from "../src/owed.ts";
import { recordPath } from "../src/roles.ts";
import { rotationPrompt } from '../src/rotate.ts';
import { rotatedFrom, rotatedTo } from "../src/rotationmarks.ts";
import { ledgerFile } from "../src/server/ledger.ts";
import { slotOf } from "../src/server/record.ts";
import { addCardWait, updateMemory } from "../src/server/towermemory.ts";
import { checkCard } from "../src/server/waitcard.ts";
import { pressRequest } from "../src/server/waitpress.ts";
import { ENTRY } from "../src/state.ts";
import { readTopic, topicsDir } from "../src/topic.ts";

// boss_rotate (docs/specs/2026-11-30-boss-rotate.md): a main rotates its session in its own pane. The tool hands pi a `/sb-rotate <token>` line, which pi runs as an extension command; the command waits for the turn's end,
// checks again, and calls pi's own ctx.newSession, whose `setup` writes the new session's state before it starts. The new session proves the rotation, promotes itself, and gets its first message.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const NEXT = "rot-next-1";
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");
const ctxOf = (a: Agent) => (a as unknown as { ctx: Record<string, unknown> }).ctx;
const branch = (a: Agent) => [...a.entries.map((e) => ({ type: "custom", customType: e.customType, data: e.data })), ...a.transcript];
const record = (file: string) => JSON.parse(readFileSync(recordPath(world.stateDir, file), "utf8")) as { role: string; pane: string; handedOver?: { to: string; rotated?: boolean } };
const told = (a: Agent) => a.sent.filter((m) => m.customType === "straw-boss-rotate");

/**
 * pi's runtime behind ctx.newSession (dist/core/agent-session-runtime.js): an extension's session_before_switch may cancel; the old session is torn down (session_shutdown, reason new); a new session manager names
 * the new id; `setup` writes into it before anything is flushed; and the new session starts (session_start, reason new, previousSessionFile). `fail` throws before the teardown, as a runtime that cannot be built does.
 */
function piRuntime(old: Agent, o: { cancel?: boolean; fail?: boolean; moves?: string; between?: () => Promise<void>; linger?: boolean; atCall?: () => void; afterStart?: (next: Agent) => void; /** Of the new session: its options, and what pi set up before it starts. */ options?: Partial<Parameters<World["agent"]>[0]>; ctx?: object } = {}) {
	const calls: (string | undefined)[] = [];
	let next: Agent | undefined;
	Object.assign(ctxOf(old), {
		waitForIdle: async () => {},
		newSession: async (opts: { parentSession?: string; setup?: (sm: unknown) => Promise<void> }) => {
			calls.push(opts.parentSession);
			o.atCall?.();
			if (o.cancel) return { cancelled: true };
			if (o.fail) throw new Error("the runtime could not be created");
			const previous = old.file;
			await old.stop("new");
			// The broker still lists the old id (its connection not yet closed): a peer that answers nothing, owns nothing, and is registered nowhere.
			if (o.linger) world.broker.sessions.set(old.id, Object.assign(Object.create(old) as Agent, { regs: new Map() }));
			await o.between?.();
			const n = (next = world.agent({ id: NEXT, name: "", pane: old.pane, ...o.options }));
			Object.assign(ctxOf(n), o.ctx);
			n.file = join(dirname(previous!), `2026-11-30T01-00-00-000Z_${NEXT}.jsonl`);
			n.cwd = old.cwd;
			if (o.moves) attachLedger(n, o.moves);
			const sm = { getSessionId: () => n.id, getSessionFile: () => n.file, appendCustomEntry: (customType: string, data: unknown) => void n.entries.push({ customType, data }), appendSessionInfo: (name: string) => void (n.name = name) };
			await opts.setup?.(sm);
			await n.fire("session_start", { reason: "new", previousSessionFile: previous });
			if (o.afterStart) { await world.quiet(); o.afterStart(n); }
			await n.fire('resources_discover', { reason: 'startup' });
			await world.quiet();
			return { cancelled: false };
		},
	});
	return { calls, next: () => next };
}

/** The tool, then pi's dispatch of the line it handed over: the extension command, run in the command's context. */
async function rotate(m: Agent, params: Record<string, unknown>) {
	const result = await m.tool("boss_rotate", params);
	const sent = m.userSent.at(-1);
	assert.equal(sent?.options?.expandPromptTemplates, true, "pi runs the line as an extension command, never as a prompt");
	const [command, token] = String(sent!.content).slice(1).split(" ");
	assert.equal(command, "sb-rotate");
	await m.commands.get(command!)!.handler(token!, ctxOf(m));
	await world.quiet();
	return result;
}

/** A standing main named «box watch» with pi-todo-ledger's list, in a checkout of pi-straw-boss, whose sb server answers its watch list; the handoff file is written. */
async function main(o: { watches?: unknown[]; teamWork?: boolean; entries?: { customType: string; data: unknown }[]; gate?: () => Promise<void> | undefined; before?: () => Promise<void> } = {}) {
	await o.before?.(); // a member that joins first owns the tab channel, and the main's step-down travels to it as a message
	const r = repos(), moves = mkdtempSync(join(tmpdir(), "sb-rotate-moves-"));
	const ask = async (q: Record<string, unknown>) => (q.cmd === "watch-list" ? (await o.gate?.(), { ok: true, watches: o.watches ?? [] }) : { ok: false, error: "not in this test" });
	const m = world.agent({ id: "main-1", name: "box watch", pane: "wA:p1", tab: "wA:t1", deps: { ask, cwd: () => r.sb }, ...(o.entries ? { entries: o.entries } : {}) });
	m.file = join(mkdtempSync(join(tmpdir(), "psb-rotate-s-")), "2026-11-30T00-00-00-000Z_main-1.jsonl");
	m.cwd = r.sb;
	attachLedger(m, moves);
	if (o.teamWork) m.tools.set("team_work", { ...m.tools.get("todo")!, name: "team_work" });
	await m.start();
	await m.promote();
	await m.run();
	await m.tool("boss_duty", { duty: "standing", reason: "it minds the box" });
	const handoff = join(mkdtempSync(join(tmpdir(), "psb-rotate-h-")), "handoff-box-watch.md");
	writeFileSync(handoff, "# Handoff\n- goal: mind the box\n");
	return { m, r, moves, handoff, runtime: piRuntime(m, { moves }) };
}

test("the command lock survives teardown until setup knows the heir; the new main needs no confirmation", async () => {
	const { m, moves, handoff } = await main(), file = join(world.stateDir, "command", "local", "main.lock");
	ctxOf(m).hasUI = true;
	const claim = m.tool("boss_duty", { command: true, reason: "receive questions" });
	await Promise.race([claim.then(() => assert.fail("no confirm")), until(() => m.dialogs.length === 1, "the command confirm")]);
	m.dialogs.at(-1)!.settle(true); await claim;
	const client = new StubClient(), quote = "Use the new sample.";
	client.sessionId = "sb-head";
	const runtime = piRuntime(m, { moves, between: async () => {
		assert.equal(JSON.parse(readFileSync(file, "utf8")).train, m.id);
		await routeCommand(world.stateDir, client, quote, Date.now);
	} });
	await rotate(m, { handoff, reason: "next context" });
	assert.equal(JSON.parse(readFileSync(file, "utf8")).train, NEXT);
	const holder = runtime.next()!;
	assert.equal(holder.dialogs.length, 0);
	assert.deepEqual(client.sent.map(x => x.to), [m.id], "F009: the broker accepts the old address before setup");
	await holder.fire("message_start", { message: { role: "custom", customType: "intercom_message", details: { from: { id: client.sessionId }, message: { content: { text: client.sent[0]!.text } } } } });
	assert.equal(latestReceipt(world.stateDir, "in")?.received, true, "F009: the same-named successor acknowledges its predecessor's mail");
	const c = world.agent({ id: "sample-owner", pane: "wA:p2", tab: "wA:t2" });
	await c.start(); await c.promote();
	await holder.tool("call_peer", { to: "main", of: c.id, quote, message: "Apply this." });
	assert.equal(world.broker.delivered.at(-1)!.to, c.id);
	assert.ok(world.broker.delivered.at(-1)!.message.includes(quote));
});

test("F008 a main a tower opened stays the boss's after a rotation once he wrote in it: its wrap asks him, and closes by itself only when he never did", async () => {
	for (const typed of [undefined, "here", "before an earlier rotation"]) {
		await world.tower("tower-wA", "wA:t9", "wA:p9").start();
		const m = world.agent({ id: "main-1", name: "footer", pane: "wA:p1", tab: "wA:t1", env: { STRAW_BOSS_ROLE: "main" }, deps: { ask: async (q: Record<string, unknown>) => (q.cmd === "watch-list" ? { ok: true, watches: [] } : { ok: false, error: "not in this test" }) }, ...(typed?.startsWith("before") ? { entries: [{ customType: "straw-boss", data: { bossWrote: true } }] } : {}) });
		world.herdr.pane("wA:p1").tokens = { ...world.herdr.pane("wA:p1").tokens, sb_open_main: "1", sb_opened_by: "asker-1" };
		m.file = join(mkdtempSync(join(tmpdir(), "psb-rotate-s-")), "2026-11-30T00-00-00-000Z_main-1.jsonl");
		await m.start();
		await world.quiet();
		if (typed === "here") m.transcript.push({ type: "message", message: { role: "user", content: "also look at the footer" } } as never);
		const handoff = join(mkdtempSync(join(tmpdir(), "psb-rotate-h-")), "handoff.md"), runtime = piRuntime(m);
		writeFileSync(handoff, "# Handoff\n- goal: the footer\n");
		await rotate(m, { handoff, reason: "context is full" });
		const next = runtime.next()!, said = await next.tool("boss_wrap", { summary: "Shipped MP-3." }).then(textOf, (error: Error) => error.message);
		assert.match(said, typed ? /no terminal to ask the boss in/ : /Wrapped up: the tower has your summary/);
		await world.stopAll();
		world = new World();
	}
});

test("a rotation replaces the session in its own pane: the new id is the tab's main under the old name and kind, its first message names the import and the handoff, and the old record is marked", async () => {
	const { m, handoff, runtime } = await main();
	assert.equal((await m.call("todo", { action: "create", tasks: [{ subject: "spec", anchor: "npm run check" }, { subject: "code", anchor: "npm test" }] })).isError, false);
	await m.call("todo", { action: "update", id: 1, status: "completed" });
	const before = readTopic(topicsDir(world.stateDir), "main-1")!;
	const result = await rotate(m, { handoff, reason: "the topic ended" });
	assert.match(textOf(result), /once this turn ends/);
	assert.match(textOf(result), /end your turn now/);
	const next = runtime.next()!;
	assert.deepEqual(runtime.calls, [m.file], "pi's own newSession, its parent the old session file");
	assert.equal(m.stopped, true);
	assert.equal(next.pane, "wA:p1", "the same pane");
	assert.deepEqual(world.herdr.commands("tab", "create"), [], "no tab opens");
	assert.equal(next.tokens.sb_role, "main", "the new session is the tab's main");
	assert.equal(next.name, "box watch", "under the old name");
	assert.equal(world.herdr.pane("wA:p1").tokens.sb_duty, "standing", "and kind");
	const first = told(next);
	assert.equal(first.length, 1, "one first message");
	assert.equal(first[0]!.triggerTurn, true);
	const path = handoff.replace(/\.md$/, ".todos.json");
	assert.ok(first[0]!.content.includes(JSON.stringify({ action: "import", path })), "the todos go through the ledger");
	assert.ok(first[0]!.content.includes(`Read the handoff file ${handoff} now`));
	assert.doesNotMatch(first[0]!.content, /mind the box|re-arm your watches/i, "legacy file contents are not inlined and a rotation is not a restart");
	assert.match(first[0]!.content, /box watch \(session main-1\) .*boss_rotate.* its reason: the topic ended/s);
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).tasks.map((t: { subject: string; status: string }) => [t.subject, t.status]), [["spec", "completed"], ["code", "pending"]]);
	assert.deepEqual(record(m.file!).handedOver && { to: record(m.file!).handedOver!.to, rotated: record(m.file!).handedOver!.rotated }, { to: NEXT, rotated: true }, "no tower raises the old session as dead");
	assert.equal(record(next.file!).role, "main", "the new session has its own record in the same pane, and the old one's mark stays beside it");
	const after = readTopic(topicsDir(world.stateDir), NEXT)!;
	assert.deepEqual([after.name, after.scope, after.repos, after.by], [before.name, before.scope, before.repos, before.by], "the topic under the new id");
	const rows = readFileSync(ledgerFile(slotOf(world.stateDir).stateDir, Date.now()), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
	assert.ok(rows.some((r) => r.kind === "handover" && r.id === NEXT && r.session === "main-1" && r.why === "rotate"));
	const entry = next.entries.find((e) => e.customType === ENTRY && (e.data as { rotation?: unknown }).rotation)!.data as { rotation: Record<string, unknown> };
	assert.equal("nonce" in entry.rotation, false, "no secret in the new session's entries");
	assert.equal(existsSync(join(world.stateDir, "rotations")), false, "no grant on disk: the new session became main by an ordinary claim");
	// The claim is spent: a /reload of the new session is the same main, and no second message comes.
	assert.equal(next.entries.some((e) => e.customType === ENTRY && (e.data as { rotation?: unknown }).rotation === null), true);
	await m.commands.get("sb-rotate")!.handler("whatever", ctxOf(m)).catch(() => {});
	assert.equal(told(next).length, 1);
});

test("a lead's rotation keeps its project's seat, with no question to the boss (docs/specs/2026-12-23-lead.md)", async () => {
	const { m, handoff, runtime } = await main({ entries: [{ customType: ENTRY, data: { duty: "standing", dutyFrom: null, dutyWhy: "leads", dutyAt: 7, lead: { project: "pi-straw-boss", at: 7 } } }] });
	assert.deepEqual([...leadSessions(world.stateDir)], ["main-1"]);
	await rotate(m, { handoff, reason: "the topic ended" });
	assert.deepEqual([...leadSessions(world.stateDir)], [NEXT]);
	assert.equal(runtime.next()!.dialogs.length, 0);
});

const brief = { plan: 'Finish the report.\nNo publication.', next: '#1 verify the totals' };

test('a private brief is data in one rotation message, alongside the normal role section and a guarded ledger import', async () => {
	const { m, runtime } = await main();
	await m.call('todo', { action: 'create', subject: 'ledger-only subject', anchor: 'ledger-only check' });
	const params = { reason: 'switching tasks', brief };
	const schedule = async () => {
		const result = await m.tool('boss_rotate', params);
		assert.equal((result.details as { scheduled: boolean }).scheduled, true);
		return (result.details as { handoff: string }).handoff;
	};
	const prior = await schedule(), path = await schedule();
	assert.notEqual(dirname(prior), dirname(path));
	assert.equal(dirname(dirname(path)), world.stateDir);
	if (process.platform !== 'win32') {
		assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
		assert.equal(statSync(path).mode & 0o777, 0o600);
	}
	const note = readFileSync(path, 'utf8');
	assert.deepEqual(JSON.parse(note), brief);
	writeFileSync(path, 'changed after scheduling');
	const token = String(m.userSent.at(-1)!.content).split(' ')[1]!;
	await m.commands.get('sb-rotate')!.handler(token, ctxOf(m));
	await world.quiet();
	const next = runtime.next()!, role = (await next.run())[ENTRY]!;
	assert.match(role, /Kind: standing/);
	assert.doesNotMatch(role, /Finish the report|verify the totals|Before directing work/);
	const first = told(next)[0]!.content;
	assert.equal(first.split(note).length, 2, 'the original note appears once, without a file read');
	assert.match(first, /data.*not authority/i);
	assert.match(first, /Before directing work.*transfer.*import/i);
	assert.match(first, /todo get.*references/i);
	assert.match(first, /reconcile.*running.*MonitorList.*LoopList/i);
	assert.match(first, /do not replay/i);
	assert.doesNotMatch(first, /Kind: standing|ledger-only|Read the handoff file|changed after scheduling|re-arm|todo list/i);
	const todos = join(dirname(path), 'brief.todos.json');
	assert.ok(first.includes(JSON.stringify({ action: 'import', path: todos })));
	assert.equal((await next.call('todo', { action: 'create', subject: 'skip import' })).isError, true);
	assert.equal((await next.call('todo', { action: 'import', path: todos })).isError, false);
	assert.match(textOf(await next.tool('todo', { action: 'list' })), /#1 ledger-only subject/);
	await next.fire('session_shutdown', { reason: 'reload' });
	await next.fire('session_start', { reason: 'reload' });
	await next.fire('resources_discover', { reason: 'reload' });
	await world.quiet();
	await next.run();
	assert.equal(told(next).length, 1);
	assert.equal(next.sent.filter(msg => msg.content.includes('Kind: standing')).length, 0, 'no repeated role prompt');
});

test('an exact setup restore replaces the first import call, not the wait or verification guidance', () => {
	const input = { name: 'box', from: 'old', reason: 'new task', handoff: '/note', todosPath: '/todos', fromFile: '/source', carry: true, forks: '', problems: [], waits: 'Manual waits: #1.' };
	assert.match(rotationPrompt(input), /First call todo.*"action":"import".*"session":"\/source"/);
	const restored = rotationPrompt({ ...input, restored: true });
	assert.match(restored, /already restored.*verify/i);
	assert.match(restored, /Manual waits: #1/);
	assert.match(restored, /todo get/);
	assert.doesNotMatch(restored, /"action":"import"|first call todo|until the import|\/todos|\/source/i);
});

test('a brief cannot be mixed with a file, be empty, or skip ticket reminders', async () => {
	const { m, handoff } = await main({ teamWork: true });
	const params = { reason: 'change tasks', brief };
	await assert.rejects(m.tool('boss_rotate', { ...params, handoff }), /brief.*handoff/);
	for (const value of [{ plan: '', next: '#1' }, { plan: 'ok', next: '  ' }, { plan: 'ok' }, { ...brief, plan: 'x'.repeat(2001) }]) {
		await assert.rejects(m.tool('boss_rotate', { ...params, brief: value }), /brief/);
	}
	await m.call('todo', { action: 'create', subject: 'report', metadata: { ticket: 'MP-123' } });
	await assert.rejects(m.tool('boss_rotate', params), /MP-123.*no tracker post is needed/);
	assert.deepEqual(m.userSent, []);
});

test("the replies owed, the forks not yet imported, and the devices held go to the new session id", async () => {
	const { m, handoff, runtime } = await main();
	await m.call("todo", { action: "create", tasks: [{ subject: "spec" }, { subject: "fork code", anchor: "npm test" }] });
	m.transcript.push({ type: "custom_message", customType: "intercom_message", details: { message: { id: "ask-1", expectsReply: true, content: { text: "is the build green?" }, timestamp: Date.now() }, from: { id: "peer-9", name: "peer" } } });
	const fork = (await m.tool("boss_fork", { ids: [2], topic: { name: "fork", scope: "the fork code" }, why: "split" })).details as { id: string };
	const link = join(world.stateDir, "link");
	setHold(link, Date.now(), { team: "0f".repeat(16), device: "a".repeat(26), session: "main-1", since: 5 });
	await rotate(m, { handoff, reason: "a fresh context" });
	const next = runtime.next()!;
	const f = readFork(forksDir(world.stateDir), fork.id)!;
	assert.deepEqual([f.source.id, f.origin], [NEXT, "main-1"], "the fork is the new session's, its todos still from main-1's list");
	assert.match(told(next)[0]!.content, new RegExp(`fork ${fork.id.slice(0, 8)}.*boss_fork`, "s"), "and the first message says how to pick it up");
	assert.deepEqual(owedOf(branch(next), NEXT, Date.now()).map((o) => [o.id, o.from.id, o.native]), [["ask-1", "peer-9", false]], "the reply is owed by the new session, answered by a send to its asker");
	assert.deepEqual(readHolds(link, Date.now()).holds.map((h) => h.session), [NEXT]);
});

test("refused while anything of the session runs, and for a caller that is no plain main: nothing is scheduled", async (t) => {
	const cases: [string, (m: Agent) => void | Promise<void>, RegExp, Parameters<typeof main>[0]?][] = [
		["a monitor", (m) => m.emit("monitor:started", { monitorId: "1", command: "npm test" }), /monitor/],
		["a loop", () => {
			mkdirSync(join(homedir(), ".pi", "loops"), { recursive: true });
			writeFileSync(join(homedir(), ".pi", "loops", "loops-main-1.json"), JSON.stringify({ loops: [{ status: "active", expiresAt: Date.now() + 3600_000 }] }));
		}, /a loop is active/],
		["a watch", () => {}, /boss_watch watch runs/, { watches: [{ key: "w1", until: Date.now() + 3600_000 }] }],
		["a subagent", (m) => {
			const dir = mkdtempSync(join(tmpdir(), "psb-rotate-k-")), art = join(dir, "artifacts", "main1", "subagent-activity");
			mkdirSync(art, { recursive: true });
			writeFileSync(join(art, "kid1.json"), JSON.stringify({ phase: "working" }));
			world.herdr.pane(m.pane).agent_session = { value: join(dir, "main_main1.jsonl") };
			world.herdr.addTab("wA:t55", "kid", "wA:p55");
			Object.assign(world.herdr.pane("wA:p55"), { agent: "pi", agent_session: { value: join(dir, "kid_kid1.jsonl") }, agent_status: "working" });
		}, /subagent is running/],
		["a train step", (m) => void m.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "car MP-1", status: "in_progress", metadata: { sb: { kind: "car", name: "MP-1" } } }] } }), /train step #1/],
		["a queued message", (m) => void (m.pending = true), /queue/],
		["a main that handed over", () => {}, /handed over/, { entries: [{ customType: ENTRY, data: { successor: { pane: "wA:p9", tab: "wA:t9", at: 1, main: "succ-1" } } }] }],
		["a successor that has not told its old main", () => {}, /call_peer/, { entries: [{ customType: ENTRY, data: { handoverFrom: "old-1" } }] }],
	];
	for (const [what, arrange, why, o] of cases) await t.test(what, async () => {
		const { m, handoff, runtime } = await main(o);
		await arrange(m);
		await assert.rejects(m.tool("boss_rotate", { handoff, reason: "rotate" }), (e: Error) => /^Not rotated/.test(e.message) && why.test(e.message));
		assert.deepEqual(m.userSent, [], "nothing handed to pi");
		assert.deepEqual(runtime.calls, []);
		assert.equal(m.stopped, false);
		rmSync(join(homedir(), ".pi", "loops"), { recursive: true, force: true });
		await world.stopAll();
		world = new World();
	});
});

test('rotation: the offer precedes teardown, only a matching new-runtime claim spends it, even when the monitor starts last', async () => {
	const { m, handoff } = await main();
	m.entries.push({ customType: 'todo/v1', data: manual });
	m.emit('monitor:started', { monitorId: '1', command: 'must not repeat' });
	const calls = monitor(m, q => q.op === 'probe' ? active : adopted);
	let prepared = false, markedEarly = false;
	const claims: unknown[] = [];
	const runtime = piRuntime(m, { atCall: () => { prepared = calls.at(-1)?.op === 'prepare'; }, afterStart: next => {
		markedEarly = !!record(m.file!).handedOver || !!told(next).length;
		monitor(next, q => { claims.push({ ...q }); return adopted; });
	} });
	await rotate(m, { handoff, reason: 'rotate' });
	const next = runtime.next()!;
	assert.equal(prepared, true);
	assert.equal(markedEarly, false);
	assert.deepEqual(calls.filter(q => q.op !== 'probe'), [{ v: 1, mode: 'rotate', op: 'prepare', from: m.id }]);
	assert.deepEqual(claims, [{ v: 1, mode: 'rotate', op: 'claim', from: m.id, to: NEXT, transferId }]);
	assert.equal(record(m.file!).handedOver?.to, NEXT);
	assert.match(told(next)[0]!.content, /manual.*#1/i);
	assert.match(told(next)[0]!.content, /custody confirmed/i);
	assert.doesNotMatch(told(next)[0]!.content, /recreate|re-arm.*monitors|must not repeat/i);
	await next.fire('resources_discover', { reason: 'reload' });
	assert.equal(claims.length, 1);
	assert.equal(told(next).length, 1);
});

for (const fail of ['cancel', 'failure'] as const) test(`rotation: ${fail} aborts the exact custody before reclaiming the tab`, async () => {
	const { m, handoff } = await main();
	const calls = monitor(m, q => q.op === 'probe' ? active : adopted);
	piRuntime(m, { cancel: fail === 'cancel', fail: fail === 'failure' });
	await rotate(m, { handoff, reason: 'rotate' });
	assert.deepEqual(calls.filter(q => q.op !== 'probe').map(q => [q.op, q.transferId, q.from, q.to]), [['prepare', undefined, m.id, undefined], ['abort', transferId, m.id, undefined]]);
	assert.equal(m.tokens.sb_role, 'main');
	assert.equal(record(m.file!).handedOver, undefined);
});

for (const reply of [undefined, { ok: true }, { ok: true, transferId: '354e8f04-84f2-4af2-b1f7-3b256156cc64' }]) test(`rotation: no matching claim (${JSON.stringify(reply)}) leaves the entry and recovery instructions, not a handover mark`, async () => {
	const { m, handoff } = await main();
	monitor(m, q => q.op === 'probe' ? active : adopted);
	const runtime = piRuntime(m, { afterStart: next => { monitor(next, () => reply); } });
	await rotate(m, { handoff, reason: 'rotate' });
	const next = runtime.next()!;
	assert.equal(record(m.file!).handedOver, undefined);
	assert.ok(!next.entries.some(e => e.customType === ENTRY && (e.data as { rotation?: unknown }).rotation === null));
	assert.match(told(next)[0]!.content, /unresolved.*main-1.*MonitorList.*LoopList/is);
	assert.match(told(next)[0]!.content, /recovery only.*do not direct work/i);
	assert.doesNotMatch(told(next)[0]!.content, /took over|recreate|custody confirmed/i);
});

test('a legacy monitor installation with no active work still allows rotation', async () => {
	const { m, handoff, runtime } = await main();
	m.tools.set('MonitorCreate', { ...m.tools.get('todo')!, name: 'MonitorCreate' });
	await rotate(m, { handoff, reason: 'rotate' });
	assert.equal(runtime.next()?.id, NEXT);
});

test('a claim refusal still delivers the handoff; the next turn retries the same custody once', async () => {
	const { m, handoff } = await main();
	m.entries.push({ customType: 'todo/v1', data: manual });
	monitor(m, q => q.op === 'probe' ? active : adopted);
	let count = 0;
	const runtime = piRuntime(m, { afterStart: next => { monitor(next, q => {
		assert.equal(q.transferId, transferId);
		return ++count === 1 ? { ok: false, unresolved: ['verify monitor #7'] } : adopted;
	}); } });
	await rotate(m, { handoff, reason: 'rotate' });
	const next = runtime.next()!;
	assert.match(told(next)[0]!.content, /verify monitor #7/);
	assert.ok(told(next)[0]!.content.includes(handoff));
	assert.match(told(next)[0]!.content, /"action":"import"/);
	assert.equal(record(m.file!).handedOver, undefined);
	await next.fire('turn_start');
	await next.fire('turn_start');
	assert.equal(count, 2);
	assert.equal(record(m.file!).handedOver?.to, NEXT);
	assert.equal(told(next).length, 1, 'a retry does not start another turn');
});

test('rotation: a reload cannot reproduce the first start; it does not promise a retry or drop unconfirmed custody', async () => {
	const { m, handoff } = await main();
	monitor(m, q => q.op === 'probe' ? active : adopted);
	let claims = 0;
	const runtime = piRuntime(m, { afterStart: next => { monitor(next, () => { claims++; return { ok: false, unresolved: ['destination guard missing'] }; }); } });
	await rotate(m, { handoff, reason: 'rotate' });
	const next = runtime.next()!;
	assert.equal(claims, 1);
	await next.fire('session_shutdown', { reason: 'reload' });
	next.notices.length = 0;
	await next.fire('session_start', { reason: 'reload' });
	await next.fire('resources_discover', { reason: 'reload' });
	await world.quiet();
	await next.fire('turn_start');
	const notice = next.notices.map(n => n.text).join(' ');
	assert.doesNotMatch(notice, /next turn retries/i);
	assert.match(notice, /unresolved.*main-1.*resume the original session.*unclaimed/i);
	assert.equal(claims, 1);
	assert.equal(told(next).length, 1);
	assert.equal(record(m.file!).handedOver, undefined);
	await assert.rejects(next.tool('boss_rotate', { handoff, reason: 'rotate' }), /unresolved handoff/i);
	await next.command('close');
	await world.quiet();
	assert.equal(next.stopped, false);
});

test('after a crash the original can abort its exact unclaimed rotation, not a fork or another session', async () => {
	const { m, handoff } = await main();
	monitor(m, q => q.op === 'probe' ? active : adopted);
	let saved = false;
	const runtime = piRuntime(m, { atCall: () => { saved = m.entries.some(e => e.customType === ENTRY && (e.data as { pendingRotation?: { transferId: string } }).pendingRotation?.transferId === transferId); } });
	await rotate(m, { handoff, reason: 'rotate' });
	assert.ok(saved, 'the source saved the id before newSession');
	await runtime.next()!.stop();
	for (const id of ['another', m.id]) {
		const original = world.agent({ id, pane: 'wA:p2', tab: 'wA:t2', entries: [...m.entries] });
		original.file = m.file;
		const calls = monitor(original, () => adopted);
		await original.start();
		await original.fire('resources_discover', { reason: 'startup' });
		assert.deepEqual(calls.filter(q => q.op === 'abort').map(q => q.transferId), id === m.id ? [transferId] : []);
		await original.stop();
	}
});

test('rotation: a refused or malformed prepare never resigns, and a watch still blocks transferable monitors', async () => {
	const watches: unknown[] = [{}];
	const { m, handoff, runtime } = await main({ watches });
	let reply: unknown = { ok: false, unresolved: ['monitor #7', 'loop #4'] };
	const calls = monitor(m, q => q.op === 'probe' ? active : reply);
	await assert.rejects(m.tool('boss_rotate', { handoff, reason: 'rotate' }), /watch/);
	assert.ok(!calls.some(q => q.op === 'prepare'));
	watches.length = 0;
	await rotate(m, { handoff, reason: 'rotate' });
	assert.deepEqual(runtime.calls, []);
	assert.match(told(m).at(-1)!.content, /monitor #7.*loop #4/);
	for (reply of [{ ok: true }, Promise.resolve(adopted), { ok: true, transferId: 'not-an-id' }]) {
		await rotate(m, { handoff, reason: 'rotate' });
		assert.deepEqual(runtime.calls, []);
	}
	assert.equal(m.tokens.sb_role, 'main');
});

test("a member, and a missing handoff or a reason that is no line, are refused", async () => {
	const { m, handoff } = await main();
	const member = world.agent({ id: "mem-1", pane: "wA:p2", tab: "wA:t1" });
	await member.start();
	await assert.rejects(member.tool("boss_rotate", { handoff, reason: "rotate" }), /Only a tab's main/);
	await assert.rejects(m.tool("boss_rotate", { handoff: join(dirname(handoff), "missing.md"), reason: "rotate" }), /does not exist/);
	await assert.rejects(m.tool("boss_rotate", { handoff, reason: " " }), /reason is required/);
	assert.deepEqual(m.userSent, []);
});

test("the team_work reminder fires before rotating: a call with the handoff that names a ticket not yet shown is refused with it, and the next call rotates", async () => {
	const { m, handoff, runtime } = await main({ teamWork: true });
	await m.call("todo", { action: "create", tasks: [{ subject: "implement", metadata: { ticket: "MP-123" } }, { subject: "local", metadata: { note: "see MP-999" } }] });
	await assert.rejects(m.tool("boss_rotate", { handoff, reason: "rotate" }), (e: Error) => /^Not rotated/.test(e.message) && /team_work handoff/.test(e.message) && /MP-123/.test(e.message) && !/MP-999/.test(e.message));
	assert.deepEqual(m.userSent, []);
	await rotate(m, { handoff, reason: "rotate" });
	assert.equal(runtime.next()?.tokens.sb_role, "main");
});

test("preparing with reason alone shows the reminder and schedules nothing; the call with the handoff then rotates at once", async () => {
	const { m, handoff, runtime } = await main({ teamWork: true });
	await m.call("todo", { action: "create", tasks: [{ subject: "implement", metadata: { ticket: "MP-123" } }] });
	const prepared = await m.tool("boss_rotate", { reason: "rotate" });
	assert.match(textOf(prepared), /MP-123.*no tracker post is needed/s);
	assert.match(textOf(prepared), /brief.*plan.*final decisions.*limits.*next.*todo #/is);
	assert.doesNotMatch(textOf(prepared), /anchor|last result|last words|replies you owe|write the handoff/i);
	assert.deepEqual(m.userSent, []);
	await rotate(m, { handoff, reason: "rotate" });
	assert.ok(runtime.next());
});

test("a failed rotation leaves the old session in charge: a refusal the command finds, a cancelled new session, and one that cannot start move nothing and tell the old session", async (t) => {
	const cases: [string, (m: Agent) => void, Parameters<typeof piRuntime>[1], RegExp, number][] = [
		["a monitor started after the call", (m) => m.emit("monitor:started", { monitorId: "1", command: "npm test" }), {}, /monitor/, 0],
		["a cancelled new session", () => {}, { cancel: true }, /cancel/, 1],
		["a new session that cannot start", () => {}, { fail: true }, /could not start/, 1],
	];
	for (const [what, arrange, o, why, calls] of cases) await t.test(what, async () => {
		const { m, handoff } = await main();
		await m.call("todo", { action: "create", tasks: [{ subject: "spec" }, { subject: "fork code", anchor: "npm test" }] });
		const fork = (await m.tool("boss_fork", { ids: [2], topic: { name: "fork", scope: "the fork code" }, why: "split" })).details as { id: string };
		const runtime = piRuntime(m, o);
		const result = await m.tool("boss_rotate", { handoff, reason: "rotate" });
		assert.match(textOf(result), /once this turn ends/);
		arrange(m);
		const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
		await m.commands.get(command!)!.handler(token!, ctxOf(m));
		await world.quiet();
		assert.equal(runtime.calls.length, calls);
		assert.equal(m.stopped, false, "the old session runs on");
		assert.equal(m.tokens.sb_role, "main", "as the tab's main");
		assert.equal(readTopic(topicsDir(world.stateDir), NEXT), undefined, "no topic for a session that never came");
		assert.equal(readFork(forksDir(world.stateDir), fork.id)!.source.id, "main-1", "the fork stays");
		assert.equal(record(m.file!).handedOver, undefined);
		const said = told(m);
		assert.equal(said.length, 1);
		assert.equal(said[0]!.triggerTurn, true, "its model hears it at once");
		assert.match(said[0]!.content, /did not happen/);
		assert.match(said[0]!.content, why);
		await world.stopAll();
		world = new World();
	});
});

test("a /sb-rotate the boss types, with no scheduled rotation or the wrong token, does nothing", async () => {
	const { m, handoff, runtime } = await main();
	await m.commands.get("sb-rotate")!.handler("", ctxOf(m));
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	await m.commands.get("sb-rotate")!.handler("not-the-token", ctxOf(m));
	assert.deepEqual(runtime.calls, []);
	assert.equal(m.stopped, false);
	assert.ok(m.notices.some((n) => /no rotation/i.test(n.text)));
});

test("a wait card raised before a rotation reaches the session the raiser rotated to; a plain handover's mark is not followed", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-rotate-w-")), slot = slotOf(root);
	const mark = (file: string, to: string, rotated: boolean) => {
		mkdirSync(dirname(recordPath(root, file)), { recursive: true });
		writeFileSync(recordPath(root, file), JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, at: 1, handedOver: { at: 2, to, ...(rotated ? { rotated: true } : {}) } }));
	};
	mark("/s/2026-11-30T00-00-00-000Z_main-1.jsonl", "main-2", true);
	mark("/s/2026-11-30T01-00-00-000Z_main-2.jsonl", "main-3", true);
	mark("/s/2026-11-30T00-00-00-000Z_main-7.jsonl", "main-8", false);
	assert.equal(rotatedTo(root, "main-1"), "main-3", "one rotation after another");
	assert.equal(rotatedTo(root, "main-7"), "main-7", "a handover is no rotation");
	assert.deepEqual(rotatedFrom(root, "main-3").sort(), ["main-1", "main-2"], "the cards a main raised before its rotations are its own to ask again");
	const checked = checkCard({ type: "action", from: "main-1", happened: "The key expired.", do: "Re-authorize it.", url: "https://login.tailscale.com/admin/machines", after: "The main tests it." }, { senders: new Set(["main-1"]), restates: () => undefined });
	assert.equal(checked.ok, true);
	const now = Date.now(), id = updateMemory(slot, "wA", now, (mem) => addCardWait(mem, now, "run-1", checked as Extract<typeof checked, { ok: true }>, { id: "main-1", name: "box watch", role: "main" })).value.id;
	const sent: string[] = [];
	const pressed = await pressRequest({ slot, now: () => now, log: { line() {}, hide() {} } as never, locale: "en", live: async (s) => s === "main-3", send: async (to) => (sent.push(to), { status: "sent" }), boss() {}, successor: (s) => rotatedTo(root, s) }, "wA", { op: "press", id, act: "done" });
	assert.equal(pressed.status, 200);
	assert.deepEqual(sent, ["main-3"]);
	assert.equal(existsSync(root), true);
});

test("F001: a member promoted in the gap keeps the tab: the new session's claim names its predecessor, the tab's owner refuses it, and the new session is told", async () => {
	const { m, moves, handoff } = await main();
	const mem = world.agent({ id: "mem-1", name: "helper", pane: "wA:p2", tab: "wA:t1" });
	await mem.start();
	const runtime = piRuntime(m, { moves, between: async () => (await mem.promote(), await world.quiet()) });
	await rotate(m, { handoff, reason: "rotate" });
	const next = runtime.next()!;
	assert.equal(mem.tokens.sb_role, "main", "the member that took the tab keeps it");
	assert.notEqual(next.tokens.sb_role, "main", "no forced promotion over another main");
	assert.match(told(next)[0]!.content, /could not make this session the tab's main/);
	assert.match(told(next)[0]!.content, /do not direct work/i);
	assert.doesNotMatch(told(next)[0]!.content, /took over|then go on|you may dispatch/i);
});

test('a new member can claim its verified rotation without displacing the main in its tab', async () => {
	const { m, handoff } = await main();
	monitor(m, q => q.op === 'probe' ? active : adopted);
	const mem = world.agent({ id: 'mem-1', pane: 'wA:p2', tab: 'wA:t1' });
	await mem.start();
	let claims = 0;
	const runtime = piRuntime(m, { between: async () => { await mem.promote(); await world.quiet(); }, afterStart: next => { monitor(next, () => { claims++; return adopted; }); } });
	await rotate(m, { handoff, reason: 'rotate' });
	assert.equal(claims, 1);
	assert.equal(mem.tokens.sb_role, 'main');
	assert.notEqual(runtime.next()!.tokens.sb_role, 'main');
	assert.match(told(runtime.next()!)[0]!.content, /call boss_promote/);
});

test("F001: a rotation entry for another tab proves nothing", async () => {
	const { rotationOf } = await import("../src/rotatestart.ts");
	const r = { from: "a", name: "n", file: "/f", pane: "wA:p1", tab: "wA:t1", at: 1000, prompt: "p" };
	assert.equal(rotationOf({ rotation: r }, { reason: "new", previousSessionFile: "/f" }, { paneId: "wA:p1", tabId: "wA:t1" }, 1000), r);
	assert.equal(rotationOf({ rotation: r }, { reason: "new", previousSessionFile: "/f" }, { paneId: "wA:p1", tabId: "wA:t2" }, 1000), undefined);
});

test("F002: the command runs every refusal again right before newSession: a handover completed after the schedule, and a handoff file deleted meanwhile, stop it", async (t) => {
	const cases: [string, (m: Agent, handoff: string) => Promise<void>, RegExp][] = [
		["a handover completed", async (m, handoff) => {
			world.autoMains();
			await m.tool("boss_handover", { handoff, reason: "a tab of its own after all" });
			await world.quiet();
		}, /handed over/],
		["the handoff file deleted", async (_m, handoff) => rmSync(handoff), /does not exist/],
	];
	for (const [what, arrange, why] of cases) await t.test(what, async () => {
		const { m, handoff, runtime } = await main();
		await m.tool("boss_rotate", { handoff, reason: "rotate" });
		await arrange(m, handoff);
		const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
		await m.commands.get(command!)!.handler(token!, ctxOf(m));
		await world.quiet();
		assert.deepEqual(runtime.calls, [], "pi was never asked for a new session");
		assert.equal(m.stopped, false);
		assert.match(told(m).at(-1)!.content, /did not happen/);
		assert.match(told(m).at(-1)!.content, why);
		await world.stopAll();
		world = new World();
	});
});

test("F003: the todo list the new session imports is the one at the turn's end, not the one at the call", async () => {
	const { m, handoff, runtime } = await main();
	await m.call("todo", { action: "create", tasks: [{ subject: "spec" }, { subject: "code" }] });
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	// Later in the same turn, after the call.
	await m.call("todo", { action: "update", id: 2, status: "completed" });
	await m.call("todo", { action: "create", tasks: [{ subject: "follow-up" }] });
	const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
	await m.commands.get(command!)!.handler(token!, ctxOf(m));
	await world.quiet();
	const path = handoff.replace(/\.md$/, ".todos.json");
	assert.ok(told(runtime.next()!)[0]!.content.includes(JSON.stringify({ action: "import", path })));
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).tasks.map((x: { subject: string; status: string }) => [x.subject, x.status]), [["spec", "pending"], ["code", "completed"], ["follow-up", "pending"]]);
});

test("F004: a record marked rotated is lineage only: never the tab's main record, never held, never a restore's", async () => {
	const { createRoles } = await import("../src/roles.ts");
	const root = mkdtempSync(join(tmpdir(), "psb-rotate-r-")), old = "/s/2026-11-30T00-00-00-000Z_main-1.jsonl", now = "/s/2026-11-30T01-00-00-000Z_main-2.jsonl";
	const put = (file: string, rec: Record<string, unknown>) => (mkdirSync(dirname(recordPath(root, file)), { recursive: true }), writeFileSync(recordPath(root, file), JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", terminal: "term-1", file, ...rec })));
	put(now, { at: 100 });
	put(old, { at: 200, handedOver: { at: 150, to: "main-2", rotated: true } }); // newer by its own clock: a rotation's mark must still not win the tab
	const kit = (file: string) => ({ cfg: { now: () => 300 }, s: { file, at: { paneId: "wA:p1", tabId: "wA:t1", workspaceId: "wA" }, saved: {} }, guiDir: root, tell() {} }) as never;
	assert.equal(createRoles(kit(now)).mainOf("wA:t1", "wA")?.file, now, "the tab's main record is the live one");
	const here = { paneId: "wA:p1", tabId: "wA:t1", workspaceId: "wA", terminalId: "term-2" };
	assert.equal(createRoles(kit(now)).held(here), "main", "the rotated-into session takes its pane back after a restore");
	assert.equal(createRoles(kit(old)).held(here), undefined, "the session that rotated away never does");
	assert.equal(createRoles(kit(old)).claimed(here), undefined);
	assert.equal(rotatedTo(root, "main-1"), "main-2", "and the mark still leads its wait cards on");
});

test("F005: forks pass to the new session only when, under the fork's lock, the record is still there, not imported, and still the old main's; only those rewritten are reported", async () => {
	const { advanceFork, dropFork } = await import("../src/fork.ts");
	const { m, handoff, runtime } = await main();
	await m.call("todo", { action: "create", tasks: [{ subject: "spec" }, { subject: "a" }, { subject: "b" }, { subject: "c" }, { subject: "d" }] });
	const fork = async (id: number) => ((await m.tool("boss_fork", { ids: [id], topic: { name: `fork ${id}`, scope: "the fork code" }, why: "split" })).details as { id: string }).id;
	const [imported, gone, theirs, kept] = [await fork(2), await fork(3), await fork(4), await fork(5)];
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	// Between the call and the command: one fork's main imported it, one record was removed, one changed owner.
	advanceFork(forksDir(world.stateDir), imported, "imported", { imported: { at: Date.now(), ids: [{ from: 2, to: 1 }] } });
	dropFork(forksDir(world.stateDir), gone);
	const t = readFork(forksDir(world.stateDir), theirs)!;
	advanceFork(forksDir(world.stateDir), theirs, t.step, { source: { ...t.source, id: "someone-else" } });
	const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
	await m.commands.get(command!)!.handler(token!, ctxOf(m));
	await world.quiet();
	const dir = forksDir(world.stateDir), first = told(runtime.next()!)[0]!.content;
	assert.equal(readFork(dir, imported)!.source.id, "main-1", "an imported fork is not rewritten");
	assert.equal(readFork(dir, gone), undefined, "a removed record is not written back");
	assert.equal(readFork(dir, theirs)!.source.id, "someone-else", "another main's fork stays its own");
	assert.equal(readFork(dir, kept)!.source.id, NEXT);
	assert.ok(first.includes(`fork ${kept}`), "the one rewritten is reported");
	for (const id of [imported, gone, theirs]) assert.ok(!first.includes(`fork ${id} (todos`), `fork ${id.slice(0, 8)} is not reported as taken`);
});

test("R2-F002: the async probes run first and every sync blocker is read after them: a monitor started while the command's probe waits stops the rotation", async () => {
	let hold: Promise<void> | undefined, release: () => void = () => {};
	const { m, handoff, runtime } = await main({ gate: () => hold });
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	hold = new Promise<void>((r) => (release = r)); // the command's probe of the watch list waits here
	const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
	const running = m.commands.get(command!)!.handler(token!, ctxOf(m));
	await new Promise((r) => setTimeout(r, 10));
	m.emit("monitor:started", { monitorId: "7", command: "npm test" });
	release();
	await running;
	await world.quiet();
	assert.deepEqual(runtime.calls, [], "pi was never asked for a new session");
	assert.match(told(m).at(-1)!.content, /did not happen.*monitor/s);
});

test("R3: the old main steps down before newSession, so its id still listed live after the teardown does not hold the tab, and the new session's ordinary claim takes it", async () => {
	const { m, moves, handoff } = await main();
	const recorded = () => ([...world.broker.states.values()].map((st) => (st.payload as { main?: string }).main));
	let atCall: (string | undefined)[] = [];
	const runtime = piRuntime(m, { moves, linger: true, atCall: () => void (atCall = recorded()) });
	await rotate(m, { handoff, reason: "rotate" });
	const next = runtime.next()!;
	assert.equal(atCall.includes("main-1"), false, "no tab record names the old main when pi is asked for the new session");
	assert.ok((await world.broker.sessionList()).some((x) => x.id === "main-1"), "the old id is still listed");
	assert.equal(next.tokens.sb_role, "main", "the new session is the tab's main");
	assert.equal(told(next).length, 1);
});

test("R3: a live main is never replaced: a member that claims naming the main as the predecessor it succeeds stays a member", async () => {
	const { m } = await main();
	const mem = world.agent({ id: "mem-1", name: "helper", pane: "wA:p2", tab: "wA:t1" });
	await mem.start();
	const ns = [...world.broker.states.keys()][0]!;
	const owner = world.broker.owners.get(ns)!, peer = world.broker.sessions.get(owner)!;
	peer.regs.get(ns)!.onEvent({ type: "message", fromSessionId: "mem-1", owner: { sessionId: owner }, payload: { type: "claim", succeeds: "main-1", nonce: "forged" } });
	await world.quiet();
	assert.equal(m.tokens.sb_role, "main");
	assert.notEqual(mem.tokens.sb_role, "main");
});

/** A member that joined the tab first: it owns the tab channel, so the main's resign and claims go to it as messages. */
const owningMember = () => async () => void (await world.agent({ id: "mem-0", name: "owner", pane: "wA:p2", tab: "wA:t1" }).start());

test("R4-F008: a rollback trusts no snapshot from before the step-down: it waits for the owner's ack, then claims, and reports what the claim got", async () => {
	const { m, handoff } = await main({ before: owningMember() });
	assert.equal(world.broker.owners.get([...world.broker.states.keys()][0]!), "mem-0");
	assert.equal(m.tokens.sb_role, "main");
	piRuntime(m, { cancel: true });
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
	world.broker.hold = (from) => from === "main-1"; // the step-down is slow to reach the owner: pi cancels the new session first
	const running = m.commands.get(command!)!.handler(token!, ctxOf(m));
	await new Promise((r) => setTimeout(r, 40));
	world.broker.release();
	await running;
	await world.quiet();
	const mine = world.broker.published.filter((x) => x.from === "main-1").map((x) => (x.payload as { type?: string }).type);
	assert.deepEqual(mine.slice(-2), ["resign", "claim"], "the step-down, then a claim of its own");
	assert.equal(m.tokens.sb_role, "main", "main again, through that claim");
	assert.match(told(m).at(-1)!.content, /did not happen.*stays the tab's main/s);
});

test("R4-F009: a step-down that throws before the switch is rolled back as any stop before pi's teardown: no newSession, the main claims its tab again and is told", async () => {
	const { m, handoff } = await main({ before: owningMember() });
	const runtime = piRuntime(m, {});
	await m.tool("boss_rotate", { handoff, reason: "rotate" });
	const [command, token] = String(m.userSent.at(-1)!.content).slice(1).split(" ");
	// The resign message cannot be sent: publish throws, once.
	world.broker.hold = (_from, payload) => {
		if ((payload as { type?: string }).type !== "resign") return false;
		world.broker.hold = undefined;
		throw new Error("Intercom is not connected");
	};
	await m.commands.get(command!)!.handler(token!, ctxOf(m));
	await world.quiet();
	assert.deepEqual(runtime.calls, [], "pi was never asked for a new session");
	assert.equal(m.tokens.sb_role, "main");
	assert.match(told(m).at(-1)!.content, /did not happen: this main could not step down.*stays the tab's main/s);
});

test("on an unattended device a successor that pi started on another model than settings.json names reads it in its first message; the old pi process knows only the models of its start (boss 2026-12-25)", async () => {
	for (const unattended of [true, false]) {
		const { m, handoff } = await main(), agentDir = mkdtempSync(join(tmpdir(), "psb-rotate-a-"));
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "acme", defaultModel: "big-2" }));
		const link = { home: "/", policy: { path: "/etc/straw-link/policy.json", uid: 1000, stat: () => ({ uid: 0, symlink: false }), writable: () => false, read: () => JSON.stringify({ unattended }) } } as never;
		const runtime = piRuntime(m, { options: { env: { PI_CODING_AGENT_DIR: agentDir }, deps: { link } }, ctx: { model: { provider: "acme", id: "small-1" }, modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true } } });
		await rotate(m, { handoff, reason: "the topic ended" });
		const [first, ...more] = told(runtime.next()!);
		assert.deepEqual(more, []);
		if (unattended) assert.match(first!.content, /^[^\n]*\nsb: you run on acme\/small-1, not on acme\/big-2, the model this main should have: the pi of this pane does not know that model\. Your tower is told\..*\nStraw Boss: box watch/);
		else assert.doesNotMatch(first!.content, /you run on/);
		await world.stopAll();
		world = new World();
	}
});

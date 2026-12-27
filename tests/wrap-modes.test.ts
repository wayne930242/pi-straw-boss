import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { claimable, storeDirFor } from "@weihung1017/work-store";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { writeCarry } from "../src/carry.ts";
import { terminalOnlyOpts } from "../src/intercept.ts";
import { claimItem, openPool, postItem, storeOf } from "../src/pool/store.ts";
import { reserveTicket } from "../src/pool/tickets.ts";
import { ledgerOfBranch } from "../src/todo/replay.ts";
import { until, World } from "./fakes.ts";
import { attachLedger, type Task } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

let world = new World();
const stop = async () => { await world.stopAll(); world = new World(); };
afterEach(stop);
const now = Date.parse("2031-02-03T04:05:06Z");
const mixed = (): Task[] => [
	{ id: 1, uid: "t_aaaaaaaaaa", subject: "Private draft", status: "pending", owner: "former worker", metadata: { herdr: { id: "old", pane: "gone" } } },
	Object.assign({ id: 2, uid: "t_bbbbbbbbbb", subject: "Private review", status: "in_progress" as const, metadata: { waitsOn: "Private reply", until: "2032-02-01" } },
		{ check: { commands: ["private-check"] }, evidence: [{ command: "private-check", result: "pass", at: new Date(now).toISOString() }] }),
	{ id: 3, uid: "t_cccccccccc", subject: "Private follow-up", status: "pending", blockedBy: [2], metadata: { waitsOn: "todo:t_aaaaaaaaaa todo:abcd1234#2" } },
];
const text = (r: { content: { type: string; text?: string }[] }) => r.content.map(c => c.text).join("\n");
const error = (e: Error) => e.message;
async function rig(tasks = mixed(), auto = true, project = repos().sb, entries?: { customType: string; data: unknown }[]) {
	const state = world.stateDir, store = storeOf(project);
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "abcd1234-main", pane: "wA:p1", tab: "wA:t1", ui: true, entries, deps: { now: () => now } });
	a.cwd = project; a.file = join(state, `date_${a.id}.jsonl`);
	const ledger = attachLedger(a, join(state, "moves")), control = { calls: 0, after: (_path: string) => {} };
	a.on("todo:move-capable", req => { Object.assign(req as object, { out: true }); });
	a.on("todo:move", raw => {
		const req = raw as { sessionId: string; expected: Task[]; ids: number[]; to: string; out?: Promise<unknown> };
		req.out = (async () => {
			control.calls++;
			assert.equal(req.sessionId, a.id); assert.deepEqual(req.expected, ledger.state.tasks);
			const r = await a.tool("todo", { action: "move", ids: req.ids, to: req.to });
			const { movePath, error } = r.details as { movePath?: string; error?: string };
			if (!movePath) return { ok: false, refusal: error };
			control.after(movePath); return { ok: true, movePath };
		})();
	});
	await a.start(); await a.promote();
	const reset = (list: Task[]) => {
		const nextId = Math.max(0, ...list.map(t => t.id)) + 1;
		Object.assign(ledger.state, { tasks: structuredClone(list), nextId });
		a.entries.push({ customType: "todo/v1", data: { v: 1, sessionId: a.id, tasks: structuredClone(list), nextId } });
	};
	reset(tasks);
	const away = () => writeFileSync(join(state, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date(now).toISOString(), by: { via: "pi", name: "test" } })));
	if (auto) away();
	const tool = (mode: string, summary = "First\n batch.") => a.tool("boss_wrap", { mode, summary });
	const reports = () => world.broker.delivered.filter(d => d.from === a.id && d.message.includes("wrapped up")).map(d => d.message);
	const notice = () => a.notices.at(-1)?.text ?? "";
	const dialog = async (n: number) => { await until(() => a.dialogs.length > n, `dialog ${n}: ${notice()}`); return a.dialogs[n]!; };
	const clean = () => { assert.equal(a.stopped, false); assert.equal(control.calls, 0); assert.deepEqual(reports(), []); assert.equal(existsSync(storeDirFor(project).dir), false); };
	return { a, ledger, store, state, project, reset, away, control, tool, reports, notice, dialog, clean };
}

for (const outcome of ['stop', 'error', 'new message during the final read']) test(`save waits for the answer before moving a live batch: ${outcome}`, async () => {
	const w = await rig(mixed(), false), { a } = w;
	a.idle = false; await a.fire('agent_start');
	a.transcript.push({ type: 'message', message: { role: 'user', content: 'Save my list and wrap up.' } });
	const tool = w.tool('save'); (await w.dialog(0)).settle(true);
	assert.match(text(await tool), /after.*answer/); w.clean();
	a.transcript.push({ type: 'message', message: { role: 'assistant', content: [], stopReason: outcome === 'error' ? 'error' : 'stop' } });
	if (outcome.startsWith('new')) a.on('todo:move-capable', () => { a.transcript.push({ type: 'message', message: { role: 'user', content: 'Wait.' } }); });
	a.idle = true; await a.fire('agent_settled');
	await until(() => a.stopped || a.sent.some(m => m.customType === 'straw-boss-close-refused'), 'save after the answer');
	if (outcome !== 'stop') w.clean();
	else { assert.equal(w.control.calls, 1, w.notice()); assert.equal(w.reports().length, 1, w.notice()); assert.equal(a.stopped, true); }
});

test("command completion, busy, unknown and Escape never select a default or start a turn", async () => {
	const w = await rig(), { a } = w;
	assert.deepEqual(a.commands.get("boss")!.getArgumentCompletions!("wrap")?.map(i => i.value), ["wrap", "wrap save", "wrap leave"]);
	assert.match(JSON.stringify(a.tools.get("boss_wrap")!.parameters), /mode.*save.*leave/);
	await a.command("wrap later"); assert.match(w.notice(), /wrap.*save.*leave/i);
	a.idle = false; await a.command("wrap"); assert.match(w.notice(), /turn|busy/i); assert.equal(a.dialogs.length, 0); assert.equal(a.aborted, 0);
	a.idle = true; const result = a.command("wrap"), choice = await w.dialog(0);
	assert.equal(choice.kind, "select"); assert.match(String(choice.second), /save.*leave/i); choice.settle(undefined); await result;
	assert.equal(a.dialogs.length, 1); assert.deepEqual(a.userSent, []); w.clean();
});

test("mode requires a summary on the tool, excludes backlog, and cannot expand the legacy preview", async () => {
	const w = await rig();
	await assert.rejects(w.a.tool("boss_wrap", { summary: "ok", mode: "save", backlog: "preview" }), /mode.*backlog|backlog.*mode/);
	await assert.rejects(w.tool("maybe"), /mode|save.*leave/);
	await assert.rejects(w.tool("leave", "  "), /summary/); await assert.rejects(w.tool("save", "x".repeat(801)), /summary/);
	await assert.rejects(w.a.tool("boss_wrap", { summary: "ok" }), /open todos/);
	assert.match(text(await w.a.tool("boss_wrap", { summary: "ok", backlog: "preview" })), /ready work/); w.clean();
});

for (const entry of ["command", "tool"]) for (const mode of ["save", "leave"]) test(`${entry} ${mode} preserves the whole batch; only the local confirmation contains task text`, async () => {
	const w = await rig(mixed(), false), { a, store } = w;
	if (mode === "leave") a.bus.delete("todo:move-capable");
	const result = entry === "command" ? a.command("wrap") : w.tool(mode).then(text, error);
	if (entry === "command") {
		const menu = await w.dialog(0); menu.settle((menu.second as string[]).find(x => x.toLowerCase().includes(mode)));
	}
	const confirm = await w.dialog(entry === "command" ? 1 : 0);
	assert.equal(confirm.kind, "confirm"); assert.deepEqual({ ...confirm.opts, signal: undefined }, { ...terminalOnlyOpts(), signal: undefined }); assert.match(String(confirm.second), mode === "save" ? /local ttt backlog/i : /conversation/i);
	for (const t of mixed()) assert.ok(String(confirm.second).includes(t.subject));
	confirm.settle(true); const reply = await result;
	assert.equal(w.reports().length, 1, reply ?? w.notice()); const report = w.reports()[0]!;
	assert.match(report, /3 unfinished/); assert.match(report, mode === "save" ? /local ttt backlog/i : /conversation/i); assert.doesNotMatch(report, /private/i);
	if (entry === "tool") {
		assert.match(report, /First batch\./); assert.match(reply ?? "", /end your turn now/i);
	} else {
		assert.match(w.notice(), /wrapped up/i); assert.doesNotMatch(w.notice(), /your turn|this turn/i);
	}
	await until(() => world.gone.has(a.id), "wrapped");
	if (mode === "leave") {
		assert.doesNotMatch(report, /p_[a-z2-7]{10}/); assert.equal(w.control.calls, 0); assert.equal(existsSync(storeDirFor(w.project).dir), false);
		const entries = structuredClone(a.entries); await stop();
		const reopened = world.agent({ id: a.id, pane: a.pane, tab: "wA:t1", entries }); reopened.cwd = w.project; reopened.file = a.file; await reopened.start();
		assert.deepEqual(ledgerOfBranch(reopened.entries.map(e => ({ type: "custom", ...e })))?.tasks, mixed());
	} else {
		assert.equal(w.control.calls, 1); const rows = store.list({ reach: true }).records.sort((a, b) => a.alias.localeCompare(b.alias)); assert.equal(rows.length, 3);
		for (const [i, row] of rows.entries()) {
			assert.deepEqual(row.ext?.sb?.backlog, { v: 1, project: w.project, session: a.id, task: mixed()[i] });
			assert.equal(row.remote, undefined); assert.equal(claimable(row, { now, link: () => "landed" }), false);
			assert.equal(w.ledger.state.tasks[i]?.moved?.status, mixed()[i]?.status);
		}
		assert.deepEqual(new Set(rows[2]!.local.waits), new Set(rows.slice(0, 2).map(r => `item:${r.uid}`)));
	}
});

for (const mode of ["save", "leave"]) {
	test(`${mode} empty: no move capability or store needed`, async () => {
		const w = await rig([]); w.a.bus.delete("todo:move-capable"); await w.a.command(`wrap ${mode}`);
		assert.match(w.reports()[0] ?? "", /0 unfinished/, w.notice()); assert.equal(w.control.calls, 0); assert.equal(w.store.info(), undefined);
		await until(() => world.gone.has(w.a.id), "empty wrap");
	});
	test(`${mode} checks ownership beyond the board, live children, current owed replies and carry records`, async () => {
		const w = await rig(), { a } = w;
		const old = Array.from({ length: 510 }, (_, i): Task => ({ id: i + 1, status: "completed", subject: "old" }));
		for (const [metadata, pattern] of [[{ pool: {} }, /pool/], [{ dispatch: {} }, /dispatch|reach/], [{ train: {} }, /train/], [{ sb: {} }, /train/], [{ reach: {} }, /reach/], [{ cwd: repos().ttt }, /project/], [{ boundBranch: { repo: repos().ttt } }, /project/], [{ ticket: "EX-1" }, /ticket/], [{ herdr: { id: "live", pane: "wA:p9" } }, /still runs/]] as const) {
			w.reset([...old, { ...mixed()[0]!, id: 511, metadata }]); await assert.rejects(w.tool(mode), pattern); w.clean();
		}
		w.reset([]); a.transcript.push({ type: "custom_message", customType: "intercom_message", details: { from: { id: "other" }, message: { id: "q1", expectsReply: true, timestamp: now } } });
		await assert.rejects(w.tool(mode), /reply|replies|owe/i); a.transcript.pop();
		writeCarry(w.state, a.id, { from: "other", at: now, todosPath: "handoff" }); await assert.rejects(w.tool(mode), /handoff|carry|import/i); w.clean();
	});
	test(`${mode} cannot leave an actual claim behind even before its todo was imported`, async () => {
		const w = await rig([]), key = openPool(w.state, w.project);
		const item = postItem(w.state, { project: w.project, by: "boss", now, task: { subject: "claimed" } });
		assert.ok("file" in claimItem(w.state, key, item.id, { by: w.a.id, now }));
		await assert.rejects(w.tool(mode), /claim/i); assert.deepEqual(w.reports(), []);
	});
	test(`${mode} does not abandon a ticket reservation`, async () => {
		const w = await rig([]); assert.ok("key" in reserveTicket(w.state, { cwd: w.project, ticket: "EX-3", session: w.a.id, now }));
		await assert.rejects(w.tool(mode), /ticket|claim/i); assert.deepEqual(w.reports(), []);
	});
	test(`${mode} refuses a changed snapshot and honors no even as auto starts`, async () => {
		const w = await rig(mixed(), false), first = w.a.command(`wrap ${mode} My summary.`), dialog = await w.dialog(0);
		w.reset(mixed().slice(0, 2)); dialog.settle(true); await first; assert.match(w.notice(), /stale|changed/i); w.clean();
		const second = w.tool(mode).then(text, error), next = await w.dialog(1); w.away(); next.settle(false); await second; w.clean();
	});
}

test("a linked worktree and its main checkout share one backlog, with no new pool offer", async () => {
	const { wt, sb } = repos(), tasks = mixed(); tasks[0]!.metadata = { cwd: sb, boundBranch: { repo: join(sb, ".git"), worktree: wt, ref: "feat-x" } };
	const w = await rig(tasks, true, wt);
	await w.a.command("wrap save"); assert.match(w.reports()[0] ?? "", /3 unfinished/, w.notice());
	assert.equal(storeOf(sb).list().records.length, 3); assert.equal(storeOf(sb).info()?.root, sb);
	await until(() => world.gone.has(w.a.id), "worktree wrap");
});

test("refuse an unreadable ledger; an empty branch confirmed on restore needs neither a checkpoint nor a move", async () => {
	const w = await rig(); w.a.entries.pop(); w.a.bus.delete("todo:move-capable");
	await assert.rejects(w.tool("leave"), /ledger/); w.clean();
	w.a.emit("todo:changed", { v: 1, sessionId: w.a.id, tasks: [] });
	await w.a.command("wrap save"); assert.match(w.reports()[0] ?? "", /0 unfinished/, w.notice());
	assert.equal(w.store.info(), undefined); await until(() => world.gone.has(w.a.id), "fresh wrap");
});

test("abort, a second invocation, a newly busy turn and a newly owed reply cannot consume approval", async () => {
	const w = await rig(mixed(), false), abort = new AbortController();
	const first = w.a.tool("boss_wrap", { mode: "save", summary: "A" }, { signal: abort.signal }).then(text, error);
	const dialog = await w.dialog(0); await assert.rejects(w.tool("leave"), /progress/);
	abort.abort(); dialog.settle(true); await first; w.clean();
	const second = w.a.command("wrap save"), busy = await w.dialog(1); w.a.idle = false; busy.settle(true);
	await second; assert.match(w.notice(), /turn/); w.clean(); w.a.idle = true;
	const third = w.a.command("wrap leave"), owed = await w.dialog(2);
	w.a.transcript.push({ type: "custom_message", customType: "intercom_message", details: { from: { id: "other" }, message: { id: "new", expectsReply: true, timestamp: now } } });
	owed.settle(true); await third; assert.match(w.notice(), /owe|reply/); w.clean();
});

test("save refuses a crossing or cycle before writing, leave preserves a settled edge", async () => {
	const list = mixed(); list[1]!.status = "completed";
	const w = await rig(list); await assert.rejects(w.tool("save"), /outside the move/); w.clean();
	const cycle = mixed(); cycle[0]!.blockedBy = [3]; w.reset(cycle); await assert.rejects(w.tool("save"), /cycle/); w.clean();
	w.reset(list); await w.a.command("wrap leave Sent   the quote.");
	assert.match(w.reports()[0] ?? "", /Sent the quote\./); assert.deepEqual(w.ledger.state.tasks, list); await until(() => world.gone.has(w.a.id), "left in place");
});

test("auto still needs one confirmation for unclaimed posts, including the affected todos", async () => {
	const w = await rig(), post = postItem(w.state, { project: w.project, by: `session:${w.a.id}`, now, task: { subject: "Loose end" } });
	const result = w.a.command("wrap leave"), confirm = await w.dialog(0);
	assert.ok(String(confirm.second).includes(post.id)); assert.match(String(confirm.second), /Private draft/); confirm.settle(false); await result;
	assert.equal(w.a.dialogs.length, 1); assert.deepEqual(w.reports(), []);
	assert.match(w.notice(), /nothing closed/i); assert.doesNotMatch(w.notice(), /the boss|do nothing more/i);
});

test("partial save blocks leave, preserves saved rows and retries a changed unsaved task under a new approval", async t => {
	const w = await rig(), create = w.store.create.bind(w.store); let calls = 0;
	const mock = t.mock.method(w.store, "create", (...args: Parameters<typeof create>) => { if (++calls === 3) throw new Error("disk full"); return create(...args); });
	await w.a.command("wrap save"); mock.mock.restore(); assert.match(w.notice(), /disk full/); assert.match(w.notice(), /#1.*#2/);
	const saved = w.store.list().records; assert.equal(saved.length, 2); assert.deepEqual(w.ledger.state.tasks, mixed());
	await assert.rejects(w.tool("leave"), /partial|transfer|recover/i);
	const changed = mixed(); changed[0]!.subject = "changed"; w.reset(changed); await assert.rejects(w.tool("save"), /conflict/);
	const next = mixed(); next[2]!.subject = "revised"; w.reset(next); await w.a.command("wrap save");
	for (const row of saved) assert.deepEqual(w.store.get(row.uid), row);
	assert.equal(w.store.list().records.length, 3); assert.equal(w.reports().length, 1); await until(() => world.gone.has(w.a.id), "retried");
});

test("queue after commit: rebuild default count on restart; refuse a changed summary and bad receipt", async () => {
	const w = await rig(); w.control.after = () => { w.a.pending = true; };
	await w.a.command("wrap save"); assert.match(w.notice(), /saved|committed/i); assert.match(w.notice(), /queue/); assert.deepEqual(w.reports(), []);
	const moved = w.ledger.state.tasks; await stop(); const next = await rig(moved, true, w.project);
	await assert.rejects(next.tool("save", "different"), /stale|summary/);
	next.control.after = path => writeFileSync(path, "{}"); await next.a.command("wrap save"); assert.match(next.notice(), /receipt|move/i); assert.deepEqual(next.reports(), []);
	next.control.after = () => {}; await next.a.command("wrap save"); assert.match(next.reports()[0] ?? "", /3 unfinished/, next.notice());
	assert.deepEqual(next.ledger.state.tasks, moved); assert.equal(next.store.list().records.length, 3); await until(() => world.gone.has(next.a.id), "recovered");
});

for (const entry of ["command", "tool"]) test(`${entry} leave cannot hide a committed save after the tower refused its milestone`, async () => {
	const w = await rig(), save = () => entry === "command" ? w.tool("save") : w.a.command("wrap save");
	world.broker.failing.add("tower-wA"); await save(); world.broker.failing.clear();
	const moved = structuredClone(w.ledger.state.tasks), rows = w.store.list().records;
	assert.equal(rows.length, 3); assert.ok(moved.every(t => t.moved)); assert.deepEqual(w.reports(), []);
	if (entry === "command") {
		await w.a.command("wrap leave"); assert.match(w.notice(), /retry.*save/i);
	} else await assert.rejects(w.tool("leave"), /retry.*save/i);
	assert.equal(w.a.stopped, false); assert.deepEqual(w.reports(), []); assert.equal(w.control.calls, 1);
	await save(); assert.equal(w.reports().length, 1); assert.match(w.reports()[0]!, /local ttt backlog: 3 unfinished/i);
	assert.deepEqual(w.ledger.state.tasks, moved); assert.equal(w.ledger.changes.filter(c => c.op === "move").length, 1);
	for (const row of rows) assert.deepEqual(w.store.get(row.uid), row);
	await until(() => world.gone.has(w.a.id), "recovered save");
});

for (const mode of ["leave", "save"]) for (const later of [false, true]) test(`${mode} after reopening a reported save counts zero unfinished todos (later work: ${later})`, async () => {
	const w = await rig(); await w.a.command("wrap save");
	await until(() => world.gone.has(w.a.id), "saved");
	const entries = structuredClone(w.a.entries), tasks = structuredClone(w.ledger.state.tasks), rows = w.store.list().records;
	await stop(); const next = await rig(tasks, true, w.project, entries);
	next.a.bus.delete("todo:move-capable");
	if (later) {
		await next.a.fire("agent_start");
		await next.a.tool("todo", { action: "create", subject: "Later" });
		await next.a.tool("todo", { action: "update", id: 4, status: "completed" });
		assert.equal(next.ledger.state.tasks[3]?.status, "completed");
	}
	if (later) await next.tool(mode, "New summary."); else await next.a.command(`wrap ${mode}`);
	assert.equal(next.reports().length, 1, next.notice()); assert.match(next.reports()[0]!, /0 unfinished/);
	assert.doesNotMatch(next.reports()[0]!, /p_[a-z2-7]{10}/); assert.equal(next.control.calls, 0);
	assert.deepEqual(next.store.list().records, rows); await until(() => world.gone.has(next.a.id), "empty wrap after save");
});

test("only the exact save on this branch counts as reported, not a generic wrap mark", async () => {
	const w = await rig(); await w.tool("save"); await until(() => world.gone.has(w.a.id), "saved");
	const entries = structuredClone(w.a.entries), tasks = structuredClone(w.ledger.state.tasks);
	const receipt = entries.find(e => e.customType === "straw-boss" && (e.data as { reportedSave?: unknown })?.reportedSave)!;
	const { moveId, from, to } = tasks[0]!.moved!;
	assert.deepEqual(receipt.data, { reportedSave: { moveId, from, to } });
	await stop(); const next = await rig(tasks, true, w.project, entries.filter(e => e !== receipt));
	for (const changes of [{ moveId: "other" }, { from: "other" }, { to: "other" }]) {
		next.a.entries.push({ ...receipt, data: { reportedSave: { moveId, from, to, ...changes } } });
		await assert.rejects(next.tool("leave"), /retry.*save/i);
	}
	assert.equal(next.control.calls, 0); assert.deepEqual(next.reports(), []);
});

test("an earlier accepted move cannot conceal a later refused save", async () => {
	const w = await rig(); await w.a.command("wrap save"); await until(() => world.gone.has(w.a.id), "saved");
	const entries = structuredClone(w.a.entries), tasks = structuredClone(w.ledger.state.tasks);
	await stop(); const next = await rig([...tasks, { id: 4, uid: "t_dddddddddd", subject: "Later", status: "pending" }], true, w.project, entries);
	world.broker.failing.add("tower-wA"); await next.a.command("wrap save"); world.broker.failing.clear();
	assert.match(next.notice(), /saved/i); await assert.rejects(next.tool("leave"), /retry.*save/i);
	await next.a.command("wrap save"); assert.match(next.reports()[0] ?? "", /1 unfinished/, next.notice());
	await until(() => world.gone.has(next.a.id), "second save");
});

test("command retry notices name the pi command after tower refusal or a queue change", async () => {
	const w = await rig([], false); world.broker.failing.add("tower-wA");
	const first = w.a.command("wrap leave"); (await w.dialog(0)).settle(true); await first;
	assert.match(w.notice(), /\/boss wrap/); assert.doesNotMatch(w.notice(), /boss_wrap/);
	world.broker.failing.clear(); const second = w.a.command("wrap leave"), dialog = await w.dialog(1);
	w.a.pending = true; dialog.settle(true); await second;
	assert.match(w.notice(), /\/boss wrap/); assert.doesNotMatch(w.notice(), /boss_wrap/); w.clean();
});

test("leave ignores earlier moves to another session or the legacy backlog", async () => {
	const w = await rig(mixed().slice(0, 2));
	for (const [id, to] of [[1, "another-session"], [2, `backlog-${"a".repeat(64)}`]] as const) {
		await w.a.tool("todo", { action: "move", ids: [id], to });
	}
	const moved = structuredClone(w.ledger.state.tasks); assert.ok(moved.every(t => t.moved));
	await w.a.command("wrap leave"); assert.match(w.reports()[0] ?? "", /0 unfinished/, w.notice());
	assert.deepEqual(w.ledger.state.tasks, moved); assert.equal(w.control.calls, 0); await until(() => world.gone.has(w.a.id), "ordinary leave");
});

test("tower refusal reports committed save; a blocker after acceptance directs close only", async t => {
	const w = await rig(); world.broker.failing.add("tower-wA"); await w.a.command("wrap save");
	assert.match(w.notice(), /tower/i); assert.match(w.notice(), /\/boss wrap save/); assert.match(w.notice(), /saved|committed/i); assert.deepEqual(w.reports(), []); assert.equal(w.store.list().records.length, 3);
	world.broker.failing.clear(); const send = world.broker.outbox.bind(world.broker);
	t.mock.method(world.broker, "outbox", (...args: Parameters<typeof send>) => { send(...args); if (args[1].message.includes("wrapped up")) w.a.pending = true; });
	await w.a.command("wrap save"); assert.match(w.notice(), /sent|told/i); assert.match(w.notice(), /\/boss close/); assert.match(w.reports()[0] ?? "", /3 unfinished/);
	assert.equal(w.a.stopped, false); assert.equal(w.reports().length, 1);
});

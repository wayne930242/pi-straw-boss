import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, LEDGER_GUARD, rig, run, SESSION_ID } from "./train-guard-rig.ts";
import { CODE, evidence, result, SHA_A, SHA_B } from "./train-fixtures.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

// The train guard on pi-todo-ledger's path (docs/specs/2026-11-24-todo-ledger.md): the whole train-guard suite runs again with the list kept by the ledger's contract, so the rules sb checks as the ledger's `todo:guard` are the ones it
// checks at `tool_call` beside rpiv-todo; the tests below cover what only this path has.

process.env.SB_TEST_TODO_PATH = "ledger";
await import("./train-guard.test.ts");

afterEach(cleanup);
const STEP_REQUIRED = /^sb: every todo of a train is a step/;

test("sb registers its guard with a ledger that loads after it (on todo:ready) or before it (at once), and stands its tool_call path down: a refusal comes once, as the ledger's error text", async () => {
	for (const ledgerFirst of [false, true]) {
		const r = rig({ todo: "ledger", ledgerFirst });
		assert.deepEqual([...r.guards.keys()], [LEDGER_GUARD], `registered (ledger first: ${ledgerFirst})`);
		const blocked = await r.fire("tool_call", { toolName: "todo", toolCallId: "x", input: { action: "create", subject: "no sb" } });
		assert.equal(blocked, undefined, "the tool_call path stood down");
		const refused = await r.todo({ action: "create", subject: "no sb" });
		assert.equal(refused.ok, false);
		assert.match(refused.reason ?? "", STEP_REQUIRED, "the reason is the ledger's `Error: guard sb-train refused: <reason>`, unwrapped by the rig");
		assert.equal(r.list.tasks.length, 0);
		assert.equal((await r.create(run(r))).ok, true);
		assert.deepEqual(r.entries.filter((e) => e.customType !== undefined).map((e) => e.customType), ["todo/v1"], "one change, one snapshot entry");
	}
});

test("a ledger sb never heard of yet (loaded first, no list restored) is learned from its first check: that call is judged on both paths, every later one by the ledger alone", async () => {
	const r = rig({ todo: "ledger", ledgerFirst: true, quiet: true });
	const first = await r.fire("tool_call", { toolName: "todo", toolCallId: "x", input: { action: "create", subject: "no sb" } });
	assert.equal(first?.block, true, "nothing says the ledger is there: the tool_call path judges");
	assert.equal((await r.create(run(r))).ok, true);
	assert.equal(r.changes.length, 1, "the ledger asked sb's guard");
	assert.equal(await r.fire("tool_call", { toolName: "todo", toolCallId: "y", input: { action: "create", subject: "no sb" } }), undefined, "its check proved the ledger: the tool_call path stands down");
	assert.match((await r.todo({ action: "create", subject: "no sb" })).reason ?? "", STEP_REQUIRED);
});

test("a no-op update after a /reload reaches the guard flagged noop and starts the step's clock again, as the same update does at tool_call", async () => {
	const r = rig({ todo: "ledger" });
	const id = await r.begin(run(r));
	await r.runStep(id);
	const again = rig({ reuse: r, todo: "ledger" });
	assert.match((await again.complete(id, result())).reason ?? "", /has no passed run of its spec \(last: none\)/);
	const entriesBefore = again.entries.length;
	assert.equal((await again.update(id, "in_progress")).ok, true);
	assert.equal(again.changes.at(-1)!.noop, true);
	assert.equal(again.entries.length, entriesBefore, "a no-op writes no entry");
	await again.runStep(id);
	assert.equal((await again.complete(id, result())).ok, true);
});

test("the ledger import guard checks the proposed list for this role and duty", async () => {
	const plain = { id: 1, subject: "ordinary work", status: "pending" };
	const train = { v: 1, kind: "train", project: "acme", app: "web", train: CODE, spec: { cars: [{ tickets: ["T-15"], branch: "fix/t-15", head: SHA_A, coordinator: "sess-coord-1", departs: "next", accept: "none" }] } };
	const task = { ...plain, id: 2, metadata: { sb: train } };
	const check = (r: ReturnType<typeof rig>, ...after: unknown[]) => r.guards.get(LEDGER_GUARD)!({ op: "create", params: { action: "import", path: "/handoff.todos.json" }, before: [], after, sessionId: SESSION_ID, cwd: r.cwd });
	assert.match(String(await check(rig(), plain)), /a train's list is never imported/);
	const coordinator = rig({ train: false, main: true, duty: "coordinator" });
	assert.equal(await check(coordinator, plain), undefined);
	assert.match(String(await check(coordinator, plain, task)), /a train todo is the integrator's/);
	const opts = { train: false, main: true, duty: "integrator" }, integrator = rig(opts);
	assert.equal(await check(integrator, plain, task), undefined);
	assert.equal(await check(integrator, { ...task, status: "in_progress" }), undefined, "restoring an existing departure does not require forwards on the new branch");
	const withCar = (patch: Record<string, unknown>) => ({ ...task, metadata: { sb: { ...train, spec: { cars: [{ ...train.spec.cars[0], ...patch }] } } } });
	assert.match(String(await check(integrator, withCar({ accepted: ["uat"] }))), /leave accepted and unverified out/);
	assert.match(String(await check(rig({ ...opts, appAccept: ["e2e"] }), task)), /this app requires e2e/);
	assert.match(String(await check(integrator, withCar({ accept: "missing.json" }))), /cannot read the evidence file/);
	assert.match(String(await check(integrator, plain, task, { ...task, id: 3, status: "completed" })), /completed needs a result/);
	const settled = { ...task, id: 3, status: "completed", handedOver: { to: `train:${CODE}`, receipt: "opened as session sess-train-9", line: "train", at: "2026-11-07T08:40:00Z" } };
	assert.equal(await check(integrator, plain, settled), undefined, "a handover carries a train todo sb completed at the departure");
	assert.match(String(await check(integrator, plain, { ...settled, handedOver: { ...settled.handedOver, to: "train:2026-11-06-n" } })), /completed needs a result/);
	assert.equal(await check(rig({ ...opts, contract: { ok: false, refusal: "skill contract mismatch" } }), task), "skill contract mismatch");
});

test("only completed imports retain departure points after the app drops its budget", async () => {
	const apps = JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"] } }] });
	const r = rig({ train: false, main: true, duty: "integrator", apps });
	const car = { tickets: ["T-15"], branch: "fix/t-15", head: SHA_A, coordinator: "sess-coord-1", departs: "next", accept: "none" };
	const check = (status: string, points = 3) => {
		const departs = { maxCars: 4, maxWaitMin: 60, oldest: "2026-11-07T08:00:00Z", budget: 6, points };
		const result = { outcome: "passed", session: SESSION_ID, at: "2026-11-07T08:40:00Z" };
		const sb = { v: 1, kind: "train", project: "acme", app: "web", train: CODE, spec: { cars: [car], departs }, ...(status === "completed" ? { result } : {}) };
		const after = [{ id: 1, subject: "train", status, metadata: { sb } }];
		return r.guards.get(LEDGER_GUARD)!({ op: "create", params: { action: "import", path: "/handoff.todos.json" }, before: [], after, sessionId: SESSION_ID, cwd: r.cwd });
	};
	for (const status of ["pending", "in_progress"]) assert.match(String(await check(status)), /count-only app/);
	assert.match(String(await check("completed", -1)), /spec.departs must/);
	assert.equal(await check("completed"), undefined);
});

for (const budgeted of [true, false]) test(`only completed imports tolerate ${budgeted ? "cars predating the risk budget" : "accept.json replaced by a later slip"}`, async () => {
	const apps = JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"], ...(budgeted ? { budget: 10 } : {}) } }] });
	const r = rig({ train: false, main: true, duty: "integrator", apps });
	const accept = budgeted ? "none" : join(r.cwd, "accept.json");
	if (!budgeted) writeFileSync(accept, JSON.stringify(evidence()).replaceAll(SHA_A, SHA_B));
	const car = { tickets: ["T-15"], branch: "fix/t-15", head: SHA_A, coordinator: "sess-coord-1", departs: "next", accept };
	const train = { v: 1, kind: "train", project: "acme", app: "web", train: CODE, spec: { cars: [car] } };
	const open = { id: 1, subject: "train", status: "pending", metadata: { sb: train } };
	const done = { ...train, result: { outcome: "passed", session: SESSION_ID, at: "2026-11-07T08:40:00Z" } };
	const completed = { ...open, status: "completed", metadata: { sb: done } };
	const guard = r.guards.get(LEDGER_GUARD)!;
	const check = (...after: unknown[]) => guard({ op: "create", params: { action: "import", path: "/handoff.todos.json" }, before: [], after, sessionId: SESSION_ID, cwd: r.cwd });
	const refusal = budgeted ? /risk/ : /evidence.car.head is not the slip's head/;
	assert.match(String(await check(open)), refusal);
	assert.match(String(await check({ ...open, status: "in_progress" })), refusal);
	assert.match(String(await guard({ op: "update", params: { action: "update", id: 1, status: "pending", metadata: open.metadata }, before: [completed], after: [open], sessionId: SESSION_ID, cwd: r.cwd })), refusal);
	assert.equal(await check(completed), undefined);
	assert.match(String(await check({ ...completed, metadata: { sb: { ...done, spec: { cars: [{ ...car, unverified: true }] } } } })), /leave accepted and unverified out/);
	assert.match(String(await check(completed, { ...completed, id: 2, metadata: { sb: { ...done, project: "other" } } })), /names project other/);
});

test("a change of a session sb has not seen fails closed in a train: the guard cannot read its branch", async () => {
	const r = rig({ todo: "ledger" });
	const check = r.guards.get(LEDGER_GUARD)!;
	const reason = await check({ op: "create", params: { action: "create", subject: "s", metadata: { sb: run(r) } }, before: [], after: [{ id: 1, subject: "s", status: "pending" }], sessionId: "another", cwd: r.cwd });
	assert.match(String(reason), /^sb: the train guard could not check this call \(sb has not seen session another\); try again/);
	assert.equal(await check({ op: "create", params: { action: "create", subject: "s", metadata: { sb: run(r) } }, before: [], after: [{ id: 1, subject: "s", status: "pending" }], sessionId: SESSION_ID, cwd: r.cwd }), undefined);
	const member = rig({ todo: "ledger", train: false, main: false });
	assert.equal(await member.guards.get(LEDGER_GUARD)!({ op: "clear", params: { action: "clear" }, before: [], after: [], sessionId: "another", cwd: member.cwd }), undefined, "a session that is neither a train nor a main is not checked");
});

// A train step's check registered with the ledger as sb's runner check (pi-todo-ledger CONTRACT.md, Runner checks; train/runnercheck.ts): sb sets it on the call's own input before the tool sees it.
test("beside the ledger a step's create carries sb's runner check, a batch's each step too; a step naming another check is refused", async () => {
	const r = rig({ todo: "ledger" });
	assert.equal((await r.create(run(r))).ok, true);
	assert.deepEqual((r.changes.at(-1)!.params as Record<string, unknown>).check, { runner: "sb", result: "metadata.sb.result" }, "the ledger is asked with the check in the call");
	assert.equal((await r.todo({ action: "create", tasks: [{ subject: "a", metadata: { sb: run(r) } }, { subject: "b", metadata: { sb: run(r) }, check: { runner: "sb", result: "metadata.sb.result" } }] })).ok, true);
	assert.deepEqual(((r.changes.at(-1)!.params as Record<string, unknown>).tasks as Record<string, unknown>[]).map((t) => t.check), [{ runner: "sb", result: "metadata.sb.result" }, { runner: "sb", result: "metadata.sb.result" }]);
	const other = await r.fire("tool_call", { toolName: "todo", toolCallId: "x", input: { action: "create", subject: "s", metadata: { sb: run(r) }, check: { commands: ["npm test"] } } });
	assert.match(String(other?.reason), /^sb: a train step's check is sb's runner check \{"runner":"sb","result":"metadata.sb.result"\}/);
	const batch = await r.fire("tool_call", { toolName: "todo", toolCallId: "y", input: { action: "create", tasks: [{ subject: "a", metadata: { sb: run(r) } }, { subject: "b", metadata: { sb: run(r) }, check: { runner: "ci", result: "metadata.ci.result" } }] } });
	assert.match(String(batch?.reason), /^sb: tasks\[1\]: a train step's check/);
	assert.match(String((await r.fire("tool_call", { toolName: "todo", toolCallId: "z", input: { action: "update", id: 1, check: { verdicts: [{ kind: "review", text: "x" }] } } }))?.reason), /runner check/);
	const plain = rig({ todo: "rpiv" }); // beside rpiv-todo, which takes no check
	assert.equal((await plain.create(run(plain))).ok, true);
	assert.equal(plain.list.tasks.length, 1);
	const input: Record<string, unknown> = { action: "create", subject: "s", metadata: { sb: run(plain) } };
	await plain.fire("tool_call", { toolName: "todo", toolCallId: "w", input });
	assert.equal(input.check, undefined, "rpiv-todo takes no check: sb sets none");
});

test("a step the ledger reports shown while still open wakes the train once at the minute look; a closed step or another phase does not", async () => {
	const r = rig({ todo: "ledger" });
	const sent: string[] = [];
	const send = (text: string) => void sent.push(text);
	const step = (id: number, uid: string, status: string) => ({ id, uid, subject: "s", status, metadata: { sb: { ...run(r), kind: "full-check" } } });
	r.emit("todo:changed", { v: 1, sessionId: SESSION_ID, tasks: [step(1, "t_aaaaaaaaaa", "in_progress"), step(2, "t_bbbbbbbbbb", "completed"), step(3, "t_cccccccccc", "pending")], phases: { t_aaaaaaaaaa: "shown", t_bbbbbbbbbb: "shown", t_cccccccccc: "armed" } });
	r.guard.remind(r.ctx as never, send);
	assert.deepEqual(sent, ["Train #1 full-check: the ledger shows its check (sb's outcome passed) while the step is still open. Complete it with its result and start the next eligible step."]);
	r.guard.remind(r.ctx as never, send);
	assert.equal(sent.length, 1, "said once");
	r.emit("todo:changed", { v: 1, sessionId: "another", tasks: [step(4, "t_dddddddddd", "in_progress")], phases: { t_dddddddddd: "shown" } });
	r.guard.remind(r.ctx as never, send);
	assert.equal(sent.length, 1, "another session's list is not this train's");
});

test("RV-F001: an update's check is the train's business only on a step: a plain todo's passes, a step's other check is still refused", async () => {
	const r = rig({ todo: "ledger" });
	r.list.tasks.push({ id: 7, subject: "note", status: "pending" });
	r.persist();
	assert.equal(await r.fire("tool_call", { toolName: "todo", toolCallId: "p", input: { action: "update", id: 7, check: { commands: ["npm test"] } } }), undefined, "a plain todo of the train's session");
	assert.equal((await r.create(run(r))).ok, true);
	const step = r.list.nextId - 1;
	assert.match(String((await r.fire("tool_call", { toolName: "todo", toolCallId: "s", input: { action: "update", id: step, check: { commands: ["npm test"] } } }))?.reason), /runner check/);
	assert.match(String((await r.fire("tool_call", { toolName: "todo", toolCallId: "m", input: { action: "update", id: 7, metadata: { sb: run(r) }, check: { commands: ["npm test"] } } }))?.reason), /runner check/, "an update that makes it a step");
});

test("RV-F002: the shown steps merge per uid: an event that does not touch a shown step keeps its wake, one that touches it again settles it", async () => {
	const r = rig({ todo: "ledger" }), sent: string[] = [];
	const step = (id: number, uid: string, status: string) => ({ id, uid, subject: "s", status, metadata: { sb: { ...run(r), kind: "ci" } } });
	r.emit("todo:changed", { v: 1, sessionId: SESSION_ID, tasks: [step(1, "t_aaaaaaaaaa", "in_progress"), step(2, "t_bbbbbbbbbb", "in_progress")], phases: { t_aaaaaaaaaa: "shown", t_bbbbbbbbbb: "shown" } });
	r.emit("todo:changed", { v: 1, sessionId: SESSION_ID, tasks: [step(1, "t_aaaaaaaaaa", "in_progress"), step(2, "t_bbbbbbbbbb", "completed"), step(3, "t_cccccccccc", "pending")], phases: { t_bbbbbbbbbb: "shown", t_cccccccccc: "armed" } });
	r.guard.remind(r.ctx as never, (t) => void sent.push(t));
	r.guard.remind(r.ctx as never, (t) => void sent.push(t));
	assert.deepEqual(sent.map((t) => t.slice(0, 9)), ["Train #1 "], "#1 untouched keeps its wake; #2 touched and completed goes");
});

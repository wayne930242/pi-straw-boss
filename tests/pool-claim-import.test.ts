import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { offerText } from "../src/pool/rule.ts";
import { handOnClaims } from "../src/pool/lineage.ts";
import { claimFile, claimItem, poolKey, postItem, readItem, updateItem } from "../src/pool/store.ts";
import { recordPath } from "../src/roles.ts";
import { type Agent, World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

type Result = Awaited<ReturnType<Agent["call"]>>;
const text = (r: Result) => r.result.content.map(c => c.text).join("");
const retry = (r: Result) => JSON.parse(/todo (\{.*\})\.$/.exec(text(r))![1]!);

async function fixture(t: TestContext, withLedger = true) {
	const w = new World(), project = repos().sb, key = poolKey(project).key;
	t.after(() => w.stopAll());
	const main = w.agent({ id: "main-123456789", name: "api", pane: "wA:p1", tab: "wA:t1" });
	main.cwd = project;
	const ledger = withLedger ? attachLedger(main, join(w.stateDir, "test moves")) : undefined;
	await main.start();
	await main.promote();
	await main.run();
	const post = (subject: string, now: number) => postItem(w.stateDir, { project, by: "boss", now, task: { subject } });
	const first = post("Port the parser", 1000), second = post("Leave me here", 2000);
	const path = claimFile(w.stateDir, key, first.id, 1), details = { item: first.id, claim: 1, path };
	const manual = { action: "import", path, append: true };
	const request = { v: 1, sessionId: main.id, path, append: true };
	const item = () => readItem(w.stateDir, key, first.id)!;
	const checkHeld = () => {
		assert.equal(item().state, "claimed");
		assert.equal(item().claim?.by, main.id);
		assert.equal(item().claims, 1);
		assert.equal(readItem(w.stateDir, key, second.id)?.state, "open");
		assert.equal(main.emitted.filter(([channel]) => channel === "todo:import").length, 1);
		const move = JSON.parse(readFileSync(path, "utf8"));
		assert.equal(move.to, main.id);
		assert.deepEqual(move.tasks[0].metadata.pool, { key, item: first.id, claim: 1 });
		return move.moveId;
	};
	return { stateDir: w.stateDir, key, main, ledger, first, item, request, details, manual, checkHeld };
}

test("claim awaits the ledger after publishing the move; the fence sees one write and the result names the new local id", async t => {
	const { main, ledger, first, item, request, details, manual, checkHeld } = await fixture(t);
	await main.call("todo", { action: "create", subject: "Already here" });
	const before = main.entries.filter(e => e.customType === "todo/v1").length;
	let sent: unknown;
	main.on("todo:import", payload => {
		sent = structuredClone(payload);
		Object.assign(payload as object, { out: (async () => {
			checkHeld();
			const imported = await main.tool("todo", manual);
			assert.equal((imported.details as { error?: string }).error, undefined);
			return { ok: true, ids: [ledger!.state.tasks.at(-1)!.id] };
		})() });
	});
	const result = await main.call("pool", { action: "claim", item: first.id });
	assert.deepEqual(sent, request);
	assert.equal(result.isError, false, text(result));
	assert.deepEqual(result.result.details, { ...details, todo: 2 });
	assert.match(text(result), new RegExp(`Claimed ${first.id} .*as todo #2`));
	assert.doesNotMatch(text(result), /todo \{/);
	assert.deepEqual(ledger!.state.receivedMoves, [checkHeld()]);
	assert.equal(ledger!.state.tasks[1]?.subject, first.task.subject);
	assert.equal(main.entries.filter(e => e.customType === "todo/v1").length, before + 1);
	assert.ok(item().claim?.imported, "todo:changed updated the claim under its own lock");
	assert.equal((await main.call("pool", { action: "claim", item: first.id })).isError, true);
	checkHeld();
});

for (const withLedger of [false, true]) test(`a ${withLedger ? "legacy" : "missing"} ledger leaves the exact manual append call`, async t => {
	const { main, ledger, request, details, manual, checkHeld } = await fixture(t, withLedger);
	const result = await main.call("pool", { action: "claim" });
	assert.equal(result.isError, false, text(result));
	assert.deepEqual(result.result.details, details);
	assert.deepEqual(main.emitted.find(([channel]) => channel === "todo:import")?.[1], request);
	assert.deepEqual(retry(result), manual);
	checkHeld();
	if (ledger) {
		assert.equal(ledger.state.tasks.length, 0);
		assert.equal((await main.call("todo", retry(result))).isError, false);
		assert.equal(ledger.state.tasks.length, 1);
	}
});

test("an async guard refusal reports the reason, keeps the claim and does not try the next item", async t => {
	const { main, ledger, manual, item, checkHeld } = await fixture(t);
	ledger!.guards.set("test", { imports: true, moves: true, check: async () => "branch changed" });
	main.on("todo:import", payload => Object.assign(payload as object, { out: main.tool("todo", manual).then(r =>
		({ ok: false, refusal: (r.details as { error: string }).error })) }));
	const result = await main.call("pool", { action: "claim" });
	assert.equal(result.isError, true, text(result));
	assert.match(text(result), /guard test refused: branch changed/);
	assert.deepEqual(retry(result), manual);
	assert.equal(item().claim?.imported, undefined);
	assert.deepEqual(ledger!.state.receivedMoves, []);
	checkHeld();
});

test("an error after append can only retry the same move: a receipt creates no second todo", async t => {
	const { main, ledger, details, manual, checkHeld } = await fixture(t);
	main.on("todo:import", payload => Object.assign(payload as object, { out: main.tool("todo", manual).then(() => {
		throw new Error("sync failed after append");
	}) }));
	const result = await main.call("pool", { action: "claim" });
	assert.equal(result.isError, true, text(result));
	assert.match(text(result), /sync failed after append/);
	assert.match(text(result), /do not claim again/i);
	assert.equal((result.result.details as { path: string }).path, details.path);
	assert.deepEqual(retry(result), manual);
	assert.deepEqual(ledger!.state.receivedMoves, [checkHeld()]);
	assert.equal((await main.call("todo", retry(result))).isError, false);
	assert.equal(ledger!.state.tasks.length, 1);
	assert.equal(main.entries.filter(e => e.customType === "todo/v1").length, 1);
});

test("a verified receipt is not a newly created todo", async t => {
	const { main, details, checkHeld } = await fixture(t);
	main.on("todo:import", payload => Object.assign(payload as object, { out: Promise.resolve({ ok: true, ids: [] }) }));
	const result = await main.call("pool", { action: "claim" });
	assert.equal(result.isError, false, text(result));
	assert.match(text(result), /already imported|receipt/i);
	assert.doesNotMatch(text(result), /todo [#{]/);
	assert.deepEqual(result.result.details, details);
	checkHeld();
});

for (const [name, answer, why] of [
	["throw", () => { throw new Error("listener failed"); }, /listener failed/],
	["not a promise", () => ({ ok: true, ids: [4] }), /invalid|malformed/i],
	["empty answer", () => Promise.resolve(undefined), /invalid|malformed/i],
	["missing ids", () => Promise.resolve({ ok: true }), /invalid|malformed/i],
	["extra ids", () => Promise.resolve({ ok: true, ids: [1, 2] }), /invalid|malformed/i],
	["bad id", () => Promise.resolve({ ok: true, ids: [0] }), /invalid|malformed/i],
	["not a number", () => Promise.resolve({ ok: true, ids: ["1"] }), /invalid|malformed/i],
	["contradictory reply", () => Promise.resolve({ ok: true, ids: [1], refusal: "blocked" }), /invalid|malformed/i],
] as const) test(`import failure (${name}) never reports success or changes the claim`, async t => {
	const { main, manual, checkHeld } = await fixture(t);
	main.on("todo:import", payload => Object.assign(payload as object, { out: answer() }));
	const result = await main.call("pool", { action: "claim" });
	assert.equal(result.isError, true, text(result));
	assert.match(text(result), why);
	assert.doesNotMatch(text(result), /as todo #/);
	assert.deepEqual(retry(result), manual);
	checkHeld();
});

test("the tool and offer do not tell a main to import a second time", async t => {
	const { main, first } = await fixture(t);
	assert.doesNotMatch(main.tools.get("pool")!.description, /then import/);
	assert.doesNotMatch(offerText(first, first.project, 3000), /then import/);
});

test("F004: a main that claims what it holds already hears so, with what to do; so does the one its work went on to; another main is refused as before", async t => {
	const { main, first, request, item, stateDir, key } = await fixture(t);
	const again = async () => text(await main.call("pool", { action: "claim", item: first.id }));
	await main.call("pool", { action: "claim", item: first.id });
	assert.match(await again(), new RegExp(`Not claimed: you hold pool item ${first.id} already \\(claim 1\\): import it with todo .*"action":"import"`));
	assert.equal((await main.call("todo", { action: "import", path: request.path, append: true })).isError, false);
	assert.match(await again(), new RegExp(`you hold pool item ${first.id} already \\(claim 1\\): go on with your todo #1`));
	const by = (session: string, more = {}) => updateItem(stateDir, key, first.id, 1, (x) => ({ ...x, claim: { ...x.claim!, by: session, ...more } })), file = join(stateDir, "journals", "2026-11-07T00-00-00-000Z_sess-old.jsonl");
	by("sess-old");
	assert.match(await again(), /is claimed by sess-old \(claim 1\)\. Leave it to that holder/);
	mkdirSync(dirname(recordPath(stateDir, file)), { recursive: true });
	writeFileSync(recordPath(stateDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to: main.id } }));
	assert.match(await again(), /you hold pool item .* go on with your todo #1/);
	by(main.id, { cars: [`car:${"a".repeat(40)}`] });
	await main.call("todo", { action: "delete", id: 1 });
	assert.match(await again(), /you hold pool item .*: its work is in the car you sent, which ends it/);
	assert.equal(item().claims, 1);
	// R2-F003: the car came back, and the list was cleared before that.
	const give = JSON.parse(/if that car came back, give it back with pool (\{.*?\}), and claim it again once it is on offer/.exec(await again())![1]!);
	assert.equal((await main.call("pool", give)).isError, false);
	assert.equal((await main.call("pool", { action: "claim", item: first.id })).isError, false);
	assert.equal(item().claims, 2);
});

for (const [how, moved, empty] of [["its claim still under the old session", false, true], ["its claim moved to it", true, true], ["with todos of its own by now", false, false]] as const) test(`R2-F004: an heir that claims before it imported its list is sent to a call that is accepted: ${how}`, async t => {
	const { main, first, item, stateDir, key } = await fixture(t), old = "sess-old", file = join(stateDir, "journals", `2026-11-07T00-00-00-000Z_${old}.jsonl`);
	const got = claimItem(stateDir, key, first.id, { by: old, now: 3000 });
	assert.ok(!("refusal" in got));
	for (const f of [file, recordPath(stateDir, file)]) mkdirSync(dirname(f), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ type: "custom", customType: "todo/v1", data: { nextId: 2, tasks: JSON.parse(readFileSync(got.file, "utf8")).tasks.map((x: object) => ({ ...x, id: 1, status: "in_progress" })) } })}\n`);
	writeFileSync(recordPath(stateDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to: main.id } }));
	updateItem(stateDir, key, first.id, 1, (x) => ({ ...x, claim: { ...x.claim!, imported: 3500 } }));
	if (moved) (handOnClaims(stateDir, old, main.id, 4000), rmSync(recordPath(stateDir, file))); // as the old main leaves it when it closes
	if (!empty) await main.call("todo", { action: "create", subject: "other work" });
	const said = text(await main.call("pool", { action: "claim", item: first.id })), [, tool, json] = /(todo|pool) (\{.*?\})/.exec(said)!;
	assert.match(said, empty && !moved ? /import the list you took over with todo/ : /give it back with pool/);
	const result = await main.call(tool!, JSON.parse(json!));
	assert.equal(result.isError, false, text(result));
	if (tool === "pool") await main.call("todo", retry(await main.call("pool", { action: "claim", item: first.id })));
	assert.equal(item().state, "claimed");
	assert.match(text(await main.call("pool", { action: "claim", item: first.id })), /go on with your todo #/);
});

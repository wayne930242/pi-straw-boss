import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { claimOp, releaseOp } from "@weihung1017/work-store/rules";
import type { ClaimDeps } from "../src/claimlook.ts";
import { claimHistory, CLAIMS, DAY, HOUR, judge } from "../src/claims.ts";
import type { Slip } from "../src/server/carplace.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { poolDir, poolKey, readItems, returnItem } from "../src/pool/store.ts";
import { type Agent, World } from "./fakes.ts";
import { attachRealLedger } from "./real-tools.ts";
import { repos } from "./topic-fixture.ts";

// Work that goes back to the pool (docs/specs/2026-12-24-claims.md, "Giving back" and "What giving back must hold"), with the real ledger, sb's pool, a work store and the server's look. The clock is the test's own.

const MIN = 60_000, HOST = Symbol.for("pi-subagents/runtime"), host = globalThis as Record<symbol, unknown>, hosted = host[HOST];
let w: World, r: ReturnType<typeof repos>, key: string, slips: Slip[], server: { on: boolean; reply?: (r: Record<string, unknown>) => object };
type Main = Agent & { journal: SessionManager; look(): Promise<void> };
const mains = new Map<string, Main>(), uids = new Map<string, string>();
beforeEach(() => {
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T00:00:00Z") });
	w = new World(); r = repos(); key = poolKey(r.sb).key; slips = []; server = { on: true }; mains.clear();
	kids();
	const store = openStore(storeDirFor(r.sb).dir);
	store.init({ root: r.sb }); store.setBinding({ source: "linear", targets: ["MP"] });
	for (const id of ["MP-1", "MP-2"]) uids.set(id, source(id));
});
afterEach(async () => { host[HOST] = hosted; await w.stopAll(); mock.timers.reset(); rmSync(r.root, { recursive: true, force: true }); });
/** A ticket in progress at its source. */
const source = (id: string) => { const store = openStore(storeDirFor(r.sb).dir), { uid } = store.create("sync", { local: { title: "Issue", state: "open" }, remote: { id, target: "MP", source: "linear", cache: { type: "unstarted" } } }); store.transactSteps(uid, "ttt", [(x) => claimOp(x, { kind: "user", user: "me" }, { now: Date.now(), who: { user: "me" }, link: () => undefined })]); return uid; };
const kids = (...rows: { id: string; name: string; startTime: number }[]) => { host[HOST] = { runningSubagents: new Map(rows.map((x) => [x.id, x])) }; };
const wait = (ms: number) => mock.timers.setTime(Date.now() + ms);

async function main(id: string, facts: Partial<ClaimDeps> = {}): Promise<Main> {
	let look: (() => Promise<void>) | undefined;
	const n = mains.size + 1, a = w.agent({ id, tab: `wA:t${n}`, pane: `wA:p${n}`, deps: { now: () => Date.now(), idleLook: (fn) => (look = fn, () => {}), claims: { cars: () => [], asks: () => [], loopsDir: join(r.root, "loops"), tip: async () => null, ...facts },
		ask: async (q) => (q.cmd !== "claim-facts" || !server.on ? { ok: false, error: "unavailable" } : { ok: true, links: {}, taken: [], ended: [], flying: [], ...server.reply?.(q) }) as object as { ok: boolean } } });
	a.cwd = r.sb;
	const journal = await attachRealLedger(a, r.sb);
	await a.start(); await a.promote(); await a.run();
	const m = Object.assign(a, { journal, look: async () => { await look!(); } });
	mains.set(id, m);
	return m;
}
/** The main's minute look: what it sent is in the session's file, as pi writes it, and the texts come back. */
const look = async (a: Main) => {
	await a.look();
	return a.sent.splice(0).flatMap((m) => (m.customType === CLAIMS ? [(a.journal.appendCustomMessageEntry(CLAIMS, m.content as string, true, (m as { details?: unknown }).details), m.content as string)] : []));
};
/** A turn of the main that says something and changes nothing. */
const turn = (a: Main, stopReason = "stop") => void a.journal.appendMessage({ role: "assistant", content: [{ type: "text", text: "Still on it." }], api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason, timestamp: Date.now() } as never);
/** Hour by hour; every message the look sent, with the hour it came in. */
const pass = async (a: Main, hours: number) => { const out: [number, string][] = []; for (let h = 1; h <= hours; h++) { wait(HOUR); for (const t of await look(a)) out.push([h, t]); } return out; };
const answer = (a: Agent, params: object) => ok(a, "pool", { action: "answer", ...params });
const states = (a: Main) => (JSON.parse(readFileSync(join(w.stateDir, "capacity", `${a.id}.json`), "utf8")) as { claims: { id: number; state: string }[] }).claims.map((c) => [c.id, c.state]);
const live = async (a: Agent) => said(await a.call("todo", { action: "list" }));
/** What `team_work start` does here once the source has given it the ticket. */
const start = (a: Agent, ticket = "MP-1") => { const out: { refuse?: string } = {}; a.emit("teamwork:claiming", { v: 1, sessionId: a.id, cwd: r.sb, ticket, out }); return out.refuse; };
const said = (x: Awaited<ReturnType<Agent["call"]>>) => x.result.content.map((c) => c.text).join("\n");
async function ok(a: Agent, name: string, params: Record<string, unknown>) {
	const x = await a.call(name, params), error = (x.result.details as { error?: string } | undefined)?.error;
	assert.ok(!x.isError && !error, `${name} ${JSON.stringify(params)}: ${said(x)}`);
	await a.fire("tool_execution_end");
	return said(x);
}
const items = () => readItems(w.stateDir, key).filter((i) => i.posted.by.startsWith("session:"));
const held = (ticket: string) => { const file = join(poolDir(w.stateDir, key), "tickets", `${ticket.toLowerCase()}.json`); return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { session: string }).session : undefined; };
/** The server's minute look at the pool. */
const minute = async () => { wait(MIN); await createPoolWatch({ stateDir: w.stateDir, now: () => Date.now(), log: () => {}, live: () => new Set(mains.keys()), cwdOf: () => r.sb, tell: async () => true, tellTower: async () => true, tellHead: async () => false, slips: () => slips }).tick([], []); };
const create = (a: Agent, ...tasks: object[]) => ok(a, "todo", { action: "create", tasks });
const set = (a: Agent, id: number, more: object) => ok(a, "todo", { action: "update", id, ...more });
/** Moves todos by hand, as `todo {action: "move", to: "pool"}` does; the turn's end posts them. */
const move = async (a: Agent, ...ids: number[]) => { await ok(a, "todo", { action: "move", ids, to: "pool", dropBlockers: true }); await a.fire("agent_end"); };

test("F201: a ticket stays claimed while its main works on it, whichever way other work of it goes to the pool, and is free once nothing is left", async () => {
	const a = await main("first"), b = await main("second");
	await create(a, { subject: "MP-1 api" }, { subject: "MP-1 page" }, { subject: "Clean up after MP-1" });
	assert.equal(start(a), undefined);
	await set(a, 2, { status: "in_progress" });
	await ok(b, "pool", { action: "post", what: "Clean up once more after MP-1" });
	await ok(a, "pool", { action: "claim", item: items()[0]!.id });
	const stays = async (why: string) => { for (let i = 0; i < 12; i++) await minute(); assert.equal(held("MP-1"), "first", why); assert.match(start(b) ?? "", /already held by pi session first/, why); };
	await move(a, 1); await stays("a move of other work");
	await move(a, 3); await stays("a move of work that only mentions it");
	await ok(a, "pool", { action: "return", item: items().find((i) => i.state === "claimed")!.id }); await stays("a return");
	await set(a, 4, { status: "deleted" });
	await ok(a, "pool", { action: "post", what: "One more thing", ticket: "MP-1" }); await stays("a post");
	await set(a, 2, { status: "completed" });
	slips.push({ from: "first", app: "web", branch: "b", head: "a".repeat(40), tickets: ["MP-1"], at: Date.now() }); await stays("its car still flies");
	slips.length = 0;
	await minute();
	assert.equal(held("MP-1"), undefined, "no todo and no car of it: the rest of the ticket is in the pool");
	assert.equal(start(b), undefined);
});

test("F201: a capacity file that does not read, names no list, or is of an older sb keeps the ticket", async () => {
	const a = await main("first"), file = join(w.stateDir, "capacity", "first.json");
	await create(a, { subject: "MP-1 api" }); assert.equal(start(a), undefined);
	await move(a, 1); await a.fire("turn_end");
	const good = readFileSync(file, "utf8"), { works: _w, ...old } = JSON.parse(good) as Record<string, unknown>;
	for (const bad of ["{", JSON.stringify(old), JSON.stringify({ ...old, works: "none" }), JSON.stringify({ ...old, works: [], session: "other" })]) { writeFileSync(file, bad); await minute(); assert.equal(held("MP-1"), "first", bad.slice(0, 40)); }
	rmSync(file); await minute(); assert.equal(held("MP-1"), "first", "no file");
	writeFileSync(file, good); await minute(); assert.equal(held("MP-1"), undefined);
});

test("F203: whoever starts a ticket can claim the rest of it, and nobody else can", async () => {
	const a = await main("first"), b = await main("second"), c = await main("third");
	await create(a, { subject: "MP-1 api", metadata: { ticket: "MP-1" } }, { subject: "MP-1 page", metadata: { ticket: "MP-1" } });
	assert.equal(start(a), undefined);
	await move(a, 1, 2); await minute();
	const [one, two] = items().map((i) => i.id);
	await ok(b, "pool", { action: "claim", item: one }); assert.equal(start(b), undefined);
	assert.match(said(await c.call("pool", { action: "claim", item: two })), /MP-1 is already held/);
	await ok(b, "pool", { action: "claim", item: two });
	await minute(); assert.equal(held("MP-1"), "second");
});

test("F203: the main that gave the work up can take it again, before and after the ticket is free", async () => {
	const a = await main("first");
	await create(a, { subject: "MP-1 api", metadata: { ticket: "MP-1" } }, { subject: "MP-1 page", metadata: { ticket: "MP-1" } }); assert.equal(start(a), undefined);
	await move(a, 1, 2);
	await ok(a, "pool", { action: "claim", item: items()[0]!.id });
	for (let i = 0; i < 12; i++) await minute();
	assert.equal(held("MP-1"), "first", "it holds an item of the ticket again");
	await ok(a, "pool", { action: "claim", item: items().find((i) => i.state === "open")!.id });
});

test("F204: every ticket the todo names goes with it, each by the same rule", async () => {
	const a = await main("first"), b = await main("second");
	await create(a, { subject: "MP-1/MP-2 rollout" }, { subject: "MP-2 docs" });
	assert.equal(start(a, "MP-1"), undefined); assert.equal(start(a, "MP-2"), undefined);
	await move(a, 1); await minute();
	assert.deepEqual([held("MP-1"), held("MP-2")], [undefined, "first"], "MP-2 has another todo here");
	await set(a, 2, { status: "deleted" }); await minute();
	assert.equal(held("MP-2"), undefined);
	assert.equal(start(b, "MP-1"), undefined); assert.equal(start(b, "MP-2"), undefined);
});

test("F207: a ticket left behind by a busy claim file or a crash between the writes is freed at a later look; one started anew is not", async () => {
	const a = await main("first");
	await create(a, { subject: "MP-1 api" }); assert.equal(start(a), undefined);
	const lock = join(poolDir(w.stateDir, key), "tickets", "mp-1.lock");
	mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "x" }));
	await move(a, 1); await minute(); assert.equal(held("MP-1"), "first", "busy");
	rmSync(lock, { recursive: true }); await minute(); assert.equal(held("MP-1"), undefined);
	await create(a, { subject: "MP-2 api" }); assert.equal(start(a, "MP-2"), undefined); for (let i = 0; i < 2; i++) await minute();
	await move(a, 2); wait(1000);
	assert.equal(start(a, "MP-2"), undefined); await minute(); assert.equal(held("MP-2"), "first", "a start after the move is new work, though no todo names it yet");
});

test("R5: asked, unanswered and unchanged for a day after the turn that took the message, it goes back with its text, evidence, branch and reason; the main hears once, and can claim it again", async () => {
	const a = await main("first"), code = join(r.root, "code"), git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
	git("init", "-q", "-b", "feat/api", code); git("-C", code, "commit", "-q", "--allow-empty", "-m", "x");
	const boundBranch = { repo: join(code, ".git"), ref: "feat/api", worktree: code };
	await create(a, { subject: "MP-1 api", description: "the text", metadata: { ticket: "MP-1", boundBranch } }, { subject: "MP-2 docs" });
	assert.equal(start(a), undefined);
	await set(a, 1, { status: "in_progress" }); await set(a, 2, { status: "in_progress" });
	const [[at, text], ...more] = await pass(a, 26);
	assert.deepEqual([at, more.length], [24, 0]);
	assert.match(text!, /^sb: Claimed, and no sign of work for a day: #1 MP-1 \(1 d\), #2 MP-2 \(1 d\)\./);
	assert.match(text!, /pool \{action: "answer", keep: \[\{id: 1, after: "…"\}, \{id: 2, after: "…"\}\], back: \[\]\}/);
	assert.match(text!, /no answer and no change a day after this turn, sb gives back to the pool\./);
	assert.deepEqual(await pass(a, 40), [], "no turn has taken the message yet");
	turn(a, "error"); assert.deepEqual(await pass(a, 30), [], "a turn that failed took nothing");
	turn(a); assert.deepEqual(await pass(a, 23), []);
	assert.deepEqual(items(), []);
	const [[, told], ...rest] = await pass(a, 5);
	assert.equal(rest.length, 0);
	const [one, two] = [items().find((i) => i.task.subject === "MP-1 api")!, items().find((i) => i.task.subject === "MP-2 docs")!];
	assert.match(told!, new RegExp(`^sb: Back in the pool, .*#1 «MP-1 api» as ${one.id}, #2 «MP-2 docs» as ${two.id}\\..*pool \\{action: "claim", item: "${one.id}"\\}`));
	assert.equal(one.task.description, "the text");
	assert.deepEqual(one.task.metadata?.boundBranch, boundBranch);
	assert.ok(one.history[0]!.why!.endsWith(git("-C", code, "rev-parse", "HEAD").slice(0, 12)));
	assert.match(one.history[0]!.why!, /^given back by sb: no answer and no change for a day after it asked, last change 2026-12-24T00:0\dZ; feat\/api at [0-9a-f]{12}$/);
	await minute(); assert.equal(held("MP-1"), undefined);
	assert.deepEqual(await pass(a, 60), [], "told once, asked no more");
	await ok(a, "pool", { action: "claim", item: one.id });
	assert.match(await live(a), /MP-1 api/);
});

test("the answer: for all, for some, for none, twice, for ids that closed or went back meanwhile; words that say nothing are none", async () => {
	const a = await main("first");
	await create(a, ...[1, 2, 3, 4, 5].map((n) => ({ subject: `MP-1${n} work` })));
	for (const id of [1, 2, 3, 4, 5]) await set(a, id, { status: "in_progress" });
	assert.equal((await pass(a, 24)).length, 1); turn(a);
	assert.match(await answer(a, { keep: [{ id: 1, after: "…" }] }), /^Not done: #1: say in after what it is queued behind\.$/);
	await set(a, 5, { status: "completed" });
	const first = await answer(a, { keep: [{ id: 1, after: "#2 lands", until: "2d" }, { id: 5, after: "x" }, { id: 9, after: "x" }], back: [2], why: "no room" });
	assert.match(first, /Kept, queued: #1 until 2026-12-27T00:\d\dZ \(after #2 lands\)/); assert.match(first, /Given back to the pool: #2 as p_/); assert.match(first, /#5 is completed already; #9 is not on your list/);
	assert.match(items()[0]!.history[0]!.why!, /^given back by its main: no room/);
	const again = await answer(a, { keep: [{ id: 1, after: "#2 lands", until: "2d" }], back: [2] });
	assert.match(again, /#1 until 2026-12-27/); assert.match(again, new RegExp(`#2 is in the pool already, as ${items()[0]!.id}; to take it again: pool \\{action: "claim"`));
	await a.look(); assert.deepEqual(states(a), [[1, "queued"], [3, "unworked"], [4, "unworked"]]);
	await set(a, 4, { evidence: [{ command: "npm test", result: "pass" }] });
	const back = await pass(a, 26);
	assert.match(back[0]![1], /Back in the pool.*#3 «MP-13 work»/); assert.doesNotMatch(back[0]![1], /#1|#4/);
	assert.match(await answer(a, { keep: [{ id: 3, after: "lunch" }] }), /#3 is in the pool already/, "an answer after the return");
	assert.equal(items().length, 2);
});

test("an answer holds for the time it names, three days at most, then the main is asked again; twice in a row without a change is marked for the lead, and nothing answered goes back", async () => {
	const a = await main("first"), claim = () => (JSON.parse(readFileSync(join(w.stateDir, "capacity", "first.json"), "utf8")) as { claims: { twice?: true; after?: string }[] }).claims[0]!;
	await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" });
	assert.equal((await pass(a, 24)).length, 1); turn(a);
	await answer(a, { keep: [{ id: 1, after: "the release", until: "9d" }] });
	const again = await pass(a, 80);
	assert.deepEqual([again.length, again[0]![0]], [1, 72], "three days, whatever it asked for");
	turn(a); assert.equal(claim().twice, undefined);
	await answer(a, { keep: [{ id: 1, after: "the release" }] }); await answer(a, { keep: [{ id: 1, after: "the release" }] });
	await a.look(); assert.deepEqual([claim().twice, claim().after], [true, "the release"]);
	const third = await pass(a, 30); assert.equal(third.length, 1); turn(a);
	await set(a, 1, { evidence: [{ command: "npm test", result: "pass" }] }); await a.look();
	assert.equal(claim().twice, undefined, "a change begins anew");
	assert.equal(items().length, 0);
});

test("F202: the order of the work stays: a chain goes back whole, also with what is not started, and a part of it is refused by name", async () => {
	const a = await main("first"), b = await main("second");
	await create(a, { subject: "MP-11 base" }, { subject: "MP-12 api" }, { subject: "write it up" }, { subject: "MP-14 alone" }, { subject: "MP-10 before" });
	await set(a, 5, { status: "in_progress" }); await set(a, 1, { addBlockedBy: [5] }); await set(a, 2, { addBlockedBy: [1] }); await set(a, 3, { addBlockedBy: [2] });
	await set(a, 5, { status: "completed" });
	for (const id of [1, 2, 4]) await set(a, id, { status: "in_progress" });
	const [[, text]] = await pass(a, 24); turn(a);
	assert.match(text!, /#1 MP-11 \(1 d\), #2 MP-12 \(1 d\), #4 MP-14 \(1 d\), #3 \(1 d\)/);
	assert.match(await answer(a, { back: [2] }), /^Not done: #2: it goes back only together with #1, #3: blockedBy ties #1 to #2\.$/);
	assert.equal(items().length, 0);
	assert.equal((await pass(a, 26)).length, 1);
	const of = (s: string) => items().find((i) => i.task.subject === s)!;
	assert.deepEqual(items().map((i) => i.task.subject).sort(), ["MP-11 base", "MP-12 api", "MP-14 alone", "write it up"], "what was done already is no work");
	assert.deepEqual([of("MP-11 base").after, of("MP-12 api").after, of("write it up").after], [undefined, [of("MP-11 base").id], [of("MP-12 api").id]]);
	assert.match(said(await b.call("pool", { action: "claim", item: of("MP-12 api").id })), /wait|depend|block/i);
	await ok(b, "pool", { action: "claim", item: of("MP-11 base").id });
});

test("F202: a chain with one part in work stays, all of it", async () => {
	const a = await main("first");
	await create(a, { subject: "MP-11 base" }, { subject: "MP-12 api" }); await set(a, 1, { status: "in_progress" }); await set(a, 2, { addBlockedBy: [1] }); await set(a, 2, { status: "in_progress" });
	for (let i = 0; i < 4; i++) { for (const _ of await pass(a, 20)) turn(a); await set(a, 2, { evidence: [{ command: `npm test ${i}`, result: "pass" }] }); }
	assert.equal(items().length, 0);
});

test("F209: a todo whose wait the pool does not know stops no other: it is named, with the reason, and stays", async () => {
	const a = await main("first");
	await create(a, { subject: "MP-11 api" }, { subject: "MP-12 page" }); await set(a, 1, { status: "in_progress" }); await set(a, 2, { status: "in_progress" });
	await set(a, 2, { metadata: { waitsOn: "item:p_zzzzzzzzzz" } });
	const out = await answer(a, { back: [1, 2] });
	assert.match(out, /Given back to the pool: #1 as p_/); assert.match(out, /Not done: #2: after or item: link names no item of this project/);
	assert.match(await live(a), /MP-12 page/);
});

test("never given back: a car that waits or rides, a question to the boss, a running child, a server that does not say; then it is", async () => {
	const asks: object[] = [], a = await main("first", { asks: () => asks as never });
	await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" });
	assert.equal((await pass(a, 24)).length, 1); turn(a); const uid = JSON.stringify((JSON.parse(readFileSync(join(w.stateDir, "capacity", "first.json"), "utf8")) as { claims: { uid: string }[] }).claims[0]!.uid).slice(1, -1);
	for (const flying of [[{ todos: [uid], tickets: [] }], [{ todos: [], tickets: ["MP-1"] }], undefined]) { server.reply = () => ({ flying }); await pass(a, 30); assert.equal(items().length, 0, JSON.stringify(flying)); }
	delete server.reply;
	asks.push({ id: "A1", subject: "s", asker: "a", where: "w", kind: "boss", since: 0, mine: true, item: { session: "first", id: 1, uid } }); await pass(a, 30); assert.equal(items().length, 0, "the boss is asked");
	asks[0] = { id: "A2", subject: "s", asker: "a", where: "w", kind: "boss", since: 0, mine: true }; await pass(a, 30); assert.equal(items().length, 0, "asked about nobody knows what");
	asks.length = 0; server.on = false; await pass(a, 30); assert.equal(items().length, 0, "a dead server"); server.on = true;
	kids({ id: "r1", name: "w-mp1", startTime: Date.now() }); await pass(a, 3); assert.equal(items().length, 0, "a child"); kids();
	for (const _ of await pass(a, 30)) turn(a); for (const _ of await pass(a, 30)) turn(a);
	assert.equal(items().length, 1);
});

test("a crash after the ledger moved it and before the pool had it: the next look posts it, once, and tells the main once", async () => {
	const a = await main("first");
	await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" }); assert.equal((await pass(a, 24)).length, 1); turn(a); await pass(a, 23);
	const lock = join(w.stateDir, "pool", "move-posts"); mkdirSync(join(lock, ".."), { recursive: true }); writeFileSync(lock, "in the way");
	await pass(a, 2); assert.equal(items().length, 0); assert.match(await live(a), /\[moved\] #1 MP-1 api/);
	rmSync(lock);
	const told = await pass(a, 3);
	assert.deepEqual([told.length, items().length], [1, 1]);
	assert.match(items()[0]!.history[0]!.why ?? "", /^given back by sb: no answer/);
});

test("an item from the pool goes back into its own item, with the evidence of its copy", async () => {
	const a = await main("first"), b = await main("second");
	await ok(b, "pool", { action: "post", what: "Port the parser", ticket: "MP-1" });
	const { id } = items()[0]!;
	await ok(a, "pool", { action: "claim", item: id }); assert.equal(start(a), undefined);
	await set(a, 1, { status: "in_progress", evidence: [{ command: "npm test", result: "pass" }] });
	assert.equal((await pass(a, 24)).length, 1); turn(a);
	assert.equal((await pass(a, 26)).length, 1);
	assert.deepEqual(items().map((i) => [i.id, i.state, i.claim]), [[id, "open", undefined]]);
	assert.equal((items()[0]!.task.evidence as unknown[]).length, 1);
	assert.match(items()[0]!.history.at(-1)!.why!, /^given back by sb/);
	await minute(); await ok(b, "pool", { action: "claim", item: id });
});

test("R7: a todo whose ticket ended at its source closes as settled by it, unchecked, and an answer opens it again for good; one that only names it in its subject is asked about", async () => {
	const a = await main("first"), end = (id: string) => { openStore(storeDirFor(r.sb).dir).transactSteps(uids.get(id)!, "sync", [(x) => releaseOp(x, { now: Date.now(), outcome: "done", why: "closed at source" })]); };
	await create(a, { subject: "the api", metadata: { ticket: "MP-1" } }, { subject: "Clean up after MP-2" }, { subject: "next" });
	await set(a, 1, { status: "in_progress" }); await set(a, 2, { status: "in_progress" }); await set(a, 3, { addBlockedBy: [1] });
	end("MP-1"); end("MP-2");
	assert.deepEqual(await pass(a, 23), []);
	const texts = (await pass(a, 2)).map(([, t]) => t).join("\n");
	assert.match(texts, /Closed as settled by its ticket, its check not run: #1 \(MP-1 is done at its source\)/); assert.match(texts, /Can go on now: #3/); assert.match(texts, /#2 MP-2 \(1 d; MP-2 is done at its source\)/);
	assert.match(await answer(a, { keep: [{ id: 1, after: "the docs" }] }), /Kept, queued: #1/);
	const later = (await pass(a, 100)).map(([, t]) => t).join("\n");
	assert.match(later, /#1 MP-1 \(\d d; MP-1 is done at its source\)/, "its main said that work is left: the ticket closes it no second time, and it is asked about like any other"); assert.doesNotMatch(later, /Closed as settled/);
});

/** pi ends, stays away for `hours`, and starts again on the same session. A `crash` gets no last word into the journal and leaves its capacity file, which goes after a day (`purgeCaps`). */
const off = async (a: Main, hours: number, how: "quit" | "reload" | "crash" = "quit") => {
	const file = join(w.stateDir, "capacity", `${a.id}.json`), left = readFileSync(file), j = a.journal, append = j.appendCustomEntry;
	if (how === "crash") j.appendCustomEntry = () => "";
	await a.fire("session_shutdown", { reason: how === "reload" ? "reload" : "quit" });
	j.appendCustomEntry = append;
	if (how === "crash" && hours <= 24) writeFileSync(file, left);
	wait(hours * HOUR);
	await a.fire("session_start", { reason: how === "reload" ? "reload" : "resume" });
};

test("claims-return-review-F002: a main that was away gets the rest of its day once it is back, however pi ended", async () => {
	for (const how of ["quit", "crash"] as const) {
		const a = await main(`gone-${how}`), of = () => items().filter((i) => i.posted.by === `session:${a.id}`).length;
		await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" });
		assert.equal((await pass(a, 24)).length, 1); turn(a); assert.deepEqual(await pass(a, 1), []);
		await off(a, 48, how);
		assert.deepEqual([await look(a), of()], [[], 0], `${how}: the first look back`);
		assert.deepEqual([await pass(a, 21), of()], [[], 0], `${how}: the rest of its day`);
		assert.deepEqual([(await pass(a, 4)).length, of()], [1, 1], `${how}: then it goes back`);
	}
});

test("claims-return-review-F002: a main that ends or reloads every day is asked in the end, by the hours it was there", async () => {
	for (const [how, hours, due] of [["reload", 0, 24], ["quit", 14, 24], ["crash", 14, 24]] as const) {
		const a = await main(`daily-${how}`); await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" });
		let there = 0;
		for (let asked = false; !asked; ) { assert.ok(there < 40, `${how}: nobody was asked in ${there} hours`); for (let h = 0; h < 10 && !asked; h++) (asked = (await pass(a, 1)).length > 0, there++); if (!asked) await off(a, hours, how); }
		assert.ok(there >= due && there <= due + 3, `${how}: asked after ${there} hours`);
	}
});

test("claims-return-review-2-F003: time away counts for nothing also when the run after it never became a main", async () => {
	const a = await main("first"); await create(a, { subject: "MP-1 api" }); await set(a, 1, { status: "in_progress" });
	assert.equal((await pass(a, 24)).length, 1); turn(a); await pass(a, 1);
	await a.fire("session_shutdown", { reason: "quit" }); wait(48 * HOUR);
	const other = w.agent({ id: "first", tab: "wA:t9", pane: "wA:p9", deps: { now: () => Date.now(), idleLook: () => () => {} } }); // it never joins the net as a main
	other.cwd = r.sb; other.entries = a.entries; (other as unknown as { ctx: { sessionManager: SessionManager } }).ctx.sessionManager = a.journal;
	await other.fire("session_start", { reason: "resume" }); await other.fire("before_agent_start", { prompt: "good morning", systemPromptOptions: { sections: {} } }); a.journal.appendMessage({ role: "user", content: "good morning", timestamp: Date.now() } as never); turn(a); wait(5 * MIN); await other.fire("session_shutdown", { reason: "quit" });
	wait(5 * MIN); await a.fire("session_start", { reason: "resume" });
	assert.deepEqual([await look(a), items().length], [[], 0]);
});

test("claims-return-review-F003: a todo stays while another open todo of its ticket does not go with it, by itself and by an answer; they go together, or once the other is done", async () => {
	const a = await main("first"), metadata = { ticket: "MP-1", cwd: r.sb };
	await create(a, { subject: "the api", metadata }, { subject: "the page of MP-1" }); assert.equal(start(a), undefined);
	await set(a, 1, { status: "in_progress" }); await set(a, 2, { status: "in_progress" });
	const texts: string[] = [];
	for (let i = 0; i < 6; i++) { for (const [, t] of await pass(a, 13)) (texts.push(t), turn(a)); await set(a, 2, { evidence: [{ command: `npm test ${i}`, result: "pass" }] }); }
	assert.deepEqual([items().length, texts.length], [0, 1]);
	assert.match(texts[0]!, /Not given back as it stands: #1 \(it goes back only together with #2: #1 and #2 are both on MP-1\)/);
	assert.match(await answer(a, { back: [1] }), /^Not done: #1: it goes back only together with #2: #1 and #2 are both on MP-1\.$/);
	assert.equal(items().length, 0);
	await set(a, 2, { status: "completed" });
	for (let i = 0; i < 3; i++) for (const _ of await pass(a, 26)) turn(a);
	assert.deepEqual(items().map((i) => i.task.subject), ["the api"], "nothing else of the ticket is open");
	await minute(); assert.equal(start(await main("second")), undefined, "and another main can take the ticket");
	const c = await main("third"); await create(c, { subject: "MP-2 api" }, { subject: "MP-2 page" });
	assert.match(await answer(c, { back: [1, 2] }), /^Given back to the pool: #1 as p_\w+, #2 as p_/);
});

test("claims-return-review-F004: back is refused by name for what is never given back: a running child, a question to the boss, a car by its todo or its ticket, and what cannot be read", async () => {
	const asks: object[] = [], down = { asks: false }, a = await main("first", { asks: () => (down.asks ? undefined : asks as never) });
	await create(a, { subject: "MP-11 a" }); await set(a, 1, { status: "in_progress" }); await a.look();
	const uid = (JSON.parse(readFileSync(join(w.stateDir, "capacity", "first.json"), "utf8")) as { claims: { uid: string }[] }).claims[0]!.uid, no = async (why: RegExp) => { assert.match(await answer(a, { back: [1] }), why); assert.equal(items().length, 0, String(why)); };
	kids({ id: "r1", name: "w-mp11", startTime: Date.now() }); await no(/^Not done: #1: its child w-mp11 runs\.$/);
	host[HOST] = undefined; await no(/^Not done: #1: sb cannot read its children now/); kids();
	asks.push({ id: "A1", subject: "s", asker: "a", where: "w", kind: "boss", since: 0, mine: true, item: { session: "first", id: 1, uid } }); await no(/^Not done: #1: a question to the boss is open for it/); asks.length = 0;
	down.asks = true; await no(/^Not done: #1: sb cannot read the questions to the boss now/); down.asks = false;
	for (const flying of [[{ todos: [uid], tickets: [] }], [{ todos: [], tickets: ["MP-11"] }]]) { server.reply = () => ({ flying }); await no(/^Not done: #1: its car waits or rides/); }
	server.reply = undefined; server.on = false; await no(/^Not done: #1: sb cannot read which cars wait or ride now: try again later/); server.on = true;
	assert.match(await answer(a, { back: [1] }), /^Given back to the pool: #1 as p_/);
});

test("claims-return-review-F005: of an item that is another main's by now, the first hears who has it, and neither keeps it nor gives it back", async () => {
	const a = await main("first"), b = await main("second"), c = await main("third");
	await ok(b, "pool", { action: "post", what: "Port the parser" });
	const { id } = items()[0]!;
	await ok(a, "pool", { action: "claim", item: id }); await set(a, 1, { status: "in_progress" });
	returnItem(w.stateDir, key, id, { n: 1, now: Date.now(), why: "its holder died" });
	await ok(c, "pool", { action: "claim", item: id });
	const [[, text], ...more] = await pass(a, 24); turn(a);
	assert.equal(more.length, 0);
	assert.match(text!, new RegExp(`^sb: No longer yours: #1 .*its pool item ${id} is with third now: do not rework it, and delete this copy`)); assert.doesNotMatch(text!, /action: "answer"|car came back|gives back|A change is the answer/);
	for (const p of [{ keep: [{ id: 1, after: "the release" }] }, { back: [1] }]) assert.match(await answer(a, p), new RegExp(`^Not done: #1: its pool item ${id} is with third now`));
	assert.deepEqual(await pass(a, 50), [], "told once");
	assert.deepEqual(items().map((i) => [i.state, i.claim?.by]), [["claimed", "third"]]);
	await set(a, 1, { status: "deleted" });
});

test("claims-return-review-F006: a closed todo ties nobody: beside a sibling in work the answer names the one edge the ledger holds, and without it the todo goes alone", async () => {
	const a = await main("first");
	await create(a, { subject: "the base" }, { subject: "MP-12 api" }, { subject: "MP-13 page" }); for (const id of [2, 3]) await set(a, id, { addBlockedBy: [1] });
	await set(a, 1, { status: "in_progress" }); await set(a, 1, { status: "completed" }); for (const id of [2, 3]) await set(a, id, { status: "in_progress" });
	const work = async (n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) { for (const [, t] of await pass(a, 13)) (out.push(t), turn(a)); await set(a, 3, { evidence: [{ command: `npm test ${i} ${out.length}`, result: "pass" }] }); } return out; };
	const texts = await work(6), why = "the closed #1 ties it to #3; take that off, todo {action: \"update\", id: 2, removeBlockedBy: [1]}, and it goes alone";
	assert.ok(texts[0]!.includes(`Not given back as it stands: #2 (${why})`), texts[0]);
	assert.equal(await answer(a, { back: [2] }), `Not done: #2: ${why}.`);
	await set(a, 2, { removeBlockedBy: [1] }); assert.equal(items().length, 0);
	await work(6);
	assert.deepEqual(items().map((i) => i.task.subject), ["MP-12 api"]);
});

test("claims-return-review-2-F001: a closed blocker whose work still rides holds what it blocks; no call to take the edge off is given until it has landed", async () => {
	const NOW = Date.parse("2026-12-20T00:00:00Z"), uid = (n: number) => `t_aaaaaaaaa${"abcd"[n]}`, iso = (t: number) => new Date(t).toISOString(), old = NOW - 5 * DAY, car = `car:${"a".repeat(40)}`;
	const row = (id: number, more: object = {}) => ({ id, uid: uid(id), subject: `MP-${id} work`, status: "in_progress", metadata: {}, ...more }), list = (at: number, tasks: object[]) => ({ type: "custom", customType: "todo/v1", timestamp: iso(at), data: { v: 1, sessionId: "s", tasks, nextId: 9 } });
	const no = (base: object, flying: object[] = [], free = false) => {
		const first = row(1, { status: "completed", ...base }), third = row(3, { blockedBy: [1] }), h = claimHistory()([list(old, [first, row(2, { blockedBy: [1] }), third]), list(NOW - HOUR, [first, row(2, { blockedBy: [1] }), free ? third : { ...third, evidence: [{ command: "npm test", result: "pass", at: iso(NOW - HOUR) }] }])], NOW);
		return judge(h, { now: NOW, session: "aaaaaaaa-1", spans: [], kids: [], asks: [], cars: [], ended: [], flying, armed: new Set(), claims: [], link: () => ({ state: "unknown" }), commit: () => null } as never).go(uid(2), (x) => free || x.id === 2)?.no;
	};
	const handedOver = { to: car, at: iso(old) };
	assert.equal(no({ handedOver }, [{ todos: [uid(1)], tickets: [] }]), "#1, which goes with it: its car waits or rides");
	for (const free of [false, true]) assert.equal(no({ handedOver }, [], free), `#1, which goes with it: handed over to ${car}, which has not landed`, "the list has not settled it yet");
	assert.match(no({ handedOver, settled: [{ link: car, at: iso(old) }] })!, /^the closed #1 ties it to #3; take that off/);
	assert.match(no({})!, /^the closed #1 ties it to #3; take that off/);
});

test("claims-return-review-F007: what the main does while git is asked for the branch's head counts: the last check comes right before the move", { skip: process.platform === "win32" }, async () => {
	const code = join(r.root, "code"), bin = join(r.root, "bin"), asked = join(r.root, "asked"), go = join(r.root, "go"), path = process.env.PATH!;
	execFileSync("git", ["init", "-q", "-b", "feat/api", code]); mkdirSync(bin);
	writeFileSync(join(bin, "git"), `#!/bin/sh\nPATH="${path}"\ncase "$*" in *--verify*feat/api*) touch "${asked}"; while [ ! -e "${go}" ]; do sleep 0.02; done;; esac\nexec git "$@"\n`, { mode: 0o755 });
	for (const act of [(a: Main) => answer(a, { keep: [{ id: 1, after: "the release" }] }), (a: Main) => set(a, 1, { evidence: [{ command: "npm test", result: "pass" }] })]) {
		const a = await main(`main-${mains.size}`);
		await create(a, { subject: "MP-1 api", metadata: { boundBranch: { repo: join(code, ".git"), ref: "feat/api", worktree: code } } }); await set(a, 1, { status: "in_progress" });
		assert.equal((await pass(a, 24)).length, 1); turn(a); await pass(a, 23); wait(2 * HOUR);
		try {
			process.env.PATH = `${bin}:${path}`; rmSync(asked, { force: true }); rmSync(go, { force: true });
			const looked = a.look();
			while (!existsSync(asked)) await new Promise((done) => setImmediate(done));
			await act(a); writeFileSync(go, ""); await looked;
		} finally { process.env.PATH = path; writeFileSync(go, ""); }
		assert.equal(items().length, 0); assert.match(await live(a), /MP-1 api/);
	}
});

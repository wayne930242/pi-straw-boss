import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { claimOp } from "@weihung1017/work-store/rules";
import type { ClaimDeps } from "../src/claimlook.ts";
import { DAY, HOUR } from "../src/claims.ts";
import type { Slip } from "../src/server/carplace.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { poolDir, poolKey, readItems } from "../src/pool/store.ts";
import { type Agent, World } from "./fakes.ts";
import { attachRealLedger } from "./real-tools.ts";
import { repos } from "./topic-fixture.ts";

// Work that goes back to the pool (docs/specs/2026-12-24-claims.md, "Giving back" and "What giving back must hold"), with the real ledger, sb's pool, a work store and the server's look. The clock is the test's own.

const MIN = 60_000, HOST = Symbol.for("pi-subagents/runtime"), host = globalThis as Record<symbol, unknown>, hosted = host[HOST];
let w: World, r: ReturnType<typeof repos>, key: string, slips: Slip[], server: { on: boolean; reply?: (r: Record<string, unknown>) => object };
type Main = Agent & { journal: SessionManager; look(): Promise<void> };
const mains = new Map<string, Main>();
beforeEach(() => {
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T00:00:00Z") });
	w = new World(); r = repos(); key = poolKey(r.sb).key; slips = []; server = { on: true }; mains.clear();
	kids();
	const store = openStore(storeDirFor(r.sb).dir);
	store.init({ root: r.sb }); store.setBinding({ source: "linear", targets: ["MP"] });
	for (const id of ["MP-1", "MP-2"]) source(id);
});
afterEach(async () => { host[HOST] = hosted; await w.stopAll(); mock.timers.reset(); rmSync(r.root, { recursive: true, force: true }); });
/** A ticket in progress at its source. */
const source = (id: string) => { const store = openStore(storeDirFor(r.sb).dir), { uid } = store.create("sync", { local: { title: "Issue", state: "open" }, remote: { id, target: "MP", source: "linear", cache: { type: "unstarted" } } }); store.transactSteps(uid, "ttt", [(x) => claimOp(x, { kind: "user", user: "me" }, { now: Date.now(), who: { user: "me" }, link: () => undefined })]); return uid; };
const kids = (...rows: { id: string; name: string; startTime: number }[]) => { host[HOST] = { runningSubagents: new Map(rows.map((x) => [x.id, x])) }; };
const wait = (ms: number) => mock.timers.setTime(Date.now() + ms);

async function main(id: string, facts: Partial<ClaimDeps> = {}): Promise<Main> {
	let look: (() => Promise<void>) | undefined;
	const n = mains.size + 1, a = w.agent({ id, tab: `wA:t${n}`, pane: `wA:p${n}`, deps: { now: () => Date.now(), idleLook: (fn) => (look = fn, () => {}), claims: { cars: () => [], asks: () => [], loopsDir: join(r.root, "loops"), tip: async () => null, ...facts },
		ask: async (q) => (q.cmd !== "claim-facts" || !server.on ? { ok: false, error: "unavailable" } : { ok: true, links: {}, taken: [], ended: [], flying: [], ...server.reply?.(q) }) as { ok: boolean } } });
	a.cwd = r.sb;
	const journal = await attachRealLedger(a, r.sb);
	await a.start(); await a.promote(); await a.run();
	const m = Object.assign(a, { journal, look: async () => { await look!(); } });
	mains.set(id, m);
	return m;
}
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

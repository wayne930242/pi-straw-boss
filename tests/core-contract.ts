import assert from "node:assert/strict";
import { once } from "node:events";
import { hostFor } from "../src/hostpick.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { localEndpoint } from "../src/endpoint.ts";
import { HerdrError, panes, report, tabs } from "../src/herdr.ts";
import { coreClient, type CoreClient } from "../src/sbcore/client.ts";
import { resolvePane } from "../src/sbcore/ids.ts";
import type { Session } from "../src/sbcore/protocol.ts";
import { routeCore } from "../src/sbcore/router.ts";
import { socketProcessReader } from "../src/terminal/herdr-processes.ts";
import { herdrOperations } from "../src/terminal/herdr.ts";
import { fakeClock } from "./fake-clock.ts";
import { FakeHerdr } from "./fakes.ts";
import { contract, get, reserve, start } from "./host-contract.ts";

interface Server {
	away(): Promise<void>; back(): Promise<void>; close(): Promise<void>; kill(row: Session): Promise<void>;
	silence(row: Session): Promise<() => Promise<void>>;
	delayEnd?(clock: ReturnType<typeof fakeClock>): void;
	breakExec(): () => void;
}
export async function until<T>(check: () => Promise<T | undefined>) {
	for (let i = 0; i < 500; i++) {
		const value = await check();
		if (value !== undefined) return value;
		await pause(30);
	}
	assert.fail("core condition not reached");
}

// Cut the return path only after core acknowledged the input. Neither the
// router nor the real client knows that this is a proxy.
async function loseAnswer(home: string, send: (client: CoreClient) => Promise<unknown>) {
	let writes = 0;
	const path = join(home, "loss.sock"), proxy = createServer(down => {
		const up = createConnection(localEndpoint(join(home, "core.sock")));
		let line = "", drop = false;
		down.on("error", () => down.destroy()).on("close", () => up.destroy());
		up.on("error", () => down.destroy()).on("close", () => down.destroy());
		down.setEncoding("utf8").on("data", chunk => {
			line += chunk;
			if (!line.endsWith("\n")) return;
			if (JSON.parse(line).op === "input") { drop = true; writes++; }
			up.write(line); line = "";
		});
		up.on("data", chunk => { if (drop) down.destroy(); else down.write(chunk); });
	});
	proxy.listen(localEndpoint(path)); await once(proxy, "listening");
	try { await assert.rejects(send(coreClient(home, path)), /closed|ECONNRESET/); }
	finally { proxy.close(); await once(proxy, "close"); }
	return writes;
}

export async function fixture<T extends Server>(t: TestContext, serve: (home: string, client: CoreClient) => Promise<T>) {
	const home = mkdtempSync(join(tmpdir(), "core-")), core = coreClient(home), h = new FakeHerdr();
	const server = await serve(home, core).catch(e => { rmSync(home, { recursive: true, force: true }); throw e; });
	t.after(async () => { try { await server.close(); } finally { rmSync(home, { recursive: true, force: true }); } });
	const row = async (id: string) => resolvePane((await core.list()).sessions, id);
	const host = (self?: string, c = core, clock?: ReturnType<typeof fakeClock>) => routeCore({
		run: h.runFor(""), api: h.api, events: () => () => {},
		call: async method => {
			if (method === "session.snapshot") return { snapshot: { panes: h.panes, tabs: h.tabs, workspaces: h.workspaces } };
			if (method === "pane.list") return { panes: h.panes };
			if (method === "tab.list") return { tabs: h.tabs };
			assert.fail(`core leaked to Herdr: ${method}`);
		},
	}, c, { clock, self: self?.slice(5), pi: join(home, "pi"), newMains: true, herdrSocket: "/private/herdr",
		sessionId: path => path === join(home, "main.jsonl") ? "main" : undefined });
	const screen = async (id: string) => (await host().call("pane.read", { pane_id: id }) as { read: { text: string } }).read.text;
	async function ready(id: string) { return until(async () => { const s = await screen(id); return s.includes("ready ") ? s : undefined; }); }
	return {
		core, server, row, ready, host, h, cwd: home, missing: "core:unknown", away: server.away, back: server.back,
		client(self?: string) {
			const base = host(self);
			return { ...base, get coreRead() { return base.coreRead; }, async run(args: string[]) {
				const reply = await base.run(args);
				if (args[0] === "tab" && args[1] === "create" && args.includes("STRAW_BOSS_ROLE=main")) assert.match(JSON.parse(reply).result.root_pane.pane_id, /^core:/, "expected a core reservation");
				if (args[0] === "agent" && args[1] === "start") await ready(args[args.indexOf("--pane") + 1]!);
				return reply;
			} };
		},
		async kill(id: string) {
			const old = await row(id);
			await server.kill(old);
			await until(async () => { const s = await row(id); return s.state === "running" && s.pid !== old.pid ? s : undefined; });
		},
		async lostAnswer(id: string) {
			const n = await loseAnswer(home, c => host(id, c).call("agent.prompt", { target: id, text: "once" }));
			await this.received(id, "\x1b[200~once\x1b[201~\r"); return n;
		},
		async received(id: string, bytes: string) {
			const hex = Buffer.from(bytes).toString("hex");
			const output = await until(async () => { const s = await screen(id); return s.trimEnd().endsWith(hex.endsWith("0d") ? "0d" : hex) ? s : undefined; });
			assert.equal(output.trim().split("\n").at(-1)?.trim(), hex);
		},
	};
}

export function coreContract(serve: (home: string, client: CoreClient) => Promise<Server>) {
	const make = (t: TestContext) => fixture(t, serve);
	contract(make);
	test("configured host finds a running session, addresses it and keeps its holder out of Herdr", async t => {
		const f = await make(t), { run } = f.client(), { paneId } = await reserve(run, f.cwd);
		await start(run, paneId);
		const row = await f.row(paneId);
		writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
		const host = hostFor({ stateDir: f.cwd, run: f.h.runFor("") });
		assert.equal((await panes(host.run)).find(p => p.pane_id === paneId)?.workspace_id, "wA");
		await report(host.run, "pane", paneId, { xx: "visible" });
		assert.equal((await f.row(paneId)).pid, row.pid);
		assert.equal((await host.world()).panes.find(p => p.pane_id === paneId)?.tokens?.xx, "visible");
	});
	test("closing a reservation drops it without opening a program", async t => {
		const f = await make(t), { run } = f.client(), { paneId } = await reserve(run, f.cwd);
		await report(run, "pane", paneId, { x: "y" });
		await run(["pane", "close", paneId]);
		await assert.rejects(start(run, paneId), /pane_not_found/);
		assert.deepEqual((await f.core.list()).sessions, []);
	});
	test("same key twice leaves one session", async t => {
		const f = await make(t), open = (id: string) => f.core.request({ op: "open", id, key: "one", cwd: f.cwd, argv: ["/bin/cat"] });
		assert.equal((await open("a")).id, "a"); assert.equal((await open("b")).id, "a");
		assert.equal((await f.core.list()).sessions.length, 1);
	});
	async function main(t: TestContext, name = "main") {
		const f = await make(t), host = f.client(), { paneId: id } = await reserve(host.run, f.cwd);
		await start(host.run, id, name);
		return { ...f, ...host, id };
	}
	test("untagged transitions become created, detected and closed in order", { timeout: 10000 }, async t => {
		const f = await make(t), host = f.client(), seen: string[] = [];
		const ready = Promise.withResolvers<void>(), closed = Promise.withResolvers<void>();
		const stop = host.events(["pane.created", "pane.agent_detected", "pane.closed"], e => {
			if (!e) return ready.resolve();
			seen.push(e.event);
			if (e.event === "pane_closed") closed.resolve();
		});
		try {
			await ready.promise;
			const { paneId } = await reserve(host.run, f.cwd);
			await start(host.run, paneId);
			await host.run(["pane", "close", paneId]);
			await closed.promise;
			assert.deepEqual(seen, ["pane_created", "pane_agent_detected", "pane_closed"]);
		} finally { stop(); }
	});
	test("a starting session cannot acknowledge a token tagged with pid zero", { timeout: 35000 }, async t => {
		const f = await make(t), ready = Promise.withResolvers<void>(), starting = Promise.withResolvers<Session>();
		const stop = f.core.watch(row => {
			if (Array.isArray(row)) ready.resolve(); else if (row.state === "starting") starting.resolve(row);
		});
		try {
			await ready.promise;
			const h = f.client(), { paneId } = await reserve(h.run, f.cwd);
			await start(h.run, paneId);
			// Replay core's actual starting row as the read before a write. The holder need not lose a race.
			const row = await starting.promise; assert.equal(row.pid, 0);
			const atStart = f.host(undefined, { ...f.core, list: async () => ({ ...await f.core.list(), sessions: [row] }) });
			await assert.rejects(report(atStart.run, "pane", paneId, { x: "lost" }), { code: "detached" });
			assert.deepEqual((await f.row(paneId)).labels, row.labels);
		} finally { stop(); }
	});
	test("stale rows remain listed without a status and cannot authorize a write or close", async t => {
		const f = await main(t, "working"), clock = fakeClock();
		const h = f.host(undefined, f.core, { ...clock, now: () => clock.now() + (clock.elapsed() >= 50 ? 3600_000 : 0) });
		assert.equal((await panes(h.run))[0]?.agent_status, "working");
		await f.away(); const [cached] = await panes(h.run);
		assert.equal(cached?.pane_id, f.id); assert.ok(!("agent_status" in cached!));
		await assert.rejects(herdrOperations(h.run).closePane(f.id), { code: "timeout" });
		assert.equal(clock.elapsed(), 10_000);
		await f.back(); assert.equal((await get(h, f.id)).agent, "pi");
	});
	test("a blocked agent, unlike a shell, reports agent_blocked", async t => {
		const f = await main(t, "blocked");
		await assert.rejects(f.call("agent.prompt", { target: f.id, text: "no" }), { code: "agent_blocked" });
	});
	test("only a main is routed; split members, unlike new Herdr tabs, inherit its tab", async t => {
		const f = await main(t), { run, id, h } = f;
		await run(["tab", "create", "--workspace", "wA", "--cwd", f.cwd, "--env", "STRAW_BOSS_ROLE=tower"]);
		assert.equal(h.commands("tab", "create").length, 1);
		const split = JSON.parse(await run(["pane", "split", id, "--cwd", f.cwd, "--env", "STRAW_BOSS_ROLE=member"])).result.pane.pane_id;
		await run(["pane", "rename", split, "member"]); await start(run, split, "member");
		assert.equal((await get(f, split)).tab_id, id);
		assert.equal((await tabs(run, "wA")).filter(t => t.tab_id === id).length, 1);
		await assert.rejects(f.api("tab.move", { tab_id: id, insert_index: 0 }), /not available/);
		await assert.rejects(run(["tab", "focus", id]), /not available/);
		await run(["tab", "close", id]);
		assert.ok(!(await panes(run)).some(p => p.tab_id === id));
	});
	test("Herdr's pane, tab and snapshot survive the first failed list; distinguish never, empty and stale", async t => {
		const f = await make(t), h = f.host();
		f.h.addPane("wA:p1", "wA:t1");
		await f.away();
		assert.deepEqual(await panes(h.run), f.h.panes);
		assert.deepEqual(await tabs(h.run, "wA"), await tabs(f.h.runFor(""), "wA"));
		assert.deepEqual((await h.call("session.snapshot", {}) as { snapshot: { panes: unknown[] } }).snapshot.panes, f.h.panes);
		assert.equal(h.coreRead, "never");
		await f.back(); assert.deepEqual(await panes(h.run), f.h.panes); assert.equal(h.coreRead, "ok");
		await f.away(); await h.call("tab.list", {}); assert.equal(h.coreRead, "stale");
	});
	test("merged listings ask core once with the shorter of one second and the caller's budget", async t => {
		const f = await make(t), budgets: (number | undefined)[] = [];
		const h = f.host(undefined, { ...f.core, list(ms) { budgets.push(ms); return f.core.list(ms); } });
		await h.run(["pane", "list"]); await h.call("pane.list", {}, 450); await h.call("session.snapshot", {}, 3000);
		assert.deepEqual(budgets, [1000, 450, 1000]);
	});
	test("a silent core costs one listing per five seconds; a good read or watch cancels the wait", async t => {
		const f = await main(t), clock = fakeClock(); let calls = 0, silent = false;
		const h = f.host(undefined, { ...f.core, async list(ms) {
			calls++;
			if (silent) throw new HerdrError("timeout", "silent");
			return f.core.list(ms);
		} }, clock);
		await panes(h.run); silent = true; await panes(h.run);
		clock.advance(4999); await h.call("tab.list", {});
		assert.equal((await panes(h.run))[0]?.pane_id, f.id); assert.equal(h.coreRead, "stale"); assert.equal(calls, 2);
		clock.advance(1); await h.call("session.snapshot", {}); assert.equal(calls, 3);
		silent = false; await get(h, f.id); await panes(h.run); assert.equal(h.coreRead, "ok"); assert.equal(calls, 5);
		silent = true; await panes(h.run); silent = false;
		const ready = Promise.withResolvers<void>(), updated = Promise.withResolvers<void>();
		const stop = h.events(["pane.updated"], e => (e ? updated : ready).resolve());
		try {
			await ready.promise; await panes(h.run); assert.equal(h.coreRead, "ok"); assert.equal(calls, 7);
			silent = true; await panes(h.run); silent = false;
			await report(f.run, "pane", f.id, { x: "change" }); await updated.promise;
			await panes(h.run); assert.equal(h.coreRead, "ok"); assert.equal(calls, 9);
		} finally { stop(); }
	});
	test("empty metadata changes neither a reservation's title nor the running pane's", async t => {
		const f = await make(t), h = f.host(), { paneId: pane_id } = await reserve(h.run, f.cwd);
		await h.call("pane.report_metadata", { pane_id }); await start(h.run, pane_id);
		assert.equal((await get(h, pane_id)).label, "work");
		await h.call("pane.report_metadata", { pane_id }); assert.equal((await get(h, pane_id)).label, "work");
	});
	test("one silent holder delays only its own session", async t => {
		const f = await main(t), { paneId: other } = await reserve(f.run, f.cwd);
		await start(f.run, other, "other");
		const resume = await f.server.silence(await f.row(other));
		try {
			assert.equal((await f.core.list()).adopting, 1);
			const h = f.host(); f.h.addPane("wA:p1", "wA:t1");
			assert.equal((await panes(h.run)).length, 3); assert.equal(h.coreRead, "partial");
			assert.equal((await h.call("pane.list", {}) as { coreRead: string }).coreRead, "partial");
			await assert.rejects(get(h, f.missing), { code: "adopting" });
			await assert.rejects(h.call("agent.prompt", { target: other, text: "no" }), { code: "detached" });
			await h.call("agent.prompt", { target: f.id, text: "yes" });
			await f.received(f.id, "\x1b[200~yes\x1b[201~\r");
			await h.run(["pane", "close", f.id]); assert.equal((await f.row(f.id)).state, "ended");
		} finally { await resume(); }
	});
	test("close retries its very first list through a one-second restart and observes exit", async t => {
		const f = await main(t), clock = fakeClock(); await f.away(); let away = true;
		const h = f.host(undefined, { ...f.core, async list(ms) {
			if (away && clock.elapsed() >= 1000) { await f.back(); away = false; }
			return f.core.list(ms);
		} }, clock);
		await herdrOperations(h.run).closePane(f.id); assert.equal((await f.row(f.id)).state, "ended");
	});
	test("a replacement core can miss the holder between list and end", async t => {
		const f = await main(t); let adopting = false, replaced = false;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op === "end" && !replaced) {
				replaced = adopting = true;
				throw new HerdrError("pane_not_found", "unknown session");
			}
			return f.core.request(q, ms);
		}, async list(ms) {
			const list = await f.core.list(ms);
			if (!adopting) return list;
			adopting = false; return { ...list, sessions: [], adopting: 1 };
		} }, fakeClock());
		await herdrOperations(h.run).closePane(f.id); assert.equal((await f.row(f.id)).state, "ended");
	});
	test("an end that loses the holder after withdrawal still waits for exit", async t => {
		const f = await main(t), h = f.host(undefined, { ...f.core, async request(q, ms) {
			const reply = await f.core.request(q, ms);
			if (q.op === "end") throw new HerdrError("detached", "session not attached");
			return reply;
		} });
		await herdrOperations(h.run).closePane(f.id); assert.equal((await f.row(f.id)).state, "ended");
	});
	for (const lost of [false, true]) test(`failed exec after commit, withdrawal ${lost ? "unconfirmed" : "confirmed"}`, async t => {
		const f = await make(t), clock = fakeClock(), h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (lost && q.op === "end") throw new HerdrError("closed", "withdrawal lost");
			return f.core.request(q, ms);
		} }, clock);
		const { paneId } = await reserve(h.run, f.cwd), repair = f.server.breakExec();
		try {
			await assert.rejects(start(h.run, paneId), lost ? { code: "open_unknown" } : { code: "open_withdrawn", message: /exec:/ });
			const s = await f.row(paneId);
			if (!lost) { assert.equal(s.state, "ended"); assert.equal(s.resume, null); }
			await assert.rejects(start(h.run, paneId), { code: lost ? "busy" : "pane_not_found" });
			await herdrOperations(f.host().run).closePane(paneId);
		} finally { repair(); }
		assert.equal((await f.row(paneId)).state, "ended");
		const next = await reserve(h.run, f.cwd); await start(h.run, next.paneId);
		assert.deepEqual((await panes(h.run)).map(p => p.pane_id), [next.paneId]);
	});
	test("a refusal before the commit keeps core's reason through a slow list and beside a silent holder", async t => {
		const f = await main(t), clock = fakeClock(); let slow = 2, low = false;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (low && q.op === "open") throw new HerdrError("core_error", "sbcore open: core_error low memory");
			return f.core.request(q, ms);
		}, async list(ms) {
			if (low && slow-- > 0) { clock.advance(ms!); throw new HerdrError("timeout", "slow"); }
			return f.core.list(ms);
		} }, clock);
		const poor = await reserve(h.run, f.cwd); low = true;
		await assert.rejects(start(h.run, poor.paneId), { code: "core_error", message: /low memory/ });
		assert.equal(slow, -1); low = false;
		await assert.rejects(start(h.run, poor.paneId), { code: "pane_not_found" });
		const other = await reserve(h.run, f.cwd); await start(h.run, other.paneId, "other");
		const resume = await f.server.silence(await f.row(other.paneId));
		try {
			const twin = await reserve(h.run, f.cwd);
			await assert.rejects(start(h.run, twin.paneId), { code: "core_error", message: /duplicate/ });
			await assert.rejects(start(h.run, twin.paneId), { code: "pane_not_found" });
		} finally { await resume(); }
	});
	test("a refusal nobody could check names core's reason in the unknown outcome", async t => {
		const f = await make(t), clock = fakeClock(), h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op === "open") throw new HerdrError("core_error", "low memory");
			return f.core.request(q, ms);
		}, async list() { throw new HerdrError("socket_error", "away"); } }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		await assert.rejects(start(h.run, paneId), { code: "open_unknown", message: /low memory/ });
		assert.ok(clock.elapsed() >= 15_000 && clock.elapsed() < 16_000);
	});
	test("an unknown open is not a gone pane, and is ours again once a list shows it", async t => {
		const f = await make(t), clock = fakeClock(); let held: Parameters<CoreClient["request"]>[0] | undefined;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op !== "open") return f.core.request(q, ms);
			held = q; clock.advance(ms!); throw new HerdrError("timeout", "no answer");
		} }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		await assert.rejects(start(h.run, paneId), { code: "open_unknown" });
		await assert.rejects(get(h, paneId), { code: "open_unknown" });
		await assert.rejects(report(h.run, "pane", paneId, { x: "y" }), { code: "open_unknown" });
		await f.core.request(held!);
		await report(h.run, "pane", paneId, { x: "y" });
		assert.equal((await get(h, paneId)).tokens?.x, "y"); assert.equal((await f.core.list()).sessions.length, 1);
	});
	test("a core without its database cannot prove that an agent is gone", async t => {
		const f = await main(t), clock = fakeClock(); let database = true;
		const h = f.host(undefined, { ...f.core, async list(ms) {
			const list = await f.core.list(ms);
			return database ? list : { ...list, sessions: [], database };
		} }, clock);
		await panes(h.run); assert.equal(h.coreRead, "ok"); database = false;
		await panes(h.run); assert.equal(h.coreRead, "partial");
		await assert.rejects(get(h, f.id), { code: "adopting" });
	});
	for (const saved of [true, false]) test(`a refusal seen from a core without its database is ${saved ? "unknown" : "certain if nothing could be saved"}`, async t => {
		const f = await make(t), clock = fakeClock(), why = saved ? "exec: No such file or directory" : "database not writable";
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op === "open") throw new HerdrError("core_error", `sbcore open: core_error ${why}`);
			return f.core.request(q, ms);
		}, async list(ms) { return { ...await f.core.list(ms), database: false }; } }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		await assert.rejects(start(h.run, paneId), { code: saved ? "open_unknown" : "core_error", message: new RegExp(why) });
	});
	test("tab close also ends a split that began to open after the close", async t => {
		const f = await main(t); let late: Promise<unknown> | undefined;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op === "end" && !late) late = start(h.run, await ops.splitPane(f.id, f.cwd), "member");
			if (q.op === "open") await pause(500);
			return f.core.request(q, ms);
		} }), ops = herdrOperations(h.run);
		await ops.closeTab(f.id); await late;
		assert.deepEqual((await f.core.list()).sessions.map(s => s.state), ["ended", "ended"]);
	});
	test("never sent: a failed connect releases the split without blocking its tab", async t => {
		const f = await main(t), clock = fakeClock(), h = f.host(undefined, f.core, clock), ops = herdrOperations(h.run);
		const child = await ops.splitPane(f.id, f.cwd); await f.away();
		await assert.rejects(start(h.run, child, "member"), { code: "not_sent" }); assert.equal(clock.elapsed(), 0);
		await f.back(); assert.equal((await f.core.list()).sessions.length, 1);
		await assert.rejects(ops.closePane(child), { code: "pane_not_found" });
		await assert.rejects(start(h.run, child, "member"), { code: "pane_not_found" });
		await ops.closeTab(f.id); assert.equal((await f.row(f.id)).state, "ended");
		await start(h.run, (await reserve(h.run, f.cwd)).paneId, "member");
	});
	test("tab close ends every known pane before reporting an uncertain split; only a complete late list clears it", async t => {
		const f = await main(t), clock = fakeClock(); let missing = false, adopting = 0;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (missing && q.op === "open") { clock.advance(ms!); throw new HerdrError("closed", "lost before commit"); }
			return f.core.request(q, ms);
		}, async list(ms) { return { ...await f.core.list(ms), adopting }; } }, clock);
		const ops = herdrOperations(h.run), known = await ops.splitPane(f.id, f.cwd), child = await ops.splitPane(f.id, f.cwd);
		await start(h.run, known, "other"); missing = true;
		await assert.rejects(start(h.run, child, "member"), { code: "open_unknown" });
		const failure = await ops.closeTab(f.id).then(() => undefined, (e: HerdrError) => e);
		assert.deepEqual((await f.core.list()).sessions.map(s => s.state), ["ended", "ended"]);
		assert.ok(failure); assert.equal(failure.code, "timeout"); assert.ok(failure.message.includes(child));
		clock.advance(3600_000); adopting = 1; await panes(h.run);
		await assert.rejects(start(h.run, child, "member"), { code: "busy" });
		adopting = 0; await panes(h.run);
		await assert.rejects(start(h.run, child, "member"), { code: "pane_not_found" });
	});
	for (const outage of [0, 1000, 14_000, 16_000, 26_000]) test(`same key through ${outage} ms outage ${outage ? "after" : "before"} commit`, async t => {
		const f = await make(t), clock = fakeClock(), attempts: string[] = [];
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op !== "open") return f.core.request(q, ms);
			attempts.push(JSON.stringify(q));
			if (attempts.length === 1) {
				if (outage) await f.core.request(q, ms);
				throw new HerdrError("closed", "lost");
			}
			if (clock.elapsed() < outage) throw new HerdrError("not_sent", "away");
			return f.core.request(q, ms);
		}, async list(ms) {
			if (clock.elapsed() < outage) throw new HerdrError("socket_error", "away");
			return f.core.list(ms);
		} }, { ...clock, now: () => clock.now() - (clock.elapsed() >= 250 ? 3600_000 : 0) });
		const { paneId } = await reserve(h.run, f.cwd), opening = start(h.run, paneId), ops = herdrOperations(h.run);
		if (outage < 15_000) await opening;
		else { await assert.rejects(opening, { code: "open_unknown" }); assert.equal(clock.elapsed(), 15_000); }
		assert.equal(new Set(attempts).size, 1); assert.equal((await f.row(paneId)).state, "running");
		await assert.rejects(start(h.run, paneId), { code: outage < 15_000 ? "pane_not_found" : "busy" });
		assert.equal((await f.core.list()).sessions.length, 1);
		if (outage > 25_000) { await assert.rejects(ops.closePane(paneId), { code: "timeout" }); clock.advance(1000); }
		await ops.closePane(paneId); assert.equal((await f.row(paneId)).state, "ended");
	});
	test("a committed open survives a lost reply and a one-second core outage with one owner", async t => {
		const f = await make(t), clock = fakeClock(), attempts: string[] = []; let back = false;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op !== "open") return f.core.request(q, ms);
			attempts.push(JSON.stringify(q));
			if (clock.elapsed() >= 1000 && !back) { back = true; await f.back(); }
			const answer = await f.core.request(q, ms);
			if (attempts.length > 1) return answer;
			await f.away(); throw new HerdrError("closed", "reply lost");
		} }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		await report(h.run, "pane", paneId, { sb_open_main: "1" });
		await start(h.run, paneId);
		assert.ok(attempts.length > 2); assert.equal(new Set(attempts).size, 1);
		assert.equal((await get(h, paneId)).tokens?.sb_open_main, "1");
		assert.equal((await f.core.list()).sessions.length, 1);
		await assert.rejects(start(h.run, paneId), { code: "pane_not_found" });
		await herdrOperations(h.run).closePane(paneId); assert.equal((await f.row(paneId)).state, "ended");
	});
	for (const reply of ["timeout", "still starting"]) test(`an exhausted open (${reply}) is not a refusal: a later close can still collect the agent`, async t => {
		const f = await make(t), clock = fakeClock(); let opens = 0;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			if (q.op !== "open") return f.core.request(q, ms);
			opens++; await f.core.request(q, ms); clock.advance(ms ?? 12000);
			throw new HerdrError(reply === "timeout" ? "timeout" : "core_error", reply);
		} }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		await assert.rejects(start(h.run, paneId), { code: "open_unknown", message: /outcome unknown/ });
		assert.equal(clock.elapsed(), 15_000); assert.equal(opens, 2);
		await assert.rejects(start(h.run, paneId), { code: "busy" });
		await herdrOperations(h.run).closePane(paneId); assert.equal((await f.row(paneId)).state, "ended");
	});
	test("a close racing an unresolved open waits, retries discovery and ends the committed session", async t => {
		const f = await make(t), clock = fakeClock(); let missed = 0;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			const answer = await f.core.request(q, ms);
			if (q.op !== "open") return answer;
			clock.advance(10_000); throw new HerdrError("core_error", `still starting: ${q.id}`);
		}, async list(ms) {
			if (!missed++) throw new HerdrError("socket_error", "restarting");
			return f.core.list(ms);
		} }, clock);
		const { paneId } = await reserve(h.run, f.cwd);
		const opening = start(h.run, paneId), closing = herdrOperations(h.run).closePane(paneId);
		await assert.rejects(start(h.run, paneId), { code: "busy" });
		const [opened, closed] = await Promise.allSettled([opening, closing]);
		assert.equal(opened.status, "rejected");
		assert.equal(opened.reason.code, "open_unknown"); assert.match(opened.reason.message, /outcome unknown/);
		await assert.rejects(start(h.run, paneId), { code: "pane_not_found" });
		assert.equal(closed.status, "fulfilled"); assert.equal((await f.row(paneId)).state, "ended");
	});
	for (const stale of [false, true]) test(stale ? "stale worker identity is frozen at the last read" : "clock rollback cannot extend a worker lease", async t => {
		const f = await main(t), clock = fakeClock(), id = await herdrOperations(f.run).splitPane(f.id, f.cwd);
		await f.run(["pane", "run", id, "echo hey"]);
		const worker = f.host(id, f.core, clock), peer = f.host(undefined, f.core, {
			...clock, now: () => clock.now() - (!stale && clock.elapsed() > 0 ? 3600_000 : 0),
		});
		await f.core.request({ op: "label", id: id.slice(5), set: { file: "/s.jsonl" } });
		await worker.call("pane.report_metadata", { pane_id: id, tokens: { piha_delegated_v1: "live" }, ttl_ms: 15000 });
		assert.equal((await get(peer, id)).agent, "pi");
		if (stale) await f.away();
		clock.advance(stale ? 60_000 : 1);
		const row = (await panes(peer.run)).find(p => p.pane_id === id);
		assert.equal(row?.agent, stale ? "pi" : undefined); assert.equal(row?.agent_session?.value, stale ? "/s.jsonl" : undefined);
	});
	test("worker evidence expires even with a persistent file; a shell cannot identify its foreground", async t => {
		const f = await main(t), clock = fakeClock(), id = await herdrOperations(f.run).splitPane(f.id, f.cwd);
		await f.run(["pane", "run", id, "echo hey"]);
		const s = await f.row(id), worker = f.host(id, f.core, clock), peer = f.host(undefined, f.core, clock);
		const mark = (value: string | null) => worker.call("pane.report_metadata", { pane_id: id, tokens: { piha_delegated_v1: value }, ttl_ms: 15000 });
		await f.core.request({ op: "label", id: s.id, set: { file: "/s.jsonl" } });
		await mark("live"); clock.advance(10_000); await mark("live"); clock.advance(5000);
		assert.equal((await get(peer, id)).agent_session?.value, "/s.jsonl");
		assert.equal((await get(peer, id)).agent, "pi");
		// The parent would see the same file on every poll. It must not be able to renew its own evidence.
		const parent = f.host(f.id, f.core, clock);
		await assert.rejects(parent.call("pane.report_metadata", { pane_id: id, tokens: { piha_delegated_v1: "live" }, ttl_ms: 15000 }), { code: "unsupported" });
		clock.advance(10_000);
		const expired = await get(peer, id);
		assert.equal(expired.agent, undefined); assert.equal(expired.agent_session, undefined);
		assert.equal(expired.tokens?.piha_delegated_v1, undefined);
		await assert.rejects(peer.call("agent.prompt", { target: id, text: "no" }), { code: "agent_not_found" });
		assert.equal((await socketProcessReader(peer.call)(id))?.foreground_processes, undefined);
		assert.deepEqual((await f.row(id)).labels, { ...s.labels, file: "/s.jsonl" });
		await mark("live"); await mark(null); assert.equal((await get(peer, id)).agent, undefined);
		await mark("live"); await f.away(); await f.back(); assert.equal((await get(peer, id)).agent_session, undefined);
		await mark("live"); assert.equal((await get(peer, id)).agent_session?.value, "/s.jsonl");
	});
	test("close waits for the holder's kill even across a failed list after end", async t => {
		const f = await make(t), clock = fakeClock(); let ended = false, missed = false;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			const r = await f.core.request(q, ms); if (q.op === "end") ended = true; return r;
		}, async list(ms) {
			if (ended && !missed) { missed = true; throw new HerdrError("closed", "reply lost"); }
			return f.core.list(ms);
		} }, f.server.delayEnd ? clock : undefined);
		const { paneId } = await reserve(h.run, f.cwd);
		await start(h.run, paneId, "slow"); await f.ready(paneId);
		f.server.delayEnd?.(clock);
		await herdrOperations(h.run).closePane(paneId);
		assert.ok(missed); assert.equal((await f.row(paneId)).state, "ended");
	});
	test("tab close waits for a split opening across its list, and drops an unused split", async t => {
		const f = await main(t), before = await f.core.list(); let opening: Promise<unknown>, pending = false;
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			const answer = await f.core.request(q, ms); pending = false; return answer;
		}, async list(ms) {
			if (pending) { await opening; return before; }
			return f.core.list(ms);
		} });
		const ops = herdrOperations(h.run), child = await ops.splitPane(f.id, f.cwd), spare = await ops.splitPane(f.id, f.cwd);
		pending = true; opening = start(h.run, child, "member");
		await Promise.all([opening, ops.closeTab(f.id)]);
		await assert.rejects(start(h.run, spare), /pane_not_found/);
		assert.deepEqual((await f.core.list()).sessions.map(s => s.state), ["ended", "ended"]);
	});
	test("send_input with Enter is one ordered input, not a paste then a second request", async t => {
		const f = await main(t), writes: unknown[] = [];
		const h = f.host(undefined, { ...f.core, request(q, ms) {
			if (q.op === "input") writes.push(q); return f.core.request(q, ms);
		} });
		await h.call("pane.send_input", { pane_id: f.id, text: "once", keys: ["enter"] });
		assert.deepEqual(writes, [{ op: "input", id: f.id.slice(5), text: "once", enter: true }]);
	});
	test("a session change after the paste reports partial delivery and sends no keys", async t => {
		const f = await main(t), inputs: string[] = [];
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			const r = await f.core.request(q, ms);
			if (q.op === "input") {
				inputs.push(q.text ?? "not text"); await f.core.request({ op: "end", id: q.id });
			}
			return r;
		} });
		await assert.rejects(h.call("pane.send_input", { pane_id: f.id, text: "once", keys: ["alt+enter"] }), { code: "partial_input", message: /text sent, keys not sent/ });
		assert.deepEqual(inputs, ["once"]);
	});
	test("a lost key acknowledgement after the paste reports uncertainty, not a safe retry", async t => {
		const f = await main(t);
		const h = f.host(undefined, { ...f.core, async request(q, ms) {
			const reply = await f.core.request(q, ms);
			if (q.op === "input" && q.keys) throw new HerdrError("closed", "reply lost");
			return reply;
		} });
		await assert.rejects(h.call("pane.send_input", { pane_id: f.id, text: "once", keys: ["alt+enter"] }), { code: "partial_input", message: /text sent, key delivery unknown/ });
		await f.received(f.id, "\x1b[200~once\x1b[201~\x1b\r");
	});
	for (const state of ["lost", "stuck"] as const) test(`${state} is visible but detached until closed`, async t => {
		const f = await make(t), h = f.host(), id = `core:${state}`;
		const resume = state === "lost" ? { argv: ["pi", "--session", state], cwd: f.cwd } : undefined;
		await f.core.request({ op: "open", argv: ["/bin/cat"], id: state, key: state, cwd: f.cwd, on_loss: "tell", resume });
		await f.server.kill(await f.row(id)); await until(async () => (await f.row(id)).state === state ? true : undefined);
		assert.equal((await get(h, id)).agent, undefined);
		await assert.rejects(h.call("agent.prompt", { target: id, text: "no" }), { code: "detached" });
		await herdrOperations(h.run).closePane(id); assert.equal((await f.row(id)).state, "ended");
	});
	test("end withdraws the resume command", async t => {
		const { row, run, id } = await main(t), before = await row(id);
		assert.deepEqual(before.resume?.argv, ["pi", "--session", "main"]);
		await assert.rejects(start(run, id), { code: "pane_not_found" }); await run(["pane", "close", id]);
		const ended = await until(async () => { const s = await row(id); return s.state === "ended" ? s : undefined; });
		assert.equal(ended.resume, null); assert.deepEqual(ended.life.reopen, before.resume);
	});
	test("a signal restarts the same session", async t => {
		const { kill, row, id } = await main(t), old = await row(id);
		await kill(id); const next = await row(id);
		assert.notEqual(next.pid, old.pid); assert.equal(next.id, old.id); assert.equal(next.state, "running");
		assert.ok(next.life.losses.length);
	});
	test("a duplicate resume is refused", async t => {
		const { run, cwd, core } = await main(t);
		const { paneId } = await reserve(run, cwd);
		await assert.rejects(run(["agent", "start", "other", "--kind", "pi", "--pane", paneId, "--", "--session", join(cwd, "main.jsonl")]), { code: "core_error", message: /duplicate resume/ });
		assert.equal((await core.list()).sessions.length, 1);
		await assert.rejects(herdrOperations(run).closePane(paneId), { code: "pane_not_found" });
		await assert.rejects(start(run, paneId), { code: "pane_not_found" });
		await start(run, (await reserve(run, cwd)).paneId, "other");
	});
	test("the child sees SBCORE_HOME, its role and its Herdr socket", async t => {
		const { ready, id, cwd } = await main(t);
		assert.ok((await ready(id)).includes(`ready ${cwd} main /private/herdr`));
	});
	test("CLI raw text, keys and plain screen", async t => {
		const f = await main(t);
		await f.run(["pane", "send-text", f.id, "/reload"]);
		await f.run(["pane", "send-keys", f.id, "enter"]);
		await f.received(f.id, "/reload\r");
		assert.match(await f.run(["pane", "read", f.id, "--lines", "20"]), /ready /);
	});
	test("layout, process facts and snapshot describe the same pane; Herdr stays in the result", async t => {
		const f = await main(t), { id, h, call, run, row } = f, s = await row(id);
		h.addPane("wA:p1", "wA:t1");
		const { snapshot } = await call("session.snapshot", {}) as { snapshot: { panes: unknown[] } };
		assert.deepEqual(snapshot.panes, await panes(run));
		assert.deepEqual(snapshot.panes[1], await get(f, id));
		const { layout } = await call("pane.layout", { pane_id: id }) as { layout: { panes: { rect: { width: number } }[] } };
		assert.equal(layout.panes[0]!.rect.width, s.size![0]);
		assert.equal((await socketProcessReader(call)(id))?.foreground_processes?.[0]?.pid, s.pid);
	});
}

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createTab, panes, place, report, startPi, tabs, type HerdrCall, type HerdrRun, type Pane } from "../src/herdr.ts";
import type { HerdrEvents } from "../src/server-watch.ts";
import { herdrOperations } from "../src/terminal/herdr.ts";

export interface Host { run: HerdrRun; call: HerdrCall; events: HerdrEvents }
export interface Fixture {
	cwd: string; missing: string;
	client(self?: string): Host;
	kill(id: string): Promise<void>;
	away(): Promise<void>;
	back(): Promise<void>;
	lostAnswer(id: string): Promise<number>;
	received(id: string, bytes: string): Promise<void>;
}
// A restore invokes bare `pi`. In a private core it must resolve only to the recorder.
export const reserve = (run: HerdrRun, cwd: string) => createTab(run, "wA", cwd, ["STRAW_BOSS_ROLE=main", `PATH=${cwd}:/usr/bin:/bin`], "work");
export const start = (run: HerdrRun, pane: string, name = "main") => startPi(run, async () => assert.fail("unexpected busy"), name, pane, ["--session", name]);
export const get = async (host: Host, pane_id: string) => (await host.call("pane.get", { pane_id }) as { pane: Pane }).pane;

export function contract(make: (t: TestContext) => Promise<Fixture>) {
	async function opened(t: TestContext) {
		const f = await make(t), host = f.client(), { run } = host, ops = herdrOperations(run);
		const open = async () => {
			const { paneId } = await reserve(run, f.cwd);
			await report(run, "pane", paneId, { sb_open_main: "1" });
			await start(run, paneId);
			return paneId;
		};
		const id = await open();
		return { ...host, f, ops, open, id, peer: f.client(id), token: (v: string | null) => report(run, "pane", id, { x: v }) };
	}
	type Case = (w: Awaited<ReturnType<typeof opened>>, t: TestContext) => Promise<void>;
	const check = (name: string, run: Case) => test(name, { timeout: 35000 }, async t => run(await opened(t), t));
	check("list and get agree", async ({ run, id, peer }) => {
		const p = await get(peer, id);
		assert.equal(p.agent, "pi");
		assert.equal(p.tokens?.sb_open_main, "1");
		assert.deepEqual((await panes(run, "wA")).find(x => x.pane_id === id), p);
		assert.ok(!(await panes(run, "wB")).some(x => x.pane_id === id));
	});
	check("renaming leaves the place intact", async ({ run, id, peer }) => {
		const before = await place(peer.run);
		await run(["pane", "rename", id, "one"]);
		assert.equal((await get(peer, id)).label, "one");
		await run(["tab", "rename", before.tabId, "two"]);
		assert.equal((await tabs(run, "wA")).find(t => t.tab_id === before.tabId)?.label, "two");
		assert.deepEqual(await place(peer.run), before);
	});
	check("park and wake in the same workspace", async ({ ops, id, peer, open }) => {
		const old = await get(peer, id);
		await ops.closePane(id);
		const next = await get(peer, await open());
		assert.equal(next.workspace_id, old.workspace_id);
		assert.notEqual(next.pane_id, id);
		assert.ok(!(await panes(peer.run)).some(p => p.pane_id === id));
	});
	check("closing twice leaves it closed", async ({ ops, id, run }) => {
		await ops.closePane(id); await ops.closePane(id);
		assert.ok(!(await panes(run)).some(p => p.pane_id === id));
	});
	check("unknown id", async ({ peer, f }) => { await assert.rejects(get(peer, f.missing), /pane_not_found/); });
	check("set a token", async ({ token, id, run }) => {
		await token("a=b"); assert.equal((await panes(run)).find(p => p.pane_id === id)?.tokens?.x, "a=b");
	});
	check("clear only the named token", async ({ token, id, peer }) => {
		await token("x"); await token(null);
		assert.deepEqual((await get(peer, id)).tokens, { sb_open_main: "1" });
	});
	check("two clients see each other's tokens", async ({ peer, token, id, run }) => {
		await Promise.all([token("one"), report(peer.run, "pane", id, { y: "two" })]);
		assert.equal((await get(peer, id)).tokens?.x, "one");
		assert.equal((await panes(run)).find(p => p.pane_id === id)?.tokens?.y, "two");
	});
	check("token update arrives by event", async ({ token, id, peer }, t) => {
		const ready = Promise.withResolvers<void>(), seen = Promise.withResolvers<void>();
		t.after(peer.events(["pane.updated"], e => {
			if (!e) return ready.resolve();
			const pane = e.data.pane as Pane;
			if (e.event === "pane_updated" && pane?.pane_id === id && pane.tokens?.x === "通知") seen.resolve();
		}));
		await ready.promise; await token("通知"); await seen.promise;
	});
	check("tokens expire on relaunch", async ({ token, id, f, peer }) => {
		await token("old"); await f.kill(id);
		assert.deepEqual((await get(peer, id)).tokens, {});
		await token("new"); assert.deepEqual((await get(peer, id)).tokens, { x: "new" });
	});
	check("a kill replaces the terminal or removes the pane", async ({ id, f, peer }) => {
		const old = await place(peer.run); assert.ok(old.terminalId);
		await f.kill(id);
		assert.notEqual((await panes(peer.run)).find(p => p.pane_id === id)?.terminal_id, old.terminalId);
	});
	check("raw text", async ({ call, id, f }) => {
		await call("pane.send_text", { pane_id: id, text: "字\x1b" }); await f.received(id, "字\x1b");
	});
	check("prompt with Enter", async ({ call, id, f }) => {
		await call("agent.prompt", { target: id, text: "hello" }); await f.received(id, "\x1b[200~hello\x1b[201~\r");
	});
	for (const keys of [["enter"], ["alt+enter"], ["esc", "enter"]]) check(`send_input pastes before ${keys.join(", ")}`, async ({ call, id, f }) => {
		await call("pane.send_input", { pane_id: id, text: "one\n\t@two", keys });
		await f.received(id, `\x1b[200~one\n\t@two\x1b[201~${keys[0] === "enter" ? "" : "\x1b"}\r`);
	});
	check("no write after end", async ({ ops, call, id }) => {
		await ops.closePane(id); await assert.rejects(call("agent.prompt", { target: id, text: "no" }), /pane_not_found/);
	});
	check("a lost answer does not repeat a write", async ({ id, f }) => assert.equal(await f.lostAnswer(id), 1));
	check("a worker split shares its parent's tab", async ({ ops, peer, id, f, run, call }) => {
		const split = await ops.splitPane(id, f.cwd);
		if (split.startsWith("core:")) {
			const script = `${f.cwd}/inspect.sh`;
			writeFileSync(script, "read answer\n");
			await call("pane.run", { pane_id: split, script, file: `${f.cwd}/child.jsonl` });
		} else await run(["pane", "run", split, "read answer"]);
		assert.notEqual(split, id);
		assert.equal((await get(peer, split)).tab_id, (await get(peer, id)).tab_id);
		if (!split.startsWith("core:")) await assert.rejects(peer.call("agent.prompt", { target: split, text: "no" }), { code: "agent_not_found" });
	});
	check("concurrent listings", async ({ run, peer, id }) => {
		const [a, b] = await Promise.all([panes(run), panes(peer.run)]);
		assert.deepEqual(a, b); assert.equal(a.filter(p => p.pane_id === id).length, 1);
	});
	check("host away and back", async ({ run, peer, id, f }, t) => {
		const first = Promise.withResolvers<void>(), back = Promise.withResolvers<void>();
		let ready = false;
		t.after(peer.events(["pane.updated"], e => { if (!e) (ready ? back : first).resolve(); }));
		await first.promise; await f.away();
		await assert.rejects(get(peer, id));
		await assert.rejects(run(["agent", "prompt", id, "no"]));
		ready = true; await f.back(); await back.promise;
		assert.equal((await get(peer, id)).pane_id, id);
	});
	check("ids fit the intercom namespace", async ({ peer }) => {
		const { paneId, tabId } = await place(peer.run);
		for (const id of [paneId, tabId]) assert.ok(id.length > 0 && id.length <= 24);
	});
}

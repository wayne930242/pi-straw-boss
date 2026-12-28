import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { localEndpoint } from "../src/endpoint.ts";
import { panes, report } from "../src/herdr.ts";
import { coreClient, type CoreClient } from "../src/sbcore/client.ts";
import { resolvePane } from "../src/sbcore/ids.ts";
import type { Session } from "../src/sbcore/protocol.ts";
import { routeCore } from "../src/sbcore/router.ts";
import { socketProcessReader } from "../src/terminal/herdr-processes.ts";
import { FakeHerdr } from "./fakes.ts";
import { contract, get, reserve, start } from "./host-contract.ts";

interface Server {
	away(): Promise<void>; back(): Promise<void>; close(): Promise<void>; kill(row: Session): Promise<void>;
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
	const host = (self?: string, c = core) => routeCore({
		run: h.runFor(""), api: h.api, events: () => () => {},
		call: async method => {
			if (method === "session.snapshot") return { snapshot: { panes: h.panes, tabs: h.tabs, workspaces: h.workspaces } };
			assert.fail(`core leaked to Herdr: ${method}`);
		},
	}, c, { self: self?.slice(5), pi: join(home, "pi"), newMains: true, herdrSocket: "/private/herdr",
		sessionId: path => path === join(home, "main.jsonl") ? "main" : undefined });
	const screen = async (id: string) => (await host().call("pane.read", { pane_id: id }) as { read: { text: string } }).read.text;
	async function ready(id: string) { return until(async () => { const s = await screen(id); return s.includes("ready ") ? s : undefined; }); }
	return {
		core, server, row, ready, h, cwd: home, missing: "core:unknown", away: server.away, back: server.back,
		client(self?: string) {
			const base = host(self);
			return { ...base, async run(args: string[]) {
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
			const output = await until(async () => { const s = await screen(id); return s.includes(hex) ? s : undefined; });
			assert.equal(output.trim().split("\n").at(-1)?.trim(), hex);
		},
	};
}

export function coreContract(serve: (home: string, client: CoreClient) => Promise<Server>) {
	const make = (t: TestContext) => fixture(t, serve);
	contract(make);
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
	async function main(t: TestContext) {
		const f = await make(t), host = f.client(), { paneId: id } = await reserve(host.run, f.cwd);
		await start(host.run, id);
		return { ...f, ...host, id };
	}
	test("end withdraws the resume command", async t => {
		const { row, run, id } = await main(t), before = await row(id);
		assert.ok(before.resume); await run(["pane", "close", id]);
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
		await assert.rejects(run(["agent", "start", "other", "--kind", "pi", "--pane", paneId, "--", "--session", join(cwd, "main.jsonl")]), /duplicate resume/);
		assert.equal((await core.list()).sessions.length, 1);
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

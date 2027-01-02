import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HerdrError, panes, type Session } from "../src/herdr.ts";
import { createHost } from "../src/host.ts";
import { hostFor } from "../src/hostpick.ts";
import { tabChannels } from "../src/tabchannel.ts";
import type { Channel, Kit } from "../src/state.ts";
import { located } from "../src/sbcore/location.ts";
import { fakeClock } from "./fake-clock.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";

for (const via of ["tab", "viewer"]) test(`${via}: only missing and not_hosted locations are filled; no stale pid or broker mutation`, async t => {
	const f = await fixture(t, fakeCore), id = "abc";
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
	await f.core.request({ op: "open", id, key: id, cwd: f.cwd, argv: ["pi"], labels: { group: "wA", title: "work" } });
	const { pid } = f.server.rows.get(id)!;
	const list: Session[] = [{ id: "a", pid }, { id: "b", pid, herdrLocation: { status: "not_hosted" } },
		{ id: "c", pid, herdrLocation: { status: "current", paneId: "p" } }, { id: "d", pid: 999 }];
	const channel: Channel = { listSessions: async () => list, snapshot: () => ({ connected: true, supported: true }), publish() {}, commitState() {} };
	const env = { HERDR_PANE_ID: "p" }, cfg = { ...hostFor({ run: f.h.runFor("p"), stateDir: f.cwd, env }), stateDir: f.cwd, env };
	const kit = { cfg, guiDir: f.cwd, s: { at: { tabId: "t" } }, pi: { on() {}, events: { emit: (_: string, r: { onReady(c: Channel): void }) => r.onReady(channel) } } } as unknown as Kit;
	const sessions = via === "tab" ? tabChannels(kit, () => {}).connect(true).listSessions : createHost(kit, { connected: async () => {} }).sessions;
	const got = await sessions();
	assert.deepEqual(got.map(s => s.herdrLocation?.paneId), ["core:abc", "core:abc", "p", undefined]);
	assert.equal(got[0]?.herdrLocation?.tab?.label, "work"); assert.equal(got[1]?.herdrLocation?.workspace?.id, "wA");
	assert.equal(list[0]?.herdrLocation, undefined);
	await f.away(); assert.deepEqual(await sessions(), list);
});

for (const state of ["stuck", "partial"] as const) test(`${state}: a broker pid is no proof of a location`, async t => {
	const f = await fixture(t, fakeCore), id = "abc";
	await f.core.request({ op: "open", id, key: id, cwd: f.cwd, argv: ["pi"], labels: { group: "wA" } });
	const row = f.server.rows.get(id)!;
	if (state === "partial") await f.server.silence(row); else row.state = state;
	const list = [{ id: "other", pid: row.pid }];
	assert.deepEqual(await located({ listSessions: async () => list }, f.core)(), list);
});

test("broker and pane reads share the five-second pause after a timeout", async t => {
	const f = await fixture(t, fakeCore), clock = fakeClock();
	t.mock.method(performance, "now", clock.elapsed);
	let calls = 0;
	const silent = { ...f.core, async list() { calls++; throw new HerdrError("timeout", "silent"); } };
	const h = f.host(undefined, silent), sessions = located({ listSessions: async () => [{ id: "a", pid: 101 }] }, { ...silent });
	await panes(h.run); clock.advance(4999); await sessions(); assert.equal(calls, 1);
	clock.advance(1); await sessions(); await panes(h.run); assert.equal(calls, 2);
	clock.advance(5000); await panes(h.run); assert.equal(calls, 3);
});

test("a Herdr send does not need a pane list with the core trial configured", async t => {
	const f = await fixture(t, fakeCore);
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd, newAgents: "herdr" } }));
	const calls: string[][] = [], { run } = hostFor({ stateDir: f.cwd, run: async args => {
		calls.push(args); if (args[1] === "list") throw new Error("list unavailable"); return "{}";
	} });
	const send = ["pane", "send-text", "wA:p1", "hello"];
	await run(send); assert.deepEqual(calls, [send]);
});

test("hostFor routes calls, snapshots, CLI lists and events, reserving only new mains in core when enabled", async t => {
	const f = await fixture(t, fakeCore);
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd, newAgents: "core" } }));
	const opts = { stateDir: f.cwd, env: {}, call: async () => ({ snapshot: { panes: f.h.panes, tabs: f.h.tabs, workspaces: f.h.workspaces } }), events: () => () => {} };
	f.h.addPane("p", "t");
	await f.core.request({ op: "open", id: "abc", key: "k", cwd: f.cwd, argv: ["pi"], labels: { group: "wA" } });
	const host = hostFor(opts), cli = hostFor({ ...opts, run: f.h.runFor("p") });
	assert.deepEqual((await host.world("wA")).panes.map(p => p.pane_id), ["p", "core:abc"]);
	assert.deepEqual((await panes(cli.run)).map(p => p.pane_id), ["p", "core:abc"]);
	await host.api("pane.rename", { pane_id: "core:abc", title: "new" });
	assert.equal(f.server.rows.get("abc")?.labels.title, "new");
	assert.equal((await host.call("pane.process_info", { pane_id: "core:abc" }) as { process_info: { pane_id: string } }).process_info.pane_id, "core:abc");
	const ready = Promise.withResolvers<void>();
	const stop = host.events(["pane.created"], e => { if (!e) ready.resolve(); });
	try { await ready.promise; } finally { stop(); }
	const create = (role: string) => cli.run(["tab", "create", "--workspace", "wA", "--cwd", f.cwd, "--env", `STRAW_BOSS_ROLE=${role}`]);
	for (const role of ["tower", "train", "member"]) assert.doesNotMatch(await create(role), /core:/);
	for (const role of ["main", "ship-reviewer", "ship-joiner"]) assert.match(await create(role), /core:/, role);
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
	for (const role of ["main", "ship-reviewer"]) assert.doesNotMatch(await create(role), /core:/, role);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { normalize } from "node:path";
import { test, type TestContext } from "node:test";
import { panes, report, tabs } from "../src/herdr.ts";
import { newId, paneId, resolvePane } from "../src/sbcore/ids.ts";
import { asPane, asTabs } from "../src/sbcore/rows.ts";
import { coreContract, fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { get, reserve, start } from "./host-contract.ts";
import { reachable } from "./value-imports.ts";

coreContract(fakeCore);

test("neither pi nor the server loads the core adapter", () => {
	const { pi } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { pi: { extensions: string[] } };
	const roots = ["src/index.ts", "src/server/main.ts", "src/server/cli.ts"].map(normalize);
	for (const entry of new Set([...roots, ...pi.extensions.map(normalize)])) {
		const files = reachable(entry);
		if (roots.includes(entry)) assert.ok(files.size > 3, entry);
		assert.deepEqual([...files].filter(x => /^src[\\/]sbcore[\\/]/.test(x)), []);
	}
});
test("generated protocol types match the copied schema", () => {
	execFileSync(process.execPath, ["scripts/sbcore-types.mjs", "--check"]);
});
test("ids fit even for core's 32 characters and ambiguous prefixes never pick a winner", () => {
	const a = "a".repeat(32), b = "a".repeat(19) + "b";
	assert.match(newId(), /^[a-f0-9]{16}$/);
	for (const id of ["a", newId(), a]) {
		assert.ok(paneId(id).length <= 24);
		assert.equal(resolvePane([{ id }], paneId(id)).id, id);
	}
	assert.throws(() => resolvePane([{ id: a }, { id: b }], paneId(a)), /ambiguous/);
	assert.throws(() => resolvePane([{ id: a }], paneId("a")), /pane_not_found/);
});
async function main(t: TestContext) {
	const f = await fixture(t, fakeCore), host = f.client(), { paneId: id } = await reserve(host.run, f.cwd);
	await start(host.run, id);
	return { ...f, ...host, id };
}
test("only a running pi or a marked worker is an agent; siblings keep the main's tab", async t => {
	const f = await main(t), s = await f.row(f.id);
	const shell = { ...s, id: "worker", argv: ["/bin/sh"], labels: { group: "wA", tab: f.id, file: "/session", title: "worker" } };
	for (const [row, agent] of [[s, "pi"], [shell, undefined], [{ ...s, state: "lost" }, undefined],
		[{ ...shell, detail: { sbWorker: "previous launch", until: Date.now() + 15000 } }, undefined]] as const) {
		assert.equal(asPane(row).agent, agent);
	}
	assert.equal(asPane(shell).agent_session, undefined);
	assert.deepEqual(asTabs([shell, s]), [{ tab_id: f.id, workspace_id: "wA", label: "work" }]);
});
test("untagged transitions become created, detected and closed in order", { timeout: 10000 }, async t => {
	const f = await fixture(t, fakeCore), host = f.client(), seen: string[] = [];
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
test("an incompatible replacement cannot take a write", async t => {
	const f = await main(t);
	f.server.obsolete();
	await assert.rejects(report(f.run, "pane", f.id, { x: "no" }), /incompatible/);
});
test("a lost open answer reuses its key; an unattached live holder isn't a gone pane", async t => {
	const f = await fixture(t, fakeCore), host = f.client(), { paneId: id } = await reserve(host.run, f.cwd);
	f.server.loseOpen(); await start(host.run, id);
	assert.equal(f.server.opened.length, 2); assert.deepEqual(f.server.opened[0], f.server.opened[1]);
	f.server.detach();
	await assert.rejects(host.call("pane.send_text", { pane_id: id, text: "x" }), { code: "detached" });
});
test("a starting session cannot acknowledge a token tagged with pid zero", async t => {
	const f = await main(t), row = await f.row(f.id);
	f.server.starting(row);
	await assert.rejects(report(f.run, "pane", f.id, { x: "lost" }), { code: "detached" });
	assert.deepEqual((await f.row(f.id)).labels, row.labels);
});
test("stale rows remain listed without a status and cannot authorize a write or close", async t => {
	const f = await main(t), s = f.server.rows.get(f.id.slice(5))!;
	s.status = "working";
	assert.equal((await panes(f.run))[0]?.agent_status, "working");
	await f.away(); const [cached] = await panes(f.run);
	assert.equal(cached?.pane_id, f.id); assert.ok(!("agent_status" in cached!));
	await assert.rejects(f.run(["pane", "close", f.id]));
	await f.back(); assert.equal((await get(f, f.id)).agent, "pi");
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

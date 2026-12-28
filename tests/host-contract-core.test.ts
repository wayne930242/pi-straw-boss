import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { normalize } from "node:path";
import { test, type TestContext } from "node:test";
import { report } from "../src/herdr.ts";
import { herdrOperations } from "../src/terminal/herdr.ts";
import { newId, paneId, resolvePane } from "../src/sbcore/ids.ts";
import { asPane, asTabs } from "../src/sbcore/rows.ts";
import { coreContract, fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { reserve, start } from "./host-contract.ts";
import { reachable } from "./value-imports.ts";

coreContract(fakeCore);

test("the host picker owns the adapter, not the light pi entry", () => {
	const router = normalize("src/sbcore/router.ts");
	assert.ok(reachable(normalize("src/hostpick.ts")).has(router));
	assert.ok(!reachable(normalize("src/index.ts"), false).has(router));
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
test("pane.run opens the command once, without typing into a shell or reusing a running pane", async t => {
	const f = await main(t), writes: string[] = [];
	const host = f.host(undefined, { ...f.core, request(q, ms) { writes.push(q.op); return f.core.request(q, ms); } });
	const pane = await herdrOperations(host.run).splitPane(f.id, f.cwd);
	await host.run(["pane", "run", pane, "echo hey"]);
	await assert.rejects(host.run(["pane", "run", pane, "again"]), { code: "unsupported" });
	assert.deepEqual(writes, ["open"]);
	assert.deepEqual((await f.row(pane)).argv, ["/bin/sh", "-c", "echo hey"]);
});
test("a worker's script and file travel together on open, even across a lost reply", async t => {
	const f = await main(t), pane_id = await herdrOperations(f.run).splitPane(f.id, f.cwd);
	const script = `${f.cwd}/it's a worker.sh`, file = `${f.cwd}/it's a session.jsonl`;
	await assert.rejects(f.call("pane.run", { pane_id, script }), { code: "unsupported" });
	f.server.loseOpen(); await f.call("pane.run", { pane_id, script, file });
	const [open, replay] = f.server.opened.slice(1);
	assert.deepEqual(open, replay);
	assert.deepEqual(open?.argv, ["/bin/bash", script]); assert.equal(open?.on_loss, "tell");
	assert.equal(open?.labels?.file, file); assert.equal(open?.resume, undefined);
	await assert.rejects(f.call("pane.run", { pane_id, script, file }), { code: "unsupported" });
});
test("only running pi and labelled worker programs are agents; siblings keep the main's tab", async t => {
	const f = await main(t), s = await f.row(f.id);
	const worker = { ...s, id: "worker", argv: ["/bin/bash", "/script"], on_loss: "tell" as const, resume: null,
		labels: { group: "wA", tab: f.id, file: "/session", title: "worker" } };
	assert.equal(asPane(s).agent, "pi"); assert.equal(asPane(worker).agent_session?.value, "/session");
	for (const row of [{ ...s, state: "lost" }, { ...worker, state: "stuck" }, { ...worker, labels: {} }] as const) {
		assert.equal(asPane(row).agent, undefined); assert.equal(asPane(row).agent_session, undefined);
	}
	assert.deepEqual(asTabs([worker, s]), [{ tab_id: f.id, workspace_id: "wA", label: "work" }]);
});
test("an incompatible replacement cannot take a write", async t => {
	const f = await main(t);
	f.server.obsolete();
	await assert.rejects(report(f.run, "pane", f.id, { x: "no" }), /incompatible/);
	const next = await reserve(f.run, f.cwd);
	await assert.rejects(start(f.run, next.paneId), { code: "not_sent", message: /incompatible/ });
	assert.equal(f.server.opened.length, 1);
});
test("a lost open answer reuses its key; an unattached live holder isn't a gone pane", async t => {
	const f = await fixture(t, fakeCore), host = f.client(), { paneId: id } = await reserve(host.run, f.cwd);
	f.server.loseOpen(); await start(host.run, id);
	assert.equal(f.server.opened.length, 2); assert.deepEqual(f.server.opened[0], f.server.opened[1]);
	f.server.detach();
	await assert.rejects(host.call("pane.send_text", { pane_id: id, text: "x" }), { code: "detached" });
});

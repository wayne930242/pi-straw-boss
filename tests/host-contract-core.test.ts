import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { normalize } from "node:path";
import { test, type TestContext } from "node:test";
import { report } from "../src/herdr.ts";
import { newId, paneId, resolvePane } from "../src/sbcore/ids.ts";
import { asPane, asTabs } from "../src/sbcore/rows.ts";
import { coreContract, fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { reserve, start } from "./host-contract.ts";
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

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CoreProvider } from "../src/sbcore/surface.ts";
import { HerdrError } from "../src/herdrmodel.ts";
import { hostSurfaceBinding } from "../src/host/host-surface.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";

for (const locale of ["en", "zh-TW"]) test(`core steer refuses typing and offers cancel and resume (${locale})`, async t => {
	const f = await fixture(t, fakeCore);
	const saved = process.env; process.env = { ...saved, PI_CODING_AGENT_DIR: f.cwd }; t.after(() => { process.env = saved; });
	mkdirSync(join(f.cwd, "straw-boss"));
	writeFileSync(join(f.cwd, "straw-boss", "config.json"), JSON.stringify({ locale }));
	const worker = new CoreProvider("core:main", f.core, f.host().call);
	assert.throws(() => worker.runCommand(), locale === "en" ? /cancel.*resume/i : /取消.*接續/);
});

test("cleanup of a refused worker cannot end the existing id", async t => {
	const f = await fixture(t, fakeCore);
	await f.core.request({ op: "open", id: "main", key: "main", argv: ["pi"], cwd: f.cwd, labels: { group: "wA" }, on_loss: "restore" });
	const host = f.host(undefined, { ...f.core, async request(q, ms) {
		if (q.op === "open") throw new HerdrError("core_error", "invalid or existing id");
		return f.core.request(q, ms);
	} });
	const worker = new CoreProvider("core:main", f.core, host.call);
	const id = await worker.createSurface({ cwd: f.cwd, name: "worker" });
	await f.core.request({ op: "open", id: id.slice(5), key: "other", argv: ["pi"], cwd: f.cwd, on_loss: "tell" });
	await assert.rejects(worker.runScript(id, "echo hello", { scriptPath: join(f.cwd, "script"), scriptPreamble: `# Session: ${f.cwd}/a` }), /existing id/);
	await worker.closeSurface(id);
	assert.equal((await f.row(id)).state, "running");
});

for (const kind of ["launch", "resume", "codex"]) test(`core host runs the ${kind} script beside its main`, async t => {
	const f = await fixture(t, fakeCore), saved = process.env;
	await f.core.request({ op: "open", id: "main", key: "main", argv: ["pi"], cwd: f.cwd, labels: { group: "wA" }, on_loss: "restore" });
	const owner = () => hostSurfaceBinding.createProvider({ backend: "legacy" }, { mode: "grouped", maxPerTab: 2, direction: "right" }, () => "/bin/bash");
	process.env = { ...saved, SBCORE_HOME: f.cwd, SBCORE_ID: "main", HERDR_SOCKET_PATH: "/test" };
	delete process.env.HERDR_ENV; delete process.env.HERDR_PANE_ID;
	t.after(() => { process.env = saved; owner(); });
	const host = owner(); assert.equal(host.name, "core"); assert.equal(hostSurfaceBinding.markers?.(), undefined);
	const scriptPath = join(f.cwd, "worker's script.sh"), file = join(f.cwd, "worker's session.jsonl");
	const id = await host.createSurface({ cwd: f.cwd, name: "worker" });
	const scriptPreamble = kind === "codex" ? `# codex subagent launch script for worker\n# Surface: ${id}` : `# Subagent ${kind} script for worker\n# Session: ${file}\n# Surface: ${id}`;
	assert.equal(await host.runScript(id, "echo hello", { scriptPath, scriptPreamble }), scriptPath);
	assert.match(readFileSync(scriptPath, "utf8"), /echo hello/);
	const r = await f.row(id); assert.deepEqual(r.argv, ["/bin/bash", scriptPath]);
	if (kind === "codex") assert.equal((await f.host().call("pane.get", { pane_id: id }) as { pane: { agent: string } }).pane.agent, "codex");
	assert.equal(r.on_loss, "tell"); assert.equal(r.labels.file, kind === "codex" ? undefined : file);
	assert.equal(r.labels.group, "wA"); assert.equal(r.labels.tab, "core:main");
	assert.equal((await host.inspectSurface(id)).kind, "present");
	assert.deepEqual((await host.listSurfaces()).map(p => p.id), [id]);
	assert.deepEqual((await host.getProcessInfo(id)).foregroundProcesses[0]?.argv, r.argv);
	await assert.rejects(async () => host.closeSurface("core:main"));
	const back = await f.server.silence(r); assert.equal((await host.inspectSurface(id)).kind, "unavailable"); await back();
	await host.closeSurface(id); assert.equal((await host.inspectSurface(id)).kind, "missing");
	assert.equal((await f.row("core:main")).state, "running");
});

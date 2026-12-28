import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { panes, startPi, createTab } from "../src/herdr.ts";
import { hostFor } from "../src/hostpick.ts";
import { keepViews, showCore } from "../src/sbcore/view.ts";
import { fakeCore } from "./fake-core.ts";
import { fixture } from "./core-contract.ts";
import { World } from "./fakes.ts";

test("both command references and guides cover the opt-in core trial", () => {
	for (const language of ["", "zh-tw/"]) {
		const dir = `site/src/content/docs/${language}`;
		const reference = readFileSync(`${dir}reference/commands.md`, "utf8");
		for (const action of ["on", "off", "show", "attach", "install"]) assert.ok(reference.includes(`/boss core ${action}`), action);
		assert.match(readFileSync(`${dir}guide/core.md`, "utf8"), /newAgents/);
	}
	assert.match(readFileSync("docs/how-it-works.md", "utf8"), /newAgents/);
});

async function setup(t: TestContext, locale = "en") {
	const f = await fixture(t, fakeCore), w = new World(); t.after(() => w.stopAll());
	const config = join(w.stateDir, "config.json"), bin = join(f.cwd, "core's binary"), installed = join(f.cwd, "installed");
	writeFileSync(bin, `#!/bin/sh\n[ "$1" = install ] || exit 2\nprintf '%s' "$SBCORE_HOME" > "${installed}"\n`, { mode: 0o700 });
	writeFileSync(config, JSON.stringify({ locale, core: { home: f.cwd, bin, newAgents: "core" } }));
	const a = w.agent({ id: "boss", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { server: null } }); a.terminalEditor(); await a.start();
	const { run } = hostFor({ stateDir: w.stateDir, run: w.herdr.runFor("wA:p1") });
	const open = async () => {
		const { paneId } = await createTab(run, "wA", f.cwd, ["STRAW_BOSS_ROLE=main"], "Build");
		await startPi(run, async () => {}, "main", paneId, ["--name", "Build"]); return paneId;
	};
	return { ...f, run, open, a, h: w.herdr, installed, config, bin };
}

test("an older sweep cannot close a newer view, and simultaneous shows share one tab", async t => {
	const f = await setup(t), pane = await f.open(), row = await f.row(pane);
	const show = () => showCore(f.run.herdr!, f.bin, f.core, row, true);
	const views = () => f.h.panes.filter(p => p.tokens.sb_view === row.id);
	await keepViews(f.run.herdr!, []); assert.equal(views().length, 1);
	await f.run.herdr!(["pane", "close", views()[0]!.pane_id]);
	await Promise.all([show(), show()]); assert.equal(views().length, 1);
});

test("a sweep and show both recover an expired view token without opening a second tab", async t => {
	const f = await setup(t), pane = await f.open(), row = await f.row(pane);
	const view = f.h.panes.find(p => p.tokens.sb_view === row.id)!;
	delete view.tokens.sb_view;
	await keepViews(f.run.herdr!, [row]); assert.equal(view.tokens.sb_view, row.id);
	delete view.tokens.sb_view;
	await f.a.command(`core show ${row.id}`);
	assert.equal(f.h.typed.length, 1); assert.equal(view.tokens.sb_view, row.id);
	assert.equal(row.labels.view, view.pane_id);
	assert.ok(!(await panes(f.run)).some(p => p.pane_id === view.pane_id));
});

test("one view per new core main; closing only the view lasts across looks", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5);
	const views = () => f.h.panes.filter(p => p.tokens.sb_view === id);
	assert.equal(views().length, 1); const v = views()[0]!;
	assert.equal(v.workspace_id, "wA"); assert.equal(f.h.tabs.find(tab => tab.tab_id === v.tab_id)?.label, "Build");
	assert.match(f.h.typed[0]!.text, new RegExp(`attach ${id}`));
	assert.ok(!(await panes(f.run)).some(p => p.pane_id === v.pane_id));
	await assert.rejects(f.run(["pane", "run", v.pane_id, "echo no"]), /viewer/);
	await f.h.runFor("")(["pane", "close", v.pane_id]);
	assert.equal((await f.row(pane)).state, "running"); await panes(f.run); assert.equal(views().length, 0);
	await f.a.command(`core show ${id}`); await f.a.command(`core show ${id}`); assert.equal(views().length, 1);
	await f.run(["pane", "close", pane]); assert.equal(views().length, 0);
	const another = await f.open(); assert.equal(f.h.panes.filter(p => p.tokens.sb_view).length, 1);
	await f.run(["pane", "close", another]); assert.equal(f.h.panes.filter(p => p.tokens.sb_view).length, 0);
});

for (const locale of ["en", "zh-TW"]) test(`/boss core status, attach, setting and confirmed install (${locale})`, async t => {
	const f = await setup(t, locale), a = f.a, pane = await f.open();
	await a.command("core"); const status = a.notices.at(-1)!.text;
	assert.match(status, locale === "en" ? /1 agent/ : /1 位/); assert.match(status, /attach /); assert.ok(status.includes(pane.slice(5)));
	await a.command(`core attach ${pane}`); assert.match(a.notices.at(-1)!.text, /env SBCORE_HOME=.* attach /);
	await a.command("core off"); assert.equal(JSON.parse(readFileSync(f.config, "utf8")).core.newAgents, "herdr");
	assert.equal((await f.row(pane)).state, "running"); assert.ok(!(await f.open()).startsWith("core:"));
	await a.command("core on"); assert.deepEqual(JSON.parse(readFileSync(f.config, "utf8")), { locale, core: { bin: f.bin, home: f.cwd, newAgents: "core" } });
	for (const consent of [false, true]) {
		const answer = a.command("core install"); await new Promise<void>(resolve => setImmediate(resolve));
		const dialog = a.dialogs.at(-1)!; assert.equal(dialog.kind, "confirm"); assert.ok(!existsSync(f.installed));
		dialog.settle(consent); await answer; assert.equal(existsSync(f.installed), consent);
	}
	assert.equal(readFileSync(f.installed, "utf8"), f.cwd);
});

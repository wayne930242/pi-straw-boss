import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { panes, startPi, createTab } from "../src/herdr.ts";
import { createDeadPanes } from "../src/deadpane.ts";
import { hostFor } from "../src/hostpick.ts";
import { openSuccessor } from "../src/reviver.ts";
import { holdsOpen, keepViews, keepWorkspace, rehome, showCore } from "../src/sbcore/view.ts";
import type { CoreClient } from "../src/sbcore/client.ts";
import { fakeCore } from "./fake-core.ts";
import { fixture } from "./core-contract.ts";
import { until, World } from "./fakes.ts";

test("both command references and guides cover the opt-in core trial", () => {
	for (const language of ["", "zh-tw/"]) {
		const dir = `site/src/content/docs/${language}`;
		const reference = readFileSync(`${dir}reference/commands.md`, "utf8");
		for (const action of ["on", "on all", "off", "off all", "move", "show", "attach", "install"]) assert.ok(reference.includes(`/boss core ${action}`), action);
		const guide = readFileSync(`${dir}guide/core.md`, "utf8");
		assert.match(guide, /(?:updat.*Herdr|Herdr.*更新).*\/boss core show/);
		assert.match(guide, /\/boss core move/); assert.match(guide, /(?:5 minutes|5 分鐘)/);
		assert.match(guide, /(?:command-line flags.*variables|命令列參數.*環境變數)/);
		assert.match(guide, /newAgents/); assert.match(guide, /subagent_cancel.*subagent_resume/);
	}
	assert.match(readFileSync("docs/how-it-works.md", "utf8"), /newAgents[\s\S]*\/boss core move/);
});

async function setup(t: TestContext, locale = "en") {
	const f = await fixture(t, fakeCore), w = new World(); t.after(() => w.stopAll());
	const config = join(w.stateDir, "config.json"), bin = join(f.cwd, "core's binary"), installed = join(f.cwd, "installed");
	writeFileSync(bin, `#!/bin/sh\n[ "$1" = install ] || exit 2\nprintf '%s' "$SBCORE_HOME" > "${installed}"\n`, { mode: 0o700 });
	writeFileSync(config, JSON.stringify({ locale, core: { home: f.cwd, bin, newAgents: "core" } }));
	const a = w.agent({ id: "boss", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { server: null, cwd: () => f.cwd } }); a.terminalEditor(); await a.start();
	const { run } = hostFor({ stateDir: w.stateDir, run: w.herdr.runFor("wA:p1") });
	let n = 0;
	const open = async (cwd = f.cwd) => {
		const { paneId } = await createTab(run, "wA", cwd, ["STRAW_BOSS_ROLE=main"], "Build");
		await startPi(run, async () => {}, `main-${++n}`, paneId, ["--name", "Build"]); return paneId;
	};
	return { ...f, run, open, a, w, h: w.herdr, installed, config, bin };
}

for (const locale of ["en", "zh-TW"]) test(`move asks the server about this pane or an explicit target and reports the result (${locale})`, async t => {
	const { a, w } = await setup(t, locale), requests: unknown[] = [];
	let reason = "";
	w.ask = async r => { requests.push(r); return reason ? { ok: false, error: reason } : { ok: true, pane: "core:next" }; };
	await a.command("core move");
	assert.match(a.notices.at(-1)!.text, /core:next/);
	await a.command("core move 12345678");
	assert.deepEqual(requests, [{ cmd: "core-move", target: "wA:p1" }, { cmd: "core-move", target: "12345678" }]);
	for (const [errors, expected] of [
		[["no server", "unknown command core-move", "restarting"], /Nothing was moved|沒有移動/],
		[["waiting"], /stopped.*still trying|已停止.*繼續嘗試/],
		[["down_failed", "down_expired"], /stopped.*not running|已停止.*沒有執行/],
		[["down_twin", "down_changed"], /main was stopped|主 agent 已停止/],
		[["unconfirmed"], /not confirmed|尚未確認/],
		[["unserved"], /no tower.*Nothing was moved|沒有塔台.*沒有移動/],
	] as const) for (reason of errors) {
		await a.command("core move"); assert.match(a.notices.at(-1)!.text, expected);
	}
	for (reason of ["busy", "editor", "question", "monitor", "loop", "subagents", "main", "file", "changed", "offline", "locked", "twin", "waiting", "failed", "bridge", "unserved"]) {
		await a.command("core move"); const text = a.notices.at(-1)!.text;
		assert.doesNotMatch(text, /[Uu]sage|用法/);
		assert.match(text, locale === "en" ? /[a-z]+ .*\./ : /[\u4e00-\u9fff].*。/);
	}
});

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
	assert.equal(row.labels.view, view.terminal_id);
	assert.ok(!(await panes(f.run)).some(p => p.pane_id === view.pane_id));
});

test("a pane that only took over a view's id after a Herdr restart is nobody's view", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5), bare = f.run.herdr!;
	const stranger = f.h.panes.find(p => p.tokens.sb_view === id)!;
	f.h.restart(false); delete stranger.tokens.sb_view; stranger.agent = "pi";
	assert.ok((await panes(f.run)).some(p => p.pane_id === stranger.pane_id));
	await keepViews(bare, [await f.row(pane)]); assert.equal(stranger.tokens.sb_view, undefined);
	await f.a.command(`core show ${id}`);
	assert.equal(f.h.typed.length, 2); assert.equal(f.h.panes.filter(p => p.tokens.sb_view === id).length, 1);
	const row = await f.row(pane);
	await f.run(["pane", "close", pane]);
	await keepViews(bare, [{ ...row, state: "ended", labels: { ...row.labels, view: stranger.pane_id } }]);
	assert.deepEqual(f.h.panes.filter(p => p.tokens.sb_view), []); assert.ok(f.h.panes.includes(stranger));
});

test("one view per new core main; closing only the view lasts across looks", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5);
	const views = () => f.h.panes.filter(p => p.tokens.sb_view === id);
	assert.equal(views().length, 1); const v = views()[0]!;
	assert.equal(v.workspace_id, "wA"); assert.equal(f.h.tabs.find(tab => tab.tab_id === v.tab_id)?.label, "Build");
	assert.match(f.h.typed[0]!.text, new RegExp(`attach ${id}`));
	assert.ok(!(await panes(f.run)).some(p => p.pane_id === v.pane_id));
	await f.h.runFor("")(["pane", "close", v.pane_id]);
	assert.equal((await f.row(pane)).state, "running"); await panes(f.run); assert.equal(views().length, 0);
	await f.a.command(`core show ${id}`); await f.a.command(`core show ${id}`); assert.equal(views().length, 1);
	await f.run(["pane", "close", pane]); assert.equal(views().length, 0);
	const another = await f.open(); assert.equal(f.h.panes.filter(p => p.tokens.sb_view).length, 1);
	await f.run(["pane", "close", another]); assert.equal(f.h.panes.filter(p => p.tokens.sb_view).length, 0);
});

test("show gives a main whose workspace went with its last tab a new one, with one view", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5);
	await f.run.herdr!(["workspace", "close", "wA"]); assert.equal(f.h.panes.length, 0);
	f.h.workspaces.length = 0; f.h.workspaces.push({ workspace_id: "wB", label: "Other", tokens: {} });
	void f.a.command(`core show ${id}`); await until(() => f.a.dialogs.length, "the question"); f.a.dialogs[0]!.settle(true);
	await until(() => /new workspace/.test(f.a.notices.at(-1)?.text ?? ""), "the view");
	const [view, ...more] = f.h.panes.filter(p => p.tokens.sb_view === id), group = f.h.workspaces.at(-1)!.workspace_id;
	assert.deepEqual(more, []); assert.equal(view!.workspace_id, group); assert.match(f.a.notices.at(-1)!.text, /new workspace.*\/reload/);
	const row = await f.row(pane); assert.equal(row.state, "running"); assert.equal(row.labels.group, group);
	assert.equal((await panes(f.run, group)).find(p => p.pane_id === pane)?.workspace_id, group);
	const n = f.h.workspaces.length; await f.a.command(`core show ${id}`);
	assert.equal(f.h.workspaces.length, n); assert.match(f.a.notices.at(-1)!.text, /Closing it leaves/);
});

test("show leaves a main where it is while Herdr lists nothing, or not on his word", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5), [mine] = f.h.workspaces.splice(0), typed = f.h.typed.length;
	await f.a.command(`core show ${id}`); assert.match(f.a.notices.at(-1)!.text, /lists no workspace yet/); assert.equal(f.a.dialogs.length, 0);
	f.h.workspaces.push({ workspace_id: "wB", label: "Other", tokens: {} });
	const ask = async (yes: boolean) => { const n = f.a.dialogs.length, done = f.a.command(`core show ${id}`); await until(() => f.a.dialogs.length > n, "the question"); return () => (f.a.dialogs[n]!.settle(yes), done); };
	await (await ask(false))(); assert.match(f.a.notices.at(-1)!.text, /was not opened/);
	const answer = await ask(true); f.h.workspaces.push(mine!); await answer(); // it came back while he read
	assert.match(f.a.notices.at(-1)!.text, /Closing it leaves/);
	assert.equal(f.h.workspaces.length, 2); assert.equal(f.h.typed.length, typed); assert.equal((await f.row(pane)).labels.group, "wA");
});

test("the mains of a closed workspace move to one new workspace, also when shown at once; a failed move leaves nothing", async t => {
	const f = await setup(t), one = await f.open(), two = await f.open(), rows = [await f.row(one), await f.row(two)] as const, bare = f.run.herdr!;
	await bare(["workspace", "close", "wA"]);
	const refuses = { ...f.core, request: async (q: Parameters<CoreClient["request"]>[0], ms?: number) => { if (q.op === "label" && q.id === rows[1].id && q.set?.group !== "wA") throw new Error("no"); return f.core.request(q, ms); } } as CoreClient;
	await assert.rejects(rehome(bare, refuses, rows[0]), /no/);
	const open = () => f.h.workspaces.map(w => w.workspace_id); assert.deepEqual(open(), ["wB"]);
	assert.deepEqual([(await f.row(one)).labels.group, (await f.row(two)).labels.group], ["wA", "wA"]);
	const [a, b] = await Promise.all(rows.map(r => rehome(bare, f.core, r)));
	assert.equal(open().length, 2); assert.equal(a!.mains, 2);
	for (const g of [a!.row.labels.group, b!.row.labels.group, (await f.row(one)).labels.group, (await f.row(two)).labels.group]) assert.equal(g, open()[1]);
	assert.deepEqual(await rehome(bare, f.core, rows[1]).then(r => [r.mains, r.row.labels.group]), [0, open()[1]]);
});

for (const failure of ["core away", "lost reply", "lost reply then offline", "vanished worker"]) test(`rehome rollback: ${failure}`, async t => {
	const f = await fixture(t, fakeCore), before = f.h.workspaces.length;
	for (const id of ["one", "two"]) await f.core.request({ op: "open", key: id, id, argv: ["pi"], cwd: f.cwd,
		on_loss: id === "two" && failure === "vanished worker" ? "tell" : "restore", labels: { group: "gone" } });
	const kept = failure === "core away" || failure === "lost reply then offline";
	let offline = false;
	const flaky: CoreClient = { ...f.core, list: ms => offline ? Promise.reject(new Error("offline")) : f.core.list(ms),
		async request(q, ms) {
			if (q.op !== "label") return f.core.request(q, ms);
			if (q.set?.group === "gone" && kept) { offline = true; throw new Error("offline"); }
			if (q.id === "two" && failure === "vanished worker") f.server.rows.delete("two");
			if (q.id === "two" && kept) throw new Error("offline");
			const reply = await f.core.request(q, ms);
			if (q.id === "one" && q.set?.group !== "gone" && failure.startsWith("lost reply")) throw new Error("reply lost");
			return reply;
		} };
	await assert.rejects(rehome(f.h.runFor(""), flaky, await f.row("core:one")), /offline|reply lost|unknown session/);
	assert.equal(f.h.workspaces.length, before + Number(kept));
	const group = kept ? f.h.workspaces.at(-1)!.workspace_id : "gone";
	assert.equal((await f.row("core:one")).labels.group, group);
	if (failure !== "vanished worker") assert.equal((await f.row("core:two")).labels.group, "gone");
});

test("a yes given after the main has ended makes no workspace", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5);
	await f.run.herdr!(["workspace", "close", "wA"]); const n = f.h.workspaces.length;
	const done = f.a.command(`core show ${id}`); await until(() => f.a.dialogs.length, "the question");
	await f.core.request({ op: "end", id }); f.a.dialogs[0]!.settle(true); await done;
	assert.equal(f.h.workspaces.length, n); assert.match(f.a.notices.at(-1)!.text, /No running main/);
});

for (const other of [false, true]) test(`before sb closes the last Herdr pane, a main left in core gets its view back; another pane there=${other}`, async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5);
	const views = () => f.h.panes.filter(p => p.tokens.sb_view === id).length;
	await f.run.herdr!(["pane", "close", f.h.panes.find(p => p.tokens.sb_view === id)!.pane_id]);
	f.h.panes = f.h.panes.filter(p => p.pane_id === "wA:p1"); if (other) f.h.addPane("wA:p8", "wA:t8", "shell");
	await f.a.command("close"); await until(() => f.a.stopped, "the main quit");
	assert.equal(views(), other ? 0 : 1);
});

test("a dead agent pane that is the last one goes only after the hidden main's view is open", async t => {
	const f = await setup(t), pane = await f.open(), id = pane.slice(5); f.h.shellPids = true;
	f.h.panes = []; f.h.addPane("wA:p9", "wA:t9", "shell"); const dead = f.h.pane("wA:p9"); dead.agent = undefined; dead.tokens = { sb_role: "main" };
	const panesOf = createDeadPanes({ run: f.run, platform: "linux", sessions: async () => [], here: () => ({ workspace: "wA", pane: "" }), stateDir: f.w.stateDir, now: Date.now });
	assert.match((await panesOf.close("wA:p9")).text, /Closed pane wA:p9/);
	assert.deepEqual(f.h.panes.map(p => p.tokens.sb_view), [id]);
});

test("the view of a core main that leaves does not hold its workspace; another's does", async t => {
	const f = await setup(t), one = await f.open(), two = await f.open(), bare = f.run.herdr!;
	f.h.panes = f.h.panes.filter(p => p.tokens.sb_view);
	assert.equal(holdsOpen(await panes(bare), "wA", one), true);
	await bare(["pane", "close", f.h.panes.find(p => p.tokens.sb_view === two.slice(5))!.pane_id]);
	assert.equal(holdsOpen(await panes(bare), "wA", one), false);
	delete f.h.panes[0]!.tokens.sb_view; // its mark ran out
	assert.equal(await keepWorkspace(f.run, { stateDir: f.w.stateDir }, "wA", one), true); f.h.panes[0]!.tokens.sb_view = one.slice(5);
	assert.deepEqual(f.h.panes.map(p => p.tokens.sb_view).sort(), [one.slice(5), two.slice(5)].sort());
});

for (const locale of ["en", "zh-TW"]) test(`project selection includes a worktree handover, not another main (${locale})`, async t => {
	const f = await setup(t, locale), { a, run, cwd } = f;
	const common = join(cwd, ".git"), gitdir = join(common, "worktrees", "next"), work = join(cwd, "linked"), other = join(cwd, "another");
	mkdirSync(gitdir, { recursive: true }); mkdirSync(work); mkdirSync(join(other, ".git"), { recursive: true });
	writeFileSync(join(work, ".git"), `gitdir: ${gitdir}\n`); writeFileSync(join(gitdir, "commondir"), "../..\n");
	const elsewhere = () => f.open(other);
	await a.command("core off all"); await a.command("core on"); await a.command("core status");
	assert.ok(a.notices.at(-1)!.text.includes(realpathSync(cwd)));
	assert.doesNotMatch(await elsewhere(), /^core:/);
	const joined: { id: string; herdrLocation: { status: "current"; paneId: string } }[] = [];
	const next = await openSuccessor({ stateDir: cwd, cwd: work, run, workspaceId: "wA", sessions: async () => joined, send: async () => ({ status: "sent" }), sleep: async () => {
		const row = [...f.server.rows.values()].find(r => r.cwd === work); assert.ok(row);
		row.labels["token:sb_role"] = "first\nmain"; joined.push({ id: "new", herdrLocation: { status: "current", paneId: `core:${row.id}` } });
	} }, { from: { name: "Build", id: "old" }, handoff: "handoff.md", reason: "next" });
	assert.match(next.pane, /^core:/);
	await a.command("core on all"); await a.command("core off");
	assert.match(await elsewhere(), /^core:/); assert.doesNotMatch(await f.open(), /^core:/);
	await a.command("core off all"); assert.doesNotMatch(await elsewhere(), /^core:/);
	assert.equal((await f.row(next.pane)).state, "running");
});

for (const locale of ["en", "zh-TW"]) test(`/boss core status, attach, setting and confirmed install (${locale})`, async t => {
	const f = await setup(t, locale), a = f.a, pane = await f.open();
	await a.command("core"); const status = a.notices.at(-1)!.text;
	assert.match(status, locale === "en" ? /1 agent/ : /1 位/); assert.match(status, /attach /); assert.ok(status.includes(pane.slice(5)));
	await a.command(`core attach ${pane}`); assert.match(a.notices.at(-1)!.text, /env SBCORE_HOME=.* attach /);
	await a.command("core off all"); assert.equal(JSON.parse(readFileSync(f.config, "utf8")).core.newAgents, "herdr");
	if (locale === "zh-TW") assert.match(a.notices.at(-1)!.text, /Herdr 開啟/);
	assert.equal((await f.row(pane)).state, "running"); assert.ok(!(await f.open()).startsWith("core:"));
	await a.command("core on all"); assert.deepEqual(JSON.parse(readFileSync(f.config, "utf8")), { locale, core: { bin: f.bin, home: f.cwd, newAgents: "core" } });
	for (const consent of [false, true]) {
		const answer = a.command("core install"); await new Promise<void>(resolve => setImmediate(resolve));
		const dialog = a.dialogs.at(-1)!; assert.equal(dialog.kind, "confirm"); assert.ok(!existsSync(f.installed));
		dialog.settle(consent); await answer; assert.equal(existsSync(f.installed), consent);
	}
	assert.equal(readFileSync(f.installed, "utf8"), f.cwd);
});

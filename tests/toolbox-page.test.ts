import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readdirSync } from "node:fs";
import { roles } from "../gui/toolcopy.ts";
import { packageTitle } from "../gui/toolentries.ts";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { mountAde } from "../gui/ade.ts";
import { demoToolbox, demoPreview, demoInstallFailure } from "../gui/demo-toolbox.ts";
import type { ToolboxRequest, ToolboxView } from "../src/contracts/toolbox.ts";
import type { Send } from "../gui/toolbox.ts";

sessionGlobals();
const tick = () => new Promise<void>(r => setImmediate(r));
async function open(t: TestContext, send: Send) {
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), draft = new El("textarea");
	page.body.replaceChildren(shell); shell.append(stage); stage.append(draft); draft.type("still writing");
	const store = new Map<string, string>(), ready = Promise.withResolvers<void>();
	const ade = mountAde({ ...NO_PAGES, shell: shell as never, store: { getItem: k => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
		go() { assert.fail("the toolbox isn't another route"); }, embed: async () => () => {}, info: { open: () => false, close() {} },
		loadTools: async () => {
			const { mountToolbox } = await import("../gui/toolbox.ts");
			return deps => { const box = mountToolbox(deps, send); ready.resolve(); return box; };
		},
	});
	const draw = (on = true) => ade.draw(on, { bases: [] }, { view: "map" }, { view: "map" });
	draw(); t.after(() => draw(false));
	const part = (selector: string) => { const el = shell.querySelector(selector); assert.ok(el, `Missing ${selector}`); return el; };
	part(".ade-tools").click(); await ready.promise; await tick();
	const click = async (selector: string) => { const el = part(selector); el.focus(); el.click(); await tick(); };
	return { shell, stage, draft, part, click, draw, ade, store };
}
const flip = (v: ToolboxView, id: string) => ({ ...v, revision: "two", undo: "undo-this", changed: [id], packages: v.packages.map(p => p.id === id ? { ...p, state: "off" as const } : p) });
const entry = (id: string) => `[data-entry="${id}"]`;
const rowHit = (id: string) => `${entry(id)} .tb-hit`;

test("every role in the pack has two names, list lines and reading texts; the demo includes personal entries", () => {
	const names = readdirSync(new URL("../roles/", import.meta.url)).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3));
	assert.deepEqual([...roles.keys()].sort(), names.sort());
	for (const [name, role] of roles) for (const texts of [role.en, role.zh]) {
		assert.notEqual(texts[0], name); assert.ok(texts.every(Boolean)); assert.notEqual(texts[1], texts[2]);
	}
	const v = demoToolbox();
	for (const p of v.packages) if (p.purpose.by === "sb") assert.notEqual(packageTitle(p.name), p.name);
	assert.ok(v.roles.some(r => r.source === "user" && r.words));
	assert.ok(v.packages.some(p => p.purpose.by === "author" && p.words));
});
test("a rule without optional wording still shows its opening lines and no inferred cadence", async t => {
	const v = demoToolbox(), r = v.rules[0]; delete r.words; delete r.when; r.excerpt = "# Sample\nLine two.";
	const w = await open(t, async () => v); await w.click('.tb-kind[data-kind=rules]');
	assert.equal(w.part('.tb-excerpt').textContent, r.excerpt); assert.doesNotMatch(w.part('.tb-entry').textContent, /Every time|When needed/);
});
test("the model menu explains the current default, scopes task choices and clears only the opened role", async t => {
	const v = demoToolbox(), calls: ToolboxRequest[] = [];
	v.tasks.review = ["sample/reviewer"];
	const w = await open(t, async a => (calls.push(a), v));
	await w.click('.tb-kind[data-kind=roles]'); await w.click(rowHit("worker")); await w.click('.tb-read .tb-pick');
	assert.match(w.part('.tb-option').textContent, /default.*Claude Opus/i);
	assert.match(w.part('.tb-read').textContent, /ChatGPT subscription/); assert.match(w.part('.tb-read').textContent, /You are a worker/);
	assert.doesNotMatch(w.part('.tb-read').textContent, /sample\/reviewer/);
	await w.click('.tb-option'); assert.deepEqual(calls.at(-1), { op: "default", id: "worker", revision: v.revision });
});
test("release notes show four changes, the original, and a version-bound skip", async t => {
	const v = demoToolbox(), calls: ToolboxRequest[] = [];
	const w = await open(t, async a => (calls.push(a), v)); await w.click('.tb-kind[data-kind=updates]');
	assert.equal(w.shell.querySelectorAll('.tb-point').length, 4); await w.click('.tb-author'); assert.match(w.part('.tb-excerpt').textContent, /PDF/);
	await w.click('.tb-skip-version'); assert.deepEqual(calls.at(-1), { op: "skip", id: "pi-web-access", version: "0.49.0", revision: v.revision });
});
test("the original skill and rule are available alongside the summary, edit is local only", async t => {
	const v = demoToolbox(), calls: ToolboxRequest[] = [];
	const w = await open(t, async a => (calls.push(a), v)); await w.click('.tb-kind[data-kind=skills]');
	assert.match(w.part('.tb-read').textContent, /only.*description/i); await w.click('.tb-edit'); assert.equal(calls.at(-1)?.op, "edit");
	await w.click('.tb-kind[data-kind=rules]'); assert.match(w.part('.tb-hit').textContent + w.part('.tb-entry').textContent, /Every time/i);
	await w.click(rowHit("rule-6")); assert.match(w.part('.tb-excerpt').textContent, /Cards and panels/);
});
test("a late wording changes the visible skill, not its position or focused control", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] }); const v = demoToolbox(), next = structuredClone(v);
	next.skills[0]!.words = { en: { name: "Changed title", line: "Looks up cats." }, zh: { name: "換個名字", line: "找貓。" } };
	const w = await open(t, async a => a.revision ? next : v); await w.click('.tb-kind[data-kind=skills]');
	const before = w.shell.querySelectorAll('.tb-entry').map(e => e.dataset.entry); const hit = w.part('.tb-hit'); hit.focus();
	t.mock.timers.tick(10000); await tick(); assert.match(w.part('.tb-hit').textContent, /Changed title/);
	assert.deepEqual(w.shell.querySelectorAll('.tb-entry').map(e => e.dataset.entry), before); assert.equal(page.activeElement, hit);
});
test("the agent list gives way to the toolbox, not the draft or its route", async t => {
	const w = await open(t, async () => demoToolbox());
	w.draw(); assert.ok(w.stage.hasAttribute("inert")); assert.ok(w.part(".ade-list").hidden);
	await w.click(".tb-back"); assert.ok(!w.stage.hasAttribute("inert")); assert.equal(w.part("textarea"), w.draft); assert.equal(w.draft.value, "still writing");
	assert.equal(page.activeElement, w.part(".ade-foot > .ade-more"), "its own button is in the menu, which is shut");
});
test("a paired desktop gets installed search only, never install, full or edit", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const asked: string[] = [], w = await open(t, async a => (asked.push(a.op), demoToolbox(undefined, true)));
	w.part(".tb-search").type("npm:new-tool"); t.mock.timers.tick(350); await tick();
	assert.deepEqual(asked, ["read"]); assert.ok(!w.shell.querySelector(".tb-install"));
	await w.click('[data-kind="roles"].tb-kind'); assert.ok(!w.shell.querySelector(".tb-edit"));
});
test("a slow read cannot overwrite a later switch or its undo", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const v = demoToolbox(), late = Promise.withResolvers<ToolboxView>(); let reads = 0;
	const w = await open(t, async a => a.op === "switch" ? flip(v, "pi-web-access") : ++reads === 1 ? v : late.promise);
	t.mock.timers.tick(15000); assert.equal(reads, 2);
	const sw = `${entry("pi-web-access")} [role=switch]`;
	await w.click(sw); late.resolve(v); await tick();
	assert.equal(w.part(sw).getAttribute("aria-checked"), "false"); assert.ok(w.part(".tb-undo"));
});
test("undo keeps the changed entry's name and token when the reader opens another", async t => {
	const v = demoToolbox(), asked: ToolboxRequest[] = [];
	const w = await open(t, async a => { asked.push(a); return a.op === "switch" ? flip(v, "pi-code") : v; });
	await w.click(`${entry("pi-code")} [role=switch]`); await w.click(`${entry("pi-web-access")} .tb-hit`);
	assert.match(w.part(".tb-bar").textContent, /pi-code/); await w.click(".tb-undo");
	assert.deepEqual(asked.at(-1), { op: "undo", undo: "undo-this", revision: "two" });
});
test("removing a middle entry puts focus on the next row, in settings order", async t => {
	const v = demoToolbox(), w = await open(t, async a => a.op === "remove" ? { ...v, packages: v.packages.filter(p => p.id !== a.id), changed: [a.id], undo: "gone" } : v);
	await w.click(`${entry("pi-todo-ledger")} .tb-hit`); await w.click(".tb-remove");
	assert.equal(page.activeElement, w.part(`${entry("pi-straw-boss")} .tb-hit`));
	assert.ok(!w.shell.querySelector(".tb-remove")); assert.ok(!w.shell.querySelector(`${entry("pi-straw-boss")} [role=switch]`));
});
test("a pasted source has an exact preview, a failed install can retry only that version", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const asked: ToolboxRequest[] = [], v = demoToolbox(); v.packages = v.packages.filter(p => p.id !== "charts");
	const w = await open(t, async a => { asked.push(a); return a.op === "lookup" ? demoPreview : a.op === "install" ? demoInstallFailure : v; });
	w.part(".tb-search").type("npm:sample-charts"); t.mock.timers.tick(300); await tick();
	assert.equal(asked.at(-1)?.op, "lookup"); assert.match(w.part(".tb-read").textContent, /17,520/);
	await w.click(".tb-install"); assert.match(w.part('[role=alert]').textContent, /ECONNRESET/);
	await w.click(".tb-retry"); assert.deepEqual(asked.flatMap(a => a.op === "install" ? [a.source] : []), ["sample-charts@1.2.3", "sample-charts@1.2.3"]);
});
test("delta: a personal local package points to All projects instead of a broken switch", async t => {
	const v = demoToolbox("canal"); Object.assign(v.packages[0], { personalOnly: true });
	const w = await open(t, async () => v); await w.click(rowHit("@pify/memory"));
	assert.ok(!w.shell.querySelector(`${entry("@pify/memory")} .tb-switch`)); assert.ok(!w.shell.querySelector(".tb-read .tb-switch"));
	assert.match(w.part(".tb-read").textContent, /Switch to All projects/);
});
test("delta: linked project role shows its body without an unusable picker", async t => {
	const v = demoToolbox("canal"); Object.assign(v.roles.find(r => r.name === "worker")!, { source: "project", modelReadOnly: true });
	const w = await open(t, async () => v); await w.click('.tb-kind[data-kind=roles]'); await w.click(rowHit("worker"));
	assert.match(w.part('.tb-read').textContent, /You are a worker/); assert.ok(!w.shell.querySelector('.tb-read .tb-pick'));
});
test("delta: pi-open-tui has a screen label", async t => {
	const v = demoToolbox(); v.packages[0].name = "pi-open-tui"; const w = await open(t, async () => v);
	assert.match(w.part(".tb-hit").textContent, /Terminal look/);
});
test("delta: broken settings name the file instead of blaming the connection", async t => {
	const w = await open(t, async () => ({ error: "unreadable", reason: "settings.json" }));
	assert.match(w.part('[role=alert]').textContent, /Couldn’t read: settings.json/); assert.doesNotMatch(w.part('[role=alert]').textContent, /connection/);
});
test("repair: linked rows have no edit or switch; model notices name the task", async t => {
	const v = demoToolbox(); v.skills[0].linked = true; v.elsewhere = ["models", "task:coding"];
	const w = await open(t, async () => v); assert.match(w.part('.tb-bar').textContent, /Model list.*routine coding/); assert.doesNotMatch(w.part('.tb-bar').textContent, /task:coding/);
	await w.click('.tb-kind[data-kind=skills]'); assert.match(w.part('.tb-read').textContent, /outside the project/);
	assert.ok(!w.shell.querySelector('.tb-read .tb-switch')); assert.ok(!w.shell.querySelector('.tb-read .tb-edit'));
});
test("repair: missing filters direct the reader to pi config instead of retrying", async t => {
	const w = await open(t, async a => a.op === "switch" ? { error: "filter", reason: "No prior filter" } : demoToolbox());
	await w.click('.tb-switch'); assert.match(w.part('[role=alert]').textContent, /pi config/); assert.ok(!w.shell.querySelector('.tb-retry'));
});
test("repair: retry dismisses a conflict even if the read is identical", async t => {
	const v = demoToolbox(), w = await open(t, async a => a.op === "switch" ? { error: "conflict", reason: "Changed" } : v);
	await w.click('.tb-switch'); await w.click('.tb-retry'); assert.ok(!w.shell.querySelector('[role=alert]'));
});
test("repair: no zero count before a check", async t => {
	const v = demoToolbox(); Object.assign(v, { checked: false }); v.packages.forEach(p => delete p.newer);
	const w = await open(t, async () => v); assert.doesNotMatch(w.part('.tb-kind[data-kind=updates]').textContent, /0/);
});
test("repair: package facts, author, model label and task table", async t => {
	const w = await open(t, async () => demoToolbox()); assert.match(w.part('.tb-read').textContent, /Includes/); assert.ok(w.part('.tb-author'));
	await w.click(rowHit("charts")); assert.match(w.part('.tb-read').textContent, /AI/);
	await w.click('.tb-kind[data-kind=roles]'); await w.click(rowHit("worker")); assert.ok(w.part('.tb-table'));
});
test("only a fresh local inventory offers the minimal start; it writes no settings", async t => {
	const v = demoToolbox(), asked: string[] = [];
	Object.assign(v, { packages: v.packages.filter(p => p.protected || p.name === "pi-intercom"), rules: [], roles: [], skills: [{ ...v.skills[0], packageId: "pi-intercom" }], tasks: {}, models: [] });
	const w = await open(t, async a => (asked.push(a.op), v));
	assert.equal(w.part('[name=starter]').hasAttribute("checked"), true); await w.click(".tb-begin");
	assert.deepEqual(asked, ["read"]); assert.ok(!w.shell.querySelector(".tb-first"));
});
test("the latest search wins, and installing a match by topic keeps its row and focus", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const old = Promise.withResolvers<{ results: typeof demoPreview[] }>(), v = demoToolbox();
	v.packages = v.packages.filter(p => p.id !== "charts");
	const w = await open(t, async a => {
		if (a.op === "search") return a.query === "old" ? old.promise : { results: [demoPreview] };
		if (a.op === "install") return { ...demoToolbox(), changed: [demoPreview.name], undo: "one" };
		return v;
	});
	for (const term of ["old", "graphics"]) { w.part(".tb-search").type(term); t.mock.timers.tick(300); await tick(); }
	old.resolve({ results: [] }); await tick();
	await w.click(".tb-install"); assert.ok(w.part(".tb-undo"));
	assert.equal(page.activeElement, w.part(`${entry("charts")} .tb-hit`));
});
test("an open toolbox sees a change elsewhere, then names a local change to that entry", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const v = demoToolbox(), next = { ...flip(v, "pi-code"), elsewhere: ["pi-code"], changed: [], undo: undefined };
	const w = await open(t, async a => !a.revision ? v : a.op === "switch" ? { ...v, changed: ["pi-code"], elsewhere: ["pi-code"], undo: "next" } : next);
	const sw = `${entry("pi-code")} [role=switch]`;
	w.part(sw).focus(); t.mock.timers.tick(10000); await tick();
	assert.equal(page.activeElement, w.part(sw)); assert.equal(w.part(sw).getAttribute("aria-checked"), "false");
	assert.match(w.part(".tb-bar").textContent, /elsewhere: pi-code/);
	await w.click(sw); assert.match(w.part(".tb-bar").textContent, /applied to the latest/);
});
test("update, model and reload act on server identities, not presentation labels", async t => {
	const asked: ToolboxRequest[] = [], v = demoToolbox();
	v.models.push("sample/precise"); // A provider that pi has no display name for.
	const w = await open(t, async a => { asked.push(a); return "id" in a ? { ...v, changed: [a.id] } : v; });
	await w.click('.tb-kind[data-kind=updates]'); await w.click('.tb-update');
	assert.deepEqual(asked.at(-1), { op: "update", id: "pi-web-access", revision: v.revision });
	await w.click('.tb-kind[data-kind=roles]'); await w.click(rowHit("worker"));
	await w.click('.tb-read .tb-pick'); await w.click('[data-focus="model:sample/precise"]');
	assert.deepEqual(asked.at(-1), { op: "model", id: "worker", model: "sample/precise", revision: v.revision });
	await w.click('.tb-reload'); assert.equal(asked.at(-1)?.op, "reload");
	assert.match(w.part('.tb-bar').textContent, /main, review.*images/);
});
test("a slow save shows the requested state, then restores it and explains a failed write", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const answer = Promise.withResolvers<typeof demoInstallFailure>(), sw = `${entry("pi-web-access")} [role=switch]`;
	const w = await open(t, async a => a.op === "switch" ? answer.promise : demoToolbox());
	await w.click(sw); assert.equal(w.part(sw).getAttribute("aria-checked"), "false");
	t.mock.timers.tick(300); assert.match(w.part(entry("pi-web-access")).textContent, /Saving/);
	answer.resolve({ error: "space", reason: "no space left" }); await tick();
	assert.equal(w.part(sw).getAttribute("aria-checked"), "true"); assert.match(w.part('[role=alert]').textContent, /no space left/);
});
test("a phone-sized local page also suppresses the registry, the starter and editor", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const old = globalThis.matchMedia;
	Object.assign(globalThis, { matchMedia: () => ({ matches: true }) }); t.after(() => { globalThis.matchMedia = old; });
	const calls: string[] = [], w = await open(t, async a => (calls.push(a.op), demoToolbox()));
	w.part(".tb-search").type("web"); t.mock.timers.tick(350); await tick();
	assert.deepEqual(calls, ["read"]); assert.ok(!w.shell.querySelector(".tb-install"));
	await w.click('[data-focus=kinds]'); await w.click('[data-focus="kinds:rules"]'); await w.click('.tb-hit');
	assert.ok(w.shell.querySelector('.tb-up')); assert.ok(!w.shell.querySelector('.tb-edit'));
});
test("a full start can leave out workflow without changing the minimal choice", async t => {
	const v = demoToolbox(), calls: ToolboxRequest[] = [];
	Object.assign(v, { packages: v.packages.filter(p => p.protected), skills: [], rules: [], roles: [], tasks: {} });
	const w = await open(t, async a => { calls.push(a); return a.op === "full" ? demoToolbox() : v; });
	w.part('[name=starter][value=true]').dispatchEvent({ type: "change" });
	assert.ok(!w.part('[role=radiogroup]').querySelector('[role=switch]'));
	await w.click(".tb-switch"); await w.click(".tb-begin");
	assert.deepEqual(calls.at(-1), { op: "full", workflow: false, revision: v.revision });
});
test("a failed first read can be retried and cannot be dismissed into a blank page", async t => {
	let read = 0;
	const w = await open(t, async () => ++read > 1 ? demoToolbox() : { error: "refused", reason: "Not available here" });
	assert.match(w.part('[role=alert]').textContent, /Not available here/);
	assert.ok(!w.part('[role=alert]').querySelector(".tb-quiet"));
	await w.click(".tb-retry"); assert.ok(w.part(".tb-hit"));
});
test("keyboard navigation keeps the search, opens the selected row and takes one step back at a time", async t => {
	const w = await open(t, async () => demoToolbox()), press = (key: string) => page.activeElement.bubble("keydown", { key });
	const order = w.part(".toolbox").querySelectorAll("button,input,a").map(e => e.dataset.focus ?? e.className);
	assert.deepEqual(order.slice(0, 8), ["scope", "tb-back", "kind:packages", "kind:skills", "kind:rules", "kind:roles", "kind:updates", "search"]);
	press("/"); assert.equal(page.activeElement, w.part(".tb-search"));
	page.activeElement.type("pi"); press("ArrowDown"); press("ArrowDown");
	const second = w.shell.querySelectorAll(".tb-hit")[1]!;
	assert.equal(page.activeElement, second); second.click();
	assert.equal(page.activeElement.dataset.focus, second.dataset.focus);
	press("ArrowUp"); assert.equal(page.activeElement, w.part(".tb-hit"));
	const sw = w.part(".tb-switch"); sw.focus(); let prevented = false;
	sw.bubble("keydown", { key: " ", preventDefault() { prevented = true; } });
	assert.equal(prevented, false, "Space stays with the native switch button");
	await w.click(".tb-head .tb-pick"); press("Escape"); assert.equal(w.part(".tb-search").value, "pi");
	press("Escape"); assert.equal(w.part(".tb-search").value, ""); press("Escape");
	assert.ok(!w.shell.querySelector(".toolbox"));
});
test("with the pane of paused work over the toolbox its own keys leave Escape to the page, which shuts the pane first", async t => {
	const w = await open(t, async () => demoToolbox()), old = globalThis.matchMedia;
	t.after(() => Object.assign(globalThis, { matchMedia: old }));
	const taken = () => { let prevented = false; w.part(".tb-search").bubble("keydown", { key: "Escape", preventDefault() { prevented = true; } }); return prevented; };
	w.part(".tb-search").type("pi"); w.shell.setAttribute("data-pane", "");
	Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
	assert.equal(taken(), false); assert.ok(w.shell.querySelector(".toolbox"));
	Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
	assert.equal(taken(), true, "beside it the key is the toolbox's");
});
test("a project change names its scope; the reload question waits for a change and survives reads only until dismissed", async t => {
	const asked: ToolboxRequest[] = [];
	const w = await open(t, async a => { asked.push(a); const v = demoToolbox(a.project); return a.op === "inherit" ? { ...v, changed: [a.id], undo: "saved" } : v; });
	await w.click(".tb-head .tb-pick"); await w.click('[data-focus="scope:canal"]');
	assert.ok(!w.shell.querySelector(".tb-reload"));
	await w.click(`${entry("pi-web-access")} .tb-hit`); await w.click(".tb-read .tb-btn");
	assert.deepEqual(asked.at(-1), { op: "inherit", id: "pi-web-access", project: "canal", revision: "demo-1" });
	await w.click(".tb-later"); assert.ok(!w.shell.querySelector(".tb-reload")); assert.ok(w.part(".tb-undo"));
});
test("local packages without a version or description have words, not an empty line", async t => {
	const v = demoToolbox(); Object.assign(v.packages[0]!, { name: "local", version: undefined, purpose: { by: "author", text: "" } });
	const w = await open(t, async () => v);
	for (const el of [w.part(".tb-hit"), w.part(".tb-read")]) assert.match(el.textContent, /author.*description/i);
	assert.doesNotMatch(w.part(".tb-read").textContent, /Version|undefined/);
});

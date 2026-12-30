import assert from "node:assert/strict";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import { mountDossier } from "../gui/dossier.ts";
import { subject } from "../gui/scene.ts";
import { mountToolbox } from "../gui/toolbox.ts";
import { demoReading, loadedNet, sampleOf } from "../gui/demo-loaded.ts";
import { mountLoaded } from "../gui/loaded.ts";
import { demoToolbox } from "../gui/demo-toolbox.ts";
import { packageTitle } from "../gui/toolentries.ts";
import { createPrefs } from "../gui/prefs.ts";
import type { LoadedList, LoadedTarget } from "../src/contracts/loaded.ts";

sessionGlobals();
const tick = () => new Promise<void>(r => setImmediate(r));
const target: LoadedTarget = { kind: "rules", name: "AGENTS.md", id: "rule-0" };
const second = { kind: "rest", tokens: 5, rows: [] } as const;
const list = (first: boolean): LoadedList => {
	const g = { kind: "rules" as const, tokens: first ? 10 : 2, rows: [{ kind: "rule" as const, tokens: first ? 10 : 2, name: target.name, id: "stable", preview: "<img> sample", target }] };
	const rest = { ...second, rows: [] };
	return { total: g.tokens + 5, window: 100, estimated: false, at: 80, groups: first ? [g, rest] : [rest, g] };
};

const options = { key: "a", close() {}, back() {}, tools() {}, text() {} };
test("150 hidden turns and a synchronous wake replay make at most one extra read, even with a pending request", async () => {
	let calls = 0, release!: () => void;
	const panel = mountLoaded({ ...options, reading: { labels: async () => undefined, read: async () => {
		++calls; if (calls === 1) await new Promise<void>(done => { release = done; }); return list(true);
	} } });
	try {
		await tick(); page.hidden = true;
		for (let i = 0; i < 150; ++i) void panel.refresh();
		await tick(); assert.equal(calls, 1);
		release(); await tick(); assert.equal(calls, 1);
		page.hidden = false;
		for (let i = 0; i < 150; ++i) void panel.refresh();
		await tick(); assert.equal(calls, 2);
	} finally { page.hidden = false; panel.dispose(); }
});

test("Details reads once per opening and turn, keeps folds on reorder, opens plain text on demand and forgets it on close", async () => {
	const host = new El("div"), calls: (string | undefined)[] = []; page.body.replaceChildren(host);
	const scene = { route: { view: "session", ws: "w", key: "a" }, net: { bases: [{ id: "w", label: "W", tabs: [], outside: [{ key: "a", name: "a", role: "main", mark: "working", subs: [] }] }] }, cards: {} } as never;
	const deps = { openTile() {}, fullScreen() {}, ade: () => true, loadSheet: async () => (await import("../gui/loaded.ts")).mountLoaded,
		reading: { read: async (_key: string, id?: string) => { calls.push(id); return id ? { text: "<script>private</script>", cut: true } : list(calls.length === 1); }, labels: async () => demoToolbox() } };
	const draw = mountDossier(host as never, scene, deps);
	const part = (selector: string) => { const el = host.querySelector(selector); assert.ok(el, selector); return el; };
	draw(subject(scene)!); assert.deepEqual(calls, []); const open = part(".load-open");
	await import("../gui/loaded.ts"); open.click(); await tick(); draw(subject(scene)!);
	assert.deepEqual(calls, [undefined]); part('[data-fold="rules"]').click(); part('[data-fold="stable"]').click();
	assert.equal(part(".load-preview").textContent, "<img> sample"); assert.ok(!host.querySelector("img"));
	draw.turn(); await tick(); assert.deepEqual(calls, [undefined, undefined]); assert.equal(part(".load-row").dataset.fold, "rest");
	assert.equal(part('[data-fold="stable"]').getAttribute("aria-expanded"), "true");
	part(".load-full").click(); await tick(); assert.equal(calls.at(-1), "stable");
	assert.match(part(".doc-tile").textContent, /64,000/); assert.equal(part(".doc-pre").textContent, "<script>private</script>");
	assert.ok(draw.sheet.step()); assert.ok(!host.textContent.includes("private")); assert.ok(part(".load-preview"));
	draw.reset(); draw.turn(); assert.equal(calls.length, 3); assert.ok(!host.textContent.includes("sample"));
});

test("an opening estimate and identifiable extension names, even with no definite package owner", async () => {
	const reading = { labels: async () => undefined, read: async (): Promise<LoadedList> => ({ total: 30, window: 200, estimated: true, opening: true,
		groups: [{ kind: "extensions", tokens: 30, rows: ["team_work", "memory-context", "straw-tower"].map(name => ({ kind: "extension", name, id: name, tokens: 10, preview: "abc" })) }] }) };
	const panel = mountLoaded({ ...options, reading }); await tick();
	assert.match(panel.el.textContent!, /no messages|還沒有對話/i);
	assert.ok(panel.el.textContent!.includes("team_work"));
	assert.ok(panel.el.textContent!.includes(packageTitle("@pify/memory")) && !panel.el.textContent!.includes("memory-context"), "a type whose package is known has its name");
	assert.doesNotMatch(panel.el.textContent!, /straw-tower|unknown source|分不出是誰加的/i);
	panel.el.querySelector<HTMLElement>('[data-fold="team_work"]')!.click(); assert.match(panel.el.textContent!, /unknown source|分不出是誰加的/i);
	panel.dispose();
});

test("unlisted sb message families name Straw Boss and keep the source in the open row", async () => {
	const names = ["straw-boss-something", "sb-news", "subagent_report"];
	const panel = mountLoaded({ ...options, reading: { labels: async () => undefined, read: async (): Promise<LoadedList> => ({ total: 30, window: 200, estimated: false,
		groups: [{ kind: "extensions", tokens: 30, rows: names.map(name => ({ kind: "extension", name, source: name, id: name, tokens: 10, preview: "abc" })) }] }) } });
	await tick();
	for (const name of names) assert.match(panel.el.querySelector(`[data-fold="${name}"]`)!.textContent!, /Straw Boss/);
	panel.el.querySelector<HTMLElement>('[data-fold="sb-news"]')!.click();
	assert.match(panel.el.querySelector(".load-detail")!.textContent!, /Straw Boss/);
	assert.doesNotMatch(panel.el.textContent!, /unknown source|分不出是誰加的/i); panel.dispose();
});

test("an unchanged reply leaves the DOM alone; reordering keeps the reading position, selection and action focus", async t => {
	let first = true, changed = false;
	const panel = mountLoaded({ ...options, reading: { folds: ["rules", "stable"], labels: async () => demoToolbox(), read: async () => {
		const result = list(first); if (changed) result.groups[1].rows[0].preview = "new preview"; return result;
	} } });
	page.body.replaceChildren(panel.el as never); await tick();
	const row = page.querySelector(".load-row")!, preview = page.querySelector(".load-preview")!, action = page.querySelector(".load-full")!;
	preview.scrollTop = 32; action.focus();
	const restore: unknown[][] = [];
	const selection = { anchorNode: preview, focusNode: preview, anchorOffset: 0, focusOffset: 1, isCollapsed: false, setBaseAndExtent: (...args: unknown[]) => restore.push(args) };
	Object.defineProperty(globalThis, "getSelection", { configurable: true, value: () => selection });
	t.after(() => { Reflect.deleteProperty(globalThis, "getSelection"); panel.dispose(); });
	panel.refresh(); await tick(); assert.equal(page.querySelector(".load-row") === row, true);
	first = false; panel.refresh(); await tick();
	assert.equal(page.querySelector(".load-preview")!.scrollTop, 32); assert.equal(page.activeElement === page.querySelector(".load-full"), true);
	assert.ok(restore.length || preview.isConnected);
	changed = true; panel.refresh(); await tick();
	assert.equal(page.querySelector(".load-preview")!.textContent, "new preview");
	assert.equal(page.querySelector(".load-preview")!.scrollTop, 32); assert.equal(page.activeElement === page.querySelector(".load-full"), true);
});

test("a failed refresh keeps the last list with a retry until the next success", async () => {
	let ok = true;
	const panel = mountLoaded({ ...options, reading: { labels: async () => undefined, read: async () => ok ? list(true) : undefined } });
	await tick(); ok = false; panel.refresh(); await tick();
	assert.ok(panel.el.querySelector(".load-row")); assert.ok(panel.el.querySelector(".load-stale"));
	ok = true; panel.el.querySelector<HTMLElement>(".load-stale button")!.click(); await tick();
	assert.equal(panel.el.querySelector(".load-stale"), null); panel.dispose();
});

test("Details asks once on open, shows the live share, and falls back to length alone", async () => {
	const host = new El("div"); let calls = 0;
	const scene = { route: { view: "session", ws: "w", key: "a" }, ctx: 93, net: { bases: [{ id: "w", label: "W", tabs: [], outside: [{ key: "a", name: "a", role: "main", mark: "working", subs: [] }] }] }, cards: {} } as never;
	const draw = mountDossier(host as never, scene, { openTile() {}, fullScreen() {}, ade: () => true, reading: { read: async () => ++calls === 1 ? list(true) : undefined, labels: async () => undefined } });
	const show = () => draw(subject(scene)!); show(); assert.equal(calls, 0);
	host.classList.add("full"); show(); show(); await tick(); assert.equal(calls, 1); assert.match(host.textContent, /15%/);
	Object.assign(scene, { ctx: 19 }); show(); assert.match(host.textContent, /19%/);
	draw.reset(); show(); await tick(); assert.equal(calls, 2); assert.doesNotMatch(host.textContent, /%/); assert.match(host.textContent, /19/);
});

test("a pending read for another agent cannot seed this sheet", async () => {
	const host = new El("div"), calls: string[] = [], route = { view: "session", ws: "w", key: "a" };
	const scene = { route, net: { bases: [{ id: "w", label: "W", tabs: [], outside: ["a", "b"].map(key => ({ key, name: key, role: "main", mark: "working", subs: [] })) }] }, cards: {} } as never;
	let release!: () => void;
	const draw = mountDossier(host as never, scene, { openTile() {}, fullScreen() {}, ade: () => true, loadSheet: async () => mountLoaded,
		reading: { read: async key => { calls.push(key); if (key === "a") await new Promise<void>(done => { release = done; }); return list(key === "a"); }, labels: async () => undefined } });
	host.classList.add("full"); draw(subject(scene)!); route.key = "b";
	page.hidden = true; try { draw(subject(scene)!); } finally { page.hidden = false; }
	host.querySelector(".load-open")!.click(); await tick(); release(); await tick();
	assert.deepEqual(calls, ["a", "b"]); assert.equal(host.querySelector(".load-row")?.dataset.fold, "rest"); draw.reset();
});

test("the history slice counts successful writes without inventing line deltas", async () => {
	const chat = await import("../gui/chat.ts");
	const tools = ["write", "edit", "write"].map((name, i) => ({ id: String(i), name, summary: `file-${i}` }));
	assert.deepEqual(chat.changedFiles([{ id: "a", kind: "assistant", tools },
		{ id: "r", kind: "result", callId: "0" }, { id: "s", kind: "result", callId: "1", edits: [2, 3] }, { id: "t", kind: "result", callId: "2", isError: true }]), [["file-0"], ["file-1", 2, 3]]);
});

test("the seven demo links exercise the real sheet and distinguish a bridge reload from a pi update", async () => {
	assert.deepEqual(loadedNet().link?.allies, [], "the demo's team snapshot needs a link, even on an unpaired machine");
	for (const [i, sample] of ["info", "list", "rule", "skill", "compacted", "old", "phone", "bridge"].entries()) {
		if (i < 7) assert.equal(sampleOf(`11${"abcdefg"[i]}`), sample);
		const reading = demoReading(sample), data = await reading.read("a");
		const panel = mountLoaded({ key: "a", total: 124000, reading, close() {}, back() {}, tools() {}, text() {} });
		await tick();
		assert.ok(panel.el.querySelector(".load-bar"));
		if (sample === "old" || sample === "bridge") {
			assert.ok(panel.el.querySelector(".load-old"));
			assert.match(panel.el.textContent!, sample === "old" ? /update pi|更新 pi/i : /reload|重新載入/i);
		} else {
			assert.ok(data && "groups" in data);
			assert.equal(data.total, sample === "compacted" ? 63000 : 124000);
			assert.equal(data.groups[0].kind, sample === "compacted" ? "tools" : "talk");
			if (["rule", "skill", "compacted"].includes(sample)) assert.ok(panel.el.querySelector(".load-full"));
			if (sample === "rule" || sample === "skill") assert.ok(panel.el.querySelector(".load-acts .ade-act"));
		}
		panel.dispose();
	}
});

test("a toolbox link selects that entry, including on a narrow screen, without sending a change", async t => {
	const el = new El("section"), calls: string[] = []; page.body.replaceChildren(el);
	const box = mountToolbox({ el: el as never, prefs: createPrefs(localStorage), leave() {}, target: { kind: "rules", name: "browser.md", id: "rule-2" } }, async ask => { calls.push(ask.op); return demoToolbox(); });
	t.after(() => box.close()); await tick();
	assert.ok(el.querySelector('[data-entry="rule-2"]')); assert.match(el.querySelector(".tb-read")!.textContent, /browser/i); assert.deepEqual(calls, ["read"]);
});

test("in ADE what was loaded, a text of it and a document from the facts are each a step of the history, closed one per Back", async (t) => {
	const h = fakeHistory(popped), root = new El("html"), was = (document as any).documentElement;
	root.dataset.mode = "ade";
	Object.assign(document, { documentElement: root });
	t.after(() => void Object.assign(document, { documentElement: was }));
	const host = new El("div"); page.body.replaceChildren(host);
	const scene = { route: { view: "session", ws: "w", key: "a" }, net: { bases: [{ id: "w", label: "W", tabs: [], outside: [{ key: "a", name: "a", role: "main", mark: "working", subs: [] }] }] }, cards: {} } as never;
	const draw = mountDossier(host as never, scene, { openTile() {}, fullScreen() {}, ade: () => true, loadSheet: async () => (await import("../gui/loaded.ts")).mountLoaded, reading: { read: async (_key, id) => id ? { text: "whole", cut: false } : list(true), labels: async () => demoToolbox() } });
	draw(subject(scene)!);
	await import("../gui/loaded.ts");
	host.querySelector(".load-open")!.click();
	await rest();
	const part = (selector: string) => host.querySelector(selector), back = async () => (h.history.back(), await rest());
	assert.deepEqual([Boolean(part(".loaded")), h.sheets()], [true, 1]);
	part('[data-fold="rules"]')!.click(); part('[data-fold="stable"]')!.click(); part(".load-full")!.click();
	await rest();
	assert.deepEqual([part(".doc-pre")?.textContent, h.sheets()], ["whole", 2]);
	await back();
	assert.deepEqual([Boolean(part(".doc-pre")), Boolean(part(".loaded")), h.sheets()], [false, true, 1]);
	await back();
	assert.deepEqual([Boolean(part(".loaded")), h.sheets()], [false, 0]);
	host.classList.add("full"); // the facts are open: a document from them is a step of its own
	draw.show("a", { cap: "c1", display: "docs/a.md", kind: "markdown", path: "docs/a.md" } as never);
	await rest();
	assert.deepEqual([draw.sheet.shows(), h.sheets()], [true, 1]);
	await back();
	assert.deepEqual([draw.sheet.shows(), h.sheets()], [false, 0]);
});

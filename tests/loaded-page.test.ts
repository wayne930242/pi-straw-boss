import assert from "node:assert/strict";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { mountDossier } from "../gui/dossier.ts";
import { subject } from "../gui/scene.ts";
import { mountToolbox } from "../gui/toolbox.ts";
import { demoReading, sampleOf } from "../gui/demo-loaded.ts";
import { mountLoaded } from "../gui/loaded.ts";
import { demoToolbox } from "../gui/demo-toolbox.ts";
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

test("the seven demo links exercise the real sheet and distinguish a bridge reload from a pi update", async () => {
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

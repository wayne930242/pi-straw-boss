import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mountMode } from "../gui/mode.ts";
import { mountPick, mountView, type ViewEnv } from "../gui/view.ts";
import { mountFace, ownFace } from "../gui/viewface.ts";
import { boot } from "./bootrun.ts";
import { contrast, declarations, rulesOf } from "./css-rules.ts";
import { manifests } from "./theme-fixture.ts";

// A theme for each mode (docs/specs/2026-12-24-ade.md §4): ADE starts in Quiet and keeps its own choice; Dashboard keeps what the device had, whatever happens in ADE.

function page(stored: Record<string, string>, o: { contrast?: boolean; server?: string } = {}) {
	const kept = new Map(Object.entries(stored)), route = { settings: false };
	const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, mode = mountMode(storage);
	const env: ViewEnv = { themes: manifests, root: { dataset: {} }, meta: { content: "#1a1b26" }, ...(o.server ? { server: { content: o.server } } : {}), media: { matches: Boolean(o.contrast), addEventListener: () => {} }, storage };
	const view = mountView(env, () => ownFace({ mode: mode.now(), settings: route.settings }), () => "day", mode.now);
	const face = mountFace({ view, mode, settings: () => route.settings, leaveSettings: () => ((route.settings = false), face.route(false)), draw: () => {} });
	return { kept, view, face, settings: (on: boolean) => ((route.settings = on), face.route(on)), shows: () => env.root.dataset.view, color: () => env.meta!.content };
}

test("ADE starts in Quiet, in Geek where the screen asks for more contrast, and never in the server's default; Dashboard stays as it was", () => {
	const p = page({ "sb.view": "raven" }, { server: "storybook" });
	assert.equal(p.shows(), "raven");
	p.face.to("ade");
	assert.deepEqual([p.shows(), p.color(), p.view.choice()], ["quiet", manifests.quiet.color, "quiet"]);
	p.face.to("zen");
	assert.deepEqual([p.shows(), p.view.view()], ["zen", "raven"], "under Zen lies Dashboard's theme");
	p.face.to("dashboard");
	assert.deepEqual([p.shows(), p.kept.get("sb.view"), p.kept.has("sb.view.ade")], ["raven", "raven", false], "going there and back stores no theme");
	const more = page({ "sb.zen": "ade" }, { contrast: true });
	assert.equal(more.shows(), "geek");
});

test("a theme picked in ADE is ADE's alone, and one picked in Dashboard or from Zen is Dashboard's; the settings page changes the mode's he came from", () => {
	const p = page({ "sb.view": "geek" });
	p.face.to("ade");
	p.settings(true);
	assert.equal(p.shows(), "quiet", "the settings page wears ADE's");
	p.view.set("storybook");
	p.settings(false);
	assert.deepEqual([p.shows(), p.kept.get("sb.view"), p.kept.get("sb.view.ade")], ["storybook", "geek", "storybook"]);
	p.face.to("dashboard");
	assert.equal(p.shows(), "geek");
	p.face.to("zen");
	p.settings(true);
	p.view.set("raven");
	assert.deepEqual([p.kept.get("sb.view"), p.kept.get("sb.view.ade")], ["raven", "storybook"]);
});

test("Auto picked by hand in ADE means what it means in Dashboard: the server's default, else the screen's contrast", () => {
	const p = page({ "sb.zen": "ade" }, { server: "raven" });
	p.view.set("auto");
	assert.deepEqual([p.shows(), p.kept.get("sb.view.ade")], ["raven", "auto"]);
	p.view.setServer("auto");
	assert.equal(p.shows(), "standard");
});

test("the settings' buttons show the theme of the mode the page is in", () => {
	const p = page({ "sb.view": "geek" }), g = globalThis as Record<string, unknown>, saved = g.addEventListener;
	g.addEventListener = () => {};
	try {
		const make = (choice: string) => ({ dataset: { choice }, on: "", setAttribute(_: string, v: string) { this.on = v; }, addEventListener() {} });
		const buttons = ["auto", "geek", "quiet"].map(make), sync = mountPick({ querySelectorAll: () => buttons } as unknown as HTMLElement, p.view);
		const pressed = () => buttons.filter((b) => b.on === "true").map((b) => b.dataset.choice);
		assert.deepEqual(pressed(), ["geek"]);
		p.face.to("ade");
		sync();
		assert.deepEqual(pressed(), ["quiet"]);
	} finally {
		if (saved === undefined) delete g.addEventListener;
		else g.addEventListener = saved;
	}
});

test("the first frame in ADE is the theme the page then shows, for every stored choice, contrast and server default", () => {
	let cells = 0;
	for (const own of [null, "", "auto", "quiet", "geek", "raven", "zen", "nope"]) for (const dash of [null, "raven", "zen"]) for (const server of [null, "auto", "storybook"]) for (const more of [false, true]) {
		const at = JSON.stringify({ own, dash, server, more }), run = boot(dash, more, server, { zen: "ade", ade: own });
		const p = page({ "sb.zen": "ade", ...(dash === null ? {} : { "sb.view": dash }), ...(own === null ? {} : { "sb.view.ade": own }) }, { contrast: more, ...(server ? { server } : {}) });
		assert.deepEqual([run.view, run.mode], [p.shows(), "ade"], at);
		assert.equal(boot(dash, more, server, { zen: "0", ade: own }).view, boot(dash, more, server, { zen: "0" }).view, `Dashboard's frame does not read ADE's: ${at}`);
		cells++;
	}
	assert.equal(cells, 144);
});

const quiet = () => new Map(declarations(rulesOf(readFileSync(new URL("../gui/themes/quiet/quiet.css", import.meta.url), "utf8")).find((r) => r.selector === '[data-view="quiet"]')!.body));

test("Quiet has one loud colour, and only what waits for him or stopped on an error wears it", () => {
	const p = quiet(), need = p.get("--amber");
	assert.equal(need, "#fab387");
	assert.deepEqual([...p].filter(([, v]) => v === need || v === "var(--amber)").map(([name]) => name).sort(), ["--amber", "--err", "--err-soft", "--err-text", "--pbs-risk"]);
});

test("Quiet's words can be read: 4.5 to 1 or more on each surface, the off colour 3 to 1", () => {
	const p = quiet(), hex = (name: string) => p.get(name)!;
	for (const ground of ["--bg", "--raised", "--term-bg"]) {
		for (const word of ["--text", "--dim", "--amber", "--err"]) assert.ok(contrast(hex(word), hex(ground)) >= 4.5, `${word} on ${ground}`);
	}
	assert.ok(contrast(hex("--off"), hex("--bg")) >= 3);
	assert.ok(contrast(hex("--ink"), hex("--amber")) >= 4.5);
});

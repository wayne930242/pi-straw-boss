import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mountMode } from "../gui/mode.ts";
import { forcePhase } from "../gui/phase.ts";
import { mountPick, mountView, type ViewEnv } from "../gui/view.ts";
import { mountFace, ownFace } from "../gui/viewface.ts";
import { boot } from "./bootrun.ts";
import { edged } from "../scripts/theme-edge.ts";
import { contrast, declarations, mix, rulesOf, scopedRulesOf } from "./css-rules.ts";
import { manifests } from "./theme-fixture.ts";

// A theme for each mode (docs/specs/2026-12-24-ade.md §4): ADE starts in Quiet and keeps its own choice; Dashboard keeps what the device had, whatever happens in ADE.

function page(stored: Record<string, string>, o: { contrast?: boolean; server?: string } = {}) {
	const kept = new Map(Object.entries(stored)), route = { settings: false };
	const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, mode = mountMode(storage);
	const env: ViewEnv = { themes: manifests, root: { dataset: {} }, meta: { content: "#1a1b26" }, ...(o.server ? { server: { content: o.server } } : {}), media: { matches: Boolean(o.contrast), addEventListener: () => {} }, scheme: { matches: true, addEventListener: () => {} }, storage };
	const view = mountView(env, () => ownFace({ mode: mode.now(), settings: route.settings }), () => "day", mode.now);
	const face = mountFace({ view, mode, settings: () => route.settings, leaveSettings: () => ((route.settings = false), face.route(false)), draw: () => {} });
	return { kept, view, face, settings: (on: boolean) => ((route.settings = on), face.route(on)), shows: () => env.root.dataset.view, color: () => env.meta!.content };
}

test("ADE starts in Quiet, in Geek where the screen asks for more contrast, and never in the server's default; Dashboard stays as it was", () => {
	const p = page({ "sb.view": "raven" }, { server: "storybook" });
	assert.equal(p.shows(), "raven");
	p.face.to("ade");
	assert.deepEqual([p.shows(), p.color(), p.view.choice()], ["quiet", (manifests.quiet.color as Record<string, string>).day, "quiet"]);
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

const sheet = (file: string) => rulesOf(readFileSync(new URL(`../gui/${file}`, import.meta.url), "utf8"));
/** The values a selector's blocks set, later ones over earlier. */
const set = (file: string, selector: string) => new Map(sheet(file).filter((r) => r.parts.includes(selector)).flatMap((r) => declarations(r.body)));
const quiet = () => set("themes/quiet/quiet.css", '[data-view="quiet"]');

test("in the dashboard Quiet has one loud colour, and only what waits for him or stopped on an error wears it", () => {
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

// The states ADE tells apart (docs/specs/2026-12-24-ade.md §4, frame 08), in every palette the page can wear in ADE: the base block, then what the theme says for ADE alone.
const ADE = 'html[data-mode="ade"]', view = (name: string) => `[data-view="${name}"]`, own = (name: string) => `html${view(name)}[data-mode="ade"]`;
const PALETTES: Record<string, [file: string, ...selectors: string[]][]> = {
	standard: [["style.css", ":root"], ["ade.css", ADE]],
	geek: [["themes/geek/geek.css", view("geek"), own("geek")]],
	raven: [["themes/raven/raven.css", view("raven"), own("raven")]],
	"storybook day": [["themes/storybook/storybook.css", view("storybook"), own("storybook")]],
	"storybook night": [["themes/storybook/storybook.css", view("storybook"), `${view("storybook")}[data-phase="night"]`, own("storybook"), `${own("storybook")}[data-phase="night"]`]],
	"quiet dark": [["themes/quiet/quiet.css", view("quiet"), own("quiet")]],
	"quiet light": [["themes/quiet/quiet.css", view("quiet"), own("quiet"), `${own("quiet")}[data-phase="day"]`]],
};
const STATE_TOKENS = ["--amber", "--err", "--gold", "--working", "--waiting", "--ok", "--idle"];
function palette(name: string) {
	const values = new Map([...set("style.css", ":root"), ...set("ade.css", ADE)]);
	for (const [file, ...selectors] of PALETTES[name]!) for (const selector of selectors) for (const [k, v] of set(file, selector)) values.set(k, v);
	const hex = (token: string): string => {
		const v = values.get(token) ?? "", ref = /^var\((--[\w-]+)/.exec(v);
		if (ref) return hex(ref[1]!);
		assert.match(v, /^#[0-9a-f]{6}$/i, `${name}: ${token}`);
		return v.toLowerCase();
	};
	return hex;
}
const apart = (a: string, b: string) => Math.hypot(...[1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)));

for (const name of Object.keys(PALETTES)) test(`${name} in ADE: every state has a colour of its own, readable on plain, hovered and open grounds`, () => {
	const hex = palette(name), list = hex("--sunken"), card = hex("--surface-0"), hover = hex("--ade-hover"), open = hex("--ade-open");
	const grounds = { list, card, hover, open, "hovered card row": mix(open, 0.55, card), page: hex("--bg") };
	for (const [where, ground] of Object.entries(grounds)) {
		for (const word of ["--text", "--dim"]) assert.ok(contrast(hex(word), ground) >= 4.5, `${word} on ${where}: ${contrast(hex(word), ground).toFixed(2)}`);
		for (const icon of STATE_TOKENS) assert.ok(contrast(hex(icon), ground) >= 3, `the icon of ${icon} on ${where}: ${contrast(hex(icon), ground).toFixed(2)}`);
	}
	// The words that wear their state's colour stand in the group's card, and in the header of a stop on its wash.
	for (const word of ["--amber", "--err", "--gold"]) for (const [where, ground] of [["card", card], ["hovered card row", grounds["hovered card row"]], ["open row", open]] as const) assert.ok(contrast(hex(word), ground) >= 4.5, `${word} as a word on ${where}: ${contrast(hex(word), ground).toFixed(2)}`);
	assert.ok(contrast(hex("--gold"), mix(hex("--gold"), 0.14, list)) >= 4.5, "the stopped pill");
	for (const solid of ["--amber", "--err"]) assert.ok(contrast(hex("--ink"), hex(solid)) >= 4.5, `the word on the solid pill of ${solid}`);
	for (const [i, a] of STATE_TOKENS.entries()) for (const b of STATE_TOKENS.slice(i + 1)) assert.ok(apart(hex(a), hex(b)) >= 30, `${a} ${hex(a)} and ${b} ${hex(b)} look alike`);
	assert.notEqual(hover, open, "a hovered row is not the open one");
});

test("Quiet's light side follows the device's own appearance, in ADE alone: no clock turns it, and elsewhere the page, its bar and its badge stay dark, from the first frame on", () => {
	const night = manifests.quiet.color as Record<string, string>;
	const at = (mode: "ade" | "dashboard", light: boolean, hourOfClock: "day" | "night") => {
		const env: ViewEnv = { themes: manifests, root: { dataset: {} }, meta: { content: "" }, media: { matches: false, addEventListener: () => {} }, scheme: { matches: light, addEventListener: () => {} }, storage: { getItem: () => "quiet", setItem: () => {} } };
		const view = mountView(env, () => undefined, () => hourOfClock, () => mode);
		return [env.root.dataset.phase, env.meta!.content, view.phase()];
	};
	assert.deepEqual(at("ade", true, "night"), ["day", night.day, "day"], "a light device at night");
	assert.deepEqual(at("ade", false, "day"), ["night", night.night, "night"], "a dark device by day");
	assert.deepEqual(at("dashboard", true, "day"), ["night", night.night, "night"]);
	for (const [mode, light, hours, want] of [["ade", true, 20, "day"], ["ade", false, 12, "night"], ["0", true, 12, "night"]] as const) assert.equal(boot("quiet", false, null, { zen: mode, ade: "quiet", hours, light }).phase, want, `${mode}, light ${light}, at ${hours}`);
});

test("Quiet turns over at once when the device's appearance does, telling what paints the badge; &phase= still forces either side, and Storybook keeps its clock", () => {
	let changed = () => {}, told = 0;
	const scheme = { matches: false, addEventListener: (_: "change", f: () => void) => void (changed = f) };
	const stored = { view: "quiet" }, env: ViewEnv = { themes: manifests, root: { dataset: {} }, meta: { content: "" }, media: { matches: false, addEventListener: () => {} }, scheme, storage: { getItem: () => stored.view, setItem: () => {} } };
	const view = mountView(env, () => undefined, () => "night", () => "ade");
	view.onSide(() => told++);
	scheme.matches = true;
	changed();
	assert.deepEqual([env.root.dataset.phase, env.meta!.content, told], ["day", (manifests.quiet.color as Record<string, string>).day, 1]);
	forcePhase("night");
	try {
		view.refresh();
		assert.equal(env.root.dataset.phase, "night", "the demo's &phase=");
	} finally {
		forcePhase(undefined);
	}
	view.refresh();
	assert.equal(env.root.dataset.phase, "day");
	stored.view = "storybook";
	view.reread();
	assert.equal(env.root.dataset.phase, "night", "Storybook reads the clock, not the device's appearance");
});

test("ADE has one motion, the working ring beside the open agent's name, and none with reduced motion", () => {
	const moving = scopedRulesOf(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8")).filter((r) => declarations(r.body).some(([p, v]) => /^(animation|transition)/.test(p) && !v.startsWith("none")));
	assert.deepEqual(moving.map((r) => r.conditions.at(-1)), ["@media (prefers-reduced-motion: no-preference)"]);
	assert.match(moving[0]!.selector, /:not\(\[data-view="geek"\], \[data-calm\]\) \.comms-head \.ade-is\[data-state="busy"\] \.ade-ring$/);
});

const ink = () => scopedRulesOf(readFileSync(new URL("../gui/themes/quiet/ade.css", import.meta.url), "utf8")), INK = 'html[data-mode="ade"][data-view="quiet"]';

test("the ink is ADE's in Quiet alone, and leaves ADE's own icons and borders to forced colours", () => {
	const text = readFileSync(new URL("../gui/themes/quiet/ade.css", import.meta.url), "utf8");
	const [scope, ...more] = ink().filter((r) => !r.conditions.includes("@media (forced-colors: none)") || r.selector === INK);
	assert.equal(scope!.selector, INK);
	assert.deepEqual([scope!.conditions, more.map((r) => r.selector)], [["@media all", "@media (forced-colors: none)"], []]);
	for (const state of ["need", "error", "stopped", "busy", "watch", "wake", "line", "wait", "closing", "done", "idle", "term", "unknown"]) assert.ok(text.includes(`[data-icon=${state}]`), `${state} has a stroke`);
	assert.equal(edged(`${INK} .ade-row`).includes("ade-row:not"), true, "a theme's other sheets still end at ADE's page");
});

test("the ink moves only without reduced motion, each stroke once, and the one mark that repeats rests with the page", () => {
	const text = readFileSync(new URL("../gui/themes/quiet/ade.css", import.meta.url), "utf8"), still = text.indexOf("@media (prefers-reduced-motion: no-preference)");
	assert.ok(still > 0);
	assert.doesNotMatch(text.slice(0, still), /animation:|transition:/);
	const moving = [...text.slice(still).matchAll(/([^\n{}]+)\{ animation: ([^;]+); \}/g)].map(([, sel, how]) => [sel!.trim(), how!]);
	assert.equal(moving.length, 4);
	assert.deepEqual(moving.filter(([, how]) => how!.includes("infinite")).map(([sel]) => sel), ['&:not([data-calm]) .comms-head .ade-ico[data-icon="busy"]::before']);
	assert.ok(moving.every(([, how]) => how!.endsWith("!important")), "Quiet stills all else");
});

test("the ink can be seen: 3 to 1 or more for each outline, the dab and the ring, in the dark and in the light", () => {
	for (const name of ["quiet dark", "quiet light"]) {
		const p = new Map(PALETTES[name]!.flatMap(([file, ...of]) => of.flatMap((selector) => [...set(file, selector)]))), hex = (t: string) => p.get(t)!;
		const open = mix(hex("--dim"), .78, hex("--surface-1")), dab = mix(hex("--dim"), .8, hex("--sunken")), asks = mix(hex("--amber"), .72, hex("--bg"));
		for (const [what, line, ground] of [["the open row", open, hex("--surface-1")], ["the open row, on the list", open, hex("--sunken")], ["the dab", dab, hex("--sunken")], ["the empty ring", dab, hex("--surface-0")], ["a question", asks, hex("--bg")], ["a question, on its card", asks, hex("--surface-0")], ["the count", hex("--amber"), hex("--surface-0")]] as const) assert.ok(contrast(line, ground) >= 3, `${name}: ${what} ${contrast(line, ground).toFixed(2)}`);
	}
});

test("the ink's outlines stay where they belong: round a card in the conversation alone, inside the boxes that scroll, and whole where --p is unknown", () => {
	const text = readFileSync(new URL("../gui/themes/quiet/ade.css", import.meta.url), "utf8");
	for (const [, sel] of text.matchAll(/([^\n{}]*::after) \{ content: ""; \}/g)) assert.doesNotMatch(sel!, /(^|, )\.(wait-card|ade-ask)/, "a card elsewhere has no place of its own to hold the outline");
	const out = Number(/position: absolute; inset: -(\d+)px/.exec(text)![1]);
	for (const box of [/\.ade-top \{ margin-inline: -(\d+)px; padding: (\d+)px; \}/, /\.ade-rows \{ margin-top: (\d+)px; padding-block: (\d+)px;/]) assert.ok(Number(box.exec(text)?.[2]) >= out, `${box}`);
	assert.doesNotMatch(text, /var\(--p\)/);
});

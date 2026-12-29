import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { preprocessCSS, resolveConfig } from "vite";
import { shortened } from "../scripts/ade-scope.ts";
import { EDGE } from "../scripts/theme-edge.ts";
import { VIEWS } from "../src/views.ts";
import { contrast, declarations, mix, rulesOf, scopedRulesOf } from "./css-rules.ts";

// A theme dresses the Dashboard's parts, and its rules end at ADE's page (scripts/theme-edge.ts): Storybook's columns for the conversation left ADE's text 42 px wide, and its header's paper lay over the agent's name. The sheets are read as the page's own build makes them.
const file = (path: string) => fileURLToPath(new URL(`../gui/${path}`, import.meta.url)), sheet = (view: string) => file(`themes/${view}/${view}.css`), source = (view: string) => readFileSync(sheet(view), "utf8");
const config = await resolveConfig({ configFile: file("vite.config.ts"), logLevel: "silent" }, "build"), built = async (css: string, view: string) => (await preprocessCSS(css, sheet(view), config)).code;
const THEMES = VIEWS.filter((view) => view !== "standard");
/** What may go on into ADE: the theme's tokens, what it stops, and the page itself. */
const carried = (body: string) => declarations(body).every(([name, value]) => name.startsWith("--") || (/^(animation|transition|box-shadow|text-shadow|backdrop-filter|scroll-behavior)$/.test(name) && /^(none|auto)( !important)?$/.test(value)));
const page = (part: string) => /^\[data-view=[^\s]*$|(^|\s)(html(\[[^\s]*)?|body|::selection)$/.test(part);
const inside = (css: string) => scopedRulesOf(css).filter((r) => !carried(r.body)).flatMap((r) => r.parts).filter((part) => !page(part) && !part.includes(EDGE));

test("no rule of any theme lays out or paints a part of ADE's page", async () => {
	for (const view of THEMES) assert.deepEqual(inside(await built(source(view), view)), [], view);
	assert.ok(inside(source("storybook")).includes('[data-view="storybook"] .tx.in'), "the sheet itself has the rule that did it");
});

test("the next theme has the same edge without a word of its own for it", async () => {
	const css = '[data-view="next"] { --bg: #000; }\n[data-view="next"] .hud, [data-view="next"] .tx.in > .tx-body::before { background: red; }\n[data-view="next"] * { animation: none !important; }\n@keyframes a { from { color: red; } to { color: blue; } }', out = await built(css, "next");
	assert.deepEqual(rulesOf(out).map((r) => r.parts), [['[data-view="next"]'], [`[data-view="next"] .hud${EDGE}`, `[data-view="next"] .tx.in > .tx-body${EDGE}::before`], ['[data-view="next"] *']]);
	assert.match(out, /from \{ color: red; \} to \{ color: blue; \}/);
});

test("F004: what a rule holds in a nested condition counts, and no part of the page is let through for its name", async () => {
	const parts = async (css: string) => rulesOf(await built(css, "next")).flatMap((r) => r.parts), hud = '[data-view="next"] .hud';
	assert.deepEqual(await parts(`${hud} { @media (max-width: 640px) { padding: 0; } }`), [hud + EDGE]);
	assert.deepEqual(await parts(`${hud} { @media (max-width: 640px) { @supports (gap: 0) { padding: 0; } } }`), [hud + EDGE]);
	assert.deepEqual(await parts(`${hud} { @media (max-width: 640px) { animation: none; } }`), [hud], "a stop is a stop there too");
	for (const at of ['[data-view="next"] [data-view="map"]', '[data-view="next"] .tx:not([data-slot="backdrop"] *)', '[data-view="next"] [data-slot="backdrop"]']) assert.deepEqual(await parts(`${at} { padding: 0; }`), [at + EDGE]);
});

test("P3-8: in Standard the header's Link notice can be read on its own tint, on the map and the settings page", () => {
	const rules = rulesOf(readFileSync(file("style.css"), "utf8")), root = new Map(rules.filter((r) => r.parts.includes(":root")).flatMap((r) => declarations(r.body))), of = (part: string, name: string) => rules.filter((r) => r.parts.includes(part)).flatMap((r) => declarations(r.body)).filter(([k]) => k === name).at(-1)?.[1];
	const at = 'body:is([data-route="map"], [data-route="settings"]) #link-alerts', said = of(`html[data-view="standard"] ${at}[data-state="waiting"]`, "color") ?? of(".pair-btn", "color")!;
	const color = (v: string): string => ((mixed) => (mixed ? mix(root.get(mixed[1]!)!, Number(mixed[2]) / 100, root.get(mixed[3]!)!) : root.get(/^var\((--[\w-]+)\)$/.exec(v)![1]!)!))(/^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(v));
	const tint = Number(/currentColor (\d+)%/.exec(of(at, "background")!)![1]) / 100, [r, g, b, a] = /rgba\(([^)]*)\)/.exec(root.get("--panel")!)![1]!.split(",").map(Number) as [number, number, number, number];
	const ground = mix(`#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`, a, root.get("--bg")!), text = color(said);
	assert.ok(contrast(text, mix(text, tint, ground)) >= 4.5, `${said}: ${contrast(text, mix(text, tint, ground)).toFixed(2)}`);
});

test("everywhere else a theme is what it was: the edge weighs nothing, and without it each sheet is the one that was written; the settings page and other sheets have none", async () => {
	const shape = (css: string) => scopedRulesOf(css).map((r) => [r.conditions, r.parts, r.body]);
	for (const view of THEMES) assert.deepEqual(shape((await built(source(view), view)).replaceAll(EDGE, "")), shape(source(view)), view);
	assert.match(EDGE, /^:not\(:where\(\[data-mode=ade\] body:not\(\[data-route=settings\]\) .*\)\)$/);
	for (const name of ["style.css", "zen.css", "ade.css", "adetalk.css"]) assert.ok(!(await preprocessCSS(readFileSync(file(name), "utf8"), file(name), config)).code.includes(EDGE), name);
});

test("ADE's sheets go out with a short scope of the same weight, and are otherwise the ones that were written", async () => {
	assert.equal(shortened('html[data-mode="ade"][data-kbd] .a, html[data-mode="ade"]:has(> body) .b'), "html.ade[data-kbd] .a, html.ade:has(> body) .b");
	assert.equal(shortened('[data-mode="ade"] .a, .mode-switch [data-mode="ade"]'), '.ade .a, .mode-switch [data-mode="ade"]', "the switch's button is not the page");
	const shape = (css: string) => scopedRulesOf(css).map((r) => [r.conditions, r.parts, r.body]), out = async (name: string) => (await preprocessCSS(readFileSync(file(name), "utf8"), file(name), config)).code;
	for (const name of ["ade.css", "adetalk.css"]) {
		const code = await out(name);
		assert.ok(!/(html|^\s*|,\s*)\[data-mode="?ade/m.test(code), name);
		assert.deepEqual(shape(code), scopedRulesOf(readFileSync(file(name), "utf8")).map((r) => [r.conditions, r.parts.map(shortened), r.body]), name);
	}
	assert.match(await out("toolbox.css"), /html\[data-mode="ade"\]/, "no other sheet");
});

test("a placeholder in ADE is the theme's dim, which can be read on every ground of every theme", () => {
	const ade = readFileSync(file("ade.css"), "utf8");
	assert.match(ade, /:where\(html\[data-mode="ade"\]\) ::placeholder \{ color: var\(--dim\); opacity: 1; \}/);
	let grounds = 0;
	for (const view of VIEWS) {
		const rules = rulesOf(view === "standard" ? readFileSync(file("style.css"), "utf8") : source(view)).filter((r) => r.parts.some((p) => (view === "standard" ? p === ":root" : /^\[data-view="\w+"\](\[data-phase="night"\])?$/.test(p))));
		const base = new Map<string, string>();
		for (const r of rules) {
			const own = new Map([...base, ...declarations(r.body)]);
			if (!declarations(r.body).some(([name]) => name === "--dim")) continue;
			if (!base.size) for (const [k, v] of own) base.set(k, v);
			for (const ground of ["--bg", "--raised", "--sunken"]) (grounds++, assert.ok(contrast(own.get("--dim")!, own.get(ground)!) >= 4.5, `${view} ${r.selector} ${ground}`));
		}
	}
	assert.equal(grounds, (VIEWS.length + 1) * 3, "Storybook has a day and a night");
});

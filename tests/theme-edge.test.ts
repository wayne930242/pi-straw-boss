import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { preprocessCSS, resolveConfig } from "vite";
import { EDGE } from "../scripts/theme-edge.ts";
import { VIEWS } from "../src/views.ts";
import { contrast, declarations, rulesOf } from "./css-rules.ts";

// A theme dresses the Dashboard's parts, and its rules end at ADE's page (scripts/theme-edge.ts): Storybook's columns for the conversation left ADE's text 42 px wide, and its header's paper lay over the agent's name. The sheets are read as the page's own build makes them.
const file = (path: string) => fileURLToPath(new URL(`../gui/${path}`, import.meta.url)), sheet = (view: string) => file(`themes/${view}/${view}.css`), source = (view: string) => readFileSync(sheet(view), "utf8");
const config = await resolveConfig({ configFile: file("vite.config.ts"), logLevel: "silent" }, "build"), built = async (css: string, view: string) => (await preprocessCSS(css, sheet(view), config)).code;
const THEMES = VIEWS.filter((view) => view !== "standard");
/** What may go on into ADE: the theme's tokens, what it stops, and the page itself with what lies behind it. */
const carried = (body: string) => declarations(body).every(([name, value]) => name.startsWith("--") || (/^(animation|transition|box-shadow|text-shadow|backdrop-filter|scroll-behavior)$/.test(name) && /^(none|auto)( !important)?$/.test(value)));
const page = (part: string) => /(^|\s)(html(\[[^\s]*)?|body|\[data-view=[^\s]*|::selection)$/.test(part) || part.includes('[data-slot="backdrop"]');
const inside = (css: string) => rulesOf(css).filter((r) => !carried(r.body)).flatMap((r) => r.parts).filter((part) => !page(part) && !part.includes(EDGE));

test("no rule of any theme lays out or paints a part of ADE's page", async () => {
	for (const view of THEMES) assert.deepEqual(inside(await built(source(view), view)), [], view);
	assert.ok(inside(source("storybook")).includes('[data-view="storybook"] .tx.in'), "the sheet itself has the rule that did it");
});

test("the next theme has the same edge without a word of its own for it", async () => {
	const css = '[data-view="next"] { --bg: #000; }\n[data-view="next"] .hud, [data-view="next"] .tx.in > .tx-body::before { background: red; }\n[data-view="next"] * { animation: none !important; }\n@keyframes a { from { color: red; } to { color: blue; } }', out = await built(css, "next");
	assert.deepEqual(rulesOf(out).map((r) => r.parts), [['[data-view="next"]'], [`[data-view="next"] .hud${EDGE}`, `[data-view="next"] .tx.in > .tx-body${EDGE}::before`], ['[data-view="next"] *']]);
	assert.match(out, /from \{ color: red; \} to \{ color: blue; \}/);
});

test("everywhere else a theme is what it was: the edge weighs nothing, and without it each sheet is the one that was written; the settings page and other sheets have none", async () => {
	const shape = (css: string) => rulesOf(css).map((r) => [r.parts, r.body]);
	for (const view of THEMES) assert.deepEqual(shape((await built(source(view), view)).replaceAll(EDGE, "")), shape(source(view)), view);
	assert.match(EDGE, /^:not\(:where\(\[data-mode=ade\] body:not\(\[data-route=settings\]\) .*\)\)$/);
	for (const name of ["style.css", "zen.css", "ade.css", "adetalk.css"]) assert.ok(!(await preprocessCSS(readFileSync(file(name), "utf8"), file(name), config)).code.includes(EDGE), name);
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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { boot } from "./bootrun.ts";
import { rulesOf } from "./css-rules.ts";
import { El, page } from "./fake-dom.ts";
import { mountModes } from "../gui/modeswitch.ts";
import { formatRoute, parseRoute, type Route } from "../gui/router.ts";
import { MODES, type ModeName } from "../src/views.ts";

// The mode switch (gui/modeswitch.ts): one control for Dashboard and Zen, the same element in the same place in both (boss, 2026-12-24: 「就當成一般的模式切換」).
const read = (f: string) => readFileSync(new URL(`../gui/${f}`, import.meta.url), "utf8");
const markup = read("index.html"), css = read("style.css"), zen = read("zen.css");
const group = () => {
	const at = markup.indexOf('<div class="mode-switch"'), html = markup.slice(at, markup.indexOf("</div>", at) + 6);
	page.body.replaceChildren(new DOMParser().parseFromString(html, "text/html").body.firstElementChild as unknown as El);
	return page.getElementById("mode-switch")!;
};
const html = () => new El("html") as unknown as HTMLElement;
const pressed = (g: El) => g.all((el) => el.getAttribute("aria-pressed") === "true").map((el) => el.dataset.mode);

test("the switch shows the mode that is on, a press asks for that mode, and a change from elsewhere (the palette, a session opened) shows on the next sync", () => {
	const g = group(), root = html(), asked: ModeName[] = [];
	let now: ModeName = "dashboard";
	const modes = mountModes(g as unknown as HTMLElement, { root, now: () => now, said: { textContent: "" }, pick: (name) => void asked.push(name) });
	const [ade, dashboard, zenButton] = g.all((el) => el.tagName === "button");
	assert.deepEqual([ade!.dataset.mode, dashboard!.dataset.mode, zenButton!.dataset.mode], ["ade", "dashboard", "zen"]);
	assert.deepEqual([pressed(g), root.dataset.mode], [["dashboard"], "dashboard"]);
	zenButton!.focus();
	zenButton!.click();
	assert.deepEqual(asked, ["zen"]);
	assert.notEqual(page.activeElement, zenButton, "the press lets go of the focus, so Enter and Space are the new mode's keys, not the button's again");
	now = "zen";
	modes.sync();
	assert.deepEqual([pressed(g), root.dataset.mode], [["zen"], "zen"]);
	dashboard!.click();
	assert.deepEqual(asked, ["zen", "dashboard"]);
	ade!.click();
	now = "ade";
	modes.sync();
	assert.deepEqual([asked.at(-1), pressed(g), root.dataset.mode], ["ade", ["ade"], "ade"]);
	assert.ok(root.classList.contains("ade"), "ADE's built sheets ask for the class");
	now = "zen", modes.sync();
	assert.ok(!root.classList.contains("ade"), "and it goes with the mode");
	now = "ade", modes.sync();
});

test("a reader hears the new mode, whoever moved it, and nothing on opening; the region is outside what either mode hides (zen-review-F004)", () => {
	const g = group(), said = { textContent: "" };
	for (const b of g.all((el) => el.tagName === "button")) (b.querySelector("span")!.textContent = b.dataset.mode === "zen" ? "Zen" : "Dashboard"), b.setAttribute("aria-label", "the button's whole title"); // i18n.ts does this on the page
	let now: ModeName = "zen";
	const modes = mountModes(g as unknown as HTMLElement, { root: html(), now: () => now, said, pick: () => {} });
	modes.sync(); // the face is drawn again for other reasons too
	assert.equal(said.textContent, "", "the mode the page opens in is no news");
	now = "dashboard";
	modes.sync();
	assert.equal(said.textContent, "Mode: Dashboard");
	now = "zen";
	modes.sync();
	assert.equal(said.textContent, "Mode: Zen");
	const at = markup.indexOf('id="mode-said"');
	assert.match(markup.slice(at - 40, at + 40), /<p class="mode-said" id="mode-said" role="status">/);
	assert.ok(at > markup.indexOf("</main>") && at < markup.indexOf('id="zen"'), "beside the page and Zen, inside neither");
	const rule = rulesOf(css).find((r) => r.parts.includes(".mode-said"));
	assert.match(rule?.body ?? "", /clip-path: inset\(50%\)/);
	assert.ok(!/display: none|visibility/.test(rule!.body));
});

test("an Enter held on the switch presses nothing where the focus lands: only a fresh press acts there (zen-review-F004)", () => {
	const g = group(), into = new El("button");
	page.body.append(into);
	mountModes(g as unknown as HTMLElement, { root: html(), now: () => "dashboard", said: { textContent: "" }, pick: () => into.focus() });
	const key = (target: El, name: string, repeat = false) => {
		const e = { key: name, repeat, target, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
		for (const on of page.on.keydown ?? []) on(e);
		return [e.defaultPrevented, e.stopped];
	};
	const zenButton = g.all((el) => el.dataset.mode === "zen")[0];
	assert.deepEqual(key(zenButton!, "Enter"), [false, false], "the press itself is the button's");
	zenButton!.click();
	assert.equal(page.activeElement, into);
	assert.deepEqual([key(into, "Enter", true), key(into, "Enter", true)], [[true, true], [true, true]], "its repeats go nowhere");
	assert.deepEqual(key(into, "Enter"), [false, false], "a fresh Enter is the new place's");
	assert.deepEqual(key(into, "Enter", true), [false, false], "and so are its repeats");
});

test("a press gives the text box he was typing in the focus again when its mode comes back, and at once when the mode was on already (zen-review-2-F001, F007)", () => {
	const g = group(), composer = new El("textarea"), dialog = new El("button");
	page.body.append(composer, dialog);
	let now: ModeName = "dashboard";
	mountModes(g as unknown as HTMLElement, { root: html(), now: () => now, said: { textContent: "" }, pick: (name) => { if (name !== now && (now = name) === "dashboard") dialog.focus(); } });
	const press = (name: ModeName) => { const b = g.all((el) => el.dataset.mode === name)[0]!; b.bubble("focusin", { relatedTarget: page.activeElement }); page.focused = b; b.click(); };
	composer.focus();
	press("dashboard");
	assert.equal(page.focused, composer, "the current mode: nothing moved");
	press("zen");
	assert.equal(page.focused, undefined, "Zen has none of its own to give back");
	press("dashboard");
	assert.equal(page.focused, composer, "not the dialog that is open beside it");
	dialog.focus();
	press("zen");
	press("dashboard");
	assert.equal(page.focused, dialog, "a control of the dialog is the dialog's to give back");
});

test("a second quick Enter or Space on the switch presses nothing where the focus lands (zen-review-2-F005)", () => {
	const g = group(), into = new El("button");
	page.body.append(into);
	mountModes(g as unknown as HTMLElement, { root: html(), now: () => "dashboard", said: { textContent: "" }, pick: () => into.focus() });
	const key = (target: El, name: string, timeStamp: number) => {
		const e = { key: name, repeat: false, target, timeStamp, stopped: false, preventDefault() {}, stopPropagation() { this.stopped = true; } };
		for (const on of page.on.keydown ?? []) on(e);
		return e.stopped;
	};
	const zenButton = g.all((el) => el.dataset.mode === "zen")[0]!;
	zenButton.bubble("click", { detail: 0, timeStamp: 1000 }); // a key's press has no detail
	assert.deepEqual([key(into, "Enter", 1090), key(into, " ", 1200), key(into, "Tab", 1200), key(into, "Enter", 1450)], [true, true, false, false]);
	zenButton.bubble("click", { detail: 1, timeStamp: 3000 });
	assert.equal(key(into, "Enter", 3100), false, "a pointer's press has no second Enter");
});

test("one switch, first in the page's header, each mode named in words and told to a reader; the old Zen button is gone", () => {
	const g = group();
	assert.equal(markup.split('id="mode-switch"').length, 2);
	assert.ok(markup.indexOf('id="mode-switch"') > markup.indexOf('id="hud"') && markup.indexOf('id="mode-switch"') < markup.indexOf('class="brand"'), "first in the header: its place depends on no theme's fonts");
	assert.deepEqual([g.getAttribute("role"), g.dataset.mLabel], ["group", "mode_label"]);
	for (const b of g.all((el) => el.tagName === "button")) assert.ok(b.dataset.mLabel && b.dataset.mTitle && b.querySelector("svg") && b.querySelector("span")!.dataset.m, "a glyph for a phone, a word, and a name");
	assert.ok(!/zen-enter/.test(markup + css + zen + read("themes/geek/geek.css")));
});

test("Zen keeps the header's box and shows the switch alone in it, so it stays on the same pixels; a layer over Zen hides it", () => {
	const rule = (sel: string) => rulesOf(css).filter((r) => r.parts.includes(sel)).map((r) => r.body).join(";");
	assert.match(rule('html[data-view="zen"] .shell > :not(#hud)'), /display: none/);
	assert.match(rule('html[data-view="zen"] #hud > :not(#mode-switch)'), /display: none/);
	assert.ok(!rulesOf(css).some((r) => r.parts.some((p) => /^html\[data-view="zen"\] (:is\()?\.shell[,)]?/.test(p) && !p.includes(">")) && /display: none/.test(r.body)), "the shell itself is laid out");
	assert.match(rule('html[data-view="zen"] #hud'), /pointer-events: none/, "the empty header takes no press from Zen's corner");
	assert.match(rule('html[data-view="zen"] #mode-switch'), /pointer-events: auto/);
	const hidden = rulesOf(zen).find((r) => r.parts.some((p) => p.endsWith("#mode-switch")) && /visibility: hidden/.test(r.body));
	for (const layer of [".zen-term", ".palette", ".zen-menu", ".zen-musicpanel", ".target-veil"]) assert.ok(hidden?.selector.includes(layer), `${layer} covers the page: the switch is not over it`);
});

test("the first frame lights the right mode, before any script of the page runs", () => {
	assert.deepEqual(["ade", "1", "0"].map((zen) => boot(null, false, null, { zen }).ade), [true, false, false], "the first frame has ADE's scope");
	assert.deepEqual([boot("raven", false, null, { zen: "1" }).mode, boot("raven", false, null, { zen: "0" }).mode, boot("zen", false, null).mode, boot("zen", false, null, { zen: "0" }).mode, boot(null, false, null).mode, boot(null, false, null, { zen: "ade" }).mode], ["zen", "dashboard", "zen", "dashboard", "dashboard", "ade"], "a device that never chose opens in Dashboard");
});

test("the switch stands where it stays from the first frame: the body has its route before anything is painted, as main.ts writes it later (zen-review-F005)", () => {
	assert.match(read("main.ts"), /const slot = next\.view === "head" \|\| next\.view === "agent" \? "session" : next\.view;[^\n]*\n\tdocument\.body\.dataset\.route = slot;/);
	const slot = (rel: string) => ((r: Route) => (r.view === "head" || r.view === "agent" ? "session" : r.view))(parseRoute(rel));
	const paths = ["", ...([{ view: "workspace", ws: "w1" }, { view: "session", ws: "w1", key: "a/1" }, { view: "session", ws: "..", key: "s" }, { view: "head" }, { view: "agent", agent: "s/1" }, { view: "settings" }, { view: "settings", section: "teams" }] as Route[]).map(formatRoute), "a", "a/x/y", "w", "w/", "w/w1/", "w/w1/s", "w/w1/x/y", "head/x", "settings/none", "nowhere"];
	for (const path of paths) assert.equal(boot(null, false, null, { zen: "1", path }).route, slot(path), `/${path}`);
	assert.equal(boot(null, false, null, { refuse: true, path: "w/w1" }).route, "workspace", "a refused storage changes nothing here");
});

test("one list of modes: each has its button, in that order, its lit rule, and its room in the width Zen keeps clear beside the switch (a third mode is one entry and its rule)", () => {
	const names = Object.keys(MODES), g = group(), body = (selector: string) => rulesOf(css).filter((r) => r.parts.includes(selector)).map((r) => r.body).join(";");
	assert.deepEqual(g.all((el) => el.tagName === "button").map((b) => b.dataset.mode), names, "a button for each, in the list's order");
	const lit = rulesOf(css).filter((r) => r.parts.some((p) => p.startsWith("html[data-mode=")));
	assert.deepEqual(lit.map((r) => r.parts), [names.map((name) => `html[data-mode="${name}"] .mode-switch [data-mode="${name}"]`)], "one lit rule names every mode; forced colours change its colours, not its list");
	assert.match(body("html"), new RegExp(`--modes: ${names.length};`), "the switch is as wide as its buttons");
	assert.match(body("html"), /--modes-w: calc\(var\(--modes\) \* 44px \+ 2px\)/);
	for (const [selector, prop] of [[".zen-company > header", "padding-left"], [".zen-strip", "left"]] as const) assert.ok(rulesOf(zen).some((r) => r.parts.includes(`[data-view="zen"] ${selector}`) && new RegExp(`(^|[ ;])${prop}: calc\\(var\\(--modes-w\\) \\+`).test(r.body)), `${selector}, which stands beside the switch in a short window, reads its width`);
});

test("Zen's corner stands level with the switch: its 44 px buttons hang from the switch's middle, wherever the header puts it, and stay when a layer hides the switch", () => {
	const all = rulesOf(zen), corner = all.filter((r) => r.parts.includes('[data-view="zen"] .zen-corner')).map((r) => r.body).join(";");
	assert.ok(all.some((r) => r.parts.includes('[data-view="zen"] #mode-switch') && /anchor-name: --mode-switch/.test(r.body)), "the switch is the anchor");
	assert.match(corner, /top: calc\(anchor\(--mode-switch center\) - 22px\)/, "half of a button above the switch's middle");
	assert.match(corner, /position-visibility: always/, "the menu, the palette and the terminal hide the switch, never the button that closes the menu");
	assert.match(corner, /top: max\(8px, env\(safe-area-inset-top\)\)/, "a browser without anchor positioning keeps a place at the top");
	assert.ok(all.some((r) => r.parts.some((p) => p.includes(".zen-menubtn")) && /height: 44px/.test(r.body)));
	assert.match(read("zenmenu.ts"), /m\.zen_menu\(\) \}, "⋯"\)/, "and its dots are at the middle of the line");
});

test("the words: the page is Dashboard, Zen is Zen, and nothing tells of Esc Esc but the terminal inside Zen", () => {
	for (const [file, dashboard, back] of [["en", "Dashboard", "Switch to Dashboard"], ["zh-TW", "儀表板", "切換到儀表板"]] as const) {
		const words = JSON.parse(read(`messages/${file}.json`)) as Record<string, string>;
		assert.deepEqual([words.mode_dashboard, words.pal_leave], [dashboard, back]);
		for (const gone of ["zen_enter", "zen_enter_wide", "zen_enter_title", "zen_leave", "zen_leave_title", "zen_esc_hint"]) assert.equal(words[gone], undefined, gone);
		assert.deepEqual(Object.entries(words).filter(([k, v]) => /^(zen|pal)_/.test(k) && /Esc Esc|Esc again|再按一次/.test(v)).map(([k]) => k), ["zen_term_esc_hint"]);
	}
});

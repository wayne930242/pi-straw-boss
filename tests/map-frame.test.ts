import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { El, page } from "./fake-dom.ts";

const markup = readFileSync(new URL("../gui/index.html", import.meta.url), "utf8");
const frame = () => {
	const shell = markup.slice(markup.indexOf('<div class="shell"'), markup.indexOf('<section class="zoom'));
	page.body.replaceChildren(new DOMParser().parseFromString(shell, "text/html").body.firstElementChild as unknown as El);
	page.body.firstElementChild!.removeAttribute("inert"); // the first snapshot has come (connect.ts)
	return (id: string) => page.getElementById(id)!;
};

test("Home uses real Map and Head links; a phone keeps Head and Settings inside More even without any map actions", async () => {
	const el = frame(), nav = el("map-nav"), head = el("head-btn"), prefs = el("prefs"), pop = el("bar-pop");
	const tab = nav.querySelector('a[href="./"]')!;
	const { mapFrame } = await import("../gui/mapframe.ts");
	pop.matches = (selector) => { assert.equal(selector, ":popover-open"); return false; };
	const place = mapFrame((id) => el(id) as unknown as HTMLElement);
	place("map", false);
	assert.equal(tab.getAttribute("aria-current"), "page");
	assert.ok(nav.contains(head));
	assert.equal(head.getAttribute("href"), "head");
	assert.equal(head.dataset.route, "head");
	assert.ok(el("map-key").contains(el("legend")) && el("map-key").contains(el("s-working")));
	head.hidden = true;
	prefs.focus();
	place("map", true);
	assert.equal(page.activeElement, el("bar-more"), "a control moving inside the closed menu hands focus to More");
	assert.ok(pop.contains(head) && pop.contains(prefs));
	assert.equal(prefs.dataset.route, "settings");
	place("map", false);
	assert.equal(page.activeElement, prefs, "when More leaves the row, Settings takes focus if Head is unavailable");
	place("map", true);
	assert.ok(head.hidden, "presentation does not decide whether the head is available");
	place("workspace", true);
	assert.ok(!pop.contains(prefs) && pop.contains(head));
	assert.ok(!el("map-key").contains(el("legend")) && !el("map-key").contains(el("s-working")));
	assert.equal(page.body.all((node) => node.id === "prefs").length, 1);
});

test("Settings and Teams select Settings alone; More keeps the navigation reachable when map actions are hidden", async () => {
	const el = frame(), nav = el("map-nav"), tab = nav.querySelector('a[href="./"]')!, head = el("head-btn"), prefs = el("prefs"), pop = el("bar-pop");
	const { mapFrame } = await import("../gui/mapframe.ts");
	pop.matches = () => false;
	const place = mapFrame((id) => el(id) as unknown as HTMLElement);
	place("settings", false);
	assert.equal(prefs.getAttribute("aria-current"), "page");
	assert.ok(!tab.hasAttribute("aria-current") && nav.contains(head) && el("hud").contains(prefs));
	assert.ok(el("map-key").contains(el("stats")));
	head.hidden = el("auto-sw").hidden = el("dismiss-all").hidden = el("roster-open").hidden = true;
	tab.focus();
	place("settings", true);
	assert.equal(page.activeElement, el("hud").querySelector(".brand"), "the brand is the phone's Map link");
	assert.ok(!el("bar-more").hidden, "Settings remains available without any map actions");
	place("settings", false);
	prefs.focus();
	place("settings", true);
	assert.equal(page.activeElement, el("bar-more"));
	const acts = pop.querySelector(".bar-acts")!;
	assert.ok(acts.hidden && pop.contains(head) && pop.contains(prefs) && !acts.contains(head) && !acts.contains(prefs));
	assert.equal(prefs.getAttribute("aria-current"), "page");
	place("map", true);
	assert.ok(!acts.hidden && acts.contains(head) && acts.contains(prefs));
	assert.equal(tab.getAttribute("aria-current"), "page");
	assert.ok(!prefs.hasAttribute("aria-current"));
	place("settings", true);
	place("session", false);
	assert.ok(!acts.hidden && !prefs.hasAttribute("aria-current") && !tab.hasAttribute("aria-current"));
	assert.ok(el("hud").contains(el("stats")) && acts.contains(head));
	assert.ok(el("bar-more").hidden);
	head.hidden = false;
	place("session", false);
	assert.ok(!el("bar-more").hidden, "a new reading can enable More on the same route");
	head.hidden = true;
	el("roster-open").hidden = false;
	place("session", false);
	assert.ok(!el("bar-more").hidden, "the roster alone keeps More reachable");
});

test("Home heading counts the same bases and sessions as the reading, not allied devices", async () => {
	const el = frame();
	assert.equal(el("map-heading")?.getAttribute("data-m"), "map_heading");
	const { mapTotals } = await import("../gui/mapframe.ts");
	assert.equal(mapTotals(0, 0), "");
	assert.equal(mapTotals(1, 1), "1 base / 1 session");
	assert.equal(mapTotals(3, 6), "3 bases / 6 sessions");
	assert.ok(el("map-counts") && !el("map-counts").hasAttribute("aria-live"));
});

test("late theme translation keeps the route heading and connection state", async () => {
	const { retranslate } = await import("../gui/i18n.ts");
	const { mountConnect } = await import("../gui/connect.ts");
	const title = markup.match(/<h2 id="settings-title"[^>]*>.*?<\/h2>/)![0], status = markup.match(/<p id="connect-text"[^>]*>.*?<\/p>/)![0];
	const dom = new DOMParser().parseFromString(`<div>${title}${status}<span data-m="settings"></span></div>`, "text/html");
	page.body.replaceChildren(dom.body.firstElementChild as unknown as El);
	const heading = page.getElementById("settings-title")!, line = page.getElementById("connect-text")!;
	heading.textContent = "Settings / Teams";
	mountConnect(() => {}, { win: new El("window"), dialog: new El("dialog"), retry: new El("button"), guarded: [], text: line } as never);
	line.textContent = "Reconnecting…";
	retranslate();
	assert.equal(page.body.querySelector("span")!.textContent, "Settings");
	assert.equal(heading.textContent, "Settings / Teams");
	assert.equal(line.textContent, "Reconnecting…");
});

test("on a recorded phone map the connection state and time share the row after More, not the main navigation row", () => {
	const css = readFileSync(new URL("../gui/style.css", import.meta.url), "utf8");
	assert.ok(css.includes('body[data-route="map"][data-recorded] .link { order: 3;'), "connection moves after More and before the timestamp");
	assert.ok(css.includes('body[data-route="map"][data-recorded] #map-last { order: 4;'));
});

test("only an empty reading gets the decorative lighthouse; one real New base control serves both states", () => {
	const el = frame();
	assert.equal(el("map-empty")?.querySelector("img")?.getAttribute("alt"), "");
	assert.equal(page.body.all((n) => n.dataset.open === "base").length, 1);
	const css = readFileSync(new URL("../gui/style.css", import.meta.url), "utf8");
	assert.ok(css.includes('#map[data-empty] #map-empty { display: grid;'));
	assert.ok(css.includes('html[data-view="standard"] #map[data-empty] .new-base'), "the dark CTA text belongs only on Standard's bright background");
	const render = readFileSync(new URL("../gui/render.ts", import.meta.url), "utf8");
	assert.ok(render.includes('toggleAttribute("data-empty", !ordered.length && !loose.length)'), "a loose ally is a real map card");
	for (const file of ["en", "zh-TW"]) {
		const words = JSON.parse(readFileSync(new URL(`../gui/messages/${file}.json`, import.meta.url), "utf8"));
		assert.equal(words.map_heading, file === "en" ? "Work map" : "工作地圖");
		assert.ok(words.map_empty && words.map_empty_hint);
	}
});

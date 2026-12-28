import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mayPull, pulls, type PullProbe, stays } from "../gui/psheet.ts";
import { FLICK, HALF, SLOP } from "../gui/swipe.ts";
import { rulesOf } from "./css-rules.ts";

// ADE's one phone sheet (psheet.ts, docs/specs/2026-12-24-ade.md §4): when a touch is a pull downward, what it must not start on, when a pulled sheet stays open, and that one set of rules places every panel above the bar.

test("a touch is read after SLOP px, and pulls the sheet only when it goes down and is mostly vertical", () => {
	assert.equal(pulls(0, SLOP - 1), "wait", "too early to say");
	assert.equal(pulls(SLOP - 1, 0), "wait");
	assert.equal(pulls(4, 30), "drag", "downward, steep: the sheet follows");
	assert.equal(pulls(4, -30), "pass", "upward is the page's scroll");
	assert.equal(pulls(30, 4), "pass", "sideways belongs to what scrolls sideways");
	assert.equal(pulls(30, 30), "pass", "a diagonal belongs to the page");
	assert.equal(pulls(10, 17), "drag", "just inside the ratio");
	assert.equal(pulls(10, 16), "pass", "just outside it");
});

test("a pulled sheet stays open while HALF of it shows or a flick goes up, and shuts when flicked down or pulled further: the drawer's rule, upright", () => {
	const height = 500, gone = height * (1 - HALF);
	assert.equal(stays(gone, height, 0), true, "HALF still shows");
	assert.equal(stays(gone + 1, height, 0), false, "less than that");
	assert.equal(stays(20, height, 0), true, "a short pull springs back");
	assert.equal(stays(20, height, FLICK), false, "a flick downward shuts it however far it went");
	assert.equal(stays(480, height, -FLICK), true, "a flick upward keeps it however far it was");
	assert.equal(stays(100, height, FLICK - 0.01), true, "a slow release is judged by the distance");
});

test("a pull starts on the grabber or the header always, and in the content only when nothing under the finger is scrolled; never in a text box or the terminal", () => {
	const div: PullProbe = { tag: "div" }, page: PullProbe[] = [div, { tag: "section" }];
	assert.equal(mayPull(page, false), true, "content at its top");
	const scrolled: PullProbe[] = [div, { tag: "div", scrolled: true }, { tag: "section" }];
	assert.equal(mayPull(scrolled, false), false, "a scroll that has somewhere to go up is the page's, all of this touch");
	assert.equal(mayPull(scrolled, true), true, "the grabber and the header pull however far the content is scrolled");
	for (const bad of [{ tag: "textarea" }, { tag: "input" }, { tag: "select" }, { tag: "div", editable: true }, { tag: "div", sink: true }])
		for (const grip of [false, true]) assert.equal(mayPull([div, bad], grip), false, `${JSON.stringify(bad)}, grip ${grip}`);
});

test("one rule places every ADE panel above the bar, under the header at the highest, with its own scroll and no pull to refresh", () => {
	const css = readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8"), rules = rulesOf(css);
	const sheet = rules.filter((r) => r.parts.some((p) => p.endsWith(".psheet.psheet"))).map((r) => r.body).join(";");
	assert.match(sheet, /inset: auto 0 var\(--ade-bar\)/);
	assert.match(sheet, /max-height: calc\(var\(--vvh, 100dvh\) - var\(--ade-h\) - var\(--ade-bar\)\)/);
	assert.match(sheet, /overscroll-behavior: contain/);
	assert.match(rules.filter((r) => r.parts.includes('html[data-mode="ade"] .psheet-veil')).map((r) => r.body).join(";"), /inset: 0 0 var\(--ade-bar\)/, "the veil leaves the bar free");
	assert.doesNotMatch(css, /\.ade-veil|\.dock \{ bottom|\.cmd-list \{ bottom/, "the copies each panel had are gone");
});

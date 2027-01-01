import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTRY_WORDS, type EntryState, SHIP_WORDS, type ShipEntryView, type ShipTargetView, type ShipVersionView, type ShipView, STEP_WORDS, type LaneStep, WHY_WORDS, type WhyCode, type Words } from "../src/contracts/ship.ts";
import { printShip } from "../src/shipprint.ts";

// `/boss ship` says what the page says, in the words of the one table (src/contracts/ship.ts): whatever state the contract has is in the terminal too, in both languages.

const AT = Date.UTC(2027, 0, 4, 9), MIN = 60_000, LANGS = [["zh", 0], ["en", 1]] as const;
const keys = <K extends string>(o: Record<K, unknown>) => Object.keys(o) as K[];
const view = (over: Partial<ShipView> = {}): ShipView => ({ id: "web-00000000", repo: "web", base: "main", on: "on", onAt: AT, found: { gate: [], targets: [] }, lane: { state: "idle" }, entries: [], targets: [], versions: [], older: 0, readAt: AT, ...over });
const entry = (place: number, state: EntryState, over: Partial<ShipEntryView> = {}): ShipEntryView => ({ id: `e${place}`, place, title: `Change ${place}`, state, since: AT - 5 * MIN, ...over });
const version = (n: number, over: Partial<ShipVersionView> = {}): ShipVersionView => ({ id: `v${n}`, name: `v${n}`, at: AT - 9 * MIN, entries: [{ id: `e${n}`, place: n, title: `Change ${n}` }], live: [], ...over });
const target = (key: string, over: Partial<ShipTargetView> = {}): ShipTargetView => ({ target: key, name: key, kind: "first", ...over });
const stop = (is: WhyCode) => ({ why: { is }, since: AT - 7 * MIN, next: { is: "press" as const } });
/** A list in which everything that can be said of an entry, a version or a target is so. */
const FULL = view({
	lane: { state: "stopped", stop: stop("base-red"), join: { version: "v5", since: AT - 3 * MIN, round: 1, entries: ["e5"], steps: [{ is: "gate", state: "doing", at: AT - 2 * MIN }], agents: [] } },
	entries: [entry(5, "joining"), entry(6, "ready", { guarding: true }), entry(7, "back", { why: { is: "red" } }), entry(8, "gone"), entry(4, "shipping", { version: "v4" }), entry(3, "live", { version: "v3" }), entry(2, "merged", { version: "v2" })],
	versions: [version(4, { unchecked: true }), version(3, { live: [{ target: "test", at: AT }], noTests: true }), version(2, { greenAfterRerun: true, failed: [{ target: "site", at: AT, why: { is: "deploy" } }] })],
	targets: [target("test", { now: { version: "v3", commit: "a".repeat(40), at: AT - 20 * MIN }, running: { version: "v4", since: AT - MIN, run: "r1" } }), target("site", { name: "Harbor", unread: true, hold: stop("twice"), next: "v4" }), target("shop", { yes: { id: "y1", why: { is: "first" }, command: "deploy shop", since: AT } }), target("desk", { notNow: { line: "closed until 18:00", since: AT, again: AT + 15 * MIN } })],
});
const has = (text: string, words: Words, n: 0 | 1, what: string) => assert.ok(text.includes(words[n]), `${what}: "${words[n]}" is missing in\n${text}`);

for (const [lang, n] of LANGS) test(`every state of the contract is said in its own words (${lang})`, () => {
	const text = printShip(FULL, lang), later = printShip(view({ found: { gate: [], targets: ["test"] }, targetsLater: true }), lang);
	for (const s of keys(ENTRY_WORDS)) has(text, ENTRY_WORDS[s].words, n, s);
	for (const s of keys(SHIP_WORDS)) has(s === "targetsLater" ? later : text, SHIP_WORDS[s].words, n, s);
});

for (const [lang, n] of LANGS) test(`every reason and every step of a join is said in its own words (${lang})`, () => {
	for (const is of keys(WHY_WORDS)) {
		has(printShip(view({ lane: { state: "stopped", stop: stop(is) } }), lang), WHY_WORDS[is], n, `a lane, ${is}`);
		has(printShip(view({ entries: [entry(1, "back", { why: { is } })] }), lang), WHY_WORDS[is], n, `an entry, ${is}`);
		has(printShip(view({ targets: [target("test", { hold: stop(is) })] }), lang), WHY_WORDS[is], n, `a target, ${is}`);
	}
	for (const is of keys(STEP_WORDS) as LaneStep[]) has(printShip(view({ lane: { state: "joining", join: { version: "v1", since: AT, round: 1, entries: [], steps: [{ is, state: "doing" }], agents: [] } } }), lang), STEP_WORDS[is], n, is);
});

test("each version says where it is, and each target what answers there", () => {
	const lines = printShip(FULL, "en").split("\n");
	assert.equal(lines.find((l) => l.startsWith("Latest")), "Latest v4 #4, Deploying, Being tested again · v3 #3, Live, No tests · v2 #2, Merged, Green on the second run, Deploy failed Harbor");
	assert.deepEqual(lines.slice(-4), ["  test · v3 Live 20 min · Deploying v4 1 min", "  Harbor · Not read back · Held Two versions in a row failed · next v4", "  shop · Waits for you First deploy", "  desk · Not now closed until 18:00"]);
});

test("a stop says when it goes on, and whose it is: his pause ends, sb's tries again", () => {
	const at = (over: object) => printShip(view({ lane: { state: "stopped", stop: { ...stop("hold"), next: { is: "until", at: AT + 30 * MIN }, ...over } } }), "en").split("\n")[1];
	assert.equal(at({ his: true }), "Stopped · Somebody paused it · 7 min, goes on in 30 min");
	assert.equal(at({ why: { is: "offline" }, told: { session: "s1", name: "docs-main" } }), "Stopped · Git keeps failing · 7 min, told docs-main, tries again in 30 min");
});

test("what a command or an agent wrote stays one line, without what would act on the terminal", () => {
	const wild = "a\u001b[31mb\nWaiting #9 forged", text = printShip(view({ entries: [entry(1, "back", { title: wild, urgent: wild, why: { is: "red", raw: wild } })], targets: [target("test", { name: wild, notNow: { line: wild, since: AT, again: AT } })] }), "en");
	assert.equal(text.split("\n").length, 3);
	assert.ok(!text.includes("\u001b"));
});

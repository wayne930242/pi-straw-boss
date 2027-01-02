import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSync } from "vite";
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
	const text = printShip(FULL, lang), later = printShip(view({ found: { gate: [], targets: ["test"] }, targetsLater: true }), lang), off = printShip(view({ on: "off", versions: FULL.versions }), lang);
	for (const s of keys(ENTRY_WORDS)) has(text, ENTRY_WORDS[s].words, n, s);
	for (const s of keys(SHIP_WORDS)) has(s === "targetsLater" ? later : s === "untested" ? off : text, SHIP_WORDS[s].words, n, s);
});

for (const [lang, n] of LANGS) test(`every reason and every step of a join is said in its own words (${lang})`, () => {
	for (const is of keys(WHY_WORDS)) {
		has(printShip(view({ lane: { state: "stopped", stop: stop(is) } }), lang), WHY_WORDS[is], n, `a lane, ${is}`);
		has(printShip(view({ entries: [entry(1, "back", { why: { is } })] }), lang), WHY_WORDS[is], n, `an entry, ${is}`);
		has(printShip(view({ targets: [target("test", { hold: stop(is) })] }), lang), WHY_WORDS[is], n, `a target, ${is}`);
	}
	for (const is of keys(STEP_WORDS) as LaneStep[]) has(printShip(view({ lane: { state: "joining", join: { version: "v1", since: AT, round: 1, entries: [], steps: [{ is, state: "doing" }], agents: [] } } }), lang), STEP_WORDS[is], n, is);
});

test("a commit on top of a version that is no known cut of it is said whole, with the line to print, in both languages", () => {
	const at = (lang: "zh" | "en") => printShip(view({ targets: [target("test", { hold: { ...stop("by-hand"), why: { is: "by-hand", raw: "abc1234", on: "v2" } } })] }), lang);
	assert.match(at("zh"), /有人直接換了那裡的版本：abc1234 做在 v2 上面，但 sb 不認得它是 v2 的發行 commit。CI 做的請看說明；deploy 做的，請讓 deploy 一做好就執行：echo "ship-cut: \$\(git rev-parse HEAD\)"$/m);
	assert.match(at("en"), /Somebody changed the version there by hand: abc1234 is on top of v2, and sb does not know it as its release commit\. If CI made it, see the guide; if deploy did, let it run this right after: echo "ship-cut: \$\(git rev-parse HEAD\)"$/m);
});

// ---- each field of the contract

/** The fields of an interface of the contract, read from its source: a new one is seen here before anybody uses it. */
const CONTRACT = ((file) => parseSync(file, readFileSync(new URL(`../src/contracts/${file}`, import.meta.url), "utf8")).program.body)("ship.ts");
const fieldsOf = (name: string): string[] => CONTRACT.flatMap((x) => (x.type === "ExportNamedDeclaration" && x.declaration?.type === "TSInterfaceDeclaration" && x.declaration.id.name === name ? x.declaration.body.body.flatMap((f) => (f.type === "TSPropertySignature" && f.key.type === "Identifier" ? [f.key.name] : [])) : []));
/** What the terminal says once the field is there, in both languages; or why it does not say it. */
type Says<T> = { [K in keyof Required<T>]: [over: Partial<T>, zh: string, en: string] | string };
const ENTRY: Says<ShipEntryView> = {
	id: "an id", place: [{ place: 77 }, "#77", "#77"], title: [{ title: "Rounding" }, "Rounding", "Rounding"], state: "its words are walked above", since: [{ since: AT - 44 * MIN }, "44 分鐘", "44 min"], owner: "the page opens it", seen: "it takes a word away on the page",
	waits: [{ waits: ["#3", "api #4"] }, "等 #3、api #4", "waits for #3, api #4"], repaired: [{ repaired: 12 }, "審查後又改了 12 行", "12 lines changed since its review"], alone: [{ alone: true }, "單獨上線", "ships alone"], undo: "a text of its agent, on the page", note: "a text of its agent, on the page", urgent: [{ urgent: "login is down" }, "急件：login is down", "urgent: login is down"],
	guarding: [{ guarding: true }, "先檢查", "First check"], why: [{ why: { is: "red", raw: "x is not y" } }, "測試沒過：x is not y", "The tests failed: x is not y"], run: "a log, on the page", left: "on the page", version: "its version says it", inside: "its version says it",
};
const VERSION: Says<ShipVersionView> = {
	id: "an id", name: [{ name: "v1.24.0" }, "v1.24.0", "v1.24.0"], at: "on the page", entries: [{ entries: [{ id: "e9", place: 99, title: "x" }] }, "#99", "#99"], live: [{ live: [{ target: "test", at: AT }] }, "已上線", "Live"],
	customersWithout: [{ customersWithout: 3 }, "還有 3 個地方沒有", "3 more without it"], inside: [{ inside: "v9" }, "跟 v9 一起上線", "with v9"], alone: [{ alone: true }, "單獨上線", "ships alone"], unchecked: [{ unchecked: true }, "重測中", "Being tested again"],
	noTests: [{ noTests: true }, "沒有測試", "No tests"], greenAfterRerun: [{ greenAfterRerun: true }, "重跑後才過", "Green on the second run"], failed: [{ failed: [{ target: "test", at: AT, why: { is: "deploy" } }] }, "部署失敗 test", "Deploy failed test"],
};
const TARGET: Says<ShipTargetView> = {
	target: "its name stands for it", name: [{ name: "Harbor" }, "Harbor", "Harbor"], kind: "it shows by what it waits for", after: "said where it waits",
	now: [{ now: { commit: "abcdef1234567", at: AT, foreign: true } }, "abcdef1（不是從這裡上線的）", "abcdef1 (not shipped from here)"], said: [{ said: "it names no commit: up" }, "it names no commit: up", "it names no commit: up"], unread: [{ unread: true }, "未回讀", "Not read back"], next: [{ next: "v6" }, "下一版 v6", "next v6"], waits: [{ waits: true, after: "stage" }, "等 stage", "waits for stage"],
	running: [{ running: { version: "v3", since: AT - MIN, undo: true, run: "r1" } }, "換回 v3", "back to v3"], undoFrom: [{ undoFrom: "v4" }, "v4 部署失敗，還沒換回去", "v4 failed and is not yet rolled back"], notNow: [{ notNow: { line: "closed", since: AT, again: AT } }, "現在不行 closed", "Not now closed"], hold: [{ hold: stop("twice") }, "暫停", "Held"], agent: [{ agent: { session: "s", name: "deployer" } }, "agent 正在找失敗的原因", "an agent looks into the failure"],
	yes: [{ yes: { id: "y", why: { is: "first" }, command: "x", since: AT } }, "等你", "Waits for you"], planAt: [{ planAt: AT + 3 * 60 * MIN }, "3 小時後問你", "asks you in 3 h"],
};
for (const [lang, n] of LANGS) for (const [name, says, row] of [
	["ShipEntryView", ENTRY, (o: object) => view({ entries: [entry(1, "ready", o)] })], ["ShipVersionView", VERSION, (o: object) => view({ versions: [version(1, o)] })], ["ShipTargetView", TARGET, (o: object) => view({ targets: [target("test", o)] })],
] as const) test(`each field of ${name} is said, or it is written here why not (${lang})`, () => {
	assert.deepEqual(Object.keys(says), fieldsOf(name), "a field of the contract that nobody has thought of here");
	const plain = printShip(row({}), lang), isSaid = ([over, ...words]: [object, string, string]) => !plain.includes(words[n]!) && printShip(row(over), lang).includes(words[n]!), missing = Object.entries(says as Record<string, string | [object, string, string]>).flatMap(([field, x]) => (typeof x === "string" || isSaid(x) ? [] : [`${field}: ${x[n + 1]}`]));
	assert.deepEqual(missing, []);
});

test("a version with a tag is known by its id: it deploys under its name, and every row calls it so", () => {
	const lines = printShip(view({ versions: [version(4, { name: "v1.4.0" }), version(3, { name: "v1.3.0", inside: "v4" })], targets: [target("test", { now: { version: "v3", commit: "a", at: AT - MIN }, running: { version: "v4", since: AT - MIN, run: "r1" }, next: "v4" })] }), "en").split("\n");
	assert.deepEqual(lines.slice(1), ["Latest v1.4.0 #4, Deploying · v1.3.0 #3, Merged, with v1.4.0", "  test · v1.3.0 Live 1 min · Deploying v1.4.0 1 min · next v1.4.0"]);
});

test("each version says where it is, and each target what answers there", () => {
	const lines = printShip(FULL, "en").split("\n");
	assert.equal(lines.find((l) => l.startsWith("Latest")), "Latest v4 #4, Deploying, Being tested again · v3 #3, Live, No tests · v2 #2, Merged, Green on the second run, Deploy failed Harbor");
	assert.match(printShip(view({ versions: [version(4)], targets: [target("test", { now: { failed: "v4", commit: "a", at: AT - MIN } })] }), "en"), /test · v4 Deploy failed 1 min$/);
	assert.deepEqual(lines.slice(-4), ["  test · v3 Live 20 min · Deploying v4 1 min", "  Harbor (site) · Not read back · Held Two versions in a row failed · next v4", "  shop · Waits for you First deploy", "  desk · Not now closed until 18:00"]);
});

test("a stop says when it goes on, and whose it is: his pause ends, sb's tries again", () => {
	const at = (over: object) => printShip(view({ lane: { state: "stopped", stop: { ...stop("hold"), next: { is: "until", at: AT + 30 * MIN }, ...over } } }), "en").split("\n")[1];
	assert.equal(at({ his: true }), "Stopped · Somebody paused it · 7 min, goes on in 30 min");
	assert.equal(at({ why: { is: "offline" }, told: { session: "s1", name: "docs-main" } }), "Stopped · Git keeps failing · 7 min, told docs-main, tries again in 30 min");
});

test("what a command or an agent wrote stays one line, without what would act on the terminal", () => {
	const wild = "a\u001b[31mb\nWaiting #9 forged \u202etxt.\u2066exe\u200f", text = printShip(view({ entries: [entry(1, "back", { title: wild, urgent: wild, why: { is: "red", raw: wild } })], targets: [target("test", { name: wild, notNow: { line: wild, since: AT, again: AT } })] }), "en");
	assert.equal(text.split("\n").length, 3);
	assert.ok(!text.includes("\u001b"));
	assert.doesNotMatch(text, /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/, "nothing turns the line around");
	assert.ok(text.includes("forged txt.exe"));
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { slotOf, type Slot } from "../src/server/record.ts";
import { createShipCards, DEPLOY, shipCard, type ShipAsk } from "../src/server/shipcard.ts";
import { loadMemory, resolveWait, type ShipCardAsk, updateMemory } from "../src/server/towermemory.ts";
import { writeService } from "../src/server/towerstore.ts";
import { pressRequest } from "../src/server/waitpress.ts";

// sb's own card for his yes to a target (src/server/shipcard.ts): one card for each question, none for one that is over, and only his press on "Deploy there" is a yes.

let dir: string, slot: Slot, now: number, asks: ShipAsk[], yes: ShipCardAsk[], gone: boolean;
const DAY = 24 * 3600_000, Q = (id: string, over: Partial<ShipAsk["asks"][number]> = {}): ShipAsk => ({ id, repo: "web-0a0a0a0a", name: "web", asks: [{ target: "test", name: "Test site", why: "first", command: "scripts/deploy test", since: 1, ...over }] });
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "ship-card-"));
	slot = slotOf(dir, {});
	[now, asks, yes, gone] = [Date.UTC(2027, 0, 4, 9), [Q("y1")], [], false];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const tower = () => writeService(slot, { workspace: "wA", label: "Alpha", id: "sb-tower-wa", name: "tower", pane: "wA:p0", tab: "wA:t0", created: new Date(now).toISOString(), seq: 1 });
const failures: string[] = [], sync = () => createShipCards({ slot, now: () => now, lang: () => "en", asks: () => asks, log: (event, facts) => void failures.push(`${event} ${JSON.stringify(facts)}`) }).sync();
const all = () => loadMemory(slot, "wA").memory.entries, open = () => all().filter((e) => e.state === "open" && e.shipAsk);
const events: string[] = [], press = (id: string, option: number, act = "choose") => pressRequest({
	slot, now: () => now, log: { line() {}, hide() {} }, locale: "en", live: async () => true, send: async () => ({ status: "delivered" }), boss: (text: string) => void events.push(text),
	shipPress: (ask: ShipCardAsk) => { if (gone) throw new Error("It changed meanwhile, so nothing was done."); yes.push(ask); },
} as never, "wA", { op: "press", id, act, option }, "gui");

test("where no repository ever used ship no tower is read: a card stays as it is", () => {
	tower();
	sync();
	asks = undefined as never;
	sync();
	assert.deepEqual([open().length, failures], [1, []]);
	asks = [];
	sync();
	assert.equal(open().length, 0);
});

test("one card a question, however often it is looked at; his press on the first option is the yes", async () => {
	sync();
	assert.equal(all().length, 0, "no tower holds cards: the list asks alone");
	tower();
	sync(); sync();
	const [card] = open();
	assert.equal(open().length, 1);
	assert.match(card!.card!.happened!, /Nothing runs before your yes:\nTest site .*: scripts\/deploy test$/);
	assert.equal((await press(card!.id, DEPLOY)).status, 200);
	assert.deepEqual([yes, open().length, events], [[{ repo: "web-0a0a0a0a", id: "y1" }], 0, []], "nothing is left for a tower to do");
	assert.notEqual((await press(card!.id, DEPLOY)).status, 200);
	assert.equal(yes.length, 1, "a yes counts once");
	assert.deepEqual(failures, []);
});

test("a question that changed closes its card, and a press on it does nothing", async () => {
	tower();
	sync();
	const old = open()[0]!.id;
	gone = true;
	const r = await press(old, DEPLOY);
	assert.deepEqual([r.status, yes, open().map((e) => e.id)], [409, [], [old]], "it stays open, and says so");
	gone = false;
	asks = [Q("y2", { command: "scripts/deploy test --fast", why: "changed", before: "scripts/deploy test" })];
	sync();
	assert.equal(open().length, 1);
	assert.match(open()[0]!.card!.happened!, /--fast \(before: scripts\/deploy test\)/);
	asks = [Q("y4", { why: "reordered", was: { after: "stage" } })];
	sync();
	assert.match(open()[0]!.card!.happened!, /scripts\/deploy test; as soon as it is merged \(before: once it is live on stage\)$/);
	asks = [];
	sync();
	assert.equal(open().length, 0);
	asks = [Q("y1")];
	sync();
	assert.equal(open()[0]?.shipAsk?.id, "y1", "asked again, it has a card again");
});

test("not yet is no yes, and it does not come back at once; an agent that closes the card says nothing for him", async () => {
	tower();
	sync();
	assert.equal((await press(open()[0]!.id, 1)).status, 200);
	sync();
	assert.deepEqual([yes, open().length], [[], 0]);
	asks = [Q("y3")];
	sync();
	updateMemory(slot, "wA", now, (m) => void resolveWait(m, open()[0]!.id, "Deploy there", now));
	sync();
	assert.deepEqual([yes, open().length], [[], 0]);
	now += 3 * DAY;
	sync();
	assert.deepEqual([yes, open().length], [[], 1], "later it is asked again");
});

test("the card shows the whole command, with what would hide or turn a part of it written out, or there is none", () => {
	const card = shipCard(Q("y", { command: "deploy a\u202eb\u200b", name: "x\u202ey" }), "en")!;
	assert.match(card.happened!, /deploy a\\u202eb\\u200b$/);
	assert.doesNotMatch(JSON.stringify(card), /\u202e|\u200b/);
	assert.equal(shipCard(Q("y", { command: "x".repeat(4000) }), "en"), undefined, "never cut: the list asks with the whole command");
	assert.match(shipCard(Q("y", { why: "asked-before" }), "zh")!.do, /不經過你/);
});

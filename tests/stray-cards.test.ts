import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createStrays, STRAY_MS } from "../src/server/straycards.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import type { Slot } from "../src/server/record.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { callControl } from "../src/server/socket.ts";
import { type Entry, loadMemory, updateMemory } from "../src/server/towermemory.ts";
import { startAutoWatch } from "../src/server/watchops.ts";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// An open card whose raiser is gone goes to its tower, once (docs/specs/2026-11-07-wait-cards.md, AC5).

const cardAt = (id: string, from: string | undefined, now: number) => ({ id, kind: "wait", text: "t", by: "run", via: "run", at: new Date(now).toISOString(), run: "r", for: "boss", state: "open", card: { type: "action", lang: "en", happened: "h", do: `Do ${id}`, ...(from ? { from: { id: from, name: `name of ${from}`, role: from.startsWith("link:") ? "device" : "main" } } : {}) } }) as Entry;

test("a card's tower is told once when its raiser has been off the net ten minutes; not for a raiser that is back or rotated, nor for a notice nobody took", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "psb-stray-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const slot = { dir, stateDir: dir } as Slot, live = new Set(["main-1", "main-2"]), told: string[] = [];
	let now = Date.parse("2026-12-25T04:00:00Z"), takes = false, reads = 0;
	const card = (id: string, from: string | undefined) => cardAt(id, from, now);
	updateMemory(slot, "wA", now, (m) => void m.entries.push(card("W1", "main-1"), card("W2", "main-2"), card("W3", "old"), card("W4", undefined), card("W5", "link:box")));
	const strays = createStrays({ slot, keys: () => ["wA"], live: async () => (reads++, new Set(live)), head: (id) => (id === "old" ? "main-2" : id), tell: (workspace, text) => (takes && told.push(`${workspace} ${text}`), takes) }, () => now);
	await strays.look();
	live.delete("main-1");
	await strays.look();
	now += STRAY_MS - 1; await strays.look();
	now += 1;
	const rev = loadMemory(slot, "wA").memory.rev;
	await strays.look();
	assert.deepEqual([told.length, loadMemory(slot, "wA").memory.rev], [0, rev], "nobody took it: nothing is written");
	takes = true;
	await strays.look(); await strays.look();
	assert.equal(told.length, 1);
	assert.match(told[0]!, /^wA Wait W1 \(Do W1\) is still open for the boss, and name of main-1, which raised it, is gone\. .*boss_wait_ask/);
	// A raiser that comes back within the ten minutes starts the count again.
	live.delete("main-2"); await strays.look();
	now += STRAY_MS / 2; live.add("main-2"); await strays.look();
	live.delete("main-2"); now += STRAY_MS / 2; await strays.look();
	assert.equal(told.length, 1);
	updateMemory(slot, "wA", now, (m) => void (m.entries = m.entries.filter((e) => e.id === "W4")));
	strays.changed(); await strays.look();
	const before = reads;
	await strays.look();
	assert.equal(reads, before, "with no such card the sessions are not read");
});

test("R-F006: a card that lapsed is off his list already: its tower hears nothing of a raiser that is gone", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "psb-stray-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const slot = { dir, stateDir: dir } as Slot, told: string[] = [];
	let now = Date.parse("2026-12-25T04:00:00Z");
	updateMemory(slot, "wA", now, (m) => void m.entries.push(cardAt("W1", "main-1", now - 25 * 3600_000), { ...cardAt("W2", "main-1", now), due: new Date(now + STRAY_MS / 2).toISOString() }, cardAt("W3", "main-1", now)));
	const strays = createStrays({ slot, keys: () => ["wA"], live: async () => new Set(), head: (id) => id, tell: (_workspace, text) => (told.push(text), true) }, () => now);
	await strays.look();
	now += STRAY_MS;
	await strays.look();
	assert.deepEqual(told.map((text) => /^Wait (W\d)/.exec(text)![1]), ["W3"], "not the one a day old, nor the one past its deadline");
});

test("the sb server's own look tells a tower of a card whose raiser is gone", async (t) => {
	const world = new TowerWorld(), clock = (world.towerClock = fakeClock());
	t.after(() => world.close());
	world.setFlag(true);
	const s = await world.start({ now: clock.now, autoWatch: { tickMs: 10 } });
	await s.handle.ready;
	await callControl(s.handle.endpoint, world.record()!.secret, { cmd: "ensure-tower", workspace: "wA" });
	updateMemory(world.slot, "wA", clock.now(), (m) => void m.entries.push(cardAt("W1", "main-1", clock.now())));
	await until(() => (clock.advance(60_000), loadMemory(world.slot, "wA").memory.entries[0]?.strayTold), "the notice, taken and marked");
});

test("the look runs only where a person is: an unattended device tells no tower; an attended one tells each card's tower once, the head's too", async (t) => {
	for (const attended of [true, false]) {
		const dir = mkdtempSync(join(tmpdir(), "psb-stray-")), clock = fakeClock(), slot = { dir, stateDir: dir } as Slot, told: string[] = [];
		let looks = 0;
		updateMemory(slot, "wA", clock.now(), (m) => void m.entries.push(cardAt("W1", "main-1", clock.now())));
		updateMemory(slot, HEAD_KEY, clock.now(), (m) => void m.entries.push(cardAt("W2", "main-1", clock.now())));
		const towers = { waitWorkspaces: () => ({ keys: ["wA", HEAD_KEY], complete: true }), head: { status: () => ({ workspace: "wHead" }) }, runs: { notice: (workspace: string, text: string) => (/ is gone\./.test(text) && told.push(`${workspace} ${text.slice(0, 7)}`), true) } };
		const stop = startAutoWatch({ auto: createAutoMode({ dir, now: clock.now, log() {} }), slot, env: {}, now: clock.now, log() {}, run: async () => "{}", sessions: async () => [], towers: () => towers as never, stalls: () => [], attended: () => (looks++, attended), over: { tickMs: 5 } });
		t.after(() => (stop?.(), rmSync(dir, { recursive: true, force: true })));
		await until(() => (clock.advance(60_000), looks > 40), "forty looks");
		assert.deepEqual(told.sort(), attended ? ["wA Wait W1", "wHead Wait W2"] : []);
		stop?.();
	}
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createStrays, STRAY_MS } from "../src/server/straycards.ts";
import type { Slot } from "../src/server/record.ts";
import { type Entry, loadMemory, updateMemory } from "../src/server/towermemory.ts";

// An open card whose raiser is gone goes to its tower, once (docs/specs/2026-11-07-wait-cards.md, AC5).

test("a card's tower is told once when its raiser has been off the net ten minutes; not for a raiser that is back or rotated, nor for a notice nobody took", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "psb-stray-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const slot = { dir, stateDir: dir } as Slot, live = new Set(["main-1", "main-2"]), told: string[] = [];
	let now = Date.parse("2026-12-25T04:00:00Z"), takes = false, reads = 0;
	const card = (id: string, from: string | undefined) => ({ id, kind: "wait", text: "t", by: "run", via: "run", at: new Date(now).toISOString(), run: "r", for: "boss", state: "open", card: { type: "action", lang: "en", happened: "h", do: `Do ${id}`, ...(from ? { from: { id: from, name: `name of ${from}`, role: from.startsWith("link:") ? "device" : "main" } } : {}) } }) as Entry;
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

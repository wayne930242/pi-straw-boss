import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Slot } from "../src/server/record.ts";
import type { WaitDeps } from "../src/server/towerdirect.ts";
import { ensureDir, towerDir } from "../src/server/towerstore.ts";
import { type Unsent, UNSENT_KEEP_MS, unsentWaits } from "../src/server/waitunsent.ts";

// The queue of the waits that code could not send, alone (docs/specs/2026-11-24-capacity.md, box mains; second review of 0.188.2).

const WS = "wA", MAIN = { id: "m1", name: "api" };
function queue() {
	const state = mkdtempSync(join(process.env.SB_TEST_ROOT!, "waitunsent-")), slot: Slot = { stateDir: state, herdr: "/default.sock", primary: true, hash: "0".repeat(16), slot8: "00000000", dir: state };
	const w = { now: Date.parse("2026-12-25T02:00:00Z"), up: false, here: true as boolean, heir: "m1", open: 1 as number | undefined, went: new Set<string>(), sent: [] as string[], told: [] as string[], logs: [] as string[] };
	const q = unsentWaits({ slot, now: () => w.now, log: (event, facts) => void w.logs.push(`${event} ${JSON.stringify(facts)}`), heir: () => w.heir, open: () => w.open, went: (_ws, event) => w.went.has(event) });
	const deps = { read: async () => ({ sessions: w.here ? [{ id: w.heir, name: w.heir }] : [], ps: [] }), forward: async (_from: unknown, event: string) => (w.up ? (w.sent.push(event), { delivered: "L1" }) : { fallback: "the relay is down" }) } as unknown as WaitDeps;
	return { w, q, raise: (event: string) => q.keep(WS, { event, from: MAIN, short: "abcdef", text: "please merge", at: w.now }), look: () => q.retry(WS, deps, async (to, text) => void w.told.push(`${to}: ${text}`)), file: () => (ensureDir(towerDir(slot, WS)), join(towerDir(slot, WS), "waitunsent.json")) };
}

test("a wait the tower's run forwarded is never reported as unsent: not at its deadline, nor when its raiser has nothing open", async () => {
	for (const end of ["deadline", "nothing open"]) {
		const { w, q, raise, look } = queue();
		raise("e1");
		if (end === "deadline") w.now += UNSENT_KEEP_MS; else { w.open = 0; await look(); }
		w.went.add("e1");
		await look();
		assert.deepEqual([w.told, w.sent, q.has(WS, "e1")], [[], [], false], end);
	}
});

test("a raiser that is away at the deadline is told when it is back, and nothing goes after the day; after a second day only the log says so", async () => {
	const { w, q, raise, look } = queue();
	raise("e1");
	w.now += UNSENT_KEEP_MS;
	w.here = false; w.up = true;
	await look();
	assert.equal(q.has(WS, "e1"), true);
	w.here = true;
	await look(); await look();
	assert.deepEqual(w.sent, []);
	assert.deepEqual(w.told.map((t) => t.slice(0, 53)), ["m1: Your wait on abcdef could not be sent for a day, "]);
	raise("e2");
	w.now += 2 * UNSENT_KEEP_MS;
	w.here = false;
	await look();
	assert.equal(q.has(WS, "e2"), false);
	assert.equal(w.logs.filter((l) => l.startsWith("wait-unsent-expired")).length, 2);
	assert.equal(w.told.length, 1);
});

test("while the queue cannot be read, an answer is remembered and a withdrawal says that it failed", async () => {
	const { w, q, raise, look, file } = queue();
	raise("e1"); raise("e2");
	const rows = JSON.stringify([{ event: "e1", from: MAIN, short: "abcdef", text: "x", at: w.now }, { event: "e2", from: MAIN, short: "abcdef", text: "x", at: w.now }] satisfies Unsent[]);
	writeFileSync(file(), "{ broken");
	q.answered(WS, "e1");
	assert.throws(() => q.drop(WS, "m1", "abcdef"), /could not read the waits it keeps/);
	writeFileSync(file(), rows);
	w.up = true;
	await look();
	assert.deepEqual(w.sent, ["e2"]);
});

test("an event that ended is forgotten once the queue is written: the same one raised anew is kept", () => {
	const { q, raise } = queue();
	raise("e1");
	assert.equal(q.answered(WS, "e1"), true);
	raise("e1");
	assert.equal(q.has(WS, "e1"), true);
});

test("one empty look at each side of a handover ends nothing", async () => {
	const { w, q, raise, look } = queue();
	raise("e1");
	w.open = 0;
	await look();
	w.heir = "m2";
	await look();
	assert.equal(q.has(WS, "e1"), true);
	await look();
	assert.equal(q.has(WS, "e1"), false);
});

test("a full queue lets its oldest wait go, with a line in the log", () => {
	const { w, q, raise } = queue();
	for (let i = 0; i <= 64; i++) raise(`e${i}`);
	assert.deepEqual([q.has(WS, "e0"), q.has(WS, "e1"), q.has(WS, "e64")], [false, true, true]);
	assert.equal(w.logs.filter((l) => /wait-unsent-over .*"e0".*queue full/.test(l)).length, 1);
});

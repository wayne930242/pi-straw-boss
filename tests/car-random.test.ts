import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOf, halfLanded, live } from "./car-random.ts";

// Random days of a car's sender (car-random.ts), the same ones at each run. Days 40322 to 2272 failed on R4-F001 and R4-F002 (docs/specs/2026-12-23-car-settle.md, "Where the work is now"), days 31281 and 30769 on steps lost at a wrap and on
// a correction lost over two rotations. Day 26 failed before a slip that a start holds counted for its todo (car-orders F002). The days with a sender that is away failed on settle5-F001 (60283, 60019) and settle5-F002 (80913, 61117), and on
// settle6-F002 (710140, 800059, 820226). At 910126 and 910291 an heir was told not to rework its own item (offer-riding-F001).

for (const seed of [26, 40322, 40542, 20239, 2272, 31281, 30769]) test(`day ${seed}, which once failed`, async () => assert.deepEqual(await live(dayOf(seed)), []));
test("twenty-four more days", async () => { for (let seed = 1; seed <= 24; seed++) assert.deepEqual(await live(dayOf(seed)), [], `seed ${seed}`); });
for (const seed of [60283, 60019, 80913, 61117, 710140, 800059, 820226, 910126, 910291]) test(`day ${seed} with a sender that is away, which once failed`, async () => assert.deepEqual(await live(dayOf(seed, true)), []));
test("eight more days with a sender that is away", async () => { for (let seed = 1; seed <= 8; seed++) assert.deepEqual(await live(dayOf(seed, true)), [], `seed ${seed}`); });
test("a head is half landed only when another of its apps has landed", () => {
	const s = (app: string, end: "landed" | "returned" | undefined, at = 1, head = "a") => ({ head, app, branch: "fix", at, ...(end ? { end } : {}) });
	for (const [hist, want] of [[[s("web", "returned")], false], [[s("web", "returned"), s("api", undefined)], false], [[s("web", "returned"), s("api", "landed", 1, "b")], false], [[s("web", "returned"), s("api", "landed")], true], [[s("web", "returned"), s("api", "landed"), s("web", "landed", 2)], false]] as const) assert.equal(halfLanded(hist, "car:a"), want);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOf, live } from "./car-random.ts";

// Random days of a car's sender (car-random.ts), the same ones at each run. The first four failed on R4-F001 and R4-F002 (docs/specs/2026-12-23-car-settle.md, "Where the work is now"), the other two on steps lost at a wrap and on
// a correction lost over two rotations. The days with a sender that is away failed on settle5-F001 (60283, 60019) and settle5-F002 (80913, 61117), and on
// settle6-F002 (710140, 800059, 820226).

for (const seed of [40322, 40542, 20239, 2272, 31281, 30769]) test(`day ${seed}, which once failed`, async () => assert.deepEqual(await live(dayOf(seed)), []));
test("twenty-four more days", async () => { for (let seed = 1; seed <= 24; seed++) assert.deepEqual(await live(dayOf(seed)), [], `seed ${seed}`); });
for (const seed of [60283, 60019, 80913, 61117, 710140, 800059, 820226]) test(`day ${seed} with a sender that is away, which once failed`, async () => assert.deepEqual(await live(dayOf(seed, true)), []));
test("eight more days with a sender that is away", async () => { for (let seed = 1; seed <= 8; seed++) assert.deepEqual(await live(dayOf(seed, true)), [], `seed ${seed}`); });

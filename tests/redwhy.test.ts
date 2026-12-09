import assert from "node:assert/strict";
import { test } from "node:test";
import { MEMORY_METRIC, redClears, redText, redWhy } from "../src/redwhy.ts";

// Why a device is red, in words (boss 2026-12-09): on 12-09 the Mac stayed red 54 minutes on swap growth alone while load read 6.7 on 14 cores, and the refusal led with the load, so the gate looked broken.
// A reading at or over its clear figure (capacity.ts `PRESSURE.redOut`) holds red and is named first, with its red and clear figures; the others follow as clear; memory available says which figure it is.

const GIB = 2 ** 30;

test("the 12-09 red: swap growth alone holds it, load and memory are under their clear figures", () => {
	const why = redWhy({ load1: 6.7, cores: 14, memPct: 19.2, swapGrowPct: 6.3 }, 48 * GIB);
	assert.deepEqual(why.holding, ["swap grew 6.3 % of RAM (3 GB) in 10 min (red ≥ 5, clears < 2.5)"]);
	assert.deepEqual(why.clear, ["memory available 19.2 %", "load 6.7 on 14 cores (0.48 per core)"]);
	assert.deepEqual(why.short, ["swap +6.3 % RAM/10 min"]);
	assert.equal(redText({ load1: 6.7, cores: 14, memPct: 19.2, swapGrowPct: 6.3 }, 48 * GIB),
		`Holding it red: swap grew 6.3 % of RAM (3 GB) in 10 min (red ≥ 5, clears < 2.5). ${redClears()} Under their clear figures: memory available 19.2 %; load 6.7 on 14 cores (0.48 per core). ${MEMORY_METRIC}`);
	assert.equal(redClears(), "Red leaves to amber once every reading stays under its clear figure for 10 min.");
	assert.match(MEMORY_METRIC, /process\.availableMemory\(\).*memory_pressure/);
});

test("each signal holds red from its clear figure, not its red figure, and in memory-first order", () => {
	const why = redWhy({ load1: 24.5, cores: 14, memPct: 12.9, swapGrowPct: 2.5, psiFull60: 2 });
	assert.deepEqual(why.holding, [
		"swap grew 2.5 % of RAM in 10 min (red ≥ 5, clears < 2.5)",
		"memory PSI full avg60 2 (red ≥ 5, clears < 2)",
		"memory available 12.9 % (red < 10, clears ≥ 13)",
		"load 24.5 on 14 cores (1.75 per core; red ≥ 2, clears < 1.75)",
	]);
	assert.deepEqual(why.short, ["swap +2.5 % RAM/10 min", "PSI full 2", "memory 12.9 % available", "load 1.75/core"]);
	assert.deepEqual(redWhy({ load1: 24.4, cores: 14, memPct: 13, swapGrowPct: 2.49, psiFull60: 1.99 }).holding, [], "every reading just under its clear figure holds nothing");
});

test("Windows: the busy share stands for the CPU, and its load of 0 is not named", () => {
	const why = redWhy({ load1: 0, cores: 8, busyPct: 98 });
	assert.deepEqual(why.holding, ["CPU busy 98 % (red ≥ 97, clears < 90)"]);
	assert.deepEqual(why.short, ["CPU 98 %"]);
	assert.deepEqual(redWhy({ load1: 0, cores: 8, busyPct: 50 }).clear, ["CPU busy 50 %"]);
});

test("no reading holds it: the text says so, and unknown readings are left out", () => {
	assert.equal(redText({}), `No reading holds it red now. ${redClears()}`);
	assert.deepEqual(redWhy({ load1: Number.NaN, cores: 14 }), { holding: [], clear: [], short: [] });
});

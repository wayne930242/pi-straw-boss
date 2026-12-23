import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { trainHits } from "../src/owner/trains.ts";
import { readLedger } from "../src/server/towerstore.ts";
import type { Slot } from "../src/server/record.ts";
import { runningTrains } from "../src/server/restartguard.ts";
import { endedSlip, trainyardSeam } from "../src/server/trainyard.ts";
import { waitResolver } from "../src/server/waitresolve.ts";
import { factsOf, readTrainboards } from "../src/train/board.ts";
import { departedApp } from "../src/train/departure.ts";
import { fileCalls } from "./fs-calls.ts";
import { ago, archiver, cleanStates, MIN, newState, NOW, plantCar, plantTrain, sha, step } from "./train-archive-rig.ts";

// The point of the archive (docs/specs/2026-12-23-train-archive.md): once a train has left, no periodic or per-request job touches a file of it.

afterEach(cleanStates);
const code = (n: number) => `2026-11-${String(1 + Math.floor(n / 26)).padStart(2, "0")}-${String.fromCharCode(97 + (n % 26))}`;

test("no periodic or per-request job touches a finished train, and what each costs does not grow with how many there are", async () => {
	const costs: Record<string, number>[] = [];
	for (const ended of [5, 40]) {
		const dir = newState(), slot: Slot = { stateDir: dir, dir, herdr: "", primary: true, hash: "0".repeat(16), slot8: "00000000" };
		for (let i = 0; i < ended; i++) (plantTrain(dir, code(i), [sha(i + 1)], { updated: ago((90 - i) * MIN) }), plantCar(dir, sha(i + 1), { end: "landed", train: code(i) }));
		plantTrain(dir, "2026-11-20-z", [sha(80)], { steps: [step(1, "merge", "in_progress")] });
		plantCar(dir, sha(80), { train: "2026-11-20-z" });
		const w = archiver(dir), seam = trainyardSeam({ stateDir: dir, env: {}, now: () => NOW, alive: () => true, load: () => ({ now: 1, cores: 8 }) }), page = () => seam.yards({ trains: [], mains: new Set(), integrators: new Set() });
		assert.equal(await w.look(), ended);
		page(); // the first reading of a server opens the trains the page lists, once
		const jobs: Record<string, () => unknown> = {
			page, look: () => w.look(), restart: () => runningTrains(dir, { now: () => NOW, alive: () => true }),
			gate: () => readTrainboards(dir, { project: "acme", max: 4096 }).trains.map((b) => factsOf(b, { now: NOW, alive: () => true, opened: departedApp(dir) })),
			wait: () => waitResolver(dir, [], [], [])(`train:${code(1)}`), slip: () => endedSlip(dir, undefined, "s-coord", { app: "web", head: sha(2) }),
			owner: () => trainHits({ stateDir: dir, now: NOW }, "T-2", 64, () => {}), ledger: () => readLedger(slot, "w1", NOW),
		};
		const cost: Record<string, number> = {};
		for (const [name, job] of Object.entries(jobs)) {
			const { calls } = await fileCalls(job), touched = calls.filter((c) => Array.from({ length: ended }, (_, i) => code(i)).some((x) => c.includes(`${x}.json`) || c.includes(join("acme", x))));
			// A wait for one named train looks at its own live folder, by its key.
			assert.deepEqual(name === "wait" ? touched.filter((c) => !c.includes(join("trainboard", "acme", code(1)))) : touched, [], name);
			cost[name] = calls.length;
		}
		costs.push(cost);
	}
	assert.deepEqual(costs[0], costs[1]);
	assert.ok(costs[0]!.page! > 0 && costs[0]!.gate! > 0, "the calls are counted");
});

test("the new archive file takes its name off the main thread: that rename can wait for the disk for hundreds of milliseconds", async () => {
	const dir = newState();
	plantTrain(dir, code(1), [sha(1)]);
	plantCar(dir, sha(1), { end: "landed", train: code(1) });
	const w = archiver(dir), { value, calls } = await fileCalls(() => w.look());
	assert.equal(value, 1);
	assert.deepEqual(calls.filter((c) => /^rename/.test(c) && c.includes(`${code(1)}.json.`)).map((c) => c.split(" ")[0]), ["rename"]);
});

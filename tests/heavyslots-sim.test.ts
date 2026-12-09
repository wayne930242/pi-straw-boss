import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Pressure } from "../src/capacity.ts";
import { type Held, type HeavyLog, openTable, STALE_MS, WAKE_MAX_MS, WAKE_MS } from "../src/heavyslots.ts";
import { fakeClock } from "./fake-clock.ts";

const caps = { green: 4, amber: 2, red: 1 }, levels = Object.keys(caps) as Pressure[];
const first = Number(process.env.HEAVYSLOTS_SIM_FIRST ?? 1), runs = Number(process.env.HEAVYSLOTS_SIM_RUNS ?? 16);
type Model = "stops" | "mac";

// Every requester opens a separate table on the same files. Probes leave the queue after one look, so ties between random ticket IDs cannot change a replay.
function run(seed: number, model: Model) {
	let state = seed >>> 0;
	const int = (low: number, high: number) => low + Math.floor(((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32) * (high - low + 1));
	const wall = fakeClock(Date.UTC(2026, 11, 9)), mono = fakeClock(0), dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "slots-sim-"));
	const advance = (ms: number, sleep = false) => { wall.advance(ms); if (!sleep || model === "mac") mono.advance(ms); };
	const trace: string[] = [], held: Held[] = [], dead = new Set<number>();
	let rowAt = wall.now(), level: Pressure = "green", writer = true, pid = 100;
	const row = (next: Pressure) => { rowAt = wall.now(); level = next; };
	const locks = () => readdirSync(dir).filter(n => /^\d+\.lock$/.test(n)).sort().map(n => JSON.parse(readFileSync(join(dir, n), "utf8")).id as string);
	const releases = new Map<string, { awakeMs: number; heldMs: number }>();
	const log: HeavyLog = (event, f) => { if (event === "heavy-released") releases.set(String(f.id), { awakeMs: Number(f.awakeMs), heldMs: Number(f.heldMs) }); };
	const ticket = () => openTable({ dir, now: wall.now, mono: mono.now, writer: () => writer, alive: p => !dead.has(p), log,
		slots: maxAge => wall.now() - rowAt <= maxAge ? { total: 4, inForce: caps[level], level, rowAt } : { total: 4, inForce: 4, level: "green" },
	}).ticket({ pid: ++pid, name: `p${pid}`, session: `s${pid}`, label: "sim", head: "npm test", class: "test", tier: "normal" });
	const starts = new Map<string, number>();
	const probe = (protectedWake = false) => {
		const before = protectedWake ? locks() : [], t = ticket();
		try {
			const h = t.try().held;
			if (h) { held.push(h); starts.set(h.id, wall.now()); }
			if (protectedWake) {
				assert.equal(h?.k, undefined, "P1: a fresh process took a slot during the shared wake");
				assert.deepEqual(locks(), before, "P1: a wake look removed or replaced a holder's lock");
			}
			if (h) {
				assert.ok(h.level);
				assert.ok(locks().length <= caps[h.level], `P2: take over the ${h.level} cap`);
			}
			return h;
		} finally { t.leave(); }
	};
	const release = (h: Held) => {
		h.release();
		const duration = releases.get(h.id), span = wall.now() - starts.get(h.id)!;
		assert.ok(duration, "release event missing");
		assert.ok(duration.awakeMs >= 0 && duration.awakeMs <= duration.heldMs, `P3: awakeMs=${duration.awakeMs}, heldMs=${duration.heldMs}`);
		assert.equal(duration.heldMs, Math.max(span, duration.awakeMs), `P3: wall elapsed=${span}`);
	};
	try {
		const beating = probe()!, silent = probe()!;
		if (int(0, 65535) % 2) dead.add(pid); // otherwise just its heartbeat stopped, with its PID still alive
		writer = !!int(0, 1);
		// The lid closes. The last wake is followed by sustained use. Only one holder's timer fires during each dark wake.
		const darkWakes = int(1, 4);
		for (let i = 0; i <= darkWakes; i++) {
			const sleep = i === darkWakes ? int(STALE_MS + 1, 6 * 3600_000) : 3600_000 - 20_000;
			advance(sleep, true); beating.beat();
			trace.push(`sleep ${sleep}, beat, fresh probe`);
			assert.ok(Math.abs(statSync(join(dir, "wake")).mtimeMs - wall.now()) < 1, "late beat must publish the shared mark");
			probe(true);
			if (i !== darkWakes) { advance(20_000); probe(true); }
		}
		const mark = wall.now(), writesRow = writer && !!int(0, 1);
		const end = !writer ? WAKE_MS : writesRow ? int(WAKE_MS + 1, WAKE_MAX_MS - 1) : WAKE_MAX_MS;
		// Small clock corrections around the shared mark. A pending fresh claim must not reap even a dead PID here.
		const back = int(1, 10_000);
		wall.advance(-back); probe(true); wall.advance(back);
		while (wall.now() < mark + end - 1) {
			advance(Math.min(int(12_000, 45_000), mark + end - 1 - wall.now()));
			beating.beat(); probe(true);
		}
		advance(1); if (writesRow) row(levels[int(0, 2)]!);
		trace.push(`wake ends at +${end}, writer=${writer}, new row=${writesRow}`);
		probe();
		assert.ok(!locks().includes(silent.id), "P4: the long-silent holder survived the first eligible awake look");
		for (const h of held) release(h);

		// Awake with no sleeper: a live PID stops beating. At its eviction deadline the same slot number may already hold a different ID.
		row("green"); const stopped = probe()!;
		advance(STALE_MS + 1); row("red"); probe();
		assert.ok(!locks().includes(stopped.id), "P4: no eviction after three awake minutes without a beat");
		for (const h of held.filter(h => !releases.has(h.id))) release(h);

		// Saturate changing levels. A downgrade need not take any holder back: P2 applies only when a claim succeeded.
		const startLevel = int(0, 2);
		for (let i = 0; i < 3; i++) {
			row(levels[(startLevel + i) % 3]!);
			for (let j = 0; j < caps.green + 1; j++) probe();
		}
		const active = held.filter(h => !releases.has(h.id));
		const tick = int(15_000, 45_000), step = int(1, tick - 1) * (int(0, 1) ? -1 : 1);
		advance(tick); for (const h of active) h.beat();
		wall.advance(step); trace.push(`held for ${tick}, heartbeat, wall step ${step}, release`);
		for (const h of active) release(h);
	} catch (cause) {
		throw new Error(`${model} seed=${seed}: ${trace.join("; ")}\n${String(cause)}`, { cause });
	} finally {
		for (const h of held) h.release(); // cancel heartbeat timers, even on a failed assertion
		rmSync(dir, { recursive: true, force: true });
	}
}

for (const model of ["stops", "mac"] as const) test(`shared heavy slots: ${model}, seeds ${first}..${first + runs - 1}`, () => {
	assert.ok(Number.isSafeInteger(first) && Number.isSafeInteger(runs) && runs > 0);
	for (let seed = first; seed < first + runs; seed++) run(seed, model);
});

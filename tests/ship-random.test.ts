import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
import { foldAll, type State } from "../src/ship/fold.ts";
import { onlyRelease } from "../src/ship/git.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld } from "./ship-world.ts";

// The invariants (docs/specs/2027-01-01-ship-registry.md, "Invariants"), over random calls, results, pushes by others and crashes. Each seed is one repository; a failure names its seed and its steps.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
/** Mulberry32: the same seed gives the same run. */
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const OFTEN: readonly Play[] = Array.from({ length: 9 }, () => ({ code: 0 }));
/** What the runs came by, over all seeds: a run that reaches nothing proves nothing (the last test here). */
const reached = new Map<string, number>(), met = (what: string) => void reached.set(what, (reached.get(what) ?? 0) + 1);

const STEPS = 30, SEEDS = Number(process.env.SB_SHIP_SEEDS ?? 8);
for (let seed = 1; seed <= SEEDS; seed++) test(`the invariants hold over a random run (seed ${seed})`, async () => {
	const next = random(seed), one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!, steps: string[] = [];
	const merge = seed % 3 === 0 ? 'git push -q origin "$SHIP_COMMIT:refs/heads/main"' : undefined, gate = ["check", "test"];
	/** A red is often followed by another: the base is red too, or the second run is. */
	let red = false, forced: ((command: string) => Play) | undefined;
	const play = (command: string): Play => { const how: Play = forced ? forced(command) : command === merge ? one(["real", "real", "held", { code: 75 }]) : red && next() < 0.4 ? { code: 1 } : one([...OFTEN, "held", "held", "held", "held", "lost", { code: 1 }, { code: 1 }, { code: 75 }]); red = typeof how === "object" && how.code === 1; return how; };
	w = new ShipWorld({ ship: { gate, ...(merge ? { merge } : {}) }, remote: seed % 4 !== 0, play });
	const world = w, tips = [world.tip()], branches = new Map<string, string>();
	await world.on();
	let files = 0;
	const calls: [string, () => Promise<unknown>][] = [
		["ship", async () => { const name = `fix/${branches.size}`, r = await world.entry(name, { [`f${files++}.txt`]: "x\n" }, next() < 0.2 ? { urgent: "now" } : {}); branches.set(name, r.dir); }],
		["ship", async () => { const name = `fix/${branches.size}`, r = await world.entry(name, { [`f${files++}.txt`]: "x\n" }); branches.set(name, r.dir); }],
		["newer head", async () => { const dir = one([...branches.values()]); if (!dir) return; if (world.remote) git(dir, "fetch", "-q", "origin"); try { git(dir, "merge", "-q", world.remote ? "origin/main" : "main"); } catch { return; } commit(dir, { [`f${files++}.txt`]: "y\n" }); await world.review(dir, one([{}, {}, {}, { ok: false }, { findings: [{ level: "P1", text: "wrong" }] }])); await world.call({ cwd: dir }); }],
		["the same call", async () => { const dir = one([...branches.values()]); if (!dir) return; await world.call({ cwd: dir }); const n = world.events.filter((e) => e.ev === "ready").length; await world.call({ cwd: dir }); assert.ok(world.events.filter((e) => e.ev === "ready").length <= n + 1); }],
		["second thoughts", async () => { const e = one(Object.values(world.state.entries).filter((x) => x.state === "ready")); if (!e) return; await world.review(branches.get(e.branch)!, { head: e.head, ok: false, child: "rev2" }); met("a review that turned bad"); }],
		["withdraw", () => world.call({ do: "withdraw" })],
		["push", async () => void world.push({ [`f${files++}.txt`]: "direct\n" })],
		["release", async () => void world.push({ "CHANGELOG.md": `# Changes\n\n${files++}\n` })],
		["push under a gate", async () => { if (!await gated()) return; world.push({ [`f${files++}.txt`]: "direct\n" }); free({ code: 0 }); }],
		...[1, 2].map((): [string, () => Promise<void>] => ["release under a gate", async () => { if (!await gated()) return; world.push({ "CHANGELOG.md": `# Changes\n\n${files++}\n` }); free({ code: 0 }); }]),
		["urgent under a gate", async () => { if (!await gated()) return; const name = `fix/${branches.size}`; branches.set(name, (await world.entry(name, { [`f${files++}.txt`]: "x\n" }, { urgent: "now" })).dir); }],
		["pause", async () => void (next() < 0.5 && await world.call({ do: "hold", role: "boss", on: "lane", until: "1h" }))],
		...Array.from({ length: 4 }, (): [string, () => Promise<void>] => ["let run", async () => free(one([{ code: 0 }, { code: 0 }, { code: 0 }, { code: 0 }, { code: 1 }, "lost"]))]),
		["time", async () => void (world.now += one([MIN, 16 * MIN, 3 * HOUR]))],
		["restart", async () => world.restart()],
		["kill", async () => { let left = Math.floor(next() * 8); world.killAt = () => { if (left-- !== 0) return false; met(world.state.join ? "killed in a join" : "killed"); return true; }; }],
	];
	/** A join whose last gate step runs, a new one if need be. False where the lane stands or its server is dead. */
	const gated = async (): Promise<boolean> => {
		if (!world.state.join || !world.running.length) { forced = (c) => (c === "test" ? "held" : c === merge ? "real" : { code: 0 }); await calls[0]![1](); await world.settle(); forced = undefined; }
		return world.state.join !== undefined && world.running.length > 0;
	};
	const free = (play: Exclude<Play, "held">) => { for (const command of world.running) world.release(command, command === merge ? "real" : play); };
	/** A `merge` runs, and the guard step of another entry breaks off twice: after the random steps, so that those stay as they are. */
	const lostUnderMerge = async (): Promise<void> => {
		world.killAt = undefined;
		world.restart();
		await world.call({ do: "go", role: "boss" });
		if (!await gated()) return;
		steps.push("a guard lost twice under a merge");
		forced = (c) => (c === merge ? "held" : { code: 0 });
		free({ code: 0 });
		await world.settle();
		forced = (c) => (c === "check" ? "lost" : "held");
		if (world.running.includes(merge!)) {
			await calls[0]![1]();
			await world.settle();
			if (world.running.includes(merge!) && world.kinds().endsWith("run:guard end:lost run:guard end:lost")) met("a guard lost twice under a merge");
		}
		forced = undefined;
	};
	for (let i = 0; i < STEPS; i++) {
		const [name, act] = one(calls);
		steps.push(name);
		await act();
		await world.settle();
		if (next() < 0.5 && steps.includes("kill") && world.killAt === undefined) { world.restart(); await world.settle(); }
		if (next() < 0.5 && world.state.holds.lane) { steps.push("go"); await world.call({ do: "go", role: one(["lead", "boss"]) }); await world.settle(); }
		await check(world, tips, `seed ${seed}: ${steps.join(", ")}`);
	}
	if (merge) await lostUnderMerge();
	// Whatever happened, once commands pass and time goes on every accepted entry reaches an end, or stands under a stop somebody was told of.
	world.killAt = undefined;
	world.play = (command) => (command === merge ? "real" : { code: 0 });
	world.restart();
	for (let i = 0; i < 6; i++) { free({ code: 0 }); await world.later(20 * MIN); }
	await check(world, tips, `seed ${seed}, at the end: ${steps.join(", ")}`);
	const s = world.state, stopped = s.holds.lane;
	for (const kind of world.kinds().split(" ")) met(kind);
	for (const e of world.events) if (e.ev === "round" && e.moved) met("joined again on a moved base");
	for (const v of s.versions) { const r = world.events.findLast((e) => e.ev === "round" && e.join === v.join) as Extract<ShipEvent, { ev: "round" }>; if (v.commit !== r.head) met("merged over a release"); }
	if (stopped) assert.ok(s.told[stopped.n], `seed ${seed}: somebody was told why it stands`);
	else assert.deepEqual(Object.values(s.entries).filter((e) => e.state === "ready").map((e) => e.id), [], `seed ${seed}: ${world.kinds()}`);
});

async function check(world: ShipWorld, tips: string[], where: string): Promise<void> {
	const events = world.events;
	let open: string | undefined;
	for (const e of events) {
		if (e.ev === "join") { assert.equal(open, undefined, `1: two joins at once, ${where}`); assert.equal(new Set(e.entries).size, e.entries.length); open = e.join; }
		if ((e.ev === "left" || e.ev === "merged") && e.join === open) open = undefined;
		if (e.ev === "merged") { await read(world, e, events, where); assert.ok(!e.unchecked, `4: nobody merges by hand here, so ${e.version} is a tree sb moved the base to untested, ${where}`); passed(e, events, where); }
	}
	const s = world.state, ready = Object.values(s.entries).filter((e) => e.state === "ready" && !s.join?.entries.includes(e.id)).map((e) => e.branch);
	assert.equal(new Set(ready).size, ready.length, `3: a branch waits once, ${where}`);
	const tip = world.tip(), base = world.remote ? world.origin : world.root; // the main checkout has not fetched what others pushed since
	if (tip !== tips.at(-1)) { git(base, "merge-base", "--is-ancestor", tips.at(-1)!, tip); tips.push(tip); } // 5: it throws where the base went back
	for (const v of s.versions) {
		git(base, "merge-base", "--is-ancestor", v.commit, tip);
		assert.equal(git(base, "rev-parse", `${v.commit}^{tree}`), v.tree);
		const round = events.findLast((e) => e.ev === "round" && e.join === v.join) as Extract<ShipEvent, { ev: "round" }>;
		assert.ok(round.tree === v.tree || await onlyRelease(world.root, round.tree, v.tree), `4: what was merged is what passed, ${where}`);
	}
	for (const e of events) if (e.ev === "end" && e.result === "stopped") assert.notEqual(events.find((r) => r.ev === "run" && r.run === e.run && r.kind === "merge")?.ev, "run", `a merge that runs is watched, never ended, ${where}`);
	const cut = Math.floor(events.length / 2), kept = JSON.parse(JSON.stringify(foldAll(events.slice(0, cut)))) as State;
	assert.deepEqual(foldAll(events, kept), foldAll(events), `9: folded again from a cut, ${where}`);
	assert.deepEqual(world.log.filter((l) => /ship-part-failed|ship-unread|ship-request-failed/.test(l) && !/killed|is leaving/.test(l)), [], where);
}
/** 4 and 6: every gate step ended well on the very head of the last round, by a process of sb's, and the entry has a good review of its own head. */
function passed(m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[], where: string): void {
	const before = events.filter((e) => e.n < m.n), join = before.findLast((e) => e.ev === "join" && e.join === m.join) as Extract<ShipEvent, { ev: "join" }>, round = before.findLast((e) => e.ev === "round" && e.join === m.join) as Extract<ShipEvent, { ev: "round" }>;
	for (const step of join.settings.gate) {
		const run = before.findLast((e) => e.ev === "run" && e.of === m.join && e.head === round.head && e.step === step && !e.on) as Extract<ShipEvent, { ev: "run" }> | undefined;
		assert.ok(run && before.some((e) => e.ev === "end" && e.run === run.run && e.result === "ok"), `4: ${step} did not pass on ${m.version}, ${where}`);
	}
	for (const id of m.entries) {
		const entry = before.find((e) => e.ev === "ready" && e.entry === id) as Extract<ShipEvent, { ev: "ready" }>;
		const read = before.findLast((e) => e.ev === "verdict" && e.head === entry.head && e.n < round.n) as Extract<ShipEvent, { ev: "verdict" }> | undefined;
		assert.ok(read?.ok && !read.findings.some((f) => f.level < "P2"), `4: ${id} was not reviewed, ${where}`);
	}
}

/** 4, its other half: what was joined was read as it stands on its base, so the head of a lone entry holds that base, release files aside. */
async function read(world: ShipWorld, m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[], where: string): Promise<void> {
	const round = events.findLast((e) => e.ev === "round" && e.join === m.join) as Extract<ShipEvent, { ev: "round" }>, heads = m.entries.map((id) => (events.find((e) => e.ev === "ready" && e.entry === id) as Extract<ShipEvent, { ev: "ready" }>).head);
	assert.equal(heads.length, 1, `one entry at a time, ${where}`);
	const from = git(world.root, "merge-base", heads[0]!, round.base);
	assert.ok(from === round.base || await onlyRelease(world.root, from, round.base), `4: ${m.version} joined a head with a base nobody read it on, ${where}`);
}

test("the random runs came by what they are for", () => {
	const often: Record<string, number> = { merged: 12, "back:red": 1, "back:guard": 1, "end:lost": 3, "end:notnow": 3, "killed in a join": 2, "joined again on a moved base": 1, "merged over a release": 1, "left:urgent": 1, "hold:base-red": 1, "back:behind": 2, "back:read": 1, "a guard lost twice under a merge": 1 };
	assert.deepEqual(Object.entries(often).filter(([what, n]) => (reached.get(what) ?? 0) < n).map(([what]) => what), [], [...reached].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", "));
});

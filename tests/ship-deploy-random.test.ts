import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { questions } from "../src/ship/allow.ts";
import type { ShipEvent } from "../src/ship/events.ts";
import { EMPTY, fold, foldAll, type State } from "../src/ship/fold.ts";
import { covers, rank } from "../src/ship/targets.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld } from "./ship-world.ts";

// The invariants of the targets (docs/specs/2027-01-01-ship-registry.md, "Invariants" 1, 4, 7 to 10), over random deploys, reads, crashes, hands, resets of the base and changed commands. Each seed is one repository; a failure names its seed and its steps.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const reached = new Map<string, number>(), met = (what: string) => void reached.set(what, (reached.get(what) ?? 0) + 1);
const KEYS = ["one", "two", "cust"], isDeploy = (c: string) => c.startsWith("deploy"), settings = (two: string) => JSON.stringify({ gate: ["true"], targets: { one: { deploy: "deploy $SHIP_TARGET", read: "read $SHIP_TARGET" }, two: { deploy: two, read: "read $SHIP_TARGET", after: "one" }, cust: { deploy: "deploy $SHIP_TARGET", read: "read $SHIP_TARGET", ask: true } } });

const STEPS = 20, SEEDS = Number(process.env.SB_SHIP_SEEDS ?? 8);
for (let seed = 1; seed <= SEEDS; seed++) test(`the targets' invariants hold over a random run (seed ${seed})`, async () => {
	const next = random(seed * 7919), one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!, steps: string[] = [];
	let calm = false, files = 0, words = 0, bad = "";
	const tried = new Set<string>();
	const file = (key: string) => join(world.dir, key), there = (key: string) => { try { return readFileSync(file(key), "utf8").trim(); } catch { return ""; } };
	/** What a command does to its target, and how it ends: the two need not agree. */
	const act = (command: string, to: string, calmly = calm): Exclude<Play, "held" | "real"> => {
		const key = KEYS.find((k) => command.includes(k))!;
		if (!isDeploy(command)) return !there(key) ? { code: 1, out: "nothing there\n" } : calmly ? { code: 0, out: `${there(key)}\n` } : one<Exclude<Play, "held" | "real">>([...Array.from({ length: 24 }, (_, i) => ({ code: 0, out: `${there(key).slice(0, i % 3 ? 40 : 9)}\n` })), // a third of them as a short id
			 { code: 1, out: "down\n" }, { code: 0, out: "2027-01-04\n" }, { code: 75 }, "lost"]);
		if (!calmly && bad === "next" && !tried.has(to)) bad = to; // the next version that goes anywhere is the bad one
		tried.add(to);
		const how = calmly ? "good" : to === bad ? one(["red", "silent", "half"]) : one([...Array.from({ length: 9 }, () => "good"), "red", "half", "silent", "closed", "lost", "lost after"]);
		if (["good", "half", "lost after"].includes(how)) writeFileSync(file(key), `${to}\n`);
		return how === "good" || how === "silent" ? { code: 0 } : how === "closed" ? { code: 75, out: "closed\n" } : how.startsWith("lost") ? "lost" : { code: 1, out: "error\n" };
	};
	const play = (command: string): Play => (command === "true" ? { code: 0 } : !calm && isDeploy(command) && next() < 0.3 ? "held" : act(command, world.ran.at(-1)!.env.SHIP_COMMIT!));
	const world = (w = new ShipWorld({ ship: settings("deploy $SHIP_TARGET"), play, tabs: { run: () => new Promise(() => {}), sleep: async () => {} } }));
	await world.on();
	const ship = async (over: object = {}) => void (await world.entry(`fix/${files}`, { [`f${files++}.txt`]: "x\n" }, over as Record<string, unknown>));
	const free = () => { for (const command of world.running) world.release(command, act(command, world.ran.findLast((r) => r.command === command)!.env.SHIP_COMMIT!)); };
	const known = () => world.state.versions.map((v) => v.commit);
	const word = async () => { const r = Object.values(world.state.runs).find((x) => x.kind === "deployer" && !x.end), v = r && world.state.versions.find((x) => x.commit === r.head); if (!r || !v) return; const verb = one(["again", "blame", "hold"]); met(verb); await world.call({ role: "tab", session: `ship-deployer-${r.run}`, do: verb, entry: `#${v.places[0]!.place}`, why: "broken" }); };
	const calls: [string, () => Promise<unknown>][] = [
		["ship", ship], ["ship", ship], ["ship", ship],
		["ship alone", () => ship({ alone: true, undo: "by hand" })],
		["a bad one", async () => { bad = "next"; await ship(); }],
		["a bad one that stays", async () => { bad = "next"; await ship({ alone: true, undo: "by hand" }); await world.settle(); await world.later(20_000); free(); await world.settle(); await word(); }], // nothing takes it back, so it answers on
		["let run", async () => free()], ["let run", async () => free()],
		["time", async () => void (world.now += one([20_000, MIN, 11 * MIN, 16 * MIN, 3 * HOUR]))], ["time", async () => { for (let i = 0; i < 32; i++) await world.later(20_000); }],
		["by hand", async () => { const all = known(); if (all.length) (writeFileSync(file(one(["one", "two"])), `${one(all)}\n`), met("by hand")); }],
		["a hotfix", async () => { const all = known(); if (!all.length) return; git(world.root, "checkout", "-q", "--detach", one(all)); writeFileSync(file("one"), `${commit(world.root, { "hot.txt": `${files++}\n` }, "hotfix")}\n`); git(world.root, "checkout", "-q", "main"); met("a hotfix"); }],
		["an odd one", async () => {
			const all = known(), what = one(["what git does not know", "a reset"]);
			if (what === "a reset" && all.length) { git(world.origin, "update-ref", "refs/heads/main", one(all)); git(world.root, "fetch", "-q"); } else writeFileSync(file(one(["one", "two"])), `${one(["abcdef1", "2.0.0-other", "c".repeat(40)])}\n`);
			met(what);
		}],
		["another command", async () => void world.push({ ".straw-boss/ship.json": settings(`deploy $SHIP_TARGET ${++words}`) })],
		["yes", async () => { const q = one(questions(world.state)); if (q) (await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: `yes-${files}-${steps.length}-aaaaaaaa`, id: q.id }, "gui"), met("yes")); }],
		["yes", async () => { const q = one(questions(world.state)); if (q) (await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: `yes-${files}-${steps.length}-aaaaaaaa`, id: q.id }, "gui"), met("yes")); }],
		["pause", async () => {
			const plain = next() < 0.5, on = one(["one", "two"]);
			await world.call({ do: "hold", role: "boss", on, ...(plain ? { until: "1h" } : {}) });
			if (!plain) { writeFileSync(file(on), "1.4.1-hotfix\n"); await ship(); await world.settle(); await world.call({ do: "go", role: "boss", on }); met("words in his pause"); } // sb read them and told nobody: to end the pause is no go for them
		}],
		...Array.from({ length: 3 }, (): [string, () => Promise<unknown>] => ["go", async () => { const role = one(["lead", "boss", "boss"]); for (const on of ["one", "two"]) await world.call({ do: "go", role, on }); }]),
		["a word", word], ["a word", word],
		["restart", async () => world.restart()],
		["kill in a deploy", async () => { let left = Math.floor(next() * 5); world.killAt = () => { if (!Object.values(world.state.targets ?? {}).some((p) => p.tries) || left-- > 0) return false; met("killed in a deploy"); return true; }; await ship(); }],
		["kill", async () => { let left = Math.floor(next() * 8); world.killAt = (e) => { if (left-- > 0) return false; met(Object.values(world.state.targets ?? {}).some((p) => p.tries) ? "killed in a deploy" : "killed"); return e !== undefined; }; }],
	];
	for (let i = 0; i < STEPS; i++) {
		const [name, job] = one(calls);
		steps.push(name);
		await job();
		await world.settle();
		await world.later(20_000); // a read that failed once is made again
		if (next() < 0.5 && steps.some((x) => x.startsWith("kill")) && world.killAt === undefined) { world.restart(); await world.settle(); }
		check(world, `seed ${seed}: ${steps.join(", ")}`);
	}
	// Once commands work and time goes on, each target has the newest version, or stands where somebody knows why: a stop that was told, a question to him, or a failure after which nothing was merged.
	world.killAt = undefined;
	calm = true;
	world.restart();
	for (let i = 0; i < 8; i++) { free(); await world.later(16 * MIN); }
	check(world, `seed ${seed}, at the end: ${steps.join(", ")}`);
	const s = world.state, newest = s.versions.at(-1);
	for (const e of world.events) { if (e.ev === "run" || e.ev === "failed" || e.ev === "running") met(e.ev === "run" ? e.kind : e.ev); if (e.ev === "hold") met(`hold:${e.why.is}`); if (e.ev === "failed" && e.undone) met("undone"); if (e.ev === "running" && e.failed) met("a failed one answers"); }
	for (const key of ["one", "two"]) {
		const p = s.targets![key]!, h = s.holds[key];
		if (h) { assert.ok(h.by === "boss" || s.told[h.n] || h.under, `seed ${seed}: ${key} is held and nobody knows`); continue; }
		if (!newest || questions(s).some((q) => q.asks.some((x) => x.target === key)) || p.bar !== undefined || (key === "two" && !covers(s.targets!.one!, newest.version))) continue;
		assert.equal(p.upto, newest.version, `seed ${seed}: ${key} has ${p.upto}: ${steps.join(", ")}\n${world.kinds()}\n${world.log.slice(-5).join("\n")}`);
		assert.equal(there(key) === newest.commit || p.now!.commit === there(key), true);
	}
});

const ancestry = new WeakMap<ShipWorld, Map<string, boolean>>();
function check(world: ShipWorld, where: string): void {
	let s: State = EMPTY;
	const open = new Map<string, string>(), fresh = new Map<string, boolean>(), down = new Map<string, number>(), waived = new Set<string>(), read = new Map<string, number>(), broken = new Map<string, Set<string>>();
	const cache = ancestry.get(world) ?? new Map<string, boolean>();
	ancestry.set(world, cache);
	const holds = (commit: string, other: string) => {
		const key = `${commit}/${other}`;
		if (!cache.has(key)) {
			try { git(world.root, "merge-base", "--is-ancestor", other, commit); cache.set(key, true); } catch { cache.set(key, false); }
		}
		return cache.get(key)!;
	};
	for (const e of world.events) {
		if (e.ev === "run" && ["deploy", "undo", "readback"].includes(e.kind)) {
			const p = s.targets![e.of]!, v = s.versions.findLast((x) => x.commit === e.head);
			assert.notEqual(e.of, "cust", `8: something ran on a target that asks him, ${where}`);
			assert.equal(open.get(e.of), undefined, `1: two commands on ${e.of}, ${where}`);
			open.set(e.of, e.run);
			if (e.kind === "readback") { read.set(e.of, e.n); s = fold(s, e); continue; }
			assert.ok(fresh.get(e.of), `no good read before ${e.kind} to ${e.of}, ${where}`);
			assert.notEqual(s.holds[e.of]?.by, "boss", `${e.kind} during his pause, ${where}`);
			waived.delete(e.of);
			fresh.set(e.of, false);
			down.set(e.of, 0);
			if (e.kind === "deploy") {
				assert.equal(e.step, p.allowed, `8: a command he did not allow, ${where}`);
				assert.ok(v && !v.unchecked && rank(v.version) > rank(p.upto), `an older one over a newer one, ${where}`);
				assert.ok(read.get(e.of)! > v.n, `a read from before its merge, ${where}`);
				const there = p.now && (s.versions.find((x) => x.version === p.now!.version)?.commit ?? p.now.commit);
				if (there && p.read?.said === undefined) assert.ok(holds(e.head, there), `7: it lacks what runs there, ${where}`);
				const passed = s.versions.filter((x) => x.alone && (!there || holds(x.commit, there)) && rank(x.version) > rank(p.upto) && rank(x.version) < rank(v.version) && !p.failed.some((f) => f.version === x.version));
				if (passed.length) assert.ok(p.bar !== undefined, `7: ${passed[0]!.version} was passed without need, ${where}`);
				if (e.of === "two") assert.ok(holds(s.targets!.one!.now!.commit, e.head) && covers(s.targets!.one!, v.version), `not live on the one before, ${where}`);
			} else {
				assert.equal(e.step, p.tries!.command, `an undo by another command, ${where}`);
				const c = p.read?.commit;
				assert.ok(!c || c === p.tries!.commit || c === (p.tries!.previous ?? p.tries!.from?.commit), `undo over a foreign commit, ${where}`);
			}
		}
		if (e.ev === "end") for (const [key, run] of open) if (run === e.run) { open.delete(key); if (s.runs[run]!.kind === "readback" && (e.result === "ok" || e.result === "red")) {
			// A commit, words that somebody let go after sb held the target for them, or the second failure in a row.
			if (e.result === "ok") waived.delete(key);
			if (e.result === "red" && e.exit === 0) { down.set(key, 0); fresh.set(key, waived.has(key)); } else { down.set(key, e.result === "ok" ? 0 : (down.get(key) ?? 0) + 1); fresh.set(key, down.get(key) !== 1); }
		} }
		if (e.ev === "go" && e.by !== "sb" && !s.holds[e.on]?.under) { const h = s.holds[e.on]; if (h && h.by !== "boss" && h.why.is === "lacks") (waived.add(e.on), met("a go for what is there")); else waived.delete(e.on); fresh.delete(e.on); down.delete(e.on); }
		if (e.ev === "failed") { assert.ok(!e.undone || !broken.get(e.target)?.has(e.undone), `it went back to a version that failed, ${where}`); if (e.why.is === "deploy") broken.set(e.target, new Set([...broken.get(e.target) ?? [], e.version])); }
		if (e.ev === "running") { const last = Object.values(s.runs).filter((r) => r.kind === "readback" && r.of === e.target).at(-1)!; assert.ok(world.ran.some((r) => r.run === last.run), where); assert.equal(s.runs[last.run]!.end?.result, "ok", `6: what runs there is not from a read, ${where}`);
			const bad = broken.get(e.target), x = s.targets![e.target]!.tries;
			assert.ok(!bad?.has(e.upto ?? "") || (x && !x.undo && x.version === e.upto), `${e.upto} failed and is called live, ${where}`);
			for (const v of s.versions) {
				if (!covers(e, v.version)) continue;
				assert.ok(holds(e.commit, v.commit), `${v.version} is called live but is absent from ${e.commit}, ${where}`);
				bad?.delete(v.version);
			}
		}
		s = fold(s, e as ShipEvent);
	}
	const events = world.events, cut = Math.floor(events.length / 2), kept = JSON.parse(JSON.stringify(foldAll(events.slice(0, cut)))) as State;
	assert.deepEqual(foldAll(events, kept), foldAll(events), `9: folded again from a cut, ${where}`);
	assert.deepEqual(world.log.filter((l) => /failed|unread/.test(l) && !/killed|is leaving|ship-tab/.test(l)), [], where);
}

test("the random runs came by what they are for", () => {
	const often: Record<string, number> = { deploy: 15, undo: 1, readback: 50, undone: 1, failed: 3, "by hand": 1, "a hotfix": 1, "a reset": 1, "what git does not know": 1, "a failed one answers": 1, yes: 1, "hold:by-hand": 1, "hold:lacks": 1, "a go for what is there": 1, "words in his pause": 1, "killed in a deploy": 2 };
	assert.deepEqual(Object.entries(often).filter(([what, n]) => (reached.get(what) ?? 0) < n).map(([what]) => what), [], [...reached].map(([k, v]) => `${k} ${v}`).join(", "));
});

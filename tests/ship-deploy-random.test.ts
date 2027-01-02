import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";
import { questions } from "../src/ship/allow.ts";
import type { ShipEvent } from "../src/ship/events.ts";
import { EMPTY, fold, foldAll, type State } from "../src/ship/fold.ts";
import { runShipLook } from "../src/ship/seen.ts";
import { runDir } from "../src/ship/store.ts";
import { covers, rank } from "../src/ship/targets.ts";
import { git, HOUR, MIN, type Play, ShipWorld } from "./ship-world.ts";

// The invariants of the targets (docs/specs/2027-01-01-ship-registry.md, "Invariants" 1, 4, 7 to 10), over random deploys, reads, crashes, hands, resets of the base and changed commands. Each seed is one repository; a failure names its seed and its steps.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const reached = new Map<string, number>(), met = (what: string) => void reached.set(what, (reached.get(what) ?? 0) + 1);
const KEYS = ["one", "two", "cust"], READ = ': read $SHIP_TARGET; test ! -e "$HOME/$SHIP_TARGET.down" && cat "$HOME/$SHIP_TARGET"', isDeploy = (c: string) => c.startsWith("deploy"), isTurn = (c: string) => c.includes(" turn run "), settings = (two: string) => JSON.stringify({ gate: ["true"], targets: { one: { deploy: "deploy $SHIP_TARGET", read: READ }, two: { deploy: two, read: READ, after: "one" }, cust: { deploy: "deploy $SHIP_TARGET", read: READ, ask: true } } });

/**
 * The bar: no version goes over what sb did not put there, unless he said go after sb told him of it. This judge knows the world and no record: what stands on each target and who put it there, what the target answered, what sb sent, and each go.
 * What it forgives: a commit that the version holds, and what the target never answered although it was asked in time. And no hold says that somebody changed a target by hand unless somebody put that very commit there.
 */
class Bar {
	readonly broken: string[] = []; /** The event before the first of them. */ n = 0;
	/** The cuts that deploys made, each with its version's commit. */ readonly cuts = new Map<string, string>();
	readonly #hands = new Map<string, string[]>();
	readonly #on = new Map<string, { text: string; hand: boolean; said?: true; let?: true }>();
	readonly #at = new Map<string, { /** Since the last command or go: */ down: number; proven: boolean; /** When it last answered. */ answered: number; /** Messages before this one are about something else. */ from: number; let: boolean }>();
	/** Every command that began; one that said "not now" is taken out again. */
	#runs: { key: string; to: string; undo: boolean; before?: string | undefined; /** `before` is a fix somebody put there, and sb read it. */ fix?: boolean | undefined; over?: true }[] = [];
	readonly #holds = new Map<string, boolean>(); readonly #commits = new Set<string>();
	readonly world: () => ShipWorld;
	constructor(world: () => ShipWorld) { this.world = world; }
	#of(key: string) { let x = this.#at.get(key); if (!x) this.#at.set(key, (x = { down: 0, proven: false, answered: -Infinity, from: 0, let: false })); return x; }
	holds(commit: string, other: string): boolean {
		const key = `${commit}/${other}`;
		if (!this.#holds.has(key)) try { git(this.world().root, "merge-base", "--is-ancestor", other, commit); this.#holds.set(key, true); } catch { this.#holds.set(key, false); }
		return this.#holds.get(key)!;
	}
	put(key: string, text: string, hand = true): void { writeFileSync(join(this.world().dir, key), `${text}\n`); this.#on.set(key, { text, hand }); if (hand) this.#hands.set(key, [...this.#hands.get(key) ?? [], text]); }
	byHand = (key: string, commit = ""): boolean => this.#hands.get(key)?.some((text) => text.startsWith(commit)) ?? false;
	/** The target was asked: `out` where it answered, else it failed or said "not now". */
	asked(key: string, out: string | undefined, down: boolean): void {
		const x = this.#of(key), on = this.#on.get(key);
		if (out === undefined) { if (down) x.proven = ++x.down >= 2; return; }
		Object.assign(x, { down: 0, proven: true, answered: this.world().now });
		if (!on || out.trim().length < 7 || !on.text.startsWith(out.trim())) return;
		on.said = true;
		if (this.#commit(on.text)) Object.assign(x, { let: false, from: this.world().told.length });
	}
	#commit(text: string): boolean { try { if (!this.#commits.has(text) && git(this.world().root, "rev-parse", "-q", "--verify", `${text}^{commit}`) === text) this.#commits.add(text); } catch { /* words */ } return this.#commits.has(text); }
	/** He paused it: he may put something else there now, so what he was told and let go before is over. */
	pause(key: string): void { Object.assign(this.#of(key), { let: false, from: this.world().told.length }); delete this.#on.get(key)?.let; }
	/** He, or the lead, said go. It is one for what is there if the last stop he was told of was for that, and it did not only end his own pause. */
	go(key: string, his: boolean): void {
		const x = this.#of(key), on = this.#on.get(key);
		Object.assign(x, { down: 0, proven: false });
		if (his || !this.world().told.slice(x.from).findLast((m) => m.text.includes(`to ${key} are held`))?.text.includes("names no commit")) return;
		met("a go for what is there");
		x.let = true;
		if (on && !this.#commit(on.text)) on.let = true;
	}
	/** A command begins: this is where it would go over something. */
	starts(key: string, to: string, undo: boolean): void {
		const x = this.#of(key), on = this.#on.get(key), { now, state } = this.world(), last = this.#runs.findLast((r) => r.key === key && !r.undo), what = `${undo ? "an undo" : "a deploy"} of ${to.slice(0, 7)} on ${key}`;
		const fault = (text: string) => { this.n ||= state.n; this.broken.push(`${what} ${text}`); };
		if (!x.proven) fault("without a read before it");
		if (undo && last?.fix && !this.holds(to, last.before!)) fault(`drops ${last.before!.slice(0, 12)}, which was read there before`);
		if (on?.hand && !on.let && !x.let && !(undo && (on.text === last?.to || on.text === last?.before))) {
			const unseen = !on.said && (x.down >= 2 || now - x.answered <= MIN);
			if (!(this.#commit(on.text) && this.holds(to, on.text)) && !unseen) fault(`went over ${on.text.slice(0, 12)}, which ${on.said ? "was read there" : "nobody looked for"}, and no go was given for it`);
		}
		Object.assign(x, { down: 0, proven: false });
		this.#runs.push({ key, to, undo, before: on?.text, fix: on?.hand && on.said && this.#commit(on.text) && !state.versions.some((v) => v.commit === on.text) });
	}
	/** It is over. `ran`: it did not say "not now". */
	ends(key: string, ran: boolean): void {
		const run = this.#runs.findLast((r) => r.key === key && !r.over)!;
		if (!ran) { this.#runs = this.#runs.filter((r) => r !== run); return; }
		run.over = true;
		Object.assign(this.#of(key), { let: false, from: this.world().told.length });
	}
	text = (key: string): string | undefined => this.#on.get(key)?.text;
}

/**
 * Each was found by taking one rule out of the code, and turns red without it: 9 and 34 the look at what an undo goes over, 7 and 62 that only a go for what sb told counts, 36 and 71 that a deploy which broke off ended at its last sign,
 * 84 that a failed read changes nothing of what is there, 7 also that what was read in a turn counts. 26 reaches what the others do not. `SB_SHIP_SEEDS=1,2,3` runs others.
 */
const STEPS = 13, SEEDS = (process.env.SB_SHIP_SEEDS ?? "7,9,26,34,36,62,71,84").split(",").map(Number);
type How = "good" | "red" | "half" | "silent" | "closed" | "closed after its cut" | "lost" | "lost after";
/** What a script says of the world: how a deploy and a read end, what happens right after a command, and the target whose deploy uses a cut and does not name it. Where it says nothing, all goes well. */
interface Plan { deploy?: How; read?: "lost"; after?: ((key: string) => void) | undefined; quiet?: string }
type Moves = Awaited<ReturnType<typeof open>>;
async function open(seed: number, script?: { cutting: boolean }) {
	const next = random(seed * 7919), one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!, steps: string[] = [];
	let calm = false, files = 0, words = 0, bad = "";
	const tried = new Set<string>(), others: string[] = [], cutting = script?.cutting ?? next() < 0.4, cuts = new Map<string, string>(), bar = new Bar(() => world), plan: Plan = {};
	const there = (key: string) => bar.text(key) ?? "";
	/** A commit on top of another, of this moment. */
	const onTop = (of: string, what: string, cwd = world.root) => {
		const made = execFileSync("git", ["commit-tree", `${of}^{tree}`, "-p", of, "-m", `${what} ${files++}`], { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@acme.example", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@acme.example", GIT_COMMITTER_DATE: new Date(world.now).toISOString() } }).trim();
		if (what !== "cut") others.push(made);
		return made;
	};
	const byHand = (key: string, fix = false) => {
		const all = known(), what = fix ? "a hotfix" : one(all.length ? ["words", "words", "a version", "a hotfix", "a hotfix"] as const : ["words"] as const), at = world.state.targets?.[key]?.tries?.commit;
		bar.put(key, what === "words" ? one(["1.4.1-hotfix", "2.0.0-other", "abcdef1", "c".repeat(40)]) : what === "a version" ? one(all) : onTop((fix || next() < 0.6) && at ? at : one(all), "hotfix"));
		met(`by hand: ${what}`);
	};
	type Done = Exclude<Play, "held" | "real">;
	const asked = (key: string): Done => {
		const at = there(key), how = plan.read ?? (calm ? "good" : one([...Array.from({ length: 20 }, () => "good"), "down", "down", "hang", "odd", "closed", "lost"]));
		const is: Done = how === "lost" ? "lost" : how === "closed" ? { code: 75 } : how === "hang" ? { code: null, late: true } : how === "odd" ? { code: 0, out: "2027-01-04\n" } : !at || how === "down" || (!calm && off.has(key)) ? { code: 1, out: "down\n" } : { code: 0, out: `${next() < 0.3 ? at.slice(0, 9) : at}\n` };
		if (is !== "lost") bar.asked(key, is.code === 0 ? is.out : undefined, is.code !== 75);
		return is;
	};
	/** What a command does to its target, and how it ends: the two need not agree. Where the project makes cuts, it makes one per version, and names it each time. It also prints the commits of others, as git does. */
	const act = (key: string, to: string, run: string, gone = false): Done => {
		if (!calm && bad === "next" && !tried.has(to)) bad = to; // the next version that goes anywhere is the bad one
		tried.add(to);
		const how: How = gone ? one(["lost", "lost after"]) : plan.deploy ?? (calm ? "good" : to === bad ? one(["red", "silent", "half"]) : one([...Array.from({ length: 8 }, () => "good" as const), "red", "red", "half", "half", "silent", "closed", "closed after its cut", "lost", "lost after"]));
		if (how !== "lost") appendFileSync(join(runDir(world.home, run), "out.log"), others.slice(-5).map((c) => ` + ${"b".repeat(7)}...${c.slice(0, 7)} fix/login -> origin/fix/login  (forced update)\n${c.slice(0, 7)} login\n${c}\n`).join(""));
		if (cutting && how !== "closed" && how !== "lost" && known().includes(to)) {
			if (!cuts.has(to)) (cuts.set(to, onTop(to, "cut")), met("a cut"));
			bar.cuts.set(cuts.get(to)!, to);
			if (plan.quiet !== key) appendFileSync(join(runDir(world.home, run), "out.log"), `ship-cut: ${cuts.get(to)}\n`);
		}
		if (["good", "half", "lost after"].includes(how)) bar.put(key, cuts.get(to) ?? to, false);
		bar.ends(key, !how.startsWith("closed"));
		plan.after?.(key);
		if (!calm && !gone && next() < 0.08) (byHand(key), met("by hand right after a command"));
		return how === "good" || how === "silent" ? { code: 0 } : how.startsWith("closed") ? { code: 75, out: "closed\n" } : how.startsWith("lost") ? "lost" : { code: 1, out: "error\n" };
	};
	/** Targets that do not answer for a while, and whether every command waits for "let run". */
	const off = new Set<string>();
	let slow = false;
	const play = (command: string): Play => {
		if (command === "true") return { code: 0 };
		const { env, run } = world.ran.at(-1)!, key = env.SHIP_TARGET!, to = env.SHIP_COMMIT!;
		if (isTurn(command)) return "held";
		if (!isDeploy(command)) return asked(key);
		const undo = world.state.runs[run]!.kind === "undo";
		bar.starts(key, to, undo);
		return !calm && (slow || next() < 0.3) ? "held" : act(key, to, run);
	};
	const world: ShipWorld = (w = new ShipWorld({ ship: settings("deploy $SHIP_TARGET"), play, tabs: { run: () => new Promise(() => {}), sleep: async () => {} } }));
	await world.on();
	if (!script && next() < 0.5) mkdirSync(join(world.stateDir, "locks", "lines", "one"), { recursive: true });
	const ship = async (over: object = {}) => void (await world.entry(`fix/${files}`, { [`f${files++}.txt`]: "x\n" }, over as Record<string, unknown>));
	/** The commands that wait or run go on. One whose turn comes reads once more, and may not begin. `gone`: the computer went down under them. */
	const free = async (gone = false) => {
		for (const command of world.running) {
			const { env, run } = world.ran.findLast((r) => r.command === command)!, key = env.SHIP_TARGET!, to = env.SHIP_COMMIT!, undo = world.state.runs[run]!.kind === "undo";
			if (isTurn(command)) {
				const dark = join(world.dir, `${key}.down`), at = there(key), down = !at || off.has(key) || (!calm && next() < 0.1);
				if (down) writeFileSync(dark, "");
				const began = await runShipLook(["look", "--id", `${basename(world.home)}/${run}`], { stateDir: world.stateDir, env: { PATH: process.env.PATH, HOME: world.dir }, err: () => {} }) === 0;
				rmSync(dark, { force: true });
				bar.asked(key, down ? undefined : at, true);
				if (!began) { met("a turn that did not begin"); world.release(command, gone ? "lost" : { code: 75, out: "not now\n" }); continue; }
				met("a turn");
				bar.starts(key, to, undo);
			}
			world.release(command, act(key, to, run, gone));
		}
	};
	const known = () => world.state.versions.map((v) => v.commit);
	const word = async () => { const r = Object.values(world.state.runs).find((x) => x.kind === "deployer" && !x.end), v = r && world.state.versions.find((x) => x.commit === r.head); if (!r || !v) return; const verb = one(["again", "blame", "hold"]); met(verb); await world.call({ role: "tab", session: `ship-deployer-${r.run}`, do: verb, entry: `#${v.places[0]!.place}`, why: "broken" }); };
	const go = async (role: string, on: string[] = ["one", "two"]) => { for (const key of on) { const from = world.events.length, his = world.state.holds[key]?.by === "boss"; await world.call({ do: "go", role, on: key }); if (world.events.slice(from).some((e) => e.ev === "go" && e.by !== "sb")) bar.go(key, his); } }; // it also counts where the server dies before it answers
	const pause = async (on: string, over: object = {}) => { await world.call({ do: "hold", role: "boss", on, ...over }); bar.pause(on); };
	const calls: [string, () => Promise<unknown>][] = [
		["ship", ship], ["ship", ship], ["ship", ship],
		["ship alone", () => ship({ alone: true, undo: "by hand" })],
		...Array.from({ length: 2 }, (): [string, () => Promise<unknown>] => ["a bad one", async () => { bad = "next"; await ship(); await world.settle(); await world.later(20_000); await free(); }]),
		["a bad one that stays", async () => { bad = "next"; await ship({ alone: true, undo: "by hand" }); await world.settle(); await world.later(20_000); await free(); await world.settle(); await word(); }], // nothing takes it back, so it answers on
		["let run", () => free()], ["let run", () => free()], ["let run", () => free()],
		["time", async () => void (world.now += one([20_000, MIN, 11 * MIN, 16 * MIN, 3 * HOUR]))], ["time", async () => { for (let i = 0; i < 32; i++) await world.later(20_000); }],
		...Array.from({ length: 3 }, (): [string, () => Promise<unknown>] => ["by hand", async () => byHand(one(["one", "one", "two"]))]),
		...Array.from({ length: 2 }, (): [string, () => Promise<unknown>] => ["off for a while", async () => { const key = one(["one", "one", "two"]); if (next() < 0.7) { byHand(key); await (world.running.some(isTurn) ? free() : world.later(16 * MIN)); } off.add(key); await ship(); await world.settle(); for (const ms of [20_000, MIN, 16 * MIN, 20_000]) await world.later(ms); off.delete(key); met("off for a while"); }]),
		["the computer goes down", async () => { // under a deploy; before it is up again somebody repairs what that left there
			if (!world.running.length) { slow = true; await ship(); await world.settle(); await world.later(20_000); slow = false; }
			const at = world.running.map((c) => world.ran.findLast((r) => r.command === c)!.env.SHIP_TARGET!);
			world.ship.close(); await free(true); world.now += 30 * MIN;
			for (const key of at) byHand(key, next() < 0.7);
			world.now += 30 * MIN; world.restart();
			if (at.length) (met("the computer went down"), await world.settle(), await world.later(20_000), await ship());
		}],
		["a reset", async () => { const all = known(); if (all.length) (git(world.origin, "update-ref", "refs/heads/main", one(all)), git(world.root, "fetch", "-q"), met("a reset")); }],
		["another command", async () => void world.push({ ".straw-boss/ship.json": settings(`deploy $SHIP_TARGET ${++words}`) })],
		["yes", async () => { const q = one(questions(world.state)); if (q) (await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: `yes-${files}-${steps.length}-aaaaaaaa`, id: q.id }, "gui"), met("yes")); }],
		["yes", async () => { const q = one(questions(world.state)); if (q) (await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: `yes-${files}-${steps.length}-aaaaaaaa`, id: q.id }, "gui"), met("yes")); }],
		["pause", async () => {
			const on = one(["one", "one", "two"]);
			await pause(on, next() < 0.3 ? { until: "1h" } : {});
			if (next() < 0.6) { byHand(on); await ship(); await world.settle(); await world.later(16 * MIN); await go("boss", [on]); met("by hand in his pause"); }
		}],
		...Array.from({ length: 3 }, (): [string, () => Promise<unknown>] => ["go", () => go(one(["lead", "boss", "boss"]))]),
		["a word", word], ["a word", word],
		["restart", async () => world.restart()],
		["kill in a deploy", async () => { let left = Math.floor(next() * 5); world.killAt = () => { if (!Object.values(world.state.targets ?? {}).some((p) => p.tries) || left-- > 0) return false; met("killed in a deploy"); return true; }; await ship(); }],
		["kill", async () => { let left = Math.floor(next() * 8); world.killAt = (e) => { if (left-- > 0) return false; met(Object.values(world.state.targets ?? {}).some((p) => p.tries) ? "killed in a deploy" : "killed"); return e !== undefined; }; }],
	];
	calm = true; // one version stands everywhere, so there is something to go back to
	await ship(); await world.settle(); await world.later(20_000); await free(); await world.settle(); await world.later(20_000);
	if (!script) calm = false;
	return { world, bar, plan, cuts, steps, calls, next, one, there, known, onTop, ship, pause, go, free, calmly: () => { calm = true; } };
}
for (const seed of SEEDS) test(`the targets' invariants hold over a random run (seed ${seed})`, async () => {
	const { world, bar, steps, calls, next, one, there, free, calmly } = await open(seed);
	for (let i = 0; i < STEPS; i++) {
		const [name, job] = one(calls);
		steps.push(name);
		await job();
		await world.settle();
		await world.later(20_000); // a read that failed once is made again
		if (next() < 0.5 && steps.some((x) => x.startsWith("kill")) && world.killAt === undefined) { world.restart(); await world.settle(); }
		assert.deepEqual(bar.broken, [], `seed ${seed}: ${steps.join(", ")}\n${last(world, bar.n)}`);
		check(world, bar, `seed ${seed}: ${steps.join(", ")}`);
	}
	// Once commands work and time goes on, each target has the newest version, or stands where somebody knows why: a stop that was told, a question to him, or a failure after which nothing was merged.
	world.killAt = undefined;
	calmly();
	world.restart();
	for (let i = 0; i < 6; i++) { await free(); await world.settle(); await free(); await world.later(16 * MIN); }
	assert.deepEqual(bar.broken, [], `seed ${seed}, at the end: ${steps.join(", ")}\n${last(world, bar.n)}`);
	check(world, bar, `seed ${seed}, at the end: ${steps.join(", ")}`);
	const s = world.state, newest = s.versions.at(-1);
	for (const e of world.events) { if (e.ev === "run" || e.ev === "failed" || e.ev === "running") met(e.ev === "run" ? e.kind : e.ev); if (e.ev === "hold") met(`hold:${e.why.is}`); if (e.ev === "failed" && e.undone) met("undone"); if (e.ev === "running" && e.failed) met("a failed one answers"); }
	for (const key of ["one", "two"]) {
		const p = s.targets![key]!, h = s.holds[key];
		if (h) { assert.ok(h.by === "boss" || s.told[h.n] || h.under, `seed ${seed}: ${key} is held and nobody knows`); continue; }
		if (!newest || questions(s).some((q) => q.asks.some((x) => x.target === key)) || p.bar !== undefined || (key === "two" && !covers(s.targets!.one!, newest.version))) continue;
		assert.equal(p.upto, newest.version, `seed ${seed}: ${key} has ${p.upto}: ${steps.join(", ")}\n${world.kinds()}\n${world.log.slice(-5).join("\n")}`);
		assert.ok(p.there?.commit === there(key) || p.there?.said?.includes(there(key)), `seed ${seed}: ${key} does not know what stands there`);
	}
});

/** The events before one, each on a line. */
const last = (world: ShipWorld, n: number): string => world.events.filter((e) => e.n <= n).slice(-30).map(({ v: _v, by, ...e }) => JSON.stringify(e).replace(/[0-9a-f]{40}/g, (c) => c.slice(0, 7)).slice(0, 220) + ` ${by}`).join("\n");
function check(world: ShipWorld, bar: Bar, where: string): void {
	let s: State = EMPTY;
	const open = new Map<string, string>(), read = new Map<string, number>(), broken = new Map<string, Set<string>>(), holds = (commit: string, other: string) => bar.holds(commit, other);
	for (const e of world.events) {
		if (e.ev === "run" && ["deploy", "undo", "readback"].includes(e.kind)) {
			const p = s.targets![e.of]!, v = s.versions.findLast((x) => x.commit === e.head);
			assert.notEqual(e.of, "cust", `8: something ran on a target that asks him, ${where}`);
			assert.equal(open.get(e.of), undefined, `1: two commands on ${e.of}, ${where}`);
			open.set(e.of, e.run);
			if (e.kind === "readback") { read.set(e.of, e.n); s = fold(s, e); continue; }
			assert.notEqual(s.holds[e.of]?.by, "boss", `${e.kind} during his pause, ${where}`);
			if (e.kind === "deploy") {
				assert.equal(e.step, p.allowed, `8: a command he did not allow, ${where}`);
				assert.ok(v && !v.unchecked && rank(v.version) > rank(p.upto), `an older one over a newer one, ${where}`);
				assert.ok(read.get(e.of)! > v.n, `a read from before its merge, ${where}`);
				const on: { commit: string; version?: string; failed?: string } | undefined = p.there?.commit && p.there.commit !== p.now?.commit ? { commit: p.there.commit } : p.now, there = on && (s.versions.find((x) => x.version === (on.version ?? on.failed))?.commit ?? on.commit);
				if (there && p.there?.said === undefined) assert.ok(holds(e.head, there), `7: it lacks what runs there, ${where}`);
				const passed = s.versions.filter((x) => x.alone && holds(e.head, x.commit) && (!there || holds(x.commit, there)) && rank(x.version) > rank(p.upto) && rank(x.version) < rank(v.version) && !p.failed.some((f) => f.version === x.version));
				if (passed.length) assert.ok(p.bar !== undefined, `7: ${passed[0]!.version} was passed without need, ${where}`);
				if (e.of === "two") assert.ok(holds(s.targets!.one!.now!.commit, e.head) && covers(s.targets!.one!, v.version), `not live on the one before, ${where}`);
			} else {
				assert.equal(e.step, p.tries!.command, `an undo by another command, ${where}`);
			}
		}
		if (e.ev === "end") for (const [key, run] of open) if (run === e.run) open.delete(key);
		if (e.ev === "hold" && e.why.is === "by-hand") assert.ok(bar.byHand(e.on, e.why.raw?.slice(0, 7)), `${e.on} is held for a change by hand, and nobody made one: ${e.why.raw}, ${where}`);
		if (e.ev === "failed") { const to = e.undone && (s.versions.find((v) => v.commit === (bar.cuts.get(e.undone!) ?? e.undone))?.version ?? e.undone); assert.ok(!to || !broken.get(e.target)?.has(to), `it went back to a version that failed, ${where}`); if (e.why.is === "deploy") broken.set(e.target, new Set([...broken.get(e.target) ?? [], e.version])); }
		if (e.ev === "running") { const last = Object.values(s.runs).findLast((r) => r.of === e.target && r.end?.commit); assert.ok(world.ran.some((r) => r.run === last?.run), where); assert.equal(last!.end!.commit, e.commit, `6: what runs there is not from a read, ${where}`);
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
	const often: Record<string, number> = { deploy: 15, undo: 3, readback: 50, undone: 2, failed: 3, "by hand: words": 2, "by hand: a version": 1, "by hand: a hotfix": 2, "by hand in his pause": 1, "by hand right after a command": 1, "a reset": 1, "a failed one answers": 1, yes: 1, "hold:by-hand": 1, "hold:lacks": 1, "a go for what is there": 1, "killed in a deploy": 1, "a turn": 1, "a turn that did not begin": 1, "the computer went down": 1, "off for a while": 1, "a cut": 1 };
	assert.deepEqual(Object.entries(often).filter(([what, n]) => (reached.get(what) ?? 0) < n).map(([what]) => what), [], [...reached].map(([k, v]) => `${k} ${v}`).join(", "));
});

/** What luck does not reach. One version stands everywhere, and then each thing happens in its order. */
const scripts: [name: string, cutting: boolean, job: (x: Moves & { few(): Promise<void>; arrived(...keys: string[]): void }) => Promise<void>][] = [
	["a deploy makes its cut and then says not now", true, async ({ world, plan, ship, few, arrived }) => {
		for (let i = 0; i < 2; i++) { plan.deploy = "closed after its cut"; await ship(); await few(); delete plan.deploy; await world.later(16 * MIN); await few(); }
		arrived("one", "two");
	}],
	["a fix made before a deploy is put there after it", false, async ({ world, bar, plan, there, known, onTop, ship, pause, go, few }) => {
		await pause("two"); await ship(); await few(); world.now += HOUR;
		const fix = onTop(known().at(-1)!, "hotfix"); world.now += HOUR;
		plan.after = (key) => { if (key === "two") (bar.put(key, fix), delete plan.after); };
		await go("boss", ["two"]); await few(); await ship(); await few();
		assert.deepEqual([there("two"), world.state.holds.two?.why.is], [fix, "by-hand"]);
	}],
	["other words are put there in his pause over a hold", false, async ({ world, bar, there, ship, pause, go, few, arrived }) => {
		bar.put("one", "1.4.1-hotfix"); await ship(); await few();
		await pause("one"); bar.put("one", "2.0.0-other"); await world.later(30 * MIN);
		for (let i = 0; i < 2; i++) { await go("boss", ["one"]); await few(); }
		assert.equal(there("one"), "2.0.0-other"); await go("boss", ["one"]); await few();
		arrived("one", "two");
	}],
	["two reads break off while a go is open, and then his pause", false, async ({ world, bar, plan, there, ship, pause, go, few, arrived }) => {
		bar.put("one", "1.4.1-hotfix"); plan.deploy = "closed"; await ship(); await few(); await go("boss", ["one"]); await few();
		plan.read = "lost"; await world.later(16 * MIN); await few(); delete plan.read; assert.equal(world.state.holds.one?.why.is, "lost");
		await pause("one"); bar.put("one", "2.0.0-other"); await world.later(30 * MIN); delete plan.deploy;
		for (let i = 0; i < 2; i++) { await go("boss", ["one"]); await few(); }
		assert.equal(there("one"), "2.0.0-other"); await go("boss", ["one"]); await few();
		arrived("one");
	}],
	["CI makes the cut between two runs, and the later one names it", true, async ({ world, plan, cuts, known, onTop, ship, few, arrived }) => {
		plan.deploy = "closed"; await ship(); await few();
		const v = known().at(-1)!, cut = onTop(v, "cut", world.origin); git(world.origin, "update-ref", "refs/tags/v1.4.0", cut); cuts.set(v, cut);
		delete plan.deploy; await world.later(16 * MIN); await few(); await ship(); await few();
		arrived("one", "two");
	}],
	["the record is rotated before the next target takes the cut", true, async ({ world, plan, ship, pause, go, few, arrived }) => {
		plan.quiet = "two"; await pause("two"); await ship(); await few(); await world.later(16 * 24 * HOUR); world.rotate();
		await go("boss", ["two"]); await few(); await ship(); await few();
		arrived("one", "two");
	}],
	["a deploy prints a colleague's fix, and the next version lacks it", false, async ({ world, bar, there, known, onTop, ship, pause, go, few }) => {
		await pause("two"); await ship(); await few(); const fix = onTop(known().at(-1)!, "hotfix");
		await go("boss", ["two"]); await few(); bar.put("one", fix); await world.later(16 * MIN); await ship(); await few();
		assert.deepEqual([there("one"), world.state.holds.one?.why.is], [fix, "by-hand"]);
	}],
	["a deploy prints a colleague's fix, and the next version holds it and fails", false, async ({ world, bar, plan, there, known, onTop, ship, pause, go, few }) => {
		await pause("two"); await ship(); await few(); const fix = onTop(known().at(-1)!, "hotfix"); git(world.root, "push", "-q", "origin", `${fix}:refs/heads/main`);
		await go("boss", ["two"]); await few(); bar.put("one", fix); await world.later(16 * MIN);
		plan.deploy = "half"; plan.after = () => { delete plan.deploy; delete plan.after; }; await ship(); await few();
		assert.deepEqual([there("one"), world.events.findLast((e) => e.ev === "failed")?.undone], [fix, fix]);
	}],
];
for (const [name, cutting, job] of scripts) test(`the targets' invariants hold where ${name}`, async () => {
	const x = await open(1, { cutting }), { world, bar } = x;
	let fault: unknown;
	try {
		await job({
			...x, few: async () => { for (let i = 0; i < 3; i++) await world.later(20_000); },
			arrived: (...keys) => { const v = x.known().at(-1)!; for (const key of keys) assert.deepEqual([x.there(key), world.state.holds[key]?.why], [x.cuts.get(v) ?? v, undefined], key); },
		});
	} catch (error) { fault = error; }
	assert.deepEqual(bar.broken, [], `${name}\n${last(world, bar.n)}`);
	check(world, bar, name);
	if (fault) throw fault; // the judge speaks first
});

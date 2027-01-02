import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { questions } from "../src/ship/allow.ts";
import { entriesOf } from "../src/ship/brief.ts";
import { broken, type Entry, unread } from "../src/ship/fold.ts";
import { onlyRelease } from "../src/ship/git.ts";
import { Bar, checkTargets, isDeploy, last, settings, stands } from "./ship-bar.ts";
import { check, idle, met, random, reached } from "./ship-judge.ts";
import { type Act, commit, git, HOUR, MIN, type Play, ShipWorld, type Tab } from "./ship-world.ts";

// Both halves in one run (docs/specs/2027-01-01-ship-registry.md, "Invariants"): entries join, some are red, versions go out, some fail and are undone, with his pauses, merges by hand and crashes between them. The judges are those of the two halves; what only
// the joined flow can break is judged here: nothing is sent to a target whose content did not pass the gate in the world. Each seed is one repository; a failure names its seed and its steps.
// The seeds stand in two files, ship-both-random-1 and -2.test.ts, as CI splits the suite by file; each half comes by all that the runs are for.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
const STEPS = 24, GATE = ["check", "test"];
type Done = Exclude<Play, "held" | "real">;
export function runBoth(...seeds: number[]): void {
	for (const seed of process.env.SB_SHIP_SEEDS?.split(",").map(Number) ?? seeds) test(`the invariants of lane and targets hold together over a random run (seed ${seed})`, () => both(seed));
	test("the random runs came by what they are for", () => {
		const often: Record<string, number> = { merged: 10, "several in one version": 1, "back:red": 1, "back:read": 1, "merged by hand": 2, "an unread base that passed": 1, "sent after it passed": 8, "run:undo": 1, undone: 1, failed: 2, "blamed for a deploy": 1, "blamed for the base": 1, "put there before the base passed": 1, "another after": 1, "his yes to another after let one go there": 1, yes: 1, "killed in a join": 1, "killed in a deploy": 1, "by hand on a target": 1, "a repair": 1, "all the way": 1 };
		assert.deepEqual(Object.entries(often).filter(([what, n]) => (reached.get(what) ?? 0) < n).map(([what]) => what), [], [...reached].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", "));
	});
}

async function both(seed: number): Promise<void> {
	const next = random(seed * 104729), one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!, steps: string[] = [], dirs = new Map<string, string>(), hands: string[] = [], off = new Set<string>();
	/** By head, the steps that ended well there: written by the world as it plays them, not read from the record. */
	const green = new Map<string, Set<string>>(), sent: string[] = [], bar = new Bar(() => world);
	let calm = false, files = 0, words = 0, after: string | undefined = "one", red = false, bad = false;
	/** A branch that brings this file passes its first check and is red in the join, until somebody takes it out: so there is one at fault to be found. */
	const spoilt = (head: string) => git(world.root, "ls-tree", "--name-only", head, "bad.txt") !== "";
	const gate = (command: string, head: string, how?: Done): Done => {
		const is = how ?? (calm ? { code: 0 } : (command === "test" && spoilt(head)) || (red && next() < 0.3) ? { code: 1 } : one<Done>([...Array.from({ length: 16 }, () => ({ code: 0 })), { code: 1 }, { code: 75 }, "lost"]));
		red = is !== "lost" && is.code === 1;
		if (is !== "lost" && is.code === 0) green.set(head, (green.get(head) ?? new Set()).add(command));
		return is;
	};
	const read = (key: string): Done => {
		const at = bar.text(key), how = calm ? "good" : one([...Array.from({ length: 16 }, () => "good"), "down", "odd", "closed", "lost"]);
		const is: Done = how === "lost" ? "lost" : how === "closed" ? { code: 75 } : how === "odd" ? { code: 0, out: "2027-01-04\n" } : !at || how === "down" || (!calm && off.has(key)) ? { code: 1, out: "down\n" } : { code: 0, out: `${at}\n` };
		if (is !== "lost") bar.asked(key, is.code === 0 ? is.out : undefined, is.code !== 75);
		return is;
	};
	const deploy = (key: string, to: string): Done => {
		const how = calm ? "good" : bad ? one(["red", "half", "silent"]) : one([...Array.from({ length: 8 }, () => "good"), "red", "half", "silent", "closed", "lost", "lost after"]);
		bad = false;
		if (["good", "half", "lost after"].includes(how)) bar.put(key, to, false);
		bar.ends(key, how !== "closed");
		return how === "good" || how === "silent" ? { code: 0 } : how === "closed" ? { code: 75, out: "closed\n" } : how.startsWith("lost") ? "lost" : { code: 1, out: "error\n" };
	};
	const play = (command: string): Play => {
		const { env, run, head } = world.ran.at(-1)!, key = env.SHIP_TARGET!, to = env.SHIP_COMMIT!;
		if (GATE.includes(command)) return !calm && next() < 0.3 ? "held" : gate(command, head);
		if (!isDeploy(command)) return read(key);
		const undo = world.state.runs[run]!.kind === "undo";
		bar.starts(key, to, undo);
		if (!undo) sent.push(to);
		return !calm && next() < 0.3 ? "held" : deploy(key, to);
	};
	const free = (how?: Done) => { for (const run of world.held) { const { command, env, head } = world.ran.find((r) => r.run === run)!; world.release(run, GATE.includes(command) ? gate(command, head, how) : deploy(env.SHIP_TARGET!, env.SHIP_COMMIT!)); } };
	/** What an agent does, by a generator of its own: it is asked as often as the tabs take. */
	const fate = random(seed * 1000), pick = <T>(of: readonly T[]): T => of[Math.floor(fate() * of.length)]!, OK: Act = { do: "verdict", ok: true };
	const agent = ({ kind, step, cwd, head, run }: Tab): Act => {
		const s = world.state, on = s.join?.entries.flatMap((id) => s.entries[id] ?? []) ?? [];
		if (kind === "deployer") {
			const v = s.versions.find((x) => x.commit === s.runs[run]!.head), blame: Act = v?.places.length ? { do: "blame", entry: `#${pick(v.places).place}`, why: "its setting is missing" } : { do: "again" };
			return calm ? { do: "hold", why: "a person looks" } : pick<Act>([{ do: "again" }, blame, blame, { do: "hold", why: "a person looks" }, "held", "gone"]);
		}
		if (kind === "read") {
			const all = entriesOf(s, s.runs[run]!), wrong: Act = { do: "verdict", ok: false, findings: [{ level: "P1", text: "wrong", ...(all.length ? { entry: `#${pick(all).place}` } : {}) }] };
			return calm ? OK : pick<Act>([OK, OK, OK, OK, OK, OK, wrong, wrong, "gone"]);
		}
		const conflict = /^a conflict of #(\d+)/.exec(step)?.[1];
		if (!conflict) return calm || fate() < 0.5 ? { do: "back", entry: `#${pick(on).place}`, why: "it is that one" } : { do: "gate" };
		if (!calm && fate() < 0.3) return { do: "back", entry: `#${conflict}`, why: "they differ" };
		git(cwd, "reset", "-q", "--hard", head);
		try { git(cwd, "merge", "-q", "--no-edit", /git merge ([0-9a-f]{40})/.exec(step)![1]!); } catch { /* it conflicts */ }
		commit(cwd, { "s.txt": "both\n" }, "resolved");
		return { do: "gate" };
	};
	const world: ShipWorld = (w = new ShipWorld({ ship: settings("deploy $SHIP_TARGET", { gate: GATE, after }), play, agent })), tips = [world.tip()];
	calm = true; // one version stands everywhere, so there is something to go back to
	await world.on();
	const ready = (): Entry[] => Object.values(world.state.entries).filter((e) => e.state === "ready");
	const ship = async (over: object = {}, more: Record<string, string> = {}) => { const name = `fix/${dirs.size}`, { dir } = world.branch(name, { [`f${files++}.txt`]: "x\n", ...(!calm && next() < 0.15 ? { "bad.txt": "1\n" } : {}), ...more }); dirs.set(name, dir); if (next() < 0.5) await world.review(dir); await world.call({ cwd: dir, ...over }); };
	const hand = (...heads: string[]) => { if (world.hand(...heads)) hands.push(world.tip()); };
	const go = async (role: string, on: string[]) => { for (const key of on) { const from = world.events.length, his = world.state.holds[key]?.by === "boss"; await world.call({ do: "go", role, on: key }); if (key !== "lane" && world.events.slice(from).some((e) => e.ev === "go" && e.by !== "sb")) bar.go(key, his); } };
	const change = async () => void world.push({ ".straw-boss/ship.json": settings(`deploy $SHIP_TARGET${words ? ` ${words}` : ""}`, { gate: GATE, after }) });
	const thrice = (name: string, job: () => Promise<unknown>) => Array.from({ length: 3 }, (): [string, () => Promise<unknown>] => [name, job]);
	const calls: [string, () => Promise<unknown>][] = [
		...thrice("ship", () => ship()), ...thrice("let run", async () => free()),
		...thrice("a busload", async () => { await world.call({ do: "hold", role: "boss", on: "lane", until: "1h" }); for (let i = 0; i < 3; i++) await ship({}, i < 2 && next() < 0.5 ? { "s.txt": `${files}\n` } : {}); await go("boss", ["lane"]); }),
		...thrice("a bad one", async () => { await ship(); await world.settle(); free({ code: 0 }); bad = true; await world.settle(); await world.later(20_000); }),
		["ship alone", () => ship({ alone: true, undo: "by hand" })],
		["one that needs another", async () => { const all = Object.values(world.state.entries); await ship(all.length ? { needs: [`#${one(all.slice(-4)).place}`] } : {}); }],
		...thrice("merged by hand", async () => { await world.call({ do: "hold", role: "boss", on: "lane", until: "1h" }); await ship(); const all = ready(); if (all.length) hand(...new Set([all.at(-1)!.head, one(all).head])); await go("boss", ["lane"]); }),
		["merged by hand, and there too", async () => {
			await world.call({ do: "hold", role: "boss", on: "lane", until: "1h" });
			await ship();
			const e = ready().at(-1);
			if (e) hand(e.head);
			git(world.root, "fetch", "-q");
			bar.put("one", world.tip());
			met("put there before the base passed");
			await world.later(16 * MIN);
			await go("boss", ["lane"]);
		}],
		["push", async () => void world.push({ [`f${files++}.txt`]: "direct\n" })],
		["a repair", async () => {
			const e = Object.values(world.state.entries).findLast((x) => x.state === "back" || x.blamed !== undefined), dir = e && dirs.get(e.branch);
			if (!dir) return;
			git(dir, "fetch", "-q");
			try { git(dir, "merge", "-q", "--no-edit", "origin/main"); } catch { git(dir, "merge", "--abort"); return; }
			commit(dir, { [`f${files++}.txt`]: "repaired\n", ...(existsSync(join(dir, "bad.txt")) ? { "bad.txt": undefined } : {}) });
			await world.call({ cwd: dir, ...(broken(world.state.holds.lane) ? { urgent: "repairs main" } : {}) });
			met("a repair");
		}],
		["by hand on a target", async () => { const key = one(["one", "two"]), all = world.state.versions.map((v) => v.commit); bar.put(key, next() < 0.5 || !all.length ? "1.4.1-hotfix" : one(all)); met("by hand on a target"); }],
		["off for a while", async () => { const key = one(["one", "two"]); off.add(key); await world.later(MIN); await world.later(16 * MIN); off.delete(key); }],
		["pause", async () => { const on = one(["one", "two"]); await world.call({ do: "hold", role: "boss", on, ...(next() < 0.5 ? { until: "1h" } : {}) }); bar.pause(on); }],
		...thrice("go", () => go(one(["lead", "boss"]), ["lane", "one", "two"])),
		["another after", async () => { after = after ? undefined : "one"; await change(); met("another after"); }],
		["another command", async () => { words++; await change(); }],
		...thrice("yes", async () => { const q = one(questions(world.state)); if (q) (await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: `yes-${steps.length}-aaaaaaaa`, id: q.id }, "gui"), met("yes")); }),
		...thrice("time", async () => void (world.now += one([MIN, 11 * MIN, 16 * MIN, 3 * HOUR]))),
		["restart", async () => world.restart()],
		...thrice("kill", async () => { let left = Math.floor(next() * 12); world.killAt = () => { if (left-- > 0) return false; met(world.state.join ? "killed in a join" : Object.values(world.state.targets ?? {}).some((p) => p.tries) ? "killed in a deploy" : "killed"); return true; }; await ship(); }),
	];
	const tree = (commit: string) => git(world.root, "rev-parse", `${commit}^{tree}`);
	/** What was sent passed in the world, release files aside. */
	const passed = async (where: string) => {
		for (const to of sent.splice(0)) {
			let ok = false;
			for (const [head, done] of green) if (!ok && GATE.every((step) => done.has(step))) ok = tree(head) === tree(to) || await onlyRelease(world.root, tree(head), tree(to));
			assert.ok(ok, `${to.slice(0, 7)} went to a target and never passed the gate, ${where}`);
			met("sent after it passed");
		}
	};
	const judge = async (where: string) => {
		assert.deepEqual(bar.broken, [], `${where}\n${last(world, bar.n)}`);
		await passed(where);
		checkTargets(world, bar, where);
		await check(world, tips, hands, where);
	};
	await ship();
	await world.settle();
	await world.later(20_000);
	calm = false;
	for (let i = 0; i < STEPS; i++) {
		const [name, job] = one(calls);
		steps.push(name);
		await job();
		await world.settle();
		await world.later(20_000);
		if (next() < 0.6 && world.dead) { world.restart(); await world.settle(); }
		await judge(`seed ${seed}: ${steps.join(", ")}`);
	}
	world.killAt = undefined;
	calm = true;
	world.restart();
	for (let i = 0; i < 9; i++) { free(); await world.settle(); free(); await world.later(20 * MIN); }
	const where = `seed ${seed}, at the end: ${steps.join(", ")}`, s = world.state;
	await judge(where);
	idle(world, `${where}\n${world.kinds()}`);
	stands(world, bar, where);
	// However it stands now: the order of "two" changes, a version is merged, and only his yes lets it go there.
	after = after ? undefined : "one";
	await change();
	await ship();
	for (let i = 0; i < 4; i++) await world.later(20 * MIN);
	await judge(`${where}, another after`);
	const asked = questions(world.state).find((q) => q.asks.some((x) => x.target === "two" && x.was)), there = bar.text("two");
	if (asked && !world.state.targets!.one!.tries && !unread(world.state)) {
		await world.ship.press({ act: "allow", repo: world.ship.views()[0]!.id, press: "yes-at-the-end-aaaaaaaa", id: asked.id }, "gui");
		for (let i = 0; i < 4; i++) await world.later(20 * MIN);
		await judge(`${where}, another after, and his yes`);
		stands(world, bar, where);
		if (bar.text("two") !== there) met("his yes to another after let one go there");
	}
	for (const kind of world.kinds().split(" ")) met(kind);
	for (const e of world.events) {
		if (e.ev === "merged" && e.entries.length > 1) met("several in one version");
		if (e.ev === "failed" && e.undone) met("undone");
		if (e.ev === "blame") met(e.target === undefined ? "blamed for the base" : "blamed for a deploy");
	}
	if (s.versions.some((v, i) => v.unchecked && s.versions.slice(i).some((x) => !x.unchecked))) met("an unread base that passed");
	if (!unread(s) && s.targets!.one!.upto === s.versions.at(-1)?.version) met("all the way");
}

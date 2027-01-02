import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { entriesOf } from "../src/ship/brief.ts";
import { broken, unread } from "../src/ship/fold.ts";
import { check, idle, met, random, reached, type Round } from "./ship-judge.ts";
import { type Act, commit, git, HOUR, MIN, type Play, ShipWorld, type Tab } from "./ship-world.ts";

// The invariants (docs/specs/2027-01-01-ship-registry.md, "Invariants"), over random calls, results, pushes by others and crashes. Each seed is one repository; a failure names its seed and its steps.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
const OFTEN: readonly Play[] = Array.from({ length: 9 }, () => ({ code: 0 }));
const STEPS = 30, SEEDS = Number(process.env.SB_SHIP_SEEDS ?? 8);
for (let seed = 1; seed <= SEEDS; seed++) test(`the invariants hold over a random run (seed ${seed})`, async () => {
	const next = random(seed), one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!, steps: string[] = [];
	const merge = seed % 3 === 0 ? 'git push -q origin "$SHIP_COMMIT:refs/heads/main"' : undefined, gate = ["check", "test"];
	/** A red is often followed by another: the base is red too, or the second run is. */
	let red = false, forced: ((command: string) => Play) | undefined;
	const play = (command: string): Play => { const how: Play = forced ? forced(command) : command === merge ? one(["real", "real", "held", { code: 75 }]) : red && next() < 0.4 ? { code: 1 } : one([...OFTEN, "held", "held", "held", "held", "lost", { code: 1 }, { code: 1 }, { code: 75 }]); red = typeof how === "object" && how.code === 1; return how; };
	/** What an agent does, by a generator of its own: it is asked as often as the tabs take. */
	const fate = random(seed * 1000), pick = <T>(of: readonly T[]): T => of[Math.floor(fate() * of.length)]!, OK: Act = { do: "verdict", ok: true };
	let sure = false, blames = false;
	const agent = ({ kind, step, cwd, head, run }: Tab): Act => {
		const s = world.state, of = s.join?.id === s.runs[run]?.of ? s.join!.entries.flatMap((id) => s.entries[id]!).filter((e) => e.state === "ready") : [], last = `#${/^a conflict of #(\d+)/.exec(step)?.[1]}`;
		let one = of.length ? `#${pick(of).place}` : "#0";
		if (kind === "read") { const all = entriesOf(s, s.runs[run]!); if (all.length) one = `#${pick(all).place}`; } // also one that lies on the base unread
		if (kind === "read" && blames) return of.length ? { do: "verdict", ok: false, findings: [...entriesOf(s, s.runs[run]!).map((e) => ({ level: "P1", text: "wrong", entry: `#${e.place}` })), ...(unread(s) ? [{ level: "P1", text: "nobody brought it" }] : [])] } : "held";
		if (kind === "read") return sure ? OK : pick<Act>([OK, OK, OK, OK, OK, OK, OK, { do: "verdict", ok: true, findings: [{ level: "P3", text: "a name", entry: one }] }, { do: "verdict", ok: false, findings: [{ level: "P1", text: "wrong", entry: one }] }, { do: "verdict", ok: false, findings: [{ level: "P1", text: "wrong", ...(unread(s) ? {} : { entry: one }) }] }, "held", "gone"]);
		if (last === "#undefined") return sure ? { do: "back", entry: one, why: "it is that one" } : pick<Act>([{ do: "gate" }, { do: "back", entry: one, why: "it is that one" }, { do: "back", entry: one, why: "it is that one" }, { do: "stop", why: "no idea" }, "held", "gone"]);
		const how = sure ? "right" : pick(["right", "right", "right", "right", "too much", "back", "back", "stop", "held", "gone"]);
		if (how === "held" || how === "gone") return how;
		if (how === "back" || how === "stop") return { do: how, why: "they differ", ...(how === "back" ? { entry: last } : {}) };
		git(cwd, "reset", "-q", "--hard", head);
		try { git(cwd, "merge", "-q", "--no-edit", /git merge ([0-9a-f]{40})/.exec(step)![1]!); } catch { /* it conflicts */ }
		commit(cwd, { "s.txt": "both\n", ...(how === "right" ? {} : { "a.txt": "repaired on the way\n" }) }, "resolved");
		return { do: "gate" };
	};
	w = new ShipWorld({ ship: { gate, ...(merge ? { merge } : {}) }, remote: seed % 4 !== 0, play, agent });
	const world = w, hands: string[] = [], tips = [world.tip()], branches = new Map<string, string>();
	await world.on();
	let files = 0;
	const calls: [string, () => Promise<unknown>][] = [
		...[0.2, 0].map((urgent): [string, () => Promise<void>] => ["ship", async () => { const name = `fix/${branches.size}`, r = await world.entry(name, { [`f${files++}.txt`]: "x\n" }, next() < urgent ? { urgent: "now" } : {}); branches.set(name, r.dir); }]),
		...[1, 2, 3].map((): [string, () => Promise<void>] => ["ship more", async () => {
			const name = `fix/${branches.size}`, { dir } = world.branch(name, { [`f${files++}.txt`]: "x\n", ...(next() < 0.4 ? { "s.txt": `${files}\n` } : {}) }), all = Object.values(world.state.entries), other = one(all.slice(-4));
			branches.set(name, dir);
			await world.call({ cwd: dir, ...(next() < 0.15 ? { alone: true } : {}), ...(other && next() < 0.3 ? { needs: [`#${other.place}`] } : {}) });
		}]),
		...[1, 2].map((): [string, () => Promise<void>] => ["a busload", async () => {
			await world.call({ do: "hold", role: "boss" });
			for (const shared of [true, true, false]) { const name = `fix/${branches.size}`, { dir } = world.branch(name, { [`f${files++}.txt`]: "x\n", ...(shared ? { "s.txt": `${files}\n` } : {}) }); branches.set(name, dir); await world.call({ cwd: dir }); }
			await world.call({ do: "go", role: "boss" });
		}]),
		["needs", async () => { const all = Object.values(world.state.entries).filter((x) => x.state === "ready"), e = one(all), other = one(all); if (e) await world.call({ cwd: branches.get(e.branch)!, needs: next() < 0.5 ? [] : [`#${other!.place}`] }); }],
		["newer head", async () => { const dir = one([...branches.values()]); if (!dir) return; if (world.remote) git(dir, "fetch", "-q", "origin"); try { git(dir, "merge", "-q", world.remote ? "origin/main" : "main"); } catch { return; } commit(dir, { [`f${files++}.txt`]: "y\n" }); await world.review(dir, one([{}, {}, {}, { ok: false }, { findings: [{ level: "P1", text: "wrong" }] }])); await world.call({ cwd: dir }); }],
		["the same call", async () => { const dir = one([...branches.values()]); if (!dir) return; await world.call({ cwd: dir }); const n = world.events.filter((e) => e.ev === "ready").length; await world.call({ cwd: dir }); assert.ok(world.events.filter((e) => e.ev === "ready").length <= n + 1); }],
		["second thoughts", async () => { const e = one(Object.values(world.state.entries).filter((x) => x.state === "ready")); if (!e) return; await world.review(branches.get(e.branch)!, { head: e.head, ok: false, child: "rev2" }); met("a review that turned bad"); }],
		["withdraw", () => world.call({ do: "withdraw" })],
		["push", async () => void world.push({ [`f${files++}.txt`]: "direct\n" })],
		["release", async () => void world.push({ "CHANGELOG.md": `# Changes\n\n${files++}\n` })],
		["push under a gate", async () => { if (!await gated()) return; world.push({ [`f${files++}.txt`]: "direct\n" }); free({ code: 0 }); }],
		...[1, 2].map((): [string, () => Promise<void>] => ["release under a gate", async () => { if (!await gated()) return; world.push({ "CHANGELOG.md": `# Changes\n\n${files++}\n` }); free({ code: 0 }); }]),
		["urgent under a gate", async () => { if (!await gated()) return; const name = `fix/${branches.size}`; branches.set(name, (await world.entry(name, { [`f${files++}.txt`]: "x\n" }, { urgent: "now" })).dir); }],
		...[1, 2].map((): [string, () => Promise<void>] => ["by hand", async () => { const all = Object.values(world.state.entries).filter((x) => x.state === "ready"), some = [one(all), ...(next() < 0.4 ? [one(all)] : [])]; if (all.length && world.hand(...some.map((e) => e.head))) hands.push(world.tip()); }]),
		["by hand under a gate", async () => { if (!await gated()) return; const all = Object.values(world.state.entries).filter((x) => x.state === "ready"), copy = world.state.join?.rounds.at(-1)?.head, head = copy && next() < 0.5 ? copy : all.length ? one(all).head : undefined; if (head && world.hand(head)) hands.push(world.tip()); if (next() < 0.5) free({ code: 0 }); }],
		["a repair of the base", async () => { const s = world.state; if (!broken(s.holds.lane)) return; const name = `fix/${branches.size}`, { dir } = world.branch(name, { [`f${files++}.txt`]: "repair\n" }); branches.set(name, dir); await world.call({ cwd: dir, urgent: "repairs main" }); met("an urgent repair"); }],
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
		sure = true;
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
	/** The base is red with one that somebody merged by hand, and the reader of an urgent one names both: that one gets off beside a blame, and the server is killed somewhere in it. */
	const besideBlame = async (): Promise<void> => {
		world.killAt = undefined;
		world.restart();
		forced = () => ({ code: 0 });
		sure = true;
		await world.call({ do: "go", role: "boss" });
		for (let i = 0; i < 4; i++) { free({ code: 0 }); await world.later(20 * MIN); }
		forced = undefined;
		if (world.state.holds.lane || world.state.join) return;
		steps.push("one gets off beside a blame");
		await world.call({ do: "hold", role: "boss" });
		const { head } = await world.entry("fix/by-hand", { [`f${files++}.txt`]: "x\n" });
		if (!world.hand(head)) return;
		hands.push(world.tip());
		blames = true;
		forced = () => ({ code: world.state.join?.entries.length === 0 ? 1 : 0 }); // the base's own tip
		await world.call({ do: "go", role: "boss" });
		await world.settle();
		let left = Math.floor(next() * 14);
		world.killAt = () => left-- === 0;
		const { dir } = world.branch("fix/now", { [`f${files++}.txt`]: "x\n" });
		await world.call({ cwd: dir, urgent: "now" });
		for (let i = 0; i < 4; i++) { await world.settle(); if (world.dead) { world.restart(); met("killed beside a blame"); } world.now += MIN; }
		blames = false;
		forced = undefined;
	};
	/** One that somebody merged by hand is red in its first check, and an urgent one waits. */
	const redByHand = async (): Promise<void> => {
		world.killAt = undefined;
		world.restart();
		sure = true;
		forced = (c) => (c === merge ? "real" : { code: 0 });
		await world.call({ do: "go", role: "boss" });
		for (let i = 0; i < 4; i++) { free({ code: 0 }); await world.later(20 * MIN); }
		if (!world.state.holds.lane && !world.state.join) {
			steps.push("a first check red by hand");
			forced = () => "held";
			const { dir, head } = world.branch("fix/red-by-hand", { [`f${files++}.txt`]: "x\n" });
			await world.call({ cwd: dir });
			await world.settle();
			const waits = world.running.includes("check") && world.hand(head);
			if (waits) hands.push(world.tip());
			forced = (c) => (c === merge ? "real" : { code: 0 });
			await world.call({ cwd: world.branch("fix/now-too", { [`f${files++}.txt`]: "x\n" }).dir, urgent: "now" });
			let n = 0;
			world.killAt = () => ++n > 100;
			if (waits) { world.release("check", { code: 1 }); met("a first check red by hand, an urgent one waiting"); }
			await world.settle();
			assert.ok(!world.dead, `it goes round, seed ${seed}: ${world.kinds().slice(-600)}`);
			world.killAt = undefined;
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
		await check(world, tips, hands, `seed ${seed}: ${steps.join(", ")}`);
	}
	if (merge) await lostUnderMerge(); else await besideBlame();
	await redByHand();
	// Whatever happened, once commands pass and time goes on every accepted entry reaches an end, or stands under a stop somebody was told of.
	world.killAt = undefined;
	sure = true;
	world.play = (command) => (command === merge ? "real" : { code: 0 });
	world.restart();
	for (let i = 0; i < 6; i++) { free({ code: 0 }); await world.later(20 * MIN); }
	await check(world, tips, hands, `seed ${seed}, at the end: ${steps.join(", ")}`);
	const s = world.state, stopped = s.holds.lane;
	idle(world, `seed ${seed}: ${steps.join(", ")}\n${world.kinds()}`);
	for (const kind of world.kinds().split(" ")) met(kind);
	for (const e of world.events) if (e.ev === "round") { if (e.moved) met("joined again on a moved base"); if (e.resolved.length) met("a conflict resolved"); }
	for (const e of world.events) if (e.ev === "merged" && e.entries.length > 1) met("several in one version");
	for (const e of Object.values(s.entries)) if (e.state === "merged" && e.needs?.length) met("merged after what it needs");
	for (const why of world.refused) met(/^Only files that conflict/.test(why) ? "a joiner refused" : "another refusal");
	for (const v of s.versions) { const r = world.events.findLast((e) => e.ev === "round" && e.join === v.join) as Round | undefined; if (r && !v.unchecked && v.commit !== r.head) met("merged over a release"); } // one that somebody merged by hand may have had no round
	if (s.versions.some((v, i) => v.unchecked && s.versions.slice(i).some((x) => !x.unchecked))) met("an unread base that passed");
	if (stopped?.why.tried) met("a stop that says what was tried");
	for (const e of world.events) if (e.ev === "verdict" && e.run && e.findings.some((f) => f.level === "P1" && !f.entry)) met("a fault no entry brought");
	for (const e of world.events) if (e.ev === "blame" && world.events.some((x) => x.ev === "back" && x.at === e.at && x.why.is === "read" && x.run === e.run)) met("one gets off beside a blame");
});

test("the random runs came by what they are for", () => {
	const often: Record<string, number> = { merged: 12, "back:red": 1, "back:guard": 1, "end:lost": 3, "end:notnow": 3, "killed in a join": 2, "joined again on a moved base": 1, "merged over a release": 1, "left:urgent": 1, "hold:base-red": 1, "back:conflict": 1, "back:read": 2, "run:joiner": 4, "several in one version": 4, "a conflict resolved": 1, "a joiner refused": 1, "merged after what it needs": 1, "read by a reader": 6, "a guard lost twice under a merge": 1, "merged by hand": 3, "an unread base that passed": 2, blame: 2, "one gets off beside a blame": 2, "killed beside a blame": 1, "a fault no entry brought": 2, "a first check red by hand, an urgent one waiting": 2 };
	assert.deepEqual(Object.entries(often).filter(([what, n]) => (reached.get(what) ?? 0) < n).map(([what]) => what), [], [...reached].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", "));
});

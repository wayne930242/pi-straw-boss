import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { HerdrRun } from "../src/herdr.ts";
import { MAIN_WAIT_MS } from "../src/openlimits.ts";
import { BRIEF_MAX } from "../src/ship/brief.ts";
import { HERE, type ShipEvent, type TabKind, tabSession } from "../src/ship/events.ts";
import type { Run } from "../src/ship/fold.ts";
import { type Ask, askFor, cameOf, QUIET_MS, SEAT, TABS } from "../src/ship/tabs.ts";
import { runDir } from "../src/ship/store.ts";
import { beganOf } from "../src/startof.ts";
import { digestOf } from "../src/trust/found.ts";
import { requestFile, trustDir, writeAtomic } from "../src/trust/files.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { FakeHerdr } from "./fakes.ts";
import { git, MIN, ShipWorld, write } from "./ship-world.ts";

// The reader, the joiner and the deployer in tabs of their own (docs/specs/2027-01-01-ship-registry.md, "The three short tabs"). Herdr is played, and the pi in a tab is what its extension leaves there: `here.json`.
// The slices that ask for an agent come later, so a test writes the `run` itself, as the record holds it, and starts a new server on it.

/** How the pi of a tab behaves: it comes and works, its process is gone, it never comes, or Herdr refuses to start it. */
type Pi = "works" | "gone" | "silent" | "refused" | "ended while it started";
class Tabs {
	readonly herdr: FakeHerdr;
	readonly w: ShipWorld;
	pi: Pi[] = [];
	/** Every pi that was started: its arguments, its folder and what its tab was given. */
	readonly started: { args: string[]; cwd: string; env: string[]; pane: string; session: string; run: string; brief: string }[] = [];
	slept = 0;
	onSleep: (() => void) | undefined;
	constructor(host?: { herdr: FakeHerdr; run: HerdrRun }) {
		this.herdr = host?.herdr ?? new FakeHerdr();
		const run = host?.run ?? this.herdr.runFor("");
		this.w = new ShipWorld({
			ship: { gate: ["check", "test"] }, play: (command) => (command === "test" ? "held" : { code: 0 }),
			tabs: {
				roles: "", mono: () => this.w.now, sleep: async (ms) => { this.slept += ms; this.onSleep?.(); await pause(0); },
				run: async (args, ms) => { const reply = await run(args, ms); if (args[0] === "tab" && args[1] === "create") this.#made.set(JSON.parse(reply).result.root_pane.pane_id, args); if (args[0] === "agent" && args[1] === "start") this.#start(args); return reply; },
			},
		});
		this.w.tabs.roles = join(this.w.dir, "roles");
		write(this.w.dir, { "roles/reviewer.md": readFileSync(new URL("../roles/reviewer.md", import.meta.url), "utf8"), "roles/tabs/joiner.md": "---\nname: joiner\ntools: read, bash, ship\n---\n\nYou join.\n", "roles/tabs/deployer.md": "You look.\n" });
	}
	#made = new Map<string, string[]>();
	#start(args: string[]): void {
		const pane = args[args.indexOf("--pane") + 1]!, made = this.#made.get(pane)!, env = made.flatMap((a, i) => (a === "--env" ? [made[i + 1]!] : [])), cwd = made[made.indexOf("--cwd") + 1]!, session = args[args.indexOf("--session-id") + 1]!, run = env.find((e) => e.startsWith("SB_SHIP_TAB="))!.slice(12), how = this.pi.shift() ?? "works";
		if (how === "refused") throw new Error("agent start failed: no such program");
		this.started.push({ args, cwd, env, pane, session, run, brief: readFileSync(join(run, "brief.md"), "utf8") });
		const at = this.herdr.panes.find((p) => p.pane_id === pane);
		if (at) at.agent_session = { value: `/s/2027-01-04_${session}.jsonl` };
		if (how !== "silent") writeFileSync(join(run, HERE), JSON.stringify(how === "works" ? { pid: process.pid, ...beganOf(process.pid) } : { pid: 2 ** 22 + 1 }));
		if (how === "ended while it started") throw new Error(`herdr agent start ${"with a long argument ".repeat(30)}: timed out`);
	}
	/** A join whose gate runs, with one reviewed entry. */
	async joined(): Promise<Ask> {
		await this.w.on();
		await this.w.entry("fix/one", { "one.txt": "1\n" }, { note: "mind the \n~~~\n cache" });
		await this.w.settle();
		const j = this.w.state.join!;
		return { kind: "read", of: j.id, head: j.rounds[0]!.head, step: "reads the joined head" };
	}
	/** What a later slice writes to ask for an agent, found by a new server. */
	ask(...asks: Ask[]): string[] {
		this.w.ship.close();
		const n = this.w.events.at(-1)!.n, bodies = asks.map(askFor);
		appendFileSync(join(this.w.home, "events.jsonl"), bodies.map((b, i) => `${JSON.stringify({ v: 1, n: n + 1 + i, at: this.w.now, by: "sb", ...b })}\n`).join(""));
		this.w.restart();
		return bodies.map((b) => (b as { run: string }).run);
	}
	/** Waits until it is so, and looks now and then: the jobs of the tabs run beside the lane and have it look as they end. */
	async until(so: () => boolean): Promise<void> { for (let i = 0; !so(); i++) { if (i === 5000) assert.fail(`never: ${so}\n${this.w.kinds()}\n${this.w.log.join("\n")}`); if (i % 25 === 0) await this.w.ship.look(); await pause(2); } }
	/** Some more looks, in which nothing may happen. */
	async still(): Promise<void> { for (let i = 0; i < 3; i++) { await this.w.ship.look(); await pause(20); } }
	says(session: string, call: object): ReturnType<ShipWorld["call"]> { return this.w.call({ role: "tab", session, ...call }); }
	runs(kind: TabKind = "read"): Run[] { return Object.values(this.w.state.runs).filter((r) => r.kind === kind); }
	/** The run folders that say there is a tab. */
	seats(): string[] { return Object.keys(this.w.state.runs).filter((run) => existsSync(join(runDir(this.w.home, run), SEAT))); }
	open(): string[] { return this.herdr.panes.filter((p) => this.started.some((s) => s.pane === p.pane_id)).map((p) => p.pane_id); }
	settings(name: string, value: unknown): void { write(dirname(this.w.stateDir), { [name]: JSON.stringify(value) }); }
}
let x: Tabs;
afterEach(() => x.w.close());
const arg = (args: string[], name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

test("with no workspace open it makes one for the main checkout, and the tab gets its folder, its role and its brief", async () => {
	x = new Tabs();
	const ask = await x.joined(), before = x.herdr.workspaces.length;
	const [run] = x.ask(ask);
	await x.until(() => x.started.length === 1);
	const made = x.herdr.calls.filter((c) => c[0] === "workspace" && c[1] === "create"), tab = x.started[0]!;
	assert.deepEqual([made.length, arg(made[0]!, "--cwd"), x.herdr.workspaces.length], [1, x.w.root, before + 1]);
	assert.deepEqual([tab.cwd, git(tab.cwd, "rev-parse", "HEAD"), tab.session], [join(x.w.worktrees, x.w.home.split("/").at(-1)!, "read"), ask.head, `ship-read-${run}`]);
	assert.deepEqual([tab.env.includes("STRAW_BOSS_ROLE=ship-reviewer"), arg(tab.args, "--tools")?.split(",").includes("ship"), tab.args.includes("--approve")], [true, true, false]);
	assert.match(readFileSync(arg(tab.args, "--append-system-prompt")!, "utf8"), /^\s*# Reviewer Agent/, "the role without its head");
	assert.ok(tab.brief.length <= BRIEF_MAX && tab.brief.includes(ask.head) && tab.brief.includes("ship {\"do\":\"verdict\""), tab.brief);
	const [, data] = tab.brief.split("\n~~~\n");
	assert.match(data!, /^#1 · "change fix\/one" · fix\/one · [0-9a-f]{7} · .*a review · note: "mind the +~~~ +cache"$/, "what others wrote stands between the marks, each on one line");
	x.w.live.push(tab.session);
	const shown = x.w.ship.views()[0]!.lane.join!;
	assert.deepEqual([shown.agents, shown.steps.find((s) => s.is === "read")?.state], [[{ session: tab.session, name: tab.session, is: "reader" }], "doing"], "the list shows who reads");
	await x.says(tab.session, { do: "verdict", ok: true });
	await x.until(() => x.seats().length === 0);
	assert.deepEqual([x.open(), x.herdr.workspaces.length], [[], before + 1], "the tab is closed, the workspace stays");
	x.ask({ ...ask, step: "once again" });
	await x.until(() => x.started.length === 2);
	assert.equal(x.herdr.workspaces.length, before + 1, "the next one opens in it");
});

test("the brief of a large join fits, and names the files that two entries touch", async () => {
	x = new Tabs();
	const ask = await x.joined(), { briefOf } = await import("../src/ship/brief.ts"), s = structuredClone(x.w.state), one = Object.values(s.entries)[0]!;
	for (let i = 2; i <= 40; i++) { s.entries[`e${i}`] = { ...one, id: `e${i}`, place: i, title: "a long title ".repeat(20), branch: `feat/${"long-".repeat(20)}${i}`, note: "n".repeat(190) }; s.join!.entries.push(`e${i}`); }
	const text = await briefOf(s, { ...ask, run: "r0", n: 999, at: 0 }, { name: "web", zh: true, log: () => "/log" });
	assert.ok(text.length <= BRIEF_MAX, String(text.length));
	assert.match(text, /Files that two entries touch: one\.txt \(#1 #2 #3/);
	assert.match(text, /#40/);
	assert.match(text, /Traditional Chinese/);
});

test("the model comes from the settings for subagents, and a second reader takes the next one for reviews", async () => {
	x = new Tabs();
	x.settings("herdr-agents/config.json", { models: { default: "acme/plain", agents: { reviewer: "acme/first" }, tasks: { review: ["acme/first", "acme/second"] } } });
	x.settings("trust.json", { [x.w.dir]: true, [join(x.w.dir, "elsewhere")]: false });
	x.pi = ["gone"];
	const ask = await x.joined();
	x.ask(ask);
	await x.until(() => x.started.length === 2);
	assert.deepEqual(x.started.map((s) => arg(s.args, "--model")), ["acme/first", "acme/second"]);
	assert.ok(x.started.every((s) => s.args.includes("--approve")), "his yes to the main checkout counts in its worktrees");
	x.ask({ ...ask, kind: "joiner", step: "a conflict" });
	await x.until(() => x.started.length === 3);
	assert.equal(arg(x.started[2]!.args, "--model"), "acme/plain");
});

test("a trust question waits for him: that time does not count", async () => {
	x = new Tabs();
	x.pi = ["silent"];
	const ask = await x.joined(), dir = trustDir(x.w.stateDir), id = "3f2a1b9c-0000-4000-8000-000000000000";
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	let asking = 0;
	x.onSleep = () => {
		const tab = x.started[0];
		if (!tab) return;
		if (!asking) { asking = x.slept; writeAtomic(dir, requestFile(id), { version: 1, id, pid: process.pid, ...beganOf(process.pid), herdr: "h", pane: tab.pane, role: "none", cwd: tab.cwd, at: Date.now(), found: [], digest: digestOf(tab.cwd, []) } as never); }
		if (x.slept - asking > 3 * MAIN_WAIT_MS) writeFileSync(join(tab.run, HERE), JSON.stringify({ pid: process.pid, ...beganOf(process.pid) }));
	};
	x.ask(ask);
	await x.until(() => x.started.length === 1 && existsSync(join(x.started[0]!.run, HERE)));
	await x.still();
	assert.deepEqual([x.started.length, x.runs().map((r) => r.end?.result)], [1, [undefined]]);
});

test("one verdict counts, and only from the tab's own session", async () => {
	x = new Tabs();
	const ask = await x.joined(), [run] = x.ask(ask), own = `ship-read-${run}`, bad = { do: "verdict", ok: false, findings: [{ level: "P1", text: "a.txt loses a line", entry: "#1" }, { level: "P3", text: "a typo" }] };
	await x.until(() => x.started.length === 1);
	const refused = async (session: string, call: object, why: RegExp) => { const n = x.w.events.length, r = await x.says(session, call); assert.equal(r.ok, false); assert.match((r as { error: string }).error, why); assert.equal(x.w.events.length, n, "nothing is written"); };
	for (const session of ["main-1", "ship-read-r000000000000", `ship-joiner-${run}`, `${own}x`]) await refused(session, bad, /Only the tab that sb opened/);
	await refused(own, { do: "gate" }, /no verb gate/);
	await refused(own, { do: "list" }, /no verb list/);
	await refused(own, { ...bad, findings: [{ level: "P1", text: "lost" }] }, /names no entry.*#1/);
	await refused(own, { ...bad, findings: [{ level: "P1", text: "lost", entry: "#7" }] }, /#7 is not in this/);
	await refused(own, { ...bad, ok: true }, /ok is true without a P0 or P1/);
	await refused(own, { do: "verdict" }, /ok is true without/);
	assert.equal((await x.says(own, bad)).ok, true);
	const entry = Object.keys(x.w.state.entries)[0], came = cameOf(x.w.state, ask);
	assert.ok(typeof came === "object" && came.verdict);
	assert.deepEqual([came.run, came.verdict.by, came.verdict.head, came.verdict.findings], [run, `session:${own}`, ask.head, [{ level: "P1", text: "a.txt loses a line", entry }, { level: "P3", text: "a typo" }]]);
	assert.equal((await x.says(own, { do: "verdict", ok: true })).ok, true, "the same tab again hears that it is done");
	await x.until(() => x.seats().length === 0);
	assert.deepEqual([x.open(), x.w.state.verdicts.filter((v) => v.run).length, x.started.length], [[], 1, 1], "closed, one verdict, no second tab");
	assert.deepEqual([x.w.running, x.w.state.entries[entry!]!.why?.is], [[], "read"], "the one at fault gets off, and the gate ends");
});

test("a joiner and a deployer end with one word, which names an entry where it must", async () => {
	x = new Tabs();
	const ask = await x.joined(), joiner: Ask = { ...ask, kind: "joiner", step: "a red gate" }, [run] = x.ask(joiner);
	await x.until(() => x.started.length === 1);
	assert.match(x.started[0]!.cwd, /\/ship$/);
	assert.match(x.started[0]!.brief, /You are here for: a red gate[^]*"do":"gate"/);
	assert.match(((await x.says(`ship-joiner-${run}`, { do: "back", why: "it breaks a" })) as { error: string }).error, /names no entry/);
	assert.match(((await x.says(`ship-joiner-${run}`, { do: "back", entry: "#1" })) as { error: string }).error, /say why/);
	await x.says(`ship-joiner-${run}`, { do: "back", entry: "#1", why: "it breaks a" });
	assert.deepEqual(cameOf(x.w.state, joiner), { run, word: { do: "back", entry: Object.keys(x.w.state.entries)[0], why: "it breaks a" } });
	const [second] = x.ask({ ...joiner, step: "a conflict" });
	await x.until(() => x.started.length === 2);
	assert.match(x.started[1]!.brief, /Before you a joiner said back #1/);
	assert.match(x.started[1]!.brief.split("\n~~~\n")[1]!, /- it breaks a/);
	write(x.started[1]!.cwd, { "a.txt": "half\n" });
	assert.match(((await x.says(`ship-joiner-${second}`, { do: "gate", cwd: x.started[1]!.cwd })) as { error: string }).error, /^Not committed: a\.txt/);
	git(x.started[1]!.cwd, "checkout", "-q", "a.txt");
	await x.says(`ship-joiner-${second}`, { do: "gate", cwd: x.started[1]!.cwd });
	assert.deepEqual(cameOf(x.w.state, { ...joiner, step: "a conflict" }), { run: second, word: { do: "gate", head: ask.head } });
	const gate = Object.values(x.w.state.runs).find((r) => r.kind === "gate")!, [third] = x.ask({ kind: "deployer", of: gate.run, head: ask.head, step: "a failed deploy" });
	await x.until(() => x.started.length === 3);
	await x.says(`ship-deployer-${third}`, { do: "hold", why: "the disk is full" });
	assert.deepEqual(x.w.state.runs[third!]!.end?.word, { do: "hold", why: "the disk is full" });
	await x.until(() => x.seats().length === 0);
});

for (const [how, pi, break_] of [
	["its pi is gone", "gone", () => {}],
	["its tab is gone", "works", () => { x.herdr.panes = x.herdr.panes.filter((p) => !x.started.some((s) => s.pane === p.pane_id)); }],
	["its pi never came", "silent", () => {}],
	["Herdr does not start it", "refused", () => {}],
	["it calls no tool for half an hour", "works", () => { x.w.now += 2 * MIN; }],
] as const) test(`a dead one is started once more, then it goes without a model: ${how}`, async () => {
	x = new Tabs();
	x.pi = [pi, pi];
	const ask = await x.joined();
	x.ask(ask);
	for (let i = 0; cameOf(x.w.state, ask) !== "nobody"; i++) { assert.ok(i < 2000 && cameOf(x.w.state, ask) === "working", x.w.kinds()); if (x.started.length > x.runs().filter((r) => r.end).length) { break_(); await x.w.ship.look(); } else if (i % 25 === 0) await x.w.ship.look(); await pause(2); }
	await x.until(() => x.seats().length === 0);
	await x.still();
	assert.deepEqual(x.runs().map((r) => r.end?.result), ["lost", "lost"]);
	assert.deepEqual(x.open(), [], "both tabs are closed");
	if (how.startsWith("it calls")) assert.match(x.runs()[0]!.end!.line!, /no tool call for 30 minutes/);
	assert.equal(x.w.running.length, 1, "the gate runs on");
	assert.match((await x.says(tabSession(x.runs()[1]!), { do: "verdict", ok: true }) as { error: string }).error, /This is over/);
});

test("one that came and ended while Herdr still started it did open; a start that failed says why", async () => {
	x = new Tabs();
	x.pi = ["ended while it started", "refused"];
	const ask = await x.joined();
	x.ask(ask);
	await x.until(() => cameOf(x.w.state, ask) === "nobody");
	const [first, second] = x.runs().map((r) => r.end!.line!);
	assert.equal(first, "its pi is gone");
	assert.match(second!, /^it did not open: .*no such program/);
});

test("one that calls tools lives on, however long, and a night asleep is no silence", async () => {
	x = new Tabs();
	const ask = await x.joined();
	x.ask(ask);
	await x.until(() => x.started.length === 1);
	await x.still();
	for (let i = 0; i < 20; i++) { x.w.now += 2 * MIN; utimesSync(join(x.started[0]!.run, HERE), i, i); await x.w.ship.look(); }
	for (let i = 0; i < 14; i++) { x.w.now += i === 7 ? 20 * QUIET_MS : 2 * MIN; await x.w.ship.look(); }
	assert.equal(cameOf(x.w.state, ask), "working");
	assert.equal(x.started.length, 1);
});

test("a deployer that goes on and on ends after an hour in all, since its target waits for it", async () => {
	x = new Tabs();
	const { head } = await x.joined(), gate = Object.values(x.w.state.runs).find((r) => r.kind === "gate")!, ask: Ask = { kind: "deployer", of: gate.run, head, step: "a failed deploy" };
	x.ask(ask);
	for (const n of [1, 2]) {
		await x.until(() => x.started.length === n);
		await x.still();
		for (let i = 0; i < 29; i++) { x.w.now += 2 * MIN; utimesSync(join(x.started[n - 1]!.run, HERE), i, i); await x.w.ship.look(); }
		assert.equal(x.started.length, n);
		for (let i = 0; i < 2; i++) { x.w.now += 2 * MIN; utimesSync(join(x.started[n - 1]!.run, HERE), 99 + i, 99 + i); await x.w.ship.look(); }
	}
	assert.equal(cameOf(x.w.state, ask), "nobody");
	assert.match(x.w.state.runs[x.started.at(-1)!.run.split("/").at(-1)!]!.end!.line!, /no answer within 60 minutes/);
});

test("Herdr that does not answer ends nobody, and a tab that does not close is closed later", async () => {
	x = new Tabs();
	const ask = await x.joined(), [run] = x.ask(ask);
	await x.until(() => x.started.length === 1);
	await x.still();
	x.herdr.failPanes = true;
	await x.still();
	assert.equal(cameOf(x.w.state, ask), "working");
	await x.says(`ship-read-${run}`, { do: "verdict", ok: true });
	await x.still();
	assert.equal(x.seats().length, 1);
	x.herdr.failPanes = false;
	await x.until(() => x.seats().length === 0);
	assert.deepEqual(x.open(), []);
});

test("a new server finds the tab that works, also one he moved, and opens no second one", async () => {
	x = new Tabs();
	const ask = await x.joined(), [run] = x.ask(ask);
	await x.until(() => x.started.length === 1);
	x.herdr.panes.find((p) => p.pane_id === x.started[0]!.pane)!.pane_id = "wB:p77";
	for (let i = 0; i < 3; i++) { x.w.restart(); await x.still(); }
	assert.deepEqual([x.started.length, cameOf(x.w.state, ask)], [1, "working"]);
	assert.equal((await x.says(`ship-read-${run}`, { do: "verdict", ok: true })).ok, true);
	await x.until(() => x.seats().length === 0);
	assert.ok(!x.herdr.panes.some((p) => p.pane_id === "wB:p77"), "and it closes that very tab");
});

test("a server killed between a tab and its note of it takes that tab away and opens one", async () => {
	x = new Tabs();
	const ask = await x.joined(), [run] = x.ask(ask), dir = join(x.w.worktrees, x.w.home.split("/").at(-1)!, "read");
	x.w.ship.close();
	mkdirSync(runDir(x.w.home, run!), { recursive: true });
	writeFileSync(join(runDir(x.w.home, run!), SEAT), "{}");
	for (const [tab, label, cwd] of [["wB:t50", `reader ${x.w.state.join!.version}`, dir], ["wB:t51", "his own", dir], ["wB:t52", `reader ${x.w.state.join!.version}`, "/w/other"]]) { x.herdr.addTab(tab!, label!, `${tab}p`, "shell"); Object.assign(x.herdr.pane(`${tab}p`), { cwd }); }
	x.w.restart();
	await x.until(() => x.started.length === 1);
	await x.still();
	assert.deepEqual([x.herdr.closed, x.started.length, x.seats()], [["wB:t50p"], 1, [run]]);
});

for (const at of ["run", "end:lost", "verdict", "end:ok"]) test(`killed after an event of a tab, the next server goes on rightly: ${at}`, async () => {
	x = new Tabs();
	x.pi = ["gone"];
	const ask = await x.joined(), done = () => typeof cameOf(x.w.state, ask) === "object" && x.seats().length === 0, mine = (e: ShipEvent) => e.ev === "verdict" || e.ev === "end" || (e.ev === "run" && e.kind === "read");
	x.ask(ask);
	let killed = 0;
	x.w.killAt = (e) => mine(e) && (e.ev === "end" ? `end:${e.result}` : e.ev) === at && ++killed > 0;
	await x.until(() => killed > 0 || x.started.length === 2);
	if (killed) x.w.restart();
	await x.until(() => x.started.length === 2);
	await x.says(tabSession(x.runs()[1]!), { do: "verdict", ok: true });
	if (at === "verdict" || at === "end:ok") x.w.restart();
	await x.until(done);
	await x.still();
	assert.deepEqual([killed, x.started.length, x.runs().map((r) => r.end?.result), x.w.state.verdicts.filter((v) => v.run).length, x.open()], [1, 2, ["lost", "ok"], 1, []]);
});

test("a verdict whose second line the crash cut off still ends its run", async () => {
	x = new Tabs();
	const ask = await x.joined(), [run] = x.ask(ask);
	await x.until(() => x.started.length === 1);
	await x.says(`ship-read-${run}`, { do: "verdict", ok: true });
	x.w.ship.close();
	const file = join(x.w.home, "events.jsonl"), lines = readFileSync(file, "utf8").split("\n").filter(Boolean), cut = lines.findIndex((l) => l.includes('"ev":"verdict"') && l.includes(run!)) + 1;
	writeFileSync(file, `${lines.slice(0, cut).join("\n")}\n{"v":1,`);
	x.w.restart();
	await x.until(() => x.seats().length === 0);
	assert.equal(typeof cameOf(x.w.state, ask), "object");
});

test("a tab whose join is over is closed without a word, and a reader of an older head is not opened", async () => {
	x = new Tabs();
	const ask = await x.joined(), old = { ...ask, head: x.w.tip() };
	x.ask(old, ask, { ...ask, kind: "joiner", step: "a conflict" });
	await x.until(() => x.started.length === 2);
	assert.deepEqual([x.runs().map((r) => r.end?.result), cameOf(x.w.state, old), cameOf(x.w.state, ask)], [["stopped", undefined], undefined, "working"]);
	assert.ok((await x.w.call({ do: "withdraw" })).ok);
	await x.until(() => !x.w.state.join && x.seats().length === 0);
	assert.deepEqual([x.runs()[1]!.end?.result, x.runs("joiner")[0]!.end?.result, x.open(), x.started.length], ["stopped", "stopped", [], 2]);
});

test("three at most on a computer, and never two in one folder", async () => {
	x = new Tabs();
	const ask = await x.joined(), e = Object.values(x.w.state.runs);
	const deploys = e.slice(0, 2).map((r): Ask => ({ kind: "deployer", of: r.run, head: ask.head, step: "a failed deploy" }));
	assert.equal(new Set(e.slice(0, 2).map((r) => r.of)).size, 2, "the guard step's entry and the join: two folders");
	x.ask(ask, { ...ask, step: "the same folder" }, { ...ask, kind: "joiner", step: "a conflict" }, ...deploys);
	await x.until(() => x.started.length === TABS);
	await x.still();
	const where = (s: { cwd: string }) => s.cwd.split("/").at(-1)!.replace(/-.*/, "");
	assert.deepEqual(x.started.map(where).sort(), ["deploy", "read", "ship"]);
	const say = (s: { session: string; cwd: string }) => x.says(s.session, s.session.includes("read") ? { do: "verdict", ok: true } : s.session.includes("joiner") ? { do: "gate", cwd: s.cwd } : { do: "again" });
	await say(x.started.find((s) => where(s) === "ship")!);
	await x.until(() => x.started.length === TABS + 1);
	assert.equal(where(x.started[3]!), "deploy", "a place, but the folder of the second reader is still taken");
	await say(x.started.find((s) => where(s) === "read")!);
	await x.until(() => x.started.length === TABS + 2);
	assert.equal(where(x.started[4]!), "read");
});

test("where ship is off, nothing opens", async () => {
	x = new Tabs();
	const at = x.w.branch("fix/one", { "one.txt": "1\n" });
	await x.w.call({ cwd: at.dir });
	x.ask({ kind: "deployer", of: "r000000000000", head: at.head, step: "a failed deploy" });
	const n = x.w.events.length;
	await x.still();
	assert.deepEqual([x.herdr.calls, x.w.events.length, x.seats()], [[], n, []]);
});

test("in a project that opens its mains in core a reader opens there too, and closes", async (t: TestContext) => {
	const f = await fixture(t, fakeCore), host = f.host();
	x = new Tabs({ herdr: f.h, run: host.run });
	const ask = await x.joined(), [run] = x.ask(ask);
	await x.until(() => x.started.length === 1);
	assert.match(x.started[0]!.pane, /^core:/);
	const row = [...f.server.rows.values()].find((r) => r.argv.includes(`ship-read-${run}`))!;
	assert.equal(row.cwd, x.started[0]!.cwd);
	x.w.restart();
	await x.still();
	assert.deepEqual([x.started.length, cameOf(x.w.state, ask)], [1, "working"]);
	await x.says(`ship-read-${run}`, { do: "verdict", ok: true });
	await x.until(() => x.seats().length === 0);
	assert.ok(!f.server.rows.has(row.id) || f.server.rows.get(row.id)!.ending || f.server.rows.get(row.id)!.state === "ended");
});

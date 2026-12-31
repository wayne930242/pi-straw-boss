import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Worker } from "node:worker_threads";
import { fakeClock } from "./fake-clock.ts";
import { StubClient } from "./intercom-fakes.ts";
import { TowerWorld } from "./tower-world.ts";
import { type Running, until } from "./server-world.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { headDir, readService } from "../src/server/towerstore.ts";
import { type Entry, updateMemory } from "../src/server/towermemory.ts";
import { panes, TOWER_LABEL } from "../src/herdr.ts";
import { hostFor } from "../src/hostpick.ts";
import { coreClient } from "../src/sbcore/client.ts";
import { fakeCore } from "./fake-core.ts";
import { poolKey, postItem } from "../src/pool/store.ts";
import { NoTowerYet } from "../src/server/poolbox.ts";
import { bob, TEAM_HEX } from "./link/holder-world.ts";

// A tower's standing pane closes between runs (the boss's order of 2026-11-28, 「只在有卡片等我時才留」; src/server/towerstow.ts): once no run is live, nothing waits to wake one, and no card waits for the boss, the
// pane closes (never the tab: Herdr drops the emptied tab itself) and the service goes on with no pane. The next event, the boss's word, a card, or an ensure-tower opens it again as the first open did.
// Against the fake Herdr of the tower world, with a prompt that is a test and short stow timers.

let world: TowerWorld;
const prompts: FakePrompt[] = [];
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.stowTimers = { intervalMs: 20, idleMs: 150 };
	// Herdr ends what ran in a pane it closes.
	world.herdr.onPanesGone = (ids) => prompts.filter((p) => ids.includes(p.pane)).forEach((p) => p.stop());
});
afterEach(async () => {
	for (const p of prompts.splice(0)) p.stop();
	await world.close();
});

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
/** Alpha with a main's pane in its first tab (`wA:p1`), and its tower; `alone`: the tower's pane is the workspace's only one. */
const setup = async (alone = false) => {
	if (!alone) world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const s = await world.start();
	await s.handle.ready;
	const ensured = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	return { s, pane: String(ensured.pane), tab: String(ensured.tab) };
};
const logged = (event: string, why?: string) => readFileSync(join(world.slot.dir, "server.log"), "utf8").split("\n").map((l) => l.split(" ")).some((w) => w.includes(event) && (!why || w.includes(`why=${why}`)));
const towerPane = () => world.herdr.panes.find((p) => p.tokens?.sb_role === "tower")?.pane_id;
const exit = (id: string) => world.live.delete(world.pis.get(id)!.pid);
const nthRun = async (n = 1) => {
	await until(() => world.pis.size >= n, `run ${n} to start`);
	const id = [...world.pis.keys()][n - 1]!;
	await until(() => readRun(world.slot, "wA", id)?.pid, "the run's pid to be recorded");
	return id;
};
/** The run's pi claims its run, takes every event it is offered, and ends with tower_done. */
const work = async (s: Running, id: string) => {
	const pi = world.pis.get(id)!;
	const got = await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` });
	assert.equal(got.ok, true, JSON.stringify(got));
	const token = String(got.token);
	for (;;) {
		const event = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string } | undefined;
		if (!event) break;
		assert.equal((await ask(s, { cmd: "run-taken", token, id: event.id })).ok, true);
	}
	assert.equal((await ask(s, { cmd: "run-done", token, note: "n" })).ok, true);
};
const card = (id: string, extra: Partial<Entry> = {}): Entry => ({ id, kind: "wait", text: `do ${id}`, by: "run", via: "run", at: new Date().toISOString(), run: "r1", for: "boss", state: "open", card: { type: "action", lang: "en", happened: "h", do: `do ${id}` }, ...extra });

/** The tower prompt as the server sees it: a process in the pane's foreground that polls (saying whether the boss has words on its line), and leaves when told to. */
class FakePrompt {
	draft = false;
	stopped = false;
	polls = 0;
	last: Reply | undefined;
	timer: ReturnType<typeof setInterval>;
	s: Running;
	pane: string;
	pid: number;
	constructor(s: Running, pane: string, pid = 6100 + prompts.length) {
		this.s = s;
		this.pane = pane;
		this.pid = pid;
		world.herdr.pane(pane).processes = [{ name: "node", argv0: "node", pid, cmdline: `node "/pkg/dist/server/cli.mjs" prompt --workspace wA --state-dir "/s"` }];
		this.timer = setInterval(() => void this.poll(), 20);
		prompts.push(this);
	}
	async poll() {
		if (this.stopped) return;
		this.last = await ask(this.s, { cmd: "prompt-poll", workspace: "wA", pid: this.pid, ...(this.draft ? { draft: true } : {}) }).catch(() => undefined);
		if (this.last?.ok) this.polls++;
		if (this.last?.leave || this.last?.gone) {
			this.stop();
			if (world.herdr.panes.some((p) => p.pane_id === this.pane)) (world.herdr.pane(this.pane).processes = [], world.herdr.dropStandin(this.pane));
			if (this.last?.leave) await ask(this.s, { cmd: "prompt-gone", workspace: "wA", pid: this.pid }).catch(() => {});
		}
	}
	stop() {
		this.stopped = true;
		clearInterval(this.timer);
	}
}
/**
 * The prompt the server typed into the pane comes up there (the server types it; the test is the program). `draft`: its line holds the boss's words from its first poll. Nothing is awaited after it starts: an idle pane may close
 * at the next look once the prompt polls, so a test that needs the pane to stay sets what keeps it first.
 */
const promptIn = async (s: Running, pane: string, typings = 1, draft = false) => {
	await until(() => world.herdr.typed.filter((t) => t.pane === pane).length >= typings, `the prompt to be typed into ${pane}`);
	const prompt = new FakePrompt(s, pane);
	prompt.draft = draft;
	return prompt;
};
const stowed = async (pane: string) => {
	await until(() => world.herdr.closed.includes(pane), `the standing pane ${pane} to close`);
	await until(() => readService(world.slot, "wA")?.pane === "", "the service to stand with no pane");
};

test("the pane stays while a pool item waits for this tower to launch its worker, and closes once the launch is refused", async () => {
	world.unattended = () => true;
	mkdirSync(join(world.env.HOME!, "project"), { recursive: true });
	const project = realpathSync.native(join(world.env.HOME!, "project"));
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ workers: { models: [] }, capacity: { budget: 8 } }));
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	(world.herdr.workspace("wA") as unknown as { worktree: unknown }).worktree = { checkout_path: project };
	const s = await world.start();
	await s.handle.ready;
	const pane = String((await ask(s, { cmd: "ensure-tower", workspace: "wA", cwd: project })).pane);
	const item = { ...postItem(world.stateDir, { project, task: { subject: "b" }, by: "boss", now: Date.now() }), from: { confirmed: Date.now() } };
	const launch = () => world.expose!.poolWorker!({ project, claim: { key: poolKey(project).key, item, id: item.id, n: 1, file: join(world.root, "c") }, brief: "b", label: "box", device: bob.id, team: TEAM_HEX, spec: { label: "b", branch: "b", points: 1 } } as never);
	const client = world.clients.filter((c) => c.sessionId === "sb-tower-wa").at(-1)! as unknown as { connected: boolean };
	client.connected = false;
	await assert.rejects(launch(), NoTowerYet);
	client.connected = true;
	const prompt = await promptIn(s, pane), from = prompt.polls;
	await until(() => prompt.polls > from + 30, "well past the idle time"); // 20 ms a poll against 150 ms
	assert.equal(world.herdr.closed.includes(pane), false, "it waits for the next try");
	await assert.rejects(launch(), (e) => !(e instanceof NoTowerYet));
	await stowed(pane);
});

test("a run that ends with no card waiting closes the standing pane, never its tab: the tab goes with its last pane, and the service, its identity and its token stay", async () => {
	const { s, pane, tab } = await setup();
	// No prompt polls before the run: only a polling prompt lets the pane close, so the run takes this one.
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "look at the build" });
	const id = await nthRun();
	assert.equal(world.pis.get(id)!.pane, pane);
	const typings = world.herdr.typed.filter((t) => t.pane === pane).length;
	assert.ok(!world.herdr.closed.includes(pane), "no close while the run is live");
	await work(s, id);
	exit(id);
	await until(() => readRun(world.slot, "wA", id)?.outcome === "done", "the run to end");
	// pi exited: Herdr clears the pane, and the prompt comes back before the pane closes.
	Object.assign(world.herdr.pane(pane), { agent: undefined, processes: [] });
	await promptIn(s, pane, typings + 1);
	await stowed(pane);
	assert.ok(!world.herdr.commands("tab", "close").length, "the tab is never closed: Herdr drops it with its last pane");
	assert.ok(!world.herdr.tabs.some((t) => t.tab_id === tab));
	assert.ok(world.herdr.panes.some((p) => p.pane_id === "wA:p1"), "the main's pane stays");
	assert.ok(world.herdr.workspaces.some((w) => w.workspace_id === "wA"));
	assert.equal(world.herdr.workspace("wA").tokens.tower, "sb-tower-wa", "the tower's token stays: mains still see a tower and call it");
	const identity = () => world.clients.filter((c) => c.sessionId === "sb-tower-wa").at(-1);
	await until(() => identity()?.isConnected() && identity()!.registered?.herdrPaneId === "", "the identity to stay registered, with no pane");
	assert.ok(logged("tower-stowed"));
	const status = await ask(s, { cmd: "status" });
	assert.ok(JSON.stringify(status).includes("sb-tower-wa"), "the tower is still a service of the server");
});

test("the next event opens the pane again as the first open does (a tab first, marked sb_role=tower), and its run starts there", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "one more thing" });
	const id = await nthRun();
	const fresh = world.pis.get(id)!.pane;
	assert.notEqual(fresh, pane);
	const made = world.herdr.panes.find((p) => p.pane_id === fresh)!;
	assert.equal(made.tokens?.sb_role, "tower");
	assert.equal(world.herdr.tabs.find((t) => t.tab_id === made.tab_id)?.label, TOWER_LABEL);
	assert.equal(world.herdr.tabs.filter((t) => t.workspace_id === "wA")[0]!.tab_id, made.tab_id, "the tower's tab is first again");
	assert.equal(readService(world.slot, "wA")?.pane, fresh);
	assert.ok(logged("tower-unstowed", "run"));
});

test("a card that appears while no pane exists opens the pane, and its row says the card waits; once it is answered and no run is live the pane closes again", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	updateMemory(world.slot, "wA", Date.now(), (m) => void m.entries.push(card("W1")));
	await until(() => towerPane(), "a standing pane for the card");
	const fresh = towerPane()!;
	assert.ok(logged("tower-unstowed", "cards"));
	await promptIn(s, fresh);
	await until(() => world.herdr.panes.find((p) => p.pane_id === fresh)?.standinMessage === "1 card waits", "the row to say the card waits");
	assert.equal(world.herdr.pane(fresh).agent_status, "blocked");
	assert.equal(world.pis.size, 0, "a card wakes no run");
	updateMemory(world.slot, "wA", Date.now(), (m) => void (m.entries.find((e) => e.id === "W1")!.state = "resolved"));
	await stowed(fresh);
});

test("an ensure-tower of a tower with no pane (a bare /boss tower, a promotion) opens its pane and answers it", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	const again = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.equal(again.ok, true, JSON.stringify(again));
	assert.notEqual(again.pane, pane);
	assert.equal(world.herdr.pane(String(again.pane)).tokens?.sb_role, "tower");
	assert.equal(again.opened, false, "the tower was there: only its pane is new");
	assert.ok(logged("tower-unstowed", "ensure"));
});

test("a teammate's message for a tower with no pane opens the pane first, and its ally run's pane is split off it", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	world.ally.add("m1", "a".repeat(26), "hello from afar");
	world.expose?.allyWaiting("sb-tower-wa");
	await nthRun();
	const [split] = world.herdr.commands("pane", "split");
	assert.equal(split![2], readService(world.slot, "wA")?.pane, "split off the new standing pane");
	assert.ok(logged("tower-unstowed", "ally"));
});

test("the pane stays while it is the workspace's last pane: closing it would close the workspace the tower's queue, memory and ledgers are kept under", async () => {
	const { s, pane } = await setup(true);
	await promptIn(s, pane);
	await until(() => logged("tower-stow-kept", "last"), "the keep to be logged");
	assert.ok(!world.herdr.closed.includes(pane));
	// Once another pane opens in the workspace, the pane closes.
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	await stowed(pane);
});

test("a main in core whose view is closed is no other pane of the workspace: the tower keeps the last one", async t => {
	const home = mkdtempSync(join(tmpdir(), "sb-stow-core-")), core = await fakeCore(home); t.after(() => core.close());
	const config = join(world.slot.dir, "config.json");
	writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), core: { home } }));
	await coreClient(home).request({ op: "open", id: "m1", key: "m1", argv: ["pi"], cwd: home, labels: { group: "wA" }, on_loss: "restore", resume: { argv: ["pi", "--session", "x"], cwd: home } });
	const { s, pane } = await setup(true);
	assert.ok((await panes(hostFor({ stateDir: world.slot.dir, run: world.herdr.runFor("") }).run, "wA")).some(p => p.pane_id === "core:m1"));
	await promptIn(s, pane);
	await until(() => logged("tower-stow-kept", "last"), "the keep to be logged");
	assert.ok(!world.herdr.closed.includes(pane));
	// Closed by hand it goes, and the main's view opens first.
	assert.equal((await ask(s, { cmd: "close-tower", workspace: "wA" })).ok, true);
	assert.ok(world.herdr.closed.includes(pane));
	assert.deepEqual(world.herdr.panes.map(p => p.tokens.sb_view), ["m1"]);
});

test("the pane stays while the boss has words on the prompt's line, and while a split of his shares its tab; it closes when both are gone", async () => {
	const { s, pane, tab } = await setup();
	const prompt = await promptIn(s, pane, 1, true);
	await until(() => logged("tower-stow-kept", "draft"), "the draft to keep the pane");
	world.herdr.addPane("wA:p9", tab, "shell");
	await until(() => logged("tower-stow-kept", "tab"), "the boss's split to keep the pane");
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== "wA:p9");
	prompt.draft = false;
	await stowed(pane);
});

test("a pane the boss took with Ctrl+D, or where he started pi by hand, is his: it never closes", async () => {
	const { s, pane, tab } = await setup();
	// A split of the boss's holds the pane while the prompt comes up and he takes the shell; then it goes.
	world.herdr.addPane("wA:p9", tab, "shell");
	const prompt = await promptIn(s, pane);
	await until(() => prompt.polls > 0 && logged("tower-stow-kept", "tab"), "the split to keep the pane");
	prompt.stop();
	assert.equal((await ask(s, { cmd: "prompt-leave", workspace: "wA", pid: prompt.pid })).ok, true);
	world.herdr.pane(pane).processes = [];
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== "wA:p9");
	await until(() => logged("tower-stow-kept", "parked"), "the park to keep the pane");
	Object.assign(world.herdr.pane(pane), { agent: "pi", processes: [{ argv0: "pi", name: "node", pid: 7999, cmdline: "node pi" }] });
	await until(() => logged("tower-stow-kept", "agent"), "the boss's own pi to keep the pane");
	assert.ok(!world.herdr.closed.includes(pane));
});

test("after a Herdr restart a tower with no pane is its workspace's again while the workspace keeps its label: its token is written again and its next event opens the pane there; a workspace under its id with another label is a stranger's", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	world.herdr.restart();
	world.takeovers.forEach((cb) => cb());
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the token to be written again");
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "after the restart" });
	const id = await nthRun();
	assert.equal(world.herdr.panes.find((p) => p.pane_id === world.pis.get(id)!.pane)?.workspace_id, "wA");
});

test("after a Herdr restart that numbered a workspace of the boss's under the tower's id, the tower makes no tab there: its service ends as a stranger's and nothing is marked", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	world.herdr.restart();
	world.herdr.workspace("wA").label = "Someone else's";
	world.takeovers.forEach((cb) => cb());
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "into the wrong workspace?" }).catch(() => undefined);
	await until(() => logged("tower-closed"), "the service to end");
	assert.equal(world.herdr.panes.filter((p) => p.workspace_id === "wA").length, 1, "no tab was made in the stranger's workspace");
	assert.equal(world.herdr.workspace("wA").tokens.tower, undefined, "and no token written there");
});

// Herdr answers the server's calls one by one, and the look at the towers' tabs and the look that closes idle panes ask side by side (every 2 s and every 3 s in the minute after a start): the record may move while a listing is on its way.
/** Holds the next call that begins with `call`: `answer` was read by Herdr and is on its way to the server, `ask` has not reached Herdr. */
const hold = (call: string, what: "answer" | "ask") => {
	let go!: () => void, take!: () => void;
	const gate = new Promise<void>((r) => (go = r)), taken = new Promise<void>((r) => (take = r));
	holds.push({ call, what, gate, take });
	return { taken, go };
};
const holds: { call: string; what: "answer" | "ask"; gate: Promise<void>; take: () => void }[] = [];
const slowHerdr = () => {
	const runFor = world.herdr.runFor.bind(world.herdr);
	world.herdr.runFor = (self) => {
		const run = runFor(self);
		return async (args) => {
			const at = holds.findIndex((h) => args.join(" ").startsWith(h.call)), held = at < 0 ? undefined : holds.splice(at, 1)[0];
			if (held?.what === "ask") (held.take(), await held.gate);
			const out = await run(args);
			if (held?.what === "answer") (held.take(), await held.gate);
			return out;
		};
	};
};
/** A look at every tower's tab has begun and ended since: the looks run one after the other. */
const looked = async () => {
	const before = world.herdr.commands("workspace", "list").length;
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: "wB:p99", workspace_id: "wB" });
	await until(() => world.herdr.commands("workspace", "list").length > before, "the next look at the tabs");
};
const towerStands = () => {
	const tokens = world.herdr.workspace("wA").tokens;
	assert.equal(tokens.sb_tower_quit, undefined, "no quit is written: it would turn the workspace's mains into chatters at once");
	assert.equal(tokens.tower, "sb-tower-wa");
	assert.ok(!logged("tower-closed"), "the service did not end");
	assert.ok(world.clients.some((c) => c.sessionId === "sb-tower-wa" && c.isConnected()), "the identity is registered");
};

for (const minute of [false, true]) test(`a pane list read before the idle close and heard ${minute ? "while it closes, in the minute after a start," : "after it"} ends no tower: its mains stay mains, and the next event opens the pane again`, async () => {
	slowHerdr();
	updateMemory(world.slot, "wA", Date.now(), (m) => void m.entries.push(card("W1"))); // a card keeps the pane until the test is ready
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const base = world.options();
	const s = await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, ...(minute ? { recoverMs: 1500 } : {}) } });
	await s.handle.ready;
	const pane = String((await ask(s, { cmd: "ensure-tower", workspace: "wA" })).pane);
	if (!minute) await until(() => !world.expose!.recovering(), "the minute after the start to end");
	await promptIn(s, pane);
	const list = hold("pane list --workspace wA", "answer");
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: "wB:p99", workspace_id: "wB" });
	await list.taken;
	const close = minute ? hold("pane close", "ask") : undefined;
	updateMemory(world.slot, "wA", Date.now(), (m) => void (m.entries.find((e) => e.id === "W1")!.state = "resolved"));
	if (close) {
		await close.taken;
		list.go();
		await looked();
		close.go();
		await until(() => world.herdr.closed.includes(pane), "the pane to close");
		await until(() => !world.expose!.recovering(), "the minute after the start to end");
	} else {
		await stowed(pane);
		list.go();
	}
	await looked();
	await looked();
	assert.ok(!logged("tower-found"), "the pane that was closing is not taken for one a restore brought back");
	assert.equal(readService(world.slot, "wA")?.pane, "");
	towerStands();
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "one more thing" });
	const id = await nthRun();
	assert.notEqual(world.pis.get(id)!.pane, pane);
});

for (const midway of [false, true]) test(`an ensure-tower whose pane list was read before the idle close and heard ${midway ? "while it closes" : "after it"} opens the pane again; it does not end the tower and make another`, async () => {
	slowHerdr();
	const { s, pane } = await setup();
	updateMemory(world.slot, "wA", Date.now(), (m) => void m.entries.push(card("W1")));
	await promptIn(s, pane);
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	await looked();
	const list = hold("pane list --workspace wA", "answer"), asked = ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await list.taken;
	const close = midway ? hold("pane close", "ask") : undefined;
	updateMemory(world.slot, "wA", Date.now(), (m) => void (m.entries.find((e) => e.id === "W1")!.state = "resolved"));
	await (close ? close.taken : stowed(pane));
	list.go();
	if (close) (await new Promise((r) => setTimeout(r, 60)), close.go()); // the ask goes on as far as it can before the close is done
	const again = await asked;
	assert.equal(again.ok, true, JSON.stringify(again));
	assert.notEqual(again.pane, pane);
	await until(() => world.herdr.closed.includes(pane), "the old pane to close");
	await looked();
	assert.equal(readService(world.slot, "wA")?.pane, again.pane, "the record on disk names the pane the ask was answered with");
	assert.equal(world.herdr.pane(String(again.pane)).tokens?.sb_role, "tower");
	towerStands();
});

test("a tower with no pane whose first read of Herdr fails at a server start waits and registers: no tab of a resident tower closed", async () => {
	const { s, pane } = await setup();
	await promptIn(s, pane);
	await stowed(pane);
	await s.handle.shutdown(0);
	await s.handle.done;
	world.herdr.failReads = true;
	const second = await world.start();
	await until(() => logged("tower-waiting"), "the service to wait for an answer");
	world.herdr.failReads = false;
	await until(() => world.clients.filter((c) => c.sessionId === "sb-tower-wa" && c.isConnected()).length || logged("tower-closed"), "the identity to register");
	towerStands();
	await second.handle.ready;
});

// A tab that is gone (its shell died, Herdr dropped it, the boss closed it by hand) takes the pane and nothing else: `close-tower` (the page's Quit tower) is what ends a tower.
const lostTab = (tab: string, pane: string) => {
	world.herdr.tabs = world.herdr.tabs.filter((t) => t.tab_id !== tab);
	world.herdr.panes = world.herdr.panes.filter((p) => p.tab_id !== tab);
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: pane, workspace_id: "wA" });
};
const quitWritten = () => world.herdr.calls.some((c) => c.some((w) => w.startsWith("sb_tower_quit=")));

test("a tower whose tab is lost goes on with no pane, demotes no main, and the next event opens its tab again", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { s, pane, tab } = await setup();
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	lostTab(tab, pane);
	await until(() => readService(world.slot, "wA")?.pane !== pane, "the look to find the tab gone");
	assert.equal(readService(world.slot, "wA")?.pane, "", "the service stays, with no pane");
	await until(() => world.clients.filter((c) => c.sessionId === "sb-tower-wa").at(-1)!.registered?.herdrPaneId === "", "the identity to register with no pane");
	towerStands();
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "still there?" });
	const id = await nthRun();
	assert.notEqual(world.pis.get(id)!.pane, pane);
	assert.ok(logged("tower-unstowed", "run"));
});

test("a tower pane closed beside a split of the boss's leaves him the tab, without the tower's glyph", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { pane, tab } = await setup();
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	world.herdr.addPane("wA:p9", tab, "shell");
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== pane);
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: pane, workspace_id: "wA" });
	await until(() => world.herdr.tabs.find((t) => t.tab_id === tab)?.label === "former tower", "the tab to lose the glyph that names a tower's seat");
	towerStands();
});

test("an ensure-tower that finds the tab gone before a look does opens it again, and never writes that the tower quit", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { s, pane, tab } = await setup();
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	await looked();
	world.herdr.tabs = world.herdr.tabs.filter((t) => t.tab_id !== tab);
	world.herdr.panes = world.herdr.panes.filter((p) => p.tab_id !== tab);
	const again = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.equal(again.ok, true, JSON.stringify(again));
	assert.notEqual(again.pane, pane);
	towerStands();
	assert.ok(!quitWritten(), "a guard that reads the token in between would turn the mains into chatters");
});

test("a tab lost under a live run ends that run, and its event is worked in a new tab", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { s, pane, tab } = await setup();
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "look at the build" });
	const id = await nthRun();
	exit(id);
	lostTab(tab, pane);
	const next = await nthRun(2);
	assert.notEqual(world.pis.get(next)!.pane, pane);
	assert.ok(readRun(world.slot, "wA", id)?.outcome, "the run in the lost tab ended");
	towerStands();
});

test("a tab that is lost again right after it was made is not made over and over: the event waits, and the tower stands", async () => {
	const clock = (world.towerClock = fakeClock());
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { s, pane, tab } = await setup();
	clock.advance(1000); // past the minute after the start (150 ms here)
	let broken = true;
	// Every tab made from here on closes at once, as with a shell that cannot start.
	const handle = world.herdr["handle"].bind(world.herdr);
	world.herdr["handle"] = (self: string, args: string[]) => {
		const out = handle(self, args);
		if (broken && args[0] === "tab" && args[1] === "create") {
			const made = (JSON.parse(out) as { result: { tab: { tab_id: string }; root_pane: { pane_id: string } } }).result;
			setTimeout(() => lostTab(made.tab.tab_id, made.root_pane.pane_id), 15);
		}
		return out;
	};
	const tabs = () => world.herdr.commands("tab", "create").length, before = tabs();
	lostTab(tab, pane);
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "still there?" });
	await until(() => readFileSync(join(world.slot.dir, "server.log"), "utf8").includes("againIn=60"), "the second loss to be told, with the wait");
	const after = tabs();
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "and now?" });
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(tabs(), after, "no tab more for now");
	assert.ok(after - before <= 2, `${after - before} tabs`);
	towerStands();
	assert.equal(world.expose!.runs.queue("wA").length, 2, "both events wait");
	broken = false;
	clock.advance(60_000);
	await nthRun();
	assert.equal(tabs(), after + 1, "a minute later the tab is made again, and they are worked");
});

// The first review of the lost tab (loss-F001 to F008): what a hold, a server start, an ask and Quit tower make of a service whose tab is lost or that is moving.
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const status = () => world.expose!.runs.status("wA");
const towerTabs = () => world.herdr.tabs.filter((t) => t.workspace_id === "wA" && t.label === TOWER_LABEL).map((t) => t.tab_id);
const identities = () => world.clients.filter((c) => c.sessionId === "sb-tower-wa" && c.connected);
const minuteOver = () => until(() => !world.expose!.recovering(), "the minute after the start to end");
const busyPane = () => Object.assign(new Error("herdr agent start failed"), { stderr: JSON.stringify({ error: { code: "agent_pane_busy", message: "agent target pane is not an available shell" } }) });
/** A tower whose pane never closes by itself, past the minute after the start. */
const standing = async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.shellPids = true;
	const got = await setup();
	await minuteOver();
	return got;
};
const untabbed = () => until(() => readService(world.slot, "wA")?.pane === "" && identities().some((c) => c.registered?.herdrPaneId === ""), "the service to stand with no pane");
/** The next leave of the tower's identity from the broker waits for `go`. */
const slowLeave = () => {
	let go!: () => void, take!: () => void;
	const gate = new Promise<void>((r) => (go = r)), begun = new Promise<void>((r) => (take = r));
	for (const c of identities()) {
		const leave = c.disconnect.bind(c);
		c.disconnect = async () => (take(), await gate, leave());
	}
	return { begun, go };
};
/** Quit tower came last: no service, no identity, no record, no tower tab, and it stays so. */
const towerQuit = async () => {
	await pause(300);
	assert.equal(readService(world.slot, "wA"), undefined, "no record");
	assert.equal(world.expose!.stateOf("wA"), undefined, "no service");
	assert.deepEqual(identities(), [], "no identity");
	assert.deepEqual(towerTabs(), [], "no tower tab");
	assert.equal(world.herdr.workspace("wA").tokens.tower, undefined);
	assert.notEqual(world.herdr.workspace("wA").tokens.sb_tower_quit, undefined, "the quit is on record");
};

// Three failed starts hold a tower; a pi of the boss's in the pane holds it at the first, so there is no start that fails only then.
for (const [what, foreground, starts] of [["a program of the boss's", { name: "vim", argv0: "vim", pid: 7777, cmdline: "vim x" }, 3], ["a nested shell, which no notice names,", { name: "bash", argv0: "bash", pid: 7777, cmdline: "bash" }, 3], ["a pi he started by hand", { name: "pi", argv0: "pi", pid: 7777, cmdline: "pi" }, 1]] as const) {
	for (const late of starts > 1 ? [false, true] : [false]) test(`loss-F001: a tower held because ${what} ran in the standing pane is held no longer once ${late ? "that tab is lost, also when the start that holds it fails only then" : "that tab is lost"}`, async () => {
		const { s, pane, tab } = await standing();
		const real = world.herdr.onAgentStart;
		world.herdr.pane(pane).processes = [foreground];
		let tries = 0;
		world.herdr.onAgentStart = () => {
			if (late && ++tries === starts) lostTab(tab, pane);
			if (tries >= starts) world.herdr.onAgentStart = real;
			throw busyPane();
		};
		await ask(s, { cmd: "tower-event", workspace: "wA", text: "look at the build" });
		if (!late) {
			await until(() => status()?.state === "held" && !status()?.run, "the service to be held");
			world.herdr.onAgentStart = real;
			lostTab(tab, pane);
		}
		const id = await nthRun();
		assert.notEqual(world.pis.get(id)!.pane, pane);
		assert.deepEqual(status()!.notices.filter((n) => n.id === "start" || n.id === "loop"), [], "no notice names a pane that is gone");
		towerStands();
	});
}

test("loss-F001: a hold for another reason stays when the tab is lost: a crash loop waits out its time", async () => {
	const { s, pane, tab } = await standing();
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "look at the build" });
	for (let n = 1; status()?.state !== "held"; n++) {
		const id = await nthRun(n), pi = world.pis.get(id)!;
		assert.equal((await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).ok, true);
		exit(id);
		await until(() => readRun(world.slot, "wA", id)?.outcome === "crashed", `run ${n} to end as a crash`);
		Object.assign(world.herdr.pane(pane), { agent: undefined, processes: [] });
	}
	const runs = world.pis.size, notices = status()!.notices.map((n) => n.id);
	assert.ok(notices.includes("loop"));
	lostTab(tab, pane);
	await untabbed();
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await pause(200);
	assert.equal(status()?.state, "held");
	assert.deepEqual(status()!.notices.map((n) => n.id), notices);
	assert.equal(world.pis.size, runs, "and no run starts");
});

/** The server stops, `down` happens, and the next one starts with a Herdr that does not answer until the tower waits for it. */
const restarted = async (s: Running, down: () => void, over: Record<string, unknown> = {}) => {
	await s.handle.shutdown(0);
	await s.handle.done;
	down();
	world.herdr.failReads = true;
	const base = world.options();
	const next = await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, ...over } });
	await until(() => logged("tower-waiting"), "the service to wait for an answer");
	world.herdr.failReads = false;
	return next;
};
const dropTab = (tab: string) => {
	world.herdr.tabs = world.herdr.tabs.filter((t) => t.tab_id !== tab);
	world.herdr.panes = world.herdr.panes.filter((p) => p.tab_id !== tab);
};

for (const back of [false, true]) test(`loss-F002: a server start whose first read of Herdr fails ends no tower whose tab ${back ? "is still being restored" : "was lost while the server was down"}`, async () => {
	const { s, pane, tab } = await standing();
	const t = world.herdr.tabs.find((x) => x.tab_id === tab)!, p = world.herdr.pane(pane);
	const next = await restarted(s, () => dropTab(tab), { recoverMs: back ? 2500 : 600 }); // the tab must be back within it, on a slow machine too
	if (back) {
		await until(() => identities().length || logged("tower-closed"), "the identity to register");
		(world.herdr.tabs.push(t), world.herdr.panes.push(p));
	}
	await until(() => !world.expose!.recovering(), "the minute after the start to end");
	await until(() => readService(world.slot, "wA")?.pane === (back ? pane : ""), "the look to decide");
	await until(() => identities().length === 1, "the identity to stand");
	towerStands();
	await next.handle.ready;
	await ask(next, { cmd: "tower-event", workspace: "wA", text: "still there?" });
	await nthRun();
});

test("loss-F002: a holder of the workspace whom no session list confirms is no resident that closed its tab", async () => {
	const { s, tab } = await standing();
	let lists = 0;
	await restarted(s, () => {
		dropTab(tab);
		world.herdr.workspace("wA").tokens.tower = "old-tower"; // left by a resident tower that is no more
	}, { sessions: async () => { if (lists++ < 3) throw new Error("pi-intercom is not connected"); return []; } });
	await minuteOver();
	await until(() => readService(world.slot, "wA")?.pane === "" || logged("tower-closed"), "the look to decide");
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the token to be the tower's again");
	towerStands();
});

test("loss-F002: a resident tower that quit with its tab ends the service only when the minute is over: a tab that comes back in it is followed", async () => {
	const { s, tab } = await standing();
	await s.handle.shutdown(0);
	await s.handle.done;
	world.herdr.workspace("wA").tokens.tower = "old-tower";
	world.sessions = [{ id: "old-tower", name: "tower · Alpha" }];
	const base = world.options();
	await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, recoverMs: 1500 } });
	await until(() => logged("tower-waiting"), "the service to wait for the resident");
	world.sessions = [];
	delete world.herdr.workspace("wA").tokens.tower;
	dropTab(tab);
	await pause(200);
	assert.ok(world.expose!.recovering());
	assert.ok(readService(world.slot, "wA"), "nothing ends in the minute");
	world.herdr.addTab("wA:t55", TOWER_LABEL, "wA:p55", "shell");
	await until(() => identities().length === 1 && world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the service to take the workspace");
	assert.equal(readService(world.slot, "wA")?.pane, "wA:p55");
	towerStands();
});

test("loss-F002: a live tower that steps back because Herdr did not answer is not ended for a tab lost meanwhile", async () => {
	world.refreshMs = 60;
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const base = world.options();
	const s = await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, recoverPollMs: 20 } });
	await s.handle.ready;
	const tab = String((await ask(s, { cmd: "ensure-tower", workspace: "wA" })).tab);
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the tower to stand");
	await minuteOver();
	await pause(60); // the looks of the minute after the start are over too: only the service itself asks for one
	world.herdr.failReads = true;
	await until(() => logged("tower-yield"), "the refresh to step back from a holder it cannot rule out");
	dropTab(tab);
	world.herdr.failReads = false;
	await until(() => readService(world.slot, "wA")?.pane === "" || logged("tower-closed"), "the look to decide");
	await until(() => identities().length === 1, "the identity to stand");
	towerStands();
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "still there?" });
	await nthRun();
});

for (const back of [true, false]) test(`loss-F003: an ensure-tower in the minute after a Herdr restart ${back ? "follows the tab Herdr restored under other ids" : "makes no tab while the tower's own may still come back, and it is followed when it does"}`, async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const base = world.options();
	const s = await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, recoverMs: 1000, recoverPollMs: 100_000 } });
	await s.handle.ready;
	const { tab } = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the tower to stand");
	dropTab(String(tab));
	world.herdr.restart(false);
	world.expose!.runs.herdrLost();
	const restored = () => world.herdr.addTab("wA:t55", TOWER_LABEL, "wA:p55", "shell");
	if (back) restored();
	const got = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.equal(got.ok, true, JSON.stringify(got));
	assert.deepEqual([got.id, got.opened, got.pane, got.tab], back ? ["sb-tower-wa", false, "wA:p55", "wA:t55"] : ["sb-tower-wa", false, "", ""]);
	if (!back) restored();
	world.takeovers.forEach((cb) => cb());
	await until(() => readService(world.slot, "wA")?.pane === "wA:p55" && world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the record to follow");
	assert.deepEqual(towerTabs(), ["wA:t55"], "one tower tab");
	assert.ok(!quitWritten());
	towerStands();
});

for (const [when, idle] of [["after its tab was lost", false], ["after the idle close", true]] as const) test(`loss-F004: an ensure-tower that comes while the identity leaves ${when} waits for it and opens one tab`, async () => {
	let got: { s: Running; pane: string; tab: string };
	if (idle) {
		updateMemory(world.slot, "wA", Date.now(), (m) => void m.entries.push(card("W1")));
		got = await setup();
		await minuteOver();
		await promptIn(got.s, got.pane);
	} else got = await standing();
	const { s, pane, tab } = got, before = world.herdr.commands("tab", "create").length, leave = slowLeave();
	if (idle) updateMemory(world.slot, "wA", Date.now(), (m) => void (m.entries.find((e) => e.id === "W1")!.state = "resolved"));
	else lostTab(tab, pane);
	await leave.begun;
	world.herdr.paneReportHook = () => pause(40);
	const asked = ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await Promise.race([until(() => world.herdr.commands("tab", "create").length > before, "a tab"), pause(100)]).catch(() => {});
	leave.go();
	const again = await asked;
	assert.equal(again.ok, true, JSON.stringify(again));
	assert.ok(again.pane, "the ask is answered with the pane");
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "one more thing" });
	const id = await nthRun();
	assert.equal(world.pis.get(id)!.pane, again.pane);
	assert.equal(readService(world.slot, "wA")?.pane, again.pane);
	assert.equal(world.herdr.commands("tab", "create").length, before + 1, "one tab");
	assert.deepEqual(towerTabs(), [again.tab]);
	towerStands();
});

test("loss-F004: an ensure-tower right after Quit tower waits until the old service has left, and its new tower stands", async () => {
	const { s } = await standing(), leave = slowLeave();
	const quit = ask(s, { cmd: "close-tower", workspace: "wA" });
	await leave.begun;
	const asked = ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await pause(100);
	leave.go();
	assert.equal((await quit).ok, true);
	const again = await asked;
	assert.equal(again.ok, true, JSON.stringify(again));
	await pause(200);
	assert.equal(readService(world.slot, "wA")?.pane, again.pane, "the end of the old service took nothing of the new one's");
	assert.equal(world.herdr.workspace("wA").tokens.tower, "sb-tower-wa");
	assert.equal(world.herdr.workspace("wA").tokens.sb_tower_quit, undefined);
	assert.deepEqual(towerTabs(), [again.tab]);
	assert.equal(identities().length, 1);
});

test("loss-F005: Quit tower while the identity of a lost tab leaves is not undone", async () => {
	const { s, pane, tab } = await standing(), leave = slowLeave();
	lostTab(tab, pane);
	await leave.begun;
	const quit = ask(s, { cmd: "close-tower", workspace: "wA" });
	await pause(50);
	leave.go();
	assert.equal((await quit).ok, true);
	await towerQuit();
});

for (const stage of ["is marked", "is given to the service"] as const) test(`loss-F005: Quit tower while a new tab ${stage} is not undone, and the tab goes`, async () => {
	const { s, pane, tab } = await standing();
	lostTab(tab, pane);
	await untabbed();
	const leave = slowLeave();
	let marked!: () => void, mark!: () => void;
	const marking = new Promise<void>((r) => (marked = r)), gate = new Promise<void>((r) => (mark = r));
	if (stage === "is marked") world.herdr.paneReportHook = () => (marked(), gate);
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "one more thing" });
	await (stage === "is marked" ? marking : leave.begun);
	const quit = ask(s, { cmd: "close-tower", workspace: "wA" });
	await pause(50);
	leave.go();
	assert.equal((await quit).ok, true);
	mark(); // the quit is over when the tab is ready: what is written now would bring the tower back at the next server start
	await towerQuit();
	assert.equal(world.pis.size, 0);
});

test("loss-F005: Quit tower whose own close of the pane is seen as a lost tab ends the service that went on without it", async () => {
	slowHerdr();
	const { s, pane } = await standing(), close = hold("pane close", "answer");
	const quit = ask(s, { cmd: "close-tower", workspace: "wA" });
	await close.taken;
	assert.ok(world.herdr.closed.includes(pane));
	await untabbed();
	close.go();
	assert.equal((await quit).ok, true);
	await towerQuit();
});

test("loss-F005: Quit tower wins over an ensure-tower under way, which makes no tower after it", async () => {
	slowHerdr();
	const { s, pane, tab } = await standing();
	await looked();
	dropTab(tab);
	const list = hold("pane list --workspace wA", "answer"), asked = ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await list.taken;
	assert.equal((await ask(s, { cmd: "close-tower", workspace: "wA" })).ok, true);
	list.go();
	const again = await asked;
	assert.equal(again.ok, false, JSON.stringify(again));
	assert.match(String(again.error), /closed/);
	assert.notEqual(again.pane, pane);
	await towerQuit();
});

test("loss-F005: a service whose runs are turned off while its identity leaves does not come back", async () => {
	world.refreshMs = 60;
	const { pane, tab } = await standing(), leave = slowLeave();
	lostTab(tab, pane);
	await leave.begun;
	world.setFlag(false);
	await until(() => logged("tower-retired"), "the service to retire");
	leave.go();
	await pause(200);
	assert.equal(world.expose!.stateOf("wA"), undefined);
	assert.deepEqual(identities(), []);
});

test("a resident tower that hands over its pane where the tower's own tab is lost seats the service there; no quit is written", async () => {
	const { s, tab } = await standing();
	await looked();
	dropTab(tab);
	world.herdr.addTab("wA:t5", "work", "wA:p5", "shell");
	const got = await ask(s, { cmd: "ensure-tower", workspace: "wA", pane: "wA:p5" });
	assert.equal(got.pane, "wA:p5", JSON.stringify(got));
	await until(() => identities().some((c) => c.registered?.herdrPaneId === "wA:p5"), "the identity to register with the pane");
	assert.equal(readService(world.slot, "wA")?.pane, "wA:p5");
	assert.deepEqual(towerTabs(), ["wA:t5"]);
	assert.ok(!quitWritten(), "a guard that reads the token in between would turn the mains into chatters");
	towerStands();
});

/** A tower whose tab was lost again right after it was made: no run, ally run or card makes one for a minute of the clock. */
const barredTower = async (wake: (s: Running) => unknown) => {
	const clock = (world.towerClock = fakeClock());
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	const { s, pane, tab } = await setup();
	clock.advance(1000); // past the minute after the start (150 ms here)
	const handle = world.herdr["handle"].bind(world.herdr);
	let broken = true;
	world.herdr["handle"] = (self: string, args: string[]) => {
		const out = handle(self, args);
		if (broken && args[0] === "tab" && args[1] === "create") {
			const made = (JSON.parse(out) as { result: { tab: { tab_id: string }; root_pane: { pane_id: string } } }).result;
			setTimeout(() => lostTab(made.tab.tab_id, made.root_pane.pane_id), 15);
		}
		return out;
	};
	lostTab(tab, pane);
	await wake(s);
	await until(() => readFileSync(join(world.slot.dir, "server.log"), "utf8").includes("againIn=60"), "the second loss to be told, with the wait");
	broken = false;
	return { s, clock, tabs: () => world.herdr.commands("tab", "create").length };
};

test("loss-F007: a teammate's message that met the wait of a tab lost twice gets its tab when the minute is over", async () => {
	const { clock, tabs } = await barredTower(() => (world.ally.add("m1", "a".repeat(26), "hello from afar"), world.expose!.allyWaiting("sb-tower-wa")));
	const before = tabs();
	await pause(300);
	assert.equal(tabs(), before, "no tab for now");
	clock.advance(60_000);
	await until(() => logged("run-start"), "the ally run to start");
	assert.equal(tabs(), before + 1);
	towerStands();
});

test("loss-F008: an ensure-tower does not wait out the minute of a tab lost twice", async () => {
	const { s, tabs } = await barredTower((r) => ask(r, { cmd: "tower-event", workspace: "wA", text: "still there?" }));
	const before = tabs(), again = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.ok(again.pane, JSON.stringify(again));
	assert.equal(tabs(), before + 1);
	await nthRun();
	towerStands();
});

// The review of that repair (loss2-F001 to F009).
/** Ends this process when its event loop stands still for 30 s: a loop that spins on microtasks lets no timer of the test run, its own time limit included. */
const spinWatch = (what: string) => {
	const beat = new Int32Array(new SharedArrayBuffer(4));
	const worker = new Worker(`const { workerData: { beat, what } } = require("node:worker_threads"); let last = -1, still = 0;
		setInterval(() => { const now = Atomics.load(beat, 0); still = now === last ? still + 1 : 0; last = now; if (still < 60) return; require("node:fs").writeSync(2, what + ": the event loop stood still for 30 s\\n"); process.kill(process.pid, "SIGKILL"); }, 500);`, { eval: true, workerData: { beat, what } });
	worker.unref();
	const timer = setInterval(() => Atomics.add(beat, 0, 1), 50);
	return () => (clearInterval(timer), void worker.terminate());
};
/** The next leave of `id` from the broker takes `ms`; resolves when it begins. */
const leaves = (id: string, ms: number) => new Promise<void>((begun) => {
	for (const c of world.clients.filter((x) => x.sessionId === id && x.connected)) {
		const leave = c.disconnect.bind(c);
		c.disconnect = async () => (begun(), await pause(ms), leave());
	}
});
const withTowers = async (over: Record<string, unknown>) => {
	const base = world.options();
	const s = await world.start({ ...base.options, pid: base.pid, client: base.client, towers: { ...base.options.towers, ...over } });
	await s.handle.ready;
	return s;
};

test("loss2-F001: closing the head while the look follows its tab ends it, and the server goes on", async () => {
	const watched = spinWatch("head-close");
	try {
		slowHerdr();
		const s = await withTowers({ recoverMs: 5000, recoverPollMs: 100_000 });
		const head = await world.expose!.head.ensure();
		await until(() => world.clients.some((c) => c.sessionId === "sb-head" && c.connected), "the head to register");
		// Herdr comes back with the crown tab under other ids.
		world.herdr.restart(false);
		for (const p of world.herdr.panes) if (p.pane_id === head.pane) (p.pane_id = `${head.workspace}:p77`, p.tab_id = `${head.workspace}:t77`);
		for (const t of world.herdr.tabs) if (t.tab_id === head.tab) t.tab_id = `${head.workspace}:t77`;
		world.expose!.runs.herdrLost();
		const leaving = leaves("sb-head", 300), list = hold(`pane list --workspace ${head.workspace}`, "answer");
		const closing = ask(s, { cmd: "head-close" });
		await list.taken;
		world.takeovers.forEach((cb) => cb());
		await leaving;
		list.go();
		assert.equal((await closing).ok, true);
		assert.equal(world.expose!.head.status(), undefined);
		assert.ok(!world.herdr.panes.some((p) => p.pane_id === `${head.workspace}:p77`), "the pane it moved to is closed");
	} finally {
		watched();
	}
});

test("loss2-F001: a server that stops while Quit tower waits for a moving service comes down", async () => {
	const watched = spinWatch("close-tower at a stop");
	try {
		const { s, pane, tab } = await standing();
		lostTab(tab, pane);
		await untabbed();
		const leave = slowLeave();
		await ask(s, { cmd: "tower-event", workspace: "wA", text: "one more thing" });
		await leave.begun;
		const quit = ask(s, { cmd: "close-tower", workspace: "wA" }).catch(() => undefined);
		await pause(30);
		const down = s.handle.shutdown(0);
		await pause(100);
		leave.go();
		await quit;
		await down;
		await s.handle.done;
		assert.equal(readService(world.slot, "wA"), undefined, "and the tower was quit: the next server adopts none");
	} finally {
		watched();
	}
});

/** A live resident tower of an older build holds the workspace from the server's start, in a tab of its own; the service waits, and its own tab is lost once the minute is over. */
const besideResident = async () => {
	const { s, pane, tab } = await standing();
	await s.handle.shutdown(0);
	await s.handle.done;
	world.herdr.workspace("wA").tokens.tower = "old-tower";
	world.sessions = [{ id: "old-tower", name: "tower · Alpha" }];
	world.herdr.addTab("wA:t8", TOWER_LABEL, "wA:p8", "pi");
	world.herdr.pane("wA:p8").tokens.sb_role = "tower";
	const next = await withTowers({});
	await until(() => logged("tower-waiting"), "the service to wait for the resident");
	await minuteOver();
	lostTab(tab, pane);
	await until(() => readService(world.slot, "wA")?.pane === "", "the look to find the tab gone");
	return next;
};

test("loss2-F002: an ensure-tower beside a live resident tower answers with the resident and makes no tab", async () => {
	const s = await besideResident(), before = world.herdr.commands("tab", "create").length;
	const got = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.deepEqual([got.ok, got.id, got.resident, got.live], [true, "old-tower", true, true], JSON.stringify(got));
	assert.equal(world.herdr.commands("tab", "create").length, before);
	assert.deepEqual(towerTabs(), ["wA:t8"]);
});

test("loss2-F003: a tower whose own tab was lost while it waited for a resident goes on when the resident leaves with its tab", async () => {
	await besideResident();
	world.sessions = [];
	dropTab("wA:t8");
	delete world.herdr.workspace("wA").tokens.tower;
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa" || logged("tower-closed"), "the service to take the workspace");
	assert.ok(!quitWritten());
	towerStands();
});

for (const [lang, words] of [["en", /being restored.*ask again in a moment/], ["zh-TW", /正在復原.*請稍後再試/]] as const) test(`loss2-F004: who asks to see the tower in the minute after a start, its tab not back, reads that it is being restored (${lang})`, async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const file = join(world.stateDir, "config.json");
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), locale: lang }));
	const s = await withTowers({ recoverMs: 1000 });
	const { tab, pane } = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await until(() => world.expose!.stateOf("wA") === "live", "the tower to stand");
	const view = { cmd: "ensure-tower", workspace: "wA", view: true }, sub = { cmd: "view-existing-tower", workspace: "wA", holder: "sb-tower-wa", view: true };
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the token");
	assert.equal((await ask(s, view)).tab, tab, "a tab that is there is shown");
	assert.equal((await ask(s, sub)).tab, tab);
	lostTab(String(tab), String(pane));
	for (const cmd of [view, sub]) {
		const got = await ask(s, cmd);
		assert.equal(got.ok, false, JSON.stringify(got));
		assert.match(String(got.error), words);
	}
	assert.equal((await ask(s, { cmd: "ensure-tower", workspace: "wA" })).ok, true, "an ask that wants only the tower still gets it");
	await until(() => readService(world.slot, "wA")?.pane === "", "the minute to end");
	const again = await ask(s, view);
	assert.ok(again.ok && again.tab && towerTabs().includes(String(again.tab)), JSON.stringify(again));
	towerStands();
});

/** The answer names the tower that stands, in a tab that is there. */
const answersStanding = async (got: Reply, not: unknown) => {
	assert.equal(got.ok, true, JSON.stringify(got));
	assert.notEqual(got.pane, not);
	await pause(200);
	assert.equal(world.expose!.stateOf("wA"), "live");
	assert.equal(readService(world.slot, "wA")?.pane, got.pane);
	assert.deepEqual(towerTabs(), [got.tab]);
	assert.equal(identities().length, 1);
	assert.equal(world.herdr.workspace("wA").tokens.sb_tower_quit, undefined);
};
for (const what of ["ask", "answer"] as const) test(`loss2-F005: an ensure-tower that comes while Quit tower closes the pane (${what === "ask" ? "before" : "after"} Herdr did) opens a new tower`, async () => {
	slowHerdr();
	const { s, pane } = await standing(), close = hold("pane close", what), quit = ask(s, { cmd: "close-tower", workspace: "wA" });
	await close.taken;
	const asked = ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await pause(100);
	close.go();
	assert.equal((await quit).ok, true);
	await answersStanding(await asked, pane);
});

test("loss2-F005: an ensure-tower after Quit tower opens anew and does not join the older one that waited for the registration, which fails", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const s = await withTowers({ registerMs: 3000 });
	await minuteOver();
	let go!: () => void;
	const gate = new Promise<void>((r) => (go = r)), connect = StubClient.prototype.connect;
	// As pi-intercom's client: a connection that is ended before it registered fails.
	StubClient.prototype.connect = async function (this: StubClient, ...args: Parameters<typeof connect>) { await gate; if (!this.connected) throw new Error("Connection closed before registration"); return connect.apply(this, args); };
	try {
		const older = ask(s, { cmd: "ensure-tower", workspace: "wA" });
		await until(() => readService(world.slot, "wA")?.pane, "the tab");
		const first = readService(world.slot, "wA")!.pane;
		assert.equal((await ask(s, { cmd: "close-tower", workspace: "wA" })).ok, true);
		const fresh = ask(s, { cmd: "ensure-tower", workspace: "wA" });
		await pause(50);
		go();
		const lost = await older;
		assert.equal(lost.ok, false, JSON.stringify(lost));
		assert.match(String(lost.error), /closed/);
		await answersStanding(await fresh, first);
	} finally {
		StubClient.prototype.connect = connect;
	}
});

test("loss2-F006: a head asked for while the end of the old one is under way keeps its record", async () => {
	slowHerdr();
	const s = await withTowers({});
	const head = await world.expose!.head.ensure();
	await until(() => world.clients.some((c) => c.sessionId === "sb-head" && c.connected), "the head to register");
	await minuteOver();
	await pause(100);
	const leaving = leaves("sb-head", 200), list = hold(`pane list --workspace ${head.workspace}`, "answer");
	world.herdr.tabs = world.herdr.tabs.filter((t) => t.tab_id !== head.tab);
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== head.pane);
	const asked = ask(s, { cmd: "head-open" });
	await list.taken;
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: head.pane, workspace_id: head.workspace });
	await leaving;
	list.go();
	const got = await asked;
	assert.equal(got.ok, true, JSON.stringify(got));
	await pause(300);
	assert.equal(world.expose!.head.status()?.workspace, got.workspace);
	assert.ok(existsSync(join(headDir(world.slot), "service.json")), "the next server start needs it");
});

test("loss2-F007: a service whose workspace closes while its identity leaves ends without another event", async () => {
	updateMemory(world.slot, "wA", Date.now(), (m) => void m.entries.push(card("W1")));
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const s = await withTowers({ recoverPollMs: 100_000 }), pane = String((await ask(s, { cmd: "ensure-tower", workspace: "wA" })).pane);
	await minuteOver();
	await pause(100);
	await promptIn(s, pane);
	const leave = slowLeave();
	updateMemory(world.slot, "wA", Date.now(), (m) => void (m.entries.find((e) => e.id === "W1")!.state = "resolved"));
	await leave.begun;
	await world.herdr.runFor("x")(["workspace", "close", "wA"]);
	world.herdr.emit("workspace.closed", "workspace_closed", { workspace_id: "wA" });
	await pause(100);
	leave.go();
	await until(() => !world.expose!.stateOf("wA") && !identities().length, "the service of the closed workspace to end");
	assert.equal(readService(world.slot, "wA"), undefined);
});

test("loss2-F008: a wake that met the wait of a tab lost twice makes no tab for a later tower", async () => {
	const { s, clock, tabs } = await barredTower((r) => ask(r, { cmd: "tower-event", workspace: "wA", text: "still there?" }));
	await pause(100);
	assert.equal((await ask(s, { cmd: "close-tower", workspace: "wA" })).ok, true);
	const got = await ask(s, { cmd: "ensure-tower", workspace: "wA" }), id = await nthRun();
	clock.advance(61_000);
	await work(s, id);
	exit(id);
	await until(() => readRun(world.slot, "wA", id)?.outcome, "the run to end");
	Object.assign(world.herdr.pane(String(got.pane)), { agent: undefined, processes: [] });
	const before = tabs();
	lostTab(String(got.tab), String(got.pane));
	await until(() => readService(world.slot, "wA")?.pane === "", "the look to find the tab gone");
	await pause(200);
	assert.equal(world.expose!.runs.queue("wA").length, 0);
	assert.equal(tabs(), before, "nothing waits for a tab");
});

test("loss2-F009: an ensure-tower in the minute after a Herdr restart ends no tower whose workspace was renamed, and its tab is followed", async () => {
	world.stowTimers = { intervalMs: 20, idleMs: 3_600_000 };
	world.herdr.addPane("wA:p1", "wA:t1", "shell");
	const s = await withTowers({ recoverMs: 1000, recoverPollMs: 100_000 });
	const { tab } = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	await until(() => world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the tower to stand");
	world.herdr.workspace("wA").label = "Alpha two";
	dropTab(String(tab));
	world.herdr.restart(false);
	world.expose!.runs.herdrLost();
	world.takeovers.forEach((cb) => cb());
	await pause(50);
	const got = await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	assert.deepEqual([got.ok, got.id, got.opened, got.pane], [true, "sb-tower-wa", false, ""], JSON.stringify(got));
	world.herdr.addTab("wA:t55", TOWER_LABEL, "wA:p55", "shell");
	world.herdr.emit("pane.closed", "pane_closed", { pane_id: "wB:p99", workspace_id: "wB" });
	await until(() => readService(world.slot, "wA")?.pane === "wA:p55" && world.herdr.workspace("wA").tokens.tower === "sb-tower-wa", "the record to follow");
	assert.deepEqual(towerTabs(), ["wA:t55"]);
	towerStands();
});

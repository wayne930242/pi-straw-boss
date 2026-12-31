import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { HerdrRun } from "../src/herdr.ts";
import { LinkStore } from "../src/link/store.ts";
import { poolKey, postItem } from "../src/pool/store.ts";
import { headFolder } from "../src/server/head.ts";
import type { ServerOptions } from "../src/server/main.ts";
import { NoTowerYet } from "../src/server/poolbox.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { herdrOperations } from "../src/terminal/herdr.ts";
import type { TerminalOperations } from "../src/terminal/operations.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { alice, bob, clientFor, rosterOf, TEAM_HEX, writeDevice, writeTeam } from "./link/holder-world.ts";
import { TEAM } from "./link/scenario.ts";
import { until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// Both routes update the same fake panes. Only the server's ordinary transport records a fallback.
class Terminal implements TerminalOperations {
	readonly calls: string[][] = [];
	readonly fake = herdrOperations(world.herdr.runFor("none"));
	async createWorkspace(cwd: string, label: string) {
		this.calls.push(["create", cwd, label]);
		return this.fake.createWorkspace(cwd, label);
	}
	async closeWorkspace(ws: string) {
		this.calls.push(["close workspace", ws]);
		await this.fake.closeWorkspace(ws);
		throw new Error("cleanup failed");
	}
	async splitPane(lead: string, cwd: string) {
		this.calls.push(["split", lead, cwd]);
		return this.fake.splitPane(lead, cwd);
	}
	async closePane(pane: string) {
		this.calls.push(["close pane", pane]);
		return this.fake.closePane(pane);
	}
}

let world: TowerWorld, terminal: Terminal, project: string;
const raw: { args: string[]; receiver: unknown }[] = [];
beforeEach(() => {
	world = new TowerWorld();
	world.env.LANG = "en_US.UTF-8";
	world.setFlag(true);
	const dir = join(world.env.HOME!, "project");
	mkdirSync(dir, { recursive: true });
	project = realpathSync.native(dir);
	terminal = new Terminal();
	raw.length = 0;
});
afterEach(() => world.close());

async function start(inject: boolean, over: Partial<ServerOptions> = {}) {
	const fake = world.herdr.runFor("none");
	const run: HerdrRun = async function(this: unknown, args) {
		if (/^(workspace (create|close)|pane (split|close))$/.test(args.slice(0, 2).join(" "))) raw.push({ args, receiver: this });
		return fake(args);
	};
	const options = { ...over, ...(inject ? { terminal } : {}), herdr: { run, events: world.herdr.events, api: world.herdr.api, watch: () => () => {} } };
	const server = await world.start(options);
	assert.ok(await server.handle.ready);
	return world.expose!;
}

async function takeFirstEvent(ws: string) {
	const { runs } = world.expose!;
	await until(() => world.pis.size, "pi launched");
	const [runId, pi] = [...world.pis][0]!;
	await until(() => readRun(world.slot, ws, runId)?.pid, "pid recorded");
	const claim = await runs.claim({ runId, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` });
	assert.ok("token" in claim);
	const { token } = claim, poll = await runs.poll({ token, idle: true });
	assert.ok("event" in poll && poll.event);
	assert.ok(runs.taken({ token, id: poll.event.id }).ok);
	return { token, pi, runId };
}

for (const inject of [false, true]) {
	const route = inject ? "injected terminal" : "default Herdr";
	test(`${route}: one server routes the ally split, run cleanup and standing pane close`, async () => {
		const towers = await start(inject), tower = await towers.ensure({ workspace: "wA" });
		world.ally.add("m1", "a".repeat(26), "hello");
		towers.allyWaiting(tower.id);
		const { token, pi, runId } = await takeFirstEvent(tower.workspace);
		assert.ok((await towers.runs.done({ token, note: "answered" })).ok);
		world.live.delete(pi.pid);
		await until(() => readRun(world.slot, tower.workspace, runId)?.outcome === "done", "ally run ended");
		await towers.close(tower.workspace);
		assert.deepEqual(world.herdr.closed, [pi.pane, tower.pane]);
		const split = world.herdr.commands("pane", "split")[0]!;
		assert.equal(split[2], tower.pane);
		if (inject) {
			assert.deepEqual(terminal.calls, [["split", tower.pane, split[split.indexOf("--cwd") + 1]], ["close pane", pi.pane], ["close pane", tower.pane]]);
			assert.deepEqual(raw.map(c => c.args), []);
		} else {
			assert.deepEqual(raw.map(c => c.args), [split, ["pane", "close", pi.pane], ["pane", "close", tower.pane]]);
			assert.equal(raw[0]!.receiver, undefined);
			assert.ok(raw[1]!.receiver && "settings" in Object(raw[1]!.receiver), "run cleanup calls its own options.run");
			assert.equal(raw[2]!.receiver, undefined, "tower close uses the captured runner");
		}
	});

	test(`${route}: head creation and failed marking use the same route and preserve the error`, async () => {
		const towers = await start(inject), failure = new Error("mark refused");
		world.herdr.paneReportHook = () => { throw failure; };
		await assert.rejects(towers.head.ensure(), e => e === failure);
		const [ws] = world.herdr.closed;
		assert.ok(ws);
		if (inject) {
			assert.deepEqual(terminal.calls, [["create", headFolder(world.env), "Head tower"], ["close workspace", ws]]);
			assert.deepEqual(raw.map(c => c.args), []);
		} else {
			assert.deepEqual(raw.map(c => c.args), [["workspace", "create", "--cwd", headFolder(world.env), "--label", "Head tower", "--no-focus"], ["workspace", "close", ws]]);
			assert.equal(raw[0]!.receiver, undefined);
			assert.equal(Object(raw[1]!.receiver).id, "sb-head");
		}
	});
}

test("a head run's workspace_open compensates a failed project mark through the server terminal", async () => {
	const towers = await start(true), head = await towers.head.event("open the project");
	const { token } = await takeFirstEvent(head.workspace);
	const failure = new Error("project mark refused");
	world.herdr.paneReportHook = () => { throw failure; };
	await assert.rejects(towers.runTool({ token, tool: "workspace_open", args: { project, why: "new work" } }), e => e === failure);
	const [ws] = world.herdr.closed;
	assert.ok(ws && ws !== head.workspace);
	assert.deepEqual(terminal.calls, [["create", headFolder(world.env), "Head tower"], ["create", project, "project"], ["close workspace", ws]]);
	assert.deepEqual(raw.map(c => c.args), []);
});

test("a pool worker with no tower asks the server terminal for its project workspace", async () => {
	world.unattended = () => true;
	const towers = await start(true);
	const item = postItem(world.stateDir, { project, task: { subject: "build" }, by: "boss", now: Date.now() });
	const claim = { key: poolKey(project).key, item, id: item.id, n: 1, file: join(world.root, "claim") };
	const open = (spec: object = {}) => towers.poolWorker({ project, claim, brief: "build", label: "box", device: bob.id, team: TEAM_HEX, spec: { label: "build", branch: "build", points: 1, ...spec } });
	const config = join(world.stateDir, "config.json"), before = existsSync(config) ? JSON.parse(readFileSync(config, "utf8")) : {};
	await assert.rejects(open(), /config\.json has no workers section/);
	await new Promise((done) => setTimeout(done, 200));
	assert.deepEqual(terminal.calls, [], "a box that takes no workers opens no tower for the item");
	writeFileSync(config, JSON.stringify({ ...before, workers: { models: [] }, capacity: { ...before.capacity, budget: 8 } }));
	await assert.rejects(open({ model: "no/such" }), /not in this box's workers\.models/);
	await assert.rejects(open({ points: 20 }), /this worker needs 20/);
	await new Promise((done) => setTimeout(done, 200));
	assert.deepEqual(terminal.calls, [], "nor for a model or points it cannot take");
	await assert.rejects(open(), NoTowerYet);
	await until(() => towers.status().some(row => row.label === "project" && row.state === "live"), "pool tower opened");
	assert.deepEqual(terminal.calls, [["create", project, "project"]]);
	assert.deepEqual(raw.map(c => c.args), []);
});

test("a pool worker waits for the live tower's connection", async () => {
	world.unattended = () => true;
	const towers = await start(true), tower = await towers.ensure({ workspace: "wA", cwd: "/w" });
	world.herdr.panes.push({ pane_id: "wA:p90", tab_id: "wA:t1", workspace_id: "wA", cwd: project } as (typeof world.herdr.panes)[number]);
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ workers: { models: [] }, capacity: { budget: 8 } }));
	const item = postItem(world.stateDir, { project, task: { subject: "build" }, by: "boss", now: Date.now() });
	const claim = { key: poolKey(project).key, item, id: item.id, n: 1, file: join(world.root, "claim") };
	const client = world.client(tower.id)!;
	client.connected = false;
	try {
		await assert.rejects(towers.poolWorker({ project, claim, brief: "build", label: "box", device: bob.id, team: TEAM_HEX, spec: { label: "build", branch: "build", points: 1 } }), NoTowerYet);
	} finally { client.connected = true; }
});

test("a tower made above the project takes its pool worker: the item waits for no second one", async () => {
	world.unattended = () => true;
	const towers = await start(true);
	await towers.ensure({ workspace: "wA", cwd: "/w" });
	world.herdr.panes.push({ pane_id: "wA:p90", tab_id: "wA:t1", workspace_id: "wA", cwd: project } as (typeof world.herdr.panes)[number]);
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ workers: { models: [] }, capacity: { budget: 8 } }));
	const item = postItem(world.stateDir, { project, task: { subject: "build" }, by: "boss", now: Date.now() });
	const claim = { key: poolKey(project).key, item, id: item.id, n: 1, file: join(world.root, "claim") }, calls = terminal.calls.length;
	// The fixture's project is no git checkout: the door got as far as its worktree, in the project's own folder.
	await assert.rejects(towers.poolWorker({ project, claim, brief: "build", label: "box", device: bob.id, team: TEAM_HEX, spec: { label: "build", branch: "build", points: 1 } }), (error: Error) => {
		assert.ok(!(error instanceof NoTowerYet), error.message);
		assert.match(error.message, /project/);
		return true;
	});
	assert.equal(terminal.calls.length, calls);
	const given = { ...claim, item: { ...item, from: { give: { name: "x" } } } } as unknown as typeof claim;
	await assert.rejects(towers.poolWorker({ project, claim: given, brief: "build", label: "box", device: bob.id, team: TEAM_HEX, spec: { label: "build", branch: "build", points: 1 } }), NoTowerYet, "a given item opens its main in the tower's own folder, so it takes no tower above the project");
});

test("the server's link holder opens an unattended project through the selected terminal", async () => {
	const relay = new FakeRelay(), store = new LinkStore(join(world.stateDir, "link")), entries = rosterOf();
	writeDevice(store, alice, "alice-mac");
	writeTeam(store, entries, alice);
	relay.addTeam(TEAM, [alice.id, bob.id], entries);
	const policy = JSON.stringify({ unattended: true, trust: { [bob.id]: "dispatch" }, teams: { [TEAM_HEX]: { project } } });
	const towers = await start(true, { link: { tickMs: 15, drainMs: 20, presenceMs: 40, relay: clientFor(relay), home: world.env.HOME!, policy: { read: () => policy, stat: () => ({ uid: 0, symlink: false }), writable: () => false, uid: 1000 } } });
	const now = Date.now();
	await store.withLock(() => store.putInbox({ v: 1, id: "aa".repeat(16), team: TEAM_HEX, from: bob.id, fromLabel: "bob-mac", fromShort: "bob", seq: 1, sentAt: now, received: now, fromWorkspace: "theirs", toWorkspace: "", replyExpected: true, text: "build it" }));
	await until(() => towers.status().some(row => row.label === "project" && row.state === "live"), "link tower opened");
	assert.deepEqual(terminal.calls, [["create", project, "project"]]);
	assert.deepEqual(raw.map(c => c.args), []);
});

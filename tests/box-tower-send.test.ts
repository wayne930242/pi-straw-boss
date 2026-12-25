import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { LinkHolder } from "../src/link/holder.ts";
import { type NetView, towerAt, towersFor } from "../src/link/routing.ts";
import { LinkStore } from "../src/link/store.ts";
import { bodyOf, fieldsOf } from "../src/header.ts";
import { readWaits } from "../src/server/linkwaits.ts";
import { startLinkWaits } from "../src/server/linkwaitsops.ts";
import { sendStanding } from "../src/server/standingsend.ts";
import { callControl } from "../src/server/socket.ts";
import { readQueue, readService } from "../src/server/towerstore.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { alice, bob, clientFor, config, netOf, rosterOf, writeDevice, writeTeam } from "./link/holder-world.ts";
import { TEAM } from "./link/scenario.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// A box main's wait, question and notice go out as the workspace's tower identity (docs/specs/2026-11-24-capacity.md, box mains). On a box `towerRuns.headless` is off and the tower's pane is stowed between runs, so the holder
// found no such tower and refused each with "Only the tower of a workspace bound to a team can send over Straw Link"; only the box's own tower heard. Red on 46c571ab: every case but the headless one.

let world: TowerWorld, root = "", project = "", relay: FakeRelay;
const holders: LinkHolder[] = [];
beforeEach(() => {
	world = new TowerWorld();
	root = realpathSync(mkdtempSync(join(tmpdir(), "psb-box-send-")));
	project = join(root, "project");
	mkdirSync(join(project, "alpha"), { recursive: true });
	world.herdr.workspace("wA").worktree = { checkout_path: join(project, "alpha") };
	relay = new FakeRelay();
	relay.addTeam(TEAM, [alice.id, bob.id], rosterOf(["bob"]));
});
afterEach(async () => {
	clearInterval(prompt);
	for (const h of holders.splice(0)) await h.stop();
	await world.close();
	rmSync(root, { recursive: true, force: true });
});

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const tower = () => world.client("sb-tower-wa")!;
const MAIN = { id: "main-1", name: "api main" };
const waitCall = (text: string, extra = " waits-on=abcdef waits-owner=work-on waits-what=\"merge\"", why = "blocked") => `[straw net from=api-main id=main-1 role=main workspace=Alpha kind=call_tower scope=tower to=x reply=none why=${why}${extra}] ${text}`;
const lines = (event: string) => { try { return readFileSync(join(world.stateDir, "server.log"), "utf8").split("\n").filter((l) => l.includes(` ${event} `)); } catch { return []; } };
const told = () => tower().sent.filter((m) => m.to === "main-1").map((m) => m.text);

/** The net as the box's link service reads it: the broker's sessions (the tower identity at its pane, when it has one), Herdr's panes, and what the tower service says it serves. */
const boxNet = async (): Promise<NetView> => {
	const pane = readService(world.slot, "wA")?.pane;
	return { ...netOf([]), sessions: [{ id: "sb-tower-wa", ...(pane ? { herdrLocation: { status: "ok", paneId: pane } } : {}) }] as never, panes: world.herdr.panes as never, workspaces: [{ workspace_id: "wA", label: "Alpha" }], served: world.expose!.servedTowers() };
};
const holder = (keys: typeof alice, name: string, net: () => Promise<NetView>) => {
	const store = new LinkStore(join(root, name), { alive: () => true });
	store.ensure();
	writeDevice(store, keys, `${name}-mac`);
	writeTeam(store, rosterOf(["bob"]), keys);
	const h = new LinkHolder({ runsOn: () => true, store, isHolder: () => true, config: config(project), net, relay: clientFor(relay), offer: () => {}, notify: () => {}, backoff: () => 5, drainMs: 20, presenceMs: 60_000, postWaitMs: 2000 });
	holders.push(h);
	return h;
};
const resolve = () => world.linkAnswers.set("device-resolve", (b) => (b.device === "abcdef" ? { ok: true, id: bob.id, short: "abcdef", label: "mac", team: "t1" } : { ok: false, error: "no such device" }));
/** The standing pane's prompt: it polls, and leaves when it is told to, so the idle pane may close (server-tower-stow.test.ts has the whole of it). */
let prompt: ReturnType<typeof setInterval> | undefined;
function promptIn(s: Running, pane: string) {
	const pid = 6200, body = { workspace: "wA", pid };
	world.herdr.pane(pane).processes = [{ name: "node", argv0: "node", pid, cmdline: `node "/pkg/dist/server/cli.mjs" prompt --workspace wA --state-dir "/s"` }];
	prompt = setInterval(() => void ask(s, { cmd: "prompt-poll", ...body }).then((r) => {
		if (!r.leave && !r.gone) return;
		clearInterval(prompt);
		if (world.herdr.panes.some((p) => p.pane_id === pane)) (world.herdr.pane(pane).processes = [], world.herdr.dropStandin(pane));
		return ask(s, { cmd: "prompt-gone", ...body });
	}).catch(() => undefined), 20);
}
async function box(headless: boolean, stowed: boolean) {
	world.setFlag(true, undefined, headless);
	if (stowed) world.stowTimers = { intervalMs: 20, idleMs: 60 };
	const s = await world.start();
	await s.handle.ready;
	world.herdr.addPane("wA:p1", "wA:t1").tokens = { sb_role: "main" };
	world.sessions.push({ ...MAIN, herdrLocation: { status: "ok", workspace: { id: "wA", label: "Alpha" }, paneId: "wA:p1" } as never });
	await ask(s, { cmd: "ensure-tower", workspace: "wA", view: false });
	if (stowed) {
		const pane = readService(world.slot, "wA")!.pane;
		await until(() => world.herdr.typed.some((t) => t.pane === pane), "the prompt to be typed");
		promptIn(s, pane);
		await until(() => readService(world.slot, "wA")?.pane === "", "the pane to be stowed");
	}
	resolve();
	const h = holder(alice, "a", boxNet);
	await h.start();
	world.linkAnswers.set("send", (b, from, served) => h.send({ fromSession: from, served, device: String(b.device), text: String(b.text), reply: b.reply === true, ...(b.wait ? { wait: b.wait as never } : {}) }) as never);
	return { s, h };
}
/** What the server itself tells the standing main of its delegate device (boxnotice.ts), as main.ts wires it; `h` sends it. */
function delegate(h: LinkHolder, o: { device?: string | undefined; online?: boolean } = {}) {
	const sent: Record<string, unknown>[] = [], device = "device" in o ? o.device : bob.id;
	const link = { holder: { resolveTeammate: (d: string) => h.resolveTeammate(d), deviceOnline: () => o.online ?? true, capsFor: () => [], deviceId: alice.id, deviceLabel: "box" }, config: () => ({ ...(device ? { delegate: { device } } : {}) }), request: (b: Record<string, unknown>, from: string, served?: boolean) => (sent.push(b), h.send({ fromSession: from, ...(served ? { served } : {}), device: String(b.device), text: String(b.text), reply: b.reply === true, wait: b.wait as never })) };
	const hub = startLinkWaits({ slot: world.slot, env: {}, now: Date.now, log: () => {}, run: (async () => "[]") as never, sessions: async () => [], towers: () => world.expose, link: () => link as never, stops: [], tickMs: false });
	return { sent, tell: (workspaces = ["wA"]) => hub.toDelegate("sb: 1 main of this unattended device: 1 stale.", "1 main of this unattended device: 1 stale", workspaces) };
}
/** The three things a box main sends: a wait through its tower, and a question and a notice for the standing main. */
async function all(h: LinkHolder) {
	tower().incoming(MAIN, { id: "w1", content: { text: waitCall("please merge") } } as never);
	await until(() => lines("tower-direct").length === 1, "the wait's line");
	assert.match(lines("tower-direct")[0]!, /kind=wait from=main-1 outcome=delivered/);
	assert.deepEqual(readQueue(world.slot, "wA"), [], "the box's own tower is not needed for it");
	const said: string[] = [];
	const deps = { now: Date.now, ws: "wA", identity: "sb-tower-wa", link: (b: Record<string, unknown>) => h.send({ fromSession: "sb-tower-wa", served: true, device: String(b.device), text: String(b.text), reply: b.reply === true }) as never, asks: { open: () => {} }, waits: { sent: () => "L9", newId: () => "a".repeat(32), handleOf: () => "h" }, log: (e: string) => void said.push(e) } as never;
	for (const kind of ["question", "notice"] as const) assert.match((await sendStanding(deps, { id: bob.id, short: "abcdef", label: "mac" }, kind, "the login is missing", "login", MAIN)).text, /went to/);
	assert.deepEqual(said, ["standing-sent", "standing-sent"]);
	const d = delegate(h);
	assert.equal(await d.tell(), undefined, "the server's own notice about its mains goes the same way");
	assert.deepEqual([d.sent[0]!.device, d.sent[0]!.reply, (d.sent[0]!.wait as { kind: string; what: string }).kind, (d.sent[0]!.wait as { what: string }).what], [bob.id, false, "notice", "1 main of this unattended device: 1 stale"]);
	assert.equal(await d.tell(["w-gone"]), undefined, "a main of a workspace with no tower: as another tower of the box");
}

test("a box tower whose pane is stowed (headless off, no run) sends a main's wait, question and notice", async () => {
	const { h } = await box(false, true);
	assert.equal(readService(world.slot, "wA")!.pane, "");
	await all(h);
});
test("a box tower whose standing pane rests sends them too, and so does one whose pane lost its marks", async () => {
	const { h } = await box(false, false);
	const pane = world.herdr.panes.find((p) => p.tokens?.sb_role === "tower")!;
	assert.ok(pane);
	await all(h);
	delete pane.tokens!.sb_role;
	assert.equal((await h.send({ fromSession: "sb-tower-wa", served: true, device: bob.id, text: "again", reply: false })).ok, true, "the server's own record of the identity stands");
	assert.match(String((await h.send({ fromSession: "sb-tower-wa", device: bob.id, text: "again", reply: false }) as Reply).error), /Only the tower/, "a session that only says it is that tower gains nothing");
});
test("a box tower with a run on, and a headless one, send them too", async () => {
	const { s, h } = await box(false, true);
	tower().incoming(MAIN, { id: "b1", content: { text: waitCall("the disk is full", "") } } as never);
	await until(() => world.pis.size === 1, "a run");
	assert.ok(s);
	await until(() => readService(world.slot, "wA")!.pane !== "", "its pane");
	assert.equal((await h.send({ fromSession: "sb-tower-wa", served: true, device: bob.id, text: "during the run", reply: false })).ok, true);
	assert.equal(await delegate(h).tell(), undefined);
});
test("headless on: as before", async () => {
	const { h } = await box(true, false);
	await all(h);
});

test("what arrives is routed by the panes as before: an identity that only sends takes no delivery", async () => {
	await box(false, true);
	const net = await boxNet();
	assert.deepEqual(world.expose!.servedTowers(), [{ id: "sb-tower-wa", workspace: "wA", cwd: join(project, "alpha"), sends: true }]);
	assert.deepEqual(towersFor(net, project), []);
	assert.deepEqual(towerAt(net, "sb-tower-wa", true), { cwd: join(project, "alpha"), workspace: "wA" });
	assert.equal(towerAt(net, "sb-tower-wa"), undefined);
});

test("a wait that could not be sent is kept and tried again: it goes once when the device answers, its raiser hears both, and a withdrawn one never goes", async () => {
	world.setFlag(true);
	const s = await world.start();
	await s.handle.ready;
	world.herdr.addPane("wA:p1", "wA:t1").tokens = { sb_role: "main" };
	world.sessions.push({ ...MAIN, herdrLocation: { status: "ok", workspace: { id: "wA", label: "Alpha" }, paneId: "wA:p1" } as never });
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	resolve();
	let up = false;
	world.linkAnswers.set("send", (b) => (up ? { ok: true, text: "Sent.", details: { team: "t1", device: bob.id, id: "e".repeat(32), asked: true, waited: b.wait !== undefined } } : { ok: false, error: "the relay is down" }));
	const sends = () => world.linkCalls.filter((c) => c.body.op === "send").map((c) => c.body.text);
	tower().incoming(MAIN, { id: "w1", content: { text: waitCall("please merge") } } as never);
	tower().incoming(MAIN, { id: "w2", content: { text: waitCall("please deploy", " waits-on=abcdef waits-what=\"deploy\"") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 2, "both with the tower, as before");
	const note = String(readQueue(world.slot, "wA")[0]!.note);
	assert.match(note, /the relay is down\. sb tries it again each minute for a day\./);
	assert.match(note, /tower_done .*without (?:a |an )?forward/);
	assert.match(note, /tower_reply .*event:.*other replies.*not stop/i);
	await until(() => told().length === 2, "the raiser told");
	assert.match(bodyOf(told()[0]!), /your wait has not gone yet: .*the relay is down/);
	await world.expose!.retryWaits();
	assert.deepEqual(readWaits(world.slot, "wA").entries, [], "still down: nothing recorded");
	up = true;
	await world.expose!.retryWaits();
	assert.deepEqual(readWaits(world.slot, "wA").entries.map((e) => [e.dir, e.what, e.raiser?.id]), [["out", "merge", "main-1"], ["out", "deploy", "main-1"]]);
	assert.match(bodyOf(told().at(-1)!), /Your wait L2 \(deploy\) went to mac \(abcdef\)/);
	assert.equal(fieldsOf(told().at(-1)!)?.kind, "link_wait_state");
	const count = sends().length;
	await world.expose!.retryWaits();
	assert.equal(sends().length, count, "once");
	up = false;
	tower().incoming(MAIN, { id: "w3", content: { text: waitCall("a third") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 3, "the third with the tower");
	tower().incoming(MAIN, { id: "c1", content: { text: waitCall("never mind", " waits-on=abcdef waits-cancel=yes", "milestone") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 4, "the withdrawal");
	up = true;
	const before = sends().length;
	await world.expose!.retryWaits();
	assert.equal(sends().length, before, "a withdrawn wait never goes");
});

test("a notice for the delegate that cannot go says why, so it is kept: no delegate named, its device offline, an unknown one, a relay that is down", async () => {
	const { h } = await box(false, true);
	assert.equal(await delegate(h, { device: undefined }).tell(), "the policy names no delegate");
	const off = delegate(h, { online: false });
	assert.match(String(await off.tell()), /is offline$/);
	assert.deepEqual(off.sent, []);
	assert.ok(await delegate(h, { device: "z".repeat(26) }).tell());
	await h.stop();
	assert.match(String(await delegate(h).tell()), /./);
});

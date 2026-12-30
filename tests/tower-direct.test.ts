import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { bodyOf, fieldsOf } from "../src/header.ts";
import { callControl } from "../src/server/socket.ts";
import { readQueue } from "../src/server/towerstore.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";
import { git } from "./train-car-rig.ts";
import { SHA_A, slip } from "./train-fixtures.ts";

// Tower direct (docs/specs/2026-12-02-tower-direct.md §1, §2): the sb server delivers by code a car slip to the project's integrator and a main's device wait to its device; the tower wakes only when code cannot,
// with sb's note on the same event. `towerRuns.direct: false` turns it all off.

let world: TowerWorld;
let dir = "";
const noted: { fwd: string; from: string; to: string[]; text: string }[] = [];
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.runTimers = { hold: 300 };
	noted.length = 0;
	dir = realpathSync(mkdtempSync(join(tmpdir(), "psb-direct-")));
	mkdirSync(join(dir, ".straw-boss"));
	mkdirSync(join(dir, ".git"));
	writeFileSync(join(dir, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project: "acme" }, apps: [{ name: "web", dir: "apps/web", integration: { base: "develop" } }, { name: "api", dir: "apps/api", integration: { base: "develop", budget: 8 } }] }));
	world.herdr.workspace("wA").worktree = { checkout_path: dir };
});
afterEach(async () => {
	await world.close();
	rmSync(dir, { recursive: true, force: true });
});

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const tower = () => world.client("sb-tower-wa")!;
const loc = (paneId: string) => ({ status: "ok", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "work" }, paneId });
const COORD = { id: "main-1", name: "docs-main" };
const callTower = (from: { id: string; name: string }, text: string, why = "shared", extra = "") => `[straw net from=${from.name} id=${from.id} role=main workspace=Alpha kind=call_tower scope=tower to=x reply=none why=${why}${extra}] ${text}`;
const good = slip({ coordinator: "main-1", accept: "none" });

async function started() {
	const s = await world.start({ towers: { ...world.options().options.towers, cars: { noteForward: (f: never) => void noted.push(f), noteTrain() {}, remoteOf: async () => undefined, appRemotesOf: async () => ({}), appNamesOf: async () => [] } as never } });
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	const orig = world.herdr.onAgentStart!;
	let n = 0;
	world.herdr.onAgentStart = (p, args) => {
		orig(p, args);
		if (args.includes("--sb-run")) return;
		const name = args[args.indexOf("--name") + 1]!;
		p.tokens.sb_role = "main";
		if (/^integ \S+$/.test(name)) p.tokens.sb_duty = "integrator";
		world.sessions.push({ id: `opened-${++n}`, name, herdrLocation: loc(p.pane_id) as never });
	};
	world.herdr.addPane("wA:p1", "wA:t1").tokens = { sb_role: "main" };
	world.sessions.push({ ...COORD, herdrLocation: loc("wA:p1") as never });
	return s;
}
/** An integrator that already runs: door-opened (`integ:acme`) or one of the project's own (no marker: the door forwards as before). */
const integrator = (id: string, pane: string, byDoor: boolean) => {
	world.herdr.addTab(`wA:t${pane.slice(4)}`, "integ", pane);
	Object.assign(world.herdr.pane(pane).tokens, { sb_role: "main", sb_duty: "integrator", ...(byDoor ? { sb_opened_by: "integ:acme" } : {}) });
	Object.assign(world.herdr.pane(pane), { cwd: dir });
	world.sessions.push({ id, name: byDoor ? "integ acme" : `integ-own-${id}`, herdrLocation: loc(pane) as never });
};
const logLines = (event: string) => { try { return readFileSync(join(world.stateDir, "server.log"), "utf8").split("\n").filter((l) => l.includes(` ${event} `)); } catch { return []; } };
const sentTo = (id: string) => tower().sent.filter((m) => m.to === id).map((m) => m.text);
const runs = () => [...world.pis.keys()].filter((k) => /^[0-9a-f]{16}$/.test(k));
const fwdOf = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 16);

test("a car slip goes by code to the live integrator, stamped with its sender; the car book holds the forward, the sender hears it, and no run starts", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	const written = `${good}\nthen: close T-15\ntodo: t_k7wrx2jzfq`; // the last two lines are for the car book alone
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, written) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /kind=slip from=main-1 outcome=delivered/);
	const forward = sentTo("integ-1").at(-1)!, f = fieldsOf(forward)!;
	assert.deepEqual([f.kind, f.fwd, f["fwd-from"]], ["tower_reply", fwdOf("m1"), "main-1"]);
	assert.equal(bodyOf(forward), good);
	assert.deepEqual(noted.map((n) => [n.fwd, n.from, n.to, n.text]), [[fwdOf("m1"), "main-1", ["integ-1"], written]]);
	await until(() => sentTo("main-1").length === 1, "the sender's line");
	assert.match(bodyOf(sentTo("main-1")[0]!), /your car slip went to integ acme \(session integ-1\) as it came.*No tower run woke/);
	await until(() => tower().receipts.some((r) => r.messageId === "m1"), "the receipt");
	assert.deepEqual(readQueue(world.slot, "wA"), []);
	assert.deepEqual(runs(), []);
});

test("no integrator runs: the door opens one and the slip goes to it, with no run", async () => {
	await started();
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /outcome=delivered/);
	assert.equal(bodyOf(sentTo("opened-1").at(-1)!), good);
	assert.deepEqual(runs(), []);
});

test("a bad slip goes straight back to its sender with every reason: risk at another head, a uat: line, a coordinator that is not the sender; nothing forwarded, no run", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	const bad = slip({ car: "api", coordinator: "main-7", accept: "none", uat: "/r/u.json", risk: `light @ ${"9".repeat(40)} | scope: web form | signals: one` });
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, bad) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /kind=slip from=main-1 outcome=refused/);
	await until(() => sentTo("main-1").length === 1, "the refusal");
	const line = bodyOf(sentTo("main-1")[0]!);
	assert.match(line, /risk @ 9{40} differs from slip head a{40}/);
	assert.match(line, /uat:/);
	assert.match(line, /names coordinator main-7, but main-1 sent it/);
	assert.equal(fieldsOf(sentTo("main-1")[0]!)?.kind, "tower_reply");
	assert.equal(sentTo("integ-1").length, 0);
	assert.deepEqual(noted, []);
	assert.deepEqual(runs(), []);
	assert.equal(SHA_A, "a".repeat(40));
});

test("the project keeps integrators of its own (ForwardAsBefore): the tower wakes once, with the slip and the door's words on one event", async () => {
	await started();
	integrator("own-1", "wA:p9", false);
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	const e = readQueue(world.slot, "wA")[0]!;
	assert.match(String(e.note), /already runs an integrator of its own/);
	assert.equal(bodyOf(e.text), good);
	assert.match(logLines("tower-direct")[0]!, /outcome=fallback/);
	assert.equal(sentTo("own-1").length, 0);
	await until(() => runs().length === 1, "one run");
});

test("towerRuns.direct false: a car slip is queued for the tower as before", async () => {
	world.setDirect(false);
	await started();
	integrator("integ-1", "wA:p9", true);
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "the event");
	assert.equal(readQueue(world.slot, "wA")[0]!.note, undefined);
	assert.deepEqual(logLines("tower-direct"), []);
	assert.equal(sentTo("integ-1").length, 0);
});

test("a retry of a slip under the same id is delivered once", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	const m = { id: "m1", content: { text: callTower(COORD, good) } } as never;
	tower().incoming(COORD, m);
	tower().incoming(COORD, m);
	await until(() => logLines("tower-direct").length >= 1, "the direct line");
	tower().incoming(COORD, { id: "m1~r1", content: { text: callTower(COORD, good) } } as never);
	await until(() => sentTo("main-1").length >= 1, "the sender's line");
	await new Promise((r) => setImmediate(r));
	assert.equal(sentTo("integ-1").filter((t) => fieldsOf(t)?.fwd).length, 1);
	assert.equal(noted.length, 1);
});

// --- device waits (§2) -----------------------------------------------------------------------------------------------------------------------------------------------------------

const DEV = "d".repeat(26);
const waitsCall = (text: string, extra = " waits-on=abcdef waits-owner=work-on waits-what=\"merge !13\"") => callTower(COORD, text, "blocked", extra);
const resolveAs = () => world.linkAnswers.set("device-resolve", (b) => (b.device === "abcdef" ? { ok: true, id: DEV, short: "abcdef", label: "mac", team: "t1" } : { ok: false, error: `no device ${String(b.device)}` }));
const sendOk = () => world.linkAnswers.set("send", (b) => ({ ok: true, text: "Sent.", details: { team: "t1", device: DEV, id: "e".repeat(32), asked: b.awaitsReply !== undefined, waited: b.wait !== undefined } }));

test("a local waitsOn call goes by code: an L<n> with raiser, owner, what and the derived event, a link send with the wait and the main's own words, the raiser told, and no run", async () => {
	await started();
	resolveAs();
	sendOk();
	tower().incoming(COORD, { id: "w1", content: { text: waitsCall("please merge !13 for the box main") } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /kind=wait from=main-1 outcome=delivered/);
	const body = world.linkCalls.find((c) => c.body.op === "send")!.body;
	assert.deepEqual([body.device, body.text, body.reply], [DEV, "please merge !13 for the box main", true]);
	const wait = body.wait as { owner: string; what: string };
	assert.deepEqual([wait.owner, wait.what], ["work-on", "merge !13"]);
	const { readWaits } = await import("../src/server/linkwaits.ts");
	assert.deepEqual(readWaits(world.slot, "wA").entries.map((e) => [e.dir, e.state, e.raiser?.id, e.owner, e.what, e.event]), [["out", "open", "main-1", "work-on", "merge !13", fwdOf("w1")]]);
	await until(() => sentTo("main-1").length === 1, "the raiser told");
	assert.match(bodyOf(sentTo("main-1")[0]!), /Your wait L1 \(merge !13\) went to mac \(abcdef\)/);
	assert.equal(fieldsOf(sentTo("main-1")[0]!)?.kind, "link_wait_state");
	assert.equal(tower().sent.find((m) => m.to === "main-1")!.noWake, true, "B1: where the wait went is a note on the raiser's next turn, not a wake");
	await until(() => tower().receipts.some((r) => r.messageId === "w1"), "the receipt");
	assert.deepEqual(readQueue(world.slot, "wA"), []);
	assert.deepEqual(runs(), []);
});

test("a wait on a device that does not resolve, or whose send fails, goes to the tower once with sb's note", async () => {
	await started();
	tower().incoming(COORD, { id: "w1", content: { text: waitsCall("please merge") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /could not send this wait itself: .*no holder in this world/);
	resolveAs();
	world.linkAnswers.set("send", () => ({ ok: false, error: "the box is offline" }));
	tower().incoming(COORD, { id: "w2", content: { text: waitsCall("please merge again") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 2, "the second event");
	assert.match(String(readQueue(world.slot, "wA")[1]!.note), /the box is offline/);
	assert.deepEqual(logLines("tower-direct").map((l) => /outcome=(\w+)/.exec(l)![1]), ["fallback", "fallback"]);
});

test("a withdrawn wait (waits-cancel=yes) is recorded as a milestone and wakes nothing", async () => {
	await started();
	tower().incoming(COORD, { id: "c1", content: { text: callTower(COORD, "withdrawn: merged it myself", "milestone", " waits-on=abcdef waits-cancel=yes") } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /kind=cancel from=main-1 outcome=delivered/);
	const { readBook } = await import("../src/server/logbook.ts");
	assert.deepEqual(readBook(world.stateDir, Date.now()).entries.map((e) => [e.kind, e.from.id]), [["milestone", "main-1"]]);
	assert.deepEqual(readQueue(world.slot, "wA"), []);
	assert.deepEqual(runs(), []);
});

test("towerRuns.direct false: a waitsOn call and a withdrawal are queued for the tower as before", async () => {
	world.setDirect(false);
	await started();
	resolveAs();
	sendOk();
	tower().incoming(COORD, { id: "w1", content: { text: waitsCall("please merge") } } as never);
	tower().incoming(COORD, { id: "c1", content: { text: callTower(COORD, "withdrawn", "milestone", " waits-on=abcdef waits-cancel=yes") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 2, "both events");
	assert.equal(world.linkCalls.filter((c) => c.body.op === "send").length, 0);
	assert.deepEqual(logLines("tower-direct"), []);
});

// --- review round 1 (RV-F001 to RV-F004, and the test gaps) ------------------------------------------------------------------------------------------------------------------

test("RV-F001: a cancel after its wait fell back to the tower reaches the run, so a withdrawn wait is not forwarded (the direct-on twin of BMWR-F003)", async () => {
	await started();
	tower().incoming(COORD, { id: "w1", content: { text: waitsCall("please merge") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "the wait's fallback");
	tower().incoming(COORD, { id: "c1", content: { text: callTower(COORD, "never mind", "milestone", " waits-on=abcdef waits-cancel=yes") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 2, "the cancel queued beside it");
	assert.match(readQueue(world.slot, "wA")[1]!.text, /waits-cancel=yes/);
});

test("RV-F002: a cancel milestone from a main a tower opened wakes the run, as its other milestones do", async () => {
	await started();
	world.herdr.pane("wA:p1").tokens.sb_opened_by = "main-0";
	tower().incoming(COORD, { id: "c1", content: { text: callTower(COORD, "withdrawn: merged it myself", "milestone", " waits-on=abcdef waits-cancel=yes") } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "the cancel woke the tower");
	const { readBook } = await import("../src/server/logbook.ts");
	assert.equal(readBook(world.stateDir, Date.now()).entries[0]?.woke, true);
});

test("RV-F003: a slip that fell back carries its direct delivery key, so the run's forward has the same delivery id as the direct try", async () => {
	await started();
	integrator("own-1", "wA:p9", false);
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.equal(readQueue(world.slot, "wA")[0]!.dlv, fwdOf("m1"));
	const { deliverSlip, sendOf } = await import("../src/server/towerdirect.ts"), { deliveryId } = await import("../src/server/towerseen.ts");
	const posts: Record<string, unknown>[] = [];
	await deliverSlip({ identity: "t", openIntegrator: async () => ({ tab: "t", pane: "p", main: "integ-1", sender: "main-1", integrator: "acme" }), reach: { post: async (...a: unknown[]) => (posts.push(a[7] as Record<string, unknown>), { status: "sent" }) } as never }, { event: { fwd: "e1", dlv: "d1", from: { id: "main-1" }, text: callTower(COORD, good) } }, false);
	assert.equal(posts[0]!.dlv, deliveryId("d1", sendOf("tower_reply", "integ-1", good, { reply: false })));
	assert.equal(posts[0]!.fwd, "e1");
});

test("RV-F004: a wait whose derived event the ledger holds already is not sent again", async () => {
	await started();
	resolveAs();
	sendOk();
	const { towerDir } = await import("../src/server/towerstore.ts");
	mkdirSync(towerDir(world.slot, "wA"), { recursive: true });
	writeFileSync(join(towerDir(world.slot, "wA"), "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "out", kind: "wait", device: DEV, team: "t1", label: "mac", short: "abcdef", owner: "work-on", what: "merge !13", text: "", since: 1, at: Date.now(), state: "open", event: fwdOf("w1"), raiser: { id: "main-1", name: "docs-main" } }] }));
	tower().incoming(COORD, { id: "w1", content: { text: waitsCall("please merge") } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /outcome=delivered why=L1/);
	assert.equal(world.linkCalls.filter((c) => c.body.op === "send").length, 0);
});

test("a sender opened for a teammate's device (its pane token) is no direct slip: it goes to the tower with sb's note (the direct-on twin of integrator-run-open's peer sender)", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	world.herdr.pane("wA:p1").tokens.sb_opened_by = `link:${DEV}`;
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /opened for a teammate's device/);
	assert.equal(sentTo("integ-1").length, 0);
	assert.deepEqual(noted, []);
});

test("a peer's main that answers as the integrator gets no slip on the direct path (the direct-on twin of integrator-run-open's peer integrator)", async () => {
	await started();
	integrator("ally-main", "wA:p21", true);
	world.herdr.pane("wA:p21").tokens.sb_opened_by = `link:${DEV}`;
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.equal(sentTo("ally-main").length, 0);
	assert.ok(noted.every((n) => !n.to.includes("ally-main")));
});

test("a forward the integrator did not confirm is no delivery: the slip goes to the tower with sb's note (the direct-on twin of slip-guard's unconfirmed forward)", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	const client = tower(), send = client.send.bind(client);
	client.send = async (to, options) => (fieldsOf(options.text)?.fwd ? (client.sent.push({ to, text: options.text }), { id: options.messageId ?? "m", delivered: false, reason: "Receiver did not confirm receipt within 5000ms", delivery: "unknown" as const }) : send(to, options));
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /did not take the slip/);
	assert.deepEqual(noted, []);
});

/** Another workspace, whose checkout has no apps.json, with a main in it. */
function elsewhere() {
	const other = join(dir, "elsewhere");
	mkdirSync(join(other, ".git"), { recursive: true });
	world.herdr.workspace("wA").worktree = { checkout_path: other };
}

test("#199: a slip from a workspace with no apps.json goes to the integrator of its app's project, checked against that project's apps.json", async () => {
	await started();
	integrator("integ-1", "wA:p9", true);
	elsewhere();
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /outcome=delivered/);
	assert.equal(bodyOf(sentTo("integ-1").at(-1)!), good);
	assert.deepEqual(noted.map((n) => n.to), [["integ-1"]]);
	tower().incoming(COORD, { id: "m2", content: { text: callTower(COORD, slip({ car: "api", coordinator: "main-1", accept: "none", risk: undefined })) } } as never);
	await until(() => logLines("tower-direct").length === 2, "the second line");
	assert.match(logLines("tower-direct")[1]!, /outcome=refused/);
	assert.deepEqual([readQueue(world.slot, "wA"), runs()], [[], []]);
});

test("#199: a slip no project here can take goes back with the reason, and is queued for no tower", async () => {
	await started();
	elsewhere();
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, good) } } as never);
	await until(() => sentTo("main-1").length === 1, "the refusal");
	assert.match(bodyOf(sentTo("main-1")[0]!), /refused and went nowhere: this workspace has no apps\.json .*no project on this computer runs trains for app web/);
	assert.deepEqual([readQueue(world.slot, "wA"), noted], [[], []]);
});

test("#199: the call itself refuses such a slip, and says whose app it is", async () => {
	const { slipHome, unsendable } = await import("../src/sliphome.ts");
	const root = join(dir, "homes"), state = join(root, "state"), away = join(root, "away"), home = (name: string) => join(root, name);
	const project = (name: string, apps: unknown[]) => { mkdirSync(join(home(name), ".git"), { recursive: true }); mkdirSync(join(home(name), ".straw-boss")); writeFileSync(join(home(name), ".straw-boss", "apps.json"), JSON.stringify({ integration: { project: name }, apps })); };
	mkdirSync(join(away, ".git"), { recursive: true });
	project("one", [{ name: "web", integration: {} }, { name: "tool" }]);
	project("two", [{ name: "web", integration: {} }, { name: "db", integration: {} }]);
	const integ = (name: string) => ({ session: { id: `i-${name}`, name: `integ ${name}`, herdrLocation: { paneId: `p-${name}` } }, pane: { pane_id: `p-${name}`, tab_id: "t", cwd: home(name), tokens: { sb_role: "main", sb_duty: "integrator" } as Record<string, string> } });
	const net = (...of: ReturnType<typeof integ>[]) => ({ sessions: of.map((x) => x.session) as never, ps: of.map((x) => x.pane) as never });
	const at = (dirOf: string, apps: string[], n: ReturnType<typeof net>) => slipHome({ dir: dirOf, apps, net: n, stateDir: state });
	const one = integ("one"), two = integ("two");
	assert.deepEqual(at(home("one"), ["web"], net()), { here: true });
	assert.deepEqual(at(away, ["db"], net(one, two)), { main: "i-two", project: "two", dir: home("two") });
	const said = (x: ReturnType<typeof at>) => ("refusal" in x ? x.refusal : JSON.stringify(x));
	assert.match(said(at(away, ["web"], net(one, two))), /app web is an app of projects one, two/);
	mkdirSync(join(state, "trains", "two"), { recursive: true });
	writeFileSync(join(state, "trains", "two", "web.json"), "{}");
	assert.match(said(at(away, ["web"], net(one))), /projects two, one/, "the only live one is not enough while another project keeps that app's trains");
	assert.match(said(at(away, ["web"], net())), /integrator of its project two does not run now/);
	assert.match(said(at(home("one"), ["web", "db"], net(one, two))), /belong to two projects/);
	assert.match(said(at(home("one"), ["tool"], net(one))), /has no integration/);
	const peer = { ...two, pane: { ...two.pane, tokens: { ...two.pane.tokens, sb_opened_by: "link:dev" } } };
	assert.match(said(at(away, ["db"], net(peer))), /no project on this computer/, "a teammate's main is no project's integrator");
	writeFileSync(join(home("one"), ".straw-boss", "apps.json"), "{");
	assert.match(said(at(home("one"), ["web"], net(one))), /cannot be parsed/);
	const call = (text: string, checkout?: string) => unsendable(text, { net: async () => ({ ...net(), all: [{ workspace_id: "w", label: "w", ...(checkout ? { worktree: { checkout_path: checkout } } : {}) }] }), workspace: "w", stateDir: state });
	assert.match(String(await call(slip({ car: "nope" }), away)), /runs trains for app nope/);
	assert.deepEqual([await call("port 5432 until 14:30", away), await call(slip({ car: "nope" }))], [undefined, undefined], "no slip, or nothing to judge it by: the server says");
});

test("CR-F007: a slip whose head is a commit of the sender's own repository, another one than the project's, is refused at the call and at the door", async () => {
	const { unsendable } = await import("../src/sliphome.ts");
	const make = (at: string, origin?: string) => { mkdirSync(at, { recursive: true }); rmSync(join(at, ".git"), { recursive: true, force: true }); git(at, "init", "-q"); writeFileSync(join(at, "a.txt"), at); git(at, "add", "a.txt"); git(at, "commit", "-q", "-m", at); if (origin) git(at, "remote", "add", "origin", origin); return git(at, "rev-parse", "HEAD"); };
	const net = () => ({ sessions: [{ id: "integ-1", name: "integ acme", herdrLocation: { paneId: "p" } }] as never, ps: [{ pane_id: "p", tab_id: "t", cwd: dir, tokens: { sb_role: "main", sb_duty: "integrator" } }] as never });
	const call = (head: string, checkout: string) => unsendable(slip({ head, coordinator: "main-1", accept: "none" }), { net: async () => ({ ...net(), all: [{ workspace_id: "w", label: "w", worktree: { checkout_path: checkout } }] }), workspace: "w", stateDir: join(dir, "state") });
	make(dir, "git@git.example.test:acme/acme.git");
	const other = join(dir, "elsewhere"), mine = make(other, "https://git.example.test/me/web.git");
	assert.match(String(await call(mine, other)), /head [0-9a-f]{12} is a commit of this workspace's own repository.*project acme/s);
	assert.equal(await call(SHA_A, other), undefined, "a commit its repository does not have says nothing");
	const twin = join(dir, "twin");
	assert.equal(await call(make(twin, "https://git.example.test/acme/acme"), twin), undefined, "another clone of the project's own repository");
	const clone = join(dir, "clone");
	git(dir, "clone", "-q", dir, clone);
	git(clone, "remote", "remove", "origin");
	writeFileSync(join(clone, "b.txt"), "b");
	git(clone, "add", "b.txt");
	git(clone, "commit", "-q", "-m", "b");
	assert.equal(await call(git(clone, "rev-parse", "HEAD"), clone), undefined, "it shares the project's history");
	await started();
	integrator("integ-1", "wA:p9", true);
	world.herdr.workspace("wA").worktree = { checkout_path: other };
	tower().incoming(COORD, { id: "m1", content: { text: callTower(COORD, slip({ head: mine, coordinator: "main-1", accept: "none" })) } } as never);
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /outcome=refused/);
	assert.deepEqual([noted, readQueue(world.slot, "wA")], [[], []]);
});

/** A direct call with fakes for the gate's steps. */
const fakeCall = (text: string) => {
	const got = { queued: [] as string[], seen: 0, replies: [] as string[], lines: [] as Record<string, string>[] };
	return { got, call: { ws: "wA", from: { id: "main-1", name: "docs-main" }, message: { id: "m1", text }, reply: async (t: string) => void got.replies.push(t), queue: (n: string) => void got.queued.push(n), seen: () => void got.seen++, log: (_e: string, f: Record<string, string>) => void got.lines.push(f) } };
};
const net = (tokens: Record<string, string> = {}) => async () => ({ sessions: [{ id: "main-1", herdrLocation: { paneId: "p1" } }] as never, ps: [{ pane_id: "p1", tokens }] as never });

test("the slip path's own refusals and fallbacks: integration off is told the sender, an unreadable net or checkout goes to the tower", async () => {
	const { directSlip } = await import("../src/server/towerdirect.ts");
	const deps = (over: Record<string, unknown>) => ({ door: { identity: "t", reach: { post: async () => ({ status: "sent" }) } as never }, stateDir: world.stateDir, noteForward() {}, integrationOff: () => false, checkout: async () => dir, read: net(), ...over });
	const off = fakeCall(callTower(COORD, good));
	await directSlip(deps({ integrationOff: () => true }), off.call);
	assert.deepEqual([off.got.queued.length, off.got.seen, off.got.lines[0]!.outcome], [0, 1, "refused"]);
	assert.match(off.got.replies[0]!, /integration is off on this computer/);
	const blind = fakeCall(callTower(COORD, good));
	await directSlip(deps({ read: async () => { throw new Error("herdr is down"); } }), blind.call);
	assert.match(blind.got.queued[0]!, /the net could not be read \(herdr is down\)/);
	const lost = fakeCall(callTower(COORD, good));
	await directSlip(deps({ checkout: async () => undefined }), lost.call);
	assert.match(lost.got.queued[0]!, /checkout could not be read/);
});

test("the wait path: an unreadable net and a peer sender go to the tower; a refused raiser is told and wakes nothing", async () => {
	const { directWait } = await import("../src/server/towerdirect.ts");
	const text = waitsCall("please merge");
	const blind = fakeCall(text);
	await directWait({ read: async () => { throw new Error("herdr is down"); }, forward: async () => ({ delivered: "L1" }) }, blind.call);
	assert.match(blind.got.queued[0]!, /the net could not be read/);
	const peer = fakeCall(text);
	await directWait({ read: net({ sb_opened_by: `link:${DEV}` }), forward: async () => ({ delivered: "L1" }) }, peer.call);
	assert.match(peer.got.queued[0]!, /opened for a teammate's device/);
	const refused = fakeCall(text);
	await directWait({ read: net(), forward: async () => ({ refused: "raiser" }) }, refused.call);
	assert.deepEqual([refused.got.queued.length, refused.got.seen, refused.got.lines[0]!.outcome], [0, 1, "refused"]);
});

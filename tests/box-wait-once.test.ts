import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { capDir, writeCap } from "../src/capacity.ts";
import { endCarry, writeCarry } from "../src/carry.ts";
import { bodyOf } from "../src/header.ts";
import { recordPath } from "../src/roles.ts";
import { addRoute } from "../src/server/allyroute.ts";
import { readWaits } from "../src/server/linkwaits.ts";
import { startLinkWaits } from "../src/server/linkwaitsops.ts";
import { unforwardedWait } from "../src/server/runevents.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { readQueue, towerDir } from "../src/server/towerstore.ts";
import { type Unsent, UNSENT_KEEP_MS } from "../src/server/waitunsent.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// A main's wait that sb keeps and tries again (docs/specs/2026-11-24-capacity.md, box mains; review of 0.188.3): it goes once, whoever sends it and whatever the ledger does, for whoever has its raiser's work now, and not at all
// when it is answered or withdrawn. A missing main or a list still to come is not proof that the work is done.

type Reply = Record<string, unknown> & { ok: boolean; error?: string; text?: string };
let world: TowerWorld, s: Running, up: boolean, hold: Promise<void> | undefined;
const MAC = "b".repeat(26), ask = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const where = { status: "ok", workspace: { id: "wA", label: "Alpha" } };
const tower = () => world.client("sb-tower-wa")!, told = (to = "main-1") => tower().sent.filter((m) => m.to === to).map((m) => bodyOf(m.text));
const sends = () => world.linkCalls.filter((c) => c.body.op === "send").map((c) => c.body as { text: string; wait: { id: string } });
const file = () => join(towerDir(world.slot, "wA"), "waitunsent.json");
const rows = () => JSON.parse(readFileSync(file(), "utf8")) as Unsent[];
const kept = () => fs.existsSync(file()) ? rows().length : 0;
const expire = () => writeFileSync(file(), JSON.stringify(rows().map((r) => ({ ...r, at: r.at - UNSENT_KEEP_MS }))));
/** Fail only the durable rename of this queue. Reads, the ledger and the tower's own events still work. */
async function unwritable(check: () => Promise<void>) {
	const rename = fs.renameSync;
	fs.renameSync = (src, dst) => { if (dst === file()) throw new Error("wait queue is read-only"); rename(src, dst); };
	syncBuiltinESMExports();
	try { await check(); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
}
const logs = (event: string) => readFileSync(join(world.stateDir, "server.log"), "utf8").split("\n").filter((l) => l.includes(` ${event} `));
const ledger = () => readWaits(world.slot, "wA").entries;
const call = (text: string, extra = " waits-on=abcdef waits-what=\"merge\"", why = "blocked", id = "main-1") => `[straw net from=api-main id=${id} role=main workspace=Alpha kind=call_tower scope=tower to=x reply=none why=${why}${extra}] ${text}`;
const retry = () => world.expose!.retryWaits();
const live = (id: string, pane: string) => { world.herdr.addPane(pane, "wA:t1").tokens = { sb_role: "main" }; world.sessions.push({ id, name: `${id} name`, herdrLocation: { ...where, paneId: pane } } as never); };
const todos = (session: string, open: number) => writeCap(capDir(join(world.stateDir, "board")), { v: 1, session, updated: Date.now(), doing: [], ready: [], open, todos: [], runs: [] });
beforeEach(async () => {
	[world, up, hold] = [new TowerWorld(), false, undefined];
	world.setFlag(true);
	s = await world.start();
	await s.handle.ready;
	live("main-1", "wA:p1");
	await ask({ cmd: "ensure-tower", workspace: "wA" });
	world.linkAnswers.set("device-resolve", (b) => (b.device === "abcdef" ? { ok: true, id: MAC, short: "abcdef", label: "mac", team: "t1" } : { ok: false, error: "no such device" }));
	world.linkAnswers.set("send", async (b) => { await hold; return up ? { ok: true, text: "Sent.", details: { team: "t1", device: MAC, id: "e".repeat(32), asked: true, waited: b.wait !== undefined } } : { ok: false, error: "the relay is down" }; });
});
afterEach(() => world.close());
/** Main-1 raises a wait while the link is down: it is kept, and its tower has it too. */
async function raise(id = "w1") {
	const had = kept(), n = readQueue(world.slot, "wA").length;
	tower().incoming({ id: "main-1", name: "api main" }, { id, content: { text: call("please merge") } } as never);
	await until(() => kept() === had + 1 && readQueue(world.slot, "wA").length === n + 1, "the wait to be kept");
}
/** The tower's run, with every event of the queue taken. */
async function run() {
	await until(() => world.pis.size === 1, "the run");
	const [id, pi] = [...world.pis.entries()][0]!;
	await until(() => readRun(world.slot, "wA", id)?.pid, "the pid");
	let got: Reply | undefined;
	await until(async () => ((got = await ask({ cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })), got.ok && !got.wait), "the claim");
	const token = String(got!.token), events: string[] = [];
	for (;;) {
		const event = (await ask({ cmd: "run-poll", token, idle: true })).event as { id: string } | undefined;
		if (!event) break;
		events.push(event.id);
		await ask({ cmd: "run-taken", token, id: event.id });
	}
	return { event: events[0]!, events, done: () => ask({ cmd: "run-done", token, note: "sb retries the wait" }), tool: (tool: string, args: Record<string, unknown>, turn?: string) => ask({ cmd: "run-tool", token, tool, args, ...(turn ? { turn } : {}) }) };
}

test("a wait the holder accepted is never sent again when the ledger cannot record it: the failure is logged, and its raiser told", async () => {
	await raise();
	const file = join(towerDir(world.slot, "wA"), "linkwaits.json"), before = sends().length;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "{ broken");
	up = true;
	for (let i = 0; i < 5; i++) await retry();
	assert.equal(sends().length, before + 1, "one send");
	assert.equal(kept(), 0);
	assert.equal(logs("wait-unrecorded").length, 1);
	assert.match(told().at(-1)!, /^Your wait \(merge\) went to mac \(abcdef\), but sb could not record it here: .*Do not raise it again\. Its answer comes to you directly\.$/);
	const r = await run(), again = await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } });
	assert.match(String(again.text), /went already/);
	assert.equal(sends().length, before + 1, "nor by the tower's run");
});

test("a run's own forward that cannot be recorded went all the same", async () => {
	await raise();
	const r = await run(), before = sends().length;
	writeFileSync(join(towerDir(world.slot, "wA"), "linkwaits.json"), "{ broken");
	up = true;
	const sent = await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } });
	assert.equal(sent.ok, true, JSON.stringify(sent));
	assert.match(String(sent.text), /sb could not record it: .* Do not send it again\./);
	assert.match(String((await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } })).text), /went already/);
	await retry();
	assert.equal(sends().length, before + 1);
	assert.ok(told().some((t) => /could not record it here/.test(t)));
});

test("sb sent it meanwhile: the run's forward of the same event sends nothing", async () => {
	await raise();
	const r = await run();
	up = true;
	await retry();
	const before = sends().length, done = await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } });
	assert.equal(done.ok, true, JSON.stringify(done));
	assert.match(String(done.text), /^This wait went already, as L1: .* nothing is left to forward\.$/);
	assert.equal(sends().length, before);
	assert.equal(ledger().length, 1);
});

test("a run's forward and sb's retry at the same moment are one send", async () => {
	for (const first of ["run", "sb"] as const) {
		await raise(`w-${first}`);
		const r = first === "run" ? await run() : undefined, before = sends().length, rows = ledger().length;
		up = true;
		let go!: () => void;
		hold = new Promise((resolve) => (go = resolve));
		const jobs = r ? [r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } }), retry()] : [retry(), retry()];
		await until(() => sends().length > before, "the first send");
		await new Promise((resolve) => setImmediate(resolve));
		go();
		await Promise.all(jobs);
		assert.equal(sends().length, before + 1, first);
		assert.equal(ledger().length, rows + 1);
		assert.equal(kept(), 0);
		up = false;
	}
});

test("a send repeated after a restart carries the same wait id, which the device takes once", async () => {
	await raise();
	const [first] = sends();
	up = true;
	await retry();
	assert.equal(sends().at(-1)!.wait.id, first!.wait.id);
	assert.match(first!.wait.id, /^[0-9a-f]{32}$/);
});

for (const by of ["sb", "run"]) test(`the ${by} send went even when its ask could not be recorded`, async () => {
	await raise();
	const r = await run(), before = sends().length;
	mkdirSync(join(towerDir(world.slot, "wA"), "awaiting.json"));
	up = true;
	if (by === "sb") {
		await retry();
		assert.match(told().at(-1)!, /Your wait L1 .* went to mac/);
		assert.doesNotMatch(told().at(-1)!, /answer comes to you directly/);
	} else {
		const result = await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.match(String(result.text), /The answer will not come to .*it will reach an ally run here/);
	}
	await retry();
	assert.equal(sends().length, before + 1);
	assert.equal(ledger().length, 1);
	assert.equal(kept(), 0);
	assert.equal(logs("wait-unrecorded").filter((l) => l.includes("what=ask")).length, 1);
});

for (const report of [false, true]) test(`a failed forward${report ? " and a progress reply" : ""} lets tower_done pass while sb keeps trying, and the wait goes once`, async () => {
	await raise();
	const r = await run();
	const failed = await r.tool("tower_send", { message: "please merge", waitsOn: { event: r.event } }, r.event);
	assert.match(String(failed.error), /the relay is down/);
	if (report) assert.equal((await r.tool("tower_reply", { to: "main-1", message: "Link down. sb keeps trying." }, r.event)).ok, true);
	const done = await r.done();
	assert.equal(done.ok, true, JSON.stringify(done));
	assert.equal(kept(), 1);
	const before = sends().length;
	up = true;
	await retry(); await retry();
	assert.equal(sends().length, before + 1);
	assert.equal(ledger().length, 1);
	assert.equal(kept(), 0);
});

test("a run let go while sb retries is asked again once sb no longer does", async () => {
	await raise();
	await run();
	const id = [...world.pis.keys()][0]!, held = (retrying: boolean) => unforwardedWait(world.slot, "wA", id, undefined, undefined, () => retrying)?.what;
	assert.deepEqual([held(true), held(false)], [undefined, "merge"]);
});

test("the run may end when sb already sent the kept event under its delivery id", async () => {
	await raise();
	const r = await run();
	up = true;
	await retry();
	assert.equal(kept(), 0);
	assert.equal((await r.done()).ok, true);
});

test("a tower answer ends only the wait it names, even in another wait's turn", async () => {
	await raise(); await raise("w2");
	const r = await run(), before = sends().length, [first, second] = rows();
	assert.equal(r.events.length, 2);
	assert.equal((await r.tool("tower_reply", { to: "main-1", event: r.events[1], message: "merged already" }, r.event)).ok, true);
	assert.deepEqual(rows(), [first]);
	assert.ok(logs("wait-unsent-over").some((l) => l.includes(second!.event) && l.includes("answered")));
	up = true;
	await retry();
	assert.equal(sends().length, before + 1);
	assert.deepEqual(ledger().map((e) => e.event), [first!.event]);
});

test("a wait its raiser withdrew never goes, by the withdrawal itself, which counts it; one withdrawn while it was being sent is withdrawn at the device", async () => {
	const hub = startLinkWaits({ slot: world.slot, env: {}, now: Date.now, log: () => {}, run: (async () => "[]") as never, sessions: async () => [], towers: () => world.expose, link: () => ({ holder: { resolveTeammate: () => ({ ok: true, id: MAC, short: "abcdef", label: "mac", team: "t1" }) } }) as never, stops: [], tickMs: false });
	await raise();
	const before = sends().length;
	assert.match(String((await hub.op({ op: "wait-cancel", device: "mac" }, "main-1")).text), /^Withdrew 1 open wait to mac/);
	assert.equal(kept(), 0);
	assert.ok(logs("wait-unsent-over").some((l) => l.includes("withdrawn")));
	up = true;
	await retry();
	assert.equal(sends().length, before);
	up = false;
	await raise("w2");
	up = true;
	let go!: () => void;
	hold = new Promise((resolve) => (go = resolve));
	const n = sends().length, job = retry();
	await until(() => sends().length > n, "the send");
	await hub.op({ op: "wait-cancel", device: "mac" }, "main-1");
	go();
	await job;
	assert.deepEqual(ledger().map((e) => e.state), ["cancelled"]);
});

test("a wait stays while its raiser is away, goes once on its return, and is given up after a day, with a word once it is back", async () => {
	todos("main-1", 2);
	await raise();
	const before = sends().length, sessions = world.sessions;
	world.sessions = [{ id: "other", name: "other" }] as never;
	up = true;
	await retry(); await retry();
	assert.equal(sends().length, before);
	assert.equal(kept(), 1);
	world.sessions = sessions;
	await retry(); await retry();
	assert.equal(sends().length, before + 1);
	assert.equal(kept(), 0);
	up = false;
	await raise("w2");
	world.sessions = [];
	expire();
	await retry();
	assert.equal(kept(), 1);
	world.sessions = sessions;
	await retry();
	assert.equal(kept(), 0);
	assert.match(told().at(-1)!, /could not be sent for a day/);
	assert.equal(logs("wait-unsent-expired").length, 1);
});

test("only consecutive looks at an empty list end a wait that began with work open", async () => {
	todos("main-1", 2);
	await raise();
	const before = sends().length, sessions = world.sessions;
	todos("main-1", 0);
	up = true;
	await retry();
	world.sessions = [{ id: "other", name: "other" }] as never;
	await retry();
	world.sessions = sessions;
	await retry();
	assert.equal(kept(), 1);
	await retry();
	assert.equal(kept(), 0);
	assert.equal(sends().length, before);
	assert.match(told().at(-1)!, /never went, and sb no longer sends it: your todo list has nothing open/);
	assert.match(logs("wait-unsent-over")[0]!, /nothing open/);
});

for (const why of ["expired", "nothing open", "withdrawn", "answered"]) test(`an unwritable queue remembers a wait that ended (${why}) and clears it when writable`, async () => {
	todos("main-1", 2);
	await raise();
	await until(() => told().length > 0, "the raiser told");
	if (why === "expired") expire();
	if (why === "nothing open") todos("main-1", 0);
	const before = sends().length, words = told().length;
	await unwritable(async () => {
		if (why === "withdrawn") assert.equal(world.expose!.dropWaits("main-1", "abcdef"), 1);
		if (why === "answered") {
			const r = await run();
			assert.equal((await r.tool("tower_reply", { to: "main-1", event: r.event, message: "merged already" })).ok, true);
		}
		up = true;
		for (let i = 0; i < 4; i++) await retry();
		assert.equal(kept(), 1, "the old row is still on disk");
		assert.ok(logs("wait-unsent-failed").length);
	});
	todos("main-1", 1);
	await retry();
	assert.equal(kept(), 0);
	assert.equal(sends().length, before);
	assert.equal(told().length - words, why === "withdrawn" ? 0 : 1);
	assert.equal(logs(why === "expired" ? "wait-unsent-expired" : "wait-unsent-over").length, 1);
});

test("a main with no todo list keeps its wait", async () => {
	todos("main-1", 0);
	await raise();
	await retry();
	up = true;
	await retry();
	assert.equal(ledger().length, 1);
});

test("a kept wait follows a handover, ignoring the successor's empty list until import; the successor is told and can withdraw it", async () => {
	todos("main-1", 2);
	await raise();
	const file = "/s/2026-12-25_main-1.jsonl", path = recordPath(world.stateDir, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, handedOver: { at: Date.now(), to: "main-2" } }));
	world.sessions = world.sessions.filter((x) => x.id !== "main-1");
	live("main-2", "wA:p2");
	writeCarry(world.stateDir, "main-2", { from: "main-1", at: Date.now() });
	todos("main-2", 0);
	await retry();
	await retry();
	assert.equal(kept(), 1);
	assert.deepEqual(told("main-2"), []);
	todos("main-2", 2);
	endCarry(world.stateDir, "main-2");
	up = true;
	await retry();
	assert.deepEqual(ledger().map((e) => e.raiser), [{ id: "main-2", name: "main-2 name" }]);
	assert.match(told("main-2").at(-1)!, /Your wait L1 \(merge\) went to mac \(abcdef\)/);
	up = false;
	await raise("w2");
	assert.equal(world.expose!.dropWaits("main-2", "abcdef"), 1);
});

test("the tower answers the main that took the work over, by the event: the wait ends, and the run may too", async () => {
	todos("main-1", 2);
	await raise();
	const r = await run(), file = "/s/2026-12-25_main-1.jsonl", path = recordPath(world.stateDir, file), before = sends().length;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, handedOver: { at: Date.now(), to: "main-2" } }));
	live("main-2", "wA:p2");
	assert.equal((await r.tool("tower_reply", { to: "main-2", event: r.event, message: "merged already" })).ok, true);
	assert.equal(kept(), 0);
	assert.equal((await r.done()).ok, true);
	up = true;
	await retry();
	assert.equal(sends().length, before);
});

test("the delegate may read of a main of this device, and of one it opened itself; not of one another device opened, nor of the main that took its work over", async () => {
	const now = Date.now(), OTHER = "c".repeat(26), SELF = "d".repeat(26);
	let device: string | undefined = MAC;
	const hub = startLinkWaits({ slot: world.slot, env: {}, now: Date.now, log: () => {}, run: (async () => "[]") as never, sessions: async () => [], towers: () => world.expose, link: () => ({ holder: { deviceId: SELF }, config: () => ({ ...(device ? { delegate: { device } } : {}) }) }) as never, stops: [], tickMs: false });
	const row = (to: string, by: string) => addRoute(world.slot, "wA", { device: by, label: "x", short: by.slice(0, 6), team: "t1", teamName: "MP", to, name: "main", kind: "opened", at: now }, now);
	row("theirs", OTHER); row("ours", MAC);
	const file = "/s/2026-12-25_theirs.jsonl", path = recordPath(world.stateDir, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, handedOver: { at: now, to: "heir" } }));
	assert.deepEqual(["main-1", "ours", "theirs", "heir"].map((id) => hub.delegateHears(id)), [true, true, false, false]);
	assert.deepEqual([OTHER, MAC, SELF].map((d) => hub.delegateHears("main-1", d)), [false, true, true], "what its pane says counts too");
	device = undefined;
	assert.equal(hub.delegateHears("main-1"), undefined);
});

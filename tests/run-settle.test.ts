import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fieldsOf, stamp } from "../src/header.ts";
import { writeDelivery } from "../src/server/allyledger.ts";
import { readNotes, readRun, type RunRecord, writeRun } from "../src/server/towerrunstore.ts";
import { readQueue, towerDir } from "../src/server/towerstore.ts";
import { fakeClock } from "./fake-clock.ts";
import { type Running, until } from "./server-world.ts";
import { COORD, type Event, header, loc, NEWS, requeueRig, RM, SLIP } from "./requeue-rig.ts";

// What a tower run settled of the events it took, and so what its end never hands to another run (review of fix/midrun-event-requeue, MIDRUN-F001..F006). A call settles only the events it says it settled (F003); a call under
// way holds what it may settle until it ends (F002); a forward to several sessions sends each only once (F002); a tower_done's note covers what the run took on disk before it is answered (F006); a car slip's guard does not let a
// run of this server's records go by the time it took the slip (F005); a teammate's message goes back only to a run at the level it came under (F001); and a server that starts hands back what the last one's runs settled (F004).

const r = requeueRig();
const { ask, towerClient, withCars, started, claimed, driven, exit, outcomeOf, idleOut, queued } = r;
const DEV = "a".repeat(26);
const ASK2 = `${header(COORD, "call_tower", "blocked")} also: may I deploy the docs?`;
const ASK1 = `${header(COORD, "call_tower", "blocked")} is the FE2 cut done?`;
const CLOSE = `${header(RM, "call_tower", "blocked")} please close my dead pane`;
const deferred = () => {
	let open!: () => void;
	const p = new Promise<void>((resolve) => (open = resolve));
	return { p, open };
};
/** The tower's sends wait at `gate` (one that has begun says so), and those to `failing` fail as a receiver that never confirmed. */
const holdSends = (gate?: Promise<void>, failing?: { to: string; on: boolean }) => {
	const client = towerClient(), send = client.send.bind(client), seen = { entered: 0 };
	client.send = async (to, options) => {
		seen.entered++;
		await gate;
		if (failing?.on && to === failing.to) return (client.sent.push({ to, text: options.text }), { id: options.messageId ?? "m", delivered: false, reason: "Receiver did not confirm receipt within 5000ms", delivery: "unknown" as const });
		return send(to, options);
	};
	return seen;
};
const notices = async (s: Running) => ((await ask(s, { cmd: "status" })).towers as { service: { notices: { text: string }[] } }[])[0]!.service.notices.map((n) => n.text);

test("concurrent run-done calls crossing the asynchronous checks commit the first handoff only", async () => {
	const gate = deferred();
	const s = await started({ runs: { ...r.world.options().options.towers!.runs, unforwarded: async () => { await gate.p; } } });
	towerClient().incoming(RM, { id: "m1", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	const finish = (note: string) => r.world.expose!.runs.done({ token: run.token, note });
	const first = finish("first"), second = finish("second");
	gate.open();
	assert.deepEqual((await Promise.all([first, second])).map(x => x.ok), [true, true]);
	assert.deepEqual(readNotes(r.world.slot, "wA").filter(n => n.run === run.id).map(n => n.note), ["first"]);
});

// --- F003: a call settles what it says it settled ----------------------------------------------------------------------------------------------------------------

test("F003: boss_close_main with no arguments only lists the dead panes: it settles nothing, and the request it ran in goes back", async () => {
	const clock = (r.world.runClock = fakeClock());
	const s = await started();
	towerClient().incoming(RM, { id: "m1", content: { text: CLOSE } } as never);
	const run = await claimed(s, 1);
	const listed = await run.tool("boss_close_main", {}, run.events[0]!.id);
	assert.equal(listed.ok, true, JSON.stringify(listed));
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, []);
	assert.equal(await idleOut(clock, run), "quit");
	assert.deepEqual(queued().map((e) => [e.text, e.flag]), [[CLOSE, "returned"]]);
});

test("F003: a tower_reply settles the event that started its turn, or the one it names, and never the sender's other events", async () => {
	const clock = (r.world.runClock = fakeClock());
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: ASK1 } } as never);
	towerClient().incoming(COORD, { id: "m2", content: { text: ASK2 } } as never);
	towerClient().incoming(RM, { id: "m3", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	const [one, two, news] = run.events;
	assert.equal((await run.tool("tower_reply", { to: COORD.id, message: "yes, FE2 is cut" }, one!.id)).ok, true);
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, [one!.id], "the other ask of the same sender is not answered by it");
	// In the news's turn, a reply that names the event it answers settles that one, not the news.
	assert.equal((await run.tool("tower_reply", { to: COORD.id, message: "not yet: wait for the train", event: two!.id }, news!.id)).ok, true);
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, [one!.id, two!.id]);
	assert.match(String((await run.tool("tower_reply", { to: COORD.id, message: "x", event: "0123456789abcdef" })).error), /event 0123456789abcdef is no event this run took/);
	assert.equal(await idleOut(clock, run), "quit");
	assert.deepEqual(queued().map((e) => e.text), [NEWS]);
});

test("F003: a tower_send that reached no session settles nothing", async () => {
	const clock = (r.world.runClock = fakeClock());
	const s = await started();
	towerClient().incoming(RM, { id: "m1", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	const sent = await run.tool("tower_send", { message: "FE2 is cut" }, run.events[0]!.id);
	assert.equal(sent.ok, true, JSON.stringify(sent));
	assert.match(String(sent.text), /Broadcast to 0 session/);
	assert.equal(await idleOut(clock, run), "quit");
	assert.deepEqual(queued().map((e) => [e.text, e.flag]), [[NEWS, "returned"]]);
});

// --- F002: a call under way, and a forward to several sessions -----------------------------------------------------------------------------------------------------

test("F002: a reply still under way when the run ends (/new) keeps its event from the next run; the reply's success settles it, though the run's token is gone", async () => {
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: ASK1 } } as never);
	const run = await claimed(s, 1);
	const gate = deferred(), seen = holdSends(gate.p);
	const reply = run.tool("tower_reply", { to: COORD.id, message: "yes, FE2 is cut" }, run.events[0]!.id);
	await until(() => seen.entered > 0, "the reply to be under way");
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(run.id), "quit");
	assert.deepEqual(queued().map((e) => e.taken?.run), [run.id], "held by the ended run while its call is under way: no other run is offered it");
	gate.open();
	assert.equal((await reply).ok, true);
	await until(() => queued().length === 0, "the event to go with the reply that settled it");
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, [run.events[0]!.id]);
	assert.equal(r.runIds().length, 1, "no second run: nothing waits");
});

test("F002: a call under way that fails gives its event back when it ends", async () => {
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: ASK1 } } as never);
	const run = await claimed(s, 1);
	const gate = deferred(), seen = holdSends(gate.p, { to: COORD.id, on: true });
	const reply = run.tool("tower_reply", { to: COORD.id, message: "yes, FE2 is cut" }, run.events[0]!.id);
	await until(() => seen.entered > 0, "the reply to be under way");
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	gate.open();
	assert.equal((await reply).ok, false);
	const next = await claimed(s, 2);
	assert.deepEqual(next.events.filter((e) => e.kind === "intercom").map((e) => [e.text, e.flag]), [[ASK1, "returned"]]);
	assert.ok(next.events.some((e) => e.kind === "notice" && /^tower_reply failed after your run ended/.test(e.text)), "and the next run hears why");
});

test("F002: a call still under way past the grace parks the events it may settle, with a notice; its late success drops the parked event", async () => {
	const clock = (r.world.runClock = fakeClock());
	r.world.runTimers = { callGrace: 120_000 };
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: ASK1 } } as never);
	const run = await claimed(s, 1);
	const gate = deferred(), seen = holdSends(gate.p);
	const reply = run.tool("tower_reply", { to: COORD.id, message: "yes, FE2 is cut" }, run.events[0]!.id);
	await until(() => seen.entered > 0, "the reply to be under way");
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	clock.advance(60_000);
	assert.deepEqual(readQueue(r.world.slot, "wA", true), [], "not parked before the grace");
	clock.advance(60_001);
	await until(() => readQueue(r.world.slot, "wA", true).length === 1, "the event parked");
	assert.deepEqual(queued(), []);
	assert.ok((await notices(s)).includes("An event was parked: a tool call of the run that took it had not finished after 2 minutes: intercom work-on"), JSON.stringify(await notices(s)));
	gate.open();
	assert.equal((await reply).ok, true);
	await until(() => readQueue(r.world.slot, "wA", true).length === 0, "the parked event to go with the late reply that settled it");
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, [run.events[0]!.id]);
});

test("F002: a forward to several towers that reached only some is no forward; the next run's forward goes to all again under the slip's delivery id, so the tower that had it keeps one copy", async () => {
	const clock = (r.world.runClock = fakeClock());
	const s = await started();
	r.world.herdr.workspaces.push({ workspace_id: "wC", label: "Gamma", tokens: {} });
	r.world.herdr.tabs.push({ tab_id: "wC:t1", label: "ops", workspace_id: "wC" });
	for (const [ws, label] of [["wB", "Beta"], ["wC", "Gamma"]] as const) {
		assert.equal((await ask(s, { cmd: "ensure-tower", workspace: ws })).ok, true);
		r.world.sessions.push({ id: `sb-tower-${ws.toLowerCase()}`, name: `tower · ${label}` } as never);
	}
	towerClient().incoming(COORD, { id: "m1", content: { text: SLIP } } as never);
	const run = await claimed(s, 1);
	const failing = { to: "sb-tower-wc", on: true };
	holdSends(undefined, failing);
	const slipsTo = (to: string) => towerClient().sent.filter((m) => m.to === to && fieldsOf(m.text)?.fwd === run.events[0]!.id).length;
	const partial = await run.tool("tower_send", { message: "the slip", forward: run.events[0]!.id }, run.events[0]!.id);
	assert.equal(partial.ok, false, JSON.stringify(partial));
	assert.match(String(partial.error), /Not every recipient received it/);
	assert.equal(slipsTo("sb-tower-wb"), 1);
	const tried = slipsTo("sb-tower-wc");
	assert.equal(await idleOut(clock, run), "quit");
	assert.deepEqual(queued().map((e) => [e.text, e.flag]), [[SLIP, "returned"]], "reached only some: not settled");
	failing.on = false;
	const next = await claimed(s, 2);
	const sent = await next.tool("tower_send", { message: "the slip", forward: next.events[0]!.id }, next.events[0]!.id);
	assert.equal(sent.ok, true, JSON.stringify(sent));
	const toBeta = towerClient().sent.filter((m) => m.to === "sb-tower-wb" && fieldsOf(m.text)?.fwd === run.events[0]!.id).map((m) => fieldsOf(m.text)?.dlv);
	assert.equal(toBeta.length, 2);
	assert.deepEqual(toBeta, [toBeta[0], toBeta[0]], "Beta is sent it again under the same delivery id, which its dedupe keeps once (docs/specs/2026-11-29-tower-delivery.md, I4)");
	assert.match(String(toBeta[0]), /^[0-9a-f]{16}$/);
	assert.ok(slipsTo("sb-tower-wc") > tried, "the rest is");
	assert.equal((await next.done("- forwarded MP-5924 to Beta and Gamma")).ok, true);
});

// --- F006 and F005: what tower_done covers, across a restart ---------------------------------------------------------------------------------------------------------

/** The server stops (a restart) and the next one starts over the same state. */
const restart = async (s: Running, over: Record<string, unknown> = {}) => {
	await s.handle.shutdown(0);
	await s.handle.done;
	r.world.clients.length = 0;
	const next = await r.world.start(withCars(over));
	await next.handle.ready;
	return next;
};

test("F006: a tower_done the server accepted covers the run's events on disk: a restart before the run's pi left neither crashes it nor hands its events on", async () => {
	const s = await started();
	towerClient().incoming(RM, { id: "m1", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	assert.equal((await run.done("- RM's news needs nobody")).ok, true);
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.covered, [run.events[0]!.id], "kept before the answer");
	await restart(s);
	exit(run.id);
	assert.equal(await outcomeOf(run.id), "done");
	assert.deepEqual(queued(), []);
});

test("F005: a car slip a run of this server took is not let go by the time it came in: after a restart the run's tower_done still holds it until it is forwarded", async () => {
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: SLIP } } as never);
	const run = await claimed(s, 1);
	const pi = r.world.pis.get(run.id)!;
	const second = await restart(s);
	r.world.sessions = [{ ...RM, herdrLocation: loc("wA:p1") as never }, { ...COORD, herdrLocation: loc("wA:p2") as never }];
	let got: Record<string, unknown> & { ok: boolean } = { ok: false };
	await until(async () => ((got = await ask(second, { cmd: "claim", runId: run.id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })), got.ok && !got.wait), "the run to claim again");
	const again = driven(second, run.id, got as never);
	const held = await again.done("- forwarded the slip");
	assert.equal(held.ok, false, JSON.stringify(held));
	assert.match(String(held.error), /^Car slip MP-5924 \(web, head a{12}\) from work-on came in event/);
	assert.doesNotMatch(readFileSync(join(r.world.stateDir, "server.log"), "utf8"), /slip-guard-released[^\n]*why=restart/);
});

test("F005: a run record of a build before the acks (no acted list) keeps the restart exemption, as 0.117.3 had it", async () => {
	const s = await started({ startedAt: Date.now() + 3_600_000 });
	towerClient().incoming(COORD, { id: "m1", content: { text: SLIP } } as never);
	const run = await claimed(s, 1);
	const rec = readRun(r.world.slot, "wA", run.id)!;
	const { acted: _acted, ...legacy } = rec as RunRecord & { acted?: string[] };
	writeFileSync(join(towerDir(r.world.slot, "wA"), "runs", `${run.id}.json`), JSON.stringify(legacy));
	assert.equal((await run.done("- the slip came in before this server")).ok, true);
});

// --- F001 and F004: a teammate's messages ---------------------------------------------------------------------------------------------------------------------------

test("F001: an ally run quit idle whose sender fell below dispatch meanwhile hands its message back as before: it is not offered again at the lower level", async () => {
	const clock = (r.world.runClock = fakeClock());
	const s = await started();
	r.world.ally.level.set(DEV, "dispatch");
	r.world.ally.add("x1", DEV, "deploy it");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	assert.deepEqual(run.events.map((e) => e.id), ["x1"]);
	assert.equal(await idleOut(clock, run, () => r.world.ally.level.set(DEV, "forward")), "quit");
	assert.deepEqual(r.world.ally.takenIds, ["x1"], "dropped, as the quit of 0.118 dropped it");
	assert.deepEqual(r.world.ally.waiting("sb-tower-wa"), []);
});

test("F002: an ally run's send still under way when it ends keeps its message from the device's next run, which gets only what came later; the send's success hands it back", async () => {
	const s = await started();
	r.world.ally.level.set(DEV, "dispatch");
	r.world.ally.add("x1", DEV, "is the build green?");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	const gate = deferred();
	let entered = 0;
	r.world.linkAnswers.set("send", async () => (entered++, await gate.p, { ok: true, text: "Sent to the device.", details: {} }));
	const send = run.tool("tower_send", { device: DEV, message: "green" }, "x1");
	await until(() => entered > 0, "the send to be under way");
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(run.id), "quit");
	r.world.ally.add("x2", DEV, "and the docs?");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const next = await claimed(s, 2);
	assert.deepEqual(next.events.map((e) => e.id), ["x2"], "the held message is not given to the device's next run");
	assert.deepEqual(r.world.ally.takenIds, [], "held, not handed back: the send may still settle it");
	gate.open();
	assert.equal((await send).ok, true);
	await until(() => r.world.ally.takenIds.includes("x1"), "the message handed back with the send that settled it");
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, ["x1"]);
});

test("F004: a server that starts hands back the messages the last server's ally runs settled before it starts an ally run: the device's next run gets only the one left", async () => {
	// The last server's headless ally run took both messages and settled x1 (its record says so); the server went before the run's end handed x1 back. The delivery ledger has both rows offered to that run (allyledger.ts).
	r.world.setFlag(true, undefined, true);
	r.world.ally.level.set(DEV, "dispatch");
	r.world.ally.add("x1", DEV, "is the build green?");
	r.world.ally.add("x2", DEV, "and the docs?");
	const old = { id: "0123456789abcdef", workspace: "wA", kind: "ally", device: DEV, team: "team-1", teamName: "Team One", level: "dispatch", pane: "", agent: "sb-ally-old", headless: true, startedAt: new Date(Date.now() - 60_000).toISOString(), events: ["x1", "x2"], acted: ["x1"], admitted: ["x1", "x2"] } as const;
	writeRun(r.world.slot, { ...old, events: [...old.events], acted: [...old.acted], admitted: [...old.admitted] });
	for (const id of old.events) writeDelivery(r.world.slot, "wA", { id, state: "offered", run: old.id, device: DEV, team: "team-1", level: "dispatch", returns: 0, at: old.startedAt });
	const s = await r.world.start(withCars());
	await s.handle.ready;
	assert.equal((await ask(s, { cmd: "ensure-tower", workspace: "wA", view: false })).ok, true);
	await until(() => towerClient(), "the tower identity to register");
	await until(() => (r.world.expose?.allyWaiting("sb-tower-wa"), r.world.kids.size === 1), "the device's next ally run");
	assert.equal(readRun(r.world.slot, "wA", old.id)?.outcome, "quit");
	assert.ok(r.world.ally.takenIds.includes("x1"), "x1 was handed back");
	const k = [...r.world.kids.values()][0]!;
	const got = await ask(s, { cmd: "claim", runId: k.run, pane: "", pid: k.pid, nonce: k.nonce, liveBrief: true });
	assert.equal(got.kind, "ally", JSON.stringify(got));
	assert.deepEqual((await driven(s, k.run, got).take()).map((e: Event) => e.id), ["x2"]);
});

// --- Round 2 of the review (MIDRUN-F001, F002, F003, F006, F009) -------------------------------------------------------------------------------------------------

test("F001: a message an ally run quit with goes to no later run once its sender fell below the level it was handed over under: the next look at the inbox drops it", async () => {
	const s = await started();
	r.world.ally.level.set(DEV, "dispatch");
	r.world.ally.add("x1", DEV, "deploy it");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	assert.deepEqual(run.events.map((e) => e.id), ["x1"]);
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(run.id), "quit");
	assert.deepEqual(r.world.ally.takenIds, [], "still at dispatch when the run ended: it stays for the next run");
	r.world.ally.level.set(DEV, "forward");
	r.world.expose?.allyWaiting("sb-tower-wa");
	await until(() => r.runIds().length > 1 || r.world.ally.takenIds.includes("x1"), "the message to go, or a run to take it");
	assert.equal(r.runIds().length, 1, "no run begun for it at forward");
	assert.deepEqual(r.world.ally.takenIds, ["x1"]);
});

test("F001: a message an ally run quit with is not offered to the next run when its sender fell below that level after that run began", async () => {
	const s = await started();
	r.world.ally.level.set(DEV, "forward");
	r.world.ally.add("x1", DEV, "send the docs on");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const first = await claimed(s, 1);
	assert.equal((await ask(s, { cmd: "run-release", token: first.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(first.id), "quit");
	r.world.expose?.allyWaiting("sb-tower-wa");
	await until(() => r.runIds().length >= 2, "the device's next run to begin");
	r.world.ally.level.set(DEV, "reply");
	const next = await claimed(s, 2);
	assert.deepEqual(next.events.map((e) => e.id), [], "handed over at forward, not offered at reply");
	await until(() => r.world.ally.takenIds.includes("x1"), "the message to be dropped");
});

test("F001: the level a message was handed over under outlives a server restart: a downgrade after it drops the message", async () => {
	const s = await started();
	r.world.ally.level.set(DEV, "dispatch");
	r.world.ally.add("x1", DEV, "deploy it");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(run.id), "quit");
	await restart(s);
	r.world.ally.level.set(DEV, "forward");
	await until(() => (r.world.expose?.allyWaiting("sb-tower-wa"), r.runIds().length > 1 || r.world.ally.takenIds.includes("x1")), "the message to go, or a run to take it");
	assert.equal(r.runIds().length, 1, "no run begun for it at forward");
	assert.deepEqual(r.world.ally.takenIds, ["x1"]);
});

/** wA's run forwards the car slip to Beta's tower; the forward's first send waits at `gate`. */
const slipToBeta = async () => {
	const clock = (r.world.runClock = fakeClock());
	r.world.runTimers = { callGrace: 120_000 };
	const s = await started();
	assert.equal((await ask(s, { cmd: "ensure-tower", workspace: "wB" })).ok, true);
	r.world.sessions.push({ id: "sb-tower-wb", name: "tower · Beta" } as never);
	towerClient().incoming(COORD, { id: "m1", content: { text: SLIP } } as never);
	const run = await claimed(s, 1), slip = run.events[0]!.id;
	const gate = deferred(), client = towerClient(), send = client.send.bind(client), seen = { entered: 0, fail: false };
	client.send = async (to, options) => {
		if (to === "sb-tower-wb" && fieldsOf(options.text)?.fwd === slip) {
			if (++seen.entered === 1) await gate.p;
			if (seen.fail) return (client.sent.push({ to, text: options.text }), { id: options.messageId ?? "m", delivered: false, reason: "Receiver did not confirm receipt within 5000ms", delivery: "unknown" as const });
		}
		const got = await send(to, options);
		// What reaches Beta's tower identity is handed to it, as the broker does: a test world's clients only record their sends.
		if (to === "sb-tower-wb") r.world.client("sb-tower-wb")?.incoming({ id: "sb-tower-wa", name: "tower · Alpha" } as never, { id: options.messageId ?? "m", content: { text: options.text } } as never);
		return got;
	};
	const old = run.tool("tower_send", { workspace: "wB", forward: slip, message: "the slip" }, slip);
	await until(() => seen.entered === 1, "the forward to be under way");
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	clock.advance(120_001);
	await until(() => readQueue(r.world.slot, "wA", true).some((e) => e.id === slip), "the slip parked past the grace");
	const toBeta = () => client.sent.filter((m) => m.to === "sb-tower-wb" && fieldsOf(m.text)?.fwd === slip).length;
	return { s, slip, gate, seen, old, toBeta };
};

test("F002: Deliver again is open while the parked event's old call may still deliver it: the next run's forward and the old call's late one carry the slip's delivery id, so Beta's tower keeps one copy", async () => {
	const { s, slip, gate, old, toBeta } = await slipToBeta(), client = towerClient();
	assert.equal((await ask(s, { cmd: "tower-deliver", workspace: "wA", id: slip })).ok, true);
	const next = await claimed(s, 2);
	assert.deepEqual(next.events.map((e) => e.id), [slip]);
	assert.equal((await next.tool("tower_send", { workspace: "wB", forward: slip, message: "the slip" }, slip)).ok, true);
	gate.open();
	assert.equal((await old).ok, true);
	assert.equal(toBeta(), 2, "sent twice");
	const ids = client.sent.filter((m) => m.to === "sb-tower-wb" && fieldsOf(m.text)?.fwd === slip).map((m) => fieldsOf(m.text)?.dlv);
	assert.deepEqual(ids, [ids[0], ids[0]], "one delivery id: the same slip's forward to the same tower");
	assert.equal([...readQueue(r.world.slot, "wB"), ...readQueue(r.world.slot, "wB", true)].filter((e) => fieldsOf(e.text)?.fwd === slip).length, 1, "Beta's tower keeps one copy");
});

test("F002: once the parked event's old call has failed, Deliver again hands it to the next run", async () => {
	const { s, slip, gate, seen, old } = await slipToBeta();
	seen.fail = true;
	gate.open();
	assert.equal((await old).ok, false);
	assert.equal((await ask(s, { cmd: "tower-deliver", workspace: "wA", id: slip })).ok, true);
	const next = await claimed(s, 2);
	assert.deepEqual(next.events.filter((e) => e.kind === "intercom").map((e) => e.id), [slip]);
});

test("F003: an ally run's tower_send with inReplyTo settles the message that carries that ask, not the one its turn began with", async () => {
	const s = await started();
	const A = "1".repeat(32), B = "2".repeat(32);
	r.world.ally.add("x1", DEV, "first request", { awaitsReply: A });
	r.world.ally.add("x2", DEV, "an unrelated second request", { awaitsReply: B });
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	assert.deepEqual(run.events.map((e) => e.id), ["x1", "x2"]);
	r.world.linkAnswers.set("send", () => ({ ok: true, text: "Sent to the device.", details: {} }));
	const sent = await run.tool("tower_send", { device: DEV, message: "the answer to the first", inReplyTo: A }, "x2");
	assert.equal(sent.ok, true, JSON.stringify(sent));
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, ["x1"]);
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	await until(() => r.world.ally.takenIds.includes("x1"), "the answered message to go");
	assert.deepEqual(r.world.ally.takenIds, ["x1"]);
	assert.deepEqual(r.world.ally.waiting("sb-tower-wa").map((x) => x.id), ["x2"]);
});

const waitsFrom = (what: string) => stamp({ from: { id: COORD.id, name: COORD.name, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [{ id: "sb-tower-wa", name: "tower", role: "tower", workspace: "Alpha" }], reply: true, why: "blocked", waitsOn: { short: "abcdef", owner: "work-on", what } }, `waits on the Mac: ${what}`);

test("F003: a tower_reply to a raiser settles, for the tower_done guard too, the one waits-on call it answers, not every waits-on call of that raiser", async () => {
	const s = await started();
	towerClient().incoming(COORD, { id: "m1", content: { text: waitsFrom("merge !13") } } as never);
	towerClient().incoming(COORD, { id: "m2", content: { text: waitsFrom("deploy v2") } } as never);
	const run = await claimed(s, 1);
	const [one, two] = run.events;
	assert.equal((await run.tool("tower_reply", { to: COORD.id, message: "the Mac merges !13" }, one!.id)).ok, true);
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, [one!.id]);
	const held = await run.done("- answered work-on's waits");
	assert.equal(held.ok, false, JSON.stringify(held));
	assert.match(String(held.error), new RegExp(`^Event ${two!.id} \\(call_tower from work-on\\) waits on device abcdef`));
});

test("F006: a tower_done whose note could not be written covers nothing: the error leaves no covered, and the event goes back at the run's end", async () => {
	const s = await started();
	towerClient().incoming(RM, { id: "m1", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	mkdirSync(join(towerDir(r.world.slot, "wA"), "notes.jsonl"));
	const failed = await run.done("- RM's news needs nobody");
	assert.equal(failed.ok, false, JSON.stringify(failed));
	assert.equal(readRun(r.world.slot, "wA", run.id)!.covered, undefined);
	assert.equal((await ask(s, { cmd: "run-release", token: run.token, reason: "new" })).ok, true);
	assert.equal(await outcomeOf(run.id), "quit");
	assert.deepEqual(queued().map((e) => [e.text, e.flag]), [[NEWS, "returned"]]);
});

test("F006: what a tower_done's note covers is in the note's own row: a restart over a run record that lost it still ends the run as done", async () => {
	const s = await started();
	towerClient().incoming(RM, { id: "m1", content: { text: NEWS } } as never);
	const run = await claimed(s, 1);
	assert.equal((await run.done("- RM's news needs nobody")).ok, true);
	const { covered: _covered, ...lost } = readRun(r.world.slot, "wA", run.id)!;
	writeFileSync(join(towerDir(r.world.slot, "wA"), "runs", `${run.id}.json`), JSON.stringify(lost));
	await restart(s);
	exit(run.id);
	assert.equal(await outcomeOf(run.id), "done");
	assert.deepEqual(queued(), []);
});

test("F009: an ally run's send that answers while the run's end closes its pane still settles its message: the device's next run is not given it", async () => {
	const close = deferred();
	let closing = "", closed = false;
	const runFor = r.world.herdr.runFor.bind(r.world.herdr);
	r.world.herdr.runFor = (self) => {
		const base = runFor(self);
		return async (args) => {
			if (args[0] === "pane" && args[1] === "close" && closing && args[2] === closing) (closed = true, await close.p);
			return base(args);
		};
	};
	const s = await started();
	r.world.ally.add("x1", DEV, "is the build green?");
	r.world.expose?.allyWaiting("sb-tower-wa");
	const run = await claimed(s, 1);
	closing = r.world.pis.get(run.id)!.pane;
	const link = deferred();
	let entered = 0;
	r.world.linkAnswers.set("send", async () => (entered++, await link.p, { ok: true, text: "Sent to the device.", details: {} }));
	const send = run.tool("tower_send", { device: DEV, message: "green" }, "x1");
	await until(() => entered > 0, "the send to be under way");
	const leaving = ask(s, { cmd: "run-release", token: run.token, reason: "new" });
	await until(() => closed, "the end to be closing the pane");
	link.open();
	assert.equal((await send).ok, true);
	assert.deepEqual(readRun(r.world.slot, "wA", run.id)!.acted, ["x1"], "the ack is kept while the pane closes");
	close.open();
	assert.equal((await leaving).ok, true);
	await until(() => r.world.ally.takenIds.includes("x1"), "the settled message handed back");
	assert.equal(r.runIds().length, 1);
});

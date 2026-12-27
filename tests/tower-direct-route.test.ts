import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeHeir } from '../src/carry.ts';
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { bodyOf, fieldsOf, stamp } from "../src/header.ts";
import type { Session } from "../src/herdr.ts";
import { callControl } from "../src/server/socket.ts";
import { sendOf } from "../src/server/towerdirect.ts";
import { deliveryId } from "../src/server/towerseen.ts";
import { readQueue } from "../src/server/towerstore.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { topicsDir, writeTopic } from "../src/topic.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";
import { repos } from "./topic-fixture.ts";

// Tower direct, the route (docs/specs/2026-12-02-tower-direct.md §4, Phase 2): a `call_tower` why=route whose route exactly one live main's topic covers goes to that main by code, under the tower identity, stamped with its
// sender (`fwd-from`), which the main owes the result; zero or several covering mains, a net that cannot be read, or a hand-off that fails wake the tower with the full text and sb's note on one event.
// `towerRuns.direct: false` turns it off.

let world: TowerWorld;
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.runTimers = { hold: 300 };
});
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const tower = () => world.client("sb-tower-wa")!;
const tower0 = { name: "tower", id: "sb-tower-wa", role: "tower" as const, workspace: "Alpha" };
const setup = async () => {
	const s = await world.start();
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	return s;
};
const main = (id: string, name: string, pane: string, tab: string, ws = { id: "wA", label: "Alpha" }): Session => {
	world.herdr.addPane(pane, tab).tokens = { sb_role: "main" };
	const s = { id, name, herdrLocation: { status: "idle", workspace: ws, tab: { id: tab, label: name }, paneId: pane } };
	world.sessions.push(s);
	return s;
};
const topic = (session: string, name: string, repos: string[]) => writeTopic(topicsDir(world.stateDir), { v: 1, session, name, scope: `${name} work`, repos, by: "tower", at: Date.now() });
/** A route call as call_tower writes it: why=route, and the repository in route=. */
const route = (from: Session, id: string, repo: string, text: string) => ({ id, content: { text: stamp({ from: { name: from.name!, id: from.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: true, why: "route", route: repo }, text) } });
const logLines = (event: string) => { try { return readFileSync(join(world.stateDir, "server.log"), "utf8").split("\n").filter((l) => l.includes(` ${event} `)); } catch { return []; } };
const sentTo = (id: string) => tower().sent.filter((m) => m.to === id);
const runs = () => [...world.pis.keys()].filter((k) => /^[0-9a-f]{16}$/.test(k));
const derived = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 16);
const WORK = "fix ttt's claim race; the boss: 「ttt 交給 ttt main」";
/** Real checkouts (tower dispatch D5): code offers only to a main whose topic is an app folder or deeper, so the covering main's topic is ttt's apps/fe2. */
const R = repos(), APP = join(R.ttt, "apps", "fe2");
/** What the covering main reads: the sender's words as they came, then sb's line naming whom the result goes to (a moment's text, not main.md's: docs/specs/2026-11-26-just-in-time-prompts.md). */
const HANDED = `${WORK}\n\n(sb: handed to you because your topic covers this work. Send the result to session main-sb, which asked for it, with intercom send (to: "main-sb"), not to the tower.)`;
/** The sender, and two mains whose topics cover `ttt` (or one, with `one`). */
const cast = (one = false) => {
	const sb = main("main-sb", "sb main", "wA:p1", "wA:t1"), ttt = main("main-ttt", "ttt main", "wA:p2", "wA:t2");
	topic(sb.id, "sb tower and releases", ["pi-straw-boss"]);
	topic(ttt.id, "ttt fixes", [APP, "pi-team-work"]);
	if (!one) topic(main("main-ttt2", "ttt main 2", "wA:p3", "wA:t3").id, "ttt claims", [R.ttt]);
	return { sb, ttt };
};
/** The run the event woke, claimed, with the event it took. */
const takeRun = async (s: Running) => {
	await until(() => runs().length >= 1, "a run to start", 3000);
	const id = runs()[0]!, pi = world.pis.get(id)!;
	await until(() => readRun(world.slot, "wA", id)?.pid, "the run's pid to be recorded");
	const got = await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` });
	const event = (await ask(s, { cmd: "run-poll", token: got.token, idle: true })).event as { id: string; text: string };
	await ask(s, { cmd: "run-taken", token: got.token, id: event.id });
	return { token: got.token, brief: String(got.brief), event, tool: (tool: string, args: Record<string, unknown>) => ask(s, { cmd: "run-tool", token: got.token, tool, args }) };
};

test("a run forwards a route event with tower_reply forward: a pool item offered to that main (kind=dispatch, the sender's words as they came) and no text forward; tower_send forwards no route (tower dispatch D4)", async () => {
	const s = await setup();
	const { sb } = cast();
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	const run = await takeRun(s);
	assert.match(run.event.text, /Mains of this workspace whose topic covers it: ttt main .*ttt main 2/);
	assert.match(String((await run.tool("tower_send", { message: "x", forward: run.event.id })).error), /is a route call: hand its work to the one main that takes it with tower_reply/);
	const done = await run.tool("tower_reply", { to: "main-ttt", message: "ignored", forward: run.event.id });
	assert.equal(done.ok, true, JSON.stringify(done));
	const got = sentTo("main-ttt").at(-1)!, f = fieldsOf(got.text)!;
	assert.deepEqual([f.kind, f.role, f.fwd, f["fwd-from"], f.reply], ["dispatch", "tower", undefined, undefined, "none"]);
	assert.ok(bodyOf(got.text).endsWith(`\n\n${WORK}`));
	const { readExpects } = await import("../src/server/towerrunstore.ts");
	assert.deepEqual(readExpects(world.slot, "wA", Date.now()).map((e) => e.to), [], "the result goes to the sender, so the tower waits for no answer");
});

// --- the direct route (§4) ---------------------------------------------------------------------------------------------------------------------------------------------------------

import {saveReportMarks} from '../src/server/boxnotice.ts';
for(const covers of [true,false])test(`neither direct nor forwarded routes offer work to the old main; successor covers: ${covers}`,async()=>{
 const s=await setup(),{sb,ttt}=cast(true),next=main('main-ttt2','ttt main','wA:p3','wA:t3');
 topic(next.id,'successor',[covers?APP:join(R.ttt,'apps','elsewhere')]);writeHeir(world.stateDir,ttt.id,next.id,Date.now());
 const offered=(id:string)=>sentTo(id).filter(m=>fieldsOf(m.text)?.kind==='dispatch').length;
 tower().incoming(sb,route(sb,'handover',APP,WORK));
 await until(()=>offered(ttt.id)+offered(next.id)+runs().length>0,'dispatch or wake');
 assert.equal(offered(ttt.id),0);
 if(covers){assert.equal(offered(next.id),1);assert.equal(runs().length,0);return;}
 const run=await takeRun(s),done=await run.tool('tower_reply',{to:ttt.id,message:'ignored',forward:run.event.id});
 assert.ok(!done.ok);assert.match(done.error??'',/handed over to session main-ttt2/);assert.equal(offered(ttt.id),0);
});
test('a drain sends the deadline to the route caller without offering work or waking a run',async()=>{
 await setup();const {sb}=cast(true),at=Date.now();
 saveReportMarks(join(world.stateDir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:'desk',at,until:at+3600000}}});
 tower().incoming(sb,route(sb,'r1',APP,WORK));await until(()=>sentTo('main-sb').length===1,'the answer');
 assert.match(bodyOf(sentTo('main-sb')[0]!.text),/draining until .*Z/);assert.equal(sentTo('main-ttt').length,0);
});
test("one live main with an app-level topic covers the route: it is offered a pool item under the tower identity (kind=dispatch, the sender's words as they came); the sender hears line 1; the logbook has the offer for the next run's brief; no run starts", async () => {
	const s = await setup();
	const { sb } = cast(true);
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /kind=route from=main-sb outcome=delivered/);
	const got = sentTo("main-ttt").at(-1)!, f = fieldsOf(got.text)!;
	assert.deepEqual([f.kind, f.role, f.id, f.reply, f.fwd], ["dispatch", "tower", "sb-tower-wa", "none", undefined]);
	assert.ok(bodyOf(got.text).endsWith(`\n\n${WORK}`), "the request as it came");
	assert.equal(f.dlv, deliveryId(derived("r1"), `dispatch\nmain-ttt`));
	await until(() => sentTo("main-sb").length === 1, "the sender's line");
	assert.match(bodyOf(sentTo("main-sb")[0]!.text), /^sb: your work in .*apps\/fe2 became pool item p_[a-z2-7]{10} «fix ttt's claim race; the boss: 「ttt 交給 ttt main」», offered to ttt main \(session main-ttt\), whose topic covers it; it answers by \d\d:\d\d\. sb tells you who takes it\. No tower run woke\.$/);
	assert.equal(sentTo("main-sb")[0]!.noWake, true);
	const { readBook, bookText } = await import("../src/server/logbook.ts");
	assert.deepEqual(readBook(world.stateDir, Date.now()).entries.map((e) => [e.kind, e.from.id, e.to?.id]), [["route", "main-sb", "main-ttt"]]);
	assert.match(bookText(world.stateDir, Date.now()), /route from «sb main» \(main-sb\) to «ttt main» \(main-ttt\) in «.*fe2»: «p_[a-z2-7]{10} fix ttt's claim race/);
	await until(() => tower().receipts.some((r) => r.messageId === "r1"), "the receipt");
	assert.deepEqual(readQueue(world.slot, "wA"), []);
	assert.deepEqual(runs(), []);
	tower().incoming(sb, { id: "b1", content: { text: stamp({ from: { name: sb.name!, id: sb.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: true, why: "blocked" }, "who owns the release?") } });
	const run = await takeRun(s);
	assert.match(run.brief, /Logbook since your last run: milestones, heads-ups and route hand-offs[^\n]*\n- \d\d:\d\d route from «sb main» \(main-sb\) to «ttt main» \(main-ttt\)/);
});

test("a route only whole-repository topics cover wakes a run with [whole repo] (M6), and the log says why", async () => {
	const s = await setup();
	const sb = main("main-sb", "sb main", "wA:p1", "wA:t1"), whole = main("main-w", "ttt whole", "wA:p2", "wA:t2");
	topic(sb.id, "sb", ["pi-straw-boss"]);
	topic(whole.id, "ttt", [R.ttt]);
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(logLines("tower-direct")[0]!, /outcome=fallback why=whole-repo/);
	assert.equal(sentTo("main-w").length, 0);
	const run = await takeRun(s);
	assert.match(run.event.text, /ttt whole \(session main-w\), topic «ttt»: ttt work \(ttt\) \[whole repo\]\. Offer it to the one whose scope fits: tower_reply \{to: <session id>, forward: "<event id>"\}/);
});

test("a blocked own-topic request wakes a tower run even with one covering main", async () => {
	const s = await setup(), { sb, ttt } = cast(true), message = "widen my topic to take ttt: related work";
	tower().incoming(sb, { id: "b1", content: { text: stamp({ from: { name: sb.name!, id: sb.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: true, why: "blocked" }, message) } });
	assert.ok((await takeRun(s)).event.text.includes(message));
	assert.deepEqual(sentTo(ttt.id), []);
});

test("the covering main may be in another workspace of this computer", async () => {
	await setup();
	const sb = main("main-sb", "sb main", "wA:p1", "wA:t1"), far = main("main-far", "ttt far", "wB:p1", "wB:t1", { id: "wB", label: "Beta" });
	topic(sb.id, "sb", ["pi-straw-boss"]);
	topic(far.id, "ttt", [APP]);
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => logLines("tower-direct").length === 1, "the direct line");
	assert.match(logLines("tower-direct")[0]!, /outcome=delivered/);
	assert.equal(fieldsOf(sentTo("main-far").at(-1)!.text)!.kind, "dispatch");
	assert.deepEqual(runs(), []);
});

test("the sender's own topic covers the route: it hears to do the work itself, and no run starts", async () => {
	await setup();
	const { sb } = cast(true);
	tower().incoming(sb, route(sb, "r1", "pi-straw-boss/src", "add a flag"));
	await until(() => sentTo("main-sb").length === 1, "the sender's line");
	assert.match(bodyOf(sentTo("main-sb")[0]!.text), /^sb: your own topic «sb tower and releases» \(pi-straw-boss\) covers pi-straw-boss\/src: do the work yourself\. No tower run woke\.$/);
	assert.notEqual(sentTo("main-sb")[0]!.noWake, true, "it must act, so it wakes");
	assert.match(logLines("tower-direct")[0]!, /kind=route from=main-sb outcome=refused/);
	assert.equal(sentTo("main-ttt").length, 0);
	assert.deepEqual(runs(), []);
});

test("no live main covers the route: the tower wakes once, with sb's notice and the full call on one event", async () => {
	const s = await setup();
	const { sb } = cast(true);
	tower().incoming(sb, route(sb, "r1", "/w/anchorloop", WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /No live main's topic covers it: open one with boss_open_main/);
	assert.match(logLines("tower-direct")[0]!, /kind=route from=main-sb outcome=fallback why=none/);
	const run = await takeRun(s);
	assert.match(run.event.text, /No live main's topic covers it/);
	assert.ok(run.event.text.includes(WORK), "the full call is on the same event");
	assert.equal(sentTo("main-ttt").length, 0);
});

test("several live mains cover the route: the tower wakes once with the notice naming them, and no main is handed anything", async () => {
	const s = await setup();
	const { sb } = cast();
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(logLines("tower-direct")[0]!, /outcome=fallback why=several/);
	const run = await takeRun(s);
	assert.match(run.event.text, /Mains of this workspace whose topic covers it: ttt main \(session main-ttt\).*; ttt main 2 \(session main-ttt2\)/);
	assert.equal(sentTo("main-ttt").length + sentTo("main-ttt2").length, 0);
});

test("an offer whose delivery failed wakes the tower and does not count, so the run's forward to that main is the same item and delivery", async () => {
	const s = await setup();
	const { sb } = cast(true);
	const client = tower(), send = client.send.bind(client);
	let lose = true;
	client.send = async (to, options) => (lose && fieldsOf(options.text)?.kind === "dispatch" ? (client.sent.push({ to, text: options.text }), { id: options.messageId ?? "m", delivered: false, reason: "Session left", delivery: "failed" as const }) : send(to, options));
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	const e = readQueue(world.slot, "wA")[0]!;
	assert.equal(e.dlv, derived("r1"));
	assert.match(String(e.note), /sb offered it to ttt main \(session main-ttt\) first, and the offer did not reach it, so it does not count/);
	assert.match(logLines("tower-direct")[0]!, /outcome=fallback why=delivery/);
	lose = false;
	const run = await takeRun(s);
	const done = await run.tool("tower_reply", { to: "main-ttt", message: "x", forward: run.event.id });
	assert.equal(done.ok, true, JSON.stringify(done));
	const [direct, forwarded] = sentTo("main-ttt").map((m) => m.text);
	assert.equal(fieldsOf(forwarded!)?.dlv, fieldsOf(direct!)?.dlv, "the same delivery id");
	assert.equal(fieldsOf(forwarded!)?.item, fieldsOf(direct!)?.item, "the same item");
});

test("receipt last: the sender's call is receipted only once its hand-off is done, so a server that stops meanwhile gets the retry", async () => {
	await setup();
	const { sb } = cast(true);
	const client = tower(), send = client.send.bind(client);
	let release!: () => void, entered = false;
	const held = new Promise<void>((done) => (release = done));
	client.send = async (to, options) => (fieldsOf(options.text)?.kind === "dispatch" ? ((entered = true), await held, send(to, options)) : send(to, options));
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => entered, "the hand-off under way");
	for (let n = 0; n < 5; n++) await new Promise((done) => setImmediate(done));
	assert.equal(tower().receipts.some((r) => r.messageId === "r1"), false, "no receipt while the hand-off is under way");
	release();
	await until(() => tower().receipts.some((r) => r.messageId === "r1"), "the receipt after the hand-off");
	assert.equal(sentTo("main-ttt").length, 1);
});

test("a hand-off the main did not take falls back to the tower with sb's note; nothing is recorded as handed", async () => {
	await setup();
	const { sb } = cast(true);
	tower().deliver = { delivered: false, reason: "Session left", delivery: "failed" };
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /first, and the offer did not reach it, so it does not count \(delivery_failed Session left\)/);
	const { readBook } = await import("../src/server/logbook.ts");
	assert.deepEqual(readBook(world.stateDir, Date.now()).entries, []);
});

test("a retry of a route call under the same id is handed on once; a server that stopped before its receipt hands the retry on under the same delivery id", async () => {
	await setup();
	const { sb } = cast(true);
	const m = route(sb, "r1", APP, WORK);
	tower().incoming(sb, m);
	tower().incoming(sb, m);
	await until(() => logLines("tower-direct").length >= 1, "the direct line");
	tower().incoming(sb, { ...m, id: "r1~r1" });
	await until(() => sentTo("main-sb").length >= 1, "the sender's line");
	await until(() => tower().receipts.filter((r) => r.messageId.startsWith("r1")).length >= 2, "the receipts");
	assert.equal(sentTo("main-ttt").length, 1);
	// The intake's memory gone (a restart before the receipt): the same message is handed on again with the same stamp, which the main's dedupe and the logbook's keep as one.
	const { directRoute } = await import("../src/server/towerdirect.ts");
	const posted: Record<string, string>[] = [], booked: string[] = [];
	const deps = { stateDir: world.stateDir, read: async () => ({ sessions: world.sessions, ps: await (await import("../src/herdr.ts")).panes(world.herdr.runFor("none")) }), handOff: async (_to: string, _b: string, st: Record<string, string>) => (posted.push(st), { status: "sent" }), book: (e: { msg: string }) => void booked.push(e.msg) };
	for (const id of ["r1", "r1~r2"]) await directRoute(deps as never, fakeCall(m.content.text, id).call, APP);
	assert.deepEqual(posted[0], posted[1]);
	assert.deepEqual(booked, ["r1", "r1"]);
});

test("towerRuns.direct false: a route call one main covers is queued for the tower with sb's notice, as before", async () => {
	world.setDirect(false);
	await setup();
	const { sb } = cast(true);
	tower().incoming(sb, route(sb, "r1", APP, WORK));
	await until(() => readQueue(world.slot, "wA").length === 1, "the event");
	assert.match(String(readQueue(world.slot, "wA")[0]!.note), /Mains of this workspace whose topic covers it: ttt main/);
	assert.deepEqual(logLines("tower-direct"), []);
	assert.equal(sentTo("main-ttt").length, 0);
});

/** A direct call with fakes for the gate's steps. */
const fakeCall = (text: string, id = "r1") => {
	const got = { queued: [] as { note: string; dlv?: string }[], seen: 0, replies: [] as string[], lines: [] as Record<string, string>[] };
	return { got, call: { ws: "wA", from: { id: "main-sb", name: "sb main" }, message: { id, text }, reply: async (t: string) => void got.replies.push(t), queue: (note: string, dlv?: string) => void got.queued.push({ note, ...(dlv ? { dlv } : {}) }), seen: () => void got.seen++, log: (_e: string, f: Record<string, string>) => void got.lines.push(f) } };
};

test("the route path's own fallbacks: an unreadable net, a sender or a covering main opened for a teammate's device; each queues one event with its note and the delivery key", async () => {
	const { directRoute } = await import("../src/server/towerdirect.ts");
	const sb = { id: "main-sb", name: "sb main", herdrLocation: { workspace: { id: "wA", label: "Alpha" }, tab: { id: "t1", label: "sb" }, paneId: "p1" } };
	const ttt = { id: "main-ttt", name: "ttt main", herdrLocation: { workspace: { id: "wA", label: "Alpha" }, tab: { id: "t2", label: "ttt" }, paneId: "p2" } };
	topic("main-ttt", "ttt fixes", ["ttt"]);
	const net = (tokens: Record<string, Record<string, string>> = {}) => async () => ({ sessions: [sb, ttt] as never, ps: [{ pane_id: "p1", tokens: { sb_role: "main", ...tokens.p1 } }, { pane_id: "p2", tokens: { sb_role: "main", ...tokens.p2 } }] as never });
	const deps = (over: Record<string, unknown>) => ({ stateDir: world.stateDir, read: net(), handOff: async () => ({ status: "sent" }), book() {}, ...over }) as never;
	const text = route(sb as never, "r1", "ttt", WORK).content.text;
	const blind = fakeCall(text);
	await directRoute(deps({ read: async () => { throw new Error("herdr is down"); } }), blind.call, "ttt");
	assert.match(blind.got.queued[0]!.note, /sb could not read the net \(herdr is down\): board_read \{only:"towers"\} shows each main's topic/);
	assert.deepEqual([blind.got.queued[0]!.dlv, blind.got.seen, blind.got.lines[0]!.outcome], [derived("r1"), 0, "fallback"]);
	const peer = fakeCall(text);
	await directRoute(deps({ read: net({ p1: { sb_opened_by: "link:dddd" } }) }), peer.call, "ttt");
	assert.match(peer.got.queued[0]!.note, /its sender was opened for a teammate's device/);
	const peerMain = fakeCall(text);
	await directRoute(deps({ openedAnywhere: (id: string) => (id === "main-ttt" ? "dddd" : undefined) }), peerMain.call, "ttt");
	assert.match(peerMain.got.queued[0]!.note, /sb did not hand it to ttt main \(session main-ttt\): it was opened for a teammate's device/);
	const ok = fakeCall(text);
	await directRoute(deps({}), ok.call, "ttt");
	assert.deepEqual([ok.got.queued.length, ok.got.seen, ok.got.lines[0]!.outcome], [0, 1, "delivered"]);
});

// --- the owed reply (§4, Owed reply) -----------------------------------------------------------------------------------------------------------------------------------------------

test("a tower's hand-off stamped fwd-from is owed to that sender, answered with an intercom send to it and cleared by that send, not by a call_tower; fwd-from from no tower, or naming the main itself, changes nothing", async () => {
	const { owedOf, reminder } = await import("../src/owed.ts");
	const NOW = Date.UTC(2026, 11, 2, 2, 0);
	const msg = (id: string, from: { id: string; name: string }, text: string) => ({ type: "custom_message", customType: "intercom_message", details: { from, message: { id, content: { text }, receiverReceivedAt: NOW - 60_000 } } });
	const handed = (fwdFrom: string, role: "tower" | "main" = "tower", id = "sb-tower-wa") => stamp({ from: { name: "tower", id, role, workspace: "Alpha" }, kind: "tower_reply", scope: "session", to: [{ name: "ttt main", id: "main-ttt", role: "main" }], reply: true, fwd: derived("r1"), fwdFrom }, HANDED.replace(/main-sb/g, fwdFrom));
	const TOWER = { id: "sb-tower-wa", name: "tower" };
	const assistant = { type: "message", message: { role: "assistant", content: [{ type: "text", text: "working" }] } };
	const list = owedOf([msg("h1", TOWER, handed("main-sb")), assistant], "main-ttt", NOW);
	assert.deepEqual(list.map((o) => [o.id, o.from.id, o.tower, o.native, o.text]), [["h1", "main-sb", false, false, WORK]]);
	assert.match(reminder(list, NOW)!, /- main-sb \(main-sb\), 1 min ago: «fix ttt's claim race.*» \(message h1\): answer with intercom send \(to: "main-sb"\) without replyTo/);
	const toTower = { type: "message", message: { role: "toolResult", toolName: "call_tower", toolCallId: "c", details: { towerId: "sb-tower-wa" } } };
	assert.equal(owedOf([msg("h1", TOWER, handed("main-sb")), assistant, toTower], "main-ttt", NOW).length, 1, "a call_tower answers the tower, not the sender");
	const sent = { type: "custom", customType: "intercom_sent", data: { to: "main-sb", message: { text: "done: merged the fix" } } };
	assert.deepEqual(owedOf([msg("h1", TOWER, handed("main-sb")), assistant, sent], "main-ttt", NOW), [], "a send to the sender clears it");
	const peer = { id: "main-x", name: "x main" };
	assert.deepEqual(owedOf([msg("p1", peer, handed("main-sb", "main", "main-x"))], "main-ttt", NOW).map((o) => o.from.id), ["main-x"], "only a tower's stamp names whom the work is owed to");
	// towerroute-F001: `role=tower` is the sender's own header text; only the broker's id says a tower identity sent it.
	assert.deepEqual(owedOf([msg("p2", peer, handed("main-victim", "tower", "main-x"))], "main-ttt", NOW).map((o) => o.from.id), ["main-x"], "a spoofed role=tower names nobody to owe the work to");
	assert.deepEqual(owedOf([msg("h2", TOWER, handed("main-ttt"))], "main-ttt", NOW), [], "work handed back to its own sender owes nobody");
});

test("towerroute-F002: a route call from a tower identity stays on today's path: the tower wakes with the notice as before, and a run hands it on with its own message, not a forward", async () => {
	const s = await setup();
	cast(true);
	const far = { id: "sb-tower-wb", name: "tower" } as Session;
	const call = { id: "t1", content: { text: stamp({ from: { name: "tower", id: far.id, role: "tower", workspace: "Beta" }, kind: "call_tower", scope: "tower", to: [tower0], reply: true, why: "route", route: APP }, WORK) } };
	tower().incoming(far, call);
	await until(() => readQueue(world.slot, "wA").length === 1, "one event");
	assert.match(logLines("tower-direct")[0]!, /kind=route from=sb-tower-wb outcome=fallback why=tower/);
	assert.equal(sentTo("main-ttt").length, 0, "no hand-off: its main would owe a tower an intercom send");
	const run = await takeRun(s);
	assert.match(run.event.text, /Offer it to the one whose scope fits: tower_reply \{to: <session id>, forward: "<event id>"\}/);
	// Tower dispatch D4: the run's forward now offers it as a pool item, with the forwarding tower as its requester (the refusal of a tower's route went, RV-F011).
	const done = await run.tool("tower_reply", { to: "main-ttt", message: "x", forward: run.event.id });
	assert.equal(done.ok, true, JSON.stringify(done));
	assert.equal(fieldsOf(sentTo("main-ttt").at(-1)!.text)!.kind, "dispatch");
	assert.match(String(done.text), /It is that main.s once it takes it, and no report comes/);
});

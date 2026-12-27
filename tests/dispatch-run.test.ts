import assert from "node:assert/strict";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { join } from "node:path";
import { homedir } from "node:os";
import { afterEach, beforeEach, test } from "node:test";
import { bodyOf, fieldsOf, stamp } from "../src/header.ts";
import type { Session } from "../src/herdr.ts";
import { type Dispatched, handedNotice, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { claimItem, findItem, poolKey, postItem, postItemOnce, readItem, readItems } from "../src/pool/store.ts";
import { callControl } from "../src/server/socket.ts";
import { readExpects, readRun } from "../src/server/towerrunstore.ts";
import { readBook } from "../src/server/logbook.ts";
import { readTopic, topicCovers, topicsDir, writeTopic } from "../src/topic.ts";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { type Running, until } from "./server-world.ts";
import { repos } from "./topic-fixture.ts";
import { TowerWorld } from "./tower-world.ts";
import { World } from "./fakes.ts";
import { itemOfEvent } from "../src/server/dispatch.ts";

// Tower dispatch D4 (docs/specs/2026-12-11-tower-dispatch.md §4): the tower-side API. A run's `tower_reply {forward}` offers a work event as a pool item, `boss_open_main {forward}` opens a main that claims it,
// a plain open posts one, and an open for a repository another workspace holds hands the item to that workspace's tower. Run through the real server and a run's tool calls.

let world: TowerWorld;
let r: ReturnType<typeof repos>;
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.setDirect(false);
	world.runTimers = { hold: 300 };
	r = repos();
});
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (s: Running, cmd: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const tower = () => world.client("sb-tower-wa")!;
const tower0 = { name: "tower", id: "sb-tower-wa", role: "tower" as const, workspace: "Alpha" };
const runs = () => [...world.pis.keys()].filter((k) => /^[0-9a-f]{16}$/.test(k));
async function setup() {
	const s = await world.start();
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	// The pi of a new tab joins as a main under the session id `--session-id` reserved for it (a pool open), else as opened-<n>.
	const orig = world.herdr.onAgentStart!;
	let n = 0;
	world.herdr.onAgentStart = (p, args) => {
		orig(p, args);
		if (args.includes("--sb-run")) return;
		const at = args.indexOf("--session-id"), id = at >= 0 ? args[at + 1]! : `opened-${++n}`;
		p.tokens.sb_role = "main";
		world.sessions.push({ id, name: args[args.indexOf("--name") + 1]!, herdrLocation: { status: "idle", workspace: { id: p.workspace_id, label: "Alpha" }, tab: { id: p.tab_id, label: "x" }, paneId: p.pane_id } as never });
	};
	return s;
}
const main = (id: string, pane: string, cwd: string, o: { role?: string; duty?: string; ws?: string } = {}): Session => {
	const ws = o.ws ?? "wA", p = world.herdr.addPane(`${ws}:${pane}`, `${ws}:t-${pane}`);
	p.tokens = { sb_role: o.role ?? "main", ...(o.duty ? { sb_duty: o.duty } : {}) };
	Object.assign(p, { cwd });
	const s = { id, name: `${id} name`, cwd, herdrLocation: { status: "idle", workspace: { id: ws, label: ws === "wA" ? "Alpha" : "Beta" }, tab: { id: `${ws}:t-${pane}`, label: id }, paneId: `${ws}:${pane}` } };
	world.sessions.push(s);
	return s;
};
const topic = (session: string, repos: string[]) => writeTopic(topicsDir(world.stateDir), { v: 1, session, name: session, scope: `${session} scope`, repos, by: "tower", at: Date.now() });
const routeCall = (from: Session, id: string, route: string, text: string) => ({ id, content: { text: stamp({ from: { name: from.name!, id: from.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: true, why: "route", route }, text) } });
const takeRun = async (s: Running, n = 1) => {
	await until(() => runs().length >= n, `run ${n}`, 3000);
	const id = runs()[n - 1]!, pi = world.pis.get(id)!;
	await until(() => readRun(world.slot, "wA", id)?.pid, "the run's pid");
	let got: Reply | undefined;
	await until(async () => ((got = await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })), got.ok && !got.wait), "the claim");
	const events: { id: string; text: string }[] = [];
	for (;;) {
		const event = (await ask(s, { cmd: "run-poll", token: got!.token, idle: true })).event as { id: string; text: string } | undefined;
		if (!event) break;
		await ask(s, { cmd: "run-taken", token: got!.token, id: event.id });
		events.push(event);
	}
	return { events, tool: (tool: string, args: Record<string, unknown>) => ask(s, { cmd: "run-tool", token: got!.token, tool, args }) };
};
const sentTo = (id: string) => tower().sent.filter((m) => m.to === id);
const WORK = "Port the parser to the new AST\ncheck: npm test -- parser\nthe boss: 「交給 web」";

test("a run forwards a route: the main gets kind=dispatch with the body verbatim; a second offer, an offer to an integrator, a chatter or a main whose topic misses the path is refused with its reason", async () => {
	const s = await setup(), web = join(r.sb, "apps", "fe2");
	const api = main("api", "p1", r.ttt), fe = main("fe", "p2", r.sb), other = main("other", "p3", r.sb), integ = main("integ", "p4", r.sb, { duty: "integrator" }), chat = main("chat", "p5", r.sb, { role: "member" });
	topic(api.id, [r.ttt]);
	topic(fe.id, [web]);
	topic(other.id, [join(r.sb, "src")]);
	tower().incoming(api, routeCall(api, "r1", web, WORK));
	const run = await takeRun(s), ev = run.events.find((e) => e.text.includes("sb route"))!;
	assert.ok(ev, JSON.stringify(run.events));
	for (const [to, why] of [[integ.id, /a main of kind integrator: only a coordinator or standing main takes dispatched work/], [chat.id, /a chatter: only a coordinator or standing main/], [other.id, /topic does not cover pi-straw-boss\/apps\/fe2: open a main/]] as const) {
		const no = await run.tool("tower_reply", { to, message: "x", forward: ev.id });
		assert.match(String(no.error), why);
	}
	const done = await run.tool("tower_reply", { to: fe.id, message: "ignored", forward: ev.id });
	assert.equal(done.ok, true, JSON.stringify(done));
	assert.match(String(done.text), /^Offered p_[a-z2-7]{10} «Port the parser to the new AST» to fe name \(session fe\) until \d\d:\d\d\. sb tells api name where it went and who takes it; a decline or no answer comes back to you as dispatch_returned\.$/);
	const got = sentTo(fe.id).at(-1)!, f = fieldsOf(got.text)!;
	assert.deepEqual([f.kind, f.reply, f.id], ["dispatch", "none", "sb-tower-wa"]);
	assert.match(f.item!, /^p_[a-z2-7]{10}$/);
	assert.ok(bodyOf(got.text).endsWith(`\n\n${WORK}`), "the request as it came");
	assert.match(bodyOf(got.text), /Your topic «fe»: fe scope\. Take it only if that scope fits:/);
	const it = findItem(world.stateDir, f.item!)!.item as Dispatched;
	assert.equal(it.task.anchor, "npm test -- parser");
	assert.equal(it.task.metadata?.cwd, web);
	assert.match(String(sentTo(api.id).at(-1)?.text), /the tower offered your work as pool item p_/);
	// TD-F005: the run's offer writes the logbook's route entry, with the item.
	assert.ok(readBook(world.slot.dir, Date.now()).entries.some((e) => e.kind === "route" && e.text.startsWith(`${f.item} «`) && (e as { to?: { id: string } }).to?.id === fe.id), JSON.stringify(readBook(world.slot.dir, Date.now()).entries));
	const again = await run.tool("tower_reply", { to: other.id, message: "x", forward: ev.id });
	assert.match(String(again.error), /topic does not cover|offered to fe until/);
	topic(other.id, [r.sb]);
	assert.match(String((await run.tool("tower_reply", { to: other.id, message: "x", forward: ev.id })).error), /offered to fe until/);
});

test("main-open-facts and the actual dispatch resolve a ~/ topic repo to the same checkout", async () => {
	const s = await setup(), api = main("api", "p1", r.ttt), repo = join(realpathSync(homedir()), "sb-pick-project");
	mkdirSync(join(repo, ".git"), { recursive: true });
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "port the parser" });
	const run = await takeRun(s), repos = ["~/sb-pick-project"], sender = api.id;
	const facts = await run.tool("main-open-facts", { sender, repos });
	assert.equal((facts.details as { folder: string }).folder, repo);
	const opened = await run.tool("boss_open_main", { sender, request: WORK, topic: { repos } });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const create = world.herdr.commands("tab", "create").at(-1)!;
	assert.equal(create[create.indexOf("--cwd") + 1], repo);
});

test("a forward of the boss's message has the tower as requester and the boss's provenance line", async () => {
	const s = await setup(), fe = main("fe", "p2", r.sb);
	topic(fe.id, [r.sb]);
	await ask(s, { cmd: "tower-event", workspace: "wA", text: "please port the parser" });
	const run = await takeRun(s), ev = run.events[0]!;
	const done = await run.tool("tower_reply", { to: fe.id, message: "x", forward: ev.id });
	assert.equal(done.ok, true, JSON.stringify(done));
	const it = findItem(world.stateDir, String((done.details as { item: string }).item))!.item as Dispatched;
	assert.deepEqual([it.dispatch.requester.id, it.dispatch.requester.tower, it.dispatch.boss], ["sb-tower-wa", true, { own: true }]);
	assert.match(it.task.description!, /^Requested by «tower of Alpha» \(session sb-tower-wa\); the boss's own words to the tower \(event /);
	assert.doesNotMatch(it.task.description!, /Send the result/);
	assert.match(String(done.text), /It is that main's once it takes it, and no report comes/);
	assert.deepEqual(readExpects(world.slot, "wA", Date.now()), [], "the tower waits for no answer");
});

test("boss_open_main {forward} opens a main whose first todo is the item, outside the sender's one-opened-main rule; a repository another workspace holds is handed over, one nobody holds opens here", async () => {
	const s = await setup(), web = join(r.sb, "apps", "fe2");
	const api = main("api", "p1", r.sb);
	topic(api.id, [join(r.sb, "src")]);
	main("far", "p1", r.ttt, { ws: "wB" });
	tower().incoming(api, routeCall(api, "r1", web, WORK));
	tower().incoming(api, routeCall(api, "r2", web, "a second, unrelated request"));
	tower().incoming(api, routeCall(api, "r3", join(r.ttt, "apps", "fe2"), "work in ttt"));
	await until(() => tower().receipts.filter((x) => ["r1", "r2", "r3"].includes(x.messageId)).length === 3, "three receipts");
	const run = await takeRun(s), ev = run.events.find((e) => e.text.includes("Port the parser"))!;
	const model = "openai-codex/gpt-6.3-astra";
	const facts = await run.tool("main-open-facts", { forward: ev.id, sender: api.id });
	assert.deepEqual(facts.details, { folder: r.sb, sender: { name: api.name, kind: "coordinator" } });
	assert.deepEqual(readItems(world.stateDir, poolKey(r.sb).key), [], "reading the pick facts posts no item");
	const opened = await run.tool("boss_open_main", { forward: ev.id, sender: api.id, model, thinking: "medium", topic: { name: "web", scope: "web app", repos: [web] } });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const d = opened.details as { main: string; item: string };
	assert.match(String(opened.text), /sb tells api name who took it\. The work is its own now: no report comes, and it closes itself when it wraps\./, "F010: a dispatched main reports to nobody");
	assert.doesNotMatch(String(opened.text), /reports/);
	assert.deepEqual(world.herdr.commands("agent", "start").find(args => args.includes(d.main))?.slice(-8), ["--model", model, "--thinking", "medium", "--jev-thinking", "off", "--session-id", d.main]);
	assert.match(String(sentTo(d.main).at(-1)?.text), new RegExp(`sb opened you for pool item ${d.item}`));
	const it = findItem(world.stateDir, d.item)!.item as Dispatched;
	assert.deepEqual([it.state, it.claim?.by, it.dispatch.opened?.main], ["claimed", d.main, d.main]);
	// The same sender's second request opens too (M7: an open backed by a dispatched item does not count).
	const ev2 = run.events.find((e) => e.text.includes("unrelated"))!;
	const second = await run.tool("boss_open_main", { forward: ev2.id, sender: api.id, topic: { name: "web2", scope: "web app", repos: [web] } });
	assert.equal(second.ok, true, JSON.stringify(second));
	// A repository only workspace B holds: handed over, no tab.
	const ev3 = run.events.find((e) => e.text.includes("work in ttt"))!;
	const tabs = world.herdr.tabs.length;
	const handed = await run.tool("boss_open_main", { forward: ev3.id, sender: api.id, model, thinking: "medium", topic: { name: "ttt", scope: "ttt", repos: [r.ttt] } });
	assert.equal(handed.ok, true, JSON.stringify(handed));
	assert.match(String(handed.text), /^Nothing opened here: pool item p_[a-z2-7]{10} .* went to that workspace's tower \(sb-tower-wb\)/);
	const moved = findItem(world.stateDir, String((handed.details as { item: string }).item))!.item as Dispatched;
	assert.ok(handedNotice(moved, "Alpha").includes(`"model":"${model}"`), "the receiving tower gets the same model");
	assert.ok(handedNotice(moved, "Alpha").includes('"thinking":"medium"'));
	assert.deepEqual([moved.state, moved.dispatch.tower, moved.dispatch.round, moved.dispatch.handed?.from], ["open", "sb-tower-wb", 1, "sb-tower-wa"], "released with no new round");
	assert.equal(world.herdr.tabs.length, tabs, "no tab opened");
});

test("a main that answers an offer in text gets the claim line once", async () => {
	await setup();
	const fe = main("fe", "p2", r.sb), api = main("api", "p1", r.sb);
	const d = newDispatch({ event: "e9", requester: { id: api.id }, tower: "sb-tower-wa", body: "work", cwd: r.sb, project: poolKey(r.sb).project, now: Date.now(), uid: "t_cccccccccc" });
	postItemOnce(world.stateDir, withOffer(d, { to: fe.id, at: Date.now(), by: "run", dlv: "0123456789abcdef", tower: "sb-tower-wa" }));
	const call = (id: string) => ({ id, content: { text: stamp({ from: { name: fe.name!, id: fe.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "milestone" }, "I'll take it") } });
	tower().incoming(fe, call("m1"));
	await until(() => sentTo(fe.id).some((m) => bodyOf(m.text).includes("you hold an open offer")), "the line");
	tower().incoming(fe, call("m2"));
	await until(() => tower().receipts.some((x) => x.messageId === "m2"), "the second receipt");
	assert.equal(sentTo(fe.id).filter((m) => bodyOf(m.text).includes("you hold an open offer")).length, 1);
	assert.match(bodyOf(sentTo(fe.id).find((m) => bodyOf(m.text).includes("you hold"))!.text), new RegExp(`^sb: you hold an open offer, ${d.id}; only pool \\{"action":"claim","item":"${d.id}"\\} takes it`));
});

test("a forwarded pool_waits item keeps its id and poster; one directed at a session or bound to a ticket stays as it is, with a refusal", () => {
	const dir = world.stateDir, side = { stateDir: dir, identity: "sb-tower-wa", label: "Alpha", workspace: "wA", now: () => Date.now(), reach: {} as never, peer: () => false, expect: () => {} };
	const plain = postItem(dir, { project: r.sb, task: { subject: "Port it", metadata: { cwd: r.sb } }, by: "session:api", name: "api", now: Date.now() });
	const ev = (item: string) => ({ id: "n1", kind: "waits" as const, from: { id: "sb" }, body: `pool_waits: ${item} «x»`, item });
	const made = itemOfEvent(side, ev(plain.id), r.sb);
	assert.deepEqual([made.id, made.posted.by, made.dispatch.requester.id, made.dispatch.event], [plain.id, "session:api", "api", `item:${plain.id}`]);
	assert.ok(readItem(dir, poolKey(r.sb).key, plain.id)?.dispatch, "converted in place");
	const taken = postItem(dir, { project: r.sb, task: { subject: "Taken meanwhile" }, by: "session:api", now: Date.now() });
	assert.ok("item" in claimItem(dir, poolKey(r.sb).key, taken.id, { by: "01a2b22b-main", now: Date.now() }));
	assert.throws(() => itemOfEvent(side, ev(taken.id), r.sb), /needs nobody any more: main 01a2b22b claimed it\. Nothing is left/, "its main took it between the notice and the forward (12/27)");
	const directed = postItem(dir, { project: r.sb, task: { subject: "For someone" }, by: "session:api", now: Date.now(), for: { session: "wei", until: Date.now() + 3600_000 } });
	const ticket = postItem(dir, { project: r.sb, task: { subject: "Ticket", metadata: { ticket: "MP-1" } }, by: "session:api", now: Date.now() });
	assert.throws(() => itemOfEvent(side, ev(directed.id), r.sb), /stays as it is and is not dispatched: it is directed at wei\. Hand it on as before: a tower_reply to the main that should take it, without forward/);
	assert.throws(() => itemOfEvent(side, ev(ticket.id), r.sb), /it is bound to ticket MP-1/);
	assert.equal(readItem(dir, poolKey(r.sb).key, ticket.id)?.dispatch, undefined, "it stays as it is");
	// On the work store: an item assigned to a person (`local.for.user`) stays as it is too (boss B1), and a converted record is offered reach (spec §8).
	const store = openStore(storeDirFor(r.sb).dir), person = postItem(dir, { project: r.sb, task: { subject: "For a person" }, by: "session:api", now: Date.now() });
	store.transact(person.id, "ttt", (x) => ({ ...x, local: { ...x.local, for: { user: "wei" } } }));
	assert.throws(() => itemOfEvent(side, ev(person.id), r.sb), /stays as it is and is not dispatched: it is assigned to wei\./);
	assert.equal(store.get(plain.id), undefined, "a converted record is hidden from ttt");
	assert.equal(store.get(plain.id, { reach: true })?.local.reach, "offered");
});

test("a main in another project claims and returns a dispatched item offered to it, found across pools", async (t) => {
	const w = new World(); t.after(() => w.stopAll());
	const a = w.agent({ id: "main-a", pane: "wA:p1", tab: "wA:t1" }); a.cwd = w.stateDir; await a.start(); await a.promote();
	writeTopic(topicsDir(w.stateDir), { v: 1, session: "main-a", name: "a", scope: "a and sb", repos: [w.stateDir, r.sb], by: "tower", at: Date.now() });
	const d = newDispatch({ event: "x1", requester: { id: "req" }, tower: "sb-tower-wa", body: "Port it", cwd: r.sb, project: poolKey(r.sb).project, now: Date.now(), uid: "t_dddddddddd" });
	postItemOnce(w.stateDir, withOffer(d, { to: "main-a", at: Date.now(), by: "run", dlv: "0123456789abcdef", tower: "sb-tower-wa" }));
	const claimed = await a.call("pool", { action: "claim", item: d.id });
	assert.equal(claimed.isError, false, JSON.stringify(claimed));
	const back = await a.call("pool", { action: "return", item: d.id, why: "too big" });
	assert.equal(back.isError, false, JSON.stringify(back));
	assert.equal(readItem(w.stateDir, poolKey(r.sb).key, d.id)?.dispatch?.round, 2);
	// Declining an open offer answers with the dispatch words.
	const e = newDispatch({ event: "x2", requester: { id: "req" }, tower: "sb-tower-wa", body: "Other", cwd: r.sb, project: poolKey(r.sb).project, now: Date.now(), uid: "t_eeeeeeeeee" });
	postItemOnce(w.stateDir, withOffer(e, { to: "main-a", at: Date.now(), by: "run", dlv: "0123456789abcdee", tower: "sb-tower-wa" }));
	const no = await a.call("pool", { action: "return", item: e.id, why: "not my scope: x" });
	assert.match(JSON.stringify(no), new RegExp(`Declined ${e.id}; it goes back to the tower, which opens a main for it\\.`));
	const other = await w.agent({ id: "main-b", pane: "wA:p2", tab: "wA:t2" });
	other.cwd = w.stateDir; await other.start(); await other.promote();
	assert.equal((await other.call("pool", { action: "claim", item: e.id })).isError, true, "another main may not claim it");
});

test("TD-F003, TD-F010: a dispatched open is refused before any tab when its topic misses the target; a plain open needs a request, runs mayOpen, and a standing duty never takes a dispatched pool item", async () => {
	const s = await setup(), web = join(r.sb, "apps", "fe2");
	const api = main("api", "p1", r.sb);
	topic(api.id, [join(r.sb, "src")]);
	tower().incoming(api, routeCall(api, "r1", web, WORK));
	await until(() => tower().receipts.some((x) => x.messageId === "r1"), "the receipt");
	const run = await takeRun(s), ev = run.events.find((e) => e.text.includes("Port the parser"))!, tabs = world.herdr.tabs.length;
	const miss = await run.tool("boss_open_main", { forward: ev.id, sender: api.id, topic: { name: "src", scope: "the server", repos: [join(r.sb, "src")] } });
	assert.equal(miss.ok, false, JSON.stringify(miss));
	assert.match(String(miss.error), /^Nothing opened: the topic's repos do not cover pool item p_[a-z2-7]{10}'s target/);
	assert.equal(world.herdr.tabs.length, tabs, "no tab opened");
	assert.deepEqual(readItems(world.stateDir, poolKey(r.sb).key).map((x) => x.id), [], "TD-F016: a refused open posts nothing");
	const empty = await run.tool("boss_open_main", { sender: api.id, topic: { name: "web", scope: "web app", repos: [web] } });
	assert.equal(empty.ok, false);
	assert.match(String(empty.error), /request is required unless forward or pool is given/);
	const first = await run.tool("boss_open_main", { request: "Tidy the web app", sender: api.id, topic: { name: "web", scope: "web app", repos: [web] } });
	assert.equal(first.ok, true, JSON.stringify(first));
	const again = await run.tool("boss_open_main", { request: "Tidy the web app", sender: api.id, topic: { name: "web", scope: "web app", repos: [web] } });
	assert.equal(again.ok, false, "the same plain open names the same item, which mayOpen refuses");
	assert.match(String(again.error), /^Nothing opened: /);
	const item = String((first.details as { item: string }).item);
	const standing = await run.tool("boss_open_main", { pool: item, duty: "standing", sender: api.id });
	assert.equal(standing.ok, false);
	assert.match(String(standing.error), /a standing main never takes a dispatched pool item/);
	assert.equal(world.herdr.tabs.length, tabs + 1);
});

test("TD-F013: the hand-over goes to the first workspace whose main's topic covers the target, not the first that holds the repository", async () => {
	const s = await setup();
	const api = main("api", "p1", r.sb);
	main("far-b", "p1", r.ttt, { ws: "wB" });
	const c = main("far-c", "p1", r.ttt, { ws: "wC" });
	topic(c.id, [join(r.ttt, "apps", "fe2")]);
	tower().incoming(api, routeCall(api, "r3", join(r.ttt, "apps", "fe2"), "work in ttt"));
	await until(() => tower().receipts.some((x) => x.messageId === "r3"), "the receipt");
	const run = await takeRun(s), ev = run.events.find((e) => e.text.includes("work in ttt"))!;
	const handed = await run.tool("boss_open_main", { forward: ev.id, sender: api.id, topic: { name: "ttt", scope: "ttt", repos: [r.ttt] } });
	assert.equal(handed.ok, true, JSON.stringify(handed));
	assert.match(String(handed.text), /went to that workspace's tower \(sb-tower-wc\)/);
});

test("TD-F017: work in a submodule of the project opens in the submodule's checkout, so the opened main's derived topic covers it", async () => {
	const s = await setup(), core = join(r.sb, "libs", "core"), at = join(core, "apps", "fe2");
	mkdirSync(join(r.sb, ".git", "modules", "core", "worktrees"), { recursive: true });
	mkdirSync(at, { recursive: true });
	writeFileSync(join(core, ".git"), `gitdir: ${join(r.sb, ".git", "modules", "core")}\n`);
	const api = main("api", "p1", r.sb);
	topic(api.id, [join(r.sb, "src")]);
	tower().incoming(api, routeCall(api, "r1", at, "work in the submodule"));
	await until(() => tower().receipts.some((x) => x.messageId === "r1"), "the receipt");
	const run = await takeRun(s), ev = run.events.find((e) => e.text.includes("work in the submodule"))!;
	const opened = await run.tool("boss_open_main", { forward: ev.id, sender: api.id });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const t = readTopic(topicsDir(world.stateDir), String((opened.details as { main: string }).main));
	assert.ok(t && topicCovers(t, at), JSON.stringify(t));
});

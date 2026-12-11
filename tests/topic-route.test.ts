import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { TowerWorld } from "./tower-world.ts";
import { type Running, until } from "./server-world.ts";
import { callControl } from "../src/server/socket.ts";
import { fieldsOf, stamp } from "../src/header.ts";
import type { Session } from "../src/herdr.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { topicsDir, writeTopic } from "../src/topic.ts";
import { owedDir } from "../src/owed.ts";
import { readRun } from "../src/server/towerrunstore.ts";

// The route (docs/specs/2026-11-30-topic-mains.md, The route): a main hands work outside its topic to the tower with call_tower why route; at the tower's real intake, sb names the main whose topic covers the
// route's repository, or says none does, in the same event as the call. The run routes with tower_reply, widens with tower_topic, or opens a main with boss_open_main and a topic.

let world: TowerWorld;
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.runTimers = { hold: 400 };
});
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const setup = async () => {
	const s = await world.start();
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	return s;
};
const tower = () => world.client("sb-tower-wa")!;
const tower0 = { name: "tower", id: "sb-tower-wa", role: "tower" as const, workspace: "Alpha" };
const main = (id: string, name: string, pane: string, tab: string): Session => {
	world.herdr.addPane(pane, tab).tokens = { sb_role: "main" };
	const s = { id, name, herdrLocation: { status: "idle", workspace: { id: "wA", label: "Alpha" }, tab: { id: tab, label: name }, paneId: pane } };
	world.sessions.push(s);
	return s;
};
const topic = (session: string, name: string, repos: string[], by: "tower" | "derived" = "tower") => writeTopic(topicsDir(world.stateDir), { v: 1, session, name, scope: `${name} work`, repos, by, at: Date.now() });
/** A route call as call_tower writes it: why=route, and the repository in route=. */
const route = (from: Session, id: string, repo: string, text: string) => ({ id, content: { text: stamp({ from: { name: from.name!, id: from.id, role: "main", workspace: "Alpha" }, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "route", route: repo }, text) } });
const runEvents = async (s: Running) => {
	await until(() => world.pis.size >= 1, "a run to start", 3000);
	const id = [...world.pis.keys()][0]!;
	await until(() => readRun(world.slot, "wA", id)?.pid, "the run's pid to be recorded");
	const pi = world.pis.get(id)!;
	const got = await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` });
	const texts: string[] = [];
	for (;;) {
		const event = (await ask(s, { cmd: "run-poll", token: got.token, idle: true })).event as { id: string; text: string } | undefined;
		if (!event) return Object.assign(texts, { brief: String(got.brief) });
		await ask(s, { cmd: "run-taken", token: got.token, id: event.id });
		texts.push(event.text.replace(/^\[straw net [^\]]*\] /, ""));
	}
};

test("with towerRuns.direct false, a route call wakes a run at once, with the covering main and the original call in one delivery", async () => {
	// With the switch on, sb hands it to that main itself: its twin is in tower-direct-route.test.ts (docs/specs/2026-12-02-tower-direct.md §4).
	world.setDirect(false);
	const s = await setup();
	const sb = main("main-sb", "sb main", "wA:p1", "wA:t1"), ttt = main("main-ttt", "ttt main", "wA:p2", "wA:t2");
	topic(sb.id, "sb tower and releases", ["pi-straw-boss"]);
	topic(ttt.id, "ttt fixes", ["ttt", "pi-team-work"]);
	tower().incoming(sb, route(sb, "r1", "ttt", "fix ttt's claim race; the boss: 「ttt 交給 ttt main」"));
	const texts = await runEvents(s);
	assert.equal(texts.length, 1, JSON.stringify(texts));
	assert.match(texts[0]!, /^sb route: sb main \(main-sb\) hands off work in ttt, outside its topic «sb tower and releases» \(pi-straw-boss\)\./);
	assert.match(texts[0]!, /Mains of this workspace whose topic covers it: ttt main \(session main-ttt\), topic «ttt fixes»: ttt fixes work \(ttt, pi-team-work\) \[whole repo\]\. Offer it to the one whose scope fits: tower_reply \{to: <session id>, forward: "<event id>"\}/);
	assert.ok(texts[0]!.endsWith(route(sb, "r1", "ttt", "fix ttt's claim race; the boss: 「ttt 交給 ttt main」").content.text), "the stamped call itself follows in the same delivery");
	assert.ok(tower().receipts.some((r) => r.messageId === "r1" && r.status === "queued"));
});

test("a route no main's topic covers: the notice says to open one with boss_open_main and a topic for the route's repository; a provisional topic covers too, and says so", async () => {
	const s = await setup();
	const sb = main("main-sb", "sb main", "wA:p1", "wA:t1"), evals = main("main-ev", "evals", "wA:p2", "wA:t2");
	topic(sb.id, "sb", ["pi-straw-boss"]);
	topic(evals.id, "evals", ["pi-evals"], "derived");
	// What evals owes (owed.ts writes it at each turn's end): the brief counts it.
	mkdirSync(owedDir(world.stateDir), { recursive: true });
	writeFileSync(join(owedDir(world.stateDir), `${evals.id}.json`), JSON.stringify({ v: 1, session: evals.id, items: [{ from: "integ v3", at: Date.now() - 60_000, text: "ready?" }] }));
	tower().incoming(sb, route(sb, "r2", "/w/anchorloop", "split the anchorloop playbooks"));
	const events = await runEvents(s), [notice] = events;
	assert.match(notice!, /No live main's topic covers it: open one with boss_open_main \{forward: "<event id>", sender: "main-sb", topic: \{name, scope, repos: \["\/w\/anchorloop"\]\}\}/);
	assert.match(notice!, /Widen sb main \(main-sb\)'s own topic with tower_topic instead only when it asks for that/);
	// The run's own brief shows each main's topic, a provisional one flagged.
	assert.match(events.brief, /main sb main \(main-sb\) [a-z]+; topic «sb»: sb work \(pi-straw-boss\)/);
	assert.match(events.brief, /main evals \(main-ev\) [a-z]+; topic «evals»: evals work \(pi-evals\) \[provisional: derived\]; owes 1 reply/);
});

test("the header carries route only with why route, and refuses a route that is no path or name", () => {
	const from = { name: "m", id: "m1", role: "main" as const };
	assert.equal(fieldsOf(stamp({ from, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "route", route: "/w/my repo" }, "x"))?.route, "/w/my repo");
	assert.throws(() => stamp({ from, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "route" }, "x"), /A route call names the repository/);
	assert.throws(() => stamp({ from, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "blocked", route: "ttt" }, "x"), /only a route call does/);
	assert.throws(() => stamp({ from, kind: "call_tower", scope: "tower", to: [tower0], reply: false, why: "route", route: "a\nb" }, "x"), /1 to 300 characters/);
});

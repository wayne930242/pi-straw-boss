import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { buildNet } from "../src/net.ts";
import { PROMPT_DIR, settle, until, World, towersOf } from "./fakes.ts";

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const prompt = (name: string) => readFileSync(`${PROMPT_DIR}/${name}.md`, "utf8").trim();
const hex = (id: string) => `straw-boss/tab/${Buffer.from(id).toString("hex")}`;

test("outside Herdr nothing registers; a worker registers the bridge, trust relay, guards, pool and monitor-aware review tools but injects nothing", async () => {
	const outside = world.agent({ id: "out", pane: "none", outsideHerdr: true });
	const worker = world.agent({ id: "worker", pane: "wA:p9", tab: "wA:t1", env: { PI_SUBAGENT_ID: "run-1" } });
	for (const agent of [outside, worker]) {
		await agent.start();
		assert.deepEqual(agent.registered, agent === worker ? ["session_start", "session_shutdown", "before_agent_start", "agent_start", "agent_settled", "tool_result", "message_end", "tool_call", "session_compact", "session_tree", "input", "message_start", "turn_end", "model_select", "session_before_compact", "tool_execution_start", "tool_execution_end", "project_trust", "agent_end", "turn_start"] : [], `${agent.id} registered handlers`);
		assert.deepEqual([...agent.tools.values()].map((t) => [t.name, (t as { defaultActive?: boolean }).defaultActive]), agent === worker ? [["thread_post", false], ["thread_wait", false], ["pool", undefined]] : []);
		assert.equal(agent.commands.size, 0);
		assert.deepEqual(await agent.run(), {});
	}
	assert.equal(await worker.fireResult("tool_call", { toolName: "bash", toolCallId: "c1", input: { command: "ls" } }), undefined, "a worker's bash is not blocked");
	assert.deepEqual(world.broker.registrations, []);
	assert.deepEqual(world.herdr.panes[0]?.tokens, {});
});

const state = (tab = "wA:t1") => world.broker.states.get(hex(tab))?.payload as { main?: string } | undefined;

test("a session joins the net as a member at start: channel, tokens, net tools and boss_promote, no entry, no reminder", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	// `boss_wait_ask` (2026-11-16, tests/wait-ask.test.ts) is registered with the net tools; a member that calls it is refused.
	// `board_read` (0.81.3, box-mac-waits §14) is a net tool too; a member that calls it is refused (tests/board.test.ts).
	// `boss_rotate` (0.126.0, docs/specs/2026-11-30-boss-rotate.md) is registered with them beside boss_handover, and refuses a member (tests/rotate.test.ts).
	// `capacity_adjust` (0.147.0, Straw Link A2) is registered with them, inactive unless a standing main on an attended computer uses Straw Link; the server refuses any other caller (tests/link-capadjust.test.ts).
	// `boss_rule` (docs/specs/2026-12-29-rules.md) is registered with them, active only for a main or a tower; a member that calls it is refused (tests/rules.test.ts).
	// `boss_fork` (0.125.0, docs/specs/2026-11-30-boss-fork.md) is registered with them, active only for a main that holds a topic; a member that calls it is refused (tests/fork.test.ts).
	assert.deepEqual([...a.tools.keys()].sort(), ["board_read", "boss_broadcast", "boss_close_wrapped", "boss_duty", "boss_fork", "boss_handover", "boss_pair", "boss_promote", "boss_rename", "boss_rotate", "boss_rule", "boss_snooze", "boss_topic", "boss_wait_ask", "boss_watch", "boss_wrap", "call_peer", "call_tower", "capacity_adjust", "find_past", "pool", "sb_doctor", "sb_ward", "ship"]); // pool (docs/specs/2026-12-02-todo-pool.md) is registered inactive with the net tools and made active for a main or a tower only; boss_topic (docs/specs/2026-11-30-topic-mains.md) is registered inactive with the net tools, so a member that promotes has it, and made active for a topic holder only (below); sb_ward (tests/ward.test.ts) is registered inactive and made active for a main only; call_peer (tests/call-peer.test.ts) is registered inactive and made active for a member at its runs; boss_wrap (0.90.0) is a net tool, refused for a member; boss_close_wrapped (0.132.0) is registered inactive and made active for a standing main only; no link_request: no Straw Link is set up here (docs/specs/2026-11-23-lite-main.md §4)
	assert.deepEqual(world.broker.registrations.map((r) => [r.id, r.namespace, r.ownerEligible]), [["a", hex("wA:t1"), true]]);
	assert.deepEqual(a.tokens, { sb_role: "member" });
	assert.deepEqual(a.entries, [], "joining writes no session entry");
	assert.equal(state(), undefined, "nobody is main");
	assert.equal((await a.run())["straw-boss"], prompt("member-no-main").replaceAll("{{tab}}", "work"));
	assert.ok(!(a.active ?? []).includes("boss_topic"), "a member holds no topic: boss_topic is not among its active tools");
	assert.ok(!(a.active ?? []).includes("boss_fork"), "nor boss_fork");
	assert.ok(!a.active?.includes('find_past'));
	await assert.rejects(a.tool('find_past', { query: 'history' }), /Only a local main or tower/);
	assert.equal(world.herdr.commands("tab", "create").length, 0, "no tower yet");
});

test("a session saved with asked: true that never joined joins on its next start", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1", entries: [{ customType: "straw-boss", data: { asked: true } }] });
	await a.start();
	assert.deepEqual(a.tokens, { sb_role: "member" });
	assert.ok(a.tools.has("boss_promote"));
	assert.equal(a.entries.length, 1, "no new entry");
});

test("entries saved by 0.4.0 (asked, then joined) bring the session back as a member, never as main, and write nothing", async () => {
	const old = [{ customType: "straw-boss", data: { asked: true } }, { customType: "straw-boss", data: { asked: true, joined: true } }];
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1", entries: old });
	await a.start();
	await a.promote();
	await b.start();
	assert.deepEqual([a.tokens, b.tokens], [{ sb_role: "main" }, { sb_role: "member" }], "a saved join does not take over the live main");
	assert.ok(b.tools.has("boss_promote"));
	assert.equal(b.entries.length, 2, "no new entry");
	assert.match((await b.run())["straw-boss"]!, /^Straw Boss: you are a chatter in tab work of workspace Alpha, and the tab has a main agent/);
});

test("boss_promote makes the first caller the main agent; a second caller is refused while that main lives", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	await Promise.all([a.start(), b.start()]);
	assert.deepEqual([a.tokens, b.tokens], [{ sb_role: "member" }, { sb_role: "member" }]);
	assert.match(await a.promote(), /now the main agent of tab work/);
	assert.match(await b.promote(), /Tab work already has a main agent, a\..*tell a first with call_peer \(to: main\)/);
	assert.match(await a.promote(), /already the main agent/);
	assert.deepEqual([a.tokens, b.tokens], [{ sb_role: "main" }, { sb_role: "member" }]);
	assert.equal(state()?.main, "a");
	assert.match((await a.run())["straw-boss"]!, /^You are the main agent of Herdr tab work, of kind coordinator:/);
	assert.ok(a.active?.includes("boss_topic"), "a promoted main holds a topic: boss_topic is active from its next turn");
	await b.run();
	assert.ok(!(b.active ?? []).includes("boss_topic"), "the member beside it holds none");
	// The section names no other session (tests/section-stable.test.ts): boss_status and boss_promote's refusal have the main's name.
	assert.match((await b.run())["straw-boss"]!, /^Straw Boss: you are a chatter in tab work of workspace Alpha, and the tab has a main agent\. Before you dispatch a subagent, tell it with `call_peer`/);
	await assert.rejects(b.tool("boss_promote"), /already has a main agent/);
});

test("the first to promote is main even when a session that connected earlier owns the channel", async () => {
	const early = world.agent({ id: "early", pane: "wA:p1", tab: "wA:t1" });
	const late = world.agent({ id: "late", pane: "wA:p2", tab: "wA:t1" });
	await Promise.all([early.start(), late.start()]);
	await late.promote();
	assert.match(await early.promote(), /already has a main agent, late/);
	assert.equal(world.broker.owners.get(hex("wA:t1")), "early", "the broker owner follows connection order");
	assert.equal(state()?.main, "late");
	assert.deepEqual([late.tokens, early.tokens], [{ sb_role: "main" }, { sb_role: "member" }]);
});

test("two members promoting at the same moment leave one main in the tab", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	const c = world.agent({ id: "c", pane: "wA:p3", tab: "wA:t1" });
	await Promise.all([a.start(), b.start(), c.start()]);
	const results = await Promise.all([a.promote(), b.promote(), c.promote()]);
	assert.equal(results.filter((text) => /now the main agent/.test(text)).length, 1, results.join(" | "));
	assert.equal([a, b, c].filter((x) => x.tokens.sb_role === "main").length, 1);
});

test("two members that are not the owner promote at the same moment: exactly one is main and the other is refused", async () => {
	const owner = world.agent({ id: "owner", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	const c = world.agent({ id: "c", pane: "wA:p3", tab: "wA:t1" });
	await Promise.all([owner.start(), b.start(), c.start()]);
	assert.equal(world.broker.owners.get(hex("wA:t1")), "owner");
	const [rb, rc] = await Promise.all([b.promote(), c.promote()]);
	assert.deepEqual([rb, rc].filter((text) => /now the main agent/.test(text)).length, 1, `${rb} | ${rc}`);
	assert.deepEqual([rb, rc].filter((text) => /already has a main agent/.test(text)).length, 1, `${rb} | ${rc}`);
	const mains = [owner, b, c].filter((x) => x.tokens.sb_role === "main");
	assert.equal(mains.length, 1);
	assert.equal(state()?.main, mains[0]!.id, "the channel records the one that won");
});

test("/boss from a member forces a claim even when the tab has a main; the two swap their pane tokens", async () => {
	world.commands = [{ name: "skill:coordinating", source: "skill" }]; // the planning skill is installed, so a main gets no missing-skill warning
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	await Promise.all([a.start(), b.start()]);
	await a.promote();
	const firstA = (await a.run())["straw-boss"], firstB = (await b.run())["straw-boss"];
	await b.command();
	await settle();
	assert.deepEqual([a.tokens, b.tokens], [{ sb_role: "member" }, { sb_role: "main" }]);
	assert.equal((await b.run())["straw-boss"], firstB);
	assert.equal((await a.run())["straw-boss"], firstA);
	assert.match(b.sent.find((m) => m.customType === "straw-boss")!.content, /You are the main agent/);
	assert.match(a.sent.find((m) => m.customType === "straw-boss")!.content, /you are a chatter in tab work of workspace Alpha, and the tab has a main agent/);
	assert.equal(((await towersOf(a)).details as { tabs: { main: string }[] }).tabs[0]!.main, "b", "boss_status names the new main");
	assert.deepEqual(a.notices.map((n) => n.text), ["This session is now the main agent of work", "This session is no longer the main agent of work"]);
	assert.ok(b.notices.some((n) => n.text === "This session is now the main agent of work"));
});

test("/boss in the owner pins itself without a claim and writes no entry", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await a.command();
	await settle();
	assert.deepEqual(a.tokens, { sb_role: "main" });
	assert.deepEqual(a.entries, []);
	assert.equal(state()?.main, "a");
});

test("a main never demotes, and when it leaves the tab has no main until a member promotes", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	await Promise.all([a.start(), b.start()]);
	await a.promote();
	await b.promote();
	await settle();
	assert.deepEqual([a.tokens, b.tokens], [{ sb_role: "main" }, { sb_role: "member" }], "a refused promotion changes nothing");
	await a.stop();
	await settle();
	assert.deepEqual(b.tokens, { sb_role: "member" }, "the owner left; the member is not made main");
	assert.match((await b.run())["straw-boss"]!, /no main agent yet/);
	assert.match(await b.promote(), /now the main agent/);
	assert.equal(state()?.main, "b");
});

test("a main that leaves while it was not the owner leaves the tab without a main", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	const b = world.agent({ id: "b", pane: "wA:p2", tab: "wA:t1" });
	await Promise.all([a.start(), b.start()]);
	await b.promote();
	await b.stop();
	await settle();
	assert.deepEqual(a.tokens, { sb_role: "member" });
	assert.match((await a.run())["straw-boss"]!, /no main agent yet/);
});

test("a session restarted with old join entries joins as a member, and a recorded main that is still live keeps its role", async () => {
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1", entries: [{ customType: "straw-boss", data: { asked: true, joined: true } }] });
	await a.start();
	assert.deepEqual(a.tokens, { sb_role: "member" });
	await a.promote();
	const again = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1", entries: [{ customType: "straw-boss", data: { asked: true, joined: true } }] });
	await again.start();
	assert.equal(state()?.main, "a");
});

test("a tab id over 24 characters fails fast with the reason", async () => {
	assert.equal(hex("wBB:t1"), "straw-boss/tab/7742423a7431");
	assert.match(hex("wBB:t1"), /^[a-z0-9][a-z0-9._/-]{0,63}$/);
	assert.doesNotMatch(hex("w".repeat(25)), /^[a-z0-9][a-z0-9._/-]{0,63}$/);
	world.herdr.addTab(`wA:t${"9".repeat(21)}`, "long", "wA:p77");
	const a = world.agent({ id: "a", pane: "wA:p77" });
	await a.start();
	await until(() => a.notices.some((n) => n.level === "error" && /too long for an intercom namespace/.test(n.text)), "the namespace error");
	assert.deepEqual(world.broker.registrations, []);
});

test("joining without pi-intercom, or on a broker without extension-bus-v1, fails with that reason and crashes nothing", async () => {
	const bare = world.agent({ id: "bare", pane: "wA:p1", tab: "wA:t1", noIntercom: true });
	await bare.start();
	await until(() => bare.notices.some((n) => n.level === "error" && /pi-intercom is not loaded/.test(n.text)), "bare reports why it cannot join");
	world.broker.supported = false;
	const old = world.agent({ id: "old", pane: "wA:p2", tab: "wA:t1" });
	await old.start();
	await until(() => old.notices.some((n) => n.level === "error" && /The intercom broker lacks extension-bus-v1/.test(n.text)), "old reports why it cannot join");
	world.broker.supported = true;
	world.broker.connected = false;
	const offline = world.agent({ id: "offline", pane: "wA:p3", tab: "wA:t1" });
	await offline.start();
	await until(() => offline.notices.some((n) => n.level === "error" && /pi-intercom is not connected/.test(n.text)), "offline reports why it cannot join");
	assert.deepEqual([old.tokens, [...old.tools.keys()], old.entries], [{}, [], []]);
	await offline.command();
	assert.ok(offline.notices.filter((n) => /pi-intercom is not connected/.test(n.text)).length >= 2, "/boss reports the same reason");
	assert.deepEqual(await offline.run(), {});
});

test("a join that failed at start is retried when the channel reports a connection, on the channel it already has", async () => {
	world.broker.connected = false;
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await until(() => a.notices.some((n) => n.level === "error" && /not connected/.test(n.text)), "the failed join");
	assert.deepEqual(a.tokens, {});
	world.broker.connected = true;
	a.regs.get(hex("wA:t1"))!.onEvent({ type: "connection", connected: true, supported: true });
	await until(() => a.tokens.sb_role === "member", "the retried join");
	assert.equal(world.broker.registrations.length, 1, "no second registration");
	assert.ok(a.tools.has("boss_promote"));
});

test("a join that failed and retries after its tab moved registers on the tab it is in now, and does not become a second main there", async () => {
	const main = world.agent({ id: "main", pane: "wA:p2", tab: "wA:t2" });
	await main.start();
	await main.promote();
	world.broker.connected = false;
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await until(() => a.notices.some((n) => n.level === "error" && /not connected/.test(n.text)), "the failed join");
	assert.equal(a.regs.has(hex("wA:t1")), true, "it registered on the first tab before failing");
	world.herdr.pane("wA:p1").tab_id = "wA:t2"; // the pane moved to the tab that has a main
	world.broker.connected = true;
	await a.toolCall("subagent"); // the retry, then the automatic promotion
	assert.equal(a.regs.has(hex("wA:t2")), true, "it re-registered on the current tab");
	assert.deepEqual([a.tokens, main.tokens], [{ sb_role: "member" }, { sb_role: "main" }], "one main in the tab");
	assert.equal(state("wA:t2")?.main, "main");
	assert.match(await a.promote(), /already has a main agent, main/);
	// The tab it left stays registered (intercom has no unregister) and this session may own that channel: it still decides that tab's claims,
	// so a member who arrives there can promote, and this session's own role is not touched.
	const late = world.agent({ id: "late", pane: "wA:p3", tab: "wA:t1" });
	await late.start();
	assert.equal(world.broker.owners.get(hex("wA:t1")), "a", "the session that left is still the owner of its first tab's channel");
	assert.match(await late.promote(), /now the main agent of tab work/);
	assert.equal(state("wA:t1")?.main, "late");
	assert.deepEqual([a.tokens, main.tokens, late.tokens], [{ sb_role: "member" }, { sb_role: "main" }, { sb_role: "main" }], "one main per tab");
	assert.equal(state("wA:t2")?.main, "main", "the tab it is in now is untouched");
});

test("a session whose join fails on a tab, again on another, and then back on the first reuses its first channel instead of registering twice", async () => {
	world.broker.connected = false;
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await until(() => a.notices.some((n) => /not connected/.test(n.text)), "the first failure");
	world.herdr.pane("wA:p1").tab_id = "wA:t2";
	await a.toolCall("subagent");
	assert.deepEqual(world.broker.registrations.map((r) => r.namespace), [hex("wA:t1"), hex("wA:t2")], "a second tab, a second registration; still not connected");
	world.herdr.pane("wA:p1").tab_id = "wA:t1";
	world.broker.connected = true;
	await a.toolCall("subagent");
	await until(() => a.tokens.sb_role === "main", "the join on the first tab again");
	assert.deepEqual(world.broker.registrations.map((r) => r.namespace), [hex("wA:t1"), hex("wA:t2"), "straw-boss/factory"], "the first tab's channel was reused (a second registration of it would be refused by intercom)");
	assert.equal(state("wA:t1")?.main, "a");
});

test("what a session pinned as owner of the tab it left is not carried to the tab it joins, so it can promote there", async () => {
	world.broker.connected = false;
	const a = world.agent({ id: "a", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await until(() => a.notices.some((n) => /not connected/.test(n.text)), "the failed join");
	world.broker.connected = true;
	const m = world.agent({ id: "m", pane: "wA:p3", tab: "wA:t1" });
	await m.start();
	assert.equal(world.broker.owners.get(hex("wA:t1")), "a", "the session whose join failed owns its first tab's channel");
	assert.match(await m.promote(), /now the main agent/);
	assert.equal(state("wA:t1")?.main, "m", "it decided the claim as that channel's owner, and pinned it");
	world.herdr.pane("wA:p1").tab_id = "wA:t2"; // the pane moved to an empty tab
	await a.toolCall("subagent"); // the retry, then the automatic promotion
	assert.equal(a.tokens.sb_role, "main", "the pin of the other tab's main does not make this tab look as if it had one");
	assert.equal(state("wA:t2")?.main, "a");
	assert.equal(state("wA:t1")?.main, "m");
});


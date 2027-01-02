import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createToolSearchExtension } from '@earendil-works/pi-coding-agent';
import { ACTIONS } from "../src/link/request.ts";
import { World } from "./fakes.ts";

// B2 (docs/specs/2026-11-23-lite-b2-d-e-f.md §1.5, boss decision b2_scope=trim): the main's tools keep their names, their descriptions are trimmed, and boss_status is folded into board_read. Tool size is what the provider receives
// on every turn: description plus the JSON of the parameters. Measured 2026-11-23 on a promoted main with no Straw Link and no train: 11 tools, 11,594 characters before; 8,753 after (boss_watch, 1,140, is new).
// D, review threads (0.84.0, §2.3; measured): 12 tools and 9,601 characters: boss_pair (698) is new, and board_read 680 to 830 for its `thread` and section `threads`.
// Idle wrap-up (docs/specs/2026-11-25-idle-wrap-up.md, part 1; measured): 13 tools and 10,131 characters: boss_wrap (530) is new, kept out of the trimmed set as the other new ones are.
// Boss questions asked by the main (same spec, part 2; measured): 10,131 to 10,161: call_tower's `blocked` names the boss's own decision (ask_user_question, or call_tower under auto mode).
// The boss question drawn by code (0.91.0, same spec part 2 as rewritten; measured): 10,161 to 10,328: call_tower's `blocked` is 0.89.0's again plus one clause naming `boss`, and `boss` itself ({question, options}, no descriptions:
// its limits are checked in bossask.ts); the trimmed set is 7,000 exactly.
// Just-in-time prompts (0.92.0, docs/specs/2026-11-26-just-in-time-prompts.md; boss 2026-11-25 「提示詞可以逐步交付」; measured): trimmed 7,000 to 7,336 and all 10,328 to 10,664 (+336), against main.md's -1,646 characters:
// call_tower takes main.md's shared and blocked details (what counts as outside your tab, what and how long, go ahead at once and stop only on a named clash, the owner the tower finds, waitsOn), board_set
// "the done report still goes to whoever asked", boss_duty "watching, not finishing tasks" for standing.
// A standing main of its own (docs/specs/2026-11-26-standing-prompt.md, item 6; measured): trimmed 7,336 to 7,443 and all 10,664 to 10,771 (+107): call_tower's `standing` tells the sender, when it sends, that a notice about another
// main's work goes in that wait's thread (linkWait) or as waitsOn with its owner (field: about 20 a day reached a standing main naming no owner).
// A note in a wait's thread (same spec, item 8; measured): trimmed 7,443 to 7,473 and all 10,771 to 10,801 (+30): `linkWait` state `note` (its literal and a clause), `message` naming note, and `standing` saying a notice on a wait
// you hold goes as linkWait note (the waitsOn clause dropped: it opened a fresh wait).

let world = new World();
// Measure the attended main even on a host with an unattended system policy.
const attended = () => ({ home: world.stateDir, policy: { path: join(world.stateDir, "absent-policy.json") } });
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const size = (t: { description?: string; parameters?: unknown }) => (t.description ?? "").length + JSON.stringify(t.parameters ?? {}).length;

test("a main's always-on sb tools stay within their budget, and boss_status is gone", async () => {
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", extensions: createToolSearchExtension(), deps: { server: {} as never, link: attended() } });
	await a.start();
	await a.promote();
	await a.run();
	// What the provider receives is the active set. call_peer targets (2026-11-26; tests/call-peer.test.ts; measured): call_peer is active for a main now (sender, caller, another main by of, the integrator), 435 characters by this count:
	// trimmed 7,473 to 7,908 and all 10,798 to 11,233 (+435; the old cap was 10,801).
	// The doctor (2026-11-26, docs/how-it-works.md#the-doctor; measured): sb_doctor is new and registered at the join, as the other net tools (260 characters: its description, no parameters),
	// kept out of the trimmed set as the other new ones are: all 11,233 to 11,493 (+260).
	// The ward (docs/how-it-works.md#ward-a-plain-pane; measured): sb_ward is new, registered at the join and active for a main only (as call_peer), kept out of the trimmed set: all 11,493 to 11,962 (+469).
	// The quiet tower (docs/specs/2026-11-28-tower-quiet.md; boss 2026-11-28 「塔台只要有辦法查帳就好」; measured): trimmed 7,908 to 8,156 and all 11,962 to 12,206 (+248): call_tower says a milestone is
	// only recorded unless it answers the tower, a heads-up names its thing and wakes the tower only on an overlap (else "recorded, no clash seen"), and drops "it answers through intercom unless reply is false"; board_read names section logbook.
	const active = (t: { name: string; defaultActive?: boolean }) => (a.active ? a.active.includes(t.name) : t.defaultActive !== false);
	const tools = [...a.tools.values()].filter((t) => t.name !== "ask_user_question" && active(t as { name: string; defaultActive?: boolean }));
	assert.ok(a.active?.includes("call_peer"), "a main carries call_peer");
	assert.ok(!a.tools.has("boss_status"), "folded into board_read");
	const trimmed = tools.filter((t) => t.name !== "boss_server" && t.name !== "boss_watch" && t.name !== "boss_pair" && t.name !== "boss_wrap" && t.name !== "sb_doctor" && t.name !== "sb_ward" && t.name !== "boss_topic" && t.name !== "boss_fork" && t.name !== "boss_rotate" && t.name !== "pool" && t.name !== "boss_rule" && t.name !== "find_past").reduce((n, t) => n + size(t), 0);
	// The boss asks (docs/specs/2026-11-28-boss-asks.md; measured): call_tower's `boss.item`, the todo the question blocks, with no description (+26): trimmed 7,908 to 7,934 and all 11,962 to 11,988.
	// With the quiet tower on top (both measured): trimmed 8,182 and all 12,232.
	// The snoozable stale reminder (docs/specs/2026-11-28-stale-snooze.md; measured): board_set's `snooze` ({why, for?, watch?, todo?}, no descriptions: sb's notice says how) and a clause naming it (+206): trimmed 8,182 to 8,388 and all 12,232 to 12,438.
	// Prompt trim (measured): 8,388 to 7,185 and 12,438 to 10,154, with the same tool set.
	// One main per topic (docs/specs/2026-11-30-topic-mains.md; measured): call_tower's `route` (its why and the path, +240) and boss_promote's proposed `topic` (+207): trimmed 7,185 to 7,631; boss_topic (489) is new and
	// kept out of the trimmed set as the other new ones are: all 10,154 to 11,089. Review round 4 (measured): boss_topic says when sb refuses and what it does while the topic is provisional (+65): all 11,089 to 11,154.
	// boss_fork (docs/specs/2026-11-30-boss-fork.md; measured): new, active while the main holds a topic (as boss_topic), 743 characters, kept out of the trimmed set as the other new ones are: all 11,154 to 11,897.
	// boss_rotate (docs/specs/2026-11-30-boss-rotate.md; measured): new, beside boss_handover for every joined session, 533 characters, kept out of the trimmed set as the other new ones are: all 11,897 to 12,430.
	// B5 board_read's `only` (waits) and `wait` (L<n>) (2026-12-02; measured, +139): trimmed 7,631 to 7,770, all 12,430 to 12,570.
	// Todo pool B2 (docs/specs/2026-12-02-todo-pool.md §8, 2026-12-02; measured, -553): board_set goes, its snooze is boss_snooze ({why, for?, watch?, todo?} and one line): trimmed 7,770 to 7,217, all 13,665 to 13,112.
	// The owner lookup (docs/specs/2026-12-09-owner-lookup.md, 2026-12-09; measured, +72): board_read's `ticket`, who owns a ticket id now (section owners alone), its description cut to one clause: trimmed 7,217 to 7,289, all 13,671 to 13,744 (+73).
	// On demand: includes pi 1.3.0's search tool (558), not tools it has yet to load.
	assert.ok(trimmed <= 6_003, `the trimmed tools hold ${trimmed} characters`);
	const all = tools.reduce((n, t) => n + size(t), 0);
	// The work pool (docs/specs/2026-12-02-todo-pool.md §3, A3, 2026-12-02; measured): `pool` is new, registered at the join for every joined session (post, claim, return, drop, list), 1,095 characters, kept out of the trimmed set as the other new ones are: all 12,570 to 13,665.
	// Todo pool B4 (2026-12-02; measured, -18): boss_wrap no longer says "clear your board" (the line goes with the session): all 13,112 to 13,094.
	// Todo pool C2 (docs/specs/2026-12-02-todo-pool.md §3, Phase C, 2026-12-02; measured, +321): pool's `device` and `worker` ({branch, base?, model?}) and the clause that says what they do: all 13,094 to 13,415.
	// C4: no change for this unlinked main; linked mains now have the same call_tower schema.
	// Offers by target (docs/specs/2026-12-02-todo-pool.md change log, 2026-12-03; measured, +160): pool's `decline` and `unplaceable` actions and their clauses: all 13,415 to 13,575.
	// Own-topic requests (todo #252, 2026-12-04; measured, +60): boss_topic tells a main to ask for a topic change as `why: blocked` without a route, and examples use PROJ-123: all 13,575 to 13,635.
	// The chatter rename (2026-12-06; measured): "member" → "chatter" in tool texts, all 13,635 to 13,636 (+1).
	// Standing-main watch default (Straw Link B2, 2026-12-06; measured, +35): boss_watch `until` names the 48h standing default: all 13,636 to 13,671.
	// link_job (Straw Link A4 and A3, docs/specs/2026-12-06-straw-link-later.md §0, 2026-12-06; measured 1,162 characters): registered only where Straw Link is set up, so this unlinked main is unchanged; a linked main and a subagent carry it.
	assert.ok(!a.tools.has("link_job"), "no Straw Link here: no link_job");
	// The owner lookup (2026-12-09; measured, +73): board_read's `ticket`, as above: all 13,671 to 13,744.
	// 2026-12-28: 12,611 to 10,151 including boss_server. call_tower 3,168 to 2,370 (+160 for routing and ownership); unlinked pool 1,343 to 1,171.
	// The boss's rules (docs/specs/2026-12-29-rules.md, 2026-12-29; measured, +1,193): boss_rule is new, always in sight of a main and a tower, kept out of the trimmed set as the other new ones are: all 10,151 to 11,344.
	assert.ok(size(a.tools.get("boss_rule")!) <= 1_193, `boss_rule: ${size(a.tools.get("boss_rule")!)} characters`);
	// find_past from the first turn (boss 2027-01-01; measured, +425): no main had searched for it before that day, though every brief names it; kept out of the trimmed set as the other new ones are: all 11,344 to 11,769.
	assert.ok(size(a.tools.get("find_past")!) <= 425 && a.active?.includes("find_past"), "a main has find_past without a search for it");
	// boss_server logs by `session` and `since` (the boss, 2027-01-02: a look at one tab fetched too much; measured, +71), and sb lighter (boss 2027-01-02; measured, -235): call_tower's `why` and `linkWait.state` are enums in place of unions of literals, 2,370 to 2,140 here: trimmed 6,124 to 5,889, all 11,769 to 11,605.
	// call_peer reopens a paused main (the boss, 2027-01-02; +65), paid for by board_read's `level` as an enum (-63): the ceilings stay.
	// His Mac on loan (docs/how-it-works.md, Your Mac is lent, 2027-01-02; measured, +114): call_tower's `boss.mac`, for how long and what for: 2,140 to 2,254 here: trimmed 5,889 to 6,003, all 11,605 to 11,719, the linked opening 11,473 to 11,587.
	assert.ok(all <= 11_719, `all of sb's tools hold ${all} characters`);
	assert.ok(size(a.tools.get('call_tower')!) <= 2_254);
	assert.ok(size(a.tools.get('pool')!) <= 1_171);
});

test("the short link tools keep their actions, arguments and approval rules", async () => {
	mkdirSync(join(world.stateDir, "link"), { recursive: true });
	writeFileSync(join(world.stateDir, "link/enabled"), JSON.stringify({ v: 1, at: 1 }));
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", extensions: createToolSearchExtension(), deps: { link: attended() } });
	await a.start();
	await a.promote();
	await a.run();
	const request = a.tools.get("link_request")!, job = a.tools.get("link_job")!;
	const schema = (tool: typeof job) => tool.parameters as { properties: { action: { enum: string[] }; args: { properties: object } }; required: string[] };
	assert.ok(a.active?.includes('tool_search') && !a.active.includes('link_request') && !a.active.includes('link_job'));
	// Same linked coordinator as the role measurements: 15,213 to 10,090, including tool_search, without boss_server; boss_rule (2026-12-29) adds 1,193, find_past (2027-01-01) 425.
	const opening = [...a.tools.values()].filter(t => a.active?.includes(t.name) && t.name !== 'ask_user_question').reduce((sum, t) => sum + size(t), 0);
	assert.ok(opening <= 11_587, `linked opening: ${opening} characters`);
	assert.ok(size(a.tools.get('pool')!) <= 1_715);
	assert.deepEqual(schema(request).properties.action.enum, ACTIONS);
	assert.deepEqual(schema(request).required, ["action", "reason"]);
	assert.deepEqual(Object.keys(schema(request).properties.args.properties), ["team", "relay", "project", "share", "device", "level", "role", "text", "label", "hours"]);
	assert.deepEqual(schema(job).properties.action.enum, ["run", "evidence", "list", "status", "cancel", "approve", "decline"]);
	assert.deepEqual(schema(job).required, ["action"]);
	assert.deepEqual(Object.keys(schema(job).properties), ["action", "device", "job", "ref", "target", "query", "queryFile", "why", "ticket", "id"]);
	for (const rule of [/boss.*approv/i, /every argument/, /10 min/, /safety words/, /own hold.*no dialog/, /refused on an unattended device/i]) assert.match(request.description, rule);
	for (const rule of [/approved there/, /standing main/, /grants nothing/, /call_tower why=blocked/]) assert.match(job.description, rule);
	assert.ok(size(request) <= 1_950, `link_request: ${size(request)} characters`);
	assert.ok(size(job) <= 950, `link_job: ${size(job)} characters`);
});

test("the trimmed descriptions keep the sentences that carry a rule: boss_snooze's what and how, call_tower's three points, boss_wait_ask over ask_user_question", async () => {
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await a.promote();
	assert.match(a.tools.get("boss_snooze")!.description, /Snooze your stale reminder: why, plus for \(30m, 2h\) or watch/);
	assert.ok(!a.tools.has("board_set"), "the board line is the todo list's (todo pool B2)");
	assert.match(a.tools.get("call_tower")!.description, /at three points only: why milestone .*shared .*blocked/);
	const wait = a.tools.get("boss_wait_ask")!;
	assert.match(wait.description, /never ask_user_question/);
	assert.match(wait.description, /auto alert collector.*sheet/);
	// Auto alert (2026-12-25): only this clause on the existing tool, +58 over 0.189.0's 738 (quote and where, answered cards). Both aggregate caps stay put.
	assert.ok(size(wait) <= 796, `boss_wait_ask: ${size(wait)} characters`);
	assert.match(a.tools.get("board_read")!.description, /never the boss's instruction/);
	// The sender's half of the standing main's relay rule (docs/specs/2026-11-26-standing-prompt.md, items 6 and 8), said where a notice to a device's standing main is sent.
	assert.ok(JSON.stringify(a.tools.get("call_tower")!.parameters).includes("A notice on a wait you hold from that device: linkWait note."));
	const tower = world.tower("tower-wA", "wA:t9", "wA:p9");
	await tower.start();
	assert.ok(JSON.stringify(tower.tools.get("tower_send")!.parameters).includes("A notice about another main's work: reply in that ask's thread (inReplyTo), or name its owner"));
});

test("board_read carries the towers section boss_status gave, and a member gets that section alone", async () => {
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" }), m = world.agent({ id: "mem-1", pane: "wA:p2", tab: "wA:t1" });
	await a.start();
	await m.start();
	await a.promote();
	const main = (await a.tool("board_read", { only: "towers" })).details as { towers: { me: { id: string }; tabs: { main: string | null }[] }; local?: unknown };
	assert.equal(main.towers.me.id, "main-1");
	assert.ok(main.local === undefined, "no unrelated board rows");
	const member = (await m.tool("board_read")).details as { towers: { tabs: { main: string | null }[] }; local?: unknown };
	assert.deepEqual(Object.keys(member), ["towers"]);
	assert.equal(member.towers.tabs.find((t) => t.main)?.main, "main-1", "the member finds its main");
});

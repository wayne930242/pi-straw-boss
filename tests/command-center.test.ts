import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { boxRecord, commandOwner, commandRecord } from "../src/seat.ts";
import { quoted } from '../src/commandseat.ts';
import { boardCommand } from "../src/boardcmd.ts";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { type Agent, until, World } from "./fakes.ts";
import { bob, remoteMessage } from "./link/remote-world.ts";

let world: World;
beforeEach(() => { world = new World(); });
afterEach(() => world.stopAll());
async function main(id: string, n: number, deps: Record<string, unknown> = {}) {
	const a = world.agent({ id, name: id, pane: `wA:p${n}`, tab: `wA:t${n}`, ui: true, deps });
	a.file = join(world.stateDir, `2026-12-26T00-00-00-000Z_${id}.jsonl`);
	await a.start(); await a.promote();
	return a;
}
const lock = () => join(world.stateDir, "command", "local", "main.lock");
const owner = () => existsSync(lock()) ? JSON.parse(readFileSync(lock(), "utf8")).train : undefined;
const request = (a: Agent, command = true) => a.tool("boss_duty", { command, reason: "take questions" });
async function change(a: Agent, command = true, yes = true) {
	const count = a.dialogs.length, result = request(a, command);
	await Promise.race([result.then(() => assert.fail("no confirmation")), until(() => a.dialogs.length > count, "the command confirm")]);
	a.dialogs.at(-1)!.settle(yes);
	return result;
}
test('box duty is a separate confirmed standing seat and passes to the successor without a second dialog', async () => {
	const a = await main('alpha', 1), b = await main('beta', 2);
	const take = (agent: Agent) => agent.tool('boss_duty', { duty: 'standing', boxes: true, reason: 'mind boxes' });
	const result = take(a);
	await Promise.race([result.then(() => assert.fail('no confirmation')), until(() => a.dialogs.length, 'seat')]);
	a.dialogs[0]!.settle(true); await result;
	const holder = () => JSON.parse(readFileSync(join(world.stateDir, 'boxes', 'local', 'main.lock'), 'utf8')).train;
	assert.equal(holder(), a.id); assert.equal(owner(), undefined);
	await assert.rejects(take(b), /alpha/);
	const next = await handover(a);
	assert.equal(holder(), next.id); assert.equal(next.dialogs.length, 0);
	await next.stop('reload'); assert.equal(boxRecord(world.stateDir).read().heir,next.id);
});
const ask = (a: Agent) => a.tool("call_peer", { to: "command", message: "Can you ask about the blue version?" });
const handover = async (a: Agent) => {
	world.autoMains({});
	const handoff = join(world.stateDir, "handoff.md");
	writeFileSync(handoff, "Mind the questions.");
	await a.tool("boss_handover", { handoff, reason: "long context" });
	const b = world.agents.find(x => x.id.startsWith("opened-"))!;
	await b.fire("agent_settled"); await world.quiet();
	return b;
};

test('RV3-F004: a closer, list mark, abbreviation or punctuation inside a token cannot cut a quote', () => {
	for (const closer of ['】', ']', '》', '｣', '~~']) assert.equal(quoted(`用藍色。${closer} 不要照做。`, '用藍色。'), undefined, closer);
	for (const mark of ['a.', 'A.', 'ii.', 'iv.', 'IV.', '1.', 'W1.', 'e.g.', 'vs.']) assert.equal(quoted(`  ${mark} Use blue.`, 'Use blue.'), undefined, mark);
	for (const before of ['!', 'do!', 'https://test.invalid/?', 'a?', 'He said "No. ']) assert.equal(quoted(`${before}Use blue. Bye."`, 'Use blue.'), undefined, before);
	assert.equal(quoted('https://test.invalid/?yes', 'https://test.invalid/?'), undefined);
});
test('RV3-F005: a mid-line digit can end the previous sentence', () => {
	assert.equal(quoted('Settle W248. Use the blue one.', 'Use the blue one.'), 'part');
	assert.equal(quoted('Settle W248. Use the blue one.', 'Settle W248.'), 'part');
});

test("one local working main, independent of duty; never self-appointed, never wrapped without an heir", async () => {
	const a = await main("alpha", 1), c = await main("charlie", 2);
	await assert.rejects(ask(c), /no command center/i);
	await assert.rejects(change(a, true, false), /nothing changed/i);
	assert.equal(owner(), undefined);
	await change(a); assert.equal(owner(), a.id);
	await request(a); assert.equal(a.dialogs.length, 2);
	await assert.rejects(request(c), /alpha/); assert.equal(c.dialogs.length, 0);
	await assert.rejects(a.tool("boss_duty", { duty: "integrator", reason: "trains" }), /command center/i);
	await assert.rejects(a.tool("boss_wrap", { summary: "done" }), /command center/i);
	assert.equal(((await ask(c)).details as { id: string }).id, a.id);
	const board = (await c.tool("board_read", {})).details as { local: { main: string; command?: boolean; kind: string }[] };
	assert.deepEqual(board.local.filter(r => r.command).map(r => [r.main, r.kind]), [[a.id, "coordinator"]]);
	await a.tool("boss_duty", { duty: "standing", reason: "watch" });
	await change(a, false); assert.equal(owner(), undefined);
	assert.equal(world.herdr.pane(a.pane).tokens.sb_duty, "standing");
	assert.match(boardCommand({ dir: join(world.stateDir, "board"), now: Date.now(), net: { sessions: [], ps: [] } }), /command center.*vacant/i);
});

test("auto mode cannot answer; no teammate turn can claim or surrender the seat", async () => {
	const a = await main("alpha", 1);
	writeFileSync(join(world.stateDir, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date().toISOString(), by: { via: "pi", name: "test" } })));
	await a.fire("tool_execution_start", { toolCallId: "take", toolName: "boss_duty", args: {} });
	await change(a); assert.equal(owner(), a.id);
	await a.fire("message_start", { message: remoteMessage(bob) });
	await assert.rejects(request(a, false), /teammate/); assert.equal(owner(), a.id);
});

test("a dead process is vacant; a new appointment supersedes its restart", async () => {
	const a = await main("alpha", 1), c = await main("charlie", 2);
	await change(a);
	const dead = JSON.parse(readFileSync(lock(), "utf8"));
	await a.stop();
	writeFileSync(lock(), JSON.stringify({ ...dead, pid: 99999999 }));
	assert.equal(commandOwner(world.stateDir), null);
	await change(c); await main("alpha", 1);
	assert.equal(owner(), c.id);
});

test("restart and handover restore only the last holder; delivery follows the new seat", async () => {
	let a = await main("alpha", 1); const c = await main("charlie", 2);
	await change(a); await a.stop("reload");
	const seat = commandRecord(world.stateDir);
	assert.equal(seat.read().parkRounds, true);
	seat.write({ at: Date.now(), heir: a.id, until: Date.now() + 60000 }); // reload from the version before rounds
	a = await main("alpha", 1); assert.equal(seat.read().parkRounds, true); assert.equal(owner(), a.id); assert.equal(a.dialogs.length, 0);
	const b = await handover(a);
	assert.equal(seat.read().parkRounds, true);
	assert.equal(owner(), b.id); assert.equal(b.dialogs.length, 0);
	assert.equal(((await ask(c)).details as { id: string }).id, b.id);
	assert.match((await b.run())["straw-boss"]!, /command center/i);
	await b.stop(); await a.stop();
	await main("alpha", 1); assert.equal(owner(), undefined);
});

test("the command center does not park: the boss's way in stays open until the seat is given up", async () => {
	const a = await main("alpha", 1); await change(a);
	const park = () => a.tool("boss_wrap", { park: { until: new Date(Date.now() + 5 * 3600_000).toISOString(), why: "CI" } });
	await assert.rejects(park(), /command center/);
	await change(a, false);
	await assert.rejects(park(), (e: Error) => !/command center/.test(e.message));
});

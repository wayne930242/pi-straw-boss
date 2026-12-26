import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadRecord, parkRole, recordPath } from "../src/roles.ts";
import { HEAD_KEY } from '../src/headkey.ts';
import { ROUND } from '../src/parkboss.ts';
import { mustStayForBoss } from '../src/waitparking.ts';
import { keptText, readLedger } from '../src/revive.ts';
import { rotatedTo } from '../src/rotationmarks.ts';
import { afterEach, beforeEach, test } from "node:test";
import { callControl } from "../src/server/socket.ts";
import { addCardWait, loadMemory, memorySummary, updateMemory } from "../src/server/towermemory.ts";
import { createWaitAsk } from "../src/waitask.ts";
import { type Agent, until, World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import type { Running } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

let tw: TowerWorld, server: Running, world: World;
const ask = async (r: Record<string, unknown>) => (await callControl(server.handle.endpoint, tw.record()!.secret, r as { cmd: string })).reply as { ok: boolean; status?: number; body?: Record<string, unknown> };
const ticks: (() => void)[] = [];
const uid = "t_abcdefghij", question = "Which color?", quote = "Use the blue sample.", ids = ["W1"];
const deps = () => ({ stateDir: tw.slot.stateDir, ask, face: { every: (fn: () => void) => { ticks.push(fn); return () => {}; } } });
beforeEach(async () => {
	ticks.length = 0; world = new World(); tw = new TowerWorld(); tw.setFlag(true);
	server = await tw.start(); await server.handle.ready; await ask({ cmd: "ensure-tower", workspace: "wA" });
	tw.sessions = [{ id: "charlie", name: "Colors", herdrLocation: { status: "ok", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t2", label: "colors" }, paneId: "wA:p2" } }] as never;
	updateMemory(tw.slot, "wA", Date.now(), m => m.entries.push({ id: "W1", kind: "wait", by: "run", via: "run", text: question, at: new Date().toISOString(), for: "boss", state: "open", item: { session: "charlie", uid }, card: { type: "choice", lang: "en", happened: "Samples arrived.", do: question, from: { id: "charlie", name: "Colors", role: "main" }, options: [{ label: "Blue", then: "Use blue." }, { label: "Red", then: "Use red." }] } }));
});
afterEach(async () => { await world.stopAll(); await tw.close(); });
const pending = () => memorySummary(loadMemory(tw.slot, "wA").memory, Date.now()).bossWaits[0]?.todoPending;
const words = (r: Awaited<ReturnType<Agent["tool"]>>) => r.content.map(c => c.type === "text" ? c.text : "").join("");
async function takeSeat(now = Date.now) {
	const a = world.agent({ id: "alpha", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { ...deps(), now } });
	const submit = a.terminalEditor();
	a.file = join(world.stateDir, "session_alpha.jsonl");
	await a.start(); await a.promote();
	const got = a.tool("boss_duty", { command: true, reason: "take questions" });
	await until(() => !!a.dialogs.length, "seat confirmation"); a.dialogs[0]!.settle(true); await got;
	return { a, submit, say: async (text: string) => { submit(text); await a.fire("input", { source: "interactive", text }); await a.fire("before_agent_start", { messageType: "user", prompt: text, systemPromptOptions: { sections: {} } }); } };
}
async function raiser() {
	const c = world.agent({ id: "charlie", name: "Colors", pane: "wA:p2", tab: "wA:t2", ui: true, deps: deps() as never });
	const ledger = attachLedger(c, join(world.stateDir, "moves"));
	await c.start(); await c.promote();
	ledger.commit([{ id: 1, uid, subject: "Sample", status: "in_progress", metadata: { waitsOn: "W1 ticket:EXAMPLE-1", until: "2099-01-01T00:00:00Z" } }]);
	return { c, ledger };
}
async function dialog(a: Agent) {
	const count = a.dialogs.length, result = a.tool("boss_wait_ask", { ids });
	await Promise.race([until(() => a.dialogs.length > count, "the card"), result.then(r => assert.fail(words(r)))]);
	return { result, dialog: a.dialogs.at(-1)! };
}

for (const op of ['round', 'round reply', 'quote', 'welcome', 'press', 'reply']) test(`a ${op} from another pane keeps the answer before it wakes the parked raiser`, async () => {
	const dir = tw.slot.stateDir, file = join(dir, 'session_charlie.jsonl'), path = recordPath(dir, file), at = new Date().setHours(11, 0, 0, 0);
	mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify({ role: 'main', workspace: 'wA', pane: 'p', tab: 't', file, at }));
	parkRole(dir, file, 'p', at, { name: 'Colors', session: 'charlie', why: question, until: at + 2 * 3600000, boss: { card: 'W1', need: question, next: at, round: 'round', owner: 'alpha' }, links: [], tickets: [] });
	tw.sessions = [];
	const incoming = (text: string) => ({ role: 'custom', customType: 'intercom_message', details: { message: { content: { text } } } });
	if (op.startsWith('round') || op === 'quote') {
		let clock = at;
		const { a, say } = await takeSeat(() => clock);
		if (op.startsWith('round')) {
			const choices: string[][] = [];
			Object.assign(a.ui, { input: async (_: string, _hint: string | undefined, opts: { signal: AbortSignal }) => {
				clock += 61000; ticks.forEach(fn => fn()); assert.equal(opts.signal.aborted, false); return quote;
			}, select: async (_: string, items: string[]) => { choices.push(items); return items.find(i => i.includes(choices.length === 1 ? 'W1' : op === 'round' ? 'Blue' : 'Reply')); } });
			await a.fire('message_start', { message: incoming(ROUND + 'round') });
			await until(() => choices.length === 2, 'choice card'); assert.match(choices[1]!.join(' '), /Blue.*Red/);
		} else {
			const unrelated = 'Rename the folder.'; await say(unrelated);
			const receipt = await a.tool('call_peer', { to: 'main', of: 'Colors', quote: unrelated, message: 'Keep both copies.' });
			assert.match(words(receipt), /W1 stays open.*boss_wait_ask.*quote.*where/);
			assert.equal(loadMemory(tw.slot, 'wA').memory.entries[0]!.state, 'open');
			const kept = readLedger(dir, file).missed; assert.equal(kept.length, 1); assert.match(kept[0]!.text, /Rename the folder.*Keep both copies/s); return;
		}
		await until(() => loadRecord(path)?.park?.wake, 'card wake');
		assert.equal(loadMemory(tw.slot, 'wA').memory.entries[0]!.state, 'answered');
		const kept = readLedger(dir, file).missed; assert.equal(kept.length, 1); assert.match(kept[0]!.text, /blue/i); return;
	}
	const json = op === 'reply' ? { op, id: 'W1', text: 'Blue' } : { op: 'press', id: 'W1', act: 'choose', option: 0 };
	assert.equal((await ask({ cmd: 'tower-memory', workspace: 'wA', json, via: 'ask' })).status, 200);
	assert.ok(loadRecord(path)?.park?.wake); assert.match(readLedger(dir, file).missed[0]!.text, /Blue/);
	if (op === 'welcome') {
		const { c } = await raiser(), text = `sb: you parked this conversation at noon.\n${keptText(readLedger(dir, file).missed)}`;
		c.on('todo:wait-answer', payload => {
			assert.ok(payload && typeof payload === 'object' && 'item' in payload && payload.item === uid);
			Object.assign(payload, { out: Promise.resolve({ ok: true }) });
		});
		assert.equal(pending(), true); await c.fire('message_start', { message: incoming(text) });
		assert.equal(pending(), undefined);
		assert.equal(mustStayForBoss({ questions: [], branch: [{ type: 'message', message: { role: 'assistant', content: question } }, { type: 'custom_message', ...incoming(text) }] }), undefined);
	}
});

test('a head card needs no running head service and missing memory proves nothing', async () => {
	const { parkAnswer } = await import('../src/server/towercore.ts');
	const e = loadMemory(tw.slot, 'wA').memory.entries[0]!;
	updateMemory(tw.slot, HEAD_KEY, Date.now(), m => m.entries.push({ ...e, id: 'W3' }));
	const answer = () => parkAnswer(tw.slot, ['missing'], Date.now(), 'charlie', 0, 'W3');
	assert.equal(answer(), false);
	updateMemory(tw.slot, HEAD_KEY, Date.now(), m => Object.assign(m.entries[0]!, { state: 'resolved', outcome: 'Closed.' }));
	assert.equal(answer(), 'W3 resolved: Closed.');
});

test('a tower resolution wakes the parked raiser with its outcome; an open card is not an answer', async () => {
	const { parkAnswer } = await import('../src/server/towercore.ts');
	const answer = () => parkAnswer(tw.slot, ['wA'], Date.now(), 'charlie', 0, 'W1');
	assert.equal(answer(), false);
	updateMemory(tw.slot, 'wA', Date.now(), m => Object.assign(m.entries[0]!, { state: 'resolved', outcome: 'No sample needed.' }));
	assert.equal(answer(), 'W1 resolved: No sample needed.');
	updateMemory(tw.slot, 'wA', Date.now(), m => { m.entries = []; });
	assert.equal(answer(), false, 'an absent card is unknown');
});

test("one question in three panes: the command center presses, both other dialogs close with the answer, the todo keeps unrelated waits", async () => {
	const { a } = await takeSeat(), { c, ledger } = await raiser();
	const first = await dialog(a), second = await dialog(c);
	let drawn = false;
	const third = createWaitAsk({ lang: "en", scope: () => ({ kind: "tower", workspace: "wA" }), refusal: () => undefined, auto: { on: () => false }, ask, here: async fn => fn(), now: Date.now, every: fn => (ticks.push(fn), () => {}), tell() {} })({ ids }, undefined, { hasUI: true, ui: { select: async (_title, _labels, o) => new Promise(done => { drawn = true; o?.signal?.addEventListener("abort", () => done(undefined)); }), input: async () => undefined, confirm: async () => false } });
	await until(() => drawn, "tower dialog");
	first.dialog.settle((first.dialog.second as string[]).find(x => x.includes("Blue")));
	assert.match(words(await first.result), /Blue/);
	ticks.forEach(fn => fn());
	assert.match(words(await second.result), /Blue/); assert.match((await third).text, /Blue/);
	const md = ledger.state.tasks[0]!.metadata!;
	assert.equal(md.waitsOn, "ticket:EXAMPLE-1"); assert.equal(md.until, "2099-01-01T00:00:00Z");
	assert.match(JSON.stringify(md.waitAnswers), /Blue/);
	assert.equal(pending(), undefined);
	assert.match(words(await c.tool("boss_wait_ask", { ids })), /Blue/);
	updateMemory(tw.slot, "wA", Date.now(), m => { m.entries[0]!.state = "resolved"; });
	for (const who of [c, a]) for (const questions of [[{ question }], [{ question }, { question: "Another sample?" }]]) {
		const direct = await who.fireResult("tool_call", { toolName: "ask_user_question", toolCallId: "again", input: { questions } }) as { block?: boolean } | undefined;
		assert.ok(!direct?.block, "F001: an old answer never authorizes a new question by wording alone");
	}
	assert.equal(tw.client("sb-tower-wa")!.sent.filter(m => m.text.includes("kind=wait_card")).length, 1);
});

test("only an exact witnessed turn settles another main's card, and it tells the raiser once", async () => {
	const { a, say } = await takeSeat(), { c } = await raiser();
	const settle = (text: string) => a.tool("boss_wait_ask", { ids, quote: text, where: "this pane" });
	await assert.rejects(settle(quote), /verbatim|typed/);
	await say(quote); await assert.rejects(settle("Use the red sample."), /verbatim|typed/);
	assert.match(words(await settle(quote)), /Colors/);
	assert.equal(loadMemory(tw.slot, "wA").memory.entries[0]?.settled?.quote, quote);
	assert.match(tw.client("sb-tower-wa")!.sent.at(-1)!.text, /Use the blue sample/);
	assert.match(words(await c.tool("boss_wait_ask", { ids })), /Use the blue sample/);
	assert.equal((await ask({ cmd: "tower-memory", workspace: "wA", json: { op: "press", id: "W1", act: "choose", option: 1 } })).status, 409);
	await a.fire("agent_settled", {});
	await assert.rejects(a.tool("call_peer", { to: "main", of: "Colors", quote, message: "Proceed" }), /verbatim|typed/);
});

function transfer(from: string, to: string, rotated = false) {
	const file = join(tw.stateDir, `session_${from}.jsonl`), path = recordPath(tw.stateDir, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: "main", pane: "wA:p2", tab: "wA:t2", workspace: "wA", file, at: 1, handedOver: { at: 2, to, ...(rotated && { rotated }) } }));
}
test("F006: the command center's settlement goes to the live successor of a main that handed over", async () => {
	const { a, say } = await takeSeat(); transfer("charlie", "delta");
	tw.sessions = [{ id: "delta", name: "Colors" }] as never;
	await say(quote);
	assert.match(words(await a.tool("boss_wait_ask", { ids, quote, where: "this pane" })), /delta.*delivered/);
	assert.equal(tw.client("sb-tower-wa")!.sent.at(-1)?.to, "delta");
});
for (const rotated of [false, true]) test(`F007: a holder's own press is its notice, even after rotation: ${rotated}`, async () => {
	const { a } = await takeSeat();
	if (rotated) transfer("charlie", a.id, true);
	else updateMemory(tw.slot, "wA", Date.now(), m => { m.entries[0]!.card!.from!.id = a.id; });
	tw.sessions = [{ id: a.id, name: "Colors" }] as never;
	const q = await dialog(a);
	q.dialog.settle((q.dialog.second as string[]).find(x => x.includes("Blue")));
	assert.match(words(await q.result), /no wait_card/);
	assert.equal(tw.client("sb-tower-wa")!.sent.filter(m => m.text.includes("kind=wait_card")).length, 0);
});
test("F007: a rotated holder can still note a prior answer on its own card", async () => {
	const { a } = await takeSeat(); transfer("charlie", a.id, true);
	assert.match(words(await a.tool("boss_wait_ask", { ids, quote, where: "form" })), /settled with his words/);
});
test("F010: pass an exact part of a witnessed message, not the other owner's sentence", async () => {
	const { a, say } = await takeSeat(); await raiser();
	await say(`Tell the other main Thursday works. ${quote}`);
	const pass = (text: string) => a.tool("call_peer", { to: "main", of: "Colors", quote: text, message: "Proceed." });
	await assert.rejects(pass("Use the sample."), /verbatim/);
	await pass(quote); assert.doesNotMatch(world.broker.delivered.at(-1)!.message, /Thursday/);
	assert.match(words(await a.tool("boss_wait_ask", { ids, quote, where: "here" })), /Colors/);
});

test("RV2-F001: a piece that can turn his words round is not a quote; whole sentences and lines are", async () => {
	const { a, say } = await takeSeat(); await raiser();
	const pass = (text: string) => a.tool("call_peer", { to: "main", of: "Colors", quote: text, message: "Proceed." }), settle = (text: string) => a.tool("boss_wait_ask", { ids, quote: text, where: "here" });
	for (const [said, piece] of [["Do not use the blue sample.", "use the blue sample."], ["不同意用藍色。", "同意用藍色。"], ["I disapprove", "approve"], ["用藍色嗎？", "用藍色"], ["用藍色，不對，先別用。", "用藍色"], ["1. 同意\n2. 不同意", "同意"], ["If it rains. Use blue", "Use"],
		["不要。。。用藍色。", "用藍色。"], ["Do not... use the blue sample.", "use the blue sample."], ["以下都不要做：\n用藍色\n刪舊檔", "用藍色"], ["以下都不要做：\n用藍色\n刪舊檔", "刪舊檔"], ["Do not do these:\n\n- delete the old files", "- delete the old files"]] as const) {
		await say(said);
		await assert.rejects(pass(piece), /whole sentences/, said); await assert.rejects(settle(piece), /whole sentences/, said);
	}
	await say("用紅色。不要動藍色。\n檔案在 /tmp/a.png");
	for (const piece of ["不要動藍色。", "檔案在 /tmp/a.png", "用紅色。不要動藍色。"]) { await pass(piece); assert.match(world.broker.delivered.at(-1)!.message, /part of a longer message/); }
	await say("檔案：\n/tmp/b.png\n\n用紅色。"); await pass("/tmp/b.png"); await pass("用紅色。"); await pass("檔案：\n/tmp/b.png");
	await say(quote); await pass(quote); assert.doesNotMatch(world.broker.delivered.at(-1)!.message, /part of a longer/);
});
test("RV2-F008: two cards settled in one turn with different sentences both count", async () => {
	const { a, say } = await takeSeat(); await raiser();
	updateMemory(tw.slot, "wA", Date.now(), m => m.entries.push({ ...structuredClone(m.entries[0]!), id: "W2" }));
	await say(`${quote} Keep the red one.`);
	const settle = (id: string, text: string) => a.tool("boss_wait_ask", { ids: [id], quote: text, where: "here" });
	await Promise.all([settle("W1", quote), settle("W2", "Keep the red one.")]);
	assert.deepEqual(loadMemory(tw.slot, "wA").memory.entries.map(e => e.settled?.quote), [quote, "Keep the red one."]);
	assert.match(loadMemory(tw.slot, "wA").memory.entries[0]!.settled!.where, /part of a longer message/);
});

test("F004: several mid-turn submissions become witnesses only at their own user message", async () => {
	const { a, submit } = await takeSeat(); await raiser();
	const path = "Use the sample at /tmp/blue.";
	const pass = () => a.tool("call_peer", { to: "main", of: "Colors", quote: path, message: "Proceed." });
	for (const text of [quote, path]) { submit(text); await a.fire("input", { source: "interactive", text }); }
	await assert.rejects(pass(), /verbatim/);
	for (const text of [quote, path]) await a.fire("message_start", { message: { role: "user", content: [{ type: "text", text }] } });
	assert.match(words(await a.tool("boss_wait_ask", { ids, quote, where: "here" })), /Colors/);
	await pass();
	await a.fire("agent_settled"); await assert.rejects(pass(), /verbatim/);
});

test("a card box reply carries the boss's words once, with the original wait id", async () => {
	const { c, ledger } = await raiser();
	const result = await ask({ cmd: "tower-event", workspace: "wA", text: quote, answers: "W1" });
	assert.ok(result.ok);
	assert.match(words(await c.tool("boss_wait_ask", { ids })), /Use the blue sample/);
	assert.match(JSON.stringify(ledger.state.tasks[0]?.metadata?.waitAnswers), /Use the blue sample/);
	assert.equal(pending(), undefined);
	assert.ok(memorySummary(loadMemory(tw.slot, "wA").memory, Date.now()).bossWaits[0]?.answered);
	const correct = () => ask({ cmd: "tower-memory", workspace: "wA", json: { op: "press", id: "W1", act: "choose", option: 1 } });
	assert.equal((await correct()).status, 200, "F008: a press after a reply corrects it");
	assert.equal((await correct()).status, 409);
	assert.equal(loadMemory(tw.slot, "wA").memory.entries[0]?.response?.text, "Red");
	assert.match(tw.client("sb-tower-wa")!.sent.at(-1)!.text, /Red|red/);
	assert.match(words(await c.tool("boss_wait_ask", { ids })), /Red/);
	assert.match(JSON.stringify(ledger.state.tasks[0]?.metadata?.waitAnswers), /Red/);
});

test('RV2-F003: the raiser hears a reply in its own dialog only once', async () => {
	const { c } = await raiser(), q = await dialog(c);
	q.dialog.settle((q.dialog.second as string[]).find(x => x.includes('Reply')));
	assert.match(words(await q.result), /typed/); assert.equal(loadMemory(tw.slot, 'wA').memory.entries[0]?.response?.text, 'typed');
	assert.equal(tw.client('sb-tower-wa')!.sent.filter(m => m.text.includes('kind=wait_card')).length, 0);
});
test('RV2-F005: no pending mark for a tower card or once the raiser reports no matching todo', async () => {
	const { c, ledger } = await raiser(); ledger.commit([]);
	updateMemory(tw.slot, 'wA', Date.now(), m => { delete m.entries[0]!.item; });
	await ask({ cmd: 'tower-event', workspace: 'wA', answers: 'W1', text: 'Use blue' });
	await c.tool('boss_wait_ask', { ids }); assert.equal(pending(), undefined);
});
test('RV2-F005: a tower-only card has no session to acknowledge a todo', async () => {
	updateMemory(tw.slot, 'wA', Date.now(), m => { delete m.entries[0]!.item; delete m.entries[0]!.card!.from; });
	await ask({ cmd: 'tower-event', workspace: 'wA', answers: 'W1', text: 'Use blue' });
	assert.equal(pending(), undefined);
});
test('RV2-F009: a rotated raiser asking back keeps the question id and todo binding', async () => {
	await ask({ cmd: 'tower-event', workspace: 'wA', answers: 'W1', text: 'Which size?' }); transfer('charlie', 'delta', true);
	const { value } = updateMemory(tw.slot, 'wA', Date.now(), m => {
		m.next.W = 2; const { from, ...card } = m.entries[0]!.card!;
		return addCardWait(m, Date.now(), 'run', { ok: true, restates: 'W1', from: { id: 'delta' }, card: { ...card, do: 'Which size?' } }, { ...from!, id: 'delta' }, false, id => rotatedTo(tw.stateDir, id));
	});
	assert.equal(value.id, 'W1'); assert.equal(value.item?.uid, uid); assert.equal(value.response, undefined);
});

test("F008: after a reply the raiser can ask back on the same card with a new question", async () => {
	await ask({ cmd: "tower-event", workspace: "wA", text: "Which sample?", answers: "W1" });
	const again = "Which color for the larger sample?";
	const { value } = updateMemory(tw.slot, "wA", Date.now(), m => {
		m.next.W = 2;
		const { from, ...card } = m.entries[0]!.card!;
		return addCardWait(m, Date.now(), "next", { ok: true, restates: "W1", from: { carried: from! }, card: { ...card, do: again } }, undefined);
	});
	assert.equal(value.id, "W1"); assert.equal(value.state, "open"); assert.equal(value.response, undefined);
	assert.equal(value.item?.uid, uid); assert.equal(value.card?.do, again);
});

test("F012: an answer without an explicit binding stays pending until the wait token's todo confirms it", async () => {
	const { c, ledger } = await raiser();
	updateMemory(tw.slot, "wA", Date.now(), m => { delete m.entries[0]!.item; });
	const press = await ask({ cmd: "tower-memory", workspace: "wA", json: { op: "press", id: "W1", act: "choose", option: 1 } });
	assert.equal(press.status, 200); assert.equal(pending(), true);
	assert.match(words(await c.tool("boss_wait_ask", { ids })), /Red/);
	assert.match(JSON.stringify(ledger.state.tasks[0]!.metadata?.waitAnswers), /Red/);
	assert.equal(pending(), undefined);
});

for (const mode of ["event", "old", "failed"]) test(`a passive answer marks the todo only after a ledger receipt: ${mode}`, async () => {
	const { c } = await raiser();
	const calls: Record<string, unknown>[] = [];
	if (mode !== "old") c.on("todo:wait-answer", payload => {
		const req = payload as Record<string, unknown>;
		calls.push({ ...req });
		req.out = mode === "event" ? Promise.resolve({ ok: true }) : Promise.reject(new Error("write failed"));
	});
	const result = await ask({ cmd: "tower-memory", workspace: "wA", json: { op: "press", id: "W1", act: "choose", option: 1 } });
	assert.equal(result.status, 200); assert.equal(pending(), true);
	const text = tw.client("sb-tower-wa")!.sent.at(-1)!.text;
	await c.fire("message_start", { message: { role: "custom", customType: "intercom_message", details: { message: { content: { text } } } } });
	assert.equal(pending(), mode === "event" ? undefined : true);
	if (mode !== "old") assert.deepEqual(calls[0], { v: 1, sessionId: "charlie", item: uid, workspace: "wA", card: "W1", answer: { text: "Red", at: loadMemory(tw.slot, "wA").memory.entries[0]!.press!.at, where: "pi" }, out: undefined });
	if (mode === "old") {
		assert.match(words(await c.tool("boss_wait_ask", { ids })), /Red/);
		assert.equal(pending(), undefined);
	}
});

test("a command relay marks his words, not the sender's instructions; a gone main is not reported as reached", async () => {
	const { a, say } = await takeSeat(), { c } = await raiser();
	await say(quote);
	const pass = () => a.tool("call_peer", { to: "main", of: "Colors", quote, message: "The path is /tmp/sample." });
	await pass();
	assert.match(world.broker.delivered.at(-1)!.message, /boss's words through the command center.*Use the blue sample/s);
	await c.stop(); await assert.rejects(pass(), /No live main/);
});

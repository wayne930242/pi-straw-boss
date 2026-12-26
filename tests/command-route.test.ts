import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordPath } from '../src/roles.ts';
import { afterEach, beforeEach, test } from "node:test";
import { latestReceipt } from "../src/commandmail.ts";
import { bodyOf, fieldsOf } from "../src/headerfields.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import { headRoutes } from "../src/headroutes.ts";
import { commandOwner } from "../src/seat.ts";
import { callControl } from "../src/server/socket.ts";
import { towerPanel } from "../src/server/towerpanel.ts";
import { updateMemory } from "../src/server/towermemory.ts";
import { type Agent, until, World } from "./fakes.ts";
import type { Running } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

let tw: TowerWorld, server: Running, mains: World, a: Agent, c: Agent, submit: (text: string) => void;
const ask = async (r: Record<string, unknown>) => (await callControl(server.handle.endpoint, tw.record()!.secret, r as { cmd: string })).reply as { ok: boolean; error?: string };
const deps = () => ({ stateDir: tw.stateDir, ask });
const page = async (text: string, phone = false) => (await headRoutes(towerPanel(() => tw.expose), ["sessions", "sb-head", "input"], { text, as: "send" }, v => String(v), phone))!;
const delivered = () => tw.clients.flatMap(client => client.sent.filter(m => fieldsOf(m.text)?.scope === "command-in").map(m => ({ ...m, from: client.sessionId! })));
const incoming = (from: string, text: string) => ({ role: "custom", customType: "intercom_message", details: { from: { id: from }, message: { content: { text } } } });
async function appointed(agent: Agent, command = true) {
	const n = agent.dialogs.length, done = agent.tool("boss_duty", { command, reason: "Handle questions" });
	await until(() => agent.dialogs.length > n, "confirmation"); agent.dialogs.at(-1)!.settle(true); await done;
}
async function main(id: string, n: number) {
	const m = mains.agent({ id, name: id, pane: `wA:p${n}`, tab: `wA:t${n}`, ui: true, deps: deps() });
	m.file = join(tw.stateDir, `session_${id}.jsonl`);
	if (id === "alpha") submit = m.terminalEditor();
	await m.start(); await m.promote(); return m;
}
beforeEach(async () => {
	tw = new TowerWorld(); tw.setFlag(true); mains = new World();
	server = await tw.start(); await server.handle.ready;
	await ask({ cmd: "ensure-tower", workspace: "wA" });
	a = await main("alpha", 1); c = await main("charlie", 2); await appointed(a);
	tw.sessions = [a, c].map(m => ({ id: m.id, name: m.id })) as never;
});
afterEach(async () => { await mains.stopAll(); await tw.close(); });

test("A hands over to B; B answers C's card and relays a head-page line to C, with silent receipts on both legs", async () => {
	let b!: Agent;
	mains.herdr.onAgentStart = p => {
		b = mains.agent({ id: "bravo", name: "bravo", pane: p.pane_id, env: { STRAW_BOSS_ROLE: p.env?.find(e => e.startsWith("STRAW_BOSS_ROLE="))?.slice(16) ?? "" }, ui: true, deps: deps() });
		void b.start();
	};
	const handoff = join(tw.stateDir, "handoff.md"); writeFileSync(handoff, "Continue here.");
	await a.tool("boss_handover", { handoff, reason: "long context" });
	await b.fire("agent_settled"); await mains.quiet();
	assert.equal(commandOwner(tw.stateDir), b.id);
	tw.sessions = [b, c].map(m => ({ id: m.id, name: m.id })) as never;
	updateMemory(tw.slot, "wA", Date.now(), m => m.entries.push({ id: "W1", kind: "wait", by: "run", via: "run", text: "Use blue?", at: new Date().toISOString(), for: "boss", state: "open", card: { type: "choice", lang: "en", happened: "Samples arrived.", do: "Use blue?", from: { id: c.id, name: c.id, role: "main" }, options: [{ label: "Blue", then: "Use blue." }, { label: "Red", then: "Use red." }] } }));
	const n = b.dialogs.length, answer = b.tool("boss_wait_ask", { ids: ["W1"] });
	await until(() => b.dialogs.length > n, "other main's card");
	const dlg = b.dialogs.at(-1)!; dlg.settle((dlg.second as string[]).find(x => x.includes("Blue"))); await answer;
	const notice = tw.client("sb-tower-wa")!.sent.find(m => fieldsOf(m.text)?.kind === "wait_card")!;
	assert.equal(notice.to, c.id); assert.match(notice.text, /Blue/);
	const text = "Use /tmp/sample.txt with the blue version.";
	assert.equal((await page(text)).status, 200);
	assert.deepEqual(delivered().map(m => [m.to, bodyOf(m.text)]), [[b.id, text]]);
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, false);
	const msg = delivered()[0]!, message = incoming(msg.from, msg.text);
	await b.fire("before_agent_start", { messageType: "custom", message, systemPromptOptions: { sections: {} } });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, true);
	await b.tool("call_peer", { to: "main", of: c.id, quote: text, message: "Use the supplied path." });
	const outgoing = mains.broker.delivered.at(-1)!;
	assert.equal(outgoing.to, c.id); assert.ok(outgoing.message.includes(text));
	const before = mains.broker.delivered.length;
	await c.fire("message_start", { message: incoming(b.id, outgoing.message + "changed") });
	assert.equal(latestReceipt(tw.stateDir, "out")?.received, false);
	await c.fire("message_start", { message: incoming(b.id, outgoing.message) });
	assert.equal(latestReceipt(tw.stateDir, "out")?.received, true);
	assert.equal(mains.broker.delivered.length, before, "a receipt sends no message");
});

test("F002: a page line in flight during handover goes through the former holder once; the new holder alone acknowledges it", async () => {
	const text = "Use the blue layout.";
	let b!: Agent;
	mains.herdr.onAgentStart = p => {
		b = mains.agent({ id: "bravo", name: "bravo", pane: p.pane_id, env: { STRAW_BOSS_ROLE: "main" }, ui: true, deps: deps() });
		void page(text).then(() => b.start());
	};
	const handoff = join(tw.stateDir, "handoff.md"); writeFileSync(handoff, "Continue here.");
	await a.tool("boss_handover", { handoff, reason: "long context" });
	// It is still working its first turn: the forwarded message arrives before agent_settled.
	assert.equal(commandOwner(tw.stateDir), b.id);
	const sent = delivered()[0]!; assert.equal(sent.to, a.id);
	const message = incoming(sent.from, sent.text);
	await a.fire("before_agent_start", { messageType: "custom", message, systemPromptOptions: { sections: {} } });
	await a.fire("message_start", { message });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, false);
	const hops = mains.broker.delivered.filter(x => fieldsOf(x.message)?.scope === "command-in");
	assert.deepEqual(hops.map(h => h.to), [b.id]);
	assert.ok(a.sent.some(m => /passed to bravo.*do not act/i.test(m.content) && m.content.includes(text)));
	await b.fire("message_start", { message: incoming(a.id, hops[0]!.message) });
	assert.equal(latestReceipt(tw.stateDir, "in")?.name, b.name);
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, true);
	await b.tool("call_peer", { to: "main", of: c.id, quote: text, message: "Proceed." });
	assert.equal(mains.broker.delivered.at(-1)!.to, c.id);
});

for (const gone of [true, false]) test(`a witnessed line queued at handover (successor gone: ${gone})`, async () => {
	const text = 'Use the second folder.'; submit(text); await a.fire('input', { source: 'interactive', text });
	let b!: Agent;
	mains.herdr.onAgentStart = p => { b = mains.agent({ id: 'bravo', name: 'bravo', pane: p.pane_id, env: { STRAW_BOSS_ROLE: 'main' }, ui: true, deps: deps() }); void b.start(); };
	const handoff = join(tw.stateDir, 'handoff.md'); writeFileSync(handoff, 'Continue here.');
	await a.tool('boss_handover', { handoff, reason: 'long context' });
	if (gone) mains.broker.disconnect(b);
	await a.fire('message_start', { message: { role: 'user', content: text } });
	if (gone) {
		assert.ok(a.notices.some(n => n.text.includes(text)));
		assert.ok(!a.sent.some(m => /do not act/.test(m.content) && m.content.includes(text))); return;
	}
	const hops = mains.broker.delivered.filter(x => fieldsOf(x.message)?.scope === 'command-in');
	assert.deepEqual(hops.map(x => x.to), [b.id]);
	await b.fire('message_start', { message: incoming(a.id, hops[0]!.message) });
	await b.tool('call_peer', { to: 'main', of: c.id, quote: text, message: 'The folder.' });
	assert.ok(a.sent.some(m => /passed to bravo.*do not act/i.test(m.content) && m.content.includes(text)));
});
for (const redirected of [true, false]) test(`RV2-F007: relay in flight to a main that handed over (broker redirect: ${redirected})`, async () => {
	const quote = 'Use blue.'; submit(quote); await a.fire('input', { source: 'interactive', text: quote });
	await a.fire('message_start', { message: { role: 'user', content: quote } });
	await a.tool('call_peer', { to: 'main', of: c.id, quote, message: 'Check.' });
	const sent = mains.broker.delivered.at(-1)!, b = await main('bravo', 3);
	const file = c.file!, path = recordPath(tw.stateDir, file); mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: 'main', pane: c.pane, tab: 'wA:t2', workspace: 'wA', file, at: 1, handedOver: { at: 2, to: b.id, rotated: redirected } }));
	if (!redirected) {
		for (let i = 0; i < 2; i++) await c.fire('message_start', { message: incoming(a.id, sent.message) });
		assert.equal(latestReceipt(tw.stateDir, 'out')?.received, false);
		const hops = mains.broker.delivered.filter(x => fieldsOf(x.message)?.scope === 'command-out' && x.to === b.id);
		assert.equal(hops.length, 1); await b.fire('message_start', { message: incoming(c.id, hops[0]!.message) });
	} else await b.fire('message_start', { message: incoming(a.id, sent.message) });
	assert.equal(latestReceipt(tw.stateDir, 'out')?.received, true); assert.equal(latestReceipt(tw.stateDir, 'out')?.name, b.name);
});

for (const source of ["phone", "command"]) test(`F003: a ${source} reply to a head card never goes to the seat as chat`, async () => {
	await tw.expose!.head.ensure();
	updateMemory(tw.slot, HEAD_KEY, Date.now(), m => m.entries.push({ id: "W1", kind: "wait", by: "run", via: "run", text: "Use blue?", at: new Date().toISOString(), for: "boss", state: "open", card: { type: "action", lang: "en", happened: "Ready", do: "Use blue?", command: "show" } }));
	const reply = { text: "Use blue.", answers: "W1" };
	if (source === "command") assert.ok((await ask({ cmd: "head-event", ...reply })).ok);
	else assert.equal((await headRoutes(towerPanel(() => tw.expose), ["sessions", "sb-head", "input"], reply, String, true))?.status, 200);
	assert.equal(delivered().length, 0);
	await until(() => tw.pis.size === 1, "the head receives the answer");
});

test("the phone and command send to the holder, even during reload, and no run is woken; vacancy restores the old route", async () => {
	const phone = await page("phone", true);
	assert.equal(phone.status, 200);
	assert.equal((phone.body as { sentTo?: string }).sentTo, a.id, "F011: the POST tells Zen not to wait for a head echo");
	assert.ok((await ask({ cmd: "head-event", text: "command" })).ok);
	await a.stop("reload"); tw.sessions = [];
	const client = tw.client(delivered()[0]!.from)!;
	client.deliver = { delivered: true, delivery: "queued" };
	assert.equal((await page("reload")).status, 200);
	assert.deepEqual(delivered().map(m => [m.to, bodyOf(m.text)]), [[a.id, "phone"], [a.id, "command"], [a.id, "reload"]]);
	assert.equal(tw.pis.size, 0);
	a = await main("alpha", 1); const queued = delivered().at(-1)!;
	await a.fire("message_start", { message: incoming(queued.from, queued.text) });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, false, "F013: confirmation of the last send cannot hide the two earlier ones");
	const [first, second] = delivered();
	await a.fire("message_start", { message: incoming(second!.from, second!.text) });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, false);
	await a.fire("message_start", { message: incoming(first!.from, first!.text) });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, true);
	await appointed(a, false); assert.equal((await page("tower")).status, 200);
	await until(() => tw.pis.size === 1, "head tower when vacant");
	assert.equal(delivered().length, 3);
});

test("two messages injected while the holder is busy remain quotable in that turn, with their whitespace intact", async () => {
	const words = ["  Copy the layout\nexactly.  ", "Use the blue version."];
	for (const text of words) {
		assert.equal((await page(text)).status, 200);
		const msg = delivered().at(-1)!;
		await a.fire("message_start", { message: incoming(msg.from, msg.text) });
		assert.equal(latestReceipt(tw.stateDir, "in")?.received, true);
	}
	for (const quote of words) {
		await a.tool("call_peer", { to: "main", of: c.id, quote, message: "Use this." });
		assert.ok(mains.broker.delivered.at(-1)!.message.includes(JSON.stringify(quote)));
	}
	await a.fire("agent_settled");
	await assert.rejects(a.tool("call_peer", { to: "main", of: c.id, quote: words[0], message: "Replay" }), /verbatim/);
});

for (const source of ["head page", "phone", "pane", "steer", "reply", "button"]) test(`the boss's words reach the owning tab once: ${source}`, async () => {
	const quote = "Blue";
	if (source === "reply" || source === "button") {
		await tw.expose!.head.ensure();
		updateMemory(tw.slot, HEAD_KEY, Date.now(), m => m.entries.push({ id: "W1", kind: "wait", by: "run", via: "run", text: "Color?", at: new Date().toISOString(), for: "boss", state: "open", card: { type: "choice", lang: "en", happened: "Samples ready.", do: "Color?", from: { id: c.id, name: c.name, role: "main" }, options: [{ label: quote, then: "Use blue." }, { label: "Red", then: "Use red." }] } }));
		const route = source === "reply" ? ["sessions", "sb-head", "input"] : ["head", "memory"];
		const body = source === "reply" ? { answers: "W1", text: quote } : { op: "press", id: "W1", act: "choose", option: 0 };
		assert.equal((await headRoutes(towerPanel(() => tw.expose), route, body, String, true))?.status, 200);
		assert.deepEqual(delivered(), [], "the holder does not receive a second copy");
		const notices = tw.clients.flatMap(client => client.sent.filter(x => fieldsOf(x.text)?.kind === "wait_card"));
		assert.deepEqual(notices.map(x => x.to), [c.id]); assert.match(notices[0]!.text, /blue/i);
		return;
	}
	if (source === "pane" || source === "steer") {
		submit(quote); await a.fire("input", { source: "interactive", text: quote });
		if (source === "pane") await a.fire("before_agent_start", { messageType: "user", prompt: quote, systemPromptOptions: { sections: {} } });
		await a.fire("message_start", { message: { role: "user", content: quote } });
	} else {
		assert.equal((await page(quote, source === "phone")).status, 200);
		assert.deepEqual(delivered().map(x => x.to), [a.id]);
		const msg = delivered()[0]!;
		await a.fire("message_start", { message: incoming(msg.from, msg.text) });
		assert.equal(latestReceipt(tw.stateDir, "in")?.received, true);
	}
	await a.tool("call_peer", { to: "main", of: c.id, quote, message: "Proceed." });
	const relays = mains.broker.delivered.filter(x => fieldsOf(x.message)?.scope === "command-out");
	assert.deepEqual(relays.map(x => x.to), [c.id]); assert.match(relays[0]!.message, /Blue/);
	assert.equal(latestReceipt(tw.stateDir, "out")?.received, false);
	await c.fire("message_start", { message: incoming(a.id, relays[0]!.message) });
	assert.equal(latestReceipt(tw.stateDir, "out")?.received, true);
});

test("an unknown delivery never falls back to a second recipient", async () => {
	await tw.expose!.head.ensure();
	for (const client of tw.clients) client.deliver = { delivered: false, delivery: "unknown" };
	assert.equal((await page("do not repeat")).status, 409);
	assert.equal(delivered().length, 1); assert.equal(tw.pis.size, 0);
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, false);
	const msg = delivered()[0]!;
	await a.fire("message_start", { message: incoming(msg.from, msg.text) });
	assert.equal(latestReceipt(tw.stateDir, "in")?.received, true, "late confirmation names this send");
});

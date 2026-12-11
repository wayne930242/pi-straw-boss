import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { stamp } from "../src/header.ts";
import { callControl } from "../src/server/socket.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

let world: TowerWorld;
beforeEach(() => { world = new TowerWorld(); world.setFlag(true); });
afterEach(() => world.close());
const from = { id: "sender-1", name: "notes-main", role: "main" as const };
const body = 'Fix the notes exporter.\nKeep this quote verbatim: 「保留原文」\n' + 'check each line\n'.repeat(200) + 'Final acceptance: preserve the last line.';
const ask = (s: Running, q: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, q as { cmd: string }).then(r => r.reply!);
async function routedRun() {
	const s = await world.start();
	await s.handle.ready;
	assert.equal((await ask(s, { cmd: "ensure-tower", workspace: "wA" })).ok, true);
	const sender = { ...from };
	world.sessions.push(sender);
	const client = world.client("sb-tower-wa")!;
	const text = stamp({ from, kind: "call_tower", why: "route", route: "notes", scope: "tower", to: [{ id: "sb-tower-wa", name: "Tower", role: "tower" }], reply: false }, body);
	client.incoming(from, { id: "route-1", content: { text } });
	await until(() => world.pis.size > 0, "a run for the route");
	const [id, pi] = [...world.pis][0]!;
	let token: unknown;
	await until(async () => Boolean(token = (await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token), "the run's claim");
	// A plain open posts a dispatched item (docs/specs/2026-12-11-tower-dispatch.md §4): its pi joins under the session id reserved for the item's claim.
	world.herdr.onAgentStart = (p, args) => { const at = args.indexOf("--session-id"); joined.id = at >= 0 ? args[at + 1]! : "new-main"; p.tokens.sb_role = "main"; world.sessions.push({ id: joined.id, herdrLocation: { status: "current", paneId: p.pane_id } }); };
	const poll = async () => (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string; text: string };
	const take = async (id: string) => assert.equal((await ask(s, { cmd: "run-taken", token, id })).ok, true);
	const open = (sender: string, raw = false) => ask(s, raw ? { cmd: "open-main", token, workspace: "wA", request: body, sender } : { cmd: "run-tool", token, tool: "boss_open_main", args: { request: body, sender } });
	return { client, poll, take, open, sender };
}
const joined = { id: "new-main" };

test("the first idle delivery carries both the route guidance and the sender's whole request", async () => {
	const { poll } = await routedRun();
	const event = await poll();
	assert.match(event.text, /No live main's topic covers it: open one with boss_open_main/);
	assert.ok(event.text.includes(body), "the first route turn lacks the verbatim handoff");
});

test("a route opens no tab until this run takes the sender's pending events, including an offered one", async () => {
	const { client, poll, take, open, sender } = await routedRun();
	const created = () => world.herdr.commands("tab", "create").length;
	const before = created();
	const first = await poll();
	assert.match(String((await open(from.id)).error), /read the pending event first/i);
	await take(first.id);
	client.incoming(from, { id: "clarify", content: { text: "One clarification before you open it." } });
	client.incoming({ id: "other" }, { id: "other-msg", content: { text: "Another sender's request." } });
	const note = await poll();
	assert.match(note.text, /One clarification/);
	sender.name = "renamed-notes-main"; // The opener resolves the sender by its current name, not the one on the queued event.
	assert.match(String((await open(sender.name)).error), /read the pending event first/i);
	assert.match(String((await open(from.id, true)).error), /read the pending event first/i);
	assert.equal(created(), before);
	await take(note.id);
	const opened = await open(sender.name);
	assert.equal(opened.ok, true, JSON.stringify(opened));
	assert.equal(created(), before + 1);
	assert.ok(client.sent.some(s => s.to === joined.id && s.text.includes(body)));
});

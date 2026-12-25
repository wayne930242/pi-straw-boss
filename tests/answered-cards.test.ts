import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { recordPath } from "../src/roles.ts";
import { ledgerFile } from "../src/server/ledger.ts";
import { callControl } from "../src/server/socket.ts";
import { addCardWait, type Entry, loadMemory, memoryRequest, memorySummary, updateMemory } from "../src/server/towermemory.ts";
import { readQueue } from "../src/server/towerstore.ts";
import { checkCard } from "../src/server/waitcard.ts";
import { type Agent, settle, until, World } from "./fakes.ts";
import { type Running } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// A card the boss answered somewhere else (docs/specs/2026-11-07-wait-cards.md, Amendment 2026-12-25): the main that raised it ends it with his words, sb says when to, and nothing of it lets an agent answer for him.

const CARD = { type: "action", lang: "en", happened: "The build is ready.", do: "Look at the preview page.", url: "https://example.com/p", after: "The main ships it." };
const FROM = { id: "main-1", name: "mp-print", role: "main" };
const SAID = { quote: "可以，照這樣出", where: "a form" };

// --- the server's part (AC1 to AC3) -----------------------------------------------------------------------------------------------------------------------------------------------------------------

let tw: TowerWorld, s: Running;
type Reply = Record<string, unknown> & { ok: boolean; error?: string; status?: number; body?: { reason?: string } };
const ask = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, tw.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const memory = () => loadMemory(tw.slot, "wA").memory;
const entry = (id: string) => memory().entries.find((e) => e.id === id)!;
const plant = (over: Record<string, unknown> = {}, more: Partial<Entry> = {}) => updateMemory(tw.slot, "wA", Date.now(), (m) => {
	const id = `W${m.entries.length + 1}`, { from = FROM, ...card } = over; // `null`: the tower's own
	m.entries.push({ id, kind: "wait", text: "t", by: "run", via: "run", at: new Date().toISOString(), run: "r1", for: "boss", state: "open", card: { ...CARD, ...card, ...(from ? { from } : {}) }, ...more } as Entry);
	return id;
}).value;
const settleCard = (id: string, over: Record<string, unknown> = {}, via = "ask") => ask({ cmd: "tower-memory", workspace: "wA", json: { op: "settle", id, asker: "main-1", ...SAID, ...over }, via });
const press = (id: string, json: Record<string, unknown> = { act: "done" }) => ask({ cmd: "tower-memory", workspace: "wA", json: { op: "press", id, ...json }, via: "pi" });
const listed = async () => ((await ask({ cmd: "boss-waits" })).towers as { waits: { id: string }[] }[]).flatMap((t) => t.waits.map((w) => w.id));

async function server() {
	tw = new TowerWorld();
	tw.setFlag(true);
	s = await tw.start();
	await s.handle.ready;
	await ask({ cmd: "ensure-tower", workspace: "wA" });
}
let world: World;
beforeEach(() => void (world = new World()));
afterEach(async () => { await world.stopAll(); await tw?.close(); tw = undefined as never; });

test("A: the raiser settles its card: off every list at once, with his words, where, and who wrote them down; the tower gets a quiet notice and no run; no button is pressed", async () => {
	await server();
	const id = plant(), runs = tw.pis.size, sent = tw.client("sb-tower-wa")!.sent.length;
	assert.deepEqual(await listed(), [id]);
	const done = await settleCard(id);
	assert.equal(done.status, 200, JSON.stringify(done));
	assert.deepEqual(await listed(), []);
	const e = entry(id);
	assert.deepEqual([e.state, e.press], ["resolved", undefined]);
	assert.equal(e.outcome, 'you answered elsewhere (a form, noted by mp-print): "可以，照這樣出"');
	const [shown] = memorySummary(memory(), Date.now()).bossWaits;
	assert.equal(shown!.state, "resolved", "the page's own rule for a card that is off the list");
	assert.deepEqual({ ...shown!.settled, at: undefined }, { name: "mp-print", ...SAID, at: undefined }, "without the session id");
	const [notice] = readQueue(tw.slot, "wA");
	assert.equal(notice?.quiet, true);
	assert.match(notice!.text, /^Wait W1 \(Look at the preview page\.\) is answered and off the boss's list: he said it elsewhere \(a form\), and mp-print, which raised it, wrote it down: "可以，照這樣出"/);
	assert.equal(tw.pis.size, runs, "no run for it");
	assert.equal(tw.client("sb-tower-wa")!.sent.length, sent, "no wait_card");
	const line = readFileSync(ledgerFile(tw.slot.stateDir, Date.now()), "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.kind === "wait_answered");
	assert.deepEqual([line.id, line.by], [id, "elsewhere"]);
});

test("A: refused, with nothing written: another main's card, a secret card, the tower's own, a teammate's, no quote, a secret in the quote, and any door but the raiser's tool", async () => {
	await server();
	const id = plant(), secret = plant({ type: "secret", url: undefined, secret: { name: "the key" } }), self = plant({ from: null }), link = plant({ from: { id: "link:box", name: "box", role: "device" } });
	const before = JSON.stringify(memory().entries);
	const why = async (r: Promise<Reply>) => { const x = await r; assert.notEqual(x.status, 200, JSON.stringify(x)); return x.body?.reason ?? x.error ?? ""; };
	assert.match(await why(settleCard(id, { asker: "main-2" })), /not a card you raised/);
	assert.match(await why(settleCard(secret)), /asks for a secret: only the boss answers it/);
	assert.match(await why(settleCard(self)), /not a card you raised/);
	assert.match(await why(settleCard(link, { asker: "link:box" })), /not a card you raised/);
	assert.match(await why(settleCard(id, { quote: " " })), /quote is missing/);
	assert.match(await why(settleCard(id, { where: undefined })), /where is missing/);
	assert.match(await why(settleCard(id, { quote: "x".repeat(301) })), /too long/);
	assert.match(await why(settleCard(id, { quote: "use token=abcdefg12345" })), /never carries a secret/);
	assert.match(await why(settleCard(id, {}, "gui")), /only the session that raised a card settles it/);
	assert.equal(JSON.stringify(memory().entries), before);
});

test("A: two settles at once: one counts, the other is refused", async () => {
	await server();
	const id = plant(), got = await Promise.all([settleCard(id), settleCard(id, { quote: "不要" })]);
	assert.deepEqual(got.map((r) => r.status).sort(), [200, 409]);
	assert.match(got.find((r) => r.status === 409)!.body!.reason!, /was settled already/);
	assert.equal(entry(id).settled!.quote, got[0]!.status === 200 ? SAID.quote : "不要");
	assert.equal(readQueue(tw.slot, "wA").length, 1, "one notice");
});

test("A: his press wins, whichever comes first: a settle after it is refused, and one before it gives way, which the raiser and the tower are told", async () => {
	await server();
	const first = plant();
	assert.equal((await press(first)).status, 200);
	assert.match((await settleCard(first)).body!.reason!, /was pressed by the boss .*: his press is the answer/);
	const second = plant({ type: "choice", url: undefined, options: [{ label: "Ship", then: "The main ships." }, { label: "Hold", then: "The main waits." }] });
	assert.equal((await settleCard(second)).status, 200);
	const late = await press(second, { act: "choose", option: 1 });
	assert.equal(late.status, 200, JSON.stringify(late));
	const e = entry(second);
	assert.deepEqual([e.state, e.press?.act, e.press?.option, e.settled, e.outcome], ["answered", "choose", 1, undefined, undefined]);
	assert.match(readQueue(tw.slot, "wA").filter((q) => q.kind === "boss").at(-1)!.text, /The boss chose "Hold".*This takes the place of the answer mp-print had written down for him: "可以，照這樣出"\./s);
	const third = plant();
	await Promise.all([settleCard(third), press(third)]);
	assert.deepEqual([entry(third).press?.act, entry(third).settled], ["done", undefined], "at the same moment too");
});

/** `from` rotated into `to`: its role record says so. */
function rotated(stateDir: string, from: string, to: string) {
	const file = join(stateDir, "sessions", `2026-12-25T00-00-00-000Z_${from}.jsonl`);
	mkdirSync(join(stateDir, "roles"), { recursive: true });
	writeFileSync(recordPath(stateDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to, rotated: true } }));
}
test("A: a rotated main settles the card its predecessor raised, and the predecessor no longer does", async () => {
	await server();
	rotated(tw.slot.stateDir, "main-1", "main-9");
	const id = plant();
	assert.match((await settleCard(id)).body!.reason!, /not a card you raised/);
	assert.equal((await settleCard(id, { asker: "main-9" })).status, 200);
	assert.equal(entry(id).settled!.by, "main-9");
});

test("F: the server's rows never name a settled card", async () => {
	await server();
	const id = plant(), rows = async () => ((await ask({ cmd: "asks-rows", session: "main-1" })).rows as { subject: string; wait?: string }[]) ?? [];
	const before = await rows();
	assert.equal((await settleCard(id)).status, 200);
	assert.ok(before.every((r) => r.wait === undefined || r.subject.startsWith(`${r.wait} (/boss wait): `)), JSON.stringify(before));
	assert.deepEqual((await rows()).filter((r) => r.wait === id), []);
});

test("E: a card that asks him to drop a pool item is refused, naming who ends it", () => {
	const got = checkCard({ ...CARD, from: "main-1", url: undefined, command: "/boss pool drop p_abcdef" }, { senders: new Set(["main-1"]), restates: () => undefined });
	assert.equal(got.ok, false);
	assert.match((got as { lines: string[] }).lines.join("\n"), /command: never asks the boss to drop a pool item\. Finished work: its holder ends it with pool done and why/);
	assert.equal(typeof addCardWait, "function");
});

// --- the session's part (AC4 to AC6) ------------------------------------------------------------------------------------------------------------------------------------------------------------------

type Wait = { id: string; from?: string; state?: string; press?: object; type?: string };
function rig(over: { old?: boolean; waits?: Wait[] } = {}) {
	let off = 0;
	const looks: (() => Promise<void>)[] = [], asked: Record<string, unknown>[] = [], state = { waits: over.waits ?? [{ id: "W7" }] as Wait[] };
	const reply = async (r: Record<string, unknown>) => {
		asked.push(r);
		if (r.cmd === "watch-list") return { ok: true, watches: [] };
		if (r.cmd === "boss-waits") return { ok: true, auto: { on: false }, towers: [{ workspace: "wA", label: "Alpha", waits: state.waits.map((w) => ({ id: w.id, text: "t", at: new Date().toISOString(), state: w.state ?? "open", card: { ...CARD, type: w.type ?? "action", do: `Look at ${w.id}`, from: { ...FROM, id: w.from ?? "main-1" } }, ...(w.press ? { press: w.press } : {}) })) }] };
		if (r.cmd === "tower-memory") {
			if (over.old) return { ok: true, ...memoryRequest(old.slot, "wA", Date.now(), r.json as Record<string, unknown>) };
			state.waits = state.waits.filter((w) => w.id !== (r.json as { id: string }).id);
			return { ok: true, status: 200, body: { id: (r.json as { id: string }).id, state: "resolved" } };
		}
		if (r.cmd === "gui-lan-face") return { ok: true, face: "F1" }; // the here mark of a dialog
		return { ok: false, error: "not in this test" };
	};
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { now: () => Date.now() + off, ask: reply as never, idleLook: (fn) => (looks.push(fn), () => {}) } });
	return {
		a, asked, state,
		advance: (ms: number) => void (off += ms),
		look: async () => (await looks.at(-1)!(), await settle()),
		idles: () => a.sent.filter((m) => m.customType === "straw-boss-cards" && m.triggerTurn),
		settles: () => asked.filter((r) => r.cmd === "tower-memory").map((r) => r.json as Record<string, unknown>),
	};
}
/** A server from before `settle`: its memory route, asked in this process. */
const old = { get slot() { return { dir: world.stateDir, stateDir: world.stateDir } as never; } };
async function main(over: Parameters<typeof rig>[0] = {}) {
	const r = rig(over);
	await r.a.start();
	await r.a.call("boss_promote");
	await settle();
	return r;
}
const SETTLES = /boss_wait_ask \{ids, quote: his own words, where: /;
const starts = (a: Agent, event: Record<string, unknown>) => a.fireAll("before_agent_start", { prompt: "p", systemPromptOptions: { sections: {} }, ...event }).then((all) => all.map((x) => (x as { message?: { customType?: string; content?: string } }).message).filter((m) => m?.customType === "straw-boss-cards").map((m) => m!.content!));
const textOf = (r: { content?: unknown }) => (r.content as { text?: string }[]).map((c) => c.text).join("\n");
let rev = 0;
const auto = (on: boolean) => writeFileSync(join(world.stateDir, AUTO_FILE), `${JSON.stringify(seal({ v: 1, rev: ++rev, on, ...(on ? { since: "2026-12-25T00:00:00Z" } : {}), by: { via: "pi", name: "test" } }))}\n`);

test("A: boss_wait_ask with quote and where settles the main's own cards and draws nothing, under auto mode too; another main's is refused before the server is asked", async () => {
	const r = await main({ waits: [{ id: "W7" }, { id: "W8", from: "main-2" }] });
	auto(true);
	const got = await r.a.call("boss_wait_ask", { ids: ["W7", "W8"], ...SAID });
	assert.equal(got.isError, false, textOf(got.result));
	assert.match(textOf(got.result), /^W7: settled with his words; it is off his list.*\nW8: not an open wait card you raised\.$/);
	assert.deepEqual(r.settles(), [{ op: "settle", id: "W7", ...SAID, asker: "main-1" }]);
	assert.equal(r.a.dialogs.length, 0);
	assert.equal((await r.a.call("boss_wait_ask", { ids: ["W7"] })).isError, true, "showing a card stays refused under auto mode");
	assert.equal((await r.a.call("boss_wait_ask", { ids: ["W7"], quote: "可以" })).isError, true, "where goes with it");
	assert.equal((await r.a.call("boss_wait_ask", SAID)).isError, true, "a card is named");
});

test("A: a server from before settle: the main hears it plainly, and the card stays open", async () => {
	const r = await main({ old: true }), got = await r.a.call("boss_wait_ask", { ids: ["W7"], ...SAID });
	assert.equal(got.isError, false);
	assert.match(textOf(got.result), /^W7: not settled, still open: the sb server runs a version from before this\./);
	assert.equal(r.state.waits.length, 1);
});

test("A: a rotated main names its predecessor's card", async () => {
	rotated(world.stateDir, "main-0", "main-1");
	const r = await main({ waits: [{ id: "W7", from: "main-0" }] });
	assert.match(textOf((await r.a.call("boss_wait_ask", { ids: ["W7"], ...SAID })).result), /^W7: settled/);
});

test("B: his message to a main with open cards brings one line with them; a turn he did not start, and a main with none, bring none", async () => {
	const r = await main({ waits: [{ id: "W7" }, { id: "W8", from: "main-2" }, { id: "W9", press: { act: "done" }, state: "answered" }] });
	await r.a.fire("input", { source: "interactive", text: "就照第一版" });
	const [line, ...more] = await starts(r.a, { messageType: "user" });
	assert.equal(more.length, 0);
	assert.match(line!, /W7 «Look at W7»/);
	assert.match(line!, SETTLES);
	assert.ok(!/W8|W9/.test(line!), "only its own, and only those that still wait");
	assert.deepEqual(await starts(r.a, { messageType: "user" }), [], "not at every turn");
	assert.deepEqual(await starts(r.a, { messageType: "custom", message: { customType: "intercom_message", content: "hi" } }), []);
	r.state.waits = [];
	await r.a.fire("input", { source: "interactive", text: "好" });
	assert.deepEqual(await starts(r.a, { messageType: "user" }), []);
});

test("B: a message or a form that comes while a turn runs is followed by the line; a form that starts the turn has it once", async () => {
	const r = await main(), form = { role: "custom", customType: "better-show", content: "Answers: ship it" }, steered = () => r.a.sent.filter((m) => m.customType === "straw-boss-cards" && m.deliverAs === "steer");
	assert.equal((await starts(r.a, { messageType: "custom", message: form })).length, 1);
	await r.a.fire("message_end", { message: form });
	await settle();
	assert.equal(steered().length, 0, "it came with the turn");
	r.a.idle = false;
	await r.a.fire("message_end", { message: { ...form, content: "Answers: hold it" } });
	await settle();
	assert.equal(steered().length, 1);
	await r.a.fire("input", { source: "interactive", text: "等等，先不要" });
	await settle();
	assert.equal(steered().length, 2);
	assert.match(steered()[1]!.content, SETTLES);
});

test("B: an answered ask_user_question carries the line; a cancelled one, and another tool, do not", async () => {
	const r = await main(), result = (toolName: string, details: object, isError = false) => r.a.fireChained("tool_result", { toolName, toolCallId: "c", input: {}, content: [{ type: "text", text: "R" }], details, isError }).then(textOf);
	assert.match(await result("ask_user_question", { answers: [{}], cancelled: false }), SETTLES);
	assert.doesNotMatch(await result("ask_user_question", { answers: [], cancelled: true }), SETTLES);
	assert.equal(await result("read", {}), "R");
	assert.match(await result("call_tower", { boss: "answered" }), SETTLES);
	assert.equal(await result("call_tower", { boss: "tower" }), "R");
});

test("C: a main idle 3 minutes with an open card gets one message for the idle period, with how to settle it and how to show the rest", async () => {
	const r = await main();
	r.advance(2 * 60_000);
	await r.look();
	assert.equal(r.idles().length, 0);
	r.advance(60_000);
	await r.look();
	assert.equal(r.idles().length, 1);
	const text = r.idles()[0]!.content;
	for (const re of [/W7 «Look at W7»/, SETTLES, /boss_wait_ask \{ids: \["W7"\]\}/, /go on with your other work/]) assert.match(text, re);
	r.advance(5 * 60_000);
	await r.look();
	assert.equal(r.idles().length, 1, "once");
	await r.a.fire("before_agent_start", { messageType: "custom", message: { customType: "straw-boss-cards", content: text }, prompt: "", systemPromptOptions: { sections: {} } });
	await r.a.fire("agent_start"); await r.a.fire("agent_settled");
	r.advance(5 * 60_000);
	await r.look();
	assert.equal(r.idles().length, 1, "its own turn is no new work");
});

test("C: nothing under auto mode, for a card he just left unanswered in the dialog, for a pressed one, or with none open", async () => {
	const r = await main();
	auto(true);
	r.advance(10 * 60_000);
	await r.look();
	assert.equal(r.idles().length, 0, "auto mode");
	auto(false);
	await r.look();
	// He leaves the card with Esc in boss_wait_ask's dialog: that tool's ten minutes hold here too.
	const shown = r.a.call("boss_wait_ask", { ids: ["W7"] });
	await until(() => r.a.dialogs.length, "the card's dialog");
	r.a.dialogs[0]!.settle(undefined);
	assert.match(textOf((await shown).result), /do not ask it again for 10 minutes/);
	r.advance(5 * 60_000);
	await r.look();
	assert.equal(r.idles().length, 0, "the tool's cool-down");
	r.advance(6 * 60_000);
	r.state.waits = [{ id: "W7", state: "answered", press: { act: "done" } }];
	await r.look();
	assert.equal(r.idles().length, 0, "pressed");
	r.state.waits = [{ id: "W7" }];
	await r.look();
	assert.equal(r.idles().length, 1, "then it is brought up");
});

test("D: board_read {only: \"waits\"} lists the session's own open cards", async () => {
	const r = await main({ waits: [{ id: "W7" }, { id: "W8", from: "main-2" }] });
	const { waits } = (await r.a.tool("board_read", { only: "waits" })).details as { waits: Record<string, unknown>[] };
	assert.deepEqual(waits.map((w) => [w.card, w.do, w.state, w.tower]), [["W7", "Look at W7", "open", "Alpha"]]);
	assert.match(String(waits[0]!.settle), /boss_wait_ask/);
});

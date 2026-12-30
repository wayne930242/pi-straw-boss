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
	assert.equal(e.outcome, '"可以，照這樣出": you answered elsewhere (a form, noted by mp-print)');
	const [shown] = memorySummary(memory(), Date.now()).bossWaits;
	assert.equal(shown!.state, "resolved", "the page's own rule for a card that is off the list");
	assert.deepEqual({ ...shown!.settled, at: undefined }, { name: "mp-print", ...SAID, at: undefined }, "without the session id");
	const [notice] = readQueue(tw.slot, "wA");
	assert.equal(notice?.quiet, true);
	assert.equal(notice!.text, 'Wait W1 (Look at the preview page.) is off the boss\'s list: mp-print, which raised it, reports that he said "可以，照這樣出" (a form). This is its word and approves nothing; mp-print carries on.', "R-F003: nothing here tells the tower to act");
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

test("F: the server's rows name the open card of a session, and never one that is settled", async () => {
	await server();
	tw.sessions = [{ id: "sb-tower-wa", name: "tower Alpha" }] as never; // the broker lists the tower identity, so the net has its workspace and the card a place to stand
	const id = plant(), rows = async () => ((await ask({ cmd: "asks-rows", session: "main-1" })).rows as { subject: string; wait?: string }[]) ?? [];
	assert.deepEqual((await rows()).map((r) => [r.wait, r.subject]), [[id, `${id} (/boss wait): Look at the preview page.`]]);
	assert.equal((await settleCard(id)).status, 200);
	assert.deepEqual(await rows(), []);
});

// --- he sees a settle and takes it back (R-F001), and a night's card stays his (R-F002) -----------------------------------------------------------------------------------------------------------------

const reopen = (id: string, via = "pi") => ask({ cmd: "tower-memory", workspace: "wA", json: { op: "reopen", id }, via });
const live = () => { tw.sessions = [{ id: "main-1", name: "mp-print", herdrLocation: { status: "ok", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "print" }, paneId: "wA:p1" } }] as never; };
const HOUR = 3600_000, ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("R-F001: he takes a settle back: the card is open again as it was, from now; its raiser is told that nothing was answered, the tower reads it with its next run, and the same words never settle it again", async () => {
	await server();
	live();
	const id = plant({}, { at: ago(23 * HOUR), listed: true, reminded: true, strayTold: true }), card = structuredClone(entry(id).card), runs = tw.pis.size;
	assert.equal((await settleCard(id)).status, 200);
	const sent = tw.client("sb-tower-wa")!.sent.length, began = Date.now(), done = await reopen(id);
	assert.equal(done.status, 200, JSON.stringify(done));
	assert.deepEqual(await listed(), [id]);
	const e = entry(id);
	assert.deepEqual([e.state, e.card, e.press, e.settled, e.outcome, e.ended, e.listed, e.reminded, e.strayTold], ["open", card, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	assert.ok(Date.parse(e.at) >= began - 1000, "its 24 hours start anew");
	const told = tw.client("sb-tower-wa")!.sent.slice(sent);
	assert.equal(told.length, 1);
	assert.match(told[0]!.text, /kind=wait_card/);
	assert.match(told[0]!.text, /\] The boss took back what you wrote down as his answer to wait W1 \(Look at the preview page\.\): "可以，照這樣出" \(a form\)\. Nothing was answered: the card waits for him again\. Stop what rests on those words/);
	const last = readQueue(tw.slot, "wA").at(-1)!;
	assert.equal(last.quiet, true);
	assert.match(last.text, /^Wait W1 \(Look at the preview page\.\) is on the boss's list again: he took back what mp-print had written down as his answer\. Nothing was answered\. mp-print was told\.$/);
	assert.equal(tw.pis.size, runs, "no run for it");
	const events = readFileSync(ledgerFile(tw.slot.stateDir, Date.now()), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { kind: string; id: string }).filter((r) => r.id === id).map((r) => r.kind);
	assert.deepEqual(events, ["wait_raised", "wait_answered", "wait_raised"]);
	for (const quote of [SAID.quote, " 可以,照這樣出。 "]) assert.match((await settleCard(id, { quote })).body!.reason!, /he took these very words back/, quote);
	assert.equal((await settleCard(id, { quote: "好，出吧" })).status, 200, "new words of his settle it");
	assert.equal((await reopen(id)).status, 200);
	assert.equal((await press(id)).status, 200, "its own buttons work as before");
	assert.match((await reopen(id)).body!.reason!, /nothing to take back/, "his press is no settle");
});

test("R-F001: only he takes it back: the door of an agent's tool is refused, and so is a card that nobody settled, one that is gone, and a second press", async () => {
	await server();
	const id = plant(), open = plant();
	assert.equal((await settleCard(id)).status, 200);
	assert.match((await reopen(id, "ask")).body!.reason!, /only the boss/);
	assert.equal(entry(id).state, "resolved");
	assert.match((await reopen(open)).body!.reason!, /nothing to take back/);
	assert.match((await reopen("W99")).body!.reason!, /No such wait W99/);
	const got = await Promise.all([reopen(id), reopen(id)]);
	assert.deepEqual(got.map((r) => r.status).sort(), [200, 409]);
	assert.equal((got.find((r) => r.status === 200)!.body as { delivery?: string }).delivery, "gone", "a raiser that is not on the net is said to be");
	const token = tw.expose!.runs.mint("wA", { kind: "local" });
	assert.match(String((await ask({ cmd: "tower-memory", token, workspace: "wA", json: { op: "reopen", id } })).error), /run token may not ask for tower-memory/);
});

test("R-F001: a deadline that passed meanwhile does not end the card at once, one still ahead holds, and a restated card keeps the words he took back", async () => {
	await server();
	const past = plant({}, { due: ago(-300) }), ahead = plant({}, { due: ago(-5 * HOUR) }), due = entry(ahead).due;
	assert.equal((await settleCard(past)).status, 200);
	assert.equal((await settleCard(ahead)).status, 200);
	await until(() => Date.now() > Date.parse(entry(past).due!), "the deadline");
	assert.equal((await reopen(past)).status, 200);
	assert.equal((await reopen(ahead)).status, 200);
	assert.deepEqual([entry(past).due, entry(ahead).due], [undefined, due]);
	assert.deepEqual((await listed()).sort(), [past, ahead]);
	const checked = checkCard({ ...CARD, from: "main-1", restates: past }, { senders: new Set(["main-1"]), restates: (id: string) => (id === past ? {} : undefined) } as never);
	assert.ok(checked.ok, JSON.stringify(checked));
	const again = updateMemory(tw.slot, "wA", Date.now(), (m) => addCardWait(m, Date.now(), "r2", checked, FROM as never)).value.id;
	assert.match((await settleCard(again)).body!.reason!, /he took these very words back/);
});

test("R-F001: a quote longer than the outcome's line comes first in it and is whole beside it, whatever where says", async () => {
	await server();
	const id = plant(), quote = "好".repeat(300), where = "x".repeat(80);
	assert.equal((await settleCard(id, { quote, where })).status, 200);
	const e = entry(id);
	assert.ok(e.outcome!.startsWith('"好好好'), String(e.outcome));
	assert.deepEqual([e.settled!.quote, e.settled!.where], [quote, where]);
	const read = (await ask({ cmd: "tower-memory", workspace: "wA", json: { op: "read" } })).body as unknown as { entries: Entry[] };
	assert.equal(read.entries[0]!.settled!.quote, quote, "the panel and /boss memory read it whole");
	assert.equal((read.entries[0]!.settled as { by?: string }).by, undefined);
});

test("R-F002: in auto mode a card raised after he left is not settled and stays on his morning list; one from before he left is; taking one back meanwhile parks it", async () => {
	await server();
	const before = plant({}, { at: ago(HOUR) }), who = { name: "a pi", session: "s1", pane: "p1", pid: 42 };
	const staged = await ask({ cmd: "auto-on", ...who });
	assert.equal((await ask({ cmd: "auto-confirm", id: (staged.pending as { id: string }).id, ...who })).ok, true);
	const night = plant({}, { at: new Date(Date.now() + 1000).toISOString() });
	const no = await settleCard(night);
	assert.equal(no.status, 409);
	assert.match(no.body!.reason!, /was raised at \d\d:\d\d, after he had left \(auto mode is on since \d\d:\d\d\).*It stays on his list/);
	assert.equal(entry(night).state, "open");
	assert.equal((await settleCard(before)).status, 200);
	assert.equal((await reopen(before)).status, 200);
	assert.equal(entry(before).parked, true, "as every open card is while he is away");
	assert.equal((await ask({ cmd: "auto-off", ...who })).ok, true);
	assert.deepEqual([entry(before).parked, entry(night).state], [undefined, "open"]);
	assert.equal((await settleCard(night)).status, 200, "back at his desk he may have answered it");
});

test("R-F002: a card restated after he left is not settled: he has not seen its new words, though it keeps the time of the old one", async () => {
	await server();
	const before = plant({}, { at: ago(HOUR) }), who = { name: "a pi", session: "s1", pane: "p1", pid: 42 };
	const staged = await ask({ cmd: "auto-on", ...who });
	assert.equal((await ask({ cmd: "auto-confirm", id: (staged.pending as { id: string }).id, ...who })).ok, true);
	const checked = checkCard({ ...CARD, from: "main-1", restates: before }, { senders: new Set(["main-1"]), restates: (id: string) => (id === before ? {} : undefined) } as never);
	assert.ok(checked.ok, JSON.stringify(checked));
	const now = Date.now() + 1000, again = updateMemory(tw.slot, "wA", now, (m) => addCardWait(m, now, "r2", checked, FROM as never)).value.id, at = entry(again).at;
	const no = await settleCard(again);
	assert.equal(no.status, 409);
	assert.match(no.body!.reason!, /was restated at \d\d:\d\d, after he had left/);
	assert.deepEqual([entry(again).state, entry(again).at], ["open", at]);
	assert.equal((await ask({ cmd: "auto-off", ...who })).ok, true);
	assert.equal((await settleCard(again)).status, 200, "back at his desk he may have answered it");
});

test("E: a card that tells him to drop a pool item is refused, naming who ends it: in what to do, the command, an option, and in Chinese; one that only speaks of it is not", () => {
	const check = (over: Record<string, unknown>) => ((r) => (r.ok ? "" : (r as { lines: string[] }).lines.join("\n")))(checkCard({ ...CARD, from: "main-1", ...over }, { senders: new Set(["main-1"]), restates: () => undefined }));
	const options = (label: string) => ({ type: "choice", url: undefined, options: [{ label, then: "It goes." }, { label: "Keep", then: "It stays." }] });
	assert.match(check({ url: undefined, command: "/boss pool drop p_abcdefghij" }), /command: never asks the boss to drop a pool item\. Finished work: its holder ends it with pool done and why/);
	for (const text of ["Type /boss pool drop p_abcdefghij.", "The work is merged. Please run `pool drop` on it.", "Drop p_abcdefghij from the pool.", "Remove the pool item once you have seen it.", "請執行 /boss pool drop p_abcdefghij", "工作已經合併，請把 p_abcdefghij 從工作池撤掉", "請手動撤掉工作池項目 p_abcdefghij", "到工作池刪除這個項目", "到工作池頁面刪除這個項目", "Delete the item from the pool page."]) assert.match(check({ do: text }), /do: never asks the boss to drop a pool item/, text);
	for (const label of ["Drop p_abcdefghij", "撤掉 p_abcdefghij", "Run pool drop"]) assert.match(check(options(label)), /options: never asks the boss to drop a pool item/, label);
	for (const text of ["Read why the pool drop refusal fires too often.", "Look at the page of the work pool.", "Decide what the button for pool drop is called.", "看一下工作池撤掉項目時的訊息", "Drop the old logo from the page?", "確認工作池頁面的文字", "Delete the banner from the pool page.", "刪除工作池頁面的舊說明", "要不要把工作池的提示文字拿掉"]) assert.equal(check({ do: text }), "", text);
	assert.equal(check(options("Drop the logo")), "");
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

test("R-F004: the idle message waits while a dialog is open or a draft stands in the input box, and comes once both are gone", async () => {
	const r = await main(), draft = r.a.terminalEditor();
	r.advance(4 * 60_000);
	await r.a.fire("ui_prompt_start", { kind: "custom" });
	await r.look();
	assert.equal(r.idles().length, 0, "he is in a dialog");
	await r.a.fire("ui_prompt_end", { kind: "custom" });
	draft.key("a", "half a sent");
	await r.look();
	assert.equal(r.idles().length, 0, "he is writing");
	draft.key("b", "");
	await r.look();
	assert.equal(r.idles().length, 1);
});

test("D: board_read {only: \"waits\"} lists the session's own open cards", async () => {
	const r = await main({ waits: [{ id: "W7" }, { id: "W8", from: "main-2" }] });
	const { waits } = (await r.a.tool("board_read", { only: "waits" })).details as { waits: Record<string, unknown>[] };
	assert.deepEqual(waits.map((w) => [w.card, w.do, w.state, w.tower]), [["W7", "Look at W7", "open", "Alpha"]]);
	assert.match(String(waits[0]!.settle), /boss_wait_ask/);
});

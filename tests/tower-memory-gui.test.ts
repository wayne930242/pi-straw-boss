import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { MemorySummary, TowerService } from "../src/net.ts";
import { El } from "./fake-dom.ts";

// The tower's memory in its comms (gui/towermemory.ts, gui/towermodel.ts): the closed line from the snapshot's summary, the panel read when it opens, the boss's adds, edits, deletes and resolves each
// naming the rev they read, a memory that moved on shown again, a wait for the boss as a notice with its link to the comms, and every text set as text.

const { fillMemory } = await import("../gui/towermemory.ts");
const { fillNotices } = await import("../gui/towernotes.ts");
const { memoryChip, memoryGroups, memoryMeta, memoryWhy, noticeRows } = await import("../gui/towermodel.ts");
const { m } = await import("../gui/paraglide/messages.js");

interface Sent { path: string; body: Record<string, unknown>; csrf: string }
type Entry = { id: string; kind: string; text: string; by: string; via: string; at: string; for?: string; on?: string; state?: string; outcome?: string; settled?: { name: string; quote: string; where: string; at: string } };
type Proposal = { id: string; op: "add" | "retire"; kind: "standing" | "decision"; text: string; target?: string; cites?: string; at: string };
let memory: { rev: number; entries: Entry[]; proposals: Proposal[] };
let sent: Sent[];
let lag: "rev" | undefined;
let delivery = "delivered";
const entry = (id: string, kind: string, text: string, over: Partial<Entry> = {}): Entry => ({ id, kind, text, by: "boss", via: "gui", at: "2026-10-28T10:00:00Z", ...over });
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
Object.assign(globalThis.document, { querySelector: () => ({ content: "CSRF" }) });
Object.assign(globalThis, {
	fetch: async (path: string, init: { body: string; headers: Record<string, string> }) => {
		const body = JSON.parse(init.body) as Record<string, unknown>;
		sent.push({ path, body, csrf: init.headers["x-sb-csrf"]! });
		if (body.op === "read") return answer(200, memory);
		if (body.op === "reject") return answer(200, (memory.proposals = memory.proposals.filter((p) => p.id !== body.proposal)) && memory);
		if (lag === "rev" || body.rev !== memory.rev) return answer(409, { error: "rev", reason: "The memory changed since you read it", ...memory });
		if (body.op === "add") memory.entries.push(entry(`${body.kind === "standing" ? "S" : "D"}${memory.entries.length + 1}`, String(body.kind), String(body.text).trim()));
		if (body.op === "delete") memory.entries = memory.entries.filter((e) => e.id !== body.id);
		if (body.op === "edit") memory.entries = memory.entries.map((e) => (e.id === body.id ? { ...e, text: String(body.text) } : e));
		if (body.op === "resolve") memory.entries = memory.entries.map((e) => (e.id === body.id ? { ...e, state: "resolved", outcome: String(body.outcome ?? "") } : e));
		if (body.op === "reopen") memory.entries = memory.entries.map((e) => (e.id === body.id ? { ...e, state: "open", settled: undefined, outcome: undefined } : e));
		if (body.op === "confirm") {
			const p = memory.proposals.find((x) => x.id === body.proposal)!;
			memory.proposals = memory.proposals.filter((x) => x !== p);
			memory.entries = p.op === "retire" ? memory.entries.filter((e) => e.id !== p.target) : [...memory.entries, entry(`${p.kind === "standing" ? "S" : "D"}${memory.entries.length + 1}`, p.kind, p.text, { via: "proposal" })];
		}
		memory.rev++;
		return answer(200, { ...memory, ...(body.op === "reopen" ? { id: body.id, delivery } : {}) });
	},
});
afterEach(() => void (sent = []));
const reset = () => ((sent = []), (lag = undefined), (memory = { rev: 3, entries: [entry("S1", "standing", "部署發版都授權"), entry("D1", "decision", "ws01 先上 beta.67"), entry("D2", "decision", "正式區等週一", { via: "proposal" }), entry("W1", "wait", "api-fix asks: deploy?", { by: "run", via: "run", for: "boss", state: "open" })], proposals: [] }));
const summary = (over: Partial<MemorySummary> = {}): MemorySummary => ({ rev: 3, standing: 1, decisions: 2, waits: 1, bossWaits: [], proposals: [], ...over });
const settle = () => new Promise((done) => setTimeout(done, 5));
const open = async (box: El) => {
	const details = box.find((el) => el.tag === "details")[0]!;
	(details as unknown as { open: boolean }).open = true;
	details.dispatchEvent({ type: "toggle" });
	await settle();
	return details;
};
const draw = (box: El, s?: MemorySummary) => fillMemory(box as unknown as HTMLElement, "wA", s);
const texts = (box: El, cls: string) => box.find((el) => el.attrs.get("class") === cls).map((e) => e.textContent);
const click = (box: El, label: string) => (box.find((el) => el.tag === "button" && el.textContent === label)[0] as unknown as { onclick(): void }).onclick();

test("the closed panel is one line of counts from the snapshot's summary, nothing is read yet, and a tower without memory hides it", () => {
	reset();
	const box = new El("div");
	draw(box, summary());
	assert.equal(box.hidden, false);
	assert.equal(box.find((el) => el.attrs.get("class") === "tmem-counts")[0]!.textContent, m.memory_counts({ standing: 1, decisions: 2, waits: 1 }));
	assert.equal(sent.length, 0);
	draw(box, undefined);
	assert.equal(box.hidden, true);
});

test("opening reads the memory: standing in the order kept, decisions newest first, waits; the caps beside the lists; each text only text; an entry confirmed from a proposal says so", async () => {
	reset();
	memory.entries.push(entry("S2", "standing", "<img src=x onerror=alert(1)>"));
	const box = new El("div");
	draw(box, summary());
	await open(box);
	assert.deepEqual(sent.map((s) => [s.path, s.body, s.csrf]), [["api/tower/wA/memory", { op: "read" }, "CSRF"]]);
	assert.deepEqual(texts(box, "tmem-text"), ["部署發版都授權", "<img src=x onerror=alert(1)>", "正式區等週一", "ws01 先上 beta.67", "api-fix asks: deploy?"]);
	assert.equal(box.find((el) => el.tag === "img").length, 0, "no markup from a text");
	assert.deepEqual(box.find((el) => el.tag === "h4").map((h) => h.textContent), [`${m.memory_standing()}2/12`, `${m.memory_decisions()}2/24`, m.memory_waits()]);
	const meta = box.find((el) => el.tag === "small" && el.kids.length === 1 && /·|your|你|proposed/.test(el.textContent)).map((e) => e.textContent);
	assert.ok(meta.includes(m.memory_by_proposal()), "an entry the boss confirmed from a proposal is marked");
});

test("a change names the rev the panel read and the panel shows what the server answered", async () => {
	reset();
	const box = new El("div");
	draw(box, summary());
	await open(box);
	const input = box.find((el) => el.tag === "input")[0] as unknown as { value: string };
	input.value = "  新的常駐指示  ";
	click(box, m.memory_add());
	await settle();
	assert.deepEqual(sent.at(-1)!.body, { op: "add", kind: "standing", text: "  新的常駐指示  ", rev: 3 });
	assert.ok(texts(box, "tmem-text").includes("新的常駐指示"));
	click(box, m.memory_delete());
	await settle();
	assert.deepEqual([sent.at(-1)!.body.op, sent.at(-1)!.body.id, sent.at(-1)!.body.rev], ["delete", "S1", 4]);
	click(box, m.memory_resolve());
	await settle();
	assert.equal(sent.at(-1)!.body.op, "resolve");
	assert.ok(box.find((el) => el.attrs.get("class") === "tmem-ended").length >= 1, "a resolved wait is struck through");
});

test("an edit swaps the row for an input and saves it with the rev; Cancel puts the row back with nothing sent", async () => {
	reset();
	const box = new El("div");
	draw(box, summary());
	await open(box);
	click(box, m.memory_edit());
	const input = box.find((el) => el.tag === "input" && (el as unknown as { value: string }).value === "部署發版都授權")[0] as unknown as { value: string };
	assert.ok(input, "the row is an input holding the text");
	click(box, m.memory_cancel());
	assert.equal(sent.filter((s) => s.body.op === "edit").length, 0);
	click(box, m.memory_edit());
	const again = box.find((el) => el.tag === "input" && (el as unknown as { value: string }).value === "部署發版都授權")[0] as unknown as { value: string };
	again.value = "部署發版都授權（週一除外）";
	click(box, m.memory_save());
	await settle();
	assert.deepEqual(sent.at(-1)!.body, { op: "edit", id: "S1", text: "部署發版都授權（週一除外）", rev: 3 });
});

test("a memory that moved on is shown again with the page's sentence, and the next change uses the new rev", async () => {
	reset();
	const box = new El("div");
	draw(box, summary());
	await open(box);
	memory.rev = 9;
	memory.entries.push(entry("S2", "standing", "someone else added this"));
	const input = box.find((el) => el.tag === "input")[0] as unknown as { value: string };
	input.value = "mine";
	click(box, m.memory_add());
	await settle();
	assert.equal(box.find((el) => el.tag === "small" && el.attrs.get("class") === "tnote-fail")[0]!.textContent, m.memory_failed({ reason: m.memory_rev() }));
	assert.ok(texts(box, "tmem-text").includes("someone else added this"));
	click(box, m.memory_delete());
	await settle();
	assert.equal(sent.at(-1)!.body.rev, 9);
});

test("while it is open the panel reads again only when the snapshot's rev moved", async () => {
	reset();
	const box = new El("div");
	draw(box, summary());
	await open(box);
	draw(box, summary());
	await settle();
	assert.equal(sent.length, 1);
	memory.rev = 4;
	memory.entries.push(entry("D3", "decision", "from the terminal"));
	draw(box, summary({ rev: 4, decisions: 3 }));
	await settle();
	assert.equal(sent.length, 2);
	assert.ok(texts(box, "tmem-text").includes("from the terminal"));
});

const adds: Proposal = { id: "P1", op: "add", kind: "standing", text: "never force push", cites: "Never force push, please. Thanks.", at: "2026-10-28T10:00:00Z" };
const retires: Proposal = { id: "P2", op: "retire", kind: "decision", text: "ws01 先上 beta.67", target: "D1", at: "2026-10-28T10:00:00Z" };
const card = (over: Partial<MemorySummary> = {}): TowerService => ({ state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], memory: summary({ proposals: [adds, retires], ...over }) });
test("a run's proposal is a row on the tower card with Confirm and Reject, in the page's language; Confirm posts the rev the snapshot carries, Reject only the proposal's id", async () => {
	reset();
	memory.proposals = [adds, retires];
	const service = card();
	assert.deepEqual(noticeRows(service).map((r) => [r.id, r.text, r.actions]), [
		["proposal-P1", m.memory_proposal_add_standing({ text: "never force push" }), ["confirm", "reject"]],
		["proposal-P2", m.memory_proposal_retire({ id: "D1", text: "ws01 先上 beta.67" }), ["confirm", "reject"]],
	]);
	assert.equal(noticeRows(service, { locale: "zh-TW" })[0]!.text, "塔台提議一則常駐指示：never force push");
	assert.equal(noticeRows(service, { locale: "zh-TW" })[1]!.text, "塔台提議撤掉 D1：ws01 先上 beta.67");
	const box = new El("div");
	fillNotices(box as unknown as HTMLElement, "wA", service, "sb-tower-wa");
	click(box, m.memory_confirm());
	await settle();
	assert.deepEqual(sent.map((x) => [x.path, x.body]), [["api/tower/wA/memory", { op: "confirm", proposal: "P1", rev: 3 }]]);
	assert.deepEqual(memory.entries.at(-1)!.text, "never force push", "it took effect through the memory route");
	click(box, m.memory_reject());
	await settle();
	assert.deepEqual(sent.at(-1)!.body, { op: "reject", proposal: "P1" });
});

test("a memory file the server cannot read is a row on the card with no button", () => {
	const service: TowerService = { state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], memory: summary({ problem: "memory.json cannot be read (EACCES)" }) };
	assert.deepEqual(noticeRows(service).map((r) => [r.text, r.actions]), [["memory.json cannot be read (EACCES)", []]]);
});

test("the open panel lists the proposals first, each with what it cites, Confirm and Reject; Confirm names the rev the panel read, Reject does not, and the panel is drawn again from the answer", async () => {
	reset();
	memory.proposals = [adds, retires];
	const box = new El("div");
	draw(box, summary({ proposals: [adds, retires] }));
	await open(box);
	assert.deepEqual(box.find((el) => el.tag === "h4").map((h) => h.textContent)[0], m.memory_pending());
	assert.ok(texts(box, "tmem-text").slice(0, 2).join("|").includes("never force push"));
	assert.ok(texts(box, "tmem-note").concat(box.find((el) => el.tag === "small").map((e) => e.textContent)).some((t) => t.includes(m.memory_cites({ text: "Never force push, please. Thanks." }))));
	click(box, m.memory_confirm());
	await settle();
	assert.deepEqual(sent.at(-1)!.body, { op: "confirm", proposal: "P1", rev: 3 });
	assert.ok(texts(box, "tmem-text").includes("never force push"));
	assert.equal(box.find((el) => el.tag === "button" && el.textContent === m.memory_confirm()).length, 1, "only P2 is left");
	click(box, m.memory_reject());
	await settle();
	assert.deepEqual(sent.at(-1)!.body, { op: "reject", proposal: "P2" });
	assert.equal(box.find((el) => el.tag === "button" && el.textContent === m.memory_confirm()).length, 0);
	assert.equal(box.find((el) => el.tag === "h4" && el.textContent === m.memory_pending()).length, 0, "no pending section without proposals");
});

test("a wait for the boss is a notice on the tower card, drawn as the wait card; waits for agents are not (tower-wait.test.ts has the rest)", async () => {
	const service: TowerService = { state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], memory: summary({ bossWaits: [{ id: "W1", text: "api-fix asks: deploy ws01?", at: "t" }] }) };
	assert.deepEqual(noticeRows(service).map((r) => [r.id, r.text, r.actions]), [["wait-W1", m.tower_waits_for_you({ text: "api-fix asks: deploy ws01?" }), ["answer", "dismiss"]]]);
	assert.equal(noticeRows({ ...service, memory: summary() }).length, 0);
	assert.equal(noticeRows({ ...service, memory: undefined }).length, 0);
	const box = new El("div");
	fillNotices(box as unknown as HTMLElement, "wA", service, "sb-tower-wa");
	await new Promise((done) => setTimeout(done, 50)); // the wait panel loads with the first wait row
	assert.equal(box.find((el) => el.tag === "a").length, 0, "a row has no link to the comms: the dock's dialog has it in its footer");
	assert.ok(box.find((el) => el.classes.has("wait-card")).length === 1, "the row is the wait card, folded");
	assert.equal(noticeRows(service, { locale: "zh-TW" })[0]!.text, "等你決定：api-fix asks: deploy ws01?");
});

test("the model: groups, the chip, the words for where an entry came from, and the reasons for a refusal in both languages", () => {
	const groups = memoryGroups([entry("S1", "standing", "a") as never, entry("D1", "decision", "b") as never, entry("D2", "decision", "c") as never, entry("W1", "wait", "d", { state: "resolved" }) as never, entry("W2", "wait", "e", { state: "open" }) as never]);
	assert.deepEqual([groups.standing.length, groups.decisions.map((e) => e.id), groups.waits.map((e) => e.id)], [1, ["D2", "D1"], ["W2", "W1"]]);
	assert.equal(memoryChip(summary(), { locale: "zh-TW" }), "1 常駐指示・2 決定・1 等待");
	assert.equal(memoryChip(summary({ proposals: [adds] }), { locale: "zh-TW" }), "1 常駐指示・2 決定・1 等待・1 則待你確認");
	assert.equal(memoryMeta(entry("S1", "standing", "a") as never), "your words");
	assert.equal(memoryMeta(entry("D1", "decision", "a", { via: "proposal" }) as never, { locale: "zh-TW" }), "塔台提議，你確認");
	assert.match(memoryMeta(entry("W1", "wait", "a", { for: "agent", on: "docs-main", state: "answered" }) as never), /the tower's note · waits for docs-main · answered\? a message came from docs-main/);
	assert.equal(memoryMeta(entry("W3", "wait", "a", { for: "boss", state: "answered" }) as never), "the tower's note · waits for you · you answered it; the tower has not resolved it yet", "a wait the boss answered says whose move it is");
	assert.match(memoryMeta(entry("W3", "wait", "a", { for: "boss", state: "answered" }) as never, { locale: "zh-TW" }), /你已回覆，塔台還沒結案/);
	assert.equal(memoryWhy({ status: 409, body: { error: "rev", reason: "x" } }), m.memory_rev());
	assert.equal(memoryWhy({ status: 409, body: { error: "refused", reason: "12 standing instructions are kept already" } }), "12 standing instructions are kept already");
});

test("R-F001: a card its raiser settled stands in the panel's waits with his whole words, where, when and who wrote them down, and one button opens it again", async () => {
	const quote = "可以，照這樣出，但是標題要換成第二版，還有背景不要用藍色。".repeat(9), at = new Date().toISOString();
	const settled = { name: "app12-print", quote, where: "a form", at }, time = new Date(at).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
	const row = (box: El) => box.find((el) => el.tag === "li" && el.textContent.includes("Look at the preview"))[0]!, buttons = (li: El) => li.find((el) => el.tag === "button").map((b) => b.textContent);
	reset();
	memory.entries.push(entry("W2", "wait", "Look at the preview", { by: "run", via: "run", for: "boss", state: "resolved", outcome: "cut", settled }), entry("W3", "wait", "Another one", { by: "run", via: "run", for: "boss", state: "resolved", outcome: "done" }));
	const box = new El("div");
	draw(box, summary());
	await open(box);
	assert.equal(row(box).find((el) => el.tag === "small")[0]!.textContent, `you answered elsewhere: “${quote}” (a form, ${time}, noted by app12-print)`, "the whole quote, and not the cut outcome");
	assert.equal(memoryMeta(memory.entries.find((e) => e.id === "W2") as never, { locale: "zh-TW" }), `你在別處回答過：「${quote}」（a form，${time}，app12-print 記下）`);
	assert.equal(box.find((el) => el.tag === "button" && el.textContent === "Ask me again").length, 1, "only on the settled card");
	assert.ok(buttons(row(box)).includes("Ask me again"));
	click(box, "Ask me again");
	await settle();
	assert.deepEqual([sent.at(-1)!.path, sent.at(-1)!.body.op, sent.at(-1)!.body.id], ["api/tower/wA/memory", "reopen", "W2"]);
	assert.ok(!buttons(row(box)).includes("Ask me again"));
	assert.ok(buttons(row(box)).includes(m.memory_resolve()), "it is an open wait again");
	assert.deepEqual(texts(box, "tnote-fail"), [""]);
	assert.equal((m as unknown as Record<string, (i: object, o: object) => string>).memory_reopen!({}, { locale: "zh-TW" }), "再問我");
	// Its raiser is gone: the panel says who has to be told.
	reset();
	delivery = "gone";
	memory.entries.push(entry("W2", "wait", "Look at the preview", { by: "run", via: "run", for: "boss", state: "resolved", outcome: "cut", settled }));
	const again = new El("div");
	draw(again, summary());
	await open(again);
	click(again, "Ask me again");
	await settle();
	delivery = "delivered";
	assert.deepEqual(texts(again, "tnote-fail"), ["The card is open again, but app12-print was not reached: tell it that nothing was answered."]);
});

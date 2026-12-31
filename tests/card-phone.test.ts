import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";
import { refusalText, SCREEN_KINDS } from "../gui/termwords.ts";
import { fingerprint } from "../src/commandmail.ts";
import { PART } from "../src/commandseat.ts";
import { createControl, type ControlDeps, type Reply } from "../src/control.ts";
import { createHereMark } from "../src/heremark.ts";
import { createFaces, FACE_KINDS, SETTLE_MS } from "../src/lan/faces.ts";
import type { Found } from "../src/net.ts";
import { commandRecord } from "../src/seat.ts";
import { cardText } from "../src/server/autocli.ts";
import { cardLines, nightList } from "../src/server/nightlist.ts";
import { gateRun } from "../src/server/rungate.ts";
import { AFTER } from "../src/server/socket.ts";
import { fakeClock } from "./fake-clock.ts";
import { hereWorld } from "./here.ts";
import { answered, busy, card, plan, roundWorlds } from "./round-world.ts";

// The boss's paired phone works the sheet of open questions, and a need card he answered somewhere else ends with his words (docs/specs/2026-12-25-auto-alert.md, On the page and the phone; Answered somewhere else).

// ---------- the keys of a paired device ----------
const ORIGIN = "https://weis-mbp.local:8445", CSRF = "c".repeat(32), FILE = "/s/2026_sess-1.jsonl", PANE = "wA:p1", STREAM = "stream-1", TAKE = "0000000000000001";
const found: Found = { key: "sess-1", base: "wA", name: "billing", role: "main", file: FILE, pane: PANE, live: true };
/** The session routes over a fake Herdr that records every write: `post` is his paired device, `operate` a teammate's operate session. */
function routes(over: Partial<ControlDeps> = {}, status = "blocked") {
	const faces = createFaces(fakeClock(5_000_000).now), calls: [string, Record<string, unknown>][] = [];
	const call = async (method: string, params: Record<string, unknown>) => (calls.push([method, params]), method === "pane.get" ? { pane: { pane_id: PANE, agent: "pi", agent_status: status, agent_session: { value: FILE } } } : {});
	const answers: NonNullable<ControlDeps["answers"]> = {
		has: () => false, replay: () => undefined, ended: () => undefined, send: async () => ({ status: 200, body: { outcome: "accepted" } }), commands: async () => undefined, target: async () => undefined,
		probe: async () => ({ editor: "empty", keys: [], holds: {}, raw: true }), pull: async () => ({ pending: true, ticket: "t1", key: "alt+up" }),
	};
	const handle = createControl({ lookup: (k) => (k === "sess-1" ? found : undefined), call, csrf: CSRF, canonical: (f) => f, secret: async () => false, mirrors: { fresh: () => true, toggle: async () => ({ status: 200, body: {} }) } as never, answers, overlay: faces, ...over });
	const post = (action: string, body: unknown): Promise<Reply> => {
		const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: "POST", headers: { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json", "x-sb-csrf": CSRF } }) as unknown as IncomingMessage;
		return handle(req, ORIGIN, ["sessions", "sess-1", action], true);
	};
	const operate = (action: string, body: Record<string, unknown>) => handle.run(["sessions", "sess-1", action], body, { remote: true, secure: true, operate: true, foreground: async () => true });
	return { faces, post, operate, written: () => calls.filter(([m]) => m !== "pane.get").map(([m, p]) => [m, p.keys ?? p.text]) };
}
const said = (r: Reply) => r.body as { error?: string; reason?: string; screen?: string };

test("the sheet of open questions takes every key of his paired device: numbers, arrows, Enter, words and a paste", async () => {
	const w = routes();
	w.faces.open(PANE, "sheet");
	for (const body of [{ key: "1" }, { key: "down" }, { key: "tab" }, { key: "enter" }, { text: "只放測試區" }, { paste: "第一行\n第二行" }]) assert.deepEqual((await w.post("keys", { stream: STREAM, ...body })).body, { accepted: true }, JSON.stringify(body));
	assert.deepEqual(w.written(), [["pane.send_input", ["1"]], ["pane.send_input", ["down"]], ["pane.send_input", ["tab"]], ["pane.send_input", ["enter"]], ["pane.send_text", "只放測試區"], ["pane.send_text", "\x1b[200~第一行\n第二行\x1b[201~"]]);
});

test("a message or a take-back does not go into the sheet, and the refusal says to use the keys of the terminal view", async () => {
	const w = routes({}, "idle");
	w.faces.open(PANE, "sheet");
	for (const [action, body] of [["input", { text: "1", as: "send" }], ["dequeue", { take: TAKE }]] as const) {
		const r = await w.post(action, body);
		assert.deepEqual([r.status, said(r).error, said(r).screen], [409, "lan_overlay_open", "sheet"], action);
		assert.match(said(r).reason!, /keys of the terminal view/);
	}
	assert.deepEqual(w.written(), []);
});

test("a teammate's operate session gets no key into the sheet but Escape, as before, and is not told what is open", async () => {
	const w = routes();
	w.faces.open(PANE, "sheet");
	for (const body of [{ key: "1" }, { key: "enter" }, { key: "down" }, { text: "y" }]) {
		const r = await w.operate("keys", { ...body, stream: STREAM });
		assert.deepEqual([r.status, said(r).error, said(r).screen], [409, "lan_overlay_open", undefined], JSON.stringify(body));
		assert.doesNotMatch(said(r).reason!, /question|card/);
	}
	assert.deepEqual(w.written(), []);
	assert.equal((await w.operate("keys", { keys: ["esc"] })).status, 200);
});

test("every other marked screen takes only Escape from his paired device, and the refusal names what is open and where it is answered", async () => {
	const screens = [["lan", /\/boss gui lan.*at the computer/], ["wait", /wait card.*on the page, or at the computer when it asks for a secret/], ["ask", /^sb asks.*at the computer/], [undefined, /^A screen is open.*at the computer/], ["from a later version", /^A screen is open.*at the computer/]] as const;
	for (const [kind, words] of screens) {
		const w = routes();
		w.faces.open(PANE, kind);
		for (const body of [{ key: "1" }, { key: "enter" }, { key: "down" }, { text: "y" }, { paste: "y" }]) {
			const r = await w.post("keys", { stream: STREAM, ...body });
			assert.deepEqual([r.status, said(r).error, said(r).screen], [409, "lan_overlay_open", kind === "from a later version" ? undefined : kind], `${kind} ${JSON.stringify(body)}`);
			assert.match(said(r).reason!, words);
		}
		assert.deepEqual(w.written(), []);
		assert.equal((await w.post("keys", { keys: ["esc"] })).status, 200);
	}
});

test("a wait card's dialog in the same pane keeps the sheet's keys out, whichever opened first", async () => {
	for (const order of [["sheet", "wait"], ["wait", "sheet"]]) {
		const w = routes();
		for (const kind of order) w.faces.open(PANE, kind);
		assert.equal(said(await w.post("keys", { stream: STREAM, key: "1" })).screen, "wait");
	}
});

test("the sheet's mark lifts no other guard: a secret and a link request still leave Escape only", async () => {
	for (const [over, code] of [[{ secret: async () => true }, "blocked"], [{ linkRequest: async () => true }, "local_only"]] as [Partial<ControlDeps>, string][]) {
		const w = routes(over);
		w.faces.open(PANE, "sheet");
		assert.equal(said(await w.post("keys", { stream: STREAM, key: "enter" })).error, code);
		assert.deepEqual(w.written(), []);
	}
});

test("the page says each refusal in its own words, in both languages, and knows every kind a mark can have", () => {
	assert.deepEqual([...SCREEN_KINDS].sort(), [...FACE_KINDS].sort());
	const words = (screen: string | undefined, locale: string) => refusalText({ ok: false, status: 409, body: { error: "lan_overlay_open", reason: "the server's words", ...(screen ? { screen } : {}) } }, locale);
	for (const locale of ["en", "zh-TW"]) {
		assert.equal(new Set([undefined, ...FACE_KINDS].map((k) => words(k, locale))).size, FACE_KINDS.length + 1, "each its own");
		assert.equal(words("unheard of", locale), words(undefined, locale));
		for (const k of [undefined, "wait", "sheet", "ask"]) assert.doesNotMatch(words(k, locale), /gui lan/, "only that screen is called so");
	}
	assert.match(words("wait", "zh-TW"), /等待卡.*網頁上回答.*機密.*電腦前/);
});

// ---------- the mark ----------
test("a mark carries its screen's kind: the call's, else its owner's, else a question of sb's own; one opened anew keeps it", async () => {
	const h = hereWorld();
	await h.here(async () => assert.deepEqual(h.faces.mark(PANE), { kind: "sheet" }), "sheet");
	await h.here(async () => assert.deepEqual(h.faces.mark(PANE), { kind: "ask" }));
	await createHereMark({ ask: h.ask, pane: PANE, every: () => () => {}, kind: "wait" })(async () => assert.deepEqual(h.faces.mark(PANE), { kind: "wait" }));
	let release!: () => void;
	const long = h.here(() => new Promise<void>((r) => (release = r)), "sheet");
	await new Promise((r) => setImmediate(r));
	h.faces.close(h.opened.at(-1)!);
	await h.tick();
	assert.deepEqual(h.faces.mark(PANE), { kind: "sheet" });
	release();
	await long;
});

test("the mark tells whether a paired device typed since it opened, and says yes when it cannot know", async () => {
	const h = hereWorld();
	await h.here(async (held) => {
		assert.equal(await held!.typed(), false);
		h.faces.wrote("wA:p2");
		assert.equal(await held!.typed(), false, "another pane");
		h.faces.wrote(PANE);
		assert.equal(await held!.typed(), true);
	}, "sheet");
	await h.tick(SETTLE_MS + 1);
	await h.here(async (held) => {
		assert.equal(await held!.typed(), false);
		h.faces.close(h.opened.at(-1)!);
		assert.equal(await held!.typed(), true, "the server lost it");
		await h.tick();
		assert.equal(await held!.typed(), true, "and the new one does not know what came before it");
	}, "sheet");
});
test("a mark whose question fails says that a paired device typed; only a server too old to know lets the answer be no", async () => {
	for (const [error, typed] of [["timeout", true], ["bad_request", false]] as const) {
		const h = hereWorld("wA:p1", { reply: (r) => (r.typed === true ? { ok: false, error } : undefined) });
		await h.here(async (held) => assert.equal(await held!.typed(), typed, error), "sheet");
	}
});

// ---------- his words end a need card ----------
const { world, root } = roundWorlds();
type World = ReturnType<typeof world>;
type Server = ReturnType<World["server"]>;
const WORDS = { quote: "先放測試區，明天再說", where: "手機上跟 infra 說的" };
/** Two mains with a card each in an open round: Q1 of m1, Q2 of m2. */
async function asked() {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	for (const [session, q] of [["m1", "一？"], ["m2", "二？"]]) assert.equal((await s.ask("auto-report", { session, report: plan({ needs: [card({ q })] }) })).ok, true);
	return { w, s, get: (n: number) => s.asks.store.list().find((r) => r.n === n)! };
}
interface Settled { ok: boolean; error?: string; answered?: boolean; foreign?: boolean; say?: string; name?: string }
/** m1 ends Q1 with his words, but for what `over` changes; the askers are told after it, as the socket does. */
async function settle(s: Server, over: Record<string, unknown> = {}): Promise<Settled> {
	const r = await s.ask("auto-settle", { session: "m1", q: "Q1", ...WORDS, ...over });
	r[AFTER]?.();
	await s.round.settled();
	return r as unknown as Settled;
}
const told = (w: World, to: string) => w.to(to).filter((x) => x.text.startsWith("The boss answered"));

test("the main that asked a card ends it with his words: they stand as his answer, whole, and the card is off every list", async () => {
	const { w, s, get } = await asked(), r = await settle(s), kept = get(1);
	assert.equal(r.ok, true, String(r.error));
	assert.deepEqual([kept.state, kept.answer!.by, kept.answer!.replies, kept.answer!.said], ["answered", "owner", [{ text: WORDS.quote }], { ...WORDS, session: "m1", name: "m1-name" }]);
	assert.match(r.say!, /^Q1 「一？」 → his own words 「先放測試區，明天再說」 Not on the card: 手機上跟 infra 說的, written down by m1-name\. Holds until auto mode ends/);
	assert.deepEqual((s.round.need.read().body as { cards: { id: string }[] }).cards.map((c) => c.id), [get(2).id], "his page and his phone");
	assert.deepEqual(((await s.ask("auto-round")).cards as { n: number; state: string }[]).filter((c) => c.state === "open").map((c) => c.n), [2], "the sheet");
	await s.pass(60_000);
	assert.equal(told(w, "m1").length, 0, "it wrote them down itself");
	assert.match(cardText(kept), /ANSWERED SOMEWHERE ELSE, not on the card: m1-name wrote down at 00:40 that he said 「先放測試區，明天再說」 \(手機上跟 infra 說的\)/);
	assert.doesNotMatch(cardText(kept), /ANSWERED BY THE BOSS/);
});

test("words that are an option and nothing else choose it; any others stand as they are and nothing is guessed", async () => {
	const { s, get } = await asked();
	assert.equal((await settle(s, { quote: "等早上" })).ok, true);
	assert.deepEqual([get(1).answer!.replies, get(1).answer!.said!.quote], [[{ choices: [1] }], "等早上"]);
	const others = ["測試通過就放吧", "1", "好"];
	assert.equal((await s.ask("auto-report", { session: "m1", report: plan({ needs: others.map((_, i) => card({ q: `另外${i}？` })) }) })).ok, true);
	for (const [i, quote] of others.entries()) {
		assert.equal((await settle(s, { q: `Q${i + 3}`, quote })).ok, true);
		assert.deepEqual(get(i + 3).answer!.replies, [{ text: quote }]);
	}
});

test("the session its asker rotated into settles a card; another main does not, and a card that is not there is named", async () => {
	const { w, s, get } = await asked(), other = await settle(s, { session: "m2" });
	assert.deepEqual([other.ok, other.foreign, get(1).state], [false, true, "open"]);
	assert.match(other.error!, /Q1 is m1-name's/);
	assert.match((await settle(s, { q: "Q9" })).error!, /no card Q9/);
	w.at.units.push(busy("m3"));
	w.at.rotated.set("m1", "m3");
	await s.read();
	assert.equal((await settle(s, { session: "m3" })).ok, true);
	assert.deepEqual([get(1).state, get(1).answer!.said!.name], ["answered", "m3-name"]);
});

test("a teammate's turn, a subagent, a member, a main of a teammate's device, a run token and an unattended computer settle nothing", async () => {
	const { w, s, get } = await asked();
	for (const over of [{ remote: true }, { subagent: true }]) assert.match((await settle(s, over)).error!, /no teammate's turn and no subagent/);
	w.at.units.push({ key: "kid", role: "member" });
	assert.match((await settle(s, { session: "kid" })).error!, /only a main/);
	w.at.foreign = async () => (id) => id === "m1";
	assert.match((await settle(s)).error!, /teammate's device/);
	assert.equal(get(1).state, "open");
	assert.match((await settle(world([busy("m1")], { unattended: true }).server())).error!, /unattended/);
	for (const kind of ["local", "ally", "head"] as const) assert.equal(gateRun({ cmd: "auto-settle" }, { id: "r", workspace: "wA", kind }).ok, false, kind);
});

test("a card he answered first is reported with that answer, which stays; a settled one takes no second answer, his phone's included", async () => {
	const { s, get } = await asked();
	answered(s, get(1), { choices: [1] });
	const late = await settle(s);
	assert.deepEqual([late.ok, late.answered], [false, true]);
	assert.match(late.error!, /「等早上」/);
	assert.deepEqual([get(1).answer!.by, get(1).answer!.said], ["terminal", undefined]);
	const own = { session: "m2", q: "Q2" };
	assert.equal((await settle(s, own)).ok, true);
	assert.equal((await settle(s, { ...own, quote: "別的話" })).answered, true);
	const press = s.asks.store.answer(get(2).id, { answerId: "answer-000000000009", digest: get(2).digest, replies: [{ choices: [0] }], by: "phone" });
	assert.deepEqual([press.status, press.body.by, get(2).answer!.said!.quote], [409, "owner", WORDS.quote]);
	assert.match(String(press.body.reason), /somewhere else/);
});

test("words that are missing, too long or look like a secret, and a card that was taken back, settle nothing", async () => {
	const { s, get } = await asked();
	for (const [over, why] of [[{ quote: " " }, /quote is missing/], [{ where: undefined }, /where is missing/], [{ quote: "好".repeat(301) }, /too long/], [{ where: "x".repeat(81) }, /too long/], [{ quote: `ghp_${"a1B2".repeat(10)}` }, /secret/]] as const) {
		assert.match((await settle(s, over)).error!, why);
		assert.equal(get(1).state, "open");
	}
	assert.equal((await s.ask("auto-withdraw", { session: "m1", q: "Q1" })).ok, true);
	assert.match((await settle(s)).error!, /closed \(withdrawn\)/);
});

test("a card asked after he left is not settled while he is away; one from before is", async () => {
	const { w, s, get } = await asked();
	w.at.now += 60_000;
	s.auto.switchOn({ via: "pi", name: "boss" });
	w.at.now += 60_000;
	assert.equal((await s.ask("auto-ask", { session: "m1", need: card({ q: "三？" }) })).ok, true);
	assert.match((await settle(s, { q: "Q3" })).error!, /asked after he had left/);
	assert.equal(get(3).state, "open");
	assert.equal((await settle(s)).ok, true);
});

test("the command center ends another main's card with words he typed there this turn, and the server tells that main; without them it does not", async () => {
	const { w, s, get } = await asked(), seat = commandRecord(root()), lock = seat.lock("m2");
	assert.ok(lock.ok);
	try {
		seat.write({ at: 1, holder: "m2", turn: fingerprint(WORDS.quote) });
		assert.match((await settle(s, { session: "m2", command: true, quote: "全部同意" })).error!, /typed in its current turn/);
		assert.match((await settle(s, { session: "m1", q: "Q2", command: true })).error!, /Only the command center/, "a main that does not hold the seat");
		assert.deepEqual([get(1).state, get(2).state], ["open", "open"]);
		const r = await settle(s, { session: "m2", command: true });
		assert.deepEqual([r.ok, r.name], [true, "m1-name"], String(r.error));
		assert.deepEqual(get(1).answer!.said, { quote: WORDS.quote, where: "command center pane", session: "m2", name: "command center", command: true });
		const [message, ...more] = told(w, "m1");
		assert.equal(more.length, 0);
		assert.match(message!.text, /^The boss answered at 00:40 \(his words typed to the command center, not on the card, word for word\):\nQ1 「一？」 → his own words 「先放測試區，明天再說」/);
		seat.write({ at: 1, holder: "m2", turn: `${fingerprint("好")}${PART}` });
		assert.equal((await settle(s, { session: "m2", q: "Q2", quote: "可以", command: true })).ok, true, "its own card needs no witness");
		assert.equal(get(2).answer!.said!.command, undefined);
	} finally { lock.release(); }
});

test("on his return he reads what was ended with words said to be his, apart from the wait cards, which he takes back another way", async () => {
	const { s, get } = await asked();
	await settle(s);
	const at = get(1).since, wait = { workspace: "wA", id: "W4", at: new Date(at).toISOString(), by: "ops", card: "Pick?", quote: "Blue", where: "chat" };
	const list = nightList([get(1), get(2)] as Parameters<typeof nightList>[0], undefined, at - 1000, at + 60_000, undefined, undefined, [wait])!, lines = cardLines(list);
	assert.deepEqual(list.settled!.map((r) => [r.id, r.by, r.quote, r.where]).sort(), [["Q1", "m1-name", WORDS.quote, WORDS.where], ["W4", "ops", "Blue", "chat"]]);
	const of = (id: string) => lines[lines.findIndex((l) => l.startsWith(`- ${id} at`)) - 1]!;
	assert.match(of("Q1"), /^Questions ended with words their asker says are yours \(1\); if you did not say them, tell that main/);
	assert.match(of("W4"), /^Wait cards ended with words .* \(1\);.*\/boss memory reopen/);
});

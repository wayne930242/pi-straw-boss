import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AskRowV1 } from "../src/asktypes.ts";
import { createOwnCards } from "../src/owncards.ts";
import { recordPath } from "../src/roles.ts";
import type { Kit } from "../src/state.ts";

// The one place that knows a session's open wait cards (src/owncards.ts), on its own: the todo whose wait changes, and a server that says nothing. tests/answered-cards.test.ts drives the rest through a session.

type Handler = (e: Record<string, unknown>) => Promise<{ content?: { text?: string }[] } | undefined>;
function rig(t: { after(fn: () => void): void }, server: () => Promise<Record<string, unknown>>, rows: Partial<AskRowV1>[] | undefined, over: { attended?: boolean } = {}) {
	const guiDir = mkdtempSync(join(tmpdir(), "psb-owncards-")), handlers = new Map<string, Handler[]>(), sent: { content: string }[] = [];
	let now = Date.now();
	t.after(() => rmSync(guiDir, { recursive: true, force: true }));
	const kit = { pi: { on: (k: string, h: Handler) => handlers.set(k, [...(handlers.get(k) ?? []), h]), sendMessage: (m: { content: string }) => void sent.push(m) }, cfg: { now: () => now }, s: { hasUI: true, autoOn: () => false }, me: () => "main-1", role: () => "main", guiDir } as unknown as Kit;
	const cards = createOwnCards(kit, { ask: server as never, attended: () => over.attended ?? true, remote: () => false, rows: () => rows as AskRowV1[] | undefined, dialogs: { open: () => false }, refresh: async () => {}, ownWake() {} } as never);
	const result = async (input: object, isError = false) => ((await handlers.get("tool_result")![0]!({ toolName: "todo", input, content: [{ type: "text", text: "Updated" }], details: {}, isError }))?.content ?? []).map((c) => c.text).join("\n");
	const idle = () => cards.idle({ isIdle: () => true, hasPendingMessages: () => false } as never);
	const answer = async () => (await handlers.get("tool_result")![0]!({ toolName: "ask_user_question", input: {}, content: [], details: {}, isError: false }))?.content?.map((c) => c.text).join("\n");
	return { cards, result, sent, idle, answer, guiDir, advance: (ms: number) => void (now += ms) };
}
const card = (id: string) => ({ id, text: "t", at: new Date().toISOString(), state: "open", card: { type: "action", lang: "en", happened: "h", do: `Look at ${id}`, from: { id: "main-1", name: "m", role: "main" } } });
const waits = (...ids: string[]) => async () => ({ ok: true, auto: { on: false }, towers: [{ workspace: "wA", label: "Alpha", waits: ids.map(card) }] });
const row = (wait: string, id: number, session = "main-1") => ({ wait, mine: session === "main-1", item: { session, id, uid: "t_aaaaaaaaaa" } });

test("changing the waitsOn of a todo with an open card names that card and how to end it; another change, another todo, or a card that ended says nothing", async (t) => {
	const { result } = rig(t, waits("W7", "W8"), [row("W7", 3), row("W8", 4, "main-2")]);
	const line = await result({ action: "update", id: 3, waitsOn: "his go, given 12:10" });
	assert.match(line, /^Updated\n.*W7 «Look at W7».*It is the card of the todo you just changed\. .*boss_wait_ask \{ids, quote: his own words, where: /s);
	assert.ok(!line.includes("W8"));
	assert.match(await result({ action: "update", id: 3, metadata: { waitsOn: null } }), /W7/, "in metadata too");
	for (const input of [{ action: "update", id: 3, status: "in_progress" }, { action: "update", id: 4, waitsOn: "x" }, { action: "create", waitsOn: "x" }]) assert.equal(await result(input), "", JSON.stringify(input));
	assert.equal(await result({ action: "update", id: 3, waitsOn: "x" }, true), "");
	assert.equal(await rig(t, waits("W8"), [row("W7", 3)]).result({ action: "update", id: 3, waitsOn: "x" }), "", "the rows are up to 15 s old: the list decides");
});

test("a server that refuses, throws or never answers costs the line and nothing else", async (t) => {
	for (const server of [async () => ({ ok: false, error: "no server" }), async () => { throw new Error("gone"); }, () => new Promise<Record<string, unknown>>(() => {})]) {
		const { cards, result } = rig(t, server, [row("W7", 3)]);
		assert.equal(await result({ action: "update", id: 3, waitsOn: "x" }), "");
		if (server.length === 0 && server.toString().includes("async")) assert.deepEqual(await cards.rows(), []);
	}
});

test("R-F007: a session none of whose cards stands in the last rows does not ask the server for the list; one with a card, or whose rows are not known, does", async (t) => {
	const mine = { ...row("W7", 3), mine: true }, other = { ...row("W8", 4, "main-2"), mine: false }, question = { subject: "Which?", mine: true };
	for (const [rows, asks] of [[[], 0], [[other, question], 0], [[other, mine], 1], [undefined, 1]] as const) {
		let asked = 0;
		const r = rig(t, async () => (asked++, await waits("W7")()), rows as never);
		r.advance(4 * 60_000);
		assert.equal(await r.idle(), asks > 0, JSON.stringify(rows));
		assert.equal(asked, asks, JSON.stringify(rows));
		assert.equal((await r.answer()) !== undefined, asks > 0);
		assert.equal(asked, asks * 2);
	}
});

test("R-F007: a main that rotated has its predecessor's card, which the rows place on the tower", async (t) => {
	let asked = 0;
	const r = rig(t, async () => (asked++, await waits("W7")()), [{ ...row("W7", 3, "main-0"), mine: false }]);
	mkdirSync(join(r.guiDir, "roles"), { recursive: true });
	const file = join(r.guiDir, "sessions", "2026-12-25T00-00-00-000Z_main-0.jsonl");
	writeFileSync(recordPath(r.guiDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to: "main-1", rotated: true } }));
	r.advance(4 * 60_000);
	assert.equal(await r.idle(), true);
	assert.equal(asked, 1);
});

test("on an unattended device nothing is said and nothing is asked", async (t) => {
	let asked = 0;
	const r = rig(t, async () => (asked++, await waits("W7")()), undefined, { attended: false });
	r.advance(4 * 60_000);
	assert.deepEqual([await r.idle(), await r.answer(), asked, r.sent.length], [false, undefined, 0, 0]);
});

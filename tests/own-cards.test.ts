import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AskRowV1 } from "../src/asktypes.ts";
import { createOwnCards } from "../src/owncards.ts";
import type { Kit } from "../src/state.ts";

// The one place that knows a session's open wait cards (src/owncards.ts), on its own: the todo whose wait changes, and a server that says nothing. tests/answered-cards.test.ts drives the rest through a session.

type Handler = (e: Record<string, unknown>) => Promise<{ content?: { text?: string }[] } | undefined>;
function rig(t: { after(fn: () => void): void }, server: () => Promise<Record<string, unknown>>, rows: Partial<AskRowV1>[]) {
	const guiDir = mkdtempSync(join(tmpdir(), "psb-owncards-")), handlers = new Map<string, Handler[]>();
	t.after(() => rmSync(guiDir, { recursive: true, force: true }));
	const kit = { pi: { on: (k: string, h: Handler) => handlers.set(k, [...(handlers.get(k) ?? []), h]), sendMessage() {} }, cfg: { now: Date.now }, s: { hasUI: true, autoOn: () => false }, me: () => "main-1", role: () => "main", guiDir } as unknown as Kit;
	const cards = createOwnCards(kit, { ask: server as never, attended: () => true, remote: () => false, rows: () => rows as AskRowV1[], refresh: async () => {}, ownWake() {} });
	const result = async (input: object, isError = false) => ((await handlers.get("tool_result")![0]!({ toolName: "todo", input, content: [{ type: "text", text: "Updated" }], details: {}, isError }))?.content ?? []).map((c) => c.text).join("\n");
	return { cards, result };
}
const card = (id: string) => ({ id, text: "t", at: new Date().toISOString(), state: "open", card: { type: "action", lang: "en", happened: "h", do: `Look at ${id}`, from: { id: "main-1", name: "m", role: "main" } } });
const waits = (...ids: string[]) => async () => ({ ok: true, auto: { on: false }, towers: [{ workspace: "wA", label: "Alpha", waits: ids.map(card) }] });
const row = (wait: string, id: number, session = "main-1") => ({ wait, item: { session, id, uid: "t_aaaaaaaaaa" } });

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

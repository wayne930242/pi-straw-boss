import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { panes } from "../src/answerpane.ts";
import type { Pane } from "../src/herdr.ts";
import { type Net, netSource } from "../src/net.ts";
import { sliceNet } from "../src/operateslice.ts";
import { createPlainPanes } from "../src/plainpanes.ts";
import { createGuiReadings } from "../src/server/guireadings.ts";

// Plain terminals (docs/specs/2026-12-24-ade.md §4): the panes of a project that run no agent. This computer's page and his paired devices see them; nobody types into one from a page, and a teammate's operate session never hears of one.

const pane = (id: string, over: Partial<Pane> = {}): Pane => ({ pane_id: id, tab_id: "wA:t1", workspace_id: "wA", terminal_id: `term-${id}`, cwd: "/work/harbor", ...over });
const ids = () => { let n = 0; return () => `plain${++n}`; };
const bases = new Set(["wA"]);

test("a plain terminal is a pane of a project on the net that runs no agent and has no part in the net", () => {
	const all = [
		pane("p1", { label: "dev server" }), pane("p2"), pane("p3", { cwd: undefined }),
		pane("p4", { agent: "pi" }), pane("p5", { agent: "claude" }), pane("p6", { tokens: { sb_role: "tower" } }), pane("p7", { tokens: { sb_closing: "1" } }), pane("p8", { workspace_id: "wX" }), pane("p9", { workspace_id: undefined }),
	];
	assert.deepEqual(createPlainPanes(ids()).read(all, bases), [
		{ id: "plain1", ws: "wA", name: "dev server", dir: "/work/harbor" },
		{ id: "plain2", ws: "wA", name: "harbor", dir: "/work/harbor" },
		{ id: "plain3", ws: "wA", name: "" },
	]);
});

test("its id is the server's own, stays while the pane does, and is void once the pane is gone, runs an agent, or is another terminal", () => {
	const plain = createPlainPanes(ids()), id = () => plain.read([pane("p1")], bases)[0]!.id, first = id();
	assert.equal(id(), first);
	assert.deepEqual(plain.get(first), { pane: "p1", terminal: "term-p1" });
	assert.equal(plain.get("p1"), undefined, "a pane id opens nothing");
	plain.read([pane("p1", { terminal_id: "other" })], bases);
	assert.equal(plain.get(first), undefined, "a reused pane id is another pane");
	const again = id();
	plain.read([pane("p1", { agent: "pi" })], bases);
	assert.equal(plain.get(again), undefined);
	plain.read([], bases);
	assert.equal(plain.get(again), undefined);
});

test("the net carries them only where the server asks for them, and leaves the field out with none", async () => {
	const all = [pane("p1", { label: "dev server" }), pane("p0", { agent: "pi", tokens: { sb_role: "main" } })];
	const world = async () => ({ panes: all, tabs: [], workspaces: [{ workspace_id: "wA", label: "Harbor" }] }) as never;
	const session = { id: "s1", name: "main", status: "idle", herdrLocation: { status: "current", paneId: "p0", workspace: { id: "wA", label: "Harbor" }, tab: { id: "wA:t1", label: "one" } } } as never;
	const source = (o: object) => netSource({ run: async () => "", sessions: async () => [session], world, sessionDir: "/s", ...o }), seen = source({ plain: createPlainPanes(ids()) }), net = await seen.read();
	assert.deepEqual(net.plain, [{ id: "plain1", ws: "wA", name: "dev server", dir: "/work/harbor" }]);
	assert.deepEqual(seen.plain("plain1"), { pane: "p1", terminal: "term-p1" });
	assert.ok(!("plain" in (await source({}).read())));
	all.shift();
	assert.ok(!("plain" in (await seen.read())));
});

const net = (): Net => ({ bases: [{ id: "wA", label: "Harbor", mark: "idle", tower: null, tabs: [], outposts: [{ id: "x", label: "sub", mark: "idle" }], outside: [] }], plain: [{ id: "plain1", ws: "wA", name: "dev server", dir: "/work/harbor" }] });

test("his paired devices get them as this computer's page does; an operate session gets none, not even one that may see the whole box", () => {
	const sent = new Map<string, string>(), readings = createGuiReadings((to, data) => void sent.set(to as unknown as string, data));
	readings.attach("own" as unknown as ServerResponse, false, false);
	readings.attach("phone" as unknown as ServerResponse, true, false);
	readings.publish(net());
	for (const page of ["own", "phone"]) assert.deepEqual((JSON.parse(sent.get(page)!) as Net).plain, net().plain, page);
	const box = { has: () => true, box: true } as never, slice = sliceNet(JSON.parse(readings.paired!) as Net, box); // what operate.net hands on (gui.ts)
	assert.equal(slice.bases.length, 1, "the box part is in scope");
	assert.ok(!JSON.stringify(slice).includes("dev server") && !("plain" in slice));
});

test("a page shows one live and types into it, on this computer or a phone; one that is an agent by now takes nothing", async () => {
	const plain = { id: "plain1", session: "", pane: "p1", terminal: "term-p1", at: 0 }, shown: unknown[] = [], typed: string[] = [];
	let gone = false;
	const ask = (action: string, json: Record<string, unknown>, remote: boolean) => panes({
		grants: { get: (id) => (id === "plain1" ? plain : undefined), live: async () => { if (gone) throw { status: 409, body: { error: "pane_closed" } }; return pane("p1"); }, drop: () => {} },
		mirrors: { toggle: (key: string, _json: unknown, bare: unknown) => (shown.push([key, bare]), { status: 200, body: { attached: true } }) } as never,
		pad: { check: () => ({ key: "a" }), bare: () => ({ keys: [], double: false, calls: [["pane.send_text", {}]] }) } as never, call: (async (method: string) => void typed.push(method)) as never, busy: new Set(), refused: () => ({ status: 500, body: {} }),
	}, "plain1", action, json, remote);
	for (const remote of [false, true]) {
		assert.equal((await ask("mirror", { stream: "s", on: true }, remote)).status, 200);
		assert.equal((await ask("keys", { stream: "s", key: "enter" }, remote)).status, 200);
	}
	gone = true;
	assert.equal((await ask("keys", { stream: "s", key: "enter" }, true)).status, 409);
	const [key, bare] = shown[0] as [string, { pane: string; terminal: string }];
	assert.deepEqual([key, bare.pane, bare.terminal, typed], ["grant:plain1", "p1", "term-p1", ["pane.send_text", "pane.send_text"]]);
});

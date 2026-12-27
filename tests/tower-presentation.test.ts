import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { WaitInfo } from "../gui/alerts.ts";
import type { Row } from "../gui/towermodel.ts";
import type { WaitInfo as Wait } from "../gui/waits.ts";
import type { Base, BossWait, TowerService } from "../src/net.ts";
import type { Mark } from "../src/netdata.ts";

const gui = new URL("../gui/", import.meta.url);
const source = (file: string) => readFileSync(new URL(file, gui), "utf8");
const edges = new Map<string, Set<string>>();
const hook = registerHooks({ resolve(name, context, next) {
	const resolved = next(name, context);
	if (context.parentURL) edges.set(context.parentURL, (edges.get(context.parentURL) ?? new Set()).add(resolved.url));
	return resolved;
} });
const { noticeRows, towerWord, lastLine } = await import("../gui/towermodel.ts");
const { waitAlerts } = await import("../gui/waits.ts");
const alerts = await import("../gui/alerts.ts");
hook.deregister();

function imports(file: string) {
	const found = new Set(edges.get(new URL(file, gui).href));
	for (const url of found) for (const child of edges.get(url) ?? []) found.add(child);
	return (name: string) => found.has(new URL(name, gui).href);
}

test("neither tower words nor wait words load the alert collector, even through a re-export", () => {
	assert.deepEqual(["towermodel.ts", "waits.ts"].filter(file => imports(file)("alerts.ts")), []);
	assert.equal(alerts.waitAlerts, waitAlerts);
});

test("tower status, row eligibility and actions belong to a model with no runtime dependencies", () => {
	const adapter = source("towermodel.ts");
	assert.doesNotMatch(adapter, /\.paneRetry\b|\.bossWaits\b|\.state === "held"|\.run\?\.kind === "ally"|actions: \[/);
	assert.ok(imports("towermodel.ts")("towerstate.ts"));
	assert.deepEqual([...(edges.get(new URL("towerstate.ts", gui).href) ?? [])], []);
	assert.doesNotMatch(source("towerstate.ts"), /\b(?:document|window|fetch|setTimeout|Date\.now|locale)\b/);
});

test("the wait projection remains in the overlay's 164 lines as well as the page's top-level sum", () => {
	const files = ["alerts.ts", "overlay.ts"];
	if (imports("alerts.ts")("waitalerts.ts")) files.push("waitalerts.ts");
	const lines = files.reduce((n, file) => n + source(file).trimEnd().split("\n").length, 0);
	assert.ok(lines <= 164, `overlay including wait alerts: ${lines}`);
	assert.ok(imports("waits.ts")("waitalerts.ts") && imports("alerts.ts")("waitalerts.ts"), "one projection shared by both adapters");
	assert.ok(!imports("alerts.ts")("sentences.ts"), "alert detection stays independent of the page language");
});

const service = (over: Partial<TowerService> = {}): TowerService => ({ state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], ...over });
const now = Date.parse("2026-12-19T12:00Z"), at = new Date(now - 3_600_000).toISOString();
const zh = { locale: "zh-TW" } as const;

test("service states outrank runs; an ally run outranks a question, but a local conversation does not", () => {
	const run = { kind: "ally", startedAt: at, id: "a" } as const;
	const conversation = { closing: true, idle: true, since: at, idleMs: 1, turns: 1, resumed: false, capAt: now } as const;
	const live = service({ state: "running", run, conversation, allyRuns: [{ ...run, label: "Desk", device: "d" }] });
	const show = (over: Partial<TowerService>, mark: Mark = "waiting") => towerWord({ ...live, ...over }, mark, k => `mark:${k}`);
	assert.deepEqual((["held", "waking", "closing", "running", "standing"] as const).map(state => show({ state })), ["held", "waking", "closing", "ally run · Desk", "mark:waiting"]);
	assert.equal(show({ allyRuns: [] }), "ally run");
	assert.equal(show({ state: "standing" }, "idle"), "ally run · Desk");
	assert.equal(show({ run: { ...run, kind: "local" } }), "mark:waiting");
	assert.equal(show({ run: undefined }, "error"), "boss conversation · closing");
	assert.equal(show({ run: undefined, conversation: undefined }, "error"), "mark:error");
	assert.equal(lastLine(service({ lastRun: { endedAt: at, outcome: "constructor" }, crashes: 2 })), undefined);
});

test("the row signature keeps retry, server, wait, proposal, problem and parked fields and actions in order", () => {
	const entry = { id: "w", text: "Go?", at, parked: true } as const;
	const s = service({ state: "held", paneRetry: true,
		notices: ["parked-missing", "new"].map(id => ({ id, kind: "other", level: "info", text: "raw", at: now })),
		memory: { standing: 0, decisions: 0, waits: 1, rev: 0, bossWaits: [entry], problem: "read failed", proposals: [{ id: "p", op: "add", kind: "standing", text: "Ship" }] },
		parked: [{ id: "e", kind: "boss", first: "Hello" }],
	});
	const expected: Row[] = [
		{ id: "held", level: "error", text: "已暫停", actions: ["retry"] },
		{ id: "new", level: "info", text: "raw", actions: [] },
		{ id: "wait-w", level: "warning", text: "等你決定：Go? · 已暫放，等你回來 · 已等 1 小時", wait: "w", entry, actions: ["answer", "dismiss"] },
		{ id: "proposal-p", level: "warning", text: "塔台提議一則常駐指示：Ship", proposal: "p", rev: 0, actions: ["confirm", "reject"] },
		{ id: "memory-unreadable", level: "warning", text: "read failed", actions: [] },
		{ id: "parked-e", level: "warning", text: "已擱置：boss：Hello", event: "e", actions: ["deliver", "drop"] },
	];
	const rows = noticeRows(s, zh, now);
	assert.deepEqual(rows, expected);
	assert.equal(JSON.stringify(rows), JSON.stringify(expected), "towernotes.ts compares the serialized rows before redrawing");
	assert.equal(rows[2]!.entry, entry);
	assert.deepEqual(noticeRows(service({ paneRetry: true })), [{ id: "pane-retry", level: "warning", text: "standing by", actions: ["retry"] }]);
	for (const state of ["waking", "running", "closing"] as const) assert.deepEqual(noticeRows(service({ state, paneRetry: true })), []);
	assert.deepEqual(noticeRows(undefined), []);
});

test("only a resolved wait disappears from the rows; a fresh unanswered question alone alerts", () => {
	const fresh = { id: "fresh", at, text: "Ship?" };
	const bossWaits: BossWait[] = [fresh, { ...fresh, id: "answered", answered: at }, { ...fresh, id: "resolved", state: "resolved" },
		{ ...fresh, id: "listed", listed: true }, { ...fresh, id: "parked", parked: true }, { ...fresh, id: "old", at: new Date(now - 86_400_000).toISOString() }, { ...fresh, id: "bad", at: "?" }];
	const s = service({ memory: { rev: 1, standing: 0, decisions: 0, waits: 6, bossWaits, proposals: [] } });
	const tower: Base["tower"] = { name: "Tower", key: "t", control: false, mark: "idle", subs: [], service: s };
	assert.deepEqual(noticeRows(s, undefined, now).map(r => r.wait), ["fresh", "answered", "listed", "parked", "old", "bad"]);
	const wait: Wait & WaitInfo = { id: fresh.id, text: fresh.text, entry: fresh };
	const expected = [{ key: "wait\u001fw\u001ffresh", unit: "t", ws: "w", name: "Tower", role: "tower", mark: "waiting", note: fresh.text, at: now, since: Date.parse(at), closed: true, wait }];
	assert.equal(JSON.stringify(waitAlerts("w", tower, now)), JSON.stringify(expected));
	assert.equal(waitAlerts("w", tower, now)[0]!.wait!.entry, fresh);
	assert.deepEqual(waitAlerts("w", null, now), []);
});

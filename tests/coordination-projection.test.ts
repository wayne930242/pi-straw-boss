import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { withPending, type Relayed } from "../src/ask.ts";
import { backgroundText } from "../src/background.ts";
import { collect } from "../src/dashboard.ts";
import { buildNet, type Base, type Unit } from "../src/net.ts";
import type { Mark } from "../src/netdata.ts";

const unit = (key: string, mark: Mark, extra: Partial<Unit> = {}): Unit => ({ key, id: key, name: key, mark, role: "main", control: true, subs: [], ...extra });
const base = (...units: Unit[]): Base => ({ id: "w", label: "work", mark: "unknown", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "work", units }] });
const running = { id: "m", what: "build", status: "running", lines: 0, at: 17 } as const;
const wake = { kind: "wake", target: "loop", label: "check", at: 23 } as const;
const heavy = { kind: "heavy", label: "test", at: 31, place: 1, waiting: 3 } as const;
const relay: Relayed = {
	dialogsOf: () => undefined,
	merge: key => ({ callId: key, tool: "dialog" }),
};

test("a place in a queue is work: it wins the display, the activity and the note (boss 2026-12-25)", async () => {
	const queued = unit("q", "idle"), awake = unit("w", "idle"), watching = unit("m", "commanding");
	const alone = base(queued), busy = base(awake, watching);
	await withPending({ bases: [alone, busy] }, () => assert.fail("no question"), {
		...relay, backgroundOf: key => key === "w" ? wake : undefined,
		monitorsOf: key => key === "q" ? [] : [{ ...running, status: "stale" }, running],
	}, new Map([queued, awake, watching].map(u => [u.key, heavy])));
	assert.deepEqual([alone.mark, busy.mark], ["working", "working"]);
	assert.deepEqual([queued, awake, watching].map(u => [u.mark, u.note, u.background, u.monitors?.at(-1)?.at]), [
		["commanding", backgroundText(heavy), heavy, undefined], ["commanding", backgroundText(heavy), heavy, 17], ["commanding", backgroundText(heavy), heavy, 17],
	]);
});

test("live work can clear the end flag without turning an unknown, busy or waiting session into an idle one", async () => {
	for (const [mark, live, expected, ended, attention] of [
		["done", true, "commanding", undefined, "working"], ["done", false, "done", true, "unknown"],
		["idle", false, "idle", true, "unknown"], ["unknown", true, "unknown", undefined, "unknown"],
		["working", true, "working", undefined, "unknown"], ["waiting", true, "waiting", undefined, "unknown"],
		["error", true, "error", undefined, "unknown"], ["commanding", false, "commanding", true, "unknown"],
	] as const) {
		const u = unit("kid", mark, { role: "subagent", control: live, ended: true, note: "old", steeredAt: "then" });
		const b = base(u), reads: string[] = [];
		await withPending({ bases: [b] }, key => { reads.push(key); return undefined; }, { ...relay, backgroundOf: () => wake });
		assert.deepEqual([u.mark, u.ended, b.mark, u.note, u.steeredAt, reads], [expected, ended, attention,
			attention === "working" ? "waiting on wake for loop check" : "old", "then", mark === "waiting" ? ["kid"] : []], `${mark}, live=${live}`);
	}
});

test("a dialog overrides work before the parent looks at its child; only the tower keeps the watching note", async () => {
	const child = unit("child", "done", { role: "subagent", ended: true }), parent = unit("parent", "idle", { subs: [child] });
	const other = unit("other", "idle"), tower = unit("tower", "idle"), b = base(parent, other);
	b.tower = tower;
	const reads: string[] = [];
	await withPending({ bases: [b] }, key => { reads.push(key); return undefined; }, {
		...relay, dialogsOf: key => key === "tower" || key === "child" ? [{ id: key, owner: key, digest: "0".repeat(64) }] : [],
		monitorsOf: key => key === "parent" ? undefined : [running],
	});
	assert.deepEqual(reads, ["tower", "child"]);
	assert.deepEqual([b.mark, tower.mark, tower.note, tower.pending?.callId], ["waiting", "waiting", "watching a monitor", "tower"]);
	assert.deepEqual([parent.mark, child.mark, child.note, child.ended, child.pending?.callId, other.mark],
		["commanding", "waiting", "waiting on a question", undefined, "child", "commanding"]);
});

test("other tower rows affect the dashboard title, not this base; commanding alone does not raise a base", async () => {
	const workspaces = [{ workspace_id: "w", label: "work", tokens: { tower: "local" } },
		{ workspace_id: "x", label: "other", tokens: { tower: "other" }, agent_status: "blocked" }];
	const sessions = [{ id: "local", status: "thinking" }, { id: "other" }];
	const dashboard = await collect({ workspaceId: "w", sessions: async () => sessions, run: async () => assert.fail("unexpected command"),
		world: async () => ({ workspaces, panes: [], tabs: [] }) });
	assert.equal(dashboard.mark, "waiting");
	for (const [mark, expected] of [["commanding", "unknown"], ["working", "working"], ["waiting", "waiting"]] as const) {
		const [b] = buildNet({ workspaces, sessions, panes: [], children: () => [{ text: "child", depth: 2, group: "net", mark }] }).bases;
		assert.deepEqual([b!.mark, b!.tower?.mark], [expected, "working"]);
	}
});

test("coordination owns the activity decisions; the readers supply facts, not policy", async () => {
	const source = (name: string) => readFileSync(new URL(`../src/${name}.ts`, import.meta.url), "utf8");
	const ask = source("ask"), net = source("net"), dashboard = source("dashboard");
	assert.ok(!/\.mark\s*===\s*"(?:done|idle|commanding)"|\.mark\s*=\s*"(?:waiting|commanding)"/.test(ask), "the pending reader still decides when work revives or commands a session");
	assert.ok(!/\["waiting", "working"\]/.test(net + dashboard), "the two readers still rank attention themselves");
	assert.match(ask, /\brelayedActivity\(/);
	for (const reader of [net, dashboard]) assert.match(reader, /\battention\(/);
	const model = source("coordination/domain/projection");
	assert.doesNotMatch(model.replace(/^import .* from "\.\/marks\.ts";$/gm, ""), /\b(?:import|from|require|process|globalThis|fetch|Date|Herdr|Unit|Base|Net|Snapshot|Monitor|Background|Dialog|Relayed|backgroundText)\b/);
	const { attention } = await import("../src/coordination/domain/projection.ts");
	assert.equal(attention("rows", ["commanding"]), "working");
	assert.equal(attention("base", ["commanding"]), undefined);
	for (const scope of ["base", "rows"] as const) {
		assert.equal(attention(scope, ["commanding", "working", "waiting"]), "waiting");
		assert.equal(attention(scope, ["unknown", "idle", "done", "error"]), undefined);
	}
});

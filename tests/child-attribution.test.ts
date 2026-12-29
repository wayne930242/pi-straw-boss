import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Pane } from "../src/herdr.ts";
import { writeMark } from "../src/stragglerrecord.ts";
import { scriptReads, subagents, subagentsOfAll } from "../src/netdata.ts";

test("an empty first lookup defers the reading; ties follow reading order, not lookup order", t => {
	const root = mkdtempSync(join(tmpdir(), "child-attribution-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const now = 1700000000000;
	const parent = (id: string): Pane => ({ pane_id: id, workspace_id: "w", tab_id: "t", agent: "pi", agent_session: { value: join(root, `time_${id}.jsonl`) } });
	const launch = (owner: string, id: string, name: string, stamp: number, age: number) => {
		const dir = join(root, "artifacts", owner), activity = join(dir, "subagent-activity", `${id}.json`);
		for (const folder of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(dir, folder), { recursive: true });
		writeFileSync(activity, "{}");
		utimesSync(activity, (now - age) / 1000, (now - age) / 1000);
		writeFileSync(join(dir, "subagent-scripts", `${name}-resume-${stamp}.sh`), `PI_SUBAGENT_ID='${id}' PI_SUBAGENT_SESSION='${join(root, "shared.jsonl")}'`);
	};
	const empty = parent("empty"), first = parent("first"), twin = { ...first, pane_id: "twin" }, next = parent("next"), outside = parent("outside");
	launch("first", "old", "a", 10, 0);
	launch("first", "current", "z", 20, 5000);
	launch("next", "tied", "b", 20, 5000);
	launch("outside", "other", "c", 30, 0);
	for (const id of ["m", "n"]) writeFileSync(join(root, "artifacts", "next", "subagent-activity", `${id}.json`), "{}");
	const all = [empty, first, twin, next], before = scriptReads.count, children = subagentsOfAll(all, now, 2);
	assert.deepEqual(children(empty), []);
	assert.equal(scriptReads.count, before);
	assert.deepEqual(children(next).map(r => r.id), ["m", "n"]);
	for (const p of [first, twin, outside]) assert.deepEqual(children(p).map(r => r.id), [p === outside ? "other" : "current"]);
	assert.deepEqual(subagents(first, all, now, 1).map(r => r.id), ["current"]);
	assert.deepEqual(subagents(next, all, now, 1).map(r => r.id), ["tied"]);
});

test("RD3-F003: a worker Herdr reopened after a clean stop runs, as its pane says; one whose own end is recorded is done", t => {
	const root = mkdtempSync(join(tmpdir(), "child-reopened-")), dir = join(root, "artifacts", "main"), now = Date.now(), file = join(root, "time_kid.jsonl");
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const folder of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(dir, folder), { recursive: true });
	writeFileSync(join(dir, "subagent-scripts", "w-kid.sh"), `#!/bin/bash\n# Session: ${file}\nPI_SUBAGENT_ID='kid' PI_SUBAGENT_SESSION='${file}'`);
	const main: Pane = { pane_id: "p1", workspace_id: "w", tab_id: "t", agent: "pi", agent_session: { value: join(root, "time_main.jsonl") } }, kid = { ...main, pane_id: "p2", agent_status: "working", agent_session: { value: file } };
	const row = (latestEvent: string, all: Pane[]) => {
		writeFileSync(join(dir, "subagent-activity", "kid.json"), JSON.stringify({ phase: "done", latestEvent }));
		return subagents(main, all, now).map(r => [r.mark, !!r.ended]);
	};
	assert.deepEqual(row("session_shutdown", [main, kid]), [["working", false]]);
	assert.deepEqual(row("agent_end", [main, kid]), [["done", true]]);
	assert.deepEqual(row("session_shutdown", [main]), [["done", true]]);
	writeMark(file, { run: "kid", launcher: "main", pane: "p2", terminal: "t", at: "t", main: true });
	assert.deepEqual(row("session_shutdown", [main, kid]), [["done", true]], "RD3-F006: the boss made it a main");
});

test("coordination selects current launches and orders the original rows, without observation dependencies", async () => {
	const source = (name: string) => readFileSync(new URL(`../src/${name}.ts`, import.meta.url), "utf8");
	const reader = source("netdata");
	assert.ok(!/\.resumeAt\s*[>=]|\.text\.localeCompare\(|\bwinnersOf\(/.test(reader), "the observation reader still ranks launches or orders rows");
	const model = source("coordination/domain/child-attribution");
	assert.doesNotMatch(model.replace(/^import type .* from "\.\/marks\.ts";$/gm, ""), /\b(?:import|from|require|process|Date|Herdr|Pane|Session|Row|Unit|Snapshot)\b/);
	const { displayedChildren } = await import("../src/coordination/domain/child-attribution.ts");
	const candidate = (launch: string, text: string, at: number, file?: string, mark: "working" | "done" = "working") =>
		({ launch, at, resumeAt: 10, row: Object.freeze({ text, file, mark, extra: launch }) });
	const stale = candidate("old", "a", 1, "shared"), current = candidate("new", "z", 2, "shared");
	const left = candidate("left", "é", 0), right = candidate("right", "é", 0), done = candidate("done", "a", 0, undefined, "done");
	const input = Object.freeze([done, stale, current, left, right]);
	const expected = [current, left, right].sort((a, b) => a.row.text.localeCompare(b.row.text)).concat(done);
	for (const limit of [2, 4]) {
		const [rows] = displayedChildren([input], limit);
		assert.equal(rows!.length, limit);
		for (const [i, c] of expected.slice(0, limit).entries()) assert.equal(rows![i], c.row);
	}
});

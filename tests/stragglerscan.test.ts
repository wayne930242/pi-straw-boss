import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordPath } from "../src/roles.ts";
import { createScan, lineageOf, runsOf, scanReads, sessionFacts } from "../src/stragglerscan.ts";
import { readRecord, updateRecord } from "../src/stragglerrecord.ts";

// The straggler scan (docs/specs/2026-12-01-straggler-rescue.md §1): the runs of a launcher's folder, the ends in the lineage's transcripts, and the lineage from the role records.

const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
function world() {
	const dir = mkdtempSync(join(tmpdir(), "psb-scan-")), state = join(dir, "state");
	const sessionOf = (id: string) => join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`);
	const main = (id: string, rows: unknown[] = []) => {
		const f = sessionOf(id);
		writeFileSync(f, [{ type: "session", id }, ...rows].map((r) => JSON.stringify(r)).join("\n") + "\n");
		mkdirSync(join(dir, "artifacts", id, "subagent-activity"), { recursive: true });
		mkdirSync(join(dir, "artifacts", id, "subagent-scripts"), { recursive: true });
		return f;
	};
	const launch = (launcherId: string, run: string, name: string, o: { resume?: number; session?: string; autoExit?: boolean; at?: number } = {}) => {
		const session = o.session ?? join(dir, `2026-12-01T00-01-00-000Z_${run}-aaaaaaaa-bbbbbbbb-cccc.jsonl`), art = join(dir, "artifacts", launcherId);
		const script = o.resume ? `${name}-resume-${o.resume}.sh` : `${name}-${run}.sh`;
		writeFileSync(join(art, "subagent-scripts", script), `#!/bin/bash\n# Subagent ${o.resume ? "resume" : "launch"} script for ${name}\n# Generated: 2026-12-01T00:01:00.000Z\n# Session: ${session}\n# Surface: w1:p4\ncd /x && PI_SUBAGENT_NAME=${q(name)} PI_SUBAGENT_AGENT='worker' PI_SUBAGENT_SESSION=${q(session)} PI_SUBAGENT_ID=${q(run)} PI_SUBAGENT_AUTO_EXIT=${o.autoExit === false ? 0 : 1} pi --session ${q(session)}\n`);
		const act = join(art, "subagent-activity", `${run}.json`);
		writeFileSync(act, JSON.stringify({ updatedAt: o.at ?? Date.now() - 60_000 }));
		if (o.at) utimesSync(act, o.at / 1000, o.at / 1000);
		return session;
	};
	const record = (file: string, to?: string) => {
		mkdirSync(join(state, "roles"), { recursive: true });
		writeFileSync(recordPath(state, file), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "w", file, at: 1, ...(to ? { handedOver: { at: 2, to } } : {}) }));
	};
	return { dir, state, main, launch, record, sessionOf };
}

test("a first launch and a resume of the same file map to their own run ids, with name, role, surface and auto-exit", () => {
	const w = world(), m = w.main("aaaa0001");
	const s = w.launch("aaaa0001", "r1", "api-worker");
	w.launch("aaaa0001", "r2", "api-worker", { resume: 1700000000000, session: s, autoExit: false });
	const runs = runsOf(m, Date.now()).sort((a, b) => a.id.localeCompare(b.id));
	assert.deepEqual(runs.map((r) => [r.id, r.session, r.name, r.agent, r.surface, r.autoExit, r.resume]), [["r1", s, "api-worker", "worker", "w1:p4", true, false], ["r2", s, "api-worker", "worker", "w1:p4", false, true]]);
});

test("500 activity files older than 24 h open no script", () => {
	const w = world(), m = w.main("aaaa0002"), old = Date.now() - 30 * 3600_000;
	for (let i = 0; i < 500; i++) w.launch("aaaa0002", `old${i}`, `w${i}`, { at: old });
	const before = { ...scanReads };
	assert.deepEqual(runsOf(m, Date.now()), []);
	assert.equal(scanReads.scripts, before.scripts);
	assert.equal(scanReads.activities, before.activities);
});

test("ends: by details.id, by a legacy sessionFile, and by subagent_cancel; a predecessor's transcript is read once per start", () => {
	const w = world();
	const pred = w.main("bbbb0001", [
		{ type: "custom_message", customType: "subagent_result", timestamp: "2026-12-01T01:00:00.000Z", details: { id: "r1", sessionFile: "/s1" } },
		{ type: "custom_message", customType: "subagent_ping", timestamp: "2026-12-01T01:00:00.000Z", details: { sessionFile: "/legacy" } },
		{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "subagent_cancel", arguments: { id: "r3" } }] } },
	]);
	const own = w.sessionOf("bbbb0002"), scan = createScan(), before = scanReads.transcripts;
	const ends = scan.ends(own, [{ type: "custom_message", customType: "subagent_result", details: { id: "r4" } }], [own, pred]);
	assert.deepEqual([...ends.ids].sort(), ["r1", "r4"]);
	assert.deepEqual([...ends.cancels], ["r3"]);
	assert.equal(ends.legacy.get("/legacy"), Date.parse("2026-12-01T01:00:00.000Z"));
	scan.ends(own, [], [own, pred]);
	assert.equal(scanReads.transcripts - before, 1, "read once");
});

test("lineage through two handovers, bounded at 8 steps", () => {
	const w = world(), a = w.main("cccc0001"), b = w.main("cccc0002"), c = w.main("cccc0003");
	w.record(a, "cccc0002");
	w.record(b, "cccc0003");
	w.record(c);
	assert.deepEqual(lineageOf(w.state, c), [c, b, a]);
	assert.deepEqual(lineageOf(w.state, b), [b, a]);
	const chain = Array.from({ length: 12 }, (_, i) => w.main(`dddd${String(i).padStart(4, "0")}`));
	chain.forEach((f, i) => w.record(f, i + 1 < chain.length ? `dddd${String(i + 1).padStart(4, "0")}` : undefined));
	assert.equal(lineageOf(w.state, chain.at(-1)!).length, 9, "itself and 8 steps back");
});

test("a session's facts: started, the newest assistant message, the exit, the policy; the record round-trips", () => {
	const w = world(), s = join(w.dir, "x_r9.jsonl");
	writeFileSync(s, [{ type: "session", id: "kid", cwd: "/x" }, { type: "message", timestamp: "2026-12-01T02:00:00.000Z", message: { role: "assistant", content: [] } }].map((r) => JSON.stringify(r)).join("\n") + "\n");
	writeFileSync(`${s}.exit`, JSON.stringify({ type: "done" }));
	writeFileSync(`${s}.pi-herdr-subagent-policy.json`, JSON.stringify({ owner: "public", agent: "worker" }));
	const f = sessionFacts(s);
	assert.equal(f.started, true);
	assert.equal(f.newestAssistantMs, Date.parse("2026-12-01T02:00:00.000Z"));
	assert.equal(f.exit, "done");
	assert.equal(f.owner, "public");
	assert.equal(f.headerId, "kid");
	assert.equal(sessionFacts(join(w.dir, "none.jsonl")).started, false);
	const m = w.main("eeee0001");
	updateRecord(m, (r) => void (r.runs.r1 = { file: s, name: "w", state: "offered", at: "t" }));
	assert.equal(readRecord(m).runs.r1?.state, "offered");
});

test("live-2: a session whose last turns wrapped up or handed over says so", () => {
	const w = world();
	for (const [i, block] of [[1, { type: "toolCall", name: "intercom", arguments: { action: "handover", to: "x" } }], [2, { type: "toolCall", name: "boss_wrap", arguments: {} }], [3, { type: "toolCall", name: "boss_rotate", arguments: {} }], [4, { type: "toolCall", name: "bash", arguments: {} }]] as const) {
		const s = join(w.dir, `n_${i}.jsonl`);
		writeFileSync(s, [{ type: "session", id: "k" }, { type: "message", timestamp: "2026-12-01T00:00:00.000Z", message: { role: "assistant", content: [block] } }].map((r) => JSON.stringify(r)).join("\n") + "\n");
		assert.equal(sessionFacts(s).normalEnd, i === 4 ? undefined : true, String(i));
	}
});

test("recheck-1: the activity file's latest event is read", () => {
	const w = world(), m = w.main("aaaa0099");
	w.launch("aaaa0099", "rs", "w");
	writeFileSync(join(w.dir, "artifacts", "aaaa0099", "subagent-activity", "rs.json"), JSON.stringify({ updatedAt: Date.now() - 5000, latestEvent: "session_shutdown" }));
	assert.equal(runsOf(m, Date.now())[0]?.lastEvent, "session_shutdown");
});

test("a run whose launch script names the top main carries it, for a worker Herdr reopens (rules F019)", () => {
	const w = world(), m = w.main("aaaa0009");
	w.launch("aaaa0009", "r1", "deep");
	assert.equal(runsOf(m, Date.now())[0]!.top, undefined);
	const file = join(w.dir, "artifacts", "aaaa0009", "subagent-scripts", "deep-r1.sh");
	writeFileSync(file, `${readFileSync(file, "utf8")}`.replace("cd /x", "export SB_TOP_SESSION='main-2'\ncd /x"));
	assert.equal(runsOf(m, Date.now())[0]!.top, "main-2");
});

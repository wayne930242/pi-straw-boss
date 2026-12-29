import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun, loopRule, MAX_NOTICE, type NoticeRun, noticeText, reopenedIn, rescueMessage, resumeCall, type RunFacts } from "../src/straggler.ts";

// Stragglers (docs/specs/2026-12-01-straggler-rescue.md §1, §2): a subagent run that stopped unseen is classified from facts the caller gathered, by one table whose first row that holds wins.

const NOW = 100 * 3600_000, MIN = 60_000;
const base = (o: Partial<RunFacts> = {}): RunFacts => ({ now: NOW, tracked: false, parked: false, started: true, activityMs: NOW - 10 * MIN, sessionMs: NOW - 10 * MIN, panes: [], interactive: false, listed: false, seen: { first: NOW - 2 * MIN, looks: 1 }, rescues: [], ...o });
const state = (o: Partial<RunFacts> = {}) => classifyRun(base(o)).state;

test("each row of the table, from its facts", () => {
	assert.equal(state({ tracked: true }), "tracked");
	assert.equal(state({ ended: "own" }), "ended");
	assert.equal(state({ parked: true }), "parked");
	assert.equal(state({ handled: "offered" }), "handled");
	assert.equal(state({ persistent: true }), "refused");
	assert.equal(state({ owner: "managed-worktree" }), "refused");
	assert.equal(state({ started: false }), "refused");
	assert.equal(state({ activityMs: NOW - 25 * 3600_000, sessionMs: NOW - 25 * 3600_000 }), "stale");
	assert.equal(state({ laterRun: true }), "superseded");
	assert.equal(state({ exit: "done" }), "reported");
	assert.equal(state({ taken: true, normalEnd: true, exit: "done" }), "taken", "the boss made it a main: told, unlike a wrap-up");
	assert.equal(state({ taken: true, handled: "offered" }), "taken");
	assert.equal(state({ taken: true, handled: "skipped" }), "handled");
	assert.equal(state({ taken: true, ended: "own" }), "ended");
	assert.equal(state({ panes: [{ pane: "w:p1", shape: "script", status: "working" }], interactive: true }), "running");
	assert.equal(state({ panes: [{ pane: "w:p1", shape: "script", status: "idle" }] }), "running", "a non-interactive run in its own script is running whatever Herdr says");
	assert.equal(state({ activityMs: NOW - 10_000 }), "running");
	assert.equal(state({ surface: "w:p1", noted: { pane: "w:p1", terminal: "t1" }, panes: [{ pane: "w:p1", terminal: "t2", shape: "plain", status: "idle" }] }), "restored");
	assert.equal(state({ interactive: true, panes: [{ pane: "w:p1", shape: "script", status: "done" }] }), "idle-own");
	assert.equal(state({ panes: [{ pane: "w:p3", shape: "plain", status: "idle" }] }), "foreign");
	assert.equal(state({ listed: true }), "foreign");
	assert.equal(state({ seen: { first: NOW, looks: 0 } }), "confirming");
	assert.equal(state({ sessionMs: NOW - 10_000 }), "confirming");
	assert.equal(state(), "straggler");
	assert.equal(state({ rescues: [{ at: NOW - 30 * MIN, stoppedAt: NOW - 25 * MIN, reported: false }, { at: NOW - 20 * MIN, stoppedAt: NOW - 15 * MIN, reported: false }] }), "looping");
});

test("the first row that holds wins", () => {
	assert.equal(state({ parked: true, seen: { first: NOW - 5 * MIN, looks: 3 } }), "parked", "a parked run that is also gone is parked");
	assert.equal(state({ exit: "done", surface: "w:p1", noted: { pane: "w:p1", terminal: "t1" }, panes: [{ pane: "w:p1", terminal: "t2", shape: "plain", status: "idle" }] }), "reported", "a .exit beats restored");
	assert.equal(state({ tracked: true, ended: "own" }), "tracked");
});

test("the 24 h edge, from the later of the activity and the session file", () => {
	assert.equal(state({ activityMs: NOW - 24 * 3600_000 + 1000, sessionMs: NOW - 25 * 3600_000 }), "straggler");
	assert.equal(state({ activityMs: NOW - 24 * 3600_000 - 1000, sessionMs: NOW - 24 * 3600_000 - 1000 }), "stale");
	assert.equal(state({ activityMs: NOW - 25 * 3600_000, sessionMs: NOW - 23 * 3600_000 }), "straggler");
});

test("superseded by a newer assistant message, not by a file that moved without one", () => {
	assert.equal(state({ newestAssistantMs: NOW - 10 * MIN + 2 * MIN }), "superseded");
	assert.equal(state({ newestAssistantMs: NOW - 10 * MIN + 30_000 }), "straggler", "within 60 s of the run's own activity");
	assert.equal(state({ sessionMs: NOW - 2 * MIN }), "straggler", "a model_change alone moves the file and writes no assistant message");
});

test("the restore proof: the run's own pane, a new terminal, one plain pi or the pi its own mark names, whatever it does", () => {
	const ok = { surface: "w:p1", noted: { pane: "w:p1", terminal: "t1" }, pane: { pane: "w:p1", terminal: "t2", shape: "plain" as "plain" | "unknown" | "script", status: "idle" }, worker: undefined as { terminal: string } | undefined };
	const proof = ({ pane, ...f }: Omit<typeof ok, "noted"> & { noted?: typeof ok.noted }) => Boolean(reopenedIn({ ...f, panes: [pane] }));
	for (const status of ["idle", "done", "working"]) assert.equal(proof({ ...ok, pane: { ...ok.pane, status } }), true, status);
	assert.equal(proof({ ...ok, pane: { ...ok.pane, terminal: "t1" } }), false, "the same terminal");
	assert.equal(proof({ ...ok, pane: { ...ok.pane, pane: "w:p2" } }), false, "another pane");
	assert.equal(proof({ ...ok, surface: "w:p2" }), false, "not the script's surface");
	assert.equal(proof({ ...ok, pane: { ...ok.pane, shape: "unknown" } }), false, "not a plain pi");
	assert.equal(proof({ ...ok, pane: { ...ok.pane, shape: "unknown" }, worker: { terminal: "t2" } }), true, "its own mark stands in");
	assert.equal(proof({ ...ok, pane: { ...ok.pane, shape: "unknown" }, worker: { terminal: "t3" } }), false, "a mark of another restart");
	assert.equal(proof({ ...ok, noted: undefined }), false, "no note: foreign");
	assert.equal(Boolean(reopenedIn({ ...ok, panes: [ok.pane, { ...ok.pane, pane: "w:p3" }] })), false, "two panes on the file");
	assert.equal(state({ surface: "w:p1", panes: [{ pane: "w:p1", terminal: "t2", shape: "plain", status: "idle" }] }), "foreign", "an unnoted restore is foreign");
});

test("a run in its own reopened pane is neither foreign nor superseded by its own work, whatever it does there", () => {
	const pane = (status: string, terminal = "t2", shape: "plain" | "unknown" = "plain") => ({ surface: "w:p1", noted: { pane: "w:p1", terminal: "t1" }, panes: [{ pane: "w:p1", terminal, shape, status }] });
	const newer = { newestAssistantMs: NOW - 5_000, sessionMs: NOW - 5_000 }, worker = { terminal: "t2" };
	for (const status of ["working", "blocked", "unknown"]) assert.deepEqual(classifyRun(base({ ...pane(status), ...newer })), { state: "running", reason: "it goes on in the pane Herdr restarted", adopt: "w:p1" }, status);
	assert.equal(state({ ...pane("idle"), ...newer }), "restored", "a pi whose sb does not know it as the worker ends nothing by itself");
	assert.equal(state({ ...pane("idle"), ...newer, worker, turnEnded: true }), "running", "its own sb ends it");
	assert.equal(state({ ...pane("idle"), ...newer, worker, turnEnded: true, interactive: true }), "restored", "an interactive run ends only by its main");
	assert.equal(state({ ...pane("idle"), ...newer, worker }), "restored", "a cut turn");
	assert.equal(state({ ...pane("working", "t2", "unknown"), worker }), "running", "its mark stands for a foreground nobody can read");
	assert.equal(state({ ...pane("working", "t2", "unknown") }), "foreign");
	assert.equal(state({ ...pane("working", "t1"), ...newer }), "superseded", "a pi typed into the old shell");
	assert.equal(state({ worker, ...newer, sessionMs: NOW - 2 * MIN, exit: "done" }), "reported", "its report, once its pane closed");
	assert.equal(state({ worker, ...newer, sessionMs: NOW - 2 * MIN }), "straggler", "gone with no report");
	assert.equal(state({ handled: "offered", worker, exit: "done" }), "reported", "it went on after the offer");
	assert.equal(state({ handled: "delivered", worker, exit: "done" }), "handled");
	assert.equal(state({ ...pane("working"), worker, normalEnd: true }), "ended", "the boss made it a main");
	assert.equal(state({ ...pane("working"), ...newer, laterRun: true }), "superseded");
});

test("the loop rule: two quick stops after a rescue in the last hour, not one, and not a slow one", () => {
	const quick = (at: number) => ({ at, stoppedAt: at + 5 * MIN, reported: false });
	assert.equal(loopRule([quick(NOW - 40 * MIN), quick(NOW - 20 * MIN)], NOW), true);
	assert.equal(loopRule([quick(NOW - 20 * MIN)], NOW), false, "one");
	assert.equal(loopRule([quick(NOW - 40 * MIN), { at: NOW - 30 * MIN, stoppedAt: NOW - 5 * MIN, reported: false }], NOW), false, "a slow one");
	assert.equal(loopRule([quick(NOW - 40 * MIN), { ...quick(NOW - 20 * MIN), reported: true }], NOW), false, "one reported");
	assert.equal(loopRule([quick(NOW - 130 * MIN), quick(NOW - 90 * MIN)], NOW), false, "over an hour ago");
	const loop = classifyRun(base({ rescues: [quick(NOW - 40 * MIN), quick(NOW - 20 * MIN)], interactive: true, panes: [{ pane: "w:p1", shape: "script", status: "idle" }] }));
	assert.equal(loop.state, "looping", "looping replaces idle-own");
});

const run = (o: Partial<NoticeRun> = {}): NoticeRun => ({ id: "0accb6d1", name: "api-worker", session: "/s/x_0accb6d1.jsonl", state: "straggler", why: "its pi is gone and it left no report", ...o });

test("the notice: at most 12 runs, each once, the lost things named, every call valid JSON", () => {
	const runs = Array.from({ length: 15 }, (_, i) => run({ id: `r${i}`, name: `w${i}`, session: `/s/x_r${i}.jsonl`, item: i % 2 ? `t_ITEM${i}` : undefined, autoExit: i === 3 ? false : undefined, agent: "worker", lastActive: NOW }));
	const { text, told, rest } = noticeText(runs);
	assert.equal(told.length, MAX_NOTICE);
	assert.equal(rest.length, 3);
	for (const r of told) assert.equal(text.split(`"sessionPath":"${r.session}"`).length - 1, 1, `${r.name} once`);
	assert.match(text, /monitors, loops and any background process/);
	const calls = text.split("\n").filter((l) => l.trim().startsWith("subagent_resume ")).map((l) => JSON.parse(l.trim().slice("subagent_resume ".length)));
	assert.equal(calls.length, 12);
	for (const c of calls) assert.equal(typeof c.message, "string");
	const c1 = calls.find((c) => c.name === "w1")!, c3 = calls.find((c) => c.name === "w3")!, c0 = calls.find((c) => c.name === "w0")!;
	assert.equal(c1.item, "t_ITEM1");
	assert.equal("item" in c0, false, "no item when unbound");
	assert.equal(c3.autoExit, false, "autoExit false for an interactive run");
	assert.equal("autoExit" in c0, false, "no autoExit otherwise");
});

test("the looping line has no call; running, foreign, superseded and reported runs are listed without one", () => {
	const { text } = noticeText([
		run({ state: "looping" }),
		run({ id: "b", name: "runner", session: "/s/x_b.jsonl", state: "running", pane: "w1:p7" }),
		run({ id: "c", name: "doc-fix", session: "/s/x_c.jsonl", state: "foreign", pane: "w2:p3" }),
		run({ id: "d", name: "old-scout", session: "/s/x_d.jsonl", state: "superseded" }),
		run({ id: "e", name: "scout-a", session: "/s/x_e.jsonl", state: "reported", report: "<<< the text of subagent scout-a\n| done\n>>>" }),
	]);
	assert.doesNotMatch(text, /subagent_resume \{/);
	assert.match(text, /stopped twice within 10 minutes of a rescue/);
	assert.match(text, /Still running in their panes.*runner \(pane w1:p7\)/);
	assert.match(text, /someone else in pane w2:p3.*doc-fix/);
	assert.match(text, /Continued elsewhere.*old-scout/);
	assert.match(text, /Finished while you were away[\s\S]*\| done/);
});

test("a restored or idle-own run's call says the pane is closed first; the rescue message names the cut", () => {
	const { text } = noticeText([run({ state: "restored", pane: "w1:p4" })]);
	assert.match(text, /The call closes that pane first/);
	const m = rescueMessage("its pi is gone", "the tool call `bash` got no result");
	assert.match(m, /^Straw Boss: your run stopped before it reported \(its pi is gone\)/);
	assert.match(m, /Your last turn was cut: the tool call `bash` got no result/);
	assert.match(m, /check before you start another/);
	assert.deepEqual(JSON.parse(resumeCall(run({ item: "t_X", autoExit: false }), "m")), { sessionPath: "/s/x_0accb6d1.jsonl", name: "api-worker", item: "t_X", autoExit: false, message: "m" });
});

test("the closed-out row: offered to the reopened main or the named adopter without two looks, its cancel no end and its park entry no park; to nobody else", () => {
	const gone = { seen: { first: NOW, looks: 0 }, handled: "closed-out" };
	assert.equal(state({ ...gone, closedOut: "mine", ended: "closeout" }), "straggler");
	assert.equal(classifyRun(base({ ...gone, closedOut: "mine", ended: "closeout" })).closedOut, true);
	assert.equal(state({ ...gone, closedOut: "mine", parked: true }), "parked", "a park record the caller counts holds it (SR-F010: the reopened main's own; an adopter's caller does not count the closed main's)");
	assert.equal(state({ ...gone, closedOut: "mine", ended: "own" }), "ended", "its own report is an end");
	assert.equal(state({ ...gone, closedOut: "other", ended: "closeout" }), "handled", "a third session");
	assert.equal(state({ ...gone, closedOut: "other" }), "handled");
	assert.equal(state({ ...gone, closedOut: "mine", panes: [{ pane: "w2:p3", shape: "plain", status: "idle" }] }), "foreign", "a pane started by hand stays foreign");
});

test("a foreign pane is never offered for adoption, whatever its state or idle time", () => {
	for (const status of ["idle", "done", "working", undefined]) for (const closedOut of [undefined, "mine" as const]) {
		const v = classifyRun(base({ closedOut, handled: closedOut ? "closed-out" : undefined, seen: { first: 0, looks: 9 }, panes: [{ pane: "w2:p3", shape: "plain", status, terminal: "t9" }] }));
		assert.equal(v.state, "foreign");
		assert.equal(v.adopt, undefined);
	}
});

test("live-2: a run that ended by a wrap-up or a handover is a normal end, never offered", () => {
	assert.equal(state({ normalEnd: true }), "ended");
	assert.equal(state({ normalEnd: true, surface: "w:p1", noted: { pane: "w:p1", terminal: "t1" }, panes: [{ pane: "w:p1", terminal: "t2", shape: "plain", status: "idle" }] }), "ended");
});

test("recheck-1: a run whose pi shut down is no running run, however fresh its activity file", () => {
	assert.equal(state({ activityMs: NOW - 10_000, shutdown: true }), "straggler");
	assert.equal(state({ activityMs: NOW - 10_000, shutdown: true, seen: { first: NOW, looks: 0 } }), "confirming");
	assert.equal(state({ activityMs: NOW - 10_000, shutdown: true, panes: [{ pane: "w:p1", shape: "script", status: "working" }], interactive: true }), "running", "a pane that runs it still counts");
});

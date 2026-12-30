import assert from "node:assert/strict";
import { test } from "node:test";
import { ASK_BUSY_MS, type ReloadFacts, reloadGate, REQUEST_TRIES, SLOTS, SLOTS_RED, STARTER_REFUSED, starterGate, targetGate, TYPE_IDLE_MS } from "../src/server/reloadgate.ts";

// The reload pass's one gate (src/server/reloadgate.ts, docs/specs/2026-12-09-command-center.md §5, Guards): each guard is pinned alone here, a case in which only it says no, and the order in which they are asked.

/** A target every guard lets through, by the in-process path. */
const ok = (over: Partial<ReloadFacts> = {}): ReloadFacts => ({
	status: "idle", idleMs: 10 * 60_000, workingMs: 0, askedMs: undefined, awaits: false, focused: false, bridge: "reload", subagents: 0, monitors: 0, loops: false, armed: false, editor: "empty", train: false, trainsRun: false, hold: false, red: false, inFlight: 0, starterLast: false, unanswered: 0, pastDeadline: false, ...over,
});

test("targetGate: mains, chatters and trains on this computer are targets; subagents, tower runs, the head, other panes and a teammate's device never are", () => {
	for (const role of ["main", "member", "train"]) assert.deepEqual(targetGate({ role, remote: false }, true), { in: true }, role);
	for (const fact of [{ role: "train" }, { role: "main", duty: "integrator" }, { role: "main", acceptance: true }]) {
		assert.equal(targetGate({ ...fact, remote: false }).in, false);
		assert.equal(targetGate({ ...fact, remote: false }, true).in, true);
	}
	for (const role of ["subagent", "tower", "head", "run", "ally", "outside"]) assert.equal(targetGate({ role, remote: false }).in, false, role);
	assert.equal(targetGate({ role: "main", remote: true }).in, false, "a teammate's device");
});

test("starterGate: until C1 only the boss and a standing main of this computer start a pass (boss 2026-12-09, 「只有我和常駐值勤 main（建議）」)", () => {
	const seen = [{ session: "std", role: "main", duty: "standing", remote: false }, { session: "co", role: "main", duty: "coordinator", remote: false }, { session: "plain", role: "main", remote: false }, { session: "chat", role: "member", remote: false }, { session: "tw", role: "tower", duty: "standing", remote: false }, { session: "far", role: "main", duty: "standing", remote: true }];
	assert.equal(starterGate({ kind: "boss" }, seen), undefined);
	assert.equal(starterGate({ kind: "boss", session: "chat" }, seen), undefined, "the boss's own /boss reload, typed in any pane");
	assert.equal(starterGate({ kind: "server" }, seen), STARTER_REFUSED);
	assert.doesNotMatch(STARTER_REFUSED, /server starts/);
	assert.equal(starterGate({ kind: "command", session: "std" }, seen), undefined);
	for (const session of ["co", "plain", "chat", "tw", "far", "nobody"]) assert.equal(starterGate({ kind: "command", session }, seen), STARTER_REFUSED, session);
	assert.match(STARTER_REFUSED, /ask the standing main on this computer/);
	assert.match(STARTER_REFUSED, /do not change your kind \(boss_duty\) for this/, "the refusal is no hint to become a standing main (review RR-F002)");
});

test("reloadGate: a target no guard holds is asked in process, and one whose sb has no in-process reload is typed into", () => {
	assert.deepEqual(reloadGate(ok()), { do: "request" });
	assert.deepEqual(reloadGate(ok({ bridge: "older" })), { do: "type" });
	assert.deepEqual(reloadGate(ok({ unanswered: 2 })), { do: "type" }, "two requests with no answer fall back to typing");
	assert.deepEqual(reloadGate(ok({ unanswered: 1 })), { do: "request" });
});

const rows: [string, Partial<ReloadFacts>, string][] = [
	["busy: Herdr shows it working", { status: "working" }, "busy"],
	["busy: Herdr shows it blocked on a dialog", { status: "waiting" }, "busy"],
	["busy: Herdr cannot say", { status: "unknown" }, "busy"],
	["busy: working, not yet long enough to ask the session itself", { status: "working", workingMs: ASK_BUSY_MS - 1 }, "busy"],
	["busy: working for long, but the session said busy or nothing a moment ago", { status: "working", workingMs: 60 * 60_000, askedMs: ASK_BUSY_MS - 1 }, "busy"],
	["busy: working for long, but its sb has no in-process reload to ask", { status: "working", workingMs: 60 * 60_000, bridge: "older" }, "busy"],
	["busy: working for long, but no bridge is bound", { status: "working", workingMs: 60 * 60_000, bridge: "none", monitors: undefined }, "busy"],
	["busy: working for long, with a place in a queue", { status: "working", workingMs: 60 * 60_000, awaits: true }, "busy"],
	["busy: blocked on a dialog for long: its bridge may not know the dialog, so it is not asked", { status: "waiting", workingMs: 60 * 60_000 }, "busy"],
	["busy: commanding, with a place in a queue or a fired wake", { status: "commanding", awaits: true }, "busy"],
	["busy: commanding, but the session said busy or nothing a moment ago", { status: "commanding", askedMs: ASK_BUSY_MS - 1 }, "busy"],
	["busy: commanding, but its sb has no in-process reload to ask", { status: "commanding", bridge: "older" }, "busy"],
	["commanding over live subagents", { status: "commanding", subagents: 1 }, "subagents"],
	["commanding over a monitor that a reload stops", { status: "commanding", monitors: 1 }, "monitor"],
	["commanding beside a loop that a reload stops", { status: "commanding", loops: true }, "loop"],
	["working for long over live subagents", { status: "working", workingMs: ASK_BUSY_MS, subagents: 1 }, "subagents"],
	["live subagents", { subagents: 1 }, "subagents"],
	["a running monitor", { monitors: 1 }, "monitor"],
	["an active loop (pi-loop-monitor's file), which the typing path reads from outside too", { bridge: "older", loops: true }, "loop"],
	["no bridge: its monitors cannot be read from outside (a bridge comes back after a server restart)", { bridge: "none", monitors: undefined }, "unknown"],
	["a bridge whose monitors cannot be read", { monitors: undefined }, "unknown"],
	["a train session while a train step runs and no hold", { train: true, trainsRun: true }, "train"],
	["three reloads in flight", { inFlight: SLOTS }, "slots"],
	["one reload in flight at red", { red: true, inFlight: SLOTS_RED }, "red"],
	["typing: the editor has text", { bridge: "older", editor: "text" }, "editor"],
	["typing: the editor cannot be read", { bridge: "older", editor: "unknown" }, "editor"],
	["typing: a focused pane idle under 2 minutes", { bridge: "older", focused: true, idleMs: TYPE_IDLE_MS - 1 }, "focused"],
];
test("reloadGate: each guard alone makes the target wait, with its reason", () => {
	for (const [name, over, why] of rows) assert.deepEqual(reloadGate(ok(over)), { do: "wait", why }, name);
});

test("reloadGate: the starter waits while others are left, past the deadline too (the others end by then: each is skipped or seen through)", () => {
	assert.deepEqual(reloadGate(ok({ starterLast: true })), { do: "wait", why: "starter" });
	assert.deepEqual(reloadGate(ok({ starterLast: true, pastDeadline: true })), { do: "wait", why: "starter" });
	assert.deepEqual(reloadGate(ok({ pastDeadline: true, status: "working" })), { do: "skip", why: "busy" }, "a starter with nobody left is judged like any target");
});

test("reloadGate: past the deadline a wait becomes a skip with the reason it waited for", () => {
	for (const [name, over, why] of rows) assert.deepEqual(reloadGate(ok({ ...over, pastDeadline: true })), { do: "skip", why }, name);
	assert.deepEqual(reloadGate(ok({ pastDeadline: true })), { do: "request" }, "a target nothing holds is still asked at the deadline");
});

test("reloadGate: what lets a target through", () => {
	assert.deepEqual(reloadGate(ok({ monitors: 2, armed: true })), { do: "request" }, "--include-armed");
	assert.deepEqual(reloadGate(ok({ bridge: "older", loops: true, armed: true })), { do: "type" }, "--include-armed with a loop");
	assert.deepEqual(reloadGate(ok({ train: true, trainsRun: true, hold: true })), { do: "request" }, "a train inside a maintenance hold");
	assert.deepEqual(reloadGate(ok({ trainsRun: true })), { do: "request" }, "a main that is no train or integrator while a train runs");
	assert.deepEqual(reloadGate(ok({ status: "done" })), { do: "request" }, "Herdr's done is idle");
	assert.deepEqual(reloadGate(ok({ inFlight: SLOTS - 1 })), { do: "request" });
	assert.deepEqual(reloadGate(ok({ bridge: "older", focused: true, idleMs: TYPE_IDLE_MS })), { do: "type" }, "a focused pane with an empty editor, idle 2 minutes");
	assert.deepEqual(reloadGate(ok({ bridge: "older", idleMs: 0 })), { do: "type" }, "any idle pane that is not focused, with an empty editor (Q7)");
});

test("reloadGate: a session whose mark is not idle is asked itself: at once while it commands, after some minutes when it shows as working", () => {
	assert.deepEqual(reloadGate(ok({ status: "commanding" })), { do: "request" }, "at rest beside monitors that go on over a reload");
	assert.deepEqual(reloadGate(ok({ status: "commanding", monitors: 1, armed: true })), { do: "request" }, "--include-armed");
	assert.deepEqual(reloadGate(ok({ status: "commanding", askedMs: ASK_BUSY_MS })), { do: "request" }, "asked again");
	assert.deepEqual(reloadGate(ok({ status: "working", workingMs: ASK_BUSY_MS })), { do: "request" });
	assert.deepEqual(reloadGate(ok({ status: "working", workingMs: 60 * 60_000, askedMs: ASK_BUSY_MS })), { do: "request" }, "asked again");
});

test("reloadGate: only an idle mark lets the pass type, whatever the session says or does not say", () => {
	for (const status of ["working", "commanding", "waiting", "unknown", "error"]) for (const bridge of ["reload", "older", "none"] as const) for (const unanswered of [0, 1, REQUEST_TRIES, 9]) for (const askedMs of [undefined, 0, 60 * 60_000]) for (const pastDeadline of [false, true])
		assert.notEqual(reloadGate(ok({ status, bridge, unanswered, askedMs, pastDeadline, workingMs: 60 * 60_000 })).do, "type", `${status} ${bridge} ${unanswered} ${askedMs}`);
	assert.deepEqual(reloadGate(ok({ status: "commanding", unanswered: REQUEST_TRIES })), { do: "wait", why: "busy" });
});

test("reloadGate: the guards are asked in order (busy, subagents, monitor, train, load, typing)", () => {
	const all = ok({ status: "working", subagents: 1, monitors: 1, train: true, trainsRun: true, inFlight: SLOTS, bridge: "older", editor: "text", starterLast: true });
	assert.deepEqual(reloadGate(all), { do: "wait", why: "starter" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false }), { do: "wait", why: "busy" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false, status: "idle" }), { do: "wait", why: "subagents" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false, status: "idle", subagents: 0 }), { do: "wait", why: "monitor" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false, status: "idle", subagents: 0, monitors: 0 }), { do: "wait", why: "train" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false, status: "idle", subagents: 0, monitors: 0, trainsRun: false }), { do: "wait", why: "slots" });
	assert.deepEqual(reloadGate({ ...all, starterLast: false, status: "idle", subagents: 0, monitors: 0, trainsRun: false, inFlight: 0 }), { do: "wait", why: "editor" });
});

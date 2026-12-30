import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createReloadPasses, DEADLINE_MS, endLine, type Seen, type Starter, TYPED_LOOKS } from "../src/server/reloadpass.ts";
import { ASK_BUSY_MS, REQUEST_TRIES, TYPE_IDLE_MS } from "../src/server/reloadgate.ts";

// The reload pass (src/server/reloadpass.ts, docs/specs/2026-12-09-command-center.md §5, slice C6): a world of sessions as a look sees them, the in-process answers and the typing faked, the clock owned.

const MIN = 60_000;
const unit = (session: string, over: Partial<Seen> = {}): Seen => ({ session, name: session, role: "main", pane: `p-${session}`, remote: false, status: "idle", focused: false, subagents: 0, monitors: 0, loops: false, bridge: { id: `b-${session}-1`, reload: true, version: "1.0.0", start: "startup" }, ...over });

function world(seen: Seen[]) {
	const w = {
		t: 1_000_000_000, disk: "2.0.0", seen, red: false, trains: false, hold: false, gap: undefined as string | undefined, handed: new Map<string, string>(),
		requests: [] as { session: string; note?: string; noteOnly?: true }[], typed: [] as string[], logs: [] as string[],
		answers: new Map<string, { accepted: boolean; reason?: string } | undefined>(), during: undefined as ((session: string) => void) | undefined, editors: new Map<string, "empty" | "text" | "unknown">(),
		dir: mkdtempSync(join(tmpdir(), "sb-reload-")), shown: new Map<string, string | Error>(), read: [] as string[],
	};
	const make = (versionChanged = false) => createReloadPasses({
		successor: (id) => w.handed.get(id), versionChanged, dir: w.dir, now: () => w.t, log: (event, facts) => w.logs.push(`${event} ${JSON.stringify(facts)}`), look: async () => structuredClone(w.seen),
		request: async (session, ask) => (w.requests.push({ session, ...(ask.note ? { note: ask.note } : {}), ...(ask.noteOnly ? { noteOnly: true as const } : {}) }), await Promise.resolve(), ask.noteOnly ? undefined : w.during?.(session), ask.noteOnly ? { accepted: false, reason: "note" } : w.answers.has(session) ? w.answers.get(session) : { accepted: true }),
		editor: async (session) => w.editors.get(session) ?? "empty", type: async (pane) => (w.typed.push(pane), await Promise.resolve(), w.during?.(pane)), red: () => w.red, trainsRun: () => w.trains, hold: () => w.hold, gap: () => w.gap, version: () => w.disk, every: () => () => {},
		loadError: async (pane) => { w.read.push(pane); const x = w.shown.get(pane); if (x instanceof Error) throw x; await Promise.resolve(); w.during?.(`read ${pane}`); return x; },
	});
	const passes = make();
	/** The session's sb came back from a reload: a new bridge whose start says so. */
	const reloaded = (session: string, pass?: string, start = "reload") => {
		const s = w.seen.find((x) => x.session === session)!;
		s.bridge = { id: `b-${session}-${Math.random()}`, reload: true, version: "2.0.0", start, ...(pass ? { reloaded: { pass, from: s.bridge?.version ?? "?" } } : {}) };
	};
	const asked = () => w.requests.filter((r) => !r.noteOnly).map((r) => r.session);
	return { w, passes, make, reloaded, asked };
}
const boss: Starter = { kind: "boss" };
const settle = async (passes: { step(): Promise<void> }) => { await passes.step(); };

test("a working pane, a session with live subagents, and one with a running monitor are not reloaded; at the deadline each is skipped with the reason it waited for", async () => {
	const { w, passes, asked } = world([unit("busy", { status: "working" }), unit("kids", { subagents: 2 }), unit("armed", { monitors: 1 })]);
	w.answers.set("busy", { accepted: false, reason: "busy" }); // its turn does run
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	assert.deepEqual(asked(), [], "nothing asked");
	assert.deepEqual(pass.targets.map((t) => [t.name, t.state, t.why]), [["busy", "waiting", "busy"], ["kids", "waiting", "subagents"], ["armed", "waiting", "monitor"]]);
	w.t += DEADLINE_MS;
	await settle(passes);
	const ended = passes.status(pass.id)!;
	assert.equal(ended.outcome, "done");
	assert.deepEqual(ended.targets.map((t) => [t.name, t.state, t.why]), [["busy", "skipped", "busy"], ["kids", "skipped", "subagents"], ["armed", "skipped", "monitor"]]);
	assert.equal(endLine(ended), `reload ${pass.id} ended · 0 reloaded · 0 typed · 3 skipped (busy: busy; kids: subagents; armed: monitor) · 0 failed`);
	assert.deepEqual(w.typed, [], "nothing typed");
});

test("a session at rest beside monitors that go on over a reload (the net's mark commanding) is reloaded; one with a place in a queue waits", async () => {
	const { w, passes, asked, reloaded } = world([unit("watches", { status: "commanding" }), unit("queued", { status: "commanding", awaits: true })]);
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	assert.deepEqual(asked(), ["watches"]);
	reloaded("watches", pass.id);
	await settle(passes);
	assert.deepEqual(pass.targets.map((t) => [t.name, t.state, t.why, t.how]), [["watches", "reloaded", undefined, "process"], ["queued", "waiting", "busy", undefined]]);
	assert.deepEqual(w.typed, []);
});

test("an idle session that Herdr calls working for ever is asked after some minutes, and its yes reloads it; one that says busy is not, and is asked again only after the same time", async () => {
	const { w, passes, asked, reloaded } = world([unit("stuck", { status: "working" }), unit("works", { status: "working" })]);
	w.answers.set("works", { accepted: false, reason: "busy" });
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	w.t += ASK_BUSY_MS - 1;
	await settle(passes);
	assert.deepEqual(asked(), [], "the time alone reloads nobody, and too short a time asks nobody");
	w.t += 1;
	await settle(passes);
	assert.deepEqual(asked(), ["stuck", "works"]);
	assert.deepEqual(pass.targets.map((t) => [t.name, t.state, t.why]), [["stuck", "requested", undefined], ["works", "waiting", "busy"]]);
	reloaded("stuck", pass.id);
	w.t += ASK_BUSY_MS - 1;
	await settle(passes);
	assert.deepEqual([pass.targets[0]!.state, asked().length], ["reloaded", 2], "a busy session is left alone meanwhile");
	w.t += 1;
	await settle(passes);
	assert.deepEqual(asked(), ["stuck", "works", "works"]);
	// A turn that ends starts the minutes over.
	w.seen[1]!.subagents = 1;
	w.seen[1]!.status = "idle";
	await settle(passes);
	Object.assign(w.seen[1]!, { status: "working", subagents: 0 });
	w.t += ASK_BUSY_MS;
	await settle(passes);
	assert.equal(asked().length, 3);
	assert.deepEqual(w.typed, []);
});

test("a session called working whose sb does not answer stays busy: it is never typed into, and its silence does not count once it is idle", async () => {
	const { w, passes, asked } = world([unit("mute", { status: "working" })]);
	w.answers.set("mute", undefined);
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	for (let i = 0; i < REQUEST_TRIES + 1; i++) {
		w.t += ASK_BUSY_MS;
		await settle(passes);
		await settle(passes);
	}
	assert.deepEqual([asked().length, w.typed, pass.targets[0]!.why], [REQUEST_TRIES + 1, [], "busy"]);
	w.seen[0]!.status = "idle";
	await settle(passes);
	assert.deepEqual([asked().length, w.typed], [REQUEST_TRIES + 2, []], "an idle session is asked twice before anything is typed, as before");
	w.seen[0]!.status = "working";
	w.t += DEADLINE_MS;
	await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.map((t) => [t.state, t.why]), [["skipped", "busy"]]);
	assert.deepEqual(w.typed, []);
});

test("nobody is asked to load a package that is not whole on disk; the pass goes on once it is", async () => {
	const { w, passes, asked } = world([unit("a")]);
	w.gap = "dist/gui";
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	assert.deepEqual([asked(), pass.targets[0]!.why], [[], "package"]);
	w.gap = undefined;
	await settle(passes);
	assert.deepEqual(asked(), ["a"]);
	const late = world([unit("b")]);
	late.w.gap = "dist/gui";
	const { pass: over } = await late.passes.start({ starter: boss });
	await settle(late.passes);
	late.w.t += DEADLINE_MS;
	await settle(late.passes);
	assert.deepEqual(late.passes.status(over.id)!.targets.map((t) => [t.state, t.why]), [["skipped", "package"]], "the deadline ends it");
});

test("a manual pass keeps its targets, results and deadline across an install, even with old discovery fields", async () => {
	const { passes, w, asked, make, reloaded } = world([unit("done"), unit("late", { bridge: undefined }), unit("held", { status: "working" }), unit("outside")]);
	const { pass } = await passes.start({ starter: boss, sessions: ["done", "late", "held"], armed: true, deadlineMs: MIN });
	await settle(passes);
	reloaded("done", pass.id);
	await settle(passes);
	passes.stop();
	writeFileSync(join(w.dir, "r1.json"), JSON.stringify({ ...pass, discover: "2.0.0" }));
	w.disk = "3.0.0";
	const again = make(true);
	await settle(again);
	assert.deepEqual(again.status()!.targets.map(t => t.session), ["done", "late", "held"]);
	assert.equal(again.status()!.deadline, pass.deadline);
	reloaded("late");
	w.seen[1]!.bridge!.version = w.disk;
	w.t += MIN;
	await settle(again);
	assert.deepEqual(asked(), ["done"]);
	assert.deepEqual(again.status()!.targets.map(t => [t.state, t.to]), [["reloaded", "2.0.0"], ["reloaded", w.disk], ["skipped", undefined]]);
});

test("a restarted pass refuses different options without changing targets; identical selectors may join", async () => {
	const { passes, make } = world([unit("busy", { status: "working" }), unit("api")]);
	const ask = { starter: boss, sessions: ["busy", "missing"], why: "settings" };
	await passes.start(ask);
	await settle(passes);
	passes.stop();
	const again = make();
	for (const change of [{ stale: true }, { armed: true }, { why: "install" }, { deadlineMs: MIN }, { sessions: ["api"] }, { except: ["api"] }]) {
		await assert.rejects(again.start({ ...ask, ...change }), /r1.*reload status r1.*reload cancel r1/);
	}
	const joined = await again.start({ ...ask, sessions: ["missing", "busy"] });
	assert.equal(joined.joined, true);
	assert.deepEqual(joined.pass.targets.map(t => t.session), ["busy"]);
	assert.deepEqual(joined.pass.unmatched, ["missing"]);
});

test("sessions a settings join adds to an --include-armed pass still wait for their monitors", async () => {
	const { passes, asked } = world([unit("busy", { status: "working" }), unit("mon", { monitors: 1 })]);
	await passes.start({ starter: boss, armed: true, sessions: ["busy"] });
	assert.equal((await passes.start({ starter: boss, settingsSessions: ["mon"] })).joined, true);
	await settle(passes);
	assert.deepEqual(asked(), []);
});

test("only an explicit join reloads completed sessions still on the old version, once each", async () => {
	const { passes, make, asked, reloaded, w } = world([unit("api"), unit("web"), unit("current"), unit("busy", { status: "working" })]);
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	for (const name of ["api", "web", "current"]) reloaded(name);
	await settle(passes);
	passes.stop();
	w.disk = "3.0.0";
	w.seen[2]!.bridge!.version = w.disk;
	w.requests.length = 0;
	const again = make(true);
	await settle(again);
	assert.deepEqual(asked(), []);
	assert.equal((await again.start({ starter: boss })).added, 2);
	await settle(again);
	assert.equal((await again.start({ starter: boss })).added, 0);
	assert.deepEqual(asked().sort(), ["api", "web"]);
	assert.equal(again.status()?.deadline, pass.deadline);
});

test("a manual pass saved before selectors were persisted keeps its named integrator", async () => {
	const { w, make, asked } = world([unit("driver", { duty: "integrator" })]);
	writeFileSync(join(w.dir, "r1.json"), JSON.stringify({ id: "r1", starter: boss, started: w.t, deadline: w.t + MIN, armed: false, stale: false,
		targets: [{ session: "driver", name: "driver", state: "waiting" }] }));
	await settle(make());
	assert.deepEqual(asked(), ["driver"]);
});

test("a legacy automatic pass remains readable but cannot reload a session or discover another one", async () => {
	const { make, w, asked } = world([unit("old"), unit("outside")]);
	writeFileSync(join(w.dir, "r1.json"), JSON.stringify({ id: "r1", starter: { kind: "server" }, discover: w.disk, started: w.t, deadline: w.t + MIN, armed: false, stale: false,
		targets: [{ session: "old", name: "old", install: true, state: "waiting" }] }));
	const again = make();
	await settle(again);
	assert.deepEqual(asked(), []);
	assert.equal(again.status("r1")?.outcome, "cancelled");
	assert.equal((await again.start({ starter: boss, sessions: ["outside"] })).pass.id, "r2");
});

for (const how of ["requested", "typed"]) test(`a ${how} reload in flight across an install waits for the bridge and retries only an old return`, async () => {
	const { passes, make, asked, reloaded, w } = world([unit("old"), unit("current"), unit("outside")]);
	if (how === "typed") for (const s of w.seen) s.bridge!.reload = false;
	const { pass } = await passes.start({ starter: boss, sessions: ["old", "current"] });
	await settle(passes);
	passes.stop();
	w.disk = "3.0.0";
	const again = make(true);
	await settle(again);
	assert.deepEqual(again.status()!.targets.map(t => t.state), [how, how]);
	reloaded("old");
	reloaded("current");
	w.seen[1]!.bridge!.version = w.disk;
	await settle(again);
	assert.deepEqual(asked(), how === "typed" ? ["old"] : ["old", "current", "old"]);
	assert.deepEqual(w.typed, how === "typed" ? ["p-old", "p-current"] : []);
	reloaded("old");
	w.seen[0]!.bridge!.version = w.disk;
	await settle(again);
	assert.equal(again.status()!.deadline, pass.deadline);
	assert.deepEqual(again.status()!.targets.map(t => [t.state, t.to]), Array(2).fill(["reloaded", w.disk]));
});

test("a newer bridge satisfies the install, whether waiting or in flight; unknown still fails after retry", async () => {
	const { passes, make, w, reloaded, asked } = world([unit("new"), unit("waiting", { status: "working" }), unit("unknown")]);
	await passes.start({ starter: boss });
	await settle(passes);
	passes.stop();
	w.disk = "0.199.1";
	const again = make(true);
	for (const u of w.seen) { reloaded(u.session); u.bridge!.version = "0.199.2"; }
	delete w.seen[2]!.bridge!.version;
	await settle(again);
	reloaded("unknown");
	delete w.seen[2]!.bridge!.version;
	await settle(again);
	assert.deepEqual(asked(), ["new", "unknown", "unknown"]);
	assert.deepEqual(again.status()!.targets.map(t => [t.state, t.to]), [["reloaded", "0.199.2"], ["reloaded", "0.199.2"], ["failed", undefined]]);
});

test("a retry that still loads the old version fails instead of reporting success or retrying forever", async () => {
	const { w, passes, make, asked, reloaded } = world([unit("old")]);
	await passes.start({ starter: boss });
	await settle(passes);
	passes.stop();
	w.disk = "3.0.0";
	const again = make(true);
	for (let attempt = 0; attempt < 2; attempt++) {
		reloaded("old");
		await settle(again);
	}
	assert.deepEqual(asked(), ["old", "old"]);
	assert.equal(again.status()?.targets[0]?.state, "failed");
	assert.match(again.status()?.targets[0]?.why ?? "", /2\.0\.0.*3\.0\.0/);
});

test("--include-armed reloads a session whose monitor runs", async () => {
	const { passes, asked } = world([unit("armed", { monitors: 1 })]);
	await passes.start({ starter: boss, armed: true });
	await settle(passes);
	assert.deepEqual(asked(), ["armed"]);
});

test("an editor with text holds the in-process path and is never typed into, however often the session says so", async () => {
	const { w, passes, asked } = world([unit("draft")]);
	w.answers.set("draft", { accepted: false, reason: "editor" });
	const { pass } = await passes.start({ starter: boss });
	for (let i = 0; i < 5; i++) await settle(passes);
	assert.deepEqual(asked(), ["draft", "draft", "draft", "draft", "draft"]);
	assert.deepEqual(w.typed, []);
	w.t += DEADLINE_MS;
	await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.map((t) => [t.state, t.why]), [["skipped", "editor"]]);
	assert.deepEqual(w.typed, []);
});

test("the session that started the pass goes last, told the others' result first", async () => {
	const { passes, reloaded, asked, w } = world([unit("me", { duty: "standing" }), unit("a"), unit("b")]);
	const { pass } = await passes.start({ starter: { kind: "command", session: "me" } });
	await settle(passes);
	assert.deepEqual(asked(), ["a", "b"], "the starter waits for the others");
	assert.equal(pass.targets.find((t) => t.name === "me")!.why, "starter");
	reloaded("a", pass.id);
	reloaded("b", pass.id);
	await settle(passes);
	assert.deepEqual(asked(), ["a", "b", "me"]);
	assert.match(w.requests.at(-1)!.note ?? "", /^reload r1 ended · 2 reloaded/);
	reloaded("me", pass.id);
	await settle(passes);
	const ended = passes.status(pass.id)!;
	assert.equal(ended.outcome, "done");
	assert.deepEqual(ended.targets.map((t) => [t.name, t.state, t.how, t.from, t.to]), [["me", "reloaded", "process", "1.0.0", "2.0.0"], ["a", "reloaded", "process", "1.0.0", "2.0.0"], ["b", "reloaded", "process", "1.0.0", "2.0.0"]]);
	assert.equal(w.requests.filter((r) => r.noteOnly).length, 0, "a starter that reloaded was told before, not again");
});

test("a coordinator, a chatter or an unknown session that asks is refused and nothing starts; a standing main starts it", async () => {
	const { passes, w } = world([unit("co", { duty: "coordinator" }), unit("chat", { role: "member" }), unit("std", { duty: "standing" })]);
	for (const session of ["co", "chat", "gone"]) await assert.rejects(passes.start({ starter: { kind: "command", session } }), /ask the standing main on this computer/, session);
	assert.equal(passes.status(), undefined, "no pass was written");
	assert.deepEqual(w.requests, []);
	assert.equal((await passes.start({ starter: { kind: "command", session: "std" } })).pass.id, "r1");
});

test("at the deadline the starter keeps waiting while another is still reloading, and goes once that one is seen through", async () => {
	const { w, passes, reloaded, asked } = world([unit("me", { duty: "standing" }), unit("a")]);
	const { pass } = await passes.start({ starter: { kind: "command", session: "me" } });
	await settle(passes);
	assert.deepEqual(asked(), ["a"]);
	w.t += DEADLINE_MS;
	await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.map((t) => [t.name, t.state, t.why]), [["me", "waiting", "starter"], ["a", "requested", undefined]]);
	reloaded("a", pass.id);
	await settle(passes);
	assert.deepEqual(asked(), ["a", "me"]);
});

test("a starter that was not reloaded is told the result at the end, as a note", async () => {
	const { passes, reloaded, w } = world([unit("me", { status: "working" }), unit("a")]);
	w.answers.set("me", { accepted: false, reason: "busy" });
	const { pass } = await passes.start({ starter: { kind: "boss", session: "me" } });
	await settle(passes);
	reloaded("a", pass.id);
	w.t += DEADLINE_MS;
	await settle(passes);
	assert.deepEqual(w.requests.filter((r) => r.noteOnly).map((r) => r.session), ["me"]);
	assert.match(w.requests.at(-1)!.note!, /1 reloaded · 0 typed · 1 skipped \(me: busy\)/);
});

test("at most 3 reloads at a time, and 1 at red; the oldest bundle first", async () => {
	const s = [unit("a", { bridge: { id: "ba", reload: true, version: "1.2.0" } }), unit("b", { bridge: { id: "bb", reload: true, version: "1.0.0" } }), unit("c"), unit("d", { bridge: { id: "bd", reload: true, version: "0.9.0" } }), unit("e")];
	const one = world(structuredClone(s));
	await one.passes.start({ starter: boss });
	await settle(one.passes);
	assert.deepEqual(one.asked(), ["d", "b", "c"], "three, oldest first");
	one.reloaded("d");
	await settle(one.passes);
	assert.deepEqual(one.asked(), ["d", "b", "c", "e"], "a slot freed by a reload is taken");
	const red = world(structuredClone(s));
	red.w.red = true;
	await red.passes.start({ starter: boss });
	await settle(red.passes);
	assert.deepEqual(red.asked(), ["d"]);
	assert.equal(red.passes.status()!.targets.find((t) => t.name === "a")!.why, "red");
});

test("a train with a running step waits outside a maintenance hold and is skipped at the deadline; inside a hold it is reloaded; an integrator too", async () => {
	const { w, passes, asked } = world([unit("car", { role: "train" }), unit("integ", { duty: "integrator" }), unit("plain")]);
	w.trains = true;
	const { pass } = await passes.start({ starter: boss, sessions: ["car", "integ", "plain"] });
	await settle(passes);
	assert.deepEqual(asked(), ["plain"]);
	w.t += DEADLINE_MS;
	await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.filter((t) => t.name !== "plain").map((t) => [t.name, t.state, t.why]), [["car", "skipped", "train"], ["integ", "skipped", "train"]]);
	const held = world([unit("car", { role: "train" })]);
	[held.w.trains, held.w.hold] = [true, true];
	await held.passes.start({ starter: boss, sessions: ["car"] });
	await settle(held.passes);
	assert.deepEqual(held.asked(), ["car"]);
});

test("typing: any idle pane whose editor reads empty is typed into, a focused one after 2 minutes idle, never one with text", async () => {
	const older = { id: "old", reload: false, version: "0.150.2" };
	const { w, passes, reloaded } = world([unit("away", { bridge: { ...older, id: "o1" } }), unit("here", { focused: true, bridge: { ...older, id: "o2" } }), unit("draft", { focused: true, bridge: { ...older, id: "o3" } })]);
	w.editors.set("draft", "text");
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	assert.deepEqual(w.typed, ["p-away"], "an unfocused idle pane at once");
	assert.deepEqual(pass.targets.map((t) => [t.name, t.state, t.why]), [["away", "typed", undefined], ["here", "waiting", "focused"], ["draft", "waiting", "editor"]]);
	w.t += TYPE_IDLE_MS;
	await settle(passes);
	assert.deepEqual(w.typed, ["p-away", "p-here"], "the focused pane after 2 minutes idle");
	reloaded("away");
	reloaded("here");
	w.t += DEADLINE_MS;
	await settle(passes);
	const ended = passes.status(pass.id)!;
	assert.deepEqual(ended.targets.map((t) => [t.name, t.state, t.how ?? t.why]), [["away", "reloaded", "typed"], ["here", "reloaded", "typed"], ["draft", "skipped", "editor"]]);
	assert.match(endLine(ended), /0 reloaded · 2 typed \(away: sb 0\.150\.2 → 2\.0\.0; here: sb 0\.150\.2 → 2\.0\.0\)/);
});

test("a session whose sb did not answer twice is typed into", async () => {
	const { w, passes } = world([unit("mute")]);
	w.answers.set("mute", undefined);
	await passes.start({ starter: boss });
	await settle(passes);
	await settle(passes);
	assert.deepEqual(w.typed, []);
	await settle(passes);
	assert.deepEqual(w.typed, ["p-mute"]);
});

test("a typed reload with no start of reason reload is failed; a new start of another reason does not count", async () => {
	const { passes, reloaded, w } = world([unit("old", { bridge: { id: "o", reload: false } })]);
	const { pass } = await passes.start({ starter: boss });
	await settle(passes);
	assert.deepEqual(w.typed, ["p-old"]);
	reloaded("old", undefined, "new");
	for (let i = 0; i <= TYPED_LOOKS; i++) await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.map((t) => [t.state, t.why]), [["failed", "no reload seen"]]);
});

test("no reload seen names the load error its pane shows, when there is one; a pane that cannot be read leaves the plain reason", async () => {
	const old = { bridge: { id: "o", reload: false } };
	const { w, passes } = world([unit("broken", old), unit("silent", old), unit("gone", old)]);
	w.shown.set("p-broken", "Failed to load extension: Cannot find module './x.ts'");
	w.shown.set("p-gone", new Error("herdr timed out"));
	const { pass } = await passes.start({ starter: boss });
	for (let i = 0; i <= TYPED_LOOKS; i++) await settle(passes);
	assert.deepEqual(w.read, [], "no pane is read while the reload may still come");
	await settle(passes);
	assert.deepEqual(passes.status(pass.id)!.targets.map((t) => [t.name, t.state, t.why]), [
		["broken", "failed", "no reload seen; its pane shows: Failed to load extension: Cannot find module './x.ts'"], ["silent", "failed", "no reload seen"], ["gone", "failed", "no reload seen"]]);
	const cut = world([unit("a", old)]);
	const { pass: p } = await cut.passes.start({ starter: boss });
	for (let i = 0; i <= TYPED_LOOKS; i++) await settle(cut.passes);
	cut.w.during = () => void cut.passes.cancel(p.id);
	await settle(cut.passes);
	assert.deepEqual([cut.passes.status(p.id)!.outcome, cut.passes.status(p.id)!.targets[0]!.state], ["cancelled", "typed"], "a cancel during the read: the look writes nothing more");
});

test("tower runs, the head, subagents, other panes and a teammate's units are never targets; --stale keeps only the sessions on another sb", async () => {
	const { passes } = world([unit("t", { role: "tower" }), unit("h", { role: "head" }), unit("sub", { role: "subagent" }), unit("x", { role: "outside" }), unit("far", { remote: true }), unit("chat", { role: "member" }), unit("new", { bridge: { id: "n", reload: true, version: "2.0.0" } }), unit("bare", { bridge: undefined })]);
	const { pass } = await passes.start({ starter: boss, stale: true });
	assert.deepEqual(pass.targets.map((t) => t.name), ["chat", "bare"]);
});

test("named sessions: by name, id or id prefix; a name that matches none is listed; a second start joins the running pass", async () => {
	const { passes } = world([unit("api-main-1234"), unit("web"), unit("ops")]);
	const first = await passes.start({ starter: boss, sessions: ["web", "nobody"] });
	assert.deepEqual(first.pass.targets.map((t) => t.name), ["web"]);
	assert.deepEqual(first.pass.unmatched, ["nobody"]);
	const second = await passes.start({ starter: boss, sessions: ["web", "nobody"] });
	assert.equal(second.joined, true);
	assert.equal(second.pass.id, first.pass.id);
	assert.deepEqual(second.pass.targets.map((t) => t.name), ["web"]);
	passes.cancel(first.pass.id);
	assert.deepEqual((await passes.start({ starter: boss, sessions: ["api-", "ops"] })).pass.targets.map(t => t.name), ["api-main-1234", "ops"]);
});

test("a name or id prefix that matches more than one session refuses the start, and nothing is done; an exact name wins over a prefix", async () => {
	const { passes, w } = world([unit("api-1111-aaaa"), unit("api-1111-bbbb"), unit("twin"), { ...unit("twin-2"), name: "twin" }, unit("web"), unit("webhook")]);
	await assert.rejects(passes.start({ starter: boss, sessions: ["web", "api-1111"] }), /^Error: api-1111 names more than one session \(api-1111-aaaa, api-1111-bbbb\); nothing was done$/);
	await assert.rejects(passes.start({ starter: boss, sessions: ["twin"] }), /twin names more than one session/);
	assert.equal(passes.status(), undefined);
	assert.deepEqual(w.requests, []);
	assert.deepEqual((await passes.start({ starter: boss, sessions: ["web"] })).pass.targets.map((t) => t.name), ["web"], "web, not webhook");
	await assert.rejects(passes.start({ starter: boss, sessions: ["api-1111"] }), /reload status r1/, "nor added to a running pass");
	assert.deepEqual(passes.status()!.targets.map((t) => t.name), ["web"]);
});

test("cancel ends the pass and skips what waits; a restarted server takes up a pass that has not ended", async () => {
	const one = world([unit("a", { status: "working" }), unit("b", { status: "working" })]);
	const { pass } = await one.passes.start({ starter: boss });
	await settle(one.passes);
	const again = one.make();
	assert.equal(again.status()?.id, pass.id, "the file is read back");
	assert.equal(again.status()?.ended, undefined);
	assert.deepEqual(again.cancel(pass.id)?.targets.map((t) => [t.state, t.why]), [["skipped", "cancelled"], ["skipped", "cancelled"]]);
	assert.equal(again.status(pass.id)?.outcome, "cancelled");
	const next = await again.start({ starter: boss });
	assert.equal(next.pass.id, "r2");
});

test("a cancel while a look waits on a session ends the look: nothing after it is asked or typed, the cancelled pass keeps its outcome, and a session that took the ask before the cancel is recorded as reloading", async () => {
	for (const path of ["request", "type"] as const) {
		const older = path === "type" ? { bridge: { id: "o", reload: false } } : {};
		const { w, passes, asked } = world([unit("a", older), unit("b", older)]);
		w.during = () => void passes.cancel("r1");
		const { pass } = await passes.start({ starter: boss });
		await settle(passes);
		await settle(passes);
		assert.deepEqual(path === "request" ? asked() : w.typed, path === "request" ? ["a"] : ["p-a"], `${path}: nothing after the cancel`);
		const read = passes.status(pass.id)!;
		assert.equal(read.outcome, "cancelled", path);
		// The session took the ask (or got the keys) before the cancel landed: the record says it will reload, not that it was skipped (review RR-F001).
		assert.deepEqual(read.targets.map((t) => [t.name, t.state, t.why]), [["a", path === "request" ? "requested" : "typed", `${path === "request" ? "accepted" : "typed"} before the cancel, will reload`], ["b", "skipped", "cancelled"]], path);
		assert.equal(w.logs.filter((l) => /^reload-(request|typed|end) /.test(l)).map((l) => l.split(" ")[0]).join(","), `reload-end,reload-${path === "request" ? "request" : "typed"}`, `${path}: one end, the cancel's, then the late ask that will reload`);
	}
});

test("the pass spawns nothing of its own", async () => {
	const cp = createRequire(import.meta.url)("node:child_process") as Record<string, (...a: unknown[]) => unknown>;
	const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"], real = Object.fromEntries(names.map((n) => [n, cp[n]!]));
	let calls = 0;
	for (const n of names) cp[n] = (...a: unknown[]) => (calls++, real[n]!(...a));
	syncBuiltinESMExports();
	try {
		const { w, passes, reloaded } = world([unit("a"), unit("b", { bridge: { id: "o", reload: false } })]);
		const { pass } = await passes.start({ starter: boss });
		await settle(passes);
		reloaded("a", pass.id);
		reloaded("b");
		await settle(passes);
		w.t += MIN;
		assert.equal(passes.status(pass.id)?.outcome, "done");
		assert.equal(calls, 0);
	} finally {
		Object.assign(cp, real);
		syncBuiltinESMExports();
	}
});

test("--except of a main that handed its work over leaves out the main that has it now; --session follows nobody, and an id nobody knows is named", async () => {
	const { w, passes, asked } = world([unit("heir"), unit("api")]);
	w.handed.set("old1", "heir");
	const { pass } = await passes.start({ starter: boss, except: ["old1", "gone"] });
	await settle(passes);
	assert.deepEqual([asked(), pass.excluded, pass.unmatched], [["api"], [{ session: "heir", name: "heir", why: "--except" }], ["gone"]]);
	passes.cancel(pass.id);
	const named = await passes.start({ starter: boss, sessions: ["old1"] });
	assert.deepEqual([named.pass.targets, named.pass.unmatched], [[], ["old1"]]);
});

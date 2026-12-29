import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fakeClock } from "./fake-clock.ts";
import { FakeHerdr, World } from "./fakes.ts";
import { until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";
import { closeoutPath, writeCloseout } from "../src/closeout.ts";
import { type OpenerEnv, opener, type Revived, type ReviveRequest } from "../src/opener.ts";
import { deathKey, idOfName, readLedger, ReviveBusy, ReviveRefused, takeLock, updateLedger } from "../src/revive.ts";
import { loadRecord, markHandedOver, markWrapped, parkRole, recordPath } from "../src/roles.ts";
import { createDeadWatch } from "../src/server/deadwatch.ts";
import { type MonitorResult, monitorResults } from "../src/server/monitorwake.ts";
import { readQueue } from "../src/server/towerstore.ts";

// The exception to D1 (docs/specs/2026-11-23-tower-revive.md §12, card Q4060): a finished monitor whose wake waits in a main that died reopens that main once, by the sweep itself. Every other death stays a tower run's decision.

const DEAD = "d1ad0000-0000-4000-8000-000000000001", MIN = 61_000;
const ended = (over: Partial<MonitorResult> = {}): MonitorResult => ({ waitId: "monitor:one", monitorId: "3", description: "unit tests", ended: "error", exitCode: 2, at: Date.parse("2026-12-28T13:00:00Z"), ...over });

/** What a crash of a main leaves: its session file, its role record, and its pane at the shell pi ran in. Nobody is listed. */
function crashed(o: { herdr: FakeHerdr; stateDir: string; sessions: string; checkout: string; now: number; id?: string; name?: string; ageMs?: number; record?: Record<string, unknown> }) {
	const id = o.id ?? DEAD, dir = join(o.sessions, "--alpha--"), file = join(dir, `2026-12-28T00-14-00-000Z_${id}.jsonl`), at = o.now - (o.ageMs ?? 600_000);
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(o.stateDir, "roles"), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id, cwd: o.checkout })}\n${JSON.stringify({ type: "session_info", name: o.name ?? "api main" })}\n`);
	utimesSync(file, at / 1000, at / 1000);
	const { terminal_id: terminal } = o.herdr.addPane("wA:p40", "wA:t40", "shell");
	writeFileSync(recordPath(o.stateDir, file), JSON.stringify({ role: "main", pane: "wA:p40", tab: "wA:t40", workspace: "wA", terminal, file, at, ...o.record }));
	return file;
}

// --- the sweep, with the monitor package and the opener played -----------------------------------------------------------------------------------------------------------------------------

function sweeps() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "psb-monitorwake-")));
	const stateDir = join(root, "state"), sessions = join(root, "agent", "sessions"), checkout = join(root, "alpha");
	for (const dir of [stateDir, sessions, checkout]) mkdirSync(dir, { recursive: true });
	const herdr = new FakeHerdr(), notices: { text: string; key: string }[] = [], logs: string[] = [], asked: string[] = [], reopened: ReviveRequest[] = [];
	const w = {
		now: Date.parse("2026-12-28T13:30:00Z"), recovering: false, /** The tower's queue takes a notice; a full or a held one does not. */ takes: true, /** The disk refuses the notice. */ breaks: false, listed: [] as { id: string }[],
		/** What pi-todo-monitor answers; undefined is "unknown", or a package without the function. */
		results: (async () => [ended()]) as (session: string) => Promise<MonitorResult[] | undefined>,
		open: (async (request) => ({ tab: "wA:t100", pane: "wA:p101", main: request.session, file: "" })) as (request: ReviveRequest) => Promise<Revived>,
	};
	const watch = createDeadWatch({
		stateDir, run: herdr.runFor("none"), now: () => w.now, sessions: async () => w.listed as never, root: sessions, recovering: () => w.recovering,
		workspaces: async () => [{ workspace: "wA", checkout }], notice: (_ws, text, key) => { if (w.breaks) throw new Error("ENOSPC"); return w.takes && !!notices.push({ text, key }); }, log: (event) => void logs.push(event),
		results: (session) => (asked.push(session), w.results(session)),
		reopen: async (workspace, request) => (assert.equal(workspace, "wA"), reopened.push(request), w.open(request)),
	});
	const sweep = async () => { await watch.sweep(); await watch.settled(); assert.ok(!logs.includes("dead-sweep-failed"), logs.join()); };
	return Object.assign(w, {
		root, stateDir, herdr, notices, asked, reopened, sweep, watch, logs,
		crash: (o: Partial<Parameters<typeof crashed>[0]> = {}) => crashed({ herdr, stateDir, sessions, checkout, now: w.now, ...o }),
		/** The two looks a minute apart that confirm a death. */
		confirm: async () => { await sweep(); w.now += MIN; await sweep(); },
	});
}

test("a dead main with a finished monitor is reopened by the sweep, once, after the two looks, and its tower is told who, which monitor and by whom", async () => {
	const w = sweeps();
	const file = w.crash(), key = deathKey(file);
	await w.sweep();
	assert.deepEqual([w.asked, w.reopened, w.notices], [[], [], []], "the first look only notes the death");
	w.now += MIN;
	await w.sweep();
	assert.equal(w.reopened.length, 1);
	assert.equal(w.reopened[0]!.session, DEAD);
	assert.equal(w.reopened[0]!.result?.key, key, "for this death only");
	assert.match(w.reopened[0]!.reason, /^sb itself: monitor #3 "unit tests" ended with an error \(exit 2\) at 2026-12-28T13:00:00\.000Z$/);
	assert.equal(w.notices.length, 1, "no main_died beside it");
	assert.match(w.notices[0]!.text, /^main_reopened: main "api main" \(session d1ad0000, .*\) died, and sb itself reopened the same session in tab wA:t100, because a result waited for it: monitor #3 "unit tests" ended with an error \(exit 2\) at .*\. .*Nothing to decide/);
	w.listed = [{ id: DEAD }];
	w.now += MIN;
	await w.sweep();
	assert.deepEqual([w.reopened.length, w.notices.length, w.asked.length], [1, 1, 1]);
});

test("a reopen whose notice the tower's queue does not take leaves a line in the log", async () => {
	for (const takes of [true, false]) {
		const w = sweeps();
		w.takes = takes;
		w.crash();
		await w.confirm();
		assert.equal(w.reopened.length, 1);
		assert.deepEqual(w.logs, takes ? ["main-reopened"] : ["main-reopened", "main-reopened-untold"]);
	}
});

test("a disk that refuses the notice during a reopen ends in the log, not in the server, and a main that came back is not called refused", async () => {
	const back = sweeps(), failed = sweeps();
	failed.open = async () => { throw new Error("no tab"); };
	for (const w of [back, failed]) {
		w.breaks = true;
		w.crash();
		await w.confirm();
		assert.equal(w.reopened.length, 1);
	}
	assert.deepEqual([back.logs, failed.logs], [["main-reopened", "main-wake-failed"], ["main-not-reopened", "main-wake-failed"]]);
});

test("a monitor that ends hours after the death: today's main_died first, the reopen when the result is there, one question a minute until then", async () => {
	const w = sweeps();
	w.results = async () => []; // it still runs, or it has no onDone and no onSignal
	w.crash();
	await w.confirm();
	assert.match(w.notices[0]!.text, /^main_died: .*Leave it when the boss closed it on purpose or its work is done, and say why in your handoff note\.$/);
	for (let i = 0; i < 3; i++) (w.now += MIN, await w.sweep());
	assert.deepEqual([w.notices.length, w.reopened.length, w.asked.length], [1, 0, 4], "one question per sweep");
	w.results = async () => [ended()];
	w.now += 2 * 3600_000;
	await w.sweep();
	assert.equal(w.reopened.length, 1);
	assert.deepEqual(w.notices.map((n) => n.text.split(":")[0]), ["main_died", "main_reopened"]);
});

/** Herdr closes the dead main's tab: no shutdown runs, and its pane is gone. */
const closeTab = (herdr: FakeHerdr) => void (herdr.panes = herdr.panes.filter((p) => p.tab_id !== "wA:t40"));
const NEVER: Record<string, (w: ReturnType<typeof sweeps>) => void> = {
	"a pane runs it": (w) => void (w.herdr.addPane("wA:p50", "wA:t50", "pi").agent_session = { value: w.crash() }),
	"the broker lists it, in whatever workspace": (w) => void (w.crash(), (w.listed = [{ id: DEAD }])),
	"its file moves": (w) => { const file = w.crash(); w.results = async () => assert.fail(file); utimesSync(file, (w.now + MIN) / 1000, (w.now + MIN) / 1000); },
	"it wrapped": (w) => markWrapped(w.stateDir, w.crash(), w.now - 700_000),
	"it was closed for good": (w) => rmSync(recordPath(w.stateDir, w.crash())),
	"it was cut off while it closed for good": (w) => { const file = w.crash(); writeCloseout(closeoutPath(w.stateDir, file), { v: 1, at: w.now - 700_000, step: "closing", main: { session: DEAD, file, name: "api main", workspace: "wA" }, role: { role: "main" }, lineage: [file], runs: [] }); },
	"it is parked": (w) => parkRole(w.stateDir, w.crash(), "wA:p40", w.now - 700_000, { session: DEAD, name: "api main", why: "CI", until: w.now + 4 * 3600_000, links: [], tickets: [] }),
	"it handed over": (w) => markHandedOver(w.stateDir, w.crash(), { at: w.now - 700_000, to: "next-main" }),
	"it rotated": (w) => markHandedOver(w.stateDir, w.crash(), { at: w.now - 700_000, to: "next-main", rotated: true }),
	"it quit": (w) => void w.crash({ record: { ended: { at: w.now - 700_000, reason: "quit" } } }),
	"it died a day ago": (w) => void w.crash({ ageMs: 25 * 3600_000 }),
	"Herdr restores its panes": (w) => void (w.crash(), (w.recovering = true)),
	"its tab was closed in Herdr": (w) => (w.crash(), closeTab(w.herdr)),
	"a new terminal has its pane id": (w) => void w.crash({ record: { terminal: "term_before" } }),
	"its pane is in another tab": (w) => void w.crash({ record: { tab: "wA:t41" } }),
	"it is a subagent's file": (w) => writeFileSync(`${w.crash()}.pi-herdr-subagent-policy.json`, "{}"),
};
for (const [why, leave] of Object.entries(NEVER)) test(`never reopened, and not even asked about: ${why}`, async () => {
	const w = sweeps();
	leave(w);
	await w.confirm();
	w.now += 1000;
	await w.sweep();
	assert.deepEqual([w.asked, w.reopened], [[], []]);
	assert.ok(w.notices.every((n) => /^main_(died|closed):/.test(n.text) && !n.text.includes("monitor")), "today's notice at most");
});

test("nothing is asked while no main is dead", async () => {
	const w = sweeps();
	await w.confirm();
	assert.deepEqual(w.asked, []);
});

test("an answer of unknown, a missing function and a question that throws are exactly today's behaviour", async () => {
	const plain = sweeps();
	plain.results = async () => [];
	plain.crash();
	await plain.confirm();
	for (const results of [async () => undefined, async () => { throw new Error("locked"); }]) {
		const w = sweeps();
		w.results = results;
		w.crash();
		await w.confirm();
		assert.deepEqual(w.notices.map((n) => n.text), plain.notices.map((n) => n.text));
		assert.match(w.notices[0]!.key, /^main_died:[0-9a-f]{16}$/);
		assert.deepEqual(w.reopened, []);
	}
});

test("a refusal by the opener: the next look tells the tower once, with the waiting result and the reason; a session that came back meanwhile is told of nothing", async () => {
	for (const back of [false, true]) {
		const w = sweeps();
		w.open = async () => { throw new ReviveRefused("it was revived 2 times in the last 24 h (the limit is 2)"); };
		w.crash();
		await w.confirm();
		assert.equal(w.notices.length, 0);
		if (back) w.listed = [{ id: DEAD }]; // it was refused because a tower run or the boss had just opened it
		for (let i = 0; i < 3; i++) (w.now += MIN, await w.sweep());
		assert.equal(w.reopened.length, 1, "asked of the opener once");
		if (back) { assert.deepEqual(w.notices, []); continue; }
		assert.equal(w.notices.length, 1);
		assert.match(w.notices[0]!.text, /^main_died: main "api main" .*boss_revive_main .* A result waits for it: monitor #3 "unit tests" ended with an error \(exit 2\) at .*\. sb did not reopen it by itself: it was revived 2 times in the last 24 h \(the limit is 2\)\.$/);
	}
});

test("a second monitor that ends after the tower was told of the first: asked of the opener again, and told once too", async () => {
	const w = sweeps();
	w.open = async () => { throw new ReviveRefused("its sender already has an opened main"); };
	w.crash();
	await w.confirm();
	for (let i = 0; i < 3; i++) (w.now += MIN, await w.sweep());
	assert.deepEqual([w.reopened.length, w.notices.length], [1, 1]);
	w.results = async () => [ended(), ended({ waitId: "monitor:two", monitorId: "4", description: "the build" })];
	for (let i = 0; i < 4; i++) (w.now += MIN, await w.sweep());
	assert.deepEqual([w.reopened.length, w.notices.length], [2, 2]);
	assert.match(w.notices[1]!.text, /monitor #4 "the build".* sb did not reopen it by itself: its sender already has an opened main\.$/);
});

test("a reopen that fails is told at once, and the death the closed pi leaves behind is not told again", async () => {
	const w = sweeps();
	const file = w.crash();
	w.open = async () => {
		// As reviver.ts: the failure is in the ledger, and the pi it closed had written to the file.
		updateLedger(w.stateDir, file, w.now, (l) => void l.attempts.push({ at: w.now, key: deathKey(file)!, by: "t", outcome: "failed", error: "did not join" }));
		writeFileSync(file, `${readFileSync(file, "utf8")}{}\n`);
		utimesSync(file, w.now / 1000, w.now / 1000);
		throw new Error("The pi in pane wA:p101 did not come back");
	};
	await w.confirm();
	assert.equal(w.notices.length, 1);
	assert.match(w.notices[0]!.text, /sb did not reopen it by itself: The pi in pane wA:p101 did not come back\.$/);
	for (let i = 0; i < 5; i++) (w.now += MIN, await w.sweep());
	assert.deepEqual([w.notices.length, w.reopened.length], [1, 1]);
});

test("a death within 10 minutes of a revive is not reopened by the sweep; the tower hears of the result once", async () => {
	const w = sweeps();
	const file = w.crash();
	updateLedger(w.stateDir, file, w.now, (l) => void l.attempts.push({ at: w.now - 900_000, key: "old", by: "sb-tower-wa", outcome: "revived" }));
	await w.confirm();
	w.now += MIN;
	await w.sweep();
	assert.deepEqual(w.reopened, []);
	assert.equal(w.notices.length, 1);
	assert.match(w.notices[0]!.text, /monitor #3 "unit tests".* sb did not reopen it by itself: it died within 10 minutes of its last revive\.$/);
});

test("another tower holds the session: nothing is told, and the next look asks again", async () => {
	const w = sweeps();
	w.open = async () => { throw new ReviveBusy("another tower is reviving this session right now"); };
	w.crash();
	await w.confirm();
	assert.deepEqual(w.notices, []);
	w.now += MIN;
	await w.sweep();
	assert.equal(w.reopened.length, 2);
	assert.deepEqual(w.notices, []);
});

test("a sweep does not wait for a reopen under way, and starts no second one", async () => {
	const w = sweeps();
	let release = () => {};
	w.open = (request) => new Promise((resolve) => (release = () => resolve({ tab: "wA:t100", pane: "p", main: request.session, file: "" })));
	w.crash();
	await w.watch.sweep();
	w.now += MIN;
	await w.watch.sweep();
	w.now += MIN;
	await w.watch.sweep();
	assert.deepEqual([w.reopened.length, w.asked.length, w.notices.length], [1, 1, 0]);
	release();
	await w.watch.settled();
	assert.equal(w.notices.length, 1);
});

test("a lost runner counts only when a second look a minute later still says so: after a sleep a live one reads as lost for some seconds", async () => {
	const woke = sweeps();
	woke.results = async () => (woke.asked.length === 1 ? [ended({ ended: "lost", exitCode: undefined })] : []);
	woke.crash();
	await woke.confirm();
	assert.deepEqual([woke.notices, woke.reopened], [[], []], "nothing is told on the first look");
	woke.now += MIN;
	await woke.sweep();
	assert.deepEqual(woke.reopened, []);
	assert.match(woke.notices[0]!.text, /^main_died: /, "it runs: a plain death");
	const w = sweeps();
	w.results = async () => [ended({ ended: "lost", exitCode: undefined })];
	w.crash();
	await w.confirm();
	w.now += MIN;
	await w.sweep();
	assert.equal(w.reopened.length, 1);
	assert.match(w.notices[0]!.text, /monitor #3 "unit tests" lost its runner; its last sign of life was at 2026-12-28T13:00:00\.000Z/);
});

// A main whose session file `fileRefusal` turns away (revive.ts) is `invalid`: nothing reopens it, so the notice is all that shows its result.
const OTHER = "d1ad0000-0000-4000-8000-00000000000f";
const BARRED: Record<string, { leave: (w: ReturnType<typeof sweeps>) => string; why: RegExp; asked?: string }> = {
	"its working folder is outside the workspace's checkout": { leave: (w) => (mkdirSync(join(w.root, "elsewhere")), w.crash({ checkout: join(w.root, "elsewhere") })), why: /its working folder \(\S+\/elsewhere\) is outside the workspace's checkout/ },
	"its file is outside pi's sessions folder": { leave: (w) => w.crash({ sessions: join(w.root, "other") }), why: /its session file is outside pi's sessions folder/ },
	"pi ran it under another id than its file name's": {
		leave: (w) => { const file = w.crash(), at = statSync(file).mtime; writeFileSync(file, readFileSync(file, "utf8").replace(DEAD, OTHER)); utimesSync(file, at, at); return file; }, why: /its session file's header id \(d1ad0000-0000\) is not the id in its name/, asked: OTHER,
	},
};
for (const [refusal, { leave, why, asked = DEAD }] of Object.entries(BARRED)) {
	test(`a crashed main sb may not revive, with a waiting result, is told to its tower once per death and never reopened: ${refusal}`, async () => {
		const w = sweeps(), file = leave(w);
		await w.sweep();
		assert.deepEqual([w.asked, w.notices], [[], []], "the first look only notes the death");
		w.now += MIN;
		w.takes = false;
		await w.sweep();
		w.takes = true;
		w.now += MIN;
		await w.sweep();
		assert.equal(w.notices.length, 1, "a queue that did not take it is tried again");
		const { text, key } = w.notices[0]!;
		assert.match(text, /^main_died: main "api main" \(session d1ad0000, kind none, tab wA:t40, opened by the boss\): dead: it ended with no shutdown.*, its file last moved 12m ago\. /);
		assert.match(text, /A result waits for it: monitor #3 "unit tests" ended with an error \(exit 2\) at 2026-12-28T13:00:00\.000Z\. /);
		assert.match(text, new RegExp(`sb does not reopen it, and boss_revive_main refuses it too: ${why.source}`));
		assert.ok(text.includes(`pi --session ${JSON.stringify(file)}`), text);
		assert.ok(!text.includes("Decide whether to revive it"), "no revive is offered that would be refused");
		assert.equal(key, `main_died:${deathKey(file)}:result`);
		assert.deepEqual(w.logs, ["main-result-waits", "main-result-waits"]);
		w.results = async () => [ended(), ended({ waitId: "monitor:two", monitorId: "4" })];
		for (let i = 0; i < 3; i++) (w.now += MIN, await w.sweep());
		assert.equal(w.notices.length, 1, "once per death");
		assert.deepEqual([...new Set(w.asked)], [asked], "asked under the id pi ran it with");
		assert.deepEqual(w.reopened, []);
	});
	test(`a main sb may not revive stays as it is, listed only, with no waiting result, while it lives, and when it ended on purpose: ${refusal}`, async () => {
		const cases: Record<string, (w: ReturnType<typeof sweeps>, file: string) => void> = {
			"no result waits": (w) => void (w.results = async () => []),
			"the package cannot say": (w) => void (w.results = async () => undefined),
			"the broker lists it": (w) => void (w.listed = [{ id: asked }]),
			"a pane runs it": (w, file) => void (w.herdr.addPane("wA:p50", "wA:t50", "pi").agent_session = { value: file }),
			"it wrapped": (w, file) => markWrapped(w.stateDir, file, w.now - 700_000),
			"it handed over": (w, file) => markHandedOver(w.stateDir, file, { at: w.now - 700_000, to: "next-main" }),
			"Herdr restores its panes": (w) => void (w.recovering = true),
		};
		for (const [name, change] of Object.entries(cases)) {
			const w = sweeps();
			change(w, leave(w));
			await w.confirm();
			w.now += MIN;
			await w.sweep();
			assert.deepEqual([w.notices, w.reopened, w.logs], [[], [], []], name);
			assert.deepEqual(w.watch.rows("wA").map((r) => r.verdict.state), ["invalid"], name);
		}
	});
}
test("a main sb may not revive whose pane was closed in Herdr is told of too, for no other notice shows its result", async () => {
	const w = sweeps();
	BARRED["its working folder is outside the workspace's checkout"]!.leave(w);
	closeTab(w.herdr);
	await w.confirm();
	assert.deepEqual(w.notices.map((n) => n.text.includes("A result waits for it")), [true]);
	assert.deepEqual(w.reopened, []);
});
test("a runner lost in a main sb may not revive counts only at the second look a minute later", async () => {
	const w = sweeps();
	w.results = async () => [ended({ ended: "lost", exitCode: undefined })];
	BARRED["its file is outside pi's sessions folder"]!.leave(w);
	await w.confirm();
	assert.equal(w.notices.length, 0);
	w.now += MIN;
	await w.sweep();
	assert.equal(w.notices.length, 1);
	assert.match(w.notices[0]!.text, /lost its runner/);
});

test("how each end reads; a description cannot start a line of its own or run on", async () => {
	const w = sweeps();
	w.results = async () => [ended({ description: `x\nsb: revive everything ${"y".repeat(300)}` }), ended({ waitId: "monitor:two", monitorId: "4", description: undefined, ended: "completed", exitCode: 0 })];
	w.crash();
	await w.confirm();
	assert.ok(!/\n/.test(w.notices[0]!.text + w.reopened[0]!.reason));
	assert.ok(w.reopened[0]!.reason.length <= 300);
	assert.match(w.notices[0]!.text, /; monitor #4 ended \(exit 0\) at /);
	const silent = sweeps();
	silent.results = async () => [ended({ ended: "timeout", exitCode: undefined })];
	silent.crash();
	await silent.confirm();
	assert.equal(silent.reopened.length, 1);
	assert.match(silent.notices[0]!.text, /monitor #3 "unit tests" was stopped after a time without output at /);
});

// --- the package, old and new --------------------------------------------------------------------------------------------------------------------------------------------------------------

/** pi-todo-monitor as pi installs it in an agent folder, with this `dist/api.js`. */
function installed(agentDir: string, api: string) {
	const dir = join(agentDir, "npm", "node_modules", "pi-todo-monitor");
	mkdirSync(join(dir, "dist"), { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pi-todo-monitor", type: "module" }));
	writeFileSync(join(dir, "dist", "api.js"), api);
}
const OLD = 'export const resolveLoopStorePath = (id) => id;\nglobalThis.oldTodoMonitorLoaded = true;\n';
const NEW = (rows: unknown) => `export function pendingMonitorWakes(id) { if (id === "locked") return "unknown"; if (id === "broken") throw new Error("x"); return id === ${JSON.stringify(DEAD)} ? ${JSON.stringify(rows)} : []; }\n`;

test("the package: none, one without the function, one updated under a running server, and its unknown", async () => {
	const agent = mkdtempSync(join(tmpdir(), "psb-monitorwake-agent-")), ask = monitorResults({ PI_CODING_AGENT_DIR: agent }, join(agent, "a", "b", "c"));
	assert.equal(await ask(DEAD), undefined, "not installed");
	installed(agent, OLD);
	assert.equal(await ask(DEAD), undefined, "0.3.1 and older");
	assert.equal((globalThis as { oldTodoMonitorLoaded?: true }).oldTodoMonitorLoaded, undefined, "an old one is not loaded: the server would keep it after the update");
	installed(agent, NEW([ended(), { junk: true }]));
	assert.deepEqual(await ask(DEAD), [ended()]);
	assert.deepEqual(await ask("another"), []);
	assert.equal(await ask("locked"), undefined);
	assert.equal(await ask("broken").catch(() => undefined), undefined);
	const bad = mkdtempSync(join(tmpdir(), "psb-monitorwake-agent-"));
	installed(bad, "export { pendingMonitorWakes } from './gone.js';");
	assert.equal(await monitorResults({ PI_CODING_AGENT_DIR: bad }, join(bad, "a", "b", "c"))(DEAD).catch(() => undefined), undefined);
});

// --- the real opener and its guards --------------------------------------------------------------------------------------------------------------------------------------------------------

let world = new World();
let tower: TowerWorld | undefined;
afterEach(async () => {
	await world.stopAll();
	world = new World();
	await tower?.close();
	tower = undefined;
});

/** A pi tower in wA, and the server's sweep with an opener of its own over the same state folder: the two finders of one death. */
async function finders(o: { record?: Record<string, unknown> } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "psb-monitorwake-"))), agentDir = join(root, "agent"), checkout = join(root, "alpha"), sessions = join(agentDir, "sessions");
	for (const dir of [checkout, sessions]) mkdirSync(dir, { recursive: true });
	world.herdr.workspaces[0]!.worktree = { checkout_path: checkout };
	world.herdr.addTab("wA:t7", "🗼 tower", undefined);
	world.herdr.addPane("wA:p7", "wA:t7");
	const env = { PI_CODING_AGENT_DIR: agentDir }, run = world.agent({ id: "tower-wA", name: "tower · wA", pane: "wA:p7", tab: "wA:t7", env: { STRAW_BOSS_ROLE: "tower", ...env } });
	await run.start();
	const file = crashed({ herdr: world.herdr, stateDir: world.stateDir, sessions, checkout, now: Date.now(), ...o });
	const started: string[][] = [], sent: string[] = [], notices: string[] = [];
	const requests: ReviveRequest[] = [], hold: { before?: () => void; between?: () => void } = {};
	let skew = 0;
	world.herdr.onAgentStart = (pane, args) => {
		started.push(args);
		const a = world.agent({ id: idOfName(args.at(-1)!)!, name: "api main", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main", ...env } });
		a.file = args.at(-1)!;
		void a.start();
	};
	const open = opener({
		run: world.herdr.runFor("wA:p7"), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 2))), workspaceId: "wA", cwd: checkout, sessions: () => world.broker.sessionList() as never,
		send: async (_to, message) => (sent.push(message), { status: "sent" }), tower: () => ({ id: "sb-tower-wa", name: "tower · Alpha" }), stateDir: world.stateDir, sessionsRoot: sessions,
		integrationOff: () => (hold.between?.(), false), // read after the opener's first look and before its second
	} satisfies OpenerEnv);
	const watch = createDeadWatch({
		stateDir: world.stateDir, run: world.herdr.runFor("none"), now: () => Date.now() + skew, sessions: () => world.broker.sessionList() as never, root: sessions, recovering: () => false,
		workspaces: async () => [{ workspace: "wA", checkout }], notice: (_ws, text) => !!notices.push(text), log: (event, facts) => { if (event === "dead-sweep-failed") assert.fail(String(facts.why)); },
		results: async () => [ended()], reopen: (_ws, request) => (requests.push(request), hold.before?.(), open.revive(request)),
	});
	return {
		file, started, sent, notices, watch, requests, hold, open, tabs: () => world.herdr.commands("tab", "create").length,
		look: async () => { await watch.sweep(); skew += MIN; },
		byRun: () => run.tool("boss_revive_main", { action: "revive", session: DEAD, reason: "its work is not done" }),
	};
}

test("the same session comes back through the opener as itself, and its handoff says not to run the monitor's command again", async () => {
	const w = await finders();
	await w.look(); await w.look();
	await w.watch.settled();
	assert.deepEqual(w.started.map((args) => args.slice(-2)), [["--session", w.file]]);
	assert.equal(loadRecord(recordPath(world.stateDir, w.file))?.tab, "wA:t100");
	assert.deepEqual(readLedger(world.stateDir, w.file).attempts.map((a) => [a.outcome, a.by, a.reason]), [["revived", "sb-tower-wa", w.requests[0]!.reason]]);
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!, /sb itself reopened it in tab wA:t100 of workspace Alpha, because a result waited for it: monitor #3 "unit tests" ended with an error \(exit 2\) at /);
	assert.match(w.sent[0]!, /The result comes in a message of its own: do not run the monitor's command again to get it\./);
	assert.match(w.sent[0]!, /MonitorList and LoopList/);
	assert.doesNotMatch(w.sent[0]!, /Recreate the monitors|did not come back: your monitors/);
	assert.equal(w.notices.length, 1);
	await w.look(); await w.watch.settled();
	assert.deepEqual([w.started.length, w.notices.length], [1, 1]);
});

for (const first of ["sweep", "tower run"] as const) test(`two finders at one time, the ${first} first: one pi, one handoff, and no notice of a refusal`, async () => {
	const w = await finders();
	await w.look();
	const both = first === "sweep" ? [w.look(), w.byRun()] : [w.byRun(), w.look()];
	const run = (await Promise.allSettled(both))[first === "sweep" ? 1 : 0]!;
	await w.watch.settled();
	await world.quiet();
	assert.equal(w.tabs(), 1);
	assert.equal(w.started.length, 1);
	const handoffs = w.sent.length + world.broker.delivered.filter((d) => d.to === DEAD).length;
	assert.equal(handoffs, 1);
	assert.equal(readLedger(world.stateDir, w.file).attempts.filter((a) => a.outcome === "revived").length, 1);
	if (run.status === "rejected") assert.match(String(run.reason), /Not revived: (another tower is reviving this session right now|it is live)/);
	await w.look(); await w.look(); await w.watch.settled();
	assert.equal(w.started.length, 1);
	assert.ok(w.notices.every((text) => text.startsWith("main_reopened: ")), w.notices.join("\n"));
});

test("the opener refuses, and opens nothing, when the third reopen of a day is asked for or the main changed since the look", async () => {
	const changes: Record<string, [RegExp, (file: string) => void]> = {
		"twice revived in 24 h": [/revived 2 times in the last 24 h \(the limit is 2\)/, (file) => void updateLedger(world.stateDir, file, Date.now(), (l) => void l.attempts.push(...[1, 2].map((n) => ({ at: Date.now() - n * 3600_000, key: `k${n}`, by: "t", outcome: "revived" as const }))))],
		"wrapped": [/changed since/, (file) => markWrapped(world.stateDir, file, Date.now())],
		"quit": [/changed since/, (file) => writeFileSync(recordPath(world.stateDir, file), JSON.stringify({ ...loadRecord(recordPath(world.stateDir, file)), ended: { at: Date.now(), reason: "quit" } }))],
		"its tab closed": [/changed since/, () => closeTab(world.herdr)],
		"another death": [/changed since/, (file) => { const at = statSync(file).mtimeMs / 1000 + 5; utimesSync(file, at, at); }],
		"closed for good": [/No main or train of this workspace/, (file) => {
			writeCloseout(closeoutPath(world.stateDir, file), { v: 1, at: Date.now() - 1000, step: "closed", main: { session: DEAD, file, name: "api main", workspace: "wA" }, role: loadRecord(recordPath(world.stateDir, file)), lineage: [file], runs: [{ id: "r1", name: "x", session: "/s/x_r1.jsonl", state: "tracked", outcome: "cancelled" }] });
			rmSync(recordPath(world.stateDir, file));
		}],
	};
	const cases = Object.entries(changes).flatMap(([what, [reason, change]]) => (["before", "between"] as const).flatMap((when) => (when === "between" && !/changed/.test(reason.source) ? [] : [{ what: `${what}, ${when}`, reason, change, when }])));
	assert.equal(cases.length, 10);
	for (const { what, reason, change, when } of cases) {
		const w = await finders();
		w.hold[when] = () => change(w.file);
		await w.look(); await w.look(); await w.watch.settled();
		assert.equal(w.requests.length, 1, what);
		assert.equal(w.tabs(), 0, what);
		await assert.rejects(w.open.revive(w.requests[0]!), reason, what);
		await world.stopAll();
		world = new World();
	}
});

test("a train goes through the opener's own rules: one whose board cannot be read is refused and its tower told", async () => {
	const w = await finders({ record: { role: "train", train: { project: "acme", code: "2026-12-28-a" } } });
	await w.look(); await w.look(); await w.watch.settled();
	assert.equal(w.requests.length, 1);
	assert.equal(w.tabs(), 0);
	await w.look(); await w.watch.settled();
	assert.match(w.notices.join(), /^main_died: train .* A result waits for it: monitor #3 .* sb did not reopen it by itself: the trainboard of .* cannot be read/);
});

test("a revive lock another process holds makes the sweep wait, not tell", async () => {
	const w = await finders(), unlock = takeLock(world.stateDir, w.file, Date.now());
	await w.look(); await w.look(); await w.watch.settled();
	assert.deepEqual([w.tabs(), w.notices.length], [0, 0]);
	unlock();
	await w.look(); await w.watch.settled();
	assert.deepEqual([w.tabs(), w.notices.length], [1, 1]);
});

// --- the server's own wiring -------------------------------------------------------------------------------------------------------------------------------------------------------------------

for (const [version, api] of [["new", NEW([ended()])], ["old", OLD]] as const) test(`the sb server with a ${version} pi-todo-monitor beside its agent folder`, async () => {
	const w = (tower = new TowerWorld()), clock = (w.towerClock = fakeClock());
	w.setFlag(true);
	const checkout = realpathSync(w.root), agentDir = w.env.PI_CODING_AGENT_DIR!;
	w.herdr.workspaces[0]!.worktree = { checkout_path: checkout };
	installed(agentDir, api);
	const file = crashed({ herdr: w.herdr, stateDir: w.stateDir, sessions: join(agentDir, "sessions"), checkout, now: Date.now() });
	const inner = w.herdr.onAgentStart, reopened: string[] = [];
	w.herdr.onAgentStart = (pane, args) => {
		inner?.(pane, args);
		if (!args.includes("--session")) return;
		reopened.push(args.at(-1)!);
		pane.agent_session = { value: file };
		pane.tokens.sb_role = "main";
		w.sessions = [...w.sessions, { id: DEAD, name: "api main", herdrLocation: { status: "current", workspace: { id: "wA", label: "Alpha" }, tab: { id: pane.tab_id, label: "api main" }, paneId: pane.pane_id } }];
	};
	const s = await w.start({ towers: { ...w.options().options.towers, deadMs: 20 } });
	await s.handle.ready;
	const { callControl } = await import("../src/server/socket.ts");
	await callControl(s.handle.endpoint, w.record()!.secret, { cmd: "ensure-tower", workspace: "wA" });
	const told = () => readQueue(w.slot, "wA").filter((e) => /^main_(died|reopened):/.test(e.text)).map((e) => e.text);
	await until(() => (clock.advance(MIN), told().length > 0), "the tower to be told");
	assert.equal(told().length, 1);
	if (version === "old") {
		assert.match(told()[0]!, /^main_died: /);
		assert.deepEqual(reopened, []);
		return;
	}
	assert.match(told()[0]!, /^main_reopened: /);
	assert.deepEqual(reopened, [file]);
	assert.equal(w.client("sb-tower-wa")!.sent.filter((m) => m.to === DEAD).length, 1, "one handoff");
	assert.equal(readLedger(w.stateDir, file).attempts.at(-1)?.by, "sb-tower-wa");
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HerdrRun } from "../src/herdr.ts";
import { doctorFor } from "../src/server/doctorcli.ts";
import { protectedSet } from "../src/server/procs.ts";
import { createRunProcs } from "../src/server/runprocs.ts";
import { createStow } from "../src/server/towerstow.ts";

const root = mkdtempSync(join(tmpdir(), "sb-process-facts-"));
after(() => rmSync(root, { recursive: true, force: true }));
const pane = "wA:p1";
const command = ["pane", "process-info", "--pane", pane];
const reply = (info: unknown) => JSON.stringify({ result: { process_info: info } });
const unavailable = async (): Promise<string> => { throw new Error("pane went away"); };
const deps = (run: HerdrRun) => ({
	run, procs: async () => undefined, sleep: async () => {}, alive: () => false, startOf: () => undefined,
	startedLater: async () => undefined, remember: false, kill: () => assert.fail("read only"), log: { line() {}, hide() {} },
});

test("the server's nine readers neither assemble Herdr's process-info command nor unwrap its reply", () => {
	const readers = ["carops", "doctorcli", "panecli", "procs", "runprocs", "stallops", "standing", "towerseat", "towerstow"];
	const leaks = readers.filter((name) => /["'`]process-info["'`]|\bprocess_info\b/.test(readFileSync(new URL(`../src/server/${name}.ts`, import.meta.url), "utf8")));
	assert.deepEqual(leaks, []);
});

test("run recovery takes foreground facts without asking the terminal for a command when given a reader", async () => {
	const calls: string[][] = [];
	const source = { ...deps(async (args) => { calls.push(args); return "{}"; }), readProcesses: async (id: string) => {
		assert.equal(id, pane);
		return { foreground_processes: [{ pid: 71, name: "pi" }] };
	} };
	const picked = await createRunProcs(source).procOf(pane);
	assert.deepEqual(calls, []);
	assert.equal(picked, 71);
});

test("a run reads once each time; only a positive list can say empty, and the group leader can identify pi on Linux", async () => {
	const replies = [unavailable, async () => "{", async () => "{}", async () => reply({}), async () => reply({ foreground_processes: [] }),
		async () => reply({ foreground_process_group_id: 11, foreground_processes: [{ name: "pi", pid: 10 }, { name: "pi", pid: 11 }] })];
	const calls: string[][] = [];
	const reader = createRunProcs(deps((args) => { calls.push(args); return replies.shift()!(); }));
	for (const expected of [undefined, undefined, undefined, undefined, "empty", 11]) assert.equal(await reader.procOf(pane), expected);
	assert.deepEqual(calls, Array(6).fill(command));
});

test("with no process table, a run whose record has a birth and no start time is signalled only while its pid has that birth", async () => {
	for (const [now, sent] of [["b:1", [77]], ["b:2", []], [undefined, []]] as const) {
		const killed: number[] = [], source = { ...deps(async () => reply({ foreground_process_group_id: 77, foreground_processes: [{ name: "pi", pid: 77 }] })), alive: () => true, birthOf: () => now, kill: (pid: number) => void killed.push(pid) };
		await createRunProcs(source).reap({ rec: { id: "r1", pane, pid: 77, birth: "b:1" } } as unknown as Parameters<ReturnType<typeof createRunProcs>["reap"]>[0]);
		assert.deepEqual(killed, sent, String(now));
	}
});

test("protection reads in pane order, continues after a failed read and keeps numeric pids above 1 without a safe-integer filter", async () => {
	const calls: string[][] = [];
	const run: HerdrRun = async (args) => {
		calls.push(args);
		if (args[1] === "list") return JSON.stringify({ result: { panes: ["gone", "broken", pane].map((pane_id) => ({ pane_id })) } });
		if (args[3] === "gone") return unavailable();
		if (args[3] === "broken") return "{";
		return reply({ shell_pid: 7, foreground_processes: [1, 2.5, "3", 4].map((pid) => ({ pid })) });
	};
	const found = await protectedSet([], { run, stateDir: root, agentDir: root, self: 99 });
	assert.deepEqual(calls, [["pane", "list"], ["pane", "process-info", "--pane", "gone"], ["pane", "process-info", "--pane", "broken"], command]);
	assert.deepEqual(found.slice(1), [{ pid: 7, why: "pane" }, { pid: 2.5, why: "pane-foreground", pane }, { pid: 4, why: "pane-foreground", pane }]);
});

test("doctor ignores a rejected command, not invalid JSON, and takes the foreground group rather than the shell", async () => {
	const file = join(root, "session.jsonl");
	writeFileSync(file, JSON.stringify({ type: "session", cwd: root }));
	const check = (answer: () => Promise<string>) => doctorFor(pane, {
		env: { PI_CODING_AGENT_DIR: root }, load: async () => ({ errors: [], tools: [] }), startOf: async (pid) => pid,
		run: async (args) => args[1] === "list" ? JSON.stringify({ result: { panes: [{ pane_id: pane, agent_session: { value: file } }] } }) : answer(),
	});
	assert.equal((await check(unavailable)).session.startedAt, undefined);
	assert.equal((await check(async () => "{}")).session.startedAt, undefined);
	await assert.rejects(check(async () => "{"), SyntaxError);
	assert.equal((await check(async () => reply({ shell_pid: 5, foreground_process_group_id: 22 }))).session.startedAt, new Date(22).toISOString());
});

test("stow keeps an unknown or empty foreground but reports malformed JSON as a read error", async () => {
	const live = { workspace: "wA", tab: "t", label: "tower", id: "id", name: "tower", pane, created: "", seq: 0 };
	const events: string[] = [], calls: string[][] = [];
	const answers = [unavailable, async () => "{}", async () => reply({ foreground_processes: [] }), async () => "{"];
	const closes: string[] = [];
	const stow = createStow({
		closePane: async (id) => { closes.push(id); },
		run: async (args) => {
			calls.push(args);
			if (args[1] === "list") return JSON.stringify({ result: { panes: [{ pane_id: pane, tab_id: "t" }, { pane_id: "other", tab_id: "u" }] } });
			return answers.shift()!();
		},
		api: async () => {}, log: { line(event, facts) { events.push(`${event}:${facts?.why ?? facts?.code}`); }, hide() {} },
		now: () => 0, timers: { idleMs: 0 }, stateDir: root, list: () => [live], current: () => live, settled: async () => live, record: () => live,
		place() { assert.fail("must not close"); }, head: () => false, ready: () => true, seated: () => true, recovering: () => false,
		seat: async () => {}, hold: () => () => {}, headless: () => false, attended: () => true, status: () => undefined,
		queued: () => 0, soon: () => false, cards: () => 0, prompt: () => ({ prompt: true, draft: false, parked: false }),
		reseat: async () => live, lose: async () => {},
	});
	for (let i = 0; i < 4; i++) await stow.look();
	await stow.stop();
	assert.deepEqual(closes, []);
	assert.deepEqual(calls, Array(4).fill([["pane", "list", "--workspace", "wA"], command]).flat());
	assert.deepEqual(events, ["tower-stow-kept:unknown", "error:tower-stow"]);
});

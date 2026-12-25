import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { killSet } from "../src/procs/killset.ts";
import { type Proc, readTable, refOf, sameProc } from "../src/procs/table.ts";
import { createProcs, protectedSet } from "../src/server/procs.ts";
import { fakeClock } from "./fake-clock.ts";

// On Linux `ps` makes `lstart` from the boot time in /proc/stat, which moves whenever the wall clock is corrected (WSL2 does it every minute or so): the start time text of a live process then changes by a second or
// two. The birth (boot id and the start tick of /proc/<pid>/stat) does not, so an owner stays the owner, and a reused pid, which has another birth, still ends it.

const NOW = Date.parse("2026-12-25T12:30:00Z");
const at = (s: number) => `Fri Dec 25 12:20:${String(s).padStart(2, "0")} 2026`;
const P = (pid: number, ppid: number, birth: string | undefined, s = 33): Proc => ({ pid, ppid, pgid: pid, uid: 501, started: at(s), ...(birth ? { birth } : {}), cpu: 0, comm: "/usr/bin/node", zombie: false });
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "psb-birth-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function world(table: Proc[]) {
	const clock = fakeClock(NOW), w = { table, log: [] as { event: string; facts: Record<string, unknown> }[], reaped: [] as number[][] };
	const make = () => createProcs({
		dir, now: clock.now, log: (event, facts) => w.log.push({ event, facts }), self: [9000], platform: "linux",
		read: async () => w.table.map((p) => ({ ...p })), startOf: (pid) => w.table.find((p) => p.pid === pid)?.started,
		cwds: async () => new Map(), markers: async () => new Map(), inode: () => "1", checkout: () => ({ kind: "none" }), real: (p) => p, exists: () => true, panes: async () => [], workspaces: async () => [],
		reap: async (refs) => (w.reaped.push(refs.map((r) => r.pid)), { termed: refs.length, killed: 0, skipped: 0, groups: 0, left: [] }),
	});
	const step = (s: number) => void (w.table = w.table.map((p) => ({ ...p, started: at(Number(p.started.slice(17, 19)) + s) })));
	const ended = () => w.log.filter((l) => l.event === "procs-owner-ended").map((l) => l.facts.reason);
	return { w, make, step, ended };
}

test("a boot time that steps between ticks ends no live owner and reaps nothing; a hello again is the same owner", async () => {
	const { w, make, step, ended } = world([P(100, 1, "b:1"), P(101, 100, "b:2")]), procs = make();
	await procs.hello({ pid: 100, id: "w1", started: at(33) });
	for (const s of [1, 2, 1, -2]) {
		step(s);
		await procs.tick();
		await procs.settled();
	}
	await procs.hello({ pid: 100, id: "w1", started: w.table[0]!.started });
	assert.deepEqual(ended(), []);
	assert.deepEqual(w.reaped, []);
	assert.deepEqual(procs.list().map((o) => [o.id, o.live, o.snapshot]), [["w1", true, 1]]);
});

test("a reused pid still ends the owner, even with the start time text of the one before; what the old one left, stepped meanwhile, is reaped", async () => {
	const { w, make, step, ended } = world([P(100, 1, "b:1"), P(101, 100, "b:2")]), procs = make();
	await procs.hello({ pid: 100, id: "w1", started: at(33) });
	await procs.tick();
	step(1);
	w.table = [P(100, 1, "b:9", 33), { ...w.table[1]!, ppid: 1 }];
	await procs.tick();
	await procs.settled();
	assert.deepEqual(ended(), ["pid gone"]);
	assert.deepEqual(w.reaped, [[101]], "the new holder of the pid is not a target");
});

test("the end of one owner spares another live one whose start time text stepped", async () => {
	const { w, make, step, ended } = world([P(100, 1, "b:1"), P(200, 100, "b:2"), P(201, 200, "b:3")]), procs = make();
	await procs.hello({ pid: 100, id: "w1", started: at(33) });
	await procs.hello({ pid: 200, id: "w2", started: at(33) });
	await procs.tick();
	step(2);
	procs.bye("w1");
	await procs.settled();
	assert.deepEqual(ended(), ["bye"]);
	assert.deepEqual(w.reaped, []);
	const owner = { id: "w1", pid: 100, started: at(33), birth: "b:1", roots: [], snapshot: [{ pid: 200, started: at(33), birth: "b:2" }] };
	const live = [{ id: "w2", pid: 200, started: at(33), birth: "b:2", roots: [], snapshot: [] }];
	assert.deepEqual(killSet({ owner, live, table: w.table, places: new Map(), markers: new Map(), protect: [], reapers: [], self: [] }).targets, []);
});

test("the birth survives a restart, and a record of an older version gets it at the first tick", async () => {
	const { w, make, step, ended } = world([P(100, 1, "b:1"), P(101, 1, "b:2")]);
	const first = make();
	await first.hello({ pid: 100, id: "w1", started: at(33) });
	first.flush();
	const file = join(dir, "procs", "owners.json"), saved = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(saved.owners[0].birth, "b:1");
	delete saved.owners[0].birth;
	saved.owners[0].snapshot = [{ pid: 101, started: at(33) }];
	writeFileSync(file, JSON.stringify(saved));
	const second = make();
	await second.start();
	step(1);
	await second.tick();
	second.flush();
	step(1);
	const third = make();
	await third.start();
	await third.settled();
	assert.deepEqual(ended(), []);
	assert.deepEqual(third.list().map((o) => [o.id, o.live, o.snapshot]), [["w1", true, 1]]);
	assert.deepEqual(w.reaped, []);
});

test("sameProc: the birth decides where both have one, else the start time", () => {
	const a = { pid: 1, started: at(1), birth: "b:1" };
	assert.equal(sameProc(a, { ...a, started: at(3) }), true);
	assert.equal(sameProc(a, { ...a, birth: "b:2" }), false);
	assert.equal(sameProc(a, { ...a, birth: "c:1" }), false, "the same tick of another boot");
	assert.equal(sameProc(a, { pid: 1, started: at(1) }), true);
	assert.equal(sameProc(a, { pid: 1, started: at(3) }), false);
	assert.equal(sameProc(a, { ...a, pid: 2 }), false);
});

test("readTable reads the birth on Linux only, past a program name with spaces and parentheses; a row whose stat cannot be read has none", async () => {
	const row = (pid: number) => `${pid} 1 ${pid} 501 S 100 ${at(33)} 00:00:01 node`, ps = async () => `${row(7)}\n${row(8)}\n`;
	const stat = `7 (a) b (c) S ${Array.from({ length: 18 }, (_, i) => 1000 + i).join(" ")} 182350 5 6\n`;
	const proc = (path: string) => {
		if (path === "/proc/sys/kernel/random/boot_id") return "boot-1\n";
		if (path === "/proc/7/stat") return stat;
		throw new Error("ENOENT");
	};
	const read = async (platform: NodeJS.Platform) => (await readTable(ps, { uid: 501, platform, proc }))!.map((p) => refOf(p).birth);
	assert.deepEqual(await read("linux"), ["boot-1:182350", undefined]);
	assert.deepEqual(await read("darwin"), [undefined, undefined]);
	if (process.platform === "linux") assert.match((await readTable())!.find((p) => p.pid === process.pid)!.birth ?? "", /^[0-9a-f-]{36}:\d+$/);
});

test("another slot's sb server that a worker started is spared after a step: its server.json names only the start time text", async () => {
	mkdirSync(join(dir, "servers", "aa"), { recursive: true });
	writeFileSync(join(dir, "servers", "aa", "server.json"), JSON.stringify({ pid: 300, started: at(33) }));
	const table = [P(300, 1, "b:3", 35), P(301, 300, "b:4", 35)];
	const protect = await protectedSet(table, { stateDir: dir, agentDir: dir, self: 9000 });
	const owner = { id: "w1", pid: 100, started: at(33), birth: "b:1", roots: [], snapshot: table.map(refOf) };
	assert.deepEqual(killSet({ owner, live: [], table, places: new Map(), markers: new Map(), protect, reapers: [], self: [] }).targets, []);
});

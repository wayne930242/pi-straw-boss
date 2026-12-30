import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { boardSeam } from "../src/boardview.ts";
import { capDir, DEVICE_FRESH_MS, writeDevice } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { writeHold } from "../src/hold.ts";
import { netSource } from "../src/net.ts";
import { readYards, trainyardSeam } from "../src/server/trainyard.ts";
import { topicsDir, writeTopic } from "../src/topic.ts";
import { carsDir, type Board, readJsonFile, trainFiles, writeBoard, writeYard } from "../src/train/board.ts";
import { carFileName, emptyCar } from "../src/train/cars.ts";
import { writeLine } from "./lines.ts";

const NOW = Date.parse("2026-12-01T00:00:00Z"), project = "acme", code = "2026-12-01-a", app = "web", head = "a".repeat(40);
function fixture(t: TestContext) {
	const stateDir = mkdtempSync(join(tmpdir(), "sb-net-tick-")), dir = join(stateDir, "board"), cap = capDir(dir);
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	t.mock.timers.enable({ apis: ["Date"], now: NOW });
	const writer = { session: "main-1", pid: 99_999_999, /* no machine runs it: a real one is read twice */ started: new Date(NOW).toISOString() };
	const car = { tickets: ["T-1"], branch: "fix", head, coordinator: writer.session, departs: "next", accept: "/r/accept.json", accepted: ["e2e"] };
	const board: Board = { v: 1, project, app, code, updated: writer.started, writer, round: 1, cars: [car], steps: [{ id: 1, name: "test", kind: "full-check", status: "in_progress", round: 1, load: { max: 10 } }] };
	const boardFile = writeBoard(stateDir, board), carFile = join(carsDir(stateDir, project), carFileName(app, head));
	mkdirSync(dirname(carFile), { recursive: true });
	writeFileSync(carFile, JSON.stringify(emptyCar({ ...car, project, app })));
	writeYard(stateDir, { v: 1, project, writer, updated: writer.started, trains: [] });
	const config = join(stateDir, "config.json");
	writeFileSync(config, `{"integration":"on"}`);
	const line = (now: string) => writeLine(dir, writer.session, { now, items: [] }, NOW);
	line("one");
	writeDevice(cap, { v: 1, at: NOW, points: 2, ready: 1, open: 1, load1: 1, cores: 4, unattended: false, mains: [] });
	writeHold(cap, { v: 1, at: NOW, holds: [] });
	writeTopic(topicsDir(stateDir), { v: 1, session: writer.session, name: "alpha", scope: "testing", repos: [stateDir], by: "tower", at: NOW, pick: { by: "jev", key: "alpha", model: "p/m" } });
	const pane: Pane = { workspace_id: "ws", pane_id: "p", tab_id: "tab", agent: "pi", tokens: { sb_role: "main" } };
	const live = { present: true, id: writer.session, alive: true, load: 15, title: "main", event: 0 };
	const load = () => ({ now: live.load, cores: 4 }), alive = () => live.alive, now = () => Date.now();
	const env = {
		run: async () => { throw new Error("the world supplies the panes"); },
		sessions: async () => [{ id: live.id, name: live.title, status: "idle", herdrLocation: { status: "current", paneId: "p", workspace: { id: "ws", label: "ws" }, tab: { id: "tab", label: "tab" } } } as Session],
		world: async () => ({ panes: live.present ? [pane] : [], tabs: [], workspaces: [{ workspace_id: "ws", label: "ws" }] }),
		hub: { relayed: () => ({ dialogsOf: () => undefined, merge: () => { throw new Error("no dialog"); }, queuedOf: () => live.event ? [{ as: "steer" as const, text: `message ${live.event}` }] : [] }) },
	};
	const source = netSource({ ...env, board: boardSeam({ dir, now }), trainyard: trainyardSeam({ stateDir, env: {}, load, alive, now, platform: "linux" }) });
	// Keep the registry and activity history, but replace the disk readers on every comparison.
	const fresh = () => boardSeam({ dir, now });
	const full = netSource({ ...env, board: { begin: () => fresh().begin(), rows: (...args) => fresh().rows(...args), capacity: () => fresh().capacity(), pool: () => fresh().pool(), waits: () => fresh().waits() },
		trainyard: { yards: keys => readYards({ stateDir, load: load(), alive, now }, keys), load } });
	const check = async () => {
		const actual = await source.read();
		assert.deepEqual(actual, await full.read());
		assert.deepEqual(source.lookup(writer.session), full.lookup(writer.session));
		return actual;
	};
	return { live, source, check, line, config, pane, boardFile, carFile, capacity: join(cap, "main-1.json"), dir, stateDir };
}

test("each tick matches a full read across writes, same-stamp changes, replacement, deletion and a handover", async t => {
	const { live, check, line, source, capacity, boardFile } = fixture(t);
	const pin = (file: string) => utimesSync(file, new Date(NOW), new Date(NOW));
	pin(capacity);
	assert.equal((await check()).board?.[0]?.now, "one");
	line("two"); pin(capacity); // rename, same length and timestamp
	assert.equal((await check()).board?.[0]?.now, "two");
	for (const name of ["six", "ten"]) {
		writeFileSync(capacity, readFileSync(capacity, "utf8").replace(/"now":"\w+"/, `"now":"${name}"`)); pin(capacity);
		assert.equal((await check()).board?.[0]?.now, name);
	}
	const train = readFileSync(boardFile, "utf8");
	for (const name of ["fast", "slow"]) {
		writeFileSync(boardFile, train.replace('"test"', JSON.stringify(name))); pin(boardFile);
		assert.equal((await check()).yards?.projects[0]?.trains[0]?.steps[0]?.name, name);
	}
	writeFileSync(boardFile + ".new", train); pin(boardFile + ".new"); renameSync(boardFile + ".new", boardFile);
	assert.equal((await check()).yards?.projects[0]?.trains[0]?.steps[0]?.name, "test");
	live.event++; live.load = 3; live.alive = false;
	assert.equal((await check()).yards?.projects[0]?.integrator?.live, false);
	t.mock.timers.tick(DEVICE_FRESH_MS + 1);
	assert.equal((await check()).capacity, undefined);
	live.id = "main-2";
	assert.equal((await check()).yards?.projects[0]?.integrator?.key, undefined);
	assert.equal(source.lookup("main-1")?.successor, "main-2");
	live.present = false;
	assert.equal((await check()).bases.length, 0);
	rmSync(capacity); rmSync(boardFile);
	assert.equal((await check()).yards?.projects[0]?.trains[0]?.state, "unreadable");
});

// Count file contents, not probes of metadata or a zero-byte EOF check.
function contentReads(t: TestContext) {
	const counts = new Map<string, number>(), paths = new Map<number, string>();
	const count = (path: string) => counts.set(path, (counts.get(path) ?? 0) + 1);
	const { openSync, readSync, readFileSync } = fs;
	t.mock.method(fs, "openSync", (...args: Parameters<typeof openSync>) => { const fd = openSync(...args); paths.set(fd, String(args[0])); return fd; });
	t.mock.method(fs, "readSync", (...args: Parameters<typeof readSync>) => { const n = Reflect.apply(readSync, fs, args); if (n && paths.has(args[0])) count(paths.get(args[0])!); return n; });
	t.mock.method(fs, "readFileSync", (...args: Parameters<typeof readFileSync>) => { const raw = readFileSync(...args); count(String(args[0])); return raw; });
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	return counts;
}

test("a GUI tick reads each file once; a relay event rereads none and one rewrite rereads only its file", async t => {
	const { source, live, boardFile, carFile, capacity, line, config } = fixture(t), counts = contentReads(t);
	await source.read();
	for (const file of [boardFile, carFile, capacity, config]) assert.equal(counts.get(file), 1, file);
	assert.deepEqual([...counts].filter(([, n]) => n > 1), []);
	counts.clear(); live.event++;
	assert.equal((await source.read()).bases[0]?.tabs[0]?.units[0]?.queued?.length, 1);
	assert.deepEqual([...counts], []);
	line("two"); counts.clear();
	assert.equal((await source.read()).board?.[0]?.now, "two");
	assert.deepEqual([...counts], [[capacity, 1]]);
});

test("a relay update does not reread child activity, but a steer changes the next reading", async t => {
	const { pane, live, source, stateDir } = fixture(t);
	pane.agent_session = { value: join(stateDir, "session_main-1.jsonl") };
	const folder = join(stateDir, "artifacts", "main-1"), activity = join(folder, "subagent-activity", "child.json"), steer = join(folder, "subagent-steers", "child.json");
	for (const file of [activity, steer]) mkdirSync(dirname(file), { recursive: true });
	writeFileSync(activity, JSON.stringify({ phase: "done" }));
	utimesSync(activity, new Date(NOW), new Date(NOW));
	writeFileSync(steer, JSON.stringify({ at: NOW }));
	const counts = contentReads(t);
	const child = async () => (await source.read()).bases[0]!.tabs[0]!.units[0]!.subs[0]!;
	assert.equal((await child()).steeredAt, new Date(NOW).toISOString());
	assert.equal(counts.get(activity), 1);
	counts.clear(); live.event++;
	await child();
	assert.deepEqual([...counts], []);
	writeFileSync(steer, JSON.stringify({ at: NOW + 1000 }));
	assert.equal((await child()).steeredAt, new Date(NOW + 1000).toISOString());
	assert.deepEqual([...counts], [[steer, 1]]);
});

test("the display cache preserves train byte limits on warm reads and rejects a swapped link", t => {
	const { stateDir } = fixture(t), file = join(stateDir, "example"), begin = trainFiles();
	writeFileSync(file, "[123]");
	for (const left of [10, 5, 4, 5]) {
		const budget = { files: begin(), left }, plain = { left };
		for (let n = 0; n < 2; n++) {
			assert.deepEqual(readJsonFile(file, 8, budget), readJsonFile(file, 8, plain));
			assert.equal(budget.left, plain.left);
		}
		assert.equal(readJsonFile(file, 4, undefined, budget.files).ok, false);
	}
	if (process.platform !== "win32") {
		renameSync(file, file + ".old");
		fs.symlinkSync(file + ".old", file);
		assert.deepEqual(readJsonFile(file, 8, { left: 10, files: begin() }), { ok: false, reason: "not a regular file" });
	}
});

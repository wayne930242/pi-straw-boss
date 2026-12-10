import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createRedNotice, fileExes, type MemProc, parseMem, procName, RED_NOTICE_FILE, RED_NOTICE_MS, type RedNoticeDeps, topMemory } from "../src/server/rednotice.ts";
import { fakeClock } from "./fake-clock.ts";

// The head tower's notice of a long red (boss 2026-12-09: 「紅燈超過30分鐘就通知 head tower，列出吃記憶體的程式」): once a red has held 30 minutes on this device, one notice to the head tower with what holds it
// and the processes that hold the most memory, each with its owner when it can be told; once per red episode, again only after a known level that is not red and a new red. One `ps` per notice, off the request path.

const MIN = 60_000, GIB = 2 ** 30, HOME = "/Users/u";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The 12-09 table: an OrbStack VM, an e2e Next server under a worktree's node, a worker pi in a worktree, a main's pi, and small fry. */
const TABLE: MemProc[] = [
	{ pid: 1, ppid: 0, rssKb: 20_000, comm: "/sbin/launchd", args: "/sbin/launchd" },
	{ pid: 700, ppid: 1, rssKb: 6_081_740, comm: "/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine", args: "/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine" },
	{ pid: 701, ppid: 1, rssKb: 300_000, comm: "/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper", args: "/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper vmgr -build-id 1" },
	{ pid: 900, ppid: 1, rssKb: 30_000, comm: "-zsh", args: "-zsh" },
	{ pid: 901, ppid: 900, rssKb: 900_000, comm: "/usr/local/bin/node", args: "pi" },
	{ pid: 950, ppid: 901, rssKb: 40_000, comm: "/bin/zsh", args: "/bin/zsh -c cd /Users/u/.herdr/worktrees/skald/e2e-x && npx playwright test" },
	{ pid: 951, ppid: 950, rssKb: 200_000, comm: "/usr/local/bin/node", args: "node /Users/u/.herdr/worktrees/skald/e2e-x/node_modules/.bin/next start -p 3100" },
	{ pid: 952, ppid: 951, rssKb: 3_355_443, comm: "/usr/local/bin/node", args: "next-server (v15.1.0)" },
	{ pid: 960, ppid: 1, rssKb: 450_000, comm: "/usr/local/bin/node", args: "pi" },
	{ pid: 970, ppid: 1, rssKb: 120_000, comm: "/usr/local/bin/node", args: "/usr/local/bin/node /opt/tools/thing.js --token=SECRET123" },
];
const EXES = new Map(TABLE.flatMap((p) => (p.comm.startsWith("/") ? [[p.pid, p.comm] as const] : [])));
const CWDS = new Map([[901, "/Users/u/projects/skald"], [960, "/Users/u/.herdr/worktrees/pi-straw-boss/feat-red-notice"], [700, "/"]]);
const SESSIONS = [{ name: "skald main", cwd: "/Users/u/projects/skald" }, { name: "home", cwd: HOME }];

/** `ps` output as it comes, read as latin1 (one char per byte): the header line's run of `C` marks the comm column, padded by bytes; the command line follows it. */
const HEAD = "C".repeat(60), psRow = (pid: string, comm: string, args: string) => `${pid} ${Buffer.from(comm, "utf8").toString("latin1").padEnd(HEAD.length)} ${Buffer.from(args, "utf8").toString("latin1")}`;
test("ps rows: pid, ppid, resident KB, the executable's path (spaces and non-ASCII kept) and the command line; a row that does not parse is dropped", () => {
	const text = [`${" ".repeat(19)} ${HEAD} `, psRow("  952   951 3355443", "/usr/local/bin/node", "next-server (v15.1.0)"), "  bad row", psRow("  708     1  290912", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --flag"), psRow("    7     1      10", "/tmp/測試 x/sl", "/tmp/測試 x/sl 5"), ""].join("\n");
	assert.deepEqual(parseMem(text), [
		{ pid: 952, ppid: 951, rssKb: 3355443, comm: "/usr/local/bin/node", args: "next-server (v15.1.0)" },
		{ pid: 708, ppid: 1, rssKb: 290912, comm: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --flag" },
		{ pid: 7, ppid: 1, rssKb: 10, comm: "/tmp/測試 x/sl", args: "/tmp/測試 x/sl 5" },
	]);
	assert.deepEqual(parseMem("  952   951 3355443 next-server (v15.1.0)\n"), [{ pid: 952, ppid: 951, rssKb: 3355443, comm: "", args: "next-server (v15.1.0)" }], "no comm column: the command line alone");
});

test("seeded canaries in command arguments never enter the process name", () => {
	let seed = 373;
	const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
	for (let i = 0; i < 64; i++) {
		const secret = `canary-${next().toString(36)}`, gap = [" ", "  ", "\t"][next() % 3]!;
		for (const arg of [secret, `KEY=${secret}`, `https://user:${secret}@example.test/job.js`, `--token=${secret}`, `'${secret} words'`, `"two ${secret}"`, `<<<"${secret}"`]) {
			for (const [cmd, name] of [["node", "node"], ["python3 /opt/run.py", "python3 run.py"], ["curl", "curl"]] as const) {
				const args = `${cmd}${gap}${arg}`, exe = `/usr/bin/${cmd.split(" ")[0]}`;
				assert.equal(procName(exe, args), name, args);
			}
		}
	}
});

test("a process is named by its executable (comm), never its arguments: a title, a script under an interpreter, a bundle", () => {
	assert.equal(procName("/usr/local/bin/node", "next-server (v15.1.0)"), "next-server");
	assert.equal(procName("/usr/local/bin/node", "node /a/node_modules/.bin/vitest run --reporter dot"), "node vitest");
	assert.equal(procName("/usr/local/bin/node", "/usr/local/bin/node /opt/tools/thing.js --token=SECRET123"), "node thing.js");
	assert.equal(procName("/usr/local/bin/node", "/usr/local/bin/node --max-old-space-size=8000"), "node");
	assert.equal(procName("/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper", "/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper vmgr -build-id 1"), "OrbStack Helper");
	assert.equal(procName("-zsh", "-zsh"), "zsh");
	// Command lines carry secrets (connection strings, tokens): an interpreter's first argument is named only when it is a script file, never a bare word.
	const py = "/Library/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python";
	assert.equal(procName(py, "python3 Server=db;Password=hunter2"), "python3");
	assert.equal(procName("/usr/local/bin/node", "node sk-live-abc123"), "node");
	assert.equal(procName(py, "python3 manage.py runserver"), "python3 manage.py");
	assert.equal(procName("/usr/local/bin/node", "node postgres://u:pw@db/app"), "node", "a URL with a password is no path");
	// redwatch-F001 and its P3: a bundle among the arguments names nothing; the bundle comes only from the executable's own path.
	for (const args of ["/usr/bin/xcrun notarytool --password=hunter2 Foo.app/Contents/MacOS/Foo", "/usr/bin/xcrun notarytool Foo.app/Contents/MacOS/Foo"]) {
		assert.equal(procName("/usr/bin/xcrun", args), "xcrun", args);
	}
	assert.equal(procName("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=renderer"), "Google Chrome", "a bundle path with a space still names its bundle");
	assert.equal(procName("/usr/bin/open", "/usr/bin/open -a Foo.app/Contents/MacOS/Foo"), "open");
	assert.equal(procName("", "/usr/bin/xcrun notarytool Foo.app/Contents/MacOS/Foo"), "xcrun", "no comm: the command line's first word only");
	// redwatch-F003: `comm` is argv[0] or a title a process sets (`exec -a`, `process.title`), so procName takes only an executable path checked to be a file; without one, the command line's first word.
	assert.equal(procName("", "x: password=hunter2"), "x:");
	assert.equal(procName("", "ghp_TOKEN 6"), "ghp_TOKEN", "no more than the first word");
	assert.equal(procName("", "-zsh"), "zsh");
});

test("an executable path is trusted only when it is a file: a title or `exec -a` string shaped like a path or bundle is not (redwatch-F003)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "psb-exe-")), real = join(dir, "Foo Bar.app", "Contents", "MacOS", "Foo Bar");
	dirs.push(dir);
	mkdirSync(join(dir, "Foo Bar.app", "Contents", "MacOS"), { recursive: true });
	writeFileSync(real, "");
	const table: MemProc[] = [
		{ pid: 1, ppid: 0, rssKb: 30, comm: real, args: `${real} --token=SECRET` },
		{ pid: 2, ppid: 0, rssKb: 20, comm: "x: user=alice password=hunter2 db", args: "x: user=alice password=hunter2 db" },
		{ pid: 3, ppid: 0, rssKb: 10, comm: "/Applications/Evil.app/Contents/MacOS/ghp_TOKENABC", args: "/Applications/Evil.app/Contents/MacOS/ghp_TOKENABC 6" },
		{ pid: 4, ppid: 0, rssKb: 5, comm: dir, args: "worker --pw=hunter2" },
	];
	const exes = await fileExes(table);
	assert.deepEqual([...exes], [[1, real]]);
	const names = topMemory(table, new Map(), exes, [], 4, HOME).map((p) => p.name);
	assert.deepEqual(names, ["Foo Bar", "x:", "ghp_TOKENABC", "worker"]);
	assert.doesNotMatch(names.join(" "), /hunter2|password|SECRET|Evil/);
});

test("the top consumers by resident size, each with its owner: a worktree by its cwd or an ancestor's command line, a session by its folder, a container VM noted", () => {
	const top = topMemory(TABLE, CWDS, EXES, SESSIONS, 4, HOME);
	assert.deepEqual(top.map((p) => [p.pid, p.name, p.owner, p.vm]), [
		[700, "com.apple.Virtualization.VirtualMachine", undefined, true],
		[952, "next-server", "worktree skald/e2e-x", false],
		[901, "pi", "session «skald main»", false],
		[960, "pi", "worktree pi-straw-boss/feat-red-notice", false],
	]);
});

/** A red notice over fake readings: the device row, the head tower's answer, the clock, the `ps` calls. */
function world(over: Partial<RedNoticeDeps> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "psb-red-")), clock = fakeClock(Date.parse("2026-12-09T01:00:00Z")), told: { text: string; key: string }[] = [], logs: string[] = [];
	dirs.push(dir);
	const w = { dir, clock, told, logs, ps: 0, head: true, answer: true };
	const make = () => createRedNotice({
		dir, now: clock.now, log: (event, facts) => void logs.push(`${event} ${JSON.stringify(facts)}`), ramBytes: 48 * GIB, home: HOME, platform: "darwin",
		head: () => w.head, tellHead: async (text, key) => (told.push({ text, key }), w.answer), sessions: () => SESSIONS,
		procs: async () => (w.ps++, TABLE), exes: async (rows) => new Map(rows.flatMap((p) => (EXES.has(p.pid) ? [[p.pid, EXES.get(p.pid)!] as const] : []))), cwds: async (pids) => new Map(pids.flatMap((p) => (CWDS.has(p) ? [[p, CWDS.get(p)!] as const] : []))), ...over,
	});
	return { w, make };
}
const red = (since: number) => ({ pressure: "red" as const, levelSince: since, load1: 6.7, cores: 14, memPct: 19.2, swapGrowPct: 6.3 });

test("a red told once after 30 minutes, with what holds it and the top memory; no ps before then, none again in the episode, nor after a restart", async () => {
	const { w, make } = world(), notice = make(), since = w.clock.now();
	await notice.look(red(since), []);
	w.clock.advance(RED_NOTICE_MS - MIN);
	await notice.look(red(since), []);
	assert.equal(w.ps, 0, "29 minutes: no ps");
	w.clock.advance(MIN);
	await notice.look(red(since), []);
	assert.equal(w.ps, 1);
	assert.equal(w.told.length, 1);
	const { text, key } = w.told[0]!;
	assert.equal(key, `capacity:red-held:${since}`);
	assert.match(text, /^capacity red-30m · this computer has been red for 30 min \(since \d\d:\d\d\)\. Holding it red: swap grew 6\.3 % of RAM \(3 GB\) in 10 min \(red ≥ 5, clears < 2\.5\)\. Red leaves to amber/);
	assert.match(text, /Under their clear figures: memory available 19\.2 %; load 6\.7 on 14 cores \(0\.48 per core\)\. Memory available is Node's/);
	assert.match(text, /\nTop memory now \(resident size, one ps at \d\d:\d\d\):\n- 5\.8 GB · pid 700 · com\.apple\.Virtualization\.VirtualMachine · a container VM \(OrbStack, Docker\): the memory of the containers in it, not one program\n- 3\.2 GB · pid 952 · next-server · worktree skald\/e2e-x\n- 879 MB · pid 901 · pi · session «skald main»\n/);
	assert.match(text, /\nsb stops nothing that runs: ask the main that owns a process, or the boss, before ending any of them\.$/);
	assert.doesNotMatch(text, /SECRET123|--token|-p 3100/, "no argument reaches the notice");
	assert.ok(existsSync(join(w.dir, RED_NOTICE_FILE)));
	w.clock.advance(20 * MIN);
	await notice.look(red(since), []);
	await make().look(red(w.clock.now() - 5 * MIN), []); // a restart that lost the row's levelSince: the same episode, as no known non-red level came between
	await notice.look({ pressure: undefined, levelSince: undefined }, []);
	await notice.look(red(since), []);
	assert.equal(w.ps, 1, "one ps per notice");
	assert.equal(w.told.length, 1, "once per red episode; an unknown level ends none");
});

test("a known level that is not red ends the episode: the next red is told again after its own 30 minutes", async () => {
	const { w, make } = world(), notice = make();
	await notice.look(red(w.clock.now() - RED_NOTICE_MS), []);
	assert.equal(w.told.length, 1);
	w.clock.advance(15 * MIN);
	await notice.look({ pressure: "amber", levelSince: w.clock.now() }, []);
	assert.equal(existsSync(join(w.dir, RED_NOTICE_FILE)), false);
	assert.match(w.logs.at(-1)!, /^capacity-red-cleared /);
	const again = w.clock.now();
	await notice.look(red(again), []);
	w.clock.advance(RED_NOTICE_MS);
	await notice.look(red(again), []);
	assert.equal(w.told.length, 2);
	assert.equal(w.told[1]!.key, `capacity:red-held:${again}`);
});

test("no head tower: no ps, logged once; a head that does not take it is tried again 10 minutes later with a new ps", async () => {
	const { w, make } = world(), notice = make(), since = w.clock.now() - RED_NOTICE_MS;
	w.head = false;
	await notice.look(red(since), []);
	w.clock.advance(MIN);
	await notice.look(red(since), []);
	assert.equal(w.ps, 0);
	assert.equal(w.logs.filter((l) => l.startsWith("capacity-red-untold ")).length, 1);
	w.head = true;
	w.answer = false;
	await notice.look(red(since), []);
	assert.equal(w.ps, 1);
	w.clock.advance(9 * MIN);
	await notice.look(red(since), []);
	assert.equal(w.ps, 1, "not before 10 minutes");
	w.answer = true;
	w.clock.advance(MIN);
	await notice.look(red(since), []);
	assert.equal(w.ps, 2);
	assert.equal(w.told.length, 2);
	await notice.look(red(since), []);
	assert.equal(w.told.length, 2);
});

test("a ps that fails still tells the red, saying the list was not read; two looks at once run one ps", async () => {
	const { w, make } = world({ procs: async () => { throw new Error("spawn ps ENOENT"); } });
	await make().look(red(w.clock.now() - RED_NOTICE_MS), []);
	assert.match(w.told[0]!.text, /\nTop memory: not read \(spawn ps ENOENT\)\.\n/);
	const two = world(), notice = two.make(), since = two.w.clock.now() - RED_NOTICE_MS;
	await Promise.all([notice.look(red(since), []), notice.look(red(since), [])]);
	assert.equal(two.w.ps, 1);
	assert.equal(two.w.told.length, 1);
});

test("a record that cannot be written still ends the episode's notice: no second notice in the same episode (redwatch-F002)", async () => {
	const { w, make } = world(), notice = make(), since = w.clock.now() - RED_NOTICE_MS;
	mkdirSync(join(w.dir, RED_NOTICE_FILE, "x"), { recursive: true }); // a folder in the record's place: the rename onto it throws
	await notice.look(red(since), []);
	assert.equal(w.told.length, 1);
	assert.ok(w.logs.some((l) => l.startsWith("capacity-red-error ")), "the failed write is logged");
	w.clock.advance(10 * MIN);
	await notice.look(red(since), []);
	w.clock.advance(10 * MIN);
	await notice.look(red(since), []);
	assert.equal(w.told.length, 1, "told once in the episode though its record was not written");
});

test("Windows reads no process table: the notice says so, and no ps runs", async () => {
	const { w, make } = world({ platform: "win32" });
	await make().look(red(w.clock.now() - RED_NOTICE_MS), []);
	assert.equal(w.ps, 0);
	assert.match(w.told[0]!.text, /\nTop memory: not read \(no process table on Windows\)\.\n/);
});

test("the server's capacity watch hands its row to the red notice after its look", { timeout: 60_000 }, async () => {
	const { startCap } = await import("../src/server/capops.ts"), { capDir, writeDevice } = await import("../src/capacity.ts");
	const state = mkdtempSync(join(tmpdir(), "psb-red-cap-")), now = Date.parse("2026-12-09T01:00:00Z"), dir = capDir(join(state, "board"));
	dirs.push(state);
	writeDevice(dir, { v: 1, at: now - 30_000, points: 0, load1: 6.7, cores: 14, pressure: "red", levelSince: now - 31 * MIN, ready: 0, open: 0, unattended: false, mains: [] });
	let told!: (text: string) => void;
	const text = new Promise<string>((resolve) => (told = resolve));
	const stop = startCap({
		stateDir: state, now: () => now, log: () => {}, run: async () => "{}", sessions: async () => [], towers: () => undefined, unattended: () => false, monitorPanes: () => new Set(), watches: () => [], allies: () => [], tellSession: async () => "delivered", every: 3_600_000,
		over: { load: () => ({ load1: 6.7, cores: 14, pressure: "red", memPct: 19.2, swapGrowPct: 6.3 }), mains: async () => [], pool: async () => {}, poolItems: () => undefined },
		red: { head: () => true, tellHead: async (t) => (told(t), true), procs: async () => TABLE, cwds: async () => CWDS, sessions: () => SESSIONS, home: HOME, platform: "darwin" },
	});
	try {
		assert.match(await text, /^capacity red-30m · this computer has been red for 31 min .*\n- 5\.8 GB · pid 700 /s);
	} finally { stop?.(); }
});

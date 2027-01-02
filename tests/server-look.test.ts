import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRemoteTurns } from "../src/link/hooks.ts";
import { MESSAGE_TYPE } from "../src/link/turn.ts";
import { RESTART_EVERY_MS } from "../src/server-look.ts";
import { fileOf, writeRecord } from "../src/server/record.ts";
import { forgetSid, ownerGate } from "../src/server/winprep.ts";
import { startMs } from "../src/server/traingate.ts";
import { startOf } from "../src/startof.ts";
import { writeBoard } from "../src/train/board.ts";
import { type Agent, until, World } from "./fakes.ts";
import { bob, TEAM_HEX } from "./link/holder-world.ts";
import { ServerWorld, sleep } from "./server-world.ts";

// docs/specs/2026-10-26-sb-backend.md, Starting, Stopping, Seeing and restarting the server: what a pi session does about the sb server: its look, /boss server, boss_server.

let world: World;
let sw: ServerWorld;
beforeEach(() => ((world = new World()), (sw = new ServerWorld()), (panes = 0)));
afterEach(async () => {
	await world.stopAll();
	await sw.close();
});

/** What the look reaches the machine with: the server world's spawn, liveness, and timers. */
function reaching(version = "0.44.0") {
	const { slot: _slot, version: _version, by: _by, env: _env, cli: _cli, now: _now, log: _log, ...rest } = sw.ctx({ version });
	return rest;
}
let panes = 0;
function session(id = "a1", over: { version?: string; server?: object | null; env?: Record<string, string> } = {}): Agent {
	const version = over.version ?? "0.44.0";
	return world.agent({
		id, pane: `wA:p${++panes}`, tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME!, ...over.env },
		deps: { stateDir: sw.stateDir, version, adoptMs: 30, server: over.server === undefined ? sw.server(reaching(version)) : (over.server as never) },
	});
}
const plant = (over: Record<string, unknown> = {}) => {
	mkdirSync(sw.slot.dir, { recursive: true });
	writeRecord(sw.slot, { pid: 7, started: "T-7", version: "0.44.0", herdr: sw.slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: fileOf(sw.slot, "log"), socket: "/nowhere.sock", secret: "s".repeat(64), intercomId: "sb-server-00000000", ...over });
};
const text = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text ?? "").join("\n");
const confirm = async (agent: Agent, answer: boolean) => {
	await until(() => agent.dialogs.some((d) => !d.settled), "a confirm");
	const dialog = agent.dialogs.find((d) => !d.settled)!;
	dialog.settle(answer);
	return dialog;
};

test("boss_server retry-tower asks as the registered main, not a member or the boss", async () => {
	const requests: Record<string, unknown>[] = [];
	world.ask = async req => {
		requests.push(req);
		return req.cmd === "cars-register" ? { ok: true, secret: "this-main" } : req.cmd === "main-tower-retry" ? { ok: true, workspace: "wA" } : { ok: false, error: "not available" };
	};
	world.tower("tower-wA", "wA:t7", "wA:p7");
	const main = session(), member = session("a2");
	await main.start(); await member.start(); await main.promote();
	await assert.rejects(member.tool("boss_server", { action: "retry-tower" }), /main/i);
	assert.match(text(await main.tool("boss_server", { action: "retry-tower" })), /wA/);
	const retry = requests.find(r => r.cmd === "main-tower-retry");
	assert.match(String(retry?.turn), /^[0-9a-f-]{36}$/);
	assert.deepEqual(retry, { cmd: "main-tower-retry", turn: retry!.turn, secret: "this-main" });
});

test("an interactive session in Herdr starts the server at session start, and the first pi of the day brings it up", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server to start");
	assert.equal(sw.spawned.length, 1);
	assert.match(sw.spawned[0]!.args[sw.spawned[0]!.args.indexOf("--by") + 1]!, /^session "a1" \(a1\)$/);
	await sleep(150);
	assert.equal(sw.spawned.length, 1, "later looks find it live and start no other");
	assert.equal(a.notices.filter((n) => /sb server/.test(n.text)).length, 0, "nothing is said when the start worked");
});

test("a session without a screen, a subagent, and a session that has no server deps start nothing", async () => {
	const quiet = world.agent({ id: "p1", pane: "wA:p91", tab: "wA:t1", env: { HOME: sw.env.HOME! }, deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, server: sw.server(reaching()) } });
	const sub = world.agent({ id: "s1", pane: "wA:p92", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME!, PI_SUBAGENT_ID: "run-1" }, deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, server: sw.server(reaching()) } });
	const none = session("n1", { server: null });
	await Promise.all([quiet.start(), sub.start(), none.start()]);
	await sleep(200);
	assert.equal(sw.spawned.length, 0);
	assert.ok(!none.tools.has("boss_server"), "no server: no tool");
});

test("B5R3: a tower run (the sb-run flag) looks at nothing: it starts no server that was down, where an ordinary session starts one", async () => {
	const run = session("run1");
	const set = run.flags.set.bind(run.flags);
	run.flags.set = (name, value) => set(name, name === "sb-run" ? "RUN" : value);
	run.flags.set("sb-run", "RUN");
	await run.start();
	await sleep(300);
	assert.equal(sw.spawned.length, 0, "a run starts no server");
	await run.command("server");
	assert.match(run.notices.at(-1)!.text, /A tower run takes no \/boss command/);
	assert.equal(sw.spawned.length, 0, "/boss server is refused in a run, so it starts nothing");
	const plain = session("plain1");
	await plain.start();
	await until(() => sw.spawned.length === 1, "an ordinary session starts the server");
});

test("a session on an older package never starts a server; a record of a gone server in another broker scope does not stop a session from starting one (F6)", async () => {
	plant({ version: "0.45.0", pid: 99 });
	const old = session("old", { version: "0.44.0" });
	await old.start();
	await sleep(200);
	assert.equal(sw.spawned.length, 0);
	assert.equal(old.notices.filter((n) => /older than this session|newer than this session/.test(n.text)).length, 1, "told once, not at every look");

	writeRecord(sw.slot, { pid: 7, started: "T-7", version: "0.44.0", herdr: sw.slot.herdr, mode: "detached", desk: false, intercom: { scope: "team-a", transport: "default" }, log: "/l", socket: "/nowhere", secret: "s".repeat(64), intercomId: "sb-server-00000000" });
	const other = world.agent({ id: "o1", pane: "wA:p93", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME!, PI_INTERCOM_SCOPE_ID: "team-b" }, deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, server: sw.server(reaching()) } });
	await other.start();
	await sleep(200);
	await until(() => sw.spawned.length === 1, "the session starts a server: the record's server is gone, so its scope pins nothing");
	assert.equal(other.notices.filter((n) => /another pi-intercom scope/.test(n.text)).length, 0);
});

test("a server stopped on purpose is left down by the look, and /boss server starts it again", async () => {
	plant({ stopped: true });
	const a = session();
	await a.start();
	await sleep(200);
	assert.equal(sw.spawned.length, 0);
	await a.command("server");
	assert.equal(sw.spawned.length, 1);
	assert.equal(sw.record()?.stopped, undefined);
	assert.match(a.notices.at(-1)!.text, /The sb server started \(pid \d+\)\. sb server: state live, pid \d+, pi-straw-boss 0\.44\.0, detached/);
});

test("a failed start is told once with the reason, and not tried again at every look", async () => {
	sw.crashWith = 7;
	const a = session();
	await a.start();
	await until(() => a.notices.some((n) => /could not start/.test(n.text)), "the notice");
	await sleep(250);
	assert.equal(sw.spawned.length, 1, "no new attempt for a minute");
	assert.equal(a.notices.filter((n) => /could not start/.test(n.text)).length, 1);
	assert.match(a.notices.find((n) => /could not start/.test(n.text))!.text, /exited with code 7/);
});

test("R13-F003: a state folder that belongs to another account is not looked at: told once, nothing sent to its record's pipe, nothing started or written, and no owner read at every look", async () => {
	plant();
	const before = readFileSync(fileOf(sw.slot, "record"), "utf8");
	let reads = 0;
	const gate = () => {
		reads++;
		throw new Error(`could not check ${sw.stateDir} before trusting or writing to it: the folder ${sw.stateDir} belongs to another account (S-1-5-21-9-9-9-1002), not to me`);
	};
	const a = world.agent({ id: "f1", pane: "wA:p94", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME! }, deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, server: { ctx: { ...reaching(), alive: () => true, gate }, cli: "/fake/cli.mjs" } } });
	await a.start();
	await until(() => a.notices.some((n) => /belongs to another account/.test(n.text)), "the notice");
	await sleep(250);
	assert.equal(a.notices.filter((n) => /belongs to another account/.test(n.text)).length, 1, "told once");
	assert.match(a.notices.find((n) => /belongs to another account/.test(n.text))!.text, /was not looked at/);
	assert.equal(sw.spawned.length, 0);
	assert.equal(readFileSync(fileOf(sw.slot, "record"), "utf8"), before, "the record is as it was");
	assert.ok(reads >= 2, "the gate is asked at every look (its memo is what keeps the PowerShell to one)");
});

test("a session on a newer package asks the live server to upgrade, which starts it from the session's package", async () => {
	sw.connectMs = 100; // a new server that takes a while to start, as one on a loaded CI runner does
	const s = await sw.start({ version: "0.43.0" });
	await s.handle.ready;
	const a = session("a1", { version: "0.44.0" });
	await a.start();
	// The new server's record names 0.44.0 from its first write, while it still starts and `restarting` is still there: the upgrade is over when that server is ready.
	await until(() => sw.running.length === 2, "the upgraded server");
	const upgraded = sw.running[1]!;
	assert.equal(await upgraded.handle.ready, true);
	assert.equal(sw.record()?.pid, upgraded.pid);
	assert.equal(sw.record()?.version, "0.44.0");
	assert.equal(sw.record()?.restarting, undefined, "ready clears the upgrade's mark");
	assert.match(readFileSync(fileOf(sw.slot, "log"), "utf8"), /restart reason=upgrade by="session \\?"a1\\?" \(a1\)"/);
});

test("sbr-F001: the version a session judges by is the package.json beside the cli it starts, not the code it loaded: a package replaced by an older one upgrades the server once, not at every look", async () => {
	const s = await sw.start({ version: "0.43.0" });
	await s.handle.ready;
	const root = join(sw.root, "pkg");
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "pi-straw-boss", version: "0.44.0" }));
	// The session loaded 0.45.0; the package on disk (what its spawn starts) is now 0.44.0.
	const a = session("a1", { version: "0.45.0", server: sw.server(reaching("0.44.0"), { root }) });
	await a.start();
	await until(() => sw.record()?.version === "0.44.0" && !sw.record()?.restarting, "the upgrade");
	await sleep(300);
	assert.equal(sw.spawned.length, 1, "one upgrade, then the server is as new as the package");
	assert.equal(a.notices.filter((n) => /sb server/.test(n.text)).length, 0);
});

test("sbr-F001: an upgrade that starts a server no newer than the one it replaced is told once and not asked for again for a minute", async () => {
	const s = await sw.start({ version: "0.44.0" });
	await s.handle.ready;
	// Nothing tells the session that its spawn starts 0.44.0 (a stale cache of the version): the launched server's version is what refuses the loop.
	const a = session("a1", { version: "0.45.0", server: sw.server(reaching("0.44.0")) });
	await a.start();
	await until(() => a.notices.some((n) => /not newer/.test(n.text)), "the notice");
	await sleep(300);
	assert.equal(sw.spawned.length, 1, "no new upgrade for a minute");
	assert.equal(a.notices.filter((n) => /not newer/.test(n.text)).length, 1);
});

test("sbr-NEW-4: a failed upgrade is not asked for again while the record's version and the package's stay the same, however much time passes; a new package version asks again", async (t) => {
	const s = await sw.start({ version: "0.44.0" });
	await s.handle.ready;
	let clock = Date.now();
	const root = join(sw.root, "pkg");
	mkdirSync(root, { recursive: true });
	const disk = (version: string) => writeFileSync(join(root, "package.json"), JSON.stringify({ name: "pi-straw-boss", version }));
	disk("0.45.0");
	// A stale dist: the package says 0.45.0, but what its spawn starts is 0.44.0.
	const a = world.agent({
		id: "a1", pane: "wA:p1", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME! },
		deps: { stateDir: sw.stateDir, version: "0.45.0", adoptMs: 30, now: () => clock, server: sw.server(reaching("0.44.0"), { root }) },
	});
	await a.start();
	await until(() => a.notices.some((n) => /not newer/.test(n.text)), "the notice");
	assert.equal(sw.spawned.length, 1);
	clock += 61_000;
	await sleep(300);
	assert.equal(sw.spawned.length, 1, "a minute later it still does not restart the server");
	const before = a.notices.length; // The first upgrade's expected "not newer" says nothing about the second.
	disk("0.46.0");
	try {
		await until(() => sw.spawned.length === 2, "a new package version asks again");
	} catch (error) {
		// Only fixed labels and counts: notices can quote errors, and the record holds secrets.
		const notices = a.notices.slice(Math.max(before, a.notices.length - 5)).map(({ text }) => {
			if (text.includes("refused the restart")) return "restart-refused";
			if (/no answer within|nothing answered the hello within/.test(text)) return "control-timeout";
			if (text.includes("could not upgrade")) return "upgrade-failed";
			if (/slow to answer|has not answered/.test(text)) return "server-slow";
			if (/was not looked at|another pi-intercom scope|another Herdr socket/.test(text)) return "look-refused";
			return "other";
		});
		const record = sw.record();
		t.diagnostic(`0.46.0 retry: spawns=${sw.spawned.length} live=${!!record && sw.live.has(record.pid)} restarting=${!!record?.restarting} lock=${existsSync(fileOf(sw.slot, "lock"))} new notices=${notices.join(",") || "none"}`);
		throw error;
	}
});

/** An installed package of 0.44.0 that an npm install has half replaced (`whole(false)`). */
function installedPackage() {
	const root = join(sw.root, "node_modules", "pi-straw-boss");
	const whole = (yes: boolean, version = "0.44.0") => {
		rmSync(root, { recursive: true, force: true });
		mkdirSync(join(root, "prompts"), { recursive: true });
		writeFileSync(join(root, "package.json"), JSON.stringify({ name: "pi-straw-boss", version }));
		if (!yes) return;
		mkdirSync(join(root, "dist/server"), { recursive: true });
		mkdirSync(join(root, "dist/gui"), { recursive: true });
		mkdirSync(join(root, "src"), { recursive: true });
		for (const f of ["dist/server/main.mjs", "dist/server/cli.mjs", "dist/gui/index.html", "src/index.ts"]) writeFileSync(join(root, f), "");
	};
	return { root, whole, deps: { root, cli: join(root, "dist/server/cli.mjs") } };
}
async function upgrading() {
	const s = await sw.start({ version: "0.43.0" });
	await s.handle.ready;
	const pkg = installedPackage(), clock = { now: Date.now() };
	pkg.whole(false);
	const a = world.agent({
		id: "a1", pane: "wA:p1", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME! },
		deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, now: () => clock.now, server: sw.server(reaching("0.44.0"), pkg.deps) },
	});
	await a.start();
	await sleep(200);
	return { pkg, clock, told: () => a.notices.filter((n) => /not whole on disk/.test(n.text)).length };
}

test("a package that is not whole is told after 5 minutes of the same gap, once", async () => {
	const { clock, told } = await upgrading();
	clock.now += 4 * 60_000;
	await sleep(200);
	assert.equal(told(), 0);
	clock.now += 61_000;
	await until(() => told() === 1, "the notice");
	await sleep(150);
	assert.equal(told(), 1);
	assert.equal(sw.spawned.length, 0, "nothing was restarted");
});

test("a look with no upgrade due forgets the gap", async () => {
	const { pkg, clock, told } = await upgrading();
	pkg.whole(false, "0.43.0");
	await sleep(200);
	clock.now += 10 * 60_000;
	pkg.whole(false);
	await sleep(200);
	assert.equal(told(), 0);
});

test("a look with no gap forgets it, also while a train holds the upgrade back", async () => {
	const { pkg, clock, told } = await upgrading();
	const gone = runningTrain();
	pkg.whole(true);
	await sleep(200);
	clock.now += 10 * 60_000;
	pkg.whole(false);
	await sleep(50);
	gone();
	await sleep(200);
	assert.equal(told(), 0);
});

// --- /boss server ---

test("/boss server shows the state of a live server in one line", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	await a.command("server");
	assert.match(a.notices.at(-1)!.text, /(?:^|\n| )sb server: state live, pid \d+, pi-straw-boss 0\.44\.0, detached, up \d+ s; log .*server\.log$/);
});

test("F002: /boss server and boss_server status show that the server was started without leaving its starter's job", async () => {
	const direct = await sw.start({ detach: { via: "direct", failure: "Win32_Process.Create returned 21 (pid 0)" } });
	await direct.handle.ready;
	const a = session();
	await a.start();
	await a.command("server");
	assert.match(a.notices.at(-1)!.text, /; warning: the sb server was started without leaving its starter's job \(Win32_Process.Create returned 21 \(pid 0\)\), so it ends with the pane or ssh session that started it; log /);
	const status = JSON.parse(text(await a.tool("boss_server", { action: "status" })));
	assert.equal(status.detach, "direct");
	assert.match(status.warning, /without leaving its starter's job/);
});

test("/boss server stop asks to confirm with the warning, and stops the server on purpose; declined, it leaves it", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	const declined = a.command("server stop");
	const dialog = await confirm(a, false);
	await declined;
	assert.match(String(dialog.second), /Every workspace then loses its live tower, and mains are demoted 15 s later/);
	assert.equal(a.notices.at(-1)!.text, "The sb server was not stopped.");
	assert.equal(sw.record()?.stopped, undefined);
	const stopping = a.command("server stop");
	await confirm(a, true);
	await stopping;
	assert.equal(sw.record()?.stopped, true);
	assert.match(a.notices.at(-1)!.text, /stopped on purpose\. \/boss server starts it again/);
	await sleep(150);
	assert.equal(sw.spawned.length, 1, "no look starts it again");
});

test("/boss server restart [reason] confirms, restarts with the reason and this session as the requester, and clears a stop; --downgrade says it starts from an older package", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	const before = sw.record()!.pid;
	const run = a.command("server restart the logs look odd");
	await confirm(a, true);
	await run;
	assert.notEqual(sw.record()?.pid, before);
	assert.match(readFileSync(fileOf(sw.slot, "log"), "utf8"), /restart reason="the logs look odd" by="session \\?"a1\\?" \(a1\)"/);
	const older = session("a2", { version: "0.43.0" });
	await older.start();
	const down = older.command("server restart --downgrade going back");
	const dialog = await confirm(older, true);
	await down;
	assert.match(String(dialog.second), /OLDER/);
	assert.equal(sw.record()?.version, "0.43.0");
});

// --- boss_server ---

test("boss_server status works with the server down, from the files, and shows the last error and start-error", async () => {
	const a = session("a1", { server: sw.server({ ...reaching(), spawn: () => ({ pid: 1, exited: new Promise(() => {}) }) }) });
	await a.start();
	plant({ lastError: { at: "2026-10-26T00:00:00.000Z", code: "intercom", text: "no broker" } });
	const result = JSON.parse(text(await a.tool("boss_server", { action: "status" })));
	assert.equal(result.state, "gone");
	assert.equal(result.lastError.code, "intercom");
	assert.equal(result.package, "0.44.0");
	assert.ok(!JSON.stringify(result).includes("secret") && !JSON.stringify(result).includes("ssssssss"));
});

test("boss_server logs answers the last lines, at most 200", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	const log = (await import("../src/server/log.ts")).createLog(fileOf(sw.slot, "log"));
	for (let i = 0; i < 300; i++) log.line("event", { n: i });
	assert.equal(text(await a.tool("boss_server", { action: "logs" })).split("\n").length, 200);
	assert.equal(text(await a.tool("boss_server", { action: "logs", lines: 3 })).split("\n").length, 3);
	assert.equal(text(await a.tool("boss_server", { action: "logs", lines: 5000 })).split("\n").length, 200);
	assert.match(text(await a.tool("boss_server", { action: "logs", lines: 1 })), /n=299/);
	assert.equal(text(await a.tool("boss_server", { action: "logs", session: "01a2b3c4", since: "15m" })), "(no line of the log matches)");
	await assert.rejects(a.tool("boss_server", { action: "logs", since: "soon" }), /since: an ISO time/);
});

test("boss_server restart needs a one-line reason of 1 to 200 characters, restarts, and logs the reason with the asking session", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	for (const bad of [undefined, "", "   ", "x".repeat(201), "two\nlines"]) {
		await assert.rejects(a.tool("boss_server", { action: "restart", ...(bad === undefined ? {} : { reason: bad }) }), /needs a reason: 1 to 200 characters on one line/, String(bad));
	}
	const before = sw.record()!.pid;
	const result = await a.tool("boss_server", { action: "restart", reason: "stuck queue, looking at it" });
	assert.match(text(result), /^The sb server restarted: pid \d+, pi-straw-boss 0\.44\.0\.$/);
	assert.notEqual(sw.record()?.pid, before);
	assert.match(readFileSync(fileOf(sw.slot, "log"), "utf8"), /restart reason="stuck queue, looking at it" by="session \\?"a1\\?" \(a1\)"/);
});

test("boss_server restart is taken once a minute, for the whole machine", async () => {
	const a = session(), b = session("a2");
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	await a.tool("boss_server", { action: "restart", reason: "first" });
	await assert.rejects(a.tool("boss_server", { action: "restart", reason: "second" }), /restarted \d+ s ago \(first, by session "a1" \(a1\)\); restarts are taken once a minute at most/);
	// Another session is no way round it: the server's record keeps the last one.
	await b.start();
	await b.tool("boss_server", { action: "restart", reason: "from another" }).then(
		() => assert.fail("the second session got a restart through"),
		(error: Error) => assert.match(error.message, /once a minute at most/),
	);
	// A minute later it is taken again.
	writeRecord(sw.slot, { ...sw.record()!, lastRestart: { at: new Date(Date.now() - RESTART_EVERY_MS - 1000).toISOString(), reason: "old", by: "x" } });
	assert.match(text(await a.tool("boss_server", { action: "restart", reason: "a minute on" })), /restarted/);
});

/** A train that runs on this computer (0.80.17, A3): its board live, written by this test's own process. Returns its removal. */
const runningTrain = (code = "2026-11-07-a") => {
	writeBoard(sw.stateDir, { v: 1, project: "acme", app: "web", code, writer: { session: "sess-train", pid: process.pid, started: new Date(startMs(startOf(process.pid)!)).toISOString() }, updated: new Date().toISOString(), round: 1, cars: [], steps: [] });
	return () => rmSync(join(sw.stateDir, "trainboard", "acme", code), { recursive: true, force: true });
};

test("0.80.17 A3: boss_server restart is refused while a train runs, naming it; the boss's /boss server restart goes ahead and its confirm names the train", async () => {
	const a = session();
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	const before = sw.record()!.pid;
	runningTrain();
	await assert.rejects(a.tool("boss_server", { action: "restart", reason: "roll" }), /a train runs on this computer: acme 2026-11-07-a \(pid \d+\).*ask the boss, whose \/boss server restart goes ahead/);
	assert.equal(sw.record()?.pid, before, "not restarted");
	const run = a.command("server restart roll now");
	const dialog = await confirm(a, true);
	await run;
	assert.match(String(dialog.second), /A train runs \(acme 2026-11-07-a\): it cannot land after the restart, and the car slips the server holds come back only as a private resend list their coordinators read \(train_car state=restart\), unconfirmed until they are resent\./);
	assert.notEqual(sw.record()?.pid, before);
});

test("0.80.17 A3, SBR-F003: a session on a newer package does not upgrade the server while a train runs, logs that once, and upgrades it at a later look once none does", async () => {
	const s = await sw.start({ version: "0.43.0" });
	await s.handle.ready;
	const gone = runningTrain();
	const a = session("a1", { version: "0.44.0" });
	await a.start();
	await sleep(150);
	assert.equal(sw.record()?.version, "0.43.0", "no upgrade while the train runs");
	assert.equal(readFileSync(fileOf(sw.slot, "log"), "utf8").match(/upgrade-deferred trains="acme 2026-11-07-a"/g)?.length, 1, "the server's log says so once for the episode, not at every look");
	gone();
	await until(() => sw.record()?.version === "0.44.0", "the upgrade once the train is gone");
});

test("sbr-F011: two sessions asking for a restart at once get one restart between them: the limit is judged under the lock", async () => {
	const a = session(), b = session("a2");
	await a.start();
	await until(() => sw.record()?.pid, "the server");
	await b.start();
	const results = await Promise.allSettled([a.tool("boss_server", { action: "restart", reason: "from a1" }), b.tool("boss_server", { action: "restart", reason: "from a2" })]);
	assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
	assert.match(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /once a minute at most/);
	assert.equal(sw.spawned.length, 2, "the first start and one restart");
});

test("boss_server restart is refused while the server is stopped on purpose, and starts a server that is down", async () => {
	plant({ stopped: true });
	const a = session();
	await a.start();
	await assert.rejects(a.tool("boss_server", { action: "restart", reason: "please" }), /stopped on purpose; an agent cannot restart it/);
	assert.equal(sw.spawned.length, 0);
	plant();
	const result = await a.tool("boss_server", { action: "restart", reason: "it is down" });
	assert.match(text(result), /The sb server started: pid \d+/);
	assert.equal(sw.spawned.length, 1);
});

// --- remote turns ---

test("a remote turn cannot use boss_server at any level, dispatch included; a local turn can", async () => {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const pi = { events: { on: () => () => {}, emit: () => {} }, on: (t: string, h: (e: unknown, ctx: unknown) => unknown) => void handlers.set(t, h) } as unknown as ExtensionAPI;
	createRemoteTurns({
		pi, now: Date.now, config: () => ({ teams: new Map([[TEAM_HEX, { project: sw.root, share: "status" as const, name: "t" }]]), trust: new Map([[bob.id, "dispatch" as const]]), problems: [] }),
		policy: { read: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } }, home: sw.root, agentDir: sw.root, linkDir: sw.root, gateMs: 40,
		setOrigin: () => {}, tower: () => "tower", log: () => {}, tell: () => {}, ask: async () => ({ ok: false, error: "none" }),
	});
	const call = () => handlers.get("tool_call")!({ toolName: "boss_server", toolCallId: "c", input: { action: "restart", reason: "from a peer" } }, { cwd: sw.root, hasUI: false });
	assert.equal(await call(), undefined, "no remote turn yet: a local call is let through");
	handlers.get("message_start")!({ message: { role: "custom", customType: MESSAGE_TYPE, details: { id: bob.id.padStart(32, "0"), team: TEAM_HEX, from: bob.id, label: "bob", short: bob.id.slice(0, 6) } } }, {});
	const blocked = (await call()) as { block?: boolean; reason?: string };
	assert.equal(blocked.block, true);
	assert.match(String(blocked.reason), /cannot see or restart this computer's sb server/);
});

test("B1 follow-up: a look whose owner read is slow does not freeze the session: a timer set while it runs fires before it ends, and the looks that come meanwhile and after share the one read", async () => {
	plant();
	forgetSid();
	const owner = "S-1-5-21-1111111111-2222222222-3333333333-1001", calls: string[] = [], order: string[] = [];
	const slow = async (file: string) => {
		calls.push(file);
		if (file === "whoami.exe") return `"PC\\me","${owner}"\r\n`;
		// Set while the read runs; due long before it ends, so it fires first unless the session's event loop was held still.
		setTimeout(() => order.push("timer"), 10);
		await sleep(250);
		order.push("owner read done");
		return `${owner}\r\n`;
	};
	const gate = (slot: typeof sw.slot, ms?: number) => ownerGate(slot.stateDir, slow, ms);
	const a = world.agent({ id: "f1", pane: "wA:p95", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME! }, deps: { stateDir: sw.stateDir, version: "0.44.0", adoptMs: 30, server: { ctx: { ...reaching(), gate }, cli: "/fake/cli.mjs" } } });
	await a.start();
	await until(() => order.includes("owner read done"), "the owner read to finish");
	assert.deepEqual(order, ["timer", "owner read done"]);
	await sleep(200);
	assert.equal(calls.filter((c) => c.endsWith("powershell.exe")).length, 1, "the looks every 30 ms during and after the read started one PowerShell");
	assert.equal(a.notices.filter((n) => /sb server/.test(n.text)).length, 0, "and said nothing");
});

test("b1f-F008: a look still reading the owner when the session shuts down does nothing more: the folder is not made again", async () => {
	plant();
	forgetSid();
	const owner = "S-1-5-21-1111111111-2222222222-3333333333-1001";
	let reading = false;
	const slow = async (file: string) => {
		if (file === "whoami.exe") return `"PC\\me","${owner}"\r\n`;
		reading = true;
		await sleep(150);
		return `${owner}\r\n`;
	};
	const a = session("f2", { server: { ctx: { ...reaching(), gate: (slot: typeof sw.slot, ms?: number) => ownerGate(slot.stateDir, slow, ms) }, cli: "/fake/cli.mjs" } });
	await a.start();
	await until(() => reading, "the owner read to start");
	await a.stop();
	await sleep(300);
	assert.equal(sw.spawned.length, 0, "no server was started after the session closed");
	assert.equal(existsSync(join(sw.slot.dir, "server.lock")), false, "and no lock was taken");
});

test("a pair request over Wi-Fi that waits while no overlay is open is told to the session once per request, and a new request is told again (docs/specs/2026-10-30-sb-gui-lan.md, Approval on this computer)", async () => {
	sw.live.add(7);
	plant({ lanNotice: [{ id: "req-1", peer: "192.168.1.23" }] });
	const a = session();
	await a.start();
	await until(() => a.notices.some((n) => /Pair request waiting from 192\.168\.1\.23: run \/boss gui lan/.test(n.text)), "the notice");
	await sleep(150);
	assert.equal(a.notices.filter((n) => /Pair request waiting/.test(n.text)).length, 1, "told once for the request, not at every look");
	plant({ lanNotice: [{ id: "req-1", peer: "192.168.1.23" }, { id: "req-2", peer: "192.168.1.40" }] });
	await until(() => a.notices.some((n) => /waiting from 192\.168\.1\.40/.test(n.text)), "the second request is told", 8000);
	assert.equal(a.notices.filter((n) => /waiting from 192\.168\.1\.23/.test(n.text)).length, 1);
});

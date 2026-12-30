import assert from "node:assert/strict";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { panes, report, type Session as Peer } from "../src/herdr.ts";
import { hostFor } from "../src/hostpick.ts";
import { newMainTab } from "../src/sbcore/newmain.ts";
import { keepViews, showCore } from "../src/sbcore/view.ts";
import { CoreProvider } from "../src/sbcore/surface.ts";
import { openSuccessor, reviveMain } from "../src/reviver.ts";
import { moveHost, recoverMoves, type MoveDeps } from "../src/server/movehost.ts";
import { loadRecord, recordPath, parkRole } from "../src/roles.ts";
import { createDeadWatch } from "../src/server/deadwatch.ts";
import { tellOnce } from "../src/sbcore/recovery.ts";
import { coreHolder } from "../src/sbcore/facts.ts";
import { herdrOperations } from "../src/terminal/herdr.ts";
import { get, reserve, start } from "./host-contract.ts";
import type { Session } from "../src/sbcore/protocol.ts";
import { coreContract, fixture, until } from "./core-contract.ts";
import type { CoreClient } from "../src/sbcore/client.ts";

const bin = process.env.SBCORE_TEST_BIN;
if (!bin) test("real sbcore contract", { skip: "set SBCORE_TEST_BIN to sbcore beside sbcore-holder" }, () => {});
else {
	coreContract(serve);
	test("private core journey: main, worker, handover, rotation, park, wake, loss and view", async t => {
		const f = await fixture(t, serve), dir = f.cwd, root = join(dir, "sessions");
		mkdirSync(root); mkdirSync(join(dir, "roles")); f.h.workspace("wA").worktree = { checkout_path: dir };
		writeFileSync(join(dir, "config.json"), JSON.stringify({ core: { home: dir, bin, newAgents: "core" } }));
		const { run, call } = hostFor({ stateDir: dir, run: f.h.runFor(""), coreWorkers: true });
		// Pin every executable, including the bare pi in a future resume, to this fixture.
		const client = run.core!, request = client.request;
		client.request = (q, ms) => {
			if (q.op === "open") {
				q.vars = { ...q.vars, PATH: `${dir}:/usr/bin:/bin` };
				if (q.argv[0] === "pi") q.argv[0] = join(dir, "pi");
			}
			return request(q, ms);
		};
		const first = await newMainTab(run, "wA", dir, "Trial", dir);
		await first.start(async () => {}, "main", ["--name", "Trial"], {});
		const parent = first.paneId, r = await f.row(parent); await f.ready(parent);
		assert.equal(r.labels.group, "wA"); assert.equal(f.h.typed.length, 1);
		await f.h.runFor("")(["pane", "close", f.h.typed[0]!.pane]); assert.equal((await f.row(parent)).pid, r.pid);
		await showCore(run.herdr!, bin!, client, r, true); assert.equal(f.h.typed.length, 2);
		const workers = new CoreProvider(parent, client, call), kid = await workers.createSurface({ name: "worker", cwd: dir });
		await workers.runScript(kid, "read answer", { scriptPath: join(dir, "job.sh"), scriptPreamble: `# Subagent launch script for test\n# Session: ${dir}/worker.jsonl` });
		assert.equal((await f.row(kid)).labels.tab, parent); await workers.closeSurface(kid);
		const session = "a1b2c3d4-0000-4000-8000-00000000d1ad", file = join(root, `2026-12-01T00-00-00-000Z_${session}.jsonl`);
		writeFileSync(file, JSON.stringify({ type: "session", id: session, cwd: dir }) + "\n");
		const peers: Peer[] = [], sent: string[] = [];
		const env = { run, stateDir: dir, sessionsRoot: root, cwd: dir, workspaceId: "wA", sessions: async () => peers,
			tower: () => ({ id: "tower", name: "tower" }), send: async (_: string, text: string) => { sent.push(text); return { status: "sent" }; },
			sleep: async () => {
				const p = (await panes(run)).find(p => p.agent === "pi" && p.pane_id !== parent);
				if (!p || peers.length) return;
				await f.ready(p.pane_id); await report(run, "pane", p.pane_id, { sb_role: "main" });
				peers.push({ id: session, herdrLocation: { status: "current", paneId: p.pane_id } });
			} };
		const next = await openSuccessor(env, { from: { id: "before", name: "Trial" }, handoff: "handoff.md", reason: "continue" });
		assert.match(sent[0]!, /boss_handover/); await run(["pane", "close", parent]);
		const rotated = await f.row(next.pane);
		await call("pane.send_text", { pane_id: next.pane, text: "rotate" });
		await until(async () => (await f.row(next.pane)).resume?.argv.at(-1) === session || undefined);
		await client.request({ op: "label", id: rotated.id, set: { file } });
		assert.equal((await f.row(next.pane)).pid, rotated.pid);
		const at = Date.now() - 300_000;
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: "main", file, pane: next.pane, tab: next.tab, workspace: "wA", at }));
		parkRole(dir, file, next.pane, at, { session, name: "Trial", why: "later", until: at + 1000, tickets: [], links: [], wake: "due" });
		peers.length = 0; await run(["pane", "close", next.pane]); assert.equal(f.h.panes.filter(p => p.tokens.sb_view).length, 0);
		const wake = await reviveMain(env, { session, reason: "resume", parkAt: at });
		const before = await f.row(wake.pane); assert.equal(before.resume?.argv.at(-1), session);
		await until(async () => (await f.row(wake.pane)).status === "working" || undefined);
		await f.server.kill(before);
		const back = await until(async () => { const s = await f.row(wake.pane); return s.state === "running" && s.pid !== before.pid ? s : undefined; });
		await f.ready(wake.pane); assert.equal(back.life.losses.length, 1); assert.equal(back.life.restored, true);
		const notices: string[] = [], messages: string[] = [];
		for (let restart = 0; restart < 2; restart++) {
			await createDeadWatch({ ...env, root, now: Date.now, recovering: () => false, workspaces: async () => [{ workspace: "wA" }],
				notice: (_, text) => !!notices.push(text), log() {} }).sweep();
			tellOnce(dir, back, "pi", text => !!messages.push(text));
		}
		assert.equal(notices.length, 1); assert.equal(messages.length, 1);
		assert.deepEqual((await client.list()).sessions.filter(s => s.state === "running").map(s => s.pid), [back.pid]);
		await run(["pane", "close", wake.pane]);
	});
	test("move there, kill the server after end, recover in Herdr and move back into core", async t => {
		const f = await fixture(t, serve), { cwd: dir, h } = f;
		mkdirSync(join(dir, "roles")); h.shellPids = true; h.workspace("wA").worktree = { checkout_path: dir };
		writeFileSync(join(dir, "config.json"), JSON.stringify({ core: { home: dir, bin } }));
		const { run } = hostFor({ stateDir: dir, run: h.runFor("") }), client = run.core!, request = client.request;
		client.request = (q, ms) => {
			if (q.op === "open") {
				q.argv[0] = join(dir, "pi"); q.vars = { ...q.vars, PATH: `${dir}:/usr/bin:/bin` };
			}
			return request(q, ms);
		};
		const id = "a1b2c3d4-0000-4000-8000-00000000ce55", file = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`), path = recordPath(dir, file);
		writeFileSync(file, JSON.stringify({ type: "session", id, cwd: dir }) + "\n");
		const first = h.addPane("wA:p1", "wA:t1"), peers: Peer[] = [];
		const joinHerdr = (p: typeof first) => {
			assert.equal(peers.length, 0);
			p.processes = [{ pid: 900000, name: "pi" }]; p.tokens.sb_role = "main"; p.agent_session = { value: file };
			peers.push({ id, pid: 900000, status: "idle", herdrLocation: { status: "current", paneId: p.pane_id } });
		};
		joinHerdr(first); h.onAgentStart = joinHerdr;
		writeFileSync(path, JSON.stringify({ role: "main", file, workspace: "wA", pane: first.pane_id, tab: first.tab_id, terminal: first.terminal_id, at: Date.now() }));
		let release: (() => void) | undefined, lag = 0;
		const d: MoveDeps = { stateDir: dir, root: dir, run, now: Date.now, sessions: async () => peers.slice(),
			served: () => true, check: async () => ({ accepted: true }), alive: pid => peers.some(p => p.pid === pid),
			signal(pid) {
				assert.equal(pid, 900000); const p = h.pane(peers.pop()!.herdrLocation!.paneId!);
				p.processes = []; lag = 300;
				release = () => { p.agent = "shell"; delete p.agent_session; };
			},
			async sleep(ms) {
				if (release && (lag -= ms) <= 0) { release(); release = undefined; }
				const row = (await client.list()).sessions.find(r => r.state === "running");
				if (!row || peers.length) return;
				const paneId = `core:${row.id}`; await f.ready(paneId);
				assert.equal(row.resume?.argv.at(-1), id); assert.equal(row.argv.at(-1), file);
				await client.request({ op: "label", id: row.id, set: { file } }); await report(run, "pane", paneId, { sb_role: "main" });
				peers.push({ id, pid: row.pid, status: "idle", herdrLocation: { status: "current", paneId } });
			} };
		const viewCount = () => h.panes.filter(p => p.tokens.sb_view).length;
		const { pane } = await moveHost(d, id), old = await f.row(pane); assert.equal(viewCount(), 1);
		const child = fork(new URL("./movehost-kill.ts", import.meta.url), [dir, id, pane, String(old.pid)], {
			execArgv: [], cwd: dir, env: { HOME: join(dir, "user"), PI_CODING_AGENT_DIR: dir, PATH: "/usr/bin:/bin", HERDR_SOCKET_PATH: join(dir, "unused") } });
		const exit = once(child, "exit");
		try {
			const [message] = await Promise.race([once(child, "message"), exit]);
			assert.deepEqual(message, { ended: old.id });
		} finally { child.kill("SIGKILL"); await exit; }
		assert.equal(child.signalCode, "SIGKILL"); assert.ok(loadRecord(path)?.moving);
		await until(async () => (await f.row(pane)).state === "ended" || undefined);
		peers.length = 0; await keepViews(run.herdr!, (await client.list()).sessions); assert.equal(viewCount(), 0);
		await recoverMoves(d); assert.equal(peers.length, 1); assert.match(loadRecord(path)!.pane, /^wA:/);
		const moved = await moveHost(d, id); assert.notEqual(moved.pane, pane);
		assert.equal(viewCount(), 1); assert.equal(loadRecord(path)?.moving, undefined);
		assert.deepEqual((await client.list()).sessions.filter(r => r.state === "running").map(r => r.pid), [peers[0]?.pid]);
		await run(["pane", "close", moved.pane]); assert.equal(viewCount(), 0);
	});
	test("the worker survives core restart on its file; script exit ends the row and releases it", async t => {
		const f = await fixture(t, serve), host = f.host(), { paneId } = await reserve(host.run, f.cwd);
		await start(host.run, paneId);
		const pane_id = await herdrOperations(host.run).splitPane(paneId, f.cwd);
		const script = join(f.cwd, "worker's script.sh"), file = join(f.cwd, "worker.jsonl"), ready = join(f.cwd, "ready");
		writeFileSync(script, `trap 'exit 0' TERM\necho $$ > ready\nread -r answer\n`);
		await host.call("pane.run", { pane_id, script, file });
		const first = await f.row(pane_id);
		await until(async () => existsSync(ready) && Number(readFileSync(ready, "utf8")) === first.pid || undefined);
		const identity = async () => {
			const p = await get(host, pane_id);
			assert.equal(p.agent, "pi"); assert.equal(p.agent_session?.value, file);
			assert.equal(coreHolder(await panes(host.run), file), pane_id);
			return p.terminal_id;
		};
		const before = await identity(); await f.away(); await f.back();
		assert.equal(await identity(), before); assert.equal((await f.row(pane_id)).pid, first.pid);
		assert.ok(first.pid > 1); process.kill(first.pid, "SIGTERM");
		await until(async () => (await f.row(pane_id)).state === "ended" || undefined);
		const ps = await panes(host.run);
		assert.ok(!ps.some(p => p.pane_id === pane_id)); assert.equal(coreHolder(ps, file), undefined);
	});
}
async function serve(home: string, core: CoreClient) {
	// A PTY byte recorder, not pi. Its name exercises the same program-name
	// mapping, including after a restore. No paths or profile from the caller.
	const recorder = `#!${process.execPath}
const name = process.argv.at(-1);
if (name === "slow") process.on("SIGHUP", () => {});
if (name === "working" || name === "blocked") process.stdout.write("\\x1b]7501;state=" + name + "\\x07");
process.stdin.setRawMode(true);
process.stdin.on("data", bytes => {
	if (bytes.toString() === "rotate") {
		const b = value => Buffer.from(value).toString("base64");
		const signed = "pid=" + process.pid + ":argv=" + ["pi", "--session", "a1b2c3d4-0000-4000-8000-00000000d1ad"].map(b).join(",") + ":cwd=" + b(process.cwd());
		const mac = require("node:crypto").createHash("sha256").update(signed + ":" + process.env.OSC7577_TOKEN).digest("hex");
		process.stdout.write("\\x1b]7577;" + signed + ":mac=" + mac + "\\x07");
	} else process.stdout.write(bytes.toString("hex"));
});
if (name.endsWith("d1ad.jsonl")) process.stdout.write("\\x1b]7501;state=working\\x07");
process.stdout.write("\\x1b[?2004hready " + [process.env.SBCORE_HOME, process.env.STRAW_BOSS_ROLE, process.env.HERDR_SOCKET_PATH].join(" ") + "\\r\\n");
`;
	const install = () => writeFileSync(join(home, "pi"), recorder, { mode: 0o700 });
	install();
	mkdirSync(join(home, "user"), { mode: 0o700 });
	const env = { HOME: join(home, "user"), TMPDIR: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh", SBCORE_HOME: home };
	let child: ChildProcess;
	async function away() {
		if (!child.pid || child.exitCode !== null || child.signalCode) return;
		const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
	}
	async function back(adopting = 0) {
		child = spawn(resolve(bin!), ["serve", home], { env, cwd: home, stdio: ["ignore", "ignore", "inherit"] });
		await once(child, "spawn");
		await until(async () => {
			assert.equal(child.exitCode, null, "private core exited");
			const l = await core.list().catch(() => undefined);
			return l && l.pid === child.pid && l.adopting === adopting ? l : undefined;
		});
	}
	const alive = (pid: number) => { try { if (pid <= 1) return false; process.kill(pid, 0); return true; } catch { return false; } };
	try { await back(); } catch (e) { await away(); throw e; }
	return {
		away, back,
		breakExec() { writeFileSync(join(home, "pi"), "#!/nonexistent/interpreter\n"); return install; },
		async kill(s: Session) { assert.ok(s.pid > 1); process.kill(s.pid, "SIGKILL"); },
		async silence(s: Session) {
			assert.ok(s.holder > 1); process.kill(s.holder, "SIGSTOP");
			const resume = async () => {
				process.kill(s.holder, "SIGCONT");
				await until(async () => (await core.list()).adopting ? undefined : true);
			};
			try { await away(); await back(1); return resume; }
			catch (e) { process.kill(s.holder, "SIGCONT"); throw e; }
		},
		async close() {
			try {
				if (child.exitCode !== null || child.signalCode) await back();
				const { sessions } = await core.list();
				const owned = sessions.flatMap(s => [s.pid, s.holder]);
				try {
					for (const s of sessions) if (!s.ending && s.state !== "ended") await core.request({ op: "end", id: s.id });
					await until(async () => owned.some(alive) ? undefined : true);
				} finally {
					// Never signal an exited session's historical pid.
					if (owned.some(alive)) for (const s of (await core.list()).sessions) {
						if (s.state !== "running" && s.state !== "starting") continue;
						for (const pid of [s.pid, s.holder]) if (alive(pid)) process.kill(pid, "SIGKILL");
					}
				}
			} finally { await away(); }
		},
	};
}

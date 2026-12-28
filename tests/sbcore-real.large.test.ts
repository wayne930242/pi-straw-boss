import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { panes } from "../src/herdr.ts";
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
process.stdin.on("data", bytes => process.stdout.write(bytes.toString("hex")));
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

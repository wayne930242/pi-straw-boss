import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { once } from "node:events";
import { utimesSync } from "node:fs";
import { whyText } from "../src/linetext.ts";
import { hash } from "../src/skylink/protocol.ts";
import { unavailable } from "../src/skylink/probe.ts";
import { build } from "esbuild";
import { lineOf, openLine } from "../src/lines.ts";
import { runTurn } from "../src/server/turncli.ts";
import type { TestContext } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../src/server/cli.ts";
import { parseTurn } from "../src/server/turnargs.ts";

const args = ["--line", "mac", "--what", "check", "--est", "30s", "--anywhere", "--fresh", "--", "npm", "test"];
test("only a mac command can opt into a fresh borrowed check", () => {
	const a = parseTurn("run", args, {}, 0);
	assert.ok(typeof a !== "string", String(a));
	assert.deepEqual(a.program, ["npm", "test"]);
	assert.equal(typeof parseTurn("run", ["--line", "mac", "--anywhere", "--", "npm", "test"], {}, 0), "object");
	assert.equal(typeof parseTurn("join", args, {}, 0), "string");
	assert.equal(typeof parseTurn("run", args.map(x => x === "mac" ? "gpu" : x), {}, 0), "string");
	assert.equal(typeof parseTurn("run", args.filter(x => x !== "--anywhere"), {}, 0), "string");
});
test("the sb CLI lists an empty set before any pairing", async t => {
	const stateDir = mkdtempSync(join(tmpdir(), "sky-state-"));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	let out = "";
	assert.equal(await run(["skylink", "status"], { stateDir, out: s => out += s, err: () => {} }), 0);
	assert.deepEqual(JSON.parse(out), []);
});

// The fake ssh runs the ordinary login's command or the forced command installed for the test key, never a real connection.
async function world(t: TestContext, fresh = false) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "sky-"))), home = join(root, "host"), stateDir = join(root, "client"), cwd = join(root, "repo");
	const host = join(home, ".skylink"), bin = join(host, "current", "bin"), bundle = join(host, "current", "skylink.mjs");
	for (const path of [bin, stateDir, cwd]) mkdirSync(path, { recursive: true });
	symlinkSync(process.execPath, join(bin, "node"));
	const env = { HOME: stateDir, PATH: `${root}:${process.env.PATH}`, HOST_HOME: home, PI_SESSION_ID: "test", DONT_COPY: "private" };
	const io = { stateDir, env, cwd, releaseFile: join(root, "release.mjs"), err: (s: string) => { log += s; }, out: (s: string) => { output += s; }, signals() {} };
	let log = "", output = "";
	t.after(() => {
		if (existsSync(bundle)) execFileSync(process.execPath, [bundle, "uninstall", "--stop"], { env: { HOME: home, PATH: env.PATH }, timeout: 10000, killSignal: "SIGKILL" });
		rmSync(root, { recursive: true, force: true });
	});
	await build({ entryPoints: ["src/skylink/main.ts"], bundle: true, outfile: bundle, platform: "node", format: "esm", plugins: [{ name: "probe", setup(b) {
		b.onLoad({ filter: /skylink\/probe\.ts$/ }, () => ({ contents: `import {existsSync} from 'node:fs'; export function unavailable(){return existsSync('full') ? 'disk full' : undefined} export function lowDisk(){return existsSync('full')}` }));
		// Publish the actual Node link's pid by operation and run, only once it has the request header.
		b.onLoad({ filter: /skylink\/main\.ts$/ }, a => ({ loader: "ts", contents: `import {writeFileSync,renameSync} from 'node:fs';\n` + readFileSync(a.path, "utf8").replace("process.stdin.pipe(socket);", `
			let pending = '';
			process.stdin.on('data', function mark(chunk) {
				pending += chunk; if (!pending.includes('\\n')) return;
				process.stdin.off('data', mark);
				const {run,op} = JSON.parse(pending.split('\\n')[0]);
				if (run && (op === 'start' || op === 'follow')) {
					const file = '../' + op + '-' + run;
					writeFileSync(file + '.tmp', String(process.pid)); renameSync(file + '.tmp', file);
				}
			});
			process.stdin.pipe(socket);`) }));
		// A half-upload is idle as soon as we ask the test runner to fire its timer.
		b.onLoad({ filter: /skylink\/runner\.ts$/ }, a => ({ loader: "ts", contents: readFileSync(a.path, "utf8").replace("const g = grants(as);", `if (existsSync('idle')) setImmediate(() => { if (socket.timeout) socket.emit('timeout'); }); const g = grants(as);`) }));
	} }] });
	if (fresh) {
		writeFileSync(io.releaseFile, readFileSync(bundle));
		rmSync(host, { recursive: true });
		mkdirSync(join(root, "runtime/bin"), { recursive: true });
		writeFileSync(join(root, "runtime/bin/node"), `#!/usr/bin/env bash\nset -euo pipefail\nif [[ $1 == -v ]]; then echo v24.22.1; else exec '${process.execPath}' "$@"; fi\n`, { mode: 0o755 });
		writeFileSync(join(root, "df"), "#!/usr/bin/env bash\nset -euo pipefail\necho disk 100000000 1 99999999\n", { mode: 0o755 });
		const archive = execFileSync("tar", ["-czf", "-", "runtime"], { cwd: root });
		const target = `${process.platform}-${process.arch}`;
		t.mock.method(globalThis, "fetch", async (url: string) => {
			assert.ok(url.startsWith("https://nodejs.org/dist/v24.22.1/"));
			return new Response(url.endsWith(".txt") ? `${hash(archive)}  node-v24.22.1-${target}.tar.gz\n` : new Uint8Array(archive));
		});
	}
	writeFileSync(join(root, "ssh"), `#!/usr/bin/env bash
set -euo pipefail
export HOME="$HOST_HOME"
cd "$HOME"
case " $* " in
 *" -i "*)
  [[ "$*" == *IdentitiesOnly=yes* && "$*" == *ControlPath=none* ]] || exit 99
  cmd=$(awk -F'"' '/skylink:/ {print $2; exit}' .ssh/authorized_keys)
  [[ -n "$cmd" ]] || exit 98
  for i in 1 2 3; do if [[ -f offline-$i ]]; then rm "offline-$i"; exit 255; fi; done
  if [[ -f empty ]]; then exit 0; fi
  if [[ -f hang ]]; then
    IFS= read -r header
    if [[ $header == *'"op":"stop"'* ]]; then echo stopped >&2; else echo dropped >&2; fi
    exit 255
  fi
  exec bash -c "exec $cmd" ;;
 *" -tt "*) printf 'y\\ny\\nn\\n' | bash -c "\${!#}" ;;
 *) exec bash -c "\${!#}" ;;
esac
`, { mode: 0o700 });
	const git = (...argv: string[]) => execFileSync("git", argv, { cwd, env, encoding: "utf8" }).trim();
	git("init", "-q"); git("config", "user.name", "fixture"); git("config", "user.email", "fixture@example.invalid");
	const commit = () => { git("add", "."); git("commit", "-qm", "unpushed"); return git("rev-parse", "HEAD"); };
	writeFileSync(join(cwd, ".gitignore"), "warm\n");
	writeFileSync(join(cwd, "lock"), "first");
	writeFileSync(join(cwd, "check.cjs"), `console.log('received', require('fs').readFileSync('warm','utf8'), process.env.DONT_COPY); process.exit(Number(process.argv[2]))`);
	const sha = commit();
	const project = { root: cwd, host: "box", lockfile: "lock", install: ["node", "-e", "require('fs').writeFileSync('warm','installed')"], commands: [["node", "check.cjs", "0"], ["node", "check.cjs", "7"]] };
	const config = () => writeFileSync(join(stateDir, "config.json"), JSON.stringify({ skylink: { projects: [project] } })); config();
	const { runSkylink, request, hosts } = await import("../src/skylink/client.ts");
	const cli = (...a: string[]) => runSkylink(a, io);
	assert.equal(await cli("add", "box"), 0, log);
	const box = hosts(stateDir)[0]!;
	const call = (q: object, data?: string) => request(io, box, q, data);
	const { prepare } = await import("../src/skylink/travel.ts");
	const borrow = (code = "0") => prepare(io, ["node", "check.cjs", code], false);
	return { io, host, home, cwd, stateDir, cli, call, config, borrow, project, commit, sha, git, bundle, box, log: () => log, output: () => output };
}

test("a new host receives and verifies the release, and reuses it on re-pair", { skip: process.platform === "win32" }, async t => {
	const w = await world(t, true);
	const id = (await w.call({ op: "hello" })).box;
	assert.equal(await w.cli("add", "box"), 0, w.log());
	assert.equal((await w.call({ op: "hello" })).box, id);
	assert.equal(await w.cli("status", "box"), 0, w.log());
});

test("a disk below either floor and the maintenance window refuse starts", () => {
	const disk = { bsize: 1e6, frsize: 1e6, bavail: 30000, blocks: 200000, bfree: 30000, type: 0, files: 42, ffree: 42 };
	assert.equal(unavailable(new Date(2026, 4, 2, 4), disk, 0, Infinity), "03:45–05:45 maintenance");
	assert.equal(unavailable(new Date(), { ...disk, bavail: 19999 }, 0, Infinity), "low disk");
	assert.equal(unavailable(new Date(), { ...disk, blocks: 500000 }, 0, Infinity), "low disk");
});

function created(path: string) {
	return new Promise<void>((resolve, reject) => {
		const w = watch(join(path, ".."), check), timer = setTimeout(() => { w.close(); reject(new Error(`missing ${path}`)); }, 15000);
		function check() { if (existsSync(path)) { clearTimeout(timer); w.close(); resolve(); } }
		check();
	});
}

test("fake SSH: unpushed green and red, warm install, full disk, revocation, removal", { skip: process.platform === "win32" }, async t => {
	const w = await world(t);
	const status = await w.call({ op: "hello" });
	assert.deepEqual(status.grants, { connect: true, lend: true, duty: false });
	assert.ok(status.pid);
	const green = await w.borrow(); assert.ok(green);
	const result = await green.run(30000, new AbortController().signal);
	assert.equal(result?.code, 0, w.log()); assert.equal(result?.sha, w.sha); assert.match(w.output(), /received installed undefined/);
	const red = await w.borrow("7"); assert.ok(red);
	assert.equal((await red.run(30000, new AbortController().signal))?.code, 7, w.log());
	writeFileSync(join(w.host, "full"), "");
	assert.equal(await green.run(30000, new AbortController().signal), undefined);
	rmSync(join(w.host, "full"));
	writeFileSync(join(w.cwd, "dirty"), "untracked"); assert.equal(await w.borrow(), undefined); rmSync(join(w.cwd, "dirty"));
	assert.equal(await w.borrow("9"), undefined);
	const perms = join(w.host, "permissions.json"), map = JSON.parse(readFileSync(perms, "utf8")), id = Object.keys(map)[0]!;
	map[id] = { connect: true, lend: false, duty: true }; writeFileSync(perms, JSON.stringify(map));
	assert.equal(await green.run(30000, new AbortController().signal), undefined);
	map[id].connect = false; writeFileSync(perms, JSON.stringify(map));
	await assert.rejects(w.call({ op: "hello" }), /connect/);
	assert.equal(await w.cli("remove", "box"), 0, w.log()); assert.equal(existsSync(w.host) ? readdirSync(w.host).join(",") : null, null);
});

test("a disconnected check finishes once; a stop, a lost runner and a cap are not program exits", { skip: process.platform === "win32" }, async t => {
	const w = await world(t), dir = join(w.host, "guest"), marker = join(dir, "running");
	writeFileSync(join(w.cwd, "check.cjs"), `const fs = require('fs'), home = process.env.HOME;
const handle = fs.watch(home, () => { if (fs.existsSync(home+'/go')) handle.close() });
fs.appendFileSync(home+'/running','x');`);
	w.commit();
	const trip = await w.borrow(); assert.ok(trip);
	const begin = async () => {
		const controller = new AbortController(), started = created(marker), result = trip.run(30000, controller.signal);
		await started; rmSync(marker);
		return { controller, result };
	};
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	const mono = t.mock.method(performance, "now", () => Date.now());
	const lost = await begin();
	try {
		assert.doesNotMatch(w.log(), /reconnecting/, "upload EOF must leave the first link open");
		const run = /skylink: box ([a-f0-9]{32}) /.exec(w.log())![1]!;
		const cut = (op: string) => {
			const pid = Number(readFileSync(join(w.home, `${op}-${run}`), "utf8"));
			assert.ok(Number.isSafeInteger(pid) && pid > 1); process.kill(pid, "SIGKILL");
		};
		await w.call({ op: "hello" }); // a status request must not change which link the test cuts
		for (let i = 1; i <= 3; i++) writeFileSync(join(w.home, `offline-${i}`), "");
		cut("start");
		await created(join(w.home, `follow-${run}`));
		for (let s = 0; s < 301; s++) t.mock.timers.tick(1000); // healthy after rejoin, then a second outage
		cut("follow"); writeFileSync(join(dir, "go"), "");
		assert.equal((await lost.result)?.code, 0, w.log()); assert.match(w.log(), /reconnecting/); assert.ok(!existsSync(marker));
	} catch (e) {
		lost.controller.abort(); await lost.result;
		assert.fail(`${e}\n${w.log()}`);
	} finally { mono.mock.restore(); t.mock.timers.reset(); }
	rmSync(join(dir, "go"));
	const cancelled = await begin(); cancelled.controller.abort(); assert.equal(await cancelled.result, undefined);
	const grants = join(w.host, "permissions.json"), old = readFileSync(grants), revoked = await begin();
	writeFileSync(grants, "{}"); assert.equal(await revoked.result, undefined); writeFileSync(grants, old);
	const pid = (await w.call({ op: "hello" })).pid!;
	const dead = await begin(); process.kill(pid, "SIGKILL"); assert.equal(await dead.result, undefined);
	assert.notEqual((await w.call({ op: "hello" })).pid, pid);
	assert.equal(await trip.run(1, new AbortController().signal), undefined);
});

test("a reader in the election cannot exclude both would-be runners", { skip: process.platform === "win32" }, async t => {
	const { DatabaseSync } = await import("node:sqlite");
	const w = await world(t), pid = (await w.call({ op: "hello" })).pid!;
	process.kill(pid, "SIGKILL");
	const reader = new DatabaseSync(join(w.host, "runner.lock"));
	try {
		reader.exec("PRAGMA busy_timeout=5000; BEGIN; SELECT * FROM sqlite_schema");
		const [a, b] = await Promise.all([w.call({ op: "hello" }), w.call({ op: "hello" })]);
		assert.ok(a.pid && a.pid !== pid); assert.equal(a.pid, b.pid);
	} finally { reader.close(); }
});

test("50 pairs of simultaneous starts each elect one runner", { skip: process.platform === "win32" }, async t => {
	const w = await world(t);
	let pid = (await w.call({ op: "hello" })).pid!;
	for (let i = 0; i < 50; i++) {
		process.kill(pid, "SIGKILL");
		const [a, b] = await Promise.all([w.call({ op: "hello" }), w.call({ op: "hello" })]).catch(e => {
			assert.fail(`pair ${i + 1}: ${e}\n${w.log()}\n${readFileSync(join(w.host, "runner.log"), "utf8").slice(-1500)}`);
		});
		assert.equal(a.pid, b.pid); assert.notEqual(a.pid, pid); pid = a.pid!;
	}
});

test("a busy mac line keeps the place for comparison, then only a remote check runs; disagreement blocks just its command", { skip: process.platform === "win32" }, async t => {
	const w = await world(t), line = lineOf(w.stateDir, "mac", w.io.env);
	const req = parseTurn("run", args, w.io.env, Date.now()); assert.ok(typeof req !== "string");
	let holder = line.enter({ ...req.req, key: "first", session: "someone" })!.try().turn!;
	const turn = () => runTurn(["run", ...args.slice(0, -2), "node", "check.cjs", "7"], { ...w.io, sleep: async () => { holder.end("done"); } });
	writeFileSync(join(w.cwd, "warm"), "local");
	assert.equal(await turn(), 7, w.log()); assert.match(w.log(), /comparing locally/);
	holder = line.enter({ ...req.req, key: "fault", session: "someone" })!.try().turn!;
	writeFileSync(join(w.host, "full"), "");
	assert.equal(await turn(), 7); assert.equal(line.look().waiters.length, 0);
	rmSync(join(w.host, "full"));
	const trip = await w.borrow("7"); assert.ok(trip);
	for (let i = 1; i < 10; i++) {
		const r = await trip.run(30000, new AbortController().signal); assert.ok(r?.compare, w.log()); await r.local(7);
	}
	holder = line.enter({ ...req.req, key: "second", session: "someone" })!.try().turn!;
	const code = await runTurn(["run", ...args.slice(0, -2), "node", "check.cjs", "7"], { ...w.io, out() {
		const waiter = line.look().waiters[0]!.entry, old = new Date(Date.now() - 4 * 60000);
		utimesSync(join(w.stateDir, "locks", "lines", "mac", "wait", `${waiter.id}.json`), old, old);
	}, sleep: async () => { throw new Error("a finished loan must not queue a second run"); } });
	assert.equal(code, 7, w.log()); assert.equal(line.look().holders.length, 1); assert.equal(line.look().waiters.length, 0);
	holder.end("done");
	assert.equal((await (await w.borrow())!.run(30000, new AbortController().signal))?.compare, true, "the second command starts at zero");
	const mismatch = await trip.run(30000, new AbortController().signal); assert.ok(mismatch); await mismatch.local(1);
	assert.equal(await w.borrow("7"), undefined); assert.ok(await w.borrow()); assert.match(w.log(), /disabled/);
	assert.equal(await w.cli("reset", "node", "check.cjs", "7"), 0); assert.ok(await w.borrow("7"));
});

const unix = { skip: process.platform === "win32" };
test("repeated long drops get only one final follow beyond the total awake budget", unix, async t => {
	const w = await world(t), trip = await w.borrow(); assert.ok(trip);
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	t.mock.method(performance, "now", () => Date.now());
	const cancel = new AbortController(); let attempts = 0, stops = 0;
	w.io.err = (s: string) => {
		if (s.startsWith("skylink: box ")) writeFileSync(join(w.home, "hang"), "");
		if (s.includes("stopped")) stops++;
		if (!s.includes("dropped")) return;
		if (++attempts > 3) cancel.abort();
		if (attempts === 2) for (let i = 0; i < 902; i++) t.mock.timers.tick(1000);
	};
	// Returning undefined would authorize the caller to repeat the check at home without a stop reply.
	await assert.rejects(trip.run(1000, cancel.signal), /could not confirm/);
	assert.equal(attempts, 3, "one start, one long follow and one last follow"); assert.equal(stops, 1);
});

test("an empty reply means the connection closed", unix, async t => {
	const w = await world(t); writeFileSync(join(w.home, "empty"), "");
	await assert.rejects(w.call({ op: "hello" }), /connection closed/);
});

test("a dead borrower keeps its place but is no longer running on the host", unix, t => {
	const root = mkdtempSync(join(tmpdir(), "dead-borrower-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	let alive = true;
	const line = openLine({ root, line: "mac", alive: () => alive });
	const req = parseTurn("run", args, { PI_SESSION_ID: "test" }, Date.now()); assert.ok(typeof req !== "string");
	const ticket = line.enter(req.req)!; line.change(t => t.put({ ...ticket.entry, away: "box" }));
	const text = () => { const l = line.look(); return whyText(l.waiters[0]!, l, Date.now()).join(" "); };
	assert.match(text(), /runs on box/); alive = false;
	assert.doesNotMatch(text(), /runs on box/); assert.match(text(), /place stands/);
});
test("repair: linked roots match, LFS and gitlinks explain the refusal", unix, async t => {
	const w = await world(t), dir = join(w.cwd, "..", "linked");
	w.git("worktree", "add", "--quiet", "--detach", dir); w.io.cwd = dir;
	assert.ok(await w.borrow(), w.log()); w.io.cwd = w.cwd;
	writeFileSync(join(w.cwd, ".gitattributes"), "lock filter=lfs\n"); w.commit();
	assert.equal(await w.borrow(), undefined); assert.match(w.log(), /LFS/);
	w.git("rm", ".gitattributes"); w.git("update-index", "--add", "--cacheinfo", `160000,${w.sha},sub`); w.git("commit", "-qm", "link");
	assert.equal(await w.borrow(), undefined); assert.match(w.log(), /gitlink/);
});

test("repair: ignored install paths survive, later ignored products do not", unix, async t => {
	const w = await world(t);
	writeFileSync(join(w.cwd, ".gitignore"), "warm\noutput/\n");
	writeFileSync(join(w.cwd, "check.cjs"), `const fs = require('fs'); if (!fs.existsSync('warm')) process.exit(3); if (fs.existsSync('output/stale')) process.exit(4); fs.mkdirSync('output',{recursive:true}); fs.writeFileSync('output/stale','');`);
	w.commit(); const run = async () => (await (await w.borrow())!.run(30000, new AbortController().signal))?.code;
	assert.equal(await run(), 0, w.log()); writeFileSync(join(w.cwd, "readme"), "new"); w.commit(); assert.equal(await run(), 0, w.log());
});

test("repair: comparison bookkeeping cannot turn green red and the list describes the active loan", unix, async t => {
	const w = await world(t), line = lineOf(w.stateDir, "mac", w.io.env);
	const req = parseTurn("run", args, w.io.env, Date.now()); assert.ok(typeof req !== "string");
	const holder = line.enter({ ...req.req, key: "hold", session: "owner" })!.try().turn!;
	writeFileSync(join(w.cwd, "warm"), "local"); let text = "";
	const code = await runTurn(["run", ...args.slice(0, -2), "node", "check.cjs", "0"], { ...w.io, out() {
		const l = line.look(); text = whyText(l.waiters[0]!, l, Date.now()).join(" ");
	}, sleep: async () => {
		holder.end("done"); const folder = join(w.stateDir, "skylink");
		for (const f of readdirSync(folder)) if (/^[a-f0-9]{64}$/.test(f)) rmSync(join(folder, f), { recursive: true });
	} });
	assert.equal(code, 0, w.log()); assert.match(text, /runs on box/); assert.doesNotMatch(text, /turn run ended/);
});

test("repair: a local cap is not a disagreement", unix, async t => {
	const w = await world(t), line = lineOf(w.stateDir, "mac", w.io.env);
	const req = parseTurn("run", args, w.io.env, Date.now()); assert.ok(typeof req !== "string");
	const holder = line.enter({ ...req.req, key: "hold", session: "owner" })!.try().turn!;
	writeFileSync(join(w.cwd, "check.cjs"), "if (process.env.DONT_COPY) setInterval(()=>{},1000)"); w.commit();
	const code = await runTurn(["run", "--line", "mac", "--est", "2s", "--cap", "2s", "--anywhere", "--", "node", "check.cjs", "0"], { ...w.io, sleep: async () => { holder.end("done"); } });
	assert.equal(code, 124); assert.ok(await w.borrow(), w.log());
});

test("repair: ordinary owner grants and revokes, removal prunes interrupted uploads", unix, async t => {
	const w = await world(t), as = Object.keys(JSON.parse(readFileSync(join(w.host, "permissions.json"), "utf8")))[0]!;
	const owner = (...args: string[]) => execFileSync(process.execPath, [w.bundle, ...args], { env: { HOME: w.home, PATH: w.io.env.PATH }, encoding: "utf8", stdio: "pipe" });
	assert.match(owner("grants"), new RegExp(as)); owner("revoke", as, "lend"); assert.equal((await w.call({ op: "hello" })).grants?.lend, false);
	owner("grant", as, "lend"); assert.equal((await w.call({ op: "hello" })).grants?.lend, true);
	await assert.rejects(w.call({ op: "grant", as, grant: "duty" }));
	mkdirSync(join(w.host, `incoming-${"1".repeat(32)}`)); assert.equal(await w.cli("remove", "box"), 0); assert.ok(!existsSync(w.host));
});

test("repair: idle upload, independent setup limit and old result cleanup", unix, async t => {
	const w = await world(t), as = Object.keys(JSON.parse(readFileSync(join(w.host, "permissions.json"), "utf8")))[0]!;
	const run = "7".repeat(32), q = { op: "start", run, v: 1, box: w.box.box, cache: run, cap: 20000, sha: w.sha, program: ["true"], bytes: 5 };
	const sock = createConnection(join(w.host, "runner.sock")); sock.on("error", () => {});
	const done = once(sock, "close"); writeFileSync(join(w.host, "idle"), "");
	sock.write(`${as} ${JSON.stringify(q)}\nabc`); sock.resume();
	const timer = setTimeout(() => sock.destroy(new Error("idle timeout was disabled during upload")), 15000);
	try { await done; } finally { clearTimeout(timer); rmSync(join(w.host, "idle")); }
	await assert.rejects(w.call({ op: "follow", run }), /idle|transfer|close|aborted|lost/i);
	const slow = createConnection(join(w.host, "runner.sock")); let text = "";
	slow.setEncoding("utf8").on("data", s => { text += s; });
	slow.write(`${as} ${JSON.stringify({ ...q, setupMs: 10, run: "9".repeat(32) })}\nabc`);
	await once(slow, "close"); assert.match(text, /setup limit reached/);
	await assert.rejects(w.call({ ...q, run: "b".repeat(32) }), /short transfer/);
	const oversized = join(w.home, "oversized"); writeFileSync(oversized, "123456");
	await assert.rejects(w.call({ ...q, run: "c".repeat(32) }, oversized), /bad transfer/);
	const stale = join(w.host, "runs", as, "a".repeat(32)); mkdirSync(stale); utimesSync(stale, 1, 1);
	await assert.rejects(w.call({ ...q, run: "8".repeat(32), setupMs: 1, bytes: 0, trial: true }), /stopped|setup|aborted/);
	assert.ok(!existsSync(stale));
});

test("repair: an ordinary check ends descendants holding its output rather than losing the exit", unix, async t => {
	const w = await world(t);
	writeFileSync(join(w.cwd, "check.cjs"), `const p = require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}); p.unref(); process.exitCode=7;`); w.commit();
	const r = await (await w.borrow())!.run(3000, new AbortController().signal); assert.equal(r?.code, 7, w.log());
});

test("the guest filter replaces its own table on reload, and the self-test covers System V IPC", () => {
	const script = readFileSync("src/skylink/prepare-linux.sh", "utf8");
	assert.match(script, /<<'FILTER'\ntable inet skylink\ndelete table inet skylink\ntable inet skylink \{/);
	assert.match(script, /^ReloadPropagatedFrom=nftables.service$/m);
	const start = /^ExecStart=(.+)$/m.exec(script)?.[1]; assert.ok(start); assert.ok(script.includes(`ExecReload=${start}\n`));
	assert.match(script, /ipcmk -M /); assert.match(script, /ipcmk -Q/);
	assert.match(script, /ipcrm|RemoveIPC=yes/);
});

test("repair: a live check is stopped when disk falls below the floor", unix, async t => {
	const w = await world(t); writeFileSync(join(w.cwd, "check.cjs"), `require('fs').writeFileSync(process.env.HOME+'/../full',''); setInterval(()=>{},1000)`); w.commit();
	assert.equal(await (await w.borrow())!.run(18000, new AbortController().signal), undefined);
	assert.match(w.log(), /disk/i);
});

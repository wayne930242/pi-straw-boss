import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { openFamily, type Family } from "../procs/family.ts";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, resolve } from "node:path";
import { guardProgram } from "../procs/program.ts";
import { beganOf } from "../startof.ts";
import { closed, grants, keys } from "./owner.ts";
import { argv, type Check, hash, header, limit, load, name, save, version } from "./protocol.ts";
import { unavailable } from "./probe.ts";

const helper = "/usr/local/sbin/skylink-check";
interface Active { cache: string; stop: AbortController; done: Promise<void> }
const active = new Map<string, Active>();
let removing = false, cleaning: Promise<void> | undefined;

export function serve(release: () => void) {
	const box = load("box.json");
	if (!name(box)) throw new Error("invalid installation");
	// The preceding runner may have died while systemd still held its guest services.
	if (closed) execFileSync("/usr/bin/sudo", ["-n", helper, "sweep"], { timeout: 12000, killSignal: "SIGKILL", stdio: "ignore" });
	rmSync("runner.sock", { force: true }); // only the holder of the SQLite lock gets here, even after SIGKILL
	const server = createServer({ allowHalfOpen: true }, socket => {
		socket.on("error", () => {});
		socket.setTimeout(60000, () => socket.destroy());
		void dispatch(socket).catch(error => ({ error: String(error.message) })).then(reply => socket.end(JSON.stringify({ ...reply, v: version, box })));
	});
	server.listen("runner.sock");
	async function dispatch(socket: Socket) {
		const line = await header(socket), as = line.slice(0, 32), q = JSON.parse(line.slice(33));
		if (line[32] !== " " || q.v !== version || removing) throw new Error("wrong protocol or removing");
		if (as === "-".repeat(32) && q.op === "remove") {
			if (active.size && !q.stop) throw new Error("checks running; use --stop");
			removing = true;
			for (const a of active.values()) a.stop.abort();
			await Promise.all([...active.values()].map(a => a.done));
			try {
				await cleaning;
				if (closed) await prune();
				keys();
			} catch (e) { removing = false; throw e; }
			server.close();
			// Only our own names: never recursively remove an existing folder on an owner's machine.
			for (const file of ["current", "box.json", "keys.json", "permissions.json", "runner.log", "runner.sock", "guest", "repositories", "runs", "runner.lock"]) rmSync(file, { recursive: true, force: true });
			release();
			process.chdir("..");
			return {};
		}
		const g = grants(as);
		if (!name(as) || !g.connect) throw new Error("connect denied");
		if (q.op === "hello") {
			const busy = unavailable() ?? (active.size >= 2 || cleaning ? "full" : undefined);
			if (g.lend && busy === "low disk") reclaim();
			return { grants: g, pid: process.pid, busy };
		}
		if (!g.lend || q.box !== box) throw new Error("lend denied or installation changed");
		const home = `runs/${as}`;
		if (q.op === "base" && name(q.cache)) return { base: base(home, q.cache) };
		if (!name(q.run)) throw new Error("bad run id");
		const dir = `${home}/${q.run}`, exit = `${dir}/exit.json`, a = active.get(dir);
		if (q.op === "stop") { a?.stop.abort(); await a?.done; return {}; }
		if (q.op === "start" && !existsSync(dir)) {
			validate(q);
			const why = unavailable();
			if (why || cleaning || active.size >= 2 || [...active.values()].some(x => x.cache === q.cache)) {
				if (why === "low disk") reclaim();
				throw new Error(why ?? "busy");
			}
			mkdirSync(dir, { recursive: true });
			const stop = new AbortController();
			const done = execute(socket, as, dir, q, stop).then(result => {
				if (!q.trial) save(`${home}/${q.cache}.base`, q.sha);
				save(exit, result);
			}).catch(e => { try {
				rmSync(`${home}/${q.cache}.base`, { force: true });
				save(exit, { error: String(e.message) });
			} catch { /* no exit file means lost */ } }).finally(() => active.delete(dir));
			active.set(dir, { stop, done, cache: q.cache });
		} else if (!["start", "follow"].includes(q.op)) throw new Error("unknown operation");
		socket.setTimeout(0);
		await active.get(dir)?.done;
		if (!grants(as).connect || !grants(as).lend) throw new Error("permission revoked");
		if (!existsSync(exit)) throw new Error("lost run");
		const result = load(exit);
		return result.error ? result : { ...result, output: readFileSync(`${dir}/out.log`, "utf8") };
	}
}
function base(home: string, cache: string) {
	try { return load(`${home}/${cache}.base`); } catch { return undefined; }
}
function validate(q: Check) {
	if (!name(q.cache) || !/^[0-9a-f]{40}$/.test(q.sha) || !argv(q.program) || (q.install !== undefined && !argv(q.install)) ||
		!Number.isSafeInteger(q.cap) || q.cap < 1 || q.cap > 86400000 || !Number.isSafeInteger(q.bytes) || q.bytes < 0 || q.bytes > limit) throw new Error("invalid check");
}
function reclaim() {
	if (!active.size && !cleaning) cleaning = prune().catch(() => {}).finally(() => { cleaning = undefined; });
}
async function prune() {
	if (existsSync("runs")) for (const who of readdirSync("runs").filter(name)) {
		for (const f of readdirSync(`runs/${who}`)) if (f.endsWith(".base")) rmSync(`runs/${who}/${f}`);
	}
	const [file, ...args] = closed ? ["/usr/bin/sudo", "-n", helper, "prune"] : [process.execPath, process.argv[1]!, "prune"];
	await new Promise<void>((done, fail) => {
		spawn(file!, args, { stdio: "ignore", timeout: 125000, killSignal: "SIGKILL" }).on("error", fail).on("close", code => code === 0 ? done() : fail(new Error("guest cleanup failed")));
	});
}
async function stopUnit(run: string, child: ChildProcess) {
	// An early stop may race creation of the transient systemd unit.
	for (let tries = 0; tries < 8 && child.exitCode === null && !child.signalCode; tries++) {
		const stopped = await new Promise<boolean>(done => {
			spawn("/usr/bin/sudo", ["-n", helper, "stop", run], { stdio: "ignore", timeout: 5000, killSignal: "SIGKILL" })
				.on("error", () => done(false)).on("close", code => done(code === 0));
		});
		if (stopped) return;
		await delay(150);
	}
}
async function execute(socket: Socket, as: string, dir: string, q: Check, stop: AbortController) {
	const file = `${dir}/input`, log = openSync(`${dir}/out.log`, "wx");
	const timer = setTimeout(() => stop.abort(), q.cap), check = setInterval(() => {
		const g = grants(as);
		if (!g.connect || !g.lend) stop.abort();
	}, 500);
	let child: ChildProcess | undefined, family: Family | undefined, stopping: Promise<unknown> | undefined;
	const kill = () => {
		if (!child) { socket.destroy(); return; }
		stopping = closed ? stopUnit(q.run, child) : family?.end(1000);
	};
	stop.signal.addEventListener("abort", kill);
	try {
		let n = 0;
		const input = openSync(file, "wx");
		try {
			writeSync(input, JSON.stringify({ ...q, cache: cacheOf(as, q.cache) }) + "\n");
			for await (const chunk of socket) {
				n += chunk.length;
				if (n > q.bytes || writeSync(input, chunk) !== chunk.length) throw new Error("bad transfer");
			}
			if (n !== q.bytes) throw new Error("short transfer");
		} finally { closeSync(input); }
		stop.signal.throwIfAborted();
		const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/local/bin`, HOME: resolve("guest"), LANG: "en_US.UTF-8", SB_JOB_THREADS: "4", OMP_NUM_THREADS: "4" };
		if (!closed) mkdirSync(env.HOME, { recursive: true });
		const [exe, ...args] = closed ? ["/usr/bin/sudo", "-n", helper, "run", q.run, String(Math.ceil(q.cap / 1000))] : [process.execPath, process.argv[1]!, "guest"];
		const p = child = spawn(exe!, args, { env, detached: true, stdio: "pipe" });
		const leader = !closed && p.pid ? { pid: p.pid, ...beganOf(p.pid) } : undefined;
		const guard = leader && guardProgram(leader);
		if (leader) family = openFamily({ ...leader, held: () => p.exitCode === null && !p.signalCode, looked: () => guard?.tell(family!.known()) });
		const watch = family && setInterval(() => void family!.look(), 1000);
		let answer = "", size = 0, disk = false;
		p.stdout.on("data", chunk => { if (answer.length < 4096) answer += chunk; else stop.abort(); });
		p.stderr.on("data", (chunk: Buffer) => {
			if (/ENOSPC|No space left on device/.test(chunk.toString())) disk = true;
			try { if ((size += chunk.length) > 16 * 1024 * 1024 || writeSync(log, chunk) !== chunk.length) stop.abort(); }
			catch { stop.abort(); }
		});
		p.stdin.on("error", () => {});
		const stream = createReadStream(file).on("error", () => stop.abort()); stream.pipe(p.stdin);
		const code = await new Promise<number | null>(done => p.once("error", () => done(null)).once("close", done));
		clearInterval(watch); stream.destroy(); await stopping; guard?.ended();
		if (stop.signal.aborted || code !== 0 || disk || unavailable() === "low disk") throw new Error("host stopped or could not prepare check");
		const result = JSON.parse(answer);
		if (!Number.isInteger(result.code) || (!q.trial && result.sha !== q.sha)) throw new Error("no program exit");
		return result;
	} finally {
		clearTimeout(timer); clearInterval(check); closeSync(log); rmSync(file, { force: true });
	}
}
const cacheOf = (as: string, cache: string) => hash(as + cache).slice(0, 32);

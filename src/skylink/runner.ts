import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, resolve } from "node:path";
import { guardProgram } from "../procs/program.ts";
import { beganOf } from "../startof.ts";
import { closed, grants, keys } from "./owner.ts";
import { argv, type Check, header, limit, load, name, save, version } from "./protocol.ts";
import { unavailable } from "./probe.ts";

const helper = "/usr/local/sbin/skylink-check";
interface Active { cache: string; stop: AbortController; done: Promise<void> }
const active = new Map<string, Active>();
let removing = false;

export function serve() {
	const box = load("box.json");
	if (!name(box)) throw new Error("invalid installation");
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
			keys(); server.close();
			rmSync(resolve("."), { recursive: true, force: true });
			return {};
		}
		const g = grants(as);
		if (!name(as) || !g.connect) throw new Error("connect denied");
		if (q.op === "hello") return { grants: g, pid: process.pid, busy: unavailable() ?? (active.size >= 2 ? "full" : undefined) };
		if (!g.lend || q.box !== box) throw new Error("lend denied or installation changed");
		const home = `runs/${as}`;
		if (q.op === "base" && name(q.cache)) return { base: base(home, q.cache) };
		if (!name(q.run)) throw new Error("bad run id");
		const dir = `${home}/${q.run}`, exit = `${dir}/exit.json`, a = active.get(dir);
		if (q.op === "stop") { a?.stop.abort(); await a?.done; return {}; }
		if (q.op === "start" && !existsSync(dir)) {
			validate(q);
			const why = unavailable();
			if (why || active.size >= 2 || [...active.values()].some(x => x.cache === q.cache)) {
				if (!active.size && why === "low disk") prune();
				throw new Error(why ?? "busy");
			}
			mkdirSync(dir, { recursive: true });
			const stop = new AbortController();
			const done = execute(socket, as, dir, q, stop).then(result => {
				if (!q.trial) save(`${home}/${q.cache}.base`, q.sha);
				save(exit, result);
			}).catch(e => { try { save(exit, { error: String(e.message) }); } catch { /* no exit file means lost */ } }).finally(() => active.delete(dir));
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
function prune() {
	const child = closed ? spawn("sudo", ["-n", helper, "prune"]) : spawn(process.execPath, [process.argv[1]!, "prune"]);
	child.on("error", () => {});
}
function control(op: "stop", run: string) {
	return new Promise<void>(done => {
		const p = spawn("sudo", ["-n", helper, op, run], { stdio: "ignore", timeout: 9000, killSignal: "SIGKILL" });
		p.on("error", () => {}).on("close", () => done());
	});
}
async function execute(socket: Socket, as: string, dir: string, q: Check, stop: AbortController) {
	const file = `${dir}/input`, log = openSync(`${dir}/out.log`, "wx");
	const timer = setTimeout(() => stop.abort(), q.cap), check = setInterval(() => {
		const g = grants(as);
		if (!g.connect || !g.lend) stop.abort();
	}, 500);
	let child: ChildProcess | undefined, stopping: Promise<void> | undefined;
	const kill = () => {
		if (!child) { socket.destroy(); return; }
		if (closed) stopping = control("stop", q.run);
		else if (child.pid && child.exitCode === null && !child.signalCode) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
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
		const [exe, ...args] = closed ? ["/usr/bin/sudo", "-n", helper, "run", q.run] : [process.execPath, process.argv[1]!, "guest"];
		const p = child = spawn(exe!, args, { env, detached: true, stdio: "pipe" });
		const guard = !closed && p.pid ? guardProgram({ pid: p.pid, ...beganOf(p.pid) }) : undefined;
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
		stream.destroy(); guard?.ended(); await stopping;
		if (stop.signal.aborted || code !== 0 || disk || unavailable() === "low disk") throw new Error("host stopped or could not prepare check");
		const result = JSON.parse(answer);
		if (!Number.isInteger(result.code) || (!q.trial && result.sha !== q.sha)) throw new Error("no program exit");
		return result;
	} finally {
		clearTimeout(timer); clearInterval(check); closeSync(log); rmSync(file, { force: true });
	}
}
import { hash } from "./protocol.ts";
const cacheOf = (as: string, cache: string) => hash(as + cache).slice(0, 32);

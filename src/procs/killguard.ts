import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSyncExe } from "../exe.mjs";
import { inside, inTestRun, refuse, TEST_ROOT } from "../server/testguard.ts";
import { sameBegan } from "./proc.ts";
import { beganOf, birthsFor, sameNow, startOf } from "../startof.ts";
import { parseLsofCwd } from "./cwd.ts";

// The kill guard of a test run (the pattern of src/server/testguard.ts): a signal goes only to a process the test itself started, which it noted by pid and start time (`noteOwned`), and only while that
// process works inside the run's root. Anything else is refused, recorded under the root (the process fails when it ends unless a test asserted the refusal and took it with `consumeRefusals`), and thrown.
// Outside a test run every function here does nothing; the guard is the one place every signal of src/procs passes.

export const KILLS_DIR = "kills";

/** The facts about a pid the guard needs; injected so a test of the guard signals nothing and reads nothing. */
export interface GuardDeps {
	proc?: NodeJS.ProcessEnv;
	argv?: string[];
	/** The start time of the process now, undefined when it is gone. */
	startOf?: (pid: number) => string | undefined;
	/** Its birth (procs/birth.ts), which decides where the note has one. */
	birthOf?: (pid: number) => string | undefined;
	/** Its working folder now, undefined when it cannot be read. */
	cwdOf?: (pid: number) => string | undefined;
}

// Even with NUL field endings, lsof escapes the name. In the C locale it prints non-ASCII bytes as \xHH. Some names (control-A and literal ^A) print alike: only accept the directory lsof identified.
const escapes: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", "\\": "\\" };
function darwinCwd(pid: number, text: string): string | undefined {
	const fields = /^p(\d+)\0\nfcwd\0D(0x[\da-f]+)\0i(\d+)\0n(\/[ -~]*)\0\n$/.exec(text);
	if (!fields || fields[1] !== String(pid)) return undefined;
	const bytes = fields[4]!.replace(/\\(x[\da-f]{2}|[bfnrt\\])/g, (_, code: string) => code[0] === "x" ? String.fromCharCode(parseInt(code.slice(1), 16)) : escapes[code]!);
	const path = realpathSync.native(new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(bytes, "latin1")));
	const dir = statSync(path, { bigint: true });
	return dir.isDirectory() && dir.dev === BigInt(fields[2]!) && dir.ino === BigInt(fields[3]!) ? path : undefined;
}

const cwdOfSync = (pid: number): string | undefined => {
	try {
		if (process.platform === "linux") return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, "");
		// On macOS -b skips stat of every mount, not the lookup of this pid's cwd. -X would skip the cwd itself.
		const mac = process.platform === "darwin", flags = mac ? ["-bw", "-FpfDni0"] : ["-Fpfn"];
		const text = String(execFileSyncExe("lsof", ["-a", "-d", "cwd", ...flags, "-p", String(pid)], { encoding: "utf8", env: mac ? { ...process.env, LC_ALL: "C" } : process.env, stdio: ["ignore", "pipe", "ignore"], timeout: 5000, killSignal: "SIGKILL" }));
		return mac ? darwinCwd(pid, text) : parseLsofCwd(text).get(pid)?.path;
	} catch {
		return undefined;
	}
};

/** What a note says: who wrote it, and the start time and birth of the process. */
function noteAt(root: string, pid: number): { owner?: string | undefined; started?: string | undefined; birth?: string | undefined } {
	const [owner, started, birth] = readFileSync(join(root, KILLS_DIR, String(pid)), "utf8").split("\n").map((line) => line.trim());
	return { owner, started: started || undefined, birth: birth || undefined };
}
/**
 * Records that this test run started `pid`, with the start time (and birth) it has now (undefined when it cannot be told: the note is then not written, and the pid is not signallable). The note holds the pid of the
 * process that wrote it, so the end-of-run check of a process reaps only its own. Returns the start time noted.
 */
export function noteOwned(pid: number | undefined, { proc = process.env, argv = process.argv, startOf: read = startOf, birthOf }: GuardDeps = {}): string | undefined {
	if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1 || !inTestRun(proc, argv) || !proc[TEST_ROOT]) return undefined;
	const { started: time, birth = "" } = beganOf(pid, { startOf: read, birthOf });
	if (!time) return undefined;
	mkdirSync(join(proc[TEST_ROOT], KILLS_DIR), { recursive: true });
	writeFileSync(join(proc[TEST_ROOT], KILLS_DIR, String(pid)), `${process.pid}\n${time}\n${birth}\n`);
	return time;
}

/** Drops the note of a process that has ended. */
export function forgetOwned(pid: number, proc: NodeJS.ProcessEnv = process.env): void {
	if (proc[TEST_ROOT]) rmSync(join(proc[TEST_ROOT], KILLS_DIR, String(pid)), { force: true });
}

/** Throws unless a signal to `target` (a pid, or `-pgid` for a group) may go out. Does nothing outside a test run. A pid already gone is an ESRCH, not a refusal. */
export function guardSignal(target: number, signal: string, { proc = process.env, argv = process.argv, startOf: read = startOf, birthOf, cwdOf = cwdOfSync }: GuardDeps = {}): void {
	if (!inTestRun(proc, argv)) return;
	const root = proc[TEST_ROOT], pid = Math.abs(target), what = `${signal} to ${target < 0 ? "group" : "pid"} ${pid}`;
	if (!root) return refuse(`a test run without tests/setup.ts would send ${what}: run the tests with \`npm test\` or \`npm run test:one -- <file>\``, proc);
	if (!Number.isSafeInteger(pid) || pid <= 1) return refuse(`a test run would send ${what}`, proc);
	let noted: ReturnType<typeof noteAt> = {};
	try {
		noted = noteAt(root, pid);
	} catch { /* not noted */ }
	if (!noted.started) return refuse(`a test run would send ${what}, a process this test did not start (note it with noteOwned when it does)`, proc);
	const now = read(pid);
	if (now === undefined) {
		if (target < 0) return refuse(`a test run would send ${what}: the group leader is gone, so the other members of the group are not known to be this test's`, proc);
		// An injected reader says the pid is gone. A real ps can also fail on a live pid. Propagate ESRCH from the probe itself rather than sending an unchecked signal.
		if (process.platform !== "darwin" || read !== startOf) return;
		try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") throw error; }
		return refuse(`a test run would send ${what}: the start time is not readable`, proc);
	}
	if (sameBegan(noted, { started: now, birth: birthsFor({ startOf: read, birthOf })(pid) }) !== true) return refuse(`a test run would send ${what}: the pid is another process now than the one this test started (start time differs)`, proc);
	const cwd = cwdOf(pid);
	if (cwd === undefined || !inside(cwd, root)) return refuse(`a test run would send ${what}, a process whose working folder is ${cwd === undefined ? "not readable" : "outside the run's temp root"} (${cwd ?? "?"} vs ${root})`, proc);
}

/** The noted processes that still run with the start time noted; `by` limits it to those one process noted. */
export function leftoverOwned(root: string, by?: number, read: (pid: number) => string | undefined = startOf, births = birthsFor({ startOf: read })): number[] {
	let names: string[] = [];
	try {
		names = readdirSync(join(root, KILLS_DIR));
	} catch { /* none */ }
	return names.filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => {
		let noted: ReturnType<typeof noteAt>;
		try {
			noted = noteAt(root, pid);
		} catch {
			return false; // forgotten between the listing and the read (a child that shares the root)
		}
		return (by === undefined || Number(noted.owner) === by) && Boolean(noted.started) && sameNow({ ...noted, pid }, { startOf: read, birthOf: births }) === true;
	});
}

/** Kills what `leftoverOwned` lists (the group first: a detached one leads its own). The cleanup of a run, not the guarded path. */
export function reapOwned(root: string, by?: number, read?: (pid: number) => string | undefined): number[] {
	const found = leftoverOwned(root, by, read);
	for (const pid of found) for (const target of [-pid, pid]) {
		try { process.kill(target, "SIGKILL"); } catch { /* gone already, or not a group */ }
	}
	return found;
}

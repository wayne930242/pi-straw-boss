import { execFileExe } from "../exe.mjs";
import { refuses, sendSignal } from "./kill.ts";
import { type Began, type Proc, type Ref, refOf, sameBegan } from "./proc.ts";
import { named, programOf, readTable, type Run } from "./table.ts";

// What a program started, as the process groups it is in, for a wrapper that must know when all of it is gone (`turn run`, server/turncli.ts). A program's own group does not hold it all: GNU `timeout`, `heavy run`, a train
// gate and a nested `turn run` each give what they start a group of its own.
//
// The proof that a group is the program's. The program leads a session of its own (it is spawned detached). Only a fork hands a session on, and a process can join only a group of its own session, so a group that holds one
// descendant of the program holds nothing else. A process is a descendant when a look at the process table shows its parent to be one, when it was seen as one and still has its pid and start time (on Linux its birth, procs/birth.ts), or when it stands in
// such a group. A group whose leader has ended keeps its number as long as it has a member, so what stands in it at the next look is still the program's; a leader with another start time means the number was given out again.
//
// The end. SIGTERM after one look would miss a child started between the two. So every group is stopped first (SIGSTOP), and looked at again until a look finds no group that is not: nothing can start anything then. Then each
// group gets SIGTERM and SIGCONT, an inner one before the one it was started from: SIGTERM may end a stopped process at once, and the kernel sends SIGHUP to a stopped group that loses its last parent in the session, which
// would take the inner program's chance to clean up. The grace follows, and the same stop before SIGKILL.
//
// Without a table (`ps` failed) a signal goes to the groups of the last good look while that is under a minute old (`GAP_MS`), and to those this end has stopped: a stopped group cannot end by itself, so its number is still its own.
// The program's number is its own for as long as this process holds the child. No other number is signalled, and never 1 or below or the group this process is in.
//
// A session of its own. What the program left running after its own end may be a server that put itself in one (a daemon). `quiet` does not wait for those; a session shows by its leader, so one whose leader had ended before any look
// saw it is waited for like the rest.
//
// Out of reach: a process in a group of its own whose starter had ended before the first look that could have shown it (a daemon; the wrapper looks after 0.25 s, 0.5 s, 1 s, 2 s, then every 5 s), a process of another
// account (sudo), and work on another machine or in a container, whose processes the daemon there started. The program did not wait for the first, for only a parent can wait. A SIGTERM handler that starts such a process and ends at once is
// a case of the first: the groups run again by then, and the next look comes too late.

export type FamilySignal = "SIGTERM" | "SIGKILL" | "SIGSTOP" | "SIGCONT";
/** A group, by the process that leads or led it, its start time, where it was read, and on Linux its birth. */
export interface Group { pid: number; started?: string; birth?: string }
export interface FamilyDeps {
	/** The program, which leads a session of its own. */ pid: number; started?: string | undefined; birth?: string | undefined;
	/** Whether this process still has it as a child that has not ended: the pid is the program's then, whatever its start time reads. */ held(): boolean;
	/** Every process of the computer; undefined, or a throw, when the table cannot be read. */ read?(): Promise<readonly Proc[] | undefined>;
	/** Sends a signal to the group `-target`. */ send?(target: number, signal: FamilySignal): void; /** Whether a group answers signal 0. */ answers?(pgid: number): boolean;
	/** A clock that never steps back, for the waits and the age of a look. */ now?(): number; sleep?(ms: number): Promise<void>;
	/** Runs after each look that read the table. */ looked?(): void;
}
export type Family = ReturnType<typeof openFamily>;
/** A process of the program that still runs: its pid and its name (never a command line). `apart`: in a session of its own. */
export interface Left { pid: number; program: string; apart?: true }

/** The rows of `table` that are the program's: the `known` ones (pid to start time and birth) still there, what stands in `groups` that were its at the look before, and all that those started. */
export function familyOf(table: readonly Proc[], known: ReadonlyMap<number, Began>, groups: ReadonlySet<number>): Proc[] {
	const by = (key: "pid" | "ppid" | "pgid") => { const rows = new Map<number, Proc[]>(); for (const p of table) { const same = rows.get(p[key]); if (same) same.push(p); else rows.set(p[key], [p]); } return rows; };
	const pids = by("pid"), kids = by("ppid"), members = by("pgid"), out = new Map<number, Proc>(), seen = (p: Proc) => sameBegan(known.get(p.pid) ?? {}, p) === true;
	const queue = table.filter((p) => seen(p) || (groups.has(p.pgid) && (pids.get(p.pgid) ?? []).every(seen)));
	for (const p of queue) { // it grows meanwhile
		if (out.has(p.pid)) continue;
		out.set(p.pid, p);
		queue.push(...(kids.get(p.pid) ?? []), ...(members.get(p.pgid) ?? []));
	}
	return [...out.values()];
}

/** The groups of `rows`, each before the one it was started from. */
export function innerFirst(rows: readonly Proc[]): number[] {
	const group = new Map(rows.map((p) => [p.pid, p.pgid])), depth = new Map(rows.map((p) => [p.pgid, 0]));
	for (let i = 0, more = true; more && i < depth.size; i++) { // two groups that started each other end it by the count
		more = false;
		for (const p of rows) { const up = group.get(p.ppid), at = up === undefined || up === p.pgid ? 0 : depth.get(up)! + 1; if (at > depth.get(p.pgid)!) (depth.set(p.pgid, at), more = true); }
	}
	return [...depth].sort(([, a], [, b]) => b - a).map(([g]) => g);
}

/** The groups of `rows` in another session than the program's, on top of those `known` to be: a session's leader has its own, and what a member of one starts is in it. */
function apartOf(rows: readonly Proc[], program: number, known: Set<number>): Set<number> {
	const group = new Map(rows.map((p) => [p.pid, p.pgid])), leaders = rows.filter((p) => p.pid === p.pgid && p.pid !== program);
	for (const p of leaders) if (p.session) known.add(p.pid);
	for (let size = -1; size !== known.size;) { size = known.size; for (const p of leaders) if (known.has(group.get(p.ppid) ?? 0)) known.add(p.pid); }
	return known;
}

/** `ps` that fails, or is cut off, gives no table: a part of one would read as processes that are gone. */
const whole: Run = (file, args) => new Promise((done, fail) => execFileExe(file, args, { encoding: "utf8", maxBuffer: 1 << 26, deadline: 3000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (error, stdout) => (error ? fail(error) : done(String(stdout)))));
const readAll = async () => { const table = await readTable(whole, { all: true }); return table?.some((p) => p.pid === process.pid) ? table : undefined; };
const groupAnswers = (pgid: number) => { try { process.kill(-pgid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };
/** Looks further apart than this may have a leaderless group's number given out again between them: what is in it is then no longer proven. */
const GAP_MS = 60_000, LOOK_MS = 250;

export function openFamily(d: FamilyDeps) {
	const now = d.now ?? (() => performance.now()), sleep = d.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms))), read = d.read ?? readAll, answers = d.answers ?? groupAnswers, send = d.send ?? sendSignal;
	const own: Began = { ...(d.started ? { started: d.started } : {}), ...(d.birth ? { birth: d.birth } : {}) };
	let known = new Map<number, Began>(d.started || d.birth ? [[d.pid, own]] : []), groups = new Map<number, Began | undefined>([[d.pid, own]]), doubt = new Set<number>(), at = now(), last: Promise<unknown> = Promise.resolve();
	let rows: Proc[] = [], me = { pid: process.pid, pgid: -1 }; /** The groups in a session of their own. */ let apart = new Set<number>(); /** What this end has stopped. */ const stopped = new Set<number>();

	async function once(): Promise<boolean> {
		const from = now(), table = await read().catch(() => undefined);
		if (!table) {
			if (!d.held() && known.delete(d.pid)) d.looked?.(); // the program has ended, so its number proves nothing any more, to the guard either
			return false;
		}
		const root = d.held() ? table.find((p) => p.pid === d.pid) : undefined, stale = from - at > GAP_MS;
		if (root) known.set(d.pid, refOf(root));
		rows = familyOf(table, known, stale ? stopped : new Set(groups.keys()));
		me = { pid: process.pid, pgid: table.find((p) => p.pid === process.pid)?.pgid ?? me.pgid };
		const before = groups;
		const run = new Set(rows.filter((p) => !p.zombie).map((p) => p.pgid));
		known = new Map(rows.map((p) => [p.pid, refOf(p)]));
		groups = new Map(innerFirst(rows).filter((g) => run.has(g)).map((g) => [g, known.get(g) ?? before.get(g)]));
		// A group nobody in it proves any more, and whose leader is not there to tell: it still counts, and is never signalled.
		doubt = new Set([...doubt, ...(stale ? before.keys() : [])].filter((g) => !groups.has(g) && table.some((p) => p.pgid === g && !p.zombie) && !table.some((p) => p.pid === g)));
		apart = apartOf(rows, d.pid, new Set([...apart].filter((g) => groups.has(g))));
		at = from;
		d.looked?.();
		return true;
	}
	/** One look at the process table, after those asked for before it; false when it could not be read. */
	const look = () => { const mine = last.then(once); last = mine.catch(() => {}); return mine; };
	/** The groups whose numbers are proven now; all of the last good look until that is too old. */
	const proven = () => [...groups.keys()].filter((g) => now() - at <= GAP_MS || stopped.has(g) || (g === d.pid && d.held()));
	const signal = (names: readonly FamilySignal[], to: readonly number[] = proven()) => { for (const g of to) for (const name of names) try { refuses(-g, me); send(-g, name); } catch { /* gone, or not ours to signal */ } };
	async function freeze() {
		stopped.clear();
		for (let i = 0; i < 20 && (await look()); i++) {
			const more = [...groups.keys()].filter((g) => !stopped.has(g));
			if (!more.length) return;
			for (const g of more) stopped.add(g);
			signal(["SIGSTOP"], more);
		}
	}
	const all = () => [...groups.keys(), ...doubt], near = () => all().filter((g) => !apart.has(g));
	async function wait(of: () => number[], ms: number, every: number, lookEvery: number): Promise<boolean> {
		for (const end = now() + ms; ; await sleep(every)) {
			if (!of().some(answers)) return true;
			if (now() < end && now() - at < lookEvery) continue;
			if ((await look()) && !of().length) return true; // only zombies answered
			if (now() >= end) return false;
		}
	}
	/** Waits up to `ms` for all of it to end; whether nothing of it runs. */
	const gone = (ms: number) => wait(all, ms, 50, LOOK_MS);
	return {
		look, gone,
		/** `gone`, but for what is in a session of its own. */
		quiet: (ms: number, every = 50, lookEvery = LOOK_MS) => wait(near, ms, every, lookEvery),
		/** The groups that ran at the last look, the program's own left out; `near`: those in a session of their own too. */
		groups: (only?: "near"): Group[] => (only ? near() : all()).filter((g) => g !== d.pid).sort((a, b) => a - b).map((pid) => ((g) => ({ pid, ...(g?.started ? { started: g.started } : {}), ...(g?.birth ? { birth: g.birth } : {}) }))(groups.get(pid))),
		/** What of it still runs, as the last look named it, for a person to read. */
		left: (): Left[] => [
			...rows.filter((p) => !p.zombie && (p.pid !== d.pid || d.held()) && answers(p.pgid)).map((p) => ({ pid: p.pid, program: programOf(named(p)).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").slice(0, 40), ...(apart.has(p.pgid) ? { apart: true as const } : {}) })),
			...[...doubt].map((pid) => ({ pid, program: "a group whose first process has ended" })),
		].sort((a, b) => a.pid - b.pid),
		/** Every process of it seen at the last look. */
		known: (): Ref[] => [...known].map(([pid, { started = "", birth }]) => ({ pid, started, ...(birth ? { birth } : {}) })),
		/** Ends all of it: SIGTERM, and SIGKILL to what is left `graceMs` after this call; whether nothing of it runs. */
		async end(graceMs: number): Promise<boolean> {
			const until = now() + graceMs;
			await freeze();
			signal(["SIGTERM", "SIGCONT"]);
			stopped.clear(); // they run again, and may end
			if (await gone(Math.max(0, until - now()))) return true;
			await freeze();
			signal(["SIGKILL"]);
			return gone(500);
		},
	};
}

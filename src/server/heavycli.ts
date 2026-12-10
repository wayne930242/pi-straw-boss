import { spawn } from "node:child_process";
import { constants } from "node:os";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { resolveExe } from "../exe.mjs";
import { type HeavyClass, heavyOf, matched as matchedOf } from "../heavy.ts";
import { type Caps, capLine, capsOf } from "../heavycaps.ts";
import { heavyDirOf, heavyLines, heavyLog, type HeavyLog, type Held, JITTER_MS, type Look, openTable, ordinal, POLL_MS, readHeavyConfig, stateReadings, type Table } from "../heavyslots.ts";
import { readJobThreads } from "../host/jobenv.ts";
import { isTier } from "../priority.ts";
import { endGroup } from "../procs/group.ts";
import { forgetOwned, noteOwned } from "../procs/killguard.ts";
import { heldDuration } from "./awake.ts";
import { megabytes, readSlotUse, useText } from "./slotuse.ts";
import { lockDirOf } from "./trainlock.ts";

// `cli.mjs heavy run` and `heavy list` (docs/specs/2026-12-05-load-gate.md §4.4, §4.5). `run` is what a heavy `MonitorCreate` runs (heavyguard.ts rewrites it): it waits for a heavy slot, printing a
// JSON progress line at once and then one a minute so the monitor counts it as progress, runs the program in a process group of its own (as the train gate does) with `SB_HEAVY_HELD` set, holds the
// slot for the group's life, releases it, and exits with the program's code (143 when it was stopped). The program gets its runner's caps at the level the slot was taken at, and the line saying
// so comes first (heavycaps.ts; none for a boss or tower bypass). One small Node process for a command that runs minutes to hours. A table that cannot be read
// runs the program without a slot. `list` prints the holders and the waiters, read only. Exit codes: as the program's, 2 usage, 127 a program not found.

const USAGE = `usage: cli.mjs heavy run --class test|build|browser --tier low|normal|high|urgent --session ID [--name NAME] [--label LABEL] [--matched <m>] [--bypass boss|tower] -- PROGRAM [ARG...]   (waits for a heavy slot and runs the program holding it)
       cli.mjs heavy list [--json]   (the heavy slots' holders and waiters)`;
const CLASSES: readonly string[] = ["test", "build", "browser"], FLAGS = /^--(class|tier|session|name|label|matched|bypass)$/, BEAT_MS = 60_000, GRACE_MS = 4000;

export interface HeavyIo {
	stateDir: string; env: NodeJS.ProcessEnv; out(text: string): void; err(text: string): void;
	/** For tests: the table, the clock, the poll's sleep, the program's folder, where the process hears it is asked to end, the job threads and the log. */
	table?: Table; now?(): number; sleep?(ms: number): Promise<void>; cwd?: string; signals?(leave: (signal: string) => void): void; platform?: NodeJS.Platform; threads?(): number; log?: HeavyLog;
}
const realSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const usage = (io: HeavyIo, why?: string) => (io.err(`${why ? `${why}\n` : ""}${USAGE}\n`), 2);

function listText(l: Look, now: number, use: ReturnType<typeof readSlotUse>): string {
	const min = (at: number) => Math.max(0, Math.floor((now - at) / 60_000)), used = (id: string) => ((u) => (u ? [useText(u), `peak ${megabytes(u.peakRssMb)}, ${u.peakProcs} procs`, `cpu ${Math.round(u.cpuS)} s`] : []))(use?.get(id));
	return [
		...(heavyLines(l, now, use)[0] ? heavyLines(l, now, use) : [`heavy 0/${l.count.inForce}: nothing held or waiting`]), `slots ${l.count.inForce} of ${l.count.total} in force (${l.count.level})`,
		...l.holders.map((h) => `held ${h.k}: ${h.label} (${[h.name, h.tier, h.class, ...(h.bypass ? [`bypass ${h.bypass}`] : []), `pid ${h.pid}`, `${Math.floor(heldDuration(now - Date.parse(h.since), use?.get(h.id)?.awakeMs) / 60_000)} min`, ...used(h.id)].filter(Boolean).join(", ")}): ${h.head}`),
		...l.waiters.map((w, i) => `waiting ${i + 1}: ${w.name || w.label} (${w.tier}, ${w.class}) ${w.label} · ${min(w.queuedAt)} min: ${w.head}`),
	].join("\n") + "\n";
}

export async function runHeavy(argv: string[], io: HeavyIo): Promise<number> {
	const now = io.now ?? Date.now, sleep = io.sleep ?? realSleep, [sub, ...rest] = argv;
	const table = () => io.table ?? openTable({ dir: heavyDirOf(lockDirOf(io.stateDir)), ...stateReadings(io.stateDir, now), now, log: heavyLog(io.stateDir, io.env) });
	if (sub === "list") {
		if (rest.some((r) => r !== "--json")) return usage(io, `unknown option ${rest.find((r) => r !== "--json")}`);
		const l = table().look(), use = readSlotUse(io.stateDir, now());
		io.out(rest.length ? `${JSON.stringify({ ...l, use: [...(use?.values() ?? [])] })}\n` : listText(l, now(), use));
		return 0;
	}
	if (sub !== "run") return usage(io, sub ? `unknown heavy command ${sub}` : undefined);
	const flags: Record<string, string> = {};
	let i = 0;
	for (; i < rest.length && rest[i] !== "--"; i += 2) {
		if (!FLAGS.test(rest[i]!) || rest[i + 1] === undefined) return usage(io, `unknown or incomplete option ${rest[i]}`);
		flags[rest[i]!.slice(2)] = rest[i + 1]!;
	}
	const program = rest.slice(i + 1), { class: cls, tier, session, bypass } = flags;
	if (!CLASSES.includes(cls ?? "") || !isTier(tier) || !session?.trim() || session.length > 200 || (bypass !== undefined && bypass !== "boss" && bypass !== "tower") || !program.length) return usage(io, "heavy run needs --class, --tier, --session and a program after --");

	let signalled: string | undefined, wake = () => {};
	const stopped = new Promise<void>((done) => (wake = done));
	(io.signals ?? ((leave) => (["SIGTERM", "SIGINT", "SIGHUP"] as const).forEach((signal) => process.on(signal, () => leave(signal)))))((signal) => ((signalled ??= signal), wake()));

	let held: Held | undefined, caps: Caps | undefined;
	try {
		const t = table();
		if (!io.env.SB_HEAVY_HELD && t.count().total > 0) {
			const head = (program[1] === "-c" ? program[2] ?? "" : program.join(" ")).replace(/\s+/g, " ").trim().slice(0, 80), cwd = io.cwd ?? process.cwd();
			// sb's own wrapper passes no --matched (CONTRACT.md's form of pi-todo-ledger): the rule that matched is found again from the command.
			if (flags.matched === undefined) try { const found = heavyOf(program[1] === "-c" ? program[2] ?? "" : program.join(" "), readHeavyConfig(io.stateDir).rules); if (found) flags.matched = matchedOf(found); } catch { /* no rule read: no matched */ }
			const ticket = t.ticket({ threads: () => io.threads?.() ?? readJobThreads(io.stateDir), session, matched: flags.matched?.slice(0, 100), unit: io.env.PI_SUBAGENT_ID ?? session, name: (flags.name ?? "").slice(0, 80), label: (flags.label ?? `${basename(cwd)} ${basename(program[0]!)}`).slice(0, 80), class: cls as HeavyClass, tier, head, ...(bypass ? { bypass } : {}) });
			try {
				for (let told = -Infinity; ;) {
					const a = ticket.try();
					if (a.held || a.off) { held = a.held; break; } // turned off meanwhile: it runs with no slot (review F003)
					if (now() - told >= BEAT_MS) (told = now(), io.out(`${JSON.stringify({ progress: { message: `waiting for a heavy slot: ${ordinal(a.place)} of ${a.waiting}${flags.matched ? ` · matched: ${flags.matched.slice(0, 100)}` : ""}` } })}\n`));
					await Promise.race([sleep(POLL_MS + Math.floor(Math.random() * JITTER_MS)), stopped]);
					if (signalled) return 128 + constants.signals.SIGTERM;
				}
			} finally {
				ticket.leave();
			}
			if (held?.level && !bypass) try {
				const command = program.map((w) => `'${w.replaceAll("'", `'\\''`)}'`).join(" "); // preserve argv: only the shell classifier decides whether a -c argument is code
				caps = capsOf(command, { level: held.level, threads: held.threads ?? io.threads?.() ?? readJobThreads(io.stateDir), env: io.env, rules: readHeavyConfig(io.stateDir).rules });
				const log = io.log ?? heavyLog(io.stateDir, io.env), line = caps && capLine(caps);
				for (const [name, value] of caps?.kept ?? []) log("heavy-cap-kept", { id: held.id, var: name, value: value.slice(0, 40) });
				if (line) io.out(`${line}\n`);
			} catch { caps = undefined; } // no level read: the slot is held, with no caps
		}
	} catch (error) {
		io.err(`sb: the heavy slots cannot be read (${(error as Error).message}); the command runs without one\n`);
	}
	try {
		if (io.env.SB_HEAVY_SLOT_FILE) try { writeFileSync(io.env.SB_HEAVY_SLOT_FILE, `${JSON.stringify({ at: now(), held: Boolean(held) })}\n`, { mode: 0o600 }); } catch { /* the job's limit then counts from its queue */ } // a link job's time limit counts from here (jobs/exec.ts); nothing is printed
		return await runProgram(program, held, { ...io, env: { ...io.env, ...Object.fromEntries(caps?.set ?? []) } }, stopped);
	} finally {
		held?.release(); // before the process's last line
	}
}

/** Runs the program in a group of its own (where there are groups); a signal to this process ends the group: SIGTERM, then SIGKILL after 4 s. */
async function runProgram(program: string[], held: Held | undefined, io: HeavyIo, stopped: Promise<void>): Promise<number> {
	let file: string;
	try {
		file = resolveExe(program[0]!, { env: io.env });
	} catch (error) {
		io.err(`${(error as Error).message}\n`);
		return 127;
	}
	const group = (io.platform ?? process.platform) !== "win32";
	const child = spawn(file, program.slice(1), { cwd: io.cwd ?? process.cwd(), stdio: "inherit", detached: group, env: { ...io.env, SB_HEAVY_SLOT_FILE: undefined, ...(held ? { SB_HEAVY_HELD: String(held.k), SB_HEAVY_ID: held.id } : {}) } });
	const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((done) => {
		child.once("exit", (code, signal) => done({ code, signal }));
		child.once("error", (error) => done({ code: null, signal: null, error }));
	});
	const pid = child.pid;
	if (pid === undefined) {
		const ended = await exited;
		io.err(`could not start ${program[0]}: ${ended.error?.message ?? "no process"}\n`);
		return 1;
	}
	noteOwned(pid);
	try {
		const first = await Promise.race([exited, stopped.then(() => "stop" as const)]);
		if (first !== "stop") return first.error ? (io.err(`could not start ${program[0]}: ${first.error.message}\n`), 1) : first.code ?? 128 + (first.signal ? constants.signals[first.signal] : 0);
		await endGroup(child, { group, graceMs: GRACE_MS, sleep: realSleep });
		await Promise.race([exited, realSleep(500)]);
		return 128 + constants.signals.SIGTERM;
	} finally {
		forgetOwned(pid);
	}
}

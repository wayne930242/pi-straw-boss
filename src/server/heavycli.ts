import { constants } from "node:os";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { isatty } from "node:tty";
import { type HeavyClass, heavyOf, matched as matchedOf } from "../heavy.ts";
import { resumePlace } from "../heavy/place.ts";
import { passed } from "../heavy/passed.ts";
import { type Caps, capLine, capsOf } from "../heavycaps.ts";
import { heldBy, idsOf, waitsText } from "../heavyhold.ts";
import { full, heavyDirOf, heavyLines, heavyLog, type HeavyLog, type Held, hearersOf, type HeavyRequest, type Holder, JITTER_MS, type Loan, type Look, openTable, ordinal, POLL_MS, readHeavyConfig, type SlotWho, stateReadings, type Table } from "../heavyslots.ts";
import { readJobThreads } from "../host/jobenv.ts";
import { isTier } from "../priority.ts";
import { endGroup } from "../procs/group.ts";
import { forgetOwned } from "../procs/killguard.ts";
import { codeOf, startProgram } from "../procs/program.ts";
import { beganOf } from "../startof.ts";
import { heldDuration } from "./awake.ts";
import { megabytes, readSlotUse, useText } from "./slotuse.ts";
import { lockDirOf } from "./trainlock.ts";
import { cliCommand } from "./version.ts";

// `cli.mjs heavy run` and `heavy list` (docs/specs/2026-12-05-load-gate.md §4.4, §4.5). `run` is what a heavy `MonitorCreate` runs (heavyguard.ts rewrites it): it waits for a heavy slot, printing a
// JSON progress line at once and then one a minute so the monitor counts it as progress, runs the program in a process group of its own (as the train gate does) with `SB_HEAVY_HELD` set, holds the
// slot for the group's life, releases it, and exits with the program's code (143 when it was stopped). The program gets its runner's caps at the level the slot was taken at, and the line saying
// so comes first (heavycaps.ts; none for a boss or tower bypass). One small Node process for a command that runs minutes to hours. A table that cannot be read
// runs the program without a slot. A command that would wait, but passed already on the same inputs as still-green says, takes no slot and does not run (heavy/passed.ts): its line is printed and the exit code is 0. `list` prints the holders and the waiters, read only. Exit codes: as the program's, 2 usage, 127 a program not found.

const USAGE = `usage: cli.mjs heavy run --class test|build|browser --tier low|normal|high|urgent --session ID [--name NAME] [--label LABEL] [--matched <m>] [--bypass boss|tower] -- PROGRAM [ARG...]   (waits for a heavy slot and runs the program holding it)
       cli.mjs heavy list [--json]   (the heavy slots' holders and waiters)`;
const CLASSES: readonly string[] = ["test", "build", "browser"], FLAGS = /^--(class|tier|session|name|label|matched|bypass)$/, BEAT_MS = 60_000, GRACE_MS = 4000;

export interface HeavyIo {
	stateDir: string; env: NodeJS.ProcessEnv; out(text: string): void; err(text: string): void;
	/** For tests: the table, the clock, the poll's sleep, the program's folder, where the process hears it is asked to end, the job threads, the log, whether the output goes to a terminal, and how long still-green may take to answer. */
	table?: Table; now?(): number; sleep?(ms: number): Promise<void>; cwd?: string; signals?(leave: (signal: string) => void): void; platform?: NodeJS.Platform; threads?(): number; log?: HeavyLog; terminal?: boolean; askMs?: number;
}
const realSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const usage = (io: HeavyIo, why?: string) => (io.err(`${why ? `${why}\n` : ""}${USAGE}\n`), 2);

function listText(l: Look, now: number, use: ReturnType<typeof readSlotUse>): string {
	const min = (at: number) => Math.max(0, Math.floor((now - at) / 60_000)), used = (id: string) => ((u) => (u ? [useText(u, now), `peak ${megabytes(u.peakRssMb)}, ${u.peakProcs} procs`, `cpu ${Math.round(u.cpuS)} s`] : []))(use?.get(id));
	return [
		...heavyLines(l, now, use), ...(l.holders.length || l.waiters.length ? [] : [`heavy 0/${l.count.inForce}: nothing held or waiting`]), `slots ${l.count.inForce} of ${l.count.total} in force (${l.count.level})`,
		...l.holders.map((h) => `held ${h.k}: ${h.label} (${[h.name, h.tier, h.class, ...(h.bypass ? [`bypass ${h.bypass}`] : []), `pid ${h.pid}`, `${Math.floor(heldDuration(now - Date.parse(h.since), use?.get(h.id)?.awakeMs) / 60_000)} min`, ...used(h.id)].filter(Boolean).join(", ")}): ${h.head}`),
		...l.waiters.map((w, i) => `waiting ${i + 1}: ${w.name || w.label} (${w.tier}, ${w.class}) ${w.label} · ${min(w.queuedAt)} min: ${w.head}`),
	].join("\n") + "\n";
}

export async function runHeavy(argv: string[], io: HeavyIo): Promise<number> {
	const now = io.now ?? Date.now, [sub, ...rest] = argv;
	if (sub === "list") {
		if (rest.some((r) => r !== "--json")) return usage(io, `unknown option ${rest.find((r) => r !== "--json")}`);
		const l = tableOf(io).look(), use = readSlotUse(io.stateDir, now());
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

	const stop = stopOf(io);
	if (!bypass && await answered(program, io, stop, () => slotsFull(io, { class: cls as HeavyClass, session, ...heldFor(program, io.env, session) }))) return 0;
	if (stop.came()) return STOPPED;
	const place = !bypass && program[0] === "sh" && program[1] === "-c" && program.length === 3 ? resumePlace(io.stateDir, session, program[2]!, now()) : {};
	const taken = await takeSlot(program, { ...place, class: cls as HeavyClass, tier, session, name: flags.name ?? "", ...(flags.label !== undefined ? { label: flags.label } : {}), ...(flags.matched !== undefined ? { matched: flags.matched } : {}), ...(bypass ? { bypass } : {}) }, io, stop);
	if (taken === "stopped") return STOPPED;
	const { held, caps } = taken;
	try {
		const at = now(), note = (pid?: number) => { if (io.env.SB_HEAVY_SLOT_FILE) try { writeFileSync(io.env.SB_HEAVY_SLOT_FILE, `${JSON.stringify({ at, held: Boolean(held), pid, ...(pid !== undefined && io.env.SB_HEAVY_SLOT_BEGAN ? beganOf(pid) : {}) })}\n`, { mode: 0o600 }); } catch { /* the job's limit then counts from its queue */ } };
		note(); // a link job's time limit counts from here (jobs/exec.ts), and a ship lane ends what the program leaves in its group (ship/run.ts), known by its start time, which is read only where that lane asks: on Windows it costs a PowerShell; nothing is printed
		return await runProgram(program, held, { ...io, env: { ...io.env, ...Object.fromEntries(caps?.set ?? []) } }, stop.asked, note);
	} finally {
		held?.release(); // before the process's last line
	}
}

/** The exit code of a wrapper that was told to end. */
export const STOPPED = 128 + constants.signals.SIGTERM;
/** The signal that asks this process to end: a promise to race a wait with, and whether it came. */
export interface Stop { asked: Promise<void>; came(): boolean }
export function stopOf(io: Pick<HeavyIo, "signals">): Stop {
	let came = false, wake = () => {};
	const asked = new Promise<void>((done) => (wake = done));
	(io.signals ?? ((leave) => (["SIGTERM", "SIGINT", "SIGHUP"] as const).forEach((signal) => process.on(signal, () => leave(signal)))))(() => ((came = true), wake()));
	return { asked, came: () => came };
}
/** Whether the program passed already on the same inputs, asked when it would have to wait (`waits`); still-green's line then goes to stderr, where it writes it itself. */
export async function answered(program: readonly string[], io: HeavyIo, stop: Stop, waits: () => boolean): Promise<boolean> {
	const asking = new AbortController();
	void stop.asked.then(() => asking.abort());
	const line = await passed(program, { cwd: io.cwd ?? process.cwd(), env: io.env, platform: io.platform, signal: asking.signal, terminal: io.terminal ?? (isatty(1) || isatty(2)), ms: io.askMs, waits });
	if (line !== undefined) io.err(`${line}\n`);
	return line !== undefined;
}
const tableOf = (io: HeavyIo) => io.table ?? openTable({ dir: heavyDirOf(lockDirOf(io.stateDir)), ...((log) => ({ ...stateReadings(io.stateDir, io.now ?? Date.now, log), log }))(heavyLog(io.stateDir, io.env)), now: io.now ?? Date.now });

/** Whether a heavy program of this process would have to wait for its slot now. */
export const slotsFull = (io: HeavyIo, who?: SlotWho) => !io.env.SB_HEAVY_HELD && full(() => tableOf(io), who);
/** The program as a shell command, for the heavy detector. Plain words stay bare: the rules of `capacity.heavy` see no quoted ones. */
export const quoted = (program: readonly string[]) => program.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)).join(" ");
/** What a hold is asked for a program: the text it runs, the words as they were `typed`, and every id of its session. */
export const heldFor = (program: readonly string[], env: NodeJS.ProcessEnv, session: string, typed: readonly string[] = program) => ({ command: program[1] === "-c" ? program[2] ?? "" : quoted(program), typed: typed.join(" "), ids: idsOf(env, session) });

export interface SlotAsk extends Pick<HeavyRequest, "class" | "tier" | "session" | "name" | "bypass" | "matched" | "queuedAt"> { label?: string; /** The program as it was typed, where that differs. */ typed?: readonly string[]; /** The session's intercom id, where that is another one. */ to?: string; /** A held slot whose command is idle until this program ended (turncli.ts), of those that are lent to nobody: the program runs on it when none is free. */ lend?(holders: readonly Holder[]): Holder | undefined }
/** Waits for the program's heavy slot, with a progress line at once and then one a minute; nothing is held when it needs none (it runs inside a slot, or the slots are off) or the table cannot be read. The caps of the level it was taken at are said on `out`. */
export async function takeSlot(program: readonly string[], ask: SlotAsk, io: HeavyIo, stop: Stop): Promise<{ held?: Held | undefined; lent?: Loan | undefined; caps?: Caps | undefined } | "stopped"> {
	const now = io.now ?? Date.now, sleep = io.sleep ?? realSleep, { session, tier, bypass } = ask;
	let held: Held | undefined, lent: Loan | undefined, level: Held["level"], caps: Caps | undefined, { matched } = ask;
	try {
		const t = tableOf(io);
		if (!io.env.SB_HEAVY_HELD && t.count().total > 0) {
			const head = (program[1] === "-c" ? program[2] ?? "" : program.join(" ")).replace(/\s+/g, " ").trim().slice(0, 80), cwd = io.cwd ?? process.cwd();
			// sb's own wrapper passes no --matched (CONTRACT.md's form of pi-todo-ledger): the rule that matched is found again from the command.
			if (matched === undefined) try { const found = heavyOf(program[1] === "-c" ? program[2] ?? "" : program.join(" "), readHeavyConfig(io.stateDir).rules, null); if (found) matched = matchedOf(found); } catch { /* no rule read: no matched */ }
			const ticket = t.ticket({ ...(ask.queuedAt !== undefined ? { queuedAt: ask.queuedAt } : {}), threads: () => io.threads?.() ?? readJobThreads(io.stateDir), session, matched: matched?.slice(0, 100), unit: io.env.PI_SUBAGENT_ID ?? session, name: ask.name.slice(0, 80), label: (ask.label ?? `${basename(cwd)} ${basename(program[0]!)}`).slice(0, 80), class: ask.class, tier, head, hears: hearersOf(ask.to ?? session, io.env), ...heldFor(program, io.env, session, ask.typed), ...(bypass ? { bypass } : {}) });
			try {
				for (let told = -Infinity, said = ""; ;) {
					const a = ticket.try(), by = a.held || a.off ? undefined : a.holds;
					if (a.held || a.off) { held = a.held; level = held?.level; break; } // turned off meanwhile: it runs with no slot (review F003)
					const idle = by ? undefined : ask.lend?.(a.holders.filter((h) => !a.lent.has(h.id)));
					if (idle && (lent = t.borrow(idle))) { level = a.count.level; break; }
					const ids = by?.map((h) => h.id).join() ?? "";
					if (ids !== said && (said = ids)) (told = -Infinity, io.out(`sb: ${waitsText(by!, idsOf(io.env, session), cliCommand(), now())}\n`));
					if (now() - told >= BEAT_MS) (told = now(), io.out(`${JSON.stringify({ progress: { message: by ? `waiting: ${by.map((h) => heldBy(h, now())).join(", ")}: ${by[0]!.why}` : `waiting for a heavy slot: ${ordinal(a.place)} of ${a.waiting}${matched ? ` · matched: ${matched.slice(0, 100)}` : ""}` } })}\n`));
					await Promise.race([sleep(POLL_MS + Math.floor(Math.random() * JITTER_MS)), stop.asked]);
					if (stop.came()) return "stopped";
				}
			} finally {
				ticket.leave();
			}
			if (level && !bypass) try {
				const command = program.map((w) => `'${w.replaceAll("'", `'\\''`)}'`).join(" "); // preserve argv: only the shell classifier decides whether a -c argument is code
				caps = capsOf(command, { level, threads: held?.threads ?? io.threads?.() ?? readJobThreads(io.stateDir), env: io.env, rules: readHeavyConfig(io.stateDir).rules });
				const log = io.log ?? heavyLog(io.stateDir, io.env), line = caps && capLine(caps);
				for (const [name, value] of caps?.kept ?? []) log("heavy-cap-kept", { id: held?.id ?? lent?.id, var: name, value: value.slice(0, 40) });
				if (line) io.out(`${line}\n`);
			} catch { caps = undefined; } // no level read: the slot is held, with no caps
		}
	} catch (error) {
		io.err(`sb: the heavy slots cannot be read (${(error as Error).message}); the command runs without one\n`);
	}
	return { held, lent, caps };
}

/** Runs the program in a group of its own (where there are groups); a signal to this process ends the group: SIGTERM, then SIGKILL after 4 s. */
async function runProgram(program: string[], held: Held | undefined, io: HeavyIo, stopped: Promise<void>, started: (pid: number) => void): Promise<number> {
	const p = await startProgram(program, { cwd: io.cwd ?? process.cwd(), env: { ...io.env, SB_HEAVY_SLOT_FILE: undefined, SB_HEAVY_SLOT_BEGAN: undefined, ...(held ? { SB_HEAVY_HELD: String(held.k), SB_HEAVY_ID: held.id } : {}) }, platform: io.platform, err: io.err });
	if (typeof p === "number") return p;
	started(p.pid);
	try {
		const first = await Promise.race([p.exited, stopped.then(() => "stop" as const)]);
		if (first !== "stop") return first.error ? (io.err(`could not start ${program[0]}: ${first.error.message}\n`), 1) : codeOf(first);
		await endGroup(p.child, { group: p.group, graceMs: GRACE_MS, sleep: realSleep });
		await Promise.race([p.exited, realSleep(500)]);
		return STOPPED;
	} finally {
		forgetOwned(p.pid);
	}
}

import { incomplete } from "../sbcore/facts.ts";
import { inCore } from "../sbcore/ids.ts";
import { type HerdrApi, type HerdrWorld, isStandin, type Pane, releaseStandin, reportStandin, type Sleep, STANDIN_HEAD } from "../herdr.ts";
import type { Locale } from "../locale.ts";
import { alive as pidAlive } from "../remote.ts";
import { processReader, type ProcessSource } from "../terminal/herdr-processes.ts";
import type { Log } from "./log.ts";
import { type JobMeter, metered } from "./costmeter.ts";
import type { ServiceStatus } from "./runtypes.ts";
import { type Standin, standinReport } from "./standin.ts";
import { giveBackGate, handGate, holdGate, idleShell, nameOf, pollGate, refusedGate, SHELLS, settleGate, typeGate } from "./typegate.ts";

/** Headless runs: how long after a viewer call made its pane the one typing may still happen (Herdr's lost Enter), and the command as typed there, so the viewer takes the shell's place (`exec`) and no shell is left behind it. */
export const ONCE_MS = 60_000;
export const execOf = (command: string, platform: NodeJS.Platform = process.platform) => (platform === "win32" ? `${command}; exit` : `exec ${command}`);

export { idleShell };

// The standing pane between runs (docs/how-it-works.md, The standing pane; docs/specs/2026-10-26-sb-backend.md, The tower service). A tower's standing pane is no bare shell: the server types the tower prompt's
// command into it (`cli.mjs prompt`, src/towerprompt/), and while that process polls, it reports a stand-in agent `tower` on the pane, so the tower keeps its row in Herdr's Agents list (and in the
// net view) between runs. Herdr clears a reported agent about a second after the pane's foreground is back at its idle shell prompt, whatever the label (docs of Herdr, "Release on exit", and checked on
// 0.9.5), so the label is kept by the prompt being there, and the server has the prompt come back whenever the pane is free: after a run, a Herdr restart, a crashed prompt. It never types into a pane
// that runs something, that has an agent, or that the boss took with Ctrl+D (parked until a run takes the pane or Herdr restarts), and it releases the stand-in and has the prompt leave before a run starts pi there (Herdr starts an agent only in an
// available shell).

export interface StandingTimers {
	/** How often the server looks at every standing pane. */
	intervalMs: number;
	/** How long after its last poll the prompt still counts as there. */
	presentMs: number;
	/** How long after the command was typed nothing is typed again; each typing with no poll after it doubles the wait, up to `launchMaxMs`. */
	launchMs: number;
	launchMaxMs: number;
	/** How long a run's start waits for the prompt to leave, and then again after Ctrl+C. */
	leaveMs: number;
	/** How long a run's start waits for the prompt's process to be gone once the prompt said it is leaving, and the settle after: zsh has the terminal back before it reads, and a command typed in that moment loses its Enter. */
	exitMs: number;
	settleMs: number;
	/** How long a reported stand-in stands before it is reported again (Herdr keeps it without a refresh; the report also repairs a label Herdr lost). */
	refreshMs: number;
	/** How long a resident tower's hand-over is waited on for its pi to leave the pane, and how long the pane it freed is believed to be a bare shell after that (Windows lists the shell alone whatever runs under it). */
	handMs: number;
}
export const STANDING: StandingTimers = { intervalMs: 3000, presentMs: 6000, launchMs: 15_000, launchMaxMs: 10 * 60_000, leaveMs: 3000, exitMs: 2000, settleMs: 300, refreshMs: 4 * 60_000, handMs: 60_000 };
/** Failed typings of the command (Herdr refused `pane run`) in a row, retried one `launchMs` apart, before the server says so (once) and waits for the pane's next fresh start. */
const TYPE_TRIES = 3;
/** Reports of the stand-in that Herdr did not keep, in a row, before the server says so (once) and stops asking for this prompt. */
const MISSES = 3;
/** Typings of the command with no poll after any of them, in a row, before the server says so (once); it goes on at the capped pace. */
const NO_START = 3;
/** A run whose wake is due within this long is about to take the standing pane: the prompt is not typed into it (it starts slower than the run waits, a cold PowerShell and node: 29 s on the VM). */
const RUN_SOON_MS = 5000;
/** How long the record of a typing is kept: the desk's claim is believed for 30 seconds, and a typed command stops being waited on after at most `launchMaxMs`. */
const TYPED_KEEP_MS = 15 * 60_000;

/** What the standing logic needs of one tower service (towers.ts builds it). */
export interface StandingTarget {
	workspace: string;
	label(): string;
	/** The standing pane now (the record's, which a Herdr restart may change). */
	pane(): string;
	/** The label the stand-in agent is reported under: `tower` (the default) or `head`. */
	agent?: string;
	/** Whether the identity is registered: nothing is typed or reported before. */
	live(): boolean;
	/** Whether the pane is proven to be the tower's own seat (typegate.ts `seatGate`, `proofGate`) for the pane as Herdr lists it in `pane` (the look's own reading); nothing is typed before. Absent: proven (a target that needs no proof). */
	seated?(pane: Pane | undefined): boolean;
	status(): ServiceStatus | undefined;
	/** How many wait cards wait for the boss here (a tower's own; the head's own): the stand-in is `blocked` while there are any. */
	cards?(): number;
	/** Whether a run of the workspace (local, or an ally run) handles something now (runs.ts `working`): the stand-in is `working` while it does and no card waits (standin.ts). */
	working?(): boolean;
	/** The head only: how many cards wait at the other towers. Named on the stand-in, never `blocked` (docs/specs/2026-11-21-auto-return.md, AR-D2). */
	elsewhere?(): number;
	/** Whether a run starts in the pane within `ms`: a prompt typed now would only have to start, poll, and leave before the run's pi can. */
	runWithin?(ms: number): boolean;
	/** The service is held because the pane runs a program of the boss's (runs.ts), and the call that starts it again. */
	paneBusy?(): boolean;
	/** The PIDs of the boss's programs that held the pane when the start failed (Windows proves the pane free by these being gone). */
	busyPids?(): number[];
	paneFree?(): void;
}
export interface StandingOptions extends ProcessSource {
	meter?: JobMeter;
	api: HerdrApi;
	world: HerdrWorld;
	sleep: Sleep;
	now: () => number;
	/** The clock of a run's wait for the prompt's exit and the settle after it (a test moves it; unset, the server's own). */
	wait?: { now: () => number; sleep: Sleep };
	log: Log;
	/** The line typed into the pane's shell to start the prompt; undefined when none can be made (a path the shells could not take). */
	command(workspace: string): string | undefined;
	timers?: Partial<StandingTimers>;
	/** The platform of the Herdr the panes belong to (tests set it); on win32 the foreground group is not believed. */
	platform?: NodeJS.Platform;
	/** Whether a process runs (the resident tower that handed a pane over); the PID check of `remote.ts` by default. */
	alive?: (pid: number) => boolean;
	/** sb's language for the stand-in's message (src/locale.ts), read at each look; English when unset. */
	locale?: () => Locale;
	/** Whether a person is at this device: an unattended one keeps the stand-in idle whatever waits (nobody there answers it). Attended when unset. */
	attended?: () => boolean;
	/** `towerRuns.headless`: the pane is typed into once, by `onceGate`, and with `exec` (typegate.ts). */
	once?: () => boolean;
}
/** What a prompt's poll is answered. `holding`: events wait, and the wake is held while the boss answers wait cards at the prompt (runs.ts `answering`; towers.ts adds it). */
export type PromptReply = { ok: true; label: string; state: ServiceStatus["state"]; queued: number; leave: boolean; head?: true; holding?: true } | { ok: false; error: string; gone?: true };

interface Mine {
	target: StandingTarget;
	seen?: { pid: number; at: number };
	/** The prompt's last poll said the boss has words on its line (towerstow.ts keeps the pane open for them). */
	draft?: boolean;
	/** The prompt that announced it is leaving (`gone`): its process may not have exited yet. */
	leaver?: number;
	/** A run is about to start or holds the pane: the prompt is told to leave. */
	leaving: boolean;
	/** The boss took the shell with Ctrl+D: nothing is typed until a run takes the pane (`freed`) or Herdr restarts (`reset`). `parkedBy`: the pid of the prompt that left then (`pollGate`). */
	parked: boolean;
	parkedBy?: number;
	/** When the command was last typed. */
	launched?: number;
	/** Typings since the last poll: the wait before the next one doubles with each. */
	typings: number;
	/** The server knows the pane is a fresh shell: just made, just freed by a run, a resident tower's pane once its pi is gone, or after a Herdr restart. Where Herdr gives no foreground group, this is the only time the server types. */
	fresh: boolean;
	/** A resident tower handed this pane over and its pi may still run there: the pane counts as fresh only once that process is gone (`pid`, when the tower said it), and for no longer than `handMs` after the hand-over. */
	hand?: { pid?: number; at: number };
	/** When a fresh mark that came from a hand-over lapses (the pane is not believed to be a bare shell for ever on the word of a hand-over). */
	freshUntil?: number;
	/** Typings Herdr refused in a row. */
	failures: number;
	/** Herdr refused the command `TYPE_TRIES` times in a row: nothing is typed (on any platform) until a run frees the pane, a resident tower hands it over, or Herdr restarts. */
	giveUp: boolean;
	/** Looks in a row at which a held pane's busy programs were gone and the list showed shells only (Windows). */
	busyClear: number;
	/** The server said the prompt does not start. */
	noStart: boolean;
	/** The server said, once, that the prompt is gone from a pane it cannot type into (Windows, a pane that is not fresh). */
	lost: boolean;
	/** Headless runs: when a viewer call made this pane (the one typing's window starts), and whether a viewer polled from it since. */
	made?: number;
	polled?: boolean;
	/** The last stand-in reported, and how often Herdr did not keep it in a row. */
	reported?: { message: string; state: Standin["state"]; at: number };
	misses: number;
	/** The server said the label is not kept, for the prompt with this pid. */
	unsupported?: number;
}

/** The programs in the pane's foreground that are no shell and not the tower prompt: what the boss runs there. Empty when none is listed or all are shells. */
export function programProcs(info: { foreground_processes?: unknown } | undefined): { pid?: number; name?: string; argv0?: string; cmdline?: string }[] {
	const procs = Array.isArray(info?.foreground_processes) ? (info!.foreground_processes as { pid?: number; name?: string; argv0?: string; cmdline?: string }[]) : [];
	return procs.filter((p) => !SHELLS.has(nameOf(p)) && !/\bprompt --workspace\b/.test(p.cmdline ?? ""));
}
/** Whether the process is a shell by its name (a nested shell, git-bash or cmd started inside the pane's own). */
export const isShell = (p: { argv0?: string; name?: string }): boolean => SHELLS.has(nameOf(p));
/** The nested shells in a pane's foreground: shells other than the pane's own (`shell_pid`). Empty when Herdr does not give the pane's shell, since then a nested shell cannot be told from the pane's own. */
export function nestedShells(info: { shell_pid?: unknown; foreground_processes?: unknown } | undefined): { pid?: number; name?: string }[] {
	const procs = Array.isArray(info?.foreground_processes) ? (info!.foreground_processes as { pid?: number; name?: string; argv0?: string }[]) : [];
	return typeof info?.shell_pid === "number" ? procs.filter((p) => isShell(p) && p.pid !== info.shell_pid) : [];
}
/** What a notice calls a program: its executable's file name, never the path it ran from or the arguments it was given. */
export const programName = (p: { argv0?: string; name?: string }): string => String(p.argv0 ?? p.name ?? "").trim().split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").split(" ")[0]!.slice(0, 60) || "?";
export const programsIn = (info: { foreground_processes?: unknown } | undefined): string[] => programProcs(info).map(programName);

/** What the shells the panes run can take unquoted inside double quotes: letters, digits, spaces, and the punctuation of a path. A path with a quote, `$`, a backtick, `%`, or `!` makes no command. */
const SAFE = /^[\p{L}\p{N} ._:/\\@+=~,()-]+$/u;
/**
 * The line typed into a standing pane: `node "<cli>" prompt --workspace <id> --state-dir "<dir>"`, which sh, zsh, bash, fish, PowerShell, and cmd all take (a leading quoted word would need `&` in PowerShell, so
 * `node` is the first word; it is on the PATH of the shell the boss runs pi from). The prompt gets the state folder by flag because the pane's environment is the boss's, not the server's.
 */
export function promptCommand(cli: string, stateDir: string, workspace: string): string | undefined {
	if (!SAFE.test(cli) || !SAFE.test(stateDir) || !/^[\w.:-]+$/.test(workspace)) return undefined;
	return `node "${cli}" prompt --workspace ${workspace} --state-dir "${stateDir}"`;
}

export function createStanding(o: StandingOptions) {
	const t: StandingTimers = { ...STANDING, ...o.timers };
	const { run, api, sleep, now, log } = o;
	const complete = (snapshot: Awaited<ReturnType<HerdrWorld>>) => {
		if (incomplete(snapshot.panes)) throw new Error("core did not return a complete list");
		return snapshot.panes;
	};
	const wait = o.wait ?? { now, sleep };
	const alive = o.alive ?? pidAlive;
	const groups = (o.platform ?? process.platform) !== "win32";
	const mines = new Map<string, Mine>();
	/**
	 * When the command was last typed into each pane, and the terminal the pane was in (by whichever service stood for it). A service that is lost and replaced for the same pane (the desk made the base again after a lost
	 * session) starts with none of its own, and the pane must not be typed into a second time because of it (F10): the replacement waits as the first would, and the desk's claim asks `typedSince`. The record is of the terminal:
	 * a pane id that a new Herdr gave to another terminal has not been typed into. A refused typing is not on record, a new Herdr clears it all.
	 */
	const typed = new Map<string, { at: number; terminal?: string }>();
	/** The typing on record for the pane as it is listed now: none when it was in another terminal. */
	const typingIn = (pane: string, terminal: string | undefined) => {
		const record = typed.get(pane);
		return record && (record.terminal === undefined || terminal === undefined || record.terminal === terminal) ? record : undefined;
	};
	let timer: ReturnType<typeof setInterval> | undefined, ticking: Promise<void> = Promise.resolve(), stopped = false;
	const error = (code: string, text: string, max = 300) => log.line("error", { code, text: text.slice(0, max) });

	const present = (m: Mine) => m.seen !== undefined && now() - m.seen.at < t.presentMs;
	const readProcesses = processReader(o);
	const processInfo = (pane: string) => readProcesses(pane, "missing-on-error");
	/** Takes the stand-in away if the server reported one; the pane may be gone, or Herdr may have cleared it already. */
	const unreport = async (m: Mine) => {
		if (!m.reported) return;
		m.reported = undefined;
		await releaseStandin(api, m.target.pane(), m.target.agent).catch(() => {});
	};
	const report = async (m: Mine, pane: Pane | undefined, { message, state }: Standin) => {
		// A label Herdr did not keep (it answered the report and the pane shows no stand-in at the next look) is counted; at the third in a row the server says so once and stops.
		if (m.reported && !(pane && isStandin(pane))) m.misses++;
		if (m.misses >= MISSES) {
			if (m.unsupported !== m.seen?.pid) {
				m.unsupported = m.seen?.pid;
				log.line("standin-unsupported", { workspace: m.target.workspace, pane: m.target.pane(), text: "Herdr did not keep the stand-in agent `tower` on the pane while the prompt runs there; the tower has no row in the Agents list between runs" });
			}
			return;
		}
		try {
			await reportStandin(api, m.target.pane(), message, m.target.agent, state);
			m.reported = { message, state, at: now() };
		} catch (cause) {
			error("standin", `${m.target.workspace}: ${(cause as Error).message}`);
		}
	};

	/** The marks that settle with time and with a resident tower's hand-over (`settleGate`); tells whether its pi may still run in the pane and whether the typing was given up. */
	const settle = (m: Mine) => {
		const s = settleGate({ fresh: m.fresh, freshUntil: m.freshUntil, hand: m.hand, now: now(), handMs: t.handMs, alive });
		Object.assign(m, { fresh: s.fresh, freshUntil: s.freshUntil, hand: s.hand, ...(s.failures0 ? { failures: 0 } : {}) });
		return { hand: m.hand !== undefined, giveUp: m.giveUp };
	};

	/** A held service waits for the boss's program to end: the pane's foreground is looked at, and the runs start again once `holdGate` says the pane is free. */
	const lookHeld = async (m: Mine, paneId: string) => {
		const target = m.target, info = await processInfo(paneId);
		const pids = target.busyPids?.() ?? [], listed = Array.isArray(info?.foreground_processes) ? info.foreground_processes.map((p) => p.pid) : [];
		const held = holdGate({ groups, idle: idleShell(info, true, groups), gone: !groups && pids.length > 0 && pids.every((pid) => !alive(pid) && !listed.includes(pid)), clear: m.busyClear });
		m.busyClear = held.clear;
		// With no event waiting `paneFree` → Retry proves the pane empty by a table read, with one waiting the run's start decides (RV13-F002): no mark is set here.
		if (held.free) target.paneFree?.();
	};

	/** One look at one standing pane: it gathers the facts, the gate (typegate.ts) says whether the command may be typed, and what else the pane needs (the stand-in, a notice) follows from the rule that said no. */
	const look = async (m: Mine, panes: Pane[]) => {
		const target = m.target, paneId = target.pane(), pane = panes.find((p) => p.pane_id === paneId);
		if (inCore(paneId)) return;
		const attached = Boolean(pane) && target.live();
		const status = attached ? target.status() : undefined;
		let command = "";
		// The pane as Herdr lists it at the latest reading: the tick's, and then (just before the typing) a reading of its own, since the tick's may be old by the time an earlier look of the same tick is done.
		let seat = pane;
		const agent = !pane?.agent ? "none" : isStandin(pane) ? "stand-in" : "other";
		const verdict = await typeGate({
			attached,
			// A service that was detached while this look waited (lost, retired) is no seat: it types nothing from a look it had in flight.
			seated: () => mines.get(target.workspace) === m && (target.seated?.(seat) ?? true),
			groups,
			busy: attached && Boolean(target.paneBusy?.()),
			held: status?.state === "held",
			run: m.leaving || (status !== undefined && ["waking", "running", "closing"].includes(status.state)),
			agent,
			prompt: () => present(m),
			// The prompt is not there. Herdr clears its label itself a moment after; a release makes it at once.
			gone: () => unreport(m),
			parked: () => m.parked,
			runSoon: () => Boolean(target.runWithin?.(RUN_SOON_MS)),
			launchWait: () => {
				// The command typed into this pane by a service that stood for it before this one counts as this one's own typing.
				const last = Math.max(m.launched ?? -Infinity, typingIn(paneId, seat?.terminal_id)?.at ?? -Infinity);
				return last > -Infinity && now() - last < Math.min(t.launchMs * 2 ** Math.max(0, m.typings - 1), t.launchMaxMs);
			},
			typedHere: () => typingIn(paneId, seat?.terminal_id) !== undefined,
			command: () => Boolean((command = o.command(target.workspace) ?? "")),
			settle: () => settle(m),
			fresh: () => m.fresh,
			...(o.once?.() ? { once: () => ({ made: m.made, polled: m.polled === true, now: now(), windowMs: ONCE_MS }) } : {}),
			read: async () => {
				const [info, again] = await Promise.all([processInfo(paneId), o.world().then(w => complete(w).find(p => p.pane_id === paneId), () => undefined)]);
				seat = again;
				return info;
			},
		});
		if (!pane) return;
		if (!verdict.type) {
			switch (verdict.reason) {
				case "busy":
					return await lookHeld(m, paneId);
				case "agent":
					// Another agent holds the pane (a pi of the boss's own): the stand-in is not reported over it, and Herdr would not take it.
					m.reported = undefined;
					return;
				case "run":
				case "prompt": {
					// A prompt that polls with no run ends the boss's Ctrl+D (one he started by hand).
					if (verdict.reason === "prompt") m.parked = false;
					// The state is standin.ts's at every look, a run's included: under headless runs the prompt stays in the pane while the run works, and the state follows the run (working, then idle) and the cards.
					// `leaving` is read here, after the gate's await, and nothing is awaited from here until the report takes its seq: a run's start that released the stand-in meanwhile is seen, and one that releases it after
					// sends a higher seq, which Herdr keeps over this report.
					const next = standinReport({ verdict: verdict.reason, leaving: m.leaving, prompt: present(m), agent, working: Boolean(target.working?.()), cards: target.cards?.() ?? 0, attended: o.attended?.() ?? true, status, elsewhere: target.elsewhere?.() ?? 0, locale: o.locale?.() ?? "en" });
					if (!next) {
						// A run takes the pane, or its pi holds it: the prompt has left or is leaving, and the run's pi is Herdr's pi integration's to report.
						if (m.reported && !isStandin(pane)) m.reported = undefined;
						return;
					}
					if (isStandin(pane)) m.misses = 0;
					// Reported again when the message or the state changed (a card opened or was answered, the run went to work or came to rest), and every `refreshMs`.
					if (!isStandin(pane) || !m.reported || m.reported.message !== next.message || m.reported.state !== next.state || now() - m.reported.at >= t.refreshMs) await report(m, pane, next);
					return;
				}
				case "typed":
				case "unproven":
					// A prompt that died in any pane the server does not know to be fresh is said once, and the pane waits for the next run or Herdr restart.
					if (!m.lost) {
						m.lost = true;
						// A prompt that never started is no prompt that was lost: it is said as not starting (same once-only rule as elsewhere).
						if (m.typings > 0) log.line("prompt-not-starting", { workspace: target.workspace, pane: pane.pane_id, text: "The tower prompt did not start in this pane and Herdr cannot tell an idle shell from a running program here, so the server types nothing more; the prompt comes back after the next run or a Herdr restart" });
						else log.line("prompt-lost", { workspace: target.workspace, pane: pane.pane_id, text: "The tower prompt is gone from this pane and Herdr cannot tell an idle shell from a running program here, so the server types nothing; the prompt comes back after the next run or a Herdr restart" });
					}
					return;
				default:
					return;
			}
		}
		const wasFresh = m.fresh;
		m.launched = now();
		m.fresh = false;
		m.typings++;
		if (m.typings === NO_START + 1 && !m.noStart) {
			m.noStart = true;
			log.line("prompt-not-starting", { workspace: target.workspace, pane: pane.pane_id, text: `The tower prompt did not start after ${NO_START} tries (is node on the PATH of the shell in that pane, and can the shell take the command?); the server tries again at a slower pace, up to every ${Math.round(t.launchMaxMs / 60_000)} minutes` });
		}
		const before = typed.get(pane.pane_id), at = m.launched;
		typed.set(pane.pane_id, { at, ...(seat?.terminal_id ? { terminal: seat.terminal_id } : {}) });
		for (const [id, record] of typed) if (at - record.at > TYPED_KEEP_MS) typed.delete(id);
		try {
			await run(["pane", "run", pane.pane_id, o.once?.() ? execOf(command, o.platform) : command]);
			m.freshUntil = undefined;
			m.failures = 0;
			log.line("prompt-typed", { workspace: target.workspace, pane: pane.pane_id });
		} catch (cause) {
			const why = cause as Error & { stderr?: string; code?: unknown; killed?: boolean; signal?: unknown };
			// A command cut off before it ended (the timeout kills the CLI, with no exit code and nothing on stderr) may well have been typed already: it counts as typed, and a pane that runs a prompt is not typed into again (a Windows
			// pane lists the shell alone whatever runs under it). Only an exit code Herdr itself gave is a refusal, with nothing typed.
			if (why.killed || why.signal || typeof why.code !== "number") {
				error("prompt-typed", `${target.workspace}: herdr pane run ${pane.pane_id} did not answer in time (${why.signal ? `signal ${String(why.signal)}` : why.killed ? "killed" : `code ${String(why.code)}`}); the command may have been typed, so it counts as typed: ${why.stderr || why.message}`, 1000);
				m.freshUntil = undefined;
				m.failures = 0;
				return;
			}
			// Herdr refused: nothing was typed, so this is no prompt that failed to start. Its own words are logged in full (code, stderr), and the typing is tried again one `launchMs` later, a few times, while the pane is still believed fresh.
			error("prompt-typed", `${target.workspace}: herdr pane run ${pane.pane_id} failed (exit ${String(why.code)}): ${why.stderr || why.message}`, 4000);
			before === undefined ? typed.delete(pane.pane_id) : typed.set(pane.pane_id, before);
			m.typings = Math.max(0, m.typings - 1);
			m.failures++;
			const back = refusedGate({ wasFresh, freshUntil: m.freshUntil, failures: m.failures, tries: TYPE_TRIES, now: now(), handMs: t.handMs });
			Object.assign(m, { fresh: back.fresh, freshUntil: back.freshUntil });
			if (back.giveUp) {
				log.line("prompt-not-typed", { workspace: target.workspace, pane: pane.pane_id, text: `Herdr refused the command ${TYPE_TRIES} times in a row; the server types nothing more until a run frees the pane, a resident tower hands it over, or Herdr restarts` });
				Object.assign(m, { lost: true, giveUp: true });
			}
		}
	};

	/** One look at every standing pane (or one workspace's), one after another; a look that fails waits for the next. */
	const tick = (only?: string): Promise<void> => (ticking = ticking.then(metered(o.meter, "tower-standing", async () => {
		if (stopped || !mines.size) return;
		let panes: Pane[];
		try {
			panes = complete(await o.world());
		} catch {
			return; // Herdr does not answer: nothing is known
		}
		for (const m of [...mines.values()]) {
			if (only && m.target.workspace !== only) continue;
			try {
				await look(m, panes);
			} catch (cause) {
				error("standing", `${m.target.workspace}: ${(cause as Error).message}`);
			}
		}
	})));

	return {
		/** `fresh`: the pane was just made, so it is known to be a shell nobody has used. */
		attach(target: StandingTarget, fresh = false) {
			if (inCore(target.pane())) { mines.delete(target.workspace); return; }
			const m = mines.get(target.workspace);
			if (m) m.target = target;
			else mines.set(target.workspace, { target, leaving: false, misses: 0, parked: false, typings: 0, fresh, noStart: false, lost: false, failures: 0, giveUp: false, busyClear: 0, ...(fresh ? { made: now() } : {}) });
		},
		/** The service is gone: the stand-in is taken away, and the prompt, which polls a tower that is no more, leaves by itself. */
		async detach(workspace: string) {
			const m = mines.get(workspace);
			if (!m) return;
			mines.delete(workspace);
			m.leaving = true;
			await unreport(m);
		},
		/** The prompt's poll: it is there; the answer is what its screen shows and whether it must leave. */
		poll(workspace: string, pid: number, draft = false): PromptReply {
			const m = mines.get(workspace);
			if (!m) return { ok: false, error: `The sb server stands in for no tower of workspace ${workspace}`, gone: true };
			const status = m.target.status(), answer = (leave: boolean): PromptReply => ({ ok: true, label: m.target.label(), state: status?.state ?? "standing", queued: status?.queued ?? 0, leave, ...(m.target.agent === STANDIN_HEAD ? { head: true as const } : {}) });
			// The last poll of the prompt that took the boss's Ctrl+D, read after its leave, is no prompt there: it changes nothing and is told to leave.
			if (pollGate({ parked: m.parked, parkedBy: m.parkedBy, pid }) === "left") return answer(true);
			m.seen = { pid, at: now() };
			m.draft = draft;
			m.polled = true;
			// A prompt that polls is the current one: the pid of an earlier prompt that left is no longer the one to wait for.
			if (m.leaver !== undefined && m.leaver !== pid) m.leaver = undefined;
			m.typings = 0;
			m.noStart = false;
			m.lost = false;
			return answer(m.leaving);
		},
		/** Ctrl+D at the prompt: the shell is the boss's until a run takes the pane and ends, or Herdr restarts. */
		async leave(workspace: string, pid: number): Promise<PromptReply | { ok: true }> {
			const m = mines.get(workspace);
			if (!m) return { ok: false, error: `The sb server stands in for no tower of workspace ${workspace}`, gone: true };
			if (m.seen?.pid === pid) m.seen = undefined;
			m.parked = true;
			m.parkedBy = pid;
			await unreport(m);
			return { ok: true };
		},
		/** The prompt is exiting after it was told to leave, or on its own (the boss wrote: a run starts in about a second, and the next look does not type the command into the pane before it). */
		gone(workspace: string, pid: number) {
			const m = mines.get(workspace);
			if (m?.seen?.pid === pid) m.seen = undefined;
			if (m) {
				m.leaver = pid;
				m.launched = now();
				m.typings = 0;
			}
			return { ok: true as const };
		},
		/** A run is about to start pi in the pane: the stand-in is taken away and the prompt told to leave; returns once it has gone, after Ctrl+C if it must (the prompt itself only). */
		async yieldPane(workspace: string) {
			const m = mines.get(workspace);
			if (!m) return;
			m.leaving = true;
			await unreport(m);
			const pid = m.seen?.pid;
			for (let attempt = 0; attempt < 2 && present(m); attempt++) {
				for (const end = now() + t.leaveMs; present(m) && now() < end; ) await sleep(25);
				if (!present(m) || attempt) break;
				const pane = m.target.pane();
				if (inCore(pane)) return;
				if (run.core) complete(await o.world());
				const info = await processInfo(pane);
				if (!info?.foreground_processes?.some((p) => p.pid === m.seen?.pid)) break;
				log.line("prompt-interrupt", { workspace, pid: m.seen?.pid });
				await run(["pane", "send-keys", pane, "ctrl+c"]).catch(() => {});
			}
			// The prompt announcing it leaves is not its process gone: Herdr admits `agent start` a few ms after the exit, while zsh does not read yet, and the command's Enter is lost (the pane then sits on an unexecuted line until Herdr's 30 s start timeout). Windows lists no such window.
			if (!groups) {
				m.leaver = undefined;
				return;
			}
			// A prompt typed but not yet polled has no pid: wait for it to start, hear it leave, and take its pid, so the start never lands at a random offset after its exit.
			const typedAt = typingIn(m.target.pane(), undefined)?.at;
			if (m.leaver === undefined && pid === undefined && typedAt !== undefined && now() - typedAt < t.launchMs) {
				for (const end = wait.now() + t.exitMs; m.leaver === undefined && wait.now() < end; ) await wait.sleep(10);
			}
			const leaver = m.leaver ?? pid;
			m.leaver = undefined;
			if (leaver === undefined) {
				if (typedAt !== undefined && now() - typedAt < t.launchMs) await wait.sleep(t.settleMs);
				return;
			}
			for (const end = wait.now() + t.exitMs; alive(leaver); await wait.sleep(10)) {
				if (wait.now() >= end) throw new Error(`the tower prompt (pid ${leaver}) did not exit within ${t.exitMs} ms of leaving`);
			}
			await wait.sleep(t.settleMs);
		},
		/**
		 * A local run ended: the pane is free for the prompt again, and the boss's Ctrl+D is over. `fresh` false: the run's pi never started in it, so it is not known to be a bare shell (a program of the boss's may run there).
		 * `keepParked`: the give-back of a Retry or of the tower's own proof. It never ends the boss's Ctrl+D park, changes nothing while the prompt polls (the pane is not free: clearing what is known of the prompt would let the look
		 * type the command into it, RV14-F001), marks no parked pane fresh (RV14-F002), and its mark expires like a hand-over's.
		 */
		freed(workspace: string, fresh = true, keepParked = false) {
			const m = mines.get(workspace);
			if (!m) return;
			const back = giveBackGate({ fresh, keepParked, parked: m.parked, prompt: present(m), now: now(), markMs: t.handMs });
			if (!back.apply) return;
			m.leaving = false;
			Object.assign(m, { leaver: undefined, ...(back.unpark ? { parked: false } : {}), launched: undefined, seen: undefined, reported: undefined, misses: 0, typings: 0, fresh: back.fresh, noStart: false, lost: false, hand: undefined, freshUntil: back.freshUntil, failures: 0, giveUp: false });
			// A give-back ends the wait on the command typed before it (a run's pi was in the pane since, or the boss pressed Retry): the pane's record of that typing goes with it.
			typed.delete(m.target.pane());
			void tick(workspace);
		},
		/** A resident tower (its pi has `pid`) handed this pane over and is quitting: once that process is gone the pane is a bare shell the server just got back, as after a run. The look proves it (`settleGate`); nothing is believed on the word of the hand-over alone. A prompt that polls is left alone. */
		handed(workspace: string, pid?: number) {
			const m = mines.get(workspace);
			if (!m || !handGate(present(m))) return;
			m.hand = { ...(pid !== undefined ? { pid } : {}), at: now() };
			// A resident tower's pi was in the pane since the command was typed: the record of that typing is of an earlier occupant.
			typed.delete(m.target.pane());
			m.lost = false;
			m.giveUp = false;
			m.failures = 0;
			void tick(workspace);
		},
		/** What the stow look (towerstow.ts) asks of the pane: whether the tower prompt polls there (not leaving), whether its line holds the boss's words, and whether the boss took the shell with Ctrl+D. */
		here(workspace: string): { prompt: boolean; draft: boolean; parked: boolean; pid?: number } | undefined {
			const m = mines.get(workspace);
			return m && { prompt: present(m) && !m.leaving, draft: present(m) && m.draft === true, parked: m.parked, ...(m.seen ? { pid: m.seen.pid } : {}) };
		},
		/** Whether the command was typed into the pane in this terminal (a typing in flight counts); where Herdr lists no terminal, whether it was at or after `at`. */
		typedSince: (pane: string, terminal: string | undefined, at: number): boolean => {
			const record = typingIn(pane, terminal);
			return record !== undefined && (record.terminal !== undefined && terminal !== undefined ? true : record.at >= at);
		},
		/** A new Herdr server: every pane is a fresh shell, so nothing is believed of what was there. */
		reset() {
			// A typing in a terminal stays on record: a new Herdr's terminals are new, and the take-over may come after the look already typed into the new one (RVSEAT2-F001).
			for (const [id, record] of typed) if (record.terminal === undefined) typed.delete(id);
			for (const m of mines.values()) Object.assign(m, { seen: undefined, leaver: undefined, leaving: false, parked: false, launched: undefined, reported: undefined, misses: 0, unsupported: undefined, typings: 0, fresh: true, noStart: false, lost: false, hand: undefined, freshUntil: undefined, failures: 0, giveUp: false });
		},
		/** The look at once (a service just went live), without waiting for the interval. */
		kick: (workspace: string) => void tick(workspace),
		tick,
		start() {
			timer ??= setInterval(() => void tick(), t.intervalMs);
			timer.unref();
		},
		async stop() {
			stopped = true;
			clearInterval(timer);
			timer = undefined;
			await ticking.catch(() => {});
		},
	};
}
export type Standing = ReturnType<typeof createStanding>;

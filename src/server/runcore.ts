import { type Timers, type Notice, type AllyItem, type ThreadRow, type Active, type Svc, type RunsOptions } from "./runtypes.ts";
import { iso, phrase } from "./phrase.ts";
import { randomBytes } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { startPi } from "../herdr.ts";
import { alive as pidAlive } from "../remote.ts";
import { startOf as processStartOf, startedLater as processStartedLater } from "../startof.ts";
import { assertSettingsSafe } from "../trust/settings.ts";
import { type ConversationInfo } from "./bossconv.ts";
import { herdrCode } from "./herdrcode.ts";
import { createAllyLedger, lower, readDelivery } from "./allyledger.ts";
import { createRunProcs } from "./runprocs.ts";
import { createRunLease } from "./runlease.ts";
import { readProcs } from "./lineage.ts";
import type { Slot } from "./record.ts";
import { type Outcome, type RunRecord } from "./towerrunstore.ts";
import { appendEvent, type QueuedEvent, readQueue } from "./towerstore.ts";
import { RUN_CAP_MINUTES } from "./towerbrief.ts";
import { type CrashRetry, DEFAULT_RETRY_LOAD, saveRecovery, systemLoadPerCore } from "./crashretry.ts";
import { type Backoff, backoffText } from "./runinfra.ts";
import { createRunRoutes } from "./runroutes.ts";

export const TIMERS: Timers = { wake: 1000, hold: 30_000, claim: 60_000, watch: 2000, idleSteer: 60_000, idleEnd: 300_000, steerAt: 18 * 60_000, quitAt: RUN_CAP_MINUTES * 60_000, quitGrace: 10_000, signal: 5000, lost: 30_000, refuse: 60_000, loop: 600_000, restored: 120_000, stopGrace: 1500, bossAway: 10 * 60_000, bossMax: 4 * 3_600_000, answer: 10_000, answerMax: 5 * 60_000, callGrace: 120_000, backoff: 30_000, modelHold: 30 * 60_000, modelRecheck: 30 * 60_000 };
/**
 * Windows ends nothing by force if it can help it: a pi ended with TerminateProcess leaves its pane's console in a mode where the next `agent start` there types a mangled command and times out (VM pass B6,
 * x6a-x6i; 0 of 5 starts failed after a graceful /quit, 5 of 5 after a kill). So the quit command, and Escape and /quit after it, get a longer wait before any signal, and a stopping server waits longer for its runs.
 */
export const runTimersFor = (platform: NodeJS.Platform = process.platform): Timers => (platform === "win32" ? { ...TIMERS, quitGrace: 30_000, signal: 20_000, stopGrace: 8000 } : TIMERS);
/** The most a stopping server spends on its runs after the quit: the grace, and then a process table read and the signal (elsewhere than Windows; Windows signals nothing). The server's exit waits this long beyond its usual leave time. */
export const runsStopMs = (platform: NodeJS.Platform = process.platform) => runTimersFor(platform).stopGrace + (platform === "win32" ? 1000 : 6000);
export const LOOP_MAX = 3;
/** How many programs a "pane is busy" notice names; the rest is counted. */
export const NAMED_MAX = 3;
/** The most messages an ally run is given at its start; the rest wait for the next run. */
export const ALLY_BATCH = 5;
/** How long after the boss wrote at the tower prompt the run it woke still counts as the one they are in (a run waits for a free slot, a settings check, and its claim). */
export const PROMPT_WAKE_MS = 5 * 60_000;

/** Whether anything is at `file` yet (pi writes a new session's file at its first assistant message). */
export const onDisk = (file: string) => {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
};
/** Whether a session file that is not on disk yet could still qualify as the boss session: a `.jsonl` named under the sessions folder (a path that cannot is refused when it is reported). */
export const mayAppear = (file: string, root: string) => {
	if (!file.endsWith(".jsonl")) return false;
	const abs = resolve(file), bases = [resolve(root)];
	try { bases.push(realpathSync(root)); } catch { /* no folder yet: only its own name counts */ }
	return bases.some((b) => abs.startsWith(b + sep));
};

export const PRIORITY: Record<string, number> = { boss: 0, notice: 1, timer: 1, intercom: 1 };


export interface RunHub {
	headConversationOf: (svc: Svc, boss: boolean, rec: RunRecord) => Promise<{ info?: ConversationInfo; file?: string; }>;
	bossWake: (svc: Svc) => boolean;
	conversationOf: (svc: Svc) => Promise<{ info: ConversationInfo; file?: string; }>;
	ensureWatcher: () => void;
	finish: (a: Active, outcome: Outcome, detail?: string, keepTaken?: boolean) => Promise<void>;
	terminate: (a: Active, outcome?: Outcome) => void;
	tick: () => Promise<void>;
	allyPaneHeld: (a: Active) => Promise<boolean>;
	settlePointer: (a: Active) => void;
	release: () => void;
	poke: (svc: Svc) => void;
	allyOurs: (svc: Svc, a: Active, restart: boolean) => Promise<boolean>;
	markAllies: (svc: Svc, towerKey?: string | null) => Promise<void>;
	handBack: (svc: Svc, id: string, dropped?: boolean) => Promise<void>;
	api: { retry(workspace: string, requested: { by: "auto" }): unknown };
	markBossIn: (a: Active) => void;
	claimUntil: (a: Active) => number;
	bossTurn: (a: Active) => void;
	schedule: (svc: Svc, at: number, asked: string) => void;
	markFresh: (workspace: string) => void;
	holdFresh: (a: Active) => void;
}

export function createRunCore(o: RunsOptions) {
	const hub = {} as RunHub;
	const platform = o.platform ?? process.platform, win = platform === "win32";
	const t: Timers = { ...runTimersFor(platform), ...o.timers };
	const { slot, log, now } = o;
	const alive = o.alive ?? pidAlive, startOf = o.startOf ?? processStartOf, kill = o.kill ?? ((pid, signal) => void process.kill(pid, signal));
	const start = o.startPi ?? startPi, settings = o.settings ?? ((dirs: string[]) => assertSettingsSafe(dirs)), append = o.append ?? appendEvent;
	const startedLater = o.startedLater ?? (o.startOf ? (pid: number) => Promise.resolve(startOf(pid)) : processStartedLater);
	const procs = o.procs ?? readProcs();
	const newId = o.newId ?? (() => randomBytes(8).toString("hex"));
	const load = o.loadPerCore ?? systemLoadPerCore, loadLimit = () => o.retryLoadLimit?.() ?? DEFAULT_RETRY_LOAD;
	const services = new Map<string, Svc>(), byToken = new Map<string, Active>(), byRun = new Map<string, Active>(), blocked = new Set<Svc>();
	/** The `forward` confirms an ally run waits for: dialog id → run id, and for a headless run the call it is for (the Allow the device's yes gives, allows.ts `noteRun`). */
	const confirms = new Map<string, string>(), confirmCalls = new Map<string, { toolCallId: string; tool: string; args: unknown }>();
	const n = { slots: 0, pendingTakeovers: 0, herdrLostAt: undefined as number | undefined, watcher: undefined as ReturnType<typeof setInterval> | undefined, stopped: false, retired: false };
	/** Runs that ended with tool calls under way, by id, until those calls answer: what they settle is still kept on the run's record (`acted`). */
	const heldRuns = new Map<string, Active>();
	/** Panes that held a live run when Herdr went away, with when a resumed pi there stops being the old run. */
	const restored = new Map<string, number>();
	const error = (code: string, text: string) => log.line("error", { code, text: phrase(text, 300) });
	/** Herdr's code and the start of its stderr first, then the message (which repeats the command line): the 300-char cap cuts the command, not what Herdr said. */
	const startFailure = (cause: unknown) => {
		const code = herdrCode(cause), said = (cause as { stderr?: unknown }).stderr, message = (cause as Error).message;
		return typeof said === "string" && said ? `herdr ${code ?? "error"}: ${said.slice(0, 120)} | ${message}` : message;
	};
	/** The head tower's service (kind `head`): its runs resume one conversation in chapters and have the head's tools (docs/specs/2026-11-04-head-tower.md, Runs). */
	const isHeadSvc = (svc: Svc) => svc.ref.record().kind === "head";
	/** Whether a run of that id is held and has not ended. */
	const liveRun = (id: string) => Boolean(byRun.get(id) && !byRun.get(id)!.ended);
	const headRun = (a: Active) => a.rec.kind === "local" && isHeadSvc(a.svc);
	/** The boss was in the run at some time (a conversation, a hand run, their words or their wake): what it took was told to them there. A server restart forgets a presence its record does not keep. */
	const bossWasIn = (a: Active) => a.bossSince !== undefined || a.rec.conversation !== undefined || a.rec.bossIn !== undefined || a.rec.hand === true;
	/** Runs start headless now (`towerRuns.headless`); a run keeps the way it started. */
	const headlessOn = () => Boolean(o.kids?.on());

	// --- events -----------------------------------------------------------------------------------------------------------------------------------------------------

	/** Events waiting for a run: not taken, not offered, not stale (`drop`), a timer only when due; the boss first, then in the order the server received them. */
	const waitingOf = (svc: Svc, offered: ReadonlySet<string> = new Set()): QueuedEvent[] =>
		svc.queueBlocked ? [] : readQueue(slot, svc.ref.workspace).filter((e) => !e.taken && !e.drop && !offered.has(e.id)).sort((a, b) => (PRIORITY[a.kind] ?? 1) - (PRIORITY[b.kind] ?? 1) || a.seq - b.seq);
	const recoveryOf = (svc: Svc, value?: CrashRetry) => { saveRecovery(slot, svc.ref.workspace, value); svc.recovery = value; };
	const reportHealth = (svc: Svc, run: string, state: "held" | "recovered") => {
		if (Boolean(svc.holdReported) === (state === "held")) return;
		svc.holdReported = state === "held";
		void o.towerHealth?.(svc.ref.workspace, run, state).catch(cause => error("tower-health", String(cause)));
	};
	const releaseRecovery = (svc: Svc) => { if (svc.recovery?.due !== undefined) recoveryOf(svc, { delay: svc.recovery.delay }); };
	const noticeOf = (svc: Svc, n: Omit<Notice, "at">) => {
		const hold = svc.state === "held" && n.id !== "loop" ? svc.notices.find(x => x.id === "loop") : undefined;
		const rest = svc.notices.filter(x => x !== hold && x.id !== n.id);
		svc.notices = [...(hold ? [hold] : []), ...rest.slice(hold ? -8 : -9), { ...n, at: now() }];
	};
	/** The backoff a run's end reads and sets (runinfra.ts): the local tower's, or its teammate device's; only a run of the same scope moves it. The scope is its notice's id. */
	const scopeOf = (a: Active) => (a.rec.kind === "ally" ? `backoff-${a.rec.device ?? "?"}` : "backoff");
	const backoffOf = (svc: Svc, scope: string) => (scope === "backoff" ? svc.backoff : svc.allyBackoffs.get(scope));
	const setBackoff = (svc: Svc, scope: string, b?: Backoff) => {
		if (scope === "backoff") svc.backoff = b;
		else if (b) svc.allyBackoffs.set(scope, b);
		else svc.allyBackoffs.delete(scope);
		svc.notices = svc.notices.filter((n) => n.id !== scope);
		if (b) noticeOf(svc, { id: scope, level: "warning", kind: "start", text: backoffText(b), retryAt: b.until, cause: b.breaker ? "model-retry" : b.cause, n: b.n });
	};
	/** A new boss message or a Retry ends the local tower's wait: the failures in a row still count, and the notice that named the wait's end goes (re-review F007). */
	const liftBackoff = (svc: Svc) => {
		if (!svc.backoff) return;
		svc.backoff = { ...svc.backoff, until: 0 };
		svc.notices = svc.notices.filter((n) => n.id !== "backoff");
	};
	/** A Herdr agent name is lowercase, up to 32 characters, and unique per run. */
	const agentName = (s: Slot, workspace: string, id: string, prefix = "tower") => `${prefix}-${s.primary ? "" : `${s.slot8}-`}${workspace.toLowerCase().replace(/[^a-z0-9_-]/g, "")}-${id.slice(0, 8)}`.slice(0, 32).replace(/[-_]+$/, "");
	const lease = createRunLease(slot, t, now, load, error);
	const { paneInfo, foreground, scanBelow, procOf, piByName, resolve, reap } = createRunProcs({ run: o.run, procs, sleep: o.sleep, alive, startOf, startedLater, remember: !o.startOf, kill, log, retired: () => n.retired });
	/** The delivery ledger of the link inbox's messages and its trust gate (allyledger.ts). */
	const ledger = createAllyLedger({ slot, ...(o.ally ? { ally: o.ally } : {}), now, log, error: (code, text) => error(code, text) });
	/** Whether an ally run's message would reach the next run at a lower trust than it was handed over under: its sender left the team, fell below that level, or the holder cannot tell. */
	const lowered = (a: Active, id: string) => ledger.lowered(a.rec.device, readDelivery(slot, a.svc.ref.workspace, id) ?? { team: a.rec.team ?? "", level: a.rec.level ?? "reply" });
	/** A live run by its id: a run the server watches, or one whose token it minted (`mint`, which the watcher leaves alone). */
	const liveById = (run: string): Active | undefined => byRun.get(run) ?? [...byToken.values()].find((a) => a.rec.id === run && !a.ended);
	const withoutTaken = (e: QueuedEvent): QueuedEvent => {
		const { taken: _taken, ...rest } = e;
		return rest;
	};

	/** What this computer gives an ally run's sender now (undefined: the sender is no longer a member of the team). The server holds a run to the lower of this and the level it was claimed at. */
	const standingOf = (a: Active): { level: string } | undefined => {
		if (!o.ally || !a.rec.device || !a.rec.team) return undefined;
		const current = o.ally.standing(a.rec.device, a.rec.team);
		return current && { level: lower(a.rec.level ?? "reply", current.level) };
	};

	// --- the run's requests -------------------------------------------------------------------------------------------------------------------------------------------

	// During a drain the server still owns its runs. Once retired it may receive late replies but has no writer rights.
	const of = (token: unknown, exiting = false): Active | undefined => {
		const a = !n.retired && typeof token === "string" ? byToken.get(token) : undefined;
		return a && !a.ended && (!lease.expired(a) || exiting) ? a : undefined;
	};
	/**
	 * The messages an ally run was given at its start that it has not taken yet (`all`: and the ones it took), oldest first, read from the inbox each time, so a server restart loses none. This is the one read of their content for a run
	 * (its brief, its poll, its tools, its asks), so each passes the trust gate here (docs/specs/2026-11-29-tower-delivery.md, (c)): one a run took before under a level its sender has fallen below since is dropped, never shown.
	 */
	const itemsOf = (a: Active, all = false): AllyItem[] => {
		const given = new Set(a.rec.admitted ?? []), took = new Set(a.rec.events), identity = a.svc.ref.record().id;
		return ledger.items(a.svc.ref.workspace, identity, (i) => i.device === a.rec.device && given.has(i.id) && (all || !took.has(i.id)), a.rec.id);
	};
	/** The device's thread for the run's brief, through the same gate: a message of the device the gate dropped, or would drop now, is not shown; what this computer sent is (allyledger.ts `visible`). */
	const threadOf = (a: Active): ThreadRow[] => (a.rec.device ? ledger.thread(a.svc.ref.workspace, a.rec.device, a.rec.id) : []);
	/** The events of an ally run, as the poll offers them: `link` events whose text the tower service wrote, with the sender's verified header. */
	const allyEvents = (a: Active): QueuedEvent[] => itemsOf(a).map((i, n) => ({ id: i.id, seq: n, kind: "link" as const, from: { id: i.device, name: i.label }, text: o.ally ? allyText(a, i) : "", at: iso(i.at) }));
	/** The line an ally run reads for a message: the verified header (device, team, the ask it carries) and the peer's text. */
	const allyText = (a: Active, i: AllyItem): string => a.svc.ref.allyLine(i);
	const unknown = { ok: false as const, error: "unknown_token" };
	/** Which model a local run starts with, and the model breaker that may hold its provider (runroutes.ts). */
	const routes = createRunRoutes({ o, t, now, log, services, noticeOf, isHeadSvc, bossWasIn, poke: (svc) => hub.poke(svc), error });
	return { routes, o, n, hub, lease, isHeadSvc, t, now, waitingOf, error, blocked, headlessOn, newId, agentName, slot, settings, noticeOf, log, byRun, win, scanBelow, start, procOf, resolve, paneInfo, reap, startFailure, foreground, load, headRun, ledger, alive, startOf, byToken, bossWasIn, loadLimit, scopeOf, backoffOf, heldRuns, confirms, itemsOf, setBackoff, reportHealth, recoveryOf, withoutTaken, lowered, liveById, standingOf, services, threadOf, releaseRecovery, restored, of, unknown, allyEvents, append, confirmCalls, liftBackoff, liveRun };
}
export type RunCore = ReturnType<typeof createRunCore>;

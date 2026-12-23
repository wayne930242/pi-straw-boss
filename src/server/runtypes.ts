import type { HerdrRun, Sleep } from "../herdr.ts";
import type { MemorySummary } from "../net.ts";
import type { AllyInbox } from "./allyledger.ts";
import type { Procs } from "./lineage.ts";
import type { Log } from "./log.ts";
import type { Slot } from "./record.ts";
import type { Outcome, RunRecord } from "./towerrunstore.ts";
import type { appendEvent, QueuedEvent, ServiceRecord } from "./towerstore.ts";
import type { CrashRetry } from "./crashretry.ts";
import type { Backoff, InfraCause } from "./runinfra.ts";
import type { Kids } from "./runkids.ts";
import type { ModelError, ModelErrorClass } from "./modelerror.ts";
import type { ClaudeUsage, TowerFallback } from "./towerfallback.ts";

export interface Timers {
	/** Events are coalesced: a wake waits this long after the first. */
	wake: number;
	/** A milestone that expects no reply (`why=milestone`, `reply=none`) waits this long for others when no local run is live (D19); any other event ends the wait at `wake`. */
	hold: number;
	/** How long a started pi may take to claim (a trust question the boss answers is not counted). */
	claim: number;
	/** How often the server looks at its live runs. */
	watch: number;
	/** Idle without `tower_done`: a steer after this, the end after `idleEnd` more. */
	idleSteer: number;
	idleEnd: number;
	/** A steer to wrap up, and the end. */
	steerAt: number;
	quitAt: number;
	/** pi has not exited this long after `quit`: Escape and /quit through Herdr, then (after `signal`) SIGTERM. */
	quitGrace: number;
	signal: number;
	/** A run that has not polled for this long is lost: dead, or an orphan that gets quit. Also how long a run of a restarted server has to reconnect. */
	lost: number;
	/** After a refused settings check the next attempt comes no sooner than this. */
	refuse: number;
	/** Three crashed or timed-out runs in this window hold the service. */
	loop: number;
	/** A pi resumed in a pane that held a live run when Herdr went away is quit for this long after the restart. */
	restored: number;
	/** How long a stopping server waits for its runs to quit after telling them. */
	stopGrace: number;
	/** The boss's silence (no input in the run's session, no turn) after which a run they were in goes back to the normal wrap-up. */
	bossAway: number;
	/** The most a boss's time in one run holds off the run cap; then the cap applies again. */
	bossMax: number;
	/** The boss answers wait cards at the tower prompt (its polls say so): the service's wake is held this long after the last such poll, and `answerMax` after the first of a stretch at the most (docs/specs/2026-11-16-wait-cards-flow.md, A). */
	answer: number;
	answerMax: number;
	/** A run that ended with a tool call under way holds the events that call may settle this long for it; then they are parked (MIDRUN-F002). */
	callGrace: number;
	/** The first wait after a run that failed for a reason outside its work (runinfra.ts), doubled at each one in a row. */
	backoff: number;
	/** The model breaker's holds (modelbreaker.ts): a usage limit with no reset in its text, and the base of any other failure's; and how often a failed login is tried again. */
	modelHold: number;
	modelRecheck: number;
}
/** A boss conversation as the GUI and `/boss tower status` say it. Times are epoch milliseconds. */
export interface ConversationStatus {
	since: string;
	resumed: boolean;
	/** Why a new session was started (a resumed one has none). */
	why?: string;
	turns: number;
	/** The run waits for the boss: its last poll was idle with nothing queued. */
	idle: boolean;
	/** The boss counts as gone at this time if they stay silent (only while the run is idle). */
	idleAt?: number;
	/** How long the boss may be silent, and when the hard cap ends the conversation. */
	idleMs: number;
	capAt: number;
	/** The boss left or the server is ending it: it is closing. */
	closing?: true;
}
/** One of the last local runs: `conversation` when a boss conversation, else an event run. */
export interface LocalRunRow { id: string; kind: "conversation" | "event"; resumed?: boolean; why?: string; startedAt: string; endedAt?: string; outcome?: Outcome; /** The first line of its handoff note. */ note?: string }
export const RUNS_SHOWN = 6;
export type ServiceState = "standing" | "waking" | "running" | "closing" | "held";
export interface Notice {
	id: string; level: "info" | "warning" | "error"; kind: "settings" | "loop" | "start" | "late"; text: string; at: number; detail?: string; retryAt?: number;
	/** A backoff's (runinfra.ts): why, and how many in a row; the model breaker's (`model`, runroutes.ts): the class of the failure, and how many in a row. */
	cause?: InfraCause | ModelErrorClass | "model-retry"; n?: number;
	/** The model breaker's notice: the provider held, the fallback model, and why it is not used now. */
	provider?: string; fallback?: string; blocked?: "limit" | "usage" | "held" | "same" | "unknown" | "format" | "ledger";
}
/** What the GUI and `status` show of a service's runs. */
export interface ServiceStatus {
	state: ServiceState;
	paneRetry?: true;
	queued: number;
	run?: { id: string; kind: "local" | "ally"; startedAt: string };
	/** The live local run is a boss conversation (bossconv.ts): how it began, and when it ends if the boss goes quiet. */
	conversation?: ConversationStatus;
	/** The live local run is an event run the boss spoke into (`bossIn`, when): it answers them, in place of a conversation. */
	bossIn?: { id: string; since: string };
	/** The last local runs, oldest first (at most `RUNS_SHOWN`): the conversations and the event runs, with the handoff note each left. */
	localRuns?: LocalRunRow[];
	/** `id` and `label` name the run and its device for the GUI (the label is the roster's, cut to the label character set); `device` is the device id. */
	allyRuns: { id: string; device: string; label: string; startedAt: string }[];
	lastRun?: { endedAt: string; outcome: Outcome };
	/** Runs that crashed or timed out inside the loop window, while there are any (the service is held at three). */
	crashes?: number;
	notices: Notice[];
	parked: { id: string; kind: string; from?: string; first: string }[];
}

/** One message of a teammate's device waiting in the link inbox for a tower identity the server runs (src/link/holdsend.ts `servedFor`): an ally run takes it. */
export interface AllyItem { id: string; device: string; label: string; short: string; team: string; teamName: string; fromWorkspace: string; replyExpected: boolean; text: string; at: number; awaitsReply?: string; askedBy?: string; /** An answer a local session gave to what an ally run asked or opened (allyroute.ts), not a message from the device: the session that said it. */ local?: { id: string; name: string } }
/** One message of a device's thread with this computer's towers: `in` from the device (its inbox id), `out` from this computer. */
export interface ThreadRow { dir: "in" | "out"; at: number; id: string; kind: string; text: string }
/** What the hub needs of the link holder to run allies (towers.ts builds it from the link service; main.ts gives it). */
export interface AllyPort {
	/**
	 * The messages waiting for each tower identity, oldest first, and the last messages of each device's thread with this computer's towers (both directions, oldest first, each with its message id), sealed (allyledger.ts
	 * `sealInbox`): only the delivery ledger reads them, each read behind the trust gate (`items`, `listed`, `thread`), so no other path can hand their text on (docs/specs/2026-11-29-tower-delivery.md (c)).
	 */
	inbox: AllyInbox;
	/** The message is in a run's session (or dropped): it leaves the inbox. */
	taken(id: string, identity: string): Promise<void>;
	/** The ally run `run` took the message into its session (the holder's `link.log` names the run beside the sender, never the text). */
	delivered?(id: string, run: string): void;
	/** The level this computer gives the device, or undefined when the device is no longer a member of the team (its messages are dropped). */
	standing(device: string, team: string): { level: string } | undefined;
	/** Whether the holder can tell who is in the team right now (a device is never taken as gone while it cannot; absent: always). */
	known?(team: string): boolean;
	/** The project folder the device's team binds on this computer: the workspaces an ally run's sender may see lie inside it. */
	project(team: string): string | undefined;
	sharesStatus?(team: string): boolean;
	/** A remote stop of one main (docs/specs/2026-11-07-link-remote-stop.md; absent in a world without a holder, where no stop is ever accepted): this device's id, whether `device` is an admin of `team`, a roster label, one notice told to one device alone, and a line for the holder's link.log. */
	box?(): string | undefined;
	/** This device's own label (a box's receipt names it, linkreceipts.ts). */
	selfLabel?(): string | undefined;
	admin?(team: string, device: string): boolean;
	label?(team: string, device: string): string;
	tell?(team: string, device: string, notice: { kind: string; unit: string; text: string }): Promise<void>;
	audit?(entry: Record<string, unknown>): void;
}

/** What the hub needs of a tower service (towers.ts implements it). */
export interface ServiceRef {
	workspace: string;
	record(): ServiceRecord;
	/** Pin the new archive's sender keys in the already open receipt ledger. */
	quarantined?(): void;
	/** Whether the identity is registered with pi-intercom: runs reply under it. */
	live(): boolean;
	/** Whether the standing pane is still the tower's own seat, proven on a listing read now (towerseat.ts `proven`): a run starts pi in no pane that is not. A listing that fails is no proof. */
	proven(): Promise<boolean>;
	/** The folder the settings check looks at: the standing pane's, else the workspace's checkout path. */
	cwd(): Promise<string>;
	/** The tower's `sb_order` key, which the panes of its ally runs are keyed after; undefined when Herdr cannot place the tower. */
	towerKey(): Promise<string | undefined>;
	/** A local run is about to start pi in the standing pane: the stand-in goes and the tower prompt leaves (standing.ts); resolves once the pane is free. */
	yieldPane(): Promise<void>;
	/** A local run ended: the pane is free for the prompt again. `keepParked`: the give-back of a Retry or of the tower's own proof, which never ends the boss's Ctrl+D park. `fresh: false`: pi was never started in it (Herdr refused the start), so it is not known to be a bare shell, and on Windows nothing is typed into it. */
	freed(over?: { fresh?: boolean; keepParked?: boolean }): void;
	/**
	 * The brief for a run: the server builds it from the net, the opener's ledger, the digest, and the last note. `refresh`: a live run is given the newest, not a new one. `split`: the run takes a brief in two texts
	 * (its claim said so), and a service whose runs resume one session (the head) then answers `text` for the system section, the same bytes for every run, and `live` for the message the run is given (headbrief.ts).
	 */
	brief(input: { events: QueuedEvent[]; woken: number; run: RunRecord; refresh?: true; split?: boolean }): Promise<{ text: string; live?: string; digestKeys: string[]; expired?: string[] }>;
	/** What a refreshed brief would differ by, cheap to compute: a live run is given a new brief when it moves (the memory, a handoff note). `split` as for `brief`: what moves a brief the run takes as a message. */
	briefVersion?(split?: boolean): string;
	/** The session files the live panes report (Herdr's `agent_session`): the boss conversation does not resume one another pi has open. */
	liveSessions?(): Promise<string[]>;
	/** Strict liveness for transcript expiry: pane files and intercom ids, or a rejection. */
	sessionHolders?(): Promise<string[]>;
	/** The expired waits a brief showed are shown now: the run took its first poll. */
	shown?(ids: string[]): void;
	/** Drops the digest lines a run's brief showed. */
	clearDigest(keys: string[]): Promise<void>;
	/**
	 * The brief for an ally run: the server builds it from the sender, what the sender may see, the device's last ally note, the run's asks, and the thread with the device. `items` and `thread` read them through the trust gate
	 * (`itemsOf`, `threadOf`), and are called after the brief's last wait, as the text is built: a sender who fell below the level while the brief waited on Herdr is held to it in the claim's answer (MIDRUN5-F001).
	 */
	allyBrief(input: { run: RunRecord; items: () => AllyItem[]; thread: () => ThreadRow[]; woken: number }): Promise<{ text: string }>;
	/** The message as an ally run reads it: the verified header the server writes, then the peer's text. */
	allyLine(item: AllyItem): string;
	/** A fresh standing pane for the service, the old one closed (Windows, after a pi in it was ended by force); the new pane's id, or undefined when it could not be made. */
	renewPane?(runId: string): Promise<string | undefined>;
	/** Whether the standing pane is being replaced: a pi that turns up in it meanwhile is not admitted. */
	renewing?(): boolean;
	/** A service whose pane closed between runs (towerstow.ts) gets it made again before a run starts: once its identity has registered with the new pane, it pokes again. */
	seat?(why: "run" | "ally"): void;
	/** Under headless runs: whether a run waits for the service's viewer to be made again first (a viewer the idle close took, on an attended device; towerstow.ts `reopenGate`). */
	viewer?(): boolean;
	/** The tower's memory in counts for the GUI's snapshot (towermemory.ts). */
	memory?(): MemorySummary;
}

export interface Active {
	rec: RunRecord;
	svc: Svc;
	token?: string;
	/** Commands for the run, handed out at its next poll. */
	commands: ({ type: "steer"; text: string } | { type: "quit" } | { type: "confirmed"; dialogId: string; allow: boolean })[];
	lastPoll: number;
	/** The run has polled at least once (a hand run whose pi is gone before that was never seen alive). */
	polled?: true;
	/** A local run whose `agent start` did not complete (Herdr refused it or it timed out): its pane may hold a program of the boss's, so it is not marked a fresh shell when the run ends (RV10-F002). */
	unstarted?: true;
	paneBlocked?: boolean;
	/** An ally run: the terminal its pane ran in when it was split off (Herdr lists it), the proof that the pane is still that one after a Herdr came back. */
	terminal?: string;
	/** An ally run recovered after a server restart whose record names no terminal: nothing proves its pane is still the one the split made, so it is treated as one a Herdr restart may have come between (RVSEAT5-F002). */
	unbound?: true;
	idleSince?: number;
	started: number;
	/** Time the computer slept (or the server stood still) while this run was live: no part of its age (`giveBack`). */
	slept?: number;
	closing?: number;
	steeredLong?: boolean;
	steeredIdle?: boolean;
	/** The outcome the run gets when it is gone, if it is not `done`/`crashed` by its own course. */
	pending?: Outcome;
	/** The run's tool calls under way (towerruntool.ts `runToolFor`): a run that ends with any holds the events they may settle until they answer (`callEnded`). */
	calls?: number;
	/** The run ended with calls under way: when, and the end of its events that waits for them (`finish`); `graced` once `callGrace` passed and they were parked. */
	heldAt?: number;
	settle?: () => Promise<void>;
	graced?: true;
	/** Why the server ended the run, said in the notice of its end (the sender left the roster, lost `dispatch`). */
	why?: string;
	/** An ally run the server ended because its sender left the team or lost `dispatch`: its messages leave the inbox as they always did, never offered to a run at another level. */
	revoked?: true;
	/** An ally run claimed at `dispatch` was seen with its device short of it at the last tick: the next tick that sees it too ends the run. */
	lowSeen?: boolean;
	terminating?: number;
	escalated?: number;
	signalled?: boolean;
	/** A signal was sent to the run's processes: on Windows its pane is not used again. */
	forced?: boolean;
	/** A Windows stop left this run's pi alone (it was told to quit and stayed): the next server records it `quit` when the pi is gone. */
	left?: boolean;
	/** A process table read for the run that is under way (recovery after a server restart). */
	resolving?: Promise<void>;
	/** When the process start time was last compared with the recorded one (a `ps` call on macOS and Linux): once at first, then every `lost`. */
	startChecked?: number;
	/** The watch saw this run's pi gone without a word from the run: a crash is taken for one only when the next tick sees it gone too (`diedWithHerdr`). */
	goneSeen?: boolean;
	digestKeys: string[];
	/** The expired waits of memory its brief showed, marked shown at its first poll (towermemory.ts). */
	expired?: string[];
	/** Events handed to the run and not yet confirmed `taken`. */
	offered: Map<string, QueuedEvent>;
	/** A run found on disk after a server restart that has not reconnected yet. Its silence still counts from lastPoll. */
	recovering?: true;
	ended?: boolean;
	/** The boss is in this run: when they last showed it (they spoke in its session, or woke it from the tower prompt). Memory only: a server restart forgets it, and their next word tells it again. */
	boss?: number;
	/** When the boss first showed it, for `bossMax`: kept for the life of the run (their absences do not restart it). */
	bossSince?: number;
	/** After the boss's silence ended their time here, the run has the idle wrap-up window to itself: the cap does not cut it short until then. */
	graceUntil?: number;
	/** A boss conversation: the boss turns its session has had (the pointer's, and this run's). */
	turns?: number;
	/** A conversation's session file the run reported before pi wrote it (pi creates a new session's file at its first assistant message): kept as the boss session once it is on disk (`settlePointer`). */
	pendingFile?: string;
	/** A boss conversation ended at its hard cap (the wrap-up note says so). */
	capped?: boolean;
	/** The boss asked for a new session (`/new`) while this conversation had not reported its file yet: the pointer is marked when it does. */
	fresh?: boolean;
	/** The run's claim said it takes a brief in two texts (`liveBrief`): a head run's brief is then split (ServiceRef `brief`). Memory only: the run says it again at each claim. */
	split?: boolean;
	/** The brief version the run has (`briefVersion`), and a refresh under way. */
	briefV?: string;
	refreshing?: boolean;
	/** A headless run: the server's child, claimed by PID and nonce, with no pane (runkids.ts). */
	headless?: true;
	claimWaited?: number;
	/** The claim window of a headless run, stretched by the load at its start (load.ts). */
	claimMs?: number;
	/** The run's calls that reached the server (its tools and tower_done): a run none of whose calls did, and whose model call failed, failed outside its work (runinfra.ts). */
	reached?: number;
	/** The run's last poll said its model's last call failed (runmode.ts); and the server ended it for idleness (`idleEnd`): such a run that did nothing failed outside its work too (runinfra.ts). */
	modelFailed?: boolean;
	/** Native file tools execute in Pi rather than through a server call. */
	localToolUsed?: true;
	/** A fast-quit offer is revocable until Pi echoes it on its shutdown receipt. */
	fastQuitSeq?: number;
	fastQuitOffer?: number;
	idleEnded?: true;
	/** The class of the run's last failed model call, and the provider of its last model call, as its last poll said (modelerror.ts); a headless run's stream may be newer (runroutes.ts `lastCall`). */
	modelError?: ModelError;
	modelProvider?: string;
	/**
	 * The model the run was started with and the breaker's key of it (runroutes.ts): the provider a run reported for it, else the reference itself. `pin`: the provider a fallback is started on. `told`: this
	 * run reported its provider. `ok`: a call of it reached the server.
	 */
	route?: { model?: string; key: string; pin?: string; told?: true; ok?: true };
	/** Once launch crosses the spawner boundary, keep the reservation unless it can prove nothing started. */
	mayHaveSpawned?: true;
	/** The load per core when the watcher found the run lost: its end reads it (runinfra.ts), not the load or the silence at the end, which a pi that exits on its own also has. */
	lostAtLoad?: number;
}
export interface Svc {
	ref: ServiceRef;
	state: ServiceState;
	run?: Active;
	wake?: ReturnType<typeof setTimeout>;
	/** When `wake` fires. */
	wakeAt?: number;
	/** The wake was held by the boss's answering: the timer keeps the watcher's pace till the wake's own time (a milestone's wait), before which no run starts (`poke`). */
	watched?: boolean;
	timer?: ReturnType<typeof setTimeout>;
	crashes: number[];
	/** Local runs that failed in a row for reasons outside their work, and when the next may start (runinfra.ts); each teammate device's ally runs have their own, by notice id (`backoff-<device>`). */
	backoff?: Backoff;
	allyBackoffs: Map<string, Backoff>;
	/** The model breaker holds the provider the service's runs would use, and no fallback may run: the wake waits until then (runroutes.ts). */
	modelHold?: { until: number; key: string };
	/** `wake` was set under such a hold (`poke`). */
	modelWake?: boolean;
	holdReported?: boolean;
	recovery?: CrashRetry;
	/** The server could not verify the queue. A Retry or boss event cannot lift this hold. */
	quarantine?: Notice;
	queueBlocked?: "evidence" | "exit";
	/** The last local start failed because the standing pane runs a program of the boss's (its names): a held service starts again when the pane is free (standing.ts). */
	paneBusy?: string[];
	/** Windows: the last local start failed without pi starting, so the pane is not known to be empty, whatever `paneBusy` says (the program may not have been found: the process table did not answer, a nested shell, another Herdr code). Only a read of the process table that succeeds and finds no program clears it (`proveEmpty`); `paneBusy` empty never does. */
	paneUnproven?: true | "unreadable";
	/** `proveEmpty` is reading the process table for this service. */
	proving?: boolean;
	/** And the PIDs of those programs (a start that fails on Windows is retried by itself only once these are gone). */
	busyPids?: number[];
	notices: Notice[];
	lastRun?: { endedAt: string; outcome: Outcome };
	refusedAt?: number;
	/** Events a pending slot wait is for. */
	waiting?: boolean;
	/** The boss wrote at the tower prompt: the run these events wake is one they are in. */
	bossAt?: number;
	/** The boss is answering wait cards at the tower prompt: the first poll of this stretch that said so, and the last. Memory only: a server restart forgets it, and the prompt's next poll says it again. */
	answer?: { since: number; last: number };
	/** The ally runs of the service: one per device. */
	allies: Map<string, Active>;
	allyWake?: ReturnType<typeof setTimeout>;
	allyWakeAt?: number;
	/** Crashes and timeouts of a device's ally runs inside the loop window: three hold that device. */
	allyCrashes: Map<string, number[]>;
}

/**
 * What the unattended device tells its controllers about a run (src/link/unitstatus.ts): a run that ended as crashed, timed out, or quit (a trust question nobody answered ends as a crash with its reason), and a run the
 * settings check refused. Nothing in it is a secret: the reason is the server's own text, cut by the notice.
 */
export type RunSignal =
	| { kind: "ended"; run: string; workspace: string; label: string; ally: boolean; outcome: "crashed" | "timeout" | "quit"; detail?: string; /** An ally run's sender and team: the controller that dispatched it. */ device?: string; team?: string }
	| { kind: "refused"; workspace: string; label: string; ally: boolean; text: string; device?: string; team?: string }
	/** A main an ally run opened for `device` was asked to quit because the device left the team or lost `dispatch` (revoke.ts); `ended` says it quit, else it still runs and is asked again. */
	| { kind: "revoked"; workspace: string; label: string; ally: true; device: string; team?: string; main: string; ended: boolean; /** The box cannot end this main (the boss opened it): the admins close it by hand. Its own notice key. */ manual?: boolean; text: string }
	/**
	 * What became of a stop an admin or the dispatcher asked of one main (docs/specs/2026-11-07-link-remote-stop.md, 3.4): `pending` (busy, told once), `stopped`, `manual` (the box cannot end it), or `refused` (a stop the box turned down for another reason than the holder's;
	 * `device` and `team` are then the requester's, so the notice reaches it and the team's admins, not the dispatcher's scope). `stopId` names the stop. The text carries the requester's reason; link.log never does.
	 */
	| { kind: "main-stop"; outcome: "pending" | "stopped" | "manual" | "refused"; workspace: string; label: string; ally: true; device: string; team?: string; main: string; stopId: string; text: string };

export interface RunsOptions {
	meter?: import("./costmeter.ts").JobMeter;
	slot: Slot;
	/** An ally run ended (C4, docs/specs/2026-11-21-box-mac-waits.md §4): the asks it carried, read before its messages leave the inbox, so the server can tell each asker that got no answer. */
	allyEnded?: (end: { run: string; workspace: string; device: string; team?: string; outcome: "done" | "crashed" | "timeout" | "quit"; asks: string[] }) => void;
	/** The `tower_done` guard of a local run (docs/specs/2026-11-21-box-mac-waits.md §2.1): a waits-on event the run took and neither forwarded nor answered (runevents.ts). */
	unforwarded?: (run: string, workspace: string) => Promise<{ id: string; from: { id: string; name?: string }; short: string } | undefined>;
	/** The `tower_done` guard of a local run's car slips: the refusal for a slip the run took that no integrator took from it and its sender was not told about (runevents.ts `unforwardedSlip`). */
	unforwardedSlip?: (run: string, workspace: string) => Promise<string | undefined>;
	/** An intercom event settled only by what names it (a car slip, a waits-on call; runevents.ts `namedOnly`): the boss's being in the run does not settle it. Absent: none is. */
	namedOnly?: (e: QueuedEvent) => boolean;
	/** Told of the ends and refusals above; absent on a computer that tells nobody. */
	towerHealth?: (workspace: string, run: string, state: "held" | "recovered") => Promise<void>;
	signal?: (s: RunSignal) => void | Promise<boolean | undefined>;
	run: HerdrRun;
	sleep: Sleep;
	now: () => number;
	log: Log;
	enabled(): boolean;
	loadPerCore?(): number;
	retryLoadLimit?(): number;
	max(): number;
	/** `<state dir>/trust`, where a pi that waits on a trust question leaves its request. */
	trustDir?: string;
	model(): string | undefined;
	/** The head tower's model (`headModel`, else the tower model); the head's runs use it in place of `model`. */
	headModel?(): string | undefined;
	/** The model breaker (modelbreaker.ts): failures in a row that hold a provider (0: off), the fallback, the Claude usage reading, the stamp a login or config edit moves, the file of the fallback's count, and the one notice of a hold and of its end. */
	breakAfter?(): number;
	fallback?(): TowerFallback;
	usage?(): ClaudeUsage | undefined;
	stamp?(): string | undefined;
	fallbackLedger?: string;
	modelHealth?: (state: "held" | "recovered", text: string, key: string) => Promise<void>;
	timers?: Partial<Timers>;
	// Seams for tests: starting pi, the settings check, process liveness, the start time of a process, signals, and run ids.
	startPi?: (run: HerdrRun, sleep: Sleep, name: string, paneId: string, piArgs: string[], proven?: () => Promise<boolean>) => Promise<unknown>;
	settings?: (dirs: string[]) => Promise<void>;
	alive?: (pid: number) => boolean;
	startOf?: (pid: number) => string | undefined;
	/** The process table, to find the pi below a wrapper that Herdr lists instead of it (`cmd.exe /c pi.cmd`); defaults to CIM on Windows and `ps` elsewhere. */
	procs?: Procs;
	/** The platform the runs are ended for (tests set it): Windows is never signalled where it can be avoided, and a pane is not reused after a signal. */
	platform?: NodeJS.Platform;
	/** The start time of a process once it is known (Windows reads it in the background); defaults to `startOf` when a test supplies that. */
	startedLater?: (pid: number) => Promise<string | undefined>;
	kill?: (pid: number, signal: NodeJS.Signals) => void;
	newId?: () => string;
	/** Events are appended with this, so a test can watch the store. */
	append?: typeof appendEvent;
	/** The link holder's messages for tower identities (B6): without it a service runs local runs only. */
	ally?: AllyPort;
	/** Where pi keeps its session files, for the boss conversation's pointer (bossconv.ts); defaults to the agent folder's `sessions`. */
	sessions?: string;
	/** The headless children (runkids.ts): while `towerRuns.headless` is on, a run is pi in RPC mode as the server's child, with no pane (docs/specs/2026-11-23-lite-b2-d-e-f.md §4). */
	kids?: Kids;
}
export type ClaimRequest = Record<string, unknown>
/** The sender an ally run serves, as its claim names it: the run's remote-turn hooks pin the turn to it. */
export interface Peer { device: string; label: string; short: string; team: string; teamName: string }
/** `live`: the part of a brief the run is given as a message and not in its system section (a head run whose claim said `liveBrief`). */
export type ClaimReply = { ok: true; wait: true } | { ok: false; error: string } | { ok: true; token: string; kind: "local" | "ally" | "head"; level?: string; peer?: Peer; run: string; workspace: string; identity: string; label: string; brief: string; live?: string; headless?: true };

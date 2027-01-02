import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";
import type { paneWarnings } from "./pane-warnings.ts";
import type { startDashboard } from "./dashboard.ts";
import type { CommandSeat } from "./commandseat.ts";
import type { MainKind } from "./duty.ts";
import type { StartRead } from "./handover.ts";
import type { Ask } from "./host.ts";
import type { HerdrApi, HerdrCall, HerdrRun, HerdrWorld, Place, Sleep } from "./herdr.ts";
import type { Role } from "./coordination/roles.ts";
import type { Session } from "./intercom/session.ts";
import type { LinkDeps } from "./link/runtime.ts";
import type { ClaimDeps } from "./claimlook.ts";
import type { LongRunProcess } from "./longrun.ts";
import type { FaceSeams } from "./lanface.ts";
import type { RunSideDeps } from "./runmode.ts";
import type { TrainId } from "./trainrole.ts";
import type { ServerLookDeps } from "./server-look.ts";
import type { HerdrEvents, HerdrWatch } from "./server-watch.ts";

// Modules share a fixed Config and one mutable State. Timers, in-flight work and fields read by only one module stay local.

export { ENTRY } from "./sessionentry.ts";
/** The entry an ally run writes into its own session: a mark that outlives the server's run records, so a pi that later resumes the session is told to quit (the server grants nothing else on its word). */
export const ALLY_ENTRY = "straw-boss-ally";
// pi-intercom's extension API as constants and minimal types: intercom is a runtime requirement, not an import.
export const REGISTER = "intercom:extension-register";
export interface Channel {
	snapshot(): { connected: boolean; supported: boolean; owner?: { sessionId: string }; state?: { revision?: number; payload: unknown } };
	publish(payload: unknown, options?: { audience?: "owner" | "capable" }): void;
	commitState(payload: unknown, expectedRevision?: number): void;
	listSessions(): Promise<Session[]>;
}
export interface SendResult { requestId?: string; status: string; code?: string; detail?: string }
/** `duty*`: the main's kind and why it has it, written whole at each switch (docs/specs/2026-11-09-agent-kinds.md §2: entries merge field by field, so every entry carries all four). */
export interface PendingHandoff { forwardedInput?: string; from: string; file?: string | null; to: string; pane: string; tab: string; handoff: string; through: number; preparing?: true; transferId?: string; returned?: string; delivered?: boolean; todos: ReturnType<typeof import('./handovertodo.ts').writeHandoverTodos> }
export interface Saved { pendingClose?: { session: string; kind: 'wrap' | 'pause' } | null; commandAt?: number; /** The todos that wait and were in the last advice on waits, each with when it was told (pool/timehint.ts). */ waitHint?: Record<string, number>; /** The waits of other mains on todos of this list that it was told of (pool/waitedby.ts). */ waitedFor?: string[]; manualThrough?: number; pendingTransfer?: PendingHandoff | null; pendingRotation?: { from: string; file: string; transferId: string; live?: true } | null; tower?: boolean; openedBy?: string | null; openedPane?: string; /** The boss wrote to the main whose work this session took over (a rotation, a handover). */ bossWrote?: true; train?: TrainId; duty?: MainKind; dutyFrom?: MainKind | null; dutyWhy?: string; dutyAt?: number; /** The lead seat the boss gave this main (lead.ts), good while `at` is the kind entry's own `dutyAt`: a kind entry written since without it ends the claim. */ lead?: { project: string; at: number } | null; /** When a tower revived this session (docs/specs/2026-11-23-tower-revive.md §6): its inherited subagents are looked at from every start after. */ revived?: number; /** The successor this main opened with boss_handover (handover.ts): its pane, while it lives, refuses a second one. */ successor?: { forwardingInput?: string; forwardedInput?: string; pane: string; tab: string; at: number; transferId?: string; /** Its session id: the role record's `handedOver` mark (roles.ts). */ main?: string; /** When the successor's own extension said it took over (rotclose.ts): this main closes itself once nothing of it runs. */ took?: number; /** When the tower was told this main still could not close 6 hours after (rotclose.ts): it waits no longer. */ blockedTold?: number }; /** A successor: the main that handed over to it (its pane's `sb_handover_from`), until that main heard it took over (rotclose.ts). */ handoverFrom?: string | null; heirWorked?: true; /** When boss_wrap's milestone reached the tower (wrapup.ts): the workspace's tower or the device's standing main may close this main from then on (closemain.ts; boss 2026-12-02). */ wrapped?: number | null; poolWrapAsked?: string; /** A session a rotation started in its predecessor's pane (rotate.ts), until it claimed the role and took its first message (rotatestart.ts). */ rotation?: Rotation | null; /** When this session first made an sb call (engaged.ts): the idle nudge goes only to an engaged main (boss 2026-12-05). */ engaged?: number }
/** Whether the boss wrote to this main, in this session or in one whose work it took over: what a tower opened ends without him only until then. */
export const bossWrote = (s: Pick<State, "saved" | "branch">): boolean => s.saved.bossWrote === true || s.branch().some((e) => (e as { type?: string; message?: { role?: string } }).type === "message" && (e as { message?: { role?: string } }).message?.role === "user");
/** What a rotation's `setup` writes into the new session (docs/specs/2026-11-30-boss-rotate.md): the session it replaces, where, when, and the first message. */
export interface Rotation { from: string; name: string; file?: string; pane: string; tab: string; at: number; prompt: string; transferId?: string; to?: string; live?: true }
export type { Role };
export type Scope = "tab" | "workspace" | "towers" | "all";
/**
 * `run` is the CLI for every command; left out, Herdr's listings, `pane current`, and `report-metadata` go over the socket instead (`socketRun`) and `world` is one `session.snapshot`. `world` is the dashboard's and the GUI's reading of panes and workspaces.
 * `integrationMs` is how long after its start a session checks that Herdr's pi integration is in place (integration.ts); `joinRetryMs` is the waits between a session's asks when its start could not place it or join the net (the last one repeats; session.ts); `adoptMs` is how often a session looks after the sb server; `ask` is how it reaches the server's GUI (host.ts; the control socket by default, through the look); `startRead` is where the recorded server's start time is read from (handover.ts; the process's own cache by default).
 */
export interface Deps { longRun?: LongRunProcess; /** A test's facts for the look at claimed work (claimlook.ts). */ claims?: Partial<ClaimDeps>; rotation?: import('./transfer/participants.ts').RotationParticipants; run?: HerdrRun; world?: HerdrWorld; api?: HerdrApi; call?: HerdrCall; copy?: (text: string) => Promise<void>; env?: NodeJS.ProcessEnv; sleep?: Sleep; promptDir?: string; openUrl?: (url: string) => Promise<void>; watch?: HerdrWatch; stateDir?: string; autoTower?: boolean; nudgeMs?: number; version?: string; guardMs?: number; couple?: boolean; events?: HerdrEvents; detectMs?: number; now?: () => number; later?: (pid: number, args: string[]) => void; adoptMs?: number; restoreMs?: number; integrationMs?: number; joinRetryMs?: number[]; link?: LinkDeps; server?: ServerLookDeps | null; ask?: Ask; startRead?: StartRead; runSide?: RunSideDeps; face?: FaceSeams; /** The session's working folder, where its project's apps.json is read (`process.cwd()`). */ cwd?: () => string; /** Runs the idle wrap-up's look (wrapup.ts) on its schedule, once a minute by default, and returns its stop; a test calls the look itself. */ idleLook?: (look: () => Promise<void>) => () => void; /** How long the lead's confirm waits for the boss (lead.ts). */ leadAskMs?: number; /** A test's look at the computer's memory (callpeer.ts). */ memoryCritical?: () => Promise<boolean> }
/** The dependencies with their defaults filled in; `server` (how a session looks after the sb server, server-look.ts) is null in a session that does not: a test world. */
export type Config = Required<Omit<Deps, "longRun" | "claims" | "rotation" | "stateDir" | "link" | "server" | "ask" | "startRead" | "runSide" | "face" | "idleLook" | "leadAskMs" | "memoryCritical">> & Pick<Deps, "rotation" | "stateDir" | "link" | "server" | "ask" | "startRead" | "runSide" | "face" | "idleLook" | "leadAskMs" | "memoryCritical">;

export interface State {
	fence?: { reason: string; id?: string; durable?: true; receiving?: boolean; starting?: boolean; barrier?: Promise<void>; switching?: true; retry?: () => Promise<void> };
	isTower: boolean;
	joined: boolean;
	isMain: boolean;
	/** This session is the train the tower opened in its tab (docs/specs/2026-11-07-train-workers.md §3.3): a role of its own, never the tab's main. `train` names its project and code. */
	isTrain: boolean; train: TrainId | undefined;
	/** Whether this start has decided if it is a train (session.ts): a train's guard stays closed until it has, when a local sign (trainguard.ts `pending`) says it may be one. */
	trainSettled: boolean;
	/** The local signs of a train (trainguard.ts `signsOfTrain`) taken once at the start and held here: the guard reads this copy, so a record moved away mid-window changes nothing. */
	trainSign: boolean;
	/** The conditional tools, decided at each session start and nowhere else (docs/specs/2026-11-23-lite-main.md §4): a tool list that changes mid-session rewrites the cached prompt. */
	toolSet: { link: boolean; cars: boolean; carApp: boolean } | undefined;
	holdsTower: boolean;
	/** This main stepped down for boss_rotate's new session (membership.ts `resign`): its guard crowns no one meanwhile; a rotation that fails before pi's teardown clears it and claims again. */
	rotating?: boolean;
	/** The todos sb itself gives back to the pool now (pool/tool.ts `giveBack`): the guard sb-pool lets a copy of a pool item go with them. */
	giving?: ReadonlySet<unknown>;
	handedHere?: { from: string; to: string }; // current process, not a fork or a resume of a handed-over session
	handing?: boolean; // prevents a competing rotation or close while opening the successor
	/** Why this session cannot join: it sits in a sub workspace, or Herdr could not say whether it does. */
	barred: string | undefined;
	/** Herdr reopened this pane of a subagent, and it still is that worker (reopened.ts): barred until the boss makes it a main (`release`, which answers why it cannot be one here). */
	worker?: { denied: string[]; /** Its main's session file. */ launcher: string; /** The main at the top, by session id. */ top?: string; release(): Promise<string | undefined> };
	/** While the sub workspace check has no definitive answer: asks Herdr again (or joins the one in flight) and settles `barred`. A caller that needs the net waits for it first (membership.ts). */
	recheck: (() => Promise<void>) | undefined;
	/** Set at shutdown: a refresh still in flight must not write tokens after they are cleared. */
	stopped: boolean;
	// Where it is and what the tab's net says. `c` and `at` are set by the join (or the tower's start) before anything reads them.
	c: Channel;
	at: Place;
	/** The tab's live main agent as of the last refresh, and the main this session pinned as owner before the broker echoes it back. */
	mainId: string | undefined;
	pinned: string | undefined;
	/** The words the role prompts fill in (tab, workspace, main, tower). */
	info: Record<string, string>;
	/** This session's intercom name, which the subagents it launched show as their launcher, and the subagent panes it has marked. */
	ownName: string;
	openedBy: string | undefined; restoredOpener: string | undefined; // the latter: what a restored main had (roles.ts), held until the promotion or the owner's late confirmation consumes it
	kids: Set<string>;
	// The pi session.
	warnings?: ReturnType<typeof paneWarnings>;
	ui: ExtensionContext["ui"] | undefined;
	hasUI: boolean;
	saved: Saved;
	/** The kind this main declared or was migrated to (mainduty.ts); `dutyNow()` is what it runs as. Set from the session's entries at each start. */
	duty: MainKind | undefined;
	/** The project whose lead seat this main holds now (mainduty.ts). */
	lead?: string;
	command?: CommandSeat;
	boxes?: ReturnType<typeof import('./boxseat.ts').createBoxSeat>;
	/** The session's branch of entries now (set at each start), for the todo list a plan and a train sign are read from. */
	branch: () => readonly unknown[];
	/** First entry of the live turn, including all of pi's retries. */
	turnFrom?: number;
	/** When this pi opened the session: its loops are armed from then on (parkloops.ts). Unset after a reload, which opens nothing. */ startedAt?: number;
	/** Last boss input in the turn the tower asked pi to interrupt. */
	interrupt?: { index: number; settled?: true };
	/** The pi session file, the key of this session's role record (roles.ts), and whether the role being taken is one a Herdr restore gave back. */
	file: string | undefined;
	restored: boolean;
	coreMainReady?(rearm: string): void;
	displaced?: boolean;
	/** Claims, refreshes, and guard checks run one at a time through this chain. */
	queue: Promise<void>;
	/** Set while this session holds the tower role. */
	dashboard: ReturnType<typeof startDashboard> | undefined;
	// The GUI runs in the sb server; `viewer` is the channel of a session outside the net that only reads the sessions (host.ts).
	viewer: Channel | undefined;
	/** `remote:<sender device id>` while the run is a Straw Link remote turn: what a message to a local session carries in its header as `origin=`. */
	remoteOrigin: string | undefined;
	// Closing: `quit` is pi's shutdown for this session, `closing` says it was asked for (and whether the pane stays).
	quit: (() => void) | undefined;
	closing: { keepPane: boolean; quitRequested?: boolean; wrapSession?: string; handedCars?: string[]; parking?: boolean; /** sb wrapped it by itself: what the waiting list keeps of it (selfwrap.ts). */ own?: { at: number; why: string; done: string[] }; /** Something reached pi after its quit was asked: the tab is opened again for it (parkmain.ts `cancel`). */ late?: true; /** A close-out started and wrote no record: the role record stays, so the main is no silent `closed` (closeout.ts). */ keepRole?: true } | undefined;
	/** Whether auto mode is on as this session last read it (auto.ts); the Straw Link gate asks it. */
	autoOn: () => boolean;
}

/** What every module is built from: the pi API, the configuration, the state, and the three things all of them ask. */
export interface Kit {
	pi: ExtensionAPI; rotation?: Deps['rotation'];
	cfg: Config;
	s: State;
	guiDir: string;
	me(): string;
	role(): Role | undefined;
	tell(text: string, level?: "info" | "warning" | "error"): void;
}

export function createKit(pi: ExtensionAPI, cfg: Config): Kit {
	const { env } = cfg;
	const s: State = {
		isTower: env.STRAW_BOSS_ROLE === "tower", joined: false, isMain: false, isTrain: false, train: undefined, trainSettled: false, trainSign: false, holdsTower: false, barred: undefined, recheck: undefined, stopped: false,
		// SAFETY: `c` and `at` are set by the join (or the tower's start) before any module reads them; the GUI's `sessions()` tests `c` for undefined.
		c: undefined as unknown as Channel,
		// SAFETY: as `c` above.
		at: undefined as unknown as Place,
		mainId: undefined, pinned: undefined, toolSet: undefined, info: {}, ownName: "", openedBy: undefined, restoredOpener: undefined, kids: new Set(),
		ui: undefined, hasUI: false, saved: {}, duty: undefined, branch: () => [], file: undefined, restored: false, queue: Promise.resolve(), dashboard: undefined, viewer: undefined, quit: undefined, closing: undefined, remoteOrigin: undefined, autoOn: () => false,
	};
	const me = () => env.PI_INTERCOM_SESSION_ID ?? "";
	const role = (): Role | undefined => {
		if (s.isTower) return "tower";
		if (!s.joined) return undefined;
		if (s.isTrain) return "train";
		return s.isMain ? "main" : "member";
	};
	return {
		pi, cfg, s, me, role, rotation: cfg.rotation,
		guiDir: cfg.stateDir ?? join(env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "straw-boss"),
		tell: (text, level = "info") => s.ui?.notify(text, level),
	};
}

import type { HeadlessKit, IntercomLike } from "./kit.ts";
import type { PoolWorkerOpen } from "./poolbox.ts";
import type { Control } from "../closemain.ts";
import type { Session } from "../intercom/session.ts";
import type { Opened, opener, OpenRequest } from "../opener.ts";
import type { Reach } from "../reach.ts";
import type { Config } from "../state.ts";
import type { TerminalOperations } from "../terminal/operations.ts";
import type { IntercomModule } from "./intercom.ts";
import type { Log } from "./log.ts";
import type { Slot } from "./record.ts";
import type { HeadEnsured } from "./head.ts";
import type { Requester } from "../autostate.ts";
import type { AutoMode } from "./automode.ts";
import type { ParkedRow } from "./autotower.ts";
import type { Allows } from "./allows.ts";
import type { ShipCardAsk } from "./towermemory.ts";
import type { Asks } from "./asks.ts";
import type { PromptReply, StandingTimers } from "./standing.ts";
import type { StowTimers } from "./towerstow.ts";
import type { KidsPort } from "./runkids.ts";
import type { WaitDigest, WaitList } from "./waitlist.ts";
import type { LinkWaits } from "./linkwaits.ts";
import type { LineReading } from "../lineboard.ts";
import type { MainFact } from "./unitstop.ts";
import type { UnitStopInput } from "../link/holdertypes.ts";
import type { Runs } from "./runs.ts";
import type { AllyPort, RunsOptions, ServiceStatus } from "./runtypes.ts";
import type { ServerTools } from "./runtools.ts";
import type { PressDeps, PressDoor } from "./waitpress.ts";
import type { Seen } from "./towerseen.ts";
import type { CarBook } from "./carbook.ts";
import type { ServiceRecord } from "./towerstore.ts";
import type { SlipDeps } from "./towerdirect.ts";


export interface TowersOptions {
	meter?: import("./costmeter.ts").JobMeter;
	slot: Slot;
	cfg: Config;
	terminal?: TerminalOperations;
	env: NodeJS.ProcessEnv;
	/** A new client of the broker (the server's `IntercomModule.connect`); each identity has one of its own. */
	connect: IntercomModule["connect"];
	/** Resolves once the server's own broker connection is up: at once when it is, else at its next `intercom-connected`. An identity that lost its connection registers again only then (S4). */
	online?(): Promise<void>;
	log: Log;
	pid: number;
	startedAt: number;
	/** Whether `towerRuns.enabled` is on now: read at each activation and each `ensure`. */
	enabled(): boolean;
	/** The live sessions as the server's own connection sees them: how a resident tower of an older build is told. */
	sessions(): Promise<Session[]>;
	/** How long a Herdr restart is given to bring the tower tabs back, how often the tokens are written again, and how often a waiting service looks at its resident. */
	recoverMs?: number;
	/** How often the minute after a restart looks at the tabs again (2 s); a test shortens it to leave the minute's look out of what it pins. */
	recoverPollMs?: number;
	refreshMs?: number;
	/** How often a controller's opened mains are checked against the roster and the policy (15 s; revoke.ts). */
	revokeMs?: number;
	/** How often the role records are swept for dead mains (60 s; deadwatch.ts). */
	deadMs?: number;
	republishMs?: number;
	residentMs?: number;
	/** How long `ensure` waits for the identity to register before it answers. */
	registerMs?: number;
	retryMs?: number[];
	/** Replaces the runs' seams (timers, starting pi, the settings check, liveness), for tests. */
	runs?: Partial<RunsOptions>;
	/** Replaces the headless children's seams (the spawn, pi's path, the kill), for tests. */
	kidsPort?: Partial<KidsPort>;
	/** The line typed into a standing pane's shell to start the tower prompt (main.ts builds it from the CLI beside the server); without it the server types nothing and reports no stand-in. */
	promptCommand?: (workspace: string) => string | undefined;
	/** Whether this device has no boss at it (main.ts): its stand-ins stay idle whatever cards wait. */
	unattended?: () => boolean;
	/** The timers of the standing pane (standing.ts) and of the look that closes it between runs (towerstow.ts), for tests, and `standingWait`: */
	standing?: Partial<StandingTimers>; stow?: Partial<StowTimers>; standingWait?: /* the clock of a run's wait for the prompt's exit (tests) */ { now: () => number; sleep: (ms: number) => Promise<void> }; closeWait?: /* the clock of a train's close after its done milestone (towertrain.ts `closeTrain`; tests) */ { sleep: (ms: number) => Promise<void> };
	/** A request to the link holder as a tower identity (main.ts; absent in a world without one). `served`: the server's own request as that identity, as the link service's `request` takes it. */
	link?: (body: unknown, from: string, served?: boolean) => Promise<unknown>;
	/** The server's own part of `boss_server` for a run. */
	server?: ServerTools;
	/** The link holder's messages for the tower identities, as an ally run takes them (B6; absent in a world without a holder). */
	ally?: AllyPort;
	/** The Allows the dialog hub holds, against which an ally run's gated tool call (and a local run's approved `link_request`) is taken. */
	allows?: Allows;
	/** His yes to a card that asks for his computer (loans.ts). */
	lend?: PressDeps["lend"];
	/** The asks the towers made for their mains. */
	asks?: Asks;
	/** His press on the ship list's own card (shipcard.ts). */
	shipPress?(ask: ShipCardAsk): void;
	/** The car book (carbook.ts): a forward the tower stamps and a train it opens are noted there, for the checks of the server to rest on. */
	cars?: Pick<CarBook, "noteForward" | "noteTrain" | "remoteOf" | "appRemotesOf" | "appNamesOf"> & Partial<Pick<CarBook, "restartHint" | "waitCars" | "todoFate" | "slips">>;
	/** Auto mode (automode.ts): the head's `boss_auto` acts through it. `report`, the last return list, is the primary's alone: a secondary server follows the switch and has no list. */
	auto?: Pick<AutoMode, "view" | "decided" | "bossAuto" | "onSwitch"> & Partial<Pick<AutoMode, "report">>;
	/** Hands the service to a test as soon as it is built. */
	expose?: (towers: Towers) => void;
	/** The wait router (linkwaits.ts): a run's `waitsOn` and `ally_escalate`, and the press of a link card, act through it. */
	waits?: Pick<LinkWaits, "sent" | "escalate" | "pressed" | "handleOf" | "newId" | "delegateCard" | "eventSent" | "took" | "inTurn" | "cancel">;
	/** The server's last reading of the resource lines (linewatch.ts); without it, or before its first look, they are read when somebody asks. */
	lines?: () => LineReading[] | undefined;
}
export interface Ensured { id: string; workspace: string; label: string; tab?: string; pane?: string; opened: boolean; resident?: true; live: boolean }
export interface TowerRow { workspace: string; label: string; id: string; state: "waiting" | "registering" | "live"; queue: number; service?: ServiceStatus }
import type {DeadRow} from '../revive.ts';
export interface Towers {
	leadOpen(workspace: string, session: string, args: unknown): Promise<Record<string, unknown>>;
	/** The end of auto mode for the towers and the head (autotower.ts `showParked`, A1): every parked card loses the flag and a card that still waits is open for the boss again, listed; the rows of those, for the return list. */
	showParked(): ParkedRow[];
	/** Starts the service when the flag is on: converts resident-tower records, adopts every `service.json`, registers the identities, and watches Herdr. Idempotent. */
	activate(): Promise<void>;
	/** Whether the runs of the last server are loaded and the identities adopted (true when the tower runs are off: there is nothing to load). */
	loaded(): boolean;
	/** Whether the tower runs are being restored after a start (`recoverUntil`), or not loaded yet: Herdr may not list every pane. */
	recovering(): boolean;
	/** Gives a workspace its tower (a promotion, `/boss tower`, a handover from a resident tower of this build). */
	/** `view`: headless runs only (towerRuns.headless): a viewer tab is made when none runs; without it the service has no tab (docs/specs/2026-11-23-f-entry.md §2.2). */
	viewExisting(workspace: string, holder: string): Promise<string>;
	ensure(request: { workspace: string; pane?: string; cwd?: string; pid?: number; made?: { pane: string; at: number }; view?: boolean | "attended" }): Promise<Ensured>;
	/** The boss closed the tower: its tab goes, and the service with it. */
	close(workspace: string): Promise<{ workspace: string; id: string }>;
	/** The opener, with the persisted ledger, for the workspace's tower. */
	openMain(request: { workspace: string; localRun?: string; request: string; sender: string; label?: string; role?: string }): Promise<Opened>;
	/** The `close-main` ask from the workspace's tower identity. */
	closeMain(request: { workspace: string; query: string }): ReturnType<Control["closeMain"]>;
	/** The holder's sink for a `unit-stop` that passed its checks (unitstop.ts): decides it from the route table and writes it on the route, which the revoker then carries out. Never rejects. */
	unitStop(stop: UnitStopInput): Promise<void>;
	/** The mains ally runs opened that are on record, with the name and pane state the broker and Herdr give them now (the `mains` of a unit-status). */
	mains(): Promise<MainFact[]>;
	/** A new Herdr server took over: finds the tower tabs again and writes the tokens. */
	takeover(): Promise<void>;
	status(): TowerRow[];
	stateOf(workspace: string): TowerRow["state"] | undefined; // `waiting` while a resident tower holds the workspace (the page shows that tower, not the service); none when the server stands in for no tower there
	/** A main was closed from the page: every service drops the `opened` route of that session, except one that carries a stop the box accepted, which the revoker lets go itself with its done line and notice (a close the tower makes drops it itself). Never throws. */
	forget(session: string): void;
	owns(id: string): boolean; // the session id is the identity of one of the services: it has no pi and no bridge, so it is ended, not asked to quit
	/** The worker of a pool item a teammate pushed here (docs/specs/2026-12-02-todo-pool.md §8, Phase C): opened by code through the worker door of a live tower in the item's project (workerwire.ts `poolWorkerDoor`). */
	poolWorker(w: PoolWorkerOpen): Promise<Opened>;
	reportDeaths?():DeadRow[];
	sweepParked?(): void;
	reviveReport?(ws:string,session:string,delegate:string,key:string):Promise<void>;
	/** The wait router's seams (linkwaits.ts): a workspace's tower identity, and a code-written line from it to local sessions. */
	/** A watch line to a session (watches.ts), on the control channel as the workspace's tower identity: whether the session took it. */
	watchSend(workspace: string, session: string, text: string, facts: { key: string; state: string; id?: string }): Promise<boolean>;
	identityOf(workspace: string): string | undefined; post(workspace: string, to: string[], text: string, kind: "link_wait" | "link_wait_state" | "link_notice" | "box_report", extra: Pick<import("../header.ts").Stamp, "wait" | "peer"> & { /** A note the session reads on its next turn, which starts none (B1). */ quiet?: true }): Promise<boolean>;
	/** The runs of the services (runs.ts): claims, the run's requests, the boss's events. */
	runs: Runs;
	/** Auto mode (autotower.ts): the open boss waits that are parked, for the watch and the tests. */
	parked(): ParkedRow[];
	/** The head tower (head.ts): a service of kind `head` in a workspace of its own, made on first use and kept after; the same machinery as a workspace tower's service. */
	head: {
		ensure(): Promise<HeadEnsured>;
		close(): Promise<{ workspace: string; id: string } | undefined>;
		status(): TowerRow | undefined;
		/** The boss's words to the head, from any channel: the head workspace is made when it is missing, and a boss event with `present` wakes a run (or goes into the live one). */
		event(text: string, requester?: Requester, door?: "pane" | "viewer" | "page", answers?: string): Promise<{ workspace: string; id: string; command?: string }>;
	};
	/** The tower prompt in a standing pane (standing.ts): its poll, Ctrl+D, and exit. */
	prompt(cmd: "prompt-poll" | "prompt-leave" | "prompt-gone", workspace: string, pid: number, answering?: boolean, draft?: boolean): Promise<PromptReply | { ok: true }>;
	/** Messages wait in the link inbox for this tower identity: ally runs are started for them. */
	allyWaiting(identity: string): void;
	/** The GUI panel's request on a workspace's memory (`POST tower/<workspace>/memory`, towermemory.ts `memoryRequest`). */
	/** The boss's request on a tower's memory; a `press` waits for the raiser's notice (waitpress.ts), the rest answer at once. */
	memory(workspace: string, json: Record<string, unknown>, via?: PressDoor): { status: number; body: Record<string, unknown> } | Promise<{ status: number; body: Record<string, unknown> }>;
	/** The boss's open waits of every tower and the head, or of one workspace (or `head`): the read behind `boss-waits` (waitlist.ts). Throws for a workspace nobody serves. */
	waitList(only?: string, own?: string, history?: boolean): WaitList;
	waitWorkspaces(): { keys: string[]; complete: boolean };
	/** The digest of one workspace's own waits that its standing prompt's and its runs' polls carry; undefined when the server stands in for no tower there. */
	waitDigest(workspace: string): WaitDigest | undefined;
	/** A tool a run calls (`run-tool`): checked against the token's kind, done as the tower identity. */
	runTool(request: Record<string, unknown>): Promise<{ text: string; details?: unknown }>;
	/** A headless run's approval (`run-approve`): the server's own dialog; its yes is the run's Allow for that call. */
	runApprove(request: Record<string, unknown>): Promise<{ approved: boolean }>;
	/** The sender's device answered an ally run's `forward` confirm; for a headless run its yes is the Allow of that call. */
	confirmed(dialogId: string, allow: boolean): boolean;
	/** The workspace tower identities this service registered, with their workspace and checkout (Straw Link's `NetView.served`): one with no pane while `towerRuns.headless` is on takes deliveries too, any other only `sends`. */
	servedTowers(): { id: string; workspace: string; cwd: string; sends?: true }[];
	/** The device waits code could not send, tried again (waitunsent.ts): asked once a minute. */
	retryWaits(): Promise<void>;
	/** The waits of a main on a device (its short id) that have not gone yet, dropped because it withdrew them: how many. */
	dropWaits(from: string, short: string): number;
	/** The identities leave the broker; tokens and files stay. */
	stop(opts?: { quitRuns?: boolean }): Promise<void>;
}

export interface Live {
	record: ServiceRecord;
	state: TowerRow["state"];
	client?: IntercomLike;
	kit?: HeadlessKit;
	reach?: Reach;
	control?: Control;
	open?: (input: OpenRequest) => Promise<Opened>;
	/** The revive of a dead main of this workspace (opener.ts `revive`), on the same queue as the opens. */
	revive?: ReturnType<typeof opener>["revive"];
	/** The opener an ally run opens mains with: its ledger is the ally runs' own (allyroute.ts), so the local brief never lists them. */
	openAlly?: (input: OpenRequest) => Promise<Opened>;
	/** What a car slip's direct path reads (toweridentity.ts `slipDeps`, towerdirect.ts). */
	slip?: SlipDeps;
	/** The start in flight: the wait for a resident tower, then the registration, then the tokens. */
	starting?: Promise<void>;
	registered?: Promise<boolean>;
	/** The standing pane is being replaced (`renew`). */
	renewing?: boolean;
	/**
	 * The recorded pane is proven to be this service's own seat (typegate.ts `seatGate`). A service the server made or renewed is seated; one adopted from `service.json`, or after a Herdr came back, is not until `prove` says so: nothing is
	 * typed, marked, or woken in a pane before (a lost session's reused ids can name the boss's own shell, VM pass B7 F10). `epoch` moves whenever the proof is voided, so a proof read before it is not believed after.
	 * The proof is for one terminal of the pane (`terminal`, typegate.ts `proofGate`): each act asks it of a listing read just before, so a new Herdr that answers before the server's connections are acknowledged again is a stranger's at once.
	 */
	seated: boolean;
	terminal?: string;
	epoch: number;
	stopped: boolean;
	/** The messages taken, for dedupe (towerseen.ts); opened when the first message comes. */
	seen?: Seen;
	/** What `request-open` answered for the `link_request`s of local runs that are not yet run or dropped: request id → the lines the holder said the request does. */
	requests: Map<string, string[]>;
}

import type { RosterState } from "./roster.ts";
import { OWNER_CAP, OWNER_LIST_CAP, type OwnerSink } from "./ownerwire.ts";
import { ADJUST_CAP, type AdjustSink } from "./capwire.ts";
import { JOB_CAP, type JobSink, SERVES_EVIDENCE } from "./jobwire.ts";
import { Buffer } from "node:buffer";
import { restrictLabel } from "./text.ts";
import type { Session } from "../intercom/session.ts";
import type { LinkConfig } from "./config.ts";
import type { DeviceKeys } from "./device.ts";
import { PayloadTooLargeError, RelayError } from "./errors.ts";
import type { Board, BoardWireEntry, MainStatus, OperateMessage, Presence, UnitStatus, WaitWire, WorkspaceState } from "./kinds.ts";
import { POOL_CAP, type PoolWire, type WirePoolItem } from "./pool.ts";
import type { TeamAdmin, InviteView, JoinRequestView, JoinView, Prefill, TeamView } from "./admin.ts";
import type { Outbox } from "./outbox.ts";
import type { RelayClient } from "./relay.ts";
import type { NetView } from "./routing.ts";
import type { Backoff, Sleep } from "./retry.ts";
import type { InboxItem, LinkStore, TeamFile, ThreadRow } from "./store.ts";
import type { DialogAnswerInput } from "./dialogs-out.ts";
import { WORK_CAP, type WorkList } from "./workwire.ts";

/** The part of the relay client the holder uses; tests swap in the same client over a fake `fetch`, and the live test uses the real one. */
export type RelayPort = Pick<RelayClient, "stream" | "postEnvelope" | "postLive" | "getRoster" | "createTeam" | "appendRoster" | "createInvite" | "join">;

export interface HolderOptions {
	store: LinkStore;
	/** Whether the election's record names this session; asked under the lock before a relay event is acted on. */
	isHolder: () => boolean;
	/** The user's teams and projects, read fresh. */
	config: () => LinkConfig;
	/** The state directory (config.json lives there), the home folder, and the pi agent folder: the GUI's team changes write config.json and check a project against the last two. */
	stateDir?: string;
	runsOn(): boolean;
	home?: string;
	agentDir?: string;
	/** Whether this computer is attended (no policy file makes it unattended): `link_request` and the GUI's team changes are refused otherwise. Default true. */
	attended?: () => boolean;
	/** One reading of Herdr and pi-intercom; `withTabs` adds every workspace's tabs (a presence needs them, a delivery does not). */
	net: (withTabs?: boolean) => Promise<NetView>;
	relay: (url: string, device: DeviceKeys) => RelayPort;
	/** Tells a tower a message waits in the inbox for it. The tower takes it when idle and answers with `taken`. */
	offer: (tower: Session, id: string) => void | Promise<void>;
	/** Raises a notice for the boss (the GUI, or the session's own screen). */
	notify: (text: string, level?: "info" | "warning" | "error") => void;
	/** The holder was displaced or its record is gone: the module stops it. */
	onDisplaced?: () => void;
	/** A confirm-answer for a dialog this device's tower put to a sender's device (Remote turns, `forward`): the device, digest, and once were checked. */
	confirmed?: (tower: string, dialogId: string, allow: boolean) => void;
	now?: () => number;
	sleep?: Sleep;
	backoff?: Backoff;
	/** How often the inbox is offered to towers and the config looked at again (default 5 s), and how often a presence goes out (default 30 s). */
	drainMs?: number;
	presenceMs?: number;
	/** How long an offer stands before it is made again (default 30 s). */
	offerAgainMs?: number;
	/** How long `send` waits for the relay to take an envelope before it reports it queued (default 10 s). */
	postWaitMs?: number;
	/** How long a team's outbox stays halted by a 401 before the refused envelope is tried again (default 60 s; a 401 can be a clock that was off). */
	haltRetryMs?: number;
	/** Where the mains' work board entries are (`<state dir>/board`); without it no board is sent. */
	boardDir?: string;
	/** The least time between two boards to one team (default 15 s); a test shortens it. */
	boardMinMs?: number;
	/** The most messages kept in the inbox from one sender (default 100) and in all (default 500); past that the relay keeps the envelope. */
	inboxPerSender?: number;
	inboxMax?: number;
	/** The asks local towers made for their mains and have not had answered (src/server/asks.ts): a `tower-reply` is taken as a reply only against one, once, from the device asked. */
	asks?: { take(q: { team: string; device: string; ask: string }): { main: string; mainName: string; tower: string; workspace: string; wait?: string; /** The envelope that carried the ask. */ envelope?: string } | undefined };
	/** Told, at each pass of the inbox, that messages wait for a tower identity the sb server runs (src/server/towers.ts): an ally run is woken for them. */
	served?: (identity: string) => void;
	/**
	 * Opens or wakes a tower for the team's project (src/server/opentower.ts) when no tower of it is open. `open` (an unattended device, a `dispatch` sender) takes a workspace of the project or makes one; `wake` (an attended device,
	 * a teammate at `reply` or higher) only gives the tower to a workspace the device already has, and answers `no-workspace` when there is none. Absent: nothing is opened. `from` is the controller whose message found no tower:
	 * a failed `open` is told to it and the admins (docs/specs/2026-11-05-link-shared-box.md).
	 */
	openTower?: (project: string, toWorkspace: string | undefined, from: string, mode: "open" | "wake") => Promise<void | "no-workspace">;
	/** How often `caps` is sent unchanged (default an hour) and the least time between two (default 15 s). */
	capsMs?: number;
	capsMinMs?: number;
	/** An unattended device: where a `dialog-answer` goes once the sender is checked to be attended and at `dispatch` now (src/link/dialogs-out.ts `DialogForwarder.answer`, which checks the rest). */
	dialogAnswer?: (a: DialogAnswerInput) => void | Promise<void>;
	/** Where a taken `operate` message goes. A build with no sink does not list `operate/1` in its caps and drops what it is sent. */
	operate?: (message: OperateIn) => void;
	/**
	 * An unattended device: whether its policy grants anyone `operate` now. `operate/1` is in its caps only while this says so (a box that grants nobody is offered to nobody), and a change is sent as new caps at the next tick. Read at each tick
	 * and when caps are built; one that throws reads as no. Not given: the sink alone decides (an attended device).
	 */
	operateOn?: () => boolean;
	/** Told at the first tick, and at each tick that reads `operateOn` differently than the one before. Must not throw (one that does is logged without its message). */
	operateChanged?: (on: boolean) => void;
	/**
	 * Told right after a team's roster changed on this device (entries applied and stored) and when the team stops (the box removed, a fork): the operate guard rechecks its sessions then (docs/specs/2026-11-07-link-operate.md §5.6).
	 * `member` already answers from the new roster. Called outside the holder's lock, except from a team's stopping; it must not throw, and one that does is logged without its message and ignored.
	 */
	onRoster?: (team: string) => void;
	/** An unattended device: where a `unit-stop` goes once the holder's checks passed (docs/specs/2026-11-07-link-remote-stop.md §4: this device unattended, an attended sender at `dispatch` now, a request no older than 15 minutes, a known mode). The server's checks follow there. */
	unitStop?: (a: UnitStopInput) => void | Promise<void>;
	/**
	 * The wait router of the sb server (src/server/linkwaits.ts, docs/specs/2026-11-21-box-mac-waits.md): with it this device lists `tower.wait` in its caps. `take` gets every inbox message that carries a wait (an open one for this
	 * computer, or a state of one either end holds) with the workspace delivery picks for its project, and answers whether it is taken (it then leaves the inbox) or waits there. `orphan` gets the reply to an ask whose main is gone
	 * or no longer a main (C2): taken, it never reaches an ally run. `notice` gets a box's notice that names an ask (`ref`, C4).
	 */
	waits?: {
		/** True: taken (it leaves the inbox). False: no tower here routes it (none is open, or one the server does not run), so it is a tower message that found no tower. `held`: it stays in the inbox for a later pass. */
		take(item: InboxItem, workspace: string | undefined): Promise<boolean | "held" | "held-notified">;
		orphan?(item: InboxItem, mainName: string, workspace: string | undefined): Promise<boolean | "held">;
		notice?(n: { team: string; device: string; label: string; kind: string; text: string; ref: string }): void;
		/** The open waits a device's mains have on this computer, by the main's handle (`L<n>` ids): the ally card's "waiting on" line (item D). */
		openOn?(device: string): Record<string, string[]>;
	};
	/** The work pool across devices (docs/specs/2026-12-02-todo-pool.md §8, Phase C; src/pool/away.ts): with it this device lists `pool.v1`. `take` gets each pool message under the holder's lock, after the receive checks, and answers what goes back to its sender. */
	pool?: PoolSink;
	/** A box's worker cap moved by a teammate's standing main (capwire.ts, server/capadjustops.ts): with it this device lists `cap.adjust`. `take` answers a `set` that passed the holder's checks, under its lock. */
	capAdjust?: AdjustSink;
	/** The job wire (jobwire.ts, server/jobops.ts): with it this device lists `job.v1`, and `serves:evidence` while its policy declares evidence targets. Called under the holder's lock. */
	jobs?: JobSink;
	/** The local-only, project-scoped answer to a single owner query. */
	owner?: OwnerSink;
	/** What an attended device keeps of its unattended teammates (src/server/remote.ts): their lists of work, and a record of what was sent to them. */
	remote?: RemoteSink;
}
/** Only `sending` may throw: a message whose record cannot be written is not sent. */
export interface RemoteSink {
	/** A message to `device` got the id `id` and is about to be kept and posted; `first` is the id it had before, when it goes again as a plain `tower`; `wait` that of the wait it opens there. */
	sending(m: { id: string; first?: string; wait?: string; team: string; device: string; text: string; tab?: string; at: number; /** An answer, a notice or a wait: no work there begins by it at once. */ quiet?: true }): void;
	/** Envelope `id` did not go: the relay refused it for good, or it could not be kept here. */
	unsent(id: string): void;
	/** The answer to the ask in envelope `id` came. */
	answered(id: string, text: string): void;
	/** A machine's `unit-status` came, with its list of work or without one. */
	told(m: { team: string; device: string; at: number; work?: WorkList }): void;
}
/** A pool message the holder took: its team, its sender with the roster's attended flag and the level this device gives it, and the message. */
export interface PoolIn { team: string; from: string; fromLabel: string; fromAttended: boolean; level: string; message: PoolWire }
/** `board`: the items received from the devices of `team`, for this device's board (`names` gives a holding session's name). */
export interface PoolSink { listing?(team:string):Promise<import('../pool/rule.ts').Item[]>; take(m: PoolIn): PoolWire[]; board?(team: string, names: (session: string) => string | undefined): WirePoolItem[] }

/** An `operate` message the holder took (docs/specs/2026-11-07-link-operate.md §5.1): checked, decrypted and in the right direction for its sender. `dropped` is the relay's resync hint. */
export interface OperateIn { team: string; from: string; fromAttended: boolean; message: OperateMessage; ts: number; dropped: number }
/** Why `sendLive` did not send: the peer (or this end) does not take operate, the relay does not yet, or the send is in the wrong direction. */
export class OperateSendError extends Error {
	readonly reason: "peer" | "relay" | "direction";
	constructor(reason: "peer" | "relay" | "direction", message: string) {
		super(message);
		this.name = "OperateSendError";
		this.reason = reason;
	}
}

/** A `unit-stop` the holder accepted: `at` is its header `ts`. `mode` is one of `STOP_MODES`. */
export interface UnitStopInput { team: string; from: string; stopId: string; handle: string; mode: string; reason: string; at: number }
/** The modes of a stop this build takes, and how old (at the box, by the request's own `ts`) a stop may be. */
export const STOP_MODES = ["quit", "interrupt"] as const;
export const STOP_MAX_AGE_MS = 15 * 60_000;
/** What `requestUnitStop` answers: `sent` when the relay holds the request, `queued` when it does not yet (it is sent again until it does), or why it was not sent. */
export type UnitStopResult = { ok: true; status: "sent" | "queued"; stopId: string; id: string } | { ok: false; error: string };

/** `served`: the server made the request as one of its own runs (main.ts), so a tower identity it runs with no pane may be the sender (routing.ts `towerAt`); nothing a session sends sets it. */
export interface ConfirmRequestInput { fromSession: string; served?: boolean; team: string; device: string; dialogId: string; digest: string; tool: string; args: string; tower: string }
/** A confirm-request another device sent, waiting for this device's boss. */
export interface ConfirmView { dialogId: string; team: string; from: string; fromLabel: string; fromShort: string; digest: string; tool: string; args: string; tower: string; at: number }
export const CONFIRM_MAX_MS = 10 * 60_000;
export const CONFIRM_MAX = 20;
/** `awaitsReply`: an ask id (32 hex) a local tower made for a main; `inReplyTo`: the ask id of the message this one answers (an ally run's reply). Each is written to the wire only against the peer's `caps` (Replies for a main). */
/** `wait`: a link wait or its state (docs/specs/2026-11-21-box-mac-waits.md §2.3), written as the sixth field to a peer whose `caps` list `tower.wait`; to any other an open wait goes as text whose first line is `[waits on you: <what>]`, and a state is not sent. */
/** `served`: as in `ConfirmRequestInput`. */
export interface SendRequest { /** The tab of this computer that sends it: the name in the sent record. */ tab?: string; report?: true; fromSession: string; served?: boolean; team?: string; device: string; workspace?: string; text: string; reply: boolean; awaitsReply?: string; inReplyTo?: string; wait?: WaitWire }
export type SendResult = { ok: true; text: string; details: Record<string, unknown> } | { ok: false; error: string; code?: "no_tower" | "no_holder" | "not_sent" };
/** What the GUI shows as a notice. `data` is plain text and numbers: the page puts them in text nodes. */
export type AlertKind = "join-request" | "confirm" | "dialog" | "fork" | "mismatch" | "unreachable" | "inbox" | "held" | "served" | "notice";
/** A tower the sb server runs (src/server/towers.ts) is an identity, not a session: it takes no offer, so what is for it waits in the inbox until an ally run takes it (B6). */
export const SERVED_TOWER = /^sb-tower-/;
export const OPEN_BACKOFF_MS = 60_000;
/** A wake that worked hides the notice for this long, counted from the first of the wakes that worked in a row; a tower that has not taken the message by then is the boss's to hear of. */
export const WAKE_GRACE_MS = 2 * 60_000;
/**
 * A wake backs off by what it ended in, doubling from a minute for each time in a row it ended the same way: a tower the net never shows and a computer with no workspace to wake are not tried every minute for a week
 * (each try is two Herdr calls and two lines of link.log, which rotates at 1 MiB). A failed wake waits at most 10 minutes, the others 30.
 */
export const WAKE_BACKOFF_MS = 60_000;
export const WAKE_CAP_MS = { none: 30 * 60_000, woke: 30 * 60_000, failed: 10 * 60_000 } as const;
/** How many towers one sender's messages wake at once: the rest wait their turn (a sender names workspaces, and each wake is a Herdr round trip). */
export const WAKES_PER_SENDER = 3;
/** Why a wake failed, in the words the boss reads (the server's own words stay in link.log): the page maps the same three codes. */
export type WakeReason = "service" | "project" | "other";
export const WAKE_WHY: Record<WakeReason, string> = { service: "the tower service is still starting", project: "the team's project folder is missing or not allowed on this computer", other: "something went wrong; link.log has the details" };
/**
 * How a wake of an existing workspace's tower stands: `queued` waits for one of its sender's wakes to end, `waking` is in flight, `woke` worked; `failed`, `none` (nothing to wake) and `off` (tower runs are switched off, which no wake can change)
 * are what the notice tells. `streak` counts the times in a row it ended the same way; `sig` is the workspaces of the project a `none` saw, to try again when they change.
 */
export interface WakeState { at: number; first: number; state: "queued" | "waking" | "woke" | "failed" | "none" | "off"; streak: number; reason?: WakeReason; sig?: string }
/** The pi the server started for a run, which sits in the standing pane while the run lives: the message is the tower's, even if the run's pi is the session found there. */
export const SERVED_RUN = /^tower run · /;
/** A message in the inbox that has not reached a tower, as the notices read it: who sent it and when it came, and (once a drain found no tower for it) the workspace label or project the notice names. */
export interface Waiting { team: string; from: string; fromId: string; since: number; toWorkspace: string; offered: boolean; /** An answer whose main no reading shows just now (`REPLY_ABSENT_MS`): it waits for that main, not for a tower, and asks the boss nothing. */ absent?: true; served?: boolean; identity?: string; workspace?: string; project?: string; target?: string; wakeKey?: string; local?: "none" | "off" }
export interface LinkAlert { id: string; kind: AlertKind; level: "info" | "warning" | "error"; team: string; teamName: string; data: Record<string, string | number> }
/** A teammate's workspace as the map shows it beside the local bases (spec, GUI). */
/** `unattended`: the device is an unattended box (the roster says so): its card says how many units are online, not its mains; absent for a teammate's computer, whose mains and workers the card lists. */
export interface AllyBase { id: string; team: string; teamName: string; device: string; short: string; label: string; online: boolean; unattended?: true; workspace: string | null; tower: string; tabs: { label: string; state: string }[] }
/** The compact reading the net snapshot carries: it changes only when something worth redrawing does. */
/** What an unattended device last said about its units (`unit-status`, kept in memory): shown beside its ally bases while it keeps saying it. */
/** `at` is when this computer took the status (epoch ms), for the card's clock; `stale` is set when the device has sent no status for `UNITS_FRESH_MS`: what is shown is its last one. */
export interface DeviceUnits {
	team: string;
	device: string;
	units: UnitStatus[];
	/** The mains this computer may stop, when the box sent them (it does so only against this device's `caps`). */
	mains?: MainStatus[];
	/** The box's fresh `caps` list `unit-stop`, so a stop request is worth sending (the page shows a Stop button, `/boss link stop` goes on); absent for a box that takes no stop (a 0.60 box, which sends no `mains` either). */
	canStop?: true;
	/** With `mains`: the dispatchers the mains name (`by`), as this team's roster labels them; this computer's own is `self`. */
	dispatchers?: Record<string, { label: string; self?: true }>;
	/** The open link waits of the device's mains on this computer, by handle (docs/specs/2026-11-21-box-mac-waits.md §5). */
	waiting?: Record<string, string[]>;
	at: number;
	stale?: true;
}
export interface LinkSummary { allies: AllyBase[]; alerts: LinkAlert[]; confirms: ConfirmView[]; units: DeviceUnits[] }
/** Units a peer's `unit-status` may carry that are kept; how long one counts as current; how many notices are kept, and for how long. */
export const UNITS_MAX = 32, UNITS_FRESH_MS = 3 * 60_000, UNITS_GONE_MS = 30 * 60_000, NOTICES_KEPT = 20, NOTICE_KEEP_MS = 24 * 3600_000;
export const listedStatus = (status: Pick<DeviceUnits, "at" | "units">, now: number) => now - status.at <= UNITS_GONE_MS && status.units.length > 0;
/** The whole state the team settings page draws. */
export interface LinkView extends LinkSummary {
	deviceId: string;
	short: string;
	label: string;
	relay: string | undefined;
	teams: TeamView[];
	invites: InviteView[];
	joinRequests: JoinRequestView[];
	join: JoinView | undefined;
	prefill: Prefill | undefined;
	/** The boss's delegate this device names (link config `delegate`, D14): its label, the level this device gives it, and whether its fresh caps list `tower.approval`. */
	delegate?: { device: string; short: string; label: string; owner?: string; level: string; approval: boolean };
}
export const HEAD_DIFF_MS = 2 * 60_000, DOWN_MS = 2 * 60_000, HELD_MS = 10 * 60_000;
/** A reply for a main that the main has not taken this long after the first offer (an older build never connects to the channel) goes to an ally run, which is told who asked. */
export const REPLY_OFFER_MS = 5 * 60_000;
/** With a wait router (C2, docs/specs/2026-11-21-box-mac-waits.md §4) a live main keeps the offer of its reply until the ask itself ends (24 hours, src/server/asks.ts `ASK_KEEP_MS`). */
export const REPLY_HOLD_MS = 24 * 3600_000;
/** How long every reading that shows anybody must miss the main an answer is for before that main counts as gone (C2): the intercom list can miss a live session for seconds. */
export const REPLY_ABSENT_MS = 60_000;
/** How long a box lets a message with an ask wait with no run started before it tells the asker (C4). */
export const STUCK_MS = 10 * 60_000;

export interface AllyDevice { id: string; short: string; label: string; online: boolean; unattended?: true; ageMs: number | null; roster: number | null; workspaces: WorkspaceState[] }
export interface AllyTeam { team: string; name: string; devices: AllyDevice[] }
/** An ally's board as a tower reads it: text from the sender, cut and cleaned again; the device's label is the roster's. */
export interface AllyBoardEntry { id: string; workspace: string; tab: string; main: string; now: string; items: BoardWireEntry["items"]; lineChangedSecondsAgo?: number; activeMinutesAgo?: number }
/** An ally's capacity row as a tower reads it (docs/specs/2026-11-24-capacity.md): points and load in plain numbers, the paused mains by their entry ids with when they resume. */
export interface AllyCapacity { points: number; budget?: number; load1: number; cores: number; ready: number; minReady?: number; open: number; paused: { id: string; until?: string }[] }
/** `holds` and `heldBy` (docs/specs/2026-11-26-device-hold.md): the boxes its board says it holds, and the teammate whose hold its board says it honours. */
export interface AllyBoard { poolList?:import('./poolheadlines.ts').PoolReport|'unknown'; origin: "remote"; team: string; teamId: string; device: { id: string; short: string; label: string }; online: boolean; boardSecondsAgo: number; entries: AllyBoardEntry[]; capacity?: AllyCapacity; holds?: { device: string; short: string; label: string; sinceSecondsAgo: number }[]; heldBy?: { device: string; short: string; label: string; sinceSecondsAgo: number } }
/** A board from a device that has been offline longer than this, or is older than 7 days, is not shown (spec, Holding allies' boards). */
export const BOARD_OFFLINE_MS = 2 * 3600_000, BOARD_MAX_AGE_MS = 7 * 24 * 3600_000;
/** The board is sent at most this often per team, and once an hour unchanged; a relay without the kind is left alone for an hour. */
export const BOARD_MIN_MS = 15_000, BOARD_REFRESH_MS = 3600_000, BOARD_OFF_MS = 3600_000;
/** A board that carries a capacity row is sent at least this often, so a teammate can tell a silent device (over 30 minutes) from a quiet one. */
export const CAP_REFRESH_MS = 10 * 60_000;
/** A hold whose main is missing from pi-intercom's list this long is gone (a /reload or a reconnect is shorter). */
export const HOLD_GONE_MS = 2 * 60_000, HOLD_CAPS_WAIT_MS = 90_000;
/** This device passes a delegate's approval on whole; one that does not list it cuts the words at `NOTICE_WORDS` (docs/specs/2026-12-24-claims.md). */
export const WHOLE_CAP = "approval.whole";
/** What this build takes (docs/specs/2026-10-26-sb-backend.md, Replies for a main). A `caps` older than 2 hours counts as none. */
export const REPORT_CAP = 'report.v1';
export const HOLDER_NOTE_CAP = 'tower.note-holder';
export const CAPS_FEATURES = [REPORT_CAP, "tower.awaitsReply", "tower-reply", "unit-stop", "unit-status.mains", "unit-status.kind", "operate/1", "tower.wait", "notice.ref", "tower.standing", "tower.approval", "board.capacity", "tower.note", "board.holds", "board.ticket", "pool.v1", "tower.carded", "unit-status.active", "cap.adjust", "job.v1", "serves:evidence", "tower.held", "pool.list", OWNER_CAP, OWNER_LIST_CAP, WHOLE_CAP, HOLDER_NOTE_CAP, WORK_CAP] as const;
export const CAPS_STALE_MS = 2 * 3600_000;
/** A live frame is worth nothing late: its post gives up after this, so a stalled relay does not hold the serial chain of sends (spec §11.1, task 5). */
export const LIVE_POST_MS = 5000;
/** A live envelope is delivered now: the holder takes none whose `ts` is older than this. */
export const LIVE_FRESH_MS = 60_000;
/** The word in this holder's first `caps` after it started (not a feature): see `capsSent`. */
export const HELLO = "hello";
/** The features a `caps` lists: `hello` first, so a decoder that keeps only the first 16 (before 0.99.0) still sees it and every feature it knows; the rest by what this holder runs. */
export const capsList = (o: { hello: boolean; unitStop: boolean; operate: boolean; waits: boolean; pool?: boolean; capAdjust?: boolean; jobs?: boolean; evidence?: boolean; owner?: boolean }): string[] =>
	(o.hello ? [HELLO] : []).concat((CAPS_FEATURES as readonly string[]).filter((f) => (f !== "unit-stop" || o.unitStop) && (f !== "operate/1" || o.operate) && ((f !== REPORT_CAP && f !== "tower.wait" && f !== "tower.standing" && f !== "tower.approval" && f !== "tower.note" && f !== "tower.carded" && f !== "tower.held" && f !== WHOLE_CAP && f !== HOLDER_NOTE_CAP) || o.waits) && ((f !== POOL_CAP && f !== 'pool.list') || o.pool === true) && (f !== ADJUST_CAP || o.capAdjust === true) && ((f !== OWNER_CAP && f !== OWNER_LIST_CAP) || o.owner === true) && (f !== JOB_CAP || o.jobs === true) && (f !== SERVES_EVIDENCE || (o.jobs === true && o.evidence === true))));
export const CAPS_REFRESH_MS = 3600_000, CAPS_MIN_MS = 15_000, CAPS_OFF_MS = 3600_000, REPLY_OFF_MS = 3600_000, FALLBACK_LOG_MS = 3600_000;

/** The default wait for the relay in `send`; the tower waits for the holder's answer longer than this plus the lock wait (runtime.ts `ASK_MS`), or it would give up on a message that was sent. */
export const POST_WAIT_MS = 10_000;
export const PRESENCE_ONLINE_MS = 90_000;
/** The most devices of one team `list` answers with: the answer has to fit the channel's request size. */
export const MAX_LISTED_DEVICES = 100;
export const INBOX_MAX_AGE_MS = 7 * 24 * 3600_000;
/** Why the relay refused an envelope for good. */
export const refusal = (error: Error) => (error instanceof PayloadTooLargeError ? "the relay refuses a message this large" : error instanceof RelayError ? `the relay refused it: ${restrictLabel(error.code)}` : error.message);
export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** What the holder keeps in memory for one team it runs. */
export interface TeamRun {
	team: string;
	teamId: Buffer;
	client: RelayPort;
	outbox: Outbox;
	stream: ReturnType<RelayPort["stream"]> | undefined;
	presences: Map<string, { at: number; presence: Presence }>;
	/** The last board of each ally device, in memory only: the relay gives it back on the next stream. */
	boards: Map<string, { at: number; ts: number; board: Board }>;
	/** What this holder last sent as a board to the team: the hash (without `ts`), when, the `ts` used, the epoch it was built for, and until when a relay that refused the kind is left alone. */
	boardSent: { hash: string | undefined; looked: number; at: number; ts: number; epoch: number; offUntil: number; wasEmpty: boolean };
	lastEphemeral: Map<string, number>;
	/** The last `caps` of each peer, in memory only: the relay gives it back on the next stream. */
	caps: Map<string, { at: number; features: string[] }>;
	/** The last `unit-status` of each unattended peer, in memory only, and the `ts` of the last one this device sent (an ephemeral kind's `ts` has to rise). */
	units: Map<string, { at: number; units: UnitStatus[]; mains?: MainStatus[]; reports?:import('./reports.ts').Reports }>;
	unitTs: number;
	/** `operate`: the `ts` of the last live envelope sent (it has to rise), what is in flight (sends are serial per team), and until when a relay that refused the kind is not tried. */
	liveTs: number;
	liveChain: Promise<unknown>;
	liveOffUntil: number;
	/**
	 * What this holder last sent as `caps` to the team: when, the `ts` used, and until when a relay that refused the kind is left alone. `due`: a peer that has just started (it said `hello`) or came back after a gap has not heard ours, so one
	 * goes at the next tick the minimum spacing allows. `hello`: the first `caps` after this holder started carries the word `hello` until one is posted.
	 */
	capsSent: { at: number; ts: number; offUntil: number; due: boolean; hello: boolean };
	/** Until when a relay that refused `tower-reply` is not sent one (a plain `tower` goes instead). */
	replyOffUntil: number;
	presenceTimer: ReturnType<typeof setInterval> | undefined;
	/** Set when the team can no longer be used (removed, forked, file lost); nothing more is taken from it. */
	dead: string | undefined;
	settled: Map<string, "posted" | "halted" | Error>;
	haltTimer: ReturnType<typeof setTimeout> | undefined;
	/** Sends that stopped waiting (they answered "queued") and messages restored from disk, by id, with how to name them: a later refusal is told to the boss, and no outcome is kept for them. */
	gone: Map<string, string>;
	waiters: Map<string, () => void>;
	/** Since when the relay stream has been failing (undefined while it is open): a notice after 2 minutes. */
	downSince: number | undefined;
	/** Since when the relay stream has been up, kept through a reconnect within 3 minutes (holdboard.ts `streamState`, `linkUpOf`): the capacity watch judges no teammate's silence over a time nothing could reach this device (B3). */
	upSince?: number;
	/** Teammates seen on another roster head than ours, and since when: a notice after 2 minutes (spec, Presence). */
	headDiff: Map<string, number>;
}

/** State and operations shared by the holder's parts. A read of a changing value is live. */
export interface HolderCore {
	readonly o: HolderOptions;
	readonly now: () => number;
	readonly bornAt: number;
	readonly admin: TeamAdmin;
	readonly stopped: ReadonlyMap<string, string>;
	readonly told: Set<string>;
	runs(): ReadonlyMap<string, TeamRun>;
	device(): { keys: DeviceKeys; label: string } | undefined;
	running(): boolean;
	waiting(): ReadonlyMap<string, Waiting>;
	loadTeam(team: string): { tf: TeamFile; state: RosterState };
	tellOnce(key: string, text: string, level?: "info" | "warning" | "error"): void;
	thread(device: string, row: ThreadRow): void;
	operateListed(): boolean;
	onLateReply(id: string, reply: () => void): void;
	resolveTeammate(device: string): { ok: true; id: string; short: string; label: string; team: string } | { ok: false; error: string };
}

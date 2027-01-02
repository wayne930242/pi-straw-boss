import type { restRaisers } from "../waitlapse.ts";
import type { Background } from "../activity/facts.ts";
import type { NetEvent, Tick } from "../activity.ts";
import type { Pending } from "../ask.ts";
import type { AskView } from "../asktypes.ts";
import type { AwayView, BoardViewRow, CapView } from "../boardview.ts";
import type { Mark } from "../coordination/domain/marks.ts";
import type { Shelf } from "../documents.ts";
import type { Duty } from "../duty.ts";
import type { LinesView } from "../lineview.ts";
import type { LinkSummary } from "../link/holdertypes.ts";
import type { Monitor } from "../monitors.ts";
import type { PoolRow } from "../pool/view.ts";
import type { Rest } from "../rest.ts";
import type { Loan } from "./loan.ts";
import type { MachinesCount } from "./machines.ts";
import type { NeedCount } from "./need.ts";
import type { RulesCount } from "./rules.ts";
import type { ShipNet } from "./ship.ts";
import type { TodoSum } from "../todo.ts";
import type { NetLoad, Yards } from "../train/yardview.ts";
import type { TrainId } from "../trainrole.ts";
import type { TrustAsk } from "../trust/types.ts";

// The whole straw net as one JSON-able snapshot for the browser view: every workspace as a base with its tower, tabs, agents,
// and subagents (linked to their launcher the way the tower dashboard links them), and sub workspaces as outposts.

/** `since`, `ticks`, `todo`, and the net's `events`: what it did lately (activity.ts). */
type Lately = { background?: Background; since?: number; ticks?: Tick[]; todo?: TodoSum };
/** `key` names the unit in routes and the API; `control` says a live pi pane backs it. `outside` units are pi panes the net does not hold (D1). */
/** A message typed while the agent works, waiting in pi's queue: `steer` reaches it at its next turn, `followUp` when the run ends. */
/** `start`: an event of a tower the sb server has not started yet; it waits for the run to start and is queued behind no turn (a pi's own queue says `steer` or `followUp`). */
export interface Queued { text: string; as: "steer" | "followUp" | "start"; /** Why a tower's message waits with no start under way (as `followUp`): the service is off, a start was refused a moment ago, the run slots are full, the tower's pi is not live, or the standing seat is not proven. */ why?: "off" | "refused" | "full" | "offline" | "unproven" }
/** What pi says of a session's compaction: `at`, the tokens from which it compacts by itself (none: it does not, or that is not known), and whether one runs now. */
export interface Compact { at?: number; running?: true }
/** `ended`: a subagent whose run is over (Row.ended); the page clears its finished alert. */
export interface Unit extends Shelf, Lately { steeredAt?: string; queued?: Queued[]; monitors?: Monitor[]; compact?: Compact; /** Why it rests (rest.ts); none while it works without a question for the boss, or when that is not known. */ rest?: Rest; id: string; key: string; /** The agent this session is part of, by the id of its first session, how many of its sessions came before, and the one right before: a rotation or a handover goes on as the same agent (server/agents.ts). All absent: the session is the first of an agent of its own, `key`. */ agent?: string; step?: number; from?: string; control: boolean; name: string; /** A subagent's full name when its row shows another (Row.alias): a todo's owner and `/boss send` name it so. */ alias?: string; role: "main" | "member" | "train" | "subagent" | "outside"; /** A main's kind, from its pane's `sb_duty` token (docs/specs/2026-11-09-agent-kinds.md §2); a launched subagent's, from the agent role its launch script names (D16). */ duty?: Duty; /** A standing main that holds its project's lead seat (src/lead.ts). */ lead?: true; command?: true; /** A train's project and code (its pane's `sb_train` token). */ train?: TrainId; mark: Mark; note?: string; subs: Unit[]; pending?: Pending; ended?: boolean; /** When that run ended (Row.endedAt). */ endedAt?: number; /** How many open questions to the boss this unit asks (docs/specs/2026-11-28-boss-asks.md); the server counts them into the page's reading. */ asks?: number }
export interface Tab { id: string; label: string; units: Unit[] }
export interface Outpost extends Lately { id: string; label: string; mark: Mark }
/** A run's proposal the boss has not answered; `cites` is the boss message it comes from. */ export interface MemoryProposal { id: string; op: "add" | "retire"; kind: "standing" | "decision"; text: string; target?: string; cites?: string }
/**
 * A wait for the boss as the page sees it (docs/specs/2026-11-07-wait-cards.md): `card` and `press` as stored, with the raiser's session id replaced by its unit `key` when the net has the unit (buildNet); `cut`: the card went over the snapshot's budget (waitbudget.ts) and is only its `text`,
 * which the page reads whole with the memory route's `read`.
 */
export interface BossWait { /** The agent of this net that raised it, where the card names no `key`: a subagent, which is told by the session it reported (restnet.ts), or any raiser of a card that was cut. ADE alone reads it, so that the other modes and the Asks link and count by `key` as they did. */ raiser?: string; todoPending?: true; id: string; text: string; at: string; answered?: string; /** A wait the boss declined or the tower resolved, kept until the sweep drops it (24 h): `outcome` is what became of it and `ended` when. It is no longer open: no alert, no count. */ state?: "resolved"; outcome?: string; ended?: string; /** The boss answered it somewhere else, as the session that raised it wrote down (src/server/waitsettle.ts). */ settled?: { name: string; quote: string; where: string; at: string }; card?: WaitCardView; press?: WaitPressView; /** Recorded or open while auto mode is on: silent until the boss is back (auto-mode spec §6). */ parked?: true; /** The return panel listed it when auto mode ended: no alert again (auto-mode spec §8). */ listed?: true; /** A parked card auto mode's end gave back and closed (auto-return spec, AR-D3, AR-D4): to its raiser, to its tower, or closed with nobody to take it. */ returned?: "raiser" | "tower" | "gone"; cut?: true }
export interface WaitCardView {
	type: "action" | "choice" | "secret"; lang: "zh-TW" | "en"; happened: string; do: string; url?: string; command?: string; after?: string; options?: { label: string; then: string }[]; secret?: { name: string };
	from?: { /** On the server; the net swaps it for `key`. */ id?: string; name: string; role: string; workspace?: string; tab?: string; gone?: true; key?: string; /** `key` is not the raiser's: it left the net, and its agent goes on in this session. */ heir?: true };
}
export interface WaitPressView { act: "done" | "choose" | "secret" | "decline" | "restate"; option?: number; reason?: string; at: string; main?: { status: "delivered" | "queued" | "gone" | "failed" | "asked"; at: string }; secretAsked?: string }
export interface MemorySummary { [restRaisers]?: { id: string; wait: string; lapsed: boolean; answered?: true }[]; rev: number; standing: number; decisions: number; waits: number; /** The open waits for the boss, with their text; `answered`: when the boss answered it (their message named it) and the tower has not resolved it yet. */ bossWaits: BossWait[]; /** What runs proposed and the boss has neither confirmed nor rejected. */ proposals: MemoryProposal[]; /** The memory file cannot be read: nothing in it can be changed until it is fixed. */ problem?: string }
/** A workspace tower as the page sees it. The queue becomes `queued` rows; file paths and event readers stay in the server's registry. */
export interface TowerService {
	/** The tower's memory in counts (src/server/towermemory.ts): the standing instructions, decisions, and waits the panel opens. */
	memory?: MemorySummary;
	state: "standing" | "waking" | "running" | "closing" | "held";
	paneRetry?: true;
	queued: number;
	run?: { id: string; kind: "local" | "ally"; startedAt: string };
	/** The live local run is a boss conversation (the hand copy of runs.ts `ConversationStatus`; times are epoch milliseconds). */
	conversation?: { since: string; resumed: boolean; why?: string; turns: number; idle: boolean; idleAt?: number; idleMs: number; capAt: number; closing?: true };
	/** The live local run is an event run the boss spoke into (runs.ts `ServiceStatus.bossIn`). */
	bossIn?: { id: string; since: string };
	/** The last local runs, oldest first (runs.ts `LocalRunRow`); `key` is the read-only unit that shows an event run's comms, added while its session file is known. */
	localRuns?: { id: string; kind: "conversation" | "event"; resumed?: boolean; why?: string; startedAt: string; endedAt?: string; outcome?: string; note?: string; key?: string }[];
	/** `key`: the read-only unit that shows the run's comms (the net adds it while the run's session file is known; the file itself never reaches the page). */
	allyRuns: { id: string; device: string; label: string; startedAt: string; key?: string }[];
	lastRun?: { endedAt: string; outcome: string }; crashes?: number; // `crashes`: runs that crashed or timed out in the loop window, when any did
	notices: { id: string; level: "info" | "warning" | "error"; kind: string; text: string; at: number; detail?: string; retryAt?: number; /** A backoff's (runinfra.ts): why, and how many in a row. */ cause?: string; n?: number }[];
	parked: { id: string; kind: string; from?: string; first: string }[];
	/** Runs are headless (`towerRuns.headless`): no run has a pane. `viewer`: a viewer pane runs, which the Terminal tab mirrors; without one the comms are where runs show. */
	headless?: true; viewer?: true;
}
/** A dialog a headless run waits on (src/server/runkids.ts): pi's own select, confirm, or input, or an approval the server raised (`approval`). This computer's page shows it; a paired device never gets it. */
export interface RunDialog {
	key: string; workspace: string; method: string; title: string; message?: string; options?: string[]; approval?: true;
	/** When it came (epoch ms): Zen takes the one that waited longest first (docs/specs/2026-11-24-zen-f.md §2.2). */ at?: number;
	/** Whose run: this computer's tower (`local`), the head's (`head`), or a teammate's on this computer (`ally`). */ run?: "local" | "head" | "ally";
	/** The tower's base label, or for an ally run the teammate's device. */ label?: string;
	/** The wait card a run's `boss_wait_ask` shows with it: Zen draws that card and not this one (ZF-3). */ wait?: { workspace: string; id: string };
}
/**
 * A base that is an unattended box's, shown through an operate session (docs/specs/2026-11-07-link-operate.md §6.4; src/server/operatehost.ts makes it): the controller's own net reading adds it, the box never sends it. `device` and `short` are the
 * box's id and short id and `label` its roster label; `team` names the team (or teams) the sessions came on; `scope` says whether the box's own units are in; `can` lists the page actions the box lets through, so the ⋯ menus hide the rest. `state`:
 * `live`, `unreachable` (no frame for 45 s: greyed, `seen` is the last frame's time in epoch ms) or `ended` (the box refused or closed the session: an otherwise empty base with `why`, a word of a known set).
 */
export interface RemoteBox {
	device: string; short: string; label: string; team: string; scope: "team" | "box"; can: string[]; state: "live" | "unreachable" | "ended"; why?: string; seen?: number;
	/** A base two sessions of the box show (one per team) whose sessions differ: the units whose own session's state, scope or reach differs from the base's, by unit key (a unit's actions go to the session that shows it). */
	units?: Record<string, { state: "live" | "unreachable"; scope: "team" | "box"; can: string[] }>;
}
export interface Base { id: string; label: string; mark: Mark; /** Only on a base of an unattended box (RemoteBox). */ box?: RemoteBox; tower: ({ name: string; mark: Mark; key: string; control: boolean; service?: TowerService; pending?: Pending; queued?: Queued[]; monitors?: Monitor[]; subs: Unit[]; asks?: number } & Shelf & Lately) | null; tabs: Tab[]; outposts: Outpost[]; outside: Unit[] }
/**
 * `trust`: the folders whose agents wait for a trust decision (trust/serve.ts). `link`: Straw Link's teammates' bases, the notices it raises, and the confirms waiting for the boss; absent
 * when Straw Link is not set up or says nothing. `yards`: the trains of this computer, per project, from the trainboard files (docs/specs/2026-11-07-train-workers.md §11.1, server/trainyard.ts); `load`: the 1-minute load average and the core count
 * for the header chip, given only with `yards`, and not on Windows. Both are absent with the merge train off and stay on this computer: the board message, a remote turn and the operate slice never carry them.
 * `board`: the work board of THIS computer as the boss's own page shows it (boardview.ts, docs/specs/2026-11-09-board-view.md); allies' boards are not in it, and like `yards` it never reaches the link, a remote turn, or the operate slice.
 */
/** A pane of a project that runs no agent (plainpanes.ts, docs/specs/2026-12-24-ade.md §4): `id` is the server's own and opens its live view and takes its keys (`panes/<id>/mirror`, `/keys`: answerpane.ts). `idle`: nothing runs in it, so a page may offer to close it (plainclose.ts); one without it says nothing of what runs, or that anybody looked. His own page and his paired devices get it; an operate session, the link and a remote turn never do. */
export interface PlainPane { id: string; ws: string; name: string; dir?: string; idle?: true }
/** Auto mode as the boss own page shows it (docs/specs/2026-11-09-auto-mode.md, section 7): present only while it is on or the head request waits for the boss confirm (`pending`: the id the confirm names, what the boss said, when it lapses). Like `board` it never reaches the link, a remote turn, or the operate slice. */
export interface AutoSnap { on: boolean; since?: string; pending?: { id: string; said: string; expires: number } }
export interface Net { bases: Base[]; /** His computer while an agent uses it, until he has seen that it is free again (loan.ts). */ loan?: Loan; /** The plain terminals of the bases, when there are any. */ plain?: PlainPane[]; /** The head tower (nethead.ts); present when the server runs the tower service. */ head?: HeadUnit; trust?: TrustAsk[]; events?: NetEvent[]; link?: LinkSummary; linkStatus?: import("../link/guistatus.ts").GuiLinkStatus; yards?: Yards; load?: NetLoad; board?: BoardViewRow[]; /** The mains sb put away and the tabs that closed by themselves (away.ts), behind one folded line of the board; like `board`, this computer's own page only. */ away?: AwayView; /** The device capacity row with the board (boardview.ts `capView`). */ capacity?: CapView; /** Open and claimed pool items. Paired browsers receive the same rows without `ticket` or `waitsOn` (server/guireadings.ts). */ pool?: PoolRow[]; auto?: AutoSnap; /** The resource lines of this computer and its heavy slots (lineview.ts), from the primary server; like `board` they never reach the link, a remote turn, or the operate slice. */ lines?: LinesView; /** This server can switch auto mode (the primary slot's, attended): the page shows the chip only then. */ autoable?: true; /** The open questions to the boss on this computer (docs/specs/2026-11-28-boss-asks.md); like `board`, never sent to the link, a remote turn or the operate slice. */ asks?: AskView[]; /** His rules and preferences, counted (contracts/rules.ts); like `board`, never sent to the link, a remote turn or the operate slice. Absent: this server knows none. */ rules?: RulesCount; /** The need cards that wait for him, counted (contracts/need.ts); his page and his paired devices get it, and like `board` it is never sent to the link, a remote turn or the operate slice. Absent at 0. */ need?: NeedCount; /** The ship list (contracts/ship.ts): his page and his paired devices get all of it, and like `board` it is never sent to the link, a remote turn or the operate slice. A repository is here or in `yards`, never in both (`ShipNet`); both are sent while any project is on trains. */ ship?: ShipNet; /** The unattended machines, counted (contracts/machines.ts); like `rules`, this computer's own page only. */ machines?: MachinesCount }

/**
 * One of the head's asks as the page shows it (headasks.ts, docs/specs/2026-11-06-head-page-minimal.md): `group` the id of the first ask of its broadcast, `since` when it was opened, `at` its last forward or answer, `first` the
 * first line of the message, `state` `answered` when it has an answer to the head (never otherwise), else `handled` when the tower sent something in the turn the message started, else `received` when a run took the message,
 * else `waiting` while it is open, else `silent`; `answers` counts them and `last` is the first line of the newest. `sent` is the whole message (docs/specs/2026-11-07-head-log-cards.md), `boss` the boss's own words of the instruction it
 * relays (on the first row of a broadcast only), `supersedes` the group (else the id) of the earlier ask it corrects.
 */
export interface HeadAskRow { id: string; group: string; workspace: string; label: string; since: number; at: number; first: string; state: "waiting" | "answered" | "handled" | "received" | "silent" | "parked"; answers: number; last?: string; sent?: string; boss?: string; supersedes?: string; missed?: true; /** Waiting, and no try is known to have delivered it though one may have (headasks.ts `unconfirmedOf`). */ unconfirmed?: true }
/** `state` is `absent` until the head exists. `mark` is the tower unit's rule, so an idle conversation is `idle`, never `waiting`. `said` drives the crown's dot; `line` is the first line (≤ 160) of the head's newest assistant text, the head band's line when no ask is live (docs/specs/2026-11-07-head-band.md). */
export interface CommandReceipt { name: string; at: number; received: boolean }
export interface HeadUnit { commandReceipts?: CommandReceipt[]; command?: string | null; key: string; name: string; mark: Mark; state: "absent" | TowerService["state"]; service?: TowerService; queued?: Queued[]; asks: HeadAskRow[]; said?: number; line?: string }

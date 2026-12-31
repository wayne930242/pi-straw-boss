// The ship list 「上線清單」 (docs/specs/2027-01-01-ship-registry.md, "States" and "What he sees"): the states, their words for the page and the terminal, and what the server says about one repository.
// Every text that an agent, a commit or a command wrote (titles, reasons, log lines, names) is data: it is cut by the server and set as text.
// All times are epoch milliseconds. A field that no event gives is missing, never guessed.

/** One entry's state, worked out from the events. `gone` is only shown for a withdrawn one; a replaced one is not in the view. */
export type EntryState = "ready" | "joining" | "merged" | "shipping" | "live" | "back" | "gone";
/** `repair`: a joiner has a conflict or a red gate. `push`: the base is being moved and read back. */
export type LaneStep = "join" | "gate" | "read" | "repair" | "push";
/** `busy`: it moves by itself. `line`: it waits in the queue. `need`: it waits for the boss. `stopped`: nothing moves until somebody or a time lets it go on. The `quiet` ones ended, and ask nothing of the boss. */
export type ShipTone = "busy" | "line" | "need" | "stopped" | "done" | "quiet-done" | "quiet-back" | "quiet-failed" | "unknown" | "idle";
export type Words = readonly [zh: string, en: string];

export const ENTRY_WORDS: Record<EntryState, { words: Words; tone: ShipTone }> = {
	ready: { words: ["等合併", "Waiting"], tone: "line" },
	joining: { words: ["合併中", "Joining"], tone: "busy" },
	merged: { words: ["已合併", "Merged"], tone: "quiet-done" },
	shipping: { words: ["部署中", "Deploying"], tone: "busy" },
	live: { words: ["已上線", "Live"], tone: "done" },
	back: { words: ["退回", "Came back"], tone: "quiet-back" },
	gone: { words: ["已撤回", "Withdrawn"], tone: "quiet-back" },
};
/** The words beside or in the place of a state. */
export const SHIP_WORDS = {
	list: { words: ["上線清單", "Ship list"], tone: "idle" },
	stopped: { words: ["停住了", "Stopped"], tone: "stopped" },
	held: { words: ["暫停", "Held"], tone: "stopped" },
	asks: { words: ["等你", "Waits for you"], tone: "need" },
	failed: { words: ["部署失敗", "Deploy failed"], tone: "quiet-failed" },
	notNow: { words: ["現在不行", "Not now"], tone: "line" },
	unchecked: { words: ["重測中", "Being tested again"], tone: "busy" },
	unread: { words: ["未回讀", "Not read back"], tone: "unknown" },
	noTests: { words: ["沒有測試", "No tests"], tone: "unknown" },
	greenAfterRerun: { words: ["重跑後才過", "Green on the second run"], tone: "unknown" },
	guarding: { words: ["先檢查", "First check"], tone: "busy" },
	targetsLater: { words: ["還不會部署到目標", "Does not deploy to targets yet"], tone: "idle" },
} as const satisfies Record<string, { words: Words; tone: ShipTone }>;
export const STEP_WORDS: Record<LaneStep, Words> = {
	join: ["合在一起", "Join them"], gate: ["跑測試", "Tests"], read: ["審查", "Review"], repair: ["找原因", "Find the cause"], push: ["合併", "Merge"],
};

/**
 * Why something came back, failed, stopped or is held. `is` has its words in `WHY_WORDS`.
 * `text`: one plain line by the reader, the joiner, the deployer or the boss. `raw`: where none of them was asked, the line of the log that names the failure, else its last line.
 */
export interface Why { is: WhyCode; text?: string; raw?: string }
export type WhyCode =
	// an entry came back
	| "guard" | "conflict" | "red" | "read" | "behind" | "settings"
	// the lane stopped
	| "base-red" | "refused" | "moved" | "merge-failed" | "another-tree" | "dirty"
	// a target is held, or its deploy failed
	| "first" | "changed" | "asked-before" | "twice" | "deploy" | "readback" | "undo" | "alone" | "by-hand" | "last-good"
	// either
	| "lost" | "hold" | "unknown-event" | "no-agent";
export const WHY_WORDS: Record<WhyCode, Words> = {
	guard: ["先檢查沒過", "The first check failed"],
	conflict: ["跟別的改動衝突", "It conflicts with another change"],
	red: ["測試沒過", "The tests failed"],
	read: ["審查找到要先修的問題", "The review found something to repair first"],
	behind: ["要先跟上主線", "It has to catch up with the base first"],
	settings: ["改壞了上線設定", "It breaks the ship settings"],
	"base-red": ["主線原本的測試就沒過", "The base's own tests fail"],
	refused: ["主線不收 sb 的推送", "The base refuses the push"],
	moved: ["有人一直直接改主線", "Somebody keeps pushing to the base"],
	"merge-failed": ["合併指令沒有成功", "The merge command failed"],
	"another-tree": ["合併後的內容跟測過的不同", "What was merged is not what was tested"],
	dirty: ["主線的資料夾有還沒存進版本的改動", "The base's checkout has uncommitted changes"],
	first: ["第一次部署", "First deploy"],
	changed: ["指令改了", "Its command changed"],
	"asked-before": ["不再詢問", "It no longer asks"],
	twice: ["連續兩版沒有成功", "Two versions in a row failed"],
	deploy: ["部署指令沒有成功", "The deploy command failed"],
	readback: ["換上後讀不到新版本", "The new version does not answer"],
	undo: ["換回前一版也沒有成功", "Going back failed too"],
	alone: ["這一版不能換回去", "This version cannot be undone"],
	"by-hand": ["有人直接換了那裡的版本", "Somebody changed the version there by hand"],
	"last-good": ["不知道該換回哪一版", "No version is known to go back to"],
	lost: ["中斷了兩次", "It broke off twice"],
	hold: ["有人按了暫停", "Somebody paused it"],
	"unknown-event": ["紀錄裡有這版 sb 看不懂的內容", "The record holds something this sb does not know"],
	"no-agent": ["沒有代理能處理", "No agent could take it"],
};

/** A conversation a press can open: a live or saved session, with the name it had. `is`: what it does here. */
export interface ShipAgent { session: string; name: string; is?: "owner" | "reader" | "joiner" | "deployer" | "lead" | "tower"; /** It is closed; there is nothing to open. */ closed?: true }
/** Why, since when, who was told (missing: nobody could be), and what comes next: `until` a time, `repair` an urgent entry or a repair may still try, `press` somebody has to let it go on. */
export interface ShipStop { why: Why; since: number; told?: ShipAgent; next: { is: "until"; at: number } | { is: "repair" } | { is: "press" }; /** The boss paused it himself. */ his?: true; run?: string }
export interface ShipStepView { is: LaneStep | "deploy"; state: "todo" | "doing" | "done" | "failed" | "skipped"; at?: number; end?: number; target?: string }
/** The end of a command's log, asked for by `run`: `GET api/ship/<repo>/run/<run>`. Kept 14 days; `gone` afterwards. */
export interface ShipLog { run: string; command?: string; lines: string[]; gone?: true }

export interface ShipEntryView {
	id: string;
	/** The number shown: `#12`. */
	place: number;
	title: string;
	state: EntryState;
	/** Since when it is in this state. */
	since: number;
	owner?: ShipAgent;
	/** The boss has seen that it is live, so the word at the owner's row goes. */
	seen?: true;
	/** What it waits for: `#3`, `api #4`, `web@1.4.0`. */
	waits?: string[];
	/** Nothing undoes it: it ships in a version of its own. */
	alone?: true;
	undo?: string; note?: string;
	/** The reason in one line. */
	urgent?: string;
	/** A guard step runs on it. */
	guarding?: true;
	/** On `back`, or beside the state when the deployer named it. */
	why?: Why; run?: string;
	version?: string;
	/** The version it went live inside, when that is a later one than its own. */
	inside?: string;
}
export interface ShipVersionView {
	/** `v41`, or its tag once one contains it. */
	id: string; name: string;
	at: number;
	entries: string[];
	/** The first targets it is live on, with the time; one that a later version covers counts too. */
	live: { target: string; at: number }[];
	/** Targets with `ask` that do not have it yet. */
	customersWithout?: number;
	/** It never deployed by itself: this later version carries it. */
	inside?: string;
	alone?: true; unchecked?: true; noTests?: true; greenAfterRerun?: true;
	failed?: { target: string; at: number; why: Why; run?: string; /** What runs there again. */ undoneTo?: string }[];
}
export interface ShipLaneView {
	state: "idle" | "joining" | "stopped";
	join?: { version: string; since: number; round: number; entries: string[]; steps: ShipStepView[]; agents: ShipAgent[] };
	stop?: ShipStop;
}
export interface ShipTargetView {
	/** Its key in ship.json, and the name shown (the key without one). */
	target: string; name: string;
	/** `first`: takes what is merged. `after`: takes what is live on another target. `ask`: a customer's, only with his yes. */
	kind: "first" | "after" | "ask";
	after?: string;
	/** What answers there now. `foreign`: a commit that stands for no version. */
	now?: { version?: string; commit: string; at: number; foreign?: true };
	unread?: true;
	next?: string;
	running?: { version: string; since: number; undo?: true; run: string };
	/** The command answered "not now", with its last line. */
	notNow?: { line: string; since: number; again: number };
	hold?: ShipStop;
	/** It waits for his one yes to this very command. The row opens `card`, which shows the whole command above the button 可以上線; a target that no longer asks has a card of its own. */
	yes?: { why: Why; command: string; card: string };
	/** The next plan for a target with `ask`. */
	planAt?: number;
}
export type PlanState = "asking" | "running" | "done" | "half" | "no";
export interface ShipPlanStep {
	repo: string; target: string; from?: string; to: string;
	/** Titles of the entries it brings. `lasting`: the line of each that nothing undoes. */
	titles: string[]; lasting: string[];
	/** Shown where it is new or changed. */
	command?: string;
	state: "todo" | "doing" | "done" | "failed" | "notnow" | "skipped";
	at?: number; end?: number; again?: number; why?: Why; /** What runs there after an undo. */ undoneTo?: string; run?: string;
}
/** The customer plan of this home; a newer version writes a new plan, so a press is always to the one he saw. */
export interface ShipPlanView { id: string; at: number; state: PlanState; steps: ShipPlanStep[]; /** The next day it asks. */ next?: number; /** The card, where a tower holds one. */ card?: string }

/** One repository. */
export interface ShipView {
	/** The registry's folder name, and the name shown. */
	id: string; repo: string;
	project?: string; base: string;
	/** `asked`: the first call told what will happen, and nothing is registered yet. */
	on: "on" | "off" | "asked"; onAt: number;
	/** What was found, for a repository without entries. */
	found: { gate: string[]; targets: string[] };
	lane: ShipLaneView;
	/** Those in progress, and those that ended in the last day; places order them. */
	entries: ShipEntryView[];
	targets: ShipTargetView[];
	/** Targets are set, and this sb does not deploy to them yet. */
	targetsLater?: true;
	/** The last ten, the newest first; `older` counts the others. */
	versions: ShipVersionView[]; older: number;
	/** When the server read this. */
	readAt: number;
}

/** What a row or a chip says: at most two, the one furthest along first, a stop in the place of the first. */
export type ShipCount = { is: "stopped" } | { is: EntryState; count: number };
export function shipCounts(view: Pick<ShipView, "lane" | "entries">): ShipCount[] {
	const counts = (["shipping", "joining", "ready"] as const).flatMap(is => {
		const count = view.entries.filter(e => e.state === is).length;
		return count ? [{ is, count }] : [];
	});
	return [...(view.lane.state === "stopped" ? [{ is: "stopped" as const }] : []), ...counts].slice(0, 2);
}

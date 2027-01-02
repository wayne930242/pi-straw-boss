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
	untested: { words: ["沒有測過：ship 關著", "Not tested: ship is off"], tone: "unknown" },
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
 * `on`: of `by-hand`, the version that the commit in `raw` is on top of; `unnamed` has the sentence for it.
 */
export interface Why { is: WhyCode; text?: string; raw?: string; /** The command ran twice, red both times. */ twice?: true; /** On a stop for the base: the entries that tried to repair it since, with what each still met. `entry`: its id, as a newer head keeps its place. */ tried?: { place: number; entry?: string; line?: string }[]; on?: string }
/** What a `deploy` runs to name the release commit it made. */
const CUT_LINE = 'echo "ship-cut: $(git rev-parse HEAD)"';
/** Why a commit on top of a version does not count as that version, and what would make it count. */
export const unnamed = (w: Why): Words | undefined => (w.on === undefined ? undefined : [`${w.raw} 做在 ${w.on} 上面，但 sb 不認得它是 ${w.on} 的發行 commit。CI 做的請看說明；deploy 做的，請讓 deploy 一做好就執行：${CUT_LINE}`, `${w.raw} is on top of ${w.on}, and sb does not know it as its release commit. If CI made it, see the guide; if deploy did, let it run this right after: ${CUT_LINE}`]);
export type WhyCode =
	// an entry came back
	| "guard" | "conflict" | "red" | "read" | "behind" | "settings"
	// the lane stopped
	| "base-red" | "refused" | "moved" | "merge-failed" | "another-tree" | "dirty"
	// a target is held, or its deploy failed
	| "first" | "changed" | "reordered" | "asked-before" | "twice" | "deploy" | "readback" | "undo" | "alone" | "by-hand" | "lacks" | "last-good"
	// either
	| "lost" | "hold" | "unknown-event" | "no-agent" | "not-now" | "offline";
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
	reordered: ["部署的先後改了", "What it waits for changed"],
	"asked-before": ["不再詢問", "It no longer asks"],
	twice: ["連續兩版沒有成功", "Two versions in a row failed"],
	deploy: ["部署指令沒有成功", "The deploy command failed"],
	readback: ["換上後讀不到新版本", "The new version does not answer"],
	undo: ["換回前一版也沒有成功", "Going back failed too"],
	alone: ["這一版不能換回去", "This version cannot be undone"],
	"by-hand": ["有人直接換了那裡的版本", "Somebody changed the version there by hand"],
	lacks: ["新的版本都沒有那裡正在跑的內容", "No newer version holds what runs there"],
	"last-good": ["不知道該換回哪一版", "No version is known to go back to"],
	lost: ["中斷了兩次", "It broke off twice"],
	hold: ["有人按了暫停", "Somebody paused it"],
	"unknown-event": ["紀錄裡有這版 sb 看不懂的內容", "The record holds something this sb does not know"],
	"no-agent": ["沒有 agent 能處理", "No agent could take it"],
	"not-now": ["指令一直說現在不行", "Its command keeps saying not now"],
	offline: ["git 一直沒有回應", "Git keeps failing"],
};

/** A conversation a press can open: a live or saved session, with the name it had. `is`: what it does here. */
export interface ShipAgent { session: string; name: string; is?: "owner" | "reader" | "joiner" | "deployer" | "lead" | "tower"; /** It is closed; there is nothing to open. */ closed?: true }
/** Why, since when, who was told (missing: nobody could be), and what comes next: `until` a time, `repair` an urgent entry or a repair may still try, `press` somebody has to let it go on. */
export interface ShipStop { why: Why; since: number; told?: ShipAgent; next: { is: "until"; at: number } | { is: "repair" } | { is: "press" }; /** The boss paused it himself. */ his?: true; run?: string }
export interface ShipStepView { is: LaneStep | "deploy"; state: "todo" | "doing" | "done" | "failed" | "skipped"; at?: number; end?: number; target?: string }
/** The end of a command's log, asked for by `run`: `GET api/ship/<repo>/run/<run>`. At most 200 lines and 64 KB, as plain text. Kept 14 days; `gone` afterwards. */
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
	/** What it waits for: `#3`, `api #4`, `web@1.4.0`, with a word behind it where that one will not come. */
	waits?: string[];
	/** So many lines were changed after its review, and nobody reviewed them by themselves. */
	repaired?: number;
	/** Nothing undoes it: it ships in a version of its own. */
	alone?: true;
	undo?: string; note?: string;
	/** The reason in one line. */
	urgent?: string;
	/** A guard step runs on it. */
	guarding?: true;
	/** On `back`, or beside the state when the deployer named it. */
	why?: Why; run?: string;
	/** On `back`: how many others were in that join, and the version they were merged as, once they are. */
	left?: { others: number; version?: string };
	/** The version it was merged in; never on `back`. */
	version?: string;
	/** The version it went live inside, when that is a later one than its own. */
	inside?: string;
}
export interface ShipVersionView {
	/** `v41`, or its tag once one contains it. */
	id: string; name: string;
	at: number;
	/** With their titles: `ShipView.entries` no longer holds those that ended over a day ago. */
	entries: { id: string; place: number; title: string }[];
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
/** When a target takes a version, by the target it waits for. He says yes to this too: without it a version that nobody tried elsewhere would go there. */
export const orderWords = (after?: string): Words => (after === undefined ? ["一合併就部署", "as soon as it is merged"] : [`在 ${after} 上線以後才部署`, `once it is live on ${after}`]);
/**
 * `id` names what he is asked; it changes with the targets, their commands and what they wait for. `before`: the command he allowed last, where it was another. `after`: the target it waits for.
 * `was`: he allowed another order last, with the target it waited for then, if any. `card`: the card, where a tower holds one.
 */
export interface ShipYes { id: string; why: Why; command: string; before?: string; after?: string; was?: { after?: string }; since: number; card?: string }
/** `target` in every type here is the key of ship.json; the page looks the name up in `ShipView.targets`, and shows the key of one that is no longer there. */
export interface ShipTargetView {
	/** Its key in ship.json, and the name shown (the key without one). */
	target: string; name: string;
	/** `first`: takes what is merged. `after`: takes what is live on another target. `ask`: a customer's, only with his yes. */
	kind: "first" | "after" | "ask";
	after?: string;
	/** What answers there now. `foreign`: a commit that stands for no version. `failed`: it is this version, whose deploy failed there, so it is not live; `version` is missing then. */
	now?: { version?: string; commit: string; at: number; foreign?: true; failed?: string };
	/** It answers, and names no commit that git knows: what it said. `now` is missing then. */
	said?: string;
	unread?: true;
	/** The version it takes next. */
	next?: string;
	/** `next` is not live on `after` yet, so the target waits for that one. */
	waits?: true;
	running?: { version: string; since: number; undo?: true; run: string };
	/** This version failed and was not undone, or not yet: also while paused, held or waiting for a turn, until a read names a commit. `now` is missing then. */
	undoFrom?: string;
	/** The command answered "not now", with its last line. */
	notNow?: { line: string; since: number; again: number };
	hold?: ShipStop;
	/** It looks into the last failure there; no deploy starts before it has answered. */
	agent?: ShipAgent;
	/** It waits for his one yes to this very command. The row opens it: the whole commands of all targets with the same `yes.id`, then the button 可以上線. A target that no longer asks has an id of its own. */
	yes?: ShipYes;
	/** The next plan for a target with `ask`. */
	planAt?: number;
}
export type PlanState = "asking" | "running" | "done" | "half" | "no";
export interface ShipPlanStep {
	repo: string; target: string; from?: string; to: string;
	/** The `ShipPlanBrings.id` with what it brings. */
	brings: string;
	/** Shown where it is new or changed: with `before` it changed. */
	command?: { now: string; before?: string };
	state: "todo" | "doing" | "done" | "failed" | "notnow" | "skipped";
	at?: number; end?: number; why?: Why;
	/** On `notnow`: the command's last line, when it is asked again, and when the step moves to the next plan. No failure. */
	notNow?: { line: string; again: number; until: number };
	/** What runs there after an undo. */
	undoneTo?: string; run?: string;
}
/** What one repository brings between two versions, once for all customers that make this step. `lasting`: the line of each entry that nothing undoes. `fresh`: it was not in the plan that this one replaced. */
export interface ShipPlanBrings { id: string; repo: string; from?: string; to: string; entries: { id: string; title: string; lasting?: string; fresh?: true }[] }
/** The customer plan of this home; a newer version writes a new plan, so a press is always to the one he saw. `instead`: the plan it took the place of. */
export interface ShipPlanView { id: string; at: number; state: PlanState; steps: ShipPlanStep[]; brings: ShipPlanBrings[]; instead?: string; /** The next day it asks. */ next?: number; /** The card, where a tower holds one. */ card?: string }

/** `Net.ship`: the repositories, and beside them the one plan of the home. Missing where no repository ever used ship. A repository is here while it is on, and while a join or a stop of it is still open; else it is among the yards if an app of its own goes by the merge train, and here if none does. It is in one of the two always, and never in both; only until apps.json first reads after a start of the server can it be in both. The boss's own page and his paired devices get all of it; an operate session, a teammate, the link and a remote turn never do. */
export interface ShipNet { repos: ShipView[]; plan?: ShipPlanView }

/**
 * His presses. `POST api/ship/<repo>/hold|go|allow` (`repo`: `ShipView.id`), `POST api/ship/plan` and `POST api/ship/answer`.
 * `press`: an id the page makes for each press; the same one again answers as the first time and does nothing more, so a press sent twice after a lost reply counts once.
 * Each names what he saw. When that is no longer so the answer is 409 with the present `ShipNet`, and nothing was done.
 */
export interface ShipPresses {
	/** `on`: `lane` or a target's key. */
	hold: { press: string; on: string; until?: number };
	/** `since`: `ShipStop.since` of the stop he saw. */
	go: { press: string; on: string; since: number };
	/** `id`: `ShipYes.id`. */
	allow: { press: string; id: string };
	/** Write the plan now. */
	plan: { press: string };
	/** `id`: `ShipPlanView.id`. */
	answer: { press: string; id: string; yes: boolean };
}
/** A press that counts: 200, with what was done in one sentence. The `text` and `reason` of a press are in sb's language. */
export interface ShipPressed { text: string }
/**
 * Every other answer: nothing was done. `changed` (409): what he named is no longer so, and `ship` is the present net. `refused` (422): it cannot be done, `reason` says why in one sentence. `unavailable` (503): it did not work just now,
 * and the same `press` may try again. `unattended` (409): nobody is at this computer. `not_found` (404): no such repository. `bad_request` (400): the press itself does not read.
 */
export interface ShipRefused { error: "changed" | "refused" | "unavailable" | "unattended" | "not_found" | "bad_request"; reason: string; ship?: ShipNet }

/** One repository. */
export interface ShipView {
	/** The registry's folder name, and the name shown. */
	id: string; repo: string;
	/** The project's group on the board, as `Base` names it; for a submodule its umbrella's. */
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
	/** When the server first read it as it is here, by its own clock. A view that says the same keeps it, so time alone makes no new snapshot: how long ago something was is by the clock of who shows it. */
	readAt: number;
}

/** What an `unchecked` version says: with ship off and no join open nobody tests it again. */
export const uncheckedWords = (v: Pick<ShipView, "on" | "lane">) => SHIP_WORDS[v.on === "off" && !v.lane.join ? "untested" : "unchecked"];

/** What a row or a chip says: at most two, the one furthest along first, a stop in the place of the first. `merged` counts only where a first target is still to come; without one it is an end. */
export type ShipCount = { is: "stopped" } | { is: EntryState; count: number };
export function shipCounts(view: Pick<ShipView, "lane" | "entries" | "targets">): ShipCount[] {
	const goesOn = view.targets.some(t => t.kind === "first");
	const counts = (["shipping", "merged", "joining", "ready"] as const).flatMap(is => {
		const count = is === "merged" && !goesOn ? 0 : view.entries.filter(e => e.state === is).length;
		return count ? [{ is, count }] : [];
	});
	return [...(view.lane.state === "stopped" ? [{ is: "stopped" as const }] : []), ...counts].slice(0, 2);
}

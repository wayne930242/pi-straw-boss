// The reload pass's one gate (docs/specs/2026-12-09-command-center.md §5, Guards): whether a session is a target at all, and for a target what the pass does at this look. Pure: the pass
// (reloadpass.ts) gathers the facts and acts on the answer, and a change to who may be reloaded changes a rule here and its table test (tests/reloadgate.test.ts), never a branch in the pass.
// The in-process path (the session's own sb reloads itself) is preferred; typing `/reload` with the Herdr CLI is for a session whose sb has no in-process reload or did not answer twice.
// A mark that is not idle may be wrong (Herdr can keep "working" after a turn ended) or say only that something runs beside a session at rest ("commanding"). `askable` says when the session's own sb is asked then; it checks
// in process, at that moment, for a turn, a compaction, a queued message, a dialog, a draft and a subagent, and only its yes reloads it. Such a session is never typed into.
// Typing goes into any idle pane whose editor its own sb read as empty (boss Q7, 「打字也可以，不限舊版」), and into a focused one only after 2 minutes idle; never into an editor with text.

/** At most 3 reloads at the same time, 1 at red. */
export const SLOTS = 3, SLOTS_RED = 1;
/** A focused pane is typed into only after Herdr has shown it idle this long. */
export const TYPE_IDLE_MS = 2 * 60_000;
/** In-process requests that got no answer before the pass types instead. */
export const REQUEST_TRIES = 2;
/** A session whose mark says working this long is asked itself, and after it said busy or nothing not again before the same time. */
export const ASK_BUSY_MS = 3 * 60_000;

export type WaitReason = "starter" | "busy" | "subagents" | "monitor" | "loop" | "unknown" | "train" | "slots" | "red" | "editor" | "focused" | "package";
export type ReloadVerdict = { do: "request" } | { do: "type" } | { do: "wait"; why: WaitReason } | { do: "skip"; why: WaitReason };

export interface ReloadFacts {
	/** The net's mark (Herdr's agent status, or what pi-intercom says of the session): only idle and done count as idle. */
	status: string;
	/** How long this pass has seen the pane idle. */
	idleMs: number;
	/** How long this pass has seen the mark say working, without a break. */
	workingMs: number;
	/** How long ago the session, asked while its mark was not idle, said busy or gave no answer; undefined when it did neither. */
	askedMs: number | undefined;
	/** It has a place in a queue (queued.ts), or a wake that fired and is not taken yet: at rest, but not idle. */
	awaits: boolean;
	/** The pane is in the active tab of the focused workspace. */
	focused: boolean;
	/** The session's bridge: `reload` answers an in-process reload, `older` is a bridge of an sb without it, `none` no bridge is bound (nothing of it can be read from outside). */
	bridge: "reload" | "older" | "none";
	/** Its running subagents (sb's host, the net's subs). */
	subagents: number;
	/** Its running monitors as its bridge relays them; undefined when they cannot be read. */
	monitors: number | undefined;
	/** An active loop of pi-loop-monitor's, read from its file (`~/.pi/loops`), so the typing path holds for one too. */
	loops: boolean;
	/** `--include-armed`: a running monitor or loop does not hold it (a reload stops them). */
	armed: boolean;
	/** What its own sb reads in the editor, asked only before typing. */
	editor: "empty" | "text" | "unknown";
	/** A train session, or an integrator. */
	train: boolean;
	/** A train step runs on this computer (C4 not built: any live train holds trains and integrators). */
	trainsRun: boolean;
	/** A maintenance hold lives (C4's seam): trains do not hold their sessions inside one. */
	hold: boolean;
	red: boolean;
	/** Reloads requested or typed and not yet seen done. */
	inFlight: number;
	/** This is the session that started the pass, and others are not finished. */
	starterLast: boolean;
	/** In-process requests that got no answer. */
	unanswered: number;
	pastDeadline: boolean;
}

/** Whether a mark says at rest with nothing beside it. */
export const idle = (status: string) => status === "idle" || status === "done";
/** Whether a session whose mark is not idle is asked all the same: only one that can answer for itself, waits in no queue, and did not just say busy or nothing. A pane that waits on a dialog is not asked: its bridge may not know the dialog. */
function askable(f: ReloadFacts): boolean {
	if (f.bridge !== "reload" || f.unanswered >= REQUEST_TRIES || f.awaits || (f.askedMs !== undefined && f.askedMs < ASK_BUSY_MS)) return false;
	// Commanding: at rest by its own word, and what runs beside it has its own guards below (subagents, monitor, loop).
	return f.status === "commanding" || (f.status === "working" && f.workingMs >= ASK_BUSY_MS);
}

/** Whether a unit of the net may be reloaded at all: mains of every kind, chatters and trains on this computer. A subagent finishes and ends; a tower or head run is a fresh pi that loads the new code by itself. */
export function targetGate(t: { role: string; remote: boolean; duty?: string; acceptance?: boolean }, named = false): { in: true } | { in: false; why: string } {
	if (t.remote) return { in: false, why: "a teammate's device" };
	if (!named && t.role === "train") return { in: false, why: "train" };
	if (!named && t.role === "main" && t.duty === "integrator") return { in: false, why: "integrator" };
	if (!named && t.role === "main" && t.acceptance) return { in: false, why: "acceptance" };
	if (t.role === "main" || t.role === "member" || t.role === "train") return { in: true };
	if (t.role === "subagent") return { in: false, why: "a subagent finishes and ends" };
	if (t.role === "tower" || t.role === "head" || t.role === "run" || t.role === "ally") return { in: false, why: "a tower run loads the new code by itself" };
	return { in: false, why: "not a session of the net" };
}

/** What the pass does with one target at this look. A wait past the deadline is a skip with the reason it waited for. */
export function reloadGate(f: ReloadFacts): ReloadVerdict {
	const held = holdOf(f);
	// The starter waits for the others past the deadline too: by then each of them is skipped or seen through, so its wait ends.
	if (held) return f.pastDeadline && held !== "starter" ? { do: "skip", why: held } : { do: "wait", why: held };
	return f.bridge === "reload" && f.unanswered < REQUEST_TRIES ? { do: "request" } : { do: "type" };
}

function holdOf(f: ReloadFacts): WaitReason | undefined {
	if (f.starterLast) return "starter";
	if (!idle(f.status) && !askable(f)) return "busy";
	if (f.subagents > 0) return "subagents";
	if (f.bridge === "none" || f.monitors === undefined) return "unknown"; // its bridge may come back (a server restart drops them all until each session relays again)
	if (f.monitors > 0 && !f.armed) return "monitor";
	if (f.loops && !f.armed) return "loop";
	if (f.train && f.trainsRun && !f.hold) return "train";
	if (f.inFlight >= (f.red ? SLOTS_RED : SLOTS)) return f.red ? "red" : "slots";
	if (f.bridge === "reload" && f.unanswered < REQUEST_TRIES) return undefined;
	if (f.editor !== "empty") return "editor";
	if (f.focused && f.idleMs < TYPE_IDLE_MS) return "focused";
	return undefined;
}

export const STARTER_REFUSED = "To start a reload pass, ask the standing main on this computer; do not change your kind (boss_duty) for this.";
/**
 * Who may start a pass, until C1 holds it to the command main the server opened (boss 2026-12-09, 「只有我和常駐值勤 main（建議）」): the boss (his typed `/boss reload`, or a shell with no intercom id)
 * and a main of this computer whose kind is `standing`, as the look found it. Every other main, a chatter, a tower, and a session the look does not know are refused.
 */
export function starterGate(starter: { kind: string; session?: string }, seen: readonly { session: string; role: string; duty?: string; remote: boolean }[]): string | undefined {
	if (starter.kind === "boss") return undefined;
	if (starter.kind !== "command") return STARTER_REFUSED;
	const me = seen.find((s) => s.session === starter.session);
	return me && !me.remote && me.role === "main" && me.duty === "standing" ? undefined : STARTER_REFUSED;
}

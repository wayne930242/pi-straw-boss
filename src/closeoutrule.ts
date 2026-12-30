import { standIn } from "./boardtext.ts";
import { STALE_MS } from "./dead.ts";
import { plain } from "./safetext.ts";
import { rescueMessage, resumeCall, type StragglerState } from "./straggler.ts";

// A main closed for good (docs/specs/2026-12-01-straggler-rescue.md §5, the boss: 「一併關閉，通知塔台」): a main closed on purpose with no successor stops the open subagent runs of its lineage with it,
// and its tower decides between reopening it and opening a main that adopts its work. The callers gather the facts (closeout.ts, server/deadwatch.ts, revive.ts, opener.ts); this module alone
// decides who is closed for good, which stop each run gets, the tower's notice, and the admissions of a reopen and an adopt. It reads no file.

/** How long a close-out is offered, and how long a record cut off at `closing` waits before the tower hears of it. */
export const CLOSEOUT_MS = STALE_MS, CUT_OFF_MS = 2 * 60_000;
/** The straggler states that are open runs: a close-out stops or lists them (a `reported` run is not open: its `.exit` stays on disk). */
export const OPEN: readonly StragglerState[] = ["tracked", "parked", "running", "restored", "idle-own", "foreign", "confirming", "straggler", "looping"];

export interface CloseFacts { role?: "main" | "member" | "train" | "tower"; /** The role record's `handedOver`, and the saved `successor`. */ handedOver: boolean; successor: boolean; openRuns: number }
/** A main closed on purpose with no successor and at least one open run: the close-out runs. */
export const closedForGood = (f: CloseFacts) => f.role === "main" && !f.handedOver && !f.successor && f.openRuns > 0;

export type Stop = "cancel" | "close-pane" | "none";
/** The stop a run gets: Maestro's own cancel for a tracked run, a pane close for a pane proven to be the run's own, and nothing for a foreign pane (「只回報，不關它」) or a pi already gone. */
export function stopFor(state: StragglerState, ownPane: boolean): Stop {
	if (state === "tracked") return "cancel";
	if ((state === "running" && ownPane) || state === "idle-own" || state === "restored") return "close-pane";
	return "none";
}

export interface CloseoutRun { id: string; name: string; agent?: string; item?: string; subject?: string; session: string; cwd?: string; worktree?: string; branch?: string; autoExit?: false; state: StragglerState; pane?: string; outcome?: string }
export interface CloseoutMain { session: string; file: string; name: string; kind?: string; workspace: string; /** The workspace's label: a gone workspace's work goes to the next one of that label (live-3). */ workspaceLabel?: string; tab?: string; cwd?: string; openedBy?: string }
export interface Taken { how: "reopen" | "adopt"; by: string; at: number; failedOpen?: { pane: string; at: number } }
export interface CloseoutRecord { v: 1; at: number; step: "closing" | "closed"; main: CloseoutMain; role: unknown; lineage: string[]; runs: CloseoutRun[]; /** Its open todos that carry a ticket, at the close (the owner lookup). */ tickets?: { id: string; todo: number; status: string }[]; told?: number; /** Told to the head tower only (its workspace gone, no tower of its label yet): a tower of its label is still told (recheck-2). */ toldHead?: number; taken?: Taken; expired?: number }

const iso = (ms: number) => new Date(ms).toISOString().replace(/:\d\d\.\d+Z$/, "Z");
const one = (s: string) => plain(s).replace(/\n/g, " ");

/** The outcome of a run's stop, in the words of the tower's notice. */
export const outcomeText = (stop: Stop, ok: boolean | string, pane?: string) =>
	typeof ok === "string" ? `its stop failed: ${ok}` : stop === "cancel" ? "cancelled" : stop === "close-pane" ? "pane closed" : pane ? `left running in pane ${pane}, which someone started by hand; it is offered once that pi ends` : "already stopped";

/** The tower's notice of a close-out record (`main_closed`): facts written by code, the names framed as one line each. `routed`: the closed main's workspace is gone, and the notice went to another tower (live-3). */
export function closedText(r: CloseoutRecord, routed?: "label" | "head"): string {
	const m = r.main, cut = r.step === "closing";
	const lines = [`main_closed: main «${one(m.name)}» (session ${m.session.slice(0, 8)}${m.kind ? `, kind ${m.kind}` : ""}) was closed at ${iso(r.at)} with no successor, and its unfinished subagent runs were closed with it. Their worktrees, checkouts and commits stay.`];
	if (routed === "label") lines.push(`Its workspace ${r.main.workspace} is gone; this workspace has its label «${one(r.main.workspaceLabel ?? "")}», so you may reopen or adopt it here.`);
	if (routed === "head") lines.push(`Its workspace ${r.main.workspace} is gone, and no tower serves a workspace labelled «${one(r.main.workspaceLabel ?? "")}». To continue its work, open a workspace with that label in ${r.main.cwd ?? "its folder"}; its tower is told once it serves it, and may reopen or adopt it there.`);
	if (cut) lines.push("Its close-out was cut off before it finished: the stops below are not confirmed; a run may still be running.");
	for (const x of r.runs) {
		const todo = x.item ? `todo ${x.item}${x.subject ? ` «${one(x.subject)}»` : ""}` : "no todo";
		const tree = x.worktree ? `, worktree ${x.worktree}${x.branch ? ` (branch ${x.branch})` : ""}` : "";
		lines.push(`- ${one(x.name)}: role ${x.agent ?? "unknown"}, ${todo}, session ${x.session}${tree}; ${x.outcome ?? (x.state === "foreign" && x.pane ? outcomeText("none", true, x.pane) : "not confirmed")}.`);
		// The exact call, its fixed message included, for whoever rescues it (a copied call with no message leaves the worker idle with no prompt).
		if (x.state !== "foreign") lines.push(`  rescue: subagent_resume ${resumeCall(x, rescueMessage("its main was closed and it was closed with it"))}`);
	}
	lines.push("Decide one, or neither:");
	lines.push(`- Reopen that main: boss_revive_main ${JSON.stringify({ action: "revive", session: m.session, reason: "<why>" })}. It comes back in a new tab as the same session and is offered these runs to rescue.`);
	lines.push(`- Open a main that adopts its work: boss_open_main ${JSON.stringify({ adopt: m.session, sender: m.session, request: "<this notice, verbatim>" })}. It copies that main's todos, then rescues the runs with the same calls.`);
	lines.push("- Neither: the work stays where it is, and nothing is offered after 24 h.");
	return lines.join("\n");
}

/** Whether the server's sweep tells the tower of `r` now: closed (or cut off at closing for 2 minutes), not told, not taken, not expired, under 24 h. */
export function due(r: CloseoutRecord, now: number): "tell" | "expire" | "wait" | "done" {
	if (r.told !== undefined || r.taken || r.expired !== undefined) return "done";
	if (now - r.at > CLOSEOUT_MS) return "expire";
	if (r.step === "closing" && now - r.at < CUT_OFF_MS) return "wait";
	return "tell";
}

export interface Admission { now: number; workspace: string; /** The asking workspace's label, and whether the closed main's own workspace is gone from Herdr: then a workspace of the same label takes its work (live-3). */ label?: string; homeGone?: boolean; /** A pane runs the closed main's file, or the broker lists it. */ live: boolean; sender?: string }
/** Why a reopen of the closed main is refused, or undefined when it is admitted. */
export function reopenRefusal(r: CloseoutRecord | undefined, a: Admission): string | undefined {
	if (!r) return "it has no close-out record: it was not closed with unfinished subagent runs";
	if (r.taken) return `its work was taken already (${r.taken.how} by ${r.taken.by.slice(0, 8)} at ${iso(r.taken.at)})`;
	if (a.now - r.at > CLOSEOUT_MS) return "its close-out is over 24 h old";
	if (r.main.workspace !== a.workspace && !(a.homeGone && r.main.workspaceLabel !== undefined && r.main.workspaceLabel === a.label)) return "it was closed in another workspace";
	if (a.live) return "its session runs in a pane now";
	return undefined;
}
/** Why an adopt of the closed main is refused, or undefined: the reopen's checks, and the sender must be the closed main. */
export function adoptRefusal(r: CloseoutRecord | undefined, a: Admission): string | undefined {
	return reopenRefusal(r, a) ?? (a.sender !== r!.main.session ? "the sender is not the closed main: adopt with sender set to its session id, as its tower notice gives it" : undefined);
}

/** The main's own name for a notice: the first of its names that is no pi-intercom `subagent-chat-<id>` (its session name, its own name, its tab's label), else its id's first 8. */
export const mainName = (names: (string | undefined)[], session: string) => names.find((n) => n && !standIn(n))?.trim() ?? session.slice(0, 8);

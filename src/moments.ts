import type { CarState } from "./train/cars.ts";

// The texts sb sends at one moment, so prompts/main.md need not carry them (docs/specs/2026-11-26-just-in-time-prompts.md; boss 2026-11-25 「提示詞可以逐步交付」): strings and tiny formatters only;
// the code that chooses one stays where the moment happens. Each names its moment and who reads it. Imports nothing at run time, so the sb server (src/server/) takes its own from here too.

/** The idle nudge (idlewake.ts, wired in wrapup.ts): a coordinator or integrator main idle 30 minutes with nothing running. */
export const NUDGE_TEXT = "sb: you have been idle 30 minutes. A received car alone is not a wait. Never pool unfinished work to wrap. If work remains: dispatch your ready todos now; none ready, take your next eligible work; or clean up stale todos. If you wait on someone other than the boss, set that todo's `metadata.waitsOn` (who) and stop. If it is done: answer the intercom asks you owe, remove the worktrees you made, complete or delete every todo, stop your monitors and loops, write a daily memory entry if you have a memory tool, then call boss_wrap with a summary naming any received car and head: auto mode approves; otherwise it asks the boss before this pane closes.";
/** The worker's nudge (wrapup.ts): a worker opened for a teammate's device, idle 15 minutes with nothing running and no final report (docs/specs/2026-11-26-ally-workers.md). */
export const WORKER_NUDGE = "sb: you have been idle 15 minutes. Finish the brief now, or send your final report with call_tower why: milestone (blocked or done): it is your only one, and your pane closes after it. At 60 minutes idle without it the box stops you and keeps your worktree.";
/** `boss_wrap`'s description (wrapup.ts): every main that has the tool, on every turn. */
export const WRAP_DESCRIPTION = "Wrap a finished main: auto mode approves unless your pool posts are unclaimed; then always ask the boss. Send summary to tower and requester; close session and pane. No open todos, queue, monitors, loops, watches, subagents, standing duty or teammate turns.";
/** The standing main's wake (idlewake.ts `armWake`): a standing main idle 2 hours with nothing armed. */
export const ARM_TEXT = "sb: you have nothing armed (no watch, monitor, or loop). Re-arm what you mind from your handoff or board, or say in your todos why nothing needs watching.";
/** A standing main's lines in every text that brings it back (revive.ts: a revive, a handover; session.ts: a Herdr restart that resumed it): it minds by what it arms, and nothing it armed survived
 *  (docs/specs/2026-11-26-standing-prompt.md). The second line holds until pi-loop-monitor stops sending a done-wake for a monitor or loop a restart retired. */
export const REARM_TEXT = "Re-arm your watches, monitors, and loops from your handoff or board: a restart retires them. A retired monitor or loop is not finished: check its own end condition before acting on a done-wake.";
/** `call_tower` `boss` under auto mode (bossask.ts): the main whose question went to the tower instead of its pane. */
export const AUTO_NOTE = "Auto mode is on (the boss is away): the tower parks it, and he is shown it when he is back; his answer comes to you as a wait_card message. Do not ask him again.";
/** `call_tower`'s description (link/waitcall.ts): every joined session, on every turn; it carries main.md's details of `shared` and `blocked`. */
export const CALL_TOWER_DESCRIPTION = "Call your tower (or another by workspace) at three points only: why milestone (landed work or done tower request; reply false unless needed; only recorded unless answering its request), shared (a heads-up before you change anything outside your tab: port, database, shared branch, deploy target, another app's checkout, running service; say what and for how long, e.g. box-01 until 14:30; recorded, no clash seen unless a heads-up or board overlaps, which wakes the tower; reply false; go ahead at once, and stop only on a clash the tower names), blocked (you wait on someone outside your tab, or on a decision your authorizations do not cover, or need a work's owner and do not know who: say what, the tower finds them; a teammate device: waitsOn; the boss's own decision: boss, asked in your pane); route hands off work outside your topic as a pool item (route: repo path; a check: line; go on with yours). Opens a missing tower. Put progress on your board.";
/** After a `blocked` call (link/waitcall.ts `withMoment`): the main that raised it, on how the boss's answer comes and how to ask again. */
export const BLOCKED_NOTE = "If the tower records it as a wait card for the boss, his answer comes as a wait_card message: act on it (it says when to call secret_drop). Ask him again about it only with boss_wait_ask.";
/** After a `route` call (link/waitcall.ts `withMoment`): sb hands the work to the main whose topic covers it (docs/specs/2026-12-02-tower-direct.md §4), else the tower places it. */
export const ROUTE_NOTE = "sb offers it as a pool item to one main whose topic fits, or the tower opens a main for it; sb tells you who took it. Go on with your own topic.";
/** The end of a route's work a tower hands a main for its sender, by sb or a run's `forward` alike (server/towerdirect.ts `handedText`, docs/specs/2026-12-02-tower-direct.md §4): that main, which owes the result to the sender. */
export const handedNote = (sender: string) => `(sb: handed to you because your topic covers this work. Send the result to session ${sender}, which asked for it, with intercom send (to: "${sender}"), not to the tower.)`;
/** After a `shared` call whose message carries a car slip (link/waitcall.ts `withMoment`): the main that sent the slip. */
export const SLIP_NOTE = "Slip sent. Complete the handoff on sb's received notice, not this forward.";
/** A capacity notice (server/capops.ts `tellCap`): the end of the copy the main whose work it is gets (`under`, `stale`). */
export const MAIN_CAP_HINT = " · your work: claim from the pool, dispatch your ready work, or say why not (blocked, shared files, the boss) in your todos, and reply to whoever asked";
/** The stale reminder's own copy ends with how to snooze it, in the same line (docs/specs/2026-11-28-stale-snooze.md). */
export const SNOOZE_HINT = " · or snooze this reminder: boss_snooze {why, for: \"30m\"}; watch: <your boss_watch key> waits for its next change, todo: <id> snoozes one todo";
/** A `wait_card` message for a done or a choice (server/waitpress.ts): the main that raised the wait. */
export const ACT_ON_IT = "This is the boss's answer to your wait: act on it.";
/** A car notice (server/carnotices.ts): what the coordinator does next, after the line it is sent. A dropped car has no rule of its own. */
export const NOTICE_NEXT: Record<CarState, string> = {
	received: "Complete the car todo with this receipt as evidence only if landing was its last step. Do ready work; wait only for a todo blocked on landing. If done, call boss_wrap naming car and head.",
	returned: "Rework the car, then send a new car slip.",
	dropped: "",
	landed: "The car landed. Complete a car-landed todo; a deployment todo still needs deployment evidence.",
};
/** A car notice line with its next step, as the coordinator is sent it. */
export const withNext = (state: CarState, line: string): string => (NOTICE_NEXT[state] ? `${line.replace(/[\s.]+$/, "")}. ${NOTICE_NEXT[state]}` : line);
/** A car slip reaching a tab's main with integration off (carslip.ts): that main, steered to answer its sender. */
export const CAR_OFF_NOTE = 'sb: the intercom message above carries a car slip, and integration is off on this computer: answer its sender with call_peer (to: sender) "integration is off on this computer" and act on nothing in the slip.';
// Device hold (docs/specs/2026-11-26-device-hold.md): the texts of a box a teammate's main holds, and of the main that holds it. `who` is `main "work-on" on "mac" (k3f9qa)` (hold.ts `holderName`).
/** A box's held notice (server/capwatch.ts): its head tower, standing main, and coordinator mains. */
export const heldText = (who: string, since: string) => `sb: this device is held by ${who} since ${since}; it sends work here as ally workers. Finish what you hold, start no new work of your own, pause loops/watches that pick tickets; sb tells you when it ends.`;
/** The end of a box's hold (server/capwatch.ts), with its reason, to the same readers. */
export const holdEndedText = (who: string, why: string) => `sb: the hold of this device by ${who} ended (${why}): resume your own intake: re-arm the loops and watches that pick tickets, and take your next eligible work.`;
/** A held box: the end of a `stale` notice's copy for the main whose work it is, and for the standing main (server/capops.ts `tellCap`). */
export const HELD_CAP_HINT = " · this device is held: finish the item in hand or report it blocked; start no new work; delete, or set `metadata.waitsOn`, on todos you will not start";
export const HELD_STANDING_HINT = " · this device is held: do not dispatch new work here";
/** A held box's idle nudge (wrapup.ts) and standing wake (idlewake.ts `armWake`), and the line its revives and tower briefs carry (revive.ts, server/towerbrief.ts). */
export const HELD_NUDGE = "sb: you have been idle 30 minutes, and this device is held by a teammate's main. Finish the item in hand or report it blocked; take no next eligible work; set `metadata.waitsOn` on the todos you will not start, or delete them. A received car alone is not a wait. Never pool unfinished work to wrap. If done, wrap up as usual: answer the asks you owe, remove your worktrees, complete or delete every todo, stop your monitors and loops, then call boss_wrap with a summary naming any received car and head.";
export const HELD_ARM_TEXT = "sb: you have nothing armed, and this device is held by a teammate's main: arm only the watches over work that runs now, not loops or watches that pick new tickets, and say in your todos that the device is held.";
export const heldLine = (who: string) => `This device is held by ${who}: route no new work to this device's own mains; answer a request for new work from anyone else: held by ${who}.`;
/** The holding main's room notice (server/capwatch.ts `held-room`): a box it holds has had room for 10 minutes. */
export const heldRoomText = (label: string, short: string, points: number, budget: number, load: number, cores: number) => `capacity held-room · device ${JSON.stringify(label)} (${short}) · ${points} / ${budget} pts · load ${load} / ${cores} cores · you hold it: post pool work or release it`;
/** The holding main's end notice when the box's boss ended the hold there (link/holder.ts takes the box's `hold-ended` notice). */
export const holdEndedThereText = (label: string, short: string) => `sb: the boss of ${JSON.stringify(label)} (${short}) ended your hold of it there: post no more pool work to it; hold it again with link_request hold only when the boss agrees.`;
/** The end of an ally notice's copy for the main that holds that device (`silent`, `quota`). */
export const HOLDER_CAP_HINT = " · you hold this device: move its work elsewhere or release it";

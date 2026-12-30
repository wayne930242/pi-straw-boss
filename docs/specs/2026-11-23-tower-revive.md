# The tower revives a dead main, and a main opens its own successor (2026-11-23)

Status: implemented on `feat/tower-revive` (base `main` 63384d92, 0.81.7), for 0.82.0. The plan it follows was `/tmp/revive-orphans-plan.md` (not kept in the repository); this record replaces it. How it behaves for a user: [how-it-works, Reviving a dead main](../how-it-works.md#reviving-a-dead-main), [A revived main picks up its subagents](../how-it-works.md#a-revived-main-picks-up-its-subagents), and [A main's own handover](../how-it-works.md#a-mains-own-handover).

## Boss words (binding)

> 「請派工 sb 0.81.3 那邊，讓他有能力救活死掉的 main agent，也讓 main agent 有能力 pick 孤兒 sub agent」, then 「是要讓塔台救」.

> 「他的 agent type 也得一併回覆…也要回覆他在 sb 的 role」

> 「main agent 現在的交接都要叫我 /new，明明就有 herdr cli 可以用」

## Decisions (boss, 2026-11-23)

| # | Question | Decision |
|---|---|---|
| D1 | Who acts on a detected death | **A**: the code detects a death, and a tower run decides with `boss_revive_main`. One exception since 2026-12-28 (card Q4060): a main that a finished monitor waits for is reopened by the code (§12). |
| D2, D7 | Orphan pickup, finished results | **O1**: the revived main inherits its own orphans. sb delivers done and ping results itself, encoded. Only cut runs are resumed. |
| D3 | The old tab | **B**: open a new tab. Close the old tab only when the tower opened it and its sole pane is the dead pane at a bare shell (`process-info` proof). |
| D4 | Mains a teammate's device opened | Refused in v1. |
| D5 | Members | Refused in v1. |
| D6 | Trains | Not refused: trains are revived in this release (P4). |
| Scope | | P0 to P4 plus docs. P5 (a tower hands orphans to another main, `/boss revive`) is out. |
| Identity | | A revive restores the whole sb identity, not only the pi session: role, kind, name, board, todos, train record, and the waits and routes it held. A role that cannot be restored is refused, with the reason. |
| Handover | | A main that rotates its session opens its successor itself through sb's opener: a new tab in the same workspace, pi started with the handoff path as its first prompt, under the old main's kind and name. No `/new`, no boss action. |

## 1. P0: what each ending leaves

Probed on 2026-11-23 with five scratch pis in workspace `w337` of the default Herdr (tabs t2 to t6), each running an extension that logs `session_start`, `session_shutdown` with its reason, and the process signals it sees (`/tmp/sbprobe/log.jsonl`):

| Ending | `session_shutdown` | Signal seen | What it looks like |
|---|---|---|---|
| `herdr pane close` | none | none | a crash |
| `herdr tab close` | none | none | a crash |
| `kill -9` | none | none | a crash |
| `kill -TERM` | `reason: "quit"` | SIGTERM, just before | a quit, told apart by the signal |
| `/quit` typed | `reason: "quit"` | none | a quit |

So a pane or tab closed in Herdr does not look like a quit: Herdr kills the pane's processes and pi runs no shutdown. The probe closed them with the CLI, which is the server call the UI's close makes; the UI's close button was not pressed separately. A crash, a kill, and a Herdr close are therefore one state (`dead`), and the run decides (D1), since a pane the boss closed by hand looks the same. A signal is told from a typed quit by a listener added after pi's own (`src/signalseen.ts`): the mark says `signal`.

**The ended mark.** `src/roles.ts` writes `ended: {at, reason}` into the session's own role record at a shutdown that is no close on purpose and no `/reload`: `quit`, `new`, `resume`, `fork`, or `signal`. A close on purpose forgets the record as before. `roles.held` ignores the mark, so a Herdr restore brings the session back whatever it says; a later start clears it.

## 2. Dead or ended: one table

`src/dead.ts` decides each role record from one table, as `typegate.ts` does for typing, from the record, its session file, Herdr's panes, the broker's sessions, and Herdr's recovery window:

| State | Evidence |
|---|---|
| `closed` | no record: a close on purpose forgot it |
| `invalid` | the record's file fails the checks of §5 |
| `live` | a pane runs the file, the broker lists its id, or the file moved in the last 60 s; it wins over every mark |
| `handed` | the record's `handedOver` mark: the main opened its successor with `boss_handover` (§8); never raised or revived, whatever ended it after |
| `quit` | the record carries `ended` |
| `stale` | the file has not moved for 24 h |
| `restoring` | Herdr's recovery window is open, or the death was seen in fewer than 2 looks 60 s apart |
| `dead` | none of the above |

Since 0.206.0 the server hears Herdr's `pane_closed` and `tab_closed`, which it sends only for a close somebody asked for. A coordinator closed that way, or ended with `/quit`, whose open todos all wait is `parked` instead of `dead` or `quit` ([closed by hand](2026-12-26-wait-parking.md#closed-by-hand)).

## 3. Detection and the `main_died` notice

The sb server's tower (`src/server/deadwatch.ts`, on the server's refresh timer) sweeps each workspace it serves once a minute. A main or train found `dead` in two looks at least 60 s apart, outside the recovery window, becomes one `main_died` event on that workspace's tower queue, keyed by the death (the file's size and mtime when found), so a death raises once. A main that a finished monitor waits for takes the way of §12 instead. The text is code-written: the main, its kind, tab, board line, file age, the sender that opened it, and its subagents by class. A main that dies within 10 minutes of a revive is listed and not raised (the crash-loop guard of §5), and so is one whose revive failed in the last 24 h (RVR-F003).

The run's brief (`towerbrief.ts`) lists the workspace's dead and quit mains under "Mains that ended without a close". `boss_open_main` for a sender whose own opened main died adds a note that the dead main can be revived once this one closes, since a sender gets one opened main at a time. A `tower_reply` to a dead main fails as before, and its text is kept in the revive ledger for the revive's handoff ("missed deliveries"); the run is told it was kept.

A pi tower gets the tool and the brief, not the sweep: the server's tower owns detection.

## 4. `boss_revive_main` and the identity it restores

`boss_revive_main {action: "list" | "revive", session?, reason}`, in `src/revive.ts` (the records, the checks, the texts) and `src/reviver.ts` (the steps). `session` is an id, an id prefix of 8 or more characters, or a name; `reason` is one line of up to 300 characters.

| Who | Has it |
|---|---|
| a local tower run of the sb server | yes (`runtools.ts`, `runallow.ts`, `runmode.ts`) |
| a pi tower session | yes, and it is in `PARENT_ONLY` |
| an ally run, the head tower | no; an ally run is refused by its kind |
| a main, a member | no |

At `dispatch` a run calls it without a confirm, as it calls `boss_open_main`.

**Steps.** Revives and opens share the opener's queue (a pi tower builds one opener for both tools, RVR-F005), and a `wx` lock in `<state>/revive/` keeps a pi tower and the server's tower off one file at once.

1. Re-read the record and the panes and refuse as in §5.
2. Create a tab in the record's workspace, cwd the session header's folder, label `tabLabel(name)` (a train: `trainLabel(code)`), env `STRAW_BOSS_ROLE=main` (`train` for a train).
3. Write the tokens: `sb_open_main=1`, `sb_revive=<key of the file>`, the record's `sb_opened_by`, a train's `sb_train`, and the record's kind as `sb_open_duty` when the session's entries hold none (the entries win; RVR-F008 made the code read the entries, not the merged kind).
4. Check once more that no pane runs the file, then start `pi --session <file>` with no `--name`: pi restores its own name.
5. Wait up to 60 s for the pane's `sb_role` and for the broker to list the dead session's own id there. Another id is a failure, and the tab closes.
6. If another pane runs the file by then (a Herdr restore or a manual `pi --session` raced it), close the revived pi's tab and refuse: that one keeps it.
7. Send the handoff (`reviveHandoff`): code-written facts only. When and how it ended, which tower revived it and why, what came back and what did not (monitors, loops, watches, subagent watchers), what to do now in order, the link waits and wait cards it holds, and the missed deliveries.
8. D3: close the old tab only when its pane carried `sb_opened_by` (a tower opened it), the tab has that one pane, and `herdr pane process-info` lists a shell alone. Every other old tab stays.
9. Record the try and its outcome in `<state>/revive/<key>.json`.

**Identity, per part.** The pi session id is the intercom id (pi-intercom `config.stableId || piSessionId`, and `pi --session` keeps it), so everything keyed by it finds the revived main with no copy.

| Part | Where it lives | On revive |
|---|---|---|
| role main | role record `role: "main"` | `STRAW_BOSS_ROLE=main` and the `sb_open_main` claim; `roles.remember` rewrites the record for the new pane and tab |
| kind | session entry `straw-boss {duty}`, record `duty` | the entries; the record's kind as `sb_open_duty` for a session with none |
| name | pi's `session_info` | restored by pi under `--session`; the tab is labelled with it |
| opener, sender | record `openedBy`, session entry | the `sb_opened_by` token, so `boss_close_main` and the caps act as before |
| board row | `board/<id>.json`, purged 24 h after its last update | same id: the revived main's row again, refilled from its todos |
| todos | the session branch | automatic |
| expected replies | `towers/<ws>/expects.json` by id | automatic |
| link waits held | `linkwaits` `toldTo`/`claimedBy` by id or name | automatic; the handoff lists them |
| wait cards it raised | tower memory, raiser by id | automatic; the handoff lists the open ones and names a boss press whose notice did not reach it |
| integrator | kind `integrator`, name `integ <project>`, record `openedBy = integ:<project>` | as a main |
| train (P4) | record `role: "train", train: {project, code}`, its trainboard | `STRAW_BOSS_ROLE=train`, `sb_train`, the code label; the opener's "a code is used once" rule is set aside on this path only |
| subagents | the session's artifacts folder | §6 |

**What each role restores or refuses.**

| Role | Outcome |
|---|---|
| main of kind coordinator or standing, opened by the boss | revived; counts toward no cap |
| main opened by a tower for a sender | revived, its `sb_opened_by` back, so it takes its cap place back |
| integrator | revived as itself; refused while integration is off or its project has a live integrator ("a project has one") |
| train | revived when its trainboard is under way (no `end.json`, not ended), its writer is this session and its pid is gone, no live pane carries its code, and integration is on; each other case refused with its reason |
| main opened for a teammate's device (`link:<device>`) | refused (D4): its route lapsed after 10 min and the device's trust may have changed; the device asks again |
| member | refused (D5): it has no role record and holds nothing a tower restores; resume it with `pi --session` |
| tower | refused: it comes back by itself (the server adopts its service; the guard opens a pi tower) |

A `quit` main may be revived, but the prompts say only when a request names it.

## 5. Limits and refusals

Each refusal is a `ReviveRefused` (an `OpenLimitError`) whose message the run relays, and creates nothing.

- **The file** (`fileRefusal`): a regular file (`lstat`, no link) under pi's sessions folder; pi's header with `type: "session"` and an id equal to the id in the file name (a differing id means `PI_INTERCOM_STABLE_ID` or a renamed file, so nothing it held would find it); no `.pi-herdr-subagent-policy.json` sidecar; the header's cwd inside the workspace's checkout.
- **The workspace**: only the record's workspace's tower revives it.
- **A live holder**: a pane runs the file, the broker lists the id, or the file moved in the last 60 s; checked at step 1, again before `startPi`, and after it (step 6).
- **Once per death**: a death tried once is refused, failed or not; the boss decides a retry. A failed revive also holds for the file for 24 h (RVR-F003): one that failed after its pi joined wrote to the session file through the claim, and its closed tab ended that pi with no shutdown, which is a new death with a new key. So the tower refuses it and the sweep lists it without raising it.
- **Crash loop**: at most 2 revives of one file in 24 h, and none raised unasked within 10 minutes of a revive.
- **Caps**: a tower-opened main is refused while its sender has another opened main live, or while the workspace has 2 tower-opened mains. A boss-opened main counts toward neither.
- **What counts as live** (RVR-F001), for the caps, the integrator twin, and a train's code: a pane where pi runs and the broker lists a session, never the record's own old pane. A dead pi's sb tokens stay on its pane until their TTL (10 min, refreshed every 4) runs out, which is just when its death is raised, so tokens alone count for nothing.
- **The role**: as the table of §4.

## 6. The revived main picks up its orphans (O1)

The revived main runs the same session file, so pi-herdr-agents' artifacts folder (`subagent-activity/`, `subagent-scripts/`, `worktree-runs/`) is its own: nothing is re-parented. `src/inherit.ts` runs at the claim that carried `sb_revive` and at each start after it, over every run in `subagent-activity/` that pi-herdr-agents does not track (its registry) and whose `subagent_result` or `subagent_ping` is not in the transcript. It hands the model one steering message, `straw-boss-orphan-result`:

| Class | Evidence | What it gets |
|---|---|---|
| finished | `<child>.exit` says `done` or `error` | the child's last assistant message, read by sb, at most 16,000 characters, each line prefixed with `| ` and controls and invisible characters written out, so child text cannot pass for host lines |
| help request | `.exit` says `ping` | its message, framed the same way, with the `subagent_resume` arguments |
| cut | no `.exit`, no pane runs it | listed for `subagent_resume` with its path, name, and follow-up, and what its transcript says of its last turn (D7: only these are resumed) |
| running | its pane runs its launch script | watched; delivered as above when its `.exit` appears |
| idle | waiting at its prompt | left to `orphan.ts`, which asks it once to report |
| managed worktree, persistent specialist | manifest, `PI_SUBAGENT_PERSISTENT=1` | listed, never resumed (pi-herdr-agents refuses both) |

Each run is told once: a `straw-boss` entry with an `inherited` key is written before the message, and `orphan.ts` and `restored.ts` read the same done set, so nothing repeats after a `/reload` and a tracked id is skipped (an upstream watcher rehydration would take over with no flag). `.exit` is left on disk.

**The `subagent_resume` guard.** sb's `tool_call` hook refuses `subagent_resume` for a `sessionPath` a live pane runs, in any session: two pis on one file would corrupt it. pi-herdr-agents checks neither the owner nor a live file, so this closes that gap too.

No pi-herdr-agents change was made.

## 7. Security and races

| Risk | Handling |
|---|---|
| Two towers revive one file | the record's workspace only; the opener queue; the cross-process lock; once per death |
| A revive races a Herdr restore or a manual `pi --session` | `restoring`, two looks, the checks before and after the start; the other pi keeps the file |
| The boss closed the tab on purpose | not acted on by code: a run decides, and its handoff note says why; a revived main can be closed again. The exception of §12 leaves it alone too: the main's pane is gone |
| Crash loop | §5 |
| A forged role record (a same-user process can write `roles/`) | the record is a claim, checked against the file, its header, its sidecar, its cwd, the workspace, and the live panes; a same-user process can already run `pi --session` itself |
| Remote turns | ally runs get neither the tool, the event, nor the brief section; link-opened mains are refused, for a revive and for a handover; `main_died` never leaves the computer; the handoff and the pickup carry code text and framed child text only. A pi tower's `boss_revive_main` in a teammate's turn passes its `remoteOrigin`, and the handoff frames the reason as that peer's words (`<<<…>>>`), not the tower's (RVR-F011) |

## 8. A main opens its own successor

`boss_handover {handoff, reason}` (`src/tools.ts`, `openSuccessor` in `src/reviver.ts`), a joined main's tool, listed in `PARENT_ONLY`.

- Refused in a teammate's turn, for a tower, a train ("a train ends with its milestone report"), a member, and a main opened for a teammate's device (RVR-F002: the device's revoke and signed stop reach the mains its route rows name by session id, and a successor has none; D4 refuses a revive for the same reason); `reason` is one line of up to 200 characters; the handoff file must be a regular file; a main whose name is a role label renames first.
- One live successor: the successor's pane is kept in the session (`straw-boss {successor}`), and a second call while that pane runs an agent is refused. A call while another is under way is refused before either awaits, and one is refused when Herdr cannot be read while a successor is held (RVR-F006).
- Once the successor took the handoff, the old main's role record gets `handedOver: {at, to}`, and every record it writes after (a `boss_duty`, a `/reload`) keeps it from the `successor` entry, so a later Herdr close of its tab is `handed`, not `dead` (RVR-F004).
- It goes through the opener's safe start: the settings check of the main's folder, a new unfocused tab labelled with the main's name, `STRAW_BOSS_ROLE=main` with `sb_open_main`, the main's own `sb_opened_by` and kind (`sb_open_duty`), `sb_handover_from=<old id>`, and pi started with `--name <old name>`.
- Once the new pi is the tab's main it gets one message: read the handoff and follow the session-rotation rule; its kind is set already; tell the old main by intercom that it took over. The old main's result tells it how to step down: `boss_duty coordinator` (when standing or integrator), `boss_rename` to `old <name> (handed over to <id>)`, monitors and loops stopped, board cleared, then wait to be closed.
- A failure closes the tab it made.

The main prompt has no rotation line, so none was changed; the tool's description carries the instruction, and `main.md` stays within its character cap (`tests/duty-prompts.test.ts`). The rule lives in weihung-basic-agent `rules/session-rotation.md`, outside this repository.

Before opening the tab, `boss_handover` saves the current branch’s tasks beside the handoff (`handoff.md` → `handoff.todos.json`), omitting deleted tasks and dependencies on absent ids.
The result gives the path and task count, or says why no snapshot was written (empty list, invalid data or a file error).
When a file was written, the successor imports it first with `todo {"action":"import","path":"<absolute path>"}`; if the tool has no import action or refuses the import, the successor rebuilds the list from the handoff instead.

## 9. Prompts

`tower.md` gains one line (a dead main whose work is not done comes back with `boss_revive_main`; no new main for its sender) and `tower-run.md` one (act on `main_died`; leave a main the boss closed on purpose or whose work ended, and say which; a `quit` main only when a request names it). Budgets, measured: `tower.md` on 487 to 508, off 417 to 438 (`tests/prompts.test.ts`, dated 2026-11-23).

## 10. Tests

| Phase | Tests |
|---|---|
| P0, P1 | `tests/dead.test.ts` (the table, live over every mark); `tests/deadwatch.test.ts` (one notice per death after two looks; none in the recovery window; a quit, a live pane, a member, a death within 10 min of a revive raise nothing); `tests/revive.test.ts` (the ended mark per reason) |
| P2 | `tests/revive.test.ts` (the revive's tab, tokens, `--session` with no `--name`, the same id, the handoff, the ledger, `board_read` live with the kind; each refusal; once per death; D3 both ways; an ally run has no tool); `tests/revive-server.test.ts` (a local run lists and revives; an ally run is refused by kind; a `tower_reply` to a dead main is kept) |
| P3 | `tests/inherit.test.ts` (each class, the `.exit` watch, no repeat after `/reload`); `tests/revive.test.ts` (pickup at the claim; the `subagent_resume` guard) |
| P4 | `tests/revive.test.ts` (a train comes back as itself; an ended train, a live writer, and a pane with its code are refused) |
| Handover | `tests/handover-main.test.ts` (one successor tab with the name, kind, and handoff prompt; a second while it lives is refused; a member, a missing file, a tower, and a remote turn are refused) |
| Review RVR | `tests/revive.test.ts` (F001 the dead's own and dead panes with fresh tokens; F003 a failed revive held for the file; F005 one queue; F008 `sb_open_duty`; F011 the framed reason), `tests/handover-main.test.ts` (F002, F004, F006), `tests/deadwatch.test.ts` (F003, F004), `tests/dead.test.ts` (`handed`) |

Each was written red first and seen red against the code it pins.

## 11. Out, and open

- P5: a tower hands a dead main's orphans to another main (O2), and `/boss revive` for the boss.
- An upstream pi-herdr-agents watcher rehydration; sb steps aside on its own when it lands, since those ids are tracked again.
- Known limits from the review (RVR, 2026-11-23), left for a later round:
  - F005 (rest): a pi tower knows neither Herdr's recovery window nor the waits a session holds, so its revive may run inside the window and its handoff lists no waits; the server's tower passes both. The server's ally opener keeps a queue of its own, beside the local run's (as before this feature).
  - F007: a tower-opened main's successor carries the old main's `sb_opened_by`, so until someone closes the old main the sender counts two opened mains (new opens for it are refused) and the workspace can exceed its 2.
  - F009: the `subagent_resume` guard compares the raw `sessionPath` with Herdr's absolute path, so a relative path, `./`, `//`, or a symlink to the same file passes, and it lets the call through when Herdr cannot be read.
  - F010: the revive lock goes stale at 5 min while `waitPastTrust` may wait 10, and `unlock` removes the lock without checking it still holds our pid.
  - F012: an idle orphan that `orphan.ts` nudged is not marked handled in `inherit.ts`, so its later `.exit` can be delivered again, or a pane closed without `.exit` makes it `cut` and asked to finish its task.
  - A Herdr restore still gives a handed-over main its role back in its old tab (`roles.held` reads no `handedOver`); it is the same old main that waits to be closed.
- The live check of the plan (kill -9 a tower-opened main with two workers in scratch workspaces, revive, both results arrive) was not run by the build; it belongs to the release's live check.

## 12. A finished monitor reopens its main (card Q4060, 2026-12-28)

> 「我們未來有沒有辦法支援就算 pi 掛掉也能把 pi session 叫醒的 monitor？」

> 「有 monitor 結果在等的，sb 直接重開同一個 session，一天最多兩次」 (card Q4060, a night rule)

A monitor's command runs in a process of its own, so it goes on when its pi dies. pi-todo-monitor keeps the result and hands it to the next start of the same session. Until this section nothing made that start: the tower was told of the death, often hours before the monitor ended, and of nothing after it.

This is the one exception to D1. Every other death stays a tower run's decision.

**The question.** For each main or train the sweep finds `dead`, `src/server/monitorwake.ts` asks `pendingMonitorWakes(sessionId)` of `pi-todo-monitor/api`, once a sweep at most. The answer lists the monitors that ended, timed out or lost their runner and whose `onDone` or `onSignal` wake has not reached the session. The function only reads. The server looks for the package beside sb and then in the agent folder, and it loads only a copy that has the function, so an update is picked up without a server restart.

**The reopen.** The revive goes through the workspace's own opener, with its queue, its lock and every check of §4 and §5. The request names the death the sweep saw. The opener refuses it if the main is in any other state by then, at its first look and again just before the new tab. The reopened main's handoff names the monitor, says that the result comes in a message of its own, and does not ask it to start its monitors and loops again, since pi-todo-monitor kept them. The tower gets one `main_reopened` notice: which main, which monitor, and that sb did it.

| Case | What happens |
|---|---|
| A monitor with `onDone` ended, or was stopped after its time without output | reopened |
| A monitor lost its runner | reopened once a second look a minute later says so too, because a live runner reads as lost for some seconds after the computer wakes |
| The monitor still runs, or has neither `onDone` nor `onSignal` | the plain `main_died`; a running one is asked about again at each sweep |
| pi-todo-monitor is missing, has no such function, or answers `"unknown"` | the plain `main_died` |
| Live anywhere, wrapped, closed for good (also when the close was cut off), parked, handed over, rotated, quit, or dead for over 24 h | never reopened, and pi-todo-monitor is not asked |
| Its pane or tab was closed in Herdr, or its pane now has another terminal | the same: the plain `main_died`, and a run decides |
| Herdr's recovery window, or only one look so far | waits |
| Revived twice in 24 h, or refused by the opener for any other reason | `main_died` at the next look, with the waiting result and the reason, once; nothing if the main is back by then |
| The reopen failed after its tab was made | the same notice at once; no second try for 24 h (RVR-F003) |
| Died within 10 minutes of its last revive | not reopened; the same notice, once per result |
| A second monitor ends after the tower was told of the first | the opener is asked again, and a refusal is told once more |
| A tower run revives it at the same moment | one of the two opens it; the other is refused by the lock or finds it live, and the tower gets no notice of that |
| A train | as a main, under the rules a train's revive has already (§4) |

**A closed pane.** The table of §2 reads a pane closed in Herdr and a crash as the same `dead`, but the pane tells them apart. pi runs in the pane's own shell, so a crash or a `kill -9` leaves the pane, and a close in Herdr takes it along. `gatherDead` compares the record's pane, tab and terminal with Herdr's list, and only a main whose pane still stands is reopened here. Subagents have the same rule (`src/childdead.ts`). A pane that is gone for any other reason is also left to a run.

**Cost.** Nothing while no main is dead. One question per dead main and sweep, which waits 200 ms at most for a lock.

Tests: `tests/monitorwake.test.ts`, one for each case above, with an old and a new pi-todo-monitor.

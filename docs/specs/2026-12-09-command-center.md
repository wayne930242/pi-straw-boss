# The command center: the head tower and its own main (2026-12-09)

Status: proposed 2026-12-09 on sb 0.155.1 (origin/main c9179a51). Nothing is built. The [open questions](#open-questions-for-the-boss) at the end are the boss's; slices that name one wait for its answer.

Backlog (boss 2026-12-13): the slice todos were removed from the sb main's list; this document is the record. When work starts, split it into todos again from the slices below.

## Boss words (binding)

> 「我似乎真會需要一個總 main agent ，負責管理整體的負載和 agent system，也就是 head tower 可能要改成實體的（就是現在 sb 扮演的角色，由他來處理），不要叫 head tower（一般 tower 只負責轉達），應該叫指揮中心」 (2026-12-09)

> 「紅燈超過30分鐘就通知 head tower，列出吃記憶體的程式」 (2026-12-09, same message; built separately on `feat/red-notice`)

> 「或是也不一定。我改一下好了 head tower 有自己直屬的 main agent ，就像你一樣。整個 head tower 加上他的手下構成一個指揮中心」 (2026-12-09, revises the first message)

> 「也讓指揮中心拿到 herdr cli reload or monitor reload 的能力」 (2026-12-09; §5)

> 「文件也記得改。我們這個架構和舊的不一樣。需要指揮中心的時機通常會是在需要做 evals 和調整架構、整體負荷問題的時猴。一般來說指揮中心只會有一個 main。然後雖然找 main 要透過塔台。但是允許 main 快速找到目標 tower or agnet 甚至 subagent 來快速溝通。以及讓有 subagent or agent 卡死或遇到摩擦的時候快速找到它。」 (2026-12-09; §4, §4a, C5, C7)

So the head tower stays the head tower, a tower that talks with the boss and relays. It gets one main of its own that reports to it directly (the **head's main**), a long-lived pi like the coordinator main that does this work by hand today. The **command center** (指揮中心) is the head tower plus its main plus that main's workers. It is a name for the group, not a rename of the head tower.

Standing rules kept: no spawn and no blocking in a server hot path ([load gate](2026-12-05-load-gate.md#boss-words-binding)); running work never stops on its own (load gate §1); who may see or change data is the boss's; shared merges and deploys need his words; the GUI is never required, and every operation works from pi first.

## Why

Today the system work of the whole machine has no owner in sb. One coordinator main does it by hand because the boss asked: it watches load and admission, installs and reloads in gaps between trains, wakes or closes stale mains, removes worktrees and frees disk, keeps standing watches, and upgrades sb and pi. The head tower cannot do any of it: it is a run with no shell, no edits, no watches that outlive the run, and no main to hand work to (HT-D2 in [the head tower spec](2026-11-04-head-tower.md#decisions)). Workspace towers only relay. The 12-05 reboot (load 93, 49 GB swap) and the 12-09 full disk (a train log that fed itself to 156 GB) both went unseen until a person looked.

## Reality anchor

Read from origin/main c9179a51.

- The head tower is a run of one long conversation (`src/server/head.ts`, `prompts/head-run.md`). Its tools are `tower_list`, `board_read`, `tower_send`, `tower_memory`, `tower_done`, `boss_server`, `boss_auto`, `boss_wait_ask`, `workspace_open`, `ledger_sweep`, and read-only file tools (`src/server/headtools.ts`, `src/runallow.ts`). Its `tower_send` refuses its own workspace ("it has no tower to forward to").
- Only the boss's words and a tower's answer to an open ask `H<n>` pass its gate (`src/server/headgate.ts`). The server's own notices are queued straight in (`runs.notice`): the auto watch (`automode.ts` `tellHead`), `pool_unplaceable` (`poolwatch.ts`), an ally's `quota` and `device-silent` (`capops.ts`), and `ledger_sweep` at 06:30.
- The head workspace carries the `sb_head` token (`isHead`, `src/herdrmodel.ts:53`). It is no base (`src/net.ts:128,143`), and a pi started in it never joins: "a session typed here cannot join the net" (`src/session.ts:111`).
- A standing main is `sb_role=main` with `sb_duty=standing` (`src/standing.ts`). Capacity events go to the tower of the main's workspace and to "this device's standing main" (`src/server/capops.ts:82-101`). Its prompt is `prompts/standing.md`.
- The server already lists every process every 10 s with an async `ps -A` for the process registry (`src/procs/table.ts` `PS_ARGS`), off the hot path.
- Idle worktrees are reported at 06:30 and removed only with `worktrees.prune: apply` (`docs/how-it-works.md`, Idle Git worktrees).
- A session keeps the sb code it loaded (`cfg.version`), and its look reads the version on disk from the package.json beside the CLI every time (`src/server-look.ts:55-58`), so a session can tell that its own bundle is stale without a spawn.
- pi 1.3.0 (the pin) has `ctx.reload()` in a command's context and the `agent_settled` event; a tool cannot reload, but it can queue its own command with `pi.sendUserMessage("/<command>", { expandPromptTemplates: true })` (pi `docs/extensions.md`, ctx.reload()). A reload is `session_shutdown` then `session_start` with `reason: "reload"`.
- pi-loop-monitor stops every monitor at `session_shutdown`, a reload included (`dist/runtime/session-runtime.js:69`, `shutdownMonitors()`), so a reload kills a session's running monitors.
- Typing into a pane is decided by gates with table tests: `src/server/typegate.ts` for the tower's standing pane (AGENTS.md, Design). sb cannot see another pi's editor from outside (`docs/how-it-works.md`, Limit: a draft the boss is typing); a session's own extension can (`ctx.ui.getEditorText()`, `src/topicinput.ts`).

## 1. Who does what

The head tower decides and relays. Its main acts. Workspace towers relay inside their workspace, as today.

| Work | Head tower | Head's main | Workspace towers |
|---|---|---|---|
| The boss's conversation (GUI head page, Zen strip, crown pane, `/boss head`) | yes, unchanged | no: it never talks to the boss on its own | no |
| Project work from the boss | forwards to the owning workspace's tower | no | route to a main, as today |
| System work from the boss ("install 0.156.0", "free some disk") | forwards to its main | does it | no |
| Incidents found by code (red over 30 minutes, disk low, device silent, stale mains, a queue that does not move) | gets the notice, tells the boss one line (a card under auto mode), hands the work to its main | investigates, acts within its authority, reports back | still get notices about their own mains to relay, as today |
| Chores on a schedule (worktree prune, ledger sweep, installs waiting for a gap) | sees a daily summary ([Q3](#open-questions-for-the-boss)) | does them | no |
| A decision for the boss | records the card and asks him | asks through the head (`call_tower` `why: blocked`) | as today |
| `boss_auto`, the return list, `workspace_open`, `pool_unplaceable` | stays with the head | no | no |

What moves: the hands-on work the head tower cannot do and the coordinator main now does by hand, and `ledger_sweep` (a shell-free tool today, but it is a chore: [Q3](#open-questions-for-the-boss)). What does not move: the boss's conversation, routing, auto mode, and the head's limits. The head still runs no shell and opens no mains in project workspaces. The one exception to HT-D2 is its own main.

## 2. Lifecycle of the head's main

### One per computer

One head's main per sb primary server (the default Herdr). A secondary Herdr slot has none; its incidents go where they go today. One main, not several, is recommended ([Q1](#open-questions-for-the-boss)): it dispatches its own workers for parallel work, as any coordinator does, and two mains would split the same machine's facts.

### Where it lives

A second tab in the head workspace, after the crown tab, labelled `值勤` / `Duty`. Its folder is `<pi agent dir>/straw-boss-head/`, which belongs to no project. Its pane carries `sb_role=main`, `sb_duty=command` (a new kind), and `sb_head_main=1`, which only the server writes. Its workers go where grouped placement puts them: the Agents tab of the workspace whose checkout holds their cwd.

The rule "a session in the head workspace never joins" (`src/session.ts:111`) gains one exception: the session the server opened as the head's main, known by the server's record and its pane token, never by its label. A pi typed into the head workspace by hand still joins nothing.

### How it opens

The server opens it, as a tower's standing pane is opened, never the head run itself:

- on the head's first forward to it (`tower_send {to: "main"}`, §3);
- on `/boss head main open`;
- when the boss names an existing main to take the job ([Q5](#open-questions-for-the-boss)): that main hands over with `boss_handover`, and its successor opens in the Duty tab.

Its record is `<state dir>/head/main.json`: session id, pane, opened at, successor chain. A second open while one is live returns the live one.

### Kind `command`

A new main kind beside `coordinator`, `integrator`, and `standing`. Its prompt `prompts/command.md` is `standing.md`'s base (no end, never `ask_user_question`, `boss_watch` instead of polling, its own commands under `MonitorCreate`) plus its duties (§4), its reload pass (§5), and its authority (§6). It reports to the head tower and to nobody else. Its model is `config.json` `headMainModel`, else the default main model. `boss_duty command` is refused: only the server makes this kind.

### Rotation, crash, close

- **Rotation**: the boss's session-rotation rule with `boss_handover`. The successor opens in the same tab and `main.json` follows it. Its handoff carries its watches, as `REARM_TEXT` asks of a standing main.
- **Crash**: the server revives it from its last session file with the re-arm text. Two crashes within 30 minutes stop the revives, and the head gets one notice to tell the boss.
- **Close**: only the boss (`/boss head main close`). Closing the head tower does not close its main, and the reverse also holds.

### When it is absent

- A forward from the head waits in `head/main-queue/` for up to 24 hours, and the next open delivers it. The head tells the boss that the main is closed and asks whether to open it.
- Code-found incidents still reach the head, which tells the boss as it does today.
- Device capacity events keep today's path to the device's standing mains, so nothing is lost before the head's main exists.
- With `towerRuns` off there is no head tower and so no command center. Every channel says so, as for the head today.

## 3. Wakes and hand-off

### How the head hands work to its main

`tower_send {to: "main", message}` from a head run. The server opens the main if it is not live, opens an ask `H<n>` as for a workspace tower, and stamps `relay=boss:<event id>` when the boss's own words started the turn. The main reads `head=yes relay=boss` as the boss's instruction, and a `head=yes` message without `relay` as the head's own request.

The main answers with `call_tower {inReplyTo: "H<n>", message}`. The head's gate admits it when the sender is the session `main.json` names and the ask is open. A milestone the main reports on its own (an incident handled, an install done) is `call_tower` `why: milestone` and is admitted the same way, so the head can tell the boss.

### What wakes the main

1. The head's forwards.
2. Scheduled chores the server sends straight to it while it is live ([Q3](#open-questions-for-the-boss)): `ledger_sweep`, the worktree report, an install waiting for a gap.
3. Its own watches: `boss_watch`, monitors, loops.
4. Its own workers' results.

Nothing else reaches it. A message from a project main, a chatter, a workspace tower, or a teammate's device gets a receipt that says to write to its tower ([Q2](#open-questions-for-the-boss)). sb filters this in the main's own session: the same `context` filter an ally run uses for intercom messages (`src/runmode.ts`), plus a refusal of `call_peer` aimed at it.

### What wakes the head (additions)

| Notice | From | The head's job |
|---|---|---|
| `capacity red-30m` with the processes that use the most memory | `feat/red-notice` | one line to the boss (a card under auto mode); forward to its main: find the cause and propose relief |
| `capacity disk-low` (new: under 10 % free, and under 3 % as `disk-critical`) | server, `fs.statfs` once a minute in the capacity tick, no spawn | the same |
| `capacity device-silent`, `quota`, `saturated` (load gate P5) | as today | as today, plus a forward to its main when there is something to do on this computer |
| A milestone or answer from its main | the main | tell the boss one line when it changes something he sees |

The red notice's process list comes from the process registry's latest table, so no new spawn is added: `PS_ARGS` gains `rss=`, and the notice takes the top 10 by resident memory, grouped by owner (a main, a worker, a train, or none). The notice is sent once per red episode, when red has held for 30 minutes.

### Installs in a gap between trains

The main installs a version the boss approved only in a gap no train needs. That gap is checked by code, not by asking around:

1. `cli.mjs hold maintenance --for 20m --why "<text>"` writes `locks/maintenance.json`. The train gate makes each new step wait while the hold lives (`waiting for maintenance: <why>`); a step already running finishes. A hold past its time is ignored.
2. The main waits until no train step runs (`train status --json`), then tells each live integrator once through its tower that a hold is on.
3. It installs, restarts the sb server (`cli.mjs restart`), and starts a reload pass (§5) over the sessions whose bundle is now stale, with the hold's end as its deadline.
4. When the pass ends, `cli.mjs hold maintenance --end` releases the hold, and the main reports a milestone to the head with the pass's summary.

## 4. Duties of the head's main

The command center is called on for three things: **evals** (measuring how agents, skills and packages do, and what a setup change did), **architecture changes** to the agent system, and **overall load**. Day-to-day project work never goes through it. It has one main, as a rule; it parallelizes with its own workers.

In code, so no model polls: red over 30 minutes, disk low, a queued launch that waits past 4 hours (load gate P5), stale and under mains (today's capacity watch), and the daily worktree report.

By the main, in its turns:

- **Load**: read the red notice; check the admission queue and the heavy slots (`cli.mjs heavy list`, `capacity waits`); name what to stop and ask the boss through the head. It stops nothing by itself ([Q4](#open-questions-for-the-boss)).
- **Agent system**: find stale or dead mains and have their towers wake or revive them (`boss_revive_main` stays a tower's); find leftover panes and orphan processes (`cli.mjs procs`), and reap only what the registry's own rules allow.
- **Disk and worktrees**: `cli.mjs worktrees prune --apply` under its existing rules (clean, merged, 48 hours, no pane in it); remove the worktrees of ended trains with a plain `git worktree remove`; report anything larger to the head.
- **Installs and upgrades**: §3's gap, then an explicit reload request (§5). A `reload-stale` notice does not start a pass. It installs versions of sb and the boss's packages that the boss approved; publishing a release and upgrading pi itself need his words ([Q4](#open-questions-for-the-boss)).
- **Standing watches**: what the boss asks it to mind, armed with `boss_watch` or `MonitorCreate`, and re-armed after a restart.

## 4a. Finding and reaching anyone fast

Work reaches the command main only through towers (Q2). The other direction is open: the command main may find any tower, main, train or subagent on this computer and talk to it directly, without a tower relaying.

- **Directory:** `cli.mjs find <name|session|pane|todo|ticket>` and the command main's `board_read {find}` return each match with kind (tower, main, train, subagent), session id, pane, workspace, parent main, state (working, idle, stalled, dead) and last activity. It reads the registry, stallwatch and owners files the server already keeps; no spawn.
- **Direct talk:** the command main messages a tower, main, train or subagent by that id (`intercom`, or `subagent_steer` for a subagent its owner launched, which sb allows the command main as well). Each such message carries `from: command center`, and the target's tower gets a copy on its board, so nothing is hidden from it.
- **Stuck and friction:** `cli.mjs stuck` lists sessions stalled past their quiet threshold (stall advisories, blocked tool, no-progress), subagents whose parent is gone, waits past their `until`, and the latest friction notes and failed-check runs, each with its pane so the command main can look at it at once. A stuck subagent may be steered or cancelled only through its owner main, or by the command main when the owner is gone.

## 5. Reloading mains

After an install, the running pi sessions keep the old code until each one reloads. Today the coordinator main does this by hand with a script: it types `/reload` into each pane, skips busy panes and panes with live subagents, and retries until a deadline. This section makes it an sb server op, the **reload pass**.

### Who starts a pass

- The head's main, after an install in a maintenance hold (§3), and on the head's forward.
- The boss: `/boss reload [<session or name>…]` in any pi, or `cli.mjs reload`.

The proposed `reload-stale` notice only informs the head's main. Once 10 minutes have passed with no pass running, the main gets one notice listing sessions whose loaded sb version differs from the one on disk (a chore, [Q3](#open-questions-for-the-boss)).

Project mains, towers, and teammate devices cannot start one ([Q7](#open-questions-for-the-boss)). A pi core upgrade is not a reload (a reload loads the extensions again, not pi itself): the pass lists such sessions as `needs restart` and does nothing to them.

### A server op, not a script

`cli.mjs reload [--session <id>…] [--stale] [--deadline 30m] [--why <text>] [--watch] [--json]` asks the server to start a pass; `/boss reload` and the head's main call the same op. The pass lives in the server (`<state dir>/reload/<pass id>.json`) and moves at the server's look, which already reads the panes and sessions, so the CLI can exit and the pass goes on. `--watch` prints one JSONL progress line per look, as `train status --watch` does, so the pass runs under `MonitorCreate` with no timeout trouble. `cli.mjs reload status [<pass>]` and `cli.mjs reload cancel <pass>` complete it. One pass runs at a time; a second request adds its sessions to the running pass.

### Targets and order

- **In**: mains of every kind, chatters, and train sessions, on this computer.
- **Never**: subagents (they finish and end), tower runs and head runs (each run is a fresh pi, so it loads the new code by itself), and teammate devices.
- **Order**: oldest bundle first; at most 3 sessions reload at the same time, and 1 at red. The session that started the pass goes last: it is told the pass's result first, then reloads itself, so its own pane is the last one.

### How a session is reloaded

1. **In process (the normal path).** The server marks the session in its next look answer. The session's own sb extension checks the guards below again, at the moment and in process. Once pi settles (`agent_settled`), it queues sb's own command (`/boss-reload <pass>`) with `sendUserMessage`, and that command calls `ctx.reload()`. Nothing is typed into the pane, so a draft in the editor is never touched. After the reload, the new runtime's `session_start` (`reason: "reload"`) reports `reloaded {pass, from, to}` to the server, and the session gets one line in its context: `sb: reloaded by the command center (pass r3, sb 0.155.1 → 0.156.0)`, plus the re-arm text when it had watches.
2. **Typed with the Herdr CLI (fallback).** Only for a session whose loaded sb is older than the version that has step 1, or whose extension has not taken the mark after 2 looks: `herdr pane send-text --pane <id> "/reload"`, then `herdr pane send-keys --pane <id> Enter`. The server cannot see that pane's editor, so the gate is stricter ([Q7](#open-questions-for-the-boss)). The reload counts only when the session's next start reports `reason: "reload"`; otherwise it is `failed: no reload seen`, with sb's own load error if its pane shows one (0.208.0; read over Herdr's socket; in full screen only while the conversation is shorter than the screen).

### Guards

Every guard is a rule in one pure gate, `src/server/reloadgate.ts`, with a table test (`tests/reloadgate.test.ts`), as `typegate.ts` is for the standing pane. The callers only gather facts.

| Guard | Fact | Result |
|---|---|---|
| Busy | the net's mark is not idle, or in process the session is not idle (a turn, a queued message, a dialog, a compaction) | wait |
| Busy, but the session can be asked (0.208.0) | the mark is `commanding`, or has been `working` for 3 minutes; its sb has the in-process reload; no place in a queue, no fired wake left to take | the guards below, then step 1: the session's own answer decides. After `busy` or no answer it is not asked again for 3 minutes. Never step 2 |
| Live subagents | the session's running subagents (sb's host) | wait |
| Running monitor or active loop | in process (the same look `boss_wrap` uses) | wait; the pass ends with `skipped: monitor` unless `--include-armed` was given, because a reload stops monitors |
| The boss's input | in process: the editor is not empty | wait; never typed |
| Typing fallback | the pane is focused in the focused tab, or Herdr has shown it idle for less than 2 minutes | wait; and a session whose monitors and subagents cannot be read from outside is `skipped: unknown` |
| Trains | the session is a train with a step running or a lock held, or an integrator while a train of its project runs, outside a maintenance hold | wait |
| Load | red: at most 1 reload at a time | wait |
| Deadline | the pass's deadline passed | `skipped: <the last reason it waited for>` |

The pass never stops a turn, never closes a pane, and never presses Escape or Ctrl+C.

**Why the session is asked** (2026-12-30, pass r59). A main that sat idle beside its own running monitors was skipped as `busy` in every pass. The net marks such a session `commanding`, which the gate took for work, although its monitors survive a reload. Herdr also kept its pane on `working` for over an hour, through spells of several minutes in which no turn ran. pi-intercom's status corrects that mark on the net; a session without that status would still have been held by it. The mark alone cannot tell these cases from real work; the session can.

### How results are reported

- Each target's state in `reload/<pass id>.json`: `waiting <reason>`, `requested`, `reloaded <from> → <to>`, `typed`, `skipped <reason>`, `failed <reason>`, `needs restart`.
- The board's device line while a pass runs: `reload r3 · 6/11 done · 3 waiting (api: subagents, web: busy, integ: train) · deadline 14:40`.
- `server.log`: `reload-start`, `reload-request`, `reload-done`, `reload-typed`, `reload-skip`, `reload-end`.
- At the end, one notice to whoever started the pass (the head's main, or the boss's pane): `reload r3 ended · 9 reloaded · 1 typed (old sb 0.150.2) · 2 skipped (api: subagents live at deadline; web: monitor running) · 0 failed`. The head's main passes it to the head as a milestone, and the head tells the boss only when something was skipped or failed.

## 6. Authority

| It may, by itself | It needs the boss's words |
|---|---|
| Read anything on this computer; run diagnostics (`ps`, `df`, `cli.mjs status`, `train status`) | A merge to a shared branch, a deploy, an npm publish |
| Dispatch its own workers (load gate rules apply, as to any main) | Stopping a process that is a pi (a main, a worker, a tower) or any running work ([Q4](#open-questions-for-the-boss)) |
| Remove idle worktrees and sb's own state under their existing rules | Deleting anything else: logs, caches, files of a project |
| Install an approved version in a maintenance hold, restart the sb server, run a reload pass (§5) | Upgrading pi or Herdr; changing another device's config or Link trust |
| Ask towers, through the head, to wake or revive mains | Closing a main that has open work |
| Write its own board, todos, and memory | Who may see or change data (Link ties, guards, trust): the boss's only |

Auto mode changes only how the boss is asked: a card is parked for his return list instead of shown. It adds no authority.

**Hot path.** Neither the head nor its main is in any hot path. Launch admission, grants, heavy slots, and the train gate decide in code from files. A notice to the head or its main is sent after the decision, and the code never waits for an answer. If both are absent, every gate still works.

## 7. Names

- **指揮中心 / Command center** is the group: the head workspace's Herdr label (today `主塔台` / `Head tower`), the base's title on the GUI map, and the section title in the docs. The server relabels an existing head workspace once after the upgrade; it finds the workspace by its `sb_head` token, never by its label.
- **主塔台 / Head tower** keeps its name, crown, tab, page, and commands. `/boss head` stays.
- **The head's main**: tab `值勤` / `Duty`, kind word `指揮中心值勤` / `command` on its page, shown on the map as a unit of the command center's base, beside the crown. The theme packs (Raven Keep, Storybook) each get a noun for the group and one for the main in the UI slice ([Q6](#open-questions-for-the-boss)).
- **New commands**: `/boss head main [status | open | close]`, `/boss reload`, `cli.mjs reload`, `cli.mjs hold maintenance`. Wire tokens stay (`sb_head`, `sb_role=head`, `head=yes`, `sb-head`, `head/` in the state folder), as `member` stayed for chatters.
- **Docs**: `docs/how-it-works.md` gets a section "The command center" above "The head tower", and keeps the anchor `#the-head-tower`; its zh-TW twin, `reference/commands.md` in both languages, and the READMEs' screenshots from the demo build follow.

## 8. Slices

Each slice: red tests first, `npm run check` and `npm test`, the docs it changes in both languages, and one fresh-context review. Graph: orchestrator-worker. C1, then C2, then C3. C4 needs only C1 and may run in parallel in its own worktree. C6 needs nothing else and may start first, so the coordinator main can use it before the head's main exists. C5 comes last.

### C1. The head's main as a main
- **Files:** `src/server/headmain.ts` (new: open, record, revive, close), `src/session.ts` (the join exception), `src/briefing.ts` and `prompts/command.md` (kind `command`), `src/server/headcmds.ts` (`/boss head main`).
- **Red tests:** `tests/headmain.test.ts`: two opens give one main; a pi started by hand in the head workspace still does not join; the session the server opened joins as `command`; `boss_duty command` is refused; a crash revives it with the re-arm text, and a second crash within 30 minutes stops the revives and notifies the head; closing the head leaves the main; rotation moves `main.json` to the successor. A prompt size test for `command.md`.
- **Acceptance:** `npm run test:one -- tests/headmain.test.ts`.
- **Depends on:** Q1, Q5. **Workspace:** sequential.

### C2. The head and its main talk
- **Files:** `src/server/headtools.ts` (`tower_send {to: "main"}`), `src/server/headgate.ts` (admit the main), `src/server/headasks.ts` (asks to the main), the main's inbound filter and `call_peer` refusal, `prompts/head-run.md`.
- **Red tests:** a forward to the main opens it when absent and opens `H<n>` with `relay=boss` only on a boss turn; the main's `call_tower {inReplyTo}` passes the gate, and another session's message with the same header is refused; a project main's intercom to the head's main gets a receipt and starts no turn; a forward while the main is closed waits in the queue and is delivered at the next open, or dropped after 24 hours.
- **Acceptance:** `npm run test:one -- tests/headmain-channel.test.ts` and `npm run test:one -- tests/headgate.test.ts`.
- **Depends on:** C1 merged, Q2. **Workspace:** sequential.

### C3. Incidents and chores reach the command center
- **Files:** `src/server/capops.ts` (device incidents to the head; the head's main as the device's standing recipient when live), `src/server/capwatch.ts` (`disk-low`, `disk-critical` from `fs.statfs`), `src/procs/table.ts` (`rss=`), the red-notice seam from `feat/red-notice`, `src/server/main.ts` (chores to the main, the head as fallback).
- **Red tests:** a routing table test: each notice kind reaches the head or the main, with and without each of them live; one `red-30m` per episode, listing the top 10 by memory from the registry's last table, with a spawn spy at zero; `disk-low` enters under 10 % and leaves over 12 %; `fs.statfs` failing counts as unknown and is logged once; `ledger_sweep` goes to the main when live, else to the head.
- **Acceptance:** `npm run test:one -- tests/command-route.test.ts` and `npm run test:one -- tests/capwatch.test.ts`.
- **Depends on:** C2 merged, `feat/red-notice` merged, Q3. **Workspace:** sequential.

### C4. Maintenance hold
- **Files:** `src/server/trainlock.ts` or `src/server/maintenance.ts` (new), `src/server/traingate.ts`, `src/server/cli.ts` (`hold maintenance`).
- **Red tests:** a new step waits while the hold lives, and a running step is not touched; an expired hold is ignored; `--end` releases it; the board's device line shows the hold.
- **Acceptance:** `npm run test:one -- tests/maintenance-hold.test.ts` and `npm run test:one -- tests/train-gate.test.ts`.
- **Depends on:** C1 merged, Q4. **Workspace:** isolated worktree `feat/maintenance-hold`.

### C5. Names, UI, docs
- **Docs (boss: 「文件也記得改。我們這個架構和舊的不一樣」):** `docs/how-it-works.md` and its twin get a new "Command center" chapter that replaces the head tower's old description (what it is for: evals, architecture, overall load; one main; work in through towers, direct reach out; reload; finding stuck work), the README architecture picture, and the site's concepts and commands pages in both languages.
- **Files:** the workspace label, `gui/messages/*.json`, the map's base and unit, theme nouns, `docs/how-it-works.md` and its twin, `site/src/content/docs/reference/commands.md` and its zh-TW twin, READMEs with screenshots from `npm run gui:demo`.
- **Red tests:** the label migration finds the workspace by token and relabels it once; the map draws the main as a unit of the command center's base; `cd site && npm run build` passes with every anchor.
- **Acceptance:** `npm run test:one -- tests/headmain-ui.test.ts` and `cd site && npm ci && npm run build`.
- **Depends on:** C2 merged, Q6. **Workspace:** sequential.

### C7. Find, reach, unstick
- **Files:** `src/server/find.ts` (new, pure over the registry, stallwatch, owners and capacity files), `src/server/cli.ts` (`find`, `stuck`), `board_read {find}`, the command main's direct-message stamp and tower copy, `subagent_steer`/`subagent_cancel` admitted for the command main when the owner is gone.
- **Red tests:** `tests/find.test.ts` (each kind found by name, session prefix, pane, todo uid and ticket; dead and successor sessions); `tests/stuck.test.ts` (stall, orphaned subagent, expired wait, friction note each listed once with its pane); `tests/command-direct.test.ts` (a direct message carries the stamp and copies the target's tower; a non-command main cannot steer another main's subagent).
- **Acceptance:** `npm run test:one -- tests/find.test.ts tests/stuck.test.ts tests/command-direct.test.ts`.
- **Depends on:** C1. **Workspace:** isolated worktree `feat/command-find`.

### C6. The reload pass
- **Files:** `src/server/reloadgate.ts` (new, pure), `src/server/reloadpass.ts` (new: the pass, its file, its order, the deadline), `src/server/cli.ts` (`reload`, `reload status`, `reload cancel`, `--watch`), the session side (`src/server-look.ts` reads the mark; a new `src/reloadself.ts` checks the guards in process, queues `/boss-reload` at `agent_settled`, and reports `reloaded` after the restart), the Herdr fallback (`send-text`, `send-keys`), `/boss reload`, and the `reload-stale` notice.
- **Red tests:** `tests/reloadgate.test.ts`, a table with one row per guard; `tests/reloadpass.test.ts`: a working pane, a session with live subagents, and one with a running monitor are not reloaded; the editor not empty holds the in-process path and never types; the starter goes last; at most 3 at a time, 1 at red; the deadline ends the pass with each wait's reason; a train with a running step is skipped outside a hold; any idle pane may be typed into (Q7), never a focused pane with text in its editor; a typed reload with no `reason: "reload"` start is `failed`; a tower run and a subagent are never targets; the spawn spy shows no spawn outside the fallback's two Herdr calls.
- **Acceptance:** `npm run test:one -- tests/reloadgate.test.ts` and `npm run test:one -- tests/reloadpass.test.ts`.
- **Depends on:** Q7. **Workspace:** isolated worktree `feat/reload-pass`.
- **Built (feat/reload-pass, 2026-12-09):** the gate, the pass, the in-process path (`src/reloadself.ts` through the bridge's `reload` verb), the typed fallback, `cli.mjs reload [status|cancel] [--watch]`, and `/boss reload`. Who may start a pass until C1 (boss 2026-12-09, 「只有我和常駐值勤 main（建議）」): the boss (typed `/boss reload`, or a shell with no intercom id) and this computer's `standing` main (`starterGate`); every other main, a chatter, a tower, and a subagent's shell are refused and pointed at the boss or the head tower. C1 replaces the standing main with the command main; C4 replaces the pass's `hold()` seam, which says no hold today, so any live train step holds trains and integrators.
- **Deferred from C6:** the `reload-stale` notice (to C3, which routes chores to the command main); the board's device line while a pass runs; the `needs restart` state for a pi core upgrade; and the `reload.type: false` switch that turns the typing fallback off.

## Risks

- **A shell that obeys messages.** The head's main runs commands. Its inbound filter (C2) and the head's gate are what stop a project main or a teammate from steering it. A `context` filter acts after pi-intercom has started a turn, so a refused message still costs one short turn. C2 checks whether pi-intercom can refuse at delivery instead.
- **Two paths for capacity events** while standing mains still get them. C3's table test pins one recipient per event.
- **The head's runs cost more**, since incidents now wake it. Each incident is one notice per episode, and the chores skip the head ([Q3](#open-questions-for-the-boss)).
- **The maintenance hold stops trains.** It has an end time, so a hold its main forgets lapses by itself.
- **The typing fallback cannot see the editor.** A boss who starts typing in an unfocused pane that has been idle for 2 minutes could get `/reload` mixed into his draft. The fallback exists only for sessions older than C6; once every session has C6, typing is no longer needed and the fallback can be switched off (`reload.type: false`).
- **A reload stops monitors.** The pass skips sessions with a running monitor or loop by default. `--include-armed` is for standing mains whose handoff can re-arm them.

## Open questions for the boss

- **Q1. One main or several under the head tower?** Recommended: one per computer, which dispatches its own workers. It sees the whole machine in one place, as the coordinator main does today. Several (one for load, one for upgrades) would split the same facts.
- **Q2. Who may give the head's main work?** Recommended: only the head tower, the sb server's notices, and the boss himself (at its pane or the GUI). A project main or tower that needs system work asks its tower, and that tower asks the head. Today any session can reach the coordinator main directly. This is a guard, so it is your decision.
- **Q3. Do scheduled chores go straight to the main?** Recommended: yes. The ledger sweep, the worktree report, and installs waiting for a gap go straight to the main, and the head reads a summary on the board each morning. Incidents still go through the head, as you said for red. Sending chores through the head too would cost one more model run each time and add nothing.
- **Q4. What may it do without asking?** Recommended: it may install versions you already approved in a maintenance hold, restart the sb server, and reload idle mains, with no question each time (as 「可以，空檔就裝」 of 12-09). Publishing a release, upgrading pi or Herdr, and stopping any running process still need your words; at red it only lists and proposes. If you want an emergency power for a full disk (stop a non-pi process whose output grew over 5 GB in 10 minutes while free space is under 3 %), say so. It is left out by default.
- **Q5. Who may make a main the head's main?** Recommended: only you, with `/boss head main open`, or by naming a main that then hands over into the Duty tab (as this coordinator main would). An agent cannot appoint itself.
- **Q6. Names.** Recommended: the group is 指揮中心 / Command center (also the head workspace's label), the head tower stays 主塔台, and its main's tab is 值勤 / Duty. Raven Keep and Storybook names get chosen in the UI slice, with mockups first.
- **Q7. Reload passes: who starts them, and may sb type?** Recommended: you and the head's main may start one; project mains and towers ask through the head. In-process reloads need no further word. Typing `/reload` with the Herdr CLI is allowed only for sessions older than this feature, only into a pane that is not focused and has been idle for 2 minutes, and stops once every session has the in-process path. If you would rather never type, sb lists those sessions for you to reload by hand.

## Decisions (2026-12-09)

- Q4 (boss): the recommendation plus the disk emergency power, 「照建議，再加磁碟緊急權限」. Without asking, the command main installs versions the boss approved inside a maintenance hold, restarts the sb server and reloads idle mains; when the disk has under 3 % free it may stop a non-pi process whose output grew over 5 GB in 10 min. Releases, pi or Herdr upgrades and stopping any other running process still need the boss; on red it lists the memory users and proposes.
- Q1, Q3, Q6 (coordinator, ordering and naming as the boss worded it): one command main per computer; routine chores go straight to it, incidents to the head tower first; the group is 指揮中心, the head tower keeps its name, the command main's tab is 值勤.
- Q2 (boss, 「只有主塔台、server 通知和我」): only the head tower, sb server notices and the boss assign work to the command main; other sessions ask their own tower, and a direct message from them gets one receipt.
- Q5 (boss, 「主塔台也能開新的」): the boss appoints the command main (`/boss head main open` or a handover into 值勤); the head tower may also open a new one when the command main is absent and the server gave up reviving it, and then tells the boss. No agent appoints itself.
- Q7 (boss, 「打字也可以，不限舊版」): a reload pass may type `/reload` through the Herdr CLI into any idle pane, not only into sessions older than the in-session reload; the other guards stay (never a busy pane, one with live subagents or monitors unless `--include-armed`, or a train outside a maintenance hold). The boss or the command main starts a pass (the standing main until C1).
- Q7 update (2026-12-22): after an install, start a pass explicitly with `/boss reload` or `cli.mjs reload`. A version change alone never starts a pass or adds sessions to one. A running manual pass keeps its targets and deadline.
- Opening and order (boss 12/09, 「我也要有指令 /boss 什麼的某個方法可以開指揮中心的第一個 main agent 來接我的指令。並且指揮中心在 herdr sb net 要排第一順位，gui 也要反應這個變化」): `/boss command` (alias of `/boss head main open`) opens the first command main in the 值勤 tab, or focuses the live one; the boss gives it instructions directly in its pane (Q2 already admits the boss). The 指揮中心 workspace is first everywhere sb orders units: Herdr's workspace order (boss: 「herdr workspace 能排序的話也拉到第一個」; Herdr 0.9.5 has no move command and numbers workspaces by creation, and the head workspace is number 1 today; C5 keeps it first where Herdr allows: when the head workspace must be reopened, sb reports that it is no longer first, and a move is used once Herdr offers one), the sb net / `board_read` towers list, `/boss` listings, and the GUI map and lists. Slice C1 carries `/boss command`; C5 carries the ordering and the GUI.

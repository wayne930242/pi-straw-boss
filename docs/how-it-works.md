# How pi-straw-boss works

The full behavior behind the [README](../README.md). The guides say how to use Straw Boss; this reference says exactly what the code does, one section at a time, so find the section you need below and skip the rest.

Straw Boss is a pi extension. It joins the pi sessions that run in Herdr into one net, gives them a chain of command, lets one tower per workspace coordinate them, and shows the whole net on one page.

```mermaid
flowchart TD
    boss["You"] --> head["Head tower<br/>one per computer"]
    head -->|"tower_send"| tower["Tower<br/>one per workspace"]
    tower -->|"boss_open_main"| main["Main agent<br/>one per tab"]
    chatter["Chatter<br/>any other pi in the tab"] -.->|"boss_promote"| main
    main -->|"subagent"| sub["Subagents<br/>worker, scout, planner,<br/>reviewer"]
    main -->|"call_tower"| tower
    tower -->|"boss_open_main"| train["Train<br/>one batch of merge cars"]
    server["sb server<br/>one per computer"] -.->|"runs"| tower
    server -.->|"runs"| head
```

Each solid arrow is a tool from [Tools](#tools). The dotted ones are not tools: a chatter becomes a main by promotion, and the sb server runs the towers.

**Positions**

| Position | What it is | How it comes to be |
|---|---|---|
| chatter | a joined pi that is not a main | joins at session start, by itself |
| main agent | one per tab; plans, dispatches, and asks the boss | promotion (`boss_promote`, a first `subagent` call), `/boss`, or a tower opening it |
| subagent | a child launched by Straw Boss's `subagent`; it never joins, and its launcher speaks for it | launched by a main or a chatter |
| tower | one per workspace; routes work and repairs friction, and never asks the boss | opened when agents start to collide |
| head tower | the boss's one entry point, one per computer; hands each instruction to a workspace's tower | made by the sb server at the boss's first message |
| train | a worker that carries one batch of merge cars to the base branch | opened by a tower for the project's integrator |

<details>
<summary>Kinds of main agent, subagent, and tower run</summary>

**Kinds of main agent** (the page shows the kind word; the GUI says "on watch" for `standing`)

| Kind | What it is for | How it is set |
|---|---|---|
| `coordinator` | the default: splits work, plans, dispatches subagents | by default, or `boss_duty` |
| `integrator` | a project's merge trains: receives cars, forms trains | `boss_duty`, or the name `integ <project>` |
| `releaser` | checks what can ship and handles authorized customer deployments | `/boss releaser` or `boss_duty` |
| `standing` | minds one system or machine, with no end; one per project may also hold the lead seat and coordinate its mains | `boss_duty` (`lead: true` for the seat) |

**Kinds of subagent** (read from the role name passed to Straw Boss's `subagent`, which the child records in its session file at its first turn; any other role stays a plain subagent)

| Kind | Role names | What it is for | Dispatch by a coordinator |
|---|---|---|---|
| `worker` | `worker` | does a task: edits, runs, builds | no count cap; on an unattended device, within its capacity budget's points |
| `worker` | `isolated` | Works without skills or user-wide AGENTS.md; keeps project instructions | no count cap; on an unattended device, within its capacity budget's points |
| `worker` | `designer` | draws frames for the person to approve before implementation | same as `worker` |
| `worker` | `writer` | writes or revises prose; no tests, builds, installs or servers | queues only at memory-driven red; costs 0.25 points on an unattended device |
| `scout` | `scout` | investigates and reports | never held |
| `planner` | `planner` | writes a plan or a design | never held |
| `reviewer` | `reader` | reads each section, says what it means, and points out where the argument became hard to follow; does not edit | never held |
| `reviewer` | `reviewer`, `media-tester`, `visual-tester`, `adversarial-reviewer` | reviews a change, checks the UI, or watches and listens to recordings (`media-tester`) | never held |

**Kinds of tower run** (what wakes a tower; the rules are in [Local runs](#local-runs), [The boss conversation](#the-boss-conversation), and [Ally runs](#ally-runs))

| Run | Woken by | What it is |
|---|---|---|
| event run | an event from a session, such as a main's `blocked` `call_tower`, a heads-up that clashes, or the done report of a main the tower opened | a fresh pi in the standing pane; ends with `tower_done` and a handoff note |
| boss conversation | the boss's words (the page's composer, the standing pane, `/boss tower`) | the run that resumes the boss's last session |
| ally run | a Straw Link message from a teammate's device | a fresh pi in a pane beside the standing pane, at the sender's trust level |

</details>

**Where to read**

| You want to know | Read |
|---|---|
| who joins, who is promoted, when a tower opens | [How it works](#how-it-works) |
| what a tower knows, how towers talk, what the head tower does | [The tower's digest](#the-towers-digest), [Talking between towers](#talking-between-towers), [The head tower](#the-head-tower) |
| teammates' computers and unattended boxes | [Straw Link](#straw-link-towers-across-computers-the-link-holder), [Straw Link operate](#straw-link-operate-an-attended-computer-drives-an-unattended-box) |
| the work board and auto mode | [The work board](#the-work-board), [Auto mode](#auto-mode) |
| opening and closing mains, the settings check | [Opening a main](#opening-a-main), [The settings check](#before-pi-starts-in-a-folder-the-settings-check), [Closing an opened main](#closing-an-opened-main) |
| merging many branches safely | [Merge train](#merge-train) |
| the dashboard, and subagents that lost their launcher | [Tower dashboard](#tower-dashboard), [Orphaned subagents](#orphaned-subagents) |
| the browser page: map, comms, alerts, phone, Zen; making a theme | [Browser view](#browser-view), [Themes](#themes) |
| Herdr's sidebar, worktree cleanup, process cleanup | [Sidebar net view](#sidebar-net-view), [Worktree reaper](#worktree-reaper), [Process hygiene and slots](#process-hygiene-and-slots) |
| the background server, tower runs, the standing pane, memory, ally runs | [The sb server](#the-sb-server) |
| a command, a file it writes, Windows, developing | [Tools](#tools), [What it writes](#what-it-writes), [From a shell](#from-a-shell), [Windows](#windows), [Development](#development) |

## How it works

Joining is automatic; the chain of command is earned.

In short:

- Every pi in Herdr joins its tab's net as a **chatter** by itself.
- A chatter becomes the tab's one **main agent** by promotion; an agent never takes over an existing main.
- A **tower** opens for the workspace when agents start to collide, and mains and the tower go together.
- **Subagents** and sessions in a sub workspace never join: their launcher, or their parent workspace, speaks for them.

```mermaid
stateDiagram-v2
    [*] --> chatter: pi starts in Herdr
    chatter --> main: boss_promote, a first subagent call, or /boss
    main --> [*]: the session ends
```

The numbered rules below are the whole behavior.

<details>
<summary>Details</summary>

1. Every joinable pi in Herdr joins its tab's net at session start as a **chatter**: no reminder, no question. It does not join outside Herdr, as a subagent (`PI_SUBAGENT_ID`, its parent represents it), in a sub workspace (below), or as the tower itself. Its pane token, message headers, and the GUI's wire still name the role `member` (`sb_role`, `role=member`), as earlier versions wrote and read it.
2. A chatter becomes its tab's **main agent** by promotion. The agent calls `boss_promote` when its work grows (several steps, dispatching workers, more than one app); the chatter prompt says so. A chatter that calls Straw Boss's `subagent` or `subagent_resume` tool without promoting is promoted automatically, before the subagent starts or resumes. So is a chatter whose `todo` call creates its first todo (`create`, one or a batch, `import`, a move file included, or a `flow` expansion that is no dry run), after the call, as `boss_promote` would promote it; that call's result tells it once that it is now the tab's main and of which kind. In a tab that has a main, the todo stands, nothing is promoted, and the result tells the chatter once who the main is. A child, a tower, a train, a tower run, and a teammate's turn never promote this way. A chatter gets none of the reminders sb sends a main: no idle nudge, no owed-reply reminder, and no stale or capacity notice of the capacity watch, which reads mains and trains only. A join that failed at startup retries on the tab the pane is in now.
   At the start of each run, sb offers `boss_promote` only to a chatter whose current tab has neither a main nor a train.
   If a chatter moves after joining, sb checks the pane's current tab again before promotion, including on the first todo and on `/boss`.
   A main on the destination tab blocks automatic promotion and `boss_promote`; a train there also blocks `/boss`.
   If the lookup fails, sb sends no claim to the old tab.
   At startup, sb retries the lookup on the join schedule without repeating the join or asking for the opener's one-time token again.
3. A tab has one main. An agent never takes over an existing one: while the tab's main is live, `boss_promote` is refused with a message and the automatic promotion is skipped. The chatter may still dispatch its own subagents, but its prompt tells it to first tell the main with `call_peer` (`to: main`) what it will do and which resources it will use. sb finds the tab's main at the call, from the broker's record, so a message after a handover reaches the successor. The same tool reaches the other peers sb can name at the call: `sender` (the session whose intercom message is newest on the caller's branch), `caller` (a successor's old main until it took over, else the session the opener's mark names; a tower for an integrator the tower opened; refused for a teammate's device and for a session nobody opened), `main` with `of` (another live main by exact name, session ID from `board_read` or a unique prefix of at least eight characters, todo item key `t_…` or `<session8>#<id>`, tab id or label; none or several matches are refused with up to five candidates), and `integrator` (the one live integrator of the checkout's project, as the door finds it; none or several are refused) `releaser` (the live main holding that project's release duty), or `lead` (the live main holding that project's lead seat; with none, the refusal names `call_tower`). Any target whose role record says it handed over is reached at its successor, the three project roles included. A chatter, a main of any kind, and a train have the tool in their active set; a tower answers with `tower_send` and `tower_reply`, and a subagent has no sb tools. Raw intercom stays for sessions outside the sb net and for diagnostics.
4. A main never demotes. When its session ends, the tab has no main until a chatter promotes (the chatters' prompt then offers promotion). `/boss` is the user's manual takeover: it makes this session the tab's main even when another is.
5. A main has a **kind**: `coordinator` (the default: it plans and dispatches), `integrator` (a project's merge trains), `releaser` (customer deployments), or `standing` (one system or machine, no end). The kind is the prompt the main runs: `main.md`, plus `integrator.md` for an integrator; a releaser runs `releaser.md` alone, and a standing main runs `standing.md` alone, which holds what every standing turn needs and none of `main.md`'s dispatch and done rules (2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md)); the project lead gets `lead.md` after it, for as long as it holds the seat. A coordinator and an integrator read the dispatch bindings from `planning.md`: split work by owning app, a todo before each worker, `blockedBy` for dependent tasks, worktrees for parallel writers, workers in parallel (on an unattended device within its capacity budget). A plan's graph in the todo's `graph` field (pi-todo-ledger 0.4.0; a legacy `metadata.graph` still counts) (`single-loop`, `fan-out/fan-in`, `orchestrator-worker`; read by `planGraph`, the newest open one wins) labels the page; no prompt follows it (0.83.0, [lite-main spec](specs/2026-11-23-lite-main.md)). A coordinator or standing main whose `todo` create leaves open todos and none names a graph gets planning.md §2, condensed, on that result (0.101.0, [plan-graph spec](specs/2026-11-26-plan-graph-jit.md)).

   Dispatch needs no plan and has no count limit. At red, a `worker` may have to queue; a `writer` queues only for memory pressure. On an unattended device with `capacity.budget` set, the device's points gate both ([Device capacity](#device-capacity), Admission); scouts, planners, reviewers, other roles, and `subagent_resume` are never held. The main changes its kind with `boss_duty` (a reason, one line; the new kind's prompt reaches it as a steer, and the section stays; it writes a `straw-boss` entry `{ duty, dutyFrom, dutyWhy, dutyAt }`, notes the tower's digest, and shows on the page).
   A standing main takes its project's **lead seat** with `boss_duty` `lead: true`, and gives it up with `lead: false` or any other kind (`src/lead.ts`, `src/seat.ts`, [lead spec](specs/2026-12-23-lead.md)). A project has one lead at most, and a project without one works as it always did. sb shows the boss one confirm, which auto mode never answers; a no, or no answer in 10 minutes, changes nothing. The seat needs no merge train: without an `apps.json` the project is the name of the repository's folder, and a submodule's folder belongs to the project around it. It is a lock under `<state dir>/leads/<project>`, freed when the main ends, crashes, changes kind or loses its tab. A reload, a Herdr restore, a revive or `boss_rotate` takes it again without asking, unless another main took it meanwhile; `boss_handover` passes it to the successor. The lead may open coordinators for this project. Merges, deploys, acceptance and access to data need the boss's words as before. `board_read` marks the lead with `lead: true` on its row, and the page after its kind word.
   **Wrap-up with a lead.** On its minute scan the server groups local coordinators that have been idle for 30 minutes: **done** (no open todos) or **waiting** (every open todo waits on a person, link or time).
   **Left open** lists mains whose panes remain after handover or wrap.
   The lead gets one list when a main enters a group, at most once per half hour; an entry that leaves before the next notice drops out.
   A coordinator with ready work keeps its usual nudge. For done and waiting mains, sb waits two more hours and nudges once if the lead has not written, or sooner if the lead leaves.
   The lead can give a main more work, leave it open or request a wrap. It brings the boss one list of what remains.
   A request lasts 30 minutes or until new work arrives, whichever comes first. It never overrides the boss's “not now”: that main stays off the list until it works again.
   A message from the lead alone does not count as work. A plain chat stays out of this process until it enters sb's workflow.
   The main checks its own branch of the session: no open todos, running work, queued messages or launches, pending questions to the boss, replies owed or pool obligations, and a fresh `todo:branches` answer with every bound branch merged or gone.
   No answer or an unreadable branch means no shortcut. The usual refusals and approval rules still apply.

   **When the lead steps down**, `boss_duty` takes `to`, one local coordinator's session ID, and `reason`, the handoff note.
   The lead names the main that can best take the remaining work. If none fits, it can open one first.
   sb lists the candidates and what the lead holds, saves a recovery record, moves open todos through `todo:move` and `todo:import`, passes claims, pending offers and replies, and lists outstanding boss decisions for the receiver.
   A local one-time post the lead has not placed goes to the same coordinator for the usual 15 minutes. Work already directed to another main stays there.
   The receiver remains a coordinator. Other mains keep their work. The integrator and releaser get a notice, and `call_peer` to `lead` names the receiver while the project has no lead.
   If nobody was named, the boss closes the lead, or delivery fails, sb asks the tower to place what remains with one coordinator. After a move, only the named destination can import it; the tower gets the recovery path under `<state dir>/factory-exits/` and the move path if available.
   Completed todos move too if leaving them behind would break a dependency. If the lead restarts during delivery, it recovers the same move for the original receiver. A receipt prevents a second delivery.
   A forced close never waits beyond the usual close-out timeout. A restart alone does not end the seat; `boss_handover` passes it on.

   On a local turn, `boss_duty` with `standing` and `boss_rename` by a standing main warn if another live standing main in the same workspace has the same session name (folded as the link-wait router folds it: case, and runs of whitespace), because a link wait that names that session as its owner matches both and so goes to every standing main instead of to one.

   A main that has declared none and is named `integ <project>` (at start, or at any rename: `boss_rename`, `/name`, another extension), or holds `train` todos, is migrated to `integrator` once, with the entry `migrated: name` or `migrated: train todos`. A declared kind is never migrated. Each `/reload`, `/new`, `/resume`, and `/fork` reads the integration switch again, and with integration off a saved integrator or releaser runs as a coordinator and publishes `coordinator`. The page shows the kind word (協調者, 整合員, 發布者, 值守 / coordinator, integrator, releaser, on watch) the same in every theme, with the plan's graph after it (單一迴圈, 分支匯流, 多工編排 / single loop, fan-out, orchestrated), and a switch is an event on the timeline.
5. The workspace tower opens when agents start to collide: a chatter dispatches a subagent (it promotes itself first, and a promotion opens the tower), the workspace has two joined sessions while another workspace already has a live tower, or `/boss tower` asks for it. Mains and the tower go together. The owner of each tab channel (its earliest session) checks when Herdr reports an event that can change the answer (`workspace.metadata_updated` for any workspace, `pane.closed` and `pane.agent_detected` in its own, over one `events.subscribe` connection per session), when the tab channel's owner changes or a session leaves it, and once every 4 minutes for what no event reports (a tower that crashed); a chatter that joins checks the two-session rule once.

   A check that must wait out a grace sets one timer for it instead of polling: under a live tower a tab with no live main promotes it; with no tower, every main is turned back into a chatter, at once when the tower quit (`sb_tower_quit=<members it left>` on the workspace; the two-session rule then waits until the workspace has more joined sessions than that, so a tower closed on purpose stays closed, while a subagent or `/boss tower` opens it any time) or after 15 s otherwise (a `/reload` comes back within that), except a main younger than 60 s, whose tower may still be opening. A demoted main keeps its subagents; subagents never promote.

   A tower dispatches no subagents: its `subagent` and `subagent_resume` calls are blocked with a pointer to `boss_open_main`, so nothing outlives it with no one to take the result. A tower that quits closes its own pane (an emptied tab closes with it); a reload, `/new`, resume or fork keeps it. The tower stays open when mains leave.
6. A promoted session keeps the subagents it launched: the dashboard and the browser view link subagents through the launcher's session file, not through its role, so they count under it as main with no re-registration.
7. A **sub workspace** is treated like a subagent too. `herdr worktree create` opens a linked git worktree as its own workspace (`worktree.is_linked_worktree: true`); its parent is the workspace with the same `repo_key` that is not linked. Sessions there never join, `/boss` is refused, and they receive only scope `all` broadcasts. A sub workspace never gets a tower: `call_tower` from it, or aimed at it, goes to the parent workspace's tower (opened there on demand), and fails with a clear error when no parent workspace is open.
8. **A start that cannot place itself or join is not final.** The start asks Herdr where the session runs (`pane current`, the workspace list) in the background before it joins, and counts as barred while it waits. Only a definitive answer (a head workspace, a sub workspace) bars for good. A call that failed (a Herdr that takes seconds under load) leaves the session unplaced: one warning tells the boss, and the check is asked again after 1 s, 2 s, 5 s, then every 15 s (`joinRetryMs`; timers are unref'd, and only the start in progress owns the timer: a shutdown or a newer session start ends it, and what an ended start still has in flight tells nothing, arms nothing, and joins nothing).

   `/boss` and a `subagent` or `subagent_resume` call do not wait for the timer: they ask again at once, or share the ask in flight, before they are refused. A join that failed at start for a reason waiting can mend (intercom not connected within 15 s, no owner elected, or the pane look failing before any channel exists) is retried by the same timers, besides the channel's `connection` and `owner` events; one that waiting cannot mend (pi-intercom not loaded, a tab id too long for a namespace, a broker without `extension-bus-v1`) is told once and not retried, and `/boss` tries it again when the boss asks.

   The check's warning, the join's error, and the warning about a pane without `terminal_id` are each told once per start. The answer that frees the session starts the normal start once (join, restore watch, opener and restore handling, never two joins); what the role record says (a main a Herdr restore resumed, its opener, the record of a pi started in a quit main's shell) is read once, at the first attempt, so a retry does not take for a restore's the record the session wrote itself while it waited. One info line tells the boss it joined after retries.

| Role | Who | Gets |
|---|---|---|
| main agent | the chatter that promotes first in a tab, or the `/boss` taker-over | a short prompt: split work by app, a todo before each worker, workers in parallel, brief workers, check results, ask the boss before merging or deploying |
| chatter | every other joined session | a short prompt: with a main in the tab, tell it before dispatching subagents; without one, promote when the work grows |
| tower | one per workspace, in its own tab labelled with the Nerd Font radio tower glyph (U+F043B) | a prompt for coordinating agents and repairing coordination friction, and for opening a main when no session owns a request; it never asks the user |

**The role section stays put.** After each session start (`startup`, `/new`, `/resume`, `/fork`, or `/reload`), Straw Boss renders the `straw-boss` system section on the first turn that has a role and the tab and workspace labels its prompt needs.
Turns without a role start without the section; while labels are pending, a known role arrives as a steer using the labels available at the time.
If labels are still missing 10 seconds after the first turn that waited for them, the next turn with a role pins the section anyway, marking missing labels as `none yet`.
Changing this text can force a provider to read the whole conversation again without the cache.
The section keeps its first tab and workspace labels; `board_read` (section `towers`) shows the current labels, the tower, and each tab's main.
Nothing rewrites the section within that session, not even a kind change through `boss_duty` (it did until 0.82.x).

A plan's graph is in no prompt, and setting, changing, or clearing it sends nothing; only a plan with none gets planning.md's rule on its `todo` result (`src/planhint.ts`), once, and once more after its open todos named a graph and then none again.
A role change, a kind change (`boss_duty`), or an automatic kind migration sends the whole new role prompt as a steer.
A queued steer counts as told when pi delivers it; if pi drops it, the next run sends the update again.
A steer pi stores while idle counts as told when sent.
If queued updates arrive out of order, Straw Boss sends the full current instructions.

When it first renders the section, Straw Boss checks the branch's last role steer, ignoring tower digests.
A signed, non-provisional whole steer that matches the new section needs no replacement, even if it was summarized away; a conflicting or unverified steer gets a correction.
Compaction keeps the system section, so Straw Boss sends nothing if the current role instructions are already there and no update is outstanding; after a `/tree` move it still corrects the branch. In the TUI a role steer takes one line; the expand-tools shortcut shows the full text the model receives.
It steers them into a retried turn, stores them without starting a turn if the current turn ends at compaction, or sends them at the next run's start if no run is active.
None of these paths rewrites the system section.

With integration on or off, coordinators and standing mains work open tickets and todos instead of polling Linear for more.
The prompt sets a ceiling of one routine list refresh every four hours, not a schedule or a runtime limit.
If Linear rate-limits a refresh, skip it without retrying immediately.
A main may look up one specific ticket for a named wait; required claims, transitions, handoffs and checks the boss requests still apply.

A coordinator or standing main runs `coordinating` and reads `prompts/planning.md` for sb's todo fields and dispatch tools. If the skill is missing, sb warns once and dispatch still works. A planner uses the same skill but stops after the plan and checkpoints; scouts use `investigating`, reviewers use `inspecting`, and a worker follows the entry skill in its brief. The main names a coordination graph for the page: single-loop (one task, carried by itself or one subagent) needs only one todo. For fan-out/fan-in and orchestrator-worker it writes the plan as pi `todo` items: one per task, its `owner` the subagent (or `self`), `blockedBy` for the tasks it depends on (which leaves the rest parallel; on an unattended device within its capacity budget), and `check` for its commands and verdicts. Following anchorloop's Delegation rule, the main places a checkpoint wherever two or more contributors join, before each merge, deploy, publish or handoff and at each Review trigger. When integration is enabled, the planning prompt names sending a car slip as a handoff. Each checkpoint gets one todo blocked by its contributors. Its own check runs on the joined tree; it may reuse contributors' green runs recorded by SHA and tied to that tree. A child's report alone does not complete the checkpoint.

The anchors are testing, pseudo-human, human, and adversarial-review, each the lightest check that can fail before the change. The main dispatches without asking the boss to confirm the plan; it asks the boss only for decisions the plan cannot settle, before the task they block: a requirement that is unclear or contradicts the architecture, and an authorization such as a merge to a shared branch or a deploy. The browser view shows the todos as the plan's progress.

The tower is opened by a main, by `/boss tower` from any session, or by the rule above (`call_tower` from a chatter opens nothing), without taking focus, and answers through intercom. Its tab is moved to the first position of the workspace right after it is created (or adopted), through Herdr's socket API (`tab.move`, no focus change); a failed move is reported as a warning and ignored. A tower tab is recognised by the `sb_role=tower` pane token that only Straw Boss writes, never by its label, because a pi-herdr-agents subagent can be named `tower`.

A tab that lost its token because its tower quit is still adopted when its label is exactly the radio tower glyph (U+F043B), it holds a single pane, and no agent runs in that pane (a shell prompt): the next opening starts pi there instead of creating a second tower tab, marks the pane again, and moves the tab first. When several such leftover tabs exist, one is reused and the other shell-only ones are closed by their one pane, never by a tab close (Herdr closes the emptied tab). A tab labelled only `tower`, or one whose pane runs an agent, is never adopted or typed into.

When a tower quits (pi's `session_shutdown` with reason `quit`; a reload, `/new`, resume or fork keeps the tab), it clears its tokens and, once pi has exited, closes its own pane; Herdr closes the tab with its last pane, and other panes in the tab stay. If two towers ever race in one workspace, the live token holder wins, otherwise the lower tab id, and the other closes its own pane, never its tab.

Towers of different workspaces reach each other with `tower_list` and `tower_send` ([Talking between towers](#talking-between-towers)), or with `call_tower` from any session; the **head tower** is a tower of its own, in a workspace of its own, that the boss talks to and that forwards his work to these towers ([The head tower](#the-head-tower)).

</details>

### The tower's digest

A tower learns what changed in its workspace without asking. Each session in the workspace's net writes one line when it joins (`a1 joined tab billing`), when its `subagent` or `subagent_resume` call returns without an error (`PROJ-123 export started subagent lint-sweep (worker)`), and when it calls `boss_rename` (`a1 renamed itself "PROJ-123 export" (tab billing)`). Each line starts with the local time (`HH:MM`). At the start of each run the tower reads the lines, oldest first, as a `Since your last run:` message and clears them, so it reads each line once. A chatter's or main's run never reads them.

<details>
<summary>Details</summary>

The lines live in Herdr's memory as workspace tokens (`sbd_<time>`, one line each), written under their own source, `straw-boss-digest`, without the TTL of Straw Boss's role tokens, so they wait however long the tower is idle. Herdr keeps at most 32 tokens on a workspace, changes at most 16 per report, and cuts a value to 80 characters without its newlines: the digest keeps the newest 20 lines, a note that finds 20 drops the oldest in the same report, and a line is cut to 80 characters. A new Herdr server starts without them, as it does without every other token; the role tokens are written again, the digest is not.

A line that cannot be written is dropped without failing the join, the launch, or the rename. The sb server writes `head tower opened` and `head tower closed` in the digest of every tower workspace when the head tower starts or ends ([The head tower](#the-head-tower)).

</details>

### Talking between towers

Towers coordinate with each other directly, with two tools only a tower has, and every message the net carries for a session tells its reader who sent it.

<details>
<summary>Details</summary>

**The header.** The code writes a line before the text of every `call_tower`, `boss_broadcast`, `tower_send`, and handoff message (never the model, so a name or a message cannot change it):

```text
[straw net from=<name> id=<session id> role=<tower|main|member|session> [head=yes] workspace=<label> kind=<call_tower|broadcast|tower_send|handoff> scope=<scope> to=<recipients> reply=<expected|none> [why=<milestone|shared|blocked|unspecified>] [waits-on=<device short> waits-owner=<name> waits-what=<what>] [ask=H<n>] [relay=boss:<event id>] [in-reply-to=H<n>]] <message>
```

`role` is the sender's role as its pane's `sb_role` token publishes it (`session` for a pi that did not join the net, which only a scope `all` broadcast reaches); `head=yes` marks the head tower and nobody else (`role` stays `tower`, so readers that know four roles keep working). `ask=` and `relay=` are on the head tower's forwards only, and `in-reply-to=` on a workspace tower's answer to one ([Forwarding and answers](#the-head-tower)). `scope` is `tab`, `workspace`, `towers`, or `all` for a broadcast and a `tower_send` to all, `tower` for a message to one tower, and `main` for a handoff.

`to` names every recipient as `<name> (<role> of <workspace>)`, `head tower` for the head tower, separated by `;`, at most 20 and then `+N more`: all recipients read the same line, so a tower that gets a message knows who else got it and does not send it on to them. `reply=expected` means the sender waits for an answer; `none` means a notice. `why=` is on a `call_tower` header only: the reason the main calls, written by the code from a closed set (see [When a main calls the tower](#when-a-main-calls-the-tower)), so the tower reads it from the line and not from the message. `waits-on=` is on a `blocked` call that waits on a teammate's device (`call_tower` `waitsOn`, [Waits between devices](#waits-between-devices)), with `waits-cancel=yes` instead of the owner and what on the `milestone` that withdraws it.

Control characters and runs of whitespace in a name fold to one space, and a name with a space, quote, `]`, `=`, or `;` is written in double quotes with any quote inside it replaced by `'`.

**`tower_list`** (tower only) reads the net once and answers, for every workspace that is not a sub workspace: its id and label, `head`, `self`, `reach` (`tower`, `main`, `member`, or `none`: who a message for it reaches, see below), the sessions it reaches with their state (the same mark as the dashboard: `idle`, `working`, `waiting`), and its tabs with the label, the main's name and its kind (`kind`, from the main's `sb_duty`; null for a tab with no main), and the chatters' names; `board_read`'s section `towers` gives each tab's `kind` beside its main the same way. A main names itself with `boss_rename` for its current work, and the tab takes that name, so the tabs say what the workspace is working on. The answer is JSON, as `board_read` is.

**`tower_send`** (tower only) takes a message, an optional `workspace` (id or exact label; a sub workspace goes to its parent workspace), and `reply` (default false). With no workspace it goes to every other tower. It never opens a tower. In a head tower run it takes only `workspace`, and the server opens that workspace's tower when it has none ([Forwarding and answers](#the-head-tower)); a workspace tower answers the head tower with `head: true` and `inReplyTo` (an ask id). A `workspace` that names the head tower (its workspace's id or label, or its session id `sb-head`) is refused with "use head: true", since the head is no workspace's tower.

</details>

#### Workspaces without a tower

A workspace without a live tower (no `tower` token, or the session is not on the net) is reached through its main agents, else its chatters: the sessions of the workspace that joined the net, the tower's own session excluded. Both `tower_send` and `boss_broadcast` with scope `towers` do this, and the result labels each such recipient, as in `kb-main: sent [no tower in 知識庫: main]`. A workspace with no tower and no joined session is skipped (`tower_send` to it alone is an error that says so).

<details>
<summary>Details</summary>

The sender's own workspace never answers for a tower: a session never reaches itself, and a main in a workspace without a tower does not reach its sibling mains by scope `towers`; the tower of its own workspace, when there is one, is a recipient. Sub workspaces keep their rules (they have no tower and their sessions receive only scope `all`).

**`boss_broadcast`** with scope `towers` stays for sessions that are not towers, under the same header. `call_tower` has an optional `reply` too, default true (the tower answers); a notice sets it to false. It also takes `why`, which pi's tool requires ([When a main calls the tower](#when-a-main-calls-the-tower)).

</details>

### The head tower

The **head tower** is a tower that belongs to no project. The boss talks to it, in one long conversation, and it decides which workspace owns each instruction and hands it to that workspace's tower. It does no work of its own. The design is `docs/specs/2026-11-04-head-tower.md`.

How an instruction travels:

```mermaid
sequenceDiagram
    actor B as You
    participant H as Head tower
    participant T as Workspace tower
    participant M as Main agent
    B->>H: instruction
    H->>T: tower_send (the server opens the tower if there is none)
    T->>M: hands it over, or opens a main
    M-->>T: milestone (call_tower)
    T-->>H: answer (head: true)
    H-->>B: one line
```

#### Its workspace

The sb server makes it the first time the head tower is needed (the boss's first message from any channel, or `/boss head`), in the folder `<pi agent dir>/straw-boss-head/`. A fresh install shows nothing new in Herdr until the boss writes to it. The workspace is labelled `主塔台` when [sb's language](#language) is Traditional Chinese and `Head tower` otherwise, its tab carries the crown glyph (U+F01A5), and its pane holds the standing pane of a tower, marked `sb_role=head` and sorted first (`000`). It is known by its record and its `sb_head` token, never by its label, so a workspace of the boss's with the same label is not taken for it.

<details>
<summary>Details</summary>

Closing its tab or workspace in Herdr, or `/boss head close`, ends the service as for a tower; the conversation, its memory, and its asks are kept, and the next message makes the workspace again and resumes. With `towerRuns` off there is no head tower, and every channel says so. Its state is `<state dir>/head/`: the service record, the queue, `boss-session.json`, `chapters.json`, `asks.json`, and `memory.json`.

</details>

#### Its runs and conversation

It is a tower service of its own kind with the tower's machinery (standing pane, wake, claim, crash rules). Every run resumes the one pi session, whether the boss's message or a tower's answer woke it, under the boss conversation's limits (the 10-minute wrap-up after his silence, the 4-hour cap). There is no age limit: a session past 8 MB, and **New conversation** or `/new`, start a new **chapter** whose brief carries the last handoff note and the last lines between the boss and the head. The GUI pages the history across chapters, with a divider where one ends. The model is `headModel`, else `towerModel`. Its brief lists the workspaces now (each tower's state, each main and what it is doing), the open asks, its memory, and its limits, and it reaches the run as a message: the run's system section holds only who the head is and its tools, the same bytes for every run, so the conversation a run resumes is read from the cache.

<details>
<summary>Details</summary>

**The brief as a message.** The run says `liveBrief` at its claim, and the server answers the brief in two texts (`buildHeadSplit`, `src/server/headbrief.ts`). `brief` goes into the run's `straw-boss` section behind `prompts/head-run.md`: who the head is, how its brief reaches it, and its tools. `live` is the rest (the chapter and who woke the run, the workspaces now, the open asks, the memory, the last handoff note, the limits), and the run gives it to the model as a `straw-tower` message whose first line is `[brief from the sb server]`, at the start of the first turn that has not had that text; the message is kept in the session and shown neither in the pane nor on the head page. A live run is given a newer one (a `live` beside the `brief` in the poll's answer) when its memory, the auto mode, or the last note moved, and none for an ask it opened or an answer to one, which reaches it as an event. A main that changes state moves no brief: `tower_list` and `board_read` have the states as they are. After a compaction or `/tree` move the run gives the session its brief again. A pi of an older build says nothing at its claim and gets the whole brief in `brief`. When an older server sends only that one text, the current run delivers it as a message instead of putting it in the section.

**Its tools and who may reach it.** `read`, `grep`, `find`, `ls`, `tower_list`, `board_read`, `tower_send`, `tower_memory`, `tower_done`, and `boss_server`: no shell, no edits, no `boss_open_main`, no `call_tower`, and no Straw Link (`tower_send` with `device` is refused). Before anything is queued the server's gate lets in only the boss's own words (the GUI, `/boss head`, the standing pane's prompt) and an answer to one of its open asks; a broadcast, a main's message, or an answer with no open ask gets a receipt and wakes nothing.

</details>

#### Forwarding and answers

`tower_send` goes to one workspace's tower (an id or exact label; a sub workspace goes to its parent). A workspace with no tower gets one first (its tab and standing pane), then the message. Each forward opens an ask `H<n>` that stays open for 24 hours after its last forward or answer, with at most 40 open.

<details>
<summary>Details</summary>

An ask also carries `group`, the id of the first ask of its broadcast, which the GUI page folds into one row: asks with the same `relay` are one broadcast (the head words its message to each tower, so the first lines differ); an ask with no `relay` joins the newest earlier one without a `relay` that has the same first line and is under 60 seconds before it. A file from before `group` is grouped the same way when read.

The header carries `ask=H<n>` and, only when the turn was started by the boss's own message that the server delivered to this run, `relay=boss:<event id>`; a tower reads `head=yes relay=boss` as the boss's instruction routed through the head, and a `head=yes` message without `relay` as the head's own note. The tower answers with `tower_send({ head: true, inReplyTo: "H12", message })`, the server writes `in-reply-to=H12`, holds the answer up to 30 seconds with others, and wakes the head, which tells the boss in a line. When it needs his decision it asks in plain words and records a wait for him in its memory.

</details>

#### The head page

The GUI page is the conversation and its composer: End, New, and Close sit above the composer, the asks are one card per broadcast (its parts, then `2h ago · 1/4 handled`; each tower's state and newest answer unfold, and an order a later one corrects folds under it; groups quiet for a day fold into "Older"; [spec](specs/2026-11-07-head-log-cards.md)), a wait for the boss disappears at its `due` or after 24 hours, whichever comes first (on both tiers the server leaves it out of the rows and footer count, keeps it in memory for up to 7 days, and asks the tower to resolve it without asking again), the memory footer shows only for a standing instruction, a decision, or a pending proposal, and the head's tool calls and the sb server's notices are not drawn on this page (Zen's history of the head still draws them). Design: [docs/specs/2026-11-06-head-page-minimal.md](specs/2026-11-06-head-page-minimal.md).

<details>
<summary>Details</summary>

**Where the boss meets it.** The GUI page and Zen strip ([Browser view](#browser-view)), `/boss head [status | leave | new | close | <message>]` in any pi session (a bare one makes the workspace and focuses its tab), `/boss memory -w head`, the head's standing pane (Enter talks to the same conversation), Herdr's net view (the head workspace first), and `status`'s `head`. The head workspace is no base: it is not a target of `tower_send` or `boss_broadcast`, and a pi typed into it by hand joins no net.

</details>

### Straw Link: towers across computers (the link holder)

```mermaid
flowchart TD
    t["tower_send with device"] --> h["The link holder<br/>in the sb server"]
    h --> r["The relay"]
    r --> o["The other device's holder"]
    o --> i["Inbox, up to 7 days"]
    i --> a["An ally run, or the tower<br/>takes it when idle"]
```

Design: [docs/specs/2026-10-25-straw-link.md](specs/2026-10-25-straw-link.md). This is what the code does so far (the holder, delivery, the tools, remote turns, and the GUI's team settings); joining over a tailnet is a later step. Unattended devices (the policy, `join.txt`, dialogs, the tower they open, `unit-status` and notices) are the paragraph **Unattended devices** below, and [their setup](unattended-device.md). A computer with no team set up (nothing under `link.teams` in `config.json`, no team file) runs none of it: no channel, no election, no files. The holder runs in the [sb server](#the-sb-server) (`src/link/service.ts`); a pi session only asks it.

#### Files

`<pi agent dir>/straw-boss/link/` (`PI_CODING_AGENT_DIR` aware, mode 700, files 600 where the OS has modes; paths are used as Unicode paths and never become a shell command): `device.json` (the keys, the label, and the next sequence number), `device.id`, `teams/<team>.json` (the roster copy, the team keys by epoch, the relay URL, the last event id, and the last sequence number taken from each sender), `inbox/<envelope id>.json`, `holder.json` with `holder.lock`, and `link.log` (one JSON line per dropped envelope, notice, or send). Every write goes through the lock; a write outside it throws. A lock whose process is gone, or that is older than 10 s, is taken over. The lock is made whole or not at all (its text goes into a file of its own, which is then linked under the lock's name; since 0.116.3): a process killed while it took the lock used to leave an empty `holder.lock`, which stood as one being written until it was 10 s old.

<details>
<summary>Details</summary>

A team file that is missing or damaged makes the team stop: nothing is taken and nothing is acknowledged, and the only way back is to join again, because a fresh file would forget which sequence numbers were already taken.

</details>

#### The link holder

It runs in the primary sb server (the server of the default Herdr; a secondary server holds no link, and a session on another Herdr is told so), and the server is its only candidate: no pi session or tower takes part in the election any more. The election is still its own, not the GUI's: `holder.json` (session id, version, PID, start time) names the server, whose id is `sb-server-<8 hex>`, and `holder.lock` guards it as before.

<details>
<summary>Details</summary>

The server ranks as a tower of its own version, so a session of the previous build, which is still a candidate there, can neither outrank it by build nor by role: it contests only a record that is vacant or whose process is gone, and the server takes the record back at its next look (every 2 s). The server starts the holder after it has connected to the broker and before it reports ready, waiting at most 3 s for the first look; a stop or restart removes the record first, so the next server takes it at its first look. A holder that finds the record names another process stops.

`status` shows the link's state (`inUse`, `holding`, `active`, and the last notices); the notices that a session used to see on its screen go to `server.log` (`link-notice`) and to `status`.

</details>

#### Requests from sessions

A session asks the holder over the server's control socket, one request per connection: `{cmd: "link", from: <the session's intercom id>, body: {op, …}}` answered by `{ok: true, answer: <the holder's answer>}`. The ops are the ones the channel carried (`send`, `list`, `board-read`, `confirm-request`, `confirms`, `answer-confirm`, `forget-confirm`, `gui`, `request-open`, `request-run`, `request-drop`) and `taken` (the tower says an inbox message is in its session). There is no 16 KiB limit and no chunking. `from` is self-reported, as pi-intercom's ids are; the GUI's requests are still taken only from the session `gui.json` names (and from the server itself once it hosts the GUI).

<details>
<summary>Details</summary>

A session finds the server through `server.json` and the `hello` secret; with no server running, or none holding the link yet, a request fails with "No link holder is running", and a server that is restarting says so. The channel `straw-boss/link` is kept for the previous build: the server answers a session of that build's chunked `req` with chunked `res`, takes its `taken`, and offers inbox messages to resident towers on it. Nothing the server loads imports pi-tui, `tools.ts`, `pairing.ts`, or the trust question (a test walks its imports).

**Receiving.** A stream resumes from the team file's last event id (the relay sends every envelope this device has not acknowledged on a new stream anyway). Each `tower` envelope is checked and decrypted under the lock, written to the inbox, and the sender's high-water mark moved in the same locked write; only then does the stream acknowledge it to the relay. A crash before the inbox write gets the envelope again and delivers it once; a crash after it and before the acknowledgement gets it again and the sequence guard drops the copy. A displaced holder (the record names another session) keeps the envelope for the next stream.

</details>

#### Delivery

A message goes only to a tower whose pane's cwd is inside the team's `project`: the one closest to the project root, then the first in Herdr's workspace order (a named `workspace` restricts it to that workspace's tower). Mains and chatters never receive one. The holder offers the inbox item to that tower over the intercom channel `straw-boss/link` (not owner-eligible; only a tower registers it now); a tower takes an offer only from the session `holder.json` names, the server.

<details>
<summary>Details</summary>

The tower keeps it until it is idle (`isIdle()` and no pending message, checked in the same tick), then sends it as a custom message of type `straw-link` with `triggerTurn`, under the header below, one message per tick, and tells the holder (`taken`, on the control socket), which removes it from the inbox. The session entry `straw-link-seen` remembers what a session took, so a restart does not take it twice.

With no such tower the message waits in the inbox for 7 days (an attended computer first wakes the tower of a workspace it already has for a teammate's message, 0.61.1, and the notices below appear only when that did not work), with one pi notice, and the Link button's notice (one per team, tower and state) says who sent how many messages, how long the oldest has waited, which workspace's tower or project they wait for, that they are not delivered yet, and the date the oldest is dropped; the sender's membership is checked again when a tower would get it.

When the tower is the sb server's (the default), nothing of this paragraph's offer-and-take happens: the server starts an ally run for the sender instead ([Ally runs](#ally-runs)); the offer over `straw-boss/link` is kept for towers that are still resident and for the reply to a main.

```text
[straw net from=<sender label> id=link:<sender device id> role=tower workspace=<label> remote=<device label> device=<short id> team=<project folder name> verified=yes kind=tower_send scope=tower to=… reply=<expected|none>] <message>
```

`from`, `workspace`, and `remote` are cut to the label character set (ASCII letters, digits, space, `.`, `_`, `-`; anything else becomes `_`) and 40 characters before they are quoted, and `id=` is always `link:` and the sender's device id, never a session id of this computer. `team=` is this computer's own name for the team, so it keeps its characters (cleaned, quoted, at most 80).

</details>

#### Sending

`tower_send` with `device` (a short id, an id, or a label; `workspace` then names a workspace label on that device) hands the message to the holder in the sb server over the control socket. The holder checks that the caller is a tower whose cwd is inside a team's project, resolves the device (a name that fits two devices, or this device, is an error that lists the candidates), reserves the next sequence number, builds and signs the envelope, and writes it to `link/outbox/` under one lock before the first post, then posts it in order with retries and answers once the relay has it or after 10 s with "queued".

<details>
<summary>Details</summary>

The file goes once the relay holds the envelope or refuses it for good (a refusal that comes after the answer is told to the boss), and the next holder of the computer posts what is left, first, in order. A 401 from the relay halts the team's posts for 60 s (a clock that was off), and a send meanwhile is refused with the reason. A team that forks, loses its team file, or refuses the stream (the device was removed) stays stopped, on disk too, until its team file is replaced by joining again.

A message may hold 192 KB; the inbox keeps at most 100 messages per sender and 500 in all, and the relay keeps the rest. `tower_list` adds `remote`: the teammates' devices from their last presence, with the workspaces and tab states they chose to share. A presence goes out every 30 s (`share: "status"` adds the bound workspaces and their tabs; `"presence"` only that the device is online) and a device with none for 90 s is offline.

**Remote turns** (`src/link/{turn,allow,gate,policy,hooks}.ts`; `hooks.ts` registers the pi hooks, `runtime.ts` wires it to the holder in the server). A run is a remote turn from the first `message_start` or `message_end` of a `straw-link` custom message until `agent_settled`, however the message got into it (a delivery, a steer into a run that began local); `agent_end`, a retry, a compaction, or a continuation does not end it, and a local message that joins leaves it as it is. Its level is the lowest of its remote senders'.

A sender's level is `reply` unless this computer names it: `link.trust` in `config.json` (device id to `reply`, `forward`, or `dispatch`), or, on a device whose `/etc/straw-link/policy.json` says `unattended` and passes the owner check (the file and its folder owned by another user, not symlinks, not writable by this user), that file's `trust` (`true` means `dispatch`) and `config.json`'s `link` section is ignored. A policy file that is there but fails the check refuses unattended mode: every sender stays at `reply` and the boss is told once. A message that names no sender this code put there is remote at `reply`.

</details>

What a tool call in a remote turn meets:

```mermaid
flowchart TD
    call["Tool call in a remote turn"] --> req{"link_request?"}
    req -->|"yes"| blocked["Blocked at every level"]
    req -->|"no"| path{"Names a credential path,<br/>such as ~/.ssh or .env?"}
    path -->|"yes"| refused["Refused outright"]
    path -->|"no"| level{"Sender's level"}
    level -->|"dispatch"| run["Runs"]
    level -->|"reply or forward"| allow{"On the read-only list,<br/>inside the project?"}
    allow -->|"yes"| run
    allow -->|"no"| gate["The boss confirms;<br/>at forward the sender's device can too"]
```

<details>
<summary>Details</summary>

- `link_request` is blocked at every level, `dispatch` included, with no dialog (the tool is the boss's alone, in a local turn).
- At `dispatch` nothing else is held. At `reply` and `forward` the `tool_call` hook allows by exact tool name: `read` of a file `git ls-files` lists in the bound project (after `realpath`, so a symlink out of the project is not); `grep`, `find`, and `ls` with every path inside the project, whose output the `tool_result` hook cuts to the lines and entries that belong to a tracked path (a line it cannot attribute, such as a notice, is dropped; the structured copy goes with the replaced content); `tower_list`, `board_read`, `todo` (the first two answer a remote turn only what its senders already receive: [The work board](#the-work-board)); and `tower_send` whose `device` is a sender of the run (id, short id, or label).

  Paths are read the way pi's own tools read them (a leading `@`, `~`, odd spaces). Any tool that names a path under `~/.pi`, `~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, the agent dir, the `link/` dir, or a file named `.env*`, `*.pem`, `*.key`, `id_*`, `*.p12` (as written or once resolved) is refused outright, not confirmed. Everything else opens the gate.
- **The gate** shows its own dialog through the dialog contract (owner `straw-link-gate`, prefix `straw-link:gate`, a gate keyed by `toolCallId`, so it is answerable from a page even in a parallel batch): the sender's label and short id, the tool, and its arguments in full (a call whose arguments are over 12 000 characters is refused). The terminal shows the same confirm; the first answer, from the terminal, from a page (this computer's or a paired device's), or at `forward` from the sender's device, ends the other two. Deny, no answer within 10 minutes, and the abort of the call all block it with "the boss declined a remote request"; the output of a call the boss allowed is not filtered.
- **`forward`**: the run's lowest-level sender's device also gets a `confirm-request` (dialog id, digest, tool, full arguments). Its holder keeps up to 20 for 10 minutes (`confirmRequests()`, `answerConfirm(dialogId, allow, digest?)`; the GUI route `link/confirm-answer` requires the digest of the request it showed, and the holder refuses another with "That request changed; look at it again", leaving the request open), and sends a `confirm-answer`. The asking holder takes an answer only from the device it asked, with the dialog's id and digest, once; any other is dropped and does not use the dialog up.
- **After the turn**, in a later local run the asking session keeps a verified teammate reply in full, labeled as the answer to its question. Other earlier `straw-link` messages show only a marker naming the device: a peer's request, not the boss's instruction; and a message the tower sends to a local session during a remote turn carries `origin=remote:<sender device id>` in its header. A reply to the sender already expects no answer unless the tower asks for one.

  Two limits are documented, not guarded: a compaction summary is written by the model from the whole conversation and pi's `session_before_compact` hook can only replace the whole compaction (it cannot hide messages from the summarizer), so a peer's text can survive in a summary unmarked; and a message sent through pi-intercom's own tool after a gate approval carries no `origin=` header, since only the tower's `tower_send` adds it.

**Unattended devices** (`src/link/{policy,joinfile,dialogs-out,unitstatus}.ts`, `src/server/opentower.ts`; setup in [unattended-device.md](unattended-device.md)). A device with `/etc/straw-link/policy.json` saying `unattended: true` takes its teams and trust from that file (`readEffectiveConfig`; `config.json`'s `link` section is ignored), and the sb server is its holder, with no boot pi session. A policy that fails the owner or write check, or whose `teams` is malformed, is `refused`: no holder runs and the reason is logged once (`policy-refused`).

The first look makes `device.json` and `device.id` even with no team, so an admin can pin an invite to the id, and the infra drops the invite in `link/join.txt` (a regular file of the device's own user at mode 600; any failed check deletes it): the holder reads it at start and on each tick, takes only an invite pinned to the device's id (a passing relay failure keeps the file and tries again later), joins with the relay from the invite (stored in the team file), project and share from the policy, and logs one outcome. A `dispatch` controller's message for a project with no tower makes the server open one (the paragraph below).

A question that waits in any session on the device (`select`, `confirm`, `ask_user_question`, never a `secret_drop`) goes to its controllers at `dispatch` as `dialog-open` (`DialogForwarder`): the first valid `dialog-answer` (same digest, answer id not seen, sender attended and at `dispatch` now) is carried to the session, and `dialog-close` ends the card on every controller. On a box shared by several devs a question is sent only to the controller that dispatched the unit that asked (the device of an ally run's own pane, or of the main an ally run opened, found by the `sb_opened_by=link:<device>` token on a pane of the dialog's tab) and to the team's roster admins; a unit nobody dispatched is the admins' alone, and an answer from another controller is refused (`dialog-answer-not-recipient`).

Notices follow the same scope (an ally run's end or refusal: its device and the admins; the tower's own run: the admins; a tower that would not open: the controller whose message asked for it). An admin is an admin of its own team: another team's admin is told nothing of a question that names a team. A question nobody can be told of (no admin attended at `dispatch`) stays open and leaves one `dialog-unrouted` line in `server.log`.

A main an ally run opened is ended when its device leaves the team or loses `dispatch` (`revoke.ts`): a main that cannot be found is forgotten only after two sweeps and with its pane gone from Herdr, otherwise the admins are told it still runs. See the [shared-box spec](specs/2026-11-05-link-shared-box.md). A forwarder pass runs every 15 s as well as on every hub change, so a controller that gained `dispatch` while a question was open gets it; an open question is sent again every ten minutes, a controller that lost `dispatch` is told it was withdrawn, a choice that only the device's own page may pick is not carried for a controller (`dialog-answer-here-only`), and an answer the session turned down leaves the question open and the card answerable again.

**Skipped git hooks.** On an unattended device an agent's `git commit`, `git push` or `git merge` may not skip the repository's hooks (`src/hookskip.ts`, `src/hookgrants.ts`; the boss's decisions of 2026-12-06): at pi's `tool_call`, a `bash` or `MonitorCreate` command is refused unless the boss granted that repository when such a call carries `--no-verify` (or a start of it git takes, such as `--no-veri`), `commit -n` (also in a short cluster such as `-nm`), `-c core.hooksPath=…` (or `--config-env`), `GIT_CONFIG_PARAMETERS` or a `GIT_CONFIG_KEY_<n>` naming core.hooksPath, or `HUSKY=0` (as an assignment, through `env`, or an `export` earlier in the command); so is a `git config` that sets `core.hooksPath` (a persistent skip; `--unset` and reads pass), and with `--global` or `--system` always, since no grant of one repository covers every repository on the box. `cherry-pick`, `rebase` and `am` are not checked, and `eval` or a `git -c alias.*` that runs another command is a known limit. The hook guard uses its own command splitter, with heredoc bodies removed as text, its wrappers dropped (`env`, `sudo`, `xargs` and the like), a `cd`, `env -C` and `git -C` followed, a `sh -c` script read again, and the value after an option such as `commit -m` read as a value (`git commit -m --no-verify` passes); the repository is its git common dir, found by reading `.git` files from the folder up (a worktree's `.git` file and its `commondir`) with no process spawned, so one grant covers every worktree of it. The boss grants at the box's pi terminal, directly or through Straw Link operate: `/boss hooks grant <repo|.> <hours> <reason>` (more than 0 and at most 168 hours), `/boss hooks revoke <id>`, and `/boss hooks` to list them; they live in `<state dir>/hookgrants.json` (`{id, repo, reason, until, at}`), which an agent may not `write` or `edit` there, nor name in a command. The refusal says why and names the grant command with the repository. Every pi in Herdr carries the guard, subagents and tower runs too, ahead of the heavy slots, so a refused call never waits for one; the boss's own `!` commands are no tool calls and pass. Only a policy that reads unattended turns it on: an attended computer, and one whose policy file is refused, are unchanged.

The controller's page draws each question as a card with the shared question panel (`gui/linkdialogs.ts`); a closed card stays two minutes and says how it ended ("answered by another controller" when the close carries only `by`), and a paired phone may answer. A controller is told the unit that asked, not the package that opened the dialog: the `owner` of a `dialog-open` is `main - <session name>`, `subagent - <name>`, `chatter - …` or `ally run - …` (a tower or an outside pi: its name alone; a name that begins with its role word is told as it is, so `main · trial11` is not `main - main · trial11`), scrubbed as a board label is (a path or a token is gone; the name is cut at 40 characters, so the whole label is at most 51) (`unitLabel` in `src/server/dispatcher.ts`).

Only the separator is chosen to be ASCII: the name keeps its Unicode, apostrophes and `…`. The card and the Link row show the label whole; the controller's notice runs it through `restrictOwner` (`src/link/text.ts`: the label character set of `restrictLabel`, letters, digits, space, `.`, `_`, `-`, plus the middle dot `·` of a tab's session name, cut at 40), so `main · trial11` reads the same in the notice, on the card and in the Link row, while `Mei's Mac` reads `Mei_s Mac` there and a name in CJK reads as underscores (0.60.2: the dot used to read `_` in the notice; a header's `restrictLabel` is unchanged); a unit with no name left, and a box older than 0.59.1, send the package (`rpiv`).

The same text is in the notice (`Straw Link: <box> asks a question (<unit>)`), in the Link button's row, in Zen's card, and in the 30-minute and oversize notices. In Zen the card is the whole page as soon as the snapshot carries it (title `<box label> asks you`, then the sentence, the questions, Send, Cancel and Maybe later), with no tap (the 3-second pause after a card the boss just answered is for a boss who is there to breathe: on a page that is not shown, a question that waits ends the pause at once, the card is drawn and the page reminds; on a shown page the pause is kept).

A page that is open when a question arrives draws the card from the snapshot the server pushes, with no reload. A forwarded question that waits and is not the card on the screen says why once in the page's console (`[sb] a question from <box> waits and is not on the Zen page: <reason>`).

In Standard and Geek it is a row in the header's Link button, and the box's base on the map (`<box> · <short id>`, the ally card) says `1 question waits for you: answer it here`: that button, and a click on a row of the card that waits, open the same question panel in place (`gui/allyasks.ts`, the shared panel of `gui/linkdialogs.ts` and the same answer path as the Link row and Zen, `gui/asks.ts`), and one answer closes the card everywhere.

While the panel is open the map's overview in the corner steps aside (the panel's Send answer and Cancel row sits at the foot of the window, where the overview is; `style.css`, `body:has(.ally-asks …) .minimap`), and it comes back when the panel closes. A controller that is in two teams of the box is told once: the box sends one `dialog-open` per device (the team it was told on stays while that team lists the device, else one where it is online), and the controller keeps one card per device and dialog id.

A forward that works used to leave no line anywhere; now the box's `server.log` has `dialog-forwarder` (`started` or `skipped`) at the start, `dialog-controllers` (count and known, at the first look and whenever either changes), `dialog-seen`, `dialog-sent` (per controller, queued in the outbox, not yet delivered) and `dialog-ended` for each question, and `dialog-pass-stuck` when a pass has not finished in a minute (it waits at `read`, `dispatcher`, `notice` or `post`; it is let go and the next look starts a new one; a close it had not posted is kept and posted by the next pass, five tries at most, and not at all once the card has expired at the controller; at most one pass let go is outstanding, so a call that never returns costs one pending pass, and a second stuck pass is left running with one `dialog-pass-hung` line), and the controller's `link.log` has `dialog-in` when one arrived; none holds a word of the question ([the lines](unattended-device.md#6-what-a-refusal-looks-like)).

</details>

#### Waits between devices

**Notified, but not claimed.** `told` means a main was notified; only `taken` records a claim.
After 24 hours at `told`, the raiser and the mains notified about the request each get one reminder, even across a restart.
The reminder neither assigns the work again nor creates a card.

**After rotation.** A `b:` handle names a session, not a display name.
The router follows a unique recorded handover to a live main in the same workspace, checking the original team and the authority of a controller that opened the main.
If the handle is unknown on arrival or the handover cannot be verified, the router keeps the wait for the next sweep instead of trying a namesake or a standing main.
If a main it already notified leaves without handing over, two sweeps confirming its absence send the wait to a standing main or, failing that, the boss’s list.

**A timeout after sending.** If the holder has not answered after 60 seconds, the request may still have gone through.
Do not resend it: check `board_read {only:"waits"}` and confirm with the teammate.
A marker in `link/uncertain/` blocks the same session from repeating the same answer, note, withdrawal or standing message, even after a restart.
It contains the operation and time, not the message; the error gives the start of its filename for manual reconciliation.
If the server restarts while sending a queued answer or note, it reports the uncertainty instead of sending that part again.

A main that waits on a teammate's device (a merge, a review, a credential, a login only someone there can do) says so with `call_tower` `why: blocked` and `waitsOn {device, owner?, what}`. Since 0.135.0 the sb server sends it by code ([spec](specs/2026-12-02-tower-direct.md), `src/server/towerdirect.ts`): the main's words go to the device as they came, with the wait, the raiser's ask, and the wait recorded under a digest of the message id, and the raiser hears where it went; a `waits-cancel=yes` call is recorded in the logbook as a milestone and wakes nothing. A run gets the call only when the device does not resolve, no link holder runs, or the send fails, with sb's note on the event. That run forwards the event with `tower_send` `waitsOn: {event}`, using the `[event id: …]` value on the first line: the code takes the device, owner, what, and the raiser from the event, binds the raiser's ask, and records the wait in the workspace's ledger (`tower/<ws>/linkwaits.json`), so no model retypes it and no `tower_done` closes it (the run's `tower_done` is refused while such an event is neither forwarded nor answered, unless its raiser is gone, withdrew it in the same run, or the ledger holds it already). On the device the wait goes to a wait router, never to an ally run; with no tower the server runs there, it is a tower message that found no tower (woken, opened, or told to the boss) or one for a resident tower. It tells the main the sender named, else the workspace's standing mains (kind `standing`, the counterpart of a teammate's unattended tower), and never every main or the tower; it puts a card on the boss's list only when there is no main to tell, or the told main is gone for two sweeps (then a standing main first). A told main holds the wait with no card at any age and asks the boss itself (`call_tower why=blocked`) when the decision is not its own. The card says what the device waits on, quotes an excerpt of its message as the teammate's words, names who was told, and says what done and decline each send back. Each step goes back to the sender, whose raiser hears it in a code-written line (`kind=link_wait_state`) that carries no word of the device's; who holds it there shows in `board_read`. Only `taken` and the end of the wait (the reply to its ask, or a closing state that comes without one) wake the raiser; where it went, `told`, and `carded` are notes it reads on its next turn (pi-intercom's `noWake`), since a wait to another device used to cost its raiser three or four turns (boss 2026-12-06).

<details>
<summary>Details</summary>

**The wire.** The wait rides in a sixth field of the encrypted `tower` plaintext (id, state, owner, what, the raiser's handle), written only to a device whose `caps` list `tower.wait`. To an older build it goes as a plain `tower` whose first line is `[waits on you: <what>]`, which that device's ally run can catch with `ally_escalate`, and the sender's ledger marks it `sent-plain`. The relay sees no difference. A notice may carry a seventh part (0.93.0): the id of the wait it is a note on, one the receiver sent, written only to a device whose `caps` list `tower.note`; to any other it goes without it, as a notice for the standing main.

**The wake.** A main told of a wait gets a line from its tower's identity with `kind=link_wait wait=L<n> remote=<label> device=<short>` and no text of the teammate's: it reads the wait in `board_read`'s `waits` section (both directions, scoped like boards; since 0.132.0 the wake names the one call, `board_read {only:"waits", wait:"L<n>"}`, which returns that wait alone, and `device` shows only waits to or from that peer and omits local tabs, towers, and review threads) and answers with `call_tower` `linkWait {id, state}`, as a main of this computer: a session the sb server's session list lacks, whose pane's `sb_role` token is not `main`, or whose pane has no workspace is refused, and the refusal names which with its facts (the server logs `link-wait-act-refused` with the leg; 0.132.0). `taken` claims it; `note` sends the main's `message` to the device as a note in the wait's thread and leaves the wait as it is (the wake of a wait or a question says so); `done` or `declined` sends the main's `message` to the device as the answer to its ask and closes the wait. A device has at most 3 open link cards; a fourth folds into the third. A press on a link card tells the device in code-written words ("declined by the boss on <label>"). A link card that something other than a press or the router closes is raised again at the next sweep: the wait is still open; auto mode's end closes none. A raiser gone for two sweeps cancels its waits, and a wait older than 7 days expires on both ends. A reply to this device's ask takes no slot, even if the asker has gone. Each open outbound wait also has room for three open notes outside the limits. Further notes count toward both limits, as do notes on a closed wait, new requests and unrelated notices. Each sender gets 25 slots per workspace. When they are full, the next wait stays in the inbox. A sender that lists `tower.held` gets one quiet `held · full (25 open from you)` receipt. A `taken` or `told` wait releases its slot after 24 hours without a state change but stays open on the board; an unclaimed `open` wait keeps its slot. The workspace admits at most 100 open waits from the same device, including ones that released their slots. At that limit the receipt says `held · full (100 open from you)` and the next wait stays in the inbox until one closes. To withdraw just L1384, its raiser uses `call_tower` with `why: milestone` and `waitsOn {device, cancel: true, wait: "L1384"}` (or the wire id); omit `wait` to withdraw all its open waits to that device. If the workspace tower cannot send a state receipt, the server logs `link-wait-ack-queued` and retries from disk on its minute sweep under the same tower and team. When the tower is offline, a main's answer or thread note is queued on disk and retried through that tower and team. The queue keeps up to 128 answer deliveries per workspace, in order per peer, apart from the state receipts. If a queued delivery fails permanently or remains unsent for seven days, the answering main or its successor gets the peer name and wait number. If neither can be reached, the failure goes on the boss's list. Later answers to the peer can still go out. A closing report goes to the original wait's raiser or its live successor, not the remote owner; the local main can read the report by wait id. Without a matching wait or reachable raiser, the standing mains receive the report, or it becomes a card for the boss. The receipt queue keeps the latest state per wait, up to 128 per workspace. On overflow the oldest progress receipt goes first, even if it just arrived. Only when all receipts are closing states does the oldest closing receipt go. Eviction and expiry are logged. The ledger keeps up to 25 closed entries per device at admission and up to 2,048 characters of each message.

**When no main is told.** A wait that lands on the boss's list tells no main, and on an unattended box nobody reads that list (field 2026-12-05: four waits sat there for two hours while their raiser read "told"). Four rules cover it (`src/server/waitreach.ts`). At raise time, a `waitsOn` that names no owner on an unattended device always goes out, never refused, since a box's `unit-status` lists only the mains its ally runs opened for this computer and a live standing main may be missing from it. When that fresh list shows mains with their kinds and none is `standing`, the call's result carries a warning that names those mains (name, kind, state) and asks for `owner`; a status that is missing, stale, empty, or without kinds gets a warning that sb cannot tell. An attended device and an older session are not checked. The box acks a card with the wire state `carded` and the card's id (`W<n>`) to a build whose `caps` list `tower.carded`, and with `told` in the same words to any other; the raiser reads `carded`, or an older box's `told` whose text is its card words, as "on <device>'s boss list (card W<n>), no main told". An out wait that stays open, told, or carded, and not taken, 15 minutes after its last state change gets one code-written line to its raiser: its state, how long, the device, and the told main's state and kind (else its mains' states) from the device's fresh status, never a name the peer wrote; the ledger keeps the mark (`nudged`), so a restart does not repeat it. On an unattended box (an attended computer leaves the card to its boss), the sweep gives an open carded wait to the main its owner names, or to a live standing main, once one is there, and closes its card; a wake that fails leaves it on its card.

**An ally run's escalation.** An ally run calls `ally_escalate {what, owner?, kind?}` when its sender's message waits on someone here, names a local main, says no local main owns the work, or reports an incident touching work here. It is free at every level, like `tower_done`, opens the same kind of wait from the message (with its one ask, if it carries one), and goes through the router as above; at most 5 per run and one per item. A message that expects no answer (no ask, no reply expected) and does not open with `[waits on you: …]` is a notice, whatever kind the run names, incidents included: the server tells the named or standing main as information, raises no card, sends nothing back, and drops it after a day. The run's brief lists the mains here (name, kind, board id) so it can match a name.

**A standing main's questions and notices.** A teammate device's tower or main can also reach this computer's standing main directly, with no ally run: a tower run sends `tower_send {device, message, standing: "question" | "notice"}` (a question binds the main that asked, as `for` does; an ally run sends notices only), and a main sends `call_tower {why, message, standing: {device}}`, `why: blocked` for a question and `milestone` for a notice, which the sb server sends itself as the workspace's tower identity, never through the tower. It rides the wait field with a `kind`, only to a device whose `caps` list `tower.standing`; an older device gets a plain `tower` and its ally run reads it. There the router tells the standing mains (with none, a question goes to the boss's list and a notice stays in `board_read`) in a code-written line, and the text waits in `board_read`. A question is answered with `linkWait` like a wait, and the answer goes to the main that asked; a notice sends nothing back and never becomes a card. The sender is told where it sends (the `standing` descriptions of `call_tower` and `tower_send`, 2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md)): a notice on a wait it holds goes in that wait's thread (`linkWait` `note` for a main, `inReplyTo` for an ally run), and the result of a `standing` notice to a device whose waits the main holds names them. A note reaches that wait's raiser here while it is a live main, whatever owner the wait named; only a notice that names no wait, or whose raiser is gone, goes to the standing main, which forwards it to the owning main (by its thread, or its owner on the board), closes it, and tells the sender to send the next one as a `linkWait` `note` (field 2026-11-26: a box answered each step of nine questions from this Mac's `urgent 1124` as a fresh standing notice, and every one reached the standing main). A note whose wait's workspace has neither its raiser nor a standing main live goes to a standing main of the workspace the message arrived in, as a note that names no wait would, and with none there either to the tower of the wait's workspace in a notice that quotes it as the teammate's words, after which it closes (T5R-F002; when the server does not run that tower, the tower of the workspace it arrived in, and with neither it stays open for the next sweep).

**The boss's delegate.** A device can name a teammate device whose main decides, for the boss, the cards this device would put on the boss's list (boss, 2026-11-21: 「代理人什麼都能核准，除非他覺得應該問我」). It goes in `link.delegate {device, owner?}` of config.json on an attended device, and in `delegate` of the policy file on an unattended one, where config.json's never counts; `/boss link status` shows it. A tower run's card for the boss, and the router's own card for a teammate's wait, then go first to that device as a wait of kind `approval` that carries the whole card, to the main `owner` names or else its standing mains, and no boss list gets a card meanwhile. That main reads the card in `board_read`. It may approve anything with `linkWait {id, state: "done"}` and its words, and leaves to the boss what it judges he should decide, with `why: blocked` and `state: "escalated"` (or `declined`). A done reaches the tower as a server notice and the raiser as a line, both quoting the delegate's words as the delegate's and never as the boss's press or message. Escalated, declined, no main there, no main taking it within 10 minutes, or 7 days with no answer put the card on the boss's list as it would have been, its `happened` saying why. The card goes to the boss at once when the delegate device is not a teammate of the workspace's team, is below `dispatch` here (checked again when it answers), lists no `tower.approval` (an older build, or not heard from for 2 hours), or is the device whose wait it is. A secret card, one marked `bossOnly`, one a train, integrator or releaser raised, and a restatement never go to the delegate. Design record: [`docs/specs/2026-11-21-box-mac-waits.md`](specs/2026-11-21-box-mac-waits.md), §15.

**On the ally card.** A box main with an open wait on this computer says "waiting on this computer · L3" on its row, beside its dispatcher, and so does `/boss link units`.

</details>

#### What the box reports

Every minute and on a change the device sends each `dispatch` controller a `unit-status` (ephemeral): each tower unit's state, the monitors the hub sees running in that unit's workspace, and its last report (the later of the last `tower_done` note and the last `tower_send` text to that controller, 4 KB); the controller keeps the latest per device in memory, shows it as the device's ally base card (below), and loses it on restart.

<details>
<summary>Details</summary>

**The card** (Standard and Geek, `gui/allyunits.ts`) lists the units the box reported and none of its own mains or workers (while an unattended box reports none, which is an older box, a team that shares presence only, and the minute after this server restarted, one line says how many units are online and names none; a teammate's own computer, which the roster marks attended and which never reports units, lists its mains and workers with their states as before): per unit a state word (standing by, run in progress, crashed, needs trust, held after crashes; one the page does not know as it is; a tower unit is in the service's `running` or `waking` state while one of its short runs lasts, so the word says *run in progress* and its tooltip says that a tower wakes a run for each message and stands by between runs, and a plain unit's `working` still reads *running*), and the card's subtitle names the box and whether it is there, not its tower's state with "updated 40s ago" (the page's clock keeps it current), the monitors on one line (count, then the commands), and the last report folded to its first line, a tap opens it as Markdown (it parses no HTML; the Markdown is built when the fold first opens).

A unit reads *crashed* while a `run-crashed` notice for it is under 30 minutes old, the unit is not running, and the page has not seen it running since the notice (the page keeps when each unit was last seen running, so a unit the boss re-ran and that stands by again is not told as crashed again; a page just loaded has the 30 minutes alone), with the notice's text behind a fold of its own (*What happened*) and its age; an older crash is left to the Link notices.

A `trust-unanswered` notice follows the same rules but reads *needs trust* in amber, with the fold *Why it stopped*, the notice's text and a line that says to add the project to the box's `trust.json`: the box needs a setting, not a fix. A unit the box reports as `held` (paused after repeated crashes) reads *held after crashes* in the crash colour, with the crash fold when a notice is lately; `closing` is said in words A device silent for three minutes keeps its last units, dimmed in Standard, with a "no status lately" pill and the age of its last word; after thirty minutes they are gone and the summary line returns.

On a phone each fold is a 44 px row. **One card per device**: a device that is in several teams (the box `box-01` in `acme-app` and `agent-tower-team`) is one card, however many teams list it, with a quiet line under the title that names them (`Teams: acme-app, agent-tower-team`, 「團隊：…」; the crown then says only *teammate*, and a device in one team keeps `<team> · teammate` and no line).

The card is the device's, so its state is one: online when any team hears it; the most urgent tower state of the online bases of the card (a question that waits, then work); when none of the card's own teams and no-workspace teams is online but the device is heard, the card says `unknown` with no tabs, so a team that cannot hear the device never puts its stale state, or another workspace's tabs, on a card; a label that does not move (the first team's by id); and the units of every team the card is in: a box reports each team only the units of that team's project, so the card lists the union, one entry per unit name from its freshest row (that row's time and stale flag), in the order of the card's teams (units of a team that shows no workspace of the device, matching none of the device's workspaces, go to the device's first card); a crash notice told in the card's teams, the latest once; the page's memory of when a unit last ran is the device's, not a team's (`mergeAllies`, `unitsFor` in `gui/linkmodel.ts`, drawn by `fillAlly`).

A card's teams are the teams whose presence lists its workspace plus every team that shows no workspace of the device (presence is per team project, so another team's workspace is not this card's, and a crash notice goes only to the cards of the team it came on); a device's workspaces are a card each.

What is team-scoped keeps its team in its own words: a forwarded question's row on the card says the team it came on (`… in team <name> asks a question`) and is answered there as before, and it is placed on a card of that team when it has one; in the Link panel the role, remove, rotate and invite acts stay per team in the team's own card, and a device's trust is set per device as before. Nothing on the wire or in the holder changed, and no authority check: the merge is the page's presentation of `summary().allies`, and Zen, which ignores ally reports, is untouched.

The demo's `?ally=` scenes take a comma list (`ask`, `report` and the scenes alike: `?ally=ask,teams`) and gain `teams` (`?ally=crashed,teams`, `?ally=units,teams`, `?ally=mate,teams`): every device of the demo team is also in `agent-tower-team`, which reports a different set of units. A team's own unit-status lists only the units of workspaces inside that team's project, and none when the team shares presence only. **Remote stop, the controller's side** (todo #100 task 4, [spec](specs/2026-11-07-link-remote-stop.md) section 6).

When the box sends `mains` (a box that carries `unit-stop` in its fresh `caps`), each unit's fold on the card gains **Mains (n)**: a row per main with its name, its kind word when the box names one (*coordinator*, *integrator*, *standing* or *train*, in the words the local page uses, the same in every theme), a state word, the dispatcher's label for a main another controller dispatched, and a **Stop** button (44 px each way on a phone).

The button opens the page's own sheet (`choose` in `gui/quit.ts`) with Cancel, **Stop** (`quit`: the main quits when it is idle) and **Interrupt and stop** (`interrupt`: the turn in progress is aborted first); Cancel is first and focused, so an Enter takes no choice, and Interrupt and stop is drawn heavier (a solid fill and a 2 px border, not colour alone) because it aborts work in flight. The click posts `link/unit-stop {team, device, handle, mode, reason}`, the same route `/boss link stop` posts (a paired phone may use it: `link/unit-stop` is in `REMOTE_LINK`); the row then reads *stopping…* with no button, from the box's own `stopping` or, until the box says so, from this page's request for 120 s.

A box without `unit-stop` in its caps, a stale status, or a main already stopping shows no button; the box decides and tells the result in a notice. Everything a teammate wrote on a row (main, unit, state, the dispatcher's label) is drawn as text. The kind crosses as the optional seventh field of a main's entry in `unit-status` (`kind`, at most 16 bytes; a main whose pane names none sends none), written only to a controller whose fresh `caps` list `unit-status.kind` beside `unit-status.mains` ([spec](specs/2026-11-09-agent-kinds.md#12-link-and-remote-devices)); a controller of before gets the six-field entries it reads and draws no word. The same mains can report their last activity in the optional eighth field, `active` (epoch milliseconds rounded down to the minute). Only a controller advertising `unit-status.active` receives it; without a kind the seventh field is empty. Older boxes report no activity time. The list is still the mains the controller may stop, not a wider one.

For a box in two teams the freshest row decides, in the card and in pi alike. A `notice` (1 KB, kept as a quiet message until the boss clears it on that page, for at most a day, the last 20) is sent once per trigger: a run that crashed, timed out or was quit (a trust question nobody answered for ten minutes is a crash with that reason), a run refused by the settings check, a question unanswered for 30 minutes, a question too large to forward, and a tower that failed to open.

The box's `link.log` has one `tower-in` line per message kept in the inbox (sender device, team, ask id, message id) and one `tower-run` line when an ally run takes it (the run id), never the text ([spec](specs/2026-11-05-link-shared-box.md)). Nothing of this is sent by an attended computer: it has no controllers.

**Team settings in the GUI** (`gui/link.ts`, `gui/linkbar.ts`, `gui/linkmodel.ts`; the holder's side is `src/link/admin.ts`, reached through `runtime.ts`'s `gui` port and `control.ts`'s `link/<name>` routes). The settings page's Teams section (route `settings/teams`, which the header's Link notices also open) holds it. A computer that has not set Straw Link up shows one button, which starts the election; the first team or join then runs it as above. The page never holds a key, a team secret, or an invite secret: it asks the holder, which returns a view (the roster with each device's label, short id, role, attended or not, last presence, and trust level; the open invites; the join in progress; the notices).

On a paired browser, Teams shows the roster, trust levels and join requests but has no administration controls.
Review join requests on the host computer.
You can still answer a forwarded confirm or dialog on a paired browser.

- **Create** takes the relay's origin (default `link.relay`), the operator's one-time team token, a label, the project folder and what to share.
  Create and Join start at Home unless a request supplies a folder to browse.
  Places lists Home, Desktop and Documents when available, and up to ten working folders from open bases and their panes.
  Open a visible subfolder of Home and press Select current folder or press Enter in the list, even for a prefilled folder.
  Home itself cannot be a project, and browsing elsewhere clears the selection.
  If a valid project is outside the picker, give its absolute path in pi.
- **Invite** shows the invite as a QR (drawn from the text the holder made) and as its text, with a 10-minute countdown and Cancel. **Invite an unattended device** takes the device's 26-character id and makes an invite pinned to it.
- **Join** is a paste field first; a camera button appears only where the browser has `BarcodeDetector` (Electron on Windows has none, and the camera permission is the host's). The joiner can start without a project, read out the four safety words, then select a project and press Use this folder. The inviter taps the matching set among three decoys; a wrong tap, a cancel, or the countdown ends the invite. An unattended device is approved with a button instead, since the id in the invite stands in for the words.
- **Roster.** A label that two devices share shows the short id beside it. Admins remove a device, change a role, and rotate the key (each asks twice); anyone leaves (the holder refuses the only attended admin's leave unless the page says `force`, which its button does only after the second press: a team with no attended admin cannot remove a device or rotate its key). When there are two attended devices and the founder is the only attended admin, the page offers to make the other an admin. Trust per device (`reply`, `forward`, `dispatch`) is written to `config.json`'s `link.trust`.
- **Teammates' bases** (`net.link.allies`) are drawn beside the local bases from the latest presence: the device's label and short id, the team, the tower's state, and each tab's state. They are not openable, and nothing connects to them.
- **Notices** (the header's Link button, shown only while there is one): a join request waiting, a roster mismatch or fork, the relay unreachable for more than 2 minutes, a message waiting for a tower, a message held more than 10 minutes, and a forwarded confirm. A forwarded confirm is answered in the list with Allow or Deny, the tool's arguments in full, through the holder's `confirmRequests()` and `answerConfirm()`, with the request's digest; in pi the same two buttons are `/boss link confirms` (the list, arguments in full) and `/boss link confirm <id> allow|deny` (see **In pi** below).
- **In pi** (`src/bosslink.ts`; the boss's typed input only, so a tower run or an ally run takes none of them, no tool reaches them, and `control.ts`'s `BOSS_LINK_LOCAL` keeps a paired device's composer from typing them, as it does `link decide`). Each posts the route the page posts to, so the holder keeps its checks, and asks `hereOnly` (`hereOnlyOpts()`) where it changes who may command this computer.

  While such a screen waits (a confirm, a select, the token screen, the invite screen) the pane holds the server's overlay mark (`src/heremark.ts`: `gui-lan-face` is opened before the screen, `gui-lan-pending` renews it every second against the 5 s lease, and it is dropped when the screen returns, throws, or is cut off), so a paired device's key pad, composer, and take-backs send Escape only to the pane, as for the `/boss gui lan` overlay; without it `hereOnly` held for the page's relay and not for the terminal, where the key pad's Enter would have answered the confirm.

  A pane the server cannot mark (a secondary slot answers `gui-lan-face` with an error) refuses the screen and asks nothing; a GUI that is not running (`stopped`, `no server`) takes no paired device's keys, so nothing is marked and the screen opens as before. The same mark covers `link decide`, `gui rotate`, `gui unpair all`, and `server stop|restart`. `link confirms` lists the waiting confirms (short id, who, team, tool, age, the arguments in full; an id of more than eight characters where eight name two requests); `link confirm <id> allow|deny` posts `link/confirm-answer {dialogId, digest, allow}` with the digest of the request as it was read and shown (an allow first asks `hereOnly` with the whole call; a deny asks nothing).

  `link asks` lists the open forwarded questions (a select's choices numbered, a questionnaire's questions); `link answer <id> <number | text>` builds the answer as the page's `remoteAnswer` does (`{choice}`, `{answers}`, `{cancel: true}` for `--cancel`, only where the question takes one) and posts `link/dialog-answer {device, dialogId, digest, answer}` after a `hereOnly` confirm that shows the question and the answer; with no text it asks in pi, one question at a time.

  `link invite cancel|show <hash>` (`invite-cancel` after a `hereOnly` confirm, `invite-text` on its own screen), `link join cancel` (`join-cancel`), and `link leave <team> [--force]` (`leave {team, force}`, after a `hereOnly` confirm) close the rest of the page's gaps; an id, hash, or team the boss types is an exact key or the start (four or more characters) of an id, and when that names more than one (a teammate may choose an id equal to the start of another's) nothing is done and the candidates are listed in full; `link status` also lists open invites, the join in progress and its four words, and how many confirms and questions wait.

  `link invite <team> [unattended <device id>]` (`link/invite {team, forDevice}`, the page's Invite and Invite an unattended device), `link trust <device> reply|forward|dispatch` (`link/trust {device, level}`), `link role <team> <device> admin|member` (`link/role {team, device, role}`), `link remove <team> <device>` (`link/remove {team, device}`), and `link rotate <team>` (`link/rotate {team}`) are the page's team acts typed in pi. Each asks a `hereOnly` confirm that names the team, the device (its label with its short id) and the effect, then posts the body the page posts, so the holder keeps every check (an admin for `role`, `remove` and `rotate`, an attended member for `invite`, the last attended admin, an unattended device never an admin) and its refusal is shown as it said it.

  A device is a label, a short id, an id, or four or more characters of its id: in the team named, for `role` and `remove`, and in every team's roster for `trust` (a device in two teams is one; when two match, nothing is done and they are listed; this computer is refused, since the page changes other devices only).

  `remove` says the device can no longer read or send in the team, that its id is banned, and that the team key is replaced for the other devices that stay (a count); `rotate` says the key is replaced for every other device and that nobody is removed; `trust` names the level the device has and the one it gets, with what each level lets a message do, and a level it already has posts nothing; `role` says what an admin may do and a member may not.

  `invite` asks for the private screen first, as `invite show` does (a screen with no `ctx.ui.custom` makes no invite, since its text could not be shown; where `custom` exists but draws nothing, as in pi's RPC mode, the invite just made is cancelled with `link/invite-cancel` and `noPrivate` is told), checks that a device id after `unattended` is 26 characters before it asks, and draws the text on the same screen as `invite show`, never as a notice. A team called `show` or `cancel` is named by its id, since those two words mean the older forms.

  `link create <relay> <dir> [--share] [--label]` and `link join <invite | @file> [--project <dir>] [--share] [--label]` finish in pi what `link_request create|join` only prefilled: a `hereOnly` confirm names the relay, the folder, and (for a join) the team the invite names; `join` then posts `link/join-start` and `link/join-project` (the folder defaults to the session's own and the confirm says so) and prints the four safety words for the inviter to pick. Two things here are secrets.

  The relay's token is typed on a masked screen (`src/secretscreen.ts`: bullets, pi-tui's own `Input` for editing, the value returned only through the promise), because pi's `ctx.ui.input` draws what is typed in clear; it goes into the `link/create` body and nowhere else (no notice, no dialog, no session entry, no `link_request` argument), and a server refusal that echoes it is scrubbed. An invite text (`invite show`) is drawn on a screen of its own until Enter or Esc, never as a notice or a tool result; a screen with no `ctx.ui.custom` (print and RPC modes) refuses both rather than fall back to something that echoes.

  Prefer `join @file` to pasting an invite into the command line, which pi keeps in its in-memory input history and the terminal's scrollback. A mirrored terminal tile of that pane shows the screen as any pi screen (the `/boss gui remote` QR is the same). What a teammate's device wrote (arguments, questions, labels, ids) is shown with control, bidi, and invisible characters as `\x1b` and `\u202e` escapes, and a field that is one line of a screen (a label, a tool, a team, an id) also with its line breaks as `\n`, so it cannot repaint or lay out what the boss approves; the arguments and a question keep their lines, set in from the text above them.

  `link units [box]` and `link stop <box> <main | handle start> [--interrupt] [reason]` (`src/bossopen.ts`, with `link status`) are the remote stop's typed side: `units` lists each box's units and, under each, the mains this computer may stop (name, state, the dispatcher of a main it did not dispatch, the first six characters of the handle), and `stop` resolves the main against the box's last `mains` (an ambiguous or unknown name is an error that lists the candidates; a box in two teams is read from its freshest row, as the page does), checks the box's caps, that its status is not stale and that the main is not already stopping, asks a `hereOnly` confirm that names the box (label and short id), the main, its unit, its dispatcher and the mode, and posts `link/unit-stop`.

  `--interrupt` counts as a whole word anywhere after the main; the rest of the line is the reason, which must fit the wire's 200 bytes (a longer one is refused before the confirm). Every string a teammate wrote (a box's or a dispatcher's label, a unit, a main, its state and handle) is read through `line` (`src/safetext.ts`, shared with `bosslink.ts`) in the lists, the candidates, the confirm and the sent note, so none of it repaints the screen or reaches the terminal as a control sequence.
- **`/boss link on`** posts `link/enable`, the route the page's Set up button posts, so a computer where Straw Link is not on can be set up from pi (the "not on in this server" answer names it). The page asks nothing first, so this asks nothing either; like the other lines it is the boss's typed input only, and `BOSS_LINK_LOCAL` keeps a paired device from typing it (the route itself is `local_only` too).
- **A paired device** may read the state, answer a forwarded confirm or dialog, and ask a box to stop one main (`unit-stop`: a graceful stop that the box decides on), and nothing else: every other action changes who may command this computer, so only this computer's own page (a request on the loopback listener) does it. An invite text is only ever returned to that page, and a paired device's state leaves out what an agent put into the join or create screen.

</details>

#### Link jobs and evidence

A device can ask a teammate to run a command the teammate itself declared, with no model on either side (`docs/specs/2026-12-06-straw-link-later.md`): a named gate on an unattended box (a job, A4) or a named query on the device that holds database access (evidence, A3). A job message rides the queued `tower` kind in its ninth field, a tagged extension `[tag, body]` with tag `job` (`src/link/jobwire.ts`), so the relay needs no new kind and the next add-on takes a tag of its own rather than a tenth field; it goes only to a device whose fresh `caps` list `job.v1`, and a device that serves evidence lists `serves:evidence` too (its config.json `evidence.targets` has an entry; a change goes out with the next hourly `caps`). The messages are `run`, `queued`, `refused`, `result`, `cancel`, `list` and `listed`, each with a 32-hex `id`; a redelivered `run` gets the last answer again from the runner's ledger and is never run twice, and one that reaches the device over 24 hours after it was sent is refused as stale. A result's file travels gzipped as raw bytes, 128 KiB at most, which with its envelope stays under straw-relay's 256 KiB `MaxEnvelope`. A requester's `why` is shown to whoever approves or reads the request and grants nothing: a refusal is disputed through `call_tower why=blocked` (the workspace tower, and across devices the head tower), never by sending the request again with the boss's words in it.

**The tool.** `link_job` is registered where Straw Link is set up, in a subagent too (it asks the sb server over its control socket), and refused in every remote turn and absent from ally and tower runs (`src/link/jobtool.ts`). `run {device, job, ref, why, ticket?}` sends a job (from an attended computer only); `evidence {target, query | queryFile, why, ticket?, device?}` sends a query of at most 64 KiB, read in the session when it names a file, to the one device whose caps serve evidence, or the one whose `listed` names the target (asked and kept an hour; with two, `device` is required); `list {device}` asks what a device serves; `status {id?}` reads this computer's requests (`J7`, `E4`, or an id); `cancel {id}` asks the runner to stop one the session sent; `approve` and `decline {id, why}` are the provider's standing main's. Before anything is sent, sb refuses a device whose caps list no `job.v1`, and for a job a device that is attended or that another controller holds.

**A job on a box.** The box's config.json declares its jobs next to `workers`: `"jobs": {"v3-unit": {"repo": "rest-api-v3", "argv": ["scripts/agent/gate.sh", "unit"], "class": "test", "points": 2, "timeoutMin": 45, "summary": "^(Passed|Failed)!.*"}}` (`src/jobs/config.ts`); `argv` runs with no shell, `ref` (a branch name or a 40-hex sha) is the only input, and `keep: true` keeps the worktree. The box takes a `run` in this order (`src/link/holdjob.ts`): the device is unattended, the sender an attended member it trusts at `dispatch` now, the request fresh, the box not held by another controller, the job declared, the ref well formed, fewer than 16 jobs queued, and no other device's request under the same id; a refusal carries its reason. Every check, for a job and for evidence, is one pure decision over the device's policy, the request and the ledger (`src/link/jobadmit.ts`). The runner (`src/server/jobrun.ts`) queues them by tier and then time, admits the front one against `capacity.budget` with the worker cap's admission (a job queued over 120 minutes is refused with the admission's words), fetches the ref into `~/.herdr/worktrees/<repo>/job-<id8>` (a fetch that fails: `ref <ref> not found on origin of <repo>`), starts `cli.mjs job exec --id <id>` detached in a group of its own without the pi session, intercom and Herdr variables (with `SB_TIER`), and registers it as the pool script claim `script:job-<id8>` with its pid, so the device row, the tray, `under` and the hold count its points; the admission's reservation is held under that claim's key (`pool:<uid>`), so the points count once. The pool watch never returns a job's claim: `job exec` finishes it right after writing `exit.json`, and the runner's end finishes it only when that did not happen; the runner's look also finishes a job claim whose run record is gone or ended. Once its start time is known, `job exec` is an owner in the server's process registry (`src/server/procs.ts`), so what it started (heavy run, the program's own group, orphans in its worktree) is reaped when it ends. Every write to a job's record is a transition from the states its writer expects (`transition` in `src/jobs/ledger.ts`): a job cancelled during its fetch starts nothing. `job exec` runs the program through `cli.mjs heavy run`, so it waits for a heavy slot like any test run, writes `out.log` (64 MiB at most, then a marker) and `exit.json` (`src/jobs/exec.ts`). Both runners start, find and stop their process through `src/jobs/proc.ts`, which knows it by pid and start time: the record is marked `starting` before the spawn, gets the pid at once and the start time when `ps` tells it (read without blocking), and the process carries the owner marker `job-<id8>`, so a server that stopped before writing the pid finds it again. Each look ends a job on its `exit.json`, or on a process gone without one (its pid absent, or held by a process with another start time; `error: the runner ended without an exit code`, which also covers a restart or a reboot); at `timeoutMin`, counted from when heavy run holds its slot (it writes `slot.json`, the file `SB_HEAVY_SLOT_FILE` names, and prints nothing new; before that it may wait as long as the queue does), its group is reaped (`src/procs/kill.ts`: SIGTERM, SIGKILL 10 s later, each after an identity check; outcome `timeout`); a cancel, a sender that left the roster or fell below `dispatch`, or another controller's hold stops it the same way (`error: cancelled`, `error: revoked`), and a pid another process holds now is never signalled. The result carries the outcome, exit code, time, the sha that ran, the summary line (the last line `summary` matches, else the last line), and the last 64 KiB of `out.log`; the worktree is removed and the claim finished. The requester reads `link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log ~/.pi/agent/straw-boss/jobs/in/<id>/out.log`. On the box, `board_read` has a `jobs` section, `/boss board` a line per running job, and the box's `unit-status` a `job <name>` unit row for the team's controllers when the team's policy shares status, as every unit row.

**Evidence.** The device that serves it declares its targets: `"evidence": {"requesters": "team", "targets": {"ws01-staging": {"argv": ["mpi", "sql", "--tenant", "waydosoft01", "--env", "staging", "--readonly"], "stdin": "query", "approve": "standing", "timeoutSec": 300, "maxBytes": 1048576}}}`; `stdin: "file"` writes the query to `query.sql` and puts its path where `argv` says `{file}`; `requesters` is `team` or a list of device ids; the config holds no credential. Only an attended device serves evidence: a box gets no database access (the boss's decision of 2026-12-06), so an unattended device serves none of the targets its config declares, never lists `serves:evidence`, and logs `evidence-withheld` once. It takes a `run` from a member `requesters` allows, for a declared target (the refusal lists them), with a query within its limit, from a device with at most 20 open requests and 60 in the last hour. `approve: auto` queues it; `standing` sends this computer's standing mains one code-written line (`kind=evidence_request`, which wakes them) with the id, the device and session, the target, the ticket, the `why` marked as the requester's words, and the query in full in a fence (`src/server/evidenceapprove.ts`); only a main whose pane says `sb_role=main` and `sb_duty=standing` may answer `link_job approve` or `decline`. With no standing main live, or none answering in 30 minutes, the request becomes a choice card on the boss's list (Approve, Decline, and the path of its `query.sql`), parked while auto mode is on as every card is; `boss` goes to a card at once; a request cancelled while it waits closes its card; nothing approved in 12 hours is refused. An approved query runs with no shell and no TTY in `jobs/run/<id>/`, two at a time, taking no heavy slot (`src/server/evidencerun.ts`): stdout goes to `result.txt` up to `maxBytes` and is then cut with a marker, the first 4 KiB of stderr is kept, and the time limit or a cancel ends its group (SIGTERM, SIGKILL 10 s later); a query a stopped server left running is found by its pid and start time (or its owner marker `evidence-<id8>`) and reaped by the next server, which ends the run as an error. sb filters no SQL: the target's read-only login is the guard, so a query that writes is stopped only by that login, and no production target should be declared. The result file starts with a header (target, sha256 of the query, provider, who approved, when it ran, exit code, bytes); its gzip goes back, or the head that fits 128 KiB with `truncated` set while the full file stays on the provider 7 days. A failure returns the exit code and stderr's first line with URL userinfo blanked. `jobs/evidence.log` keeps one JSON line per request with no query text and no rows. The requester reads `evidence E4 «ws01-staging» from mac: ok · 84 lines, 12.3 KB · approved by standing main watch · file ~/.pi/agent/straw-boss/jobs/in/<id>/ws01-staging.txt`.

**Ledgers and delivery.** Each side keeps one JSON file per job under `<state dir>/jobs/` (`src/jobs/ledger.ts`): the runner `run/<id>.json` and the folder `run/<id>/` (out.log, exit.json, query.sql, result.txt), the requester `ask/<id>.json`, and the received file at `in/<id>/` (mode 600, with `meta.json`). Logs and files go after 7 days, ended records (with their query text) after 14. They are outside `link/`, so a local session can read them, and under the agent folder, so a remote turn cannot. A `result` or a `refused` reaches the session that asked as one code-written line from the sb server (`kind=link_job`) that wakes it once; a `queued` is a note it reads on its next turn (`src/server/jobdeliver.ts`). A requester that is gone hands the line to its successor by the role records, else to its workspace's standing main; with neither live the line is logged and stays readable through `link_job status`. A request with no answer gets one note after 15 minutes (`no answer from box-2 since 14:02`) and is refused here after 24 hours.

#### `link_request`

An agent asks for `create`, `invite`, `invite-unattended`, `join`, `trust`, `leave`, `remove`, `role`, or `rotate` with its arguments and a reason. It never runs unasked: the holder checks and words the request (the dialog shows these lines, never the agent's own description), and a dialog through the dialog contract (owner `straw-link-request`, prefix `straw-link:request`, keyed by `toolCallId`) shows the action, every argument, the reason, and the requesting session.

<details>
<summary>Details</summary>

Only an explicit Approve runs it; for `trust`, `remove`, `role`, `rotate`, and `leave` (the high-risk actions) Approve can be given only from this computer's own page or terminal: a paired device sees the dialog with Approve disabled, can still deny, and its approval is refused (403 `local_only`, decided by the listener), while the other actions are approvable from a paired device too; Deny, a timeout (10 minutes), the end of the tool call, and a dialog that cannot show everything all refuse. Each request is its own dialog; no setting skips it. The holder carries the action out, and an approved `invite` returns the invite text to the asker.

An approved `join` or `create` only opens the screen prefilled: the words are still compared. A computer set up as unattended refuses the tool outright, and a remote turn refuses it at every level. While a request is open (its call in the session file, or its dialog relayed by the owner), a paired device sends only Escape (No) and no prompt; this computer keeps every key, and the terminal confirm comes up 1.5 s after the dialog is published, so a key already on its way cannot be taken as Yes. A call nested in another tool (codemode) is blocked, since the session file would not show it.

Residual assumption: a Herdr or GUI stall of more than 1.5 s after a key passed its last check can still deliver that key late.

</details>

### Straw Link operate: an attended computer drives an unattended box

```mermaid
sequenceDiagram
    participant C as Controller
    participant R as Relay
    participant B as Unattended box
    C->>R: open (signed, ephemeral key)
    R->>B: live envelope, memory only
    B-->>C: accept with its scope, or refuse
    B-->>C: snap, ev, rep (encrypted)
    C->>B: watch, req
    B-->>C: close, with a reason
```

Design: [docs/specs/2026-11-07-link-operate.md](specs/2026-11-07-link-operate.md). An attended computer (the controller) shows the work of an [unattended box](unattended-device.md) as bases of its own GUI and drives it: the live terminal and the conversation of the box's towers, mains and workers, typing, Escape and steering, and the transcripts of runs that have finished. It is a remote base bridge, not a second viewer: the box's sb server runs its own GUI core for one operator session, the controller's sb server merges the result into its net, and the page is the usual page (the map, the comms view, the pad, Zen, a paired phone through the Mac).

It is **not** a shell: nothing here runs a command on the box except through the pi session you are typing into. A computer with no team, an unattended computer (it has no controller end), and a box whose policy grants nobody `operate` run none of it: no bridge, no policy watch, no timer, no log line.

#### Who may (the box side)

`operate` is a root-owned field of `/etc/straw-link/policy.json` (`src/link/policy.ts`; [setup](unattended-device.md#2-the-policy-file)): a map of device id to `team` or `box`. The box checks it on every request (`src/server/operatescope.ts`, `operateguard.ts`): this device is unattended and its policy reads; the sender is a current, attended member of the team the envelope came on; the sender is at `dispatch` in `trust` now and `operate` names it; and the unit the request names is in the session's scope. A failure answers with one word (`not-granted`, `not-admin`, `out-of-scope`, `local-only`, `policy`) and is logged.

<details>
<summary>Details</summary>

The scope of a session is the one team its `open` came on, when the device is a roster admin of that team (an admin of two teams holds two sessions), plus the box's own units for a `box` grant that asked for them. A unit belongs to a team only through the box's own records of who started it, never its folder (both teams of the real box work in `/srv/work`): an ally run by its run record, a main an ally run opened by its `opened` row and the pane's `sb_opened_by` token (both must agree, else it is nobody's), a chatter or subagent by the tab of its main.

The box's tower service, its local runs, a worker in a tab of its own and anything unattributed are the box's, which only a `box` grant reaches. A hq-signed grant can never carry `operate`.

</details>

#### The carrier

Operate rides the one `operate` Link kind, which the relay treats as a third class beside queued and ephemeral: `live`. The relay holds a live envelope in memory only, writes it to the one addressee's open streams as an SSE `live` event with no `id:` line, and never stores, replays or acknowledges it (an addressee with no stream gets nothing: the post answers `delivered: 0`).

<details>
<summary>Details</summary>

The holder fails closed on its side: it drops a live envelope older than 60 s (`stale-live`), one that names other than a single addressee, and one that arrives as a stored event; a post whose answer lacks `delivered` (a relay that stored it) stops live posts for an hour (`operate-relay-not-live`); a live post has a 5 s deadline and no retry. An attended sender may send only `open` and `frame`/`close`, an unattended one only `accept`, `refuse` and `frame`/`close`; a device lists `operate/1` in its `caps` only when it has a sink, and a box only while its policy grants someone `operate` (it changes within a tick).

**The session** (`src/link/operate.ts`). The controller sends a signed `open` with an ephemeral X25519 key; the box answers a signed `accept` (with the scope and its limits) or a `refuse` word. Both derive the same two directional keys with HKDF over the team, session id, both device ids and both public keys; every `frame` is ChaCha20-Poly1305 under a counter that only rises, so a relay or another team member sees a session id and two public keys, and a recorded session opens with neither a later team-key nor device-key leak.

The inner messages are deflated JSON: `snap` (the box's sliced net), `watch`, `ev` (history, cards, terminal frames), `req`/`rep` (one page request and its answer), `part` (a message over 160 KB in parts of at most 120 KB; caps 4 MB per message, 8 MB per session) and `ping`. A ping goes after 15 s of silence, 45 s without a frame ends the session on either side, and a session lasts at most 12 h (the controller reopens at once and the base never greys). A box holds at most 2 sessions per operator device per team and 6 in all, and refuses a session id it has seen.

**What the controller sees and can do** (`src/server/operatehost.ts`, `operatesanitize.ts`, `gui/box*.ts`). While any page of this computer's GUI is connected (its own and every paired phone), the sb server keeps one session per (box, team) to each unattended box whose fresh `caps` list `operate/1`, and closes them 60 s after the last page leaves. What the box sends is merged into the net after the local bases, each base with a `box` field (device, label, team, scope, `can`, and a state `live`, `unreachable` or `ended`). Every key and base id is rewritten to `x` and 16 hex of a hash, so no box key reaches a URL, and the controller keeps the way back.

On a live base the page does what it does for a local one: the map, tabs, units, marks, queued messages, todos and monitors; the comms view with the whole transcript and the composer (Send, follow-up, Edit of a queued message, slash completion, an upload up to 2 MB); the terminal tile with the pad (one key at a time, typed text, paste, chords from an editor-only list, Escape to interrupt) and its card; answers to the box's waits and questions, which are Zen items too; Dismiss and Quit on a unit or a squad; and, with the `box` scope, a tower's memory and its leave, new, retry, deliver and drop.

A fold "Earlier runs (n)" lists the box's finished agent sessions, and a second closed fold "Tower runs (n)" beside it lists the tower's own finished runs (the ledger's `ally`, `run` and `tower` roles: an ally run a teammate's message drove, an event run), so a tower's short runs are never rows among the agents; a row of either opens the run's read-only comms view, and Show more under both pages the one ledger. The ⋯ entries follow `box.can`. A remote base has no + Main, + Chatter or Quit base, anywhere.

When the box serves two of the controller's teams there is one session per team, and a base both show is one base: a unit's actions, and a squad's Quit, go to the session that shows it (a live one, the one with the box scope first); Earlier runs lists the runs of every live session, a run both list once; a workspace's cards come from every session that shows the base; and a unit whose own session is unreachable, or has a narrower reach than the base's, is off or limited on its own (`box.units`) while the rest of the base works. A box's waits keep their cards, their press and their resolved state through the controller, as text.

A dialog of a box's unit disables the choices only this computer may give and the ones that open a pane, whatever address the page was opened at.

**What the box refuses, whatever the controller asks** (`src/operateroutes.ts`, `src/keys.ts`, the seam in `src/operateseam.ts`). Every request runs with the guards a paired device meets, and more: no `!` shell line (typed, or an Enter on a draft that starts with one), no `/boss` line, no composer text into a non-empty editor, no Enter on any `/` draft, no `hereOnly` choice and no secret `value`; no `open/*`, `dirs`, `close/base`, no focus change, no bare pane (`panes/*`), trust, `link/*`, `server/*`, `head/*` or document (`doc/*`).

A key goes to the pane only when the box's own pi confirms the key is an editor action in its live keybindings, pi holds the terminal (its stdin is raw and it is the one foreground `pi`), and a second Escape or Ctrl+C within a second is refused. Documents are never served: a card keeps its name and reason and no capability. A refusal is `operate_refused` with a reason word and a logged `operate-refused`. Every one of these checks asks the session's bridge first (the probe): a bridge that does not answer within 1 s is asked once more under the same id and waited on 3 s more (a session mid-turn or a loaded box can hold its event loop past a second), and a probe still unanswered, or a session whose bridge the server cannot reach, is `noanswer` (the page says the session did not answer in time, try again), never `unread`; `unread` stays for a bridge that answered and could not read its editor, and `binding-unread`, `terminal`, `shell`, `boss-command`, `command` and `draft` for what it answered ([spec](specs/2026-11-21-operate-probe.md)).

Everything the box sends is treated as hostile on the controller: it is rebuilt from a schema (unknown fields dropped, keys with `..` or control characters refused with their subtree, labels as plain text, images of four types under 1 MB whose bytes match, replies capped), and what is refused is counted in `link.log` as `operate-bad-frame`. The head tower is nobody's scope, the box part included: no read, watch, key, close or answer reaches it, on the box (the owner of its key is nobody, and every route that names a unit refuses it) and on the controller (a box's key of its shape is never put in the tables).

A request admitted just before a revoke is checked once more, after the last look at the terminal, and does not write if the session has ended.

</details>

#### Pacing

The box sends whole visible screens, never row diffs: at most one every 500 ms while a screen changes and an empty "current" frame every 2 s while it is calm (so the controller's 3 s freshness holds on a slow link); the net snapshot at most once per 2 s and only when it changed. One budget of 900 envelopes a minute covers all the box's sessions; as it fills, the terminal slows to 1 s and then 2 s, then the snapshots to 4 s, and past it no bulk goes. An `accept`, `refuse`, `close` and `rep` are never held.

<details>
<summary>Details</summary>

The relay gives live traffic its own limits (1,200 envelopes and 8 MB a minute per sender and team, 3,000 a minute per team), apart from the 600 a minute queued kinds have. A page request the box does not answer in 20 s is a 504 ("the box did not answer; check before sending again").

</details>

#### Ending

The box ends a session with a `close` and a reason word the moment the grant or the scope is gone: on any roster change (the operator removed or no longer an admin of the team, the box removed), on a change of the policy (`fs.watch` on the file and its folder plus a 2 s poll of its stat, so a lowered or withdrawn `operate`, a policy that stops reading, or an `unattended` that is no more) and on a request whose recheck fails. One bad read ends operate: a roster or policy that cannot be read is no grant.

<details>
<summary>Details</summary>

A scope that narrows (an admin demoted, `box` lowered to `team`) narrows the session, and watches and terminals end when their unit leaves it. A holder that stops a team (removed, forked, left) closes the controller's sessions of it at once.

**History.** The box's server keeps `link/operate-ledger.jsonl` (mode 600, append-only, no content): per unit seen, its owner, dispatcher, role, scrubbed name, workspace label and session file path (the path never leaves the box), for 30 days and at most 2,000 rows. While the policy grants operate, the box reads its own net every 30 s, so a run that starts and ends unobserved still has a row. `GET api/transcripts` lists finished runs in scope whose files are still readable. The ledger resolves `t<id>` keys for `api/history`, `api/entry` and `api/image`; a request never supplies a path. Ordinary files must be regular `.jsonl` files in pi's session folder. For an automatic workspace tower run in `tower-sessions/`, the ledger also keeps the workspace, run and session IDs. The box checks them against the current run record on each read. If the check fails, it never looks in pi's folder for a substitute.

</details>

#### Audit

The box writes to `link.log`, never with text, keys, choices or file content: `operate-open` (team, sender, session, verdict), `operate-open-throttled`, `operate-close` (by whom, reason, seconds), `operate-watch`, `operate-mirror`, `operate-input` (action, class, unit, pane, status), `operate-read`, `operate-refused`. An `open` the box refuses opens a 10 s window for that sender on that team in which further opens are dropped unlogged, so a member with no grant cannot spend the budget or push a real operator out of the log. On an unattended box the log rotates at 8 MiB and keeps four old copies (`link.log.1` to `.4`), so an hour of typing does not push a week of audit out (an attended computer: 1 MiB, one copy). The controller writes `operate-open`, `operate-close` and, counted, `operate-send-failed` and `operate-bad-frame`.

#### Failure and backoff

No frame for 45 s greys the base (`unreachable`, "last seen …", no typing or keys) and the controller reopens after 5 s, doubling to 5 minutes; the wait resets only after a session lived 60 s. A box that closes for `policy` or `roster` shows an `ended` base, a single line (「操作權限已撤銷」, 「這台機器不讓這部裝置操作」 for a refusal shown once, or "Operating this machine has ended"), and is tried again after a minute. A refusal of the grant itself is remembered for 10 minutes and shows its line once; a refusal for "not now" (`unavailable`, a full slot, a session id seen before) is retried with the backoff and says nothing.

<details>
<summary>Details</summary>

A box that stops, is overloaded or swaps its GUI greys the base and is reopened with the backoff. A controller that is not offered a box any more (removed, attended, no `operate/1`) drops it from the map.

</details>

#### `/boss link operate`

On this computer's own page and in pi only (a slash command of the boss's typed input, no tool; a paired device's request is refused). `/boss link operate` lists the sessions that have opened (box, team, scope, state, since, pages). `/boss link operate off` ends every session and keeps operate off until `/boss link operate on`: it writes `link/operate-off.json` (`{"since": <ms>}`, mode 600, in the server's state folder), the host opens nothing and stops its clock while the file is there, across a GUI and a server that start again, and a file that is there but cannot be read as that still means off.

<details>
<summary>Details</summary>

`off` says when the file could not be written (then it is off only until the server stops); `on` says when it could not be removed (it stays off). The list says "off since <time>" while it is off.

</details>

### The work board

A main says what it is doing in one place, and a tower reads it before it routes work (`src/board.ts`, `boardauto.ts`, `boardline.ts`, `capfill.ts`, `boardread.ts`; the design is `docs/specs/2026-10-25-straw-link.md`, Work board). Since 0.134.0 the line is the main's todo list's and name's, kept in its capacity file; nothing writes it by hand. It works on one computer without Straw Link, and crosses to allies' towers when a team is set up.

#### Entries

**An entry** is `now` (1 to 120 characters, one line) and 0 to 8 checklist items (`t` of 1 to 80 characters, `done`). Whitespace folds to one space; a control or format character (an escape, a bidi override, a zero-width mark) is refused on write with the reason, never cut silently. Every reader checks the same rules and cuts again, so a file that skipped them is held to them, and a file that fails the structure check is ignored. The entry carries no name, workspace, tab, or state: a reader joins those from the net when it reads.

<details>
<summary>Details</summary>

The line sits in the main's capacity file (`line`, with the time it last changed, `at`), with the todo list's `count` of tasks done and in all and the main's name (`who`); allies get only the name and the count. The line also carries its `plan` (`src/boardplan.ts`): its open todos in checklist order, at most 20 with the count of the rest (`cut`), each with its id, subject (scrubbed as an item is), status, `owner`, the Herdr child that works on it (`agent`: pi-todo-ledger's `metadata.herdr.id`, the net's key of that subagent, kept only while `metadata.herdr.name` is still the owner, since an update of the owner alone leaves the old binding; never a pane id), the open todos it comes `after`, and its defer (`wait`: `metadata.waitsOn` and `metadata.until`), and the plan's graph. The reader checks it again (`cleanPlan`); a file an older main wrote has none and reads as before, and an older reader ignores it. The plan is local as `src` is: allies get no part of it. The head page's work board draws a line's plan in place of its checklist, layered by dependency, and the session page's todo box does the same from the session's own list, an operate box's too (its todos keep `owner`, `agent` as a rewritten key, `blockedBy`, `graph`, `waitsOn`, and `until`), when the plan says more than the checklist (a dependency, an owner, a defer, or a graph name), and there folds the whole checklist under the plan, so finished tasks, points, anchors, and the last run stay a tap away; an owner the net has (`src/planowner.ts`: its run id; on the session page also the one subagent under that main whose exact name it is, never another main's, an operated box's (its todos came through the operate sanitizer), an owner cut to its 64 characters, or the board's cut label, and no guess between two of one name) links to its session and has Focus, and one that left the net reads gone.

</details>

#### `boss_snooze({ why, for?, watch?, todo? })`

`boss_snooze({ why, for?, watch?, todo? })` snoozes the stale reminder (below, [Device capacity](#device-capacity)); it was `board_set { snooze }` until 0.134.0, when `board_set` went: a main no longer writes, overrides, or clears its line by hand, since its todo list says what it does and the line leaves with its capacity file at quit.

#### Auto-fill

Auto-fill (`src/boardauto.ts`, `src/capfill.ts`). The board fills itself in the main's own session; the server takes no part. At the end of a turn, after a tool call, and after a move in the session tree or a compaction, a main reads its todo list (the todo snapshots on its branch, the same reading as the card's todo summary: pi-todo-ledger's newest valid `todo/v1` checkpoint with the subsequent `todo/delta-v1` changes applied, else rpiv-todo's records; see [Todos](#todos)) and its name (`boss_rename`, or `/name`; pi's default name, the session id, is no name) and writes the line into its capacity file with the rest of its capacity facts.

<details>
<summary>Details</summary>

By default, `now` is `<name>: <task in progress>` (its `activeForm`, else its subject), else `<name>: next <first pending>`, else `<name>: done (n/n)`; with no todo list there is no entry, a name alone being no work (it would stay on the board after the work is gone); with no name the line has no prefix. A finished list (`done (n/n)`) is written once and goes 30 minutes later: no reader shows it after that. The items are the tasks, in progress first, then pending in id order, then completed (highest id first), at most 8. `boss_rename` refills the line at once.

When an open todo has a finite numeric `order`, the checklist and plan follow pi-todo-ledger’s saved order, breaking ties by ID and putting todos without a position last by ID.
Before each todo, sb lists its unfinished prerequisites in that same order, once each, including their own prerequisites.
It does this before taking the first 200 rows for the session, 20 open todos for the plan or 8 items for the board.
The headline still names work in progress.
Otherwise `next` names the first pending todo with no open prerequisite, no `waitsOn` and no future `until`, even beyond those limits.
If work remains but none can start, the line says `waiting`.
The order changes neither train steps nor the launch queue.

- **Scrub.** The text is cleaned (NFKC, format characters removed) and scrubbed before it is cut to the board's caps (nothing is refused, since no model wrote it for the board): an absolute path inside the session's working folder becomes relative to it; any other path (POSIX, `~/`, `$HOME/`, `%USERPROFILE%\`, `C:\`, UNC, or `../` out of the folder) becomes `…`; a URL becomes its host (`…` when it has userinfo or no host); an email address and a secret-shaped token (`sk-`, `ghp_`/`gho_`, `glpat-`, `xox?-`, `AKIA`, a JWT, `npm_`, `sk_live_`/`rk_live_`/`pk_live_`, hex of 32 or more with or without `0x`, a letters-and-digits run of 32 or more in both cases, `Password=`/`Pwd=` and its value) become `…`.

  A task that is more than half `…` is dropped, and the last of the 8 places says `(n hidden)` (marked done, so no reader counts it among the open tasks). Customer names cannot be found by pattern: that is a documented limit, and the allies' rule below bounds it. Paths with spaces and a bare `host/path` without a scheme are not recognized.
- **One gate for labels.** Every workspace label, tab label, session name, opened-by, and ledger line that an ally can read (the board and presence on the wire, a `tower` message's workspace, a confirm request's tower name, `tower_list` and `board_read` in a remote turn or an ally run, scoped to the workspaces inside the bound project, and the ally brief) goes through `allyLabel`: scrubbed first, cut last. Your own views keep the raw text.
- **One writer.** The main writes the line only when it differs from the last one it wrote, and keeps its age across a `/reload`. There is no hand-written override: `board_set`, its `auto` and its `clear` went in 0.134.0. A chatter, a demoted main, and a main that handed over (its successor's file carries the list) write none.

</details>

#### Expiry

A main's `session_shutdown` deletes its own capacity file, and with it its line, on `quit`, `new`, `resume`, and `fork`, and keeps it on `reload`; the reloaded session still deletes it at its own quit. A file whose session is not live, or no longer its tab's main, shows as `state: "ended"` until 30 minutes after its last update, then not at all. A live main that is `idle`, whose Herdr pane is not working, and whose entry was last updated over 2 hours ago shows it with `stale: true` (`board_read` and the tower's brief say so): the text is probably not what it works on now. A standing main's entry is never stale: it minds one system with no end, and its line says that system's state.

<details>
<summary>Details</summary>

The capacity watch deletes the file of a session that is not live and was not updated for 24 hours; no reader deletes files. The folder `<state dir>/board/` of older builds is neither read nor written since 0.134.0, and is left on disk untouched, as `stash/` was in 0.131.0.

</details>

#### `board_read({ scope?, device? })`

A checklist item bound to a ticket has a `ticket` field, taken from the todo’s `metadata.ticket`; the board never looks up the ticket’s title, description, or status.
The reader strips control and format characters, trims the id, accepts only ASCII letters, digits, `-`, `_`, `#`, `/`, and `.`, and keeps at most 40 characters. An empty or invalid id leaves the item unchanged.
Ticket ids stay on this computer: a line leaves for allies as the main's name and done count only, and `presence` shares no board entries (before 0.134.0 a shared `board_set` checklist could carry ids).

`board_read` defaults to `level:"list"`: one JSON line per main (name, kind, state, current work and done/total); `counts` gives pool and wait counts. Read a review thread separately with `thread`. Chatters still get `towers` alone.
`level:"query"` returns matching lines: `name` and `topic` match text, `repo` matches a repository name, and `ticket` matches a ticket id. Filters combine and ignore case. A bare `ticket` still looks up owners.
`level:"detail"` with `name` opens one row by exact name, session id (or an unambiguous prefix of at least eight characters) or peer entry id. `thread` reads one thread; `only:"waits"` reads the waits, `wait` just one. Use `only` for the other sections described below: `towers`, `threads`, `logbook`, `capacity`, `jobs`, `pool`, `held` or `holds`.
The `note` identifies remote entries as data. Full `local` rows include each live main's workspace, tab, name, `kind`, state, `now`, `items`, `lineChangedSecondsAgo` (time since the board text changed, not since the main worked); a live main with no entry shows with its name and tab alone; `stale: true` on an idle main's old entry, never on a standing main's; `kind` is the main's duty (including `releaser`), from its `sb_duty` as `tower_list` reads it, and null for a train, an ended entry, and a main that publishes none; `lead: true` marks the standing main that holds its project's lead seat (never in a remote turn); an ally's rows carry no kind. With Straw Link, `remote` lists peers (one row per ally device: `origin: "remote"`, the team's name on this computer, the device's id, short id, and label **from the roster**, `online`, `boardSecondsAgo`, and its entries). `only:"towers"` returns `towers` (what `boss_status` gave before 0.83.0: this session, this workspace and its tower, the head tower and auto mode, each tab's main and kind, and the other workspaces' towers; in a remote turn scoped and scrubbed as `tower_list` is), and `only:"logbook"` returns `logbook` (never in a remote turn: `recent`, this workspace's milestones and heads-ups of the last day, newest first, and `elsewhere`, the heads-ups open in other workspaces; see [The logbook](#the-logbook)). `scope` is `local`, `remote`, or `all`; `device` reads one ally (as `tower_send` resolves it, so an unknown or ambiguous name is an error that lists the candidates) and skips the local part. A controller's remote board row and `link:<short>` watch show `activeMinutesAgo` when the box reports that main's activity. The controller counts whole minutes on its clock; the passage of time alone neither resends the board nor wakes the watch. Remote text keeps its characters but loses control and format characters and is cut again.

#### In a remote turn

In a remote turn (any level) both `board_read` and `tower_list` are on the allowlist and answer only what the run's senders already receive: `local` holds only mains whose pane directory is inside the project the senders' teams bind (with senders of teams that bind different projects, none; an ended entry has no directory to prove it and stays out), each auto-filled entry as the allies get it (the name and the done count; its `kind` is the word `tower_list` gives the same run), `remote` only those teams' boards, and `tower_list` only the workspaces inside that project and the senders' teams. The result of a `board_read` stays in the tower's context in later runs, like any tool result; each remote line is at most 120 characters, under `origin: "remote"`, below the note.

#### Sharing

Sharing is the `board` message kind (`src/link/kinds.ts`): ephemeral, to the whole team, from any member, a kind of its own so an older client drops it as `unknown-kind` and keeps reading presence. Each entry is `(entry id, workspace label, tab label, name, now, updated, items)`; an auto-filled entry goes as the main's name and the done count (`<name> (3/5)`), no task text and no items; the id is the first 8 bytes of `sha256(device id ‖ session id)` in hex, so no local session id leaves the computer. At most 24 entries (newest first), labels and names 40 characters.

<details>
<summary>Details</summary>

The holder looks at the mains' lines (their capacity files) on its 5-second tick, once per team per 15 seconds (a change goes out within about 20 seconds): it sends the live mains whose pane directory is inside that team's project, when `share` is `status` (`presence` sends none), when the board differs from the last one it sent (compared by hash, without `ts`), when the stream (re)started or the epoch changed, and once an hour unchanged; the last bound entry going sends one empty board, which clears the allies' copy. A relay that refuses the kind (`unknown-kind`) is logged once and left alone for an hour; nobody is told. `ts` rises by at least 1 per board.

</details>

#### Holding allies' boards

The holder keeps each ally's last board in memory only (the relay gives it back at the next stream). A device that leaves the roster loses its board at once; one offline for more than 2 hours, or whose board is older than 7 days, is not shown. A board never starts a turn, enters the inbox, or reaches a main, a chatter, or the GUI.

#### On the boss's own page and in pi

On the boss's own page and in pi (`src/boardview.ts`, `server/boardpanel.ts`, `gui/board.ts`; the design is `docs/specs/2026-11-09-board-view.md`). The earlier rule, that a board never reaches the GUI, was about allies' boards, and it stands: allies' boards are never shown there. This computer's own board is, so the boss can see whether lines are cleaned up when work ends.

<details>
<summary>Details</summary>

The net snapshot carries it as `board` (like `yards`, it never goes to Straw Link, a remote turn or an operate session; the operate table refuses `board/**`): one row per live main in tab order (with its line, if it wrote one; without, its name and tab only), then one row for every line whose session is not a live main, **for as long as its file exists** (a crash leaves it; a quit takes it) (a tower's `board_read` still drops an ended entry after 30 minutes).

Rows are built with the same `lineEntries` and `joinLocal` as `board_read`, raw (the boss's own view keeps the text as `board_read` does outside a remote turn) and cut to the board's caps (the capacity folder is parsed again only when a file in it changed: its names, sizes, times and inodes are the check); a row carries when the line was written (`updated`), not its age, so the snapshot moves only when the board does.

The head tower's page has a **Situation board** section under the log (*Work board* in Geek, *Steward's journal* in Raven Keep), folded to one line (`12 lines (2 idle, 1 ended)`); open, the rows are grouped by workspace in tab order, ended ones last. A live main's name opens its session page; everything a row says is drawn as text. **Ask for a sitrep** (*Ask progress* in Geek and Raven Keep; live mains) posts the fixed English prompt to the main's input as a steering message and reads "Asked" for 60 s.

**Clear** is gone since 0.134.0: a line is its main's todo list's, and a row leaves with its main's capacity file at quit. `board/clear` answers 404, and the operate table still refuses `board/**`. The page's pool fold has **Drop** ([The work pool](#the-work-pool)).

`/boss board` prints the same rows as text, and `/boss board log` the logbook ([The logbook](#the-logbook)). Zen is unchanged.

</details>

#### Device capacity

Each main's points in use and ready work, and the device's load and budget, are on the board, so a tower or a standing main can see idle capacity, a stalled main, and a main stopped on its model quota (`src/capacity.ts`, `src/capfill.ts`, `server/capwatch.ts`, `server/capops.ts`; the design is `docs/specs/2026-11-24-capacity.md`). sb adds the points up; it does not decide what a task is worth.

<details>
<summary>Details</summary>

**Points.** Set `points` on the todo itself; sb also reads legacy `metadata.points` (0 to 10; the box rule is 2 for backend, 1 for frontend, 0.5 for work that compiles nothing). A main's points in use are the points of its in-progress todos whose `owner` is a subagent of it that runs now (1 when the todo names none), plus 1 for each running subagent no such todo names; the main itself counts nothing, and a live train no todo names counts 1. Its ready work is its pending todos whose `blockedBy` are all done and whose owner does not run; the smallest of them is what a free slot must fit.

**Priority.** Set `metadata.priority` when creating or updating a todo: `low`, `normal` (the default), `high`, or `urgent`.
To create an `urgent` todo, raise a todo to `urgent`, or change its `metadata.ticket` while it stays urgent, use a turn the boss started. `bossTurn: true` means the user's own input started the current turn from idle; it does not mean the last visible text is the user's or that the user gave general approval. Input sent during an automatic turn does not count. In a child session only a later prompt submitted at its terminal counts, not the launch brief. Alternatively, the latest successful read for that ticket on the current session branch must report Urgent (`team_work` start or pickup, or `ttt` show). A result without priority is not proof. A relayed request, a label or shell output does not count. Check whether the edit was accepted.
Rotation, handover, fork and adoption keep an urgent todo's tier when sb handed the recipient that source and the same uid was urgent there. A fresh urgent pool post needs the poster's own proof; a move to the pool needs the matching urgent todo in the source ledger. The claimant keeps the tier sb verified at post.
The ordering rule subtracts one aging step from the queue time for low work, two for normal and three for high; the earliest result wins, then the earlier queue time, then the id. Urgent comes first.
Record a dependency before dispatch, and only when one todo really cannot proceed without another. If `#7` needs `#2`, use `todo {action:"update",id:7,addBlockedBy:[2]}`. A prerequisite inherits the earliest ordering key and highest effective tier of the work waiting on it, through the whole `blockedBy` chain, never the reverse. If `#7` becomes urgent, `#2` inherits urgency, but `#7` still waits for `#2`. Independent todos need their own priority. Bind each `subagent` launch using its open todo's UID or `<session8>#<id>` in `item`.

Read `board_read {only:"priority"}` before acting on a queued launch. This read-only view is private to the current local main. Omit `scope` and `device`; to narrow the todos and tickets, use `name:"#7"` or the todo UID. After raising `#7`, read `#2` or its UID to verify the prerequisite's promotion. `own` is the saved tier (or its default), `effective` includes inheritance, and `launch` also applies the boss-turn floor of `high`. `queued` is the ticket's tier, including its original floor and any promotion from published todo data. A promotion takes effect on the next queue read with matching current todo data, without changing `queuedAt` or launching anything. `verified: true` means the ticket matches the open todo by id and UID and its tier is at least the current effective tier. An old ticket without a UID cannot refresh from the ledger.

Before starting, check `blockers` and the ticket state. `ledger: "unavailable"` does not establish readiness. Compare the intended launch name to `running`, ignoring case, even if its ticket is gone. `running: null` means host status is unknown: check the host. If the ticket is unverified, check the todo binding and ledger. Never probe with `subagent`, cancel and requeue to refresh priority, or repeat a `starting` or `running` launch. Only proceed when the todo is ready and no active name matches. Then call `subagent` once with the same name and `item` if the ticket is `granted` and the grant is still live, or if it is `waiting`, verified, and the todo is effectively `urgent`. Of the tiers, only effective `urgent` can bypass attended red; `high` still waits for admission, and unattended budgets still apply.

**The files.** A main's own session writes `<state dir>/capacity/<session>.json` from its todo list (and its board line) and its pause, whenever either moves, and deletes it at its quit (not at a `/reload`). Once a minute the primary sb server, with no model, joins the files with the subagents it sees running and writes the device row `capacity/_device.json`: the points, `capacity.budget` from `config.json` (unset: the numbers show and nothing is flagged under capacity), the 1-minute load average and the core count, the ready count and the smallest ready points, the open todos, whether the device is unattended, and each main's numbers, pause and stale mark. A row over 5 minutes old is no reading.

**Where it shows.** `board_read` with `level:"detail"` shows the selected main's `points`, `ready` and `paused` (`quota · resumes 16:02`) on its `local` row, with launches in the red gate's queue under `queued` (never in a remote turn). Use `only:"capacity"` for device totals (a remote turn names only the paused mains its rows show); `/boss board` prints the device line (`capacity 6 / 20 pts · load 0.24 / 32 cores · ready 5 · under 42 min · 1 paused`; at full load it adds the level's minutes, the readings that hold red, and the launch queue, `red 12 min (swap +6.3 % RAM/10 min) · 4 queued (1 high, 3 normal)`) under its head and the numbers on each row, with a main's queued launches (`queued web-test`); the head page's board fold and rows carry the same. Allies get it with the board (below).

**The supply board.** On the head page the device row is drawn as a tray (`gui/supply.ts`, `docs/specs/2026-11-24-capacity-supply/spec.md`): one slot per budget point, each deployed unit a chip over its points (its name and points from the device row's `units`, kept on this computer only and never in `board_read`, the link, a remote turn, or the operate slice), free slots that pulse only while the device is flagged under capacity (none under reduced motion or calm), the free count, and the barracks with the ready work; with no budget only the deployed chips. The fold carries mini slots; each main shows its kind's insignia, its unit chips and ready count (one line `6 pts · 5 ready` on a phone), a moon beside a quota pause and an hourglass before a stale main's word; teammate devices follow, online or out of touch, their capacity unknown. Raven Keep draws it as candle graves, the keep's gate, a shut coffin and circling crows; Geek keeps the plain lines; Zen shows none of it.

**Admission.** sb caps no worker by count. On an attended device (a person at it: no unattended policy file) no budget holds a `worker` back (only full load does: the red gate below), and `capacity.budget` there only feeds the board, the supply tray, and the capacity notices. On an unattended device with `capacity.budget` set, a `worker` subagent starts only while the device row's points (under 5 minutes old), the device's reservations, and its own weight fit the budget: the points of the main's own todo whose `owner` is the subagent's `name` (case- and space-folded; 1 when none, or when that todo is completed). The launch writes its reservation first (`capacity/_reserved/<id>.json`, one file each, renamed into place, naming its main and the worker) and reads the device row and the sum after, so two mains of the device that launch at once see each other, and one refused leaves nothing. A reservation counts past its launch's result until the row a main reads shows that worker running under that main (the row keeps each main's sampled workers, locally only), sampled after the launch; a main whose row is older counts it still. A failed launch, or one whose turn ended without a result, frees it at once, and one no row showed expires 10 minutes after its launch. A main the row does not list (another Herdr slot, or not sampled yet), and any main while no fresh row exists, reserves device-wide all the same and adds its own running workers from pi-herdr-agents' registry, which no row counts. The budget is read from `config.json` at each admission, so a change applies without a restart; with none set nothing is held back (sb has no figure of its own). A light, API-bound worker's todo may weigh 0.25. The refusal: `sb: the device runs 1 of its 2 capacity points, 0.5 more held by launches it does not count yet: this worker needs 2. …`. A worker a teammate's box opens for its controller ([below](#a-worker-opened-for-the-device)) passes the same admission against `capacity.budget`, on an attended device too, and its reservation is the box's own. So does a link job a controller sends a box ([above](#link-jobs-and-evidence)), with its declared `points` (1 by default); while it runs, its pool script claim `script:job-<id8>` counts those points, and it waits in the queue while there is no room.

**A standing main moves a box's cap.** A standing main of an attended computer may move a linked unattended box's worker cap by up to 2 points either way of the box's own `capacity.budget` without asking the boss (the boss's decision of 2026-12-06; more than that is still the boss's): `capacity_adjust {device, delta, why}`, active only for a standing main of an attended computer with Straw Link set up (`src/capadjusttool.ts`), so no other main's tools grow. The sb server takes it only from a main of this computer whose pane says `sb_role=main` and `sb_duty=standing`, never from a run, and only for an unattended teammate whose fresh `caps` list `cap.adjust` (`src/server/capadjustops.ts`); it goes as the queued `tower` kind's eighth field (`src/link/capwire.ts`), so the relay needs no new kind. The box takes it with a remote stop's checks (this device unattended, the sender an attended member it trusts at `dispatch` now, the request under 15 minutes old; `src/link/holdadjust.ts`) and keeps it in `capacity/_adjust.json` as `{base, delta, by: {device, label, main}, why, at}` (`src/capadjust.ts`): the cap is base + delta inside [max(1, base − 2), base + 2] (never below 1; a base of 1 or less has no room down) and under `capacity.max` when the boss set one, so a repeated call does not drift; `delta` 0 removes it, and a boss change of `capacity.budget` voids it and removes the file, so putting the old figure back does not revive it (a config.json that cannot be read voids nothing). The box's towers get a quiet line in their digest, read at their next run and waking none: `cap 5 (boss 4, +1) by mac · standing: <why>`. Every reader of the budget reads the moved figure: admission, the box's worker door, pool claims, and the device row, whose line names it (`capacity 3 / 5 pts (boss 4, +1 by mac · standing) · …`) and whose `board_read` section carries `adjust {base, delta, by, why, secondsAgo}`. The caller gets the box's answer within 30 s (`box-2 (k3f9qa) now caps its workers at 5 points (its boss's 4, +1).`, or the refusal with its reason), or is told it was sent and gets the answer later as a notice from its workspace's tower identity. The box's `server.log` has `cap-adjust`, and its `link.log` `cap-adjust-in` with the verdict.

**The red gate.** On an attended device, while the device row (under 5 minutes old) reads `red`, a `worker` launch waits in the launch queue (`src/capqueue.ts`; the design is §2 of `docs/specs/2026-12-05-load-gate.md`) instead of starting; green, amber, a row with no level and no fresh row let every launch start, so a reading that fails counts as green. While the device is red, a `writer` queues if memory pressure still prevents it from leaving red: available memory is below 13 %, swap grew by at least 2.5 % of RAM in ten minutes, or Linux memory PSI full avg60 is at least 2. Once all known memory readings clear those thresholds, CPU load alone does not hold the writer. Never held: a launch whose todo is `urgent` (its own tier, which sb checked when the todo was written, or the tier of a todo waiting on it), a train's own step, readers, scouts, planners, reviewers and visual testers, a resume, the boss's and the mains' own turns, and a launch from a session that is itself a subagent (`PI_SUBAGENT_ID`: its parent waits on it; each at red is logged `admit-delegated`). A held launch gets a ticket, `capacity/_queue/<id>.json` (its main, the worker's name, the todo and its open prerequisites, the tier, the points, the queue time), one per main and name, and the refusal names first the readings that hold red, each at or over its clear figure, with its red and clear figures, then how red clears, the readings under their clear figures, which memory figure it reads, and its place (`src/redwhy.ts`): `sb: this computer is under full load (red for 54 min). Holding it red: swap grew 6.3 % of RAM (3 GB) in 10 min (red ≥ 5, clears < 2.5). Red leaves to amber once every reading stays under its clear figure for 10 min. Under their clear figures: memory available 19.2 %; load 6.7 on 14 cores (0.48 per core). Memory available is Node's process.availableMemory() (MemAvailable on Linux) as a share of RAM; … The launch of «web-test» (normal) waits as 2nd of 4. Do other work; …`; for a bound ticket the refusal names the todo and any open prerequisites, and points to `board_read {only:"priority"}`. A ticket without a UID uses the older message, with `It starts only after todo #1 is done` if a prerequisite is open. The tier is the todo's effective tier, `high` at least in a turn the boss's input started; a later call with the same name keeps the queue time and may raise the tier, never lower it. At each capacity look the primary sb server grants tickets in the priority order above, with its 60-minute step: none at red, one a minute at amber, up to three a look at green, and never one whose todo waits on a prerequisite still open (a prerequisite another ticket of the same main launches takes its dependent's place). At a red that does not clear, a ticket that has waited 60 awake minutes is granted all the same, one every 15 awake minutes for the whole device, first in that order (`admit-granted level=red why=maxwait`): the time the computer slept does not count, as the server saw it between two of its looks (a look over a minute past its interval, or the monotonic clock stopped; see awake time under the load monitor) or across its own restart (the last look, kept in `_sent.json`, over two minutes before its first), and keeps it in `capacity/_slept.json` for 14 days, 500 spans at most, the two oldest merged past that (`server/awake.ts`; boss Q6 of `docs/specs/2026-12-09-load-allocation.md`), so a ticket queued before a three-hour sleep or a weekend with the lid closed is not granted at the wake, nor a second one there because wall time passed since the last. A grant is one `kind=capacity_grant` message to the main (`sb: «web-test» may start now; call subagent with that name within 10 min.`), and is valid for 10 minutes of wall time from issuance. Before calling `subagent` with the same name, use the readiness and running checks under Priority above. sb checks the grant again at the call: a second call of the same name while its first launch is starting is refused (`sb: «web-test» is already starting on its grant; …`), and a todo that gained an open prerequisite since the grant queues with that refusal instead of passing. While that launch runs (5 minutes at most) its ticket is marked starting, and the server neither grants it again nor counts its grant; the ticket goes once the launch starts and stays when it fails. A grant whose message reached nobody is sent again while it lives and never counts as unused. A grant left unused for 10 minutes returns to the queue with its queue time kept, and a second drops the ticket, as does its todo being done or deleted, and the main is told why; a ticket whose main has been off the broker's list for 5 minutes goes silently. The queue never stops running work. A main can withdraw its own ticket with `subagent_cancel` by name, even after a grant, until the launch starts. If a child of that name is running, the tool cancels the child instead. The next capacity look passes a surrendered live grant to the next eligible ticket. `server.log` gets `admit-queued`, `admit-granted` (its wait in wall time, `waitedMs`, and in awake time, `awakeMs`), `admit-started`, `admit-dropped` and `admit-delegated`, and `cli.mjs capacity waits` reads the awake waits per tier from the grants. An unattended device keeps its points budget instead.

**The pause seam.** A main stopped on its model quota cannot write the board itself, so the extension in its session marks it: pi-agent-basic emits `straw-boss:pause` on pi's in-process event bus, `{ v: 1, state: "paused" | "resumed", reason: "quota", until?: <epoch ms>, detail?: <at most 120 characters> }`, and sb, which imports nothing of basic, marks the main paused until `resumed` comes or the session starts a new turn. A `/reload` keeps the mark, and a paused main is never stale.

A scheduled todo can wait until `metadata.until` (ISO date or datetime; dates without a time start at midnight UTC). For an undated wait, set `metadata.waitsOn` to the name of the person you need; clear it when they reply. The name stays local. While either wait applies, the todo remains open but is neither ready nor a reason to mark the main stale. A running monitor or an active loop of the main also prevents a stale notice, and so does a `boss_watch` it owns until that watch's first change. The main can snooze the reminder ([spec](specs/2026-11-28-stale-snooze.md)): `boss_snooze { why, for?, watch?, todo? }` holds it for `for` (`30m`, 1 minute to 24 hours), or until `watch`, one of the main's own `boss_watch` keys, sends its next change (24 hours at the latest), for the whole main or for the open todo `todo`. A new snooze of the same scope replaces the old one, and a snoozed todo is still ready work (defer it to take it out of both). When a snooze ends and the main has not moved since, the reminder comes at the next look; a snooze on a watch that ended ends when the watch ended. `boss_snooze` keeps a snooze only when the sb server answers and runs the reminder (an older server, and the server of a Herdr slot other than the primary, which runs none, are named, and nothing is kept), the session is still its tab's main when the answer comes, and its file is written. The capacity file lists every open todo of the main's ledger, read apart from the board's own 200 rows, so any of them can be snoozed; past its 5,000 the file keeps the count, and the todos it could not list are unanswered work unless they are all deferred past now (the file lists the soonest due first and keeps when the first left out is due); a todo snoozed on its own is always among those listed. The snoozes stay on this computer: the main's capacity file keeps them across a `/reload`, and `board_read` (`snoozed`, never in a teammate's turn), `/boss board` (`snoozed until 14:30: CI runs`), and the head page's rows show them.

**Flags.** `under`: a budget is set, the points plus the smallest ready todo fit in it, and the load is under 0.7 per core, for 10 minutes. `stale`: on an unattended device, a main with open todos that runs nothing (no running subagent or train, no points in use: a main commanding work is never stale) and whose session file and board entry have both not moved for 30 minutes, unless its pane is working or a dialog is open (`blocked` pane or `waiting` session); the same exceptions apply elsewhere under the 2-hour rule above, which counts the main's last move when it has open work and no board entry. The board's auto line is `done` only when the whole ledger is, not only its first 200 rows. The session file counts by its newest entry that is not the main's taking of a stale notice (below). The watch reads a session file's end and a capacity file again only when the file changed, so a minute of 20 unchanged mains costs about 2 ms. The two spans are `capacity.staleUnattendedMinutes` (30) and `capacity.staleMinutes` (120) in `config.json`, read once a minute. A main whose Herdr pane is working (`agent_status`) is never stale: it is moving (2026-11-26; the boss: 「herdr state 還在 working 的 agent 不必被詢問」). Where the device row is read, its stale mark replaces the board's own. `quota`: paused. `device-silent`, judged on the receiving side: an ally device whose last board had open work and that went offline, or whose board, when it carries capacity, is over 30 minutes old. Only over the time this device watched (boss 2026-12-06; field: this Mac slept, and at its wakes four devices read silent at 05:50 and escalated at 07:51, all false): the watch breaks when the wall clock moved over 3 minutes more than the monotonic clock between two looks (the computer slept, on Linux, whose monotonic clock stops; on macOS Node's runs on through a sleep) or two looks are 10 minutes apart (slept, or the server stood still), and while this device's relay stream for that team is down (a reconnect within 3 minutes keeps the watch, so a relay that drops streams often cannot hide a silence); an offline device then counts after 5 minutes of watching, an old board after 30, and a restart within 10 minutes keeps the watch. Two clock reads a look, no process spawned; a break logs `capacity-observer-away`. On an unattended device the server logs `capacity-not-stale` with the reason (`pause`, `background` for a monitor or an armed loop, `working`, `dialog`, `watch`, `snooze`, or `deferred` when every open todo waits) for each main with open todos, once and again only when the reason changes: it explains a silent box main from its log and changes no rule.

**The load monitor.** Once a minute the primary sb server samples this machine on an unref'd timer, with Node built-ins only and no process spawned per sample (`server/loadsampler.ts`, `server/load.ts`; the design is §3 and §8 of `docs/specs/2026-12-03-priority-load.md`). It reads the load per core on macOS and Linux, and on Windows, whose load reads 0, the busy share of all cores from the change in `os.cpus()` since the last sample; the memory available from `process.availableMemory()`, or on Linux from one read of `/proc/meminfo`, which gives the swap too; allocated swap on macOS from the sizes of `swapfile*` in `/System/Volumes/VM` (one `sysctl` every 10 minutes records used swap for comparison only); and the server's own CPU share, memory and event-loop delay. A reading that throws, is not a number, or does not exist on the platform is unknown: it counts as green, and `load-metric-unknown` is logged once per server run with the metric, the platform and why. A sample still running when the next is due is skipped. Each sample gives the device a pressure level (`pressureOf` in `src/capacity.ts`): `amber` at 1 per core (85 % busy on Windows) or under 25 % memory on 2 samples in a row, `red` at 2 per core (97 % busy) or under 10 % memory held 3 minutes. Amber leaves to green under 0.85 per core (75 % busy) and at 30 % memory held 5 minutes; red leaves only to amber, under 1.75 per core (90 % busy) and at 13 % memory held 10 minutes. A level once entered holds that long even when the readings clear at once, and readings between a level's leave and enter figures change nothing. To try a shorter red on one Mac, write the start time (13 digits, Unix milliseconds) to `<state dir>/capacity/load/red-trial-start` on that Mac only.
For 168 hours from that instant, including sleep and restarts, red must last at least 5 minutes and all readings must stay clear for 5 minutes. Entry still takes 3 minutes and swap growth still looks back 10 minutes.
Only samples in that window carry `redTrialStart` in the local day file. A missing, unreadable, invalid, future or expired start, or any other platform, uses the usual 10 minutes.
The sampler saves its level, consecutive hot sample count and hold times in `<state dir>/capacity/load/pressure.json`. On restart it uses that history only if the last sample is less than 10 minutes old. A restored red keeps the launch gate closed even before the first new sample. If the file is missing, invalid or too old, the sampler starts fresh; the initial reading is not a recovery. Each sample is one JSON line in `<state dir>/capacity/load/<YYYY-MM-DD>.jsonl` (the local date, kept 14 days); `server.log` gets `capacity-pressure` at each change of level and every 10 minutes, and `server-health` when the event loop stalled over a second. Awake time (`server/awake.ts`): the clocks cannot tell a sleep alone, since Linux's monotonic clock stops in a suspend but on macOS Node's (`performance.now()`, CLOCK_MONOTONIC_RAW) runs on while the Mac sleeps. So every looker (the sampler each minute, the capacity watch each minute, a waiter every 2.5 s, a holder's 30 s heartbeat, the measured slots' procs tick) counts a step more than 60 s past its interval as asleep or stood still, with no awake time, unless the monotonic clock moved 60 s or more less than the wall clock in it (Linux), where its own gap is the awake part; an on-time step counts the smaller of the two clocks' gaps. On the Mac this costs the awake time of the last interval before a sleep, and a stall over the interval plus a minute counts as asleep: in waits, holds and the red notice both only make a grant or a notice later, never earlier. A stall is still no sleep for the levels: over a late step the sampler compares the CPU tick time per core of `os.cpus()`, which stops while the computer sleeps and runs through a stall, and only a step whose ticks (or monotonic clock) moved over 60 s less than the wall clock is a sleep; the ticks are saved in `pressure.json`, so a restart tells the same, and unknown ticks across a restart tell no sleep. A capacity look that runs over its interval logs `capacity-look-slow` (`ms`, `everyMs`), since the step after it counts asleep. A sampler step a minute or more of which was asleep, or a restart's first sample over two minutes after the last one in `pressure.json` (`restart: true`), when the computer slept in it, is logged once as `device-slept` (`from`, `to`, `wallMs`, `awakeMs`), and the sample after it carries `asleepMs`; that sample and those within 5 awake minutes of it carry `waking: true` and neither enter nor leave a level, so the load of everything waking at once (12-09: 365 on 14 cores) keeps the level of before the sleep, and their event-loop delay, which is the sleep, raises no `server-health`. After a stall or a restart alone no sample is waking: the levels count at once. Figures held before the sleep (red's 3 minutes, a level's clear time) start over after it (§4 of `docs/specs/2026-12-09-load-allocation.md`). The capacity watch reads the latest sample instead of its own load while it is under 5 awake minutes old (its wall age less the spans the watch saw asleep), so the device row carries `pressure`, the device line shows `amber` or `red`, and the watch's first look after the server's own sleep keeps the level of before it rather than writing a row with none, which would read green and end the heavy slots' wake. Swap growth is the rise from the smallest reading in the last 10 minutes (up to 11 samples). Growth of 2 % of RAM, swap size of 50 % of RAM, or Linux memory PSI `some avg60` of 10 can also enter amber; all three must fall below 1 %, 40 % and 5 respectively to leave. Growth of 5 % or PSI `full avg60` of 5 can enter red; both must fall below 2.5 % and 2 to leave. The same timing applies. Swap size alone never enters red. At `red` an attended device's `worker` launches wait in the launch queue (the red gate above), and the heavy-job slots below shrink with the level. `cli.mjs capacity load [--since 24h] [--json]` prints the hourly load, memory, swap, minutes at each level, minutes asleep (counted at no level) and the server's health from the samples, and `cli.mjs capacity waits` the hours at each level and the admission waits per tier in awake time.

**Heavy-job slots.** A test run, a build, a type-check or a browser automation run takes one of the machine's heavy slots while it runs, so a few suites at once cannot oversubscribe the machine (`src/heavy.ts`, `src/heavyslots.ts`, `src/heavyguard.ts`; the design is §4 of `docs/specs/2026-12-05-load-gate.md`). `heavyOf` parses shell syntax for `bash` and `MonitorCreate` without running a process. It checks each command's program and arguments after removing wrappers such as `env`, `sudo`, `xargs` and `npx`. A quoted message, a comment, or a heredoc written to a file does not run the commands it names. Command substitutions and function calls count, as does script text passed to a shell: for example, `bash -c`, `eval`, a heredoc piped to `sh`, or a script written and run in the same call. If parsing fails, raw text can still identify a heavy command. The table covers: test runners (`vitest`, `jest`, `pytest`, `playwright test`, `go test`, `dotnet test`, `npm test`, `npm run test*` and the like), builds (`tsc`, `vue-tsc`, `dotnet build`, `cargo build`, `make`, `docker build`, `next build`, `vite build`, `npm run build*`, `check*`, `typecheck*`, `lint*`), and browser runs (other `playwright` subcommands, a headless Chrome). A `--version` or `--help` read and `agent-browser` are not heavy, and neither is a command with any segment that serves, watches or waits on a person, since its slot would be held for as long as it runs (`npm run build && npm run start`): a dev or preview server (`next dev`, `next start`, a bare `vite`, `vite preview`, `npm run dev`, `npm start`, a `serve` or `preview` script), `docker compose up` without `-d`, `dotnet run`, `dotnet watch`, `cargo run`, `go run`, a watcher (`--watch`, `vitest watch`; `--watch=false` watches nothing), `playwright show-report`, `show-trace`, `codegen` or `open`, and any `--ui`; `capacity.heavy: { add, skip }` in `config.json` adds or drops segments by regex. The machine has `min(cores / 4, memory GiB / 12)` slots, 1 to 8 (`capacity.heavySlots` sets the number, up to 64; 0 turns the slots off, and what waits then runs with none). All of them are in force at green, one fewer at amber, one at red, read from the device row at each look. A shrink takes back nothing: holders finish, and no new one starts until the count is under the slots in force. The table is `<state dir>/locks/heavy/`: one `<k>.lock` per held slot, made by the hard-link step of the train gate's named locks, whose body names the holder, and one `wait/<id>.json` per waiter. A waiter looks every 2 s (plus up to 0.5 s) and takes a free slot only when it is among the first waiters in work order, as many as there are free slots, with a 10-minute aging step (`orderKey`: three steps for `high`, two for `normal`, one for `low`); `urgent` goes first and still waits for a slot. A worker's tier is `SB_TIER`, which its launch script exports with `SB_TODO` (its todo's uid) from its admission: its todo's effective tier (raised by the todos that wait on it), `high` at least in a turn the boss started, and at least the launching subagent's own tier for a subagent's launch; a session without it is `normal`. A command in a turn the boss started (in a subagent only a prompt typed at its terminal, never its launch brief), a tower's, and a tower run's of this device take a slot at once even when every slot is held, and count as holders; an ally run, which another device asked for, waits in line. Liveness spawns nothing: a holder refreshes its file every 30 s, and it is dead once `process.kill(pid, 0)` fails or its file is over 3 minutes old; a holder whose file was taken over while it stalled keeps running and takes its slot back at a heartbeat that finds it free. A waiter's look that comes over 60 s past its 2.5 s interval or a holder's heartbeat over 90 s late (by the wall clock or the monotonic one), or a first look that finds the device row between 5 minutes and 6 hours old (with nothing held or waiting across the sleep too), means the machine slept or stood still (a closed lid, a stalled event loop), and so did the heartbeats and the server's device row. The look or beat that finds it touches `locks/heavy/wake` (a first look does not when there is no row or a mark newer than it, so a server that is gone gives one quiet minute; a mark up to a minute ahead of a clock set back counts as now, one further ahead as none, and a new wake overwrites it), and for the next 60 s every process's look evicts no holder or waiter (one counts while its pid lives, whatever its file's age), reads a device row up to 6 hours old as the level it carries instead of green, and takes no slot, so the holders refresh and the server writes a fresh row first (the design is §4 of `docs/specs/2026-12-09-load-allocation.md`). Past the minute the wake holds while the primary server's record names a live pid and it has written no row since the mark, 5 minutes after the mark at most. A command of the boss's own turn or a tower still passes at once; a row over 6 hours old reads green, and so does one over 5 minutes old once the wake is over. A heavy `bash` call waits inside sb's `tool_call` (the status line reads `waiting for a heavy slot · 2nd of 3 · matched: dotnet test`; Escape ends the wait) and holds the slot until its result, which then begins with `sb: waited 3 min 12 s for a heavy slot (red: 1 of 3 slots; ahead: train web #4).`; heavy calls of one batch share one slot, since pi runs every call's preflight before any of them runs. A heavy `MonitorCreate` is rewritten to `cli.mjs heavy run --class <c> --tier <t> --session <id> --name <n> --label <l> -- sh -c '<command>'`, which waits (with a JSON progress line once a minute), runs the command in a process group of its own, and holds the slot for the group's life; it finds the matched rule again from the command, so the wrapper passes no `--matched <m>`. A command sb lets run carries `SB_HEAVY_HELD`, so a heavy command inside it takes no second slot. Both rewrites change the call's own input in place and keep the two forms pi-todo-ledger's contract reads as sb's ("sb's wrapper forms", pinned by `tests/heavyguard-contract.test.ts`), so the ledger, whose `tool_call` handler must run before sb's, witnesses the command the agent wrote; a ledger heard loading after sb gets one warning to list it first in `settings.json`. A train gate's `run` step whose command is heavy takes its named lock first and then a slot as a `high` request, runs the command with `SB_HEAVY_HELD`, and lets the slot go when the command ends, so its verify and poll hold none; the lock stays to the outcome line. `cli.mjs heavy list [--json]` prints the holders and the waiters; `/boss board` prints `heavy 3/3: web vitest (web-test, 4 min) · train web #4 (2 min) · 2 waiting` under the device line; `server.log` gets `heavy-taken`, `heavy-bypass`, `heavy-released`, `heavy-lost`, `heavy-retaken` and `heavy-wake` (with the gap); `heavy-taken` and `heavy-released` carry the awake time of the wait and the hold (`awakeMs`, the awake time of each look and heartbeat summed, with the load monitor's rule for awake time) beside the wall time (`waitedMs`, `heldMs`). If the wall clock is set back, the reported hold (`heldMs`, or `wallMs` in slot measurements) cannot be shorter than the time already measured awake. A table that cannot be read gates nothing, and a pi outside Herdr takes no slot.

**When the same check is already running.** If a heavy check is queued or running, a second `bash` or `MonitorCreate` call can get `sb: not run` before it takes a slot.
If the notice names a running check, wait for it to finish and run it again if the todo still needs it.
If sb is still removing the previous reservation after four retries, the notice asks you to retry the check.
Only the run pi-todo-ledger witnesses can count toward the todo.

For both calls, pi-todo-ledger must send `todo:attempt` for the same todo, clean checkout, commit and check steps before sb wraps the command.
The first call must belong to the same session or to a child this session launched directly on that todo.
Siblings run independently, as do train gates, towers and the boss's own turns.
Commands that may redirect input also run separately: `make -f - test < a.mk` and `make -f - test < b.mk` read different makefiles.
The process that removes a reservation holds a file lock through `node:sqlite`. The operating system releases the lock if the process exits.
With no matching notification or no `node:sqlite` support, sb applies only the usual slot rules.

The board activity and the main's watch notification show the queue position and the match, for example `queued for heavy slot 2 of 3 (matched: dotnet test)`. While a child waits for a heavy slot, sb shows its place in the queue instead of reporting a stall or asking it to finish. Every 50 minutes it tells the parent which child is still waiting, its place and how long it has waited. The message keeps the parent's one-hour prompt cache warm; no action is needed. If the main's own command is queued, the capacity watch does not report it stale. It sends the 50-minute note only to that main, and only when its pane is no longer working and the command is still queued. A brief gap in queue readings does not restart the clock for the same ticket. When the wait ends, the idle clock starts over, even if the command has not printed anything yet.

**Caps by level.** A heavy command that waits in line also gets its runner's worker count when it takes its slot, from the level at that moment (`src/heavycaps.ts`; §1 of `docs/specs/2026-12-09-load-allocation.md`): `T` at green (the job threads of [the subagent host](#the-subagent-host), four on a 14-core machine with three slots), half of it at amber, 1 at red. A `bash` call's prefix exports them after `SB_HEAVY_HELD`, `heavy run` sets them in its program's environment, and a train gate's heavy `run` step gets them too; calls that share one slot keep the level it was taken at, and a run already started keeps what it got. Each runner gets the variables it reads: `VITEST_MAX_WORKERS`, `VITEST_MAX_THREADS` and `VITEST_MAX_FORKS` for Vitest (a lowered pool maximum brings `VITEST_MIN_THREADS` or `VITEST_MIN_FORKS` of 1, since Vitest 2 and 3 default the minimum to cores minus one and refuse one above the maximum), `PYTEST_XDIST_AUTO_NUM_WORKERS` for pytest, `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS` and `NEXTEST_TEST_THREADS` for `cargo test`, `GOMAXPROCS` for `go` (its `-p` and `-parallel` follow it), `DOTNET_PROCESSOR_COUNT` for `dotnet`, `MAKEFLAGS` and `CMAKE_BUILD_PARALLEL_LEVEL` for `make`, and `SB_JOB_THREADS` beside them; `tsc` and `vue-tsc` get none, and a runner behind a package script or a program sb does not know gets every one. A value only lowers: one the session already has that is no higher stays, and an assignment in the command itself (`VITEST_MAX_WORKERS=8 vitest run`) is kept and logged `heavy-cap-kept`. A `bash` result, a monitor's output and a train step's log then begin with what was set: `sb: red, so this run gets 1 worker (VITEST_MAX_WORKERS=1, VITEST_MAX_THREADS=1, VITEST_MAX_FORKS=1 and 1 more).` The boss's own turns and towers get no caps, and `capacity.jobThreads: 0` turns them off with the launch exports. Jest and Playwright read no variable: a project's config can read `SB_JOB_THREADS` (`workers: Number(process.env.SB_JOB_THREADS) || 4`).

**Measured slots.** The primary sb server measures what each heavy-slot holder really uses, from the process table its owner registry already reads every 10 s with one more column (`rss`) (`src/server/slotuse.ts`; §2 of `docs/specs/2026-12-09-load-allocation.md`). For a `heavy run` or train-gate holder the table already gives the holder pid's descendants; measuring them starts no process. A `bash` call's holder is its pi, whose descendants include its MCP servers and monitors, so the call's prefix also exports `SB_HEAVY_ID=<holder id>` and the slot is marked as such (`tree: "marked"`); its tree is the processes that carry that id, read once per process through the registry's marker cache (`ps -E`, only for the processes below that pi), and what they started, never the pi's other children. macOS shows no environment for Apple's own shells, so such a tree is found through the programs they start: undercounted, never overcounted. Per holder and tick: the process count, the summed RSS and the CPU seconds summed over the tree (a process that left keeps the CPU it was last seen with), their peaks, the cores of the last awake minute, and the awake time held: each tick adds its awake time with the load monitor's rule (a tick over 90 s after the last adds nothing unless the monotonic clock stopped), so a sleep adds nothing. `<state dir>/capacity/_heavy-usage.json` is written once a minute while something is held; when a hold is gone, `server.log` gets `heavy-measured id= label= class= session= tree= awakeMs= wallMs= cpuS= peakRssMb= peakProcs=` once, with `cap=` when the lock records a worker cap. A holder whose file went stale but is still there with its pid alive (after a sleep) is not gone. `/boss board` and `cli.mjs heavy list` show the use (`heavy 1/1: web vitest (web-test, 42 min awake, 6.3 cores, 7.1 GB, 31 procs)`); a usage file over 2 minutes old shows none. Nothing in the file, the line or the log names a process: the label is the slot table's.

**Events.** Entering a flag is one notice (`capacity <flag> · main "<name>" · <numbers>`) to the tower that hears of the main's workspace (as the stall watch finds it; the head tower for an ally device; since 0.135.0 a `quota` pause or its resume, which need nothing of a tower, reaches it only when no standing or holding main took it, or when `towerRuns.direct` is `false`) and one `kind=capacity_notice` message to this device's standing main, if there is one, and for `under` and `stale` to the main itself unless its Herdr pane is working or a dialog is open. Only the owner's copy gives [instructions](specs/2026-11-26-just-in-time-prompts.md) for missing permission: ask once with `ask_user_question` in a local turn with the boss online, a UI and auto off. Otherwise, and always on standing duty, park a new request once via `call_tower` (`why: blocked`, `boss`). Held devices keep their own instructions. If a grant or stale notice already woke the owner on this check, only observers get `under`. Under capacity is told for each main whose smallest ready todo fits, and stale only for a main with open todos. The stale notice names the unanswered todos (`capacity stale · main "api" · 2 open todos unanswered: #3 "deploy the api", #5 "review the docs" · work board line unchanged for 124 min · …`; this is the age of the board line on an attended device, not time since the main last worked; after a snooze, `its snooze ended at 14:30 ("CI runs")` first), and the main's copy ends with how to snooze it (`· or snooze this reminder: boss_snooze {why, for: "30m"}; …`). A stale episode is the main's last move and its open todos: while both stay as they were at its last notice, the main alone is told again each span after that notice, whatever the looks in between saw. A snooze that ended starts a new episode, once per snooze (the end the server first saw holds, across later watch lines and a restart); once that notice is told, the snooze's end routes nothing again. Receiving a stale or recovery reminder does not reset this clock: the notice's own entry in the main's session file (the server's message, `kind=capacity_notice`) and what the main writes in that turn before it calls a tool or real input comes (a user message, or an intercom message other than the notice; an extension's context is none) are no move; a tool call, or anything after real input, is. A move the end of the file no longer holds stays the one last known. A main whose pane is working is never stale, whatever these marks say. Most flags of the same main or device are told at most once per 30 minutes (stale: once per span). For a quota pause with a resume time, `capacity/_sent.json` holds the notice across restarts until the later of that time and 30 minutes after delivery, capped at seven days after delivery. A different resume time gets a new notice. An undated pause uses a `quota-open` mark while the pause is observed; a confirmed clearance removes it, as does a day without seeing the main. When a quota pause clears, delivering its resume notice clears the session’s quota marks, so a new pause can be told even with the same resume time. A notice nobody took is tried again the next minute. A device still silent 2 hours after its first `device-silent` notice is escalated once, routed the same way: `capacity device-silent-2h · device "<label>" (<short>) · still silent 2 h after the first notice at 14:02 · … · needs the boss`; the head tower routes a `device-silent` notice to the tower of the workspace whose mains work with that device, else records a wait for the boss, and the escalation is a wait for the boss. Its marks outlive a restart and end with the silence. A silence is one episode until the device is heard again: one `device-silent` notice in it, a wake or a restart of this device included, and the 2 hours count from the later of that notice and this device's last break in watching. A main still under capacity 30 minutes after its own `under` notice is escalated once in that spell, to its tower and the standing main: `capacity under-30m · main "<name>" · still under 30 min after its notice at 10:11 · … · ask it to dispatch or say why` (a working pane or open dialog instead tells both observers to ask nothing); otherwise the standing main, still seeing that main under at its next notice, asks it directly and calls its tower when no dispatch follows, and the tower asks it too. The 30 minutes are sb's, its marks outlive a restart (the 10-minute hold is read back from a fresh device row), and they end when the main is no longer under. A teammate device's paused main counts too (2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md); field: box 2's mains ran out of model quota for 3 hours and nobody here heard): its board's capacity row names its paused mains by entry id, so the watch raises `quota` for each (`capacity quota · main "<name>" · device "<label>" (<short>) · quota · resumes 16:02`) to this device's standing main and the head tower, and `resumed` once its pause is gone while its board still has it. That flag is keyed by the device and the entry, not the team, so a device in two teams is told of once.

**When pressure drops.** When device pressure falls from red to amber or green, sb sends `capacity recovered` directly to each idle main with no running children and at least one ready todo it can dispatch. No tower copy goes out, and a device held by a teammate gets no such wake. A todo waiting on a person, a future date or an open prerequisite does not qualify. `boss_snooze` for the main suppresses the wake; snoozing one todo leaves other ready work eligible. Each main gets at most one wake per drop. If a grant or dispatch reminder already reached it on that look, that counts. If delivery fails, sb retries on the next look with known, non-red pressure, but only while the main remains eligible and has not acted since the drop.

**A long red.** A red that has held 30 awake minutes on this device (the time asleep the capacity watch saw does not count, as for the red gate's maximum wait: the notice reads the watch's list in memory, so a `capacity/_slept.json` that did not write, as on a full disk, counts none of it awake) is told once to the head tower (`server/rednotice.ts`; boss 2026-12-09): what holds it, as the refusal words it, and the processes with the most resident memory, eight at most, each with its pid, its program (a title, or an interpreter and its script's file name; never an argument), its size, and its owner when one can be told: the worktree (`.herdr/worktrees/<repo>/<branch>`) or a live session's folder found in its cwd, its command line, or an ancestor's. A container VM (OrbStack, Docker) shows as one process, and the notice says its size is the containers'. The notice runs beside the capacity look and is never awaited by it: one `ps` and one cwd read of the top processes (`lsof` on macOS, `/proc` on Linux), each with a deadline, per notice, none while no head tower is up; Windows lists no processes. Its mark, `capacity/_red-notice.json`, stays until a known level that is not red, so a restart repeats nothing and the next red is told after its own 30 minutes; a notice nobody took is tried again 10 minutes later. `server.log` gets `capacity-red-told`, `capacity-red-untold`, `capacity-red-cleared`. sb stops nothing that runs.

**On the wire.** The `board` message carries the device row as a second field only when every teammate on the roster lists `board.capacity` in its fresh `caps` (an older build refuses a board of two fields, so it gets the one-field board): numbers in hundredths and times, and the paused mains by the entry ids the board already carries, of the entries that team gets. Such a board goes at least every 10 minutes, so a teammate can tell a silent device from a quiet one; the hash that decides a send leaves out the reading's time and the load. An ally's row in `board_read` carries it as `capacity`.

</details>

#### The work pool

A project's work pool holds todos nobody has claimed and todos that come back on a schedule, so an idle main of the same project takes work without a tower routing it (`src/pool/`, `server/poolwatch.ts`; the design is `docs/specs/2026-12-02-todo-pool.md`). A project is a repository with all its worktrees (a submodule and its worktrees count as the superproject). Its items are records of the work store it shares with ttt (`@weihung1017/work-store`, in ttt's config folder: `$TTT_CONFIG_HOME`, else `~/.config/ttt`, then `projects/<sha256>/work/`, keyed by the sha256 of the main checkout's path; the design is `docs/specs/2026-12-11-work-store.md`), and each device keeps its own facts of them (claims, pushes, offers, priority proof, standing-run counts) beside the claim files, in `<state dir>/pool/<key>/`. The sb server moves a pool kept the old way (`items/`) into the store at its first look and leaves a file named `items` in its place, so a session still running an older sb fails at its next pool write until its `/reload`.

**Posting.** A main posts to its own project's pool with `pool {action: "post", what, check?, points?, ticket?}`, or moves todos it holds with `todo {action: "move", ids, to: "pool"}` and posts the move with `pool {action: "post", move}`: each moved todo becomes one item, and each `blockedBy` in the batch becomes an `item:` link. A move nobody posted is posted when the main's turn ends, and the sb server posts any left over from a main at its start. `every` (`5m` to `7d`) makes a standing item, claimable again each time it comes due; `for` directs an item to one main for 15 minutes. A pi tower posts by path to the projects its own workspace's panes are in; the boss posts with `/boss pool post <subject>` and a script with `cli.mjs pool post`. A fresh task may not carry a branch binding's `start`; local agents may post and set waits. A child posts fresh work with `what`, not a todo move; only a tab main claims. A teammate's turn takes no pool action. An `item:` link names an item of the same pool; sb refuses unknown ids and cycles. A task with no target (no `metadata.cwd`, no path in its anchor) is posted, and the answer says the tower decides who takes it.

**Waiting.** A main or child can post an item with `waitsOn: ["car:817d7ebf1", "ticket:EX-4"]` and `until: "2h"`.
The pool offers the item, lets a main claim it or pushes it to another device only after both links have landed and two hours have passed.
When an open todo’s `until` is more than 30 minutes away, sb adds a `todo move` call to the `todo` result if the work can move to the pool without breaking dependencies.
At exactly 30 minutes there is no hint, but a manual move is still possible.
Ordinary `boss_wrap` refuses while the todo remains open and repeats the move call when available.
For todos with an owner or a subagent run, sb waits until `boss_wrap` to check whether a child is still running before suggesting a move.
For a claim you still hold in this project, the wrap reply shows how to return the item instead of posting it again.
If the project has a tracker binding and `until` is at least 24 hours away, the posting main or tower asks pi-team-work to create a ticket during `pool post` or `pool wait`.
For a move, sb checks the original ledger and applies the rule to each todo separately.
Shorter waits and work in projects without a binding stay in the pool.
The reply lists each ticket only after sb verifies its binding to the original item.
If creation fails, the item stays parked under the same id. Do not post it again.
For work posted at turn end, wrap-up or server startup, the server sends a promotion notice instead of creating a ticket.
A blocked move stays on this computer even if the post named a device.
For an older hold without an item id, the poster can retry the original `move` path or let sb post it when less than 24 hours remain.
The wrap summary lists the held todos and their deadline. They don’t require extra approval to wrap up.
A moved todo keeps its links and deadline as well as the conditions on the post; the later deadline applies.
`pool wait` replaces the links on an open item with `waitsOn`, clears them with `[]` and leaves them alone if only `until` changes.
Use `until: "0s"` to lift the time block without changing the links.
The claim file carries the waits into the todo; after import, `pool wait` gives the holder the `todo update` call, and a return carries the latest waits back to the pool.
Links already reached at claim send the holder no notice, but sb notifies the holder once when a link added after import lands, even if the holder cleared that link and added it back.

**Claiming.** `pool list` shows open items from every local project; `all: true` adds claimed items. The default `board_read` shows up to twelve open items and the reader's waits. `only:"capacity"` includes device holds; use `link_job status` for jobs, `thread:"T1"` for a thread, and the tower's `only:"logbook"` for the log. `pool {action: "claim", item?}` takes only the named item or ticket. Without `item`, sb ranks eligible work in this project by priority, then by time in the queue, then favors work directed to this main.
Queue time starts at posting for an item and at creation for a ticket.
While `until` blocks the work, `pool list` shows an age of `0m`.
The queue clock starts at the deadline, even if a main still has to wait for links to land before claiming the work.
An unverified `urgent` post and a ticket with priority 0 count as normal. A local item is claimed under its record lock. After the capacity check, sb asks the ledger to import the `todo/move-v1` claim file through `todo:import` and waits for the new todo number. The task keeps its uid, anchor, evidence, branch binding and run history. If no ledger answers, the main gets the manual call `todo {action: "import", path, append: true}`. An error can come after the ledger has written the todo. Retry only the import with the same file on the original session branch: a verified receipt adds nothing. A coordinator claims any item its topic covers; a standing main only standing items and items directed at it; an integrator, a train and a worker main claim none. An item directed at a main that handed over is its successor's. A teammate's turn takes no pool action at all, `boss_open_main {pool}` included. A record a person holds or is assigned through ttt is never offered or claimed here; one a person made there with no assignee is offered like any item.

**Ticket claims.** Only a main calling `pool claim` can take a ticket from `ttt sync`. The server never offers it to a main or a tower, and teammates cannot pull it. Only unstarted tickets that are unassigned or confirmed as yours qualify. `pool list` hides other tickets unless `all: true`. A local ticket claim or an open todo in a main's ticket index rules the ticket out.
Even if you name the ticket, its `until` must have passed and all its `waitsOn` links must have landed.
If only a wait prevents a named ticket claim, the reply gives the deadline or says that links are still pending, without naming them.

sb reserves the ticket on this computer, then asks about that ticket only in teams whose project folder contains the reserved pool's checkout. Both devices must share `status` and trust each other at `dispatch`. A hit rules it out. After five seconds, unanswered queries count as `unknown`, not proof that nobody holds it. If the device has room, pi-team-work claims the ticket at the source. A refusal frees the reservation and sb tries the next candidate unless you named one. Without a compatible responder, use `team_work start <id>` for a ticket. On success sb imports the ticket's todo without `metadata.pool`. If the outcome is uncertain, check the tracker before doing anything else. sb never undoes a tracker write.

**Creating a ticket for pool work.** After 24 hours, sb sends one notice to the holder, otherwise the poster, otherwise the project's tower.
For timed work, the clock starts when the time block ends.
A return after import or close-out, a car slip for the item, a push with a worker or `/boss pool promote <item>` can trigger the notice sooner.
Without a tracker binding, only the poster gets a reminder after 24 hours in the queue to finish, drop or keep the item. The clock never drops it.
If you posted it with `/boss pool post`, the reminder appears once, the next time you list that project with `/boss pool` or `/boss pool list --project DIR`.

On the ticket notice or the boss's request, the recipient calls `pool {action:"promote", item}`.
Standing work, offers limited to named sessions, ended items and items with tickets cannot be promoted.
The session reserves the item for one creation attempt, releases the lock and asks pi-team-work 0.7 to run `ttt create --item` (ttt 4.2 or later).
Only verified urgent work gets priority 1. If the result is uncertain, check the tracker instead of creating another ticket.
While ticket creation is in progress or unconfirmed, sb skips the item for `auto` and refuses to send it in response to a pull, even with the poster's approval.
Neither a timeout nor a server restart clears the reservation.
If sb confirms that no ticket was created, the usual transfer rules apply again.
An item bound to a ticket stays on this computer.
The ticket binds to the original record, with its claim and waits intact. The holder runs the `todo update` in the reply to set `metadata.ticket`.
Both `item:<id>` and `ticket:<id>` still wait for completion. Creating a ticket wakes neither waiter.

<details>
<summary>Details</summary>

**The minute check.** Between projects the sb server lets waiting requests run.
Within a round it reuses unchanged records and sidecars, checking the files again before offers so that a claim made during a notice counts.

**Offers.** Once a minute the sb server offers each claimable item to one idle main (its pane not working, no points in use, no ready todo, nothing running, not paused) whose topic covers the item's own targets: its task's `metadata.cwd` and the paths its anchor names. A main with no topic is matched by its folder against them, and an item a teammate pushed has its project as its target. The longest idle gets it, at most one offer per main per look. At an attended device's `red` the server offers only an item whose `urgent` tier the pool verified at post, and the items it holds back raise no `pool_waits` meanwhile. A main is offered an item once per round (a claim starts a new one): the item waits 30 minutes for that main's claim or its `pool {action: "return", item, why}`, then goes to the next covering main; a decline moves it on at once. While an item is reserved for a main, only that main gets an offer. The poster and its successors can get an offer for their own item only if `until` blocked it and that time has passed.
The end of a `for` reservation alone does not qualify.
The poster can still claim a returned item by ID.

On an attended device with auto mode off, the sb server waits until a manually opened coordinator's first turn before offering it work from the pool, unless it already has open todos.
A new `pi -c` process gets its own first turn even if the conversation already has replies.
Within the same process, `/reload` and `/resume` count a prior assistant turn on the current branch.
The delay does not apply to items directed at that main, tower dispatches or mains the tower opened.

An item with no target of its own is offered to no main and raises a `pool_waits` notice to the project's tower at once; so does an item every idle covering main let pass, and one no covering main was idle for in 15 minutes; at most once per item every 2 hours. The tower decides who takes it: it has a main claim it, or, when its workspace's panes are in the project, opens a main for it with `boss_open_main {pool}`: the new main opens in the item's project under a session id the item is claimed for, and its first message names the claim file. The claim is held 15 minutes while the new pi starts; an item directed at another main is not opened for, and a failed open returns the item. When no main of its workspace can take it, the tower marks it with `pool {action: "unplaceable", item, why}` (a tower run: `pool_unplaceable`); the sb server sends one `pool_unplaceable` notice to the head tower, which routes it to another workspace's tower or, as its last resort, opens a new workspace with its own tower at the project's folder with `workspace_open {project, why, item}` (an open workspace is never reused; the new tower is told to place the item, the server logs the open, and the boss's board shows one line), and the project's tower hears no more `pool_waits` of it. A dispatched item (one a tower handed on) is never offered by this look and raises no `pool_waits`: its offer, timeout and return are the tower's, and it is listed only to the towers, the offered main or its holder, its requester, and the boss's GUI ([Dispatch](#dispatch)).

**The fence.** The guard `sb-pool` lets a claimed task's copy be imported or updated only by the head of its holder's lineage: the holder, or the session it rotated, handed over or was adopted into, so a claim is never rewritten when a main rotates. A main that handed over holds nothing, and every claim whose lineage passes through it moves to its successor when it closes. An update that sets the pool mark to null is judged by the mark it had. A copy whose claim was returned is refused with `this copy is stale; delete it`. Completing the task marks the item done (a standing one comes due again `every` later); deleting it returns the item with the latest copy; a fork's move hands the claim to the new main. A claimed copy is not moved to the pool (`pool return` gives it back), and `todo clear` is refused while the list holds a current one. `pool {action: "return"}` gives an item back with its progress, and `drop` (the poster, a tower of the project, or the boss) ends it; its holder is told once at the server's next look. A person may drop it through ttt too, even while a main holds it or a teammate's device has it: at the next look its holder gets `pool_dropped` once, or the device gets the take-back cancel and the poster is told. When `ttt sync` ends a held record `done` because its ticket closed, its holder gets `pool_closed` once (none when its own copy is completed already) and its claim is released; an item pushed to a teammate's device is not taken back, and its poster gets `pool_closed` once.

**The lease.** There is no heartbeat: the server reads the holder's state each minute. A live holder that has not imported its claim is reminded at 10 minutes and loses it at 30. A dead one keeps it 30 minutes for a revive, counted from each death, a main closed for good with a close-out 24 hours for a reopen or an adopt, a script while its pid lives and its lease (2 hours, `cli.mjs pool renew`) runs. When the claim goes back, the latest copy from the holder's session file goes with it, and a holder whose file shows the task completed marks it done instead. `cli.mjs pool done`, `return` and `renew` name the claim with `--claim N`, as `run` and `claim` printed it, so a script whose claim went back finishes nothing. Every return of a standing item counts toward its hold. An item is written under its record's lock in the work store, taken over only from a process that exited or whose pid now runs another process, and this computer's facts of it are written under that lock before the record; the server's look waits for no lock and skips a busy item until the next minute. That look also mends what a crash leaves: a claim noted on an open record goes, and a record a session holds with no claim noted goes back as an expired lease. Once an hour the server sweeps the store: done and dropped records 7 days old leave it.

**Capacity.** Claimable items are ready work of the device row, so the device's under-capacity time runs for the smallest that fits, and the `under` notice's hint says to claim from the pool first. A claimed item's points count as in use until its holder's capacity file shows a worker on that task. On an unattended device with a budget, a claim holds its points in a reservation that the task's launch takes over, and a claim with no room is returned at once; the launch of a claimed task takes over the points the row counts for its claim, so they are not counted twice, a successor's launch of its predecessor's claim included; once the row lists a claim, its reservation counts no more. A claim returned for no room does not count toward a standing item's hold. `cli.mjs pool run` registers work a script runs outside sb: it posts and claims the item for `script:<label>`, is refused with the admission's words when the device has no room, and counts as a unit until `cli.mjs pool done`. `board_read` shows the open and claimed items in section `pool` and the counts in `capacity`, `/boss board` prints them, and the head page's board has a Pool fold with **Drop**. `config.json` `pool.enabled: false` turns the pool off: no tool, no prompt line, no move to `pool`, no offers, no sweep, no `boss_open_main {pool}`, and no capacity counting; claims already taken stay importable.

**Paired browsers.** The sb server sends the same pool rows to browsers on this computer and those paired over Wi-Fi or Tailscale, including `until` and the `after` count.
Only the local browser receives the bound ticket ID (`ticket`) and the list of prerequisites with their status (`waitsOn`), both on first load and in subsequent updates.

**Across devices.** In teams sharing status, `pool.list` peers get the open count for their bound project. Teams sharing only presence get no pool report. Only peers with `dispatch` trust see headlines for the first 12 items. The count and headlines omit standing work, tower dispatch offers, ticket records and work assigned to a person, even without a ticket. They also omit work received from another device or addressed to a device (including `auto`). Items waiting for a time or a dependency still count. The headline marks a time wait as `time` and a dependency on another item or an unresolved link as `item`, without sending the reference. `pool claim` with `item` and `device` requests a transfer. The home pushes eligible undirected work automatically and tells the poster on acknowledgement. Work directed to a session appears only if a session posted it. That poster (main or tower), or its successor after a handover, must approve the transfer with `pool post {item, device}`. A peer without the feature shows `unknown`. An `until` on a post or wait accepts an ISO timestamp or duration such as `2h`. The item stays blocked until then: no offer, claim, push or reminder. The waiter gets one `time reached` notice; a todo with links also waits for all its links. A main of an attended computer posts to a teammate's device with `pool {action: "post", what, device, worker?}`: `device` names the teammate by its label, short id or id, or is `auto`. The sb server pushes the item there (`src/link/pool.ts`, `src/pool/away.ts`, `src/pool/place.ts`, `server/poolbox.ts`): the home marks it `sending`, the target stores it and acks, the home writes `sent` and confirms, and only then may the target offer or open it. A push not acked in 10 minutes comes back to the home's pool, a late ack gets a cancel, and a `sent` item never comes back on its own. A cancel reaches a copy the target already confirmed too: the target drops it and tells the main there that held it. A copy still unconfirmed a minute after it came is acked again, then every 10 minutes, so a lost `confirm` strands nothing. The messages ride the queued `tower` kind as its seventh field, so the relay needs no change, and go only while every teammate's fresh `caps` list `pool.v1`. The trust rules are today's: the target takes a push only from an attended sender its policy trusts at `dispatch`, refuses it while another controller holds it, and maps it to the project its team binds there (that folder when it is the repository, else the folder of that name inside it, and never a path that leads out of it); a refusal brings the item home with the reason in its history. The home refuses before anything goes when it is unattended itself (a box posts no work to its controller; it asks with `link_wait`), the item is standing, its task fails the check a post makes, the box's board echoes another controller's hold, or a teammate lacks `pool.v1`. `auto` keeps items bound to tickets here. For other items, the 5-minute wait starts at posting, return or the `until` deadline, whichever comes last. If the item is still unclaimed and ready, the minute's look pushes it to the first unattended, unheld teammate whose capacity row (under 30 minutes old) has room for its points and load under 0.7 per core, skipping one that sent it back in the last hour. Before the box offers or claims a received item, including a claim to open its worker, it checks the team's roster, the sender's attendance and `dispatch` trust, and the local hold again. If any check fails, the box drops its copy and sends the reason home. If the sender has left the team, the link cannot deliver the refusal; the box logs the undeliverable report once and stops retrying. An item with `worker` fields is claimed for a reserved session id and its worker main opened by code through the worker door of a tower in the project, with no ally run; the worker door checks the request (config, hold, budget, branch, model), and a refusal or a failed open sends it home. An item without them is offered to the box's idle mains, and a held box offers only its holder's items. When the item is done there, the box sends `done` with its sha and evidence once; the home marks it done and tells its poster once (`pool_done: …`). A worker item carries an ask for the poster, so the worker's report and receipts come back as a `link_reply`. The box's board names the items it received (id, state, the holder's name, sha; no ticket id and no task text), and `pool list` at home shows `→ <device> · <state> · <holder>`. A push leaves the task's run history, branch binding and pool mark behind (paths of the home computer) and keeps its ticket.

</details>

#### Holding a teammate's box

A main on an attended device can hold a teammate's unattended box: while the hold is in force, the box sends its free room to that main as ally workers instead of taking new work of its own, and both sides show it (`src/hold.ts`, `src/link/holds.ts`, `src/link/holdops.ts`, `src/bosshold.ts`; the design is `docs/specs/2026-11-26-device-hold.md`). The hold grants nothing: it changes which notices the box raises and what code-written texts its mains get.

<details>
<summary>Details</summary>

**Setting one.** A main asks with `link_request` `hold` (`device`, optional `hours`), and the boss approves it in the dialog; under auto mode the request waits for the boss like any other `link_request`, so set the hold before leaving. The boss can also type `/boss link hold <box> [--main <name|key>] [--hours n]`, which asks first; the holding main is the calling session unless `--main` names another. With no `--hours` the hold has no clock. A hold is refused before anything is asked when this device is unattended, the box is attended, a tower would hold it, or a teammate on the team's roster does not list `board.holds` in its fresh `caps` (the refusal names those devices: an older build would drop the boards). The hold goes to `<state dir>/link/holds.json`, one per box: a new one replaces this device's earlier hold of it.

**On the wire.** The controller's `board` carries the hold as its third field, `holds: [{device, by, since, until?, role}]` (at most 8), only when every teammate lists `board.holds`: `role` `holds` names the box, `by` the main's board entry id (no session id leaves the computer), and `since` when it started. When there is no capacity row, the second field is empty. A board that carries a hold goes at least every 10 minutes, and the relay needs no change. The box echoes the hold it honours in its own board as `role` `held`, which is how the controller knows the hold is in force.

**Who may hold.** The box decides from its own policy, never from the message, with the checks of a remote stop: the box is unattended, the sender is an attended roster member, and the box's policy trusts the sender at `dispatch`. The hold is honoured while that sender's latest board names the box, the board's own `ts` is at most 30 minutes old, its `until` has not passed, and the box's boss has not ended it there. The hold in force stays; otherwise the first `since` wins, and a second holder is refused and told nothing. Once a minute the sb server's capacity watch writes the verdict to `capacity/_hold.json`, which sessions treat as fresh for 5 minutes. After a restart the link holder gets the boards back from the relay a little later, so a holder that is missing from them keeps its hold for 5 minutes and no false end is told; a controller that has just started sends no board for 90 seconds while a teammate's `caps` are not back.

**On the box.** The box tells its head tower, its standing main, and each coordinator main once (`sb: this device is held by main "work-on" on "mac" (k3f9qa) since 01:52; … start no new work of your own, pause loops/watches that pick tickets; sb tells you when it ends.`), a coordinator that starts there later too, and the end once with its reason (`released`, `lapsed`, `revoked`, `ended here`) and a word to resume intake. The marks live in `capacity/_sent.json`, so a restart repeats neither. While held, the box raises no `under` for its own mains, because its room belongs to the holder. A `stale` main's copy says to finish the item in hand or report it blocked, start no new work, and delete the todos it will not start or set `metadata.waitsOn` on them, and the standing main's copy says to dispatch no new work there. The idle nudge, the standing main's wake, a revive, and the tower briefs carry the held words. The box's worker door opens workers for pool items from the holder only (`held by <label>: its capacity is that device's`).

**Ending it.** A main releases its own hold with `link_request` `release` (`device`), with no dialog, since that only narrows what it holds. The boss of the controller releases with `/boss link release <box>`. A holding main that is gone from pi-intercom's list for 2 minutes ends its hold. A rotation moves the hold to the successor (`src/rotclose.ts`). A controller that goes silent lets the hold lapse after 30 minutes. A roster removal, or trust below `dispatch`, revokes it at the next look. The box's boss ends it there with `/boss link held end` (asked first): the box ignores that hold from then on, takes its own work again, and sends the controller a `hold-ended` notice, whose holding main is told once.

**Where it shows.** On the box: `board_read` section `held` (`device`, `label`, `short`, `main`, `sinceSecondsAgo`), a `held by …` line under `/boss board`'s head, and the head page's board fold, and `/boss link held` shows it. On the controller: `board_read` section `holds` (each box with its main, `honoured`, `boxBoardSecondsAgo`), a `holds "box 2" (k3f9qa) · work-on · honoured` line, the same in the fold, and `/boss link holds`. A remote row carries `holds` and `heldBy`, so a third device sees both sides. The holding main hears `capacity held-room · device "box 2" (k3f9qa) · 6 / 16 pts · load 3.1 / 32 cores · you hold it: post pool work or release it` once a box it holds, whose board echoes the hold, has had a point of room and load under 0.7 per core for 10 minutes. It also gets that box's `device-silent` and `quota` notices; since 0.135.0 the head tower gets a `quota` only when neither it nor the standing main took it.

</details>

#### Waiting on board links

Set a todo's `waitsOn` to space-separated links, for example `car:817d7ebf1 car:a2e6a6c1e`. The sb server tells the waiter when either car lands, even if someone else sent the slip. The first notice says `1 of 2`; only `2 of 2` asks the waiter to clear `waitsOn`. A dropped or returned car gets a notice but does not count as landed.

sb checks `waitsOn` only when a `todo create` (including a batch) or `todo update` sets it, either directly or through `metadata.waitsOn`.
If the first word starts with `car:`, `train:`, `item:`, `todo:`, `ticket:` or `release:`, every word must be a link.
For `car:817d7ebf1 later`, pi-todo-ledger rejects the whole change, identifies `later` as the first bad link and lists the accepted formats.
Without one of those prefixes on the first word, `waitsOn` is free text, such as `Wei Hung` or `CI`.
A malformed list on an old todo does not prevent imports, moves, edits to other fields, or completion.

A `car:` link takes 7–40 hex digits. A `train:` link is reached at its first landing or its recorded end (including `none`); `item:` when the pool item is done.
A `todo:<session8>#<id>` or `todo:<uid>` link is reached when the capacity file records completion or deletion.
Moving a todo satisfies only the link to its original `todo:<session8>#<id>`.
If you move it to another session, `todo:<uid>` waits for that session to complete or delete it.
If sb matches the move to a local pool item, the original UID waits for that item to reach `done`.
Completing the imported todo counts even if it got a new UID, as does `pool done` before import.
Returning the claim or deleting its copy does not count.
Dropping an item does not satisfy its link. A car landing for a `ticket:` sends a progress notice; only a completed record bound to that ticket or its tomb satisfies the wait. A main records `release:<app>/<env>@<version>` with `pool done`; the tower logbook names the reporter, and the release reaches waits on that version or earlier ones in that environment. In prose, a whole token counts only if it matches a known car head (at least seven hex digits) or a known train code. A ticket number alone does not count.

If a car prefix matches two heads, a train code occurs in two projects, or two sessions share the first eight digits of their UUID, sb sends one `ambiguous` notice for the link instead of counting it as reached. Use a longer unique car SHA, the `car:<sha>` of the car you need on the train, or the task's `todo:<uid>` rather than its session prefix. If even the full car head is shared, use a unique train or todo link.

The server checks once a minute and again when its car book changes.
Each wake goes to the waiter's current successor, or to the tower if that session is offline.
Moving a todo to a successor keeps its UID and does not repeat the notice.
An older todo without a UID is keyed by its local `#id`; if the move renumbers it, it can receive the notice again.
The server does not edit the todo.

When a todo or pool item has waited 15 minutes on an open link, sb reminds the owner of the work it needs.
For a todo link, sb skips the reminder if the waiting session owns the target after any moves or handovers.
For `car:` that is the coordinator; for `train:` it is the integrator named by the receipt or the yard.
For `ticket:` sb takes the first `doing` result of the local owner lookup, then falls back to a local claim.
For `item:` it reminds the holder, and for `todo:` the session with that open todo.
The reminder follows the owner's handovers and goes to the tower if the current session is offline.
It names the link, not the waiting task, and sb checks only this computer.
There is no reminder while `until` is in the future, for `release:`, or for an unknown, ambiguous or ended link.

If several reminders for one owner and link are due in the same check, sb sends one line.
Each wait gets at most three reminders, at least 24 hours apart from the last successful delivery.
A handover or restart keeps the count, and a claimed item and its imported todo count as one wait.
The local capacity file lists open todo keys, the start of each link wait and the 64 most recent closures; these indexes never travel over Straw Link.
The minute check removes inactive wake and reminder records from `pool/_sent.json` after seven days, keeping todo records while the session or its successor can still be recovered.

#### Who owns a ticket

`cli.mjs owner <id> [--json]`, `board_read({ ticket })` and `/boss owner <id>` ask who holds one ticket, through the same sb server op, `owner` (`src/owner.ts`, `src/ownersources.ts`, `src/server/ownerops.ts`, `src/boardowner.ts`; the design is `docs/specs/2026-12-09-owner-lookup.md`). It lists every local hit without waiting for other devices.

**Who started the ticket?** With the pool enabled, pi-team-work 0.7 and ttt 4.2, `team_work start` reserves the ticket on this computer before ttt claims it at the source.
The reservation names the pi session, even before it imports a todo, and follows it through a handover.
A second session in the same project gets the holder's id instead of starting the same ticket.

The sb server checks the work store once a minute and removes the reservation on release, closure or cancellation, or after 10 minutes if the claim never took.
On closure or cancellation it tells the holder once unless the ticket's todos are already complete.
If the holder stays offline for more than 30 minutes, sb removes the local reservation and tells the project's tower once how to resume with `team_work pickup <id>`.
The ticket stays In Progress at the source.

<details>
<summary>Details</summary>

**Sources.** Each main's capacity file: its ticket index (every open todo with a ticket, then the done ones, 64 at most, each with `since`, when its ticket was first seen on that todo, kept across a `/reload`), and its open todos whose subject names the id. The replies a main owes, the close-out records (the open todos with a ticket at the close, and who took them), the work pool's items and local ticket reservations, the train boards and the yard, the link jobs this device runs for a teammate, and the car book in the server's memory (a forward, a car riding a train or waiting for one, its end, and after a restart its history as `unconfirmed (restart)`). The index never leaves the computer: the capacity readers leave it out, so no board, device row or ally wire carries it.

**Matching.** The query and each recorded id pass the board's ticket check (`ticketField`), then fold case: `abc-42` is `ABC-42`, and `#92` is not `acme#92`. An id the check empties is refused with the allowed form. A hit is `ticket` (the recorded id) or `subject` (the id as a whole token of a todo subject, a plan node, a pool task or an owed reply's first words: `ABC-12` is in `fix ABC-12:` and not in `ABC-123`).

**The answer.** JSON with `ticket`, `at`, `conflict` and `owners`, each with `kind` (`main`, `train`, `integrator`, `car`, `pool`, `job`, `closeout`), `relation` (`doing`, `next`, `done`, `forwarded`, `waiting`, `riding`, `landed`, `returned`, `dropped`, `open`, `claimed`, `sent`, `owes`, `unknown`), `match`, the session, its name, workspace and tab, its state, `since`, the bound child and whether it runs, and `evidence`. Doing comes first, then waiting, then ended. A session a source names (a car's coordinator, a pool claim's holder, a dead main) is mapped to the head of its lineage (handover, rotation, adopt), with the old ids as `via`. A main the server's latest look of the net does not show is `dead`, and a close-out is `closed`. Two live mains holding the ticket in progress by its id set `conflict: true` and a line that says so. The CLI prints one line per owner in local time.

**Was a returned car sent again?** Compare the app and full commit SHA on the `returned` and `forwarded` rows.
A later `forwarded` row for the same ticket, app and SHA means the tower forwarded that slip again and the local car book has no new receipt yet.
The yard's `opened` row records that the train session opened.
Only `forming` and `departing` can still show `waiting` in the yard.
A completed `land` ends the train even if it failed, unless the step was voided.
The train row shows `ended`, with `landed` for a car that merged and `done` otherwise.
A forward expires after 24 hours, and a restart can leave only unconfirmed history.
A missing row cannot rule out a resend.
When `resend` says `unknown`, run `cli.mjs owner <id> --json` on the train or integrator host and check the app and SHA there.

**Bounds.** The op runs on a request only: it reads with `fs/promises` (the 64 newest mains' capacity files and the 64 newest train boards; the role records and close-outs the lineage follows once per request), uses the capacity watch's last look of the net (no Herdr or git call, no process), and stops at 2 s. `partial` names sources that timed out or hit a cap, and marks unreadable train records.

**Other devices.** The server asks only teams whose project folder contains the ticket's checkout, including the folder itself.
For a lookup, the exact id must appear on a pool item or reservation in just one local project.
For a claim, the server checks the reservation in the selected pool.
If it cannot confirm the project, it sends nothing and lists the devices as `not asked`.
Even in a matching team, both devices must confirm `dispatch` trust and `status` sharing before the server sends the ticket id.
Each device accepts and sends at most 12 queries per peer per minute.
A reply in `peers` says whether a live main in the team's project holds that exact ticket and, if so, gives only its scrubbed name and relation (`doing`, `waiting` or `car`).
The board still carries no ticket ids, and the other device never forwards the query.
If `unknown` says `pending`, repeat the lookup after five seconds and within 15 seconds of the first call to see late replies.
Each device appears once, even if you share several teams.
Under `unknown`, `not asked` means the project could not be matched, the device lacks support or local policy ruled it out, `rate limited` means this computer reached its query limit, and `no answer` means no usable reply arrived within five seconds.
An unknown result does not tell you whether the ticket is free.

**Without the server.** `board_read({ ticket })` and `/boss owner` read the files themselves with the session's own look of the net and say `cars: unknown (sb server not running)`; `cli.mjs owner` refuses and says how to start the server. In a remote turn `board_read` leaves `owners` out, as it does `pool`. A tower run's `board_read({ ticket })` asks the server's op directly.

</details>

### Does the boss need to answer?

An indicator can poll `<state dir>/attention.json` or run `cli.mjs attention`; neither needs the owner socket.
The primary sb server replaces this file atomically with mode `0600` and refreshes it at least once a minute.
Its five fields are `v` (1), `state`, `computedAt` (an ISO timestamp), `scope` (`boss-waits,owner-dialogs,run-dialogs,link-dialogs`), and `freshForMs` (60000).
`active` means a tower card, a local prompt (including an editor or `secret_drop`), or a forwarded question or approval still needs the boss. Pressing a card clears it from the indicator unless it still needs secret entry. The bridge reports only whether a secret prompt is open. An idle pane or queued build does not count.
`clear` means every source in scope was read in full. Link contributes no pending questions when it is not set up or its policy is refused; stopped teams and teams without a local team file are skipped. If no question is visible but an expected source cannot report (for example, its Link holder has not started), the result is `unknown`.
On shutdown the server writes `unknown`. After a crash the old file may remain: treat a missing or unreadable file, a future timestamp, or an age greater than `freshForMs` as `unknown`, as the CLI does.

### Auto mode

For when the boss is away and nothing may wait for them (`src/auto.ts`, `autostate.ts`, `autotext.ts`, `autoscope.ts`, `bossauto.ts`, `declined.ts`, `server/automode.ts`, `autoops.ts`, `autoback.ts`, `autotower.ts`, `gui/auto.ts`; the design is `docs/specs/2026-11-09-auto-mode.md`, amended by `docs/specs/2026-11-21-auto-return.md`, whose return of parked cards the boss's decision of 2026-12-06 replaced). It covers this computer and every Herdr slot on it; Straw Link teammates are not told, and an unattended device has none.

The states and the doors between them:

```mermaid
flowchart TD
    Off(["Off"]) -->|"/boss auto on"| Staged(["Staged"])
    Staged -->|"the boss confirms"| On(["On"])
    Staged -->|"lapses after<br/>10 minutes"| Off
    Off -->|"the page's two taps,<br/>or the head's boss_auto"| On
    On -->|"any door;<br/>the return list is written"| Off
```

#### One state, written by the server only

The primary server writes `<state>/auto.json` (`on`, `since`, who switched it, a `rev` and a hash) and, before it, `auto-own.json` (the same record, a staged `on`, and the head words it has used). Every session reads `auto.json`; a write that is not the server's own is put back as a new rev within 2 s, cancels nothing, and is listed. An unreadable file keeps the last state. Nothing is cancelled until the server's `auto-check` says the rev is its own; refusals follow the file at once.

#### Who switches it

Only the boss's own act: a typed `/boss auto` (`on` stages a request and the terminal asks; nothing over the socket switches on in one step), the GUI switch, and the head tower's `boss_auto`. The head's tool acts on the boss's words in the turn the run reports as started by the boss (an event that is no press, or a line typed at the head pane), which the server reads against a fixed list: a question, a negation, two directions at once, or words used before are refused. It switches either way at once, with no confirm (the boss's decision of 2026-11-21, 「on/off 都直接切」). An `on` over the control socket stages a pending record that needs the boss's confirm (in that terminal or with the GUI's button); it lapses after 10 minutes. A run token, an operate session, and a workspace tower get nothing.

#### What it refuses

In every session (main, chatter, train, subagent) a new `ask_user_question`, `question`, `robot_hand`, `secret_drop`, `link_request`, or `mcp` browser login is refused with a note that says the boss is away; a confirm or prompt opened inside a tool call is answered as Escape without being drawn; a Straw Link gate confirm is denied (`no one can confirm this here now`); pi's trust question is answered "not trusted", except in a pane the page's `open/base` started: a person asked for that project, so its question is asked as usual. An agent's `boss_wait_ask` is refused as well, and one that is open ends: the cards stay parked until auto mode ends.

<details>
<summary>Details</summary>

The sb server keeps the list of the panes it started, each with its folder, in its memory until the open has joined, and the pane's pi asks it over the control socket (`open-intent`); no answer, an older server, or a server that started again is the usual "not trusted", and no listing is written to or read from disk for it. The asker finds the server through its record (`server.json`), as every control request does, so a process of the same user that replaces that record and answers the socket can say yes for any pane; that grants no trust, and the question only waits for a person. The boss's own `/boss` commands still draw their confirms. `call_tower`, `intercom ask`, `caller_ping`, monitors, loops, and `subagent` are not refused; `show_doc` is allowed and says not to wait for its form.

</details>

#### What it cancels

When it turns on, a session that sees the server's `auto-check` cancels the waits it has open: an owner that takes a cancel gets one, the rest go with the turn (aborted, then a message starts the next turn), and the result becomes sb's text. A server backstop cancels, once per dialog, a wait older than 30 s that an older session left, and lists those with no cancel as still waiting; it reads the net only once a dialog the bridges relay has been open for 30 s, and then shares a reading under 2 s old with the dialog forwarder and the pages. Each session is told once when it turns on and once when it ends, but a subagent only of the end: it learns of auto mode from the calls it refused or cancelled. With no turn running, the on notice waits for the next turn and starts none, so it never takes the place of the prompt a session was launched with. The end of auto mode starts a turn in an idle main or train that has already had one in its session (after a `/reload` or an in-session `/resume`, the turns its branch holds count; at a startup, `pi -c` included, they do not), so one holding questions for the boss asks them at once (boss 2026-12-09); before its first turn, and in a tower run or a subagent, it waits for the next turn too.

#### Towers

Every tower and head brief gains one line while it is on. A boss wait recorded then is parked (`parked` on the memory entry), and so is every open one when it turns on; the card's raiser gets one `wait_parked` message, which says not to ask it again: the card is shown to the boss when he is back, and his answer comes as a `wait_card` message. A `tower_reply` to a session whose `blocked` `call_tower` the run took is noted with its `basis` (a memory id or a boss event that is no press, else `none`). A secret card's start button is refused.

#### The watch

While auto mode is on, the primary server reads its own state every 15 minutes (`WATCH_MS`) and wakes the head tower with one notice, `Auto watch <n>`, when a reading holds something new (`server/autowatch.ts`, `watchops.ts`; the design is `docs/specs/2026-11-12-auto-watch.md`). A calm reading wakes nobody and costs no head run: it moves the output clocks and is counted. The timer is the server's own, not a model that polls: it looks every 30 s, stops when auto mode ends, and goes on after a restart, because its counts and its last reading are kept with the period in `auto-period.json`. A server that was down past that time (the computer slept) reads once, not once for each reading it missed. Switching auto mode on opens the head tower when none is open; one that closes later in the night is not opened again, and the readings without it are counted for the morning. A reading with something new that cannot reach the head (no head tower is open, it is held, or it has not taken the last notice) is skipped and counted, as is one the net could not answer; one notice waits at a time, one a head run holds included. A notice counts as a wake, and its findings as told, only once a head run that took it ended well: that run's end writes its key to the head's ledger (`head/told.json`), and `runs.noticeState`, read in the head's own folder, says `told` only then. A notice that left the queue another way (a run the server quit, as when the head closes, or a purge) was not taken: its findings stay untold for the next notice and the morning. While it waits in the queue or a run holds it, it stays pending in `auto-period.json` and every reading is skipped behind it, calm ones too. A notice parked after two runs crashed with it is not told either, so the next notice carries its findings again; after two parked in a row the watch sends none until a notice is told or the head tower is opened again, and counts those readings as skipped. A notice's key carries the count of notices and the reading's time, so none is used twice in a period. When auto mode ends the watch's notices are dropped from the head's folder whether or not a head is open; one a live head run holds may be finished, and goes when that run ends, whatever its end. The lifecycle is checked as a model in `docs/models/auto-watch/`. A secondary Herdr slot's server runs no watch, and a box this computer operates is not watched (it keeps its own).

<details>
<summary>Details</summary>

The notice says, for each workspace, what the server's own reading of the net shows (`factsOf`): the waits auto mode refused or cancelled since the last wake, and the units that wait on a dialog now; the waits its tower holds parked for the boss; the mains that are idle with open work on their board line (never one whose Herdr pane is working or that runs a monitor, and the notice's runbook says a main it does not list is not to be asked; 2026-11-26), and whether they were idle at the last reading too; a tower that is held, whose events wait with no run starting, or that holds a wait the boss answered and it has not resolved; a train whose board and gates have not moved for 30 minutes (`STUCK_MS`), or whose writer is gone; a forward of the head's that its tower has not taken or acted on for 30 minutes; the stall watch's open incidents; and the output since the last wake. Output is what the server can see: the board lines written and the cars told landed, each at its own time. It sees no commit and no push, so they are not counted, and a workspace that showed no output for 2 hours (`QUIET_MS`) from when it was first seen is flagged whatever its panes say, unless its mains are all idle with nothing open and no train runs there. A train or a stalled session the server cannot place in a workspace is listed apart. What is new: a wait refused or cancelled since the last wake, or a finding no wake told yet. A main first seen idle is not one (it may be between turns); idle at the next reading too, it is. Each finding is told once a period, and a forward of the head's that got no answer is left out of the later notices.

The notice is bounded: three items of a kind in a workspace, ten workspaces with something to look at (the others are one line of names), and 6,000 characters, cut at a line with the cut counted. Every word a session wrote (a name, a board line, a wait's text) is cleaned, cut, quoted, and withheld when it looks like a secret; the notice says they are data. It ends with what the head does, which is never cut. The head gains no tool: with `tower_send`, `tower_memory`, `board_read`, and `tower_list` it tells the owning tower to nudge a main that stays idle with open work; for a parked or refused question a standing instruction or decision in its memory covers, it sends the owning tower the wait's id and the instruction's own words, and the tower decides from its own memory or records the wait for the morning; it never decides past the boss's mandate. A forward the head makes with no boss instruction behind it (an ask with no `relay`) that its tower took is counted as a message it sent on its own.

</details>

#### The return list

When it ends by any door the server first shows the boss every card that still waits, parked or not (open, not lapsed, and not pressed, or a secret card with only its first step pressed), as it stands (`server/autotower.ts` `showParked`; the boss's decision of 2026-12-06, which replaced the return to the raiser of 2026-11-21, after a night when six questions went park, close and ask again, and a box waited 9.5 hours). The card loses the flag, stays open, and gets `listed`: the return list replaces the initial alert for each card, and the boss answers the cards together on the page's return panel, with `/boss wait` in any pi, or at the head pane, where the head shows them with `boss_wait_ask` and no id; the first answer anywhere wins, and it reaches the raiser as any card's does. No raiser is sent anything and no tower is told to ask again, a raiser that left included. A secondary Herdr slot's server shows its own parked cards again when it sees the primary's switch off; the return list is the primary's, so they keep no `listed` and alert as any open card does. A parked card the boss answered while away only loses the flag. A card whose tower did not stand when auto mode began was never parked; it is on the list all the same, since it is silent (an earlier list named it) or alerted while he was away. A tower that does not stand when auto mode ends is not on the list; when it stands again, the cards that list missed lose `parked` and `listed`, and alert as any open card does. Those are its parked cards, and a waiting card an earlier list named that the last list does not. The server compares them with the saved list, by id, or by the time the card was first raised when it was worded anew, so a plain restart releases nothing. If the list cannot be read, only the parked cards are released. Then the server writes `<state>/auto-report.json` for that period (the parked waits per tower and the head, cancels and refusals per session, replies a tower decided, waits that could not be cancelled, foreign writes, and what the watch saw and did: its readings, the calm ones, its wakes, the readings with no head tower open, the messages the head tower sent on its own, the workspaces with no output for 2 hours or more, and every finding it saw in one place: still open at the last reading (told, and still there), told to nobody (no head run took it, marked when it was gone by the last reading), carried only by notices parked after two head runs crashed with them, or in the last notice, which a head run still holds; at most 20 a list with the rest counted, a finding told and gone left out), and gives the head one event, which asks it to tell the boss once where the cards wait, never card by card. When the Mac slept, the report, head notice and return panel give the estimated duration and say no watch ran then. The server compares elapsed time with CPU time per core, including idle time. The gap counts as sleep only if it is at least a minute and at least 1% of the elapsed time, so clock drift across a long restart does not count. A missing or reset counter tells us nothing about sleep. After a gap the watch waits 30 seconds before taking one overdue reading. `/boss auto off` prints the report, `board_read` shows its summary in section `towers`, and the GUI's return panel draws the parked cards to press, one answered meanwhile counted. The panel opens once per list on each device: at the page's load, at once when the page's own switch ends auto mode, and on a page left open with the first snapshot after the end, whichever door ended it; a list written between 2026-11-21 and 2026-12-06 still says where each card went then. `/boss memory done|choose|decline W<n>` acts on any card.

#### What remains possible

A process of the same user can write files, speak to the control socket, or type into a pane. Every switch and staging is notified to every pane and listed with its requester; a request staged over the socket still needs the boss's confirm. The head's `boss_auto` needs none, so a model that misreads a matching line of the boss's can switch auto mode on as it could always switch it off; injected text cannot, since the server reads only the boss's own words.

### Opening a main

When no session owns a request, a tower opens a main for it itself with `boss_open_main`, without asking the user first. It resolves the sender, makes one new tab in the tower's own workspace without taking focus, starts pi there as a main, and hands over the request. Any failure closes the tab it made, with nothing handed over.

<details>
<summary>Details</summary>

A tower routes a request to the main whose topic's scope fits it (a chatter takes none). Since 0.163.0 every work a tower hands on is a pool item: it offers the item to one main with `tower_reply` `forward`, or opens a main that claims it ([Dispatch](#dispatch)). When no session owns it, the tower no longer returns it to the sender: it calls its own tool, `boss_open_main`, and does not ask the user first. Its other limits stay: it runs no shell command, sends no process signal, and edits no file. The tool is registered in the tower only, takes the request (verbatim, with every user decision it quotes kept verbatim), the sender (intercom name or session id), and an optional tab label, and does this:

1. Resolves the sender to one live session; no live session of that name or id fails before anything opens, because the new main could not report back.
2. Creates one tab in the tower's own workspace, in the workspace's checkout path (the tower's cwd when it has none), with `--no-focus` and `STRAW_BOSS_ROLE=main`. It never switches the user's focus and never types into a pane that already exists. Work for another workspace goes to that workspace's tower with `call_tower`; the tool opens nowhere else.
3. Starts pi in that tab's pane under the Herdr agent name `main-<8 hex>`, with the model chosen for the main (`towerModel` applies only to towers). A pi started with `STRAW_BOSS_ROLE=main` joins like any session and then promotes itself as `boss_promote` would: a tab that has a live main refuses it and the pi stays a chatter with a warning.
4. Waits up to 60 s for that pane to publish `sb_role=main`, then sends the new main one intercom message, under the [header](#talking-between-towers) (`kind=handoff`, `reply=expected`), with the sender's name and session id, the tower's name and session id, and the request verbatim, so its first prompt is the main agent's. The message tells the main to report the outcome to the sender and to the tower that opened it, then wait: the tower closes it ([Closing an opened main](#closing-an-opened-main)). A main opened with `duty: "standing"` has no end, so its handoff says otherwise: set up the watch, tell the sender once (the tower, for a teammate's request) what it minds and its state, and expect no close, since the tower leaves the tab open until the boss closes it.

The tool also opens a train (`role: "train"`, the manifest as the request, once per code; see [Merge train](#merge-train)). In a run of the sb server a train is opened for the project's one integrator on this computer, named by its session id (never by a name), and not for a main opened for a teammate's device (its pane token or a route table says so). It goes on that integrator's manifest as it came, not on the run's words: the newest `call_tower` (`why=shared`) the run took from the integrator whose manifest has the request's `project:` and `code:`, with the slips sb appended to it. The server reads the cars the train may set from that manifest's car slips alone (`car:` with tickets, branch and a 40-hex `head:`); a `head:` in the brief or in a slip's review words names no car. So a run that restates the cars (on 2026-11-30 one wrote `1. PROJ-123 branch … head 34d6f3b1…`, and its train could set none of its four cars) changes nothing. Without that message no train opens: the integrator sends its manifest again. The opener takes that sender by its session id alone: if the session is gone by then, nothing opens, and no session of that name stands in for it. The manifest's car slips are read as the train and the integrator's manifest call read them, from the start of a line, so a slip quoted inside a line of the brief is no car. A second open of the same code goes on the manifest the server kept from the first, never on the run's text. That memory has limits: it is held in the server's memory only (not restored after a restart, so a code opened before one has no kept manifest and is not opened again on a run's text), and past 500 trains it is cleared whole before the next is kept (at most 501).

Since 0.74.0 it is also the door of a project's integrator (`role: "integrator"`, in a run of the sb server only; see [Merge train](#merge-train), Hand-off and routing): that main is the tower's own, so its pane is marked `sb_opened_by=integ:<project>` and counts toward no sender's limit below; a tower opens at most 2 integrators in its workspace, and a project has one on the whole computer.

The limit, counted from live Herdr panes so it survives a tower restart: the tool marks the new pane with a token (`sb_opened_by=<sender session id>`, kept fresh by the opened main) and refuses, with an error the tower relays to the sender, when the sender already has one live main a tower opened (opens are serialised, so one in flight counts); a fork always opens, and its main counts toward no sender's. Since 0.138.0 a workspace has no limit of opened mains (it was 2; the boss, 2026-12-04: 「用意是防止協調台不停地自動開新主代理 不需要這個防護，這件事情完全沒發生過」). A refusal is not remembered, so the same request may be tried again once a main has finished.

`STRAW_BOSS_ROLE=main` stays in the new tab's shell, so a pi promotes itself only when the pane also carries the one-time token `sb_open_main`, which the first such pi consumes; a later pi started in that shell stays a chatter. An optional `duty` (`coordinator` or `standing`; an integrator comes only through `role: "integrator"`, and a train takes none) is written beside it as `sb_open_duty`, which the same pi consumes with the claim: it appends the kind entry (`opened by tower <id> as <duty>`) and keeps the kind in its role record, so a Herdr restore before its first message brings the main back with its kind. The integrator door writes `sb_open_duty=integrator` itself.

Any failure (the start, the wait, the delivery) closes the pane the tool created, never its tab (a split the boss made there during the waits stays; Herdr closes the emptied tab), nothing having been handed over, and reaches the tower's model as an error that its prompt tells it to relay to the sender. The tower remembers each sender and request for the life of its session: the same request never opens a second main, whether the first attempt is still running, succeeded (the repeat answers that a main was already opened), or failed (the repeat is refused, not retried). A tower restarted in between forgets, and different wording is a different request.

</details>

#### Choosing a main's model

By default, a new main uses pi's default model.
To prefer Astra over Opus with fixed `medium` thinking for coordinators working on pi extensions, put this in `~/.pi/agent/jev-picks.json`:

```json
{
  "mainModel": {
    "criteria": {
      "agent-tooling-dev": {
        "description": "Development of pi extensions such as pi-straw-boss and pi-team-work.",
        "kinds": ["coordinator"],
        "result": { "model": ["openai-codex/gpt-6.3-astra", "claude-bridge/claude-opus-5-5"], "thinking": "medium" }
      }
    }
  }
}
```

For this choice Jev sees the topic's name, scope and repository paths, the main's kind, and the sender's name and kind, but no request text.
An explicit `model` on `boss_open_main` or `boss_fork` takes precedence over Jev.
In a category's `result` or `mainModel.fallback`, `model` takes one exact `provider/model-id` or a nonempty ordered list.
At launch the tower chooses the first authenticated model in the session's catalog that supports the requested thinking, or leaves pi's defaults if none qualifies.
It records the candidates and the choice on the topic before handing over the request.
The model stays fixed for the main's lifetime, and a restart or successor reuses the recorded choice even if you specify another model.
The open result and the main's first message explain the choice. Check `board_read` for the model and thinking level, or `sb_doctor` for a configuration error and the file and key to fix.

#### Dispatch

Since 0.163.0 every work a tower hands on reaches a main as a pool item, never as free text ([spec](specs/2026-12-11-tower-dispatch.md), `src/pool/dispatch.ts`, `src/server/dispatch.ts`). The item carries a `dispatch` record only sb writes: the requester (the sending session, or the forwarding tower for the boss's own message, a head relay or another tower's send), the request as it came, where the boss's words came from (his own message, or relayed by the head with its ask id), the round, and every offer. Its description is always rebuilt from that record, so a holder's edit never rewrites the requester's words; a holder's notes sit under their own heading. Its check is the request's `check:` line, else the verdict that the result reached the requester.

The tower offers with `tower_reply {to, forward: <event id>}` on a work event: a route call, the boss's message, a head relay, another tower's send, a `pool_waits` notice (its item is converted, keeping its id and poster, unless it is directed at a session or bound to a ticket or a teammate's device, which stays as it is), `dispatch_handed`, and `dispatch_returned` after a give-back. The code posts the item from the event's own text and sends one offer under the tower identity (`kind=dispatch item=<id> reply=none`) with the claim and return calls. It refuses a chatter, a tower, a train, an integrator or worker main, a main whose topic does not cover the item's target, a main or lineage that was offered or held the item before, and a second offer in the round. `boss_open_main {forward}` (or `{pool}`, or a plain open, which posts the request as an item too) opens a main that claims the item under its reserved session id, in the checkout that holds the target, and outside the sender's one-opened-main rule. When another workspace holds the item's repository and this one does not, nothing opens: the item is handed to that workspace's tower with a `dispatch_handed` notice; when no workspace holds it, the main opens here in the repository's main checkout.

The offered main accepts with `pool {action:"claim", item}` (found across pools, so a main in another project reaches it) and declines with `pool {action:"return", item, why}`. A text reply takes nothing: the intake tells a main that writes to the tower while it holds an open offer, once, which call takes it. The offer is the main's alone for 15 minutes from its delivery; a decline, the timeout, or a closed lineage returns the item to the placing tower as `dispatch_returned`, which opens a main for it: an item is offered once per round. A holder's give-back or a lapsed lease starts the next round; a give-back in round 3 holds the item for the boss instead. A returned item is told again every 2 hours until someone acts.

A tower run sees each project's live lead and number of local coordinator mains, including other worktrees. Usually the clear owner takes the offer. If ownership is unclear or several mains will share the work, the tower may prefer the lead. The receiver decides how to proceed. It can do the work, use subagents (including nested ones), or ask the tower to open a main. Any holder can offer it on with `pool {action:"offer", item, for:"<session id>"}`. That starts another round of the same item, with the same requester, original text and check. An earlier receiver or holder and its successors cannot get the offer. Delete the stale todo copy after passing the item on. The server delivers the offer even if the sender exits.

On a local turn the lead can open a coordinator itself with `boss_open_main {pool:"<held item>"}` (another round) or `{request:"<new work>"}`. Use `project` for an absolute checkout root, including a submodule, and absolute directories for `topic.repos`. The server checks the seat and project, uses the workspace tower's opener, and records the open in its logbook without waking it. When the device is red, wait for a launch grant and repeat the same call. The tower still controls resources and can ask the lead to hold off. The seat does not let a lead close or revive mains.

The requester gets at most two noWake lines per round: where its work was offered, and who took it as a todo (with why an opened main took it after a decline or timeout); a tower requester gets none and is woken by the main's milestone instead. Only the towers, the offered main or its holder and their lineage, the requester's lineage, and the boss's GUI see a dispatched item (boss, 12/11: 「維持現在的範圍」): other mains' `board_read` and `pool list`, peers' headlines and their counts leave it out, and it is never promoted to a ticket. The requester's lineage may withdraw its item with `pool {action:"drop", item}` while no main holds it (boss, 12/11: 「允許撤回」), and a pending offer's main is told the offer is void; a held item goes through its holder. With `pool.enabled: false`, routes and forwards go as text, as before.

### A main's topic

Since 0.124.0 each main carries a topic: a short name, a one-line scope, and the repos or app folders it owns. The tower decides topics, sb tells a main when a tool call goes outside its topic, and the main can go on or hand the work over with `call_tower` `why: route` to the main whose topic covers it, or to the tower ([spec](specs/2026-11-30-topic-mains.md)). sb also keeps the replies a main owes and reminds it of them.

<details>
<summary>Details</summary>

**Where it is.** `<state>/topics/<session id>.json` holds `name` (1 to 40 characters), `scope` (1 to 160), `repos` (1 to 8 entries: an absolute path, a repository name, or `name/app`), and `by`: `tower`, `proposed`, or `derived`. A linked worktree is the repository its `gitdir` points into, so `~/.herdr/worktrees/<repo>/<branch>` counts as `<repo>`; an app folder covers only what is below it; a path in no git checkout is no repository and is never judged. A name entry matches either the folder name or the last path segment of the `origin` URL without `.git`, ignoring case. Absolute paths still identify the local repository and folder. When adding an entry to `repos`, `tower_topic` takes a bare name or an absolute path: use `editor` for the repository or an absolute path for a particular app. Existing `name/app` entries still mean that app in that repository. To keep or remove an old entry, copy it verbatim or use its displayed name. If two paths display alike, use the stored paths.

**Who sets it.** The tower (the boss, 2026-11-29: the tower decides topics, and only it widens one): `boss_open_main` records the `topic` it is given (by default the tab label and the folder the main opens in) after the main joined and before the handoff, which names it, and `tower_topic` confirms, rewords, or widens the topic of a main of its workspace. `boss_promote` with `topic` proposes one, which never replaces the tower's record. A main changes its own only with `boss_topic`: it rewords the name or scope and narrows the repos; a repo it lacks is refused with the `call_tower` arguments that ask the tower. A main with no topic (one from before 0.124.0, or promoted without one) gets one derived once at its next turn, `by: derived`: its name, the repository of its folder, and those its open todos' anchors already name. `boss_handover` gives the successor the old main's record before the handoff reaches it, and stops when it cannot write it. An integrator holds no topic (`holdsTopic`): none is derived, shown, recorded, or routed to. Every write takes the file's lock; each but the first carries a `rev`, and one made on a version that moved on meanwhile is refused. Local tower runs see up to six recent `tower_topic` writes in their brief (last 24 hours, newest first). Each shows the time, writer, main, revision, changes and `why`, plus the event ID and sender when known. Older records show only the last tower stamp and reason, not a reconstructed change.

**Where it shows.** `board_read` with `level:"detail"` shows the selected main's `topic`, with `provisional` (`derived` or `proposed`) until the tower records one; `tower_list` gives each tab's, and a tower run's brief each main's line.

**The gate.** For a tab's main only (never a tower, a train, an integrator, or a chatter, and not in a tower run), sb lets these three kinds of work proceed outside the recorded topic, with one notice per target; outside a provisional (derived or proposed) topic the same calls pass, each pass is logged, and the main is told once per repository, in the call's result, to ask the tower to confirm its topic, with the `call_tower` args. A writing `subagent` whose child starts in a repository outside the topic (the call's `cwd`, an empty one meaning the main's folder, else its role's, by Maestro's own rule), and a `subagent_resume` whose session file names such a folder: every role but `reader`, `scout`, `reviewer`, `adversarial-reviewer`, `media-tester`, `visual-tester`, and roles named for scouting, research, or review, a bare launch included; sb's subagent host asks the main over the event bus inside the tool's call, before Maestro sees it. A `git worktree add`, `git branch <new>`, `git checkout -b`, `git switch -c` (and `--orphan`), or `herdr worktree create` (in the repository Herdr picks: `--cwd`, else the `--workspace` checkout, else its selected workspace's; asked for `--cwd` when sb cannot tell) run in such a repository, at `bash`'s `tool_call`: only the word a simple command runs counts, a subshell's `cd` ends with it, and `bash -c` strings are read, but a script the command runs is not. A todo whose `anchor` or `metadata.cwd` names one, each todo on its own when a change points it somewhere new (a create, a batch, an update, an import's open tasks), as pi-todo-ledger's change guard `sb-topic`, else at rpiv-todo's `tool_call`. The notice names the topic, the target including its app folder, and live mains known to cover it. You can continue, or hand off the work (`why: route`, that folder as `route`), or ask the tower to widen this main's own topic (`why: blocked`, no `route`).

**Optional audit quote.** No override is needed. For the log, you can still quote the boss in `topicOverride` (the launch), `metadata.topicOverride` (the todo), or a `# sb-topic-override: <his words>` comment (the command). The quote must come from a prompt the boss submitted in this session’s terminal. If he types `/work fix the tests`, “fix the tests” counts; words added by the template do not. Prompts queued during compaction still count. If pi handles a line as a command (for example `/boss` or `/settings`), it is not a prompt. An unregistered `/x …` that pi sends as ordinary text does count. A bare `!` or `!!` is too short to quote. While pi is streaming, Alt+Enter queues even `! some words` as a follow-up you can quote. When pi is idle, Alt+Enter runs it as a shell command, just like Enter. Messages sent by intercom, Straw Net or an extension do not count, nor does a custom entry in pi’s transcript. If Straw Net sends a key, a paste or a prompt into the editor, the whole draft stops counting. While a send is still in progress, even clearing and retyping cannot establish a quote: the send could still reach the editor. If all sends succeeded, clear or submit the draft and retype the quote. If any send timed out or failed, delivery is unknown: wait a minute after the last send finishes, then clear the editor yourself and retype. Submitting does not clear an unknown outcome. A send that never returns keeps the draft ineligible. sb keeps its own record in `<state>/typed/`. Like other files owned by your OS account, that record is not protected against a program running as you that deliberately edits it. If the prompt predates this check, type it again. sb logs each verified quote to `<state>/topics/overrides.jsonl` and says so in the pane.

**The route.** `call_tower` with `why: route` and `route` (the repository or app path) carries `why=route route=<path>` in its header, from a main and from a tower run alike. Since 0.135.0 the sb server's intake hands the work on by code ([spec](specs/2026-12-02-tower-direct.md), `src/server/towerdirect.ts`): when exactly one live main of this computer, in any workspace and not the sender, has a topic that covers the path (an app topic does not cover its whole repository; a relative path is read in the sender's folder or its checkout, and a bare topic entry such as `apps` in its own main's, when their first folder is there, so `apps/web` from one repository never matches another main's `apps`), and that main's matching topic entry is an app folder or deeper (a whole-repository topic goes to a run, which judges scope), sb posts the request as a pool item and offers it to that main (`kind=dispatch`), which claims it as a todo or returns it with why, records the hand-off in the logbook (`route`), and tells the sender where it went; a sender whose own topic covers the path is told to do the work itself. Otherwise (no covering main, several, a net sb cannot read, a route a tower sent, a sender or main opened for a teammate's device, or a hand-off its main did not confirm) a tower run wakes at once, as for `blocked`. In one event it gets sb's routing advice and the sender's full request. The advice names the live mains whose topics cover that path, with their scopes, so the run offers the item to the one whose scope fits with `tower_reply` `forward` (the event's id); if none fits, it opens a main with `boss_open_main` `forward` and a `topic`, without widening another main's topic. Before opening a main for the route, the run must take any unread message from that sender waiting for this run; messages from other senders do not hold the open. A resident tower gets the original call without the advice. `towerRuns.direct: false` in `config.json` turns the hand-off by code off.

**Owed replies.** sb reads the main's branch for each intercom ask that reached it and each message whose header says `reply=expected` (not a `handoff`, whose answer is the done report its opener tracks). At the start of a turn, sb reminds the main of requests an earlier turn left unanswered. For a native ask in `intercom pending`, use `intercom reply` with its message id; this answers only that ask. An sb request is not a broker ask: use `intercom send` to the sender's session id without `replyTo`, or `call_peer` if it reaches that sender. A delivered send counts even if the sender changed names. A remote origin marks where the work started, not where to send the reply. For a tower's sb request, call that tower with `call_tower`; work a tower handed on stamped `fwd-from=` is owed to that session instead, answered with a send to it. A request also clears when the asker supersedes or retries it, or after 24 hours. At each turn's end sb writes `<state>/owed/<session id>.json`, which `board_read` shows as `owed` only at `level:"detail"` and a tower run's brief as `owes N replies`. Before reminding the main, sb checks whether the process owner record for the ask names a subagent and records its `bye`. A process exit alone does not clear the item: a main can reconnect. For native asks, sb also checks whether the broker still has an unexpired pending record. An unavailable broker directory or a local reply tracker emptied by a reload does not count as a cancellation. A broker rejection confirming that the ask is closed or that the asker is gone also clears the ask. The board file records dropped message ids and reasons separately from the replies still owed.

</details>

### Forking a main's work

Since 0.125.0 a main whose work splits into two packages hands part of it to a new main with `boss_fork`: the todos it names move to a session id sb reserves, the tower opens a main under that id with the topic it records, and that main imports them ([spec](specs/2026-11-30-boss-fork.md)). A todo whose subagent still runs stays until its result is in.

<details>
<summary>Details</summary>

**The call.** `boss_fork {ids, topic: {name, scope, repos?}, why, replies?}` is for a tab's main that holds a topic; a tower, a train, an integrator, a chatter, a main a teammate's device opened, and a teammate's turn are refused. The list must be pi-todo-ledger's (0.12.0 or later), since only it moves tasks. sb refuses the whole call, and names each todo and child, when a todo's subagent still runs: its run is in pi-subagents' registry of the process (one of its `metadata.herdr` run ids, or its `owner`), a Herdr pane still runs the session file that binding recorded, or this session's launch scripts list it unfinished; the last two outlive a restart of the source's pi. When Herdr's pane list does not answer, a bound todo stays as unknown. It refuses an open dependency that crosses the batch (include both ends, or finish one); an edge whose other end is completed or deleted is dropped. `repos` defaults to every repository the todos target, the main's folder first while there is room; more than 8 are refused before anything moves, and a given `repos` gets the same coverage check. `replies` names owed replies the moved work answers.

**The steps.** sb writes `<state>/forks/<id>.json` for a random session id and moves the todos with `todo move` through `ctx.executeTool`, so every guard judges the move. It writes the handoff `<state>/forks/<id>.md` from the moved todos (each one's anchor, `metadata.cwd`, owner, last evidence, and dependencies; each folder's checkout, worktree, and branch; the replies) to a temporary file renamed into place, and sends the tower a `call_tower` whose header says `why=fork fork=<id>`. The tower's gate wakes a run for it only when the fork's record names the broker's sender as its source, and refuses any other. The tower calls `boss_open_main` with `fork`: the record must be moved and its source must be the sender, and the topic (the proposal by default) must cover every target of the moved todos. The main opens in the source's folder with `pi --session-id <id>`, its tab named for the topic, and its first message says to import before anything else; the open counts only once the topic is on disk and that message delivered. When its `todo import` (`append: true`) succeeds, its sb takes over the replies that moved, records each old and new id, removes the move file, and sends the tower a milestone (`why=milestone fork=<id>`), which the tower's gate records without waking a run, unless the tower asked that main something.

**Checking a fork.** The source or its recorded successor calls `boss_fork {"fork":"<id>"}` with the full reserved session id to check progress without sending a message.
`asked` means the request went out, not that the tower acted on it.
After five minutes without confirmation, sb reports `stalled`, counting from the last attempt or, for an older record, the reservation.
`opened` means the tower recorded the topic and delivered the handoff; `imported` means the destination ledger recorded the original move and all its todos.
If sb cannot reconcile the pane and session lists or an open is still in progress, it reports `ambiguous` and sends nothing.
After recovery, use the retry call shown in the result, for example `boss_fork {"fork":"<id>","retry":1}` after one attempt.
The source checks the move and claims the next attempt under the fork lock, so repeating that call cannot send twice.
Only the tower opens a tab, claiming that same fork before it looks for a live session, so even a late original request cannot open a second tab beside it.

**Stopping halfway.** Each step is on disk, and no step goes back. `boss_fork` with the same ids can repair a lost handoff, but only for a fork of this main: its record must name this main, exactly these ids, and the move its tombstones carry, so a plain `todo move` is never taken over. After a lost move result it asks the ledger again, which rebuilds the move file from its tombstones without a second move; it writes the handoff again, and the mark of the replies it handed over, once per fork. Repeating the original ids does not resend an unanswered request just because time passed. A first pickup after a move, a change of owner, a main that joined without a handoff, or the loss of an opened main can prompt a new request; `boss_open_main` with `fork` opens the same session id, and pi resumes its journal, or it finishes the open in the pane of a main that joined before its topic and handoff. Until the tower's topic for the new main is on disk it is not reminded to import and `sb-fork` refuses its import, so the todos never land under a provisional topic; after that it is reminded at every turn that does not carry its handoff, an import whose result was lost is found in the snapshot's `receivedMoves`, the replies are taken before the import counts, and a milestone the tower did not take goes again at the next turn. The todos are never in two lists: the source keeps tombstones that `update` cannot change, and only the reserved session can import the file.

**The guards on a move.** pi-todo-ledger refuses a move unless every change guard opted in with `moves: true`, and sb's three guards do. `sb-fork` refuses a move of a todo whose child still runs, whoever calls `todo move`. The train guard `sb-train` refuses any move in a train. In a main it judges the whole batch before anything moves and keeps what the train holds: a train todo (`metadata.sb`), a todo that waits on one, and a todo one waits on, even when `dropBlockers` would cut the edge; one refusal names each such todo with its reason, and nothing of the batch moves. Without `dropBlockers`, pi-todo-ledger refuses an edge that crosses the move itself, before any guard runs, and names only the first one; with `dropBlockers` the train guard sees the batch and lists all. It judges an append import on the tasks it appends: only an integrator takes a train todo, only of the project of the train todos it holds, and never a train's step. The topic gate `sb-topic` lets a move pass, since it gives no todo a new target, and judges the appended tasks against the receiver's topic.

**What stays.** Monitors, loops, `boss_watch` watches, and running children stay with the source, and the handoff says so.

**Opening, and who holds the todos.** The boss, 2026-12-04, on a fork that waited behind two unrelated mains a tower had opened: 「他媽的只有兩個主代理是什麼設計」. A fork always opens: its source splits its own work, so no limit of opened mains refuses it, and its main (found by the record that names its session id) takes no place of its source's one, in the opener and in a revive. Until its main opens the todos are the fork's, held in its move file and off the source's list: the source is reminded at each turn that the fork waits and that it must not work them, and every refusal or failure of the open says so and that the tower opens it again once its cause is fixed; nothing tells the source to keep them. sb itself does not retry the open: with the limits gone, what refuses a fork (its record, its topic, a folder pi must not start in) needs the tower or the boss to change something first.

**A handover.** The boss, 2026-11-30: 「讓接班的 main 接管」. Once the successor took its handoff, `boss_handover` gives it every fork the old main started that is not imported yet; a handoff that does not arrive hands none on. Each fork is first made whole from the old main's tombstones (its move file and `moved` step, as a pickup would), and a reservation whose move never committed stays. The record names the successor as its source and keeps the session the todos moved from. The old main tells the successor directly which forks it took over (each fork's id, its todos' ids in the old list, and the `boss_fork` call that picks it up), and the successor's sb reminds it at each turn until each fork's main is opened. The successor uses `boss_fork` with the fork id, since a handover exports no deleted todo and its own list may reuse the old numbers.

</details>

### Before pi starts in a folder: the settings check

pi 1.4.0 reads `<folder>/.pi/settings.json` at startup, whole and with no size limit, before any extension loads and before the trust question (`SettingsManager.create(cwd, agentDir)` with the project trusted by default, in `dist/main.js`; upstream issue [earendil-works/pi#11421](https://github.com/earendil-works/pi/issues/11421)). A link to `/dev/zero` makes pi grow without bound, `/dev/stdin` or a FIFO blocks it for good, and a huge file is read whole. No extension can step in, so whoever starts pi looks first: Straw Boss does it before it creates anything for a new pi (`src/trust/settings.ts`).

#### The probe

Inspecting the path in the boss's own process always diverges from what the kernel does for pi (`.pi -> /proc/self/cwd` means whoever looks, link targets that are not UTF-8, `/DEV` on a case-insensitive disk, Windows paths), so the kernel resolves it. Cost: one `lstat` of `<folder>/.pi` when there is no `.pi` (`ENOENT`/`ENOTDIR` means no file, no child); when `.pi` exists, one short child process (`process.execPath`, `--max-old-space-size=32`, no input, working directory `<folder>`, the same as pi's). The child first `lstat`s `.pi` and `.pi/settings.json` relative to that directory.

<details>
<summary>Details</summary>

With no link involved, `ENOENT`, `ENOTDIR`, or `EACCES` means no file (pi's `existsSync` is false or its read error is caught: `tryLoadFromStorage` in `core/settings-manager.js`); a link it cannot follow or open is refused, whatever the error. It then `stat`s the path, following links, before it opens anything: a directory is fine (pi catches `EISDIR`), and anything but a regular file is `special` and is never opened, so a FIFO's writer is not released and no device is touched. A regular file is opened with `O_RDONLY|O_NONBLOCK`, `fstat`ed again, and read through the descriptor with a fixed buffer, whatever `st_size` says (so `/proc/self/pagemap`, size 0 and endless, stops at once), `large` when more than 256 KB arrive. It prints one JSON line (the parent cuts its output at 4 KB). Any other error, a link loop (`ELOOP`) included, refuses as `unreadable`.

</details>

#### What is refused

A `settings.json` that is not a plain file (a device, FIFO, or socket, or a link that ends at one), one over 256 KB, one that cannot be looked at (`unreadable`), a link the check could not follow or open, whatever the reason (a dangling link is refused too, though pi itself would skip it: a per-process link such as `/proc/self/fd/17` is missing for the check but is pi's own terminal for pi), and one the check did not finish (also a failed start of the check itself): no answer in 5 seconds (the child is killed), a crash, or output that is not the expected line is `unchecked` ("could not be checked in time"). **What is fine.**

<details>
<summary>Details</summary>

No `.pi`, no file, a directory at the path, and a plain file of at most 256 KB, also through links. A file swapped for a device or a link between the check and pi's start is not covered; the window is the few seconds of the opening. The look is asynchronous, so the boss's event loop is not blocked; every opening (a new main, chatter, or base, the tower's tab, an opened main) refuses before it creates anything. An adopted tower pane that reports no folder is checked as the folder the tower is for (the workspace's checkout, else the opening cwd), since herdr gave nothing better.

</details>

#### Bounded stall

A `settings.json` on a hung network or FUSE mount can stall the read; the child's timeout bounds it, and the opening is then refused as `unchecked`. **Remaining gap.** The child's file descriptors differ from pi's: its `/dev/stdin` and `/dev/fd/0` are `/dev/null`, its stdout and stderr are pipes. A link to `/dev/stdin` or `/dev/fd/N` therefore never shows pi's real descriptor: the child's pipes, sockets, and devices are `special`, and a number the child has not opened is refused as a link it cannot follow. On macOS the child's `/dev/fd/6`, `8`, and `10` are the directory `/`, as pi's are, so such a link is allowed as a directory.

<details>
<summary>Details</summary>

The check is wrong only if pi holds a regular file at a number where the child holds something else, which no tab Straw Boss opens arranges.

</details>

#### Where it runs

Every path that starts pi in a folder: the GUI's + New base, + New chatter (new tab and split), and + Main (`spawn.ts`), the tower's `boss_open_main` (`opener.ts`), a tower's own tab (`towertab.ts`, new or adopted). A refusal comes before the workspace, tab, or pane is created, so there is nothing to clean up.

#### What the person sees

The deploy panel fails its first step (`create`) and says, in the page's language (zh-TW first, English), that nothing was started, which file, and why. The server's answer carries the facts (`settings: {path, why, size?, limit?, code?}`) and the page words them. A tool or the LLM (`boss_open_main`) gets one English sentence with the same path and reason. The upstream issue is named here only, never in the interface.

<details>
<summary>Details</summary>

This guard can be removed once pi fixes #11421. When pi is newer than 1.4.0, check `SettingsManager.create` in its `dist/main.js` (and `FileSettingsStorage` in `core/settings-manager.js`): once it skips an untrusted project's `settings.json` until the trust question is answered, or reads it with a size and file-type limit, delete `src/trust/settings.ts`, its calls in the paths above, and the `deploy_settings_*` messages.

</details>

### Closing an opened main

A main a tower opened tells the sender and the tower when its work is done, then waits; the tower closes it with `boss_close_main`, unless the main says it awaits a boss decision. The tower may close only a main of its own workspace that it opened itself and that Herdr reports idle or done, and the main decides for itself whether to accept the request to quit.

<details>
<summary>Details</summary>

A main a tower opened (`boss_open_main`) tells the sender and the tower when its work is done, then waits; the tower closes it with `boss_close_main`, unless the main says it awaits a boss decision. The handoff message names both (`Sender:` and `Tower:` with their session ids) and says to report the outcome to the sender with `call_peer` (`to: caller`) and to the tower with `call_tower` (`why: milestone`, no reply); the main prompt repeats it for a tab a tower opened. A standing main is the exception: its handoff promises no close and asks for no done report and the tower's rule above applies only to a main that reports done. `boss_close_main` refuses a standing main (in the session tool and in a tower run), and `boss_open_main` with `duty: "standing"` answers that no done report comes; only the boss closes a standing main, while the box still ends one a peer opened when its device leaves the team or loses `dispatch`, or on a signed stop. The tool is registered in towers only and takes a main's intercom name or session id. The tower checks first, from Herdr's view:

- the session is in the tower's own workspace and is a main (`sb_role=main`);
- its pane carries `sb_opened_by`, so a tower opened it, or its role record says it handed over and its successor is live ([Closing a main that handed over, and a dead agent pane](#closing-a-main-that-handed-over-and-a-dead-agent-pane)): a main the boss opened that did not hand over is never closed by a tower;
- Herdr reports it `idle` or `done`.

Then it asks the main's own extension to quit as `/boss close` does, over the intercom extension channel `straw-boss/control` (the "capable" audience; a message is for one session, `to`; the sender id is self-reported like every pi-intercom identity, so the channel rests on the same-user trust boundary: a same-user process posing as the tower could close an idle tower-opened main, which that user can already do with `herdr pane close`). It does not use the GUI server, which may be stopped, and a bridge's `close` answers only that server. Only a main opened by a tower registers the channel (right after it consumes `sb_open_main`), and so do a main that handed over and every tower.

The opener is saved in the session with its pane, and only the same pi in that pane restores it: after a `/reload`, `/resume`, or `/fork` there the main writes `sb_opened_by` again and registers the channel again. A pi started anew (`pi --session`, `pi -c`) and a session in any other pane count as the boss's main, which no tower closes, and so does a `/new` session, which carries no opener. A later claim saves its own opener, none, over the earlier one.

```text
{type: "close-main", to: <main session id>, reqId}                              tower → main
{type: "close-main-result", to: <tower session id>, reqId, accepted, reason?, busy?}   main → tower
```

The main decides, and accepts only when all of these hold: the sender is the tower token holder of its workspace, its own pane carries `sb_opened_by` or it handed over (its `successor` entry), and nothing running would be lost, checked before closing (no running turn, no queued message, no open dialog, no running background monitor, from the bridge's `closeCheck`) plus no subagent still running (pi-herdr-agents' activity files under its session). On accept it answers and then quits the way `/boss close` does: pi shuts down, its tokens are cleared, and its pane closes (an emptied tab with it). A refusal says why.

One for something running (`busy: true`) is asked again every 3 s for up to 15 s, since a main sends its done report from the turn that ends right after; any other refusal is final. A main that does not answer within 10 s (a pi-straw-boss without the channel) leaves the tool with an error and closes nothing. After an accept the tool waits up to 30 s for the session to leave intercom and says whether it did.

The tower runs pi's default model unless you set one for it in `~/.pi/agent/straw-boss/config.json` (under `PI_CODING_AGENT_DIR` when that is set):

```json
{ "towerModel": "claude-bridge/claude-sonnet-5-5" }
```

Straw Boss passes it to pi as `--model` whenever it starts a tower, and reads the file at each start, so a change applies to the next tower without a reload. A tower already running keeps its model; restart it (or switch with `/model` in its pane) to change that one.

</details>

### Reviving a dead main

A main that dies (a crash, a kill, its pane or tab closed in Herdr) is brought back by its tower as itself: the same pi session in a new tab, with its role, kind, name, board row, todos, and the waits it held. The code finds the death and wakes a tower run with a `main_died` notice; the run decides with `boss_revive_main`. A main never revives another main, and nothing is revived without a run's decision.

<details>
<summary>Details</summary>

**What a death looks like.** A main's role record (`roles/<key>.json` in the state folder) is dropped only by a close on purpose. A shutdown that is no close and no `/reload` writes `ended: {at, reason}` into the record: `quit` for a `/quit` or Ctrl-D, `new`, `resume`, or `fork` for another session of the same pi, and `signal` when pi turned a SIGHUP or SIGTERM into its quit (a listener added after pi's own tells the two apart). A crash, a `kill -9`, and a pane or tab Herdr closes run no shutdown at all and leave no mark: a probe on 2026-11-23 found `herdr pane close` and `herdr tab close` end pi with no `session_shutdown`. One table (`src/dead.ts`) then decides each record: `closed` (no record), `invalid` (its file fails the checks below), `live` (a pane runs its file, the broker lists its id, or the file moved in the last minute), `quit`, `stale` (the file has not moved for 24 h), `restoring` (Herdr's recovery window is open, or the death was seen only once), and `dead`. A main that handed over with `boss_handover` reads `handed`, whatever ended it after, and is never raised or revived: its successor holds its work.

**Who acts.** The sb server's tower sweeps every workspace it serves once a minute. A main or train that is `dead` in two looks a minute apart, outside Herdr's recovery window, becomes one `main_died` notice on that workspace's queue, once per death (the session file's size and mtime when it was found); the notice names the main, its kind, its tab, its board line, how long ago its file moved, and its subagents by class. A main that dies within 10 minutes of a revive, or whose revive failed in the last 24 h, is listed and not raised. The run's brief lists the workspace's dead and quit mains under "Mains that ended without a close", a `tower_reply` to a dead main is kept for its revive and the run is told so, and `boss_open_main` for a sender whose own main died says that main can be revived. A pi tower has the same tool; it sweeps nothing.

**`boss_revive_main {action, session, reason}`.** `list` shows the mains and trains of the workspace that have a role record, with their state; `revive` takes the session's id, an id prefix of 8 or more characters, or its name, and one line of reason. A local run and a pi tower have it; an ally run and the head tower do not. It refuses, with the reason and with nothing opened:

- a chatter (it has no role record and holds nothing a tower restores: resume it with `pi --session`) and a tower (it comes back by itself);
- a main opened for a teammate's device (`sb_opened_by=link:<device>`): its route has lapsed and the device's trust may have changed, so the device asks again;
- a session a live pane runs, the broker lists, or whose file moved in the last minute, checked once more just before pi starts;
- a session file that is no regular file under pi's sessions folder, whose header id is not the id in its name, that has a subagent's policy sidecar, or whose working folder is outside the workspace's checkout;
- a session of another workspace (that workspace's tower revives it);
- a tower-opened main whose sender has another opened main now (a fork's main is neither refused nor counted; here, for the integrator, and for a train's code, a pane counts only while a pi runs in it and the broker lists a session there: never by the tokens a dead pi leaves for up to 10 minutes, and never the dead main's own old pane);
- an integrator while integration is off or its project has a live integrator;
- a death already tried once, a session whose revive failed in the last 24 h (the pi a failed revive closed leaves a new death, so the failure holds for the file, and the boss decides a retry), and a session revived twice in the last 24 h.

A `quit` main is revived only when a request names it. Revives and opens share the opener's queue (a pi tower's two tools share one opener; an ally run of the server opens on a queue of its own), and a lock in the state folder keeps a pi tower and the server's tower from reviving one file at once.

**How.** The tower makes a new tab in the record's workspace (cwd: the session's own folder; label: the session's name, a train's code label for a train) with `STRAW_BOSS_ROLE=main` (`train` for a train), writes `sb_open_main=1`, `sb_revive=<key of the file>`, the record's `sb_opened_by`, a train's `sb_train`, and the record's kind as `sb_open_duty` where the session has none, and starts `pi --session <file>` with no `--name` (pi restores its own). It waits up to 60 s for the pane's `sb_role` and for the broker to list the dead session's own id there; another id is a failure. If another pane runs the file by then, the revived pi's pane is closed and that one keeps it. The revived pi consumes the tokens as an opened main does and gets one handoff, written by the code: when and how it ended, which tower revived it and why (a reason given in a teammate's turn is framed as that peer's words), what came back and what did not (monitors, loops, watches, subagent watchers), what to do now, the link waits and wait cards it holds (a boss press whose notice did not reach it is named; the server's tower knows these, a pi tower's revive lists none), and the messages kept for it. The old tab is closed only when the tower opened it and its one pane is the dead pane at a bare shell (`herdr pane process-info` lists the shell alone), and then by closing that pane, which Herdr closes the tab with; every other old tab stays. Each try is kept in `<state>/revive/<key>.json`. A standing main's or a releaser's handoff, and its successor's first message (`boss_handover`), add two lines: re-arm its watches, monitors, and loops from its handoff or board, since a restart retires them; and a retired monitor or loop is not finished, so it checks that one's own end condition before acting on a done-wake (2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md)). A standing main or a releaser that a Herdr restart resumes gets the same two lines in a `straw-boss-arm` message once the restore makes it its tab's main again, with subagents or none.

**What comes back.** The intercom id is the pi session id, so everything keyed by it finds the revived main without a copy: its board row, the towers' expected replies, the link waits told to it, the wait cards it raised, and its todos (in its own session). Its role, kind, opener, and name come from the record and the session's entries. A train comes back as the same train when its trainboard says it is under way, its writer is gone, it wrote that board, and no live pane carries its code; the open's "a code is used once" is set aside on this path, and on the integrator's reopen that takes back a train whose session still runs after an sb server restart ([Merge train](#merge-train), the car book's saved copy).

</details>

### A main closed with unfinished subagents

A main closed on purpose (`/boss close`, the page's close, `boss_close_main`, the idle wrap-up) with no successor stops its unfinished subagent runs with it, and its tower decides who continues the work: reopen that main, or open a main that adopts it (the boss: 「一併關閉，通知塔台」; [spec](specs/2026-12-01-straggler-rescue.md)).

<details>
<summary>Details</summary>

- **The close-out.** In its own process, before pi quits (20 s at most), the main writes `<state>/closeouts/<key>.json` with its role record and each open run (name, role, todo, session file, worktree and branch), then stops them: a tracked run by the host's own `subagent_cancel`, whose cancelled result says it was closed with its main and starts no turn; a pane proven to be the run's own by `herdr pane close`; a pane someone started by hand never. Each run's straggler record then says `closed-out`. A crash keeps the role record, and `main_died` covers it.
- **The tower's notice.** The sb server's one-minute sweep turns each finished close-out record into one `main_closed` notice on the workspace's queue, naming each run and its outcome, with the two calls. A record cut off at `closing` is told after 2 minutes, saying its stops are not confirmed. Nothing is told after 24 h.
- **Reopen.** `boss_revive_main` with `action: "revive"` takes a closed-out main: its role record comes back from the close-out record under the revive lock, and it is revived as a quit main. Its start scan offers its closed-out runs as stragglers.
- **Adopt.** `boss_open_main` with `adopt` opens a main under a reserved session id in the closed main's folder, with its topic; its first instruction is `todo {action: "import", session}` of the closed main's file. Its notice waits for the import (10 minutes at most), and a rescue before it is refused, since it would bind to no todo. Reopen and adopt exclude each other: the first writes `taken`.

</details>

### A main's own handover

**When one pi process has run for a long time.** By default, sb suggests a handover when the process has run for at least 8 hours and uses at least 700 MB, or uses at least 1,024 MB at any age. The reminder gives the readings. It never starts a handover or blocks work. If there is work to pass on, bring the todos up to date and follow the steps below. Neither `/reload` nor `boss_rotate` replaces the process.

The reminder goes to local coordinators doing sb work, standing mains (including project leads) and integrators between trains. It waits for a settled turn, an empty queue and no open dialog, child, monitor, loop, watch or parked work. If two hours pass without a break, sb adds the reminder to the next local run instead. A whole-main `boss_snooze` holds both forms. Together they can appear at most once per 12 hours in the same process, even across `/reload` or `boss_rotate`. A new pi process starts with no such limit carried over.

To change the thresholds, set `"longRun": { "enabled": true, "hours": 8, "mb": 700, "anyAgeMB": 1024 }` in `~/.pi/agent/straw-boss/config.json`. Set `enabled` to `false` to turn off the reminder. Each threshold takes a positive number. A missing or invalid value takes its default, as does an unreadable file. The minute check samples memory at most once every 15 minutes (1 MB here is 1,048,576 bytes). On macOS it reads this process's physical footprint, which counts compressed memory. If `footprint` fails, sb keeps the last reading so that a timeout does not restart the two-hour wait. With no previous reading, or on other platforms, it uses resident memory.

A main that rotates its session opens its successor itself with `boss_handover`: no `/new`, and nothing for the boss to do. The successor opens in the same workspace under the old main's name and kind. Its first prompt names the handoff file.
Before writing the file, the old main calls `boss_handover` with `reason` alone: sb opens nothing and lists the unfinished tickets to hand off with `team_work handoff`. A todo is bound to a ticket only by a non-empty string in `metadata.ticket`; optional `metadata.ticketSource` names the tracker. The subject is ignored. Without a registered `team_work` tool, sb omits both handoff reminders and the integrator’s instruction to close a work order. `boss_fork` gives the same reminder for the tasks it moved. sb does not post to the tracker.
When the main saves a todo list beside the handoff (`handoff.md` → `handoff.todos.json`), the prompt says to import it first. This keeps task ids, dependencies and evidence, including completed tasks; only deleted tasks are left out.
Until it imports, sb's guard `sb-carry` refuses a new todo (a `create` or a flow's import) and names both imports: the file, and `todo {action: "import", session: <old session file>}`, which the first prompt names too, as the fallback, or alone when the old main could not write the list. Updates and deletes pass. The import ends the carry; with none it lapses after 30 minutes, with one line. A rotation's new session owes the same carry. A main that handed over writes its capacity file with no open work, and from the moment its successor's id is known sb marks that successor as its heir (`pool/heirs/<old id>.json`) until its role record says `handedOver`.

<details>
<summary>Details</summary>

`boss_handover {handoff, reason}` is a joined main's tool. The handoff file must exist; `reason` is one line. It goes through the opener's safe start: the settings check of the main's folder, a new unfocused tab labelled with the main's name, `STRAW_BOSS_ROLE=main` with the one-time `sb_open_main`, the main's own `sb_opened_by` and its kind as `sb_open_duty`, `sb_handover_from=<old id>`, and pi started with `--name <old name>`. Once the new pi is the tab's main it gets one message: read the handoff and follow the session-rotation rule, its kind is already set, and tell the old main with `call_peer` (`to: caller`) that it took over. The old main is then told how to give up its role (`boss_duty coordinator`, `boss_rename` to `old <name> (handed over to <id>)`, monitors and loops stopped, board cleared), and its workspace's tower hears of the handover (a `call_tower` with `why: milestone` naming both sessions, whose header names the successor, `handed-to=`, so the tower's gate queues it as an event). The old main then closes itself (2026-11-26, [rotation close](specs/2026-11-26-rotation-close.md)): the successor's own `call_peer` to it (or intercom `send`, not an ask) in a turn of its own, which the prompt asks for, is seen by the successor's extension as a tool result and told to the old main's over `straw-boss/control` (`took-over`; only the process that heard it, or that process after a `/reload`, acts on it), and once nothing of the old main runs (no turn, queued message, dialog, monitor, loop, watch, or subagent, looked at each minute; a Herdr or watch-list read that fails counts as running) sb clears its board and closes it and its pane as `/boss close` does, under auto mode too; a subagent's result that reaches it meanwhile goes to the successor, quoted as the child's, and after 6 hours still blocked the tower hears it once (`why: blocked`) and nothing closes. Its role record is marked handed over, so a later close of its tab raises no `main_died` and no tower revives it. One live successor at a time: a second call while the first successor's pane lives is refused, and so is one while a handover is under way or while Herdr cannot say whether that pane lives. A chatter, a train, a tower (which has no such tool), a main opened for a teammate's device (its successor would run outside the device's revoke and signed stop), and a teammate's turn are refused; a failure closes the tab it made.

</details>

### A main's own rotation

Use `boss_rotate` when a main needs a fresh context in the same pi process, pane and tab ([original design](specs/2026-11-30-boss-rotate.md)).
The new session keeps the main's name, kind and topic; `boss_handover` opens a successor in a separate tab instead.
An ordinary `/new`, `/resume` or `/fork` switches sessions without handing over running work; a successful live rotation can give verified work to the successor.

Call `boss_rotate` with `reason` alone first: sb starts nothing and lists unfinished tickets for `team_work handoff` when that tool is available.
If a bound ticket has not been shown to the source session, sb refuses to schedule the rotation and shows the list.
Then pass `reason` (one line, up to 200 characters) with either `brief` or an existing regular `handoff` file, never both.
The `brief` has two nonempty fields: `plan` (up to 2,000 characters for the agreed plan, decisions and limits) and `next` (up to 500 characters for one next step pointing to its todo number).
Keep task details, checks, evidence and references on the todo; the successor uses `todo get` instead of copying them or the transcript into the brief.
End the turn after scheduling; sb exports the final todo snapshot beside the handoff.
For a verified live transfer, setup restores the todos: check the expected items and do not import again.
Without that restoration, follow the pickup message's import instructions, if any, before acting on the handoff.

<details>
<summary>Details</summary>

**What can follow.** The live path transfers the pi-todo-ledger snapshot and, with sb's active subagent host, Maestro's verified child runs, sb's host control and the sb server's board and review-thread routing.
With sb's subagent host active, `boss_rotate` requires a reply from pi-todo-ledger 0.22.0.
Whenever the ledger answers the rotation probe, pi-todo-monitor 0.2.0 must also answer, even if the host is off, the todo list is empty and no monitors or loops are running.
With the host off and no ledger reply, a missing monitor reply alone does not block rotation.
Active monitors and loops can follow when pi-todo-monitor confirms the same transfer; pi-loop-monitor 0.2.8 can report exits to `thread_wait` but cannot confirm a transfer.
A child must be a verified non-persistent launch whose result is still pending; an unverified child, a persistent child, a steer or resume fallback in flight, or an unresolved result owed by a retired child blocks the transfer.
A live transfer requires a saved local session file; a missing, invalid or mismatched confirmation from a required participant stops the transfer.
When the required participant is unavailable, its work cannot follow; the idle path does not bypass a running child, monitor or loop.

**What stops it.** Rotation refuses a chatter, a train, a tower, a main opened for a teammate's device, a teammate's turn, a closing session or an unresolved handoff.
A main that already handed over cannot rotate, and a cross-tab successor must first tell its predecessor it took over.
A dialog, a blocked pane, a queued message, parked work or parking in progress, a `boss_watch` watch or an open train step (`metadata.sb`) blocks rotation; so does an unreadable watch list or a Herdr pane list that cannot confirm this pane.

**How pi switches.** sb schedules its own one-use `/sb-rotate <token>` command through pi, not through the editor; typing `/sb-rotate` alone does not schedule a rotation.
The command waits for the turn to finish and checks again; on the live path it reserves the transfer and rechecks before the source steps down and calls `ctx.newSession` with the old session file as parent.
Only that call's setup can bind the live attempt to the exact new session ID and file; the successor must start as `new` there, in the same workspace, tab and pane, and hold the main role before accepting custody.
A claim cannot displace a live main, including one that took the role in the gap, and neither a saved entry nor promotion proves that the transfer completed.
The pickup message tells the successor to verify the role, receipts, todos and live work before directing anything; it treats the handoff as background, not authority.
Unimported forks and owed replies follow the rotation; after live acceptance, sb records the old-to-new link and moves device holds, and `boss_wait_ask` can find the predecessor's open wait cards.

**Results and input while waiting.** The host holds verified child results that arrive during the transfer and releases them to the confirmed owner; a normal session switch does not give those results to another session.
While a live attempt is unresolved, sb blocks tools and holds user input in memory.
If activation wakes the model, that turn sees the held input and the pickup instructions before its first request; the successor addresses user input before queued work.
sb does not start a separate pickup turn if input or a wake is already starting one.

**Retry and recovery.** Before teardown, a refused switch can withdraw the reservation and return custody to the source; if the source stepped down, it can try to reclaim the tab but cannot evict a main that took it in the gap.
If sb offers `/sb-rotate retry`, it verifies withdrawal or acceptance of that same attempt in the same pi runtime, not a second rotation.
A receiving retry requested during a streaming turn waits until that turn settles; an aborted turn leaves input held and requires another retry.
Do not exit pi during transfer: a worker pane can survive even though the controller's process loses its pending results and input.
After an interrupted live transfer loses its runtime through reload, exit or restart, the saved recovery record is evidence for the operator, not a claim the new runtime can retry or finish.
Keep both session files and the recovery notice, check `MonitorList`, `LoopList` and the live workers, and ask the tower for operator recovery before directing work or resubmitting unsent input.
Do not replay commands, stop transferred work or start duplicate workers.

</details>

### Closing a main that handed over, and a dead agent pane

The tower closes two more kinds of pane with `boss_close_main`: a main that handed over with `boss_handover`, once its successor is live, whoever opened it; and an agent pane whose pi is gone. Neither needs the boss.

<details>
<summary>Details</summary>

**A main that handed over.** `boss_close_main {main}` reads the main's role record (the record of the session file Herdr names for the pane, else the newest main record of that pane): a `handedOver` mark lets the tower close a main the boss opened, and a standing main, since the mark proves it stepped down. The successor must be live: the broker lists its session id and pi runs in the pane the broker places it in; otherwise the tool refuses and asks nothing. The old main still decides: it accepts a close from its workspace's tower because its own `successor` entry says it handed over, and it still refuses for a turn, a queued message, a dialog, a monitor, or a subagent. It registers the control channel when the handover succeeds and again after a `/reload`. Usually it has closed itself before the tower asks (above). A live main the boss opened that did not hand over, and a standing main that did not, are refused as before.

**The notice.** When the successor takes the handoff, the old main sends its workspace's live tower a `call_tower` (`why: milestone`, no reply) naming both sessions and the successor's tab, its header naming the successor (`handed-to=`), so the tower's gate queues it as an event and never only records it; it opens no tower to do so. A milestone holds a tower run's wake for 30 s, so the old main has time to step down; a close refused while it still works is tried again after its next message.

**A dead agent pane.** `boss_close_main` with no argument lists the dead agent panes of the tower's workspace, and `boss_close_main {pane}` closes one, the pane alone and never its tab: Herdr closes the tab when it was its only pane, and a pane split there since the look stays. One table (`src/deadpane.ts`) decides, and the tower refuses a pane in any of these rows:

| Row | Evidence |
|---|---|
| elsewhere | the pane is in another workspace |
| tower | the tower's own pane or tab, the pane of the workspace's tower session, or a pane marked `sb_role` tower or head (a standing pane waits at its shell between runs) |
| unmarked | no `sb_*` or `piha_*` token, and no pi session Herdr names |
| opening | `sb_open_main` or `sb_revive` waits in it: an open, a revive, or a handover is starting its pi |
| reviving | a revive holds the lock of a session whose role record names the pane |
| listed | the broker lists a session at it |
| agent | Herdr reports an agent in it: a pi that has not joined the broker, or lost it |
| busy | `herdr pane process-info` lists anything but the shell in the foreground, or cannot say |

A pane that passes every row is dead: its pi is gone and it sits at a bare shell. This covers mains, chatters, trains, and the panes pi-herdr-agents subagents left behind. It works on macOS and Linux only: on Windows process-info names the shell alone even while a program runs under it, so the list and the close are refused there. A tower run has the same tool through the server; an ally run, and a teammate's turn in a pi tower, are refused `pane` and the list, since a dead pane is no main opened for its device, and close only a main opened for that device.

</details>

### Merge train

A project may give each app a merge train: one integrator main merges the coordinators' work instead of each coordinator merging for itself. It is opt-in. The procedure is prompt-only and not in Straw Boss, but since 0.65.0 the extension and the server do read and write some files for it (the trainboards and car files, the car notices, the `landed` git check, the sweep, `apps.json`'s `integration.accept` and `stages`; see [Trains as their own workers](#trains-as-their-own-workers)). Since 0.60.0 the procedure is not in Straw Boss: it is the `integrating` (merge) and `deploying` (deploy) skills of whichever package implements the [merge-train contract](#requires-skills-that-declare-the-merge-train-contract) (pi-anchorloop is one), and Straw Boss binds the places those skills leave open.

How a car travels, from slip to landing:

```mermaid
sequenceDiagram
    participant C as Coordinator
    participant T as Tower
    participant I as Integrator
    participant R as Train
    participant S as sb server
    C->>T: car slip (call_tower, why shared)
    T->>I: forwards it (opens one if there is none)
    I->>S: train_car received or returned
    S-->>C: car notice
    I->>T: asks for a train (sb appends each car's slip)
    T->>R: boss_open_main, role train
    R->>R: assemble, review, full checks, merge, CI, deploy
    R->>S: train_car landed or dropped
    S-->>C: car notice
```

A car has four states, set with `train_car` by the integrator and the train (the tool is in a train, and in a session whose project's apps.json names an app with `integration`, with integration on; whether integration is on is decided at the session start, and the session stats apps.json at each run's start and adds the tool at the first run after an app's `integration` turned on, with no reload; turning it off keeps the tool, and its calls are refused):

```mermaid
stateDiagram-v2
    [*] --> received: the integrator accepts the slip
    [*] --> returned: the integrator refuses it
    received --> landed: the train merged it (or the integrator, once the train is gone)
    received --> dropped: the train dropped it (or the integrator, once the train is gone)
    received --> returned: the integrator, once the train is gone
    landed --> [*]
    returned --> [*]: the coordinator gets a notice
    dropped --> [*]: the coordinator gets a notice
    returned --> received: the same head is sent again
    dropped --> received: the same head is sent again
```

A car's life ends `returned`, `dropped` or `landed`. A returned or dropped car whose coordinator sends the same head again, its slip put right, starts a new life once the tower has forwarded that slip: the integrator receives or returns it as it would a new car, and the notices go out again. A landed car starts none, because a car lands once: `received` is refused for a head that is already on the base's branch of the project's remote (of the app's own remote, when the app is a git submodule of the project), and the integrator returns the car with that word, so its coordinator is told.

[`prompts/apps-config.md`](../prompts/apps-config.md) holds the `apps.json` fields, [`prompts/integrator.md`](../prompts/integrator.md) the integrator's role, and the design records are [`docs/specs/2026-10-30-merge-train.md`](specs/2026-10-30-merge-train.md), [`docs/specs/2026-11-05-train-stages.md`](specs/2026-11-05-train-stages.md), and [`docs/specs/2026-11-06-seam-bindings.md`](specs/2026-11-06-seam-bindings.md) (which maps every line of the old integrator prompt to its skill location).

#### Requires skills that declare the merge-train contract

Straw Boss requires no skills package by name. The train's prompts assume version 1 of the merge-train contract of the `integrating` and `deploying` skills (the [merge train guide](https://wayne930242.github.io/pi-straw-boss/docs/guide/merge-train/#the-merge-train-contract) lists what it holds), and a skill declares the versions it implements in its frontmatter, as `merge-train-contract: "1"` under `metadata:`. The extension checks it (`src/train/contract.ts`): it asks pi which skills this session loaded (`pi.getCommands()`, so the file is the `SKILL.md` the model reads, whichever package ships it) and reads each one's declaration. A train's and the integrator's `todo` and `MonitorCreate` calls that change something are refused with the reason while pi loaded no `integrating` or no `deploying`, a file cannot be read, a skill declares none, or its versions do not include 1; a passing answer is read at most once a minute, a refusal again on every call. A main or integrator that cannot load `integrating` or `deploying` calls the tower with `why=blocked` naming the merge-train contract, and departs nothing. With the train off none of this is loaded.

#### Seam bindings

`integrating` names seven seams (Handoff route, Batch owner, Approval, Record, Escalation route, Settings, Step runner) and reads one `## Seam bindings` block from the session's instructions. Straw Boss's block is the last text of `main.md`, inside the integration markers: `main.md` is the system prompt of every main, a coordinator and the integrator alike, so each session holds exactly one block, in front of it before its first step, with no file to read. The train prompt binds the Step runner for the train's own session. The tower runs no skill and holds none; its prompts carry only the forwarding.

<details>
<summary>Details</summary>

The block binds: the **Handoff route** to `call_tower` `why: shared`, which the tower forwards (`tower_reply` with `forward`, its header naming the sender as `fwd-from`) to the project's one integrator, and the sb server sends every car notice to the slip's `coordinator` (which must be that sender) by session id; the **Batch owner** to the project's one integrator main (opened by the tower with `boss_open_main`, named `integ <project>`, closed by the tower after its idle `milestone`), which schedules trains and opens each with `boss_open_main` `role: "train"` (a departed train runs in a `train` session of its own), with train worktrees at `~/.herdr/worktrees/<repo>/train-<code>`; **Approval** to the boss, whose covering words the coordinator quotes in the slip's `auth` from its brief or the boss's messages, asking with its question tool only when they are missing (an overnight train must not stall on a question), each deploy target `auto` or `strict` by `integration.targets`; the **Record** to `trains/<project>/<app>.json` (the integrator's index) and `trains/<project>/<app>/<code>.json` (one per train, its train's) in the state folder; the **Escalation route** to `call_tower` (`blocked`; idle as `milestone`; an announced deploy as `shared` naming the target); **Settings** to `apps.json`'s `integration`. With the train off the block drops out and anchorloop's defaults apply: the session asks the boss before a merge or a deploy.

</details>

#### Principle

`integrating`'s Principle: before handoff a coordinator's anchor is its review (P0 and P1 clear), behaviour tests for its own change, and the project skill's `Light checks`; format, lint, build, full type-check, full suites, publish, and similar gates run once, by the integrator, on the integrated head.

#### Fields

`apps.json` has a top-level `integration` (`skill`, `minCars` 4, `budget`, `maxHeavy` 1, `maxCars` 4 (32 with a budget), `maxWaitMin` 60, `maxTrains` 3) and a per-app `integration` (`base`, optional `skill`, `stages`, `accept`, and `targets`). An app without the field keeps today's flow. Every reader (a session, the sb server, `train check`) reads the file of the repository's main checkout, from a linked worktree too: it follows the worktree's `.git` file and its git dir's `commondir` to the main checkout by file reads, so every worktree reads one file and a branch's own copy of `apps.json` is not read (a worktree of a bare repository, which has no main checkout, reads its own; a linked worktree of a submodule, wherever it is, reads its project's main checkout's, since its common dir is in the project's `.git/modules`). Each reads it when it uses it, so an edit counts at once. `train check` and the train open refuse a file in the same words (`validateApps`: `stages`, `accept`, the sizes, `maxTrains`, `project`, `skill`, and each auto target's `version`). A train keeps the settings it departed with: at its open the opener writes its app's `integration`, the top-level defaults and the file's revision to `<state>/trainboard/<project>/departures/<code>.json`, and the train's guard (its manifest check, and the integrator's `train` todo of that code) and the server's check of a car received for it (the base) read that file; a train opened before this reads apps.json as it is, and the integrator's yard, which decides the next departure, always does. A snapshot that cannot be read refuses; the sweep removes it with its train's folder, or after 30 days when the train never wrote a board.

#### Skill contract

The project skill is found by the headings in `integrating`'s Project skill contract (`## Light checks`, `## Train assembly`, `## Full gates`, `## Merge`, `## Post-merge`, `## Deploy` and `## Deploy verify` for a `deploy` stage, `## Acceptance` for a project whose apps set `integration.accept`, optional `## Urgent lane` and `## Load`). The integrator does not depart, and calls the tower with `why=blocked`, if a required one is missing.

#### Hand-off and routing

A coordinator sends a car slip with `call_tower` `why=shared`. The tower does not answer go: it sends the slip to the project's one integrator and closes that main when it reports idle. The integrator tells the coordinator nothing itself: it sets the car's state with `train_car` and the sb server sends the notice, so the tower relays nothing back. Since 0.74.0 the tower opens the integrator itself, in code (`src/integrator.ts`, `src/opener.ts`, `src/server/runtools.ts`): a tower run calls `boss_open_main` with `role: "integrator"`, the slip as the request, and its sender. Since 0.135.0 the sb server's intake does it by code ([spec](specs/2026-12-02-tower-direct.md), `src/server/towerdirect.ts`): it checks the slip (its required fields, `checkSlip` with the app's `accept`, the `risk:` declaration, and `coordinator` against the sender) and sends a bad one straight back to its sender, then forwards it through the same door, stamped with its sender and a digest of the message id, notes the forward in the car book, and tells the sender. A run wakes, with sb's note on the same event, only when the door names integrators the project keeps, refuses, or fails, or the forward is not taken. `towerRuns.direct` in `config.json` turns the direct paths off: `false` all of them, an object one kind by its own key (`slip`, which also covers car notices, `wait`, `route`, `train`; a missing key is on), and each outcome is a `tower-direct` line in the server log.

<details>
<summary>Details</summary>

The project is not the run's word: the opener reads it from the workspace's checkout (`integration.project` at the top of its `apps.json`, else the folder name of its repository, which every worktree of it shares) and refuses another word, so a made-up name opens nothing. `boss_open_main` does not take an event id; the server finds the slip itself: the newest `call_tower` (`why=shared`) the run took from that sender whose text carries the request's `head:`.

It then finds the project's integrator on the whole computer (a main of kind integrator that a tower marked for the project, or that is named `integ <project>`; a main opened for a teammate's device is never one, whatever it calls itself, by its pane token and by the route table) or opens one in its workspace, named `integ <project>` so the new pi is of kind integrator before it is handed anything, and forwards the slip as its sender wrote it, stamped `fwd` and `fwd-from`: nothing the run typed is forwarded, so a run cannot change a slip's `auth`.

The integrator is the tower's own main: it counts toward no sender's one, a tower opens at most 2 integrators in its workspace (the boss's busiest workspace ran two), and a project never has two: an app whose trains a ledger already keeps under another project (`trains/<project>/<app>.json`) is refused with that project's name; an integrator that works in another repository (by its pane's folder; a worktree counts with its repository) takes no slip of this one; the opens of one project wait for each other across every tower's opener, so two workspaces that take a slip at the same moment open one; a marked pane whose pi has not joined, a marked main that is of another kind now, and two mains that both answer as the project's integrator each refuse the open and say which.

That rule is for the integrators the door opens. A project that already runs integrators under names of their own (before 0.74.0 the boss opened one per app, such as `integ web` and `integ api` in one checkout) keeps them: when a live main of kind integrator that no tower marked and that was not opened for a teammate's device is in the tower's workspace or works in the checkout (an app's own repository below it counts), and it is not the one main named `integ <project>`, the door opens nothing, counts none of them toward its limits, and picks none.

They are looked for before the ledger rule, so a ledger kept under one of their own names (`trains/web/<app>.json`) refuses nothing. Its refusal names them and, for a local run, the slip's event id, so the run forwards as it did in 0.73: `tower_reply` with `to` (the integrator that runs that app's trains), the slip as the message, and `forward` (the `[event id: …]` value on the event's first line), which the code stamps `fwd` and `fwd-from` from the event the run took.

What goes out under the stamp is the event's own text, not the message the run typed; the target has to be one of the integrators the door named for that slip; and the slip of a main opened for a teammate's device, or such a main as the target, is refused by the same two witnesses (its pane token, any workspace's route table). An ally run is given no id, since it forwards no slip; below `dispatch` it asks the opener for its refusals before the gate, so the boss is asked nothing for a call the opener refuses.

A kept integrator leaves no durable sign, so it has to sit in the tower's workspace or work in the checkout to be seen. When the project's ledger exists (`trains/<project>/<app>.json`) and no integrator of it is seen, the door looks once more after 2 s; if none is seen then, it opens one only when no unmarked main of kind integrator is alive anywhere on the computer (a dead integrator must be replaceable), and otherwise refuses and names that main. An integrator's open is kept in no ledger, so the next slip after an idle one closed opens it again; the open needs an app with `integration` in the workspace's `apps.json`, and is refused with the merge train off.

A main an ally run opened sends its car slip the same way, and its `call_tower` reaches the ally runs of its device, never a local run ([Ally runs](#ally-runs)): there the same call is an ally run's one door to an integrator. When such a slip does reach a local run (the main named another workspace's tower, its route was gone, or a local run's newer expectation outranked it), the door refuses it: the main's pane token (`link:<device id>`) or a route table of any workspace says whose it is. A server heavy-gate semaphore is not built.

</details>

#### Integrator

Its prompt keeps only what is Straw Boss's: the role (a main, not the tower, and the one main that may claim a `pre-dev` branch; like every main it never merges into an integration base itself), the name `integ <project>` (16 characters at most, never renamed), the ledger at `trains/<project>/<app>.json` in the state folder (`$PI_CODING_AGENT_DIR/straw-boss`, `~/.pi/agent/straw-boss` by default; the role prompt names the resolved path), one `train` todo per forming train (the guard checks it; the yard is drawn from it), and the tower calls (`shared` with a `train:` block to depart; `blocked`; the idle `milestone`).

<details>
<summary>Details</summary>

Slips, departure, assembly, review, red handling, the urgent and fix-forward lanes, deploy, and rollback are the skills'; since 0.65.0 the integrator only receives cars and schedules trains (below), and the train does the rest.

</details>

#### Stages

In `needs: api@1.2.3`, `api` is the app's `name` in `apps.json`, not its directory or deploy target. For a command source, set `version` to `{"argv":["scripts/deploy-info","test-env","--json"],"env":{"OUTPUT_FORMAT":"json"},"path":"meta.version","timeoutSec":30}`. The integrator runs the command in the project's `apps.json` checkout with the integrator's rights, without a shell. `env` overrides inherited variables. Use exactly one of `argv` or `url`; either source can set `timeoutSec` (1–60 whole seconds, default 10). Each check reads a source once, without retrying, and holds the car if the source cannot be read.

An app's `integration.stages` lists what the integrator carries each train through: `merge` (default, always first), then optionally `deploy`. There is no `uat` stage since 0.65.0: acceptance moved to the coordinator ([Acceptance before handoff](#trains-as-their-own-workers)). A `strict` target (the default for an unlisted one) takes a train only where every car's `auth` names it; an `auto` target takes every train. Straw Boss names no environment: which targets exist and what a live one needs beyond the slip's `auth` is the project skill's (`## Deploy`, `## Deploy verify`, `## Acceptance`). A target may also be an object, `{"mode": "auto", "version": {"url": "https://…/meta", "path": "meta.version"}}`: `mode` is the word, and `version` says where the target reports the version it runs (a JSON answer and the dotted path of its value), which a car's `needs:` is checked against ([Acceptance before handoff](#trains-as-their-own-workers)). Design record: [`docs/specs/2026-11-05-train-stages.md`](specs/2026-11-05-train-stages.md).

#### Releaser

With integration on, `/boss releaser` makes the local session the project's release main; it first promotes a chatter only if the tab has no main.
A local main can also use `boss_duty` with `duty: releaser`; the same checks apply, including the refusal to switch an integrator with unfinished train todos.
Straw Boss reads the checkout's project from `apps.json` (`integration.project`, otherwise the repository folder name), and refuses if the project cannot be determined.
A per-project process lock under `releasers/` in the sb state folder keeps two processes from holding release duty at once, including across tabs and worktrees.
Changing duty, losing main status, or shutting down releases the lock; after a crash a new owner can reclaim it once the old process is gone.
A restored main must claim the lock again; if it cannot, it stays a coordinator.
A `boss_handover` successor starts as coordinator and must claim release duty after its predecessor gives it up.

`call_peer` with `to: releaser` looks up the lock's owner and checks that it is still a live releaser.
For a releaser's `to: integrator` call, sb checks that the sender holds the same project's lock and that the integrator belongs to that project.
The integrator prompt directs it to report each landing and to answer eligibility requests with app, version, the project's integration verification target and verified deployment ID, cars, heads, tickets and holds; if no releaser runs, the integrator keeps the report in its ledger.
Both agents check the app's integration settings and project workflow (`moldplan-center` requires `ws01`); an unknown or unverified target holds the release.
These are agent messages, separate from the sb server's car notices to coordinators.
The releaser's prompt requires a current integrator answer and a matching live version and deployment ID before it proceeds; a landing notice prompts a fresh check.
The prompt also requires an explicit project grant for each customer staging target and the boss's explicit approval of the current plan page for each production target.

Straw Boss refuses train todos, train departure requests and `train_car` calls from the releaser; its prompt also leaves merging cars and feature work to the base branch to integration, while the release cut and its back-merge follow the project's release workflow and its approvals.
The integrator's prompt leaves customer releases to the releaser, and sb guards direct production deploy calls it recognizes in `bash`, `MonitorCreate` and `robot_hand`.
This guard catches recognized commands; it is not a shell sandbox or a deployment authorization check.

#### Switch

A computer that wants none of this turns the merge train off with `STRAW_BOSS_INTEGRATION=off` in the environment of its sessions, or with `"integration": "off"` in `config.json` of the state folder (`$PI_CODING_AGENT_DIR/straw-boss`, else `~/.pi/agent/straw-boss`). Order: a non-empty environment value wins; else `integration` in `config.json` (a UTF-8 BOM is ignored); else off when `STRAW_BOSS_DESK=1` and on otherwise. On is `on`, `true`, `1`, `yes`; off is `off`, `false`, `0`, `no` (case and surrounding spaces ignored).

<details>
<summary>Details</summary>

The switch fails closed: any other value, and a `config.json` that exists but cannot be read or parsed (a trailing comma, a folder), turn the train off and tell once per process (a session notice, or a line on stderr for a tower run) naming the file and the value. Off, no main or tower is given the integrator role: the main, tower, and tower-run prompts drop their integration text and say instead that integration is off on this computer, a main asks the boss before it merges to a shared branch or deploys, a tower answers a `shared` request that carries a `car:` block with "integration is off on this computer" and opens no main for it, a car slip that reaches a main by intercom anyway gets a note in that main's session to answer its sender so (`src/carslip.ts`; sb does not answer for it, since an outbox message cannot answer an ask), and `integration`, `stages`, `targets`, and `deploy` in any `apps.json` are ignored (`apps.json` still gives the owning app and its paths).

`{{dir}}`, the folder the prompts point to for `apps-config.md` and `planning.md`, becomes a copy in the state folder (`prompts-off/`) made at the first use in a session from the same files with the integration blocks dropped, and holds neither `integrator.md` nor `releaser.md`, so neither prompt loads. Each load rewrites a copy file whose text differs from its source, removes files with no source and leftover temp files, and the copy is removed when the switch is on again. When the copy cannot be written, a notice says so, the turn still has its Straw Boss section, and `{{dir}}` reads "none yet".

The `## Seam bindings` block of `main.md` is inside the same markers, so with the train off the skills' own defaults apply (a coordinator asks the boss before a merge or a deploy). The prompt files mark the text in one place: `<!-- integration -->…<!-- /integration -->` is dropped when off, `<!-- no-integration -->…<!-- /no-integration -->` is kept only when off (`src/trainswitch.ts`). The markers must be spelled exactly so, in lower case, and must neither nest nor cross; anything else fails the session start, on or off. The default is on and the role prompts a session gets are today's, minus the markers; a main on also reads `apps-config.md` with its markers in it, and a few lines added in this release.

The switch is per computer: work a desk sends over Straw Link to a device where the train is on runs that device's train. It reaches sb's own prompts only: a project's skills (a coordinator skill that says "play the integrator yourself", say) are outside it. Panes (mains and tower runs alike) get their environment from Herdr (`herdr agent start`), so set the variable in the environment that starts `herdr server` (as `STRAW_BOSS_DESK=1` is), or use `config.json`, which every session reads. The desk sets nothing: `STRAW_BOSS_DESK=1` already turns the train off, and `"integration": "off"` in its `config.json` is only a belt.

</details>

#### Trains as their own workers

Design record: [`docs/specs/2026-11-07-train-workers.md`](specs/2026-11-07-train-workers.md). Since 0.65.0 a train is a worker of its own, a session with the role `train`, and the integrator only schedules.

##### Roles

The coordinator (a main) runs its acceptance, then sends the car slip. The integrator (`integ <project>`, one per project, as before) receives cars, checks each, sets it `received` or `returned`, forms trains, and asks the tower to open one. The tower opens a train with `boss_open_main` and `role: "train"` and the manifest, in a tab of its own named `train 1106m` (`MMDDx`, unique per project, never reused); since 0.135.0 the sb server's intake opens it by code when the manifest comes from the project's integrator by its session id, and answers the integrator with the train's session id or the refusal ([spec](specs/2026-12-02-tower-direct.md), `src/server/towertrain.ts`). The train assembles the cars on the latest base in `~/.herdr/worktrees/<repo>/train-<code>`, has a fresh reviewer read the assembly, runs the full checks, merges, watches the pipelines, deploys and verifies where its stages say so, rolls back or reports on a failure, and ends.

<details>
<summary>Details</summary>

It runs on its own once it departs; the integrator does not supervise it. It never waits on a person, and the tower closes it after its `milestone`; since 0.135.0 sb records that milestone and closes the train itself once the train's pane is idle, when the train's board says it ended (a completed `land`, or `train end`). A run wakes, with sb's note, when the board does not say so, a manifest's sender is not the project's integrator, or the open or the close fails.

The train starts pi in the app's `dir` from the project's `apps.json`, relative to the project checkout, so pi loads the app's instructions before assembly creates the train worktree.
The project still supplies the settings, quota, departure record and car checks.
Without a configured directory the train keeps its old working directory; conflicting app names, missing folders and paths outside the checkout stop the open before sb creates a tab.

With direct train handling on, a train that fails to start before creating any step, running a monitor or changing a car calls `call_tower` twice (`why: blocked`, `reply: false` both times).
The first message explains why startup failed; the second contains only `abort-before-assembly`.
The train ends its turn and leaves its pane open.
Only the original local integrator can request a replacement, and only after fixing the cause and waiting for the train to go idle.
The integrator calls `call_tower` once (`why: shared`) with `retry-before-assembly: <full old session id>` on the first line and the unchanged manifest starting on the next line.
The old session must still be present and idle, confirm the declaration and quit; sb waits for both the session and its pane to disappear before opening another tab on the same departure.
A missing session, an existing trainboard folder or a car added after departure rules out this retry.
Resending the manifest alone does not open a replacement.
If sb cannot confirm the handoff, use the session id in the reply to check the replacement’s status or records; do not resend.

The manifest carries every car's slip, and the integrator never restates one: when the integrator's `call_tower` (`why=shared`) carries a manifest (its `project:` and `code:`), sb appends to the message the slip of each car of the integrator's `train` todo of that code, verbatim from the tower's forward on its branch, so the train reads its cars from the slips the coordinators wrote. A slip the message already holds stays when it matches the forward word for word; the call is refused, and nothing is sent, when no `train` todo names the code, a car of it has no forward on the branch or has ended in the sb server's book (the integrator returned or dropped it before the open: take it off the todo; a book that cannot be read refuses too), or a slip in the message names a head that is no car of the todo or differs from its forward.

</details>

##### Acceptance before handoff

e2e and UAT happen on the coordinator's own branch before the slip, with the boss's nod, as the project skill's `## Acceptance` says (`integration.accept` names the kinds an app requires). The slip carries `accept:` (evidence: what ran, on which head, the result, the boss's words) and `departs:` (when the car may leave: `next`, `alone`, `with <car>`, `after <time>` or `by <time>`, comma separated); `cli.mjs train check --accept <file>|none [--slip <file>] [--app <name>] [--app-accept K,…]` validates both. At receipt the integrator runs this command with the slip: `--accept` must name the slip’s evidence file, or be `none` when the slip says `none`. Before recording `received` or notifying the coordinator, sb checks the forwarded slip and reads its evidence relative to the integrator’s folder. A stale `on.head`, empty `nod`, or malformed evidence file gets the same refusal as `train check --accept`; the coordinator can correct it before departure. What the app requires is `integration.accept` in the project's `apps.json`, which the integrator's guard and the train read themselves, so a flag can add to it and never weaken it: a car whose evidence lacks a required kind, or says `none` for an app that requires some, is refused before a train departs (`train check` reads the file in the main checkout of its repository, never a linked worktree's own copy, and a linked worktree of a submodule reads its project's; else the nearest one above its folder, as an app that is a repository of its own (a submodule) has none at its root; with none, an app it names is refused as not checked, never passed; without `--app-accept` the app's `integration.accept` is what is required). With `--slip`, the slip's `head:` must be a commit git knows where the car's commits are and the tip of its `branch:` on `origin` (`git ls-remote`, 30 s): an unknown commit, another tip, or no such branch is refused with both commits named, and an origin that cannot be asked is a warning on stderr. The slip's `car:` names the car's app as `apps.json` names it, never a ticket; `app:` is the same field, a slip that gives both with different values is refused, and so is a key that is no slip field, at the tower's door as well as in `train check`. `train_car`'s `car` is the car's first ticket, the first of the slip's `tickets:`. A car that needs another app's version deployed first carries `needs: <app>@<semver>`, one line per app (the key repeats; a `needs-<app>:` key is refused with that form). `train check --slip` reads the needed app's auto targets that name a `version` source and exits 3 with `held` when one runs a lower version or cannot be read now (the network is down, the answer is no JSON), and the integrator's manifest call is refused with the same hold: the car stays received and departs once a later check passes, since nothing in the car itself is wrong. An app with no such target fails closed: the slip is refused, naming what to add.

Before running a gate, use `train clash --app NAME (--head SHA | --slip FILE)` to compare a car with queued cars in the same repository. Receipt also records clashes and tells the coordinator. Missing commits give `unknown`; overlapping paths alone do not prove a conflict. Neither receipt nor train open is blocked, and a clean textual merge cannot rule out a logical conflict.

`train check --slip` and the integrator's intake require `car`, `tickets`, `branch`, `head` (40 hex), `tested-on`, `review`, `risk`, `migrations`, `lane`, `deploy`, `accept`, `auth`, and `coordinator`. Each missing field gets its own refusal. `needs`, `departs`, and `changelog` are optional. To record changelog entries, add one `changelog:` line per ticket, for example `changelog: entry-1`, `changelog: linked entry-1`, or `changelog: none: docs only`. Restarting the server does not impose the new requirements on cars already received.

Write `risk:` on its own line after `review:`: `light|medium|heavy @ <sha40> | scope: <change and users> | signals: <s1>; <s2>`. The scope is at most 160 characters; give one to six signals of at most 80 characters each. The worker declares at the final head, using the project rating command when named. The coordinator copies the declaration to the handoff and slip. After any review commit, declare again at the new head.

With `integration.budget`, light, medium and heavy cars cost 1, 2 and 4 points. Take up to `minCars` (default 4) regardless of points. Beyond that floor, stay within the budget and `maxHeavy` (default 1). `maxCars` is the ceiling: 32 by default with a budget, 4 without one. Set `budget: null` on an app to opt out of an inherited budget. Apps may override the project settings; `maxWaitMin: 0` departs when the lane is free. On a retake, use the usual one-tier increase unless the receipt gives a `retained` head and tier: copy those instead of `bumped`. For a test-only retake the receipt uses the heavier of the previous effective tier and the new declaration. Without a record of the previous weight, the ordinary increase applies. sb compares the last returned or dropped head with the new head. Both sides of any rename must qualify, and every changed path must be a regular test source: `*.test.*` or `*.spec.*` in JavaScript or TypeScript (including JSX/TSX and module variants), `*_test.go`, `test_*.py`, `*_test.py`, or `*Tests.cs`. An empty or unreadable diff does not qualify.

<details>
<summary>Details</summary>

An app whose `stages` still list `uat` is a config error: the tower does not open a train for it, the integrator's `train` todo is refused, and `train check` says so, each naming the field and the migration below. A car that asks the train for acceptance is refused with one word ("the train runs no acceptance…") and returned; for free text the word quotes the acceptance word and the stage phrase it matched (`matched "e2e" with "before release"`, 0.132.0), so the rewrite drops one of them.

</details>

##### Steps

Every todo of a train is a step with a `metadata.sb` spec: a kind (assemble, review, full-check, merge, ci, deploy, deploy-verify, rollback, land, hold: a classification only, the flow is the skill's; a `hold` alone in progress also frees a train's place, below), the checks that pass it, `holds` (a lane or target), and the load it needs. A guard in the extension refuses a spec that does not parse (beside rpiv-todo it checks the `todo` call at `tool_call`; beside [pi-todo-ledger](https://github.com/wayne930242/pi-todo-ledger) it is that package's change guard `sb-train`, registered through its public contract, and the ledger shows a refusal as `Error: guard sb-train refused: <reason>`; the rules are the same on both paths and run once per call), and rewrites `MonitorCreate` calls to go through `cli.mjs train gate --spec <file>`, which waits for load and for the named machine-wide lock under `<state>/locks/`, runs the command, and prints one JSON `progress` line (always with a `message`, with `load` while it waits). A train requests an `onDone` wake for each run. If the run has ended and the same step is still in progress a minute later, sb's next idle check reminds the train once to verify the result; it never marks the step passed. Beside pi-todo-ledger, sb gives each step it sees created the check `{ runner: "sb", result: "metadata.sb.result" }` and refuses another one (`src/train/runnercheck.ts`), so the ledger derives the step's phase from the outcome the train records; a step the ledger's `todo:changed` reports `shown` while it is still open gets one reminder at the same idle check. A dropped car starts a new round: the train's todos are rewritten and the superseded steps end as `void`.

##### Holds, lanes, targets

A train holds a lane (an app's integration branch) or a target from its first step that declares it until every declaring step of any round has completed (so a re-assembly leaves no gap); a later train's step that declares the same hold waits, and the board says what for. The project has at most `integration.maxTrains` live trains (default 3); a train takes no place of its sender's opened main. A held train takes no place either: one whose `hold` step is in progress while no other step is (a train that waits for a release cut, say), whether its pane or its board names it; it keeps its lanes and targets, and a step it starts beside the hold counts it again.

##### Stacked trains

An app with `integration.overlap: 1` in `apps.json` stacks its trains one deep (docs/specs/2026-12-11-stacked-trains.md). Once train N is ready to merge (an assemble of its round passed, and every `full-check` and `review` name's newest completed step passed on that head), the next train may assemble on N's head instead of the base: its first assemble carries `spec.stack` (`on`, `round`, `head`), and the guard refuses it unless N is of the same app and earlier, live, ready, not merged, its `stack.json` current, and no other train of the app is stacked, broken or blocking it as unknown; at the pass it also refuses a car already in N's head. Each train's guard writes `stack.json` beside its board at the same publish (`board.json` keeps its schema): its round, head, `ready`, `merged`, `red`, the heads of the cars it removed, and the stacked round. A file that is missing, unreadable, or not of the board's `updated` and round makes the train unknown: nothing stacks on it, and it holds its app's lane when it departed with `overlap: 1`. It also blocks stacking beside it unless it has no departure snapshot or its app had no `overlap` key in that snapshot. An unreadable snapshot still blocks stacking.

A stacked train holds its app's lane until its re-cut passes. The re-cut is a second assemble of the round with `spec.recut.from` (the stacked head S) and a `run` check on S: the gate wrapper waits (`waiting: base 1211a merging`) until N's `stack.json` shows a passed merge of its head, or N ended landed, then runs the train's fetch of the base and `--no-ff` merge of its tip D. Its pass needs `result.head` (R), `result.onto` (D) and `result.tree`, and the guard checks, with replace refs off and no graft file, that N's head is in D, that the sb server finds D on N's base on the remote (`cars-onbase`, which resolves the base and remote from N's open and answers the base it checked; it must be the base the train departed with), that R holds D and every kept car, that no kept car holds a car N removed, and the tree verdict: `same` when S and R differ only by paths in `integration.recutIgnore` (`path` or `path#key` of a JSON file), else `differs`. Until the re-cut passed no `merge`, `ci`, `deploy`, `deploy-verify` or `land` step of the round starts or passes; a merge starts on R, and each `full-check` and `review` stands on R, or on S when the tree is `same`, else runs again. A round whose base train moved to another head or round, ended without landing, or was red at any reading is broken: the re-cut and the merge are refused, and the train starts a new round. Stacking adds no car notice and no car state. `overlap` and `recutIgnore` become authority keys once `sb config` classifies keys by who may change them; until then a change gives its reason in the commit message.

##### Car notices

The train and the integrator set each car's state with `train_car` (`received`, `returned`, `landed`, `dropped`); the sb server sends the coordinator one intercom notice per (car, state) under `kind=car_notice`, its line followed by the coordinator's next step (received: if only landing remains, complete the car todo with this notice as evidence and take the next ready task. Do not move unfinished work to the pool to wrap. If nothing remains, call `boss_wrap` with the car and head. Only a task that needs the landed change waits; returned: rework the car and send a new slip; landed: complete a car-landed todo, but verify deployment separately if the todo promises it; the tower's `blocked` below carries the same line; 0.92.0, [spec](specs/2026-11-26-just-in-time-prompts.md)), retries at 30 s, 2 min and 5 min (since 0.132.0 a retry after an unknown or queued outcome reuses the message id, so the receiver drops a copy it already has; only a failed send takes a fresh one), records `deliveredAt`, and when the coordinator is gone at two looks in a row (the second 30 s after the first) sends the tower one `blocked` and records `escalatedAt`; since 0.135.0 a coordinator whose work a live session took over (a rotation or a handover, by the role records) has the notice sent there first, recorded as delivered, and the tower hears it only when that session does not take it. When a coordinator closes through `boss_wrap`, sb keeps an empty end record beside the role records. A subsequent `returned` or `dropped` calls the tower `blocked` immediately with the ticket, head and reason, so the tower can route the rework to the main covering the topic or open one. A `landed` instead goes in the tower's logbook as a milestone without waking it. A train's `land` check accepts this record as well as a delivered or escalated notice. If the tower refuses ten calls, the server keeps trying every ten minutes while the notice is eligible for delivery. It keeps only the last ten tower attempts, with a fresh message id for each retry. While a train runs it sets its cars' fates; once it is gone, the integrator sets `returned`, `dropped` or `landed` on a car it received for it. A car the integrator ends itself, at receipt or after its train, has no train step waiting for its notice: the integrator's own session waits for delivery across a restart and calls the tower `blocked` with the notice text if the server loses the car and its notice; since 0.135.0 the intake sends that notice itself to the coordinator, or the live session that took its work over, and the run wakes only when neither is live. The server keeps a copy of the tower's forwards and the cars' states in its own folder. At restart it builds a private resend list from the copy. For a day, a coordinator can read which slips to send again with `train_car state=restart`. The list authorizes no action. The server never takes an ended car back as a live car. It resumes any outstanding terminal notice separately. If a train landed and its final board lists the car's head, the server logs the match without backfilling a landed state or sending a notice. If the train stopped before merge or never carried the car, the receipt still counts. A receipt with a slip does not expire while queued. Once the broker can say who is live, the server takes a remaining car back if its integrator can take it and the saved slip names the same car and passes the door's check against that workspace's apps.json. If no eligible integrator is available after 30 seconds, the server returns the car. The coordinator can close without `boss_wrap` or a successor. The server restores the forward and delivery record without repeating a delivered `received` notice. If the coordinator left without `boss_wrap` and no live successor takes the notice, the tower gets `landed`, `returned` or `dropped` once. For `returned` and `dropped`, the notice gives the ticket, full head and reason and asks the tower to route the rework to the main covering the topic or open one. While a car is queued, the server keeps the role records that link its original integrator to its successors. If the original receiver is online after a handover and is again the project's integrator, it takes the car back immediately. Otherwise, while the receiver stays online, it takes the car back only if the last successor has been offline for 30 consecutive seconds. Each time the successor reconnects, the clock resets. The server logs this wait once per car per server run (`cars-rehydrated`, outcome `held`, with the receiver's session id). Once the receiver leaves, only the last successor can take over, and only as the live integrator of the same project. The server checks the slip against that session's checkout and gives it the forward to open a train or set the car's fate. The receipt still names the original integrator. The server defers the check for a car still on an open train, or when the board cannot be read or matched to the receipt. A missing board counts only if there is a record that the train opened or ended. If this remains unresolved after 30 seconds, the server logs why and leaves the receipt on the integrator's private resend list without waking the tower. A fresh forward and receipt let the train set its car's fate. For cars not held this way, a failed check returns the car with the reason. Removal from the train's board or a missing slip also triggers a return; a receipt without a slip is reported as expired after 24 hours. The usual return notice tells the coordinator, or the tower if nobody is live. The door's answer naming a slip's integrators, and which trains the server opened, stay in memory only, and a restart loses them.

<details>
<summary>Details</summary>

If another train carried the car, give its code in `carrier` when setting `landed` or `dropped`. sb must hold that train's open and find the car's full head on its manifest. Neither the restart resend list nor the unreceived-slip reminder asks for the car again once it has landed or been dropped.

Upgrade sb between trains. Without a saved deployment plan, sb cannot tell whether an older train had any required targets.
On the slip's `deploy:` line, list target names separated by commas or write `none` alone.
The list can end with a note in parentheses, as in `deploy: ws01 (auto, per apps.json)`.
Both `train check` and the departure check read this as one target, `ws01`; only the app's settings determine its mode.
At departure, list exactly the app's `auto` targets and the targets requested by the cars' `deploy:` lines in the manifest header's `targets:` field.
For example, if the app deploys to `ws01` automatically and a slip requests `ws04`, the train must deploy to both. The manifest cannot delegate `ws04` to the coordinator.

Before sending a `landed` notice, sb checks that the reported `commit` contains the received head and is on the carrier's remote base.
For each required target, run `deploy-verify` in the current round with `spec.holds.target` and `spec.on: {target, version}`.
Set `expect` to the shipped `version` and have `verify` print the version it reads from that target on its last line.
A later failed check invalidates an earlier pass. After a train restart, rerun the checks.
Verifying a rollback confirms only that the old version is back. Deploy the release again and verify it before landing, or return the car.
Only when there are no required targets and no release may you give `reason` instead of `version`.

A car can also join a train that is already open (boss 2026-12-05). The integrator's receipt (`received`) that names in `train` a train the server opened for that integrator, of the car's app, which is still forming (it has not run its round-1 assemble), adds the car's head to the server's record of that train and to that open's row in the tower's opener ledger (`kept.joined`): the train's `cars-read` lists the car, the train sets it, the integrator lands it with `carrier`, and a reopen after a restart takes the train back with it, on the manifest it opened on or that manifest with the joined cars. The server sends the train one `car_notice` naming the car's ticket, app and head and that it must be assembled in round 1, and the integrator's `train_car` answer says the car joined and whether the train was told (if not, the integrator tells it). The car gets the checks a car of the manifest gets: the slip's, the check that its head is not on the base already, and the open must have read the base and the remote its `landed` is checked against. A failure, or a train of another app, refuses the receipt with the reason. The train is past forming once it has set any of its cars `dropped` or `landed` (a car its round-1 assemble leaves out is `returned` while that assemble is still pending, which does not count), or its board shows an end, a round past 1, or a started step other than `hold`; such a receipt is refused with `train <code> already assembled; receive this car for the next train`. A board that does not read, or none once the train has registered with the server, cannot tell, and the receipt is refused with `try again`. After an sb server restart and before the integrator's reopen, a receipt of a car outside that open, for a train whose open a tower's opener ledger keeps for this integrator, is refused with `sb server restarted; reopen train <code> first, then receive this car`; the ledger row alone joins nothing. A train never adds a car itself. A receipt for a train opened for another integrator, or naming a `train` the server holds no open of, is taken as before and joins nothing. Each join is logged as `train-car-joined`. No command marks a car that merged unrecorded as landed.

The refusals say so since 0.75.1: within 24 hours of the server's start, the integrator's `train_car` refusal `no forward by a tower carries head ...` names the start time and the way back (the coordinator sends the slip to the tower again and the tower forwards it again), and says either that the start kept a resend list the coordinator reads with `train_car state=restart` (it took back a saved copy; the refusal does not say whether this slip is on it) or that it may have lost the forward unseen (it found no saved copy or refused it), and a tower run whose slip came in before the start is told to ask the door again. Loose forwards expire after 24 hours and only the newest 512 are kept. Once a car is received, its receipt identifies it for that integrator in that project until it ends. Losing the loose forward no longer prevents a return, drop or booking on another train. Rebooking keeps the original handoff and notice; a live train still controls its cars. A new life after a return or drop still needs a new forward.

When checking a registered pi, sb reads the session and pane again if it cannot locate the session or Herdr lists no foreground process in its pane. If the second check is inconclusive, `train_car` asks you to try again in a minute. A different pane, foreground PID, or process start time is a refusal, not a reason to retry.

The saved copy is `carbook/book.json` in the server's folder (the folder mode 700, the file 600, written whole by rename after each change, at most 16 MiB, keeping the newest records that fit), sealed with an HMAC-SHA-256 under a key in `carbook/seal.key` beside it. Both files are opened without blocking and refused unless they are regular files, so a FIFO there cannot hold the start. The server rejects the entire copy if someone edits it without the key, if the copy is truncated or over the size limit, or if its format version is unsupported (`cars-store-refused`). The book then starts empty. A process running as the same user can read the key, edit the copy and reseal it. In that case the server can resume a terminal notice with false text, and the matching notice check can pass on that notice. What the copy keeps: the slips the tower forwarded (app, tickets, branch, head, sender and recipients) for the 24 hours a forward counts, and each open received car with its slip and notice record for as long as it waits. Ended cars stay three days; other history stays at most a week. What it does not keep: the forwards themselves as the server's facts, which trains the server opened, the door's answer naming a slip's integrators, and the sessions' registrations. At the start the server sends nothing and forwards nothing (the received cars it takes back or returns, above, come at its first look after it): it logs one line (`cars-store-restored`), and while the resend list has a line the tower's brief carries one count line, `N held car slips from before the sb server's restart ...; their coordinators can list them with train_car state=restart`, with no car data. The resend list is every car held before the start (received and not ended) and every slip forwarded to an integrator that had set no state of it, at most 1,024 slips (the rest counted in the log). `train_car state=restart` (the `restart` section of `cars-read` with no project) lists the lines that name the session that registered with the server: as the coordinator, which for a slip is the forward's sender (`fwd-from`) and never the slip's own `coordinator:` field, or as the integrator. A later forward replaces an earlier, still-unreceived slip on this list only if both forwards name the same app, ticket set, branch, sender and integrator, and the later slip is still awaiting receipt or was received and has not ended. Equal forward times do not establish an order. Copies saved through 0.130.0 lack the branch, so their slips are not compared. The lines come oldest first, at most 200 a read, each with the app, the tickets, the full head, the coordinator and the integrator, marked as a resend list and not facts. A line leaves the list once a new forward of that head from the tower reaches that integrator, or the integrator sets the car again; it goes sooner when its forward or its car ages out, and a day after the start (as long as a forward counts) the whole list expires: `train_car state=restart` then says it expired and lists nothing, and the brief's count line goes. The coordinator sends each slip to the tower again, the tower forwards it again, and the integrator sets the car from that forward. The list is as private as the registration it is read through (`cars-register`): a process of the same user that registers as a session before that session's pi does can read the lines naming that session. That is accepted under the same-user trust model (boss 2026-12-01), since the list authorizes nothing. A saved car comes back as history: `cars-read` shows it to its integrator, or to the train it was received for, with `unconfirmed: "restart"`, without delivery claims in the history or any `dropped` or `landed` state. Only a receipt that passes the checks above becomes a live car again. For a car that ended with `returned`, `dropped` or `landed`, the server saves a separate delivery marker (`terminalNotice`) with the original state and its notice record. Without that marker, an older record never starts a delivery, even after another restart. With it, the sender resumes an outstanding notice on its next checks, for up to 24 hours from the end, using the same coordinator, successor, wrap and tower rules. It never repeats a delivered, escalated or recorded notice after a restart. The matching notice check and the wait of the integrator that set the terminal state can use that result, even if that integrator took over from the original receiver. The server updates the notice journal only if the car file on disk still describes the same life. The car stays unconfirmed: delivery neither restores a train or receipt nor proves a landing or permits a state change. Train opens are not kept in the copy. Within 24 hours of the start, a train's `train_car` refusal `this server did not open train ...` names the start time and the way back: its integrator asks the tower to open the train again on the same manifest. That reopen takes the live train back, with no new tab, when the tower's opener ledger (on disk, so it outlives the restart; a train's open stays there past 24 hours while its trainboard is kept) holds that code's open for the same integrator, the manifest names the same base and cars as that open did (its wording may differ; the cars that joined the train since may be listed too), and the session that open started still runs in a pane that carries the code's `sb_train`. A different manifest, another integrator, or a session that no longer runs is refused, and the refusal says which (`... a code is used once. It is not taken back: ...`). A ledger row written before 0.136.0 keeps no base or cars, so such a train is taken back only on its first request word for word. Since 0.136.0 the open's ledger row also keeps the remotes the server read before the train existed, and a train taken back, like any repeated open, is noted from that row, so it lands as before; one whose row has no remote cannot land (boss 2026-11-30, 2026-12-03). Saved records that do not parse are dropped and logged (`cars-restore-dropped`).

A train is gone for the server when the pane it opened the train in is gone or no longer carries that train's tokens (`sb_role=train` and its `sb_train`, which a /reload keeps and the train's pi clears when it ends) and the session it opened the train for no longer looks up as a train, or when it holds no record of the open (it was never opened on this server, or the server started again since). A session the broker misses for a while (a /reload, a broker restart) does not make the train gone, and a Herdr pane list that cannot be read refuses the end with `try again`. The integrator ends only an unfinished car it received or took over; `landed` needs the record of the open, since the server checks the commit, as for a train, on the remote branch of the base that open read. A train that `train end` ended (its `end.json`, whatever its outcome, and no board written after it) is the exception since 0.136.0: once no pane carries its code, its integrator sets `landed` without that record, `carrier` naming that train or left out, and the server checks the commit against the base and remote the train's open row in the tower's opener ledger keeps, never against what the checkout names now (boss 2026-12-03). The row must name the car's head and a remote. Its sender must be the original receiver, the current holder, or an integrator on the verified handover path between them. A ticket that names two cars (two apps, or a car sent again with a new head) is set with `app` or `head`: the ticket alone is refused with each car's app and head. A train whose manifest has no slip of a car (an integrator before this rule named slips by path) finds the car among the cars the sb server holds for it, those the integrator received for that train.

The integrator's wait is the memory of its own pi process (`src/carwait.ts`); nothing is read from disk. It asks the server's book every 15 s until the notice of the state it set is delivered or escalated. It hands the notice to the tower when the server no longer holds the car, when the notice stayed undelivered for a day, and when the session ends while it still waits (a reload keeps the wait); a tower that does not take the call is asked again 30 s later, ten times at most. A pi process that is killed hands over nothing.

A new life needs a forward the tower made after the car's end, so the slip the car was returned on gets no second answer (`car <ticket> is already returned`). The server keeps the life before in memory beside the new one: its notice is still sent, and the train that dropped the car still reads the state it set; the car file on disk shows the newest life. At `received` the server runs the git check of `landed` on the car's head, against the remote of the integrator's workspace checkout and the app's `integration.base` in that checkout's `apps.json` (for an app that is a repository of its own, a git submodule of the project, the server checks the app's remote, not the project's, where the app's commits are on no branch): a head on that branch is refused, a project, or such an app, whose remote cannot be read is received unchecked (the tool says so), an app whose remote is read but that names no usable `integration.base` is refused, a remote that cannot be reached or authenticated (`ls-remote` or the fetch fails on credentials, refused keys or host keys, or HTTP 401 or 403; on the connection, which includes DNS, a refused or reset connection, TLS errors, HTTP 5xx, a proxy's 407, and the server's own timeout, 60 s for a git command and 10 minutes for the fetch; or on a repository the remote says is not there, and no other "not found", so a missing `ssh` refuses; the server's git has no credential helper) is received unchecked with that reason, a URL's userinfo blanked, and any other git failure refuses the receipt, as does a fetch that fails after the server's mirror was written to by something else. The check runs before the server takes sets one at a time, so a slow fetch does not hold up a train's `landed`. A car merged by squash or rebase has no head on the base, so the check does not find it.

For `received`, the server reads the app remote at receipt; for `landed`, it records the remote when the train opens. It takes the first safe `origin` from the app in the workspace checkout, then from the app in the main checkout. If neither has one, it asks Git for the URL in the project's `.gitmodules` whose `path` matches the app directory exactly, without reading includes. The project's remote never substitutes for the app's.
A relative URL such as `../api.git` is resolved against the project's safe `origin`, not `branch.<b>.remote`; without a safe result, the receipt is unchecked and the train cannot land that app's car.

</details>

##### Car rows

Between the four notices nothing new is sent (boss 2026-11-28): where each car is shows as a row instead ([spec](specs/2026-11-28-car-rows.md)). The sb server joins its book of cars and the trainboards into one fact per car (`src/train/carfacts.ts`), and answers a session's `cars-rows` with the cars it coordinates or holds as integrator, including those it took over. Each session asks every 15 s, and answers `straw-boss:car-rows:v1` on `pi.events`, which pi-todo-ledger reads to draw a row under the open todo that names the car's ticket, else under Other cars; an integrator's trains go under Trains. A row is the "ladder" in sb's language around the train's own English stage id: `🚂 1127l ▰▰▰▱▱▱▱ merge 12m · waits 1127j`, where the cells are the stages of the app's last landed train, and a stage run again is `merge (try 2)`. A forming train's car shows its departure rule, an ended car its version or the first line of its reason, for 30 minutes after the end.

`/boss cars` prints the same rows with their times. A main's unit card in the GUI shows the same cars, with `See this train ›`, which opens the yard scrolled to that train. A slip the session sent with `call_tower` (`why: "shared"`) shows as `📮 sent` until the server holds its car. After 15 minutes, sb reminds an idle coordinator once if the slip is still missing (ask the integrator, or send the slip again). While the coordinator is busy, sb keeps checking for a receipt instead of queuing a reminder. That memory is the pi process's own, so a `/reload` keeps it and nothing is written.

##### Commands

`cli.mjs train gate|check|status|clear|end|notices`. `status` shows every train, its steps, waits, locks and cars (`--state live,stale,ended,unreadable` keeps the rows in those states, in text and `--json`; a train `train end` ended shows its outcome, commit, reason and evidence; `--watch [--every <seconds>]`, 60 by default, 10 at least and 2147483 (the longest wait a timer takes) at most, looks again at each interval until it is stopped and prints one JSONL line per look, changed or not, `{"progress":{"message":…}}` with the `--json` status added on the first look and on each look whose trains or locks changed, so a `MonitorCreate` on it is renewed by every look, since the monitor renews its inactivity timeout on a `progress` line, and not only by a change; a look that fails is a line that says so, and the watch goes on; it waits for stdout to take a line before the next look, and ends with exit 1 when stdout closes or fails); `clear` releases what a train whose session is gone still holds (after reading the target's version), and what a train that opened and never wrote its board holds (its app's lane and targets) once no step of it runs, no Herdr pane carries its session, and nothing of its open or folder changed for 10 minutes, into `clears.json` in its folder with no board written for it; `end` ends a stale train that no land step will end, because its cars all left or its session died after the merge: `--outcome landed --commit <sha>` or `--outcome none`, with `--reason` and `--evidence`, refused for a live, ended or unreadable train as `clear` is, and for one that still holds a deploy target (read what the target runs and `clear --target` it first; a lane goes with the end); the end goes to `end.json` beside `board.json`, whose schema stays the one older versions read, and the train reads as ended from then on, holds nothing, and the watch no longer reports it (a session that comes back writes its board again, newer than the end, which is then ignored); since 0.136.0 a `landed` end lists, in `cars`, each car the integrator received for the train that has not ended, with its coordinator, from the journal on disk, and sets none: the integrator sets each with `train_car landed`; `notices` lists every car's states from the journal on disk (`--project`, `--pending`, `--json`).

##### Files

The ledger (`trains/<project>/<app>.json` with an `index`, and one file per train) stays the model's. The trainboard (`<state>/trainboard/<project>/<code>/board.json` and `yard.json`) is derived by the extensions; `<state>/trainboard/<project>/cars/` is the server's journal of car states and notices, written by the server and read only for display after a restart; the server's own copy of its book is `carbook/book.json` in its folder, and the journal is never read back into the book. A car's acceptance chip is stated by the code from the evidence it checked (kinds of a complete evidence file, or none required when the app requires none), and says it is unknown when the evidence cannot be checked; no word a model wrote there is shown.

<details>
<summary>Details</summary>

The cars a round removed stay on the board with their heads, so the yard can show whether their coordinators were told.
The sb server checks its state directory at startup and every 24 hours.
If Herdr or pi-intercom cannot be read, the server logs the skip and leaves the state alone.

| State | When the server removes it |
|---|---|
| `roles/` | Older than 14 days, with no pane, live session, recent session file, or live successor that still needs its handoff mark. Open trains keep their records for restore. Pruning waits out the Herdr restore window and requires a second sighting at least one hour after the first, with the pane and session still absent. |
| `trainboard/` and `trains/` | 30 days after the train ended, with the merge train on. Live and open trains stay, including trains that only ran `train clear`. The integrator's index and the train files it still references stay, as do car files shared by a board or yard that stays. |
| `tower/<workspace>/` | 14 days from the first successful check that did not find the workspace. Seeing it again resets the clock. A queue with files or a quarantine archive keeps the folder. |
| `revive/` | A ledger untouched for over 7 days, with no role record or revive lock. |

`cli.mjs prune --dry-run` prints counts, including workspaces whose missing date would be recorded for the first time, without writing or deleting anything in the state directory.
The sweep leaves head history, link state, and process tracking to their own retention rules.

At about 06:30 local time, or on the first check after the computer wakes, the primary server sends the standing head tower one `ledger_sweep` notice for that date.
Set `ledger.janitor` in the state directory's `config.json` to the executable path (for example `~/.local/bin/ledger-janitor`); if unset, the server logs a skip but still prunes its own state.
The head's sweep tool runs the state prune and the configured executable with `--apply --json`, without a shell.
The head forwards a leftover item only if its path matches the repository checkout of exactly one workspace with a live tower; otherwise it goes on the head work board. The sweep never opens a tower or asks the boss.

</details>

##### Idle Git worktrees

`cli.mjs worktrees prune` lists linked checkouts under `~/.herdr/worktrees/<repo>/<name>` with no staged, unstaged or untracked files except ignored build output.
Ignored paths must be in a directory named `node_modules`, `dist`, `build`, `out`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.cache`, `coverage`, `target`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.venv`, `venv`, `bin`, `obj`, `.gradle`, `.parcel-cache`, `playwright-report` or `test-results`, at any depth.
An ignored nested Git repository keeps the entire checkout, even inside a build directory; for ignored content that prevents removal, the report lists up to five paths.
The branch must be merged into `origin/HEAD` (or the local `main` or `master` if absent), or its configured upstream must be gone from local refs; the check never fetches.
The HEAD commit, the worktree’s index and HEAD files, and any ignored entries outside the listed directories must all be at least 48 hours old, and neither a Herdr pane nor a live sb session may have a working directory inside the checkout.
The report gives a reason for each skip, including initialized submodules; add `--json` for machine-readable output.
Only `--apply` attempts `git worktree remove` followed by `git branch -d`; if Git refuses either step, sb reports the failure without forcing it.
Every 15 minutes the primary server checks local time; from 06:30 onward it writes `<state>/worktrees/YYYY-MM-DD.json` if that day’s report is missing, including after the computer wakes. It keeps 14 days of reports; `worktrees.prune` in `config.json` defaults to `report`, with `apply` or `off` available explicitly.

##### Where it shows

A train's pane carries `sb_role=train` and `sb_train=<project>/<code>`, so the net, the sidebar and the work board show a train, not a chatter; the Herdr sidebar orders the tower's subagents, the integrator, then trains by code ([Sidebar net view](#sidebar-net-view)). The page (spec §11.2): one yard per project, opened from a chip on the base header, with the forming trains and their cars, each car's acceptance chip and departure condition, one row per train (code, cars, round, steps as pills by kind, the wait in words, the load it needs, each car's notice, from the server's own record, or from the journal on disk marked as such for a car the server has not seen since it started), and a locomotive card for a train; Zen's strip adds only the train count and the waiting count.

#### Moving a project to 0.65.0

1. Install skills that declare the merge-train contract first (pi-anchorloop 3.15.0 or newer).
2. In `apps.json`, remove `uat` from every app's `integration.stages` (an app that still lists it is a config error: the tower opens no train for it, the integrator's `train` todo is refused, and nothing departs). Add `integration.accept` for an app that requires acceptance, and `integration.maxTrains` if 3 is not right.
3. In the project skill, rename `## UAT` to `## Acceptance`: it now tells a coordinator how to accept on its branch. Give `## Load` a number, list `## Full gates` one by one, and end `## Post-merge` and `## Deploy verify` with a line that is the pipeline's conclusion or the target's version.
4. Coordinators send `departs:` and `accept:` lines; a slip with `uat:` and no `accept:` is returned.
5. A train already in the ledger with no trainboard is history: the integrator no longer carries it, and later departures open train sessions. Ledgers are not rewritten. A car the 0.64.0 tower forwarded that still sits in the integrator's queue cannot be received or returned (the server saw no forward of it): its coordinator sends the slip again, and the integrator says `blocked` naming the car so the tower asks for it.

## Tower dashboard

A tower session with a TUI shows a monitoring widget above its editor. It is read-only: it never takes focus, never prompts, and is shown only while the session holds the tower role (a tower that yields, a headless tower, and main agents never show it). Its first lines say what the pane is, the channel main agents reach each other through with `call_tower`, and give the straw net GUI's link while a GUI server answers (otherwise that `/boss gui` opens it).

```text
╭─ ? 󰐻 Alpha ─────────────────────────────────────────────────────────────╮
│ Control tower: main agents talk here (call_tower).                       │
│ GUI  http://127.0.0.1:52662/<token>/                                     │
│                                                                          │
│ this net                                                                 │
│ ├─ tab api-main                                                          │
│ │  ├─ ○  api-main            main                                       │
│ │  │  └─ ⠸ [sub] psb-sleeper  subagent  bash                             │
│ │  └─ ○  docs-chatter        chatter                                    │
│ └─ tab other                                                             │
│    └─ ?  ops-main            main      waiting on a question            │
│ other towers                                                             │
│ ✓ 󰐻 Beta                      tower                                      │
╰──────────────────────────────────────────────────────────────────────────╯
```

<details>
<summary>Details</summary>

- **This net**, in detail: the sessions that joined in this workspace, by tab (main agent first, then chatters), each with the subagents it launched, and this workspace's sub workspaces. Sessions that did not join are not listed, and neither is anything in other workspaces.
- **Other towers**: the head tower first when it exists (`head tower`, with its state), then one line per workspace that has a live tower (workspace and status). No workspace tower carries the head tag.
- Each row carries the role mark Herdr's sidebar shows (see [Sidebar net view](#sidebar-net-view)), without a project lead's star, in Nerd Font glyphs one column wide: the radio tower (U+F043B) for a tower and in the title, the glyph of its kind for a main agent or a launched subagent that has one (see `sb_mark` below), Font Awesome's star (U+F005) for a main with no known kind, person (U+F007) for a chatter, and `[sub]` for a subagent with none. A tab and a sub workspace have none. Their colors are pi theme roles, so they follow the active theme: the tower `warning`, a main kind's glyph (and the star) `accent`, the person `success`, all bold, and a subagent kind's glyph and `[sub]` `dim`. The kind column keeps the role's word.
- One glyph and theme color per state: a spinner in the accent color for working, `?` warning for waiting on a question, `◈` in the bold title color for commanding (an idle session whose subagent works or waits), `○` dim for idle, `✓` success for done, `✗` error. Colors come from the active pi theme. The title mark shows the most urgent state of the net.
- The spinner runs at 1 fps, and only while something is working and the tower's tab is on screen (the active tab of Herdr's focused workspace): every frame redraws the tower's whole TUI, and at 8 fps each idle tower burned 5–13% CPU for as long as anything in the net worked. The data is re-read when Herdr reports a change: the dashboard subscribes to Herdr's `pane.*` (created, closed, updated, moved, exited, agent detected), `tab.*` (created, closed, renamed, moved, focused) and `workspace.*` (created, updated, metadata updated, renamed, moved, reordered, closed, focused) events, and a burst of them is one read 0.5 s after the first. An intercom presence, join, or leave event re-reads at once.

  No two reads are closer than 0.5 s, and a request that comes inside that gap, or while a read runs, is read when it ends instead of being dropped. A poll every 30 s is the safety net: it catches an event that was missed, and what no event tells (a subagent's activity file, which holds the tool it is running), and a reconnection of the event stream re-reads after the same 0.5 s, so a missed event never leaves the screen wrong for longer than that. Shutdown, or losing the tower role, removes the widget, the subscription and every timer.

Where the data comes from: pi-intercom `listSessions()` (status `idle`, `thinking`, `tool:<name>`, and the Herdr location of each session), Herdr's pane list (`sb_role` token, Herdr's agent status where `blocked` means waiting on a question, and the pi session file) and workspace list (workspace status, `tower` token, linked-worktree fields), which one `session.snapshot` request answers together (the snapshot's panes and workspaces are what `herdr pane list` and `herdr workspace list` print). Subagents are linked to their parent through pi-herdr-agents' own layout: the parent's session file names its artifacts directory, `subagent-activity/<child id>.json` there records each child's activity, and the child's pane session file contains the child id.

So a subagent is grouped under the session that launched it wherever it runs, and it never counts as a net member of the workspace or tab it sits in. The pane of each child is found by one pass over the panes (their session file names are indexed by child id), the two directories are listed again only when their timestamp changes (a directory changed in the last two seconds is always listed), and a launch script is read again only when it changes.

</details>

### How Herdr is read

The listings (`pane list`, `workspace list`, `tab list --workspace`) are requests on Herdr's socket (`pane.list`, `workspace.list`, `tab.list`), not spawned `herdr` commands; the reply is the same as the CLI's, so every reader is the same. Every write (`report-metadata`, `tab create`, `agent start`, closing, and the rest) still runs the CLI. A listing that fails rejects with Herdr's own error, and nothing falls back to the CLI. A request that only reads (the listings, `pane.current`, `pane.get`, `pane.read`, `pane.process_info`, `pane.layout`, `session.snapshot`) and times out or whose connection closes before an answer is asked once more after 250 ms; a request that changes something is sent once. The dashboard and the browser view read the panes and workspaces together from one `session.snapshot`. The browser view's poll (every 2 s while a page listens) stays a poll: its net also holds what only the session files and intercom know (what a unit waits on, its queue, its dialogs), which no Herdr event tells.

## The subagent host

Every subagent starts with thread limits for its builds and tests, including on Windows. Mains and towers get none. On a 14-core machine with 48 GiB of RAM, the default is four threads per job. Projects can read `SB_JOB_THREADS` or set a tool’s own variable; the launch script preserves existing values. Set `capacity.jobThreads` to 0 to omit the exports.

pi-straw-boss hosts subagents itself, on the Maestro engine (`@weihung1017/maestro`, installed from npm at version 0.2.0), in a simple mode: one task per child, in a Herdr split pane, its result back as a message. A plain `pi install npm:pi-straw-boss` brings it; dispatch needs only Herdr. A `worker` starts at nice 10 on macOS and Linux (its launch script renices itself before pi starts, so what the worker runs inherits it): under contention the sb server, the broker, the towers and the sessions you type in are served first. `capacity.workerNice` in `config.json` sets it (0 to 19; 0 turns it off); Windows, other agents, and a renice that fails keep normal priority.

- **Tools.** `subagent` (`name`, `task`, `agent`, `model` as an exact id, a fallback list or `task:<category>`, `thinking`, `cwd`, `item`, `solutionSpace`, `systemPrompt`, `skills`, `tools`, `fork`, `interactive`), `subagent_cancel`, `subagent_resume`, `subagents_list`, and `/subagent`; a child gets `caller_ping`, and `subagent_done` when it does not exit by itself. The names and parameters are pi-herdr-agents', so prompts and skills need no change. Not registered: persistent specialists (`subagent_send`, `subagent_stop`), `subagent_interrupt`, managed worktrees (`worktree_list`, `worktree_remove`, `/worktree`), the task-model writer (`subagents_write_task_models`, `/subagents-init`), Herdr Core and the Herdr sidebar plugin. A call that passes `persistent`, `notify`, `worktree` or `accept`, or names a role defined as persistent, is refused with what to do instead.
- **Steer a running child.** For an agy child, `subagent_steer` types into its Herdr pane. `delivered` means the message was typed, not that agy read it. If agy is waiting at its own prompt or the pane state is unknown, nothing is typed. An `intercom` send or ask addressed to the agy child is blocked with directions to use `subagent_steer`. A codex child takes no messages: `subagent_steer` and intercom are refused; cancel and resume it with the message. Steering a Pi child requires pi-intercom 0.19.0 or newer; the sb server still accepts 0.18.1. `subagent_steer({ name, message })` or `subagent_steer({ id, message })` addresses only a child this session launched or resumed. Use the full run id if two running children have the same name. A busy child takes the message at its next step; an idle child starts a turn. The child's pi confirms injection over pi-intercom and records it in the run's activity. The receipt proves injection within the OS account's trust boundary: other processes running as that user can already write the session files or type into the child's pane. Without confirmation within ten seconds the result is `unconfirmed`, not permission to resend. For an expired delivery or an ended run, the refusal gives the `subagent_resume` arguments. A train can steer its own child, including a reviewer it dispatched. Chatters, towers, ally runs and remote turns cannot steer.
- **Who may dispatch.** Any pi session: a main, a chatter, a train, or a session that never joined, with or without todos. A worker launched with no `item` (a quick scout, a check off the plan) is a normal worker: nothing warns of it, and it shows as a bound one does.
- **Preflight.** A `subagent` or `boss_pair` call with `item` has that todo looked at first ([spec](specs/2026-11-28-todo-preflight.md); boss 2026-11-28), from the launcher's branch, including all tasks in the `todo/v1` checkpoint and subsequent `todo/delta-v1` changes. A `blockedBy` cycle the todo waits on refuses the call with the cycle's path, since that todo never becomes ready. A missing anchor, an anchor that names no runnable check (no command and nothing concrete that is seen, such as `tests pass`), a deleted or unknown blocker, and an item that names no todo of the list or a deleted one only warn, in a line on the call's result. A `<session8>#<id>` of another session is that session's to check. A todo that carries a `check` gets none of the anchor warnings: a `subagent` or `subagent_resume` with `item` asks pi-todo-ledger instead (`todo:check`, a synchronous reply slot, in the child's folder) before any pane or capacity slot, and is refused with the ledger's words when the check names a command the child's repository lacks (Boss decision 6 of the ledger's 2026-12-10 todo-anchor spec); a todo with no check or with verdicts only always launches, and with no ledger answering the launch goes on with a warning. On a 5,000-row list with up to 12 blockers a todo its median is at most 5 ms of CPU a launch; the slowest launches run longer (a p95 near 20 ms when every row is open).
- **Who runs each check.** Pass `item` to `subagent` or `subagent_resume` and the child's first message opens with the parent item, read-only: the todo's subject, its check as pi-todo-ledger renders it, the link `parent: {session, item}`, and one line that the child's own todos only subdivide the item; its environment gets `PI_SUBAGENT_PARENT_ITEM` (the todo's uid) and `PI_SUBAGENT_PARENT_SESSION` (the parent's session file), both or neither, from which the child's ledger writes its `parent` (`src/host/parentlink.ts`). With no ledger answering, the todo's `anchor` comes after the task instead (`metadata.anchor` on older todos). The parent keeps the checks on todos whose `blockedBy` lists that item. The brief names those todos and their checks, with a count if some do not fit. With no item, the message stays unchanged.
- **Which checks remain.** On each launch or resume for an open todo bound to a branch in the caller's list, sb asks pi-todo-ledger for the current command check (`todo:phase` with `fresh: true` and the child's absolute checkout path as `renderCwd`).
  The ledger's `rendered` instructions replace the `todo:check` text only for that todo in the matching clean checkout.
  A command marked `green on head` need not run again while the checkout stays clean and on that commit. A required failing run or independent review still counts separately.
  If no valid instructions arrive within one second, sb keeps the original check, even if the ledger lists nothing missing.
  A child can supply a witnessed run only for the item it was launched on; the launcher still owns the completion and any dependent check it kept for itself.
- **Heavy checks already under way.** Put pi-todo-ledger before sb in `settings.json` so the ledger sees the original command before sb wraps it.
  For a ledger-eligible heavy `bash` or `MonitorCreate` call, sb reserves a check before it waits for a slot, on this computer only (`todo:attempt`).
  A refusal requires the same checkout, head and normalized command, plus evidence coverage for every affected todo: the owner is in the same session or is a child the caller launched on those items.
  Unrelated sessions, a different checkout or head, redirected input, train gates and calls that bypass the slot queue as boss or tower do not share the reservation.
  `sb: not run` means no execution and no passing result: wait for the named call to end, then read the ledger and run anything still missing.
  If removal of a compatible reservation has not finished, sb asks for a retry and supplies no result; if it cannot register the check at all, ordinary heavy-slot handling still applies.
  An unambiguous monitor keeps its reservation until it ends, not merely until the launch returns, and the wake grace can preserve live reservations after sleep; an owner that died does not keep its claim during the grace.
- **Where workers show.** In pi, through `pi-herdr-agents:run-rows:v1` on `pi.events`, with the event name, payload and claim as pi-herdr-agents defined them: pi-todo-ledger draws a run under its todo, and one with no todo in its group of other workers. The rows no presenter claimed show in the Subagents box above the editor, one row each: name · model · state · time, and for a child launched on a todo with a uid its own todos on that item, `child 3/5, armed`, read from the ledger's rollup files (`<agent dir>/todo-ledger/rollup/<parent uid>/`, cached by the folder's time and looked at every 2 s at most), never from the child's session; none of it goes over Straw Link. A worker appears under the session that launched it, even outside the tabs. If another main calls `subagent_resume`, the transcript stays the same, but the new run appears under that main in Herdr, on the board and in the ledger. The resuming main receives the result and any stall notices. It does not inherit the first main’s todo. On resume, `item` supplies checks from the caller’s list; the ledger binds the run only if exactly one of the caller’s non-deleted todos already lists that session path.
- **What a todo's runs spent.** When a run bound to a todo ends, pi-todo-ledger (0.10.0) records its tokens, cost, wall time, runs and models on that todo (`metadata.herdr.spend`), summed over the todo's runs and every fallback attempt; the session page shows the totals in the todo's detail line, never the session paths. Maestro names each end's run id, so sb's host sends `subagent:run-end` for an end the model may never read, and the ledger counts it once. The figures are an estimate from the child's transcript, not a bill ([spec](specs/2026-11-28-todo-preflight.md#b-run-spend-on-the-todo)).
- **Models.** `<agent dir>/herdr-agents/config.json` (default `~/.pi/agent/herdr-agents/config.json`), the file pi-herdr-agents read: `models.default`, `models.agents`, `models.tasks`, `models.tasksThinking`, and the `status`, `supervision`, `panes` and `spawning` sections. Without the file, the package's `config.json.example` gives the settings other than the models. Edit it by hand, then `/reload`.
- **A resume that cannot read its transcript.** If `subagent_resume` starts a child but the provider cannot restore the session or find a message in its transcript, sb checks what the child wrote after the resume. If it did no work, sb makes one fresh `subagent` call with the same name, role, model, thinking level, tools, folder and todo binding. The brief carries the original task and last assistant report when available, followed by the resume message. The same rule applies to `/boss unpark` and straggler rescue. The parent gets one line when the new child starts, then its result. If the saved settings cannot be reproduced or a launch gate holds the child back, the line gives the reason instead. Cancellation, an ordinary failure, or any assistant work since the resume rules out a replacement.
- **A worker lost.** When a worker's pane closes or its pi ends before it reported, Maestro delivers one failed result. Before the model reads it, Straw Boss adds one paragraph with the worker's name, its session file and the one prepared `subagent_resume` call (its `name`, its todo `item`, `autoExit: false` for an interactive run, and the rescue message), or no call for a run that stopped twice within 10 minutes of a rescue. It does nothing else: the orphan nudge, pick-up, restore and revive below serve pi-herdr-agents' runs and stand aside for the runs of sb's host. A run that stopped while nobody watched it is a [straggler](#stragglers).
- **A result pi dropped.** Maestro hands a run's result or question to pi as a steer. While the parent runs a turn it waits in pi's queue, and pi's TUI empties that queue on Escape, on an extension's abort (robot_hand's hold for a command it put in the prompt is one) and on its dequeue key, giving back only typed text. sb's own steers ride the same queue: an inherited run's result, a straggler's offer, a restored run's resume request, a revived child's result, the request of `/boss unpark` and a `boss_watch` wake. The host keeps each of these it handed to a busy parent until pi delivers it. A run that ends without an abort has emptied pi's queue, so one still kept then was dropped: the host sends it again, and it starts the turn that answers it. An abort starts no turn. In the TUI, 3 s after the abort, a kept message goes into the transcript without one, so the boss's Escape and robot_hand's hold stand and the next turn reads it; a compaction's abort, which leaves the queue, and a run or a session switch within those 3 s keep it for later, as does a message that came while the aborted run was still winding down, which pi's queue still holds. If the queue is emptied again before that run settles (a second Escape or the dequeue key), such a message waits for the next run that ends without an abort. Outside the TUI (RPC) an abort leaves the queue, and a message dropped by one goes again when the next run ends without an abort. Each goes once, save one case: a compaction whose work starts more than 3 s after the abort, which only an extension holding pi that long at the settle causes, sees it twice. A `/reload` in between keeps it, a `boss_rotate` successor takes it over, and a `/resume`, a fork or a plain `/new` does not get it: it waits for its own session to come back. A message kept over 24 h, or past the 50 newest, is dropped with one log line.
- **A worker idle too long.** When a child's turn has ended (Maestro's `waiting`: Herdr says `idle` or `done`) and it has sat `subagentNudge.idleMinutes` (default 10) without a result, sb asks it to finish: once per idle stretch, `subagentNudge.max` times in all (default 2), and then it tells the parent once, in a `Subagent status` line in sb's language that the line cap never drops. The question goes into the child's own session through the child's pi: the parent writes a request into `<session>.sb-nudge/<run id>/` beside the child's session file, and the child entry, only while it is in the session it was launched with, sends it as a user message when the child is idle, its input box holds no unsent text, no subagent of its own is pending, and no turn has started since the request was written; it acks `sent` only once the nudge, marked with its request, has entered its session within 30 seconds, and it takes no request older than 20 seconds. The child is told to write its final report and call `subagent_done`, or to use `caller_ping` when it truly waits on its caller. An auto-exit child is never nudged, because a fresh turn would close it and deliver its unfinished work as done: it says so, and the parent is told once instead. Never asked: an interactive child, a persistent specialist, a child whose turn runs (a long tool call too) or is blocked, one being cancelled; a cancel, or a turn that starts, revokes the open request. If the child answers `busy`, `draft`, or `stale`, or the parent cannot write the request, the parent retries after 1, 2, 4, 8, then 10 minutes at a time until the idle stretch ends. These attempts do not count toward `subagentNudge.max`. A request with no acknowledgement within a minute is not repeated, and the parent is told so once. A `/reload` or a quit revokes the open requests; across a reload the counts and the notices stay, and a notice stays queued until pi has taken its message into the parent's session. The nudge rides the status loop, so `status.enabled: false` turns it off too, and `subagentNudge.idleMinutes: 0` turns it off alone. Design: [docs/specs/2026-11-28-done-nudge.md](specs/2026-11-28-done-nudge.md).
- **Selection.** `PI_STRAW_BOSS_HOST` (`sb` or `off`), then `<agent dir>/straw-boss/host.json` (`{ "host": "sb" }` or `{ "host": "off" }`), then `~/.pi/agent/straw-boss/host.json`; with none of them, on.
- **One host.** The host registers nothing while pi loads. At session start every extension has registered, so it reads pi's own record: `pi.getCommands()` lists each extension's `/subagent` before any dedupe, and `pi.getAllTools()` the extension whose `subagent` won, each with the resolved path of the extension that registered it, which the nearest package.json above it names. When pi-herdr-agents, or another copy of pi-straw-boss, registered one, sb's host stands down: it registers nothing, and the doctor shows why. For pi-herdr-agents, sb also warns once per session (on stderr without a UI), showing where pi loaded it, the `pi remove` command, and the `/reload` step. Load order, pi-herdr-agents' load stamp and the runtime slot an earlier load left are never read. Otherwise it loads Maestro and registers its tools.
- **Packaged.** The child entry every launch passes with `-e` is `src/host/child.ts`, a path kept in every release. The sb server needs pi-intercom, which a plain install does not bring (`pi install npm:pi-intercom`); dispatch works without it, steering does not. The operating guide is the package's skill `pi-straw-boss-subagents`.

### Park and unpark

When the machine is overloaded, the boss stops a main's subagents for a while with `/boss park` and starts them again with `/boss unpark`; `/boss park all` and `/boss unpark all` do the same in every live main on this computer. They are the boss's typed commands: no tool parks. Use the slash command in the main's pane to park or unpark just that main's children.

- **Park.** The main first writes its park record, `straw-boss-park.json` in its session's artifacts folder beside the launch records, so the record outlives a `/reload` and a restart of the main's pi: each running child's run id, name, session file, folder (the `cwd` of its session header), worktree (the top of that folder's git checkout), role, the todo it is bound to (`item`: the todo whose `metadata.herdr` holds the run id), and the time. Then it cancels each child through the host's own `subagent_cancel`, which ends its process and keeps its worktree, checkout, and commits. A persistent specialist is not parked. The boss is told how many were parked, with their names, or that no child runs and nothing was parked.
- **The cancelled result.** A parked run's `subagent_result` says it was parked by the boss in place of the cancel text, that it is not to be reported as failed or cancelled, nor are the todos it blocks, and it starts no turn: the main reads it at its next turn, and its usual flow for a failed or cancelled child does not start.
- **Unpark.** The main asks its own model, in one message that starts a turn, to call `subagent_resume` once per parked child with its session file, its name, its todo, and a fixed message: the child was parked by the boss to relieve machine load and is resumed; its monitors and loops did not survive the park, so it re-creates the ones it still needs and continues from where it stopped. The resume by session file lets pi-todo-ledger bind the new run to the same todo, the same name keeps the todo's owner, and a resume keeps `metadata.boundBranch`. An entry leaves the record when its resume starts; a resume that fails is told to the boss and its entry stays, so the next `/boss unpark` asks again. A child that had finished before its cancel, or that runs again, is skipped and listed; one whose session file is gone stays in the record and is listed.
- **Every main.** `/boss park all` asks the sb server (`park-all` on the control socket), which reads the net and asks each main's bridge (`park` on the hub's channel, the way a close reaches a session). Each main parks or unparks its own children in its own process, with its own record, and says so in its own pane. The answer lists each main with its count, the children it skipped, and its failures. A main whose bridge does not say it answers a park runs an older sb and is listed as skipped; one that does not answer within a minute is listed as failed.
- **From the shell.** If the pane stops accepting input, the boss or a main acting on the boss's instruction can run `cli.mjs park --all` or `cli.mjs unpark --all` from another shell. Both print the same per-main report; add `--json` for a `mains` array. Exit 0 means every main the server asked replied; inspect each reply for skipped or failed children. Exit 1 means a main did not answer or the sb server could not carry out the request. The command does not start a server.

### Stragglers

A subagent run of sb's host that stopped without reporting while nothing watched it (its main's pi restarted, its pane was closed, or a Herdr restart brought it back without its tooling) is a straggler. At each start, a main, a chatter or a train looks at the runs it and its predecessors launched, and tells its own model of each straggler once, with the one call that rescues it; the model decides (the boss: 「通知 main，由 main 決定救不救」). Straw Boss never rescues by itself ([spec](specs/2026-12-01-straggler-rescue.md)).

<details>
<summary>Details</summary>

- **What is looked at.** The runs of the session's lineage: itself, and each predecessor whose role record says it handed over to it (`boss_handover` or `boss_rotate`), 8 steps back at most; a predecessor whose pi still runs keeps its runs. Only the runs whose activity moved in the last 24 h are read, from the launch records in the launcher's artifacts folder. The start scan runs once per `session_start`, after Herdr placed the session; the 15 s timer then looks again only at the runs it left open. A tower and a subagent look at nothing.
- **The table.** `src/straggler.ts` classifies each run from the facts its callers gathered; the first row that holds wins. A run Maestro tracks, one whose end is in a transcript of the lineage, one in the park record, and one already told are left alone. A persistent specialist, a session that is not public, and one that never started are skipped; a run idle for over 24 h is stale. A run that left its `.exit` has its report delivered (encoded as the child's own words) and `subagent:run-end` sent, so the ledger counts its spend. A run whose own script still works in a pane is watched, and its report comes here when it ends. A run whose pi is gone in two looks a minute apart is a straggler and is offered.
- **Panes revived outside a launcher.** A pane Herdr restarted in the run's own pane (a terminal other than the one noted while the run was tracked, one plain pi, idle or done), and the run's own interactive child idle at its prompt, are adopted: the rescue call closes that pane first, after checking the proof again. Any other pi on the file (someone typed `pi --session`) is foreign: it is listed with its pane and never closed (the boss: 「只回報，不關它」), and the run is offered once that pi is gone.
- **The notice.** One steering message per look, at most 12 runs, each told once per state; `straw-boss-stragglers.json` in the launcher's artifacts folder is written before the message goes, so a `/reload` and a successor say nothing twice. Each offered run gets one line, `subagent_resume` with `sessionPath`, `name`, `item`, `autoExit` and `message`: Maestro's resume brings it back as this main's subagent with its own role, model, thinking, tools and folder, and pi-todo-ledger binds the new run to the same todo. The message says its monitors, loops and watches did not survive, that a background process it started may still run, and where its last turn was cut. The boss sees one line in the main's pane, and the tower one digest line.
- **Limits.** Offers wait while the launcher's park record holds runs not yet asked to resume (`/boss unpark` first). A session file whose last two rescues each stopped within 10 minutes is offered with no call, and `subagent_resume` of it is refused for an hour: launch a new run with its task.
- **The resume guard.** A resume of a session file a live pane runs is refused (two pis on one file corrupt it), unless that pane is the one a notice offered for adoption and still shows its proof; a resume the model makes for any other reason passes as before.

</details>

## Orphaned subagents

> These recovery mechanisms apply only to the retired pi-herdr-agents host. For current workers, see [The subagent host](#the-subagent-host).

```mermaid
flowchart TD
    c["Every 15 s, each session checks<br/>the children it launched"] --> s{"A child is stranded?"}
    s -->|"yes"| m["One intercom message to the child:<br/>send your final report, then stop"]
    m --> r["The report reaches the launcher"]
    s -->|"no"| n["Nothing is sent"]
```

This section and the next three serve pi-herdr-agents' runs: the runs of [sb's own host](#the-subagent-host) are never nudged, picked up, restored or revived by them. sb's host has its own nudge for a child idle too long.

A subagent's result reaches the session that launched it only while that session's own process keeps pi-herdr-agents' watchers and its registry of launched children (`runningSubagents`, in the process-wide slot `globalThis[Symbol.for("pi-subagents/runtime")]`). `/reload`, `/new`, `/resume` and `/fork` keep them, quitting pi suppresses the delivery, and a crash or restart drops them for good: pi-herdr-agents does not recover watchers after a full restart. A subagent that stays open after it finished, an interactive one for instance, is then stranded: it sits done in its pane and nobody is told.

<details>
<summary>Details</summary>

Every session in Herdr that is not itself a subagent checks for this every 15 seconds. While no subagent of the session is stranded, a check reads the registry and one directory; only a subagent that is not tracked and whose own activity says it waits brings a pi-intercom session listing, and after that one `herdr pane list` per check (and one `herdr pane process-info` when it is about to be asked). A subagent is asked to report when all of these hold:

- **Its launcher no longer tracks it.** Its id is not in that registry. When the registry cannot be read (pi-herdr-agents is not loaded, or no longer keeps it there) nothing is known to be lost, so nothing is sent.
- **Its result is not in the launcher's transcript.** No `subagent_result` or `subagent_ping` message names the child's session file.
- **It has finished.** Its activity file says `waiting` (it ended its turn), its pane runs pi and Herdr says `done` (or `idle`, which a pane becomes once someone has looked at it), and pi-intercom says the session in that pane is `idle`. A child that works, waits on a question, or has not started is left alone.
- **It was found so twice in a row,** 15 seconds apart, so that a delivery just going out is not taken for a lost one.
- **Its pane runs the child itself.** The foreground processes of the pane (`herdr pane process-info`) include the launch script this session wrote for that run, `artifacts/<session id>/subagent-scripts/<name>-<run id>.sh`. A pane that only reuses the run's session file, such as a run another session resumed or a pi someone started on that file, is not the child, and neither is a pane whose processes Herdr does not list.

Straw Boss then sends that session one intercom message: the launcher's session id and name, and the request to send its final report to that session through intercom and stop. The launcher shows a notification. It sends at most one message per run, where a run is a child id: its activity file is named after it, and the child's own `/reload` starts that file again, so its creation time says nothing about a run. The run is written to the launcher's session (a `straw-boss` entry with a `nudged` key) before the message goes out, so a restart does not repeat it, and a send that fails is shown as a warning and not tried again.

A child whose pane cannot be found or does not run its launch script, or that has no pi-intercom session of its own, is given up on after four looks, until the next session start (a reload counts). A subagent whose process has exited cannot be asked; its result stays in its session file. A resumed run (`subagent_resume`) has an id of its own that nothing in its pane's session file names, so it is never found and never asked.

The subagent's own launcher does this, not a tower: only the launcher's process knows what it tracks, so a tower never nudges the subagents of other sessions, and a subagent that launches subagents of its own does not (it runs no Straw Boss).

</details>

### A revived main picks up its subagents

A main a tower revived runs the same session file, so its artifacts folder is the dead main's own: it picks up the subagents it launched before it died itself, with no handover to another session.

<details>
<summary>Details</summary>

At its claim (the pane's `sb_revive` names its file), and at every start after it, the revived main looks at each run in its `subagent-activity/` that pi-herdr-agents does not track and whose result is not in its transcript, and hands its model one steering message (`straw-boss-orphan-result`):

- **finished** (the child's `.exit` sidecar says `done` or `error`): the child's last message, which is its report, read by Straw Boss and framed line by line (every line prefixed with `| `, control and invisible characters written out, at most 16,000 characters), so a child's text cannot pass for Straw Boss's or the boss's;
- **asked for help** (`.exit` says `ping`): its question, framed the same way, and the `subagent_resume` arguments to answer it;
- **cut off** (no `.exit`, no pane runs it): listed for `subagent_resume` with its session path, name, and a follow-up, and what its transcript says of its last turn;
- **still running** in its pane: watched, and its result brought the same way when its `.exit` appears;
- **idle** at its prompt: left to the orphan nudge above, which asks it once to report;
- **a managed worktree run** or **a persistent specialist**: listed, never resumed (pi-herdr-agents refuses both).

Each run is told once: a `straw-boss` entry with an `inherited` key is written before the message goes, and the orphan nudge and the restore below read the same entries, so nothing repeats after a `/reload`. `subagent_resume` is refused, in any session, for a session file a live pane runs: two pis on one file would corrupt it.

</details>

### Subagents a Herdr restore brought back plain

The restore case in one picture:

```mermaid
sequenceDiagram
    participant H as Herdr
    participant P as Restored pane
    participant S as Straw Boss
    participant L as Launcher session
    H->>P: a restart starts a plain pi in every agent pane
    S->>P: finds it (a check every 15 s, twice in a row)
    S->>L: writes a closing key, closes the pane
    S->>L: one message with the follow-up
    L->>L: subagent_resume (pi-herdr-agents)
```

The nudge above needs the child to still be what pi-herdr-agents started. A Herdr restart does not leave that: with `resume_agents_on_restore` (on by default) Herdr starts a plain `pi --session <file>` in every pane that had reported an agent session, subagent panes included. That pi has none of the child's setup (no `subagent-done.ts` extension, no `PI_SUBAGENT_*` environment, no `caller_ping`, no auto-exit, no `<session>.exit` sidecar), so it sits idle at its prompt with the task unfinished and will never report, and the restored launcher's registry is empty and is never filled again. Nothing can ask it to report by itself, so the launcher resumes the run instead, through pi-herdr-agents' public `subagent_resume`.

<details>
<summary>Details</summary>

The same check every 15 seconds (`restored.ts`) finds such a run when all of these hold. It lists Herdr's panes only while some run could still be noted or found: a run that can never qualify (a persistent specialist, or a launch script that is missing or does not name the run's own session) is dropped before that, so it costs no list and no process look.

- **The launcher does not track it, and its result is not in the transcript.** As for the nudge: its id is not in the registry, and no `subagent_result` or `subagent_ping` names the child's session file. It is not a persistent specialist (`PI_SUBAGENT_PERSISTENT=1` in its launch script), which pi-herdr-agents cannot resume.
- **It never ended.** There is no `<session>.exit` beside its session file, and Straw Boss has not acted on it before (no `resumed` or `nudged` key for it in the `straw-boss` session entries).
- **Its pane is the restored one.** The launch script's header (`# Session:` and `# Surface:`) names the child's session file and the pane it ran in, and a restore keeps pane ids. Herdr lists that same pane with agent `pi` on that session file, `idle` or `done`.
- **A restore happened.** While the child runs as pi-herdr-agents started it (its pane's foreground runs the launch script), the launcher notes the pane's `terminal_id` in its session (a `straw-boss` entry with `seen` and `terminal`). Herdr gives a restored pane a new terminal while the pane id stays, so the pane counts only when its terminal differs from the noted one. A pi someone started by hand in the same pane (same terminal), a run never seen running (the restart came before the first look), and a Herdr that reports no `terminal_id` are all unknown, and unknown is never closed.
- **Nothing else runs there.** `herdr pane process-info` lists exactly one foreground process whose argv0 is `pi`, and every other process has a readable argv with no launch or resume script (a path with `/` or `\`). A pane that still runs the launch script is the nudge's case; a run another session resumed sits in a pane of its own and runs a resume script; none of them is touched. On Windows the list cannot prove the absence of the script, so a pane there is never taken for restored.
- **The launcher is no subagent itself, and the run is an ordinary one.** A session with a `.pi-herdr-subagent-policy.json` beside its file (a restored nested subagent) does nothing. The child's own policy sidecar decides: `persistent` runs are left alone, and an owner other than `public` is handled as a worktree run.
- **It was found so twice in a row,** 15 seconds apart, because a pane may still be coming up after the restart. A run with no such pane is given up on after eight looks, until the next session start.

Then, in this order: a `closing` key for the run is written to the launcher's session, the restored pane, and only that pane, is closed with `herdr pane close` (the old pi must not hold the session file beside the resumed one) and Straw Boss waits up to five seconds for it to be gone, and the launcher gets one custom message; once the session has taken it, a `resumed` key is written. A reload or quit between the close and the message leaves `closing` without `resumed`: the next instance of the launcher finds the run, sees that its pane is gone, and sends the message then.

If the pane is still open, the close never took effect (the process died first): the `closing` key is taken back (an `unclosed` key in the session, so a reload does not read it again) and the run goes through the proof of a restore from the start. A run that then can no longer qualify (no restored pane, the same terminal, not a plain pi) is counted as a miss like any other, and when the eighth miss gives up on it one warning names its session path. The message names each run with its `sessionPath` and name, quotes the follow-up to pass (finish the task you were given, and report your result), and tells the model to call `subagent_resume` once per run (with `autoExit` false for a run launched with `PI_SUBAGENT_AUTO_EXIT=0`); the resumed run then reports as a normal `subagent_result`.

It is a steering message that triggers a turn, the way pi-herdr-agents delivers `subagent_result` itself and the way a tower run is driven: an idle launcher wakes at once and a busy one gets it at its next step. Straw Boss does not call the tool, import pi-herdr-agents, or write a result for the child: whether and how the run is resumed stays pi-herdr-agents' and the model's. A launcher that is a tower does none of this (a tower is driven by the server's queue, not by messages of this kind).

Each step that fails is shown as a warning, recorded as `gaveUp`, and not tried again: a pane that cannot be closed (or stays open) is not resumed, and a message that cannot be put into the session is shown with the sessions it would have named, so they can be resumed by hand.

A **managed-worktree** run (it has a manifest under `artifacts/<session id>/worktree-runs/`) is the exception. Its pane is the root pane of the retained worktree workspace, so Straw Boss does not close it, and pi-herdr-agents' `subagent_resume` neither reattaches the worktree's lifecycle nor accepts such a session. The message says so, names the pane, worktree and branch, tells the model not to call `subagent_resume` for it, and leaves the restored pi waiting at its prompt for the user to continue (a run cut off mid-turn is told to go on, below).

</details>

#### A child cut off mid-turn is told to go on

A restart or a reboot can land in the middle of a child's turn, and the restored pi then waits at its prompt with nothing to do: its interrupted tool call has no result and nobody continues the turn. Before a run is handed to the launcher, `cut.ts` reads the end of the child's session file (the last chunk of it, which grows until it holds the last assistant message; a large file is not read whole). Only `message` entries and the custom messages that start a turn (an intercom message, a nested launcher's result, a monitor's wake, an aaaav second-thought or a document-review notice, a robot-hand follow-up) count, so a custom entry, a model change, or any other notice says nothing.

<details>
<summary>Details</summary>

The session is **cut** when the last tool calls of the last assistant message have no result, or the last step is a tool result the model never read, or the last step is a message nobody answered, or the last assistant message is an error a restart leaves: claude-bridge's `Claude Code process terminated by signal SIGHUP` or `exited with code 129` (a SIGTERM or code 143 may be a kill by hand, and nothing shows a restart came after it, so it is no cut) (the reply was cut while it was being written, with or without a tool call that had begun to stream).

It is not cut when the last assistant message ended its turn (a stop; an abort, which is the boss's own Esc; any other error, such as a quota or a replaced conversation), when the turn stands at a question (`ask_user_question`, `caller_ping`, an intercom `ask`: the child is waiting for an answer, as before the restart), when the file cannot be read, or when the file has no step. Only plain tool names (letters, digits, `_`, `.`, `:`, `-`, up to 64) are quoted into the text, others are called "a tool", and the time must be an ISO time.

The child is told once, in one message: its last turn was cut by a Herdr restart or reboot (with the time of its last recorded step), the tool call (by name) got no result, it should check the current state before re-running anything that changes state, then continue the task and report. How it gets there depends on the run:

- A run that is resumed (the pane was closed) gets it as its follow-up. The launcher's message lists the run as restored mid-turn, with the text, and tells the model to pass that one to `subagent_resume` instead of the generic follow-up. The run is resumed once, so it is told once.
- A managed-worktree run keeps its restored pane, so Straw Boss sends the text itself over intercom (the same send as the report request above), to the broker session whose Herdr location is current and in the run's pane (an unavailable location keeps the pane id of its registration, so it does not count). A restored worktree pi reports to nobody by itself, so the text also names the launcher (its name and intercom session id) and asks for the final report there, as the report request above does. It is never typed into the pane, so whatever the boss has in the prompt stays.

  It is sent only while that session's own intercom status is `idle` (and the pane was idle or done at the look), and the transcript is read again just before the send: a child someone went on with is not told. A session that is not reachable yet (pi-intercom connects a moment after pi starts) is looked at again at the next looks, four at most; then the launcher is told it could not be reached. `continued` is written to the launcher's session before the send, so a child is told at most once per restore, even across a reload or a failing send.
- In both cases the one message the launcher gets says which runs were restored mid-turn, and for a worktree run whether the child was told ("not idle, wait for its report over intercom"; then the message does not send the launcher to the pane for that run) or not (why, and to continue it in its pane).

</details>

#### Limit: a draft the boss is typing

Straw Boss does not see the prompt editor of another pi, and the intercom message starts the child's turn as soon as its status is idle. If the boss has a draft in the restored pane in the first minute after the restore, the draft is kept (nothing is typed into the editor) but the child may act before the boss sends it. The text tells the child to check the state first. A guard on the child's side (its own Straw Boss extension holding the message until the editor is empty) would need a channel of its own between the two, an acknowledgement, and a fallback for a child whose extension is older, so it is not part of this release.

<details>
<summary>Details</summary>

Not covered: a run that was itself resumed (`subagent_resume`) is not recovered by a second restart. Its resume script is named `<name>-resume-<time>.sh` and its header (`# Session:`, `# Surface:`) does give the session file and pane, but not the run's id (that is only in the script's command, as `PI_SUBAGENT_ID`), and the id is what every other proof here hangs on. The resumed run reuses the original session file, whose name carries the original id, so the pane and the transcript cannot be matched to the new id (`ownFile`), and the original run's `subagent_result` names the same session file, so the transcript cannot say whether the resumed run finished.

Covering it would mean closing a pane on a guess, so a restart after a resume stays unknown and nothing is closed; and a `.exit` sidecar left unconsumed means the child finished, so the run is left alone and its result has to be read from the session file.

</details>

### A subagent that dies is revived

A subagent whose own pi dies while the session that launched it lives (a crash, a `kill -9`) comes back by itself; one whose pane was closed does not. The launcher's Straw Boss starts the run's own launch command again on its session file, in a new pane of the launcher's tab, and brings its report to the launcher when it ends, as pi-herdr-agents would have.

```mermaid
sequenceDiagram
    participant W as Subagent pi
    participant H as pi-herdr-agents
    participant S as Straw Boss (launcher)
    participant M as Launcher's model
    W->>W: dies (crash, kill)
    H->>M: subagent_result: failed, with Straw Boss's paragraph added
    S->>S: dead in two looks a minute apart
    S->>W: its launch command again, the revive notice as first message
    S->>M: one line: revived in pane P
    W->>S: .exit when it ends
    S->>M: its report (straw-boss-orphan-result)
```

<details>
<summary>Details</summary>

**What a death is.** pi-herdr-agents ends a run on the child's `.exit` sidecar, on its launch script's `__SUBAGENT_DONE_<code>__` line, or on its pane's disappearance, and gives the launcher one `subagent_result`. The child writes `.exit` before it exits, so a report of its own always comes through the sidecar. One table (`src/childdead.ts`) reads the result's details: a process that ended before any evidence (two of pi-herdr-agents' own error texts), or a pi that exited with a code other than 0 and 130 and no error of its own, is a death. A pane that disappeared is not: pi-herdr-agents types the launch script into the pane's own shell, so a pi that crashes or is killed leaves the shell behind, and only a pane closed by the boss, an agent, or a closed tab gives that text. A cancel (`error: "cancelled"`), a completion (exit 0), an error the child reported (a provider error), a persistent specialist's crash, a help request (`subagent_ping`), and a Ctrl-C in the pane (exit 130) are not.

**Who acts, and when.** The launcher's own Straw Boss, on the same 15 s look as the nudge and the restore above: only that process knows what it launched and can hand its model a message. A death is acted on when it is found dead in two looks at least 60 s apart: no Herdr pane runs the session file, the broker does not list the child's session, the file has not moved in the last minute, and pi-herdr-agents does not track the run. A pane that runs the file, the broker listing it, or pi-herdr-agents tracking the run again, in any look (the launcher resumed it itself, a restore, the boss), means someone else holds it: that run ends it, so the death is left alone for good, with one line to the launcher. Herdr's recovery window needs no wait here: a Herdr restart ends every pane's pi, the launcher's too, so a launcher that lives has seen none since the death.

**Never revived.** A run with no launch or resume script in the launcher's artifacts that names its file, a command not in pi-herdr-agents' own shape (`[cd '<folder>' && ]<environment> pi --session … ['@<message>']; echo '__SUBAGENT_DONE_'$?'__'`), a persistent specialist, a session that never started (a launch failure), a first launch whose task is inline rather than an `@file` (a fork run, which would start its task over), a folder that is gone, a file whose revive failed in the last 24 hours, and a death within 10 minutes of a revive of the same file. Nor is a death something newer supersedes: one older than 10 minutes when the launcher first looks at it (a transcript from before this version), or one a later `subagent_result` or `subagent_ping`, or a launch or resume script generated after it, names the file of. Each is told to the boss once and kept in the session; the launcher's model acts on the failure itself, and is told with a turn when the failure carried the paragraph below; a superseded death is skipped without a word to it, since whoever runs it reports.

**The revive.** An entry `{workerRevive: {death, file, step}}` goes into the launcher's session before anything is done, keyed by the id of the failure's own entry, so a death is acted on once, across a reload. Straw Boss splits the launcher's own pane (`herdr pane split --direction right --cwd <folder> --no-focus`), labels the new pane with the run's name and records it in a second entry, checks once more that no pane runs the file, the broker does not list it, pi-herdr-agents does not track it, and no newer script names it, and types `bash '<script>'` into it. The script, in `artifacts/<launcher>/straw-boss-revive/`, is the newest launch or resume command of the run with two changes: its first message is the revive notice instead of the task, and `PI_SUBAGENT_SURFACE` names the new pane. So the revived pi has the same session file, folder (a managed worktree's checkout too), model, thinking, tools, environment, and pi-herdr-agents' child extension, which writes its `.exit` when it ends. The notice says when and how it died, what its last turn was ([cut.ts](#a-child-cut-off-mid-turn-is-told-to-go-on)), that its launcher waits for its report, to check the state before re-running anything that changes it, and to finish its task and report. Straw Boss waits up to 60 s for Herdr to list pi on the file in the new pane: then the step is `revived`; else the pane is closed, the step is `failed`, and the launcher is told to resume or respawn it.

**The result.** pi-herdr-agents no longer tracks the run, so Straw Boss watches it. When its `.exit` appears with a `type` (one read mid-write waits for the next look), the step becomes `delivered`, and the launcher's model gets one steering message: the run's last message (encoded as for a [revived main's inherited runs](#a-revived-main-picks-up-its-subagents): every line prefixed, controls written out, 16,000 characters at most), its error, or its question with the `subagent_resume` arguments to answer it. The `.exit` is removed, as pi-herdr-agents' watcher consumes it, and the pane is closed once pi has left it. A revived pi that is gone again with no `.exit`, in two looks a minute apart, is told to the launcher with its last message, and is not revived again. A reload of the launcher reads all of this back from the entries; a revive the reload cut off is `revived` when a pane runs the file; when none does 60 s after it began, the pane it made is closed and it is `failed` and told.

**What the launcher's model sees.** The failure, with one paragraph Straw Boss adds before the model reads it (pi's `message_end`): it is no report of the run's own, Straw Boss revives it in about a minute and brings its report, so do not resume, respawn, or cancel it. Then one line when the run is back, which starts no turn, and its report when it ends, which does. A run that cannot be revived gets no paragraph. A failure Straw Boss could not keep its word on (the start failed, it died again) is said, with what to do.

**Limits.** A nested subagent is not revived: a subagent runs no Straw Boss session. The worker cap counts pi-herdr-agents' registry, which no longer holds a revived run. A managed worktree's manifest keeps the state pi-herdr-agents wrote at the death. A pi that crashes in a pane whose shell also dies looks like a closed pane and is not revived. A run whose failure was delivered just before a Herdr restart, and whose file the restore started a plain pi on, stays `live` and is not revived (the restore above does not take it either, since a result names its file). Mac sleep is no death; a reboot ends the launcher too, and a [revived main](#a-revived-main-picks-up-its-subagents) picks up its subagents itself. Design record: [docs/specs/2026-11-24-worker-revive.md](specs/2026-11-24-worker-revive.md).

</details>

## Browser view

`/boss gui` shows the whole net in your default browser: a game-style map, live and animated, where you can read any unit's comms and type into its session.

![The browser view](straw-net-gui.png)

This section is in six groups: [the map, bases, and units](#map-bases-and-units); [alerts and questions](#alerts-and-questions); [what a unit's page shows](#what-a-units-page-shows); [closing, opening, and trust](#closing-opening-and-trust); [serving the page](#serving-the-page) (remote and Wi-Fi access, the server); and [views, themes, phone, and settings](#views-themes-phone-and-settings).

### Map, bases, and units

#### Any session can open it

Any session can open it, in a Herdr workspace or a sub workspace, joined or not. It changes no role and writes no token. A joined session reads the sessions through its tab channel; one that cannot join (a sub workspace) uses a channel of its own (`straw-boss/view/<hex of the pane id>`, never owner-eligible) that takes no part in any tab. Outside Herdr the extension is inactive, so there is no command.

#### What it shows

Each workspace the net reaches is a **base**: one with a live tower or with sessions that joined. Workspaces with neither, and sessions that did not join, are not shown. A base has its **control tower** (the head tower wears a crown; a base without a tower shows a dim ghost), each tab's main agent and chatters as units, subagents under the session that launched them, the tower's own under the tower (linked as the dashboard does, wherever they run), and sub workspaces as **outposts** under their parent.

<details>
<summary>Details</summary>

A unit's card shows how long it has been in its state (once the server has seen it take that state), its todos (done of total and the task in progress, from pi-todo-ledger or rpiv-todo via the session's bridge), and its last steps as marks along its foot. Under the map, a **timeline** marks the net's joins, leaves, and state changes of the last 30 minutes (after [zoetrope](https://github.com/furkankly/zoetrope)): waiting and errors on top, work in the middle, the rest below, each named on hover and linking to its unit. The server keeps them, so a reloaded page still has them; a phone folds the strip to its newest event.

The bases pack like masonry in reading order. While the map runs past the window, an overview in the corner shows each base in its state's colour and scrolls where you click.

</details>

#### States

States look the same everywhere:

| State | Looks like |
| --- | --- |
| working | a spinning ring and a spinner badge |
| waiting on a question | an amber `?` that hops, with a pulsing ring |
| idle | a dim `z` |
| finished | a green `✓` |
| error | a red `!` |

<details>
<summary>Details</summary>

Changes animate; the page honors `prefers-reduced-motion`. What the open session is doing (thinking, using a tool, watching a monitor, commanding, waiting for the boss) is not a row in the log: a ring runs round the composer's box while it works, stands still and amber while it waits for the boss, and a live region says the same in words.

</details>

#### Routes

| View | Route |
| --- | --- |
| The map | `/<token>/` |
| A base | `/<token>/w/<workspace id>` |
| A unit | `/<token>/w/<workspace id>/s/<session key>`, optionally with `?at=<entry id>` to open its comms at one entry |

<details>
<summary>Details</summary>

Links are real links (middle-click and copy-link work); a plain click, Back, and Forward change the view without reloading, and Escape goes up one level. The **Straw Net** title in the header goes back to the map. A deep link loads straight into its view.

</details>

#### A base, zoomed in

The workspace route draws the base large on the map's grid: its control tower, each tab as a squad of unit tokens with the same icons and state badges, subagents tethered under the unit or the tower that launched them, outposts, and the workspace's other pi panes as unaligned units (outside the net, grey, with a dashed ring). Each unit shows its last assistant line, read from the end of its session file. Entering a base zooms out of its spot on the map.

#### A unit's comms

The session route shows the session's chat as a comms log, with the unit's dossier in a side column (portrait, role, state, model, context use, directory, base, squad, launcher, dispatched subagents). Its **Terminal** button opens the unit's terminal mirror as a tile beside the log.

##### The log

Your messages are gold on the right; the unit's transmissions are on the left with its icon. Each tool call is a collapsed action card with a state badge (running, done, failed), thinking is folded behind its length, and compactions are dividers. An assistant message's header names the unit's role (tower, main agent, chatter, subagent) with the model and the time, not the session's name, which the page header already shows; a relayed message still names its sender.

<details>
<summary>Details</summary>

New entries appear when pi writes them; text still being streamed is not in the file yet, so it shows at the end of the reply. The log opens at the newest entry and stays pinned there. Scrolled up, it stays put and a floating button (**jump to latest**, or **N new** once entries arrived) scrolls to the end and pins it again. Older pages load as you scroll up; at most 600 entries stay in the page.

</details>

##### Terminal mirror

The **Terminal** button opens a live mirror of the unit's pane beside the log. The server sends only colours and attributes, the page draws the rows as text, and the mirror refreshes within a second while the pane changes.

<details>
<summary>Details</summary>

The tile shows what the unit's pane shows, with colours and attributes, updated within a second while it changes (at most 4 reads a second, shared by every page that shows it, and none while no page does). The server sends only colour and attribute escapes, and the page builds the rows from text. **Fit width** scales the tile and scrolls to the bottom, where pi's editor is; otherwise it keeps its size and scrolls sideways, as on a phone. While the session waits for a secret (`secret_drop`) nothing is read and the tile says so. A tile pauses 5 s after its browser tab is hidden and resumes when it shows. A read-only question panel offers **Show terminal** too. On a phone the mirror is display only: typing or tapping in it sends nothing.

</details>

##### Key pad

Under the mirror, the key pad sends one key per tap: `esc`, `tab`, `⇧tab`, the arrows, `enter`, `space`, `⌫`, `home`, `end`, `pgup`, `pgdn`, and `1`–`9` (folded away). It has no letters, `/`, Ctrl, or Alt, and the server refuses them as keys.

<details>
<summary>Details</summary>

- It works only while the tile shows the terminal live (a frame in the last 3 s), at most 8 keys a second.
- While the session waits for a secret, or on a question its panel answers, only Escape works. A paired device likewise sends only Escape, and no prompt, while a `link_request` is open.
- Before **enter** the server asks the session what Enter would submit. It asks to confirm first for a command that ends or replaces the session (`/reload`, `/new`, …, recalled from history too), another `/` or `!` command, or an editor it could not read. A second Escape within a second on an idle session, which opens pi's tree (or fork), asks too.
- A confirm says why in the page's own words, chosen by the server's `confirm` token (`gui/confirmwords.ts`; the server's English only for a token the page does not know), above two buttons of one height: the one that sends carries its label (**Send Enter**) on a fill, and **Cancel** is outlined and has the focus.
- The pad's buttons join the same write queue as typed keys: a press while a write is on its way waits its turn, and the buttons stay enabled meanwhile. Escape goes to the pane, not to the page.

</details>

##### Typing into the mirror

On a desktop (a fine pointer) a click into the mirror gives it the keyboard until a click elsewhere; a drag that selects text to copy does not, and switching the session view to its terminal gives it once. Keys land in an invisible text box by the mirror's corner, so an input method shows its candidates there.

<details>
<summary>Details</summary>

On a phone nothing takes the keyboard by itself, because a tap into a pane opens no soft keyboard. The terminal's **Keyboard** button (鍵盤) focuses the same text box and opens the soft keyboard (a second tap, or leaving the terminal, closes it). What it types goes out as text (an input method's composition as one write when it ends), with Backspace and Enter read from the soft keyboard's `beforeinput` where it sends no key for them. Switching to the terminal also makes the composer's box let go of the focus, so keys never land in the hidden chat.

What goes, all on the same `keys` endpoint under the same guards:

- the pad's keys by their own key (arrows, Enter, Escape, Tab, Shift+Tab, Backspace, Home, End, Page Up, Page Down), and Delete as its sequence;
- Ctrl or Alt with a letter, Alt+Enter, Alt+Backspace, and Ctrl or Alt with ← or →, as Herdr names them (the letter from the key's position, since Alt on a Mac types å for A). Ctrl+Z never goes: pi would stop in the background, where nothing here brings it back. Ctrl+D asks first (it leaves pi on an empty editor), and so does a second Ctrl+C within a second (pi leaves on the second). ⌘ stays the browser's, and so do Ctrl+V and Ctrl+C on a selection off a Mac;
- characters, `/` and `!` and an input method's text included, as typed text (`{text}`): one raw write of 1 to 64 printable characters, so no line break, tab, or escape sequence rides along and Enter still comes alone and asks first;
- a paste as one paste (`{paste}`): up to 4,000 characters with line breaks and tabs but no other control character, which the server wraps in the terminal's bracketed-paste markers, so pi takes it as a paste and a line break in it submits nothing.

Writes go one at a time, at most one every 130 ms, under the same 8 a second. Characters typed meanwhile join the next write, a held key repeats only into an empty queue (never Enter, Escape, Tab, or a chord), and a refusal or a confirm drops what was still queued.

</details>

##### The composer

Under the log, the composer types into the unit's terminal through Herdr, as if typed there:

- **Send** (Enter; Shift+Enter adds a line; off while the box is empty) sends a prompt when the unit is idle and a steering message while it works;
- **After this** (Alt+Enter, shown while it works) queues one for when the current task is done;
- **Stop** sends Escape after a confirm.

<details>
<summary>Details</summary>

While the box holds only `/` and a name being typed, a menu above it lists the session's matching commands (extension commands, prompt templates, and skills, as its own pi lists them; pi's built-in commands are not listed): ↑ and ↓ move, Enter, Tab, or a click puts `/name ` in the box, and Escape closes it. The session's dialog bridge answers the list, so it is the session's own set, and the menu shows nothing when it does not answer within a second.

A leading `/` or `!` runs a pi or shell command; commands that end or replace the session (`/quit`, `/exit`, `/new`, `/resume`, `/fork`, `/clone`, `/import`, `/reload`) ask first. Text lands after anything still unsent in the terminal's editor and is submitted with it. The box clears only once Herdr confirmed the input, keeping anything typed meanwhile; a send that was not confirmed is never repeated (check the terminal). What the page could not say when the answer came (you were on another session, or the page reloaded) is kept and shown when you come back: why a send was refused, that it was not confirmed, or, if you edited text that had already been sent, that the original already went.

The box is disabled, with the reason, while the stream is down, the session is gone, or it waits on a dialog (answer that in the panel above it when it can be answered there, else in the terminal). A **closed channel** takes no typing: the box says why ("This session is no longer live; its history stays readable."), the comms head shows "channel closed", and the server refuses input and keys to it (409 `not_live`). A channel is closed when its session left the net, or when it is a finished subagent that no pane runs pi for any more (its pane is gone or back at a shell); a finished subagent whose pi still runs (an interactive one, not auto-exited) keeps its composer, on a paired device's page as on this computer's. Other subagents are typed into directly, like any session.

Ctrl+C and Ctrl+D are never sent from the browser. On a touch screen Enter adds a line and Send sends; drafts survive a reload. Markdown is rendered into DOM nodes, never as HTML; only `http`, `https`, and `mailto` links are links; block quotes and lists nest at most 16 deep, and deeper levels stay text.

</details>

### Alerts and questions

#### Alerts and panels

```mermaid
flowchart TD
    q["A unit waits on<br/>a question or dialog"] --> a["Alert in the header queue<br/>(questions first)"]
    a --> d["You open it: a dialog"]
    d --> s["Answer"]
    d --> l["Later: back in the queue"]
    d --> o["Open comms"]
    f["A unit fails or<br/>a subagent finishes"] --> n["Notice under the<br/>Notices button"]
```

Only a unit that needs an answer raises an alert. Alerts queue in the header and never open by themselves: you open one as a dialog, then answer it, put it back with **Later**, or jump to the unit's comms with **Open comms**. A failure or a finished subagent is a **notice**: it waits apart, under the **Notices** button, and never takes focus.

<details>
<summary>Details</summary>

Only a unit that needs you to answer raises the prominent alert: one waiting on a question or a dialog (mark waiting, or a pending dialog). A unit that fails (mark error, or a monitor that failed or went quiet) and a subagent that finishes are **notices**: they never take the header's alert, queue a dialog, or steal focus. An alert never opens anything by itself: it joins the queue in the header (questions first, then notices, oldest first in each), and leaves it again when the unit moves on.

The header's alert, Space, and the dialogs' queue count hold questions only; notices wait under a **Notices** button beside it, shown only when there is one and tinted red while one of them is a failure. A notice raised before the page opened is not news. You open alerts from the queue or by clicking a unit that waits; they open as dialogs in the dock over the side column.

A second dialog you open stacks on top, with the one beneath peeking out; click the part that peeks out to bring it up (a click that really lands on a control under the strip, such as a settings link, goes to that control). A dialog you are reading is never covered by one you did not open: alerts only queue, and any dialog opened without your action goes beneath the top one, without focus. Closing the top reveals the one beneath, and with none beneath, the next queued question or error.

**Later** puts the alert back in the queue and opens nothing else; if the unit moved on while its dialog was open, the alert is stale and leaves instead. A dialog is never closed under you: if its unit leaves the net while it is open, the dialog shows **gone** ("left the net"), without its question or Open comms. The queue is counted the same way in the header (its tooltip) and in every dialog ("Also queued: 1 needs you · 1 finished"): questions and errors need you and are what closing a dialog reveals next; a unit that only finished waits in the queue for you to open it and is counted apart.

**Open comms** goes to the unit's comms at the entry the alert was about (read when the alert arrived: the reply with the tool call it waits on, else its last reply), loading older pages when needed, and lights that entry for a moment; the comms log stays there with **jump to latest** until you go down. It closes the alert without opening the next queued one, so nothing covers the comms you went to. The entry is in the URL (`?at=`), so Back, Forward, and the link itself land on it again; an entry no longer in the history opens at the newest one, as does opening a unit any other way.

Escape closes the top dialog only, focus returns to where it was, and dialogs are not modal (the page stays usable, nothing traps focus). Documents open as **tiles** beside the current view instead, sharing its width; a tile that arrives by itself takes no focus, and narrow windows show tiles as tabs. A dialog shows the unit, its last line, and the tool call it waits on, with a link to its comms.

</details>

#### Questions and selectors

```mermaid
flowchart TD
    w["A unit waits on a dialog"] --> p["The page shows it<br/>(alert dialog, session view)"]
    p --> a["Send answer"]
    a --> k["The package that opened<br/>the dialog settles it"]
    k --> e["The terminal dialog closes,<br/>the agent gets the answer once"]
    p --> r["Anything else: read-only<br/>with Show terminal"]
```

When a unit waits on a dialog, the page shows it in the alert dialog and above the session's composer. Four kinds can be answered from the page: pi-robot-hand's selector, rpiv's questionnaires, pi-code's hook gate, and an extension's own `select` or `confirm`. **Send answer** goes to the package that opened the dialog, which settles it as a terminal answer would, so the agent gets the answer once. Everything else stays read-only, and `secret_drop` is never answerable from a page.

<details>
<summary>Details</summary>

When a unit waits on a dialog, its alert dialog and its session view (above the composer) show it. Four kinds can be answered from the page: pi-robot-hand's selector (`robot_hand` ≥ 0.3.0: its title as written, each choice with where it acts and the terminal's number, and **Copy command**, which copies through the browser and answers nothing); @juicesharp/rpiv-ask-user-question's questionnaires (`ask_user_question`: one to four questions, each with a header tag, options with descriptions as radio buttons or, when it takes several, checkboxes, "Or type your own answer", and "Note (optional)"); pi-code's hook gate (its confirmation before a gated tool call of any tool, such as "Allow bash?": **Allow** or **Deny**); and any extension's own `ctx.ui.select` or `ctx.ui.confirm` (see [Any extension's select and confirm](#any-extensions-select-and-confirm)).

**Send answer** goes to the package that opened the dialog, which settles it exactly as a terminal answer would, so the terminal's dialog closes and the agent gets the answer once. The panel then says "Answered."; "It was already answered in the terminal." when the terminal was first; the owner's reason when it refused (the dialog stays answerable); or "Not confirmed. Check the terminal" with **Check again** (which resends the same answer, never a new one) when no confirmation came.

**Cancel** (next to Send; a 44 px target on a phone, in Standard, Geek, and phone layouts) ends the dialog the way Escape does in the terminal, with nothing picked: rpiv gets `{cancel: true}` and its tool call ends with its own cancelled result; a `ctx.ui` select resolves `undefined` and a confirm `false`; the link gate and a link approval take it as Deny; pi-robot-hand 0.8.0's `robot_hand` gets `{cancel: true}` with the dialog's digest, only for a dialog whose `pending` said `cancellable: true` (0.7.x says nothing and gets none), and its tool call returns as cancelled without ending the turn. It rides the same answer route as an answer, so the first answer wins and a resend replays, and the card says "Cancelled." An owner with no cancel path (pi-code's gate, `secret_drop`, `robot_hand` before 0.8.0) gets no button: nothing is sent, no key, no screen read.

Escape on the page still only closes the dialog view; it does not cancel the question. Cancelling is a refusal, so a paired device may cancel wherever it may pick some choice. A dialog whose choices are all `hereOnly` (the `/boss` link approval, its confirm and its words select, and the confirms of `gui rotate`, `gui unpair all`, `server stop` and `restart`) is refused from a paired device with 403 `local_only` and shows no Cancel there. A link approval of trust, remove, role, rotate, or leave keeps a Deny a paired device may pick, so it may cancel it (which is Deny).

A question is answered from the keyboard alone: a dialog opens with the focus on its first question's chosen or first option, not on Open comms. Arrows move between options (a single choice selects as the focus moves; a multiple choice only moves, and Space toggles); Tab and Shift+Tab move between questions (after the last one, to its own-words box, its note, and Send); Enter, or Space on a single choice, confirms an option and goes on to the next unanswered question and then to Send, where Enter sends. Down past a question's last option reaches its own-words box, where Enter does the same and Shift+Enter breaks a line.

While the focus is in a text box the page's own keys are off, Escape excepted. A choice that acts on this computer (robot_hand's clipboard) is offered on a paired device's page too, with the note that says where it acts, and accepted from it. No key is sent and the screen is never read: each session's dialog bridge (in every pi in Herdr, subagents too) relays the dialogs its packages publish on pi's event bus to the GUI server's session over an intercom extension channel only that session may own. The server lets the page answer a dialog only when it is the session's one open dialog, belongs to one of the session file's open calls (the owner's own tool call, or for the hook gate the call it names), and matches what the page showed (dialog id and digest; see [Answering pi dialogs](specs/2026-10-18-dialog-answers.md)).

Everything else stays read-only with the reason and **Show terminal**, which opens its screen on the page: `ask_user` (pi-ask-user), several open dialogs (the page says so only when the bridge relays more than one, or when the one it relays names no open call; a session whose last message left several calls unanswered is answerable while its one relayed dialog names one of them), an answer already on its way, a dialog too long to relay, or one that differs from the session file.

`secret_drop` is never answerable from a page: a secret is entered in the terminal only. pi-intercom identities are self-reported, so a same-user process could pose as the asking session's bridge, relay a secret dialog under its own key, and receive the value the page seals to it. Until intercom can verify who a bridge is, the bridge does not relay a secret dialog at all (no label, steps, destination, or key leave the session) and refuses any answer to one, and the server takes no `value` from any request (400 from this computer's page, 403 from a paired device) and sends none.

The panel is a read-only wait on every page, with no field and no Show terminal (the mirror stays hidden and the key pad Escape-only): this computer's page says a secret is entered in the terminal only, and a paired device's page words it as "For security, entering a secret is not supported remotely" (安全考量，遠端不支援); both name the terminal. The sealing code stays in the tree for the day the path comes back; the spec says what blocks it ([Answering pi dialogs](specs/2026-10-18-dialog-answers.md), "Why a secret is terminal only").

The `secret_drop` call itself is still shown in a device's comms history with its arguments (label, steps, and destination) as any tool call is; the value never is. Beside another open dialog the unit shows only that it waits for a secret. A unit with an open dialog counts as waiting at once; otherwise it is waiting while Herdr reports its pane `blocked`, which pi reports from the `herdr:blocked` event. Straw Boss relays rpiv's `rpiv:ask-user:blocked` into it, once per open questionnaire, and pi's own dialogs too (see [Blocked dialogs](#blocked-dialogs)).

The question shown is the newest unanswered call on the session's current branch (for a hook gate answered among several open calls, the call it gates); a call longer than 256 KB is read from further back in the file (up to 16 MB, shown clipped), and a longer one says it is too long to read.

</details>

#### Any extension's select and confirm

Every extension's `ctx.ui` is one object, so Straw Boss wraps `select` and `confirm` (and leaves `input`, `editor`, and `custom` alone, since a secret may be typed there). A wrapped call opens pi's own terminal dialog and relays the same question to the page; the first answer wins and the other side is dismissed. The dialog is never made worse: a call that cannot be relayed is the original call.

<details>
<summary>Details</summary>

Every extension's `ctx.ui` is one object, so Straw Boss (in every pi in Herdr, subagents too) replaces its `select` and `confirm` and leaves `input`, `editor`, and `custom` alone (a secret may be typed there). A wrapped call opens pi's own terminal dialog exactly as before and, in the same call, publishes the dialog on pi's event bus as a dialog-contract v1 owner under `straw-boss:ui`, so the bridge, hub, and answer route handle it like any owner's dialog and every existing check applies (one open dialog, the digest, an answer already on its way, `secret_drop` open, too long).

A `select` is relayed with its options; a `confirm` as one dialog whose text is its title, a blank line, and its message, with **Yes** and **No**. The first answer wins and the other side is dismissed: an answer from the page aborts the terminal dialog through its `signal` (combined with the caller's own) and the extension's call resolves with that answer (the chosen option, or `true` for Yes and `false` for No), once; an answer in the terminal closes the page's dialog (`stale`, answered in the terminal).

The dialog is never made worse: a call that cannot be relayed, or whose relay fails to start, is the original call with nothing left behind, and a dialog that throws or rejects passes its error on unchanged.

*When it binds.* A dialog is relayed only while exactly one tool call is in flight, and binds to that call (the hub needs it among the session file's open calls, as for pi-code's gate); the page words it as "opened while {tool} was running", since it may be unrelated to that call. With no call, two or more, or a `secret_drop` in flight, it stays in the terminal; so does a call whose tool has a contract owner (`robot_hand`) when the owner relays nothing. Unicode format characters in the text the page shows (bidi overrides, zero-width marks) are drawn as U+FFFD.

  Only the outermost dialog is relayed (`input`, `editor`, and `custom` only count, passing through untouched; the count resets at `agent_end` and when pi swaps its ui object): a dialog that opens while another is open withdraws the relayed one (the page could not tell which dialog an answer would dismiss) and is not relayed itself. A `select` over 100 options, or a title and options over 12,000 characters, are not relayed.
*Owners win.* A dialog with a contract owner (`robot_hand`, pi-code's gate, `call_tower`'s boss question) is relayed by its owner, and the intercepted twin on the same tool call is dropped, whichever opened first. `ask_user_question` opens its questionnaire through `ctx.ui.custom`, which is not wrapped.
*Remote.* A paired device answers a `select` and a `confirm` as this computer's page does: the relayed dialog carries `confirm: true` (told apart by its digest, so a relay cannot pass one off as the other) and every page shows Yes and No. A secret is the exception: no page takes one. Cancel follows the same rule as any choice: a paired device may cancel a select or a confirm unless every one of its choices is `hereOnly`.
- *Lifetime.* The wrap marks the `ui` object it wrapped, so several loaded copies of the package wrap it once. Pi replaces the object when it binds a new UI context (a mode change), so the marker is checked at session start and before every tool call and the wrap is put back on the new object; at shutdown the relayed dialogs are closed and the original methods restored. A session without a UI has pi's shared no-op object, which is never touched.

</details>

#### An answer that needs the terminal opens it

```mermaid
flowchart TD
    a["You answer on the page<br/>with a terminal-bound choice"] --> c["Terminal card opens"]
    c --> p["A command in pi's prompt:<br/>Send it or Cancel"]
    c --> n["A command in a new pane:<br/>the pane's own screen"]
    p --> x["The card closes when<br/>its step is over"]
    n --> x
    c --> f["Full terminal<br/>(ssh, vim, and the like)"]
```

Some choices leave the next step in a terminal: robot_hand can put a command in pi's prompt, or run or type it in a new Herdr pane. When the owner accepts such an answer, the page opens a small **terminal card** that holds the command, and the card closes when its step is over. **Full terminal** opens the whole terminal for anything longer.

<details>
<summary>Details</summary>

Some choices leave the next step in a terminal: robot_hand's *Put it in my prompt* (the command waits in pi's prompt for Enter), *Type it into a new Herdr pane* and *Run it in a new Herdr pane* (a new pane below pi that shows or runs the command; the pane closes itself and its output returns as a message). A choice says so with an optional `next` (`"terminal"` or `"pane"`, a hint like `note`, not hashed); pi-robot-hand sends none, so its adapter reads it from the labels it shows, and an owner that sends its own keeps it.

When the owner accepts such an answer, the answer route's reply carries `then` (from the stored dialog's choice, never from the request), and the page opens the **terminal card** for it in every view: one small card that holds the command the answer put there, for a pane the last four rows of its screen, one line with a **Hide what I type** toggle, and one button: *Run* (執行) for a command waiting in pi's prompt, *Send Enter* for a pane. The card sends what the key pad sends, through the same writes and under the same server checks.

For a command in pi's prompt the first tap meets the server's confirm of a command, which the card draws inline as a pair, *Send it* and *Cancel* (the page's words by the server's token; Cancel takes the focus, so a second or held Enter cannot confirm). A last row that ends in a colon after *password*, *passphrase*, *passcode*, *PIN*, 密碼, or 口令 turns the line into a password field by itself and says so; the toggle masks by hand, and a hand mask ends with the Enter it answered.

The field sits outside any form and is cleared on send; the Enter that commits an input method's candidate sends nothing. A card whose attach was refused or failed reattaches from its button (no key goes), at most once a second and doubling to 8 s while it keeps failing, and says it is connecting meanwhile. Rows that only echo the command shown above them (a prompt, then the command) are left out.

A refusal of a key or of the mirror is said in the page's language by the server's code (`no_mirror`, `blocked`, `rate`, `standing`, `not_found`, and the rest); a code the page does not know shows the server's own text. The page does this for every accepted answer with a `then`, on this computer and on a paired device alike; one rule, no robot_hand special case, in one call (`openThen`, `gui/terminalthen.ts`) that every view reaches from the answer's outcome (`gui/ask.ts`, so the alert dialog, the session view, and Zen alike) and that anything else ending in a terminal can call.

It hands the page one step, `{kind: "prompt" | "pane", key, command}`, and a view decides only where the card sits: Standard and Geek in the overlay layer's dock (not modal, a sheet at the bottom on a phone, covered by a dialog that opens over it, closing at once the alert dialog that sent the boss there), Zen as the card mode of its terminal layer (in ink, in the middle of the page, with 「回到禪」 / *Back to Zen* in the top right corner). A newer answer's card replaces the one on show.

**The card closes when its step is over**, by what it sent or what happened to its own pane and never by a unit's mark: a prompt's card when its own Enter is taken, a pane's when the pane ends (an `ended` frame, 404 or 409 `pane_closed`); × and Esc close it in Standard, and in Zen the layer's Esc Esc returns.

**Full terminal** opens the terminal as it was before the card, for ssh, vim, and the like: Standard's session terminal mode or the pane's tile, in Zen the full mode of the same layer (the page's one terminal, the same mirror, key pad, and keyboard as Standard's, one attach; while it has the keyboard Esc goes to it, with the focus elsewhere in the layer Esc Esc returns, and nothing else ends it). When a pane closes or its grant ends, a prompt's own Enter is taken, or the unit works again, a quiet line in the layer's bar says the step is done; 2.5 s later the layer fades for 1.5 s and Zen breathes again. A tap, a key, or a scroll in the layer before it is gone keeps it, and then the boss goes back with **Back to Zen**. A terminal opened only to look (no step) stays until he does.

Zen's *Open the terminal* buttons (a blocked prompt, a read-only dialog) open that full mode directly, *armed*: the unit's first work is that step's end, which the bar says. A tower with no run live shows its sentence on the card instead of rows. Standard is never visited from Zen and the screen that was there (item, companion, or idle) is shown again as it was. The pane is found by the server: the tab's panes are noted before the answer goes out, and after it is accepted one new pane is granted under an unguessable id, kept with its terminal id (a reused pane id is refused), at most 8 for 6 hours. **Which pane** depends on the owner.

An owner whose choice says `tagged` marks the pane it opened with the Herdr pane token `sb_answer=<the answer's answerId>`; the server grants the new pane in the tab that carries exactly that value (within 3 s) and no other, however new an untagged pane is, and two panes carrying it grant nothing. An owner that does not tag (pi-robot-hand 0.3.x) leaves the server to the timing claim: exactly one new pane that runs no agent and carries no `sb_role` token within 3 s.

Its residual is that timing is all that ties the pane to the answer: a pane of the same tab that shows alone in that window (a subagent or `/boss open` split whose pi Herdr has not detected yet, the boss's own split, another session's answer) is granted instead, and takes bare keys until Herdr reports its agent (then the grant ends); Herdr's detection can lag, which was not measured for pi. A tagging owner has no such residual. Two new panes (untagged owner), none, or an unreadable layout grant nothing (`then.pane` is `null`; the card says a pane opened in Herdr).

A grant never reaches a pane that runs an agent or carries `sb_role`, and ends the moment its pane does either: the next key is refused (409 `pane_closed`), the mirror reads the pane again with every frame and sends none once it is a pi session or a tower, and the grant is dropped with its reader.

`POST /api/panes/<grant>/mirror` and `/keys` mirror it (a "bare" reader with no session behind it) and key into it (the pad's keys, chords, typed text, and paste under the same rate and the live-mirror precondition, without the pi session's guards, probe, or confirms), for the boss's page and a paired device as for a session's terminal keys; a `hereOnly` choice stays refused for a paired device. Not opened: a read-only dialog (a `secret_drop`, several dialogs at once, one too long) keeps its **Show terminal** link and opens nothing by itself, and a "not confirmed" or "another answer is on its way" outcome offers **Check again** in the panel, which a terminal view would hide.

- **One tap for a prompt.** When the choice put a shell command in the session's prompt (robot_hand places it as `! <command>`), the server keeps a one-tap grant for that answer (the answer id, the session, a random nonce of its own, and the MAC of the line `! <command>`), and `then` says `run: true`. The card's 執行 sends its Enter with `run: <answer id>`.

  Only for that Enter does the server give the session's bridge the grant's nonce with the probe, and the bridge answers HMAC-SHA-256(nonce, its prompt line) for a `command` draft (an Enter with no `run` carries no nonce, so no MAC of the draft is ever made for it; the draft itself never leaves, but a listener on the local intercom broker that sees both the nonce and the MAC of that one Enter could still test guesses for a short command). Only when the MAC equals the command's does the Enter pass the `command` confirm.

  **A `run` Enter never sends a line that is not that command:** a prompt that was edited, emptied, or turned into text or an ending command is refused (`run_changed`, nothing sent) wherever the editor was read; the one case that asks the confirm instead is a `command` line from a bridge that sends no MAC (an older one). An ending command (/reload, /quit …) and an unreadable editor still ask, whatever the MAC. **One tap covers only `! ` lines without completable tokens.**

  A command with a token pi's completion menu can open on (a `/` path or pi command, `~`, `@`, `#`, a quote, a token starting with `.`, or a trailing space) gets no one tap: a menu can be open with the line unchanged, and for a `/` token Enter then submits the menu's pick.

  The residual: after Tab on a plain word (`ls foo`), which no rule can tell from a command word, the menu can be open; a one-tap Enter then fills in the pick and runs nothing, the grant is spent, the card closes as if the command ran, and the changed line waits in the prompt. pi does not tell extensions whether its menu is open, so the probe cannot see it. Its Enter keeps the confirm, and `then` has no `run`.

  A grant answers once, whatever it answers, belongs to its session, and expires after 2 minutes; a changed line, another session's or an unknown/replayed answer id, and a stale grant are refused with `run_changed`, `run_unknown`, `run_expired` (said in the page's words), and the next Enter, which carries no `run`, asks the usual confirm. Only a pane answer, a choice with no `next`, or an answer the owner did not accept leaves no grant. Only MACs are kept or logged.

</details>

#### Questions waiting on you

Every open question to the boss is recorded, so he can see who waits on him and where ([spec](specs/2026-11-28-boss-asks.md); boss 2026-11-28). The sb server keeps each as an Ask in its own slot's folder (`<state>/asks/` for the default Herdr, `<state>/servers/<hash>/asks/` for another, so no two Herdr servers write one store), one file per Ask written by rename, kept across restarts. `call_tower`'s boss question opens a blocking Ask: the first valid answer wins, whether the boss gives it in the pane, on this computer's page or on a paired phone (the session's dialog panel, or `POST api/asks/<id>/answer`), and the others close; a late answer gets 409 naming where it was answered, and a resent answer id replays the first result. Escape, a stopped turn, or auto mode closes the Ask, and when an answer had already won there, that answer is the result; once the Ask is open, an answer or close with no reply is sent again with the same id, and an Ask whose tool call ended is closed even while its asker stays on the net. The questions sb only sees are mirrored as Asks without taking them from their owners: the open wait cards of the towers' memory, the head tower's included, the cards a teammate's wait put on the boss's list, and units that wait on `ask_user_question` or `ask_user`. A mirror closes when its owner drops it or its asker leaves the net. Each Ask is bound once to the todo it blocks: an explicit `boss.item` or `item`, else for a subagent its launcher's todo bound to its run while that binding names the todo's owner, else the asker's todo in progress.

A unit's plate shows a gold pill with its count of open Asks (a wait card's on its raiser, a teammate's on the tower), and the head and workspace pages list only questions not already shown there as wait cards (Q3 · decision · subject · asker · where · 7m); a tap opens its card, else the asker's comms, and **Terminal** opens the asker's pane. In pi, `/boss asks` prints all open questions, this session's and its subagents' first, with the todo each blocks (or says the server did not answer), and every session in a pane answers `straw-boss:ask-rows:v1` on `pi.events` for pi-todo-ledger, which can draw a row under the todo it blocks or in a group of its own; rows the server has not confirmed for 45 seconds are dropped.

#### Notices

Notices are read once opened: they have no Later, and closing one does not put it back in the queue. They wait apart from what needs you, under the header's **Notices N** button: it opens a list of the finished or failed units, each with its base and last line; a row goes to the unit's comms and clears it, and **Clear all** clears every one (questions stay, to be answered).

<details>
<summary>Details</summary>

A finished unit whose pane has closed, and a subagent whose run pi-herdr-agents recorded done (`phase: "done"` in its `subagent-activity` file, even while its pane still runs pi), clears itself from the list after its sound and reminder: its parent has the result. The map still shows a finished subagent for ten minutes.

</details>

#### Enlarge

An alert dialog's ⤢ turns the dialog dock into one wide panel in the middle of the window, for a long question; ⤡ puts it back. The choice is kept per browser.

<details>
<summary>Details</summary>

An alert dialog's ⤢ beside its × turns the dialog dock into one wide panel in the middle of the window (at most 880 px wide, nearly the window's height), for a long question; ⤡ puts it back. The choice is kept per browser (`sb.dialog-wide`), so the next dialog opens the same size. A phone has no Enlarge: its dialogs already take the width. Three keys drive the dialogs: **Space** opens the next alert, as the header's alert button does, **F** presses the top dialog's ⤢ or ⤡, and **Escape** closes the top dialog. The page leaves a key alone while you type (an input, the composer and its `/` menu, a terminal's key sink), with Ctrl, Alt, or ⌘ held, while an input method composes, or while a confirmation, the image viewer, or a popover is open; Space on an answer option, which selects or toggles it, or on a button or link you moved the focus to with the keyboard, keeps its own activation.

A button or link the mouse left focused (the logo after a click) does not hold Space: it still opens the next alert. A key that did nothing (Space with nothing queued, F with no dialog) is not taken, so the page scrolls as usual.

</details>

### What a unit's page shows

#### Documents

A session that shows documents with pi-better-show lists them in its dossier under **Documents**, and a click opens one as a tile beside the current view. An HTML document runs in a sandboxed frame without scripts; a text document renders read only.

<details>
<summary>Details</summary>

A session that shows documents with [pi-better-show](https://www.npmjs.com/package/pi-better-show) 0.1.0 or newer (`show_doc`, or a Mini SDD spec that opens on its own) lists them in its dossier under **Documents** within 2 s, and a parchment badge on a unit's token counts those still on screen in its terminal (a tower lists them only in its dossier). On that session's comms a document that arrives opens as a tile beside the log without taking focus, unless four tiles are open already (it never pushes out one you opened); anywhere else (the map, a base, another session) only the badge changes, and a page that opens on a session with documents opens none. Straw Boss still lists documents from the archived pi-herdr-doc-review; only pi-better-show delivers interactive Markdown block answers to the owner.

The GUI bundles pi-better-show 0.11.0 for Markdown blocks.
In a multi-question `form`, you can revise answers locally until you click **Send all answers**.
If a selected value differs from its label, sb shows the outgoing text for confirmation before sending it.
In a standalone `options` block, **Choose and send** sends that choice immediately, without a confirmation step.

A click in the dossier opens one, and so does **open beside** on a `show_doc` card while its document is listed (an older card stays text). An HTML document is a frame sandboxed without scripts: the page's attribute and the server's policy both leave it an opaque origin, so it runs no script, cannot read the API or the cookie, and loads only images, stylesheets, and fonts from its own directory. Its links open in a new tab, and a form with `action="cgi-bin:pi-answer"` answers the session exactly as a Chawan submission does (the owner delivers it): each page view can send once, so **Back** and submit says "Already sent" and **Reload** sends again.

Answers travel in the URL of a GET, as in Chawan, and stay in the browser's history: keep secrets out of document forms. **Open in a new tab** shows the same sandboxed page. A text document renders read only, as markdown for `.md` and as plain text otherwise. When the owner reports a new revision a tile that shows reloads, and a hidden one (another tab of tiles) says so and loads when it shows; a document closed in its session, or a session that ended, leaves its tile saying it is no longer listed.

A session lists at most 32 documents; a list too large for the dialog channel is dropped (the dossier says to read them in the terminal), and documents never hold back its dialogs.

</details>

#### Files

A file pasted, dropped, or picked with **+** in a composer is posted as its bytes to `sessions/<key>/upload`, under the same origin and CSRF checks as typed input (a paired phone too), at most 20 MB. The server stores it under `pi-straw-boss-uploads` in the temp directory (folder 700, file 600) with a cleaned name, and the page puts the path into the message where the cursor is, the way a picture pasted into pi's terminal lands as a temp file path; the session reads it with its own tools. Text pastes as text.

#### Reminders and sounds

Two switches on the settings page (This device), each a labelled button that says On or Off, kept per browser in `localStorage`: Remind (on by default) and Sound (off by default, so a page that opens makes no noise; Sound is in fact two switches, Sound effects and Background sound, described in the next entry). They act on the alerts a snapshot raises: a unit that turned to waiting on an answer, to error, or that finished.

<details>
<summary>Details</summary>

Reminders are system notifications (a question's may beep; a failure's or a finish's is silent, a quiet notice), raised only while the page is hidden or unfocused, one per alert, tagged by unit, and a click brings the page forward on that unit; a focused page already shows the alert queue. A first press on Remind asks the browser's permission; until it is granted the switch shows amber, red when the browser blocks it. A sound effect is only for what waits on you (boss, 2026-11-24): a batch rings one question clip when it holds a question, a pending dialog, or a trust prompt, and a finish or a failure plays none (its system notification stays silent and its notice stays on the page); the clip is `marimba.mp3`, a marimba note from Casper's sound effects (not MIT; NOTICE.md), bundled as a hashed MP3 file and fetched when it first plays. The supply board makes no sound.

Sound has a volume from 0 to 100 (60 by default, kept in `localStorage` as `sb.volume`) and a Try button under it; each change plays the question clip. The device's preferences live in one store; another tab's Sound switch or Volume applies to the open page at once. The clips play through Web Audio at the volume squared (loudness follows the square, and an iPhone ignores an audio element's `volume`). Both follow every snapshot, a hidden page's included, through their own record of what was heard: the alert queue's record moves only while the page is shown, so it still queues what arrived while hidden. What was already waiting when the page opened raises neither.

</details>

#### Sound effects and background sound

The settings page's one Sound switch and Volume became two, each with its own switch and volume under *This device*: **Sound effects** (the cues of events: the question clip of Standard and of a theme, the chime for new link notices that need you, Zen's bowl and knock) and **Background sound** (what plays under the page: Zen's music, Raven's rain and thunder, and Storybook's birds by day or crickets by night on the map and head page). Both are off by default. Storybook's question cue is a single kalimba note; Zen's corner menu and its palette carry both too (a switch and two volume steps each).

<details>
<summary>Details</summary>

A volume is 0 to 100 (60 by default) and reaches the page's audio core as the square, as a gain for its class only; each switch is checked by the sources of its class only, so Effects off silences the cues and leaves the rain, and Background off silences the rain, the thunder, and the music and leaves the cues. Sound effects has a Try button and plays the question clip when it is turned on or its volume is released; Background has no sample, because what it plays is already audible.

The old `sb.sound` and `sb.volume` are read as the start of both classes while a class has nothing stored of its own (the old on is both on at the old volume, the old off is both off) and are never written, so an older page on the same browser keeps reading its own.

</details>

#### Images

A user message's or tool result's images (png, jpeg, gif, or webp, as pi stores them in the session file) show as thumbnails in the chat: under the message, or under the tool's card whether it is open or closed. The page loads each from `api/image/<key>/<entry id>/<n>`, which reads that one entry and answers with the image's bytes, cached for a day since an entry never changes; the history itself carries only the count. A thumbnail opens the lightbox: the image fitted to the screen, its own size on a tap, ← → or the arrows for the other images of the same message, and Escape, ×, or a tap beside it to close.

#### Queued messages

```mermaid
flowchart TD
    t["You type while the agent works"] --> q["pi's queue:<br/>steer or follow-up"]
    q --> b["Dimmed bubbles under the chat"]
    b --> e["Edit: take the whole queue<br/>back into the composer"]
    q --> n["A turn takes them"]
```

What is typed while the agent works waits in pi's queue: a steer reaches the agent at its next turn, a follow-up when the run ends. The session view shows them as dimmed bubbles under the chat until a turn takes them, and **Edit** takes the whole queue back into the composer. Everything below is how the take-back stays safe.

<details>
<summary>Details</summary>

What is typed while the agent works waits in pi's queue: a steer reaches the agent at its next turn, a follow-up when the run ends. The session view shows them under the chat as dimmed bubbles, labelled steer or follow-up, until a turn takes them. pi tells extensions only whether messages wait, so each session's dialog bridge keeps what it saw arrive and drops one when its user message starts (the one with the same text, else the oldest); a queue pi emptied another way (Esc, its dequeue key) clears at the bridge's next check, within 2 s.

The bridge relays the five oldest, each cut to 200 characters, with its dialogs. Each queued row shows at most three lines, cut with an ellipsis; a row the clamp cuts opens to its full text on a click, Enter or Space, and closes again. **Edit** (one button under the queue, with a hint that all queued messages come back as one text and one already delivered cannot be recalled) takes the whole queue back into the composer.

It is pi's own dequeue key (`app.message.dequeue`): Alt+Up, but Alt+Q where pi uses its Windows keybindings (Windows, and Linux under WSL), or what the user's `keybindings.json` binds it to. pi lets an extension read its live keybindings but not run the action, so the session's bridge, which runs inside pi, names the key: the first of pi's live bindings for it that the server will press (one Alt or Ctrl chord, never Ctrl+C, Ctrl+D, or Ctrl+Z); where the live manager lacks the id, `<agent dir>/keybindings.json` read as pi reads it, with an invalid value dropped whole, else the platform's default. The server checks it against the same list and sends it.

The key clears every queue and puts the steering messages, then the follow-ups, joined by a blank line, in front of whatever pi's editor held. The page makes an id for each take-back (kept in the tab's `sessionStorage` until an answer settles it) and posts it to `POST …/sessions/<key>/dequeue` (from this computer's page and from a paired device alike, with no mirror, as typing needs none).

The server asks the session's bridge first (is anything queued, what does the editor hold, what does the bridge's own mirror say is queued), sends that key to the pane only when something is (after looking at the pane once more, so a session that changed meanwhile gets no key), then asks again (it waits up to 1.5 s for the queue to be gone, reads the editor, checks that what stands in front of the draft is exactly the mirror's messages, steering ones first, then follow-ups, puts the draft back, and hands over only the messages).

The terminal's draft never leaves the session: anything that is not exactly the mirror's messages in front of the draft (text typed in the terminal between begin and the key, a message pi expanded such as a `/template` or `/skill:`, an extension that rewrote it) is refused as `changed`, and the messages stay in pi's editor with the draft. pi's own restore forgets the content of a pasted block in the draft (only its marker stays); then the bridge sets the editor to the messages and the whole draft, the paste's content back in place.

The hub tells `finish` its deadline (2.5 s from the request, this machine's clock) and waits 4 s; past the deadline minus 0.3 s the bridge clears nothing, so the messages stay in pi's editor and the answer is `not_cleared`. The messages handed over stay kept in the bridge for ten minutes under the take-back's id: the same id asked again (the answer was lost: the page left, the network dropped, the page reloaded) gets them without a key, so pressing Edit again fetches them.

The page puts the reply in front of what its box holds, or, when its composer is gone, in front of the session's stored draft (with a note for the composer that comes back), so nothing depends on a composer being mounted; pi's editor keeps its own draft and no longer holds the messages, so sending from the page does not duplicate them.

An empty queue sends no key (`{empty: true}`, "nothing is queued any more"), a queue delivered between the check and the key gives the same answer, and a press while a dialog waits is refused like any key but Escape, and from a paired device while a `link_request` is open (403 `local_only`, checked again right before the key).

Refusals that leave the messages in pi's editor say so: pi's dequeue key is bound only to keys the page will not send (`no_key`, nothing sent), pi did not take its queue back (the message names the key that went, which may not be its dequeue key; an older bridge names none, and the server then sends its platform's default), the editor changed meanwhile, the text is longer than 12,000 bytes, the editor could not be cleared (nothing is handed over while it would stay in the editor too), or the take-back timed out after the key went (`stale`). A bridge without `pull` (an older pi-straw-boss in that session) does not answer, and the page says it is unsure. The rows the user opened are remembered per session and per row (the nth of identical rows counts apart).

</details>

#### Monitors

A session's background monitors from [pi-todo-monitor](https://www.npmjs.com/package/pi-todo-monitor) or [pi-loop-monitor](https://www.npmjs.com/package/pi-loop-monitor) (`MonitorCreate`) show under its todos: folded to how many run and how many failed, with the newest running one's last output line; unfolded to each monitor (newest first, running ones before ended ones, six at most) with its description or command, its state (running, finished, failed, no output and stopped, or stopped), its exit code, its line count, and its last line. Each session's dialog bridge follows the installed monitor's events on the session's bus (`monitor:started`, `monitor:output` relayed at most once every 2 s, `monitor:finished`), strips terminal escapes and control characters, cuts text to 160 characters, and relays the list with its dialogs; an ended monitor stays on the list for 15 minutes.

<details>
<summary>Details</summary>

The list is read-only. To stop a monitor, use `MonitorStop` in its own session. A monitor that fails (exit code other than 0) or goes quiet (stopped by its inactivity timeout) raises an error notice of its own, apart from its unit's state (it goes under Notices, not the header's alert): its dialog names the monitor, and Open comms, its chat, its terminal, and a reminder's click all go to the unit. A monitor that finishes or is stopped raises nothing. The alert leaves the queue when the session stops listing the monitor.

</details>

#### Commanding

A unit that is itself idle while a subagent of it is working, waiting, or commanding, or while one of its monitors runs, shows a mark of its own, **commanding** (zh-TW 指揮中), instead of idle. Its own state wins: working and waiting stay as they are, and finished subagents count for nothing. This holds for a main agent, a chatter, a tower, or any unit that has subagents or monitors, in the tower's dashboard and in the browser view (the server decides; a monitor also keeps the note "watching a monitor", in red).

<details>
<summary>Details</summary>

It has its own colour (violet), glyph (`◈`, a diamond) and a breathing glow on the unit's plate on the map, in the dossier, on the squad's tokens, on the comms head, and on the HUD's Commanding figure (still under `prefers-reduced-motion` and after the page has rested), and a line in the legend. A base or squad that holds a commanding unit rolls it up as working (its subagents work anyway; a unit that only watches a monitor makes its base working); the HUD and the tally count each mark on its own, so Working does not include Commanding.

The alert queue treats commanding like working: it raises nothing. A subagent whose run pi-herdr-agents recorded done but whose pi is still alive with a running monitor has not finished: it is not `ended`, so it shows as commanding (note: watching a monitor) instead of finished, has no Dismiss button, is left out of Dismiss finished (the server refuses to dismiss it too), and raises no finished notice. When the monitor stops and pi is idle it is finished again.

The same holds for any unit, subagent or not, whose pi is alive: marked done by Herdr while a monitor runs, it shows as commanding, not done, and raises no finished notice or done sound until the monitor stops. The tower's own TUI dashboard has no monitor data (monitors reach only the session that hosts the GUI), so its glyph for such a unit is unchanged.

</details>

#### Todos

A session that keeps a todo list with [pi-todo-ledger](https://github.com/wayne930242/pi-todo-ledger) or [@juicesharp/rpiv-todo](https://www.npmjs.com/package/@juicesharp/rpiv-todo) shows it above its composer: folded to `Todos done/total` and the task in progress, unfolded to every task (○ waiting, ◐ in progress, ✓ done; deleted ones are left out). The server reads it from the session file, as it reads the history: the newest valid `todo/v1` checkpoint on the current branch with up to 31 subsequent `todo/delta-v1` changes applied in order (it wins over any rpiv-todo record, and an invalid one is skipped), else the newest `rpiv-todo-state` entry, else the details of the newest `todo` result (sessions from before those entries), sent with the history's first page, with every reset, and with each change that adds a snapshot. Terminal mode hides it, since pi's own widget shows it there.

### Closing, opening, and trust

#### Closing

```mermaid
flowchart TD
    q["Quit on a unit, squad, or base"] --> a["Asks first"]
    a --> b["Each agent's bridge is asked<br/>to quit, pane kept"]
    b --> r{"Any refusal<br/>or silence?"}
    r -->|"yes"| k["Nothing closes"]
    r -->|"no"| c["The tab or workspace closes"]
```

**Quit** on a unit, squad, or base asks first, then asks each session's own bridge to quit, as `/boss close` does. One refusal or silence closes nothing; only when every agent has gone does the tab or workspace close. A finished subagent has **Dismiss** instead.

<details>
<summary>Details</summary>

**Quit** on the map, on a base, a squad, or a unit (not a subagent: its launcher closes it), and **Quit tower** under a base's name for its tower alone, asks first. × only closes dialogs. Quit is also in a unit's own comms header, desktop and phone alike: the same button as the map's for that unit (a tower's is Quit tower), shown only where the map shows one (not for a subagent, a finished subagent's Dismiss, or a unit the page cannot control), with the same confirmation, request, and refusals; cancelling or a refusal stays in the comms, and a quit that went returns to the unit's base.

Then it posts `close/all` for a base (a base's Quit is checked first as `/boss close all` is, and refuses with every reason while anything running would be lost), `close/tab`, or `close/unit`. Closing is each session's own: the server asks the session's bridge to quit it as `/boss close` does (pi's `shutdown`, reason `quit`, so its tokens clear and a tower's quit demotes the mains).

The tower the sb server runs (the tower service) has no pi and no bridge to ask: its **Quit tower** posts the same `close/unit`, and the server ends the service as `close-tower` does (its standing pane closes, never its tab: a split of the boss's there stays, the panes of its ally runs close with their runs, and Herdr closes the tab once no pane is left; the tokens go with `sb_tower_quit=<members>`, the base's mains become chatters); a squad or a base is closed without asking that identity or the pi of a run in the service's pane (a boss conversation or an event run), and the service ends with the tab or the workspace (a run's pi that is working still refuses a base's Quit).

A session that does not answer is told so in the dialog, with the hint that it may run an older pi-straw-boss (`/reload` it). A unit then closes its own pane from a detached process once pi has exited. Before it quits, the session marks its pane with the token `sb_closing` (a 10 minute TTL, never cleared by the session): it leaves intercom while pi is still shutting down, and a pane Herdr still lists as a pi with no session would show for those seconds as an unjoined pi that finished, a green card under "outside the net", so the net leaves a pane with the token out and the closed main goes from its tab to nothing.

For a squad or a base every agent of the net in it (mains, chatters, and the base's tower) is asked with its pane kept; one refusal or silence closes nothing, an agent still running after 30 s keeps the squad or base open, and otherwise the tab or workspace closes with what is left in it (shells, subagents).

A finished subagent has **Dismiss** instead of Quit (it hides it from every page until it leaves the net), and **Dismiss finished (n)**, in the location bar under the HUD, hides every finished subagent on the net at once through the same path (the button shows only while one exists, on this computer's page and a paired device's alike). It takes an ally box's finished subagents too, each by its own key as that row's Dismiss does (the server's `all` never reaches a box, which would hide every team's finished units there), and counts only those of a live box that lists `dismiss`; the phone's left pane has it as well, at the bottom directly above Back to the map, where a thumb reaches both. A page that was showing what it closed goes up to what is left: from a closed base to the map, from a closed squad's or unit's comms to its base.

</details>

#### Opening agents

```mermaid
flowchart LR
    f["Pick a folder"] --> c["create"] --> s["start"] --> j["join"] --> d["deliver"]
```

**+ New base** opens a Herdr workspace in a folder you pick, with one chatter and no tower; **+ Chatter** and **+ Main** open one more agent in a new tab. The page shows the opening's steps (create, start, join, and deliver when there is a first message), and the server enforces the same rules as the commands do.

<details>
<summary>Details</summary>

**+ New base**, the last card on the map, opens a Herdr workspace in a folder you pick with one chatter in its first tab and no tower: a base is never empty, and a failed open closes the workspace again. A base without a tower takes only chatters: **+ Chatter** on the base opens one in a new tab in a picked folder, and on a squad splits one into that squad's tab, in the folder of its main (or its first pane). Its tower opens by the rules of the tower, never from the page.

A base with a tower takes only mains: **+ Main** opens one in a new tab in a picked folder, and it promotes itself as soon as it joins; the tower's own comms carry the same **+ Main** in their header (on a phone and a desktop alike), which opens that tile for the tower's base and goes to the new main's comms. Each form takes an optional first message, typed into the new agent once it has joined.

The folder is picked in Finder-style columns: shortcuts for home, Desktop, Documents, and the folders the open bases work in; a column for each level of the selected folder, with the arrow keys moving between them (up and down in a column, left and right between columns, Enter to choose); a breadcrumb with back and forward; and **New folder**, which makes a folder inside the selected one (a plain visible name, no separator, no leading dot, none of the characters Windows refuses; one that exists is just selected) and selects it. The selected folder's real path is always shown, and the base's name defaults to the folder's own name until it is typed over.

While a unit opens, the tile shows a deploy panel in place of the form: the server reports the steps of the opening (create, start, join, and deliver when there is a first message) at `open/progress` under an id the page sends with the open, the page polls it twice a second, the running step's clock ticks, and a finished open flashes "unit ready" (in silence: a finish plays no clip) before the page goes to the new unit; a failure names the step it failed at and the server's reason, and **Back to the form** returns to the form as it was.

The server enforces the same rules (a base counts as having a tower while its tower session is live), keeps the picker inside home and out of hidden folders (a dot hides one everywhere; on Windows also the Hidden or System file attribute, which a fresh profile puts on AppData and the old compatibility junctions such as Application Data, Cookies, My Documents, and the localised Start Menu: they are not listed, not pickable, not made into, and not reached through a path that passes one; the attributes of a listed folder are read with one `cmd.exe` call (`dir /a:h` and `/a:s`) and kept for 10 s, and when the folder cannot be read the request fails with its reason instead of listing on a guess), runs one opening at a time (one lock for the whole server process, so a GUI that stops and starts inside it, or a token rotation, does not let a retry run beside the open still in its join: the retry is told 429 `busy`), and closes what it created when an opening fails.

An `open/base` that carries a `deploy` id is recorded (the workspace, tab and pane it made, its folder and label, and where the first message stands; the last 64 ids) as soon as the workspace exists, so the id outlives a server restart: a repeat with the same id finds that workspace and answers with it, waiting for its pi to join if it has not, and makes no second workspace for the folder.

Herdr reuses the ids of closed workspaces, so a record counts only while its workspace is open, its recorded pane is still there and runs in the recorded folder, and the repeat names the same folder. A pane that reports no folder (Herdr's `cwd` is optional, and a Windows pane may report none just after the start) counts only when the recorded workspace id, pane id, and the workspace's label all still match; anything weaker drops the record, since a wrong workspace is worse than a duplicate. A folder that is reported and differs makes the record stale. A dropped record makes the repeat a new open (every `open/base` with an id also forgets the records whose workspace is gone).

The first message is kept per id as `none` (the open had none), `pending` (never attempted), `sending` (set just before the call types it) and `sent`. A repeat types it only from `none` or `pending`, which is the case when the server restarted during the join; from `sending` or `sent` it never types again. The reply of an `open/base` that had a message, and a repeat's reply, carries `delivery`: `sent` (typed by this call, or by an earlier one that finished), `unknown` (an earlier one began to type it and the server cannot tell whether it arrived), or `not_sent` (the earlier one had a message that was never typed and this call carries none); `open/progress` carries the same `delivery` once the open is finished, and a repeat's `deliver` step is done in every case, so a finished open never shows a pending step.

A first message that did not arrive (502 `prompt_failed`, or 503 `unavailable` for a server that cannot type) leaves the workspace and its joined pi, and keeps the id, so a repeat finds it and makes no second base; an open that throws before its first message is typed (the pi never joined, or a record could not be written) closes the workspace and frees the id. A repeat whose own pi does not join fails at `join` (502 `open_failed`) and leaves the workspace and the record, since it made neither: the next repeat waits again.

A record that cannot be written, when the workspace is made or when the message goes to be typed, fails the open with the fixed reason "The opening could not be recorded, so it was not kept." (at `create` or at `deliver`; the cause and its path go to `server.log` as `opening-record-failed`, never to the reply), and an open that made the workspace closes it before anything is typed, rather than leaving a retry to make a second one; a repeat that fails so leaves the workspace and the record, which it did not make.

The wait for the new pi to join is 60 s by default; `open/base` takes an optional `joinWaitMs` (a whole number of milliseconds, 10000 to 300000; anything else is refused 400 `bad_request` before anything is made) for a slow computer such as a Windows one, and a pi that has not joined within it fails the open at the `join` step (502 `open_failed`, naming the seconds waited). Time a trust question is open does not count against it, as before. `open/member` and `open/main` keep the 60 s.

</details>

#### Project trust

A pi started in a folder with project resources (`.pi/settings.json`, `mcp.json`, `extensions`, `skills`, `prompts`, `themes`, `SYSTEM.md`, `APPEND_SYSTEM.md`, or `.agents/skills` in the folder or an ancestor) stops at pi's own "Trust project folder?" before it loads anything of the folder, and that prompt is drawn only in the pane's terminal. Straw Boss registers a `project_trust` handler in every pi in Herdr (subagents too) that asks the running GUI as well, so a person who uses only the GUI sees an alert instead of an opening that hangs. With no GUI it answers `undecided` and pi asks as before.

<details>
<summary>Details</summary>

- *When it asks.* The handler answers `undecided` at once, leaving pi's own order intact (a `--approve` or `--no-approve` override, then the saved decision in `trust.json`, then `defaultProjectTrust`), unless: pi runs in its TUI on a terminal; this is the process's first runtime (a `/new`, `/resume`, or `/fork` into another folder is pi's own prompt); no decision is saved for the folder or a parent (a `trust.json` that cannot be read counts as a decision: pi reports it); `defaultProjectTrust` is `ask`; and a GUI that reads trust requests runs for this Herdr (`gui.json` carries `trust: 1`, names this Herdr's socket, is not stopped, and answers within 1 s).

  The page only gets the token after the recorded server is shown to be the process that runs: its pid is alive and its start time is the recorded one. On macOS and Linux that is `ps`, at once. On Windows the start time is a CIM read of 3.5 to 5 s on a cold cache, so a new pi may wait up to 6 s before the question reaches the GUI (the read starts when pi loads, if `gui.json` names a live server that reads trust requests, so it is mostly under way by then; a start time not in within 6 s is unknown and nothing is sent, and pi asks in the terminal). A `gui.json` that names a dead pid, a stopped server, or none costs no wait and no PowerShell start.
- *The channel.* The pi has not joined the net yet, so it talks to the server through files in `<state>/trust/` (mode 700, files 600): its request `<id>.json` (its process, pane, role, the folder, what trusting would load, and a digest over the folder and those findings), the server's `<id>.answer.json`, and the pi's `<id>.result.json` (which side answered), all written by rename. On Windows the folder must lie inside the user's profile (see [Windows](#windows)); elsewhere pi asks in its terminal. The server lists a request only while its Herdr is its own, its process lives, and Herdr lists its pane; a request whose process ended is removed. A file that is a link, someone else's, too large, or whose digest does not match its findings is not read.
- *The race.* pi's startup prompt cannot be dismissed once drawn, so the terminal prints three lines (the folder, "The question is in the Straw Boss window.", "Press any key to answer here instead.") and reads one key. A GUI answer is returned to pi as the decision (pi's prompt never shows); a key hands over to pi's own prompt with all its options, and the alert closes as answered in the terminal; no server answering for 15 s hands over the same way. A `SIGINT` or `SIGTERM` while waiting removes the request. Nothing times out: an agent should not trust or distrust a folder because nobody looked.
- *The alert.* One per folder and digest, however many agents wait on it, ranked as a question (it counts in the HUD, Space opens it, and the reminder and sound are the waiting ones). It names the folder and where the agents run, says that trusting loads the folder's settings, extensions, skills, prompts, themes, and MCP servers and installs the packages its settings name (extensions and MCP servers run as programs on this computer), lists what the folder holds (folded past five items), and offers **Trust** (saved for the folder in `trust.json`), **Trust this time**, and **Don't trust** (this process only, so the next agent asks again). pi's "trust the parent folder" stays in the terminal.
- *Who may answer.* `POST /<token>/api/trust/answer {id, digest, choice, answerId}` under the page's usual checks (origin, `Sec-Fetch-Site`, CSRF, 64 KB): this computer's page, and a paired device on the remote listener as for a relayed confirm; a Straw Link peer never. The answer must carry the request's digest, so it is for exactly what was shown; nothing from the page is a path. One answer is taken per request (`busy` for another; the same answer sent again hears its outcome), written to every request of the folder and digest, and the reply is `accepted` (a pi took it), `stale` (the terminal or the end of the pi came first), or `unknown` (no result in 5 s; Check again looks again).
- *Openings.* A new pi that waits on the question has not joined, so every wait for a new pi (the page's opens, `boss_open_main`, a tower's start) stops counting while its pane has a request, and fails after ten minutes of it with "No trust decision for <folder> within 10 minutes", closing what it created. The deploy panel gets a **trust** step between start and join that holds the same three choices inline; that page's alert queue then does not open a second dialog for it, while a paired device or another tab still gets the alert, and the panel's 120 s give-up does not count that time.
- *Desk mode and the team profile.* Nothing more is needed: the desk window is this computer's page, and every pane on the desk stack runs the handler. Leave `defaultProjectTrust` at `ask`, so the person is asked once per new folder and **Trust** remembers it (`always` would load any cloned repository's extensions with no question; `never` would drop a team repository's own `.agents/skills`).

</details>

### Serving the page

#### The server

The server runs in one session at a time, the one that opened it or a survivor that took it over (see One server per machine), on `127.0.0.1` with two random free ports: the local listener, for this computer's browser, and the remote listener, the only target `tailscale serve` is pointed at. Which request is local is decided by the listener it arrived on, not by what it says about itself: a request on the remote listener is remote whatever its `Host` or headers say, and the local listener lets in only a request with `Host: 127.0.0.1:<port>` and none of the forwarding headers `tailscale serve` adds (`X-Forwarded-*`, `Tailscale-*`, `Forwarded`, `Via`), and refuses the rest with 403 (a second guard).

<details>
<summary>Details</summary>

Both listeners run the same handler. Every URL starts with a random token (`http://127.0.0.1:<port>/<token>/`); a request without it or with another `Host` header is refused with 403, so other local pages cannot read the net. The only writes are POSTs under `/<token>/api/sessions/<key>/`: `input`; `keys`, which takes one key pad key from a page that shows that terminal live, or Stop's Escape; `commands`, which asks the session's bridge for the commands that match a typed `/name` and calls no Herdr method; `answer`, which carries a dialog's answer to its owner and sends no key; and `mirror`, which shows the pane's screen on the page's own stream. Only this computer's page may also send (403 from a paired device) `server/stop`, `remote/pair` (a new one-time pairing code: pairing is the desktop's), `remote/on`, `remote/off`, `remote/devices`, `remote/unpair`, `remote/unpair-all`, and `/<token>/api/dismiss` (one finished subagent, or `all`). Each needs the page's own `Origin`, `Sec-Fetch-Site: same-origin` when sent, a JSON body of at most 64 KB, and the CSRF secret written into the page; for `input`, `keys`, and `answer` the server also asks Herdr right then that the pane still runs pi on that session's file (a mirror checks it before its first read and every 2 s, and starts afresh when the session moved to another pane).

Typed text is never logged. The page is a built static bundle; any route answers the same page, which carries a `<base href>` so it loads from any depth. The stream (`/<token>/events`) names itself first (`hello`, a random id the page attaches terminal mirrors to; a server that has not read the net yet names it after its first reading), and sends a full snapshot on connect. By default, changes also arrive as full snapshots. A page that opens `events?delta=1` receives a change as `event: delta` with `[from, to, text]` (UTF-16 offsets) when that is smaller. The stream sends a `ping` every 15 s and a `problem` event when Herdr or intercom cannot be read; the first good read after a failure sends a full snapshot. `events?watch=<session key>` adds that session's history, and `events?watch=w:<workspace id>` the last line of each unit there.

`/<token>/api/history/<key>` and `/<token>/api/entry/<key>/<entry id>` page through a session and fetch one entry in full (capped at 1 MB). Documents are served by capability, a random 128-bit value the server gives each listed document, never by path: `/<token>/doc/<cap>/` is an HTML document (at most 2 MB) with each `cgi-bin:pi-answer` form pointed at a one-time nonce (30 minutes, bound to that document), `/<token>/doc/<cap>/<file>` an image, stylesheet, or font under the document's own directory (at most 8 MB, no `..`, no symlink out of it), `/<token>/doc/<cap>/answer/<nonce>` one form answer (at most 64 fields, 16 KB of query, 12 KB of answer, no control characters other than tab and line breaks), and `/<token>/api/doc/<cap>` a text document as JSON.

Only documents a session lists now are served. Every `/doc/` response carries a CSP `sandbox` without `allow-scripts` or `allow-same-origin`, and its sources name the server's origin (WebKit does not match `'self'` in a sandboxed document); the app may frame only its own pages and sends `Cross-Origin-Opener-Policy: same-origin`. The rewrite also drops a document's own `<base>`, referrer policy, and its buttons' `formaction`, `formmethod`, `formtarget`; that is a best effort on HTML text, and the sandbox and policy are what hold.

While a page listens the net is read every 2 s; with none it is still read every 10 s, so the timeline keeps what happened while a phone slept. The page is installable as an app: the bundle carries `manifest.webmanifest` (its `id`, `start_url`, and `scope` are `./`, so they resolve under the token path), PNG and SVG icons, and `apple-touch-icon.png`; the page's policy adds `manifest-src 'self'` and links the manifest with `crossorigin="use-credentials"`, so a paired device's cookie goes with it. There is no service worker: every page comes from the running server's own build.

</details>

#### Session files

The server gets each session file from the net, never from the browser. For ordinary sessions it reads a `.jsonl` under pi's sessions directory (`sessions/` in `PI_CODING_AGENT_DIR` or `~/.pi/agent`, symlinks resolved on both sides). A pane must be running pi and an intercom session's filename must carry its ID, so a reading during `/new` cannot pair the old session with the next file. The one exception to the directory rule is a workspace tower's automatic event run: the tower and its read-only run card can show the file in `tower-sessions/` that matches the workspace, run record and server-issued session ID.

<details>
<summary>Details</summary>

A file is indexed in 1 MB chunks from the first and last bytes of each line, and only the index stays in memory; entries are read by offset for the page being sent. Indexing, appends, and reads run one at a time in order, so entries pi writes during the first index wait for it, and a read never uses the index of a file that was replaced. A rewritten file or a branch move resets the page. A first page that cannot be read is tried again on the next net reading.

A unit that leaves the net stays readable for ten minutes, with a link to the pane's new session when there is one. A session file is opened without following a symlink at its last step (`O_NOFOLLOW`): a file swapped for a link after the net resolved its path is not read. Where the platform has no `O_NOFOLLOW` (Windows) the link is looked for just before the open, which leaves a short window between the look and the open; a process of the same user that can swap files in pi's sessions directory can use it to make the GUI show another `.jsonl` under that directory, and only the user and their paired devices read the result. For `tower-sessions/` the server checks the open file itself against the current record, including any seal made at exit. A watch stops reading when the check fails or the record expires, even within the ten minutes. A watch follows a change to another authorized file. Other sessions stored outside pi's folder (`--session-dir`, `PI_CODING_AGENT_SESSION_DIR`, or pi's `sessionDir` setting) show on the map but have no history and cannot be typed into.

</details>

#### Remote access

```mermaid
sequenceDiagram
    participant P as pi session
    participant S as sb server
    participant T as Tailscale
    participant M as Phone
    P->>S: /boss gui remote
    S->>T: tailscale serve entry (HTTPS 8443)
    S-->>P: QR and one-time link
    M->>S: scan, open the link
    S-->>M: device cookie, paired
```

`/boss gui remote` asks the sb server to put the GUI on your tailnet with one `tailscale serve` entry (HTTPS on port 8443, to the remote listener only, never Funnel). The session shows a QR in a pi overlay; a phone signed in to Tailscale as this machine's user scans it and gets a device cookie. Every remote request must also carry this machine's Tailscale identity.

<details>
<summary>Details</summary>

`/boss gui remote`, from any pi session, asks the sb server to put the GUI on your tailnet: it adds one `tailscale serve` entry, HTTPS on port 8443 proxying to the server's remote listener (never Funnel, and never the local port), and the session shows a QR code in a pi overlay, drawn here from the server's answer, so the QR and its one-time links never reach the server's log or the model's conversation. Scan it with a phone signed in to Tailscale as this machine's user (or, in an installed app, type the short code printed under the QR: see **The installed app's entry** below).

In the overlay, **c** copies a link and **o** opens one in this computer's browser (a session in a desk stack, `STRAW_BOSS_DESK=1`, has no **o** key and lists none: the shell shows the page itself); every QR, copy, and open is its own one-time link that works once, within ten minutes, and **Esc** or **q** closes it. While the overlay is open the session counts as waiting, so input from the browser is refused rather than lost in it. The settings page's Phone & devices section shows a fresh QR in the page too; it shows only on this computer's page (127.0.0.1), not on a paired device's, and not in a desk window ([Desk mode in the page](#browser-view)).

A paired device gets a session cookie (HttpOnly, Secure, SameSite=Strict, 90 days, scoped to the token path) and stays paired until the desktop unpairs it, the GUI gets a new token (a pairing belongs to the token: a restart keeps it, but a taken port, a missing or corrupt `gui-secrets.json`, or `/boss gui rotate` makes a new one and needs a new QR), this machine's Tailscale identity (host or login) changes, or 90 days pass without a use; every use renews it, and the response then sets the cookie again (the stored expiry moves at most once an hour).

The server keeps only the cookie's SHA-256, with the device's name (platform and browser, read from its User-Agent when it paired), when it paired and when it was last used, in `paired.json` (mode 600) beside `gui.json`; it survives remote off and on and a restart of the server, but a new GUI token unpairs every device, because their cookies are scoped to the old token's path and could not connect anyway; the identity and the wish to have remote on stay, the log says `devices-cleared`, and a phone scans a new QR code (see [One GUI per machine](#browser-view)).

Every remote request arrives on the remote listener and must also carry this machine's Tailscale user in `Tailscale-User-Login`, which `tailscale serve` sets, and the exact MagicDNS host. Secrets are entered only on a page of the local listener, so a proxy that dropped its forwarding headers, or a serve entry that still points at the local port, cannot turn a remote request into a local one. A document's own requests (`/<token>/doc/…`) need that identity and the document's capability but not the cookie, because Chrome withholds a SameSite=Strict cookie from a sandboxed frame's requests: on the tailnet, a device of the same Tailscale user that holds a document's link can read it and answer its form without pairing.

Port 8443 is taken only when it is free or already this server's, including an entry from before the remote listener that points at this server's local port: turning remote on (or the page's Turn on remote access) points it at the remote listener, and if Tailscale does not take the change, remote stays off with "tailscale serve did not take the entry as asked" and nothing is recorded, so a request through the old target is refused 403 by the local listener rather than served as local. An entry that points anywhere else is never touched.

Turning remote off, and starting a server that does not resume remote, remove the old-target entry; a server started with remote wanted on repoints it to the remote listener instead (the same "free or already ours" rule), and removes it only when it stays off. `/boss gui remote off` (or **Turn off remote access** in the Phone & devices section of this computer's settings page) removes only that entry (other serve entries are never touched), ends every remote stream, and forgets that remote was wanted; the paired devices stay paired.

`/boss gui stop` does not touch it (the entry points at the remote listener, which stops with the GUI), but the end of the server removes the entry for as long as the server is gone, and remote stays wanted: the next server that starts (from `/boss gui`, `cli.mjs up`, a restart, an upgrade, or a pi session's look) turns remote on again by itself, with the same safety checks and without the QR, and when it cannot (Tailscale down, 8443 taken) it says why in `cli.mjs status` (`remote.note`) and in the `remote_off` warning of `up`, and tries again at the next start.

**Unpair**: the Phone & devices section of this computer's settings page lists the paired devices (name, paired, last used) with Unpair for each and Unpair all, which end that device's open streams at once; a device list is never offered to a paired device. A paired device with terminal access is trusted like the boss's own keyboard: the page routes refuse it pairing, remote, Wi-Fi, and server management, and its composer and a new session's first message refuse the matching `/boss` commands (and `/boss gui view <mode>`) to prevent slips, but the key pad's terminal keys are not filtered, so it can type anything pi accepts, `!` shell commands included, and the key pad's Escape can dismiss any open dialog, all-`hereOnly` ones too; that is a refusal, never an approval.

A device whose Tailscale identity changed, which was unused for 90 days, or whose GUI token was replaced, needs a new QR (or, in an app, a new code). **Resuming checks the identity**: a new server turns remote on by itself only as the Tailscale identity (host and login) the devices were paired under, which paired.json remembers; as another one (another user or tailnet signed in) it stays off, removes any serve entry it finds, tells why (a warning), and leaves the wish and the old devices as they are, so the next start as the remembered identity turns it on again and tells the same again until then; turning remote on by hand as the new identity (`/boss gui remote`) is what voids the old devices.

A `paired.json` that cannot be written (a full disk, a directory without write permission) does not throw out of the request, and the change stays in effect in memory until the server stops (an unpaired device stays unpaired, remote off stays off), but it is reported: Unpair, Unpair all, Turn on and Turn off remote answer `500 save_failed` with the reason (the Phone & devices section shows it) and the session shows a warning, because after a restart the revoked device would be paired again or remote would come back. `access.saveError` holds the raw error. A legacy `paired.json` counts as wanted only while one of its sessions has not expired.

Remote off keeps `remote.json` when its entry still exists under another host name (the Tailscale identity changed), so a later off can remove it. It says why and changes nothing when Tailscale is missing, signed out, a tagged node, without MagicDNS, or 8443 serves something else. The layout works on a phone: no sideways scrolling, larger touch targets, safe-area insets, and the composer stays above the on-screen keyboard.

Since 0.26.0 a session on a phone takes the whole screen (‹ goes back to its base, **Info** opens its dossier full-screen, and a tower's dossier lists its base's squads and units on every screen since 0.26.1), its composer fixed at the bottom over the keyboard, and a tile opens over it the same way; the composer puts its box on top with **+** on Send's row, its note line taking no room while empty. While a finger holds or flings the comms log, nothing pulls it back to the newest entry. The net log folds away from its heading, and on a phone shows only its two newest entries.

To use it as an app, pair in the browser first and then add it to the home screen: iOS copies the browser's cookies into the app only once, at install, and after that the two keep separate cookies, so a pairing link (which opens in the browser) never reaches the app; the pairing code typed into the app's own entry does. On Android an app installed from Chrome shares Chrome's cookies, but launching it is a navigation from another site, which leaves the SameSite=Strict cookie behind: a page load without the cookie whose `Sec-Fetch-Site` is not `same-origin` gets a page that reloads itself once, and that same-origin reload carries the cookie.

**The installed app's entry.** An installed app cannot follow a token that changes (a new one comes with a taken port, a lost store, or `/boss gui rotate`), and on iOS it has a cookie jar of its own that a link opened in Safari never reaches. So the remote listener (only; on the local one `/sb-app/` is a wrong token and answers 403) also answers a fixed, token-free path, `/sb-app/`, and the manifest it serves a remote page has `start_url` `/sb-app/` and `scope` `/`; the local page's manifest is as before.

The entry runs the same identity checks as a page (remote on, the exact MagicDNS host, no Funnel marker, this machine's `Tailscale-User-Login`), and its pages hold no token and no secret. A GET with a valid device cookie answers 302 to the current `/<token>/` and sets the cookies again; one without it shows a page with eight boxes, one character each, for the **pairing code** (its own `form-action 'self'` and `Referrer-Policy: same-origin`, because a form post from a page under the others' `no-referrer` carries `Origin: null` and was refused; a script served at `/sb-app/entry.js` under the same strict `script-src 'self'` moves between the boxes and takes a paste, and without it the boxes are fields `c1` to `c8` that the server joins, or a single `code` field), or, for a document load that is not `Sec-Fetch-Site: same-origin` (Android launching the app, which leaves the SameSite=Strict cookie behind), the same one-time self-reload as a tokened page.

The POST `/sb-app/pair` takes the code: it must be a form post from the entry's own page (`Origin` equal to the https name, `Sec-Fetch-Site` `same-origin` when sent, `application/x-www-form-urlencoded`, at most 1 KB), so a post from another site never reaches the code or counts for anything. The code is 8 characters from a 32-symbol alphabet without I, L, O, and U (40 bits, shown as two groups of four with a space, `ABCD EFGH`, never with a hyphen; case, full-width letters (NFKC), any space or dash, and look-alikes are forgiven), drawn when `/boss gui remote` runs (under the QR in its overlay, never in the text the conversation shows) and when the Phone & devices section asks (beside the QR); it works once, within ten minutes, and ends with remote off or an identity change; at most sixteen wait.

After five wrong codes every waiting code is void and the entry answers 429 until this computer asks for a new code (which gives the five tries back), so a device on the tailnet cannot grind through the 40 bits. A pairing made by the code is the same as a scanned one (a device with a name, 90 days, renewed by use), and its response sets the session cookie twice: `Path=/<token>/` for the page and `Path=/sb-app/` for the entry, each HttpOnly, Secure, SameSite=Strict, so the pairing is never sent to another path on the host; a QR pairing and a renewal set both too.

A document load at a dead token by this machine's user, or at the current token with no pairing and `Sec-Fetch-Site: same-origin`, answers 302 to `/sb-app/`, so an app installed before the entry existed (its start URL is an old tokened address) finds it by itself; any other request gets the refusals as before. The 401 text for everything else says to type the code in an installed app. A restart keeps the token and the pairing, so a paired app goes on by itself; the code is for a first pairing and for a device that a new token unpaired.

</details>

#### Wi-Fi access

```mermaid
flowchart TD
    on["/boss gui lan"] --> w["Read the risk,<br/>answer y"]
    w --> ca["This computer makes its own CA"]
    ca --> ph["Each phone installs it once"]
    ph --> pr["Pair, approved<br/>on this computer"]
```

`/boss gui lan` lets a phone on the same Wi-Fi as this computer open the GUI without Tailscale. It is off until you turn it on, and it stays on across restarts until `/boss gui lan off`. Tailscale access is unchanged and stays a separate switch; both can be on, and a phone may be paired over each. The terminal speaks English; the pages the phone sees speak English or Traditional Chinese by the browser's first language.

<details>
<summary>Details</summary>

**Read the risk first.** Wi-Fi access needs a certificate authority (CA) that this computer makes for itself and that each phone installs once. A phone that trusts the CA accepts anything the CA signs. Whoever copies the CA's key can pose to that phone as this computer, and as any private-network address (a router's or a NAS's `192.168.x.x` page), on any Wi-Fi the phone joins, until the certificate is removed from the phone.

The key lives in `lan-ca.json`, which every program running as you can read, agents you run included, and it can end up in a backup of the agent folder. macOS excludes the file from Time Machine, but Time Machine's local snapshots may still hold a replaced key for up to a day. The CA is limited by name constraints (below), which hold only where the phone's software enforces them. So use Wi-Fi access on your phone's hotspot, or on a Wi-Fi that connects the phone directly to this computer, so no one else is on the network.

The first `/boss gui lan` shows this warning and makes the CA only after you answer **y**; the page's Wi-Fi tab shows the same text before it turns anything on.

</details>

##### What is served

Each eligible address of this computer (private IPv4 only) gets its own listener, `8445` by default. IPv6, the Tailscale address, and link-local and public addresses are never served.

<details>
<summary>Details</summary>

- Each eligible address of this computer gets its own listener (`8445` by default, kept in `lan.json`, because the port is part of an installed app's origin).
- An address is eligible when it is IPv4 in `10/8`, `172.16/12`, or `192.168/16`, is on a real interface (not loopback, not a tunnel such as `utun`, WireGuard, or a `/31` or `/32` link), and has a sensible prefix.
- Never served: IPv6, the Tailscale address, link-local and public addresses.
- VM and container bridges are served, since nothing tells them from Wi-Fi; a layer-2 VPN adapter can be served too. The overlay, the page, and `cli.mjs status` list every served address with its interface, so you can see it and turn Wi-Fi access off.
- Every connection must come from a private address on the served address's own subnet; anything else is closed before a byte is read.
- The listener tells TLS from plain HTTP by the first byte. TLS gets the GUI; plain HTTP answers only the certificate pages.
- The server watches the interfaces every 5 s: a new address gets a listener, a gone one loses it, and a wake from sleep rebinds all of them.
- A port taken by another program on an address leaves that address unserved with a note; `/boss gui lan` moves the port only then, and an app installed on the old port must be added again.

</details>

##### The certificate

The CA is made once and kept in `lan-ca.json`; each served address gets a short-lived server certificate that names only the computer's `.local` name and that address. The CA is constrained to private IPv4 names.

<details>
<summary>Details</summary>

- `lan-ca.json` holds an ECDSA P-256 CA valid for two years. Each served address gets a 90-day server certificate (kept in memory, renewed under 30 days) that names `<computer name>.local` and that address, nothing else.
- The CA may sign only that name, private IPv4 addresses, no IPv6, no email address, and no URI. If the computer's name cannot be read, the CA signs addresses only and the QR carries an address.
- Sixty days before it ends, `status` and the page say so; when it has ended, Wi-Fi access turns itself off until you renew it.
- `/boss gui lan reset` asks: **r** makes a new certificate and keeps the pairings (the old one is ending, or the computer was renamed); **u** also unpairs every Wi-Fi device (the key or a phone may have been stolen). Either way each phone must remove the old certificate and install the new one; removing it is what ends a copy of the old key.
- `/boss gui rotate` leaves the CA alone.
- A corrupt, foreign-owned, linked, or too-open `lan-ca.json` leaves Wi-Fi access off with a note; nothing makes a new CA behind your back.

</details>

##### Getting the phone to trust it (once per phone)

Each phone trusts the CA once. The best way is to send the profile (iPhone) or the `.crt` (Android) from this computer by AirDrop or Quick Share; the certificate page is the fallback.

<details>
<summary>Details</summary>

- Best: send the profile (iPhone) or the `.crt` (Android) from this computer by AirDrop or Quick Share. The overlay's **f** key writes these public files to `lan-ca-files/` and shows them; the page's share buttons download them, one link for each file. Nobody on the Wi-Fi can touch this path, and it needs no check unless the phone asked you to accept a file from an unknown sender.
- Otherwise scan the certificate QR, or open `http://<name>.local:8445/sb-ca/`, a plain-HTTP page that offers the files and the steps for the phone's platform. Anyone who controls the Wi-Fi can swap what that page serves, and the page itself shows no fingerprint, because an attacker who swaps the page would print the real one. So the check is on this computer's screen, which shows the SHA-256 start of the real certificate and where to look on the phone:
  - iPhone, before **Install**: the profile's Contains row says only a certificate, More Details lists exactly one certificate and nothing else, and its SHA-256 starts with the bytes shown.
  - Android, after installing: Trusted credentials, User, shows exactly one Straw Boss LAN CA and nothing you did not add, with the same SHA-256.
  - Mac: Keychain Access shows exactly one, with the same SHA-256.
  - Windows: exactly one Security Warning appears during the import, and its SHA-1 thumbprint matches the one shown. Anything else means remove what was added.
- The profile and the file each hold exactly one certificate, so another count means they were swapped.
- On iPhone, install the profile and then turn the certificate on in Settings, General, About, Certificate Trust Settings. On Android use Chrome; it trusts certificates you install, and Firefox does not by default.
- An Android phone before 12 may not resolve `.local`; press **i** in the overlay to use the address instead. An app installed from an address stops working when the address changes.
- The page `/sb-ca/check` shows whether the phone trusts some certificate for this name. It cannot tell this computer's from an attacker's.

</details>

##### Pairing, with approval on this computer

The overlay's QR carries a token-free link that asks the phone to press **Pair**; a code works once, and a redeemed code only makes a pending device that this computer must approve.

<details>
<summary>Details</summary>

- The overlay's QR carries a token-free link, `https://<name>.local:8445/sb-app/pair/<code>`, which asks the phone to press **Pair** before it uses the code, so a link preview cannot spend it. A typed code for the installed app is shown only when asked for.
- A code works once, within ten minutes, and each surface (one overlay, one page tab) has at most one live code; making a new one voids the one shown before.
- A redeemed code only makes a pending device with a four-digit number shown on the phone. You allow it by typing that number on this computer, in the overlay or in the page's Wi-Fi tab. Neither prints the number and no button allows a listed request, so a bystander who used a seen code cannot be allowed by reflex. The overlay denies one request with `d` (Up and Down mark which when more than one waits; the page's Deny) or all with `n`; denying needs no number. Three wrong numbers deny everything pending; two minutes without an answer drops the request; every result is announced in the overlay, the session, the page, and the log.
- Typed codes are locked per peer address (five wrong tries) and void after 200 wrong tries from all addresses; the page says when someone seems to be guessing.
- While a `/boss gui lan` screen is open, a paired device (either network) can send only Escape into that session, and each screen takes only Escape for 1.5 s after it opens. A `/boss send` into that session is held to the same mark (the post says `guarded`), since a paired device can make another session send it. A phone cannot answer the screen it is looking at.
- A request that arrives while no screen is open raises a notice in every pi session and on the page.
- The approval does not stop a swapped certificate: an attacker in the middle relays the real number. The fingerprint check does.

</details>

##### After pairing

After approval the phone holds a Wi-Fi cookie, set only for the GUI's paths and kept apart from the remote one. A Wi-Fi device may do what a paired tailnet device may do, nothing more.

<details>
<summary>Details</summary>

- The cookie is `__Secure-sb_lan` (HttpOnly, Secure, SameSite=Strict, 90 days, renewed by use), set for `/<token>/` and `/sb-app/` only. Remote and Wi-Fi cookies live on different hosts and are never mixed.
- Allowed devices live in `lan.json`, bound to the GUI token: a new token (a taken port, a lost store, `/boss gui rotate`) unpairs them. They survive Wi-Fi access off and on, restarts, new addresses, and CA renewal.
- A Wi-Fi device may do what a paired tailnet device may do, nothing more. The server, remote, Wi-Fi, and most Straw Link controls stay on this computer's page.
- A document opened on a Wi-Fi device needs the device's cookie for the document itself, and everything the document loads (images, styles, answers) goes through a short-lived ticket in the page's `<base>`, so a leaked link opens nothing. Unpairing, switching Wi-Fi access off, or a new token ends the tickets.
- The settings page's Phone & devices section on this computer's page has a Tailscale tab and a Same Wi-Fi tab and one device list for both, each device labelled with its network. The Wi-Fi tab shows the risk and the hotspot advice, turns Wi-Fi access on only when you press its button, and offers the certificate files (one link for each file, labelled by the platform it is for), the fingerprint steps, a pairing QR, a code, the address toggle, the pending requests, and the field for the phone's number.

  Notes and events from the server (a taken port, the firewall, a renamed computer, no address, the certificate ending, a paired or refused device) come with a code and its parameters, and the page words them in English or Traditional Chinese; the PowerShell and macOS commands in a firewall note stay exactly as the server gives them. A note that means a phone cannot connect now (Wi-Fi access held off, a taken port, an ended certificate, a firewall block) is shown as an error; a moved port, a VPN, a certificate that is ending, and the events are only told.

  Refused pairing codes from one address are one line with a count and the time of the latest. While a pairing request waits and the Wi-Fi tab is not open, the page's header says so, and pressing it opens the tab. The tile does not show in a desk window or on a paired device's page.
- Straw Link is unchanged: the tailnet join stays Tailscale only, and nothing of the link listens on Wi-Fi.
- Only the default Herdr's sb server offers Wi-Fi access; another slot's server says so.

**The installed app's entry on Wi-Fi.** The Wi-Fi listeners also answer the fixed `/sb-app/`, with the Wi-Fi's own codes, cookie, and waiting page. A typed Wi-Fi code is shown as `ABCD EFGH` and entered in the same eight boxes as the Tailscale entry, with the same forgiving reading (case, full-width letters, spaces, any dash, and invisible characters). The entry's pages send `Referrer-Policy: same-origin`: under the listener's usual `no-referrer` a form post carries `Origin: null`, which the redeem refuses. An app installed from the name keeps working when the computer's address changes.

**Firewalls.** The server never changes a firewall; it reads what it can without elevation and adds a note with the fix.

- macOS: when the application firewall is on and blocks all incoming connections or blocks `node`, the note says to allow it in System Settings, Network, Firewall, Options.
- Windows: see [Windows](#windows).
- Linux: no check; allow the subnet to the port, for example `ufw allow from <subnet> to any port 8445 proto tcp`.
- A full-tunnel VPN that blocks local traffic leaves the address served and unreachable; the note says to allow local network access in the VPN's settings.

Whether a phone enforces the CA's name constraints for a certificate you installed is the platforms' own behavior, and it is to be measured, not assumed. Nothing is measured yet: every platform counts as unmeasured and gets the strong warning. The certificate page, the Same Wi-Fi tab, and the `/boss gui lan` overlay say plainly that whether the phone limits the certificate has not been verified, and that a copy of the key could pose as any website to it. The table below stays "not measured" until the gate (see the release notes) is run; a platform that passes it will get narrower text.

| Client | OS and browser version | Outside the permitted address | Another `.local` name | IPv6 | Ended CA | Another DNS name under the no-name CA (f) | No-name CA's real leaf | Mail and code-signing leaves (g) |
|---|---|---|---|---|---|---|---|---|
| iPhone, Safari and home-screen app | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured |
| Android, Chrome and installed app | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured |
| macOS, Safari and Chrome | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured |
| Windows, Edge and Chrome | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured |

</details>

#### The server panel

The settings page's **Server** section, on this computer's page only (127.0.0.1; a paired device does not see it, and the server answers it 403 `local_only`), opens the sb server's state (live, restarting, or stopped; version; mode; uptime; last error), **Restart server** (a confirm in place that says the page keeps its address and reconnects by itself, then the server restarts and the page reconnects when it is back, with a note to open `/boss gui` if it does not: the address changes only when a port was taken) and **Show log** (the last 200 lines of `server.log`, which holds no message text or secret). Restarting from the page names the asker "GUI" in the log; the reason is one line of at most 200 characters.

#### One GUI per machine, served by the sb server

The GUI runs in the sb server ([The sb server](#the-sb-server)), not in a pi session: the server binds its two loopback listeners (the local one and the remote one) after it has registered its intercom id, and, while Wi-Fi access is on, one more listener per served private address ([Wi-Fi access](#browser-view)), and `/boss gui`, `/boss gui stop`, `/boss gui remote`, and `/boss close all` ask the server over its control socket. A pi session hosts nothing, adopts nothing, takes nothing over, and holds no dialog hub, so the page does not depend on which pi lives. The server writes `gui.json` and records the same port and token in `server.json` (`gui: { port, token, stopped }`).

<details>
<summary>Details</summary>

The boss chose to keep the GUI token, the CSRF secret, and the paired devices across restarts. The token and the CSRF secret live in `gui-secrets.json` (mode 600, written by rename, beside `paired.json` in the owner-only folder; on Windows covered by the state folder's ACL; the ACL read-back lists it in the primary slot's folder only, a secondary slot's copy inherits the folder's protection without being read back) with the pair of ports they were bound to.

A restart or an upgrade of the server, a server that starts after a crash or an unclean exit, a reboot, and a start after `/boss gui stop` bind the recorded ports again (a port the old server is still letting go is waited for up to 5 s) and keep the token, the CSRF secret, and `paired.json`'s devices: an open page and the desk shell reconnect by themselves, a phone's tokened start URL and the installed app's fixed entry go on, and remote access, when it was wanted, comes back with the serve entry pointed at the new remote listener. Both records carry the token before `restarting` is cleared.

A **new** token, with every device unpaired (the log says `devices-cleared`; the identity and the wish stay), comes in three cases: `gui-secrets.json` is missing, corrupt or stale (one log line, `newToken=true why=missing`, `corrupt` or `stale`; the first start after an upgrade from 0.47 has none; a link or a file another account owns in its place is `corrupt`; `stale` is a store whose token is not the one the records name, left behind when a build that ignores the store ran on the ports in between: a downgrade, or a 0.45 host), the listener could not get both of its ports back and moved (`why=moved`; the remote port counts), and `/boss gui rotate` (after a confirm; a new token and CSRF secret on the same ports, every phone unpaired, a stopped GUI started, the new address opened; `why=rotate`).

Then the old token and CSRF secret get 403, a page left open says the address does not work here (a page load at the old address gets the same note as a short HTML 403, in Traditional Chinese when `Accept-Language` asks for it), and a phone scans a new QR code (an installed app types the pairing code). **The risk, accepted by the boss:** another account that binds a port in the gap between two servers receives what an open page or the app sends (the token in the URL, the CSRF secret in its requests), and the secrets stay valid when it frees the port.

On the remote port the gap is wider: a clean leave (and a fatal JavaScript error) takes the serve entry down, but a SIGKILL, an out-of-memory kill or a power loss leaves it pointing at the dead port, so a squatter there is sent a paired phone's requests with the token in the path. What it then gets is more than that phone: with the token it can open this computer's page on the local port (the local listener admits on the token and a `Host` header the process sets itself) and read the CSRF secret, which is the full power of the local page (restart, link settings, spawn, secret entry).

Unpairing the phone does not end it; only `/boss gui rotate` does, and the "port is taken" rule catches only a squatter that still holds a port when the next server starts, not one that let go. `/boss gui rotate` is the answer to a gap you do not trust. The first server after an upgrade can find a pi session of 0.45 or older still hosting the GUI: it asks that session to hand over, as a newer build always could (`server/stop` with `take`; its serve entry goes with it), waits up to 5 s until nothing accepts a connection on its port (it sends the port nothing during that wait), and binds the same port, under a token of its own (the older host never stored one), when it gets it back (only when the process `gui.json` names runs, and its start time is known and the one `gui.json` records: nothing is sent to a port whose recorded process is gone, and nothing to one whose process's start time is not known yet or was not recorded, because on Windows a crashed host's pid is often another process's, which may hold the port.

The start time is waited for up to 6 s; when it does not come, the hand-over is skipped and logged as `gui-reclaim-skipped`, and the server's GUI moves to another port), so remote access comes back on the server's listener (the page the older host served stops working: its token is the older listener's). The server itself is never taken over: a takeover asked of it is answered 409, and the older session then reports the GUI as stale and leaves it alone (only that build's plain `/boss gui stop` is taken, as a stop on purpose).

`/boss gui` is the boss's own start: it starts the sb server when none runs, starts a GUI that was stopped on purpose, opens the browser, and prints the URL. `/boss gui stop` stops the GUI listeners only (`stopped` in `gui.json` and `gui.stopped` in `server.json`); the server goes on running its other services, and a restart keeps the stop, the boss's own `/boss server restart` too (it clears only the server's own stop on purpose, as `/boss server` and `cli.mjs serve` do; only `/boss gui` and `cli.mjs up`'s gui step start a GUI that was stopped).

No automatic ask starts a GUI that was stopped on purpose: `/boss close all` says it was stopped and leaves it to `/boss gui` or `cli.mjs up`. `remote.json` records the serve entry's target, the server's PID, and when that process started while remote access is on (`paired.json` outlives the server: whether remote is wanted on, the identity, and the devices, which go only with a new GUI token), so the next server removes an entry a crashed one left: a recorded entry counts as stale only when its PID is gone or belongs to a process that started at another time, so a server that really runs keeps its entry.

If the remote port is taken (two servers, or another process) the server gets another free one, which `remote.json` and the next serve entry then name.

</details>

#### `gui.json` is a contract

Besides the sessions, a program that shows the GUI (the straw-boss-desk shell) reads `gui.json` in the state directory, `$PI_CODING_AGENT_DIR/straw-boss/` (a pi without that variable uses `~/.pi/agent/straw-boss/`). It may read `port`, `token`, `pid`, `started`, `stopped`, `version`, `herdr`, `owner`, and `view`; `csrf` and the rest are for the sessions (`trust: 1` tells a pi that the server reads its project trust question, [Project trust](#browser-view)).

<details>
<summary>Details</summary>

Since the GUI moved into the sb server, `pid` and `started` name the sb server, the process that serves the GUI, `owner` is `sb server (pid N)`, `ownerSession` is the server's intercom id, `view` (optional, `standard`, `geek`, or `raven`, absent when the boss has set no default) is the default view of the GUI (`/boss gui view`; the record is written again when it changes, also while the GUI is stopped, and a shell that does not know the field ignores it), and `stopped` means the GUI was stopped on purpose (`/boss gui stop`) while the server runs on; the whole server stopped on purpose is `server.json`'s `stopped`.

The file holds the token, so it is a secret: never log it. The URL is `http://127.0.0.1:<port>/<token>/`, with the trailing slash. **Ready**: the record exists, is not `stopped`, and a GET of the URL answers 200. **Moved**: a restart, an upgrade, a start after a crash or an unclean exit, a start after `/boss gui stop`, and a reboot write the record again with the same `token` and CSRF secret and the same `port` (D27: the token is kept in `gui-secrets.json` with the pair of ports it belongs to).

A new `token` comes with a port that was taken (the remote port counts: one that is taken moves the listener to a new token too), a missing, corrupt or stale `gui-secrets.json`, a hand-over from a 0.45 host (which never stored one, and leaves a store from before it stale), and the boss's `/boss gui rotate`. The old token and CSRF secret then get 403, and both records carry the new token before a reader can see the server as live again. Watch the directory (or read the file every 2 s) and reload when `port` or `token` changes, once the new URL answers; a shell that loaded the old URL has no page to keep.

**Gone** no longer depends on a pi session: a server that went down without a stop is started again by the next pi session's look (about 6 s while any pi runs), by its supervisor, or by `cli.mjs up`, which a shell runs at its launch; the states and what a shell does in each are in [States for a shell](#states-for-a-shell). Every write goes to a temporary file in the same directory (mode 600, created new under a random name) and is renamed into place, so a reader never sees half a file.

While the server restarts, `gui.json` still names it but has no `started`: an older build adopts a GUI only when the record has one, so no pi session of 0.45 or older adopts it mid-restart, and the next server writes `started` again. The record has no schema version: pin the pi-straw-boss version, and a change to these fields reaches you only with a new pin. `server.json` (beside it) describes the whole stack and is the successor the shell moves to: it may read `pid`, `started`, `version`, `herdr`, `mode`, `desk`, `stopped`, `restarting`, `lastError`, `log`, and `gui: { port, token, stopped }`; `socket`, `secret`, `intercom`, and `intercomId` are for sessions only.

`gui.json` stays on disk, and is never removed without a note in the release. A session started with `STRAW_BOSS_DESK=1` in its environment (the desk shell shows the page itself) prints the URL for `/boss gui` and opens no browser.

</details>

#### Desk mode in the page and the session

Desk mode in the page and the session (`STRAW_BOSS_DESK=1`; the desk shell starts its Herdr server with it, so everything under it has it, and `server.json` records `desk`). A server that runs with the switch puts `<meta name="sb-desk" content="1">` beside `sb-csrf` in the page it serves, and the page, which reads it once at load, leaves out GUI remote access (the settings page's **Phone & devices** section); this holds after every restart, because each server reads the switch from its own environment (`up` with the switch restarts one that runs without it). Hiding is presentation only: the routes stay, and the URL is the credential either way.

<details>
<summary>Details</summary>

A session in a desk stack prints the URL for `/boss gui` and opens no browser, and its pairing overlay has no **o** key. The folder pickers (**+ New base**, **+ Chatter**, **+ Main**, and Straw Link's folder steps) show a **Choose…** button when the shell's preload exposes `globalThis.strawBossDesk.pickFolder({ defaultPath, title })`, which answers a folder path or `null`: the chosen path goes through the same `POST api/dirs` as a click on a breadcrumb, so the server stays the judge of it (home only, nothing hidden, and a refusal shows in the picker's note), and `null` changes nothing. A browser has no such hook, so no button.

Every session, desk or not, checks 20 s after its start whether Herdr's pi integration is in place for its agent directory: when Herdr reports an agent in its pane but no `agent_session`, it warns once, "Herdr's pi integration is missing for this agent directory, so this session cannot join the net; run `herdr integration install pi` and restart pi." (`src/integration.ts`; a failed listing says nothing).

</details>

#### Background tabs

The page treats a stream as dead after 45 s without a message and reconnects with a backoff of 1 s doubling to 30 s (±20 %), giving up after 8 failures until the tab is used again. Coming back (visible, focus, `pageshow`, `online`) reconnects at once when the stream is closed or has been quiet for 20 s, and takes a fresh full snapshot instead of replaying what was missed. While disconnected, the map is dimmed and the banner says so with the time of the last update.

<details>
<summary>Details</summary>

A modal overlay (`gui/connect.ts`) covers the page from the first byte until the stream's first snapshot, and again whenever the stream is lost: "Connecting…" or "Reconnecting…", and after the 8 failures the give-up note with Try again. The app root is inert and no click or key reaches the page behind it. A hidden tab pauses its animations, draws only the newest snapshot when it returns, and holds no timer beyond the stall monitor.

</details>

#### The QR encoder

The QR encoder is the package's own (`src/qr.ts`), adapted in part from Project Nayuki's QR Code generator library (MIT, see [`NOTICE.md`](../NOTICE.md)); there are still no runtime dependencies.

#### Motion rests

A page left alone costs a phone's battery in frames, so the animations that never end (the spinning rings, the waiting unit's ping, the working badge's spinner, the connection dot's blink, the packets on the map's wires) stop after 30 s without input and show a still sign of the same state instead (a frozen ring or spinner, a faint halo for a unit that waits); any touch, key, mouse move, or scroll brings them back. A wire's packet travels only while one of its two towers works, and a phone's dossier, which sits under the full-screen comms, is not drawn. With `prefers-reduced-motion` the page has no such motion and none of this runs.

### Views, themes, phone, and settings

#### Themes

Every stylesheet declares `@layer standard, theme;`, so normal theme rules override Standard regardless of selector specificity or load order.
The order reverses for `!important`: Standard's rules still stop motion in calm, reduced motion, or stale state, and keep `[hidden]` elements hidden.
Scope theme rules to `data-view` on `<html>` so a loaded theme cannot affect another view.

Set the required CSS tokens in every phase; optional tokens inherit Standard's defaults.
Use `--tint` for overlays, `--glow` for glow strength, `--scrim` for modal backdrops, `--err-text` for error text, and `--ansi-*` for the terminal's 16 ANSI colours.
Standard renders eight kinds of decorative `data-slot` and hides them: `backdrop`, `stage`, `head`, `map`, `hud`, `chat-edge`, `chat-corner`, and `composer-edge`.
A theme can show a slot with absolute or fixed positioning, outside layout flow and without intercepting clicks.

Each built-in theme declares its browser colour in `gui/themes/<view>/theme.json`, along with any phases, badge colours, sender-icon setting, or sounds; ambience clips include their measured mean loudness.
Use the declared data hooks: `data-phase` selects day or night, `data-mark` gives a unit's state, and `data-vary` gives an item a stable value from 0 to 7 even when the list is reordered.
`gui/themes/contract.json` lists the available tokens, slots, selectors, and manifest keys; `tests/theme-contract.test.ts` pins the v1 names and checks the themes against the contract.
Version 1 grows by addition only; removing or renaming an entry requires a version bump.

Use raster images or CSS gradients for decorations that repaint with live data.
For the live map, run `node scripts/paint-trace.mjs`: the theme must produce at most 3 × Standard's `PrePaint` events in the 10-second window, with Chrome's `NavigationPredictor` disabled in both traces.
After `npm run gui:build`, `npm run budgets` reports raw bytes for all files and gzip bytes for CSS and JavaScript only.
The test enforces the raw design ceiling and also checks growth against each recorded figure, allowing 1% or 2,048 bytes, whichever is larger.
The style gate uses `scripts/style-matrix.mjs` to capture deterministic snapshots and screenshots at rest on five routes at two widths, with one complete run per build and no mixing cells from separate runs.
Standard's existing computed styles must match the baseline exactly, and new slots must be hidden.
Compare Standard's screenshots for pixel differences as a second check.
See the [theme contract spec](specs/2026-11-26-theme-contract/spec.md) for the full rules and capture commands.

#### Phone layout

Phone layout (unreleased; on a screen up to 640 px wide, a desktop is unchanged). The log gets the screen: with a main's queue of three steers or the tower waiting for the boss, the log is at least 55 % of a 390 × 844 viewport (it was 29 % and 33 %), and the first base starts within 160 px of the top of the map.

<details>
<summary>Details</summary>

The map has no location bar and no unit Quit: **a unit's Quit is only in its comms header**; **a base's and a squad's Quit** (the same button, the same confirmation and refusals) are behind a `⋯` on its header, and the header's own `⋯` holds **Dismiss finished** when available. A tower's comms header is one row (back, name, Info, `⋯`) with **+ Main** and **Quit tower** behind its `⋯`, over the Comms | Terminal switch. The boss conversation is one line with a `⋯` for Leave, New, the facts the line cuts, and the event runs' chips (with only event runs it reads "Event runs · n").

Queued messages fold to one row, "n queued", when there are two or more; a tap opens the list and Edit all steers. An assistant's message has no avatar gutter, a squad's units are rows with the plate beside the name, and the phone's left pane names the tower and its state. A `⋯` is a 44 px button that opens a popover (Escape or a tap outside closes it and the focus returns to the button; the arrow keys, Home and End move between its controls; a control that acts closes it, Leave and New keep it open for their result), and above 640 px the button is not there, its controls sit in the row they always had, and the arrow keys are the page's again (`gui/menu.ts`).

A finished subagent's **Dismiss** takes its own row under its words, so its state and note keep the card's width. A question's card scrolls as one, with a "More below" cue and fade over the Send row while more lies under it. On a 360 px screen the boss conversation's line may take two lines (the time it ends shows) and the composer is one row (+, the box, Send) until the box is tapped or has text; the log is at least 55 % of 360 × 740 for a main with queued steers and for the tower waiting. An open conversation `⋯` stays open, with the result of Leave or New, when the page redraws.

</details>

#### View: Auto, Standard, Geek, Raven Keep

View: Auto, Standard, Geek, Raven Keep, Storybook (per device, with a default from the server). The settings page's This device group has a five-word control (Auto, Standard, Geek, Raven Keep, Storybook; Raven Keep and Storybook are described in the next entries), kept in this browser's `localStorage` (`sb.view`); `gui/view.ts` reads it first thing and sets `data-view` on `<html>` (and the browser's `theme-color`) before anything is drawn. Zen is no view but a mode that the header's Zen button enters from any of them (the entry after Storybook). **Standard** is the palette above.

<details>
<summary>Details</summary>

**Geek** is a terminal: black surfaces, one monospace face at 13 px, every text colour at least 7 : 1 on every surface and every border at least 3 : 1 (`tests/geek-contrast.test.ts` does the arithmetic on the stylesheet's `[data-view="geek"]` block, tints included), no motion, glow, gradient, or press-in (the still signs of "Motion rests" are always on), one plain border on all four sides, and each state also as a text tag before a unit's name (`[WORK]`, `[WAIT?]`, `[CMD◈]`, `[IDLE]`, `[DONE✓]`, `[ERR!]`, `[UNKN]`), the connection in words, the Remind, Sound effects, and Background sound switches as `[On]` and `[Off]` (Standard shows the same words beside a dot), and what is chosen (a tab, the mode switch, a picked folder) in inverse video.

**Auto**, also a missing or invalid stored value, follows the server's default (below) when the boss set one, and otherwise is Standard, and Geek when the system asks for more contrast (`prefers-contrast: more`, followed live); there is no light variant. **The server's default** is set from pi only: `/boss gui view geek` (or `standard`, `raven`, `storybook`, or `auto`, which clears it; `zen` is refused, since Zen is a mode; `/boss gui view` alone tells it, with one more line while `gui-prefs.json` still says `zen`, which reads as `auto`) asks the sb server over the control socket (`gui-view`; setting it is the boss's own command, so it starts a server that is not running but not a GUI that was stopped, and telling it only reads: it starts nothing, so a server stopped on purpose stays down), which keeps it in `gui-prefs.json` beside `gui.json` (`{"v":1,"view":"geek"}`, mode 600, written by rename; a missing, corrupt, or foreign file, or a value this build does not know, is `auto`, and a write that fails is told and changes nothing; an explicit set of the value already in memory still rewrites a file that does not say it, so `/boss gui view auto` replaces a value this build could not read, while starting a server rewrites nothing).

Going back to an older build and then forward again: the older server reads a value it does not know (`raven` before Raven Keep) as `auto` and serves Auto, but it leaves the file alone until it is told a different value, so an upgrade brings the value back unless the boss set another default on the older build (an explicit Auto there is a no-op for it, as the value in memory is already `auto`). A `zen` that a build where Zen was a view wrote reads as `auto` the same way, and stays in the file until the boss sets a default. The page never writes it, and a paired device (Tailscale or Wi-Fi) has no route that could: the only way in is the control socket.

The server writes it into every page it serves as `<meta name="sb-view" content="auto|standard|geek|raven|storybook">`, so a device that follows the server paints the default on its first frame (no flash, and nothing to set in the desk window or an installed app), puts `view` in each stream's `hello`, and sends a `view` event to the open streams when it changes, so an open page switches at once with no reload (a stream that missed the event hears it in the hello of its reconnect). A device on Auto follows it, labelled **Follow server (Geek)** on the settings page; a device that chose Standard or Geek keeps its choice, and the default is never stored on a device.

With the default on `auto` each device is back to its own screen's contrast preference. `gui.json` carries the default as an optional `view` (`standard`, `geek`, `raven`, or `storybook`, never `zen`; absent for `auto`) for a shell that paints its window before the page loads. Under `forced-colors` the system's colours take over and the state shapes get an outline; the QR code and the terminal keep their own colours. `calm.ts` runs no timer in Geek.

</details>

#### Raven Keep (鴉閣)

Raven Keep (鴉閣) is a gothic skin of Standard, with the same layout and interaction (loaded only when a page shows it). Dark only: a near-black ground with a cold violet cast, bone text, candle gold for what waits, blood crimson for failures, fog grey for rest, every text colour at least 4.5 : 1.

<details>
<summary>Details</summary>

It brings its own ten role icons (every icon goes through `iconRef`; Standard's stay the fallback), its own role nouns in English and Traditional Chinese (the head tower is Raven Keep / 鴉閣, the boss is the Count / 伯爵, a tower is a Steward (管家), a main a Spawn (血僕), a chatter a Wolf, a subagent a Bat, an outpost a Coffin chamber, an unaligned unit a Ghost, the comms Ravens (通信 in Chinese)), and in Traditional Chinese a sentence pack that swaps with the nouns (every message that says 塔台 says 管家, 主塔台 says 鴉閣, and a base with no tower says 自主活動; English sentences keep the base words). It also has a crest for the tab icon, a clock-tower bell that replaces Standard's question clip behind the same Sound effects switch and volume (a bell asks for an answer; a finish and a failure ring nothing here either), and the weather's two recorded clips behind the Background switch and volume: a 4 s rain that loops with no gap as one Web Audio buffer source under the backdrop, and a distant thunder 1 to 2 s after each flash, both quiet (`bell.mp3`, `rain.mp3`, `thunder.mp3`: Casper's free sound effects, mono, fetched on first use, and not under the MIT licence; see NOTICE.md).

The head page and the map draw an illustration behind them (the castle above the mist and the crypt gate), animated in CSS only: drifting mist, lit windows and lanterns, bats, a raven, and a far lightning at most once in 61 seconds (the first 7 s after the picture shows: a forked bolt in a double pulse under 0.3 s, then the picture lit for a second, then thunder); reduced motion draws neither bolt nor wash. The map's panels and legend take a 0.66 black over the picture, so text keeps 4.5 : 1 at the brightest lightning frame; chat, workspace, and settings pages stay plain. A unit's chat page draws a room of the keep behind its comms by the unit's role (the study for a tower, the great hall for a main, the crypt for a subagent, the library for any other), under a dark veil with candle light that breathes by opacity.

Where Standard sweeps a radar, spins a ring, and pings, the keep draws other figures on the same tower, plate, and badge, and nothing turns: a working unit gets a seal, a ring drawn up from the foot on both sides to a diamond at the top and then faded (4.2 s), over two layers of mist that breathe under the disc, and a bat that beats its wings on the small badge (0.9 s); a waiting unit gets a soul-fire that swells and sinks inside the disc (3.2 s) under a dotted ring that breathes, and its small badge floats up and down (2.4 s). The two differ in shape, not hue alone. Each figure only moves or fades a fixed picture (`transform` and `opacity`), so a frame repaints nothing however many units work. All of it, and the weather, stops under `prefers-reduced-motion`, after the page has rested (`data-calm`), and under forced colours, and each state then keeps a still figure: a solid seal with its diamond, or a dotted ring with a soul-fire. The connection overlay's ring is a dotted ring with a soul-fire in the same way. On a fine pointer calm leaves the lightning, the raven's light and turn, the thunder, and the rain running.

A phone (under 600 px) draws the picture covering the screen's height, pinned left so the castle shows, without the bats, the flyer, and the head page's perched raven; where the browser supports `backdrop-filter` the large panels (bases, comms, dossier and timeline, settings groups, sheets) are frosted glass over it (72 percent of #0a080e under an 8 px blur, 88 percent for a sheet; the head page's comms are thinner, 18 percent under 2 px, so the castle reads behind them), with text kept at 4.5 : 1 over the brightest part of the picture at the lightning's peak.

Every view maps pi-better-show's `--pbs-*` tokens onto its own palette (`tests/pbs-tokens.test.ts`), so a pbs element in a document or a chat entry follows the view. `/boss gui view raven` sets the server's default as the others do; a page showing Zen keeps Zen when the default moves to raven, and Auto with `prefers-contrast: more` is still Geek.

</details>

#### Storybook (繪本)

Storybook (繪本) is a cute, soothing picture-book skin of Standard, with the same layout, interaction, and words (loaded only when a page shows it): a pressed-flower notebook whose cards are paper pages held by washi tape. It follows the device's clock: day from 06:00 to 17:59 is cream paper with deep plum ink, night from 18:00 to 05:59 grey-violet pages on a navy sky, every text colour at least 4.5 : 1 in both.

<details>
<summary>Details</summary>

The phase is the device's local hour, never the server's, and has no setting (`gui/phase.ts`; the demo forces one with `&phase=day` or `&phase=night`). `boot.js` sets `data-phase` on `<html>` with the view and paints the phase's `theme-color` (`#fbf5e9` by day, `#111a35` at night) before the first frame, so a page opened at night is never painted as day first. On the page the theme's clock arms one timer to the next 06:00 or 18:00 and looks again when the page is shown again (`visibilitychange`, `pageshow`) and at a snapshot at most once a minute, since a phone that slept skips timers and a time-zone change moves the boundary. At a boundary the colours switch at once, with no reload, and the tab's theme-color and waiting badge are drawn again (honey on cream by day, lamp gold on the sky at night); focus, drafts, the scroll position, and open dialogs stay as they were.

Every card, button, divider, and text box keeps a hand-drawn line: a thin, slightly uneven outline drawn by a PNG in `border-image` (one per phase), over a fine paper grain. A strip of washi tape holds each base, the head band, and the question dialog to the page, and the question card is a ruled page. The chat is one notebook page: ruled lines and a red margin line, binding holes, two strips of tape at the top, and each speaker's animal stamped in the margin; a notice is stamped with its sender's animal when the net lists the sender (a bee for a subagent's report), else the bluebird. The boss's messages are sky-blue notes, notices violet slips, and a closed tool call is a small label sticker. A corner picture (a bunny reading by day, dozing by a lantern at night) sits in the log's corner on a wide page and after the last message on a narrow one, and the column stops near 800 px so no text crosses it. Send is a dark green stamp. None of this moves, and no filter is animated; only a bee flies along the composer's edge while the unit works. It is the first light theme: its overlays mix in the ink colour, it sets `--glow` to 0, and the terminal keeps its dark well in both phases. Forced colours draw neither tape nor hand-drawn line. Animals mark the roles: the boss is a bunny, the head tower an owl. A pencil writes while a unit works, an envelope lifts a corner when it waits, a flag sways on error, and a crescent marks idle. Clouds, butterflies and a falling leaf cross the daytime map; at night stars twinkle, fireflies drift and the treehouse windows glow. Calm, reduced motion and forced colours keep the figures still. With Sound effects on, a question plays a kalimba note. Background sound has its own switch: birds by day, crickets by night, only while the backdrop is visible.

</details>

#### Zen

```mermaid
stateDiagram-v2
    [*] --> rest
    rest: At rest (breathing circle)
    rest --> card: Enter, an item waits
    card --> answered: answer or Maybe later
    answered --> card: the next item
    answered --> rest: none left
```

Zen is a mode, not a view: the Zen button in the header of every theme enters it, and Esc Esc or an exit leaves it for the device's own theme. Zen shows one thing at a time. An **item** is whatever waits for you, such as a unit's question, a trust question, or a tower's wait, and it appears as one card. Zen rests on a breathing circle, and no card takes the screen by itself: it waits for Enter. A card is never replaced or pulled away while you read it.

<details>
<summary>Details</summary>

Zen shows one thing at a time (`gui/zen.ts`, a chunk loaded only when the mode shows; the choices live in the pure model `gui/zenmodel.ts`). An **item** is what waits for you: a unit waiting on an answer, a pending dialog, a project trust question, or a tower's wait for you, in the order they began waiting (a question that holds an agent, such as a dialog, a trust question, a question a box forwarded, or a teammate's confirm, before a tower's wait, a pair request, or a memory proposal; no card takes the screen by itself, in any state, but waits for Enter, blocking ones first, and a card on the screen is never replaced or pulled away; Standard's order is unchanged), so the HUD's alert list is the same set.

**The mode.** Zen is on or off per device, whatever its theme (`gui/mode.ts`; design: `docs/specs/2026-11-26-storybook-theme/spec.md`, Part A). The header's Zen button (the word Zen, an ensō on a phone, `[Zen]` in Geek; on the settings page it first leaves the page) turns it on, and it is kept as `sb.zen` in this browser's `localStorage`, so a reload, a new page, and the reload for a new build open in Zen. It is read when a page loads only: entering or leaving Zen in one tab never switches another. A device that stored the old view `zen` (`sb.view`) is in Zen with Auto as its theme until it leaves Zen, and that key is never written. The settings page suspends Zen (it shows the theme's page) and leaving it shows Zen again; a theme picked there shows on leaving Zen. The server cannot put a page into Zen: `/boss gui view zen` is refused. While Zen shows, the device's theme loads once the page is idle, so leaving shows it with no flash of Standard; its sounds and motion run only while it shows.

Four more questions, which Standard shows in the Link button, the Wi-Fi notice, and the tower's notices, are one card each in Zen (`gui/cardalerts.ts`, `gui/zendecide.ts`): a **confirm** a teammate's tower asked of this computer (Allow or Deny, under the tool's full arguments), a **dialog a Straw Link box forwarded** (the shared question panel), a **pair request** (the four-digit number the phone shows, Allow or Deny), and a **memory proposal** of a tower run (Confirm or Reject).

Each answers through the same functions as Standard's row (`gui/asks.ts`), the server's list decides when a card is over (one it stops listing stays on the screen with *Already answered elsewhere*, or *This unit has left* when its unit left the net or closed, its answers off, until you close it with Enter, Esc, or its button; the knock rings once for a card, a refusal or a failure after it still rings the low bowl, and a card taken before the relay that then gains its dialog becomes answerable instead of ending), and a paired device keeps the authority it has in Standard: it is given no pair-request card, since the server answers it `local_only`.

A join request stays in Standard. The page shows only the current item, with its question card (the Standard dialog's card, answered the same way, a terminal-bound answer included) and never a count or a hint that more are queued. A dialog with several questions sits in one column (`gui/zenquestions.ts`): one question is focused, open and at full strength, and the others fold to one faded line each (the header or the question, and the answer after a dot once there is one) whose controls are not drawn, so only a tap, Enter, or Tab on the line is heard and it brings that question in.

One wheel gesture or one swipe moves one question (the focused question's own scroll goes first, and the inertia of a fling does not move a second), and so do a pointer's pick of a single choice, Tab and Enter, and a tap on a line; a question taller than the room scrolls inside itself and always opens at its top. Send, Cancel, the outcome, and **Maybe later** stay on the page whatever the size of the window, and the question area gives way instead.

When it leaves the screen by your own answer or cancel, the next card that was already waiting when the answer was accepted follows after the 1.2 s outcome, with the bowl and no pause (a card that arrives after the answer waits for Enter; for its first 400 ms that card ignores a repeating or earlier Enter and any Enter, tap, or Esc, so the key that answered cannot press it; nothing chains on a hidden page, on a page without the focus, under the terminal layer, the palette, or a menu, or into a visit to Zen that begins after the answer: every visit starts at the breath).

A 3 s breathing pause follows the last answer, **Maybe later** (which rests the card for 10 minutes or until its question changes), and the closing of a card whose question ended elsewhere (a tap skips it), and the next item waits for Enter. Enter presses the main button of whatever card you took (never inside a text field), and the terminal layer's confirm takes Enter too, though a key you type while it shows moves the focus to Cancel instead of confirming, and an Enter in the first 400 ms after it showed (the second tap of a double Enter) confirms nothing.

Nothing in Zen takes the screen from you: a terminal opened from a card stays until you go back, a session for company that ended or lost control stays with a quiet note (*Ended*, *Lost control*), its box read-only and its Send off, until you leave it, a change of the server's default view changes only the theme under Zen, which shows when you leave, and a new build of the page (a newer pi-straw-boss took the server over) is not loaded under you either: while a card, the terminal layer, a session for company, the head's conversation or unfolded input, the palette, or a menu is open, one quiet line says a new version is ready, and the page reloads once when Zen is back on the breathing circle with nothing open (looked at every second), or at once while the page is hidden or Zen is left; Standard and Geek reload at once, as before.

With none, a breathing circle and one sourced mindfulness line (`gui/zenlines.ts`): every visit starts there, and nothing is remembered between visits. `[` and `]` step to a **companion**, a live session with its live log and composer, through the core's candidates with the circle where the list wraps round, and the palette's *Back to the breath* returns to the circle for the rest of the visit; no session, a tower included, stands in. The menu and the music list open over a veil that takes the press that closes them, so it never reaches the card under it.

**Esc** is one table (`gui/zenkeys.ts`): the corner menu closes first, then a field with text only blurs, then the item's Cancel is pressed (or Maybe later where it cannot be cancelled), then the head tower's strip rests when its lines are clear, and otherwise the first Esc shows a hint and a second within 600 ms leaves Zen for the device's theme; the corner menu's last row does the same at once, and leaving never changes the device's theme. The corner holds a full-screen button and a menu (language, sound, volume, Leave Zen; the theme is the settings page's).

The menu opens only by a press (a click, a tap, Enter, or Space), never by hover, and closes by Esc, a press outside, or a choice of language or the way out.
The palette is dark ink only.

A new dialog or status line fades in over 0.3 s, and the card takes its new size at once.
Zen animates the height of a card only when the server accepts your answer from that card, including Cancel (`gui/zenresult.ts`).
Your choice or written answer stays on the card while the other options and controls fade out.
The card then shrinks to fit what remains, without scaling the text, before the whole card fades out.
Its width never animates.

Under the breathing circle, the first quotation fades in with its source and the Japanese original, if present.
Each time the quotation changes, those lines fade out together before the next quotation fades in.
With reduced motion, Zen shows the result at once and keeps the first quotation without fading or changing it.

**Sound** is two things, both behind the page's own switches.

The **effects** are synthesized with Web Audio (`gui/zensound.ts`, no audio files): a singing bowl when an item takes the screen, a wooden-fish knock when one is done, a lower bowl on an error; they are sound effects: they play only with the settings page's Sound effects switch on (off by default), at the square of its volume read at each play, and ring only after the page's first gesture (a browser starts audio suspended; an effect due before that is dropped, never queued). The corner menu's *Try the sounds* plays them. Standard and Geek keep their own clips, and Zen never plays those.

The **music** is yours: audio files (mp3, m4a, aac, ogg, oga, opus, wav, flac) in `straw-boss-music/` in the agent folder (`~/.pi/agent/straw-boss-music/`, beside the state folder and not inside it); the GUI's server lists them at `GET api/music` and streams them with range requests (`src/music.ts`), behind the same token and cookie as every other `api` read, and nothing ships in the package. The folder is read each time Zen shows; with no files the corner has no ♪.

The music is background sound: the ♪ in the corner picks whether Zen plays it (off by default, kept in `sb.zen.music`), and it sounds only while the Background sound switch of the settings page (or the corner menu) is on, at that switch's volume; with Background off the ♪ keeps its place and says *Music: on, but background sound is off*, nothing is fetched, and a playing track stops at once.

The ♪ and a tap on a page that wakes the music are the gestures a browser wants, so turning Background on from the corner menu starts a track at once and from another tab waits for a tap. a ⌄ beside it picks the track when there are two or more (`sb.zen.track`). The player (`gui/zenmusic.ts`, a chunk of its own, fetched only once the music is on) uses two audio elements and cross-fades the track into itself over the last 6 s, so the loop has no gap; an effect ducks it by 6 dB while it rings.

Playing starts from a gesture: a switch that is stored on waits for the first tap and says *tap to play*, and so does one that a locked phone or a refusing browser stopped. On a touch screen the music pauses while the page is hidden; on a desktop it keeps playing. Leaving Zen stops it. The ringer switch of an iPhone mutes it, as it mutes any web audio. A terminal an answer opens (robot_hand's *Put it in my prompt* or a new Herdr pane, or a blocked prompt's **Open the terminal**) shows inside Zen as a full-screen layer with **Back to Zen** in the corner (the paragraph "An answer that needs the terminal opens it" above).

The demo opens a state with `?zen=item|questions|secret|words|trust|idle|alone|terminal|blocking` (`gui/fixture.ts`; `blocking` is a tower's wait with a box's question arriving `&box=<ms>` later (`&box=<ms>` works on any state), `settled` is `item` whose question is answered elsewhere `&settle=<ms>` on; `terminal` is `item` with a pane that closes itself 20 s after it shows; the four link states are `gui/demo-link.ts`, `&refuse` makes the server refuse the answer, and the pair number is 4821).

Keys in Zen: `[` and `]` step the companion through the sessions you can talk to (idle ones and towers first; also typed with Option or AltGr, never inside a text box), and ⌘K (Ctrl+K off a Mac, also from a text box) opens a command palette: the page's actions (the companion's session or terminal, Settings, Leave Zen) and the corner menu's preferences (language, sound, volume). A quiet strip at the top says how many units work and how many are idle; it never counts what waits.

**H** opens *Context* on a card: the unit's session log inside the card, read-only and fetched only on the first open, while answering stays possible; H or Esc closes it (it is the second step of Esc's table, after the corner menu). **Shift+Esc** lets the keyboard out of a terminal in Zen, which otherwise takes every Esc (pi interrupts on it); Enter or Space ends the breathing pause early, as a tap does. The pointer leaves faint ripples, and everything that moves stops under `prefers-reduced-motion`, and the drifting ground under forced colours; unlike Standard, Zen keeps breathing however long the page rests (the circle, also faintly behind the companion's log, and a ground that drifts on a half-minute tide).

The companion's log and composer have no boxes: messages, tool calls, code, and tables are set apart by space and the quieter ash, and the composer is one line. The rest of Zen follows the same rule (the spec's **The visual language**): a choice is a line of text with a dot, filled when chosen, and brightens when hovered or keyed; the menu, the music list, and the palette float on a blurred veil with no panel; what you said sits at the right in ash; and the vermilion seal marks only where the keyboard is, as the dot's ring or a line under a word, never a ring around a box.

On a phone the card, the pause, and the corner keep 44 px targets, the menu and the music list open over the page, and the corner's full-screen button gives way to a one-time Add to Home Screen hint where the browser has no Fullscreen API. `&upgrade=<ms>` on any state announces a new build that long after the page starts (once for the browser session). The demo opens more states for pictures: `history` (an item with its context open), `palette` (the companion with the palette open), `pause` (an item put aside, so the pause shows), and `?music=<n>` (a music folder of n invented tracks; no audio file, so a switched-on track says *tap to play*).

</details>

#### The head tower in Standard and Geek

The head tower in Standard and Geek (`gui/headpage.ts`; design in `docs/specs/2026-11-04-head-tower.md`). The route `head` (`/head`) is a tower's comms on the key `sb-head`: the log with a chapter divider where each chapter begins, the composer ("Wakes the head tower"; `/quit` and `/new` with no confirm), the conversation box with **Leave conversation** and **New conversation**, the memory panel, the notices with Retry, Deliver again, and Drop, and the terminal mode.

<details>
<summary>Details</summary>

What differs is the header (a gold crown where the comms logo is, the title *Head tower* or 主塔台, the state line), the **broadcast cards** under the conversation box ([spec](specs/2026-11-07-head-log-cards.md): one card per instruction the head forwarded, its closed line the labelled parts *You said* (the boss's own words, kept by the server from the event the relay names), *Head sent* (its first line, without the boss's quoted copy) and *To*, then `11m ago · 2/3 handled`; a tap unfolds the whole texts and each tower's state (`answered`, `handled`, `received`, `waiting`, `no answer`; a waiting tower that may never have had the message says *delivery unconfirmed*), its newest answer as text, and a link to its comms; an order the head names as corrected by a later one folds under the newest card, struck, with `corrects N earlier` / `corrected by the next`), and **Close the head tower** in the conversation box's ⋯ menu, which asks once.

Before the head exists the page shows the composer and one line, "The head tower opens with your first message". Three ways in: the header's **crown button** on every route (with a small dot, never a number, while the head's newest reply is newer than this device has seen), the map's **head band** ([spec](specs/2026-11-07-head-band.md); `gui/headband.ts`, drawn by `fillHeadNode` in `gui/render.ts`: the first thing inside the map, centred above the bases' grid, at most one grid column wide and 44 px tall, in the flow so it scrolls with the map; the crown, *Head tower*, the newest line, and a chip with the head's waits for the boss, hidden at 0 and counted as the head page's rows are; the whole band is one link to `/head` with its state in the accessible name and the hover.

The newest line is the newest broadcast's one-line summary while it had activity in the last day, else the first line (160 characters at most) of the head's newest assistant text, which the server reads from the conversation file's tail by the head log's filter (`HeadUnit.line`); with neither it is empty. While the head is not open the band is faint and dashed, says *not open*, and has no line or chip. On a phone it is one line of 44 px at least; the newest line is ellipsised, and dropped once the band is under 240 px wide, while the crown, the name, and the chip always stay.

Geek and Raven Keep restyle it; Zen has no map), the hub of the map's wires, which are dashed and orthogonal only: one drop from the band's bottom centre to a bus in the gap above the grid (about 32 px under the band), the bus along the column gutters, then down the gutter on the left of each column and across into each tower's centre, so a column reads as one trunk with branches and no segment crosses a card. A wire's packet travels while either end works, along the same path, and the first row of the phone drawer. No base has a crown any more. ![The head tower's page: the conversation with its forwards, the asks as chips, and the conversation box](gui-head.png)

</details>

#### The head tower in Zen

On the circle screen (no item, no pause, no companion) the head tower sits under the breathing circle as a strip: its lines once the boss calls them up (as many whole lines as the height leaves, the newest at the foot next to the input; three, or two on a phone, while it is quiet; the circle gives way first, never under 80 px), the boss's in ash on the right, its replies in paper on the left, and one-line notes for a forward (`→ Harbor API tower`) and an answer.

<details>
<summary>Details</summary>

Each line is clear for 20 seconds from when it is first on screen, then fades over three minutes to almost nothing and stays; the fade is one CSS animation per line, so no timer repaints. Hovering or focusing the strip, or tapping it on a phone (10 seconds), eases every line to clear over 0.6 seconds, and back to where its fade stands 1.5 seconds after the pointer leaves (the fade's clock never stops: a hover only lifts the lines, `--lift` in `gui/zen.css`); a wait for the boss keeps its line clear.

The mindfulness line shows only while every line has faded, so one thing is in paper at a time: it fades out over 0.6 seconds when the lines come clear and back in at its own slow pace, and at rest it and the *Whole conversation* link keep their room, and a hover or tap only lifts the lines and never fills the page, so nothing moves under the pointer (the awake strip's lines fill the room, with no mindfulness line). The link names its key, *Whole conversation · H*, in the input hint's quiet ash, and a touch screen (no keyboard) does not show the key.

Below the lines the input is a hairline with the hint "Enter to talk to the head tower"; a click, a tap, or **Enter** on the circle unfolds it (Enter sends, Shift+Enter is a new line, Esc folds it and keeps the draft, a refusal shows the server's words in clay and keeps the draft). **H**, the *Whole conversation* link, a wheel gesture up or a swipe up opens the full history as a companion over the faint circle (older pages as it scrolls, a forward reads as one quiet line, "Sent to the Harbor API tower"), and Esc, H, *Back to the breath* or a gesture down closes it.

**The strip is at rest by default**: every visit to Zen starts at the breathing circle, the mindfulness line, and the folded input, with none of the head's lines on show. A click or tap on the folded input, a focus on it, **Enter**, or **H** (the first H brings the lines up, the second opens the whole conversation) calls the lines up, clear for 20 seconds from then; **Esc**, a tap or click on the blank space, or the focus leaving the strip (an empty input that loses the focus) rests it again, and closing the whole conversation returns to the rest. A resting strip stays at rest for the head's own lines (a tower's answer, a report it starts itself) and a wait or question for you (that is a card, counted in the cue below) and surfaces only for a reply to something you sent in this visit; the rest is the page's own and every visit begins with it.

**Cards wait for Enter**: while Zen rests on the breathing circle no card takes the screen by itself, whatever its kind (a unit's dialog, a trust question, a question a box forwarded, a teammate's confirm, a tower's wait, a pair request, a proposal) or the head's own wait; one quiet line above the input says how many wait (「1 張卡等 Enter。不急，等你準備好。」, "1 card waits for Enter. No rush, when you're ready."), and **Enter** or a tap on that line takes the next one, blocking questions first. When it is done Zen breathes again and the next waits for Enter, except that your own accepted answer is followed by the next card at once, with no breath.

A card on the screen is never interrupted. While a card waits the input's hint reads "Click to talk to the head tower", since Enter takes the card first. **Never interrupted, and Enter acts:** a card never takes the screen by itself in any state, a session for company, the head's whole conversation, and the terminal layer included; there the cue sits under the name or the layer stays as it is, and a card that resolves while it waits leaves the count without ever being drawn.

A card whose question ends while you read it stays, says so, and is closed by Enter, Esc, or its button *Back to the breath*; the unit's next question waits for Enter. When a card is taken the focus lands on its primary control (a dialog's first choice, Open the terminal, Trust, a wait card's first row, Allow, Confirm, the pair number, a terminal step's Run), and the next Enter presses it; Enter never fires in a text field, and the terminal key pad's confirm (Send Enter, Send Escape, Send key) is confirmed by Enter in Zen only, never by a held key or one that began before the confirm showed.

A page nobody is looking at (hidden, or in front without the focus) gets one system notification for each card, once for as long as the server lists it. The strip keeps a row for the link and a row for the cue in every state, and the circle gives way when the page is short, so nothing moves when a card comes or goes and the circle never sits behind the *Working · Idle* line. An ally base's unit-status report and a Link notice are never cards in Zen. The palette gains *Talk to the head tower*, *The head tower's whole conversation*, and *Open the head tower in Standard*.

Reduced motion has no fade and no easing (clear for 20 seconds, then at rest at once; a hover lifts the lines at once); forced colours show the lines unfaded, as many as fit (up to 24 while awake), with `CanvasText` borders. An item you take takes the screen first, and the strip goes with the circle. ![Zen's strip under the circle: the head tower's last lines and the folded input](gui-zen-head.png) ![The strip with the input open and a draft, the lines clear under the pointer](gui-zen-head-open.png) <img src="gui-phone-zen-head.png" width="220" alt="The strip on a phone">

</details>

#### Headless runs in Zen

With headless runs on, a dialog a run waits on is a Zen card on this computer's page, one per dialog, ranked with the blocking questions; the input under the circle starts with a target button, and picking a tower makes its conversation the companion for the rest of the visit (docs/specs/2026-11-24-zen-f.md). With the switch off Zen is as it was.

<details>
<summary>Details</summary>

**Run cards.** The server sends every run's dialogs to this computer's own streams as a `run-dialogs` event, whatever the page watches; a paired device and an operate controller get none, so their cue never counts one. A card queues like any other: the cue's words change and nothing else, no sound, no motion, no focus moved; Enter or a tap on the cue takes it, oldest blocking card first. It names who asks (the tower and its base, the head, or a teammate's run on this computer), the dialog's title and message (an approval's arguments in dim monospace on the tint, every line), and what the tower last said; **H** opens the tower's log. An approval or a confirm has Allow and Deny (Yes and No), a select its options as choice rows and Send, an input a hairline field and Send, and every card Cancel and Maybe later; each answer is the request Standard's row makes. Taking a card puts the focus on Allow, Yes, the first option, or the field; an approval card holds off for 400 ms, and a held Enter or one that began before the card does nothing. A card that ends on the screen stays with its words (answered elsewhere, which knocks; the run has ended; or it timed out) and *Back to the breath*; one that ends while queued leaves the count unseen. A dialog that a run's `boss_wait_ask` draws is not a second card: the wait card is the one, and it ranks blocking while the run waits on it.

**Live text.** The message a run writes now shows only on that conversation's own screen (an addressed tower's companion, the head's whole conversation), in ash, still: no tag, no motion, no live region, changing every 2 seconds; the session file's entry takes its place with no fade. The strip under the circle keeps its one working line, and parked notices and other towers' run lines never reach Zen.

**The target button.** At the start of the unfolded input (and of an addressed tower's composer), the target's name and a chevron, 44 px, no frame. A click, Enter, Space, or Alt+↓ in the box opens the list over the veil (a column from the foot on a phone, the keyboard put away): the head first, then the towers addressed in this visit, then this computer's bases, each with at most one ash word (talking, working) and never a count; a filter field tops it on a desktop. ↑ ↓ move, Enter picks, Esc closes it (its own Esc row, first), a tap on the veil closes it. A tower picked, or a typed `@<workspace> text` the server accepted, becomes the companion at once with the draft and the focus; its header reads *Direct · <base>*. A workspace with no tower yet shows the faint circle, one line (its first words wake it), and a composer that sends through the head's route with `to`. The head row returns to the circle with the input open, and Esc with nothing else to close returns to the breath at rest. Hiding Zen forgets the target.

</details>

#### Demo states for the head tower

`?head=absent|talk|answers|waiting|busy` puts the head tower on the net (not open; a conversation; work handed to three towers with one answered; a wait for the boss; and one that refuses what the boss sends, for the strip's refusal), and `?zen=head`, `?zen=head-open` (the input unfolded with a draft), `?zen=head-history`, and `?zen=head-rest` (Esc a moment after the page starts, then a report the head makes by itself, which the rested strip does not show) show the strip in Zen. Headless runs: `?zen=run-approval|run-select|run-input|run-ended|run-expired` (a run's dialog, taken two seconds in; `&queued` leaves it waiting, `&rundialog=<ms>` sends it later), `?zen=head-pick` (the target list open), `?zen=addressed` (a tower as the companion with its live text; `&notower` one with no tower yet), and `&headless` on any state.

#### Settings page

Settings page (unreleased; route `settings`, `gui/settings.ts`, step 5 of the GUI pass). The header's gear is a link to it, and so is a link anyone can copy (`settings`, or `settings/phone`, `settings/wifi`, `settings/teams`, `settings/server` to open a section; the server answers the page for each, behind the token as any route). It replaces the settings popover and the Phone, Teams, and Server tiles that opened beside the map, so the map keeps its columns.

<details>
<summary>Details</summary>

**This device** holds what a person sets once and is always there: View (Auto, Standard, Geek; the server's default stays a pi command), Remind and Sound as labelled buttons that say On or Off (Remind also says Allow? or Blocked, with a line under it on what that means), Sound's volume and Try, and Language. **Phone & devices** (the Tailscale and Same Wi-Fi tabs, the paired devices with Unpair all beside their heading), **Teams**, and **Server** are closed sections that fill when opened and are dropped when closed or when the page is left, so nothing polls or mints behind a closed section: opening Phone is what asks for a pairing code, as the Phone button was.

Who may use each is as it was: Phone and Server only on this computer's page (a paired device's page has This device and Teams, and the server still answers `local_only` to it), and a desk window has no Phone. The header's waiting-request notice opens `settings/wifi`; Escape, the page's back arrow, and the gear go back to where the page was opened from (or to the map when it was the first page). In the Same Wi-Fi tab, while Wi-Fi access is off, the full warning (risk, not verified yet, hotspot) stays above the turn-on button, which is a filled button; it folds under Details only once Wi-Fi access is on. On a phone each control is 44 px (`tests/phone-targets.test.ts`).

</details>

#### A unit's icon is its kind's

a coordinator a ship's wheel, an integrator two arrows joining, a releaser a rocket, a standing main a lighthouse, a train the locomotive, and a launched worker, scout, planner or reviewer a wrench, binoculars, a pencil and ruler, or a magnifier. The tower (control tower) and the head tower (crown) keep theirs, and a unit with no known kind keeps its position's icon (main, chatter, subagent). The icon is drawn from `unitIcon(role, duty)` (`gui/icons.ts`) wherever a unit's role icon was: the map's tokens and cards, the drawer, the dossier, the chat avatar, an alert's face, and the row of a box's main on the ally card (from the kind the box sends).

<details>
<summary>Details</summary>

A launched subagent's kind reaches the page as `Unit.duty`, read from the first `straw-boss { agent }` entry in the first 64 KB of its session file (the launch script's `PI_SUBAGENT_AGENT` stands in before its first turn). A resumed child, which pi-herdr-agents gives a new id and a `<name>-resume-<ts>.sh` script with no role, is found by the script that carries its `PI_SUBAGENT_ID`, then by that script's session file and the pane that runs it, so it keeps its name, its live mark, and its kind. Raven Keep and Storybook draw their own symbols for the seven unit kinds; trains keep the locomotive. Geek uses Standard's symbols.

</details>

#### Icons

Icons come from [game-icons.net](https://game-icons.net) by Lorc and Delapouite, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) (details in [`gui/ICONS.md`](../gui/ICONS.md)). Nothing is loaded from the network: no CDN, fonts, or runtime dependencies.

![The browser view changing state](straw-net-gui.gif)

## Pane balance

A second extension entry, `src/balance.ts`, keeps Herdr tabs even. When a pi starts in a tab (once per process, so `/reload` does not count) and after a pi quits and Herdr closes its pane, the panes of that tab get equal widths along each split, and stacked panes equal heights. It runs in every pi inside Herdr, joined or not, and leaves a zoomed tab alone. A pane that outlives its pi (a shell you keep) changes nothing.

<details>
<summary>Details</summary>

The work runs in `src/balance.mjs` as a detached `node` process: `balance.mjs now <pane>` at start, `balance.mjs after-close <pane> <tab>` at quit, because the quitting pi exits before Herdr closes its pane. It is started with `windowsHide`, so on Windows a detached console child gets no console window of its own. Each resize is planned from a freshly read layout, and a per-tab lock under the system temp directory (`pi-straw-boss-pane-balance/`) makes concurrent sessions take turns instead of applying the same change twice.

A local tower run's pi (started with `--sb-run`, or marked by the run mode when the server hands it a standing pane, `src/runmark.ts`) never starts `after-close`: its pane stays, so the helper would only wait out its 30 s. On Windows that wait mattered: Herdr starts `pi.cmd` with `Start-Process -Wait`, which waits for the whole process tree, so the pane showed no prompt until the helper ended and the next `herdr agent start` there ran into its own timeout. An ally run's pane is closed by the server as soon as pi is gone, so its pi keeps `after-close` and the tower tab is rebalanced as for any pane (the run mode marks the process `ally` once the claim says so).

</details>

## Blocked dialogs

```mermaid
flowchart TD
    d["An extension opens a dialog"] --> a["herdr:blocked<br/>active: true"]
    a --> b["Herdr shows the pane as blocked<br/>while the count is above zero"]
    e["The dialog ends"] --> z["herdr:blocked<br/>active: false"]
    z --> w["Count back to zero:<br/>the pane shows its state again"]
```

Herdr's pi integration shows a pane as `blocked` while its count of `herdr:blocked` events (`{active: true, label}` up, `{active: false}` down) is above zero, and pi's own dialogs emit nothing, so a session waiting on one looked as if it were working. A third extension entry, `src/blocked.ts`, closes that for every pi in Herdr, joined or not, subagents included. It relays two sources into `herdr:blocked`:

<details>
<summary>Details</summary>

- **rpiv's questionnaire**: `rpiv:ask-user:blocked`, once per open `ask_user_question`.
- **Every `select`, `confirm`, `input` and `editor` dialog of any extension** (an `mp-infra` command review, pi-robot-hand's selector), from pi's `ui_prompt_start` / `ui_prompt_end` events (pi 0.84.4 and later; on an older pi they never fire and nothing is relayed). This relay wraps nothing: pi wraps `ctx.ui` once per runner for all extensions and emits one pair per outermost dialog (the answer relay above wraps the same object again, and calls pi's wrapper, so the pairs are unchanged), so overlapping dialogs make one pair that spans from the first start to the last end, and a dialog that resolves, is cancelled, aborted, times out or throws ends it all the same.

  The label is `Waiting for your answer: <title>`, with control and format characters turned into spaces and the title cut to 80 characters (`<kind> dialog` when it has none). A session without a UI (print mode) gets pi's no-op `ui`, which is never wrapped, so it emits nothing; `/reload` and a new session load a fresh runner and a fresh relay, and the old ones are dropped with their runner.

Pi emits both events without waiting and walks the extensions one after another, so behind an earlier extension's slow handler a dialog's end can reach this relay before its start (measured against the real runner). The relay therefore keeps a signed count and reports blocked only while it is above zero: an early end and its late start cancel out, and the pairs it emits always alternate and end balanced. `custom` dialogs are left out on purpose: pi's own program status does not count them as blocking either, and the ones that do wait for the user report themselves (`ask_user_question`, `secret_drop`, the pairing QR overlay).

Because pi reports only the outermost dialog, a confirm opened while a `custom` dialog is already open is not reported either. A tool that reports its own dialog as well (pi-robot-hand's `robot_hand` selector, pi-ask-user's input) adds a second, balanced pair while it is open; Herdr counts both and clears them together. Skipping the relay's pair there would drop blocked when the tool's pair closes first while another dialog is still open. A blocked pane has no question to show, so the GUI lists it as waiting with "It waits on a dialog.", and its composer refuses a prompt while Herdr reports the pane `blocked`.

</details>

## The role pack

sb ships the pi-herdr-agents roles its agents run as: `worker`, `isolated`, `designer`, `writer`, `reader`, `scout`, `planner`, `reviewer`, `media-tester`, `visual-tester`, and `adversarial-reviewer`, in `roles/` (0.83.0 retired `watchdog`: [Watches](#watches)). A fifth extension entry, `src/rolepack.ts`, registers that folder on pi-herdr-agents' discovery event (`pi-herdr-subagents:roles:discover:v1`, API version 1) in every pi, subagents included, and drops it at `session_shutdown`. pi-herdr-roles carries the same names, so the two would collide and pi-herdr-agents would disable those roles: uninstall it. A global (`~/.pi/agent/agents/`) or project role of the same name still wins over the pack.

Each role's `tools:` line becomes the child's tool allowlist. `worker` and `adversarial-reviewer` have none and run with every tool. `/boss roles-check [folder]` compares every listed name with the tools of the session it runs in, plus the names only a child has: pi-herdr-agents' `caller_ping` and `subagent_done`, and sb's `thread_post` and `thread_wait` ([Review threads](#review-threads)). A name the session lacks fails, and so does a name only a parent has: sb's own tools (`PARENT_ONLY` in `src/tools.ts`, all registered outside a child) and pi-herdr-agents' `worktree_list` and `worktree_remove`. It reads sb's own `roles/` by default, starts no process, and refuses in a session started with `--tools` or `--exclude-tools`, whose tool list is narrowed.

### Watches

<a id="the-watchdog"></a>

A main or a train asks the sb server to watch one unit of the net with `boss_watch` (0.83.0, [spec](specs/2026-11-23-lite-b2-d-e-f.md) §3), and the server wakes it when it needs to act: no subagent watches, and the main checks nothing in its own turns. It replaced the `watchdog` subagent, its two tools `watch_read` and `watch_report`, the server's `watch-report` route, and `cli.mjs watch`, which now exits 2 and names `boss_watch`. A role named `watchdog` in a user's global or project folder still launches, as an ordinary child with no watch tools.

<details>
<summary>Details</summary>

**`boss_watch({ key?, quiet?, idle?, until?, stop?, everyChange? })`**. `key` is a unit key or a session id of this computer's net, or a teammate device's `link:` key (below). `quiet` and `idle` (`30m`, `2h`; at least `1m`) ask for `stalled` and `idle`; `until` is how long the watch lasts (`48h` by default for a standing main, `6h` otherwise; maximum `48h`); `stop: true` ends the watch on `key`; with no key the tool lists the session's watches with each one's newest state. It is refused for a chatter and a tower, in a teammate's turn, and while tower runs are off (`towerRuns.enabled: false`), because the workspace's tower identity sends the lines; like `call_tower`, it makes sure that identity exists. The server answers with the unit's state now, which the first change is measured against. One watch per session and key (a new one replaces it), at most 8 per session and 64 per server.

**Verdicts.** Each watch is a loop in the server over `watch-read`, the hold the watchdog's tool used (at most 45 s, then asked again), with the stamp `since` chained inside the server. By default, including for watches set before the upgrade, sb wakes the main for a block or question, a stall, idle, offline, disappearance, completion or failure, the end of a monitor or link wait, a stopped or failed train, or expiry.
Changes of mark, todo progress, passing steps and children starting or finishing while others run appear in the watch list and with the next wake.
Set `everyChange: true` for a line on each verdict but `unchanged`:

| `state` | When |
|---|---|
| `changed` | The unit's mark, what it is waiting for in the background (a monitor or a fired wake), a monitor's status or exit code, the todo progress, a train's state, step or wait, or a subagent's mark differs from what was last told. |
| `stalled` | `quiet` is set and the unit has not moved for that long: no change of its mark or note, no new tick, no new monitor line. It comes once per quiet spell. A subagent has only its mark and note to move. |
| `load` | A monitor's newest progress line carries a load over the monitor's own maximum (in practice a train's gate wrapper). It comes once per crossing. |
| `idle` | `idle` is set and the unit or main has read idle (a tower unit standing by, a main idle or done) for that long, counted from the first reading that found it so. It comes once per idle spell. |
| `waiting` | A link wait on the key opened or changed state: for a main of this computer, a wait it raised or claimed; for a device key, any wait with that device; for a box main, a wait it raised. |
| `offline` | A `link:` key whose device's last status is more than 3 minutes old (the page's stale rule). It comes once per spell. |
| `expired` | `until` has passed. The watch ends. |
| `gone` | The unit left the net, with the key of its successor when one took its place. The watch ends. |

The local board and watch show what an otherwise idle session is waiting for: a running monitor or a fired loop whose wake it has yet to finish handling. The watch shows the wait's age instead of reporting the session idle or stalled. A repeat fire does not restart the same wait. An expired loop clears its undelivered wake; if the loop drops a wake without announcing it, sb stops showing it after five minutes once the session is idle with no queued messages. When several states apply, the order is `gone`, `expired`, `offline`, `waiting`, `changed`, `load`, `idle`, `stalled`. Output lines, a monitor's last line, a note, ticks, and load readings under the limit wake nothing. The line is written by the code, on one line: `watch <key>: <state> · mark … · todo d/t … · monitor <id>: <status>[ exit n][, load x/y] · train … · subagents … · N link waits`; it carries no transcript, no path, and no monitor command.

**The readings.** The server judges on the readings the GUI takes of the net (every 2 s while a page is open, every 10 s otherwise). With the GUI stopped, the route reads the net itself every 10 s while any watch is open. A gap of more than 60 s between two readings (a sleeping Mac) starts the quiet clock again.

**Delivery.** The server sends the line on the `straw-boss/control` intercom channel as the workspace's tower identity (`sb-tower-<ws>`), the channel a tower's close ask uses, and waits 10 s for the main's answer. The main takes a line only from its workspace's tower identity and hands pi one custom message (`straw-boss-watch`) with `triggerTurn` and `deliverAs: "followUp"`: an idle main gets a turn, a busy one gets it after its turn ends, and it never steers. A line the session did not take is tried again a minute later. An ending (`gone`, `expired`, a ward's `finished` or `dead`) keeps the id it was found with on every try, so a main drops one it already took, and is tried until the session takes it; it is logged and the watch ends untold only when the session has been off the net for 15 minutes or after 6 hours of tries.

**Rate.** At most one message per watch a minute, and only the newest state: a line waiting for its minute is replaced by a newer one, and one equal to the line last sent (the same state and facts) is dropped. At most 12 messages per session an hour across its watches; the changes after them are held, and when the hour turns one line names how many there were and the newest state of each watch they were on. `gone` and `expired` always go out and count.

**Lifetime.** The watches are kept in `watches.json` in the server's folder with what each last told, so a server restart keeps them and repeats nothing (the first verdict after it is a `changed` with the same facts, which is dropped). A watch ends at `gone`, `expired`, or `stop`, or when its session has been off the net for 15 minutes; a revived main keeps its session id, and its watches with it. A session listens on the channel from its first `boss_watch`, and again at each join that finds a watch of its own on the server, so a `/reload` keeps receiving.

**A teammate device's keys** (`link:`, [spec](specs/2026-11-21-box-mac-waits.md), §5). `link:<short>` is a device as this computer's Link holder last heard it in `unit-status` ([What the box reports](#what-the-box-reports)), `link:<short>/<unit>` one of its tower units, and `link:<short>/main/<handle>` one of the mains it shows this computer. The reading costs the device nothing: it is the latest status in memory. Its view is the device label and short id, the unit rows (`state`, the report's first line, `monitors`) or the main's `state`, `name`, `kind`, its `mains`, a device's `board` (online, entries, capacity points, budget, paused count), and its open `waits`; texts are cleaned and cut as a card cleans them. What wakes `changed` is content: for `link:<short>` its mains' states and its board's entries (each main's `now` and items), and whether the board is online. A change in capacity alone does not wake the watch; a refresh, a tower run's state, and its report wake only `link:<short>/<unit>` (2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md)). The line names the device's mains by state and its board (`mains 3 (2 working, 1 idle) · board 3 entries · capacity 2/6 pts`). A device the holder has not heard from in 30 minutes, a unit or a main no longer in its status, is `gone` (an unknown key is refused at once).

**The standing hint.** A `coordinator` main that starts a watch with `boss_watch` gets one line, once per session, on that call's result: its job looks like a standing watch, and `boss_duty standing` makes it its kind. sb never switches the kind itself.

For one release the server still answers `watch-read` (a watchdog child of an older build calls it), and answers `watch-report` with `watch-report is retired in pi-straw-boss 0.83.0 …`.

</details>

### Review threads

`boss_pair` reserves the worker and reviewer names on `T<n>`. The main launches only the worker. When the worker posts `review`, the sb server wakes the owning main to start the reviewer. The two children then discuss repairs directly ([spec](specs/2026-12-16-deferred-review/spec.md)).

<details>
<summary>Details</summary>

**`boss_pair({ worker, reviewer, rounds?, item? })`**. The names are the ones the main then gives `subagent`; `rounds` is how many repair rounds the thread allows, 1 to 3 (default 3); `item` names the work item the pair is for, a todo uid or `<session8>#<id>`, which the [event ledger](#the-event-ledger) and pi-evals join the thread to. The server numbers each main's threads `T<n>`. Both briefs include the line `Thread: T<n>`. The main reads the request on `board_read` and supplies its current `review` revision to `subagent` with the reserved reviewer name and role. An early launch returns `deferred` without a child, pane, capacity ticket or run charge. A new pair needs an active sb host (check `/boss doctor`). A chatter, a tower and a teammate's turn cannot open a thread. Each main can have up to 8 open threads, with distinct names. The tool is registered with the net tools at the join, so a main has it from its session start.

**Membership.** A child proves which main dispatched it as the 0.80.0 watchdog did (`src/server/childtie.ts`): its `PI_SUBAGENT_SESSION`, `PI_SUBAGENT_ID`, and `PI_SUBAGENT_ACTIVITY_FILE` must resolve to a launch or resume script in that main's artifacts folder, and the script's name (pi-herdr-agents' `safeName` of the `name` given to `subagent`) must be the thread's worker or reviewer. Another child of the same main, a child of another main, and a child whose run is done are refused. The control socket carries no peer credentials, so a process of the same user can still post a false message to that one thread.

**The child's tools.** sb registers `thread_post` and `thread_wait` in every child, in Herdr or not, inactive. At the child's first run, before its first model call, it asks the server whether it is a member (`thread-member`): a member gets both tools in its active set, and any other child has them taken out, even if its `tools:` line names them, as it does for `reviewer`, `writer` and `reader`. The answer holds for the session, so the tool list does not change after the first call. `thread_post({ thread, to, tag, text, refs? })` posts; the server writes the number `#n`, the time, and `from`, the member the tie proved. `thread_wait({ thread, since? })` returns at once with the posts that name the caller after `since` (by default where its last wait ended), or with `closed: { by, tag, at }`. Otherwise a worker waiting before the first request gets `guide` immediately: finish verification, then request review. A queued test has its own completion signal. If both members wait for posts, `guide` releases the reviewer after `review` or the worker after `fix`, regardless of who waited first. A `note` does not change the turn. The server holds a valid wait up to 45 s and the child asks again, for at most 50 minutes. It moves the activity file at each re-poll, so pi-herdr-agents' hang advisory stays quiet; an abort or a message that arrives ends it, and a server that does not answer is asked again (`src/holdpoll.ts`, the loop the watchdog's `watch_read` ran). A waiting child spends no tokens.

**A monitor ends during the wait.** `thread_wait` reports the caller's own monitor status at the next server reply or request timeout (55 seconds), after any posts, closure or guidance.
If the notice is already pending, the child checks the thread without starting another hold.
After five minutes without a start, output or signal, the wait reports the monitor's status as unknown once, even if the command is still running.
A later exit still reaches the caller, and a later `onDone` message refers to the same execution.
Check the original process, receipt or logs for the same job and revision. If the result or side effects remain uncertain, tell the main without rerunning the command.

**Rules the server keeps.** Only the worker posts `review` to the reviewer. For code, give the branch, head commit and worktree path. For prose, the `writer` gives the finished draft's path, even if it hasn't changed or hasn't been committed. The main launches the `reader` in the same worktree. Only the reviewer posts `fix` to the worker or approves with `done`. Each `fix` is one repair round; a `fix` past `rounds` is refused, and the server closes the thread `blocked` with "N repair rounds used". `done` (the reviewer's approval) or `blocked` (either member) closes the thread, and every later post is refused. No post for 2 hours, 24 hours since the pair, or a member whose run ended without a close (its activity file says done or is gone) closes it `blocked` with the reason, as a post from `sb`. `main` may be named only with `done` or `blocked`; mentions route only, and a member's wait returns only the posts that name it, never its own. Texts are 1 to 4,000 plain characters, at most 200 posts a thread.

**The main's wake.** The second distinct invalid wait on one turn alerts the main once without closing the thread. A retry of the same call does not count. The server retries undelivered review requests, sends one reminder for an unclaimed request after a minute and recovers open requests after restart. A receipt is not a start. If the engine refuses before dispatch, the host records the failed attempt in the owner's session so it can repeat a lost release for that claim. A missing acknowledgement after dispatch leaves the claim open. Restarting the server or finding no child in the registry does not authorize another launch. An exit without a verdict requires a new pairing. On `closed`, each member cites posts as `#n` in its final report and ends. A child needing a decision posts `blocked` before `caller_ping`.

**Reading.** `board_read({ thread: "T<n>" })` and tool progress show the reviewer state, who is waiting for a post, why, for how long and who acts next. Other activity is unknown. The board also gives the posts, newest last within 16 KB, in one frame whose every line starts with `| `, so a child's text cannot pass for sb's; `<owner8>/T<n>` reads another main's thread on this computer (a successor reads its predecessor's). A teammate's turn cannot read them.

**Storage.** `threads/<owner8>/T<n>.jsonl` in the server's folder holds the posts (append-only, mode 600) and `T<n>.json` the owner, members, rounds, the members' activity files, the `item`, the launch claim and repeat-wait record in `gate`, and, once it closed, `closed` (ms) and `closedAs` (`done`, `blocked`, or `abandoned`). The round count, the last post, and the close are read back from the posts, so a server restart keeps every thread; a closed thread's files go 7 days after its close.

</details>

### The event ledger

sb appends what happened to a work item's waits and threads to a ledger it never prunes (2026-11-26, [spec](specs/2026-11-26-event-ledger.md)), so that pi-evals can tell later where an item waited and on whom. The wait cards, the tower's queue, and the boards keep only their recent state; the ledger keeps every event as one line of ids, kinds, and times.

<details>
<summary>Details</summary>

**The file.** `ledger/<YYYY-MM-DD>.jsonl` in the state folder (the UTC day of the event, mode 600), one line per event: `{ v: 1, at, kind, id, session, workspace }`, and `why`, `item`, or `by` where the kind has them. It never holds message, question, card, note, or summary text: an id that is not id-shaped is `null`, and a `why` or `by` outside its kind's set is left out. sb never prunes or rewrites it.

**Who writes it.** The process that owns the event. The sb server writes the waits (every write of the tower's memory compares each wait before and after), the link waits (the router's one ledger change), and the review threads. A session's extension writes `call_tower` (after the tower took it, its id intercom's request id), `wrap` (each `boss_wrap` call), and `handover` (the successor's session id). A write that fails never fails the act: it is told once, in the server's log or as a warning in the session.

**The kinds.** `wait_raised`, `wait_parked`, `wait_answered` with `by` (`terminal`, `gui`, `phone`, `box`: a box's controller, or `tower`: a message the tower took that names the wait), `wait_returned` (a card auto mode's end gave back between 2026-11-21 and 2026-12-06), and `wait_closed` for a wait that ended with no answer (`why` `resolved`, or `dropped` when it left the memory), for a wait `W<n>` with its raiser as the session; `link_wait_open` and `link_wait_done` for `L<n>`, with an out wait's raiser or the main that holds an in wait; `thread_open` and `thread_close` (`why` `done`, `blocked`, or `abandoned`) for `T<n>`, with the owner main and the `item`; `call_tower` (`why` `milestone`, `shared`, or `blocked`), `wrap` (`why` `wrapped` for the boss's approval, `auto-wrapped` for automatic approval, or `refused`; older `auto` entries meant auto mode prevented wrap-up), and `handover`. A secret card's first step is no answer; its later done is.

</details>

### Wrapping up an idle main

A coordinator or integrator main whose work is done asks the boss in its own pane before it closes (2026-11-25, [spec](specs/2026-11-25-idle-wrap-up.md) part 1): sb nudges a main idle for 30 minutes once, and `boss_wrap` asks, reports, and closes. Auto mode and unattended devices normally approve wrap-up. If nobody has claimed work this main or a predecessor posted to the pool, only the boss can approve, except for items whose `until` is still in the future.
The summary lists each such item by ID and deadline.
If the deadline passes while the confirmation is open, sb stops the wrap so the boss can decide on the newly due work.

`/boss wrap` at the pi prompt offers two destinations for unfinished personal todos, including ready work.
`/boss wrap save [summary]` moves the whole batch to the project's local `ttt` backlog; `/boss wrap leave [summary]` keeps the original todos in this conversation.
Only at the user's request may the main call `boss_wrap` with `mode: "save"` or `mode: "leave"` and a required summary.
An idle nudge never selects a mode, and the waiting-only `backlog` preview and token cannot be combined with `mode`.
Both entries check the full branch, claims, owed replies, handoffs and running work before acting.
Manual approval stays in the local terminal; Escape cancels even if auto mode starts during the prompt.
The report includes the destination and count, not the task text or evidence.
Retry an interrupted save in the original session and project with the original summary (or keep it omitted): sb checks the records and the Ledger move receipt before reporting, and refuses `leave` while a save needs recovery.
If the tower accepted the milestone but the session stayed open, resolve the blocker and use `/boss close`.
When you reopen the same branch, sb skips the batch whose move it recorded as reported to the tower.

<details>
<summary>Details</summary>

**The nudge.** The main's own session keeps the clock (`src/idlewake.ts`), since it sees each turn start and settle: idle starts when a turn settles, and it looks once a minute. If every open todo has a `waitsOn` or a future `until`, the main stays asleep. Otherwise after 30 idle minutes one `straw-boss-wrap` starts a turn, even in auto mode. For new permission requests it follows the same rule as a capacity notice. Never repeat an unanswered or refused request. Only explicit approval clears the matching wait: resume just that work in the same turn and respect other waits. Continue independent authorized work and record external blockers in `metadata.waitsOn`; if done, answer the intercom asks it owes, remove its worktrees, complete or delete every todo, stop its monitors and loops, write a daily memory entry if it has a memory tool, then call `boss_wrap`. The turn the nudge starts is not new work, so the next nudge comes only after a turn of other work and 30 more idle minutes. It goes only to a main that entered sb's workflow (`src/engaged.ts`; boss 2026-12-05): one a tower or a main opened, one with an sb mark of its own (a kind set with `boss_duty`, a rotation, a handover, a revive, a wrap) or a todo list, or one that made a call that succeeded of `todo` create or import, `subagent`, `subagent_resume`, `boss_pair`, `pool` claim, `boss_promote`, `boss_fork`, `boss_duty`, or `call_tower`; that call writes an `engaged` mark into the session's entry, so a reload or a resume keeps it. A plain chat session the guard made its tab's main is never nudged. None goes to a standing main, a releaser, a chatter, a train, a tower, or a main opened for a teammate's device, and none while a dialog is open or Herdr shows the pane blocked, while a monitor, an active loop, a `boss_watch`, or a subagent of the main runs, or while pi has messages queued. A standing main and a releaser get a wake of their own instead (2026-11-26, [standing spec](specs/2026-11-26-standing-prompt.md); the releaser since 2026-12-23): idle 2 hours with nothing armed (no `boss_watch` watch, `link:` keys included; no running monitor; no active loop of any trigger, cron included; no subagent), one `straw-boss-arm` message: `sb: you have nothing armed (no watch, monitor, or loop). Re-arm what you mind from your handoff or board, or say on your board why nothing needs watching.` It comes once per idle period, again only after a turn of other work and 2 more hours, and under auto mode too, since a standing main runs unattended. A watch list that does not answer (the sb server down) counts as something armed, so no wake comes until it answers.

**`boss_wrap({ summary })`**. The summary is one paragraph of 1 to 800 characters. It is refused for a standing main (only the boss closes it), a chatter, a train, a tower, a main opened for a teammate's device, in a teammate's turn, and outside auto mode with no terminal to ask in; then one refusal names every todo that is not completed or deleted, by id (with pi-todo-ledger, also what each one lacks from its `todo:phase` read afresh: `completable now`, the commands without a green run on the head, the verdicts not recorded, or the reason), messages queued in pi, and everything that runs (a dialog, a monitor, a loop, a `boss_watch`, a subagent). The refusal and the wrap's result also list the ledger's cleanup lines for merged branches of the session's todos (`todo:branches`: `git -C <repo> worktree remove <path>` and `git -C <repo> branch -d <ref>`, never a force form) and the branches it keeps; sb runs none of them (`src/wrapledger.ts`). For unclaimed posts with no future `until`, including those waiting only on links, the confirmation lists each ID, subject and intended recipient, plus the paths of the session’s recorded worktrees that still exist. Without a terminal the tower takes the question to the boss and the session stays open. With no such posts, auto mode or an unattended device can approve without a terminal. Otherwise sb asks the boss with a confirm in the main's pane (`Wrap up <name>?` over the summary), so Herdr shows the pane waiting and the GUI relays it as any dialog. No, or Esc: nothing closes, and no nudge comes this idle period. After Yes (or auto mode turning on during an ordinary confirmation), the same checks run again, since the dialog may stand for hours, and a message that queued or something that started meanwhile closes nothing and sends nothing; else it sends the summary to the workspace's tower with `call_tower` `why: milestone`, `reply: false`, and as a plain intercom message to the session a tower opened the main for (its `sb_opened_by`); clears the board; and closes as `/boss close` does, so pi quits when the turn ends and its own pane closes, never its tab: a pane beside it (a worker, a shell of the boss's, another main) and the tab stay, and Herdr closes the tab once no pane is left in it, and the workspace once no tab is (boss 2026-11-27). A tower that does not take the milestone closes nothing, and the result says so. The daily memory entry is the agent's, written before the call (the nudge says so); sb depends on no memory extension. Since 0.91.0 `prompts/main.md` carries no wrap-up rule: the steps reach the main with the nudge and `boss_wrap`'s own description and results (boss 2026-11-25: 「收工規則也可以在提示收工的時候再給」).

</details>

## Sidebar net view

The optional Herdr plugin in `herdr-plugin/` (id `wayne930242.straw-boss`, action `net`) toggles the sidebar's Agents list between Herdr's own view and a net view. The net view lists the head tower's workspace first when it exists (its row is the crown tab's pane, and focusing it shows the standing pane, where Enter talks to the head tower), then the other workspaces in Herdr's order. In each workspace the tower comes first, then the tabs in their order, and in each tab the main agent and then the chatters. Every subagent sits directly under the session that launched it, including one that pi-herdr-agents opened in a worktree sub workspace.

Agents the net does not know come last, in Herdr's workspace, tab and pane order, so nothing is hidden and an agent that waits for you stays on the list. The sidebar header reads `net` while the view is on. The view is on by default: the plugin turns it on when the Herdr server starts, and the key switches it off and on again. The same order drives the collapsed sidebar, the mobile list, mouse targets, and `focus_agent` numbering and next/previous navigation. The view changes no notification or attention count.

### The tower between runs

A tower the sb server runs has its row while its standing pane stands, a run live or not (the pane closes once the tower is idle and no card waits for the boss: [When the pane closes](#when-the-pane-closes)): the server reports a stand-in agent `tower` on the standing pane (idle, with `standing by`, `3 queued` or `held` as its message; working, with `working`, while a run of the workspace handles something and the prompt stays in the pane, as with headless runs; blocked, with `2 cards wait` first, while its wait cards wait for the boss; the head's pane counts only its own) while the tower prompt runs there ([The standing pane](#the-standing-pane)), so the row sits first in its workspace as the tower's mark and `agent.list` shows it. It is a row and nothing more: no net, dashboard, closer or reaper check counts it as an agent, a main, or a chatter, and an idle report starts no toast, sound, or attention count of its own; one that follows `working` or `blocked` is Herdr's done until the boss looks, as for any agent that finished. A blocked one is Herdr's own waiting state, with whatever attention Herdr gives it, and the workspace's rollup follows it, so the dashboard's tower row and the page's base show waiting; the page's tower unit stays idle between runs and raises no alert of its own (the cards are its alerts already). A run whose pi starts in the pane replaces it with pi's own row, and it comes back when the run ends. An ally run's pane is a row too, right under the tower (`[ally] <device label>`, see [Ally runs](#ally-runs)).

<details>
<summary>Details</summary>

**The tokens.** Every session in the net writes display tokens next to `sb_role`, in the same report, on the same 4 minute refresh and with the same 10 minute TTL. It writes them on the panes of the subagents it launched as well, because those never join and write nothing themselves. A session that ends clears its own and its subagents'.

- `sb_order` is the sort key. A tower's is `WWW.0`. A main agent's or chatter's is `WWW.1.TTT.R.PPP`: `WWW` is the place of its workspace among the base workspaces (a sub workspace does not count, and the head tower's workspace is `000` while it exists, so the base workspaces then start at `001`), `TTT` the place of its tab in the workspace, `R` is `0` for a main agent and `1` for a chatter, and `PPP` the place of its pane in the tab.

  Two more places sit between the tower and the tabs, for the merge train (see [Merge train](#merge-train)): the integrator, the main whose `train` todos made the project's `yard.json` (the yard names its session as writer, and that writer's process still runs), is `WWW.05.TTT.0.PPP` and the chatters of its tab `WWW.05.TTT.1.PPP`, with the place of its tab among the workspace's tabs as `TTT`, so its tab moves up under the tower and two integrators in one workspace are two blocks, each chatter right under its own main; a train is `WWW.06.YYMMDDLL.HHHHHHHH`, the year, month and day of its code and its letters left-padded with `0` (`2026-11-06-m` is `2611060m`, `2026-11-06-aa` is `261106aa`), then the first eight hex digits of the SHA-256 of its project's name, which only breaks the tie between trains of two projects that have the same code.

  The tower's subagents (`WWW.0.NNN`) come first because `.` sorts before digits, then `WWW.05`, then `WWW.06`, then the releaser's tab (`WWW.07.TTT.R.PPP`), then the ordinary tabs (`WWW.1`). A train's key depends on its own code and project alone, so a train that ends moves no other row and only the `focus_agent` numbers after it shift; one-letter codes sort before two-letter ones. A train's reviewer is one segment below its train, as any subagent. Each subagent adds one `.NNN` segment, its place among the live and finished subagents of its launcher, at any depth (the dashboard lists eight per session, the keys cover every live one).

  Every number is zero-padded, so plain string order is numeric order, and a subagent's key sorts after its launcher's and before the launcher's next sibling's.
- `sb_mark` says what a session on the net is, in a few characters: the glyph of its kind alone for a main agent (since 0.74.0: a ship's wheel, nf-md-ship_wheel U+F0833, for a coordinator, the code-fork below for an integrator, a rocket (fa-rocket U+F135) for a releaser, a lighthouse, nf-md-lighthouse U+F09FF, for a standing main, with a star after it when that main is its project's lead; a star alone, Font Awesome's U+F005, when the main's kind is unknown), a person alone (Font Awesome's, U+F007) for a chatter, and for a subagent the glyph of the kind its launch script names (`PI_SUBAGENT_AGENT`) alone: a wrench (nf-md-wrench U+F05B7) for a `worker`, binoculars (nf-md-binoculars U+F00A5) for a `scout`, a pencil and ruler (nf-md-pencil_ruler U+F1353) for a `planner`, and a magnifier (nf-md-magnify U+F0349) for a `reviewer`.

  A subagent whose role is none of those, or whose launch script is gone, is `[sub] <launcher>`, with the launcher's name cut to 24 characters. The glyphs are the ones the page draws as icons ([Browser view](#browser-view)) and were checked against the glyph names of Nerd Fonts 3.5.1. The pane of an ally run (a Straw Link message worked by the sb server) has `[ally] <device label>`; its key, branch and name are written by the sb server for it, like a subagent's by its launcher (see Ally runs). A tower has none: its tab already carries the radio tower glyph.
- `sb_mark` also marks the integrator with Font Awesome's code-fork (U+F126) alone, and a train with its train glyph (U+F238) and the short code (`\uF238 1106m`). Both come from the trainboard files by the session's own record, not from any token on a pane: the integrator is the session a live `yard.json` names (a yard whose writer process is gone names no one), the train is the one whose pane the tower opened for the code.

  A chatter of the integrator's tab asks the intercom's list where the sessions the live yards name sit, and takes the integrator's place when one of them is in its own tab (Herdr says which tab a pane is in); it re-keys at its next refresh after the yard changes. The mark and the place are display only: a train's own shell can write a yard that names a live session.
- `sb_step` is on a train alone: the glyph for its current step's state (hourglass U+F254 waiting, play U+F04B running, check U+F00C passed, times U+F00D failed, undo U+F0E2 rolling back) and the step's kind, at most 24 characters. The current step is the lowest one in progress, else the newest that completed, read from the train's own board (validated, so the kind is one of the known words). The train writes it 5 seconds after its board changes (same-process writes notify the train directly; it also watches the project's trainboard folder and checks once at startup), besides the 4 minute refresh; control and direction characters are stripped. Every other agent carries none, and a session clears the one a pane kept.
- `sb_main_tab` is a main agent's tab label and `sb_tab` a chatter's, one token per role because a Herdr rule sees only its own token, so a row colors each by role. A chatter's keeps the `sb_tab` name it has had since 0.7.2, so the row works with sessions that have not reloaded; every other agent carries neither.
- `sb_indent` is on a subagent alone, and is the branch to it from its launcher, drawn like the worktrees in Herdr's Spaces panel: `├─` while a later subagent of the same launcher is marked, `└─` on the last one. Subagents of one launcher are siblings at every depth. A tower, a main agent and a chatter carry none, and a session clears the one a pane kept from when it ran a subagent.
- `sb_name` is on a subagent alone, and is its own name as pi-herdr-agents shows it, cut to 24 characters like the launcher's name in `sb_mark`. The name comes from the pane's Herdr label while it has one, else from the launch script's name. Herdr keeps the label in the server's memory too, so after a new server the label is gone and a row would show only the workspace's name; the token comes back with the others (see below) and a row can show it instead. A tower, a main agent and a chatter carry none, and a session clears the one a pane kept from when it ran a subagent.

The tokens rest on Herdr's order as of the session's last refresh, so moving a tab or workspace shows in the net view within 4 minutes, and a subagent that has a new sibling gets its `├─` at the next refresh. A subagent is marked while its pane runs pi: its launcher publishes again 3 and 15 seconds after a `subagent` or `subagent_resume` call returns, so a new subagent hangs under it within seconds, and its tokens go at the next refresh once it has finished. A subagent whose pi Herdr has not detected by then (it waits at pi's trust prompt, say) is marked when Herdr reports it, not at the next refresh.

While a launched subagent has no pi pane, its launcher keeps one `events.subscribe` connection open for `pane.agent_detected` and `pane.updated` (the two events that can turn a pane into a pi on the subagent's session file), and a burst of them, from a pane the launcher has not marked, sets one timer of 1 s that reads Herdr once. The reading writes only the subagents' tokens, and only when they differ from the last ones written, so events that change nothing cost one reading and no write.

The connection closes as soon as every launched subagent has a pi pane, and with it a session that launched none holds none; a subagent that finished in the last 10 minutes has no pane either, so the connection stays that long after it. The 4 minute refresh stays as the safety net, and a subagent's tokens still go at the next refresh once it has finished.

</details>

### A new Herdr server

Herdr keeps pane and workspace tokens in the server's memory, so a server that takes over (a live handoff during an update, or a stop and a start) begins with none of them, and the net view would stay unsorted, and a tower would look absent, until each session's next 4 minute refresh. Every session that can join the net, and every tower, therefore keeps one `events.subscribe` connection open on Herdr's socket, only to see it close; it asks for `workspace.renamed`, which almost never happens, so the connection carries no traffic and costs nothing while the server runs.

<details>
<summary>Details</summary>

When it closes, the session reconnects after 0.25 s, 0.5 s, 1 s, and then every 2 s, and when a server answers, it writes everything again at once: first, for a tower, the workspace token `tower` and its own `sb_role`, which is how another session finds the tower (without them a `call_tower` in the gap would open a second one), then the full publish of the 4 minute refresh (its role and net tokens, and the marks of the subagents it launched). The first connection of a session is no takeover.

A session that has not finished joining (or a tower that has not taken its role) writes nothing on a takeover, and a subagent and a session in a sub workspace hold no connection.

</details>

### A Herdr restore

```mermaid
flowchart TD
    r["herdr server stop,<br/>then a new server"] --> p["Herdr starts a new pi in each<br/>restored pane: pi --session file"]
    p --> c{"Same pane, tab, and workspace<br/>as the recorded role?"}
    c -->|"yes"| t["The session takes its role back"]
    c -->|"no"| m["It stays a chatter"]
```

After `herdr server stop` and a new server, Herdr (with `[session] resume_agents_on_restore`, on by default) starts a new pi in every restored pane as `pi --session <file>`: the processes are new, the pane and tab ids and the session file path are the same, and `STRAW_BOSS_ROLE`, the tokens, and (for a session that had no conversation yet, since pi writes its file only after the first message, and gives the resumed one a new session id) the `straw-boss` entry are gone. Without more, every resumed session would come back a chatter: the PM who quits the app and opens it again would lose the tower and every main.

<details>
<summary>Details</summary>

A tower and a main therefore record their role in `roles/<hash of the session file>.json` of the state directory (role, pane, tab, workspace, and for a main the pane's terminal), when the tower takes its role and when a session becomes its tab's main, and drop it when the session is closed on purpose (the GUI's quit, `/boss close`, a tower asking an opened main to quit, a second tower yielding).

A session that starts in the pane, tab, and workspace it recorded takes the role back: the tower starts as the tower once Herdr lists its pane in a tower tab (below), which writes its tokens and the workspace token with the new session id, and the main joins and promotes itself, refused as always when the tab already has a live main (and then it drops its record, since it stays a chatter).

A session in another pane, tab, or workspace than it recorded, one with no record or a record that cannot be read, and one a user closed on purpose stays a chatter, and nobody takes the role from a record without the pane, tab, and workspace it names. A main needs one more proof, that a restart happened: Herdr gives a restored pane a new terminal (`terminal_id` of `pane current`, while the pane id stays), and the record names the terminal the main ran in.

A pi started in the same terminal, after a `/quit` and a `pi --session` or `/resume` of the same file in the still-open shell, is no restore: it stays a chatter and drops the record, so the next real restore does not give the main role to a session that never held it. A tower and a train need another proof, since 0.75.0: **a record and a saved entry only claim the role, and Herdr proves it.** Both are files the session's own shell can write, so a chatter that wrote `{"role":"tower"}` into its record, or a tower entry into its session file, used to start as a tower at its next `/reload`, `/resume`, or restore.

Now a session is a tower only when its process was started as one (`STRAW_BOSS_ROLE=tower`, or a tower earlier in the same process) or when Herdr lists its pane in a tab labelled with the tower glyph, which a restore keeps and no file holds (the proof the server seats its own towers by), and no other pane of that tab runs an agent; a train's entry or record counts only in the tab labelled `train <MMDDx>` for its code, and at a `/reload` the entry must also equal the `sb_train` token its pane kept.

The label is asked with the workspace check at the start, so a tab list that fails proves nothing: the start stays unplaced and is asked again, and nothing joins meanwhile. A claim that is not proven starts a chatter (a train: no train) with one warning that names the file and the tab; so a tower's session file resumed in an ordinary tab is a chatter, and a restored tower or train whose tab was renamed away from its label comes back a chatter.

`boss_rename` and a main's label in `boss_open_main` refuse those labels. `STRAW_BOSS_ROLE=tower` itself is outside the guard: any shell can set it. A main has no such tab (its label is its own name), so its record stands on the checks above ([spec §29](specs/2026-11-07-train-workers.md)).

A main a tower opened (see [Closing an opened main](#closing-an-opened-main)) records its `sb_opened_by` marker too, and a restored main writes it back and registers the control channel again, so the restored tower of its workspace can close it as before: the restore is a plain start, which has neither the pane's tokens nor the opener saved in the session, and the right to close rests on the tower token of the main's workspace when the tower asks (the rule above), which a new tower session holds again once it is back.

The record counts only where the main ran (the same pane, tab, and workspace), so a main restored in another workspace has no marker, and a main the boss opened has none to bring back. The terminal is required for a main: a Herdr that reports no `terminal_id` for the pane gives it no restore, and the session warns once at its start. Herdr may reuse a pane id, so the record also names the session file, and the guard waits for a pane only while the `agent_session` Herdr reports for it (when it reports one) is that file.

A tab has one main record: the session that becomes the tab's main deletes the others for that tab, so a main that `/boss` or the guard demoted does not come back as a second main whichever pi starts first; if an older record is left beside the new one (written by an earlier version), a restore honors only the newest. A record is not dropped when the guard turns a main back into a chatter, nor by a plain `/quit`: a Herdr stop looks the same from inside the process, and the tower quitting just ahead of its mains demotes them first. The guard that crowns a tab's first chatter when the tab has a tower and no main (see the guard above) waits for the main a restore is bringing back: while the tab's main record names a pane that now runs in a new terminal, it crowns nobody, for 30 s from its first look at that pane.

Without the wait the first pi to join a restored tab would be crowned over the recorded main, and the recorded main would then find the tab taken. A main that came back this way does not open a tower (the first main of a workspace normally does): its tower is coming back too, and a base whose tower does not return clears its mains after the guard's grace as it always does. A record untouched for 90 days is deleted when another is written; that tidying, and the deletion of a rival main record, cannot fail the write of the record itself.

The connection and the retry timer never keep pi alive, and `session_shutdown` closes them: a `/reload` leaves one connection, the new instance's, and a session started again in the same instance replaces its connection. A server that refuses `events.subscribe` is treated like one that is gone, so the session retries every 2 s without effect and keeps the 4 minute refresh as before. The sidebar plugin needs nothing more: its startup hook turns the view on when the server starts (before any token exists), and Herdr 0.9.4 and later sort the view again when tokens change.

The subagents a restore brings back are another matter: each comes back as a plain pi without the extension that makes it a child, and its launcher is asked to resume it (see [Subagents a Herdr restore brought back plain](#subagents-a-herdr-restore-brought-back-plain)).

</details>

### Sidebar rows

The tokens also show the roles in Herdr's own grouped view, which a plugin cannot reorder. Add them to a row of `[ui.sidebar.agents]` in `config.toml`. `$sb_indent` goes before the state icon, so a subagent hangs under its launcher as the worktrees do in the Spaces panel; Herdr puts its own ` · ` after it, and an agent without the token shows nothing. `$sb_name` goes right after the state icon, so a subagent row says which subagent it is even when Herdr has lost the pane's label, and `$sb_step` after it shows what a merge train is doing.

<details>
<summary>Details</summary>

Every glyph sits in the first row; the `[sub]` mark of a subagent with no kind stays hidden because the branch already says what it is, and a subagent's kind glyph shows, since the branch does not. The snippet bolds the glyphs of the main kinds and leaves the colors to your Herdr theme; add an `fg` to a rule to color a mark. Herdr drops a row whose every item is empty, so the second row, the tab label from `$sb_main_tab` or `$sb_tab`, gives a main agent and a chatter a second line and leaves every other agent one line; give the two tokens the colors of the star and the person. The first row leaves out Herdr's `tab`, which the second row carries.

```toml
[ui.sidebar.agents]
rows = [
  [
    { token = "$sb_indent", dim = true },
    "state_icon",
    { token = "$sb_name" },
    { token = "$sb_step" },
    { token = "$sb_mark", rules = [
      { starts_with = "[sub]", hide = true },
      { starts_with = "\uF005", bold = true },
      { starts_with = "\uF007", bold = true },
      { starts_with = "\uF126", bold = true },
      { starts_with = "\uF238", bold = true },
      { starts_with = "\U000F0833", bold = true },
      { starts_with = "\U000F09FF", bold = true },
    ] },
    "machine", "workspace",
  ],
  [{ token = "$sb_main_tab", bold = true }, { token = "$sb_tab", bold = true }],
]
```

Herdr's default has a second row with the agent name; put `"agent"` back in a row of its own, or in this one, if you want it. The token colours take hex values only, so add an `fg` to a token or a rule to taste. `herdr config check` accepts the snippet, and `herdr server reload-config` applies it.

**Install.** Link the plugin from a checkout and bind the action to a key. Herdr runs the startup hook when a server starts, not when a plugin is linked, so a server that is already running shows the view after one press of the key, after the next agent Herdr detects (the `reapply` event hook, below), or after a restart:

```bash
herdr plugin link /path/to/pi-straw-boss/herdr-plugin
herdr plugin action list --plugin wayne930242.straw-boss
herdr plugin action invoke wayne930242.straw-boss.net
```

```toml
[[keys.command]]
key = "prefix+alt+n"
type = "plugin_action"
command = "wayne930242.straw-boss.net"
description = "toggle the straw net view"
```

`prefix+?` lists the keys that are taken, `herdr server reload-config` loads a new binding, and `herdr plugin unlink wayne930242.straw-boss` removes the plugin. The plugin needs Herdr 0.9.5 or newer (the view probe is checked on it) and node; on Windows it reaches Herdr over its named pipe and has its own action, `net-windows` ([Windows](#windows)). The tokens come from the sessions, so a session that still runs an older pi-straw-boss (before 0.6.5) has none until pi reloads it, and sorts after the others.

</details>

### How the view works

The view is one `agent.view.set` request on Herdr's socket, which the CLI has no command for, sorted by the `sb_order` token ascending, then by Herdr's workspace, tab and pane order. Herdr sorts a present value before a missing one, so agents without the token come after the net, and among themselves in that place order. The plugin writes no tokens of its own. Herdr servers before 0.9.4 do not sort an installed view again when tokens change (0.9.4 does): the order stays as it was at the last install until the view is switched off and on again, so press the key twice to refresh it.

<details>
<summary>Details</summary>

**On at start.** `[[startup]]` in the manifest runs `net-view.mjs startup` once after the server has restored its session, and again when a new server takes over in an update handoff. It installs the same view as the key and exits at once; no process stays running, and a failure (Herdr refusing the view) is in the plugin log and does not stop the server. Every server start turns the view on, whatever an earlier server left: a press that turned it off lasts until the server stops. The one exception is a startup that runs again in the same server, which leaves that server's own "off" alone.

</details>

### The toggle

Herdr has no query for the active view, but `agent.view.clear` with a source that owns nothing (`<plugin source>-probe`; Herdr accepts only ASCII letters, digits, colon, dot, underscore and hyphen in a source) leaves the view unchanged and answers with it (checked on Herdr 0.9.5), so the action reads what is shown instead of trusting what it saved: it clears when its own view is the active one and installs otherwise. A plugin unlinked and linked again, or disabled and enabled, in one server run loses its view without a startup hook, and the first press used to record "off" and change nothing; now one press always changes the sidebar.

<details>
<summary>Details</summary>

The state in `net-view.json` in the plugin's state directory ("on" or "off" and the identity of the running server, the socket file's inode and creation time) is only the wish the hooks read. The next press clears the view with `agent.view.clear` named to this plugin's own source, so it never clears a view that another owner installed. A restarted server drops its view; the startup hook turns the view on and records it, so the first press switches it off.

`[[events]] on = "pane.agent_detected"` runs `net-view.mjs reapply` (Herdr has no hook for a link or an enable): it installs the view when no view is active and this server's own "off" has not been pressed, and leaves any active view, this plugin's or another owner's, and a pressed off alone; so after a relink the net view is back at the next agent Herdr detects. A view another owner installed over this one also counts as off: the press installs this one again.

</details>

### Limits

Herdr keeps one Agents view per server, so another plugin's view and this one replace each other. Unlinking or disabling the plugin while the view is on drops the view at once; the first press after linking it again only resets the state, and the second turns the view on. Herdr starts plugin commands with the PATH of the process that started its server, and a Herdr launched from a macOS app has only `/usr/bin:/bin:/usr/sbin:/sbin`. `run.sh` therefore looks for node on PATH, in Homebrew's, `/usr/local`, mise, asdf, and volta directories, and through a login shell, and says so in the plugin log (`herdr plugin log list --plugin wayne930242.straw-boss`) when it finds none.

## Worktree reaper

The second optional Herdr plugin, in `herdr-reaper/` (id `wayne930242.straw-boss-reaper`), closes the panes agents leave behind in worktree workspaces and removes the checkouts that are clean. It is plain JavaScript that imports nothing from `src/` and talks to Herdr through the `herdr` CLI (`HERDR_BIN_PATH`) and to git directly.

A sweep decides in this order; the sections below give the details:

```mermaid
flowchart TD
    w["Workspace in a linked worktree"] --> pin{"Pinned?"}
    pin -->|"yes"| keep["Never touched"]
    pin -->|"no"| pane{"A pane that ran an agent is now<br/>an idle shell, not focused, for 60 s?"}
    pane -->|"no"| left["Left alone"]
    pane -->|"yes"| close["Close the pane"]
    close --> last{"Every pane closed?"}
    last -->|"yes"| co{"Checkout clean, and nothing holds<br/>or uses it?"}
    co -->|"yes"| rm["Remove the checkout<br/>(the branch stays)"]
    co -->|"no"| kept["Keep it and retry next sweep"]
```

### Scope

Only a workspace whose worktree is a linked git worktree (`worktree.is_linked_worktree`) is ever touched, whatever its label. A workspace of the main checkout, or of no repository, is never touched, and neither is anything a pinned workspace holds; the one exception is a main-checkout shell workspace a worktree was grouped under (see the parent shell below). An optional `config.json` in the plugin's config directory (`herdr plugin config-dir wayne930242.straw-boss-reaper`) with `{ "only_under": ["/path"] }` narrows the scope further, to repositories and checkouts below the listed directories; `{ "retain_idle_hours": 72 }` sets how long a pi-herdr-agents parent session that is open in no Herdr pane may stay silent before its worktrees are released (see the checkout below; a value that is not a positive number means the default).

### What closes a pane

The plugin remembers which panes ran an agent: a `pane.agent_detected` event and every sweep that sees `agent` set record the pane's terminal. A pane that was recorded, now has no agent, and whose shell is idle (Herdr's `pane process-info` shows the shell as the only foreground process) is a candidate. The first sweep after the plugin's state is created counts every agent-less pane in a linked-worktree workspace as recorded, so leftovers from before the plugin was installed go too, and it starts as soon as the plugin is installed (the first hook starts the ticker, which waits 20 s, and a candidate waits 60 s more: about a minute and a half).

<details>
<summary>Details</summary>

There is no log-only first run: reaping begins at once, so run `dry-run` and pin first. Only a pane the first sweep treats as a leftover is recorded; a pane it skipped because it was pinned, focused or running something stays the user's shell for later sweeps too. Panes opened afterwards that never ran an agent are the user's shells and stay. A candidate must stay one for `CONFIRM_MS` (60 s) before it is closed, so an agent restarting in the same pane, or a command started at the prompt, is not caught between two looks; the `reap-now` action skips the wait.

The focused pane is never closed, and a pane whose shell runs something (a dev server, an editor) is skipped with that process named. Right before each close the plugin looks at the pane again: it must still be the same terminal (a pane id can be reused), have no agent, not be focused, have an idle shell, and its workspace must not be pinned (token and state file, read fresh). Anything that changed since the plan skips the close and keeps the workspace's checkout for that run.

"Focused" is the one pane Herdr reports as focused; a second client (the web UI, say) that is viewing another pane does not count, so a pane someone watches from there can be closed. Closing a workspace's last pane lets Herdr close its tab and then the workspace, with no dialog.

</details>

### The checkout

When every pane of a workspace was closed by one sweep, the plugin waits up to 5 s for Herdr to close the workspace, then reads `git --no-optional-locks status --porcelain --untracked-files=all --ignore-submodules=none` in the checkout (the options keep a repository or user setting such as `status.showUntrackedFiles=no` from hiding files). It also keeps the checkout when `git ls-files -v` shows skip-worktree or assume-unchanged files, whose edits `status` cannot show.

<details>
<summary>Details</summary>

Right before removing, it lists Herdr's panes and workspaces again and keeps the checkout if any live pane's cwd or foreground cwd is the checkout or below it, or any live workspace has the same checkout path: in the usual pi-herdr-agents layout the worker's pane sits in the parent's workspace, not in the linked worktree's, and it must not lose its directory. A list that cannot be read keeps the checkout too. This applies to checkouts retried from the pending list as well. Three more guards decide, in this order, whether a clean checkout is released.

Each keeps it as pending (retried every sweep, with no give-up) and logs `keep checkout <path>: <reason>, branch kept`, in a dry run as `would keep`:
1. *pi-herdr-agents holds it.* pi-herdr-agents never removes a worktree on its own: the parent session does, with `worktree_remove`, which marks the child's manifest `removed`. The manifests are `<session dir>/artifacts/<parent session id>/worktree-runs/<child id>.json`; they hold `path`, `state`, `name`, `updatedAt` and the child's `sessionFile`. The reaper reads them below every directory pi may keep its sessions in: `<pi agent dir>/sessions`, with one directory per working directory below it (`PI_CODING_AGENT_DIR`, default `~/.pi/agent`); `PI_CODING_AGENT_SESSION_DIR`; the `sessionDir` setting of the user (`<pi agent dir>/settings.json`) and of the repository (`<repository>/.pi/settings.json`, a relative path counted from the repository). With `sessionDir` set, pi puts `artifacts/` straight into that directory, and the reaper reads that layout too.

   A directory that does not exist is logged once per run (`pi sessions directory <path> does not exist`) and holds nothing; a settings file that cannot be parsed keeps the checkout. The reaper cannot see pi's `--session-dir` option or a variable that only a shell sets: Herdr's own environment must carry `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR`, or pi's settings must name the directory. A manifest names the checkout when its `path` is the same directory as the checkout's, compared by canonical path: a symlinked prefix (`/tmp` and `/private/tmp`), a trailing slash or `..` segment, and the letter case on a case-insensitive file system make no difference.

   A manifest that names the checkout and is not `removed` (`provisioning`, `provisioned`, `running`, `ready_for_review`, `needs_help`, `failed`, `cancelled`) keeps it while its parent is alive, which two things show. The first is a Herdr pane that runs pi on the parent session (`agent` is `pi` and its session file is `<time>_<parent session id>.jsonl`, read from `herdr pane list`), however long the parent has been idle. The second is activity: the newest modification time of the manifest, its `updatedAt`, the parent session's `.jsonl` and the child's session file within `retain_idle_hours` (default 72) of now. When Herdr's pane list cannot be read, the activity rule alone decides.

   A parent that is open in no pane and wrote nothing for longer has ended, and the checkout is then the reaper's. A newer `removed` manifest on the same path supersedes an older run. A manifest that names the path but cannot be parsed (it is matched by the checkout's directory name, in any letter case), a sessions directory that cannot be read, or a reaper wired without the reader keeps the checkout (fail closed). Closing the idle root shell of such a workspace is unchanged, but the workspace closing with it no longer leads to the removal.
2. *Another pane or workspace uses it* (the check above).
3. *A process uses it.* The plugin lists every process of the user (`lsof -d cwd` on macOS, `/proc/<pid>/cwd` on Linux), not only Herdr's panes, and keeps the checkout when one has its cwd at or below it (an editor, a dev server, a pi that was started there, a terminal outside Herdr). In a dry run the idle shells of the panes it would close are ignored. A process list that cannot be had keeps the checkout; processes of other users are not inspected, and neither are the user's own processes Linux will not let it inspect (non-dumpable ones such as ssh-agent or gpg-agent), which rarely sit in a worktree.

   The manifests of guard 1 and this process list are each read once and reused for 10 s (a sweep over many pending checkouts then costs one read of each, not one per checkout), and a sweep that has just closed a pane reads the process list again, so the shell that exited does not hold its own checkout. A clean checkout is removed with `git worktree remove`, never forced; any change, tracked or not, keeps it, and so does a detached HEAD that no branch, remote branch or tag contains, because the checkout would be the last place those commits live.

   Git-ignored files do not count as changes, so `.env` files, `node_modules`, caches and local databases in a clean checkout are deleted with it; keep a checkout whose ignored files matter by pinning its workspace. The branch is never touched. A failed removal logs git's own `fatal:`/`error:` line, not node's "Command failed" header. Git refuses a checkout with a submodule by design ("working trees containing submodules cannot be moved or removed"), so the plugin clears the way itself, and only when nothing is lost: every initialized submodule (recursively) must have no uncommitted or untracked paths (ignored files are fine) and its HEAD must be contained in a remote-tracking ref of its own repository or in a branch, tag or remote-tracking ref of the main repository's own copy (`.git/modules/...`), and no local branch may hold commits outside the remote-tracking refs.

   The submodule repositories of a linked worktree live in `.git/worktrees/<id>/modules/...` and are deleted with it, which is why those refs count. Then the plugin runs `git submodule deinit --all` (no `--force`), deletes that `modules` directory (git still refuses the removal while it exists), and runs the plain `git worktree remove`. A failed check keeps the checkout and logs the submodule and why, for example `keep checkout <path>: submodule community has 2 uncommitted paths, branch kept` or `submodule community HEAD abc1234 is in no ref outside this worktree (no remote-tracking ref contains it)`; a removal logs `(clean; 1 submodule deinitialized first; branch X kept)`. The main checkout and its submodules are never touched.

   After a failed or timed-out removal the plugin checks whether the checkout is half-removed (the directory is still there but git no longer registers it as a worktree of the repository, or its `.git` is gone, as when git deleted them and then failed on the files, say through a self-referencing `node_modules`). If so the log says that leftover files remain at the path, git no longer tracks it and the branch is kept, and that the user can delete the directory; the plugin never deletes or moves the leftover itself. A workspace that is still open after the wait stays pending in the state file and is retried by the next sweeps for an hour.

   Each decision is a line in the plugin log with its reason (`close`, `remove checkout`, `keep checkout ... uncommitted changes`, `keep checkout ... pi-herdr-agents child ...`, `skip ... workspace is pinned`).

</details>

### The parent shell

When a linked-worktree workspace is open, Herdr groups it under the workspace of the repository's main checkout and opens a plain shell workspace for that checkout if none exists. The plugin remembers a non-linked workspace as a parent once a linked worktree workspace with the same `worktree.repo_key` (else `repo_root`) was seen open, in a sweep or by the `workspace.created` hook, within `only_under`; a workspace never seen with a worktree under it is never remembered, so it is never closed.

<details>
<summary>Details</summary>

After the checkout step of a sweep, on a fresh look at Herdr, a remembered parent is closed (`herdr workspace close`, never the group form, so Herdr refuses if a worktree workspace appeared meanwhile) when no linked workspace of its repository is left and every pane has no agent and an idle shell, none is focused, the workspace is not pinned, and its name is the one Herdr gave it (the repository or checkout directory name) and was never renamed (a rename also pins it).

**A workspace a Straw Boss tower stands in is never closed**, whatever its panes look like: the sb server puts the tower's tab in this very workspace, and between runs the standing pane is a shell that waits at a prompt, which is exactly what the rule above closes. The plugin reads the tokens the server writes and nothing else of Straw Boss: the workspace token `tower`, and the pane token `sb_role` with the value `tower` (the standing pane) or `ally` (an ally run's pane, split off the tower's tab).

Any one of them keeps the parent, and the parent is not tracked as a candidate meanwhile; a token that is gone (the tower was closed, or the tokens' 10 minute lifetime ran out with no server alive to renew them) leaves the parent to the rule above again. It must qualify for `CONFIRM_MS` (60 s) first, tracked in `parentCandidates`; closing the workspace closes only its panes, and the main checkout and every branch stay.

The log lines are `wait parent <label> (workspace <id>): ...`, `skip parent ...: <reason>` (worktree workspace still open, pinned, name changed, a tower stands in it, agent or running process in a pane, focused pane), and `close parent workspace ...`; a dry run prints `would close parent workspace ...`, counting the worktree workspaces it would close as gone. A child closed by the user rather than the plugin is handled the same way, by the next sweep (up to 10 minutes later) and the confirmation wait.

</details>

### Pins

The `pin` action is one toggle, in the `workspace` context: it sets or clears the workspace token `pin`, a Nerd Font pin (nf-md-pin, U+F0403), through `workspace.report_metadata` under the source `wayne930242.straw-boss-reaper`. Herdr shows a workspace token only where a row asks for it, so add `{ token = "$pin" }` to `[ui.sidebar.spaces]` rows as the README shows. Bind it with `[[keys.command]]` (`prefix+i` in the README's example: `prefix+P` is Herdr's default `rename_pane`, and `alt` combinations are often taken by window managers such as AeroSpace); a key invokes it in the focused workspace. A pin is also written to the plugin's state file, because Herdr drops workspace tokens when its server restarts, and a sweep puts the token back.

<details>
<summary>Details</summary>

A linked worktree's pin is keyed by its checkout path, so it outlives the workspace and the checkout is never removed; any other workspace's pin is keyed by its id (`workspace:<id>`) and goes when the workspace closes, so a later workspace on the same main checkout starts unpinned. A sweep moves a main-checkout pin an older version keyed by its path to the ids of the workspaces open on it. A workspace is pinned when either the token or the state entry says so, and a pinned workspace is skipped by every sweep and its checkout is never removed.

A pin does nothing else: closing a pinned workspace closes it, and a linked worktree's pin keeps its checkout from being removed until the checkout is gone or you unpin a workspace on it.

</details>

### Pinning by renaming

Herdr's `workspace.renamed` event does not say who renamed, but nothing renames a workspace except the user: pi-herdr-agents and Straw Boss set the label when they create the workspace, and `herdr workspace create --label` and `herdr worktree create --label` fire no rename. `herdr worktree open --label` on a worktree whose workspace is already open does fire one, and counts as a rename. So every rename pins the workspace (any workspace, linked worktree or not, within `only_under`) and marks its record `renamed`, even when a sweep recorded the new label first; a workspace already pinned stays as it is. Unpinning clears the token and the state entry and leaves the name alone.

<details>
<summary>Details</summary>

Herdr reuses the ids of closed workspaces, so a `workspace.created` event replaces any earlier record of its id, the `workspace.closed` event (or a `pane.exited` that took the workspace's last pane) deletes the record and any `workspace:<id>` pin of the id, and a sweep drops the records of the workspaces it closed. Each record also stores the workspace's checkout path, and a record whose checkout differs from the live workspace's belongs to an earlier workspace on a reused id and is ignored.

</details>

### When it runs

A sweep runs every 10 minutes and again when an agent was released, `CONFIRM_MS` later. Herdr has no timers for plugins, so the startup hook and the event hooks start a ticker, a small detached node process that checks the state file every 15 s and runs the `sweep` action through `herdr plugin action invoke` when one is due, which makes every sweep a normal, logged plugin command. This departs from Herdr's guidance (0.9.5): startup hooks are meant to be one-shot rather than supervised daemons, and plugins are told to stop detached background processes before their command exits.

<details>
<summary>Details</summary>

The ticker is the only way a plugin can sweep on a schedule, and it limits the departure: it is a single process (a beat file and a lock), it keeps nothing but the beat and its log (`ticker.log` in the state directory, truncated at a start when over 200 KB), and it ends on its own after three failed invocations in a row. After an uninstall, unlink or server exit it therefore lives until its next sweep is due, up to 10 minutes, plus about a minute for the three retries: roughly 11 minutes.

The state directory belongs to the plugin id, so two Herdr servers on one machine (a named session, say) would share it: one ticker for both, and workspace and pane ids of the two servers colliding in the state file. Use the plugin with one server. A ticker beats in `ticker.json`; a hook starts a new one only when the beat is older than 45 s, and two started together settle it with a lock. The ticker ends after three failed invocations in a row, which happens when the Herdr server is gone or the plugin was unlinked; the next hook of a new server starts another.

The event hooks do bookkeeping only (`workspace.created`, `workspace.renamed`, `workspace.closed`, `pane.exited`, `pane.agent_detected`), and none is hooked to `pane.updated`, so no per-output work exists. The `pane.agent_detected` event for a release marks the pane a candidate from that moment and schedules the sweep for the end of its wait; the other events cost one `herdr` call and a state write. Sweeps never overlap (a lock whose holder keeps touching it, so only a dead run's lock goes stale after 10 minutes, and one waiter at a time takes a stale lock over; a second sweep logs that it was skipped).

Every `herdr` call has a 30 s timeout and every git call 60 s (5 minutes to remove a checkout), so a hung call fails instead of holding the lock. `bash herdr-reaper/run.sh reaper.mjs dry-run`, run in a terminal inside Herdr, prints what a sweep would do now without changing anything, the state file included; it reads the plugin's state, so its first-sweep rule applies until the plugin has swept once.

</details>

### Limits

The state is `state.json` in the plugin's state directory. Only a missing file reads as empty; a damaged or unreadable one makes the sweep and the events fail with the file's path in the plugin log (and stops the ticker) instead of bringing back the first-sweep rule and forgetting the pins, so repair or remove the file. A user's shell that outlived its agent in a linked-worktree workspace is closed like a leftover: pin the workspace to keep it. Ignored files (`.env*`, `node_modules`, build output, local databases) do not make a checkout dirty, so they go with it; pin the workspace to keep them.

<details>
<summary>Details</summary>

A pi-herdr-agents worktree is held by guard 1 whatever it contains; the ignored-file loss is for checkouts nothing holds. pi-herdr-agents keeps no "parent is alive" record, so the hold on its worktrees rests on two signals: a pane in which Herdr sees pi on the parent session, and the idle limit. A parent session that was resumed, forked or restarted with `/new` in its pane is another session id, so its old id no longer counts as open; a parent in a terminal outside Herdr is held only by the idle limit. A pi session of either kind left idle past `retain_idle_hours` and resumed later may find its clean worktree removed (the branch is kept).

The agent event compares its terminal with the pane's only when the payload names one (Herdr 0.9.5 documents `pane_id` and `workspace_id`), so a pane id reused within the hook's latency can still be misread there; the sweep's checks use the terminal id. A Herdr launched from a macOS app has a short PATH; `run.sh` finds node the way the net-view plugin's does. The plugin needs Herdr 0.9.3 or newer, git, node 18 or newer, and a Unix shell, so it runs on macOS and Linux only. `tests/reaper.test.ts` drives the decisions and the sweeps against a fake Herdr and git.

</details>

## Process hygiene and slots

Release 1 of this section (layer 2 of the plan in `docs/specs/2026-11-04-procs.md`): whatever a worker starts dies with the worker, and a worktree is not removed from under a running process. Heavy-command slots and the Linux cgroup path are still planned. See **The stall watch** below for the detection that already runs.

**Why.** pi stops a bash call's process group (`killProcessTree`, SIGKILL to the group of the shell it started). `timeout`, `setsid`, `detached: true` spawns and test runners put their children in groups of their own, so a worker that ends, or is killed, leaves them behind, reparented to launchd or init. On 11/03 four such node test processes ran for six hours at 55 to 60% CPU each in a worktree the parent had already removed.

### The owner marker

Every pi that loads the `src/hygiene.ts` extension (a main, a worker, any session) sets `STRAW_BOSS_OWNER=<owner id>` in its own `process.env`. pi's bash passes that environment to its shell, so every descendant carries it. The id is `<subagent id>-<pid>` for a pi-herdr-agents worker and `pi-<pid>` for any other pi. Readers look only for that one key (`/proc/<pid>/environ` on Linux, the environment option of `ps` on macOS) and match it in memory: no command line or environment of any process is ever logged, returned or shown. The server's own spawn environment drops the key, and a standing tower run (a pane the server owns) and Windows get no marker. A reap reads the environment only of processes it has not read before, by (pid, start time, program name): a new program name is an exec and is read again, and a "no marker" read within 2 s of a process's start is not kept.

### Registering a worker

A pi with `PI_SUBAGENT_ID` set (including a worker launched by Straw Boss) sends `procs-hello {pid, started, subagentId, sessionFile, pane, terminal, cwd}` to the sb server over the control socket at `session_start`, beats every 30 s, and sends `procs-bye` when it quits (a reload or a switch of session keeps the process, so it is not a bye). The server finds the pid in its own process table and checks the start time; it finds the worktree root from `cwd` (the nearest `.git` going up is a file with `gitdir:`; a worker in the main checkout has no worktree and gets no cwd rule). A hello whose pid is in the last process table takes its start time from it, and a live owner's repeated hello is not checked against the protected set again; a newer pid gets a fresh table. Records live in `<slot dir>/procs/owners.json` (mode 600), written at once when an owner starts or ends, and at most once a minute for a snapshot or a repeated hello (the server's exit writes what waited).

<details>
<summary>Details</summary>

To check which processes it must protect, the server asks Herdr for the shell and foreground processes of up to eight panes at a time over its socket API.
It waits for every request to finish and keeps the answers in pane order, skipping panes that no longer answer.

If the server turns a hello down, the worker says so once and what it starts is not reaped; with no server running the hello is tried again at the next beat. The server refuses a hello for a pid that is the Herdr server, a pane's shell, a shell, a server or the broker, or that has Herdr or a pane's shell below it. The folder, session file and notify function of the session are read when it starts, never after an await, so a reload in flight cannot raise on a stale context.

**What the server keeps.** Every 10 s (30 s while the last tick cost more than a second, and 10 s again after 10 fast ticks in a row; the first tick's cost is logged as `procs-tick-cost`, and each change of rate as `procs-tick-rate`) the server snapshots the descendants of each live owner by ppid, as (pid, start time, pgid). A process that reparents later is still known as that owner's. Identity is `(pid, start time)` everywhere, and every action checks it again right before acting.

**When an owner ends.** On `procs-bye`, when its pid is gone or reused, or when Herdr reports `pane.exited` or `pane.closed` for its pane and the terminal id matches (Herdr reuses pane ids, so an event for a pane whose terminal differs is ignored). An owner that ended while the server was down is reaped when the server starts, from `owners.json`.

</details>

### What is reaped

```mermaid
flowchart TD
    e["An owner ends"] --> k["Kill set: its live descendants,<br/>processes with its marker,<br/>orphans in its worktree"]
    k --> t["SIGTERM to each group,<br/>then each pid"]
    t --> s["After 10 s, SIGKILL<br/>what is left"]
```

The kill set of an ended owner is: the snapshot descendants still alive with the same identity, plus the processes that carry its marker, plus the orphans whose working folder is in its worktree or in a removed checkout last seen as that root (an orphan has parent pid 1, or a `systemd --user` on Linux), plus what those started below them. The protected set is subtracted: the Herdr server, every live pane's shell and foreground, an sb server named in a `server.json`, the intercom broker, every other live registered owner with its tree, and processes that carry another live owner's marker.

<details>
<summary>Details</summary>

A pane that closes in a linked-worktree workspace with no registered owner (an agent that is not pi) gets only the cwd rule, and not into a worktree where another live session works. A main's quit reaps nothing: mains start long-lived daemons on purpose.

**The kill sequence.** SIGTERM to each target group, then to each pid; after 10 s, SIGKILL to what is left with the same identity; a last look is logged. The log has one line per reap, `procs-reaped {owner, reason, targets, termed, killed, left, protected}`, and `procs-left` when something stayed alive (its record is then kept for `reap`). Under a test run every signal goes through `src/procs/killguard.ts`, which refuses a pid the test did not start or whose cwd is outside `SB_TEST_ROOT` and fails the process.

**`cli.mjs procs`.**

| Command | Effect |
|---|---|
| `procs` | List the owners the server knows: id, pid, start time, live or ended (with the reason), worktree roots, snapshot size, pane. |
| `procs reap --owner <id>` | Run the kill sequence again for an owner that has ended and left something alive. Refused for an owner that is still alive. |
| `procs reap --checkout <path>` | Kill what works in a linked worktree (or in a removed checkout a worker was known to work in): the orphans and the leftovers of ended owners. Refused while a live owner works there: end that worker or close its pane first. Exit 1 when a process stayed alive; the JSON on stdout says which. |

</details>

### The removal guard

The extension refuses `worktree_remove` and a bash command with `git worktree remove` or `herdr worktree remove` (also after `cd`, `git -C`, `&&`, `;`, a pipe, or inside `bash -c "…"`) while any process has its working folder in the target checkout. The target is resolved from a path, a branch name or a Herdr workspace id with `git worktree list --porcelain` and Herdr's workspace list. The refusal lists each holder by pid, program name (`comm`; on Linux the file name of its executable, because there `comm` is the main thread's name, which a program sets for itself and node 24 sets to `MainThread`; never the command line), CPU time, age and owner state (live, ended, unknown, or no marker), and gives `cli.mjs procs reap --checkout '<path>'`; after the reap the same call passes.

<details>
<summary>Details</summary>

A target also resolves by git's unique trailing path components, and `herdr worktree remove` without `--workspace` takes the workspace in `HERDR_WORKSPACE_ID`. A check that cannot run (git or Herdr does not answer) is not a pass. A finished worker's retained idle pane shell (Herdr says it is its pane's foreground) in the target's own workspace does not hold the removal; anything else with its folder there does. The `/worktree remove` slash command does not pass `tool_call`: that is a documented limit, and the reaper plugin still refuses its own removals.

**The reaper plugin's hint.** `herdr-reaper` still only refuses to remove a checkout a process works in, and never kills. Its message now ends with `node <pi-straw-boss>/dist/server/cli.mjs procs reap --checkout '<path>'`, since the plugin cannot know where the package is installed. Updating the running plugin is a separate step from the package release: `herdr plugin install wayne930242/pi-straw-boss/herdr-reaper` again, or a link to the checkout.

**Repeated work in one pane.** In a Herdr terminal, sb warns once when two consecutive turns end in `length` or `error`, noting whether pi compacted between them.
Two rate limits (HTTP 429 or a rate limit error) get their own warning; an HTTP response and the error that ends its turn count once.
A successful or aborted turn clears the streak.
Two failed compactions, two compactions that keep the same first entry, and a summary of at least 32,768 UTF-16 code units each have a separate warning.
A successful or aborted compaction clears the failure count, a different first entry clears the boundary warning, and a shorter summary clears the size warning.
In subagent panes, sb counts rate limits only when the turn ends with a rate limit error and does not warn about failed compactions.

Without a change to the pane's todo summary or monitor activity, sb also flags five consecutive status checks (`MonitorList`, `LoopList`, `board_read`) in a minute or five handled wakes of the same recurring loop in five minutes with no other tool work.
A monitor completion does not count as a loop wake, and a long open call counts as neither.
The warning stays in that pane; it sends no prompt, stops no work, and changes no wait or schedule.
The installed monitor package owns loop timing, and the provider or its client owns retry timing and any shared quota; sb's existing `straw-boss:pause` event reports a quota pause, not a shared budget.

**The stall watch.** A pi that froze is told to its workspace's tower; the server never signals it and sends it no key. On 11/12 a main's pi pegged a core for 40 hours, took no keys, and had fallen out of pi-intercom's list, and nobody noticed until a tower was asked to rescue it by hand. Once a minute the server takes the table of that tick and looks at the pi of every pane where Herdr says one runs (the process Herdr lists in the pane; a pid a session reports counts only when pi-intercom finds that session in the pane now, or could not place it at all; at most eight panes are asked about at a sample, in turn, since `pane process-info` starts Herdr's CLI, so after a server start the panes are taken in over a few minutes; a pane whose pi was not found is asked again after 2, 4, 8, 16, then every 32 samples, and is logged once as `stall-unresolved`). Three signals, each counted in samples a minute apart: `cpu`, the process averaged `cpuPercent` (75) of a core or more over `cpuMinutes` (5) samples in a row, none of them calm (under half of `cpuPercent`), while its session file was not written: a pegged pi on a loaded machine dips under the threshold for a minute now and then, so one such sample does not start the count again, while a calm sample or a write does, and a burst and a session that still writes are not told (healthy mains with a long history were measured at 73% and 83% of a core over a minute while they wrote their files, so the write, not a lower threshold, is what tells work from a freeze); `missing`, the process is alive and pi-intercom has not listed it for `missingMinutes` (3) samples in a row, for a session the server saw listed before or whose pane carries a role and a session file (the broker drops a client whose event loop stopped; a list the server cannot read counts for nothing); `silent`, the pane says working, the session file was not written for `silentMinutes` (30) samples in a row, and no tool call is open in it, so a long command, a build, or a subagent is never a stall. A sample that comes more than three minutes late (the computer slept, the server was stopped) starts every count again. The sessions known and the open incidents are kept in `<slot dir>/procs/stallwatch.json`, so after a server restart a session that does not come back is told once the first three samples have passed, and an incident told before the restart is not told again. An incident is one notice event in the tower's queue (the parent workspace's tower for a sub workspace, the head tower where the server stands in for no tower; with neither it is tried again each minute and logged once as `stall-untold`; with `towerRuns.enabled: false` the towers are resident sessions, the server tells none, and `stall-no-tower` is logged once): it names the pane, the session's id and name (both quoted; the id keeps only letters, digits, and `._:-`), the pid and its start time, the cpu minutes, and the signals, and carries the runbook: read the pane twice, and leave a screen that moves; send Esc to one that stands still and read again; only with a handoff file or the boss's approval stop the process and start a fresh session with the handoff. It is told again only when a further signal fires, when the signals have been gone for three samples (a recovery: do not stop it; a `silent` session that answered and now has a tool call open is one), and as a reminder after `remindMinutes` (60), then at twice the wait each time up to 8 hours; a reminder waits while the signals are gone. A pi that ends, or whose pane closes, takes its incident with it without a message. The settings are `stallWatch` in `config.json`, read at each sample; `0` minutes turns one signal or the reminders off, and `enabled: false` the watch. The log has `stall-told`, `stall-untold`, `stall-no-tower`, `stall-unresolved`, `stall-ended` and `stall-error`. Not seen: a tool call that hangs with the process calm (an open call is work); a session that froze with a calm process more than ten minutes before the watch first saw its pane, because the role token, which a session renews itself, has lapsed by then and nothing else says of the process that it registered (a session file's entries travel with a resume or a fork), which holds for the first sample of a server whose `stallwatch.json` has no row for that pi (the release that brings the watch, a watch turned on, a lost file); and anything on Windows, which has no process table here. Told wrongly: a session in another pi-intercom scope is never in the server's list, so with a role on its pane it is told as `missing`.

**Limits.** Windows has no hygiene (the extension is inert and says so once). A process a worker started on purpose to outlive it (a dev server, a broker) is reaped unless it is protected; long-lived processes go through `MonitorCreate`, which pi stops at session end anyway. A pi that loaded Straw Boss before release 1 is not registered either, so what its worker leaves is found only by the cwd rule when the pane closes.

Three limits the replay on macOS showed. (1) The marker is readable only on processes whose program is not an Apple platform binary: node and Homebrew tools show it, `/bin/bash`, `/bin/sleep` and `/usr/bin/perl` do not, because the system hides their environment, and the refusal of the removal guard then says "no owner marker" for them. The snapshot and the cwd rule carry those. The pi itself shows no marker either (it sets the variable after it started; only what it starts inherits it).

(2) The cwd rule does not reach into a worktree where another pane also works (the boss's shell, a main), because that session may own what runs there; a process that escaped every snapshot by a double fork (adopted by launchd within milliseconds) and cannot be read by marker stays in that case, and `cli.mjs procs reap --checkout <path>` is the explicit way to stop it. (3) The server learns the linked-worktree workspaces at its tick (every 10 s): a pane without an owner that closes within 10 s of its workspace being created is not seen as a worktree's.

</details>

### Timing

A reap sends SIGTERM as soon as it has read the process table, the working folders of the orphans, the markers and the protected set (about 3 s at a load of 25 to 35, more under a higher load), then SIGKILL 10 s later. In the replay every escaped process was gone 12 to 14 s after the worker ended, once 22 s while the machine was at a load of 60 or more. A pane that Herdr closes ends a plain process through the pane event at once (Herdr spells it `pane_closed` and `pane_exited` on the wire), and a real pi through the `procs-bye` its own shutdown sends.

### A checked pane close

`herdr pane close` can answer ok and leave the pane listed, and a pane it closes runs no `session_shutdown`, so what its pi started (a monitor, the `sh` and `sleep` of a poll loop) goes on under init and holds the checkout: on 11/26 one pane needed a second close, and another a close, a kill, a close and `procs reap --checkout` before `git worktree remove` passed. `cli.mjs pane close <pane> [--checkout <root>] [--force]` takes those steps and checks each one.

Before anything is closed it refuses the pane it runs in (`HERDR_PANE_ID`), a pane Herdr does not list, and Windows, which has no process table here. Without `--force` the close is the [dead agent pane table](#closing-a-main-that-handed-over-and-a-dead-agent-pane)'s to allow, as a tower's `boss_close_main` with `pane` is: the pane is in the workspace of the pane this command runs in, carries an agent's mark, sits at a bare shell (no pi or other program in its foreground, and a shell, not a program, as its shell), and no open or revive is starting in it; a command run outside Herdr has no workspace and is refused. `--force` skips that table and is the boss's alone, for a pane of another workspace or one whose pi still runs. `--checkout` must be the root of a linked worktree (not a folder inside one, a main checkout, or a home folder), checked before the close too. Then the pane's tree is read from its shell, never from a foreground pid an older process may have held: the shell `pane process-info` names must be the same in its answers before and after the process table is read, and the table's row for it gives its start time; the tree is that shell and everything below it. A shell that cannot be verified (process-info names none, or another one the second time, or the table lacks it) closes nothing, since what the pane leaves could not be known.

It closes the pane and looks for it in `herdr pane list` four times 500 ms apart, closing again while it is listed, three closes at most; each close that left it listed is a `noops` entry with the time and what ran in its foreground, the evidence a Herdr issue needs. The close is bound to its target: `target` names the Herdr socket every call of the command goes to, the workspace, the terminal and the shell (pid and start time); the pane id listed with another terminal or workspace is the pane gone, and before each retry the pane is read again: it must still run the same shell and, without `--force`, still pass the table, with no program in its foreground and a shell as its shell, or it is not closed again (`error`; a pane list that cannot be read stops the retries too). A pane still listed after the third close is not reaped: its processes are what keeps it, and they are its `left`. Once the pane is gone, what is still alive of its tree with the same start time goes through the kill sequence of [process hygiene](#process-hygiene-and-slots), the protected set and this command with what it runs under spared, one pid at a time with its start time read again right before each signal and never a whole group. With `--checkout` the sb server's bounded reap of the checkout follows, a request of its own (`procs-reap-bounded`) that a server older than it refuses, so `--checkout` is refused before the close when the running server is that old. That reap is refused while a live worker works there; it signals one verified pid at a time as the tree's reap does, spares this command (named by pid and start time, which the server checks against its own table) and what it runs under, takes no worker record's snapshot, and stops only the orphans that work in the root and those of their children that work there too. Then it looks again: what either reap said it left and still runs, a process of the tree that still runs, or any process whose working folder is in the checkout (this command and the processes it runs under aside), is `left`.

It prints one JSON line, `{pane, target: {socket, workspace, terminal, shell}, closed, attempts, noops, reaped: {tree, checkout}, left: [{pid, program, where}]}`, and exits 0 when the pane is gone and nothing is left, and 1 when the pane is still listed, something is left, or a step failed (`error`, or `reaped.checkout.error` when no server took the reap); a refusal is one line on stderr, also with exit 1. A main closes a dead pane of its own workspace with it; anything else is the boss's, with `--force`.

### Ward a plain pane

A worker opened in a plain pane (`intercom send` with `openProjectPaneIfMissing`, a pane a main opened by hand) has no subagent row, so nothing tells its main when it ends, and Herdr's idle or done is the wrong signal: on 11/26 a pane monitor reported a worker done twice while it only waited on its own monitor. `sb_ward` (a main's tool, active for a main only, and the only way to set a ward) hands such a worker to the sb server, which wakes the main once when the worker really ended, and never while it works.

The ward is one of the server's [watches](#watches), with the key `ward:<pane>`, set by a command of its own (`ward-add`, which an older server refuses instead of keeping it as a plain watch). It is kept in `wards.json` beside `watches.json`, so an older server, which rewrites `watches.json`, never drops it. A restarted server keeps it and does not tell an ending twice. An ending it found (finished, dead, expired) is sent as it was found, with the id it got then, every minute until the main takes it: no later verdict replaces it, and the main takes an id it already took without showing it again. Any other change found but not delivered is checked against the first reading after the restart: still so, it is sent; moved on, it is dropped. boss_watch lists it and its `stop` ends it as sb_ward's does, and its line goes out as boss_watch's do, from the workspace's tower identity on the control channel, as a follow-up while the main works or a turn when it is idle (so tower runs must be on). The server takes the ward's main from its own reading of the net, which the ward's start reads afresh: the session must be a live unit with the role main, its workspace and pane are that unit's whatever the request says, and only that main lists the ward's session file or stops the ward. Every add, list, and stop also carries the secret the server handed that main's pi process at `cars-register`, the registration `src/traincar.ts` requests and `src/server/carregistration.ts` checks; the server refuses a ward request without the secret of a live registration of the session it names, and lists a ward's file only with it. The secret raises the bar but is not proof, as `src/server/carbook.ts` says of it: "It is defense in depth, not proof": a process of the same OS user can open the control socket and read the pi process's memory. `cli.mjs ward` is retired: a shell holds no secret, so it only refuses and points to `sb_ward` (exit 1). At the ward's start the server reads the pane: it must be in the main's workspace, run pi with a session file Herdr names, and be neither the main's own pane nor its session; it keeps that file, the worker's session id, the pane's Herdr terminal id, where the file ended then, the item (a plain key such as `PROJ-123`), and the main's id. sb_ward also records `{ward, sessionFile, item}` as an `sb-ward` entry in the main's session. sb_ward listens on the control channel before it asks, so no ward is set for a main that would not hear its wake. A ward stopped, replaced, or expired while a look of it is in flight keeps nothing that look made.

Every 20 s the server looks at the pane in Herdr's list, the worker's session file, and what still runs for it: a monitor the dialog hub relays for that pane, an active loop of its session (a loops file that is there but does not read counts as running), a watch the server holds of its session, a running subagent of its pane. The file is read on from where the last look stopped, at most 2 MiB a look; while the read is behind the file's end, the worker's turn is unknown. A line over 8 MiB that has not ended is dropped, and the read goes on at the next line. Each look checks that the file's session header is still the worker's; another session's file at that path is not read. The worker is the pi pane that holds its session file, wherever Herdr moved it; else the pane with its terminal id; else its pane id, unless that id now names another terminal. A blocked spell shorter than the 20 s between looks can pass unseen. **finished**: the worker sent the main a report after the ward started, or its last message is the assistant's with no tool call, Herdr does not show it working, and nothing of it runs, at two looks 60 s apart. A report is a `call_peer` whose result names the main's id with status `sent`. An `intercom` send is none, delivered or not: its result names no recipient, and its `to` (a full id, a name, a prefix, or a `cwd`) may resolve to another session; such a worker is finished by its quiet turn. **blocked**: Herdr shows the pane blocked, or the worker's last call is a question tool (`ask_user_question`, `secret_drop`, `robot_hand`, `call_tower`), once per blocked spell. **dead**: the pane is gone (no pi pane holds its session file, no pane has its terminal, and its pane id is gone or names another terminal), its agent is no longer pi, or it runs another session file. A pane whose session file Herdr does not name now, or whose file holds another session, is judged none of these, and neither is a worker idle while its own monitor, loop, watch, or subagent runs; a custom message written after its turn is no turn.

finished and dead end the ward; blocked is told and the ward goes on to the next ending. Each line names the pane, the item, the state, why, and the next step (read the report, look at the pane, or resume the session file with `subagent_resume`). The ward is read only: it never closes the pane, types into it, or signals a process; closing is [pane close](#a-checked-pane-close)'s.

## The sb server

The sb server is the Straw Boss backend as a process of its own, so that the towers, the link holder, and the page do not depend on which pi session happens to run them ([spec](specs/2026-10-26-sb-backend.md)). It owns the process record, the control socket, the log, the connection to the intercom broker, and the GUI server (the page, its API, the dialog hub, remote access, the close routes). The link holder runs in the primary server ([the link holder](#straw-link-towers-across-computers-the-link-holder)); the towers run in it as the [tower service](#the-tower-service), on by default (`"towerRuns": { "enabled": false }` in `config.json` keeps them resident pi sessions instead).

In this section: [what it is](#what-it-is), [starting](#starting) and [restarting](#restarting), [states for a shell](#states-for-a-shell), [desk mode](#desk-mode-up---dir); then the tower service: [the service](#the-tower-service), [the standing pane](#the-standing-pane), [when a main calls the tower](#when-a-main-calls-the-tower), [local runs](#local-runs), [the boss conversation](#the-boss-conversation), [tower memory](#tower-memory), and [ally runs](#ally-runs).

### What it is

One server per slot: a (state directory, Herdr socket) pair. The slot of the default Herdr is the primary and keeps its files in `<pi agent dir>/straw-boss/`; a pi on another Herdr socket uses a secondary slot under `servers/<first 16 hex of sha256 of the socket>/`, whose server holds no link; the first 8 hex of that hash (`slot8`) names its tower identities (`sb-tower-<slot8>-w1`) when `towerRuns.enabled` puts the towers in the server. The server is `dist/server/cli.mjs` and `main.mjs`, built from `src/server/` by `npm run build:server` (esbuild, run by `prepack`). The build fails on a value import of `@earendil-works/pi-tui`, `typebox`, or `@earendil-works/pi-coding-agent`, which are peer dependencies that are not on disk where the server runs; type imports are erased.

<details>
<summary>Details</summary>

The one runtime dependency, `tsx`, is resolved from this package (its ESM entry `dist/esm/api/index.mjs`, read from tsx's `exports`: `tsImport` run from the CommonJS entry fails on Node 22.22.1 and 22.22.2 and works on 22.23.4 and 24) and used only through its scoped `tsImport()` to load pi-intercom's TypeScript client (pi-intercom 0.18.1 or newer, checked at start: this release requires it, and an older pi-intercom stops the server from starting), so the server's own code is never transformed; a load that fails logs one line naming the Node version. The server connects to the broker as `sb-server-<8 hex>` through the headless kit and leaves 60 s after its Herdr stops answering. Its broker clients give a heartbeat 20 s to be answered (`PI_INTERCOM_LIVENESS_TIMEOUT_MS`, unless it is set); a tower identity that lost its connection registers again only once the server's own connection is up, a new one when the broker went away; `intercom-lost` and `tower-lost-intercom` say why (`heartbeat-timeout`, `socket-<code>`, `refused`, `closed`). Every 10 minutes a `server-cost` line reports the server's CPU share, memory and longest event-loop stall.
`top` lists the five jobs with the most elapsed time, including control requests by command.
`periodic` gives the count and elapsed time for each GUI, capacity and tower job that ran, even when none made the top five.
These times include waits and can overlap: the GUI tick includes its pool and train reads, and the capacity tick includes its pool read and watch.

**Files** in the slot's folder, all mode 600 in a 700 folder: `server.json` (the record: pid and start time, version, mode `detached` or `serve`, whether the desk switch is on, the control socket or Windows named pipe and its hello secret, the PI_INTERCOM scope and transport the server was started with, `stopped`, `restarting {began, since, reason, by}`, `lastRestart`, `lastError`), `server.lock` (holder pid and start time; a dead holder loses it at the next look, and a lock older than 120 s is taken even from a live holder), `start-error.json` (why the last start failed: `loader`, `intercom`, or `acl`; cleared when a start attempt begins and after `hello`), `openings.json` (the workspaces the page's open/base made, by opening id), `server.log` (5 MB, 3 files; events and errors only, never message text or secrets), and `server.sock` (a socket path over about 100 bytes does not fit `sun_path`, so then the socket is `/tmp/sb-<uid>/<hash>.sock`, in a private folder of the user's own; a server never unlinks a socket that still accepts a connection).

The control socket answers only a connection that opens with the secret (compared in constant time); any other is closed with no answer. On Windows the state folder's ACL is set to the owner and SYSTEM, protected, and checked by SID in one PowerShell call before the server starts (a failure is `acl` in `start-error.json`); the call prints ASCII-only JSON, so an account name in any code page reads back, and it also tells the server's own start time, so the server makes no other PowerShell start.

None of the PowerShell scripts on the server's start path (launch, ACL, owner read, start time, process table) calls a cmdlet of a module (`Get-CimInstance`, `Get-Acl`, `ConvertTo-Json`, `Test-Path`, `New-Object` and the like): the first one in a fresh Windows PowerShell 5.1 builds its module cache, 41 to 48 s on a cold runner, which is most of the 60 s a start waits for `hello`. The scripts use .NET calls, `[wmisearcher]` for a start time, and a small JSON writer instead (the LAN setup of `firewall.ts` is off the start path and still calls its network cmdlets). Start times are computed from the CIM datetime string itself, so a DST fall-back hour reads right.

Constrained Language Mode is not supported: the ACL script refuses it, and the start-time and process-table reads need FullLanguage. The folder is protected first, without `/T` (which would leave the files already in it, the lock and the log, with an empty ACL), and everything below it is then reset to inherit from it by one `icacls <dir>\* /reset /T /C /Q`, so the cost does not grow with the number of files; the read-back includes every slot's `server.json`. The server does not wait for its own start time to answer `hello` (elsewhere it fills it into the record when it arrives), and the lock does not wait for its holder's.

Whoever starts a server writes `restarting` (reason `starting`) into the record before it spawns and touches it until the server answers, so `status` says `restarting` during a slow cold start and never `gone`; a start waits 60 s for `hello` on Windows (20 s elsewhere). `server.log` has one `phase` line each for the loader, the ACL call, and listening, and `start-requested`, `start-answered`, and `stop-done` lines with their times. A connection that sends a few KB without a complete hello line is closed. `server.log` is rotated by one writer at a time (`server.log.lock`), as the server, sessions, and the CLI all write it.

</details>

### The server outlives its starter

On macOS and Linux the detached server leads a session of its own, so killing the starter's process group does not end it. On Windows `detached: true` does not leave the starter's job object, and a pane or an ssh session may hold its children in a kill-on-close job, so the server is created through WMI (`Win32_Process.Create`, in one PowerShell start) with `CREATE_BREAKAWAY_FROM_JOB`, hidden and with no console, and with the starter's whole environment as `Win32_ProcessStartup.EnvironmentVariables` (nothing is written to disk).

<details>
<summary>Details</summary>

The same PowerShell start makes the server's ACL check (the start time of the new pid, the reset and read-back of the state folder) and leaves it in a file only the server's `--acl-token` names; the server checks every SDDL itself before it writes its secret, so the launch and the check are one PowerShell start, not two (`serve` and the plain-spawn fallback still make their own); with the owner read before the first file is created, a cold start on Windows makes two (one if this process has already read this folder's owner, as a pi session restarting a server has). That start is the log phase `breakaway`, with `createMs` and `aclMs`.

When WMI cannot start it, a plain spawn does, and that is said: `up` warns `breakaway_failed`, and `status`, `boss_server status`, and `/boss server` show that the server ends with the pane or ssh session that started it. A PowerShell that does not answer in time, or whose answer is missing after WMI may have made the server, is a failed start, with no second one; once WMI made the process, a failure of the check's marker only makes the waiting server end with `acl` at once.

A PowerShell that dies before it reaches the create (a language mode that refuses a method, an AMSI or EDR block) is told apart by a line the script prints before the create, and falls back to the plain spawn, visibly. PowerShell failure texts are read from the error records of its CLIXML stderr, never shown as XML; the calls are started with `-OutputFormat Text` and the progress stream off. Known: a `Win32_Process.Create` that throws after WMI made the process still falls back (an RPC drop), and the second server then ends on the lock.

The state folder is read (`whoami`, `icacls /save`, no PowerShell) at every start before the first file in it, the lock, the placeholder record, or the log, is created, and protected and read back when its permissions are wrong (a new one is made under a temporary name and protected before it takes its name); a folder that is a link is refused.

A folder that is not there is made under an unpredictable name beside it, protected and read back there, and renamed into place, so the server's own creation of `straw-boss\` never stands under its name with the parent's broad permissions (other modules, such as the board, link and handover code, still create that folder with a plain `mkdirSync` when they get there first; that code is older than this and is known). The temporary folder stands for 35 to 130 ms with the parent's inherited permissions under a name nobody looks for; the final name never does.

The rename is tried again for about two seconds when a scanner holds the folder, and a temporary folder a crash left is removed after a minute. The launch script also reads the starter's own start time, and nothing else asks for it; a cold start's other PowerShell is the owner read. A server that runs but refused this process for lack of permission (an elevated server seen from a filtered token of the same user) is shown as live and unreachable and is never started over or marked stopped; `stop` says to stop it from an elevated shell.

`stop`, `status` and a second `up` start no PowerShell beyond that one owner read: a server that answers hello is proof enough. Constrained Language Mode is told as that. The control connection proves that the server knows the secret (a keyed answer to a fresh nonce), and a refusal for lack of permission counts only for the process the record names.

The scripts walk what is below the state folder ONCE, without following links, reading each entry's link type and owner as they go (the read-back reuses the list, and reads each SDDL through .NET rather than one `Get-Acl` per file: 3,000 files in `link\inbox` had made the check take 7 to 9 s), and refuse a junction or symbolic link (cloud placeholders such as OneDrive's are walked as ordinary files); every folder below, and the files the read-back names (the five top-level files, every file under `link\`, each secondary slot's `server.json`), must be the user's. A refusal lists the first five problems and how many more.

No native call changes an owner (a successful `/setowner` would take over a folder another account made and granted the user the right to take; the temporary folder of a new start could be swapped for such a folder): an existing folder is read with `icacls /save` and left alone when its permissions are already the owner's and SYSTEM's, and a wrong one is changed only after one PowerShell has read its owner as a SID and found the user, `BUILTIN\Administrators` or SYSTEM (and the folder is checked to be the same one right before the call; a swap in that one process start is a documented residual).

The owner is gated again in PowerShell before any secret exists, and the folder's own owner and every entry's owner are read before anything below it is changed; the same three owners are accepted everywhere. Before the first file is created in a state folder (an existing one, or a newly made one right after it is made), one PowerShell reads its owner (remembered by the folder's file identity, so a pi session reads it once): another account's folder is refused with nothing created or written in it, the reason going to stderr and the JSON of `up`, not into the folder.

A look at a folder that holds a record (a session's look, `status`, `up`, `stop`, `restart`) passes the same owner gate before it asks whether the pid lives, sends a hello to the record's pipe, or tells anything the record says: another account's folder is refused with the same `acl` error, and nothing is sent or written. The read is the memo's, so a pi session spends one PowerShell on it at its first look (a refusal and a failed read are remembered too, so a look every 2 s starts none), and a shell command, being a new process, spends one; a folder with no record is not read.

A cold `up` and a `stop` of a server that is down spend one as before. The read never holds a pi session's event loop: it is an asynchronous child process (a PowerShell start is 2 to 5 s on the VM), the requests that come while it runs (a look, a link request, the GUI) wait for the one read and get its verdict, and a folder replaced while it was read is read again instead of remembered.

Where there is no ACL (macOS and Linux) the same gate is a stat of the state folder, the slot's folder and the record, before the record is read: one that another uid owns is refused with the same `acl` error and the same words ("belongs to another account", exit 3 in a shell), and no process is started. The walk and the reset calls are not atomic: an entry planted between them is a known, bounded residual. A start refused because the folder belongs to another account writes nothing: the reason is in the error and the JSON of `up` (a folder that is not ours gets no `start-error.json`).

A record is no longer trusted without the owner read (R13-F003, closed before the server carries session content). `icacls /T /L` descends a junction, so the refusal of junctions in the walk is what protects their targets; a junction planted between the walk and the calls is a known, bounded residual. An account that can write the parent of the state folder can always win the swap of the temporary folder and make the first `up` fail (nothing is taken over). A server that cannot protect the folder writes `start-error.json`, so `up` exits 3 with `acl`. A `server.lock` that cannot be opened is repaired with `icacls /reset` once.

The stopped record of a server that is gone does not pin the pi-intercom scope for the next start. The folder's exact owner (`O:`) is checked in PowerShell: before the server is created (a folder another account owns ends `up` with `acl`, exit 3) and again before any secret is written; the folders below are made the user's and checked too. A failing `icacls` is told by a fixed message for its step and exit code with what to do (for a folder an elevated run made: run pi once elevated, or delete it), and the program's own text only as printable ASCII detail.

The system's programs (`powershell`, `whoami`, `icacls`, `cmd`, `clip`) are called from `%SystemRoot%\System32` by absolute path, and every other program the package starts (`herdr`, `git`, `tailscale`, `ps`, `sh`, the opener and clipboard commands) is found by a PATH search that skips empty, `.`, and relative entries and never looks in the current folder, then spawned by the path found, so a `git.exe` planted in a repository is never run.

</details>

### The owner gate costs PowerShell starts on Windows

Before a request trusts a record, or writes into an existing state folder, one PowerShell reads the owner of the state folder, the slot's folder and the record (a foreign owner is refused with exit 3 and nothing is sent or written; a read that runs out of time is a wait, exit 1, and is read again). A pi session reads it once per folder identity (its first look; later looks cost none); a shell command is a new process and reads it itself.

<details>
<summary>Details</summary>

Each read is followed by one `icacls /save` that checks the folder is closed (the owner's and SYSTEM's DACL only): a folder that is open is protected right there (`icacls /inheritance:r /grant:r`, then another `/save`; any other explicit grant it still shows, such as the BUILTIN\Administrators ACE of a folder an elevated token made, is taken off by SID with `icacls /remove:g *<SID>` and the folder is read once more, the check itself unchanged), and then remembered.

If that protect fails it is told once (a process warning for `cli.mjs`; in a pi session the look tells it once, since pi silences process warnings), and the folder is read again at most every 60 s (at once when a record in it changed identity), not at every look. Counted per command, in PowerShell starts and (in brackets) `icacls /save` calls (a count pinned by fake runners; the Windows time is not measured): a session's first look at a folder with a record 1 [1], later looks 0; `status` 1 [1] (and a `whoami`); `stop` of a live server 1 [1] (and a `whoami`); a second `up` 1 [1]; `restart` of a live server 2; a cold `up` 2 [2: the gate's, then `secure`'s DACL read; a new folder is protected and read back before the gate, so its gate adds one more]; an open folder adds one protect call and one more `/save` to its first read.

Before the gate `status`, `stop` and a second `up` cost none, so a shell that polls `status` on Windows pays one start (2 to 5 s) per poll; this is accepted. Where there is no ACL the gate is a stat of the owner (a link's own owner first, then its target's; root counts as the user's), and costs no process. A folder that a `sudo` run made and the user cannot use is told as that (`sudo chown -R` it, or remove it with sudo).

</details>

### Starting

A pi session with a screen in Herdr looks at session start and every 2 s: when no live server runs for its slot, it starts one detached (`detached: true`, `stdio: "ignore"`, `windowsHide: true`) from its own package, under `server.lock`, and holds the lock until the server's `hello`. The environment it builds drops the session's identity (`PI_INTERCOM_SESSION_ID`, `PI_INTERCOM_STABLE_ID`, `PI_SUBAGENT_*`, `STRAW_BOSS_ROLE`) and keeps `PI_INTERCOM_SCOPE_ID`, `PI_INTERCOM_TRANSPORT`, and `PI_INTERCOM_TCP`, which the record keeps; a session on another scope or transport uses no server and says so once. A failed start is told once with its reason and tried again after a minute. A subagent and a session without a screen start nothing.

<details>
<summary>Details</summary>

**Versions.** A session never starts a server from an older package than the one that runs; it says so once. A session on a newer package asks the live server to upgrade, which restarts it from the newer package (`restart reason=upgrade` in the log). Going back to an older package happens only through `/boss server restart --downgrade` (or `cli.mjs restart --downgrade`), after a confirm that says it is older.

</details>

### Restarting

```mermaid
sequenceDiagram
    participant R as Requester
    participant O as Old server
    participant N as New server
    R->>O: restart, with a reason (holding server.lock)
    O->>O: write "restarting" to server.json, exit
    R->>R: touch "since" every 2 s
    N-->>R: hello
    Note over R,N: a record not touched for 10 s counts as gone
```

Every restart keeps the server's port when it is free and the GUI's token (see [Browser view](#browser-view)). The requester takes `server.lock` and asks the server to restart with a reason; the old server writes `restarting {began, since, reason, by}` into `server.json` and exits (code 75 for a `serve` server), and the requester then touches `since` every 2 s until the new server's `hello` (the starting server touches it too), writing only while the record is still the old server's, so it never overwrites a newer server's record. A `restarting` record not touched for 10 s counts as gone.

<details>
<summary>Details</summary>

The requester holds the lock until the new server answers, except for a `serve` server: its supervisor starts the next `serve`, which needs the lock, so the requester lets go of it for that wait and takes it again only to start a detached server itself when no supervisor did; if a `serve` holds the lock past the start budget (20 s, 60 s on Windows) while it starts, the requester reports the restart as done once that server answers, not `busy`. A server that is down starts whatever the once-a-minute limit says; a `serve` server that is down while another requester's `restarting` is fresh is waited for the same way instead of being replaced by a detached one.

A restart is refused when the requester's broker scope or transport is not the record's (`serve` taking over a detached server likewise), and `serve` never replaces a server of a newer package (started from an older package, a `serve` therefore exits 1 each time its supervisor launches it again, under `KeepAlive` or `Restart=always`, until the package is upgraded or the newer server is gone). `stop` is refused from another scope or transport the same way.

Only a restart someone asked for (an agent, `/boss server restart`, `cli.mjs restart`) counts for the once-a-minute limit that agents are held to; an upgrade or a `serve` takeover does not, and the limit is checked under the lock, so two asks at once get one restart. A session judges an upgrade by the version of the package on disk beside the `cli.mjs` it would start, not by the code it loaded, and treats an upgrade whose new server is not newer than the old one as a failure (told once) instead of asking again at every look; it asks again only when the server's version or the package's changes, never as time passes, so a stale `dist/` cannot restart the server once a minute. A restart while a train runs (its board live and its session's process the one that wrote it) loses which train the server opened and brings its car book back only as unconfirmed history and a private resend list, so the train cannot land: `cli.mjs restart`, `boss_server restart`, a tower run's restart, and the upgrade or desk-switch restart of `cli.mjs up` are refused naming the trains, `--force` with a `--reason` goes ahead, and so do the boss's `/boss server restart` (its confirm names the trains) and the GUI's Restart button (which names none); an upgrade waits, the server's log says so once per wait (`upgrade-deferred`), and a later look asks again once no train runs. A train the server opened that has not written its board yet is not seen.

**`cli.mjs`** (`node dist/server/cli.mjs …`, or `npm run server -- …` in a checkout, which runs `src/server/cli.ts` through tsx; a session in a checkout without `dist/` starts the server as `node src/server/cli.ts`, which needs Node 22.18 or newer):

| Command | Effect |
|---|---|
| `up [--dir FOLDER --label NAME] [--timeout SECONDS] [--exact] [--force --reason TEXT]` | Make sure a server runs; print one JSON line (`url` (the GUI's, from the server's own answer once it answers 200), `pid`, `started`, `version`, `package`, `mode`, `desk`, `server` = `found`, `started`, `restarted`, or `upgraded`, `log`, `steps` (herdr, version, server, gui; with `--dir` also integration, base, tower), `warnings`). `up` is the boss's own start, so it starts a GUI that was stopped on purpose; remote access that cannot resume is the `remote_off` warning, and Wi-Fi access that is wanted and could not come back is `lan_off`. `--timeout` bounds the waits of the call, the lock wait and the start wait together, and every Herdr call of the desk steps (90 s by default on Windows, 30 s elsewhere), counted from the moment `up` begins its steps in the running `node` process: starting `node` and loading the CLI before that, and leaving it after the answer is written, are outside it (about 0.5 s on a quiet machine, and seconds more on a starved one: with 16 busy processes on 4 vCPU `--timeout 5` ended after 11.7 s on the wall, 5.3 s of it the call's own), so a caller's own limit on `up` should be the timeout plus a margin; when a wait runs out the JSON on stderr names it beside `step` as `wait`: `lock`, `start`, `hello`, or `exit`. A running newer server is `server_newer` in `warnings`, or exit 1 at step `version` with `--exact`. `--dir` and `--label` add the desk steps and need `STRAW_BOSS_DESK=1` ([Desk mode](#desk-mode-up---dir)): `integration`, then `base` and `tower` before `gui`, and `workspace`, `pane`, `tower`, `created`, `integration` in the output. |
| `serve` | Run the server in the foreground, for a supervisor (systemd, launchd). It takes over a detached server on the same port (under the same token); another live `serve` makes it exit 4. |
| `stop` | Stop the server on purpose (`stopped` in `server.json`); pi sessions do not start it again (their looks leave a stopped server alone), and only a boss command (`up`, `serve`, `/boss server`) clears it. Refused for a `serve` server, exit 5: stop its supervisor. |
| `status` | Print one JSON line: `state` (`live`, `restarting`, `stopped`, `gui-stopped`, or `gone`, [States for a shell](#states-for-a-shell)), the record's facts (never the secret), the GUI's `url`, the live server's uptime and remote access (`remote`), Wi-Fi access (`lan`: whether it is wanted and on, the port, the entry `url` without the token, the served addresses with their interfaces, the count of pending pair requests, and a `note`), and the last start error when it is gone. Works with the server down. |
| `restart [--reason TEXT] [--by TEXT] [--downgrade] [--force]` | Restart on the same port, under the same token (a `--downgrade` to a package from before D27 draws a new token and unpairs every device). The reason is 1 to 200 characters on one line; `--by` names the asker in the log (the GUI's Restart button uses it). Refused, exit 1, while a train runs; `--force`, which needs `--reason`, restarts anyway. |
| `logs [--lines N] [--follow]` | Print the log's tail (200 lines by default). |

Exit codes: 0 done; 1 a step failed (one JSON line on stderr); 2 usage; 3 the server cannot run (`start-error.json` says why); 4 `serve` found a live `serve`; 5 `stop` found a `serve` server.

</details>

### Reload pass

After an install every running pi session keeps the sb it loaded until it reloads. A reload pass, the command center's way to reload mains ([spec](specs/2026-12-09-command-center.md)), reloads the idle mains, chatters and trains of this computer onto the sb on disk. The boss starts one with `/boss reload` in any pi or with `cli.mjs reload` from a plain shell. Until the command center has a main of its own, this computer's standing main may start one too, with `cli.mjs reload` from its shell; any other main, a chatter, a tower, or a subagent can ask the standing main instead. The primary sb server runs the pass and keeps it in `<state>/reload/<pass>.json`, so the command may exit and the pass goes on, and a server restarted mid-pass takes it up again.

After an install, run `/boss reload` or `cli.mjs reload` when you want to reload sessions. The primary server logs the version change as `reload-install` but starts no pass, even in auto mode. If a pass was already running, the server resumes its unfinished targets on the version now on disk, without adding sessions or extending the deadline. It waits for each reload already in flight and retries once if the old version comes back. Check `/boss reload status` for progress.

<details>
<summary>Details</summary>

- **Targets.** Mains of every kind, chatters, and trains on this computer. `--session` names some (a name, a session id, or its first 4 characters or more; one that names more than one session refuses the start), `--stale` keeps the sessions whose loaded sb differs from the one on disk. Never a subagent, a tower or head run (each run is a fresh pi), another pane, or a teammate's device. One pass runs at a time. A second request joins it. You can add a session not yet in the pass to pick up new settings even if it already runs the version on disk, unless you use `--stale`. Pending sessions are never added twice. A finished session can rejoin if its loaded version differs from the one on disk.
- **Order.** Oldest bundle first, at most 3 reloads at a time and 1 at red. The session that started the pass goes last, and is told the result of the others before it reloads.
- **In process.** The server asks the session's sb through its bridge (`reload` on the hub's channel). That sb checks again, at the moment, that no turn runs, no message waits, no dialog is open, its editor is empty, no subagent runs, and no monitor or loop is active (unless `--include-armed`). Then it queues its own `/boss-reload` once pi settles, and that command calls `ctx.reload()`: nothing is typed, so a draft is never touched. The new runtime reports through its bridge and leaves one line in the session: `sb: reloaded by the command center (pass r3, sb 0.155.1 → 0.156.0)`.
- **Typed.** A session whose sb has no in-process reload, or did not answer twice, gets `/reload` and Enter from the Herdr CLI (`herdr pane send-text`, then `send-keys`), the only processes a pass starts. Any idle pane whose editor its sb reads as empty may be typed into, a focused one only after 2 minutes idle; never one with text. A session the server cannot read (no bridge, as for a while after a server restart) waits, and is `skipped: unknown` at the deadline. A typed reload counts only when the session comes back from a start whose reason is `reload`; after 2 minutes without one it is `failed: no reload seen`.
- **Guards.** One gate decides, `src/server/reloadgate.ts`, with its table test: a working or blocked pane, live subagents, a running monitor or loop, and a train or integrator while a train step runs make a target wait. Past the deadline (`--deadline`, 30 minutes by default) a wait becomes `skipped` with its reason. A pass never stops a turn, closes a pane, or presses Escape.
- **Seeing it.** `cli.mjs reload status` and `/boss reload status` print one line, `reload r3 · 6/11 done · 3 waiting (api: subagents, web: busy) · deadline 14:40`, and `--json` each target's state. `cli.mjs reload --watch` prints one JSONL `progress` line per look, for `MonitorCreate`, and ends with a `monitorOutcome` line: `reload r3 ended · 9 reloaded · 1 typed (old: sb 0.150.2 → 0.156.0) · 2 skipped (api: subagents; web: monitor) · 0 failed`. `reload cancel <pass>` skips what still waits. The server log has `reload-start`, `reload-request`, `reload-typed`, `reload-done`, `reload-skip`, and `reload-end`.

</details>

### In a session

After `cli.mjs stop` the sessions do not restart the server: it was stopped on purpose, and only `up`, `serve`, or `/boss server` start it again. `/boss server` shows the state and starts the server when it is down, also when it was stopped on purpose. `/boss server stop` stops it on purpose after a confirm that says every workspace then loses its live tower and mains are demoted 15 s later. `/boss server restart [--downgrade] [reason]` restarts it after a confirm, which names any train that runs. The `/boss server restart` command also clears a stop on purpose (it is the boss's own start).

<details>
<summary>Details</summary>

The `boss_server` tool, registered in a joined session with a screen, gives an agent `status` (works with the server down), `logs` (`lines`, at most 200), and `restart` with a reason of 1 to 200 characters on one line, which goes into the log with the asking session. A restart through the tool is refused while the boss stopped the server on purpose, is taken once a minute for the whole machine, and starts a server that is down. A remote turn cannot call `boss_server` at any level, dispatch included. That block is on the tool only: a peer at `dispatch` level still has `bash`, so it can run `cli.mjs stop` or `restart`, or kill the server's pid. Until the server checks run tokens (the tower steps), the block is not a boundary at that level.

</details>

### States for a shell

```mermaid
stateDiagram-v2
    state "GUI stopped" as gs
    state "Server stopped" as ss
    [*] --> live
    live --> restarting: restart
    restarting --> live: hello
    restarting --> gone: 10 s
    live --> gs: GUI stop
    live --> ss: stop
    ss --> live: up
    gone --> live: up
```

A program that shows the GUI (the straw-boss-desk shell) tells the stack's state from `server.json` (and `gui.json`), or reads it from `cli.mjs status`. `restarting.since` is touched every 2 s by the server that is starting, so a restart counts as under way only while that touch keeps coming, however long the start takes; there is no fixed overall limit.

<details>
<summary>Details</summary>

| State | How to tell from the files | `cli.mjs status` | What the shell does |
|---|---|---|---|
| live | `server.json` has no `stopped` and no `restarting`; its `pid` is alive and started at `started`; a GET of the URL answers 200 | `{"state":"live", …}` | Show the page. |
| moved | live, but `gui.port` or `gui.token` differs from the URL the shell loaded (a taken port, a lost store, or `/boss gui rotate` changes the token; a plain restart does not) | `live`, with the new `url` | Load the new URL once it answers 200; the old one answers 403. |
| restarting | `server.json` has `restarting` whose `since` is within the last 10 s | `restarting`, with `reason` | Keep the page until the restart ends; it reconnects to the same URL (the token is kept), and a new URL appears as moved only when the token changed (D27). |
| gui stopped | live, and `gui.stopped` (`gui.json`'s `stopped`) is set | `gui-stopped` | Say the GUI was stopped; `up` starts it again. |
| server stopped | `server.json` has `stopped` | `stopped` | Run `up` at the next launch (it clears `stopped`). |
| gone | none of the above: the PID is dead or started at another time, or `restarting.since` is older than 10 s, or the URL has not answered for 10 s while nothing touched `since` | `gone`, with `lastError` and the `start-error.json` reason when there is one | Run `up`. |

On the happy path the shell reads no file at all: `cli.mjs up` prints everything it needs (`url`, `pid`, `server`, `steps`, `warnings`), and `cli.mjs status` prints the state above as one JSON line. Files are for watching between launches, and `cli.mjs logs` for debugging.

**Migration**, in three releases that the shell pins one at a time: S1 (the server ships) writes `gui.json` under the unchanged contract and `server.json` as its documented successor, with `up`, `status`, and `logs`, and nothing has to change in the shell; S2 (one minor later) makes `server.json` the documented contract, which the shell uses through `up`'s output and `status`, keeping `gui.json` as a fallback; S3 (after the shell confirms S2 in its pin) drops the fallback, and `gui.json` stays on disk for older shells, marked deprecated here, and is never removed without a note in the release. No schema version is added: the shell keeps pinning the pi-straw-boss version.

</details>

### Desk mode: `up --dir`

A shell that shows the page itself (straw-boss-desk) starts `herdr server` with `STRAW_BOSS_DESK=1` and runs one command, which makes the shell's home base and finds its tower ([desk spec](specs/2026-10-26-desk-mode.md), S3 to S6, as [the sb server spec](specs/2026-10-26-sb-backend.md), *Desk mode: what changes*, has them):

```sh
node <pi-straw-boss>/dist/server/cli.mjs up --dir <folder> --label <name> [--timeout <seconds>] [--exact]
```

<details>
<summary>Details</summary>

The GUI no longer waits for a tower pi: the sb server serves the page from its own start, so `up` returns as soon as the server, the base, and the tower's standing pane are there. **What the shell can count on:**

- **The switch** is `STRAW_BOSS_DESK=1` in the environment that started `herdr server`, so every pane inherits it, and in the environment of `up`. `up --dir` refuses with exit 2 when `up`'s own environment lacks it, which catches a shell that forgot it; `--dir` and `--label` go together (exit 2 otherwise). A server that runs without the switch is restarted with it (`server: "restarted"`); one that runs with it, found by an `up` without it, is left alone with the `desk_on` warning. Nothing changes for a machine that does not set it.
- **The state directory** is `$PI_CODING_AGENT_DIR/straw-boss/` and no other variable moves it (a second variable that one pane missed would split one machine into two GUIs). Files a shell may read there: `gui.json` and `server.json` ([the contract](#browser-view), [States for a shell](#states-for-a-shell)), and `desk.json`, `{workspace, dir, label}`, the home base (written by rename, mode 600). `desk.lock` and everything else is for pi-straw-boss.
- **The steps**, each named in a failure (one JSON line `{step, reason, steps, warnings, log}` on stderr, exit 1; the exit codes of `up` otherwise stand):
  1. `herdr`: Herdr's socket answers.
  2. `integration`: `herdr integration status` is read, and `herdr integration install pi` is run unless its `pi:` line says `current` (an outdated one is installed again, so a Herdr update brings it along); the line must say `current` afterwards. Herdr's install fails (exit 1, "extension directory not found") when `<agent dir>/extensions/` does not exist (a fresh agent directory), so `up` makes the folder first: the folder of the file Herdr's own `pi:` status line names, wherever the environment points. Without the integration Herdr never names a pane's pi session and the pane stays out of the net, which every session also warns about 20 s after its start. The output says `current` or `installed` (the `integration_installed` warning). Normal mode never installs anything.
  3. `version`, `server`: as without `--dir` (start, find, restart for the switch, or upgrade).
  4. `base`: under `desk.lock` (a second `up --dir` while one holds it fails here with "busy"; a lock of a dead process, or of one that started at another time than the lock says, or older than ten minutes is taken over, one run at a time, as `server.lock` is; on Windows a process's start time arrives from a background read that takes seconds, later than a short `up` lasts, so there a lock whose pid a live process now holds is not told apart from its holder and stays until the ten minutes are up, rather than every busy `up --dir` waiting for the read), `--dir` must be an existing folder (make it first, and put it in a visible folder under home such as `~/Straw Boss`: a hidden folder is not pickable, so the page's folder steps in that base would start at home).

     While Herdr lists the workspace `desk.json` names, it is the base, whatever `--dir` and `--label` say this time (a Herdr restore keeps workspace ids), as long as it still matches the record: its label is the recorded one (the label `up` made it with) and is not just the folder name of one of its panes (Herdr gives an unlabelled workspace that name and follows a `cd`, so such a label proves nothing), or a pane of it starts in the recorded folder (compared as real paths; case-folded on Windows, which is not verified on a real machine). A base renamed by hand whose panes have all left the folder no longer matches: a new base is made, with `desk_base_replaced`.

     A tower tab proves nothing, since every workspace's tower tab carries the same label; so a base whose tower was quit and whose other tabs work elsewhere is still the base and gets a new tower, and a workspace of the person's with a tower of its own is not taken for it. Herdr numbers a new workspace from the highest id it restored, so a quit base's id can return as a workspace of the person's; that one is left alone, a new base is made, and the `desk_base_replaced` warning says so. A kept base opens its tower in the recorded folder; `--dir` is checked only when a base is made.

     Otherwise `up` creates a workspace in `--dir` with `--label`, labels its first tab as a tower tab and marks its root pane `sb_role=tower`, so the base has no stray shell tab, and records it. Its shell gets no Straw Boss environment. A base that cannot be marked is closed again. A `desk.json` that is no record is told in the `desk_json_unreadable` warning and the base is made again.
  5. `tower`: `ensure-tower` on the base's workspace ([The tower service](#the-tower-service)): the server takes that pane as the standing pane, registers the tower's identity, and writes the `tower` token; no pi starts and nothing waits for a restored one (a pi a restore resumes in the standing pane is quit). When `up` made the base in this run it tells `ensure-tower` the root pane and the time; the server believes that only when the pane is the workspace's only pane and the claim is under 30 seconds old.

     The same claim then ends a tower service still registered for that workspace id (Herdr killed with its session unsaved numbers the new base like the lost one), whatever that service did in the pane meanwhile (it may have proven the new base by its glyph, which is any tower's, typed the prompt there, and shown its stand-in), so the new tower, with the base's label and folder, gets its tokens at once instead of at the next 4-minute refresh; the lost service's looks stop at that moment.

     The pane counts as a fresh shell, so on Windows (where Herdr cannot tell an idle shell from a busy one) the `tower>` prompt is typed into it, only when it is also marked as a tower, holds no agent, and the server has typed nothing into that terminal since (`claimGate`): the prompt is typed into a pane once, whichever service stands for it. Any other pane is never typed into there. A tower the person closed has dropped its record, so the next `up` opens a new one in the same base; a base the person quit is made again. It needs the tower service (`towerRuns.enabled`, on by default): with it off the step fails with the server's own words.
  6. `gui`: the URL answers 200 ([`gui.json` as the contract](#browser-view)).
- **The output** is the JSON of `up` plus `workspace` (the base), `pane` (the tower's standing pane), `tower` (its intercom id), `created` (whether this run made the base or the tower), and `integration`. A second run prints the same base and `created: false` and opens no tab; after `herdr server stop` and a new server, `up` finds the base by its workspace id and the restored tower, and opens nothing.
- **What the page hides** in a desk stack: GUI remote access (the settings page's Phone & devices), as presentation only (the routes stay); `/boss gui` prints the URL and opens no browser; the folder pickers offer the shell's native dialog when its preload exposes `strawBossDesk.pickFolder` ([in the page and the session](#browser-view)).
- **Stopping** is the shell's: `cli.mjs stop`, then `herdr server stop`. Its next launch runs `up` again. The server `up` starts is detached and recorded in `server.json` (`pid`, `started`), which is what the shell stops with `cli.mjs stop`.
- **Straw Link** keeps one state directory, so `link/` sits beside `gui.json`; the link holder is the primary server. The home tower works in the shell's folder, so it holds no team's messages (delivery goes to a tower whose folder is inside a team's project); they wait in the inbox until a base in the project is open.

</details>

### Language

sb's own words come in English or Traditional Chinese: the server's (the stand-in's message, the head workspace's label, the language a run's brief asks its cards in), the tower prompt's, and the `/boss` commands' in pi (`src/locale.ts`). `locale` in `~/.pi/agent/straw-boss/config.json` sets it, `"zh-TW"` or `"en"`, and wins over the environment; without it the environment says, as a shell reads it (`LC_ALL`, then `LC_MESSAGES`, then `LANG`: `zh_TW`, `zh_HK`, `zh_MO`, or `zh-Hant` is Traditional Chinese, every other language English), else the system's own language. A value this build does not know, or a file it cannot read, is no setting.

`/boss locale` shows the language and where it comes from; `/boss locale zh-TW`, `en`, or `auto` (back to the environment) writes the file, keeping its other keys, and refuses a file it cannot parse. Every reader reads the file at each call, so the server and the `/boss` commands follow at once, a tower prompt from its next start, and a run from its next brief; a card keeps the language it was written in.

### The tower service

One switch, `towerRuns` in `~/.pi/agent/straw-boss/config.json`: `{ "towerRuns": { "enabled": false } }` (`max`, the most pi runs at once, default 4, is for the [local runs](#local-runs)). **It is on by default**: a missing `config.json`, or a `towerRuns` without `enabled: false`, means on. A `config.json` that cannot be read or parsed also means on, but the server says so once: an `error` line with `code=config` in the log and the status's `lastError`, since the file's own `enabled: false` is not obeyed meanwhile. With `enabled: false`, towers stay resident and nothing in this section happens.

<details>
<summary>Details</summary>

The server reads it at start and at every `ensure-tower`, so changing it needs no restart. Turning it off takes effect for the server within one refresh (4 minutes): it releases its tower identities, clears its `tower` tokens, and purges service records, queues and ledgers (not quarantine archives or a workspace with an interrupted queue operation); until then a session that finds the live identity's token still reaches it, and what it sends is queued and never read. A server that starts with the switch off purges the leftovers too. The service stands in for the tower; what wakes a pi for the events it gets is [the local runs](#local-runs) below ([spec](specs/2026-10-26-sb-backend.md), **The tower service**).

</details>

#### A workspace gets one

```mermaid
flowchart TD
    c["A promotion, /boss tower,<br/>call_tower from a main"] --> e["ensure-tower<br/>over the control socket"]
    e --> t["Reuse a marked tab,<br/>or make the tower tab"]
    t --> i["Register the tower identity<br/>with pi-intercom"]
    i --> w["Write the tower token<br/>and service.json"]
```

A workspace's tower is not a pi any more: opening one asks the server `ensure-tower` over the control socket. The server reuses a marked tower tab or makes one, registers the tower identity with pi-intercom, and writes the workspace's `tower` token and `service.json`. A sub workspace is answered with its parent's tower.

<details>
<summary>Details</summary>

`openTower` (a promotion, a chatter that dispatches, the two-session rule, `/boss tower`, `call_tower` from a main) asks the server `ensure-tower {workspace}` over the control socket instead of starting a pi; a live tower token is the tower and is not asked about. The server reuses a marked tower tab or a bare one (the radio tower glyph, one shell pane, no agent), else makes the tab with no Straw Boss environment, moves it first, marks its pane `sb_role=tower` (the **standing pane**, left at its shell prompt), registers the **tower identity** with pi-intercom (id `sb-tower-<workspace id in lowercase>`, or `sb-tower-<slot8>-<id>` on a secondary slot; name `tower · <label>`; cwd `<slot>/tower/<workspace id>`, a folder no pi runs in; `herdrPaneId` = the standing pane), and writes the workspace token `tower` and `tower/<workspace id>/service.json`. A tower whose standing pane closed between runs gets its tab made again the same way ([When the pane closes](#when-the-pane-closes)).

A sub workspace is answered with its parent's tower. `/boss tower` is the boss's own command, so it also starts a server that was stopped on purpose; an automatic open against a stopped server fails with "the sb server was stopped on purpose; /boss server starts it again".

</details>

#### An attended device wakes one for a teammate

When a message from a teammate waits for a project that has no tower, the link holder asks the server to wake the tower of a workspace this computer already has: a workspace with a pane inside the project, or the one the sender named. The sender's trust must be `reply` or higher (a member with no `link.trust` entry is at `reply`, so every member of the team qualifies; a sender who left the roster is dropped first).

<details>
<summary>Details</summary>

The server never makes a workspace or a base for it, and moves no focus and types into no other pane; the one thing it may make is the tower's tab in that existing workspace, when the workspace has none (the boss's ruling of 2026-11-07). With no such workspace it makes nothing and says so. A name the sender wrote that is no workspace of this computer (or is the head or a sub workspace) costs no wake: the holder answers it itself, and so it does when `towerRuns` is switched off.

One wake runs per project and workspace asked for (by its id), a sender has at most 3 in flight, and the next try waits a minute after the last ended, then two, four, and so on up to 30 minutes (10 for a failed one); a wake that found no workspace is tried again at once when a workspace with a pane inside the project appears. The link log has `tower-wake`, `tower-woke`, `tower-wake-none` and `tower-wake-failed` (no message text) when the state changes, not at each try. While a wake is queued or runs, and for two minutes after the first that worked, the Link button and pi show no notice for the message.

They show one only when the wake failed (the reason is in plain words), when no workspace exists or tower runs are off (it says what to do), or when a wake that worked has not got the message taken in two minutes. The message then gets its ally run as for any tower the server runs.

</details>

#### An unattended device opens one for a controller

When a message from a sender at `dispatch` (the policy file's `trust`) waits for a project that has no tower, the link holder asks the server to open one: a workspace of Herdr with a pane inside the project, else a new workspace at the project's real path, then `ensure-tower` on it. Only an unattended device does this, never for a sender below `dispatch`, never outside the project, and never a workspace whose name the sender chose. One open runs per project, and the next one waits 60 seconds after the last ended (`tower-open`, `tower-opened`, `tower-open-failed` in the link log). The message then gets its ally run as for any tower the server runs. An ally run at `dispatch` opens its main with `boss_open_main` (the `run-tool` request), which a run token's control-socket `open-main` refusal does not touch.

#### What the server keeps up

The `tower` token and the pane's `sb_role` and sort key every 4 minutes (their TTL is 10). The head watch: on one events connection, a change of the head workspace is noted as a digest line in every tower workspace. The opener (`boss_open_main`) and the `close-main` ask run in the server for the identity: the identity registers the `straw-boss/control` channel, so a main's check that the sender is the workspace's `tower` token holder holds, and the opener's ledger (sender, a hash of sender and request, outcome, tab, main) is kept in `tower/<workspace id>/opened.json` for 24 hours, so a request already tried is not tried again after a restart. Control commands: `ensure-tower`, `close-tower`, `open-main`, `close-main`.

#### Resident towers, restarts, and the queue

A resident tower of an older build keeps its workspace: the service waits while it lives, and a read that fails (the server's own broker connection is not up yet) counts as "may live". A live service checks before each publish and yields to a foreign holder of the token. A hand-over whose first ask failed asks once more.

<details>
<summary>Details</summary>

A `roles/` record becomes a service only when its pane is in the recorded tab and that tab carries the tower glyph, or the pane carries the live tower's `sb_role=tower` mark and runs the record's own session file (that tab gets the glyph); since 0.75.0 the record and the file alone make none, for a session can write both. Every events reconnection after the first (Herdr restarted) opens the one-minute recovery window, whichever of it and the watch's takeover comes first. Unresolved events do not expire. Each workspace refuses a new event at 1,000 waiting or 2,000 including parked events. It keeps the events it already accepted.

</details>

#### When a tower ends

Closing the tower's tab (or the pane, or the workspace) in Herdr, or `close-tower`, ends the service (the server's own close of an idle standing pane does not: [When the pane closes](#when-the-pane-closes)): the identity leaves, the tokens go with `sb_tower_quit=<members it left>` as a quitting tower writes it, and `service.json` is deleted; the queue stays. Herdr can reuse a workspace ID. When a new tower opens there, it cannot see or take events last written more than 24 hours before it opened. The local owner can preview and quarantine those files even while the tower is closed, and restore parked copies in the original folder after reopening. Restarting the same service does not apply this cutoff. A pane or tab list that Herdr fails to answer is unknown, not a tab that is gone: the service stays and nothing is demoted. A server that stops or restarts only releases its identities: tokens and files stay, and the guard counts a tower identity of its own slot as live while that slot's `server.json` has a fresh `restarting` that began less than 30 s ago.

#### A Herdr restart

A new Herdr server has no tokens. The server finds each tower tab again by the recorded pane and tab, else (for a minute after the takeover or the server's start) by a tab labelled with the glyph that has one pane in the workspace, writes the marks again, and registers the identity again when the pane changed. A tab not back within that minute ends its service. **The ids prove nothing.**

<details>
<summary>Details</summary>

Herdr numbers workspaces, tabs, and panes with short counters that repeat across Herdr servers, so a Herdr that lost its saved session can give the boss's own new workspace the id the tower's had (the server would type the tower command into the boss's shell, mark it, and start a run there). After a Herdr came back, or when the server starts from `service.json`, a service is **seated** only once the pane under its recorded id is in a tab labelled with the tower glyph (`seatGate` in `typegate.ts`; the glyph is what a restore keeps of a tab the server made, while tokens and the pane's environment are gone).

Until then it types nothing, writes no marks, and wakes no run, and its Herdr connection or watch firing again voids a proof read before it. **The proof is for one terminal.** Herdr gives every pane of a new server a new `terminal_id`, and the connections are acknowledged again only up to two seconds after the new server answers, so a flag voided by them alone would be believed for a stranger's shell under a reused id in between.

Each act that rests on the proof (a typing, the marks, a run's start, and the start of pi itself after the prompt has left) therefore asks `proofGate` of a listing of the pane read just before: a pane listed in another terminal than the one proven means a new Herdr, which voids every proof and opens the minute at once (`tower-unseated` in the log), and the look proves the seats again; a listing that fails proves nothing, and a wake refused for it is made again at the service's next refresh.

A proof made for a pane the server made a moment ago takes the terminal of the first listing that shows it; where Herdr lists no terminal ids the proof is the glyph's alone. A run that began before the change ends as `herdr-restart` without having started pi, and its pane is not marked fresh. A pane in any other tab is a stranger's: for a minute after the restart the glyph tab is looked for under other ids and followed if it is there; else the service ends as a quit tower's does (`tower-closed`, the queue kept), and the stranger's workspace and pane are not touched, not even to clear a mark.

A tab that is gone from a service not seated on this Herdr ends it the same way unless the workspace under the recorded id still carries the label the service made: otherwise the workspace gets no `sb_tower_quit` (RVSEAT6-F006). A pane or tab Herdr does not list yet proves nothing either way and is waited for. A tab the boss renames away from the glyph cannot be proven after a restart.

</details>

#### Resident towers

A live resident tower (an older pi holding the `tower` token) keeps its workspace: the service waits and registers only once that session leaves (and ends if it closed its tab). A resident tower of this build, started by an older session or brought back by a Herdr restore, asks `ensure-tower` for its own pane at its start, quits once the server has written the token, and leaves the pane as the standing pane; a server that cannot take it leaves it resident, with a notice.

<details>
<summary>Details</summary>

The same ask is made at every `session_start` of a tower, whatever its reason, so a live resident tower of this build that the boss reloads (`/reload`), resumes, forks, or replaces with `/new` is retired by that: it asks, the server takes the pane, and the tower quits. Nothing in the build opens a resident tower with the service on: `openTower` (a promotion, `call_tower`, a broadcast to towers, `/boss tower`) asks the server, which makes the tab and starts no pi until an event wakes a run.

While the service waits, the page shows the resident, not the service: its own comms and terminal, its composer, and its **Quit tower** (which asks its bridge) work as they did before the service. **A resident tower of an older build that is never reloaded keeps its workspace until it leaves** (the service waits for it, as above); to retire one, close its tab in Herdr (or quit it with `/quit`): the service registers the identity once its token is gone, and the next promotion or event gets the server's tower.

`roles/` records with role `tower` whose pane is in this Herdr, in a tower tab or marked as the live tower's, become `service.json` and are deleted (main records are left).

</details>

#### What is queued

A message to the identity is written to `tower/<workspace id>/queue/<seq>-<id>.json`, flushed to disk, with the text as received; the log holds no text. The receipt `queued` goes to the sender only after the fsync, and a message already taken (same sender, base message id with a retry's `~r<n>` cut off, and text hash; `seen.jsonl`, 48 hours, 5,000 per workspace) is not queued again but still gets its receipt. A send to a tower identity that fails is retried for up to 30 seconds by Straw Boss's own sender (`src/reach.ts`), under `<request id>~r<n>`. Before the send, a `call_tower`'s own reads of the session list (finding the tower and checking it is live; the sb server's gate, parked runs and run tools read it once) are tried again at 0.5, 1.5 and 3 s when pi-intercom answers `List sessions timeout` or `Intercom is not connected` (0.132.0).

<details>
<summary>Details</summary>

A queue written before `seen.jsonl` existed is read as it is: the dedupe check strips retry suffixes and keeps the events regardless of age. A link message for a tower the server runs waits in `link/inbox/` and is offered to no session; the boss sees one notice (`a Straw Link message waits … ally runs come with the next step`) until B6.

</details>

### The standing pane

While it stands between runs, the tower's pane (the **standing pane**) is not a bare shell. The server types the tower prompt into its idle shell, and while the prompt runs there it reports a stand-in agent `tower` on the pane ([spec](specs/2026-10-26-sb-backend.md), **The standing pane**). The tower thus keeps its row in Herdr's Agents list and in the [net view](#sidebar-net-view), at the head of its workspace, while the pane stands; an idle pane with no card waiting closes ([When the pane closes](#when-the-pane-closes)).

#### The prompt

`node "<cli.mjs>" prompt --workspace <id> --state-dir "<dir>"` (`src/towerprompt/`), a first word every shell takes, so Windows needs no bash and the node on the `PATH` is the one the boss runs pi from. It clears the pane's screen when it has its first state to show, so the command the server typed does not stay on it (the visible screen only; the scrollback keeps the last run's output), and draws a title (the radio tower glyph of the tab and `tower · <label>`, bold), a state line (a glyph and a colour per state, then `standing by`, `3 queued`, `waking up`, `running`, `closing`, or `held`; printed above what the boss is typing when the state changes), five key rows as the hint (`⏎` wakes the tower, `/new`, `/wait`, `/quit` and `⌃D`, `/boss tower <message>` from any pi session), and the prompt `󰐻 ❯ `.

<details>
<summary>Details</summary>

The lines it says in between (waking the tower, the next conversation is a new session, the server does not answer, the tower did not take it, a command it does not know, leaving the pane) carry a glyph and a colour of their kind. The Nerd Font glyph is the tower tab's own, so the font is assumed to have it. `NO_COLOR` (set and not empty) or `TERM=dumb` takes the colours; `STRAW_BOSS_ASCII=1` in the shell the pane runs takes every glyph outside ASCII (`# tower - <label>`, `o standing by`, `Enter`, `tower> `); `TERM=dumb` also takes the clear.

With no terminal (a pipe, a log) the output is plain ASCII with no escape sequence, unless `STRAW_BOSS_ASCII=0` asks for the glyphs; the look is `src/towerprompt/look.ts`. The words are in [sb's language](#language), read when the prompt starts: English, or Traditional Chinese (`locale` in `config.json`, else the shell's `LC_ALL`, `LC_MESSAGES`, or `LANG` saying `zh_TW`, `zh_HK`, `zh_MO`, or `zh-Hant`). It polls the server every 2 seconds over the control socket with the secret of the state folder's record, as the CLI does (the record is read once the folder's owner is judged), starts nothing, and holds no run token; a server that is down or loading is waited for and said once.
- **The wait cards** (`src/towerprompt/waitblock.ts`, `cardview.ts`, `pick.ts`). Under the state line the prompt prints a block of the cards open for this pane's tower (the head's own on the head pane), once per change of the server's digest, which `prompt-poll` carries cut to 120 characters per field: `W2 choice · <do> · from <raiser> · parked`, five lines and `3 more: /wait`, or a note that none is open; there is no bell. Card text is cleaned again before it is written, since the prompt writes raw to a terminal.

  On a terminal that reports keys the prompt draws the cards themselves, one after another, with no command typed (the **card view**, [spec](specs/2026-11-16-wait-cards-flow.md)): the first card is drawn as soon as one of this pane's tower is open, with its acts as rows; ↑↓ or a digit marks a row (none is marked at first), Enter presses the marked row and the next card is drawn, ←→ go to another card without pressing, and Esc gives the keys back to the message line (`/wait` brings the cards back). Skip and reply open a field on the line (a reason and a confirm, or the reply's text, sent to the card's tower with `answers`). A printable key that is no digit goes to the message line, and an empty Enter with no row marked still wakes the tower. Only a single typed key on an empty message line is a card key: a paste is text inside a field, and anywhere else it ends the view with nothing pressed. The pane's here mark opens at the first card key, not when a card is drawn, so a paired phone's key pad writes to the tower until the boss touches the cards; a mark that cannot be opened refuses the view. A press the server refuses (answered elsewhere first) is shown and the next card drawn, and a card that leaves the list while shown is replaced at the next poll. On an unattended device no card is drawn on its own: `/wait` opens the view.

  While the boss answers, the tower's wake is held (`src/server/runs.ts`, `answering`): from the first card key until the last card, Esc, a message, or 60 s without a card key, the prompt's polls say `answering`, and the server starts no run for any event of that tower until 10 s after the last such poll, and never later than 5 minutes after the first of the stretch. The state line says how many events wait. A raiser is still told at each press (the `wait_card` message is the press's own), and when the hold ends one run takes every event that waited. A run that starts anyway drops the view as it drops the numbered picker.

  Where keys are not reported (a pipe, `TERM=dumb`, Windows), `/wait` or `/boss wait` takes the keyboard (the prompt becomes `wait> `): it marks the pane as this computer's keyboard first (a pane that cannot be marked refuses the mode and nothing is read), lists every tower's cards with this tower's first, and a number picks a card, then an act; the press, a skip's reason and `y/N`, and a reply are as in pi, and a refusal is shown with the list read again.

  Only typed keys press: a paste (bracketed, or lines that arrive together) ends the mode with nothing pressed or posted, a run that starts drops it (what is on the line is never posted as the boss's words, the prompt says the cards are now in the run's pane with `/boss wait`, and a press already sent is answered first), and digits typed in the mode are never an event. The prompt takes `/wait` among its commands, and an empty line at the list leaves the mode.
- **Enter** posts the line as a `boss` event (`present`) through the endpoint of the GUI's composer and `/boss tower`, prints `waking the tower…`, and the prompt stays, asking every quarter second (instead of every 2) for as long as the server shows a wake pending, however long the start takes (a Windows claim took 10 to 46 s), until the server starts the run's pi in the pane and tells it to leave (a tower that stands by with nothing queued 3 seconds after the post has no wake pending, and the asking is slow again): the [boss conversation](#the-boss-conversation).

  What the boss types in that second is held on the prompt's line and posted as a second event at the leave; a prompt that exited at once let those keys land in the shell's line, where the run's start typed over them and timed out. `/new` alone makes the next one a new session and the prompt stays; `/quit` alone leaves the pane to the shell, as Ctrl+D does (no conversation is live at the prompt, so Leave would have nothing to end).

  Any other first line that starts with `/` (a `/reload` typed from habit) is not posted: the prompt answers with one line that lists what it takes, and a message that begins with `/` is written with a space before it (a line that begins with `//` is posted as typed). Inside a paste the lines are one message, whatever they begin with. Lines that arrive within 40 ms are one paste, one message; a paste between the terminal's bracketed-paste markers stays open until they end, however far apart its pieces arrive, and a paste whose last line has no line end yet (Windows PowerShell sends the text, then the Enter a moment later) waits for that Enter and is posted whole with it, never as two messages.

  The last line is held as part of a paste only when it arrived in the same group of input reads as the paste's lines. A group is the reads of a bracketed paste, from its start marker to its end marker, plus any read that follows the one before within 40 ms and carries more than one key, and a single key that follows a read that left a line unfinished (a pty may split a big paste into reads, and may leave only its last character for one).

  A key is one character (one code point, `é` or `中` as well as `x`; the bytes of a split character are put together first, so a half character is never a key) or one complete escape sequence (an arrow, Alt+b). A typed `/quit` and a key typed a moment after it, even a few ms later, are two groups, and `/quit` is obeyed; one read that holds both `/quit⏎` and more than one further key cannot be told from a paste and is held. A paste whose last line is a single character in a read of its own, after a line end, is two messages.

  A bracketed paste whose end marker never comes is closed 2 seconds after its last data. The prompt does not turn bracketed paste on itself (the shell sets that mode at each of its prompts, a prompt killed before it could turn it off would leave the boss's shell in a mode it did not ask for, and a Windows console may not know it): the markers are honoured when the terminal sends them. An empty Enter wakes the tower with a line that says the boss is at the keyboard and wrote nothing: it is how the boss talks to the tower now (see [The boss in a run](#local-runs)). A line the server refuses is shown (`the tower did not take it: …`) and the prompt stays.
- **Ctrl+D or Ctrl+C** leaves the pane to the boss's shell, whatever the prompt holds (a paste not yet posted or a post on its way; what was held is dropped, never posted later), and a closed input ends the prompt the same way, so the prompt is never left running with dead input: the server is told, the stand-in goes, and nothing is typed there again, however long the boss stays, until a tower run takes the pane and ends or Herdr restarts (no clock gives the pane back: a prompt typed into a shell the boss is using would join their half-written line or take their next command for a message). The prompt's last poll, on its way as it left, may reach the server after the leave; a poll from that prompt ends no park, and only another prompt there, one the boss started by hand, does.

  The boss gets the prompt back by waking the tower (`/boss tower <message>` from any pi session, or any event); when that run ends the prompt returns. The boss may start `pi` there by hand: it stays a normal session. A tower prompt the boss starts by hand there ends the park as soon as it polls; Retry does not end it.
- A run that is starting makes the prompt's next poll say so; it prints `waking the tower…` (once: not again when the boss wrote a moment ago), posts what the boss had typed on the line (and the lines in the 40 ms paste window) as their `boss` event first, so nothing they were writing is lost (if the server does not take it, the words are printed under the refusal), and exits 0. Keys the boss types after the prompt has exited, before the run's pi has started, still land in the shell (the prompt cannot hold a terminal it has given to pi); the window is the start of pi, not the second between Enter and the run.
- When the server has no tower for the workspace (the tower closed), the prompt says so and exits.

</details>

#### What the server does

A look at every standing pane each 3 seconds. It types the command only into a pane whose foreground is its shell at an idle prompt (Herdr's `pane process-info`), that has no agent, was not parked by Ctrl+D, and did not get the command in the last 15 seconds (and not for 15 seconds after the prompt posted the boss's words and exited: a run starts in a second), and no run is about to take the pane (an event waits and its wake is due within 5 seconds: a prompt typed then would have to start, poll, and leave before the run's pi can, 29 s in a PowerShell pane on the VM): a build or an editor the boss left there is theirs.

<details>
<summary>Details</summary>

"Idle prompt" is proven by the shell's pid and the foreground process group Herdr gives on macOS and Linux (the group is the shell's own). Windows lists the shell alone whether a build runs under it or not (and its `foreground_process_group_id` is always the shell's pid, so the server does not believe it there: a `ping -t` in the pane still looked idle), so a pane without a believed group is typed into only when the server knows it is fresh: the tab it made, a pane a run freed, the pane a resident tower handed over (the hand-over carries the pi's PID: the pane counts as a bare shell once that process is gone, within a minute of the hand-over and for a minute after, so the prompt is typed after a `/reload` too and never while the pi still runs behind a `cmd.exe /c` wrapper that Herdr lists as a shell), or any pane after a Herdr restart, and then only if every foreground process is a shell; an empty list is unknown, never idle.

A prompt that dies on Windows is therefore not typed again until the next run or Herdr restart; the server logs `prompt-lost` once (a prompt typed there that never started is logged `prompt-not-starting` once instead, and not typed again). A prompt that never starts (no `node` on the shell's `PATH`, a shell that cannot take the quoting) is typed again after 15 seconds, then 30, 60, and so on up to every 10 minutes, and the server logs `prompt-not-starting` once, after the third try; a poll ends the backoff.

A typing that Herdr refuses (`pane run` fails) is no try: the server logs `error code=prompt-typed` with Herdr's exit code and whole stderr, tries again 15 seconds later while the pane is still believed fresh, and after three refusals in a row logs `prompt-not-typed` once and types nothing more, on any platform, until the next run, a resident tower's hand-over, or a Herdr restart. Only an exit code Herdr itself gave is a refusal: a `pane run` that the 5-second timeout cut off may have typed the command already, so it counts as typed (one `error code=prompt-typed` line with the signal) and is not typed again.

A service held because the pane runs a program of the boss's is started again by itself once that program is gone: where Herdr gives the foreground group, when the group is the shell's; on Windows, when the program's PID is gone and the list shows the shell alone at two looks in a row (the program is found in the process table below the pane's shell, since the foreground list shows the shell alone there). A hold with any other cause waits for the boss's Retry or a word to the tower.

**Retry** with no event waiting and no run gives the pane back as a run's end would, so the prompt is typed again; it changes nothing while the prompt polls (a prompt that runs is never typed into, whether or not Herdr kept its label), and it never ends the boss's Ctrl+D park (the pane stays theirs).

On Windows, where the foreground list cannot tell an idle shell from a running program, Retry reads the process table first and types only when that read succeeds and finds no program of the boss's below the pane's shell (the tower prompt aside): a read that fails says so and types nothing, a program found holds the service on it again and names it, and Retry asks again. The give-back marks the pane fresh for a minute at most, and not at all while the pane is parked. A notice of a start that failed goes when Retry is pressed, when the boss writes to a held tower, and when a later run claims.

It reports the stand-in while the prompt has polled in the last 6 seconds, at every look, a run's included (with headless runs the prompt stays in the pane while the run works), again when its message or state changes and every 4 minutes. The state follows one order, decided in `src/server/standin.ts` (the boss's order of 2026-11-26): `blocked` while wait cards wait for the boss (open and not pressed; a secret's first step still waits), whatever the run does: a tower's own, and at the head only its own (a tower's card is no wait of the head's: the boss's decision of 2026-11-21); else `working` while a run of the workspace handles something (it is waking, or its last poll was not idle: an event run at work, a turn of the boss conversation, an ally run on a teammate's message; a worker main has a Herdr row of its own and does not count); else `idle`. An unattended device never shows `blocked`, since nobody answers there. Auto mode leaves it blocked: the cards still wait, parked, and the page shows them. The server never reports `done`: Herdr shows it by itself once `working` or `blocked` turns `idle` on a pane the boss is not looking at, and `idle` once he focuses it, so a tower that finished reads done until he has seen it. While a run's pi holds the pane, Herdr's pi integration reports that pi (working, idle, or blocked on a dialog) and the server reports nothing, so the two never take turns: Herdr keeps no report of another label over a pane's agent. The message names the cards first, then `working` (or `standing by` with no card of its own, no run at work, and neither `held` nor a queue), then at the head the other towers' cards as a note that never blocks (`3 cards wait at other towers`), then `held` or the queue (`2 cards wait · working · 1 queued`, `standing by · 3 cards wait at other towers`), in [sb's language](#language). Before a run starts pi in the pane it releases the stand-in (Herdr refuses `agent start` in a pane with an agent: `agent_pane_busy`), tells the prompt to leave, waits up to 3 seconds for it to be gone, and sends Ctrl+C only when the pane's foreground is that very prompt (by PID).

Then, on macOS and Linux, it waits up to 2 seconds for the prompt's process itself to be gone (the prompt saying it leaves is not its exit: Herdr admits `agent start` a few ms after the exit while zsh does not read yet, and the command's Enter is lost) and 300 ms more to settle; a prompt typed in the last 15 seconds that has not polled yet is waited for the same way, and one that does not exit in time is named in the log (`run-yield`) and the run goes on.

A start that Herdr fails is noted as `herdr <code>: <stderr> | <message>`; a run ends, and the next look types the prompt again, as it does after a Herdr restart (every pane is a fresh shell) or a crashed prompt.

</details>

#### When the pane closes

The standing pane stays only while it is needed (the boss's order of 2026-11-28: it stays while a card waits for him). A look every 3 seconds (`src/server/towerstow.ts`, `idleGate` and `paneGate`, pinned by `tests/towerstow.test.ts`) closes it once, for 30 seconds in a row, no run or ally run of the tower is live, no event waits to wake one (a quiet event does not count) and no wake is due, no wait card of the tower waits for the boss, and the service is not held. It closes the pane only, never the tab: Herdr drops the emptied tab itself. The service goes on with no pane: its identity stays registered (with no `herdrPaneId`), its `tower` token stays written, its queue, memory, and ledgers stay, and mains reach it as before.

Whatever the clock says, the pane stays while it shares its tab with another pane (a split of the boss's, an ally run's pane), while it is the last pane of its workspace (Herdr would close the workspace, and the tower's queue, memory, and ledgers are kept under the workspace's id, which a workspace made again does not get), while the boss took it with Ctrl+D or a pi other than a run's holds it, while the tower prompt does not poll there (only its polls prove what the pane holds, on Windows as well), while the prompt's last poll said the boss has words on its line, in a card's field, or at the picker, and while its foreground holds anything but its shell and that prompt. The head tower's pane never closes: it is the head workspace's only pane. The log says `tower-stowed` when a pane closes, and `tower-stow-kept` with the reason (`last`, `tab`, `draft`, `parked`, `agent`, `prompt`, `program`) when the pane itself keeps it.

The pane comes back as the first open made it (a tab with the radio tower glyph, moved first, its pane marked `sb_role=tower`, the identity registered again with it): before a run or an ally run starts, when a card of the tower opens (so its `N cards wait` row shows), and at an `ensure-tower` (a bare `/boss tower`, a promotion, `up`); the log says `tower-unstowed` with `why=run`, `ally`, `cards`, or `ensure`. The boss reaches a tower with no pane with `/boss tower <message>` and the page's composer, which wake a run in the new pane. After a Herdr restart a tower with no pane is its workspace's again only while the workspace under its id still carries the label it had: its token is written again then; once the minute after the restart is over, a workspace with another label is a stranger's, and the service ends as a quit tower's does, with nothing made or marked there. Under headless runs the same rules close a tower's viewer ([The service and its viewer](#headless-runs)), and `towerRuns.enabled: false` changes nothing.

#### One gate

Whether the server may type the command into a standing pane is decided in one place, `src/server/typegate.ts`: the look (`standing.ts`), a run's end (`runend.ts`), Retry (`runs.ts`), and the process-table proof (`runstart.ts`) only gather facts about the pane and act on the gate's answer, a type or a no with the rule that said no. A change to when the server types is a change there, and its table test (`tests/typegate.test.ts`) pins every rule.

<details>
<summary>Details</summary>

The facts are asked in the gate's order, and the prompt's poll is asked again after each await (the stand-in's release, Herdr's process info), so a poll that lands while Herdr answers is never typed over; with a run due within 5 seconds the look answers `run-soon` without re-reading the poll after the release (it logs no `prompt-lost` for a poll that lands then). The process-table proof asks Retry's rule again after its read: an event that came meanwhile leaves the pane to the run.

A pane that is not seated (`seatGate`, [A Herdr restart](#the-tower-service)) gets the answer `unseated` before any other rule, and the seat is asked again after each await like the poll; before the typing the pane is listed again together with its process info, and the seat is judged on that listing (`proofGate`). The look also keeps when the command was last typed into each pane and in which terminal: a service that replaces a lost one for the same pane waits as the first would, the desk's claim asks it (`claimGate`), and a service that is lost types nothing from a look it had in flight.

Two marks are facts and are set where they happen, not by the gate: `fresh` at the pane Herdr just made and after a Herdr restart.

</details>

#### Why a process, and why the label is `tower`

Herdr (0.9.5) drops a reported agent whose label it does not know within a second of finding the pane's foreground at an idle shell; while a process other than a shell holds the foreground, the label stays (52 minutes with no refresh were watched), and it goes 0.3 seconds after that process ends. A known agent kind would stay on a bare shell, but it would put another agent's name on the row. So the prompt is a process that holds the foreground, and the label is the tower's own.

<details>
<summary>Details</summary>

If Herdr does not keep the stand-in (three reports in a row that the next look does not find), the server logs `standin-unsupported` once and stops reporting for that prompt: the tower has no row between runs, as before, and nothing else changes. The report has no resume command and no session, so a Herdr restore never relaunches it, and a report after pi's exit works at once (Herdr does not bring it back by itself).

</details>

### When a main calls the tower

The boss decided (D18, D19) that coordination goes through the tower, and that a main calls it at three points only. The main's prompt (`prompts/main.md`) names them; since 0.92.0 what each covers is `call_tower`'s description, and the rule of the moment after a call its result ([spec](specs/2026-11-26-just-in-time-prompts.md)). `call_tower` takes the reason as `why`:

| `why` | When | Reply |
|---|---|---|
| `milestone` | A task landed, a deliverable is ready, or what a tower asked is done. sb records it in the tower's logbook; it wakes a run only when it answers the tower's request ([The logbook](#the-logbook)). | `reply: false` unless the main needs an answer (then sb answers that none comes). |
| `shared` | Before the main touches anything outside its tab: a port, a database, a shared branch, a deploy target, another app's checkout, a running service. It says what and for how long, by name, as a heads-up, and goes ahead without waiting. sb records it and wakes the tower only when it overlaps another open heads-up or a main's board; else sb answers "recorded, no clash seen". | No (a car slip waits for sb's car notice: the result says so). |
| `blocked` | The main waits on someone outside its tab, or on a decision its authorizations do not cover. A decision only the boss can make goes in `call_tower`'s `boss` field: sb asks him in the main's own pane and his answer is the result, with nothing sent to the tower; under auto mode, and wherever nothing can be drawn, it goes to the tower as before, which parks it until auto mode ends and then shows it to the boss with the other parked cards ([spec](specs/2026-11-25-idle-wrap-up.md) part 2). A chatter reports coordination friction the same way. | Expected. |
| `route` | Work outside the main's topic ([A main's topic](#a-mains-topic), 0.124.0): `route` names its repository or app path. sb offers it as a pool item to the one live main whose app-level topic covers it; otherwise a tower run wakes with the covering mains and their scopes, offers it to the one that fits, or opens a main for it. The main that takes it gets a todo. The main goes on with its own topic. | Not expected (sb or the tower says where it went). |

<details>
<summary>Details</summary>

Routine progress is on the work board and wakes nothing. The code writes the reason into the header (`why=<kind>` after `reply=`). In pi's tool `why` is required for a main and may be left out by a tower, and without it the header says `why=unspecified` and the event wakes as `blocked` does. A word outside the set is refused before anything is sent.  A tower's `call_tower` takes `why` as optional (it is a `blocked` call); the resident tower prompt (`prompts/tower.md`, `towerRuns` off) is left without `why=` guidance on purpose, to stay in its word budget. Non-blocking incidents go on the work board and wake nothing.

`boss` (0.91.0, `src/bossask.ts`; boss 2026-11-25: the boss question is drawn by code, not asked by the prompt) goes with `why: blocked` only, not with `waitsOn`, `linkWait`, or `standing`: a `question` of 1 to 500 characters and up to 8 `options` of at most 120. For a tab's main in its own turn, with auto mode off, on an attended device, with a terminal, sb draws it in the main's pane: a `select` of the options with a last row to type another answer, or an `input` when there are no options. Herdr shows the pane waiting. The same question goes to the GUI and paired devices as sb's own questionnaire (contract owner `sb-boss`, prefix `straw-boss:boss`, `src/owners.ts`), answered as `ask_user_question`'s is: an option, his own words, or a cancel; the first answer, there or in the terminal, wins and closes the other. The boss's answer is the result, quoted as his; Esc or a stopped turn sends nothing and says so. Under auto mode, and when auto mode starts while the dialog is open (sb looks at `auto.json` every half second and closes the dialog, and opens no typed-answer input once auto mode is on; auto mode's own transition cancels the questionnaire without its cancel text, and leaves the call its own result), the question goes to the tower as `blocked`, after the message (`For the boss: …`, `Options: …`), and the result says the boss is shown it when he is back and his answer comes as a `wait_card` message; it, like auto mode's end notice, says not to ask it again. In a teammate's turn, on an unattended device, without a terminal, and for a chatter, a train, or a tower (a tower run included), nothing is drawn and the question goes to the tower the same way.

</details>

#### The logbook

Since 0.113.0 (boss 2026-11-28: 「塔台只要有辦法查帳就好」, [spec](specs/2026-11-28-tower-quiet.md)) the sb server's intake records every `milestone` and `shared` call in the logbook, `logbook.json` in the folder of its Herdr slot (the state folder for the default Herdr, `servers/<hash>` for another), and wakes a run only where a run has something to do; since 0.135.0 it also records each route call it hands to a main by code (`route`). A woken run's brief lists the entries no run has read, before the rest (`Logbook since your last run:`); `board_read` section `logbook` and `/boss board log` list them for a tower, a main, and the boss.

| What reaches the tower identity | Before 0.113.0 | Now |
|---|---|---|
| `call_tower` `blocked`, or no `why` (`unspecified`) | wakes at 1 s | the same; since 0.135.0 an integrator's car notice sb cannot confirm goes to its coordinator by code ([Car notices](#car-notices)) |
| `call_tower` `milestone` from a main a tower opened (its pane's `sb_opened_by`, or the opener's ledger), or a `milestone` or `shared` from a session this tower asked (`expects.json`) | a `milestone` waits up to 30 s (the hold), then wakes | the same, and recorded as having woken it; since 0.135.0 a train's done `milestone` whose board ended is recorded quiet, and sb closes the train ([Trains as their own workers](#trains-as-their-own-workers)) |
| any other `call_tower` `milestone` | waits up to 30 s, then wakes | recorded only; a sender that expects a reply is told none comes |
| `call_tower` `shared` or `milestone` carrying a car slip (a `car:` line, or `car: <app> \| tickets:` inside a line) or a `train:` manifest | wakes (a `milestone` after the hold); a car slip that reads goes to the integrator by code ([Merge train](#merge-train)) | the same; a `train:` manifest (a `train:` block, or a `train:` line beside a `project:` or `code:`) is read before any slip in it, and one that does not read (no `project:` or `code:`, or a `code:` that is no train code) is refused with a resend, its slips with it, and nothing is recorded; since 0.135.0 a manifest from the project's integrator opens its train by code |
| any other `call_tower` `shared` (a heads-up) | wakes at 1 s | recorded; wakes at 1 s with the clash and the call in one event, only when it overlaps an open heads-up of another session (any workspace) or the board line or open items of another main or train of the sender's workspace; else the sender is told "recorded, no clash seen" |
| a `call_tower` with `waits-on=`, `ask=`, `relay=`, `in-reply-to=`, `fwd=`, `origin=`, `remote=`, or `handed-to=` (the notice sb writes for a main that handed over; an older Straw Boss's notice, which has no `handed-to=`, by its words and its sender's own session in them) | wakes as its `why` said; a `waits-on=` call goes to its device by code, and a `waits-cancel=yes` is recorded as a milestone that wakes nothing ([Waits between devices](#waits-between-devices)) | the same, never recorded |
| any other intercom message (`tower_send`, a broadcast, a handoff, a header-less message), the boss's words, a server notice (capacity, `main_died`, a stall, a late tool failure, a returned wait, a link wait's router, the ledger sweep, a kept worker), a `wakeAfter` timer | wakes at 1 s | the same |
| the head's parked notice | queued quiet: the next run takes it | the same |

<details>
<summary>Details</summary>

The gate (`src/server/towergate.ts`) reads the header the sender's code wrote, at the very start of the text, as the hold does: a main of an older Straw Boss (0.99.0 on a box) sends the same header and goes through the same gate, so nothing in the protocol changes. An entry holds its kind, workspace, time, sender, the message under its header (folded, 300 characters at most: the sender's own words; a row cuts them and the sender's name first and then fences each in `«»`, so no cut drops a fence's end), its message's base id (`msg`, a retry's `~r<n>` removed) and the SHA-256 of its whole text (`hash`), whether a reply was expected, for a heads-up the names it gives (`resources`) and its end (`until`), and for a `route` the main it went to (`to`) and its path (`route`); `woke` and `clash` say when its call woke a run. A name counts when it has a letter and a digit (`box-01`, `v3`, `PROJ-123`), is a number of three digits or more (a port, a migration), or has a separator inside it (`acme-app`, `api.example.test`, `feat/x`); an endpoint names its host too (`sandbox:5432` and `postgres://app@sandbox:5432/app` name `sandbox`), and one of this computer (`localhost:3000`) its port; times, durations, two-digit numbers, a command's flags (`--include-all`), and a bare `main` or `staging` (every repository has one: on the heads-ups of 2026-11-26 and 27 it matched pushes to different repositories) do not. A heads-up ends at the time its text names (`until 14:30`, `for 2h`, `~10 min`) and never later than 24 hours after it came; one whose text names no end stays open the 24 hours, and a later `milestone` from its sender does not close it (sb guesses no end from free text); an entry is kept 24 hours. A match on a shared name alone wakes the tower, which then judges it: that is the safe way to be wrong.

Each sb server writes only its own slot's file, so two Herdr servers on one computer never overwrite each other's entries and keep their workspaces (two `w1`) apart; a heads-up is compared with the open heads-ups of every slot's file, and `/boss board log` reads them all. The gate classifies a call before anything else: the check against the boards and a milestone's `sb_opened_by` check read the net (a read that fails wakes the run, naming why in the server log, `tower-gate-wake`). Then, in one step that awaits nothing, under the logbook lock (`logbook-lock/logbook.lock` in the state folder, apart from the trains' `locks/`, one for every slot, since each slot's server is its own process), it compares a heads-up with the open heads-ups of every slot and writes and flushes the entry, so two heads-ups whose reads overlapped still see each other; a lock that stays busy 3 s records the heads-up and wakes the run. Then it queues the event or remembers the message as seen, and only then does the message's `queued` receipt go: a server that stops before then leaves the message unreceipted, the sender retries it (under `~r<n>`), and the gate finds its entry by `msg` (this tower, its sender, the base id) and adds none. A retry that comes while its first try is still being classified shares that try's end and receipt; the same base id with other words, under any `why`, is dropped, with no receipt, as the intake's dedupe drops one. The code's answer goes last, under the tower identity's header (`kind=tower_reply`), with pi-intercom's `noWake` unless the sender expected a reply; a refused manifest's answer always wakes its sender. The brief's logbook rows (at most 14) ride on the digest's keys: a run that ends with `tower_done`, or a boss conversation that closes, moves the workspace's read mark to the last row its first brief carried whole, never past a row the brief left out or one only a refreshed brief showed, and a run that crashed leaves them for the next one.

</details>

#### The hold

An intercom event whose header says `why=milestone` and `reply=none` (since 0.113.0 only a milestone that answers the tower's request is queued at all), with no local run live, waits up to 30 seconds (`hold`) for others, counted from the first such event, so mains that finish together land in one run. Every other event (`shared`, `blocked`, unspecified, a reply expected, the boss, a notice, a timer) wakes at 1 second as before and takes any held milestones with it. A live run gets each event at its next idle moment, with no hold. The server reads the header at the very start of the event text only, so a message that spells out `why=milestone` further in, or in a quoted name, is not held.

<details>
<summary>Details</summary>

The tower's run prompt (`prompts/tower-run.md`) says what to do with each reason: the logbook rows of its brief come first and update its obligations; a `milestone` that reaches it tells whoever waits on it and closes a main it opened; a `shared` call (a main writing to or changing something outside its tab, not reading) is a heads-up, not a request for go: the main goes ahead, and a run that sb woke with a clash notice checks it against the board and its obligations and tells the main and the owner only on a real clash; a `blocked` call is routed to its owner, except a decision only the boss can make, which the tower names in its handoff note as waiting on the boss and tells the main so, not sending it back. A local main's own question for the boss never reaches it while auto mode is off: `call_tower`'s `boss` asks him in the main's pane.

A main opened by a tower reports its done report with `call_tower` (`why: milestone`, no reply). It never asks a main for progress, since `board_read` has it.

</details>

### Local runs

Three kinds of run share the machinery below:

```mermaid
flowchart TD
    ev["Event<br/>a main's call_tower,<br/>the boss's words,<br/>a teammate's message"] --> q["Queue<br/>per workspace"]
    q --> who{"Who sent it?"}
    who -->|"a local session"| er["Event run<br/>fresh pi, ends with tower_done"]
    who -->|"the boss"| bc["Boss conversation<br/>resumes the last session"]
    who -->|"a teammate's device"| ar["Ally run<br/>beside the standing pane"]
    er --> sp["Standing pane<br/>standing by"]
    bc --> sp
    ar --> sp
```

<details>
<summary>Details</summary>

With the tower service on (the default), an event for a tower identity wakes a pi in the tower's standing pane ([spec](specs/2026-10-26-sb-backend.md), **The wake protocol**, **Tower tools in a run**). One local run per workspace at a time and at most `towerRuns.max` (default 4) across the machine; a burst of events starts one run (the wake waits 1 second; the done report of a main the tower opened waits up to 30 seconds, see [When a main calls the tower](#when-a-main-calls-the-tower)). `boss` events (the GUI's composer, `/boss tower <prompt>`) go first.

**Start.** The server runs the settings check (`assertSettingsSafe`) on the pane's folder before every run and starts nothing when it refuses: the events stay queued, the tower card shows an error notice, and the next try comes with the next event, at most once a minute. It starts `pi --name "tower run · <label> · <run8>" --sb-run <run id> --tools <the run's tools>` in the pane with no Straw Boss environment, and records the run's PID and start time. For a new automatic workspace tower run, the server adds `--session-dir` pointing to `tower-sessions/<workspace>/<run>` in its slot and `--session-id` with a fresh ID. A resumed boss conversation adds `--session <file>` before `--tools`; an ally run starts without `--tools` (see **No shell in a local run** below). Boss conversations, head tower runs and ally runs keep their usual locations. When a record ages out of the last 50, the server deletes the private transcript only if the run finished successfully, nobody joined it, and it can verify that the file is unchanged, unused and unshared across all slots. It leaves older files in pi's folder alone. Every run, the head tower's included, is also started with `--no-skills --no-context-files -e <Maestro's isolated-context.js>`, the launch of the `isolated` role (`src/server/runcontext.ts`): no skill and no `AGENTS.md` of the boss's agent folder reaches a tower, and the `AGENTS.md` of the run's folder and its ancestors is put back.

</details>

#### Claim

A run's pi proves it is the run the server started by **claiming** before it joins anything: it sends its run id, pane, PID, and start time over the control socket. The server answers a run token, the run's kind, and the brief only when all of these are the recorded ones and the run was not claimed already; a refused pi quits with the reason.

<details>
<summary>Details</summary>

A pi with `--sb-run` asks the server `claim {run id, pane, pid, start time}` over the control socket before it joins anything. The server answers a run token (kept in memory), the run's kind, and the brief, only when the run id is one it started and has not ended, the pane, PID, and start time are the recorded ones (the server finds pi's own process itself, in its process table: when Herdr lists only the wrapper pi was started through, such as `cmd.exe /c pi.cmd` on Windows, the recorded PID is the first process below the wrapper that carries the run id and is not itself a wrapper, and a stop or a timeout ends pi and then the wrapper, each checked in the process table at that moment; a run whose start failed ends only a process in its pane whose command line carries the run id), every Herdr takeover it saw is processed, and the run was not claimed already; a refused pi quits with the reason.

Only a pi started by the sb server with `--sb-run` can claim a tower or head run. A pi opened in the standing pane, or a web chat that inherits the pane, keeps its usual tools and gets no tower brief or idle reminders. Use the GUI composer, `/boss tower`, or `/boss head` to contact a tower.

`pane-role` never creates a run. It can still tell pi to quit to protect a live run, a pane being replaced or just restored, or a resumed ally session.

A `quit` the server orders while the run's turn is busy is held by the run until the turn ends: pi keeps a deferred quit with no way to take it back, so a server that restarted meanwhile (the run then claims again with its run id) would otherwise end a run it never stopped, as crashed. A claim again drops the held quit.

</details>

#### The run

It joins no net, publishes no tokens, runs no guard. Its role section comes from `prompts/tower-run.md`. The server's brief (who and why, the logbook entries no run read, mains it supervises, open obligations, the memory, the digest, the last handoff note, the tools, flags; 8,000 characters at most) arrives as a separate message, as do later versions of the brief. It polls the server once a second, and at each idle moment takes one waiting event as a `straw-tower` message with `triggerTurn`, then confirms it `taken`.

<details>
<summary>Details</summary>

Its tools are the tower's own (`call_tower`, `tower_list`, `board_read`, `tower_send`, `boss_open_main`, `boss_close_main`, `boss_server`) plus `tower_reply`, `tower_memory` ([Tower memory](#tower-memory)), and `tower_done`, each a request to the server over the socket under the run token: the server does the work as the tower identity, so everything leaves under `id=sb-tower-<ws>` and replies come back to the server. pi-intercom's `intercom` tool is blocked with a pointer to `tower_reply`. A run ends with `tower_done {note, wakeAfter?}` (the note, 1 to 1,200 characters, goes to the next local run; `wakeAfter`, 5 to 240 minutes, asks for a follow-up run, one pending per workspace); it is refused while events are still for the run, and while a car slip the run took (a `call_tower` why=shared that carries one) has neither been delivered by the code (a forward its target confirmed; one that reached nobody counts for nothing) nor answered with a `tower_reply` to its sender that names it (`slip`: a reply settles that one slip alone), unless its sender is gone, a newer copy with the same text was delivered (a corrected slip is no copy), or the run's record is of a build before the acks (no `acted`, see Limits) and it took the slip before this server started (`slip-guard-held` and `slip-guard-released` in the server log). What a run's calls settled is on its record, so a restart forgets no forward of a run of this build. The sb server's outbox sends a run's message to the session id the tool picked, in the reading it checked, and lets no name or id prefix stand in; that guarantee is the outbox's own, and pi-intercom's client and broker can still hand the message to another session. A forward of a slip and a reply that settles one count only when that session took it: one the broker only queued fails, and the server tries to withdraw the queued copy (one it cannot withdraw may still reach the session when it reconnects); one whose receipt came from another session fails as redirected (pi-intercom's broker hands mail for a session that just left to the one live session of its name and folder). Other messages, a plain `tower_reply` among them, are not checked for such a redirect: they report sent once the broker took them, and keep the broker's mailbox. Known limits: a redirected message has reached that other session, and a receiver that sends no receipts counts as reached when the broker's list shows it after the send with the endpoint epoch it had before (with no epoch it is unconfirmed). The run's extension refuses a `tower_done` made in the same turn as another tool call: its note was written before those results came back. A local run's `tower_reply` takes the 8-character id prefix its brief shows for a session when one live session's id starts with it; an ally run's names its target exactly, and the target it sends to is checked again in the reading it was picked from (no tower identity, no main held for another device).

An intercom event reaches the model under a sender line the code writes (`[intercom from <name> (<id>)]`), so text that claims to be the boss's instruction is told apart from a real boss event. The name and id keep only letters, digits, spaces and `._@-` (80 characters each), so the line stays one line and the real id is always the last group in ASCII parentheses; known limits: a name may hold letters that look like brackets (e.g. `ᐸ…ᐳ`), and scripts written with combining marks (e.g. Devanagari) lose their marks.

A run dispatches no subagents (`subagent` and `subagent_resume` are blocked), takes no `/boss` command except `/boss wait` typed by the boss in its own pane ([Waits](#tower-memory)), may have sb show the boss a wait card with `boss_wait_ask` only while his last words in the run came from that pane, and looks at nothing of the server (it starts or upgrades none). A server restart does not end a run: its next poll finds the token unknown and claims again with its run id; while the new server has not loaded the runs or registered the identity it answers the claim `wait`, and a run that gets no answer or only refusals waits up to 30 seconds before it ends. `/boss server stop` (not a restart) tells every live run to quit, ends the PID that stays, and records the run `quit`.

A pi in a standing pane that Herdr resumed without the flag (even when its pane lost its tokens, if its tab has the tower label) asks the server for its role and waits up to 30 seconds for a live server, so the server's two-minute quit rule reaches it.

</details>

#### No shell in a local run

A run can be handed text that is not the boss's (a main's or a peer's message, a remote board entry, an old conversation), so the sb server starts its pi with `--tools` naming only what a tower needs: the tower tools (`call_tower`, `boss_server`, `tower_list`, `board_read`, `tower_send`, `boss_open_main`, `boss_close_main`, `tower_memory`, `tower_reply`, `tower_done`, `link_request`) and read-only file access (`read`, `grep`, `find`, `ls`: the merge-train routing reads a project's `.straw-boss/apps.json`, and an answer about where work stands may need a file). pi registers no other tool, so `bash`, `write`, `edit`, `subagent`, and every tool of the boss's other extensions (web search, Linear) are not there, and an extension that calls `setActiveTools` cannot bring one back.

<details>
<summary>Details</summary>

MCP tools (`mcp__*`) are the exception to "not registered": pi keeps them registered under `--tools`, but they stay inactive (the list has no `tool_search`), and the `tool_call` backstop below refuses them. An extension that registers a tool *named* `read`, `grep`, `find`, or `ls` would replace the built-in and be allowed; the path check sees only that tool's `path`, `pattern`, and `glob`.

The run mode refuses the same names again at `tool_call` as a backstop, and refuses `read`, `grep`, `find`, and `ls` a path of the sb server's state folder (`server.json`, `gui.json`, `gui-secrets.json`, `tower/<workspace>/memory.json`, the LAN, pairing, remote, and link files), of the agent folder, of the home folder's secret folders (`.pi`, `.ssh`, `.aws`, `.config`, `.gnupg`), and of key files (`.env*`, `*.pem`, `*.key`, `id_*`, `*.p12`), as written or through a symlink, and after resolving the path the way pi resolves it (a mirror of pi's `resolveToCwd` in `resolveArg`: `file://` URLs through `fileURLToPath` with percent escapes, a leading `@`, `~`, odd spaces, and on Windows `/c/...`, `/mnt/c/...`, `/cygdrive/c/...`, `~\`; a Windows network path (`\\host\share`) is refused outright); only the path arguments are read as places (`path` in all four tools, `pattern` in `find`, `glob` in `grep`), so a grep regex that starts with `/` is a regex; a search whose root holds one of those folders (`grep -r` from the home folder) is refused too, so a run searches below a project only.

That closes the run's own writing of `memory.json`, its reading of the hello secret (and so a forged `tower-event` or `tower-memory`), and its reading of GUI and link secrets. What stays: a run can still ask a main with a shell to act (`boss_open_main`, `tower_reply`), which is bounded by the mains' own prompts and hooks, and mains keep their shell. The boss's own `!cmd` typed in a run's pane is pi's shell for the user, not a tool call, and works as before.

An **ally run** is held to it at every trust level, `dispatch` included, so a peer's run cannot read the state folder, the link key, or `auth.json` with the file tools, in addition to the gate of its sender's level (`link/hooks.ts`).

Not covered: a resident tower (the legacy mode), and the shell of an ally run. `bash` can still name a guarded path in a command (`cat ~/.pi/agent/straw-boss/server.json`, a variable, a glob, a `cd`), and a command line cannot be checked reliably, so no filter on it is attempted: a `dispatch` peer on an attended computer has this computer's user authority, the sb server's boss credentials included.

That is the choice left to the boss: give the ally run the local run's tool list at `dispatch` (it then needs `open-main` to do real work), or keep the shell and trust the peer as the level says.

**Kinds of token.** The server holds every request that carries a run token to the run's kind. A local run may read `status`, use the link holder for `list`, `board-read`, `send`, `confirms`, and the approved-request ops (always as its own tower identity), and `open-main` and `close-main` for its own workspace (`open-main` without a `role`: a train, an integrator and a worker open only through `boss_open_main`, whose checks `open-main` does not make). An ally run's token gets none of them. `gui`, `gui-remote`, `gui-pair`, `close-tower`, `restart`, and the rest of the control socket are refused to any run token: the hello secret is the credential of a session or a shell, a run token only of a run.

</details>

#### The boss in a run

Once the boss speaks in a run, it stays open for their next turn. They speak by writing at the [tower prompt](#the-standing-pane) (the run it wakes is theirs from its claim), by typing in the run's pi (its extension tells the server at the first word and at most every 15 seconds after: input from the keyboard only, never an event or a steer of the server's). While the boss is in the run, `tower_done` answers that they are here, keeps no note, and the run goes on, so the model keeps answering them.
When the boss types in the run’s pi pane, its footer tells them how long the run waits in silence before closing on its own and how to end it now with `/quit`.

<details>
<summary>Details</summary>

The run ends when the boss quits it (`/quit` ends it as done with the note `(the boss left the run)`, `(boss quit)` in a [boss conversation](#the-boss-conversation); the events it had not taken wait for the next run, as does a car slip or a waits-on call it took and did not settle (see Limits below); a quit of a run the boss is not in is a crash as ever) or after 10 minutes of their silence (no input, no turn), when the run gets the wrap-up below.

**The bound:** the cap and the idle limits below do not apply while the boss is in the run, in the middle of a turn too, for 4 hours from their first word at the longest (counted from the first word of the run, not restarted by a return after their silence); after that the cap applies at once, and a later sign of the boss changes nothing. After the boss's silence the run has the idle wrap-up to itself (6 minutes), and the cap does not cut it short. A server restart forgets who was in a run until their next word.

</details>

#### Limits

A run that has not polled for 30 seconds is lost and ended as crashed (under load longer: times the 1-minute load per core, up to four times, `src/server/load.ts`), unless the computer slept: when the server's own watch finds a gap of more than that between the end of one of its ticks and the start of the next (a slow tick is no sleep), no run could poll in it, so every run's silence is counted from that tick. The gap is no part of any run's life either: its age (the cap), its idle and the boss's silence, its wrap-up grace, and the waits after a quit count awake time only, so a lid closed over a live run neither times it out nor charges its events a crash. A Node clock cannot say this: on macOS `process.hrtime` runs on through a sleep. The worker sweep does the same for a worker's 60 idle minutes (a sweep more than 5 minutes after the last).

<details>
<summary>Details</summary>

A run that settles idle without `tower_done` gets one steer after 60 seconds and `quit` 5 minutes later; at 18 minutes it is asked to wrap up, at 20 minutes it is quit (a pi that has not exited 10 seconds after `quit` gets Escape and `/quit` through Herdr, and 5 seconds later SIGTERM to the PID `herdr pane process-info` reports).

**On Windows** a pi ended with `TerminateProcess` leaves its pane's console in a mode where the next `herdr agent start` there types a mangled command and times out, so the waits are 30 seconds and 20 seconds, a stopping server waits 8 seconds for its runs to leave and never signals a pi that stays (the run is left without an outcome, as a restart leaves it: that pi reclaims it from the next server, or ends itself at its next idle moment once the server has been away for `lostMs`: a pi in the middle of a turn aborts the turn first, since pi keeps a shutdown until its next idle moment and a model call can last minutes, and the next server records the run `quit`, not `crashed`, when that pi is gone), a pane in which a pi was signalled is replaced by a fresh standing pane before the next run, and only the standing pane is closed, and only when it holds a shell or the run's own pi (a pane running the boss's program, and the other panes of its tab, stay; the tab then loses the tower label; the service keeps its queue and notices), and a start that Herdr reports with the error code `timeout` is tried once more in a fresh pane without counting toward the crash loop (any other failure ends the run).

A crash returns its events to the queue, flagged `possibly handled by a run that crashed: check before acting`; an event taken by two runs that both crashed or timed out is parked (the card shows **Deliver again** and **Drop**); three crashed or timed-out runs in 10 minutes hold the service (the card shows **Retry**). **A pi that dies with Herdr is no crash.** Herdr takes its panes' processes with it when it stops.

A headless run retries an unanswered hello or a held claim once a second for up to 35 seconds. The server allows 60 seconds from launch, including startup but excluding time spent in a trust dialog. Under load both waits are longer, times the 1-minute load per core, up to four times. If pi exits before claiming, its run record shows the reason and elapsed claim time when available; such an exit is a failure outside the run's work (below).

**A failure outside a run's work is no crash** (`src/server/runinfra.ts`). Three kinds count neither toward the hold nor toward an event's two crashes: a pi that exited or ran out of time before it claimed its run; a run the server's watcher found lost (no poll for its lost time) while the 1-minute load per core was above `towerRuns.retryLoadPerCore` (default `2`), so it could not reach a server that answered late (the load is read when the watcher finds it lost: a pi that exits on its own first counts, however long it was silent); and a run none of whose calls reached the server and whose last model call ended in an error, whether its pi then exited, ran to the cap, or idled until the server ended it (the poll of a run in a pane says so; a run that only ran long counts, and so does the idle end of a run the boss was in). Its events go back flagged as after a crash, but for those it settled, which never go back, whatever their kind. Then the tower waits before its next run: 30 seconds, then 1, 2, 4 and 8 minutes for each such failure in a row. The local tower and each teammate device have their own count and wait, and only a run of the same one moves it. A new message from the boss, or `/boss tower retry` (the control command `tower-retry`), starts the local tower's next run at once and takes down the notice of the wait; a boss message already queued does not, and the failures in a row still count. The notice says why, how many in a row, and when the next run starts; the server log has a `run-backoff` line, and a `run-lost` line with the load. A run that ends well clears the wait; the sixth such failure in a row counts as a crash, so a start that always fails still reaches the hold. This wait is no hold: the tower stays standing, its card shows no **Retry**, and the held tower's own retry (below, from 5 minutes and only under the load limit) is another notice. On 2026-11-30, at a load of 4 to 5.5 per core, 18 such runs counted as crashes and held three towers and the head within ten minutes.

**A slow sb server** (`src/server/hellopatience.ts`). Every request a session or a run sends checks the server with a hello first. While the server runs and its hello comes late, the request is asked again, after a gap that grows from 250 ms to 2 s. The check and the request's own handshake share one time before sending, 30 seconds or the request's own timeout or deadline if sooner: each try has what is left of it, and a request is not sent once it has passed; once sent, the command waits for its answer for its own time, and a request already written is never sent twice. The hello's windows (2 s for the check, 5 s on the request's own connection) and the server's wait for a client's proof (5 s) are times the load per core, up to four times, and so is the 30 seconds after which a run whose polls fail ends itself. Before this, the check gave up after 2 s and failed the request unsent: a run's polls and its `tower_done` never reached the server, which ended the run as lost.

The head tower and the workspace’s live mains get one notice when the tower is held and another when a run finishes successfully, even with auto mode off. Failed recovery attempts do not repeat the hold notice.

The workspace tower’s status and its page show how many quarantined events await review.
When a pool notice matches a held copy, sb waits two hours before retrying, even across a restart. It neither restores nor discards the held copy.

Before releasing a workspace tower from a crash loop, the server confirms that the old run ended and quarantines the unresolved events, including arrivals during the hold. A boss message that releases the tower comes after that snapshot. The next run waits for new work. On startup, before the first wake, the server also checks whether the previous server recorded a crash or timeout of a claimed local run. A live run can reconnect. If it dies before reconnecting and leaves a waiting backlog, the server quarantines that backlog too. A transient retry of the run’s own work alone follows the ordinary rules.
If the server recorded that no other work was waiting when the run ended, later arrivals can wake the next run even after a restart.
This holds whether the server marked the run’s own events as settled, returned them for retry or parked them.

Until the old process exits, the server keeps its run record even if 50 more teammate runs finish.
If the record disappears or no longer identifies the same process, the workspace tower stays on hold.

The local owner can inspect `unresolved` with `queue --workspace ID --dry-run` and restore copies to the parked list offline. An interrupted move resumes from the same list. Older servers cannot enforce it. Uncertain ownership holds only that workspace.

A held tower keeps its queue until release, with the first retry after 5 minutes. If the next run crashes or times out, the next waits are 10, 20, then 30 minutes; a successful run resets the delay. A trial run that fails for a reason outside its work (above) is no such crash: it goes into the short backoff first and the tower stays standing; only once the free failures in a row are spent does the next one count as the crash that holds the tower again. The notice shows the next attempt's local time. Restarting the sb server preserves that deadline and the backoff stage; the same load check applies when the deadline arrives. The server retries only when the 1-minute load average per available core is at or below the limit in `config.json`, `towerRuns.retryLoadPerCore` (default `2`); above that limit it checks again in a minute. On Windows, Node reports zero for load average, so only the delay applies. A main can retry its own workspace's crash hold immediately with `boss_server { action: "retry-tower" }`. Neither a chatter nor a tower run may do this. As with `subagent_steer`, the OS account is the trust boundary: the server refuses remote Straw Link turns but cannot distinguish the main from another process on that account that holds the control credential and claims the main’s session ID and PID. The server log identifies the main or the automatic retry.

**Taking an event is not handling it.** On 2026-11-29 a run took a car slip that arrived while it was live; its tools did not answer, it ended idle without a note, and the quit deleted the slip with the run's other events. An event a run took now leaves the queue only when the run settled it, and each tool call says which events it settled. An act that succeeded (a send that reached someone, a reply, a main opened, closed or revived, a call to another tower, an escalation, a `link_request` the boss approved, a write to the tower's memory) settles the event its turn began with; a `tower_reply` with `event` settles the one it names instead, never its sender's other events, an ally run's `tower_send` with `inReplyTo` settles the messages that carry that ask, whichever message its turn began with, and a `tower_send {head: true, inReplyTo}` settles the head's messages that carry that ask, never the one its turn began with; a read, a list, a send that reached no one, or a call that failed settles nothing. A car slip or a waits-on call is settled only by what names it, as the `tower_done` guards count: a forward every target confirmed, a reply that names the slip, `waitsOn.event`, or a reply to its raiser in the call's own turn or naming it; a reply answers only the waits-on call it settled, never every one of its raiser. The run's record keeps those ids (`acted`). The ids an accepted `tower_done`'s note covers are written in the note's own row before the call is answered, and the record keeps a copy (`covered`): a note that could not be written covers nothing, so the call fails and the events go back as they would without it. No end hands a settled event to another run, a server restart included; a run whose note was accepted ends as done when its pi leaves after a restart. A run that ends while one of its tool calls is under way keeps its events from other runs until the call answers, and what the call settles still counts, also while the end of an ally run closes its pane; a call still under way 2 minutes after the end parks them, with a notice (its success takes the event off the parked list). **Deliver again** needs a free place in the waiting queue: every send of a run's tools that settles an event goes under a delivery id (`dlv=` in its header) made from that event and from what the send is (its tool, its target, its text, and the flags of its header that change what the receiver does with it: whether a reply is expected, a `call_tower`'s `why`, what a head's forward supersedes), so a second try of the same send, by the same run or the next, after a park or a restart, carries the same id, and any other send of that event carries its own, one that expects a reply beside one that does not included. Each receiver keeps one message per sender, id and text. The sb server's tower and head identities keep the id for 48 hours in their dedupe ledger, and queue a message that reuses an id they have with other text as new, with a `tower-dlv-reused` log line; every other pi of this computer (mains, integrators) keeps the first carrier in its session for 24 hours and shows a later copy with the same text to its model as one line saying it is a second delivery. The head's forward goes under such an id too, and its ask is the record of that delivery across its tries, this call's and any other of the same forward running at the same time: a second try goes under the ask the first opened, so the tower keeps one copy and the head takes its answer. A try that fails for certain closes the ask only when the delivery failed as a whole: no other try is under way, none delivered it, and none ended unknown (its receipt lost on the way back), and the tool says when the ask stays open and why. An ask whose only tries ended unknown stays open its 24 hours, marked *delivery unconfirmed* on the head's page and in the head's brief until a try delivers it, its tower takes it into a run, or an answer comes. A try still under way when the sb server stopped has no outcome: the next sb server ends it as unknown when it starts, before any of its runs can forward, so its ask is marked the same way and the same forward again goes under it. So a forward to several sessions that reached only some is no forward, and the next one goes to all of them again, and a session that had it keeps one copy. A `tower_send` that names two deliveries (`forward` with `device`, `head`, `waitsOn`, `standing`, `for` or `inReplyTo`, or `head` with `device`, `waitsOn`, `standing` or `for`) is refused before anything is sent. Parking and **Deliver again** rewrite the event's own file, so a crash between steps leaves it parked or queued, never gone. A parked event counts toward the total of 2,000 but not the 1,000 waiting places. If the waiting queue is full, **Deliver again** leaves it parked. The head's notice to a workspace nobody is in is written into that workspace's queue, not sent: one copy per notice and `supersedes`. The same notice parked again with the same `supersedes` replaces the waiting copy in place and reuses the ask while it lasts; the same text with another `supersedes` is another notice, with an ask and a copy of its own. Three cases are not covered: a send to a teammate device (`tower_send {device}`) carries no id the other computer reads, so a try after an unknown outcome can reach that device twice; a receiver of an older build shows a second delivery as before; and a try that the next run words differently is another send, which its receiver gets as well ([design](specs/2026-11-29-tower-delivery.md)). An event the run did not settle goes back: after a crash or a timeout flagged as above; after a Herdr restart, or a Windows stop that left the run's pi alone, flagged as after a crash and not counted, as are the events of the last server's headless run, which a restart ends; after any other end (a quit at the idle limit, a `/new`, the end of the service) flagged `a run took this before you and ended without acting on it or a handoff note: check what was done, then handle it`, which the brief counts. The one exception is a run the boss was in, which told them what it took: after such an end its events, but for a car slip or a waits-on call, count as told. It holds for those ends alone, never after a crash, a timeout or a Herdr restart. Two ends or crashes that left an event unsettled park it. A record of a build before the acks (no `acted`) settles nothing, and its car slip guard keeps the restart exception of 0.117.3.

An ally run follows the same rule for its messages, with two differences. After an end that is no crash, timeout or Herdr restart, a message it did not settle goes back to the device's next run only while its sender stands in the team at the level the message was handed over under; one whose sender left the team or fell below that level is dropped, as every quit dropped it before. The server keeps a row for each message it handed to a run (`deliveries/` in the tower's folder: the run, the team and the level, a restart included), and every read of a message's content for a run goes through one check of that level: the look at the inbox that begins the next run, the brief of that run's claim and the device's thread in it (read after the brief's last wait, so a sender who falls while the brief is gathered is held to it), the poll that gives it out or offers it again, and what its tools read of it. The inbox and the thread reach the server sealed, and only that check opens them: what picks the messages for a run sees each one's id and device, never its text, which only the check's answer carries; a test holds it by type and by source. The row of a message the check dropped stays as long as the thread keeps the message (7 days), so the thread does not show it again. So a downgrade after the end drops it too, and none reaches a run at a lower level (after a crash, a timeout or a Herdr restart it stays in the inbox as it always did). A call still under way 2 minutes after the end drops the run's messages with a notice. Two such ends drop a message too, a restart counting as one, and a run the server ends because its sender left the team or lost `dispatch` still drops its messages. A server that starts hands back the messages the last server's ally runs settled and had not handed back, before it starts any ally run, and gives none of them to one meanwhile.

The server's watch of Herdr's socket says when a server that had answered stops (`herdrLost`; the log line `herdr-lost` carries its time, to compare with a run's `run-end` when a clean stop still ends `crashed`), and a takeover under way ends every live run `herdr-restart` when its look is done; a pi seen gone meanwhile (or within 30 seconds of the stop, the time a run may be silent) waits for that, and neither counts toward the hold. A pi seen gone with Herdr up is a crash only when the next tick sees it gone too, since the socket may close a moment after the panes' processes do.

The same holds for ally runs, whose message then stays in the inbox for the run that follows. A start that fails while a program of the boss's (not a shell, not the tower prompt) runs in the standing pane is the pane's doing: nothing of theirs is closed (and a start that is not Herdr's `timeout` code gets no new pane), the run counts toward the loop like any crash, the one start notice names the program (its executable's file name, no path or arguments; on Windows, where Herdr's foreground list shows the shell alone, the program is looked for below the pane's shell in the process table when Herdr answers `agent_pane_busy`), and the held service starts again by itself once the pane's foreground is back at its shell, as it does on **Retry** or a word from the boss.

**`boss_server` and the restart limit.** In a local run `boss_server` goes through the server: it refuses `restart`, `status`, and `logs` for an ally token, and the one-restart-a-minute limit is kept by the server itself, so two agents asking at once cannot both pass it.

</details>

#### The model breaker

Off unless set in `config.json`. When a model provider fails every call (a usage limit, an expired login), tower and head runs on it stop failing one after another: a run whose first model call failed ends at once, three such failures in a row hold new runs on that provider until it works again, and an optional fallback model runs meanwhile within limits you set. The events wait in the queue; nothing is dropped.

<details>
<summary>Details</summary>

**A run whose first model call fails** can end as soon as Pi is idle (`src/server/runroutes.ts`). The run must not have used a tool, including the native file tools. In a pane, Pi checks again before accepting the offer: a draft, boss input, or a new turn can invalidate it. Only the shutdown receipt lets the server escalate an accepted pane quit. For a headless run, the server closes Pi's RPC input directly; no receipt is required. The log and run note contain the error class, never the provider's error text. A pane run sends only the class, the reset and the provider Pi used. For a headless run the server also reads them from Pi's RPC stream, and the newer of the last poll and the stream counts, so a failure after a clean last poll is still a model failure.

**The breaker.** With `towerRuns.modelBreaker` enabled, tower and head runs share a failure count per provider; a call that gets through starts the count over. When the count reaches the configured threshold (`true` is 3; 1–5; 3 by default with a fallback), no new run starts on that provider and events stay queued. If the breaker does not hold the provider, a tower gets up to five free model retries with backoff. Further failures count as tower crashes, even if other towers keep the shared provider healthy. A call that gets through on that tower resets its retry count. A usage hold lasts until the reported reset if it is still in the next 24 hours, or 30 minutes without a valid reset. A login failure waits 30 minutes; other failures wait 15. Only a login hold can expire early when the `auth.json` or `config.json` file stamp changes (the server checks metadata, not file contents). A held tower notices such a change at its next event, or at its own look at the hold, which comes about every minute while events wait and also notices that the hold ended while the computer slept. A boss message or `/boss tower retry` can lift any hold. When you turn the breaker off, or change `towerModel` or `headModel` to a model whose provider is not held, the tower's next event starts a run without waiting for the old hold. When a hold ends, one run probes the provider; successful tool use ends the hold, while another first-call failure extends it (up to an hour unless the provider gives a reset; login failures still wait 30 minutes). The head gets one notice at the start and one on recovery. Ally runs keep their own backoff and do not count. Restarting the server clears the breaker, not the fallback ledger.

**Which provider a run is on** is what the run reports, never what `towerModel` looks like: `openai/gpt-5.5` may be OpenAI's own model or an ID that a gateway lists, and only Pi knows which one it used. The server remembers, for each workspace, the provider its runs reported for each model reference, so two references on one provider share a count and a hold; names are compared without case and may have spaces inside. The memory is per workspace because a reference, and Pi's default model when `towerModel` is unset, may name another provider in another project. A reference that no run of the workspace has reported a provider for is counted on its own, and the card shows the reference; without a `towerModel`, each workspace has its own count. So after a server restart a tower may start one run on a held provider before it knows. The first report moves the reference's count, hold and probe to the provider; a hold whose failures are all older than the provider's last answer ends instead. The tower's own model is always passed to Pi as you wrote it, without `--provider`.

**The fallback model** comes from `towerFallback.model` (the head uses `towerFallback.headModel` if set) and must be written `provider/model-id`. The text before the first slash is its provider. The server passes it to Pi as `--provider`, so Pi looks for the model on that provider only and refuses a provider it does not know; one that an extension registers works too. A fallback written without a provider is not used, and the tower card says how to write it. Nor is a fallback used while no run of the workspace has reported the provider of the held model, as with a run extension from before this feature: it might be the provider that refuses the calls, so the tower waits for the hold to end. The fallback's provider must differ from the held one and must not be held itself. A slot in the rolling `perHour` (default 4) and `perDay` (default 24) limits is recorded in `tower-fallback.json` before Pi starts. A refusal that proves Pi never started gives the slot back and wakes towers waiting on quota. If the history cannot be read or saved, fallback stays off for that server process; the tower card explains why. To recover, restore trustworthy history and restart the server. `usageCeiling` needs `claude-usage.json` in the state directory. The server only reads that file; a tool of your own must write it, with `7d` (the 7-day share, 0 to 1), `at` (when it was read) and optionally `7d_reset` (when the share resets), both in epoch seconds. The fallback stops when the share reaches the ceiling, and also when the reading is missing, future-dated, more than 6 hours old, or past its `7d_reset`. A fallback success does not clear the primary provider's hold.

</details>

#### The GUI

The tower unit stays on the map as the identity: `working` while a run works, `waiting` on a dialog, **standing by** (待命) when no run is live. The service's own state has its own word on the map, in the dossier, and in the comms header (**waking**, **closing**, **held**, **ally run · device**), followed by how the last run ended (crashed, timed out, quit) and how many runs failed lately; the map card carries a count chip of the messages waiting. Waiting events show as the unit's queued rows (kind, sender, first line), labelled as waiting for the next run, with no Edit (the server's queue is not pi's).

<details>
<summary>Details</summary>

The notices, with their **Retry**, **Deliver again**, and **Drop** buttons, show on the map card and again in the tower's comms; a button is off and says "Working…" until the server answers, and a refusal shows under the row. A run's events are `custom_message` entries of type `straw-tower`, and the comms read each by the `kind` the server sent it with (`details.kind`: `boss`, `intercom`, `notice`, `timer`, `link`; a steer is a server notice): the boss's own message is a YOU bubble with the server's marker line taken off (a crash flag after it shows as a note inside the bubble), an intercom message, a server notice, and a wake-up call are incoming notes with their labels and no marker line, and a teammate's message (an ally run's input, a main's `link_reply`, an answer from a local session) is labelled by what it is (request from, reply to your ask from, answer from, message from the device) with its text inside and the verified header folded behind "details".

Only `details.kind` makes a message the boss's, never its text, and only in a run of a tower the sb server runs: in any other session (a main, an ally run's comms) a `straw-tower` entry of kind `boss` shows as a labelled notice with its text as written, never as YOU. An intercom message shows the sender's name and id from the server's own sender line (cleaned to letters, digits, spaces and `._-@`, at most 80 characters) and says it is from this computer; a teammate's message through Straw Link says teammate, so two senders with one name never read alike.

A tower that stands by with nothing said yet explains what standing by is and that the first message starts a run. **Ally runs** show beside the tower's state: the state reads `ally run · <device label>` (or a count) instead of "standing by" while one works, and a chip per run (`ally run · <device label>`, with a count first when there are several) sits on the map card, in the workspace view, and under the comms header.

A chip opens the run's comms read only while the run's session file is known: the net makes each such run a unit of its own (key `ally-<run id>`, no pane, so input, keys, and focus answer 409 `not_live`), keeps the path off the page, and drops the key from the allow list ten minutes after the run left the net, as for any session; the header says "read only" instead of an open channel, the box and the attach button are off, and the composer says a teammate's message drives the run.

The run reports its pi session id with its file, and the server keeps the file only when it is named for that session (`<time>_<session id>.jsonl`); the run reports both, so this stops a slip and not a run that lies, which is the shared residual of reading files by path. The workspace view carries the same queue chip and notices (Retry, Deliver again, Drop) as the card. A message that waits for an ally run (`served`) says an ally run has not taken it and points to the tower's card; a forwarded confirm names the teammate's tower it comes from.

The dialog of a `link_request` stays in the language the extension wrote it in (English): its title is one string of the server's wording, the agent's reason, and the names of the asker and the device, and a page that took the fixed words out of it would break silently with the next rewording, so the page shows it as written beside its own localized chrome. The composer says "Wakes the tower" and **Send** posts a `boss` event (nothing is typed into a shell); its keys, mirror, and focus answer 409 `standing` while no run is live, and the Terminal tab says so in a sentence instead of showing a key pad.

The unit's comms are the boss session once there is one (the live conversation's file while it works), else the live run's session, else the last run's; event runs are chips beside it, read only (see [The boss conversation](#the-boss-conversation)).

**`/boss tower <prompt>`.** Ensures the tower as a bare `/boss tower` does, posts the prompt as a `boss` event with `present` (it starts or continues the [boss conversation](#the-boss-conversation), as the GUI's composer does), and answers "Handed to the tower" with no change of focus. `/boss tower status`, `parked`, `retry`, `deliver <id>`, `drop <id>`, `leave`, and `new` are the commands of that section. A bare `/boss tower` still opens and focuses the tab.

</details>

#### `link_request` and asking for a main

A local run has `link_request`: the server opens the request, the boss's approval dialog (the same one a main gets: action, every argument, the reason, the asking session) is shown by this run's pi, and the action is carried out by the holder only on a yes; the server is given the approval's call id and takes it only against an explicit yes (the run's dialog closed with `allow`), so a run cannot approve itself. `tower_send` takes `device`, `reply: true`, and `for`, a live main of the workspace that asked: the server records the ask (`tower/<workspace id>/awaiting.json`, 24 hours) and the device's answer goes to that main directly (see [Ally runs](#ally-runs)). A mailbox flush from pi-intercom's broker is marked delivered without a receipt; the proposed fix is written up in [the pi-intercom proposal](specs/2026-10-27-pi-intercom-mailbox-flush.md).

### The boss conversation

A **boss conversation** is the local run a `boss` event with `present` (the tower prompt's Enter, the GUI's composer, `/boss tower <prompt>`) starts when no local run is live ([spec](specs/2026-10-26-sb-backend.md), **The boss conversation**; D23). It **resumes the boss's last session**; every other local run, an **event run**, starts a fresh session and ends with `tower_done`, as before. One conversation per workspace, whatever the boss wrote it from: the GUI's composer is the same server function as the prompt (`runs.boss(…, {present: true})`), so a message from either continues the one conversation.

#### Which session

`tower/<workspace id>/boss-session.json` (`{file, run, startedAt, lastAt, turns, fresh?}`, mode 600) names it. Only a conversation moves it, by its own `run-file` report and only for a `.jsonl` under pi's `sessions` folder (real path, so a link out of it is not followed). pi writes a new session's file only at its first assistant message, after the run reported it, so a `.jsonl` under that folder that is not on disk yet is held back (no error) and kept, with the same checks, at the run's next poll, the boss's next word, or the run's end; a file that never appears leaves no pointer, and a path that could never qualify is refused and logged when it is reported.

<details>
<summary>Details</summary>

The wait, the turns taken meanwhile, and a New asked meanwhile (`/new` of the tower prompt, the GUI, or pi's own) are kept in the run record, so a server restart does not lose them, and the file is kept marked fresh. An event run never moves it, and neither does the boss typing into an event run's pi. A boss message that arrives while an event run is live goes to that run (it does not wait for the boss), and the tower's comms then show that run until it ends; the run record keeps when the boss first spoke in it (`bossIn`), and the next conversation's brief names the run and its handoff note.

The server starts the conversation with `pi --name "tower · boss · <label>" --sb-run <id> --session <file>` when every one of these holds, else with no `--session` and the brief says why: the file is a regular file under `sessions` with no symlink anywhere in its path below that folder and the boss's own (POSIX uid), it is at most 4 MB, the boss's last turn in it was at most 7 days ago, no live pane's `agent_session` names it, and the boss did not ask for a new one. `turns` counts the boss events the conversation took and the boss's typing in its pi (at most every 15 seconds).

The claim, the run token, and the run mode are the event run's; **an ally run never resumes it**. A run token cannot start, leave, or restart a conversation, or write as the boss: `tower-event`, `tower-leave`, `tower-new`, and the other boss commands are refused to every run token (`rungate.ts`), so a resumed session's agent traffic gains no standing; the run's prompt says only an event that opens with the boss line is the boss's, however old.

</details>

#### During a conversation

The boss is in the run from its claim, so everything under [The boss in a run](#local-runs) holds: events that arrive are delivered to it at its idle moments, `tower_done` is answered with a stay, and the 20-minute cap and the 60-second idle steer do not apply. The brief's first section says `Boss conversation: the boss is at this pane. Resumed session from <date>, <n> boss turns` or `New session: <why>`, and, for a resumed one, `Since you last talked with the boss:` with the first line of up to 3 event-run notes written since (1,200 characters together, 1,400 for the section).

<details>
<summary>Details</summary>

A live run is given a **newer brief** (a `brief` in the poll's answer) when the memory or the last local note moved; its next turn reads it. The boss's silence for 10 minutes while the run is idle, or the 4-hour cap, gives the wrap-up: a steer ("The boss has left: call tower_done with your handoff note."), then `quit` 5 minutes later with the note `(ended idle)` or `(ended at the 4 h cap)`, recorded `quit` (a conversation is never a timeout, so the cap never counts toward the crash loop). `tower_done`, and the boss's `/quit` in the conversation's pi (note `(boss quit)`, recorded `done`, also after a long silence), end it at once. A server restart keeps a conversation on its feet, counted from its start.

</details>

#### Leave and New

`/boss tower leave` (the GUI's **Leave conversation**, a `/quit` typed in the tower's composer, `tower-leave` on the socket) tells the pi to quit and ends it as `/quit` does; `/boss tower new` (the GUI's **New conversation**, `/new` in the composer or at the tower prompt, `tower-new`) marks the pointer so the next conversation is a new session, and ends a live one the same way. `/new` typed in the conversation's own pi has the same effect. Leave is refused when no conversation is live (an event run is not one) or it has not claimed yet. The words are exactly `/quit` and `/new`: with more words they are a message.

<details>
<summary>Details</summary>

**`/boss tower`.** `status` (the service state, the conversation with its deadlines, notices, parked events, recent runs), `parked`, `retry`, `deliver <id>`, `drop <id>`, `leave`, `new`; anything else is a message for the tower. Each is one control command the GUI's buttons reach too (`tower-retry`, `tower-deliver`, `tower-drop`, `tower-leave`, `tower-new`, and `status`), with the server's refusals; the writes are refused in a pi with no screen, as `/boss memory`'s are. The words come in English and Traditional Chinese. A prompt that is exactly one of these words is a command.

</details>

#### Another tower, the head, and answering a wait

`/boss tower -w <workspace id | label | head> <command | message>` acts on another workspace's tower: the workspace is found by id or label as `/boss memory -w` finds it (a label two workspaces share is refused with their ids listed: name the id; the head's own Herdr workspace, by id or label, is `head`), every write there asks in pi and names the tower, and a message goes as a `tower-event` with `present` as the GUI's composer sends it, without opening or focusing the tower (it needs the tower runs on).

<details>
<summary>Details</summary>

`head` is the head tower: its commands are `head-retry`, `head-deliver`, `head-drop`, `head-leave`, and `head-new`, which `/boss head retry | parked | deliver <id> | drop <id>` sends without a confirm; that is the canonical spelling, and `-w head` sends the same commands but asks first and says "the head tower", as every write at another tower does. `-w head <message>` is `/boss head <message>`, and a message that is one head command word alone (`close`) is refused there: write more words, or use `/boss head`.

`--answers W<n>` (before or after `-w`; on `/boss tower` and `/boss head`) sends the message with `answers`: the server marks the wait answered once the tower took the message, as the page's Answer does (`answered` is the id, or false when the memory no longer holds it), and the rest of the line is then always the message; exactly `/quit` or `/new` with `answers` is refused (`A command is not an answer to a wait`), as the page's composer refuses it. A pi with no screen refuses `-w` writes; `parked` and `status` read.

</details>

#### `/boss send` and `/boss stop`

`/boss send <name|key> [--after] <text>` posts `sessions/<key>/input {text, as: "send" | "followUp", guarded: true}` to a tower, main, chatter, or subagent, as the page's composer does (`--after` is the composer's **After this**; a bare `--after` with no text is usage, not a message). A name with spaces is quoted (`/boss send "fix login" hi`); a name two sessions share lists them. `#63` or a todo uid (`t_` and ten base32 characters) names a todo of this session's own list and sends to its owner (`src/planowner.ts`: the Herdr child's run id, else the one subagent of this main with the owner's exact name; a todo with no owner, an owner cut to its 64 characters, an owner no subagent of this main bears, two of one name, and one that left are refused). A subagent is named as Herdr shows it: its row's name or its full launch name (`PI_SUBAGENT_NAME`, which a todo's owner holds when the row shows the script's file name), the row's cut name ending in `…` when it begins one name only, or `subagent-chat-<id>` as pi-intercom lists it.

<details>
<summary>Details</summary>

The post comes from this computer, but a paired device may have typed the command (its composer, or the key pad letter by letter), so `guarded: true` makes the server hold it to every guard a paired device's own write meets, whatever its address: a local-only text (`localOnlyText`, which also reads the text of a `/boss send`, at any depth, as it reads `/boss open`'s), an open `link_request`, and the `/boss gui lan` screen's mark. The usual guards stay too (a dialog the session waits on, the length limit), and a command that ends or replaces the session is asked in pi, naming the session, before it is sent again with `confirmed`. This session itself is refused.

`/boss stop <name|key>` asks as the page's **Stop** asks (it needs the pi screen), then posts `{keys: ["esc"]}` to `sessions/<key>/keys`; Esc alone needs no `guarded`. Both are the boss's typed input: a tower run or an ally run takes no `/boss` command, and no tool reaches them.

</details>

#### `/boss answer`

`/boss answer` lists the dialogs other sessions wait on; `/boss answer <name|key> [<choice number | text> | --cancel]` answers one, as the page does. The list is the page's own reading: a plain message of the local `events` stream (`readStream`, which closes it again), whose waiting units carry `pending.answer` (the dialog id, its digest, the select or questions).

<details>
<summary>Details</summary>

The stream sends its cached reading first, after `hello`, and with no page listening that reading is up to 10 s old; so a net that follows `hello` is read on for 0.8 s and the newest one stands (a net that comes before `hello` was read just now and stands at once), and a dialog opened or closed a moment ago is listed as it is. The list and the confirm show each choice's note and each option's description under it, as the page does, and a `problem` the stream reports is shown without its JSON quotes.

Reading the stream counts as a page for the operate host (`host.page()`), so for about 60 s after a list the controller keeps its operate sessions to the boxes open, though a box's dialogs are left out here; only a server flag could save that. A unit of an unattended box (`base.box`) and this session itself are left out.

An answer is built as `/boss link answer` builds one (`bosslink.ts`'s `build`: a number for a select, numbers or words for a question, pi's own prompts when nothing is typed, one at a time for several questions), shown whole with the question in a confirm that only this computer answers (`hereOnlyOpts()` with the pane marked, `heremark.ts`), then posted to `sessions/<key>/answer {dialog, digest, answerId, choice | answers | cancel}`, the route the page posts to, from this computer as its local page does. The server therefore keeps every check (`checkAnswer`, the digest of the question as shown, one open dialog per session, `hereOnly` choices for a paired device), and an outcome of `stale`, `changed`, or `unknown` is worded from its answer.

**A secret is never answered from here**: a wait is a secret when its `pending.tool` is `secret_drop` or its `why` is `SECRET` (`ask.ts`, the reading `dialogs.ts` gives a secret dialog, so the page and this command share the one string); it is listed as present and refused before anything else is asked or posted, even if its `pending` carried an `answer` (the server never gives one), and no request of this command carries a `value`.

It is the boss's typed input: a tower run or an ally run takes no `/boss` command, no tool reaches it, and `control.ts`'s `BOSS_LOCAL` keeps a paired device's composer from typing it (also inside a `/boss send` or `/boss open` text, as for `link decide`).

</details>

#### The GUI

The tower's comms are the boss session (stable across runs; the live conversation's file while it works): a divider opens each conversation run (`Boss conversation · resumed · 10:04` or `· new session ·`, with how the run ended and its note once it has), and the event runs are chips under the header (`event run · 10:12`, a read-only unit of the net while their session file is known, the outcome and note in the tooltip).

<details>
<summary>Details</summary>

The state word says `boss conversation · ends after 10 min idle`, `… · waiting for you · …` while the run waits for the boss (the tower then shows idle, not working), or `… · closing`; the box above the composer says how it began (resumed with the turns, or new and why), what it does now, the idle deadline, and the hard cap, with **Leave conversation** and **New conversation**. The composer's `/quit` and `/new` ask for no confirmation in a tower.

Events delivered to a local or head run end their code-written first line with `[event id: <queue id>]`, above any crash flag and the event body.
For an intercom event, the session id belongs to the sender marker, not to the queue event: `[intercom from work-on (main-1)] [event id: 0123456789abcdef]`.
The GUI uses the marker and hides the queue id; it also reads old entries with no suffix.
The boss marker (`BOSS_MARK`) still does not say whether the boss wrote from the GUI, the prompt, or pi.

</details>

### Tower memory

Event runs start fresh, so what has to outlive a run is kept apart in `tower/<workspace id>/memory.json` ([spec](specs/2026-10-26-sb-backend.md), **Tower memory**): the boss's **standing instructions** (up to 12) and **decisions** (up to 24), each at most 300 characters, the tower's **waits** (up to 12 open; for an agent 200 characters, for the boss a card of short fields), and the **proposals** runs made that the boss has not answered (up to 12). Every local run's brief carries them in a Memory section (4,900 characters at most, after the open obligations; the standing instructions always fit whole, within a 2,400-character budget; the pending proposals come last, labelled as not confirmed).

<details>
<summary>Details</summary>

When the brief as a whole passes 8,000 characters the memory is cut first, so the tools, the `tower_done` line, the crash flags, and the 20-minute line always stay. An ally run's brief never carries memory, and `server.log` holds only the op and the id of a write.

</details>

#### Who writes

```mermaid
stateDiagram-v2
    [*] --> proposal: a run proposes with tower_memory
    proposal --> live: the boss confirms
    proposal --> [*]: rejected, or 7 days pass
    [*] --> live: the boss adds it with /boss memory
    live --> [*]: retired
```

The boss does, with **`/boss memory`** in any joined pi session of the workspace: `/boss memory` lists (the tower's proposals first, each with the boss message it cites), `/boss memory confirm P3` and `reject P3` answer a proposal, `add standing|decision <text>`, `edit S2 <text>`, `delete D4`, and `resolve W1 [outcome]` change the rest (`-w <workspace>` names another workspace; the words are English or Traditional Chinese by [sb's language](#language)). pi is the first interface: the **Memory** panel of the tower's comms and the tower card in the GUI call the same server function with the same `rev` check and add nothing of their own.

<details>
<summary>Details</summary>

A local run, through `tower_memory`, can only **propose** a standing instruction or a decision, or retiring one: the proposal waits, apart from the live entries, for 7 days, and takes effect only when the boss confirms it (a confirm that a full list or a changed entry cannot apply is refused and the proposal stays). The tool has no confirm, the control socket's `tower-memory` command is refused to every run token, and a run takes no `/boss` command but `/boss wait`, which presses a card of the boss's own list and makes no instruction (below), so no run's tool, ally, link envelope, or message can make an instruction.

That is the whole guarantee: it holds against those routes, not against a same-user process with a shell. Any agent with a shell (a main as well as a run) can read the secret in `server.json` and send the control socket a `tower-memory` command, write `memory.json` directly, type `pi -p "/boss memory …"`, or send text into a pane. `/boss memory` refuses every write when its pi session has no screen (`pi -p`, RPC), which closes the `pi -p` path only; the rest is the same-user trust the whole server rests on (limit T3R-F005, which covers mains too). A run can read the whole memory and the proposals with `read`.

At a full cap the boss's own add is refused with a message; nothing is dropped. An ally run is refused the tool by its token's kind.

**Waits** are the tower's own notes, never instructions. A wait `for: "boss"` is a **card** with fields the tower fills (`type`, `happened`, `do`, `url` or `command`, `after`, `options`, `secret.name`, and `from`, the session id of the message that raised it, checked against what the run received), written in sb's own locale; sb checks the shape, the lengths, the URL and the command, and that nothing is secret-shaped, refuses the card back with every field to fix, and never judges the language ([spec](specs/2026-11-07-wait-cards.md)).

An unparked card can alert the boss until it lapses: the dock's dialog and the Zen card draw it whole (what happened, what to do, where, what happens after, who raised it and how long ago), and the tower card, its comms and the head page draw it folded to one line (the kind's tag, what to do, who raised it; a tap unfolds the panel, and a folded row has no button of its own); a system notification says it once while the page is hidden. Once the server takes your choice, the row folds again and shows what you chose. You can still open it to skip or reply until the tower resolves the wait and the row disappears. Starting secret entry leaves the card open for the second step.

The card is the question panel the alert confirm card is (`gui/askview.ts`, shared with `gui/ask.ts`), in Standard, Geek, Raven and Zen: its head holds the kind's tag, who raised it and how long ago, and the *Parked for your return* mark of auto mode; what to do is its question; its acts are the rows of a radiogroup, and **every press is pick, then Send** (a tap on a row only marks it, nothing is preselected, so no stray tap presses; every row, Send and link is 44 px on a phone).

The rows follow its kind. An **action** card has **I'm done**; a **choice** has one row per option, with what that pick leads to under it; a **secret** card has **Start entering**, which tells the raiser to call `secret_drop` (the value is typed in its terminal, never on a page; a paired device shows "Enter it at the computer" and no start button), then **I've entered it**. Every card ends with the rows **Reply to the tower** and **Skip**, and **Open <raiser>** is a quiet link beside Send. A wait written before cards is drawn with the tower's old words and the row **Ask the tower to rewrite it**.

A URL is text that a click opens (nothing is opened or fetched by itself) and a command is text with **Copy**: sb never runs it. A press goes to the memory route's `press` op, which tells the raiser by its session id (a `wait_card` message, which for a done or a choice ends "This is the boss's answer to your wait: act on it.") and then the tower, whose event says whether the raiser got it. **Skip** is two taps as well (pick it, then Send): picking it shows who will be told and an optional reason box, and Send tells the tower and the raiser that the boss will not do this; the wait stays resolved for a day instead of vanishing.

**Reply to the tower**, picked, shows an answer box under the rows: Enter or Send tells the tower, the words going to the tower's session `input` exactly as its comms' composer sends them; a refusal shows under the kept draft, the dialog closes when the tower took it, the Zen card leaves with the knock, the box on a tower card's row or in its comms empties and unpicks the row (so a second Enter sends nothing), and Esc in Zen puts the row back with the draft kept, but not while the answer is on its way.

The dialog and Zen's card are titled with the role and the place once (in zh-TW "塔台 · Harbor API"), not with the unit's raw English name; the comms link and Later are in the dialog's footer. A head tower's card says the head tower in its own words (zh-TW 主塔台, 鴉閣 in Raven; the `_head` twins of the card's messages) where a workspace's says the tower (管家 in Raven).

The message names the wait it answers (`answers: "W3"` beside its text), and once the tower took it the server marks that wait *answered* (the memory route's `answer`): it stays in the tower's memory for the run to resolve (the run prompts, head tower included, say what to do with a row that reads `answered by the boss`; it takes no place from the 12 open waits a memory keeps, and expires after 7 days like an open one), but it is no alert, so no view raises it again while the tower handles it, and the card and the comms line say what was pressed and who was told, or "Answered, waiting for the tower" (`/boss memory` says "you answered it; the tower has not resolved it yet").

Only the wait's own box marks it: an answer typed in the tower's comms composer is a plain message and leaves the wait open, and a command (`/quit`, `/new`) sent with `answers` is refused with `not_an_answer`. When a tower uses `restates` before the boss answers, the card keeps its original start time, any earlier deadline and its notification history. After the boss answers, a follow-up starts a new 24-hour period when the tower raises it, subject to its own earlier deadline. It gets its own alert or return-list entry and its own reminder. While auto mode is off, the primary server sends one reminder to the open head tower in the final hour, no earlier than halfway through the wait. It asks the head to point the boss to `/boss wait`. The server does not repeat that reminder when the tower rewrites an unanswered card or the server restarts, even for a card already on the return list.

The brief marks a lapsed boss wait for the tower to resolve without renewing it; a wait `for: "agent"` names a live session, and a message from it marks the wait *answered* (the run judges whether it answers). An open wait expires after 7 days (shown once in the next brief as expired); a resolved or expired one stays 24 hours, struck through in the panel. The standing pane's "waits for you" line comes with the tower prompt. The demo's `?waits=cards` shows one card of each kind and state, and `?waits=cards&head=waiting` adds the head tower's own card on its page.

**Pressing a card in a terminal** (todo #144, [spec](specs/2026-11-10-wait-cards-tui.md)). Every press the page offers is also typed: `/boss wait [-w workspace | label | head]` in any joined pi lists the open cards of every tower and the head (this tower's first; `-w` one tower's) and shows the acts of each card. With rpiv's `ask_user_question` installed, the terminal opens on the first card. Tab and Shift+Tab switch cards without answering; ↑↓ chooses a row and Enter acts on it. The choice descriptions say what happens next. Without rpiv, pi shows its usual list and action menus. After a press, a skip, or a reply the dialog of the next card that still waits opens, not the list; a card among others also offers **Next card** and **All cards**, and the list comes back for the way back, a refused press, and a skip or reply not gone through with.

Use the free-text row to reply to the tower (`answers`), or choose Skip, type an optional reason and confirm. On a secret card, choose Reply explicitly to write a message; the secret itself goes only in the separate entry box. The questionnaire reads the local keyboard, not rpiv's answer channel. The stand-in prompt still takes numbers and `y/N` without a dialog (the standing pane, above). The server lists them with `boss-waits` (a control command refused to every run token, as `tower-memory` is), each card cleaned again when read, with `parked` and the server's `auto` flag.

The picker's dialogs are terminal-only (`terminalOnlyOpts`), run as the boss's own command, and sit inside the **here mark** for the whole picker: the pane must be marked as this computer's keyboard, and one that cannot be marked refuses the picker, so a phone's key pad cannot drive it. The secret's first step is offered only there, and not while auto mode is on (the line says to turn it off first). Each press is logged with its door (`via=pi`, `prompt`, `run-pane`, `ask`, or `gui`), never the text; the control socket's `tower-memory` takes `via` from pi, the stand-in prompt, a run's pane, and the ask's dialog (`ask`) only, and the GUI's route is always `gui`.

**An agent asks a card again** (`boss_wait_ask`, `src/waitask.ts`, [spec](specs/2026-11-16-wait-cards-flow.md)). A main, a local tower run, and the head's run have a tool that has sb show the boss open wait cards in the terminal, one after another. The agent names cards (`ids`, 1 to 4) or none, for every open card in its scope: a main the cards it raised, a local run its tower's, the head's run any tower's. sb draws each card as `/boss wait` draws it (terminal-only, as the boss's own command, inside the here mark), so the model words nothing and chooses nothing, and only the keys of this computer press. The press is a session's request with `via: "ask"` (the hello secret, never the run's token; `tower-memory` and `boss-waits` stay refused to a run token) and resolves the card everywhere; the tower gets its event as for every press, and a main that asked a card it raised gets the tool's result instead of a `wait_card` message (delivery `asked`; a turn stopped after the press never gets the result, so the tool then asks the server for the notice, `wait-notice`, and the `wait_card` goes out once; the server holds that notice 25 minutes, longer than a round of four cards, and drops it when the tool's result came back instead). The first answer wins: the list is read every 2 s beside an open dialog, a card pressed or resolved elsewhere ends the dialog with a result that says so, and a press that loses the race gets the server's 409 text. The tool is refused, with nothing drawn, while auto mode is on (one that starts ends an open dialog), on an unattended device, in a session without a screen, in an ally run, a subagent, and a train (they have no such tool), and in a run unless the boss's last words in it came from this pane: typed in the run's pi, or a `boss` event the server marks `door: "pane"`, which the pane's own tower prompt says of the lines and card replies written there, and a run's pane of its replies to its own tower (the head's pane to the head). A boss who wrote from the GUI has the card there. A card the boss left with Escape, or in a card left 60 seconds without a choice (its option list open and untouched; a reason or reply being typed and a confirm are not cut off, and a card is never held over 5 minutes; the turn is not held for ever), is not drawn again in that session for 10 minutes. In a run the boss's last words at the pane count for 10 minutes, as the run's idle span does for his silence.

The memory file is the boss's text, so it is kept when the tower service is switched off or its tab is closed; delete its entries with `/boss memory delete` or in the panel to clear it.

</details>

### Ally runs

```mermaid
flowchart TD
    m["A Straw Link message for<br/>a tower this server runs"] --> i["Waits in link/inbox"]
    i --> s["One run per device,<br/>up to 5 messages"]
    s --> p["A fresh pi in a pane split<br/>beside the standing pane"]
    p --> t["Works at the sender's<br/>trust level"]
```

A Straw Link message for a tower the server runs is worked in an **ally run**: a fresh pi in a pane split off to the right of the tower's standing pane (same tab, no new tab, no new workspace), at the sender's trust level, with no local context ([spec](specs/2026-10-26-sb-backend.md), **Ally runs**). This amends the Straw Link rule that an attended device opens no *session* for a remote message: it opens a session, never a workspace.

<details>
<summary>Details</summary>

An attended device may add the tower's tab to a workspace it already has (never a workspace or a base, no focus, nothing typed into another pane); a message for a project with no workspace of this computer still waits in `link/inbox/` for 7 days with one notice, and the server opens nothing for it (the wake paragraph of Straw Link has the rules).

</details>

#### Its pane in the net view

The ally pane is a row of the Agents list like a subagent's: the server writes `sb_role=ally` and the four display tokens on it at the split, and writes them again with the tower's 4 minute publish (a run lasts up to 20 minutes, the tokens 10). `sb_order` is the tower's key plus one segment (`000.0` → `000.0.000`, the second ally run's `000.0.001`), so the row sits right under the tower; `sb_mark` is `[ally]` and the device's label (cut to 24 characters); `sb_indent` is `├─` while a later ally pane is marked and `└─` on the last; `sb_name` is `ally run`.

<details>
<summary>Details</summary>

The server clears them before it closes the pane when the run ends, and the panes of the other ally runs move up. Without them the row fell to the end of the list among the agents the net does not know, and its role token lapsed after 10 minutes.

</details>

#### When the server touches that pane

The pane is marked, started in, and closed only with a fact a stranger under a reused id cannot have (F10). The fact is the terminal the split made, kept in the run record, so a run recovered after a server restart proves its pane too; a recovered run whose record names none is never bound by id alone, and neither is a live run whose split listing never named its pane (the listing is read up to three times): where Herdr lists terminal ids such a run marks and closes nothing by id after a Herdr restart.

<details>
<summary>Details</summary>

A start that waits on a busy pane asks it before each retry and stops when the run has ended or the pane is in another terminal; a pane in an unknown terminal on a Herdr that lists no terminal ids holds as before (the proof is the glyph's alone). The keys that ask a stuck pi to quit (`esc`, `/quit`, `enter`) go only into a pane proven the run's (an ally's terminal, a local run's tower seat); without the proof they are skipped, and the signal that checks the pid by its start time ends the run.

After a Herdr restart every terminal is new, so the server never touches an old ally pane again: no close, no mark or unmark, no start or retry, no keys. The run ends `herdr-restart` (its queue and claim rules are as before) and the pane is left for the boss to close; a stranger under the old id, a shell, the boss's own pi or claude, is left the same way. One gate (`allyPaneGate` in `typegate.ts`) allows an ally pane action, and only when the pane is still listed in the terminal its split made.

A pi that Herdr resumes in an old ally pane and asks the server for its role sends its own session file with the ask, and says whether its session carries the **ally marker**: an ally run writes a `straw-boss-ally` entry into its own session when it starts, and pi keeps it across every resume.

It is answered `quit` when that file is the session file recorded by an ally run (before and after the restart is seen) or when it reports the marker; the marker is the durable one, for the run records are pruned (the newest 50 of a workspace are kept) and a session resumed a second time long after its run would otherwise run unpinned at the boss's level with a teammate's text in its context. Any other pi in that pane, the boss's own pi or claude included, and a pi that sends neither (an older client), is answered `none` and runs as the boss's ordinary pi.

The server takes the client's word for the marker because it grants less than none would: `quit` only makes that pi shut itself down, and no claim, role, or pane action follows from it. The server never touches the pane or sends keys in either case: the resumed ally session leaves by itself, so a teammate's messages never run at the boss's level. A boss pi that itself opens an ally run's session (`/resume`, `/fork`) carries the marker and is quit the same way.

</details>

#### One run per device

The holder leaves the inbox item where it is; the server lists the messages waiting per sender, and starts one run for the device with up to 5 of them, oldest first (a message that comes during the run waits for the next run). The device keeps its run until the run's end has handed its messages back to the holder (a message listed for that moment is not given to a second run), and the server remembers for ten minutes which messages it handed back: a message the holder still lists for a moment after is never admitted again.

<details>
<summary>Details</summary>

A run reads its messages once more before its pane is split, and one left with none starts nothing (VM recheck A6). One ally run per workspace beside its local run, and it counts toward `towerRuns.max`. A sender that left the roster has its messages dropped and starts nothing; one that leaves during the run gets the run ended with `quit` (the server looks at every watch tick and every tool call) and its tool calls refused meanwhile.

</details>

#### Trust level

The run is claimed at the sender's level, from `link.trust` or the unattended policy; the run's hooks read the policy again and take the lower. The whole session is one remote turn pinned to that sender: the same allowlist, deny list, gate, and `forward` confirm as a tower's remote turn (`src/link/hooks.ts`). A gated call is asked of the boss through the server (the run's pi shows the dialog; at `forward` the confirm goes to the sender's device and its answer comes back at the poll), and the server runs a gated tool call of an ally run only against the gate's recorded yes for that call id over arguments with that digest, once. At `dispatch` the gate is off.

<details>
<summary>Details</summary>

The server holds the run to the lower of its claimed level and the device's level now (lowering trust takes effect on a running run; a raise does not lift it). A claim that names no sender, or a session that cannot pin the turn, shuts the run down. `tower_done` is free at every level. The server notes the boss's yes from its start, whether or not the GUI listens, so a terminal answer works with the GUI stopped.

</details>

#### Tools an ally run may call

Free at every level: `tower_list` and `board_read` (both scoped to the sender's team: its project's workspaces and that team's boards), `tower_send` to the sender's device (`device` is required; any other device or target is refused, an Allow or not), `tower_done`, `ally_escalate` ([Waits between devices](#waits-between-devices)), and the run's own `read`, `grep`, `find`, and `ls` inside the project's tracked files, as in a remote turn. Anything else of the tower's own tools (`tower_reply`, `boss_open_main`, `boss_close_main`) the server runs only against the gate's recorded yes (below), except at `dispatch`, where they run without a confirm.

<details>
<summary>Details</summary>

`call_tower`, `boss_server`, `link_request`, and a `tower_reply` to a tower identity of this computer are refused whatever the level; `close-tower` and the other control commands are refused to every run token, and so are the link holder ops that need a session's identity (`taken`, `gui`, `request-open`, `request-run`, sending as a tower; B3R-F003). `boss_open_main` with `role: "train"` is refused at every level, and with `role: "integrator"` it is taken only for a car slip a main opened for the run's own device sent (below). Everything the run sends to a local session carries `origin=remote:<sender device id>`, stamped by the server.

</details>

#### Questions to local sessions

What a local session says back to an ally run's `tower_reply` (with `reply: true`) or to a main it opened is stored for the device (`ally-routes.json`, `ally-answers.json`, 24 hours), not queued for the local run, and waits for the device's next ally run; the mains an ally run opens have their own ledger (`ally-opened.json`). The local brief never lists them. A main an ally run opened keeps sending its reports to the device, not just the first answer: its route is outside the 40-route cap, it is renewed by each report it relays, and a main silent for 7 days is let go.

<details>
<summary>Details</summary>

Opened routes are bounded at 24 per device and 40 in all, and only rows of mains the broker no longer lists are trimmed, the oldest first (a live row never is; a worker's open at the cap is refused instead), a row of a main the broker no longer lists is dropped when the next main opens once it has been silent for 10 minutes, and closing a main drops its row. The device's own `tower_reply` with `reply: true` to its main adds no second route and does not replace the opened one. The terminal's yes of a gated call reaches the server even when the server serves no GUI: it names its session in `hub.json` for the bridges.

</details>

#### A main opened for the device itself

The sender of a request an ally run hands to `boss_open_main` is the device, not a session of this computer, so the run passes the header's `id=` as it stands (`link:<device id>`; the short id after `link:` works too, and a doubled `link:link:` is read as one prefix). The server takes it only when it names the device the run was claimed for (the id comes from the claim, not from the argument), and refuses any other `link:` sender, a bare label, or a short id without `link:` as a device: those are looked up among the live sessions as for a local run.

<details>
<summary>Details</summary>

Nothing else changes in what the run may do: below `dispatch` the open still needs the boss's confirm, and a device that left the team opens nothing. The main's handoff says the request is a peer's, that it reports to the tower with `call_tower` and cannot reach the sender, and that its report leaves this computer as written. The route that was always made for an opened main (`ally-routes.json`) then does the relay: each report is stored as an answer for that device, never queued for a local run, and wakes a run of that device at once, which sends it with `tower_send`.

A report is read by a run of the device it was opened for and no other, and is dropped, with no run begun, when that device is no longer a member. When the run that opened the main carried exactly one ask (`asks=<id>`), the route keeps it, the report's header shows it again, and the run answers it with `inReplyTo`, so the report reaches the main that asked on the other computer; an ask the run itself already answered is not kept, the ask is spent once a run answers it (a later report carries none), and the role prompt tells the run to send the "under way" note and any progress report without `inReplyTo` and to answer the ask only with the main's final report.

An ally run's `tower_reply` to a main opened for another device is refused, from any workspace (the main's own `sb_opened_by` pane token and the route table are two witnesses, and either one naming another device refuses the write, so a token a local process sets never outvotes the table), and before the boss's Allow is asked, so no Allow is spent on it: the report of that main stays with the device it was opened for.

The refusal does not repeat the name; a target that does not exist or is ambiguous is not refused there but goes on to the gate like one that exists, so a run below `dispatch` is told the same of a missing session and an existing one (the gate's confirm, with no Allow spent), and only a main held for another device is told apart. An opened row keeps the main's pane and is dropped as dead only when the broker and Herdr both no longer show the main. The opened route is read first when a session has several rows. The set of asks a run answered is forgotten after 24 hours. With several asks in the run none is kept.

</details>

#### A worker opened for the device

An attended main sends a task to a teammate with `pool post` and `device`. With `worker {branch, base?, model?}`, the receiving sb server checks dispatch trust, capacity and branch, claims the item and opens a worker in its own worktree. Without `worker`, a main there can claim it.

The worker reports with a `call_tower` milestone. The server returns the report or end receipt to the poster; `Session:` identifies the worker. Post a new pool item for follow-up work.

#### The car slip of that main

A main opened for a device works on this computer, and for an app with `integration` it ends by sending a car slip with `call_tower` `why=shared`, which the route above hands to the device's next ally run. That run has one door to the project's integrator, the same as a local run's: `boss_open_main` with `role: "integrator"`, the slip, and the main as `sender`.

<details>
<summary>Details</summary>

The server takes it only for a `call_tower` (`why=shared`) this run took from a main opened for the run's own device (the route table says so, and the main's `sb_opened_by` token, when it names a device, must agree), and refuses everything else before the gate, so no Allow is spent: a slip the run made up, a slip of a session that was only written to, a request to open an integrator.

Below `dispatch` the open still needs the boss's confirm, and the confirm shows the call's arguments: so the request has to be the slip exactly as it came (line ends and trailing blanks aside), and any other text is refused before the gate; what the boss allows is the text that is forwarded. The workspace's checkout has to be inside the project the run's team binds on this computer. The integrator is opened by the tower's own opener, as the tower's own main: it gets no ally route, so its reports and its trains go to the local runs, and it counts toward neither the device's one main nor the workspace's two.

The forward carries `origin=remote:<device id>` beside `fwd` and `fwd-from`, and its `fwd` is a digest of the answer's id, since an answer has no event id. The coordinator of the car is the device's main, so the sb server sends it the car notices by session id, and its reports reach the device as before. A device still gets one main: asking an ally run for a second one to act as integrator is refused as before (the case of 2026-11-10 that this closes).

**Brief and thread.** The run's role section comes from `prompts/ally-run.md`. The server's brief arrives as a separate message (who and at which level, what the sender may see of the workspace, the last handoff note for this device, the asks the run carries, the last six rows of the device's thread, and its tools; 4,000 characters at most). The **thread store** (`link/threads/<device id>.jsonl`, mode 600) keeps both directions, the last 20 messages per device, none older than 7 days, and is deleted with the device's roster entry. It holds peer text at rest.

</details>

#### Who the tower sends for

A device's answer never enters a tower run, so a tower that sends work to a device for a local session must make an ask or nobody here gets the answer. `tower_send` with `device` and `reply: true` and no `for` takes the requester itself: the one session that sent the run a `call_tower` expecting an answer (`reply=expected`, from the header the code wrote) among the events the run took, when it is a live main (since 0.58.2 of any workspace on this computer, not only this tower's; see below); the result says so ("The answer will come to <main> directly (the main that called you for this)").

<details>
<summary>Details</summary>

Two askers, an asker that is a chatter or is gone, a call that expected no answer, a boss event, and `reply: false` bind nothing; with `reply: true` the result then says that no session is bound (with `reply: false` it adds nothing) and the answer reaches an ally run, so the tower does not promise a relay it cannot make. `for` still wins; it names a main of the workspace, or a main of another workspace on this computer that sent this run a `call_tower` expecting an answer.

A requester or a `for` from another workspace is bound only by that call: the server reads the asker from the same events, checks it against the broker and Herdr's pane token (`sb_role=main`), and refuses `for` for a session outside this workspace that did not call this tower in this run (a main of this workspace needs no call). The requester is looked up by session id only, never by name. The ask is recorded under the tower's workspace for that session id, and the holder offers the answer to the session by id, so nothing in the delivery depends on the workspaces matching. The ask is single-use, 24 hours, bound to the device asked, and dropped with it when the device is revoked, as before.

</details>

#### Replies for a main

`caps` is a team-wide message each holder sends at each stream start, when its build changes, and hourly: the features it takes (`tower.awaitsReply`, `tower-reply`); one older than 2 hours counts as none. `tower_send` with `for` (above) sends a plain 4-field `tower` to a device whose `caps` lack `tower.awaitsReply`, and a `tower` with the ask id as its fifth field to one that has it; the tool's answer says which. A message that carries an ask id shows `asks=<id>` in its header, and the ally run answers it with `tower_send({ device, text, inReplyTo })`; an `inReplyTo` that is not one of its own asks is refused.

<details>
<summary>Details</summary>

A `tower_send` with `device` that leaves `reply` out binds the run's one requester, the main that called it expecting an answer, as `reply: true` with `for` does; `reply: false` is a pure notice, and its result says nobody gets the answer.

The answer goes as kind `tower-reply` to a device whose `caps` list it, else as a plain `tower` (also when the relay refuses the kind with `unknown-kind`; logged once per device and hour). The asking computer takes a `tower-reply` as a reply only for an open, unused ask from that device, closes the ask, and offers it over `straw-boss/link` to the main that asked, which holds it until idle and puts it into its session as a `straw-link` message with `triggerTurn` under the verified header plus `kind=link_reply` and `for=<tower>`, plus `wait=L<n>` when the ask was a link wait's: the reply closes that wait (0.81.7). That main then runs a remote turn at the replying device's level.

A live main that is busy keeps the offer (again every 30 s) until its ask expires (24 h). A main that has gone, or is no longer its tab's main, hands the reply to the [wait router](#waits-between-devices) as an answer to its ask, so another main of the workspace or the boss's list gets it; without a router (a computer whose server runs no tower) the old rule holds, an ally run after 5 minutes. Against an older build nothing is dropped: the ask comes back as a plain `tower` and gets an ally run.

**Receipts from an unattended box.** An ally run on a box that took a message with an ask and ended (done, crashed, timed out, quit) without answering it makes the box's server answer the ask with code text and the run's own `tower_done` note. A message with an ask that waits 10 minutes with no run started, or whose tower would not open, makes one `notice` per message and reason whose fourth field `ref` names the ask (to a build whose `caps` list `notice.ref`). On the asking computer such a notice reaches the main that asked as a code-written `kind=link_notice` line; the ask stays open.

**`boss_server` and the restart limit.** An ally run's `boss_server` is refused by its kind; for any run the server keeps the limit of one restart a minute itself, so two agents asking at once cannot both pass.

</details>

#### A controller's work ends with its dispatch

An ally run claimed at `dispatch` is quit by the watcher when its device has left the team or has fallen below `dispatch` (two ticks in a row, and only while the holder can read the team's roster), with the reason in the end notice. The mains an ally run opened at `dispatch` (the route keeps the run's level; a row without one counts as `dispatch`) are checked every 15 seconds by `revoke.ts` against the roster and the policy, and a main whose device is gone or below `dispatch` is asked to quit like `boss_close_main` does, asked again while it is busy, and let go with its route when it quits; the team's admins are told once that it still runs and once that it ended ([spec](specs/2026-11-05-link-shared-box.md)). A [worker](#a-worker-opened-for-the-device) is asked with `interrupt`, so a working one aborts its turn.

<details>
<summary>Details</summary>

**Crashes and limits** are the local run's (settles idle, 20 minutes, three failures in 10 minutes hold the service), per device.

**The wire.** `caps`, the 5-field `tower`, and `tower-reply` are in `src/link/kinds.ts` and `tests/link/vectors.json` (the Straw Link spec's **Message kinds** table has the rows); straw-relay carries the same two rows and a copy of the vectors, and is redeployed first.

</details>

### Headless runs

`towerRuns.headless: true` in `config.json` (off by default in 0.85.0; off is exactly 0.84.0) makes every tower run a `pi --mode rpc` child of the sb server, with no pane and no Herdr: event runs, boss conversations, head runs and ally runs (docs/specs/2026-11-23-lite-b2-d-e-f.md §4, docs/specs/2026-11-23-f-entry.md). Talking to a main in its own pane does not change.

**The start.** The server runs the `node` on its `PATH` with the real file behind `pi` (on Windows the npm shim's JS target, with no `cmd.exe`), or `towerRuns.pi` when set, in the workspace's checkout after `assertSettingsSafe`. The run's environment drops `STRAW_BOSS_*`, `HERDR_*`, `PI_SUBAGENT_*` and `PI_INTERCOM_SESSION_ID`, and adds a 32-hex `STRAW_BOSS_RUN_NONCE`. The claim carries the PID the server spawned and that nonce; any other claim is refused. stdout is RPC (split on LF only), stderr goes to `tower/<ws>/runs/<run8>.stderr` (256 KB, the last 20 runs or a day).

**Only the server writes a run's stdin**, and only `abort`, `extension_ui_response` and `get_state`. The boss's words reach the model as a `straw-tower` message through the run's extension, never as pi input, so a line that starts with `/` or `!` is text. A run's `select`, `confirm` or `input` waits for the boss in the viewer (`/yes N`, `/no N`, `/pick N`) and on this computer's page, which answers it with buttons and typed keys only (`door: page`); a paired device never gets it. A headless run's `link_request` and an ally run's gated call are the server's own dialogs there: the boss's yes, or the sender's device's yes for a `forward` request, is one Allow bound to the run, the call and what was approved. pi's project-trust question before a run claims is asked the same way, and a yes trusts the folder for that run only. A dialog nobody answers is cancelled after 60 seconds, or after 10 minutes while this computer has a page open, where Zen queues it as a card (an approval after 10 minutes either way), so an approval falls to no.

**Ends.** An exit without `tower_done` is `crashed` at once, with its events back and flagged. A run that has not polled for 30 seconds is killed: its process group, or `taskkill /pid <pid> /T /F` on Windows. A restart drains: no run starts, each live one gets up to 60 seconds to settle, then its stdin closes; events not taken stay queued, and a boss conversation resumes the same session at the boss's next word.

**The service and its viewer.** A service needs no tab: the head's forward, an ally wake and a controller's open make none. A session's `ensure-tower` (a promotion, a main's call, bare `/boss tower`) on an attended device asks for a viewer: one tab, typed into once with `exec node "<cli.mjs>" prompt …` (`; exit` on Windows), and only within the minute after the call made it and before the viewer's first poll (typegate.ts `onceGate`). When the viewer ends its pane closes, and the service goes on with no tab. The viewer also closes when nothing waits for the boss, by the rules of [When the pane closes](#when-the-pane-closes) (the boss's order of 2026-11-28; until 0.113.0 a viewer stayed until it ended): the record then says `stowed`, and such a viewer comes back as a fresh one, typed into once as above, when a card of the tower opens or before a run or an ally run starts, on an attended device only (towerstow.ts `reopenGate`). A viewer the boss ended himself, or a service that never had one, gets no tab, and a later plain `ensure-tower` makes none for a service that stands with no tab (since 0.116.3, towerstow.ts `viewerGate`; one came 0.2 s after an idle close and was closed again 35 s later): only the page's **Open viewer** does; a viewer that cannot be made again holds no run back (`tower-unstow-failed`), and the head's viewer and the last pane of a workspace stay.

**The viewer** is the tower prompt with the run's live text above its input: `│` for assistant text, `▸` and `✓`/`✗` for tools, `·` for the run's state, `?` for a dialog; every line is cleaned of escapes on the server and again in the viewer, and none is read as a card. A line typed alone may be `/stop` (the server writes `abort`; the boss's next line waits for the run's idle moment) or `@<workspace> <text>`: the boss's words straight to that tower, by id or exact label, a sub workspace to its parent; the head's queue and asks see none of it. A paste is never a command or an address. The head's viewer lists every run's dialog (its own first), and shows the addressed tower's run as `↳`, one `[label]` line per finished message, and `✓` or `✗` at its end; its card view reads the wait cards again whenever another tower's opens or closes. The boss's words typed in a viewer are queued with `door: viewer`, those from this computer's page with `door: page`.

**The head parks notices.** A head `tower_send` with `reply: false` and no `relay=boss` to a workspace with no service and no joined session opens nothing: it writes a quiet event to that workspace's queue (the same text replaces the last), the ask reads `parked` on the head page, and the next run there takes it. Quiet events alone wake no run and have no time limit.

**The page.** A tower's comms show the message its run writes now after the log's last entry, as plain text, on every device. Until a viewer runs, the Terminal tab says runs are headless and the comms show them, and **Open viewer** on the tower's page asks for one (`ensure-tower` with `view`, this computer's page only). This computer's page lists the run's dialogs above the composer, an approval marked as one. The head page's composer takes `@<workspace> <text>` as the viewer does (`@@` sends a literal `@`), and each ask card links to its tower's comms. Its target button, before `+`, picks a tower for every line on the page (the placeholder says so); a direct send stays on the head page with a note linking that tower's comms. Zen's run cards and target picker are in [Headless runs in Zen](#headless-runs-in-zen). An ally run is its tower's chip, with no pane row.

**Not yet, with the switch on:** `/to` and `/runs` are not built, a head viewer that closes ends the head as its tab did, and the Windows VM and the box have not run it.

## The doctor

When a tool an agent needs seems gone (`subagent`, `intercom`, `todo`, `MonitorCreate`), the doctor says which fault it is before anyone routes around it: **H1**, its package loaded nothing in this process (a `/reload` does not cure what a process keeps: hand over to a fresh session); **H2**, the package registered the tool and an extension's `setActiveTools` left it out (`/boss doctor fix` makes it active again); **H3**, pi has it active and the provider does not show it, which only a direct call of the tool tells. A **stale** load, a process that runs an older pi-herdr-agents or pi than the one installed, is reported beside them.

**What it reads.** Each role expects the tools of the packages the settings name: a main, a chatter, a train and an unjoined session the six `subagent*` tools, `intercom`, `todo` and `MonitorCreate`; a tower the last three (it runs no subagent); a child all of those plus `caller_ping` and `subagent_done`, minus what its launch denied (`PI_DENY_TOOLS`). A tool is missing when it is not registered, or registered `direct` and not active; a `deferred` tool is reachable without being active. pi-herdr-agents writes a load stamp at each load (`globalThis[Symbol.for("pi-herdr-agents/load-stamp")]`: its version, root and HEAD, the Maestro build, the time, a generation, and `failed` when the load threw), and the doctor compares it with the settings pin and the install's HEAD.

**In the session.** `sb_doctor` (joined sessions and towers, as the other net tools) and `/boss doctor` (every session in a pane that is no child) report the verdict, the missing tools with their state, the stamp, the pi versions and the model. At the first turn after each session start (startup, `/reload`, new, resume, fork) every session in a pane that is no child runs the same check once: when an expected tool is missing it shows a warning and adds one message to that turn, which says not to route around it with plain panes, and to run `sb_doctor` and hand over. A child gets no such message: its tools are its launch's choice (a role's tool list leaves out `intercom`, `todo` or `subagent`; an auto-exit launch has no `subagent_done`), its parent supervises it, and a child told to hand over stopped before its work (2026-11-26).

**The host.** The report names the subagent host: sb's (`active`, with the installed Maestro version and path), `stood down` (who registered `subagent`, and from where), `off`, or `failed to load`. Under sb's host a role expects the five tools from pi-straw-boss, not pi-herdr-agents' six. The doctor notes that steering and the sb server need pi-intercom, but dispatch does not.

**From a shell.** `cli.mjs doctor --session <id|prefix|pane> [--json]` checks another session, such as the one whose tools are gone. It cannot read that process, so it reads what it can: a fresh load of the same folder and settings by pi's own loader (in a child `node` without the session's Herdr, subagent and intercom variables), whose errors are pi's; the session file, for the expected tools the provider answered "No such tool available" after the pi process started; and the pane in Herdr, with its pi's start time against when pi-herdr-agents was installed. A tool the fresh load has and the session was refused is `H1-or-H3`: the fault is in that process, and `sb_doctor` inside it tells which. It exits 0 when healthy, and 1 on a fault or when it cannot look.

## Tools

Straw Boss gives agents a set of tools (`boss_*`, `tower_*`, `call_tower`, `board_*`) and gives the boss the `/boss` slash commands. Which session may call which tool depends on its role. The tables list who each tool is available to and what it does, then every `/boss` command.

<details>
<summary>Details</summary>

| Tool | Available to | What it does |
|---|---|---|
| `boss_promote` | chatters in a tab with no main or train | Become this tab's main agent; refused while the tab has a live main. `topic` (name, scope, repos) proposes its topic, which the tower records (see [A main's topic](#a-mains-topic)). |
| `boss_watch` | a tab's main and a train (not chatters, towers, a teammate's turn, or with tower runs off) | Have the sb server watch one unit of the net (`key`, `quiet`, `idle`, `until`, `stop`; no key lists the watches) and wake you when needed (`everyChange: true` includes progress): at most one a minute per watch, the newest state only, 12 an hour, after your turn while you work (see [Watches](#watches)). |
| `boss_pair` | a tab's main and a train (not chatters, towers, or a teammate's turn) | Pair a worker and a reviewer on review thread `T<n>` before dispatching them (`worker`, `reviewer`, `rounds` 1 to 3, default 3, and optionally the work `item`, a todo uid or `<session8>#<id>`); the main starts the worker first and launches the reviewer on the first `review` request (see [Review threads](#review-threads)). |
| `boss_open_main` | towers and project leads | A lead opens only coordinators for its project, with `request` or a held dispatch in `pool`. A tower can open a new tab in the tower's workspace with a new pi as its main agent and hand it a request no session owns, once per request (see [Opening a main](#opening-a-main)). With `role: "train"` it opens a train; with `role: "integrator"`, in a run of the sb server, it sends a car slip to the project's one integrator, opening it as the tower's own main when none runs. `topic` (name, scope, repos) is the new main's topic, which the tower records before the handoff (default: the label and the folder it opens in). |
| `boss_close_main` | towers only | Ask a main of this workspace (by intercom name or session id) to quit as `/boss close` does: one this tower opened, one that handed over once its successor is live, or one that sent its wrap milestone (`boss_wrap`) and has done nothing since (the mark goes with its next turn, a close of its own that failed, and a start that is not the same pi in its pane, such as `pi --session`), whoever opened it. With `pane`, close a dead agent pane (pi gone, a bare shell, no session), the pane alone (Herdr closes a tab it empties); with neither, list them. Refused for a main the boss opened that did not hand over, one in another workspace, one Herdr reports working, and one with a turn, a queued message, a dialog, a monitor, or a subagent running, and a standing main that did not hand over, which only the boss closes; and for a pane with a live pi, a tower's pane, another workspace's, or one being opened or revived (see [Closing an opened main](#closing-an-opened-main) and [Closing a main that handed over, and a dead agent pane](#closing-a-main-that-handed-over-and-a-dead-agent-pane)). |
| `boss_close_wrapped` | a standing main | Ask a main of this device, of any workspace, that sent its wrap milestone (`boss_wrap`) but is still open to quit, over the same close channel `boss_close_main` uses (boss 2026-12-02). Refused for a main that sent none, and while it has a turn, a queued message, a dialog, a monitor, or a subagent running. With `request: true` instead, only the project lead can ask a coordinator of the project to run `boss_wrap`. This request closes nothing. |
| `boss_revive_main` | pi towers and local tower runs (not ally runs or the head tower) | `list` the workspace's mains and trains that have a role record, with their state (`dead`, `quit`, `live`, `stale`, ...); `revive` one by session id, an id prefix of 8 or more, or name, with a one-line reason: the same session in a new tab, as itself. Refused for a chatter, a tower, a main opened for a teammate's device, a live session, a file that fails the checks, another workspace's session, a sender or workspace at its cap, an integrator while integration is off or its project has one, a death tried once, a session whose revive failed in the last 24 h, a main that handed over, and a third revive in 24 h (see [Reviving a dead main](#reviving-a-dead-main)). |
| `boss_handover` | a tab's main (refused for a chatter, a train, a tower, a main opened for a teammate's device, and in a teammate's turn) | Open its own successor for a session rotation: a new tab in its workspace, a pi under its name and kind whose first prompt names the `handoff` file and any todo list to import; one live successor at a time (see [A main's own handover](#a-mains-own-handover)). |
| `boss_rotate` | a tab's main (refused for a chatter, a train, a tower, a main opened for a teammate's device, and in a teammate's turn) | Schedule a fresh session in the same pi process and pane after the turn. Call with `reason` alone for ticket reminders, then add `brief {plan, next}` or an existing `handoff` file. Verified live work can follow; watches and unverified work block rotation. See [A main's own rotation](#a-mains-own-rotation) for eligibility, pickup and recovery. |
| `boss_wrap` | a tab's main of kind coordinator, integrator or releaser (refused for a standing main, a chatter, a train, a tower, a main opened for a teammate's device, or in a teammate's turn) | Wrap up a finished main (`summary`). At the user's request, `mode` can save or leave unfinished personal todos. For ordinary wrap, once every todo is completed or deleted and nothing of it runs, unclaimed pool posts with a future `until` appear in the summary, and the boss decides on the rest; otherwise auto mode or an unattended device approves, or sb asks in its pane; on approval, send the summary to the tower as a `milestone`, clear the board, and close as `/boss close` does (see [Wrapping up an idle main](#wrapping-up-an-idle-main)). |
| `tower_list` | towers only | Every workspace's tower or, without one, its mains or chatters: `reach`, state, head and self marks, and each tab's main and chatters by name (see [Talking between towers](#talking-between-towers)). |
| `tower_send` | towers only | One message to another tower (workspace id or exact label, default every other tower), under a header; with `device`, to the tower of a teammate's computer over Straw Link ([the link holder](#straw-link-towers-across-computers-the-link-holder)); a workspace without a tower is reached through its mains, else its chatters. `reply` says whether an answer is expected. In a head tower run it takes only `workspace` and `message` (it opens that workspace's tower), and in a workspace tower's run `head: true` with `inReplyTo` (an ask id) answers the head tower ([The head tower](#the-head-tower)). In a tower run, `for` (a live main of the workspace; with `device` and `reply`) sends the device's answer to that main (left out, the server takes the one main that called the tower for this; [Who the tower sends for](#ally-runs)), and in an ally run `inReplyTo` (an ask id) answers an ask for a main ([Ally runs](#ally-runs)). |

| `tower_reply` | tower runs only (not the head's) | Answer one local session (a main or a chatter) by intercom name or session id, under the tower's header. `reply` says whether you wait for an answer; `basis` names what a blocked `call_tower` is answered from in auto mode; `forward` sends a car slip ([Merge train](#merge-train)) or a route call's work ([A main's topic](#a-mains-topic)) as it came, stamped with its sender. |
| `tower_done` | tower runs only | End the run with a handoff note for the next one: one item per line, 1 to 1,200 characters. `wakeAfter` (5 to 240 minutes) asks for a follow-up run, local runs only. The run stays open while the boss is in it ([The boss in a run](#the-boss-in-a-run)). |
| `board_read` | towers, mains; chatters get section `towers` alone | The work board: `list` gives one line per main and counts, `query` filters those lines, and `detail` opens one main's checklist. Select a section with `only`: open link waits, `towers` (each tab's main and kind, this workspace's tower, the head tower, the other towers; `boss_status` before 0.83.0), section `logbook` (the milestones and heads-ups sb recorded for the tower), and a main's review threads; `thread` reads one thread's posts; `only: "waits"` returns section `waits` alone and `wait: "L<n>"` one wait, as JSON (see [The work board](#the-work-board)). |
| `boss_snooze` | joined sessions that are not towers (only a tab's main) | Snooze the stale reminder and, for the whole main, the long-run reminder: `why`, and `for` (`30m`) or `watch` (a `boss_watch` key, until its next change); `todo` snoozes one todo. It replaced `board_set` in 0.134.0; a main's board line is its todo list's. |
| `link_request` | every session on an attended computer where Straw Link is set up (decided at the session start), and a local tower run | Ask for a Straw Link action (create, invite, invite-unattended, join, trust, leave, remove, role, rotate) with a reason. The boss approves each one in a dialog showing the action, every argument, the reason, and this session; nothing runs unasked. Refused on an unattended device and in a remote turn. |
| `call_tower` | joined sessions and towers | Send a message to this workspace's tower, or another workspace's by id or exact label, under a header. Opens the tower tab when none runs. `why` (required in pi: `milestone`, `shared`, `blocked`, or `route` with `route`, the repository of work outside the main's topic) is written into the header. `reply` (default true) says whether the tower is expected to answer. `boss` (with `why: blocked`) is a decision only the boss can make, asked in a local main's pane (see [When a main calls the tower](#when-a-main-calls-the-tower)). sb records a `milestone` or `shared` call in the logbook and wakes the tower only as [The logbook](#the-logbook) says. |
| `boss_duty` | a tab's main (chatters, trains, towers, and subagents get a refusal or no tool) | Sets the main's kind: `coordinator`, `integrator`, `releaser`, or `standing`, with a one-line reason (at most 200 characters). Integration off leaves out `integrator` and `releaser`. On leaving the lead seat, `to` names one local coordinator to take the remaining work. A switch away from `integrator` is refused while `train` todos are unfinished; a Straw Link remote turn cannot switch duties. Writes the kind entry, rebriefs (one steer of the whole new role prompt; the system section stays), publishes `sb_duty`, and notes the tower's digest. |
| `boss_rename` | joined sessions, not towers | Sets the session's name (`pi.setSessionName`) to a short phrase for its current work, trimmed, at most 40 characters (16 fit a tab label). The net and the GUI show the session by its name, and a main agent labels its Herdr tab with it (cut at 16 characters as pi-auto-tab-name cuts it, so that extension, when loaded, takes the label as its own and keeps it through compactions as a chosen name). The main renames the tab itself because pi-auto-tab-name leaves alone a tab someone else labelled, such as a tab the boss named or a tower opened with a label; a chatter leaves its main's tab alone. A main agent's prompt has it call this when its work turns to another task. A tower has no such tool: the net recognises it by its name. A name that is the label of a tower's or a train's tab (the tower glyph, the head glyph, `train <MMDDx>`) is refused: that label is what proves the role after a restore. |
| `boss_broadcast` | joined sessions and towers | One message to every other session in a scope, under a header naming every recipient. `tab`, `workspace` and `towers` reach only sessions that joined the net (nearly every pi in Herdr, not sub workspace sessions; `towers` reaches a workspace without a tower through its mains, else its chatters); `all` reaches every pi session on the machine, joined or not (for notices such as going to sleep). Default `workspace`. Towers use `tower_send` for other towers. |
| `boss_server` | every joined session with a screen in Herdr | `status` of the sb server (also with it down), `logs`, or `restart` with a reason (see [The sb server](#the-sb-server)). Not in a remote turn. |
| `sb_doctor` | joined sessions and towers | This session's own tools and loads: the expected tools for its role, each registered and active or not, the pi-herdr-agents load stamp against the install, and the verdict (H1, H2, stale, healthy) with what to do; see [The doctor](#the-doctor). |
| `thread_post`, `thread_wait` | a child its main paired (active from its first run; taken out in any other child) | Post on the review thread (`to`, `tag` review, fix, done, blocked, or note, `text`, `refs`), and wait for the posts that name you or its close (see [Review threads](#review-threads)). |
| `tower_memory` | local tower runs only | Keep what outlives the run: a standing instruction or a decision as a verbatim quote of a boss message the run took (the server checks it), the same proof to retire one, and the tower's own waits (add, resolve, drop; a wait for the boss is a card with fields, see [Tower memory](#tower-memory)). Refused to an ally run. See [Tower memory](#tower-memory). |
| `boss_topic` | a tab's main (active for a main only) | Show its topic, reword its name or scope, or narrow its repos; a repo it lacks is refused with the `call_tower` arguments (`why: blocked`, no `route`) that ask the tower, which alone widens one (see [A main's topic](#a-mains-topic)). |
| `tower_topic` | towers and local tower runs (not ally runs or the head tower) | Record a main's topic for a main of its workspace (`main`, `name`, `scope`, `repos`, `removeRepos`, `why`): confirm a provisional one, reword it, or widen it when it routes the main new work or the main asks. `repos` replaces the whole list. List each entry you intend to drop in `removeRepos`; put annotations in `scope`. A repo name also matches the last path segment of its `origin` URL without `.git`, ignoring case; absolute paths are unchanged (see [A main's topic](#a-mains-topic)). |

| Command | Effect |
|---|---|
| `/boss` | Take over as this tab's main agent, even when it has one. |
| `/boss releaser` | Become the checkout's [releaser](#releaser) with integration enabled; does not replace an existing main or grant deployment authority. |
| `/sb-rotate retry` | When offered, verify the same pending attempt in the same runtime. See [A main's own rotation](#a-mains-own-rotation) for deferred retries and operator recovery. |
| `/boss status` | Show what `board_read` lists in section `towers`. |
| `/boss tower` | Open this workspace's tower if none runs, then focus its tab. |
| `/boss tower -w <workspace\|head> [--answers W3] <command\|message>` | Another workspace's tower, or the head: a write asks first and names it; see **Another tower, the head, and answering a wait**. |
| `/boss send <name\|key> [--after] <text>`, `/boss stop <name\|key>` | Write to a session as the boss, or press Esc in it; see **`/boss send` and `/boss stop`**. |
| `/boss answer`, `/boss answer <name\|key> [<choice number \| text> \| --cancel]` | List the dialogs other sessions wait on, or answer one through the page's route; a secret is listed and never answered; see **`/boss answer`**. |
| `/boss head [status\|retry\|parked\|deliver <id>\|drop <id>\|leave\|new\|close\|[--answers W3] <message>]` | Talk to the head tower from any pi session with a screen: a message posts as the boss's own, a bare `/boss head` makes the head workspace and focuses its tab, and `status`, `retry`, `parked`, `deliver`, `drop`, `leave`, `new`, and `close` mirror `/boss tower`'s ([The head tower](#the-head-tower)). |
| `/boss memory [-w workspace] [list\|confirm P1\|reject P1\|add standing\|decision <text>\|edit S1 <text>\|delete D1\|resolve W1 [outcome]]` | Read and change the tower's memory, and answer the tower's proposals; the GUI's Memory panel is the same operation. See [Tower memory](#tower-memory). |
| `/boss gui` | Open the whole net in the browser (any session; joins nothing). It asks the sb server, which starts if it is down, and prints the URL. `/boss gui stop` stops the GUI, from any session, and it stays stopped until the next `/boss gui` or `cli.mjs up` (`/boss close all` does not start it). `/boss gui rotate` (after a confirm) gives the GUI a new token and CSRF secret and unpairs every phone, Wi-Fi ones included; the Wi-Fi certificate stays. |
| `/boss gui lan`, `/boss gui lan off`, `/boss gui lan reset` | Reach the GUI from a phone on the same Wi-Fi, without Tailscale ([Wi-Fi access](#browser-view)). `lan` shows the risk and makes the computer's certificate on the first run (after you answer **y**), turns Wi-Fi access on, and opens a screen with the certificate steps and the pairing QR; you allow each new phone by typing the number it shows. `lan off` closes the listeners and forgets the wish; paired phones stay paired. `lan reset` asks whether to renew the certificate and keep the pairings, or make a new one and unpair every Wi-Fi device. |
| `/boss gui view`, `/boss gui view auto\|standard\|geek\|raven\|storybook` | Show or set the GUI's default view (`gui-view` over the control socket, kept in `gui-prefs.json`); a device on Auto follows it and a device that chose its own view keeps it. Zen is a mode that the page's header enters, and `zen` is refused. See **View: Auto, Standard, Geek, Raven Keep** in the browser view. Only this command sets it: no page, a paired phone's included. |
| `/boss server [stop\|restart [--downgrade] [reason]]` | Show the sb server and start it when it is down; stop it on purpose; restart it. See [The sb server](#the-sb-server). |
| `/boss close all` | Quit this base's tower, mains, and chatters and close it, or nothing. |
| `/boss close <name\|key>`, `/boss close all <workspace>` | Quit another unit, squad, or base after a confirm in pi, by posting `close/unit`, `close/tab`, or `close/all {workspace}` to the sb server's GUI (what the page's Quit posts). Boss-typed only: the command is refused in a tower run or an ally run, and no tool reaches it. |
| `/boss dismiss [all\|<name>]` | Hide finished subagents (`dismiss {all}` or `{key}`). |
| `/boss park [all]`, `/boss unpark [all]` | Park this main's running subagents (recorded, then cancelled; their worktrees and commits stay) or resume them, each told its monitors and loops are gone; `all`: every live main on this computer, each in its own process. See [Park and unpark](#park-and-unpark). |
| `/boss open base <dir> [label]`, `open chatter [dir]` (`open member` still works), `open main <dir> [prompt]` | The page's + Base, + Chatter, + Main (`open/base`, `open/member`, `open/main`, posted with a `deploy` id like the page's; `src/bosspaths.ts`). The folder resolves against the session's cwd; a chatter with no folder is `{workspace, tab}` of this session's tab, with one `{workspace, dir}`. While the open request is on its way the command polls `open/progress`; a `trust` in the progress is asked once per id and digest with the session's select and answered with `trust/answer {id, digest, choice, answerId}` (no pi screen: left to the GUI or the terminal). A failure words the `step` and `reason`; a silent server says the unit may still open. The prompt rides the same body the page sends, so the gate on a paired device's first message is the same (`open` route, `BOSS_LOCAL`); the remote composer's `/boss open <kind> <dir> <text>` is tested too, at any depth, because the new pane would run `<text>` from this computer (`localOnlyText` in `control.ts`). A failure names the step as the page does (Create the base, Open a tab, Split a pane, Start the agent, …), and a chatter with no folder is named by its base's label. The trust question's select ends with the open (its `signal`). |
| `/boss link [status]`, `link decide <id> approve\|refuse` | `link/state` read for the teams and `joinRequests`, and `link/decide` for the verdict. An id is the request's hash or a unique start of four or more characters. Approve asks in pi first: an attended request through a select of its word sets (`{id, pick}`; "none of these" is `{id, approve: false}`), an unattended one through a confirm (`{id, approve: true}`); refuse sends `{id, approve: false}` without asking. `link decide` is in `BOSS_LOCAL` because the route refuses a paired device (`REMOTE_LINK` is `state` and `confirm-answer` only); `link` and `open` are not. The word-set select and the unattended confirm are asked `hereOnly` (every choice, `hereOnlyOpts()` in `src/intercept.ts`): the ctx.ui wrap still relays a dialog opened while exactly one tool call runs, but a paired device sees it and cannot answer it. The confirms of the other `BOSS_LOCAL` commands (`gui rotate`, `gui unpair all`, `server stop` and `restart`) are `hereOnly` the same way, and each of these screens holds the pane's overlay mark meanwhile (`src/heremark.ts`), so the key pad of a paired device sends Escape only to it; `close` stays answerable from a paired device, as the page lets it close. |
| `/boss link confirms`, `link confirm <id> allow\|deny`, `link asks`, `link answer <id> <number \| text>`, `link invite show\|cancel <hash>`, `link join cancel`, `link leave <team> [--force]`, `link create <relay> <dir>`, `link join <invite \| @file>`, `link invite <team> [unattended <device id>]`, `link trust <device> <level>`, `link role <team> <device> admin\|member`, `link remove <team> <device>`, `link rotate <team>` | The Straw Link operations the page alone could do, posted to `link/confirm-answer`, `link/dialog-answer`, `link/invite-text`, `link/invite-cancel`, `link/join-cancel`, `link/leave`, `link/create`, `link/join-start`, `link/join-project`, `link/invite`, `link/trust`, `link/role`, `link/remove`, and `link/rotate`; the details, the `hereOnly` confirms, and how the relay token and an invite text stay off the transcript are under **In pi** in *Team settings in the GUI*. All of them are in `BOSS_LINK_LOCAL`. |
| `/boss link units [box]`, `link stop <box> <main \| handle start> [--interrupt] [reason]` | `link/state` read for the boxes' `units` and `mains`, and `link/unit-stop {team, device, handle, mode, reason}` for the stop, after a `hereOnly` confirm that names the box, the main, its dispatcher and the mode. The main is found by name (any case) or the start of its handle among the mains the box's freshest status row lists; a reason is at most 200 bytes. What a teammate wrote is shown with control and bidi characters as escapes. |
| `/boss gui devices`, `/boss gui unpair <id\|all>` | List the paired devices (`remote/devices`) and unpair one or all (`remote/unpair`, `remote/unpair-all`; all after a confirm); the address does not change. |
| `/boss server logs [n]` | The last `n` (at most 200) lines of the server's log, as `boss_server logs`. |
| `/boss doctor`, `/boss doctor fix` | The doctor's report for this session; `fix` makes the expected tools that are registered but inactive active again (H2); see [The doctor](#the-doctor). |

`/boss` and `boss_promote` are unavailable in a sub workspace.

</details>

### Closing a base

`/boss close all` (`POST close/all {by}`) checks only the invoking session’s base. The server checks for busy panes, then asks each bridge about turns, queued messages, open dialogs, and monitors. A refusal or no reply stops the close. Just before closing, the server surveys the base again; each session rechecks before it quits.

A session that is not in a base on the net closes nothing; an invoker still alive when the server does not answer is told to check what is still open.

## What it writes

Straw Boss keeps its state in files in the state directory, starting with the sb server's own files, and in Herdr tokens on panes, tabs, and workspaces. The list names each file or token and what writes it.

<details>
<summary>Details</summary>

- The sb server's files (`server.json`, `server.lock`, `start-error.json`, `server.log`, `server.sock`) in the state directory, or `servers/<hash>/` for another Herdr's slot, and its intercom identity `sb-server-<8 hex>` ([The sb server](#the-sb-server)).
- `tower-fallback.json` in the sb server's folder (the state directory, or `servers/<hash>/`): the fallback runs of the last 24 hours, by time and run id, while `towerFallback` is set ([The model breaker](#the-model-breaker)).
- Herdr pane token `sb_duty` (a main's kind: `coordinator`, `integrator`, `releaser`, or `standing`; `null` for every other role, cleared at shutdown), written with `sb_role` (`main`, `member` or `tower`; a tower tab is also marked right after it is created; a tab opened for a request is created with the environment variable `STRAW_BOSS_ROLE=main`, which makes its pi promote itself) and workspace token `tower` (the tower's intercom session id), both refreshed every 4 minutes with a 10 minute TTL, written again at once when a new Herdr server takes over (see [A new Herdr server](#sidebar-net-view)), and cleared at shutdown (a tower that quits then closes its own tab if it holds only that pane).
- Herdr pane tokens `sb_opened_by` (the sender's intercom session id, on a pane a tower opened for a request; `link:<device id>` for a teammate's device, and `integ:<project>` on the integrator a tower opened as its own main; refreshed by its main and cleared at shutdown, so the open limits count only live opened mains) and `sb_open_main` (a one-time mark the opener sets, consumed by the first pi that promotes itself from it).
- On a tower's standing pane, Herdr's `pane.report_agent` and `pane.release_agent` (source `straw-boss`, agent `tower`, idle, the state as the message, no resume command or session) while the tower prompt runs there, and that prompt's command typed into the pane's idle shell ([The standing pane](#the-standing-pane)).
- Pane tokens `sb_order` (a sort key), `sb_mark` (a role label) and, on subagents, `sb_indent` (a tree branch) and `sb_name` (the subagent's name), and on a train `sb_step` (its current step) next to `sb_role`, and the subagent ones on the panes of the subagents the session launched, with the same refresh, TTL and takeover rewrite; they feed the sidebar net view and the optional rows below (see [Sidebar net view](#sidebar-net-view)).
- `roles/<hash>.json` in the state directory, one record per tower, main, or train by pi session file: its role, pane, tab, and workspace, so a Herdr restore gives the role back; the record claims, and for a tower and a train the tab Herdr lists proves (see [A Herdr restore](#sidebar-net-view)).
- A pi session entry `straw-boss` (`tower`) so a tower resumed in its tower tab keeps its role, and `{ duty, dutyFrom, dutyWhy, dutyAt }` for each change of a main's kind (the last one wins at restore). Chatters write no entry for their role: every session joins at start, so entries saved by 0.4.0 (`asked`, `joined`) are ignored. The other entries carry `nudged`, a subagent run that was asked to report, or `closing`, `unclosed`, `resumed`, `continued` and `gaveUp` (a restored subagent run that was closed, found still open after all, handed to the launcher for resuming, told that its turn was cut, or given up on), and `seen` with `terminal` (the terminal a running child's pane was in) (see [Subagents a Herdr restore brought back plain](#subagents-a-herdr-restore-brought-back-plain)), and `workerRevive` (a subagent's death and each step of its revive: `reviving`, `revived`, `delivered`, `failed`, `skipped`; see [A subagent that dies is revived](#a-subagent-that-dies-is-revived)).
- `straw-boss-revive/` in a launcher's pi-herdr-agents artifacts folder (`artifacts/<session id>/`, beside the session file): the revive notice and the script of each subagent it revived ([A subagent that dies is revived](#a-subagent-that-dies-is-revived)).
- When a team is set up: the files under `<pi agent dir>/straw-boss/link/` and the intercom channel `straw-boss/link` (not owner-eligible), registered by the sb server and by every tower ([the link holder](#straw-link-towers-across-computers-the-link-holder)).
- The control channel `straw-boss/control` (not owner-eligible, so it has no owner): registered by every tower and by a main a tower opened, and used for the `close-main` ask and its answer ([Closing an opened main](#closing-an-opened-main)).
- Every message it sends through intercom (`boss_broadcast`, `call_tower`, `tower_send`, the nudge, the request handed to an opened main) has a message id with a nonce of the current process: pi-intercom refuses an id it saw from a session again with other content, and a restarted pi keeps its session id.
- One `events.subscribe` connection to Herdr's socket per joined session or tower, which carries no events of interest and is read only for its closing (see [A new Herdr server](#sidebar-net-view)).
- A tower keeps one more `events.subscribe` connection to watch the head workspace (`workspace.created`, `closed`, `moved`, `reordered`), whether or not it has a UI; it reconnects like the one above and closes with the session ([Talking between towers](#talking-between-towers)).
- A tower with a UI keeps one more `events.subscribe` connection for its dashboard (panes, tabs, and workspaces changing, see [Tower dashboard](#tower-dashboard)); it reconnects like the one above, and closes with the dashboard.
- While remote access is on, one `tailscale serve` entry (HTTPS 8443, proxying to the GUI server's remote listener), removed when it goes off or the server stops; `paired.json` (the identity the devices were paired under, whether remote is wanted on, and the paired devices as cookie hashes with name, paired, last-seen, and expiry times) is written at each change and deleted only when there is nothing to keep: no device and remote not wanted (the last unpair after remote off, or remote off with no device), or no remembered identity.

  Remote off alone keeps the devices; unpairing the last device while remote is wanted keeps the wish; a different Tailscale identity turning remote on drops the devices; a stop, a takeover, a `/reload`, and the end of the session never touch it; an expired device is dropped when it is next used or when the file is read.
- While Wi-Fi access is wanted or was used: `lan.json` (the wish, the port, the SHA-256 of the GUI token the devices were allowed under, and the allowed devices as cookie hashes with a name and times; mode 600; removed only when it holds no device, Wi-Fi access is not wanted, and the port is the default `8445`), `lan-ca.json` (the certificate and its private key, mode 600, owner-only, kept out of Time Machine on macOS; replaced by `lan reset`, never made by a resume), and `lan-ca-files/` (the public `.mobileconfig` and `.crt`, written on demand and removed with the certificate) in the primary slot's state directory; `lan-*` lines in `server.log` that never hold a code, cookie, token, or key.

  On Windows the two secret files sit under the folder's owner-and-SYSTEM ACL and `lan-ca.json` is on the read-back list. A secondary slot writes none of them.
- One intercom extension channel per tab, `straw-boss/tab/<hex of the tab id>`, registered by every joined session and tower; the channel's owner (the first to join) only records the main, and it is not the main by that. Tab ids over 24 characters are refused.
- `trust/<uuid>.json`, `<uuid>.answer.json`, and `<uuid>.result.json` in the state directory (a 700 directory, files 600, each written by rename): the project trust question of a pi that has not joined the net yet, the server's answer, and which side answered ([Project trust](#browser-view)). The asking pi removes its request and answer when it is decided or when it ends; the server removes a request whose process is gone, results after 2 minutes, and anything left half-written. `gui.json` carries `trust: 1`: the sb server reads them.
- The dialog channel `straw-boss/gui/<sha256 prefix of the server's session id>`: registered owner-eligible only by the sb server (its intercom id is `gui.json`'s `ownerSession`), and joined by every session (subagents included) while `gui.json` names a server whose process is alive; each session checks `gui.json` once every 2 s from its start. Besides dialogs it carries the session's document list (pi-herdr-doc-review's ids, paths, display names, reasons, revisions; the bridge asks the owner for the list again when it starts, so a session that reloads lists what is open) and form answers addressed to one document and once per answer id, and the key pad's editor check: the server asks a session's bridge what Enter would submit, and the bridge answers with a class (empty, text, another slash or `!` command, or unknown) and at most the name of a command that ends or replaces the session, never the draft, and only to the server `gui.json` names now whose process is alive. The server binds a bridge to the unit on the pane where intercom places the bridge's session at that reading, with the unit's session file the bridge names; the pane id the bridge names (its `HERDR_PANE_ID` from its start, which Herdr changes when it moves the pane) is not used, so a moved session stays reachable.

The tower tab is labelled with the radio tower glyph (U+F043B) alone and its Herdr agent is named `tower-<workspace id>` in lowercase (Herdr agent names are unique per server).

</details>

## From a shell

Read-only discovery works from any shell in a Herdr pane:

```bash
herdr workspace get "$HERDR_WORKSPACE_ID" | jq -r '.result.workspace.tokens.tower'
herdr pane list --workspace "$HERDR_WORKSPACE_ID" | jq -r '.result.panes[] | select(.tokens.sb_role) | [.pane_id, .tokens.sb_role] | @tsv'
node ~/.pi/agent/npm/node_modules/pi-intercom/cli.mjs ask --to "$TOWER_SESSION_ID" --text "<message>"
```

Opening a missing tower needs a pi session.

## Windows

Windows support is experimental. Herdr's API there is a named pipe, and the file at the socket path (`%APPDATA%\herdr\herdr.sock` by default) is only a marker holding the server's pid and start time. Every client in this package (the extension, its watches, the sidebar plugin) connects to `\\.\pipe\` followed by the socket path, as Herdr's own CLI does. The socket path is found as Herdr finds it: `HERDR_SOCKET_PATH`, else the socket of the `HERDR_SESSION` session, else the default one in Herdr's config directory (`XDG_CONFIG_HOME`, else `%APPDATA%`).

<details>
<summary>Details</summary>

The sb server's control socket is a named pipe too. Pipe names are one namespace for every account on the machine, and the 700 directory that guards a Unix socket has no part in it, so the server names its pipe at random when it starts (`\\.\pipe\sb-<16 hex>`) and records the name in `server.json`, in your profile, where sessions read it. Another account cannot learn the name before the pipe exists, but the name can be listed once it does, and a server that ends leaves a name free for anyone to take.

So the pipe, like the Unix socket, uses a handshake (`src/server/socket.ts`, control protocol 2): the server draws a new 32-byte secret at start and writes it into `server.json` (mode 600), and the secret never crosses the pipe. A client opens with `hello` and a fresh nonce; the server answers its own nonce and `HMAC(secret, "sb-control server" + both nonces)`; the client checks that, and only then sends its own proof (`"sb-control client"`, the same nonces) together with the request, and the server acts only once that proof checks.

Something that squats a dead server's name learns nothing it can reuse (it sees a nonce and cannot make the proof) and never gets the request; a peer that never answers costs the hello's 5 s, not the whole wait. This stops a squatter of a name whose server is gone; it does not stop a process that sits between a client and a server that runs and relays both ways. A failure after the request was written (the server closed the connection or did not answer in time) is "the request may still be carried out": the client does not send it again.

After an update the processes still running keep the protocol they started with: a session of the new package ends an sb server of protocol 1 (its `server.json` has no `proto`) by SIGTERM, once its start time says it is that process, under the server lock, and starts a new one: the first session after the update restarts the sb server. An older server that already speaks protocol 2 and answers is upgraded gracefully (restart request), never signalled.

One rule holds for every way a server is started (`ensure`, a session's look, `/boss server`, `up`, a tower's ask, `restart`, and `serve`) and for every `stopped` mark (`stop`): while `server.json` names a process that runs and did not answer hello, no server is started and nothing is marked stopped, unless this package signalled that process and saw it leave (`launch` and the `stopped` mark check it themselves, whatever the caller saw before).

Such a server is told as left alone, `status` shows it as not reachable, and `restart`, `stop`, `up`, and a tower's ask fail with a message that names the command that ends it (`taskkill /F /PID n` on Windows, which needs `/F` for a process with no window; `kill n` elsewhere, and `kill -9 n` if a stuck loop leaves it running). The rule covers a server that is only slow or stuck as well (on Windows a hello that timed out waits for the start time too, so a stuck server whose time is not cached yet is held, not joined by a second one), and a process whose start time was read and is not the record's (a pid reused since) is not the server.

A background check that finds the sb server slow gives the pane one short warning. If the same pid still does not answer after three minutes, the next failed check gives the full remedy once. `/boss server` shows the full diagnosis immediately.
The footer counts failed checks for each open problem and shows when the first one failed, for example `sb: server slow ×12 since 00:02`. A session list timeout, a disconnected intercom and an unanswered Herdr workspace list each get their own first warning. When a check succeeds, the pane reports recovery once and removes that problem from the footer. A problem that comes back within ten minutes of its recovery is the same flapping problem: it shows only in the footer, and speaks again (with its remedy) once it has lasted three minutes; its recovery is then reported once. The counts belong to this pi session; a reload starts fresh.

On Windows a held verdict that rests on a time cached from before is read again first, so a pid reused since is not held and its number is not named. On Windows the start time comes from a PowerShell call that takes 3.5 to 5 s and more under load: the first look of a server that refused the handshake waits up to 3 s for it, and a time not read in that wait leaves the server alone, with `status` saying the start time could not be read and that the next look reads it again by itself (the read goes on in the background, and at most one runs at a time, so a session's look every 2 s does not start a PowerShell each time).

Just before the signal a time cached from before the call is forgotten and read again, and that read is waited for as long as a read takes (15 s, or the time the caller has left); a time that the same call read is used as it is. If the read does not come in that time, or is not the record's, nothing is signalled, nothing is started, and nothing is marked stopped; a look a little later finds the time read and ends the server then. Nothing a peer says before it has proved the secret is shown in an error.

Relaying needs the user's own account (a second instance of the live pipe, or replacing the socket inside the 700 directory). A session of the older package (reload pi with `/reload`) is told the mismatch by a newer server. A pipe ends with its server, so there is no file to remove.

A process's start time has no Node API and Windows has no `ps`, so there it is read through PowerShell's CIM query (`powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; (Get-CimInstance Win32_Process -Filter 'ProcessId=<pid>').CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [cultureinfo]::InvariantCulture)"`, hidden, 15 s limit), which answers without elevation for a service or an elevated process too, where `Get-Process` would not. One call takes 3.5 to 4 s on a Windows 11 ARM VM, more under load, so nothing waits on it: a pi reads its own start time in the background when its session starts, retrying after 1, 2, 4, 8, and 15 s while it fails, and keeps it for its life; another process's is cached by PID for ten minutes, forgotten when that PID is seen dead, and a failed read is asked again after 5 s, then 10, 20, 40, and at most 60 s.

Until the first answer the start time is unknown, which counts as "cannot be told" (the record stands). A record written before the own start time is known (`gui.json`, `remote.json`, the link holder's `holder.json`) is written again when it arrives; the "could not record its own start time" warning comes only when the reads give up or that write fails. With start times, a survivor adopts a GUI whose owner died, as on macOS, and the link holder's record and lock are no longer taken for a PID another process reused. Both sides of a comparison read through the same function, so the ISO text only has to be stable. The detached `node` that balances panes is started with `windowsHide`, so no console window appears.

The sidebar plugin declares `windows`. Windows has no bash, so its startup hook and action each have a Windows twin that runs `node` (which Herdr finds on `PATH`) instead of `run.sh`, and since an action id is unique across platforms, the Windows action is `wayne930242.straw-boss.net-windows`. Herdr's plugin support on Windows is itself a preview.

The project-trust relay ([Project trust](#browser-view)) needs pi's agent folder inside your user profile. The relay's files in `<state>/trust/` are trusted only when the folder is a real directory of this user, and Windows has no user ids to tell that by, so the folder must lie under `%USERPROFILE%` (the home directory Node reports, compared after expanding 8.3 short names), whose folders are private to the user. With `PI_CODING_AGENT_DIR` pointing elsewhere (another drive, a shared folder), the pi answers `undecided` and asks in its terminal as before, and the GUI never sees the question; `src/trust/files.ts` (`ensureDir`) is the check.

The tower prompt is typed as `node "<cli.mjs>" prompt …`, which cmd and PowerShell take as they take `sh`, and it talks to the server's named pipe through the same client as `status` (the record is read once the owner of the state folder is judged). Its exit keys are Node's: Ctrl+D and Ctrl+C in raw mode. Not run on Windows.

Closing a pane after pi quits (a tower's quit, `/boss close`) waits for pi's exit in a `node` process rather than `sh`, so it works without a POSIX shell.

Wi-Fi access ([Browser view](#browser-view)) works on Windows with these differences. Windows Defender Firewall blocks unsolicited inbound connections unless a rule allows them, and an enabled block rule that matches wins over any allow rule. The first listen on a private address normally asks "Windows Defender Firewall has blocked some features of Node.js"; cancelling that prompt adds block rules for `node.exe`, and allowing it needs an administrator. The server makes no firewall rule itself.

In one PowerShell start, without elevation, it reads the category of each served network, whether the firewall is on for it, and every enabled inbound rule that could match (by program, port, address, and interface type), and then says what to do, in this order: the block rules that apply, with a `Disable-NetFirewallRule -Name '…'` command for an elevated PowerShell (a rule name with a wildcard, a control character, or an invisible character is left out of the command and named, with the wf.msc steps instead); no allow rule, with a `New-NetFirewallRule` command for TCP on the port, `LocalSubnet`, Private profile; a network Windows calls Public, with where to set it to Private.

A read that fails says the state is unknown and gives both commands. The read runs in the background after the listeners are up and never holds the GUI. The computer's name is its Windows name lowercased plus `.local`; the address in the QR works when the phone cannot resolve it. Hyper-V and WSL adapters are served (local VMs only); VPN adapters with an all-zero hardware address, such as WireGuard, are not. Which corporate VPN adapters are served is recorded in the release notes.

As a client, a Windows browser installs the certificate in Current User, Trusted Root Certification Authorities, and compares the one Security Warning's SHA-1 thumbprint with the one the tile shows (a second warning means choose No and remove the first in certmgr.msc).

The worktree reaper stays macOS and Linux only. It closes a pane only when the pane's shell runs nothing in its foreground, and on Windows Herdr's `pane process-info` reports the shell alone unless an agent runs under it, so a pane running a build, a server, or an editor would look idle and be closed. Removing a checkout also needs each process's working directory, which `lsof` and `/proc` give and Node cannot read on Windows without native code.

`tests/platform.test.ts` checks these on every platform, and the `Windows` workflow runs it on a Windows runner against real named pipes, after loading every module a session and the sidebar plugin load. Herdr itself does not run in CI, so pi starting inside Herdr on Windows is checked by hand.

</details>

## Development

`npm run check` type-checks the extension and the page, and `npm test` runs the suite. The page is vanilla TypeScript in `gui/`, built by Vite into `dist/gui`; the sidebar plugin is plain JavaScript in `herdr-plugin/`; prompts are plain markdown in `prompts/`.

```bash
npm install
npm run check      # tsc --noEmit for the extension and for the page
npm run gui:build  # builds the page into dist/gui (npm test and npm pack do this first)
npm run build:server # bundles the sb server into dist/server (npm pack does this; the build fails on a value import of pi's packages)
npm run server -- status # runs src/server/cli.ts from the checkout through tsx
npm test           # node --test, against a fake Herdr and a fake intercom broker, in a temp home of its own per test process (tests/setup.ts)
npm run test:one -- tests/x.test.ts # one file, isolated the same way
npm run gui:dev    # the page with hot reload against a demo net; see below
```

<details>
<summary>Details</summary>

The dashboard has its own file (`src/dashboard.ts`) and its rendering is a pure function of a snapshot, so tests drive it without a terminal. What it shows without drawing (the marks, the rows, and the subagent reading) is in `src/netdata.ts`, which reaches no value import of pi-tui, typebox, or pi-coding-agent so the server can load it; `tests/pure-imports.test.ts` walks the import graph and fails on one. The browser view's data and server (`src/net.ts`, `src/gui.ts`) are apart from the coordination code; `buildNet` turns sessions, panes, and workspaces into the JSON snapshot as a pure function (and fills the registry of readable session files), and `collectNet` reads Herdr and intercom and reuses the subagent linking of `src/netdata.ts`. The session reader (`src/history.ts`), the entry-to-item mapping (`src/items.ts`), and the stream and API glue (`src/watch.ts`) are tested against fixture files.

The page is vanilla TypeScript in `gui/`, built by Vite (a development dependency only) into `dist/gui`, which ships in the npm package; `dist/` is not committed. The page diffs the DOM by element id, animates with CSS on `transform` and `opacity` (the map's packets are `transform` keyframes along each wire's route, `routePackets` in `gui/headband.ts`; `gui/calm.ts` rests the endless ones), and its reconnect logic (`gui/stream.ts`) is tested with a fake stream and a fake clock. The map's chunk holds the map, the header, the router, and the alert spotting (`gui/alerts.ts`). The page's messages are Paraglide's (`gui/messages/<locale>.json`, compiled by `npm run gui:i18n` into the ignored `gui/paraglide/`, which `check`, `gui:build`, `gui:dev`, and `gui:demo` run first).

A page file imports its `m` from `gui/sentences.ts`, never from Paraglide: the compile step is followed by `scripts/gui-sentences.mjs`, which writes `gui/paraglide/said/` (one module per message, so tree shaking is unchanged), and a message that a theme's sentence pack (`gui/themes/<view>/sentences.ts`) names is said in the pack's words while that theme is shown (Raven Keep's zh-TW pack says 管家 and 鴉閣 where Standard says 塔台 and 主塔台, and 血僕 for a main and 眷屬 for agents in general where Standard says 主智慧體 and 智慧體; `tests/raven-words.test.ts`). A new message in a theme's pack needs no other step: the next `gui:i18n` (a running `gui:dev` is restarted) wraps it.

The focus views (`gui/views.ts` coordinates `gui/workspace.ts`, `gui/session.ts`, and `gui/dossier.ts`), the comms log with the markdown renderer (`gui/chat.ts`, `gui/markdown.ts`), and the overlay layer's DOM and tiles (`gui/layer.ts`) load on first use. The overlay rules (`gui/overlay.ts` for the dialog stack, `createTiles` in `gui/layer.ts`) are pure and tested without a browser (`tests/overlay.test.ts`); phase 2 and 3 dialogs (ask_user, robot_hand, secret_drop) and show_doc documents (`gui/doc.ts`, its rules tested in `tests/doc-page.test.ts`) plug into the same stack and tiles. Size budgets are checked by `tests/imports.test.ts`: the map's chunk ≤ 15 KB (6 KB gzipped), the lazy chunks together ≤ 35 KB (12 KB), the stylesheet ≤ 22.1 KB (6.1 KB).

The sidebar plugin is plain JavaScript in `herdr-plugin/` and imports nothing from `src/`, so the folder works wherever Herdr links or installs it. `tests/netview.test.ts` drives it against a fake Herdr that keeps tokens and the one active view, and against a real Unix socket. The reaper plugin in `herdr-reaper/` is built the same way: its decisions (`decide.mjs`) are pure functions, its runs (`sweep.mjs`) take Herdr, git, the state store and the clock as arguments, and `tests/reaper.test.ts` runs them against fakes.

`npm run gui:dev` serves the page on a local port with hot reload, fed by a demo net with invented names that changes state every few seconds. The demo includes a session with every kind of chat entry (open any unit), and the fixture's toolbar (bottom left) has **drop stream**, **go silent** (no messages, no error: the 45 s stall monitor), **restore**, to review the disconnected page, and **doc arrives**, which has billing-main show one more document: on its comms it opens as a tile, elsewhere its badge counts up. billing-main lists a markdown plan and an HTML review whose form posts nowhere in the demo.

To point the dev page at a live stream instead, run `/boss gui` and start the dev server with its URL: `GUI_LIVE=http://127.0.0.1:<port>/<token>/ npm run gui:dev`.

To check a checkout in real pi while your own sb server runs (one per state directory), start a scratch pi with `--no-extensions`, `-e` for pi-intercom and your provider, and `-e` for a two-line wrapper that calls this checkout's `createStrawBoss({ stateDir: "<scratch dir>", openUrl: async () => {} })`, with `PI_CODING_AGENT_DIR` and `HOME` pointing at scratch folders and a scratch Herdr. Its `/boss gui` then starts a second sb server from the checkout, recorded in the scratch directory, and opens no browser.

Prompts are plain markdown in `prompts/`, read at session start, so an edit applies after `/reload`.

</details>

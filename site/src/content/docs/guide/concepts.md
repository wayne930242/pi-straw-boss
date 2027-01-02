---
title: Concepts
description: Chatters, main agents, towers, the head tower, every kind of agent and run, and how they talk.
---

pi-straw-boss gives the agents you run across Herdr tabs a light chain of command.
Joining is automatic; the chain of command is earned.

![Herdr with pi-straw-boss: the sidebar's net view of every workspace, tower, main agent, and subagent, beside a main agent at work](/pi-straw-boss/docs/img/herdr-window.png)

## Who is who

```mermaid
flowchart TD
  you(["You"]) -->|"/boss head"| head["Head tower<br/>1 per computer"]
  head -->|tower_send| tower["Tower<br/>1 per workspace"]
  tower -->|boss_open_main| main["Main agent<br/>1 per tab"]
  tower -->|boss_open_main| train["Train"]
  chatter["Chatter"] -.->|boss_promote| main
  main -->|call_tower| tower
  main -->|subagent| sub["Subagents<br/>kinds in the table below"]
```

| Role | Who | What it does |
| --- | --- | --- |
| **Chatter** | Every pi in a Herdr tab, from its start | Works on its own. With a main in the tab, it tells the main before it dispatches subagents. |
| **Main agent** | One per tab: the chatter that promotes first, or you with `/boss` | Plans, dispatches workers, checks their results, and asks you before it merges or deploys. |
| **Tower** | One per workspace, in its own tab pinned first | Coordinates the mains of its workspace and the other towers, and opens a tab with a new main for work no session owns. It never asks you. |
| **Head tower** | One per computer, belonging to no project | Takes your instructions and hands each to the tower of the workspace that owns it. See [The head tower](/pi-straw-boss/docs/guide/head-tower/). |
| **Train** | One per merge train, named `train <MMDDx>`, opened by the tower | Merges a batch of reviewed branches and ends. See [Merge train](/pi-straw-boss/docs/guide/merge-train/). |
| **Subagent** | Launched with Straw Boss's `subagent` tool, or a session in a Herdr worktree workspace | Never joins the net. The launcher speaks for it and every view lists it under the launcher. If a worker disappears before reporting, the launcher gets one failed result and decides whether to use `subagent_resume`. [Automatic revival was for the retired host only](/pi-straw-boss/docs/reference/how-it-works/orphaned-subagents/#a-subagent-that-dies-is-revived). |

The `/boss` commands and tools that move between these roles are in [Commands](/pi-straw-boss/docs/reference/commands/).

### Promotion

- An agent whose work grows (several steps, dispatching workers, more than one app) calls `boss_promote`.
- A chatter that dispatches a subagent is promoted first, automatically, and so is one whose first todo is created (by `todo` or a `flow` expansion).
- A chatter gets none of the reminders meant for a main (the idle nudge, owed replies, stale and capacity notices).
- A tab has one main. Nobody takes it over except you, with `/boss`.
- A main never demotes. When its session ends, the tab has no main until a chatter promotes.

### Choosing a model for a new main

To have a new main review your work on a particular model, give `boss_fork` the full ID, for example `model: "openai-codex/gpt-6.3-astra"`.
The tower passes that same ID to `boss_open_main`, even on a retry.
Both tools check the authenticated models available to them and suggest close matches if the ID is unknown.
Only an open without a model uses pi’s default.

### The todos moved but no tab opened

In the source tab or its successor, check `boss_fork {"fork":"<id>"}` with the full session id from the original result.
This sends nothing to the tower.
If the request stalls, wait for the tower to recover, then run the exact retry call shown in the result once.
If the result says `ambiguous`, check the original session and pane with the tower first.
`opened` still leaves the import to the new main; `imported` lists its new todo numbers.
Do not start the moved work in the source tab.

### Rotating a main's session

`boss_rotate` gives the main a fresh session without leaving its pi process, pane or tab.
The name, kind and topic stay; use `boss_handover` instead if the successor should open in a separate tab.
An ordinary `/new`, `/resume` or `/fork` does not hand the new session control of running work.

1. Call with just `reason` to see any unfinished tickets that need a tracker handoff.
2. Call again with `reason` and `brief`: put the agreed plan and limits in `plan`, and one next step with its todo number in `next`. Leave details, checks and evidence on the todo. If a handoff file already exists, pass `handoff` instead of `brief`.
3. End the turn. The successor checks its role, receipts, todos and live work before directing anything. If the live transfer restored the todos, do not import them again.

Verified subagents with results still pending, monitors and loops can follow when their owners confirm the transfer.
A `boss_watch` watch, an open dialog, queued messages, parked work or an open train step can still block rotation.
See [A main's own rotation](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#a-mains-own-rotation) for the full eligibility rules.

If pickup has not completed, do not rerun work or launch replacement workers.
sb holds child results during a verified transfer and gives held user input priority over work queued by a wake.
Use `/sb-rotate retry` only when sb offers it for the same attempt in the same pi runtime; a retry during streaming waits for the turn to settle.
Do not exit pi to fix a pending transfer: reloading or losing the runtime leaves only recovery records, not a live retry.
Keep both session files, check `MonitorList`, `LoopList` and the live workers, and ask the tower for operator recovery before directing work or resubmitting unsent input.

### Continuing in a new pi process

If the main needs to release memory, `boss_rotate` and `/reload` both keep the old process. Update the todos, call `boss_handover` with `reason` alone, write the handoff, then call `boss_handover` with `handoff` and `reason`. The successor starts in a new pi process and tab.

By default, sb suggests this at a break after 8 hours with at least 700 MB in use, or at 1,024 MB regardless of age. If no break comes for two hours, the reminder accompanies the next local run. It never forces a change. A whole-main `boss_snooze` delays it. To change the thresholds or turn it off, see `longRun` in [A main's own handover](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#a-mains-own-handover).

### Handing off a tracker ticket

Keep the ticket ID in the todo’s `metadata.ticket` field. You can change the subject without breaking the link.
Before writing its handoff file, the main calls `boss_handover` or `boss_rotate` with just `reason`. For a fork, `boss_fork` checks only the todos it moved.
When `team_work` is registered, all three remind the outgoing main to call `team_work handoff` for unfinished tickets; mentioning a ticket in a note doesn't make it part of the handoff.
The tracker gets a comment only if you confirm it in `team_work`.
The reminder does not post anything, and a pi handoff file does not replace the tracker comment.

A successor can read the last handoff and check whether its branch head and reviewed commit still match the remote with the read-only `team_work {"action":"pickup","ticket":"APP-42"}`.
`pickup` does not claim the ticket; use `start` when an unclaimed ticket needs a new claim, not to recover an existing one.
Neither the comment nor a relayed test result replaces the ledger's witnessed command runs.

### When the tower opens

A tower opens in its own tab when agents start to collide:

- a chatter dispatches a subagent, or an agent promotes itself;
- a workspace has two joined sessions while another workspace already has a tower;
- you type `/boss tower`.

Mains and the tower go together: a tower that opens promotes each tab's earliest chatter, and a tower that quits turns every main back into a chatter (their subagents stay).

## Kinds

A main and a subagent each have a **kind**, shown as a word beside the name and as the unit's icon in the [browser view](/pi-straw-boss/docs/guide/browser-view/) and the Herdr sidebar.
[Icons](/pi-straw-boss/docs/guide/icons/) draws every icon and lists the sidebar's glyphs.

### Kinds of main

A main sets its kind with `boss_duty`.

| Kind | For | Icon |
| --- | --- | --- |
| `coordinator` (default) | Plans and dispatches work | Ship's wheel |
| `integrator` | One project's [merge trains](/pi-straw-boss/docs/guide/merge-train/) | Two arrows joining |
| `releaser` | One project's [customer deployments](/pi-straw-boss/docs/guide/releaser/) after integration | Rocket |
| `standing` | One system or machine, with no end; one per project may also be its lead and coordinate its mains | Lighthouse |
| *train* (a role, not a `boss_duty` kind) | One merge train | Locomotive |

The GUI shows `standing` as **on watch** (zh-TW 值守); this page keeps the code's word.

A [project lead](/pi-straw-boss/docs/guide/project-lead/) is a standing main that coordinates work across the project and checks which mains are ready to wrap up.
Each main still accepts and checks its own work, whether or not the project has a lead.

### Kinds of subagent

Straw Boss reads the kind from the name of the role the subagent was launched with.
Straw Boss ships the roles below; each role definition describes what it does.

| Kind | Role names | Typical job | Icon |
| --- | --- | --- | --- |
| `worker` | `worker` | Implements a task | Wrench |
| `worker` | `isolated` | Works without skills or user-wide AGENTS.md; keeps project instructions | Wrench |
| `worker` | `designer` | Draws frames for the person to approve before implementation | Wrench |
| `worker` | `writer` | Drafts and revises prose without running builds or tests | Wrench |
| `scout` | `scout` | Investigates and reports | Binoculars |
| `planner` | `planner` | Plans and designs | Pencil and ruler |
| `reviewer` | `reader` | Reads a draft with fresh eyes, reports confusing passages, and never edits | Magnifier |
| `reviewer` | `reviewer`, `media-tester`, `visual-tester`, `adversarial-reviewer` | Reviews a change or checks a screen | Magnifier |

Any other role name stays a plain subagent.

The host allows a launch without a todo, such as an exploratory scout.
For work on the main's checklist, pass the todo as `item`; see [Delegating a check](/pi-straw-boss/docs/guide/quick-start/#delegating-a-check).
There is no worker count limit. On an attended computer, a worker may queue at red; a writer queues only while a memory reading still prevents the device from leaving red. An unattended computer checks `capacity.budget` instead; a writer costs 0.25 points. Scouts, planners, and reviewers are never held.

### Watching with boss_watch

A main or a train asks the sb server to watch one unit of the net with `boss_watch`: a main with its monitors and todos, a train, another subagent, or a teammate device's `link:` key.
On a box's `link:<short>` watch, `activeMinutesAgo` tells you how many minutes ago a main last acted. An unchanged board line can be hours old while that main is working. Boxes that don't report activity omit the field.
The server wakes the main for a block or question, a stall, idle, offline, disappearance, completion or failure, a monitor that failed, the end of a link wait, a stopped or failed train, or expiry.
The next wake and the watch list include recent progress, such as completed todos, passing train steps, and a monitor that ended well while the unit works on.
A unit that goes idle again with its todos and train unchanged, and nothing under it ended, wakes nobody a second time. A unit that shows no todos and no train wakes at each idle.
Set `everyChange: true` to wake on progress too.

- `key`: the unit's session id or its key in the net;
- `quiet` and `idle` (`30m`, `2h`; at least `1m`): when a stall or an idle spell matters;
- `until`: how long the watch lasts (`48h` by default for a standing main, `6h` otherwise; maximum `48h`); `stop: true` ends it, and no key lists your watches.

Each watch sends at most one message a minute, the newest state only, and a session gets at most 12 an hour; while the main works, the message waits for the end of its turn.
The watches live in the sb server, so they survive a `/reload` and a server restart.
`boss_watch` needs tower runs on (`towerRuns.enabled`), because the workspace's tower identity sends the lines.

0.83.0 retired the `watchdog` subagent and `cli.mjs watch`.
The rules are in [Watches](/pi-straw-boss/docs/reference/how-it-works/the-role-pack/#watches).

### Review threads with boss_pair

`boss_pair` needs an active sb host and reserves two names.
The main puts `Thread: T<n>` in both briefs and launches only the worker.
If a test is queued, the worker waits for the test's completion signal. A `note` reports progress without requesting review.
Once verification passes, the worker uses `thread_post` to send `review` to the reviewer.
For code, include the branch, commit and worktree path.
For prose, the `writer` gives the path to the finished draft without having to commit it.
The sb server wakes the owning main, which reads `board_read {thread:"T1"}` for thread T1.
It calls `subagent` with the reserved name, brief and current `review` value, using `agent: "reviewer"` for code or `agent: "reader"` in the writer's worktree for prose.
The reviewer gets the earlier request on its first `thread_wait`. The same reviewer handles repairs directly with the worker. For code, the reviewer starts with the changed lines and what they directly affect. It reads further only to answer a specific question, which it records with its answer.

- `worker` and `reviewer`: the names the main then gives `subagent`;
- `rounds`: how many repair rounds the thread allows, 1 to 3 (default 3).

Only the reviewer posts `fix` (one repair round each) and `done` (its approval, which closes the thread); either member may post `blocked`, which closes it too.
A `fix` past the round cap, 2 hours without a post, or a member that ended without a close makes the server close the thread `blocked`.
Only the main's two paired children get the thread tools, from their first run; any other child, and a child of another main, has none.
`board_read` with `thread` shows the posts, the reviewer's status, who is waiting for a post, for how long and who acts next.
If both wait, `thread_wait` returns guidance to the one who should act. It also does this for a worker waiting before the first request.
A second such call on the same turn alerts the main once without closing the thread. A `review` or `fix` starts a new turn.

If a member's own monitor ends while it waits for a post, `thread_wait` returns the monitor status to that member.
After five quiet minutes it gives one reminder to check the original job, which may still be running.
The same monitor can report its exit later.
If the result or side effects are uncertain, tell the main without running the job again.
The rules are in [Review threads](/pi-straw-boss/docs/reference/how-it-works/the-role-pack/#review-threads).

## How a tower runs

A tower is a service of the [sb server](#the-sb-server), not a long-lived pi.
The server wakes it for each event with a **run** in the tower's pane: a pi session that does the work and ends with a **handoff note** for the next run.
Only a pi started by the sb server with `--sb-run` can claim a tower or head run. A pi opened in the standing pane, or a web chat that inherits the pane, keeps its usual tools and gets no tower brief or idle reminders. Use the GUI composer, `/boss tower`, or `/boss head` to contact a tower.
Once the tower is idle and no card waits for you, its pane closes; the next event, your message, or a new card opens it again ([When the pane closes](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#when-the-pane-closes)).

```mermaid
flowchart TD
  ev(["Event"]) --> q["Tower queue"]
  q --> who{"Who sent it?"}
  who -->|"you"| boss["Boss conversation<br/>resumes your last session"]
  who -->|"a session here"| event["Event run<br/>a fresh session"]
  who -->|"a teammate's device"| ally["Ally run<br/>a fresh session"]
  boss --> done(["tower_done<br/>handoff note, then stands by"])
  event --> done
  ally --> done
```

| Run | Wakes for | Notes |
| --- | --- | --- |
| **Event run** | An event requiring action: a `blocked` call, a car slip, a conflicting heads-up, a result the tower asked for, or a notice | Starts fresh; the handoff note carries over what matters. |
| **Boss conversation** | Your message: `/boss tower <prompt>` or the GUI's composer | Resumes your last session with that tower. |
| **Ally run** | A teammate's [Straw Link](/pi-straw-boss/docs/guide/straw-link/) message | Works at the sender's trust level; the GUI shows it as an *ally run*. |

What has to outlive a run sits in the tower's memory: your standing instructions, your decisions, and its open waits on you.
A tower can only propose a standing instruction or a decision; it takes effect when you confirm it.
See [Tower memory](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#tower-memory).

With `towerRuns.headless` on (off by default in 0.85.0), a run is pi in RPC mode as the server's own child, with no pane. A tower's tab is then a viewer: it shows the run's live text and takes your words, but nothing is typed into it after it starts. With no viewer, the comms show the run's text and this computer's page answers its dialogs.
A workspace nobody works in gets no tab, and a notice the head forwards there waits quietly for the next run.
You still talk to a main in its own pane as before; the head's viewer is for zen or lazy mode, where `@<workspace> <text>` reaches a tower directly.

### Where to find an event run

Open the run on the workspace tower’s card to read its transcript.
New automatic event runs no longer fill pi’s default session list: the server starts pi with `--session-dir` set to `tower-sessions/<workspace>/<run>` under its own state folder.
Your conversations, head tower runs and ally runs keep their usual locations.
If you join an event in progress, its transcript stays in the run folder.

The server keeps the latest 50 run records per workspace and any older unfinished runs.
When a record expires, the server deletes its transcript only if it can verify that the run finished successfully, nobody joined it, and the file belongs to that run alone, is unchanged and is no longer in use.
It never moves or deletes older transcripts in pi’s default folder.
To see which of those files the remaining records name, run `node dist/server/cli.mjs tower-inventory` from the package folder.

## Talking

To message another main on the same computer, a main can copy the recipient’s `session` from the `local` list in `board_read` into `of`.
For example, if the first 8 characters identify a single recipient, `call_peer {to:"main", of:"8f11dc1d", message:"Is port 5173 free?"}` reaches that main or its live successor after a handover.
If the prefix is ambiguous, sb sends nothing.
Even a train or an ended session still on the board can share the prefix.
Use a longer unique prefix or the full session ID.

`call_tower` is a main's only message to its tower, at three points:

| `why` | When | Example |
| --- | --- | --- |
| `milestone` | The tower asked for a result | The figures it wanted are ready |
| `shared` | Before it changes something outside its tab | A port, a database, a shared branch, a deploy target |
| `blocked` | It waits on someone outside its tab | A decision, a deploy window |

Routine milestones and heads-ups go to the logbook without waking the tower. Read them with `/boss board log`.

- **`tower_list` and `tower_send`**: a tower lists every workspace's tower and writes to one or all of them. A workspace without a tower is reached through its mains, else its chatters.
- **`boss_broadcast`**: a message to a tab, a workspace, every tower, or every session.
- Every such message opens with a header the code writes: who sent it, in what role, to whom, and whether a reply is expected. See [Talking between towers](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#talking-between-towers).

## Two mains on the same work

Straw Boss tells a main when it is about to do work that another has begun. It only tells: nothing is refused, and nobody has to answer.

- **A task starts** while another live main on this computer has a task in progress on the same branch. A task on the same ticket counts too, once it has a branch or a running worker. The one starting gets a line naming that main and how to ask it.
- **A main claims pool work that already has a branch.** It hears the branch, its last commit, where it is checked out, and who works there, so it can continue there and not start over.

The full rules are in [Two mains on the same work](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#two-mains-on-the-same-work).

## What a tower knows

- **The work board.** A main's line is its todo list and its name, kept in its capacity file; nobody writes it by hand (`board_set` went in 0.134.0, its snooze is `boss_snooze`). A tower calls `board_read` for one line per main, `level:"query"` with a name, topic, ticket or repository to narrow the list, and `level:"detail"` with `name` to open one row. Teammates see only an automatic entry's name and progress. The boss's head page draws an automatic entry's open todos as a plan: steps by dependency, each todo's state in words, its owner (a link to that agent's session, with Focus), and what it waits on and until when. Teammates never get the plan. See [The work board](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#the-work-board).
- **The digest.** Joins, subagent launches, and renames in its workspace since its last run, read once and cleared.
- **Its memory.** See above.
- **The dashboard.** A live view in the tower's tab of who joined and what they and their subagents are doing.

A main a tower opened for a request owns that work. It sends no progress and no done report, and it closes itself with `boss_wrap`. It writes back only to return the work, to ask what the sender alone can answer, or to send a result the request asked for with `result: wanted`.

## The sb server

One background process per computer, the sb server, runs the towers, serves the browser view, and holds the Straw Link connection, so none of them depends on which pi session happens to run.
Any pi session starts it when it is down.
`/boss server` shows it, and `boss_server` lets an agent read its log or restart it with a reason.
See [The sb server](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/).

## Housekeeping

Straw Boss keeps tabs tidy, sends a completion reminder after 10 minutes of eligible subagent idleness by default, reports workers that disappear to their launchers, and stops stray processes ([Process hygiene](/pi-straw-boss/docs/guide/process-hygiene/)).

The full rules are in [Roles and the tower](/pi-straw-boss/docs/reference/how-it-works/how-it-works/).

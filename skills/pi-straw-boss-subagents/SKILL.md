---
name: pi-straw-boss-subagents
description: Use when asked to launch, delegate to, steer, cancel, resume, or list Pi subagents through sb (pi-straw-boss), to pick a model or task:<category> for one, to tie a worker to a todo, when a worker ended without a result, or when the subagent tools are missing or sb_doctor says the host stood down.
---

# Subagents with Straw Boss

Adapted from pi-herdr-agents' operating guide (`skills/pi-herdr-agents/SKILL.md`, MIT, Giuseppe Rodriguez; see NOTICE.md). Live tool descriptions are authoritative; this guide is a summary.

## What the host is

Straw Boss runs one-task Pi subagents on Maestro. Herdr mains, chatters and unjoined sessions can dispatch into split panes with or without todos. Local Orca terminals use panes or tabs. A local Orca Pi chat at the worktree root opens a new terminal tab per child, with no SB Net parent link.

The tools: `subagent`, `subagent_steer`, `subagent_cancel`, `subagent_resume`, `subagents_list`, and the `/subagent` command. A child has `caller_ping` to ask you for help, and `subagent_done` when it does not exit by itself.

The simple mode has no persistent specialists (`subagent_send`, `subagent_stop`), no `subagent_interrupt`, no managed worktrees (`worktree`, `worktree_list`, `worktree_remove`), no `accept` checks, no Herdr Core backend, and no task-model writer. A call that passes `persistent`, `notify`, `worktree` or `accept` is refused with what to do instead.

## Results arrive by themselves: never poll

`subagent` returns at once. The result or failure arrives later as one `subagent_result` message, a help request as `subagent_ping`, and each starts a turn. End your turn or do other independent work. Never sleep, loop, tail session files or list status to wait for a child. Stall notices are facts, not instructions.

## Launching: `subagent`

`name` and `task` are required.

| Parameter | What it means |
| --- | --- |
| `agent` | A role to load defaults from (see `subagents_list`). Omit for a bare child. A role defined as a persistent specialist is refused. |
| `model` | An exact authenticated `provider/model-id`, a comma-separated fallback list, or `task:<category>` from the configured `models.tasks`. Omitted: the role's model, then `models.agents`, `models.default`, then yours. |
| `thinking` | `off` to `max`, within the model's range. Omitted: the category's thinking, the role's, then yours; an installed extension may set it from `solutionSpace`. |
| `solutionSpace` | One or two sentences on how open the work is (fix given, or causes still open). The child gets it as `PI_SUBAGENT_SOLUTION_SPACE`. |
| `item` | The todo this launch works on (its uid or `<session8>#<id>`). Optional: a quick scout or check off the plan is launched without it, and that is a normal worker. |
| `cwd` | The child's working directory. For a parallel writer, create the worktree yourself (`git worktree add`) and pass its path. |
| `topicOverride` | Optional audit quote from the boss's terminal prompt in this session. A topic notice requires no override. |
| `systemPrompt`, `skills`, `tools`, `fork`, `interactive` | As their descriptions say. |

For a tab's main, a writing launch or resume outside its topic (`boss_topic`) proceeds with one notice per target, as does creating a worktree, branch or todo there.
The notice names known owners and gives the `call_tower` arguments (`why: "route"`, the repository or app path as `route`) to hand the work off.
Only the tower confirms or widens a topic.
Read-only roles get no notice. Towers, trains, integrators and chatters have no topic.

Name coordinated children `<task>-<role>[-n]`, for example `login-api`.

State which checkpoints you keep in each brief. With `item`, sb appends the todo's check to the child's task and lists the checks you keep from todos directly blocked by it.

## Where workers show

A worker launched with `item` is drawn under its todo by pi-todo-ledger; one launched without it is drawn in the ledger's group of other workers. Without a ledger, they show in the built-in Subagents box above the editor: one row each, name · model · state · time. The sb GUI and board show every worker under the session that launched it.

## Steer a running child

Steering requires pi-intercom 0.19.0 or newer (the sb server still accepts 0.18.1). Use `subagent_steer({ name: "login-api", message: "Keep the existing response fields." })` to correct the next step of a child you launched or resumed.
If two live runs have the same name, use the full `id` from the launch or resume result.
A busy child takes the message at its next step; an idle child starts a turn.
A steer does not change what a reviewer was already briefed on. If the review scope changed, give a fresh reviewer the revised brief.

`delivered` means the child's pi took the message, not that the child has acted on it.
If no receipt comes within ten seconds, check the child's activity before sending anything else: the message may still arrive.
For an ended run or an expired delivery, use the `subagent_resume` arguments in the refusal once the old pane has stopped.

## Cancel, resume, list

- `subagent_cancel({ id | name })` ends a running child. Its intent is recorded first, so no fallback model starts; one `cancelled` result follows. `confirmed`: done; `requested`: the launch is still settling; `unconfirmed`: retry or report. With only the name of a queued launch and no running child of that name, it withdraws your own ticket, granted or not. Never close a pane or kill a process by hand to cancel.
- `subagent_resume({ sessionPath, name?, message?, autoExit?, item? })` continues a finished, failed or cancelled child in a new pane: resume only for state it alone holds (a `caller_ping` answer or rescue). It keeps the stored model and tools; `item` includes current ledger checks. Send follow-up work to a fresh child with the original brief.
- `subagents_list` lists the roles you can launch and where each comes from.

## A worker ended without a result

When a worker's pane closes or its pi dies before it reports, its failed result carries a paragraph from Straw Boss with its name, session file and the one prepared `subagent_resume` call (its `name`, todo `item`, `autoExit` and a rescue message). Straw Boss does not revive or resume it: you decide, and if you rescue it, make that call as given.

A run that stopped while nothing watched it (your pi restarted, its pane closed, or a Herdr restart brought it back plain) is told to you once in a `straw-boss-straggler` message, with the same kind of call per run. Rescue it with that call, or leave it (launch a new run, or update its todo). A run listed as running in a pane, or run by someone else in a pane, has no call: wait, or ask the boss about that pane. One that stopped twice within 10 minutes of a rescue gets no call; launch a new run with its task. A rescued run's monitors and loops are gone; its message tells it to check before re-running anything.

A child that sits idle after its turn without delivering a result is asked to finish by Straw Boss (10 minutes, at most twice). When it still has not reported, one `Subagent status` line tells you so: read its pane, then `subagent_cancel` it or answer what it waits for. Interactive children and persistent specialists are left alone. An auto-exit child is not asked (a fresh turn would close it as done); you get that line instead.

## Configuration

The models live in `<agent dir>/herdr-agents/config.json` (default `~/.pi/agent/herdr-agents/config.json`), the same file pi-herdr-agents read: `models.default`, `models.agents`, `models.tasks` (ordered candidates per category), `models.tasksThinking`, plus `status`, `supervision`, `panes` and `spawning.maxDepth`. Edit it by hand and keep every other key; `/reload` after a change. Without the file the package's `config.json.example` supplies the non-model settings.

`subagentNudge` in `<agent dir>/straw-boss/config.json` (`{ "idleMinutes": 10, "max": 2 }`, `idleMinutes: 0` off) sets that nudge.

`<agent dir>/straw-boss/host.json` with `{ "host": "off" }` turns the host off (`PI_STRAW_BOSS_HOST=off` for one process).

## When the tools are missing

Run `sb_doctor` (or `/boss doctor`). It names the subagent host of this pi:

- `active`: sb registered the five tools.
- `stood down`: pi-herdr-agents (or another copy of pi-straw-boss) registered `subagent`, so sb registered nothing. Remove one of the two hosts from your packages, then restart pi.
- `off`: host.json or `PI_STRAW_BOSS_HOST` turned it off.
- `failed to load`: the engine threw; the doctor shows the error.

In Orca, check `pi` and `orca` on `PATH`. Steering needs pi-intercom in both sessions. The sb server, net and GUI also need it. Install it separately with `pi install npm:pi-intercom`.

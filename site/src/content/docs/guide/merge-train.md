---
title: Merge train
description: Batch a project's reviewed branches into trains, so the heavy gates run once per train instead of once per branch.
---

A project can give each app a merge train.
Instead of each coordinator merging its own branch, one **integrator** main takes the coordinators' branches as **cars** and forms **trains**.
Each train merges its cars together, has the combined result reviewed once, and runs the heavy gates (lint, build, full suites) once.
Where the app lists the stage, the train goes on to deploy.

It is opt-in, per app, in the project's `apps.json`.
An app without the `integration` field keeps the old flow.

## Who does what

| Who | What |
| --- | --- |
| **Coordinator** (a main) | Reviews its own branch (no P0 or P1 findings), runs the behaviour tests for its change and the project skill's light checks, runs the acceptance the app requires (with your nod), then sends a **car slip** with `call_tower` `why: shared`. |
| **Tower** | Forwards the slip to the project's one integrator, opening it when none runs, and opens each train when the integrator asks. |
| **Integrator** (`integ <project>`) | Receives or returns each car, forms trains, and asks the tower to open them. It does not supervise a train. |
| **Train** (`train 1106m`) | A session of its own for one train, doing the steps below. It never waits on a person. |

```mermaid
sequenceDiagram
  participant C as Coordinator
  participant T as Tower
  participant I as Integrator
  participant R as Train
  C->>T: car slip
  T->>I: forwards the slip
  I-->>C: received or returned
  I->>T: asks for a train
  T->>R: opens the train
  R->>R: steps below
  R-->>C: landed or dropped
```

A train does these steps, then ends:

1. Assembles the cars on the latest base in a worktree.
2. Has a fresh reviewer read the assembly.
3. Runs the full gates.
4. Merges, and watches the pipelines.
5. Where its stages say so, deploys and verifies.
6. On a failure, rolls back or reports.

A car has four states, and the sb server sends the coordinator a notice for each:

```mermaid
stateDiagram-v2
  [*] --> received: the integrator accepts the slip
  [*] --> returned: the integrator refuses it
  received --> landed: the train merged it
  received --> dropped: the train dropped it
  landed --> [*]
  returned --> [*]: notice to the coordinator
  dropped --> [*]: notice to the coordinator
  returned --> received: the same head is sent again
  dropped --> received: the same head is sent again
```

A returned or dropped car that its coordinator sends again with the same head, its slip put right, is received or returned as a new car would be. A landed car is not received again: a car lands once, and the coordinator of one that is sent again is told it is on the base already. A car the integrator receives for a train that is already open joins that train while it has not run its first assemble, and sb tells the train to assemble it; after that the receipt is refused, and the car goes with the next train.

If landing is all that remains of a car todo, complete it with sb's `received` notice as evidence. Never move unfinished work to the pool just to wrap. Take the next ready task; if nothing remains, call `boss_wrap` and name the car and head. Only work that needs the landed change waits. After wrap, a return or drop goes straight to the tower for reassignment; a landing goes in its logbook without waking it.

Integrators:

- A project has one integrator on the whole computer. Its project is `integration.project` at the top of `apps.json`, else the repository's folder name; set it when your integrator already runs under another name.
- Integrators you already run under names of their own (such as `integ web` and `integ api`) stay: the tower opens none beside them and forwards each slip to the one that runs that app's trains.
- On a shared box, a main opened for a teammate's device sends its car slip the same way.

## Find a car

Run `/boss cars` to see the cars and their states in the terminal. In the browser, open the coordinator's unit card and choose **See this train** on a car to jump to its train in the yard. See [Cars and the yard](/pi-straw-boss/docs/guide/browser-view/#cars-and-the-yard).

## What you set

- **`apps.json`**: a top-level `integration` (`skill`, `minCars` 4, `budget`, `maxHeavy` 1, `maxCars` 4 (32 with a budget), `maxWaitMin` 60, `maxTrains` 3) and a per-app `integration` (`base`, `skill`, `stages`, `accept`, `targets`). [`prompts/apps-config.md`](https://github.com/wayne930242/pi-straw-boss/blob/main/prompts/apps-config.md) describes every field.
- **Stacked trains.** A per-app `integration.overlap: 1` lets the next train assemble and run its gates on the head of the train still merging, then re-cut onto the base once that train has merged; when the re-cut changes only the paths in `integration.recutIgnore` (such as `["CHANGELOG.md", "package.json#version"]`), the gates stand. Keep `0` (the default) for an app whose merge squashes or rebases. They become authority keys once `sb config` classifies keys; until then give the reason for each change in the commit message. See [Stacked trains](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#stacked-trains).
- **Stages.** `merge` always, then optionally `deploy`. An `auto` target takes every train on the config's standing word; a `strict` target (the default) takes a train only where every car's slip carries your authorization for it.
- **The project skill.** Put your project's checks and steps there. See [Writing your project skill](#writing-your-project-skill).

## Writing your project skill

Put project-specific checks and steps in a `SKILL.md` that pi can load.
Set the top-level `integration.skill` in `apps.json` to the skill's `name`, not its file path.
Set `integration.skill` on an app to override that default; only apps with their own `integration` take the train.
Use `.straw-boss/apps.json` at the repository root, or `.claude/straw-boss/apps.json` if the first file is absent.

Straw Boss looks for the headings in the [`integrating` skill's Project skill contract][project-skill-contract], exactly as written, including the `##` and capitalization.
It reads no other part of the project skill for the train.
If your project skill triggers for the same work, name `integrating` as its procedure.
The sections marked Integrator are for the batch owner, including the train session that runs the steps after departure.

| Heading | Read by | What to write | Required? |
| --- | --- | --- | --- |
| `## Light checks` | Coordinator | Checks to run before handoff and how to report the results. | Yes |
| `## Train assembly` | Integrator | Project steps after combining the cars and before running the gates, such as reordering migrations or regenerating snapshots. | Not required |
| `## Full gates` | Integrator | The heavy checks, which ones need a low-load window, how to find the car that caused a failure, and which failures may be retried as flakes. | Yes |
| `## Merge` | Integrator | How the train enters the integration branch. | Yes |
| `## Post-merge` | Integrator | What to watch after the merge, how to confirm the release, and who closes tickets. | Not required |
| `## Deploy` | Integrator | How to deploy to each target, in what order, what each needs beyond the slip's `auth`, and how to roll back a failed deployment. | When `stages` includes `deploy` |
| `## Deploy verify` | Integrator | What proves each target is running the train's version. | When `stages` includes `deploy` |
| `## Acceptance` | Coordinator | Which acceptance kinds apply to which cars, where and how to run them before handoff, and whether changes since the accepted head are allowed. The integrator does not run acceptance. | When the app lists kinds in `integration.accept` |
| `## Urgent lane` | Integrator | When a car may jump the queue and whether it may interrupt a running gate. It cannot interrupt a gate unless this section says so. | Optional |
| `## Load` | Integrator | The project's lock name and load thresholds. | Optional |

If a required heading is missing, the integrator does not depart and calls the tower with `why=blocked`, naming the configuration error.

Copy this `SKILL.md`, replace each placeholder with your project's instructions, and omit any non-required section you do not use.

```markdown
---
name: project-merge-train
description: Use when reviewed branches in this project are ready for the merge train.
---

Follow the `integrating` skill for the train procedure.

## Light checks
List the pre-handoff commands and how to report the results.

## Train assembly
List the project steps after combining cars and before running gates.

## Full gates
List the heavy checks, which ones need low load, how to find a failing car, and which flakes to retry.

## Merge
Describe how to merge the train into the integration branch.

## Post-merge
Say what to watch after merging, how to confirm the release, and who closes tickets.

## Deploy
List targets in order, their deploy steps and requirements beyond `auth`, and how to roll back.

## Deploy verify
Say how to confirm each target runs the train's version.

## Acceptance
Say which cars need which acceptance checks, where and how to run them, and what changes since acceptance are allowed.

## Urgent lane
Say when a car may jump the queue or interrupt a running gate.

## Load
Give the project's lock name and load thresholds.
```

[project-skill-contract]: https://github.com/wayne930242/anchorloop/blob/master/skills/integrating/SKILL.md#project-skill-contract

## The merge-train contract

The train's procedure is not in Straw Boss.
It is two skills, `integrating` (merge) and `deploying` (deploy), and Straw Boss binds the places they leave open.
Straw Boss asks for no particular package: the two skills pi loaded must each declare the **merge-train contract**, version 1, in their frontmatter.

```yaml
metadata:
  merge-train-contract: "1"
```

Version 1 is what Straw Boss's prompts assume of the two skills:

- They are named `integrating` and `deploying`, and the stages are `merge`, then optionally `deploy`.
- They read one `## Seam bindings` block from the session's instructions, with the seams Handoff route, Batch owner, Approval, Record, Escalation route, Settings, and Step runner.
- They find the project's checks under the [Project skill headings](#writing-your-project-skill), exactly as written.
- A car's coordinator runs its acceptance before handoff, as `## Acceptance` says; no stage of the train waits on a person.
- A car arrives as a `car:` slip that carries `auth`, `accept`, `deploy`, `departs`, and `coordinator`.
- The settings are `base`, `skill`, `stages`, `accept`, `targets` (`auto` or `strict`), `minCars`, `budget`, `maxHeavy`, `maxCars`, and `maxWaitMin`.

The version is a whole number, and it rises only when a host written for the version before would go wrong.
A skill that still serves the older hosts lists both: `merge-train-contract: "1 2"`.

Straw Boss checks the declaration itself, because a model cannot tell a stale procedure from a current one by reading it.
Until both skills declare the contract, a train's and the integrator's `todo` and `MonitorCreate` calls that change something are refused with the reason, and nothing departs.

[pi-anchorloop](https://www.npmjs.com/package/pi-anchorloop) is one implementation, and the one Straw Boss is developed with.
2.16.3 is the first release that declares version 1 in its skills; earlier releases carry no declaration, and Straw Boss refuses them.

## Turning it off on a computer

Set `STRAW_BOSS_INTEGRATION=off` in the environment of `herdr server` and its sessions, or `"integration": "off"` in the [configuration](/pi-straw-boss/docs/reference/configuration/).
No main or tower then takes the integrator role, a merge or a deploy waits for your word, and `integration` in `apps.json` is ignored.

## Commands

`node dist/server/cli.mjs train status` lists every train, its steps, waits, locks, and cars.
`train check` validates a slip and its acceptance evidence before it is sent, and `train clear` releases what a train whose session is gone still holds. `train end` ends a stale train that no land step will end (its cars all left, or its session died after the merge), as `landed` with the commit or `none`, with a reason and evidence; a `landed` end lists the cars the integrator received for the train, and the integrator then sets each with `train_car landed`. `train status --state stale` lists the ones left. After an sb server restart a live train's `train_car` is refused until its integrator asks the tower to open it again on the same manifest: the tower takes the running train back, with no new tab, and it can land as before.

The rules are in [Merge train](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#merge-train).

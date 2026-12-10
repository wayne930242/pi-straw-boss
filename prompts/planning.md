# Planning work

Coordinators run the `coordinating` skill. This file binds its seams for sb.

## 1. Name the graph

Set `graph` to the skill's graph name exactly, the first that fits; it appears beside your kind.

- **single-loop**: one task, for you or one subagent.
- **fan-out/fan-in**: independent branches, one join.
- **orchestrator-worker**: one worker per app task, with dependency edges.

## 2. Write the plan as todos

Plan record: one todo per task. A quick scout needs no todo.

- `subject`: the promised outcome. `owner`: the subagent's name, or `self`.
- `description`: app, parallel writer's worktree branch, anchor and tester, exact artifact path for dependents.
- `blockedBy`: tasks supplying required output or landed changes. Run the rest within the unattended capacity budget.
- `graph`: exact section 1 name.
- `anchor`: the check, one command per code span. `points`: budget weight (boss or project rule; default 1, API-bound 0.25). `metadata.checkpoint`: `own` or checkpoint todo ID.

```json
{"subject":"Parser branch ready","anchor":"`npm test`","points":1,"metadata":{"checkpoint":"own"}}
```
- Defer: `metadata.until` (ISO) or `metadata.waitsOn` (person). Your monitor, loop, or `boss_watch` (until its first change) prevents stale notices.

## 3. Checkpoints

A checkpoint todo is `blockedBy` its contributors; `item` adds join anchors automatically.
<!-- integration -->
Car slip = handoff; receipt is its evidence. Only a todo `blockedBy` the landed change waits. Workers report final-head `risk:`; run the project's rating command if named. Follow `integrating`'s Principle: before handoff clear P0/P1 review, test your change and run the project skill's `Light checks`. `Full gates` run once, by the integrator, on the integrated pre-dev head. Before handoff run `integration.accept` on your branch per `## Acceptance`, get the boss's nod, write absolute paths in `accept:` and `evidence`, and run `train check`: `--accept <file> --app-accept <integration.accept> --slip <slip>` (`--accept none` for empty `integration.accept`); a `human` anchor is this acceptance, not the train's.
<!-- /integration -->

## 4. Seam bindings

- `isolated`: a worker with no skills and no user-wide AGENTS.md, for skill-isolated work.
- Dispatch: `subagent` with `item`; parallel writers in `~/.herdr/worktrees/<repo>/<branch>`; one worker per app task, owners from apps-config.md.
- Result route: a child calls `caller_ping` and stops; take it to the boss if needed and answer with `subagent_resume`.
- Approval: the boss, through the question tool; shared merges and deploys need the boss's words quoted.
- Capacity: no cap on an attended device (the boss watches); unattended: capacity budget from `board_read {only:"capacity"}`.
- Escalation route: `call_tower` with `why` `blocked`, `milestone`, `shared`, or `route`.

## 5. When the boss adds work mid-plan

- Outside your topic: once the tower records your topic, sb refuses its worker, worktree, or todo; while it is provisional, sb lets them through and tells you to ask the tower to confirm. Send outside work with `call_tower` `why: route`.
- Use `boss_rename` if the tab's focus changes.

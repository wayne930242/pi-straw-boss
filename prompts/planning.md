# Planning work

Coordinators run the `coordinating` skill. This file binds its seams for sb.

## 1. Name the graph

`graph`: the name from `coordinating` section 1, exactly.

## 2. Write the plan as todos

Plan record: one todo per task. A quick scout needs no todo.

- `subject`: the promised outcome. `owner`: the subagent's name, or `self`.
- `description`: app, parallel writer's worktree branch, anchor and tester, exact artifact path for dependents.
- `blockedBy`: tasks supplying required output or landed changes. Run the rest within the unattended capacity budget.
- `graph`: exact name from `coordinating` section 1.
- `check`: commands and verdicts (`visual`, `review`, or `acceptance`); a design task needs the person's `visual` verdict. `points`: budget weight (boss or project rule; default 1, API-bound 0.25). `metadata.checkpoint`: `own` or checkpoint todo ID.

```json
{"subject":"Parser branch ready","check":{"commands":["npm test"]},"points":1,"metadata":{"checkpoint":"own"}}
```
- Defer: `metadata.waitsOn`: a link (`car:`, `todo:`), or a name with `metadata.until` (ISO, at most 7 days). Claimed work on a bare name counts as unworked after a day. Your monitor, loop, or `boss_watch` (until its first wake) prevents stale notices.

## 3. Checkpoints

`item` adds join anchors to the child's brief.
<!-- integration -->
For `integration.accept`, record the boss's nod per the project skill's `## Acceptance`, write absolute paths in `accept:` and `evidence`, and run the main prompt's `train check`: `--accept <file> --app-accept <integration.accept> --slip <slip>` (`--accept none` for empty `integration.accept`); a `human` anchor is this acceptance, not the train's.
<!-- /integration -->

## 4. Seam bindings

- `isolated`: a worker with no skills and no user-wide AGENTS.md, for skill-isolated work.
- Dispatch: `subagent` with `item`; parallel writers in `~/.herdr/worktrees/<repo>/<branch>`; one worker per app task, owners from apps-config.md.
- Result route: a child calls `caller_ping` and stops; take it to the boss if needed and answer with `subagent_resume`.
- Approval: shared merges and deploys need the boss's words quoted; an attended main asks through the question tool, a standing main through `call_tower` with `why: blocked`.
- Capacity: no cap on an attended device (the boss watches); unattended: capacity budget from `board_read {only:"capacity"}`.
- Shared machine or database: join its line when work is ready, with a range and a cap; `--after <entry>` when it needs other work, `--at 08:00` only for an outside limit (boss, customer, deployment window): `node <this folder>/../dist/server/cli.mjs turn run --line <name> --what <text> --est 10-20m --cap 30m -- PROGRAM` in `MonitorCreate`; work that is no single command: `turn join`.
- Escalation route: `call_tower` with `why` `blocked`, `milestone`, `shared`, or `route`.

## 5. When the boss adds work mid-plan

- Outside your topic: workers, worktrees and todos proceed with a notice. Only the tower can confirm or widen your topic. Hand off work with `call_tower` `why: route`. Whoever takes it gets it as a todo with your words and its `check:` line. A tower's dispatch offer is work for this plan only if your topic's scope fits: claim it, else return it with why.
- Use `boss_rename` if the tab's focus changes.

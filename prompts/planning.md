# Planning work

Coordinators run the `coordinating` skill. This file binds its seams for sb.

## 1. Name the graph

`graph`: the name from `coordinating` section 1, exactly.

## 2. Write the plan as todos

Plan record: one todo per task. A quick scout needs no todo.

Each part as `coordinating` section 2 names it:

- `subject`: Outcome. `owner`: the subagent's name, or `self`. `blockedBy`: Dependencies.
- `description`: Detail, with the worktree branch, anchor and tester.
- `graph`: exact name from `coordinating` section 1.
- `check`: commands and verdicts (`visual`, `review`, or `acceptance`). `points`: budget weight (boss or project rule; default 1, API-bound 0.25). `metadata.checkpoint`: `own` or checkpoint todo ID.

```json
{"subject":"Parser branch ready","check":{"commands":["npm test"]},"points":1,"metadata":{"checkpoint":"own"}}
```
- Defer: `metadata.waitsOn` only: a link (`car:`, `todo:`, own `loop:`), or `timer` or a name with `metadata.until` (ISO; name: 7 days at most). It silences notices and reopens a closed tab. Claimed work on a bare name counts as unworked after a day.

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

## 5. Work outside the topic

Workers, worktrees and todos there proceed with a notice. Only the tower can confirm or widen your topic.

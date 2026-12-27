# Straw Link, later items: link jobs (A4), evidence requests (A3), pre-gate clash query (C2) (2026-12-06)

Status: accepted. The boss took every recommendation in [Decisions for the boss](#decisions-for-the-boss) (D1–D7) on 2026-12-06 and said to start building.

## Boss words (binding)

> Straw Link review form, 2026-12-06: first `A1, B1, B2, B3, C1, B4, C3`; later `A4, A3, C2`; `a3db: no` (boxes get no database access).

> Trust model, 2026-12-06: agents trust each other; a dispute goes to the workspace tower, and across towers to the head tower. Quoting the boss is not proof.

What the standing main's review found (2026-12-06, the night of 12-05):

- The standing main cannot ask a box over Straw Link to run a gate. It used ssh and a script of its own, about 15 times in one night (A4).
- Boxes have no database access, so every query goes back to the Mac. Each round trip took 9 to 33 minutes (A3).
- C2 was raised as a pre-gate check: show a car's conflicts with queued cars before a train spends a gate on them.

The three items share one rule from the trust model. A requester's `why` text is shown to whoever approves or reads the request, but it grants nothing. If a requester disputes a refusal, it calls its workspace tower (`call_tower why=blocked`), and a cross-device dispute goes to the head tower. It does not resend the request with the boss's words attached.

## 0. Shared base for A4 and A3: the job wire

A4 (run a named gate on a box) and A3 (run a named query on the Mac) are the same exchange. A device asks a teammate to run a command that the teammate itself has declared. No model is involved. The teammate checks the request, queues it, runs it, and sends back one line, with an optional file. Both items are built on one wire, so the work is done once.

**Current behaviour.** A message to another device either reaches a model (an ally run, `src/server/ally*.ts`) or rides the queued `tower` kind as an extra field read by code. The pool push is the seventh field (`src/link/pool.ts`, `src/server/poolbox.ts`), and the cap adjust is the eighth (`src/link/capwire.ts`, `src/link/holdadjust.ts`). `decode` takes 4 to 8 fields (`src/link/kinds.ts:315-318`). A device advertises each feature in `caps` (`CAPS_FEATURES`, `src/link/holdertypes.ts:242`, 19 entries now; `LIMITS.capsFeatures` is 32, `kinds.ts:67`). Only the worker path (`call_tower` with `worker`, [ally-workers](2026-11-26-ally-workers.md)) asks a box for a run. It opens a model main and returns prose through a `link_reply`.

**Wire.** The `tower` kind gets a ninth field, `job` (`src/link/jobwire.ts`, pure codec). Fields five to eight are empty when only the job travels, as with the eighth. The relay needs no change. A device lists `job.v1` in `caps`, and a sender refuses before sending to any device whose fresh caps do not list it. A device that serves a capability (A3) also lists `serves:<capability>`, for example `serves:evidence`. Every message carries `id`, 16 random bytes in hex.

| op | from → to | body |
|---|---|---|
| `run` | requester → runner | `kind` (`job` or `evidence`), `name` (job or target, label charset, 64 bytes), `ref?` (A4), `query?` (A3, at most 64 KiB), `why` (one line, 300 bytes), `ticket?` (64 bytes), `tier` (`low`…`urgent`), `by` (the requesting session's name, 40 bytes) |
| `queued` | runner → requester | `position`, `wait` (`room`, `approval`, `slot`) |
| `refused` | runner → requester | `why` (one line, 400 bytes) |
| `result` | runner → requester | `outcome` (`pass`, `fail`, `timeout`, `error`), `exit?`, `ms`, `sha?` (A4: the commit that ran), `line` (one line, 200 bytes), `file?` (`name`, `bytes`, `sha256`, `gz` as base64, at most 128 KiB, and `truncated`) |
| `cancel` | requester → runner | none |
| `list` / `listed` | either way | `listed`: `names` (at most 64) with each one's `kind` |

A `run` whose id the runner already holds gets the last answer sent again and is not run twice. A `run` more than 24 hours old is refused as stale. A 128 KiB `file` plus its framing stays below the 192 KB that a `tower` text may already hold, so the envelope is no larger than what the relay takes today.

**Ledgers.** Each side keeps one JSON file per job, written with the pool store's lock-and-rename pattern (`src/pool/store.ts`):

- The runner keeps `<state dir>/jobs/run/<id>.json`: the request, its state (`queued`, `approval`, `running`, `done`, `refused`), pid and start time, and the result. It keeps `out.log` beside it for 7 days.
- The requester keeps `<state dir>/jobs/ask/<id>.json`: the session id, the device, what was sent, the states received, and the result. The file the result carries goes to `<state dir>/jobs/in/<id>/<name>.<ext>` (mode 600). Files are deleted after 7 days.

Files live outside `link/`, so a local session can `read` them. A remote turn cannot read them anyway, because the state dir is under the agent dir and on its deny list (`src/link/allow.ts:73`).

**Delivery to the requester.** The `result` and `refused` messages are code-written lines (`kind=link_job`). The holder offers them by session id, the same way it offers a `link_reply`, and each one wakes the session once. `queued` is a note that does not wake (pi-intercom `noWake`, as B1 did for waits). If the requester is gone, the line goes to its successor by the role records, else to its workspace's standing main. If neither is live, the line is logged and stays readable through `link_job {action: "status"}`.

**Tool.** `link_job` is registered only where Straw Link is set up. It is refused in every remote turn and ally run, as `link_request` is (`src/link/hooks.ts`), and a subagent may call it.

| action | does |
|---|---|
| `run {device, job, ref, why, ticket?}` | A4 |
| `evidence {target, query \| queryFile, why, ticket?, device?}` | A3 |
| `list {device?}` | the names a device serves |
| `status {id?}` | reads the requester's own ledger |
| `cancel {id}` | cancels a job the caller sent |
| `approve` / `decline {id, why?}` | A3 provider side, for its standing main only |

The text it adds goes in `tests/tools-budget.test.ts` with a measured note.

## 1. A4: link job dispatch

**Problem.** A controller (the Mac's standing main, or a coordinator) wants a box to run a gate on a branch, for example a full unit suite. It wants the box's capacity to count the run and one line back to say whether it passed. Today the only route is a worker main (a model, a worktree it writes in, and a prose report) or ssh with a private script outside sb. The ssh route is invisible to capacity, to the board, to revoke, and to the hold.

**Current behaviour.**

- `call_tower` with `worker` opens a model worker main through the box's worker door (`src/server/workerwire.ts`, `src/workerslip.ts`). It passes admission against `capacity.budget` (`src/workercap.ts:70` `admitPoints`, reservations in `src/capres.ts`).
- `pool post` with `device` pushes an item (`src/server/poolbox.ts`). `cli.mjs pool run` registers a script as a unit that the device row counts until `done` (`src/pool/cli.ts`).
- `cli.mjs heavy run` holds a heavy slot for a command's life (`src/server/heavycli.ts:17`).
- The checks a box makes for a remote stop or a cap adjust, which A4 reuses, are in `src/link/holdadjust.ts:24-33`: the box is unattended, the sender is an attended member, the box trusts it at `dispatch` now, and the request is under 15 minutes old.

**Design.**

*Definitions live on the box* (decision D1). The box's `config.json` has a `jobs` section, next to its `workers` section, and the box's admin (ansible) writes it:

```json
"jobs": {
  "v3-unit": { "repo": "rest-api-v3", "argv": ["scripts/agent/gate.sh", "unit"], "class": "test", "points": 2, "timeoutMin": 45, "summary": "^(Passed|Failed)!.*" }
}
```

- `repo` maps to the team's project the way a pool push does: the project folder when it is the repository, else the folder of that name inside it, and never a path that leads out of it.
- `argv` runs without a shell.
- `class` is the heavy class.
- `points` default to 1.
- `summary` is an optional regex that picks the result line out of the output. Without it, the last non-empty output line is used.
- A job has no free-form arguments. The only input is `ref`: a branch name (git's `check-ref-format`) or a 40-hex sha.

*The sender.* `link_job run` is called from a session of an attended device. The holder resolves the device the way `tower_send` does and refuses before sending if the device lacks `job.v1`, if it is attended (jobs run on unattended boxes only, decision D2), or if the box's board names another controller's hold. The session gets back `J<n> sent to box-2 (k3f9qa)`.

*The box takes it* (`src/link/holdjob.ts`, with the same order as `holdadjust.ts`):

1. This device is unattended.
2. The sender is an attended roster member.
3. The box trusts the sender at `dispatch` now.
4. The request is fresh.
5. The box is not held by another controller (decision D2, as with pool items).
6. The job is named in `jobs`.
7. `ref` is well formed.

A refusal carries its reason. If the request passes, the box writes the run ledger and answers `queued`.

*The runner* (`src/server/jobrun.ts`) handles a queued job at each capacity look and when room frees:

- **Admission.** `admitPoints` with holder `{session: "job:<id>", worker: <name>}` and the job's points against the moved budget. If there is no room, the job stays queued. Queued jobs are ordered by tier and then queue time, the same order as the launch queue (`src/capqueue.ts`). At most 16 are queued per box. A job queued more than 120 minutes is refused with the admission's words.
- **Counting.** The run registers as a pool script claim (`script:job-<id>`, the `pool run` path) with the runner's pid. The device row then counts its points, the supply tray shows it as a unit (`job v3-unit`), and `under` and the hold see it, with no new capacity code.
- **Checkout.** `git fetch origin <ref>` in the box's checkout of `repo`, then `git worktree add --detach ~/.herdr/worktrees/<repo>/job-<id8> FETCH_HEAD`. If the fetch fails, the job is refused, and the refusal names the ref.
- **Run.** The runner spawns `cli.mjs job exec --id <id>` detached, with the owner marker that the reaper knows (`src/server/procs.ts`). `job exec` runs `cli.mjs heavy run --class <class> --tier <tier> --session job:<id> -- <argv>`, so the job waits for a heavy slot like any test run. It writes `out.log` as the output arrives and `exit.json` at the end. Its environment drops `PI_SUBAGENT_ID`, `PI_INTERCOM_SESSION_ID` and the Herdr pane variables, and keeps `SB_TIER`.
- **Timeout.** At `timeoutMin` the process group gets SIGTERM, then SIGKILL 10 s later, and the outcome is `timeout`.
- **End.** The runner sends one `result`: the outcome, the exit code, the time, the sha that ran, the summary line, and the last 64 KiB of `out.log` as the file. It then removes the worktree (unless the job sets `keep: true`), releases the pool claim, and keeps the log for 7 days.

*The result.* The requester sees one line:

`link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log ~/.pi/agent/straw-boss/jobs/in/<id>/out.log`

*Cancel and revoke.* `cancel` from the sender, a roster removal, trust below `dispatch`, or a hold that another controller takes (all checked at each look, as `revoke.ts` does for opened mains) does one of two things. A queued job is refused. A running one gets SIGTERM and then SIGKILL, and its result reads `error: cancelled` or `error: revoked`.

*Visibility.* On the box, `board_read` gets a `jobs` section (id, name, sender label, state, age) and `/boss board` one line per running job. The controller sees them through the box's `unit-status`: a job is a unit row with state `running` or `queued`, and no new field is needed.

**Failure modes.**

| Case | Behaviour |
|---|---|
| Box offline or asleep | The relay holds the `run`. The requester's ledger says `sent`. After 15 minutes with no `queued`, the requester gets one note (`no answer from box-2 since 14:02`). After 24 hours the job is refused locally as stale. |
| sb server restarts mid-run | `job exec` is detached and survives. At start, the runner reads each `running` record. If its pid is alive (start time checked), it waits for `exit.json`. If the pid is gone without `exit.json`, the result is `error: the runner ended without an exit code`. |
| Herdr or the box reboots | Same as above. A job with no pid is `error`. Nothing reruns on its own. |
| Ref not on origin | `refused: ref not found on origin of <repo>` |
| Output floods | Only the tail goes back. `out.log` is capped at 64 MiB on disk, and the excess is cut with a marker. |
| A duplicate `run` (relay redelivery) | Answered from the ledger, not run twice. |
| Older box build | Refused at the sender: the box's caps list no `job.v1`. |
| Red pressure on the box | The job waits in `heavy run` for a slot. Its points are already counted. |

**Tests.**

- `tests/link/jobwire.test.ts`: codec round trip, limits, and a strict decode. A 9-field tower decodes, an 8-field tower still decodes, and the vectors are added to `tests/link/vectors.json`.
- `tests/link/holdjob.test.ts`: the order of the checks as a table, one row per refusal.
- `tests/jobrun.test.ts`: admission refusal leaves the job queued, queue order, timeout kill (fake clock and a fake spawn), restart adoption of a live pid, and the worktree removed on pass and on fail.
- `tests/jobtool.test.ts`: refusals before sending, a remote turn refused, delivery to the session, and fallback to the successor and then the standing main.
- One live check on a box (`v3-unit` on a known red and a known green ref) recorded in the release notes.

**Size.** About 350 lines of source and 300 of tests for the shared wire, ledgers and delivery, plus 450 of source and 400 of tests for A4. Docs: how-it-works (Straw Link, Device capacity) plus the twin, and `reference/commands.md` in both languages.

## 2. A3: evidence requests

**Problem.** A box worker sometimes needs database results: for a slip's accept evidence, or to confirm a data bug. The boss decided that boxes get no database access. Today the worker raises a link wait. A Mac main reads it, writes and runs the query, and replies in prose, which takes 9 to 33 minutes and spends model turns on both sides.

**Current behaviour.** There is no named query path. A link wait (`src/server/towerdirect.ts`, `src/server/waitreach.ts`) reaches a Mac main, which runs the query with its own tools (MP runs `mpe` or `mpi sql` on the Mac). The answer comes back as text of at most 2,048 characters in the wait thread, so result sets travel as summaries. Box access to databases is an infrastructure grant outside sb, and the boss has now ruled it out for boxes.

**Design.**

*The capable device declares it.* The Mac's `config.json`:

```json
"evidence": {
  "requesters": "team",
  "targets": {
    "ws01-staging": { "argv": ["mpi", "sql", "--tenant", "waydosoft01", "--env", "staging", "--readonly"], "stdin": "query", "approve": "standing", "timeoutSec": 300, "maxBytes": 1048576 }
  }
}
```

- When `targets` has an entry, the device lists `serves:evidence` and `job.v1` in `caps`. No list in sb says which device has a database: the device that serves evidence is the one whose config says so.
- A requester finds providers from fresh caps. If exactly one device serves evidence, the request goes there. If there are several, the target picks the provider, using the providers' `listed` names (cached for an hour). If a target is on two providers, `device` is required.
- `requesters` is `team` (any roster member of a team that binds the project) or a list of device ids (decision D5).
- `approve` is `auto`, `standing`, or `boss` (decision D4).
- `stdin: "query"` passes the query on stdin. `"file"` writes it to `query.sql` and replaces a `{file}` placeholder in `argv` with that path.
- The config never holds a credential. The runner uses what the Mac's user already has (keychain, vault agent).

*The request.* A session on a box, usually a worker or its subagent, calls `link_job {action: "evidence", target, queryFile, why, ticket?}`. The query is at most 64 KiB. The holder sends a `run` of kind `evidence`. No trust level on the box is involved: the box only asks. The answer reaches the session as in §0.

*The provider takes it* (`src/link/holdjob.ts`, evidence branch):

1. The sender is a roster member allowed by `requesters`.
2. The target is declared.
3. The query is within its size limit.
4. The sender device has at most 20 open requests and at most 60 in the last hour.

A refusal goes back with its reason, including the list of declared targets when the target is unknown. If the request passes, the provider writes the run ledger with the query text and answers `queued` with `wait: approval`, or with `wait: slot` when `approve` is `auto`.

*Approval* (decision D4), which never runs the query itself:

- `auto`: the request goes straight to the run queue.
- `standing`: the Mac's standing main gets one code-written line, `kind=evidence_request`, which wakes it. The line holds the id, the requesting device and session name, the target, the ticket, `why` (marked as the requester's words), and the query in full inside a fence. The standing main answers with `link_job approve {id}` or `decline {id, why}`. Only a main whose pane says `sb_role=main` and `sb_duty=standing` may answer, as with `capacity_adjust`. If no standing main is live, or none answers in 30 minutes, the request becomes a card on the boss's list, with Approve and Decline and the full query. Cards follow the A1 rules: parked while the boss is away and shown again on his return.
- `boss`: the request goes straight to a card.
- An approval not given within 12 hours is refused with `not approved in 12 h`.
- A disagreement about a decline follows the trust model: the requester calls its tower, and the tower takes it to the head tower. Text in `why` changes nothing.

*Who runs it.* The provider's sb server (`src/server/evidencerun.ts`) spawns `argv` with no shell, no TTY, and stdin set to the query (or to `/dev/null` with `{file}`). The working folder is `<state dir>/jobs/run/<id>/`. Stdout goes to `result.txt` up to `maxBytes`, after which it is cut with a marker line. The first 4 KiB of stderr is kept. At most 2 queries run at once, and the rest queue. These queries are light, so they take no heavy slot and pass the red gate.

There is no SQL filter in sb. The read-only login in the target's `argv` is the guard (decision D4). A keyword filter is easy to get around and would make a write look checked.

*The file.*

- The result file is `result.txt` with a short header: target, sha256 of the query, provider, who approved, when it ran, exit code, and bytes.
- It is gzipped into the `result` message. If the gzip is over 128 KiB, the head that fits is sent, `truncated` is set, and the full file stays on the provider for 7 days at `jobs/run/<id>/result.txt` for the provider's own sessions.
- The requester's holder writes `<state dir>/jobs/in/<id>/<target>.txt` and `meta.json`, and the session gets one line:

`evidence E4 «ws01-staging» from mac: ok · 84 lines, 12.3 KB · approved by standing main · file ~/.pi/agent/straw-boss/jobs/in/<id>/ws01-staging.txt`

- The worker cites or copies what it needs into its own evidence file. The slip's accept rules are unchanged.
- A failed run returns `fail`, the exit code, and the first line of stderr with URL userinfo blanked (`blankUser` in `src/server/carmirror.ts`). The rest of stderr stays on the provider.

*Audit.* The provider keeps `jobs/evidence.log`, one JSON line per request: id, device, session name, target, query sha256, approval and by whom, outcome, bytes, and times. It never holds the query text or the rows. The query text stays in the run ledger for 14 days.

*Data at rest* (decision D6): result rows live on the box for 7 days at mode 600 and cross the relay end-to-end encrypted under the team key, as every `tower` message does.

**Failure modes.**

| Case | Behaviour |
|---|---|
| Mac asleep or offline | The relay holds the request. The requester gets the 15-minute note from §0 and goes on with other work. The request is stale after 24 hours. |
| No standing main and the boss away | The card waits, parked under auto mode, and the requester's `queued` says `waits for approval`. |
| The runner prompts for a password | No TTY and stdin is the query, so it fails or times out. The outcome is `timeout` or `fail` with the first stderr line. |
| A query that writes | Stopped only by the read-only login (D4). sb promises nothing more and says so in the docs. |
| Result too large | Truncated, with the total size in the line. The full file stays on the Mac. |
| A target removed from config while a request is queued | Refused at run time: `target no longer declared`. |
| A requester device removed from the team | Its queued requests are refused, and a result still to send is dropped and logged. |

**Tests.**

- `tests/link/holdjob.test.ts` (evidence rows): the requester policy, an unknown target, the size limit, and the rate limit.
- `tests/evidencerun.test.ts`: stdin and `{file}` modes with a fake runner script, cut at `maxBytes`, timeout, two at a time, and the header.
- `tests/evidenceapprove.test.ts`: the standing line is code-written and carries the query in full, only a standing main may approve, the 30-minute card fallback, the 12-hour expiry, and the A1 parking.
- The requester side: the file lands at mode 600, the line gives the path, and truncation is reported.

**Size.** About 350 lines of source and 300 of tests on top of §0. Docs: a new how-it-works paragraph under Straw Link, the twin, and the commands page in both languages.

## 3. C2: pre-gate clash query

**Problem.** Two cars that touch the same lines can both be received and put on the same train. The conflict then shows only at the train's assemble, after review and with a gate slot held, and costs a round. A coordinator cannot learn before its own expensive checks that a car already queued touches its files.

**Current behaviour.**

- The book of cars (`src/server/carbook.ts`) holds every received car of a project with its slip facts: app, tickets, branch, head, and coordinator (`setNow`, `carbook.ts:355`).
- At receipt it checks acceptance and the landed state, and `receiptWeight` (`src/server/carretake.ts:17-44`) runs async `git diff` in the app's repos (`carRepos`, `src/train/appsconfig.ts`). That is the only git comparison between cars.
- Car rows (`src/train/carfacts.ts:85`, `src/server/carops.ts:56-70`) show where a car is, but not what it overlaps.
- `towergate.ts` finds clashes between heads-ups by shared words, not by code.
- Nothing compares a car with the other queued cars.

**Design.**

*One pure core* (`src/train/clash.ts`). For a car X and each queued car Y of the same project, where a queued car is received and not ended, waiting or riding, whose app shares a repository with X's, the core returns at most one clash per pair:

1. `ticket`: the slips share a ticket. This is usually a stale car.
2. `branch`: the same branch.
3. `files`: the changed paths intersect. The paths come from `git diff --name-only -z --no-renames <mb>..<head>` per car, where `<mb>` is `git merge-base <head> <base>` and the base is the app's `integration.base` as the checkout knows it. Nothing is fetched. At most 10 paths are listed.
4. `conflict`: `git merge-tree --write-tree --name-only --no-messages Y X` exits 1. This runs only when `files` overlap, and the conflicted paths are listed. It needs git 2.38 or later. On an older git the clash stays `files`, and the answer says the textual check was skipped.

If a head's object is missing from the checkout, the pair is `unknown`, never clean. All git runs are async through `d.git` and never block the event loop (the P2 lesson from the C1 review, `acceptfile.ts`). Each run has a 10 s limit, the receipt as a whole 20 s, and at most 24 pairs. If the limit is reached, the rest are `unknown (time)`.

*Where it runs.*

- **On demand, before a gate.** `cli.mjs train clash --app <app> (--head <sha> | --slip <file>) [--json]` asks the server (control op `cars-clash`) and runs git in the caller's own checkout. A coordinator runs it before its full checks or its slip. An integrator runs it while forming a train. The output is one line per clash, `MP-6610 (train 1206b, riding): conflict in src/a.ts, src/b.ts`, or `no clash with 7 queued cars`. The exit code is always 0 for an answer and 2 for a usage error, because the answer is advice.
- **At receipt.** The integrator's `received` runs the same query in `precheck`, outside the set queue and next to `unlanded` (`carbook.ts:338`). The result goes on the car file as `clash` (pairs, kinds, paths, and when computed) and into the `train_car` answer. The coordinator's `received` notice adds one line: `clashes: MP-6610 conflict (src/a.ts)`. The car row adds `⚠ clash MP-6610`.
- **When a queued car ends**, the stored clashes of the remaining cars that name it are dropped at the next `cars-rows` build. The query does not rerun.

*Advice, not a guard* (decision D7). No receipt and no train open is refused for a clash. The integrator decides: it can put the cars on different trains, use `departs: after <car>`, or return one. A train's own assemble stays the authority.

**Failure modes.**

| Case | Behaviour |
|---|---|
| Base not known in the checkout | The merge base is taken between X and Y directly. The answer says the base was not read. |
| Submodule apps | Compared only within the same submodule repository (`carRepos`). |
| A car rebased since its receipt | Its stored head is what the book compares, so the query is about the cars as received. A new head is a new life, and the query runs again then. |
| Large diffs | `--name-only` keeps the output small. 5,000 paths per car is the most compared, and past that the pair is `files (large)`. |
| A clean merge-tree that is still a logical conflict | Not detected. The train's gate catches it. The docs say what the query cannot see. |

**Tests.**

- `tests/clash.test.ts`: the pure kinds table (ticket, branch, files, conflict, unknown).
- `tests/clashgit.test.ts`: a temp repo with real git. A text conflict, a disjoint pair, a missing object (`unknown`), and the time limit through a fake `git` that sleeps.
- `tests/carbook.test.ts` (extended): a receipt stores `clash`, the notice line, and the row marker. An ended car drops out of other cars' clashes.
- The CLI's output and exit codes.

**Size.** About 250 lines of source and 250 of tests. Docs: the merge-train section (Car rows, Commands) plus the twin, and the commands page.

## 4. Tasks

### 1. Job wire, ledgers, delivery, and the `link_job` skeleton

- **Files:** `src/link/jobwire.ts` (new), `src/link/kinds.ts` (ninth field), `src/link/holdertypes.ts` (caps), `src/link/holdjob.ts` (new: send, take, and the dispatch for both kinds), `src/jobs/ledger.ts` (new), `src/server/jobdeliver.ts` (new), the `link_job` tool (`status`, `cancel`, `list`), `tests/link/vectors.json`.
- **Acceptance:** `npm run test:one -- tests/link/jobwire.test.ts`, `npm run test:one -- tests/link/holdjob.test.ts`, `tests/tools-budget.test.ts`, `tests/imports.test.ts`, `npm run check`.
- **Depends on:** none.
- **Workspace:** isolated worktree `feat/link-jobs`.

### 2. A4 runner and `link_job run`

- **Files:** `src/server/jobrun.ts`, the `cli.mjs job exec` subcommand, the box `jobs` config reader, the board section, `unit-status` rows, and docs.
- **Acceptance:** `npm run test:one -- tests/jobrun.test.ts`, then `tests/jobtool.test.ts`, then `npm run check`, then one live box check.
- **Depends on:** task 1, committed.
- **Workspace:** sequential on `feat/link-jobs`.

### 3. A3 provider, approval, and `link_job evidence`

- **Files:** `src/server/evidencerun.ts`, `src/server/evidenceapprove.ts`, the `evidence` config reader, and docs.
- **Acceptance:** `npm run test:one -- tests/evidencerun.test.ts`, then `tests/evidenceapprove.test.ts`, then `npm run check`.
- **Depends on:** task 1, and task 2 only for the shared tool file, so it runs after task 2 on the same branch.
- **Workspace:** sequential.

### 4. C2 clash query

- **Files:** `src/train/clash.ts`, `src/server/carclash.ts` (the git side and the control op), hooks in `carbook.ts` `precheck` and `setNow` (kept small, because `carbook.ts` is at 514 lines), `carfacts.ts` rows, the CLI, and docs.
- **Acceptance:** `npm run test:one -- tests/clash.test.ts`, then `tests/clashgit.test.ts`, then `tests/carbook.test.ts`, then `npm run check`.
- **Depends on:** none.
- **Workspace:** isolated worktree `feat/car-clash`, in parallel with tasks 1 to 3.

Every task updates `docs/how-it-works.md` and its zh-TW twin line for line, plus `site/src/content/docs/reference/commands.md` and its twin. The parent runs `npm test` once at the join.

## 5. Risks and open questions (not the boss's)

- The relay's envelope cap is in straw-relay. A 128 KiB file is within today's 192 KB `tower` text, but the relay's limit should be read before task 1. If it is lower, the file shrinks to fit, and nothing else changes.
- `caps` holds 32 entries, and this design adds two (`job.v1`, `serves:evidence`), for 22 of 32. More capabilities later would need a list in a field of its own.
- Fields 5 to 9 of `tower` now carry four different add-ons. A tenth should go into one tagged extension field instead. This is noted for whoever adds the next one.
- Merge-tree needs git 2.38. The Mac has 2.54, and Ubuntu 24.04 boxes have 2.43.

## Decisions for the boss

Each one is about authority, data access, or a guard. The recommendation comes first.

- **D1. Who defines what a box runs for a job.** Recommended: the box's own `config.json` `jobs` (its admin, through ansible), named jobs only, with `ref` as the only input. Alternatives: the repository's `apps.json`, which any agent that merges can change, or a free-form command at `dispatch`, which is no more authority than a `dispatch` ally run but has no name to audit.
- **D2. Which boxes take jobs, and from whom.** Recommended: unattended boxes only, and only from a controller that the box trusts at `dispatch` now. A held box takes jobs only from its holder, as with pool items. An attended teammate never runs a job.
- **D3. Does a running job count against the box's cap like a worker?** Recommended: yes. It uses the job's declared points (default 1) through the same admission and pool-claim counting, and waits in the queue when there is no room. This is your A4 wording, restated so the default points are on record.
- **D4. How each evidence query is approved, and what makes it safe.** Recommended: by default (`approve: standing`), the Mac's standing main approves each query after reading it in full, and the request falls back to your card after 30 minutes. `auto` only for a target whose `argv` uses a read-only database login, which is the real guard, since sb does not filter SQL. Never declare a production target.
- **D5. Who may request evidence.** Recommended: any roster member of a team that binds the project (`requesters: "team"`), with no raise of the Mac's `link.trust` for the boxes. The alternative is a device list in the Mac's config.
- **D6. Query results on the boxes.** Recommended: accept it. Results stay 7 days on the box at mode 600, end-to-end encrypted on the relay. The full file and the query text stay on the Mac (7 and 14 days), and an audit log without rows is kept there.
- **D7. Is a car clash advice or a refusal?** Recommended: advice only, at the query, at receipt, and on the car row. No receipt and no train open is refused. The integrator splits or orders the cars. Revisit after a few weeks of clash data if conflicts still reach assemble.

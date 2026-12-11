# Stacked trains: the next train gates on the head of the one merging (2026-12-11)

Status: proposed 2026-12-11 on sb 0.160.0 (`origin/main` 3c820261). Nothing is built. Revised after review (P0=0 P1=1 P2=10 P3=4, all fixed here). §9 holds the four questions that are the boss's; everything else is decided here, with its reason.

## Boss words (binding)

> 12/10: 「加大每班＋接力發車都做（建議）」

This record is the relay departure (接力發車) half: stacked trains of depth 1, `integration.overlap: 1` per app in `apps.json`, off by default, v3 first. Bigger trains are a budget change in the project's `apps.json` and need nothing here.

Standing rules this design keeps: a car lands once and no landing is back-filled (boss 12/05, 「不補記，讓它過期」, `server/carjoin.ts`); a received car survives a restart without a resend (boss 12/04, `server/carrehydrate.ts`); a train is taken back only on the manifest it opened with (boss 12/03, `train/takeback.ts`); between the four car notices nothing new is sent, rows show the rest (boss 11/28, [car rows](2026-11-28-car-rows.md)); a departed train keeps the settings it departed with ([advisor](2026-12-06-integration-advisor.md) B.5); `board.json` keeps the schema every version reads (SBR-F001).

## Why

The 12/09 remeasure (`~/projects/moldplan-center/scratch/delivery-speed/remeasure-2026-12-09.md`, clean v3 trains after 12/04, n = 14) has v3 cars waiting 820 min median from receipt to departure, because v3 trains run one after another. One v3 train is about 62 min of pre-merge work (assembly, review, full gates; 40 of it the box 2 gate wall, 89 % of that lock wait) and then 51 min of the merge bot's MR pipeline. Today's overlap (`integrating` train step 1; `prompts/train.md`) lets train N+1 assemble on the base while N merges, but N+1 must re-cut after N lands and run its full gates again on the re-cut head, so the gate time stays in the serial line.

Stacking moves N+1's gates into N's MR pipeline: N+1 assembles on N's head and gates there; once N has merged, N+1 merges the new base tip into its stacked head (the re-cut), and when the re-cut tree is the tree it gated, the gates stand. The serial unit per train drops from about 62 + 51 min to about max(62, 51) min plus a re-cut of a minute or two.

## 1. When N+1 may stack, and the lane

**Words.** A train is *ready to merge* when its current round has an assemble that passed with a head, and, for each `full-check` and `review` name of that round, the newest completed step of that name that is not void completed `passed` on that head (for a stacked train: on its re-cut head, or on its stacked head with the re-cut's tree `same`, §3). A failed step followed by a passed rerun of the same name is ready; a pass followed by a newer failure is not. A train is *stacked* while its current round began on another train's head and has not re-cut. Its *base train* is the train it stacked on.

**When.** A train of an app with `overlap: 1` (from its own departure snapshot, `train/departure.ts`) may start a stacked assemble on train N when all of these hold:

- N is of the same project and app, with a code earlier than its own (`compareCodes`), its board live (not stale, unreadable or ended), and its `stack.json` (§2) *current*: readable, its `round` equal to the board's round, and not older than `board.updated`. A `stack.json` that is missing, unreadable or not current is *unknown*.
- N is ready to merge, and the head its `stack.json` names is the head the assemble names.
- N's `stack.json` shows no passed merge yet (else there is nothing to stack on: assemble on the base).
- No other train of the app that is not ended (live or stale) is stacked, broken (§4), or unknown. An unknown train holds its app's lane and blocks this rule, as an unreadable board holds everything today. Depth 1: N itself may have been stacked, but then it has re-cut, so at most one unmerged train is ever below a stacked one.

Since N's lane frees when its full gates pass (`prompts/train.md`: `lane` from `assemble` to `full-check`), the integrator needs no new departure rule: "depart when the lane is free" (`prompts/integrator.md`) already opens N+1 while N merges. N+1 then chooses at its assemble: stacked on N when N is ready to merge and not merged, on the base otherwise. A stacked assemble that does not meet the rule is refused; an assemble on the base is never refused for stacking reasons (in an `overlap: 0` app, or by choice, today's overlap stays as it is).

**Lane.** A stacked train holds its app's lane from its stacked assemble until its re-cut passes or it starts a new round, whatever its steps declare (`holding` in `train/waits.ts` adds the app to `lanes` while `stack.state` is `stacked` or `broken`, or while the train's `stack.json` is unknown; a `train clear --lane` of a stale train releases it, as for step holds, and records the clear in that train's `stack.json` as `cleared: true`). A stacked train whose derived lane was cleared reads `broken` when it is revived: it must start a new round, so it can never become a second stacked train beside one that stacked on N after the clear. This is what makes "exactly one stacked train per app" hold without a counter: N+2 waits on N+1's lane, so it cannot stack on N, nor on N+1 until N+1 has re-cut. N never waits on N+1 for a lane or a base, since those waits look only at earlier codes (`holders`, `before`).

**Locks.** None new. N+1's full gates take the project's heavy locks as any train's do, so N can wait on a heavy lock N+1 holds: lock waits do not follow code order. There is no cycle, because the gate wrapper takes a lock only after every other wait of its step has cleared, and N+1 never holds a lock while it waits on N: `spec.lock` and `spec.load` are refused on a step with `spec.recut` (the re-cut is git work).

## 2. Base and assembly, and what the board records

**Assembly.** N+1 cuts `train/<N+1>` from N's head B (N's local `train/<N>`, which every worktree of the repository shares) and merges its cars as `## Train assembly` says. It pushes nothing to `pre-dev/<N+1>` before its re-cut: that branch would hold N's unmerged commits.

**The steps.** Kinds stay as they are (`KINDS` in `train/spec.ts`); two optional spec fields are added, on `assemble` steps only:

| Step | `spec` | Check | Passes when (the guard, besides the check's own rule) |
|---|---|---|---|
| Stacked assemble | `stack: { on: <N code>, round: <N's round>, head: <B, 40 hex> }` | `git`, `contains` ⊇ {B, every car head} | §1's rule holds again, N's `stack.json` is current and still names B in that round, and no car head of N+1 is an ancestor of B (else N+1 would carry and land an N car a second time) |
| Re-cut | `recut: { from: <S, the stacked head> }`; `removed`, `lock` and `load` refused | `run` (recommended: the gate wrapper waits for N, below) or `git`; `result.head` = R, `result.onto` = D (the base tip merged in) and `result.tree` are required | §3, on `result.onto`, `result.head` and `result.tree` |

The frozen spec names only S, so its `specHash` is known when the step is written; D exists only after N merges and goes in the result (`RESULT_FIELDS` gains `onto` and `tree`, `SPEC_FIELDS` gains `stack` and `recut`).

**The re-cut's method.** R is S with D merged in: on `train/<N+1>`, `git fetch origin <base>` (the base from `departedBase`, the app's `integration.base` in the departure snapshot), then `git merge --no-ff <D>`, where D is the fetched tip. This keeps every commit of S (conflict resolutions, regenerated v3 migration copies, the `squash.py slim` commit, P3 fixes), so S and R differ only by what D brought beyond B. The fetch runs inside the re-cut's `run` step, in the wrapper process, never on pi's main thread. A merge conflict fails the re-cut, and the train starts a new round (§4); a re-cut never drops a car, so `spec.removed` on it is refused.

The re-cut is a second assemble of the same round, so §3.5 of the [train workers spec](2026-11-07-train-workers.md) (a new round voids the passed steps of the old head) does not void the gates on S. The guard's "the round's other steps wait for its assemble" rule (`trainguard.ts` `step`) is satisfied by the stacked assemble.

**Waiting for N.** `stepWaits` (`train/waits.ts`) gains a wait `{ base: { train: <N>, round: <r>, head: <B> } }` for a step with `spec.recut` (N, r and B from N+1's own `stack.json`, since the frozen re-cut spec names none of them): it holds while N's `stack.json` does not show a passed merge of B in round r and N's board shows no `landed` end. It ends at once as broken (§4), with the broken refusal, when N's current `stack.json` names a head other than B or a round other than r, or N ended without landing; N+1 does not wait through N's new round. The gate wrapper (`server/traingate.ts`) prints it as `waiting: base 1211a merging (3f2c1d0a9b8e)` and starts the re-cut (fetch, then merge of D) when it clears; `waitingTrains` counts it, so the page's mutual-wait count includes a stacked train. It is never written into `board.json` (the writer filters it as it filters `lock` waits), because an older reader would refuse the board.

**What the board records.** `board.json` is unchanged. Each train's guard writes, at the same `publish` as its board (`trainguard.ts`), `<state>/trainboard/<project>/<code>/stack.json` (private, at most 4 KB, `writePrivate`):

```json
{ "v": 1, "app": "rest-api-v3", "round": 1, "head": "<the current round's assemble head; R after a re-cut>",
  "ready": true, "merged": false, "red": false,
  "removedHeads": ["<40 hex>"], "removedUnknown": false,
  "stack": { "on": "2026-12-11-a", "round": 1, "head": "<B>", "recut": "<the re-cut step id>", "state": "stacked", "tree": "same", "onto": "<D>", "cleared": false } }
```

`ready` is §1's word; `merged` is a `merge` step of the current round completed `passed` on `head`; `red` is a failed `ci` or `deploy-verify`, or any `rollback`, in the current round. `removedHeads` is the union, over all rounds, of the heads of the cars the train removed, each taken from the manifest's heads (not from `removedOf`, which reads only the current round, nor from `BoardRemoved.head`, which is optional); `removedUnknown` is true when a removed car's head is not in the manifest. `stack` is there only while the current round began stacked; `state` is `stacked`, `broken` (§4), or `recut` (then `tree` and `onto`); `recut` names the re-cut step once it is written. A reader counts the file only when it is current (§1); otherwise the train is unknown. Every train writes the file, stacked or not, so any train can be a base. A train on an older sb writes none, and nothing can stack on it (the refusal says so). `readTrainboards` (`train/board.ts`) reads it into the `BoardRead`, and `factsOf` carries it into `TrainFacts` as `app` and `stack` (internal fields, no file schema); `FactStep` gains `outcome` and `recut` (true on the step `stack.recut` names), so `waitingTrains`, `train status` and car rows can tell the re-cut without a spec. The two files are separate atomic writes, and `publish` swallows a write error after one warning; the freshness rule is what keeps a lagging or missing `stack.json` from reading as a fact.

## 3. Which gates stand after N lands: the tree rule

At the re-cut's completion the guard checks, in the re-cut's `cwd`, with the train's git, on `result.onto` = D and `result.head` = R. Every ancestry question uses the hardened `isAncestorIn` of `trainguard.ts` (replace objects off, no graft file; RD0801-F002, R0802-F003). The guard does no fetch:

1. B is an ancestor of D, and D is an ancestor of, or equal to, the tip of the base on the remote. The base is `departedBase` (the app's `integration.base` as departed); the tip is read with `git ls-remote` as CarLanding reads it (`carlanding.ts`, `carmirror.ts`), or by asking the server's landed check over `env.cars`, never from `refs/remotes/origin/<base>`, which the train's own shell can write. This is git's word, not N's board, so a wrong `merged` on N's board cannot let N+1 through.
2. D and every kept car head are ancestors of R.
3. The tree verdict: first `S^{tree}` and `R^{tree}` are compared, and equal trees are `same`. Otherwise `git --no-replace-objects diff-tree -r --no-renames --ignore-submodules=none --name-only -z S R`, with `GIT_GRAFT_FILE=/dev/null`, lists the paths that differ, so neither `diff.ignoreSubmodules`, a `.gitmodules` `ignore=all` nor `refs/replace` can hide a change. The verdict is `same` when every path is in the app's `integration.recutIgnore`, and `differs` otherwise. An entry is a path, or `path#field`. In the second form the path counts only when both blobs, read with `git --no-replace-objects cat-file blob` under the same environment, parse as JSON objects (at most 1 MB) that are equal once that top-level field is removed. `result.tree` must equal the verdict, and a wrong one is refused with the right one.
4. No kept car of N+1 has as an ancestor a head in N's `removedHeads` (§9 Q2b). When N's `removedUnknown` is true the re-cut is refused, since an unknown head cannot be checked.

In a round that began stacked, the guard refuses the start (`trainguard.ts` `step`, `status: in_progress`) of any `merge`, `ci`, `deploy`, `deploy-verify` or `land` step until the re-cut has passed, so a hand-off run under another kind (a `ci` step running `merge-gate.sh --bot`) cannot skip it. Then, at the start of a `merge` step:

| Gate of the round | Stands when | Else |
|---|---|---|
| each `full-check` name | the newest completed step of that name that is not void is `passed`, and on R, or on S with `tree: same` (a newer failed rerun on R is not overridden by an older pass on S) | run it again on R |
| `review` | the same rule: the newest non-void completed review is `passed`, on R or on S with `tree: same` (§9 Q4) | a delta review on R (`integrating`: only the delta when no new conflict) |
| the merge step itself | its `on.head` is R | refused |

Why the rule is sound: S was gated, and R is what goes to the merge bot. When their trees are equal apart from declared release metadata, the gates ran on the content that merges. Whether develop moved by more than N is the same question: any other change between B and D shows up in the S-to-R diff. v3 needs `recutIgnore: ["CHANGELOG.md", "package.json#version"]`, because every v3 merge is followed on `develop` by a `chore(release)` commit that touches exactly those (checked on `develop`: `db624e028d` after `bb81782607`, `2 files changed`). The rule matches the project's own one-car gate reuse (`references/gates.md` step 2 of moldplan-center's `integrate` skill).

`D7` of the train workers spec says kinds decide nothing; this rule makes an exception, for stacked rounds only. `merge`, `ci`, `deploy`, `deploy-verify` and `land` are the phase after the gates, and `full-check` and `review` are the gates. Reason: merge order and gate validity are the only things stacking can break, and the kinds are a closed set whose meaning is fixed (§6.2 there). Unstacked trains keep today's behaviour: sb does not check their gate heads.

## 4. Failure paths

A stacked round is *broken* when N's `stack.json` names a head other than B, or N ended without landing B (`end.json` `none`, or a `land` completed `failed`). `stack.state` reads `broken`, the derived lane hold stays, and the guard refuses the re-cut's start and the merge's start with `sb: base train <N> <what happened>; start round <r+1>: complete this round's open steps void (superseded), then assemble on <base>, or stack on <N>'s new head once it is ready to merge`. The new round follows §1's rule again, so it may stack on N's new head. The kept cars stay on N+1 without a notice (they were neither dropped nor returned). Its full gates run again on the new head, as for any new round.

| Case | What happens |
|---|---|
| N fails a gate after N+1 assembled | N passed every gate before N+1 could stack, so what can still fail is N's merge, CI or deploy. A merge retried on the same head (a flake: `merge-gate.sh --bot` again): N+1 keeps waiting on its base wait. A car dropped and a new round: broken, as above. |
| N drops a car | N's head moves, so the round is broken and N+1 starts a new round. A car of N+1 whose head contains the dropped car's head is dropped by N+1 (`train_car dropped`, reason `its commits include car <ticket> that train <N> dropped`), so that car's commits cannot land through another car (§9 Q2b). |
| N red after its merge | A stacked round whose base showed `red` at any point, before or after N+1's re-cut passed, is broken (§9 Q2a): the guard refuses its re-cut and its merge, and that holds after N ends (rolled back, or a revert or fix-forward train went out). N+1 starts a new round on the base, and its gates run again on content without N's reverted change. N+1's guard records the red in its own `stack.json` (`state: broken`) when it first reads it, so N's end cannot erase it. |
| The re-cut's merge of D conflicts | The re-cut fails; the round is broken and N+1 starts a new round. |
| N is taken back (sb server restart, `takeBack`) | N keeps its code, manifest, board and session, so B and N's `stack.json` are unchanged and N+1 notices nothing. A take-back that is refused leaves N to `boss_revive_main` (same code) or `train end`: `--outcome landed --commit` lets N+1's base wait clear, and git decides at the re-cut; `--outcome none` breaks the round. |
| N goes stale (its session died) | N+1 keeps waiting; a merge already handed to the bot may still land B, and the re-cut then passes on git's word. A stale N+1 keeps its derived lane until it is revived or `train clear --lane`; revived after a clear, it reads broken (§1). |
| N's or N+1's `stack.json` missing, unreadable or behind its board | The train is unknown: it holds its app's lane, nothing may stack on it or beside it, and a base wait on an unknown N keeps waiting (it does not clear). |
| sb server restart with both open | Nothing about stacking is in the server's memory: it is in the two trains' todo lists, boards and `stack.json`. See §7 for the cars. |
| N+1 fails while N still merges | Ordinary red handling inside N+1: bisect its own cars, drop the guilty one, new round, stacked again on B when N is still ready to merge and not merged, else on the base. N never reads N+1. |

A stacked train never sets a state on N's cars and never carries them: `train_car` refuses a car outside its manifest and joins (today's rule), and `carrier: <N+1>` for an N car is refused because N+1's open does not list its head (today's rule). The landed check of N+1's cars is the server's own git check, as before.

Urgent and fix-forward trains wait for the lane as they do today; a stacked train holds it longer, until its re-cut, which may be more than N's 51-minute merge. When a fix-forward cannot wait, the project's `## Urgent lane` may tell the stacked train to start a new round on the base after the fix. Whether sb may break a stacked round on its own for an urgent train is §9 Q3.

## 5. Hand-off order: nothing merges out of order

- N+1 cannot start a `merge`, `ci`, `deploy`, `deploy-verify` or `land` step before its re-cut passed, and its re-cut cannot pass before B is on the remote base (§3 check 1). So N+1's MR is cut from a base that already holds N.
- N's steps never wait on a later train, so N+1 cannot delay N.
- The merge step's `on.head` must be R, so the head N+1 hands over is the one checked against S.
- The project skill's timing rules on top stay the skill's (v3: hand off after N's `release` job; other apps: after N's `Deploy verify`); sb enforces only "after N's merge is on the base" and "not while N is red".
- What sb cannot stop is a push or hand-off outside a step (a bare `git push` in bash). `prompts/train.md` says no push to `pre-dev/<code>` before the re-cut. The merge bot's own queue is the last check.

## 6. Config, advisor, board and GUI

**Config** (`train/appsconfig.ts`, per app only):

| Field | Values | Refusal |
|---|---|---|
| `integration.overlap` | `0` (default) or `1` | `sb: <file>: app <a>: integration.overlap must be 0 or 1, not <v>`; at the top level: `integration.overlap is set per app` (so one app turns on at a time, v3 first) |
| `integration.recutIgnore` | up to 16 entries, each `relative/path` or `relative/path#<top-level key>`; no leading `/`, no `..`, no `\` | per bad entry; any entry while `overlap` is not 1: `integration.recutIgnore needs integration.overlap 1` |

`validateApps` checks both, so `train check`, the train open and the future `sb config validate` refuse alike; `appIntegrationOf` returns them in `AppIntegration` (`overlap: 0 | 1`, `recutIgnore: string[]`). The departure snapshot copies the app's whole `integration`, so a train keeps the `overlap` it departed with (B.5). For moldplan-center v3 the change is `"overlap": 1, "recutIgnore": ["CHANGELOG.md", "package.json#version"]`, made after the release that ships this.

**Overlap needs a merge that keeps B.** B must be an ancestor of the base after N merges: a merge commit or a fast-forward. An app whose merge squashes or rebases can never re-cut, so its trains would always start a new round; `prompts/apps-config.md` says to keep `overlap: 0` there.

**Advisor** (A.4 of the advisor spec, not built yet): its proposal writes no `overlap`. Turning overlap on needs the app's queue numbers, which the advisor's signals do not read. When `sb config` is built, `show` lists `overlap` and `recutIgnore` with their defaults, and their kind is §9 Q1's answer.

**Board, status, rows, GUI:**

- `train status` (`server/traincmds.ts`): one line per stacked train, `stack: on 1211a @ 3f2c1d0a9b8e, stacked` / `re-cut onto <D12>, gates kept` / `re-cut, gates rerun` / `broken: <why>`; `--json` carries `stack.json`.
- Yard (`server/trainyard.ts` `readYards`, `train/yardview.ts` `YardTrainRow.stack`) and the train card (`gui/trains.ts` `TrainView.stack`): a chip `on 1211a` / `re-cut: gates kept` / `re-cut: gates rerun` / `base broken: new round` (zh-TW 「疊在 1211a 上」「重切：沿用檢查」「重切：重跑檢查」「底車失效：開新一輪」); the demo (`gui/demo-trains.ts`) gains a stacked pair, and README.md and README.zh-TW.md gain its screenshot from `npm run gui:demo`.
- Car rows (`train/carfacts.ts`, `carline.ts` `waitWords`): a stacked train's car reads `🚂 1211b ▰▰▰▱ full-check · on 1211a`, and while the base wait holds `· waits 1211a`, as a lane wait does.

## 7. Car fates and resend lists across the two trains

Each car rides one train at a time, and only that train or its integrator sets its state. Stacking adds no state and no notice.

- **N+1's cars** get the four notices as on any train. A broken round or a re-run of gates sends nothing; the row shows it (boss 11/28). A car dropped for containing a car N dropped gets the usual `dropped` notice with that reason and evidence.
- **N's cars** are N's alone. N+1's stacked head contains their commits, but N+1's board lists only its own cars (`board.cars` from its manifest), so N+1's landing never counts as theirs: `trainRestartRule` (`server/carrestartrule.ts`) treats a received car as landed only when its head is on the final board of a train that landed, and that board is N's own. If N lands and dies before its `land`, N's cars stay received and on the integrator's private resend list (0.159.1), and nothing back-fills them (boss 12/05).
- **Restart with both open.** `carrehydrate.ts` takes back the received cars of both trains on the usual checks (boss 12/04). `trainRestartRule` holds each with `car on open train` while its own train has no end and no completed `land`. A car whose train board is missing or mismatched is held, then put on the resend list after 30 s (0.159.1). No rule reads `stack.json`, so a restart cannot move a car between the trains.
- **Joining** (boss 12/05): a car may join N+1 while it is still forming, which is before its first assemble, stacked or not. After that the refusal is today's `train <code> already assembled`. A new round reopens nothing.
- **Take-back:** the manifest carries no stack line, so `takeBack` and `openingFacts` are unchanged. A train's stacking lives in its own steps.

The test of §8 slice S6 pins each of these, so a later change cannot silently move a car.

## 8. Slices

Each slice starts with its red tests and its anchor is `npm run test:one -- <its tests>` plus `npm run check:fast`. S1 to S8 go out in one release: a config that turns stacking on before the guards exist would let a train stack unchecked. The parent runs `npm run check` and `npm test` once at the join.

| # | Change | Files | Red tests first | Depends on |
|---|---|---|---|---|
| S1 | `overlap` and `recutIgnore` in `validateApps`, `appIntegrationOf`, `AppIntegration` | `src/train/appsconfig.ts`, `prompts/apps-config.md` | `tests/appsconfig-overlap.test.ts`: `2` refused; top-level `overlap` refused; `recutIgnore` with `overlap 0` refused; `../x`, `/x`, `a#b.c` refused; `package.json#version` accepted; a departure snapshot keeps `overlap: 1` after the funnel's file says `0` | none |
| S2 | `stack.json`: written at `publish` (with `round`, `stack.on`/`round`/`head`/`recut`, `removedHeads`, `cleared`), read by `readTrainboards` with the freshness rule, `TrainFacts.stack` and `app`, `FactStep.outcome` and `FactStep.recut`; the derived lane hold in `holding` (stacked, broken, unknown); the `base` wait in `stepWaits`, filtered from `board.json`; `train clear --lane` reads `stack.json` so it can release the derived lane | new `src/train/stack.ts` (`stackOf`, `readyToMerge`, `writeStack`, `readStack`), `src/trainguard.ts` (`publish`), `src/trainboard.ts` (`buildBoard`: the wait filter), `src/train/board.ts`, `src/train/waits.ts`, `src/server/traincmds.ts` (`clear`) | `tests/train-stack-facts.test.ts`: the file written from a todo list (ready with a failed-then-passed rerun, not ready with a passed-then-failed one, merged, red, stacked, recut); `removedHeads` across two rounds, `removedUnknown` for a head the manifest lacks; a board with it still passes the old validator byte for byte; a train with no file, a file of another round, or one older than `board.updated` is unknown and no base. `tests/train-stack-waits.test.ts`: a stacked train and an unknown train hold the lane with no declaring step; `train clear --lane` releases a stale stacked one and it reads broken when revived; N never waits on N+1 for a lane; the `base` wait clears on a passed merge of B or a `landed` end, and ends broken when N names another head or round; `waitingTrains` counts it | S1 |
| S3 | the stacked assemble: `spec.stack` in `validateStep` and `SPEC_FIELDS`; the start and pass rules of §1 | `src/train/spec.ts`, `src/train/stack.ts` (`stackStartRefusals`), `src/trainguard.ts` (`step`, `passRefusals`) | `tests/train-stack-guard.test.ts` (on `tests/train-guard-rig.ts`): refused with `overlap 0`, a base of another app, a later code, a base not ready, a base already merged, a base with no or a stale `stack.json`, a second stacked train, an unknown train of the app; an N+1 car head that is an ancestor of B refused; `spec.stack` on a non-assemble refused; passes with `contains` ⊇ {B} | S2 |
| S4 | the re-cut: `spec.recut` (`SPEC_FIELDS`), `result.onto` and `result.tree` (`RESULT_FIELDS`); `removed`, `lock`, `load` refused on it; §3 checks 1 to 4 with an injected git and remote tip; the wrapper's `base` wait | `src/train/spec.ts`, new `src/train/recut.ts` (`treeVerdict`, `recutRefusals`), `src/trainguard.ts`, `src/server/traingate.ts` | `tests/train-stack-recut.test.ts` (a real repository with an `origin`, built as `tests/train-car-rig.ts` builds its remotes): equal trees `same`; a release commit `same` with `recutIgnore`, `differs` without; a `package.json` dependency change `differs`; a submodule pointer change `differs` with `diff.ignoreSubmodules=all` set; a replaced tree is not `same`; B not on the remote base tip refused even when a local `refs/remotes/origin/<base>` was moved to it; a wrong `result.tree` refused with the right one; a car containing a head in N's `removedHeads` from an earlier round refused; `removedUnknown` refused; the specHash of the frozen re-cut is unchanged by its result. `tests/train-gate.test.ts`: the wrapper waits on `base`, starts when N's merge passes, and ends broken when N starts a new round | S3 |
| S5 | the phase after the gates of a stacked round: re-cut passed before any `merge`, `ci`, `deploy`, `deploy-verify` or `land` start, `on.head` R, the gate table of §3, `red`, `broken` | `src/train/recut.ts` (`mergeStartRefusals`), `src/trainguard.ts` | `tests/train-stack-merge.test.ts`: a merge before the re-cut refused (the out-of-order case), and a `ci` step before it refused; a full-check on S kept with `same`, required again on R with `differs`; a pass on S followed by a failed rerun on R refused; the review rule; a round whose base was red once refused after N ended; a broken base refused with the new-round word; a new round on the base merges as any train | S4 |
| S6 | cars across two trains: pin §7 (code changes only where a test is red) | `src/server/carrestartrule.ts`, `src/server/carjoin.ts`, `src/server/carbook.ts` if red | `tests/train-stack-cars.test.ts` (on `tests/train-car-rig.ts`, `sw.ctx()`): N+1 cannot set or carry an N car; after a restart with both open each car is held on its own train; N's landing with N+1's cars received leaves them received; N+1's landing marks no N car; joining N+1 after its stacked assemble refused | S5 |
| S7 | views: `train status`, yard row, train card chip, car rows, demo pair, README screenshots | `src/server/traincmds.ts`, `src/server/trainyard.ts`, `src/train/yardview.ts`, `src/train/carfacts.ts`, `src/carline.ts`, `gui/trains.ts`, `gui/demo-trains.ts`, GUI messages (`npm run gui:i18n`), `README.md`, `README.zh-TW.md` | `tests/train-stack-view.test.ts` (status text and JSON, yard row); `tests/gui-trains.test.ts` (chip per state, both languages); `tests/car-rows.test.ts` (`on 1211a`, `waits 1211a`) | S2 |
| S8 | prompts and docs | `prompts/train.md` (replace the overlap line: stack when `overlap: 1` and the base is ready, the re-cut as a `run` step, no `pre-dev` push before it, a broken round starts a new one; budget raised to the measured count), `prompts/integrator.md` (no change unless a test needs it), `docs/how-it-works.md` "Stacked trains" under Trains as their own workers and its zh-TW twin line for line, `site/src/content/docs/` merge-train guide in both languages, `docs/releases/<v>.md` | `tests/prompts.test.ts` (the new terms and the budget), `tests/twin.test.ts` | S5, S7 |

Outside this repository, and not this release's to do:

- pi-anchorloop's `integrating`: the train playbook's Overlap gains the stacked variant when Settings has `overlap: 1` (gates on the base train's head, the tree rule, no re-gate when `same`), and the seams reference lists the setting.
- moldplan-center's `integrate` skill: `references/assembly.md` Overlap and `references/gates.md` ("merge only if `git rev-parse train/<code>` still equals that SHA" becomes the tree rule for a stacked round); then v3's `apps.json` change above.

## 9. Open questions for the boss

| # | Question | Recommendation | Why it is the boss's |
|---|---|---|---|
| Q1 | Should `integration.overlap` and `integration.recutIgnore` be authority keys (a reason is required for each change, the change is logged, the workspace tower gets a heads-up), or tuning keys (any main may change them, logged)? | Authority keys. `overlap` decides whether a head that was not gated as merged may reach the merge bot. A `recutIgnore` entry tells sb to look away from part of a diff. | B.4 of the advisor spec classes keys by who may change them, without asking. |
| Q2 | Two refusals go beyond the approved flow. (a) A stacked round whose base train was red at any point after its merge is broken: its re-cut and merge are refused, even after N has ended, and it must start a new round. (b) A re-cut is refused while a car of N+1 contains a car that N dropped; the train then drops that car with a notice. Should sb refuse in both cases, or only warn and leave it to the project skill as today? | Refuse both. (a) A red base means N+1's gates ran on content that is being reverted or fixed; a rule that lapses when N ends would let those gates through after the revert, so the round breaks for good and a new round gates the content that stays. (b) Without it, a dropped car's commits land inside another car, and no notice says so. | Both are new guard refusals on the merge path; today sb checks neither for unstacked trains. |
| Q3 | May an urgent or fix-forward train break a stacked round automatically (sb marks it broken and frees the lane), or does the stacked train keep the lane until its re-cut, with the project's `## Urgent lane` telling it by hand? | Not automatically: keep the lane, and let the urgent lane's instructions tell the stacked train to start a new round. Why: an automatic break throws away N+1's gate time on every urgent train, while the hand path costs only the wait for one re-cut. | Which work goes first is a priority and authority call, not a design choice. |
| Q4 | May review results stand on a `same` tree, given that moldplan-center's `integrate` `references/assembly.md` step 4 reruns review after any head change? | Yes, on `same` only. Why: `same` means the reviewed content is the content that merges apart from declared release metadata, and a rerun would put the review back in the serial line stacking removes. | It changes that project's own rule, which only the boss sets; with No, `review` drops out of the §3 table's `same` column and a delta review on R always runs. |

Decided here, with the reason in the section named: D in the result, not the spec (§2: the spec is frozen before D exists); the re-cut is a `--no-ff` merge of D, never a replay (§2: keeps S's own commits); an unknown `stack.json` holds the lane (§1: fail closed); the trigger is "N is ready to merge" rather than "N's merge step started" (§1: the lane already frees at the gates, and N's head is known then); the stack is not on the manifest (§7: take-back and the open stay as they are); stacking facts go in a new `stack.json` (§2: SBR-F001); no new notices (§7: boss 11/28); the advisor proposes no overlap (§6); one release for S1 to S8 (§8).

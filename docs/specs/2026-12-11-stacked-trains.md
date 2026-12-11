# Stacked trains: the next train gates on the head of the one merging (2026-12-11)

Status: proposed 2026-12-11 on sb 0.160.0 (`origin/main` 3c820261). Nothing is built. §9 holds the two questions that are the boss's; everything else is decided here, with its reason.

## Boss words (binding)

> 12/10: 「加大每班＋接力發車都做（建議）」

This record is the relay departure (接力發車) half: stacked trains of depth 1, `integration.overlap: 1` per app in `apps.json`, off by default, v3 first. Bigger trains are a budget change in the project's `apps.json` and need nothing here.

Standing rules this design keeps: a car lands once and no landing is back-filled (boss 12/05, 「不補記，讓它過期」, `server/carjoin.ts`); a received car survives a restart without a resend (boss 12/04, `server/carrehydrate.ts`); a train is taken back only on the manifest it opened with (boss 12/03, `train/takeback.ts`); between the four car notices nothing new is sent, rows show the rest (boss 11/28, [car rows](2026-11-28-car-rows.md)); a departed train keeps the settings it departed with ([advisor](2026-12-06-integration-advisor.md) B.5); `board.json` keeps the schema every version reads (SBR-F001).

## Why

The 12/09 remeasure (`~/projects/moldplan-center/scratch/delivery-speed/remeasure-2026-12-09.md`, clean v3 trains after 12/04, n = 14) has v3 cars waiting 820 min median from receipt to departure, because v3 trains run one after another. One v3 train is about 62 min of pre-merge work (assembly, review, full gates; 40 of it the box 2 gate wall, 89 % of that lock wait) and then 51 min of the merge bot's MR pipeline. Today's overlap (`integrating` train step 1; `prompts/train.md`) lets train N+1 assemble on the base while N merges, but N+1 must re-cut after N lands and run its full gates again on the re-cut head, so the gate time stays in the serial line.

Stacking moves N+1's gates into N's MR pipeline: N+1 assembles on N's head and gates there; once N has merged, N+1 replays its cars onto the base, and when the replayed tree is the tree it gated, the gates stand. The serial unit per train drops from about 62 + 51 min to about max(62, 51) min plus a re-cut of a minute or two.

## 1. When N+1 may stack, and the lane

**Words.** A train is *ready to merge* when its current round has an assemble that passed with a head, and every `full-check` and `review` step of that round completed `passed` on that head (for a stacked train: on its re-cut head, or on its stacked head with the re-cut's tree `same`, §3). A train is *stacked* while its current round began on another train's head and has not re-cut. Its *base train* is the train it stacked on.

**When.** A train of an app with `overlap: 1` (from its own departure snapshot, `train/departure.ts`) may start a stacked assemble on train N when all of these hold:

- N is of the same project and app, with a code earlier than its own (`compareCodes`), its board live (not stale, unreadable or ended), and its `stack.json` (§2) readable.
- N is ready to merge, and the head its `stack.json` names is the head the assemble names.
- N's `stack.json` shows no passed merge yet (else there is nothing to stack on: assemble on the base).
- No other live train of the app is stacked or broken (§4). Depth 1: N itself may have been stacked, but then it has re-cut, so at most one unmerged train is ever below a stacked one.

Since N's lane frees when its full gates pass (`prompts/train.md`: `lane` from `assemble` to `full-check`), the integrator needs no new departure rule: "depart when the lane is free" (`prompts/integrator.md`) already opens N+1 while N merges. N+1 then chooses at its assemble: stacked on N when N is ready to merge and not merged, on the base otherwise. A stacked assemble that does not meet the rule is refused; an assemble on the base is never refused for stacking reasons (in an `overlap: 0` app, or by choice, today's overlap stays as it is).

**Lane.** A stacked train holds its app's lane from its stacked assemble until its re-cut passes or it starts a new round, whatever its steps declare (`holding` in `train/waits.ts` adds the app to `lanes` while `stack.state` is `stacked` or `broken`; a `train clear --lane` of a stale train releases it, as for step holds). This is what makes "exactly one stacked train per app" hold without a counter: N+2 waits on N+1's lane, so it cannot stack on N, nor on N+1 until N+1 has re-cut. N never waits on N+1, since waits look only at earlier codes (`holders`, `before`).

**Locks.** None new. N+1's full gates take the project's heavy locks as any train's do; the re-cut is git work with no `load`.

## 2. Base and assembly, and what the board records

**Assembly.** N+1 cuts `train/<N+1>` from N's head B (N's local `train/<N>`, which every worktree of the repository shares) and merges its cars as `## Train assembly` says. It pushes nothing to `pre-dev/<N+1>` before its re-cut: that branch would hold N's unmerged commits.

**The steps.** Kinds stay as they are (`KINDS` in `train/spec.ts`); two optional spec fields are added, on `assemble` steps only:

| Step | `spec` | Check | Passes when (the guard, besides the check's own rule) |
|---|---|---|---|
| Stacked assemble | `stack: { on: <N code>, head: <B, 40 hex> }` | `git`, `contains` ⊇ {B, every car head} | §1's rule holds again, and N's `stack.json` still names B |
| Re-cut | `recut: { from: <S, the stacked head>, onto: <D, the base tip it replayed onto> }` | `run` (the replay, recommended: the gate wrapper waits for N, below) or `git`; `result.head` = R is required | §3 |

The re-cut is a second assemble of the same round, so §3.5 of the [train workers spec](2026-11-07-train-workers.md) (a new round voids the passed steps of the old head) does not void the gates on S. The guard's "the round's other steps wait for its assemble" rule (`trainguard.ts` `step`) is satisfied by the stacked assemble.

**Waiting for N.** `stepWaits` (`train/waits.ts`) gains a wait `{ base: { train: <N>, head: <B> } }` for a step with `spec.recut`: it holds while N's `stack.json` does not show a passed merge of B in N's current round and N's board shows no `landed` end. The gate wrapper (`server/traingate.ts`) prints it as `waiting: base 1211a merging (3f2c1d0a9b8e)` and starts the replay when it clears; `waitingTrains` counts it, so the page's mutual-wait count includes a stacked train. It is never written into `board.json` (the writer filters it as it filters `lock` waits), because an older reader would refuse the board.

**What the board records.** `board.json` is unchanged. Each train's guard writes, at the same `publish` as its board (`trainguard.ts`), `<state>/trainboard/<project>/<code>/stack.json` (private, at most 4 KB, `writePrivate`):

```json
{ "v": 1, "app": "rest-api-v3", "round": 1, "head": "<the current round's assemble head; R after a re-cut>",
  "ready": true, "merged": false, "red": false,
  "stack": { "on": "2026-12-11-a", "head": "<B>", "state": "stacked", "tree": "same", "onto": "<D>" } }
```

`ready` is §1's word; `merged` is a `merge` step of the current round completed `passed` on `head`; `red` is a failed `ci` or `deploy-verify`, or any `rollback`, in the current round. `stack` is there only while the current round began stacked; `state` is `stacked`, `broken` (§4), or `recut` (then `tree` and `onto`). Every train writes the file, stacked or not, so any train can be a base. A train on an older sb writes none, and nothing can stack on it (the refusal says so). `readTrainboards` (`train/board.ts`) reads it into the `BoardRead`, and `factsOf` carries it into `TrainFacts` as `app` and `stack` (internal fields, no file schema); `FactStep` gains `outcome`.

## 3. Which gates stand after N lands: the tree rule

At the re-cut's completion the guard checks, in the re-cut's `cwd`, with the train's git:

1. B is an ancestor of D, and D is an ancestor of, or equal to, `refs/remotes/origin/<base>` (fetched): N's head has reached the base. This is git's word, not N's board, so a wrong `merged` on N's board cannot let N+1 through.
2. D and every kept car head are ancestors of R.
3. The tree verdict: `git diff --no-renames --name-only -z S R` lists the paths that differ. The verdict is `same` when every path is in the app's `integration.recutIgnore`, and `differs` otherwise. An entry is a path, or `path#field`. In the second form the path counts only when both sides parse as JSON objects (at most 1 MB) that are equal once that top-level field is removed. `result.tree` must equal the verdict, and a wrong one is refused with the right one.
4. No kept car of N+1 has as an ancestor the head of a car that N's board lists in `removed` (§9 Q2b).

Then, at the start of a `merge` step in a round that began stacked (`trainguard.ts` `step`, `status: in_progress`):

| Gate of the round | Stands when | Else |
|---|---|---|
| each `full-check` name | its newest passed step is on R, or on S with `tree: same` | run it again on R |
| `review` | a passed review on R, or on S with `tree: same` | a delta review on R (`integrating`: only the delta when no new conflict) |
| the merge step itself | its `on.head` is R | refused |

Why the rule is sound: S was gated, and R is what goes to the merge bot. When their trees are equal apart from declared release metadata, the gates ran on the content that merges. Whether develop moved by more than N is the same question: any other change between B and D shows up in the S-to-R diff. v3 needs `recutIgnore: ["CHANGELOG.md", "package.json#version"]`, because every v3 merge is followed on `develop` by a `chore(release)` commit that touches exactly those (checked on `develop`: `db624e028d` after `bb81782607`, `2 files changed`). The rule matches the project's own one-car gate reuse (`references/gates.md` step 2 of moldplan-center's `integrate` skill).

`D7` of the train workers spec says kinds decide nothing; this rule makes an exception, for stacked rounds only. `merge` is the hand-off to the merge, and `full-check` and `review` are the gates. Reason: merge order and gate validity are the only things stacking can break, and the kinds are a closed set whose meaning is fixed (§6.2 there). Unstacked trains keep today's behaviour: sb does not check their gate heads.

## 4. Failure paths

A stacked round is *broken* when N's `stack.json` names a head other than B, or N ended without landing B (`end.json` `none`, or a `land` completed `failed`). `stack.state` reads `broken`, the derived lane hold stays, and the guard refuses the re-cut's start and the merge's start with `sb: base train <N> <what happened>; start round <r+1>: complete this round's open steps void (superseded), then assemble on <base>, or stack on <N>'s new head once it is ready to merge`. The new round follows §1's rule again, so it may stack on N's new head. The kept cars stay on N+1 without a notice (they were neither dropped nor returned). Its full gates run again on the new head, as for any new round.

| Case | What happens |
|---|---|
| N fails a gate after N+1 assembled | N passed every gate before N+1 could stack, so what can still fail is N's merge, CI or deploy. A merge retried on the same head (a flake: `merge-gate.sh --bot` again): N+1 keeps waiting on its base wait. A car dropped and a new round: broken, as above. |
| N drops a car | N's head moves, so the round is broken and N+1 starts a new round. A car of N+1 whose head contains the dropped car's head is dropped by N+1 (`train_car dropped`, reason `its commits include car <ticket> that train <N> dropped`), so that car's commits cannot land through another car (§9 Q2b). |
| N red after its merge | B is on the base, so N+1's re-cut can pass. Its merge is refused while N's `stack.json` shows `red` and N has not ended (§9 Q2a). Once N has ended (rolled back, or a revert or fix-forward train went out), N+1 starts a new round on the base, and its gates run again because the tree changed. |
| N is taken back (sb server restart, `takeBack`) | N keeps its code, manifest, board and session, so B and N's `stack.json` are unchanged and N+1 notices nothing. A take-back that is refused leaves N to `boss_revive_main` (same code) or `train end`: `--outcome landed --commit` lets N+1's base wait clear, and git decides at the re-cut; `--outcome none` breaks the round. |
| N goes stale (its session died) | N+1 keeps waiting; a merge already handed to the bot may still land B, and the re-cut then passes on git's word. A stale N+1 keeps its derived lane until it is revived or `train clear --lane`. |
| sb server restart with both open | Nothing about stacking is in the server's memory: it is in the two trains' todo lists, boards and `stack.json`. See §7 for the cars. |
| N+1 fails while N still merges | Ordinary red handling inside N+1: bisect its own cars, drop the guilty one, new round, stacked again on B when N is still ready to merge and not merged, else on the base. N never reads N+1. |

A stacked train never sets a state on N's cars and never carries them: `train_car` refuses a car outside its manifest and joins (today's rule), and `carrier: <N+1>` for an N car is refused because N+1's open does not list its head (today's rule). The landed check of N+1's cars is the server's own git check, as before.

Urgent and fix-forward trains wait for the lane as they do today; a stacked train holds it longer, until its re-cut. When a fix-forward cannot wait, the project's `## Urgent lane` may tell the stacked train to start a new round on the base after the fix.

## 5. Hand-off order: nothing merges out of order

- N+1 cannot start a `merge` step before its re-cut passed, and its re-cut cannot pass before B is on the remote base (§3 check 1). So N+1's MR is cut from a base that already holds N.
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
| S2 | `stack.json`: written at `publish`, read by `readTrainboards`, `TrainFacts.stack` and `app`, `FactStep.outcome`; the derived lane hold in `holding`; the `base` wait in `stepWaits`, filtered from `board.json` | new `src/train/stack.ts` (`stackOf`, `readyToMerge`, `writeStack`, `readStack`), `src/trainguard.ts` (`publish`), `src/train/board.ts`, `src/train/waits.ts` | `tests/train-stack-facts.test.ts`: the file written from a todo list (ready, merged, red, stacked, recut); a board with it still passes the old validator byte for byte; a train with no file is no base. `tests/train-stack-waits.test.ts`: a stacked train holds the lane with no declaring step; `train clear` releases a stale one; N never waits on N+1; the `base` wait clears on a passed merge of B or a `landed` end; `waitingTrains` counts it | S1 |
| S3 | the stacked assemble: `spec.stack` in `validateStep`; the start and pass rules of §1 | `src/train/spec.ts`, `src/train/stack.ts` (`stackStartRefusals`), `src/trainguard.ts` (`step`, `passRefusals`) | `tests/train-stack-guard.test.ts` (on `tests/train-guard-rig.ts`): refused with `overlap 0`, a base of another app, a later code, a base not ready, a base already merged, a base with no `stack.json`, a second stacked train; `spec.stack` on a non-assemble refused; passes with `contains` ⊇ {B} | S2 |
| S4 | the re-cut: `spec.recut`, `result.tree`; §3 checks 1 to 4 with an injected git; the wrapper's `base` wait | `src/train/spec.ts`, new `src/train/recut.ts` (`treeVerdict`, `recutRefusals`), `src/trainguard.ts`, `src/server/traingate.ts` | `tests/train-stack-recut.test.ts` (a real repository with an `origin`, built as `tests/train-car-rig.ts` builds its remotes): equal trees `same`; a release commit `same` with `recutIgnore`, `differs` without; a `package.json` dependency change `differs`; B not on `origin/<base>` refused; a wrong `result.tree` refused with the right one; a car containing N's removed head refused. `tests/train-gate.test.ts`: the wrapper waits on `base` and starts when N's merge passes | S3 |
| S5 | the merge hand-off of a stacked round: re-cut passed, `on.head` R, the gate table of §3, `red`, `broken` | `src/train/recut.ts` (`mergeStartRefusals`), `src/trainguard.ts` | `tests/train-stack-merge.test.ts`: a merge before the re-cut refused (the out-of-order case); a full-check on S kept with `same`, required again on R with `differs`; the review rule; refused while N is `red`; a broken base refused with the new-round word; a new round on the base merges as any train | S4 |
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
| Q2 | Two refusals go beyond the approved flow. (a) N+1's merge is refused while N is red after its merge. (b) A re-cut is refused while a car of N+1 contains a car that N dropped; the train then drops that car with a notice. Should sb refuse in both cases, or only warn and leave it to the project skill as today? | Refuse both. (a) A red base means N+1's gates ran on content that is being reverted or fixed. (b) Without it, a dropped car's commits land inside another car, and no notice says so. | Both are new guard refusals on the merge path; today sb checks neither for unstacked trains. |

Decided here, with the reason in the section named: the trigger is "N is ready to merge" rather than "N's merge step started" (§1: the lane already frees at the gates, and N's head is known then); the stack is not on the manifest (§7: take-back and the open stay as they are); stacking facts go in a new `stack.json` (§2: SBR-F001); no new notices (§7: boss 11/28); the advisor proposes no overlap (§6); one release for S1 to S8 (§8).

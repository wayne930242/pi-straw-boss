# Ship: register, join, deploy

The boss, 2027-01-01: 「不重複的程式碼應該盡量一次部署，最新的程式碼已經涵蓋舊的也可以盡量一起部署」, 「全部都走新流程…部署者獨立出來，只是不要像是現在這樣設計」, 「不需要走太複雜的設定」, 「用 api 登記喔，可以自動帶的不用叫 agent 要重新寫一次」, 「部署的註冊表可以可見」.

An agent that has finished a branch calls `ship` once, with no arguments. sb joins everything that is ready, tests it once, merges it, and deploys the newest version to each target. A list on the page shows where each piece is. It replaces the merge train, its integrator and the releaser.

## Why

Measured in one project over three weeks (414 landed trains). Hours from hand-over to live, on its two busiest apps:

| | App 1: median / slow tenth | App 2: median / slow tenth |
|---|---|---|
| Hand-over to live | 6.7 / 33.8 | 3.3 / 16.1 |
| of that, waiting for a train to open | 4.0 / 27.0 | 1.7 / 14.3 |
| Gates | 1.7 / 3.9 | 0.9 / 1.8 |
| Merged to live | 0.3 / 0.6 | 0.2 / 0.4 |
| Share spent waiting | 81 % | 84 % |

The same cars replayed. "Sum" is the hours of all cars together:

| Flow | App 1: median / slow tenth / sum | App 2: median / slow tenth / sum |
|---|---|---|
| Today | 6.2 / 17.2 / 2,185 | 3.4 / 18.7 / 2,979 |
| One bus, at most 4 cars | 7.4 / 21.6 / 2,584 | 4.2 / 20.4 / 3,275 |
| **This spec** | **3.4 / 10.3 / 1,274** | **2.0 / 5.7 / 897** |

- The order of the flows holds with reds halved and doubled; the replay does not predict one car's hours. Full gate runs do not fall (151 to 176, 202 to 217): the gain is waiting.
- From live on the test target to the first customer: 79 and 92 hours at the median; with a plan every Monday, Wednesday and Friday 29 and 28.
- Agents write about 2,300 words in 29 calls for one car today (60 trains, one integrator session). Here: one call without arguments.

Others ship the newest and skip the rest too: [Shopify's merge queue](https://shopify.engineering/successfully-merging-work-1000-developers), GitLab's [`resource_group` with `newest_first`](https://docs.gitlab.com/ci/resource_groups/), Uber's SubmitQueue (EuroSys 2019).

## Words

| Word | Means |
|---|---|
| entry | one finished head, `#12` in its repository |
| lane | the one place of a repository where entries are joined |
| join | one run of the lane: a base, some entries, one or more rounds |
| round | one joined head of a join; its gate and its read are bound to that head |
| version | what a join merged, `v41` in its repository |
| target | a place versions are deployed to |
| home | the computer whose sb server keeps the registry of a repository |

An app is a repository. A repository with several apps has one lane, since one push moves its base.

## Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | A join is a program of the sb server. A model reads the joined head, but for [one case](#the-read); a joiner starts only for a conflict or a red gate, a deployer only for a failed deploy. | No model while commands succeed. Every fact is sb's own. |
| D2 | sb starts reader, joiner and deployer as short tabs, not through the `subagent` tool. | That tool lives in a pi process; the server cannot load it (`src/hostpick.ts`). |
| D3 | `ready` needs no push. sb pins the commit in its own repository. | No network in the call, but for a commit in `needs`: that asks the remote what its base holds. |
| D4 | `gate` may be a list. sb runs all but the last step on each entry alone, before it can join. | The repository's guards run before the join, with no new setting and no agent's word. |
| D5 | An entry sb rates strict is refused until another session has reviewed it and said so with `ship`. A small repair after that needs no second review. | The tier predicts reds, so it belongs before the join. |
| D6 | `live` comes from git: the version's commit is an ancestor of the commit the target reports. | It covers skipped versions, deploys by others and stable cuts. |
| D7 | The todo's link stays `car:<sha>`. | The ledger knows it already. |
| D8 | Two repositories never move as one step. `needs` orders them; a circle is refused. | One side has to accept both forms in between. |

## Settings

`.straw-boss/ship.json`, in the repository. All of it is optional.

```json
{
  "base": "main",
  "gate": ["npm ci && npm run check:fast", "npm ci && npm test"],
  "targets": {
    "test": { "deploy": "scripts/deploy test", "read": "scripts/running test" },
    "site-a-staging site-b-staging": { "deploy": "scripts/deploy $SHIP_TARGET", "read": "scripts/running $SHIP_TARGET", "after": "test" },
    "site-a site-b": { "deploy": "scripts/deploy $SHIP_TARGET", "read": "scripts/running $SHIP_TARGET", "after": "$SHIP_TARGET-staging", "ask": "mon wed fri 17:00" }
  }
}
```

| Key | Without it |
|---|---|
| `base` | the remote's default branch; with no remote, the main checkout's `main` or `master` |
| `gate` | with a `package.json`: `npm ci && npm test` where there is a `package-lock.json`, `npm test` where it has no dependencies. Without one, the first that exists: `cargo test`, `go test ./...`, `dotnet test`, `make test`. In every other case (another package manager, no test script, nothing sb knows) sb guesses nothing and asks for `gate`. `[]` means no tests: the read alone decides, and the version says 沒有測試 |
| `merge` | sb pushes the base itself. Set it where a push is refused or only a bot may move the base |
| `targets` | none: an entry ends when it is merged |
| `deploy` | something else deploys (CI on merge): sb only reads |
| `read` | exit 0 of `deploy` counts, and the target says 未回讀 |
| `after` | the target takes what is merged. With it, only what is live on the target it names |
| `ask` | the target ships by itself. `true` means `mon wed fri 17:00`, local time |
| `name` | the page shows the target's key. `$SHIP_TARGET` is replaced in it |

A **first target** below is one with neither `after` nor `ask`. A key with several names gives each name a target; `$SHIP_TARGET` is replaced in `after` too. An `after` that names no target, or goes in a circle, is a wrong value, and so is a target named `lane` or `settings`, as sb's own stops have these names.

- **Where it is read:** at the tip of the base, never the entry's own copy, so an entry cannot change the gate it is judged by. Where the base has no such file, the untracked one in the repository's main checkout counts; for a submodule that is its folder in the umbrella.
- **`base` is fixed** when the repository is switched on. Changing it takes `/boss ship on` again.
- **A wrong file:** each joined head's `ship.json` is checked before the gate, and the entry that broke it comes back. If the base has a wrong one all the same, the last valid settings stay in force and the lead is told, so its repair can ship. With none valid yet nothing is joined, and the lane goes on by itself once the file reads well.
- **His yes to a target.** A target without `ask` is held until the boss presses yes once, on a card with its name, its command and its `after`, when: sb has never deployed there, its `deploy` changed, its `after` changed, came or went, or it had `ask` before. What he allowed is the command and its `after` together: without the `after` a version that ran nowhere else would go there. The card quotes what he allowed last beside what is there now, and settings put back as he allowed them ask nothing. One card holds the new and the changed targets of a repository. A target that had `ask` gets a card of its own, since that yes lets versions reach a customer without him from then on. `/boss ship on`, typed by him, shows them all and counts as that yes, but for a target that had `ask`.
- **How commands run:** `sh -c`, in a clean worktree of the version. It starts empty, without `node_modules`, so a gate installs what it needs itself; ignored files stay for the next run. A command ends when its shell does. What it left running in its group is ended, and its output is waited for 2 seconds at most, so a server that a gate starts holds up no lane. Where `heavy run` itself was killed, its program is ended the same way, known by its start time, which `heavy run` writes down for a lane alone (`SB_HEAVY_SLOT_BEGAN`). Each command gets `MSBUILDDISABLENODEREUSE=1`, unless the environment sets it, so that no build of another project runs on nodes that end with this one. It also gets `SHIP_REPO`, `SHIP_TARGET`, `SHIP_VERSION`, `SHIP_COMMIT`, `SHIP_PREVIOUS` (the commit that ran before, empty if the read named none), `SHIP_CLI` (sb's own `cli.mjs`) and `SHIP_ROOT`. A gate and `merge` also get `SHIP_BRANCH` (`ship/<version>`), which goes when the join ends. `SHIP_VERSION` is empty when an undo asks for a commit that stands for no version. `SHIP_ROOT` is a clean worktree of the umbrella at the tip of its default branch, one per command's worktree, which sb fetches and refreshes before each run; a shared main checkout can be far behind. Without an umbrella it is the command's own worktree.
- **Exit 75** is "not now": closed hours, a lock held elsewhere. sb asks again every 15 minutes, calls it no failure, and tells the lead after 2 hours for a gate or `merge` and 24 for a target. An undo that cannot start is told at once, since the failed version may still be there. That stop goes as soon as the command that said it ends otherwise or is no longer wanted, whatever else runs then. A command that breaks off twice after it is a stop of its own. Git that failed, or a checkout with changes, is no longer the reason as soon as the lane does not wait for that. The list and the plan show the command's last line, so that is also how a target says that another app has to be newer there first, or that a version is barred at one customer. Any other status but 0 failed.
- **A gate on a shared machine** takes its turn inside the command: `node "$SHIP_CLI" turn run --line box --what gate --est 20-40m -- scripts/gate`.
  Time in a line of sb does not count against the limits: sb finds the waiting entry by its process.
- **`read`** exits 0 only when the target is healthy, and prints the running commit: the first word of 7 to 40 hex digits that names a commit, after a fetch. A whole id of 40 digits ends the search. If git does not know it after a fetch, it counts as words, not as a commit. Exit 0 without a commit is no failed `read`: something runs there, and git does not know what, so the target is held ([Deploys](#deploys)). A target that knows only its version prints the commit of its tag: `git rev-list -n 1 "v$version"`.
- **A stable cut** for customers belongs in the `deploy` of the first target after the test target. It may live on another branch, as long as it contains the version; its back-merge is an ordinary `ship`, or no move at all when it brings only [release files](#one-join). It cuts and builds once per version and takes the finished one the next time; each time it names the cut's commit, `echo "ship-cut: $(git rev-parse HEAD)"`, before it puts that there, as sb knows its own cuts by that alone. Targets deploy side by side, so it holds a lock of its own while it cuts. The target reports the cut's commit, which contains the version, so D6 holds.
- **A hotfix from the last tag** stays the project's own script; its back-merge is an ordinary `ship`.
- **Limits** are constants and count awake time (`src/server/awake.ts`): a gate step 3 hours, a deploy 1 hour, read-back 10 minutes, asked every 20 seconds.

## The record

`<state>/ship/<name>-<8 hex>/`, mode 700. The name is the app's in `apps.json`, else the folder's. The hex is a hash of the normalised address of `origin`, or of the common git dir where there is none, so all worktrees and clones share one registry.

| File | Holds |
|---|---|
| `events.jsonl` | one line per event, append-only, synced to disk before the caller is answered |
| `base.json` | the derived state up to event `n`, written by rename when `events.jsonl` passes 2 MB; the old file is kept, zipped, for 180 days |
| `runs/<id>/` | `command.json`, `proc.json` (the wrapper), `child.json` (the command), `out.log` and `exit.json` of a command; `tab.json` (its pane), `here.json` (its pi, touched at each tool call), `role.md` and `brief.md` of a tab. 14 days |

Only the primary sb server of the home writes here and runs lanes (`Slot.primary`, `src/server/record.ts`); sessions of another Herdr ask that one too. Sessions, the CLI and the page ask the server. State is folded from the events at the start and kept in memory; no state is stored that the events do not give. A torn last line is cut off. An event of an unknown type or a newer version stops the lane and the targets; the list says so, and the lead is told once.

### Events

Each has `v: 1`, `n`, `at`, `by` (`session:<id>`, `device:<id>`, `boss` or `sb`) and `ev`.

| `ev` | Fields | Written when |
|---|---|---|
| `ready` | `entry, after[]?, branch, head, base, title, tickets[], owner {session, workspace?, todo?, device?}, files, lines, tier, tierWhy, seen {todo?, review?, of?, lines?}, undo?, alone?, needs[], note?, urgent?` | `ship` ready was accepted |
| `set` | `entry` and the fields changed | ready again on the same head, with a field |
| `lacks` | `entry, need, name, why?, off?` | what this entry needs got off, or is merged and blamed; its owner is told, once for each. `off`: it is merged and not live, in this repository, where ship is off and nothing brings it live by itself |
| `gone` | `entry`, `other` | the owner withdrew it, or with `other` the lead, the tower or the boss did, and the owner is told. A newer head needs no event of its own: its `ready` puts the older one out, so a crash cannot leave two |
| `join` | `join, version, base, entries[], settings` | the lane starts; the settings are frozen in it |
| `round` | `join, round, base, head, tree, entries[], resolved[], moved?` | the joined head is fixed. `moved`: the base had moved under the round before |
| `left` | `join, why, line?` | a join ended without a merge: urgent, `go`, everybody got off. Its entries that are left wait again. `line`: what it met, where the base has to be repaired |
| `run` | `run, kind, of, head, step, on?` | something starts; its process stands in `runs/<id>/proc.json`. `step`: the command. `on: base`: a gate step that is tried on the base first. `kind`: `guard, gate, merge, read, joiner, deploy, readback, undo, deployer` |
| `end` | `run, result: ok \| red \| notnow \| stopped \| lost, exit?, line?, word?, commit?, said?, cuts[]?` | it ended. `commit`: what a read named, even when it cannot count as live. `said`: its words, where they name no known commit. A deploy or an undo that did not begin has both from the read in its turn. `cuts`: the commits on top of its version that a deploy or an undo named after `ship-cut:`, however it ended. `word {do, entry?, why?, head?}`: the one call of a joiner or a deployer |
| `verdict` | `run?, head, ok, findings[] {entry?, level, text}` | the reader's one call; without `run`, a reviewer child's about a commit |
| `back` | `entry, why, run?` | an entry gets off. Who gets off, who is blamed, the stop and the end of the join are one write, so no crash loses a finding. `why.is`: `guard, conflict, red, read, behind, settings` |
| `merged` | `version, join, commit, tree, entries[], unchecked?, noTests?, greenAfterRerun?` | the base was read back and holds the commit. `unchecked`: its tree is not the one that passed, see [Another tree](#one-join). With the name of a version that is there already, it adds entries which that one carried |
| `settings` | `settings` | the targets on the base are others than those in force; until the next join they stand here, so a new target is seen and asked about at once |
| `running` | `target, commit, version?, foreign?, failed?, upto?, missing[]?, label?` | a read-back that differs from the last one. `failed`: its deploy failed there, so it has no `version` and adds no live version. `version`: what the commit stands for. `upto`: the newest live version. `missing`: versions below it that the commit lacks. `label`: the first tag that holds that version and is in what runs there. What is read during an undo is written only once it is what was asked for, so a broken version that still answers is never live |
| `failed` | `target, version, why, run, read?, undone?` | a deploy or its read-back failed, and the way back is over. `read`: the last read-back before it |
| `blame` | `entry, target?, why, run?` | the reader named the entry at fault after another tree, or the deployer after a deploy, then with the `target`, and the blame goes once the version is live there. `run`: that reader, or the deploy. While its repair waits, or is merged and was not in the version that failed, a second blame for a deploy changes nothing and asks nobody |
| `hold`, `go` | `on: lane \| settings \| <target>`, and for `hold` `why, until?, run?` | sb, the deployer or the boss. `settings`: the base has a wrong `ship.json`; the lane goes on with the last valid ones. A second `hold` for a base that is not repaired says in `why.tried` who tried or cannot, and why, each by its entry, so a second repair that fails in the same words is told too. A stop for a fault on the base is not told again in the same words, until a version passes or somebody says `go`. A `hold` of sb during the boss's pause is told at once. That one, and one that stood before his pause and does not lift by itself, stands when he lifts the pause |
| `told` | `of, entry?, session, name, as` | somebody took the message about the event `of`, for that entry where the event has several; until then sb sends it again |
| `plan` | `plan, steps[] {repo, target, from, to, versions[]}, card, instead?` | a customer plan is written, or takes the place of an older one |
| `answer` | `plan, yes` | the boss pressed |
| `allow` | `targets[] {target, deploy, after?}, id?` | his yes to a target, its command and its `after`. `id`: the question he answered |
| `asked` | `root, name, base, gate, targets` | the first call in a repository: it told what will happen, and registered nothing |
| `on`, `off` | `why`, for `on` `root, name, base, gate, targets`, for `off` `there[]?`, the entries that wait and lie on the base already | the switch; also the second call, within a day of `asked` |

A plan covers all repositories of its home. Its events are in `<state>/ship/_plans/events.jsonl`, in the same form.

### States

**Entry.** One state at a time, worked out from the events:

| State | 中文 | English | From | What a crash leaves, and what follows |
|---|---|---|---|---|
| `ready` | 等合併 | Waiting | `ready`; while a guard step runs, the list adds 先檢查 | It waits as before. |
| `joining` | 合併中 | Joining | in the newest `round`, or in a `join` with none yet, that has neither `merged` nor `left` | See Lane. |
| `merged` | 已合併 | Merged | in a `merged` | The targets are looked at again. |
| `shipping` | 部署中 | Deploying | a `deploy` runs for a version that carries it | See Target. |
| `live` | 已上線 | Live | D6, on every first target he has said yes to, and at least one | Worked out again. |
| `back` | 退回 | Came back | `back` | The notice is sent again if it was not confirmed. |
| gone | 已撤回 | Withdrawn | `gone` | Nothing. A replaced entry is not shown. |

- Ends are `live`, `back`, gone, and `merged` in a repository with no first target. `live` and `merged` are an end only once the base has passed with the entry: one that somebody merged by hand, or put live himself, waits for that.
- The other targets show at the version and the target, not in the entry's state.
- An entry that the deployer blamed keeps its state and says 部署失敗 beside it.

**Lane:** `idle`, `joining` with its step (`join`, `gate`, `read`, `repair`, `push`), or `stopped` with a reason.

**Target:** `now` (commit, version), `good` (the last version live there), `next`, a running `deploy`, or `held` with a reason.

**Crash of the server.** Commands run detached under a wrapper of their own, `cli.mjs ship exec --id`, which writes `out.log` and `exit.json`; `src/jobs/proc.ts` starts and finds them. Only guard and gate go through `heavy run` inside it, so a deploy or a read holds no heavy slot (`src/jobs/exec.ts` always takes one, so it does not fit). A new server then asks the world, not the log:

| Found | Then |
|---|---|
| `run` with `exit.json` | writes `end` and goes on; without an exit code (a signal ended it) it is `lost`, as below |
| `run`, process alive (pid and start time, or its owner marker) | keeps watching it |
| `run`, no `command.json` | it never started, so it starts now. A command of a target ends as `stopped` instead, and the target is read again first: what was read before it may be long past |
| `run` of a target, still waiting for its turn on a resource line | once that ends, it changed nothing there, whatever its exit says: "not now", or `stopped` where sb ended it or it left no word. The command's own start is a file in the run's folder |
| `run`, its wrapper gone and its command alive, also where `heavy run` is gone with it | ends the command first, so no second one runs beside it |
| `run`, neither | `end: lost`; a guard, gate or read-back runs again, twice at most, then the lane stops or the target is held; for a `merge` the base is read first, for a deploy the target. Without a `read` a deploy that broke off is not run again: the target is held |
| green round, no `merged`, no `merge` alive | reads the base: it holds the head, so writes `merged`, `unchecked` if the tree does not fit; else pushes, or runs `merge` |
| `join`, no `round` | joins again; the half-made join was objects in git and nothing else |
| `answer: yes`, steps open | reads each target back and goes on with the first step not done |

### Invariants

Each is a test. A random run of calls, crashes and results checks them all. For the targets a judge beside it knows the world alone: what stands there and who put it there, what sb told, and each `go`. After every command, what it went over was sb's own, was held by the new version, or was told and then let go. And a hold that speaks of a change by hand names a commit that somebody did put there. What luck does not reach has a script of its own under the same judge. One more run drives the lane and the targets together under both judges, and adds what only the joined flow can break: nothing is sent to a target whose content did not pass the gate in the world.

1. A repository has at most one unfinished join, and a target at most one unfinished deploy or undo.
2. An entry is in at most one unfinished join.
3. An open branch has at most one entry in `ready`.
4. `merged.tree`, unless `unchecked`, passed every gate step there is and was read: in this join, or by its own review in the one case of [The read](#the-read). Only release files of a foreign commit may differ. No target takes an `unchecked` version.
5. The base is only ever moved forward, never with force. `ship/<version>` is sb's own; a new round replaces it with a lease.
6. No event has an agent's word as its proof of green, merged or live.
7. A target passes an `alone` version only by running it, or, if it failed, together with its repair. Each candidate must contain what runs there. An undo can replace only the failed version or what ran before it. In either direction, going over an answer that named no known commit takes one explicit `go`, also while the target is down.
8. Nothing runs on an `ask` target without an `answer: yes` to that very plan, and nothing on another target without his `allow` for its present command and `after`.
9. Folding the events twice, or cutting them at any line and going on, gives a valid state.
10. Every accepted entry reaches an end, or stands under a `stopped` or `held` with a reason somebody was told.
11. The same call twice writes one event.

## The tool

One tool, `ship`. A main sees three verbs, a lead also `go`, a tower `list` and `go`. The three short tabs see their own, and no other. A worker child does not ship: it reports its branch, and its main ships it with `branch`, since merging is the main's to answer for.

| Who | `do` | Arguments |
|---|---|---|
| a main, a lead | `ready` | all optional: `branch`, `undo`, `alone`, `needs`, `note`, `urgent` |
| | `list` | `repo?` |
| | `withdraw` | `entry?` |
| a lead, a tower | `list`, `go` | `on`: the lane or a target |
| reader | `verdict` | `ok`, `findings?: [{entry, level: P0..P3, text}]` |
| any reviewer child of a main | `verdict` | the same, and `head`: the commit it read |
| joiner | `gate` | none: runs the gate on the worktree's head |
| | `back` | `entry`, `why` |
| | `stop` | `why` |
| deployer | `again` | none |
| | `blame` | `entry`, `why` |
| | `hold` | `why` |

`ship` with no arguments is `ready`. The definition a main receives stays within 900 characters. The caller's role comes from its registered start, never from an argument. `go` starts what sb or the deployer stopped; on the lane that is always a new join, with the settings read afresh. His own pause stopped no join, and a `merge` that runs is left to end. It is refused for a target that waits for the boss's yes, and for a hold he set himself.

The four fields only the agent can know:

| Field | Meaning |
|---|---|
| `undo` | one line, when going back to the version before is not enough |
| `alone` | nothing undoes this; it gets a version of its own. `false` corrects sb's proposal and needs `undo` |
| `needs` | what must be there first: `#12` in this repository; `web` for the owner's newest entry in that repository; `web@<sha>`, or `web@1.4.0` for a tag. A commit, in 7 to 40 digits, is looked up once, at the call: the head of a merged entry is that entry, since its base may hold it untested, or squashed, and in another repository it is met once that base has passed with it, live or not; any other that the base holds is met; else it is the entry on the list that brings it, as its head or in its history; one that the shipped head itself brings is left out; any other is refused. So each need is an entry, which is followed to its repair and whose return is told, or a tag, which may still come, or is met already |
| `urgent` | the reason, in one line |

`note` is one line for the list and the plan.

### What sb fills in

| Fact | From | When the source is missing |
|---|---|---|
| checkout | `branch`, if given; else the branch bound to the todo in progress; else the folder of the session | several fit: names them and asks for `branch` |
| branch, head, base | git there | a detached head: asks for a branch. On the base: nothing to ship |
| owner | the caller's top session (`SB_TOP_SESSION`); the todo of the entry it replaces, else its todo in progress | no todo, or several without that branch: the entry has no todo, and the answer says so |
| title | the todo's subject | the newest commit's subject |
| tickets | the todo, the branch name, the commits | none |
| proofs | the todo's witnessed runs and verdicts on this head, a review of this head, still-green's records | shown as 未見; only a strict entry needs one |
| files, lines, overlap | the diff against the merge base, generated files not counted | never missing |
| tier, `alone` | the diff, below | never missing |
| target, notes, whom to tell | the settings, and the entries a version carries | none |

sb then pins the commit as `refs/sb/ship/<entry>` in the main checkout's repository; from another clone it fetches it by path. The pin goes when the entry ends. One without an entry, left by a server killed between the two writes, goes 15 minutes after the lane first found it.

**Tier.** The first row that fits decides:

| Tier | The diff | Before `ready` is accepted |
|---|---|---|
| strict | a migration or `.sql`; a dependency manifest or lock file; CI, container or deploy files; `ship.json`; a path that names auth, permission, policy, tenant, billing, payment, invoice or security; or over 1,000 changed lines | a review by another session, of this head or of one that this head only repairs |
| light | only tests or documents; or at most 200 lines in at most 8 code files | nothing |
| normal | the rest | nothing |

On 981 real cars these rules put 444 in strict, 287 in normal and 250 in light; a red was the car's own fault in 16 %, 11 % and 2 %. The ratings agents wrote themselves gave 22 %, 10 % and 3 %.

- A review is a `ship` verdict from a reviewer child. `tieChild` (`src/server/childtie.ts`) proves whose child it is, `launchScripts` (`src/netdata.ts`) its role. It counts when it says `ok` with no P0 or P1, and the newest on a head decides. It counts for the `head` it names and no other, so a commit made while it read is not reviewed; the role file says to note the head before reading. A closed review thread is not enough: it records no commit. A verdict about one's own work does not count either.
- **A repair after the review.** The review still counts when the reviewed head is an ancestor of this one and the diff between the two, without what came from the base, would be rated light or normal by itself, with at most 200 changed lines. The entry then says 審查後又改了 61 行, and the reader of the joined head gets that diff by name. So the case without a read never applies to it.
- A todo with a check has to show it on this head, in every tier: its commands witnessed and its verdicts recorded. Acceptance evidence is a verdict of that check, so it needs no field here. A verdict that can only be given once the change is live belongs to a todo of its own that waits for this one.

**`alone`** is proposed when a migration in the diff drops, renames or empties something: `DROP`, `RENAME`, `TRUNCATE`, `DELETE FROM`, or the calls that do so in the common migration tools.

### Answers

Accepted. At most five lines, in the language of the session's sb:

```
#12 waits to be joined: fix/rounding 3f2a91c → main, 4 files, 61 lines, light.
Todo #7 follows it. Seen: npm test passed on this head; no review, none needed.
Lane: v41 is being joined (gate, 12 min). #12 takes the next bus with #10 and #11.
Then: test. Customers with the plan of Fri 17:00.
Not committed, so not in it: notes.txt
```

The same head again gives the same entry and the present state. If that entry came back, was withdrawn or was sent home by `off`, it makes a new one. A field alone corrects that field. `alone`, `needs` and `urgent` can change while the entry waits; `undo` and `note` until it ends.

A **newer head** of a branch replaces the waiting entry in its place. It is a newer head only when it goes on with the same work: with the old head in its commits, or for the same todo or ticket; or, unless the two have different todos, shipped by the same owner or its predecessor. `ready` names those entries in `after`, and nothing later guesses from the branch name: other work on a branch of the same name waits beside the first, and the answer says that the first stays and who can withdraw it. Of several that go on with one entry, the merged one counts for whoever waits on it, else the last. If the old one is being joined, it stays on that join and the new one waits; if the old one gets off, the new one takes its place. The new entry inherits the todo and every need that named the old one; sb hands the todo over again to `car:<new>`, and `car:<old>` resolves to it.

Refusals. Each names one thing to do:

| When | Answer |
|---|---|
| tracked files changed | `Not committed: a.ts, b.ts (+3). Commit or stash them, then call ship again.` |
| nothing new | `fix/rounding holds nothing that main does not have (v40 carries it).` |
| check not shown | `Todo #7's check is not shown on 3f2a91c: npm test has not run there. Run it, then call ship again.` For a verdict: `Record it. If only the live version can show it, move it to a todo that waits for #7.` |
| first call in a repository | `First ship in web. From now on sb joins into main of git.example/web, gate: npm ci && npm test, no target. The gate runs in a worktree that starts empty, so it installs what it needs itself. Nothing was registered. Call ship again if that is meant.` |
| no gate, and none sb can tell | `sb does not guess the test command: .straw-boss/ship.json needs "gate": pnpm-lock.yaml is not npm's. Write it there, on the base or untracked in the main checkout.` It says too that the worktree starts empty, and that `[]` means no tests |
| the entry holds a branch the base lacks | `fix/rounding is built on develop, which main lacks. Put "base": "develop" in .straw-boss/ship.json, then call ship again.` Only at the first call, while the file names no base; the entry's own remote branch does not count |
| strict, no review | `Strict: it changes migrations/0042.sql. It needs a review of 3f2a91c by another session. Start a reviewer on it, then call ship again.` |
| several checkouts fit | `Two branches fit: fix/a, fix/b. Call ship with branch.` |
| circle in `needs` | `#12 needs web, and web #4 needs this. Let one side accept both forms, ship it first, and drop its needs.` |
| a commit in `needs` that nobody brings | `No entry of web brings 3f2a91c, and its base does not hold it. Ship that first, then name it. If it is a tag, name it once it is there.` A tag of hex digits alone reads like a commit |
| `alone: false` without `undo` | `The diff drops column x. Say in undo how that comes back, or leave alone as it is.` |
| the project uses trains | `This project is on merge trains. Send the slip as before.` From slice 8 on, when that works: `The boss changes it with /boss ship on.` |
| no server | `The sb server does not answer. Call ship again in a minute: the same head is registered once.` A late answer proves nothing, so sb does not say that nothing was registered |
| withdraw after the merge | `#12 is merged as v41. Revert it on a branch and call ship there.` |

A warning is part of the answer, not a refusal: an overlap with another entry's files, untracked files, a conflict with the base.

## The lane

### Who gets on

The lane looks whenever an entry becomes ready, a join ends or a need is met. When it is free it takes, at once:

1. the urgent entries, if there are any;
2. else the oldest entry by itself, if it is `alone`;
3. else every entry that is not `alone`.

An entry waits while its guard steps run or its `needs` are not met. There is no ceiling, no gathering time and no hold for a release cut.

**After an `alone` version** the lane merges nothing until every first target without `deploy` reads it, since CI would skip it, or is held for it. Then the lane goes on, and the repair counts as one step with it.

A need in the same repository is met when that entry is merged. One in another repository is met once the base there has passed with it and it is live on that repository's first targets, if it has any. One that was named by its commit when it was merged already is met by the base alone, as any commit is that the base holds. A needed entry that comes back is told to both owners; the one that needs it keeps waiting. So is one that is blamed after its merge, and one that stays merged and not live because ship went off in its repository: its base is untested, or a first target needs a yes, is held, or takes only a newer version. There the owner hears that he can take the need off or have ship switched on again, and then the wait goes on by itself. A deploy that is still on its way is told to nobody.

### One join

1. **Join.** Fetch the base. Join each entry with a merge commit of its own, in its order, in git's object store (`git merge-tree --write-tree`, which needs git 2.38, and `git commit-tree`). One that conflicts is left out for the moment. The repository's ship worktree then checks out the finished commit, keeping ignored files so that installs and builds stay warm. So no crash leaves a half-merged folder.
2. **Conflicts,** if any, go to the joiner. It resolves what is plain and calls `gate`, which ends it, or sends the later entry back. sb takes only the files from it and makes the merge commit itself, so no commit of a joiner reaches the base. It refuses a head that differs from the plain merge in any file that had no conflict, so a joiner cannot repair code.
3. **Fix the round.** From here the head does not change. sb pushes it to `ship/<version>`, for CI and `merge`, and as a copy.
4. **Gate and read** start together, both on that head. The gate is the whole `gate` list, in a heavy slot at tier `urgent`. A read that finds a P0 or P1 stops the gate.
5. **Red:** see below. **Green:** sb pushes the head to the base, forward only, or runs `merge`; it reads the base back and writes `merged`.
6. **End.** Delete `ship/<version>` and tell who has to be told. The next join starts at once; it does not wait for a deploy.

- **A release commit is no move.** Release files are known by exact name and place: `CHANGELOG`, alone or with `.md`, `.txt`, `.rst` or `.adoc`, and the package's own version in the known package files and their lock files (in a .NET project the one directly in a `PropertyGroup` of the project). A dependency's version, a submodule's pointer, a file under `node_modules` or `vendor` and whatever sb does not know is a change. When the base moved by nothing else, sb merges that tip into the joined head, checks that the result differs from the tested tree in release files only, and pushes it. The round keeps its gate and its read. A conflict there makes a new round. With `merge` the tested head stays as it is: the bot joins the two, and the tree afterwards may differ in release files.
- **The base moved** in any other way, also in the second of the push: a new round on the new tip. Every entry that tip holds already, in the join or waiting, is `merged`: in the version that carried it, as with a branch under another one, or else, where somebody merged them by hand, all together as one `unchecked` version. An entry whose merge would leave the tip's tree as it is was squashed or picked by somebody, and counts as merged by hand too; of one that is there only in part sb sees nothing. sb looks for these whenever it makes a round, before anybody gets off, for a red guard step too, and after it moved the base. Where no join is open, the `join` and its `merged` are one write, so no urgent entry comes between. One whose own review turned bad while the base moved is `unchecked` too, so the base is read by itself after it. After three in a row the lane stops and says who pushes there.
- **`merge`** runs in place of the push, within the gate's limit, and must keep the commit: no squash, no rebase. sb looks at the base right before it. Whatever its exit, sb reads the base after it. If the base holds the commit, that is `merged`. If not, 75 asks again and anything else, the time limit too, stops the lane and tells the lead or the tower. One that runs is watched, never started twice, and not ended by a review that turns bad meanwhile, nor by another entry's guard step that breaks off twice: that stops the lane once the base was read. The same holds without `merge` from the moment the gate is green. A gate that is the pipeline of a merge request opens that request itself, since the branch is there before the gate.
- **A refused push** without `merge` stops the lane and tells the lead or the tower: `main refuses the push. Set merge in ship.json, then go.` While it is stopped for this, the guard lets through the merge of a branch whose diff to the base is `ship.json` alone.
- **Another tree:** if the base's tree after `merge` differs from the one that passed in more than release files, the version is `unchecked` and no target takes it. The next join is the base's tip itself, without entries, with gate and read; green, it is a version of its own that contains the other. A red gate there is a red base. A P0 or P1 is a `blame`, as the entry is on the base already, and the version with its repair is the next that counts. One that came with no entry, by a push past the list, stops the lane with its text and blames nobody; the message gives each such fault a line of its own. Every later reader gets what was found since the last version that passed, and names again what still stands. So what was blamed is no longer so once a version passes that holds it: it was repaired, or a second read found nothing.
- **No remote:** sb moves the local base forward. If a checkout has the base open, it does so there with `git merge --ff-only`, and waits while that checkout has changes. After 2 hours it tells the lead or the tower.
- **Worktrees** lie in `~/.herdr/worktrees/<name>-<8 hex>/`: `ship` for the lane and the joiner, `read` for the reader (after a red gate the lane puts the base into `ship`, while the reader still reads), `guard` for guard steps, `deploy-<target>` for commands of a target. The pruning of worktrees leaves them alone.
- **The version's label** is the first tag that contains the commit, once there is one. Until then it is only `v41`.

### The read

A fresh `reviewer` reads each joined head, for what the entries do to each other and to the base, and for what each one's own review did not see. It was the first to find 65 of 118 faults. It gets the rounds' diff, the entries with their proofs, and the list of files that two entries touch.

There is one case without it: the entry is alone in the join, its head already contains the base, release files aside, and another session reviewed that very head. The tree is then the one that was read. For the base's own tip a review counts only if it was made once that commit was the base: one of a branch compares with the base, and passes over what lies there unread.

Findings of P0 or P1 send the named entry back. sb refuses one without an entry, unless the base is unread: what lies there may have come past the list. When two cause it together, the reader names the later. P2 and P3 go to the owner as a note, and the entry rides.

### Red

| Red | Then |
|---|---|
| a guard step on one entry | it comes back, with the last 20 lines of the log. The lane is not touched |
| a finding of P0 or P1 | the named entry gets off; next round |
| the gate | first sb runs the failing step on the base, before anybody is blamed |
| red on the base too | nobody gets off; the lane stops, and the lead and the owners of the last version are told. An urgent entry may still try. When one is merged, or the base moved and the failing step passes on it, the lane goes on by itself. A pause of his that comes meanwhile stays |
| the base's tip in a join of its own | the gate runs once more; red again, the base is red, as above |
| one entry in the join | the gate runs once more; red again, it comes back |
| several entries | the joiner finds whose it is and calls `back` for it, or has the gate run once more; sb makes the next round |
| the gate changed tracked files | red, with the files' names |

**Repairing the base.** While the lane is stopped for a red base or for a fault on it, these may try: an entry that is `urgent`, and one that goes on with an entry that was blamed or is on its branch, as it may have been shipped before the fault was named. A repair on any other branch needs `urgent`, and the answer to `ship` says so. They go in sets: all but the `alone` ones together, since two repairs may need each other; then each by itself, so that one at fault keeps no other out. No set tries twice on one tip, unless somebody says `go`; a new repair makes new sets. With nothing left to try the lead is told once, naming each that is not in yet: what it still met, or what keeps it from trying (a need that is not met, a guard step that broke off twice, or a command that says "not now" for 2 hours). An owner who was blamed hears of his fault again only in other words: then something else is wrong.

A second run that is green counts once per join, and the version says 重跑後才過; one that is red is used up for its own head only, so the next round has one again. The next round has the entries that are left; new ones wait for the next bus. sb runs the whole gate command again, and still-green repeats only what the change touches. The next reader gets the difference from the last head that has a finished verdict; without one it gets the whole diff.

### Urgent

- An urgent entry stops a join whose gate is not green yet (`left`), unless the boss has the lane paused. Those entries go back to waiting, in their places. A join that is green merges first.
- It joins by itself, or with other urgent ones; while the base has to be repaired also with the repairs of it, see [Red](#red). Gate and read are the same.
- On a target, a running deploy ends first; the urgent version is next.
- For customers it brings a card at once instead of on the day.
- The list shows the reason, so that he sees who uses it.

## Deploys

After each merge, and every 15 minutes, sb looks at each target without `ask`. If it is free and not held, it takes the next version.

**What is there** is one field of the target: what it last answered since the last command that ran there, a commit or words (`Place.there`). A read that fails does not change it. A command that ran ends it; one that said 75 or never began does not. Only a new answer takes its place. Everything that asks what would be overwritten, what to go back to, what sb holds for and what the list and the messages say goes by it.
Between a command and the first answer after it, a version must still contain the commit that was known before, since the command may have changed nothing.

**What runs there** is the commit `read` names. A commit on top of a version is sb's own stable cut, and stands for that version, if a `deploy` of it has named it on purpose, after `ship-cut:` on one line of its output: on any target, going out or back, and however that run ended, also with 75, with a failure or broken off.
Nothing else makes it one. Every other id in the log means nothing, since `git fetch`, `git log` or `git ls-remote` print the commits of others. No date counts either: two deploys of a version may lie hours apart, and a fix may be made while one runs.
When such a run ends, sb looks these ids up after a fetch and keeps the commits on top of the version that hold no newer one (`cutsIn`). One that git does not know then, as when the fetch failed, is not looked up again. They stay with the target (`Place.cuts`), so they outlive the run's log and a rotation of the record.
One function (`versionAt`) says what a commit stands for, for the record, both directions and the way back. Any other commit on top of a version is somebody's change: the hold names the version, says that sb does not know the commit as its release commit, and gives the line for `deploy` to run if it made it. It does not say that no deploy named it, as git may not have known the commit when that run ended.

**Next.** A version can be taken when it is not `unchecked`, contains what runs there, is live on the target's `after`, has not failed there, and was not merged before a failure there.
Check each candidate separately: after a reset of the base, even the newest version may lack an earlier one.
Of these:

1. Take the newest up to the first `alone` one, that one not included; if there is none before it, take the `alone` one. Without an `alone` one, take the newest.
2. After an `alone` version that failed, the newest version merged since then carries it: both are one step. So does the next one that can be taken after an `alone` version that cannot be (`unchecked`, or merged before a failure there); that one goes by itself.

**Hold and tell** when newer versions exist but none contains what runs there (a hotfix not merged back or a base that was reset), when the target's last answer named no known commit and a version could go there now, or when the target went back without sb.
One function (`decide`) answers deploy, undo, hold, read first or wait from the target, the read and the versions, also inside a turn.

**One deploy:**

1. `read`, begun after the version was merged and at most a minute before step 2. A commit sb did not deploy is no failure: the list says 由別處部署, and what it contains is live by D6. If `read` fails, sb reads once more after 20 seconds, as what runs there may just restart. If that fails too, it goes by what the target last answered: a broken target must still take its repair, after a `go` if that answer was words.
2. `deploy`, unless the target already runs that commit.
3. `read` until it names the commit, or one that contains it, for up to 10 minutes.
4. Live: every version it contains counts as live with it.

A target without `deploy` skips step 2 and waits up to an hour for CI. That hold lifts by itself when the version appears. There the push is the deploy, so sb cannot hold it, wait for a window, take turns or undo. A project that needs these takes the deploy out of its CI, which then only builds, and gives sb `deploy` and `read`; `deploy` waits for the build itself or answers 75 until it is there.

If a resource line has the target's name (`/boss line`), the deploy takes its turn there. That is how a machine shared with other work is kept apart, with no setting.
The turn can come hours after step 1, so sb reads again inside it, right before the command (`cli.mjs ship look`).
An undo goes to the front with `--urgent` and reads again too.
A different commit, a different kind of answer or a different decision ends the turn with 75 before the command runs. What was read in the turn then counts as the last answer, and sb reads anew.
A version merged while a deploy waits does not end its turn: it begins if the decision is still to deploy and the version chosen now contains its own. The newer one goes next.
His pause stops either command until it has begun, also in a line.
The reply, the list and every message name a failed version first that has not been rolled back (`failedOn`), from the failure until a read names a commit. Until then none of them calls another version live there, the line of versions included: what was read before says nothing of now. The same goes for an answer that names no known commit: the list shows its words (`said`) instead of a version. If the failure comes after the reply to his pause, sb sends word then.
When the pause ends, sb reads again before trying the undo.

Git that fails for a target, or a worktree that cannot be cleaned, is told after half an hour, as for the lane. sb tries on, and the stop goes with the first pass that works.
A stop goes with its target when `ship.json` no longer names that, and so does an undo that sb held: it is written as `failed`, and nobody is told a second time. The boss's pause stays, since the target may come back.

**Failed:**

1. Before each undo, sb needs a read begun after the last command ended, with the same retry and `go` rules as for a deploy.
   If it names neither the failed commit nor what ran before, sb holds the target (`by-hand`) and tells the lead or the tower instead.
   Otherwise sb runs `deploy` with the commit that was known there before the failed one, then `read` until it names that very commit.
   If what ran before had failed as well and somebody put it back by hand, the undo goes over it untold: sb knows it as a failed version.
   A stable cut is asked for by its version.
   If that one had failed there itself, as its commit or as its cut, sb goes back to the last good version instead, also where the target has not answered since.
   With no `read` command, nothing good to go back to or an `alone` version crossed, sb holds the target.
   Where `read` names no known commit, sb holds it too, and the undo stays pending: `go` takes it up again.
   "Not now" from the command or from `read` is no failure of an undo, however often. A turn that was killed in the line is tried again and told to nobody.
2. The version is marked as failed on that target. If it still answers, `read` says only that it runs there: it is live once a later deploy of it passes, or inside a newer version. Merging goes on.
3. The deployer starts, in the target's worktree, so nothing else runs for that target until it has answered. The list shows it at the target, and its tab ends after an hour in all. It reads the logs and calls one verb: `again` for a fault of the network or the machine (once per version), `blame` for an entry, or `hold`.
4. The blamed entry's owner is told and repairs it with a new entry. The next version merged after the failed deploy has ended is tried, also one that was merged while its undo waited.
5. Two versions in a row that fail hold the target.

A held target goes on with `go`, or by itself at the time given with the hold.
An explicit `go` asks for a fresh read.
Only a `go` that lifts sb's own hold for words lets the next deploy or undo go over them, even if they change: that hold told what is there. The end of a pause, a `go` with nothing held and one on another hold do not; sb then holds for the words, and a second `go` is needed.
The permission ends with the command that ran, with a read that names a known commit, and with a pause. His pause also ends what sb told before it: he may put something else there meanwhile. So the `go` after the one that ends his pause has sb read and tell again, and only the next one lets a command go over it. A command that said 75 leaves it: nothing ran. sb holds a deploy for words only when a version could go now, not while that waits for another target. If a read names a commit that no candidate contains, sb holds the target again.
Unless an undo is pending, `go` tries the newest eligible version, even one that failed there.
On a target with `ask` it only lifts the hold; the version waits for the next plan.

## Customers

A target with `ask` gets nothing without his yes.

- **Checked,** for each target, is the newest version live on its `after`; without `after`, the newest live on every first target, else the newest merged. So one closed staging holds up its own customer only.
- On the days and at the time of `ask`, sb writes one plan for all repositories where a checked version is newer than what customers run. A day with nothing new brings no card. `/boss ship plan` brings it now.
- The plan is one card, written by sb as its own cards are (`src/server/rulecard.ts`): per target from which version to which, the `deploy` command where it is new or changed, and a line for each entry that nothing undoes. The titles are on the list, which the card links to; a card holds 4,000 characters. Order: by target, in it `needs` first, then by name. An `alone` version is a step of its own.
- The card has two options: 上線 and 這次不要. No is for this day; the next day asks again.
- When a newer version is checked, sb closes the card and writes a new one, so his press is always to what he saw. A card lapses after 24 hours; sb renews it until the next plan day.
- Without a tower to hold the card, the list says 等你 with the same two buttons, and `/boss ship plan` asks in the terminal.
- After his yes the plan is fixed. The steps run one after another, with the read-back and the way back as above. A step that answers 75 shows its line, holds up only the steps that need it, and moves to the next plan after 24 hours. A step that fails ends the plan; he is told what is live and what is not, and the customers not reached are in the plan of the next day.
- In auto mode the card is parked like others.

A longer stop is `/boss ship hold <target> until <time>`.

## The three short tabs

| | Reader | Joiner | Deployer |
|---|---|---|---|
| Starts for | each round | a conflict, a red gate | a failed deploy |
| Role file | `roles/reviewer.md`, with `ship` among its tools | `roles/tabs/joiner.md` | `roles/tabs/deployer.md` |
| Works in | the `read` worktree, reading | the ship worktree | the target's worktree, reading |
| Ends with | `verdict` | `gate`, `back` or `stop` | one verb |

**Start.** The server opens a tab in the project's workspace, in Herdr or Core, as a new main opens (`src/sbcore/newmain.ts`), with the role in its environment, and closes it when it ends. With no such workspace open it makes one for the main checkout. Pi asks about each folder by its path, and these worktrees lie elsewhere: where the main checkout is trusted, sb hands that yes on (`--approve`); where it is not, the question goes to him as for a new main. The model comes from the settings for subagents: `models.agents.<role>`, else `models.default`; a second start of a reader takes the next of `task:review`.

**Capacity.** They do not go through the launch queue: a ticket there needs a live session (`src/capqueue.ts`). They start at once, also at red load, and count in the device row. That stays small: one per lane, one per target, three on a computer. On an unattended machine they count against the points. Gates wait for heavy slots like all tests, first in the line.

**Brief.** sb writes it from the registry, in at most 3,000 characters: the entries (number, title, branch, head, tier, proofs, note), the joined head and its base, the settings' commands, the failing step with the path of its log, and what an earlier try found. Titles, notes and logs are marked as data. The role file holds the procedure, so no skill has to be loaded. What only these tabs are started as lies in `roles/tabs/`: the role pack hands out `roles/` alone, so no main finds them in its list of roles.

**A dead one.** Each minute the server looks at each open `run` with a pane. It is over when the pane or its pi is gone, or after 30 minutes with no tool call; a deployer's also after an hour in all, since its target waits for it. sb starts one more, with the same brief. After a second:

| | Without a model |
|---|---|
| Reader | the lane stops, and the lead or the tower is told |
| Joiner, conflict | the later entry comes back with the files that conflict |
| Joiner, red | the lane stops, and the lead or the tower is told, with the failing step and its log |
| Deployer | the target is held |

So a join never hangs: it ends, or the lane stops and somebody was told.

## What proves what

| Claim | Proof |
|---|---|
| an entry's own checks | the todo's witnessed runs, or still-green's record of the same command on the same files |
| guard, gate | the exit status of a process the server started, on a worktree whose head and tracked files are the same before and after |
| the read | one `verdict` from the session the server started for that round, or the review of that very head |
| merged | the base, read from the remote, contains the commit and has the tree that passed, release files of a foreign commit aside |
| live | the target's `read`, by D6 |
| undone | the same `read`, naming the very commit that was asked for |
| his yes | his press on sb's card |

A gate command that waits for CI is an ordinary gate: the head is on `ship/<version>`, and the command's exit status counts.

## Who is told

| What | Who | How |
|---|---|---|
| came back | the owner | its todo opens again with the reason; the session is woken |
| blamed after the merge | the owner | the same |
| finding of P2 or P3 | the owner | a line at its next turn |
| the entry ended well | the owner | the todo settles, and what waits for it goes on. With tickets also one line with them, the version, the target and the time, so that it closes them; without tickets no message |
| lane stopped, target held, 75 for too long | the project's lead, else its tower, else the live owners of the entries that wait | a message, once per reason, with `go` as the way on |
| a plan, a target that needs his yes | the boss | one card |

**The todo.** `ready` hands the todo over to `car:<head>`, with `todo:hand-over` as today. `back` and `blame` send `todo:reopen`, an end sends `todo:settle` ([car settle](2026-12-23-car-settle.md)). When a version with a numeric label is live, sb also records `release:<name>/<target>@<label>`, so waits on a release go on by themselves.

**An owner who has closed.** The entry goes on without it. A `back`, or the line that closes tickets, goes to its successor (`src/pool/lineage.ts`); a session that was put away is woken, and one the boss has paused stays closed: sb keeps the words and it reads them when he continues it; else to the lead, else to the tower, with the branch and the reason. Each notice is kept until it was taken, and is sent again after a restart. An owner whose tab is there but not connected is waited for 10 minutes, one that another wake opens until it is there. No `back` is told where a newer head of the branch is registered: the todo and the old link follow that one.

**The moves.** A session asks every 15 seconds which of its todos have to move (`ship` with `do: todos`), and only the one that has the work now gets an answer. What is due is the difference between the registry and the todo, so no event records it. A `car:` link that no car has is looked up in the registries, at the one place where a car is looked up on the disk.

## Other machines

Built after the first use. Until then, a main at the home fetches such a branch and ships it with `branch`.

- A repository has one home: the computer where it was switched on. It tells its team in its `caps`, by a hash of the remote's address. A second home is refused by name.
- `ready` elsewhere goes there through Straw Link, as a new kind `ship` with the ability `ship.v1`: facts, never a command or a log. The head must be on the remote: `Push it first: git push origin fix/rounding.`
- The home fetches the head and works out diff, tier and `alone` itself. It takes proofs from the boss's own machines. From a teammate it takes none, so the reader reads that entry whole; the sender needs trust `dispatch`.
- With the home out of reach, the entry waits on its own machine, and `list` says so. `back` and the end return the same way, to the todo there.

## The guards

`src/ship/guard.ts`, for every session, subagent and tab of the home, in whatever folder it works:

| Refused | Answer |
|---|---|
| `git push` to the base, `gh pr merge`, `glab mr merge` into it | `Only sb moves main. Call ship on your branch.` |
| the `deploy` command of any target with `ask`: the same program, with every fixed word of that command and the target's name, in their order | `Customers get a version by the boss's yes. /boss ship plan shows him the plan.` |
| a slip to the tower | `This project ships with ship. Call it on your branch.` |

- The first two hold for repositories that are on, the second also for scripts run from the umbrella. The same script for a staging passes, since a word differs.
- It reads commands with today's lexer, shell wrappers included (`src/procs/guard.ts`), and compares them with `<state>/ship/guard.json`: the bases and `ask` commands of all repositories that are on, and which lanes are stopped for a refused push, written by the server at each change, so it also holds while the server is down. The program names that are fixed in `src/releaseguard.ts` go; the settings name them now.
- What the boss types himself is never refused. The base is not guarded in a repository where `ship` was never used.
- The guard is a rail, not a wall, as today: a program that hides its push is not seen. Then the base moved, and the lane tests again.

## What he sees

The same words everywhere: 等合併, 合併中, 已合併, 部署中, 已上線, 退回; Waiting, Joining, Merged, Deploying, Live, Came back. With them 停住了 / Stopped for a lane, 暫停 / Held for a target, 等你 / Waits for you for a plan. One table, `src/contracts/ship.ts`, gives page and terminal the words and the tone.

### The list

上線清單 (Ship list), one per repository, `gui/ship.ts`. A page of its own like the unattended machines' (`gui/pagedoor.ts`):

```
上線清單 · web                                    main
合併中   v42 · 測試 12 分鐘 · 第 1 輪
         #10 改版登入頁            3 小時
         #11 修正四捨五入          1 小時
等合併   #12 匯出加上日期          8 分鐘   等 api #4
         #13 移除舊欄位            5 分鐘   單獨上線
目標     test      v41 已上線 14:05        下一版 v42
         site-a    v38                     計畫：週五 17:00
退回     #9 新的篩選    測試失敗：filter.test.ts   2 小時
最近     v41 三件 · v40 一件、v39 五件（跟 v41 一起上線）
```

- A press on an entry opens its owner's conversation; one on a version its entries; one on 退回 the reason with the end of the log.
- A target that waits for another says 等 test; one that needs his yes says 等你：第一次部署, 等你：指令改了, 等你：部署的先後改了 or 等你：不再詢問, and opens the card: the whole commands, then the button 可以上線. The row itself has no button, as it cuts a long command. One whose command answered 75 says 現在不行 / Not now, with that command's last line. An `unchecked` version says 重測中 / Being tested again until a later one passes, and 沒有測過：ship 關著 / Not tested: ship is off where ship is off and no join is open.
- His buttons: 暫停 and 繼續 on a target or the lane, 現在就排計畫, 可以上線, and the card itself. They do what the commands do. 暫停 on the lane lets a running join end and starts no new one. Where nobody could be told, the card also has 開一個 agent, which does what ＋ in the list does.
- **Reasons in plain words.** `why` of the reader, joiner and deployer is one line in the boss's language, without file names. Where no model was asked (one entry, a red gate), the row says the step, 測試沒過, and the first line of the log that names a failure.
- `ShipView` also carries what the frames show: since when, who was told and what comes next for a stop or hold; the steps of a join and of a plan with their times; per version the targets that have it; the version an entry went live inside; the owner's session; the last lines of a log; when the view was read.
- Ended entries stay a day, and versions the last ten.

### Where it stands

| Place | What |
|---|---|
| ADE list | one row under the project's mains, 上線清單 with what counts (合併中 2 · 等合併 2), in the place of the integrator, the trains and the releaser. No row for a repository without entries or versions in the last 7 days, except on the first day after it was switched on or asked. A stopped lane or a held target puts the row in 要你處理 only when no agent could be told |
| ADE and page, a main's row | the state word of its newest entry |
| The three tabs | no rows of their own; the list names them, and a press opens them |
| Dashboard | the base's chip and the header's chip carry the counts and open the list, where the yard was |
| Zen | the plan's card, like every card |
| Terminal | the state word at the todo, by the row event the ledger draws already (`straw-boss:car-rows:v1`); `/boss ship` prints the list |
| Phone, 360 px | the list as one column: state, number and title on one line, time and reason under it; targets as rows of 44 px; reached from the project's row. No sideways scrolling |

`Net.ship: { repos, plan? }` takes the place of `yards`: one `ShipView` per repository, and beside them the plan of the home. His own page and his paired devices get it; an operate session, a teammate, the link and a remote turn do not. His presses have routes of their own (`ShipPresses`). Each names what he saw; if that is no longer so, nothing is done and the answer is 409 with the present view. The same press sent twice counts once.

### Commands

| `/boss ship` | |
|---|---|
| (alone) | prints the list of this repository |
| `on`, `off` | the switch, for this repository |
| `hold <target or lane> [until <time>]`, `go <target or lane>` | |
| `plan` | the customer plan now |
| `times [days]` | ready to live at the median and the slow tenth, gate runs, deploys, entries that came back |

## Switching a project, and back

- A repository whose project has no `integration` in `apps.json` is on from its second `ship`: the first one only says which base, gate and targets it found. Nothing is guarded or merged before that. The project is found with `projectAppsDir`, else `enclosingAppsDir` (`src/train/appsconfig.ts`), so a submodule finds its umbrella's.
- A project with `integration` stays on trains until `/boss ship on`, or until its main runs it on his word. The command first shows a draft of `ship.json` made from `apps.json`: base, gate from the full check, targets, `ask` for those that needed approval. `read` stays empty, since `apps.json` yields a version where `read` needs a commit. The main completes it, commits it, then runs the command again.
- **On:** new slips are refused with the way to `ship`. Trains that have departed end as they are, with their cars. A car that has not departed goes back to its owner with "call ship". The lane starts when the last train has ended, so both never push at once.
- **Off:** `ready` is refused. A join that runs ends; entries that wait go back to their owners with "send a slip". Versions still go to their targets, until these are held; the answer to `off` names them and the command that holds one. sb tests nothing more after the join that runs: the answer names what stays untested, the list and the todos say so, and switched on again it is tested. An entry that waits and lies on the base already, put there by hand, is merged and not sent home: in the version of the join that runs, else as one that nobody tested. Then trains may depart again.
- The switch is an event of the registry, so both ways are shown with their time.
- **The release with this spec** still has the old flow, for trains under way and for the way back. The next release removes it, with the switch, once `times` shows two weeks without a project on trains.

## What anchorloop says afterwards

In a release of its own, which sb does not wait for:

- `integrating`: the project contract is `ship.json`, "hand over" is `ship`. How to read a joined head and how to find whose red it is stay. Assembly, sizing, overlap, ledger, receive-car, urgent-car and stages go.
- `deploying`: what deploy and read commands must do (safe to repeat, say the commit, 75 for "not now"), and the rollback rule. The order of steps goes, as sb owns it.

Until then `prompts/main.md` says that in a repository with `ship` that tool is the hand-over route of both skills, and the role files hold the whole procedure. The contract check (`src/train/contract.ts`) applies to projects on trains only.

## Size

| | Lines | Prompt text |
|---|---|---|
| Today | 14,117 in 91 files | 21.8 KB: 12.0 KB for three roles, 9.9 KB in the others |
| New | about 5,300 | at most 4 KB: joiner 1.5, deployer 1.2, main 0.3, reader's brief 0.8 |

About 23,700 lines of tests go with the old flow, and 429 lines of `docs/how-it-works.md`.

Removed by slice 10:

| Where | Files (lines) |
|---|---|
| `src/train/`, 32 files, 4,003 | all but `appsconfig.ts` (393), which moves to `src/appsconfig.ts` without its integration half |
| `src/`, 17 files, 2,614 | `trainguard` 893, `traincar` 366, `trainboard` 202, `carline` 150, `cartodo` 150, `carrows` 146, `carwait` 114, `integrator` 82, `manifestslips` 73, `trainrole` 72, `sliphome` 65, `sliptodo` 62, `releaseguard` 45, `carslip` 33, `release` 23, `trainsign` 13, and the switch `trainswitch` 125 with its marks in the prompts |
| `src/server/`, 38 files, 6,620 | `carbook` 861, `traincmds` 605, `traingate` 550, `carlanding` 385, `trainyard` 334, `cartodos` 324, `carnotices` 309, `carkeep` 300, `carops` 295, `trainarchive` 290, `carduty` 224, `carrehydrate` 186, `carmirror` 162, `carproof` 160, `towertrain` 155, `carstore` 133, `trainsweep` 115, `carregistration` 105, `carclash` 95, `archivesweep` 92, `carjoin` 87, `archivecli` 86, `carretake` 80, `carplace` 77, `landingword` 77, `archivedtrains` 73, `carwaits` 73, `carcontext` 70, `carfate` 54, `trainledger` 44, `carsteps` 41, `trainnote` 41, `caroutbox` 38, `carrestartrule` 28, `clashcli` 21, `trainsettled` 21, `archivelock` 19, `carfiles` 10 |
| `gui/`, 3 files, 487 | `trains` 286, `yard` 122, `demo-trains` 79 |
| Prompts | `integrator.md`, `train.md`, `releaser.md` whole; the integration parts of `apps-config`, `tower-run`, `main`, `ally-run`, `tower`, `planning`, `lead` |

- `gui/deploy.ts` stays: it is the panel that opens a new unit, not a deploy of an app.
- `src/server/trainlock.ts` stays: heavy slots and resource lines use it. So do `src/capqueue.ts`, `src/heavy*`, `src/jobs/*`.
- About 90 files outside lose an import and a branch. `boss_duty` loses the kinds `integrator` and `releaser`, `boss_open_main` the roles `integrator` and `train`.
- The records of old trains stay on disk as they are; no code reads them.

## Slices

New code is in `src/ship/`. Each slice runs `npm run check:fast` and its tests, which fail before it, and brings its part of the guide in both languages.

**1. From `ready` to merged.** About 1,500 lines.

- Files: `src/ship/{events,fold,store,settings,derive,lane,run,git,ops,parts,tell,view,words}.ts`, `src/server/shiphost.ts`, `src/shipprint.ts`, `src/shiptool.ts` (`ready`, `list`, `withdraw`, `go`, `verdict`), `roles/reviewer.md` (its `verdict`), `src/contracts/ship.ts` (states, words, `ShipView`), `src/server/{main,cli}.ts`, `/boss ship`, `on`, `off`, `hold` and `go` for the lane in `src/boss.ts`. The pruning of worktrees passes over a detached one already, as all of sb's own here are.
- **The switch** is here: `on`, `off`, and the first call that only tells. `on` refuses a project with `integration` until slice 8 is in, and so does `ship`.
- **One reviewed entry at a time**, the one case without a read, so no tab is needed yet. In every tier `ready` refuses a head without a good review of that very head: `The first version joins reviewed heads only. It needs a review of 3f2a91c by another session.` A repair after a review counts from slice 3 on. An entry whose head lacks the base, or falls behind by more than release files, comes back with `Merge main into it and have that reviewed.`
- **A red gate** does what the table says for one entry: the base first, then one more run.
- **`needs`** is refused until slice 3. **After another tree** the lane stops and tells; a reviewer child's good `verdict` on the base's tip, then `go`, starts the join of the tip.
- **`back`** and a stopped lane send a message: a `back` to the owner's live session, or else to the lead or the tower; a stop to the lead or the tower, or else to the live owners of what waits. The todo is left alone: hand-over, reopen and settle come together in slice 5.
- **The hooks** are fixed here, in `src/ship/parts.ts`. A part has any of `event(e, state)`, `tick(state, now)`, `mayBoard(entry, aboard, state)` and `mayStart(state)`. A part with `tells` only tells, so its `tick` runs also while an unknown event stops the rest. `mayBoard` and `mayStart` answer with a reason or nothing, and the lane goes by them alone: it asks `mayStart`, then `mayBoard` for each waiting entry, urgent ones first, then by place. Here the one condition is that `aboard` is empty (the part `bus`); slice 3 puts the bus, `alone`, `needs` and a repaired head there, slice 4 the wait after an `alone` version, slice 8 the last train. The lane also calls `read(join, round, state)` and `repair(trouble, state)`: the first part that has one answers for all. Here `read` is the part `reviewed`, the one case without a reader, and nobody repairs. The named parts are `bus`, `reviewed`, `tabs`, `red`, `targets`, `tell`, `plan` and `link`. A slice adds its file and one line there, and changes nothing else in the lane or in `main.ts`.
- Tests first: `tests/ship-fold.test.ts` (each state; a cut at each line; a newer event stops); `tests/ship-ready.test.ts` (no arguments from a main whose todo is bound to a worker's branch; each refusal of this slice; the first call and the second; twice; after `back`; a newer head keeps place and todo; a commit during the review, a verdict with a P1, and an older good one are no review); `tests/ship-lane.test.ts` (real git with a bare remote: merged and read back; base moved, also in the second of the push; a red gate; a refused push stops the lane and names `merge`, and `go` takes the new settings; `merge` that refuses, answers 75, runs out of time, or lives through a restart; another tree; a release commit keeps gate and read, with and without `merge`, one with another line does not; the umbrella's worktree is fresh; time in a line is not counted; server killed after each event, the push included; lost twice; no remote; a second Herdr's server runs nothing); `tests/ship-random.test.ts` (the invariants).
- Real run: one change of a small repository, from `ship` to merged, with a server restart during the gate.

**2. The tabs.** About 450 lines. After 1.

- Files: `src/ship/{tabs,brief}.ts`, `src/ship/ops.ts` (their one call), `src/shiptool.ts` (the verbs of the tabs), `src/{index,panesession}.ts` (what such a pi loads), `src/sbcore/{newmain,router}.ts` (it opens where a new main does), `src/server/capops.ts` (they count in the device row).
- **A later slice** writes `askFor` and reads `cameOf` (`src/ship/tabs.ts`); nothing asks for a tab before.
- Tests first: `tests/ship-tabs.test.ts` (opens without a workspace; model and second model; a trust question; one verdict, only from its own tab; dead, then once more, then the way without a model; closed at the end; three at most). Real run: one reader in Herdr and one in Core.

**3. The bus.** About 420 lines. After 2.

- Files: `src/ship/{bus,needs,read,red}.ts`, `roles/tabs/joiner.md`. The parts `bus` and `reviewed` of slice 1 move out of `parts.ts` into `bus.ts` and `read.ts`.
- **The lane** changes where it took one entry for granted: a joined head is made from the base the join knows, so that a joiner's answer fits each later pass; an entry that gets off ends the gate that runs; and another tree starts a join of the tip by itself instead of a stop.
- **Another tree with a P0 or P1** stops the lane until the repair is merged, see [Red](#red).
- Tests first: `tests/ship-bus.test.ts` (everything ready leaves together; `alone`; `needs`, its circle, and one whose entry was replaced; a repaired head; another tree with a P0; urgent stops a gate; a red one gets off and the rest merges; a read cut off, then the whole diff again; the base red before anybody is blamed; a second run green; tracked files changed; a joiner that touches other files; without any model a conflict sends the later entry back and a red one stops the lane; several merged by hand, also under a `merge` and while one gets off; two repairs that need each other, and a bad one beside a good one; a circle by commit, whichever comes second, also with more commits on the branch; a fault on the base that no entry brought, and one the next reader would miss; a repair that cannot try; one squashed by hand; a server killed while one gets off beside a fault on the base).

**4. Deploys.** About 750 lines. After 2.

- Files: `src/ship/{targets,deploy,seen,allow}.ts`, `roles/tabs/deployer.md`, `src/server/shipcard.ts`, `src/pool/releases.ts`. Its guide page shows how to write `deploy` and `read`, and how `read` turns a version into a commit by its tag.
- Tests first: `tests/ship-target.test.ts` (newest wins, skipped ones live by ancestry; a new, renamed or changed target waits for his yes, also where only its `after` changed; `after`, and one closed staging; a stable cut; a hotfix not merged back holds; moved back by hand holds; undo to what ran; an `alone` that failed ships with its repair, also where CI deploys; an undo that never took hold; two failures hold; `go`, and its refusals; 75; no `deploy`; `read` that fails once or twice, or prints a date, a short id or a version git does not know; a base that was reset; a version that failed and still answers; a turn on a line, with a hotfix or a pause while it waits; git that keeps failing; `needs` across repositories; killed in the middle).

**5. The owner.** About 350 lines. After 1.

- Files: `src/ship/{tell,todos,fate}.ts`, `src/shiprows.ts`, `src/server/{shiphost,carfate,waitresolve,claimops,capops}.ts`, `src/owner/ship.ts`. `waitwatch`, `ticketwatch` and `todoseek` ask `carfate` and the slips of `capops`, so they stay as they are.
- Tests first: `tests/ship-owner.test.ts` (hand-over, reopen, settle; one line for an entry with tickets, none without; replaced, and its old link; owner closed, put away, handed on; a notice survives a restart; `car:` waits read the registry as well as the car book).

**6. What he sees.** About 650 lines. After 1, against `src/contracts/ship.ts` and sample data.

- Files: `gui/{ship,demo-ship}.ts`, `gui/ship.css`, `gui/{adelist,adephone,render,main,pagedoor}.ts`, `src/net.ts`, `src/shipprint.ts`, `tests/budgets.json` (a row for the new chunk).
- Tests first: `tests/gui-ship.test.ts` (each state, 360 px, no train display where `ship` is on); `tests/ship-print.test.ts` (terminal and page say the same words). Then a look at it in the three modes and on a phone.

**7. Customers.** About 450 lines. After 4.

- Files: `src/ship/plan.ts`, `src/server/{shipcard,waitcard,towermemory}.ts`.
- Tests first: `tests/ship-plan.test.ts` (one card for two repositories, by target, then `needs`; a newer version closes the card, and a press on the old one runs nothing; renewed after 24 hours; no tower; nothing without a yes; one closed customer; a failed step ends the plan).

**8. Guards and trains.** About 400 lines. After 3, 4 and 5.

- Files: `src/ship/{guard,trains,draft,times}.ts`, `prompts/main.md`, `src/server/towerdirect.ts` and `src/trainguard.ts` (refuse new slips and departures where `ship` is on), the guide pages, `commands.md`, `docs/how-it-works.md`.
- Tests first: `tests/ship-guard.test.ts` (base and customer commands, through wrappers and from the umbrella; the staging command passes; a request with more than `ship.json`; his own words pass); `tests/ship-trains.test.ts` (a submodule finds its umbrella; on with a train under way: it ends, then the lane starts; off with entries waiting; never both).

**9. Other machines.** About 300 lines. After the first use of 1 to 8.

- Files: `src/ship/remote.ts`, `src/link/{kinds,config}.ts`, `src/server/shiplink.ts`.
- Tests first: `tests/ship-link.test.ts` (sent while the home is away; two homes; a teammate below `dispatch`; hostile text and a false tier).

**10. The old flow goes.** A later release, about 14,000 lines less. After every project is on.

- Check: the full suite, `git grep -i "integrator\|trainboard\|train_car"` finds nothing in `src`, `gui` and `prompts`, and the main's tool budget is lower than before.

After 1, slices 2, 5 and 6 can be built side by side, each in its own worktree; after 2, slices 3 and 4. Slices 1, 3, 4, 7 and 8 decide what is merged and deployed, so each gets a fresh reviewer; 9 is also reviewed for hostile input.

**Proof after the release:** one real project for a week, `/boss ship times` beside the first table here: hours from ready to live, gate runs, deploys.

## Left out at first

Not forgotten; built only when the first use asks for it.

- sb opening and merging a merge request itself with `gh` or `glab`: `merge` does it.
- Splitting a red join in halves when no joiner can start: the lane stops and somebody is told.
- Looking up the CI status of a head in `ready`: it decides nothing.

## Risks

- **A repository without still-green** pays a full gate for each round. One red then costs a second full run. The replay counts this.
- **Larger joins.** No red came from two cars of one train in 414 trains, which held few cars; the largest bus in the replay carried 16. Files that two entries touch are named to the reader for this reason.
- **The derived tier asks for more reviews.** It rates 45 % of the cars strict, where agents rated 35 % heavy.
- **Commands from a file in the repository run with the server's rights.** The gate runs code of the entries, as a train's gate does today. `ship.json` counts only once merged, and a change to it is strict.
- **`read` that lies** makes a version live that is not.
- **A changed script behind an unchanged `deploy` command** asks nobody. Its entry is strict, as a deploy file.

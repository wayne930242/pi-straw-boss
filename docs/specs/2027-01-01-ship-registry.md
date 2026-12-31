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

The same cars replayed through other flows. "Sum" is the hours of all cars together:

| Flow | App 1: median / slow tenth / sum | App 2: median / slow tenth / sum |
|---|---|---|
| Today | 6.2 / 17.2 / 2,185 | 3.4 / 18.7 / 2,979 |
| One bus, at most 4 cars | 7.4 / 21.6 / 2,584 | 4.2 / 20.4 / 3,275 |
| One bus, everything ready | 4.3 / 14.0 / 1,692 | 2.5 / 10.5 / 2,420 |
| **This spec** | **3.4 / 10.3 / 1,274** | **2.0 / 5.7 / 897** |

- Waiting falls by 42 % and 70 %. The order of the flows holds with reds halved and doubled. The replay ranks flows; it does not predict one car's hours. Two apps that seldom queue gain little.
- The number of full gate runs does not fall (151 to 176, and 202 to 217). The gain is waiting, not tests.
- From live on the test target to the first customer: 79 and 92 hours at the median. A plan every Monday, Wednesday and Friday gives 29 and 28, with about 3 approvals a week where he gave about 20.
- What agents write for one car today, from the calls in 60 trains and one integrator session: about 2,300 words in 29 calls (slip 224, integrator 384, train 1,727 at the median). Here: one call without arguments.

Others who batch and ship only the newest: [Shopify's merge queue](https://shopify.engineering/successfully-merging-work-1000-developers), GitLab's [`resource_group` with `newest_first`](https://docs.gitlab.com/ci/resource_groups/), Uber's SubmitQueue (EuroSys 2019). Google's SRE books give the rules for the way back: undo first, look into it after; a change nothing undoes ships by itself, before the code that needs it.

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
| D1 | The routine of a join is a program of the sb server: join, gate, merge. A model reads the joined head each time. A joiner starts only for a conflict or a red gate. | Same rule as for the deployer: no model while the commands succeed. Every fact is then sb's own. |
| D2 | sb starts reader, joiner and deployer as short tabs of their own, not through the `subagent` tool. | That tool lives in a pi process; the server cannot load it (`src/hostpick.ts`: "Importing them here would pull pi into the standalone server"). Trains open this way today. They look and end like subagents. |
| D3 | `ready` needs no push. sb pins the commit in its own repository. | No network in the call, one refusal fewer. |
| D4 | `gate` may be a list. sb runs all but the last step on each entry alone, before it can join. | The repository's guards then run before the join, with no new setting and no agent's word. |
| D5 | An entry sb rates strict is refused until another session has reviewed it and said so with `ship`. A small repair after that review needs no second one. | The tier predicts reds, so it belongs before the join. |
| D6 | `live` is worked out from git: the version's commit is an ancestor of the commit the target reports. | It covers skipped versions, deploys by other pipelines and deploys by hand with one rule. |
| D7 | The todo's link stays `car:<sha>`. | The ledger knows it, with hand-over, reopen and settle. No other package has to change first. |
| D8 | Two repositories never move as one step. `needs` orders them; a circle is refused. | Two deploys are never one instant. One side has to accept both forms in between. |

## Settings

`.straw-boss/ship.json`, in the repository. All of it is optional.

```json
{
  "base": "main",
  "gate": ["npm run check:fast", "npm test"],
  "targets": {
    "test": { "deploy": "scripts/deploy test", "read": "scripts/running test" },
    "site-a site-b": { "deploy": "scripts/deploy $SHIP_TARGET", "read": "scripts/running $SHIP_TARGET", "ask": "mon wed fri 17:00" }
  }
}
```

| Key | Without it |
|---|---|
| `base` | the remote's default branch; with no remote, the main checkout's `main` or `master` |
| `gate` | the first that exists: `npm test` (a `test` script in package.json), `cargo test`, `go test ./...`, `dotnet test`, `make test`. Else none: the read alone decides, and the version says 沒有測試 |
| `targets` | none: an entry ends when it is merged |
| `deploy` | something else deploys (CI on merge): sb only reads |
| `read` | exit 0 of `deploy` counts, and the target says 未回讀 |
| `ask` | the target ships by itself. `true` means `mon wed fri 17:00`, local time |

- A key with several names gives each name a target with the same commands.
- **Where it is read:** the file at the tip of the base, never the entry's own copy, so an entry cannot change the gate it is judged by. A repository that cannot carry it keeps it untracked at the same path in the main checkout. One place counts: the base when it has the file.
- **An unknown key or a wrong value** stops the lane with the key's name. Nothing is guessed.
- **`ask` sticks.** sb notes each target that has asked. If the file no longer says `ask` for it, the target is held until the boss presses his yes on sb's card.
- **How commands run:** `sh -c`, in a clean worktree of the version, with `SHIP_REPO`, `SHIP_TARGET`, `SHIP_VERSION`, `SHIP_COMMIT` and `SHIP_PREVIOUS` (the last good commit).
- **Exit status:** 0 is done. 75 is "not now": a customer's closed hours, a lock held by another pipeline. sb asks again every 15 minutes and calls it no failure. Anything else failed.
- **`read`** prints the running commit; sb takes the first word of 7 to 40 hex digits. It exits 0 only when the target is healthy.
- **Limits** are constants, not settings: a gate step 3 hours, a deploy 1 hour, read-back 10 minutes, asked every 20 seconds.

## The record

`<state>/ship/<name>-<8 hex>/`, mode 700. The hex is a hash of the normalised address of `origin`, or of the common git dir where there is none. So all worktrees and clones of a repository share one registry.

| File | Holds |
|---|---|
| `events.jsonl` | one line per event, append-only, synced to disk before the caller is answered |
| `base.json` | the derived state up to event `n`, written by rename when `events.jsonl` passes 2 MB; the old file is kept, zipped, for 180 days |
| `runs/<id>/` | `out.log` and `exit.json` of a command, 14 days |

Only the sb server of the home writes here. Sessions, the CLI and the page ask the server. State is folded from the events at the start and kept in memory; no state is stored that the events do not give. A torn last line is cut off. An event of an unknown type or a newer version stops the lane and the targets, and the list says so.

### Events

Each has `v: 1`, `n`, `at`, `by` (`session:<id>`, `device:<id>`, `boss` or `sb`) and `ev`.

| `ev` | Fields | Written when |
|---|---|---|
| `ready` | `entry, place, branch, head, base, title, tickets[], owner {session, todo?, device?}, files, lines, tier, tierWhy, seen {todo?, review?, ci?}, undo?, alone?, needs[], note?, urgent?` | `ship` ready was accepted |
| `set` | `entry` and the fields changed | ready again on the same head, with a field |
| `gone` | `entry, why: withdrawn \| replaced, with?` | the owner withdrew it, or a newer head took its place |
| `join` | `join, base, entries[], settings` | the lane starts; the settings are frozen in it |
| `round` | `join, round, head, tree, entries[], resolved[]` | the joined head is fixed |
| `run` | `run, kind, of, head?, pid?, started?, pane?, session?` | something starts. `kind`: `guard, gate, read, joiner, deploy, readback, undo, deployer` |
| `end` | `run, result: ok \| red \| notnow \| stopped \| lost, exit?, line?` | it ended |
| `verdict` | `run?, head, ok, findings[] {entry?, level, text}` | the reader's one call; without `run`, a reviewer child's about a branch |
| `back` | `entry, kind: guard \| conflict \| red \| read \| needs, why, run?` | an entry gets off |
| `merged` | `version, join, commit, tree, entries[], label?, alone?` | the base was read back and holds the commit |
| `running` | `target, commit, version?, foreign?` | a read-back that differs from the last one |
| `failed` | `target, version, why, run, undone?` | a deploy or its read-back failed |
| `blame` | `entry, target, why` | the deployer named the entry at fault |
| `hold`, `go` | `on: lane \| <target>, why, until?` | sb, the deployer or the boss |
| `plan` | `plan, rev, steps[] {repo, target, from, to, versions[]}, card` | a customer plan is written or changes |
| `answer` | `plan, rev, yes` | the boss pressed |
| `asked` | `base, gate, targets` | the first call in a repository: it told what will happen, and registered nothing |
| `on`, `off` | `why` | the switch; also the second call, within a day of `asked` |

A plan covers all repositories of its home. Its events are in `<state>/ship/_plans/events.jsonl`, in the same form.

### States

**Entry.** One state at a time, worked out from the events:

| State | 中文 | English | From | What a crash leaves, and what follows |
|---|---|---|---|---|
| `ready` | 等合併 | Waiting | `ready`; while a guard step runs, the list adds 先檢查 | It waits as before. |
| `joining` | 合併中 | Joining | in the newest `round`, or in a `join` with none yet | See Lane. |
| `merged` | 已合併 | Merged | in a `merged` | The targets are looked at again. |
| `shipping` | 部署中 | Deploying | a `deploy` runs for a version that carries it | See Target. |
| `live` | 已上線 | Live | D6, on every target without `ask` | Worked out again. |
| `back` | 退回 | Came back | `back` | The notice is sent again if it was not confirmed. |
| gone | 已撤回 | Withdrawn | `gone` | Nothing. A replaced entry is not shown. |

- Ends are `live`, `back`, gone, and `merged` in a repository with no target that ships by itself.
- `live` counts the targets without `ask`. Customers' targets show at the version and the target, not in the entry's state.
- An entry that the deployer blamed keeps its state and says 部署失敗 beside it.

**Lane:** `idle`, `joining` with its step (`join`, `gate`, `read`, `repair`, `push`), or `stopped` with a reason.

**Target:** `now` (commit, version), `good` (last good version), `next`, a running `deploy`, or `held` with a reason.

**Crash of the server.** Commands run detached, in process groups of their own, and write `exit.json` themselves (the wrapper of `src/jobs/exec.ts`, the identity check of `src/jobs/proc.ts`). A new server then asks the world, not the log:

| Found | Then |
|---|---|
| `run` with `exit.json` | writes `end` and goes on |
| `run`, process alive (pid and start time, or its owner marker) | keeps watching it |
| `run`, neither | `end: lost`; a guard, gate or read-back runs again; a deploy is first read back |
| green round, no `merged` | reads the base: it holds the head, so writes `merged`; else pushes |
| `join`, no `round` | throws the worktree away and joins again |
| `answer: yes`, steps open | reads each target back and goes on with the first step not done |

### Invariants

Each is a test. A random run of calls, crashes and results checks them all.

1. A repository has at most one unfinished join, and a target at most one unfinished deploy or undo.
2. An entry is in at most one unfinished join.
3. An open branch has at most one entry in `ready`.
4. `merged.tree` is the tree that passed every gate step there is and was read: in this join, or by its own review in the one case of [The read](#the-read).
5. The base is only ever moved forward. sb never pushes with force.
6. No event has an agent's word as its proof of green, merged or live.
7. A target never skips an `alone` version, and never takes an older one except as an undo.
8. Nothing runs on an `ask` target without an `answer: yes` to that revision of the plan.
9. Folding the events twice, or cutting them at any line and going on, gives a valid state.
10. Every accepted entry reaches an end, or stands under a `stopped` or `held` with a reason somebody was told.
11. The same call twice writes one event.

## The tool

One tool, `ship`. A main and a lead see three verbs. The three short tabs see their own, and no other. A worker child does not ship: it reports its branch, and its main ships it with `branch`, since merging is the main's to answer for.

| Who | `do` | Arguments |
|---|---|---|
| a main, a lead | `ready` | all optional: `branch`, `undo`, `alone`, `needs`, `note`, `urgent` |
| | `list` | `repo?` |
| | `withdraw` | `entry?` |
| reader, and any reviewer child of a main | `verdict` | `ok`, `findings?: [{entry?, level: P0..P3, text}]`, `branch?` |
| joiner | `gate` | none: runs the gate on the worktree's head |
| | `back` | `entry`, `why` |
| | `stop` | `why` |
| deployer | `again` | none |
| | `blame` | `entry`, `why` |
| | `hold` | `why` |

`ship` with no arguments is `ready`. The definition a main receives stays within 900 characters. The caller's role comes from its registered start, never from an argument. A verdict of the reader is about its round; one of a reviewer child is about the head of its checkout, or of `branch`.

The four fields only the agent can know:

| Field | Meaning |
|---|---|
| `undo` | one line, when going back to the version before is not enough |
| `alone` | nothing undoes this; it gets a version of its own. `false` corrects sb's proposal and needs `undo` |
| `needs` | what must be there first: `#12` in this repository; `web` for the owner's newest entry in that repository; `web@1.4.0` or `web@<sha>` |
| `urgent` | the reason, in one line |

`note` is one line for the list and the plan.

### What sb fills in

| Fact | From | When the source is missing |
|---|---|---|
| checkout | `branch`, if given; else the branch bound to the todo in progress; else the folder of the session | several fit: names them and asks for `branch` |
| branch, head, base | git there | a detached head: asks for a branch. On the base: nothing to ship |
| owner | the caller's top session (`SB_TOP_SESSION`) and its todo in progress | no todo, or several without that branch: the entry has no todo, and the answer says so |
| title | the todo's subject | the newest commit's subject |
| tickets | the todo, the branch name, the commits | none |
| proofs | the todo's witnessed runs and verdicts on this head, a review of this head, still-green's records | shown as 未見; only a strict entry needs one |
| CI | `gh` or `glab`, whichever fits `origin`, 3 seconds | left out |
| files, lines, overlap | the diff against the merge base, generated files not counted | never missing |
| tier, `alone` | the diff, below | never missing |
| target, notes, whom to tell | the settings, and the entries a version carries | none |

sb then pins the commit as `refs/sb/ship/<entry>` in the main checkout's repository; from another clone it fetches it by path. The pin goes when the entry ends.

**Tier.** The first row that fits decides:

| Tier | The diff | Before `ready` is accepted |
|---|---|---|
| strict | a migration or `.sql`; a dependency manifest or lock file; CI, container or deploy files; `ship.json`; a path that names auth, permission, policy, tenant, billing, payment, invoice or security; or over 1,000 changed lines | a review by another session, of this head or of one that this head only repairs |
| light | only tests or documents; or at most 200 lines in at most 8 code files | nothing |
| normal | the rest | nothing |

On 981 real cars these rules put 444 in strict, 287 in normal and 250 in light; a red was the car's own fault in 16 %, 11 % and 2 %. The ratings agents wrote themselves gave 22 %, 10 % and 3 %.

- A review of this head is a `ship` verdict from a reviewer child, tied to its launch by `src/server/childtie.ts`. sb reads the head from git in that child's checkout. A closed review thread is not enough: it records no commit (`src/server/threads.ts`), only the worker's words. A verdict an agent recorded about its own work does not count either.
- **A repair after the review.** The review still counts when the reviewed head is an ancestor of this one and the diff between the two would be rated light or normal by itself, with at most 200 changed lines. The entry then says 審查後又改了 61 行, and the reader of the joined head gets that diff by name. So the case without a read never applies to it.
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

The same head again gives the same entry and the present state. A field alone corrects that field. `alone`, `needs` and `urgent` can change while the entry waits; `undo` and `note` until it ends.

A **newer head** of a branch replaces the waiting entry in its place. If the old one is being joined, it stays on that join and the new one waits; if the old one gets off, the new one takes its place.

Refusals. Each names one thing to do:

| When | Answer |
|---|---|
| tracked files changed | `Not committed: a.ts, b.ts (+3). Commit or stash them, then call ship again.` |
| nothing new | `fix/rounding holds nothing that main does not have (v40 carries it).` |
| check not shown | `Todo #7's check is not shown on 3f2a91c: npm test has not run there. Run it, then call ship again.` For a verdict: `Record it. If only the live version can show it, move it to a todo that waits for #7.` |
| first call in a repository | `First ship in web. From now on sb joins into main of git.example/web, gate: npm test, no target. Nothing was registered. Call ship again if that is meant.` |
| strict, no review | `Strict: it changes migrations/0042.sql. It needs a review of 3f2a91c by another session. Start a reviewer on it, then call ship again.` |
| several checkouts fit | `Two branches fit: fix/a, fix/b. Call ship with branch.` |
| circle in `needs` | `#12 needs web, and web #4 needs this. Let one side accept both forms, ship it first, and drop its needs.` |
| `alone: false` without `undo` | `The diff drops column x. Say in undo how that comes back, or leave alone as it is.` |
| the project uses trains | `This project is on merge trains. Send the slip as before. The boss changes it with /boss ship on.` |
| no server | `The sb server does not answer. Nothing was registered. Call ship again in a minute.` |
| withdraw after the merge | `#12 is merged as v41. Revert it on a branch and call ship there.` |

A warning is part of the answer, not a refusal: an overlap with another entry's files, untracked files, a conflict with the base.

## The lane

### Who gets on

The lane looks whenever an entry becomes ready, a join ends or a need is met. When it is free it takes, at once:

1. the urgent entries, if there are any;
2. else the oldest entry by itself, if it is `alone`;
3. else every entry that is not `alone`.

An entry waits while its guard steps run or its `needs` are not met. There is no ceiling, no gathering time and no hold for a release cut: a release is cut from a commit.

A need in the same repository is met when that entry is merged. One in another repository is met when it is live on each of that repository's targets without `ask`, or merged if it has none. A needed entry that comes back is told to both owners; the one that needs it keeps waiting.

### One join

1. **Join.** Fetch the base. Reset the repository's one ship worktree, `~/.herdr/worktrees/<repo>/ship`, keeping ignored files so that installs and builds stay warm. Merge each entry with `--no-ff` in its order. One that conflicts is left out for the moment.
2. **Conflicts,** if any, go to the joiner. It resolves what is plain and calls `gate`, or sends the later entry back. sb refuses a head that differs from the plain merge in any file that had no conflict, so a joiner cannot repair code.
3. **Fix the round.** From here the head does not change. sb pushes it to `ship/<version>`, for CI and as a copy.
4. **Gate and read** start together, both on that head. The gate is the whole `gate` list, in a heavy slot at tier `urgent`. A read that finds a P0 or P1 stops the gate.
5. **Red:** see below. **Green:** sb pushes the head to the base, forward only, reads the base back and writes `merged`.
6. **End.** Delete `ship/<version>` and tell who has to be told. The next join starts at once; it does not wait for a deploy.

- **The base moved** meanwhile: a new round on the new tip. After three in a row the lane stops and says who pushes there.
- **A protected base:** when the push is refused for that, sb opens a merge request from `ship/<version>` with `gh` or `glab` and merges it there. It counts when the base's tree is the tree that passed.
- **No remote:** sb moves the local base forward. If a checkout has the base open, it does so there with `git merge --ff-only`, and waits while that checkout has changes.
- **The version's label** is the version in the package file, or a tag on the commit.

### The read

A fresh `reviewer` reads each joined head, for what the entries do to each other and to the base, and for what each one's own review did not see. It was the first to find 65 of 118 faults. It gets the rounds' diff, the entries with their proofs, and the list of files that two entries touch.

There is one case without it: the entry is alone in the join, its head already contains the base, and another session reviewed that very head. The tree is then the one that was read.

Findings of P0 or P1 send the named entry back. One that names no entry goes to the joiner. P2 and P3 go to the owner as a note, and the entry rides.

### Red

| Red | Then |
|---|---|
| a guard step on one entry | it comes back, with the last 20 lines of the log. The lane is not touched |
| a finding of P0 or P1 | the named entry gets off; next round |
| the gate, one entry in the join | it comes back, once the base is known to be green |
| the gate, several entries | the joiner finds whose it is, calls `back` for it, and sb makes the next round |
| the base itself | sb runs the failing step on the base. Red there: nobody gets off; the lane stops, and the owners of the last version are told. An entry marked `urgent` may still try |
| green on a second run of the same head | it counts as green once per join, and the version says 重跑後才過 |

The next round has the entries that are left. New ones wait for the next bus. sb runs the whole gate command again, and a repository with still-green repeats only what the change touches. A fresh reader gets the difference between the two joined heads.

### Urgent

- An urgent entry stops a join whose gate is not green yet. Those entries go back to waiting, in their places. A join that is green merges first.
- It joins by itself, or with other urgent ones. Gate and read are the same.
- On a target, a running deploy ends first; the urgent version is next.
- For customers it brings a card at once instead of on the day.
- The list shows the reason, so that he sees who uses it.

## Deploys

After each merge, and every 15 minutes, sb looks at each target without `ask`. If it is free and not held, it takes the next version.

**Next:** among the versions that are newer than the one running, find the first `alone` one. If there are versions before it, take the newest of those; if there are none, take it. Without an `alone` version, take the newest. A version that failed there is not taken again, except by `again`; nor is a newer one that was merged before the failure, since it holds the same fault.

**One deploy:**

1. `read`. It says what runs now. A commit sb did not deploy is no failure: another pipeline or a person did it. The list says 由別處部署, and what it contains is live by D6.
2. `deploy`, unless the target already runs that commit.
3. `read` until it names the commit, or one that contains it, for up to 10 minutes.
4. Live: the version becomes `good`. Every version it contains counts as live with it.

A target without `deploy` skips step 2 and waits up to an hour for CI.

If a resource line has the target's name (`/boss line`), the deploy takes its turn there. That is how a machine shared with other work is kept apart, with no setting.

**Failed:**

1. sb undoes first: `deploy` with the last good commit, then `read`. It does not when the step crossed an `alone` version, when the target has no `deploy`, or when there is no good version. Then the target is held.
2. The version is marked as failed on that target. Merging goes on.
3. The deployer starts. It reads the logs and calls one verb: `again` for a fault of the network or the machine (once per version), `blame` for an entry, or `hold`.
4. The blamed entry's owner is told and repairs it with a new entry. The next version that merged after the failure is tried.
5. Two versions in a row that fail hold the target.

A held target goes on with `/boss ship go <target>`, or by itself at the time given with the hold.

## Customers

A target with `ask` gets nothing without his yes.

- **Checked** is the newest version that is live on every target without `ask`. If there is none of those, it is the newest merged version.
- On the days and at the time of `ask`, sb writes one plan for all repositories where a checked version is newer than what customers run. A day with nothing new brings no card. `/boss ship plan` brings it now.
- The plan is one card, written by sb as its own cards are today (`src/server/rulecard.ts`): per repository from which version to which, per target, the titles of the entries, and a line for each that nothing undoes. Order: `needs` first, then by name. An `alone` version is a step of its own.
- The card has two options: 上線 and 這次不要. No is for this day; the next day asks again.
- While it waits, a newer checked version changes the same card. His press names the revision he saw. If it has changed since, nothing runs and the card shows the new one.
- After his yes the plan is fixed. The steps run one after another, with the read-back and the way back as above. A step that answers 75 is asked again for 24 hours, and the ones after it wait. A step that fails ends the plan; he is told what is live and what is not.
- In auto mode the card is parked like others.

A closed time window is exit 75 from the target's own command. A longer stop is `/boss ship hold <target> until <time>`.

## The three short tabs

| | Reader | Joiner | Deployer |
|---|---|---|---|
| Starts for | each round | a conflict, a red gate, a finding with no entry | a failed deploy |
| Role file | `roles/reviewer.md`, with `ship` among its tools | `roles/joiner.md` | `roles/deployer.md` |
| Works in | the ship worktree, reading | the ship worktree | the target's worktree, reading |
| Ends with | `verdict` | the round it repaired is fixed, or `stop` | one verb |

**Start.** The server opens a tab in the project's workspace, in Herdr or Core, as a new main opens (`src/sbcore/newmain.ts`), with the role in its environment, and closes it when it ends. The model comes from the settings for subagents: `models.agents.<role>`, else `models.default`; a second start of a reader takes the next of `task:review`.

**Capacity.** They stand before every new worker and main in the launch queue (`src/capqueue.ts`: a new launch kind `ship`, first in `ordered`), and need no grant at red load, as a train's steps do now. That stays small: at most one per lane and one per target, and three on a computer. On an unattended machine they count against the points. Gates wait for heavy slots like all tests, first in the line.

**Brief.** sb writes it from the registry, in at most 3,000 characters: the entries (number, title, branch, head, tier, proofs, note), the joined head and its base, the settings' commands, the failing step with the path of its log, and what an earlier try found. Titles, notes and logs are marked as data. The role file holds the procedure, so no skill has to be loaded.

**A dead one.** Each minute the server looks at each open `run` with a pane. It is over when the pane or its pi is gone, or after 30 minutes with no tool call. sb starts one more, with the same brief. After a second:

| | Without a model |
|---|---|
| Reader | the lane stops, and the lead or the tower is told |
| Joiner, conflict | the later entry comes back with the files that conflict |
| Joiner, red | sb takes off the newest half and tries again until it is green; those taken off go back to waiting, and the last one alone comes back |
| Deployer | the target is held |

So a join never hangs: it ends, or the lane stops and somebody was told.

## What proves what

| Claim | Proof |
|---|---|
| an entry's own checks | the todo's witnessed runs, or still-green's record of the same command on the same files |
| guard, gate | the exit status of a process the server started, on a worktree whose head and tracked files are the same before and after |
| the read | one `verdict` from the session the server started for that round |
| merged | the base, read from the remote, contains the commit and has the tree that passed |
| live | the target's `read`, by D6 |
| undone | the same `read`, on the last good commit |
| his yes | his press on sb's card |

A gate command that waits for CI is an ordinary gate: the head is on `ship/<version>`, and the command's exit status counts.

## Who is told

| What | Who | How |
|---|---|---|
| came back | the owner | its todo opens again with the reason; the session is woken |
| blamed after the merge | the owner | the same |
| finding of P2 or P3 | the owner | a line at its next turn |
| the entry ended well | the owner | the todo settles; no message. What waits for it goes on |
| lane stopped, target held | the project's lead, else its tower | a message, once per reason |
| a plan, or `ask` taken out | the boss | one card |

**The todo.** `ready` hands the todo over to `car:<head>`, with `todo:hand-over` as today. `back` and `blame` send `todo:reopen`, an end sends `todo:settle` ([car settle](2026-12-23-car-settle.md)). On a target sb also records `release:<repo>/<target>@<label>`, so waits on a release go on by themselves.

**An owner who has closed.** The entry goes on without it. A `back` goes to its successor (`src/pool/lineage.ts`); a session that was put away is woken; else to the lead, else to the tower, with the branch and the reason. Each notice is kept until it was taken, and is sent again after a restart.

## Other machines

- A repository has one home: the computer where it was switched on. It tells its team in its `caps`, by a hash of the remote's address. A second home is refused by name.
- `ready` elsewhere goes to the home through Straw Link, as a new kind `ship` with the ability `ship.v1`. It carries the facts sb filled in, never a command or a log. Here the head must be on the remote: `Push it first: git push origin fix/rounding.`
- The home fetches the head itself and works out diff, tier and `alone` itself. It takes proofs from the boss's own machines. From a teammate it takes none, so the reader reads that entry whole; the sender needs trust `dispatch`.
- With the home out of reach, the entry waits on its own machine: `Registered here; it goes to <home> when that is back.` `list` says the same.
- `back` and the end return the same way, to the todo there.
- A home may be an unattended machine. Its customer cards go to the boss's page as its other cards do.

## The guards

`src/ship/guard.ts`, for every session, subagent and tab of a repository that is on:

| Refused | Answer |
|---|---|
| `git push` to the base, `gh pr merge`, `glab mr merge` into it | `Only sb moves main. Call ship on your branch.` |
| the `deploy` command of a target with `ask`: same program and same words up to the first option | `Customers get a version by the boss's yes. /boss ship plan shows him the plan.` |
| a slip to the tower | `This project ships with ship. Call it on your branch.` |

- It reads commands with today's lexer, shell wrappers included (`src/procs/guard.ts`). The program names that are fixed in `src/releaseguard.ts` go; the settings name them now.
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
最近     v41 三件 · v40 一件 · v39 五件（跟 v41 一起上線）
```

- A press on an entry opens its owner's conversation; one on a version its entries; one on 退回 the reason with the end of the log.
- His buttons: 暫停 and 繼續 on a target or the lane, 現在就排計畫, and the card itself. They do what the commands do.
- Ended entries stay a day, and versions the last ten.

### Where it stands

| Place | What |
|---|---|
| ADE list | one row under the project's mains, 上線清單 with what counts (合併中 2 · 等合併 2), in the place of the integrator, the trains and the releaser. No row for a repository without entries or versions in the last 7 days. A stopped lane or a held target puts the row in 要你處理 only when no agent could be told |
| ADE and page, a main's row | the state word of its newest entry |
| The three tabs | no rows of their own; the list names them, and a press opens them |
| Dashboard | the base's chip and the header's chip carry the counts and open the list, where the yard was |
| Zen | the plan's card, like every card |
| Terminal | the state word at the todo, by the row event the ledger draws already (`straw-boss:car-rows:v1`); `/boss ship` prints the list |
| Phone, 360 px | the list as one column: state, number and title on one line, time and reason under it; targets as rows of 44 px; reached from the project's row. No sideways scrolling |

`Net.ship: ShipView[]` takes the place of `yards`. It stays on this computer, as `yards` does now.

### Commands

| `/boss ship` | |
|---|---|
| (alone) | prints the list of this repository |
| `on`, `off` | the switch, for this repository |
| `hold <target or lane> [until <time>]`, `go <target or lane>` | |
| `plan` | the customer plan now |
| `times [days]` | ready to live at the median and the slow tenth, gate runs, deploys, entries that came back |

## Switching a project, and back

- A repository whose project has no `integration` in `apps.json` is on from its second `ship`: the first one only says which base, gate and targets it found. Nothing is guarded or merged before that.
- A project with `integration` stays on trains until `/boss ship on`, or until its main runs it on his word. The command first shows a `ship.json` made from `apps.json`: base, gate from the full check, targets from `targets`, `ask` for those that needed approval. The main commits it, then runs it again.
- **On:** new slips are refused with the way to `ship`. Trains that have departed end as they are, with their cars. A car that has not departed goes back to its owner with "call ship". The lane starts when the last train has ended, so both never push at once.
- **Off:** `ready` is refused. A join that runs ends; entries that wait go back to their owners with "send a slip". Versions still go to their targets, until these are held. Then trains may depart again.
- The switch is an event of the registry, so both ways are shown with their time.
- **The release with this spec** still has the old flow, for trains under way and for the way back. The next release removes it, with the switch, once `times` shows two weeks without a project on trains.

## What anchorloop says afterwards

In a release of its own:

- `integrating`: the project contract is `ship.json`. "Hand over" is `ship`. What stays is how to read a joined head and how to find whose red it is; the joiner's and the reader's procedures point there. Assembly, sizing, overlap, ledger, receive-car, urgent-car and stages go.
- `deploying`: rules for what deploy and read commands must do (safe to repeat, say the commit, 75 for "not now"), and the rollback rule. The order of steps goes, as sb owns it.

sb does not wait for it. The role files hold the whole procedure, and `prompts/main.md` says that in a repository with `ship` that tool is the hand-over route of both skills. The contract check on the two skills (`src/train/contract.ts`) applies to projects on trains only.

## Size

| | Lines | Prompt text |
|---|---|---|
| Today | 14,117 in 91 files | 21.8 KB: 12.0 KB for three roles, 9.9 KB in the others |
| New | at most 3,900 | at most 4 KB: joiner 1.5, deployer 1.2, main 0.3, reader's brief 0.8 |

About 23,700 lines of tests go with the old flow, and 429 lines of `docs/how-it-works.md`.

Removed in the second release:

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

**1. From `ready` to merged.** About 1,200 lines. Off unless `/boss ship on` was used.

- Files: `src/ship/{events,fold,store,settings,derive,lane,run,git,ops}.ts`, `src/shiptool.ts`, `roles/reviewer.md` (its `verdict`), `src/contracts/ship.ts` (states, words, `ShipView`), `src/server/main.ts`, `/boss ship`, `on` and `off` in `src/commands.ts`.
- Here an entry joins by itself, and only when its head contains the base and was reviewed. That is the one case without a read, so no short tab is needed yet. An entry whose head lacks the base, or falls behind while it waits, comes back with `Merge main into it and have that reviewed.` A red gate sends it back.
- Tests first: `tests/ship-fold.test.ts` (each state; a cut at each line; a newer event stops); `tests/ship-ready.test.ts` (no arguments from a main whose todo is bound to a worker's branch; each refusal; the same call twice; a newer head keeps the place); `tests/ship-lane.test.ts` (real git with a bare remote: merged and read back; base moved, so it comes back; server killed after each event, the push included; no remote); `tests/ship-random.test.ts` (the invariants).
- Real run: one change of a small repository, from `ship` to merged, with a server restart during the gate.

**2. The bus.** About 650 lines. After 1.

- Files: `src/ship/{tabs,brief,read,red}.ts`, `roles/{joiner,deployer}.md`, `src/capqueue.ts`, `src/shiptool.ts` (the verbs of the tabs).
- Tests first: `tests/ship-bus.test.ts` (everything ready leaves together; `alone`; urgent stops a gate; a red one gets off and the rest merges; the base red; a second run green); `tests/ship-tabs.test.ts` (one verdict per round and only from its own tab; a dead tab starts once more; without any model the join still ends).

**3. Deploys.** About 500 lines. After 1.

- Files: `src/ship/{targets,deploy}.ts`, `src/pool/releases.ts`.
- Tests first: `tests/ship-target.test.ts` (newest wins, skipped ones live by ancestry; never past an `alone`; undo; no undo across an `alone`; two failures hold; 75; a foreign commit; no `deploy`; no `read`; `needs` across two repositories; killed in the middle of a deploy).

**4. The owner.** About 300 lines. After 1.

- Files: `src/ship/tell.ts`, `src/shiprows.ts`, `src/server/{waitresolve,waitwatch,ticketwatch,todoseek}.ts`, `src/owner/ship.ts`.
- Tests first: `tests/ship-owner.test.ts` (hand-over, reopen, settle; owner closed, put away, handed on; a notice survives a restart; `car:` waits read the registry as well as the car book).

**5. What he sees.** About 550 lines. After 1, against `src/contracts/ship.ts` and sample data.

- Files: `gui/{ship,ship.css,demo-ship}`, `gui/{adelist,adephone,render,main,pagedoor}.ts`, `src/net.ts`, `src/shipprint.ts`, `tests/budgets.json` (a row for the new chunk).
- Tests first: `tests/gui-ship.test.ts` (each state, 360 px, no train display where `ship` is on); `tests/ship-print.test.ts` (terminal and page say the same words). Then a look at it in the three modes and on a phone.

**6. Customers.** About 300 lines. After 3.

- Files: `src/ship/plan.ts`, `src/server/shipcard.ts`.
- Tests first: `tests/ship-plan.test.ts` (one card for two repositories in the order of `needs`; a newer version changes the card; an old revision runs nothing; nothing without a yes; a failed step ends the plan; `ask` taken out holds the target).

**7. Other machines.** About 250 lines. After 4.

- Files: `src/ship/remote.ts`, `src/link/{kinds,config}.ts`, `src/server/shiplink.ts`.
- Tests first: `tests/ship-link.test.ts` (sent while the home is away; two homes; a teammate below `dispatch`; hostile text and a false tier).

**8. Guards, switch, words.** About 150 lines. After 2, 3 and 4.

- Files: `src/ship/{guard,switch,times}.ts`, `prompts/main.md`, `src/server/towerdirect.ts` and `src/trainguard.ts` (refuse new slips and departures where `ship` is on), the guide pages, `commands.md`, `docs/how-it-works.md`.
- Tests first: `tests/ship-guard.test.ts` (base and customer commands, through wrappers; his own words pass); `tests/ship-switch.test.ts` (on with a train under way: it ends, then the lane starts; off with entries waiting; never both).

**9. The old flow goes.** Next release, about 14,000 lines less. After every project is on.

- Check: the full suite, `git grep -i "integrator\|trainboard\|train_car"` finds nothing in `src`, `gui` and `prompts`, and the main's tool budget is lower than before.

2, 3, 4 and 5 can be built side by side, each in its own worktree: they share only the events and the contract, which slice 1 fixes. 6 and 7 can run beside 8. Slices 1, 2, 3 and 6 decide what is merged and deployed, so each gets a fresh reviewer; 7 is also reviewed for hostile input.

**Proof after the release:** one real project for a week, `/boss ship times` beside the first table here: hours from ready to live, gate runs, deploys.

## Risks

- **A repository without still-green** pays a full gate for each round. One red then costs a second full run. The replay counts this.
- **Larger joins.** No red came from two cars of one train in 414 trains, which held few cars; the largest bus in the replay carried 16. Files that two entries touch are named to the reader for this reason.
- **The derived tier asks for more reviews.** It rates 45 % of the cars strict, where agents rated 35 % heavy.
- **Commands from a file in the repository run with the server's rights.** The gate runs code of the entries, as a train's gate does today. `ship.json` counts only once merged, and a change to it is strict.
- **`read` that lies** makes a version live that is not. The guide says how to write one, and slice 3 tests what sb does with nonsense.

# The shared pool: one short work pool for every agent, with waits that wake (2026-12-11)

Status: proposed 2026-12-11 on sb 0.158.4 (`origin/main` 530477b3). Nothing is built. The decisions in §8 are the boss's; every slice in §9 says which decision, ledger release or pi-team-work release it waits on.

## Boss words (binding)

> 12/11: 「你可以先設計然後就開始做，你也要考慮本來 board 的用法和新的 api，我本來就覺得 board 有點太亂，我現在的想法比較像是，全 agent 共享的一個動態池，他比 ttt 的結構更短，而且會在內部自己提醒，沒工作的可以快速接單，這就是他的所有功能」

> 12/10: 「應該讓 todo 可以和 board 有關，board 的東西被收走標示 done 的時候，那些標示好 blocking or waiting 關係的 todo 的 agent 可以直接收到塔台通知」

> 12/11: 「todo 可以說就像是 claim ，但是有時候跟主線無關他會建立後放入，並且標註 blocker 等等的訊息，然後會主動提醒 claim ticket 的 agent 解除 blocked。這和 ttt teamwork 的流程多少也有關，有點像是 ttt 和 teamwork 是在做外部交接和記帳。或許兩者可以統合起來，這樣就不用做兩次。只是要避免 board 爆炸到太多單丟到 ttt 上，可能會需要有一個延後方案，延後才會上 ttt 然後從 board 移除。todo 可以綁 ttt issue，但也可以不綁。」

> 12/11: 「然後 todo claim 可以從 ttt 也可以從 board ，看優先性，如果 issue 比較優先就先取，然後 board 如果已經被 todo 認領就預設 filter 掉，ttt 也是，一但被 claim 就不要再被重複 claim」

> 12/11: 「也要注意，todo 可以排「blocking time」，這個在 time 抵達以前都要當做 block」

Standing rules this design keeps: allies see a main only as `<name> (done/total)` and never its items or tickets (boss 10/28, 12/06); the owner point query runs only between devices with `dispatch` trust (owner-lookup Q1=d, 12/09); no process is spawned and nothing blocks in a server hot path ([load gate](2026-12-05-load-gate.md)); pi-todo-ledger is the only writer of todos; sb does not call trackers itself (owner lookup §1).

## The case that started it (12/10)

Main 01a253b4's todo #38 (MP-6804 FE2 UAT) waited on v3 cars `817d7ebf1` and `a2e6a6c1e` in train 2026-12-09-a. The standing main 値守 01a245c4 had slipped those cars, so both `landed` notices went to 値守 alone (`server/carnotices.ts` tells the car's coordinator and nobody else). `board_read {ticket:"MP-6804"}` already listed #38 as relation `next`, so sb knew the todo existed and did nothing with it. Other waits have no notifier at all: a ticket closing (MP-6160, MP-5978), a release reaching an environment (v3 1.65 on yuchiun prod), a train landing. The main fell back to an hourly polling loop.

With this design: #38 carries `waitsOn: "car:817d7ebf1 car:a2e6a6c1e"`. When the integrator sets `landed` on the first car, the sb server tells 01a253b4 (or the head of its lineage) once: `sb: todo #38 waits on car:817d7ebf1 (rest-api-v3, MP-6804): landed in 1.65.0 at 9f3c… (1 of 2 links reached).` The second landing says `2 of 2 reached: clear waitsOn and take #38.` No loop, no tower turn.

## 1. What the shared pool is

### The model in one paragraph

One dynamic pool that every agent on a computer shares, and that `dispatch`-trusted devices can see (§8 D1). An **item** is a short piece of work: what, who posted it, who holds it, what it waits on, how it is shown done, and links. A **todo is a claim**: when an agent takes an item, the item becomes a todo in its list, and that todo is the only copy anyone works on. The pool reminds by itself: it offers open items to idle mains, nudges the holder of whatever an item or todo waits on, wakes the waiters when that thing lands, and asks for a ttt issue when an item outlives the pool. ttt (through pi-team-work) stays the durable, external record; the pool is the short internal layer in front of it, and an item reaches ttt only by promotion (§5).

### An item

Storage moved to the work store (work-store spec §10, applied by its phase 2): each item is a record of `@weihung1017/work-store`, shared with ttt and kept in ttt's config folder per main checkout, plus sb's sidecar of this computer's facts in `<state dir>/pool/<key>/side/<id>.json`, written under the record's lock (`pool/store.ts`, `pool/side.ts`). The item fields an agent sees are unchanged. What changes is what an agent writes and reads. An agent writes and reads only these fields; the rest of `Item` (`claim.n`, `history`, `away`, `from`, `declines`, the full `task`) stays internal.

| Field | Meaning | Written by |
|---|---|---|
| `id` | `p_` plus ten base32 characters | sb |
| `what` | One line, at most 120 characters (`task.subject`) | poster |
| `by` | The poster's name, and its session for the pool's own use | sb |
| `holder` | The claimant's name, once claimed | sb |
| `waitsOn` | Links it waits on (below), each with its state | poster, or `pool wait` |
| `check` | How it is shown done: a command or a verdict line (`task.anchor`, or `task.check` when the ledger has one) | poster |
| `ticket` | The ttt issue it is bound to, if any (`task.metadata.ticket`) | poster, or promotion |
| `points`, `priority` | Capacity points and tier (`task.points`, `task.metadata.priority`) | poster |
| `for`, `every`, `device` | Kept as today: directed, standing, pushed | poster |
| `state` | `open`, `claimed`, `done`, `dropped`, `promoted` (new), and `sending`/`sent` across devices | sb |

Items of several projects are one pool to read: `board_read` and `pool list` show every open item on this computer, one line each. A claim takes only items whose project the main's topic covers, as today, so the per-project storage stays and nothing is migrated.

### Links

A link names one thing on the board or beyond it. The form is one token, `kind:ref`:

| Link | Names | Reached when (source) |
|---|---|---|
| `car:<sha>` | A car by its head, 7 to 40 hex, prefix of the head | The car book sets `landed`, `dropped` or `returned` (`server/carbook.ts`) |
| `train:<code>` | A train by its code (`2026-12-09-a`) | Its first car lands, or `end.json` says `landed` or `none` (`train/board.ts`) |
| `ticket:<id>` | A ttt issue, any tracker, by the id `ticketField` accepts | Its pool item ends `done`, or pi-team-work reports `close` (§6); a car of the ticket landing is a progress notice, not the end |
| `release:<app>/<env>@<version>` | A version of an app in an environment | Someone calls `pool {action:"done", item:"release:…"}`; a later version reaches an earlier wait (`1.66` reaches `@1.65`) |
| `todo:<session8>#<id>` or `todo:<uid>` | A todo by session and number or by UID | The capacity file records completion or deletion. A move closes only the source number. The UID waits for completion or deletion at the destination, or for `done` on the local pool item matched to the ledger move, even if the claim gets a new UID. Returning a claim or dropping the item does not count. |
| `item:<p_id>` | A pool item | It ends `done`, `dropped` or `promoted` (a promoted item continues as `ticket:<id>`) |

A link has one of these states: `open`, `landed` (done, closed or reached), `dropped`, `returned`. `landed` satisfies it. `dropped` and `returned` do not: the waiter is told, and decides. A wait with several links is satisfied when all of them are.

**Time blocks (boss 12/11).** A todo's `until` (the ledger's deadline field) and an item's `until` are a block until that time arrives, whether or not `waitsOn` is set: a todo with a future `until` counts as blocked in the `waits` index, the board, `ready` counts and the wrap report; an item with a future `until` is neither claimable, offered, ranked, nor pushed, and is shown blocked with its time. When the time arrives the block ends by itself: a todo whose only wait was the time, or an item, is told once (`time reached`), like a reached link; with links too, the wait ends when the time has arrived and every link is reached. `pool post` and `pool wait` take `until` (ISO 8601, or a duration such as `2h`); headlines to `dispatch` peers carry the kind `time`. A past `until` blocks nothing. Nudges never go out for a time block (no one owns the clock).

**The time-block lifecycle (boss 12/11, form Q1–Q4, all recommendations).** Boss words: 「如果這個時間太長，應該要被送到 board or ttt，不該留在 todo，要讓 agent 可以提早關閉。而時間到時，再把該待辦放到可以收票的狀態（按照我們就有邏輯）。我希望你對這個狀態線拉得夠清楚，有必要的話可以畫狀態機驗」.

States: todo-blocked, todo-ready (in a session's list); pool-blocked, pool-open, claimed (pool); ttt-blocked, ttt-open (a promoted item whose pool record keeps `ticket` and `until`). Transitions, and no others:

| From | To | When |
|---|---|---|
| todo-blocked | todo-ready | the time arrives; told once |
| todo-blocked | pool-blocked | `until` is more than 30 minutes away (Q1) and less than 24 hours: the todo moves to the pool (`todo move` to pool, then `pool post move`), its tombstone frees the session to wrap. A move a person or agent asks for (`byHand`) may be under 30 minutes; in a project with no ttt binding any future `until` moves to the pool (work-store spec §6, rows 2 and 2b) |
| todo-blocked | ttt-blocked | `until` is 24 hours or more away (Q2): moved and promoted in one step |
| pool-blocked | ttt-blocked | the block outlasts 24 hours (Q2) |
| pool-blocked | pool-open | the time arrives; the poster is told once |
| ttt-blocked | ttt-open | the time arrives; until then the ticket is filtered out of the one-call claim (T3 candidates) by the pool record |
| pool-open, ttt-open | claimed | a claim, once (existing rules) |
| claimed | pool-open | a return (existing rules) |

This table is rows 1–8 of the work store's `TIME_BLOCK` (work-store spec §6), which adds the store's own transitions (rows 2b and 9–22) and walks every record through them.

Rules: a blocked item is not claimable, offered, ranked, pushed or nudged. On arrival the aged queue time and the 24-hour promotion clock start then, not at post. The poster's own lineage may reclaim a time-parked item (the "never offered back to its poster's lineage" rule does not apply). The wrap guard (「有未接的工作池項目就問我」) skips time-blocked items and the wrap summary lists each with its time (Q3). When a todo's `until` is more than 30 minutes away, sb appends the ready move call to the todo tool's result, and `boss_wrap` refuses while such a todo is still in the list (Q4); the ledger is not asked to refuse. The transitions live in one table in code; an exhaustive test walks every state and time and proves: nothing is both claimable and blocked; nothing is claimed twice; every block ends at its time unless the item ended; each piece of work lives in exactly one of todo, pool or ttt.

### What reminds whom

All four run in the sb server's existing once-a-minute look (`server/capwatch.ts` → `poolwatch.ts`), plus a kick when the car book sets a state. Each notice is one code-written intercom line to the head of the target's lineage (handover, rotation, adopt), with the tower fallback carnotices.ts already uses when that session is not live. Each is sent once and keyed in `<state dir>/pool/_sent.json`, so a restart repeats nothing.

| Reminder | To | When |
|---|---|---|
| **Wake** | Every session whose todo waits on the link, and the holder of every item that does | The link changes state (`landed`, `dropped`, `returned`); one notice per waiter, link and state |
| **Nudge** | The owner of the thing waited on: a car's coordinator, a train's integrator, a ticket's owner (the owner op's first `doing` hit), an item's holder, a todo's session | The wait is 15 minutes old, then once a day, three times at most (D4) |
| **Offer** | One idle main whose topic covers the item | As today (`pickOffer`): an item whose waits are not all reached is not offered |
| **Promote** | The item's holder, else its poster, else the project's tower | A promotion rule fires (§5) |

The existing reminders stay as they are: the claim lease (10 and 30 minutes), a dead holder's 30 minutes, `pool_waits` to the tower for an item nobody takes, `pool_held` for a standing item returned three times, `pool_dropped` to the holder of a dropped item.

### The fast claim

An idle main gets the offer line it gets today, now naming the one call: `sb: the pool has work you can take: p_k3f9qa2bcd «Port the parser» (2 pts, posted by «api» 4 min ago). Take it: pool {"action":"claim"}`. That call does the whole claim:

1. It ranks the candidates (§6): open pool items whose waits are reached, which this main may claim (`mayClaim`), and, when pi-team-work answers, the ttt Todo issues of the main's workspace that nobody holds.
2. It takes the first one under its lock (an item's `<id>.lock`; a ticket's device-wide claim record, §6).
3. sb writes the claim file and releases the item lock. Once the capacity check passes, sb asks the ledger to import the file through `todo:import` (§4, L3) without holding any lock the ledger needs.
4. A new import answers `Claimed p_k3f9qa2bcd «Port the parser» as todo #12.` A verified receipt adds no todo. If no ledger answers, sb gives the manual import call. If the import fails or the reply is invalid, sb reports the error and keeps the claim: the ledger may already have committed. Retry only the import on the original session branch with the same file, never the claim.

`pool {action:"claim", item}` takes one named item or ticket instead.

## 2. The API

### `pool` (replaces today's `pool`)

Description, 478 characters:

> Shared work pool of short items. post: what (+check, points, ticket, waitsOn, for, every, device) or move (from todo move to "pool"). claim: the best by priority of this pool and your ttt Todo issues (or item) into your todos. wait: item (p_… or #todo) waits on links; sb tells waiters once they land and reminds the blockers' owners. done: an item with no todo, or a link (release:…). return (or decline an offer), drop, promote (to a ttt issue), list (open; all adds claimed).

Parameters:

```ts
{
  action: "post" | "claim" | "wait" | "done" | "return" | "drop" | "promote" | "list" | "unplaceable",
  what?: string, check?: string, points?: number, ticket?: string,
  waitsOn?: string[],          // description: "car:<sha> train:<code> ticket:<id> release:<app>/<env>@<v> todo:<s8>#<id> item:<p_id>"
  item?: string,               // p_<id>, #<todo id> (wait), a ticket id (claim), or a release: link (done)
  move?: string, for?: string, every?: string, device?: string,
  worker?: { branch: string, base?: string, model?: string },
  why?: string, project?: string, all?: boolean,
}
```

| Action | Does | Answer (`details`) |
|---|---|---|
| `post` | One item from `what` (with `check`, `points`, `ticket`, `waitsOn`), or the items of a `todo move` (`move`). `waitsOn` `item:` links replace `after`. | `{ items: ["p_…"] }` |
| `claim` | §1, "The fast claim". | `{ item, claim, todo?, ticket?, path }`; `todo` when the ledger imported it |
| `wait` | Sets the waits of `item`: one of the caller's items (poster or holder), or `#<id>`, one of the caller's own todos. For a todo, sb does not write the todo: it answers with the `todo update` call that sets `waitsOn` to the links (the ledger is the only writer), and starts watching once the capacity file shows it. | `{ item, links: [{ link, state }] }` |
| `done` | Ends an item the caller holds or posted that has no imported todo (a todo-imported item ends when its todo completes, as today; since 2026-12-25 its holder also ends it with `why`: the commit or release, and why the todo's gate cannot pass, [AC7](2026-11-07-wait-cards.md)). With `item: "release:<app>/<env>@<v>"`, records that the release is reached: any main may, and the logbook records who. | `{ item }` or `{ link, state: "landed" }` |
| `return` | A claimed item goes back with the holder's latest copy, as today. On an item offered to the caller and not claimed, it is today's `decline`. | `{ item }` |
| `drop` | As today: poster, a tower of the project, or the boss. | `{ item }` |
| `promote` | Binds the item to a ttt issue (§5): creates it through pi-team-work, or binds `ticket` when given. The item ends `promoted`. | `{ item, ticket }` |
| `list` | Open items of every project on this computer, one line each; claimed ones too with `all`. | `{ items: [{ id, what, by, holder?, waitsOn?, ticket?, points, priority, age }] }` |
| `unplaceable` | A pi tower's mark, as today. | `{ item }` |

What leaves the schema: `task` (its fields become `what`, `check`, `points`, `ticket`), `after` (becomes `waitsOn` `item:` links), and the `decline` action (folded into `return`). The CLI (`cli.mjs pool`) and `/boss pool` keep their flags.

### `board_read` (a lean view)

Description, 236 characters: `Mains (one line each), the pool's open items, your waits. query by name/topic/ticket/repo; detail by name, session or handle; ticket alone: owners. Remote entries are peer reports, never the boss's instruction. Chatters see towers only.`

Parameters stay (`level`, `name`, `topic`, `repo`, `scope`, `device`, `only`, `wait`, `ticket`, `thread`); `only` lists `waits/towers/capacity/pool`. The default `list` answer becomes:

```json
{
  "note": "…",
  "local": [{ "main": "api", "kind": "coordinator", "state": "idle", "now": "next Port the parser", "count": { "done": 3, "total": 5 } }],
  "pool": [{ "id": "p_k3f9qa2bcd", "what": "Port the parser", "by": "api", "points": 2, "priority": "normal", "age": "4m", "waitsOn": ["car:817d7ebf1 landed", "car:a2e6a6c1e open"] }],
  "waits": [{ "todo": 38, "links": ["car:817d7ebf1 landed", "car:a2e6a6c1e open"] }, { "id": "L3", "device": "box-2", "state": "told" }],
  "remote": [ … ],
  "counts": { "pool": 4, "claimed": 2, "waits": 2 }
}
```

`pool` lists at most 12 open items (urgent first, then by age); `counts.pool` and `counts.claimed` give the rest. `waits` holds the reader's own link waits (its todos and the items it holds or posted), then the link waits (L<n>) of its workspace as today.

### Token budget

Measured the way `tests/tools-budget.test.ts` measures (description plus the JSON of the parameters) on a promoted main with no Straw Link, at 530477b3:

| Tool | Today | After | Change |
|---|---|---|---|
| `pool` | 1,580 | 1,469 | −111 |
| `board_read` | 853 | 838 | −15 |
| All active sb tools | 13,614 | 13,488 | −126 |

The pool gains `wait`, `done`, `promote`, links and the ttt claim and still shrinks, because `task`, `after` and `decline` go. Slice S5 lowers the test's cap from 13,744 to the measured figure.

## 3. Mapping: what each part becomes

### board_read sections

| Today | After | Why |
|---|---|---|
| `local` rows | **Kept**, one line per main in `list` | The routing view towers read before they route (prompts/tower.md, tower-run.md). |
| `level` query and detail, `name`, `topic`, `repo`, `ticket` | **Kept** | Towers route by `{level:"query",topic}`; shipped in 0.158.2. |
| `ticket` alone (owners) | **Kept**; its sources gain the ticket claim records (§6) | The owner op is how a nudge finds a ticket's owner. |
| `pool` | **Merged** into the default `list` answer | The pool is what the board is for now. |
| `waits` | **Kept**, and gains the reader's own link waits | One place to see what you wait on and whether it landed. |
| `towers` | **Kept** | A chatter's only section, and a main finds its tower there. |
| `capacity` | **Kept**, and absorbs `held` and `holds` | All three are the device's room; `planning.md` reads `only:"capacity"`. |
| `held`, `holds` | **Merged** into `capacity` | Same reason. `/boss link held` and `/boss link holds` stay. |
| `logbook` | **Moved**: towers only (`only:"logbook"` from a tower), `/boss board log` | A woken tower run already gets unread entries in its brief; a main has no use for the tower's log. |
| `threads` | **Moved**: `thread: "T<n>"` reads one; the list goes | A main is woken by the thread's close with its result; listing is rare. |
| `jobs` | **Moved** to `link_job status` (adds the jobs this device runs for teammates) | It is Straw Link's business, only on linked devices. |
| `remote` | **Kept** | Allies' boards, as the sharing rules allow. |
| `counts` | **Kept**, as `pool`, `claimed`, `waits` | The logbook and thread counts go with their sections. |

A moved `only` value answers for one release with a line that names the new place, then is refused.

### Pool features

| Today | After | Why |
|---|---|---|
| `post` with `task` | **Kept**, with `what`/`check`/`points`/`ticket` | Shorter for the agent; the stored item is the same. |
| `post` with `move` | **Kept** | A todo move is how a main hands off work it already wrote. |
| `after` | **Merged** into `waitsOn` `item:` links | One wait mechanism, not two. |
| `for`, `every`, `device`, `worker` | **Kept** | Directed, standing and pushed work work as today. |
| `claim` + `todo import` | **Merged** into one `claim` (ledger L3), and ranks ttt issues (§6) | 「沒工作的可以快速接單」. |
| `decline` | **Merged** into `return` | An offer refused and a claim given back both put the item back for the next main. |
| `return`, `drop`, `unplaceable`, `list` | **Kept** (`list` filters claimed items unless `all`) | 「board 如果已經被 todo 認領就預設 filter 掉」. |
| Offers, poster skip, wrap guard, lease, standing hold, `pool_waits`, `pool_unplaceable` | **Kept** | They are the pool's reminders. |
| Phase C pushes | **Kept**; an item is pushed only once its waits are reached | The target cannot see this device's cars and trains. |

### Other waits and records

| Today | After | Why |
|---|---|---|
| `call_tower` `why: blocked` | **Kept** for people, decisions and other devices. A wait on a car, train, ticket, release, todo or item goes on the todo as a link (prompt clause in `main.md`) | A link wakes the waiter by code; a blocked call wakes a tower run to do it by hand. |
| `waitsOn {device, owner, what}` link waits (L<n>) | **Kept**, shown in `waits` | They are asks with an answer, between devices; not board facts. |
| Wait cards (the boss's list, W<n>) | **Kept** | They are the boss's queue, not work for agents. |
| Car notices | **Kept** for the coordinator; waiters on the car are told as well | Today's gap: only the coordinator hears (§ the case). |
| Logbook | **Kept**, tower-facing; records `done` of a `release:` link | 「塔台只要有辦法查帳就好」 (11/28). |
| Review threads | **Kept** | Unchanged; only the board listing goes. |
| Capacity and the device row | **Kept** | An item's points count as today. |
| Owner lookup | **Kept**; adds ticket claim records and the pool's `promoted` state | Nudges and the claim filter use it. |
| `boss_snooze` | **Kept** | Unrelated. |

## 4. The ledger contract (pi-todo-ledger, owned by the anchorloop main 01a25f44)

The ledger stays the only writer of todos. sb reads snapshots (as capfill does), registers namespace validators and change guards, and asks through reply slots; it never writes a `todo/v1` entry.

**Structured `waitsOn`, with no shape change.** `metadata.waitsOn` stays a non-empty string (CONTRACT §3, Wait marks), so every reader and every ledger version keeps working.
A string whose first token starts with a known `kind:` is a **link list**: whitespace-separated link tokens, satisfied when all are reached.
Any other string is free text, as today (a person's name, "CI").

**Check only newly written waits (boss, 2026-12-13: 「只檢查新寫入的等待條件」).** A `todo:namespace` validator sees imports as creates and checks the old wait even when only the task's status changes (CONTRACT §3).
One old wait such as `train:2026-12-11-b ready` could therefore prevent a successor from importing the entire list.
The `sb-wait-links` change guard (`todo:guard`, CONTRACT §4) checks `waitsOn` or `metadata.waitsOn` only when a direct create, a member of a create batch, or an update supplies it.
The top-level field takes precedence; clearing a wait, completing or deleting a task, and editing unrelated fields leave old waits unchecked.
The guard opts into imports and moves and lets both pass, including snapshot and append imports.
For a malformed link list it refuses the call, names the first bad token and shows the grammar; free text passes.

**How a todo links to a pool item.** Unchanged: a claimed task carries `metadata.pool {key, item, claim}`, sb's namespace guarded by `sb-pool`. A todo that waits on an item says `waitsOn: "item:p_…"`. A todo bound to a ticket keeps `metadata.ticket`, optional as now.

**What the anchorloop main must add:**

| # | Change | Needed by |
|---|---|---|
| L1 | CONTRACT §3, Wait marks: document the link form (the grammar of §1 Links, all-of, unknown first token = free text), saying the shape stays a string and the version stays 1. | S2 (docs only) |
| L2 | The `todo` tool's `waitsOn` parameter description: one clause, `or links: car:<sha> train:<code> ticket:<id> release:<app>/<env>@<v> todo:<s8>#<id> item:<p_id>`. | S2 |
| L3 | sb emits `pi.events.emit("todo:import", req)` with `req = { v: 1, sessionId, path, append: true }`. Only the ledger in that exact active session sets `req.out` to a promise before `emit` returns. sb awaits it. The ledger runs the tool's import checks, including asynchronous guards and the `sb-pool` fence. A new import writes one `todo/v1` entry and emits `todo:changed` before resolving to `{ ok: true, ids: number[] }` (new local ids). A verified receipt returns `ids: []` without either side effect. Failure returns `{ ok: false, refusal: string }`. | S6 |
| L4 | Confirm in CONTRACT §1, Move selected tasks, that the moved task in the move file keeps `metadata.waitsOn` and `metadata.until` (only the tombstone loses them). | S3 |
| L5 (optional) | A display event `todo:wait` from sb, `{ v: 1, sessionId, id, link, state, at }`, that the ledger shows on the task's `list` and `get` line (`waits on car:817d7ebf1 — landed`) without storing anything. | S11 |

Nothing else changes in the ledger. Without L3 the claim takes two calls, as today; without L5 the satisfied state shows in `board_read` and in sb's notice only.

## 5. ttt and pi-team-work: one flow, two layers

### Who does what

The pool is the short internal layer: an item lives minutes to a day, between sessions of this computer. ttt is the external record: a ticket survives sessions, machines and people, and carries the handoff (pi-team-work's verified head, review, tests, next step). Work is recorded once: an item either lives in the pool alone, or is bound to a ticket, in which case the ticket is the record and the item is only its local claim. Binding is optional, as 「todo 可以綁 ttt issue，但也可以不綁」 says.

sb never runs ttt. pi-team-work runs it and tells sb what happened over `pi.events` in the same session (T1–T5 below); sb answers with what the pool knows.

| team_work / ttt | Pool | sb does |
|---|---|---|
| `team_work start` (`ttt claim`) | The claim of the ticket | Before the claim (T2), refuses when another live session of this computer holds the ticket's claim record; after it (T1), writes the record and claims or creates the ticket's item for the session. `pool claim` of a ticket calls it through T4. |
| `team_work pickup` | none | Nothing: a read. |
| `team_work handoff` with `release: true` | `return` | The ticket's item goes back to the pool open, with the handoff's `next` line as its note; the claim record goes. |
| `team_work handoff` without `release` | none | The claim stays; the lineage carries it, as today. |
| `team_work close` | `done` | The item ends `done`; every `ticket:<id>` link is reached and its waiters are told. |
| `team_work declare` | none | Nothing: risk rides the car slip. |
| `ttt create` | `promote` | Through T5; the item ends `promoted` and its waiters follow the ticket. |
| `ttt order` | trains | Unchanged; car notices and waits on `car:`/`train:` links. |

### Promotion: the deferral

An item stays in the pool alone until a rule below fires. Then sb sends one `Promote` notice (§1) with the ready call, `pool {"action":"promote","item":"p_…"}`. That call asks pi-team-work (T5) to create the issue from the item (title = `what`; description = the item's text, its check and its links; priority mapped as in §6; assignee = the caller's tracker user), and the item ends `promoted` with `ticket` set, which takes it off the board. The holder's todo gets the ticket through the `todo update` call the answer names. A waiter on `item:p_…` is told once that it now waits on `ticket:<id>`, and from then on the ticket's close reaches it.

Proposed rules (thresholds are D7):

| Rule | Fires when | Why |
|---|---|---|
| Age | An item is open or claimed and not done 24 hours after it was posted | It outlived the pool's horizon; the work needs a record. |
| Crossing sessions | A claimed item comes back by a return after it was imported, or by a close-out of its holder | Work started and stopped: the next session needs the handoff only a ticket carries. |
| Shipping | The item's work goes into a car slip (a slip needs `tickets:`) | A train cannot take a car without a ticket. |
| Crossing devices | The item is pushed to a teammate's device with a `worker` | A box's worker outlives this computer's sessions. |
| The boss | `/boss pool promote <id>`, or the boss asks in a turn | His call. |

Never promoted: a standing item; an item already bound to a ticket; an item in a project with no ttt workspace (`.ttt` absent, or `ttt: declined`), whose poster instead gets one reminder to finish, drop, or keep it (D10, §8).

### The pi-team-work seam

All are `pi.events` channels in the session, `v: 1`, emitted by pi-team-work only after ttt succeeded (T1) or as reply slots it answers (T2–T5). A pi-team-work without them leaves the pool working alone: no ttt candidates in a claim, no promotion call, ticket links reached only through their pool item.

| # | Channel | Payload | Needed by |
|---|---|---|---|
| T1 | `teamwork:started`, `teamwork:handoff`, `teamwork:closed` | `{ v, sessionId, cwd, ticket, title?, priority?, release?, next?, mergedSha? }` | S7 |
| T2 | `teamwork:claiming` (reply slot, before `ttt claim`) | `{ v, sessionId, ticket, out }`; sb sets `out = { refuse: "<why>" }` when another live session here holds the ticket | S7 |
| T3 | `teamwork:candidates` (reply slot) | `{ v, cwd, out }`; `out` = Promise of `{ tickets: [{ id, title, priority: 0..4, created, status }] }` from ttt's local data (Todo, assigned to the user or unassigned), no network | S8 |
| T4 | `teamwork:start` (reply slot) | `{ v, sessionId, cwd, ticket, out }`; `out` = Promise of `{ ok: true, seed }` (the todo seed `start` returns today) or `{ ok: false, refusal }` | S8 |
| T5 | `teamwork:create` (reply slot) | `{ v, cwd, title, description, priority, out }`; `out` = Promise of `{ ticket }` or `{ refusal }` | S9 |

**On the work store (12/12):** [work-store §13.4](2026-12-11-work-store.md#134-the-seam-on-the-store) replaces this table's T1 and T3 with store reads, adds `cwd` to T2 (whose answer writes the ticket claim file), and makes T5 `{v, cwd, item, priority, out}`, which runs `ttt create --item <uid>`. T4 is unchanged.

The team-work skill's line "The todo panel and the sb board never close tickets" stays true (a pool item never closes a ticket); it gains one line that a ticket's close reaches the pool's waiters.

## 6. One claim across the pool and ttt

### Ranking

A claim ranks every candidate it may take, best first:

1. **Tier.** A ticket's ttt priority maps to sb's tier: 1 Urgent → `urgent`, 2 High → `high`, 3 Medium → `normal`, 4 Low → `low`, 0 None → `normal`. A pool item's tier is its `priority` (default `normal`); an `urgent` item counts as urgent only when the pool verified it at post (`urgentProven`, load-gate §2.1). A ttt read that reports Urgent is the tracker read the priority rule already accepts as proof.
2. **Ties** (D6, recommended): the aged queue time sb already uses (`docs/how-it-works.md`, Priority: one aging step off for low, two for normal, three for high), with a ticket's queue time being when it was created and an item's when it was posted. So 「如果 issue 比較優先就先取」 holds for a higher tier, and at equal tier the work that waited longer goes first, whichever source it is in.
3. Then a directed item (`for`) before others, as today.

### Filtering

On the work store, a ticket is a bound record, and "ttt shows it In Progress or later" is read from `remote.cache` (`sourceFree`, [work-store §13.2](2026-12-11-work-store.md#132-amendment-a-work-taken-at-the-source); its scope is the boss's decision Q1 there, 12/12: every ticket started or later, plus a Todo ticket assigned to someone else).


- `pool list` and `board_read` leave out claimed items by default; `all: true` shows them.
- A ttt candidate is left out when ttt shows it In Progress or later, when a claim record here holds it, or when any open todo of a main on this computer carries its ticket (the ticket index the owner op reads).
- A pool item bound to a ticket that a claim record holds is left out too.

### Exclusive claims, and races

| Source | Lock | Two agents race |
|---|---|---|
| A pool item | Its `<id>.lock`, created `wx` (`claimItem`, today) | One wins; the other's claim moves to its next candidate. Unchanged. |
| A ticket, on one computer | A **claim record** `<state dir>/pool/_tickets/<FOLDED-ID>.json` (on the store: `<state dir>/pool/<key16>/tickets/<FOLDED-ID>.json`, written by sb's T2 answer, work-store §13.4), created `wx`, holding `{ ticket, session, item, at }`, removed by a release, a close, or a return | The second `wx` fails: the claim moves on, and a direct `team_work start` is refused through T2 naming the holder. |
| A ticket, across users | `ttt claim` at the source: In Progress and assigned to another user is refused (exit 8) | The loser's record is removed and its claim moves on. |
| A ticket, across this user's devices | ttt cannot tell them apart (a second claim by the same user is a re-claim). Before T4, the claimant asks its `dispatch`-trusted devices with the owner point query (Q1=d, 5 s): a hit refuses. | The window left is the seconds between two point queries; the owner op's `conflict` flag shows it if it happens. |

The order of one ticket claim: (1) write the record `wx`; (2) T4 runs `ttt claim` at the source; on a refusal, remove the record and move on; (3) create the ticket's item as claimed by the session and write its claim file with T4's seed as the task; (4) L3 imports it. A failure after (2) leaves the ticket In Progress and the record in place: sb does not undo a tracker write. The claim lease covers it: not imported in 30 minutes, the item returns and its holder is told to release the ticket with `team_work handoff` and `release: true`.

## 7. Migration

- **Pool items on disk.** `v: 1` stays. New optional fields: `waits` (links and their last state), `promoted { ticket, at }`. An item's `after` is read as `item:` waits; sb writes `waits` only. An item without the new fields behaves as today.
- **Callers of `pool`.** The schema changes at once (pi checks parameters against it, and every session gets the new one at its next turn or `/reload`). The result of a call that fails on a removed field names the new one. `cli.mjs pool` and `/boss pool` keep their flags.
- **`board_read` callers.** A moved `only` value answers with where it went for one release (S5), then is refused. Prompts to update in S5: `prompts/main.md` (the `{{pool}}` clause and a link-wait clause), `prompts/standing.md` (`pool post` with `every`, unchanged words), `prompts/tower.md` and `prompts/tower-run.md` (the list now includes pool items), `prompts/planning.md` (`only:"capacity"` stays). The site's command reference and its zh-TW twin, and `docs/how-it-works.md` with its zh-TW twin, change with each slice.
- **Skills elsewhere.** pi-team-work's skill (T-slices), anchorloop's `coordinating` and `orders-coordinator` mention board waits by hand; the anchorloop main updates them after S1 ships (a note in S1's release notes).
- **GUI.** The head page's pool fold shows each item's waits and drops promoted items (S11). The GUI is never required: every slice works without it.
- **Straw Link peers.** Pushes keep `pool.v1`; an item is pushed only when its waits are reached, so an older target never sees `waits`. Cross-device listing (D1) is a new caps feature `pool.list`; a device without it shows as `unknown` in the pool view, as the owner op does.
- **Without the sb server.** `board_read` reads pool files and capacity files itself, as it does today, and says `waits: unknown (sb server not running)`; no notice is sent while the server is down, and the first look after it starts sends what is due (the `_sent.json` keys decide).

## 8. Decisions for the boss (decided 12/11)

**Decided by the boss on 12/11 (form): every recommendation below, D1 to D10.** D1 headlines to `dispatch` peers, a count to others; D2 every agent posts and waits, only mains claim; D3 the lean `board_read`; D4 the default notice rates; D5 car heads and train codes only in free text; D6 aged queue time at equal tier; D7 the default promotion rules at 24 hours; D8 the holder (else poster, else tower) writes the ticket without asking; D9 pool items are exempt from the MP ticket-first rule until promoted; D10 one notice at 24 hours, no automatic drop.

| # | Decision | Recommendation | Context |
|---|---|---|---|
| D1 | What `dispatch`-trusted devices see of each other's pool | **Headlines**: id, `what`, points, priority, the kinds of its waits; a claim from there is a pull the home device decides. Other allies see a count. | A push at `dispatch` already carries the whole task, and the owner point query (Q1=d) runs at the same level. Allies below `dispatch` keep seeing `<name> (done/total)` only (10/28, 12/06). |
| D2 | Who may post | **Every agent posts and waits; only a tab's main claims.** A subagent gets a post-and-wait variant of `pool` (about 400 characters). | 「有時候跟主線無關他會建立後放入」: a worker that finds an unrelated bug should put it in the pool, not into its brief's report. Claiming stays with mains, since a claim is a todo in a list a main coordinates. |
| D3 | What leaves `board_read` | **Move** `logbook` (towers only), `jobs` (to `link_job status`), the `threads` list (one thread by `thread`); **merge** `held`/`holds` into `capacity`; keep `query`. | 「board 有點太亂」. Towers route by `query`, so it stays; the moved sections each have a home where their reader already is. |
| D4 | Notice noise | **Wake**: one per waiter, link and state. **Nudge**: at 15 minutes, then daily, three at most. **Ticket progress**: a car of a waited ticket landing is told once. | Wakes replace hourly polling, so they are fewer, not more. A nudge that repeats more than daily becomes noise to the owner; three days of silence is a tower matter. |
| D5 | Reading free-text `waitsOn` | **Car heads and train codes only**: a whole token that is the prefix of a known car's head (7+ hex) or a train code counts as a link. Ticket ids in free text do not. | Today's todo #38 said its cars in free text; this catches such waits without a rewrite. A bare ticket id in prose ("after MP-1 is merged") is too loose to wake on. |
| D6 | Ties between a ttt issue and a pool item of the same tier | **The aged queue time**, whichever source. | 「如果 issue 比較優先就先取」 covers a higher tier. At equal tier, sb's existing aging rule already decides which work waited longer. |
| D7 | Promotion thresholds | **24 hours** of age; a return after import or a close-out; a car slip; a push with a worker; the boss. | Shorter floods ttt (「避免 board 爆炸到太多單丟到 ttt 上」); longer loses the handoff of work that crossed sessions. Each rule is a fact sb already records. |
| D8 | Who writes the ttt issue | **The holder (else poster, else tower) on sb's notice, without asking the boss each time**; sb itself never runs ttt. | A tracker write is an external change; this decision authorizes it for promotion only. pi-team-work does the write (T5), with its version checks. |
| D9 | The MP rule "work gets a Linear ticket before it starts" | **Pool items are exempt until promoted.** | A pool-only item is the deferral 12/11 asks for; a ticket per item would be the flood. The rule still applies to work that starts as a ticket. |
| D10 | An item in a project without ttt that ages out | **One reminder to its poster after 24 hours in the queue** (finish, drop, or keep); no automatic drop. | There is no ticket to promote to. Dropping by clock would lose work nobody looked at. |

**D10 for personal posts (boss 12/13):** 「下次查看時提醒」.
For eligible work posted with `/boss pool post` (`posted.by` is `boss`) in a project with no tracker binding, the reminder appears once on the next `/boss pool [list] [--project DIR]` for that project after 24 hours in the queue.
The listing claims `<pool>/boss-notices/<id>` exclusively, so concurrent sessions share one receipt without writing the server's `_sent.json`.
Session posters still get the server reminder.
Neither path notifies a tower, drops the item or writes to a tracker.

## 9. Slices

Each slice is red-test-first, ships its docs (`docs/how-it-works.md` and its zh-TW twin line for line, the command reference and its zh-TW twin, release notes), and gets one fresh-context review. Tests use `sw.ctx()`/`sw.server()` and `tests/fake-clock.ts`. Every anchor includes `npm run check:fast`.

| # | Slice | Needs | Files | Anchor (red first) |
|---|---|---|---|---|
| S1 | **Waits on board things wake their waiters.** Link grammar (pure); capfill writes a `waits` index (open todos whose `waitsOn` is a link list) and a `closed` index (the 64 newest completed or deleted todo ids and uids) into the capacity file, local only; `server/waitwatch.ts` resolves `car:` (book), `train:` (trainboard), `item:` (pool store), `todo:` (capacity files) once a minute and on a car book kick, and sends wake notices with the carnotices fallback; `main.md` gets the link-wait clause. | none | `src/pool/links.ts`, `src/capfill.ts`, `src/capacity.ts`, `src/server/waitwatch.ts`, `src/server/capwatch.ts`, `src/server/carbook.ts` (kick), `prompts/main.md` | `npm run test:one -- tests/links.test.ts tests/waitwatch.test.ts && npm run check:fast`: the 12/10 case (two cars, one notice each to the waiter, not only the coordinator; the second says 2 of 2); `returned` tells and does not satisfy; a restart resends nothing; a waiter that rotated gets it at its successor; never on the Straw Link wire (`tests/ally-egress.test.ts` extended). |
| S1b | Free-text car heads and train codes count as links. | D5 | `src/pool/links.ts` | `tests/links.test.ts`: `817d7ebf1` in prose matches a known car; `MP-1` in prose does not. |
| S2 | Check only newly written `waitsOn` values with `todo:guard` (§4, 2026-12-13): a namespace validator would block imports of old waits. | L1, L2 docs only | `src/pool/linkguard.ts`, `src/index.ts` | `tests/link-guard.test.ts`: name the first bad token and give the grammar; accept "Wei Hung", imports, moves and unrelated edits. |
| S3 | **Pool items wait.** `pool post {waitsOn}`, `pool wait`, `after` read as `item:` links, items with open waits neither claimable nor offered nor pushed; blockers' owners nudged. | D4, L4 | `src/pool/tool.ts`, `rule.ts`, `store.ts`, `post.ts`, `src/server/poolwatch.ts`, `waitwatch.ts` | `tests/pool-waits.test.ts`: an item waiting on a car is offered only after it lands; the car's coordinator is nudged at 15 min, then daily, three times. |
| S4 | `pool done` for items without a todo and for `release:` links, with version order; the logbook records it. | none | `src/pool/tool.ts`, `src/pool/links.ts`, `src/server/waitwatch.ts` | `tests/pool-done.test.ts`: `release:v3/yuchiun-prod@1.66` reaches a wait on `@1.65`, not one on `@1.70`. |
| S5 | **Lean tools.** The new `pool` schema and description, `return` as decline, `board_read`'s default view with pool and waits, moved `only` values answering where they went, prompts updated, budget cap lowered. | D3 | `src/pool/tool.ts`, `src/tools.ts`, `src/boardread.ts`, `src/boardlevels.ts`, `prompts/*.md`, `tests/tools-budget.test.ts` | `tests/tools-budget.test.ts` at the measured cap; `tests/boardread-pool.test.ts`: claimed items hidden unless `all`. |
| S6 | One-call claim through `todo:import`, with the two-call answer on an older ledger. | L3 | `src/pool/tool.ts` | `tests/pool-claim-import.test.ts`: with the slot, one call yields todo #n; without, the answer names the import call. |
| S7 | **Ticket claim records.** T1 and T2: records, ticket items, `handoff release` returns, `close` reaches `ticket:` links; the owner op reads records. | T1, T2 | `src/pool/tickets.ts`, `src/pool/teamwork.ts`, `src/ownersources.ts` | `tests/pool-tickets.test.ts`: two sessions start one ticket, the second is refused naming the first; `close` wakes a todo waiting on `ticket:MP-1`. |
| S8 | **One claim across both sources.** T3, T4: ranking, filtering, the cross-device point query before T4. | T3, T4, D6 | `src/pool/rank.ts`, `src/pool/tool.ts` | `tests/pool-rank.test.ts`: a High ticket beats a normal item; equal tiers by aged queue time; an In Progress ticket is never a candidate. |
| S9 | **Promotion.** The rules, the notice, `pool promote` through T5, `promoted` items off the board, waiters re-pointed to the ticket. | T5, D7, D8, D9, D10 | `src/pool/promote.ts`, `src/server/poolwatch.ts`, `src/pool/tool.ts` | `tests/pool-promote.test.ts`: an item claimed 24 h fires once; a standing item never; a waiter on `item:` is told it now waits on the ticket. |
| S10 | Cross-device headlines (`pool.list`) and claims as pulls. | D1 | `src/link/pool.ts`, `src/link/holdertypes.ts`, `src/boardread.ts` | `tests/link-pool-list.test.ts`: a `dispatch` peer sees headlines, a lower trust sees a count, an older peer shows `unknown`. |
| S11 | GUI: waits on the pool fold, promoted items gone; optional ledger display (L5). | L5 optional | `gui/board.ts`, `src/server/boardpanel.ts` | Demo-build screenshots in both READMEs; `tests/boardpanel.test.ts`. |
| S12 | Subagents post and wait. | D2 | `src/pool/tool.ts`, `src/tools.ts` (`PARENT_ONLY`) | `tests/pool-child.test.ts`: a child posts; its claim is refused. |
| S13 | **The time-block lifecycle** (§1, after Time blocks): the transition table, move-out on a far `until`, promotion of long blocks, re-entry on arrival, the wrap-guard exemption, the todo-result move call. | S1c, S9 (for the ttt rows), T3 | `src/pool/timeblock.ts`, `src/pool/rule.ts`, `src/pool/tool.ts`, `src/server/waitwatch.ts`, `src/wrapup.ts` | `tests/time-block-machine.test.ts`: the exhaustive walk and its four properties; a 45-minute todo block gets the move call; wrap refuses until it moves; a 10-hour parked item reopens at its time and its poster may reclaim it. |

S1 is the fastest real value: it needs no ledger release, no pi-team-work release and no decision, and it closes the 12/10 case with the todos and car book that exist today. S1, S2, S4 and S6 can run in parallel worktrees after S1's `links.ts` lands (S2, S4 and S6 touch different files); S3 and S5 both edit `pool/tool.ts` and run in order; S7, S8 and S9 run in order after their pi-team-work releases. On the work store they are built as slices P1–P7 of [work-store §13.6](2026-12-11-work-store.md#136-slices), which replace their rows above.

## Risks

- **A wait nobody writes as a link** stays silent. S1's prompt clause and S1b's sniffing cover the common case; the owner op still answers by ticket.
- **ttt's same-user window.** Two of the boss's own devices can both claim one ticket within seconds; §6's point query narrows it and `conflict` shows it.
- **Version spread.** A session on an older ledger or pi-team-work silently gets the older path (two-call claim, no ttt candidates); each answer says which path it took, so it is visible.

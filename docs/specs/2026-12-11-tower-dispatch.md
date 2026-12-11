# Tower dispatch: every handed work is a pool item a main accepts or declines (2026-12-11)

Status: proposed 2026-12-11 on sb 0.162.0 (`origin/main` 38248d30). Nothing is built. Review rounds 1 and 2 (RV-F001 to RV-F025) are folded in, and so are the boss's decisions A1, A2 and A3 (§11). The design reuses the work pool ([todo pool](2026-12-02-todo-pool.md), [shared pool](2026-12-11-shared-pool.md)), topics ([topic mains](2026-11-30-topic-mains.md)) and the intake's direct path ([tower direct](2026-12-02-tower-direct.md) §4). Its homes in the coming [work store](2026-12-11-work-store.md) are in §8.

## Boss words (binding)

> 12/11: 「現在 tower 發工作，好像有時候會把工作發給比較不相干的 main agent，原因是，其實沒有適合的 main agent，這時候 tower 應該開新的 main agent 讓他接手工作」

> 12/11: 「然後記得 tower 發工作要有 api，如果 main agent reply，就把 todo 直接帶上」

> 12/11, A1: 「維持現在的範圍」 · A2: 「允許撤回」 (§11) · A3: 「ttt 不能取消」 (a dispatched item cannot be cancelled through ttt; the requester withdraws it (A2), or the boss acts from the GUI or through the tower)

Standing rules this design keeps:
- The tower opens a main without asking the boss (`boss_open_main`).
- Only the tower widens a topic, and a main narrows its own (topic mains, Decisions).
- pi-todo-ledger is the only writer of todos.
- Car slips go through the integrator door (tower direct §1).
- A main opened for a teammate's device neither hands this computer work nor takes it.
- Nothing in a server hot path spawns a process or sleeps ([load gate](2026-12-05-load-gate.md)).

## 1. Why work reaches a barely related main

| # | Cause | Evidence |
|---|---|---|
| C1 | Coverage is by repository and folder only. A topic entry that is a repository root covers every route into that repository, whatever its scope says. | `src/server/topicroute.ts:34` `covered`, `:45` `routeCovered`, `:73` `routeMatch` (repos and paths only; `scope` is never read) |
| C2 | The direct path hands the work by code to the single covering main, with no scope check and no accept step. The main gets the text and owes the result. | `src/server/towerdirect.ts:209` (`match.covering.length !== 1` is the only test), `:213` `handOff`, `:225` the sender's note; spec tower direct §4 |
| C3 | The run is told it may widen a topic to fit new work, so "no fitting main" becomes "widen the nearest one". | `prompts/tower-run.md:5` "You can also confirm, reword, or widen a topic when routing new work"; `prompts/tower.md:5` "You can also confirm or widen a topic when routing new work" |
| C4 | The run cannot see scope. The route notice and the run's brief print a topic as its name and repos, without the scope line. | `src/topic.ts:260` `topicLine` (`«name» (repos)`), used by `topicroute.ts:90` and `src/server/towerbrief.ts:192` |
| C5 | The hand-off is prose. `tower_reply` `forward` sends the event's text plus sb's note (`handedText`). The main gets a message, not a todo, and nothing records whether it took the work. | `src/server/runtools.ts:226` (`event.route`), `src/server/towerdirect.ts` `handedText`, `src/moments.ts:26` `handedNote` |

Two smaller facts shape the design. A `route` from a tower is kept out of `forward` and sent as free text (`runtools.ts:228`). The generic pool offer (`src/pool/rule.ts:130` `pickOffer`) also matches by topic repos only, so a dispatched item must never fall into it.

## 2. Decisions (mechanics, settled here)

| # | Decision | Why |
|---|---|---|
| M1 | **Every handed work is a pool item before it reaches a main.** The tower offers it to one main (`for`), or opens a main that claims it. No work goes to a main as free text. | 「tower 發工作要有 api」: the pool already has directed items, claim, decline with `why`, import, the lease and `boss_open_main {pool}`. |
| M2 | **The tower-side API is `forward`, widened.** `tower_reply {to, forward: <event id>}` offers that event's work as a pool item, and `boss_open_main` gains `forward: <event id>` beside `pool`. The code posts the item from the event's own text. No new tool. | The run already forwards routes this way (`routeNotice`). The text comes from the event, so the run cannot paraphrase the boss. The run keeps its 15 tools (`tests/run-tools.test.ts:129`). |
| M3 | **The main's reply is the pool call.** Accept is `pool {action:"claim", item}`. Decline is `pool {action:"return", item, why}`, which is how an open offer is declined today (`src/pool/tool.ts`, `return` on an open item). | Both exist. The main gets no new tool and no schema change, so its tool budget stays put (§9). |
| M4 | **One offer per item per round, then an open.** A decline, a timeout, or an offered main that has closed returns the item to the tower, which opens a main for it. The code refuses a second offer in a round by the same placing tower (a hand-over to another workspace's tower allows that tower one, M11), and any offer to a main (or its lineage) that was offered, declined, or held the item before. | 「沒有適合的 main agent，這時候 tower 應該開新的 main agent」: a decline is evidence that no live main fits, and the rule makes a loop between mains impossible by construction. |
| M5 | **Offer timeout N = 15 minutes**, counted from the offer's confirmed delivery. | Equal to `FOR_MS` (`src/pool/rule.ts:16`), the window in which a directed item is its main's alone, so one constant governs both. A main's turn rarely runs 15 minutes without an idle moment. (The 10-minute `CLAIM_REMIND_MS` reminds an unimported claim; it is not an offer reminder.) The requester waits at most 15 minutes before a new main starts opening. |
| M6 | **The direct path offers only to a single covering main whose matching topic entry is narrower than a repository root** (an app folder or a deeper path). A route that only whole-repository topics cover goes to a tower run, which judges scope. | C1 is exactly the boss's case. Code cannot read meaning, and a repository-root entry says nothing about scope. A narrow entry is the strongest match code can see, and a wrong offer there is cheap: 15 minutes at most, then an open. A run costs one wake; a misroute costs the work. The `tower-direct` log line gets `why: whole-repo`, so the extra wakes are measured (tower direct §8). |
| M7 | **An open backed by a dispatched item does not count toward the one-opened-main-per-sender rule** (`src/opener.ts:316-319`). The opener skips the count for the open itself when it carries `forward`, a dispatched `pool` item, or is a plain open, which posts an item and so is a dispatch too (§4). The rule stays for opens with no item: `duty: "standing"`, ally opens (a peer sender), and every open while `pool.enabled: false`. | Under the rule, a sender's second unrelated request is refused while its first opened main is still open (done but not yet closed, too), and the run falls back to the barely related main the boss wants gone. The boss's reasoning of 12/04, quoted at `opener.ts:317`, applies (§11, for information). The open stays bounded per item: once per round, three rounds at most. |
| M8 | **At most three rounds.** `round = 1 + give-backs`: an item starts in round 1, and a holder's `return` or a lapsed lease moves it up one. A give-back that would make it round 4 holds the item for the boss instead (the tower records a wait), so no fourth offer or open happens. | Bounded like a standing item's hold after three returns (`RETURNS_HELD`). |
| M9 | **Dispatched items never enter the generic pool offer or `pool_waits`.** The tower places them, and the server's look handles their timeouts, outcomes and repeats (§7). | `pickOffer` matches by repos (C1), so letting it offer a returned dispatch item would bring the misroute back. |
| M10 | **The off switches keep 0.162's behaviour.** With `pool.enabled: false`, routes and forwards work as today, as text. `towerRuns.direct: false` still turns off the direct path only. | A computer without the pool has no items to dispatch. |
| M11 | **Work for a repository another workspace holds goes to that workspace's tower, and work no workspace holds opens here.** Neither case is refused (§4). | An open is refused today only by the pool's own check (`opener.ts:217`). The run must never be left with a refusal where 0.162 opened a main. |

## 3. The dispatched item

A dispatched item is an ordinary pool item (`src/pool/rule.ts` `Item`) with one extra field, which only sb writes:

```ts
dispatch?: {
  v: 1;
  /** Whom the work is for. The event's sender when that is a session; `tower: true` with the forwarding tower's identity when the sender is a tower (the head, another workspace's tower) or the boss's own message. Such a requester's result goes back as a milestone to that tower, which tells the boss or the asking tower. */
  requester: { id: string; name?: string; tower?: true };
  /** What the item was made from: a route call's derived id (towerdirect.ts `derivedId`), the run's event id, or `item:<id>` for a pool_waits item it converted. */
  event: string;
  /** The tower identity it is placed by: the intake's tower for the direct path, else the forwarding tower; another workspace's tower once it was handed there (M11). */
  tower: string;
  route?: string;
  /** Provenance of the text, written from the event's header, never from the run: the boss's own message to this tower, or his words relayed by the head (`relay=boss`, with the ask id). */
  boss?: { own: true } | { relayed: string };
  /** The request as it came, kept apart from the task so a holder's edit never rewrites it (RV-F004). */
  body: string;
  /** The last holder's description when it gave the item back, shown under its own heading. */
  holderCopy?: string;
  /** `1 + give-backs`, from 1 to 3. Only a holder's give-back or a lapsed lease moves it; an opener's claim, a failed open and a hand-over do not. */
  round: number;
  /** A give-back that would have made it round 4. */
  held?: { at: number };
  offers: { to: string; at: number; round: number; by: "sb" | "run"; dlv: string; outcome?: "accepted" | "declined" | "timeout" | "closed" | "failed"; why?: string }[];
  opened?: { main: string; at: number; round: number };
  returned?: { at: number; round: number; why: string; told?: number };
  handed?: { to: string; from: string; at: number; round: number };  // M11: placed by another workspace's tower from here on
  withdrawn?: { by: string; at: number };     // A2
  noted?: { offered?: number; outcome?: number };
}
```

| Item field | Value |
|---|---|
| `id` | For an item made from an event: `p_` plus the first 10 base32 characters of `sha256("dispatch:" + event)`. A direct try, the run's forward after a fallback, and a retry all name the same item. `postItem` mints random ids and writes by rename (`store.ts:89`), so D2 adds a create-if-absent under the item's lock (`postItemOnce`): it answers with the existing item when there is one. A converted `pool_waits` item keeps its own id. |
| `project` | `poolKey(metadata.cwd).project`, the pool that keeps it (RV-F001). It may differ from the offered main's own folder's pool. |
| `task.subject` (`what`) | The request's first non-empty line, cut to 120 characters (`postWhat`). |
| `task.description` | Always rebuilt from `dispatch` (RV-F004): sb's provenance line, then `dispatch.body`, then the result line. When `holderCopy` is set, it follows under `Last holder's notes (not the requester's words):`. The provenance line is `Requested by «<name>» (session <id>)`, plus `; the boss's own words to the tower (event <id>)` or `; the boss's words relayed by the head tower (ask H<n>)` when `boss` is set. The result line is `handedNote(requester)` for a session requester. For a tower requester it reads `Send the result with call_tower {why: "milestone", workspace: "<the forwarding tower's workspace>"}`, which reaches the tower that relays it, even when the offered main sits in another workspace (RV-F018). |
| `task.anchor` (`check`) | The request's `check:` line, when it has one; else `verdict: result sent to <requester name> (<id8>)`. |
| `task.metadata.cwd` | The item's target, recorded at post (RV-F002). It is the route's path as its sender gave it, not moved to the main checkout. When the forwarding workspace is bound to a worktree of that same repository, the same repository-relative folder inside that worktree is used. With no route path, it is the offered main's matching topic entry, else its folder; for a plain open, the workspace's checkout. `mayClaim` (`covers`), the topic gate and the opener read it. |
| `posted.by` | The tower identity (`session:<tower id>`) for an item made from an event. A converted `pool_waits` item keeps its poster. The requester's only extra right is A2's withdrawal. |
| `for` | `{ session: <offered main>, until: <delivery + 15 min> }` while an offer is pending, cleared at its outcome. |

The pure rules go in a new `src/pool/dispatch.ts` (no IO, `tests/pure-imports.test.ts`): the id, the item from an event, the description rebuild, `mayOffer`, the transitions below, who may read and drop the item (§11), and the notice texts.

### Transitions (one table in code, walked by an exhaustive test)

| From | To | When |
|---|---|---|
| (none) | offered | `tower_reply {forward}` or the direct path posts the item and its offer is delivered (`sent`, or the delivery is unknown) |
| (none) | opening | `boss_open_main {forward}`, or a plain open, posts it and claims it for the reserved id |
| offered | open, offer not counted | the delivery failed outright (neither `sent` nor unknown). The run may offer again to anyone, the same main included. A direct-path retry to the same main goes under the same delivery id and is the same offer, not a second one (RV-F016). |
| offered | claimed (accepted) | the offered main, or the head of its lineage, claims it |
| offered | returned | the offered main returns it (declined); 15 minutes pass (timeout); the lease's holder facts say the offered lineage is `closed` (RV-F013) |
| offered | withdrawn | the requester's lineage drops it (A2); the offered main is told the offer is void |
| returned | opening | `boss_open_main {pool}` by the tower that places it |
| returned | claimed (late accept) | the offered lineage claims before an open does; the item's lock decides |
| (none) | handed | `boss_open_main {forward}`, or a plain open, names a repository another workspace holds and this one does not (M11): the item is posted and handed to that workspace's tower without an open (RV-F020) |
| returned | handed | `boss_open_main {pool}` names such a repository: the same hand-over |
| opening | handed | the opener, after its claim for the reserved id, finds that another workspace holds the item's repository: it releases that claim (no new round) and hands the item over |
| handed | offered | the receiving tower forwards its `dispatch_handed` notice to one of its mains (one offer for that tower in the round, never to a main already in `offers`) |
| handed | opening | the receiving tower opens a main for it (`boss_open_main {pool}`) |
| returned, open after a failed open | withdrawn | the requester's lineage drops it (A2) |
| opening | claimed | the opened main joins (existing `claim.opening`) |
| opening | returned, not a new round | the open failed (`poolOpenFailed`); the run may open again |
| claimed | done | the todo completes (existing lease verdict `done`) |
| claimed in round 1 or 2 | returned (round + 1) | the holder returns it, or its lease lapses (not imported in 30 min, dead 30 min, closed) |
| claimed in round 3 | held for the boss | a give-back that would make it round 4 sets `held`: no offer or open is accepted, and the notice asks for a boss wait |

"Closed" uses the lease's holder facts (`poolwatch.ts` `holderOf`), not the broker list alone. The lineage head counts, so a rotation keeps the offer. A `dead` or `closedout` holder is left to the 15-minute timeout, and a broker gap after a restart returns nothing.

Properties the test proves:
- While an offer is pending, nobody but the offered lineage can claim the item. A returned item can be claimed only by that lineage (late accept) or by an opener's claim (`opening`), never by another main's `pool claim`.
- No item has two offers in one round.
- No main or lineage is offered the same item twice.
- Every pending offer ends within 15 minutes.
- An item is opened at most once per round.
- Nothing passes round 3.
- A withdrawn item can be neither claimed nor opened.

## 4. The dispatch API (tower side)

### `tower_reply {to, forward}` offers

`forward` keeps its car-slip meaning, the integrator door, unchanged. For every other event it may name, it now offers. `forwardEvent` (`src/server/runevents.ts:95`) widens from `call_tower` why shared or route to these **work events** the run took. Its `taken()` (`runevents.ts:62`) widens from intercom events to boss events too (RV-F006).
- A `call_tower` `why: route`, from a main, or from a tower (the refusal at `runtools.ts:228` goes).
- The boss's own message (a `kind: "boss"` event, `runs.ts:199`). Its requester is the forwarding tower (`tower: true`).
- A head relay (`head=yes relay=boss:<id>`), and another tower's `tower_send`. The requester is the forwarding tower.
- A `pool_waits` notice. Forwarding one converts its item (RV-F007): sb adds `dispatch` to the existing item, with its poster as requester, `posted.by` unchanged and `event: "item:<id>"`. From then on the item follows this spec and leaves `pool_waits` (M9). An item directed `for {user}` or carrying a ticket binding is not converted: the forward is refused with a text and the tower falls back to today's text forward, leaving the item as it is. A person's directed item is never offered to agents (boss B1), a bound item stays a ttt ticket, and the work store refuses `local.reach` on both (work-store 0.2.1, RV-R001).
- A `dispatch_handed` notice, by the tower it was handed to (M11): one offer for that tower in the round, to a main not yet in `offers` (RV-F020).
- A `dispatch_returned` notice, only after a holder's give-back started a new round. In the round of a decline or timeout it is refused: "offered once this round: open a main with the boss_open_main call in the notice" (RV-F015).

Not forwardable as work: car slips (they keep the door), `waits-on` calls, milestones, shared heads-ups, capacity and other server notices, and ally messages.

`tower_reply {to, forward}` on a work event goes in four steps:

1. It resolves `to` to one live session, as today. Each refusal below names its reason and the call to use instead:
   - A main opened for a teammate's device, at either end (as today).
   - A chatter, a tower, a train, or a main of kind integrator or worker: "only a coordinator or standing main takes dispatched work: open a main with boss_open_main {forward}". The 0.162 path to "the member session doing that work" when a tab has no main goes. Such work now opens a main (RV-F017).
   - A main whose topic does not cover the item's target: "its topic does not cover <path>: open a main, or widen its topic only if it asks".
   - A main or lineage already in `offers` or in the item's claim history.
   - A second offer in a round by the same placing tower, an item held for the boss, or a withdrawn item.
2. It posts the item (`postItemOnce`), sets `for`, and sends the offer (§5) under the tower identity. The delivery id is made from `dispatch.event` and the target, so a repeat keeps one copy at the main.
3. It sends the requester the first line (§6) and writes a logbook `route` entry with the item id.
4. It answers the run: `Offered p_… «what» to <X> (session …) until HH:MM. sb tells <requester> where it went and who takes it; a decline or no answer comes back to you as dispatch_returned.` When the requester is a tower, that requester tower's host gets `expect(<X>)`, so the main's milestone wakes it to relay the result, as today for a tower's route. The server sets it at every offer and every open of the item, whichever tower makes them, so after a hand-over the requester tower (A) expects the main the receiving tower (B) offers to or opens (RV-F020).

`message` stays a required string. With `forward`, nothing of it is sent, as today.

### `boss_open_main {forward}` and `{pool}` open

- `forward: <event id>` posts the item from that work event and opens a main that claims it under its reserved session id, through the existing `pool` path (`src/pool/open.ts`). `request` becomes optional when `forward` or `pool` is given; if given anyway, it is not sent. For a requester that is a tower (the boss's message, a relay), `sender` is the forwarding tower's identity, which the opener takes as an id, as it does for a train's sender (`senderId`).
- `pool: <item id>` works as today. For a dispatched item it is refused while an offer is pending ("offered to <X> until HH:MM; a dispatch_returned notice comes if it declines"), after a successful open in the round, once held for the boss, and once withdrawn.
- A plain open posts an item from `request` and `sender` itself, so the opened main also starts from a todo, and it counts as a dispatch for M7. A plain open has no `forward`, `pool`, `role`, `fork`, `adopt` or peer sender, and is not `duty: "standing"`; ally opens keep today's text path (RV-F018). Its provenance line says the text is the tower's.
- **Where it opens** (RV-F002): in the checkout that holds the item's `metadata.cwd` (its worktree root, `checkoutOf`), when that checkout is of `item.project`. Otherwise it opens in the workspace's checkout, as today.
- **Whose workspace** (M11, RV-F010): today's refusal at `opener.ts:217` is replaced for dispatched items. A workspace has a project when one of its panes is in it.
  - When this workspace has the item's project, the main opens here.
  - When another workspace has it and this one does not, nothing opens. The item is handed to that workspace's tower: `dispatch.tower` and `handed` are set, and that tower's queue gets a `dispatch_handed` notice with the item and the ready calls. `dispatch_handed` is a work event (§4): the receiving tower may offer the item once in that round to a main of its own whose scope fits, to a main not yet in `offers`, or open one. A tower requester keeps its identity, so the result line still names the requester tower's workspace and that tower expects the result (step 4 above). If several workspaces have it, the first in Herdr's order that has a main whose topic covers the target is chosen, else the first. The run is told where the item went.
  - When no workspace has it, the main opens here, in the repository's main checkout (`item.project`), as today's routeNotice path does.
- M7: the opener skips the per-sender count for this open (see M7).
- The opened main's handoff names its topic, as today. The topic the run records must cover the item's target, else the open is refused before the tab exists.

### The resident tower

A pi tower (`towerRuns` off) has the `pool` tool. An item it posts with `for` is a dispatched item, with the tower itself as requester (it relays), and the same offer, timeout and return. It opens with `boss_open_main {pool}`.

### What the run is told (the route notice)

`routeNotice` (`src/server/topicroute.ts`) lists the covering mains with their scope. For C4, a new `topicScoped` prints `«name»: <scope> (repos)`, with the scope cut to 80 characters, and the brief's lead rows use it too. Whole-repository matches are marked `[whole repo]`. The notice ends with the ready calls:
- Covering mains: `Offer it to the one whose scope fits: tower_reply {to: <session id>, forward: "<event id>"}. If no scope fits, open a main instead.`
- None: `No live main's topic covers it: open one with boss_open_main {forward: "<event id>", sender: "<id>", topic: {name, scope, repos: [<path>]}}.`
- The existing own-topic answer stays, and so does `Widen <who>'s own topic with tower_topic instead only when it asks for that and the work belongs with it.`

## 5. The main's side

### The offer

The offer is one intercom message under the tower identity, with the header `kind=dispatch item=<p_id> reply=none` (RV-F014). `dispatch` is a new value of the existing `Kind` (`src/header.ts:10`), and `item` a new code-written `Stamp` field. It has no `fwd`/`fwd-from`: the requester is named in the item and in the text. With `reply=none` there is no owed reminder; the timeout covers silence.

```
sb dispatch: pool item p_k3f9qa2bcd «Port the parser to the new AST» for «api» (session 01a2f3c4), work in skald/apps/web.
Your topic «web»: Skald web app, routes and UI. Take it only if that scope fits:
  pool {"action":"claim","item":"p_k3f9qa2bcd"}   (it lands in your todos with the request as it came, the requester, and its check)
Not your scope:
  pool {"action":"return","item":"p_k3f9qa2bcd","why":"not my scope: <one line>"}
A text reply does not take it, and neither does starting the work: only pool claim does. No answer by 14:32 (15 min) returns it to the tower, which opens another main.

<the request body exactly as it came>
```

An older main reads the same calls in the text, and its `pool` tool already does both.

**A reply in text** (RV-F009): when a main with a pending offer writes to the tower (intercom or `call_tower`), the intake handles the message as usual and adds one line to that main's receipt, once per offer: `sb: you hold an open offer, p_…; only pool {"action":"claim","item":"p_…"} takes it, and pool {"action":"return",…} declines it.`

### Accept

The offered main, or the head of its lineage, calls `pool {action:"claim", item}`. With an explicit `item`, `claim` and `return` find a dispatched item across pools (`findItem(stateDir, id)`) when its `for`, its claim, or an entry of `dispatch.offers` names the caller's lineage (the last allows a late accept after `for` was cleared, RV-F022), so a main whose own folder is in another project still reaches it (RV-F001). `mayClaim`/`covers` still guard the call. Today a claim writes the claim and answers with the `todo import` call (two calls). With pi-todo-ledger's `todo:import` reply slot (shared pool §4, L3; shared-pool slice S6), the claim imports in the same call and answers `Claimed p_… as todo #12.` The todo carries the requester, the request verbatim, the boss's words with their provenance line, and the check as its anchor. Until L3 ships, the two-call path stays, with the existing 10-minute import reminder and the 30-minute lease.

### Decline

The main calls `pool {action:"return", item, why}` on the open item, as today (`declines` with `why`). For a dispatched item the answer is its own (RV-F015): `Declined p_…; it goes back to the tower, which opens a main for it.` The server's next look, within a minute, marks the offer `declined` and returns the item to the tower.

### Give-back after a claim

`pool return` on a claimed dispatched item keeps the holder's copy in `dispatch.holderCopy`. The task's description is rebuilt from `dispatch` (§3), so the requester's words and the boss's provenance stay as they came (RV-F004). The lease return (`latestCopy`) does the same.

### Prompt

Main.md's `{{pool}}` is rendered by `src/briefing.ts:48`; §9 gives the sentence.

## 6. The requester's view

The requester gets at most two code-written lines, both `noWake`. A tower requester gets none: the run relays, as today.

| When | Line |
|---|---|
| Offered (direct path) | `sb: your work in <route> became pool item p_… «what», offered to <X> (session …), whose topic covers it; it answers by HH:MM. sb tells you who takes it. No tower run woke.` |
| Offered (a run's forward) | `sb: the tower offered your work as pool item p_… «what» to <X> (session …); it answers by HH:MM. sb tells you who takes it.` |
| Taken by the offered main | `sb: <X> took pool item p_… «what» as a todo; it sends you the result.` |
| Taken by an opened main | `sb: <X> declined pool item p_… «what» (<why>)` or `<X> did not answer in 15 min`, then `; the tower opened main <Y> (session …), which took it as a todo and sends you the result.` With no offer before: `sb: the tower opened main <Y> (session …) for your work, pool item p_… «what»; it took it as a todo and sends you the result.` |

The run still tells the requester when an open fails or the item is held for the boss (a prompt rule, as today). The result flows as today: the main sends it to the requester (the result line in its todo) and reports its `milestone`, and the tower closes an opened coordinator main after its done report. The requester withdraws a request with A2's drop (§11).

## 7. What wakes whom

| Event | Main offered | Requester | Tower run | Logbook |
|---|---|---|---|---|
| Offer sent | woken (intercom) | line 1, no wake | no (the run that forwarded is already up) | `route` with item |
| Accepted (claim) | – | line 2, no wake | no; a tower requester is woken by the main's milestone (`expect`) | `dispatch accepted` |
| Declined | – | nothing yet | `dispatch_returned` wakes it | `dispatch declined` |
| 15 min, no answer | – | nothing yet | `dispatch_returned` wakes it | `dispatch timeout` |
| Offered lineage closed | – | nothing yet | `dispatch_returned` wakes it | `dispatch closed` |
| Opened main claims | – | line 2, no wake | no | `dispatch opened` |
| Handed to another workspace (M11) | – | nothing | `dispatch_handed` wakes that workspace's run; a tower requester's run stays expecting the result | `dispatch handed` |
| Holder gives back, lease lapses | – | nothing | `dispatch_returned` (new round) wakes it | `dispatch returned` |
| Still returned 2 hours later | – | nothing | `dispatch_returned` again, every 2 hours (RV-F008) | – |
| Give-back in round 3 (it would make round 4) | – | nothing | `dispatch_returned` asking for a boss wait | `dispatch held` |
| Withdrawn (A2) | told the offer is void, if pending | – | no | `dispatch withdrawn` |

The server's minute look (`src/server/poolwatch.ts` `tick`, beside the lease) decides each outcome from the item file and the lease's holder facts. Its notices are keyed in `pool/_sent.json` (`dispatch:<id>#<round>:<outcome>`), so a restart repeats none. A returned item that is neither held, unplaceable nor withdrawn is told again every `WAITS_EVERY_MS` (2 hours), as `pool_waits` is today (`poolwatch.ts:155-157`). `dispatch_returned` goes to the workspace of `dispatch.tower` (`tellTower`, the head when it has none):

```
dispatch_returned: p_k3f9qa2bcd «Port the parser…» for «api» (01a2f3c4): web (01a2aa11) declined it (not my scope: parser lives in skald/packages/ast). It is never offered again this round. Open a main for it: boss_open_main {"pool":"p_k3f9qa2bcd","sender":"01a2f3c4","topic":{"name":"…","scope":"…","repos":["/Users/…/skald/apps/web"]}}; nobody here: pool_unplaceable {"item":"p_k3f9qa2bcd","why":"…"}.
```

## 8. Interplay

- **Car slips and trains:** unchanged. `forward` on a slip event is the integrator door, and trains open with `role: "train"`.
- **Ally runs and mains opened for a teammate's device:** outside dispatch. An ally run takes no pool action (review R2-F008). Such a main is never offered work. Its route calls fall to the run as today (the `peer` fallback), which answers with `ally_escalate` or with a text `boss_open_main` from a peer sender (no item).
- **Head-relayed boss instructions (`relay=boss`):** the run forwards the relay event, and the item's provenance says relayed, with the ask id. The run tells the head once when it offers or opens and once when the work lands or blocks (the prompt rule is unchanged). The requester is the forwarding tower, so no requester lines go out.
- **The boss's own message to the tower:** forwarded the same way. The requester is the forwarding tower, and the run tells the boss the outcome (RV-F006).
- **A tower's own route:** now an item too (C5). Its result comes back as the main's milestone to the forwarding tower's workspace (§3, result line), which wakes the run that forwarded it (`expect`), and the run relays it as before.
- **The one-opened-main-per-sender rule:** M7.
- **Opened mains closing:** unchanged. The tower closes a coordinator main it opened after its done report. A dispatched item is done when its todo completes.
- **Topic gate:** an accepted todo targets a path its main's topic covers (the forward refuses otherwise), so the gate never refuses an accepted item. An opened main's topic is the run's and must cover the item's target.
- **Owed replies:** the offer is `reply=none`. 0.162's text forward (`fwd-from`, `reply=expected`) goes, and its owed item with it; the todo's check is the reminder.
- **Shared pool:** dispatched items follow the shared pool's waits and time blocks. They are never promoted to a ttt issue (A1): promotion (shared pool §5, S9) skips any item with `dispatch`.
- **Where each field lives** (RV-F005). Both orders of landing work: D2 and D3 build on today's pool, and work-store phase 2 keeps `Item` as sb's in-memory view (work store §8).

  | Field | Today's pool (`items/<id>.json`) | Work-store record (work store §4) and sb sidecar |
  |---|---|---|
  | the reach | (the presence of `dispatch`) | `local.reach: "offered"`, written by `pool` when it creates the record or converts a `pool_waits` record, never removed (work store §4, 0.2.1) |
  | `task.subject`, `task.anchor`, `task.metadata.cwd` | the item | `local.title`, `local.check`, `local.cwd`, as for any record |
  | `task.description` | the item (rebuilt on every write, §3) | not stored: `local.body` stays empty, and sb's `Item` view rebuilds the description from `ext.sb.dispatch` (RV-F023) |
  | `dispatch.requester, event, tower, route, boss, body, holderCopy, round, held` | the item | `ext.sb.dispatch`, one key each (writers `pool`, `mirror`, `watch`; kept unchanged by ttt) |
  | `dispatch.offers, opened, returned, handed, withdrawn, noted` | the item | the sidecar `side/<uid>.json` (offers and declines are sidecar facts, work store §1) |
  | `for`, `claim`, state | the item | `local.for`, `local.holder`, `local.state` as for any record |

  The dispatch fields never reach ttt (A1). The work store carries this as a generic field, `local.reach: "offered"`, added in work-store 0.2.1 ([work store](2026-12-11-work-store.md) §4, §6, §9 row 1b; RV-F021). A record carrying it is not returned by `list()` unless the caller asks with `reach: true` (sb does; ttt never does). Only the `pool` writer may claim it, and `blocks` gives `reach` to every claimant except a session that sb names from its sidecar offer or opener claim (`ctx.offered`). A device pull is refused, `approvedBy` included. `ttt` and `sync` may not write it, B2's drop included (A3, 12/11: 「ttt 不能取消」), and `bindOp` refuses it, so it is never promoted. sb consumes it in work-store phase 2 (or in D2, whichever lands later): it writes `local.reach` at post and passes `reach: true` and `ctx.offered`. ttt consumes it in phase 3: ttt 4.0.0, the first ttt on the store, pins work-store 0.2.1 or later, so no ttt that reads the store lacks the filter. In today's pool, before the store, D2's `mayRead` is the whole rule.

## 9. Prompts, tool texts and docs (exact sentences)

D6 re-measures the word and character budgets: `tests/prompts.test.ts` (`BUDGETS`/`ON_BUDGETS`), `tests/duty-prompts.test.ts` (main.md plus planning.md at most 6,174 characters, `:61`; the coordinator section at most 2,829, `:67`) and `tests/tools-budget.test.ts` (RV-F012). Of the main's tools, only `CALL_TOWER_DESCRIPTION` changes, by about +6 characters, measured in D6. The run keeps 15 tools.

### `prompts/tower-run.md`

Line 5: replace everything from "Route work to the main agent whose topic covers it" through "a main narrows its own." with:

> Hand work only as a pool item: `tower_reply {to, forward: <its event id>}` offers it to one main, and `boss_open_main {forward: <event id>}` (or `pool: <item>`) opens a main that takes it; the code posts the event's own text with its sender and the boss's words, so never retype work into `message`. Offer it only to a main whose topic's scope, not only its repos, fits the work (your brief or `board_read {level:"query",topic}`); chatters take no dispatched work: a tab with no fitting main gets a main opened. A `route` call reaches you when sb offered it to no main (none, several, or only whole-repository topics cover it) or its offer failed, and sb's note says which. When no main's scope fits, open one at once without asking the boss, with the `topic` you record for it, and tell the sender if it fails. An item is offered once per round: answer a `dispatch_returned` notice with the boss_open_main call it gives, never with another offer, unless it says a holder gave the item back; when it asks for a boss wait, record one. Confirm or reword a topic when you route; widen one only when its own main asks (above), never to fit work to it; a main narrows its own.

Line 9 (`pool_waits`): replace "have that main claim it (`tower_reply` with the notice's claim call)" with:

> offer it to the main whose scope fits (`tower_reply {to, forward: <the notice's event id>}`; it becomes a dispatched item)

### `prompts/tower.md`

Line 5: replace everything from "Route work to the main whose topic covers it" through "when routing new work." with:

> Hand work as a pool item: `pool post` with `for` the one main whose topic's scope, not only its repos, fits (`board_read {level:"query",topic}` or tower_list), the request and the boss's decisions verbatim; chatters take none; none fits: open a main with boss_open_main without asking the boss, once, passing the request, the boss's decisions verbatim, the sender, and its `topic`, and tell the sender on failure. Confirm a topic when routing; widen one only at its main's request.

Line 13: replace "`pool post` (`for` the covering main)" with "`pool post` (`for` the main whose scope fits; a decline or 15 minutes returns it)".

### `prompts/main.md` (line 11, and its `{{pool}}` from `src/briefing.ts:48`)

`{{pool}}` becomes the string below (the string in `briefing.ts`, leading space kept):

```text
 `todo move` to `pool`; `pool post` with `for` or `device`; claim offers, or return them with why. A tower's `kind=dispatch` offer: claim it only if your topic's scope fits, else return it with why (not my scope: ...); a text reply does not take it.
```

On line 11, "outside: `call_tower` `why: route`." becomes "outside: `call_tower` `why: route`, the work with a `check:` line."

### `prompts/planning.md` §5

After "Send outside work with `call_tower` `why: route`." add: "Whoever takes it gets it as a todo with your words and its `check:` line. A tower's dispatch offer is work for this plan only if your topic's scope fits: claim it, else return it with why." (`planhint.ts` sends §5 on an insert, and `tests/plan-hint.test.ts` reads it.)

### `src/moments.ts`

- `CALL_TOWER_DESCRIPTION`: "route hands off work outside your topic to the main covering it (route: repo path; go on with yours)" becomes "route hands off work outside your topic as a pool item (route: repo path; a check: line; go on with yours)".
- `ROUTE_NOTE` becomes: "sb offers it as a pool item to one main whose topic fits, or the tower opens a main for it; sb tells you who took it. Go on with your own topic."
- `handedNote` stays (it is the result line of a session requester's item).

### `src/tools.ts`

- `FORWARD_DESCRIPTION` becomes: "Tower run only: the ID from [event id: <id>] on an event's first line. A car slip (why=shared) goes to the integrator as it came, stamped with its sender. Other work (tower_reply only: a route call, the boss's message, a head relay, a tower's send, a pool_waits notice, a dispatch_handed notice, a dispatch_returned after a give-back) becomes a pool item offered to to: it claims it as a todo with the sender, the words as they came and the check, or declines it and it comes back to you."
- `boss_open_main` gains `forward: Type.Optional(Type.String({ description: "Tower run: the [event id: <id>] of a work event (as tower_reply forward). The code posts its text as a pool item and the new main takes it first; request is then not needed." }))`, and `pool`'s description adds "or a dispatch_returned notice".

### `src/pool/tool.ts`

The answer to a declined dispatched item is `Declined p_…; it goes back to the tower, which opens a main for it.` Other items keep "sb offers it to the next main whose topic covers it".

### `src/server/topicroute.ts`, `towerdirect.ts`, `src/pool/rule.ts`

The notice texts of §4 ("What the run is told") and §6 replace "Hand the work to one with tower_reply …", "No live main's topic covers it: open one with boss_open_main (the request verbatim, …)" and "sb: handed your work in … No tower run woke." In `waitsText` (`rule.ts:182`), "Have the main that should take it claim it (pool {…claim…})" becomes "Offer it to the main whose scope fits (tower_reply {to, forward: <this notice's event id>})".

### `docs/how-it-works.md` and its zh-TW twin (same lines; the twin's commit is moved)

- **Opening a main** (line 969): the first sentence, "A tower routes a request to the main that owns it, or to the chatter doing that work.", becomes "A tower routes a request to the main whose topic's scope fits it (a chatter takes none)." After it, add: "Since 0.163.0 every work a tower hands on is a pool item: it offers the item to one main with `tower_reply` `forward`, or opens a main that claims it ([Dispatch](#dispatch))." (RV-F017)
- A new subsection, `#### Dispatch`, after the numbered list of Opening a main. In prose it covers §3 (the item), §4 (forward, open, where and in which workspace it opens), §5 (offer, accept, decline, a text reply), the 15-minute timeout, one offer per round, three rounds, §6, and who sees an item and who may withdraw it (§11). The anchor is new; no existing anchor changes.
- **The route** (line 1005):
  - Replace "sb sends it the sender's full request under the tower identity as a `tower_reply` stamped `fwd-from=<sender>` and `reply=expected`, with one line saying to send the result to that sender," with "and that main's matching topic entry is an app folder or deeper (a whole-repository topic goes to a run, which judges scope), sb posts the request as a pool item and offers it to that main (`kind=dispatch`), which claims it as a todo or returns it with why,".
  - Replace "so the run can hand the work on with `tower_reply` `forward` (the event's id), which sends the request as it came under the same stamp and the same delivery id as a hand-off sb tried first, so that main keeps one copy. If none covers it, the run opens a main with `boss_open_main` and a `topic`." with "with their scopes, so the run offers the item to the one whose scope fits with `tower_reply` `forward` (the event's id); if none fits, it opens a main with `boss_open_main` `forward` and a `topic`, without widening another main's topic."
- **The work pool, Offers** (line 828): add "A dispatched item (one a tower handed on) is never offered by this look and raises no `pool_waits`: its offer, timeout and return are the tower's, and it is listed only to the towers, the offered main or its holder, its requester, and the boss's GUI ([Dispatch](#dispatch))."
- **When a main calls the tower**, the `route` row (line 3880): "sb hands the work to the one live main whose topic covers it (0.135.0); otherwise a tower run wakes at once with sb's notice naming the mains that cover it, and hands the work there or opens a main for it." becomes "sb offers it as a pool item to the one live main whose app-level topic covers it; otherwise a tower run wakes with the covering mains and their scopes, offers it to the one that fits, or opens a main for it. The main that takes it gets a todo."

### Site reference and guides (both languages)

- `site/src/content/docs/reference/commands.md` and `zh-tw/reference/commands.md`:
  - `call_tower`: "hands work outside the main's topic to the main whose topic covers it (sb does that itself when exactly one live main's does; else the tower places it or opens a main)" becomes "hands work outside the main's topic to the tower as a pool item: sb offers it to the one main whose app-level topic covers it, else the tower offers it to the main whose scope fits or opens one; the main that takes it gets a todo".
  - `tower_reply`: the `forward` clause, per `FORWARD_DESCRIPTION`.
  - `boss_open_main`: `forward`, dispatch opens outside the per-sender limit, and the hand-over to the workspace that holds the repository.
  - `pool`: `return` declines a tower's dispatch offer, which goes back to the tower; `drop` by the requester withdraws its own dispatched request while nobody holds it.
- `site/src/content/docs/guide/work-pool.md` and its twin: a section, "Work from the tower", with the offer text, accept, decline, the 15 minutes, the requester's lines and withdrawal.
- `docs/releases/0.163.0.md`, in both languages.

## 10. Slices

Every slice:
- is red-test-first;
- keeps each file under 1,100 lines (the largest touched are `src/server/runtools.ts` at 782 and `src/opener.ts` at 388);
- raises `tests/imports.test.ts`'s "rest of src" figure by the measured lines of its new files;
- has an anchor that includes `npm run check:fast`;
- uses `sw.ctx()`/`sw.server()` and `tests/fake-clock.ts` in its tests;
- gets one fresh-context review.

| # | Slice | Depends on | Files | Red tests (and literals to update) | Anchor |
|---|---|---|---|---|---|
| D1 | **Scope in the run's view.** `topicScoped` in the route notice and the brief's lead rows; `routeMatch` reports, per covering main, whether its matching entry is narrower than a repository root (`narrow`). | none | `src/topic.ts`, `src/server/topicroute.ts`, `src/server/towerbrief.ts` | `tests/topic-route.test.ts`: the notice shows each main's scope and `[whole repo]`. `tests/topic.test.ts`: `narrow` for an app entry, not for a root or a bare name. Update the literals that match the old topic line in `tests/topic-route.test.ts`, `tests/route-body.test.ts` and `tests/tower-direct-route.test.ts`. | `npm run test:one -- tests/topic-route.test.ts tests/topic.test.ts tests/route-body.test.ts tests/tower-direct-route.test.ts && npm run check:fast` |
| D2 | **The pure model and A1's reach.** `src/pool/dispatch.ts` (§3: the id, the item from an event, the description rebuild, `mayOffer`, transitions, texts, `mayRead`); `postItemOnce`; `rule.ts`: `pickOffer` and `waitsWhy` skip dispatched items, `claimable` limits a pending or returned offer to its lineage and an opener's claim, `mayClaim` refuses items held for the boss and withdrawn items. `pool list`, `board_read`'s pool rows and peer headlines (the count included) show a dispatched item only to the towers, the offered main or holder and their lineage, and the requester's lineage. | none | `src/pool/dispatch.ts`, `src/pool/rule.ts`, `src/pool/store.ts`, `src/pool/list.ts`, `src/boardread.ts`, `src/link/poolheadlines.ts` | `tests/dispatch-rule.test.ts`: the exhaustive walk of §3's table and its seven properties; the id is stable per event and `postItemOnce` returns the existing item; the check comes from a `check:` line, else the verdict; provenance comes from the header only; a returned holder copy never changes the rebuilt description. `tests/poolrule.test.ts`: a dispatched item is never in `pickOffer` or `waitsWhy`. `tests/boardread-pool.test.ts`: another main does not see it; the offered main and the requester do. `tests/link-pool-list.test.ts`: a `dispatch` peer gets neither its headline nor its count. | `npm run test:one -- tests/dispatch-rule.test.ts tests/poolrule.test.ts tests/poolstore.test.ts tests/boardread-pool.test.ts tests/link-pool-list.test.ts tests/pure-imports.test.ts && npm run check:fast` |
| D3 | **Offers and outcomes in the server.** `src/server/dispatch.ts`: post and offer (the new `Kind` `dispatch`, the `item` field, the delivery id from `dispatch.event` and target), the requester's lines, logbook entries. `poolwatch.ts` `tick`: decline, the 15-minute timeout, closed by holder facts, accept, the opener's claim, a holder's give-back and a lapsed lease, the 2-hour repeat, the hold when a give-back would make round 4 (`round = 1 + give-backs`), `dispatch_returned` keyed in `_sent.json`. | D2 | `src/server/dispatch.ts`, `src/server/poolwatch.ts`, `src/header.ts`, `src/server/logbook.ts` | `tests/dispatch-watch.test.ts` (fake clock): an offer unanswered at 14:59 stays, and at 15:00 returns once; a decline returns within one look; a closed lineage returns at once, a dead one and a broker gap only at 15 minutes, and a rotated one keeps its offer; an accept sends the requester one line and wakes no run; an opened main's claim sends the combined line; with no act after `dispatch_returned`, a second one comes 2 hours later; a restart repeats nothing; items start in round 1, and the third give-back (it would make round 4) sets `held` and asks for a boss wait, while the second does not. `tests/poolwatch.test.ts` stays green. | `npm run test:one -- tests/dispatch-watch.test.ts tests/poolwatch.test.ts && npm run check:fast` |
| D4 | **The tower-side API.** `forwardEvent` and `taken()` widened to work events (boss events included); `tower_reply {forward}` offers, with §4's refusals; `pool_waits` conversion; `boss_open_main {forward}`; plain opens backed by an item; refusals while offered, after an open, once held and when withdrawn; where it opens and in which workspace (M11), with the `(none)`, `returned` and `opening` hand-overs and `dispatch_handed` as a work event; the requester tower's `expect` set at every offer and open, whichever tower makes them; M7 in the opener; the resident tower's `pool post {for}` is a dispatch; claim and return of an explicit dispatched item across pools; the decline answer; the intake's line for a text reply; `FORWARD_DESCRIPTION` and `boss_open_main`'s schema. | D3 | `src/server/runevents.ts`, `src/server/runtools.ts`, `src/server/towergate.ts`, `src/opener.ts`, `src/pool/open.ts`, `src/pool/tool.ts`, `src/tools.ts` | `tests/dispatch-run.test.ts` (through `tower-world.ts`): a run forwards a route and the main gets `kind=dispatch` with the body verbatim; a forward of the boss's message has the tower as requester and the boss provenance line; a second offer, an offer to a decliner, to an integrator, to a chatter or to a main whose topic misses the path is refused with its reason; a main in repo A whose topic covers repo B claims and returns a dispatched item of B; `boss_open_main {forward}` opens a main whose first todo is the item; a plain open in a worktree workspace opens in the worktree; an open for a repo another workspace holds hands the item to that tower, and one no workspace holds opens here in the main checkout; `boss_open_main {forward}` on a fresh event for such a repo posts and hands the item over with no tab opened; an opener whose claim finds the repo held elsewhere releases it and hands over without moving the round; the receiving tower forwards `dispatch_handed` to one of its mains, and a second offer by it in the round is refused; for the boss's message handed from A to B, the milestone of the main B offered to, and of the main B opened, each wake A's run (RV-F020); a requester with an opened main (open, or done and not yet closed) still gets a dispatch open; a forwarded `pool_waits` item keeps its id and poster; a main that answers an offer in text gets the claim line once. `tests/integrator-run-open.test.ts` ("a sender gets one at a time") stays green for opens without an item. `tests/tower-direct-route.test.ts` (RV-F011): its tests at :74 (reply expected on the run's forward), :283 (owed `fwd-from`) and :304-316 (`/a route call from a tower/`) change to the offer. Update `tests/train-coordinator.test.ts` ("is no call_tower event"). `tests/delivery-paths.test.ts` stays green (`SEND_ARGS` is unchanged). | `npm run test:one -- tests/dispatch-run.test.ts tests/integrator-run-open.test.ts tests/tower-direct-route.test.ts tests/train-coordinator.test.ts tests/delivery-paths.test.ts && npm run check:fast` |
| D5 | **The direct path offers.** `directRoute`: a single covering main with a narrow entry gets the offer (D3's function) instead of the text hand-off; a whole-repository match falls back with `why: whole-repo`; §6's texts. | D1, D4 (D4 edits `tests/tower-direct-route.test.ts` too, so D5 runs after it) | `src/server/towerdirect.ts`, `src/server/topicroute.ts` | `tests/tower-direct-route.test.ts`: an app-topic main gets an offer and the sender line 1, and no run wakes; a whole-repo-only match wakes a run with `[whole repo]`; a failed delivery wakes a run and does not count as the offer; a retry to the same main is the same delivery. Literals to update there: "handed your work in", "handed to you because your topic covers", "whose topic covers it; it sends you the result", "Hand the work to one with tower_reply", "hand its work to the one main that takes it"; in `tests/tower-direct.test.ts`, "No tower run woke". | `npm run test:one -- tests/tower-direct-route.test.ts tests/tower-direct.test.ts tests/route-body.test.ts && npm run check:fast` |
| D6 | **Prompts, tool texts and docs** (§9), the release notes, budgets re-measured. | D4, D5 | `prompts/tower-run.md`, `prompts/tower.md`, `prompts/main.md`, `prompts/planning.md`, `src/briefing.ts`, `src/moments.ts`, `src/pool/rule.ts` (`waitsText`), `docs/how-it-works.md` and twin, the site's reference and guide pages and twins, `docs/releases/0.163.0.md` | `tests/prompts.test.ts`: tower-run.md and tower.md no longer say "widen a topic when routing new work", and do say "never to fit work to it" and that chatters take none; main.md renders the `kind=dispatch` clause only with the pool on; budgets at measured values. `tests/duty-prompts.test.ts` and `tests/tools-budget.test.ts` at their measured caps. Update `tests/just-in-time.test.ts` and `tests/boss-questions.test.ts` (`CALL_TOWER_DESCRIPTION`), `tests/poolrule.test.ts` and `tests/poolwatch.test.ts` (the `pool_waits:` text), and `tests/plan-hint.test.ts`. | `npm run test:one -- tests/prompts.test.ts tests/duty-prompts.test.ts tests/tools-budget.test.ts tests/just-in-time.test.ts tests/boss-questions.test.ts tests/poolrule.test.ts tests/poolwatch.test.ts tests/plan-hint.test.ts tests/twin.test.ts && npm run check:fast && npm --prefix site run check` |
| D7 | **Withdrawal (A2).** `pool {action:"drop", item}` by the requester's lineage on a dispatched item no one holds (offered, returned, or open after a failed open). The item ends `withdrawn`/`dropped`, a pending offer's main is told the offer is void, and the logbook records it. On a held item the drop is refused, `held by <X> (session …): ask it to return or finish it (call_peer)`, unless the requester is also the item's poster (a converted `pool_waits` item), who keeps today's right to drop a claimed item (RV-F025). The explicit `item` is found across pools, as for claim. | D4 | `src/pool/tool.ts`, `src/pool/dispatch.ts`, `src/server/dispatch.ts` | `tests/dispatch-withdraw.test.ts`: the requester drops an offered item, and the offered main gets one void line and its claim is then refused; the requester's successor may drop it; another main may not; a held item's drop is refused, naming the holder; a converted `pool_waits` item held by a main is dropped by its poster-requester as today; a withdrawn item cannot be opened. | `npm run test:one -- tests/dispatch-withdraw.test.ts tests/pool-tool.test.ts && npm run check:fast` |
| D8 | **One-call accept.** Shared-pool slice S6 as written there: the claim imports through `todo:import`. | pi-todo-ledger L3 (anchorloop main 01a25f44) | `src/pool/tool.ts` | `tests/pool-claim-import.test.ts` (shared pool S6), plus a dispatch claim that yields `todo #n` whose anchor is the item's check. | `npm run test:one -- tests/pool-claim-import.test.ts && npm run check:fast` |

Order:
- D1 and D2 run in parallel worktrees.
- D3 follows D2, and D4 follows D3.
- D5 follows D1 and D4. D7 follows D4, and can run in parallel with D5 (different files).
- D6 follows D4, D5 and D7.
- D1–D7 ship together as 0.163.0, since D4 without D6's prompts would leave runs following 0.162's sentences.
- D8 ships when L3 does.
- The work store's amendment is written in that spec: `local.reach` ships in work-store 0.2.1 (its §9 row 1b), which its phase 2 (sb) and phase 3 (ttt 4.0.0) pin (§8).

## 11. Decided by the boss (12/11)

| # | Question | Boss's words | What is built |
|---|---|---|---|
| A1 | Who sees a dispatched item's text? As a pool item it would by default appear in every local main's `board_read` and `pool list`, in `dispatch`-trusted peers' headlines (shared pool D1), and in ttt's local board through the work store. | 「維持現在的範圍」 | Today's reach. The item is listed to the towers, to the offered main or its holder and their lineage, and in the boss's GUI. It is not on other mains' boards or in `pool list`, not in any peer's headlines or count, and not on the ttt local board (§8, the work store's `local.reach`), and it is never promoted. The requester's lineage also sees its own item: it wrote the text, and it needs the id to withdraw (A2). Built in D2, with the store homes in §8. |
| A2 | May the requester withdraw its own request while nobody holds it? | 「允許撤回」 | The requester's lineage may drop its own dispatched item while no main holds it (offered, returned, or open after a failed open). A held item goes through its holder. Built as D7. |

Rules kept as today (decisions about who may change an item, recorded per the standing rule; RV-F019):
- Only the offered lineage claims a dispatched item while its offer is pending or after its return; otherwise only an opener's claim does. Like today's routed request, the work belongs to the main the tower chose or opened, and to no other (D2's `claimable`).
- The poster (the tower), a tower of the project and the boss may drop a dispatched item, as for any item. A2 adds the requester.

For the boss's information (no decision needed): M7 relaxes the one-opened-main-per-sender rule for dispatched opens. The open limit was shaped by the boss on 12/04, quoted at `opener.ts:317`: 「用意是防止協調台不停地自動開新主代理 不需要這個防護，這件事情完全沒發生過」. That reasoning supports the change, and each item still opens at most once per round, three rounds at most.

## Risks

- **More tower wakes.** Whole-repository topics are the default (`boss_open_main` records the folder it opens in), so many routes that went direct now wake a run (M6). `tower-direct` logs `why: whole-repo`. If the count is high, a later change can have the run record app-level topics when it opens mains.
- **A run can still pick a barely related main among several covering ones.** The scope in its view (D1), the prompt and the main's decline (M3) reduce it. A decline costs one open, never a loop (M4).
- **A main that starts the work without claiming.** The offer text and the intake's line for a text reply cover the common case. A main that silently starts and never claims is found only by the timeout, and then the tower opens a second main.
- **The accept takes two calls until L3.** The todo lands one call later, and the claim reminder and lease stay as today.
- **Mixed versions.** A main on 0.162 reads the offer's text and already has `claim` and `return`. A 0.162 run talking to a 0.163 server would try free text, which the server still delivers, since it cannot tell work from a notice. D1–D7 ship together.
- **Store order.** If work-store phase 2 (sb on the store) shipped on a package older than 0.2.1, dispatched records would carry no `local.reach`. Phase 2 therefore pins 0.2.1 or later, and so does ttt's phase 3 (§8).

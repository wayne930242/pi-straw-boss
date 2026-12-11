# Tower dispatch: every handed work is a pool item a main accepts or declines (2026-12-11)

Status: proposed 2026-12-11 on sb 0.162.0 (`origin/main` 38248d30). Nothing is built. The design reuses the work pool ([todo pool](2026-12-02-todo-pool.md), [shared pool](2026-12-11-shared-pool.md)), topics ([topic mains](2026-11-30-topic-mains.md)) and the intake's direct path ([tower direct](2026-12-02-tower-direct.md) §4). §11 lists the two questions of who may see or change what; everything else is decided here.

## Boss words (binding)

> 12/11: 「現在 tower 發工作，好像有時候會把工作發給比較不相干的 main agent，原因是，其實沒有適合的 main agent，這時候 tower 應該開新的 main agent 讓他接手工作」

> 12/11: 「然後記得 tower 發工作要有 api，如果 main agent reply，就把 todo 直接帶上」

Standing rules this design keeps: the tower opens a main without asking the boss (`boss_open_main`); only the tower widens a topic, and a main narrows its own (topic mains, Decisions); pi-todo-ledger is the only writer of todos; car slips go through the integrator door (tower direct §1); a main opened for a teammate's device neither hands this computer work nor takes it; nothing in a server hot path spawns or sleeps ([load gate](2026-12-05-load-gate.md)).

## 1. Why work reaches a barely related main

| # | Cause | Evidence |
|---|---|---|
| C1 | Coverage is by repository and folder only. A topic entry that is a repository root covers every route into that repository, whatever its scope says. | `src/server/topicroute.ts:34` `covered`, `:45` `routeCovered`, `:73` `routeMatch` (repos and paths only; `scope` is never read) |
| C2 | The direct path hands the work by code to the single covering main, with no scope check and no accept step: the main gets the text and owes the result. | `src/server/towerdirect.ts:209` (`match.covering.length !== 1` is the only test), `:213` `handOff`, `:225` the sender's note; spec tower direct §4 |
| C3 | The run is told it may widen a topic to fit new work, so "no fitting main" becomes "widen the nearest one". | `prompts/tower-run.md:5` "You can also confirm, reword, or widen a topic when routing new work"; `prompts/tower.md:5` "You can also confirm or widen a topic when routing new work" |
| C4 | The run cannot see scope. The route notice and the run's brief print a topic as name and repos; the scope line is left out. | `src/topic.ts:260` `topicLine` (`«name» (repos)`), used by `topicroute.ts:90` and `src/server/towerbrief.ts:192` |
| C5 | The hand-off is prose. `tower_reply` `forward` sends the event's text with sb's note (`handedText`); the main gets a message, not a todo, and nothing records whether it took the work. | `src/server/runtools.ts:226` (`event.route`), `src/server/towerdirect.ts` `handedText`, `src/moments.ts:26` `handedNote` |

Two smaller facts shape the design: a `route` from a tower is excluded from `forward` and sent as free text (`runtools.ts:228`), and the generic pool offer (`src/pool/rule.ts:130` `pickOffer`) also matches by topic repos only, so a dispatched item must never fall into it.

## 2. Decisions (mechanics, settled here)

| # | Decision | Why |
|---|---|---|
| M1 | **Every handed work is a pool item before it reaches a main.** The tower offers it to one main (`for`), or opens a main that claims it. No work goes to a main as free text. | 「tower 發工作要有 api」: the pool already has directed items, claim, decline with `why`, import, lease and `boss_open_main {pool}`. |
| M2 | **The tower-side API is `forward`, widened.** `tower_reply {to, forward: <event id>}` offers the work of that event as a pool item; `boss_open_main` gains `forward: <event id>` beside `pool`. The code posts the item from the event's own text. No new tool. | The run already forwards routes this way (`routeNotice`), the text comes from the event so the run cannot paraphrase the boss, and the tool count stays at 15 run tools. |
| M3 | **The main's reply is the pool call.** Accept is `pool {action:"claim", item}`; decline is `pool {action:"return", item, why}`, which today is how an open offer is declined (`src/pool/tool.ts`, `return` on an open item). | Both exist; no new main tool and no schema change, so the main's tool budget stays (§9). |
| M4 | **One offer per item per round, then an open.** A decline, a timeout, or a main that is gone returns the item to the tower, which opens a main for it (`boss_open_main {pool}`). The code refuses a second offer in the round and any offer to a main (or its lineage) that was offered, declined, or held the item before. | 「沒有適合的 main agent，這時候 tower 應該開新的 main agent」: a decline is evidence that no live main fits. It also makes a loop between mains impossible by construction. |
| M5 | **Offer timeout N = 15 minutes**, from the offer's confirmed delivery. | Equal to `FOR_MS` (`src/pool/rule.ts:16`), the window a directed item is its main's alone, so one constant governs both. A main's turn rarely runs longer without an idle moment; the claim reminder already runs at 10 minutes. The requester waits at most 15 minutes before a new main is opening. |
| M6 | **The direct path offers only to a single covering main whose matching topic entry is narrower than a repository root** (an app folder or a deeper path). A route that only whole-repository topics cover goes to a tower run, which judges scope. | C1 is exactly the boss's case: code cannot read meaning, and a repository-root entry says nothing about scope. A narrow entry is the strongest match code can see; a wrong offer there is cheap (15 minutes at most, then an open). A run costs one wake; a misroute costs the work. The `tower-direct` log line gets `why: whole-repo` so the extra wakes are measured (tower direct §8). |
| M7 | **Dispatch opens do not count toward the one-opened-main-per-sender rule** (`src/opener.ts:316-319`). Each item opens at most once per round, and an item exists only per route call or event. | Under the rule, a sender's second unrelated request is refused while its first opened main runs, and the run falls back to the barely related main the boss wants gone. The rule's purpose (no auto-open spiral) is kept per item instead. Other opens keep the rule. |
| M8 | **At most three rounds.** A dispatched item given back (a holder's `return`, a lapsed lease) starts a new round; the third return makes the tower record a wait for the boss instead of a fourth offer or open. | Bounded like a standing item's hold after three returns (`RETURNS_HELD`). |
| M9 | **Dispatched items never enter the generic pool offer or `pool_waits`.** The tower places them; the server's look handles only their timeouts and outcomes. | `pickOffer` matches by repos (C1); letting it offer a returned dispatch item would reopen the misroute. |
| M10 | **Off switches keep 0.162.** With `pool.enabled: false`, routes and forwards work as today (text). `towerRuns.direct: false` still turns off the direct path only. | A computer without the pool has no items to dispatch. |

## 3. The dispatched item

A dispatched item is an ordinary pool item (`src/pool/rule.ts` `Item`) with one more field, written only by sb:

```ts
dispatch?: {
  v: 1;
  /** Whom the work is for: the event's sender; `tower` when that sender is a tower (the head, another workspace's tower), whose result goes back as a milestone. */
  requester: { id: string; name?: string; tower?: true };
  /** The event the item was made from: the route call's derived id (towerdirect.ts `derivedId`) or the run's event id. */
  event: string;
  /** The tower identity it was handed under (the intake's tower for the direct path). */
  tower: string;
  route?: string;
  /** Provenance of the text, written from the header and never from the run: the boss's own message to this tower, or relayed by the head (`relay=boss`, its ask id). */
  boss?: { own: true } | { relayed: string };
  offers: { to: string; at: number; round: number; by: "sb" | "run"; outcome?: "accepted" | "declined" | "timeout" | "gone" | "failed"; why?: string }[];
  opened?: { main: string; at: number; round: number };
  returned?: { at: number; round: number; why: string; told?: number };
  noted?: { offered?: number; outcome?: number };
}
```

| Item field | Value |
|---|---|
| `id` | `p_` plus the first 10 base32 characters of `sha256("dispatch:" + event)`, created with `wx`. A direct try, the run's forward after a fallback, and a retry name one item. |
| `task.subject` (`what`) | The request's first non-empty line, cut to 120 characters (`postWhat`). |
| `task.description` | sb's provenance line, the request body exactly as it came (`bodyOf(event.text)`), then `handedNote(requester)` (the result goes to the requester). For a tower requester the last line says to send the result with `call_tower` `why: milestone` instead. Provenance line: `Requested by «<name>» (session <id>)` plus `; the boss's own words to the tower (event <id>)` or `; the boss's words relayed by the head tower (ask H<n>)` when `boss` is set. |
| `task.anchor` (`check`) | The request's `check:` line when it has one; else `verdict: result sent to <requester name> (<id8>)`. |
| `task.metadata.cwd` | The route's path as a topic entry keeps it (`routeMatch().path`); with no path, the offered main's matching topic entry, else its folder; for an open, the folder the main opens in. This is the item's target, so `mayClaim` (`covers`) and the topic gate read it. |
| `posted.by` | The tower identity (`session:<tower id>`). The requester gains no pool rights over it (§11, A2). |
| `for` | `{ session: <offered main>, until: <delivery + 15 min> }` while an offer is pending; cleared at its outcome. |

Pure rules in a new `src/pool/dispatch.ts` (no IO, `tests/pure-imports.test.ts`): the id, the item from an event, `mayOffer`, the outcome transitions below, and the notice texts.

### Transitions (one table in code, an exhaustive test walks it)

| From | To | When |
|---|---|---|
| (none) | offered | `tower_reply {forward}` or the direct path posts the item and the offer is delivered (`sent`, or delivery unknown) |
| (none) | opening | `boss_open_main {forward}` posts it and claims it for the reserved id |
| offered | claimed (accepted) | the offered main, or its lineage head, claims it |
| offered | returned | the offered main returns it (declined); 15 minutes pass (timeout); the offered main is no longer live (gone) |
| offered | open, offer not counted | the delivery failed outright (not `sent`, not unknown): the run may offer again, to anyone |
| returned | opening | `boss_open_main {pool}` by the tower |
| returned | claimed (late accept) | the offered main claims before an open does; the item lock decides |
| opening | claimed | the opened main joins (existing `claim.opening`) |
| opening | returned | the open failed (`poolOpenFailed`): the run may open again |
| claimed | done | the todo completes (existing lease verdict `done`) |
| claimed | returned (new round) | the holder returns it, or its lease lapses (not imported in 30 min, dead 30 min, closed) |
| returned in round 3 | held for the boss | the third return: no offer or open is accepted; the notice asks for a boss wait |

Properties the test proves: nothing is claimable by anyone but the offered lineage while an offer is pending, and a returned item only by that lineage (late accept) or an opener's claim (`opening`), never by a `pool claim` of another main; no item has two offers in one round; no main or lineage is offered the same item twice; every pending offer ends by 15 minutes; an item is opened at most once per round; nothing passes round 3.

## 4. The dispatch API (tower side)

### `tower_reply {to, forward}` offers

`forward` keeps its car-slip meaning (the integrator door, unchanged). For every other event it may name, it now offers. `forwardEvent` (`src/server/runevents.ts:95`) widens from `call_tower` why shared/route to these **work events** the run took:

- a `call_tower` `why: route` (from a main, or from a tower: `runtools.ts:228`'s refusal goes);
- the boss's own message (an event that opens with the boss line);
- a head relay (`head=yes relay=boss:<id>`) and another tower's `tower_send`;
- a server notice that names one item: `pool_waits`, `dispatch_returned`.

Not forwardable as work: car slips (door), `waits-on` calls, milestones, shared heads-ups, capacity and other server notices, ally messages.

`tower_reply {to, forward}` on a work event:

1. Resolves `to` to one live session, as today. Refused, with the reason and the call to use instead: a main opened for a teammate's device (either end, as today); a chatter, a tower, a train, a main of kind integrator or worker ("only a coordinator or standing main takes dispatched work: open a main with boss_open_main {forward}"); a main whose topic does not cover the item's target ("its topic does not cover <path>: open a main, or widen its topic only if it asks"); a main or lineage already in `offers` or in the item's claim history; a second offer in the round; an item in its third round.
2. Posts the item (or finds it by its id), sets `for`, and sends the offer (§5) under the tower identity with a delivery id made from the event, so a repeat keeps one copy at the main.
3. Sends the requester the first note (§6) and writes a logbook `route` entry with the item id.
4. Answers the run: `Offered p_… «what» to <X> (session …) until HH:MM. sb tells <requester> where it went and who takes it; a decline or no answer comes back to you as dispatch_returned.` A run whose requester is a tower also gets `host.expect(<X>)`, so the main's milestone wakes it to relay the result (as today for a tower's route).

`message` stays a required string; with `forward` nothing of it is sent, as today.

### `boss_open_main {forward}` and `{pool}` open

- `forward: <event id>`: posts the item from that work event and opens a main that claims it under its reserved session id (the existing `pool` path, `src/pool/open.ts`). `request` becomes optional when `forward` or `pool` is given; given anyway, it is not sent.
- `pool: <item id>`: as today. For a dispatched item it is refused while an offer is pending ("offered to <X> until HH:MM; a dispatch_returned notice comes if it declines"), after an open in the round, and in round 3.
- A plain open (no `forward`, `pool`, `role`, `fork`, `adopt`, and not `duty: "standing"`) posts an item from `request` and `sender` itself, so the opened main also starts from a todo. Its provenance line says the text is the tower's.
- M7: the opener's per-sender count skips a pane whose session holds, or is opening for, a dispatched item's claim (as it skips forks today).
- The opened main's handoff names its topic, as today; the topic the run records must cover the item's target, else the open is refused before the tab exists.

### The resident tower

A pi tower (`towerRuns` off) has the `pool` tool. An item it posts with `for` is a dispatched item: requester the tower itself (it relays), the same offer, timeout and return. It opens with `boss_open_main {pool}`.

### What the run is told (the route notice)

`routeNotice` (`src/server/topicroute.ts`) lists the covering mains with their scope (C4: a new `topicScoped`, `«name»: <scope> (repos)`, scope cut to 80 characters; the brief's lead rows use it too), marks whole-repository matches `[whole repo]`, and ends with the ready calls:

- covering mains: `Offer it to the one whose scope fits: tower_reply {to: <session id>, forward: "<event id>"}. If no scope fits, open a main instead.`
- none: `No live main's topic covers it: open one with boss_open_main {forward: "<event id>", sender: "<id>", topic: {name, scope, repos: [<path>]}}.`
- the existing own-topic answer and `Widen <who>'s own topic with tower_topic instead only when it asks for that and the work belongs with it.` stay.

## 5. The main's side

### The offer

One intercom message under the tower identity, header `kind=dispatch item=<p_id> fwd-from=<requester id> reply=none` (`kind` and `item` are new `Stamp` fields in `src/header.ts`, code-written). `reply=none`, so no owed reminder; the timeout covers silence.

```
sb dispatch: pool item p_k3f9qa2bcd «Port the parser to the new AST» for «api» (session 01a2f3c4), work in skald/apps/web.
Your topic «web»: Skald web app, routes and UI. Take it only if that scope fits:
  pool {"action":"claim","item":"p_k3f9qa2bcd"}   (it lands in your todos with the request as it came, the requester, and its check)
Not your scope:
  pool {"action":"return","item":"p_k3f9qa2bcd","why":"not my scope: <one line>"}
No answer by 14:32 (15 min) returns it to the tower.

<the request body exactly as it came>
```

An older main reads the same calls in the text and its `pool` tool already does both.

### Accept

`pool {action:"claim", item}` by the offered main or its lineage head. Today that writes the claim and answers with the `todo import` call (two calls). With pi-todo-ledger's `todo:import` reply slot (shared pool §4, L3; shared-pool slice S6) the claim imports in the same call and answers `Claimed p_… as todo #12.` The todo carries the requester, the request verbatim, the boss's words with their provenance line, and the check as its anchor. Until L3 ships the two-call path stays, with the existing 10-minute reminder and 30-minute lease.

### Decline

`pool {action:"return", item, why}` on the open item, as today (`declines` with `why`). The server's next look (at most a minute) marks the offer `declined` and returns the item to the tower.

### Prompt (main.md's `{{pool}}`, rendered by `src/briefing.ts:48`)

See §9 for the sentence.

## 6. The requester's view

At most two code-written lines to the requester, both `noWake`; none when the requester is a tower (the run relays, as today).

| When | Line |
|---|---|
| Offered (direct path) | `sb: your work in <route> became pool item p_… «what», offered to <X> (session …), whose topic covers it; it answers by HH:MM. sb tells you who takes it. No tower run woke.` |
| Offered (a run's forward) | `sb: the tower offered your work as pool item p_… «what» to <X> (session …); it answers by HH:MM. sb tells you who takes it.` |
| Taken by the offered main | `sb: <X> took pool item p_… «what» as a todo; it sends you the result.` |
| Taken by an opened main | `sb: <X> declined pool item p_… «what» (<why>)` or `<X> did not answer in 15 min`, then `; the tower opened main <Y> (session …), which took it as a todo and sends you the result.` With no offer before: `sb: the tower opened main <Y> (session …) for your work, pool item p_… «what»; it took it as a todo and sends you the result.` |

The run still tells the requester when an open fails or the item is held for the boss (prompt rule, as today). The result flows as today: the main sends it to the requester (the `handedNote` line in its todo) and reports its `milestone`; an opened coordinator main is closed by the tower after its done report.

## 7. What wakes whom

| Event | Main offered | Requester | Tower run | Logbook |
|---|---|---|---|---|
| Offer sent | woken (intercom) | line 1, no wake | no (the run that forwarded is already up) | `route` with item |
| Accepted (claim) | – | line 2, no wake | no; a tower requester is woken by the main's milestone (`expect`) | `dispatch accepted` |
| Declined | – | nothing yet | `dispatch_returned` wakes it | `dispatch declined` |
| 15 min, no answer | – | nothing yet | `dispatch_returned` wakes it | `dispatch timeout` |
| Offered main gone | – | nothing yet | `dispatch_returned` wakes it | `dispatch gone` |
| Opened main claims | – | line 2, no wake | no | `dispatch opened` |
| Holder returns, lease lapses | – | nothing | `dispatch_returned` (new round) wakes it | `dispatch returned` |
| Round 3 return | – | nothing | `dispatch_returned` asking for a boss wait | `dispatch held` |

The server's minute look (`src/server/poolwatch.ts` `tick`, beside the lease) decides each outcome from the item file and the broker's live list; the notices are keyed in `pool/_sent.json` (`dispatch:<id>#<round>:<outcome>`), so a restart repeats none. `dispatch_returned` goes to the item's `dispatch.tower` workspace (`tellTower`, the head when it has none):

```
dispatch_returned: p_k3f9qa2bcd «Port the parser…» for «api» (01a2f3c4): web (01a2aa11) declined it (not my scope: parser lives in skald/packages/ast). It is never offered again this round. Open a main for it: boss_open_main {"pool":"p_k3f9qa2bcd","sender":"01a2f3c4","topic":{"name":"…","scope":"…","repos":["/Users/…/skald/apps/web"]}}; nobody here: pool_unplaceable {"item":"p_k3f9qa2bcd","why":"…"}.
```

## 8. Interplay

- **Car slips and trains:** unchanged. `forward` on a slip event is the integrator door; trains open with `role: "train"`.
- **Ally runs and mains opened for a teammate's device:** outside dispatch. An ally run takes no pool action (review R2-F008); such a main is never offered work and its route calls fall to the run as today (`peer` fallback), which answers with `ally_escalate` or `boss_open_main` with a peer sender.
- **Head-relayed boss instructions (`relay=boss`):** the run forwards the relay event; the item's provenance says relayed with the ask id; the run tells the head once when it offers or opens, and once when it lands or blocks (unchanged prompt rule). The requester is the head, a tower, so no requester lines go to it.
- **A tower's own route:** now an item too (C5); its result returns as the main's milestone, which wakes the run that forwarded it (`expect`), and the run relays it as before.
- **The one-opened-main-per-sender rule:** kept for every open but a dispatched item's (M7).
- **Opened mains closing:** unchanged. The tower closes a coordinator main it opened after its done report; a dispatched item's done follows its todo's completion.
- **Topic gate:** an accepted todo targets a path its main's topic covers (the forward refuses otherwise), so the gate never refuses an accepted item. An opened main's topic is the run's and must cover the item.
- **Shared pool and work store:** dispatched items are pool items and follow the shared pool's waits and time blocks. When the work store lands (its phase 2), `dispatch` belongs to the sb sidecar (offers and declines are sidecar facts, work store §1) and the record keeps the text; nothing here changes the store schema.
- **Owed replies:** the offer is `reply=none`. The text forward of 0.162 (`fwd-from`, `reply=expected`) goes, so its owed item goes too; the todo's check is the reminder.

## 9. Prompts, tool texts and docs (exact sentences)

Word and character budgets are re-measured in slice D6 (`tests/prompts.test.ts` `BUDGETS`/`ON_BUDGETS`, `tests/tools-budget.test.ts`). The main's tools change by `CALL_TOWER_DESCRIPTION` only (a few characters, measured); the run's tool count stays 15.

### `prompts/tower-run.md`

Line 5, replace from "Route work to the main agent whose topic covers it" through "a main narrows its own." with:

> Hand work only as a pool item: `tower_reply {to, forward: <its event id>}` offers it to one main, and `boss_open_main {forward: <event id>}` (or `pool: <item>`) opens a main that takes it; the code posts the event's own text with its sender and the boss's words, so never retype work into `message`. Offer it only to a main whose topic's scope, not only its repos, fits the work (your brief or `board_read {level:"query",topic}`); a `route` call reaches you when sb offered it to no main (none, several, or only whole-repository topics cover it) or its offer failed, and sb's note says which. When no main's scope fits, open one at once without asking the boss, with the `topic` you record for it, and tell the sender if it fails. An item is offered once: answer a `dispatch_returned` notice with the boss_open_main call it gives, never with another offer; when it asks for a boss wait, record one. Confirm or reword a topic when you route; widen one only when its own main asks (above), never to fit work to it; a main narrows its own.

Line 9 (`pool_waits`), replace "have that main claim it (`tower_reply` with the notice's claim call)" with:

> offer it to the main whose scope fits (`tower_reply {to, forward: <the notice's event id>}`)

### `prompts/tower.md`

Line 5, replace from "Route work to the main whose topic covers it" through "when routing new work." with:

> Hand work as a pool item: `pool post` with `for` the one main whose topic's scope, not only its repos, fits (`board_read {level:"query",topic}` or tower_list), the request and the boss's decisions verbatim; none fits: open a main with boss_open_main without asking the boss, once, passing the request, the boss's decisions verbatim, the sender, and its `topic`, and tell the sender on failure. Confirm a topic when routing; widen one only at its main's request.

Line 13, replace "`pool post` (`for` the covering main)" with "`pool post` (`for` the main whose scope fits; a decline or 15 minutes returns it)".

### `prompts/main.md` (its `{{pool}}` in `src/briefing.ts:48`) and line 11

`{{pool}}` becomes (the string in `briefing.ts`, leading space kept):

```text
 `todo move` to `pool`; `pool post` with `for` or `device`; claim offers, or return them with why. A tower's `kind=dispatch` offer: claim it only if your topic's scope fits, else return it with why (not my scope: ...).
```

Line 11, "outside: `call_tower` `why: route`." becomes "outside: `call_tower` `why: route`, the work with a `check:` line."

### `prompts/planning.md` §5

After "Send outside work with `call_tower` `why: route`." add: "Whoever takes it gets it as a todo with your words and its `check:` line. A tower's dispatch offer is work for this plan only if your topic's scope fits: claim it, else return it with why." (`planhint.ts` sends §5 on an insert; `tests/plan-hint.test.ts` reads it.)

### `src/moments.ts`

- `CALL_TOWER_DESCRIPTION`: "route hands off work outside your topic to the main covering it (route: repo path; go on with yours)" becomes "route hands off work outside your topic as a pool item (route: repo path; a check: line; go on with yours)".
- `ROUTE_NOTE` becomes: "sb offers it as a pool item to one main whose topic fits, or the tower opens a main for it; sb tells you who took it. Go on with your own topic."
- `handedNote` stays (it ends the item's description).

### `src/tools.ts`

- `FORWARD_DESCRIPTION` becomes: "Tower run only: the ID from [event id: <id>] on an event's first line. A car slip (why=shared) goes to the integrator as it came, stamped with its sender. Other work (tower_reply only: a route call, the boss's message, a head relay, a tower's send, a pool_waits or dispatch_returned notice) becomes a pool item offered to to: it claims it as a todo with the sender, the words as they came and the check, or declines it and it comes back to you."
- `boss_open_main` gains `forward: Type.Optional(Type.String({ description: "Tower run: the [event id: <id>] of a work event (as tower_reply forward). The code posts its text as a pool item and the new main takes it first; request is then not needed." }))`, and `pool`'s description adds "or a dispatch_returned notice".

### `src/server/topicroute.ts`, `towerdirect.ts`, `src/pool/rule.ts`

The notice texts of §4 ("What the run is told") and §6 replace "Hand the work to one with tower_reply …", "No live main's topic covers it: open one with boss_open_main (the request verbatim, …)" and "sb: handed your work in … No tower run woke." `waitsText` (`rule.ts:183`) replaces "Have the main that should take it claim it (pool {…claim…})" with "Offer it to the main whose scope fits (tower_reply {to, forward: <this notice's event id>})".

### `docs/how-it-works.md` and its zh-TW twin (same lines, twin commit moved)

- **Opening a main** (line 969), after the first sentence add: "Since 0.163.0 every work a tower hands on is a pool item: it offers the item to one main with `tower_reply` `forward`, or opens a main that claims it ([Dispatch](#dispatch))."
- New subsection `#### Dispatch` after the numbered list of Opening a main: §3 (the item), §4 (forward and open), §5 (offer, accept, decline), the 15-minute timeout, one offer per round, three rounds, and §6 in prose. New anchor only; existing anchors unchanged.
- **The route** (line 1005): replace "sb sends it the sender's full request under the tower identity as a `tower_reply` stamped `fwd-from=<sender>` and `reply=expected`, with one line saying to send the result to that sender," with "and that main's matching topic entry is an app folder or deeper (a whole-repository topic goes to a run, which judges scope), sb posts the request as a pool item and offers it to that main (`kind=dispatch`), which claims it as a todo or returns it with why," and replace "so the run can hand the work on with `tower_reply` `forward` (the event's id), which sends the request as it came under the same stamp and the same delivery id as a hand-off sb tried first, so that main keeps one copy. If none covers it, the run opens a main with `boss_open_main` and a `topic`." with "with their scopes, so the run offers the item to the one whose scope fits with `tower_reply` `forward` (the event's id); if none fits, it opens a main with `boss_open_main` `forward` and a `topic`, without widening another main's topic."
- **The work pool, Offers** (line 828): add "A dispatched item (one a tower handed on) is never offered by this look and raises no `pool_waits`: its offer, timeout and return are the tower's ([Dispatch](#dispatch))."
- **When a main calls the tower**, the `route` row (line 3880): "sb hands the work to the one live main whose topic covers it (0.135.0); otherwise a tower run wakes at once with sb's notice naming the mains that cover it, and hands the work there or opens a main for it." becomes "sb offers it as a pool item to the one live main whose app-level topic covers it; otherwise a tower run wakes with the covering mains and their scopes, offers it to the one that fits, or opens a main for it. The main that takes it gets a todo."

### Site reference and guides (both languages)

- `site/src/content/docs/reference/commands.md` and `zh-tw/reference/commands.md`: `call_tower` ("hands work outside the main's topic to the main whose topic covers it (sb does that itself when exactly one live main's does; else the tower places it or opens a main)" becomes "hands work outside the main's topic to the tower as a pool item: sb offers it to the one main whose app-level topic covers it, else the tower offers it to the main whose scope fits or opens one; the main that takes it gets a todo"); `tower_reply` (`forward` clause per `FORWARD_DESCRIPTION`); `boss_open_main` (`forward`, and dispatch opens outside the per-sender limit); `pool` (`return` declines a tower's dispatch offer, which then goes back to the tower).
- `site/src/content/docs/guide/work-pool.md` and its twin: a "Work from the tower" section with the offer text, accept, decline, 15 minutes, and the requester's lines.
- `docs/releases/0.163.0.md`, both languages.

## 10. Slices

Every slice is red-test-first, keeps each file under 1,100 lines (largest touched: `src/server/runtools.ts` 782, `src/opener.ts` 388), raises `tests/imports.test.ts`'s "rest of src" figure by the measured lines of new files, and its anchor includes `npm run check:fast`. Tests use `sw.ctx()`/`sw.server()` and `tests/fake-clock.ts`. One fresh-context review per slice.

| # | Slice | Depends on | Files | Red tests (and literals to update) | Anchor |
|---|---|---|---|---|---|
| D1 | **Scope in the run's view.** `topicScoped` in the route notice and the brief's lead rows; `routeMatch` reports per covering main whether its matching entry is narrower than a repository root (`narrow`). | none | `src/topic.ts`, `src/server/topicroute.ts`, `src/server/towerbrief.ts` | `tests/topic-route.test.ts`: the notice shows each main's scope and `[whole repo]`; `tests/topic.test.ts`: `narrow` for an app entry, not for a root or bare name. Update literals in `tests/topic-route.test.ts`, `tests/route-body.test.ts`, `tests/tower-direct-route.test.ts` that match the old topic line. | `npm run test:one -- tests/topic-route.test.ts tests/topic.test.ts tests/route-body.test.ts && npm run check:fast` |
| D2 | **The pure model and today's reach (A1).** `src/pool/dispatch.ts` (§3: id, item from event, `mayOffer`, transitions, texts); `rule.ts`: `pickOffer` and `waitsWhy` skip dispatched items, `claimable` limits a pending or returned offer to its lineage and an opener's claim, `mayClaim` refuses rounds past 3; `pool list`, `board_read`'s pool rows and peer headlines (count included) leave dispatched items out for every session but the towers, the offered main and the holder. | none | `src/pool/dispatch.ts`, `src/pool/rule.ts`, `src/pool/list.ts`, `src/boardread.ts`, `src/link/poolheadlines.ts` | `tests/dispatch-rule.test.ts`: the exhaustive walk of §3's table and its six properties; the id is stable per event; check from a `check:` line, else the verdict; provenance from the header only. `tests/poolrule.test.ts`: a dispatched item is never in `pickOffer` and never `waitsWhy`. `tests/boardread-pool.test.ts`: another main does not see it, the offered main does. `tests/link-pool-list.test.ts`: a `dispatch` peer gets neither its headline nor its count. | `npm run test:one -- tests/dispatch-rule.test.ts tests/poolrule.test.ts tests/boardread-pool.test.ts tests/link-pool-list.test.ts tests/pure-imports.test.ts && npm run check:fast` |
| D3 | **Offers and outcomes in the server.** `src/server/dispatch.ts`: post-and-offer (header `kind=dispatch item=`, delivery id from the event), requester lines, logbook entries; `poolwatch.ts` `tick`: decline, 15-minute timeout, gone, accept, open-claim, holder return and lease lapse, round 3, `dispatch_returned` keyed in `_sent.json`. | D2 | `src/server/dispatch.ts`, `src/server/poolwatch.ts`, `src/header.ts`, `src/server/logbook.ts` | `tests/dispatch-watch.test.ts` (fake clock): an offer unanswered at 14:59 stays, at 15:00 returns once; a decline returns within one look; a closed main returns at once; an accept sends the requester one line and wakes no run; an opened main's claim sends the combined line; a restart repeats nothing; round 3 asks for a boss wait. `tests/poolwatch.test.ts` green. | `npm run test:one -- tests/dispatch-watch.test.ts tests/poolwatch.test.ts && npm run check:fast` |
| D4 | **The tower-side API.** `forwardEvent` widened to work events; `tower_reply {forward}` offers (§4 refusals); `boss_open_main {forward}`, plain opens pool-backed, refusals while offered, after an open and in round 3; M7 in the opener; the resident tower's `pool post {for}` is a dispatch; `FORWARD_DESCRIPTION` and `boss_open_main`'s schema. | D3 | `src/server/runevents.ts`, `src/server/runtools.ts`, `src/opener.ts`, `src/pool/open.ts`, `src/pool/tool.ts`, `src/tools.ts` | `tests/dispatch-run.test.ts` (through `tower-world.ts`): a run forwards a route and the main gets `kind=dispatch` with the body verbatim; a forward of the boss's message carries the boss provenance line; a second offer, an offer to a decliner, to an integrator, or to a main whose topic misses the path is refused with its reason; `boss_open_main {forward}` opens a main whose first todo is the item; a requester with an opened main still gets a dispatch open. `tests/integrator-run-open.test.ts` ("a sender gets one at a time") stays green for plain opens with `pool.enabled: false`. Update `tests/train-coordinator.test.ts` ("is no call_tower event"). `tests/delivery-paths.test.ts` green (`SEND_ARGS` unchanged). | `npm run test:one -- tests/dispatch-run.test.ts tests/integrator-run-open.test.ts tests/train-coordinator.test.ts tests/delivery-paths.test.ts && npm run check:fast` |
| D5 | **The direct path offers.** `directRoute`: a single covering main with a narrow entry gets the offer (D3's function) instead of the text hand-off; a whole-repository match falls back with `why: whole-repo`; texts of §6. | D1, D3 | `src/server/towerdirect.ts`, `src/server/topicroute.ts` | `tests/tower-direct-route.test.ts`: an app-topic main gets an offer and the sender line 1, no run wakes; a whole-repo-only match wakes a run with `[whole repo]`; a failed delivery wakes a run and does not count as the offer. Literals to update there: "handed your work in", "handed to you because your topic covers", "whose topic covers it; it sends you the result", "Hand the work to one with tower_reply", "hand its work to the one main that takes it"; and in `tests/tower-direct.test.ts` "No tower run woke". | `npm run test:one -- tests/tower-direct-route.test.ts tests/tower-direct.test.ts tests/route-body.test.ts && npm run check:fast` |
| D6 | **Prompts, tool texts and docs** (§9), the release notes, budgets re-measured. | D4, D5 | `prompts/tower-run.md`, `prompts/tower.md`, `prompts/main.md`, `prompts/planning.md`, `src/briefing.ts`, `src/moments.ts`, `src/pool/rule.ts` (`waitsText`), `docs/how-it-works.md` and twin, site reference and guide pages and twins, `docs/releases/0.163.0.md` | `tests/prompts.test.ts`: tower-run.md and tower.md no longer say "widen a topic when routing new work" and say "never to fit work to it"; main.md renders the `kind=dispatch` clause only with the pool on; budgets at measured values. `tests/tools-budget.test.ts` at the measured cap. Update `tests/just-in-time.test.ts`, `tests/boss-questions.test.ts` (`CALL_TOWER_DESCRIPTION`), `tests/poolrule.test.ts` and `tests/poolwatch.test.ts` (`pool_waits:` text), `tests/plan-hint.test.ts`. | `npm run test:one -- tests/prompts.test.ts tests/tools-budget.test.ts tests/just-in-time.test.ts tests/boss-questions.test.ts tests/poolrule.test.ts tests/poolwatch.test.ts tests/plan-hint.test.ts tests/twin.test.ts && npm run check:fast && npm --prefix site run check` |
| D7 | **One-call accept.** Shared-pool slice S6 as written there: the claim imports through `todo:import`. | pi-todo-ledger L3 (anchorloop main 01a25f44) | `src/pool/tool.ts` | `tests/pool-claim-import.test.ts` (shared pool S6), plus: a dispatch claim yields `todo #n` whose anchor is the item's check. | `npm run test:one -- tests/pool-claim-import.test.ts && npm run check:fast` |

Order: D1 and D2 in parallel worktrees; D3 after D2; D4 and D5 in parallel after D3 (D5 also after D1; they touch different files); D6 after D4 and D5, in the same release; D7 when L3 ships. D1–D6 ship together as 0.163.0, since D4 without D6's prompts would leave runs following the 0.162 sentences.

## 11. Who may see or change what (for the boss)

These change who sees or changes the routed work. The slices build today's behaviour (the left column) until the boss decides.

| # | Question | Today | Recommendation |
|---|---|---|---|
| A1 | Who sees a dispatched item's text? As a pool item it would by default appear in every local main's `board_read` and `pool list`, in `dispatch`-trusted peers' headlines (shared pool D1), and later in ttt's local board through the work store. | Only the target main, the tower's logbook and the boss see a routed request. | **Keep today's reach:** a dispatched item is listed only to the towers, the offered main and its holder, and the boss's GUI; never in peer headlines or ttt's view. Built this way in D2 and D4. |
| A2 | May the requester withdraw its own request (drop the item) while nobody has claimed it? | No: once routed, only the main that has it or the tower can stop it. | **Allow it while unclaimed** (`pool drop` by the requester's lineage), and tell the offered main. The requester owns the request; today it can only send a message asking the main to stop. Not built until the boss says yes. |

## Risks

- **More tower wakes.** Whole-repository topics are the default (`boss_open_main` records the folder it opens in), so many routes that went direct now wake a run (M6). `tower-direct` logs `why: whole-repo`; if the count is high, a later change can let the run record app-level topics when it opens mains.
- **A run can still pick a barely related main among several covering ones.** The scope in its view (D1), the prompt, and the main's decline (M3) reduce it; a decline costs one open, never a loop (M4).
- **Two-call accept until L3.** The todo lands one call later; the claim reminder and lease stay as today.
- **Mixed versions.** A main on 0.162 reads the offer's text and has `claim` and `return`; a run on 0.162 prompts with a 0.163 server would try free text, which the server still delivers (it cannot tell work from a notice). D1–D6 ship together.

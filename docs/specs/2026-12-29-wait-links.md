# A wait on other work is a link

The boss, 2026-12-29: 「他們有沒有用我們的接力排班？怎麼好像都是排時間？」, and on repairing the present waits by hand: 「這未來要怎麼處理？」.
A wait written in words, with a guessed time, wakes nobody when the other side finishes.
The tool now sees to it at every write, without a reminder to agents.

## 1. At the write

The ledger guard `sb-wait-links` (`src/pool/linkguard.ts`) already sees only what a call writes, so the rule lives there and needs no change in pi-todo-ledger.
`src/pool/waitnames.ts` turns the words into links; `docs/how-it-works.md`, "Waiting on board links", lists what counts.

- **Known and open.** Real waits also mention merge commits, closed tickets, folder names and their own page. A name counts only when sb knows the thing and it has not ended.
- **A release needs a receipt.** `release:` ends only when a main records the release with `pool done`. Offering that link for an app and environment nobody ever recorded would replace a guessed time with a wait that never ends, so those words pass.
- **No link for a local answer.** `wait:` links belong to questions sent to another device. For a main on this computer `call_peer` with `ask` is enough: its answer names the todo to follow. Nothing new was built.
- **The way out** is part of the words (`only named: <why>`), so it is recorded where the wait is read and ends with it. A field beside the words would outlive them.
- **Only mentioned.** On 2026-12-29 the rule refused 48 of 216 real waits in words. Read by hand, 38 did wait for the named work, 8 only mentioned it, and 2 named a ticket as the topic. Names that the words set aside, and names in a later step that does not begin with one, are cut (`waitedWords`), which leaves 47 refused and 9 false, and takes two wrong links out of other refusals.
  Three wider rules were tried on the list and rejected, since each let real waits through: names in brackets ("sb release (01a2a126)", four real ones), names after "to" or 「給」 ("the slip went to 01a2a9cb"), and only the first clause 「等 X」 ("等老闆決定；01a29cc3 上線"). A false refusal costs one more call; a real wait that passes sleeps until its date.
- **No loop.** The same words are refused twice in a session, then pass. The count and the tidy notice still name them.

## 2. A link and a date

The server already sent a notice at both. When the link landed first, the notice did not say that the todo was free, and a session that settles its own car links stayed silent until the date.
Both now say so. Pool items keep both conditions (a date there can belong to an approval).

## 3. The other side

The owner sees who waits in its next `todo` result (`src/pool/waitedby.ts`), once for each waiter.
A capacity file lists 64 closures and goes when its main quits; after a handover the finished todos stay in the old list.
So what became of a `todo:` target has one answer for every reader, `became` in `src/server/waitresolve.ts`: the cars that carry it, its pool item, and the lists themselves (`src/server/todoseek.ts`). A finished copy settles it, unless a later main of the same line has it open again. `gone` in a capacity file is a hint only: the list says whether the todo was completed before it was cleared away, and the pool whether the deleted copy went back. An older sb writes no `gone`, and a copy given back closes only its number, so a closure without it is checked against the list too.

A main's session file can be 2 GB, more than one string holds. Every list is read from the end of its file in blocks of 1 MB (`src/todo/readback.ts`), and the server answers others between two blocks. On the 136 lists of 2026-12-29 the largest file held the server for 20 ms at a time, and no block of any file took more than 17 ms of its own work.

The case that showed it: a todo its predecessor had completed kept a successor waiting for a week, in silence.

## 4. The number

`named` in a main's capacity file, `wordWaits` in `board_read`. Zero means the rule holds.

## 5. When a wait can no longer be met

The rule: the holder is told once, with the reason and what is possible (another link, or take the work if nobody does it).
Such a wait never counts as reached and never opens work by itself.
"Not known now" (a busy store, a file that does not read, a link two things share) is not "cannot be met": nothing is said, or that the link is ambiguous.

| Link | How it ends without success | What sb concludes | Told, and when |
|---|---|---|---|
| `todo:` | deleted, never completed | `dropped`: deleted, not done | the waiter, at the next look (one minute) |
| `todo:` | completed, then deleted to clear the list | reached | as any landing |
| `todo:` | completed in the list of a main that quit, handed over or is parked | reached, from the list itself | as any landing |
| `todo:` | handed over to a car that came back, its main gone | `returned` | the waiter, at the next look |
| `todo:` | open on the list of a closed main | cannot end | the waiter, after 1 hour |
| `todo:` | the copy of a pool item, given back | as its item: open, reached when done, not done when dropped | as the item |
| `todo:` | moved to the pool, and the item was dropped | `dropped`: not done | the waiter, at the next look |
| `todo:` | moved away, and nothing here has it since | would not be told | the waiter, after 24 hours |
| `todo:` | on no list, and every list was read | cannot end | the waiter, after 1 hour |
| `todo:` | on no list, and one list did not read | not known now | nobody |
| `car:` | returned or dropped | `returned`, `dropped` | the waiter, at the next look |
| `car:` | never sent here, and every folder was read | may still come; nothing here would tell | the waiter, after 24 hours |
| `train:` | ended and landed nothing | `dropped` | the waiter, at the next look |
| `train:` | ended without the one car the waiter needs | reached: a train link stands for the train | the waiter; `car:` is the link for one car |
| `train:` | no such code here | may still come; nothing here would tell | the waiter, after 24 hours |
| `ticket:` | canceled, or closed as a duplicate | `dropped`: not done | the waiter, at the next look |
| `ticket:` | no record on this computer | may still come; nothing here would tell | the waiter, after 24 hours |
| `release:` | skipped, a later version went out | reached: a later release of the same app and environment carries it | as any landing |
| `release:` | app and environment never recorded | may still come; nothing here would tell | the waiter, after 24 hours |
| `item:` | dropped | `dropped`: not done | the waiter, at the next look |
| `item:` | in no pool here | may still come; nothing here would tell | the waiter, after 24 hours |
| `wait:` | withdrawn or expired | as before (`linkwaits.ts`) | the waiter |
| `monitor:` | timed out, stopped or lost | pi-todo-monitor's own notice | its session, at once |
| `loop:` | expired or deleted | over | its session, in the notice about todos to settle |
| any | the owner handed over | the reminder follows to the successor | the successor |
| any | the owner is parked | it is not reminded ([section 7](#7-a-main-that-sb-put-away)) | nobody |
| any | the owner is closed or gone, or parked and could not be reopened | the reminder goes to the tower | the tower, from 15 minutes on |

The delays leave time for what is only on its way: a slip not yet sent, a list between two sessions.
The clock starts at the first look that finds nothing, goes on over a handover, also through looks at which no main has the wait, and starts anew when the target turns up. A target that is missed again after that is told again.

**After the third reminder** (15 minutes, then daily): 24 hours later one notice to the waiter and, at the next look, one to its project's lead, or to the tower when there is none.
Without a known owner nobody can be reminded, so both come when the wait is three days and 15 minutes old. Work put off to a date has a holder, and nothing is said.

**One message.** A wake rereads the whole conversation, so one look sends a main one message with a line for each wait (`src/server/waitbox.ts`). Every line keeps its own receipt.

**Told to the predecessor alone.** The word that ends a wait is told once to the line of mains. If the wait still stands a day later in a successor that did not hear it, it is told once more.

### What each notice says, and what a reader could wrongly do

| Notice | Says | Wrong step it could cause | So the text |
|---|---|---|---|
| landed, all links | reached; clear waitsOn and take it | none for typed links | names the todo |
| landed, read out of prose | its words name this | go on though the words name more | "if that is all it waits for" |
| landed, some links | n of m reached | go on with m - n open | gives the count, no order |
| landed before the date | clear both | leave the date, and stay blocked | names both fields |
| dropped, returned, deleted | not done; stays blocked | go on as if done, or redo what somebody else redoes | wait on what replaces it; take it only if nobody does it |
| ambiguous | two things share the link | clear the wait | says which link to use |
| time reached | the date passed | take the date for the event | links open: look where they stand; no link: "if it waits for anything besides this date", look there first; a guess from prose: "if that is all it waits for" |
| cannot end | nothing here can end it, and why | give up needed work | another link, or take it if nobody does it; no word of deletion |
| no record here | would not be told so far; may still come | drop a wait that would end | says it may come, and to look where the work is done |
| after the reminders | reminded three times, or no holder found and where sb looked | think nobody has it, and start it twice | says a person or another computer may have it |
| the same, to a lead or tower | whose wait, since when | order the waiter to go on | find who has it, or have the wait changed |
| reminder to an owner | work waits on this link | answer, or close it early | nothing to answer; the waiter hears when it ends |
| ticket progress | a car landed, the ticket is open | take the ticket for closed | says it is still open |
| approval | still waiting; the item stays blocked | take the date for a yes | says it stays blocked |
| circle, to the one that cuts | you cut it, at which todo and link | clear a wait that is needed | change it; clear only if the work can go on without it |
| circle, to the others | who cuts | cut as well | "Leave your wait as it is" |
| circle of parked mains, to the tower | who has to be woken | wake them all | names one main and one todo |
| who waits for you | which todos wait for yours | hurry it or answer | facts only |
| refused words | the link to use | take the first link though none fits | how to ask, and the way out |
| refused circle | the whole circle | write it in words instead | wait outside the circle, or have another wait cut |
| todos to settle | old waits in words, loops that are over | set a link that does not fit | the way out stands beside it |

## 6. Circles

A todo needs everything it waits for, so one link in a circle holds it, whatever its other links do.
The graph (`src/pool/waitcircle.ts`) has the open todos of every main's capacity file, those of the mains sb put away (from their lists), and the open pool items. Its edges are `waitsOn` links and `blockedBy`; a claimed item leads to its holder's todo.

- **At the write** the ledger guard refuses what closes a circle and names it. Only an edge that the call adds is judged, so a circle can be taken apart link by link.
- **At the look**, once a minute, the server finds circles from two writes at once, or from before this rule. Each main in one is told once; a handover does not make it a new circle, and a successor hears of it a day later if it still stands.
- **Who cuts**: of the mains that are awake, the one whose wait was set last, since that wait closed the circle; a pool item's wait is its poster's, and sleeps with it; of two set together, the later key. All are told the same name, so neither do both wait for the other nor both cut.
- **A date** beside a link in the circle loosens it then. The notice says so and is sent all the same.
- **Cars.** A car on its way lands whether or not its todo is open, so it is no edge. A car that came back needs its todo again and is one.
- **Parked mains** are told nothing, since nothing wakes them for it. When all in a circle are parked, the tower is told which one to wake.
- **Its own ticket.** A todo claimed for a ticket may wait until the tracker closes that ticket. The tracker does that, not the todo, so it is no circle.
- **Resource lines are outside the graph.** The holder of a turn taken with `turn start` can wait on a todo whose main waits in the same line, and sb does not see that as a circle. It does not stay silent: the holder is asked at its cap, and the tower is told five minutes later (`src/server/linewatch.ts`). `turn run` ends with its command.

## 7. A main that sb put away

Two parts of the server look at the waits of a [parked main](2026-12-26-wait-parking.md): the sweep that reopens it (`src/server/parkwatch.ts`) and the look at waits (`src/server/waitwatch.ts`).
Only the sweep speaks to it, and its first message names every end once, with what to do. `Parked.ends` keeps which ends that were, so the look does not say them again to the reopened main.

| What happens while it is parked | Who hears it |
|---|---|
| A link lands, drops, returns or becomes ambiguous; its date is reached | the main, by one wake that names all links that ended so far |
| Nothing here can end the wait (after 1 or 24 hours, section 5) | the main, by one wake with that reason; its row stands outside the fold until the tab is open |
| It heard that before it was parked, and kept the wait | nobody: it is not woken for the same word |
| A pool item it posted can go no further | the main, by one wake |
| A pool item it posted can go on, a ticket makes progress, an approval is late | not the main: nothing it must do now. It hears the first once it is open; the lead hears the last |
| It is in a circle | the main that is awake and cuts; the tower when all are parked |
| The owner it waits for had three reminders | the lead, or the tower without one. The main could only ask that owner once more, so it is not woken |
| Its reopening failed | the tower, as before; no wait of it is told until it is open |

**A parked owner is not reminded** of a todo others wait for, nor is the tower in its place, and the waiter is not told that nobody answers.
Every open todo of a parked main waits for something itself, so woken by a reminder it could only park again, once a day, and each wake rereads the whole conversation.
What it waits for opens it: its own link, its date (30 days at most) or a message. The work it waits for keeps its own owner, who is reminded.
A reminder is due again once it is open. An owner that could not be reopened will not come by itself, so there the tower is reminded.

When each wait was set goes along in the park record and comes back with the session, so neither the reminders nor the delays of section 5 start anew.
A main refused parking for a wait in words gets the same link the todo tool offers.

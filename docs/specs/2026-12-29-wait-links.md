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
- **No loop.** The same words are refused twice in a session, then pass. The count and the tidy notice still name them.

## 2. A link and a date

The server already sent a notice at both. When the link landed first, the notice did not say that the todo was free, and a session that settles its own car links stayed silent until the date.
Both now say so. Pool items keep both conditions (a date there can belong to an approval).

## 3. The other side

The owner sees who waits in its next `todo` result (`src/pool/waitedby.ts`), once for each waiter.
A capacity file lists 64 closures and goes when its main quits; after a handover the finished todos stay in the old list.
So an unknown `todo:` target is looked up in the lists themselves (`src/server/todoseek.ts`). A finished copy settles it, unless a later main of the same line has it open again.

The case that showed it: a todo its predecessor had completed kept a successor waiting for a week, in silence.

## 4. The number

`named` in a main's capacity file, `wordWaits` in `board_read`. Zero means the rule holds.

## 5. When a wait can no longer be met

The rule: the holder is told once, with the reason and what is possible (another link, take the work, delete the todo).
Such a wait never counts as reached and never opens work by itself.
"Not known now" (a busy store, a file that does not read, a link two things share) is not "cannot be met": nothing is said, or that the link is ambiguous.

| Link | How it ends without success | What sb concludes | Told, and when |
|---|---|---|---|
| `todo:` | deleted, never completed | `dropped`: deleted, not done | the waiter, at the next look (one minute) |
| `todo:` | completed, then deleted to clear the list | reached | as any landing |
| `todo:` | completed in the list of a main that quit, handed over or is parked | reached, from the list itself | as any landing |
| `todo:` | handed over to a car that came back, its main gone | `returned` | the waiter, at the next look |
| `todo:` | open on the list of a closed main | cannot end | the waiter, after 1 hour |
| `todo:` | on no list, and every list was read | cannot end | the waiter, after 1 hour |
| `todo:` | on no list, and one list did not read | not known now | nobody |
| `car:` | returned or dropped | `returned`, `dropped` | the waiter, at the next look |
| `car:` | never sent here, and every folder was read | cannot end | the waiter, after 24 hours |
| `train:` | ended and landed nothing | `dropped` | the waiter, at the next look |
| `train:` | ended without the one car the waiter needs | reached: a train link stands for the train | the waiter; `car:` is the link for one car |
| `train:` | no such code here | cannot end | the waiter, after 24 hours |
| `ticket:` | canceled, or closed as a duplicate | `dropped`: not done | the waiter, at the next look |
| `ticket:` | no record on this computer | cannot be seen here | the waiter, after 24 hours |
| `release:` | skipped, a later version went out | reached: a later release of the same app and environment carries it | as any landing |
| `release:` | app and environment never recorded | cannot end | the waiter, after 24 hours |
| `item:` | dropped | `dropped`: not done | the waiter, at the next look |
| `item:` | in no pool here | cannot end | the waiter, after 24 hours |
| `wait:` | withdrawn or expired | as before (`linkwaits.ts`) | the waiter |
| `monitor:` | timed out, stopped or lost | pi-todo-monitor's own notice | its session, at once |
| `loop:` | expired or deleted | over | its session, in the notice about todos to settle |
| any | the owner handed over | the reminder follows to the successor | the successor |
| any | the owner is parked, closed or gone | the reminder goes to the tower | the tower, from 15 minutes on |

The delays leave time for what is only on its way: a slip not yet sent, a list between two sessions.
The clock starts at the first look that finds nothing and starts anew when the target turns up.

**After the third reminder** (15 minutes, then daily): 24 hours later one notice to the waiter and one to its project's lead, or to the tower when there is none.
Without a known owner nobody can be reminded, so both come when the wait is three days and 15 minutes old.

## 6. Circles

A todo needs everything it waits for, so one link in a circle holds it, whatever its other links do.
The graph (`src/pool/waitcircle.ts`) has the open todos of every main's capacity file and the open pool items. Its edges are `waitsOn` links and `blockedBy`; a claimed item leads to its holder's todo.

- **At the write** the ledger guard refuses what closes a circle and names it. Only what the call wrote is judged.
- **At the look**, once a minute, the server finds circles from two writes at once, or from before this rule. Each main in one is told once.
- **Who cuts**: the main whose wait was set last, since that wait closed the circle; of two set together, the later key. All are told the same name, so neither do both wait for the other nor both cut.
- **A date** beside a link in the circle loosens it then. The notice says so and is sent all the same.
- **Cars.** A car on its way lands whether or not its todo is open, so it is no edge. A car that came back needs its todo again and is one.
- **Resource lines are outside the graph.** The holder of a turn taken with `turn start` can wait on a todo whose main waits in the same line, and sb does not see that as a circle. It does not stay silent: the holder is asked at its cap, and the tower is told five minutes later (`src/server/linewatch.ts`). `turn run` ends with its command.

# A handed-over car leaves its sender's list, and a finished train leaves the board

Status: approved in direction by the boss, 2026-12-23. Built 2026-12-24 in sb and in pi-todo-ledger ("Hand a todo over"); one seam text in pi-anchorloop is open. [As built](#as-built) says where the building changed the plan.

> 如果整合者要一直回查，那就有問題，應該要和 todo 一起整理好，todo 結束後，車開走，就要歸檔。todo 要的話可以擴充，而且送車以後，該todo也應該要轉或是設定成 done，現在都卡在 waiting，邏輯上正確，但是工序上有問題

## What happens today

Counted on 2026-12-23 over the sessions written in 24 hours: 510 open todos, 314 waiting. 24 wait on a car: 18 of those cars were received, 6 had landed and the todo still waited. 6 of the integrator's 7 train waits name a train with no board.

`received` tells the sender to complete the car todo "only if landing was its last step". It seldom is: the todo also names a version to check or a ticket to close. So it waits, the main cannot wrap, and after the landing a person or a model must remember to finish it.

## Rules

1. **One owner at a time.** Until `received` the car is the sender's. From `received` on it is the train's. Nobody holds a todo for work that is somebody else's turn.
2. **sb moves the todo, in code.** No model has to remember it.
3. **What comes after the landing travels with the car**, and comes back as new work when it is due, not as a wait.
4. **Settled means closed everywhere at once**: car, todos, train, board.
5. **Work that nobody live holds has one place that brings it up again**, and a todo closes only for the car that carries it.

## The sender's todo

The slip may carry `then:`: what the sender still does after the landing (check the version, close a ticket), one line each. The slip form asks for it; none is a valid answer.

| Car state | What sb does with the sender's todo |
|---|---|
| sent | nothing; it stays in progress |
| `received` | completes it as **handed over**, the receipt as evidence, naming train and car |
| `returned`, `dropped` | reopens the same todo, `in_progress`, with the reason, once for each trip of the car |
| `landed`, with `then:` | settles it, and creates one new todo with those lines and the landed version and commit |
| `landed`, without | settles it; the notice is recorded and wakes nobody |

To settle a todo is to write the landing on it. Until then it holds what depends on it, so sb settles on every landing.

- The todo is the one named on the slip (`todo:`, filled by sb), else the one whose `waitsOn` names the car. sb fills in or finds a todo only when it is about the car's tickets and nothing else, or when it names no ticket and no other open todo names the car's. A wrong todo is worse than none: when sb is not sure, no todo goes with the car, the receipt says so, and the landing wakes the sender.
- Several cars of one todo: it is handed over when the last one is received.
- A slip sent again with another `todo:` corrects the todo of a car that rides or has landed: the right one goes with it, the wrong one is open again.
- A newer slip for the same branch takes the place of the older one, by the time it was sent and not by the order of the integrator's answers. The return of a car that has been replaced opens nothing.
- One head can ride for several apps, and the todo list knows a car by its head alone. The todo is settled, waits end and the `then:` steps of all its apps come back once, after the last landing of that head. The train of an earlier landing does not wait for that. If the sender leaves in between, the steps of the apps that landed go to the pool.
- When the sender has wrapped, its successor or the pool gets the `then:` todo or the reopened one, by the route a returned car takes today.
- Work that needs the landed change to begin (`blockedBy`, or `waitsOn: car:`) still waits. That is a real wait. It is a different todo from the one that sent the car. On `landed` sb clears that link itself instead of asking for it.

## Handing over ends the reporting

> 送車以後，甚至也不用不斷往前回報進度了。我的意思是說，交接以後，只要不是直屬的工作者，不需要報告後續進度 (the boss, 2026-12-23)

This holds for every handover: a car, a pool item, a `route`, a tower's dispatch, a topic or a seat handed on. Over two days 1,880 of 2,159 `call_peer` messages expected no reply.

- Whoever takes work over owns it to the end and reports to nobody: no progress, no "started", no "done".
- **A direct worker still reports**: a subagent to the session that launched it, as today, nested ones to their own launcher.
- Three things still go back to the giver: the work itself, returned or refused with a reason; a question only the giver can answer; a result the giver asked for in so many words, which makes it a request and not a handover (`result: wanted` on the item, off by default).
- What the next owner needs is a handover, not a report: the landing record to the releaser.
- Whoever wants to know looks: `board_read`, the GUI, `boss_watch` for one thing that matters. Nobody is asked for progress.

What this changes in sb:

| Today | Then |
|---|---|
| every car notice wakes the sender | `received` is a note that starts no turn, a `landed` without `then:` is not told; `returned`, `dropped` and a `then:` todo wake |
| a dispatched item says "send the result to" its requester, and its check defaults to "result sent" (`src/pool/dispatch.ts` `resultLine`, `checkOf`) | only with `result: wanted`; else the check is the work's own |
| `milestone` for a landed task (`main.md`) | dropped; a milestone answers a request that wants one |
| a main opened by a tower reports done so that the tower can close it | the wrap itself tells sb, which closes the pane |
| prompts of tower, lead, standing and integrator | one sentence: you gave it away, so do not ask or tell how it goes |

A returned car, a failed deploy and a decision for the boss are not progress and are never silenced by this.

## The ledger

pi-todo-ledger gains an outcome on `completed`: `handed-over`, with `to` (`car:<sha>`), shown as 已交車. A todo's own check stays as it is: `handed-over` says who holds the rest and claims no pass. Only sb's call with a receipt sets it, and only that call reopens it. An older ledger reads it as `completed`.

## The integrator and the train

- The departure todo is complete at the departure: the train session holds the train from there. sb completes it with the train's code. No `waitsOn: train:`.
- What a later step needs is written on the car when it happens: the retake tier and the train it came from, the landed version and commit, the carrier. The integrator reads the car it holds, never an old train.
- The landing message to the releaser is built by sb from that record; the integrator adds a hold or a remark when it has one.

## Archiving

A train is settled when it has ended, each of its cars has its end, each notice is delivered or given up, and each todo above has moved. Then it is archived at once (`2026-12-23-train-archive.md`). The hour is only the longest wait for the last of these; after it, what is missing is named to the integrator, and the train goes all the same.

## Moving over

At the first start sb handles today's waits once: a todo waiting on a landed car is asked to close with the landing as evidence, one waiting on a received car becomes handed over. It lists what it changed to each main in one message. A slip from before `then:` never said what comes after the landing, so its landing brings one new todo that asks for what the old one still names. The code for that (`Rest` in `src/server/cartodos.ts`) goes after 0.188.0. `cli.mjs train waits` shows first what will move, and writes nothing.

## Done when

- After `received`, a sender whose car lands without `then:` gets no message. A dispatched item without `result: wanted` ends with none to its requester.
- From `received` on, no sending todo stays open or waiting, and a returned car reopens exactly one.
- A main whose last work was a car can wrap at `received`.
- The integrator's session reads no board of an ended train in a day of use.
- The count above, taken again after a week: car waits left are only of todos that need the change to begin.

## As built

- **Settle on every landing.** The plan had nothing to do when a car landed without `then:`. A todo that was handed over still holds its dependents, so the landing has to reach it. That wakes nobody by itself; a todo that can go on because of it does, once per look.
- **The receipt is still told**, as a note for the next turn: a train departs only once each sender has the word.
- **Moving over does not read a todo's text.** Code cannot tell whether a text promises more than the landing. The main is asked once, by the new todo at the landing.
- **A todo that waits and is not the one that sent the car** is freed by the landing and its main is woken. sb does not close it: only the main knows if the landing was all it waited for.
- **The steps of one head may be in two places** in one rare case: the session made the todo, its answer to sb was lost, and the head landed in another app before the session asked again, 15 seconds later. All the steps then come once more: as a second todo, or to the pool or the tower if the session has gone. Nothing is lost, so sb leaves it.
- **The landing message waits for the last car of the train**, ten minutes at most after its last landing, so that the releaser gets one message and not one per car.
- **A train waits only for a todo that a session can move now.** The move of a session that is away stays in the car book for three days, and the train goes without it.
- **A wrapped sender's `then:` steps** become one pool item of the integrator's project. Only a returned car, or steps the pool cannot take, reach the tower. The steps stay due until the pool or the tower has them. A sender that only went away, as for a slow reload, keeps them for ten minutes before the pool gets them; steps its list already has stay there. The pool or the tower takes the steps alone: when the sender comes back, its todo is still settled and what it blocks goes on. For a slip from before `then:`, the pool item carries the old todo's own text, since nobody has that list any more.
- **A landing that no releaser takes for an hour** is told to the integrator's tower, in one note a day for a project, which wakes nobody. The next releaser still gets it, for three days.
- **A main that a tower opened closes by itself only while the boss has not written to it.** That goes on through a rotation and a handover. An unsent draft in its editor also makes the wrap ask him.

### Work whose holder has left

A main may wrap at `received`, so its list, its role record and its close-out can all be gone before the car has its end. These places bring its work up again:

| Work | What holds it | At the landing | When the car comes back |
|---|---|---|---|
| a pool item | its claim, by the cars it names and by the slips that carry its todo | done | open again with the reason; the tower is told to place that item, not a copy |
| a ticket | its local claim, while a car of that main for the ticket rides | after half an hour the tower is asked to close it at the source if it is still in progress | free at once; the tower has the return |
| what waits on the todo (`waitsOn: todo:`) | the car book | told that it landed | told that it came back, and why |
| the `then:` steps | the car book | one pool item, or the tower | |

- **The holder's list is not asked alone.** It names a car only once it has recorded the receipt, and its session may have died before that. So the claim, the waits and the return notice also ask the slips that carry the todo, answered or not.
- The claim is asked for its cars before its holder is looked at. A holder that only died keeps the item for the usual half hour, since it may come back to its reopened todo.
- **A car that nothing here knows is no proof of a landing.** The item opens again and says to look whether it landed. When only a slip that a server start holds is missing, it names that slip and says to send it again.
- **An item stays with a live main that has it**, also when a car of the main that had it before comes back. That main's list hears nothing of it, so the tower is told who has the item and asked to tell that main. sb moves no todo for it.
- **A main that comes back after its item was reopened has a stale copy.** The message that says its todo is open again also says what became of the item, to the session that reads it: on offer, with the call that claims it; with its tower, which places a dispatched item; with another main, or finished by it; dropped; held by the reader in a newer copy; or gone on with the reader's work to its heir. It says nothing when the copy is the reader's to work on, also after a rotation or a handover. Each state with each reader is a case of `tests/pool-stray.test.ts`.
- **Who is told to leave the rework is asked to pass on that the car came back**, since sb tells nobody else. The message names whom, and the call: the main that has the item or the heir (`call_peer`), and the tower if that one is gone; the tower at once (`call_tower`) for an item that is open and not the reader's, or with a script, a person or a device. An item that another main finished is `done` and comes up nowhere again, and that main may have closed. So the tower is told of that car too: as for a ticket, it has the return and places what is left.
- **What it sends from that copy takes the item back** if nobody else has it. This holds only for a slip that was sent after the item was opened and that carries its todo. When the slip arrives, the server gives the open item to the sender again, under the claim its copy names. So the item is not offered, and a claim is refused with who has it. It ends as every claim does: done with the landing; when the car comes back, still the sender's if that main is there, else open again. If the sender's list has no copy, the item opens again even if the main is there. An offer to another main that still waits for its answer ends, and that main is told.
- **A deliberate give-back stands.** Who returns an item while its slip waits or rides, or deletes its copy before the receipt, has given it up: the item is on offer, the main may wrap, and the landing of that car does not end the item, since work may be left in it. This is also so when another main has claimed the item since and is gone: only slips sent after a claim count for it.
- **Known limit: a give-back in the seconds before the server notes the slip is undone.** The slip's time is when the server notes it, not when the main sent it, so the item is taken back and that landing ends it.
- The claim is written in the item, not asked of the server at each claim, so a session of an older version is refused as well. When the server is away, nothing new is held. A claim made before that stays as any other: its holder can give it back, and the server returns it after its next start if the holder is gone.
- An item that another main claimed first stays with that main, though the first one's rework rides.
- **Known limit: a ticket's record is not taken back**, and the message says nothing of it unless it was dropped. sb never offers such a record, and its source names the user, who is the same for all of that user's mains. Which main has the ticket is only in this computer's claim file (`pool/<key>/tickets/`), and that claim ends when its main is gone and the car came back. So a tower that gives the ticket to a second main while the first is away can have it worked on twice.
- A session may delete a handed-over todo or clear its list. That gives nothing back while the car rides.
- **What somebody must act on is told however old it is**, for as long as the car book has the car (three days after its end): a return, or steps after a landing. The computer may have slept over a weekend. Any other notice ends after a day.
- A car that a restart cannot match to its train is not returned, since the train may still run. Its slip is on the resend list for a day. A day after the first start that left it so, the tower is told once. Both times are kept with the car, so a later start does not begin the day again; a car that is taken back starts afresh. Until the car has an end, its pool item stays claimed.

### Where the work is now

One function answers this for the todo, the pool item, the ticket, the waits and the notices (`src/server/carplace.ts`, `whereOf` and `whereIs`): the work **waits** for its answer, **rides**, **landed**, **came back**, or nothing is known. It reads the sender's slips in the order they were sent, never in the order of the answers. Each row is a case of `tests/car-place.test.ts`, by its number.

| | The slips, in the order they were sent | Where the work of the first one is |
|---|---|---|
| 1 | nothing is known of the car, or only that it ended | unknown, which is no landing |
| 2 | A has no answer | waits |
| 3 | A was received | rides |
| 4 | A landed | landed |
| 5 | A came back, and nothing was sent since | came back, with A's reason |
| 6 | A came back; B is a later slip for its app and branch, with the same todo, another or none | where B is, whichever of the two was answered first |
| 7 | A came back; the same head was sent again, also with its branch corrected | where the new trip is |
| 8 | A came back; the same head was sent since for another app | where that car is |
| 9 | one head was sent for two apps before the first one came back | each app has its own answer; together they are row 15 |
| 10 | A came back; a car for another branch was sent since with the same todo | where that car is |
| 11 | A came back; a car for another branch and another todo was sent since | came back: that is other work |
| 12 | A rides or landed; B was sent later for its branch | where A is: a later slip only takes the place of one that came back |
| 13 | A and B, one branch, neither has an answer | A counts no more; B waits, also with the work of a todo that only A names |
| 14 | the later slip is another session's | it takes the place only if both name a ticket or the todo in common: a successor's does, a stranger's on a branch of the same name does not |
| 15 | several cars at once: of a claim, of a todo, or of one head | one that waits or rides speaks for all; then one that came back; then unknown; landed only when all have, at the time of the last |

- A slip counts for a day without an answer. After a server start it can no longer be received and has to be sent again. Until then, or until its day is over, the server holds it with the todo it names: that todo is neither handed over nor settled without it, and no landing of another car ends the pool item. A held slip does not keep the item with a sender that is away, so the item can be offered meanwhile. A book saved by 0.187.0 or older does not say which todo a held slip names, so there it holds none. A received car that a restart could not match counts as waiting until it has an end.
- One head sent for two apps is two cars everywhere: for the slip kept with each, the resend list, the receipts a train opens with, and the slips sb appends to a manifest.
- When a slip fits several rows, 6 and 7 come before 8 and 10 if the later slip has the same head or the same todo: that is the work itself. A branch used again for another todo or none takes its turn with the others, and the slip sent first counts. So it does not take over work that already went on with another car.
- **Two sessions can have the same todo**, as when a main gave its item back while its car was on the way and a second main claimed it. When the last of the todo's cars is received, each of them that sent one hands over its own copy, with every car on it. Each answer counts for that session's own cars only, so a first main that wrapped or deleted its copy does not end the move of the second.
- **Moving a todo asks for more**: its return opens nothing only when the later slip for the branch carries *that* todo. Row 6 with another todo or none opens it again and says so, while the pool item, which holds the work and not the todo, stays with B.
- In row 13 the same head sent again is a correction: the work of the todo that only the first slip names is not in the car.
- After a server start a todo is not opened again for a corrected car while another received car of it has not been taken back.
- In row 13 the book knows of A for a day. If B rides for longer, names no todo, and the session that claimed the item is gone, the item is offered again.
- A sender is told that there is nothing to rework only for rows 6 and 7. In rows 8 and 10 the later car may be something else that was sent before the return was read.

`tests/car-random.test.ts` lives random days of a sender through sb's own code and checks what must hold at their end, with seeds that failed before. Some of the days have a sender that dies between its slip and the receipt, for minutes, hours or good, and a second main that takes the item. With `SB_LEDGER` set to a checkout of pi-todo-ledger, the tests of this scene run on its code instead of the fake list. `tests/ledger-contract.test.ts` holds the fake todo list of these tests to pi-todo-ledger's code where that is found.

## Beside an older sb

An sb server keeps its version until its trains have ended, and a session until it reloads, so both versions run side by side for hours. A rollback puts them side by side the other way round. 0.186.0 refuses a slip and a car record with fields it does not know.

| Side by side | What happens |
|---|---|
| a new session, an old server | The session asks the server at each slip whether it takes `then:` and `todo:`. An old one does not say so: the slip goes without the two lines, and sb tells the sender to keep the todo open and do the steps itself. |
| a new server, an old integrator or train | The slip is forwarded without the two lines, and the server's book keeps them. A receipt or landing that was recorded because it needs nobody reads as told, so the train departs and ends. |

**A rollback** to 0.186.0 loses no car. Car files and the saved book keep each car as 0.186.0 reads it, with the new fields beside it. It does cost this:

- While the old server runs, no todo moves with its car. A handed-over todo stays completed when its car comes back, and what depends on it waits. The sender is told of every state in words, as before.
- The first time the old server saves its book it drops the `then:` steps of every car that rides. After the next update such a car still has the todo it was received with. Its landing settles that todo and brings one new todo, which asks for what the old one names.

To avoid both, roll back when no car rides: let the open trains end (`cli.mjs train status --state live` lists none), then run `cli.mjs train archive --off`, then install the older version. If that cannot wait, ask each sender to keep its `then:` steps in a todo of its own first.

---
title: The work pool
description: "Hand work to the project instead of to one main: an idle main of the same project claims it and brings the whole todo with it."
---

Each project has a work pool on each computer: todos nobody has claimed yet, and todos that come back on a schedule.
A main that runs out of work takes the next item itself, so work does not wait for a tower to route it.
A project is one repository with all its worktrees.

## Handing work off

A main that wants someone else to do part of its list moves those todos to the pool and posts them:

```text
todo {"action": "move", "ids": [4, 5], "to": "pool"}
pool {"action": "post", "move": "<the movePath it answered>"}
```

Each todo becomes one item; a `blockedBy` between them becomes an order between the items.
If the main forgets the second call, sb posts the move when its turn ends.
Fresh work goes in with `pool {"action": "post", "what": "…", "check": "…", "points": 2}`.

You post as yourself with `/boss pool post <subject> [--points N] [--project DIR]`, and a script with `cli.mjs pool post`.

## Wrapping up before a wait ends

If a build finishes in 45 minutes, leave the conversation open.
After 10 idle minutes, and 30 minutes after you last wrote, sb parks a local coordinator by itself if it can verify every wait and none ends within an hour.
Give each open todo a `waitsOn` link to work that is still open, or the `loop:<uuid>` of the session’s own time loop.
If only time must pass, set `waitsOn: "timer"` and `until` on that todo.
Never use `timer` for a reply, even if you know when to expect it.
A check command can cover a dated todo with no `waitsOn`.

To park sooner, the local coordinator calls `boss_wrap {summary}` and ends its turn. The todos say when it comes back, and nobody asks you.
Until the tab is gone, a line above the input box says that it closes and when it comes back.
If you type meanwhile, the close waits. Clear the box and the tab closes. Send your message and the main answers it first, leaves the answer up for a minute, then closes the tab if it has nothing new to do.
A draft left alone for 30 minutes keeps the tab open. To keep it open yourself, say so; the main then calls `boss_wrap {park: false}`.
A message that arrives after pi has begun to quit wakes the conversation.
You can also close the tab yourself or type `/quit`. If all its todos wait, sb puts it away the same way.
The todos, topic and claims stay with the conversation. Parking posts nothing and opens no ticket.

For another time, the main adds `park: {until, why, watch?}`, each part optional. `until` is a date or ISO timestamp at most 30 days ahead, and `why` is one line naming the wait.
The server watches the todos’ `waitsOn` links. `watch` can add links or specify a check, for example `{command: "test -f build.ready || exit 75", cwd: "/work/demo", minutes: 5}` in the session’s own folder.
Checks run every 5 to 60 minutes. Exit 75 means keep waiting. Exit 0, two consecutive errors or seven days of checks wake the session.
A deadline, a settled link or a message through sb also wakes it.
The same conversation reopens. Time loops go on, and sb reopens the tab before the next one is due. Monitors and event loops do not restart, so sb never parks a tab that has one.
If a tab opens late, for example after the computer slept, its first message says which loops it missed, and it does each of those once.
A tab that came back stays open for at least an hour before sb parks it again.

Parked tabs read **Paused** and are one folded line at the end of the work board, with their count and the next wake.
A tab stays in the ordinary list only if it needs somebody: it could not be reopened, what it waits for will not come, it waits for you, or it is 15 minutes overdue.
While the device is red, a due tab waits up to 10 minutes. Then sb opens such tabs one a minute, unless memory is critically short. A tab you continue yourself does not wait; only critically short memory holds it back, and its row says so.
Open the line to see them by project. Each says what it waits for and by when it comes back at the latest. Choose one to read its last answer and todos without opening it, or continue it with a line of what to do there.
In the terminal, use `/boss board away`, `/boss board show <name or id>` and `/boss resume <name or id> [-- what to do]`.
Continuing it leaves the tab’s waits as they were.

### Pause it yourself

A parked tab comes back when its wait ends. To keep it away for longer, pause it: `/boss pause <name or id>`.
It then waits for you alone, whatever happens to the work it waits on. Add a time to have it continue by itself, and a reason if you like: `/boss pause release-notes until 2027-01-04T09:00 -- after the demo`.
The time is at most 30 days ahead. A second `/boss pause` sets another time, or takes it off.

Until then, ordinary messages, wait conditions and deadlines do not open it. sb notes what came, keeps the messages and tells their senders that you paused it.

You can also ask any local main to reopen it. The main uses `call_peer` with your exact words from that turn in `quote`; a tower can do the same with `boss_revive_main`. Your words go into the first turn, and the tab opens even on a busy computer unless memory is critically low. Without your words, a main asking on its own still waits for room and cannot open a tab you paused yourself.
`/boss resume` ends the pause. The tab then reads what it missed, the messages and your words.
`/boss board away` lists the tabs that wait for you first, then those with a condition.
After 7 days sb asks you once about a pause without a time. It never ends one by itself.

A tab that is still open cannot be paused yet.

### When everything is done

When a tab’s waits have ended and all its todos are closed, sb wraps it without asking you.
If you wrote in that tab while it was closing its last todo, or later, it stays open and asks as usual.
The same goes for a tab you opened by hand, until it has parked again or you have written in it.
For 14 days you can find it on the second line inside the fold and open it again.

A tab that needs something from you normally stays open: a question in any answer since you last wrote, a page it showed you, or a command it handed you.
If a main holds the command center and the server supports reminders, the waiting tab can include `boss: {need: "Please send the path to the sample file.", todo: 3}` in `park`.
The reply goes back to that tab. `need` says what to give it in your language, and `todo` names the waiting task, if any.
Include `card: "W7"` for an open card and `askAt` for a known first reminder time.
Other unanswered questions keep the tab open.

The command center groups reminders while you’re here, at most twice a day between 09:00 and 21:00. Unless the tab sets a time, the first reminder waits at least 30 minutes.
**Not now**, Escape or a minute without input (five in a reply box) puts off unanswered questions for three hours, subject to the daily limit and any earlier deadline. **View card** opens the original choices and reply box.
Choose **Done** to send a reply or file path, **Not yet** to choose another time, or **Drop it** to tell the tab to stop waiting.
A blank time means 10:00 the next weekday, or earlier if the wait expires first.
You can still answer the original card or use **Continue** on the board or in `/boss wait`.
If the command center becomes vacant, sb reopens these tabs as room allows.

Direct broker mail from a plain CLI or a different computer cannot wake a session. The broker keeps it in memory for at most 24 hours and loses it on restart.
An open todo still blocks ordinary `boss_wrap`.

For approval, sb checks only your posts and your predecessors’ posts that nobody has claimed.
For each post with a future `until`, the summary lists the item ID and deadline without asking for a separate decision.
The boss still decides on posts that are due, have no deadline or wait only on links, even in auto mode.

## Where to keep unfinished work

`/boss wrap` and `boss_wrap` with `mode` work in a persisted coordinator or integrator session with a verifiable pi-todo-ledger list.
Use the [waiting-only preview](#pause-work-without-offering-it-to-anyone) for the earlier backlog flow.

Suppose you have a draft to finish, a review waiting for a reply and a follow-up that depends on the review.
To close the main now, enter `/boss wrap` at the pi prompt after the current turn ends.
Choose a destination in the prompt, or enter one of these commands directly (Tab completes it).
Choosing a destination does not approve closing.

- `/boss wrap save` moves all three to the project's local `ttt` backlog, including the draft you could work on now.
  The records keep progress, checks, evidence, waits and deadlines, with dependencies pointing to the new record IDs.
  Worktrees share that backlog.
  Look for the saved IDs on the local board; this is not a pool offer or a tracker handoff.
  Saving a nonempty batch requires a ledger with `todo:move`.
- `/boss wrap leave` keeps all three in the conversation without making a copy or scheduling a restart.
  Reopen the same session on the same branch to see the original IDs and statuses.

You can add a summary, as in `/boss wrap leave Sent the quote.`
Otherwise sb reports the destination and count, not whether the work passed.
Only when you ask, the main can do the same with `boss_wrap {"mode":"save","summary":"Sent the quote."}` or `mode: "leave"`.
The tool requires a summary.
The tower and opener receive it, so leave private details out.

In manual mode, review the destination, affected todos and any unclaimed posts in one confirmation in the main's terminal.
Auto mode and unattended devices still need you for posts without a future deadline.
Escape cancels.
If the list changes, check it again before approving.
Neither mode releases claims, resolves a handoff, answers a request or stops a running child.
Resolve these first.
Both choices refuse open tracker work, restricted dispatch and train work; one ineligible todo blocks the entire batch.
For `save`, a dependency that crosses the batch also blocks the move.

If saving stops halfway, fix the reported problem and retry `save` in the same session and project with the same summary (or still omit it if you omitted it before).
You cannot switch to `leave` while a transfer is incomplete.
If the tower refused the report after the move, retry the same request: sb verifies the original batch and count without moving it again.
If the tower already took the report, resolve the blocker and use `/boss close` instead of reporting twice.
When you reopen the same session and branch, neither `save` nor `leave` counts that batch again, even if you added and finished other work since then.

## Pause work without offering it to anyone

Suppose you’re waiting for a customer to confirm a quote and want to close the session without handing the job to another main.
For a waiting-only list, the older `backlog` option lets the main preview the move to the local `ttt` backlog before asking for approval.
Use it without `mode`.
The todos stay there even after a deadline passes.
No one can claim them from the pool, and sb creates no remote ticket.

```text
boss_wrap {"summary":"Sent the quote.","backlog":"preview"}
boss_wrap {"summary":"Sent the quote.","backlog":"<token from the preview>"}
```

The first call lists the destination of each todo and anything that prevents the move, without writing or closing anything.
Every open todo must have a `waitsOn` reason or link, a future `until`, or a dependency on another waiting todo.
Finish ready work first.
Pool claims, restricted offers, train work and todos with a running child cannot move this way.
If a dependency crosses the move, even to a completed task, record the settled prerequisite in the description before removing that edge.
Never remove an unresolved dependency just to close the session.

Use the same summary and the returned token in the second call.
Normal wrap approval still applies.
The local board shows the reason and next step; each record keeps the original task, checks and evidence, and links to the other records it depends on.
After reading every record back, sb asks `pi-todo-ledger` to move the originals as one batch.
If the ledger lacks `todo:move`, update it and reload before trying again.

If a write or transfer fails, the session stays open.
Retry the same call in the same session and project, even after a restart.
An exact match reuses the record; sb never overwrites a changed or reopened one.
If the preview is stale, check the list and preview again.

## Claiming

To take the highest-priority work in your project, call `pool {"action":"claim"}`.
The pool compares its own items with unstarted tickets from `ttt sync` that are unassigned or assigned to you.
For example, a High ticket comes before a normal item even if the item waited longer.
At the same priority, the older post or ticket wins. If the times match, work directed to this main wins.
To take only one ticket, name its ticket id or pool id, for example `pool {"action":"claim","item":"APP-42"}`.
Even a named ticket must wait until its `until` time and every link in `waitsOn` have been reached.

The server never offers tickets on its own.
It skips tickets reserved here or on a main's open todo list.
It asks about the selected ticket only within teams for that project, and only when both devices share `status` and trust each other at `dispatch`.
If the server cannot confirm the project from the reservation, it sends nothing and reports `not asked`.
A positive reply rules the ticket out. A missing reply after five seconds is reported as `unknown` and does not block the claim.
If pi-team-work cannot answer, use `team_work start APP-42`.
If the tracker refuses, an unnamed claim tries the next candidate. If the outcome is unclear, check the tracker instead of claiming again.

Once a minute the sb server offers each eligible pool item to one idle main: its pane is not working, it has no ready todo and nothing running, and its topic covers the item's own targets (`metadata.cwd` and the paths its anchor names).
Each main gets one offer per item and can decline with `pool {"action": "return", "item": "p_k3f9qa2bcd", "why": "…"}` so the item goes to the next main.
To accept, the main calls:

```text
pool {"action": "claim", "item": "p_k3f9qa2bcd"}
```

The reply names the new todo, for example `todo #12`.
The todo keeps its subject, description, anchor, evidence, branch binding and run history.
If the ledger is missing or too old to answer, the reply gives the manual call to run with the ledger available:

```text
todo {"action": "import", "path": "<the claim file>", "append": true}
```

If the import reports an error, the ledger may already have written the todo.
Resolve the error and retry only the import on the original session branch with the same file, not `pool claim`.
The ledger checks the receipt so the same file adds the todo only once.

Two mains on this computer cannot both claim the same item at once.
An item with no target, or one no covering main took, is a `pool_waits` notice to the project's tower, which decides who takes it or opens a main for it.
When no main of its workspace can take it, the tower marks it unplaceable and the head tower routes it, or, as its last resort, opens a new workspace with its own tower for it.

## Waiting on a board item

Set `waitsOn` on the todo that needs the result, for example `todo {"action":"update","id":38,"waitsOn":"car:817d7ebf1 car:a2e6a6c1e"}`.
When a car lands, sb clears that link itself, whoever sent the car slip. When both have landed, it wakes you and you take the todo. A returned or dropped car still needs your decision.
You can also wait on `item:<id>`, `train:<code>`, `todo:<session8>#<id>`, `todo:<uid>`, `ticket:<id>` or `release:<app>/<env>@<version>`.
A car landing for a ticket tells you about progress; the ticket itself must close.

If a todo or pool item has waited 15 minutes for a car, sb reminds the car's coordinator.
For a train, sb reminds the integrator; for a ticket, its owner.
For a pool item or todo, sb reminds the session that holds it.
After a handover, the successor gets the reminder.
If the session is offline, sb tells its tower.
Reminders for the same wait are at least 24 hours apart, three at most, even if the server restarts.
While `until` is still in the future, sb sends no reminder.

To keep a pool item off the offer list until a release and a ticket are both ready, pass an array:

```text
pool {"action":"post","what":"Check the release","waitsOn":["release:api/prod@1.65","ticket:EX-4"],"until":"2h"}
```

Nobody can claim or push the item until both links are reached and two hours have passed.
The poster, the project's live lead or a live coordinator in that project can change the waits on an open item.
If a moved todo says `waitsOn: "waiting for approval"`, the date only reminds the poster and lead once each.
The same applies to a pending `wait:` reply. With no date, sb reminds them on its first check. If neither is online, sb notifies the project's tower, or else the head tower.
When work returns to the pool, a written wait carries over only if the item already had one before the claim.
For a timer, use `until` alone or set the todo's `waitsOn` to `timer`.
After approval, `pool {"action":"wait","item":"p_k3f9qa2bcd","waitsOn":[]}` clears both the written wait and any links.
To replace only the links, supply a nonempty array.
Once you claim the item, import it first, then use the `todo update` call that `pool wait` gives you.

## Creating a ticket for an item

You can ask for a ticket with `/boss pool promote p_k3f9qa2bcd`.
If your project has a tracker binding, try `pool {"action":"post","what":"Review the release","until":"25h"}`.
With at least 24 hours to wait, the posting main or tower asks pi-team-work for a ticket in that same call.
This also applies to `pool wait` on your own open item and to each eligible todo in a move.
Changing someone else's deadline does not request a ticket in that call.
The reply names the ticket once it is bound to the original item. You still have to wait for the deadline and all the links.
If the post succeeded but ticket creation failed, keep the item id and follow the promotion notice. Do not post again.

For shorter waits, sb normally asks once after 24 hours in the queue, counting from the deadline or from when you lifted the wait early.
It asks sooner if the item comes back after import or close-out, goes on a car slip or is pushed to another device with a worker.

If the project has no tracker binding, only the poster gets a reminder to finish, drop or keep the item after 24 hours in the queue.
If you posted it yourself with `/boss pool post`, you see the reminder once, the next time you list that project with `/boss pool` or `/boss pool list --project DIR`.
sb never drops it automatically.

A request to create a ticket goes to the holder, then to the poster if the holder is offline, or to the project's tower if neither is online.
If no workspace tower has a pane in the project, sb waits until one does rather than asking the head tower.
The workspace tower runs the call itself, including the `project` from the notice.
For a holder or poster the call looks like `pool {"action":"promote","item":"p_k3f9qa2bcd"}`.
With pi-team-work 0.7 and ttt 4.2 or later, the reply names the ticket and gives the holder a `todo update` call to set `metadata.ticket`.
Keep waiting on `item:p_k3f9qa2bcd` as before. Anyone waiting on the new ticket also gets notified on completion.
If the result is uncertain, check the tracker. Do not create a second ticket.

## Standing work

`pool post` with `every` (`30m`, `2h`, `1d`, up to 7 days) makes a standing item: once a run is done, it comes due again after that time.
Only one run of it is claimed at a time.
A standing main is offered standing items and items directed at it, and nothing else.

## When a holder goes away

A main that rotates or hands over keeps its claims: its successor holds them, and nothing is rewritten.
A main that dies keeps its claim for 30 minutes, the time its tower has to revive it; after that the item goes back to the pool with the progress its session recorded.
A main closed for good keeps it while its tower may still reopen or adopt its work, up to 24 hours.
A copy left behind after its claim went back cannot be updated or completed, so two mains never finish one item.

## When the work is finished but its todo cannot close

Sometimes a todo's own check can never pass, for example because it names a machine that is gone.
The holder then ends the item with `pool done` and `why`: the commit or release that holds the work, and why the check cannot pass.
sb checks that the commit is in the project or that the release was recorded, and refuses while the work is still on a merge train.
The item's history keeps that line, the todo closes with it, and nothing goes back to the pool.
You do not have to drop it yourself: sb refuses a card that asks you to.

## Work from the tower

Since 0.163.0 every work a tower hands on reaches a main as a pool item, never as free text: a route call, the boss's own message, a head relay, another tower's send.
The tower offers the item to one main whose topic's scope fits, and the main gets one message under the tower's header, `kind=dispatch item=p_…`:

```
sb dispatch: pool item p_k3f9qa2bcd «Port the parser to the new AST» for «api» (session 01a2f3c4), work in skald/apps/web.
Your topic «web»: Skald web app, routes and UI. Take it only if that scope fits:
  pool {"action":"claim","item":"p_k3f9qa2bcd"}
Not your scope:
  pool {"action":"return","item":"p_k3f9qa2bcd","why":"not my scope: <one line>"}
```

Claim it, and it lands in your todos with the request as it came, the requester, and its `check:` line as the check.
Return it with why, and it goes back to the tower, which opens a main for it.
A text reply takes nothing, and neither does starting the work.
No answer in 15 minutes returns it too; an item is offered once per round, then a main is opened for it, and after three rounds it waits for the boss.

When a topic covers several repositories, the local tower run can tell `boss_open_main` which checkout to use, for example `project: "~/projects/site"`.
Use the root of the Git checkout, including for a submodule or linked worktree.
If the route or pool item already identifies a checkout, `project` must match it.
Before handing over the request, sb checks where the main started and reports that folder as `cwd`.
If the folder differs, sb closes the new pane and returns the claim.

The requester hears at most two lines, neither of which wakes it: where its work was offered, and who took it as a todo.
From then on the work is its holder's, who reports neither progress nor its end. A requester that needs the result adds a line `result: wanted` to the request.
It can withdraw its request with `pool {"action":"drop","item":"p_…"}` while no main holds it; a pending offer's main is told the offer is void.
Only the towers, the offered main or its holder, the requester, and the boss's GUI see a dispatched item.

## To a teammate's computer

A main on an attended computer can hand work to a teammate's box over [Straw Link](/pi-straw-boss/docs/guide/straw-link/):

```text
pool {"action": "post", "task": {"subject": "Port the parser", "anchor": "npm test -- parser", "points": 2}, "device": "box 2", "worker": {"branch": "feat/parser"}}
```

The box takes it only if its policy trusts this computer at `dispatch` and no other controller holds it.
With `worker`, the box's sb server opens a worker main on that branch by itself, with no model in between; without it, the box's own idle mains are offered the item.
`"device": "auto"` keeps the item here for at least 5 minutes, counting from the deadline if you set `until`.
If the item is still unclaimed and ready, sb pushes it to the first box with room.
Until sb knows whether a ticket was created, it pauses automatic pushes for that item and refuses pulls, even if the poster approves.
If sb confirms that no ticket was created, the usual transfer rules apply again.
Items bound to tickets stay here even after the deadline.

A refused push, or one the box does not acknowledge in 10 minutes, comes back to your pool with the reason.
When the work is done there, you are told once, with its commit and evidence, and `pool list` shows where each item went and who holds it.
A box hands no work back to its controller: it asks with `link_wait`.

## On the page

Expand **Pool** on the head tower's work board to see each item's ID, project, points and state.
**Open** means nobody currently holds the item.
At the time shown, **Blocked until** disappears, but the item may still be waiting on other work.

Browsers paired over Wi-Fi or Tailscale receive the same pool items as the local browser, including each item's subject, earliest start time (`until`) and count of prerequisite items (`after`).
Only the local browser receives the bound ticket ID (`ticket`) and the list of prerequisites (`waitsOn`), both on first load and in subsequent updates.
The local board shows the ticket ID on the original item without replacing its ID.
It lists each link, its state and whether it blocks the item.
For example, if you’re waiting on two cars, one may have **Landed** while the other was **Returned** and is still **Blocking**.
**Unknown** means the board doesn't recognize the state the server reported for that link.
The same line still tells you whether the link is **Blocking** or **Not blocking**.
If the server supplies only a count, **2 prerequisites** includes finished items and tells you nothing about how many still block the item.

A **Claimed** row names the holder when known.
Standing items show their due time when available.
The page uses your browser's time zone and shows the date unless it's today.
Expand a time to see the full date, time and UTC offset.

To end the item, choose **Drop** and confirm the original ID and subject.

In pi, `/boss pool` lists one project's items, while `/boss board` shows up to 50 open or claimed items across projects on this computer.
Both show the ticket ID if the item is bound to a ticket.
`2/3 links blocking` means two of the three prerequisites still hold up the work.
`until` gives the earliest start time, even if all the prerequisites finish sooner.
An open item shows `blocked` while either condition holds; a claimed item still shows `claimed`.
Agents read the pool with `board_read {only:"pool"}`.

## Work that comes back

When a main has claimed work and nothing changes on it for a day, Straw Boss asks that main which of it it will do.
Work the main keeps stays on its list as *queued* for up to three days, and then Straw Boss asks again.
Work it gives up goes into the pool at once. Work it neither answers for nor changes within another day goes back by itself.

The item keeps its text, evidence and branch, and its history says when and why it came back.
Tasks that depend on each other go back together, and so do the open tasks of one ticket. While one of them is still in work, all of them stay.
The time a main is closed does not count against it. The former main can claim them again.

A task whose ticket is already done or dropped closes by itself after a day without a change, if your local ticket records say so. Its check is not marked as passed, and the main can open it again.
Straw Boss changes nothing in the ticket tracker.

The full rules are in [The work pool](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#the-work-pool).

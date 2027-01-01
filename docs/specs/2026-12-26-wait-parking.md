# Parking a waiting conversation

A local coordinator whose unfinished todos all wait on something sb can check is parked by sb itself, without a turn of its model, once it has been idle for ten minutes and the boss last wrote thirty minutes ago.
No wait or time loop may end within the hour.
The boss can also put a main away himself and hold it: [one pause](2027-01-01-one-pause.md). While his hold stands, nothing below wakes it, or removes or replaces its record, but his press, his own typing or the time he picked.
If a check refuses, sb tries again after ten minutes. The idle reminder at 30 minutes then names what holds the tab.
A main waiting for a decision, test, file, login or customer's reply through the boss stays open unless it delegates that wait to a [command center that can ask for it](2026-12-26-command-center.md#4-parked-tabs-after-wait-parking).
The reminder names waits it cannot verify. For words that name work sb can follow, it and the refusal of `boss_wrap` give [the link the todo tool would give](2026-12-29-wait-links.md#7-a-main-that-sb-put-away).
Each open todo needs an open `waitsOn` link, `waitsOn: "loop:<uuid>"` for a time loop of this session, or `waitsOn: "timer"` with `until` for a date that needs nobody's answer.
An open todo blocked by another open one, with no wait of its own, waits as that one does. Todos that only block each other wait for nothing and keep the tab open.
A check command can cover a dated todo without a marker.
A date alone proves nothing about what the main needs.
For automatic parking or an idle reminder, sb looks at everything since the boss last wrote: a `?` or `？` in any normal answer, a page shown to him, or a command handed to him with `robot_hand` that has not come back.
Any of them keeps the tab open without a reminder, also when other answers follow. A command he copied has no result of its own, so it holds until he writes.
A `?` in a closed code block, a code span or inside a URL is no question. One in a quotation or a figure of speech still holds, since sb cannot tell whom it asks.
sb guesses nothing from words: an answer that waits for him without a question mark does not hold the tab. A wait for him belongs in a card or a todo, and a look at the parked row shows the last answer.
A close the main asked for skips these checks but still needs a normal reply to the boss's last message and no unanswered part of a question form. They return once he has written while that close was pending.
Automatic parking also requires ten minutes idle and thirty minutes since the boss last wrote, including by phone, form or page comment.
The same checks apply immediately before quitting.
An open boss card blocks ordinary wrap. To park, the main must name that card in `park.boss.card` and cover every outstanding question in `need`.
Ready work, an unclear wait, a lead or another duty, queued input, a command waiting or running in a line, a live offer or grant, an event loop or anything else the wrap probe finds running rules out parking. So does a draft when nobody asked for the close; one that the main asked for [waits for it](#typing-while-it-closes).
An open wait with a teammate's device keeps the tab too, if this main raised it, took it or was the only open main told of it. The server's sweep withdraws or hands on such a wait once its main is gone, and a parked main is gone to it, unless the boss holds it: he can pause a main with such a wait, and the wait stands. A report has its own `wait:` link and can be waited for while parked.
A joined place or a held launch follows its owner through a pause and covers the todo it names. Its turn or removal wakes the owner. The window to accept starts on return, not while the device holds the wake back.
Uncommitted files do not: the same session comes back in the same folder, and nothing there is deleted. The worktree cleanup, the one thing that could remove that folder, keeps the folder of a parked main.
The coordinator must be able to reach the server, with tower runs enabled, and the existing revive checks must accept the session file in this workspace.

## Loops

pi-todo-monitor 0.5.0 leaves the loop file alone on a clean quit (`tests/park-loops.test.ts` runs the installed package).
Cron, one-shot and dated dynamic loops are armed again when the session opens. Event and hybrid loops are retired, so an active one keeps the tab open, as a running monitor does.
A minute that passes while the session is closed is lost, even if only the delay after it was still running.
So a pause ends five minutes before the first minute of any time loop, and that loop fires in the reopened session (`src/parkloops.ts`).

The tab can still open late: the Mac slept, the device was red or the server was down. The park record keeps every loop with a time, and the welcome names each one whose minute passed before its pi started, so that a missed round runs once:

| Loop | What the package does | What the welcome says |
| --- | --- | --- |
| One-shot | Never fires it; it stays listed until it expires | Do its work once now, then delete it |
| Recurring | Drops the missed rounds and fires the next one | Do one round now and keep the loop |
| Dynamic with a next wake | Fires it late, once, when the main is idle | Do not do its work and do not delete it |
| Any that expired meanwhile | Drops it | Do its work once now; the welcome quotes its prompt |
| Still to come | Fires it on time | It will wake you |

A minute that passes after its pi started is not a missed one: the package fires it. If that pi closes before it took the welcome, the next one gets a welcome of its own, with the loops missed by then. A `/reload` starts nothing anew.

A session that came back from a pause is not parked by sb again for an hour, and never while a loop is due within the hour. A loop that fires every half hour therefore keeps its tab open.
A pause the main asks for with `boss_wrap` skips that hour.

## One call

The boss, 2026-12-29: 「收工應該可以只寫一個反工條件就好吧？」 A main had named the same wait in a loop, a todo, a snooze and `park`.

`boss_wrap {summary}` closes a tab either way. If its open todos all wait, it parks, and `waiting` (`src/waitparking.ts`) gives the time and the links, as it does for a pause sb starts by itself. The summary becomes `why`. If every todo is closed, it wraps.
A refusal names each todo whose wait cannot be read and the one field to write.
`park` remains for another time, a check command or a wait on the boss; `until`, `why` and the summary fill in for each other. Such a close never asks him.
Pool posts nobody claimed refuse the one call, since it says nothing of them. `park: {}` leaves them to others.
The one place to write a wait is the todo. It needs no snooze: a todo with `waitsOn` or a future `until` is no part of the stale reminder.

## Typing while it closes

He took a tab for stuck while sb shortened its conversation, typed, and lost the close (2026-12-29). So the pane says from the accepted call on that it closes, and his typing no longer cancels a pause the main asked for (`src/parkmain.ts`):

- **A draft delays it.** Checked before the conversation is shortened, after it and just before pi quits. An emptied box closes at once. After 30 minutes without a change the close is given up, with one line.
- **A message is answered first.** The main is told in that turn that the close stands. Its answer stays on the screen for a minute, then every check runs again, now also those for a question, a page or a command since his last words. Ready work, something running or a failed answer keeps the tab, with the reason.
- **A command delays it.** A slash command or a `!` line, also in a finished tab: the close waits until it has ended and leaves its picker or output on the screen for a minute. A key in that minute starts it anew, since pi does not say whether a picker is open. If pi records no result for a `!` line in 30 minutes, sb cancels the close and leaves the tab open.
- **sb's own notices delay it.** The types that open no new idle period (`OWN_WAKES` in `src/owncards.ts`) and the wakes of its own monitors: their turn runs, then every check runs again. None goes out while the conversation is shortened or the tab closes.
- **`park: false`** withdraws it.
- In doubt the tab stays. A finished tab does not come back, so his message cancels its wrap, as does another agent's message any close.

In a pane too narrow for the whole line a brief one stands, and only the reason is cut: what shortening and typing do stays readable at 58 columns.

Once pi has been asked to quit nothing holds it; what he types then is kept and wakes the tab, as before.

## A place that comes next

A joined place in a resource line or a held launch travels with the parked main. A place whose turn comes next, or a booking whose time is near, still counts as a wait, but the main stays: `boss_wrap` refuses with "next in line". A tab the boss closes meanwhile is put away with that place like any other.

## Closed by hand

A pane or tab he closes, or a pi he ends, while every open todo waits is put away with those waits (`src/server/handclose.ts`, `byHim` in the record).
The server reads the todos from the session file with the rules above and asks `park-links` about the links. A wait within the hour is no reason against it: he has closed the tab already.
The waits are judged as of the moment he closed it, so a time that passed while the Mac slept reopens the tab.
So does a link that ended after the close.
At `/quit` or Ctrl-D, the main checks its links before it releases the session. One that has already ended leaves a plain quit. The main records the links it found open, so even a link that ends before the first server look can wake it.
If the server is down, the main checks the records on disk. For links it could not check, and for a closed pane without a quit record, the server uses the end time of a car or pool item. Without an end time it counts a settled link as having ended after the close unless it looked within five seconds.
A command center that quits stays closed. Closing a view of a main in core leaves pi running; quitting that pi follows the same rules as any other quit.
A new main in the tab he quit in leaves the old record alone until the server has put that session away.
A subagent that still works or an active event loop leaves it a death or a quit, as before. A monitor's result waits in the session until it opens.
The welcome says that he closed it and that a turn he cut short was not finished.

| Ending | What the server sees | Result |
| --- | --- | --- |
| Pane or tab closed in Herdr by key, click or command | `pane_closed`, `tab_closed` | Put away if everything waits, else dead |
| `/quit`, Ctrl-D | `ended.reason: quit` with `waits`, written by the session as it ends | Put away at the next look, else a quit |
| pi crashes or is killed; its shell ends | No event, or `pane_exited` | Dead, revived as before |
| He then closes the leftover pane | `pane_closed`, but the last look or the signal mark says that pi had ended | Dead, revived as before |
| Herdr stops, updates or the computer restarts | The event stream ends | Restored by Herdr |
| Workspace closed | `workspace_closed` | As before |

The server cannot tell who asked Herdr for a close, or a crash from a close when he closes the pane before the next look, within a minute. Either way the tab is on the list and comes back.

## A tab that is done

When a local coordinator's waits have ended and every todo is completed or deleted, sb wraps the tab by itself: no dialog, in auto mode or not (`src/selfwrap.ts`).
A todo must have waited since the boss last wrote.
His opening a parked or finished tab by hand, on the board, in the terminal or with `pi --session`, counts as his input: the thirty minutes start there. So does his press on one that is already due; the first cause stays and his press is named after it. sb then does not wrap that tab until it has parked again or he has written in it once more.
A tab counts as a talk with the boss, and stays, if his last message there came in or after the turn that closed the last todo, or if a question to him, a page or a card is still open.
A card answer or a reply carried over from the command center settles a wait; it is no message in the tab.
A todo deleted while it waited, or an open one deleted in the turn that closed the list, also keeps the tab, so no list is emptied just to close. A todo moved to another session does not count as deleted.

Every condition of an ordinary wrap still holds, with the clocks of an automatic close: ten minutes idle and thirty minutes since the boss last wrote.
Drafts, queued input, an open wait with a teammate's device, children, monitors, loops, owed replies, claims, unmerged branches and unclaimed pool posts keep the tab open. sb then tries again after ten minutes, and the idle reminder follows as before.
A main whose cars ride a train closes by its receipts instead.

The milestone says when and why sb closed the tab and lists its completed todos.
Nobody agreed to this close, so nothing that reaches pi during it may be lost. Once pi has been asked to quit it cannot stay open; sb then keeps typed text and an unsent draft in full, and opens the tab again at once. A message that pi had started is in the transcript already.
A tab that parks keeps them the same way and wakes for them. Only what was typed in the tab carries the boss's name: a line of an extension, or one with another agent's sb header, does not.
The page answers 409 for a message to a tab that is closing, and its box keeps the text.
As pi quits, sb writes the name, folder, session file, time, reason and completed todos to `closed/` in the state folder, where they stay for 14 days, unless it is opened again first.
The role record goes, as with any wrap, so nothing mistakes the main for one that is still working.

## One status

A main sb put away has one named status, read from its role record by `putAway` (`src/waitparking.ts`): `ended.reason: 'parked'` with the wait beside it.
Every reader asks that function: the board and the page, the owner lookup, topics, message delivery, the pool's offers and claims, the dead, revive and close checks, the capacity sweep and the state cleanup. Such a main is not ended, dead or unknown, and it uses no capacity.
A main that could not be reopened keeps its topic, tickets and claims until its deadline.
Core has no such state: this is sb's own.

## The list

`src/away.ts` reads the list; every surface draws the same one. In ADE it moves to a pane of its own with slice 1 of [one pause](2027-01-01-one-pause.md#8-what-each-reader-shows), which also sets its words; the fold below is the list until then.

- **Folded.** Parked mains leave the ordinary list. One line at its end gives their count, how many wait for room and the next wake: `Put away: 23 · next 07:10`.
- **Outside the fold.** A parked main stands among the ordinary rows only when somebody has to act: its reopening failed, a link it waits for was dropped, came back, cannot be told apart or can no longer end here, it waits for the boss's answer, or it is overdue.
- **Overdue.** Once its time has passed, a row says so and no longer names it as a time to come. A row 15 minutes late stands outside the fold, whether the server was down, the device red or nothing came back from a wake.
- **Opened.** Projects with their counts, the soonest wake first, one line for each main. Tabs that closed by themselves are a second folded line inside.
- **`board_read`** gives counts and the rows that need somebody. `only: "waits"` with a name or `repo` lists the rest.

A look reads the session file, the role record and the capacity files: the last answer, the todos, what each link stands for, the session id and the file. It starts no process and changes nothing.
A workspace's tower looks into and wakes its own workspace's mains, the head tower and the boss any. One the boss holds only he wakes.
A plain main reads of a put-away main what `board_read` gives it of a live one: the board row, never the last answer, the file or the folder. Of a failed reopening it learns that it failed; the reason, which can name a path, is for its tower and the boss.

A wake by hand takes an optional line of what to do. It goes through the ordinary wake: one mark on the role record, one reopening however often it is pressed or if the deadline falls at the same moment.
The reopened session reads who woke it and the line. Its waits stay as they were, and sb does not park it again for an hour.
On a red device a wake by a tower is kept, and the answer says that it waits up to 10 minutes for room.
The boss's own press opens the tab at the next look, also on a red device (2026-12-30: 「你親手按的不再等 10 分鐘；只有記憶體嚴重不足時才先擋，並告訴你原因。agent 或排程要開的照舊等候。」). So does his press on one that already waits for room for another cause.
It neither waits for the one turn in each minute's sweep nor takes it. Only critically short memory holds it: the row then stands outside the fold and says so, on the page and in the terminal, and the tab opens once that passes.
sb knows his press by `pressed` in the park record, which `wakeAway` (`src/away.ts`) sets for the page's button and his `/boss board wake`. The words of a wake prove nothing, since an agent can word one the same way.

A tab that closed by itself is opened again the same way, for 14 days: its role returns as a parked one that is due.
One that a tower opened is wrapped again only after a new wait has ended; one the boss opened, as above.

The page's snapshot carries the list as `away`: `rows`, `needs` and `closed`, with each session's `agent`. `/api/history/<session>` reads the conversation of any of them while no pi runs.

## From the last turn to the next

1. `boss_wrap {summary}` with only waiting todos, or `boss_wrap {park}`, requests a pause, not a wrap.
   As with a wrap, the main waits for the turn to settle, including any retries by pi.
   If pi restarts first, sb reports the unfinished request without repeating it.
   A normal stop counts even without words.
   A failed or interrupted turn cancels the request and tells the main that it did not park.
   `park: false` or a message of another agent cancels it until pi commits to quitting; the boss's own typing [does not](#typing-while-it-closes). The word to the main names what cancelled it and the sender.
   A wake of the session's own monitors or loops (`pi-loop-monitor`) does not cancel a pause or a wrap that was accepted (2026-12-29: a finished tab was accepted three times and cancelled each time by a wake hours old).
   The request stands while that turn runs and is tried again when it settles with a normal answer, for any number of queued wakes. The checks at the close decide, so a wake that made new work keeps the tab.
   The role update sb may send with such a turn does not cancel either. When pi says only that something is queued, the message that starts decides.
   Once the close has begun, any message but his cancels it as before. A pause by sb itself is cancelled by a wake and tried again after the idle time.
   Asked again while it stands, `boss_wrap` answers that it stands.
   After that, incoming text wakes the session: pi keeps a started message in the transcript, and sb saves input it intercepted before the message started.
   Above 100,000 context tokens, a pause the main asked for tries one compaction before closing. Failure does not cancel the pause. A pause by sb itself spends no model call.
   Recheck the blockers, atomically record `ended.reason: parked` and the wait in the existing role file, then close only this pane.
   A crash before the write is an ordinary interruption. After it the server can recover the wait; it never opens a second copy over a live session.
2. The server reads parked roles on its minute sweep. The topic, tickets and pool claims still belong to this session.
   An absolute deadline within 30 days always wins, unless the boss holds it. An earlier todo deadline, a settled `waitsOn` link, a message, a card answer or a wake by hand can end the wait first.
   `watch` can add links or a check in the main's working directory. A check runs every 5 to 60 minutes, with a 60-second limit on its process group.
   Under the revive lock, record the next check before starting this one. If the server dies, a watchdog ends the group and the next server waits for that recorded time.
   Exit 75 means wait, 0 means wake, two consecutive errors mean wake with the error. At seven days wake even if the check still says wait.
   After sleep or restart, compare absolute times and run at most one due check, never a backlog of checks.
3. The first wake reason sticks. At red pressure the board says the main is waiting for room.
   It waits at most 10 minutes from its due time, because that time can be a customer's update window. Then it opens anyway: one tab in each minute's sweep, the longest due first. A tab the boss [opened by hand](#the-list) waits for neither.
   One that joined and closed again has its turn like any other; one whose session is still listed as open has none, so it does not hold up the rest.
   Only critical memory (`kern.memorystatus_vm_pressure_level` 4 on macOS) still holds it, and the row then stands outside the fold as overdue.
   The server uses the workspace opener, the revive lock, pi file and identity checks, not a tower run or a new main. This path spends no crash retries.
   A failed open retains the wait for one retry.
   After two failures, tell the tower and show the boss the recovery command.
   If the workspace has no live tower on two checks at least a minute apart, notify the head tower once, as soon as one is available.
   Retry when service returns.
   Never substitute a different conversation for a missing or damaged file.
   A successful reopen restores the same session, name, role, tools and todo ledger. Its first message names the wait, every link that ended and what to do about it; [no other notice repeats it](2026-12-29-wait-links.md#7-a-main-that-sb-put-away). Check output is untrusted data; monitors and event loops do not restart. No permission changes.

A local pi send, a tower delivery or a Straw Link delivery through sb can wake the main.
If the broker has forgotten the session, sb saves the text before requesting a wake.
It sends kept messages to that session id even if the user reopened the conversation by hand outside Herdr.
Before each send, sb saves the batch text and length so a retry uses the same message id and text and leaves later arrivals for the next batch.
Direct broker mail from a plain CLI or another machine cannot: the broker holds it in memory for at most 24 hours and loses it on restart.
The sender's own session wakes the main instead: after an `intercom` message to a parked main that the broker queued, or refused because it no longer knew the session, sb asks for the wake (`src/parkmail.ts`). A message with `noWake`, an `ask`, and a short id or name that fits several mains wake nobody.
So that the sender knows which it was, the result of a queued or refused message gets one more line: the main's name, its full session id and its workspace, whether sb asked for its wake and, if not, what does: its workspace's tower, or a send to the full id without `noWake`. If several sessions share the short id, the line lists the full id and name of each one sb knows. A delivered message gets no line, nor does a teammate's turn.
The broker delivers retained mail to the same session on reconnect. Refuse a pause that depends on such a reply and show this limit on every parked row.
Retain the role, topic and claim lease until the owner returns, the boss drops the wait, or final recovery fails past the deadline without a successor.
No handoff file, ticket or pool post is made.
A plain wrap still ends the role. A quit with work left still needs an explicit revive.
After a rollback to 0.192.1, sb reports parked mains as ended; use `/boss revive` or `pi --session` to reopen the same conversations.
`tests/park-conversation.test.ts` runs pi and the extension in an isolated state folder with an offline model and simulated Herdr and broker transports. It closes the pane, lets a shell check return 75 then 0 and verifies one reopen with the previous turn and todo intact.

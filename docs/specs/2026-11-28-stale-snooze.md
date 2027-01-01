# A snoozable stale reminder (2026-11-28)

Status: released in 0.115.0 ([notes](../releases/0.115.0.md)); a reviewer was paired because this changes the main contract. The behavior is in [how-it-works, Device capacity](../how-it-works.md#device-capacity). It changes the `stale` flag of [capacity](2026-11-24-capacity.md).

## Boss words (binding)

> 「sb 的閒置提醒，改成可延後」

> 「30 分鐘做一次 warm up（如果 todo 還沒清理，就會提醒、並且可以標注延時提醒）」

pi-anchorloop's loop book, removed in its 3.0.0, reminded a session of its open todos and let a todo be deferred with a follow-up. The `capacity stale` notice is sb's reminder of that kind, and this record makes it snoozable.

## The problem

A main with open todos and nothing moving got one `capacity stale` notice, after 120 minutes (30 on an unattended device), and no second one until the episode ended. It named no todo, and the main could not put it off; a running `boss_watch` silenced it for up to 48 hours.

## Decisions

| # | Question | Answer | Basis | Status |
|---|---|---|---|---|
| SZ-D1 | Which reminder? | The capacity `stale` notice (`src/server/capwatch.ts`). The idle wrap-up nudge (`src/idlewake.ts`, [idle wrap-up](2026-11-25-idle-wrap-up.md)) is another reminder and is not changed. | The brief | grounded |
| SZ-D2 | The interval's key | `capacity.staleMinutes` (an attended device, default 120) and `capacity.staleUnattendedMinutes` (an unattended device, default 30) in `<state dir>/config.json`: whole minutes, 1 to 1440; anything else keeps the default. Read at each look of the server, as `capacity.budget` is. The defaults are today's, so nothing changes until the boss sets one; his example of 30 minutes is `"staleMinutes": 30`. | The brief ("keep the current default"); `capacity.budget`, `stallWatch.*Minutes` | grounded |
| SZ-D3 | Does an unanswered reminder come back? | Yes: while the todos it can do now stay the same, the main is told again, each gap twice the last up to the interval; only one of these notices also goes to its tower and the standing main (since 2027-01-01 the second). Today's "once per episode" would leave nothing to snooze. | 「30 分鐘做一次 warm up（如果 todo 還沒清理，就會提醒…）」 | grounded |
| SZ-D4 | How does a main snooze? | `board_set { snooze: { why, for?, watch?, todo? } }`: `why` 1 to 120 characters; `for` a length (`30m`, `2h`, 1 minute to 24 hours); `watch` the key of one of the main's own `boss_watch` watches, until its next change; `todo` the id of one open todo, else the whole main. `for` or `watch` is required; with both it ends at whichever comes first; `watch` alone ends 24 hours after at the latest. One snooze for the whole main and one per todo, at most 20: a new one replaces the one of the same scope. | The brief (reuse `board_set`, `boss_watch`) | grounded |
| SZ-D5 | Which events? | What `boss_watch` reports: a unit's change of state (a main, a subagent, a monitor), a train's step (its landing included), a teammate device's link wait (opened, answered, closed), offline, and the watch's end. A wait card for the boss stays a todo with `metadata.waitsOn` (the boss), as today. | `WATCH_DESCRIPTION` (`src/bosswatch.ts`) | grounded |
| SZ-D6 | `metadata.waitsOn` and `metadata.until` | Unchanged: a todo deferred with either is answered (neither stale nor ready) on today's terms, and the ledger shows it as ⏸. A board_set snooze is for the reminder only: a snoozed todo stays ready for the `under` notice. | The brief ("a todo marked waiting with a reason counts as answered"); [capacity](2026-11-24-capacity.md) | grounded |
| SZ-D7 | A running `boss_watch` | Narrowed: a watch silences the stale reminder from its start until its first change reaches the main, not for its whole life. Otherwise a snooze "until the watched unit changes" would end and the watch would still hold the reminder off for up to 48 hours. A main that keeps waiting after the change snoozes again on the same key (or restarts the watch). A running monitor in the main's pane and an active loop still silence it, as today. | SZ-D4, SZ-D5 | grounded |
| SZ-D8 | A snooze that ends | The reminder is due at the next look when the main has not moved since the snooze ended, without waiting out a new interval; else the interval runs from its last move. Every snooze ends: by its time, by its watch's next change, or 24 hours after it was set. | The brief ("a snooze that expires reminds again") | grounded |
| SZ-D9 | Auto mode, a standing main | Kept as they are today. The stale reminder has no auto-mode rule: under auto mode it comes as it does without it (the wrap-up nudge is the reminder that stops then). A standing main is never stale on an attended device; on an unattended device the 30-minute rule applies to it as to any main, and its watches, monitors and loops usually hold it. | `staleOf` (`src/capacity.ts`), `src/idlewake.ts` | grounded |
| SZ-D10 | Where a snooze shows | On the main's row: `board_read` (`snoozed`, not in a teammate's remote turn), `/boss board`, and the head page's board fold, in both languages. It stays on this computer: no wire field, no ally board. | The brief | grounded |

## Behavior

### When a main is stale

A main is stale when all of the following hold (the rest of [capacity's flag table](2026-11-24-capacity.md#flags) is unchanged):

1. It is not paused, its Herdr pane is not working, no monitor runs in its pane, no loop of its session is active, and none of its `boss_watch` watches is still waiting for its first change (SZ-D7).
2. It has no active snooze for the whole main.
3. It has at least one **unanswered** open todo: not deferred by a future `metadata.until` or by `metadata.waitsOn`, and not snoozed on its own.
4. It moves nothing, by today's rule: on an unattended device it runs no worker, train, or points; elsewhere it is idle, commands nothing, and is not standing.
5. Either its last move is older than the interval (SZ-D2; on an unattended device the last write of its session file or board entry, elsewhere its board entry), or a snooze of it ended after its last move (SZ-D8; a move is the later of the two writes on either device). The session file counts by its newest entry that is not the main's taking of a stale notice (review r2-F003, below).

A main whose session runs an older build writes no todo list to its capacity file; for it, item 3 is today's count of open todos against their deadlines.

### The notice

The stale notice names the unanswered todos, at most three by id and subject (cut to 60 characters), then the count of the rest:

```text
capacity stale · main "api" · 2 open todos unanswered: #3 "deploy the api", #5 "review the docs" · no recorded session or board activity for 16 min · state of the device: capacity 0 / 4 pts · load 0.2 / 8 cores · ready 2
```

After a snooze ended, the reason comes first: `capacity stale · main "api" · its snooze ended at 14:30 ("CI runs") · 1 open todo unanswered: #3 "deploy the api" · no move for 31 min · …`.

The main's own copy ends with today's hint and, in the same line, the snooze:

```text
· your work: dispatch its ready work now, or say why not (blocked, shared files, the boss) on your board with board_set, and reply to whoever asked · or snooze this reminder: board_set {snooze: {why, for: "30m"}}; watch: <your boss_watch key> waits for its next change, todo: <id> snoozes one todo
```

A held box's copy keeps its held hint, followed by the same snooze clause. The tower's and the standing main's copies carry no snooze clause: they cannot snooze another main's reminder.

### On an unattended device (boss 2026-12-25)

「而且兩個無人塔台都直接閒置，這個問題我已經向 sb 那邊反映了非常多次，我不知道問題在哪裡」. Two boxes rested for a day with open work, and no reminder went out: an hourly loop held it, every fire of the loop renewed the last move, waits in free text never came due, and a dead worker counted as points in use. On an unattended device (`policy.mode`), and only there:

- **What holds it (item 1).** An armed loop holds nothing. A running monitor holds for 60 minutes from its start; so does a `boss_watch` with no first change, from when it was set (a main that wants longer snoozes on the watch). A wake that fired and is not handled yet holds as before. A pane that Herdr calls working holds until its session file had no new entry for 2 hours; after that the notice goes to everybody but that main, which is never asked while its pane works.
- **What is a move (item 5).** A turn that a loop or a monitor began (`custom_message` of `pi-loop-monitor`), or a capacity notice of the server, is a move only once it does something: a change of the todo list, a launch, an edit or a write, a claim, a car, a message to somebody (`ACTS` in `src/server/worked.ts`). Reading and bash are none. The next real input ends that turn. A message that wakes nobody (pi-intercom's `noWake`) is no input and no move; a command typed at the prompt is a move and begins no turn. A main whose last move cannot be told (its pane names no session file, or the readable tail holds only such turns) keeps the last one the watch knew, else the age of its board line, else the first look that saw it (`capacity/_box.json`).
- **Waits that nobody asks about.** Every open todo waits, and at least one waits in free text without a date: after 24 hours without a change of the todo list, `capacity waits` goes to the main and to this device's standing main, once a day. It names up to three of them with what they wait for and asks whether that still holds: finish it, date it (`until`), link it (`todo:`, `ticket:`, `car:`), or ask the one it names. A todo behind a link sb can follow, with a future `until`, or that its main keeps behind something (`pool answer`, which sb asks about again itself), is not named. The boss gets no card from this.
- **Who else hears.** [Capacity's rule for a box main](2026-11-24-capacity.md#a-box-main-is-heard-on-the-controllers-side-boss-2026-12-25).

### The first wake (boss 2027-01-01)

「系統應該自己有閒置喚醒，不該讓你來做這件事，也不該去盯其實沒工作的 agent」. On every device:

- An idle main is woken 15 minutes after its last move (`IDLE_WAKE_MS`, or its interval when shorter), alone; `stale` on the board keeps the interval.
- While the todos it can do now stay the same, the gap doubles with each notice, up to the interval, and the second one goes to all, whatever the main did in between (review AN-F001: a small act after each wake had brought 37 in 10 hours). A night of 10 hours costs a main at most **7 wakes on an attended device** (after 16, 46, 106 and 226 minutes, then every 2 hours) and **20 on an unattended one** (every 30 minutes), each one turn or more, besides one at the end of each red and of each snooze it set. A list that changes begins again at 15 minutes.
- One look wakes at most three mains, the longest idle first, by this reminder or by `recovered`. A red holds no wake back: three nights here were red 85 to 95 % of the time, and a main would have waited up to 395 minutes for its first (AN2-F001). After a red `recovered` comes as well, and who is over the three keeps the pending mark for the next looks (AN-F005).
- A child that rests on a monitor of its own holds the wake like a working one (AN-F002). A loop holds it only when it fires within the interval, or when nobody can tell (AN-F004); for the wrap list it still counts as running.
- A todo that waits for another open one is not work it can do now, like one with `until` or `waitsOn`. A main with no other todo is never woken.
- A turn that this reminder, `recovered`, `waits` or `under` began is a move only once it does something (`ACTS`). A `recovered` or `under` that woke a resting main counts as one of its wakes.
- pi-todo-monitor's custody record decides whether a session's monitors hold it (`wakesItself` in `src/armedloop.ts`): with no work of the session in it they are dead, whatever the session says.

### A session in a queue is not idle (boss 2026-12-25, every device)

「等待排隊的 agent 現在會被當成 閒置，這是不對的判斷」. A session waits in a queue while it, or a child of it, has a place in a resource line (waiting, offered or running), a place at the heavy slots, or a launch the red gate holds. `src/queued.ts` alone decides it, for every place below.

- Such a session is never `stale`, `under`, `idleReady`, "finished", woken as idle, or on the wrap list, and `boss_watch` and the board show it as commanding, not idle. Its hold is `line`, with the line and the place: `2nd in line mac`.
- The 60 minutes of a monitor do not run while it has a place: `turn run` waits inside a monitor, for hours if need be. The time since its last move counts from when it left the queue.
- A place counts while its process or session is there. One whose session is gone, or whose offer nobody took in 5 minutes, holds nothing; one that missed an offer and stands in the line again does.
- A free todo that needs none of its queued machines may still bring the reminder, once per episode: `waits 2nd in line mac; #7 does not need it`. That is told by the todo each entry names; when one entry names none, there is no reminder.

### Repeats and routing

- The second notice of the same todos also goes to the tower that hears of the main's workspace and this device's standing main. The delegate of an unattended device hears then too, once of these todos; one it never got, since the main moved first, comes with the next wake.
- Each notice records its time, the main's last move, the todos it could do then (their ids as one number, `todosKey`) and how many it had of just these (`notice:`, `notice-moved:`, `notice-todos:`, `notice-n:` in `capacity/_sent.json`, kept while the main is live, or a day). A todo done, put off, blocked or added starts the count again; a snooze, a waiting todo or a look that saw the main held does not. The marks outlive a restart, so it neither repeats nor drops one (review r2-F002). In a queue, or with a pane that says working, it is told once per move.
- A snooze that ended wakes the main at once, once, keyed by the snooze's identity (its main, its scope, and when it was set; `wake:`), with a tag of its own, so the gap does not hold it back. Once told, that wake routes nothing (r2-F002). The end the server first sees of a snooze is kept (`snooze-end:`, while the main's file holds the snooze): a later watch line, the snooze's own time, and a restart do not move it (review F001).
- Taking a notice is no move (review F005, r2-F003): the server reads the end of the main's session file (`src/server/worked.ts`, 256 KB, again only when its time moved) for its own move, the newest entry that is not the notice's delivery. The delivery is the notice's own entry (an `intercom_message` from the server's intercom id whose text is the code-written header with `kind=capacity_notice` and a `capacity stale` line), pi-intercom's wake prompt, and what the main writes in that turn before it acts (`ACTS`) or real input comes. Real input is a user message other than the wake prompt, or an intercom message that is not the server's notice; an extension's context (`claude-hook-context` and other custom messages) is none (r3-F003). An act is work, and so is anything after real input. No time window: real work a minute after a notice resets the clock. A tail that holds no move (a large entry pushed the move out) keeps the move the reader knew before the append; after a restart the watch takes the move its episode was told with (`notice-moved:`). A recognised notice never stands in for a move (r3-F002).
- A main whose Herdr pane is working is never stale, on its own rule: no episode mark changes it.

### `board_set` snooze

`board_set { snooze: {…} }` takes no `now`, `items`, `auto`, or `clear`, and only a tab's main calls it. Before anything, it asks the sb server of its Herdr slot for this session's watches; the reply says whether that server runs the stale reminder (`snoozes: true` on the primary server, which runs the capacity watch; `false` on the server of another Herdr slot, which runs none: r2-F004). With no answer, from a server that runs no reminder, or from an older server (no `snoozes`), it keeps nothing and says which (review F003). After the answer, the session and its role are checked again: a session replaced or a main demoted while it waited writes nothing (r2-F005). A capacity file that cannot be written is refused with the error, and the snooze is not kept (F004); the background refreshes stay best-effort. It is checked in this order: `why`; `for` (a length the `boss_watch` lengths are written in, at least 1 minute, at most 24 hours); `watch` (1 to 200 characters, and one of this session's own watches on the sb server, else refused with "start boss_watch on it first"); `todo` (an open todo of this session's list, all of it: the capacity file lists every open todo, and the stale verdict reads them all; only the notice names three, review F006). The list is the whole ledger (`capTasksOf` in `src/capacity.ts`), read apart from the board's display parser, which keeps a ledger's first 200 records: 200 completed todos before a pending one hid it (r2-F001). Past 5,000 open todos the file lists 5,000 and keeps the count in `open`, and a todo snoozed on its own is always among the 5,000 (r3-F004); the reader keeps the count too, and the todos it could not list are unanswered work, never "no work". The answer says when it ends and that a new snooze of the same scope replaces it: `Reminder snoozed until 14:30 ("CI runs"). If your open todos are still unanswered then, sb reminds you again; a new snooze of the main replaces this one.`; with `watch`: `… until watch train-a sends its next change (14:30 at the latest) …`; with `todo`: `Todo #3's reminder snoozed until 14:30 …`.

The main's own session keeps its snoozes in its capacity file (`snoozes`, beside the pause; local only), kept across a `/reload`, gone with the session's quit. A todo's snooze goes when the todo is completed or deleted, and a snooze whose time has passed goes at the main's next turn.

### Where it shows

- `board_read`: a local row gets `snoozed: [{ todo?, until, watch?, why }]` (ISO `until`) for its active snoozes; none in a teammate's remote turn.
- `/boss board`: `snoozed until 14:30: CI runs` on the row, and `#3 snoozed until train-a changes: lands next` for a todo.
- The head page's board fold: the same text on the row, in English or Traditional Chinese (`提醒延到 14:30：CI runs`, `#3 提醒延到 train-a 有變化：lands next`).

## Design

- `src/snooze.ts` (new): the `Snooze` shape (`{ at, why, until, todo?, watch? }`, `until` always set: `at + for`, else `at + 24 h`), the check of `board_set`'s input, the replace rule, the file reader, and the end of a snooze (`snoozeEnd`: its `until` when that has passed, else the time of its watch's first line after `at`, else when the watch ended, which the server keeps a day (review F002), else `at` when the server knows the watch no longer).
- `src/capacity.ts`: `MainCap` gains `todos` (the open todos: id, subject cut to 80, the deferral's end) and `snoozes`; `MainFacts` gains `watches` (each with when it started and when its last line reached the main); `staleOf` takes the intervals and returns the same boolean, `staleFacts` the details; `MainRow` gains the unanswered todos, the last move, the snooze end that woke it, and the active snoozes (the local `_device.json` only, never on the wire, like `workers`); `readStale` reads the two keys; `snoozeLine` and `snoozeSaid` are the English texts.
- `src/capfill.ts`: keeps the snoozes, writes `todos` and the counts from the whole ledger (`capTasksOf`), prunes the snoozes, and answers `board_set` (`snooze`).
- `src/server/watches.ts`: `facts(session)` lists each watch's `added` and `told.at`, and those that ended in the last day with their end, kept in `watches.json` (`ended`) for that day; `src/server/capops.ts` puts them on the main's facts in place of the boolean `watching`. `src/server/watchesops.ts` answers `watch-list` with `snoozes`, true on the primary slot alone.
- `src/server/worked.ts` (new): the main's own last move in its session file (`worked` on its facts), which the stale verdict counts in place of the file's time.
- `src/server/capwatch.ts`: the episode by move and todos, the repeat, the wake's tag once, the interval as the stale throttle, and the snooze clause on the main's copy (`SNOOZE_HINT`, `src/moments.ts`).
- `src/tools.ts` (`board_set`'s `snooze`, handed to `capfill.ts`), `src/boardread.ts`, `src/boardview.ts`, `gui/board.ts` (`snoozeText`, a span of its own on every view, since Geek alone shows the capacity span), `gui/messages/*.json`, and `gui/demo-board.ts` (web-new's two snoozes).

Rejected: writing the snooze into the todo's own metadata (sb cannot edit the ledger of a session, and `metadata.until` with `metadata.waitsOn` already means "waits on that person even after the date"); ending a snooze from the watch line in the main's session (the server already knows when each watch's line was taken, and keeps it across a restart in `watches.json`).

## Second review (snooze-review2)

The brief of the fix round: where a heuristic needs more patching than a simpler design, take the simpler design.

- **r2-F001 (P1).** Capacity read the list through the board's display parser (`todosOf`, 200 records), so a long ledger hid its open todos. It now has its own projection of the whole ledger (`capTasksOf`, and `todoDeadlines` over every record), and an overflow is counted as work.
- **r2-F002 and r2-F003, one design.** The first round patched two heuristics: an episode ended whenever one look saw the main not stale, and a 5-minute window after a notice discounted the session file's writes. Both are gone. An episode is now what the main did, its move and its open todos, recorded at each notice, so a look in between ends nothing; and the move is read from the session file's entries, where the delivery is told apart by what it is (the server's own message and the text-only answer), not by when it came. The working pane is a guard of its own again. Simpler, and it covers both findings: no rebroadcast for an unchanged main, and real work after a notice resets the clock.
- **r2-F004.** `snoozes` moved from the watches to the route, which knows its slot: true on the primary alone, false elsewhere, absent on an older build.
- **r2-F005.** The session and the role are checked again after the server's answer.
- **r2-F006.** The ended watches are kept in `watches.json` for a day. Simpler than tracking which ends the capacity watch has consumed: no snooze lasts longer than 24 hours, and the capacity watch keeps the first end it sees (`snooze-end:`) anyway.

## Third review (snooze-review3)

- **r3-F001 (P1).** The board's auto line read `done (200/200)` for 200 completed todos and one pending past its 200 rows; the board purged the line after 30 minutes, and the attended check, which counts the entry's time, had nothing. The line now asks the whole ledger whether the list is done (`moreOf` in `src/boardauto.ts`: the first open todo past the display, written as `next <subject>` with no done count), without expanding the display. And an attended main with open work and no board entry counts its last move, so it is never without a reminder.
- **r3-F002.** The session-file reader keeps the last move it knew across an append whose tail holds none, and the watch takes the episode's `notice-moved:` after a restart; a notice's time is never a move.
- **r3-F003.** Only real input or a tool call ends the turn's discount; an extension's custom message does not.
- **r3-F004.** A todo snoozed on its own stays inside the 5,000 the file lists.

## Fourth review (snooze-review4)

- **r3-F004, the rest.** The file lists the soonest due first (a todo not deferred before any deferred one), so what the bound leaves out is the latest deferred, and `rest` keeps the earliest end among them (0 when one is not deferred). Until `rest` passes, the reader counts none of them unanswered: a snooze on the only actionable todo holds while it lasts.
- **r4-F001.** Both caches (`createWorked`, `readCaps`) key a file by its device and inode, its size, and its mtime and ctime in nanoseconds, and read it again in full at least every ten minutes.
- **r4-F002.** The reader keeps the move it knew only when what was appended since fits in the tail and holds no move (it reads the append alone, carrying whether the file ended in a notice's turn). Otherwise the tail decides: `null` (the episode's `notice-moved:` stands) only when the tail holds a notice and nothing after it is a move; else the file's time counts. A real input too large for the tail is a move.
- **r4-F003.** When every shown row is deleted and `moreOf` finds open work past them, the auto line is still written.
- **r4-F004 (P3).** `moreOf` keeps its answer by the snapshot's identity.

## Performance

The boss asked for it with the third review (「也要注意一下效能問題」). Nothing new runs more often than the watch's minute per main, and nothing reads a whole file:

- The server's minute: a session file is read again (its append, or its last 256 KiB) only when its stat moved or ten minutes passed (`createWorked`); a capacity file is parsed again only on the same terms (`readCaps`).
- The session's refresh, at each tool call: the whole ledger is projected again only when the todo snapshot changed (`snapshotScan` hands back the same one until a todo write), or a todo snooze changed what the bound keeps.
- `node scripts/bench-captick.ts [mains] [ticks]` measures a tick with a 50,000-record ledger and a 128 MiB session file per main. On this Mac, 20 mains: before, 70 ms a tick with nothing changed (cold 88 ms); after, 1.8 ms (cold 76 ms). Projecting the ledger once takes about 17 ms. After the fourth review (nanosecond stat keys, the deferral order): 1.85 ms median, 2.22 ms max, cold 77 ms, projection 17 ms.

## Tests

`tests/snooze.test.ts` (the input check, the replace rule, `snoozeEnd`, the texts), `tests/capacity.test.ts` (the intervals from config, unanswered todos, a snooze of the main or of a todo, a watch until its first change, the woken rule), `tests/capwatch.test.ts` (the repeat to the main alone each interval, across a restart; a snooze that ends reminds at the next look; the notice names the todos), `tests/capfill.test.ts` (`todos`, the snooze kept across a reload, pruned), `tests/capops.test.ts` (the snooze clause on the main's copy only, `worked` on the facts), `tests/worked.test.ts` (the delivery and the text answer are no move, a tool call or a later input is), `tests/snooze-r3.test.ts` (the third review's four findings), `tests/watches.test.ts` (an ended watch across a restart), `tests/watch-read.test.ts` (`snoozes` by slot), `tests/capacity-board.test.ts` (`board_read`, `/boss board`), `tests/board-page.test.ts` (the row text in both languages), and `board_set`'s refusals.

## Limits

- A snooze is the reminder's only: a snoozed todo is still ready work for `under`. Defer it with `metadata.until` or `metadata.waitsOn` to take it out of both.
- The board's own stale rule (`/boss board` "idle over 2 h", Clear on the head page) keeps its 2 hours when no device row is fresh.
- A watch line held by the hourly cap (12 an hour) reaches the main as the summary; the snooze ends when that summary is taken.

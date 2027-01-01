---
title: Auto mode
description: "For when you are away: no agent waits on you, and what needed you waits for you as one list when you are back."
---

Auto mode is for when you are away, asleep or out.
While it is on, nothing may wait for you: agents keep working, and what needed you is parked until you are back.
It covers this computer; Straw Link teammates are not told.

## Answer tonight’s questions first

Type `/boss auto alert I’ll be back at 11` in a local pi terminal.
You can keep typing while the mains report their plans and questions. The status line counts replies and open cards.
The alert grants nothing and leaves auto mode off. Send another alert to change your instructions.

Open `/boss auto ask` whenever you like, even before everyone replies.

The sheet opens ready: your first key works, whether you or the agent opened it.
When the list refreshes, the cursor stays on the same question.
If that card was answered or withdrawn elsewhere, it stays there with nothing to choose; press Tab, ← or → to move on.

- Press Tab or → for the next card, Shift+Tab or ← for the one before.
- Move between options with ↑↓ and press Enter, or press the option's number. The next open card follows. Use PgUp and PgDn to scroll.
  If you haven’t seen all the options, Enter shows the missing ones before you can choose.
  Pick an option, press `n` to add a condition, write your own answer or decline.
  Choose separately for each wait card; you can write your own words on those too.
  `n` always opens a text field: a condition on an option, else your own words for the card. The bottom line says which.
- Tab to **Submit**, after the last card, to review your answers, then press Enter to send your answers directly to the askers.
  If the agent opened the sheet, or it took more than a second to appear, press ↓ to move to **Submit answers** first, then Enter.
  If you used your phone in the sheet, the first Enter on **Submit answers** sends nothing and moves the cursor to **Back to edit**. Press ↓, then Enter to send.
  This way, a sentence you were typing for the prompt can’t send anything.
  An Enter on **Submit answers** in the first second sends nothing, and the second starts again.
  **Use seen recommendations** marks the recommendation of each open card you have seen in full and not answered.
  If you see **Checking…**, one Enter is enough. If a marked card changes or closes, nothing is sent.
  Choose **Back to edit** to change an answer; it works at once. Or press Esc to leave without sending.
  Pasting or holding a key cannot confirm a batch. A paste that your terminal does not mark as one counts as typing.
- Esc from the list and ten minutes of inactivity both close the sheet without sending.
  Marks survive `/reload` in the same session, but a changed card comes back unmarked.

A condition can take 2,048 bytes and an answer in your own words 8,192.
The editor estimates how many characters will fit and keeps any excess for you to edit.
Pasting preserves tabs and line breaks and reports how many other control characters it removed.
If someone answers or withdraws the card while you type, you can still copy your text, but Enter won’t send it.

If the server stops responding, the sheet pauses sending while it retries.
After a minute without a reply it closes and tells you what it kept.
Reopen the sheet in the same session to resume the draft if the card is unchanged.
If the card changes or closes, the terminal shows your words for you to copy instead: the draft, and any condition or answer you wrote in a mark.
If you switch sessions with `/new` or `/resume`, the new session shows them. If you quit, they are printed in the terminal after pi closes.
The result of answers still being sent reaches you the same way.
Neither drafts nor marks carry over to another session.

Check the target time and outstanding cards when you start `/boss auto on`.
Unanswered cards wait for you, even for reversible changes. After `/boss auto off`, use `/boss auto ask` to answer them.

The sheet is a terminal screen. On your paired phone, open the session's terminal view and use its keys: they work the sheet as your keyboard does.
A card that asks for a secret is still answered at the computer.

If you answered a question somewhere else, in a chat or another session, tell the agent that asked it.
It ends the card with your words and where you said them (`boss_wait_ask` with `quote` and `where`), and your list for the morning names every card that ended this way.

### On the page or your phone

In the ADE view, **Kept for the morning** appears under what needs you while a card is open. During a round it reads **To ask you before you rest**.
Press it to see the questions by project, on this computer or on a paired phone.

1. Open a question and choose an answer, or write your own. Nothing is chosen for you, and the list itself marks nothing.
2. Go on with **Next question**, or press **Review answers to send**.
3. Check every question with your answer, and which ones touch production, cost money or cannot be undone. Then press **Send answers**.

Questions you skip stay on the list. To decline one, use `/boss auto ask` in the terminal.

## Turning it on and off

```mermaid
stateDiagram-v2
  [*] --> Off
  Off --> On: you say you are going to sleep (boss_auto), or the page's two taps
  Off --> Staged: /boss auto on
  Staged --> On: you confirm
  On --> Off: you say you are up, one tap, or /boss auto off
```

- **Tell the head tower.** Say you are going to sleep (「我要睡了」), and the head tower turns auto mode on with `boss_auto`, at once. Say you are up again (「我起床了」) and it ends. The server reads your words itself and refuses a question, a negation, and words used before.
- **The page's switch.** The chip under the header says `Auto mode` while off and `Auto · since 23:10` while on. Starting takes two taps: the first shows what will happen, the second starts. Ending takes one tap.
- **In pi.** `/boss auto on` asks you to confirm in the terminal, `/boss auto off` ends it, and a bare `/boss auto` shows the state.

## What happens while it is on

- **Waits are refused.** In every session, a new `ask_user_question`, `question`, `robot_hand`, `secret_drop`, `link_request`, or browser login is refused with a note that says you are away, and a confirm opened inside a tool call is answered as Escape. Your own `/boss` commands still confirm.
- **Open waits are cancelled.** The ones open when it turns on are cancelled, and the agent is told why.
- **Towers park what needs you.** A wait card a tower records for you is parked: it raises no notification, sound, or Zen cue. The server tells the session that raised it not to ask again. Parking a card does not extend its deadline.
- **Agents keep working.** `call_tower`, monitors, loops, and subagents are not refused.

## The head tower keeps watch

Day and night, the sb server itself wakes a main 15 minutes after its last turn if it has a todo it can do now, never one whose todos all wait. While those todos stay the same, these wakes come further apart: at most 7 in a night of 10 hours, or 20 on an unattended device.

While auto mode is on, the sb server reads every workspace every 15 minutes and wakes the head tower when a reading holds something new. A calm reading wakes nobody and costs no head tower run; it is only counted. The watch pauses while the Mac sleeps. Once the Mac stays awake for 30 seconds, the server takes one overdue reading rather than replaying each missed one. A server restart resumes the same watch.

- **What the notice says.** The waits that were refused or parked, a tower that takes no events, a train or a forward that has not moved for 30 minutes, a session the stall watch flagged, and the output since the last wake. Each finding is told once a night.
- **Output, not activity.** Output is what the server can see: board lines written and cars landed. A workspace that shows none for 2 hours is flagged once, even when its panes say working, unless its mains are all done. The server sees no commit and no push.
- **What the head tower does.** It has no new tool. For a parked question your standing instructions or decisions in its memory cover, it sends the owning tower the wait and your instruction's words, and the tower decides from its own memory or records it for the morning. It never decides past what you told it.
- **The head tower is opened for you.** Switching auto mode on opens the head tower when none is open. One that closes later in the night is not opened again: the morning list says from when no head tower was open.
- **Told means taken to the end.** A notice counts only once a head tower run took it and ended well. A run the server quit (you closed the head tower during it) or a notice purged from the queue does not count: its findings are told again in the next notice and named in the morning. While a notice waits, every later reading is skipped behind it, so a head tower that hangs on it never makes the night look calm.
- **A crashing head tower is left alone.** A notice parked after two head tower runs crashed with it no longer holds the watch back: the next notice tells its findings again. After two parked in a row the watch sends no more, so a head tower that crashes on every notice is not started all night; it resumes once you open the head tower again.
- **Nothing is left for the next night.** When auto mode ends, the watch's notices are dropped, even when the head tower is closed. One a head tower run is working on may be finished, but it is never handed to another run.
- **A box you operate is not watched** by your head tower: it keeps its own.

## When you are back

The head tower and workspace towers show a card until its deadline or 24 hours after it was first raised, whichever comes first. Until you answer, rewriting the card under a new ID cannot extend that time or reset its reminder. After you answer, a follow-up gets its own 24 hours or shorter deadline, a new notification and a reminder. When auto mode ends, the return list shows only cards that still need your answer and have not lapsed. A lapsed card stays in the tower’s memory. Nobody answers it for you.

The list replaces individual alerts. While auto mode is off, the server asks the head tower once to remind you to check `/boss wait` in the last hour before a card lapses, never before halfway through a short wait. The reminder needs an open head tower. If the Mac slept, the list shows about how long it slept and explains that the watch did not run then.

- **On the page**, a return panel opens, once per device, even when you ended auto mode somewhere else and the page was open all along: the parked cards first, each one you can press, then what was cancelled or refused, what a tower decided on its own, and what still waits.
- **In pi**, `/boss auto off` prints the same list, and `/boss wait` walks the cards one after another (or `/boss memory done|choose|decline W<n>`). At the head tower's pane, the head tower shows them to you the same way.
- **The watch's part.** The list ends with how many readings the server took, how many were calm, how often the head tower was woken, the messages it sent on its own, and the workspaces that showed no output for 2 hours or more. Then every finding of the night is in one place: still open at the last reading (told, and still there: a held tower, a stuck train, an unanswered forward), carried only by notices parked after crashes, in a last notice a head tower run still holds, or told to nobody (no head tower run took it; one gone by the last reading is marked so). A finding that was told and is gone is left out. `/boss auto off` prints it; the page's return panel does not show it yet.

The rules are in [Auto mode](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#auto-mode).

# The command center

The boss can give one working main an answer, a file path or a reply for another tab.
That main passes it to the tab doing the work.
A tab that cannot ask the boss itself can bring its question here.
Progress, plans, milestones and summaries still go where they went before, never to the command center on account of the seat.

## 1. One seat per computer

A local coordinator or standing main calls `boss_duty` with `command: true` or `false` and a reason.
The boss confirms the change himself, even in auto mode; a teammate cannot request it.
The kind and project lead seat are independent.
The lock and `command/local/seat.json` name the current session or its heir, never a pane label or a project.
The same session can restart, reload or revive without asking again, unless the boss has since given the seat to another main.
Handover and rotation, including rotation with live work, pass the seat before releasing the lock.
For rotation the successor ID first exists in pi's new-session setup, after shutdown of the old extension.
A cancelled switch leaves the old holder in place.
A holder cannot wrap up without handing over or giving up the seat.
`call_peer` with `to: "command"` looks up the holder at send time.
The board and roster mark the holder; after the first appointment the page and `/boss board` show a single vacancy notice when nobody holds it.
Nobody elects a replacement.

## 2. One answer

The holder can show open cards of any tower with `boss_wait_ask`.
The ordinary terminal and attendance checks still apply.
A card is identified by workspace and number; an ambiguous number alone cannot settle one by quotation.
Only the boss's verbatim input from the current turn in this pane can settle another main's card by quotation.
A quote is one or more whole sentences or lines of that input. When it is not the whole message, the receiver and the card say so, since a cut piece can say the opposite of what he wrote.
A direct answer wins once; the existing rule allowing the boss to correct a raiser's secondhand account still applies to those accounts.
Other open dialogs withdraw and report the same answer; a later ask returns it.
A card may name the blocked todo by session and uid; offer a unique waiting match.
Record the words or choice, time and source on that todo, clearing only the corresponding wait.
The raising main or its successor gets the answer, not an instruction to ask again.
A relay identifies the quoted words and time separately from the agent's message; no scope, authorization or acceptance rule changes.
Delivery uses the broker's mailbox and receipts, not a second message store.
The page shows delivery; no success message wakes an agent.
A missing owner with no successor or item holder is reported to the sender.

## 3. The way in

`/boss head` with text and the head composer on the computer and phone send to the current holder, including while busy or reloading.
Only an empty seat sends the words to the head tower.
An uncertain send is not sent a second time to another recipient.
The page names the recipient.
The head tower keeps its own watch, evening list, pool placement and ledger sweep.
An older server still uses the head tower and older sessions need not understand the new peer target.

## 4. Parked tabs (after wait parking)

A tab waiting for the boss may park only if the holder supports reminders and the tab says in his language what he should give it. The park record identifies the recipient. Without a first reminder time, wait at least 30 minutes.
The seat owns the list across handovers; the server's minute sweep wakes its holder for due rows, not a loop in the session.
Ask once for everything due, at most twice a day from 09:00 to before 21:00 local time, only while the boss is present, auto mode is off and the editor is empty.
Start on Not now. It, Escape and a minute without input postpone unanswered rows for three hours. After two rounds, defer further reminders to the next working morning unless a deadline comes first.
Offer done, not yet and drop per row. For a card, offer its own choices and reply instead of done and drop.
For not yet, ask when; default to 10:00 the next working morning, bringing the question forward for a deadline.
An answer anywhere, solicited or not, closes the row and reopens the same conversation with the answer or file path.
On vacancy reopen parked tabs in batches as capacity allows.
Show the tab and Wake now on the page and in `/boss wait`.

## Check

In a scratch state folder A takes the seat and hands it to B.
B answers C's card while it shows in three panes; the others close, C's todo records the answer, and a later ask reads it back.
A line from the head page reaches B once, not the head tower.
Repeat across a rotation and check the empty seat, a missing recipient, an unwitnessed quote and a mixed-version net.

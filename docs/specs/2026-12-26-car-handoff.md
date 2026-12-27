# Who accepts a train after its authors leave?

The author gets every required pre-departure approval (`accept:`).
For checks after landing, write one `then:` line per step and `handoff: <absolute path>` to a readable text file of at most 64 KiB.
Use `then: none` without a path when nothing follows.
A file without steps is refused with the template.
Write for a stranger: the change, audience, address, account type, test data without passwords, steps and expected results, gaps, rollback, approvals verbatim and their scope, missing permissions, ticket disposition and author session id.
At receipt sb keeps a private copy until the settled car record expires.

## Receipt and return

The last receipt completes the todo, even if the author already marked it done.
Continue ready work or [park for an independent wait](2026-12-26-wait-parking.md).
Before sb wraps or parks a tab on its own, with or without a car, the tab must have been idle for ten minutes and the boss silent for thirty.
Keyboard input, page comments, form replies, phone answers, `!` commands and slash commands all restart the thirty minutes.
A command needs no reply, but a running shell command keeps the pane open.
A command whose folder is gone never starts, so it holds nothing.
An explicit request from the boss or agent waives both timers.
During a turn sb records the approved request and waits for a normal stop, even for `save` and `leave`.
A normal stop can have no words.
A retry by pi is part of the same turn.
A failure, interruption or new input cancels the request and tells the main why.
The reload pass skips pending requests, and a restarted session reports an unfinished request rather than repeating it.
Before closing and again just before quitting, sb checks that the last message from the boss got a normal reply and the editor has no draft.
A tower closing a finished main or retiring a train needs the same reply, without the timers.
Only a turn the tower interrupted to stop the main needs no answer on the next sweep.
At handover the successor's first prompt quotes every boss message since the last normal reply whose turn has already failed, in order and without rewriting it.
A handover asked for inside a turn quotes none: that turn may be finishing them. A turn still running belongs to the old main, and Esc withdraws that turn's request.
If a turn fails later, the old main forwards the unanswered words once before retiring.
An unanswered message without text keeps the old main open with a warning.
If the broker cannot say whether that message arrived, the old main stays open for a check instead of sending it twice.
Once pi has committed to quitting, sb cannot save a draft started in the remaining fraction of a second.
A slip still awaiting receipt, an unfinished question form, an open card or a running child prevents closure.
An automatic close, and the idle reminder when no work is ready or due, also stop for `?` or `？` anywhere in the last normal answer or a page shown since the boss's last input.
An explicit wrap or pause ignores the model's text and any page it showed.
A replaced or ended slip no longer waits for receipt.
A branch counts as received only at the recorded head in the app's repository.
If a check fails, sb records the reason once and leaves the usual idle reminder on.
The milestone names the car and head. The role keeps `ended.reason: handed-over-car` and the receipt ids. Cleanup skips their branches and worktrees.
A return before receipt stays with the author. After receipt the lead decides who repairs it.
A return wakes the author or its successor with the reason. A missed broker look gets a second look before escalation.
A wrapped author reopens once. The ledger reopens the handed-over todo or creates a repair todo if it refuses to reopen a manually completed one.
Landing releases the role without waking it. If sb could not match a todo, it tells a live sender to finish it.

## Landing

One pool item lists the carrying train's receipt ids, steps, private files, commits and verified targets. It flags missing copies.
Ten minutes after the first landing, sb names missing cars and assigns the landed ones.
A late car extends an unclaimed item unless it is on hold for the boss.
Otherwise the lead hears about a separate item covering only new receipts.
A dropped or archived item settles its own receipts and the lead hears once.
The lead or its replacement assigns one independent checker. Authors and their successors cannot accept.
If the lead is absent for three minutes, the workspace tower places the check or repair.
Without a checkout sb sends the steps directly, trying the head tower if necessary.
Delivery ends tracking for that check.
The board shows the outstanding check and flags it after two hours unclaimed. The duty hears once.
The last evidence entry for each verified target must pass.
Return failures with observations and ask questions in the checker's or lead's tab.
Acceptance grants no deployment or customer-ticket permission. The work order's writer closes tickets.

## Compatibility and rollback

An older slip keeps the sender's follow-up todo. A server that understands only `then:` and `todo:` gets both, without `handoff:`.
Before downgrading, finish or reassign outstanding checks, let queued cars land or return, and let sb release retained author roles.
Version 0.194.0 treats a retained `handed-over-car` role as a dead session and may revive it unnecessarily.

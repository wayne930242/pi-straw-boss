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
With nothing left, sb wraps after ten minutes idle and thirty minutes without a message from the boss in the tab.
An unanswered slip, an open question or card, or a running child prevents that wrap.
The milestone names the car and head. The role keeps `ended.reason: handed-over-car` and the receipt ids. Cleanup skips their branches and worktrees.
A return before receipt stays with the author. After receipt the lead decides who repairs it.
A return wakes the author or its successor with the reason. A missed broker look gets a second look before escalation.
A wrapped author reopens once. The ledger reopens the handed-over todo or creates a repair todo if it refuses to reopen a manually completed one.
Landing releases the role without waking it. If sb could not match a todo, it tells a live sender to finish it.

## Landing

One pool item lists the carrying train's receipt ids, steps, private files, commits and verified targets. It flags missing copies.
Ten minutes after the first landing, sb names missing cars and assigns the landed ones.
A late car extends an unclaimed item. Otherwise a separate item covers only new receipts.
A dropped or archived item settles its own receipts and the lead hears once.
The lead or its replacement assigns one independent checker. Authors and their successors cannot accept.
Without a lead the workspace tower places the work. Without a checkout sb sends the steps directly, trying the head tower if necessary.
The board shows the outstanding check and flags it after two hours unclaimed. The duty hears once.
Passing evidence must name every verified target. Return failures with observations and ask questions in the checker's or lead's tab.
Acceptance grants no deployment or customer-ticket permission. The work order's writer closes tickets.

## Compatibility and rollback

An older slip keeps the sender's follow-up todo. A server that understands only `then:` and `todo:` gets both, without `handoff:`.
Before downgrading, finish or reassign outstanding checks, let queued cars land or return, and let sb release retained author roles.
Version 0.194.0 treats a retained `handed-over-car` role as a dead session and may revive it unnecessarily.

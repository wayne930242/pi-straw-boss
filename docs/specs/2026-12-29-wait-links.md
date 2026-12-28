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

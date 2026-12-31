# Waiting start and waiting solve: questions of any extension

Status: spec, nothing built. The owner, 12/31: 「我們要支援 waiting start and waiting solve 的接口，像是 pi better show 才能有辦法透過網頁提問題卡，也才能我回應前持續 waiting」.
Read against pi-straw-boss 0.209.0 and pi-better-show 0.15.0.

## Today
- `herdr:blocked` is a count with a label: no id, no question, no place to answer.
- The Ask store (`src/server/askstore.ts`) takes questions only through sb's own doors.
- `show_doc` returns at once. An unanswered page is on no list, and its session reads as idle.

## Goal
Any extension can say "a question for the user is open" and "it is solved". Until it is solved, one list shows it as waiting for him, across tab closes, reloads and restarts.

## Events, on pi's event bus
| Event | Sender | Payload |
|---|---|---|
| `waiting:start` | source | `{v:1, source, id, title, where?: {label, url?, file?}, toolCallId?, since}` |
| `waiting:solve` | source | `{v:1, source, id, how: "answered" \| "withdrawn" \| "expired", at}` |
| `waiting:request` | host | `{v:1}`: every source sends its full list |
| `waiting:list` | source | `{v:1, source, open: [start payloads]}`: complete for that source |
| `waiting:settle` | host | `{v:1, source, id, by, note?}`: he answered elsewhere or dismissed it; the source closes the question and sends `waiting:solve` |

## Rules
1. `source` + `id` names one question; an id is never used again. The same `start` twice updates title and place. `solve` for an unknown id does nothing.
2. A closed tab, a finished turn or a reload solves nothing.
3. At its start the host sends `waiting:request`. A question missing from a complete list has been withdrawn. No list from a source means unknown: keep it and say so.
4. The source keeps its open questions where a reload and a restart of pi find them again.
5. No answer text in these events. The answer goes to the agent the way it goes today.
6. Waiting is a state, not a stop: the turn is not frozen, the agent takes messages and goes on with work that does not depend on the answer. The host must not turn it into `herdr:blocked`: that refuses messages to the session, for days if the page stays open. A tool that really stops for the answer keeps signalling as it does now.
7. Without a host the events have no effect; the source works as before.

## pi-better-show
- One question for each `form`, `options` or `review` block. `checklist` and `suggest` start nothing: proposal, to be checked against real pages.
- `solve`: answered at Send; withdrawn when the block is removed or rewritten (the new one starts its own) or the agent takes it back. A deleted file: withdrawn.
- `waiting:settle` locks the block and shows where he answered.

## sb
- Keeps each as an open question in the Ask store, as a kind of its own with its owner's key, beside the W and Q cards; opens the page from there.
- The session shows "waiting for you" with the count, apart from `blocked`.
- He answers many questions in chat instead of on the page; cards then stayed open (「我回了啊...waits on you 為什麼消不掉」, 12/25). So the agent can settle one with his words and the place, as `boss_wait_ask` does, and he can dismiss one himself.
- When the session has ended for good: `expired`, with the page still readable. A parked session keeps its questions.
- Titles appear where a session's documents are listed today and nowhere else. More than that is the owner's decision.

## A new core
No change there. Questions are rules of an application, so they live in sb (layer 3); core stores none. sb may put the reason into the session's opaque `detail`, which core already passes on. Under core and under Herdr the list is the same.

## Checks
- Page opened, tab closed, pi reloaded, sb's server restarted: still listed; Send: gone within 2 s and the agent has the answer once.
- Rewritten block: the old one gone, the new one listed, no double.
- Answered in chat and settled: gone, the page locked with the place.
- A message from another agent reaches the session while a page waits.
- Source removed or old version: nothing breaks, nothing is claimed.

## Settled from the code
- **Unanswered blocks after a restart.** pi-better-show knows its documents (`docs`, `src/extension/controller.ts`) and which blocks were answered (`answered`, `src/extension/server.ts`) only in memory; both go with a reload. Rule 4 needs a record: a custom entry in the session file (`pi.appendEntry`) at each start and solve, read back at `session_start`. A forked session starts with none, so one question never has two owners.
- **`solve` from one place.** The page and `better-show:answer` both end in `decide()` in the controller. `solve: answered` is sent there, once, after the delivery to the agent succeeded; a repeated `answerId` sends nothing.
- **robot-hand stays as it is.** `robot-hand:pending` / `closed` describe a dialog that really stops the agent, and sb already lists open dialogs. Relaying it would list one question twice.

## Order
1. pi-better-show: events, record, `settle` on the page. Released by itself; without a host nothing changes.
2. sb: the kind in the Ask store, the list and the count, settle by his words or by himself.
Both parts after the branches of the next sb version, since part 2 touches the same files (the Ask store and the sheet of cards).

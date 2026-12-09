# Who owns ticket X now (2026-12-09)

Status: proposed 2026-12-09 on sb 0.155.1 (origin/main c3b674eb). Nothing is built. Three decisions at the end are the boss's.

## Why

A friction report from a main (todo #249): no single query answers "who owns MP-6804 now". Today an agent pieces it together from each main's board line (whose items carry `metadata.ticket`, at most 8 per main), the pool's items, the server's book of cars, the trainboard, and its own memory. It also has to know which of those can be stale. It cannot see a teammate's or box's mains at all. The cost is duplicated work, a ticket claimed twice, and car slips sent to a coordinator that already handed over.

Standing rules: no process is spawned and nothing blocks in a server hot path ([load gate](2026-12-05-load-gate.md#boss-words-binding)). Allies see a main only as `<name> (done/total)`, never its items or tickets (boss 2026-10-28; the board never carries ticket ids, 2026-12-02 「推送帶工單號、看板不帶」). The package is public, so no rule names a project.

## 1. Sources

| Source | Where | What it knows of a ticket | Fresh? |
|---|---|---|---|
| Main's todos | `<state>/capacity/<session>.json` `line` (capfill.ts): `items[]` (8 rows, open first, `ticket`), `plan.nodes[]` (20 open todos with `ticket`, `owner` = child name, `agent` = Herdr id) | The main, its todo id and status, the child bound to it | Rewritten at every todo write. Removed at the session's close (not at reload); a dead session's file stays up to 24 h. A main idle with a line over 2 h old is `stale` (board.ts `STALE_MS`). A todo past the 8 items and 20 nodes is invisible today (S2 fixes it) |
| Live net | The server's latest look (sessions, panes, `subagentsOfAll`) | Whether the main and the bound child live, work, or wait | As of the server's last look (seconds) |
| Handover and rotation | Role records `handedOver.to`, heir marks, close-out adopts (`pool/lineage.ts` `lineageOf`, 8 steps) | The session that now holds what an old session id held | Files, exact |
| Close-outs | `<state>/closeouts/*.json` (closeoutrule.ts) | A main closed with open work, and who took it (`taken`: reopen or adopt) | Until taken or expired. Carries no tickets today (S2 adds them) |
| Owed replies | `<state>/owed/<session>.json` (owed.ts) | Who waits on a main for a reply whose first words name the ticket | Lapses at 24 h; text match only |
| Pool | `<state>/pool/<key>/items/*.json` (pool/store.ts) | An item whose `task.metadata.ticket` is the ticket: `open`, `claimed` (`claim.by`, `claim.at`), `sending`/`sent` to a device (`away.remote.state/holder/at`, what that device reported), or taken from a device (`from`) | On disk, exact. `away.remote` is as old as the device's last report |
| Car book | Server memory (server/carbook.ts): forwards (slips the tower forwarded) and car lives with `car.tickets`, `coordinator`, `states[]` (`received` with `train`, `returned`, `dropped`, `landed`) | Forwarded, waiting for a train, riding train T, or ended | Live. After a server restart the saved copy comes back as `unconfirmed (restart)` history only |
| Trainboard | `<state>/trainboard/<project>/<code>/board.json` (`cars[].tickets`, `removed[]`) and `yard.json` (forming trains' `cars`) (train/board.ts) | The train a car rides or will ride, the integrator's forming train | Written by the train or integrator; `STALE_MS` 10 min on the writer |
| Link jobs | jobs/view.ts `jobRows`: jobs this device runs for a teammate, with `ticket?` | A box runs a job or evidence query for the ticket | Live while the job runs |
| Teammates' and boxes' boards | Link holder (`link.boards()`, holdboard.ts) | Nothing per ticket: `<name> (done/total)` only | As of the holder's last board receipt |

Out: the integrator's own ledger `<state>/trains/<project>/<app>.json` is written by a model and may disagree with the book; the book and trainboard already hold what sb established. Tracker state (Linear, GitHub) is not read: sb does not call trackers.

## 2. Query surface

| Option | Who can use it | Cost |
|---|---|---|
| (a) `board_read {ticket}` | Mains and towers, also tower runs (already proxied, runmode.ts). Not subagents (`PARENT_ONLY`) | A parameter and a section `owners` |
| (b) `cli.mjs owner <id> [--json]` | The boss, scripts, any agent through bash, subagents included | A CLI verb and one socket op |
| (c) `/boss owner <id>` | The boss in any pi | One command over the same op |
| (d) GUI search on the board page | The boss's page | A view, its screenshots, the demo build |

**Recommendation:** one server op `owner` (the car book lives in the server's memory), used by (a), (b) and (c) in one slice; (d) later, mirroring the same op (boss 2026-10-28: the GUI is never required). The op answers from files plus the book. When the server is down, `board_read {ticket}` and `/boss owner` read the file sources themselves and say `cars: unknown (sb server not running)`. The CLI refuses with how to start the server.

## 3. Matching

- **Normalize:** the query and each recorded id go through `ticketField` (boardticket.ts: control characters dropped, `[A-Za-z0-9_#./-]`, 40 characters), then fold case. `mp-6804` matches `MP-6804`. No other rewriting: `#92` and `skald#92` are different ids, since a bare number names nothing across trackers. A query that `ticketField` empties is refused with the allowed form.
- **Match kinds:** `ticket` (an exact folded match on `metadata.ticket`, a slip's `tickets`, a pool item's `task.metadata.ticket`, a job's `ticket`) and `subject` (the id as a whole token in a todo subject, a plan node, or an owed reply's first words: `MP-123` matches `fix MP-123:` and not `MP-1234`). `subject` is weaker and is labelled, because many todos name a ticket only in their text.
- **Several owners:** every hit is listed, never one picked. Order: doing (an in-progress todo of a live main, or a car riding a train) before waiting (pending todo, received car, claimed pool item) before ended (done todo, landed car, close-out). Two live mains with an in-progress todo of one ticket set `conflict: true` and a line that says so.
- **Ended sessions:** a hit whose session is not live shows `dead` (the capacity file of a crashed main, up to 24 h; `boss_revive_main` revives it) or `closed` (a close-out record; `taken` names who took it).
- **Successors:** any session id a source names (a car's `coordinator`, a pool `claim.by`, a dead main) is mapped through `lineageOf`. The hit shows the head as the owner and the old id as `via`. A main that handed over has no line (G4), so its successor's own todos carry the ticket.

## 4. Output

```json
{
  "ticket": "MP-6804", "at": "2026-12-09T09:30:00Z", "conflict": false,
  "owners": [
    { "kind": "main", "relation": "doing", "match": "ticket",
      "session": "01a2…", "name": "box2 MP", "workspace": "MP", "tab": "main", "device": "this",
      "state": "working", "since": "2026-12-09T07:12:00Z",
      "child": { "name": "mp6804-build", "state": "running" },
      "evidence": [{ "source": "todo", "todo": 14, "status": "in_progress" }] },
    { "kind": "car", "relation": "riding", "match": "ticket",
      "session": "01a3…", "via": ["01a2…"], "train": "1209b", "app": "rest-api-v3", "head": "4f1c…",
      "state": "received", "since": "2026-12-09T08:40:00Z",
      "evidence": [{ "source": "carbook", "state": "received", "train": "1209b" }] }
  ],
  "unknown": [{ "device": "box-3", "why": "teammates' boards carry no tickets" }]
}
```

`kind`: `main`, `train`, `integrator`, `car`, `pool`, `job`, `closeout`. `relation`: `doing`, `next`, `done`, `forwarded`, `waiting`, `riding`, `landed`, `returned`, `dropped`, `open`, `claimed`, `sent`, `owes`. `since`: the todo's first sight with that ticket (S2), the car state's `at`, the claim's `at`, the owed ask's `at`. The CLI prints one line per owner: `MP-6804  doing   main "box2 MP" (MP/main, working) todo #14 since 07:12, child mp6804-build running`. Each text field is cut as `board_read` cuts it. Times are ISO; the CLI prints local time.

## 5. Cross-device privacy

Today a teammate's or a box's board gives `<name> (done/total)` and no items, and the board never carries ticket ids (2026-10-28; 2026-12-02). Without a change, the lookup answers for this computer only, plus what this computer already holds of others: pool items it pushed (`away.remote`, the holder's name the device reported) and jobs it runs. Every other linked device is listed under `unknown`.

What a remote device reveals is the boss's decision (Q1). The options are listed there; this design builds none of them until he picks one.

## 6. Hot path

- The op runs on a request only, never on a tick, a turn, or a tool call. It reads with `fs/promises`, at most 64 capacity files, 64 trainboard boards, the pool items of this computer (the store purges ended items after 7 days), and the owed and close-out folders. It stops at 2 s with `partial: [...]`. It uses the server's latest net look, so it calls neither Herdr nor git and starts no process.
- Lineage and close-out reads are memoized for the request only.
- S2's ticket index is built inside capfill's existing snapshot memo (`seen.snapshot`), so the refresh at every tool call costs nothing new when the todos did not change.
- A remote query, if Q1 allows one, is async with a 5 s timeout. A device that does not answer is `unknown: no answer`, and the local answer never waits on it.

## 7. Slices

Each slice writes its red test first, ships with its docs, and gets one fresh-context review. Tests use `sw.ctx()`/`sw.server()` and `tests/fake-clock.ts`. The spawn seam throws, so a process start fails the test.

1. **Core (pure).** `src/owner.ts`: normalize, match (`ticket`, `subject` as a token), order, `conflict`, lineage mapping given a `lineageOf` function. Red: `tests/owner.test.ts` table (case fold; `MP-123` vs `MP-1234`; `#92` vs `skald#92`; two doing mains → conflict; a coordinator that rotated twice maps to the head with `via`; a refused query).
2. **Ticket index.** capfill writes `tickets: [{ id, todo, status, owner?, agent?, since }]` to the capacity file: every open todo with a ticket, then the done ones, 64 at most, `since` kept across reloads. It is never on the wire. The close-out record gets `tickets` (open ones at close). Red: `tests/capfill-tickets.test.ts` (todo #30 with a ticket, past the 8 items and 20 nodes, is indexed; a refresh with the same snapshot does not rebuild the index), and `tests/ally-egress.test.ts` extended (no `tickets` in the board or capacity wire).
3. **Server op and CLI.** `src/server/ownerops.ts` (`{cmd: "owner", ticket}` over server/socket.ts) gathers the sources of §1 under the §6 bounds; `cli.mjs owner <id> [--json]`; `cliusage.ts`. Red: `tests/server-owner.test.ts` (a slip forwarded, then received for train T, then landed, shows `forwarded`, `riding`, `landed` in turn; a dead main's capacity file shows `dead`; a claimed pool item maps through a handover; a stalled read returns `partial` by 2 s on the fake clock; after a restart a car shows `unconfirmed`).
4. **Pi surfaces.** `board_read {ticket}` (section `owners`; the tower-run proxy passes it through) and `/boss owner <id>`; the file-only fallback when the server is down. Red: `tests/boardread-owner.test.ts` (`ticket` answers with the server; without it, `cars: unknown`; in a remote turn section `owners` is left out, as section `pool` is).
5. **Remote** (only if Q1 picks b, c or d). Red first in `tests/link-owner.test.ts`, per the option chosen.
6. **GUI** (Q2), mirroring the op, with demo-build screenshots in both READMEs.

Docs with each slice: `site/src/content/docs/reference/commands.md` and its `zh-tw` twin (`owner`, `board_read ticket`, `/boss owner`), a short section in `docs/how-it-works.md` mirrored line for line in `docs/how-it-works.zh-TW.md`, and release notes.

## Open questions for the boss

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q1 | What may another device reveal about a ticket? | (a) Nothing new: the lookup is local, and other devices are listed as `unknown`. (b) A point query: a device asked about one id answers yes or no, with the main's scrubbed name and its relation (doing, waiting, car); it never lists tickets, is rate-limited, and only teams that share `status` take part. (c) Ticket ids go back on the board wire for teams that share `status`; this reverses 2026-12-02. (d) As (b), but only between devices that trust each other at `dispatch`, the level at which a pool push already carries `metadata.ticket` (2026-12-02). | **(d)**: it reveals one id at a time, only where you already let the ticket travel, and the boxes' work becomes visible. Ship (a) in slices 1 to 4 first either way |
| Q2 | When does the GUI get a ticket search? | (a) After slices 1 to 4, as its own slice with screenshots. (b) In this round, with slice 4. (c) Not at all; CLI and pi only. | **(a)**: pi first, then the GUI mirrors the same op |
| Q3 | Should sb warn when one ticket gets a second live owner (two mains with it in progress, or a todo plus a car from another main)? | (a) No: the lookup shows `conflict` when asked. (b) Yes: one notice to the workspace's tower when the server sees it at its capacity look, once per ticket per day. | **(a)** now. (b) is a new watcher on a hot path; revisit if the lookup shows conflicts in practice |

## Decisions (2026-12-09)

- Q1: **(d)**. The boss chose 「只在互信到派工的裝置間問單張票」: a point query for one ticket id, answered only between devices that trust each other at `dispatch`; the board still never carries ticket ids. Slices 1 to 4 (local lookup) ship first.
- Q2: **(a)**, decided by the coordinator (ordering): the GUI search is its own slice after 1 to 4, with screenshots.
- Q3: **(a)**, decided by the coordinator: no unsolicited warning; the lookup's `conflict` flag covers it, and no watcher is added to a hot path.

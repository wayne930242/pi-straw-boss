# Remote machines: one page to see, close and stop

The boss, 2026-12-31: 「skylink 我現在多少覺得有點不受控，從我這端很不好控制。」
He runs work on two unattended computers. He cannot tell what runs there, who started it, what it got from his Mac, or whether a stop worked.
Since 2027-01-01 he pauses work there instead of stopping it or taking it back: [one pause](2027-01-01-one-pause.md) decides wherever both speak of it.
This spec gives him the page 「遠端機器」 on today's Straw Link. A new core on those computers comes later and replaces only how a machine ends work and proves it (`WorkEnder`, section 3).
The frames are approved (`~/.pi/agent/scratch/skylink/frames/review.md`, `png/`); their texts are the page's texts, but for the list at the end of section 7.
"Machine" is an unattended device, "Mac" the attended one that shows the page. Code was read at 3a43dbfca (0.209.0); section 11 says what reading settled and what it did not.

## 0. Rules for all of it
- **No new sight or power.** List, switch, pause, end and force go only to a device that is attended, on the roster, at `dispatch`, and has `operate: "box"` in the machine's own policy. Then the machine runs `checkOperate` (`src/server/operatescope.ts`) for each piece with that piece's owner, at arrival and again before it acts: a team's piece also needs its sender to be an admin of that team now. The owner is the origin's `team`, else what `ownerOf(…, settled)` answers, and it is kept in the piece once it has answered. A piece that fails this, or whose owner could not be read yet, is only a number, without title or 掛起.
  The boss's Mac is an attended admin of both teams today, and the inventory gives it `box` on both machines, so for him that number is 0. A colleague without the grant keeps what he has: the ally card and `unit-stop` for mains opened for him.
- **The boss's hand only.** Switch, pauses and ends come from the page, a paired phone or `/boss`. No agent tool offers them. The box duty keeps its timed drain.
- **Only unattended machines** keep the records and gates of sections 1 to 3. Work on the Mac itself does not change.
- **Never a guess.** A fact that no record holds is shown as missing.
- **No new relay kind.** Requests are new ops of the pool codec (`src/link/pool.ts`), which ride the queued `tower` kind. They carry `round`: `sendPool` refuses an op without it while any teammate's caps are older than 2 hours, so a colleague's sleeping computer would block a pause. Today's `cancel` has that fault.
- **Two caps,** `machine.v1` and `handoff.v1`. `CAPS_FEATURES` holds 27 of 32 places, 28 with `hello`, so later abilities get none: the list says what its machine can do, `can: ["intake","pause","finish"]`, and `force` with [slice 6 of one pause](2027-01-01-one-pause.md#12-slices). `handoff.v1` is not a word in `can`, because a list goes only to a granted device while anyone at `dispatch` may post: the two machines post to each other without that grant, so a cap is all their sender can read.

## 1. The list
### A piece of work
A row is a **piece**: what one top-level session (main, worker, ally run) or one job does, from start to end.
Its id, `w_` and ten base32 characters, is made at the start and never used again. A session that finishes and later takes something else starts a new piece, so a late request cannot reach later work.
A piece opens with its item, message, job or ticket; for a main with none of these at the first tool call or `!` command of a turn (`src/workgate.ts`). A handover, rotation, move, park or wake keeps it; it follows the lineage (`src/pool/lineage.ts`). It keeps every session and owner id it ever had, each with its birth, in `owners`.
Work taken while a piece is open joins it as a part. The row shows the first title and counts the rest; if the parts have different senders, it says so, and the opened piece, 全部掛起 and the question before 結束 name all of them.
Helpers count inside the row, from `MainFacts.workers`. The tower service, the head and a main with nothing open are no pieces.

**When it ends.** While its session is there, a piece ends when its last item is finished, or after 10 minutes with no turn, question, helper, monitor, or open item, ticket or todo. When the session or run goes, `dead.ts` says how, and what has nothing to bring it back ends:

| How it went | The piece |
|---|---|
| closed on purpose; left by `/quit`, `/new`, `/resume` or `/fork` (`closed`, `quit`) | ends; but a `quit` that left only waiting todos (`ended.waits`) stays open until `handclose.ts` has put the main away or dropped the mark |
| put away (`parked`); handed over, rotated or moved (`handed`) | stays open; the 10 minutes do not run; it goes on with the wake or the successor |
| crash, kill, closed pane, reboot (`restoring`, `dead`) | `away`: open, with what was last known. It can be revived or adopted, and paused. The 10 minutes do not run |
| no move for 24 hours (`stale`), unusable file (`invalid`), or refused a revive by `roleRefusal` (a main opened for a teammate's device) | ends as lost, by the rule below |
| an ally run or a job, when its own record is ended | ends; as lost if the record says so, or if the run left a message unsettled. The messages it did settle are done all the same, however it ended |
| a worker, quiet for 10 minutes without its final report | ends as lost |

Nothing ends as lost while Herdr's recovery window is open (`recovering`), nor before two looks a minute apart have said the same; until then it is `away`. `roleRefusal` counts only once `dead.ts` says `dead`, since it bars only sb's own revive: Herdr still brings such a main back after a reboot.
A piece never ends before its last helper and job. If its session was left before that, it stands with them alone and the pi no longer belongs to it, so a pi works for one open piece at most. A session that somebody revives by hand after the end starts a new piece; one that sb revives takes up its own work again, with the same sender.
One file a piece, `<state>/work/<id>.json`, written by `src/work/store.ts` only. An open piece never loses its file; ended ones stay 7 days, one he ended also as long as it holds a ticket.

### Where the sender comes from
The origin `{ kind, team?, teams?, device?, ref?, sent?, parent? }` is written with the piece, before the work starts, from what the code holds then. `ref` is the item, envelope, job or ticket id; `team` is the one the item, message or job came by. Work that is handed on may serve several things: `sent` then names each of them (device and id) in place of `ref`, and `teams` every team they came by in place of `team`.

| Way in | Written by | Origin | The page says |
|---|---|---|---|
| Posted item, its worker | `poolbox.ts`, before `open` | `item`, `from.device` | the tab, from the Mac's sent record |
| Given item, new or running main | `gives.ts`, at `claimItem` | `give`, device | same |
| Link job, pool script | `jobs/ledger.ts`, at the launch | `job`, asking device | same |
| Message (ally run), a main it opens, and a session it passes the message to | `runstart.ts` `beginAlly`, `towerruntool.ts` | `message`, device; a session at work takes it as a part of its open piece. What `ally_escalate` passes on keeps its ids in the wait (`work`) and joins the main that is told. An answer to a main's own question adds nothing to that main's piece | same |
| Ticket the machine picked up | `reserveTicket` in `pool/tickets.ts` | `ticket` | 機器自己接的票 |
| Anything from the other machine | the rows above | its device id; from slice 2 a push also carries `behind`, the sender of the piece it comes from | that person, else that machine's name |
| One piece hands work to another main there | `opener.ts`, `towergate.ts` | that of the parent's parts that are not settled, and `parent`; `unknown` when they have several senders; with none left, the newest part's. The ids and teams of all these parts go along in every case; a part without a team counts as its piece's team's | the parent's sender |
| A pool item that a session here posts, or a tower posts for one; a wait that a main raises | `pool/store.ts` when the item is made, `linkwaits.ts` with the wait | `work`: whom the poster's parts served that were not settled at that moment, by the pool and the ledgers, with their ids and teams. With none left it is `unknown` and names only the team | the poster's sender |
| A teammate's wait or evidence request that wakes a main | the turn's cause, from the wait's ledger or the run it names | `message` or `job`, device | that device's sender |
| A timer, watch or duty main that starts by itself | the turn's cause | `self` | 機器自己 |
| Typed at the machine | any other `interactive` turn | `hand` | 直接在那台機器上開的 |
| Typed in a terminal view | `operatebox.ts` notes each `input` or enter with device and pane just before the write. The next `input` event of source `interactive`, or `user_bash`, in that pane takes the note, once: within 20 seconds of the write it is his, however late its turn starts. A note not taken by then marks only the first such event after it `unknown`, never `hand`. Messages that an extension sends take none | `operate`, device | 你從終端機畫面開的; for another device its name instead of 你 |
| Anything else | | `unknown` | 來源不明 |

The machine sends no tab name: the Mac finds the tab by `ref` in its sent record (section 4).
Sessions already running at an update get an origin only from a claim's `from`, or an `opened` route that agrees with the pane's `sb_opened_by`. All others are 來源不明.

### Groups
They order the list and 全部掛起. Ticked at the start: 「這台 Mac 送的」 (also `operate` from this Mac) and 「這台機器自己的」 (`ticket`, `self`). Not ticked: one group for each other person or machine, 「直接在那台機器上開的」 (`hand`, since anyone with a login may have typed it), and 「來源不明」. A piece with even one part from a group that is not ticked stands in that group; with several, in the first of them in this order, and the row names the rest.

### The report
`unit-status` gets a fourth field, `work`, only for a granted device with `machine.v1`; today's decoder refuses more than three. It holds `{ at, sb, can, intake, seen, rows, more, hidden, ended, endedMore, things, thingsMore }`.
A row: id, title, parts, origin, project folder name, `since`, state (working, monitoring, queued n, waiting for an answer, put away, away), helpers by name and state, running commands by name and age, `pause` (section 3), what stays (folder, branch, head, commits not on origin, number of uncommitted files).
- **`things`.** What became of each thing the reader itself sent: `{ id, is, at, piece? }`, `is` being `open`, `done` or `lost`. The machine says it from all its pieces in one reading, also those the row list hides, no look has seen yet or another team owns: `open` while any open piece serves the thing, or while it waits there with nobody at it (a wait that is not closed, a pool item nobody has claimed); else as the last of its work ended, for 24 hours. A part that is settled no longer holds the thing open, though its main goes on: an item when it is finished, a standing item's round when it ended well, a wait when it is closed. A part that a main handed on while it had the wait itself ends with its own work, not with that wait; one handed on after the wait closed, or taken over from a piece that had ended, ends with the wait. An item given back waits again; a dropped one is `lost`; when nobody had claimed it, only if no wait, item or message of the thing was settled as done (a main that did the work itself and only went quiet is no such word). Of work that serves several things each ends by itself, as a part of the team it came by and without a title. A standing item is for the thing in its first round only. A wait answered as done is `done`; one that was declined, withdrawn or expired is `lost`, also one older than the 7 days a wait is kept that nobody closed. What a run passed on with `ally_escalate` goes by that wait, not by the run. An item, or a wait that a main raised, is for what was written with it (`work`, "Where the sender comes from"), whatever its poster has done since. One without that, from an older sb or a program that posts by itself, shows nothing. `work` stays on the machine, in the item's sidecar and the ledger; no push and no list carries it. The reader sent it, so it may know that much of a piece it may not see; `piece` goes along only when the reader is shown its row, and never a title, a count or a team. An id that another device sent is nowhere in a list. At most 200, open ones first, then the newest; `thingsMore` counts the rest. Every team's list says the same, so one list is enough and the newest counts, by the machine's clock as the Mac has set it right. By it the Mac also finds the tab of a handed-on piece, when all things it serves are of one.
- **Size.** 48,000 bytes, as `boxreports.ts` keeps: 40 open rows, then those that ended in the last 24 hours. A title is cut at 300 bytes with a mark. `things` has at most 16,000 of them. A list that is too long loses first the further titles of each row, then rows. The rest is counted, open rows in `more` and ended ones in `endedMore`: 「還有 n 件沒列出來」. A paused row always goes.
- **Age.** On a change, at most every 5 seconds, and once a minute. The Mac dates it by its own clock; after 3 minutes without one (`UNITS_FRESH_MS`) the machine is 連不上.
- **Kept.** The Mac writes the last list of each team to `<state>/remote/<device>/list-<team>.json`, so 「最後一份清單 05:52」 outlives a restart. `unitsSeen` is memory only and drops a box after 30 minutes. A team's file goes when this Mac or the machine leaves the team.
- **Teams.** An envelope is sealed for one team. Each piece, a hidden one too, is in exactly one: that of the team that owns it, or the first team of the machine's policy that holds the device. A part that came by another team than the envelope's is counted in the row, without its title and its sender; an id goes along only with the reader's own things. Work handed on for several teams is listed only for an admin of each, by its main's name, since its title may speak of any of them. So the page joins the files by adding rows, `more` and `hidden`. `intake`, `seen` and `can` are the whole machine's in each, and the newest counts. The age is each team's own; the machine is 連不上 when all are too old, and before that the older rows stand under their time.

## 2. No new work
**One rule: a start passes only when it names an open piece and adds no part to it. Everything else is new and is refused while the switch is off.**
Helpers, handovers, revives, wakes of put-away work and forks of a running piece name one, so present work finishes by itself.
The switch is `<state>/intake.json`, `{ v, open, by, at, req }`, written whole and renamed. No file means open; an unreadable one means closed, and the page says so. It is a file of its own because `openBox` starts an unreadable `_box.json` afresh. It has no end time, and no restart, update or reconnection touches it.
`draining()` in `src/boxstart.ts` becomes `admit(stateDir, now, { piece? })`, which reads the switch, the duty's drain, and whether the piece is paused or ending (section 3). The drain keeps its 4 hours and cannot open the switch.

| Path that starts work | Today's drain | With this spec |
|---|---|---|
| Pool push, claim, worker item, pull; given item | covered (`poolwire.ts`, `claimItem`, `poolpull.ts`, `gives.ts`) | same place; a give already begun goes on |
| Link job, pool script, evidence run | covered (`jobrun.ts`, `jobsink.ts`, `pool/cli.ts`, `evidencerun.ts`) | same place |
| Ticket pickup, night wake, `call_tower` with `route`, launch queue | covered (`tickets.ts`, `boxnight.ts`, `claimwatch.ts`, `towergate.ts`, `capwatch.ts`) | same place |
| **Message over the link** | **not covered**: no check in `beginAlly`; `openFor` in `holdinbox.ts` opens a tower | from a device with no open piece there (`away` does not count): an answer by code, no run. With one: a run that may answer and pass it on to that piece; it can open nothing and take no item |
| **A main opened by a tower run** | **not covered**: no check in `opener.ts` | refused in `openHeld`, before anything is made |
| Integrator, train | not covered | pass for a session of that machine, since they land finished work; refused for another device |
| A pi that comes back: revived main or restored pane (`reviver.ts`), revived helper (`childrevive.ts`), moved session (`movehost.ts`) | `boxnight.ts` only; a restore and a helper do not even go through `startPi` | passes while its piece is open and not paused by him; his 繼續 passes too |
| Take-over of a closed main's work (`adopt`); base, main or member opened on its own page (`spawn.ts`) | not covered | refused, with where the switch is |
| **A new turn in an idle main**: message, loop, keyboard | **not covered** | the session gate |

**The session gate.** A turn can begin from many places, and no hook can refuse them all. What counts is that no work is done in it. While the switch is off, sb's `tool_call` hook refuses every tool but reading and answering in a main or member with no open piece; `hygiene.ts` blocks calls that way now. A command typed with `!` is no tool call, so the hook `user_bash` refuses it the same way.
**Not covered, and said in the guide:** a plain message to a session at work still arrives, as talk, and no code can tell whether it asks for more; a bare shell on the machine; a pi started without straw-boss.

**What is on its way.**
- The Mac knows the switch from the list and refuses a post at once: 「agent-tower-01 從 06:20 起不接新工作」. `auto` skips the machine. A push in the relay is refused on arrival with that reason, and the item is open on the Mac again.
- An item received but not begun waits there. The page shows 「對方收下了，還沒開始」 with 「結束」. It starts when he opens the switch.
- **After a reconnection or a start of its server,** the machine sends the op `sync` to each granted device on each team and starts nothing new until it is answered. The answer carries every standing request of that Mac and its newest `intake`, and the machine carries out only those: a pause it read from the queue and does not find there was cancelled. What the answer overtook cannot start later, since a receiver drops an older `seq` (`envelope.ts:132`).
- **Without an answer in 2 minutes** (the Mac sleeps, the relay stays away) the machine goes on by what it has read, and the switch on its disk. It then does carry out a pause, unless it has read a newer `resume` too: he pressed 掛起, so that is the safe side. The 2 minutes count from the first reconnection since that Mac's last answer, so a relay that comes and goes does not stretch them. Work that is open already never waits. `capsOf` keeps `machine.v1` over a restart as it keeps `report.v1`, or the machine would not know whom to ask.
- The page shows the switch as the machine last reported it, and 「等機器收到」 until a list names the request in `seen`.

## 3. Pause and end
The boss, 2027-01-01: 「「收回」應該改成「掛起」，那就要連他自己、todo、和子代理都掛起來。」 So a piece is paused (掛起), and a paused one goes on (繼續) or ends for good (結束). [One pause](2027-01-01-one-pause.md) has the record, the steps in pi and the three ops `pause`, `resume` and `finish`; here stands what the way to another machine adds.

### From asked to confirmed

| Step | Held where | The page |
|---|---|---|
| asked | `<state>/remote/<device>/requests.json` on the Mac: request, piece, when, who | 已要求掛起 06:41; unreachable: 「連不上，連上後立刻執行」 and 「取消」 |
| taken, under way | the park record of its main; `pause.at` in the piece's row is the time of his press | 正在掛起 |
| paused | the same record (`away`); the piece stays open | 掛起, with his time or 等你繼續; 繼續 and 結束 |
| did not stop | the same record (`stuck`): a pi or a helper did not quit | 沒有停下來, the reason in one sentence, and 繼續 |

- **Kept until done.** Each request, `intake` too, has a random id. The list carries in `seen` the ids the machine has taken (the last 50 a device), and the Mac sends an unanswered request again whenever a list comes without its id. It has no age limit, and an id that arrives twice changes nothing. That is safe because it names a piece, not a main: if the piece has ended, the answer is when and how, and nothing is touched. `unit-stop` keeps its 15 minutes, because its handle names a main that may do other work by then.
- **A piece without a file** is answered `unknown`: an open piece never loses its file, so no session works under that id. The page: 「那台機器已經沒有這件工作的紀錄」.
- **Withdrawn** by a newer `resume` that is read first. Once the pause is under way it runs to its end, and the `resume` opens the work again. **Several** are one request a piece. If 「關掉接新工作」 is ticked, `intake` goes first. 「5 件，已掛起 3」 counts the pieces he ticked.
- **Two granted devices:** the newest press counts for a piece, and for the switch the last to arrive; the page names who. On one Mac a newer `intake` replaces the older in `requests.json`, and the machine refuses an older one from the same Mac, as `boxnight.ts` does for the drain.

### What the machine does
Today `closemain.ts` refuses while a turn runs, a helper works, a monitor runs, a dialog is open or messages wait, and `closing.ts:37` while a handover or rotation is unresolved. That guards against an agent's mistake. Here the owner has read what stops with the piece and has decided, so only the handover is waited out.
A main goes through the steps of one pause. A piece that holds no conversation (ally run, job, script) has 結束 only, by `endPiece` in `src/server/endwork.ts` under the piece's lock:
1. Mark the piece `ending`; `admit` then refuses every new session of it. A server that starts goes on here with every such piece.
2. Cancel a job the job's own way; abort the run, and its helpers' turns.
3. After at most 60 seconds look whether its run, job and helpers are gone. Then the piece ends; else it is `held`, with the reason, and looked at again.

**A program that is left** holds up neither a pause nor an end. The opened piece, and the row of an ended one, name it under 「還在跑的程式」. Before slice 6 of one pause nothing signals it.
**Force** comes with [slice 6 of one pause](2027-01-01-one-pause.md#12-slices) as the op `force {piece, program: Ref}`. It acts on one program, never on a piece: the one beside whose name he pressed, if a fresh look still proves it. SIGTERM, 10 seconds, SIGKILL (`src/procs/kill.ts`, each after its identity check). It never signals a pi, nor what `killSet` protects: Herdr, sb, the broker, another live owner.
**Ended work does not come back.** An item it held is dropped, a given one goes home with the reason (`from.ending`), its ticket stays claimed and In Progress until it is closed at the source, and `claimwatch.ts` refuses `team_work` `start` and `pickup` for that ticket. `pickup` only reads, but it hands a tower all it needs to go on.
**What stays:** branch, commits and files. Neither pause nor end removes a worktree, not even a clean one.

### The proof
This part is built with [slice 6 of one pause](2027-01-01-one-pause.md#12-slices). It says which program may be signalled; a pause and an end do not wait for it. Until then the list is that of one pause, by descent and owner marker. It uses the owner registry (`src/server/procs.ts`, `killset.ts`).
Today every pi with a pane puts `STRAW_BOSS_OWNER=pi-<pid>` into its environment (`hygiene.ts`), and what it starts carries it, detached or not; Linux shows it in `/proc/<pid>/environ`. That names a process, not a piece: a pid comes again after a reboot, and one main does many pieces.
So there is a second marker, `SB_WORK=<piece id>`, read by the same code (`src/procs/marker.ts`). A pi can change its environment for what it starts later, as a train does now (`hygiene.ts:264`): it sets the marker when its piece opens, before the first tool runs, and takes it out when the piece ends. A helper gets the piece in the answer to its `procs-hello`, and its first tool call waits for that; ally runs and jobs get it at the start (`runkids.ts`, `jobrun.ts`). If the server does not answer, the call goes on and the piece is marked as not fully seen. What serves everybody does not carry it: `SB_WORK` joins `IDENTITY` in `src/server/client.ts`, and `left` skips the shared services that `killSet` protects (the sb server, the intercom broker), which a pi may have started during a piece.
On a machine a main registers as an owner too, with `role: "main"`, so that the tick keeps its descendants, also those init adopted. When a main ends by itself, this owner is not reaped: its long-running programs live on as now.
`left` joins the processes with the piece's marker and, for every id in `owners`, the descendants, the last snapshot and orphans in the linked worktrees, but none that carries another piece's marker. So it finds the server that a main started before it handed over.
**What may be signalled** is proven to be the piece's: it carries the piece's marker, whose id never comes again, or [slice 6 of one pause](2027-01-01-one-pause.md#12-slices) proves it for a pi in `owners` (seen below it with the same start, or its `pi-<pid>` marker and begun while that pi lived). An orphan found by its folder alone is named without a button.
**Where it cannot know** it answers `{ known: false, why }`, and the row says so under 掛起 or the end:
- the piece began before the update or is not fully seen, or the process table could not be read;
- a program was used whose work runs outside tree and environment. `src/heavy/outside.ts` knows them (`worksOutside`: docker, podman, gradle's java, bazel, sccache, dotnet and more); a second set there, `LEAVES`, adds `systemd-run`, `systemctl`, `at`, `crontab`, `ssh`, `tmux`, `screen` and `herdr`. The gate notes such a name in a command, and each tick looks for one among the owner's descendants, so `make up` that calls docker is noted as well. The page: 「它開的程式都停了。它用過 docker，那裡面還有沒有東西在跑，這裡看不到。」

An unread process table is read again at the next look.
**What it can miss:** a launcher inside a script that comes and goes between two ticks (10 seconds, 30 on a slow machine), and a program that clears its environment, detaches between two ticks and works outside the worktree. So the page says 「看得到的程式都停了」 only where one of those outside programs was used. A core that keeps a closed group for each session (below) finds the program that detaches, clears its environment or comes and goes between two ticks. It does not find what docker, `systemd-run`, `at`, `crontab` or `ssh` runs elsewhere: there `known: false` stays. The guide says so.

### One interface for the new core
```ts
/** One for each place a piece lies in: core's sessions, sb's own children (ally runs, jobs), panes. */
interface WorkEnder {
  /** Asked, not done: `gone` tells whether its sessions, runs and jobs are. Rejects with a code: `unreachable`, `refused`, `timeout`. */
  end(piece: Piece, signal: AbortSignal): Promise<void>;
  gone(piece: Piece, signal: AbortSignal): Promise<boolean>;
  /** With slice 6 of one pause. */
  force(piece: Piece, program: Ref, signal: AbortSignal): Promise<void>;
  left(piece: Piece, signal: AbortSignal): Promise<{ known: true; rows: Left[] } | { known: false; why: LeftUnknown }>;
}
interface Left { pid: number; startedAt: string; program: string; session?: string; piece?: string }
```
`LeftUnknown` is a code with its values, as every reason here; a place that does not answer in time is `known: false` with `unreachable`. A piece is `known` only when every place it lies in answers so, and the rows are joined.
The new core brings its own `WorkEnder` for the sessions it holds. Records, requests, list and page do not change. What it has to respect:
- **The group belongs to the session**, chosen when its program starts, and one session does many pieces. So `left` asks core for the members and reads `SB_WORK` as well: one with another piece's marker is not left over from this piece and is never signalled for it. One without a marker counts as left, named with its session.
- **A session is ended only by core's `end`,** never by a signal: core takes a signal for a crash and brings the session back. That holds also for a session that dies instead of quitting during the 60 seconds: `end` is sent as soon as it is found lost, so that it stays away.
- **What outlives the session** in its group is signalled by sb, with slice 6, after the identity check of `src/procs/kill.ts`. Core only lists the members, each with its start time, since a pid can be used again, and without its own holder process.
- **After a reboot** core restores its sessions without asking `admit`. For one that is being paused, the gate refuses every tool and the pause goes on. For a request still on its way, the session comes back and is ended after `sync`.
- A session of an earlier boot is answered `known: true` with no rows: nothing outlives a reboot.
- `known: false` for a session opened before groups existed, on macOS, and where the service may not make groups.

### Who is told
- **要你處理:** a piece that did not stop is a row there, from the snapshot's `machines.stuck`, until it does.
- **A colleague** whose work was paused or ended gets the machine's `main-stop` notice (`revoke.ts`) with who and when; for an ended item, `refuse` with that reason.
- **The sending tab** is told once that the boss paused or ended its item, so it neither waits nor sends it again, and once when it goes on.

## 4. What was sent
One record a thing sent, on the Mac: `<state>/remote/<device>/sent/<id>.json`, mode 0600. `id` is the origin's `ref`. It is written before the message leaves; if that fails, nothing is sent. A message gets its id inside `outbox.submit`, so its record is written in that callback, before the envelope is saved; when `holdsend.ts` sends it again as plain `tower`, the record gets the second id too.
Slice 1 writes it with id, tab, title and time, which is what names the sending tab. A message has no title of its own: the start of its text stands for it, at most 300 bytes, in this record on the sender's own computer. Slice 4 adds to the same record: the text in full (title, brief, check, limits, or the message); files by name, size and sha256 with a copy; the commit (sha, subject, branch, on GitHub, not, or not known, size of the bundle); the tab's session, name and project, or 「你」; what sb left out, by name; the machine's receipt (section 5).
**State,** with times: 等對方收下, 對方收下了，還沒開始, 進行中, 掛起 (from its piece's row), 做完, 你結束的 (`stopped`), 退回來了 (`back`, the machine refused it), 中斷了 (`lost`), 已結束 (`ended`). A message is 做完 when the machine says `done` of it, or when its answer came and no later list says otherwise. The machine's own line on a run or a worker that ended without an answer is no answer. Its 進行中, 做完 and 中斷了 are the machine's word in `things` and nothing else: no row, no ended row and no missing one changes a record, and without a word it stays as it was. After `done` only another piece, or work that waits there with nobody at it, makes it 進行中 again.
`ended` is for a thing that was 進行中 and that the newest list no longer names, though its `things` leave nothing out: its piece ended while the Mac heard nothing for longer than the 24 hours a list names it. That it ended is known, and how is not, so it is neither 做完 nor 中斷了.
Limits, accepted:
- A session that hands work straight to another when all its own is settled hands on the newest part's sender and ids, so that thing is open again until the work it handed on ends.
- What an ally run hands on names every message it took, also one it has answered, since an answer may be no more than word that the work is under way.
- A helper opened for a claimed item no longer holds the thing open once that item is finished, when its poster had already answered.
- A main that a run only asked something keeps the thing open until its piece ends, since no record says when it had answered.
- A message to a main at work, and a request that a tower run typed again instead of forwarding it, carry no ids, so the thing goes by the giver alone.
- A run that only sent word that the work is under way, and then crashed, has settled the message: its record does not tell that from an answer.

What a list says changes a record in bounds, since the Mac does not trust a machine: a record keeps 20 states, of which the Mac's own steps go last, a piece that broke off does not go on, and one machine's lists change 2 records a second after the first 100.
What asks for no work there (an answer, a notice, a wait) is listed once a piece names it; a wait is named by its own id. Writers: `pool/away.ts` `pushItem`, `link/holdsend.ts`, `server/jobask.ts`.
**Kept** 90 days, file contents 30 days, 500 MB in all, oldest ended first; unfinished ones always, but for a message or job that no list has named by then. Items from before the update come from their pool record under 「更新前送的，只查得到這些」. Older messages are not listed: only their ids were kept.
**最近發生的事** is `<state>/remote/<device>/events.jsonl`: sends, starts, ends, pauses, switches, the machine lost (連不上這台機器) and back, and one line a visit through the terminal view, without the keys. 30 days or 1 MB; the page shows 30. What a machine says of its own work has a part of both, and never pushes out what the Mac noted.
**Nothing is taken back.** Work that has begun is paused or ended where it is; its branch and files stay there. A thing nobody there has begun has 結束 only, which drops it on the Mac and sends `cancel`, now with `round`; a later ack gets `cancel` too. A message can be ended until a run has read it; then its piece offers the buttons. 結束 on an item in a piece with other parts asks first and names each of them by its title.

## 5. Handoff, nothing lost (todo #214)
**Lost today.** 0.209.0 refuses `brief` and `files` where it would drop them, but `brief` still goes only with `to` or `worker`, and `files` only with `to`. `pushBodyOf` silently cuts the title to 200 bytes (66 Chinese characters), the poster's name to 40 and the evidence to 5. `gives.ts` writes files that no prompt names; a new main gets neither title nor check, a running main only the title. `prepareWorktree` starts from origin, so from an old commit if origin is behind the Mac.

### What travels
`pool post` takes `brief`, `files` and `commit` in every form with `device`, also with `move`. `files` takes paths too; sb reads them, binary included.
- **Commit.** By default the HEAD of the poster's checkout, if that is the item's project. sb fetches origin; if the commit is not there or the fetch fails, a git bundle of what origin lacks goes along. Uncommitted changes refuse the post by name; `commit: "without-changes"` sends it anyway, and the record lists what stayed.
- **Parts.** The push names every part (`name, kind, bytes, sha256`) and the commit; the brief goes once, not twice. The op `part` carries 45,000 bytes, so base64 stays under `POOL_BODY` (64 KB). At most 8 are unanswered, and an interruption resumes from what the machine holds.
- **Size.** At most 8 MB an item: about 190 messages of the 600 a minute and 12 MB of the 50 MB the relay gives a team. Above that nothing is posted, and the tab reads which part is too large and what to do: push the branch, so that only the sha travels, or leave out a file. sb never pushes a branch itself.

### Received is compared
1. The machine checks each hash, runs `git bundle verify` and fetches into `refs/straw-boss/handoff/<item>`, never into a branch.
2. Its `ack` lists what it holds, read back from disk and git: bytes and hash of brief and files, and the commit.
3. The Mac compares. Equal: `confirm`, and only then may the work start, as now. Not equal: `cancel`, the item is open again, and the row names the difference. `PUSH_ACK_MS` counts from the last part answered.
4. No field is cut on either side: the decoder refuses what is too long, and `pool post` refuses it first (title 200 characters, brief 100,000).

### The work starts from it
- **Worktree.** A new branch starts at the named commit. If the branch is on origin without that commit, the open is refused and the item goes home. Before pi starts, `git merge-base --is-ancestor <commit> HEAD` must hold.
- **A running main** has its own checkout, which sb cannot move. The text names commit and ref; at `finished`, sb returns a report whose sha does not contain it. Only here the check comes after the work.
- **One text by code,** `handoffText(item)`, for worker, new main and running main: id, full title, brief, check, limits, commit, each file with path and size. A brief over 30,000 bytes is a file, and the text gives its path and length.
- **The tower passes the number only.** `tower_send` and `boss_open_main` take `item`, and sb puts the text in.

## 6. What goes out by itself
A switch a machine: `link.quiet: [<device id>]` in the Mac's `config.json`. The team's `share` stays the outer limit.
`presence` and `board` go to the whole team today. While a member is quiet, they go to each of the others by name, and the quiet one gets a `presence` without workspaces and one empty board, which clears its copy.
Off stops names, states, counts, capacity and the work list, not holds, caps and requests. The machine can then no longer ask for items of the Mac's list, and the switch says so.

## 7. The page
Routes in `src/server/machinespage.ts`, contract `src/contracts/machines.ts`, scope `machines` in `src/control.ts` (`remote` is the pairing's):

| Route | What |
|---|---|
| `GET machines` | heads, lists, requests, sent rows without text, events |
| `GET machines/<device>/sent/<id>`, `…/file/<n>` | one record in full; a file as a download, never drawn |
| `POST machines/<device>/…` | `intake {open}`, `pause {pieces, until?, why?, intake?}`, with slice 6 of one pause `force {piece, program}`, `resume {piece, text?}`, `finish {piece}` or `{id}`, `seen`, `share {on}`, `retry` |

A paired phone may use all of them, through the Mac. An operate session may not: `machines/**` is `refused` in `operateroutes.ts`.
`/boss remote [<machine>] [pause|resume|finish|intake on|off]` gives the same as text. On the machine, `/boss remote intake on` opens its own switch, for the day the Mac is lost.
- **Refresh.** The snapshot carries `machines: { running, stuck, rev }`; the page reads again when `rev` changes, without a timer. No row moves while he is on the page; one he ended leaves when he leaves.
- **Text from a machine is data:** checked by schema, cut to its limits, set as text. Reasons travel as codes with values, said in the page's language.
- **Bytes.** `gui/machines.ts` and `machines.css` are a chunk with its own budget row, ceiling 48,000 (the rules page has 46,797). The shared stylesheet has 530 bytes left and gets nothing. The entry needs room first: `ade` is at 100,466 of 100,500, and that ceiling stays. `ademenu.ts` (7,785 bytes of source), needed only when a menu opens, becomes a lazy chunk, and `ruledoor.ts` becomes `pagedoor.ts`, one door for both pages.
- **Phone.** Entry in 更多, two tiles at the top, 掛起 opens the piece first (frame 7), buttons at least 44 px, Back closes one level (`backstack.ts`).
- **Accessibility and languages.** A machine is a section with a heading, a group a list, the switch a `role="switch"`. A step is announced politely, 沒有停下來 as an alert; state is never colour alone. Focus returns to the button, or to the machine's heading if the row is gone. Texts are in the GUI messages, zh-TW as in the frames, and en.

### Not in the frames
The boss sees these with slice 1, as pictures of the built page or as text; each later one again with its slice.
1. 「對方收下了，還沒開始」, a state of a sent item, and 「等機器收到」 at the switch.
2. 「機器回報，已經沒有東西在跑」 in frame 4 goes: it promises more than the machine can see.
3. The docker sentence of section 3, with slice 6 of one pause. Until then a program that is left has no 「強制關掉」 and puts nothing into 要你處理. The frames of [one pause](2027-01-01-one-pause.md) show 掛起, 繼續 and 結束 in place of 停下 and 收回.
4. A piece whose session is gone: 「它的分頁已經不在了，原因不明；它開的程式可能還在跑」 with 「掛起」; and one that ended as lost: 「中斷了，不會自己接著做」.
5. Groups in 全部掛起: 「這台機器自己的」 instead of 「這台機器自己接的票」, 「直接在那台機器上開的」, a group for the other machine, and 「來源不明」.
6. The question before 結束, also when other work stops with it, his own or that of others.
7. 「還有 n 件沒列出來」, 「有 n 件這台 Mac 不能看」, 「那台機器已經沒有這件工作的紀錄」, 「更新前送的，只查得到這些」, and the heads for an old version and a missing grant (section 8).
8. Sending off: 「不送分頁和智慧體的名稱、狀態、數量和工作清單。這台機器也不能再跟這台 Mac 要工作。」

## 8. Versions

| Mac | Machine | What happens |
|---|---|---|
| new | old | Rows from `unit-status`, which lists only its mains: no ally run, no job and no other session. They have no `since` (so that field is optional), and a sender only where `by` names a device. Head: 「這台機器的 straw-boss 太舊，還不能：關掉接新工作、掛起」. What it has is today's 停下, `unit-stop` with its 15 minutes, which never becomes 掛起. 全部掛起 and the switch are off, with that reason. |
| new | new, no grant | 「這台機器沒有讓這台 Mac 看它的工作」, and what this Mac sent. |
| old | new | No new field or op is sent. `unit-stop` and the drain work as now; a closed switch still refuses, with its reason. |
| new | `can` lacks an ability | That control is off and names what is missing. |
| either lacks `handoff.v1` | | A post with files, an unpushed commit or a brief over 30,000 bytes is refused at the Mac and names the machine. A plain one goes the old way: 「這台機器不會回報收到什麼」. |

A machine set back to an older version ignores `intake.json` and takes work again; the Mac sees the missing cap and puts it in 要你處理. Files carry `v: 1`; a reader that meets a newer one shows less and writes nothing.

## 9. What goes away
- `draining()` and its scattered callers' own words: one `admit`.
- For machines with a list: 停下 on the ally card and its 120 seconds of 「stopping…」 (`gui/mainstop.ts`), which only guessed, and the own output of `/boss link units` and `stop`, which answer as `/boss remote`. Both stay for a colleague without the grant.
- The second copy of the brief, the silent cuts, the two hand-written prompts in `poolbox.ts` and `gives.ts`, and the message that asks a holder to stop dropped work (now 結束).

## 10. Slices
Each is useful and released alone. Each runs `npm run check:fast` and its named tests, which fail today, and brings its guide page and `commands.md` in both languages.

**1. See.** Pieces, origins, list, the small sent record, page with heads, rows and events. A button that is not built is not drawn. Rows have no `pause`, `can` is empty, `intake` and `seen` are not sent, and `/boss remote` only shows; `behind`, `sync` and `SB_WORK` come with the slices that use them.
- Files, the piece: `src/work/{piece,store}.ts`, `src/workgate.ts` (opens it), `src/{closing,opener}.ts`, `src/server/{deadwatch,poolbox,gives,runstart,runend,towerruntool,towergate,operatebox}.ts`, `src/jobs/ledger.ts`, `src/pool/tickets.ts`.
- Files, list and page: `src/server/{worklist,machinespage,sentrecord,jobask}.ts`, `src/contracts/machines.ts`, `src/link/{kinds,unitstatus,holddialogs,holdertypes,holdsend}.ts`, `src/pool/away.ts`, `src/{control,operateroutes,commands,bossremote}.ts`, `gui/{machines,pagedoor,ade,adelist,adephone,ademenu}.ts`, `gui/machines.css`, `scripts/budgets.mjs`.
- Check: `tests/work-origin.test.ts`, each way in gives its origin, an older session `unknown`, a colleague's turn an hour after the boss's keys `hand`; `tests/work-end.test.ts`, one case a row of the table in section 1; after a reboot a main idle for 24 hours and one opened for a device are `away` until Herdr's recovery is over, and keep their piece when it brings them back; a `/quit` with only waiting todos keeps its piece; a 12-minute turn without a todo stays open; `tests/work-list.test.ts`, a given item's main and a self-picked ticket are listed, nothing without the grant, a team's piece only as a number for a `box` device that is no admin of that team, two teams' lists join after a restart of the Mac, 48,000 bytes, three fields for an old decoder. Real machine: each list matches the machine's own terminal; an item, a message and an own ticket name the right sender.

**2. No new work.** Switch and gates.
- Files: `src/{intake,workgate,boxstart,opener,spawn,reviver,childrevive}.ts`, the callers of `draining`, `src/server/{runstart,opentower,movehost}.ts`, `src/link/{pool,holdinbox,holder,holdsend}.ts`, `gui/machines.ts`.
- Check: `tests/intake-gate.test.ts`, one case a row of section 2, closed for 5 hours and over a restart; an item queued before the closing request does not start after a reconnection, and without an answer own tickets go on after 2 minutes; an older `intake` does not undo a newer one; `!` in an idle main is refused; one case reads the source and names every `startPi`, `pane run` and `pane restore` that starts a pi without `admit`. Real machine: closed overnight with tickets waiting; the running piece finishes, nothing starts, also after a reboot.

**3. Pause and end.** One, all, withdraw, 要你處理, the colleague's notice. It is slice 5 of [one pause](2027-01-01-one-pause.md#12-slices), which names its files and tests, and needs slices 2 and 4 there. Of its cases these come from here:
- Check: `tests/pause-piece.test.ts`, a request 16 minutes old is carried out, also with a teammate's caps stale; one for an ended piece leaves the main's next piece alone; a pause whose `resume` the answer to `sync` overtook stops nothing, and without an answer one already read is carried out; after `/new` in the same pi, or with a pid used again, the other piece is not touched; an ended ticket is still claimed 31 minutes later, and `start` and `pickup` are refused. Real machine, Linux: a piece with a helper and a monitor, and a pause asked while the network is off. Processes are checked over ssh, not on the page.
- Later, with slice 6 there: force and the proof of section 3. A server started before a handover is found; `docker` is named, also inside a script; a `setsid` child is forced.

**4. Sent record.**
- Files: `src/server/{sentrecord,remotefiles,jobask,poolbox}.ts`, `src/pool/{away,drop,post}.ts`, `src/link/holdsend.ts`, `gui/machines.ts`.
- Check: `tests/sent-record.test.ts`, a post, a message and a job leave a full record before the send; 結束 on an item not begun drops it on both sides, also when its ack comes later; a mixed piece asks first and tells the others. Real machine: the record of an item sent, paused and ended there names each step with its time.

**5. Handoff.** `handoff.v1`; closes todo #214.
- Files: `src/pool/{handoff,bundle,give,fields,tool,switch}.ts`, `src/link/pool.ts`, `src/server/{gives,workeropen,poolbox,linkwaitsops,runtools}.ts`, `src/workerhandoff.ts`.
- Check: `tests/handoff.test.ts`, a brief of 3,000 Chinese characters, a title of 150, three files (one binary) and an unpushed commit arrive equal at a worker, a new main, a running main and by a moved todo; a changed byte sends it home; a lost part is sent again; 8 MB and one byte is refused at the Mac; an origin branch behind the commit refuses the open. Real machine: the same item over the real relay, with sb restarted there halfway.

**6. What goes out by itself.** `src/link/{config,holdboard,service}.ts`, `gui/machines.ts`.
- Check: `tests/link-quiet.test.ts`, the quiet machine's envelopes hold no name, the other member's are unchanged. Real machine: its `tower_list` shows no tab of the Mac.

Update the machines before the Mac: an old Mac loses nothing, and the page finds its controls at once. Slices 2, 3 and 5 decide what may run, die or be overwritten, so each gets a fresh reviewer; the wire of 1 and 5 is also reviewed for hostile input, since the Mac does not trust a machine.

## 11. Settled by reading, and still open
- **Settled:** `tool_call` fires for every tool: codemode's nested calls use the same hook (pi 1.12.0, `dist/core/agent-session.js:485-506`), MCP calls too (`docs/mcp.md`, Permissions).
- **Settled:** quitting pi ends its monitors (pi-todo-monitor 0.5.0): each has its own process group (`monitor-manager.ts:237`), which gets SIGTERM and after 5 seconds SIGKILL (`:452`, `:467`). If its database does not answer, the commands are left running on purpose (`jobs/runner.ts:54`), and `left` finds them.
- **Settled:** no sign says that a backlog has been read: `applying` covers one chunk (`src/link/sse.ts:319-321`), and only an attended device asks for it (`linkwaitsops.ts:119`). Hence `sync`, whose answer names all that stands, so it rests on no order of the relay's queue.
- **Settled:** `MainFacts.kids` is no list of helpers in work: it holds the pane subagents with an id, ended ones too (`capops.ts:52`). The row counts from `workers`.
- **Open,** slice 1: the bytes freed in `ade` (no GUI was built here); whether `workers` names helpers of helpers; that `policy.json` on both machines says what the inventory says (`operate: box` for the boss's Mac).

## 12. Questions for the owner
None blocks slice 1; the spec takes the default.
1. The ticket of work he ended stays In Progress in the tracker, so that no machine picks it up again. Default: yes, and the page says so.
2. Where sb cannot see everything (docker and the like), the row says so and nothing waits for it. Default: yes.

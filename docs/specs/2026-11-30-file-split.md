# Splitting the oversized files (todo #162)

Status: plan only, no code changed.
Base: `origin/main` at `1efc0101` (0.126.0, with `feat/boss-rotate` merged).
Every line number below is at that commit.

The boss, 2026-11-29: 「等等，我有一個兩千行以上的文件？這樣等等需要補一輪重構椰」 and 「重構請也注意有沒有結構沒切好的問題，包括有沒有 clean」.

## Intent

No file in `src/` passes 1,100 lines, each new module holds one responsibility, and a test keeps it that way.
The audit also covers dependency direction, import cycles, duplicated logic and dead code (`~/.pi/agent/rules/clean-architecture.md`).
The moves change no behaviour.
The two behaviour bugs the audit found get their own commits, each with a red test (section 4).

| File | Lines | Shape |
|---|---|---|
| `src/server/runs.ts` | 2128 | one 1,699-line closure, `createRuns` (429) |
| `src/link/holder.ts` | 2031 | one 1,714-line class, `LinkHolder` (317) |
| `src/server/towers.ts` | 1540 | one 1,289-line closure, `createTowers` (251) |
| `src/host/herdr/herdr.ts` | 1230 | copied from pi-herdr-agents `f1590cb`, unchanged since |
| `src/server/main.ts` | 872 | `runServer` (154), 719 lines |
| `src/server/client.ts` | 829 | the requester's server lifecycle |
| `src/server/carbook.ts` | 813 | `CarBook` (238) |
| `src/server/linkwaits.ts` | 746 | `createLinkWaits` (176) |

## 1. Findings

Tools: `npx madge --circular --extensions ts src` (madge 8.0.0), plus an import-graph walk that tells type-only imports from value imports the way `tests/pure-imports.test.ts` reads them (`verbatimModuleSyntax`: `import { type A }` still loads its module).

### F1. God objects in the four targets

- `src/server/runs.ts:429` `createRuns` keeps thirteen mutable maps and counters (438-445: `services`, `byToken`, `byRun`, `blocked`, `confirms`, `confirmCalls`, `heldRuns`, `restored`, `slots`, `pendingTakeovers`, `herdrLostAt`, `watcher`, `stopped`) shared by about 90 inner functions across ten concerns.
  The file already names them with section rules: events 462, wake 480, ally runs 753, the end of a run 898, watching 1129, claims 1279, the run's requests 1396, timers 1617, services 1635, then a 413-line `api` object (1715-2127).
- `src/link/holder.ts:317` `LinkHolder` keeps 27 private state fields (318-363) for ten concerns, with section rules: start and stop 394, receiving 629, the roster 811, the inbox and the towers 862, sending 1144, caps 1258, confirms 1317, dialogs 1398, presence 1667, the work board 1712 (which also holds the alerts and views, 1903-2031).
- `src/server/towers.ts:251` `createTowers`: sections runs 300, the identity 429, tokens 553, finding the tab 594, the start 858, ensure-tower 1047, the head tower 1180 (with the 137-line `runToolFor`, 1242), then the 141-line `api` (1400-1540).
- `src/host/herdr/herdr.ts` mixes four concerns: tab and pane placement (53-74, 110-181, 203-492, 1045-1092), worktree provisioning (75-109, 182-202, 493-652, 788-878), the opened primary workspace's claim and report (653-787, 879-1044), and screen and key IO (1093-1189).

### F2. Type coupling: one strongly connected set of 103 modules

Counting type-only imports, 103 modules form one cycle set (madge prints 104 cycles for it).
Its hubs are the types the four targets define next to their implementation:

- `server/runs.ts` types are imported by 10 modules: `link/unitstatus.ts`, `server/allyledger.ts`, `server/allyport.ts`, `server/revoke.ts`, `server/standin.ts`, `server/standing.ts`, `server/towerstow.ts`, `server/unitstop.ts`, `towerprompt/serversource.ts`, `towerprompt/source.ts`.
- `link/holder.ts` types are imported by 15: `bosslink.ts`, `bossopen.ts`, `link/admin.ts`, `link/guiport.ts`, `link/remotelist.ts`, `link/runtime.ts`, `net.ts`, `server/linkwaitsops.ts`, `server/linkwatch.ts`, `server/operatebox.ts`, `server/operatehost.ts`, `server/runtools.ts`, `server/towers.ts`, `server/unitstop.ts`, `server/watchesops.ts`.
- `server/towers.ts` types are imported by 8: `server/capops.ts`, `entrycmds.ts`, `headcmds.ts`, `linkwaitsops.ts`, `opentower.ts`, `stallops.ts`, `towerpanel.ts`, `watchops.ts`.
- `towerprompt/source.ts:1` imports `ServiceState` from `server/runs.ts`, while ten server modules take `Locale` and `localeOf` through the re-exports at `towerprompt/messages.ts:7,9` (F4), so the server and the tower prompt import each other.

Type-only cycles cost nothing at run time, but every change to a target's types touches the whole set.
Moving the types to leaf modules (`runtypes.ts`, `holdertypes.ts`, `towertypes.ts`) cuts the hubs.

### F3. Runtime import cycles (value imports): five

| Cycle | Edges | Fix (commit) |
|---|---|---|
| `link/device.ts` ↔ `link/crypto.ts` | `device.ts:3` takes `equalBytes`, `sha256`, …; `crypto.ts:3` takes `idOk` (`device.ts:26`) | `idOk` moves to `crypto.ts` (S3) |
| `opener.ts` ↔ `reviver.ts` | `opener.ts:15,22` take `reviveMain`; `reviver.ts:13` takes `MAIN_WAIT_MS`, `MAX_OPENED_MAINS`, `OpenLimitError` (`opener.ts:28-37`) | the three move to `openlimits.ts`, `opener.ts` re-exports them (S3) |
| `control.ts` ↔ `headroutes.ts` | `control.ts:22` takes `headRoutes`, …; `headroutes.ts:1` takes `runRoute` (`control.ts:125`), `Reply`, `TowerPanel` | `runRoute` and its two types move to `towerroute.ts` (S3) |
| `server/workerally.ts` ↔ `server/workerresume.ts` | `workerally.ts:10` takes `resumeWorker`; `workerresume.ts:9` takes `gate`, `turnOfDoor`, `WorkerRepeat` | the three move to `server/workergate.ts` (S3) |
| `server/delegate.ts` ↔ `server/towermemory.ts` | `delegate.ts:2` takes `cut`; `towermemory.ts:14` takes `BOSS_ONLY_KINDS` | `cut` moves to `server/phrase.ts` (S4) |

### F4. Dependency direction

Rule modules (gates, text, protocol) should not reach the IO layers: `node:fs`, `node:child_process`, `node:net`, `node:http`, `exe.mjs`, the Herdr client `src/herdr.ts`.

- `server/typegate.ts:20` value-imports `SEAT_LABEL` and `ServiceKind` from `src/herdr.ts`, the Herdr CLI and socket client.
  AGENTS.md makes `typegate.ts` the one pure decision table for F10; its graph now includes the socket client.
- `link/routing.ts:3` and `link/holder.ts:13` take `isSub` and `isHead` (pure predicates on Herdr data) from the same client.
  `src/herdr.ts` (270 lines) holds the Herdr data types, labels, marks and predicates (9-28, 65-111) beside the client (34-53, 113-270), so every reader of a label loads the client.
- `src/herdr.ts:55-63` `towerModel` and `headModel` read `config.json` inside the Herdr client.
- `link/holder.ts:29` imports `towerRunsEnabled` from `server/towerruns.ts` and reads `config.json` from disk on each drain (890, 973).
  The link layer reaches into the server's config instead of taking it as an option.
- Ten server modules take the locale through the tower prompt's text module (`towerprompt/messages.ts:7,9` re-export `../locale.ts`): `server/towers.ts:58`, `head.ts:7`, `cli.ts:28`, `linkwaitsops.ts:6` (values) and `towerbrief.ts:9`, `waitpress.ts:3`, `towermemory.ts:5`, `headside.ts:8`, `headbrief.ts:2`, `waitlist.ts:4` (types).
- Modules whose header says pure but which reach IO by value imports:
  - `procs/killset.ts:1-2` ("Pure") reaches `exe.mjs` through `procs/table.ts:3` and `node:fs` through `procs/worktree.ts:1`, for the pure helpers `descendants`, `isOrphan`, `refOf`, `sameProc` (`table.ts:26-27,86-89`) and `under`, `rootOfRemoved` (`worktree.ts:68-77`).
  - `procs/guard.ts:1,3` ("Pure text work") imports `node:os` and `procs/table.ts` (`programOf`).
  - `server/operatescope.ts:5,7` ("pure functions over facts the caller reads") holds `storeOwnerWorld` (159-169), which reads run records and routes from disk; its one caller is `server/operatewire.ts:43`.
  - `server/askmirror.ts:4` ("Pure") takes `oneLine` from `server/askstore.ts`, the store with `node:fs`.
  - `server/waitcard.ts:2` ("pure checks") and `boardauto.ts:2` ("Pure") take `clean` and `BOARD` from `board.ts`, which does file IO (`board.ts:2`).
  - `autostate.ts:6` says "Pure: no clock, no network" and reads files (`autostate.ts:2,67,138`); the comment is accurate but the claim reads wider than it is.
- Passing today, with nothing to keep them so: `boardplan.ts`, `carline.ts`, `link/operate.ts`, `planowner.ts`, `server/headgate.ts`, `train/accept.ts`, `train/carfacts.ts`, `train/cars.ts`, `train/spec.ts`, `train/waits.ts`, `waitbudget.ts`, `workerslip.ts`.

### F5. Mixed responsibilities in the 700-900 line files

- `server/main.ts:154` `runServer` is the composition root and also the tower command router: `towerCommand` (468-583) routes 38 commands inline, while the same kind of table lives in `entrycmds.ts` (`entryReply`) and `headcmds.ts` (`headCommand`).
  The start protocol (171-330) and the subsystem wiring (627-790) belong in the root.
- `server/carbook.ts:238` `CarBook` holds two things: the car registry and its states (`register` 361 to `expiredForward` 626), and the git landing checks with the server's mirror (`remoteOf` 285 to `appNamesOf` 328, `trainLive` 638 to `dropMirror` 804, helpers 28-237: `safeUrl`, `reachClass`, `sshCommand`, `strangeConfig`, `inspectMirror`).
- `server/client.ts`: one concern (how a requester finds, starts, restarts and stops the server).
  The verdicts `decide` (312), `heldText` (770), `stateOf` (779), `detachWarning` (823) are pure and testable apart; a split is optional.
- `server/linkwaits.ts:176` `createLinkWaits`: one concern, the wait router (its header, 20-30). No split.
- `board.ts` mixes the board's text cleaning (`BOARD` 12, `clean` 63, `cleanText` 82) with its files (F4).

### F6. Duplicated logic

- `phrase` (control characters out, whitespace folded, cut to `max`) is copied byte for byte in 7 server files: `guihost.ts:133`, `towers.ts:91`, `runs.ts:419`, `main.ts:152`, `runevents.ts:15`, `stallwatch.ts:94`, `headside.ts:27`; `askstore.ts:36` `oneLine` is the same with a default `max`.
  Three variants differ: `autowatch.ts:158` cuts by code point, `automode.ts:54` keeps control characters, `procsops.ts:14` takes an Error.
- `cut` (cut by code point with an ellipsis) is copied in `headbrief.ts:43`, `towerbrief.ts:64`, `waitlist.ts:43`, and exported from `towermemory.ts:70`.
- `iso` is copied in `runs.ts:420`, `autowatch.ts:161`, `carnotices.ts:29`, `carbook.ts:122`, and exported from `towermemory.ts:68`.
- `isObject` is copied in 8 top-level files (`fork.ts:38`, `forkimport.ts:15`, `forkmain.ts:31`, `forktext.ts:12`, `owed.ts:18`, `todoledger.ts:10`, …).
  Left alone: five of them are boss-rotate's and boss-fork's files (section 6).
- `runs.ts:577-587` `conversationOf` and `588-597` `headConversationOf` repeat the pointer read and the options of `resumable`/`headResume`; they move together into `runconv.ts` (R3), which keeps both.

### F7. Dead code

- `host/herdr/herdr.ts:1190-1230` `withMockHerdrExec` and `__herdrTest__`: no file imports them (the upstream tests were not copied).
- `host/herdr/herdr-cli.ts:91-96,242-247` the exec swap `swapHerdrExecForTest` and `herdrExecForTest`, reachable only from that hook; `herdrExec` (104) and `herdrExecAsync` (143) still check it on every call.

### F8. Tests that pin private state

They read fields through `as unknown as`, so a move of the field moves the test's path:

- `tests/link-holder.test.ts:970` (`wakes`), `tests/link-ally.test.ts:256` (`replyFellBack`, `offered`), `tests/link-unattended-dialogs.test.ts:227` (`dialogViews`): these fields move (H4, H5).
- `tests/link-capacity.test.ts:87`, `link-holds.test.ts:104`, `link-holder.test.ts:932`, `link-unit-stop-wire.test.ts:211`, `link-waits-holder.test.ts:145` (`runs`) and `link-runtime.test.ts:502` (`o`): these fields stay on `LinkHolder`.

### F9. No size guard below the top level

`tests/imports.test.ts` (74-) budgets `src/*.ts` (named figures and "the rest"), `src/trust/`, and named `src/server/` files.
Nothing budgets `src/link/`, `src/host/`, `src/train/`, `src/procs/`, `src/towerprompt/`, or `src/lan/` (except `lan/access.ts`), and a server file without a figure has none: `runs.ts` grew to 2,128 and `holder.ts` to 2,031 with no test failing.

## 2. The new modules

### How a closure is split

`createRuns` and `createTowers` are closures whose inner functions share mutable state and call each other both ways (`finish` pokes the next wake; a wake's `launch` calls `finish`).
The repository's way of splitting such a thing is a factory over a port (`createHoldOps(port)` in `link/holdops.ts`, `createRunProcs` in `server/runprocs.ts`, `createAllyLedger` in `server/allyledger.ts`).
The plan uses it with two rules:

- **One core object.** `createRunCore(o)` (and `createTowersCore`) owns the state.
  The maps stay maps; the `let` counters become fields of one object (`c.n.slots`, `c.n.stopped`), because a module cannot share a `let`.
- **A late-bound hub for the calls that go both ways.** The core carries `hub: RunHub`, an interface of the functions one part calls in another (`finish`, `poke`, `release`, `launch`, `terminate`, …).
  Each factory reads `c.hub.finish(...)` at call time; the composing function fills the hub once with `Object.assign(c.hub, start, end, calls)` before anything runs.
  No factory imports a sibling factory, so the files form no runtime cycle; only the composing file imports them all.

Function bodies move unchanged but for these substitutions, which the diff of each commit shows line by line: a counter read as `c.n.x`, a cross-part call as `c.hub.f(...)`, and an option as `c.o.x`.

A class (`LinkHolder`) is split into collaborator classes that take a `HolderCore` port, as `TeamAdmin` (`link/admin.ts`) already is.
`this.x` of a core member becomes `this.c.x`; the holder keeps one-line delegating methods, so its public API and every test call stay as they are.

### 2.1 `src/server/runs.ts` (2128) → seven files

| Module | Responsibility | Exported API | Moves from `runs.ts` | Est. lines |
|---|---|---|---|---|
| `server/runtypes.ts` | the run hub's types, type imports only | `Timers` (interface), `ConversationStatus`, `LocalRunRow`, `RUNS_SHOWN`, `ServiceState`, `Notice`, `ServiceStatus`, `AllyItem`, `ThreadRow`, `AllyPort`, `ServiceRef`, `RunSignal`, `RunsOptions`, `ClaimRequest`, `Peer`, `ClaimReply`, and the family's own `Active`, `Svc` | 42-79 (interface), 97-218, 235-418, 423-428 | 330 |
| `server/runcore.ts` | the shared state, the seams with their defaults, and the helpers that touch state only | `TIMERS`, `runTimersFor`, `runsStopMs`, `createRunCore(o): RunCore`, `RunCore`, `RunHub` | 80-96, 219-234, 420-421, 430-479, 893-896, 1099, 1117-1128, 1398-1414 | 210 |
| `server/runconv.ts` | the boss conversation: its pointer, its turns, its status | `createRunConv(c)`: `bossWake`, `conversationOf`, `headConversationOf`, `bossTurn`, `keepPointer`, `settlePointer`, `holdFresh`, `markFresh`, `markBossIn`, `conversationStatus` | 575-597, 1540-1587, 1697-1706 | 110 |
| `server/runstart.ts` | starting runs: the wake, the local start in the pane or as a child, ally runs, the `wakeAfter` timer, the process-table proof | `createRunStart(c)`: `poke`, `release`, `begin`, `proveEmpty`, `launch`, `pokeAlly`, `markAllies`, `allyPaneHeld`, `schedule` | 480-574, 598-892, 1617-1634 | 440 |
| `server/runend.ts` | supervising and ending runs: quit, escalate, the end's records, held runs, the watch | `createRunEnd(c)`: `terminate`, `escalate`, `gone`, `finish`, `graceOut`, `callStarted`, `callEnded`, `ensureWatcher`, `tick` | 898-1098, 1100-1116, 1129-1278 | 380 |
| `server/runcalls.ts` | what a run's pi asks: claim, trust, pane role, poll, taken, acted, done, present, release | `createRunCalls(c)`: `claim`, `trust`, `paneRole`, `poll`, `taken`, `acted`, `done`, `present`, `releaseRun`, `closeBossRun`, `bossOver` | 1279-1395, 1415-1539, 1588-1616 | 290 |
| `server/runs.ts` | composition and the hub's API | `createRuns`, `Runs`, and `export type` of the public names above | 1-41, 429, 1635-1696, 1707-2128 | 560 |

`phrase` (419) is the shared `server/phrase.ts` one by then (S4).
`ledger` and the run-process helpers (`createRunProcs`, 895) live on the core, since the start, the end, the calls and the API all use them.

### 2.2 `src/server/towers.ts` (1540) → seven files

| Module | Responsibility | Exported API | Moves from `towers.ts` | Est. lines |
|---|---|---|---|---|
| `server/towertypes.ts` | the tower service's types | `TowersOptions`, `Ensured`, `TowerRow`, `Towers`, and the family's own `Live` | 93-250 | 165 |
| `server/towercore.ts` | the services, the flags and timers, the digest and dead watch, small predicates | `createTowersCore(o): TowersCore`, `TowersHub`, the constants 79-90 | 79-90, 252-298, 422-427 | 130 |
| `server/towerref.ts` | what the run hub sees of one service, and the ally port | `createTowerRef(c)`: `refOf`, `workspaceOf`, `allyPort`, `conversationLines` | 300-403 | 120 |
| `server/toweridentity.ts` | the pi-intercom identity and the pane tokens | `createTowerIdentity(c)`: `wire`, `register`, `reconnect`, `release`, `publish`, `yieldTo`, `markAnswered` | 429-592 | 170 |
| `server/towerseat.ts` | finding the tab and proving the seat: locate, prove, lose, renew, reconcile, stow | `createTowerSeat(c)`: `locate`, `prove`, `voidSeat`, `unseat`, `herdrChanged`, `holds`, `proven`, `lose`, `closable`, `renew`, `reconcile`, `unstow`, `untab`, `look`, `reseat`, `stow` | 594-857 | 270 |
| `server/towerstart.ts` | adopting, starting and retiring services, and ensure-tower | `createTowerStart(c)`: `residentOf`, `adopt`, `convertRoles`, `begin`, `activate`, `retire`, `answer`, `openFor`, `openHeadless`, `ensure` | 858-1179 | 330 |
| `server/towerruntool.ts` | the tools a run calls, done as the tower identity, and a headless run's approval | `createTowerRunTool(c)`: `runToolFor`, `runApproveFor` | 1240-1381 | 155 |
| `server/towers.ts` | composition (`runs`, `gate`, `standing`, `head`, `revoker`, `unitStop`, `workerEnds`), `need`, `row`, `mains`, auto mode, the `api` | `createTowers`, and `export type` of the public names | 1-78, 251, 404-421, 1180-1239, 1382-1540 | 430 |

### 2.3 `src/link/holder.ts` (2031) → seven files

| Module | Responsibility | Exported API | Moves from `holder.ts` | Est. lines |
|---|---|---|---|---|
| `link/holdertypes.ts` | the holder's options, views, wire results and timing constants, and the `HolderCore` port | `RelayPort`, `HolderOptions`, `OperateIn`, `OperateSendError`, `UnitStopInput`, `STOP_MODES`, `STOP_MAX_AGE_MS`, `UnitStopResult`, `ConfirmRequestInput`, `ConfirmView`, `SendRequest`, `SendResult`, `AlertKind`, `LinkAlert`, `AllyBase`, `DeviceUnits`, `LinkSummary`, `LinkView`, `STUCK_MS`, `AllyDevice`, `AllyTeam`, `AllyBoardEntry`, `AllyCapacity`, `AllyBoard`, `CAPS_FEATURES`, `CAPS_STALE_MS`, `capsList`, `POST_WAIT_MS`, `refusal`, `TeamRun`, `HolderCore` | 37-316 | 310 |
| `link/holddialogs.ts` | confirms and dialogs across devices, notices, unit status and unit stop | `class HolderDialogs`: `requestConfirm`, `forgetConfirm`, `takeConfirmRequest`, `takeConfirmAnswer`, `confirmRequests`, `answerConfirm`, `policyOf`, `dialogControllers`, `isAdmin`, `member`, `controllersKnown`, `deviceOnline`, `sendDialog`, `sendUnitStatus`, `sendLive`, `takeUnitStatus`, `takeNotice`, `memberLabel`, `takeDialogOpen`, `takeDialogClose`, `takeDialogAnswer`, `takeUnitStop`, `requestUnitStop`, `dialogRequests`, `answerDialog`; state `asked`, `confirms`, `dialogViews`, `notices` | 1317-1666 | 370 |
| `link/holdsend.ts` | sending to a teammate, caps, and the membership reads | `class HolderSend`: `send`, `lastSentTo`, `capsOf`, `capsFor`, `sendCaps`, `servedFor`, `rosterKnown`, `isMember`; state `lastSent`, `fellBack` | 1144-1316 | 195 |
| `link/holdinbox.ts` | the inbox and the towers: drain, offers, wakes, opens, stuck notices, replies that fell back | `class TowerInbox`: `drain`, `taken`, `delivered`, `wakeOf`, `wakeHides`, `waitingFor`, `purgeThreads`, `noteReplyFallback`; state `draining`, `again`, `offered`, `opening`, `openEnded`, `wakes`, `wakingFor`, `waiting`, `deliveredIds`, `stuckTold`, `replyFellBack` | 775-780, 862-1143 | 310 |
| `link/holdboard.ts` | presence and the work board sent to and read from teammates | `class HolderBoard`: `sendPresence`, `list`, `sendBoards`, `allySeen`, `boards`, `compareHead`; state `holdMissing` | 1667-1908 | 260 |
| `link/holdview.ts` | what the GUI reads: alerts, units, summary, view | `class HolderView`: `alerts`, `unitsSeen`, `summary`, `view` | 1909-2002 | 110 |
| `link/holder.ts` | the class: state that every part shares, start and stop, receiving, the roster, the one-line delegators, the device's identity | `LinkHolder`, and `export type` / re-export of the public names | 1-36, 317-774, 781-861, 2003-2031 | 690 |

`HolderCore` is what the parts need of the holder: `o`, `now`, `runs()`, `device()`, `running()`, `loadTeam`, `tellOnce`, `thread`, `operateListed`, `admin`, `stopped`, `bornAt`, and `waiting()` (the inbox's waiting messages, which caps and the board read: the holder's field until H5, the inbox's after).
The parts are made in the constructor in this order: send, dialogs (it uses `send.capsOf`), inbox (`dialogs.sendDialog`), board (send, dialogs, inbox), view (all), so no part calls into one made after it, and the commits extract them in the same order.

### 2.4 `src/host/herdr/herdr.ts` (1230) → four files

Each new file keeps the first line `// Copied from pi-herdr-agents f1590cb (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md.` and adds `Split from herdr.ts.`; NOTICE.md's sentence "Each copied file names its source in its first line" stays true.

| Module | Responsibility | Exported API | Moves from `herdr.ts` | Est. lines |
|---|---|---|---|---|
| `host/herdr/herdr-tabs.ts` | tabs and panes for a child: the agents tab, grouped surfaces, splits | `createHerdrSurface`, `createHerdrGroupedSurface`, `createHerdrSurfaceSplit`, and for the other two files `mutate`, `placementPanes`, `agentsTabs`, `getHerdrCurrentPaneInfo` | 53-74, 110-181, 203-492, 1045-1092 | 450 |
| `host/herdr/herdr-primary.ts` | the opened primary workspace: snapshots, claims, the report | `OPENED_PRIMARY_*`, `openedPrimaryWorkspaceNote`, `reportOpenedPrimaryWorkspace`, and for the worktree file `readHerdrWorktreeSource`, `openedPrimaryClaim`, `snapshotFailure` | 653-787, 879-1044 | 310 |
| `host/herdr/herdr-worktree.ts` | worktrees: create, list, remove, recover, keep their tab | `HerdrWorktreeSurface`, `HerdrWorktreeInfo`, `HerdrWorktreeCreateError`, `parseHerdrWorktreeList`, `buildWorktreeRemoveArgs`, `removeHerdrWorktree`, `listHerdrWorktrees`, `createHerdrWorktree` | 75-109, 182-202, 493-652, 788-878 | 330 |
| `host/herdr/herdr.ts` | screen and keys | `readHerdrScreen`, `readHerdrScreenAsync`, `sendHerdrCommand`, `sendHerdrKeys`, `sendHerdrEscape`, `closeHerdrSurface`, `renameHerdrTab`, `renameHerdrWorkspace`, `focusHerdrWorkspace` | 1093-1189 | 115 |

Dependencies run one way: worktree → tabs, worktree → primary, screen → tabs.
`terminal.ts` and `herdr-surface-provider.ts`, the only importers, import from the new files directly; `herdr.ts` re-exports nothing.

### 2.5 The 700-900 line files

Optional, after the four targets (phase M):

- `server/main.ts`: `towerCommand` (468-583) moves to `server/towerroutes.ts` as `towerReply(towers, deps, request)`, the shape of `entryReply` in `entrycmds.ts`. `main.ts` keeps the call on its line 462. About 872 → 760.
- `server/carbook.ts`: the git landing checks and the mirror move to `server/carlanding.ts` (`class CarLanding` over `BookDeps`: `remoteOf`, `appRemotesOf`, `appNamesOf`, `trainLive`, `landed`, `checkLanded`, `unlanded`, `baseOf`, `withBase`, `dropMirror`, and the helpers 28-237). About 813 → 470 + 360.
- `server/client.ts`: `decide`, `heldText`, `stateOf`, `detachWarning`, `endCommand` (pure) may move to `server/clientverdict.ts`; `spawnDetached` stays, since `tests/exe.test.ts:137` names `src/server/client.ts` for its spawn.
- `server/linkwaits.ts`: no split.

## 3. Commits

Every commit is green on its own: `npm run check` and its test set below pass, and nothing else changes.
Each phase ends with one full `npm test` on the phase's last commit (a join), recorded in the todo.
A move commit changes no test assertion; a test changes only where the table says (a path to a private field, a file name a test reads).
Every move commit greps for comments that name a moved function by its old file (`runs.ts \`finish\``) and updates them in the same commit.

Test sets, each run as `npm run test:one -- $SET` (file counts at `1efc0101`; SHAPE goes with every set):

```bash
RUNS=$(grep -lE 'tower-world.ts"|src/server/runs.ts"|requeue-rig.ts"' tests/*.test.ts)                                         # 88 files
TOWERS=$(grep -lE 'tower-world.ts"|server-world.ts"|src/server/towers.ts"' tests/*.test.ts)                                     # 120 files
HOLDER=$(grep -lE 'src/link/holder.ts"|src/link/service.ts"|operate-box-world.ts"|src/link/runtime.ts"' tests/*.test.ts)       # 32 files
HOST=$(grep -lE 'src/host/|host-fake.ts"' tests/*.test.ts)                                                                      # 13 files
SHAPE="tests/imports.test.ts tests/pure-imports.test.ts tests/exe.test.ts"
```

### Phase X: the host's Herdr file (independent; may run in its own worktree beside the rest)

| # | Commit | Kind | Tests |
|---|---|---|---|
| X1 | `chore(host): drop the copied test hook no sb test uses` (F7: `withMockHerdrExec`, `__herdrTest__`, the exec swap in `herdr-cli.ts`) | deletion | check, HOST, SHAPE |
| X2 | `refactor(host): move the opened primary workspace to herdr-primary.ts` | move | check, HOST, SHAPE |
| X3 | `refactor(host): move worktree provisioning to herdr-worktree.ts` | move | check, HOST, SHAPE |
| X4 | `refactor(host): move tab and pane placement to herdr-tabs.ts` | move | check, HOST, SHAPE |

The host's Herdr code has no unit tests of its own in sb (F7); `npm run check` (every moved symbol is typed), `tests/host-pack.test.ts` (the packed extension loads) and `tests/host-surface.test.ts` are the evidence.

### Phase S: structure fixes that move code (no behaviour change)

All of phase S comes before the runs, towers and holder moves, so the moved code already imports the shared helpers and the model module.
They run in the order S2, S3, S4, S1, S5, S6, S7, S8 (S3's last cycle and S6 use S4's `server/phrase.ts`).
A new top-level file gets a figure of its own in `tests/imports.test.ts` (the table at 423 or 512) and joins the `apart` list (513), so the budget's "rest" (685) only shrinks and its figure is not edited (section 6).

| # | Commit | Touches | Tests |
|---|---|---|---|
| S1 | `refactor: the Herdr data model in herdrmodel.ts, apart from the client` (F4: types, labels, marks, predicates of `src/herdr.ts:9-28,65-111`; `herdr.ts` re-exports them, so its 100 importers stay as they are; `typegate.ts`, `link/routing.ts`, `link/holder.ts` import `herdrmodel.ts`) | `src/herdrmodel.ts` (new, with a figure of its own), `src/herdr.ts`, the three importers | check, SHAPE, TOWERS |
| S2 | `refactor(server): take the locale from locale.ts, not the tower prompt` (F4) | the ten server files of F4, `towerprompt/messages.ts` (its re-exports go when nothing else uses them) | check, SHAPE, TOWERS |
| S3 | `refactor: break the five runtime import cycles` (F3), one commit per cycle | `link/crypto.ts`, `link/device.ts`; `opener.ts`, `reviver.ts`, new `openlimits.ts`; `control.ts`, `headroutes.ts`, new `towerroute.ts`; `server/workerally.ts`, `server/workerresume.ts`, new `server/workergate.ts`; `server/delegate.ts`, `server/towermemory.ts` (with S4) | check, SHAPE, and the tests importing each file |
| S4 | `refactor(server): one phrase, cut and iso in server/phrase.ts` (F6: the seven identical `phrase` copies, `oneLine` as `phrase` with its default, the three identical `cut` copies, `towermemory.ts`'s `cut` and `iso`) | the files listed in F6, less the three variants | check, SHAPE, TOWERS |
| S5 | `refactor(procs): the pure process and path helpers apart from the table and disk reads` (F4: `procs/proc.ts` with `Proc`, `refOf`, `sameProc`, `programOf`, `isOrphan`, `descendants`; `procs/paths.ts` with `under`, `rootOfRemoved`) | `procs/*` | check, SHAPE, `tests/*proc*.test.ts` `tests/hygiene*.test.ts` |
| S6 | `refactor(board): the board's text rules in boardtext.ts` (F4: `BOARD`, `clean`, `cleanText`; `board.ts` re-exports them) | `board.ts`, `boardtext.ts` (new), `boardauto.ts`, `server/waitcard.ts`, `server/askmirror.ts` (to `server/phrase.ts`) | check, SHAPE, `tests/board*.test.ts` |
| S7 | `refactor(operate): storeOwnerWorld beside its one caller` (F4: `operatescope.ts:159-169` to `operatewire.ts`) | `server/operatescope.ts`, `server/operatewire.ts` | check, SHAPE, `tests/*operate*.test.ts` |
| S8 | `refactor(link): the holder takes towerRuns from its options` (F4: `HolderOptions.runsOn()`, given by `server/main.ts` through `link/service.ts`; the holder imports nothing of `server/`) | `link/holder.ts`, `link/service.ts`, `server/main.ts` | check, SHAPE, HOLDER |

### Phase R: `server/runs.ts`

| # | Commit | Tests |
|---|---|---|
| R1 | `refactor(runs): move the run hub's types to runtypes.ts` (the 10 type importers of F2 import `runtypes.ts`; `runs.ts` re-exports the public names for the tests) | check, SHAPE, RUNS |
| R2 | `refactor(runs): the hub's state and helpers in one core (runcore.ts)` (the `let` counters become `c.n.*`; `createRuns` reads the rest from the core) | check, SHAPE, RUNS |
| R3 | `refactor(runs): move the boss conversation to runconv.ts` | check, SHAPE, RUNS |
| R4 | `refactor(runs): move the end and the watch of a run to runend.ts` (the hub appears here) | check, SHAPE, RUNS |
| R5 | `refactor(runs): move the start of runs to runstart.ts`; `tests/imports.test.ts:1319` reads `src/server/runstart.ts` for `launchKid`; `docs/how-it-works.md:3647` and its twin line say `runstart.ts` for the process-table proof; AGENTS.md's typegate note names `runstart.ts` beside `runs.ts` | check, SHAPE, RUNS |
| R6 | `refactor(runs): move a run's requests to runcalls.ts` | check, SHAPE, RUNS |
| R7 | `refactor(runs): tests import the run types from runtypes.ts` (the re-exports in `runs.ts` go) | check, SHAPE, RUNS |

Join: full `npm test`; `npm --prefix site run check` for the how-it-works line.

### Phase T: `server/towers.ts`

| # | Commit | Tests |
|---|---|---|
| T1 | `refactor(towers): move the tower service's types to towertypes.ts` (the 8 type importers of F2 move with it) | check, SHAPE, TOWERS |
| T2 | `refactor(towers): the service's state and predicates in one core (towercore.ts)` | check, SHAPE, TOWERS |
| T3 | `refactor(towers): move the run hub's view of a service to towerref.ts` | check, SHAPE, TOWERS |
| T4 | `refactor(towers): move the identity and tokens to toweridentity.ts` | check, SHAPE, TOWERS |
| T5 | `refactor(towers): move finding the tab and the seat proof to towerseat.ts` | check, SHAPE, TOWERS |
| T6 | `refactor(towers): move the start and ensure-tower to towerstart.ts` | check, SHAPE, TOWERS |
| T7 | `refactor(towers): move the run tools to towerruntool.ts` | check, SHAPE, TOWERS |

Each T commit lowers `towers.ts`'s figure in `tests/imports.test.ts:815` to the measured count ("Cap = measured", as the file's other notes do).
`tests/pure-imports.test.ts:112` keeps `src/server/towers.ts` as an entry; the new modules are reached from it.
Join: full `npm test`.

### Phase H: `link/holder.ts`

| # | Commit | Tests |
|---|---|---|
| H1 | `refactor(link): move the holder's types and constants to holdertypes.ts` (the 15 type importers of F2 and `link/service.ts` move with it; `holder.ts` re-exports the public names for the 30 test files) | check, SHAPE, HOLDER |
| H2 | `refactor(link): the holder's parts read a HolderCore port` (the port and its implementation on `LinkHolder`; nothing moves yet) | check, SHAPE, HOLDER |
| H3 | `refactor(link): move sending, caps and membership reads to holdsend.ts` | check, SHAPE, HOLDER |
| H4 | `refactor(link): move confirms and dialogs across devices to holddialogs.ts`; `tests/link-unattended-dialogs.test.ts:227` reads `dialogs.dialogViews` | check, SHAPE, HOLDER |
| H5 | `refactor(link): move the inbox and the towers to holdinbox.ts`; `tests/link-holder.test.ts:970` reads `inbox.wakes`, `tests/link-ally.test.ts:256` reads `inbox.replyFellBack` and `inbox.offered` | check, SHAPE, HOLDER |
| H6 | `refactor(link): move presence and the work board to holdboard.ts` | check, SHAPE, HOLDER |
| H7 | `refactor(link): move the alerts and views to holdview.ts` | check, SHAPE, HOLDER |
| H8 | `refactor(link): tests import the holder's types from holdertypes.ts` (the re-exports that only tests used go; `OperateSendError`, `refusal` and the other values `link/service.ts` takes are imported from `holdertypes.ts` there) | check, SHAPE, HOLDER |

Join: full `npm test`.

### Phase M (optional): the 700-900 line files

M1 `refactor(server): the tower commands in towerroutes.ts`, M2 `refactor(server): the car landing checks in carlanding.ts`, M3 (optional) `refactor(server): the requester's verdicts in clientverdict.ts`.
Tests: check, SHAPE, TOWERS for M1; check, SHAPE, `$(grep -l 'train-car-rig.ts"\|src/server/carbook.ts"' tests/*.test.ts)` for M2; check, SHAPE, `$(grep -l 'src/server/client.ts"' tests/*.test.ts)` for M3.

### Phase G: the guards (last)

| # | Commit | Tests |
|---|---|---|
| G1 | `test: no file in src passes 1,100 lines` (section 5) | SHAPE |
| G2 | `test: rule modules reach no IO, and src has no runtime import cycle` (section 5) | SHAPE |

Join: full `npm test` on the last commit.

### Order

X (any time, own worktree) · S2, S3, S4, S1, S5-S8 · B1, B2 · R1-R7 · T1-T7 · H1-H8 · M · G1-G2.

R before T: `towers.ts` imports `runs.ts`'s types and factory, and T3's `towerref.ts` is written against `runtypes.ts`.
H after T: H1 changes the type import of `server/towers.ts:48` (`UnitStopInput`), which T rewrites.
Phases R, T and H each write `server/` or `link/` files the others import, so they are sequential on one branch; only X is independent.

## 4. Behaviour fixes (each its own commit, red test first)

### B1. A refused start does not hand its slot to a waiting service

`server/runs.ts:520-574` `begin` takes a slot (`slots++`, 525) before the settings check and the seat proof.
When either refuses (the settings check at 534-546, the seat proof at 552-559) it gives the slot back (`slots--`, 538 and 554) but never calls `release()` (517).
A service that found the slots full meanwhile is in `blocked` (524, `blocked.add`) and is poked by nobody: it waits until another run ends (`finish` calls `release`, 1025) or a new event reaches it.
`beginAlly` releases in all three of its refusals (805-807, 820-822, 831-833).

- Red test (`tests/server-tower-runs.test.ts`, beside "towerRuns.max bounds the pi runs", 516): a `TowerWorld` with `runMax = 1` and two workspaces A and B with an event each; A's settings check is held (`settingsHold`) while B's wake finds the slot taken; A's check then fails (`settingsError`, cleared after); B must start its run within the wake delay with no new event. It fails on `1efc0101`.
- Fix: `release()` after each `slots--` in `begin`.
- Commit: `fix(runs): a start refused by the settings check or the seat proof frees its slot for a waiting service`, before R1, so the moves carry the fixed code and the new test guards them.
- If the test passes on `main` the bug is not real and B1 is dropped.

### B2. `phrase` can cut a surrogate pair in two

The seven `phrase` copies and `oneLine` (F6) cut with `.slice(0, max)` on UTF-16 units, so a notice, a log field or a status line cut inside an emoji ends in a lone surrogate, which the page draws as U+FFFD.
`autowatch.ts:158` already cuts by code point (`Array.from(...).slice`).

- Red test (`tests/phrase.test.ts`, new): `phrase("a😀", 2)` is `"a"` (today `"a\ud83d"`), and a 300-unit cut of text with emoji at the boundary has no lone surrogate.
- Fix: one change in `server/phrase.ts` (after S4), cutting by code point as `autowatch.ts` does; `autowatch.ts` then takes the shared one.
- Commit: `fix(server): phrase cuts whole characters`.

Not behaviour fixes, and kept out of the moves: the dead hook (X1, deletion only) and the dependency fixes S1-S8 (code moves, no logic change).

## 5. Guards

### G1. A line budget for every source file

In `tests/imports.test.ts`, a new test beside "the TypeScript source stays within its size budgets" (74):

```ts
test("no file in src passes 1,100 lines (docs/specs/2026-11-30-file-split.md)", () => {
	const files: string[] = [];
	const walk = (dir: string) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|mts|mjs)$/.test(e.name) && !/\.d\.m?ts$/.test(e.name) && files.push(join(dir, e.name)); };
	walk("src");
	const over = files.map((file) => [file, readFileSync(join(root, file), "utf8").trimEnd().split("\n").length] as const).filter(([, n]) => n > 1100);
	assert.deepEqual(over, [], "split a file by responsibility before it passes 1,100 lines");
});
```

It counts lines the way `count` does (74-75) and covers every directory F9 names.
The figures already in the file stay; this is the ceiling under them.
After phase H the largest file is `server/main.ts` (872; about 760 after M1), so the guard has room and fails at once on the next 2,000-line file.

### G2. Dependency direction and runtime cycles

In `tests/pure-imports.test.ts`, which already walks value imports (`valueImports`, `bannedFrom`), two tests:

- **Rule modules reach no IO.** For each module in a list, walking its value imports reaches none of `node:fs`, `node:fs/promises`, `node:child_process`, `node:net`, `node:http`, `node:https`, `node:os`, `src/exe.mjs`, `src/herdr.ts`.
  The list: the twelve modules that pass today (F4) and the ones S1, S3, S5-S7 make pass: `server/typegate.ts`, `server/headgate.ts`, `server/operatescope.ts`, `server/askmirror.ts`, `server/waitcard.ts`, `boardauto.ts`, `boardplan.ts`, `carline.ts`, `planowner.ts`, `waitbudget.ts`, `workerslip.ts`, `link/operate.ts`, `procs/killset.ts`, `procs/guard.ts` (`node:os` allowed for `homedir` until it takes the home as an argument), `train/accept.ts`, `train/carfacts.ts`, `train/cars.ts`, `train/spec.ts`, `train/waits.ts`.
  A new rule module joins the list in the commit that adds it.
- **No runtime import cycle in src.** Tarjan's strongly connected components over the value-import graph of `src/` (type-only imports left out, as `valueImports` does) finds no component of more than one file. It passes once S3 lands.

Type-only cycles are not guarded: the set of 103 shrinks with R1, T1 and H1, and a ceiling on it would only be a number to raise.

## 6. Conflicts with work in flight

- **`feat/boss-rotate`** landed on `origin/main` (0.126.0, `1efc0101`) while this plan was written; the plan is based on it.
  It touched `src/server/towers.ts` (the `rotatedTo` import at 66 and one line of the `memory` route at 1426); both stay in `towers.ts` (its import block and its `api`).
  No commit here touches `membership.ts`, `election.ts`, `rotate.ts`, `rotatestart.ts`, `rotationmarks.ts`, `roles.ts`, `fork.ts`, `forkmain.ts`, `guard.ts`, `state.ts`, `session.ts`, `stillruns.ts`, `teamwork.ts`, `tools.ts`, `waitask.ts`, `wrapup.ts`, `link/hooks.ts`, `server/ledger.ts`, so review follow-ups there do not collide; that is why F6's `isObject` copies are left alone.
  The one shared file is `server/waitpress.ts`, where S2 changes the type import on line 3 and boss-rotate changed the press's successor lines; a follow-up there rebases with a one-line conflict at most.
- **`feat/trainguard-moves`** (worktree `feat-trainguard-moves`, uncommitted on `9b3c7e88`) changes `src/trainguard.ts`, `tests/train-guard-move.test.ts`, `docs/how-it-works.md`, its twin, and `docs/specs/2026-11-30-boss-fork.md`.
  No commit here touches `trainguard.ts`.
  Two things meet it:
  - The budget's "rest" (`tests/imports.test.ts:685`) counts `trainguard.ts`, so that branch will move the rest figure. No commit here edits that figure: the new top-level files (S1 `herdrmodel.ts`, S3 `openlimits.ts` and `towerroute.ts`, S6 `boardtext.ts`) get figures of their own and join `apart`, so the rest only shrinks. The figures they add are in other lines of the file.
  - `docs/how-it-works.zh-TW.md`'s first line names the English commit it mirrors; R5 changes one English line and its twin. If `feat/trainguard-moves` has not landed when R5 is made, R5 leaves the twin's marker alone and the drift to the batch pass (AGENTS.md allows that), so the two branches do not both rewrite line 1.
- **`tests/imports.test.ts`** is the one file every phase touches (T lowers `towers.ts`'s figure at 815, R5 changes 1319, G1 adds a test).
  Those edits are single lines far apart; G1 adds its test as a new block, not inside the 600-line budget test.
- Before each phase: `git fetch`, rebase onto `origin/main`, and `git branch -r --no-merged origin/main` with `git diff --name-only` against the phase's files, since new branches may have started.

## Risks and open questions

- **R2 and T2 are the one mechanical rewrite**: the counters become `c.n.*`. A missed `slots` would not compile (`let` gone), so `npm run check` catches it; a counter read in a closure that captured it by value is the only silent risk, and none of the counters is captured that way today (each is read where it is used).
- **The hub is late-bound**: a call made before `Object.assign(c.hub, …)` would throw. The composing function fills the hub before it returns the API and before any timer starts; `attach` is the first caller and runs after.
- **Upstream copy**: `host/herdr/herdr.ts` was copied once (`b0a7d5aa`) and has not changed since; splitting it makes a future re-copy a by-function merge. The plan splits it, since the boss's rule is per file in `src/`; if the host is to track pi-herdr-agents again, split it in the fork first and copy the result.
- **Re-exports**: R1 and H1 keep `export type` re-exports so the move commits leave tests untouched; R7 and H8 remove them. `src/herdr.ts` keeps re-exporting `herdrmodel.ts` (S1), since its 100 importers include the boss-rotate files above.
- **Estimated line counts** are from the ranges; each commit records the measured ones.

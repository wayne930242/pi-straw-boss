# Tower direct: code delivers, the tower wakes only when no owner is found

Status: Phase 1 built on `feat/tower-direct-1`, Phase 2 on `feat/tower-direct-2`, and Phase 3's tasks 3.2 to 3.4 on `feat/tower-direct-3` (all 0.135.0); 3.1 and 3.5 wait until every device of the boss runs 0.135. Phase 2 builds on `fix/route-body` (the route guidance rides on the call's own queue event).

## Decision

The boss, 2026-12-02, chose 「照建議：程式碼先轉，塔台只在找不到人時才醒（分段做）」. The tower is a switchboard. The sb server delivers by code every message whose recipient code can determine. A tower run wakes only when:

- no owner is found, or more than one owner fits;
- judgment is needed: opening or reviving a main, `main_died`, `main_closed`, capacity incidents, friction reports;
- the boss talks to it.

Agents keep calling `call_tower` with the same `why` and fields. Only the delivery changes, so a main on an older Straw Boss keeps working unchanged.

## What the load is

`server.log` from 2026-11-26 13:06 UTC to 2026-12-02 (one rotated file, about 6 days): 1,583 local tower runs (`run-start ... kind=local`), 229 to 356 per full UTC day. The evidence the boss saw counts what work-on alone sent in 7 days:

| Sent to the tower | Count | What the tower did |
|---|---|---|
| car slips (`why=shared`) | 773 | `boss_open_main role:"integrator"`; the door forwarded it |
| `blocked` with `waitsOn` | 112 | `tower_send {device, waitsOn.event}`; code copies device, owner, what |
| other `blocked` | 226 | mostly a wait card for the boss |
| milestones | 592 | already recorded only (`tower-gate-quiet`) |

The evidence leaves out two mechanical sources that are as large (see Measurement):

- **Trains.** The trainboard holds 169 `moldplan-center` trains for these days. Each wakes the tower at least twice: the integrator's `train:` manifest (open), and the train's done milestone (close).
- **Car-notice escalations.** 91 `cars-escalate` lines: a car notice whose coordinator could not be told becomes a `blocked` call to the tower (`src/server/carnotices.ts`).

## Where the change goes

Every local `call_tower` reaches the tower identity's intake, `src/server/toweridentity.ts` (`wire`). The intake routes ally-opened mains and ally answers first, then hands new messages to the gate `core.hub.gate.take` (`src/server/towergate.ts`). The gate records milestones and heads-ups (`sortCall`) and returns `false` for everything else, which the intake queues as a run's event.

A new module, `src/server/towerdirect.ts`, sits in `take()` before `sortCall`, after the in-flight check. It does one of three things:

- returns `false`: not a direct kind, so the existing path runs;
- delivers by code: it receipts the message and marks it seen;
- falls back: it queues the event once, with an sb note on the same event, and the run wakes. This uses the `queue(note)` of `fix/route-body`, generalised from `routeNotice` to `note`.

These rules hold for every direct path:

- **Never lose a message.** A delivery that fails, or a fact that cannot be read (net, apps.json, link holder), falls back to the tower. This is the gate's own rule: "the safe way to be wrong".
- **Receipt last.** The message is receipted only after delivery or queueing. A server that stops before then gets the sender's retry. The retry carries the same base id, so `inflight` and `seen` (`src/server/towerseen.ts`) dedupe it, and the delivery id (`deliveryId`) dedupes it at the receiver.
- **Only local senders.** The intake has already routed a main opened for a teammate's device. A route that aged out is checked again with the two witnesses `runtools.ts` uses: the pane token and `openedAnywhere`.
- **One switch.** `towerRuns.direct` in `<state>/config.json` (`src/server/towerruns.ts`): on unless `false`. Off, every message takes today's path.
- **One log line.** `tower-direct workspace=<ws> kind=<slip|wait|cancel|route> from=<id> outcome=<delivered|refused|fallback> why=<short>`.

## 1. Car slips

**Today.** The gate sends a slip to the tower: `carriesSlip(body)` gives `{ book: false }` in `sortCall`. The run calls `boss_open_main` with `role: "integrator"`. That runs `openIntegrator` in `src/server/runtools.ts`:

1. `slipOf` finds the event among the run's `slipEvents`.
2. `askOpener` calls the opener, `src/opener.ts`, with `role === INTEGRATOR`. The opener:
   - parses the slip (`slipsInText`, `problems`);
   - checks apps.json: `noTrainRefusal`, and `checkoutProject` for the project of the tower workspace's checkout;
   - refuses when integration is off;
   - finds `keptIntegrators` (throws `ForwardAsBefore`) and the ledger projects (`ledgerProjects`);
   - finds `liveIntegrator` (`src/integrator.ts`): one per project on the whole computer, else a refusal;
   - opens one, up to `MAX_OPENED_INTEGRATORS` per workspace.
3. `reach.post` sends the slip text to the integrator as `tower_reply`, stamped `fwd`/`fwd-from`.
4. `forwarded` → `cars.noteForward` (`src/server/carbook.ts`).

The car book then sends `received`, `returned`, `dropped` and `landed` to the slip's `coordinator` itself (`src/server/carnotices.ts`). None of this asks a model. The run's whole contribution is to make the call. On the boss's computer the project `moldplan-center` has one door-opened integrator (`integ moldplan-center`, pane token `sb_opened_by=integ:moldplan-center`), so the door finds it by code today.

**Direct.** A message is a direct slip when all of these hold:

- the header is `call_tower`, `why=shared`;
- no `ROUTED` field;
- the body is not a manifest (`isManifest`);
- `slipsInText(body)` finds at least one slip. This is `slipCallOf` in `src/server/runevents.ts`, exported and reused.

`towerdirect.ts` then:

1. **Checks in code what the tower might have caught by eye.** These checks move from the integrator's `train check` and the receipt checks to the intake:
   - the parse problems the opener already words;
   - `checkSlip` (`src/train/accept.ts`) with the app's `integration.accept` from `readAppIntegration`: head form, tickets, `uat:`, `accept:` form, `departs:`, and acceptance asked of the train;
   - `declarationRefusal` (`src/train/risk.ts`) on `risk:` when the app is budgeted (`sizing(...).budget`) or the slip carries one;
   - the slip's `coordinator` equal to the broker's sender. This is the check `coordinatorWord` makes at receipt in `carbook.ts`.

   The evidence-file and git checks (`checkEvidence`, the head on origin) stay with the integrator's `train check`: they read files and git, and the integrator is their authority. `auth` coverage of `strict` targets also stays with the integrator, because the strict list lives in the project skill, not in apps.json.
   - **Refusal:** the sender gets one line under the tower identity with every reason, waking it (as a refused manifest does today). Nothing is forwarded, and no run starts.
2. **Integration off.** The sender gets "integration is off on this computer", the line `tower-run.md` gives the tower today.
3. **Finds or opens the integrator** through the same opener, with `{ request: body, sender: from.id, role: "integrator" }`. The body of `openIntegrator` and `askOpener` moves into one function, `deliverSlip`, in `towerdirect.ts`. The run's tool and the direct path both call it, so the door has one implementation.
4. **Forwards the slip** as it came, stamped `fwd=<id>`, `fwd-from=<sender>`, `dlv=deliveryId(...)`.
   - A direct slip has no queue event, so `<id>` is the first 16 hex of `sha256(baseId(message.id))`. That is the rule ally answers already use in `towerruntool.ts` (`slipEvents`).
   - It then calls `cars.noteForward` with `to: [integrator]` only after `status === "sent"`.
5. **Tells the sender**, with `noWake` unless it expects a reply: "sb: your car slip went to integ <project> (session …) as it came, stamped with your session; sb sends you received, returned, dropped and landed. No tower run woke."

**When there is no live integrator.** The door opens one, as the tower's call does today. The tower wakes once, with the slip and the door's words on the same event, only when code cannot pick the owner:

- `ForwardAsBefore`: the project keeps per-app integrators of its own, and the run picks one with `tower_reply forward`;
- `liveIntegrator` refuses (two integrators, a marked pane not joined yet, another kind);
- the integrator works in another repository;
- the app's ledger is under another project;
- the opened-integrator limit is reached;
- the open fails;
- the forward is not `sent`.

The run handles it as today. Nothing is queued apart from that event. The tower's run is the queue, which survives a restart (`towerstore.ts`).

**Train manifests** stay with the tower in Phase 1. Phase 3 moves them (see the table below).

## 2. Device waits

**Today.**

1. The main calls `call_tower` with `why: blocked`, `waitsOn {device, owner, what}`. `waitsOnMode` in `src/link/waitcall.ts` resolves the device with `raise: true` (`src/server/linkwaitsops.ts`, `raiserRefusal` in `src/server/allywait.ts`). It then sends the call with header `waits-on=`, `waits-owner=`, `waits-what=`.
2. `ROUTED` in `towergate.ts` queues the call.
3. The run calls `tower_send {device, waitsOn: {event}}`. `towerSendDevice` in `runtools.ts` takes device, owner, what and the raiser from the event. It then:
   - binds the raiser's ask: `asks.open` for a local run (`allywait.ts` uses the same);
   - sends `link {op: "send", wait}`;
   - writes the out wait with `host.waits.sent` (`src/server/linkwaits.ts`).
4. `tower_done` is refused until the event is forwarded (`unforwardedWait` in `runevents.ts`).

The only text the model adds is the message body.

**Precedent.** `forwardOpenedWait` (`src/server/allywait.ts`) already does all of this in code for a main an ally run opened. No run takes the call.

**Direct.** A call with `waits-on=` and no `waits-cancel=yes` (`raisedWait`) goes through a generalised `forwardWait`:

1. resolves the device from the header's short id (`link {op: "device-resolve"}`) and applies `raiserRefusal` again;
2. sends the main's body as it came (see open question 1), with `reply: true`, `awaitsReply`, and the `wait` field;
3. opens the raiser's ask, then writes the link-wait book with `waits.sent` (`event` = the derived id, `raiser` = the sender);
4. tells the raiser in `link_wait_state`: "Your wait L<n> (<what>) went to <device>: …", with the same words as `forwardOpenedWait`; since 2026-12-06 (boss, B1) as a `noWake` note, as are the device's `told` and `carded`: only `taken` and the wait's end wake the raiser.

A device whose build takes no wait field gets the plain text with `[waits on you: …]`, as today (`plain`).

**Falls back to the tower** when:

- the device cannot be resolved (left the team, unknown);
- the link holder is not running;
- the send fails.

The note on the event says which. The run then tells the raiser, or records a wait for the boss, as its prompt says today.

**Withdrawal.** A call with `waits-cancel=yes` needs nothing from the tower: the main already ran `wait-cancel` in `cancelMode` (`waitcall.ts`). Code records it in the logbook as a milestone and wakes nothing. Today it wakes a run whose prompt says "don't forward it".

`standing` (D13, `standingMode`) and `linkWait` answers already go by code. They are unchanged.

## 3. Boss decisions

| `blocked` shape | Today | Direct |
|---|---|---|
| `boss` from an attended main with UI | drawn in the pane by `createBossAsk` (`src/bossask.ts`); the answer is the tool result; no tower | unchanged |
| `boss` under auto mode | `AUTO_NOTE`; the tower answers from its standing instructions or parks it (`autotower.ts`) | **keep**: auto mode is the tower's judgment by design |
| `boss` from a session that cannot draw it (member, train, tower, remote turn, unattended device, no terminal) | goes to the tower as `blocked` with `For the boss: …` (`withBoss`); the tower writes a wait card | **keep**: the card is written for a reader who has not followed the work, in the boss's locale (`waitcard.ts`), and standing instructions shape it (wJQ S1: an unattended box raises no wait card). Phase 3 may turn it into a non-blocking Ask (`askstore.ts`) if the measurement shows volume |
| plain `blocked` (find the owner, friction) | tower | **keep** |
| sb's car-notice `blocked` (coordinator not reachable, `carnotices.ts`) | tower finds the owner or records a wait | Phase 3: code delivers to the coordinator's live successor (handover record, `successorOf` in `src/peertargets.ts`); otherwise **keep** |
| integrator's `blocked` about a `returned` notice sb cannot confirm | tower sends it to the coordinator if live | Phase 3: **code** (a liveness check, then `reach.post`); otherwise **keep** |

The 226 work-on `blocked` calls are mostly the second and third rows plus plain `blocked`. Their split cannot be read from `server.log`, because `tower-event` does not log `why`. Phase 1 adds that field.

## 4. Route

**Today.** For `why=route`, `routed()` in `towergate.ts` builds `routeNotice` (`src/server/topicroute.ts`): the live mains whose topic covers the route (`routeCovered`, `holdsTopic`, `readTopics`), here and in other workspaces. It then queues the call. The run hands the work on with `tower_reply`, or opens a main with a topic. `fix/route-body` puts the notice on the call's own event, so the run can no longer open a main from the notice before the text arrives.

**Direct.** `towerdirect.ts` reads the net and topics the same way, then:

- **The sender's own topic covers the route.** It answers the sender "your topic covers <route>: do it yourself", as the notice tells the run to do today. No run starts.
- **Exactly one live main on this computer covers it** (any workspace, the sender excluded). The full message goes to that main under the tower identity:
  - header `fwd=<derived id>`, `fwd-from=<sender>`, `reply=expected`, kind `tower_reply`;
  - the sender gets "sb: handed your work in <route> to <main> (session …), whose topic covers it", with `noWake`;
  - the hand-off is recorded in the logbook as a new kind, `route` (from, to, route, text cut), so the tower's brief shows it.
- **No covering main, several, or an unreadable net.** The tower wakes with the full text and the notice in one event, as `fix/route-body` does.

**Owed reply.** The receiving main owes the work's result to the original sender, not to the tower. `scanOwed` (`src/owed.ts`) today marks a tower message `tower: true` (answer with `call_tower`). In Phase 2 a tower message whose header carries `fwd-from` is owed to that session instead, answered with an intercom send to it. The owed reminder and the board then show the right asker.

**Mixed version.** A main on an older extension still owes it to the tower. Its answer then arrives as a milestone that the gate records quietly. The result reaches the logbook, not the sender. That is acceptable for the overlap, and it ends when the main restarts.

## 5. Every tower wake today

Sources: `prompts/tower-run.md`, `towergate.ts` (`sortCall`, `classify`), and the notices queued with `runs.notice` (`capops.ts`, `deadwatch.ts`, `stallops.ts`, `poolwatch.ts`, `linkwaits.ts`, `watchops.ts`, `ledgersweep.ts`, `carnotices.ts`, `towerruntool.ts`).

| Wake | Verdict | Phase |
|---|---|---|
| boss message (GUI, tower prompt, `/boss tower`) and boss conversation | keep | |
| head relay (`head=yes relay=boss`); head's own note | keep | |
| another tower's `tower_send` | keep | |
| `blocked` plain, friction report | keep | |
| `blocked` + `boss` that reached the tower | keep (see §3) | |
| `blocked` + `waitsOn` | code | 1 |
| `milestone` + `waits-cancel=yes` | drop the wake (record) | 1 |
| `shared` car slip | code, fallback wake | 1 |
| `shared` train manifest from the integrator | code: `trainOpenOf` in `runtools.ts` already checks everything, then the opener with `role: "train"`, then the answer to the integrator | 3 |
| train's done `milestone` (opened by the integrator, so `sb_opened_by` wakes) | code: close the train pane (`closeMain`) after its done milestone | 3 |
| train's `shared` naming a target, any heads-up clash (`clash:` notice) | keep (already gated) | |
| `milestone` from a main a tower opened (done report) | keep: relay, and decide whether to close | |
| answer from a session the tower asked (`expects.json`) | keep | |
| handover milestone (`handed-to`): close the predecessor | code candidate: close once the successor is live (a timer instead of `wakeAfter: 5`) | 3 |
| integrator idle milestone | keep (close needs the queue judgment) | |
| `why=route` | code, fallback wake | 2 |
| `why=fork` | keep | |
| capacity `under`, `stale`, `under-30m`, `device-silent`, `device-silent-2h` | keep | |
| capacity `quota` ("needs nothing until it resumes") | drop the tower copy; the main's copy stays | 3 |
| `pool_waits`, `pool_held` | keep | |
| `main_died`, `main_closed` | keep | |
| stall notices (`stall:`) | keep | |
| link note no one can take (`note:L<n>`) | keep | |
| auto-mode watch report (`auto-watch:`), parked waits returned | keep | |
| ledger sweep (head) | keep | |
| wait-card press, delegate's answer | keep | |
| "<tool> failed after your run ended" | keep | |
| car-notice `blocked` (coordinator not reachable) | code for a live successor, else keep | 3 |
| integrator's `returned` notice sb cannot confirm | code when the coordinator is live, else keep | 3 |

## 6. Prompts and tools

The wording must be right under both an old and a new server. The server and the tower run's prompt can differ while `upgrade-deferred` holds a restart, so each prompt describes what reaches the run, not what no longer does.

- **`prompts/tower-run.md`**
  - The `waits-on=` bullet becomes: "A `waits-on=` call reaches you when sb could not send it; its note says why. Forward it with `tower_send` `waitsOn.event`, or answer its raiser." The rest of the device bullet stays.
  - The integration exception keeps its instructions, opened by: "A car slip reaches you only when sb could not deliver it; its note says why (kept integrators, two integrators, the opened-integrator limit, a failed open)."
  - The route clause: "A `route` call reaches you when no live main's topic covers it, or several do; sb's guidance is on the same event."
  - Phase 3 removes the slip and `waits-on` texts entirely, once every server of the boss's devices runs Phase 1 (`boss_server` `status` version on each).
- **`prompts/main.md`** seam binding: "Handoff route: `call_tower` `why: shared`; sb delivers the slip to the project's integrator (the tower when it cannot) …". The Escalation route line is unchanged.
- **`prompts/integrator.md`**: "The tower forwards each slip" becomes "Each slip comes as a forward stamped `fwd-from`, from sb or the tower"; "A slip with no tower forward" becomes "A slip with no forward". The carbook refusal in `carbook.ts` `setNow` ("only as the tower's tower_send or tower_reply") gets the same words.
- **`prompts/planning.md`**: no change; its Escalation route names `why`, not the tower's work.
- **`call_tower`**: parameters unchanged.
  - `CALL_TOWER_DESCRIPTION` (`src/moments.ts`): "route hands off work outside your topic" gains "sb hands it to the main whose topic covers it". `waitsOn`'s description in `callTowerParameters` changes "tower forwards the wait" to "sb forwards the wait and your message". Neither may grow: `tests/tools-budget.test.ts`.
  - `ROUTE_NOTE` becomes "sb hands it to the main whose topic covers it, or the tower places it; go on with your own topic."
  - The `waitsOnMode` result text changes "the tower forwards it" to "sb forwards it".
- **Docs**: `docs/how-it-works.md` (`#### Hand-off and routing`, `#### The logbook`, the device-wait section) and its twin `docs/how-it-works.zh-TW.md`, line for line. No tool or `/boss` command changes, so `site/.../reference/commands.md` is untouched.

## 7. Phases

Each phase is one release. Each task is one commit with a red test first (`npm run test:one -- tests/<file>`), then `npm run check` and the touched test files. Tests use the server world (`tests/server-world.ts`, `sw.ctx()`) and a fake clock, never wall-clock sleeps.

### Phase 1: car slips and device waits

Depends on `fix/route-body` merged, for `queue(note)`.

- **1.1 Log the why.**
  - Change: `tower-event` gains `why=` and flags `slip=yes`, `waits=yes`, `boss=yes`, read from the header (`fieldsOf`), with no text; add the `tower-direct` line.
  - Red test: a `tests/tower-quiet.test.ts` case that reads the log line.
  - Risk: none. Rollback: revert.
- **1.2 Extract `deliverSlip`** from `openIntegrator`/`askOpener` in `runtools.ts` into `towerdirect.ts`, with no behaviour change. Kept apart as a pure move.
  - Check: `tests/integrator-open.test.ts` and `tests/integrator-run-open.test.ts` pass unchanged.
- **1.3 Direct slip.**
  - Change: the `towerdirect.ts` slip path, the switch, the gate hook, and the deps in `createGate` (`src/server/towers.ts:95`): the opener `l.open`, `reach`, `cars`, and `integrationOff`, via the `Intake` built in `toweridentity.ts:78`.
  - Red tests in `tests/tower-direct-slip.test.ts`:
    - a slip reaches the live integrator stamped `fwd-from`, the car book holds the forward, and no run starts;
    - a bad slip (`risk:` @ another head, `uat:` line, coordinator ≠ sender) is refused to the sender, with no run;
    - no integrator: the door opens one;
    - `ForwardAsBefore` falls back with the note on one event;
    - the switch off gives today's queue;
    - a retry with the same id is delivered once.
  - `tests/tower-quiet.test.ts:200` ("a car slip ... still wake a run as before") changes: a car slip no longer wakes the run.
  - Risk:
    - Wrong integrator. Mitigated: the same door, which refuses doubt.
    - A slip lost between delivery and receipt. Mitigated: receipt last, dedupe by `dlv`.
  - Rollback: `towerRuns.direct: false`, no release needed.
- **1.4 Direct device wait.**
  - Change: generalise `forwardOpenedWait` into `forwardWait` (`allywait.ts`, or `towerdirect.ts` if `allywait.ts` grows), used by both the ally-opened path and the gate.
  - Red tests in `tests/tower-direct-wait.test.ts`:
    - a local `waitsOn` call writes an `L<n>` with raiser, owner, what and the derived event, sends `link send` with `wait`, and tells the raiser, with no run;
    - an unresolvable device or a failed send falls back once;
    - `waits-cancel=yes` is recorded and wakes nothing (`tests/tower-quiet.test.ts:200` changes).
  - Risk: the main's text goes to the device verbatim (open question 1).
  - Rollback: the switch.
- **1.5 Prompts and docs** for Phase 1 (§6), both languages.
  - Check: `npm test` (`tests/twin.test.ts`) and `cd site && npm run build`.

**Mixed version.** No wire change: the integrator gets the same stamped `tower_reply`, and a device gets the same Straw Link `send` with `wait` that `tower_send waitsOn` sends today.

| Case | Behaviour |
|---|---|
| Mac on Phase 1, a box older | The Mac's slips and waits go direct. The box's tower works as before. A wait the Mac sends reaches the box's ally run exactly as now. |
| A box on Phase 1, the Mac older | The same, mirrored. |
| An old pi session on a new server | It sends the same headers, so the gate handles it. Its tool result says "the tower forwards it", and the gate's line to it says what happened. |
| A new prompt on an old server | The prompt still describes a slip or wait that reaches the run, so a slip is never stranded. |
| A box main's slip to the Mac's integrator | Goes through the Mac's ally run with the boss's confirm, as today. Out of scope. |

### Phase 2: route

- **2.1 Direct route.**
  - Change: `towerdirect.ts` route path; logbook kind `route` (`src/server/logbook.ts`, read in `towerbrief.ts`).
  - Red tests in `tests/tower-direct-route.test.ts`:
    - one covering main gets the full text with `fwd-from` and `reply=expected`, the sender gets the line, the logbook has the entry, and no run starts;
    - the sender's own topic covers it: it gets "do it yourself";
    - zero or two covering mains: one event with text and notice;
    - an unreadable net falls back.
  - `tests/topic-route.test.ts` cases for a single match change.
  - Risk: a route to a main whose topic is too wide. The same `routeCovered` rule the run reads today, so no new risk; the logbook shows every hand-off.
  - Rollback: the switch.
- **2.2 Owed to the forwarder.**
  - Change: `scanOwed` (`src/owed.ts`) owes a tower message with `fwd-from` to that session.
  - Red test: a `tests/owed.test.ts` case where a forwarded route is owed to the sender, answered by an intercom send to it, and cleared by that send.
  - Mixed version: §4.
- **2.3 Prompts and docs** for Phase 2 (§6).

### Phase 3: cleanup and the remaining mechanical wakes

- **3.1 Remove** the slip and `waits-on` instructions from `tower-run.md`, once all of the boss's devices report a Phase 1 server. Drop the dead `slipEvents` and `waitEvents` paths only if no fallback still needs them: the fallbacks do, so they stay.
- **3.2 Trains.**
  - Change: a manifest from the project's integrator opens its train by code. `trainOpenOf`, then the opener with `role: "train"`, then the answer to the integrator: the train's session id or the refusal. A train's done milestone closes it.
  - Red tests: a manifest opens a train and the integrator hears its session id; a second manifest with the same code is refused and the integrator hears the refusal; a done milestone closes the pane.
  - Fallback: the run, as today.
- **3.3 Car-notice escalations** to a live successor, and confirmable `returned` notices, by code.
  - Red tests in `tests/server-car-notices.test.ts`.
- **3.4 Capacity `quota`**: no tower copy.
- **3.5 Re-measure.** Then decide on §3's unattended boss questions as Asks, from the `boss=yes` counts.

Risk and rollback, per task: the switch, extended with one key per kind: `towerRuns.direct: { slip, wait, route, train }`.

## 8. Measurement

Everything comes from `<state>/server.log`. It rotates at 5 MB into `.1` and `.2`, about 6 days per file at today's volume, so copy it before a comparison window ends. Times are UTC; add 8 h for Taipei days.

- **Runs per day:** `grep -h ' run-start ' server.log.1 server.log | grep 'kind=local' | cut -c1-10 | sort | uniq -c`.
  - Baseline: 229, 195, 253, 356 and 265 for the full days 2026-11-27 to 12-01.
- **Model time per day:** pair `run-start` and `run-end` by `run=` and sum the gaps.
  - `awk '/ run-start .*kind=local/{match($0,/run=[0-9a-f]+/);s[substr($0,RSTART+4,RLENGTH-4)]=$1} / run-end /{match($0,/run=[0-9a-f]+/);r=substr($0,RSTART+4,RLENGTH-4); if(r in s) print substr($1,1,10), r}' server.log` gives the pairs; take the durations from the two ISO times (a short `node -e` script is enough).
- **What woke them** (after 1.1): `grep ' tower-event ' | grep -o 'why=[a-z]*' | sort | uniq -c`, split by `slip=yes`, `waits=yes` and `boss=yes`.
- **What code took:** `grep ' tower-direct '`, by `kind` and `outcome`.
  - `fallback` lines are the wakes the direct paths still cause; their `why` says which owner rule failed.
  - `refused` lines are slips bounced to their senders.
- **Success** for each phase, over a 3-day window after release, against the baseline window:
  - local runs per day fall by the delivered count;
  - fallbacks stay under 5% of each kind;
  - no car waits more than 10 minutes between slip and `received`: compare the `tower-direct kind=slip outcome=delivered` time with the car's `cars-set state=received`.

## Open questions

1. **What the device gets from a direct wait.** A tower run could reword the main's message before `tower_send`; code cannot. *Decided by the boss, 2026-12-02: the main's wait text goes to the device verbatim.* `forwardWait` (`src/server/allywait.ts`) sends the call's body as it came, as `forwardOpenedWait` already did.

## Change log

- 2026-12-02: open question 1 decided (verbatim). Phase 1 built:
  - `tower-event` carries `why=` and the `slip`, `waits` (`yes` or `cancel`) and `boss` flags (`callFlags` in `towergate.ts`).
  - `deliverSlip` and `askOpener` moved to `towerdirect.ts` as a pure move; `askOpener` keeps the opener's `ForwardAsBefore` as the thrown error's `cause`, so the direct path tells kept integrators apart without parsing words.
  - The queue event's note field is `note`; a queue an older server wrote with `routeNotice` is still read.
  - The `towerRuns.direct` switch landed with the slip path (1.3), since the slip path's tests needed it; there is no separate commit for it.
  - A slip whose app `readAppIntegration` cannot answer (no apps.json, an app without `integration`) falls back to the tower rather than being refused: the opener words that refusal today, and the never-lose rule prefers the run. *Replaced 2026-12-30:* the run could only find out the same, and the sender had read "Slip sent". Such a slip now goes to the one live integrator of the app's project, or is refused with the reason, at the call and again at the server's door (`src/sliphome.ts`). Open: a same-named app of the sender's own, other repository goes to that project's integrator too, since git cannot tell it from a submodule, a fork or a shallow clone.
  - The coordinator check refuses a slip whose `coordinator:` names another session; a slip without the line is not refused here (the integrator's receipt still checks it).
  - The direct wait's line to the raiser carries no `peer` header field, since the device was resolved by its short id, not by a route.
  - Prompts: only `tower-run.md` and the `call_tower` `waitsOn` texts changed in Phase 1; `main.md`, `integrator.md` and the car book's wording (§6) wait for Phase 3, as both old and new servers still forward under the same stamp.
- 2026-12-02, review round 1: a cancel stays with the run while the wait it withdraws waits in the queue (RV-F001), and is judged by the milestone rules, so an asked or tower-opened main's cancel still wakes the tower (RV-F002). A slip that fell back keeps the delivery key of its direct try (`dlv` on the queue event), so the run's forward carries the same delivery id and the integrator keeps one copy (RV-F003). A wait whose derived event the ledger holds is not sent again (RV-F004).
- RV-F005, not changed: the receipt still waits for the direct delivery, which can take as long as an integrator's open (tens of seconds). Queueing first and marking the event handled after the send is unsound here: the queue has no state that keeps a run from taking an event (a parked event is still offered to the next run and to Deliver again), so a run poked meanwhile, or the next run after a crash between the two steps, would forward a slip the direct path delivered. The latency is accepted instead: a sender whose receipt times out retries under `~r<n>`, the retry shares the call in flight (same base id and text) or is dropped as seen, and a forward the run makes after a fallback carries the direct try's delivery id (RV-F003).
- 2026-12-02, Phase 2 built:
  - `routeMatch` in `topicroute.ts` is the one covering rule the run's notice and `directRoute` (`towerdirect.ts`) read; `blindNotice` is the notice of a net that cannot be read.
  - The hand-off is the call's body as it came, then one sb line (`handedNote` in `moments.ts`) that tells the main to send the result to the sender's session, not to the tower; it is stamped `fwd=<derived id>`, `fwd-from`, `reply=expected`, and `dlv` made from the derived id. The line rides with the work, as the just-in-time texts do, because `main.md` and `planning.md` have no characters to spare (a `main.md` clause broke `tests/duty-prompts.test.ts`); it also reaches a main on an older extension, which would otherwise owe the tower (§4, Mixed version). The run's `forward` sends the same text, so the two are one delivery, and the owed item's text leaves the line out.
  - Deviation: the run's `tower_reply` `forward` also takes a route event, which the spec left to the run "as today". It sends the event's own text under the same stamp, `reply` always expected, with the delivery id made from the event's `dlv` (every route fallback carries the derived id there). So a fallback after a hand-off whose outcome is unknown is one delivery at that main, and a main the run picks among several owes the result to the sender, not to the tower; the run sets no expectation of an answer for it. `tower_send` refuses a route forward. The notice's hand-off line names `forward`, and a covering main of another workspace is handed the work the same way, not through its tower.
  - A sender, or the one covering main, opened for a teammate's device (pane token `link:` or a route table) falls back, as a slip does. The line to a sender whose own topic covers the route wakes it (it must act); the line after a hand-off goes `noWake`.
  - Owed: only a tower's message (its role, or an `sb-tower-`/`sb-head` sender) names whom work is owed to; `fwd-from` naming the main itself owes nobody. The item names the sender by its session id, since the header carries no name.
  - The logbook entry of kind `route` carries `to` and `route`; the brief's and `/boss board log`'s titles name route hand-offs.
  - `CALL_TOWER_DESCRIPTION` reads "route hands off work outside your topic to the main covering it (route: repo path; …)" and drops "header is automatic" to stay within its size (152 characters for 153).
  - The `tower-direct` line's `why` for a route: `none`, `several`, `net`, `topics`, `peer`, `peer-main`, or the hand-off's code (`delivery_unknown`, `delivery_failed`, …) on `fallback`; `own-topic` on `refused`; the main's name on `delivered`.
  - `site/.../reference/commands.md` changed in both languages after all: `tower_reply`'s `forward` now takes a route, and the `call_tower` row said the tower always places a route.
- 2026-12-02, Phase 2 review: towerroute-F001, `fwd-from` names whom work is owed to only when the broker's id is a tower identity (`sb-tower-*`, `sb-head`); a `role=tower` the sender wrote itself no longer does. towerroute-F002, a route call from a tower identity stays on the path before this spec: `directRoute` falls back (`why=tower`), the notice gives the old hand-off line (the request verbatim with `tower_reply`, another workspace's main through its tower), and a run's `forward` of it is refused. Owing it as `tower: true` was not chosen: the main would answer with a `call_tower` milestone, which the asking tower's gate records quietly (that tower expects the other tower, not this main), and `handedNote` would still say "not to the tower".
- 2026-12-02, Phase 3 (3.2 to 3.4) built:
  - The switch: `towerRuns.direct` is `false`, `true`, or `{ slip, wait, route, train }`; a missing key is on, and anything but `false` at a key is on. Car notices (3.3) ride on `slip`. The capacity `quota` drop (3.4) has no key: the tower gets its copy again only when every kind is off.
  - Trains (3.2): the sender check and the kept manifests moved from `runtools.ts` to `towertrain.ts` as a pure move (`trainIntegrator`, `openedManifests`). The direct path opens on the message itself, which is the integrator's manifest, and keeps it for a run's later reopen of the code; it does not reopen on an earlier kept text, so a second manifest of the same code with other text gets the opener's refusal ("a code is used once"), as the red test asks. The opener's ledger key (sender, text, role) is the stable open id: a retry, a fallback, or a run's open of the same manifest opens one train.
  - Deviation: a manifest whose sender is not the project's integrator (no integrator, two, a name, another main, a peer's main) falls back to the run with the refusal as sb's note, rather than being refused to its sender: code cannot tell whose manifest it is, and the run can find its owner. Only the opener's own refusals (`OpenLimitError`: a code used, `maxTrains`, integration off, a uat stage) go back to the integrator; any other failed open falls back.
  - Deviation: a train's done milestone is closed by code only when its board says it ended (a completed `land`, or `end.json`). A train whose `land` sb refused says so in its milestone and needs `train end`, which a run (no shell) cannot run but the integrator can, so a board that has not ended wakes the run with sb's note. A milestone from a train this tower asked (`expects.json`) stays the run's.
  - The close goes after the receipt: the train's turn waits for its `call_tower` to return, so waiting for an idle pane first would hold both. sb looks every 5 s for up to 2 min for the pane to be idle, then closes it as `boss_close_main` does; a close that fails, or a pane still busy, wakes the run once with a notice (`train-close:<ws>:<session>`). Accepted risk: a server that stops between the receipt and the close leaves the train open and idle; its milestone is in the logbook.
  - Car notices (3.3): `CarNotices.escalate` sends the notice once per state to the coordinator's successor (`successorOf` over the role records' `handedOver`, which covers a rotation and a handover) when that session is live, recorded as an attempt `successor <id>` and, taken, as `deliveredAt`, so the train's `land` check passes; a successor that does not take it counts as a send, and the tower's `blocked` names it. The integrator's hand-over (`handedWord`, read back by `handedOf` in `carwait.ts`) goes by code from a sender whose pane is a main of kind integrator of this computer (by the broker's id, never the header), to the live coordinator or else its live successor, as a `tower_reply` under the tower identity with a delivery id made from the call's id (`towernotice.ts`). Deviation: every terminal state `handedWord` writes (`returned`, `dropped`, `landed`) goes this way, not only `returned`, and the successor is tried here too.
  - Capacity (3.4): `tellCap` gives a tower no copy of `quota` and, deviation, of its `resumed`, which follows a quota the tower no longer hears; a quota event with no standing or holding main to tell counts as told, so it is not tried again each minute.
  - Prompts: `tower-run.md` says a manifest, a train's done milestone, a car-notice `blocked` and an integrator's hand-over reach the run only when sb could not act, keeping the instructions an older server needs. `integrator.md` takes §6's deferred words (a slip comes as a forward from sb or the tower; the train's answer comes from sb or the tower), and so do the car book's refusal and the train's handoff ("sb, or the tower, closes this tab"). `train.md` names no close and is unchanged.
- 2026-12-02, Phase 3 review (P0=P1=0):
  - RV-F001: a `quota` or `resumed` that no standing or holding main took (none to tell, or none that took it), on this device or for an ally's main, goes to the tower as before rather than counting as told: the tower wakes only when nobody is found, and box 2's mains, out of quota for 3 hours, are not missed again. When someone took it, the tower gets no copy.
  - RV-F002: a fallback after a failed open (the opener's `failed` row) says the open failed, with its error, and tells the run to pass it to the integrator with `tower_reply`, never to open again: the opener keeps the failure for that manifest.
  - RV-F003: one close loop per train: a second done milestone of a train whose close is under way is recorded and starts none, so two closes never race into a false "could not close" notice. The wait between looks at the pane takes a clock of its own (`closeWait` in the towers' options), which a test moves; tests cover a refused close and a pane busy for 2 minutes (one `train-close:` notice, one wake) and a milestone from a train the tower asked (the run's).

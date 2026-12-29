# Stragglers: a subagent run that stopped unseen is offered back to its main (2026-12-01)

Status: implemented on `feat/straggler-rescue` (tasks 1 to 9; task 10, the join checkpoint, is the coordinator's). Base `origin/main` a465f829 (0.131.0). Todo #203. Revised 2026-12-01 with the boss's two decisions (foreign panes, mains closed for good). See the change log at the end for where the code reads the spec.

## 摘要（給老闆）

**問題。** 有些子 agent 跑到一半就沒了：它沒交報告，main 也沒取消、沒暫停它。常見的原因有三種：main 的 pi 重開過（重開機、Herdr 重啟、pi 當掉再開），所以 main 已經不記得它；它的窗格被人手動關掉；或有人在別的窗格自己打 `pi --session` 把它叫起來，結果它不再算是 main 的子 agent。目前 sb 自己的子 agent 系統遇到這種情況什麼都不做，main 永遠等不到它，也不知道該去救。

**做法。** main 每次啟動時，sb 會檢查這個 main（以及它交棒或輪替前的上一任）派出去的子 agent，找出「沒交報告、也沒有程式在跑它」的。確認兩次、間隔一分鐘後，sb 發一則通知給這個 main：哪幾個停了、各自是什麼角色、綁哪個 todo、停在哪一步、哪些東西已經沒了（monitor、loop、背景工作），然後附上一行現成的呼叫。main 決定要不要救；要救的話照抄那一行，子 agent 就以原本的角色、模型、思考層級、工具、資料夾、todo 回來，仍然是這個 main 的子 agent。每個掉隊的子 agent 只通知一次，`/reload` 也不重複。

**順便處理的情況。**
- main 不在時已經做完的子 agent：它的報告直接送回 main，不用救。
- main 不在時還在跑的子 agent：sb 幫忙盯著，做完就把報告送回 main。
- Herdr 重啟後，子 agent 窗格裡自動跑起來的「空殼 pi」（沒有子 agent 功能，永遠不會交報告）：main 決定救的話，sb 先關掉那個空殼窗格，再以原角色叫回來。
- 有人手動在別的窗格打 `pi --session` 叫起來的：照你的決定「只回報，不關它」。sb 只告訴 main「它在哪個窗格被人開著」，絕不關掉；等那個 pi 結束後才提供救援。

**main 被關掉、又沒有接班人時。** 照你的決定「一併關閉，通知塔台」：
- 「被關掉」是指 main 是被刻意關閉的（`/boss close`、頁面上的關閉、收尾自動關閉），它的角色紀錄因此刪除，而且它沒有交棒或輪替給任何接班人。當掉不算，當掉照舊由塔台決定要不要復活。
- 這個 main 在關閉前會先把自己還沒結束的子 agent 一起停掉：sb 子 agent 系統還在追蹤的，用取消停掉（跟 `/boss park` 一樣，worktree、checkout、commit 都保留）；沒被追蹤但證明是它自己的窗格（它自己的子 agent 閒置著，或 Herdr 重啟後的空殼 pi）就關窗格。有人手動開著的窗格照第一條規則不關，只列出來。
- 接著塔台收到一則通知，逐一列出每個子 agent 的名字、角色、todo、session 檔、worktree，並附上兩個現成的選項，由塔台決定：
  1. **把 main 重開**：同一個 session 在新分頁回來，啟動時照一般流程收到「掉隊子 agent」的通知，自己決定救不救。
  2. **開一個「領養」的 main**：塔台開一個新的 main，它先把被關 main 的 todo 整份複製過來，再用同樣的現成呼叫把子 agent 救回來，todo 也會正確綁定。
- 重開和領養只能擇一；超過 24 小時就不再通知。

**為什麼領養要先複製 todo。** todo 系統只會把救回來的子 agent 綁到「發出救援的那個 main 自己清單上」的 todo。領養的 main 是新的，清單上沒有那些 todo，所以要先從被關 main 的 session 把 todo 匯入（現有的匯入功能，被關的 main 不必在線）。sb 會擋住匯入前的救援呼叫，避免救回來卻沒有綁 todo。

**限制。** 超過 24 小時沒動靜的不提供救援；同一個子 agent 救回後十分鐘內又停兩次，就不再提供救援，請 main 重新派一個；老闆用 `/boss park` 暫停的期間，先不通知，`/boss unpark` 之後再通知。

## Boss words (binding)

> 「未來能不能 sb 有能力 rescue 掉隊的 session（沒有 subagent done 的 subagent 也不是被 main 關閉的，可以通知他的 main 怎麼把他救回）？用他的正確 role 和 subagent 層級帶回來？」

His choice of the two designs: 「通知 main，由 main 決定救不救」. Straw Boss detects and offers; the main's model decides and makes the one call. Straw Boss never rescues by itself.

His decisions on the spec's two open questions (2026-12-01):

1. A pane someone revived by hand with `pi --session`: 「只回報，不關它」. It is reported to the main and never closed; the rescue is offered only once that pi is gone (S8, §4).
2. A main closed for good with no successor: 「一併關閉，通知塔台，看是否需要把 main 重開或是開一個領養的 main agent」. Its runs are stopped with it, the tower gets one notice listing them, and the tower decides between reopening the main and opening an adopting main (S11 to S14, §5).

## Terms

- **Run**: one Maestro launch or resume, named by its run id (`PI_SUBAGENT_ID`). Its records sit in its **launcher's** artifacts folder (`netdata.ts` `artifacts(file)`): `subagent-activity/<run id>.json`, which the child's extension rewrites at every event, and `subagent-scripts/<name>-<run id>.sh` (a first launch) or `<name>-resume-<ms>.sh` (a resume, whose command carries the run id). Each script's header names the session file (`# Session:`), the pane (`# Surface:`) and the time (`# Generated:`).
- **Lineage** of a main: the main itself, plus each predecessor whose role record (`<stateDir>/roles/<key>.json`, `roles.ts`) carries `handedOver.to` equal to a session id already in the lineage (a `boss_handover` or a `boss_rotate`), followed back at most 8 steps.
- **End**: a `subagent_result` or `subagent_ping` custom message whose `details.id` is the run id, in the transcript of any session of the lineage, or a `subagent_cancel` call for that id. A result without `details.id` (written before Maestro `sb-host-a5a9c43`) counts for its `details.sessionFile` when it is newer than the run's script.
- **Closed for good**: a main whose role record is gone because it closed on purpose (`dead.ts` `closed`: `session.ts` calls `roles.forget()` at `session_shutdown` when `s.closing` is set, which `/boss close`, the page's close, `boss_close_main` and the idle wrap-up all go through), and that has no successor in its handover chain: its record carried no `handedOver` and its saved state no `successor`. A crash, a kill or a closed Herdr tab leaves the record, so that main is `dead`, and the tower's revive (`main_died`) covers it. A member or a train is never a main closed for good.
- **Straggler**: a run of the lineage with no end, not tracked by this process's Maestro, not in the park record, whose pi is gone (no pane runs its session file, the broker does not list the file's header id, neither the session file nor the activity file moved in the last 60 s), in two looks at least 60 s apart, and whose last activity is under 24 h old.

## Decisions

| # | Question | Decision |
|---|---|---|
| S1 | Which host | Only runs of sb's own host (`hostOwnsRuns()`). The retired pi-herdr-agents host keeps `orphan.ts`, `inherit.ts`, `restored.ts` and `childrevive.ts` as they are; the straggler look does not run there, and they do not run under sb's host, so no run is handled twice. |
| S2 | Who looks, and when | The launcher's own Straw Boss: a main, a member or a train that ran `subagent` (never a tower, never a subagent). It scans once at each `session_start` (any reason; a reload finds every live run still tracked) after the session's Herdr placement answered, and confirms on the existing 15 s timer only the runs that scan left open. No sb server sweep: only the launcher's process can read its Maestro registry and hand its model a message. |
| S3 | Who is told | The live session that heads the lineage: the main that launched the run, or its successor after `boss_handover` or `boss_rotate` once the predecessor's pi is gone. A live predecessor keeps its own runs. A main that died is told nothing until a tower revives it, and the revived main's start scan finds them. A main closed for good tells its workspace's tower (S11). The boss sees one line in that main's pane, and the workspace tower one digest line (`digest.note`); neither starts a turn for the boss. |
| S4 | The rescue | One call the notice prepares: `subagent_resume` with `sessionPath`, the run's own `name`, its todo `item`, `autoExit: false` for an interactive run, and the fixed rescue `message`. No new tool and no new parameter. Maestro's resume already re-applies the role from the session's own sidecars (§3), and pi-todo-ledger binds the new run to the todo only on a real `subagent_resume` tool result. An `sb_rescue` tool that called Maestro's `execute` directly, as park calls `subagent_cancel`, would skip pi's `tool_call` and `tool_result` events: no ledger binding, no topic gate, no two-pis guard, no park bookkeeping. |
| S5 | Said once | A record per run, `straw-boss-stragglers.json` in the artifacts folder of the run's launcher, beside the launch records and the park record. It is written before the message goes. A session entry such as `{workerRevive}` would not do here: a successor after a rotation reads its predecessor's artifacts but not its session entries. |
| S6 | Finished while the main was away | The run left `<session>.exit`, and Maestro consumes it only in a live watcher. It is no straggler: its report goes to the main (encoded as `inherit.ts` `encoded`), and sb emits `subagent:run-end`, so the ledger counts its spend. |
| S7 | Still running untracked | A pane runs the run's own launch or resume script (`herdr pane process-info`, the proof `orphan.ts` uses), or the activity file moved in the last 60 s. Straw Boss watches it and delivers its `.exit` as in S6. When its pi goes without `.exit`, it becomes a straggler. |
| S8 | Panes revived outside a launcher | Detect both kinds and adopt only the proven one (§4). A **restored** pane, which Herdr started after a restart in the run's own pane on a new terminal, or the run's own Maestro child idle at its prompt, is adopted: the rescue call closes that pane and then resumes. A **foreign** pane is any other pi on the file (someone typed `pi --session`). The boss: 「只回報，不關它」. It is reported, never closed by anything in this spec (the close-out of S11 included), and offered once its pi is gone. |
| S9 | Limits | Not offered: last activity older than 24 h; a session file whose last two rescues each stopped without a report within 10 minutes (`looping`, for 1 h); a persistent specialist or a non-public session (policy sidecar). At most one notice per look, listing at most 12 runs; the rest go to the next look. Offers are held while the launcher's park record holds entries not yet asked to resume. |
| S10 | Lost while the main lived | `host/lost.ts` keeps its paragraph, which now carries the same prepared call (name, item, autoExit, rescue message) and the loop rule. A plain `sessionPath` plus "a message saying what is left" lost the name, and with it the todo's owner. |
| S11 | A main closed for good | Its own Straw Boss runs a **close-out** in its closing path, before pi quits: it writes a close-out record, stops the open runs of its lineage (a tracked run by the host's own `subagent_cancel`, as `/boss park` does; an untracked pane proven to be the run's own by `herdr pane close`, as a tab close takes a subagent pane with it; a foreign pane never), and marks each run `closed-out`. It sends nothing while it shuts down. §5. |
| S12 | Who tells the tower | The sb server, from the close-out record, on the one-minute sweep that raises `main_died` (`server/deadwatch.ts`): one notice per record on the closed main's workspace queue, which wakes a tower run. A close-out cut off halfway still has its record, so it is still told. |
| S13 | Reopen | `boss_revive_main {action: "revive", session}` accepts a main closed for good while its close-out record is under 24 h old and not taken: the role record is restored from the record's snapshot, then the revive runs as for a `quit` main. The reopened main's start scan offers its `closed-out` runs as stragglers. |
| S14 | Adopt | `boss_open_main {adopt: <closed session id>, request, topic?}` opens a new main in the closed main's folder, with the closed main's topic unless the tower gives another. Its first instruction is to copy the closed main's todos (`todo {action: "import", session: <closed session file>}`), and then its straggler look offers the same calls the reopened main would get. A resume from the adopter binds to the copied todo, because the copy keeps `metadata.herdr.runs` (§5, "The todo binding"). Reopen and adopt exclude each other. |

## 1. Detection

### What is read

| Source | Read at | Gives |
|---|---|---|
| `artifacts(f)/subagent-activity/*.json` of each lineage file `f` | the start scan | run ids; `updatedAt` (else mtime) as the last activity; files older than 24 h are dropped by their mtime before anything else is read |
| `netdata.ts` `launchScripts(artifacts(f))` | the start scan | run id → session file, surface pane, agent, name, generated time; first launches and resumes alike (cached per folder) |
| the script text of a kept run | the start scan | `PI_SUBAGENT_AUTO_EXIT`, `PI_SUBAGENT_PERSISTENT` |
| `<session>.pi-herdr-subagent-policy.json` | the start scan | `persistent`, `owner`, `agent` |
| the session's own entries; each predecessor's session file, streamed once, only lines containing `subagent_result`, `subagent_ping` or `subagent_cancel` | the start scan | ends |
| Maestro's registry (`host/park.ts` `hostChildren`) | every look | tracked run ids and session files |
| `straw-boss-park.json` | every look | parked session files, and whether any entry is not yet asked |
| `straw-boss-stragglers.json` of each lineage folder | every look | runs already handled; rescues; terminal notes |
| the todos of the current branch (`todo.ts` `todosOfBranch`) | when a notice is written | the `item` whose `metadata.herdr.runs` holds the run id or session file (park's `itemOf`) |
| `<session>.exit` | every look | a report not yet delivered |
| `herdr pane list` | every look with an open run | panes running the file, their terminal and status |
| broker sessions (`host.sessions`) | every look with an open run | the header id listed |
| `herdr pane process-info` | only for a pane that runs the file | the run's own script in the foreground, or exactly one plain `pi` |
| the tail of the session file (`cut.ts`) | when a notice is written | the cut turn; the newest assistant message time |

A main with 500 old runs reads 500 directory entries and their mtimes, and opens the scripts of the runs from the last 24 h only. The cost test bounds it as `scriptReads` is bounded in `tests/kinds-net.test.ts`.

### The table

`classifyRun` in `src/straggler.ts`, in the style of `childdead.ts`: callers gather facts, and the module reads no file. The first row that holds wins; the last row, `looping`, then replaces a `straggler`, `restored` or `idle-own` verdict.

| State | Evidence | The launcher |
|---|---|---|
| `tracked` | Maestro's registry holds the run id, or a run on the same session file | nothing |
| `closed-out` | the straggler record has the run as `closed-out` (a close-out stopped it, §5) and this session is the reopened main or the adopter its close-out record names | classified again by the rows below from `refused` on, with the close-out's own cancel not counted as an end and its park entry not counted as parked; a run in no other row is offered as a `straggler` without the two looks (the close-out saw its pane gone or closed it) |
| `ended` | an end of the run in the lineage's transcripts | nothing |
| `parked` | the park record names the session file | nothing; `/boss unpark` owns it |
| `handled` | the straggler record has the run as `offered`, `delivered`, `rescued`, `skipped` or `stale`; an `offered` run that left its `.exit` since is not handled but `reported`, and one the boss made a main `taken` | nothing |
| `taken` | the run's own `WorkerMark` says the boss made it a main (§4a); a mark of an earlier run on the same file says nothing | the notice says once that no report comes, and names its session file; records `skipped` |
| `refused` | persistent, or the policy's owner is not `public`, or the session never started (no `"type":"message"` line, as `childrevive.ts` `started`) | records `skipped`, says nothing |
| `stale` | last activity (the later of the activity file and the session file) older than 24 h | records `stale`, says nothing |
| `superseded` | a later run of the lineage on the same session file exists, or the session file holds an assistant message newer than the run's last activity by more than 60 s (someone continued it elsewhere), unless the run is reopened or carries its own `WorkerMark` (§4a): what it wrote then is its own work | records `skipped`; the notice lists it in one line, with no call |
| `reported` | `<session>.exit` has a `type` | delivers its report (S6), records `delivered` |
| `running` | a pane runs the file, its foreground runs the run's own script, and Herdr says it works or the run is not interactive; or the activity file moved in the last 60 s; or the run is reopened (§4a) and works, or rests on an ended turn that its own sb is about to report | watches; the notice lists it once as running, with no call |
| `restored` | a pane runs the file with exactly one plain `pi` in its foreground; it is the script's `# Surface:` pane; its `terminal_id` differs from the one noted while the run was tracked (reopened, §4a); Herdr says `idle` or `done` for a minute | offered with adoption (S8); when its last turn ended, the notice carries its last message |
| `idle-own` | a pane runs the run's own script, Herdr says `idle` or `done`, and the run is interactive (`autoExit` 0) | offered with adoption |
| `foreign` | any other pane runs the file, or the broker lists its header id | the notice lists it once with the pane and no call; watched |
| `confirming` | none of the above, but seen gone in fewer than 2 looks 60 s apart, or the session or activity file moved in the last 60 s | waits |
| `straggler` | none of the above | offered |
| `looping` | a `straggler`, `restored` or `idle-own` whose session file had two rescues in the last hour, each of which stopped without a report within 10 minutes | offered with no call: launch a new run |

`restored`, `idle-own` and `straggler` are the three that carry a call. A watched `running` or `foreign` run that is later seen gone in two looks without `.exit` becomes `straggler`, and is offered then, once.

### Terminal notes

The restore proof needs the terminal the run had while it was live, the rule `restored.ts` used: a pane id kept, its terminal new. On each 15 s look that finds a tracked run whose pane is known and not yet noted, the launcher writes `{pane, terminal}` for that run into its record. That costs one `herdr pane list` per look while Maestro tracks a run that is not yet noted; a noted run costs nothing. A run that a restart caught before its first note has no proof, so it is `foreign`, and `foreign` is never closed.

### Lineage and ownership

At its start a session resolves its lineage from the role records. A predecessor whose pi is live (a pane runs its file, or the broker lists it) keeps its runs. The successor records it as pending and checks it on each 15 s look, and scans it once its pi has been gone for two looks. A rotation runs in the same process (`ctx.newSession`), so the predecessor's tracked runs are in the same Maestro registry and count as `tracked`. A fork (`forkmain.ts`) is not lineage: it inherits no runs.

An adopter (S14) adds the closed main it adopted, and that main's own lineage, to its lineage: its close-out record names the adopter (`taken.by`), and the opener wrote that name before the adopter's pi started. A reopened main is its own head again, so its lineage is unchanged.

Each record lives in the folder of the run's launcher, so a third main in the chain reads what the second one offered and rescued. Only the head of the lineage writes: a handed-over main is never revived (role records' `handedOver`, RVR-F004), so two live heads cannot share a predecessor.

## 2. The notice

One steering message per look that has something new to say (`customType: "straw-boss-straggler"`, `triggerTurn: true`, `deliverAs: "steer"`). Each run appears in exactly one notice for each state it is told in. The record is written first (`offered`, `delivered`, `watching`, with `to` set to the session id and `at`). A send that throws is shown as a warning in the pane and not tried again, the way `childrevive.ts` handles a failed send.

Text (model-facing, English, run texts framed by `encoded`):

```text
Straw Boss: some subagent runs of yours stopped without reporting, and nothing watches them now (your pi restarted, their pane closed, or a Herdr restart brought them back without their tooling). For each one, decide: rescue it with the one call given, or leave it (launch a new run, or drop the work and update its todo). A rescued run comes back as your subagent with its own role, model, thinking, tools, folder and todo. Its monitors, loops and any background process it started did not survive with it; the rescue message tells it to re-create what it still needs and to check the state before re-running anything.

- api-worker (role worker, todo t_ABCDEFGHIJ, run 0accb6d1, last active 2026-12-01T06:02:11Z): its pi is gone and it left no report; its last turn was cut at a bash call.
  subagent_resume {"sessionPath":"…/…_0accb6d1….jsonl","name":"api-worker","item":"t_ABCDEFGHIJ","message":"<rescue message>"}
- ui-review (role reviewer, run 5f0c2a9e): Herdr restarted it in pane w1:p4 without its subagent tooling, idle. The call closes that pane first.
  subagent_resume {…}

Finished while you were away (their reports follow; nothing to resume):
- scout-a (run …): <<< the text of subagent scout-a … >>>

Still running in their panes, watched by Straw Boss; their reports come here: test-runner (pane w1:p7).
Run by someone else in pane w2:p3, not offered while that pi runs: doc-fix. Its result reaches nobody; ask the boss whether to quit that pi.
Continued elsewhere after it stopped, not offered: old-scout (its session went on at …).
```

For a `looping` run the line says it stopped twice within 10 minutes of a rescue and gives no call: launch a new run with the task, or report the todo blocked.

The **rescue message** (the `message` argument, a constant in `straggler.ts`; the cut clause comes from `cut.ts` `describe`):

> Straw Boss: your run stopped before it reported (<why>), and your launcher resumed you as its subagent with your own role, model and folder. Your monitors, loops and watches did not survive, and a background process you started may still be running: check before you start another, and re-create what you still need. <Your last turn was cut: …> Check the current state before re-running anything that changes state, then finish the task you were given and report your result.

The pane line for the boss: `Straw Boss: 2 subagent runs of this main stopped without reporting; it was asked whether to rescue them`. The tower digest gets the same line with the main's name.

## 3. The rescue: what Maestro's resume re-applies

Read from `@nubl/maestro` 0.1.2 (`dist/maestro/adapters/pi/launch-resume.js`, `launch.js` `buildPiCommand`, `pi-extension/subagents/launch-tools.js` `registerResumeTool`), against a launch script of this run's own parent:

| Part of the role | A launch sets it with | Does resume re-apply it? | From where |
|---|---|---|---|
| agent role | `PI_SUBAGENT_AGENT` | yes | policy sidecar v2 `agent` |
| tools, denied tools | `--tools`, `PI_DENY_TOOLS` | yes | policy `tools`, `deniedTools` |
| self-spawn | `PI_SUBAGENT_SELF_SPAWN` | yes | policy `selfSpawn` |
| system prompt | `--append-system-prompt` / `--system-prompt` file | yes | the session's system-prompt sidecar |
| model | `--model` | yes | pi restores the session's last `model_change`; a scoped caller pins it with `--model` after checking the scope |
| thinking | `--thinking` | yes | the session's last `thinking_level_change` |
| skills | `PI_SUBAGENT_SKILLS`, injected once at the first turn | yes, through the transcript | the injected `pi-herdr-agents:declared-skills` message is in the session; resume sets the variable empty on purpose, so they are not injected twice |
| folder, worktree | `cd <cwd>` | yes | the session header's `cwd`; a worktree checkout is that folder |
| subagent level | `PI_SUBAGENT_DEPTH` | yes, as a child of the session that calls resume | a main at depth 0 gives depth 1, as the first launch did |
| name | `PI_SUBAGENT_NAME` | only when passed (default `Resume`) | the prepared call passes it |
| auto-exit | `PI_SUBAGENT_AUTO_EXIT` | only when passed (default true) | the prepared call passes `false` for an interactive run |
| todo | the ledger's launch binding | the ledger appends the new run id when `sessionPath` matches one task's `metadata.herdr.runs[].session`; `item` adds the checks to the message | the prepared call passes `item`; after a handover or rotation the successor's imported todos keep `metadata.herdr` (`handovertodo.ts` passes unknown fields through) |
| model scope | `PI_SUBAGENT_MODEL_SCOPE` | the caller's own scope | Maestro refuses a stored model outside it with "launch a new subagent" |
| solution space | `PI_SUBAGENT_SOLUTION_SPACE` | no | it only picks the thinking level at the first start, and the recorded level stands |
| agent folder | `PI_CODING_AGENT_DIR`, the launch folder's `.pi/agent` when the call gave `cwd` and that folder exists | no: the caller's own | a gap only for a project-local agent folder; a follow-up in the Maestro fork, not part of this spec |

So no role argument is needed: the role travels with the session file. The prepared call has to supply only the name, auto-exit and item, which the notice does.

**Why not the childrevive path.** `childrevive.ts` runs the run's own launch script again, outside the engine. Under sb's host that leaves the run untracked: no row under the todo, no steer, no cancel, no park, no done nudge, no ledger binding, no `subagent:run-end`. Straw Boss would also have to watch `.exit` in Maestro's place. The script also carries the old run id, which the ledger already counted. What this spec does reuse from it: `classify`'s two looks (`childdead.ts`), the started check, `cut.ts`, and `inherit.ts` `encoded` and `lastText`.

### The call, step by step (sb's `tool_call` and `tool_result` for `subagent_resume`, `src/host/rescue.ts`)

1. **Today's guard, widened.** Today a pane running the session file blocks the resume (`session.ts`, two pis on one file). If that pane is the `restored` or `idle-own` pane recorded in an `offered` record of the lineage, the guard first checks the proof again: the same pane, a plain pi alone (or the run's own script for `idle-own`), and `idle` or `done`. It writes `adopting` into the record, closes that pane with `herdr pane close`, and waits up to 5 s until it is gone. Then the call goes on. A failed proof or a pane that stays open blocks the call with the reason. Any other pane blocks it as today, with the foreign wording.
2. **Loop guard.** A resume of a session file whose record says `looping` (two rescues, each of which stopped without a report within 10 minutes, the last less than 1 h ago) is blocked: "it stopped twice right after a rescue; launch a new run with its task instead". A new `subagent` launch is never affected.
3. **Adopter's import guard.** An adopter's resume of a `closed-out` session file is blocked while no non-deleted todo on its branch has that file in `metadata.herdr.runs` (`session` or `also`): "import the closed main's todos first: todo {action: "import", session: "<closed session file>"}; a rescue before it binds to no todo". This and the loop guard are the only new refusals.
4. **Result.** On a `tool_result` with `details.id` and no error, the record of every lineage run on that session file that is `offered` or `adopting` becomes `rescued`, with the new run id and the time. The rescuing launcher's own record also gets the new run in `rescues` for that file, which the loop rule reads. A failed or refused resume leaves the record `offered`, and the boss sees one warning line.
5. Everything else is Maestro's resume as it is: a new split pane, a new run id, the result as a `subagent_result`.

A resume the model makes for any other reason (a follow-up to a finished run) passes through steps 1 to 5 unchanged, because no `offered` or `closed-out` record names its file.

## 4. Panes revived outside a launcher (the boss: 「只回報，不關它」)

| Kind | Proof | Offered? | The call |
|---|---|---|---|
| Restored by Herdr, at work, or about to report by itself | the next row's proof, whatever Herdr says of its status (§4a) | no: watched, its `.exit` delivered | none |
| Restored by Herdr, at rest | the run's own `# Surface:` pane, a new `terminal_id` against the note, one plain `pi`, idle or done for a minute | yes | closes the pane, then resumes |
| The run's own child, idle, untracked (interactive) | the run's own script in the pane's foreground, idle or done | yes | closes the pane, then resumes |
| The run's own child, working, untracked | the run's own script in the foreground, working, or activity moved | no: watched, its `.exit` delivered | none |
| Foreign (someone typed `pi --session`; an unnoted restore) | anything else | no: listed with its pane; offered once that pi is gone | blocked while it runs |

The rule: adopt only with proof, and never close a foreign pane. Proof is what `restored.ts` required before it closed a pane, and the AGENTS.md design note applies here: screen reading cannot tell a draft the boss is typing in that pane. A foreign pi may be the boss's own conversation with the child, so it is only reported, by the main's notice and by the close-out's tower notice alike. The boss decided this on 2026-12-01: 「只回報，不關它」. No timer, idle span or tool option closes it. The two-pis guard keeps blocking a resume while it runs.

Out of scope: a plain pi started by hand on a subagent session, in any pane but the run's own reopened one, runs sb as a top-level session and may join the net as a member.

## 4a. A reopened worker stays its main's worker (2026-12-29)

After a reboot Herdr reopens each subagent's pane by its session file, without the launch environment. Fourteen came back on 2026-12-29. Five went on working within seconds, at a monitor's wake or a message, so they were `foreign` at the first look and `superseded` at the next, and their results reached nobody. Each had also loaded a main's code and took a main's part: the coordinator text, a topic, a row on the board.

**Reopened** (`reopenedIn`): exactly one pane runs the file, it is the script's `# Surface:` pane, its terminal differs from the noted one, and it runs one plain pi, whatever Herdr says of its status. Where the foreground cannot be read (Windows), the run's own mark for that terminal stands in.

**The worker's side** (`src/reopened.ts`). Once Herdr placed it, a session asks whether it still is a worker. All of these must hold, and anything unknown leaves it what it is today, since a main taken for a worker is the worse mistake:

- a public, not persistent policy sidecar lies beside its session file;
- it was opened with no role (`STRAW_BOSS_ROLE`), and no role record of its own names its pane;
- a launcher's record notes this pane with another terminal, for the newest run that launcher has on this session file, whose script names this pane;
- that run did not finish: its activity is not `done` by an event of its own (`agent_end`, `subagent_done`, `caller_ping`), no transcript of its launcher or of the launcher's successors holds its end, and its record is absent, `watching`, `offered` or `adopting`. A `done` whose latest event is `session_shutdown` is no finish: pi writes it for every stop, the restart's own signal included (two of the five of that day). A cancelled or closed run has its end in the transcript instead, or no pane that Herdr could bring back.

Such a session writes its mark, `<session>.sb-worker.json` (run, launcher, pane, terminal), and is barred from the net as a session in a sub workspace is. So it gets no role text, topic, board row, main's tool or reminder. It reads one text per restart: who it is, whose worker, that it goes on and ends with its report, and that it does not ask the boss about ticket tracking. Tools its launch denied it (`subagent`, `subagent_resume`) stay denied.

**Its end.** Once it rested on a finished turn for two looks 15 s apart, with no message waiting, no draft in its editor and nothing of its own to wait for, it writes `<session>.exit` and closes with its pane, as Maestro's child does. It waits for a subagent it runs now, and for one the restart brought back: its own look at stragglers (`waits`) must be done, and no run it left open may work, be unconfirmed or be untold. A run at rest that it was told of holds it no longer, nor does a pane nobody can prove, once that rests. It also waits for a monitor whose end wakes it, by pi-todo-monitor's loop file (`monitor:done`); one that only signals does not hold it, and a loop file that cannot be read does. Its launcher delivers the report by the `reported` row, and then removes the `.exit`: Maestro would take it for the end of the next run on that file. An interactive run does not end itself; it is offered with its last message.

**The launcher's side.** At work, the run is `running`: one line, then its report. At rest on a cut, aborted or failed turn for a minute, it is `restored` and offered. The minute covers a pi that is still booting or is about to go on by itself, so the outcome no longer hangs on which of the two started first. An offered run that goes on all the same still has its report delivered: the offer stays open while its own pane stands in a new terminal, also when Herdr does not name that pane's session yet, and is looked at once a minute, its `.exit` at every look. A watched run is read past the 24 h limit, since a reopened worker moves no activity file. A rescue called between the worker's `.exit` and the look that reads it is refused, since the new run would take that `.exit` for its own end.

**The note** both sides go by is written while the run is tracked. Its launch files are looked for until they are there, for ten minutes: the activity file comes only once the child's pi runs, 2 s after the launch at the median and more on a loaded Mac, and a look that fell in between used to give up for good (331 of 1,932 runs of three days had no note). A subagent notes the runs it launches too (`host/notes.ts`), and does nothing else of the look.

**The boss's way out.** `/boss` in its pane makes it the tab's main for good (`main: true` in the mark). Its launcher is told once that no report comes and where the work stands (`taken`), and can neither resume nor close it. Where no session can be a main, in a sub workspace, the head tower's workspace or a train's tab, `/boss` says so and the worker stays one. A run already rescued, delivered or skipped, and a session that already is a main by its role record, is not pulled back.

**No main.** With its launcher gone, the worker still ends with its `.exit`; the launcher's own next start, or its successor's, delivers it. The rest of §6 "No main" holds.

## 5. A main closed for good (the boss: 「一併關閉，通知塔台」)

The straggler look needs a live head of the lineage. A main closed for good (Terms) has none, and no tower revives it today: `boss_revive_main` reads role records, and the close removed its record (`revive.ts` `pick`: "A main closed on purpose ... has none either"). So the closing main hands its runs to the tower itself, in four parts: a close-out when it closes, a notice the sb server raises, and the tower's two choices, reopen or adopt.

### Who is closed for good, decided by the closing main

The close-out runs in the main's own process, in its closing path (`closing.ts` `createClosing`), before `s.quit`, when all of these hold:

- the session's role is `main` (not a member, a train or a tower);
- its role record has no `handedOver`, and `s.saved.successor` is unset (no `boss_handover` successor, and no rotation: a rotation's old session ends with reason `new`, not by closing);
- its lineage has at least one open run: a run Maestro tracks, or a run that the straggler table classifies as `parked`, `running`, `restored`, `idle-own`, `foreign`, `confirming`, `straggler` or `looping`. A `reported` run is not open: its `.exit` stays on disk, and whoever takes the work gets its report delivered.

Otherwise the close is unchanged. Every close path goes through `createClosing`, so `/boss close`, the page's close, `boss_close_main` and the idle wrap-up are all covered. A main that crashes, is killed or loses its tab never runs the close-out; it keeps its record, and `main_died` covers it.

### The close-out, step by step

`src/closeout.ts`, called by `createClosing`, which waits for it for at most 20 s and then quits whatever the close-out reached:

1. **The record first.** `<stateDir>/closeouts/<keyOf(file)>.json` (mode 0600, tmp and rename) holds `{v: 1, at, step: "closing", main: {session, file, name, kind, workspace, tab, cwd, openedBy?}, role: <the role record as it was>, lineage: [files], runs: [...]}`. Each run lists its id, name, agent role, todo `item` (its uid when it has one, else `<session8>#<id>`, and the todo's subject), session file, folder, worktree and branch (the git top of the folder, as park reads it), `autoExit`, its state in the table, and its pane. The role record is copied before `session.ts` removes it at shutdown, so a reopen can restore it.
2. **Stop each open run.**
   - A run Maestro tracks: the host's own `subagent_cancel` (`host/park.ts` `hostCancel`, the call `/boss park` makes), which ends its process and keeps its worktree, checkout and commits. Before the call the run is marked closed-out in the host's slot, so its cancelled result is reworded ("closed with its main; the tower decides who continues it") and starts no turn, the way `parkedResult` rewords a parked one.
   - A pane proven to be the run's own (`running` or `idle-own` by its own script, or `restored`): `herdr pane close` on that pane alone, the close a tab close gives a subagent pane in it (`closer.ts`), then up to 5 s for Herdr to drop it.
   - A `foreign` pane: not closed (the boss's first decision). The run is listed with its pane.
   - A run whose pi is already gone (`straggler`, `confirming`, `parked`): nothing to stop.
3. **Mark the runs.** Each run's straggler record (in its launcher's folder) becomes `closed-out`, naming the close-out record. Then the close-out record's step becomes `closed`, with each run's outcome: `cancelled`, `pane closed`, `left running in pane P (started by hand)`, `already stopped`, or the error of a stop that failed.
4. The close goes on as today: the pane is marked `sb_closing`, pi quits, and `session.ts` removes the role record.

Nothing is sent to the tower from the closing process: a send during shutdown can be lost with the process, and the close-out must not hold the close for an answer. A close-out cut off by the 20 s limit or by a crash keeps step `closing`, and the tower's notice says which stops are not confirmed.

### The tower's notice

The sb server's one-minute sweep (`server/deadwatch.ts`, the sweep that raises `main_died`) also reads `<stateDir>/closeouts/`. Each record at step `closed`, or at `closing` for more than 2 minutes, that is not `told`, not `taken` and under 24 h old becomes one notice on the closed main's workspace queue, keyed `main_closed:<key>`, which wakes a tower run. The record is marked `told` once the queue took it. While no tower serves the workspace (`notice` returns false), the sweep tries again each minute until the 24 h limit, and then marks the record `expired`. Code writes the facts; run texts are framed by `encoded`.

```text
main_closed: main «api work» (session 01a2…, kind worker) was closed at 2026-12-01T14:02Z with no successor, and its unfinished subagent runs were closed with it. Their worktrees, checkouts and commits stay.
- api-worker: role worker, todo t_ABCDEFGHIJ «port the parser», session …/…_0accb6d1….jsonl, worktree ~/.herdr/worktrees/app/feat-parser (branch feat/parser); cancelled.
- doc-fix: role worker, no todo, session …; left running in pane w2:p3, which someone started by hand; it is offered once that pi ends.
Decide one, or neither:
- Reopen that main: boss_revive_main {"action":"revive","session":"01a2…","reason":"<why>"}. It comes back in a new tab as the same session and is offered these runs to rescue.
- Open a main that adopts its work: boss_open_main {"adopt":"01a2…","sender":"01a2…","request":"<this notice, verbatim>"}. It copies that main's todos, then rescues the runs with the same calls.
- Neither: the work stays where it is, and nothing is offered after 24 h.
```

### Reopen

`boss_revive_main {action: "revive", session}` finds a session with no role record in `<stateDir>/closeouts/` as a new state, `closed-out`, and admits it when:

- its close-out record is under 24 h old, belongs to this workspace, and is not `taken`;
- no pane runs its file and the broker does not list it.

Under the revive lock (`takeLock`) it writes `taken: {how: "reopen", by: <tower session>, at}` into the close-out record and restores the role record from the snapshot. Then the revive runs as for a `quit` main: the identity table (`roleRefusal`), the open limits, the ledger's one try per death (the death key is the close-out's `at`), the claim and the wait for the role. A revive that fails takes `taken` back, so the tower can try again or adopt.

The reopened main is its own lineage head. Its start scan reads its `closed-out` runs through the table's `closed-out` row and offers them in the usual notice, with the same calls. Its todos never left its session, so a resume binds as for any straggler.

### Adopt

`boss_open_main` gains `adopt` (a closed main's session id). It refuses unless the close-out record exists in this workspace, is under 24 h old and is not `taken`, and `sender` is that main. Under the record's lock it writes `taken: {how: "adopt", by: <the new main's reserved session id>, at}` (the opener reserves the id with `--session-id`, as a fork does). Then it opens the main in the closed main's folder (`main.cwd`). Its topic is a copy of the closed main's topic record (`topic.ts`, kept for 7 days after a session ends), unless the call gives `topic`. Its first message:

> You adopt the work of main «…», which was closed with unfinished subagent runs. First, before any other todo call, copy its todos: `todo {"action":"import","session":"<closed main's session file>"}`. Straw Boss then tells you its stopped runs, each with the one call that rescues it. The closed main's tower notice follows, verbatim.

The adopter's lineage includes the closed main (§1, "Lineage and ownership"). After the import its straggler look offers the `closed-out` runs through the usual notice, with the same calls. The adopter's notice is held until its branch holds a todo whose `metadata.herdr.runs` names an offered file, or for 10 minutes. After 10 minutes it is sent with a line that the import is missing, and the import guard (§3 step 3) keeps blocking the calls until the import is done.

### The todo binding across launchers

From pi-todo-ledger 0.13.0's source, `src/ledger/herdr-owner.ts`: a `subagent_resume` binds its new run only to a todo of **the calling session's own branch** (`before.tasks`) whose `metadata.herdr.runs[]` names the `sessionPath` (`session` or `also`), and only when exactly one does. A resume from an adopter whose list lacks that todo binds nothing: the run comes back with no todo, no owner change, and no spend on the todo. So without a carry-over, the binding is lost.

Carry-over is by copy, the ledger's own `todo {action: "import", session}` (CONTRACT §1, "Import into an empty list"):

- It reads the closed main's newest `todo/v1` snapshot from its file. It does not need that main's pi, and it starts no second pi on its journal.
- It keeps every task field: `uid`, `owner`, `metadata.herdr` with its `runs`, `metadata.boundBranch` with its `start`, and evidence (`import-snapshot.ts` keeps them as they are and sets `origin.session`).
- So the adopter's resume finds the run's session in its own list and binds to the same uid, keeps the owner by name, and keeps the branch binding. The notice's `item` stays valid because it is the uid.

The fork path (`todo move`, `boss_fork`) cannot serve here: a move must run in the source's own pi process, which holds the ledger's journal claim (CONTRACT, "Move selected tasks"), and a closed main has no pi. Starting it to move its todos would be a reopen.

What the copy implies:

- The import needs an empty list, so it must be the adopter's first todo call. The first message says so, and the import guard blocks every rescue until it is done.
- The closed main's file keeps its own copy. That is harmless while it stays closed, and `taken` refuses a later reopen, so two live lists never hold the same work.
- sb's train guard judges the import as any import: a todo carrying a train step (`metadata.sb`) is refused by the train rules it has today.

## 6. Limits and interactions

- **Age.** Last activity older than 24 h: recorded `stale`, not offered, not said.
- **Rate.** One notice per look, at most 12 runs in it; the rest go to the next look. The start scan runs once per `session_start`. Confirm looks run only while a run is open, watched or pending, and stop when none is left.
- **Crash loop.** `looping` (S9). A rescue whose pane cannot be closed or whose resume fails is not retried by Straw Boss; the main may call again.
- **Park.** Parked runs are excluded (the park record). While the launcher's park record holds entries not yet asked to resume, new offers are held: they stay `confirming`, and one pane line says how many wait for `/boss unpark`. The first look after the unpark offers them. A rescued run is a tracked run, so a later `/boss park` parks it like any other.
- **Worker cap.** Not applied, as for any `subagent_resume` today (`cap.admit` weighs `subagent` only) and for unpark.
- **Topic gate.** A rescue is a resume, judged under the main's topic now (`surface.ts`); a refusal carries its own reason.
- **Lost while the main lived** (`host/lost.ts`). Maestro delivered the failure, so it is an end: the straggler look skips it. The lost paragraph gives the prepared call and follows the loop rule. A rescue from it is recorded in the same `rescues` list.
- **What a rescue does not bring back.** Monitors, loops, `boss_watch` watches, the in-flight tool call (the cut, told in the message), the old pane and its scrollback, a draft typed there, and the old run id. Background processes are not killed and may still be running; the message says to check.
- **Nested subagents.** A subagent's own children are not covered while it runs as a subagent: it runs no Straw Boss session. It only notes their terminals, and a reopened worker looks at them (§4a).
- **Steering.** A `running` run that Straw Boss watches is not Maestro's, so `subagent_steer` cannot reach it.
- **A leftover pane.** The pane of a run whose pi died but whose shell lived stays open. Straw Boss does not close a pane it cannot prove is an idle plain pi.
- **No main.** A main that died has its runs offered after a tower revives it. A main closed for good runs the close-out, and its tower decides (§5). A main that quit without a close (pi's `/quit`, reason `quit`) keeps its role record, so it is `quit` for the tower: revivable as today, and its revived start scan offers its stragglers.
- **Close-out and park.** A parked run of a main closed for good is listed as parked in the close-out. The reopened main still has its park record, so `/boss unpark` resumes it. For an adopter the parked entries count as `closed-out` (the table's `closed-out` row), because an adopter cannot unpark another main's record.
- **Close-out time.** A close waits at most 20 s for the close-out. A main with many tracked runs cancels them in parallel, as a park does.

## 7. Files

Rule modules read no files and import nothing with IO, like `childdead.ts` and `dead.ts`. Each file stays well under 1,100 lines. `netdata.ts` is at its 290-line cap (`tests/imports.test.ts`) and does not change. `session.ts` (425) gains about 10 lines of wiring.

| File | New/changed | Holds | Lines (est.) |
|---|---|---|---|
| `src/straggler.ts` | new, rule | `RunFacts`, `classifyRun`, `reopenedIn`, the loop rule, `noticeText`, `RESCUE_MESSAGE`, `resumeCall` (the JSON of the call) | 230 |
| `src/stragglerrecord.ts` | new, IO | read and atomic write of `straw-boss-stragglers.json` (`{v:1, runs:{[id]:{file,name,state,at,to?,why?,rescuedBy?}}, notes:{[id]:{pane,terminal}}, rescues:{[file]:[{at,run}]}}`) | 90 |
| `src/stragglerscan.ts` | new, IO | lineage from role records, the runs of a folder within 24 h, the ends in the transcripts, the facts of one run | 260 |
| `src/stragglers.ts` | new | the look: start scan, confirm looks, terminal notes, `.exit` delivery and `subagent:run-end`, watching, the notice | 280 |
| `src/host/rescue.ts` | new | the `subagent_resume` `tool_call` side (adoption, loop guard) and `tool_result` side (records) | 150 |
| `src/host/lost.ts` | changed | the paragraph uses `resumeCall` and the loop rule | +20 |
| `src/session.ts` | changed | wiring: the look under `hostOwnsRuns()` on start and on the 15 s timer; the resume guard moves into `host/rescue.ts` | +10 / −5 |
| `src/closeoutrule.ts` | new, rule | who is closed for good (`closedForGood(facts)`), the close-out record's type and steps, the stop chosen per straggler state, `closedText` (the tower notice), the reopen and adopt admissions | 140 |
| `src/closeout.ts` | new, IO | the close-out: gather, write the record, stop, mark; the closeouts folder's read, lock (`withTopicLock`'s pattern) and `taken` write | 180 |
| `src/closing.ts` | changed | await the close-out (20 s) before `s.quit` | +8 |
| `src/host/park.ts` | changed | the closed-out mark and its reworded cancelled result, beside the parked one | +20 |
| `src/server/deadwatch.ts` | changed | the closeouts sweep and its `main_closed` notice | +45 |
| `src/revive.ts`, `src/reviver.ts` | changed | the `closed-out` state, its admission, the role record restored under the lock, `taken` taken back on failure | +40 |
| `src/tools.ts`, `src/opener.ts` | changed | `boss_open_main`'s `adopt`: the checks, `taken`, the folder, the topic copy, the first message | +60 |
| `docs/how-it-works.md` and its zh-TW twin | changed | a new subsection "Stragglers" under "The subagent host", and the "A worker lost" bullet | — |
| `site/src/content/docs/reference/commands.md` and `zh-tw` twin; `skills/pi-straw-boss-subagents` | changed | `subagent_resume` as the rescue call; the operating guide's "worker ended without a result" | — |

## 8. Tests (red first)

- `tests/straggler.test.ts` (pure): each row of §1's table from facts, including the first-match order (a parked run that is also gone is `parked`; a `.exit` beats `restored`); the 24 h edge; `superseded` by a newer assistant message (and not by a newer `model_change` alone); `restoreProof` true only with the same pane, a new terminal, one plain pi, and idle or done; `looping` after two quick stops and not after one or after a slow one; `noticeText` lists at most 12 runs, says each one once, names the lost things, and gives each call as valid JSON with `name`, `item` when bound, and `autoExit: false` only for an interactive run; the looping line has no call.
- `tests/stragglerscan.test.ts` (temp folders): a first launch and a resume of the same file map to their ids; an end by `details.id`, by a legacy `sessionFile`, and by `subagent_cancel`; lineage through two `handedOver` steps, a live predecessor pending, the 8-step bound; 500 activity files older than 24 h open no script (`scriptReads` unchanged); the predecessor's transcript is read once per start.
- `tests/stragglers.test.ts` (the world of `tests/server-world.ts`, `tests/fake-clock.ts`): a main restarted with a gone run is told once after two looks 60 s apart; a `/reload` tells nothing new; a `.exit` is delivered encoded with `subagent:run-end` emitted once; a running run is watched and its `.exit` delivered; a foreign pane is listed, then offered once its pi is gone; offers are held while parked and come after unpark; after a rotation, the successor is told about the predecessor's runs and the record is written in the predecessor's folder; with `hostOwnsRuns()` false nothing runs; a send that throws is warned once and not repeated.
- `tests/rescue.test.ts`: a restored pane is closed and the resume goes through; a foreign pane still blocks; a failed close blocks; `looping` blocks a resume and not a `subagent`; a `tool_result` marks `rescued` and records the rescue; an unrelated resume is untouched.
- `tests/host-lost.test.ts` (changed): the paragraph carries the prepared call with the name.
- `tests/ledger-resume.test.ts` (new; pi-todo-ledger is not a dependency of sb, so it models the ledger's resume and import rules as `tests/park.test.ts` does, citing `herdr-owner.ts`, `import-snapshot.ts` and `move.ts` of 0.13.0; the live checks run the real ledger): a handover snapshot keeps `metadata.herdr.runs[].session`, so a resume by `sessionPath` in the successor binds to the same todo uid. A resume from a second session with an empty list binds nothing; the same session after `todo {action: "import", session: <first file>}` binds the resume to the same uid, with the owner and `metadata.boundBranch` kept.
- `tests/straggler.test.ts` (added): a foreign pane is never in a stop or a close for any state, idle time or caller; the `closed-out` row offers a run whose only end is the close-out's cancel, to the reopened main and to the named adopter only, and never to a third session.
- `tests/closeoutrule.test.ts` (pure): `closedForGood` is true for a main with no `handedOver` and no successor and an open run, and false for a member, a train, a tower, a main with `handedOver`, one with `s.saved.successor`, and one with no open run. The stop chosen per state: cancel for tracked, pane close for `running`/`idle-own`/`restored`, none for `foreign`, `straggler` and `parked`. `closedText` lists name, role, item and subject, session file, worktree and branch, and the outcome of each run, gives both calls as valid JSON, and states a cut-off close-out. The admissions: reopen and adopt refused when `taken`, over 24 h, in another workspace, or with a live pane on the file; adopt refused for a sender other than the closed main.
- `tests/closeout.test.ts` (fake host, fake Herdr): the record is on disk before the first cancel or close; a tracked run is cancelled through the host and its result is reworded with no turn; a proven pane is closed; a foreign pane stays open and is listed; the straggler records become `closed-out`; a Herdr that hangs lets the close quit after 20 s with step `closing`; a main with a successor, and a main with no open run, write nothing and close as before.
- `tests/deadwatch.test.ts` (added): one `main_closed` notice per record, keyed and marked `told`; none for `taken`, `expired` or over 24 h; a record at `closing` is noticed only after 2 minutes, saying the stops are not confirmed; no tower serving means it is tried again the next minute.
- `tests/revive.test.ts` (added): a closed-out main is listed and revived, its role record restored and `taken` written under the lock; a second reopen and an adopt after it are refused; a failed revive takes `taken` back.
- `tests/opener.test.ts` (added): `boss_open_main {adopt}` writes `taken` with the reserved id before pi starts, opens in the closed main's folder with a copy of its topic, and sends the import as the first instruction; a second adopt and a reopen after it are refused.
- `tests/stragglers.test.ts` (added): the adopter's lineage includes the closed main; its notice is held until the import, and sent after 10 minutes with the missing-import line.
- `tests/rescue.test.ts` (added): the adopter's resume of a closed-out file is blocked before the import and passes after it.
- **Live**, in scratch workspaces of the default Herdr (AGENTS.md "Live checks"): a scratch main launches a worker with `item` and a task that sleeps 5 minutes. Quit the main's pi, `kill -9` the worker's pi (PID from `herdr pane process-info`), then start the main again with `pi --session <its file>`. Within about two minutes the main gets one notice with the call. It calls it, and the worker comes back in a new pane: its resume script carries `PI_SUBAGENT_AGENT=worker`, its session's model and thinking are unchanged, and the todo's `metadata.herdr.runs` gains the new id. A `/reload` afterwards says nothing new. The Herdr restore case is covered by unit tests only: a live Herdr restart would end every pane of the default Herdr.
- **Live, close-out**, in a scratch workspace with its own tower: a scratch main launches a worker with `item`; `/boss close` in the main. Then check:
  - the worker's pane is gone and its worktree is intact;
  - within two minutes the tower gets one `main_closed` notice naming the worker, its todo and its session file;
  - the tower adopts: the new main imports, makes the call, and the todo's `metadata.herdr.runs` gains the new id under the same uid.

  Repeat with a reopen instead of an adopt.

## Boss decisions (2026-12-01)

1. **A pane someone started by hand:** 「只回報，不關它」. It is reported and never closed, the close-out included, and offered once its pi is gone (S8, §4).
2. **A main closed for good:** 「一併關閉，通知塔台，看是否需要把 main 重開或是開一個領養的 main agent」. Its runs are closed with it, the tower is told, and the tower reopens it or opens an adopter (S11 to S14, §5). Where the two decisions meet, the first one wins: a pane someone started by hand on one of the closed main's runs is listed in the tower's notice and left open.

## Risks

- A Herdr restart within 15 s of a launch leaves no terminal note, so that run is `foreign` and waits for its plain pi to quit (the safe side).
- `superseded` by a newer assistant message can hide a run that the boss continued by hand and then left unfinished. The notice still lists it without a call, so the main can resume it on purpose.
- The predecessor's transcript is read whole once per start. A 100 MB main file costs about a second of IO at start, off the 15 s timer.
- An adopter that makes a todo call before the import cannot import any more (the ledger needs an empty list). Its rescues stay blocked, and its notice says so. The tower can still adopt with another main only if it first releases `taken`, which this spec does not offer; a reopen is refused once the work is taken. The first message and the hold make this unlikely, and a fix would need `append` for snapshot imports in pi-todo-ledger.
- A close-out holds a close for up to 20 s when Herdr is slow.

## Tasks

One branch, `feat/straggler-rescue` from `origin/main` a465f829, sequential (tasks 2 to 8 share `session.ts`, the records and the revive and open paths). One commit per task, Conventional Commits.

### 1. Rules
- **Files:** `src/straggler.ts`, `tests/straggler.test.ts`.
- **Behavior:** §1's table, the restore proof, the loop rule, the notice, the rescue message and call (§2).
- **Constraints:** no IO and no pi or typebox imports (`tests/pure-imports.test.ts`); reuse `childdead.ts` constants (`LIVE_MS`, `CONFIRM_MS`, `LOOKS` from `dead.ts`) and `inherit.ts` `encoded`.
- **Acceptance:** `npm run test:one -- tests/straggler.test.ts` red before, green after.
- **Depends on:** none.

### 2. Record and scan
- **Files:** `src/stragglerrecord.ts`, `src/stragglerscan.ts`, `tests/stragglerscan.test.ts`.
- **Behavior:** §1 "What is read" and "Lineage and ownership"; the record format of §7.
- **Constraints:** `netdata.ts` unchanged (it is at its cap); scripts are read only for runs active in the last 24 h; atomic tmp-and-rename writes, as `park.ts` does.
- **Acceptance:** `npm run test:one -- tests/stragglerscan.test.ts`.
- **Depends on:** task 1.

### 3. The look and the notice
- **Files:** `src/stragglers.ts`, `src/session.ts` (wiring), `tests/stragglers.test.ts`.
- **Behavior:** S2, S3, S5, S6, S7; terminal notes; park hold; the pane line and the digest line.
- **Constraints:** runs only when `hostOwnsRuns()`; never in a tower or a subagent; the record is written before each send; the tests follow AGENTS.md "Tests" (`sw.ctx()`, the fake clock, no wall-clock waits).
- **Acceptance:** `npm run test:one -- tests/stragglers.test.ts`.
- **Depends on:** task 2.

### 4. The rescue call and the lost paragraph
- **Files:** `src/host/rescue.ts`, `src/host/lost.ts`, `src/session.ts` (move the resume guard), `tests/rescue.test.ts`, `tests/host-lost.test.ts`, `tests/ledger-resume.test.ts`.
- **Behavior:** §3 steps 1, 2 and 4; S10.
- **Constraints:** the only new refusal here is `looping` (task 8 adds the import guard); a resume of a file with no `offered` record behaves exactly as today.
- **Acceptance:** `npm run test:one -- tests/rescue.test.ts`, then the same for `tests/host-lost.test.ts` and `tests/ledger-resume.test.ts`.
- **Depends on:** task 3.

### 5. The close-out
- **Files:** `src/closeoutrule.ts`, `src/closeout.ts`, `src/closing.ts`, `src/host/park.ts`, `tests/closeoutrule.test.ts`, `tests/closeout.test.ts`, the foreign-pane and `closed-out` cases of `tests/straggler.test.ts`.
- **Behavior:** §5 "Who is closed for good" and "The close-out, step by step"; the table's `closed-out` row.
- **Constraints:** the record before any stop; never a foreign pane; at most 20 s added to a close; a close with no open run is unchanged.
- **Acceptance:** `npm run test:one -- tests/closeoutrule.test.ts`, then the same for `tests/closeout.test.ts`.
- **Depends on:** task 4.

### 6. The tower's notice
- **Files:** `src/server/deadwatch.ts`, `tests/deadwatch.test.ts`.
- **Behavior:** §5 "The tower's notice".
- **Constraints:** facts written by code, run texts framed; one notice per record; nothing after 24 h.
- **Acceptance:** `npm run test:one -- tests/deadwatch.test.ts`.
- **Depends on:** task 5.

### 7. Reopen
- **Files:** `src/revive.ts`, `src/reviver.ts`, `tests/revive.test.ts`.
- **Behavior:** §5 "Reopen".
- **Constraints:** `taken` under the revive lock, taken back on a failed revive; every refusal a dead main gets still applies.
- **Acceptance:** `npm run test:one -- tests/revive.test.ts`.
- **Depends on:** task 6.

### 8. Adopt and the todo carry-over
- **Files:** `src/tools.ts`, `src/opener.ts`, `src/stragglerscan.ts` (the adopter's lineage), `src/stragglers.ts` (the hold), `src/host/rescue.ts` (the import guard, §3 step 3), `tests/opener.test.ts`, `tests/stragglers.test.ts`, `tests/rescue.test.ts`, `tests/ledger-resume.test.ts` (the cross-session cases).
- **Behavior:** §5 "Adopt" and "The todo binding across launchers".
- **Constraints:** reopen and adopt exclude each other through `taken`; the carry-over is the ledger's own `import {session}`, with no change to pi-todo-ledger.
- **Acceptance:** `npm run test:one -- tests/ledger-resume.test.ts` first (it pins the ledger behaviour the design rests on; the live close-out check confirms it with the real ledger), then `tests/opener.test.ts`, `tests/stragglers.test.ts` and `tests/rescue.test.ts`.
- **Depends on:** task 7.

### 9. Docs
- **Files:** `docs/how-it-works.md`, `docs/how-it-works.zh-TW.md` (line for line, and move its commit line), `site/src/content/docs/reference/commands.md` and its `zh-tw` twin, `skills/pi-straw-boss-subagents/SKILL.md`, `prompts/tower-run.md` (`main_closed` beside `main_died`), the status line of this spec.
- **Behavior:** a "Stragglers" subsection under "The subagent host" with stable anchors, and "A main closed with unfinished subagents" under "Reviving a dead main"; "A worker lost" names the prepared call; `boss_open_main`'s `adopt` and `boss_revive_main`'s closed-out admission in the command reference.
- **Acceptance:** `npm run test:one -- tests/twin.test.ts`, `cd site && npm ci && npm run build`.
- **Depends on:** task 8.

### 10. Join checkpoint (the coordinator)
- `npm run check` and `npm test` once on the branch head, then the two live checks of §8. Review by one fresh-context reviewer (the work touches the two-pis guard and pane closing, both safety rules). Merge and release follow the coordinator's usual flow.

## Change log (implementation, 2026-12-01)

Where the code reads the spec, decided by the reading closest to the boss's decisions:

- **`encoded` moved.** A rule module reaches no IO (`tests/pure-imports.test.ts`), and `inherit.ts` reads files, so `encoded` moved into `src/straggler.ts`; `inherit.ts` re-exports it.
- **Module layout.** The close-out's records (read, list, lock, `taken`), the reopen (`reopenClosed`), the adopt's plan and text, the adopter's lineage, hold and import guard (`adoption`), and the close-out's wiring (`mainCloseout`) are in `src/closeout.ts`. `shapeOf`, `parkOf`, `itemOf` and the close-out's `survey` are in `src/stragglers.ts`. No `netdata.ts` change: `stragglerscan.ts` reads the scripts itself, only those of runs active in 24 h, and counts its reads in `scanReads`.
- **A cancelled result is the cancel's end.** A `subagent_result` with `error: "cancelled"` counts as a cancel, so the close-out's own cancel (its result lands in the closed main's transcript) is no end for the reopened main or the adopter; for anyone else a cancel is an end as before.
- **Terminal notes** are written for a tracked run whose script's `# Surface:` pane runs its session file; no `process-info` is asked for the note.
- **The lost paragraph** takes `item` from the result's `details.item` and `autoExit: false` from the run's own launch script (`PI_SUBAGENT_AUTO_EXIT=0`), and drops the call under the loop rule.
- **The loop rule's "without a report"** reads the rescuing session's transcript: a rescue whose run id has a `subagent_result` or `subagent_ping` with no error reported. A rescue is noted when its file had an `offered`, `adopting` or `closed-out` record, or when its message starts with the rescue message's head (a rescue from the lost paragraph).
- **Where the look starts.** Once Herdr placed a session that is not a tower, a barred one included (it may still launch subagents); `active()` keeps it off outside sb's host and in a tower.
- **Adopt and reopen undo.** A reopen or an adopt that fails takes `taken` back (and a reopen removes the role record it restored), so the tower can try again or choose the other.
- **Lists.** `boss_revive_main {action: "list"}` (the pi tower's and the tower run's) adds the workspace's closed-out mains that a reopen or an adopt may still take.
- **A main closed again before its rescues (SR-F004).** The close-out's survey counts a run whose record is `offered` or `adopting`, with no later end, as open (classified again as if never told), and takes the adopter's heads and its own `closed-out` runs (`adoption`'s `heads` and `mine`). So a main closed before it rescued its offered runs, or an adopter closed again, still writes a close-out and its tower is told.
- **Parked runs of a reopened main (SR-F010).** §1's `closed-out` row and §6 disagree; the code follows §6: the reopened main's parked runs stay `parked` and go to `/boss unpark`, and an adopter does not count the closed main's park record. Closed-out offers are not held while the park waits.
- **Wrap-up and handover are normal ends (the boss, 2026-12-02: 「Wrap up or handoff 掉的，記得都要當成正常結束」).** A main closed by a wrap-up (boss_wrap, the idle wrap-up), by its handover's close (rotclose.ts), or by its tower after a done report or a handover (boss_close_main) runs no close-out: no cancel, no `main_closed`. Only the boss's own close (`/boss close`, the page's close) closes out. A run whose session wrapped up or handed over (a `boss_wrap`, `boss_handover` or `boss_rotate` call, or an intercom `handover`) is `ended`, never offered.
- **A close-out whose workspace is gone (live check, 2026-12-02).** Closing a workspace's only main can make Herdr drop the workspace, and its tower with it. The close-out record keeps the workspace's label. When Herdr no longer has the workspace, the sweep tells a served workspace of the same label, else the head tower (whose notice says to open a workspace with that label in the main's folder), and keeps trying each minute until 24 h. A reopen or an adopt is admitted in a workspace of the same label once the old one is gone; the reopened role record names the new workspace.
- **A reopened worker stays a worker (the boss, 2026-12-29: 「回報 sb 的 agent ，你好像和本來的 main agent 斷開了」).** §4a, with the changed rows of §1 and §4. A message sent without waking its reader (`noWake`) is no longer read as a cut turn (`cut.ts`).
- **Review of §4a (2026-12-29).** RC-F001 to RC-F006: the `session_shutdown` finish, the note that was given up, the worker's own subagents and monitors, `/boss` where no main can be, the `taken` row, and the mark that counts for its own run only.

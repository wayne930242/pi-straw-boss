# One main per topic: topic identity, the topic gate, and owed replies

Status: built on `feat/topic-mains` (base 0.120.0, `03a7330f`), not released; ships as 0.124.0. Step 1 of the boss's design 「sb：用主題管理 main，主題之間經由塔台溝通」 (2026-11-29): items 1 (topic identity), 2 (the tool-layer gate and the hand-off to the tower) and 4 (owed replies).

## Why

A long-lived main kept taking new topics, and its context piled up: one coordinator held sb, anchorloop, ttt, evals and bridge work in one session (153 MB, many compactions) and missed a reply it owed. sb only had a soft line in `prompts/planning.md` §5 ("Another project: use `call_tower` with its `workspace` to open a main there"), split by project rather than topic, and nothing enforced it. The boss's direction: manage mains by **topic**, and let topics talk **through the tower**; fix it in the process, not by a one-off cleanup.

## Decisions

- **The tower decides topics** (the boss, relayed 2026-11-29: "the tower decides topics. It sets a main's topic when it opens or routes to it, and only the tower may widen one, at a main's request or when it routes new work. The boss and `boss_open_main` callers may propose a topic, but the tower records it."). sb records a topic as the tower's (`by: "tower"`) only through the tower's own tools: `boss_open_main` and the new `tower_topic`. Anything else is a proposal or a derivation, flagged on the board until the tower records one.
- **A main narrows, never widens.** `boss_topic` lets a main reword its name or scope and drop repos; a repo it does not already have is refused with the `call_tower` args that ask the tower to widen it.
- **The gate refuses, it does not warn** (the boss chose 「照做，先做第一步」 over 「把關先只提醒、不拒絕」).
- **A new `why: route`** for `call_tower`, rather than `blocked`: a `blocked` main waits on someone; a `route` call hands work away and goes on. It wakes a tower run at once (as `blocked` does), and the sb server adds a notice naming the main whose topic covers the route's repo, or saying none does.
- **The gate applies to a main only**, never to a tower, a train, an integrator (kind `integrator`) or a member, which keep their rules. A main opened for a teammate's device (kind `worker`) is a main and is gated like one.

## Data model

One file per main: `<state>/topics/<session id>.json`, in the state folder (beside `board/`), written atomically, mode 0600:

```json
{ "v": 1, "session": "01a21d65-…", "name": "sb tower and releases", "scope": "pi-straw-boss: tower, server, releases",
  "repos": ["/Users/weihung/projects/pi-straw-boss"], "by": "tower", "at": 1795800000000, "tower": "sb-tower-w15X", "why": "opened for a route from main ttt" }
```

| Field | Rule |
|---|---|
| `name` | 1 to 40 characters, no control or format characters (the board's `checkText`). |
| `scope` | 1 to 160 characters, one line. |
| `repos` | 1 to 8 entries. An absolute path (`~` expands), a bare repository name (`pi-straw-boss`), or a name with an app folder (`moldplan-center/apps/fe2`). |
| `by` | `tower` (recorded by a tower), `proposed` (`boss_promote`'s `topic`), or `derived` (sb's migration). Only `tower` is settled; the board and the tower's views flag the other two as provisional. |
| `tower`, `why` | Who recorded it and why (a tower's record only). |
| `narrowed` | When the main last narrowed or reworded it (`boss_topic`). |

**Repository identity.** A path resolves to its checkout with `checkoutOf` (`src/procs/worktree.ts`), and a linked worktree to the main checkout its `gitdir` points into (`<repo>/.git/worktrees/<name>` gives `<repo>`), so `~/.herdr/worktrees/pi-straw-boss/feat-x` and `~/projects/pi-straw-boss` are one repository. An entry covers a path when both resolve to the same repository and the path is inside the entry's folder (the repository root covers the whole repository; an app folder covers itself). A bare name covers a repository of that folder name; `name/sub` its app folder. A path in no git checkout (`/tmp/x`) is no repository: the gate does not judge it.

**Defaults and migration.** A main with no file gets one derived once (`by: "derived"`, published under the file's lock by a hard link of a whole temporary file, so it never replaces the tower's and is never read half written): its name is the session's name (else `main of <tab>`), its scope says it was derived, and its repos are the repository of its folder plus those its open todos already target (each anchor's paths and `metadata.cwd`). The board flags it provisional until the tower records one.

**The name of a derived topic** follows the main's name (2026-12-30: 26 of 135 files held `subagent-chat-<id>`, pi-intercom's stand-in for a session with no name yet, because a session gets its first name a second or two after its first turn begins). That stand-in is never taken: the name is `main of <tab>` until there is one. The main corrects its file when it is renamed and at each turn, and the server once a minute for every main it knows by name, parked and idle ones too (`followNames` in `src/topic.ts`). The file's `at` stays, so it still runs out after a week. A tower's record and a proposal are never changed, nor is a derived topic the main reworded or narrowed itself, unless its name is still the stand-in.

**A provisional topic never refuses** (review F001; the parent's decision, 2026-11-30: stop guessing). A derived or proposed topic is a guess, and a guess that refuses locks a main out of work it already has (a worktree written only in a todo's description) or lets the wrong work in. So the gate refuses only against a topic the tower recorded (`by: tower`, which a successor inherits). Outside a provisional topic the call passes; each pass is logged to `<state>/topics/overrides.jsonl` (`provisional: derived|proposed`), and the main is told once per repository (every repository one call reaches), appended to the result of that very call (by its id; a ledger change is the running `todo` or `flow` call whose input is its params, else the only one running; one sb cannot tie to a call is sent as a message of its own):

```
sb: this worker subagent works in ttt/apps/fe2 (/Users/weihung/projects/ttt/apps/fe2), outside this main's provisional topic «sb + ttt» (pi-straw-boss; derived by sb). sb let it through: it refuses only against a topic the tower recorded.
Ask the tower to confirm your topic with it, or to route the work to the main of that topic:
call_tower {"why":"route","route":"/Users/weihung/projects/ttt/apps/fe2","reply":true,"message":"confirm my topic with ttt/apps/fe2, or route this work: <the work, with the boss's words verbatim>"}
sb tells you this once for ttt/apps/fe2.
```

Refusal starts once the tower records the topic.

**Who holds one.** `holdsTopic` (`src/topic.ts`) is the one rule on every side (review F005): a session in the net as a main whose kind is not integrator. A main's own pi adds that it is no train and no tower run, and settles the kind's migration by name (`integ <project>`) before it derives anything. An integrator, a train, a tower and a member get no topic derived, none shown on the board, in `tower_list` or in a brief, none recorded by `tower_topic`, and are never a route's candidate.

**Writes.** Every write, the first record too, goes under the file's lock (a `.lock` folder beside it, made whole with its owner's pid and a token in one rename, taken over only when that process has exited, never for its age, and released only while its token is still the caller's), carries `rev` (how many times the file was written over), and names the version its writer read: a file that moved on meanwhile refuses it (`TopicConflict`), so a narrowing or a `tower_topic` call is made again on what is there now, and a proposal gives way to the tower's record (review F009). The file's mode keeps other accounts out; it does not tell one main of this account from another, and whether "only the tower" becomes such a boundary is the boss's decision, left as it is.

**Rotation.** `boss_handover` hands the old main's record to its successor once the successor joined and before the handoff reaches it, under the successor's session id with its scope, repos, `by` and tower kept (review F002), so the successor's first turn derives none. A record that cannot be written for the successor stops the handover: its pane is closed, nothing is handed over, and the result says why. `boss_open_main` without `topic` records the tower's default: the tab label as the name and the repository of the folder the main opens in.

## Who sets it

| Who | How | `by` |
|---|---|---|
| A tower opening a main | `boss_open_main` `topic: {name, scope, repos}` (or the default above), written after the new main joined and before the handoff, which names it | `tower` |
| A tower routing work or asked to widen | `tower_topic {main, name?, scope?, repos?, why}`: sets, confirms, or widens a main of its workspace | `tower` |
| A session promoting itself | `boss_promote` `topic` (optional): a proposal; a tower's record is never replaced by one | `proposed` |
| The main itself | `boss_topic {name?, scope?, repos?}`: rewording or narrowing only | unchanged |
| sb | the migration above, once; after that only its name, as above | `derived` |

## Where the topic shows

- `board_read`: each local row of a main carries `topic` (`name`, `scope`, `repos` by folder name, `provisional` when not the tower's), and `owed` (below). Never in a remote turn. A query by `topic` also finds a main by its own name.
- The tower run's brief: each main's line names its topic, `[provisional]` when it is one, and `owes N replies`.
- `tower_list`: each tab's `topic`.
- The main's own handoff from `boss_open_main`: `Topic: <name>: <scope> (repos …)`.

## The gate: where it hooks in

| Gated call | Hook | Read-only that passes | Override field |
|---|---|---|---|
| A writing `subagent` launch: any role but the read-only ones, a bare launch included; a `subagent_resume`, judged again under the topic of now as a launch of no known role | sb's subagent host (`src/host/surface.ts`) asks the main's extension over the event bus (`straw-boss:topic-gate`, with the child's folder and the main's own) in the tool's `execute`. The folder is the one the child starts in, by Maestro's own rule (`resolveLaunchRequest`): the call's `cwd` when it gives one (an empty one too), else the role's; an empty or missing one is the main's folder; a relative call `cwd` is read against the folder pi started in, a relative role `cwd` against pi's agent folder (`getAgentDir`, its `~` expanded); for a resume, the `cwd` of its session file's header (review F007). The host asks after pi validated the call and after `session.ts` promoted a member that launches; the main's answer is a refusal or none. The host adds the optional `topicOverride` parameter and strips it before Maestro sees the call. | `scout`, `reviewer`, `adversarial-reviewer`, `visual-tester`, and a role whose name says scout, research or review | `topicOverride` |
| A worktree or branch: `git worktree add`, `git branch <new>` and its `-c`/`-C` copies, `git checkout -b`/`-B`/`--orphan`, `git switch -c`/`-C`/`--orphan`, `herdr worktree create` | `bash` `tool_call` in the main (sb has no worktree helper: its host refuses Maestro's `worktree` and says to run `git worktree add`). The repository is the one git runs in (`-C`, `--git-dir`, `--work-tree`, a `cd` before it, else the session's folder), not the new worktree's path; for `herdr worktree create` the one Herdr picks by its own flags: `--cwd`, else the checkout of the workspace `--workspace` names, else of the workspace Herdr has selected (its one focused workspace), each its worktree's checkout, else its first pane's folder. When sb cannot tell, a tower-recorded topic refuses the call and asks for `--cwd`. Only the word a simple command runs counts (past `A=b`, `env`, `sudo`, `command`), a subshell's `cd` ends with it, and the string of `bash -c`, `sh -lc` or `eval` is read as commands; a script the command runs is not read (review F006). | every other git command, every read | `# sb-topic-override: <the boss's words>` as a comment in the command |
| A todo whose anchor or `metadata.cwd` targets another repository: each task a change points somewhere new, on its own with its own override (review F008): the targets it did not have before, its anchor read in its `cwd`; with the ledger, every task of `after` against `before` (`create`, a batch, an `update`, an `import` or flow append), without it the call against the task as the branch has it | pi-todo-ledger's change guard `sb-topic` (`todo:guard`, v1, `imports: true`), registered from sb's side on the ledger's own event; beside rpiv-todo, the `tool_call` of `todo` (it stands down once the ledger is known, as the train guard does). The gate does not live in the ledger package. | reads (`list`, `get`), a todo whose targets did not move | `metadata.topicOverride` |

A path in an anchor is a word that starts with `/` or `~/`, or follows `cd`, `-C`, `--prefix`, `--cwd` or `--dir`; a relative path is the main's own folder. Only paths inside a git checkout count.

**Override.** The field must quote at least 4 characters from one prompt the boss submitted in this pi session's terminal, with whitespace folded. On submit or follow-up, sb reads the editor text and checks that pi cleared the editor. It keeps each submission separately until its matching input event, even if compaction delays the event until after other prompts have been submitted. pi runs registered extension commands before the input event. Its public command list does not enumerate the built-ins its TUI intercepts. sb therefore requires an actual matching prompt input: `/settings` opens the settings UI and supplies no prompt; an unregistered `/x …` that pi forwards as text counts like any other submitted prompt. On the Enter path, pi runs shell only when text remains after `!` or `!!` and trimming. An idle Alt+Enter takes that path; a follow-up queued during streaming or compaction bypasses shell parsing and can supply the quoted words. Either prefix alone is a prompt, though neither meets the four-character override minimum. Every sb write to the editor taints the whole destination draft before delivery, including a key-panel edit, paste, prompt or follow-up. Each call owns an in-flight mark from before dispatch until it returns, whether it succeeds, fails or cannot confirm delivery. No submission counts and no clear can release the draft while any call is in flight; a hung call has no expiry. Only confirmed success changes the mark to applied. A timeout, error or unconfirmed reply leaves an unknown outcome: stay tainted until the boss clears the editor. If all sends succeeded, a submission or an observed empty editor can release the applied marks. If any outcome is unknown, neither submitting nor waiting suffices. The boss must clear the editor after a full minute without sends, measured from the last call to settle. The minute is a recovery rule, not a guarantee that Herdr canceled its write. Normalization, further manual edits and a local Enter cannot make any part of a tainted submission count. To authorize the work the boss retypes the quote in a fresh draft. Only a matching `interactive` input event, before pi expands skills and prompt templates, earns a private record. sb keeps the raw text in memory and in `<state>/typed/<pi-session-id>.jsonl` (directory 0700, file 0600); reload uses the same file, a fork has a different ID. Neither a `user` message nor a custom session entry is evidence. Intercom deliveries, Straw Net sends, RPC, `sendUserMessage` and template bodies do not count. This distinguishes normal pi and sb input sources; it does not protect against a process running as the same OS user deliberately altering sb’s state files or controlling the terminal. An absent match gets the existing refusal. A pass is logged as one line of `<state>/topics/overrides.jsonl` (`at`, `session`, `name`, `tool`, `repo`, `quote`) and told in the main's pane.

**What the gate never touches:** towers (resident and runs), trains, integrators, members, subagents (they load no gate), reads and status commands.

## Refusal texts

The three refusals share one form (`<what>` and `<field>` vary):

```
sb: outside this main's topic. Topic «sb tower and releases» covers pi-straw-boss; this <worker subagent | resumed subagent | worktree | branch | todo> works in ttt/apps/fe2 (/Users/weihung/projects/ttt/apps/fe2), so sb refused it.
Hand it to the tower, which routes it to the main of that topic or opens one:
call_tower {"why":"route","route":"/Users/weihung/projects/ttt/apps/fe2","reply":false,"message":"<the work, with the boss's words verbatim>"}
Only the tower widens a topic: to take ttt/apps/fe2 into yours, say so in that message. If the boss said to do it here, repeat the call with <field> holding his words verbatim.
```

A bad override: `sb: the topicOverride words are not in any of the boss's messages in this session; quote him verbatim, or route the work with call_tower (why route).` The place keeps its folder inside the repository (an app's; a file's folder), in the text and in the route, so the tower never reads app work as the whole repository (review F003). A provisional topic refuses nothing; its notice is above.

## The route

`call_tower` takes `why: "route"` and `route` (the repository or app path the work is in; required with `route`, refused with any other `why`). The header carries `why=route route=<path>`. In the sb server, the tower gate (`src/server/towergate.ts`) queues a route call as it queues a `blocked` one, and first posts an sb notice to the run (`src/server/topicroute.ts`): the live mains of the workspace whose topic covers the path (`main X (session …), topic «…»: hand it there with tower_reply`), or, with none, `no main's topic covers <repo>: open one with boss_open_main and topic {name, scope, repos: ["<path>"]}`, and, when the sender's own topic covers it (a widen request), says so. A topic covers a route one way only: an entry that is the route's repository or app, or a folder above it; an app topic never covers its whole repository (review F003). The run decides: it routes with `tower_reply`, widens with `tower_topic`, or opens with `boss_open_main`. A tower run's own `call_tower` keeps `route` through the sb server's proxy (review F010). A resident tower (`towerRuns` off) gets the call with no notice and reads the topics in `board_read` and `tower_list`.

## Owed replies

**What is owed.** sb reads the main's own branch (pure, no store of its own: it survives `/reload`, a restore, and a compaction that keeps the entries): each pi-intercom message (`custom_message` `intercom_message`) that arrived for the main and

- is an intercom `ask` (`details.message.expectsReply`), or
- carries sb's header with `reply=expected` (a tower's forward that expects a reply, any message marked `reply`), except a `kind=handoff` (a tower's open, a successor's): its answer is the done report the work ends with, which the opener tracks, and a reminder every turn would only ask for an early one.

**What clears it.** A later successful call of the main on the same branch:

- `intercom` `reply` or `send` that succeeded (no `details.error`, not `delivered: false`) and whose result or record names it (`replyTo`), which clears that one item only; a native ask, a tower's too, clears this way alone and is reminded as an intercom reply to its id, never as a `call_tower`; for an sb message (no native ask), a `send` or `ask` to its sender with no `replyTo` (by id, an id prefix of 8 or more, or name). A send with no `replyTo` never answers a native ask (review F011);
- for an item whose header says `role=tower`: a successful `call_tower` to that tower (its result's `towerId`), which is how a main answers a tower; a reply to one sender never clears another's (review F011);
- a later message from the asker that supersedes or retries it (`supersedes`, `retryOf`);
- 24 hours after it arrived.

pi-intercom 0.19.0 tells no extension when an asker cancels an ask (its `message_control` stays inside the extension), so an ask cancelled that way stays owed until it is answered or lapses; this is a contract gap for pi-intercom, recorded here, not worked around.

**Amendment (boss 2026-12-06, B4).** An ask pi-intercom itself reports closed clears too: its refusal of a reply as matching no open ask (`E_REPLY_TARGET`), and an `intercom reply` refused with `Session not found`, are the two cases where pi-intercom dismisses the ask; the owed item goes with it (the `replyTo` the call named, else the one native ask open from the asker it addressed, else nothing). The reminder fired twice for such an ask the night of 12/05 while the main had already sent its answer as a plain message.

**The reminder.** At `before_agent_start` (the start of the main's next turn), sb adds one message for the items that were owed when an earlier turn ended (an item with an assistant message after it on the branch): who asked, when, the first 120 characters of what, and the way that reaches the asker: `intercom reply` for a native ask, `intercom send` to its sender for an sb message marked `reply=expected` (pi-intercom refuses a `replyTo` for a message that was no ask of its own), `call_tower` for a tower's (review F011). A turn reads only what the branch gained since the last read, and a branch that changed under it whole (review F012). One message per turn at most, so an item is reminded at most once per turn for its life; an item that arrived for this turn is not reminded in it. The message is not shown in the pane (`display: false`), as the tower digest is not.

**On the board.** At each turn end the main writes `<state>/owed/<session id>.json` (`{ v, session, items: [{ from, at, text }] }`, removed when nothing is owed and at quit); `board_read` shows `owed` on the main's row and the tower brief `owes N replies`.

## Prompts

- `planning.md` §5: "Another project: use `call_tower` …" becomes a sentence naming the gate (outside your topic, sb refuses the worker, worktree or todo; `call_tower` `why: route` hands it to the tower). `planhint.ts` sends §5 on an insert, so the planhint tests run on it.
- `main.md`: one line on the topic (what it is, `boss_topic` narrows, the tower widens, owed replies are reminded).
- `tower-run.md` and `tower.md`: route by topic, record topics with `boss_open_main` `topic` and `tower_topic`; widen only at a main's request or when routing new work.

## Out of scope (later steps of the design)

- Item 3: topics talk only through the tower (no direct main-to-main dispatch, cross-topic dependencies through `blocked`/`shared` recorded on both sides). `call_peer` and intercom between mains stay as they are.
- Item 5: `boss_split` (handing todos, branches, worktrees, monitors, owed replies and running children to a new main) and closing a finished topic beyond `boss_wrap`.
- Item 6: rotation metrics (compactions, overrides, owed reminders) and their thresholds.
- Gating subagents of another host (pi-herdr-agents): the gate is in sb's own host, the default.
- Matching work to a topic by its words: the gate compares repositories and app folders only.

## Tests

- `tests/topic.test.ts`: the store, the repository identity (a linked worktree is its repository), coverage, the derivation, the migration of a main without a topic (provisional, flagged on the board), `boss_topic` narrowing and its refused widening, `tower_topic`, a promotion's proposal, and `boss_open_main` with `topic` recording it for the opened main and naming it in the handoff.
- `tests/topic-gate.test.ts`: each refusal (worker subagent, worktree, branch, todo on both the ledger and the `tool_call` path) with its `call_tower` args; read-only roles, reads and status commands pass; an override with the boss's words passes and is logged, one without them is refused; towers, trains, integrators and members are not gated.
- `tests/topic-host.test.ts`: through sb's real subagent host and Maestro engine (`createHost`), a worker launch outside the topic is refused before Maestro, a scout passes, and `topicOverride` is stripped.
- `tests/topic-route.test.ts`: a `route` call through a real tower intake (`tower-world.ts`) wakes a run with the notice naming the matching main, or saying none matches; the run's brief shows each main's topic and what it owes.
- `tests/owed.test.ts`: an ask is owed, reminded once at the next turn, shown on the board, and cleared by the reply; a tower's `reply=expected` item cleared by `call_tower`; 24 h lapse; no reminder for the turn's own message.

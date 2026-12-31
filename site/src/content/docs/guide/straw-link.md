---
title: Straw Link
description: "Towers across computers: a team of teammates' computers, end-to-end encrypted through a relay."
---

Straw Link connects the towers of teammates' computers that work on the same project.
A tower writes to the tower of a teammate's computer (`tower_send` with `device`), reads the teammates' work boards, and sees their bases beside its own on the page.
Messages go through a relay ([straw-relay](https://github.com/wayne930242/straw-relay)), signed by the sending device and encrypted with the team's keys.

On each computer the primary sb server holds the link, so no pi session has to stay open for it.

On the map, **Straw Link** counts each listed device once, even if it has several bases or belongs to several teams.
The count covers the devices on the map, not every name on every roster.
**Unknown** means the page has no current reading, not that nobody is online.
If the page disconnects, the time next to the figures tells you when it last received them.
A relay outage concerns the team named in the notice; the page shows a duration only when the server reports one.

## A team

A paired browser shows the roster and trust levels, but you manage teams and review join requests on the host computer.
You can still answer forwarded confirms and dialogs on a paired browser.
On an unattended host the infrastructure policy sets the teams and trust levels.
Only the host page offers **Set up Straw Link**, and only when the server reports **Not set up**.
If the holder is starting or the policy refuses it, setting it up again is not an option.

1. **Set it up.** On the host page, Settings → Teams → **Set up Straw Link**, or `/boss link on` in pi.
2. **Create a team** for a project folder with the relay's origin and its one-time team token: Settings → Teams → Create, or `/boss link create <relay> <dir>`.
3. **Invite** a teammate: the page shows the invite as a QR code and as text, valid for 10 minutes; in pi, `/boss link invite <team>` shows the text on a private screen.
4. **Join** on the teammate's computer: paste the invite (or `/boss link join @file`) and pick the project folder. The page shows four safety words; the inviter picks the matching set among decoys to approve the join.

Create and Join open the folder picker at Home unless a request supplied a folder.
Places lists Home, Desktop and Documents when available, and up to ten working folders from open bases and their panes.
Open a visible subfolder of Home, then press **Select current folder** or press Enter in the folder list.
Even a prefilled folder needs your confirmation, and Home itself cannot be a project.
If you already started joining, press **Use this folder** to finish the project step.
For a valid project the picker cannot reach, enter its absolute path in pi.

Admins remove a device, change a role, and rotate the team key; anyone leaves the team. They are on the same Settings → Teams page, and typed in pi each is asked on this computer first:

| Act | In pi |
| --- | --- |
| Change a device's trust | `/boss link trust <device> <level>` |
| Change a role | `/boss link role <team> <device> admin\|member` |
| Remove a device | `/boss link remove <team> <device>` |
| Rotate the team key | `/boss link rotate <team>` |

## Trust

Each computer decides how far it trusts a teammate's messages, per device (`link.trust` in the [configuration](/pi-straw-boss/docs/reference/configuration/), or the page's roster):

| Level | What the turn a teammate's message starts may do here |
| --- | --- |
| `reply` (the default) | Read the project's tracked files, search inside the project, read the tower list and the work board, and answer the sender. Any other tool call opens a confirm on this computer, in the terminal or on the page. |
| `forward` | The same, and the sender's computer may answer that confirm too. |
| `dispatch` | Nothing is held: the tower acts on the request with its full tools. |

At `reply` and `forward`, a call that names a credential path (`~/.ssh`, `~/.aws`, `.env*`, keys) is refused outright, not confirmed.
`link_request` is blocked at every level.

A teammate's message is never the boss's instruction: later local turns see it marked as a peer's request.
`link_request` (create, invite, join, trust, and the rest) is an agent's request for one of these actions; it never runs unasked, and the boss approves it in a dialog.

## Unattended devices

An **unattended device** is a computer nobody sits at (a build box, a server) that takes work from teammates' computers over Straw Link.
It runs the sb server, which holds the link, with no boot pi session, and a controller invites it from the page.
On a box several developers share, a unit's questions and notices go only to the controller that dispatched it and to the team's admins.

A controller can also **operate** a box: its towers, mains, and workers show as bases on the controller's page, with their live terminals, for typing, Escape, and stopping a main, as far as the box's own policy allows.

A box's mains answer to the controller side too. If the box's policy file names your computer as its `delegate`, the standing main here is told when a main on the box leaves open work alone, waits on something nobody asked about for a day, runs on another model than you set, or is finished and can be closed. Several mains found at once come together, in as few messages as can be read whole. What cannot go is sent later, if it is still true by then. A main that a third device opened is left out.

A box's card names each main by its kind and its tower's runs, in the words of the local page ([Concepts](/pi-straw-boss/docs/guide/concepts/#kinds)); its finished tower runs sit in a closed fold, *Tower runs*.

A main on a controller hands a box work through the [work pool](/pi-straw-boss/docs/guide/work-pool/#to-a-teammates-computer): the box takes an item only from a controller it trusts at `dispatch`, opens a worker for it when the item asks for one, and tells the controller when it is done.

### Moving a box's worker cap

A standing main on a controller may move a box's worker cap by up to 2 points either way of the box's own `capacity.budget`, without asking you: `capacity_adjust {device, delta, why}`, for example `{device: "box-2", delta: 1, why: "six ready todos wait"}`.
The box takes it only from a controller it trusts at `dispatch`, keeps it relative to your budget (a second +1 is still +1), and answers with its cap now or why it refused.
`delta: 0` puts the cap back, and the cap never goes below 1. More than 2 either way stays yours: the main asks you.
Your `capacity.max` in the box's `config.json` caps any raise, and a new `capacity.budget` voids the adjustment for good. The box's towers read a quiet line of it at their next run.
The box's `/boss board` line names it: `capacity 3 / 5 pts (boss 4, +1 by mac · standing)`.

### Jobs and evidence

A controller can ask a box to run a gate it declared, with no model on either side: `link_job {action: "run", device: "box-2", job: "v3-unit", ref: "feat/x", why: "full unit suite before the slip"}`.
You declare the box's jobs in its `config.json` `jobs` (the program, its repository, its points and its time limit); the controller only names one and gives a branch or a sha.
The box queues the job against its `capacity.budget`, runs it in a fresh worktree through a heavy slot, and sends back one line with the tail of its log: `link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log ~/.pi/agent/straw-boss/jobs/in/<id>/out.log`.
The box's board shows its jobs, and the controller sees them as unit rows. It takes them only from a controller it trusts at `dispatch`, and only from its holder while held.

A box has no database access. When a worker there needs rows, it asks the device that has: `link_job {action: "evidence", target: "ws01-staging", queryFile: "q.sql", why: "slip evidence for MP-6610"}`.
That device, an attended computer (a box gets no database access, so a box never serves evidence), declares its targets in `config.json` `evidence`. Its standing main reads each query in full and approves or declines it; with no standing main, or none answering in 30 minutes, the query becomes an Approve or Decline card on your list.
sb filters no SQL: the read-only login in the target's `argv` is the guard, so never declare a production target. The result file (up to 128 KiB gzipped) comes back to the worker, and the device keeps an audit line per request with no query text.
A requester's `why` is shown to whoever approves and grants nothing: a refusal is disputed with `call_tower why=blocked`, never by asking again with your words in it.

### Skipped git hooks on a box

On an unattended box an agent's `git commit`, `git push` or `git merge` may not skip the repository's hooks (`--no-verify`, `commit -n`, `-c core.hooksPath=…`, `GIT_CONFIG_*` naming core.hooksPath, `HUSKY=0`), nor may it set `core.hooksPath` with `git config`: sb refuses the command and names the command that would allow it.
A `git config --global` or `--system` setting of it is always refused, and agents there may not write, edit or name the grants file `hookgrants.json`.
To allow it for a while, type at the box's pi terminal, directly or through operate: `/boss hooks grant <repo|.> <hours> <reason>` (at most 168 hours).
The grant covers the repository and all its worktrees. `/boss hooks` lists the grants and `/boss hooks revoke <id>` ends one. An attended computer is not guarded.

See [Setting up an unattended device](/pi-straw-boss/docs/guide/unattended-device/).

## When a wait is held

`held · full (25 open from you)` means your device has used all 25 slots in that workspace. Leave the wait in place: the receiver retries it when a slot frees. A wait already `taken` or `told` frees its slot after 24 hours without a state change; you can still find and answer it on the board. A `held · full (100 open from you)` receipt counts those waits too: no more can enter until one closes.

Replies to this computer's asks still get through at either limit. Up to three open notes on each wait it raised get through too, but only while that wait is open. On later local turns, the session that asked can reread the teammate's verified reply in full. Unsolicited messages stay hidden.

Use `board_read {device: "box"}` for that peer's board summary; add `only:"waits"` to read waits in either direction. If `call_tower linkWait` says your answer or note was queued, don't resend it: the server retries when the workspace tower can send again. If delivery fails permanently or seven days pass, the server tells you or your successor which wait and peer were affected. If it can't reach either of you, it puts the failure on the boss's list. A closing report goes to the raiser or its live successor; if neither can take it, a standing main or the workspace's tower gets it. An answer to a question your agent asked works the same way and never becomes a card for you: it waits for that agent, and only when the agent is gone does another one get it.

To withdraw only L1384, use `call_tower` with `why: milestone` and `waitsOn: {device: "box", cancel: true, wait: "L1384"}`. Without `wait`, you withdraw **all** your open waits to that device.

## In pi

`/boss link` lists this computer's teams, members, and waiting join requests; the other `/boss link` lines answer confirms and forwarded questions, make, show and cancel invites, run the admin acts above, and stop a unit on a box.
See [Commands](/pi-straw-boss/docs/reference/commands/#straw-link).

The rules are in [Straw Link](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#straw-link-towers-across-computers-the-link-holder) and [Straw Link operate](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#straw-link-operate-an-attended-computer-drives-an-unattended-box).

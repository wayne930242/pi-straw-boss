---
title: Try core with a new main
description: Keep a main running after you close its Herdr tab.
---

The core trial is off by default.
With it on, a new main runs in `sbcore` and opens a viewing tab in its Herdr workspace.
Close that tab to stop watching, or use `/boss close` in the main to stop the main itself.
You still need Herdr for workspaces, towers and trains.
Herdr closes a workspace with its last tab, so keep one tab open there.
If the workspace is gone, its mains keep running without a tower.
Run `/boss core show <id>` from another workspace: sb asks, then moves all of them to one new workspace and opens the view.
Run `/reload` in the view of each main to connect the tower.

## Start with a test project

1. Run `/boss core` to check whether a compatible core is running.
   If you already have the binary but need the login service on your Mac, `/boss core install` shows the command and asks before running it.
   It does not download the binary.
2. Run `/boss core on` in the project you want to try.
   The main checkout and its linked worktrees share the setting, including when a main hands over to a new one.
   `/boss core` shows the host for this project and the default for other projects.
   If this creates the `core` section, restart the sb server and reload existing sessions.
3. In a workspace with a tower, run `/boss open main <dir>`.
   Its workers run in core too.
   To change instructions for a running agy worker, cancel it with `subagent_cancel`, then use `subagent_resume` with the new instructions.
   Close the viewing tab, then use `/boss core show <id>` to see the same main again.
   After a live update of Herdr, close the old viewing tab and run `/boss core show <id>`.
   For a separate terminal, copy the command from `/boss core attach <id>`.
4. Run `/boss core off` to open future mains in this project in Herdr again.
   A revived or woken main stays on its original host.

To switch all projects at once, use `/boss core on all` or `/boss core off all`.
These commands set `core.newAgents` in `config.json` to `"core"` or `"herdr"` and clear the list of exceptions (`core.exceptProjects`).
You can still switch individual projects afterward.

## Move a main back to Herdr or into core

Run `/boss core move` in an idle main to switch hosts.
From another tab, use `/boss core move <id>` with the conversation id, pane id or core id shown by `/boss core`.
Moving one main does not change the default for new mains.
Both hosts must be running, and the conversation must already be saved.
The workspace needs a tower on the sb server, so someone hears if the move fails.
Clear the editor, answer any open question, wait for queued messages and child agents to finish, and stop active monitors and loops first.
A parked main must wake before it can move.
Workers, trains and towers stay put.

The sb server stops the old process and opens the same conversation in a new pane with its role, topic, todos and waits intact.
The old tab’s command-line flags and environment variables do not carry over.
A main moving into core gets a viewing tab; moving out closes that view.
If the move interrupts a turn, the main gets a reminder to check what finished.

If the destination fails, sb checks for another copy before trying the original host.
If core goes offline before sb sends the start request, sb can reopen the main in Herdr right away.
After a server restart, sb checks whether a previous start took effect before trying again.
While sb is still trying, do not reopen the conversation.
After about 4 minutes, sb stops trying to start a new copy.
If the move ends without a confirmed main, sb notifies the workspace’s tower.
Check Herdr and `/boss core` before reopening the conversation yourself.
After 5 minutes the move no longer delays the tower's usual check for a missing main.

## If a main does not appear

If sb could not send the request to core, it opens the new main in Herdr and says why.
If core refused it, check the reason before trying again.
If sb cannot confirm that it closed a failed launch, look for the reported pane id in `/boss core` before trying again.

After a crash, core can restart a main that has a resume command.
The tower gets a notice, and an interrupted main gets a reminder to check what finished.
A main lost before its first message has no conversation to resume.

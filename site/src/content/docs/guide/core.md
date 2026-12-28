---
title: Try core with a new main
description: Keep a main running after you close its Herdr tab.
---

The core trial is off by default.
With it on, a new main runs in `sbcore` and opens a viewing tab in its Herdr workspace.
Close that tab to stop watching, or use `/boss close` in the main to stop the main itself.
You still need Herdr for workspaces, towers and trains.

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
   This trial cannot move an existing agent between hosts.

To switch all projects at once, use `/boss core on all` or `/boss core off all`.
These commands set `core.newAgents` in `config.json` to `"core"` or `"herdr"` and clear the list of exceptions (`core.exceptProjects`).
You can still switch individual projects afterward.

## If a main does not appear

If sb could not send the request to core, it opens the new main in Herdr and says why.
If core refused it, check the reason before trying again.
If sb cannot confirm that it closed a failed launch, look for the reported pane id in `/boss core` before trying again.

After a crash, core can restart a main that has a resume command.
The tower gets a notice, and an interrupted main gets a reminder to check what finished.
A main lost before its first message has no conversation to resume.

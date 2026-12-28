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
2. Run `/boss core on` to set `core.newAgents` to `"core"` in `config.json`.
   The setting applies to this computer, not just the current project.
   If this creates the `core` section, restart the sb server and reload existing sessions.
3. In a workspace with a tower, run `/boss open main <dir>`.
   Its workers run in core too.
   To change instructions for a running agy worker, cancel it with `subagent_cancel`, then use `subagent_resume` with the new instructions.
   Close the viewing tab, then use `/boss core show <id>` to see the same main again.
   For a separate terminal, copy the command from `/boss core attach <id>`.
4. Run `/boss core off` to open future mains in Herdr again.
   A revived or woken main stays on its original host.
   This trial cannot move an existing agent between hosts.

## If a main does not appear

If sb could not send the request to core, it opens the new main in Herdr and says why.
If core refused it, check the reason before trying again.
If the outcome is unknown, do not repeat the request: check `/boss core` first.

After a crash, core can restart a main that has a resume command.
The tower gets a notice, and an interrupted main gets a reminder to check what finished.
A main lost before its first message has no conversation to resume.

---
title: Project lead
description: Ask one standing main to coordinate work and wrap-up across a project.
---

Use a **project lead** when separate changes are likely to cause problems when they come together.
For example, several main agents may be changing the same files or database schema, or their changes may have to land in order before a release.
You judge the integration risk; Straw Boss never appoints a lead based on the number of mains.
If the work can be done and checked independently, leave the project without a lead. Each main handles its own work as before.

## Assign a project lead

In a local pi session in the project checkout, ask the standing main you have chosen to take the lead.
The main calls `boss_duty` with `duty: "standing"`, `lead: true`, and a one-line reason.
Straw Boss asks you to confirm once. Auto mode cannot answer for you; if you decline or do not answer within 10 minutes, nothing changes.
Only one main can lead a project on this computer, even across worktrees. The project does not need a merge train.
The browser view marks the lead next to its standing duty.

## Divide the work

Each main accepts, does, and checks its own work without waiting for the lead.
The lead helps when assignments overlap or no one clearly owns a request. It can use `boss_open_main` to open a coordinator for its own project, either for a new request or for a work pool item it holds. If the work pool is off, ask the tower to open the coordinator.
The tower still allocates resources and handles pane closures and revivals.
If the device is at capacity, the lead waits for a launch grant.

The lead talks directly with the integrator and the [releaser](/pi-straw-boss/docs/guide/releaser/) through `call_peer`, where the project has those roles.
The integrator handles the [merge train](/pi-straw-boss/docs/guide/merge-train/), and the releaser handles customer releases. Your approvals for merges, deployment, acceptance, and data access still apply.

## Review what remains at wrap-up

Straw Boss lists coordinators that have been idle for 30 minutes and have finished or are waiting on every open task.
The list also shows mains still open after wrapping up or handing over.
The lead gets this list when a main joins it, at most once every 30 minutes, and can leave a main open, give it more work, or ask it to wrap up.

The same list names mains that claimed a ticket and have changed nothing on it for a day, with the ticket and the number of days.
Straw Boss asks each of those mains which work it keeps, and puts work with no answer and no change for another day back into the pool.
The lead steps in when a main keeps the same work twice without a change: it can give the work to another main or bring it to you.

A wrap-up request closes nothing on its own and expires after 30 minutes or when new work arrives.
The lead can still close a main that has already wrapped up, as any standing main can.
The coordinator checks for unfinished tasks, work running or queued, and decisions and replies still owed.
If nothing remains and every branch tied to a task is merged or gone, it can wrap up without asking you again. Otherwise the usual wrap-up rules apply.
The lead brings you one list of what remains.
If you say “not now” to a wrap-up, the main stays open and Straw Boss leaves it off the lead’s wrap-up list until it works again.

## End lead duty

Ask the lead to step down. It chooses one local coordinator to take its remaining work.
The lead uses `boss_duty` with `duty: "standing"`, `lead: false`, the coordinator's session ID in `to`, and a handoff note in `reason`.
The receiver stays a coordinator, and the other mains keep their assignments.
If you close the lead directly with `/boss close`, the tower handles any remaining work and places it with one coordinator.
The tower also handles the handoff if no receiver was named or delivery fails. If tasks have already been moved, only the original receiver can import them.
To replace the lead's session without ending lead duty, ask it to use `boss_handover` instead. Its successor keeps the role without a new confirmation if the seat passes successfully.

## Keep subagents with their launchers

Each main still launches and checks its own subagents. A subagent that can launch children still briefs them and accepts their work itself; it reports the result back to the agent that launched it.
The lead does not count subagents as mains or assign them work.
If a subagent is still waiting for its own children, the main still has work running and cannot wrap up.

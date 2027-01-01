---
title: Ship
description: An agent hands over a finished branch with one call; sb tests it on the newest base, merges it, and says where it is.
---

With `ship`, an agent that has finished a branch makes one call without arguments.
sb tests the branch on the newest base, merges it, moves the base and reads it back.
No agent merges by hand, and nobody waits for a train to open.

If the project names the places it deploys to, sb also takes each version there and reads back what runs: see [Deploy with ship](/pi-straw-boss/docs/guide/ship-deploy/).

## Where it is used

A project that uses [merge trains](/pi-straw-boss/docs/guide/merge-train/) stays on them, and nothing changes there.
In any other repository the first `ship` only says what will happen: the base, the test command and where sb pushes.
If sb cannot tell the test command, it asks for [`gate`](#settings) instead.
The second one turns it on and registers the branch.
You can also type `/boss ship on`, and `/boss ship off` to stop merging.
What is merged by then still goes to its [targets](/pi-straw-boss/docs/guide/ship-deploy/); `/boss ship hold <target>` stops that.
The computer that runs the sb server needs git 2.38 or newer.

## What the agent does

1. It commits its work and has a reviewer read that very commit. The reviewer reports with `ship` too.
2. It calls `ship`. sb finds the branch from the todo in progress, or from the folder, and answers with the entry's number.

A later commit is a new head: it needs a review of its own, and takes the place of the one that waits.
The first version joins one reviewed branch at a time.

## What sb does

1. It runs every test command but the last on the branch alone, before it can join.
2. It merges the branch with the newest base in a worktree of its own and runs all test commands on the result.
3. It pushes the result to the base, never by force, and reads the base back.

| What happens | What sb does |
| --- | --- |
| A test fails | It runs the test on the base first. If the base passes, it runs the branch once more, and after a second failure the branch comes back to its owner. |
| The base's own tests fail | Nobody is blamed. Merging stops, and the project's lead or tower is told, or the owners of what waits if there is neither. A branch shipped with `urgent` may still try, so the repair can get in. |
| Somebody else pushed to the base | The branch comes back: merge the base into it and have that reviewed. A push that changes only the changelog and version numbers does not count. |
| The base refuses the push | Merging stops, and the message names the setting to add. |
| `ship.json` on the base is wrong | The last valid settings stay in force. If there were none yet, nothing is merged until the file is repaired. |
| The sb server restarts | Tests go on running, and the new server carries on from where the old one was. |

## Agents that sb opens

Some steps need an agent: reading what several branches do together, a merge conflict, a failed deploy.
sb opens it in a tab of its own in the project's workspace, named for example `reader v41`, and closes the tab when the agent has given its one answer.
At most three are open at a time. If one breaks off, sb starts one more; after that the step goes on without an agent, or stops and somebody is told.
The model comes from your settings for subagents.

In this version only a failed deploy asks for one; the other steps come next.

## What the owner hears

The todo of a shipped branch closes, and its line shows where the branch is.
Once the branch is merged, or live where the project has targets, whatever waited for that todo goes on.
If the branch comes back, the todo opens again with the reason, and its main gets one message with the end of the log.

Other messages are rare.
A branch that got there and whose title, name or commits mention a ticket gets one line with the ticket and the version, so that the main can close it.
A branch without a ticket sends nothing.

The main can close its tab after `ship`.
If it handed its work on, its successor gets the message, and a main that sb put away is opened again.
If nobody has the work any more, the project's lead hears of it, or the tower.

Another main can wait for the branch with `waitsOn: "car:<commit>"`, as it does for a car of a merge train.
If a newer commit takes the branch's place, the wait follows it.

## Tests start in an empty folder

The test commands run in a worktree of sb's own, not in yours.
It starts with the files of the commit and nothing else: no `node_modules`, no `.env`, no build.
So each command installs what it needs, as in `npm ci && npm test`, because sb may also run one of them alone.
Files that git ignores stay there for the next run.

A command is over when its shell ends.
sb then ends what the command left running, such as a server it started in the background, and goes by the command's exit code.
A server that detaches itself into a process group of its own is not ended, so stop it in the command.

This also ends a build server that a command started and that stays in its process group to wait for the next build.
For .NET, sb sets `MSBUILDDISABLENODEREUSE=1`, so MSBuild keeps none, unless the sb server's environment already sets that variable.
If another project builds on a server that your command may start, turn that server off in the command.

## Settings

Everything in `.straw-boss/ship.json` is optional. sb reads it on the base, so a branch cannot change the test it is judged by.

```json
{
  "base": "main",
  "gate": ["npm ci && npm run check", "npm ci && npm test"],
  "merge": "scripts/merge-request"
}
```

| Key | Without it |
| --- | --- |
| `base` | the remote's default branch, or `main` or `master` where there is no remote |
| `gate` | `npm ci && npm test` with a `package-lock.json`, or `npm test` in a package without dependencies. Without a `package.json`, the first that exists: `cargo test`, `go test ./...`, `dotnet test` or `make test`. For another package manager, or where there is no test script, `ship` asks you to write it. `[]` means no tests |
| `merge` | sb pushes to the base itself. Set a command where only a merge request or a bot may move it. The branch to merge is in `$SHIP_BRANCH`, and it must keep the commit: no squash and no rebase |
| `targets` | sb deploys nowhere, and a branch is finished once it is merged. See [Deploy with ship](/pi-straw-boss/docs/guide/ship-deploy/) |

A command that exits with 75 says "not now": sb asks again every 15 minutes and calls it no failure.

## The list

`/boss ship` prints what waits, what is being joined, what came back and why, and the last versions.
[The ship list](/pi-straw-boss/docs/guide/ship-list/) explains its words and the same list in the page.
`/boss ship hold lane` pauses merging, with `until 14:00` or `until 2h` if you like, and `/boss ship go lane` lets it go on.

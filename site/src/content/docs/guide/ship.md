---
title: Ship
description: An agent hands over a finished branch with one call; sb tests it on the newest base, merges it, and says where it is.
---

With `ship`, an agent that has finished a branch makes one call without arguments.
sb tests the branch on the newest base, merges it, moves the base and reads it back.
No agent merges by hand, and nobody waits for a train to open.

This is the first part of the new flow: from a finished branch to a merged one.
Deploying to targets comes later, and until then the list says so.

## Where it is used

A project that uses [merge trains](/pi-straw-boss/docs/guide/merge-train/) stays on them, and nothing changes there.
In any other repository the first `ship` only says what will happen: the base, the test command and where sb pushes.
The second one turns it on and registers the branch.
You can also type `/boss ship on`, and `/boss ship off` to stop.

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
| The base's own tests fail | Nobody is blamed. Merging stops, and the project's lead or tower is told. A branch shipped with `urgent` may still try, so the repair can get in. |
| Somebody else pushed to the base | The branch comes back: merge the base into it and have that reviewed. A push that changes only the changelog and version numbers does not count. |
| The base refuses the push | Merging stops, and the message names the setting to add. |
| The sb server restarts | Tests go on running, and the new server carries on from where the old one was. |

## Settings

Everything in `.straw-boss/ship.json` is optional. sb reads it on the base, so a branch cannot change the test it is judged by.

```json
{
  "base": "main",
  "gate": ["npm run check", "npm test"],
  "merge": "scripts/merge-request"
}
```

| Key | Without it |
| --- | --- |
| `base` | the remote's default branch, or `main` or `master` where there is no remote |
| `gate` | the first test command that exists: `npm test`, `cargo test`, `go test ./...`, `dotnet test` or `make test` |
| `merge` | sb pushes to the base itself. Set a command where only a merge request or a bot may move it. The branch to merge is in `$SHIP_BRANCH`, and it must keep the commit: no squash and no rebase |

A command that exits with 75 says "not now": sb asks again every 15 minutes and calls it no failure.

## The list

`/boss ship` prints what waits, what is being joined, what came back and why, and the last versions.
`/boss ship hold lane` pauses merging, with `until 14:00` or `until 2h` if you like, and `/boss ship go lane` lets it go on.

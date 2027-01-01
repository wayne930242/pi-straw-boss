---
title: Deploy with ship
description: Tell sb how to deploy to each target and how to read what runs there, and what it does when a deploy fails.
---

After `ship` has merged a version, sb can take it to the places you name: a test server, a staging site, a package registry.
It reads back what runs there, and goes back to the version before when something fails.

## Name the targets

Put them in `.straw-boss/ship.json` on the base:

```json
{
  "targets": {
    "test": { "deploy": "scripts/deploy test", "read": "scripts/running test" },
    "site-a-staging site-b-staging": {
      "deploy": "scripts/deploy $SHIP_TARGET",
      "read": "scripts/running $SHIP_TARGET",
      "after": "test"
    }
  }
}
```

| Key | What it is | Without it |
| --- | --- | --- |
| `deploy` | the command that puts a version there | something else deploys, such as CI after a merge, and sb only reads |
| `read` | the command that prints the commit that runs there | the exit code of `deploy` counts, and the list says Not read back |
| `after` | the target a version has to be live on first | the target takes every version as soon as it is merged |
| `ask` | `true`, or days and a time: you say yes to each version | the target deploys by itself |
| `name` | the name the list shows | the list shows the key |

A key with several names makes one target of each, and `$SHIP_TARGET` stands for the name.
This version of sb does not deploy to a target with `ask` yet.

## Your yes

Nothing runs on a new target before you have said yes to its command.
sb asks once, with the whole command, on a card and on the ship list.
It asks again when the command changes, and when a target that had `ask` no longer has it.
A script that changes behind the same command asks nobody, so its review is where that is looked at.

`/boss ship on`, typed by you, prints the commands and counts as your yes to them.
A target that used to ask you each time still needs its own yes.

## Write `deploy`

The command runs with `sh -c` in a clean worktree of the version, which starts without `node_modules` and other ignored files.

| Variable | Holds |
| --- | --- |
| `SHIP_COMMIT` | the commit to put there |
| `SHIP_VERSION` | its version, such as `v41`; empty when sb goes back to a commit that is no version of its own |
| `SHIP_PREVIOUS` | the commit that runs there now |
| `SHIP_TARGET`, `SHIP_REPO` | the names of the target and the repository |
| `SHIP_ROOT` | a clean worktree of the repository above, if this one is a submodule; else the command's own folder |
| `SHIP_CLI` | sb's own `cli.mjs` |

- **It has to be safe to repeat.** sb runs the same command with the older version to go back.
- **Exit 75 means "not now"**: closed hours, or a lock that somebody holds. sb asks again every 15 minutes, shows the command's last line, and tells somebody after a day.
- **Any other code but 0 is a failure.** A deploy that takes over an hour is stopped and counts as failed.
- **A machine that other work uses too** can have a line of its own (`/boss line`). If the line has the target's name, the deploy waits for its turn there, and sb reads the target once more when the turn comes.
- **A deploy over ssh needs a lock on the other side.** When the connection drops, the command here has ended and sb starts to go back, while the script on the server may still run. Have that script hold a lock on the target, or use `ssh -tt`, so that it ends with the connection.

## Write `read`

`read` says what runs there, and nothing else counts as proof.
It exits with 0 only when the target is healthy, and prints the running commit in 7 to 40 hex digits.
sb takes the first such word that names a commit of the repository.
A date, a version number or a page that merely answers proves nothing.
If `read` exits with 0 and names no commit that git knows, something unknown runs there: sb deploys nothing over it, holds the target and quotes what was printed.
After you have looked, Go on lets the next version take its place.
So for a program that cannot name its commit yet, expect that question before the first deploy.

The simplest way is to write the commit into the build and print it from the running program:

```sh
curl -fsS "https://test.example/health" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).commit'
```

If the program knows only its version, turn that into a commit by its tag:

```sh
version=$(curl -fsS "https://test.example/version") && git rev-list -n 1 "v$version"
```

One `read` may take two minutes.
Before a deploy, one that fails is made again 20 seconds later, as the program may just restart. If it fails twice, sb takes the target for broken and deploys the newer version.
After a deploy sb asks every 20 seconds, for at most ten minutes; otherwise it asks every 15 minutes.

A version counts as live when the running commit contains it.
So when sb skips to the newest version, the ones before it are live with it.
The same holds for a release commit that `deploy` makes on top of the version, as long as it makes that commit once and uses it again the next time.

## When a deploy fails

1. sb runs `deploy` with what ran there before, and reads until exactly that commit answers.
2. It opens an agent that reads the log and decides: try once more, name the change at fault, or hold the target.
3. The owner of the change at fault hears of it. The next version that is merged is tried.

The list shows that agent at the target, and it has an hour at most.
A version whose deploy failed is never called live, even if it still answers, until a later deploy of it passes.

Merging goes on meanwhile. sb holds the target, and tells the project's lead or the tower, when:

- two versions in a row fail,
- going back fails too, or nothing is known to go back to,
- the version was shipped with `alone`, since nothing undoes it,
- somebody put an older version there by hand,
- what runs there is missing from the newer versions, such as a hotfix that was not merged back, or a version that was taken off the base again,
- `read` names no commit that git knows,
- a command broke off twice and nobody knows how it ended,
- git fails for that target for half an hour. sb tries on, and goes on by itself once it works.

After a repair, `ship` with `go` and the target's name tries the newest version again; you can press Go on, or type `/boss ship go test`.
For a hotfix, merge it back and ship that first.
`/boss ship hold test` pauses a target, with `until 14:00` or `until 2h` if you like. A deploy that runs ends first; one that still waits in a line leaves it.
After `/boss ship off`, what is merged still goes to its targets. Hold each target you want to stop.

## When CI deploys

Leave `deploy` out. sb then reads every minute until the new version is there, and tells somebody after an hour.
It cannot hold such a deploy, take turns or go back, because the push itself starts it.
If you need those, let CI only build, and give sb `deploy` and `read`; `deploy` exits with 75 until the build is there.

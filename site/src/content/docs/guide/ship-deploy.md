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

Nothing runs on a new target before you have said yes to its command and its `after`.
sb asks once, with the whole command, on a card and on the ship list.
It asks again when the command changes, when `after` is changed, added or removed, and when a target that had `ask` no longer has it.
Until you say yes, no new version goes there. The card shows what you allowed last beside what is there now.
A script that changes behind the same command asks nobody, so its review is where that is looked at.

`/boss ship on`, typed by you, prints the commands with what each target waits for, and counts as your yes to them.
A target that used to ask you each time still needs its own yes.

## Write `deploy`

The command runs with `sh -c` in a clean worktree of the version, which starts without `node_modules` and other ignored files.

| Variable | Holds |
| --- | --- |
| `SHIP_COMMIT` | the commit to put there |
| `SHIP_VERSION` | its version, such as `v41`; empty when sb goes back to a commit that is no version of its own |
| `SHIP_PREVIOUS` | the previous commit, empty if the target answered without naming a known commit |
| `SHIP_TARGET`, `SHIP_REPO` | the names of the target and the repository |
| `SHIP_ROOT` | a clean worktree of the repository above, if this one is a submodule; else the command's own folder |
| `SHIP_CLI` | sb's own `cli.mjs` |

- **It has to be safe to repeat.** sb runs the same command with the older version to go back.
- **Exit 75 means "not now"**: closed hours, or a lock that somebody holds. sb asks again every 15 minutes and shows the command's last line. It tells the lead or tower after a day for a deploy, at once for an undo.
- **Any other code but 0 is a failure.** A deploy that takes over an hour is stopped and counts as failed.
- **A machine that other work uses too** can have a line of its own (`/boss line`). If the line has the target's name, the deploy waits for its turn there, and sb reads the target once more when the turn comes. A version merged meanwhile goes in the next turn.
- **A deploy over ssh needs a lock on the other side.** When the connection drops, the command here has ended and sb starts to go back, while the script on the server may still run. Have that script hold a lock on the target, or use `ssh -tt`, so that it ends with the connection.

## Write `read`

`read` says what runs there, and nothing else counts as proof.
It exits with 0 only when the target is healthy, and prints the running commit in 7 to 40 hex digits.
sb takes the first such word that names a commit of the repository.
A full 40-digit id ends the search, even when git does not know it.
A date, a version number or a page that merely answers proves nothing.
If `read` exits with 0 and names no commit that git knows, something unknown runs there: sb deploys nothing over it, holds the target and quotes what was printed.
After you have looked, Go on lets the next deploy or undo take its place once, even if the program prints a different uptime each time. If that command says "not now" with 75, your Go on stays for its next try.
Only Go on for this very stop does that. Ending your own pause, or going on after another stop, does not: sb first tells you what is there, and asks again.
After a pause it does so even if it had told you before, since you may have put something else there.
If a new read names a known commit, that permission ends and sb checks the commit instead.

If the program cannot name its commit at all, leave `read` out.
Deploys then need no Go on, and the exit code of `deploy` counts.
A version that fails stays there, though, and the target is held until you press Go on, since sb cannot check what it would go back over.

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
What the target answered last still counts then: if that was no commit git knows, or a fix the newer version lacks, sb holds the target and tells you first.
After a deploy sb asks every 20 seconds, for at most ten minutes; otherwise it asks every 15 minutes.

A version counts as live when the running commit contains it.
If you reset the base, a version missing from the new history does not count as live.
Before each deploy, sb checks that the version it picked contains what runs there.

### Release commits

A `deploy` may make a release commit on top of the version, or use one that CI made. It then names that commit after `ship-cut:`, every time and before it puts the commit there:

```sh
echo "ship-cut: $(git rev-parse HEAD)"
```

For one that CI made and tagged, name the tag's commit instead:

```sh
echo "ship-cut: $(git rev-parse "v1.4.0^{commit}")"
```

That is how sb knows the commit as the version's own, on every target, even if this run then fails or says "not now".
The id has 7 to 40 digits and stands on the same line; text before `ship-cut:` does no harm. Name several commits with one `ship-cut:` each.
Every other id in the output means nothing to sb, so `git fetch`, `git log` and the like may print what they want.
Make the commit once per version and reuse it.
If a build makes it, `deploy` waits for the build, or exits with 75 until it can name the commit.

Any other commit on top of a version is somebody's change, whenever it was made. sb holds the target and names the version the commit is on top of.
If that is a release commit which `deploy` did not name, add the line, merge this commit back into the base and ship it.
If `deploy` did name it, git did not know the commit yet when that run ended, for example because the remote did not answer. Merge it back and ship it as well.

Name only the release commit this way. sb takes your word for it, and the next version goes over that commit.

## When a deploy fails

1. Before every attempt to go back, sb reads the target after the last command has ended, and again when its turn comes.
   If the commit is neither the failed one nor what ran before, sb stops and tells the lead or tower instead of overwriting it.
   If `read` names no commit that git knows, sb stops as well, and Go on lets it go back.
   Take the target out of `ship.json` while sb is stopped there, and it no longer tries to go back.
   Otherwise sb runs `deploy` with the previous good version and reads until exactly that commit answers.
2. It opens an agent that reads the log and decides: try once more, name the change at fault, or hold the target.
3. The owner of the change at fault hears of it. The next version that is merged is tried, also one merged while sb waited to go back.

The list shows that agent at the target, and it has an hour at most.
A version whose deploy failed is never called live, even if it still answers, until a later deploy of it passes.

Merging goes on meanwhile. sb holds the target, and tells the project's lead or the tower, when:

- two versions in a row fail,
- going back fails too, there is no `read` command to check an undo, or nothing is known to go back to,
- the version was shipped with `alone`, since nothing undoes it,
- somebody put an older version there by hand,
- what runs there is missing from the newer versions, such as a hotfix that was not merged back, or a version that was taken off the base again,
- `read` names no commit that git knows,
- a command broke off twice and nobody knows how it ended,
- git fails for that target for half an hour. sb tries on, and goes on by itself once it works.

After a repair, `ship` with `go` and the target's name tries the newest version again; you can press Go on, or type `/boss ship go test`.
sb reads again. If no version contains a hotfix that still runs there, the target stops again: merge the fix back and ship it first.
`/boss ship hold test` pauses a target, with `until 14:00` or `until 2h` if you like.
A deploy or undo already running finishes. One still waiting in a line leaves it.
If a version failed and has not been rolled back, the reply, the list and every message name it first, until a read says what runs there.
Go on resumes the undo after a fresh read.
After `/boss ship off`, what is merged still goes to its targets. Hold each target you want to stop.

## When CI deploys

Leave `deploy` out. sb then reads every minute until the new version is there, and tells somebody after an hour.
It cannot hold such a deploy, take turns or go back, because the push itself starts it.
If you need those, let CI only build, and give sb `deploy` and `read`; `deploy` exits with 75 until the build is there.

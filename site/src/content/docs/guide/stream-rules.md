---
title: Stream rules
description: Block a tool call or interrupt a response when it matches a rule, optionally for selected roles only.
---

To stop a reviewer from running the exact command `npm run publish-demo`, save this as `.pi/rules/review.md` in the working folder:

```markdown
---
agents: [reviewer]
condition: '^npm run publish-demo$'
scope: tool:bash
blocks: [npm run publish-demo]
allows: [npm run build]
---
Review the release without publishing the demo.
```

Start a reviewer and use `/ttsr` to check which stream rules it loaded and which files need attention.
A worker or a main can still run that command.
Stream rules (TTSR) run in pi even outside a tower or with the sb server down.

## Where rules apply

- Omit `agents` to apply the rule to everyone.
  Use `agents: [reviewer, worker]` for two roles, or `agents: [main]` for any session that is not a child.
  A child without a role gets only unrestricted rules.
  `/ttsr` lists unknown role names under `Problems`.
  If `agents` is empty or malformed, TTSR warns and applies the rule to everyone.
- For the same rule name, the first matching file wins: `.pi/rules` in the working folder, the trusted folders pi-layers reports from the checkout outwards, then `~/.pi/agent/rules`.
  Without pi-layers, pi checks just the first and last folders.
  Within each folder, TTSR checks files in name order.
  Rule names are filenames without `.md` or `.mdc`.
- If another extension already registered `/ttsr`, Straw Boss leaves it in charge.
  `/boss doctor` names the extension.

When pi-layers supplies the effective `.md` files for its folders, TTSR uses only those files and their supplied text.
In a linked worktree, a rule from the base branch can therefore apply even if the file is missing from the worktree.
When pi-layers updates the list, TTSR keeps the turn count and remembers which rules have already fired.
TTSR always reads `.mdc` files and the two folders `.pi/rules` and `~/.pi/agent/rules` from disk.
With older versions of pi-layers that supply only paths, TTSR also reads the project’s `.md` files from disk.

## Check a rule with `layers_edit`

Before writing a stream rule, `layers_edit` asks the extension in charge of `/ttsr` to check the proposed text.
Straw Boss needs at least one command in `blocks` and one in `allows`, as in the example above.
It tests the commands without running them, for each shell tool in scope (`bash`, `MonitorCreate` or both).
Every `blocks` command must be blocked even on a retry, and every `allows` command must pass.
A rule with no shell tool in scope cannot pass this check.
If the rule fails to load, produces a warning during parsing, fails a sample or takes too long to check, `layers_edit` reports the problem and leaves the file unchanged.

## What happens on a match

`condition` takes a regular expression or a list of alternatives.
By default, TTSR checks assistant text and tool arguments.
`scope` can name `text`, `thinking`, `tool`, or a specific tool such as `tool:write(*.ts)`.
`globs` restricts matches to calls with a matching file path.

`interruptMode` defaults to `always`: a tool call stops before it runs, and a response stops and starts over with the rule in place of the partial output.
`tool-only` blocks tool calls only, and `prose-only` interrupts responses only.
For a match that does not interrupt, including `never`, the rule follows the tool result or the response.

`repeatMode: once` remembers the rule name across resumes.
With `repeatMode: after-gap`, the rule can fire again after `repeatGap` turns (default 10).
A blocking rule stops every matching tool call, even on a retry.

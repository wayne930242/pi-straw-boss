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
  Rule names are filenames without `.md` or `.mdc`.
- If another extension already registered `/ttsr`, Straw Boss leaves it in charge.
  `/boss doctor` names the extension.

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

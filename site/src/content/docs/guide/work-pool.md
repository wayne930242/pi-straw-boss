---
title: The work pool
description: "Hand work to the project instead of to one main: an idle main of the same project claims it and brings the whole todo with it."
---

Each project has a work pool on each computer: todos nobody has claimed yet, and todos that come back on a schedule.
A main that runs out of work takes the next item itself, so work does not wait for a tower to route it.
A project is one repository with all its worktrees.

## Handing work off

A main that wants someone else to do part of its list moves those todos to the pool and posts them:

```text
todo {"action": "move", "ids": [4, 5], "to": "pool"}
pool {"action": "post", "move": "<the movePath it answered>"}
```

Each todo becomes one item; a `blockedBy` between them becomes an order between the items.
If the main forgets the second call, sb posts the move when its turn ends.
Fresh work goes in with `pool {"action": "post", "task": {"subject": "…", "anchor": "…", "points": 2}}`.

You post as yourself with `/boss pool post <subject> [--points N] [--project DIR]`, and a script with `cli.mjs pool post`.

## Claiming

Once a minute the sb server offers each waiting item to one idle main: its pane is not working, it has no ready todo and nothing running, and its topic covers the item's own targets (`metadata.cwd` and the paths its anchor names).
Each main is offered an item once; one that is not its own declines it with `pool {"action": "decline", "item": "p_k3f9qa2bcd", "why": "…"}`, and the item goes to the next.
The main claims it and imports the file the claim names:

```text
pool {"action": "claim", "item": "p_k3f9qa2bcd"}
todo {"action": "import", "path": "<the claim file>", "append": true}
```

The todo arrives whole: its subject, description, anchor, evidence, branch binding and run history.
Two mains that claim at once cannot both win.
An item with no target, or one no covering main took, is a `pool_waits` notice to the project's tower, which decides who takes it or opens a main for it.
When no main of its workspace can take it, the tower marks it unplaceable and the head tower routes it, or, as its last resort, opens a new workspace with its own tower for it.

## Waiting on a board item

Set `waitsOn` on the todo that needs the result, for example `todo {"action":"update","id":38,"waitsOn":"car:817d7ebf1 car:a2e6a6c1e"}`.
The sb server tells you about each landing, whoever sent the car slip. When both cars have landed, clear the wait and take the todo. A returned or dropped car still needs your decision.
For a pool item use `item:<id>`. The server also recognizes `train:<code>`, `todo:<session8>#<id>`, and `todo:<uid>`; ticket and release links do not wake you yet.

## Standing work

`pool post` with `every` (`30m`, `2h`, `1d`, up to 7 days) makes a standing item: once a run is done, it comes due again after that time.
Only one run of it is claimed at a time.
A standing main is offered standing items and items directed at it, and nothing else.

## When a holder goes away

A main that rotates or hands over keeps its claims: its successor holds them, and nothing is rewritten.
A main that dies keeps its claim for 30 minutes, the time its tower has to revive it; after that the item goes back to the pool with the progress its session recorded.
A main closed for good keeps it while its tower may still reopen or adopt its work, up to 24 hours.
A copy left behind after its claim went back cannot be updated or completed, so two mains never finish one item.

## Work from the tower

Since 0.163.0 every work a tower hands on reaches a main as a pool item, never as free text: a route call, the boss's own message, a head relay, another tower's send.
The tower offers the item to one main whose topic's scope fits, and the main gets one message under the tower's header, `kind=dispatch item=p_…`:

```
sb dispatch: pool item p_k3f9qa2bcd «Port the parser to the new AST» for «api» (session 01a2f3c4), work in skald/apps/web.
Your topic «web»: Skald web app, routes and UI. Take it only if that scope fits:
  pool {"action":"claim","item":"p_k3f9qa2bcd"}
Not your scope:
  pool {"action":"return","item":"p_k3f9qa2bcd","why":"not my scope: <one line>"}
```

Claim it, and it lands in your todos with the request as it came, the requester, and its `check:` line as the check.
Return it with why, and it goes back to the tower, which opens a main for it.
A text reply takes nothing, and neither does starting the work.
No answer in 15 minutes returns it too; an item is offered once per round, then a main is opened for it, and after three rounds it waits for the boss.

The requester hears at most two lines, neither of which wakes it: where its work was offered, and who took it as a todo.
It can withdraw its request with `pool {"action":"drop","item":"p_…"}` while no main holds it; a pending offer's main is told the offer is void.
Only the towers, the offered main or its holder, the requester, and the boss's GUI see a dispatched item.

## To a teammate's computer

A main on an attended computer can hand work to a teammate's box over [Straw Link](/pi-straw-boss/docs/guide/straw-link/):

```text
pool {"action": "post", "task": {"subject": "Port the parser", "anchor": "npm test -- parser", "points": 2}, "device": "box 2", "worker": {"branch": "feat/parser"}}
```

The box takes it only if its policy trusts this computer at `dispatch` and no other controller holds it.
With `worker`, the box's sb server opens a worker main on that branch by itself, with no model in between; without it, the box's own idle mains are offered the item.
`"device": "auto"` keeps the item here, and if nobody here claims it in 5 minutes, sb pushes it to the first box with room.

A refused push, or one the box does not acknowledge in 10 minutes, comes back to your pool with the reason.
When the work is done there, you are told once, with its commit and evidence, and `pool list` shows where each item went and who holds it.
A box hands no work back to its controller: it asks with `link_wait`.

## On the page

The head page's work board has a **Pool** fold: each item with its state, holder, points and due time, and **Drop** to end one.
`/boss pool` and `/boss board` show the same in pi, and `board_read {only:"pool"}` gives agents the pool items.

The full rules are in [The work pool](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#the-work-pool).

---
title: The ship list
description: Where each finished branch is, what each word means, when sb asks you, and what Pause does.
---

The ship list shows what happened to each piece of work after an agent called [`ship`](/pi-straw-boss/docs/guide/ship/).
There is one list per repository.
You find it in the page under the project, on your paired phone, and in the terminal with `/boss ship`.
All three use the same words.

You do not have to watch it: an agent hears of what comes back, and sb goes on by itself when it can.

## What each word means

| Word | What it says | Who acts |
| --- | --- | --- |
| Waiting | It is reviewed and stands in line. | sb |
| Joining | sb puts it together with the newest base and tests the result. | sb |
| Merged | It is on the base. | nobody, or sb if it still has to be deployed |
| Deploying | A place is being changed to it. | sb |
| Live | Every first place you said yes to answers with it. A first place is one that takes each version as soon as it is merged. | nobody |
| Came back | It could not be merged. The reason stands beside it. | the agent that handed it over |
| Withdrawn | Its agent took it back. | nobody |

Some words stand beside these:

| Word | What it says |
| --- | --- |
| First check | The quick checks run on this piece alone, before it is joined. |
| Being tested again | What was merged is not exactly what was tested, so sb tests it again and deploys it nowhere until then. |
| Not tested: ship is off | The same, but ship was switched off before the test. Switched on again, sb tests it. |
| No tests | The project has no test command, so only the review stands behind this version. |
| Green on the second run | The tests failed once and passed when sb ran them again on the same version. |

Two more words describe the list itself.
**Stopped** means that nothing new is merged, with the reason, since when, and which agent was told.
**Waits for you** is the only one that asks you for something.

Open a row that came back, or a stop, to read the last lines of the command that failed.
sb keeps these logs for 14 days, and replaces passwords and tokens it recognizes with `…`.

## Pause and Go on

**Pause** lets a join that is running end, and starts no new one.
You can give it a time at which it goes on by itself.
**Go on** ends your pause, or starts a list that sb stopped.
They do the same as `/boss ship hold lane` and `/boss ship go lane`.
A place has the two buttons as well, for its deploys alone; in the terminal, its name takes the place of `lane`.
A paused place says **Held**. Go on there tries the newest version again, also one that failed.

If sb stops the list for a reason of its own while you have it paused, the first Go on ends your pause and shows that reason.
The second one starts the list.
A list that stopped because `ship.json` is wrong goes on once the file is repaired, so Go on is refused there and says so.

A press counts once, even when your phone loses the answer and sends it again.
If the list changed before your press arrived, sb does nothing and shows you the list as it is now.

## When sb asks you

sb does not ask before it merges: the review and the tests decide that.

It asks about places, which are the targets in `ship.json`: a test server, a live site, a package registry, whatever the project has.
[Deploy with ship](/pi-straw-boss/docs/guide/ship-deploy/) shows how a project names them. This version does not deploy to a place set to ask yet.

| Place | Does sb ask? |
| --- | --- |
| A new place | Once, with the whole command it would run |
| A place you said yes to | No. Each new version goes there by itself |
| A place whose command changed | Once, with the old and the new command |
| A place set to ask | Each time, with everything that would go there |

So one yes is enough for a place, unless the project sets it to ask each time.

## Who sees it

Your own page on this computer and the devices you paired get the list, the logs and the buttons.
A teammate, an operate session and an unattended computer's page get none of them.

A project on [merge trains](/pi-straw-boss/docs/guide/merge-train/) keeps its train view until it is switched, and both can stand side by side.
Each repository is in one of the two.
After `/boss ship off` in such a project, the list stays until what is being joined has ended and a stop has been let go on.

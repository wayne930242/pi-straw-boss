---
title: Remote machines
description: See what runs on your unattended computers, who sent it, and what this computer sent there.
---

The page **Remote machines** shows the work on the unattended computers of your Straw Link teams.
It is view only: it starts, stops and takes back nothing.

## Open it

In the browser view, switch to ADE.
**Machines** is under **More** at the foot of the list, with the number of pieces that run on all machines; on a phone it is **Remote machines** in the bar's **More**.
The button is there once a team has an unattended machine.
The page works from a paired phone too, through this computer.

A terminal shows the same as text:

```text
/boss remote
/boss remote harbor-01
```

With a machine named, the text adds each piece's helpers, running commands and what is on the machine, what ended in the last 24 hours, and what happened lately.

## What a machine shows

A machine lists its work to an attended computer that its own policy lets operate it.
Each piece of work is one row: its title, who sent it, the project, its state and since when.
Rows sent by this computer stand first, the others after them.
Press a row to see its helpers, running commands, folder, branch, version, commits that are not on origin and uncommitted files.

**Sent from this Mac** lists what you posted, messaged or ran there, with what became of it.
A row with a record opens to the times it was sent, received and started.
**Ended** means the work ended while this computer heard nothing of it for over a day, so how it ended is not known.
**Lately** lists what was sent, started, ended and broke off.

A fact that no record holds is left out. The page never guesses a sender: it says **Source not known**.

## When the page cannot say

| You see | It means |
| --- | --- |
| Can't reach it, last list 05:52 | No list has come for 3 minutes. The rows are the last ones, and the work may still be running. |
| This row is from the list of 06:14 | The machine is connected, but one team's list is old. |
| This machine's straw-boss is too old to: stop taking new work, confirm a stop | It sends no list of work. Only mains opened for someone are listed: other work there cannot be seen. Update straw-boss there. |
| This machine does not let this Mac see its work | Its policy gives this computer no `operate` grant. What you sent is still listed. |
| No list has come from this machine yet | Nothing has arrived since this server started keeping lists. |
| 3 more not listed | The list has a size limit. |
| 2 this Mac may not see | Another team's work that this computer may not read: it is only counted. |

## While you are on the page

The page reads again when something changes, and no row moves under you.
What came in waits behind a line at the foot that says how many; press it to put them in.

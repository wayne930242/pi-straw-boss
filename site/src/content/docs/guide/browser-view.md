---
title: The browser view
description: The whole net in your browser, live, and the questions agents wait on, answered in place.
---

`/boss gui`, from any pi session, opens the whole net in your browser.
The sb server serves it, one per computer, so it does not depend on which session runs.
[Try the demo](https://wayne930242.github.io/pi-straw-boss/?link=live): it runs with made-up agents and needs nothing installed.

![Standard view: above the work map, Straw Link shows two of three teammates online, one decision and a join request for the host to review.](/pi-straw-boss/docs/img/gui-home.png)

## The map

Each workspace is a **base**, with its tower, its tabs as **squads**, and every agent and subagent as a **unit** in a live state: working, waiting on you, commanding (idle while a subagent or a monitor of it works), idle, finished, or failed.
Click a base to zoom in, and click a unit to read its chat as a live comms log.
A unit's icon and the word beside its name tell its kind; [Icons](/pi-straw-boss/docs/guide/icons/) shows every icon and what it stands for.
The tower and the head tower keep their own icons, and a unit with no known kind keeps the plain main, chatter, or subagent icon.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-comms.png" width="49%" alt="A unit's comms: its chat as a live log, the messages queued for its next turn, its todo list, its background monitors, and its dossier"> <img src="/pi-straw-boss/docs/img/gui-alert.png" width="49%" alt="An alert dialog with the question a unit waits on, with its options to pick and a note to add"></p>

### A unit's comms

It shows its chat, the messages queued for its next turn, its todo list, its background monitors, and the documents it shows.
When a main's todos carry a plan (a dependency, an owner, a defer, or a graph name), its todo box draws them as steps by dependency, each with its state in words, its owner (a link to that agent's session, with **Focus** to bring its pane forward), what it comes after, and what it waits on until when.
The whole checklist folds under the plan, so finished tasks, points, anchors, and the last run stay a tap away. The head page's work board draws the same plan for each main. In either the board checklist or the plan, a chip such as `PROJ-123` beside a todo is its ticket id. The board does not read the ticket itself.

If you move task #3 before #1 in pi-todo-ledger and #3 needs #4, the checklist shows #4, #3, #1, #2.
The plan keeps that order within each step.
If #4 is waiting for a reply and nothing is running, the board skips #4 and the blocked #3 and suggests #1, provided it can start.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-plan-board.png" width="57%" alt="A main's plan on the head page's work board: its open todos in steps by dependency, each with its state in words, its owner with a link and Focus, what it comes after, and what it waits on until when"> <img src="/pi-straw-boss/docs/img/gui-plan-session.png" width="41%" alt="The same plan in the session page's todo box, with the whole checklist folded under it"></p>

Type into the session from its composer; a file pasted, dropped, or picked with **+** (20 MB at most) is stored in a private temp folder and its path goes into the message.
Under the box is a row of command buttons: `/compact`, `/reload`, `/model`, `/new`, `/tree`, and **More**, which lists every command the session offers.
Star a command in that list to keep it in the row; on a phone, the `/` button opens the list (in ADE, **More**, then **Other commands**).
A button never touches the draft in the box, except for a command that may need words, which goes in front of it. It sends nothing while the terminal holds unsent text or an open menu.
On a desktop, click into a unit's terminal and it takes your keyboard.
Each message has a **Copy** button that copies the whole message (an agent's message as the markdown it wrote), also over plain http on your Wi-Fi, where the browser has no clipboard API; if even that is refused, the message is selected, the button says Selected, and you use the browser's own Copy.
Text you select stays selected while new messages and tool results arrive: the log waits for you to let go before it follows its end or redraws that message.

A review in chat or in a Markdown document can ask you to choose one item from each group or tick as many items as you like, including none.
You can change your picks and add comments until you press **Send**; the answered review shows which items you chose.

A main that rotates or hands over stays the same agent. Its page goes on to the new session by itself, and what you had typed moves along, unsent.

### Alerts
A unit that waits on you raises an alert, and the alerts queue up.

| Key | Does |
| --- | --- |
| Space | Opens the next alert |
| F | Enlarges the top dialog |
| Escape | Closes it |
| Arrows | Choose an option |
| Tab | Moves to the question's own-words box and note, then the next question |
| Enter | Confirms |

The first three do nothing while you type.
The page answers `ask_user_question`, `robot_hand`, pi-code's hook confirmation, and any extension's `select` and `confirm`.
Other dialogs show read-only, and `secret_drop` always takes its secret in the terminal, never on a page.
An answer that leaves its next step in a terminal (robot_hand's prompt and pane choices) shows a small card to finish it, with a link to the full terminal for ssh and vim.

### When a tower crashes repeatedly

The tower card keeps its **Retry** button while the tower is held.
You can leave its messages queued: the notice shows when the server will try again if the machine's load permits.
Press **Retry** to try now instead, or let a main in that workspace call `boss_server { action: "retry-tower" }`.
If the notice names a program in the standing pane, let that program finish; the tower resumes when the pane is free.
A run that fails for a reason outside its own work (its pi never claimed the run, the computer was too loaded for the server to hear it, or its model call failed before it did anything) does not count toward the hold, and the tower is not held: the notice says why, how many in a row, and when the next run starts, and the wait grows with each such failure in a row. A new message from you, or `/boss tower retry`, starts the next run now; the card's **Retry** is only for a held tower.

### A tower's wait for you

It is a card, not a line of text. It says what happened, what you do, where (a link to open, or a command to copy; sb never runs one), what happens after, and which session raised it.
Pick a row, then press **Send**: a tap alone presses nothing.

| Row | Does |
| --- | --- |
| The acts that fit: *I'm done*, a choice's options, or the steps of a secret entered in the terminal | Pick one, then **Send** |
| **Reply to the tower** | Shows the reply box; Enter sends it |
| **Skip** | Shows who will be told and an optional reason; **Send** tells the tower and the session |

A card folded into a tower's row unfolds when you tap it.
A card from the head tower says so in its own words (主塔台 in Traditional Chinese, 鴉閣 in Raven).

<p align="center"><img src="/pi-straw-boss/docs/img/gui-wait-answer.png" width="49%" alt="An expanded wait card with the tower's question, a reply typed in the answer box, and Send"> <img src="/pi-straw-boss/docs/img/gui-settings.png" width="49%" alt="The settings page: this device's view, reminders, sound and volume, and language, with the sections for phones and devices, teams, and the server below"></p>

### Questions waiting on you

Every question that waits on you is listed in one place: a main's boss question, a tower's wait card, a teammate's wait raised to you, and an agent's `ask_user_question`.
The head page lists them all, and each workspace page lists its own: number, kind, subject, who asks and where, the todo it blocks, and how long it has waited.
Tap a row to open its card (the question's dialog, or the wait card), else the asker's comms; **Terminal** opens the asker's pane.
A unit's plate carries a gold count of its open questions. In pi, `/boss asks` prints the same list.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-asks.png" width="80%" alt="A workspace page with the questions waiting on you: a gold count on each asker's plate, and the list with each question's number, kind, subject, asker, place, the todo it blocks, its time, and Terminal"></p>

### Notices and reminders
A unit that fails or finishes, and a monitor that fails or goes quiet, raises a quiet notice under the header's Notices button; only a unit waiting on you raises the prominent alert.
Switches in the settings page (the gear) raise a system notification when a unit waits on you, fails, or finishes; a sound plays only for what waits on you.
Finished subagents on the map are dismissed one by one or all at once (Dismiss finished).

**Straw Link** above the map opens **Teams**, even when the map is empty.
The separate **Link alerts** button in the header appears only when there are notices.
In Standard, Geek, Raven Keep and Storybook, a new request to confirm a tool call, answer a forwarded dialog or review a join can chime if **Sound effects** is on.
These requests do not raise system notifications or add to the count on the tab icon.
The status line stays silent, including when the page reconnects.

The page reads in English or Traditional Chinese, following your browser, with a language menu in the settings.

## Situation board

On the head tower's work board, the device tray shows its capacity in points, the work using those points, and the free slots. The barracks lists work ready to start. The board also marks mains paused on a quota or stale with open todos.
A main that claimed a ticket and changed nothing on it for a day shows *no sign of work* with the number of days. Straw Boss asks that main which of its work it will do.
Work it answers for shows *queued*, with what it waits for. Work with no answer and no change for another day goes back to the [work pool](/pi-straw-boss/docs/guide/work-pool/#work-that-comes-back).

<p align="center"><img src="/pi-straw-boss/docs/img/gui-board-capacity.png" width="49%" alt="Standard: device capacity, occupied slots, and ready work"> <img src="/pi-straw-boss/docs/img/gui-board-raven.png" width="49%" alt="Raven Keep: deployed bats, empty graves, and waiting bats at the gate"></p>

## Cars and the yard

A main's unit card shows where its train cars stand, including which check a car is riding through or which load it is waiting for. **See this train** opens the yard at that train. The yard lists the train's steps, required load, and each car's acceptance and notice.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-car-card.png" width="34%" alt="A main's cars and their current stages"> <img src="/pi-straw-boss/docs/img/gui-car-yard.png" width="64%" alt="Yard showing the selected train's steps and cars"></p>

## Lines for shared machines

**Lines**, in the strip above the map (behind **⋯** on a phone), shows who uses each shared machine or database now, for how long, who is next, and why somebody jumped the line. It also lists the computer's heavy jobs.
Each agent's card says its own place, such as `box2: no. 2`.

Work joins the line when it is ready, and the next one starts when the one before ends. Work of 3 minutes at most goes before longer work, and says so. Work that has waited 30 minutes, or that you or a tower put in its place, is not passed that way.
A place kept for an agent whose command was stopped is listed last.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-lines.png" width="80%" alt="The Lines view: the turn in use on box2, then the waiting entries with their order, forecast, and limit"></p>

You can act on a line yourself:

- **Change** moves an entry to the front, one earlier or one later, or takes it off the line.
- **Pause** keeps the next one from starting, for a time or until **Go on** is pressed. What runs now goes on.
- **Stop** ends a turn after you confirm. A command is stopped unfinished. An agent that works there by hand is told to stop, but sb does not end what it started there.

The button shows a number only when a turn is over its limit and its agent does not answer. Open that agent, or stop its turn.

**Booking a start.** For a time set from outside, such as a deployment window at 08:00, ask the agent to book it: it adds `--at 08:00` to `turn run` or `turn join`. A booking is for at most a day ahead.
Before that time, nothing starts whose limit reaches into the booking. From that time on the booked work stands first, and a turn still running is not stopped.
A second booking that overlaps the first is refused. The view shows the booked time.
An agent whose command reaches its limit is also warned five minutes before it stops, or a fifth of the limit before when that is shorter.
[Resource lines](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#resource-lines) has the rules.

### When an agent borrows your Mac

An agent that needs your screen asks you first, with what for and about how long. Press **Yes, take it now** to lend it; no other option does. You can also answer in your own words. Once you say yes, the page shows that your Mac is lent, to whom and until about when.

sb tells you when you can have it back, even if the agent failed or is gone: on the page, as a notice on the Mac, and on your paired Android phone. Turn on **Phone notices** in the settings of the page [on that phone](/pi-straw-boss/docs/guide/phone/#notices-while-the-page-is-closed). If the agent needs longer, your phone hears the new time.

The agent keeps your Mac between two pieces of work, so the notice comes once nobody has used your screen for 5 minutes. You get it once for each loan. If an agent uses the screen again later, the page shows it and no notice comes.

If you stopped the agent, or its work failed, the notice says that the Mac may not be tidy. While another agent uses the screen next, the page says so and no notice comes until that one is done too.
Notices never name an agent, a customer or a ticket. [Your Mac is lent](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#your-mac-is-lent) has the rules.

## Opening and closing

- **+ New base**, the last card on the map, opens a base in a folder you pick, with one chatter and no tower. The folder picker stays inside your home folder and skips hidden folders.
- **+ Chatter** adds a chatter to a base without a tower; **+ Main** adds a main, in a tab of its own, to a base with a tower.
- Each opening form takes an optional first message. While the unit opens, a deploy panel shows the real steps (create, start, join the net, deliver the first message) with each step's clock, and names the step and the reason when one fails.
- A pi that must confirm [project trust](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#before-pi-starts-in-a-folder-the-settings-check) before it starts asks in the page as an alert too: Trust, Trust this time, or Don't trust.
- **Quit** closes a base, a squad, or a unit after a confirmation: each agent quits pi as `/quit` would, then its pane, tab, or workspace closes. Nothing closes if one of them refuses.

The same operations are typed commands too: `/boss open`, `/boss close`, `/boss send`, and `/boss answer`. See [Commands](/pi-straw-boss/docs/reference/commands/).

## Views

Each device picks its view on the settings page: Auto, Standard, Geek, Raven Keep, Storybook, or Quiet. **Dashboard**, the whole page, and **ADE** each keep their own; Zen has its own look (below).
`/boss gui view <name>` sets the default for devices on Auto; no page, paired phones included, can change it.

- **Standard** is the map above.
- **Geek** is a terminal: black, monospace, high contrast, no motion, and each state also as a text tag such as `[WORK]`, `[WAIT?]`, or `[ERR!]`.
- **Raven Keep** is a gothic skin of Standard: the same layout, its own icons, role names, and sounds. Each unit kind has its own Raven Keep icon.
- **Storybook** is a cute, soothing picture-book skin of Standard with the same words (below).
- **Quiet** is flat and still: greys on a dark ground, and one colour for what waits for you. ADE starts in it; there it has a few brush strokes, for the states, the agent you look at, a card that waits for your answer and the ring round the count. Each state has its own colour, and it is light or dark as your device's own appearance is.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-geek.png" width="70%" alt="The Geek view of the map: black, monospace, high contrast, with each unit's state as a tag"></p>

### Storybook

Storybook (繪本) draws the net as a pressed-flower notebook: each card is a paper page held by washi tape, with a thin hand-drawn line and a fine paper grain, and the question card is a ruled page.
It follows your device's clock. From 06:00 to 17:59 it is cream paper with deep plum ink; from 18:00 to 05:59 it is grey-violet pages on a night-blue sky.
The page changes over at the boundary by itself, with no reload, and a page opened at night never flashes the day first.
Look beside the animal icons to read a unit’s state: pencil for work, envelope for waiting, flag for an error, crescent for idle. The shapes stay readable with motion off. Butterflies cross the map by day; fireflies glow at night. Turn on Background sound to hear birds or crickets with the scenery. Sound effects is separate: turn it on for a kalimba note when a question needs you.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-storybook-day.png" width="49%" alt="The Storybook view by day: cream paper cards held by washi tape, hand-drawn outlines, plum text"> <img src="/pi-straw-boss/docs/img/gui-storybook-night.png" width="49%" alt="The Storybook view at night: grey-violet cards held by grey-green tape on a night-blue ground"></p>

## ADE

ADE is for a day of development: your agents in a list at the left, and one conversation beside it.
Pick it with the switch at the start of the header. It has a view of its own, which starts as Quiet.

- **Needs you** stays at the top of the list: agents waiting for your answer, then those an error stopped, then those that stopped with work left, the longest wait first. A row says what the agent asks, and for how long. With nobody, one line says so.
- Below it are the projects and their agents, each with an icon and a word for its state. An agent at rest says why: it watches something, looks again at a set time, stands in a line, or waits for somebody. Subagents are folded under the agent that launched them. No row moves while your pointer is on the list.
- A project's tower is the button at the right of the project's name, with the tower's state. Press it to read the tower's conversation; right-click it, or press and hold, for the tower's menu.
- Press an agent to read its conversation; its state stands beside its name. A question is at the end of it, with the answers to choose from.
- **Stopped** means that an agent has work it could go on with and nothing will wake it. Open its conversation: a card stands at the end. If it asked you something, answer below it; otherwise press **Ask it to go on**. **Got it** takes the agent out of **Needs you** until it next stops, in this browser only.
- **Terminal** opens the agent's terminal under the conversation. **Details** shows its folder, model and documents, and lets you end it.
- Plain terminals, such as a dev server, are at the end of each project. Open one to watch it and to type into it, as in an agent's terminal; on a phone, **Ctrl+C** is under **More keys**. One where nothing runs has a cross: press it to close the terminal at once. **Close N idle** closes all such terminals of a project. A text typed there and not sent is lost. A terminal where something runs, also in the background, has no cross, and none is offered on Windows.
- Right-click a row, press and hold it on a touch screen, or press the menu key (or Shift+F10) on it, for what you can do to it: open its conversation, terminal or details, copy its name, unfold it, or end it. Shift with a right click gives the browser's own menu.
- The line at the foot of the list has **Paused** with the number of paused conversations, **Lines** (the queues of shared machines), **Rules**, and **More** with **Machines**, **Toolbox**, the notices and **Settings**. A dot on **More** means that something there needs you, such as a phone that asks to pair. If a paused conversation is waiting on more than two named items, its row gives the count and names the first. Open the conversation in the paused list to see them all.

On a phone, what you press most is in a bar at the bottom:

- **List** brings the list up from the bottom. The number on it counts who needs you.
- **Terminal** opens the terminal fitted to the width, with two rows of keys and the rest under **More keys**. The same button, then named **Back to chat**, closes it.
- **Details** shows the agent's facts.
- **More** has the agent's commands, then **New agent**, **Rules and preferences**, **Toolbox**, the notices and **Settings**.

Every panel comes up from that bar and leaves it free. Swipe down on its top edge, or on its content at the top, to close it. A panel that holds a question or a terminal step folds to one line under the header; tap the line to bring it back. A full-screen picture closes with the same swipe.

While another agent needs you, **See next** stands over the message box; one press goes to it. The todos and the monitors are one row until you open it. Messages you have queued stay in view above the message box, also while you type; press one to take it back into the box and edit it. With several queued, all of them come back at once. The bar goes while the keyboard is up, and your phone's Back shuts whatever lies on top.

### Your Mac, lent to an agent

While an agent uses your Mac by agreement, one line says so: who has it, and until about when. It stands at the top of the list in ADE (on a phone, above the bottom bar), in the header of Dashboard, and under the counts in Zen. Press it to read that agent's conversation.
Past the expected time the line says that your Mac is still lent, and once the agent is done, since when it is free. Ten seconds after you click, type or touch on the page with that line in sight, it goes; **×** takes it away at once. After a run that failed or was stopped, your Mac may not be tidy, and the line stays until you press **×**.

### Rules and preferences

When you tell an agent something like “open no new tickets for now”, sb notes it, and the other agents follow it too.
Open **Rules** at the foot of the agent list (on a phone, **Rules and preferences** under **More**) to see everything noted. The number beside it counts the new ones.

A rule holds for a while: until a day, until something is done, or until you lift it. A preference is what you always want.
**Stops it** means that sb refuses the act and shows the agent your rule. **Reminder only** means that sb tells the agents, and no tool can stop them.

Press an entry to read your own words, what you were answering, where it holds, and when an exception was used. Then:

- **Lift** ends a rule, and **Delete** ends a preference. **Restore** brings either back.
- **Change** edits the line the agents read, the projects, the exceptions and the end. Your own words stay as you said them.
- **I never said this** takes back something an agent noted wrongly.
- **Add one yourself** writes a new one. Tick what sb should stop, or nothing for a reminder.

If sb can’t be reached, the rules still hold, and you can change them once it is back. If an entry changed elsewhere while you were editing it, the page asks which version you want.
The button is missing when the sb server is too old to keep rules.

### Toolbox

Open **More → Toolbox** at the foot of the agent list (on a phone, **More** in the bar) to see what agents can do, which skills and rules they use, which models their roles use, and which packages have updates.
**Back to chat** takes you back to your draft.

Under **Use in**, choose **All projects** for personal settings or pick a project to edit its settings file, which your team may share.
To turn a skill in your personal folder on or off, switch to **All projects** first.
On your computer, search for a package or paste its name to check the author and version before installing it.
A paired phone can switch packages or skills on and off and update packages, but it can’t install new ones or open files in an editor.

Under **Updates**, open a package to read the author’s notes; **Skip this version** leaves it out of **Update all** until a newer version appears.
Under **Roles and models**, **Use the default** shows which model takes over if you remove the role’s own setting.
The toolbox backs up settings before it changes them, and **Undo** reverses the change.
Running sessions keep their old settings until they reload: **Switch now** reloads idle sessions right away and busy ones after their turn.

By default, the toolbox uses built-in descriptions where available and the author’s words elsewhere.
For short English and Traditional Chinese descriptions of other entries, set `toolbox.model` to `provider/model-id` in the sb state folder’s `config.json`.
Opening the toolbox or checking updates on your computer can then send descriptions and excerpts, including potentially private rules, to that model’s provider and use its quota.
Paired devices can read saved descriptions without calling the model.

### What it loaded

In ADE, open **Details** for a running agent and choose **See what it loaded**.
Each row estimates how much of the model’s context window that part takes up, with the largest first.
**Tools** counts tool definitions; tool results count under **Conversation**.
Skills start with short descriptions; full skill text counts under **Conversation** when read.
**Rule files** count in full.

If a skill or package you don’t need takes up space, turn it off in **Toolbox**.
If a rule file is large, review it and shorten it on your computer.

The breakdown misses last-minute changes by extensions and text added by the model provider.
Only this computer and the owner’s paired devices can see it, not teammates or devices connected through remote operation.

## Zen

Zen is for the hours when you are answering the net rather than steering it.
The switch at the start of the header picks the mode, **ADE**, **Dashboard** or **Zen**, and stays in the same place in all of them (on a phone it shows three icons).
This device stays in Zen across reloads until you switch back; another open tab is never switched.
Switching keeps what you were doing: the card with your unsent answer, the message to the head tower, the session beside you, and how far you had scrolled in Dashboard.
**Dashboard** shows your own view again: Standard, Geek, Raven Keep, Storybook, or Quiet. The settings page sets Zen aside while it is open.

When something waits for you, Zen shows that one thing alone: no map.
A card never takes the screen by itself: one quiet line says how many wait, and **Enter**, or a tap on the line, takes the next, blocking questions first.
A card you are on is never replaced or pulled away; if its question is answered elsewhere, it stays and says so.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-zen-item.png" width="49%" alt="The Zen view with one item: a robot_hand question on an ink-dark page, its choices as lines of text"> <img src="/pi-straw-boss/docs/img/gui-zen-alone.png" width="49%" alt="The Zen view with nothing waiting: a breathing circle and a line on mindfulness"></p>

When nothing waits, Zen shows a breathing circle and a short line on mindfulness or stillness.
A companion session shows its live log and composer.

### Keys

| Key | Does |
| --- | --- |
| Enter | Takes the next card; then presses its main button (Allow, Trust, the first choice, Run), never inside a text field. On a card that waits for you, it picks the first row and moves on to **Send**. |
| Enter or Space | Ends the breathing pause early |
| Esc | Closes a menu, folds an input, or cancels or skips the card. It never leaves Zen |
| `[` or `]` | Steps to a session to keep you company |
| H | Opens *Context* on a card: the unit's session log inside the card, read-only, while you can still answer |
| ⌘K (Ctrl+K off a Mac) | Opens a command palette for the page's actions |
| Shift+Esc | Inside a terminal, lets the keyboard out |

<p align="center"><img src="/pi-straw-boss/docs/img/gui-zen-history.png" width="49%" alt="The Zen view with an item's Context open: the unit's session log inside the card, above the question's choices"> <img src="/pi-straw-boss/docs/img/gui-zen-palette.png" width="49%" alt="The Zen view's command palette open over the companion session"></p>

### Cards of their own
Zen has cards for a tower waiting on you, a phone pairing request on the host, and a tower’s memory proposal.
The Straw Link cards are requests to confirm a tool call and forwarded dialogs you can still answer.
If the page is hidden or out of focus, **Remind** can send one system notification per waiting card while it stays listed, with browser permission.

Open **⋯ → Straw Link** to check the status and visit **Teams**.
Back returns to Zen.
For the full **Link** list, switch to Dashboard: join requests, relay outages and other notices stay on that list and never interrupt a card.

### Headless runs
With headless tower runs on, a dialog a run waits on is a card on this computer's page only, queued for Enter like any other: Allow or Deny, an option and Send, or a field and Send. An approval card holds off a fast or held Enter for 400 ms.
The input under the circle starts with a button that names where your words go. Pick a tower from its list, or type `@<workspace> text`, and that tower's conversation is your companion until you press Esc or go back to the head; the message its run is writing shows in still grey text.
See [Headless runs in Zen](/pi-straw-boss/docs/reference/how-it-works/browser-view/#headless-runs-in-zen).

### Sound and music
Sound effects follow the settings page's Sound effects switch (off by default): a singing bowl when an item takes the screen, a wooden fish when one is done.
Put audio files in `~/.pi/agent/straw-boss-music/` and Zen shows a ♪ in the corner that plays them on a loop, while the Background sound switch is on.

<p align="center"><img src="/pi-straw-boss/docs/img/gui-zen-menu.png" width="49%" alt="The Zen menu shows the Straw Link status and a link to Teams"> <img src="/pi-straw-boss/docs/img/gui-zen-music.png" width="49%" alt="The Zen view with a music folder: the ♪ switch and the open track list"></p>

The head tower lives under Zen's breathing circle; see [The head tower](/pi-straw-boss/docs/guide/head-tower/).

## On a phone

The page works on a phone, over your tailnet or on the same Wi-Fi.
See [Phone and remote access](/pi-straw-boss/docs/guide/phone/).

## More

Every rule of the page is in [Browser view](/pi-straw-boss/docs/reference/how-it-works/browser-view/).

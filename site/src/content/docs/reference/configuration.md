---
title: Configuration
description: The settings file, the project's apps.json, and the environment variables pi-straw-boss reads.
---

pi-straw-boss works with no configuration.
Everything below is optional.

## `config.json`

The settings file is `<agentDir>/straw-boss/config.json`, where `<agentDir>` is `PI_CODING_AGENT_DIR`, else `~/.pi/agent`.

```json
{
  "towerModel": "provider/model-id",
  "headModel": "provider/model-id",
  "towerRuns": { "enabled": true, "max": 4, "modelBreaker": 3 },
  "towerFallback": { "model": "provider/model-id", "perHour": 4, "perDay": 24 },
  "integration": "on",
  "locale": "zh-TW",
  "stallWatch": { "cpuMinutes": 5, "silentMinutes": 30 },
  "capacity": { "budget": 20 },
  "subagentNudge": { "idleMinutes": 10, "max": 2 },
  "link": {
    "relay": "https://relay.example",
    "trust": { "<device id>": "forward" }
  }
}
```

| Key | Default | What it does |
| --- | --- | --- |
| `towerModel` | pi's default model | The model a tower runs. The tower only routes and coordinates, so it can run a lighter model. Read at each tower start. |
| `headModel` | `towerModel` | The model the [head tower](/pi-straw-boss/docs/guide/head-tower/) runs. |
| `towerRuns.enabled` | `true` | The tower service: a tower is a run that wakes for its events and ends with a handoff note. `false` keeps resident towers. A file that cannot be read or parsed also means on, and the server says so in its log. |
| `towerRuns.max` | 4 | The most pi runs at once. |
| `towerRuns.headless` | `false` | Every tower run is a `pi --mode rpc` child of the sb server, with no pane; a tower's tab is a viewer typed into once. Off is 0.84.0's behavior. See [Headless runs](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#headless-runs). |
| `towerRuns.pi` | none | pi's CLI file for headless runs, when the `pi` on the server's `PATH` is not the one. |
| `towerRuns.modelBreaker` | off | The [model breaker](/pi-straw-boss/docs/guide/model-breaker/): a tower or head run whose first model call failed ends at once, and this many such failures in a row on one provider (`true` is 3; 1 to 5) hold new tower and head runs on it until a probe run gets through. Their events stay queued. Without a provider hold, a tower gets five free model retries before further failures count as crashes. Explicit `false` or `0` turns it off. If unset, it defaults to 3 with a fallback configured and off otherwise. Read at each run start. |
| `towerFallback.model` | none | The model tower runs use while the breaker holds their own model's provider. Write it `provider/model-id`, on another provider than the one held: Pi looks for it on that provider only. Written otherwise, or while no run of the workspace has reported the provider of the held model, it is not used and the tower card says why. Unset: no fallback, the runs wait. |
| `towerFallback.headModel` | `towerFallback.model` | The head tower's fallback model. |
| `towerFallback.perHour` | 4 | The most fallback runs started in the last hour (0 to 1000); at the limit the towers wait. The server reserves a place in `tower-fallback.json` before launch and blocks fallback if it cannot trust or write the ledger. Reservations survive a restart. |
| `towerFallback.perDay` | 24 | The most fallback runs started in the last 24 hours. |
| `towerFallback.usageCeiling` | none | A percentage (1 to 100): no fallback run while the 7-day Claude usage is at or over it. It needs `claude-usage.json` in the state folder, which sb reads but does not write: a tool of your own must write `7d` (the share used, 0 to 1), `at` (when it was read) and optionally `7d_reset` (when it resets), the last two in epoch seconds. A reading that is missing, dated in the future, older than 6 hours, or past its reset blocks the fallback too. See [the guide](/pi-straw-boss/docs/guide/model-breaker/#stop-at-a-claude-usage-ceiling). |
| `integration` | `on` (`off` under `STRAW_BOSS_DESK=1`) | `off` turns the [merge train](/pi-straw-boss/docs/guide/merge-train/) off on this computer. On is `on`, `true`, `1`, or `yes`; off is `off`, `false`, `0`, or `no`. Any other value, and a file that cannot be read, turns it off with a notice. |
| `locale` | from the environment | sb's language, `zh-TW` or `en`: the stand-in, the head's label, the tower prompt, a run's cards, and the `/boss` commands. Without it `LC_ALL`, `LC_MESSAGES`, or `LANG` decides, else the system's language. `/boss locale` sets it. See [Language](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#language). |
| `stallWatch.enabled` | `true` | The [stall watch](/pi-straw-boss/docs/guide/process-hygiene/#the-stall-watch): the sb server tells a workspace's tower when a pi session looks frozen. It never stops the session. `false` turns it off. Every `stallWatch` key is read once a minute, so a change needs no restart. |
| `stallWatch.cpuPercent` | 75 | How much of one core counts as pegged, from 10 to 100, as the average over `cpuMinutes`. A minute under half of it is calm and starts the count again. A healthy session with a long history can pass this for a minute while it works (two were measured at 73 and 83); what sets it apart is that it writes its session file, so a lower value buys little and risks false reports. |
| `stallWatch.cpuMinutes` | 5 | Minutes in a row, none of them calm, over which a pi must average `cpuPercent` or more, with its session file not written, before it is told. One minute a little under the threshold does not start the count again. `0` turns this signal off. |
| `stallWatch.silentMinutes` | 30 | Minutes in a row a pane may say working with its session file not written and no tool call open. A session that answers and opens a tool call has recovered. `0` turns this signal off. |
| `stallWatch.missingMinutes` | 3 | Minutes in a row a live pi may be absent from pi-intercom's list; also the grace after a server restart. `0` turns this signal off. |
| `stallWatch.remindMinutes` | 60 | How long after an incident was told the first reminder comes; each later one waits twice as long, up to 8 hours. A reminder waits while the signals are gone. `0` sends no reminder. |
| `capacity.budget` | none | This budget does not set the swap or memory PSI thresholds. This device's capacity in points (over 0, at most 1000), for [device capacity](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#device-capacity) on the work board: the sb server compares the points its mains' running work uses (a todo's `metadata.points`) and their smallest ready todo with it, and tells the tower when room stays free for 10 minutes. Unset, the numbers still show and nothing is flagged as idle capacity. Read once a minute. On an unattended device it also gates `worker` subagents by points, read at each launch so a change applies at once; unset, nothing is held back. On an attended device no worker is ever held back. On an unattended box a standing main of a controller may move it by up to 2 points either way (`capacity_adjust`); a change of this figure voids that adjustment. |
| `capacity.max` | none | On an unattended box, the most a standing main's `capacity_adjust` may raise the worker cap to (points over 0, at most 1000); it never lowers your own `capacity.budget`. Unset, the cap may go up to `capacity.budget` + 2. Read at each admission. |
| `capacity.staleMinutes` | 120 | How long a main with open todos may move nothing, on an attended device, before the sb server sends it the [stale reminder](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#device-capacity); the reminder comes back each such span while nothing moves, and the main can snooze it. Whole minutes, 1 to 1440; anything else keeps the default. Read once a minute. |
| `capacity.staleUnattendedMinutes` | 30 | The same span on an unattended device. |
| `capacity.jobThreads` | automatic | Threads per subagent job: cores divided by heavy slots, rounded down (at least 1). Set a positive integer to override, or 0 to omit all thread exports. Existing tool settings take precedence. |
| `capacity.heavySlots` | automatic | How many [heavy-job slots](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#device-capacity) the machine has: tests, builds, type-checks and browser runs take one each while they run, and the rest wait. By default each slot needs 4 cores and 12 GiB of RAM, with 1 to 8 slots; one fewer is in force at amber, one at red. A whole number up to 64 overrides the count; 0 turns the slots off (commands already waiting then run with none), and the thread calculation then uses the automatic count. Read at each look. |
| `capacity.heavy` | none | `{ "add": ["<regex>"], "skip": ["<regex>"] }`: command segments that count as heavy (as a build) beyond the built-in table, such as a project's own test script, or that do not count although the table says so. Each segment (a command split at `&&`, `\|\|`, `;`, `\|` and newlines) is matched with its words joined by one space. A regex that does not compile is ignored. |
| `capacity.workerNice` | 10 | The CPU niceness a `worker` subagent starts at on macOS and Linux, so its builds and tests yield to the sb server, the towers and your own sessions under load ([the subagent host](/pi-straw-boss/docs/reference/how-it-works/the-subagent-host/)). A whole number, 0 to 19; 0 turns it off; anything else is 10. Read at each launch. Windows and other agents are not niced. |
| `link.relay` | none | The relay a new [Straw Link](/pi-straw-boss/docs/guide/straw-link/) team uses by default. |
| `link.trust` | `reply` for every device | How far this computer trusts each teammate's device: `reply`, `forward`, or `dispatch`. |
| `jobs` | none | On an unattended box, the [link jobs](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#link-jobs-and-evidence) it runs for a controller it trusts at `dispatch`: `{ "<name>": { "repo", "argv", "class"?, "points"?, "timeoutMin"?, "summary"?, "keep"? } }`. `repo` is the team's project folder or the folder of that name inside it; `argv` runs with no shell through a heavy slot of `class` (`test`, `build`, `browser`; default `test`); `points` (default 1, at most 10) count against `capacity.budget`; `timeoutMin` (default 60, at most 1440), counted from when its heavy slot is held; `summary` is a regex for the result line; `keep: true` keeps the worktree. The only input a controller gives is `ref`. Read at each use. |
| `evidence` | none | On the device that holds database access, the [evidence queries](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#link-jobs-and-evidence) it runs for teammates: `{ "requesters": "team" \| ["<device id>"], "targets": { "<name>": { "argv", "stdin"?, "approve"?, "timeoutSec"?, "maxBytes"? } } }`. `stdin` is `query` (default) or `file` (the query goes to `query.sql`, whose path replaces `{file}` in `argv`); `approve` is `standing` (default: your standing main reads each query, and your list after 30 minutes), `boss`, or `auto` (only with a read-only login); `timeoutSec` defaults to 300, `maxBytes` to 1 MiB. sb filters no SQL: the login in `argv` is the guard; never declare a production target, and put no credential here. With a target the device lists `serves:evidence`; an unattended device serves none (a box gets no database access). |
| `subagentNudge.idleMinutes` | 10 | How long a child of [sb's subagent host](/pi-straw-boss/docs/reference/how-it-works/the-subagent-host/) may sit idle, its turn ended and no result delivered, before sb asks it to finish, through the child's own pi and never into unsent text in its input box. Interactive children and persistent specialists are never asked, nor is an auto-exit child, since a fresh turn would close it as done: its parent is told instead. Fractions are allowed; `0` turns the nudge off. Read at most every 15 seconds. |
| `subagentNudge.max` | 2 | How many times one run is asked, from 1 to 10, one per idle stretch. When it is still idle that long after the last one, its parent is told once and sb stops asking. |
| `worktrees.prune` | `report` | Every 15 minutes from 06:30 local time, the primary server checks whether today’s report is missing. If so, it records idle Git worktrees in `<state>/worktrees/YYYY-MM-DD.json` (14 days retained). `apply` also attempts removal; `off` disables the scheduled scan. |
| `ledger.janitor` | none | Absolute path to the ledger janitor executable used for the head tower's daily sweep. Unset, the external janitor does not run. |
| `link.delegate` | none | `{ device, owner? }`: the teammate device, and optionally its main, that receives eligible approval cards first on an attended device. Unattended devices use the policy file's `delegate`. |

The page and the `/boss link` commands write the `link` section's `teams` themselves; edit it by hand only to fix it.
On an unattended device, the root-owned `/etc/straw-link/policy.json` takes the teams and the trust instead, and the `link` section is ignored.

Set priority on the todo, not in `config.json`: `metadata.priority` takes `low`, `normal` (default), `high` or `urgent`.
The local capacity file keeps the tier with `metadata.ticket` (the ticket id) and `metadata.labels` (its labels); none of these changes the points budget. On an attended computer at full load the tier orders the launch queue of `worker` launches; there is no setting for that gate.

## The project's `apps.json`

A project describes its apps in `.straw-boss/apps.json` at the root of its main checkout (or `.claude/straw-boss/apps.json` when the first is absent). Every worktree of the repository reads that file, never its own copy (a linked worktree of a submodule reads its project's), and an edit counts at once: a session gets `train_car` at its next run after an app's `integration` turned on, with no reload, while a train that already departed keeps the settings it departed with.
A main reads it when it splits work by app, and a merge train reads its `integration` fields.
Without the file, a repository holding one codebase is its own single app.
With `integration.budget`, every car needs `risk:`. Light, medium and heavy cost 1, 2 and 4 points. Take up to `minCars` (default 4) regardless of points. Beyond that floor, stay within the budget and `maxHeavy` (default 1). `maxCars` is the ceiling: 32 by default with a budget, 4 without one. Set `budget: null` on an app to opt out of an inherited budget. Apps may override the project settings; `maxWaitMin: 0` departs when the lane is free.


```json
{
  "integration": { "skill": "integrate", "maxCars": 4, "maxWaitMin": 60 },
  "apps": [
    {
      "name": "api",
      "dir": "apps/api",
      "match": ["backend", "rest api"],
      "integration": { "base": "develop", "stages": ["merge", "deploy"], "accept": ["e2e"], "targets": { "test-env": "auto" } }
    }
  ]
}
```

[`prompts/apps-config.md`](https://github.com/wayne930242/pi-straw-boss/blob/main/prompts/apps-config.md) describes every field.

## Environment variables

Set these in the environment of `herdr server` and the sessions it starts.

| Variable | What it does |
| --- | --- |
| `PI_STRAW_BOSS_HOST` | `sb` or `off`; overrides the host selection in `host.json`. |
| `PI_CODING_AGENT_DIR` | pi's agent folder, where the state folder `straw-boss/` lives. Default `~/.pi/agent`. |
| `STRAW_BOSS_INTEGRATION` | `off` or `on`: the merge train switch. A non-empty value wins over `integration` in `config.json`. |
| `STRAW_BOSS_DESK` | `1` for a desktop shell that shows the page itself: the GUI opens no browser, and the merge train is off unless you set it on. See [Desk mode](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#desk-mode-up---dir). |
| `STRAW_BOSS_ASCII` | `1` draws the tower's standing pane with ASCII only. `NO_COLOR` and `TERM=dumb` drop its colours. |

## Other files

- **Subagent host:** `<agent dir>/straw-boss/host.json` takes `{ "host": "sb" }` or `{ "host": "off" }`, falling back to `~/.pi/agent/straw-boss/host.json`. With neither an environment override nor a file setting, the host is on.
- **Music for Zen:** audio files in `~/.pi/agent/straw-boss-music/`. See [The browser view](/pi-straw-boss/docs/guide/browser-view/#zen).
- **What the extension writes:** see [What it writes](/pi-straw-boss/docs/reference/how-it-works/what-it-writes/).

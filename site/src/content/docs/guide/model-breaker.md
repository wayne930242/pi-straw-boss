---
title: When a model provider fails
description: Stop towers from failing run after run on a dead login or a used-up limit, and let a fallback model take over within limits.
---

A tower or the head tower runs on one model (`towerModel`, `headModel`).
When that model's provider refuses every call, because its usage limit is reached or its login expired, every event still wakes a run, and every run fails.

The model breaker stops that. It is off until you turn it on in `config.json`.

## Turn it on

```json
{
  "towerModel": "openai-codex/gpt-5.5",
  "towerRuns": { "modelBreaker": 3 }
}
```

With the breaker on:

- A tower or head run whose first model call fails before using any tool can quit as soon as Pi is idle. In a pane, a draft or input from you prevents early quit. For headless runs, the server closes Pi's RPC input.
- After 3 such failures in a row on one provider, no new tower or head run starts on that provider. Events, pool notices and messages stay in the queue. If other towers keep the provider healthy, a single tower gets five free retries; after that, its failed runs count as crashes.
- A usage limit holds the provider until the reset time the error names, else 30 minutes. A failed login is tried again every 30 minutes. If you log in again before that, a held tower notices it at its next event, or within about a minute while events wait, and tries then. Any other failure holds it for 15 minutes.
- Then one run tries the provider. If one of its calls gets through, every tower runs again. If not, the hold starts again, twice as long up to an hour (a failed login is checked every 30 minutes either way).
- The head tower gets one notice when the hold begins and one when the provider works again. Each held tower's card shows the provider, the reason, and the time of the next try.

A message you write to a tower, or `/boss tower retry`, ends the hold at once: that tower's next run tries the provider.
After you turn the breaker off, or change the tower's model to one whose provider is not held, the next event starts a run at once.

The provider is the one Pi used, as the run reports it, not the text before the slash in `towerModel`.
A gateway's `openai/gpt-5.5` is therefore counted on the gateway, together with the gateway's other models.
The server remembers it for each workspace, because projects may use different default models.
Until a run of the workspace has reported one, the card shows the model as you wrote it, or "Pi's default model" if you set none.

Runs you are in yourself are never ended early.

## Add a fallback model

```json
{
  "towerModel": "openai-codex/gpt-5.5",
  "towerFallback": {
    "model": "claude-bridge/claude-sonnet-5-5",
    "perHour": 4,
    "perDay": 24
  }
}
```

While the provider is held, tower runs can use the fallback. The head uses `towerFallback.headModel`, else `model`.
Write the fallback as `provider/model-id`, on another provider than the tower's own model.
Pi looks for it on that provider only, so it never moves to another one, and a provider that an extension registers works too.
Without a provider in front, the fallback is not used, and the card says how to write it.
The tower's own model needs no special form.
If no run of the workspace has reported which provider the tower's own model is on, the towers wait instead of using the fallback, because it could be on the provider that fails.
A fallback model turns the breaker on at 3 unless you set `towerRuns.modelBreaker` yourself.

The limits keep the fallback from spending another quota:

- `perHour` and `perDay` cap fallback runs over the last hour and the last 24 hours. The server saves the reservation before starting Pi. It refunds only when Pi is known not to have started. The count survives a restart; if the server cannot read or save the ledger, the card explains why fallback is blocked.
- `usageCeiling` is optional and needs a file that sb does not write; see [Stop at a Claude usage ceiling](#stop-at-a-claude-usage-ceiling).

When a limit stops the fallback, the towers wait as they would without one, and their cards say why.
A working fallback run does not end the hold: only a run on the held provider does, and the runs after it go back to the tower's own model.

## Stop at a Claude usage ceiling

When the fallback is a Claude model, `"usageCeiling": 80` in `towerFallback` stops fallback runs once 80% of the 7-day Claude usage is spent.
sb does not measure that usage.
Set the key only if a tool of your own writes `claude-usage.json` in the state folder (`<agentDir>/straw-boss/`), at least every 6 hours:

```json
{ "7d": 0.42, "at": 1798000000, "7d_reset": 1798300000 }
```

- `7d`: the share of the 7-day limit that is used, from 0 to 1.
- `at`: when it was read, in epoch seconds.
- `7d_reset`: when the 7-day limit resets, in epoch seconds. It may be left out.

With `usageCeiling` set, a reading that is missing, older than 6 hours, dated in the future, or past its `7d_reset` blocks the fallback, and the card says so.

## What it does not cover

- Runs for teammates' devices (Straw Link ally runs) keep the tower model and their own backoff.
- The count of failures lives in the sb server's memory. A restart starts it over.
- Mains and subagents choose their own models. Subagents already fail over through their model lists.

The [configuration reference](/pi-straw-boss/docs/reference/configuration/) lists every key, and [The model breaker](/pi-straw-boss/docs/reference/how-it-works/the-sb-server/#the-model-breaker) gives the full rules.

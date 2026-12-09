export const USAGE = `usage: cli.mjs up [--dir FOLDER --label NAME] [--timeout SECONDS] [--exact] [--force --reason TEXT]   (--dir and --label are the desk steps and need STRAW_BOSS_DESK=1; --force restarts while a train runs)
       cli.mjs serve
       cli.mjs stop | status | attention
       cli.mjs restart [--reason TEXT] [--by TEXT] [--downgrade] [--force]   (refused while a train runs; --force, with --reason, restarts anyway)
       cli.mjs logs [--lines N] [--follow]
       cli.mjs worktrees prune [--json] [--apply]   (report idle linked worktrees; --apply attempts safe removal)
       cli.mjs prune --dry-run   (count stale server state without changing it)
       cli.mjs park --all [--json]   (park the subagents of every live main on this computer)
       cli.mjs unpark --all [--json]   (ask those mains to resume their parked subagents)
       cli.mjs owner ID [--json]   (who owns a ticket now on this computer: mains, cars, trains, pool items, jobs, close-outs; needs the server)
       cli.mjs reload [--session ID|NAME[,…]] [--stale] [--include-armed] [--deadline 30m] [--why TEXT] [--watch] [--json] | reload status [PASS] [--watch] | reload cancel PASS   (a reload pass: idle mains, chatters and trains reload the sb on disk; --watch: one JSONL progress line per look)
       cli.mjs procs [list]
       cli.mjs doctor --session ID|PREFIX|PANE [--json]   (another session's tools and loads: a fresh load, its session file, its pane; exit 1 on a fault)
       cli.mjs procs reap (--owner ID | --checkout PATH)   (kill what an ended worker left; refused while a live worker works in the checkout)
       cli.mjs pane close PANE [--checkout ROOT] [--force]   (close a dead agent pane of this workspace, check it is gone (3 closes at most), stop what it left; exit 1 with what is left; --force is the boss's)
       cli.mjs ward PANE   (retired: a main wards a worker with the sb_ward tool)
       cli.mjs train gate --spec FILE   (the wrapper of a train's run step; its monitor runs it)
       cli.mjs train check (--step FILE | --accept FILE|none [--app NAME] [--app-accept K,K] [--slip FILE])   (from the project or any folder in it; the app's integration.accept in apps.json is required, --app-accept only adds)
       cli.mjs train status [--project P] [--state live,stale,ended,unreadable] [--json] [--watch [--every SECONDS]]   (--watch: one JSONL progress line per look, changed or not)
       cli.mjs train clash --app NAME (--head SHA | --slip FILE) [--json]
       cli.mjs train notices [--project P] [--pending] [--json]   (the journal on disk, which a train could also have written; not the server's own record)
       cli.mjs train clear --project P --train CODE (--lane APP | --target NAME) --reason TEXT
       cli.mjs train end --project P --train CODE --outcome landed|none --reason TEXT --evidence TEXT [--commit SHA]   (a stale train; --commit with landed, then lists the cars its integrator sets landed)
       cli.mjs prompt --workspace ID [--state-dir DIR]   (the tower prompt of a standing pane: the server types it)
       cli.mjs pool post | run | claim | done | return | renew | list …   (the work pool: cli.mjs pool for its usage)
       cli.mjs capacity load | waits [--since 24h] [--json]   (the load monitor's samples: hourly load and memory, hours per level, admission waits)
       cli.mjs heavy run --class C --tier T --session ID [--name N] [--label L] [--bypass boss|tower] -- PROGRAM [ARG...]   (a heavy MonitorCreate's wrapper: waits for a heavy slot and holds it)
       cli.mjs heavy list [--json]   (the heavy slots' holders and waiters)`;

# Load allocation: runner caps by level, measured slots, a light lane (2026-12-09)

Status: approved 2026-12-09 on origin/main 136ed5f5 (all seven recommendations, see [Boss decisions](#boss-decisions-2026-12-09)). Nothing is built. Amends [2026-12-05-load-gate.md](2026-12-05-load-gate.md) (the "load gate"), whose L1 to L5 are built (heavy slots, job exports, admission queue). The [open questions](#open-questions-for-the-boss) are answered; no slice waits on the boss.

Backlog (boss 2026-12-13): the slice todos were removed from the sb main's list; this document is the record. When work starts, split it into todos again from the slices below.

## Boss words (binding)

> 「三件都做」 (2026-12-09), on: (1) cap test runners' own worker count by load level, the minimum at red; (2) measure each heavy slot's real CPU and memory, and list runs over 1 hour to the command center; (3) a light lane, so single-package type-checks and single test files do not queue behind big suites.

Standing rules kept from the load gate §1: running work never stops on its own; no spawn in a hot path; a reading that fails counts as green; the attended Mac has no count cap; priority never inverts a dependency chain. Anything that stops or slows a running process, or changes who decides, is the boss's.

## What 12-09 evening really was

The evidence handed in reads as a long overload: red 17:51 to about 21:45 Taipei, load1 350 to 360 for about an hour, two Skald web test runs of 2 to 3 hours, admission waits with a p95 of 3.41 h, and the load samples gapped for an hour at a time. The logs show something else for most of that time: **the Mac was asleep.**

- `pmset -g log`: "Entering Sleep state due to 'Clamshell Sleep' … Using Batt" at 18:06:10; maintenance dark wakes of 5 to 20 seconds at 18:08, 18:15, 19:05, 20:06, 21:07 and 21:17; "Wake from Deep Idle … lid" at 21:18:23.
- Every sample with load1 over 80 sits on a dark wake: 18:08:43 (90), 18:09:52 (196), 18:15:52 (273), 19:05:58 (365), 20:06:44 (361), 21:07:44 (359), 21:17:48 (347). Their `lagMaxMs` is the sleep itself: 2,974,265 ms (49 min), 3,637,837, 3,655,017. The sampler was not starved; nothing ran.
- After the real wake, load1 fell 347 → 308 → 193 → 109 → 62 → 40 → 26 → 13 over 12 minutes: a real but short burst of everything waking at once.
- Awake red before the sleep (17:30 to 18:06) was real and moderate: load1 9 to 36 on 14 cores, memory available 17 to 30 %, red on swap growth (`swapGrowPct` 10.4 at 17:51).
- The long holds were mostly sleep: slot hold `d27e18e6` lasted 2 h 16 min (19:05 to 21:21 Taipei), of which about 4 minutes were awake (four dark wakes, then 3 minutes after the real wake). The admission waits of 12,287,118 ms and 13,277,748 ms are the sleep: the first was granted 46 s after the wake by the maximum wait (`why=maxwait`), the second 24 minutes later.

Sleep also broke the slot table, which is the one real overload of the evening:

- At each wake every holder's heartbeat file was hours old, so the first look evicted them all (`heavy-lost … why=stale` at 18:15:40, 19:05:41 and 19:05:42), and they took slots back (`heavy-retaken`).
- The device row was hours old too, and a row over 5 minutes old reads green, so the slots in force went from 1 (red) to 3. Three test suites held slots at red: slots 3, 1, 2 taken at 18:15:42, 18:16:06 and 18:16:15, and again at 19:05:42 to 19:05:49.

What stays true: one slot does not bound what its run spawns. A Skald `bun run test` uses Vitest 4.0.18, which reads `VITEST_MAX_WORKERS` (sb exports it to subagents only), and Skald's Playwright config sets `workers: 4` over several browser projects with a `next dev` web server, which no environment variable reaches. And at 21:42 a short `pi-straw-boss` `tsc` waited third behind a `pytest` that held the only slot in force.

So this spec adds a fourth part the evidence asks for: **wake safety** (§4), built first.

## How heavy commands are recognized today

- `heavyOf(command)` in `src/heavy.ts`, pure: splits the command at `&&`, `||`, `;`, `|`, `&`, newlines and parentheses outside quotes; drops `VAR=value`, `env`, `time`, `nice`, `npx`, `bunx`, `pnpm exec|dlx`, `yarn dlx`, `uv run`; matches each segment against a table of test runners (`vitest`, `jest`, `mocha`, `pytest`, `playwright test`, `go test`, `cargo test`, `dotnet test`, `mvn`, `gradle`, `node --test`, `npm|pnpm|yarn|bun test*`), builds and type-checks (`tsc`, `vue-tsc`, `dotnet build|publish`, `cargo|go build`, `make`, `docker build`, `next|vite build`, scripts `build*|check*|typecheck*|lint*`), and browser runs. Any segment that serves or watches makes the whole command not heavy. `capacity.heavy.add|skip` in `config.json` adjusts per machine.
- `src/heavyguard.ts`, in every session sb loads in, at pi's `tool_call`: a heavy `bash` call waits for a slot in the handler and holds it until its `tool_result`; a heavy `MonitorCreate` is rewritten to `cli.mjs heavy run`, which waits and holds the slot for the command's life (`src/server/heavycli.ts`). The train gate takes a slot after its named lock (`src/server/traingate.ts`). The command carries `SB_HEAVY_HELD=<k>`, so nothing inside it takes a second slot. Boss turns and towers bypass the line and still count.
- The table is `<state dir>/locks/heavy/<k>.lock` (`src/heavyslots.ts`): slots from cores and memory (3 on the Mac), in force by level (green 3, amber 2, red 1); liveness by a 30 s heartbeat on the file's mtime and `process.kill(pid, 0)`; stale after 3 minutes; the level from the device row, green when the row is over 5 minutes old.
- The fan-out bound is fixed at launch: a subagent's launch script exports `T = floor(cores / slots)` (4 on the Mac) into `SB_JOB_THREADS`, `VITEST_MAX_THREADS|FORKS|WORKERS`, `PYTEST_XDIST_AUTO_NUM_WORKERS`, `DOTNET_PROCESSOR_COUNT`, `GOMAXPROCS`, `CARGO_BUILD_JOBS`, `CMAKE_BUILD_PARALLEL_LEVEL`, `MAKEFLAGS`, `RAYON_NUM_THREADS`, `OMP_NUM_THREADS`, `UV_THREADPOOL_SIZE`, each only when unset (`src/host/jobenv.ts`). Mains and towers get none.

## 1. Runner caps by level

### Mechanism

The cap moves from launch time to slot time. When a heavy command takes its slot, sb knows the level at that moment and sets the runner's worker count for that command only:

- **`bash`**: the guard already prefixes `export SB_HEAVY_HELD=<k>`; the prefix gains the cap exports.
- **`MonitorCreate`**: `heavy run` sets them in the child's environment after its wait, at the level of the moment it took the slot.
- **Train steps**: the gate sets them on the step's environment beside `SB_HEAVY_HELD` ([Q2](#open-questions-for-the-boss)).

The value only lowers: sb takes the smaller of its cap and a numeric value already in the session's environment. An inline assignment in the command itself (`VITEST_MAX_WORKERS=8 vitest`) is the agent's explicit choice and wins; it is logged `heavy-cap-kept var= value=`. The launch-time exports stay as the fallback for a runner sb does not recognize.

### Levels

`T` is the load gate's `floor(cores / slots)`: 4 on the Mac.

| Level | Cap per heavy command | Mac |
|---|---|---|
| green | `T` | 4 |
| amber | `max(1, floor(T / 2))` | 2 |
| red | 1 | 1 |
| light lane (§3), any level | `min(2, the level's cap)` | 2, 2, 1 |

Boss turns and towers bypass the line and get no cap, as today ([Q1](#open-questions-for-the-boss)).

### Per runner

| Runner | What sb sets | Read by | Checked |
|---|---|---|---|
| Vitest 4 | `VITEST_MAX_WORKERS` | overrides the config's `maxWorkers` (applied after the config is resolved) | yes, 4.0.18 (Skald) |
| Vitest 1 to 3 | `VITEST_MAX_THREADS`, `VITEST_MAX_FORKS` | the pool's options | slice C1 checks an installed copy |
| Jest | `--maxWorkers=<n>` on a segment that runs `jest` directly | CLI over config; Jest reads no variable | flag only ([Q3](#open-questions-for-the-boss)) |
| Playwright | `--workers=<n>` on a segment that runs `playwright test` directly | CLI over config's `workers` | 1.58.1 reads no variable (searched) ([Q3](#open-questions-for-the-boss)) |
| pytest-xdist | `PYTEST_XDIST_AUTO_NUM_WORKERS` for `-n auto` or `logical`; an explicit `-n <N>` above the cap lowered | xdist | slice C1 checks |
| cargo | `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS` (libtest), `NEXTEST_TEST_THREADS` | Cargo, libtest, nextest | slice C1 checks |
| go | `GOMAXPROCS`, `GOFLAGS=-p=<n>` | the runtime; `go test`'s package and test parallelism default to it | slice C1 checks |
| dotnet | `DOTNET_PROCESSOR_COUNT` | `Environment.ProcessorCount`, which MSBuild's node count and xUnit's parallelism follow | slice C1 checks |
| make, CMake | `MAKEFLAGS=-j<n>`, `CMAKE_BUILD_PARALLEL_LEVEL` | make, CMake | as today |
| `tsc`, `vue-tsc` | nothing: one thread | — | — |
| A project's own script | `SB_JOB_THREADS` | the project's config, when it reads it | a project choice |

A runner behind a package script (`bun run test:e2e`) gets the variables but no flag: sb does not edit a script it cannot see. For Playwright that means the project reads `SB_JOB_THREADS` in its config (`workers: Number(process.env.SB_JOB_THREADS) || 4`); sb's docs say so, and the 1 h report (§2) shows which runs ignored their cap.

Flags are added only to a segment whose program (after the wrappers `heavyOf` already drops) is the runner, and only when the segment has no worker flag of its own or has a larger one. The result's first line says what was set: `sb: red, so this run gets 1 worker (VITEST_MAX_WORKERS=1).`

### A run already started when the level rises

Nothing changes in it: a worker count is read once at a runner's start, and lowering it would mean stopping or pausing workers, which the load gate rules out. What does change:

- the slots in force shrink (as today), and with [Q5](#open-questions-for-the-boss) the run's measured weight (§2) keeps more new starts out;
- the run shows in `heavy list`, on the board, in the red notice, and in the 1 h report with its real use.

Slowing it (`renice`, a background QoS class) is left out ([Q4](#open-questions-for-the-boss)): memory, not CPU, was the binding resource on 12-01, 12-05 and 12-09, and a lower priority frees no memory.

## 2. Measuring each slot

### From the table the server already reads

The process registry (`src/server/procs.ts`) reads `ps -A -o pid=,ppid=,pgid=,uid=,stat=,lstart=,time=,comm=` every 10 s (30 s after a slow tick), off the hot path, and hands each table to a watch (`watch`, used by the stall watch). Measurement adds no process:

- `PS_ARGS` gains `rss=`. `Proc` gains `rssKb`. (The command center's C3 plans the same column; whichever lands first adds it.)
- Each holder's tree is found without a command line:
  - `heavy run` and the train gate hold the slot in a process of their own: the tree is that pid's descendants.
  - A `bash` holder is the pi process, whose descendants include its MCP servers and monitors. Its prefix therefore also exports `SB_HEAVY_ID=<holder id>`, and the registry's marker read (`src/procs/marker.ts`, which already reads each new process's environment once by `ps -E` for the owner marker and caches it by pid and start time) keeps that second key too. The tree is the processes that carry the id, plus their descendants. macOS hides the environment of Apple's own `/bin/sh` and `/bin/zsh`, but not of what they start (node, python, dotnet), so the runner and its workers are found.
- Per holder, at each tick: process count, summed RSS, and CPU seconds summed over the tree (`time=`; a process that left takes its CPU with it, so CPU is a lower bound). The server keeps the peak RSS, peak count, CPU used, and **awake time held** (§4), and writes them every minute to `<state dir>/capacity/_heavy-usage.json`. When a holder is gone it logs `heavy-measured id= label= class= session= awakeMs= cpuS= peakRssMb= peakProcs= cap=`.
- `heavy list` and the board's heavy line show them: `heavy 1/1: web vitest (web-test, 42 min awake, 6.3 cores, 7.1 GB, 31 procs)`.

The cost is the same `ps` with one more column, one tree walk over about 1,100 rows per tick, and the marker read the registry already makes for new processes.

### The 1 h report

A slot held for 60 minutes of awake time is listed to the command center once per hold: today a notice to the head tower (the `tellHead` seam of `feat/red-notice`), and to the head's main once the command center's C3 routes incidents there. The notice gives the label, session, worktree, class, tier, awake time, wall time, CPU, peak memory, process count and the cap it got, and suggests nothing beyond "ask its owner": stopping it is the boss's. `heavy list --long` prints the same list on demand. Holds of the boss's own turns are listed too, marked `boss`.

Awake time, not wall time: on 12-09 every hold that spanned the sleep would have been reported at wake while none had run an hour.

### Should a slot weigh what it really uses?

Today every holder counts 1. Proposed ([Q5](#open-questions-for-the-boss)): a holder counts `weight = clamp(1, max(ceil(cores used / T), ceil(peak RSS / 12 GiB)), slots in force)`, where cores used is its CPU over the last minute. The waiters' free count becomes `slots in force − Σ weight`. Weight only delays new starts; it never takes a slot back. A usage file over 2 minutes old, or a holder not yet measured, weighs 1. With caps by level (§1) most holders weigh 1; the weight catches the runs a cap cannot reach (a Playwright script, a `next dev` inside an e2e run, a container build).

### A holder that sleeps

Amended 2026-12-30. That day a hung `node --test` (3 s of CPU in 15 minutes) held the only slot in force at red while seven waited; `heavy list` showed its 0.0 cores, and nothing acted on them.

A holder sleeps once its whole tree has stayed under 0.05 cores for 10 awake minutes. While it sleeps it counts as no holder, so the free count becomes `slots in force − holders + sleepers`. That gives the rules without a record of who borrowed from whom:

- One sleeper lets one waiter in, since that waiter counts as a holder at once.
- A sleeper that works again counts again. The count is then over by at most the lent slots, and nobody is let in until it is back in bounds. Nothing is taken back and nothing is ended.
- A wait for the network or another computer is a sleep too: it needs no slot.

**What is not a sleep.** CPU per tree is a lower bound (see [Risks](#risks)), so four things that look like one end it: a program that came since the last look and is running, which may be one of many that live for less than a tick; a process that waits for a CPU, the disk or memory at two looks in a row, which the machine starves; a program whose work runs in a process outside the tree, as a `docker build` does in the engine's virtual machine (`src/heavy/outside.ts`, the one list; a new entry of the heavy table is looked at there too); and a tree with no process in it. A `bash` holder's tree now starts at the call's own shell, once one process below it shows its id, so an Apple program at work beside an idle node counts. A usage file that is missing, over 2 minutes old or unreadable names no sleeper. The server writes the file at the tick where a sleep begins or ends, not only once a minute.

**Who hears of it.** The holder's session and the main at the top of its launches, once in a hold, while somebody waits. The word has the label, the entry of the heavy table that matched and the programs' file names, and no command line: a secret can stand in one in too many forms to take out. For the same reason a label takes from the command only words of the table, a program a rule of the config names, and a script's name; beside them it has the folder's name, or the caller's own `--label`. The slot's file names them (`hears`), and the usage file keeps who was told, so a restart repeats nothing.

**Train gates: told, not lent.** A gate's slot also keeps other heavy gates out. The load gate spec (§4.5) lets a project drop a machine-wide lock it kept only to run one heavy gate at a time, because "the slots now do that job", and [Q2](#open-questions-for-the-boss) was approved on the ground that "at red only one heavy command runs anyway". If a second gate were let in beside a sleeping one, two of the largest suites would run at once as soon as the first went on. So a gate marks its slot (`gate`), and it stays taken. A gate may still be the waiter that is let in beside another holder: that puts no two gates on one slot.

**A turn's program on an idle slot.** `turn run` already lets the program of a turn run on the slot of a command that waits for the same line, since the two would otherwise wait for each other. That program holds no slot of its own, so the table did not show it. It now notes itself in `locks/heavy/lent/<holder>.json` while it runs, and a slot has one borrower: that program, or the next waiter.

## 3. The light lane

### What enters it

A heavy command enters the light lane, never the heavy queue, when either holds:

- **A single test file**: the runner segment names 1 to 3 operands (after `--` for a package script), each an existing regular file under the cwd whose name is a test file (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`), and no `--coverage`, `--shard`, `--ui` or worker flag above the lane cap. One `stat` per operand, no spawn. `go test` with one package path (no `...`) counts too.
- **A command shape measured small**: the shape is the repo (its git common folder), the program and its subcommand, and its flags with file operands replaced by `<file>`. A shape whose last 3 runs each stayed under 3 minutes awake, 3 GB peak memory and 2 cores is light. This covers a package's own type-check (`tsc --noEmit -p packages/x`, `npm run check` in a small repo) without sb deciding what a "package" is; the first run of a shape goes the heavy way and is measured. Shapes live in `<state dir>/capacity/light-shapes.json`, 500 at most, the oldest dropped.

Train steps never enter it.

### Limits, so it cannot be abused

- **Its own small pool**: `capacity.lightSlots`, default 2 at green and amber, 1 at red, in its own table `locks/heavy/light/` with the same heartbeat and order rules. Light runs add to what heavy slots allow: at most heavy plus light at once.
- **A lower cap**: `min(2, the level's cap)` workers (§1).
- **One light run per session at a time**: a session's second light call in the same batch shares the first one's slot, as heavy calls do today.
- **Demotion on use**: a light run measured over the limits (3 minutes awake, 3 GB, 2 cores) is never stopped; it is logged `light-over`, its shape goes the heavy way for 7 days, and the session's next result says why: `sb: this command used 5.2 GB, so its kind now waits for a heavy slot.` A single-file rule match is demoted the same way, by shape.
- **No escape hatch in the command**: a flag or variable in the command cannot claim the lane; only the rules above do. `capacity.light.skip` turns a shape off per machine.

## 4. Wake safety

### Per process

Each looker (a waiting bash guard, `heavy run`, the train gate, the server's sampler and capacity look) keeps the wall time and `performance.now()` of its previous look. A look whose wall gap exceeds its expected interval by 60 s means the process slept or stood still; for the next 60 s that process:

- evicts no holder (their heartbeats are stale for the same reason);
- reads a device row older than 5 minutes as the level it carries, not as green, and takes no slot on it;
- takes no slot at all, so holders refresh and the server writes a fresh row first.

In the slot table the wake is the machine's, not one process's (W1 review F001, 2026-12-09; it only delays new starts): a look that finds its gap, a holder's beat over `HEARTBEAT_MS` + 60 s late, or a first look that finds the device row between 5 minutes and 6 hours old, with or without a holder that missed its beats (a missing row, or a mark newer than the row, marks nothing; review F003) writes a mark, `locks/heavy/wake`, and every process's look within 60 s of it follows the rules above (a mark up to 60 s ahead of the clock, which was set back, counts as its start; one further ahead counts as none and is overwritten; review F004); past the minute it still does while the server lives and has written no device row since the mark, 5 minutes after the mark at most (review F002).

A row older than 6 hours, or one written by a server that is gone, still reads green (fail open). This rule needs no knowledge of the platform's clocks, so Linux and Windows get it too.

### In the sampler

- A sample taken within 5 awake minutes of a wake is written with `waking: true`. It is logged, but it neither enters nor leaves a level: the level stays what it was before the sleep. Its `lagMaxMs` is left out of the server-health line.
- A detected sleep is logged once: `device-slept from= to= wallMs=`. `capacity load` shows asleep minutes per hour and leaves them out of the hours at each level.

### Awake time for waits and holds

Waits and holds are counted in awake time. It applies to the admission's maximum wait (60 minutes, one start per 15 at red, both in awake time; [Q6](#open-questions-for-the-boss)), `capacity waits`, `heavy-taken waitedMs`, `heavy-released heldMs` (both gain `awakeMs`), the 1 h report, and the red notice's 30 minutes. A grant's 10-minute life stays wall time. Wall time stays in the logs beside it.

Amended 2026-12-10 (review RV-W2-F001): this first said each step adds `min(wall gap, monotonic gap)`, which assumed the monotonic clock stops while the computer sleeps. Linux's does; on macOS Node's (`performance.now()`, CLOCK_MONOTONIC_RAW) runs on (measured 28.8 h ahead of CLOCK_UPTIME_RAW on the boss's Mac), so that rule saw no sleep there. Each looker now applies the "Per process" rule above to its own steps, with its expected interval (the sampler's and the capacity look's minute, a waiter's 2.5 s, a holder's 30 s heartbeat, the procs tick's 30 s):

    awake step = wall gap ≤ interval + 60 s ? min(wall gap, monotonic gap)
               : monotonic gap ≤ wall gap − 60 s ? min(wall gap, monotonic gap)   (the monotonic clock visibly stopped: Linux)
               : 0                                                               (slept or stood still)

The rest of the gap is asleep: the sampler's `device-slept` and `waking`, and the capacity look's spans in `_slept.json` (kept 14 days, 500 at most, the two oldest merged past that), which waits that began before them subtract. Across a restart, where no monotonic clock compares, the gap since the last look (`_sent.json`) or the last sample (`pressure.json`) over the interval + 60 s is noted the same way. The cost on the Mac: the awake time of the last interval before a sleep, and any stall over the interval + 60 s, count as asleep. For the awake time of waits, holds and the red notice that errs only toward later grants and notices, never earlier, which is the intended direction. The sampler's 5 waking minutes, which hold the level (green included), start only on a real sleep, never on a stall or a restart alone (review RV3-F001, 2026-12-10): over a late step it compares the CPU tick time of `os.cpus()` per core, which stops while the computer sleeps and runs through a stall (no spawn), and calls the step a sleep only when the ticks, or the monotonic clock, moved over 60 s less than the wall clock. The ticks are saved in `pressure.json`, so a restart tells the same; unknown ticks across a restart tell no sleep. A capacity look that runs over its interval logs `capacity-look-slow ms=` (RV3-F002), since the step after it counts asleep.

## Slices

Each slice starts with its red tests, ends with `npm run check` and `npm test`, updates `docs/how-it-works.md` with its zh-TW twin and the reference pages in both languages for what it adds, and gets one fresh-context review. Graph: orchestrator-worker.

### W1. Wake-safe slot table (first)
- **Files:** `src/heavyslots.ts` (a look's own wake gap, no eviction and no take for 60 s after it, a stale row read as its own level up to 6 h), `src/capacity.ts` (`readDevice` with an age limit parameter).
- **Red tests:** in `tests/heavyslots.test.ts`, with a fake clock that jumps 50 minutes: three holders with hour-old files are not evicted by the first look after the jump and are evicted once 60 s pass without their beats; a device row 50 minutes old that says red keeps 1 slot in force (today 3); a row 7 hours old reads green; a waiter after a jump takes nothing for 60 s. A spawn spy stays at zero.
- **Depends on:** none. **Workspace:** isolated worktree `feat/load-wake-slots`.

### W2. Wake-aware sampler and awake time
- **Files:** `src/server/loadsampler.ts` (`waking`, `device-slept`), `src/capacity.ts` (`pressureOf` ignores waking samples), `src/capqueue.ts` (awake wait, maximum wait on it), `src/heavyslots.ts` (`awakeMs` on the taken and released lines), `src/server/capcli.ts` (asleep minutes; awake waits), `src/server/capwatch.ts` (`loadOf` across the server's own sleep: its first row after a wake carries no level until the sampler has sampled again, and that row ends the slot table's wake, so it reads green; it should carry the level from before the sleep). The red notice's 30 minutes follow once `feat/red-notice` is merged.
- **Red tests:** a sample after a 49-minute gap with load1 365 is `waking` and leaves red and green alike unchanged; 5 awake minutes later samples count again; a ticket queued before a 3-hour sleep is not granted by the maximum wait at wake; `capacity waits` reports awake waits, so the 12-09 shapes give minutes, not 3.4 h.
- **Depends on:** W1 merged (both touch `src/heavyslots.ts` and `src/capacity.ts`), [Q6](#open-questions-for-the-boss). **Workspace:** sequential.

### M1. Measured slots
- **Files:** `src/procs/table.ts` (`rss=`), `src/procs/proc.ts` (`rssKb`), `src/procs/marker.ts` (a second key, `SB_HEAVY_ID`), `src/server/procs.ts` (hand the markers to the watch), new `src/server/slotuse.ts` (trees, peaks, awake time, `_heavy-usage.json`, `heavy-measured`), `src/heavyguard.ts` and `src/server/heavycli.ts` (export `SB_HEAVY_ID`; `heavy list` columns), `src/heavyslots.ts` (`heavyLines` shows use).
- **Red tests:** `tests/slotuse.test.ts`: from fixed tables, a `heavy run` holder's tree is its descendants, a bash holder's is the processes with its id plus their descendants and never its pi's other children; RSS and process peaks; CPU summed; awake time stops across a clock jump; the usage file is written once a minute; `heavy-measured` once per hold. A spawn spy stays at zero; the `ps` arguments include `rss=`.
- **Depends on:** W1 merged. **Workspace:** isolated worktree `feat/load-slot-use`, may run beside W2 (no shared file but `src/heavyslots.ts`, where the second to merge rebases).

### M2. The 1 h report
- **Files:** `src/server/slotuse.ts` (the threshold, once per hold), the head-notice seam from `feat/red-notice`, `src/server/heavycli.ts` (`--long`).
- **Red tests:** a hold reaches 60 awake minutes and gives one notice with its use; a hold of 3 h wall across a sleep with 20 awake minutes gives none; a restart repeats nothing; a boss-turn hold is listed and marked.
- **Depends on:** M1 merged, `feat/red-notice` merged. **Workspace:** sequential.

### C1. Caps by level
- **Files:** new `src/heavycaps.ts` (pure: the level's cap, the variables per runner, only-lower against an environment), `src/heavyguard.ts` (the prefix and the result line), `src/server/heavycli.ts` (the child's environment), `src/server/traingate.ts` (if Q2 is yes), `src/host/jobenv.ts` (adds `RUST_TEST_THREADS`, `NEXTEST_TEST_THREADS`, `GOFLAGS` after checking).
- **Red tests:** `tests/heavycaps.test.ts`: green 4, amber 2, red 1 on 14 cores and 3 slots; a session value of 2 at green stays 2; a value of 8 at red becomes 1; an inline assignment in the command is kept and logged; boss and tower requests get none (if Q1 holds); the result line names the variables. A check that each variable is read by the installed runner it targets, against the copies in this repo's `node_modules` and a fixture list for the others.
- **Depends on:** none (reads the level the slot table already reads), Q1, Q2. **Workspace:** isolated worktree `feat/load-caps`.

### C2. Worker flags (only if Q3 is yes)
- **Files:** `src/heavy.ts` (segment positions kept, so a flag can be inserted at a segment's end), `src/heavycaps.ts`.
- **Red tests:** `playwright test` gains `--workers=1` at red; `bunx playwright test --workers=8` becomes `--workers=1`; `--workers=1` at green is kept; `bun run test:e2e` is not edited; quotes, `&&` chains and redirections survive; `jest` gains `--maxWorkers`; `pytest -n 8` becomes `-n 1` at red.
- **Depends on:** C1 merged. **Workspace:** sequential.

### G1. Weight by use (only if Q5 is yes)
- **Files:** `src/heavyslots.ts` (free count by weight, read from `_heavy-usage.json`).
- **Red tests:** a holder using 9 cores at `T = 4` weighs 3 and keeps the next waiter out at green; a stale usage file weighs 1; weight never exceeds the slots in force; a weight rise takes nothing back.
- **Depends on:** M1 merged. **Workspace:** sequential after M2.

### L1. Light lane
- **Files:** new `src/light.ts` (pure: single-file rule, shapes), `src/heavyslots.ts` (a second table at `locks/heavy/light/`), `src/heavyguard.ts`, `src/server/heavycli.ts` (`--lane light`), `capacity.lightSlots`.
- **Red tests:** `tests/light.test.ts`: `vitest run tests/a.test.ts` with the file present is light, with it absent is heavy; four files, a directory, `--coverage` or `--shard` are heavy; `npm run test:one -- tests/a.test.ts` is light; with the one heavy slot held, a light call takes a light slot at once; at red one light slot; a session's second light call shares its slot; train steps never go light.
- **Depends on:** C1 merged (the lane cap). **Workspace:** isolated worktree `feat/load-light`.

### L2. Measured shapes and demotion
- **Files:** `src/light.ts` (shapes, last 3 runs, demotion), `src/server/slotuse.ts` (writes each run's measurement to the shape), `capacity.light.skip`.
- **Red tests:** a shape with three small runs goes light; one run over 3 GB demotes it for 7 days and the next result says so; a demoted single-file shape goes heavy; the file keeps 500 shapes.
- **Depends on:** M1 and L1 merged. **Workspace:** sequential.

Order: W1, then W2 and M1 beside each other, and C1 beside them; then M2, C2, G1, L1; L2 last.

## Measure

New `server.log` lines: `device-slept`, `heavy-measured`, `heavy-cap-kept`, `light-taken`, `light-over`, `heavy-long`; `awakeMs` on `heavy-taken`, `heavy-released` and `admit-granted`. Targets after L2 on the Mac: no hour with more slot weight than slots in force apart from bypasses; no slot evicted at a wake; light waits p95 under 1 minute; heavy waits p95 under 15 minutes for `high` and 30 for `normal`, in awake time.

## Risks

- **A cap the runner ignores.** A project config that sets its count in a way no variable reaches (Playwright behind a script) keeps its own count. The 1 h report and the weight show it; the remedy is a line in that project's config.
- **Shape learning can be gamed** by running a command once small and then large. Demotion follows the first large run, and the lane is capped at 2 workers, so a large run in the lane costs one run's overshoot.
- **CPU per tree is a lower bound.** Short-lived workers that exit between ticks take their CPU with them. Weight uses peak memory too, which `ps` sees while they live.
- **Environment markers on macOS.** Apple's own shells show none. A bash holder whose runner is an Apple binary (`make` from the Command Line Tools) is seen only through its children (since 2026-12-30 one process that shows the id brings in the whole call). Such a tree is undercounted, never overcounted.
- **The wake rule delays starts by 60 s after any long stall**, sleep or not. That is the point: a process that stood still cannot trust what it read.

## Open questions for the boss

- **Q1. Who gets level caps.** Should every heavy command that waits in line get them, mains' own commands included? 12-05 decided that mains and towers get no launch-time exports. Recommended: yes for every command that waits in line, mains included, because a main's full suite is the same load as a worker's. Your own turns and towers bypass the line and stay uncapped (「本來就不該有上限，我自己盯」).
- **Q2. Train steps.** Should a train's gate steps get the same caps? Recommended: yes. They run the largest suites, and at red only one heavy command runs anyway. The cost is a slower gate at red.
- **Q3. Editing the command.** Should sb add or lower a worker flag (`--workers`, `--maxWorkers`, `-n`) on a segment that runs Playwright, Jest or pytest directly, since these read no variable? Recommended: yes, only lowering, only on a direct runner segment, and the result says what changed. No: those runs keep their own count, and only the weight (Q5) bounds them.
- **Q4. A running run when red comes.** Should sb lower the priority of running background heavy runs at red (`renice`, a background class)? Recommended: no. It frees no memory, which is what ran out each time, and it changes a running process. The run is listed instead.
- **Q5. Weight by real use.** Should a slot count what its run really uses (cores and memory), so a run that uses three slots' worth keeps the next starts out? Recommended: yes. It only delays new starts and never takes anything back.
- **Q6. Awake time.** Should the 60-minute maximum wait (your 12-05 Q1), the 1 h report and the red notice's 30 minutes count only time the Mac was awake? Recommended: yes. On 12-09 wall time granted launches at wake as if they had waited 3 hours, and every hold across the sleep would have been reported.
- **Q7. Light lane limits.** Two light slots (one at red), at most 2 workers each, entry by the single-file rule or a shape measured small 3 times, demotion for 7 days after one large run. Recommended: yes, as written.

## Boss decisions (2026-12-09)

The boss approved every recommendation (「全部照建議核准」): Q1 caps for every command that waits in line, mains included, none for his own turns and towers; Q2 train steps capped too; Q3 sb may add or lower `--workers`, `--maxWorkers` and `-n` on a direct runner segment, only lowering, said in the result; Q4 no renice or background class for running runs, listed only; Q5 weight by measured use, delaying new starts only; Q6 awake time for the maximum wait, the 1 h report and the red notice's 30 minutes; Q7 the light lane as written. W1 goes first.

# The local work store: one record per piece of work, shared by sb's pool and ttt (2026-12-11)

Status: proposed 2026-12-11 on sb `origin/main` 1cb49de2 and ttt `origin/main` 99281f1 (3.25.0). Nothing is built. It changes where the [shared pool](2026-12-11-shared-pool.md) keeps its items and how its `promote` works (§10); every other part of that spec stays.

## Boss words (binding)

> 12/11: 「請思考一輪，幫我得出這個狀態控制、記錄位置最佳解，local 可以的話確保 single truth，remote 用來作為交接以及團隊記帳」

> 12/11: 「board 和 ttt 資料共用的話我會很高興，只是資料要如何乾淨、api 不會太繁重，會是你需要做的設計」

Form decisions (12/11): **Q1** a new small package that both sb and ttt depend on, not code inside ttt. **Q2** the data lives in ttt's personal config folder, keyed by the main checkout. All worktrees share it, it sits outside the checkout, and submodule worktrees map to the superproject. **Q3** ttt ships the local-board change as a new major version with a migration command, and old ids stay as aliases. **Q4** a person may claim a local record with ttt (the holder is a user, with no session), and sb then stops offering it.

Standing rules kept: pi-todo-ledger is the only writer of todos; sb never calls a tracker; nothing in an sb server hot path spawns a process or sleeps ([load gate](2026-12-05-load-gate.md)); allies see a main only as `<name> (done/total)`.

## 1. Layers

| Layer | Owner | Holds |
|---|---|---|
| **Work store** (the one local truth) | `@weihung1017/work-store` | One record per piece of work: what it is, its state, its holder, what it waits on and until when, its links, and the remote ticket it is bound to with a cache of that ticket's fields |
| sb sidecar | sb | Facts about this computer's processes: claim number, pid, lease, import time, dead-since and reminders; pushes; declines and offers; priority proof; standing-run counters; claim files |
| Todo ledger | pi-todo-ledger | How a claimed piece of work is done: steps, checks and evidence |
| Remote | Linear, GitHub, GitLab, Trello through ttt | Handoffs, the team's view, assignment and closing |

ttt writes the remote only at handoff points (claim, handoff, close, create), and brings back closes, cancels and reassignments into the `remote` section. sb never reads ttt's files and ttt never reads sb's sidecar: they meet only in the store.

## 2. Package

- **Name and repo:** `@weihung1017/work-store`, at `github.com/wayne930242/work-store`, MIT.
- **Runtime:** TypeScript compiled to ESM `dist/` with `.d.ts`, zero runtime dependencies (only `node:` built-ins), `engines.node >=18`. The floor is the lower of ttt (`>=18.0.0`) and sb (`>=22.19.0`), so nothing above Node 18's API surface is used. Files are JSON, not TOON, because ttt's TOON codec is a dependency.
- **Entry points:** `.` holds everything (the store, locks, location), and `./rules` holds the pure part (types, validation, ownership, blocks, the time-block machine, id grammar) with no `node:` import, so sb's pure modules (`tests/pure-imports.test.ts`) can import it.
- **Sync and async:** the sync API is the implementation. Every call is a few small local file operations, so async in ttt is a call style, not a need. `openStoreAsync` wraps the same calls in Promises and differs in one place only: a busy lock is waited for with timers. Both take an explicit store folder and never read `process.cwd()`. Location helpers take `env`, `home` and `platform` as parameters, with process values as defaults.
- **Tests:** `node:test`, compiled with `tsc -p tsconfig.test.json` into `build/`, so the same suite runs on Node 18, 22 and 24 (CI matrix). TypeScript 5.9 as a dev dependency.

```ts
// "." (with node:fs)
export function configHome(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, home?: string): string; // ttt's configHome, verbatim
export function projectRoot(folder: string): string;                // §3, no process spawned
export function storeKey(root: string): string;                     // sha256(root) as 64 hex
export function storeDirFor(folder: string, o?: { env?: NodeJS.ProcessEnv; home?: string; platform?: NodeJS.Platform }): { root: string; key: string; dir: string };
export function openStore(dir: string, o?: StoreOptions): Store;
export function openStoreAsync(dir: string, o?: StoreOptions): AsyncStore; // same methods, Promise results
interface StoreOptions { waitMs?: number; startOf?: (pid: number) => string | undefined; host?: string }
interface Store {
  info(): StoreInfo | undefined;                                     // store.json
  init(o: { root: string; prefix?: string; remoteKeys?: string[] }): StoreInfo;
  setPrefix(prefix: string): StoreInfo;                              // old aliases move to `aliases`
  setRemoteKeys(keys: string[]): StoreInfo;                          // ttt only
  list(o?: { archived?: boolean }): { records: WorkRecord[]; bad: Bad[] };
  get(ref: string, o?: { archived?: boolean }): WorkRecord | undefined; // uid, alias, old alias
  create(writer: Writer, input: NewRecord): WorkRecord;
  transact(uid: string, writer: Writer, fn: (r: WorkRecord) => WorkRecord | undefined): WorkRecord | undefined;
  sweep(now: number): { archived: string[]; removed: string[] };
}
// "./rules" (pure)
export type { WorkRecord, Holder, Writer, LinkState, Block, Phase, TimeEvent };
export function validate(raw: unknown): WorkRecord | { bad: string };
export function allowed(writer: Writer, before: WorkRecord): ReadonlySet<FieldPath>;
export function blocks(r: WorkRecord, ctx: RuleCtx): Block[];
export function claimable(r: WorkRecord, ctx: RuleCtx): boolean;
export function claimOp(r: WorkRecord, holder: Holder, ctx: RuleCtx): WorkRecord | { refusal: string };
export function releaseOp(r: WorkRecord, o: { now: number; why: string; outcome: "returned" | "done" | "dropped" }): WorkRecord;
export function phase(r: WorkRecord, now: number): Phase;
export const TIME_BLOCK: readonly Transition[]; export function step(s: LifeState, e: TimeEvent, f: TimeFacts): LifeState | { refusal: string };
export function parseLink(token: string): Link | undefined; export function resolveBare(input: string, info: StoreInfo): BareRef;
```

## 3. Where the store lives

```
<configHome>/projects/<key>/work/
  store.json            { v, root, key, prefix, remoteKeys, ext }
  counter.json          { next }                the alias counter
  records/<uid>.json    live records
  archive/<uid>.json    ended local-only records past 7 days
  locks/<uid>.lock/     one per record;  locks/_counter.lock/, locks/_store.lock/
```

`configHome` is ttt's own function (`personal-paths.ts`): `TTT_CONFIG_HOME`, else `%APPDATA%\ttt` on Windows, else `$XDG_CONFIG_HOME/ttt`, else `~/.config/ttt`. `key = sha256(root)` as 64 hex digits, so the folder sits beside ttt's `config.toon` and `local.toon` for the same project. `storeDirFor` refuses a store folder inside `root` with ttt's message ("must be outside the checkout").

**`projectRoot(folder)`, with no process spawned:**

1. `p = realpathSync.native(folder)`. A missing tail is resolved from its nearest existing parent, as sb's `physical` does. `.native` gives the case the disk has on APFS.
2. Walk up from `p` to the nearest `.git`. None found: `root = p`.
3. `.git` is a folder: `common = <dir>/.git`.
4. `.git` is a file `gitdir: <g>`: resolve `g`. If `g` is `…/worktrees/<name>`, it counts only when `<g>/gitdir` points back at this `.git`, which is the registration that `git worktree list` reads. Then `common = resolve(g, read(<g>/commondir))`. If `g` is `…/modules/…`, the folder is a submodule checkout: `common = g`. Any other pointer: `root = <dir>` (ttt's identity fallback).
5. `root` = the parent of the **first** path segment named `.git` in `common`. A main checkout `X/.git` gives `X`; a linked worktree gives its main checkout. A submodule `S/.git/modules/apps/v3`, any worktree of it (`S/.git/modules/apps/v3/worktrees/w`), and nested modules all give the superproject `S` (Q2). If `common` has no `.git` segment (a bare repository or `--separate-git-dir`), `root` = the checkout folder.

**Agreement with today's keys** (checked on this computer, read only): sb's pool key `sha256(project).slice(0, 16)` (`src/pool/store.ts` `poolKey`) is the first 16 digits of ttt's personal folder hash for the same main checkout. `f4af8db147af5b70` is moldplan-center and `c750b55c5cf6ad5f` is weihung-agent-root, and `~/.config/ttt/projects/c750b55c5cf6ad5fd574…` exists. Both tools hash the main checkout path with sha256. They differ in three places, and both adopt `projectRoot`/`storeKey` to close them:

| Case | sb today | ttt today | Store |
|---|---|---|---|
| Submodule checkout and its worktrees | the submodule's own path (`repositoryOf`) | the folder holding the nearest `.ttt` (the MP superproject by the upward walk; a worktree outside it: itself) | the superproject |
| Path case on APFS | `realpathSync.native` | `realpathSync` (keeps the typed case) | `.native` |
| Is a linked worktree registered? | back-pointer check (`checkoutOf`) | spawns `git worktree list` | back-pointer check, no spawn |

sb's sidecar folder becomes `<state dir>/pool/<key.slice(0,16)>/`. For moldplan-center, weihung-agent-root and skald that is today's folder name.

## 4. Record schema v1

```json
{
  "v": 1, "uid": "p_k3f9qa2bcd", "alias": "L-12", "aliases": [],
  "created": "2026-12-11T04:10:00.000Z", "updated": "2026-12-11T04:31:12.000Z",
  "by": { "session": "01a253b4-…", "name": "api" },
  "local": {
    "state": "claimed", "title": "Port the parser", "body": "…", "check": "npm run test:one -- tests/parser.test.ts",
    "points": 2, "priority": "normal", "cwd": "/Users/weihung/projects/moldplan-center/apps/rest-api-v3",
    "holder": { "kind": "session", "session": "01a253b4-…", "name": "api", "todo": true },
    "waits": ["car:817d7ebf1", "item:p_x7m2…"], "reached": { "car:817d7ebf1": { "state": "landed", "at": "…" } },
    "until": "2026-12-11T09:00:00.000Z", "for": { "session": "…", "until": "…" },
    "every": 7200000, "due": "…", "cars": ["817d7ebf1"], "trains": ["2026-12-09-a"],
    "notes": [{ "at": "…", "by": { "user": "weihung" }, "text": "…" }],
    "log": [{ "at": "…", "what": "claimed", "by": "session:01a253b4" }], "ended": "…"
  },
  "remote": { "source": "linear", "target": "MP", "id": "MP-6804", "url": "…", "created": "…", "bound": "…",
              "cache": { "title": "…", "status": "In Progress", "type": "started", "priority": 2, "assignee": "weihung", "read": "…" } },
  "ext": { "sb": { "task": { "graph": "…", "metadata": { "boundBranch": "…" } } }, "ttt": { "status": "In Review", "labels": [] } }
}
```

| Field | Type, rule |
|---|---|
| `uid` | `p_` + 10 base32 (`[a-z2-7]`), random, never reused. This is sb's item id form, so `item:p_…` links, `metadata.pool.item` and pushes need no rewrite |
| `alias` | `<PREFIX>-<n>`, where `PREFIX` matches `[A-Z][A-Z0-9]{0,9}` from `store.json.prefix` (default `L`) and `n` comes from `counter.json`, which only grows. Unique in the store. **`PREFIX` may not equal any of `store.json.remoteKeys`** (case-insensitive): `init` and `setPrefix` refuse it |
| `aliases` | Former ids (`GAM-1` after a re-prefix, or a migrated board whose key collided) |
| times | ISO 8601 UTC strings. Pure functions take `now` in ms |
| `local.state` | `backlog` (ttt only; never claimable), `open`, `claimed`, `done`, `dropped` |
| `local.holder` | Present exactly when `claimed`. One of `{kind:"session", session, name?, todo?}` (`todo: true` once the claim is imported), `{kind:"user", user, name?}` (a ttt user id, Q4), or `{kind:"device", device, label}` (pushed to a teammate's device; sb's `sending`/`sent` become this) |
| `local.waits` | Link tokens (`car: train: ticket: release: todo: item:`, the grammar in the shared-pool spec's Links) |
| `local.reached` | Last known state per link (`open`, `landed`, `dropped`, `returned`), written by sb's resolver |
| `local.for` | `{session, until}` (sb's directed post) or `{user}` (a ttt assignee without a start; no end) |
| `local.every`/`due` | A standing record: cadence in ms (5 min to 7 days) and next due |
| `local.priority` | `urgent`/`high`/`normal`/`low`. A hint: **never** proof of urgency (only `remote.cache.priority` or sb's sidecar proof counts) |
| `local.notes` | Comments and handoff lines; ttt's local comments migrate here |
| `local.log` | Transitions, the newest 20 kept |
| `local.ended` | When it became `done` or `dropped`; the sweep's clock |
| `remote` | Optional. `source` is one of `linear`, `github`, `gitlab`, `trello`. `target` is the Linear team key, GitHub `owner/repo`, GitLab `host/path` or Trello board id. `id` is ttt's display id. `created` is the remote creation time (D6 ranking). `cache` holds remote-owned fields as last read |
| `ext.<ns>` | One namespace per writer family (`sb`, `ttt`, …). Kept unchanged by every other writer |

**Clean data.** `ext.sb.task` keeps the ledger task's other fields (`graph`, `metadata.boundBranch`, `evidence`, …). sb strips `subject`, `description`, `anchor`, `points`, `metadata.priority` and `metadata.ticket` from it on write, because they live in `local.title/body/check/points/priority` and `remote`, so the same fact is never stored twice. The validator checks the types of known fields and returns the object it was given: **unknown fields at any level pass through**, unlike ttt's `validateIssue`, which rebuilds from a whitelist. The store writes `JSON.stringify` output only, so a parse and re-serialize round trip keeps every byte of a field it did not change.

**Ownership: one writer per field at a time.** `transact(uid, writer, fn)` compares the record before and after `fn` field by field. Any changed field outside `allowed(writer, before)` throws `OwnershipError` with the field names, and nothing is written. `allowed` is pure and reads only the record. Writers: `pool` (sb acting for a session or its server), `mirror` (sb copying the holder's todo), `watch` (sb's link resolver), `ttt` (a person through ttt), `sync` (ttt's remote sync, bind and handoff). `create` and `sweep` are the store's own.

| Field | Writer allowed, by the record's state before the write |
|---|---|
| `local.title, body, check, points, priority, cwd` | open or backlog: `pool`, `ttt`. Held by a session or device: `pool`. Held by a user: `ttt` |
| `local.state, holder, ended` | claim of an open record: `pool` (session or device holder), `ttt` (user holder). Return or finish: the holder's side. Drop: `pool` (sb checks poster, tower or boss), `ttt` on open or user-held records (session-held: B2). `sync`: `done`/`dropped` only, when the bound remote closes or cancels |
| `local.waits, until` | open or backlog: `pool`, `ttt`. Session-held, `todo` unset: `pool`. **Session-held, `todo: true`: `mirror` only**: the todo owns them, and sb copies its `waitsOn`/`until` from the capacity file, while `pool wait` answers with the `todo update` call, as the shared-pool spec says. User-held: `ttt` |
| `local.reached` | `watch` |
| `local.for, every, due, cars, trains`, `holder.todo` | `pool` |
| `local.notes, log` | append only, any writer |
| `remote` | `sync`. Bind refuses a record that is already bound, and unbinding is refused |
| `ext.sb` | `pool`, `mirror`, `watch`. **`ext.ttt`**: `ttt`, `sync`. Any other namespace: never by these writers |

## 5. Locks and writes

- **One lock per record**, `locks/<uid>.lock/`. As sb's `withItemLock` does it, a folder `…lock.<token>.new` holding `owner` = `{pid, token, host, started?}` is renamed into place, so a lock appears whole or not at all. **One counter lock**, `locks/_counter.lock/`, is held only while `counter.json` is read and bumped. **One store lock**, `locks/_store.lock/`, guards `store.json` (init, prefix, remote keys) and migration. Order: store, then record, then counter, never the reverse. `create` takes only the counter lock, then writes the new record with `link` (refused when the uid exists); a crash after the bump leaves a gap in the aliases, never a duplicate.
- **Takeover only from a dead owner:** same `host`, and the pid is gone (`kill 0` other than EPERM) or `startOf(pid)` differs from `started`. Never by age. A lock from another host, or with an unreadable `owner`, is never taken over: the call is refused with the lock's path. `startOf` is injectable: sb passes its own (`src/startof.ts`). The default reads `/proc/<pid>/stat` on Linux, runs `ps -o lstart= -p` once per pid on macOS, and returns nothing on Windows (pid liveness alone). That spawn happens only on contention against a live pid and never in `projectRoot`.
- **Waiting:** the sync API retries with **no sleep** until `waitMs` (default 0; sb passes 2000 where it does today and 0 in the server look), then throws `StoreBusy`. The async API sleeps 50 ms between tries, up to `waitMs` (default 10 000, ttt's current wait).
- **Atomic writes:** write `<file>.<pid>.<rand>.tmp`, then `rename` (update) or `link` (create), then remove the temp file. Readers skip `*.tmp`. Release removes the lock only while `owner.token` is still this call's.

**Tolerant reader.** `list()` never throws for one record. A file that fails JSON, fails `validate`, has a `uid` other than its file name, or has `v > 1` goes into `bad: [{file, reason}]`, and the rest come back. `transact` on such a file throws and never writes over it, so a newer writer's record survives an older reader. A missing store folder is an empty list. An I/O error on the folder itself (EACCES) throws.

**Sweep.** Under each record's lock: a `done`/`dropped` record with `local.ended` 7 days old moves to `archive/` when it has no `remote`, and is removed when it has one, since the remote holds its history. sb's server calls `sweep` once an hour; ttt may call it at the start of a command. `get(alias, {archived:true})` finds archived records. The archive is not pruned in v1.

## 6. State rules (pure, in `./rules`)

`RuleCtx = { now, who?: { session?, user? }, link(token) => LinkState | undefined }`. `linkStateFrom(records)` resolves `item:` links from the store (`done` → `landed`, `dropped` → `dropped`, else `open`) and the other kinds from `local.reached`, with unknown counting as `open`.

`blocks(r, ctx)` returns every reason, in this order:

| Block | When |
|---|---|
| `after` | An `item:` wait is not `landed` (sb's `after` and ttt's `blocked_by` both become these) |
| `link` | Any other wait is not `landed` |
| `time` | `until > now` (a past `until` blocks nothing) |
| `directed` | `for.session` and `now < for.until` and `who.session` differs; or `for.user` and `who.user` differs |
| `due` | `every` set and `due > now` |

`claimable(r, ctx)` = `state === "open"` and no blocks. `claimOp` refuses with the blocks' text, takes the holder, appends `log` and runs under `transact`. A user-held, device-held or session-held record is not open, so neither sb's offer nor `ttt claim next` can take it (Q4).

**The time-block lifecycle** of the shared-pool spec (the time-block lifecycle and its transition table) becomes data here: `TIME_BLOCK` lists the rows exactly, and `step` refuses any pair not listed. The pool states map onto records by `phase(r, now)`: no `remote` gives `pool-*`, a bound `remote` gives `ttt-*`, a future `until` gives `*-blocked`, and a holder gives `claimed`. The two `todo-*` states are a session's todos, which sb holds outside the store. Moving a block into the pool or ttt is `create`, and promoting is binding `remote` (§10). The exhaustive test walks every state × event × `until` offset (none, past, +10 min, +45 min, +23 h, +25 h) × arrival time and checks four properties: nothing is both claimable and blocked; nothing is claimed twice; every block ends at its time unless the work ended; each piece of work is in exactly one of todo, pool or ttt.

**What stays in sb's sidecar**, `<state dir>/pool/<key16>/side/<uid>.json`, with the claim files (`moves/`) and move marks (`ingested/`) where they are today:

| Sidecar field | Why it is not in the store |
|---|---|
| `claim {n, uid, pid, lease, imported, deadSince, reminded, opening}`, `claims` | Process and session liveness on this computer; only sb can judge them, and `n` fences stale todo copies |
| `away`, `from` (pushes), `sending`/`sent` detail | Straw Link state; the record shows only `holder.kind = "device"`. A pushed-in item gets its record only once its home confirms it |
| `declines`, `unplaceable`, offers (`_sent.json`) | Offer rounds to sb's mains |
| `priorityProof` | It must not be writable by a person or by a ttt record (`ttt create -p 1` is not proof) |
| `runs`, `returns`, `held` | Standing-run counters of sb's runner |

## 7. Ids

- **Link tokens stay** `item:<uid>` and `ticket:<id>`. A record stores its ticket as `remote {source, target, id}`. `ticket:<id>` matches a record whose `remote.id` is `<id>` under the project's one remote binding.
- **Bare ids** (`resolveBare`): `item:`/`ticket:` are explicit. With `remoteKeys` set, `<KEY>-n` for a key in `remoteKeys` is remote and a bare number is `<first remote key>-n`. Without a remote, a bare number is `<PREFIX>-n`. `<PREFIX>-n` and anything in `aliases` is local. An old alias whose prefix collides with a remote key is reachable only as `local:<alias>` (ttt CLI only).
- **Cross-source refusals:** closing, handing off or promoting a record whose `remote.source/target` differs from the workspace binding is refused, and so is binding a record already bound. sb's `ticketField` charset (`[A-Za-z0-9_#./-]`) is unchanged; `<source>:<id>` is rendered only where one token is needed.
- **ttt's machine output** gains `link` (`item:p_…` or `ticket:MP-1`), because `ref` is taken by `TicketRef` (`adapters/types.ts:116`). The envelope stays `v: 1` (an added field).

## 8. Migration

**sb's pool (phase 2).** Live today (read-only count, `~/.pi/agent/straw-boss/pool`): 49 items, of which 48 are in moldplan-center and 1 in weihung-agent-root. 13 are open, 25 claimed, 5 done and 6 dropped. 33 carry `for`, 3 `away`, 11 a ticket and 1 `after`; none is standing and none is unreadable. sb's server migrates once at start, per pool, under the store lock and each old item's lock:

| Item | Record |
|---|---|
| `id` | `uid` (unchanged); a new alias is minted |
| `task.subject/description/anchor/points/metadata.priority/metadata.cwd` | `local.title/body/check/points/priority/cwd`; the rest of `task` goes to `ext.sb.task` |
| `task.metadata.ticket` with `ticketSource` | `remote {source, target: the id's key, id}`. Without a source: `ext.sb.ticket`, which ttt binds on its first sync in phase 4 |
| `state` open/claimed/done/dropped, `claim.by` | the same state; `holder {kind:"session"}`, with `todo` from `claim.imported`; a `script:` holder becomes `{kind:"session", session: "script:<label>"}` |
| `away` (`sending`/`sent`) | `state: claimed`, `holder {kind:"device"}` |
| `for`, `every`/`due`, `after`, `posted` | `local.for`, `local.every`/`due`, `waits: item:…`, `by` and `created` |
| `history` | `local.log` |
| `claim` details, `claims`, `away`/`from`, `declines`, `unplaceable`, `priorityProof`, `runs`/`returns`/`held` | the sidecar |

Then sb renames `items/` to `items.migrated/`, which a later release removes, and writes `migrated.json` with the count. A second run finds the marker and does nothing, and a uid that already exists is skipped. sb keeps `Item` as its in-memory view (record plus sidecar), so the modules that import `pool/store.ts` (poolwatch, poolbox, capops, jobrun, ownersources and others) stay unchanged.

**ttt's local boards (phase 3, ttt 4.0.0, Q3).** `ttt migrate --to-store` runs under the old board lock: `init` with `prefix` = the board's key (if that key equals the workspace's remote key, the prefix becomes `L` and the old ids go to `aliases`) and `counter.next` = `next_number`. Each issue becomes a record: `identifier` → `alias`, state type backlog/unstarted/started/completed/canceled → `backlog`/`open`/`claimed`/`done`/`dropped` (with the status name in `ext.ttt.status`), an unstarted `assignee` → `for {user}`, a started one → `holder {kind:"user"}`, `blocked_by` → `waits: item:<uid>` (`blocks` is its other side), `related`/`parent`/`labels`/`cycle` → `ext.ttt`, `comments` → `local.notes`, `estimate` → `points`, priority 1–4 → tier, `creator` → `by.user`. Board statuses and labels go to `store.json.ext.ttt`. `.ttt/local` is renamed `.ttt/local.migrated`. The known board is game-doc-template, with GAM-1 (Done 12/05, so it sweeps to the archive 7 days later) and GAM-2 (Todo, assigned to weihung, so `for {user: "weihung"}`); its aliases stay `GAM-1` and `GAM-2` and the next one is `GAM-3`. ttt 4 refuses to run against an unmigrated `.ttt/local` and names the command.

**`cycle.toon`** stays as it is until phase 5.

## 9. Phases

| # | Slice | Depends on | Files | Red tests, then anchor |
|---|---|---|---|---|
| 1 | **The package alone**: location, schema and validator, ownership, locks, store, tolerant reader, sweep, rules, the time-block machine, ids, CI and publish workflows | none | new repo `~/projects/work-store`: `src/{index,rules,location,lock,store,schema,owners,blocks,timeblock,ids}.ts`, `test/*.test.ts`, `.github/workflows/{ci,publish}.yml`, `README.md` | See below. Anchor: `cd ~/projects/work-store && npm run typecheck && npm test && npm pack --dry-run` |
| 2 | **sb on the store**: `pool/store.ts` over the package, the sidecar, the migration, `rule.ts` `claimable` delegating to `blocks`, `TTT_CONFIG_HOME` dropped in `tests/isolation.ts` | 1 published; before shared-pool S3 and S13, which build on it | `package.json` (exact pin), `src/pool/{store,side,migrate,rule}.ts`, `src/server/poolwatch.ts` (hourly sweep), `tests/isolation.ts`, docs and twins | `tests/poolstore-migrate.test.ts` (the 49-item shapes above; second run no-op; uids kept; `after` becomes `item:` waits; `away` becomes a device holder), `tests/poolstore.test.ts` and `tests/poolrule.test.ts` green unchanged, a user-held record never offered or claimable, `ext.ttt` byte-equal after an sb claim and return, `tests/test-isolation.test.ts` (`TTT_CONFIG_HOME` unset). Anchor: `npm run test:one -- tests/poolstore-migrate.test.ts tests/poolstore.test.ts tests/poolrule.test.ts tests/poolwatch.test.ts tests/test-isolation.test.ts && npm run check:fast` |
| 3 | **ttt 4.0.0 local board on the store**: store-backed `local/store.ts`; `projectKey` via `projectRoot` (no spawn); a local board beside any remote source; `claim next` uses `claimable`; `link` in machine output; `ttt migrate --to-store` | 1 | ttt `scripts/lib/local/{store,types}.ts`, `scripts/lib/adapters/local-adapter.ts`, `scripts/lib/personal-paths.ts`, `scripts/lib/project-settings.ts`, the migrate command, `docs/machine-interface*.md`, `bundled-skills/managing-linear-tasks/local.md` | bun tests: the GAM fixture migrates (aliases, counter 3, notes, `for {user}`); `ttt show GAM-1` after; `claim next` skips future `until`, a `directed` record, a session-held record and a `backlog` record; prefix equal to the Linear key refused; unmigrated board refused with the command. Anchor: `bun test scripts/lib/local scripts/local-source.test.ts && npm run type` |
| 4 | **Handoff points write the store**: `ttt claim/handoff/close/create` set `remote` (with `created`) and `local.state`; `ttt sync` binds or refreshes the records of the workspace's Todo tickets (assigned to the user or unassigned) and ends records whose ticket closed; promotion becomes a bind; T1 and T3 become store reads, and T2, T4 and T5 remain | 2, 3 | ttt claim/done/sync/create commands; pi-team-work `src/actions/{start,handoff,close}.ts`; sb `src/pool/{tickets,rank,promote}.ts` (shared-pool S7–S9 on the store) | ttt: `close MP-1` sets the bound record `done` and `remote.cache.type completed`; sb: a todo waiting on `ticket:MP-1` is woken by the store change with no T1 event; a High ticket record outranks a normal item by the store alone; promote keeps the uid and its `item:` waiters. Anchors: each repo's own test file plus `npm run check:fast` (sb) and `npm run type` (ttt) |
| 5 (later) | `cycle.toon` folded into `remote.cache` with ttt's field groups | 4 | ttt `cycle-cache.ts` | Designed when it is due |

**Phase 1 red tests** (each fails before the code exists):

- `location.test.ts`: a main checkout gives `sha256(realpath.native(root))`, and its first 16 digits equal sb's `poolKey` formula. A linked worktree gives the main checkout. A worktree whose `gitdir` file does not point back gives itself. A submodule checkout, a linked worktree of a submodule and a nested submodule give the superproject. A folder outside git gives itself. `--separate-git-dir` gives the checkout. A store folder inside the checkout is refused. The `TTT_CONFIG_HOME`/`XDG_CONFIG_HOME`/`APPDATA` table matches ttt's `configHome`. `location.ts` imports no `node:child_process`.
- `lock.test.ts`: a held lock gives `StoreBusy` at `waitMs: 0` after one attempt. A dead owner's lock is taken over, and so is a live pid whose `startOf` differs. A live owner's lock is never taken over, even with an `owner` file an hour old. Another host's lock is never taken over. Release keeps a lock whose token changed. The async API acquires the lock once it is released.
- `store.test.ts`: two child processes each create 50 records, giving 100 unique aliases `L-1…L-100`. A deleted record's alias is not reused. A leftover `.tmp` is ignored. `create` with an existing uid is refused.
- `reader.test.ts`: one bad JSON file among three gives 2 records and 1 bad. `v: 2` is reported as newer, and `transact` refuses to write it. A uid that differs from its file name is bad.
- `owners.test.ts`: each row of the ownership table both ways (allowed, and refused with the file unchanged), including `ttt` setting `waits` on a record with `holder.todo: true` (refused) and `mirror` doing the same (allowed). Unknown fields in `local` and an `ext.foo` keep identical serialized text across a write by every writer.
- `blocks.test.ts`: each block alone and combined. A `for {user}` blocks other users and every session. A record held by a user, session or device is not claimable.
- `timeblock.test.ts`: the exhaustive walk and its four properties. A pair not in `TIME_BLOCK` is refused.
- `ids.test.ts`: a prefix equal to a remote key is refused by `init`, `setPrefix` and `setRemoteKeys`. Bare `3` resolves both ways. `local:MP-1` resolves. Closing a cross-source record is refused.
- `sweep.test.ts`: a local-only record ended 7 days + 1 ms ago is archived. A remote-bound one is removed. One at 7 days − 1 ms stays. An archived alias still resolves.
- `pure.test.ts`: the `./rules` entry, followed through its imports in `dist/`, reaches no `node:` module.

## 10. Changes to the shared-pool spec (applied by phase 2 and 4, not now)

- §1, "An item": storage moves from `<state dir>/pool/<key>/items/` to the store plus the sidecar; the item fields an agent sees are unchanged.
- §5, "Promotion": `promote` binds `remote` on the same record. There is no `promoted` end state: the uid and its `item:` waiters stay, and `ticket:<id>` reaches them as well. The ttt-* rows of the time-block table are records with `remote` bound.
- §5, the seam: T1 (`teamwork:started/handoff/closed`) and T3 (candidates) become store reads; T2, T4 and T5 remain.
- §6, "Ranking": a ticket's tier comes from `remote.cache.priority`, which is the proof; `local.priority` is never proof.

## 11. First publish

npm trusted publishing needs the package to exist. One-time steps for the boss (his npm account signs in with a security key in his browser), after the phase 1 repo is pushed with version `0.1.0`:

```bash
cd ~/projects/work-store && npm whoami && npm publish --access public --auth-type=web
npx -y npm@latest trust github @weihung1017/work-store --repo wayne930242/work-store --file publish.yml --allow-publish --allow-stage-publish --yes
```

The first publish may leave a harmless `0.0.0-stage` placeholder. The phase 1 worker creates the GitHub environment `npm-publish`, which maestro's workflow uses (`gh api -X PUT repos/wayne930242/work-store/environments/npm-publish`). Later releases follow maestro's `.github/workflows/publish.yml`: a `v*` tag runs a build job (typecheck, test, `npm pack`, an install test of the packed tarball, SHA256SUMS), then a publish job in environment `npm-publish` with `id-token: write`, which checks that the tag matches the version and that npm is 11.5.1 or newer, then runs `npm publish <tgz> --access public` with no token stored. sb and ttt pin exact versions, and ttt's existing `NPM_PUBLISH_KEY` release script is unaffected.

## 12. Questions for the boss

| # | Question | Recommendation | Context |
|---|---|---|---|
| B1 | May agents be offered and claim records that a person created through ttt? | **Yes for unassigned records (`open`, no `for`); never for records assigned to a person (`for {user}`) or in `backlog`.** | The store makes ttt's local board and the pool one list, which 「board 和 ttt 資料共用」 asks for. An assigned ttt record (GAM-2, assigned to weihung) is a person's reservation; offering it to his agents would act on his behalf without his say. |
| B2 | May a person cancel, through ttt, a record an agent session holds? | **Yes. sb tells the holder at once (`pool_dropped`), and the record ends `dropped`.** | Today only the poster, a tower or the boss may drop a pool item. Through ttt, a person is the boss or a teammate on this computer, and ttt cannot tell them apart. Refusing it would leave a person no local way to stop agent work except through sb. |

## Risks

- **Two config homes.** If `TTT_CONFIG_HOME` is set in a person's shell but not in the environment that starts the sb server, the two find different stores. `sb_doctor` and `ttt config paths` both print the store folder, and the README says to set it in the login environment.
- **A changed ttt key.** `realpathSync.native` can change the hash for a path a person typed in a different case, and submodule worktrees move to the superproject's folder. ttt 4 looks for the old personal folder when the new one is absent and moves `config.toon`/`local.toon` under the store lock once.
- **Version spread.** sb and ttt pin different releases of the package. Schema v1 only grows by optional fields, and unknown fields pass through. A `v: 2` record is reported, never written, by an older reader.

# The local work store: one record per piece of work, shared by sb's pool and ttt (2026-12-11)

Status: this spec matches work-store 0.2.1. §13 (12/12) amends it for phase 4 on sb and pi-team-work, with the boss's three decisions of 12/12 (§13.5). It incorporates review rounds 1–2 (RV-F001 to RV-F027), both rounds of the 0.2.0 code review, and the 0.2.1 review (RV-R001 to RV-R004). The offered reach (`local.reach`, §4, §6, §9 row 1b) was added on 12/11 for the [tower dispatch](2026-12-11-tower-dispatch.md) spec and ships in 0.2.1. It changes where the [shared pool](2026-12-11-shared-pool.md) keeps its items and how its `promote` works (§10); every other part of that spec stays.

## Boss words (binding)

> 12/11: 「請思考一輪，幫我得出這個狀態控制、記錄位置最佳解，local 可以的話確保 single truth，remote 用來作為交接以及團隊記帳」

> 12/11: 「board 和 ttt 資料共用的話我會很高興，只是資料要如何乾淨、api 不會太繁重，會是你需要做的設計」

Form decisions (12/11): **Q1** a new small package that both sb and ttt depend on, not code inside ttt. **Q2** the data lives in ttt's personal config folder, keyed by the main checkout. All worktrees share it, it sits outside the checkout, and submodule worktrees map to the superproject. **Q3** ttt ships the local-board change as a new major version with a migration command, and old ids stay as aliases. **Q4** a person may claim a local record with ttt (the holder is a user, with no session), and sb then stops offering it. B1, B2 (widened to device-held records) and the pull rule (§12) were decided on 12/11 as well.

Standing rules kept: pi-todo-ledger is the only writer of todos; sb never calls a tracker; nothing in an sb server hot path spawns a process or sleeps ([load gate](2026-12-05-load-gate.md)); allies see a main only as `<name> (done/total)`.

## 1. Layers

| Layer | Owner | Holds |
|---|---|---|
| **Work store** (the one local truth) | `@weihung1017/work-store` | One record per piece of work: what it is, its state, its holder, what it waits on and until when, its links, and the remote ticket it is bound to with a cache of that ticket's fields |
| sb sidecar | sb | Facts about this computer's processes: claim number, pid, lease, dead-since and reminders; pushes; declines and offers; priority proof; standing-run counters; claim files |
| Todo ledger | pi-todo-ledger | How a claimed piece of work is done: steps, checks and evidence |
| Remote | Linear, GitHub, GitLab, Trello through ttt | Handoffs, the team's view, assignment and closing |

ttt writes the remote only at handoff points (claim, handoff, close, create), and brings back closes, cancels and reopenings into the record. sb never reads ttt's files and ttt never reads sb's sidecar: they meet only in the store.

## 2. Package

- **Name and repo:** `@weihung1017/work-store`, at `github.com/wayne930242/work-store`, MIT.
- **Runtime:** TypeScript compiled to ESM `dist/` with `.d.ts`, zero runtime dependencies (only `node:` built-ins), `engines.node >=18`. The floor is the lower of ttt (`>=18.0.0`) and sb (`>=22.19.0`), so nothing above Node 18's API surface is used. Files are JSON, not TOON, because ttt's TOON codec is a dependency.
- **package.json:** `files: ["dist", "README.md", "LICENSE"]`, `prepack: npm run build` (a publish from a laptop builds first), `exports` for `.` and `./rules`, each with `types` and `import`.
- **Entry points:** `.` holds everything (the store, locks, location), and `./rules` holds the pure part (types, validation, ownership, blocks, ops, the time-block machine, id grammar) with no `node:` import, so sb's pure modules (`tests/pure-imports.test.ts`) can import it.
- **Sync and async:** the sync API is the implementation. Every call is a few small local file operations, so async in ttt is a call style, not a need. `openStoreAsync` wraps the same calls in Promises and differs in one place only: a busy lock is waited for with timers. Both take an explicit store folder and never read `process.cwd()`. Location helpers take `env`, `home` and `platform` as parameters, with process values as defaults.
- **Files on disk:** folders mode 0700, files mode 0600 (as sb's pool and ttt's personal folder).
- **Tests:** `node:test`, compiled with `tsc -p tsconfig.test.json` into `build/`, so the same suite runs on Node 18, 22 and 24 (CI matrix; the local anchor runs the installed Node). TypeScript 5.9 as a dev dependency.

```ts
// "." (with node:fs)
export function configHome(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, home?: string): string; // ttt's configHome, verbatim
export function projectRoot(folder: string): { root: string; git: boolean };   // §3, no process spawned
export function storeKey(root: string): string;                                // sha256(root) as 64 hex
export function storeDirFor(folder: string, o?: { env?: NodeJS.ProcessEnv; home?: string; platform?: NodeJS.Platform }): { root: string; key: string; dir: string };
export function procStart(pid: number): { kind: "ps-lstart-utc"; value: string } | undefined; // §5, the `ps` text; on Linux the locks do not use it
export function openStore(dir: string, o?: { waitMs?: number; host?: string }): Store;
export function openStoreAsync(dir: string, o?: { waitMs?: number; host?: string }): AsyncStore; // same methods, Promise results
interface Store {
  info(): StoreInfo | undefined;                                  // store.json plus counter.json's prefix
  init(o: { root: string; prefix?: string; next?: number; remoteKeys?: string[] }): StoreInfo; // merges into an existing store (§8)
  setPrefix(prefix: string, o?: { realias?: boolean }): StoreInfo; // under the store and counter locks; realias: every live and archived record not already on the new prefix gets <prefix>-n and its old alias moves to aliases (§5)
  setRemoteKeys(keys: string[]): StoreInfo;                       // ttt only
  setBinding(b: { source: Source; targets: string[] } | undefined): StoreInfo; // ttt only: the workspace's remote and its teams or repos
  setExt(ns: string, value: Record<string, unknown> | undefined): StoreInfo; // one namespace of store.json's ext, under the store lock (0.1.1)
  updateExt(ns: string, fn: (old: Record<string, unknown> | undefined) => Record<string, unknown> | undefined): StoreInfo; // read-modify-write of one namespace under the store lock; a store.json write inside fn throws
  list(o?: { archived?: boolean; reach?: boolean }): { records: WorkRecord[]; bad: Bad[] }; // 0.2.1: a record with local.reach is left out unless reach: true (§4)
  tombs(): ReadonlyMap<string, Tomb>;                             // swept records' final states (§5), cached by tombs.json's mtime
  linkStates(): (token: string) => LinkState | undefined;         // 0.2.1: linkStateFrom over every live record (offered ones included), the tombs and store.json's binding; link states only, never content
  get(ref: string, o?: { archived?: boolean; reach?: boolean }): WorkRecord | undefined; // uid, alias, old alias; 0.2.1: a record with local.reach is not found unless reach: true
  create(writer: Writer, input: NewRecord, o?: { before?: (uid: string) => void }): WorkRecord; // before runs under the new record's lock right before the link (sb's sidecar); it must not call the store for that uid; a throw writes no record and leaves an alias gap (§5 allows gaps)
  exclusive<T>(fn: () => T): T;                                    // holds the store lock (migrations, init); fn is synchronous (a promise or thenable result is refused, and the async store's type rejects it); the store's own calls nest inside; writes nothing itself; does not block other processes' create or transact
  transact(uid: string, writer: Writer, fn: (r: WorkRecord) => WorkRecord | undefined): WorkRecord | undefined;
  transactSteps(uid: string, writer: Writer, steps: readonly ((r: WorkRecord) => WorkRecord | Refusal)[]): WorkRecord | undefined; // §6, Ops
  sweep(now: number): { archived: string[]; removed: string[] };
}
// "./rules" (pure)
export type { WorkRecord, Holder, Writer, LinkState, Block, LifeState, TimeEvent, Tomb };
export function validate(raw: unknown): WorkRecord | { bad: string };
export function allowed(writer: Writer, before: WorkRecord, after: WorkRecord): ReadonlySet<FieldPath>;
export function blocks(r: WorkRecord, ctx: RuleCtx): Block[];
export function claimable(r: WorkRecord, ctx: RuleCtx): boolean;
export function linkStateFrom(records: readonly WorkRecord[], tombs: ReadonlyMap<string, Tomb>, binding?: { source: Source; targets: string[] }): (token: string) => LinkState | undefined; // binding filters ticket: (§7)
// Ops: each computes the next record, checks step(phase(before), event) and refuses an unlisted transition.
export function claimOp(r: WorkRecord, holder: Holder, ctx: RuleCtx, o?: { approvedBy?: string }): WorkRecord | Refusal;
export function releaseOp(r: WorkRecord, o: { now: number; why: string; outcome: "returned" | "done" | "dropped"; waits?: string[]; until?: string | null }): WorkRecord | Refusal;
export function untilOp(r: WorkRecord, until: string | null, now: number): WorkRecord | Refusal;
export function bindOp(r: WorkRecord, remote: Remote, info: StoreInfo, now: number): WorkRecord | Refusal;
export function shelveOp(r: WorkRecord, to: "backlog" | "open", now: number): WorkRecord | Refusal;
export function reopenOp(r: WorkRecord, now: number): WorkRecord | Refusal;
export function handOp(r: WorkRecord, holder: Holder, now: number): WorkRecord | Refusal; // row 22: same holder kind only; a user hand moves for {user} too
export function phase(r: WorkRecord, now: number): LifeState;
export const TIME_BLOCK: readonly Transition[]; export function step(s: LifeState, e: TimeEvent, f: TimeFacts): LifeState | Refusal;
export function parseLink(token: string): Link | undefined;
export function resolveBare(input: string, info: StoreInfo, aliases: ReadonlyMap<string, string>): BareRef; // alias → uid index from list()
export function refuseCrossSource(r: WorkRecord, info: StoreInfo, op: "close" | "handoff" | "bind"): Refusal | undefined;
```

The store lock is reentrant only inside `exclusive`. A migration uses the sync store's `exclusive` with an explicit `waitMs`; the async store cannot hold a lock across an `await`. `NewRecord` may carry `updated` (ISO), which a migration uses to keep the source's last change time; it defaults to now. A step refused in `transactSteps` throws `StepRefused` with `step` (counting from 1) and the op's refusal. An ownership failure there throws `OwnershipError`, and its message starts with `step n:`.

## 3. Where the store lives

```
<configHome>/projects/<key>/work/
  store.json            { v, root, key, remoteKeys, binding?: { source, targets }, ext }
  counter.json          { prefix, next }        the alias prefix and counter, read together
  records/<uid>.json    live records
  archive/<uid>.json    ended local-only records past 7 days
  tombs.json            { <uid>: { state, ended, swept, remote? } } of swept records, pruned (§5)
  locks/<uid>.lock/     one per record (and <uid>.lock.break/ while one is taken over);  locks/_counter.lock/, locks/_store.lock/
```

`configHome` is ttt's own function (`personal-paths.ts`): `TTT_CONFIG_HOME`, else `%APPDATA%\ttt` on Windows, else `$XDG_CONFIG_HOME/ttt`, else `~/.config/ttt`. `key = sha256(root)` as 64 hex digits, so the folder sits beside ttt's `config.toon` and `local.toon` for the same project. `storeDirFor` refuses a store folder inside `root` with ttt's message ("must be outside the checkout") **only when `root` is a git checkout** (`git: true`), as ttt does (`personal-paths.ts:104`). A non-git folder such as `$HOME` contains the config home and is allowed, the same as sb's pool keys a folder outside git by its own path.

**`projectRoot(folder)`, with no process spawned:**

1. `p = realpathSync.native(folder)`. A missing tail is resolved from its nearest existing parent, as sb's `physical` does. `.native` gives the case the disk has on APFS.
2. Walk up from `p` to the nearest `.git`. None found: `root = p`, `git: false`.
3. `.git` is a folder: `common = <dir>/.git`.
4. `.git` is a file `gitdir: <g>`: resolve `g`. If `g` is `…/worktrees/<name>`, it counts only when `<g>/gitdir` points back at this `.git`, which is the registration that `git worktree list` reads. Then `common = resolve(g, read(<g>/commondir))`. If `g` is `…/modules/…`, the folder is a submodule checkout: `common = g`. Any other pointer, including one straight at a full git folder (a `--separate-git-dir` main checkout, or a pointer at another repository's git folder): `root = <dir>`. This keeps ttt's refusal to share a store "merely because a checkout points at another .git" (`personal-paths.ts:28`).
5. `root` = the parent of the **first** path segment named `.git` in `common`. A main checkout `X/.git` gives `X`; a linked worktree gives its main checkout. A submodule `S/.git/modules/apps/v3`, any worktree of it (`S/.git/modules/apps/v3/worktrees/w`), and nested modules give the superproject `S` (Q2), with one exception: a submodule whose **main checkout** holds a `.ttt/` folder. Such a submodule is a separate ttt workspace with its own tracker (mosahill/frontend-client has its own Trello board). It keeps its own store and personal folder, and its main checkout is the root.

When `common` is a module folder (`S/.git/modules/<name>[/modules/<name>…]`), the module levels are walked from the outside in, and each level's checkout is found as follows:
- (a) `core.worktree`, read from `<gitdir>/config.worktree` first (git's `extensions.worktreeConfig`, as in mosahill) and then from `<gitdir>/config`;
- (b) else, for the innermost level reached from its own checkout (not from a linked worktree), the folder that holds `.git`;
- (c) else, the `path` that the enclosing checkout's `.gitmodules` gives the module's name (`[submodule "<name>"]`).

Then the levels are checked from the inside out, and the first checkout holding `.ttt/` is the root. A linked worktree of the submodule never uses its own folder: it maps to the submodule's main checkout, whether or not the worktree has `.ttt/` (mosahill's `.ttt` is gitignored, so its worktrees have none). A nested submodule without `.ttt/` gives the nearest enclosing submodule that has one, else `S`. If `common` has no `.git` segment (the registered worktrees of a bare repository or of a `--separate-git-dir` repository), `root = common` itself, the git folder, so those worktrees share one store; the back-pointer check of step 4 proved each is registered. A `--separate-git-dir` main checkout keys by itself (step 4), the one exception to Q2's "all worktrees share it". Neither layout exists on this computer, and ttt keys them by each checkout today; nothing is migrated for them.

**Agreement with today's keys** (checked on this computer, read only; the reviewer recomputed them): sb's pool key `sha256(project).slice(0, 16)` (`src/pool/store.ts` `poolKey`) is the first 16 digits of ttt's personal folder hash for the same main checkout. `f4af8db147af5b70` is moldplan-center, `c750b55c5cf6ad5f` is weihung-agent-root and `13a11bfff630589b` is skald, and `~/.config/ttt/projects/c750b55c5cf6ad5fd574…` exists. Both tools hash the main checkout path with sha256. They differ in three places, and both adopt `projectRoot`/`storeKey` to close them:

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
| `alias` | `<PREFIX>-<n>`, where `PREFIX` matches `[A-Z][A-Z0-9]{0,9}` and both come from `counter.json` (default prefix `L`), read under the counter lock. A create that read the old prefix before a `setPrefix` gets an old-prefix alias. Without realias that is the intended result. With realias, its second pass gives that record the new prefix (§5). `n` only grows. Unique in the store. **`PREFIX` may not equal any of `store.json.remoteKeys`** (case-insensitive): `init`, `setPrefix` and `setRemoteKeys` refuse it |
| `aliases` | Former ids (`GAM-1` after a re-prefix, a migrated id that collided, or a board key equal to the remote key) |
| times | ISO 8601 UTC strings. Pure functions take `now` in ms |
| `local.state` | `backlog` (never claimable), `open`, `claimed`, `done`, `dropped` |
| `local.holder` | Present exactly when `claimed`. One of `{kind:"session", session, name?, todo?}` (`todo: true` once sb sees the claim imported; the only record of that fact), `{kind:"user", user, name?}` (a ttt user id, Q4), or `{kind:"device", device, label}` (pushed to, or pulled by, a teammate's device: sb's `sending`/`sent` and the pull rule of §12) |
| `local.waits` | Link tokens (`car: train: ticket: release: todo: item:`, the grammar in the shared-pool spec's Links) |
| `local.reached` | Last known state per link (`open`, `landed`, `dropped`, `returned`), written by sb's resolver |
| `local.for` | `{session, until}` (sb's directed post) or `{user}` (a ttt assignee who has not started; no end) |
| `local.reach` | Optional, added in 0.2.1. The one value `"offered"`: the record is work offered to named sessions only, not to the board. Such a record is left out of `list()` unless the caller passes `reach: true`, `blocks` gives `reach` to every claimant but the sessions in `ctx.offered` (§6), it may be claimed only by the `pool` writer, and only for the session the claim's ctx names (§6, Ops), and `bindOp` refuses it. **It never sits with a `remote`, a `for {user}`, or a user holder.** The validator refuses that combination, so `create`, a `pool` write that sets it, and `bindOp` all refuse it. The reasons are the boss's earlier decisions: a bound record stays a ttt ticket, so its visibility does not change; and B1 offers a person's record to agents only while it is unassigned, while `for {user}` always blocks. Set by `pool` at create or on an open record, never removed. Its first user is sb's tower dispatch ([tower dispatch](2026-12-11-tower-dispatch.md) §8), where the boss decided on 12/11 that such work keeps today's reach: 「維持現在的範圍」 (towers, the offered session or its holder, the boss's GUI; not ttt's board) |
| `local.every`/`due` | A standing record: cadence in ms (5 min to 7 days) and next due |
| `local.priority` | `urgent`/`high`/`normal`/`low`. A hint: **never** proof of urgency (only `remote.cache.priority` or sb's sidecar proof counts) |
| `local.notes` | Comments and handoff lines; ttt's local comments migrate here |
| `local.log` | Transitions, the newest 20 kept |
| `local.ended` | When it became `done` or `dropped`; the sweep's clock. Present exactly when `done` or `dropped` (the validator refuses otherwise); `local.holder` likewise is present exactly when `claimed`. |
| `remote` | Optional. `source` is one of `linear`, `github`, `gitlab`, `trello`. `target` is the Linear team key, GitHub `owner/repo`, GitLab `host/path` or Trello board id. `id` is ttt's display id. `created` is the remote creation time (D6 ranking). `cache` holds remote-owned fields as last read; ttt 4.2 adds `mine` (§13.2) |
| `ext.<ns>` | One namespace per writer family (`sb`, `ttt`, …). Kept unchanged by every other writer |

**Clean data.** `ext.sb.task` keeps the ledger task's other fields (`graph`, `metadata.boundBranch`, `evidence`, …). sb strips `subject`, `description`, `anchor`, `points`, `metadata.priority`, `metadata.cwd` and `metadata.ticket` from it on write, because they live in `local.title/body/check/points/priority/cwd` and `remote`, so the same fact is never stored twice. The validator checks the types of known fields and returns the object it was given: **unknown fields at any level pass through**, unlike ttt's `validateIssue`, which rebuilds from a whitelist. The store writes `JSON.stringify` output only, so a parse and re-serialize round trip keeps every byte of a field it did not change.

**Ownership: one writer per field at a time.** `transact(uid, writer, fn)` hands `fn` a deep clone (`structuredClone`), so an in-place change cannot slip past the check, then compares before and after field by field. Any changed field outside `allowed(writer, before, after)` throws `OwnershipError` with the field names, and nothing is written. `allowed` is pure and reads only the two records (the op a change amounts to, such as a claim or a return, is read from `local.state`/`holder` before and after). Writers: `pool` (sb acting for a session or its server), `mirror` (sb copying the holder's todo), `watch` (sb's link resolver), `ttt` (a person through ttt), `sync` (ttt's remote sync, bind and handoff). `create` and `sweep` are the store's own.

| Field | Writer allowed, by the record's state before the write |
|---|---|
| `v, uid, alias, aliases, created, by` | The store only (create, migrate, re-prefix). A change by `fn` throws. `updated` is set by the store after the check |
| `local.title, body, check, points, priority, cwd` | open or backlog: `pool`, `ttt`. Held by a session or device: `pool`. Held by a user: `ttt`. Ended: nobody |
| `local.state, holder, ended` (claim, return, finish) | Claim of an open record: `pool` (session or device holder), `ttt` (user holder). Return or finish: the holder's side (`pool` for session and device, `ttt` for user) |
| `local.holder` (hand, row 22) | A held record handed to another holder of the same kind: the holder's side (`pool` or `mirror` for a session, `pool` for a device, `ttt` for a user). A change of kind is refused; release and claim instead |
| `local.state, ended` (done of an unheld record, row 18) | An open or backlog record ended `done` without a claim: `pool` (sb's `pool done`), and `ttt` on records with no remote binding (ttt's Done). `sync` ends a bound record when its remote closes |
| `local.state, holder, ended` (drop) | `pool` on any record not ended (sb checks poster, tower or boss first). `ttt` on open, backlog, user-held, **session-held** and **device-held** records (B2, widened 12/11). sb's minute look sees `dropped` on a record whose sidecar still names a claim or a push: for a session claim it sends that holder `pool_dropped`, and for a push it sends the device the Straw Link `cancel` (the take-back cancel of `src/pool/away.ts`) and tells the poster; then it removes the sidecar claim (§6, Order). The holder hears within a minute |
| `local.state` (shelve, reopen) | `ttt`: open ↔ backlog (a time-blocked open record too); done or dropped → open on a local-only record (reopen; `reopenOp` keeps a future `until`, landing on `*-blocked`, and removes the record's tomb so waiters stop counting it ended). `sync`: done or dropped when the bound remote closes or cancels (holder cleared), and open when it reopens |
| `local.waits, until` | open or backlog: `pool`, `ttt`. **Session-held: `mirror` only, from the claim on.** The claim file in `moves/` carries the waits as they were at the claim; `pool wait` on a session-held record answers with the `todo update` call after the import and is refused before it ("import the claim first"). The one exception is a return: `pool` may write them in the same write that clears the holder, carrying the holder's latest copy (`releaseOp`'s `waits`/`until`). User-held: `ttt`. Device-held: `pool` |
| `local.reached` | `watch` |
| `local.for` | `{session, until}`: `pool`. `{user}` (assign, unassign) on open or backlog records: `ttt`. On a user-held record, `ttt` may set `{user}` to the new holder only in the write that hands it (a reassign of an in-progress ticket) |
| `local.every, due, cars, trains`, `holder.todo` | `pool` |
| `local.notes` | Any writer, appending only |
| `local.log` | Any writer, appending; the store trims from the head to 20, and the check accepts a trimmed head |
| `remote` | `sync`. `bindOp` refuses a record that is already bound, and unbinding is refused |
| `ext.sb` | `pool`, `mirror`, `watch`. **`ext.ttt`**: `ttt`, `sync`. Any other namespace: never by these writers |
| `local.reach` (0.2.1) | `pool`, at create or on an open record; removed by nobody. **On a record that carries it, every `ttt` and `sync` write is refused**: the rows above do not apply to them, B2's drop included (the boss, 12/11: 「ttt 不能取消」), so a person cannot see, claim, assign, drop or bind it through ttt. To them it is absent: `transact` and `transactSteps` return `undefined` before calling the callback. No content is seen, `updated` is not touched, and no error confirms that the record exists. A claim of it is allowed to `pool` only, for the session the ctx names. A hand of it goes to a session only; sb checks the session's lineage |

## 5. Locks and writes

- **One lock per record**, `locks/<uid>.lock/`. As sb's `withItemLock` does it, a folder `…lock.<token>.new` holding `owner` = `{pid, token, host, start?: {kind, value}}` is renamed into place, so a lock appears whole or not at all. **One counter lock**, `locks/_counter.lock/`, is held only while `counter.json` is read and bumped (or re-prefixed). **One store lock**, `locks/_store.lock/`, guards `store.json` and migration. Order: store, then record, then counter, never the reverse. `create` takes the new uid's record lock, then the counter lock to read and bump the counter. Holding the record lock, it runs `before(uid)` if given, then writes the new record with `link`, refused when the uid exists. A crash or a throwing `before` after the bump leaves a gap in the aliases, never a duplicate. **The store lock** guards `store.json`, the tombs and migration only. It does not block other processes' `create` or `transact`. It is reentrant only inside `exclusive`, and a `store.json` write inside an `updateExt` callback throws.

**`setPrefix(p, {realias: true})`** runs in two passes, both under the store lock.
1. It lists the live and archived records that are not on `p`, takes each one's lock in a loop (store, record, then counter), and switches the prefix under the counter lock, giving each record `p-n`. Every record lock is released in reverse order in a `finally`. While this runs, every record is locked, so sb's `waitMs: 0` calls get `StoreBusy`, and its look skips records until the next minute.
2. It lists the records again, together with the uids of the record locks held at that moment (creates in flight). Under each record's own lock, it realiases any record still on an old prefix.

After pass 1 the counter mints only `p`, so no record keeps an old prefix. The counter lock and pass 2's locks wait at least 2 s whatever `waitMs` is, since an in-flight create releases them within milliseconds. If a realias still throws `StoreBusy` after the switch, running it again fixes the records left on the old prefix.
- **One start reading for every lock (`lockStart`, internal; 0.2.3, 2026-12-25).** On Linux it is `{kind: "linux-boot-tick", value: "<boot id>:<start tick>"}`, from `/proc/sys/kernel/random/boot_id` and field 22 of `/proc/<pid>/stat` (counted from the last `)`), which a wall-clock correction does not move. If either cannot be read there is no reading, never the `ps` text. On macOS it is `procStart`: `ps -o lstart= -p <pid>` with `LC_ALL=C TZ=UTC`, as `{kind: "ps-lstart-utc", value}`. On Windows it returns nothing. The exported `procStart` still gives the `ps` text on Linux, but no lock uses it there: `ps` works it out from a boot time that moves with the wall clock. Neither sb nor ttt passes its own: the store has no injection point. The process's **own** start is read once per process and cached, so an acquire spawns nothing after the first; another pid is read only on contention, never in `projectRoot` and never in a lock that is free. **With `waitMs: 0` (the sb server's look) another pid's start is never read:** a held lock whose pid lives is simply busy, the look skips that record and retries next minute, so the look spawns nothing beyond its own one reading.
- **Takeover only from a dead owner:** same `host`, and the pid is gone (`kill 0` other than EPERM), or both the owner's `start` and the current reading exist **with the same `kind`** and their values differ. A missing or different kind never counts: only a gone pid does. So on Linux a 0.2.x owner's `ps-lstart-utc` (0.2.2 and older) is never compared: a clock step changes that text for a live holder. The cost is that a crashed old holder's lock whose pid was reused stays held until that process ends or a person removes the folder. Never by age. A lock from another host, or with an unreadable `owner`, is never taken over: the call is refused with the lock's path.
- **One taker at a time.** A taker first makes `<uid>.lock.break/` (by the same rename, with its own `owner`), re-reads the lock's owner under it, and only then renames the dead lock aside and releases the break. A second taker that saw the same dead owner finds the break held, or re-reads a live owner after it, so it cannot move the first taker's new lock (the race in today's `withItemLock`, `store.ts:49–50`). A break folder is itself taken over only from a dead owner, and by the same check-after-move: the taker renames the dead break aside, reads the moved folder's `owner` token, and if it is not the dead owner's token it puts the folder back and retries. One crash and three concurrent takers can still put two takers inside one break: one renames a live break aside, and before it can put it back, a third makes a new one. So a taker checks, right before it moves the dead lock aside, that the break's `owner` token is still its own, and holds off (busy) when it is not. Within one acquire, another owner's start is read once per owner (pid and token), so a contended spin reads it once, not on every retry (RV-F003).
- **Waiting:** the sync API retries with **no sleep** until `waitMs` (default 0; sb passes 2000 where it does today and 0 in the server look), then throws `StoreBusy`. The async API sleeps 50 ms between tries, up to `waitMs` (default 10 000, ttt's current wait). It retries only a busy lock of its own store: a `StoreBusy` thrown inside a `transact` callback passes through, and the callback is not run again (RV-F004).
- **Atomic writes:** write `<file>.<pid>.<rand>.tmp`, then `rename` (update) or `link` (create), then remove the temp file. Readers skip `*.tmp`. Release removes the lock only while `owner.token` is still this call's.

**Tolerant reader.** `list()` never throws for one record. A file that fails JSON, fails `validate`, has a `uid` other than its file name, or has `v > 1` goes into `bad: [{file, reason}]`, and the rest come back. `transact` on such a file throws and never writes over it, so a newer writer's record survives an older reader. A missing store folder is an empty list. An I/O error on the folder itself (EACCES) throws.

**Sweep.** The sweep first reads the records without a lock and picks the `done`/`dropped` ones with `local.ended` 7 days old. Under the store lock it adds their tombs to the single `tombs.json` (`{state, ended, swept, remote?: {source, target, id}}` per uid), then, under each picked record's lock (re-checked there, skipped when busy at `waitMs: 0`), moves it to `archive/` when it has no `remote`, or removes it when it has one, since the remote holds its history. In the same pass it prunes a tomb once no live record waits on its `item:<uid>` or on its `ticket:<id>`, or once it was swept 90 days ago. When it picks a record whose uid already has a tomb with another `state` or `ended`, it rewrites the tomb from the record. It also prunes a tomb whose uid is a live record that has not ended. The removal at reopen can skip a tomb when the store lock is busy, and this pass repairs it. A `tombs.json` that fails to parse, or is not a map of tombs, is reported in `list().bad`. `tombs()` then returns an empty map, and the sweep moves nothing and writes no tombs until a person repairs the file, so the file is never overwritten as if it were empty. `linkStateFrom` reads the tombs, so an `item:` or `ticket:` wait reached before the sweep stays reached after it. `tombs()` reads `tombs.json` once and keeps it until its mtime changes, so a minute look costs one `stat`. sb's server calls `sweep` once an hour; ttt may call it at the start of a command. `get(alias, {archived:true})` finds archived records. The archive is not pruned in v1.

## 6. State rules (pure, in `./rules`)

`RuleCtx = { now, who?: { session?, user?, device? }, link(token) => LinkState | undefined, offered?: readonly string[] }`. `offered` (0.2.1) lists the sessions a record with `local.reach` is offered to; the pool writer fills it from its own facts (sb: the offered lineage from its sidecar offer, and the reserved id of an opener's claim), since the store keeps no offers. `linkStateFrom(records, tombs, binding?)` resolves `item:` links from the records and tombs (`done` → `landed`, `dropped` → `dropped`, else `open`). It resolves `ticket:` links from a record that is bound to that id and has ended (`done` → `landed`, `dropped` → `dropped`), or from a tomb bound to it, and otherwise from the waiter's `local.reached`. A bound record that has not ended falls back to `local.reached` too. With `binding` given, a `ticket:` matches only a remote whose source is `binding.source` and whose target is in `binding.targets` (§7). Callers that know the store's binding pass `info().binding`. Other link kinds resolve from `local.reached`, with unknown counting as `open`. sb never passes `who.user` (B1): an agent is not a person.

`linkStates()` on the store (0.2.1) builds `linkStateFrom` from every live record, offered ones included, plus the tombs and `store.json`'s binding. It answers only `open`, `landed` or `dropped` per token, never content. **ttt resolves links through `linkStates()`**, not through `linkStateFrom(list())`. A waiter on offered work therefore reads as claimable to every reader as soon as that work ends, although ttt's `list()` leaves the offered record out.

`blocks(r, ctx)` returns every reason, in this order:

| Block | When |
|---|---|
| `after` | An `item:` wait is not `landed` (sb's `after` and ttt's `blocked_by` both become these) |
| `link` | Any other wait is not `landed` |
| `time` | `until > now` (a past `until` blocks nothing) |
| `directed` | `for.session` and `now < for.until`, unless `who.session` is that session or `approvedBy` is given (a device or user `who` is otherwise blocked). Or `for.user`, unless `who.user` is that user: every session and device is blocked, **and `approvedBy` never lifts it** (B1) |
| `due` | `every` set and `due > now` |
| `reach` (0.2.1) | `local.reach` is set and `who.session` is not in `ctx.offered`. A `who.user` or `who.device` is always blocked, **and `approvedBy` never lifts it**, so `ttt claim next` and a device pull never take such a record |

`claimable(r, ctx)` = `state === "open"` and no blocks. A user-held, device-held or session-held record is not open, so neither sb's offer nor `ttt claim next` can take it (Q4), and a backlog record is never claimable (B1).

**Ops.** `claimOp`, `releaseOp`, `untilOp`, `bindOp`, `shelveOp`, `reopenOp` and `handOp` each compute the next record, then call `step(phase(before), event, facts)` and refuse when the transition is not in `TIME_BLOCK` or does not land on `phase(after)`. An op may also refuse a transition `step` allows, for a named reason that is not the phase: the blocks (`claimOp`), no binding or a cross-source binding (`bindOp`), an already bound record, or the wrong holder side. `claimOp` refuses with the blocks' text; on a record with `local.reach`, `claimOp` refuses (code `reach`) unless `holder.kind` is `session` and `holder.session` is `ctx.who.session`, and `handOp` refuses a new holder that is not a session; `approvedBy` (the poster's approval of a pull, §12) lifts only the `for.session` part of `directed`. Callers write through `transact`, so a record changes state only by a listed transition. A chain of ops goes through `transactSteps(uid, writer, steps)` under one record lock, for example unshelve then claim, claim then finish, reopen then claim, or return then shelve. Each step's op checks `step` itself. The store checks `allowed` and `validate` for every intermediate record, against the one before it, and writes only the last. A refused step writes nothing and names the step. One writer covers the whole chain, so a chain whose steps belong to different writers is refused (a local reopen is `ttt`'s; a session claim is `pool`'s). A chain may not end, before its last step, the claim of a holder on another writer's side (a B2 drop of a session-held or device-held record by `ttt`, for example). That drop is written on its own, so the minute look sees `dropped` and tells the holder (§6, Order). The refusal is `StepRefused` with code `holder`. sb's `todo-*` moves call `step` directly.

**The time-block lifecycle.** States (`LifeState`): `todo-blocked`, `todo-ready` (a session's todo, outside the store); `backlog`, `pool-blocked`, `pool-open`, `ttt-blocked`, `ttt-open`, `claimed`, `ended` (records). `phase(r, now)`: `done`/`dropped` → `ended`; `backlog` → `backlog`; a holder → `claimed` (whatever `until` says: the todo carries the block); else no `remote` → `pool-*` and a bound `remote` → `ttt-*`, `*-blocked` while `until > now` and `*-open` otherwise. Link blocks do not change the phase; they make an `*-open` record unclaimable.

`TIME_BLOCK`, every row (rows 1–8 are the shared-pool spec's, rows 2 and 3 with 2b added for projects without a binding; rows 9–22 are the transitions the store's own operations make):

| # | From | Event | To | Facts |
|---|---|---|---|---|
| 1 | todo-blocked | arrive | todo-ready | the time arrives; told once |
| 2 | todo-blocked | move | pool-blocked | `until` less than 24 h away. sb offers the move past 30 min (shared-pool Q1). Under 30 min, `step` allows the move only with the fact `byHand: true`, so sb's phase 2 passes `byHand` on a move a person or agent asked for. (Row 2b, without a binding, has no 30-minute check.) |
| 2b | todo-blocked | move | pool-blocked | any future `until` when `store.json` has no binding (a project without ttt, shared-pool D10) |
| 3 | todo-blocked | move | ttt-blocked | `until` 24 h or more away and a binding set: moved and bound in one step |
| 4 | pool-blocked | bind | ttt-blocked | the block outlasts 24 h, or any promotion |
| 5 | pool-blocked | arrive | pool-open | the poster is told once |
| 6 | ttt-blocked | arrive | ttt-open | |
| 7 | pool-open | claim | claimed | |
| 8 | ttt-open | claim | claimed | |
| 9 | todo-ready | move | pool-open | a plain `todo move` to the pool |
| 10 | claimed | return | pool-open, ttt-open, pool-blocked or ttt-blocked | by `remote` and by the carried `until` |
| 11 | pool-open, pool-blocked | park | pool-blocked | `untilOp` with any future time (`pool wait {until}`, a ttt edit); a blocked record re-parks to an earlier or later time |
| 12 | ttt-open, ttt-blocked | park | ttt-blocked | the same |
| 13 | pool-blocked, ttt-blocked, pool-open, ttt-open | unpark | pool-open, ttt-open (same family) | `untilOp` clears `until` or sets a past time; on an open record this clears a stale `until` |
| 14 | pool-open | bind | ttt-open | promotion by a D7 rule |
| 15 | claimed, backlog | bind | the same state | promotion while held, or of a backlog record |
| 16 | pool-open, ttt-open, pool-blocked, ttt-blocked | shelve | backlog | ttt only |
| 17 | backlog | unshelve | pool-open, ttt-open (or `*-blocked` with a future `until`) | ttt only |
| 18 | backlog, pool-*, ttt-*, claimed | end | ended | done or dropped. An unheld record is ended `done` by `pool`, and `ttt` on records with no remote binding (`releaseOp` with outcome `done`); `sync` ends a bound record |
| 19 | ended | reopen | pool-open, ttt-open (or `*-blocked` with a future `until`) | ttt on local-only records; `sync` when the bound remote reopens; the tomb, if any, is removed |
| 20 | claimed | park, unpark | claimed | `untilOp` on a held record by its holder's side (`mirror` for a session, `ttt` for a user, `pool` for a device); the todo or holder carries the block |
| 21 | backlog | park, unpark | backlog | `untilOp` on a backlog record (§4 lets `pool` and `ttt` write `until` there); the time applies once it is unshelved (row 17) |
| 22 | claimed | hand | claimed | `handOp`: the holder changes within its kind, written by the holder's side (§4) |

**The exhaustive test** builds real records over `local.state` × holder kind × `holder.todo` × `remote` (none, bound) × `until` offset (none, past, +10 min, +45 min, +23 h, +25 h) × waits (none, one open link) × `local.reach` (none, offered) × binding (none, set). The reach dimension skips the combinations the validator refuses: reach with a `remote`, or with a user holder (§4). On a reach record, the walk asserts that no person, device, or session outside `ctx.offered` can claim it, and that the `reach` block lifts for an offered session. For `releaseOp` with outcome `done` on an unheld open or backlog record, the writers that may write the result are `pool` and `ttt` when the record has no remote and no reach, and `pool` alone otherwise. It applies every op (`claimOp` as session, user and device; `releaseOp` with each outcome and each carried `until`; `untilOp` set and clear; `bindOp`; `shelveOp` both ways; `reopenOp`; `handOp` within the holder's kind and to another kind) and moves the clock past `until`. After each op it asserts: if `step(phase(before), event, facts)` refuses, the op refuses; if `step` allows, the op either lands on `step`'s answer or refuses with one of the named non-phase reasons above. For the clock it asserts `arrive` only from `*-blocked` (landing on `step`'s `*-open`), and that every other phase is unchanged when the clock moves. The `todo-*` rows are walked through `step` with their facts, including "no binding, `until` +25 h" (row 2b, not row 3) and "`until` +10 min, moved by hand" (row 2). For `releaseOp` with outcome `done` on an unheld open or backlog record, the writers that `allowed` lets write the result are exactly `pool` and `ttt` without a remote, and `pool` alone with one. Four properties hold on every record reached:

1. Nothing is both claimable and blocked: `claimable(r)` implies `blocks(r)` is empty and the phase is `pool-open` or `ttt-open`; a `*-blocked` record is never claimable.
2. Nothing is claimed twice: `claimOp` on any `claimed` record is refused.
3. Every block ends at its time unless the work ended: a `*-blocked` record with no other block becomes claimable once the clock passes `until`.
4. Each piece of work is in exactly one place: `location(phase)` is `todo` for `todo-*` and `claimed` (a held record counts as the holder's todo), `pool` for `pool-*` and an unbound backlog record, `ttt` for `ttt-*` and a bound backlog record, and none for `ended`. Every op changes the location only through a listed row.

**What stays in sb's sidecar**, `<state dir>/pool/<key16>/side/<uid>.json`, with the claim files (`moves/`) and move marks (`ingested/`) where they are today:

| Sidecar field | Why it is not in the store |
|---|---|
| `claim {n, uid, pid, lease, deadSince, reminded, opening}`, `claims` | Process and session liveness on this computer; only sb can judge them, and `n` fences stale todo copies. `imported` is gone: `holder.todo` is that fact |
| `away`, `from` (pushes and pulls) | Straw Link state; the record shows `holder.kind = "device"` only while the item is held there (`sending`/`sent`, or a pull). A pushed-in item gets its record only once its home confirms it |
| `declines`, `unplaceable`, offers (`_sent.json`) | Offer rounds to sb's mains |
| `priorityProof` | It must not be writable by a person or by a ttt record (`ttt create -p 1` is not proof) |
| `runs`, `returns`, `held` | Standing-run counters of sb's runner |
| `dropTold` | When sb told the holder (or the poster) of a drop made by someone else (B2). It is set before the notice goes, so a busy or repeated look never tells twice |
| `awayEnded` | The push of an item that was already `dropped` when the migration moved it (§8). It is kept as it was and never taken back: the look treats only `away` as a live push |

**Order between the record and the sidecar.** sb writes the sidecar inside `transact`'s callback, under the record's lock, before the store writes the record. The minute look runs its two repairs through `transact` with `waitMs: 0`, so it never sees the gap between the two writes of a claim in flight (that record is busy and skipped until next minute). Under the lock it tells the cases apart by the record's state. A sidecar claim or push on a `dropped` record is a drop by someone else (B2): the look sends `pool_dropped` to the session holder, or the Straw Link `cancel` to the device and a notice to the poster, and only then removes the sidecar entry. It marks `dropTold` before the notice, so a notice goes once. A push kept as `awayEnded` (a drop from before the migration, §8) is not a live push: it gets no cancel and no notice. Neither does a drop whose last history line is by the poster. A sidecar claim on an `open` record is a crash leftover (the sidecar was written and the record was not): it is removed. A session-held record with no sidecar claim (a hand-edited or partly restored folder) counts as an expired lease, and the look returns it with the existing lease notice.

## 7. Ids

- **Link tokens stay** `item:<uid>` and `ticket:<id>`. A record stores its ticket as `remote {source, target, id}`. `ticket:<id>` matches a record or tomb whose `remote.id` is `<id>`, whose source is `binding.source` and whose target is one of `binding.targets` (a ttt workspace may carry several teams, QA teams included: `project-settings.ts:89–97`). Until phase 4 binds them, sb also matches `ext.sb.ticket` (§8).
- **Bare ids** (`resolveBare`, which takes the alias index that `list()` yields): `item:`/`ticket:` are explicit. With `remoteKeys` set, `<KEY>-n` for a key in `remoteKeys` is remote and a bare number is `<first remote key>-n`. Without a remote, a bare number is `<PREFIX>-n`. `<PREFIX>-n` and anything in `aliases` is local. Local aliases match in any case (`l-3` is `L-3`), as remote keys already do (RV-F009). An old alias whose prefix collides with a remote key is reachable only as `local:<alias>` (ttt CLI only).
- **Cross-source refusals** (`refuseCrossSource`, pure, built and tested in phase 1 with `setBinding`): closing, handing off or binding a record whose `remote.source` differs from `binding.source` or whose `remote.target` is not in `binding.targets`, or binding with no binding set, is refused; `bindOp` also refuses a record that is already bound. sb's `ticketField` charset (`[A-Za-z0-9_#./-]`) is unchanged; `<source>:<id>` is rendered only where one token is needed.
- **ttt's machine output** gains `link` (`item:p_…` or `ticket:MP-1`), because `ref` is taken by `TicketRef` (`adapters/types.ts:116`). The envelope stays `v: 1` (an added field).

## 8. Migration

**sb's pool (phase 2).** Live today (read-only count, `~/.pi/agent/straw-boss/pool`): 49 items, of which 48 are in moldplan-center and 1 in weihung-agent-root. 13 are open, 25 claimed, 5 done and 6 dropped. 33 carry `for`, 3 `away`, 11 a ticket (none with `ticketSource`), 13 `last` and 1 `after`; none is standing, none is `sending`/`sent`, and none is unreadable. **All 3 items with `away` are `dropped`** (with `away.remote.state: "open"`). sb's server migrates once at start, per pool, under the store lock and each old item's lock:

| Item | Record |
|---|---|
| `id` | `uid` (unchanged); a new alias is minted |
| `task.subject/description/anchor/points/metadata.priority/metadata.cwd` | `local.title/body/check/points/priority/cwd`; the rest of `task` goes to `ext.sb.task` |
| `task.metadata.ticket` with `ticketSource` | `remote {source, target: the id's key, id}`. Without a source (all 11 today): `ext.sb.ticket`, which ttt binds on its first sync in phase 4. Until then sb's `Item` view rebuilds `task.metadata.ticket` from `remote.id ?? ext.sb.ticket`, and `ticket:` matching reads both |
| `state` `open`, `claimed`, `done`, `dropped` | the same state, whatever else the item carries |
| `state` `sending`/`sent` | `claimed`, `holder {kind:"device", device, label}` from `away`. These are the only items that get a device holder |
| `claim.by` of a claimed item | `holder {kind:"session"}`, with `todo: true` when `claim.imported` is set; a `script:` holder becomes `{kind:"session", session: "script:<label>"}` |
| `done`/`dropped` | `local.ended = last.at` only when `last.outcome` matches the item's state (`done` for done, `dropped` for dropped); otherwise the last `history` entry's time. A `last` from an earlier claim (for example a return before a later drop) never dates the end |
| `last` | `ext.sb.last` (keeps `sha` and `by`) |
| `for`, `every`/`due`, `after`, `posted` | `local.for`, `local.every`/`due`, `waits: item:…`, `by` and `created` |
| `history` | `local.log` |
| `claim` details, `claims`, `away`/`from` (on every item that has them; on the 3 dropped ones `away` becomes `awayEnded` with `dropTold` set, so the first look sends their device and poster nothing, as 0.161 did), `declines`, `unplaceable`, `priorityProof`, `runs`/`returns`/`held` | the sidecar |

Then sb renames `items/` to `items.migrated/`, which a later release removes, and **writes a regular file named `items`** that names the migration and the sb version that did it. A session still running the old code calls `mkdirSync(items, {recursive: true})` in `postItem`, `putItem` and `withItemLock` (`store.ts:32,40`), which now throws (EEXIST or ENOTDIR), so its `pool` call fails loudly with an error rather than writing to a folder nobody reads; its next `/reload` loads the new code. It also writes `migrated.json` with the count. A second run finds the marker and does nothing, and a uid that already exists is skipped. sb keeps `Item` as its in-memory view (record plus sidecar), so the modules that import `pool/store.ts` (poolwatch, poolbox, capops, jobrun, ownersources and others) stay unchanged.

**ttt's local boards (phase 3, ttt 4.0.0, Q3).** `ttt migrate --to-store` runs under the old board lock and the store lock. **New store:** `init` with `prefix` = the board's key (if that key equals the workspace's remote key, the prefix becomes `L` and the old ids go to `aliases`) and `next` = `next_number`. **Existing store** (sb's pool made it first): `init` merges: the prefix stays, `next = max(next, next_number)`, and each board id becomes the record's `aliases` entry under a newly minted alias; an id that collides with an existing alias also goes to `aliases` only. Each issue becomes a record:

| Issue | Record |
|---|---|
| `identifier` | `alias` (new store) or `aliases` (existing store) |
| state type backlog / unstarted / started / completed / canceled | `backlog` / `open` / `claimed` / `done` / `dropped`; the status name in `ext.ttt.status` |
| `assignee` of an unstarted issue | `for {user}` |
| `assignee` of a started issue | `holder {kind:"user", user}`; a started issue with no assignee gets `holder {kind:"user", user: creator}`, or the workspace's configured user when `creator` is missing (it is optional in ttt's types) |
| `assignee` of a completed or canceled issue | `ext.ttt.assignee` |
| `completed_at` / `canceled_at` | `local.ended`. The validator requires `ended` exactly when the state is `done` or `dropped`, so when a completed or canceled issue lacks it, the migration uses `updated_at`, then `created_at` |
| `created_at`, `updated_at`, `creator` | `created`, `updated`, `by.user` |
| `blocked_by` (`blocks` is its other side) | `waits: item:<uid>` |
| priority 1 / 2 / 3 / 4 / 0 | `urgent` / `high` / `normal` / `low` / `normal` |
| `estimate` | `points` |
| `comments` | `local.notes` (each keeps its `id`, author and time) |
| `related`, `parent`, `labels`, `cycle`, `started_at`, anything else | `ext.ttt` |

Board statuses and labels go to `store.json.ext.ttt`. `.ttt/local` is renamed `.ttt/local.migrated`. **Status display:** ttt shows `ext.ttt.status` only while that status's board type matches `local.state`; otherwise it shows the board's default status for the state, so an sb claim or return of a ttt-made record (B1) never leaves a stale "Todo" or "In Review" beside it. The known board is game-doc-template, with GAM-1 (Done, `completed_at` 2026-12-05T06:47Z, so it sweeps to the archive 7 days later, `ext.ttt.assignee: "weihung"`) and GAM-2 (Todo, assigned to weihung, so `for {user: "weihung"}`); its store is new, so its aliases stay `GAM-1` and `GAM-2` and the next one is `GAM-3`. ttt 4 refuses to run against an unmigrated `.ttt/local` and names the command.

**`cycle.toon`** stays as it is until phase 5.

## 9. Phases

| # | Slice | Depends on | Files | Red tests, then anchor |
|---|---|---|---|---|
| 1 | **The package alone**: location, schema and validator, ownership, locks, store, tolerant reader, sweep and tombs, rules and ops, the time-block machine, ids and binding, CI and publish workflows | none | new repo `~/projects/work-store`: `src/{index,rules,location,lock,procstart,store,schema,owners,blocks,ops,timeblock,ids}.ts`, `test/*.test.ts`, `scripts/test-package.mjs`, `.github/workflows/{ci,publish}.yml`, `README.md` | See below. Anchor: `cd ~/projects/work-store && npm run typecheck && npm test && npm run test:package` (`test:package` packs the tarball, installs it in a temp folder and imports `.` and `./rules` from it) |
| 1b | **work-store 0.2.1, offered reach** (after 0.2.0): `local.reach` in the schema and validator, the `list()` filter and its `reach: true` option, the ownership row (`pool` sets it; `ttt` and `sync` refused on such records), the `reach` block with `ctx.offered`, and `bindOp`'s refusal. The reason is A1 of the tower dispatch spec, 12/11: 「維持現在的範圍」 | 1 (0.2.0) | `~/projects/work-store` `src/{schema,store,owners,blocks,ops}.ts`, `test/{reader,store,owners,blocks,ids}.test.ts`, `README.md`, release notes | `reader.test.ts`: `local.reach: "other"` is bad. `store.test.ts`: `list()` leaves out a reach-offered record and `list({reach: true})` returns it. `owners.test.ts`: `pool` sets `local.reach` at create; `ttt` setting or removing it, and any `ttt` or `sync` write to a reach-offered record (title, `for {user}`, shelve, drop of an open or session-held one), are refused with the file unchanged. `blocks.test.ts`: a reach-offered record gives `reach` to a session not in `ctx.offered`, to every user and device, and to a device with `approvedBy`; it is claimable by a session in `ctx.offered`. `ids.test.ts`: `bindOp` refuses a reach-offered record. `reach.test.ts`: the validator refuses reach with a `remote`, a `for {user}`, or a user holder, and so do `create` and a `pool` write that sets it; `linkStates()` makes a plain waiter on offered work claimable to a ttt reader once that work ends `done`, before and after the sweep, on both stores; `ttt` and `sync` `transact` and `transactSteps` return `undefined` on a reach record without calling the callback, and leave the file byte-equal; `claimOp` of a reach record for a session other than `ctx.who.session` is refused, and `handOp` of one to a device is refused. Anchor: `cd ~/projects/work-store && npm run typecheck && npm test && npm run test:package` |
| 2 | **sb on the store**: `pool/store.ts` over the package, the sidecar and its repair, the migration with the `items` file, the `Item` view's ticket, `rule.ts` `claimable` delegating to `blocks`, the B2 notice, `TTT_CONFIG_HOME` dropped in `tests/isolation.ts` | 1 published (pinned at 0.2.1 or later, row 1b); before shared-pool S3 and S13, which build on it. Consumes `local.reach`: a dispatched item is created with it, `pool list` and the minute look call `list({reach: true})`, and `claim` passes `ctx.offered` from the sidecar offer (tower dispatch §8, D2) | `package.json` (exact pin), `src/pool/{store,side,migrate,rule}.ts`, `src/server/poolwatch.ts` (hourly sweep, sidecar repair, `pool_dropped` and the device `cancel` on a ttt drop), `src/pool/away.ts` and `src/link/pool.ts` (the take-back `cancel` sent for a dropped device-held record; the target, which today honors a cancel only before its confirm, `pool.ts:136`, also drops a confirmed item on it and tells its holder there with `pool_dropped`), `tests/isolation.ts`, docs and twins | `tests/poolstore-migrate.test.ts`: fixtures in the live shapes (a dropped item with `away` stays dropped, its push kept in the sidecar as `awayEnded` with `dropTold`, so the first look sends no cancel and no notice; a `sending` item becomes device-held; a done item whose `last.outcome` is done gets `local.ended = last.at` and `ext.sb.last`; a dropped item whose `last` records an earlier return takes the last history time; a done item without `last` takes the last history time; an unimported claim gets no `todo`; a ticket without a source goes to `ext.sb.ticket` and still matches `ticket:<id>`; `after` becomes `item:` waits; uids kept; a second run does nothing), and **the old `postItem` against a migrated pool throws**. `tests/poolwatch.test.ts`: a session-held record with no sidecar claim returns; a sidecar claim on an `open` record is removed; **a look run between a claim's sidecar write and its record write changes nothing** (the record is busy and skipped); **a ttt drop of a session-held record sends `pool_dropped` once, before the sidecar claim is removed**; a ttt drop of a device-held record sends the device `cancel` and tells the poster. `tests/link-pool.test.ts`: a `cancel` of a confirmed item drops it on the target and tells its holder. `tests/poolstore.test.ts` and `tests/poolrule.test.ts` green unchanged; a user-held record never offered or claimable; `ext.ttt` byte-equal after an sb claim and return; `tests/test-isolation.test.ts` (`TTT_CONFIG_HOME` unset). Anchor: `npm run test:one -- tests/poolstore-migrate.test.ts tests/poolstore.test.ts tests/poolrule.test.ts tests/poolwatch.test.ts tests/test-isolation.test.ts && npm run check:fast` |
| 3 | **ttt 4.0.0 local board on the store** (pins work-store 0.2.1 or later, so it honours `local.reach` from its first release): store-backed `local/store.ts`; `projectKey` via `projectRoot` (no spawn); a local board beside any remote source; `setBinding`/`setRemoteKeys` from the workspace; `claim next` uses `claimable`; assign, shelve, reopen and cancel through the ops; the status display rule; `link` in machine output; `ttt migrate --to-store` | 1 | ttt `scripts/lib/local/{store,types}.ts`, `scripts/lib/adapters/local-adapter.ts`, `scripts/lib/personal-paths.ts`, `scripts/lib/project-settings.ts`, the migrate command, `docs/machine-interface*.md`, `bundled-skills/managing-linear-tasks/local.md` | bun tests: the GAM fixture migrates with the mapping table (aliases, next 3, notes, `for {user}`, GAM-1's `ended` and `ext.ttt.assignee`); a board migrating into an existing store (prefix L, next 50) keeps L, next 50, and puts its ids in `aliases`; `ttt show GAM-1` after; `claim next` skips future `until`, a `directed` record, a session-held record, a `backlog` record and a reach-offered record (`local.reach`, row 1b); `ttt list` and the board do not show a reach-offered record, and `ttt cancel` of one is refused; after an sb claim of a "Todo" record, ttt shows the board's started status; prefix equal to the Linear key refused; unmigrated board refused with the command. Anchor: `bun test scripts/lib/local scripts/local-source.test.ts && npm run type` |
| 4 | **Handoff points write the store** (ttt's half shipped in ttt 4.1.0; the sb and pi-team-work half, with its amendments, is §13): `ttt claim/handoff/close/create` set `remote` (with `created`) and `local.state`; `ttt sync` binds or refreshes the records of the workspace's Todo tickets (assigned to the user or unassigned), binds `ext.sb.ticket` records, and ends or reopens records whose ticket closed or reopened; promotion becomes a bind; T1 and T3 become store reads, and T2, T4 and T5 remain | 2, 3 | ttt claim/done/sync/create commands; pi-team-work `src/actions/{start,handoff,close}.ts`; sb `src/pool/{tickets,rank,promote}.ts` (shared-pool S7–S9 on the store) | ttt: `close MP-1` sets the bound record `done` and `remote.cache.type completed`; a close of a record bound to another source is refused; sb: a todo waiting on `ticket:MP-1` is woken by the store change with no T1 event; a High ticket record outranks a normal item by the store alone; promote keeps the uid and its `item:` waiters. Anchors: each repo's own test file plus `npm run check:fast` (sb) and `npm run type` (ttt) |
| 5 (later) | `cycle.toon` folded into `remote.cache` with ttt's field groups | 4 | ttt `cycle-cache.ts` | Designed when it is due |

**Phase 1 red tests** (each fails before the code exists):

- `location.test.ts`: a main checkout gives `sha256(realpath.native(root))`, and its first 16 digits equal sb's `poolKey` formula. A linked worktree gives the main checkout. A worktree whose `gitdir` file does not point back gives itself. Without a `.ttt/` in any module checkout, a submodule checkout, a linked worktree of a submodule and a nested submodule give the superproject. A folder outside git gives itself with `git: false`. Two registered worktrees of a bare repository give the same root (the git folder). A `--separate-git-dir` main checkout, and a `.git` file pointing straight at another repository's git folder, each give the folder itself (ttt's refusal kept). A store folder inside a checkout is refused; `$HOME` (no `.git`, containing the config home) is allowed. The `TTT_CONFIG_HOME`/`XDG_CONFIG_HOME`/`APPDATA` table matches ttt's `configHome`. `location.ts` imports no `node:child_process`. A submodule with its own `.ttt/` is its own root. Its linked worktrees, which have no `.ttt/`, give that main checkout in the live mosahill shape: `extensions.worktreeConfig` with `core.worktree` in `config.worktree`. With no `core.worktree` at all, `.gitmodules` names the checkout. A nested submodule without `.ttt/` gives the enclosing one that has it; a nested submodule with its own `.ttt/` is its own root; a submodule without `.ttt/` still gives `S`.
- `lock.test.ts`: a held lock gives `StoreBusy` at `waitMs: 0` after one attempt. A dead owner's lock is taken over, and so is a live pid whose reading of the same kind differs (`linux-boot-tick` on Linux, for a pid reused in the same boot or after a reboot; `ps-lstart-utc` on macOS). On Linux a clock step takes neither a live holder's lock nor its `.break`, a `ps-lstart-utc` record of a live pid is never taken over, and an unreadable `/proc` makes no holder dead. **An owner file written with a different `start.kind` (or none) is never taken over while its pid lives.** A live owner's lock is never taken over, even with an `owner` file an hour old. Another host's lock is never taken over. With a hook between a taker's owner read and its rename, a second taker that read the same dead owner does not move the first taker's new lock; the same holds for two takers of a dead `.break` folder (the moved folder's token is checked and put back). At `waitMs: 0`, a lock held by a live pid is busy without any start-time reading of that pid (the reader is counted). Release keeps a lock whose token changed. The own start is read once per process (the reader is counted). The async API acquires the lock once it is released.
- `store.test.ts`: two child processes each create 50 records with `waitMs: 5000`, giving 100 unique aliases `L-1…L-100`. A deleted record's alias is not reused. A `create` racing a `setPrefix` gets one prefix or the other, never a mixed or reused alias. `init` on an existing store merges (`next = max`, the prefix kept). A leftover `.tmp` is ignored. `create` with an existing uid is refused. Files are 0600 and folders 0700.
- `reader.test.ts`: one bad JSON file among three gives 2 records and 1 bad. `v: 2` is reported as newer, and `transact` refuses to write it. A uid that differs from its file name is bad.
- `owners.test.ts`: each row of the ownership table both ways (allowed, and refused with the file unchanged), including `ttt` and `pool` setting `waits` on a session-held record (refused) and `mirror` doing the same (allowed); `pool` writing `waits` together with clearing the holder (allowed); `ttt` dropping a session-held record and a device-held one (both allowed: B2, widened 12/11; §4); `fn` changing `uid` or `created` in place (refused). A `log` trimmed from the head is accepted. Unknown fields in `local` and an `ext.foo` keep identical serialized text across a write by every writer. A hand within the kind by the holder's side (allowed) and by any other writer (refused); a ttt hand of a user-held record that moves `for {user}` to the new holder (allowed), and any other `for {user}` change on it (refused).
- `blocks.test.ts`: each block alone and combined. A `for {user}` blocks other users and every session and device. A `for {session}` blocks a device `who` unless `approvedBy` is given. **A `for {user}` blocks a device even with `approvedBy`.** A record held by a user, session or device is not claimable.
- `timeblock.test.ts`: the exhaustive walk over real records and ops with the assertion form above, and its four properties. A pair not in `TIME_BLOCK` is refused by `step`, and the op that would make it is refused. `untilOp` on a held record keeps it `claimed` (row 20); a time-blocked record shelves (row 16); a reopen with a future `until` lands on `*-blocked` (row 19). `untilOp` re-parks a `*-blocked` record to any future time, clears a stale `until` on a `*-open` record, and sets or clears a backlog record's `until` (rows 11–13, 21).
- `ids.test.ts`: a prefix equal to a remote key is refused by `init`, `setPrefix` and `setRemoteKeys`. Bare `3` resolves both ways. `local:MP-1` resolves through the alias index. `refuseCrossSource` refuses a close of a record bound to `github` under a `linear` binding, a record bound to a team not in `binding.targets`, and a bind with no binding, and allows a record bound to the binding's second target (a QA team); `bindOp` refuses an already bound record.
- `sweep.test.ts`: a local-only record ended 7 days + 1 ms ago is archived. A remote-bound one is removed. One at 7 days − 1 ms stays. An archived alias still resolves. **A record waiting on `item:<uid>` of a swept record, archived or removed, stays unblocked** (the tomb). A tomb nobody waits on is pruned, and so is one swept 90 days ago. A reopened archived record loses its tomb, and its waiters count it open again. `tombs()` re-reads `tombs.json` only after its mtime changes.
- `pure.test.ts`: the `./rules` entry, followed through its imports in `dist/`, reaches no `node:` module.

## 10. Changes to the shared-pool spec (applied by phase 2 and 4, not now)

- §1, "An item": storage moves from `<state dir>/pool/<key>/items/` to the store plus the sidecar; the item fields an agent sees are unchanged.
- §1, the time-block lifecycle: its table is `TIME_BLOCK` rows 1–8; row 2 also allows a hand move under 30 min, and rows 2b and 9–21 are added (2b: a project without ttt moves any time-blocked todo to the pool, so `boss_wrap` can pass). The walk runs over records (§6).
- §5, "Promotion": `promote` binds `remote` on the same record. There is no `promoted` end state: the uid and its `item:` waiters stay, and `ticket:<id>` reaches them as well. The ttt-* rows of the time-block table are records with `remote` bound. A record with `local.reach` is never promoted (`bindOp` refuses it, 0.2.1).
- §5, the seam: T1 (`teamwork:started/handoff/closed`) and T3 (candidates) become store reads; T2, T4 and T5 remain. §13.4 gives the amended payloads: T2 gains `cwd` and writes sb's ticket claim file, and T5 names the item's uid (`ttt create --item`).
- §6, "Ranking": a ticket's tier comes from `remote.cache.priority`, which is the proof; `local.priority` is never proof.
- §8, D1: the pull rule of §12 decides how a `dispatch` peer's claim is accepted.

## 11. First publish

npm trusted publishing needs the package to exist. The phase 1 worker creates the repository and its environment:

```bash
cd ~/projects/work-store && gh repo create wayne930242/work-store --public --description "Local work store shared by sb's pool and ttt" --source . --remote origin --push
gh api -X PUT repos/wayne930242/work-store/environments/npm-publish
```

Then the one-time steps for the boss (his npm account signs in with a security key in his browser), with `package.json` at `0.1.0`; `prepack` builds `dist/` first:

```bash
cd ~/projects/work-store && npm whoami && npm publish --access public --auth-type=web
npx -y npm@latest trust github @weihung1017/work-store --repo wayne930242/work-store --file publish.yml --allow-publish --allow-stage-publish --yes
```

The first publish may leave a harmless `0.0.0-stage` placeholder. Later releases follow maestro's `.github/workflows/publish.yml`: a `v*` tag runs a build job (typecheck, the Node 18/22/24 test matrix, `npm pack`, `test:package` on the packed tarball, SHA256SUMS), then a publish job in environment `npm-publish` with `id-token: write`, which checks that the tag matches the version and that npm is 11.5.1 or newer, then runs `npm publish <tgz> --access public` with no token stored. sb and ttt pin exact versions, and ttt's existing `NPM_PUBLISH_KEY` release script is unaffected.

## 12. Decided by the boss (12/11)

| # | Decision | How the spec applies it |
|---|---|---|
| B1 | Unassigned, non-backlog records that a person created through ttt are offered to agents and may be claimed by them; records assigned to a person (`for {user}`), and backlog records, never are. | `blocks` gives `directed` for `for {user}` against every session and device, and `claimable` requires `open`; sb never passes `who.user`. GAM-2 (assigned to weihung) is never offered. |
| B2 | A person may cancel, through ttt, a record an agent session holds; sb tells the holder. Widened 12/11: a person may also drop through ttt a record held by another device; sb sends that device the Straw Link cancel and tells the poster. | The ownership row for drop lets `ttt` drop a session-held or device-held record. sb's minute look, under the record lock (§6, Order), sends `pool_dropped` to the session holder named by the sidecar claim, or the take-back `cancel` of `src/pool/away.ts` to the device with a notice to the poster, once, then removes the sidecar entry. The holder hears within a minute. |
| Pull | A `dispatch` peer's `pool claim {item, device}` on an item directed at nobody that passes every home check is accepted automatically, and the poster is told afterwards. A directed item needs the poster's approval. | The home runs `claimOp(r, {kind:"device", device, label}, {now, who: {device}, link})` inside `transact` as `pool`, after its own checks (trust `dispatch`, `mayClaim`'s device rules, the sidecar's push state). With no `for`, a pull that passes `claimOp` (its time, link, `after` and `due` blocks still apply) is written at once, and the poster's notice follows: the boss's words were 「沒指定給誰的就自動同意」. With `for {session}`, `directed` refuses until the poster approves (the option he chose over this one said directed items still need the poster's approval), and the home then calls `claimOp` with `approvedBy: <poster session>`, which lifts only the `for.session` block. A `for {user}` record is never pulled, approval or not (B1). A record with `local.reach` (0.2.1) is never pulled either: `claimOp` with a device `who` gets `reach`, and `approvedBy` does not lift it (tower dispatch A1, 「維持現在的範圍」). |

## 13. Phase 4 on sb and pi-team-work (amendment, 12/12)

ttt 4.1.0 shipped the ttt half of row 4: its handoff points write the store. This section covers the sb and pi-team-work half. It amends §4 (`remote.cache.mine`), §6 (two cases of the minute look), §9 row 4 and §10, and the shared-pool spec's §5 seam, §6 Filtering and S7–S9. The boss decided its three open rows on 12/12 (13.5).

### 13.1 What the store gives sb from ttt 4.1.0

| ttt | The record | sb reads |
|---|---|---|
| `ttt sync` | A bound record for every Todo ticket that is the user's or unassigned (made `open`, or `backlog`). Every bound record is refreshed (`remote.cache`), ended when its ticket closed, and reopened when it is read open again. `ext.sb.ticket` records get bound | Ticket candidates (T3), their tier (`cache.priority`) and queue time (`remote.created`) |
| `ttt claim` | Bound (made or reopened), then `claimed` with `holder {kind: "user"}`. A record a session or device holds keeps its holder | That the claim at the source took (T1 `started`) |
| `ttt handoff --release` (forges only) | The user's claim goes back to `open` | T1 `handoff` with `release` |
| `ttt done`, `ttt order close`, `ttt cancel` | Ended `done` or `dropped` by `sync`, holder cleared; made if missing | T1 `closed`; `ticket:` links reached through `linkStates()` (so since phase 2) |
| `ttt create`, `ttt create --item <uid>` | A record for the new ticket, or the named record bound (uid kept) | Promotion done (T5) |

The record of a ticket the user claimed through ttt is held by the **user**, never by a session. `handOp` keeps the holder's kind and the writers differ (§4), so sb cannot turn it into a session claim, and does not try. Which session works on the ticket is a fact of this computer, kept in sb's ticket claim file (13.4).

### 13.2 Amendment A: work taken at the source

The store has no state for "taken at the source by someone". `sync` refreshes `remote.cache` but leaves `local.state` `open` when the ticket was started or reassigned outside ttt: a forge release that kept another assignee's label, a person who moved it in Linear, or this user's other device. The record then passes `claimable`. sb 0.163 would offer it, raise it to the tower as untargeted (`pool_waits`, once per 2 hours per record), list it, and let a plain `pool claim` take it with no claim at the source.

**`remote.cache.mine` (ttt 4.2.0).** The cache gains `mine: boolean`, written by ttt at every read. It is true when one of the user's identities is among the ticket's assignees, false when only others are assigned, and absent when nobody is. Only ttt knows the identities, and sb never reads ttt's files, so ttt makes the comparison. `refreshedRemote` replaces `mine` like the other read fields. The package needs no release, since unknown fields pass the validator (§4).

**`sourceFree(r)`** (pure, sb, `src/pool/bound.ts`). A bound record is free at the source when `cache.type` is `unstarted` and either `cache.assignee` is absent or `cache.mine === true`. Every other record is not free:
- `started`, or `completed` or `canceled` not yet ended by a sync;
- a `cache.type` that is missing or unknown;
- an assignee whose `mine` is false, or absent because ttt 4.1 wrote the cache.

The last case keeps the shared-pool T3 filter ("Todo, assigned to the user or unassigned") until a ttt 4.2 sync has read the ticket. A record that is not free is never a candidate, never offered and never raised to a tower, and `pool list` leaves it out unless `all: true`. The boss decided this scope on 12/12 (13.5, Q1): every ticket started or later counts as taken, whoever is assigned.

**Where bound records go.** A free bound record is a candidate only in a `pool claim` that ranks (13.4, T3), and only through T4. A plain `pool claim {item: <bound uid>}` goes through T4 the same way. When the session has no T4 responder, it is refused with a message naming `team_work start <id>` (shared-pool §5: "A pi-team-work without them leaves the pool working alone: no ttt candidates in a claim"). The minute look neither offers free bound records to idle mains nor raises them to towers (13.5, Q2).

### 13.3 Amendment B: a record the remote ended while sb holds a claim

`sync` ends a bound record when its ticket closes, even while an sb session or a device holds it (§4: holder cleared). The minute look already handles `dropped` (§6, Order). For `done` it does nothing, so three things go wrong:
- the sidecar claim stays for good;
- the holder keeps working;
- the holder's later todo completion finds no claim.

The look now handles every end that sb did not write itself. It runs under the record's lock with `waitMs: 0`:

| Record ended by | sb held it as | The look |
|---|---|---|
| `dropped` (ttt or `sync`) | Sidecar claim or push | Unchanged: `pool_dropped` to the session, or the device `cancel` and the poster told (B2) |
| `done` by `sync` | Sidecar claim of a session | Marks `dropTold` first. Tells the holder once with `pool_closed`: the ticket closed at the source and its claim is released, so it should finish or delete its copy. Then removes the sidecar claim. The notice is skipped when the holder's latest copy of the claim is already `completed` (`latestCopy`, as the lease reads it), because that holder closed the ticket itself |
| `done` by `sync` | Push to a device (`away`) | No `cancel` (13.5, Q3): the device may have finished the work, and its done report still comes home. The push moves to `awayEnded`, and the poster is told once |
| `done` or `dropped` | User holder, with an sb ticket claim file (13.4) | Removes the claim file and tells its session once with `pool_closed` or `pool_dropped`. No notice when the session's todo for the ticket is completed (the ticket index) |

`dropTold` keeps its name in the sidecar and now means "told of an end someone else made". An end whose last log line is by the poster still tells nobody. A session-held `done` that sb's own `finishItem` writes never reaches this path, because that write clears the claim itself.

### 13.4 The seam on the store

| # | Was (shared-pool §5) | Now |
|---|---|---|
| T1 | `teamwork:started/handoff/closed` events | **Store reads** in the minute look (13.1). pi-team-work emits nothing after `ttt claim`, `handoff` or `done`. Those ttt commands write the record, and sb sees the change within a minute |
| T2 | `teamwork:claiming {v, sessionId, ticket, out}` | **Kept**, with `cwd` added. sb's answer writes the **ticket claim file** `<state dir>/pool/<key16>/tickets/<FOLDED-ID>.json` = `{v: 1, ticket, session, at, uid?}` (`wx`). It refuses when another live session of this computer holds one (by lineage); the same session asking again passes. This file replaces `pool/_tickets/`. The look removes the file in three cases. First, when the bound record is not `claimed` 10 minutes after `at`, meaning the claim at the source failed. Second, when the record leaves `claimed` (13.3). Third, when the session has been dead longer than `DEAD_HOLD_MS`. In that case sb tells the project's tower once that the ticket stays In Progress at the source with no live session here (`team_work pickup` picks it up). sb never undoes a tracker write |
| T3 | `teamwork:candidates` reply slot | **Store read**. A candidate is a bound record that is `open`, passes `claimable` and `sourceFree`, is named by no ticket claim file here, and is carried by no open todo of a main here (the ticket index) |
| T4 | `teamwork:start {v, sessionId, cwd, ticket, out}` → `{ok, seed}` or `{ok: false, refusal}` | **Kept.** sb first writes the claim file, then runs the owner point query to `dispatch`-trusted devices (Q1=d, 5 s; a hit refuses), then emits T4. pi-team-work runs `start`, whose T2 passes for the same session. On `ok`, sb writes a claim move file from `seed` with no `metadata.pool`, so the one-call import works, and leaves the record as ttt wrote it. On a refusal, sb removes the claim file and takes the next candidate |
| T5 | `teamwork:create {v, cwd, title, description, priority, out}` | **`{v, cwd, item: <uid>, priority, out}`** → `{ticket}` or `{refusal}`. pi-team-work runs `ttt create --item <uid> --no-interactive -p <n> [-a <current user key>] --json`, and ttt takes the record's title and body as defaults. ttt binds the record as `sync`, so the uid and its `item:` waiters stay (§10). `priority` is the tier sb ranks the item at: 1 only when the pool proved it urgent (`urgentProven`), else 2, 3 or 4 from `local.priority`. `local.priority` alone never makes a ticket Urgent, because an Urgent ticket then counts as proof |

pi-team-work answers T4 and T5, and emits T2, only when `ttt capabilities` lists the features `work-store` and `create-item` (ttt 4.2.0). Its general version floor does not change, so team_work keeps working on an older ttt, and the pool then works alone. `handoff.ts` and `close.ts` do not change, since their ttt calls write the store.

Promotion (shared-pool §5) keeps its rules and D7–D10. On the store it binds `remote` on the same record and takes nothing off the board. `pool promote` is refused before T5 for a record that is bound, ended, or offered (`local.reach`), or whose store has no binding; in a store with no binding, only the poster gets the [D10 reminder](2026-12-11-shared-pool.md#8-decisions-for-the-boss-decided-1211), on the next project listing for personal posts. `ttt create --item` makes the same checks, and sb makes them first so no call is wasted. The holder's answer names the `todo update` call that sets `metadata.ticket`. Waiters are not re-pointed: `item:<uid>` still resolves, and `ticket:<id>` now resolves too.

### 13.5 Decided by the boss (12/12)

The boss chose the recommendation in all three rows.

| # | Question | Decision | Boss's words |
|---|---|---|---|
| Q1 | Which bound records count as "taken at the source" and are never offered to agents here? | **Every ticket started or later at the source, whoever is assigned**, plus a Todo ticket assigned to someone else, plus one whose `mine` is not yet known. This is shared-pool §6 Filtering as written ("left out when ttt shows it In Progress or later"). The narrower rule (started *and* assigned to another user) was not chosen: it would let agents here take a ticket that he, or another of his devices, started at the source | 「已開始的都算，加上指派給別人的待辦」 |
| Q2 | Does the minute look offer free bound ticket records to idle mains, and raise them to towers (`pool_waits`), as it does pool items? | **No.** They are candidates only when a main calls `pool claim`, ranked against pool items (shared-pool §6). Before the store, sb reached tickets only through T3 at a claim. Offering them would send every Todo ticket that is his or unassigned to idle mains, and send each untargeted one to the tower every 2 hours | 「不主動派，維持 main 來領時才挑」 |
| Q3 | When a ticket closes `done` at the source while its item is pushed to a teammate's device, does sb take the item back from that device? | **No cancel**: keep the push as `awayEnded` and tell the poster once. The device may be the one that finished the work, and its done report still comes home. B2 takes work back when a person drops it, not when a ticket closes | 「不收回，只通知發出的人一次」 |

### 13.6 Slices

Each sb slice starts with a red test and ships its docs: `docs/how-it-works.md` and its zh-TW twin line for line, the command reference and its twin, and release notes. Tests use `sw.ctx()`/`sw.server()` and `tests/fake-clock.ts`. The sb slices share `poolwatch.ts`, `rule.ts` and `tool.ts`, so they run in order, each in its own worktree off the previous slice's committed head. The ttt and pi-team-work slices run in parallel in their own repositories.

Until sb with P1 and P2 is released, weihung-basic-agent holds ttt at 4.0.0 (`5d28f72`, "hold team-toon-tack at 4.0.0 until sb keeps ticket records off pool offers"); 13.7 gives the reason. The pin moves to ttt 4.2 after that sb release.

| # | Repo | Slice | Depends on | Files | Red tests | Anchor |
|---|---|---|---|---|---|---|
| P1 | sb | **Bound records stay off the offer** (13.2). Adds `sourceFree`. The `Item` view carries the record's `remote` facts (`source.{type, mine, assignee, priority, created}`). The look neither offers nor raises a bound record (Q2). `pool claim` skips bound records when there is no T4 responder, and refuses one named by id with a message naming `team_work start <id>`. `pool list` hides records that are not free unless `all` | none | new `src/pool/bound.ts` (pure, added to `tests/pure-imports.test.ts`), `src/pool/side.ts` (`itemOf`), `src/pool/rule.ts`, `src/pool/list.ts`, `src/pool/tool.ts`, `src/server/poolwatch.ts` | new `tests/pool-bound.test.ts`. The `sourceFree` table: unstarted and unassigned is free; unstarted with `mine: true` is free; an assignee with `mine` false or absent is not; started is not (by Q1); missing `cache.type` is not; completed and not yet ended is not. A look over a pool holding one free bound record and one plain item offers only the item and sends no `pool_waits` for the record. `pool claim` with no item takes the plain item. `pool claim {item: <bound>}` is refused naming `team_work start MP-1`. `pool list` leaves out a started record and shows it with `all: true` | `npm run test:one -- tests/pool-bound.test.ts tests/poolwatch.test.ts tests/poolrule.test.ts tests/pool-tool.test.ts && npm run check:fast` |
| P2 | sb | **Ends made by the remote** (13.3): `done` by `sync` on a session-held record, and the device row as Q3 decided | P1 committed | `src/server/poolwatch.ts` (`dropped` grows into `ended`), `src/pool/rule.ts` (`closedText`, `pool_closed`), `src/pool/side.ts` (the doc comment of `dropTold`) | `tests/poolwatch.test.ts`. A session-held bound record ended `done` by a `sync` write gets `pool_closed` once, then its sidecar claim is removed. A holder whose latest copy is `completed` gets no notice, and its claim is still removed. A record that is busy at the look stays unchanged until the next look. A second look sends nothing. A `sync` drop still sends `pool_dropped` (regression). A device-held record ended `done` gets no `cancel`, keeps the push as `awayEnded`, and its poster is told once (Q3) | `npm run test:one -- tests/poolwatch.test.ts tests/poolstore.test.ts && npm run check:fast` |
| P3 | ttt | **ttt 4.2.0**: `remote.cache.mine`, and the features `work-store` and `create-item` in `ttt capabilities` | none (parallel to P1) | `scripts/lib/bound/facts.ts` (`TicketFacts.mine`, `cacheOf`, `refreshedRemote`), each adapter's facts, `scripts/capabilities.ts`, `CHANGELOG.md`, `docs/machine-interface*.md` | `scripts/lib/bound/facts.test.ts`: `mine` is true when the user is among several assignees, false when only others are, and absent when the ticket is unassigned; a refresh drops a stale `mine`. `scripts/capabilities.test.ts` lists both features | `bun test scripts/lib/bound scripts/capabilities.test.ts && npm run type` |
| P4 | pi-team-work | **0.7.0, the seam**. `start` emits T2 (with `cwd`) before `ttt claim` and stops on `out.refuse`. Adds the T4 and T5 responders. All of it is gated on ttt's `work-store` and `create-item` features | P3 published (for the feature names) | `src/actions/start.ts`, new `src/seam.ts`, `src/index.ts`, `src/ttt.ts` (feature constants), `README.md`, `CHANGELOG.md`, new `tests/seam.test.ts` | `tests/seam.test.ts`, with a fake `Ttt` and a fake event bus. A T2 answer `{refuse}` stops `start` before `ttt claim` runs, and gives the reason. T4 answers `{ok: true, seed}` from `start`, and `{ok: false, refusal}` on exit 8. T5 runs `ttt create --item p_… --no-interactive -p 2 --json`, then answers `{ticket}` from the envelope, or `{refusal}` on exit 3. With a ttt that lacks either feature, no T2 is emitted, and T4 and T5 answer with a refusal naming the ttt version | `npm run check && node --test --test-force-exit tests/seam.test.ts tests/actions.test.ts` |
| P5 | sb | **Ticket claim files** (shared-pool S7 on the store): the T2 responder, the file's life in the look (13.4), and the owner op reading the files | P2 committed; P4's payloads as in 13.4 (the tests emit them) | new `src/pool/tickets.ts`, new `src/pool/teamwork.ts` (the session's listener), `src/server/poolwatch.ts`, `src/ownersources.ts`, the extension's registration | new `tests/pool-tickets.test.ts`. Two sessions answer T2 for one ticket, and the second is refused with a message naming the first; the same session passes again. A record the test writes as ttt's `claim` keeps the file. A `sync` end removes it and wakes a todo waiting on `ticket:MP-1` with no T1 event. A `ttt` return (`handoff --release`) removes it. A record still not claimed after 10 min has its file removed. A holder dead for over 30 min has its file removed, and the tower is told once. The owner op lists the file's session | `npm run test:one -- tests/pool-tickets.test.ts tests/poolwatch.test.ts && npm run check:fast`, plus the owner op's test files |
| P6 | sb | **One claim across both sources** (S8 on the store). `rank.ts` ranks pool items and T3's store read together. A bound winner is claimed through the claim file, the point query and T4, then a move file from the seed | P5 committed | new `src/pool/rank.ts` (pure), `src/pool/tool.ts`, `tests/tools-budget.test.ts` if the description grows | new `tests/pool-rank.test.ts`. A High ticket record (`cache.priority` 2) outranks a normal item. At equal tier, the aged queue time decides across sources (`remote.created` against `posted.at`). An In Progress ticket, and one named by a claim file, are never candidates. A claim that a ticket wins, with a fake T4, answers the import call in one call and leaves the record byte-equal. A T4 refusal removes the file and takes the next candidate. A point-query hit refuses before T4. An urgent `local.priority` with no proof ranks as normal | `npm run test:one -- tests/pool-rank.test.ts tests/pool-tool.test.ts tests/tools-budget.test.ts && npm run check:fast` |
| P7 | sb | **Promotion** (S9 on the store): the rules and the notice, `pool promote` through T5, and the D10 notice | P6 committed | new `src/pool/promote.ts`, `src/server/poolwatch.ts`, `src/pool/tool.ts`, `tests/tools-budget.test.ts` | new `tests/pool-promote.test.ts`. An item claimed for 24 h fires the notice once; a standing item never does, nor does a `local.reach` one. With no store binding, the poster gets the D10 notice once. A promote whose fake T5 binds the record as `sync` keeps the uid; an `item:` waiter still resolves, and a `ticket:` waiter resolves once the record ends. Promoting a bound or ended record is refused before T5. `priority` is 1 only for a proven urgent item | `npm run test:one -- tests/pool-promote.test.ts tests/tools-budget.test.ts && npm run check:fast` |

At the join, after P7, run `npm run check` and `npm test` in sb. Then run a live check in scratch workspaces of the default Herdr, with ttt 4.2 and pi-team-work 0.7 installed against a scratch config home (`TTT_CONFIG_HOME`). It passes when:
- `ttt sync` makes records;
- no main is offered one and no tower hears of one (Q2);
- `pool claim` takes a ticket through T4;
- `team_work close` ends it;
- a waiter on `ticket:<id>` is woken.

### 13.7 Rollout

- **Do not install ttt 4.1.0 or later on a computer whose sb lacks P1.** The first `ttt sync` writes the binding and makes a record for every Todo ticket that is the user's or unassigned. sb 0.163 offers those records, raises each one to the tower every 2 hours, and lets `pool claim` take one with no claim at the source. Install in this order: sb with P1 (and P2), then ttt 4.2, then pi-team-work 0.7.
- sb with P1 needs no newer ttt. While there are no bound records, nothing changes. A cache that ttt 4.1 wrote has no `mine`, so assigned tickets are excluded until the next ttt 4.2 sync, which is the safe side.

## Risks

- **Two config homes.** If `TTT_CONFIG_HOME` is set in a person's shell but not in the environment that starts the sb server, the two find different stores. `sb_doctor` and `ttt config paths` both print the store folder, and the README says to set it in the login environment.
- **A changed ttt key.** `realpathSync.native` can change the hash for a path a person typed in a different case, and submodule worktrees move to the superproject's folder. ttt 4 looks for the old personal folder when the new one is absent and moves `config.toon`/`local.toon` under the store lock once.
- **Version spread.** sb and ttt pin different releases of the package. Schema v1 only grows by optional fields, and unknown fields pass through. A `v: 2` record is reported, never written, by an older reader.
- **Windows locks.** `procStart` returns nothing there, so a lock is taken over only when its pid is gone; a reused pid holds a dead owner's lock until a person removes it (the refusal names the path).

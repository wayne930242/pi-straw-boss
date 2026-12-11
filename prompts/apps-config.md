# Apps configuration

The project's managed apps live in `.straw-boss/apps.json` at the root of the repository's main checkout, or in `.claude/straw-boss/apps.json` there when the first is absent; Straw Boss reads that file from every worktree of the repository, never a worktree's own copy (a linked worktree of a submodule reads its project's), so edit and commit it in the main checkout. Without either file, a repository holding one codebase is its own single app; with several plausible apps, ask which one the request targets.

```json
{"apps": [{"name": "api", "dir": "apps/api", "match": ["backend", "rest api"]}]}
```
<!-- integration -->
With a merge train:

```json
{"integration": {"skill": "integrate", "maxCars": 4, "maxWaitMin": 60},
 "apps": [{"name": "api", "dir": "apps/api", "match": ["backend", "rest api"], "integration": {"base": "develop", "stages": ["merge", "deploy"], "accept": ["e2e"], "targets": {"test-env": "auto"}}}]}
```
<!-- /integration -->

| Field | Meaning |
|---|---|
| `name`, `dir`, `match` | Required: the app's name, its checkout relative to the git root, and phrases that name it in a request. |
| `redirectTo`, `note` | A retired app: route new work to the named app and tell the user the `note`. |
| `forbidDirectCommit` | `true`: changes reach the base branch only through a worktree branch and MR. |
| `gitWorkflowSkill` | The app's own skill for commit, MR, and release steps; the worker follows it. |
| `localFiles` | Gitignored files a new worktree needs, each with `path` relative to `dir`; copy them before launch. A `sensitive: true` file is copied only under the user's authorization, and an entry without `optional: true` that is missing blocks the launch. |
| `crossAppSkills` | `withApp` and `skill`: an existing skill that handles this app depending on `withApp`; name it in the brief. |
<!-- integration -->| `integration` (top level) | The project's merge train defaults: `skill` is the name of the project skill that holds the concrete checks (a name, as `gitWorkflowSkill` is), `minCars` (1-32, default 4) is the guaranteed floor; `budget` (positive whole points) and `maxHeavy` (nonnegative, default 1) limit additions. `maxCars` caps cars (default 32 with budget, 4 otherwise); `maxWaitMin` defaults to 60, zero departs when the lane is free. Each app may override these fields; `budget: null` opts out of an inherited budget. `integration.maxTrains` (top level, default 3) is how many trains the project runs at once. `integration.project` (top level) is the project's name, as its integrator carries it (`integ <project>`) and its ledger folder is named; default the repository's folder name. |<!-- /integration -->
<!-- integration -->| `integration` (per app) | `base` is the integration branch; `skill` overrides the project's; `integration.accept` lists the acceptance kinds a car must show evidence of (such as e2e or uat; default none): its coordinator runs them on its branch before the slip, with the boss's nod, and the train accepts nothing; `stages` lists, in order, what a train carries: `merge` (the default, always first), then optionally `deploy` (a stage list that names uat is a configuration error); `targets` maps a deploy target to `auto` (every train deploys there with no per-car authorization: the boss's standing word, so only the boss sets it: a main adds or widens an `auto` entry only with the boss's words for it quoted in the commit message) or `strict` (only cars whose slip `auth` names it; the default for an unlisted target). A target may be an object instead, `{"mode": "auto", "version": {"url": "https://.../meta", "path": "meta.version"}}`: `mode` is the word, and `version` says where the target reports the version it runs (a JSON answer and the dotted path of its value), which a car's `needs: <app>@<semver>` is checked against; a car that needs an app with no such auto target is refused. In `needs: api@1.2.3`, `api` is the app's `name` in `apps.json`, not a directory or target. For a command source use `{"argv":["scripts/deploy-info","test-env","--json"],"env":{"OUTPUT_FORMAT":"json"},"path":"meta.version","timeoutSec":30}` instead of the URL source. The command from the project's apps.json runs with the integrator's rights from the checkout root, without a shell; optional `env` entries override inherited variables. Use exactly one of `argv` or `url`. Both accept `timeoutSec` (integer 1-60, default 10). Only an app with this field takes the merge train; for an app without it, the main merges after its own checks. |<!-- /integration -->
<!-- integration -->| `integration.overlap`, `integration.recutIgnore` (per app only) | Stacked trains: `overlap: 1` lets the next train assemble and gate on the head of the train still merging, and re-cut onto the base once that one has merged; `0` (the default) keeps one train after another. `recutIgnore` (up to 16 entries, only with `overlap: 1`) lists the paths, or `path#key` for one top-level key of a JSON file, a re-cut may change while the gates still stand, such as `["CHANGELOG.md", "package.json#version"]` for a release commit the base gains after each merge. Keep `overlap: 0` for an app whose merge squashes or rebases: its re-cut can never keep the stacked head. They become authority keys once `sb config` classifies keys by who may change them; until then a change gives its reason in the commit message. |<!-- /integration -->

<!-- integration -->
## Merge train

The procedure is the `integrating` and `deploying` skills (the merge-train contract), which Straw Boss binds in the Seam bindings of the main prompt; this file holds only the `apps.json` fields. The project's skill (`integration.skill`) holds every concrete check, found by the headings of `integrating`'s Project skill contract (`## Light checks` to `## Load`), exactly as written; Straw Boss reads no other part of it. When a required one is missing (`integrating` says which), the integrator does not depart and calls the tower with `why=blocked`.

A computer can turn the merge train off with `STRAW_BOSS_INTEGRATION=off` in the environment, or `"integration": "off"` in `config.json` of the state folder (the variable wins). Every field above is then ignored, and this file is served without it.
<!-- /integration -->

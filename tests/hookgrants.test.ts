import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { addGrant, attendedOf, bossHooks, grantFor, hookGuard, HOOK_GRANTS_FILE, readGrants, revokeGrant } from "../src/hookgrants.ts";
import { hookSkipsOf, repoOf } from "../src/hookskip.ts";

// A6 (the boss's decision, 2026-12-06): on an unattended box sb refuses an agent's git commit, push or merge that skips hooks (`--no-verify`, `commit -n`, `-c core.hooksPath=…`) unless the boss granted that
// repository with `/boss hooks grant <repo|.> <hours> <reason>` at the box's pi terminal; an attended computer is unchanged. The repository is its git common dir, read from `.git` files.

const NOW = 1_764_633_600_000, HOUR = 3_600_000;
let root = "", repo = "", tree = "", other = "", state = "";
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "psb-hooks-")));
	repo = join(root, "app");
	mkdirSync(join(repo, ".git", "worktrees", "fix"), { recursive: true });
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, ".git", "worktrees", "fix", "commondir"), "../..\n");
	tree = join(root, "wt", "fix");
	mkdirSync(join(tree, "deep"), { recursive: true });
	writeFileSync(join(tree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "fix")}\n`);
	other = join(root, "other");
	mkdirSync(join(other, ".git"), { recursive: true });
	state = join(root, "state");
	mkdirSync(state);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the git calls that skip hooks: --no-verify (and an unambiguous start of it), commit -n in a short cluster, -c core.hooksPath=; never push -n or merge -n", () => {
	const how = (cmd: string) => hookSkipsOf(cmd, repo).map((h) => `${h.sub}:${h.how}`);
	assert.deepEqual(how("git commit --no-verify -m wip"), ["commit:--no-verify"]);
	assert.deepEqual(how("git commit -nm wip"), ["commit:-n"]);
	assert.deepEqual(how("git commit -an -m wip"), ["commit:-n"]);
	assert.deepEqual(how("git commit -mn"), [], "-m takes n as its message");
	assert.deepEqual(how("git commit -m 'no -n here'"), []);
	assert.deepEqual(how("git push --no-veri origin x"), ["push:--no-verify"]);
	assert.deepEqual(how("git push --no-ve origin x"), [], "--no-ve could be --no-verbose");
	assert.deepEqual(how("git push -n origin x"), [], "push -n is a dry run");
	assert.deepEqual(how("git merge -n main"), [], "merge -n is --no-stat");
	assert.deepEqual(how("git merge --no-verify main"), ["merge:--no-verify"]);
	assert.deepEqual(how("git -c core.hooksPath=/dev/null commit -m x"), ["commit:core.hooksPath"]);
	assert.deepEqual(how("git -c CORE.HOOKSPATH=x push"), ["push:core.hooksPath"]);
	assert.deepEqual(how("git --config-env=core.hooksPath=H merge x"), ["merge:core.hooksPath"]);
	assert.deepEqual(how("git -c core.hooksPath=x status"), [], "only commit, push and merge");
	assert.deepEqual(how("git log --no-verify"), []);
	assert.deepEqual(how("git commit -m x -- --no-verify"), [], "a pathspec after --");
	assert.deepEqual(how("echo git commit --no-verify"), []);
	assert.deepEqual(how("npm test && HUSKY=0 env FOO=1 git commit --no-verify"), ["commit:--no-verify"], "wrappers and assignments are dropped");
	assert.deepEqual(how("bash -lc 'git push --no-verify'"), ["push:--no-verify"], "a shell's -c script is read again");
	assert.deepEqual(how("git add . ; git commit -n -m x | cat"), ["commit:-n"]);
});

test("review R-F001, R-F005: a heredoc's body is text, not a command, and the value after commit's -m, -F, -C, -c (and merge's -m) is a value", () => {
	const how = (cmd: string) => hookSkipsOf(cmd, repo).map((h) => `${h.sub}:${h.how}`);
	assert.deepEqual(how("git commit -F - <<'EOF'\nfix: the parser\n\ngit commit --no-verify was a bad idea\nEOF"), []);
	assert.deepEqual(how("cat > notes.md <<EOF\ngit push --no-verify\nEOF\ngit add notes.md"), []);
	assert.deepEqual(how('cat <<"END" > a; cat <<-EOF > b\ngit commit -n\nEND\n\tgit push --no-verify\n\tEOF\ngit merge --no-verify x'), ["merge:--no-verify"], "two heredocs on one line end in order; the command after them is read");
	assert.deepEqual(how("cat <<< 'x' && git push --no-verify"), ["push:--no-verify"], "a here-string has no body");
	assert.deepEqual(how("git commit -m --no-verify"), []);
	assert.deepEqual(how("git commit -m -n"), []);
	assert.deepEqual(how("git commit -am --no-verify"), [], "a cluster that ends in m takes the next word");
	assert.deepEqual(how("git commit --message --no-verify"), []);
	assert.deepEqual(how("git commit -C HEAD -n"), ["commit:-n"]);
	assert.deepEqual(how("git merge -m --no-verify topic"), []);
	assert.deepEqual(how("git commit -m x --no-verify"), ["commit:--no-verify"]);
});

test("review R-F002: git config setting core.hooksPath, GIT_CONFIG_* naming it, HUSKY=0, and xargs are caught; cherry-pick, rebase and am are not", () => {
	const how = (cmd: string) => hookSkipsOf(cmd, repo).map((h) => `${h.sub}:${h.how}${h.global ? ":global" : ""}`);
	for (const cmd of ["git config core.hooksPath /dev/null", "git config --local core.hooksPath x", "git config --worktree core.hooksPath x", "git config set core.hooksPath x", "git config --file .git/config CORE.hooksPath x"]) assert.deepEqual(how(cmd), ["config:core.hooksPath"], cmd);
	assert.deepEqual(how("git config --global core.hooksPath /dev/null"), ["config:core.hooksPath:global"]);
	assert.deepEqual(how("git config --system core.hooksPath x"), ["config:core.hooksPath:global"]);
	for (const cmd of ["git config --unset core.hooksPath", "git config --get core.hooksPath", "git config core.hooksPath", "git config unset core.hooksPath", "git config user.name x"]) assert.deepEqual(how(cmd), [], cmd);
	assert.deepEqual(how(`GIT_CONFIG_PARAMETERS="'core.hooksPath'='/dev/null'" git commit -m x`), ["commit:GIT_CONFIG"]);
	assert.deepEqual(how("env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git push"), ["push:GIT_CONFIG"]);
	assert.deepEqual(how(`export GIT_CONFIG_PARAMETERS="'core.hookspath'=''"; git merge x`), ["merge:GIT_CONFIG"], "an export holds for the commands after it");
	assert.deepEqual(how("GIT_CONFIG_KEY_0=user.name git commit -m x"), []);
	assert.deepEqual(how("HUSKY=0 git commit -m x"), ["commit:HUSKY=0"]);
	assert.deepEqual(how("env HUSKY=0 git push"), ["push:HUSKY=0"]);
	assert.deepEqual(how("export HUSKY=0 && git commit -m x"), ["commit:HUSKY=0"]);
	assert.deepEqual(how("HUSKY=1 git commit -m x"), []);
	assert.deepEqual(how("HUSKY=0 git status && HUSKY=0 git cherry-pick abc && git rebase --no-verify main && git am --no-verify p"), [], "not cherry-pick, rebase or am");
	assert.deepEqual(how("ls | xargs -I{} git commit --no-verify -m {}"), ["commit:--no-verify"]);
	assert.deepEqual(how("printf x | xargs -0 -n 1 git push --no-verify"), ["push:--no-verify"]);
	assert.deepEqual(how("xargs --max-args=1 git merge --no-verify < list"), ["merge:--no-verify"]);
});

test("review R-F004: only a policy that reads unattended turns the guard on; a policy that is refused (broken, unreadable) leaves it off", () => {
	const policy = (o: { writable?: boolean; text?: string } = {}) => ({ cfg: { env: {}, link: { home: root, policy: { path: "/etc/straw-link/policy.json", uid: 1000, stat: () => ({ uid: 0, symlink: false }), writable: () => o.writable ?? false, read: () => o.text ?? JSON.stringify({ unattended: true }) } } } }) as never;
	assert.equal(attendedOf(policy())(), false, "unattended");
	assert.equal(attendedOf(policy({ writable: true }))(), true, "a policy this user can write is refused: the guard stays off");
	assert.equal(attendedOf(policy({ text: "{not json" }))(), true, "an unreadable policy is refused: off");
	assert.equal(attendedOf(policy({ text: JSON.stringify({ unattended: false }) }))(), true);
});

test("the folder a call runs in follows cd, env -C, git -C and --git-dir; the repository is the git common dir, a worktree's resolved through its .git file", () => {
	const [a] = hookSkipsOf(`cd ${tree}/deep && git commit --no-verify`, root);
	assert.equal(a?.dir, join(tree, "deep"));
	assert.equal(repoOf(a!.dir), join(repo, ".git"), "a worktree's .git file and its commondir lead to the main checkout's .git");
	const [b] = hookSkipsOf("git -C app -C src push --no-verify", root);
	assert.equal(b?.dir, join(repo, "src"));
	assert.equal(repoOf(b!.dir), join(repo, ".git"));
	const [c] = hookSkipsOf(`git --git-dir=${join(other, ".git")} commit -n`, root);
	assert.equal(repoOf(c!.dir, c!.gitDir), join(other, ".git"));
	assert.equal(repoOf(root), undefined, "no repository above");
});

test("grants: at most 7 days, the repository resolved from a folder or '.', listed, revoked by id or its start, and gone once lapsed", () => {
	const said = bossHooks(`grant . 2 hooks hang on the box`, { stateDir: state, cwd: join(tree, "deep"), now: NOW, attended: false });
	assert.match(said, /^Granted (h[0-9a-f]{6}): agents may skip git hooks in .*app\/\.git until .* \("hooks hang on the box"\)\. \/boss hooks revoke h[0-9a-f]{6} ends it\.$/);
	const id = /Granted (h[0-9a-f]{6})/.exec(said)![1]!;
	assert.equal(grantFor(state, join(repo, ".git"), NOW + HOUR)?.id, id);
	assert.equal(grantFor(state, join(other, ".git"), NOW + HOUR), undefined, "another repository is not granted");
	assert.equal(grantFor(state, join(repo, ".git"), NOW + 2 * HOUR), undefined, "lapsed");
	assert.match(bossHooks("grant app 169 x", { stateDir: state, cwd: root, now: NOW, attended: false }), /1 to 168 hours/);
	assert.match(bossHooks("grant app 0 x", { stateDir: state, cwd: root, now: NOW, attended: false }), /1 to 168 hours|more than 0/);
	assert.match(bossHooks("grant app 3", { stateDir: state, cwd: root, now: NOW, attended: false }), /reason/);
	assert.match(bossHooks("grant nowhere 3 x", { stateDir: state, cwd: root, now: NOW, attended: false }), /no git repository/);
	assert.match(bossHooks("", { stateDir: state, cwd: root, now: NOW, attended: false }), new RegExp(`${id} · .*app/\\.git · until .* · hooks hang on the box`));
	assert.match(bossHooks("", { stateDir: state, cwd: root, now: NOW, attended: true }), /attended: sb does not guard git hooks here/);
	addGrant(state, { repo: join(other, ".git"), hours: 168, reason: "release week" }, NOW);
	assert.equal(readGrants(state, NOW).length, 2);
	assert.match(bossHooks(`revoke ${id.slice(0, 6)}`, { stateDir: state, cwd: root, now: NOW, attended: false }), new RegExp(`Revoked ${id}`));
	assert.equal(grantFor(state, join(repo, ".git"), NOW), undefined);
	assert.equal(revokeGrant(state, "zzzz"), undefined);
	assert.match(bossHooks("revoke zzzz", { stateDir: state, cwd: root, now: NOW, attended: false }), /No hook grant/);
	assert.equal(readGrants(state, NOW + 169 * HOUR).length, 0, "a week's grant lapses too");
	writeFileSync(join(state, HOOK_GRANTS_FILE), "{not json");
	assert.deepEqual(readGrants(state, NOW), [], "a file that cannot be read grants nothing");
});

test("the guard refuses an unattended box's bash or MonitorCreate that skips hooks without a grant, names the grant command, and lets the rest run", async () => {
	let attended = false;
	const handlers: ((event: { toolName: string; input: unknown }, ctx: { cwd?: string }) => unknown)[] = [];
	hookGuard({ on: (_name: string, h: never) => void handlers.push(h) } as never, { stateDir: state, attended: () => attended, now: () => NOW });
	const call = async (toolName: string, command: string) => (await handlers[0]!({ toolName, input: { command } }, { cwd: tree })) as { block: true; reason: string } | undefined;
	const refused = await call("bash", "git commit --no-verify -m wip");
	assert.equal(refused?.block, true);
	assert.match(refused!.reason, /unattended/);
	assert.match(refused!.reason, /\/boss hooks grant .*app\/\.git <hours> <reason>/);
	assert.equal((await call("MonitorCreate", "git push --no-verify"))?.block, true);
	assert.equal(await call("bash", "git commit -m wip && git push"), undefined, "hooks run: nothing to refuse");
	assert.equal(await call("read", "git commit --no-verify"), undefined, "only bash and MonitorCreate carry a command");
	assert.match((await call("bash", `cd ${root} && git commit --no-verify`))!.reason, /no git repository/, "no grant can name a folder outside a repository");
	addGrant(state, { repo: join(repo, ".git"), hours: 1, reason: "flaky hook" }, NOW);
	assert.equal(await call("bash", "git commit --no-verify -m wip"), undefined, "the granted repository");
	assert.equal((await call("bash", `git -C ${other} commit -n`))?.block, true, "another repository is still refused");
	assert.match((await call("bash", "git config --global core.hooksPath /dev/null"))!.reason, /every repository on this box.*no grant/, "a global setting is refused even in a granted repository");
	assert.equal(await call("bash", "git config core.hooksPath /dev/null"), undefined, "a repository setting in the granted repository");
	attended = true;
	assert.equal(await call("bash", `git -C ${other} commit -n`), undefined, "an attended computer is unchanged");
});

test("review R-F003: on an unattended box an agent may not write or edit hookgrants.json, nor name it in a command", async () => {
	let attended = false;
	const handlers: ((event: { toolName: string; input: unknown }, ctx: { cwd?: string }) => unknown)[] = [];
	hookGuard({ on: (_name: string, h: never) => void handlers.push(h) } as never, { stateDir: state, attended: () => attended, now: () => NOW });
	const call = async (toolName: string, input: Record<string, unknown>) => (await handlers[0]!({ toolName, input }, { cwd: state })) as { block: true; reason: string } | undefined;
	for (const [tool, input] of [["write", { path: join(state, HOOK_GRANTS_FILE), content: "{}" }], ["edit", { path: HOOK_GRANTS_FILE, edits: [] }], ["write", { path: "@hookgrants.json", content: "" }], ["bash", { command: `cat > ${join(state, HOOK_GRANTS_FILE)} <<EOF\n{}\nEOF` }], ["bash", { command: "cp x ~/.pi/agent/straw-boss/hookgrants.json" }], ["MonitorCreate", { command: "rm hookgrants.json" }]] as const) {
		const r = await call(tool, input);
		assert.equal(r?.block, true, `${tool} ${JSON.stringify(input)}`);
		assert.match(r!.reason, /hook grants are the boss's.*\/boss hooks/);
	}
	assert.equal(await call("write", { path: join(state, "notes.md"), content: "" }), undefined);
	assert.equal(await call("read", { path: join(state, HOOK_GRANTS_FILE) }), undefined, "reading the file is no change");
	attended = true;
	assert.equal(await call("write", { path: join(state, HOOK_GRANTS_FILE), content: "{}" }), undefined, "an attended computer is unchanged");
});

import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { execFileExe } from "../exe.mjs";
import { physical } from "../procs/worktree.ts";

// The git a ship lane needs (docs/specs/2027-01-01-ship-registry.md, "One join"). Heads are joined in the object store (`git merge-tree`), so a server killed in the middle leaves no half-merged folder: the ship worktree
// only ever checks out a finished commit. The base is moved by a plain push, or by a fast-forward where there is no remote; nothing here forces it.

const GIT_MS = 60_000, NET_MS = 10 * 60_000;
export class GitError extends Error {
	readonly code: number | undefined;
	readonly said: string;
	constructor(what: string, code: number | undefined, said: string) { super(`git ${what}: ${said.slice(0, 300) || `exit ${code ?? "?"}`}`); this.code = code; this.said = said; }
}
/** What git answers, its last line's end cut. The server's own GIT_* do not reach it, it asks nobody, and husky's hooks stay out: sb has run the gate. Other hooks run, as LFS needs its own at a push. */
export function git(cwd: string, args: string[], o: { ms?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", HUSKY: "0", LC_ALL: "C", ...o.env };
	return new Promise((yes, no) => {
		execFileExe("git", args, { cwd, env, deadline: o.ms ?? GIT_MS, maxBuffer: 64 << 20, encoding: "utf8" }, (error, stdout, stderr) => {
			if (error) no(new GitError(args[0] === "-c" ? args[2]! : args[0]!, typeof error.code === "number" ? error.code : undefined, (stderr || stdout || error.message).toString().trim()));
			else yes(stdout.toString().replace(/\n$/, ""));
		});
	});
}
/** Whether a question git answers with 0 or 1 is a yes. Any other end is an error. */
export const asks = (cwd: string, args: string[]): Promise<boolean> => git(cwd, args).then(() => true, (error: GitError) => { if (error.code === 1) return false; throw error; });
const maybe = (p: Promise<string>): Promise<string | undefined> => p.then((x) => x || undefined, () => undefined);
export const shaOf = (cwd: string, ref: string, env: NodeJS.ProcessEnv = {}): Promise<string | undefined> => maybe(git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env }));
export const treeOf = (cwd: string, commit: string): Promise<string> => git(cwd, ["rev-parse", "--verify", `${commit}^{tree}`]);
export const contains = (cwd: string, tip: string, commit: string): Promise<boolean> => asks(cwd, ["merge-base", "--is-ancestor", commit, tip]);
/** The newest of `versions` that a commit holds. */
export async function newestIn<V extends { commit: string }>(cwd: string, versions: readonly V[], commit: string): Promise<V | undefined> {
	for (const v of versions.toReversed()) if (await contains(cwd, commit, v.commit)) return v;
	return undefined;
}
/** A file as a commit has it; undefined where it has none. */
export const fileAt = (cwd: string, commit: string, path: string): Promise<string | undefined> => git(cwd, ["cat-file", "blob", `${commit}:${path}`]).then((x) => x, (error: GitError) => { if (error.code === 128) return undefined; throw error; });

export const remoteOf = (root: string): Promise<string | undefined> => maybe(git(root, ["remote", "get-url", "origin"]));
/** The remote's default branch; with no remote, the `main` or `master` there is. */
export async function defaultBase(root: string, remote: boolean): Promise<string | undefined> {
	if (!remote) return (await shaOf(root, "refs/heads/main")) ? "main" : (await shaOf(root, "refs/heads/master")) ? "master" : undefined;
	const known = await maybe(git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]));
	if (known) return known.replace(/^refs\/remotes\/origin\//, "");
	return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(await git(root, ["ls-remote", "--symref", "origin", "HEAD"], { ms: NET_MS }))?.[1];
}
export const baseRef = (base: string, remote: boolean): string => (remote ? `refs/remotes/origin/${base}` : `refs/heads/${base}`);
/** The base's tip as it is now, read from the remote where there is one. */
export async function readBase(root: string, base: string, remote: boolean): Promise<string> {
	if (remote) await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`], { ms: NET_MS });
	return git(root, ["rev-parse", "--verify", `${baseRef(base, remote)}^{commit}`]);
}

/** Two commits joined in the object store: the tree, and the files that conflict, if any. Those hold git's marks in it. */
export async function mergeTrees(cwd: string, ours: string, theirs: string): Promise<{ tree: string; conflicts?: string[] }> {
	const args = ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", ours, theirs];
	try { return { tree: (await git(cwd, args)).split("\0")[0]! }; } catch (error) {
		if (!(error instanceof GitError) || error.code !== 1) throw error;
		const [tree, ...files] = error.said.split("\0");
		return { tree: tree!, conflicts: [...new Set(files.filter(Boolean))] };
	}
}
/** The files in which two trees or commits differ. */
export const changedFiles = async (cwd: string, from: string, to: string): Promise<string[]> => (await git(cwd, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--ignore-submodules=none", from, to])).split("\0").filter(Boolean);
/** The commit that joins `parents` as `tree`, by who this repository's commits are by, or by sb where git knows nobody. With `at` the same join gives the same commit again: it is dated then, or by its newest parent. */
export async function commitMerge(cwd: string, tree: string, parents: string[], message: string, at?: number): Promise<string> {
	const known = await maybe(git(cwd, ["config", "user.email"])), sb = { NAME: "sb", EMAIL: "sb@localhost" };
	const when = at === undefined ? undefined : Math.max(Math.floor(at / 1000), ...(await git(cwd, ["show", "-s", "--format=%ct", ...parents])).split("\n").map(Number));
	const env = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((who) => Object.entries({ ...(known ? {} : sb), ...(when === undefined ? {} : { DATE: `${when} +0000` }) }).map(([k, v]) => [`GIT_${who}_${k}`, v])));
	return git(cwd, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message], { env });
}

const JSONS = new Set(["package.json", "package-lock.json", "npm-shrinkwrap.json", "composer.json"]), TOMLS = /^(Cargo|pyproject)\.toml$/, PROPS = /^(.*\.(cs|fs|vb)proj|Directory\.Build\.props)$/;
const CHANGELOG = /^CHANGELOG(\.(md|txt|rst|adoc))?$/i, OTHERS = /(^|\/)(node_modules|vendor)\//, TAG = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(Version|VersionPrefix|AssemblyVersion|FileVersion|InformationalVersion|PackageVersion)>\s*[\w.+-]+\s*<\/\1>|<(\/?)([\w.:-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
/** A package file without its own version: what is left has to be equal. Undefined for a file that is none, or does not read. */
function unversioned(path: string, text: string): string | undefined {
	const name = basename(path);
	if (JSONS.has(name)) try {
		const { version: _own, ...file } = JSON.parse(text) as { version?: unknown; packages?: Record<string, { version?: unknown }> };
		for (const [key, p] of Object.entries(file.packages ?? {})) if (!key.includes("node_modules/")) delete p.version;
		return JSON.stringify(file);
	} catch { return undefined; }
	if (TOMLS.test(name)) return text.replace(/^(\[(?:package|workspace\.package|project|tool\.poetry)\][^[]*?^version\s*=\s*)"[^"\n]*"/gm, "$1");
	if (name === "Cargo.lock") return text.split("\n\n").map((block) => (!block.startsWith("[[package]]\n") || /^source = /m.test(block) ? block : block.replace(/^version = ".*"$/m, ""))).join("\n\n"); // a package with no source is one of this repository
	if (!PROPS.test(name)) return undefined;
	const up: string[] = []; // its own version stands in a PropertyGroup of the project; in a reference it is a dependency's
	return text.replace(TAG, (all: string, own?: string, close?: string, tag?: string, rest?: string) => {
		if (own) return up.join() === "Project,PropertyGroup" ? `<${own}/>` : all;
		if (close) up.pop(); else if (tag && !rest!.endsWith("/")) up.push(tag);
		return all;
	});
}
/** Whether two trees or commits differ in release files alone: a changelog, or a package's own version in its package file and lock file. Each is known by its exact name and place, so what is not known is a change. */
export async function onlyRelease(cwd: string, from: string, to: string): Promise<boolean> {
	const words = (await git(cwd, ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none", from, to])).split("\0").filter(Boolean); // .gitmodules may hide a pointer that moved
	for (let i = 0; i < words.length; i += 2) {
		const [was, is, a, b] = words[i]!.slice(1).split(" ") as [string, string, string, string], path = words[i + 1]!, known = CHANGELOG.test(basename(path));
		if (!is.startsWith("100") || (was !== is && !(known && was === "000000"))) return false; // gone, a link, a submodule, another mode
		if (known) continue;
		if (OTHERS.test(path)) return false;
		const [x, y] = await Promise.all([a, b].map((blob) => git(cwd, ["cat-file", "blob", blob]).then((text) => unversioned(path, text))));
		if (x === undefined || x !== y) return false;
	}
	return true;
}
/** The commit by which the base came to hold `head`: the first on its own line, since `from`, that contains it. */
export async function landingOf(cwd: string, from: string, tip: string, head: string): Promise<string> {
	const line = (await git(cwd, ["rev-list", "--first-parent", "--reverse", `${from}..${tip}`])).split("\n").filter(Boolean);
	for (const commit of line) if (await contains(cwd, commit, head)) return commit;
	return tip;
}

/** Whether `dir` is a checkout git still knows, of this very clone: another one lacks its commits. */
const isCheckout = async (root: string, dir: string): Promise<boolean> => {
	const common = (at: string) => git(at, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then(physical);
	return existsSync(join(dir, ".git")) && await git(dir, ["rev-parse", "--show-toplevel"]).then(async (top) => physical(top) === physical(dir) && await common(dir) === await common(root), () => false);
};
/** A worktree of sb's own at `head`: tracked files as the commit has them, untracked ones gone, ignored ones kept, so that installs and builds stay warm. */
export async function checkoutAt(root: string, dir: string, head: string): Promise<void> {
	if (await isCheckout(root, dir)) {
		const lock = join(await git(dir, ["rev-parse", "--absolute-git-dir"]), "index.lock"); // no git of ours runs that long: the machine went down in the middle of one
		if (Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > NET_MS) rmSync(lock, { force: true });
		await git(dir, ["reset", "--quiet", "--hard"]);
		await git(dir, ["clean", "-ffdq"]);
		await git(dir, ["checkout", "--quiet", "--force", "--detach", head], { ms: NET_MS });
		return;
	}
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dirname(dir), { recursive: true });
	await git(root, ["worktree", "prune"]);
	await git(root, ["worktree", "add", "--quiet", "--force", "--detach", dir, head], { ms: NET_MS });
}
/** The clean worktree of the umbrella that goes with a command's worktree, at the tip of its default branch; without an umbrella the command's own. */
export async function umbrellaAt(root: string, dir: string): Promise<string> {
	const above = await git(root, ["rev-parse", "--show-superproject-working-tree"]);
	if (!above) return dir;
	const far = (await remoteOf(above)) !== undefined, base = await defaultBase(above, far), at = `${dir}-root`;
	await checkoutAt(above, at, base ? await readBase(above, base, far) : (await shaOf(above, "HEAD"))!);
	return at;
}
/** What a command changed in the checkout that git tracks: its files, or the head it moved. */
export async function changedIn(dir: string, head: string): Promise<string[]> {
	const { changed } = await statusOf(dir);
	return changed.length ? changed : (await shaOf(dir, "HEAD")) === head ? [] : ["HEAD"];
}
/** The files with changes that are in no commit, and those git does not track. */
export async function statusOf(dir: string): Promise<{ changed: string[]; loose: string[] }> {
	const rows = (await git(dir, ["status", "--porcelain=v1", "-z"])).split("\0").filter((x) => /^[ MTADRCU?]{2} /.test(x)), of = (loose: boolean) => rows.filter((x) => x.startsWith("??") === loose).map((x) => x.slice(3));
	return { changed: of(false), loose: of(true) };
}
/** Where a branch is checked out. */
export async function checkoutOfBranch(root: string, branch: string): Promise<string | undefined> {
	if (await maybe(git(root, ["symbolic-ref", "--quiet", "HEAD"])) === `refs/heads/${branch}`) return git(root, ["rev-parse", "--show-toplevel"]); // the list names a submodule's own checkout by its git folder
	const rows = (await git(root, ["worktree", "list", "--porcelain", "-z"])).split("\0\0").map((row) => row.split("\0"));
	return rows.find((f) => f.includes(`branch refs/heads/${branch}`))?.[0]?.replace(/^worktree /, "");
}

/** The base moved forward to `commit`, which holds `tip`. Never by force: a base that moved meanwhile refuses. */
export async function pushBase(root: string, base: string, remote: boolean, commit: string, tip: string): Promise<void> {
	if (remote) return void (await git(root, ["push", "--quiet", "--no-follow-tags", "origin", `${commit}:refs/heads/${base}`], { ms: NET_MS }));
	const open = await checkoutOfBranch(root, base);
	if (open) await git(open, ["merge", "--quiet", "--ff-only", commit]);
	else await git(root, ["update-ref", `refs/heads/${base}`, commit, tip]);
}
/** sb's own copy of a round, for CI and `merge`. A new round replaces it, by a lease on what is there now; without a head it goes. */
export async function pushCopy(root: string, version: string, head: string | undefined): Promise<void> {
	const ref = `refs/heads/ship/${version}`, now = (await git(root, ["ls-remote", "origin", ref], { ms: NET_MS })).split("\t")[0] ?? "";
	if (now === (head ?? "")) return;
	await git(root, ["push", "--quiet", "--no-follow-tags", `--force-with-lease=${ref}:${now}`, "origin", `${head ?? ""}:${ref}`], { ms: NET_MS });
}
const PINS = "refs/sb/ship/";
export const pin = (root: string, entry: string, head: string): Promise<string> => git(root, ["update-ref", `${PINS}${entry}`, head]);
/** The entries that are pinned, or those of them that a commit holds. */
export const pins = async (root: string, tip?: string): Promise<string[]> => (await git(root, ["for-each-ref", "--format=%(refname)", ...(tip ? [`--merged=${tip}`] : []), PINS])).split("\n").filter(Boolean).map((r) => r.slice(PINS.length));
export const unpin = (root: string, entry: string): Promise<string> => git(root, ["update-ref", "-d", `${PINS}${entry}`]);

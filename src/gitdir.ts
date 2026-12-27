import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Where a checkout's git lives, read from the files git keeps; no git process is started. A checkout's `.git` is its git dir, or a file naming it (`gitdir: …`, relative to the file's folder: a linked worktree, a submodule,
// `--separate-git-dir`); a linked worktree's git dir has a `commondir` file naming the repository's common dir, which every worktree of it shares. hookskip.ts (the repository a hook grant names) and train/appsconfig.ts
// (the repository a checkout belongs to, and the main checkout whose apps.json speaks for it) read them here.

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const isDir = (p: string) => { try { return lstatSync(p).isDirectory(); } catch { return false; } };
const isFile = (p: string) => { try { return lstatSync(p).isFile(); } catch { return false; } };

/** A ledger binding names either a checkout or the repository's shared git directory. */
export const repoAt = (repo: string) => repoOf(repo, ["HEAD", "objects"].every((f) => existsSync(join(repo, f))) ? repo : undefined);

/** The git dir a `.git` file's text names (its `gitdir:` line), as written; undefined when it has none. */
export const gitdirLine = (text: string): string | undefined => /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];

/**
 * The common dir of a git dir: what its `commondir` file names (a linked worktree's), resolved against the git dir and real when it exists, else the git dir itself as a real path. Undefined when the file is there and cannot
 * be read: the caller decides what that means.
 */
export function commonDirOf(gitDir: string): string | undefined {
	const file = join(gitDir, "commondir");
	if (!existsSync(file)) return real(gitDir);
	try { return real(resolve(gitDir, readFileSync(file, "utf8").trim())); } catch { return undefined; }
}

/**
 * The repository a folder is in, as its git common dir (the main checkout's `.git`, which every worktree of it shares), found by reading `.git` files from `dir` up: a `.git` folder is the git dir; a `.git`
 * file names it. A symlink named `.git` is neither. None outside a repository. A `--git-dir` given is taken as the git dir.
 */
export function repoOf(dir: string, gitDir?: string): string | undefined {
	const common = (g: string) => commonDirOf(g) ?? real(g);
	if (gitDir) return isDir(gitDir) ? common(gitDir) : undefined;
	for (let d = resolve(dir); ; d = dirname(d)) {
		const dot = join(d, ".git");
		if (isDir(dot)) return common(dot);
		if (isFile(dot)) {
			const named = gitdirLine((() => { try { return readFileSync(dot, "utf8"); } catch { return ""; } })());
			if (named) return common(resolve(d, named));
		}
		if (dirname(d) === d) return undefined;
	}
}

import { existsSync } from "node:fs";
import { execFileExe } from "./exe.mjs";

/** A commit by its short hash, and when it was made (epoch ms). */
export interface Tip { sha: string; at: number }
/** The newest commit of a branch, here or as last fetched; null when the branch or its repository is gone, undefined when git did not say. It takes no lock. */
export const newestCommit = (repo: string, ref: string, deadline: number) => new Promise<Tip | null | undefined>((done) => {
	if (!existsSync(repo)) return done(null);
	execFileExe("git", ["-C", repo, "for-each-ref", "--format=%(objectname:short) %(committerdate:unix)", `refs/heads/${ref}`, `refs/remotes/*/${ref}`], { encoding: "utf8", deadline, windowsHide: true }, (error, out) =>
		done(error ? undefined : String(out).split("\n").flatMap((l) => ((m) => (m ? [{ sha: m[1]!, at: Number(m[2]) * 1000 }] : []))(/^([0-9a-f]+) (\d+)$/.exec(l.trim()))).sort((a, b) => b.at - a.at)[0] ?? null));
});
/** Whether git finds a repository at `repo`; undefined when it did not say. */
export const isRepo = (repo: string, deadline: number) => new Promise<boolean | undefined>((done) => {
	execFileExe("git", ["-C", repo, "rev-parse", "--git-dir"], { encoding: "utf8", deadline, windowsHide: true }, (error) => done(!error ? true : error.code === 128 ? false : undefined));
});
/** Whether the repository of `repo` has this commit; undefined when git did not say. */
export const hasCommit = (repo: string, sha: string, deadline: number) => new Promise<boolean | undefined>((done) => {
	execFileExe("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { encoding: "utf8", deadline, windowsHide: true }, (error) => done(!error ? true : error.code === 1 ? false : undefined));
});

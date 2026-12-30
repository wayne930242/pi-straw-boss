import { lstatSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { execFileExe } from "../exe.mjs";
import type { Pane, Session } from "../herdr.ts";
import { incomplete } from "../sbcore/facts.ts";
import { checkoutOf, physical } from "../procs/worktree.ts";
import { inspectIgnored } from "./worktreepruneignored.ts";
import { carBranches } from './wrapprune.ts';
import { parkedRoles } from '../roles.ts';
import { closedTabs } from '../selfwrap.ts';

// Same two levels as workeropen.ts's worktreeOf. Never follow a directory link or walk into a checkout to find other repos.
export const worktreeRoot = (env: NodeJS.ProcessEnv) => join(env.HOME || homedir(), ".herdr", "worktrees");
type Git = (cwd: string, args: string[]) => Promise<string>;
export interface ScanDeps {
	root: string; now(): number; panes(): Promise<Pane[]>; sessions(): Promise<Session[]>;
	git?: Git; skip?(): boolean; slot?: { dir: string };
}
interface Entry { repo: string; path: string }
interface Candidate extends Entry { branch: string; head: string; lastActivity: string }
interface SkipReason { reason: string; branch?: string; ignoredPaths?: string[]; lastActivity?: string }
interface Skipped extends Entry, SkipReason {}
export interface WorktreeReport {
	apply: boolean; candidates: Candidate[]; skipped: Skipped[]; removed: string[]; failures: Skipped[]; problems: string[];
}

// A housekeeping child must not inherit a caller's alternate index, checkout, config overrides or object database.
// In particular a report must neither refresh an index (also our activity clock) nor fetch missing objects in a partial clone.
export const pruneGit: Git = (cwd, args) => new Promise((yes, no) => {
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
	execFileExe("git", ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", ...args], { cwd, env, deadline: 60_000, maxBuffer: 16 << 20, encoding: "utf8" }, (e, stdout, stderr) => e ? no(new Error(`${args[0]}: ${(stderr || e.message).trim().slice(0, 300)}`)) : yes(stdout));
});
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const dirs = (root: string) => readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
const inside = (path: string, parent: string) => { const rel = relative(parent, path); return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };
async function livePaths(d: ScanDeps) {
	const [panes, sessions] = await Promise.all([d.panes(), d.sessions()]);
	if (incomplete(panes)) throw new Error("incomplete core pane list");
	const paths = new Set<string>();
	const add = (cwd: unknown) => {
		if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("incomplete live cwd snapshot");
		paths.add(resolve(cwd)); paths.add(physical(cwd));
	};
	for (const p of panes) {
		const fg = "foreground_cwd" in p ? p.foreground_cwd : undefined;
		add(p.cwd ?? fg); if (fg != null) add(fg);
	}
	for (const s of sessions) add("cwd" in s ? s.cwd : undefined);
	// A parked main, and a finished tab that may still be opened again, has neither pane nor session, and pi cannot reopen it without its folder.
	if (d.slot) for (const { cwd } of [...parkedRoles(d.slot.dir).map(r => r.park), ...closedTabs(d.slot.dir, d.now())]) if (cwd) add(cwd);
	return { paths: [...paths], cars: d.slot ? carBranches(d.slot.dir, d.now()) : new Set<string>() };
}

type Inspection = SkipReason | { candidate: Candidate; common: string };
type Live = Awaited<ReturnType<typeof livePaths>>;
async function inspect(e: Entry, d: ScanDeps, live: Live): Promise<Inspection> {
	if (physical(e.path) !== e.path) return { reason: "path changed" };
	const tree = checkoutOf(e.path);
	if (tree.kind !== "linked" || tree.root !== e.path) return { reason: tree.kind === "main" && tree.root === e.path ? "main checkout" : "not a linked worktree" };
	const git = (args: string[]) => (d.git ?? pruneGit)(e.path, args);
	if (physical((await git(["rev-parse", "--show-toplevel"])).trimEnd()) !== e.path) return { reason: "git checkout path mismatch" };
	const admin = resolve(e.path, tree.gitdir), common = resolve(admin, "../..");
	const list = (await git(["worktree", "list", "--porcelain", "-z"])).split("\0\0");
	const record = list.slice(1).map(row => row.split("\0")).find(fields => fields[0]?.startsWith("worktree ") && physical(fields[0].slice(9)) === e.path);
	if (!record) return { reason: "not registered as linked" };
	const ref = record.find(s => s.startsWith("branch refs/heads/"))?.slice(7), branch = ref?.slice(11);
	if (!ref || !branch) return { reason: "detached" };
	const skip = (reason: string) => ({ branch, reason });
	if (record.some(s => s === "locked" || s.startsWith("locked "))) return skip("locked");
	if (live.cars.has(branch)) return skip('car on train');
	if (live.paths.some(cwd => inside(cwd, e.path))) return skip("live");
	const files = (await git(["ls-files", "--stage", "-v", "-z"])).split("\0");
	for (const row of files) if (/^. 160000 /.test(row) && lstatSync(join(e.path, row.slice(row.indexOf("\t") + 1), ".git"), { throwIfNoEntry: false })) return skip("submodules");
	if (files.some(row => /^[a-zS] /.test(row))) return skip("index hides changes"); // assume-unchanged or skip-worktree
	const [head, timestamp] = (await git(["log", "-1", "--format=%H %ct", "HEAD", "--"])).trim().split(" ");
	if (!head || !record.includes(`HEAD ${head}`) || !timestamp || !/^\d+$/.test(timestamp)) return skip("HEAD changed or unreadable");
	const status = await git(["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--ignore-submodules=none", "--no-renames"]);
	const { dirty, newest, ignored, nested } = await inspectIgnored(e.path, status);
	const latest = Math.max(newest, Number(timestamp) * 1000, ...["index", "HEAD"].map(f => statSync(join(admin, f)).mtimeMs));
	if (nested.length || ignored.length) return { ...skip(nested.length ? "ignored nested repo" : "ignored files"), ignoredPaths: nested.length ? nested : ignored, lastActivity: new Date(latest).toISOString() };
	if (d.now() - latest < 48 * 3_600_000) return skip("recent");
	if (dirty) return skip("dirty");
	const bases = ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"];
	const refs = (await git(["for-each-ref", "--format=%(refname)\t%(symref)\t%(upstream:track)", ...bases, ref])).trimEnd().split("\n").map(row => row.split("\t"));
	const base = bases.find(b => refs.some(([name]) => name === b));
	const origin = refs.find(([name]) => name === bases[0])?.[1];
	if (branch === "main" || branch === "master" || origin === `refs/remotes/origin/${branch}`) return skip("base branch");
	const gone = refs.some(([name, , track]) => name === ref && track === "[gone]");
	if (!gone && !(base && (await git(["for-each-ref", `--merged=${base}`, "--format=%(refname)", ref])).split("\n").includes(ref))) return skip("unmerged");
	return { candidate: { ...e, branch, head, lastActivity: new Date(latest).toISOString() }, common };
}

export async function scanWorktrees(d: ScanDeps, apply = false): Promise<WorktreeReport> {
	const report: WorktreeReport = { apply, candidates: [], skipped: [], removed: [], failures: [], problems: [] };
	const scan = async (e: Entry, live: Live) => {
		let first: Inspection;
		try { first = await inspect(e, d, live); } catch (err) { first = { reason: `inspection failed: ${message(err)}` }; }
		if ("reason" in first) { report.skipped.push({ ...e, ...first }); return; }
		const { candidate, common } = first; report.candidates.push(candidate);
		if (!apply) return;
		try {
			const second = await inspect(e, d, await livePaths(d));
			if ("reason" in second) throw new Error(`recheck: ${second.reason}`);
			if (common !== second.common || candidate.branch !== second.candidate.branch || candidate.head !== second.candidate.head || d.skip?.()) throw new Error("checkout or server changed before removal");
			const git = (args: string[]) => (d.git ?? pruneGit)(common, [`--git-dir=${common}`, ...args]);
			await git(["worktree", "remove", "--", e.path]); report.removed.push(e.path);
			if ((await git(["rev-parse", "--verify", `refs/heads/${candidate.branch}`])).trim() !== candidate.head || d.skip?.() || d.slot && carBranches(d.slot.dir, d.now()).has(candidate.branch)) throw new Error("branch or server changed after removal; branch kept");
			await git(["branch", "-d", "--", candidate.branch]);
		} catch (err) { report.failures.push({ ...e, branch: candidate.branch, reason: message(err) }); }
	};
	try {
		const rootStat = lstatSync(d.root, { throwIfNoEntry: false }); if (!rootStat) return report;
		if (!rootStat.isDirectory()) throw new Error("worktree root is not a directory");
		const root = physical(d.root), live = await livePaths(d);
		for (const repo of dirs(root)) {
			const parent = join(root, repo);
			for (const name of dirs(parent)) {
				if (d.skip?.()) throw new Error("worktree inspection stopped");
				await scan({ repo, path: join(parent, name) }, live);
			}
		}
	} catch (err) { report.problems.push(message(err)); }
	return report;
}

export function formatWorktrees(r: WorktreeReport): string {
	const line = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, c => JSON.stringify(c).slice(1, -1));
	return [`${r.candidates.length} candidates, ${r.skipped.length} skipped, ${r.removed.length} worktrees removed, ${r.failures.length} failures`, ...r.candidates.map(c => `candidate: ${c.repo}  ${c.path}  ${c.branch}  ${c.lastActivity}`), ...r.skipped.map(s => `skipped: ${s.reason}  ${s.path}${s.ignoredPaths ? `  ${JSON.stringify(s.ignoredPaths)}` : ""}`), ...r.failures.map(s => `failed: ${s.reason}  ${s.path}`), ...r.problems.map(s => `error: ${s}`)].map(line).join("\n");
}

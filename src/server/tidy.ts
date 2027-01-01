import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, statSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { BESIDE, CACHE_TAG, isBuildName } from "../buildnames.ts";
import { execFileExe } from "../exe.mjs";
import { idsOf, sizeText } from "../heavyhold.ts";
import type { Session } from "../intercom/session.ts";
import { artifacts } from "../netdata.ts";
import { checkoutOf, physical, under } from "../procs/worktree.ts";
import { sessionHeader } from "../revive.ts";
import { stateDirOf } from "./paths.ts";
import { pruneGit, worktreeRoot } from "./worktreeprune.ts";

// `cli.mjs tidy` deletes a folder a build makes again without asking the boss (docs/how-it-works.md#build-folders-an-agent-deletes-itself), so each of five points is proven first and what cannot be read counts
// against the delete: its name is a build's, or the cache tag is in it; Git ignores it and tracks nothing in it; it lies in a worktree or scratch folder this session or a child of it was given; no process uses it; no link leads to it or
// out of the worktree. The folder is then renamed beside itself, so nothing new reaches it by its path, and the last two points are looked at again before it is removed.

/** The name a folder has between the two looks; what a call that was cut off left is known by it. */
const ASIDE = /^\.sb-tidy-(.+)-\d+$/;
const nameOf = (path: string) => ASIDE.exec(basename(path))?.[1] ?? basename(path);

export interface TidyDeps {
	env: NodeJS.ProcessEnv; cwd: string; stateDir: string;
	/** Every live session of this computer; throws when they are not known. */
	sessions(): Promise<Session[]>;
	/** Who uses one of these folders, which lie side by side; throws when that cannot be read. */
	users?(folders: string[]): Promise<string | undefined>;
	/** Where links are looked for, besides the repository's worktrees and the live sessions' checkouts. */
	places?: string[];
}
interface Folder { path: string; /** The worktree or scratch folder of the caller it lies in. */ root: string; inode: number; bytes: number }
/** One line for each path; `done`: it was deleted, or would be. */
export interface Told { done: boolean; line: string }
class Kept extends Error {}
const reasonOf = (error: unknown) => (error instanceof Kept ? error.message : `it could not be checked: ${(error as Error).message}`).replace(/\s+/g, " ").trim();

/** The folder says itself that it is a cache. */
const tagged = (path: string) => { try { return readFileSync(join(path, "CACHEDIR.TAG"), "latin1").startsWith(CACHE_TAG); } catch { return false; } };

/** The folders the caller and its children were given: each session's own, as the first line of its file says. */
function givenTo(file: string): string[] {
	const scripts = join(artifacts(file), "subagent-scripts");
	let names: string[] = [];
	try { names = readdirSync(scripts).filter((n) => n.endsWith(".sh")); } catch { /* it launched none */ }
	const children = names.flatMap((n) => /^# Session: (.+)$/m.exec(readFileSync(join(scripts, n), "utf8"))?.[1] ?? []);
	return [file, ...children].flatMap((f) => sessionHeader(f)?.cwd ?? []);
}

/** The caller's folder that holds `dir`: a linked worktree, or a folder below the agent folder's `scratch`, where a repository of its own is the caller's too. */
function ownRoot(dir: string, scratch: string, env: NodeJS.ProcessEnv): string {
	if (!env.PI_SESSION_FILE) throw new Kept("this shell belongs to no pi session, so nothing is its own");
	const given = givenTo(env.PI_SESSION_FILE), tree = checkoutOf(dir);
	const own = given.map(physical).find((g) => g !== scratch && under(g, scratch) && under(dir, g));
	if (own) return own;
	if (tree.kind === "linked" && given.some((g) => { const c = checkoutOf(g); return c.kind === "linked" && c.root === tree.root; })) return tree.root;
	throw new Kept(tree.kind === "main" ? `it lies in the main checkout ${tree.root}, which is no session's own` : "it lies in no worktree or scratch folder that this session or a child of it was given");
}

/** Git ignores the folder and tracks nothing in it. Outside a repository there is nothing to ask. */
async function ignored(dir: string, name: string): Promise<void> {
	try {
		await pruneGit(dir, ["rev-parse", "--show-toplevel"]);
	} catch (error) {
		if (/not a git repository \(or any/.test((error as Error).message)) return;
		throw error;
	}
	const tracked = (await pruneGit(dir, ["ls-files", "-z", "--", `./${name}`])).split("\0").filter(Boolean);
	if (tracked.length) throw new Kept(`Git tracks files in it, as ${tracked[0]}`);
	await pruneGit(dir, ["check-ignore", "--", `./${name}/`]).catch(() => { throw new Kept("Git does not ignore it"); });
}

/** The size on disk, once nothing in the folder is more than a build's: no repository, no other disk, no link out of `root` (a hand-made `npm link`; a virtual environment always links to its Python). */
function measure(path: string, root: string): number {
	const disk = lstatSync(path).dev, twice = new Set<number>(), links = !/venv$/.test(nameOf(path)), rest = [path];
	let bytes = 0;
	for (let dir = rest.pop(); dir !== undefined; dir = rest.pop()) for (const name of readdirSync(dir)) {
		const at = join(dir, name), stat = lstatSync(at);
		if (name === ".git") throw new Kept(`a Git repository is in it: ${dir}`);
		if (stat.dev !== disk) throw new Kept(`another disk is in it: ${at}`);
		if (links && stat.isSymbolicLink() && !under(resolve(dir, readlinkSync(at)), root)) throw new Kept(`${at} links out of ${root}`);
		if (stat.isDirectory()) rest.push(at);
		if (stat.nlink > 1 && !stat.isDirectory()) { if (twice.has(stat.ino)) continue; twice.add(stat.ino); }
		bytes += stat.blocks * 512;
	}
	return bytes;
}

/** How many folders below a checkout are looked through for links; one more below a place, where a worktree's name may hold a slash. */
const DEEP = 3;
/** The first link outside a folder's own root that leads to it, into it, or to a folder of that root it lies in. */
async function linksTo(folders: readonly Folder[], places: readonly string[]): Promise<Map<string, string>> {
	const found = new Map<string, string>(), seen = new Map<string, number>(), rest = places.map((p) => ({ dir: physical(p), deep: DEEP + 1 }));
	const look = async (dir: string, deep: number) => {
		if ((seen.get(dir) ?? -1) >= deep) return;
		seen.set(dir, deep);
		const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (/^(ENOENT|ENOTDIR|EACCES|EPERM)$/.test(error.code ?? "")) return []; throw error; }); // gone, or another account's
		if (entries.some((e) => e.name === ".git")) seen.set(dir, (deep = Math.max(deep, DEEP)));
		const packages = basename(dir) === "node_modules" || basename(dir).startsWith("@");
		for (const e of entries) {
			const at = join(dir, e.name);
			if (e.isSymbolicLink()) {
				let to: string;
				try { to = physical(resolve(dir, readlinkSync(at))); } catch { continue; }
				for (const f of folders) if (!under(at, f.root) && (under(to, f.path) || (under(f.path, to) && under(to, f.root)))) found.set(f.path, at);
			} else if (!e.isDirectory() || e.name === ".git") continue;
			else if (e.name === "node_modules" || (packages && e.name.startsWith("@"))) rest.push({ dir: at, deep: 0 });
			else if (deep > 0 && !packages && !isBuildName(e.name)) rest.push({ dir: at, deep: deep - 1 });
		}
	};
	// Some hundred worktrees hold 100,000 folders: read side by side, which takes a third of the time.
	while (rest.length) await Promise.all(rest.splice(0, 256).map((r) => look(r.dir, r.deep)));
	return found;
}

// In the C locale both programs escape every name that is not ASCII.
const ask = (file: string, args: string[]) => new Promise<string>((yes, no) => execFileExe(file, args, { encoding: "utf8", maxBuffer: 1 << 28, deadline: 30_000, env: { ...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" } }, (error, stdout) => (error ? no(error) : yes(String(stdout)))));
interface Use { cwd?: string; paths: string[] }
/** The working folder, the program and the open and mapped files of each process of this account. */
async function openFiles(platform: NodeJS.Platform): Promise<Map<number, Use>> {
	const all = new Map<number, Use>(), uid = process.getuid?.();
	if (platform === "darwin") {
		let use: Use = { paths: [] }, field = "";
		for (const line of (await ask("lsof", ["-n", "-P", "-w", "-u", String(uid), "-Fpfn"])).split("\n")) {
			const value = line.slice(1);
			if (line[0] === "p") all.set(Number(value), (use = { paths: [] }));
			else if (line[0] === "f") field = value;
			else if (line[0] === "n" && value.startsWith("/")) { use.paths.push(value); if (field === "cwd") use.cwd = value; }
		}
	} else if (platform === "linux") {
		for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
			const at = `/proc/${pid}`, use: Use = { paths: [] }, read = (name: string) => { try { const to = readlinkSync(`${at}/${name}`); use.paths.push(to); return to; } catch { return undefined; } };
			try {
				if (statSync(at).uid !== uid) continue;
				use.cwd = read("cwd"); read("exe");
				for (const fd of readdirSync(`${at}/fd`)) read(`fd/${fd}`);
				for (const line of readFileSync(`${at}/maps`, "utf8").split("\n")) { const path = line.indexOf("/"); if (path > 0) use.paths.push(line.slice(path)); }
			} catch { /* it ended, or hides itself from its own account */ }
			all.set(Number(pid), use);
		}
	} else throw new Error(`which processes use it cannot be read on ${platform}`);
	return all;
}

/** The first process that works in one of `folders` (which lie side by side), has a file of it open, or names it in its command line, as a script run from it does. */
export async function usersOf(folders: string[], platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
	// This process opens the folder they lie in: an answer that does not show that, by this very name, proves nothing of the others.
	const parent = dirname(folders[0]!), fd = openSync(parent, "r");
	let open: Map<number, Use>;
	try { open = await openFiles(platform); } finally { closeSync(fd); }
	if (!open.get(process.pid)?.paths.includes(parent)) throw new Error(`the list of open files does not show ${parent}, which is open`);
	const table = new Map((await ask("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="])).split("\n").flatMap((line) => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); return m ? [[Number(m[1]), { up: Number(m[2]), command: m[3]! }] as const] : []; }));
	if (!table.has(process.pid)) throw new Error("the process table does not show this process");
	const inside = (path: string) => folders.some((f) => path === f || path.startsWith(f + sep));
	const names = (command: string, cwd = "/") => folders.some((f) => command.includes(f + sep)) || command.split(/[\s=:,'"]+/).some((word) => word && inside(resolve(cwd, word)));
	// The shells this was called from name the folder too, and so does a part of such a shell.
	const callers = new Set<string>();
	for (let pid = process.pid, row = table.get(pid); row && !callers.has(row.command + pid); pid = row.up, row = table.get(pid)) callers.add(row.command).add(row.command + pid);
	for (const pid of new Set([...open.keys(), ...table.keys()])) {
		const use = open.get(pid), command = table.get(pid)?.command ?? "";
		const why = use?.cwd && inside(use.cwd) ? "works in it" : use?.paths.some(inside) ? "has a file of it open" : !callers.has(command) && names(command, use?.cwd) ? "runs from it or names it" : undefined;
		if (why) return `process ${pid} (${basename(command.split(" ")[0]!) || "?"}) ${why}`;
	}
	return undefined;
}

/** Deletes each of `paths` that passes all five points; `look`: says only what would happen. */
export async function tidy(paths: readonly string[], look: boolean, d: TidyDeps): Promise<Told[]> {
	const scratch = physical(join(dirname(stateDirOf(d.env)), "scratch")), users = d.users ?? ((folders) => usersOf(folders));
	const told = new Map<string, Told>(), keep = (path: string, error: unknown) => void told.set(path, { done: false, line: `kept ${path || '""'}: ${reasonOf(error)}` });
	const places = new Set(d.places ?? [worktreeRoot(d.env), scratch, "/tmp"]), folders: Folder[] = [];
	let live: Promise<Session[]> | undefined;

	async function judge(path: string): Promise<Folder> {
		const dir = dirname(path), name = nameOf(path), beside = BESIDE.get(name), stat = lstatSync(path, { throwIfNoEntry: false });
		if (!tagged(path) && (!isBuildName(name) || (beside && stat && !readdirSync(dir).some((n) => beside.test(n))))) throw new Kept(`no build makes a folder of this name${beside ? " here" : ""}`);
		if (!stat) {
			const left = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir).find((n) => ASIDE.exec(n)?.[1] === name) : undefined;
			throw new Kept(`it is not there${left ? `; a call that was cut off left it as ${join(dir, left)}` : ""}`);
		}
		if (!stat.isDirectory()) throw new Kept(stat.isSymbolicLink() ? "it is a link" : "it is no folder");
		if (physical(path) !== path) throw new Kept(`the path goes through a link or has another spelling; the folder is ${physical(path)}`);
		const root = ownRoot(dir, scratch, d.env);
		await ignored(dir, name);
		const ids = idsOf(d.env), sessions = (await (live ??= d.sessions())).filter((s) => !ids.includes(s.id) && s.pid !== process.pid);
		const other = sessions.find((s) => !s.cwd || under(physical(s.cwd), root));
		if (other) throw new Kept(other.cwd ? `another live session works in ${root}: ${other.name ?? other.id}` : `where the live session ${other.name ?? other.id} works is not known`);
		for (const s of sessions) { const c = checkoutOf(s.cwd!); if (c.kind !== "none") places.add(c.root); }
		const tree = checkoutOf(dir);
		if (tree.kind !== "none") for (const row of (await pruneGit(dir, ["worktree", "list", "--porcelain", "-z"])).split("\0")) if (row.startsWith("worktree ")) places.add(row.slice("worktree ".length));
		return { path, root, inode: stat.ino, bytes: measure(path, root) };
	}

	const asked = new Map(paths.map((p) => [p.trim() && resolve(d.cwd, p), p]));
	for (const [path, word] of asked) try {
		if (word.split(/[\\/]/).includes("..")) throw new Kept('the path has ".." in it: name the folder itself');
		folders.push(await judge(path));
	} catch (error) { keep(path, error); }

	const aside: (Folder & { now: string })[] = [];
	let links: Map<string, string> | undefined, again: Map<string, string> | undefined;
	for (const f of folders) try {
		const link = (links ??= await linksTo(folders, [...places])).get(f.path), user = link ? undefined : await users([f.path]);
		if (link || user) throw new Kept(link ? `${link} links to it` : user!);
		if (look) { told.set(f.path, { done: true, line: `would delete ${f.path} (${sizeText(f.bytes)})` }); continue; }
		const now = join(dirname(f.path), `.sb-tidy-${nameOf(f.path)}-${process.pid}`);
		renameSync(f.path, now);
		aside.push({ ...f, now });
	} catch (error) { keep(f.path, error); }

	for (const f of aside) {
		try {
			const link = (again ??= await linksTo(aside, [...places])).get(f.path), user = link ? undefined : await users([f.now, f.path]);
			if (link || user) throw new Kept(link ? `${link} links to it` : user!);
			if (lstatSync(f.now).ino !== f.inode) throw new Kept("another folder took its place");
			mkdirSync(d.stateDir, { recursive: true });
			appendFileSync(join(d.stateDir, "tidy.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), session: idsOf(d.env)[0], path: f.path, bytes: f.bytes })}\n`, { mode: 0o600 });
		} catch (error) {
			try { renameSync(f.now, f.path); keep(f.path, error); } catch { keep(f.path, new Kept(`${reasonOf(error)}; a new folder has its name, so it stays as ${f.now}`)); }
			continue;
		}
		try {
			await rm(f.now, { recursive: true, maxRetries: 3 });
			told.set(f.path, { done: true, line: `deleted ${f.path} (${sizeText(f.bytes)})` });
		} catch (error) { keep(f.path, new Kept(`it was deleted in part, and the rest is ${f.now}: ${(error as Error).message}`)); }
	}
	return [...asked.keys()].map((path) => told.get(path)!);
}

/** `cli.mjs tidy [--look] PATH…`: exit 0 when every folder was deleted (or would be), 1 when one was kept, 2 for a usage error. */
export async function runTidy(argv: readonly string[], d: TidyDeps & { usage: string; out(text: string): void; err(text: string): void }): Promise<number> {
	const look = argv.includes("--look"), paths = argv.filter((a) => a !== "--look"), unknown = paths.find((p) => p.startsWith("-"));
	if (!paths.length || unknown) return (d.err(`${unknown ? `unknown option ${unknown}` : "tidy needs a path"}\n${d.usage}\n`), 2);
	const told = await tidy(paths, look, d);
	d.out(told.map((t) => `${t.line}\n`).join(""));
	return told.every((t) => t.done) ? 0 : 1;
}

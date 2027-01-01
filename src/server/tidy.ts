import { appendFileSync, closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, readlink, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { BESIDE, CARGO_TAG, isBuildName, isPersonsName, TIDY_BOX as BOX } from "../buildnames.ts";
import { execFileExe } from "../exe.mjs";
import { idsOf, sizeText } from "../heavyhold.ts";
import type { Session } from "../intercom/session.ts";
import { artifacts } from "../netdata.ts";
import { checkoutOf, physical, under } from "../procs/worktree.ts";
import { sessionHeader, sessionsDir } from "../revive.ts";
import { stateDirOf } from "./paths.ts";
import { pruneGit, worktreeRoot } from "./worktreeprune.ts";

// `cli.mjs tidy` deletes a folder a build makes again without asking the boss (docs/how-it-works.md#build-folders-an-agent-deletes-itself), so each of five points is proven first and what cannot be read counts
// against the delete: its name is a build's, or Cargo's tag is in it; Git ignores it and tracks nothing in it; it lies in a worktree or scratch folder this session or a child of it was given, or a worktree it made; no process uses it; no link leads to it or
// out of the worktree. The folder is then moved into a box beside it, so nothing new reaches it by its path, and who uses it is looked at again before it is removed. Links are searched once, right before the move: that takes most of a minute, and a call cut off after the move leaves the box.

/** What makes Git ignore the whole box, so what a call that was cut off leaves in it is never committed. */
const IGNORE = ".gitignore";
/** Where a folder lies, or lay before it came into a box. */
const homeOf = (path: string) => (BOX.test(basename(dirname(path))) ? dirname(dirname(path)) : dirname(path));
function intoBox(path: string, nth: number): string {
	const box = join(homeOf(path), `.sb-tidy-${basename(path)}-${process.pid}-${nth}`), now = join(box, basename(path));
	mkdirSync(box);
	try { writeFileSync(join(box, IGNORE), "*\n"); renameSync(path, now); } catch (error) { dropBox(box); throw error; }
	return now;
}
function dropBox(box: string): void {
	try { if (BOX.test(basename(box)) && lstatSync(box).isDirectory() && readdirSync(box).every((n) => n === IGNORE)) { rmSync(join(box, IGNORE), { force: true }); rmdirSync(box); } } catch { /* an empty box harms nobody */ }
}
/** The boxes beside a folder. */
const boxesOf = (path: string) => { try { return readdirSync(homeOf(path)).filter((n) => BOX.test(n)).map((n) => join(homeOf(path), n)); } catch { return []; } };
/** What an earlier call left of this folder. */
function leftOf(path: string): string | undefined {
	try { return boxesOf(path).map((box) => join(box, basename(path))).find((p) => p !== path && lstatSync(p, { throwIfNoEntry: false })); } catch { return undefined; }
}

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

/** One spelling for every case and Unicode form a disk may take for the same name. */
const fold = (text: string) => text.normalize("NFD").toUpperCase();

/** Cargo made it. */
const tagged = (path: string) => { try { return CARGO_TAG.test(readFileSync(join(path, "CACHEDIR.TAG"), "latin1")); } catch { return false; } };

/** The folders the caller and its children were given: each session's own, as the first line of its file says. */
function givenTo(file: string): string[] {
	const scripts = join(artifacts(file), "subagent-scripts");
	let names: string[] = [];
	try { names = readdirSync(scripts).filter((n) => n.endsWith(".sh")); } catch { /* it launched none */ }
	const children = names.flatMap((n) => /^# Session: (.+)$/m.exec(readFileSync(join(scripts, n), "utf8"))?.[1] ?? []);
	return [file, ...children].flatMap((f) => sessionHeader(f)?.cwd ?? []);
}

/** Whether the command makes a worktree at `root`. The whole path must stand in it: after `git worktree add`, or as the one value of a variable that stands there alone (`W=/x; git worktree add $W`). */
function adds(command: unknown, root: string, home: string): boolean {
	if (typeof command !== "string") return false;
	const parts = command.replaceAll("\\\n", " ").split(/[;&|\n]+/), values = new Map<string, string>();
	const plain = (word: string) => word.replace(/^(["'])(.*)\1$/, "$2").replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, home);
	for (const part of parts) for (const [, name, value] of part.matchAll(/(?:^|\s)([A-Za-z_]\w*)=(\S+)/g)) values.set(name!, values.has(name!) ? "" : plain(value!));
	return parts.some((part) => /^\s*git\s+(?:-C\s+\S+\s+)?worktree\s+add\s+(.+)$/.exec(part)?.[1]!.split(/\s+/).map(plain)
		.map((w) => values.get(/^\$\{?(\w+)\}?$/.exec(w)?.[1] ?? "") ?? w).some((w) => w.startsWith("/") && physical(w) === root));
}
/** Whether the session of `file` made the worktree: its `.git` was born while a call ran that names it after `git worktree add` and ended well. A `-q` says nothing, and after a `;` a failed `add` ends well too. A fork holds its parent's calls with their times: those before its own first line are not its own. */
async function made(file: string, root: string, home: string): Promise<boolean> {
	const calls = new Map<string, number>(), born = lstatSync(join(root, ".git")).birthtimeMs;
	let begun: number | undefined;
	for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
		if (begun === undefined) { begun = Date.parse((JSON.parse(line) as { timestamp?: string }).timestamp ?? "") || 0; continue; }
		if (!line.includes("worktree add") && ![...calls.keys()].some((id) => line.includes(id))) continue;
		let row: { timestamp?: string; message?: { role?: string; toolCallId?: string; isError?: boolean; content?: unknown } };
		try { row = JSON.parse(line); } catch { continue; }
		const m = row.message, at = Date.parse(row.timestamp ?? "");
		if (m?.role === "assistant" && at >= begun && Array.isArray(m.content)) for (const c of m.content as { type?: string; id?: string; name?: string; arguments?: { command?: unknown } }[]) { if (c.type === "toolCall" && c.name === "bash" && c.id && adds(c.arguments?.command, root, home)) calls.set(c.id, at); }
		if (m?.role === "toolResult" && m.isError === false && calls.get(m.toolCallId ?? "")! <= born && born <= at) return true;
	}
	return false;
}
/** The session that was started in `root`; throws when one does not say where it was. pi keeps them in a folder for each working folder, or side by side in a folder a user chose. */
function startedIn(root: string, sessions: string, beside: string): string | undefined {
	const known = new Map<string, boolean>(), folders = new Set([beside, sessions, ...readdirSync(sessions, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(sessions, e.name))]);
	for (const folder of folders) for (const name of readdirSync(folder)) if (name.endsWith(".jsonl")) {
		const head = sessionHeader(join(folder, name));
		if (!head?.cwd) throw new Kept(`where the session of ${join(folder, name)} worked cannot be read`);
		if (!known.has(head.cwd)) known.set(head.cwd, under(physical(head.cwd), root));
		if (known.get(head.cwd)) return head.id;
	}
	return undefined;
}

/** The caller's folder that holds `dir`: a linked worktree, or a folder below the agent folder's `scratch`, where a repository of its own is the caller's too. */
async function ownRoot(dir: string, scratch: string, env: NodeJS.ProcessEnv): Promise<string> {
	if (!env.PI_SESSION_FILE) throw new Kept("this shell belongs to no pi session, so nothing is its own");
	// A given folder that is gone says nothing of the one it lay in.
	const given = givenTo(env.PI_SESSION_FILE).filter((g) => existsSync(g)), tree = checkoutOf(dir);
	const own = given.map(physical).find((g) => g !== scratch && under(g, scratch) && under(dir, g));
	if (own) return own;
	if (tree.kind === "linked" && given.some((g) => { const c = checkoutOf(g); return c.kind === "linked" && c.root === tree.root; })) return tree.root;
	if (tree.kind === "linked" && await made(env.PI_SESSION_FILE, tree.root, env.HOME || homedir())) {
		const other = startedIn(tree.root, sessionsDir(env), dirname(env.PI_SESSION_FILE));
		if (other) throw new Kept(`this session made ${tree.root}, but session ${other} was started in it`);
		return tree.root;
	}
	throw new Kept(tree.kind === "main" ? `it lies in the main checkout ${tree.root}, which is no session's own` : "it lies in no worktree or scratch folder that this session or a child of it was given, nor in a worktree that a command of this session made by its whole path");
}

/** Git ignores the folder and tracks nothing in it. Where its rules do not speak of the folder itself, outside a repository or in a folder that is ignored whole, a name a person uses too is no proof. */
async function ignored(dir: string, name: string): Promise<void> {
	const proven = !isPersonsName(name) || tagged(join(dir, name)) || BOX.test(basename(dir)); // in a box it was proven before
	let prefix: string;
	try {
		prefix = (await pruneGit(dir, ["rev-parse", "--show-prefix"])).replace(/\n$/, "");
	} catch (error) {
		if (!/not a git repository \(or any/.test((error as Error).message)) throw error;
		if (!proven) throw new Kept(`it is in no Git repository, where nothing proves that a folder named ${name} is a build's`);
		return;
	}
	// The whole list, compared here: after a rename that changed only the case, Git lists a path as it was, and its own `icase` knows ASCII only.
	const list = await pruneGit(dir, ["ls-files", "-z", "--full-name", "--", ":/"]), at = fold(prefix + name), tracked = list.split("\0").find((p) => { const f = fold(p); return f === at || f.startsWith(`${at}/`); });
	if (tracked) throw new Kept(`Git tracks files in it, as ${tracked}`);
	if (!list && await pruneGit(dir, ["rev-list", "-n", "1", "--all"])) throw new Kept("Git's index is empty or gone, so what it tracks is not known");
	const rules = await pruneGit(dir, ["check-ignore", "--", `./${name}/`, ...(prefix ? ["./"] : [])]).catch(() => { throw new Kept("Git does not ignore it"); });
	if (!proven && rules.trimEnd().includes("\n")) throw new Kept(`Git ignores all of ${dir}, so nothing proves that a folder named ${name} is a build's`);
	// A whitelist (`*`, then `!src/`) ignores what nobody spoke of. `-v` names a rule that takes a folder out too, so it does not answer whether Git ignores it.
	const rule = proven ? "" : (await pruneGit(dir, ["check-ignore", "-v", "--", `./${name}/`])).split("\t")[0]!.replace(/^.*:\d+:/, "");
	if (/^[*/]+$/.test(rule)) throw new Kept(`Git ignores it only by the rule ${rule}, so nothing proves that a folder named ${name} is a build's`);
}

/** The size on disk, once nothing in the folder is more than a build's: no repository, no other disk, no link out of `root` (a hand-made `npm link`; a virtual environment always links to its Python). */
export function measure(path: string, root: string): number {
	const disk = lstatSync(path).dev, twice = new Set<number>(), links = !/venv$/.test(basename(path)), rest = [path];
	if (lstatSync(dirname(path)).dev !== disk) throw new Kept("it is a disk of its own");
	let bytes = 0;
	for (let dir = rest.pop(); dir !== undefined; dir = rest.pop()) {
		const names = readdirSync(dir);
		if (names.includes(".git") || ["HEAD", "objects", "refs"].every((n) => names.includes(n))) throw new Kept(`a Git repository is in it: ${dir}`);
		for (const name of names) {
			const at = join(dir, name), stat = lstatSync(at);
			if (stat.dev !== disk) throw new Kept(`another disk is in it: ${at}`);
			if (links && stat.isSymbolicLink() && !under(resolve(dir, readlinkSync(at)), root)) throw new Kept(`${at} links out of ${root}`);
			if (stat.isDirectory()) rest.push(at);
			if (stat.nlink > 1 && !stat.isDirectory()) { if (twice.has(stat.ino)) continue; twice.add(stat.ino); }
			bytes += stat.blocks * 512;
		}
	}
	return bytes;
}

/** How many folders below a checkout are looked through for links; one more below a place, where a worktree's name may hold a slash. */
const DEEP = 3;
/** The first link outside a folder's own root that leads to it, into it, or to a folder of that root it lies in. `boxes` gets each box below such a root. */
async function linksTo(folders: readonly Folder[], places: readonly string[], boxes: Set<string>): Promise<Map<string, string>> {
	const found = new Map<string, string>(), seen = new Map<string, number>(), rest = places.map((p) => ({ dir: physical(p), deep: DEEP + 1 }));
	const near = (to: string) => folders.some((f) => under(fold(to), fold(f.path)) || under(fold(f.path), fold(to)));
	const follow = async (at: string) => {
		const text = await readlink(at).catch(() => undefined), to = text === undefined ? undefined : resolve(dirname(at), text);
		// What lies in a folder that is looked through is no link, or is followed itself; but one in a folder's own root counts for nothing there, so what leads on through it is followed here.
		if (to === undefined || (seen.has(dirname(to)) && !near(to) && !folders.some((f) => under(fold(to), fold(f.root))))) return;
		const end = await realpath(to).catch(() => physical(to));
		for (const f of folders) if (!under(at, f.root) && (under(end, f.path) || (under(f.path, end) && under(end, f.root)))) found.set(f.path, at);
	};
	const look = async (dir: string, deep: number) => {
		if ((seen.get(dir) ?? -1) >= deep) return;
		seen.set(dir, deep);
		const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (/^(ENOENT|ENOTDIR|EACCES|EPERM)$/.test(error.code ?? "")) return []; throw error; }); // gone, or another account's
		if (entries.some((e) => e.name === ".git")) seen.set(dir, (deep = Math.max(deep, DEEP)));
		const packages = basename(dir) === "node_modules" || basename(dir).startsWith("@");
		for (const e of entries) {
			const at = join(dir, e.name);
			if (!e.isDirectory() || e.name === ".git") continue;
			if (BOX.test(e.name) && folders.some((f) => under(at, f.root))) boxes.add(at);
			if (e.name === "node_modules" || (packages && e.name.startsWith("@"))) rest.push({ dir: at, deep: 0 });
			else if (deep > 0 && !packages && !isBuildName(e.name)) rest.push({ dir: at, deep: deep - 1 });
		}
		await Promise.all(entries.filter((e) => e.isSymbolicLink()).map((e) => follow(join(dir, e.name))));
	};
	// Some hundred worktrees and /tmp hold 300,000 folders. 64 are under way at any time, and every place has its turn, so that worktrees on a slow disk do not hold up the others.
	await new Promise<void>((done, failed) => {
		let going = 0, at = 0;
		const next = () => {
			if (at === rest.length && !going) done();
			while (at < rest.length && going < 64) { const r = rest[at++]!; going++; look(r.dir, r.deep).then(() => { going--; next(); }, (error) => { going = Infinity; failed(error); }); }
		};
		next();
	});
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

/** The first process that works in one of `folders`, has a file of it open, or names it in its command line, as a script run from it does. The first folder is there; another is its name before. */
export async function usersOf(folders: string[], platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
	// This process opens the folder: an answer that does not show that, by this very name, proves nothing of the others.
	const here = folders[0]!, fd = openSync(here, "r");
	let open: Map<number, Use>;
	try { open = await openFiles(platform); } finally { closeSync(fd); }
	if (!open.get(process.pid)?.paths.includes(here)) throw new Error(`the list of open files does not show ${here}, which is open`);
	const table = new Map((await ask("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="])).split("\n").flatMap((line) => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); return m ? [[Number(m[1]), { up: Number(m[2]), command: m[3]! }] as const] : []; }));
	if (!table.has(process.pid)) throw new Error("the process table does not show this process");
	const inside = (path: string) => folders.some((f) => path === f || path.startsWith(f + sep));
	// A command may spell the path through a link or in another case. A path with a space in it comes apart as words, so it is looked for as a whole too, on macOS without the `/private` that /tmp and /var leave out.
	const flat = folders.map(fold), whole = flat.map((f) => f.replace(/^\/PRIVATE(?=\/)/, "") + sep);
	const known = new Map<string, string | undefined>(); // the physical path of a word when it leads into a folder: thousands of words come again in many commands
	const led = (path: string) => { if (!known.has(path)) { const real = physical(path), at = fold(real); known.set(path, flat.some((f) => at === f || at.startsWith(f + sep)) ? real : undefined); } return known.get(path); };
	const words = (command: string, cwd = "/") => command.split(/[\s=:,'"]+/).flatMap((w) => (w && w[0] !== "-" && w.length < 4096 ? led(resolve(cwd, w)) ?? [] : []));
	const names = (command: string, cwd?: string) => { const text = fold(command); return whole.some((f) => text.includes(f)) || words(command, cwd).length > 0; };
	// What this was called from names the folder too, and so does a part of such a shell: these run from it only when they name a file of it, and not in the text of a `sh -c`.
	const runs = (command: string, cwd?: string) => !/^\S*sh\s+(-\S+\s+)*-\w*c\s/.test(command) && [...words(command, cwd), ...folders.flatMap((f) => command.split(f + sep).slice(1).map((rest) => join(f, rest.split(/[\s'"]/)[0]!)))].some((p) => statSync(p, { throwIfNoEntry: false })?.isFile());
	const callers = new Set<string>(), up = new Set<number>();
	for (let pid = process.pid, row = table.get(pid); row && !up.has(pid); pid = row.up, row = table.get(pid)) { callers.add(row.command); up.add(pid); }
	for (const pid of new Set([...open.keys(), ...table.keys()])) {
		const use = open.get(pid), command = table.get(pid)?.command ?? "";
		const why = use?.cwd && inside(use.cwd) ? "works in it" : use?.paths.some((p) => inside(p) && !(pid === process.pid && p === here)) ? "has a file of it open" : (callers.has(command) ? runs : names)(command, use?.cwd) ? "runs from it or names it" : undefined;
		if (why) return `process ${pid} (${basename(command.split(" ")[0]!) || "?"}) ${why}`;
	}
	return undefined;
}

/** Where links are looked for, whatever the folder. */
export const linkPlaces = (env: NodeJS.ProcessEnv) => [worktreeRoot(env), physical(join(dirname(stateDirOf(env)), "scratch")), join(env.HOME || homedir(), ".local", "share"), "/tmp"];

/** Deletes each of `paths` that passes all five points; `look`: says only what would happen. */
export async function tidy(paths: readonly string[], look: boolean, d: TidyDeps): Promise<Told[]> {
	const scratch = physical(join(dirname(stateDirOf(d.env)), "scratch")), users = d.users ?? ((folders) => usersOf(folders));
	const told = new Map<string, Told>(), keep = (path: string, error: unknown) => void told.set(path, { done: false, line: `kept ${path || '""'}: ${reasonOf(error)}` });
	const places = new Set(d.places ?? linkPlaces(d.env)), boxes = new Set<string>();
	const ids = idsOf(d.env), others = async () => (await d.sessions()).filter((s) => !ids.includes(s.id) && s.pid !== process.pid);
	let live: Promise<Session[]> | undefined, late: Promise<Session[]> | undefined;
	function alone(root: string, sessions: readonly Session[]): void {
		const other = sessions.find((s) => !s.cwd || under(physical(s.cwd), root));
		if (other) throw new Kept(other.cwd ? `another live session works in ${root}: ${other.name ?? other.id}` : `where the live session ${other.name ?? other.id} works is not known`);
	}

	async function judge(path: string): Promise<Folder> {
		const dir = dirname(path), name = basename(path), boxed = BOX.test(basename(dir)), beside = BESIDE.get(name), stat = lstatSync(path, { throwIfNoEntry: false });
		if (!boxed && !tagged(path) && (!isBuildName(name) || (beside && stat && !readdirSync(dir).some((n) => beside.test(n))))) throw new Kept(`no build makes a folder of this name${beside ? " here" : ""}`);
		if (stat && !stat.isDirectory()) throw new Kept(stat.isSymbolicLink() ? "it is a link" : "it is no folder");
		if (physical(path) !== path) throw new Kept(`the path goes through a link or has another spelling; the folder is ${physical(path)}`);
		const root = await ownRoot(dir, scratch, d.env);
		for (const box of boxesOf(path)) boxes.add(box);
		if (!stat) throw new Kept("it is not there");
		await ignored(dir, name);
		const sessions = await (live ??= others());
		alone(root, sessions);
		for (const s of sessions) { const c = checkoutOf(s.cwd!); if (c.kind !== "none") places.add(c.root); }
		const tree = checkoutOf(dir);
		if (tree.kind !== "none") for (const row of (await pruneGit(dir, ["worktree", "list", "--porcelain", "-z"])).split("\0")) if (row.startsWith("worktree ")) places.add(row.slice("worktree ".length));
		return { path, root, inode: stat.ino, bytes: measure(path, root) };
	}

	const asked = new Map(paths.map((p) => [p.trim() && resolve(d.cwd, p), p]));
	// A folder that lies in another one of the call goes or stays with it.
	const outer = (path: string) => [...asked.keys()].filter((p) => p && path && p !== path && under(path, p)).sort((a, b) => a.length - b.length)[0];
	const free: Folder[] = [], aside: (Folder & { now: string })[] = [];
	for (const [path, word] of asked) if (!outer(path)) try {
		if (word.split(/[\\/]/).includes("..")) throw new Kept('the path has ".." in it: name the folder itself');
		const folder = await judge(path), user = await users([path]);
		if (user) throw new Kept(user);
		free.push(folder);
	} catch (error) { keep(path, error); }

	let links: Promise<Map<string, string>> | undefined;
	for (const f of free) try {
		const link = (await (links ??= linksTo(free, [...places], boxes))).get(f.path);
		if (link) throw new Kept(`${link} links to it`);
		if (look) told.set(f.path, { done: true, line: `would delete ${f.path} (${sizeText(f.bytes)})` });
		else aside.push({ ...f, now: intoBox(f.path, aside.length) });
	} catch (error) { keep(f.path, error); }

	for (const f of aside) {
		try {
			const user = await users([f.now, f.path]);
			if (user) throw new Kept(user);
			alone(f.root, await (late ??= others()));
			if (lstatSync(f.now).ino !== f.inode) throw new Kept("another folder took its place");
			mkdirSync(d.stateDir, { recursive: true });
			appendFileSync(join(d.stateDir, "tidy.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), session: idsOf(d.env)[0], path: f.path, bytes: f.bytes })}\n`, { mode: 0o600 });
		} catch (error) {
			try { renameSync(f.now, f.path); dropBox(dirname(f.now)); keep(f.path, error); } catch (back) {
				const why = /^(ENOTEMPTY|EEXIST|ENOTDIR)$/.test((back as NodeJS.ErrnoException).code ?? "") ? "a new folder has its name" : `it could not go back (${(back as Error).message})`;
				keep(f.path, new Kept(`${reasonOf(error)}; ${why}, so it stays as ${f.now}`));
			}
			continue;
		}
		try {
			await rm(f.now, { recursive: true, maxRetries: 3 });
			for (const box of [dirname(f.now), dirname(f.path)]) dropBox(box);
			told.set(f.path, { done: true, line: `deleted ${f.path} (${sizeText(f.bytes)})` });
		} catch (error) { keep(f.path, new Kept(`it was deleted in part, and the rest is ${f.now}: ${(error as Error).message}`)); }
	}
	if (!look) for (const box of boxes) dropBox(box); // what a call left that was cut off at its very end
	return [...asked.keys()].map((path) => {
		const over = outer(path), { done, line } = told.get(over ?? path)!, left = path && leftOf(path);
		const own = over === undefined ? line : done ? `${look ? "would delete" : "deleted"} ${path} with ${over}` : `kept ${path}: it lies in ${line.slice("kept ".length)}`;
		return { done, line: own + (left && !line.includes(left) ? `; an earlier call left ${left}` : "") };
	});
}

/** `cli.mjs tidy [--look] PATH…`: exit 0 when every folder was deleted (or would be), 1 when one was kept, 2 for a usage error. */
export async function runTidy(argv: readonly string[], d: TidyDeps & { usage: string; out(text: string): void; err(text: string): void }): Promise<number> {
	const look = argv.includes("--look"), paths = argv.filter((a) => a !== "--look"), unknown = paths.find((p) => p.startsWith("-"));
	if (!paths.length || unknown) return (d.err(`${unknown ? `unknown option ${unknown}` : "tidy needs a path"}\n${d.usage}\n`), 2);
	const told = await tidy(paths, look, d);
	d.out(told.map((t) => `${t.line}\n`).join(""));
	return told.every((t) => t.done) ? 0 : 1;
}

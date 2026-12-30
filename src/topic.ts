import { chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parkedRoles } from './roles.ts';
import { checkText, clean, safeSession } from "./board.ts";
import { standIn } from "./boardtext.ts";
import { type MainPick, readMainPick } from "./host/main-launch.ts";
import { locateRepo, namedRepo } from "./procs/repo-location.ts";
import { lex } from "./procs/guard.ts";
import { historyOf, recordWrite, type TopicWrite, type WriteSource } from "./topichistory.ts";
import { type Disk, physical, realDisk, under } from "./procs/worktree.ts";

// One topic per main in `<state>/topics/` (docs/specs/2026-11-30-topic-mains.md). No pi registry: the server reads the same files.
export const TOPIC = { name: 40, scope: 160, repos: 8, entry: 300 } as const;
/** Who wrote the topic: a tower (settled), a session's own proposal at its promotion, or sb's derivation for a main that had none. */
export type TopicBy = "tower" | "proposed" | "derived";
export interface Topic { v: 1; session: string; name: string; scope: string; repos: string[]; by: TopicBy; at: number; pick?: MainPick; /** The tower identity that recorded it. */ tower?: string; why?: string; /** When the main last narrowed or reworded it itself (boss_topic). */ narrowed?: number; /** How many times the file was written over (0 the first record): an update names the one it read (F009). */ rev?: number }
/** What a caller gives: the three parts, each checked by `checkTopic`. */
export interface TopicInput { name?: unknown; scope?: unknown; repos?: unknown }

export const topicsDir = (stateDir: string) => join(stateDir, "topics");
/**
 * Who holds a topic, on every side (docs/specs/2026-11-30-topic-mains.md, Who holds one): a session in the net as a main whose kind is not integrator. A tower, a train, a member and an integrator hold none, so none
 * of them gets a topic derived, shown, recorded by tower_topic, or named as a route's candidate. A main's own pi adds what only it knows (no train, no tower run).
 */
export const holdsTopic = (m: { role?: string | null; duty?: string | null }) => m.role === "main" && m.duty !== "integrator";
const expand = (path: string) => (path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path);
const BAD = /[\p{Cc}\p{Cf}]/u;

/** One repos entry: an absolute path (`~` expands) or a repository's folder name with an optional app folder below it (`acme-app/apps/web`); anything else is refused. */
export function checkEntry(raw: unknown, at: number): string {
	if (typeof raw !== "string") throw new Error(`repos entry ${at} has to be text`);
	const t = raw.trim();
	if (!t || t.length > TOPIC.entry || BAD.test(t)) throw new Error(`repos entry ${at} has to be 1 to ${TOPIC.entry} characters with no control characters`);
	const path = expand(t);
	if (isAbsolute(path)) return resolve(path);
	if (t.startsWith(".") || t.includes("\\") || !/^[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)*$/.test(t)) throw new Error(`repos entry ${at} (${JSON.stringify(t)}) is neither an absolute path nor a repository name (name or name/app)`);
	return t;
}
/** The three parts of a topic, checked: name 1 to 40 characters, scope 1 to 160, repos 1 to 8 entries (doubles folded). */
export function checkTopic(input: TopicInput): Pick<Topic, "name" | "scope" | "repos"> {
	const name = checkText("topic name", input.name, TOPIC.name), scope = checkText("topic scope", input.scope, TOPIC.scope);
	return { name, scope, repos: checkRepos(input.repos) };
}
export function checkRepos(raw: unknown): string[] {
	if (!Array.isArray(raw) || !raw.length) throw new Error(`topic repos has to be a list of 1 to ${TOPIC.repos} entries`);
	const repos = [...new Set(raw.map((r, i) => checkEntry(r, i + 1)))];
	if (repos.length > TOPIC.repos) throw new Error(`topic repos has ${repos.length} entries; at most ${TOPIC.repos} fit`);
	return repos;
}

/** Where a path is as a repository: the checkout it is in, the repository that checkout belongs to (a linked worktree's main checkout), and the path inside it. None outside every git checkout. */
export interface RepoAt { root: string; repo: string; rel: string }
const targetAt = (path: string, disk: Disk) => locateRepo(expand(path), disk);
export function repoAt(path: string, disk: Disk = realDisk): RepoAt | undefined {
	return targetAt(path, disk)?.at;
}
const insideRel = (rel: string, base: string) => base === "" || rel === base || rel.startsWith(`${base}/`);

/** Whether a topic entry covers `path`: the same repository and inside the entry's folder; a name, a repository of that folder name (and its app folder); a folder in no checkout, a path below it. */
function coversTarget(entry: string, path: string, disk: Disk, location: ReturnType<typeof targetAt>): boolean {
	const target = location?.at;
	if (isAbsolute(entry)) {
		const e = repoAt(entry, disk);
		if (!e) return under(physical(path), physical(entry));
		return target !== undefined && target.repo === e.repo && insideRel(target.rel, e.rel);
	}
	const [name, ...sub] = entry.split("/");
	return !!location && insideRel(location.at.rel, sub.join("/")) && namedRepo(location, name!, disk);
}
export const covers = (entry: string, path: string, disk: Disk = realDisk) => coversTarget(entry, path, disk, targetAt(path, disk));
export const topicCovers = (topic: Pick<Topic, "repos">, path: string, disk: Disk = realDisk) => {
	const target = targetAt(path, disk);
	return topic.repos.some((e) => coversTarget(e, path, disk, target));
};
/** How an entry reads on the board and in a refusal: a path as its repository's folder name and app folder, a name as given. */
export function entryName(entry: string, disk: Disk = realDisk): string {
	if (!isAbsolute(entry)) return entry;
	const at = repoAt(entry, disk);
	return at ? [basename(at.repo), at.rel].filter(Boolean).join("/") : entry;
}
/** The folder a target is: the path, or the folder of a file. A refusal names it and routes it, its app folder kept (F003: never the whole repository). */
export const placeOf = (path: string, disk: Disk = realDisk) => ((p) => (disk.kind(p) === "file" ? dirname(p) : p))(physical(expand(path)));
/** A target path as a refusal names it: its repository's folder name and the folder inside it (`ttt/apps/web`), or the path when it is in no checkout. */
export const targetName = (path: string, disk: Disk = realDisk) => ((at) => (at ? [basename(at.repo), at.rel].filter(Boolean).join("/") : path))(repoAt(placeOf(path, disk), disk));

/**
 * The paths a command or an anchor names: a word that starts with `/` or `~/`, and the word after `cd`, `pushd`, `-C`, `--prefix`, `--cwd`, or `--dir` (or `--prefix=…`), resolved against `cwd`.
 * A relative word elsewhere is the caller's own folder. Best effort, as the removal guard's words are.
 */
export function pathsIn(text: string, cwd: string): string[] {
	const words = lex(text, false).flatMap((t) => ("word" in t ? [t.word] : []));
	const out = new Set<string>();
	const add = (w: string | undefined) => {
		if (!w || w.startsWith("$") || w.includes("://")) return;
		const p = expand(w.replace(/[),;:'"`]+$/, ""));
		if (p) out.add(resolve(cwd, p));
	};
	words.forEach((w, i) => {
		const flag = /^(--prefix|--cwd|--dir)=(.+)$/.exec(w);
		if (flag) return add(flag[2]);
		if (w.startsWith("/") || w.startsWith("~/")) return add(w);
		if (["cd", "pushd", "-C", "--prefix", "--cwd", "--dir"].includes(words[i - 1] ?? "") && w !== "-") add(w);
	});
	return [...out];
}
/** The folders a task targets: its `metadata.cwd`, and the paths its anchor names, read in that folder (else the main's). Here, not in topicgate.ts, so the server reaches it (fork.ts) without pi's packages. */
export function taskTargets(t: Record<string, unknown>, cwd: string): string[] {
	const meta = typeof t.metadata === "object" && t.metadata !== null && !Array.isArray(t.metadata) ? (t.metadata as Record<string, unknown>) : {};
	const at = typeof meta.cwd === "string" && meta.cwd ? resolve(cwd, expand(meta.cwd)) : undefined;
	return [...new Set([...(typeof t.anchor === "string" ? pathsIn(t.anchor, at ?? cwd) : []), ...(at ? [at] : [])])];
}

/**
 * The topic of a main that has none (the migration, and a main promoted without one): its name (else `main of <tab>`; never pi-intercom's stand-in for a session with no name yet), a scope that says sb derived it, and the repositories of its folder and of the paths its open
 * todos already target. A folder in no checkout stands for itself.
 */
export function deriveTopic(o: { session: string; name?: string; tab?: string; cwd: string; paths?: readonly string[]; now: number }, disk: Disk = realDisk): Topic {
	const name = clean(standIn(o.name ?? "") ? "" : o.name, TOPIC.name) || clean(`main of ${o.tab || o.session.slice(0, 8)}`, TOPIC.name);
	const repos: string[] = [];
	for (const path of [o.cwd, ...(o.paths ?? [])]) {
		const at = repoAt(path, disk), entry = at ? at.repo : path === o.cwd ? physical(o.cwd) : undefined;
		if (entry && !repos.includes(entry) && repos.length < TOPIC.repos) repos.push(entry);
	}
	return { v: 1, session: o.session, name, scope: "provisional: derived by sb from this main's name, folder and open todos", repos, by: "derived", at: o.now };
}

const fileOf = (dir: string, session: string) => join(dir, `${session}.json`);
/** The topic of `session`, or none: a file that fails the structure check is none. */
export function readTopic(dir: string, session: string, history?: (rows: TopicWrite[]) => void, read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"))): Topic | undefined {
	if (!safeSession(session)) return undefined;
	try {
		const raw = read(fileOf(dir, session)) as Record<string, unknown>;
		if (raw?.v !== 1 || raw.session !== session || typeof raw.at !== "number" || (raw.by !== "tower" && raw.by !== "proposed" && raw.by !== "derived")) return undefined;
		const parts = checkTopic(raw), pick = readMainPick(raw.pick);
		const topic: Topic = { v: 1, session, ...parts, by: raw.by, at: raw.at, ...(pick && { pick }), ...(typeof raw.tower === "string" ? { tower: clean(raw.tower, 128) } : {}), ...(typeof raw.why === "string" ? { why: clean(raw.why, 200) } : {}), ...(typeof raw.narrowed === "number" ? { narrowed: raw.narrowed } : {}), ...(Number.isSafeInteger(raw.rev) && (raw.rev as number) > 0 ? { rev: raw.rev as number } : {}) };
		history?.(historyOf(raw.writes, topic));
		return topic;
	} catch {
		return undefined;
	}
}
/** Every topic in the folder that passes the check, by session. */
export function readTopics(dir: string, history?: (rows: TopicWrite[]) => void): Map<string, Topic> {
	let names: string[] = [];
	try { names = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { /* no topics yet */ }
	return new Map(names.flatMap((n) => ((t) => (t ? [[t.session, t] as const] : []))(readTopic(dir, n.slice(0, -5), history))));
}
/** The version of a topic as read: its `rev`, 0 for a first record, -1 for none. An update names it, and is refused when the file moved on meanwhile. */
export const revOf = (t: Topic | undefined) => (t ? (t.rev ?? 0) : -1);
/** A topic that changed between the read and the write: its writer reads it again. */
export class TopicConflict extends Error {}
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Whether the process `pid` still runs (a signal 0 reaches it, or exists but is not ours to signal). */
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
interface LockOwner { pid: number; token: string }
const ownerOf = (lock: string): LockOwner | undefined => {
	try {
		const o = JSON.parse(readFileSync(join(lock, "owner"), "utf8")) as LockOwner;
		return Number.isSafeInteger(o.pid) && o.pid > 0 && typeof o.token === "string" ? o : undefined;
	} catch { return undefined; }
};
const sameOwner = (a: LockOwner | undefined, b: LockOwner) => a?.pid === b.pid && a.token === b.token;
/** Publish the folder and owner in one rename. Only take over from an exited process, never for age (F009); a live writer may pause indefinitely. */
export function withTopicLock<T>(file: string, fn: () => T): T {
	const lock = `${file}.lock`, token = randomUUID(), owner = JSON.stringify({ pid: process.pid, token } satisfies LockOwner);
	// Move before unlinking `owner`: a writer can rename over an empty folder. Restore a replacement raced in by an older taker.
	const retire = (held?: LockOwner) => {
		const gone = `${lock}.${token}.${held ? "gone" : "old"}`;
		renameSync(lock, gone);
		if (held && !sameOwner(ownerOf(gone), held)) renameSync(gone, lock);
		else rmSync(gone, { recursive: true, force: true });
	};
	for (let i = 0; ; i++) {
		const made = `${lock}.${token}.new`;
		mkdirSync(made, { mode: 0o700 });
		writeFileSync(join(made, "owner"), owner, { mode: 0o600 });
		try { renameSync(made, lock); break; } catch (error) {
			rmSync(made, { recursive: true, force: true });
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
		}
		const held = ownerOf(lock);
		if (held && !alive(held.pid)) {
			// Serialize the recheck and rename so no taker opens a gap under a live successor. A crashed taker's lock recovers the same way.
			withTopicLock(`${file}.break`, () => { if (sameOwner(ownerOf(lock), held)) retire(held); });
			continue;
		}
		if (i >= 300) throw new Error(`The topic file ${basename(file)} stays locked by process ${held?.pid ?? "unknown"}; try again`);
		pause(10);
	}
	try { return fn(); } finally { if (ownerOf(lock)?.token === token) retire(); }
}
const locked = withTopicLock;
/**
 * Writes a topic in a folder only this user opens, so a reader sees the old file or the new one whole (F009). `exclusive` (sb's derivation) publishes a first record only where no file is, by a hard link of a whole
 * temporary file, so it never replaces a tower's record that landed meanwhile and is never seen half written; it returns the topic that stands. `expect` (an update) is the version its writer read (`revOf`): the
 * write is refused with a TopicConflict when the file moved on meanwhile. Without either, the write replaces what is there.
 */
export function writeTopic(dir: string, topic: Topic, o: { exclusive?: boolean; expect?: number; source?: WriteSource } = {}): Topic {
	if (!safeSession(topic.session)) throw new Error("This session has no id a topic file can be named for");
	const parts = checkTopic(topic), { rev: _rev, ...rest } = topic;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	try { chmodSync(dir, 0o700); } catch { /* a file system without modes */ }
	const file = fileOf(dir, topic.session), temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	const put = (whole: Topic & { writes?: TopicWrite[] }) => writeFileSync(temp, `${JSON.stringify(whole)}\n`, { mode: 0o600 });
	// The first record goes under the same lock as every update (review F009): a tower that read "no record" and writes in the lock is never overtaken by a derivation landing before its rename.
	if (o.exclusive) return locked(file, () => {
		const now = readTopic(dir, topic.session);
		if (now) return now;
		const whole: Topic = { ...rest, ...parts };
		try {
			put(whole);
			linkSync(temp, file);
			return whole;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			return readTopic(dir, topic.session) ?? whole;
		} finally {
			rmSync(temp, { force: true });
		}
	});
	return locked(file, () => {
		let writes: TopicWrite[] = [];
		const now = readTopic(dir, topic.session, (rows) => { writes = rows; });
		if (o.expect !== undefined && revOf(now) !== o.expect) throw new TopicConflict(`The topic of ${topic.session.slice(0, 8)} changed meanwhile${now ? ` (now ${now.by === "tower" ? "the tower's record" : now.by}, «${now.name}»)` : ""}: read it again and retry`);
		const whole: Topic = { ...rest, ...parts, ...(now ? { rev: revOf(now) + 1 } : {}), ...(now?.pick && { pick: now.pick }) };
		try {
			if (o.source) writes = recordWrite(writes, now, whole, o.source);
			put({ ...whole, writes });
			renameSync(temp, file);
		} catch (error) {
			rmSync(temp, { force: true });
			throw error;
		}
		return whole;
	});
}
/**
 * A topic sb derived, under the name its main has now; the same object when nothing changes. A tower's record and a proposal are never touched, nor one the main reworded or narrowed itself, unless it still carries the
 * stand-in name, which nobody worded, and the main's own name is known. A name that is only the session's id says nothing.
 */
export function named(t: Topic, name: string | undefined): Topic {
	const bad = standIn(t.name), given = clean(name, TOPIC.name), known = given && !standIn(given) && !t.session.startsWith(given) ? given : "";
	const now = known || (bad ? `main of ${t.session.slice(0, 8)}` : t.name);
	return t.by !== "derived" || now === t.name || (t.narrowed !== undefined && !(bad && known)) ? t : { ...t, name: now };
}
/** `named`, written. Its age stays (`purgeTopics` counts from it), and a record that lands meanwhile wins. */
export function followName(dir: string, t: Topic, name: string | undefined): Topic {
	const next = named(t, name);
	if (next === t) return t;
	try { return writeTopic(dir, next, { expect: revOf(t) }); } catch { return readTopic(dir, t.session) ?? t; }
}
/** The server's minute look (deadwatch.ts): a parked main runs no turn that would correct its own file, nor does an idle one. `names`: by session, those sb knows. */
export function followNames(dir: string, names: ReadonlyMap<string, string>): void {
	for (const t of readTopics(dir).values()) followName(dir, t, names.get(t.session));
}
/** Deletes the topic files of sessions that are not live and that nobody wrote for a week. Beside `followNames` the one write to another main's file, and it only removes what ran out. */
export function purgeTopics(dir: string, live: ReadonlySet<string>, now: number): void {
	const parked = new Set(parkedRoles(dirname(dir), now).map(r => r.park.session));
	for (const t of readTopics(dir).values()) if (!live.has(t.session) && !parked.has(t.session) && now - Math.max(t.at, t.narrowed ?? 0) > 7 * 24 * 3600_000) rmSync(fileOf(dir, t.session), { force: true });
}

/** A main's own change (boss_topic): a new name or scope, and repos only within the ones it has; a repo it lacks is the tower's to add. Returns the topic, or the entries it would widen by. */
export function narrowTopic(now: Topic, input: TopicInput, at: number, disk: Disk = realDisk): { topic: Topic } | { widens: string[] } {
	const name = input.name === undefined ? now.name : checkText("topic name", input.name, TOPIC.name);
	const scope = input.scope === undefined ? now.scope : checkText("topic scope", input.scope, TOPIC.scope);
	const repos = input.repos === undefined ? now.repos : checkRepos(input.repos);
	// An entry narrows when the topic already covers it: a path inside one of its folders, or a name one of its entries already names. Anything else would widen it.
	const widens = repos.filter((r) => !now.repos.includes(r) && !(isAbsolute(r) ? topicCovers(now, r, disk) : now.repos.some((e) => !isAbsolute(e) && (r === e || r.startsWith(`${e}/`)))));
	if (widens.length) return { widens };
	return { topic: { ...now, name, scope, repos, narrowed: at } };
}

/** The topic as a board row and a brief show it: the name, the scope, the repos by name, and whether it is still provisional (not the tower's). */
export function topicView(t: Topic, disk: Disk = realDisk): { name: string; scope: string; repos: string[]; provisional?: "derived" | "proposed" } {
	return { name: t.name, scope: t.scope, repos: t.repos.map((r) => entryName(r, disk)), ...(t.by !== "tower" ? { provisional: t.by } : {}) };
}
/** One line: `«name» (repos a, b)`, with `[provisional]` when it is. */
export const topicLine = (t: Topic, disk: Disk = realDisk) => `«${t.name}» (${topicView(t, disk).repos.join(", ")})${t.by !== "tower" ? ` [provisional: ${t.by}]` : ""}`;
const cut80 = (s: string) => (Array.from(s).length > 80 ? `${Array.from(s).slice(0, 79).join("")}…` : s);
/** The topic with its scope, as a tower run reads it to judge fit (docs/specs/2026-12-11-tower-dispatch.md C4): `«name»: <scope, 80 characters> (repos)`. */
export const topicScoped = (t: Topic, disk: Disk = realDisk) => `«${t.name}»: ${cut80(t.scope)} (${topicView(t, disk).repos.join(", ")})${t.by !== "tower" ? ` [provisional: ${t.by}]` : ""}`;
/** Whether a topic entry is narrower than a repository root: a path below a checkout's top, or a name with an app folder. A root, a bare name, or a folder in no checkout is not (M6). */
export const entryNarrow = (entry: string, disk: Disk = realDisk) => (isAbsolute(entry) ? !!repoAt(entry, disk)?.rel : entry.includes("/"));

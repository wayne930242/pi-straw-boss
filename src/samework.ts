import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { clean } from "./boardtext.ts";
import { agoText } from "./boardview.ts";
import { newestCommit } from "./branchtip.ts";
import { capDir, type MainCap, readCaps } from "./capacity.ts";
import { repoOf } from "./gitdir.ts";
import type { Session } from "./intercom/session.ts";
import { ticketKey } from "./owner.ts";
import { capacityHits } from "./ownersources.ts";
import { holdsFor, lineageOf } from "./pool/lineage.ts";
import { poolKey } from "./pool/store.ts";
import { localConfig } from "./procs/gitconfig.ts";
import { checkoutOf, physical, realDisk, under } from "./procs/worktree.ts";
import { readRecords } from "./roles.ts";
import { idOfFile } from "./stragglerscan.ts";
import type { Kit } from "./state.ts";
import { type BoundRow, readBound } from "./ticketindex.ts";
import { ledgerOfBranch, ledgerSteps } from "./todo/replay.ts";

// Two agents about to do the same work (docs/how-it-works.md, "Two mains on the same work"): a line to the one who starts a todo, and one to the one who claims work that has a branch already. Notes only: they refuse nothing and wake
// nobody. The capacity files say who has what in progress; the session list, the role records and git are read only once one of them matches, and what does not read gives no note.

const SAME = "straw-boss-same-work", GIT_MS = 2000, LINES = 3;
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObject(v) ? v : {});
const boundOf = (task: Json): BoundRow | undefined => readBound([{ ...obj(obj(task.metadata).boundBranch), todo: task.id ?? 1 }])[0];
/** The repository a binding names, as its git common dir. A launch stores that dir itself; a submodule's lies inside its superproject's, so it is not looked for from there up. */
const repoAt = (repo: string) => repoOf(repo, ["HEAD", "objects"].every((f) => existsSync(join(repo, f))) ? repo : undefined);
/** What a todo is work on: its ticket, and its branch in its repository, as they are compared. */
function worksOn(task: Json) {
	const ticket = ticketKey(obj(task.metadata).ticket), bound = boundOf(task), repo = bound && repoAt(bound.repo);
	return { ticket, branch: repo ? { repo, ref: bound!.ref } : undefined, keys: [...(ticket ? [ticket] : []), ...(repo ? [`${repo} ${bound!.ref}`] : [])] };
}
const onBranch = (c: MainCap, b: { repo: string; ref: string }) => c.bound?.find((x) => x.ref === b.ref && repoAt(x.repo) === b.repo);
/** What the claim's note reads besides git; the opener has no kit (opener.ts). `me`: who takes the work. */
export interface Look { guiDir: string; now: number; me: string; sessions(): Promise<Session[]> }
export const lookOf = ({ guiDir, cfg, me, s }: Kit): Look => ({ guiDir, now: cfg.now(), me: me(), sessions: () => s.c.listSessions() });
/** The other mains' files. One that handed over lists no work. */
const others = ({ guiDir, now, me }: Look) => readCaps(capDir(join(guiDir, "board")), now, true).filter((c) => c.session !== me);
const nameOf = (x: Session) => `${clean(x.name, 40) || "a session"} (${x.id.slice(0, 8)})`;

/** Whether this session was told of `other` on this work in the present stretch, which lasts while a todo of the list on it is in progress. */
function told({ guiDir, s }: Kit, key: string, other: string): boolean {
	const entries = s.branch(), step = ledgerSteps();
	if (!entries.some((e) => obj(e).customType === SAME)) return false;
	let on = false, said = false;
	for (const e of entries) {
		const tasks = step(e)?.tasks, { customType, data } = obj(e);
		if (tasks) { const now = tasks.some((t) => t.status === "in_progress" && worksOn(t).keys.includes(key)); said &&= now || !on; on = now; }
		else if (customType === SAME && obj(data).key === key && typeof obj(data).other === "string") said ||= holdsFor(guiDir, obj(data).other as string, other);
	}
	return said;
}

/** Who else has the work of `task` in progress, a line each. `asking`: what the other calls of this block are reading now, so that two starts on one work say it once and neither waits for the other. */
async function startNotes(kit: Kit, task: Json, cwd: string, asking: Set<string>): Promise<string[]> {
	if (Array.isArray(task.returned) && task.returned.length) return []; // it came back with its car
	const { ticket, branch } = worksOn(task), found = others(lookOf(kit)).flatMap((c) => {
		// A ticket alone may be a todo that only follows or decides it: somebody builds where it has a branch or a running worker. Both lists hold only todos in progress.
		const rows = ticket ? capacityHits(c.session, c, ticket).filter((h) => h.match === "ticket").map((h) => ({ h, todo: Number(h.evidence[0]?.todo) })).map((r) => ({ ...r, bound: c.bound?.find((b) => b.todo === r.todo) })) : [];
		const hit = rows.find((d) => d.bound) ?? rows.find((d) => c.worked?.includes(d.todo)), at = branch && onBranch(c, branch);
		return hit ? [{ c, key: ticket!, child: c.worked?.includes(hit.todo) ? hit.h.child?.name : undefined, at: hit.bound ?? at }] : at ? [{ c, key: `${branch!.repo} ${branch!.ref}`, child: undefined, at }] : [];
	}).map((h) => ({ ...h, id: `${h.c.session} ${h.key}` }));
	if (!found.length) return [];
	const own = ownOf(kit, task), hits = found.filter((h) => !asking.has(h.id) && !own(h.c.session)); // its own first: a start that will say nothing keeps no other from saying it
	if (!hits.length) return [];
	for (const h of hits) asking.add(h.id);
	try { return await linesOf(kit, task, cwd, ticket, hits); } finally { for (const h of hits) asking.delete(h.id); }
}
/** Whose work is this main's own: a successor either way, the list the todo came from and whoever took that over, and a main this one opened or was opened by. */
function ownOf({ guiDir, s, me }: Kit, task: Json): (id: string) => boolean {
	const self = me(), from = obj(task.origin).session, records = readRecords(guiDir), openerOf = (id: string) => records.find((r) => idOfFile(r.record.file) === id)?.record.openedBy;
	return (id) => holdsFor(guiDir, id, self) || holdsFor(guiDir, self, id) || (typeof from === "string" && lineageOf(guiDir, from).includes(id)) || [[openerOf(id), self], [s.openedBy ?? openerOf(self), id]].some(([opener, by]) => opener !== undefined && holdsFor(guiDir, opener, by!));
}
interface Match { c: MainCap; key: string; child?: string; at?: BoundRow }
async function linesOf(kit: Kit, task: Json, cwd: string, ticket: string | undefined, hits: readonly Match[]): Promise<string[]> {
	const { cfg, s, pi } = kit, sessions = await s.c.listSessions(), out: string[] = [];
	for (const { c, key, child, at } of hits) {
		const live = sessions.find((x) => x.id === c.session);
		// A bare number is a ticket of one project only, and the file does not say which.
		if (!live || (/^\W?\d+$/.test(key) && !(live.cwd && poolKey(live.cwd).key === poolKey(cwd).key)) || told(kit, key, c.session)) continue;
		const tip = at && (await newestCommit(at.repo, at.ref, GIT_MS));
		if (at && tip === undefined) continue;
		const where = at ? `on branch ${at.ref} (${tip ? `last commit ${tip.sha}, ${agoText(cfg.now() - tip.at)}` : "gone here"})` : "with no branch noted";
		out.push(`sb: ${nameOf(live)} has ${key === ticket ? clean(obj(task.metadata).ticket, 40) : "a todo on the same branch"} in progress too${child ? `, by ${child}` : ""}, ${where}. Ask them first with call_peer ${JSON.stringify({ to: "main", of: c.session, message: "…" })}, or go on.`);
		pi.appendEntry(SAME, { key, other: c.session });
		if (out.length === LINES) break;
	}
	return out;
}

/** The todo this call started: set in progress, or given to a worker. */
function started(event: { toolName: string; input?: unknown; details?: unknown }, tasks: readonly Json[]): Json | undefined {
	const input = obj(event.input), details = obj(event.details);
	if (event.toolName === "todo") return input.action === "update" && input.status === "in_progress" && !details.error ? tasks.find((t) => t.id === input.id && t.status === "in_progress") : undefined;
	if (event.toolName !== "subagent" || details.status !== "started" || typeof input.item !== "string") return undefined;
	const item = input.item, n = /^[0-9a-f]{8}#(\d+)$/i.exec(item)?.[1];
	return tasks.find((t) => (t.status === "pending" || t.status === "in_progress") && (n ? t.id === Number(n) : t.uid === item));
}
/** `off`: a teammate's turn or a tower run, which hears nothing of this computer's mains. */
export function registerSameWork(kit: Kit, off: () => boolean): void {
	const { pi, s, cfg, role } = kit, asking = new Set<string>();
	pi.on("tool_result", async (event, ctx) => {
		if (event.isError || (event.toolName !== "todo" && event.toolName !== "subagent") || role() !== "main" || s.isTrain || off()) return;
		const task = started(event, ledgerOfBranch(s.branch())?.tasks ?? []), notes = task ? await startNotes(kit, task, ctx?.cwd ?? cfg.cwd(), asking).catch(() => []) : [];
		if (notes.length) return { content: [...event.content, { type: "text" as const, text: notes.join("\n") }], structuredContent: event.structuredContent };
	});
}

const headIn = (gitdir: string) => { try { return /^ref: refs\/heads\/(.+?)\s*$/.exec(readFileSync(join(gitdir, "HEAD"), "utf8"))?.[1]; } catch { return undefined; } };
/** The branch a folder has checked out, when it is a linked worktree. */
const headOf = (folder: string) => ((c) => (c.kind === "linked" ? headIn(resolve(c.root, c.gitdir)) : undefined))(checkoutOf(folder));
/** The checkouts git lists for a repository, each with its branch: its own folder (a bare one has no index), then the linked worktrees, which stay listed when their folder is gone. */
function checkouts(repo: string): { folder: string; ref?: string }[] {
	const own = !existsSync(join(repo, "index")) ? undefined : localConfig(repo, realDisk).worktree ?? (basename(repo) === ".git" ? ".." : undefined), admin = join(repo, "worktrees");
	return [...(own ? [{ folder: resolve(repo, own), ref: headIn(repo) }] : []), ...(existsSync(admin) ? readdirSync(admin) : []).flatMap((name) => {
		const dir = join(admin, name);
		try { return [{ folder: dirname(resolve(dir, readFileSync(join(dir, "gitdir"), "utf8").trim())), ref: headIn(dir) }]; } catch { return []; }
	})];
}
/** A word for a POSIX shell: a path or a branch may hold what a shell reads. */
const word = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
/** What work that a main takes, and that names a branch or a worktree, left there; none when git or the session list does not answer. */
export const claimNote = (look: Look, task: Json, cwd: string): Promise<string | undefined> => begun(look, task, cwd).catch(() => undefined);
async function begun(look: Look, task: Json, cwd: string): Promise<string | undefined> {
	const md = obj(task.metadata), bound = boundOf(task), folder = [obj(md.boundBranch).worktree, ...(bound ? [] : [md.cwd])].find((f): f is string => typeof f === "string" && f !== "" && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(f)); // a folder with a line break would write lines of its own
	const there = folder !== undefined && existsSync(folder), head = there ? headOf(folder) : undefined, ref = bound?.ref ?? head, repo = bound ? repoAt(bound.repo) : folder && repoOf(folder);
	if (!ref || !repo || (there && !head)) return undefined;
	const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS), look.sessions()]);
	if (!tip) return undefined;
	// git adds no worktree for a branch that is checked out, nor at a path it still lists.
	const kept = !folder || head === ref ? [] : checkouts(repo).filter((c) => c.ref === ref || physical(c.folder) === physical(folder)), at = head === ref ? folder : kept.find((c) => c.ref === ref && existsSync(c.folder))?.folder;
	const busy = new Set(others(look).flatMap((c) => (onBranch(c, { repo, ref }) ? [c.session] : []))), root = at && physical(at);
	const who = sessions.filter((x) => x.id !== look.me && (busy.has(x.id) || (root && x.cwd && under(physical(x.cwd), root)))).slice(0, LINES).map(nameOf);
	const add = () => `git worktree add ${word(folder!)} ${word(ref)}${repo === repoOf(cwd) ? "" : ` (in ${repo})`}`;
	const place = !folder ? "" : at === folder ? `, in ${folder}` : `; its folder ${folder} ${there ? "has another branch now" : "is gone"}${at ? ` and ${ref} is checked out in ${at}` : there ? "" : kept.length ? `, but git still lists a worktree at ${kept[0]!.folder}. If it was moved: git worktree repair <its new path>. If it is gone: git worktree remove ${word(kept[0]!.folder)}, then ${add()}` : ` and the branch is kept: ${add()}`}`;
	const last = `(last commit ${tip.sha}, ${agoText(look.now - tip.at)})`;
	return `sb: ${bound ? `This work was begun before, on branch ${ref} ${last}${place}` : `Its folder ${folder} is on branch ${ref} ${last}`}. ${who.length ? `${who.join(", ")} work${who.length > 1 ? "" : "s"} there now.` : "Nobody works there now."} Look there first instead of starting anew.`;
}

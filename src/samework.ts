import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clean } from "./boardtext.ts";
import { agoText } from "./boardview.ts";
import { newestCommit } from "./branchtip.ts";
import { capDir, type MainCap, readCaps } from "./capacity.ts";
import { repoOf } from "./gitdir.ts";
import type { Session } from "./intercom/session.ts";
import { ticketKey } from "./owner.ts";
import { capacityHits } from "./ownersources.ts";
import { holdsFor } from "./pool/lineage.ts";
import { poolKey } from "./pool/store.ts";
import { checkoutOf, physical, under } from "./procs/worktree.ts";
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
/** What a todo is work on: its ticket, and its branch in its repository, as they are compared. */
function worksOn(task: Json) {
	const ticket = ticketKey(obj(task.metadata).ticket), bound = boundOf(task), repo = bound && repoOf(bound.repo);
	return { ticket, branch: repo ? { repo, ref: bound!.ref } : undefined, keys: [...(ticket ? [ticket] : []), ...(repo ? [`${repo} ${bound!.ref}`] : [])] };
}
const onBranch = (c: MainCap, b: { repo: string; ref: string }) => c.bound?.find((x) => x.ref === b.ref && repoOf(x.repo) === b.repo);
/** The other mains' files. One that handed over lists no work. */
const others = ({ guiDir, cfg, me }: Kit) => readCaps(capDir(join(guiDir, "board")), cfg.now(), true).filter((c) => c.session !== me());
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

/** Who else has the work of `task` in progress, a line each. */
async function startNotes(kit: Kit, task: Json, cwd: string): Promise<string[]> {
	const { guiDir, cfg, s, me, pi } = kit, self = me(), { ticket, branch } = worksOn(task);
	if (task.origin || (Array.isArray(task.returned) && task.returned.length)) return []; // it came from another list, or came back
	const hits = others(kit).flatMap((c) => {
		// A ticket alone may be a todo that only follows or decides it: somebody builds where it has a branch or a running worker. Both lists hold only todos in progress.
		const rows = ticket ? capacityHits(c.session, c, ticket).filter((h) => h.match === "ticket").map((h) => ({ h, todo: Number(h.evidence[0]?.todo) })).map((r) => ({ ...r, bound: c.bound?.find((b) => b.todo === r.todo) })) : [];
		const hit = rows.find((d) => d.bound) ?? rows.find((d) => c.worked?.includes(d.todo)), at = branch && onBranch(c, branch);
		return hit ? [{ c, key: ticket!, child: hit.h.child?.name, at: hit.bound ?? at }] : at ? [{ c, key: `${branch!.repo} ${branch!.ref}`, child: undefined, at }] : [];
	});
	if (!hits.length) return [];
	const sessions = await s.c.listSessions(), records = readRecords(guiDir), openerOf = (id: string) => records.find((r) => idOfFile(r.record.file) === id)?.record.openedBy;
	const own = (id: string) => holdsFor(guiDir, id, self) || [[openerOf(id), self], [s.openedBy ?? openerOf(self), id]].some(([opener, by]) => opener !== undefined && holdsFor(guiDir, opener, by!));
	const out: string[] = [];
	for (const { c, key, child, at } of hits) {
		const live = sessions.find((x) => x.id === c.session);
		// A bare number is a ticket of one project only, and the file does not say which.
		if (!live || own(c.session) || (/^\W?\d+$/.test(key) && !(live.cwd && poolKey(live.cwd).key === poolKey(cwd).key)) || told(kit, key, c.session)) continue;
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
	const { pi, s, cfg, role } = kit;
	pi.on("tool_result", async (event, ctx) => {
		if (event.isError || (event.toolName !== "todo" && event.toolName !== "subagent") || role() !== "main" || s.isTrain || off()) return;
		const task = started(event, ledgerOfBranch(s.branch())?.tasks ?? []), notes = task ? await startNotes(kit, task, ctx?.cwd ?? cfg.cwd()).catch(() => []) : [];
		if (notes.length) return { content: [...event.content, { type: "text" as const, text: notes.join("\n") }], structuredContent: event.structuredContent };
	});
}

/** The branch a folder has checked out, when it is a linked worktree. */
function headOf(folder: string): string | undefined {
	const c = checkoutOf(folder);
	if (c.kind !== "linked") return undefined;
	try { return /^ref: refs\/heads\/(.+?)\s*$/.exec(readFileSync(join(c.gitdir, "HEAD"), "utf8"))?.[1]; } catch { return undefined; }
}
/** What claimed work that names a branch or a worktree left there. */
export async function claimNote(kit: Kit, task: Json, cwd: string): Promise<string | undefined> {
	const { cfg, s, me } = kit, md = obj(task.metadata), bound = boundOf(task), folder = [obj(md.boundBranch).worktree, ...(bound ? [] : [md.cwd])].find((f): f is string => typeof f === "string" && f !== "");
	const there = folder !== undefined && existsSync(folder), head = there ? headOf(folder) : undefined, ref = bound?.ref ?? head, repo = bound ? repoOf(bound.repo) : folder && repoOf(folder);
	if (!ref || !repo || (there && !head)) return undefined;
	const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS), s.c.listSessions()]);
	if (!tip) return undefined;
	const busy = new Set(others(kit).flatMap((c) => (onBranch(c, { repo, ref }) ? [c.session] : []))), root = there && head === ref ? physical(folder) : undefined;
	const who = sessions.filter((x) => x.id !== me() && (busy.has(x.id) || (root && x.cwd && under(physical(x.cwd), root)))).slice(0, LINES).map(nameOf);
	const place = !folder ? "" : root ? `, in ${folder}` : there ? `; its folder ${folder} has another branch now` : `; its folder ${folder} is gone and the branch is kept: git worktree add ${/^[\w@%+=:,./-]+$/.test(folder) ? folder : JSON.stringify(folder)} ${ref}${repo === repoOf(cwd) ? "" : ` (in ${repo})`}`;
	return `sb: This work was begun before, on branch ${ref} (last commit ${tip.sha}, ${agoText(cfg.now() - tip.at)})${place}. ${who.length ? `${who.join(", ")} work${who.length > 1 ? "" : "s"} there now.` : "Nobody works there now."} Look there first instead of starting anew.`;
}

import { handedOver } from "../pool/lineage.ts";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { clean } from "../board.ts";
import { fieldsOf } from "../header.ts";
import { cutText, fenced } from "./logbook.ts";
import type { Slot } from "./record.ts";
import { readQueue } from "./towerstore.ts";
import type { Pane, Session } from "../herdr.ts";
import { nameOf, netMembers } from "../reach.ts";
import { entryName, entryNarrow, holdsTopic, readTopics, repoAt, type Topic, topicCovers, topicLine, topicScoped, topicsDir } from "../topic.ts";
import { type Disk, realDisk } from "../procs/worktree.ts";
import { poolEnabled } from "../pool/store.ts";

// A `route` call at the tower's intake (docs/specs/2026-11-30-topic-mains.md, The route): before the call wakes a run, sb names the live mains whose topic covers the route's repository, or says none does, so the run
// hands the work on with tower_reply, widens a topic with tower_topic, or opens a main with boss_open_main and a topic. The run decides; this only reads the topics and the net. Kept out of towers.ts and towergate.ts.

const expand = (p: string) => (p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p);
/**
 * The folders a relative path is read in: a session's folder, then the top of the checkout it is in. A relative path is read in the first that holds its first folder; with none, the text is a repository name
 * (`skald/apps/web`). So `apps/web` sent from the skald checkout is skald's, and a bare `apps` in an MP Center main's topic is MP Center's, never a text that matches the other (skald main, 2026-12-09). Looked up
 * once per folder and route, not per main or entry (RV-F003).
 */
const foldersOf = (cwd: string | undefined, disk: Disk): string[] => (cwd ? [...new Set([cwd, repoAt(cwd, disk)?.root].filter((f): f is string => !!f))] : []);
function within(rel: string, folders: readonly string[], disk: Disk): string | undefined {
	const first = rel.split("/")[0];
	if (first) for (const f of folders) if (disk.kind(join(f, first)) !== undefined) return resolve(f, rel);
	return undefined;
}
/** Where a route is: its path, a relative one read in its sender's folders; none when it is a repository name. */
function pathIn(route: string, folders: readonly string[], disk: Disk): string | undefined {
	const t = route.trim(), path = expand(t);
	return isAbsolute(path) ? path : within(t, folders, disk);
}
/** The entries of a topic that cover a route whose path (if any) is known, its bare entries read in their main's folders. */
function matching(entries: readonly string[], route: string, path: string | undefined, own: readonly string[], disk: Disk): string[] {
	const repos = entries.map((e) => (isAbsolute(e) ? e : (within(e, own, disk) ?? e)));
	if (path) return repos.filter((e) => topicCovers({ repos: [e] }, path, disk));
	// A route that is no path of its sender's (no folder known, or its first folder is not there: a tower run in its state folder) is a name: it meets an entry by its name, a bare entry also by its own text (RV-F001).
	const want = route.trim().toLowerCase(), meets = (n: string) => ((l) => l === want || want.startsWith(`${l}/`))(n.toLowerCase());
	return repos.filter((e, i) => meets(entryName(e, disk)) || (!isAbsolute(entries[i]!) && meets(entries[i]!)));
}
const covered = (entries: readonly string[], route: string, path: string | undefined, own: readonly string[], disk: Disk) => matching(entries, route, path, own, disk).length > 0;
/**
 * Whether a topic covers a route, one way only: a path by repository and folder, a name when an entry's name is the route's or a folder above it (an app topic never covers its whole repository). `from` is the
 * sender's folder, in which a relative route is read; `own` the topic's main's, in which a bare entry is read, so the two meet as paths and a path in one repository never matches another's entry.
 */
export function routeCovered(topic: Pick<Topic, "repos">, route: string, at: { from?: string; own?: string } = {}, disk: Disk = realDisk): boolean {
	return covered(topic.repos, route, pathIn(route, foldersOf(at.from, disk), disk), foldersOf(at.own, disk), disk);
}

/** A pending event for a route this run is handling. Offered is not taken; parked, stale and other runs' events do not count. Identify the route by its original header, including calls queued by older servers. */
export function pendingRouteEvent(slot: Slot, workspace: string, run: string, sender: string): boolean {
	const events = readQueue(slot, workspace).filter(e => e.kind === "intercom" && e.from?.id === sender && !e.drop && (!e.taken || e.taken.run === run));
	return events.some(e => !e.taken) && events.some(e => {
		const header = fieldsOf(e.text);
		return header?.kind === "call_tower" && header.why === "route";
	});
}

/**
 * A tower identity by its broker id (a workspace's tower, the head). Its route call stays on the path before docs/specs/2026-12-02-tower-direct.md (towerroute-F002): a run hands the work on in its own words and relays the result,
 * since a main handed it by code would owe a tower an intercom send, which the tower's gate would not take as the answer it waits for.
 */
export const towerSender = (id: string) => id.startsWith("sb-tower-") || id.startsWith("sb-head");

export interface RouteInput { stateDir: string; net: { sessions: Session[]; ps: Pane[] }; workspace: string; from: { id: string; name?: string }; route: string; /** The disk the folders are read on (a test counts its lookups). */ disk?: Disk }

/** A route's path as a topic entry keeps it: inside the repository's main checkout, not a linked worktree that is removed once its work lands (RV-F002; a path in no checkout as it is). */
const stablePath = (path: string, disk: Disk) => ((at) => (at ? join(at.repo, at.rel) : path))(repoAt(path, disk));

/**
 * Who covers a route, by the one rule the notice and the direct path (towerdirect.ts) share: the sender's own topic, and the live mains of this computer, the sender excluded, whose topic covers the route. A relative
 * route is read in the sender's folder and a bare entry in its main's (its intercom `cwd`, else its pane's); `path` is where the route is, when it is a path, as a topic entry would keep it.
 */
export function routeMatch(i: RouteInput) {
	const disk = i.disk ?? realDisk, topics = readTopics(topicsDir(i.stateDir)), mains = netMembers(i.net.sessions, i.net.ps).filter(holdsTopic).filter((m) => !handedOver(i.stateDir, m.s.id)), own = topics.get(i.from.id);
	const cwd = (id: string) => ((s) => s?.cwd || i.net.ps.find((p) => p.pane_id === s?.herdrLocation?.paneId)?.cwd || undefined)(i.net.sessions.find((s) => s.id === id));
	const from = foldersOf(cwd(i.from.id), disk), path = pathIn(i.route, from, disk);
	// `narrow`: no entry that matches is a repository root (docs/specs/2026-12-11-tower-dispatch.md M6), so only an app-level topic is offered work by code.
	const covering = mains.flatMap((m) => {
		if (m.s.id === i.from.id || !topics.has(m.s.id)) return [];
		const hit = matching(topics.get(m.s.id)!.repos, i.route, path, foldersOf(cwd(m.s.id), disk), disk);
		return hit.length ? [{ ...m, narrow: hit.every((e) => entryNarrow(e, disk)) }] : [];
	});
	return { topics, own, ownCovers: own !== undefined && covered(own.repos, i.route, path, from, disk), covering, ...(path ? { path: stablePath(path, disk), at: path } : {}) };
}
export type RouteMatch = ReturnType<typeof routeMatch>;

/** The notice of a route call whose net could not be read: the run reads the topics itself. */
export const blindNotice = (from: { id: string; name?: string }, route: string, why: string) =>
	`sb route: ${fenced(from.name ?? from.id, 40)} (${from.id.slice(0, 8)}) hands off work in ${fenced(route, 200)}; sb could not read the net (${cutText(why, 80)}): board_read {only:"towers"} shows each main's topic.`;

/** The sb notice of a route call: who covers it here and elsewhere on this computer, or what to open. */
export function routeNotice(i: RouteInput, match: RouteMatch = routeMatch(i)): string {
	const { topics, own, covering } = match;
	const who = `${clean(i.from.name ?? i.from.id, 40)} (${i.from.id.slice(0, 8)})`, route = clean(i.route, 200);
	const line = (m: (typeof covering)[number]) => `${clean(nameOf(m.s), 40)} (session ${m.s.id}), topic ${topicScoped(topics.get(m.s.id)!)}${m.narrow ? "" : " [whole repo]"}`;
	const here = covering.filter((m) => m.workspace.id === i.workspace), elsewhere = covering.filter((m) => m.workspace.id !== i.workspace);
	const head = `sb route: ${who} hands off work in ${route}${own ? `, outside its topic ${topicLine(own)}` : ""}.`;
	if (match.ownCovers) return `${head} Its own topic already covers ${route}: answer it with tower_reply that it may do the work itself.`;
	const parts = [head];
	// With the pool off (pool.enabled false, M10) the route goes as text, as in 0.162, with 0.162's sentences (TD-F011).
	if (!poolEnabled(i.stateDir)) {
		const asTower = towerSender(i.from.id), hand = asTower ? `Hand the work to one with tower_reply (to: its session id; the request verbatim, with the boss's words), and tell ${who} where it went.` : `Hand the work to one with tower_reply (to: its session id; forward: the [event id: <id>] value on this event's first line), which sends the request as it came, stamped with its sender, who gets the result; tell ${who} where it went.`;
		if (here.length) parts.push(`Mains of this workspace whose topic covers it: ${here.map(line).join("; ")}. ${hand}`);
		if (elsewhere.length) parts.push(`${here.length ? "Also" : "Mains"} of other workspaces: ${elsewhere.map((m) => `${line(m)} in ${clean(m.workspace.label, 40)}`).join("; ")}${asTower ? "; reach one through its tower with tower_send." : here.length ? "; hand it to one of them the same way." : `. ${hand}`}`);
		if (!covering.length) parts.push(`No live main's topic covers it: open one with boss_open_main (the request verbatim, sender ${i.from.id}, topic {name, scope, repos: [${JSON.stringify(match.path ?? clean(i.route, 200))}]}). Widen ${who}'s own topic with tower_topic instead only when it asks for that and the work belongs with it.`);
		return parts.join(" ");
	}
	// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4): the work is offered as a pool item to the one main whose scope fits, else a main is opened for it; the run never widens a topic to fit work.
	const hand = `Offer it to the one whose scope fits: tower_reply {to: <session id>, forward: "<event id>"} (the [event id: …] on this event's first line). If no scope fits, open a main instead.`;
	if (here.length) parts.push(`Mains of this workspace whose topic covers it: ${here.map(line).join("; ")}. ${hand}`);
	if (elsewhere.length) parts.push(`${here.length ? "Also" : "Mains"} of other workspaces: ${elsewhere.map((m) => `${line(m)} in ${clean(m.workspace.label, 40)}`).join("; ")}${here.length ? "." : `. ${hand}`}`);
	if (!covering.length) parts.push(`No live main's topic covers it: open one with boss_open_main {forward: "<event id>", sender: "${i.from.id}", topic: {name, scope, repos: [${JSON.stringify(match.path ?? clean(i.route, 200))}]}}. Widen ${who}'s own topic with tower_topic instead only when it asks for that and the work belongs with it.`);
	return parts.join(" ");
}

import { existsSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSub, type HerdrTab, type Pane, type Workspace } from "../herdrmodel.ts";
import type { Session } from "../intercom/session.ts";
import { shortId } from "./device.ts";

// Where a Straw Link message goes, and who a `device` argument means (docs/specs/2026-10-25-straw-link.md, Addressing and delivery).

/**
 * A tower identity the sb server registered itself: its workspace and checkout, from the server's own service record, never from what a session reports. `sends`: headless runs are off, or it has its
 * standing pane, which comes and goes between runs (towerstow.ts), so it may only send as itself; what arrives for its project is still routed by the panes (docs/specs/2026-11-24-capacity.md, box mains).
 */
export interface ServedTower { id: string; workspace: string; cwd: string; sends?: true }
/** One reading of Herdr and pi-intercom: the live sessions, every pane, the workspaces in Herdr's order, and their tabs. */
export interface NetView { sessions: Session[]; panes: Pane[]; workspaces: Workspace[]; tabs: HerdrTab[]; served?: ServedTower[] }

/**
 * The folder of the tower `session` is: its pane's cwd when a Herdr pane marked `sb_role=tower` holds it, else, for a request the server made as one of its own runs (`served`), the checkout of the
 * tower identity the server registered under that id, whether its pane stands, is stowed or never was. A session that only says it is such a tower gets nothing.
 */
export function towerAt(view: NetView, session: string, served = false): { cwd: string; workspace?: string } | undefined {
	const pane = view.panes.find((p) => view.sessions.find((x) => x.id === session)?.herdrLocation?.paneId === p.pane_id);
	if (pane?.tokens?.sb_role === "tower" && pane.cwd) return { cwd: pane.cwd, workspace: pane.workspace_id };
	const t = served ? view.served?.find((x) => x.id === session) : undefined;
	return t ? { cwd: t.cwd, workspace: t.workspace } : undefined;
}

const real = (path: string): string | undefined => {
	try {
		return realpathSync.native(path);
	} catch {
		return undefined;
	}
};
const within = (child: string, parent: string): string | undefined => {
	const rel = relative(parent, child);
	// `..x` is a folder name; only `..` itself and `../…` leave the parent.
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) ? rel : undefined;
};

/** Whether `dir` is `project` or below it, where each really is (a symlink is followed, so a link inside the project that leads out is out). A path that does not exist is not inside. */
export function inside(dir: string, project: string): boolean {
	if (!isAbsolute(dir) || !isAbsolute(project)) return false;
	const [d, p] = [real(dir), real(project)];
	return d !== undefined && p !== undefined && within(d, p) !== undefined;
}
/** The same real-path boundary for async, on-demand reads. */
export async function insideAsync(dir: string, project: string): Promise<boolean> {
	if (!isAbsolute(dir) || !isAbsolute(project)) return false;
	try { return within(await realpath(dir), await realpath(project)) !== undefined; } catch { return false; }
}
/** How many directories below the project root `dir` is (0 for the root itself); undefined when it is not inside. */
function depth(dir: string, project: string): number | undefined {
	const [d, p] = [real(dir), real(project)];
	const rel = d !== undefined && p !== undefined ? within(d, p) : undefined;
	return rel === undefined ? undefined : rel === "" ? 0 : rel.split(sep).length;
}

/**
 * Why a directory cannot be a team's project, or undefined when it can. A project may not be the home folder or contain `~/.pi` (or be inside it),
 * because everything under it would be reachable by a remote turn (spec, Addressing and delivery).
 */
export function projectProblem(project: string, { home, agentDir }: { home: string; agentDir: string }): string | undefined {
	if (!isAbsolute(project)) return "The project has to be an absolute path";
	const dir = real(project);
	if (dir === undefined) return "The project directory does not exist";
	const realHome = real(home) ?? resolve(home);
	if (dir === realHome) return "The project may not be the home folder";
	const pi = real(join(home, ".pi")) ?? join(realHome, ".pi");
	if (within(pi, dir) !== undefined) return "The project may not contain ~/.pi";
	if (within(dir, pi) !== undefined) return "The project may not be inside ~/.pi";
	const agent = existsSync(agentDir) ? real(agentDir) : undefined;
	if (agent && (within(agent, dir) !== undefined || within(dir, agent) !== undefined)) return "The project may not contain or be inside the pi agent folder";
	return undefined;
}

/** `pane` is absent for a tower the server runs with no tab (`NetView.served`). */
export interface TowerPick { session: Session; pane?: Pane; workspace: Workspace }
/**
 * The tower a delivery for `project` goes to: a live tower session whose pane's cwd is inside the project. With several, the one whose cwd is
 * closest to the project root, then the first in Herdr's workspace order. Mains and members never receive link deliveries. `toWorkspace`, when
 * the sender named one, restricts the choice to the workspace with that label, and a message with no tower there waits instead of going to another. A reply to an ask a local
 * tower made for a main names the workspace by its Herdr id instead (holder.ts `takeReply`), so the id is taken too.
 */
export function towerFor(view: NetView, project: string, toWorkspace?: string): TowerPick | undefined {
	return towersFor(view, project, toWorkspace)[0];
}
/** Every tower `towerFor` could pick, in the order it would pick them. */
export function towersFor(view: NetView, project: string, toWorkspace?: string): TowerPick[] {
	// An id names one workspace; a label is matched only when no workspace has that id, so a label that equals another workspace's id cannot pull a message there.
	const byId = !!toWorkspace && view.workspaces.some((w) => w.workspace_id === toWorkspace);
	const picks = view.panes.flatMap((pane) => {
		if (pane.tokens?.sb_role !== "tower" || !pane.cwd) return [];
		const workspace = view.workspaces.find((w) => w.workspace_id === pane.workspace_id);
		const session = view.sessions.find((x) => x.herdrLocation?.paneId === pane.pane_id);
		const depthIn = depth(pane.cwd, project);
		if (!workspace || isSub(workspace) || !session || depthIn === undefined) return [];
		if (toWorkspace && (byId ? workspace.workspace_id !== toWorkspace : workspace.label !== toWorkspace)) return [];
		return [{ session, pane: pane as Pane | undefined, workspace, depthIn, order: view.workspaces.indexOf(workspace) }];
	});
	// A tower the server runs with no tab: its session is the server's registered identity, its folder the checkout of its service record.
	for (const t of view.served ?? []) {
		if (t.sends) continue;
		const workspace = view.workspaces.find((w) => w.workspace_id === t.workspace);
		const session = view.sessions.find((x) => x.id === t.id);
		const depthIn = depth(t.cwd, project);
		if (!workspace || isSub(workspace) || !session || depthIn === undefined || picks.some((p) => p.session.id === t.id)) continue;
		if (toWorkspace && (byId ? workspace.workspace_id !== toWorkspace : workspace.label !== toWorkspace)) continue;
		picks.push({ session, pane: undefined, workspace, depthIn, order: view.workspaces.indexOf(workspace) });
	}
	picks.sort((a, b) => a.depthIn - b.depthIn || a.order - b.order);
	return picks.map((p) => ({ session: p.session, ...(p.pane ? { pane: p.pane } : {}), workspace: p.workspace }));
}

/**
 * The teams whose project holds `dir`, nearest first (the project closest to `dir`, then the order given): where a device that is in several of
 * them is reached through.
 */
export function nearestTeams<T extends { project: string }>(dir: string, teams: T[]): T[] {
	return teams.flatMap((t, order) => {
		const d = depth(dir, t.project);
		return d === undefined ? [] : [{ t, d, order }];
	}).sort((a, b) => a.d - b.d || a.order - b.order).map((x) => x.t);
}

export interface MemberRef { team: string; id: string; label?: string }
/** Each device once, under the first team that lists it (give the teams nearest first): one device in two matching teams is one device, not an ambiguity. */
export function oneTeamEach(members: MemberRef[]): MemberRef[] {
	const seen = new Set<string>();
	return members.filter((m) => !seen.has(m.id) && !!seen.add(m.id));
}
export type Resolved = { ok: true; team: string; id: string } | { ok: false; error: string };
const describe = (m: MemberRef) => `${m.label ?? "unnamed"} (${shortId(m.id)})`;
/**
 * The device `query` names among `members` (every team the sender's tower belongs to): an id, a short id (its first 6 characters), or a label.
 * Anything that fits more than one device is an error that lists the candidates (R-F020), and so is this device itself.
 */
export function resolveDevice(query: string, members: MemberRef[], self: string): Resolved {
	const q = query.trim();
	if (!q) return { ok: false, error: "Name a device by its short id, its id, or its label" };
	const id = q.toLowerCase();
	const hits = members.filter((m) => m.id === id || shortId(m.id) === id || m.label === q);
	const seen = new Set<string>(), unique = hits.filter((m) => !seen.has(`${m.team}/${m.id}`) && !!seen.add(`${m.team}/${m.id}`));
	if (unique.length > 1) return { ok: false, error: `"${q}" fits ${unique.length} devices: ${unique.map(describe).join(", ")}. Name one by its short id` };
	const [only] = unique;
	if (!only) {
		const others = members.filter((m) => m.id !== self);
		return { ok: false, error: `No device "${q}" in the team. Devices: ${others.map(describe).join(", ") || "none besides this one"}` };
	}
	if (only.id === self) return { ok: false, error: "That is this device; use call_tower or tower_send without a device for a local tower" };
	return { ok: true, team: only.team, id: only.id };
}

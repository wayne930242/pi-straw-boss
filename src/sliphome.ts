import { execFileExe } from "./exe.mjs";
import { repoOf } from "./gitdir.ts";
import { isSub, type Pane, parentOf, type Session, type Workspace } from "./herdr.ts";
import { INTEGRATOR, integratorOf, ledgerProjects, liveIntegrator } from "./integrator.ts";
import { bodyOf } from "./header.ts";
import { carRepos, enclosingAppsDir, projectAppsDir, readAppIntegration, readApps } from "./train/appsconfig.ts";
import { slipsInText } from "./train/cars.ts";
import { isName } from "./train/spec.ts";

// Where a car slip goes when the workspace it is sent from is not its app's project (todo #199): a main whose workspace has no apps.json, or one that does not name the app, still sends the car of another project's app. The app says which
// project that is, and its one live integrator takes the slip; where that is not certain the slip is refused with the reason, before it leaves (`call_tower`) and again at the server's door (server/towerdirect.ts), never queued for a tower
// run that can only find out the same. An app of the same name in a repository of the sender's own is not that project's: a head that is a commit of such a repository is refused (CR-F007). Reads files, git and the net given; sends nothing.

export interface SlipNet { sessions: readonly Session[]; ps: readonly Pane[] }
/** `here`: the sender's own checkout speaks for its apps. Else the integrator of the apps' project, and the checkout whose apps.json speaks for them. */
export type SlipHome = { here: true } | { main: string; project: string; dir: string } | { refusal: string };

/** The checkout an integrator's pane works in, as far as its apps.json is concerned. */
const homeOf = (pane: Pane): string | undefined => (pane.cwd ? projectAppsDir(pane.cwd) ?? enclosingAppsDir(pane.cwd) : undefined);
const runsApp = (dir: string | undefined, app: string): boolean => dir !== undefined && readAppIntegration(dir, app).ok;

/** Every project that has a claim to the app: those whose integrator keeps its trains, and those whose integrator is live in a checkout that names it. */
function projectsOf(app: string, net: SlipNet, stateDir: string): string[] {
	const live = net.ps.flatMap((pane) => {
		const session = net.sessions.find((s) => s.herdrLocation?.paneId === pane.pane_id), by = pane.tokens?.sb_opened_by;
		if (!session || pane.tokens?.sb_role !== "main" || pane.tokens.sb_duty !== INTEGRATOR || by?.startsWith("link:")) return [];
		const project = integratorOf(by) ?? /^integ (\S+)$/.exec(session.name ?? "")?.[1];
		return project && isName(project) && runsApp(homeOf(pane), app) ? [project] : [];
	});
	return [...new Set([...ledgerProjects(stateDir, app), ...live])];
}

export function slipHome(o: { dir: string; apps: readonly string[]; net: SlipNet; stateDir: string }): SlipHome {
	const own = readApps(o.dir), apps = [...new Set(o.apps)];
	if (!own.ok && !own.missing) return { refusal: own.refusal };
	const away = apps.filter((app) => !(own.ok && own.apps.some((a) => a.name === app)));
	if (!away.length) {
		const bad = apps.map((app) => readAppIntegration(o.dir, app)).find((a) => !a.ok);
		return bad && !bad.ok ? { refusal: bad.refusal.replace(/^sb: /, "") } : { here: true };
	}
	if (away.length < apps.length) return { refusal: `its cars belong to two projects (${away.join(", ")} is not in ${own.file}): send each project's cars in a slip message of their own` };
	const claims = away.map((app) => ({ app, projects: projectsOf(app, o.net, o.stateDir) })), odd = claims.find((c) => c.projects.length !== 1);
	const place = own.ok ? `${own.file} does not name app ${away[0]}` : `this workspace has no apps.json (${own.file})`;
	if (odd) return { refusal: `${place}, and ${odd.projects.length ? `app ${odd.app} is an app of projects ${odd.projects.join(", ")}` : `no project on this computer runs trains for app ${odd.app}`}: send the slip from a main in the checkout of the app's project` };
	const projects = [...new Set(claims.map((c) => c.projects[0]!))], project = projects[0]!;
	if (projects.length > 1) return { refusal: `its cars belong to projects ${projects.join(", ")}: send each project's cars in a slip message of their own` };
	const found = liveIntegrator(o.net.ps, o.net.sessions, project);
	if (!found) return { refusal: `${place}, and the integrator of its project ${project} does not run now: send the slip from a main in that project's workspace, which opens it` };
	if ("refusal" in found) return { refusal: found.refusal };
	const dir = homeOf(found.pane), missing = apps.map((app) => (dir === undefined ? { ok: false as const, refusal: `the checkout of the integrator of project ${project} cannot be read` } : readAppIntegration(dir, app))).find((a) => !a.ok);
	return missing && !missing.ok ? { refusal: missing.refusal.replace(/^sb: /, "") } : { main: found.session.id, project, dir: dir! };
}

const GIT_MS = 10_000;
/** git's answer in a folder, undefined when it fails; it fetches nothing, not even an object a partial clone lacks. */
const git = (cwd: string, ...args: string[]) => new Promise<string | undefined>((done) => {
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" };
	execFileExe("git", ["-c", "core.fsmonitor=", "-C", cwd, ...args], { encoding: "utf8", deadline: GIT_MS, env, windowsHide: true }, (error, out) => done(error ? undefined : String(out).trim()));
});
const hasCommit = async (dir: string, sha: string) => (await git(dir, "cat-file", "-e", `${sha}^{commit}`)) !== undefined;
/** The remotes of a repository as `host/path`, whichever way each URL is written. */
const remotesOf = async (dir: string) => ((await git(dir, "config", "--get-regexp", "^remote\\..*\\.url$")) ?? "").split("\n").flatMap((line) => {
	const url = line.slice(line.indexOf(" ") + 1).trim();
	return url ? [url.replace(/^[a-z][a-z+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\//i, "$1/").replace(/^(?:[^/@:]+@)?([^/:]+):(?!\/\/)\/*/, "$1/").replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase()] : [];
});
/** Whether `head` is a commit of the repository at `mine` that has nothing to do with those of the project: no shared remote, commit or first commit. What git cannot answer is no such word. */
async function foreign(mine: string, theirs: readonly string[], head: string): Promise<boolean> {
	if (!(await hasCommit(mine, head))) return false;
	const own = repoOf(mine), urls = await remotesOf(mine);
	for (const dir of theirs) {
		if (repoOf(dir) === own || (await git(dir, "rev-parse", "--git-dir")) === undefined || (await hasCommit(dir, head)) || (await remotesOf(dir)).some((u) => urls.includes(u))) return false;
	}
	const roots = (await git(mine, "rev-list", "--max-parents=0", head))?.split("\n").filter(Boolean);
	if (!roots?.length) return false;
	for (const dir of theirs) for (const root of roots) if (await hasCommit(dir, root)) return false;
	return true;
}

/** `slipHome` of a message's slips, once git was asked whether a slip that leaves the sender's project carries a commit of the sender's own repository. */
export async function slipPlace(o: { dir: string; slips: readonly { app: string; head: string }[]; net: SlipNet; stateDir: string }): Promise<SlipHome> {
	const home = slipHome({ dir: o.dir, apps: o.slips.map((s) => s.app), net: o.net, stateDir: o.stateDir });
	if (!("main" in home)) return home;
	for (const { app, head } of o.slips) if (await foreign(o.dir, [...new Set([home.dir, ...carRepos(home.dir, app)])], head)) return { refusal: `its head ${head.slice(0, 12)} is a commit of this workspace's own repository (${o.dir}), and app ${app} here is an app of project ${home.project}, another repository: name the app in this workspace's apps.json, or send the slip from a main in the project the car belongs to` };
	return home;
}

/**
 * Why a slip this session is about to send to its own workspace's tower would go nowhere, or undefined. Said as the call's own refusal, so nobody reads "Slip sent" of a slip that is dropped after it. What cannot be read here is left to the
 * server, which reads it again.
 */
export async function unsendable(message: string, o: { net(): Promise<SlipNet & { all: readonly Workspace[] }>; workspace: string | undefined; stateDir: string }): Promise<string | undefined> {
	const slips = slipsInText(bodyOf(message));
	if (!slips.length || o.workspace === undefined) return undefined;
	try {
		const net = await o.net(), mine = net.all.find((w) => w.workspace_id === o.workspace), at = mine && isSub(mine) ? parentOf([...net.all], mine) : mine, dir = at?.worktree?.checkout_path;
		if (!dir) return undefined;
		const home = await slipPlace({ dir, slips, net, stateDir: o.stateDir });
		return "refusal" in home ? home.refusal : undefined;
	} catch { return undefined; }
}

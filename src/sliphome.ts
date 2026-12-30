import { isSub, type Pane, parentOf, type Session, type Workspace } from "./herdr.ts";
import { INTEGRATOR, integratorOf, ledgerProjects, liveIntegrator } from "./integrator.ts";
import { bodyOf } from "./header.ts";
import { enclosingAppsDir, projectAppsDir, readAppIntegration, readApps } from "./train/appsconfig.ts";
import { slipsInText } from "./train/cars.ts";
import { isName } from "./train/spec.ts";

// Where a car slip goes when the workspace it is sent from is not its app's project (todo #199): a main whose workspace has no apps.json, or one that does not name the app, still sends the car of another project's app. The app says which
// project that is, and its one live integrator takes the slip; where that is not certain the slip is refused with the reason, before it leaves (`call_tower`) and again at the server's door (server/towerdirect.ts), never queued for a tower
// run that can only find out the same. Reads files and the net given; sends nothing.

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

/**
 * Why a slip this session is about to send to its own workspace's tower would go nowhere, or undefined. Said as the call's own refusal, so nobody reads "Slip sent" of a slip that is dropped after it. What cannot be read here is left to the
 * server, which reads it again.
 */
export async function unsendable(message: string, o: { net(): Promise<SlipNet & { all: readonly Workspace[] }>; workspace: string | undefined; stateDir: string }): Promise<string | undefined> {
	const apps = slipsInText(bodyOf(message)).map((s) => s.app);
	if (!apps.length || o.workspace === undefined) return undefined;
	try {
		const net = await o.net(), mine = net.all.find((w) => w.workspace_id === o.workspace), at = mine && isSub(mine) ? parentOf([...net.all], mine) : mine, dir = at?.worktree?.checkout_path;
		if (!dir) return undefined;
		const home = slipHome({ dir, apps, net, stateDir: o.stateDir });
		return "refusal" in home ? home.refusal : undefined;
	} catch { return undefined; }
}

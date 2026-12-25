import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { asBoss } from "./autoscope.ts";
import type { Pane, Session } from "./herdr.ts";
import type { MainDuty } from "./mainduty.ts";
import { projectSeat, seatMain, seatOwner, seatSessions } from "./seat.ts";
import type { Kit } from "./state.ts";
import { type CheckoutProject, checkoutProject, enclosingAppsDir, projectAppsDir } from "./train/appsconfig.ts";

// The project lead (docs/specs/2026-12-23-lead.md): the one standing main that holds its project's lead seat. A project with a live lead is a factory, any other is solo; nothing else says which.

/** The project of the folder `dir`, as the lead's seat names it: the one whose apps.json speaks for it, a submodule's folder included (as `train clash` finds it), else the folder name of its repository. */
export const leadProject = (dir: string): CheckoutProject => checkoutProject(projectAppsDir(dir) ?? enclosingAppsDir(dir) ?? dir, { fileless: true });
/** Its name, or undefined when the folder does not say. */
export const projectOf = (dir: string): string | undefined => { try { const at = leadProject(dir); return at.ok ? at.project : undefined; } catch { return undefined; } };
/** The project's live lead, from the seat and the net as it is now; undefined in a solo project. For sessions and the sb server alike. `project` is `leadProject(cwd).project`. */
export const leadOf = (stateDir: string, project: string, sessions: readonly Session[], panes: readonly Pane[]): { session: Session; pane: Pane } | undefined => seatMain(stateDir, "leads", project, "standing", sessions, panes);
/** The session ids that hold a lead seat, for the marks of `board_read` and the page. */
export const leadSessions = (stateDir: string): ReadonlySet<string> => seatSessions(stateDir, "leads");

const taken = (project: string, who: string) => `Project ${project} already has a lead: ${who}. Reach it with call_peer to: lead.`;
export const leadSeat = (kit: Kit) => projectSeat(kit, "leads", leadProject, "the lead seat", (project, owner) => (owner ? taken(project, `session ${owner}`) : `The lead seat of project ${project} is unavailable right now; try again.`));

/** How long the boss's confirm stays open: a standing main's pane may have nobody at it, and its turn must not hang there. */
const LEAD_ASK_MS = 10 * 60_000;

/** The one confirm before a main takes the seat. It returns on the boss's yes, or at once when his yes already stands; every other way out throws, with nothing changed. Auto mode never answers it (`asBoss`). */
export function leadAsk({ pi, cfg, s, guiDir, me }: Pick<Kit, "pi" | "cfg" | "s" | "guiDir" | "me">, d: { duty: Pick<MainDuty, "leadGranted">; read(): Promise<{ sessions: Session[]; ps: Pane[] }>; remote(): boolean }) {
	let asking = false;
	return async (reason: string, signal: AbortSignal | undefined, ctx: Pick<ExtensionContext, "hasUI" | "ui"> | undefined): Promise<void> => {
		if (d.remote()) throw new Error("A teammate's turn cannot take the lead seat");
		const read = leadProject(cfg.cwd());
		if (!read.ok) throw new Error(read.refusal);
		const { project } = read, { sessions, ps } = await d.read(), now = leadOf(guiDir, project, sessions, ps)?.session, owner = now?.id ?? seatOwner(guiDir, "leads", project); // a holder the net does not show just now holds it all the same
		if (owner && owner !== me()) throw new Error(taken(project, `${now?.name ? `${now.name} (session ${owner})` : `session ${owner}`}`));
		if (d.duty.leadGranted()) return;
		if (!ctx?.hasUI) throw new Error("This session has no terminal to ask the boss in, so it takes no lead seat");
		if (asking) throw new Error("The boss is already asked about the lead seat; wait for his answer");
		asking = true;
		const late = new AbortController(), timer = setTimeout(() => late.abort(), cfg.leadAskMs ?? LEAD_ASK_MS);
		timer.unref?.();
		try {
			const yes = await asBoss(() => ctx.ui.confirm(`Make ${pi.getSessionName() || s.ownName || me().slice(0, 8)} the lead of project ${project}?`,
				`Its reason: ${reason}\n\nThe lead is the standing main that coordinates this project's mains. Merges, deploys and acceptance still need your own words.`,
				{ signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal }));
			if (yes) return;
			throw new Error(`${late.signal.aborted || signal?.aborted ? "The boss did not answer" : "The boss said no"}: nothing changed, neither your kind nor the seat. Go on as you are; ask again only when he brings it up.`);
		} finally {
			clearTimeout(timer);
			asking = false;
		}
	};
}

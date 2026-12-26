import type { Opened, OpenRequest } from "../opener.ts";
import { type CarBook, openingFacts } from "./carbook.ts";
import type { SshRoutes } from "./carcontext.ts";
import { openHeads } from "../train/takeback.ts";
import { appFromRequest } from "../trainrole.ts";

// What the server reads when the tower opens a train (docs/specs/2026-11-07-train-workers.md §24): the base and the heads of the cars from the manifest the integrator sent, and the project's remote from the tower workspace's checkout, with the remote of each app there that is a repository of its own (a submodule; 0.80.2). All are read BEFORE
// the opener creates the train's tab, so no process of the train can have changed the checkout's configuration yet; they are the only source the `landed` check and a train's right to a car rest on. Nothing is read again later. They also go into the open's row of the tower's opener ledger
// (opener.ts `Opened.kept`, on disk): after a restart, the `landed` of a train `train end` ended is checked against that row and never against what the checkout names then (boss 2026-12-03, review trainrestart-F002).

type Open = (input: OpenRequest) => Promise<Opened>;
export interface TrainNoteDeps {
	cars: (Pick<CarBook, "noteTrain" | "remoteOf" | "appRemotesOf" | "appNamesOf"> & Partial<Pick<CarBook, "deploymentReceipts">>) | undefined;
	/** The tower workspace's checkout folder, or undefined when it has none. */
	checkout(): Promise<string | undefined>;
	error(what: string, message: string): void;
}

/**
 * The opener, noting each train it opens in the car book. A repeated open (the opener's ledger answers it, or takes a live train back) is noted from what the first open went on, as its ledger row keeps it (`kept`): the remotes read then, never the checkout
 * now, which the train may have changed (trainrestart-F003). A row without them (written before 0.136.0) is noted from the request, with no remote. The book keeps the first note of a code.
 */
export function noteTrains(open: Open, d: TrainNoteDeps): Open {
	return async (input) => {
		let before: { facts: ReturnType<typeof openingFacts>; url: string | undefined; appUrls: Record<string, string | null>; apps: string[]; routes: SshRoutes } | undefined;
		if (input.role === "train" && d.cars && !input.retry) {
			try { const checkout = await d.checkout(), routes: SshRoutes = {}, url = await d.cars.remoteOf(checkout, routes), appUrls = await d.cars.appRemotesOf(checkout, routes); before = { facts: openingFacts(input.request), url, appUrls, apps: await d.cars.appNamesOf(checkout), routes }; } catch (cause) { d.error("cars", (cause as Error).message); }
		}
		// The remotes read before the open go into its ledger row (opener.ts `Opened.kept`): what a train taken back or ended after a restart is checked against (trainrestart-F002). No caller sees them.
		const remote = before ? { ...(before.url ? { url: before.url } : {}), appUrls: before.appUrls, apps: before.apps, ...(Object.keys(before.routes).length ? { routes: before.routes } : {}) } : undefined;
		const { kept, ...opened } = await open(input.role === "train" ? { ...input, receipts: d.cars?.deploymentReceipts?.bind(d.cars), remote } : input);
		if (opened.train && (before || (input.retry && kept))) {
			const fresh = before && { ...before.facts, ...remote! };
			const went = input.retry ? kept! : !opened.repeated ? fresh! : kept && Array.isArray(kept.heads) ? kept : before!.facts as NonNullable<typeof fresh>, { base, url, appUrls, apps, routes } = went, app = appFromRequest(input.request);
			// A repeated open is noted with the cars that joined the train after its first open (carjoin.ts), which its ledger row keeps beside the manifest's.
			const heads = openHeads(went), deployment = kept?.deployment;
			try { d.cars?.noteTrain({ project: opened.train.project, code: opened.train.code, session: opened.main, pane: opened.pane, integrator: opened.sender, ...(deployment ? { deployment, app: deployment.app } : app ? { app } : {}), ...(base ? { base } : {}), heads, ...(url ? { url } : {}), ...(appUrls ? { appUrls } : {}), ...(apps ? { apps } : {}), ...(routes ? { routes } : {}) }, input.retry?.session); } catch (cause) { d.error("cars", (cause as Error).message); }
		}
		return opened;
	};
}

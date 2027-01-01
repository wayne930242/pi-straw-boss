import { handovers, successorOf } from "../peertargets.ts";
import { standingOf } from "../standing.ts";
import { tellVia } from "./boardpanel.ts";
import type { IntercomLike } from "./kit.ts";

// Delivery of the job wire's lines to the session that asked (docs/specs/2026-12-06-straw-link-later.md §0, "Delivery to the requester"): a code-written line (`kind=link_job`, or `evidence_request` for
// the provider's standing main) from the sb server's identity. A `result` and a `refused` wake the session once; a `queued` is a note it reads on its next turn (pi-intercom's noWake, as B1 did for waits).
// A requester that is gone hands the line to its successor by the role records, else to its workspace's standing main; with neither live, the line is logged and stays readable in the ledger
// (`link_job {action: "status"}`).

export type LineKind = "link_job" | "evidence_request";
export interface DeliverDeps {
	stateDir: string;
	/** The live sessions of pi-intercom, with the pane each is in; and Herdr's panes with their workspace and tokens. A reading that fails is no live session. */
	sessions(): Promise<{ id: string; herdrLocation?: { paneId?: string } }[]>;
	panes(): Promise<{ pane_id: string; workspace_id?: string; tokens?: Record<string, string> }[]>;
	client(): Pick<IntercomLike, "isConnected" | "send" | "cancelMessage"> | undefined;
	serverId: string;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
/** Who a line goes to: the session that asked, and the workspace it asked from (for the standing main). */
export interface Addressee { session: string; ws?: string }


export function createDeliver(d: DeliverDeps) {
	const send = async (to: string, text: string, kind: LineKind, quiet: boolean): Promise<boolean> => (await tellVia(d.client, d.serverId, d.stateDir, kind)(to, text, undefined, { noWake: quiet })) !== false;
	return {
		send,
		/**
		 * The line to `a.session`, or to its successor, or to a standing main of its workspace; the id it reached, or `logged`. A quiet note goes to the session itself only: a successor or a standing main
		 * gets the line that ends the job, not every step of it.
		 */
		async deliver(a: Addressee, text: string, o: { kind?: LineKind; quiet?: boolean } = {}): Promise<string> {
			const kind = o.kind ?? "link_job", quiet = o.quiet === true;
			const live = new Set((await d.sessions().catch(() => [])).map((s) => s.id));
			const chain = [a.session];
			if (!quiet) {
				const next = successorOf(a.session, handovers(d.stateDir), "");
				if (next !== a.session) chain.push(next);
				chain.push(...(await standingOf(d, a.ws)).filter((s) => !chain.includes(s)));
			}
			for (const to of chain) if (live.has(to) && (await send(to, text, kind, quiet))) return to;
			d.log("job-line-kept", { session: a.session.slice(0, 8), kind, quiet });
			return "logged";
		},
	};
}
export type Deliver = ReturnType<typeof createDeliver>;

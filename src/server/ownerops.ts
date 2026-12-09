import { DEVICE_FRESH_MS, type MainFacts } from "../capacity.ts";
import { type Live, ownerQuery } from "../owner.ts";
import { lookupOwners, type OwnerDeps } from "../ownersources.ts";
import type { CarBook } from "./carbook.ts";
import type { Reply, Request } from "./socket.ts";

// The control-socket command `owner` (docs/specs/2026-12-09-owner-lookup.md §2, §6): who owns a ticket now, from the files of this computer, the car book in this server's memory and the capacity watch's latest look of the
// net. It runs on request only: no tick, no Herdr or git call, no process; its reads are async and cut off at 2 s. `cli.mjs owner`, `board_read {ticket}` and `/boss owner` ask it. Kept out of main.ts, which carries a line budget.

export interface OwnerOps {
	stateDir: string; now(): number;
	book?(): Pick<CarBook, "ownerRead"> | undefined;
	/** The capacity watch's latest reading of the live mains (capops.ts), and when it was taken. */
	look?(): { at: number; facts: readonly Pick<MainFacts, "session" | "name" | "workspace" | "workspaceLabel" | "tab" | "state" | "workers">[] } | undefined;
	/** The linked devices this lookup cannot see into (§5: their boards carry no tickets). */
	allies?(): readonly { label: string }[];
	sleep?: OwnerDeps["sleep"]; sources?: OwnerDeps["sources"];
}

/** The live mains of a look under 5 minutes old (the device row's freshness); none otherwise. */
export function liveOf(look: ReturnType<NonNullable<OwnerOps["look"]>>, now: number): Map<string, Live> | undefined {
	if (!look || now - look.at > DEVICE_FRESH_MS) return undefined;
	return new Map(look.facts.map((m) => [m.session, { name: m.name, state: m.state, workspace: m.workspaceLabel ?? m.workspace, ...(m.tab ? { tab: m.tab } : {}), workers: [...m.workers] }]));
}

/** The answer to `{ cmd: "owner", ticket }`; undefined for any other command. */
export function ownerReply(o: OwnerOps, request: Request): Promise<Reply> | undefined {
	if (request.cmd !== "owner") return undefined;
	const q = ownerQuery(request.ticket);
	if ("refusal" in q) return Promise.resolve({ ok: false, error: q.refusal });
	const now = o.now(), live = liveOf(o.look?.(), now), cars = o.book?.()?.ownerRead();
	return lookupOwners(q, { stateDir: o.stateDir, now, ...(cars ? { cars } : { carsWhy: "the sb server is still starting" }), ...(live ? { live } : { netWhy: "the sb server has no look of the net from the last 5 minutes" }),
		unknown: (o.allies?.() ?? []).map((d) => ({ device: d.label, why: "teammates' boards carry no tickets" })), ...(o.sleep ? { sleep: o.sleep } : {}), ...(o.sources ? { sources: o.sources } : {}) }).then((a) => ({ ok: true, ...a }), (error: Error) => ({ ok: false, error: error.message }));
}
/** The answer for a tower run's `board_read {ticket}` (runtools.ts): the op's, a refusal thrown. */
export const ownerAnswer = async (o: OwnerOps, ticket: unknown): Promise<Record<string, unknown>> => (({ ok, error, ...a }) => { if (!ok) throw new Error(String(error)); return a; })(await ownerReply(o, { cmd: "owner", ticket })!);

import { allyLabel } from "../boardauto.ts";
import { DEVICE_FRESH_MS, type MainFacts } from "../capacity.ts";
import { OWNER_MS, type OwnerPoint, type OwnerScope, type PeerOwner, type PeerRelation, singleTicket } from "../link/ownerwire.ts";
import { insideAsync } from "../link/routing.ts";
import { type Live, type Owner, ownerQuery, TICKET_FORM } from "../owner.ts";
import { DEADLINE_MS, lookupOwners, type OwnerDeps, type PoolScope } from "../ownersources.ts";
import { reservedProject } from "../pool/owner.ts";
import type { CarBook } from "./carbook.ts";
import type { Reply, Request } from "./socket.ts";

// Who owns one ticket (docs/specs/2026-12-09-owner-lookup.md). Only an explicit local request starts a link query.
export interface OwnerOps {
	stateDir: string; now(): number;
	book?(): Pick<CarBook, "ownerRead"> | undefined;
	/** The capacity watch's latest live mains, and the panes eligible for the ally board (never on the wire). */
	look?(): { at: number; facts: readonly Pick<MainFacts, "session" | "name" | "workspace" | "workspaceLabel" | "tab" | "state" | "workers">[]; scope?: ReadonlyMap<string, { cwd: string; name: string }> } | undefined;
	point?(ticket: string, scope: OwnerScope): OwnerPoint | undefined;
	sleep?: OwnerDeps["sleep"]; sources?: OwnerDeps["sources"];
}
type Look = ReturnType<NonNullable<OwnerOps["look"]>>;
/** The live mains of a look under 5 minutes old (the device row's freshness); none otherwise. */
export function liveOf(look: Look, now: number): Map<string, Live> | undefined {
	if (!look || now - look.at > DEVICE_FRESH_MS) return undefined;
	return new Map(look.facts.map((m) => [m.session, { name: m.name, state: m.state, workspace: m.workspaceLabel ?? m.workspace, ...(m.tab ? { tab: m.tab } : {}), workers: [...m.workers] }]));
}
function local(o: OwnerOps, q: { ticket: string; key: string }, look: Look, scope: PoolScope) {
	const now = o.now(), live = liveOf(look, now), cars = o.book?.()?.ownerRead();
	return lookupOwners(q, { stateDir: o.stateDir, now, ...(cars ? { cars } : { carsWhy: "the sb server is still starting" }), ...(live ? { live } : { netWhy: "the sb server has no look of the net from the last 5 minutes" }),
		...scope, ...(o.sleep ? { sleep: o.sleep } : {}), ...(o.sources ? { sources: o.sources } : {}) });
}
/** A pending todo is a list, not a hold (docs/specs/2026-12-24-claims.md): only its ticket claim, a `pool` row of its own, makes it one. */
function relationOf(h: Owner): PeerRelation | "listed" | undefined {
	if (h.match !== "ticket" || h.device || h.state === "unconfirmed (restart)") return;
	if (h.kind === "main") return h.relation === "doing" ? "doing" : h.relation === "next" ? "listed" : undefined;
	if (h.kind === "pool" && h.relation === "claimed") return "waiting";
	if ((h.kind === "car" || h.kind === "train" || h.kind === "integrator") && ["riding", "forwarded", "waiting"].includes(h.relation)) return "car";
	return;
}
/** The remote sink has no path back to the point caller. Never use a subject as an oracle, nor a clipped local name (a cut can defeat scrubbing). */
export async function answerForPeer(o: OwnerOps, ticket: string, project: string): Promise<PeerOwner | undefined> {
	const q = ownerQuery(ticket), look = o.look?.();
	if ("refusal" in q || !singleTicket(ticket) || !look?.scope || !liveOf(look, o.now())) return;
	const answer = await local(o, q, look, { includePool: dir => insideAsync(dir, project) });
	let listed: string | undefined;
	for (const hit of answer.owners) {
		const relation = relationOf(hit), pane = hit.session && look.scope.get(hit.session);
		if (!relation || !pane || !await insideAsync(pane.cwd, project)) continue;
		const current = o.look?.(), session = hit.session!;
		if (!liveOf(current, o.now())?.has(session) || current?.scope?.get(session)?.cwd !== pane.cwd) return;
		const name = pane.name === session ? "?" : allyLabel(pane.name, 40) || "?";
		if (relation !== "listed") return { hit: true, name, relation };
		listed ??= name;
	}
	return answer.partial || answer.net || answer.cars ? undefined : { hit: false, ...(listed !== undefined && { listed }) };
}
function point(o: OwnerOps, ticket: string, scope: OwnerScope) {
	try { return o.point?.(ticket, scope); } catch { return; } // a failed link cannot prevent the local read
}
async function freshReports(o: OwnerOps, ticket: string, pool: unknown): Promise<Reply> {
	const freshUntil = o.now() + OWNER_MS;
	const late = o.sleep?.(OWNER_MS) ?? new Promise<void>(resolve => setTimeout(resolve, OWNER_MS).unref());
	const project = await Promise.race([reservedProject(o.stateDir, pool, ticket), late.then(() => undefined)]);
	return { ok: true, ...await point(o, ticket, { project, freshUntil })?.done };
}
/** The ordinary owner answer never waits for the network. A proactive claim asks `owner-point` for just the fresh peer reports, and `owner-here` asks no device at all: a command of its own, so that an older server refuses it instead of asking them. */
export function ownerReply(o: OwnerOps, request: Request): Promise<Reply> | undefined {
	if (request.cmd !== "owner" && request.cmd !== "owner-point" && request.cmd !== "owner-here") return undefined;
	const q = ownerQuery(request.ticket), fresh = request.cmd === "owner-point";
	if ("refusal" in q || (fresh && !singleTicket(request.ticket))) return Promise.resolve({ ok: false, error: `Not a ticket id: ${TICKET_FORM}.` });
	if (fresh) return freshReports(o, q.ticket, request.pool);
	if (request.cmd === "owner-here") return local(o, q, o.look?.(), {}).then(a => ({ ok: true, ...a }), (error: Error) => ({ ok: false, error: error.message }));
	// A main can hold tickets from several projects. Its current pane and a subject mention prove no binding.
	const valid = singleTicket(request.ticket), until = o.now() + DEADLINE_MS;
	let reports: OwnerPoint | undefined;
	return local(o, q, o.look?.(), { ticketProject: project => {
		reports = point(o, q.ticket, { project: valid && o.now() < until ? project : undefined });
	} }).then(a => ({ ok: true, ...a, ...reports?.read() }), (error: Error) => ({ ok: false, error: error.message }));
}
/** The answer for a tower run's `board_read {ticket}` (runtools.ts): the op's, a refusal thrown. */
export const ownerAnswer = async (o: OwnerOps, ticket: unknown): Promise<Record<string, unknown>> => (({ ok, error, ...a }) => { if (!ok) throw new Error(String(error)); return a; })(await ownerReply(o, { cmd: "owner", ticket })!);

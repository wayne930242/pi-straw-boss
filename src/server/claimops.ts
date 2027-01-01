import type { LinkFact, Say, Taken } from "../claims.ts";
import { restrictLabel } from "../link/text.ts";
import { tracksRelease } from '../pool/releases.ts';
import { parseLinks } from "../pool/links.ts";
import { devicePool, poolLinks } from "../pool/store.ts";
import { type CarFile, endOf } from "../train/cars.ts";
import { waitFolders } from "./boxwaits.ts";
import { isOpen, type LinkWait, readWaits } from "./linkwaits.ts";
import { parkedRoles } from "../roles.ts";
import { shipFate, shipSlips } from "../ship/fate.ts";
import { diskFate } from "./carfate.ts";
import { inFlight, type Slip, todoPlace, whereOf } from "./carplace.ts";
import type { Slot } from "./record.ts";
import type { Reply, Request } from "./socket.ts";
import { listServices } from "./towerstore.ts";
import { parkResolver, waitResolver } from "./waitresolve.ts";

// What a main's own look cannot read by itself (claimlook.ts, docs/specs/2026-12-24-claims.md): what stands behind the links its todos wait on, and the link waits that were taken and then left (R9). It reads what the server
// already holds, on that look's request; it grants nothing and changes nothing.

export interface ClaimOps { slot: Slot; /** The car book's cars; none while the server still starts. */ cars(): readonly CarFile[] | undefined; /** Every slip that counts (carplace.ts), what no integrator answered yet included. */ slips?(): readonly Slip[] | undefined; /** What the device of a teammate can take, none while it is not heard. */ caps?(team: string, device: string): readonly string[] }
const SESSION = /^[\w.:-]{1,128}$/, LINKS = 200;

/** A link as the claimed-work rules read it. A closed row says nothing of a link the server knows nothing of: that is `unknown`, never `open`. */
export async function linkFacts(stateDir: string, cars: readonly CarFile[], links: readonly string[]): Promise<Record<string, LinkFact>> {
	const resolve = waitResolver(stateDir, [], devicePool(stateDir) ?? [], cars);
	return Object.fromEntries(await Promise.all(links.map(async (link): Promise<[string, LinkFact]> => {
		const f = await resolve(link);
		if (f.state === "open") return [link, { state: f.knownOpen || (!f.unknown && !link.startsWith("todo:")) ? "open" : "unknown" }];
		if (f.state === "ambiguous") return [link, { state: "unknown" }];
		const end = link.startsWith("car:") ? cars.flatMap((c) => (c.car.head.startsWith(link.slice(4)) ? Date.parse(endOf(c)?.at ?? "") : [])).find(Number.isFinite) ?? shipFate(stateDir, link)?.at : undefined;
		return [link, { state: "ended", ...(link.startsWith('wait:') && {outcome:f.detail?.slice(2)}), ...(end !== undefined && { at: end }) }];
	})));
}

/** What `linkWait` takes for a wait (linkwaits.ts `act`): no note for one without a thread, for an approval, or to an older sb; nothing at all for a reply and a notice. */
function sayFor(w: LinkWait, caps: readonly string[]): Say | undefined {
	if (w.kind === "reply" || w.kind === "notice") return "close";
	return !w.wait || w.kind === "approval" || (caps.length && !caps.includes("tower.note")) ? "answer" : undefined;
}
/** The waits between this computer and a teammate's that one of `sessions`, the asking one first, took (`holder`) or raised (`raiser`) and that stand `taken`, each with the last thing said in its thread. No word of the teammate's goes along, only its device's label. */
export function takenWaits({ slot, caps }: Pick<ClaimOps, "slot" | "caps">, sessions: readonly string[]): Taken[] {
	return listServices(slot).flatMap(({ workspace }) => ((entries) => entries.flatMap((w): Taken[] => {
		const side = w.dir === "in" ? "holder" as const : "raiser" as const, who = side === "holder" ? w.claimedBy : w.raiser;
		if (w.state !== "taken" || !who || !sessions.includes(who.id)) return [];
		const notes = entries.flatMap((n) => (n.dir === "in" && n.kind === "notice" && n.re === w.n ? [n.since] : []));
		return [{ id: `L${w.n}`, key: `${workspace}:L${w.n}`, side, label: restrictLabel(w.label), at: Math.max(w.at, w.noted ?? 0, ...notes), ...(side === "raiser" ? who.id === sessions[0] && { device: w.short } : ((say) => say && { say })(sayFor(w, caps?.(w.team, w.device) ?? []))) }];
	}))(readWaits(slot, workspace).entries));
}

/** The cars of `sessions` that ended, as long as the book keeps them: a car's row leaves its main half an hour after its end. */
export const endedCars = (cars: readonly CarFile[], sessions: ReadonlySet<string>) => cars.flatMap((c) => ((at) => (sessions.has(c.coordinator) && Number.isFinite(at) ? [{ tickets: c.car.tickets, at }] : []))(Date.parse(endOf(c)?.at ?? "")));

/** The work that waits to be received or rides, and what nothing says of: by its todo, whoever sent it, and by its tickets where one of `sessions` did. */
export const flyingWork = (slips: readonly Slip[], sessions: ReadonlySet<string>) => slips.flatMap((s) => {
	const where = whereOf(s, slips), todos = [s.todo, ...(s.took ?? [])].filter((t) => t !== undefined && t !== "none"), tickets = sessions.has(s.from) ? s.tickets : [];
	return (where === undefined || inFlight(where)) && (todos.length || tickets.length) ? [{ todos, tickets }] : [];
});

/**
 * The first open wait with a teammate's device that needs one of `sessions` open: one it raised, took, or was told with no other open main. The sweep (linkwaits.ts) withdraws the first and hands on the others once that main is gone,
 * and a main put away is gone to it. A report waits by its own link and outlives its raiser's pause; a notice this computer sent asks for nothing.
 */
function sharedWait(slot: Slot, sessions: ReadonlySet<string>) {
	let away: Set<string> | undefined;
	const asleep = (id: string) => (away ??= new Set(parkedRoles(slot.stateDir).map((r) => r.park.session))).has(id);
	return waitFolders(slot).flatMap((ws) => readWaits(slot, ws).entries).find((w) => isOpen(w) && !w.report && (w.dir === "out" ? w.kind !== "notice" && !!w.raiser && sessions.has(w.raiser.id)
		: w.claimedBy ? sessions.has(w.claimedBy.id) : !!w.toldTo?.some((t) => sessions.has(t.id)) && w.toldTo.every((t) => sessions.has(t.id) || asleep(t.id))));
}

/** When a car or a pool item ended, for a link that is settled; the records behind other links do not say. */
const settledAt = (stateDir: string, link: string, cars: readonly CarFile[], items: ReturnType<typeof devicePool>) => {
	const ref = link.slice(link.indexOf(':') + 1), end = link.startsWith('car:') ? cars.find(c => c.car.head.startsWith(ref)) : undefined;
	const at = link.startsWith('car:') ? end ? Date.parse(endOf(end)?.at ?? '') : diskFate(stateDir, link)?.at : link.startsWith('item:') ? items?.find(it => it.id === ref)?.last?.at : undefined;
	return Number.isFinite(at) ? at : undefined;
};
/** A look this soon after he ended a tab saw the links as they stood then. */
const SAME_MS = 5000;

/** `claim-facts {sessions, links}` and `park-links`, which also refuses a pause that would drop a wait with a teammate's device (`since`: he ended the tab then, so a link that settled later refuses nothing; one that does not say when counts as later unless the look came at once): undefined for another command. */
export function claimsReply(o: ClaimOps, request: Request): Promise<Reply> | undefined {
	if (request.cmd !== 'claim-facts' && request.cmd !== 'park-links') return undefined;
	const { sessions, links } = request as { sessions?: unknown; links?: unknown };
	if (!Array.isArray(sessions) || !sessions.length || sessions.length > 16 || !sessions.every((x) => typeof x === "string" && SESSION.test(x)) || !Array.isArray(links) || links.length > LINKS || !links.every((x) => typeof x === "string" && x.length <= 300 && ![undefined, "invalid"].includes(parseLinks(x) as never)))
		return Promise.resolve({ ok: false, error: `sb: claim-facts takes sessions, and at most ${LINKS} links` });
	const cars = o.cars() ?? [], mine = new Set(sessions as string[]);
	if (request.cmd === 'park-links') {
		const since = typeof request.since === 'number' ? request.since : undefined, strict = (request as { box?: boolean }).box === true, shared = strict ? undefined : sharedWait(o.slot, mine); // `box`: a report's links alone are asked about, nothing closes
		if (shared) return Promise.resolve({ ok: true, bossWait: true, refusal: `the open wait L${shared.n} with a teammate's device needs this session open: finish, answer or withdraw it first` });
		const slips = o.slips?.() ?? [], known = poolLinks(o.slot.stateDir), items = devicePool(o.slot.stateDir) ?? [], resolve = parkResolver(o.slot.stateDir, Date.now(), cars, ref => todoPlace(ref, slips));
		return Promise.all(links.map(async link => {
			const fact = await resolve(link);
			if (strict && link.startsWith('release:') && fact.state === 'open' && !await tracksRelease(o.slot.stateDir,link)) return `${link} has no tracked app and environment`;
			if (strict && link.startsWith('todo:') && fact.state === 'open' && !fact.knownOpen) return `${link} has no live todo`;
			// A todo nothing here knows is told to its waiter; it keeps no main from being parked.
			if ((fact.unknown && !link.startsWith('todo:')) || fact.state === 'ambiguous') return `${link} is unclear or unknown`;
			// The store says nothing of a ticket that is still open: its record does.
			if (/^(ticket|item):/.test(link) && known(link) === undefined && !items.some(it => `ticket:${it.source?.id}` === link)) return `${link} has no record on this computer, so its end cannot wake you`;
			if (fact.state === 'open') return;
			const end = since === undefined ? undefined : settledAt(o.slot.stateDir, link, cars, items) ?? (Date.now() - since > SAME_MS ? Infinity : -Infinity);
			if (end === undefined || end <= since!) return `${link} already settled (${fact.state})`;
		})).then(problems => ({ ok: true, bossWait: true, ...(strict && {box:true}), refusal: problems.find(Boolean) }));
	}
	const ships = shipSlips(o.slot.stateDir);
	return linkFacts(o.slot.stateDir, cars, links as string[]).then((facts) => ({ ok: true, links: facts, taken: takenWaits(o, sessions as string[]), ended: endedCars([...cars, ...ships.map((s) => s.life!.file)], mine), ...((slips) => slips && { flying: [...flyingWork(slips, mine), ...flyingWork(ships, mine)] })(o.slips?.()) }), (error: Error) => ({ ok: false, error: error.message }));
}

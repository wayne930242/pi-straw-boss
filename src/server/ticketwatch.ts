import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { boxRecord } from '../seat.ts';
import { StoreBusy, type WorkRecord } from "@weihung1017/work-store";
import { safeSession } from "../board.ts";
import { ticketsOf } from "../claims.ts";
import { lineageFiles } from "../ownersources.ts";
import { lineageOf } from "../pool/lineage.ts";
import { DEAD_HOLD_MS, type Item } from "../pool/rule.ts";
import { storeOf } from "../pool/store.ts";
import { endOf } from "../train/cars.ts";
import { endingOf, flying, inFlight, whereIs } from "./carplace.ts";
import { landedLine } from "./linkends.ts";
import { changeTicket, ticketClaims, type TicketClaim } from "../pool/tickets.ts";
import { idOfFile } from "../stragglerscan.ts";
import { readTickets } from "../ticketindex.ts";
import { putAway } from "../waitparking.ts";
import type { PoolWatchDeps } from "./poolwatch.ts";

const START_MS = 10 * 60_000;
type Notice = "done" | "dropped" | "dead";
async function completed(stateDir: string, head: string, ticket: string) {
	if (!safeSession(head)) return false;
	try {
		const file = JSON.parse(await readFile(join(stateDir, "capacity", `${head}.json`), "utf8"));
		const rows = readTickets(file.tickets).filter(r => r.id.toLowerCase() === ticket.toLowerCase());
		return file.session === head && rows.length > 0 && rows.every(r => r.status === "completed");
	} catch { return false; }
}

const GONE = new Set<string>(["open", "claimed", "sending", "sent"]);
/**
 * Whether the holder gave its work on the ticket back and has none left: then the ticket goes the same way, or nobody could take the work (docs/specs/2026-12-24-claims.md, "What giving back must hold"). This is the only place that frees one
 * for that, by what is on disk, so a busy file, a crash between two writes or a move by hand are all put right at a later look. Anything that does not read keeps the ticket: the item, the holder's list (`works`), its cars.
 */
async function givenUp(d: PoolWatchDeps, c: TicketClaim, head: string, items: readonly Item[], riding: boolean, own: (session: string) => boolean): Promise<boolean> {
	if (!d.slips || riding || !safeSession(head)) return false;
	const ticket = c.ticket.toLowerCase(), of = items.filter((it) => GONE.has(it.state) && ticketsOf(it.task).includes(ticket)), by = (x: string | undefined) => x !== undefined && own(x.replace(/^session:/, ""));
	if (of.some((it) => it.state === "claimed" && by(it.claim?.by))) return false;
	const at = Math.max(0, ...of.flatMap((it) => it.history.flatMap((h) => ((h.what === "returned" || (h.what === "posted" && it.movedUid !== undefined)) && by(h.by) ? [h.at] : []))));
	if (!at || at < c.at) return false;
	try {
		const file = JSON.parse(await readFile(join(d.stateDir, "capacity", `${head}.json`), "utf8"));
		return file.session === head && typeof file.updated === "number" && file.updated >= at && Array.isArray(file.works) && file.works.every((x: unknown) => typeof x === "string") && !file.works.includes(ticket);
	} catch { return false; }
}

/** `holds`: the lineage lives, sb put its head away until a wait ends, or its work for the ticket rides in a car: a sender may go once its car is received (docs/specs/2026-12-23-car-settle.md). `back`: that car came home to a lineage that closed, which the tower was told with the rework. Only the claim file changes. A return or close can occur between two looks; an older end can also predate a fresh start on a reopened ticket. */
function reconcile(c: TicketClaim, r: WorkRecord, head: string, holds: boolean, back: boolean, now: number, change: (next?: TicketClaim) => boolean): Notice | undefined {
	const l = r.local;
	if (l.state !== "claimed") {
		const end = l.state === "done" || l.state === "dropped" ? l.state : undefined;
		const left = c.uid || (end && Date.parse(l.ended ?? "") >= c.at) || l.log?.some(e => ["returned", "done", "dropped"].includes(e.what) && Date.parse(e.at) >= c.at);
		if (left) return change() ? end : undefined;
		if (!c.giveSeed && now - c.at >= START_MS) change();
		return;
	}
	const dead = holds ? undefined : c.dead?.head === head ? c.dead : { head, since: now };
	if (dead && back) return void change();
	if (dead && now - dead.since > DEAD_HOLD_MS) return change() ? "dead" : undefined;
	if (c.uid !== r.uid || dead !== c.dead) change({ ...c, uid: r.uid, dead, poolStart: undefined });
}

/** A ticket's user claim is never a pool lease. Recheck changes under the record lock (waitMs: 0), then notify only the winner of the file removal, outside both locks. */
export async function ticketLook(d: PoolWatchDeps, key: string, project: string, items: readonly Item[], now: number, unreadable: Map<string, Set<string>>, workspace: () => string | undefined) {
	const bad = new Set<string>(), claims = await ticketClaims(d.stateDir, key, file => bad.add(file));
	for (const file of bad) if (!unreadable.get(key)?.has(file)) d.log("pool-error", { text: `Unreadable local ticket claim: ${file}` });
	if (bad.size) unreadable.set(key, bad); else unreadable.delete(key);
	if (!claims.length) return;
	const memo = await lineageFiles(d.stateDir), store = storeOf(project), binding = store.info()?.binding;
	const inProject = (r: WorkRecord, c: TicketClaim) => r.remote?.id.toLowerCase() === c.ticket.toLowerCase() && (!binding || (binding.source === r.remote.source && binding.targets.includes(r.remote.target)));
	let snapshot: ReturnType<typeof store.list> | undefined;
	for (const claim of claims) try {
		const head = lineageOf(d.stateDir, claim.session, memo).at(-1)!, live = d.live().has(head);
		const slips = d.slips?.() ?? [], where = whereIs(slips.filter(s => s.tickets.some(t => t.toLowerCase() === claim.ticket.toLowerCase()) && (!s.life || flying(s) || Date.parse(endOf(s.life.file)?.at ?? "") >= claim.at) && lineageOf(d.stateDir, s.from, memo).at(-1) === head), slips);
		// An adopter's list may still lack what it adopted, so only what it gave back itself counts.
		if (live && await givenUp(d, claim, head, items, inFlight(where) || slips.some(s => s.unread && s.tickets.some(t => t.toLowerCase() === claim.ticket.toLowerCase())), s => s === head || lineageOf(d.stateDir, s, { ...memo, closeouts: [] }).at(-1) === head)) {
			if (changeTicket(d.stateDir, key, claim)) d.log("ticket-freed", { ticket: claim.ticket, by: head.slice(0, 8) });
			continue;
		}
		if (live && !claim.dead && claim.uid && items.some(it => it.id === claim.uid && it.state === "claimed")) continue;
		const change = (next?: TicketClaim) => changeTicket(d.stateDir, key, claim, next);
		const uid = claim.uid ?? (snapshot ??= store.list()).records.find(r => inProject(r, claim))?.uid;
		const closed = !memo.records.some(x => idOfFile(x.record.file) === head) && !memo.closeouts.some(x => x.record.main.session === head);
		const away = putAway(memo.records.find(x => idOfFile(x.record.file) === head)?.record, now) !== undefined;
		const holder = boxRecord(d.stateDir).owner(), orphan = claim.giveSeed && (!live || holder !== undefined && holder !== head);
		let notice: Notice | undefined, found = false, ended = false;
		if (uid) store.transact(uid, "pool", r => {
			if (inProject(r, claim)) {
				found = true;
				if (!orphan || r.local.state !== 'claimed') notice = reconcile(claim, r, head, live || away || inFlight(where), closed && where?.is === "back", now, next => {
					if (!next) ended = true;
					return change(next);
				});
			}
			return undefined;
		});
		// A known closure wins. Otherwise keep a confirmed but unsent give, even without a bound store.
		if (orphan && !ended) {
			if (!found && uid && store.tombs().has(uid)) { change(); continue; }
			const seat = boxRecord(d.stateDir), next = seat.owner() ?? seat.read().heir;
			if (next && d.live().has(next)) change({ ...claim, session: next, dead: undefined });
			else if (now - claim.at >= 86400000 && await d.tellTower(workspace(), `sb: ticket ${claim.ticket} in ${project} is still In Progress at the source. Its duty is gone and the give was not sent.`, `unsent:${key}:${claim.ticket}:${claim.at}`)) change();
			continue;
		}
		if (!found && !claim.giveSeed && now - claim.at >= START_MS) {
			// A start may have landed since the directory read. A bad *known* uid throws in transact above;
			// an unrelated unreadable record or tomb index must not extend an unconfirmed reservation.
			if (store.list().records.some(r => inProject(r, claim))) continue;
			const tomb = uid && store.tombs().get(uid);
			if (change() && tomb) notice = tomb.state;
		}
		if (!notice) continue;
		const ticket = claim.ticket;
		if (notice === "dead") {
			const ws = memo.records.find(x => idOfFile(x.record.file) === head)?.record.workspace ?? memo.closeouts.find(x => x.record.main.session === head)?.record.main.workspace;
			await d.tellTower(workspace() ?? ws, `sb: ticket ${ticket} in ${project} is still In Progress at the source with no live session here${where?.is === "landed" ? `; its car ${landedLine(endingOf(where))}: close it at the source if nothing is left of it.` : `. Use team_work pickup ${ticket} to resume it.`}`, `pool_ticket:${key}:${ticket}:${claim.at}`);
		} else if (live && !(await completed(d.stateDir, head, ticket))) {
			await d.tell(head, notice === "done" ? `pool_closed: ticket ${ticket} closed at the source. Your local claim is released; finish or delete your copy.` : `pool_dropped: ticket ${ticket} was dropped at the source. Stop work and delete your copy.`);
		}
	} catch (error) {
		if (!(error instanceof StoreBusy)) d.log("pool-error", { text: `Ticket claim: ${(error as Error).message}`.slice(0, 200) });
	}
}

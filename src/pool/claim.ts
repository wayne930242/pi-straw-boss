import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { safeSession } from "../board.ts";
import { ledgerList } from "../forkimport.ts";
import type { Ask } from "../host.ts";
import type { Kit } from "../state.ts";
import { readTickets } from "../ticketindex.ts";
import { claimNote, lookOf } from "../samework.ts";
import { claimReservation, deviceRoom } from "../workercap.ts";
import { boundRefusal, sourceFree } from "./bound.ts";
import { importClaim } from "./claim-import.ts";
import { holdsFor, lineageOf, sessionFile } from "./lineage.ts";
import { rank } from "./rank.ts";
import { claimBlock, importCall, type Item, type Links, mayClaim, type PoolMain } from "./rule.ts";
import { claimFile, claimItem, openPool, PoolBusy, poolEnabled, poolKey, poolLinks, readItem, readItems, returnItem, storeOf } from "./store.ts";
import { receivedRefusal } from "./target.ts";
import { startTicket } from "./ticket-start.ts";
import { ticketHolder, ticketTaken } from "./tickets.ts";
import { timeBlocked } from "./timeblock.ts";
import { poolMark } from "./waits.ts";

interface ClaimSide {
	cwd: string; key: string; project: string; id: string | undefined; ask: Ask | undefined;
	responder: { missing: boolean };
	main(): PoolMain; as(it: Item): string; attended(): boolean; remote(): boolean;
}

/** The local main indexes only, not the owner op's subject hits, other sources or peer queries. */
async function openTickets({ guiDir, s }: Kit) {
	const cap = join(guiDir, "capacity"), open = new Set<string>();
	const files = (await readdir(cap).catch(() => [])).filter(n => n.endsWith(".json") && !/^(?:_|ledger-|workspace-open-)/.test(n) && safeSession(n.slice(0, -5)));
	await Promise.all(files.map(async name => {
		try {
			const row = JSON.parse(await readFile(join(cap, name), "utf8"));
			if (row?.session !== name.slice(0, -5)) return;
			for (const t of readTickets(row.tickets)) if (t.status !== "completed") open.add(t.id.toLowerCase());
		} catch { /* absent or unreadable, as in the owner lookup */ }
	}));
	// This turn's own todo may not have reached the capacity file yet.
	for (const task of ledgerList(s.branch())?.tasks ?? []) {
		if (task.status !== "pending" && task.status !== "in_progress") continue;
		const ticket = (task.metadata as { ticket?: unknown } | undefined)?.ticket;
		if (typeof ticket === "string") open.add(ticket.trim().toLowerCase());
	}
	return open;
}

async function plainClaim(kit: Kit, side: ClaimSide, it: Item) {
	const { guiDir, pi, cfg, s, me } = kit;
	const now = cfg.now(), { key } = side, by = me(), tasks = ledgerList(s.branch())?.tasks ?? [];
	if (it.state === "claimed" && it.claim && holdsFor(guiDir, it.claim.by, by)) {
		const { n, cars, imported } = it.claim, copy = tasks.find(t => t.status !== "deleted" && ((m) => m?.item === it.id && m.claim === n)(poolMark(t)));
		// Its claim file is taken only by the session that claimed it, and once: an heir has the copy from the list it took over, which goes into an empty list.
		const old = tasks.length ? undefined : lineageOf(guiDir, it.claim.by).at(-2), list = old && sessionFile(guiDir, old), give = `give it back with pool ${JSON.stringify({ action: "return", item: it.id, why: "…" })}, and claim it again once it is on offer`;
		const get = it.claim.by === by && imported === undefined ? `import it with ${importCall(claimFile(guiDir, key, it.id, n))}` : list ? `import the list you took over with todo ${JSON.stringify({ action: "import", session: list })}` : give;
		return { refusal: `you hold pool item ${it.id} already (claim ${n}): ${copy ? `go on with your todo #${copy.id}` : cars?.length ? `its work is in the car you sent, which ends it; if that car came back, ${give}` : get}` };
	}
	const uids = new Set(tasks.flatMap(t => typeof t.uid === "string" ? [t.uid] : []));
	let got;
	try { got = claimItem(guiDir, key, it.id, { by, now, uids, who: side.as(it) }); }
	catch (e) { if (e instanceof PoolBusy) return { refusal: e.message }; throw e; }
	if ("refusal" in got) return got;
	const room = claimReservation(deviceRoom(guiDir, me, side.attended), got.item.task.points ?? 1, got.item.claim!.uid!);
	if (room) {
		returnItem(guiDir, key, it.id, { n: got.n, now, why: "no room on the device", uncounted: true, release: true });
		return { refusal: room };
	}
	const { task } = got.item, done = await importClaim(pi.events, by, task.subject, { item: it.id, claim: got.n, path: got.file });
	return withNote(kit, side.cwd, done, task);
}
/** The claim's answer, and what `task`, work somebody began, left on its branch. */
async function withNote<T extends { text: string }>(kit: Kit, cwd: string, done: T, task?: Item["task"]): Promise<T> {
	const note = task && await claimNote(lookOf(kit), task, cwd);
	return note ? { ...done, text: `${done.text}\n${note}` } : done;
}

/** A named request has exactly one choice. Ticket ids are local to this checkout; only an actual dispatch can cross pools. */
function choices(items: Item[], side: ClaimSide, now: number) {
	const { id, project } = side;
	if (id === undefined) return rank(items.filter(it => it.state === "open" && !timeBlocked(it.until, now) && sourceFree(it)), it => !!it.for && it.for.session === side.as(it));
	const named = items.find(it => it.id === id);
	if (named) return [named];
	const byTicket = items.filter(it => it.source?.id.toLowerCase() === id.toLowerCase());
	if (byTicket.length > 1) throw new Error(`Several records for ${id} in ${project}; specify the pool item id.`);
	if (!byTicket.length) throw new Error(`No pool item ${id} in the pool of ${project}`);
	return byTicket;
}

/** Only this explicit tool call considers tickets. Never hold a record lock over a peer, tracker or ledger call. */
export async function claimWork(kit: Kit, side: ClaimSide) {
	const { guiDir: dir, cfg, me } = kit, { key, cwd, project, id } = side, session = me();
	let items = readItems(dir, key);
	// ttt sync can be the first writer in the project. In that case sb has no pool marker yet.
	if (!items.length && side.main().tabMain && poolKey(cwd).key === key && storeOf(project).info()?.binding) {
		openPool(dir, cwd);
		items = readItems(dir, key);
	}
	let indexed: Set<string> | undefined, links: Links | undefined, unsupported = false, reason: string | undefined;
	const block = (it: Item) => claimBlock(it, items, cfg.now(), side.as(it), links ??= poolLinks(dir, key));
	const allowed = (it: Item) => session !== me() || side.remote() || !poolEnabled(dir) ? "the claiming session changed" : mayClaim(side.main(), it);
	const checkTicket = (it: Item, ticket: string) => {
		if (it.source?.id !== ticket || poolKey(cwd).key !== key || !sourceFree(it)) return `Ticket ${ticket} is not free at its source in this project.`;
		const folded = ticket.toLowerCase();
		if (indexed?.has(folded)) return `A main here has an open todo for ${ticket}.`;
		if (items.some(x => x.id !== it.id && x.state === "claimed" && typeof x.task.metadata?.ticket === "string" && x.task.metadata.ticket.toLowerCase() === folded)) return `Ticket ${ticket} is already on a claimed pool item.`;
		const reason = block(it), unavailable = `Ticket ${ticket} is not claimable now.`;
		if (reason && (id === undefined || reason === "other")) return unavailable;
		// A checkout can switch trackers or teams. Never send an old record's id to the new target.
		const store = storeOf(project), binding = store.info()?.binding, remote = store.get(it.id, { reach: true })?.remote;
		if (remote?.id !== ticket || (binding && (remote.source !== binding.source || !binding.targets.includes(remote.target)))) return reason ? unavailable : `Ticket ${ticket} is outside this workspace.`;
		if (reason === "time") return `Ticket ${ticket} is blocked until ${new Date(it.until!).toISOString()}.`;
		if (reason === "waits") return `Ticket ${ticket} is not claimable now: its waits are not done.`;
		return it.from && receivedRefusal(dir, it.from, cfg.now());
	};
	for (const candidate of choices(items, side, cfg.now())) {
		if (candidate.source) {
			if (unsupported) continue;
			indexed ??= await openTickets(kit);
		}
		const it = readItem(dir, key, candidate.id);
		if (!it || it.source?.id !== candidate.source?.id) continue;
		const denied = allowed(it);
		if (denied) { if (id !== undefined) reason = denied; continue; }
		const ticket = it.source?.id ?? it.task.metadata?.ticket;
		// Whoever holds the ticket takes the rest of its work too; a record of the ticket itself is claimed at its source, once.
		const own = (id: string) => !it.source && ((holder) => holder !== undefined && holdsFor(dir, holder, session))(ticketHolder(dir, key, id));
		if (typeof ticket === "string" && /^[a-z0-9_#./-]+$/i.test(ticket) && ticketTaken(dir, key, ticket) && !own(ticket)) {
			if (id !== undefined) reason = `Ticket ${ticket} is already held on this computer.`;
			continue;
		}
		if (it.source) {
			const source = it.source;
			const blocked = checkTicket(it, source.id);
			if (blocked) { if (id !== undefined) reason = blocked; continue; }
			if (side.responder.missing) {
				reason ??= boundRefusal({ id: it.id, source });
				unsupported = true;
				continue;
			}
			const recheck = async () => {
				indexed = await openTickets(kit);
				items = readItems(dir, key);
				links = undefined;
				const current = items.find(x => x.id === it.id);
				if (!current || current.task.points !== it.task.points) return `Ticket ${source.id} changed while checking ownership.`;
				return allowed(current) ?? checkTicket(current, source.id);
			};
			const result = await startTicket({ ...it, source }, { kit, session, key, cwd, ask: side.ask, attended: side.attended, recheck });
			// The ticket's own record names no branch; what somebody gave back of its work does.
			const left = () => items.filter((x) => x.state === "open" && x.task.metadata?.boundBranch && String(x.task.metadata.ticket).toLowerCase() === source.id.toLowerCase()).sort((a, b) => (b.last?.at ?? b.posted.at) - (a.last?.at ?? a.posted.at))[0]?.task;
			if (!("refusal" in result)) return withNote(kit, cwd, result, left());
			reason ??= result.refusal;
			unsupported = !!result.unsupported;
			if (result.unsupported === "session") side.responder.missing = true;
			indexed = undefined;
		} else {
			if (id === undefined && block(it)) continue;
			const result = await plainClaim(kit, side, it);
			if (!("refusal" in result)) return result;
			reason ??= result.refusal;
		}
	}
	if (id !== undefined) throw new Error(`Not claimed: ${reason ?? `pool item ${id} changed meanwhile`}`);
	throw new Error(`Nothing in the pool of ${project} is yours to claim now${reason ? `: ${reason}` : ""}`);
}

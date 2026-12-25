import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isPromise } from "node:util/types";
import { writeJson } from "../capacity.ts";
import type { Ask } from "../host.ts";
import type { Kit } from "../state.ts";
import { admitPoints, deviceRoom } from "../workercap.ts";
import { boundRefusal } from "./bound.ts";
import { importClaim } from "./claim-import.ts";
import type { Item, ItemSource } from "./rule.ts";
import { movesDir, newUid, readItem } from "./store.ts";
import { reserveTicket } from "./tickets.ts";

type Bound = Item & { source: ItemSource };
interface StartRequest { v: 1; sessionId: string; cwd: string; ticket: string; out?: unknown }
interface StartSide {
	kit: Kit; key: string; cwd: string; session: string; ask: Ask | undefined; attended(): boolean;
	/** Re-read local eligibility after the point query, before starting any tracker work. */
	recheck(): Promise<string | undefined>;
}
interface Refusal { refusal: string; unsupported?: "call" | "session" }
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** The server owns dispatch trust, recipients and the five-second clock. Only a hit refuses; a missing answer is never a negative answer. */
async function point(ask: Ask | undefined, ticket: string, pool: string) {
	const reply = await ask?.({ cmd: "owner-point", ticket, pool }, { start: "never" }).catch(() => undefined);
	const peers: unknown[] = Array.isArray(reply?.peers) ? reply.peers : [];
	for (const p of peers) if (object(p) && p.hit === true) return { refusal: `Ticket ${ticket} already has an owner on ${p.device}.` };
	const missing: unknown[] = Array.isArray(reply?.unknown) ? reply.unknown : [];
	const unknown = missing.filter(object).map(p => `${p.device} (${p.why})`);
	if (reply?.ok !== true) unknown.push(reply?.error || "sb server unavailable");
	else if (peers.some(p => !object(p) || p.hit !== false) || unknown.length !== missing.length || (reply.peers !== undefined && !Array.isArray(reply.peers)) || (reply.unknown !== undefined && !Array.isArray(reply.unknown))) unknown.push("invalid owner reply");
	else if (!peers.length && !unknown.length) unknown.push("no peer reports");
	// Somebody plans it there and nobody holds it: the claimant hears whose list it is on, and may ask.
	const lists = peers.flatMap(p => object(p) && nonempty(p.listed) ? [`${ticket} is on the list of "${p.listed}" on ${p.device}, not claimed there.\n`] : []);
	return { note: `${lists.join("")}${unknown.length ? `Peer ownership of ${ticket} unknown: ${unknown.join(", ")}.\n` : ""}` };
}

/** Only pi-team-work's TodoSeed fields enter the ledger, never a pool mark, a caller's proof or a session claim. */
function todoSeed(seed: unknown, ticket: string) {
	if (!object(seed) || !object(seed.metadata) || !nonempty(seed.metadata.ticket) || seed.metadata.ticket.toLowerCase() !== ticket.toLowerCase()) return;
	const { subject, description, anchor, next } = seed, { ticketSource } = seed.metadata;
	if (!nonempty(subject) || typeof description !== "string" || !nonempty(anchor) || typeof next !== "string" || (ticketSource !== undefined && !nonempty(ticketSource))) return;
	return { subject, description, anchor, next, metadata: { ticket: seed.metadata.ticket, ...(ticketSource !== undefined && { ticketSource }) } };
}

/** A responder reserves out synchronously, before any I/O. A throw (even from a second listener) can arrive after start ran. */
type StartResult = Refusal | { seed: NonNullable<ReturnType<typeof todoSeed>> };
async function start(events: Kit["pi"]["events"], request: StartRequest, it: Bound): Promise<StartResult | undefined> {
	try { events.emit("teamwork:start", request); }
	catch {
		if (isPromise(request.out)) await request.out.catch(() => {});
		return;
	}
	if (request.out === undefined) return { refusal: boundRefusal(it), unsupported: "session" };
	if (!isPromise(request.out)) return;
	const reply: unknown = await request.out.catch(() => undefined);
	if (!object(reply) || "error" in reply) return;
	if (reply.ok === true && !("refusal" in reply)) {
		const seed = todoSeed(reply.seed, it.source.id);
		return seed && { seed };
	}
	if (reply.ok !== false || "seed" in reply || !nonempty(reply.refusal)) return;
	// The v1 responder also uses a refusal envelope for a lost write result and a killed command.
	if (/check the tracker before retrying|did not (?:complete|finish within)/i.test(reply.refusal)) return;
	// No pool support still permits a manual start; a broken ttt or workspace does not. Both can change between calls.
	if (/does not support the shared pool/i.test(reply.refusal)) return { refusal: `${reply.refusal} ${boundRefusal(it)}`, unsupported: "call" };
	if (/^No ttt workspace at |^The workspace's source .+ is not one ttt |^ttt .*has no `ttt capabilities --toon`|^ttt .*too old for team_work|^ttt was not found/i.test(reply.refusal)) return { refusal: reply.refusal, unsupported: "call" };
	return { refusal: reply.refusal };
}

/** Definite refusals may advance the queue. Once a write might have taken, neither the ticket nor the choice of work is rolled back. */
export async function startTicket(it: Bound, side: StartSide): Promise<Refusal | Awaited<ReturnType<typeof importClaim>>> {
	const { kit: { guiDir: dir, pi, cfg }, session, cwd, key } = side, ticket = it.source.id;
	const held = reserveTicket(dir, { session, cwd, ticket, now: cfg.now() });
	if ("refusal" in held) return held;
	const uid = newUid(), device = deviceRoom(dir, () => session, side.attended);
	let reservation: string | undefined, sent = false, keep = false, note = "";
	try {
		if (held.key !== key) return { refusal: `The project for ${ticket} changed.` };
		const check = await point(side.ask, ticket, held.key);
		if (check.refusal) return { refusal: check.refusal };
		note = check.note ?? "";
		const refusal = await side.recheck();
		if (refusal || !held.pending()) return { refusal: refusal ?? `The reservation for ${ticket} changed.` };
		const budget = device.budget(), points = it.task.points ?? 1;
		if (!device.attended() && budget !== undefined) {
			const room = admitPoints(device, budget, points, { session, worker: `pool:${uid}` });
			if ("refusal" in room) return { refusal: `${room.refusal}: this item needs ${points}` };
			reservation = room.id;
		}
		sent = keep = true;
		const result = await start(pi.events, { v: 1, sessionId: session, cwd, ticket }, it);
		if (result && "refusal" in result && readItem(dir, key, it.id)?.state === "open") {
			keep = false;
			return { ...result, refusal: note + result.refusal };
		}
		if (!result || !("seed" in result)) throw new Error(`${note}Claim of ${ticket} is unconfirmed. Check the tracker. Do not claim again.`);
		const moveId = randomUUID(), folder = movesDir(dir, key), file = `${it.id}-${moveId}.json`, path = join(folder, file);
		const task = { ...result.seed, uid, id: 1, status: "pending", ...(it.task.points !== undefined && { points }) };
		try { writeJson(folder, file, { kind: "todo/move-v1", moveId, from: `pool:${key}`, to: session, tasks: [task] }); }
		catch { throw new Error(`${note}Claimed ${ticket}, but could not write ${path}. Do not claim again. Use team_work pickup ${ticket} to recover.`); }
		const imported = await importClaim(pi.events, session, task.subject, { item: it.id, ticket, path });
		return { ...imported, text: note + imported.text };
	} finally {
		if (!keep) held.release(!sent);
		if (reservation) {
			if (!keep) device.store.drop(reservation);
			else try { device.store.launched(reservation); } catch { /* expires like a regular claim */ }
		}
	}
}

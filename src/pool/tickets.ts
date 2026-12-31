import {draining} from '../boxstart.ts';
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { safeSession } from "../board.ts";
import { sideLock } from "./side.ts";
import { isItemId, openPool, poolDir, readPools } from "./store.ts";
import { takeWork, undoPart } from "../work/store.ts";

// The user holds the record in the work store. Only this computer knows which session started it (§13.4).
export interface TicketClaim {
	v: 1; ticket: string; session: string; at: number;
	/** Set only once the look saw the record claimed, never just because a candidate has a uid. */
	uid?: string;
	giveSeed?: {subject:string;description:string};
	unconfirmedGive?: true;
	/** Only a pool request can roll back, and only through its own first pre-claim event. */
	poolStart?: { token: string; entered?: true };
	dead?: { head: string; since: number };
}
const ticketsDir = (stateDir: string, key: string) => join(poolDir(stateDir, key), "tickets");
// Never use ticketField's display truncation as identity. Escape the slash in a forge id, and Windows device basenames.
const stem = (ticket: string) => {
	if (!/^[a-z0-9_#./-]+$/i.test(ticket)) throw new Error("invalid ticket id");
	const id = encodeURIComponent(ticket.toLowerCase());
	return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(id) ? `~${id}` : id;
};
const fileOf = (dir: string, ticket: string) => join(dir, `${stem(ticket)}.json`);
const validTime = (ms: number) => Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15;
function parse(file: string, dir: string, data: string): TicketClaim {
	const c = JSON.parse(data) as TicketClaim;
	if (c?.v !== 1 || typeof c.ticket !== "string" || fileOf(dir, c.ticket) !== file || typeof c.session !== "string" || !safeSession(c.session) || !validTime(c.at)
		|| (c.poolStart !== undefined && (typeof c.poolStart?.token !== "string" || (c.poolStart.entered !== undefined && c.poolStart.entered !== true)))
		|| (c.uid !== undefined && !isItemId(c.uid)) || (c.dead !== undefined && (typeof c.dead.head !== "string" || !safeSession(c.dead.head) || !validTime(c.dead.since)))) throw new Error("invalid ticket claim");
	return c;
}
function current(dir: string, file: string) {
	if (!lstatSync(file).isFile()) throw new Error("invalid ticket file");
	return parse(file, dir, readFileSync(file, "utf8"));
}
// wx a private file, then publish without replacement in one link, as work-store creates a record. A crash during the write cannot leave a torn reservation.
function put(dir: string, claim: TicketClaim, create: boolean) {
	const file = fileOf(dir, claim.ticket), temp = join(dir, `.${randomUUID()}.tmp`);
	try {
		writeFileSync(temp, `${JSON.stringify(claim)}\n`, { flag: "wx", mode: 0o600 });
		if (create) linkSync(temp, file); else renameSync(temp, file);
	} finally { rmSync(temp, { force: true }); }
}
/** The ranker's cheap exclusion. The reservation, not this read, decides a race. */
export const ticketTaken = (stateDir: string, key: string, ticket: string) => existsSync(fileOf(ticketsDir(stateDir, key), ticket));
/** Who holds the ticket here; undefined when nobody does, or when its file does not read (then `ticketTaken` says it is held). */
export function ticketHolder(stateDir: string, key: string, ticket: string): string | undefined {
	const dir = ticketsDir(stateDir, key);
	try { return current(dir, fileOf(dir, ticket)).session; } catch { return undefined; }
}
/** Whether any pool of this computer has a claim on the ticket: what a piece of work asks when it holds one (server/worklook.ts). A claim that cannot be read counts. */
export const ticketClaimed = (stateDir: string, ticket: string) => readPools(stateDir).some(({ key }) => { try { return ticketTaken(stateDir, key, ticket); } catch { return true; } });
/** One point read for the owner op; the minute look reads the directory instead. Neither trusts a file under the wrong name. */
async function read(dir: string, file: string, invalid?: (file: string) => void): Promise<TicketClaim | undefined> {
	try { return parse(file, dir, await readFile(file, "utf8")); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") invalid?.(file);
		return undefined;
	}
}
export function ticketOwner(stateDir: string, key: string, ticket: string) {
	const dir = ticketsDir(stateDir, key);
	return read(dir, fileOf(dir, ticket));
}
export async function ticketClaims(stateDir: string, key: string, invalid: (file: string) => void): Promise<TicketClaim[]> {
	const dir = ticketsDir(stateDir, key), entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const files = entries.filter(e => e.isFile() && e.name.endsWith(".json"));
	return (await Promise.all(files.map(e => read(dir, join(dir, e.name), invalid)))).filter(c => c !== undefined);
}
/** Wrap rechecks claims synchronously right before writing, reporting and closing. */
export function heldTickets(stateDir: string, key: string, mine: (holder: string) => boolean, skipUnreadable = false) {
	const dir = ticketsDir(stateDir, key);
	if (!existsSync(dir)) return false;
	return readdirSync(dir).some(name => {
		if (!name.endsWith('.json')) return false;
		let claim: TicketClaim;
		try { claim = current(dir, join(dir, name)); }
		catch (error) { if (skipUnreadable) return false; throw error; }
		return mine(claim.session);
	});
}
/** A stale look or a late refusal must not overwrite or remove a later claimant. Never hold the lock over a tracker call or notice. */
export function changeTicket(stateDir: string, key: string, seen: TicketClaim, next?: TicketClaim): boolean {
	return changeIf(ticketsDir(stateDir, key), seen.ticket, c => JSON.stringify(c) === JSON.stringify(seen), next);
}
/** A work-store look can add uid during a push. It does not supersede the seat's reservation. */
export function settleGive(dir:string,key:string,seen:TicketClaim,seed?:TicketClaim['giveSeed']){
 return changeIf(ticketsDir(dir,key),seen.ticket,c=>c.session===seen.session&&c.at===seen.at,seed?{...seen,giveSeed:seed,unconfirmedGive:undefined,poolStart:undefined}:undefined);
}
function changeIf(dir: string, ticket: string, matches: (claim: TicketClaim) => boolean, next?: TicketClaim): boolean {
	const file = fileOf(dir, ticket);
	return sideLock(dir, stem(ticket), () => {
		if (!existsSync(file) || !matches(current(dir, file))) return false;
		if (next) put(dir, next, false); else rmSync(file);
		return true;
	});
}
interface Reservation { key: string; beginGive?(): boolean; pending(): boolean; release(beforeStart?: boolean): boolean }
/** A pool claim must win a new file. Only the synchronous pre-claim event may reenter via the current lineage head. */
export function reportedClaim(stateDir:string,ticket:string){
	try{
		const records=JSON.parse(readFileSync(join(stateDir,'capacity','_box.json'),'utf8')).reports?.night?.received;
		return Array.isArray(records)&&records.some(r=>!r.message?.ended&&r.message?.ticket?.toLowerCase()===ticket.toLowerCase());
	}catch{return false;}
}
export function reserveTicket(stateDir: string, o: { cwd: string; ticket: string; session: string; now: number; /** Its title, where the caller has it, and the main whose child `session` is: whose piece of work it is (work/store.ts). */ title?: string; main?: string }, head?: (session: string) => string): Reservation | { refusal: string } {
	try {
		const { ticket, session, now: at } = o;
		const blocked=draining(stateDir,at);if(blocked)return {refusal:blocked};
		if(reportedClaim(stateDir,ticket))return {refusal:`A box already claimed ${ticket}. Read the box report.`};
		if (!safeSession(session) || !validTime(at)) return { refusal: "Invalid ticket claimant." };
		const name = stem(ticket), key = openPool(stateDir, o.cwd), dir = ticketsDir(stateDir, key), file = fileOf(dir, ticket);
		return sideLock(dir, name, () => {
			if (existsSync(file)) {
				let held: TicketClaim;
				try { held = current(dir, file); }
				catch { return { refusal: `Could not read the local claim for ${ticket}. Check ${file} before retrying.` }; }
				const holder = head?.(held.session) ?? held.session;
				if (!head || holder !== session) return { refusal: `Ticket ${ticket} is already held by pi session ${holder} on this computer.` };
				// Give this attempt its full grace period: work given back before it frees the ticket no more (server/ticketwatch.ts). A later retry supersedes the pool's right to roll back.
				const poolStart = held.poolStart && !held.poolStart.entered ? { ...held.poolStart, entered: true as const } : undefined;
				put(dir, { ...held, at, poolStart, giveSeed:undefined, unconfirmedGive:poolStart?held.unconfirmedGive:undefined }, false);
				return { key, pending: () => false, release: () => false };
			}
			const poolStart = head ? undefined : { token: randomUUID() };
			put(dir, { v: 1, ticket, session, at, poolStart }, true);
			const worker = o.main || session, undone = (freed: boolean) => (freed && undoPart(stateDir, worker, (p) => p.item === undefined && p.ticket === ticket && p.at === at), freed);
			takeWork(stateDir, { owner: { kind: "session", id: worker }, part: { origin: { kind: "ticket", ref: ticket }, ticket, ...(o.title ? { title: o.title } : {}) }, now: at });
			const mine = (c: TicketClaim) => !!poolStart && !c.uid && c.session === session && c.poolStart?.token === poolStart.token;
			// A direct start by this same session during the point query owns the file now, not the pool.
			const pending = (c: TicketClaim) => mine(c) && !c.poolStart?.entered;
			// Record the outstanding request before invoking the tracker. A concurrent look may clear poolStart when it finds a uid.
			const beginGive=()=>changeIf(dir,ticket,pending,{v:1,ticket,session,at,poolStart,unconfirmedGive:true});
			return { key, beginGive, pending: () => existsSync(file) && pending(current(dir, file)), release: beforeStart => undone(!!poolStart && changeIf(dir, ticket, beforeStart ? pending : mine)) };
		}, 2000);
	} catch { return { refusal: "Could not reserve this ticket on this computer. Check the local pool and retry." }; }
}
/** A main closing after handover loses its role record. Preserve the same head for ticket claims too. */
export function handOnTickets(stateDir: string, through: (holder: string) => boolean, head: string) {
	for (const { key } of readPools(stateDir)) {
		const dir = ticketsDir(stateDir, key);
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
		for (const entry of entries) if (entry.isFile() && entry.name.endsWith(".json")) try {
			const c = current(dir, join(dir, entry.name));
			if (c.session !== head && through(c.session)) changeTicket(stateDir, key, c, { ...c, session: head, dead: undefined });
		} catch { /* a busy claim must not stop the rest of the handover */ }
	}
}

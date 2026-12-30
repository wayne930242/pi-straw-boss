import { randomUUID } from "node:crypto";
import { isPromise } from "node:util/types";
import type { WorkRecord } from "@weihung1017/work-store";
import { ticketField } from "../boardticket.ts";
import { ruleStop } from "../rules/gate.ts";
import { readSent } from "../capacity.ts";
import { ledgerList } from "../forkimport.ts";
import type { Kit } from "../state.ts";
import { slipsInText } from "../train/cars.ts";
import { holdsFor, lineageHead } from "./lineage.ts";
import { excluded, namesTicket, promotionDue, promotionKey, promotionRecipient } from "./promotion-facts.ts";
import { claimPriority } from "./rank.ts";
import type { Item } from "./rule.ts";
import { itemOf, readSide } from "./side.ts";
import { findItem, homeOf, isItemId, poolDir, poolEnabled, poolKey, poolsDir, readItem, storeOf, ticketsOff } from "./store.ts";
import { poolMark } from "./waits.ts";
import { longPark } from './timeblock.ts';

const localFacts = (r: WorkRecord) => ((r.ext ??= {}).sb ??= {});
const view = (dir: string, key: string, project: string, r: WorkRecord) => itemOf(r, readSide(poolDir(dir, key), r.uid), project, homeOf(dir));

/** /boss requests a notice, never a tracker write in the command handler. */
export function requestPromotion(dir: string, id: string): string {
	if (!poolEnabled(dir)) return "The work pool is off.";
	const found = findItem(dir, id);
	if (!found) return `No pool item ${id}.`;
	const { key, item: { project } } = found, store = storeOf(project);
	if (!store.info()?.binding) return `No tracker binding for ${project}. ${id} stays in the pool.`;
	const saved = store.transact(id, "pool", r => {
		const it = view(dir, key, project, r);
		if (!it) return;
		const refusal = excluded(it);
		if (refusal) throw new Error(refusal);
		localFacts(r).promoteRequested = true;
		return r;
	});
	if (!saved) return `No pool item ${id}.`;
	if (readSent(poolsDir(dir))[promotionKey(key, id, true)] !== undefined) return `Promotion notice already sent for ${id}. The pool does not send it twice.`;
	return `Promotion requested for ${id}. The pool sends one notice to the holder, poster or project tower.`;
}

/** A successful outgoing slip (same parser as carrows.ts). Only an explicit item id links it to pool work, not a subject or a wait. */
export function recordPoolSlips(dir: string, cwd: string, session: string, message: string) {
	for (const slip of slipsInText(message)) {
		if (slip.over || slip.problems?.length || (slip.coordinator ?? session) !== session) continue;
		for (const id of slip.tickets.filter(isItemId)) {
			const { project, key } = poolKey(cwd);
			storeOf(project).transact(id, "pool", r => {
				const it = view(dir, key, project, r);
				if (!it || excluded(it) || r.local.cars?.includes(slip.head)) return;
				const owner = it.claim?.by ?? (it.posted.by.startsWith("session:") ? it.posted.by.slice(8) : undefined);
				if (!owner || !holdsFor(dir, owner, session)) return;
				(r.local.cars ??= []).push(slip.head);
				return r;
			});
		}
	}
}

interface CreateRequest { v: 1; cwd: string; item: string; priority: number; out?: unknown }
type Reply = { ticket: string } | { refusal: string; noWrite: boolean };
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** pi-team-work 0.7 has no typed write status. Match only its preflight errors and ttt 4.2.1's explicit negative receipt, never a substring of a create error. */
function noWrite(reason: string): boolean {
	if (/^ttt create \(exit \d+\): Issue not created: /.test(reason)) return true;
	if (/^(?:The pool request needs an absolute cwd\.|Pool create needs an item uid and a priority from 1 to 4\.)$/.test(reason)) return true;
	if (/^(?:No ttt workspace at |The workspace's source \S+ is not one ttt |ttt was not found(?: \(|\.))/.test(reason)) return true;
	if (/^ttt (?:\S+|\(version unknown\)) (?:does not support the shared pool\.|has no `ttt capabilities --toon`|is too old for team_work)/.test(reason)) return true;
	return /^(?:(?:Cannot verify )?ttt config show \(exit |ttt (?:capabilities|config) did not finish within \d+ s\.$)/.test(reason);
}

/** pi-team-work 0.7 reserves out during emit. A refusal can also mean ttt lost the result of a write. */
async function create(events: Kit["pi"]["events"], req: CreateRequest): Promise<Reply | undefined> {
	try { events.emit("teamwork:create", req); }
	catch {
		if (isPromise(req.out)) await req.out.catch(() => {});
		return;
	}
	if (req.out === undefined) return { noWrite: true, refusal: "No pi-team-work listener. Promotion needs pi-team-work 0.7 and ttt 4.2 or later." };
	if (!isPromise(req.out)) return;
	const reply: unknown = await req.out.catch(() => undefined);
	if (!object(reply) || Object.keys(reply).length !== 1) return;
	if (typeof reply.ticket === "string" && ticketField(reply.ticket).ticket === reply.ticket) return { ticket: reply.ticket };
	if (typeof reply.refusal !== "string" || !reply.refusal.trim()) return;
	return { refusal: reply.refusal, noWrite: noWrite(reply.refusal) };
}

function myCopy(kit: Kit, key: string, it: Item) {
	const claim = it.claim;
	if (!claim || it.state !== "claimed" || !holdsFor(kit.guiDir, claim.by, kit.me())) return;
	return ledgerList(kit.s.branch())?.tasks.find(t => {
		const mark = poolMark(t);
		return mark?.item === it.id && mark.key === key && mark.claim === claim.n && (t.status === "pending" || t.status === "in_progress");
	});
}

function todoHint(kit: Kit, key: string, it: Item, ticket: string) {
	if (!it.claim || it.state !== "claimed" || !holdsFor(kit.guiDir, it.claim.by, kit.me())) return "";
	const todo = myCopy(kit, key, it), metadata = object(todo?.metadata) ? todo.metadata : it.task.metadata;
	if (it.claim.ticketed || (todo && metadata?.ticket !== undefined)) return "";
	const action = { action: "update", id: todo?.id ?? "<your todo number>", metadata: { ticket } };
	const proof = metadata?.priority === "urgent" ? ` First read team_work ${JSON.stringify({ action: "pickup", ticket })}. Continue only if it confirms Urgent.` : "";
	return `${proof} ${todo ? "Update your copy" : "After importing the claim, use its todo number"}: todo ${JSON.stringify(action)}.`;
}

interface Caller {
	key: string; project: string; cwd: string; id: string;
	role(): "main" | "tower" | undefined;
	remote(): boolean;
	towerMay(key: string, project: string): Promise<void>;
	bossTurn(): boolean;
}

/** A post or wait serves the poster its long-park notice in the same call. Persist the whole batch first:
 * a refused or uncertain write for one item must not lose its siblings, or send any of them through post again. */
export async function promoteParks(kit: Kit, caller: Omit<Caller, 'id'>, items: readonly Item[], reply: { text: string; details: object }, hint?: (local: Item[]) => string) {
	const parked = items.filter(it => longPark(it, kit.cfg.now()) && !excluded(it) && !namesTicket(it));
	const text = (bound: Set<string>) => reply.text + (hint?.(items.filter(it => !it.source && !bound.has(it.id))) ?? '');
	if (!parked.length || ticketsOff(kit.guiDir, caller.project) || !storeOf(caller.project).info()?.binding) return { ...reply, text: text(new Set()) };
	const tickets: { item: string; ticket: string }[] = [], messages: string[] = [];
	for (const it of parked) {
		try {
			const result = await promote(kit, { ...caller, id: it.id }, it);
			tickets.push(result.details);
			messages.push(result.text);
		} catch (error) {
			messages.push(`${it.id} stays posted with its deadline of ${new Date(it.until!).toISOString()}. Do not post again. Follow the promotion notice only if no ticket was created.`,
				`Ticket creation for ${it.id}: ${(error as Error).message}`);
		}
	}
	const posted = text(new Set(tickets.map(t => t.item)));
	return { text: [posted, ...messages].join('\n'), details: { ...reply.details, tickets }, isError: tickets.length !== parked.length };
}

/** D8. Save one attempt on the shared record, not a session or process lock. A crash after this point cannot license another issue. */
export async function promote(kit: Kit, caller: Caller, parked?: Item) {
	const { guiDir: dir, cfg, s, me } = kit, { key, project, cwd, id } = caller, session = me(), role = caller.role();
	const invalid = () => new Error(`No promotable pool item ${id} in ${project}`);
	if (!isItemId(id) || !session || !role || !readItem(dir, key, id)) throw invalid();
	if (role === "tower") await caller.towerMay(key, project);
	const live = new Set((await s.c.listSessions()).map(x => x.id));
	if (caller.role() !== role || caller.remote() || me() !== session || s.closing || s.rotating || s.saved.successor || !poolEnabled(dir) || poolKey(cwd).project !== project) throw invalid();
	const reservation = reservePromotion(dir, { key, project, id, cwd }, live, cfg.now(), { kit, session, role, boss: caller.bossTurn(), parked });
	return finishPromotion(kit, reservation);
}

type Target = Pick<Caller, "key" | "project" | "id" | "cwd">;
interface SessionCaller { kit: Kit; session: string; role: "main" | "tower"; boss: boolean; parked?: Item }
/** A run has no session ledger or broker. Its server checks the project and live sessions, then reserves the same attempt as a resident tower. */
export function reservePromotion(dir: string, target: Target, live: ReadonlySet<string>, now: number, source: SessionCaller | "tower-run") {
	const caller = source === "tower-run" ? undefined : source;
	const { key, project, id } = target, parked = caller?.parked;
	const invalid = () => new Error(`No promotable pool item ${id} in ${project}`);
	if (!poolEnabled(dir)) throw invalid();
	const store = storeOf(project), attempt = randomUUID();
	const noticed = readSent(poolsDir(dir))[promotionKey(key, id, true)] !== undefined;
	let priority: number | undefined;
	const reserved = store.transact(id, "pool", r => {
		const it = view(dir, key, project, r);
		if (!it || r.uid !== id || r.local.reach !== undefined) throw invalid();
		const recipient = promotionRecipient(it, true, x => lineageHead(dir, x), live);
		if (recipient ? recipient !== caller?.session : caller?.role === "main") throw new Error("Only the live holder, else the poster, else the project's tower promotes this item.");
		// The holder may have added the ticket before this sb version, or while the sidecar was busy.
		const metadata = caller && myCopy(caller.kit, key, it)?.metadata;
		const refusal = object(metadata) && metadata.ticket !== undefined ? "the item already has a ticket" : excluded(it);
		if (refusal) throw new Error(`Not promoted: ${refusal}.${it.source && caller ? todoHint(caller.kit, key, it, it.source.id) : ""}`);
		if (!store.info()?.binding) throw new Error(`No tracker binding for ${project}. ${id} stays in the pool.`);
		if (parked) {
			if (it.posted.by !== `session:${caller?.session}` || it.until !== parked.until || !longPark(it, now)) throw invalid();
		} else if (!caller?.boss && (!noticed || !promotionDue(it, now, true))) throw new Error("Promote only on the pool's notice or the boss's request.");
		priority = claimPriority(it);
		const stop = it.promotion?.boss ? undefined : ruleStop(dir, "ticket.create", { projects: [project], path: target.cwd, role: caller?.role ?? "tower", ...(caller ? { sessions: [caller.session] } : {}), urgent: priority === 1, now, ...(caller ? { key: id } : {}) }); // the promotion he asked for himself is his own act
		if (stop) throw new Error(`Not promoted: ${stop} ${id} stays in the pool.`);
		localFacts(r).promoting = attempt;
		return r;
	});
	if (!reserved || !priority) throw invalid();
	return { ...target, attempt, priority };
}

/** pi-team-work listens on the calling pi's bus, not in the sb server. */
export async function finishPromotion(kit: Kit, reservation: ReturnType<typeof reservePromotion>) {
	const { key, project, cwd, id, attempt, priority } = reservation, { guiDir: dir, pi } = kit, store = storeOf(project);
	// ttt needs this very record's lock to bind it as sync. No pool lock spans emit or the response.
	const result = await create(pi.events, { v: 1, cwd, item: id, priority });
	const record = store.get(id), remote = record?.remote, binding = store.info()?.binding;
	const verified = result && "ticket" in result && record?.uid === id && remote?.id === result.ticket && binding?.source === remote.source && binding.targets.includes(remote.target);
	if (verified || (result && "refusal" in result && result.noWrite && !remote)) {
		store.transact(id, "pool", r => {
			if (r.ext?.sb?.promoting !== attempt) return;
			delete r.ext.sb.promoting;
			return r;
		});
		if ("refusal" in result) throw new Error(result.refusal);
		const ticket = result.ticket, item = readItem(dir, key, id);
		return { text: `Bound ${id} to ${ticket}.${item ? todoHint(kit, key, item, ticket) : ""}`, details: { item: id, ticket } };
	}
	const reported = result && "ticket" in result ? result.ticket : undefined;
	const reason = reported ? `pi-team-work reported ${reported}. ` : result && "refusal" in result ? `${result.refusal} ` : "";
	const item = reported && !remote && readItem(dir, key, id);
	const hint = reported && item && todoHint(kit, key, item, reported);
	throw new Error(`${reason}Promotion of ${id} is unconfirmed. Check the tracker; do not create another ticket.${hint ? ` If this is the correct ticket:${hint}` : ""}`);
}

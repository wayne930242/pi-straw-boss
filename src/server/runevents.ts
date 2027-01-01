import { phrase } from "./phrase.ts";
import { bodyOf, fieldsOf } from "../header.ts";
import type { Pane, Session } from "../herdr.ts";
import { nameOf } from "../reach.ts";
import { slipsInText } from "../train/cars.ts";
import { readWaits } from "./linkwaits.ts";
import { headId, type Slot } from "./record.ts";
import type { RunWho } from "./rungate.ts";
import { isManifest } from "./towergate.ts";
import { legacyRecord, readRun, settledOf } from "./towerrunstore.ts";
import { type QueuedEvent, readQueue } from "./towerstore.ts";

// What a tower run took, as its tools read it (towerruntool.ts `runToolFor`): the intercom events of the run's queue that the run took, each checked against the broker and Herdr before it binds anything. The header is the sender's own words
// written by the sender's code, so the server reads fields, never text. Kept out of towers.ts.

export interface RunEventsDeps { slot: Slot; ws: string; who: RunWho; label: string; read(): Promise<{ sessions: Session[]; ps: Pane[] }>; /** An ally run: the ids of its device's messages it took. */ ally?: () => readonly string[] }
/**
 * An event the run took, as a tool call's acks read it (runtools.ts `turnAct`, `tower_reply`): its sender, and whether only what names it settles it, a car slip (a confirmed forward of it, a reply that names it) or a waits-on call (`waitsOn.event`,
 * a reply to its raiser): never another act in its turn.
 */
export interface Took { id: string; from?: string; slip: boolean; wait: boolean }
/** A main's `call_tower` that waits on a teammate device (docs/specs/2026-11-21-box-mac-waits.md §2.1), as its header says. */
export interface WaitEvent { id: string; from: { id: string; name?: string }; short: string; owner: string; what: string; /** The derived event sb tried it under itself, and tries it again under (waitunsent.ts): the ledger holds one wait of it. */ dlv?: string }

/** The waits-on events each run forwarded with `waitsOn.event` or answered with a `tower_reply` to its raiser, kept for the run's life (a restart forgets them, and the guard then names the event again). */
const handled = new Map<string, Set<string>>();
export const markHandled = (run: string, event: string) => {
	handled.set(run, (handled.get(run) ?? new Set()).add(event));
	for (const key of handled.keys()) if (handled.size > 200) handled.delete(key); else break;
};
/** The car slip events each run's forwards delivered (runtools.ts `forwarded`: a stamped send some session confirmed), apart from the ones it answered or let go (`handled`): only a delivered copy stands in for another (FWD-F002). */
const delivered = new Map<string, Set<string>>();
export const markDelivered = (run: string, event: string) => {
	delivered.set(run, (delivered.get(run) ?? new Set()).add(event));
	for (const key of delivered.keys()) if (delivered.size > 200) delivered.delete(key); else break;
};
const waitOf = (e: { id: string; from?: { id: string; name?: string }; text: string; dlv?: string }): WaitEvent | undefined => {
	const f = fieldsOf(e.text);
	return f?.kind === "call_tower" && f["waits-on"] && f["waits-cancel"] !== "yes" && e.from ? { id: e.id, from: e.from, short: f["waits-on"], owner: f["waits-owner"] ?? "", what: f["waits-what"] ?? "", ...(e.dlv ? { dlv: e.dlv } : {}) } : undefined;
};
/** A coordinator's car slip: a `call_tower` (why=shared) whose text carries a slip the integrator's door opens (runtools.ts `slipOf`), and no train manifest (whose slips are sb's own, towergate.ts). */
interface SlipCall { id: string; from: { id: string; name?: string }; app: string; tickets: string[]; heads: string[]; /** The text as a copy is compared: line ends and trailing blanks aside. */ body: string }
const slipCallOf = (e: { id: string; from?: { id: string; name?: string }; text: string }): SlipCall | undefined => {
	const f = fieldsOf(e.text), body = bodyOf(e.text);
	if (f?.kind !== "call_tower" || f.why !== "shared" || !e.from || isManifest(body)) return undefined;
	const slips = slipsInText(body);
	return slips.length ? { id: e.id, from: e.from, app: slips[0]!.app, tickets: slips.flatMap((s) => s.tickets), heads: slips.map((s) => s.head), body: body.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim() } : undefined;
};

/** A car slip or a waits-on call (`Took`): the boss's being in a run does not settle it. */
export const namedOnly = (e: Pick<QueuedEvent, "id" | "from" | "text">): boolean => slipCallOf(e) !== undefined || waitOf(e) !== undefined;
/** The brief's lines for events that come back to a run: the ones a run that crashed may have handled, and the ones a run took and ended without acting on (runend.ts `finish`). */
export function returnFlags(events: readonly Pick<QueuedEvent, "flag">[]): string[] {
	const n = (flag: string) => events.filter((e) => e.flag === flag).length, crashed = n("crash"), returned = n("returned");
	return [
		...(crashed ? [`${crashed} event${crashed > 1 ? "s were" : " was"} possibly handled by a run that crashed: check before acting.`] : []),
		...(returned ? [`${returned} event${returned > 1 ? "s" : ""} came back from a run that ended without acting on ${returned > 1 ? "them" : "it"} or a handoff note: check what was done, then handle ${returned > 1 ? "them" : "it"}.`] : []),
	];
}

/**
 * A work event a run may hand on as a dispatched item (docs/specs/2026-12-11-tower-dispatch.md §4): a route call (from a main or a tower), the boss's own message, a head relay, another tower's `tower_send`, and
 * the pool notices `pool_waits`, `dispatch_handed` and `dispatch_returned` (their item). Car slips keep the integrator's door, and waits-on calls, milestones, shared heads-ups and other notices are no work events.
 */
export interface WorkEvent { id: string; kind: "route" | "boss" | "relay" | "tower" | "waits" | "handed" | "returned"; from: { id: string; name?: string }; body: string; route?: string; dlv?: string; item?: string; ask?: string }
const NOTICE = /^(pool_waits|dispatch_handed|dispatch_returned): (p_[a-z2-7]{10}) /;
export function workEventOf(e: QueuedEvent, head: string): WorkEvent | undefined {
	if (e.kind === "boss") return { id: e.id, kind: "boss", from: { id: "boss", name: "the boss" }, body: e.note ? `${e.note}\n\n${e.text}` : e.text };
	if (e.kind === "notice") {
		const m = NOTICE.exec(e.text);
		return m ? { id: e.id, kind: m[1] === "pool_waits" ? "waits" : m[1] === "dispatch_handed" ? "handed" : "returned", from: { id: "sb", name: "sb" }, body: e.text, item: m[2]! } : undefined;
	}
	const f = fieldsOf(e.text);
	if (e.kind !== "intercom" || !e.from || !f) return undefined;
	if (f.kind === "call_tower" && f.why === "route" && f.route) return { id: e.id, kind: "route", from: e.from, body: bodyOf(e.text), route: f.route, ...(e.dlv ? { dlv: e.dlv } : {}) };
	if (e.from.id === head && f.relay?.startsWith("boss:") && f.ask) return { id: e.id, kind: "relay", from: e.from, body: bodyOf(e.text), ask: f.ask };
	if (f.kind === "tower_send" && f.role === "tower" && !f["waits-on"] && !f.fwd) return { id: e.id, kind: "tower", from: e.from, body: bodyOf(e.text) };
	return undefined;
}

export function runEvents(d: RunEventsDeps) {
	const taken = () => readQueue(d.slot, d.ws).filter((e) => e.taken?.run === d.who.id && e.kind === "intercom" && e.from);
	/**
	 * A `tower_reply` answers, for the guard, the waits-on events it settled (runtools.ts `settles`: the one it names, or its turn's, sent to its raiser), never every waits-on call of the same raiser (MIDRUN-F003). A car slip is
	 * settled by a reply that names it (runtools.ts `slip`), one at a time (FWD-F004). Only an explicit `event` also answers a wait for sb's retry queue: a progress report to the raiser in that turn must not cancel the wait.
	 */
	const replied = (settled: readonly string[], named: unknown): string[] => taken().flatMap((e) => (settled.includes(e.id) && waitOf(e) ? (markHandled(d.who.id, e.id), named === e.id && e.dlv ? [e.dlv] : []) : []));
	/**
	 * The sessions that sent this run a `call_tower` expecting an answer, among the events the run took: the header is the sender's own words, so each is checked against the broker and Herdr's pane token before it binds anything.
	 * An asker may be a main of any workspace on this computer; that is the only way a main outside this workspace becomes a target.
	 */
	const callers = () => new Set(taken().filter((e) => ((f) => f?.kind === "call_tower" && f.reply === "expected")(fieldsOf(e.text))).map((e) => e.from!.id));
	/**
	 * The live main named by id or name that an ask may be made for: a main of this tower's workspace, or a main of another workspace on this computer that called this run (`callers`).
	 * Throws when there is none, several, or it is neither; no other session is a target.
	 */
	const mainOf = async (query: string, byId = false) => {
		const net = await d.read(), named = net.sessions.filter((x) => x.id === query || (!byId && nameOf(x) === query));
		if (named.length !== 1) throw new Error(`${named.length ? "Several sessions are named" : "No live session is named or has the id"} "${query}"`);
		const pane = net.ps.find((p) => p.pane_id === named[0]!.herdrLocation?.paneId);
		if (pane?.tokens?.sb_role !== "main") throw new Error(`${query} is not a main of workspace ${d.label}: an ask for a main names one of its mains, or a main of another workspace that called this tower`);
		if (pane.workspace_id !== d.ws && !callers().has(named[0]!.id)) throw new Error(`${query} is not a main of workspace ${d.label}, and it did not call this tower in this run: an ask for a main of another workspace names one that did`);
		return { id: named[0]!.id, name: phrase(nameOf(named[0]!), 40) };
	};
	return {
		callers,
		mainOf,
		// Who asked this run for the work it sends a device: the one session that sent it a `call_tower` expecting an answer, if it is a live main (of this workspace or another on this computer). A second asker, or one that is no main, leaves it unknown.
		requester: async () => {
			const askers = callers();
			return askers.size === 1 ? mainOf([...askers][0]!, true).catch(() => undefined) : undefined;
		},
		// The `call_tower` events (why=shared, or a route: docs/specs/2026-12-02-tower-direct.md §4) this run took: a car slip or a route's work is forwarded by naming one, and the code stamps the sender the broker named for it
		// (docs/specs/2026-11-07-train-workers.md §5.5).
		forwardEvent: (id: string) => {
			const event = taken().find((e) => e.id === id), fields = event && fieldsOf(event.text);
			return event && fields?.kind === "call_tower" && (fields.why === "shared" || fields.why === "route") ? { id: event.id, from: event.from!.id, text: event.text, at: Date.parse(event.at), ...(event.dlv ? { dlv: event.dlv } : {}), ...(fields.why === "route" ? { route: true as const } : {}) } : undefined;
		},
		/** A work event this run took (boss events and pool notices included, RV-F006), by its id: `tower_reply {forward}` and `boss_open_main {forward}` dispatch it. */
		workEvent: (id: string): WorkEvent | undefined => ((e) => (e ? workEventOf(e, headId(d.slot)) : undefined))(readQueue(d.slot, d.ws).find((e) => e.id === id && e.taken?.run === d.who.id)),
		/** The waits-on calls this run took: `tower_send` names one by id and takes device, owner, what, and the raiser from it. */
		waitEvents: (): WaitEvent[] => taken().map(waitOf).filter((e) => e !== undefined),
		replied,
		/** An event this run took (`Took`), by its id: for an ally run one of its device's messages that it took (`ally`). */
		took: (id: unknown): Took | undefined => {
			if (typeof id !== "string") return undefined;
			if (d.who.kind === "ally") return d.ally?.().includes(id) ? { id, slip: false, wait: false } : undefined;
			// A call past grace still owns its park, never a later run's park of the same event after Deliver again.
			const mine = (e: QueuedEvent) => e.id === id && e.taken?.run === d.who.id;
			const e = readQueue(d.slot, d.ws).find(mine) ?? readQueue(d.slot, d.ws, true).find(mine), intercom = e?.kind === "intercom";
			return e && { id, ...(e.from ? { from: e.from.id } : {}), slip: intercom && slipCallOf(e) !== undefined, wait: intercom && waitOf(e) !== undefined };
		},
		/** The events this run took from the head identity whose header carries the ask `ask`: `tower_send {head: true, inReplyTo}` settles exactly these (MIDRUN-F003). */
		headEvents: (ask: string): string[] => taken().flatMap((e) => (e.from!.id === headId(d.slot) && fieldsOf(e.text)?.ask === ask ? [e.id] : [])),
		/** The older copies of a car slip this run took, from its sender with its text: a forward of the slip settles them too, as the tower_done guard lets them go (`unforwardedSlip`, same-slip). */
		copiesOf: (id: string): string[] => {
			const slips = taken().flatMap((e) => ((c) => (c ? [c] : []))(slipCallOf(e))), at = slips.findIndex((c) => c.id === id), c = slips[at];
			return c ? slips.slice(0, at).filter((x) => x.from.id === c.from.id && x.body === c.body).map((x) => x.id) : [];
		},
	};
}

/**
 * The `tower_done` guard (§2.1): the first waits-on event the run took that it neither forwarded with `waitsOn.event` nor answered with `tower_reply` to its raiser, read from the recorded header. It lets go of one (and logs why,
 * BMWR-F003) that sb is still retrying, whose wait the ledger holds already (a restart forgot the forward), whose raiser withdrew it in a `call_tower` this run took too, or whose raiser is no longer live (`live`, when the broker answered).
 * A kept wait is keyed by the derived delivery id, not the run's queue id.
 */
export function unforwardedWait(slot: Slot, ws: string, run: string, live?: ReadonlySet<string>, log?: (event: string, facts: Record<string, string>) => void, kept?: (ws: string, event: string) => boolean): WaitEvent | undefined {
	const done = handled.get(run), acted = ((r) => (r ? settledOf(r) : new Set<string>()))(readRun(slot, ws, run)), took = readQueue(slot, ws).filter((e) => e.taken?.run === run && e.kind === "intercom");
	const recorded = new Set(readWaits(slot, ws).entries.flatMap((w) => (w.event ? [w.event] : [])));
	const cancels = took.map((e) => ((f) => (f?.kind === "call_tower" && f["waits-on"] && f["waits-cancel"] === "yes" && e.from ? `${e.from.id}\n${f["waits-on"]}` : undefined))(fieldsOf(e.text)));
	for (const [i, e] of took.entries()) {
		const w = done?.has(e.id) || acted.has(e.id) ? undefined : waitOf(e);
		if (!w) continue;
		const withdrawn = cancels.slice(i + 1).includes(`${w.from.id}\n${w.short}`); // only a cancel after the wait withdraws it (BMWR2-F003)
		const why = recorded.has(w.dlv ?? e.id) ? "recorded" : withdrawn ? "withdrawn" : w.dlv && kept?.(ws, w.dlv) ? "retrying" : live?.size && !live.has(w.from.id) ? "raiser-gone" : undefined;
		if (!why) return w;
		if (why !== "retrying") markHandled(run, e.id); // another guard may hold this run; check the queue again next time
		log?.("wait-guard-released", { workspace: ws, run, event: e.id, why });
	}
	return undefined;
}

/**
 * The `tower_done` guard of a car slip (the forward loss of 2026-11-29: a run's forward failed and the tower_done of the same turn ended it as "forwarded"): the refusal for the first car slip the run took that the code neither delivered
 * (the door of `boss_open_main`, or a `tower_reply`/`tower_send` with `forward` that its target confirmed, confirmsend.ts) nor answered with a `tower_reply` to its sender that names it (`slip`). It lets go of one, logged, whose sender is no longer live (`live`, when
 * the broker answered), or for which a newer copy from the same sender with the same text was delivered (a corrected slip is no copy, FWD-F002). What the run's calls settled is on its record (`acted`, kept by runs.ts), so a restart
 * forgets none of it; only a record of a build before that (no `acted`) lets go of a slip the run took before this server started (`startedAt`), whose marks lived in that server's memory (MIDRUN-F005).
 */
export function unforwardedSlip(slot: Slot, ws: string, run: string, o: { live?: ReadonlySet<string>; startedAt?: number; log?: (event: string, facts: Record<string, string>) => void } = {}): string | undefined {
	const took = readQueue(slot, ws).filter((e) => e.taken?.run === run && e.kind === "intercom").flatMap((e: QueuedEvent) => ((c) => (c ? [{ c, at: Date.parse(e.taken!.at) }] : []))(slipCallOf(e)));
	const sent = (id: string) => delivered.get(run)?.has(id) === true, settled = (id: string) => sent(id) || handled.get(run)?.has(id) === true, rec = readRun(slot, ws, run), acted = rec ? settledOf(rec) : new Set<string>();
	for (const [i, { c, at }] of took.entries()) {
		if (settled(c.id)) continue;
		const copied = took.slice(i + 1).some(({ c: d }) => sent(d.id) && d.from.id === c.from.id && d.body === c.body);
		if (!copied && acted.has(c.id)) continue;
		const why = copied ? "same-slip" : o.live?.size && !o.live.has(c.from.id) ? "sender-gone" : (!rec || legacyRecord(rec)) && o.startedAt !== undefined && at < o.startedAt ? "restart" : undefined;
		if (why) {
			markHandled(run, c.id);
			o.log?.("slip-guard-released", { workspace: ws, run, event: c.id, why });
			continue;
		}
		o.log?.("slip-guard-held", { workspace: ws, run, event: c.id });
		const name = phrase(c.from.name ?? c.from.id, 40) || c.from.id;
		return `Car slip ${c.tickets.map((t) => phrase(t, 40)).join(", ")} (${phrase(c.app, 40)}, head ${c.heads[0]!.slice(0, 12)}) from ${name} came in event ${c.id}, and no integrator took it from this run: forward it with boss_open_main {role: "integrator", request: the slip as it came, sender: "${c.from.id}"} (where the door names the integrators but opens none, with tower_reply to one of them and forward: "${c.id}"), or tell ${name} why it does not go with tower_reply {to: "${c.from.id}", slip: "${c.id}", message}, then call tower_done again`;
	}
	return undefined;
}

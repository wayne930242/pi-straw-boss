import { createHash } from "node:crypto";
import { bodyOf } from "../header.ts";
import type { Pane, Session } from "../herdr.ts";
import { ForwardAsBefore, INTEGRATOR } from "../integrator.ts";
import type { Opened, OpenRequest } from "../opener.ts";
import type { Reach } from "../reach.ts";
import { missingReceiptFields, withoutSenderKeys } from "../train/accept.ts";
import { slipsInText } from "../train/cars.ts";
import { slipRefusals } from "../train/slipcheck.ts";
import { slipHome } from "../sliphome.ts";
import { clean } from "../board.ts";
import { nameOf } from "../reach.ts";
import { isAbsolute } from "node:path";
import { newDispatch, type Dispatched } from "../pool/dispatch.ts";
import { newUid, poolKey } from "../pool/store.ts";
import { readTopic, targetName, type Topic, topicLine, topicsDir } from "../topic.ts";
import type { OfferResult } from "./dispatch.ts";
import { DELIVERY_UNKNOWN } from "./confirmsend.ts";
import { handedNote, wantsResult } from "../moments.ts";
import { cutText } from "./logbook.ts";
import { blindNotice, routeCovered, type RouteMatch, routeMatch, routeNotice, towerSender } from "./topicroute.ts";
import { parkedRoles, wakeParked } from '../roles.ts';
import { standing } from '../waitparking.ts';
import { baseId, deliveryId, hashOf } from "./towerseen.ts";

// The door of a project's integrator (docs/specs/2026-12-02-tower-direct.md §1): a car slip goes to the project's one integrator, found or opened by the opener (opener.ts, `role: "integrator"`), and is forwarded to it as its
// sender wrote it, stamped `fwd`/`fwd-from` and a delivery id. A tower run's `boss_open_main` (runtools.ts) and the intake's direct path call the same function, so the door has one implementation.

/** A car slip's event: the 16-hex id its forward is stamped with, its sender as the broker named it, and its own text. */
export interface SlipEvent { fwd: string; from: { id: string; name?: string }; text: string; /** The key of the forward's delivery id when it is not `fwd`: a slip the direct path tried first (RV-F003). */ dlv?: string }
/**
 * What one send is, for its delivery id (runs.ts `deliveryOf`): its tool, its target, its text, and the flags of its header that change how the receiver handles it, as the header carries them (`SEND_ARGS`). Two sends that
 * differ in any have two ids; a retry of the same send has the same (MIDRUN4-F010, MIDRUN5-F010: a send that expects a reply is no retry of one that does not).
 */
export const sendOf = (tool: string, target: string, text: string, flags: Record<string, string | boolean | undefined> = {}) => `${tool}\n${target}\n${JSON.stringify(Object.entries(flags).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))}\n${text}`;

/** The kept integrators the door named for a slip (`ForwardAsBefore`), by the tower and the slip's event id: a forward of that slip goes to one of them and to no other session. Kept for the server's life; the door is asked again after a restart. */
export const namedFor = new Map<string, readonly string[]>();

/** What the door needs: the tower's opener for an integrator, its reach, its identity, the route tables' witness of a main opened for a device, and for an ally run the project its team binds and its device. */
export interface SlipDoor {
	openIntegrator?(request: OpenRequest): Promise<Opened>;
	reach: Pick<Reach, "post">;
	identity: string;
	openedFor?(session: string): string | undefined;
	openedAnywhere?(session: string): string | undefined;
	project?: string;
	/** The device of an ally run, whose forward is marked `remote:<device>`. */
	device?: string;
}

/**
 * The opener asked for the slip's integrator, or with `dry` only for its refusals: an ally run below `dispatch` asks so before the gate, so a call the opener refuses spends no Allow (RR151-F005).
 * The project is the checkout's, read by the opener; the run's word, when it gives one, only has to agree. An ally run's open stays inside the project its team binds here.
 */
export function askOpener(host: SlipDoor, { project, event }: { project?: string; event: SlipEvent }, ally: boolean, dry = false): Promise<Opened> {
	if (!host.openIntegrator) throw new Error("This tower opens no integrator");
	return host.openIntegrator({ request: bodyOf(event.text), sender: event.from.id, role: INTEGRATOR, ...(project !== undefined ? { project } : {}), ...(ally ? { within: host.project ?? "" } : {}), ...(dry ? { dry } : {}) }).catch((error: Error) => {
		// The project runs integrators of its own (0.73: the boss's, one per app): the door opened nothing, and a local run forwards the slip as it did then. It is told here the event id it is shown nowhere else, so `forward` can name it.
		if (!(error instanceof ForwardAsBefore)) throw error;
		// The route tables are the second witness here too: a peer's main that answers as an integrator (its pane token cleared) is no target of a forward.
		const peers = error.mains.filter((m) => (host.openedAnywhere ?? host.openedFor)?.(m.id) !== undefined);
		if (peers.length) throw new Error(`${peers.map((m) => `${m.name} (session ${m.id})`).join(", ")} answers as an integrator of this project and was opened for a teammate's device, so no slip goes to it and nothing opens beside it. The boss closes it or renames it.`);
		// The forward of this slip goes to one of the integrators named here and to no other session.
		if (!ally) (namedFor.size > 500 && namedFor.clear(), namedFor.set(`${host.identity} ${event.fwd}`, error.mains.map((m) => m.id)));
		throw new Error(`${error.message} ${ally ? "An ally run forwards no slip: tell the sender that its car waits for the boss of this computer, whose integrators take slips from this computer's own tower runs." : `Forward it in this run with tower_reply: to (that integrator's session id), message (the slip exactly as it came), forward: "${event.fwd}" (the id of the event this slip came in; the code stamps its sender from it and sends the event's own text).`}`, { cause: error });
	});
}

/**
 * The project's one integrator found or opened as the tower's own main, and the slip forwarded to it as its sender wrote it, under the stamp a forward carries (`fwd`, `fwd-from`), so the car book and the integrator's guard know
 * its coordinator. It goes without the lines only its sender and the book read (`body` has them, for the book). Nothing of the forwarded text is the caller's: a run that a peer's words reach cannot change a slip's `auth`. Throws when the door refuses, or the integrator did not take the slip.
 */
export async function deliverSlip(host: SlipDoor, slip: { project?: string; event: SlipEvent; /** The live integrator of another project, whose app the slip names (sliphome.ts): nothing is opened. */ to?: { main: string; project: string } }, ally: boolean): Promise<{ opened: Opened; named: string; body: string; stamped: { fwd: string; fwdFrom: string } }> {
	const { project, event } = slip;
	const body = bodyOf(event.text), sent = withoutSenderKeys(body), stamped = { fwd: event.fwd, fwdFrom: event.from.id };
	const opened: Opened = slip.to ? { tab: "", pane: "", main: slip.to.main, sender: event.from.id, integrator: slip.to.project, repeated: true } : await askOpener(host, slip, ally), named = opened.integrator ?? project ?? "";
	// The route tables are the second witness that the main found is no device's (the first is its pane token, integrator.ts): a peer's main takes no project's slips, whatever name and kind it carries, in whichever workspace it was opened.
	if ((host.openedAnywhere ?? host.openedFor)?.(opened.main) !== undefined) throw new Error(`The main that answers as the integrator of project ${named} (session ${opened.main}) was opened for a teammate's device, so no slip goes to it; a project's integrator is this computer's own. The boss closes it or renames it.`);
	const result = await host.reach.post(opened.main, sent, "tower_reply", "session", false, ally && host.device ? `remote:${host.device}` : undefined, undefined, { ...stamped, dlv: deliveryId(event.dlv ?? stamped.fwd, sendOf("tower_reply", opened.main, sent, { reply: false })) }, true);
	if (result.status !== "sent") throw new Error(`The integrator of project ${named} (session ${opened.main}) ${opened.repeated ? "runs" : "was opened"} but did not take the slip: ${result.status} ${result.code ?? ""} ${result.detail ?? ""}`.trim());
	return { opened, named, body, stamped };
}

// --- the direct path (docs/specs/2026-12-02-tower-direct.md) ------------------------------------------------------------------------------------------------------------------

/** One call the gate hands the direct path: its sender, the message, and the gate's own steps (the line to the sender under the tower identity, the queue with sb's note, the mark as seen, the log). */
export interface DirectCall {
	ws: string;
	from: { id: string; name?: string };
	message: { id: string; text: string };
	/** A line to the sender; `wake` wakes it, else it goes `noWake` unless the sender expects a reply. */
	reply(text: string, wake?: boolean): Promise<void>;
	/** `dlv`: the key a direct forward's delivery id was made from, kept on the event for the run's forward (RV-F003). */
	queue(note: string, dlv?: string): void;
	seen(): void;
	log(event: string, facts: Record<string, string>): void;
}
/** What the slip path reads: the door, the car book, the switch of integration, the checkout the project's apps.json is in, and the net. */
export interface SlipDeps {
	door: SlipDoor;
	noteForward(f: { fwd: string; from: string; to: string[]; text: string }): void;
	integrationOff(): boolean;
	checkout(): Promise<string | undefined>;
	/** The state folder, whose ledgers say which project an app's trains belong to. */
	stateDir: string;
	read(): Promise<{ sessions: Session[]; ps: Pane[] }>;
}

const cut = (text: string, n: number) => text.replace(/\s+/g, " ").trim().slice(0, n);
/** The `tower-direct` log line: what kind, from whom, and what became of it, with a short why and no text. */
export const directLine = (c: Pick<DirectCall, "ws" | "from" | "log">, kind: "slip" | "wait" | "cancel" | "route" | "train" | "notice", outcome: "delivered" | "refused" | "fallback", why: string) =>
	c.log("tower-direct", { workspace: c.ws, kind, from: c.from.id, outcome, why: cut(why, 80) });
/** The id a direct forward is stamped with: a direct call has no queue event, so it is named by its base message id, as an ally answer is (towerruntool.ts `slipEvents`). */
export const derivedId = (messageId: string) => createHash("sha256").update(baseId(messageId)).digest("hex").slice(0, 16);

/** Whether a message is a car slip the direct path takes: a `call_tower` why=shared that is no train manifest and carries at least one slip as the integrator reads one (the gate has checked it is no routed flow). */
export const isSlipCall = (body: string) => slipsInText(body).length > 0;

/**
 * A car slip delivered by code (§1): checked, then sent through the door to the project's integrator as it came, the forward noted in the car book, and the sender told. A bad slip goes back to its sender and integration off is
 * said to it. A slip whose app another project runs goes to that project's integrator, and one no project here can take goes back with the reason (sliphome.ts). Anything code cannot decide (a peer's main, a checkout that cannot be read, kept integrators, a refused or failed open, a forward not taken) goes to the tower once, with sb's note on the event.
 * The call is marked seen only after it was delivered, refused, or queued: the intake's receipt comes after that. So the receipt waits as long as an open does (RV-F005, the spec's change log): a sender's retry meanwhile joins this call by its base id.
 */
export async function directSlip(d: SlipDeps, c: DirectCall): Promise<boolean> {
	const body = bodyOf(c.message.text);
	const fallback = (why: string, note: string) => (c.queue(`sb could not deliver this car slip itself: ${note}`, derivedId(c.message.id)), directLine(c, "slip", "fallback", why), true);
	const refuse = (why: string, line: string) => (c.seen(), directLine(c, "slip", "refused", why), void c.reply(line, true).catch(() => undefined), true);
	const net = await d.read().catch((cause: Error) => cause);
	if (net instanceof Error) return fallback("net", `the net could not be read (${cut(net.message, 80)}). Handle it as before: boss_open_main with role "integrator", the slip, and its sender.`);
	const token = net.ps.find((p) => p.pane_id === net.sessions.find((s) => s.id === c.from.id)?.herdrLocation?.paneId)?.tokens?.sb_opened_by;
	if ((typeof token === "string" && token.startsWith("link:")) || (d.door.openedAnywhere ?? d.door.openedFor)?.(c.from.id) !== undefined) return fallback("peer", "its sender was opened for a teammate's device.");
	if (d.integrationOff()) return refuse("integration off", "sb: your car slip was not forwarded: integration is off on this computer.");
	const dir = await d.checkout().catch(() => undefined);
	if (!dir) return fallback("checkout", "the workspace's checkout could not be read. Handle it as before: boss_open_main with role \"integrator\", the slip, and its sender.");
	const missing = missingReceiptFields(body), home = missing.length ? { here: true as const } : slipHome({ dir, apps: slipsInText(body).map((s) => s.app), net, stateDir: d.stateDir });
	if ("refusal" in home) return refuse("apps", `sb: your car slip was refused and went nowhere: ${home.refusal}.`);
	const refusals = missing.length ? missing : slipRefusals(body, c.from.id, "here" in home ? dir : home.dir);
	if (!Array.isArray(refusals)) return fallback("apps", `${refusals.unread} Handle it as before.`);
	if (refusals.length) return refuse(refusals[0]!, `sb: your car slip was refused and went nowhere; fix it and send it again with call_tower (why shared):\n- ${refusals.join("\n- ")}`);
	const event: SlipEvent = { fwd: derivedId(c.message.id), from: c.from, text: c.message.text };
	try {
		const { opened, named, stamped } = await deliverSlip(d.door, { event, ...("here" in home ? {} : { to: home }) }, false);
		try { d.noteForward({ fwd: stamped.fwd, from: stamped.fwdFrom, to: [opened.main], text: body }); } catch (cause) { c.log("tower-direct-error", { workspace: c.ws, error: cut((cause as Error).message, 200) }); }
		c.seen();
		directLine(c, "slip", "delivered", `integ ${named}`);
		void c.reply(`sb: your car slip went to integ ${named} (session ${opened.main}) as it came, stamped with your session; sb sends you received, returned, dropped and landed. No tower run woke.`).catch(() => undefined);
		return true;
	} catch (cause) {
		const e = cause as Error, kept = e.cause instanceof ForwardAsBefore ? e.cause : undefined;
		return fallback(kept ? "kept integrators" : cut(e.message, 80), kept ? `${kept.message} Call boss_open_main with role "integrator" on this slip; its answer names the event id to forward with.` : `${e.message} Handle it as before: boss_open_main with role "integrator", the slip, and its sender.`);
	}
}

/** What the wait path reads: the net (a main opened for a device sends its waits to that device's ally runs) and the forward itself (allywait.ts `forwardWait`, bound to the tower's link holder, router, asks, and the raiser's line). */
export interface WaitDeps {
	read(): Promise<{ sessions: Session[]; ps: Pane[] }>;
	forward(from: { id: string; name: string }, event: string, text: string): Promise<{ delivered: string } | { refused: string } | { fallback: string }>;
	/** Keeps a wait that did not go, to be tried again each minute (waitunsent.ts): false when it could not be kept. */
	keep?(from: { id: string; name: string }, event: string, text: string): boolean;
	/** The main withdrew its waits on a device: the kept ones go too. */
	drop?(from: string, short: string): void;
	/** Withdraws a wait at its device: one that was dropped here while it was being sent. */
	withdraw?(from: string, short: string, wait: string): Promise<unknown>;
}

/**
 * A main's device wait delivered by code (§2): the device, owner and what are the header's, the main's words go as they came (the boss's decision of 2026-12-02), the out wait is recorded under the call's derived id, and the raiser is
 * told in `link_wait_state`. A device that does not resolve, no link holder, or a failed send goes to the tower once with sb's note, is kept to be tried again each minute, and its raiser hears that it waits; a main whose pane says it
 * was opened for a device goes to the tower as before.
 */
export async function directWait(d: WaitDeps, c: DirectCall): Promise<boolean> {
	const from = { id: c.from.id, name: cut(c.from.name ?? c.from.id, 40) }, event = derivedId(c.message.id);
	const fallback = (why: string, again = true) => {
		const kept = again && d.keep?.(from, event, c.message.text) === true;
		const next = kept ? "sb tries it again each minute for a day. While sb keeps it, tower_done can end your run without a forward or an answer. You can still forward it with tower_send waitsOn.event. To answer it and stop retries, use tower_reply {to: the raiser, event: the event id, message}. Other replies do not stop retries." : "Forward it with tower_send waitsOn.event, or answer its raiser.";
		c.queue(`sb could not send this wait itself: ${why}. ${next}`, kept ? event : undefined);
		directLine(c, "wait", "fallback", why);
		if (kept) void c.reply(`sb: your wait has not gone yet: ${why}. sb tries it again each minute for a day and tells you when it went; your tower has it too.`).catch(() => undefined);
		return true;
	};
	const net = await d.read().catch((cause: Error) => cause);
	if (net instanceof Error) return fallback(`the net could not be read (${cut(net.message, 80)})`);
	const token = net.ps.find((p) => p.pane_id === net.sessions.find((s) => s.id === c.from.id)?.herdrLocation?.paneId)?.tokens?.sb_opened_by;
	if (typeof token === "string" && token.startsWith("link:")) return fallback("its sender was opened for a teammate's device", false);
	const sent = await d.forward(from, event, c.message.text).catch((cause: Error) => ({ fallback: cut(cause.message, 200) }));
	if ("fallback" in sent) return fallback(sent.fallback);
	c.seen();
	directLine(c, "wait", "delivered" in sent ? "delivered" : "refused", "delivered" in sent ? sent.delivered : sent.refused);
	return true;
}

/** A route's work as a main is handed it, by sb or by a run's `forward` (runtools.ts): its sender's words as they came, then sb's line saying whether that sender wants the result. */
export const handedText = (body: string, sender: string) => `${body}\n\n${handedNote(sender, wantsResult(body))}`;

/** What the route path reads: the topics' folder, the net, the hand-off (a `tower_reply` under the tower identity that its target must confirm), the witness of a main opened for a device, and the logbook. */
export interface RouteDeps {
	stateDir: string;
	read(): Promise<{ sessions: Session[]; ps: Pane[] }>;
	/** `reply`: the sender wants the result, so its main owes it (owed.ts). */
	handOff(to: string, body: string, stamp: { fwd: string; fwdFrom: string; dlv: string }, reply: boolean): Promise<{ status: string; code?: string; detail?: string }>;
	openedAnywhere?(session: string): string | undefined;
	/** The hand-off as a logbook entry of kind `route` (logbook.ts), which the next run's brief shows. */
	book(entry: { from: { id: string; name: string }; to: { id: string; name: string }; route: string; text: string; msg: string; hash: string }): void;
	/** Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md M1, D5): the offer of a pool item under the tower identity (dispatch.ts `offerDispatch`, its note the sender's line); none while the pool is off (M10), which keeps the text hand-off. */
	offer?(made: Dispatched, to: { id: string; name: string }, o: { place: string; route: string; topic?: Topic; note(text: string): Promise<unknown> }): Promise<OfferResult>;
	identity?: string;
}

/**
 * A route call handed on by code (§4): the work goes as its sender wrote it (`handedText`, with sb's line naming whom the result goes to) to the one live main of this computer whose topic covers the route (topicroute.ts `routeMatch`, the rule the run's notice reads), under the tower identity,
 * stamped `fwd` (the derived id), `fwd-from` (the sender) and, for a request with `result: wanted`, `reply=expected` (that main owes the sender the result: owed.ts), under a delivery id made from the derived id, so a sender's retry, a restart before the receipt, or the
 * run's forward after a fallback (runtools.ts `forwardOf`) is one delivery at that main. A sender whose own topic covers the route is told to do it. Zero or several covering mains, a net that cannot be read, a sender or
 * main opened for a teammate's device, or a hand-off its main did not confirm wake the tower once, with sb's notice and the full call on one event. Marked seen only after the hand-off or the queue, as the slip is.
 */
export async function directRoute(d: RouteDeps, c: DirectCall, route: string): Promise<boolean> {
	const body = bodyOf(c.message.text), fwd = derivedId(c.message.id), shown = clean(route, 200);
	const fallback = (why: string, note: string) => (c.queue(note, fwd), directLine(c, "route", "fallback", why), true);
	const net = await d.read().catch((cause: Error) => cause);
	if (net instanceof Error) return fallback("net", blindNotice(c.from, route, net.message));
	let match: RouteMatch, notice: string;
	try {
		const input = { stateDir: d.stateDir, net, workspace: c.ws, from: c.from, route };
		match = routeMatch(input);
		notice = routeNotice(input, match);
	} catch (cause) {
		return fallback("topics", blindNotice(c.from, route, (cause as Error).message));
	}
	const peer = (id: string) => ((t) => typeof t === "string" && t.startsWith("link:"))(net.ps.find((p) => p.pane_id === net.sessions.find((s) => s.id === id)?.herdrLocation?.paneId)?.tokens?.sb_opened_by) || d.openedAnywhere?.(id) !== undefined;
	if (peer(c.from.id)) return fallback("peer", `${notice} sb did not hand it on itself: its sender was opened for a teammate's device.`);
	// Do not treat a parked owner as a missing one. Leave the original event and delivery id with the tower: the owner still has to take the work when it rejoins.
	if (!match.ownCovers && !match.covering.length) {
		const parked = parkedRoles(d.stateDir, Date.now()).filter(({ park }) => {
			const topic = match.topics.get(park.session);
			return topic && park.session !== c.from.id && !peer(park.session) && routeCovered(topic, match.at ?? route, { own: park.cwd });
		});
		if (parked.length === 1) {
			const to = parked[0]!.park.session;
			const asked = wakeParked(d.stateDir, to, 'The tower has a route for your topic.');
			if (asked && standing(asked)) return fallback('parked', `sb route: the boss paused the owner of ${shown} (session ${to}). The work waits until he continues it, or the boss decides: keep the event, nothing was handed on. Do not open a duplicate.`);
			if (asked) return fallback('parked', `sb route: a wake was requested for the parked owner of ${shown} (session ${to}). Forward the event when it rejoins; nothing was handed on yet. Do not open a duplicate.`);
		}
	}
	// A tower's route goes to a run as before (towerroute-F002): the run hands it on and relays the result.
	if (towerSender(c.from.id)) return fallback("tower", notice);
	if (match.ownCovers) {
		c.seen();
		directLine(c, "route", "refused", "own-topic");
		void c.reply(`sb: your own topic ${topicLine(match.own!)} covers ${shown}: do the work yourself. No tower run woke.`, true).catch(() => undefined);
		return true;
	}
	if (match.covering.length !== 1) return fallback(match.covering.length ? "several" : "none", notice);
	const to = match.covering[0]!.s, name = clean(nameOf(to), 40);
	if (peer(to.id)) return fallback("peer-main", `${notice} sb did not hand it to ${name} (session ${to.id}): it was opened for a teammate's device.`);
	// Tower dispatch (M6): code offers only to a single covering main whose matching entry is narrower than a repository root; a whole-repository topic says nothing about scope, so a run judges it.
	if (d.offer) {
		if (!match.covering[0]!.narrow) return fallback("whole-repo", notice);
		const at = match.at ?? readTopic(topicsDir(d.stateDir), to.id)?.repos.find((r) => isAbsolute(r)) ?? (to.cwd || net.ps.find((p) => p.pane_id === to.herdrLocation?.paneId)?.cwd);
		if (!at) return fallback("no-path", notice);
		const made = newDispatch({ event: fwd, requester: { id: c.from.id, ...(c.from.name ? { name: c.from.name } : {}) }, tower: d.identity ?? "", route, body, cwd: at, project: poolKey(at).project, now: Date.now(), uid: newUid() });
		const topic = readTopic(topicsDir(d.stateDir), to.id);
		const got = await d.offer(made, { id: to.id, name }, { place: targetName(at), route: shown, ...(topic ? { topic } : {}), note: (text) => c.reply(text, false) }).catch((cause: Error) => ({ status: "refused" as const, detail: cut(cause.message, 160) }));
		if (got.status === "failed" || got.status === "refused") return fallback(got.status === "failed" ? "delivery" : "refused", `${notice} sb offered it to ${name} (session ${to.id}) first, and ${got.status === "failed" ? "the offer did not reach it, so it does not count" : "the offer was refused"} (${got.detail}).`);
		c.seen();
		directLine(c, "route", "delivered", name);
		return true;
	}
	const handed = handedText(body, c.from.id), reply = wantsResult(body), dlv = deliveryId(fwd, sendOf("tower_reply", to.id, handed, { reply }));
	const sent = await d.handOff(to.id, handed, { fwd, fwdFrom: c.from.id, dlv }, reply).catch((cause: Error) => ({ status: "failed", code: "error", detail: cause.message }));
	if (sent.status !== "sent") {
		const unknown = sent.code === DELIVERY_UNKNOWN, what = cut(`${sent.code ?? sent.status} ${sent.detail ?? ""}`, 160);
		return fallback(sent.code ?? sent.status, `${notice} sb handed it to ${name} (session ${to.id}) first, and ${unknown ? "its outcome is unknown, so it may have it" : "it did not take it"} (${what}). A forward to ${name} with tower_reply forward is the same delivery: it keeps one copy.`);
	}
	try {
		d.book({ from: { id: c.from.id, name: cut(c.from.name ?? c.from.id, 80) }, to: { id: to.id, name }, route: cut(route, 200), text: cutText(body), msg: baseId(c.message.id), hash: hashOf(c.message.text) });
	} catch (cause) {
		c.log("tower-direct-error", { workspace: c.ws, error: cut((cause as Error).message, 200) });
	}
	c.seen();
	directLine(c, "route", "delivered", name);
	void c.reply(`sb: handed your work in ${shown} to ${name} (session ${to.id}), whose topic covers it; ${reply ? "it sends you the result" : "it is that main's now"}. No tower run woke.`, false).catch(() => undefined);
	return true;
}

import { wireIdOf } from "./waitonce.ts";
import { boardWaits } from "../boardread.ts";
import { boardResult } from "../boardlevels.ts";
import { type Control, refuseStanding } from "../closemain.ts";
import { deadList } from "../deadpane.ts";
import { INTEGRATOR } from "../integrator.ts";
import { type Opened, type OpenRequest, type PeerSender, type Revived, type ReviveRequest } from "../opener.ts";
import { DispatchHandOver } from "../openlimits.ts";
import { type Dispatched, resultWanted } from "../pool/dispatch.ts";
import { dispatchForOpen, forwardWork, handOver, runMainFacts, type RunSide } from "./dispatch.ts";
import { checkThinking, type PickedLaunch } from "../host/main-launch.ts";
import { type DeadRow, ReviveRefused, revivedText, rowLine } from "../revive.ts";
import { bodyOf } from "../header.ts";
import { wantsResult } from "../moments.ts";
import { withoutSenderKeys } from "../train/accept.ts";
import { headsIn, slipsInText } from "../train/cars.ts";
import { remoteTowers } from "../link/remotelist.ts";
import type { AllyBoard, AllyTeam } from "../link/holdertypes.ts";
import { clean } from "../board.ts";
import type { Reach } from "../reach.ts";
import { TRAIN, trainFromRequest, trainLabel } from "../trainrole.ts";
import { headIdOf } from "../reachhead.ts";
import { isSub, parentOf } from "../herdr.ts";
import type { Kind, RunWho } from "./rungate.ts";
import type { TakeResult } from "./allows.ts";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { checkRepos, topicsDir, type TopicInput } from "../topic.ts";
import { readLines } from "../lineboard.ts";
import { awayOf, wakeAway, wakeByTower } from "../away.ts";
import { hisWords } from "../peerwake.ts";
import { quoted } from "../quoted.ts";
import { awayCounts, foldLine } from "../parkboard.ts";
import { lineNames, lineOf } from "../lines.ts";
import { type TowerLineArgs, towerLine } from "../linetool.ts";
import { towerTopic, type TowerTopicArgs } from "../topictower.ts";
import { reservePromotion } from "../pool/promote.ts";
import { dropPost } from "../pool/drop.ts";
import { findItem, markUnplaceable, poolEnabled, poolKey } from "../pool/store.ts";
import { ASK_KEEP_MS, type AskEntry } from "./asks.ts";
import { waitOwner, waitWhat } from "../link/kinds.ts";
import type { LinkWaits } from "./linkwaits.ts";
import { markDelivered, markHandled, type Took, type WaitEvent, type WorkEvent } from "./runevents.ts";
import { sendStanding } from "./standingsend.ts";
import { deliveryId } from "./towerseen.ts";
import { handovers, successorOf } from "../peertargets.ts";
import { askOpener, deliverSlip, handedText, namedFor, sendOf, type SlipDoor, type SlipEvent } from "./towerdirect.ts";
import type { Origin } from "../work/piece.ts";
import { towerSender } from "./topicroute.ts";
import { deviceToken, keepManifest, manifestKey, openedManifests, trainIntegrator } from "./towertrain.ts";
import type { LogPick } from "./log.ts";
import { logPick } from "./logpick.ts";

// The tower tools a run calls (docs/specs/2026-10-26-sb-backend.md, Tower tools in a run). In a run each tool is a thin client of the server: the run's extension sends `run-tool { token, tool, args }`,
// and the server does the work as the workspace's tower identity (its reach, its opener, its control channel, the link holder), so the header of everything a run sends names the identity and replies
// come back to the server, not to a pi that has exited. The server also enforces the run's kind here, in addition to the hooks in the run: an ally run gets the free reads and nothing else.
// An ally run (B6) is a peer's message at a trust level: it gets `tower_list` and `board_read` (with its towers section; `boss_status` is answered one release for an older build) scoped to its sender's team, `tower_send` to its sender, and, past the gate, `tower_reply`, `boss_open_main`
// and `boss_close_main`. At `reply` and `forward` the server takes a gated call only against the Allow the dialog hub saw the gate close with (allows.ts), tied to the run's pane, the call id, and the
// arguments' digest, and only once; at `dispatch` the gate is off, as in a remote turn. `boss_server`, `call_tower`, and `link_request` are refused by the run's kind at every level.
// A project's integrator has one door, for either kind of run (`openIntegrator` below): a car slip the run took as a `call_tower` (why=shared), which the server finds itself and forwards as it came.
// (`tower_done` is the `run-done` request.)

/**
 * A tool's answer, and the events the run took that the call settled (`settles`), by the tool's own word: the run keeps them on its record and its end hands none of them to another run (runcalls.ts `acted`). A call that read, reached
 * no one, or failed settles nothing; one that acted settles the event its turn began with (`turnAct`); one that names an event (a forward, `slip`, `event`, `waitsOn.event`) settles that one.
 */
export interface ToolResult { text: string; details?: unknown; settles?: readonly string[] }
type Answer = { ok: boolean; error?: string; code?: string; [key: string]: unknown };
/** The sb server's own part of `boss_server`, which main.ts supplies. */
export interface ServerTools {
	status(): unknown;
	logs(lines: number, pick?: LogPick): string[];
	ledgerSweep?(key: string): Promise<unknown>;
	/** Restarts the server; the one-a-minute limit is decided there, by the server. Rejects with the reason it refuses. */
	restart(reason: string, by: string): Promise<void>;
	/** Who owns a ticket now (ownerops.ts): a local run's `board_read {ticket}`, section owners alone. */
	owner?(ticket: unknown): Promise<Record<string, unknown>>;
}
export interface ToolHost {
	reach: Reach;
	open(request: OpenRequest): Promise<Opened>;
	closeMain: Control["closeMain"];
	/** The workspace tower's close of a dead agent pane and its list (deadpane.ts): a local run's only. */
	closePane?: Control["closePane"];
	deadPanes?: Control["deadPanes"];
	/** The state folder: a standing main whose role record says it handed over is not refused (closemain.ts `refuseStanding`). */
	stateDir?: string;
	/** A request to the link holder as this tower's identity. */
	link(body: Record<string, unknown>): Promise<Answer>;
	/** The work board's folder, and the folder of the server's Herdr slot (its logbook, server/logbook.ts). */
	boardDir: string; slotDir?: string;
	/** Tower dispatch (TD-F005): the logbook entry of an offer the run makes, and the server log's line. */
	book?: RunSide["book"]; log?(event: string, facts: Record<string, string | number | boolean>): void;
	now(): number;
	server: ServerTools;
	/** A reply the run waits for: kept for the brief's open obligations. */
	expect(to: string, name: string, text: string): void;
	label: string;
	/** The run asking, and the identity it speaks as. */
	who: RunWho;
	identity: string;
	/** The server's check of a gated call of an ally run (allows.ts). */
	allow(q: { toolCallId: string; tool: string; args: unknown }): Promise<TakeResult>;
	/** The approval of a `link_request` of a local run (allows.ts) against the lines the holder said the request does. */
	allowRequest(q: { toolCallId: string; lines: string[] }): Promise<TakeResult>;
	/** The lines `request-open` answered, kept per request id until it is run or dropped. */
	requests: Map<string, string[]>;
	/** The asks this tower made for its mains (awaiting.json). */
	asks: { open(entry: AskEntry): void };
	/** The project folder the run's team binds on this computer, for the scope of an ally run's `tower_list`. */
	project?: string;
	shareTickets?: boolean;
	/** Whether a session (id or name) is a tower identity of this machine (an ally run may not write to one). */
	isTower(session: string): Promise<boolean>;
	/** The device a main was opened for, when an ally run opened it and its route is still live (allyroute.ts); undefined for any other session. */
	openedFor?(session: string): string | undefined;
	/** The same asked of every workspace's route table of this server: a main opened for a device stays a peer's whichever tower it writes to (R151-F001). */
	openedAnywhere?(session: string): string | undefined;
	/** The live main of this tower's workspace named by id or name (a local run asks for it); throws when there is none or it is ambiguous. */
	mainOf(query: string, byId?: boolean): Promise<{ id: string; name: string }>;
	/** The one live main of this tower's workspace that sent the run a `call_tower` expecting an answer (the events the run took); undefined when there is none or there are several. */
	requester(): Promise<{ id: string; name: string } | undefined>;
	/** Whether an ask of the head tower to this tower's workspace is open (headasks.ts): a tower answers with `tower_send {head: true, inReplyTo}` only to one. */
	headAsked?(id: string): boolean;
	/** Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4): a work event this run took (runevents.ts `workEvent`), another tower of this slot's expect, the workspace's checkout, a workspace's tower identity, and a noWake line. */
	workEvent?(id: string): WorkEvent | undefined; expectFor?(tower: string, main: string): void; checkout?(): Promise<string | undefined>; towerIdOf?(workspace: string): string; note?(session: string, text: string): Promise<unknown>;
	/** The `call_tower` event (why=shared or route) this run took, by its id: the code stamps its sender into a forwarded car slip or route (docs/specs/2026-11-07-train-workers.md §5.5). Undefined when the run took no such event. */
	forwardEvent?(id: string): { id: string; from: string; text: string; /** When the event came in. */ at?: number; /** The key a direct try made its delivery id from (RV-F003). */ dlv?: string; /** A route call's (docs/specs/2026-12-02-tower-direct.md §4). */ route?: true } | undefined;
	/**
	 * The `call_tower` messages (why=shared) this run took, oldest first, each with the sender the broker named, its own text, and the 16-hex id its forward is stamped with: a local run's events, and for an ally run
	 * what local sessions said to the tower for its device (allyroute.ts). The door of an integrator's open.
	 */
	slipEvents?(): SlipEvent[];
	/** The tower's opener for an integrator (opener.ts, `role: "integrator"`): the same one for a local and an ally run, and it leaves no ally route, since the integrator is the tower's own main. */
	openIntegrator?(request: OpenRequest): Promise<Opened>;
	/** The session took a message of this run: an ally run's work goes on there. */
	gave?(session: string): void;
	/** An ally run: the sender of what it does now, which goes with a message it escalates (work/store.ts `senderOf`). */
	work?(): Origin | undefined;
	/** What the server keeps of a forward it stamped, for the car book to check a slip's coordinator against. */
	noteForward?(f: { fwd: string; from: string; to: string[]; text: string }): void;
	/** Auto mode (§6): a reply to a session whose blocked `call_tower` this run took is noted with its gist and the `basis` the run named; the server checks the basis and records `none` for a missing or wrong one. */
	decided?(to: string, gist: string, basis: unknown): void;
	/** `tower_memory` of a local run (towermemory.ts): it proposes, and the boss confirms elsewhere. */
	memory(args: Record<string, unknown>): Promise<ToolResult>;
	now(): number;
	/** When this server started: the refusal of a forward whose slip came in before it says what a restart lost (todo #154). */
	startedAt?: number;
	/** The waits-on `call_tower` events this run took (runevents.ts): `tower_send` `waitsOn.event` forwards one by id. */
	waitEvents?(): WaitEvent[];
	/** The wait router (linkwaits.ts). */
	waits?: Pick<LinkWaits, "sent" | "escalate" | "handleOf" | "newId" | "eventSent" | "took" | "inTurn">;
	/** An ally run's own messages from its device, with the ask each carries (runs.ts `allyMessages`). */
	allyMessages?(): { id: string; text: string; ask?: string; expects?: boolean; fallbackReply?: true }[];
	/** An ally run: the ids of the messages it took that carry the ask `ask` (runs.ts `askedIn`), which a send with that `inReplyTo` answers and so settles. */
	askedIn?(ask: string): string[];
	/** An event this run took, by its id (runevents.ts `took`): what a call that names one, or acts in the turn it began, settles. */
	took?(id: unknown): Took | undefined;
	/** The older copies of a car slip this run took, which a forward of it settles too (runevents.ts `copiesOf`). */
	copiesOf?(id: string): string[];
	/** The delivery id of one send that settles these events: the first one the run took, with what the send is (`send`: its tool, target and text), else none (runs.ts `deliveryOf`, docs/specs/2026-11-29-tower-delivery.md (b)). */
	deliveryOf?(ids: readonly string[], send: string): string | undefined;
	/** The events this run took from the head identity whose header carries the ask `ask` (runevents.ts `headEvents`): an answer to it settles them. */
	headEvents?(ask: string): string[];
	/** The mains and trains of this workspace with a role record, classified (revive.ts `gatherDead`), and the revive of one (opener.ts `revive`): a local run's only (docs/specs/2026-11-23-tower-revive.md §4). */
	dead?(): Promise<DeadRow[]>;
	/** The mains of the workspace closed for good whose close-out a reopen or an adopt may still take (closeout.ts `closedOutLines`). */
	closedOut?(): string[];
	revive?(request: ReviveRequest): Promise<Revived>;
	/** A message for a session that is no live one: when it names a dead main of this workspace, the message is kept for its revive and the hint returned (§4, missed deliveries). */
	missed?(to: string, text: string): Promise<string | undefined>;
	moving?(id: string): string | undefined;
}

export type { SlipEvent };
/** The door's view of a run's host (towerdirect.ts). */
const doorOf = (host: ToolHost): SlipDoor => ({ reach: host.reach, identity: host.identity, ...(host.openIntegrator ? { openIntegrator: host.openIntegrator } : {}), ...(host.openedFor ? { openedFor: host.openedFor } : {}), ...(host.openedAnywhere ? { openedAnywhere: host.openedAnywhere } : {}), ...(host.project !== undefined ? { project: host.project } : {}), ...(host.who.device ? { device: host.who.device } : {}) });

/** The refusal of an ally `tower_reply` target held for another device; it does not repeat what the run named. A target that does not exist, or is ambiguous, is not refused here: it goes on to the gate like one that exists, so a run below `dispatch` is told the same of both and learns nothing about what sessions exist (RR3-F002). */
const NO_TARGET = "tower_reply has no such target: no session of this computer that an ally run may write to has that name or id";

/**
 * A main opened for one device reports to that device: another device's write, with its expected reply, would take the next report (spec 2026-11-04-link-relay.md, Wrong thread). Two witnesses say who it was opened for:
 * this workspace's route table, which only the server writes, and the main's own pane token (`sb_opened_by`, kept while it lives, in any workspace). Either one naming another device refuses the write, so a token a local
 * process can set never outvotes the table (RR2-F001). The check runs before the gate, so a refusal spends no Allow. A target that is missing or ambiguous passes it: the gate and the lookup after it answer as they do for any target.
 */
async function refuseTarget(host: ToolHost, query: string): Promise<void> {
	const net = await host.reach.read(), named = net.sessions.filter((s) => s.id === query || s.name === query);
	if (named.length === 1) refuseHeld(host, net, named[0]!);
}
/** `refuseTarget`'s two witnesses for the one session picked, in the reading it was picked from: the send then goes to that session's id and to no other (FWD-F003). */
function refuseHeld(host: ToolHost, net: Awaited<ReturnType<Reach["read"]>>, target: { id: string; herdrLocation?: { paneId?: string } }): void {
	const token = net.ps.find((p) => p.pane_id === target.herdrLocation?.paneId)?.tokens?.sb_opened_by;
	const byToken = typeof token === "string" && token.startsWith("link:") ? token.replace(/^(link:)+/, "") : undefined;
	for (const held of [byToken, host.openedFor?.(target.id)]) if (held !== undefined && held !== host.who.device) throw new Error(NO_TARGET);
}
const TO_TOWER = "An ally run may not write to a tower identity of this computer: it would carry a peer's text into a local run";
/** An ally run's final target, checked in the reading it was picked from (FWD-F003): no tower identity, by the rules of the server's `isTower` (an `sb-tower-` id or a tower's pane, here in this reading; the server's own identities by id) and no main held for another device. */
async function refuseFinal(host: ToolHost, net: Awaited<ReturnType<Reach["read"]>>, target: { id: string; herdrLocation?: { paneId?: string } }): Promise<void> {
	if (/^sb-tower-/.test(target.id) || net.ps.find((p) => p.pane_id === target.herdrLocation?.paneId)?.tokens?.sb_role === "tower" || (await host.isTower(target.id))) throw new Error(TO_TOWER);
	refuseHeld(host, net, target);
}

const NO_CLOSE = "boss_close_main has no such target: no main opened for this run's device has that name or id";

/**
 * An ally run closes only a main opened for its own device (docs/specs/2026-11-07-link-remote-stop.md, decision 7). Unlike `refuseTarget`, a target that is missing, ambiguous, or held by no ally route is refused too:
 * the route table must name this run's device, and the pane token, when it names a device, must agree. It runs before the gate, so a refusal spends no Allow, and the one message does not tell which case it was.
 */
async function refuseClose(host: ToolHost, query: string): Promise<string> {
	const net = await host.reach.read(), named = net.sessions.filter((s) => s.id === query || s.name === query);
	if (named.length !== 1 || !host.who.device) throw new Error(NO_CLOSE);
	const token = net.ps.find((p) => p.pane_id === named[0]!.herdrLocation?.paneId)?.tokens?.sb_opened_by;
	const byToken = typeof token === "string" && token.startsWith("link:") ? token.replace(/^(link:)+/, "") : undefined;
	if (host.openedFor?.(named[0]!.id) !== host.who.device || (byToken !== undefined && byToken !== host.who.device)) throw new Error(NO_CLOSE);
	return named[0]!.id;
}

/** The tools an ally run may call at all; `call_tower`, `boss_server`, and `link_request` are refused by its kind. */
const ALLY = new Set(["boss_status", "tower_list", "board_read", "tower_send", "tower_reply", "boss_open_main", "boss_close_main", "ally_escalate"]);
export const TOOLS = ["main-open-facts", "boss_status", "tower_list", "board_read", "call_tower", "tower_send", "tower_reply", "boss_open_main", "boss_close_main", "boss_revive_main", "boss_server", "link_request", "tower_memory", "ally_escalate", "tower_topic", "tower_line", "pool", "pool_drop", "pool_unplaceable"] as const;
/** The tools an ally run's gate lets through without a confirm below `dispatch`: reading, writing to its sender (checked below), and `ally_escalate`, which writes no peer text into any session. */
const FREE = new Set(["boss_status", "tower_list", "board_read", "ally_escalate"]);

const str = (args: Record<string, unknown>, name: string, max = 100_000): string => {
	const v = args[name];
	if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${name} has to be text of 1 to ${max} characters`);
	return v;
};
const opt = (args: Record<string, unknown>, name: string): string | undefined => (typeof args[name] === "string" && args[name] ? (args[name] as string) : undefined);
const json = (result: unknown): ToolResult => ({ text: JSON.stringify(result, null, 2), details: result });
const NO_HOLDER = new Set(["no_holder", "no_link"]);
const ASK = /^[0-9a-f]{32}$/;

/**
 * What the refusal of a forward the door did not name adds when the slip came in before this server started (todo #154): a run that outlived a restart holds the slip's event (the queue is on disk) but the door's answer is gone, and it is
 * not read back from anywhere (a file here is one a train can write). The way back is the door again, which is the same call.
 */
const restartWord = (host: ToolHost, at: number | undefined) => (host.startedAt !== undefined && at !== undefined && at < host.startedAt ? ` The sb server started at ${new Date(host.startedAt).toISOString()}, after this slip came in, and keeps the door's answer in memory only: if the door named this slip's integrators before that, its answer is gone with the restart, so ask the door again the same way and forward then.` : "");
const PEERS_SLIP = (name: string, id: string) => `${clean(name, 40)} (session ${id}) was opened for a teammate's device, so its slip is a peer's: it reaches the integrator through the ally run of its device, which marks it origin=remote and asks the boss below dispatch, and never through a local run. Forward nothing of it; it sends the slip again to the tower that opened it.`;

/**
 * `forward` on `tower_send` and `tower_reply`: the server finds the event the model names among the ones this run took and writes `fwd` and `fwd-from` from it; the model can name neither a sender nor an event it did not take.
 * What is forwarded is the event's own text, never the run's message, so a run cannot change a slip's `auth` here either (RR151-F002). A slip of a main opened for a teammate's device is not forwarded (the two witnesses of `slipOf`),
 * and a `tower_reply` goes only to an integrator the door named for this slip, which was not opened for a device either.
 */
async function forwardOf(host: ToolHost, args: Record<string, unknown>, to?: string): Promise<{ fwd: string; fwdFrom: string; body: string; /** The slip as it came, for the car book: an integrator gets it without the lines only its sender and the book read (train/accept.ts `SENDER_KEYS`). */ came: string; /** What the delivery id is made from: the event, or the key a direct try used (RV-F003). */ key: string; route?: true; /** The route's sender asked for the result (`result: wanted`). */ wanted?: boolean } | undefined> {
	const id = opt(args, "forward");
	if (id === undefined) return undefined;
	const event = host.forwardEvent?.(id);
	if (!event) throw new Error(`forward ${id.slice(0, 40)} is no car slip or work event that this run took (a call_tower why=shared or route, the boss's message, a head relay, a tower's send, a pool notice): use the ID from [event id: <id>] on the first line of its event. An event is held only while the run that took it lives and for 24 h: ask its sender to send it to the tower again and forward the new event's id`);
	const net = await host.reach.read(), peers = (session: string) => deviceToken(net, session) !== undefined || (host.openedAnywhere ?? host.openedFor)?.(session) !== undefined;
	// A route's work (docs/specs/2026-12-02-tower-direct.md §4) goes to the one main that takes it, as its sender wrote it and stamped with that sender, who gets the result; the key of a direct hand-off sb tried first keeps it one
	// delivery at that main. A main opened for a teammate's device neither hands this computer work this way nor takes it.
	if (event.route) {
		if (to === undefined) throw new Error(`forward ${event.id} is a route call: hand its work to the one main that takes it with tower_reply (to, forward), not with tower_send`);
		if (towerSender(event.from)) throw new Error(`forward ${event.id} is a route call from a tower (${clean(event.from, 40)}): hand its work on as before, with tower_reply and the request verbatim as the message, and relay the result to that tower; nothing was sent.`);
		if (peers(event.from) || peers(to)) throw new Error(`${peers(event.from) ? `${clean(event.from, 40)}, the sender,` : `Session ${clean(to, 40)}`} was opened for a teammate's device, so the code forwards no route's work from it or to it.`);
		return { fwd: event.id, fwdFrom: event.from, body: handedText(bodyOf(event.text), event.from), came: bodyOf(event.text), key: event.dlv ?? event.id, route: true, wanted: wantsResult(bodyOf(event.text)) };
	}
	if (peers(event.from)) throw new Error(PEERS_SLIP(event.from, event.from));
	if (to !== undefined && !namedFor.get(`${host.identity} ${event.id}`)?.includes(to)) throw new Error(`forward ${event.id} goes only to an integrator the door named for this slip: call boss_open_main with role "integrator", the slip as the request, and its sender, and forward to one of the sessions its answer names.${restartWord(host, event.at)}`);
	if (to !== undefined && peers(to)) throw new Error(`Session ${to} was opened for a teammate's device, so no slip is forwarded to it. The boss closes it or renames it.`);
	const came = bodyOf(event.text);
	return { fwd: event.id, fwdFrom: event.from, body: to === undefined ? came : withoutSenderKeys(came), came, key: event.dlv ?? event.id };
}
const sentTo = (details: unknown): string[] => ((details as { results?: { id: string; status: string }[] } | undefined)?.results ?? []).filter((r) => r.status === "sent").map((r) => r.id);
/** A forward the code stamped and the sessions in `to` confirmed: the car book keeps it, and the run's car slip guard counts its event as delivered (runevents.ts `unforwardedSlip`); one that reached nobody counts for nothing. */
const forwarded = (host: ToolHost, f: { fwd: string; from: string; to: string[]; text: string }) => void (f.to.length && (markDelivered(host.who.id, f.fwd), host.noteForward?.(f)));
/** What an act settles: the event its turn began with, when the run took it and it is no car slip or waits-on call (only what names one settles it). */
export const turnAct = (host: Pick<ToolHost, "took">, extra: CallExtra): string[] => ((t) => (t && !t.slip && !t.wait ? [t.id] : []))(host.took?.(extra.turn));
export { sendOf };
/**
 * What each argument of a tool that sends a message settling an event is to that message's delivery id (MIDRUN5-F010). `text` and `target` are the send's own (`sendOf`), `event` names the event the id is of, and `flag`
 * changes how the receiver handles the message, so the id carries it as the header does. `apart` never reaches the receiver under this id: the server keeps it (`basis`), or it sends by a path of its own (a device, a link wait,
 * the head's ask, the boss's dialog), or the server's tool does not read it. tests/delivery-paths.test.ts reads each tool's schema: an argument not named here fails, and so does a `flag` whose change leaves the id as it was.
 */
export const SEND_ARGS = {
	tower_send: { message: "text", workspace: "target", reply: "flag", forward: "event", basis: "apart", device: "apart", waitsOn: "apart", standing: "apart", for: "apart", inReplyTo: "apart", head: "apart" },
	tower_reply: { to: "target", message: "text", reply: "flag", forward: "event", slip: "event", event: "event", basis: "apart" },
	call_tower: { message: "text", workspace: "target", reply: "flag", why: "flag", route: "flag", waitsOn: "apart", linkWait: "apart", standing: "apart", boss: "apart" },
	head_tower_send: { workspace: "target", message: "text", reply: "flag", supersedes: "flag" },
} as const satisfies Record<string, Record<string, "text" | "target" | "event" | "flag" | "apart">>;
/** The target of a send to a workspace's tower as its id (`*`: every tower): its label, its id, or a sub workspace of it name one target, so the same send under another name keeps its delivery id. */
const towerTarget = async (reach: Reach, workspace: string | undefined): Promise<string> => {
	if (workspace === undefined) return "*";
	const all = (await reach.read()).all, found = all.filter((w) => w.workspace_id === workspace || w.label === workspace);
	return (found.length === 1 ? (isSub(found[0]!) ? parentOf(all, found[0]!)?.workspace_id : found[0]!.workspace_id) : undefined) ?? workspace;
};
/** What a delivered forward of a car slip settles: its event, and the older copies of it the run took. */
const slipSettles = (host: ToolHost, fwd: string): string[] => [fwd, ...(host.copiesOf?.(fwd) ?? [])];

/**
 * The arguments of `tower_send` that name a delivery of their own, with those they cannot go with: a call that gives two is refused before anything is read or sent, so a named delivery is never sent as another (a slip as plain text
 * to a device) and never settles as the turn's event (MIDRUN4-F003). `device` goes with `waitsOn` and `standing`, which name what is sent to it.
 */
const ALONE: Record<string, readonly string[]> = { forward: ["device", "head", "waitsOn", "standing", "for", "inReplyTo"], head: ["device", "waitsOn", "standing", "for"] };
const given = (v: unknown) => v !== undefined && v !== null && v !== false;
export function refuseTogether(args: Record<string, unknown>): void {
	for (const [key, others] of Object.entries(ALONE)) {
		const clash = given(args[key]) ? others.find((x) => given(args[x])) : undefined;
		if (clash) throw new Error(`Give ${key} or ${clash}, not both: ${key === "forward" ? "forward sends a car slip on as it came, to this computer's towers or an integrator, and goes with nothing that names another delivery" : "head answers the head tower's ask and goes to it alone"}. Nothing was sent.`);
	}
}

export interface CallExtra { toolCallId?: string; /** The id of the taken event that started the run's current turn, as the run's extension reports it (the head's relay); the server checks it. */ turn?: string; /** What the boss wrote in this turn, read by the server itself: a quote of his has to be in it. */ his?: readonly His[] }
/** A message of his in this turn, with when he wrote it where the server knows. */
export interface His { text: string; at?: number }

export async function runTool(host: ToolHost, kind: Kind, name: string, args: Record<string, unknown>, extra: CallExtra = {}): Promise<ToolResult> {
	if (!(TOOLS as readonly string[]).includes(name)) throw new Error(`No such tool: ${name}`);
	// Internal lookup for the local tower's pi, never registered as a model tool. An ally or head has no such read.
	if (name === "main-open-facts") {
		if (kind !== "local") throw new Error("Only a local run reads main opening facts");
		return json(await runMainFacts(sideOf(host), args, typeof args.forward === "string" ? workOf(host, args.forward) : undefined));
	}
	if (name === "boss_open_main" && args.project !== undefined && args.role !== INTEGRATOR && kind === "head") throw new Error("Only a local tower dispatch can select a main's project");
	if (name === "boss_open_main" && args.role === "worker") throw new Error("This box opens workers only from pool items; the sender posts with `pool post {device, worker}` (sb ≥0.135).");
	if (name === "pool") {
		if (kind !== "local") throw new Error("Only a local workspace tower can promote a pool item");
		if (args.action !== "promote" || Object.keys(args).some(k => !["action", "item", "project"].includes(k))) throw new Error("A tower run can only promote the item and project on a pool notice");
		const id = str(args, "item", 32), dir = dirname(host.boardDir), found = findItem(dir, id);
		if (!found || args.project !== found.item.project) throw new Error("No such pool item in this project");
		const { key, item: { project } } = found, net = await host.reach.read();
		if (!net.ps.some(p => p.workspace_id === host.who.workspace && p.cwd && poolKey(p.cwd).key === key)) throw new Error("A tower promotes only in projects its own workspace's panes are in");
		return json(reservePromotion(dir, { id, key, project, cwd: project }, new Set(net.sessions.map(s => s.id)), host.now(), "tower-run"));
	}
	if (name === "pool_drop" && kind !== "local") throw new Error("Only a local workspace tower drops a pool item");
	if (kind === "ally") return allyTool(host, name, args, extra);
	return localTool(host, name, args, extra);
}

// --- an ally run -----------------------------------------------------------------------------------------------------------------------------------------------

/** Whether the argument of `tower_send`/`device` names the run's own device (its id, short id, or label). */
const isSender = (who: RunWho, device: string) => device === who.device || device === who.device?.slice(0, 6) || device === who.deviceLabel;

/**
 * The sender of an ally run as a main's sender, when the run names it as its header does (`link:<device id>`, or the short id): the device the run serves, never another. The id is the claim's, not the argument's, so the server
 * decides who a main reports for. A bare label or short id is not taken, because a session of this computer may carry it; such a sender is looked up among the sessions as for a local run.
 */
const peerSender = (who: RunWho, sender: string): PeerSender | undefined => {
	if (!sender.startsWith("link:") || !who.device) return undefined;
	// The header's `id=` already reads `link:<device id>`: a model that adds the prefix again names the same device.
	const named = sender.replace(/^(link:)+/, "");
	return named === who.device || named === who.device.slice(0, 6) ? { id: `link:${who.device}`, label: who.deviceLabel ?? who.device.slice(0, 6), short: who.deviceShort ?? who.device.slice(0, 6) } : undefined;
};

async function allyTool(host: ToolHost, name: string, args: Record<string, unknown>, extra: CallExtra): Promise<ToolResult> {
	const { who } = host;
	if (!ALLY.has(name)) throw new Error(`${name} is not available in an ally run`);
	if (args.forward !== undefined) throw new Error("An ally run forwards no car slip: forward is for the tower runs of this computer");
	if (who.gone) throw new Error("The sender of this run is no longer a member of its team: the run is ending");
	const level = who.level ?? "reply", gated = level !== "dispatch" && !FREE.has(name);
	// A target on this computer that is a tower identity would carry a peer's text into a local run: refused outright, whatever the level or an Allow.
	// And a device other than its sender is refused the same way: an Allow the boss gave for it would otherwise send the text to the sender, not to the device the boss approved.
	if (name === "tower_send") {
		if (args.head !== undefined) throw new Error("An ally run does not answer the head tower: head is for the tower runs of this computer");
		const device = opt(args, "device");
		if (device === undefined) throw new Error("An ally run writes to its sender only: give device (the sender's id, short id, or label)");
		if (!isSender(who, device)) throw new Error("An ally run writes to its sender only: that device is not the sender of this run");
	}
	// A main opened for a `link:` sender reports for the device the run serves, and for no other: another device's id is refused here rather than looked up among the sessions of this computer.
	if (name === "boss_open_main") {
		// The one door to an integrator: a car slip a main opened for this run's device sent the tower. It is looked up here as well, before the gate, so a call with no such slip spends no Allow and asks the boss nothing.
		if (args.role === INTEGRATOR) {
			const slip = await slipOf(host, args, true);
			if (gated) await askOpener(doorOf(host), slip, true, true);
		} else if (args.role !== undefined) throw new Error("An ally run opens no train: a train is opened by the tower of this computer on an integrator's manifest");
		else {
			if (args.project !== undefined) throw new Error("Only a local tower dispatch can select a main's project");
			const sender = str(args, "sender", 300);
			if (sender.startsWith("link:") && !peerSender(who, sender)) throw new Error("An ally run opens a main for its own sender only: that device is not the sender of this run");
		}
	}
	if (name === "tower_reply") {
		const to = str(args, "to", 200);
		if (await host.isTower(to)) throw new Error(TO_TOWER);
		await refuseTarget(host, to);
	}
	// rev-0803d-F002: a standing main is refused before the gate, so no one confirms a close the code refuses. A dead pane is no main opened for the device, and its list is the local tower's.
	if (name === "boss_close_main" && (args.pane !== undefined || args.main === undefined)) throw new Error("An ally run closes only a main opened for its own device: dead panes are the local tower's");
	if (name === "boss_close_main") refuseStanding(await host.reach.read(), await refuseClose(host, str(args, "main", 300)));
	// The sender's own device is the one write the allowlist lets through; everything else outside the free reads needs the Allow of the gate.
	if (gated && name !== "tower_send") {
		if (!extra.toolCallId) throw new Error(`${name} needs the boss's confirm in this run, and the call carried no tool call id`);
		const taken = await host.allow({ toolCallId: extra.toolCallId, tool: name, args });
		if (!taken.ok) throw new Error(`${name} was not allowed: ${taken.reason}`);
	}
	switch (name) {
		case "boss_status": return json(await host.reach.status({ project: host.project })); // folded into board_read in 0.83.0; answered one release for a run of an older build
		case "tower_list": return scopedList(host);
		case "board_read": return scopedBoards(host, args);
		case "tower_send": return towerSendDevice(host, args, extra, who.device!, true);
		case "ally_escalate": return { ...(await allyEscalate(host, args)), settles: turnAct(host, extra) };
		default: return localTool(host, name, args, extra, true);
	}
}

/** `tower_list` for an ally run: the local workspaces inside the project its sender's team binds, and that team's allies. */
async function scopedList(host: ToolHost): Promise<ToolResult> {
	const { who } = host;
	const local = await host.reach.towerList({ project: host.project });
	const answer = await host.link({ op: "list", teams: [who.team ?? ""] }).catch(() => undefined);
	if (!answer || !answer.ok) return local;
	return json({ ...(local.details as object), remote: remoteTowers(answer.teams as AllyTeam[]) });
}
async function scopedBoards(host: ToolHost, args: Record<string, unknown>): Promise<ToolResult> {
	const scope = args.scope === "local" || args.scope === "remote" ? args.scope : "all", device = opt(args, "device"), team = host.who.team ?? "";
	const link = {
		remoteScope: () => ({ teams: [team], project: host.project, shareTickets: host.shareTickets === true }),
		async boards(o: { teams?: readonly string[]; device?: string } = {}): Promise<AllyBoard[] | undefined> {
			const answer = await host.link({ op: "board-read", teams: [team], ...(o.device !== undefined ? { device: o.device } : {}) }).catch((error: Error) => ({ ok: false, error: error.message }) as Answer);
			if (!answer.ok) {
				if (o.device !== undefined && !NO_HOLDER.has(String(answer.code))) throw new Error(String(answer.error));
				return NO_HOLDER.has(String(answer.code)) ? undefined : [];
			}
			return answer.boards as AllyBoard[];
		},
	};
	return boardResult({ dir: host.boardDir, now: host.now(), net: await host.reach.read(), link, scope, ...(device !== undefined ? { device } : {}), waits: waitsOf(host, [team]) }, args, { towers: () => host.reach.status({ project: host.project }) });
}
/** The `waits` section of a run's `board_read`: its workspace's link waits, or for an ally run its sender's team's. */
const waitsOf = (host: ToolHost, teams?: string[]) => boardWaits(op => host.link(op), teams);

/** The escalations of each ally run (at most 5, and one item once), for the run's life. */
const escalated = new Map<string, Set<string>>();
export const ESCALATE_MAX = 5;
/**
 * `ally_escalate` (docs/specs/2026-11-21-box-mac-waits.md §3): a message from the run's device that waits on someone here, names a local main, or reports an incident that touches work here opens a link wait with the device as sender, and the
 * router of §2.2 takes it from there. Free at every level: it writes no peer text into any session (the wake carries none; the text reaches mains through `board_read` and the boss through a card that quotes it as the teammate's words).
 */
async function allyEscalate(host: ToolHost, args: Record<string, unknown>): Promise<ToolResult> {
	const { who } = host;
	if (!host.waits || !who.device || !who.team) throw new Error("This server keeps no link waits");
	const kind = args.kind === undefined || args.kind === "wait" ? "wait" : args.kind === "incident" ? "incident" : undefined;
	if (!kind) throw new Error("kind is wait or incident");
	const messages = host.allyMessages?.() ?? [];
	// A message whose first line says it waits on this computer (the text an older build sends in place of the field) gives `what` when the model gives none.
	const lead = messages.map((m) => /^\[waits on you: ([^\]\n]{1,400})\]/.exec(m.text)?.[1]).find((x) => x !== undefined);
	const what = waitWhat(typeof args.what === "string" && args.what.trim() ? args.what : lead ?? "");
	if (!what) throw new Error("what is required: one line saying what the device waits on or reports");
	const done = escalated.get(who.id) ?? new Set<string>(), key = `${kind}\n${what.toLowerCase()}`;
	if (done.size >= ESCALATE_MAX) throw new Error(`Refused: this run escalated ${done.size} items already, the most a run may`);
	if (done.has(key)) throw new Error("That item is escalated already in this run");
	const asks = [...new Set(messages.flatMap((m) => (m.ask ? [m.ask] : [])))], ask = asks.length === 1 ? asks[0] : undefined;
	// Whether the device expects an answer is the messages' own (an ask, reply expected), never the model's word: one that expects none and does not say it waits here is a notice, never a wait (D12).
	const expects = messages.some((m) => m.ask !== undefined || m.expects === true);
	const { id, kind: opened } = await host.waits.escalate(who.workspace, { team: who.team, device: who.device, label: who.deviceLabel ?? who.device.slice(0, 6), short: who.deviceShort ?? who.device.slice(0, 6), ...(typeof args.owner === "string" && args.owner.trim() ? { owner: waitOwner(args.owner) } : {}), what, kind, text: messages.map((m) => m.text).join("\n\n").slice(0, 8192), ...(ask ? { ask } : {}), fallbackReply: messages.length > 0 && messages.every(m => m.fallbackReply), expects, lead: lead !== undefined, ...((work) => (work ? { work } : {}))(host.work?.()) });
	escalated.set(who.id, done.add(key));
	for (const k of escalated.keys()) if (escalated.size > 200) escalated.delete(k); else break;
	if (opened === "notice") return { text: `Noted as ${id}, a notice: the message expects no answer and says it waits on nobody here, so it opens no wait and no card; the standing main here, or the main it names, is told it as information. Close the message with tower_done when nothing else is left.`, details: { id, kind: opened } };
	return { text: `Escalated as ${id}: the server tells the main it names, else the workspace's standing main, else ${opened === "reply" ? "the tower, since an answer asks the boss nothing" : "the boss's list"}, and tells the device each step. Nothing of the message went into a session. Close the message with tower_done when nothing else is left.`, details: { id, kind: opened, ...(ask ? { ask } : {}) } };
}

// --- the integrator's door ----------------------------------------------------------------------------------------------------------------------------------------------------

/** A slip's text as a confirm compares it: line ends and trailing blanks aside. */
const sameText = (a: string, b: string) => ((n: (t: string) => string) => n(a) === n(b))((t) => t.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim());

/**
 * The car slip an integrator's open is for: the newest `call_tower` (why=shared) this run took from the session `sender` names whose text carries every `head:` of the request. The run names the slip by its sender and its
 * heads, which it can read; the event, its sender, and the text that is forwarded are the server's (a tower run is shown no event id). An ally run's slip comes from a main opened for its own device and from no other
 * session: the route table says so, and the main's pane token, when it names a device, must agree (as for `boss_close_main`). A local run's slip comes from no main opened for a device (R151-F001): such a main's `call_tower`
 * can reach a local run (it named another workspace's tower, its route aged out, or a local run's newer expectation outranked it), and its slip would then go on without `origin=remote` and without the gate; either witness, its pane
 * token or any workspace's route table, refuses it here. Below `dispatch` the boss's confirm shows the call's arguments, so the ally run's request has to be the slip's own text: what the boss allows is what is forwarded (R151-F004).
 */
async function slipOf(host: ToolHost, args: Record<string, unknown>, ally: boolean): Promise<{ project?: string; event: SlipEvent }> {
	const project = args.project === undefined || args.project === null ? undefined : String(args.project).slice(0, 200), sender = str(args, "sender", 300), request = str(args, "request"), heads = headsIn(request);
	if (!heads.length) throw new Error("An integrator is opened on a car slip: pass the slip as it came as the request (its head: line names the car)");
	const none = new Error(`No car slip with head ${heads[0]!.slice(0, 12)} from ${clean(sender, 40)} is among the call_tower messages (why=shared) this run took${ally ? " from a main opened for its sender" : ""}: an integrator is opened on such a slip, and on no other request`);
	const event = [...(host.slipEvents?.() ?? [])].reverse().find((e) => (e.from.id === sender || e.from.name === sender) && heads.every((h) => headsIn(e.text).includes(h)) && slipsInText(bodyOf(e.text)).length > 0);
	if (!event) throw none;
	const byToken = deviceToken(await host.reach.read(), event.from.id);
	if (ally) {
		if (!host.who.device || host.openedFor?.(event.from.id) !== host.who.device || (byToken !== undefined && byToken !== host.who.device)) throw none;
		if ((host.who.level ?? "reply") !== "dispatch" && !sameText(request, bodyOf(event.text))) throw new Error(`Below dispatch the boss confirms the slip that is forwarded, so the request has to be the slip exactly as it came, its whole text and nothing more. Call again with this text as the request:\n${bodyOf(event.text)}`);
	} else if (byToken !== undefined || (host.openedAnywhere ?? host.openedFor)?.(event.from.id) !== undefined)
		throw new Error(PEERS_SLIP(event.from.name ?? event.from.id, event.from.id));
	return { ...(project !== undefined ? { project } : {}), event };
}

/**
 * Whose train it is and the manifest it opens on. A train is opened for the project's one integrator on this computer (integrator.ts `liveIntegrator`, the project read from the manifest), named by its session id and
 * never by a name, and not for a main opened for a teammate's device (its pane token or a route table, as the slip door checks). The manifest is that integrator's own `call_tower` (why=shared) this run took, the newest whose
 * `train:` manifest has the request's project and code, as it came (sb appended each car's slip to it, `head:` lines included). The server reads the cars a train may set from that text at the open (trainnote.ts), so the run's
 * restating of it decides nothing: on 2026-11-30 a run passed train 1130q's cars as `1. PROJ-123 branch … head 34d6f3b1…`, the server read no head, and the train could set none of its cars. Without that message no train opens: a run's
 * text never authorizes one. A reopen of a code (the opener's ledger answers it) goes on the manifest this server kept from the first open (`openedManifests`), never on a run's text, whether or not the message is still there.
 */
async function trainOpenOf(host: ToolHost, args: Record<string, unknown>): Promise<{ request: string; sender: string; keep?: () => void }> {
	const request = str(args, "request"), asked = trainFromRequest(request), sender = str(args, "sender", 300);
	// A request the opener refuses (no project or code) goes on to it, which words the refusal.
	if ("refusal" in asked) return { request, sender };
	const { integ, named } = trainIntegrator(await host.reach.read(), asked.project, sender, (id) => (host.openedAnywhere ?? host.openedFor)?.(id));
	const key = manifestKey(host.stateDir ?? "", host.identity, asked.project, asked.code), kept = openedManifests.get(key);
	if (kept && kept.integrator === integ.id) return { request: kept.text, sender: integ.id };
	const event = [...(host.slipEvents?.() ?? [])].reverse().find((e) => {
		if (e.from.id !== integ.id) return false;
		const sent = trainFromRequest(bodyOf(e.text));
		return !("refusal" in sent) && sent.project === asked.project && sent.code === asked.code;
	});
	if (!event) throw new Error(`No call_tower (why=shared) this run took from ${named} carries the manifest of train ${asked.code} of project ${asked.project}, and this server opened no train of that code for it: a train opens only on the manifest its integrator sent, as it came, never on a run's text. Ask ${clean(integ.name ?? integ.id, 40)} to send the tower its train: manifest again with call_tower (why=shared), then open the train on that message.`);
	const text = bodyOf(event.text);
	return { request: text, sender: integ.id, keep: () => keepManifest(key, integ.id, text) };
}

/**
 * `boss_open_main` with `role: "integrator"`: the project's one integrator is found or opened as the tower's own main (opener.ts), and the slip is forwarded to it as its sender wrote it, under the stamp a forward carries
 * (`fwd`, `fwd-from`), so the car book and the integrator's guard know its coordinator. Nothing of the forwarded text is the run's: a run that a peer's words reach cannot change a slip's `auth`.
 */
async function openIntegrator(host: ToolHost, args: Record<string, unknown>, extra: CallExtra, ally: boolean): Promise<ToolResult> {
	const slip = await slipOf(host, args, ally), { event } = slip;
	const { opened, named, body, stamped } = await deliverSlip(doorOf(host), slip, ally);
	forwarded(host, { fwd: stamped.fwd, from: stamped.fwdFrom, to: [opened.main], text: body });
	const text = `${opened.repeated ? `The integrator of project ${named} already runs (session ${opened.main}); nothing opened.` : `Opened tab ${opened.tab} with the integrator of project ${named} (session ${opened.main}), this tower's own main.`} The slip of ${clean(event.from.name ?? event.from.id, 40)} was forwarded to it as it came, stamped with its sender. The sb server tells the sender what becomes of the car; relay nothing back.`;
	// An ally run's slip came from a main's answer, no event it took: the call settles the device's message its turn began with.
	return { text, details: { ...opened, fwd: stamped.fwd }, settles: ally ? turnAct(host, extra) : slipSettles(host, stamped.fwd) };
}

// --- Straw Link sends --------------------------------------------------------------------------------------------------------------------------------------------

/** `tower_send` with a device: over Straw Link. An ally run's goes to its sender's full id with `inReplyTo` checked against its own asks; a local run's may carry `for` (an ask for a main). */
async function towerSendDevice(host: ToolHost, args: Record<string, unknown>, extra: CallExtra, forced?: string, ally = false): Promise<ToolResult> {
	// A waits-on event goes once: sb may be sending the same one itself now (waitunsent.ts), so this call takes its turn after it (waitonce.ts).
	const named = ally ? undefined : (args.waitsOn as { event?: unknown } | null | undefined)?.event, held = named === undefined ? undefined : host.waitEvents?.().find((w) => w.id === named), send = () => sendDevice(host, args, extra, forced, ally);
	return held && host.waits ? host.waits.inTurn(host.who.workspace, held.dlv ?? held.id, send) : send();
}
async function sendDevice(host: ToolHost, args: Record<string, unknown>, extra: CallExtra, forced: string | undefined, ally: boolean): Promise<ToolResult> {
	const message = str(args, "message"), inReplyTo = opt(args, "inReplyTo"), forWho = opt(args, "for");
	if (inReplyTo !== undefined && (!ally || !(host.who.asks ?? []).includes(inReplyTo))) throw new Error("inReplyTo has to be the ask id of one of this run's messages (see its brief)");
	// A send that names the ask it answers settles the messages that carry that ask, whichever message its turn began with (MIDRUN-F003); read now, while the run that took them is the call's.
	const answers = inReplyTo === undefined ? undefined : (host.askedIn?.(inReplyTo) ?? []);
	if (forWho !== undefined && ally) throw new Error("An ally run asks for no main");
	if (args.standing !== undefined) return { ...(await standingSend(host, args, forced, ally)), settles: turnAct(host, extra) };
	// An ask for a main expects a reply: `for` or `waitsOn` with reply left out sends one (BMWR-F009); only `reply: false` is refused.
	if ((forWho !== undefined || args.waitsOn !== undefined) && args.reply === false) throw new Error("An ask for a main has to expect a reply: leave reply out or set reply: true");
	// `waitsOn` (docs/specs/2026-11-21-box-mac-waits.md §2.1): the device, owner, what, and raiser are the event's, never the model's; the raiser's ask is bound as `for` would bind it.
	const waitsOn = args.waitsOn === undefined ? undefined : (args.waitsOn as { event?: unknown } | null)?.event;
	if (args.waitsOn !== undefined && ally) throw new Error("An ally run forwards no wait");
	const waits = args.waitsOn === undefined ? [] : (host.waitEvents?.() ?? []), event = waits.find((w) => w.id === waitsOn);
	if (args.waitsOn !== undefined && !event) throw new Error(`waitsOn.event names no call_tower with waits-on= that this run took: use the ID from [event id: <id>] on its first line. Waits-on event IDs this run took: ${waits.map((w) => w.id).join(", ") || "none"}`);
	if (event && forWho !== undefined) throw new Error("waitsOn binds the raiser of the event: leave for out");
	// sb tries a wait it could not send again itself (waitunsent.ts), and a call may be repeated: one that went is not sent a second time.
	const went = event && host.waits?.eventSent(host.who.workspace, event.dlv ?? event.id);
	if (event && went) return (markHandled(host.who.id, event.id), { text: `This wait went already, as ${went}: ${event.from.name ?? event.from.id} was told, and nothing is left to forward.`, details: { wait: went }, settles: [event.id] });
	const target = event ? await host.link({ op: "device-resolve", device: forced ?? opt(args, "device") ?? event.short }) : undefined;
	if (target && (!target.ok || target.short !== event!.short)) throw new Error(target.ok ? `The event waits on device ${event!.short}, not ${String(target.short)}: send it there` : String(target.error));
	const device = forced ?? (target ? String(target.id) : opt(args, "device")!);
	let main: { id: string; name: string } | undefined, ask: string | undefined;
	// A tower that sends for a local session records who asked, by the server and not by the model's memory: the device's answer never enters a tower run, so without an ask nobody here would get it.
	// `for` names the main; without it the run's one requester is taken (a send that leaves reply out binds it too, C1), and with none or several nothing is guessed. `reply: false` is a notice.
	const requester = forWho === undefined && !event && !ally && args.reply !== false ? await host.requester() : undefined;
	if (event) main = await host.mainOf(event.from.id, true).catch(() => ({ id: event.from.id, name: event.from.name ?? event.from.id }));
	else if (forWho !== undefined) main = await host.mainOf(forWho);
	else if (requester) main = requester;
	const reply = args.reply === true || (args.reply === undefined && main !== undefined);
	if (main) ask = randomBytes(16).toString("hex");
	const wait = event && host.waits ? { id: wireIdOf(host.identity, event.dlv ?? event.id), state: "open" as const, owner: waitOwner(event.owner), what: waitWhat(event.what) || "(no summary)", handle: host.waits.handleOf(event.from.id) } : undefined;
	const answer = await host.link({ op: "send", device, text: message, reply, ...(main ? { tab: main.name } : {}), ...(opt(args, "workspace") ? { workspace: opt(args, "workspace") } : {}), ...(ask ? { awaitsReply: ask } : {}), ...(inReplyTo ? { inReplyTo } : {}), ...(wait ? { wait } : {}) });
	if (!answer.ok) throw new Error(String(answer.error));
	// The holder has it: from here on this event is never sent again, whatever becomes of its record (F003 of the 0.188.3 review).
	if (event) (host.waits?.took(host.who.workspace, event.dlv ?? event.id), markHandled(host.who.id, event.id));
	const details = (answer.details ?? {}) as { team?: string; device?: string; id?: string; asked?: boolean; waited?: boolean };
	let text = String(answer.text), settles = event ? [event.id] : (answers ?? turnAct(host, extra));
	if (event && wait && target?.ok && details.team) {
		let id: string | undefined;
		try {
			id = host.waits!.sent(host.who.workspace, { wait: wait.id, ...(ask && details.asked ? { ask } : {}), ...(details.id ? { envelope: details.id } : {}), device: String(target.id), team: details.team, label: String(target.label), short: String(target.short), raiser: main!, owner: wait.owner, what: wait.what, event: event.dlv ?? event.id, plain: details.waited !== true });
		} catch (cause) {
			host.log?.("wait-unrecorded", { workspace: host.who.workspace, from: main!.id, what: "wait", error: (cause as Error).message.slice(0, 160) });
			await host.note?.(main!.id, `Your wait (${wait.what}) went to ${String(target.label)} (${String(target.short)}), but sb could not record it here: it shows you no steps of it and cannot withdraw it. Do not raise it again.`)?.catch(() => undefined);
		}
		text += id === undefined ? ` It went, but sb could not record it: ${main!.name} was told, and hears no steps of it. Do not send it again.` : details.waited === true ? ` Recorded as wait ${id}: the device routes it to its owner or its boss and says each step, which ${main!.name} hears.` : ` Recorded as wait ${id}; that device's build takes no wait field, so it went as text that opens with [waits on you: …], which its ally run escalates.`;
	}
	if (main && ask) {
		let bound = details.asked === true && !!details.team && !!details.device && !!details.id;
		if (bound) try {
			host.asks.open({ ask, envelope: details.id!, device: details.device!, team: details.team!, for: main.id, forName: main.name, workspace: host.who.workspace, tower: host.identity, at: host.now(), expires: host.now() + ASK_KEEP_MS });
		} catch (cause) {
			bound = false; // it went: a failure here must not read as a send to repeat
			host.log?.("wait-unrecorded", { workspace: host.who.workspace, from: main.id, what: "ask", error: (cause as Error).message.slice(0, 160) });
		}
		if (bound) {
			text += ` The answer will come to ${main.name} directly${forWho === undefined ? " (the main that called you for this; pass for to name another)" : ""}.`;
		} else text += ` The answer will not come to ${main.name}: it will reach an ally run here, whose brief names the main that asked.`;
	} else if (!ally && args.reply === false) text += " No session will get an answer to this; the device's answer reaches an ally run here.";
	else if (!ally && reply) text += " No session is bound to this send. The answer reaches an ally run here, not you or any session; pass for with a main of this workspace, or one of another workspace that called you in this run, to have it delivered there; if there is none, tell the requester that nobody gets the answer.";
	return { text, details: { ...(answer.details as object | undefined), ...(main ? { for: main.id } : {}) }, settles };
}

/**
 * `tower_send` `standing` (D13): a question or a notice for the device's standing main, sent by the code (standingsend.ts). A question binds the main that asked, as `for` and the run's one requester bind an ask; an ally run asks for
 * no main here, so it sends notices only.
 */
async function standingSend(host: ToolHost, args: Record<string, unknown>, forced: string | undefined, ally: boolean): Promise<ToolResult> {
	const kind = args.standing === "question" || args.standing === "notice" ? args.standing : undefined, forWho = opt(args, "for");
	if (!kind) throw new Error("standing is question or notice");
	if (args.waitsOn !== undefined || args.inReplyTo !== undefined || args.head !== undefined) throw new Error("standing goes with device and message only (and for, for a question): no waitsOn, inReplyTo, or head");
	if (args.reply !== undefined && args.reply !== (kind === "question")) throw new Error("A question expects a reply and a notice none: leave reply out");
	if (kind === "question" && ally) throw new Error("An ally run asks for no main here, so it sends a standing notice only; answer your sender's question in your own reply");
	if (!host.waits) throw new Error("This computer's sb server keeps no link waits, so nothing was sent");
	const target = await host.link({ op: "device-resolve", device: forced ?? opt(args, "device") ?? "" });
	if (!target.ok) throw new Error(String(target.error));
	const asker = kind === "notice" ? undefined : forWho !== undefined ? await host.mainOf(forWho) : await host.requester();
	const sent = await sendStanding({ now: host.now, ws: host.who.workspace, identity: host.identity, link: (b) => host.link(b), asks: host.asks, waits: host.waits, log: () => undefined }, { id: String(target.id), short: String(target.short), label: String(target.label) }, kind, str(args, "message"), "", asker);
	return sent;
}

// --- a local run ---------------------------------------------------------------------------------------------------------------------------------------------------

async function localTool(host: ToolHost, name: string, args: Record<string, unknown>, extra: CallExtra, ally = false): Promise<ToolResult> {
	const { reach } = host;
	switch (name) {
		case "boss_status": // folded into board_read in 0.83.0; answered one release for a run of an older build
			return json(await reach.status());
		case "tower_list": {
			const local = await reach.towerList();
			const answer = await host.link({ op: "list" }).catch(() => undefined);
			if (!answer || !answer.ok) return local;
			const result = { ...(local.details as object), remote: remoteTowers(answer.teams as AllyTeam[]) };
			return json(result);
		}
		case "board_read": {
			if (args.level !== "query" && args.ticket !== undefined && host.server.owner) return json({ owners: await host.server.owner(args.ticket) }); // never in an ally run (scopedBoards)
			const scope = args.scope === "local" || args.scope === "remote" ? args.scope : "all", device = opt(args, "device");
			const link = {
				remoteScope: () => undefined,
				async boards(o: { teams?: readonly string[]; device?: string } = {}): Promise<AllyBoard[] | undefined> {
					const answer = await host.link({ op: "board-read", ...(o.device !== undefined ? { device: o.device } : {}) }).catch((error: Error) => ({ ok: false, error: error.message }) as Answer);
					if (!answer.ok) {
						if (o.device !== undefined && !NO_HOLDER.has(String(answer.code))) throw new Error(String(answer.error));
						return NO_HOLDER.has(String(answer.code)) ? undefined : [];
					}
					return answer.boards as AllyBoard[];
				},
			};
			return boardResult({ dir: host.boardDir, now: host.now(), lines: () => readLines(dirname(host.boardDir), process.env, host.now), /* fresh: the server's own look can be 5 s old, and a tower reads this right after its `tower_line` */ net: await reach.read(), link, scope, reader: host.identity, readerTower: true /* a run is a tower: it sees dispatched items (the boss, A1: 「維持現在的範圍」) */, towerLog:args.only==='logbook', workspace: host.who.workspace, head: host.who.kind === "head", ...(host.slotDir ? { slotDir: host.slotDir } : {}), ...(device !== undefined ? { device } : {}), waits: waitsOf(host) }, args, { towers: () => reach.status() });
		}
		case "call_tower": {
			if ("worker" in args) throw new Error("Use pool post with for (a main) or device (a teammate's box).");
			// A route call (docs/specs/2026-11-30-topic-mains.md) carries its repository in the header: the proxy keeps `route` and checks it as the pi tool does (link/waitcall.ts routeMode); it is a flag of the delivery id.
			const reply = args.reply !== false, why = opt(args, "why"), route = opt(args, "route")?.trim(), would = turnAct(host, extra);
			if ((route !== undefined) !== (why === "route")) throw new Error("why route names the repo or app path the work is in as route, and route goes with why route only");
			const dlv = would.length ? host.deliveryOf?.(would, sendOf("call_tower", await towerTarget(reach, opt(args, "workspace")), str(args, "message"), { reply, why, route })) : undefined;
			const done = await reach.callTower(str(args, "message"), opt(args, "workspace"), reply, why, { ...(dlv ? { dlv } : {}), ...(route !== undefined ? { route } : {}) });
			if (reply) host.expect(String((done.details as { towerId: string }).towerId), host.label, str(args, "message"));
			return { ...done, settles: would };
		}
		case "tower_send": {
			refuseTogether(args);
			if (args.head === true) return answerHead(host, args);
			if (opt(args, "device") !== undefined || args.waitsOn !== undefined) return towerSendDevice(host, args, extra);
			if (args.standing !== undefined) throw new Error("standing goes to a teammate device: name it with device"); // WR3C-F001: never to this computer's towers
			if (opt(args, "for") !== undefined || opt(args, "inReplyTo") !== undefined) throw new Error("for and inReplyTo go with a device");
			const stamped = await forwardOf(host, args), message = stamped?.body ?? str(args, "message");
			// What the send settles is known before it goes, and it goes under the delivery id of that event: a forward to several sessions that reached only some is sent to all of them again by the next try, and a session
			// that had it keeps one copy (docs/specs/2026-11-29-tower-delivery.md, (b)).
			const reply = args.reply === true, would = stamped ? slipSettles(host, stamped.fwd) : turnAct(host, extra), send = stamped || would.length ? sendOf("tower_send", await towerTarget(reach, opt(args, "workspace")), message, { reply }) : "";
			const dlv = stamped ? deliveryId(stamped.key, send) : host.deliveryOf?.(would, send);
			const done = await reach.towerSend(message, opt(args, "workspace"), reply, { ...(stamped ? { fwd: stamped.fwd, fwdFrom: stamped.fwdFrom } : {}), ...(dlv ? { dlv } : {}) });
			// A send to every tower that finds none answers "Broadcast to 0 session(s)": for a forward that is no forward (FWD-F001).
			if (stamped && !sentTo(done.details).length) throw new Error(`forward ${stamped.fwd} reached no session: nothing was forwarded, since no other workspace has a tower or a joined session to hear it. Forward the slip with boss_open_main {role: "integrator"}, or name the workspace whose tower takes it`);
			if (stamped) forwarded(host, { fwd: stamped.fwd, from: stamped.fwdFrom, to: sentTo(done.details), text: message });
			for (const id of sentTo(done.details)) host.decided?.(id, message, args.basis);
			return { ...done, settles: sentTo(done.details).length ? would : [] };
		}
		case "tower_reply": {
			const to = str(args, "to", 200), message = str(args, "message", 16_384), slipId = opt(args, "slip"), eventId = opt(args, "event");
			if (slipId !== undefined && args.forward !== undefined) throw new Error("Give slip or forward, not both: forward sends the slip on, slip tells its sender why it does not go");
			if (eventId !== undefined && (slipId !== undefined || args.forward !== undefined)) throw new Error("Give event, slip, or forward: event names the message this reply answers, slip a car slip it tells its sender does not go, forward a slip it sends on");
			// The event a reply answers: the one it names (`event`), else the one its turn began with. A car slip is answered only by `slip` or a forward; a waits-on call only to its raiser (MIDRUN-F003).
			const answering = eventId === undefined ? undefined : host.took?.(eventId);
			if (eventId !== undefined && !answering) throw new Error(`event ${eventId.slice(0, 40)} is no event this run took: give the [event id: …] of the message this reply answers`);
			if (answering?.slip) throw new Error(`event ${answering.id} is a car slip: forward it with forward, or tell its sender why it does not go with slip`);
			if (slipId !== undefined && ally) throw new Error("An ally run answers no car slip: slip is for the tower runs of this computer");
			// An ally run's target is checked again after the Allow (the session may have changed in between), in the reading it is picked from (`refuseHeld` below).
			const net = await reach.read();
			const exact = net.sessions.filter((s) => s.id === to || s.name === to);
			// The brief names a main by the first 8 characters of its session id (`integ acme (01a21df7)`), and a run answers with that: a local run's id prefix of 8 or more is the one live session whose id starts with it, as
			// pi-intercom resolves a send. An ally run names its target exactly, the one `refuseTarget` checked.
			const prefixed = exact.length || ally || to.length < 8 ? [] : net.sessions.filter((s) => s.id.startsWith(to));
			if (prefixed.length > 1) throw new Error(`Several live sessions have an id that starts with "${to}": give the whole id`);
			const named = prefixed.length ? prefixed : exact;
			// A dead main of this workspace keeps the reply for its revive handoff, and the run hears how to bring it back (an ally run's text is never kept for a local session).
			const kept = named.length === 0 && !ally ? await host.missed?.(to, message) : undefined;
			if (kept) throw new Error(kept);
			if (named.length !== 1) throw new Error(`${named.length ? "Several sessions are named" : "No live session is named or has the id"} "${to}"`);
			const target = named[0]!, shown = clean(target.name ?? target.id, 40);
			if (ally) await refuseFinal(host, net, target);
			const moving = host.moving?.(target.id);
			if (moving) throw new Error(moving);
			// A reply that tells a coordinator why its slip does not go names that slip (the event id), and settles that one alone for the run's tower_done (FWD-F004).
			const answered = slipId === undefined ? undefined : host.forwardEvent?.(slipId);
			if (slipId !== undefined && (!answered || answered.from !== target.id || !slipsInText(bodyOf(answered.text)).length)) throw new Error(`slip ${slipId.slice(0, 40)} is no car slip that ${shown} sent this run: give the [event id: …] of a call_tower (why=shared) with a car slip that ${shown} sent`);
			// The head's gate takes a `tower_send` that names its ask, never a `tower_reply`: say so here, before anything is sent, instead of leaving the run to read a refused receipt (or none) as an answer given.
			if (!ally && target.id === headIdOf(net.all)) throw new Error("Not delivered: the head tower takes no tower_reply. Answer it with tower_send {head: true, inReplyTo: \"H<n>\", message} (H<n> is the ask id in the header of its message).");
			// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4): a work event is offered as a pool item; a car slip keeps its door, and with the pool off a route goes as text, as before (M10).
			const work = !ally && args.forward !== undefined ? workOf(host, str(args, "forward", 200)) : undefined;
			if (work) return forwardWork(sideOf(host), work, target);
			// The server stamps `origin=remote:<device id>` on what an ally run sends to a local session, so the receiver knows a peer's text started it.
			const stamped = await forwardOf(host, args, target.id), sent = stamped?.body ?? message;
			// What the reply settles, known before it goes: the event it names, else its turn's (a waits-on call only for its raiser); it goes under that event's delivery id (docs/specs/2026-11-29-tower-delivery.md, (b), (d)).
			const raisedBy = (t: Took) => t.from === target.id || (t.from !== undefined && successorOf(t.from, handovers(dirname(host.boardDir)), "") === target.id); // the raiser, or the main that has its work now
			const answers = answering ?? ((t) => (t && !t.slip && (!t.wait || raisedBy(t)) ? t : undefined))(host.took?.(extra.turn));
			// A route's work expects a result only when its sender wants one, and that goes to the sender, never to the tower (docs/specs/2026-12-02-tower-direct.md §4): `reply` is the direct hand-off's, so the two share a delivery id.
			const reply = stamped?.route ? stamped.wanted === true : args.reply === true, settles = stamped ? (stamped.route ? [stamped.fwd] : slipSettles(host, stamped.fwd)) : answered ? [answered.id] : answers && (!answers.wait || raisedBy(answers)) ? [answers.id] : [], send = sendOf("tower_reply", target.id, sent, { reply }), dlv = stamped ? deliveryId(stamped.key, send) : host.deliveryOf?.(settles, send);
			// A forward, and a reply that settles a slip, count only when the target itself took them (confirmsend.ts).
			const result = await reach.post(target.id, sent, "tower_reply", "session", reply, ally && host.who.device ? `remote:${host.who.device}` : undefined, undefined, { ...(stamped ? { fwd: stamped.fwd, fwdFrom: stamped.fwdFrom } : {}), ...(dlv ? { dlv } : {}) }, stamped !== undefined || answered !== undefined);
			if (result.status !== "sent") throw new Error(`${shown} did not take the message: ${result.status} ${result.code ?? ""} ${result.detail ?? ""}`.trim());
			host.gave?.(target.id);
			if (answered) markHandled(host.who.id, answered.id);
			if (stamped && !stamped.route) forwarded(host, { fwd: stamped.fwd, from: stamped.fwdFrom, to: [target.id], text: stamped.came });
			host.decided?.(target.id, message, args.basis);
			if (reply && !stamped?.route) host.expect(target.id, shown, message);
			return { text: `Sent to ${shown}.${stamped ? ` The ${stamped.route ? "work" : "slip"} went as its sender wrote it, from the event: nothing of your message was sent.${stamped.route ? ` ${stamped.wanted ? `${shown} sends the result to ${clean(stamped.fwdFrom, 40)}, not to you` : `It is ${shown}'s now, and no report comes`}; tell that sender where it went.` : ""}` : ""}`, details: { to: target.id, status: result.status }, settles };
		}
		case "boss_open_main": {
			const model = args.model === undefined ? undefined : str(args, "model"); // the run checked its pi registry before this call
			if (model !== undefined && args.role !== undefined) throw new Error("model is for a new main only: omit role");
			checkThinking(model, args.thinking, args.thinkingBias);
			const launch: PickedLaunch = { ...(model && { model }), ...(args.thinking !== undefined && { thinking: str(args, "thinking") }), ...(args.thinkingBias !== undefined && { thinkingBias: args.thinkingBias as PickedLaunch["thinkingBias"] }), ...(args.pick !== undefined && { pick: args.pick as PickedLaunch["pick"] }) };
			if (args.role === INTEGRATOR) return openIntegrator(host, args, extra, ally);
			if (ally && args.fork !== undefined) throw new Error("A fork opens a main for a main of this computer: an ally run does not open one");
			// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4): `forward` and a dispatched `pool` item open a main that claims the item, and a plain open posts one, so the new main starts from a todo; a repository
			// another workspace holds hands the item to that workspace's tower (M11). Ally opens, standing mains, roles, forks and adopts keep the text path (RV-F018), and so does every open while the pool is off.
			if (!ally && args.forward !== undefined && (args.role !== undefined || args.fork !== undefined || args.adopt !== undefined || args.pool !== undefined || args.duty === "standing")) throw new Error("forward opens a coordinator main for a work event: no role, fork, adopt, pool or standing duty");
			if (!ally && args.duty === "standing" && typeof args.pool === "string" && host.stateDir && findItem(host.stateDir, args.pool)?.item.dispatch) throw new Error("Nothing opened: a standing main never takes a dispatched pool item; open a coordinator for it (TD-F010)");
			// A slip names its integration project. Reject a mistyped role before treating that name as a checkout.
			if (args.project !== undefined && args.role !== undefined && args.role !== TRAIN) throw new Error(`role must be "train" or "integrator" when given, not ${JSON.stringify(args.role).slice(0, 40)}`);
			const project = args.project === undefined ? undefined : str(args, "project", 300);
			if (!ally && host.stateDir && poolEnabled(host.stateDir) && args.role === undefined && args.fork === undefined && args.adopt === undefined && args.duty !== "standing") {
				const ev = args.forward === undefined ? undefined : workOf(host, str(args, "forward", 200));
				if (args.forward !== undefined && !ev) throw new Error(`forward ${String(args.forward).slice(0, 40)} is no work event this run took: use the ID from [event id: <id>] on a route call, the boss's message, a relay, a tower's send or a pool notice`);
				const raw = (args.topic as TopicInput | undefined)?.repos, repos = raw === undefined ? undefined : checkRepos(raw);
				const dispatched = await dispatchForOpen(sideOf(host), { ev, project, repos, pool: args.pool === undefined ? undefined : str(args, "pool", 32), request: opt(args, "request"), sender: opt(args, "sender") });
				if (dispatched) return openDispatched(host, args, extra, dispatched, launch, project);
			}
			if (project !== undefined) throw new Error("project selects a checkout only for a local tower dispatch");
			const sender = str(args, "sender", 300), peer = ally ? peerSender(host.who, sender) : undefined;
			const train = !ally && args.role === TRAIN ? await trainOpenOf(host, args) : undefined, request = train?.request ?? str(args, "request");
			const opened = await host.open({ request, ...launch, sender: peer?.id ?? train?.sender ?? sender, ...(train ? { senderId: true as const } : {}), ...(!ally && args.fork !== undefined ? { fork: str(args, "fork", 128) } : {}), ...(!ally && args.adopt !== undefined ? { adopt: str(args, "adopt", 128) } : {}), ...(!ally && args.pool !== undefined ? { pool: str(args, "pool", 32) } : {}), ...(peer ? { peer } : {}), ...(opt(args, "label") ? { label: opt(args, "label")! } : {}), ...(opt(args, "role") ? { role: opt(args, "role")! } : {}), ...(opt(args, "duty") ? { duty: opt(args, "duty")! } : {}), ...(!ally && typeof args.topic === "object" && args.topic !== null ? { topic: args.topic as TopicInput } : {}) });
			if (opened.train) {
				train?.keep?.();
				return { text: opened.repeated ? `A train was already opened for this request (tab ${opened.tab}); nothing new opened.` : `Opened tab ${opened.tab} with ${trainLabel(opened.train.code)} (session ${opened.main}) and handed it the manifest. It reports to you; close it with boss_close_main after its milestone report.`, details: opened, settles: turnAct(host, extra) };
			}
			// A sender whose own opened main died (docs/specs/2026-11-23-tower-revive.md §3): the run hears of it, since a revive of that main is refused while this one runs (one per sender).
			const died = !ally && !opened.repeated && host.dead ? (await host.dead().catch(() => [])).filter((r) => r.openedBy === opened.sender && r.verdict.state === "dead") : [];
			const hint = died.map((r) => ` Note: ${clean(sender, 40)}'s main ${clean(r.name ?? r.session.slice(0, 8), 40)} (session ${r.session.slice(0, 8)}) died ${r.ageMs === undefined ? "earlier" : `${Math.round(r.ageMs / 60_000)} min ago`}; boss_revive_main revives it, once this main is closed (a sender gets one at a time).`).join("");
			const text = (opened.repeated ? `A main was already opened for this request (tab ${opened.tab}); nothing new opened.` : opt(args, "duty") === "standing" ? `Opened tab ${opened.tab} with a standing main (session ${opened.main}) and handed it the request. It tells ${peer ? "the tower" : sender} once and sends no done report; do not close it, only the boss does.` : `Opened tab ${opened.tab} with a main agent (session ${opened.main}) and handed it the request. ${peer ? `It reports to the tower only; each report wakes a run for ${peer.label} that sends it to the sender.` : ownsText(wantsResult(request) ? sender : undefined)}`) + hint;
			return mainResult(host, opened, text, extra);
		}
		case "boss_revive_main": {
			const done = await reviveTool(host, args, extra.his);
			return (args.action ?? "list") === "list" ? done : { ...done, settles: turnAct(host, extra) };
		}
		case "boss_close_main": {
			if (!ally && args.main !== undefined && args.pane !== undefined) throw new Error("Give main or pane, not both");
			if (!ally && args.pane !== undefined) {
				if (!host.closePane) throw new Error("This tower cannot close panes here");
				const closed = await host.closePane(str(args, "pane", 100));
				return { text: closed.text, details: closed, settles: turnAct(host, extra) };
			}
			if (!ally && args.main === undefined) {
				if (!host.deadPanes) throw new Error("This tower cannot list dead panes here");
				return deadList(await host.deadPanes());
			}
			// An ally run closes the session its own check resolved, not the name again: the name may have been reused since.
			const main = str(args, "main", 300), target = ally ? await refuseClose(host, main) : main;
			refuseStanding(await host.reach.read(), target, ally ? undefined : host.stateDir);
			const closed = await host.closeMain(target);
			return { text: closed.text, details: closed, settles: turnAct(host, extra) };
		}
		case "link_request": {
			const done = await linkRequest(host, args, extra);
			return args.phase === "run" ? { ...done, settles: turnAct(host, extra) } : done;
		}
		case "tower_memory": {
			const done = await host.memory(args);
			return args.op === "read" ? done : { ...done, settles: turnAct(host, extra) };
		}
		case "tower_topic": {
			const event = host.took?.(extra.turn);
			return { ...towerTopic({ dir: topicsDir(dirname(host.boardDir)), net: await host.reach.read(), workspace: host.who.workspace, tower: host.identity, now: host.now(), ...(event ? { event } : {}) }, args as unknown as TowerTopicArgs), settles: turnAct(host, extra) };
		}
		case "tower_line": {
			const stateDir = dirname(host.boardDir);
			return { ...(await towerLine({ open: (line) => lineOf(stateDir, line, process.env, host.now), names: () => lineNames(stateDir), now: host.now, workspace: host.who.workspace }, args as unknown as TowerLineArgs)), settles: turnAct(host, extra) };
		}
		case "pool_drop":
		case "pool_unplaceable": {
			// A tower of the project (its workspace's panes are in it) marks it, as `pool {action: "unplaceable"}` in a pi tower; the server's pool look tells the head tower once.
			const id = str(args, "item", 32), stateDir = dirname(host.boardDir), found = findItem(stateDir, id);
			if (!found) throw new Error(`No pool item ${id} on this computer`);
			const inProject = (await host.reach.read()).ps.filter((p) => p.cwd !== undefined && poolKey(p.cwd).key === found.key);
			// With no pane in the project anywhere, its notice came to this tower: it may mark the item, or the notice returns every two hours. A drop stays with the project's own tower.
			if (!inProject.some((p) => p.workspace_id === host.who.workspace) && (name === "pool_drop" || inProject.length > 0)) throw new Error(`A workspace tower marks only items of the projects its own workspace's panes are in, and none is in ${found.item.project}; ask that workspace's tower (tower_send)`);
			if (name === "pool_drop") {
				if (!poolEnabled(stateDir)) throw new Error("The work pool is off");
				return { ...dropPost(stateDir, found.key, id, { tower: true, by: host.identity, now: host.now(), why: str(args, "why", 300) }), settles: turnAct(host, extra) };
			}
			const refusal = markUnplaceable(stateDir, found.key, id, { by: host.identity, why: str(args, "why", 300), now: host.now() });
			if (refusal) throw new Error(`Not marked: ${refusal}`);
			return { text: `Marked ${id} unplaceable; the sb server tells the head tower once at its next look.`, details: { item: id }, settles: turnAct(host, extra) };
		}
		default: {
			// boss_server
			const action = args.action;
			if (action === "status") return json(host.server.status());
			if (action === "logs") {
				const lines = typeof args.lines === "number" && Number.isInteger(args.lines) ? Math.min(Math.max(args.lines, 1), 200) : 200, pick = logPick(args, host.now()), text = host.server.logs(lines, pick).join("\n");
				return { text: text || (pick ? "(no line of the log matches)" : "(the log is empty)"), details: { lines: text ? text.split("\n").length : 0 } };
			}
			if (action !== "restart") throw new Error("action is status, logs, or restart");
			const reason = typeof args.reason === "string" ? args.reason.trim() : "";
			if (!reason || reason.length > 200 || /[\r\n]/.test(reason)) throw new Error("A restart needs a reason: one line of 1 to 200 characters");
			await host.server.restart(reason, `tower run of ${host.label}`);
			return { text: "The sb server is restarting; pages reconnect on the same URL, and this run keeps its claim through the restart.", details: { restarting: true } };
		}
	}
}

/** The work event a forward names (runevents.ts `workEvent`), while the pool is on (M10). */
const workOf = (host: ToolHost, id: string) => (host.stateDir && poolEnabled(host.stateDir) ? host.workEvent?.(id) : undefined);
/** What the dispatch calls read of a run's host (dispatch.ts `RunSide`). */
const sideOf = (host: ToolHost): RunSide => ({ stateDir: host.stateDir!, identity: host.identity, label: host.label, workspace: host.who.workspace, now: host.now, reach: host.reach as unknown as RunSide["reach"], peer: (id) => (host.openedAnywhere ?? host.openedFor)?.(id) !== undefined, expect: host.expect, ...(host.expectFor ? { expectFor: host.expectFor } : {}), ...(host.checkout ? { checkout: host.checkout } : {}), ...(host.towerIdOf ? { towerIdOf: host.towerIdOf } : {}), ...(host.note ? { note: host.note } : {}), ...(host.book ? { book: host.book } : {}), ...(host.log ? { log: host.log } : {}) });
/** What still comes of work a main was opened for: its result, once, when the request wanted it (moments.ts `ownWork`). */
const ownsText = (wantedBy?: string) => `The work is its own now: ${wantedBy === undefined ? "no report comes" : `its result goes to ${wantedBy} once, and no other report comes`}, and it closes itself when it wraps.`;
function mainResult(host: ToolHost, { modelLine, ...details }: Opened & { item?: string }, text: string, extra: CallExtra): ToolResult {
	if (modelLine && !details.repeated) host.log?.("main-opened", { workspace: host.who.workspace, main: details.main, model: modelLine });
	return { text: text + (details.cwd ? `\ncwd: ${details.cwd}` : "") + (modelLine ? `\n${modelLine}` : ""), details, settles: turnAct(host, extra) };
}

/** The open of a dispatched item (§4): the opener claims it for the reserved id; a repository another workspace holds hands it over instead (M11), with no tab opened. */
async function openDispatched(host: ToolHost, args: Record<string, unknown>, extra: CallExtra, it: Dispatched, launch: PickedLaunch, project?: string): Promise<ToolResult> {
	const r = it.dispatch.requester, sender = r.tower ? host.identity : r.id;
	try {
		const opened = await host.open({ request: it.task.description ?? it.task.subject, sender, project, ...launch, ...(r.tower ? { senderId: true as const } : {}), pool: it.id, ...(opt(args, "label") ? { label: opt(args, "label")! } : {}), ...(opt(args, "duty") ? { duty: opt(args, "duty")! } : {}), ...(typeof args.topic === "object" && args.topic !== null ? { topic: args.topic as TopicInput } : {}) });
		return mainResult(host, { ...opened, item: it.id }, `Opened tab ${opened.tab} with a main agent (session ${opened.main}), which claims pool item ${it.id} «${it.task.subject}» as its first todo. sb tells ${r.tower ? "nobody" : clean(r.name ?? r.id, 40)} who took it. ${ownsText(resultWanted(it.dispatch) ? (opened.sender === host.identity ? "you" : opened.sender) : undefined)}`, extra);
	} catch (error) {
		if (!(error instanceof DispatchHandOver)) throw error;
		const moved = handOver(sideOf(host), it, error.workspace, launch);
		return { text: `Nothing opened here: pool item ${it.id} «${it.task.subject}» is of a repository workspace ${error.workspace} holds and this one does not, so it went to that workspace's tower (${moved.dispatch.tower}), which ${launch.model ? `opens a main on ${launch.model}` : "offers it once or opens a main for it"}.`, details: { item: it.id, handed: moved.dispatch.tower }, settles: turnAct(host, extra) };
	}
}

/**
 * `boss_revive_main` of a local run (docs/specs/2026-11-23-tower-revive.md §4): `list` the mains and trains of the workspace with a role record and their state, or `revive` one. An ally run and the head never reach this (the tool is not in their
 * sets), so a peer's text cannot revive a session of this computer.
 */
async function reviveTool(host: ToolHost, args: Record<string, unknown>, his?: readonly His[]): Promise<ToolResult> {
	const dir = dirname(host.boardDir), ws = host.who.workspace;
	if (!host.dead || !host.revive) throw new Error("This tower revives no mains (the head tower opens none)");
	const action = args.action ?? "list";
	if (action === "list") {
		const rows = await host.dead(), now = host.now();
		const shown = rows.filter((r) => r.verdict.state !== "closed" && r.verdict.state !== "parked"), fold = foldLine(awayOf(dir, now, undefined, ws), now), closed = host.closedOut?.() ?? [];
		return { text: [shown.length ? ["The mains and trains of this workspace with a role record:", ...shown.map((r) => `- ${rowLine(r, now)}`), "Revive a dead one with action revive; a quit one only when a request names it."].join("\n") : "No main or train of this workspace has a role record.", ...(closed.length ? ["Closed with unfinished subagent runs (closed-out):", ...closed] : []), ...(fold ? [`${fold} (board_read only:"waits")`] : [])].join("\n"), details: shown.map((r) => ({ session: r.session, name: r.name ?? null, role: r.record.role, kind: r.kind ?? null, state: r.verdict.state, reason: r.verdict.reason, tab: r.record.tab, openedBy: r.openedBy ?? null, ...(r.train ? { train: r.train } : {}), ...(r.orphans ? { orphans: r.orphans } : {}) })) };
	}
	if (action !== "revive") throw new Error("action is list or revive");
	const session = str(args, "session", 200), reason = str(args, "reason", 300);
	const words = passedOn(host, `tower ${host.label}`, args, reason, his);
	try {
		const waking = wakeByTower(dir, session, reason, { by: `tower ${host.label}`, workspace: ws, ...words }, host.now(), host.dead), woke = waking && await waking;
		if (woke) return { text: woke.text, details: woke };
		const done = await host.revive({ session, reason });
		return { text: revivedText(done), details: done };
	} catch (error) {
		if (error instanceof ReviveRefused) throw new Error(`Not revived: ${error.message}`);
		throw error;
	}
}

/** The words of his that a tower passes on with a wake, which make it his press; undefined when it quotes none. */
function passedOn(host: ToolHost, by: string, args: Record<string, unknown>, reason: string, his: readonly His[] = []): { words?: string; said?: number } {
	const quote = opt(args, "quote");
	if (quote === undefined) return {};
	const found = his.flatMap(({ text, at }) => ((part) => (part ? [{ part, at }] : []))(quoted(text, quote)))[0];
	if (!found) throw new Error("quote has to be the boss's verbatim words to you in this turn, whole sentences or lines only");
	const said = found.at ?? host.now();
	return { said, words: hisWords(by, { at: said, part: found.part === "part" }, quote, by, reason) };
}

/** The head's `boss_revive_main`: it opens no main itself. It asks for the wake of a put-away one, of any workspace, and that workspace's own opener reopens it. */
export function headWake(host: ToolHost, args: Record<string, unknown>, his?: readonly His[]): ToolResult {
	const dir = dirname(host.boardDir);
	if ((args.action ?? "list") === "list") return { text: foldLine(awayOf(dir, host.now()), host.now()) ?? "Nothing is paused.", details: awayCounts(awayOf(dir, host.now())) };
	if (args.action !== "revive") throw new Error("action is list or revive");
	const session = str(args, "session", 200), reason = str(args, "reason", 300);
	const { words, said } = passedOn(host, "the head tower", args, reason, his);
	try {
		const woke = wakeAway(dir, session, { by: "the head tower", words: words ?? reason, press: words !== undefined, said, plain: { from: "the head tower", text: reason.trim() } }, host.now());
		if (woke) return { text: woke.text, details: woke };
	} catch (error) {
		throw error instanceof ReviveRefused ? new Error(`Not revived: ${error.message}`) : error;
	}
	throw new Error(`Nothing paused goes by ${JSON.stringify(session.slice(0, 40))}. The head tower revives no dead main: forward that to its workspace's tower with tower_send.`);
}

/**
 * A tower's answer to the head tower's ask: only to an open ask the head made to this tower's workspace; the head's gate checks the same again. It settles the events the run took from the head that carry that ask, never the event its
 * turn began with (MIDRUN-F003, docs/specs/2026-11-29-tower-delivery.md (d)), and goes under the first one's delivery id.
 */
async function answerHead(host: ToolHost, args: Record<string, unknown>): Promise<ToolResult> {
	const id = opt(args, "inReplyTo"), message = str(args, "message", 12_000);
	if (!id || !/^H\d{1,6}$/.test(id)) throw new Error("head needs inReplyTo, the ask id (H12) of the head tower's message you answer");
	if (opt(args, "device") !== undefined || opt(args, "for") !== undefined) throw new Error("An answer to the head tower goes to the head tower alone: leave device and for out");
	if (!host.headAsked?.(id)) throw new Error(`The head tower has no open ask ${id} to this workspace, so there is nothing to answer`);
	const settles = host.headEvents?.(id) ?? [], dlv = host.deliveryOf?.(settles, sendOf("head", id, message));
	const sent = await host.reach.answerHead(message, id, dlv);
	if (sent.status !== "sent") throw new Error(`The head tower did not take the answer: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim());
	return { text: `Sent to the head tower as the answer to ${id}.`, details: { to: "head", ask: id, status: sent.status }, settles };
}

/**
 * `link_request` in a local run, in two steps because the approval is a dialog in the run's own pi: `open` asks the holder what the request does (and keeps those lines), the run shows the boss the approval,
 * and `run` carries the request out only when the hub saw that approval close with a yes for this call id over those lines (allows.ts), once. `drop` withdraws one the boss refused.
 */
async function linkRequest(host: ToolHost, args: Record<string, unknown>, extra: CallExtra): Promise<ToolResult> {
	const phase = args.phase;
	if (phase === "open") {
		const answer = await host.link({ op: "request-open", action: args.action, args: args.args ?? {}, reason: typeof args.reason === "string" ? args.reason : "" });
		if (!answer.ok) throw new Error(String(answer.error));
		host.requests.set(String(answer.id), (answer.lines as string[]) ?? []);
		return { text: "The request is waiting for the boss's approval.", details: { id: answer.id, lines: answer.lines, reason: answer.reason } };
	}
	const id = str(args, "id", 200);
	if (phase === "drop") {
		host.requests.delete(id);
		await host.link({ op: "request-drop", id }).catch(() => undefined);
		return { text: "The request was withdrawn.", details: { id } };
	}
	if (phase !== "run") throw new Error("phase is open, run, or drop");
	const lines = host.requests.get(id);
	if (!lines) throw new Error("This run opened no such request");
	if (!extra.toolCallId) throw new Error("A link_request is carried out only against the approval of its tool call");
	const taken = await host.allowRequest({ toolCallId: extra.toolCallId, lines });
	if (!taken.ok) throw new Error(`link_request was not approved: ${taken.reason}`);
	host.requests.delete(id);
	const ran = await host.link({ op: "request-run", id });
	if (!ran.ok) throw new Error(String(ran.error));
	return { text: String(ran.text), details: { id } };
}

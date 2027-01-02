import { lstatSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { Type, type Static, type TSchema } from "typebox";
import { boardWaits } from "./boardread.ts";
import { boardResult } from "./boardlevels.ts";
import { ownersFor } from "./boardowner.ts";
import { priorityView } from "./queue/inspect.ts";
import type { CapFill } from "./capfill.ts";
import type { BossPair } from "./bosspair.ts";
import type { Digest } from "./digest.ts";
import { COORDINATOR_DUTIES } from "./duty.ts";
import { INTEG_NAME, type MainDuty } from "./mainduty.ts";
import type { Membership } from "./membership.ts";
import { type CloseMain, type Control, handedNotice, refuseStanding, remoteCloseTarget } from "./closemain.ts";
import { deadList } from "./deadpane.ts";
import type { Link } from "./link/runtime.ts";
import { callTowerTool, prepareTowerCall } from "./link/waitcall.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { prepareMain, residentFacts } from "./host/main-model.ts";
import { INTEGRATOR } from "./integrator.ts";
import { capTasksOf } from "./capacity.ts";
import { foldName } from "./namefold.ts";
import { opener } from "./opener.ts";
import { handoff as deliverHandoff, type Delivery } from './transfer/handoff.ts';
import { gatherDead, ReviveRefused, revivedText, rowLine, sessionsDir } from "./revive.ts";
import { closedOutLines } from "./closeout.ts";
import { awayOf, wakeByTower } from "./away.ts";
import { hisWords } from "./peerwake.ts";
import { foldLine } from "./parkboard.ts";
import { leadAsk } from "./lead.ts";
import type { Reach } from "./reach.ts";
import type { ServerLook } from "./server-look.ts";
import { bossWrote, type Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { handoverSnapshot, owesList, writeHandoverTodos } from "./handovertodo.ts";
import { manualWaits } from './transfer/waits.ts';
import { ticketHandoff } from "./teamwork.ts";
import { integrationOff } from "./trainswitch.ts";
import { isRoleLabel, trainLabel } from "./trainrole.ts";
import { slipsOf } from "./sliptodo.ts";
import { unsendable } from "./sliphome.ts";
import { trustDir } from "./trust/files.ts";
import { slotOf } from "./server/record.ts";
import { noteLedger } from "./server/ledger.ts";
import { tabLabel } from "./tablabel.ts";
import { topicsDir } from "./topic.ts";
import { topicParameter, type Topics } from "./topicmain.ts";
import { TOWER_TOPIC_DESCRIPTION, towerTopic } from "./topictower.ts";
import { readLines } from "./lineboard.ts";
import { lineNames, lineOf } from "./lines.ts";
import { OPS, TOWER_LINE_DESCRIPTION, towerLine } from "./linetool.ts";
import { logPick } from "./server/logpick.ts";
export { tabLabel };
const arg = (description: string) => Type.Optional(Type.String({ description }));
export const FORWARD_DESCRIPTION = "Tower run only: the ID from [event id: <id>] on an event's first line. A car slip (why=shared) goes to the integrator as it came, stamped with its sender. Other work (tower_reply only: a route call, the boss's message, a head relay, a tower's send, a pool_waits notice, a dispatch_handed notice, a dispatch_returned after a give-back) becomes a pool item offered to to: it claims it as a todo with the sender, the words as they came and the check, or declines it and it comes back to you.";
/** `link_request`: the description and the parameters a session and a tower run register (runmode.ts) alike. */
export const LINK_REQUEST_DESCRIPTION = "Straw Link teams. Refused on an unattended device. The boss must approve within 10 min or sb refuses. GUI, terminal or paired device (local only for trust, leave and admin actions). Dialog shows action, every argument, reason and session. " +
	"create(relay,project): boss enters relay token on Create. invite(team): returns text. invite-unattended(team,device). join(text): Join opens prefilled; boss checks safety words. trust(device,level). leave(team). Admin: remove(team,device), role(team,device,role), rotate(team). hold(device,hours?): reserve a teammate's unattended box; it starts no new work of its own and sends you its room. release(device): your own hold, no dialog.";
export const linkRequestParameters = () => Type.Object({
	action: Type.String({ enum: ["create", "invite", "invite-unattended", "join", "trust", "leave", "remove", "role", "rotate", "hold", "release"] }),
	args: Type.Optional(Type.Object({
		team: arg("ID, prefix (6+ chars) or project folder name"), relay: arg("Relay origin URL"), project: arg("Absolute folder"), share: arg("presence or status"),
		device: arg("ID, short ID or label; invite-unattended: full 26-char ID"), level: arg("reply, forward or dispatch"), role: arg("admin or member"), text: arg("Invite (strawlink1:…)"), label: arg("This device's team label"), hours: arg("Omit to hold while you run"),
	})),
	reason: Type.String({ description: "One line for the boss" }),
});
/** `tower_send`: the parameters a session and a tower run register alike (a run's are proxied to the server, runtools.ts, whose `SEND_ARGS` names what each is to a delivery id). */
export const towerSendParameters = () => Type.Object({
	message: Type.String({ description: "The message, once: what the other towers need to know or do, details by reference." }),
	workspace: Type.Optional(Type.String({ description: "One workspace's id or exact label. Omit for every other tower. With device: a workspace label on that device." })),
	device: Type.Optional(Type.String({ description: "A teammate's device (short id, id, or label) to send over Straw Link. Omit for towers on this computer." })),
	reply: Type.Optional(Type.Boolean({ description: "Whether you wait for an answer. Default false; true only when you act on it. Tower run with device: left out, it binds the one main that called you expecting an answer (as for does), so its answer reaches that main; false only for a pure notice." })),
	waitsOn: Type.Optional(Type.Object({ event: Type.String({ description: "The ID from [event id: <id>] on the first line of the call_tower event that has waits-on= in its intercom header." }) }, { description: "Tower run only, with device: forward a main's call_tower that waits on that device (its header has waits-on=). The code takes the device, owner, what, and the raiser from the event and binds the raiser's ask; the device must route it, and tower_done is refused until you forward it (or answer its raiser with tower_reply)." })),
	for: Type.Optional(Type.String({ description: "Tower run only, with device and reply: a live main (id or name) that asked for this: a main of your workspace, or a main of another workspace on this computer that sent you a call_tower expecting an answer in this run (any other session is refused). The device's answer then goes to that main directly; the result says whether the device's build can do that. Left out, the server binds the one main, of any workspace, that called you for this, if there is exactly one; with none or several the result says no session is bound, and you tell the requester that." })),
	inReplyTo: Type.Optional(Type.String({ description: "Ally run only: the ask id (see your brief and the event header, asks=) of a message you answer. The answer goes to the main that asked. With head: the head tower's ask id (H12, the ask= of its message)." })),
	head: Type.Optional(Type.Boolean({ description: "Answer the head tower: set it with inReplyTo, the ask id (H12) of the head tower's message to you. The message goes to the head tower alone, which tells the boss." })),
	basis: Type.Optional(Type.String({ description: "Tower run, auto mode: when this answers a blocked call_tower, the memory id (S<n> standing instruction, D<n> decision) or the boss event id you answer from. Without a valid one the return list shows basis none." })),
	standing: Type.Optional(Type.Union([Type.Literal("question"), Type.Literal("notice")], { description: "Run only, with device: the message goes to that device's standing main (on duty there), not its tower or an ally run. question: binds the main that asked you (for, or your one requester), whose answer comes to it; notice: nothing comes back. An ally run sends notices only. A notice about another main's work: reply in that ask's thread (inReplyTo), or name its owner (ally_escalate owner, a main's waitsOn owner)." })),
	forward: Type.Optional(Type.String({ description: FORWARD_DESCRIPTION })),
});
/** Every tool sb registers, all of them after the child return (panefull.ts): a role that lists one fails `/boss roles-check` (rolescheck.ts). tests/roles-check.test.ts pins it to the recorded registry. */
export const PARENT_ONLY: readonly string[] = ["board_read", "boss_auto", "boss_broadcast", "boss_close_main", "boss_close_wrapped", "boss_duty", "boss_fork", "boss_handover", "boss_open_main", "boss_pair", "boss_promote", "boss_rename", "boss_revive_main", "boss_rotate", "boss_rule", "boss_server", "boss_snooze", "boss_topic", "boss_wait_ask", "boss_watch", "boss_wrap", "call_peer", "call_tower", "capacity_adjust", "find_past", "ledger_sweep", "link_request", "pool_drop", "pool_unplaceable", "sb_doctor", "sb_ward", "tower_done", "tower_line", "tower_list", "tower_memory", "tower_reply", "tower_send", "tower_topic", "train_car", "workspace_open"];
/** `boss_revive_main` (docs/specs/2026-11-23-tower-revive.md §4): its description and parameters, the same for a tower session and a tower run (runmode.ts proxies the latter to the server). */
export const REVIVE_DESCRIPTION = "List the mains and trains of this workspace that have a role record, with their state (live, dead, quit, restoring, stale, invalid), or revive a dead one: the same pi session comes back in a new tab as the same Straw Boss identity (its role, kind, name, board row, todos, and the waits it held), and it picks up its own subagents. Call it when a main_died notice names one and its work is not done, or when a request names a main that died. Revive a quit one only when a request names it. Refused, with the reason, for chatters, towers, mains opened for a teammate's device, a session a live pane runs, a second try of one death, and a session that died twice in a day after a revive. It also wakes a main sb put away, or a tab that closed by itself (board_read only:\"waits\" lists them): reason then says what to do there, and its waits stay. The head tower wakes those of every workspace, and revives no dead one.";
export const reviveParameters = () => Type.Object({
	action: Type.Union([Type.Literal("list"), Type.Literal("revive")], { description: "list (default) or revive." }),
	session: Type.Optional(Type.String({ description: "With revive: the session's id, an id prefix of 8 or more characters, or its name, as list shows it." })),
	reason: Type.Optional(Type.String({ description: "With revive: one line, why you revive it (the main reads it in its handoff)." })),
	quote: Type.Optional(Type.String({ description: "The boss's verbatim words to you in this turn that wake a put-away main: it opens now, also one he paused." })),
});

/** `boss_close_main` (docs/specs/2026-11-23-tower-close-panes.md): its description and parameters, the same for a tower session and a tower run (runmode.ts proxies the latter to the server). */
export const CLOSE_DESCRIPTION = "Close a main, or a dead agent pane, of your workspace. main: ask the main to quit as /boss close would, so its pane closes: a main you opened with boss_open_main (it closes itself when it wraps: only when that failed), a main that handed over with boss_handover once its successor is live, or a main that sent its boss_wrap milestone, whoever opened it. Refused while it has a running turn, a queued message, an open dialog, a monitor, or a subagent; try again later. A main the boss opened that has not handed over, and a standing main that has not, are refused: only the boss closes them. pane: close an agent pane whose pi is gone (a bare shell, no session), the pane alone (Herdr closes a tab it empties); never a live pi, a tower's pane, or one being opened or revived. Neither: list the dead agent panes.";
export const closeParameters = () => Type.Object({
	main: Type.Optional(Type.String({ description: "The main's intercom name or session id." })),
	pane: Type.Optional(Type.String({ description: "A dead agent pane's Herdr id (as the list shows it, e.g. w1:p3)." })),
});
/** The tools the agent calls: what a joined session has (status, call_tower, broadcast, rename, promote), and the tower's boss_open_main. */
export function createTools({ pi, cfg, s, guiDir, me, role, tell }: Kit, { mainDuty, leaveFactory, priorityProof, post, callTower, status, broadcast, towerList, towerSend, answerHead, read, openTower, promote, digest, closeMain, closePane, deadPanes, listen, accept, blockers, link, server, retryTower, towerCall, capFill, pair, waitAsk, cards, bossAsk, topics, forks, rides }: Pick<Reach, "post" | "callTower" | "status" | "broadcast" | "towerList" | "towerSend" | "answerHead" | "read" | "openTower"> & Pick<Membership, "promote"> & { /** The heads of this session's cars that ride or landed, when the sb server takes the sender's own lines of a car slip (carrows.ts). */ rides: () => Promise<ReadonlySet<string> | undefined>; mainDuty: MainDuty; leaveFactory?: (reason: string, to?: string) => Promise<string>; priorityProof?: (ticket: unknown) => string | undefined; digest: Digest; closeMain: CloseMain; /** A tower's close of a dead agent pane and its list (closemain.ts, deadpane.ts). */ closePane: Control["closePane"]; deadPanes: Control["deadPanes"]; /** Registers the control channel: a main that handed over answers its tower's close (closemain.ts). */ listen: () => void; accept?: Delivery['accept']; blockers?: Delivery['blockers']; link: Link; server?: ServerLook; retryTower?: () => Promise<Record<string, unknown>>; towerCall?: boolean; /** The stale reminder's snoozes, and the board line a rename moves (capfill.ts). */ capFill: Pick<CapFill, "snooze" | "refresh">; /** A main's review threads for board_read (bosspair.ts); none in a tower run. */ pair?: Pick<BossPair, "read" | "list">; /** Registers `boss_wait_ask` for a joined session (waitask.ts `mainWaitAsk`); a tower run registers its own (runmode.ts). */ waitAsk?: () => void; /** This session's open wait cards, for board_read (owncards.ts). */ cards?: () => Promise<unknown[]>; /** Draws a `call_tower` boss question in this main's pane (bossask.ts); none in a tower run. */ bossAsk?: Parameters<typeof callTowerTool>[4]; /** A promotion's topic proposal, and the topic a successor inherits (topicmain.ts). */ topics?: Pick<Topics, "propose" | "inherit">; /** The forks a successor takes over (forkmain.ts). */ forks?: { inherit(to: string, ctx?: unknown): Promise<string> } }) {
	const tool = <P extends TSchema>(name: string, description: string, parameters: P, body: (params: Static<P>, signal?: AbortSignal, ctx?: ExtensionContext, id?: string) => Promise<{ text: string; details?: unknown }>) =>
		pi.registerTool({
			name, label: name, description, parameters, ...(name === 'boss_duty' && { exposure: 'deferred' as const }), ...(name === "call_tower" ? { prepareArguments: (args: unknown) => prepareTowerCall(args) as Static<P> } : {}),
			execute: async (id, params, signal, _update, ctx) => {
				const { text, details } = await body(params, signal, ctx, id);
				return { content: [{ type: "text", text }], details };
			},
		});
	const askLead = leadAsk({ pi, cfg, s, guiDir, me }, { duty: mainDuty, read, remote: () => Boolean(s.remoteOrigin || link.remoteScope()) });
	const standingTwinWarning = async (name = pi.getSessionName() || s.ownName) => {
		const folded = foldName(name), id = me();
		const net = folded && !s.remoteOrigin ? await read().catch(() => undefined) : undefined, workspace = net?.ps.find((p) => p.pane_id === s.at.paneId)?.workspace_id;
		const twin = net?.sessions.find((x) => x.id !== id && x.name !== undefined && foldName(x.name) === folded && net.ps.some((p) => p.pane_id === x.herdrLocation?.paneId && p.workspace_id === workspace && p.tokens?.sb_role === "main" && p.tokens.sb_duty === "standing"));
		return twin ? `\nWarning: ${JSON.stringify(twin.name?.trim())} (${twin.id.slice(0, 8)}) is another standing main with this name in your workspace. A link wait that names this session as its owner matches both, so it goes to every standing main instead of to one. If you took over from that session, tell it by intercom to complete the handoff: call boss_duty with duty coordinator, then boss_rename itself. Otherwise, rename one of the sessions.` : "";
	};
	// Share the queue with boss_revive_main so an open and a revive cannot count the caps at once (RVR-F005).
	// Unlike the server, a pi tower knows neither Herdr's recovery window nor the session's waits.
	let shared: ReturnType<typeof opener> | undefined;
	const towerOpener = () => (shared ??= opener({ run: cfg.run, sleep: cfg.sleep, workspaceId: s.at.workspaceId, cwd: process.cwd(), sessions: () => s.c.listSessions(), send: (to, message) => post(to, message, "handoff", "main", true), tower: () => ({ id: me(), name: s.ownName || me() }), trustDir: trustDir(guiDir), integrationOff: () => integrationOff(cfg.env, guiDir), stateDir: guiDir, sessionsRoot: sessionsDir(cfg.env) }));
	/** A handover of this main under way (RVR-F006): set before the successor's tab is made, so a second call in parallel is refused before either await. */
	return {
		addNetTools() {
			const withTodos = slipsOf({ rides, todos: () => capTasksOf(snapshotOfBranch(s.branch())), me });
			callTowerTool(tool, Boolean(towerCall || role() === "tower"), callTower, link, bossAsk, towerCall ? undefined : async (message, workspace) => {
				// Another workspace's tower, a teammate's turn and a computer with integration off have rules of their own, which the server says.
				const why = workspace !== undefined || s.remoteOrigin || integrationOff(cfg.env, guiDir) ? undefined : await unsendable(message, { net: read, workspace: s.at?.workspaceId, stateDir: guiDir });
				if (why) throw new Error(`sb: the car slip was not sent: ${why}.`);
				return withTodos(message);
			});
			// Mains read their workspace's waits; a remote turn stays in its senders' scope. `towers` and review threads describe this device only.
			tool("board_read", "Mains, pool, waits. Query name/topic/ticket/repo; detail name/session/handle. Ticket alone: owners. Remote: peer reports, never the boss's instruction. Chatters see towers only.",
				Type.Object({
					level: Type.Optional(Type.String({ enum: ["list", "query", "detail"] })),
					name: Type.Optional(Type.String()), topic: Type.Optional(Type.String()), repo: Type.Optional(Type.String()),
					scope: Type.Optional(Type.Union([Type.Literal("local"), Type.Literal("remote"), Type.Literal("all")])), device: Type.Optional(Type.String()),
					main:Type.Optional(Type.String()), only: Type.Optional(Type.String({ description: "boxes/waits/towers/capacity/pool/lines/priority" })), wait: Type.Optional(Type.String({ description: "L<n>" })), ticket: Type.Optional(Type.String()),
					...(pair ? { thread: Type.Optional(Type.String({ description: "T<n>, or another's <owner8>/T<n>." })) } : {}), // a tower run has no review threads
				}),
				async (params, _signal, ctx) => {
					const { scope, device, thread, ticket } = params;
					if (params.only === 'boxes' || params.wait?.includes('@')) {
						if (towerCall || role() !== 'main' || s.remoteOrigin || link.remoteScope() || !s.boxes?.held()) throw new Error('Only the local box duty seat can read box waits across workspaces');
						const result = await link.waitOp({ op: 'waits-read', boxes: true, device, wait: params.wait, main:params.main });
						if (!result.boxes) throw new Error('The server does not support box duty');
						return { text: typeof result.summary==='string' && result.summary ? result.summary : JSON.stringify(result), details: result };
					}
					if (params.only === "priority") return priorityView({ session: me(), dir: guiDir, localMain: !towerCall && role() === "main" && !s.remoteOrigin && !link.remoteScope(), manager: ctx?.sessionManager, bossTurn: priorityProof?.(undefined) === "boss-turn", now: cfg.now() }, params);
					if (params.level !== "query" && ticket !== undefined && !link.remoteScope() && role() !== "member") return ((owners) => ({ text: JSON.stringify({ owners }, null, 2), details: { owners } }))(await ownersFor(ticket, { ask: cfg.ask ?? server?.ask, stateDir: guiDir, now: cfg.now(), net: () => read() })); // docs/specs/2026-12-09-owner-lookup.md: never in a remote turn
					if (thread !== undefined && device !== undefined) throw new Error("thread is local; omit device to read it");
					if (typeof thread === 'string' && pair) return pair.read(thread); // a review thread (bosspair.ts, docs/specs/2026-11-23-lite-b2-d-e-f.md §2.3)
					// In a remote turn the towers section is for the senders, so its labels and names are scrubbed.
					const remote = link.remoteScope(), towers = () => status(remote ? { project: remote.project } : undefined);
					if (role() === "member") { const result = device === undefined ? { towers: await towers() } : {}; return { text: JSON.stringify(result, null, 2), details: result }; }
					return boardResult({ dir: join(guiDir, "board"), now: cfg.now(), lines: () => readLines(guiDir, cfg.env, cfg.now), net: await read(), link, scope: scope ?? "all", reader:me(), readerTower:role()==='tower', towerLog:role()==='tower' && params.only==='logbook', workspace: s.at.workspaceId, slotDir: slotOf(cfg.stateDir ?? guiDir, cfg.env).dir, ...(device !== undefined ? { device } : {}), waits: boardWaits(op => link.waitOp(op), remote?.teams), ...(cards && !s.isTower ? { cards } : {}) }, params, { towers, ...(pair && { threads: () => pair.list() }) });
				});
			tool("boss_broadcast", "Send one message to other sessions in scope. all: every Pi on this machine (e.g. a sleep notice). Header is automatic.",
				Type.Object({
					message: Type.String(),
					scope: Type.Optional(Type.Union([Type.Literal("tab"), Type.Literal("workspace"), Type.Literal("towers"), Type.Literal("all")], { description: "Default workspace." })),
					reply: Type.Optional(Type.Boolean({ description: "Default false." })),
				}),
				({ message, scope, reply }) => broadcast(message, scope ?? "workspace", reply ?? false));
			// The sb server's state, its log, and its restart: for the agent that has to debug it. Refused in a remote turn at every level (link/hooks.ts), as link_request is.
			if (server) tool("boss_server", (retryTower ? "retry-tower: main retries its own crash-held tower. " : "") + "status works even if down; logs omit secrets and message text. restart logs caller and reason, once/minute; refused after a boss stop or during a train. Reopen with /boss gui.",
				Type.Object({
					action: retryTower ? Type.Union([Type.Literal("status"), Type.Literal("logs"), Type.Literal("restart"), Type.Literal("retry-tower")]) : Type.Union([Type.Literal("status"), Type.Literal("logs"), Type.Literal("restart")]),
					lines: Type.Optional(Type.Number({ description: "logs: max/default 200; session: id prefix; since: ISO or 15m" })),
					session: Type.Optional(Type.String()), since: Type.Optional(Type.String()),
					reason: Type.Optional(Type.String({ description: "restart: 1 line, 1–200 chars." })),
				}),
				async ({ action, lines, session, since, reason }) => {
					if (action === "retry-tower") {
						if (!retryTower || role() !== "main" || s.isTower || s.remoteOrigin || link.remoteScope()) throw new Error("Only the local main may retry its own tower");
						const done = await retryTower(); return { text: `Retried the tower of ${done.workspace}.`, details: done };
					}
					if (action === "status") {
						const result = await server.status();
						return { text: JSON.stringify(result, null, 2), details: result };
					}
					if (action === "logs") {
						const pick = logPick({ session, since }, cfg.now()), text = (await server.logs(lines ?? 200, pick)).join("\n");
						return { text: text || (pick ? "(no line of the log matches)" : "(the log is empty)"), details: { lines: text ? text.split("\n").length : 0 } };
					}
					const done = await server.restart(reason ?? "", { boss: false });
					return { text: `The sb server ${done.server}: pid ${done.pid}, pi-straw-boss ${done.version}.`, details: done };
				});
			// A call nested in another tool's (codemode) is written to the session file only when its parent ends, so the key pad's file check would never see it open.
			pi.on("tool_call", (e) => (e.toolName === "link_request" && (e as { parentToolCallId?: string }).parentToolCallId ? { block: true, reason: "link_request is called directly, not from another tool" } : undefined));
			// Only where Straw Link is set up and the computer is attended (docs/specs/2026-11-23-lite-main.md §4): elsewhere every call is refused. Decided at the session start (`s.toolSet`): the next start sees a new team.
			if (s.toolSet?.link ?? (link?.inUse() && link.attended())) pi.registerTool({ // a tower run passes no link and registers its own (runmode.ts)
				name: "link_request", label: "link_request", exposure: 'deferred',
				description: LINK_REQUEST_DESCRIPTION,
				parameters: linkRequestParameters(),
				execute: async (toolCallId, params, signal, _update, ctx) => {
					const text = await link.request({ action: params.action, args: Object.fromEntries(Object.entries(params.args ?? {}).filter((e): e is [string, string] => typeof e[1] === "string")), reason: params.reason, toolCallId, asker: s.ownName || pi.getSessionName() || me(), ...(ctx.hasUI ? { ui: ctx.ui } : {}), ...(signal ? { signal } : {}) });
					return { content: [{ type: "text", text }], details: { action: params.action } };
				},
			});
			if (!s.isTower) waitAsk?.();
			// The stale reminder's snooze (docs/specs/2026-11-28-stale-snooze.md); its own tool since the hand-written line went (docs/specs/2026-12-02-todo-pool.md §8, B2). A main's line is its todo list's (capfill.ts).
			if (!s.isTower) tool("boss_snooze", "Main only. Snooze your stale reminder: why, plus for (30m, 2h) or watch (a boss_watch key, till it changes); todo: one. waitsOn needs none.",
				Type.Object({ why: Type.String(), for: Type.Optional(Type.String()), watch: Type.Optional(Type.String()), todo: Type.Optional(Type.Number()) }),
				(input) => capFill.snooze(input, cfg.ask ?? server?.ask));
			// A main names its own tab: pi-auto-tab-name leaves a tab alone once anyone else labelled it.
			if (!s.isTower) tool("boss_rename", "Name this session for your current work (max 40 chars; 16 fit the tab label).",
				Type.Object({ name: Type.String() }),
				async ({ name }) => {
					if (s.isTrain) throw new Error(`A train is named by its code (${s.ownName || pi.getSessionName()}) and keeps it`);
					const phrase = name.replace(/\s+/g, " ").trim();
					if (!phrase) throw new Error("The name is empty");
					if (Array.from(phrase).length > 40) throw new Error(`The name has ${Array.from(phrase).length} characters; keep it a short phrase (at most 16 fit the tab)`);
					// A main's tab takes the name as its label, and a tab labelled as a tower's or a train's is what proves that role after a restore (roles.ts).
					if (isRoleLabel(tabLabel(phrase))) throw new Error("That name is the label of a tower's or a train's tab, which only Straw Boss gives; choose another");
					const was = pi.getSessionName() || s.ownName || me().slice(0, 8);
					const before = s.duty;
					pi.setSessionName(phrase);
					// pi's `session_info_changed` may reach sb's handler inside the call above (load order), which migrates first: the reply tells either way.
					const migrated = role() !== "main" ? undefined : before === undefined && s.duty === "integrator" ? "name" : mainDuty.migrate(phrase);
					capFill.refresh(); // the board's line starts with the name
					const label = tabLabel(phrase);
					const failed = role() !== "main" ? undefined : await cfg.run(["tab", "rename", s.at.tabId, label]).then(() => "", (err: unknown) => String(err)); // "" when relabelled
					const tab = failed === undefined ? "" : failed ? ` The tab kept its label: ${failed}` : ` The tab is now labelled "${label}".`;
					if (s.joined) await digest.note(s.at.workspaceId, `${was} renamed itself "${phrase}" (tab ${failed === "" ? label : s.info.tab})`).catch(() => {});
					const kind = migrated ? ` Your kind is now integrator (migrated by name); boss_duty changes it.` : role() === "main" && INTEG_NAME.test(phrase) && s.duty !== undefined && s.duty !== "integrator" ? ` Your kind stays ${s.duty}; boss_duty integrator if you now run trains.` : "";
					return { text: `This session is now named "${phrase}".${tab}${kind}${role() === "main" && mainDuty.now() === "standing" ? await standingTwinWarning(phrase) : ""}`, details: { name: phrase } };
				});
		},
		// A main's kind (docs/specs/2026-11-09-agent-kinds.md §3). `integrator` is left out while integration is off.
		addDuty() {
			const kinds = COORDINATOR_DUTIES.filter((d) => (d !== "integrator" && d !== "releaser") || mainDuty.integrationOn());
			tool("boss_duty", `Coordinator plans; ${kinds.includes("integrator") ? "integrator runs trains; releaser checks releases; " : ""}standing watches one system or machine indefinitely, not finishing tasks. lead: project. boxes: duty. command: center.`,
				Type.Object({ duty: Type.Optional(Type.String({ enum: kinds })), reason: Type.String(), lead: Type.Optional(Type.Boolean()), boxes: Type.Optional(Type.Boolean()), command: Type.Optional(Type.Boolean()), to: Type.Optional(Type.String()) }),
				async ({ duty, reason, lead, command, boxes, to }, signal, ctx) => {
					if (boxes !== undefined) {
						if (!s.boxes || duty !== 'standing' || command !== undefined || lead !== undefined || to !== undefined) throw new Error('Change boxes with duty standing, separately from other seats');
						const why = mainDuty.check(duty, reason);
						await s.boxes.change(boxes, why, signal, ctx, () => Boolean(s.remoteOrigin || link.remoteScope()), () => mainDuty.change('standing', why));
						return { text: `You ${boxes ? 'hold' : 'do not hold'} the box duty seat.`, details: { duty, boxes } };
					}
					if (command !== undefined) {
						if (!s.command || lead !== undefined || to !== undefined || (duty !== undefined && duty !== mainDuty.now())) throw new Error("Change the command center separately from duty or lead");
						const why = mainDuty.check(mainDuty.now(), reason);
						await s.command.change(command, why, signal, ctx, () => Boolean(s.remoteOrigin || link.remoteScope()), read);
						return { text: `You ${command ? "hold" : "do not hold"} the command center. Your kind stays ${mainDuty.now()}.`, details: { duty: mainDuty.now(), command } };
					}
					if (!duty) throw new Error("Name duty or command");
					const why = mainDuty.check(duty, reason, lead);
					if (lead && !s.lead) await askLead(why, signal, ctx);
					const exit = s.lead && (lead === false || duty !== "standing") ? await leaveFactory?.(why, to?.trim()) : undefined;
					const { from, already } = mainDuty.change(duty, reason, lead), seat = s.lead ? ` You hold the lead seat of project ${s.lead}.` : lead === false ? " You hold no lead seat." : "";
					if (already) return { text: `Your kind is already ${duty}${seat && `.${seat}`}${duty === "standing" ? await standingTwinWarning() : ""}`, details: { duty } };
					return { text: `Your kind is now ${duty} (was ${from ?? "none"}).${seat}${exit ? ` ${exit}` : ""}${duty === "standing" ? await standingTwinWarning() : ""}`, details: { duty, from: from ?? null } };
				});
		},
		// A main's own session rotation (docs/specs/2026-11-23-tower-revive.md §8): it opens its successor itself, with the handoff file as the new pi's first prompt; no /new, no boss.
		async handover({ handoff, reason }:{handoff?:string;reason:string}, ctx?:ExtensionContext, switchModel?:string,checkSwitch?:()=>void,retained?:{loop:boolean;monitor:boolean}) {
					if (s.remoteOrigin || link.remoteScope()) throw new Error("A teammate's turn cannot open a successor of this main");
					if (s.isTower || role() === "tower") throw new Error("A tower hands over by itself (the server adopts its service); boss_handover is a main's");
					if (role() === "train") throw new Error("A train does not rotate: it ends with its milestone report");
					if (role() !== "main") throw new Error("Only a tab's main agent hands over; a chatter has no role to pass on");
					// RVR-F002: the device's revoke and signed stop reach the mains its route rows name, by session id; a successor has none, so it would act on the peer's work outside them (D4 refuses a revive for the same reason).
					if (s.openedBy?.startsWith("link:")&&s.openedBy!==`link:${link.reportTo?.()}`) throw new Error(`A main opened for a teammate's device (${s.openedBy.slice(0, 40)}) does not hand over: its successor would run outside the device's revoke and signed stop. Finish or report what you can; the device asks again`);
					const why = reason.replace(/\s+/g, " ").trim();
					if (!why || why.length > 200) throw new Error("reason is required: one line of 1 to 200 characters");
					const advice = (snapshot: unknown) => ticketHandoff(pi, handoverSnapshot(snapshot).data?.tasks);
					if (handoff === undefined) return { text: `Ready to hand over; nothing is open yet.${advice(snapshotOfBranch(s.branch()))} Write the handoff: the final decisions, limits and authorizations (quoted), and one next step that names its todo. What is open stands in the todos, which go with it by themselves. Then call boss_handover with its path and reason.`, details: { prepared: true } };
					const cwd = process.cwd(), path = isAbsolute(handoff) ? handoff : resolve(cwd, handoff);
					let regular = false;
					try { regular = lstatSync(path).isFile(); } catch { /* missing */ }
					if (!regular) throw new Error(`The handoff file ${path} does not exist (or is no regular file): write it first`);
					if (s.handing) throw new Error("A handover of this main is under way: one at a time. Wait for its result.");
					s.handing = true;
					try {
						const held = s.saved.successor;
						if (held) {
							const net = await read().catch(() => undefined);
							if (!net) throw new Error(`Herdr cannot say whether your successor in pane ${held.pane} (tab ${held.tab}) is still live, so no second one opens now; try again shortly.`);
							if (net.ps.some((p) => p.pane_id === held.pane && p.agent)) throw new Error(`Your successor in pane ${held.pane} (tab ${held.tab}) is still live: one at a time. Tell it by intercom, or wait until it took over.`);
						}
						const name = pi.getSessionName() || s.ownName || me().slice(0, 8);
						let reminder = "", manual = manualWaits(undefined), todos: ReturnType<typeof writeHandoverTodos>;
						const pending = s.saved.pendingTransfer;
						if (pending) { todos = pending.todos; manual.through = pending.through; }
						else try {
							const snapshot = snapshotOfBranch(s.branch());
							manual = manualWaits(snapshot);
							reminder = advice(snapshot);
							todos = writeHandoverTodos(path, snapshot);
						} catch (error) { todos = { written: false, path: null, count: 0, reason: String(error) }; }
						const next = await deliverHandoff({ pi, s, guiDir, me, cfg }, {
							listen, accept, blockers, send: (to, message) => post(to, message, 'handoff', 'main', true), inherit: next => void topics?.inherit(next,switchModel),
						}, { switchModel,checkSwitch,retained, from: { id: ctx?.sessionManager?.getSessionId?.() ?? me(), name }, handoff: path, todos, ...manual, ...(todos.written ? { todosPath: todos.path } : {}), ...(s.file ? { fromFile: s.file } : {}), carry: owesList(todos), reason: why, ...(s.duty ? { duty: s.duty } : {}), ...(s.lead ? { lead: s.lead } : {}), ...(s.openedBy ? { openedBy: s.openedBy } : {}), ...(bossWrote(s) && { bossWrote: true as const }) });
						s.command?.pass(next.main);
						s.boxes?.pass(next.main);
						let unled = "";
						const seat = s.lead;
						try { mainDuty.passLead(next.main); } catch (error) { // the handover is committed: the rest of it goes on
							unled = ` The lead seat of project ${seat} did not pass (${(error as Error).message}): once you gave it up, your successor takes it with boss_duty standing and lead: true, and the boss is asked.`;
							tell(unled.trim(), "warning");
						}
						const forked = (await forks?.inherit(next.main, ctx)) || ""; // the handoff was delivered: the forks change owner at the handover's commit point, never before (fork-review-F008)
						noteLedger(guiDir, { kind: "handover", id: next.main, session: me(), workspace: s.at.workspaceId }, cfg.now(), (text) => tell(text, "warning")); // the ledger's `handover` (server/ledger.ts): the successor's id
						const told = await openTower(undefined, false).then((tower) => post(tower.id, handedNotice(name, me(), next), "call_tower", "tower", false, undefined, "milestone", { handedTo: next.main })).then((r) => r.status === "sent", () => false);
						const closer = told ? "your workspace's tower was told too" : "no tower of this workspace took the notice";
						return { text: `Opened your successor in tab ${next.tab} (session ${next.main}) and handed it ${path}. ${todos.written ? `Wrote ${todos.count} tasks to ${todos.path}.` : `No todos file written (0 tasks exported): ${todos.reason}.`} When it tells you it took over, give up your role as your rule says: boss_duty coordinator (if you are standing, integrator or releaser), boss_rename to "old ${name} (handed over to ${next.main.slice(0, 8)})", leave transferred monitors and loops alone, and end your turn. Its takeover reaches sb too: sb then closes this session and its pane once nothing of yours runs (no subagent, monitor, loop, watch, dialog, or queued message), under auto mode too, and sends a subagent result that reaches you meanwhile to your successor itself; do not ask the boss to close you (${closer}).${unled}${forked && ` ${forked}`}${reminder}`, details: { ...next, towerTold: told, todos } };
					} finally {
						s.handing = false;
					}
		},
		addHandover() {
			tool("boss_handover", "Main rotation, outside teammate turns: call with reason alone before writing the handoff. Then give its path to open your successor under your name and kind. On takeover relinquish your role.",
				Type.Object({
					handoff: Type.Optional(Type.String({ description: "Existing handoff path (absolute or cwd-relative)." })),
					reason: Type.String({ description: "One line of at most 200 characters." }),
				}), (params,_signal,ctx)=>this.handover(params,ctx));
		},
		addPromote() {
			tool("boss_promote", "Become this tab's main agent when your work grows (several steps, workers, more than one app); refused when the tab has one. topic: your proposed topic; the tower records it.", Type.Object({ topic: Type.Optional(topicParameter()) }), async ({ topic }, _signal, ctx) => {
				const { promoted, text } = await promote(false);
				if (!promoted) throw new Error(text);
				const proposed = topic ? topics?.propose(topic, (ctx as { cwd?: string } | undefined)?.cwd) : undefined;
				return { text: proposed ? `${text} Proposed topic «${proposed.name}»: the tower records it when it routes you work.` : text, details: { role: role(), ...(proposed ? { topic: proposed } : {}) } };
			});
		},
		// Tower only. The tower runs no commands: this is its one way to start work, in a new tab of its own workspace.
		addOpenMain() {
			const open = towerOpener();
			tool("boss_open_main", "Open a new main for an unowned request in a new tab here. Optional model: exact authenticated provider/model-id, without role. Pass a fork's model and thinking unchanged. Does not ask the boss and does not take focus. Opens at most one main per request; when it fails, tell the sender. The work is the main's then: it reports to nobody (a `result: wanted` line in the request asks for the result) and closes itself when it wraps. With duty standing it tells the sender once and is closed only by the boss: do not close it.",
				Type.Object({
					model: Type.Optional(Type.String()), thinking: arg("Fixed level with model only."),
					request: Type.Optional(Type.String({ description: "The sender's request exactly as it reached you, with every boss decision it quotes kept verbatim. Not needed with forward or pool." })),
					forward: Type.Optional(Type.String({ description: "Tower run: the [event id: <id>] of a work event (as tower_reply forward). The code posts its text as a pool item and the new main takes it first; request is then not needed." })),
					sender: Type.String({ description: "The intercom name or session id of the session that made the request. For a request from a teammate's device (an ally run): the message header's id= value as it stands (it reads link:<device id>)." }),
					label: Type.Optional(Type.String({ description: "A short label for the new tab. A train's tab is named by its code, an integrator's by its project, whatever label is given." })),
					role: Type.Optional(Type.Union([Type.Literal("train"), Type.Literal("integrator")], { description: "\"train\": open a train on an integrator's manifest (the request, verbatim: it must carry project: and code:) in a tab of its own. A train counts against the project's maxTrains, not against the two mains, and has no per-sender limit. \"integrator\" (a run of the sb server only): a car slip goes to its project's one integrator. Give the slip as it came as the request and the session that sent it as the sender; the code finds the call_tower (why=shared) it came in among the messages this run took, reads the project from the checkout's apps.json, finds the project's integrator or opens it as this tower's own main (kind integrator, outside the two mains and the sender's one), and forwards the slip as its sender wrote it, stamped with that sender; where the project already runs integrators of its own it opens nothing and answers with their names and the event id to forward with (tower_reply, forward). Omit it for a main." })),
					project: Type.Optional(Type.String({ description: "Local tower run dispatch: absolute Git checkout root (~/ allowed). Use it to choose among topic repos. It must match a route or existing item. The result reports cwd. With role \"integrator\": project name checked against apps.json integration.project or the repository name." })),
					duty: Type.Optional(Type.Union([Type.Literal("coordinator"), Type.Literal("standing")], { description: "The new main's kind: \"standing\" for a request to mind one system or machine with no end; default coordinator. Not with a role: an integrator is of kind integrator, a train is a train." })),
					topic: Type.Optional(Type.Object(topicParameter().properties, { description: "A main's topic, which you record and sb holds it to: name, one-line scope, repos (paths or repo names). Default: the label and the folder it opens in." })),
					fork: Type.Optional(Type.String({ description: "For an sb fork request (why=fork): its fork id. The main opens under that session id in the forking main's folder and imports the todos it moved; sender is that main, topic defaults to its proposal and must cover the todos." })),
					pool: Type.Optional(Type.String({ description: "For a pool_waits or a dispatch_returned notice: the pool item id. The new main opens in the item's project under a session id the item is claimed for, and imports it first." })),
					adopt: Type.Optional(Type.String({ description: "For a main_closed notice: the closed main's session id. The new main opens in that main's folder with its topic (unless topic is given), copies its todos first, and is offered its stopped subagent runs; sender is that main's session id, request the notice verbatim. Refused once the work was reopened or adopted, or after 24 h." })),
				}),
				async (input, signal, ctx) => {
					if (input.pool !== undefined && (s.remoteOrigin || link.remoteScope())) throw new Error("A teammate's turn takes no pool action here: this computer's pool is its own"); // review R2-F008
					if (input.request === undefined || input.forward !== undefined) throw new Error("A pi tower opens with request (and pool for a pool item); forward works in a tower run of the sb server");
					if (input.role === INTEGRATOR || input.project !== undefined) throw new Error(input.role === INTEGRATOR ? "role integrator works in a tower run of the sb server (the server holds the call_tower messages a slip came in, and forwards it)" : "project selects a checkout only in a local tower run of the sb server");
					const { launch, warning } = await prepareMain(ctx, input, s.info.workspace ?? s.at.workspaceId, () => residentFacts(input, guiDir, s.at.workspaceId, read), signal);
					const { kept: _kept, modelLine, ...opened } = await open({ ...input, ...launch, request: input.request }); // what a train went on stays in the opener (its ledger)
					const text = opened.train
						? opened.repeated ? `A train was already opened for this request (tab ${opened.tab}); nothing new opened.` : `Opened tab ${opened.tab} with ${trainLabel(opened.train.code)} (session ${opened.main}) and handed it the manifest. It reports to you; close it with boss_close_main after its milestone report.`
						: opened.repeated ? `A main was already opened for this request (tab ${opened.tab}); nothing new opened.` : input.duty === "standing" ? `Opened tab ${opened.tab} with a standing main (session ${opened.main}) and handed it the request. It tells ${opened.sender} once and sends no done report; do not close it, only the boss does.` : `Opened tab ${opened.tab} with a main agent (session ${opened.main}) and handed it the request. The work is its own now: no report comes, and it closes itself when it wraps.`;
					return { text: text + (opened.cwd ? `\ncwd: ${opened.cwd}` : "") + (modelLine ? `\n${modelLine}` : "") + warning, details: opened };
				});
		},
		// Tower only (and a local tower run, through the server): bring a dead main of this workspace back as itself.
		addReviveMain() {
			const open = towerOpener();
			tool("boss_revive_main", REVIVE_DESCRIPTION, reviveParameters(), async ({ action, session, reason, quote }) => {
				if ((action ?? "list") === "list") {
					const rows = (await gatherDead({ stateDir: guiDir, run: cfg.run, now: cfg.now(), sessions: () => s.c.listSessions(), root: sessionsDir(cfg.env), workspace: s.at.workspaceId, allNotes: true })).filter((r) => r.verdict.state !== "closed" && r.verdict.state !== "parked"), fold = foldLine(awayOf(guiDir, cfg.now(), undefined, s.at.workspaceId), cfg.now());
					return { text: [rows.length ? rows.map((r) => `- ${rowLine(r, cfg.now())}`).join("\n") : "No main or train of this workspace has a role record.", ...closedOutLines(guiDir, s.at.workspaceId, cfg.now()), ...(fold ? [`${fold} (board_read only:"waits")`] : [])].join("\n"), details: rows.map((r) => ({ session: r.session, name: r.name ?? null, state: r.verdict.state, reason: r.verdict.reason })) };
				}
				if (!session || !reason) throw new Error("revive needs session and reason");
				if (quote !== undefined && (link.remoteScope() || !s.command)) throw new Error("A teammate's turn has no words of the boss to quote");
				const by = `tower ${s.ownName || me()}`, said = quote === undefined ? undefined : s.command!.quote(quote), words = said && hisWords(by, said, quote!, by, reason);
				try {
					const waking = s.remoteOrigin ? undefined : wakeByTower(guiDir, session, reason, { by, workspace: s.at.workspaceId, words, said: said?.at }, cfg.now(), () => gatherDead({ stateDir: guiDir, run: cfg.run, now: cfg.now(), sessions: () => s.c.listSessions(), root: sessionsDir(cfg.env), workspace: s.at.workspaceId, allNotes: true }));
					const woke = waking && await waking; // no wait before the revive's queue when nothing put away is named (RVR-F005)
					if (woke && words) void (cfg.ask ?? server?.ask)?.({ cmd: "sweep-parked" }, { start: "never" }).catch(() => {}); // his words are his press: look now
					if (woke) return { text: woke.text, details: woke };
					const done = await open.revive({ session, reason, ...(s.remoteOrigin ? { origin: s.remoteOrigin } : {}) });
					return { text: revivedText(done), details: done };
				} catch (error) {
					throw error instanceof ReviveRefused ? new Error(`Not revived: ${error.message}`) : error;
				}
			});
		},
		// Tower only. Towers talk to each other with these: who is out there, and one message to one tower or all. Closing is for the mains a tower opened itself.
		addTowerComms() {
			tool("tower_list", "List every workspace's tower: its workspace, whether it is the head tower or you, who a message for it reaches (its tower; in a workspace without one, its mains, else its chatters), that session's state (idle or working), and what its tabs are working on (each tab's main, with its kind, and chatters by the names they gave themselves). When Straw Link is set up, `remote` lists the towers of teammates' computers from their last presence: device label and id, whether it is online, the workspace and tower state, and its tabs. Send to one with tower_send and its device.", Type.Object({}), async () => {
				// In a remote turn the list is scoped like board_read: the senders' teams, and the workspaces inside the project they bind.
				const scope = link.remoteScope();
				const local = await towerList(scope ? { project: scope.project } : undefined);
				// Senders of several teams get no ally rows, the same rule as for the local part.
				const remote = scope && scope.teams.length > 1 ? [] : await link.remote(scope?.teams);
				if (!remote) return local;
				const result = { ...(local.details as object), remote };
				return { text: JSON.stringify(result, null, 2), details: result };
			});
			tool("tower_send", "Send one message to another tower (workspace id or exact label), or to every other tower when workspace is omitted. A workspace without a tower is reached through its mains, else its chatters, and the result says so. The message goes out under a header the code writes (your name, role, and workspace, every recipient, whether you expect a reply): do not send again to a tower the header of a message you got already names as a recipient. With device (a short id, an id, or a label from tower_list's remote list) the message goes over Straw Link to the tower of that teammate's computer instead: workspace then names one of its workspaces, or is omitted for the one bound to your project; an ambiguous device is an error that lists the candidates.", towerSendParameters(),
				({ message, workspace, device, reply, for: forMain, inReplyTo, head, forward, basis, waitsOn, standing }) => {
					if (forward !== undefined) throw new Error("forward works in a tower run of the sb server (the server holds the call_tower events a slip came in)");
					if (waitsOn !== undefined || standing !== undefined) throw new Error("waitsOn and standing work in a run of the sb server (the server holds the call_tower event and the asks)");
					if (basis !== undefined) throw new Error("basis works in a tower run of the sb server (the server checks it against the run's memory and the boss events); a main has no basis to give, so leave it out");
					if (head === true) {
						if (!inReplyTo) throw new Error("head needs inReplyTo, the ask id of the head tower's message you answer");
						return answerHead(message, inReplyTo).then((r) => ({ text: r.status === "sent" ? "Sent to the head tower." : `The head tower did not take it: ${r.status} ${r.detail ?? ""}`.trim(), details: { status: r.status } }));
					}
					if (forMain !== undefined || inReplyTo !== undefined) throw new Error("for and inReplyTo work in a tower run of the sb server (the run tools ask the server)");
					return device === undefined ? towerSend(message, workspace, reply ?? false) : link.send({ device, text: message, reply: reply ?? false, ...(workspace !== undefined ? { workspace } : {}) });
				});
			tool("tower_topic", TOWER_TOPIC_DESCRIPTION,
				Type.Object({ main: Type.String({ description: "A main of your workspace: name or session id." }), ...topicParameter().properties, repos: Type.Optional(Type.Array(Type.String(), { description: "Full list of repository names or absolute paths; use an absolute path for an app folder." })), removeRepos: Type.Optional(Type.Array(Type.String(), { description: "Old entries intentionally omitted from repos, verbatim or as displayed when unambiguous." })), why: Type.String({ description: "One line: why, e.g. the route it came with." }) }),
				async (args) => towerTopic({ dir: topicsDir(guiDir), net: await read(), workspace: s.at.workspaceId, tower: me(), now: cfg.now() }, args));
			tool("tower_line", TOWER_LINE_DESCRIPTION,
				Type.Object({
					line: Type.String(), op: Type.Union(OPS.map((op) => Type.Literal(op))), entry: Type.Optional(Type.String({ description: "An entry's id." })), before: Type.Optional(Type.String()), entries: Type.Optional(Type.Array(Type.String())),
					why: Type.Optional(Type.String()), until: Type.Optional(Type.String({ description: "pause: 45m or 08:00. Without it you are asked again every 30 minutes; name in why what ends it." })), width: Type.Optional(Type.Number({ description: "Turns at once." })), cap: Type.Optional(Type.String({ description: "Such as 45m, from the turn's start." })),
				}),
				(args) => towerLine({ open: (line) => lineOf(guiDir, line, cfg.env, cfg.now), names: () => lineNames(guiDir), now: cfg.now, workspace: s.at.workspaceId }, args));
			tool("boss_close_main", CLOSE_DESCRIPTION, closeParameters(),
				async ({ main, pane }) => {
					if (main !== undefined && pane !== undefined) throw new Error("Give main or pane, not both");
					// CLR-F002: a teammate's turn gets an ally run's scope (server/runtools.ts): a main opened for its senders' device, no dead pane, no list.
					const remote = link.remoteScope(), devices = remote || s.remoteOrigin ? (remote?.devices ?? (s.remoteOrigin ? [s.remoteOrigin.replace(/^remote:/, "")] : [])) : undefined, net = devices && (await read());
					if (devices) main = remoteCloseTarget(net!, { ...(main !== undefined ? { main } : {}), ...(pane !== undefined ? { pane } : {}) }, devices);
					if (pane !== undefined) return closePane(pane).then((closed) => ({ text: closed.text, details: closed }));
					if (main === undefined) return deadList(await deadPanes());
					const closed = (refuseStanding(net || (await read()), main, devices ? undefined : guiDir), await closeMain(main));
					return { text: closed.text, details: closed };
				});
		},
	};
}
export type Tools = ReturnType<typeof createTools>;

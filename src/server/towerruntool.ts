import { addEntry } from "./logbook.ts";
import { closedOutLines } from "../closeout.ts";
import type { Live } from "./towertypes.ts";
import { phrase } from "./phrase.ts";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Control } from "../closemain.ts";
import { panes, workspaces } from "../herdr.ts";
import type { WorkspaceOperations } from "../terminal/operations.ts";
import { fieldsOf } from "../header.ts";
import { nameOf } from "../reach.ts";
import { isSessionRole } from "../trainrole.ts";
import { asked, checkSupersedes, endTry, isAct, noteToolCall, openAsk, parkAsk } from "./headasks.ts";
import { basisOf } from "./autotower.ts";
import { UNATTENDED } from "./autoops.ts";
import { autoAnswer, headHost, headTool, type HeadPort } from "./headtools.ts";
import { workspaceOpen } from "./headopen.ts";
import { runApprover } from "./runapprove.ts";
import { addRoute, answeredAsks, dropAsk, type Peer, openedFor, routedAsk } from "./allyroute.ts";
import { gatherDead, idOfName, noteMissed, sessionsDir } from "../revive.ts";
import { movingNow } from "../dead.ts";
import { readRecords, wakeParked } from '../roles.ts';
import { KEPT_FOR_HIM, putAway, standing } from '../waitparking.ts';
import type { LinkWaits } from "./linkwaits.ts";
import { kindOfPane } from "./unitstop.ts";
import { addExpect } from "./towerrunstore.ts";
import { towerId } from "./record.ts";
import { runTool } from "./runtools.ts";
import { LEDGER_KEY } from "./ledgersweep.ts";
import { runEvents } from "./runevents.ts";
import { localeOf } from "../locale.ts";
import { type Entry, memoryTool, readMemory } from "./towermemory.ts";
import { appendQuiet, readQueue } from "./towerstore.ts";
import type { TowersCore } from "./towercore.ts";
import { runOwner } from "../work/piece.ts";
import { passWork, senderOf } from "../work/store.ts";

const retryMove = "Not delivered: this main is moving. Please try again in a minute.";

export function createTowerRunTool(core: TowersCore, answeredWait: (ws: string, event: string) => boolean, terminal?: WorkspaceOperations) {
	const { now, slot, error, log, run, services, headless, headLive } = core;
	const answered = answeredAsks(now); // run id → asks it answered: kept out of a route, as the Mac closes an answered ask
	/** The tools a run calls, done as the workspace's tower identity (runtools.ts). A failure that comes after the run has gone is told to the next run as a notice. */
	const runToolFor = async (request: Record<string, unknown>) => {
		const who = core.hub.runs.runOf(request.token);
		if (!who) throw new Error("unknown_token");
		const name = typeof request.tool === "string" ? request.tool : "", args = (typeof request.args === "object" && request.args !== null ? request.args : {}) as Record<string, unknown>;
		if (name === "ledger_sweep") {
			const key = who.kind === "head" ? core.hub.runs.headNotice(request.token, request.turn, LEDGER_KEY) : undefined;
			if (!key || !core.o.server?.ledgerSweep || Object.keys(args).length) throw new Error("ledger_sweep requires the scheduled head notice and takes no arguments");
			const details = await core.o.server.ledgerSweep(key);
			return { text: JSON.stringify(details), details };
		}
		const l = core.hub.need(who.workspace, who.kind === "head"), ws = who.workspace;
		// What an ally run waits on or opens is its device's: the routes (allyroute.ts) send those sessions' answers to the device's next ally run, never to a local run, and its opened mains have a ledger of their own.
		const peer: Peer | undefined = who.kind === "ally" && who.device && who.team ? { device: who.device, label: who.deviceLabel ?? who.device.slice(0, 6), short: who.deviceShort ?? who.device.slice(0, 6), team: who.team, teamName: who.teamName ?? who.team.slice(0, 6) } : undefined;
		const route = (to: string, name: string, kind: "expect" | "opened", ask?: string, live?: ReadonlySet<string>, panes?: ReadonlySet<string>, pane?: string) => { try { addRoute(slot, ws, { ...peer!, to, name, kind, at: now(), ...(ask ? { ask } : {}), ...(pane ? { pane } : {}), ...(kind === "opened" && who.level ? { level: who.level } : {}) }, now(), live, panes); } catch (cause) { error("ally-route", (cause as Error).message); } };
		const ev = runEvents({ slot, ws, who, label: l.record.label, read: () => l.reach!.read(), ally: () => core.hub.runs.takenIds(who.id) }), { mainOf } = ev;
		// What an ally run gives a session is that session's work from then on, also of a main it had opened before; written while the run's own piece is open (work/store.ts).
		const gave = (to: string) => { if (peer) passWork(slot.stateDir, { from: runOwner(ws, who.id), to, now: now(), join: true }); };
		const host = {
			gave, work: () => (peer ? senderOf(slot.stateDir, runOwner(ws, who.id)) : undefined),
			reach: l.reach!, open: peer ? async (request: Parameters<NonNullable<Live["open"]>>[0]) => { const opened = await l.openAlly!({ ...request, serves: runOwner(ws, who.id) }); gave(opened.main); const net = await l.reach!.read().catch(() => undefined), live = net && new Set(net.sessions.map((x) => x.id)), panes = net && new Set(net.ps.map((p) => p.pane_id)); route(opened.main, "opened main", "opened", routedAsk(answered, who.id, who.asks ?? []), live, panes, opened.pane); return opened; } : (request: Parameters<NonNullable<Live["open"]>>[0]) => l.open!({ ...request, localRun: who.id }), closeMain: (l.control ? async (query: string) => core.hub.forgetClosed(ws, await l.control!.closeMain(query)) : undefined) as unknown as Control["closeMain"], now, boardDir: join(slot.stateDir, "board"), slotDir: slot.dir, label: l.record.label, ...(l.control && !peer ? { closePane: (pane: string) => l.control!.closePane(pane), deadPanes: () => l.control!.deadPanes() } : {}), stateDir: slot.stateDir, // a local run's dead panes (deadpane.ts); an ally run is refused them (runtools.ts)
			link: async (body: Record<string, unknown>) => ((await core.o.link?.(body, l.record.id, true)) ?? { ok: false, code: "no_holder", error: "The link holder is not running in the sb server" }) as { ok: boolean; error?: string },
			server: core.o.server ?? { status: () => ({}), logs: () => [], restart: () => Promise.reject(new Error("The server cannot restart itself here")) },
			expect: (to: string, name: string, text: string) => { if (peer) return route(to, phrase(name, 40), "expect"); try { addExpect(slot, ws, { to, name, at: now(), first: phrase(text, 80) }, now()); } catch (cause) { error("expects", (cause as Error).message); } },
			who, identity: l.record.id, requests: l.requests, startedAt: core.o.startedAt,
			// A headless run's approvals are the server's own dialogs (`runApprove`), bound to the run and the call; a run in a pane has the hub's, relayed by the bridge on its pane.
			allow: (q: { toolCallId: string; tool: string; args: unknown }) => (!core.o.allows ? Promise.resolve({ ok: false as const, reason: "this server holds no Allows" }) : who.headless ? Promise.resolve(core.o.allows.takeRun({ run: who.id, ...q })) : core.o.allows.take({ pane: who.pane, ...q, sessions: () => l.client!.listSessions() })),
			allowRequest: (q: { toolCallId: string; lines: string[] }) => (!core.o.allows ? Promise.resolve({ ok: false as const, reason: "this server holds no Allows" }) : who.headless ? Promise.resolve(core.o.allows.takeRunRequest({ run: who.id, ...q })) : core.o.allows.takeRequest({ pane: who.pane, ...q, sessions: () => l.client!.listSessions() })),
			asks: core.o.asks ?? { open: () => { throw new Error("this server keeps no asks"); } },
			// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4): the run's work events, another tower's expect (a hand-over's requester), the checkout, a workspace's tower identity, and the requester's noWake line.
			workEvent: ev.workEvent, expectFor: (tower: string, main: string) => { const o = [...services.values()].find((x) => x.record.id === tower); if (o) try { addExpect(slot, o.record.workspace, { to: main, name: main.slice(0, 8), at: now(), first: "dispatched work" }, now()); } catch (cause) { error("expects", (cause as Error).message); } },
			checkout: async () => (await workspaces(run)).find((w) => w.workspace_id === ws)?.worktree?.checkout_path ?? l.record.cwd, towerIdOf: (workspace: string) => towerId(slot, workspace),
			book: (e: { kind: "route" | "dispatch"; from: { id: string; name: string }; to: { id: string; name: string }; route: string; text: string }) => { try { addEntry(slot.dir, { kind: e.kind, workspace: ws, label: l.record.label, at: now(), from: e.from, to: e.to, route: e.route, text: e.text }, now()); } catch (cause) { error("logbook", (cause as Error).message); } },
			log: (event: string, facts: Record<string, string | number | boolean>) => log.line(event, facts),
			note: (to: string, text: string) => l.reach!.post(to, text, "tower_reply", "session", false, undefined, undefined, {}, false, false, true),
			forwardEvent: ev.forwardEvent, waitEvents: ev.waitEvents, allyMessages: () => core.hub.runs.allyMessages(request.token), askedIn: (ask: string) => core.hub.runs.askedIn(request.token, ask), ...(core.o.waits ? { waits: core.o.waits } : {}),
			took: ev.took, copiesOf: ev.copiesOf, headEvents: ev.headEvents, deliveryOf: (ids: readonly string[], send: string) => core.hub.runs.deliveryOf(who.id, ids, send),
			// A reply that settles a blocked call_tower this run took, while auto mode is on, is listed for the return list with the basis it names (autotower.ts `basisOf`) or `none`.
			decided: (to: string, gist: string, basis: unknown) => {
				if (!core.o.auto?.view().on) return;
				const blocked = readQueue(slot, ws).some((e) => e.taken?.run === who.id && e.kind === "intercom" && e.from?.id === to && ((f) => f?.kind === "call_tower" && f.why === "blocked")(fieldsOf(e.text)));
				if (blocked) core.o.auto.decided({ run: who.id.slice(0, 8), to, gist, basis: basisOf(basis, readMemory(slot, ws, now()).memory, core.hub.runs.bossEvents(request.token)) });
			},
			// The `call_tower` messages (why=shared) this run took, as the door of an integrator's open reads them (runtools.ts): a local run's queue events, and for an ally run what the sessions its device's runs opened or wrote to
			// said to the tower. The sender is the broker's, the text the sender's own; an ally answer has no event id, so its forward is named by a digest of the answer's id.
			slipEvents: () => {
				const shared = (text: string) => ((f) => f?.kind === "call_tower" && f.why === "shared")(fieldsOf(text));
				if (peer) return core.hub.runs.allyAnswers(request.token).filter((x) => shared(x.text)).map((x) => ({ fwd: createHash("sha256").update(x.id).digest("hex").slice(0, 16), from: x.from, text: x.text }));
				return readQueue(slot, ws).flatMap((e) => (e.taken?.run === who.id && e.kind === "intercom" && e.from && shared(e.text) ? [{ fwd: e.id, from: e.from, text: e.text, ...(e.dlv ? { dlv: e.dlv } : {}) }] : []));
			},
			// An integrator is the tower's own main whichever run's slip opened it: one opener (and so one queue) for both kinds of run, and no ally route, so its reports reach the local runs.
			...(l.open ? { openIntegrator: l.open } : {}),
			noteForward: (f: { fwd: string; from: string; to: string[]; text: string }) => { try { core.o.cars?.noteForward(f); } catch (cause) { error("cars", (cause as Error).message); } },
			headAsked: (id: string) => asked(slot, now(), ws, id), openedFor: (session: string) => openedFor(slot, ws, session, now()),
			openedAnywhere: (session: string) => [ws, ...[...services.values()].map((x) => x.record.workspace)].map((w) => openedFor(slot, w, session, now())).find((d) => d !== undefined),
			...(who.team && core.o.ally?.project(who.team) ? { project: core.o.ally.project(who.team)!, shareTickets: core.o.ally.sharesStatus?.(who.team) === true } : {}),
			isTower: async (query: string) => {
				// A tower identity of this server by its id or name, whether or not the broker lists it just now; or any session whose pane is a tower's (a resident tower of the previous build).
				if ([...services.values()].some((x) => x.record.id === query || x.record.name === query)) return true;
				const net = await l.reach!.read(), named = net.sessions.filter((x) => x.id === query || x.name === query);
				return named.some((x) => /^sb-tower-/.test(x.id) || net.ps.find((p) => p.pane_id === x.herdrLocation?.paneId)?.tokens?.sb_role === "tower");
			},
			memory: (margs: Record<string, unknown>) => memoryTool({
				slot, workspace: ws, run: who.id, now, log, bossEvents: () => core.hub.runs.bossEvents(request.token), intercomEvents: () => core.hub.runs.intercomEvents(request.token), locale: () => localeOf(core.o.env, slot.stateDir), ...(core.o.auto ? { auto: { on: () => core.o.auto!.view().on, told: (e: Entry) => core.hub.tellParked(ws, e) } } : {}),
				// The session with this id in the net now: never found by name, since a subagent shows on intercom as `subagent-chat-<id>` (todo #49).
				raiser: async (id: string) => {
					const net = await l.reach!.read(), x = net.sessions.find((s) => s.id === id);
					if (!x) return undefined;
					const pane = net.ps.find((p) => p.pane_id === x.herdrLocation?.paneId), token = pane?.tokens?.sb_role;
					return { id, name: phrase(nameOf(x), 40), role: token === "main" || token === "member" || token === "tower" ? token : "session", ...(x.herdrLocation?.workspace?.label ? { workspace: phrase(x.herdrLocation.workspace.label, 40) } : {}), ...(x.herdrLocation?.tab?.label ? { tab: phrase(x.herdrLocation.tab.label, 40) } : {}), ...((k) => (k ? { kind: k } : {}))(kindOfPane(pane?.tokens)) };
				},
				// The boss's delegate (D14) takes a local run's cards first; the head's are the boss's own tower's.
				...(core.o.waits && who.kind === "local" ? { delegate: (c: Omit<Parameters<LinkWaits["delegateCard"]>[1], "run">) => core.o.waits!.delegateCard(ws, { run: who.id, ...c }) } : {}),
				session: async (query: string) => {
					const net = await l.reach!.read(), named = net.sessions.filter((x) => x.id === query || nameOf(x) === query);
					if (named.length !== 1) throw new Error(`${named.length ? "Several sessions are named" : "No live session is named or has the id"} "${query}"`);
					return { id: named[0]!.id, name: phrase(nameOf(named[0]!), 40) };
				},
			}, margs),
			mainOf, requester: ev.requester,
			moving: run.core ? (id: string) => readRecords(slot.stateDir).some(({ record: r }) => r.workspace === ws && movingNow(r, now()) && idOfName(r.file) === id) ? retryMove : undefined : undefined,
			// The revive (docs/specs/2026-11-23-tower-revive.md §4): a local run's, never an ally run's (runtools.ts refuses the tool by its kind as well).
			...(!peer && l.revive ? {
				revive: l.revive,
				closedOut: () => closedOutLines(slot.stateDir, ws, now()),
				dead: async () => gatherDead({ stateDir: slot.stateDir, run, now: now(), sessions: () => l.client!.listSessions(), root: sessionsDir(core.o.env), workspace: ws, ...((c) => (c ? { checkout: c } : {}))((await workspaces(run)).find((w) => w.workspace_id === ws)?.worktree?.checkout_path), recovering: now() < core.n.recoverUntil, allNotes: true }),
				missed: async (to: string, text: string) => {
					const rows = (await gatherDead({ stateDir: slot.stateDir, run, now: now(), sessions: () => l.client!.listSessions(), root: sessionsDir(core.o.env), workspace: ws, allNotes: true })).filter(r => ['dead', 'quit', 'parked', 'restoring'].includes(r.verdict.state));
					const exact = rows.filter(r => r.session === to || r.name === to || r.record.park?.name === to);
					const matches = exact.length || to.length < 8 ? exact : rows.filter(r => (putAway(r.record) || movingNow(r.record, now())) && r.session.startsWith(to));
					if (matches.length !== 1) return undefined;
					const row = matches[0]!;
					if (movingNow(row.record, now())) return retryMove;
					noteMissed(slot.stateDir, row.file, now(), l.record.name, text);
					if (putAway(row.record)) {
						const asked = wakeParked(slot.stateDir, row.session, 'A message arrived.', ws);
						if (asked && standing(asked)) return `Message kept for ${row.session}. ${KEPT_FOR_HIM} If he told you in this turn to wake it, boss_revive_main with his words as quote opens it now.`;
						return `Message kept for ${row.session}; the server will wake this parked main.`;
					}
					return `Not delivered: ${row.name ?? row.session.slice(0, 8)} (session ${row.session.slice(0, 8)}) is ${row.verdict.state}: ${row.verdict.reason}. The message is kept, and its revive handoff carries it; revive it with boss_revive_main {action: "revive", session: "${row.session}", reason} if its work is not done.`;
				},
			} : {}),
		};
		// The call is under way until it answers: a run that ends meanwhile holds the events it may settle until then (runend.ts `callEnded`), and what it settles is kept by the run's id, whose token may be gone by then (MIDRUN-F002).
		const call = core.hub.runs.callStarted(who.id), extra = { ...(typeof request.toolCallId === "string" ? { toolCallId: request.toolCallId } : {}), ...(typeof request.turn === "string" ? { turn: request.turn } : {}), his: [
			...(core.hub.runs.bossTaken(request.token, request.turn) ? core.hub.runs.bossEvents(request.token).flatMap((e) => (e.id === request.turn && !e.press ? [{ text: e.text, at: Date.parse(e.at) }] : [])) : []), ...(typeof request.typed === "string" ? [{ text: request.typed, ...(typeof request.typedAt === "number" ? { at: request.typedAt } : {}) }] : [])] };
		try {
			if (who.kind === "head") {
				const head = headHost(host, {
					ensureTower: async (workspace) => {
						// The target may have left since the ledger sweep matched it. Never reopen it for a sweep notice.
						if (core.hub.runs.headNotice(request.token, request.turn, LEDGER_KEY)) return { id: core.hub.need(workspace).record.id, opened: false };
						const got = await core.hub.ensure({ workspace });
						return { id: got.id, opened: got.opened };
					},
					openAsk: (d) => openAsk(slot, now(), d), endTry: (id, outcome) => endTry(slot, now(), id, outcome), checkSupersedes: (id) => checkSupersedes(slot, id),
					parkable: async (ws) => headless() && !(services.get(ws) && !services.get(ws)!.stopped) && !(await panes(run, ws)).some((p) => isSessionRole(p.tokens?.sb_role)),
					park: (d) => {
						appendQuiet(slot, d.workspace, { kind: "notice", from: { id: headLive()?.record.id ?? "head", name: "the head tower" }, text: `[parked notice from the head (no one was here when it came) · ask ${d.ask}]\n${d.message}`, at: new Date(now()).toISOString(), messageId: d.key });
						parkAsk(slot, now(), d.ask);
						log.line("head-parked", { workspace: d.workspace, ask: d.ask });
					},
					relay: (turn) => (typeof request.token === "string" && turn !== undefined && core.hub.runs.bossTaken(request.token, turn) ? `boss:${turn}` : undefined),
					boss: (turn) => (typeof request.token === "string" && turn !== undefined ? core.hub.runs.bossEvents(request.token).find((e) => e.id === turn)?.text : undefined),
					// The boss's own words in this turn (§2): the event the run's extension reports as the turn's starter, if this run took it as a boss event, or the line the boss typed at the head pane; the model supplies neither.
					auto: (on) => {
						if (!core.o.auto || core.o.unattended?.()) {
							log.line("auto-refused", { via: "head", why: core.o.auto ? "unattended" : "secondary" });
							throw new Error(core.o.auto ? UNATTENDED : "auto mode is held by the primary server of this computer");
						}
						const token = request.token, turn = typeof request.turn === "string" ? request.turn : undefined;
						const event = typeof token === "string" && turn !== undefined && core.hub.runs.bossTaken(token, turn) ? core.hub.runs.bossEvents(token).find((e) => e.id === turn) : undefined;
						const typed = typeof request.typed === "string" && Number.isInteger(request.seq) ? { text: request.typed, run: who.id, seq: request.seq as number } : undefined;
						return autoAnswer(on, core.o.auto.bossAuto(on, { ...(event ? { event } : {}), ...(typed ? { typed } : {}) }, { session: who.id }));
					},
					openWorkspace: (a) => workspaceOpen({ stateDir: slot.stateDir, run, workspaces: terminal, ensure: (r) => core.hub.ensure(r), now, home: core.o.env.HOME ?? "", agentDir: core.o.env.PI_CODING_AGENT_DIR ?? "", log: (e, f) => log.line(e, f), notice: (w, t, k) => core.hub.runs.notice(w, t, k) }, a),
				} satisfies HeadPort);
				const done = await headTool(head, name, args, extra);
				if (name === "boss_revive_main" && args.quote) core.deadWatch.kick();
				return (core.hub.runs.acted(who.id, done.settles ?? []), done);
			}
			const done = await runTool(host, who.kind, name, args, extra);
			if (name === "boss_revive_main" && args.quote) core.deadWatch.kick(); // his words are his press
			// What a tower did in the turn the head's message started is noted on the head's ask (headasks.ts `noteToolCall`).
			if (who.kind === "local" && isAct(name) && typeof request.turn === "string") noteToolCall(slot, now(), ws, readQueue(slot, ws).find((e) => e.id === request.turn), { name, args, details: done.details });
			// What the call says it settled of the events the run took: the run's end hands none of it to another run (runtools.ts `ToolResult.settles`, runend.ts `finish`). A reply answers, for the guard too, the waits-on calls it settled.
			if (who.kind === "local" && name === "tower_reply") for (const event of ev.replied(done.settles ?? [], args.event)) answeredWait(ws, event);
			core.hub.runs.acted(who.id, done.settles ?? []);
			// An ask the run escalated is the wait router's to answer (BMWR-F006): the run's end sends no receipt for it.
			if (peer && name === "ally_escalate" && typeof (done.details as { ask?: unknown })?.ask === "string") answered.add(who.id, (done.details as { ask: string }).ask);
			// The ask a run answered is spent on the asking computer: a report of a main the run opened must not name it again.
			if (peer && name === "tower_send" && typeof args.inReplyTo === "string") try { answered.add(who.id, args.inReplyTo); dropAsk(slot, ws, peer.device, args.inReplyTo, now()); } catch (cause) { error("ally-route", (cause as Error).message); }
			return done;
		} catch (cause) {
			// The run was released while the call was under way (a /new, an end): nobody is left to read the failure, so the next run does.
			if (!core.hub.runs.runOf(request.token) && (who.kind === "local" || who.kind === "head")) core.hub.runs.notice(ws, `${name} failed after your run ended: ${(cause as Error).message}`, `tool-failed:${who.id}:${randomBytes(8).toString("hex")}`);
			throw cause;
		} finally { core.hub.runs.callEnded(call); }
	};

	/**
	 * `run-approve`: a headless run's approval (REV-F002), raised by the server as the run's dialog from what the server holds itself: a local run's `link_request` lines (as `request-open` answered them), or an ally
	 * run's gated tool and arguments. Only the boss answers it (`run-dialog` from a viewer or this computer's page; a run token is refused that command and a paired device never gets it), and his yes is noted as
	 * the one Allow for that run and call id (allows.ts `noteRun`), which the tool's own `run-tool` then uses up. `drop` withdraws one the run no longer waits for.
	 */
	const runApproveFor = runApprover({ runOf: (t) => core.hub.runs.runOf(t), kids: () => core.hub.runs.kids(), live: (ws) => services.get(ws), allows: () => core.o.allows });
	return { answered, runToolFor, runApproveFor };
}

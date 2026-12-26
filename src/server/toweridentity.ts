import { hintOffers, offerDispatch } from "./dispatch.ts";
import { poolEnabled } from "../pool/store.ts";
import type { Live } from "./towertypes.ts";
import { phrase } from "./phrase.ts";
import { dropReason } from "./intercom.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readCaps } from "../capacity.ts";
import { owesCarry } from "../carry.ts";
import { createHeadlessKit, type Incoming, type IntercomLike } from "./kit.ts";
import { createCloseMain } from "../closemain.ts";
import { report, type Session, workspaces } from "../herdr.ts";
import { opener } from "../opener.ts";
import { sendWake } from './parkwatch.ts';
import { netTokens } from "../order.ts";
import { createReach } from "../reach.ts";
import { integrationOff } from "../trainswitch.ts";
import { trustDir } from "../trust/files.ts";
import { HEAD_ORDER, HEAD_TOKEN } from "./head.ts";
import { headIntake, relayOnlyFromHead } from "./headside.ts";
import { pendingRouteEvent } from "./topicroute.ts";
import { callFlags } from "./towergate.ts";
import { forwardOpenedWait, forwardWait, raisedWait } from "./allywait.ts";
import { workerPanes, workerReport } from "./workerwire.ts";
import { addAnswer, ALLY_LEDGER, openedFor, routeOf, spendRoute } from "./allyroute.ts";
import type { RouteDeps, SlipDeps, WaitDeps } from "./towerdirect.ts";
import { unsentWaits } from "./waitunsent.ts";
import type { TrainDeps } from "./towertrain.ts";
import type { NoticeDeps } from "./towernotice.ts";
import { handovers, successorOf } from "../peertargets.ts";
import { addEntry } from "./logbook.ts";
import { sessionsDir } from "../revive.ts";
import { clearExpect, readExpects } from "./towerrunstore.ts";
import { hasWaitOn, noteMessage } from "./towermemory.ts";
import { openSeen } from "./towerseen.ts";
import { noteTrains } from "./trainnote.ts";
import { appendEvent, putLedger, readLedger, trainOpenOf } from "./towerstore.ts";
import { type TowersCore, RUN_SEND_CAP_MS, LEAVE_MS } from "./towercore.ts";

export function createTowerIdentity(core: TowersCore) {
	const { slot, now, log, error, isHeadL, services, run, dirOf, cfg, place, sleep, waitsHeld, retry, tabless } = core;

	// --- the identity -------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * A wait on a session now has a message to look at (whether it answers the wait is the run's to judge). The id on the message is the broker's, so the wait is marked only when the net the server reads
	 * (Herdr's panes and the broker's sessions) shows a live session with that id in this tower's workspace.
	 */
	const markAnswered = async (l: Live, session: string): Promise<void> => {
		try {
			const ws = l.record.workspace;
			if (!hasWaitOn(slot, ws, session)) return;
			const live = (await l.reach?.read())?.sessions.find((x) => x.id === session);
			if (live?.herdrLocation?.workspace?.id !== ws) return;
			for (const id of noteMessage(slot, ws, now(), session)) log.line("tower-memory", { workspace: ws, op: "answered", id });
		} catch (cause) { error("memory", (cause as Error).message); }
	};
	/** The route tables' witness of a main an ally run opened for a teammate's device, in this tower's workspace or any other this server serves. */
	const openedAnywhere = (l: Live) => (session: string) => [l.record.workspace, ...[...services.values()].map((x) => x.record.workspace)].map((w) => openedFor(slot, w, session, now())).find((d) => d !== undefined);
	/** What a car slip's direct path reads (towerdirect.ts): the local opener as the integrator's door, the car book, and the workspace's checkout, as a run's `boss_open_main` has them (towerruntool.ts). */
	const slipDeps = (l: Live): SlipDeps => {
		const ws = l.record.workspace;
		return {
			door: { reach: l.reach!, identity: l.record.id, ...(l.open ? { openIntegrator: l.open } : {}), openedFor: (session) => openedFor(slot, ws, session, now()), openedAnywhere: openedAnywhere(l) },
			noteForward: (f) => core.o.cars?.noteForward(f),
			integrationOff: () => integrationOff(core.o.env, slot.stateDir),
			checkout: async () => (await workspaces(run)).find((w) => w.workspace_id === ws)?.worktree?.checkout_path ?? l.record.cwd,
			read: () => l.reach!.read(),
		};
	};
	/** What a main's device wait's direct path reads (towerdirect.ts `directWait`): the net, and the forward as an opened main's wait goes (allywait.ts), told to the raiser with the device it went to. */
	const waitDeps = (l: Live): WaitDeps => ({
		read: () => l.reach!.read(),
		forward: (from, event, text) => forwardWait({
			slot, ws: l.record.workspace, now, identity: l.record.id, log: (e, facts) => log.line(e, facts),
			tell: (to, line, wait, quiet) => l.reach!.post(to, line, "link_wait_state", "session", false, undefined, undefined, { ...(wait ? { wait } : {}) }, false, false, quiet === true),
			...(core.o.link ? { link: core.o.link } : {}), ...(core.o.asks ? { asks: core.o.asks } : {}), ...(core.o.waits ? { waits: core.o.waits } : {}),
		}, from, event, text),
		keep: (from, event, text) => unsent.keep(l.record.workspace, { event, from, short: raisedWait(text)!.short, text, at: now() }),
		drop: (from, short) => void unsent.drop(l.record.workspace, from, short),
		withdraw: async (from, short, wait) => core.o.waits?.cancel(from, short, wait),
	});
	const unsent = unsentWaits({
		slot, now, log: (e, facts) => log.line(e, facts), heir: (id) => successorOf(id, handovers(slot.stateDir), ""),
		went: (ws, event) => core.o.waits?.eventSent(ws, event) !== undefined,
		open: (id) => owesCarry(slot.stateDir, id, now()) ? undefined : readCaps(join(slot.stateDir, "capacity"), now(), true).find((c) => c.session === id)?.open,
	});
	const dropWaits = (from: string, short: string): number => [...services.values()].reduce((n, l) => n + (isHeadL(l) ? 0 : unsent.drop(l.record.workspace, from, short)), 0);
	/** The kept waits of every live tower, tried again (linkwaitsops.ts, once a minute). */
	const retryWaits = async (): Promise<void> => {
		for (const l of services.values()) if (l.reach && l.state === "live" && !l.stopped && !isHeadL(l)) await unsent.retry(l.record.workspace, waitDeps(l), (to, text) => l.reach!.post(to, text, "link_wait_state", "session", false)).catch((cause: Error) => error("wait-unsent", cause.message));
	};
	/** What a route's direct path reads (towerdirect.ts `directRoute`): the topics, the net, the hand-off as a `tower_reply` its target confirms, and the logbook, where the hand-off is recorded for the next run's brief. */
	const routeDeps = (l: Live): RouteDeps => ({
		stateDir: slot.stateDir,
		read: () => l.reach!.read(),
		handOff: (to, body, stamp, reply) => l.reach!.post(to, body, "tower_reply", "session", reply, undefined, undefined, stamp, true),
		openedAnywhere: openedAnywhere(l),
		book: (e) => void addEntry(slot.dir, { kind: "route", workspace: l.record.workspace, label: l.record.label, at: now(), ...e }, now()),
		// Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md D5): the single narrow covering main is offered a pool item; with the pool off, the text hand-off as before (M10).
		identity: l.record.id,
		...(poolEnabled(slot.stateDir) ? { offer: (made, to, o) => offerDispatch({ stateDir: slot.stateDir, now, identity: l.record.id, post: (target, text, extra) => l.reach!.post(target, text, "dispatch", "session", false, undefined, undefined, extra, true), note: (_s, text) => o.note(text), log: (event, facts) => log.line(event, facts), book: (e) => void addEntry(slot.dir, { kind: e.kind, workspace: l.record.workspace, label: l.record.label, at: now(), from: e.from, to: e.to, route: e.route, text: e.text }, now()) }, made, to, { by: "sb", place: o.place, route: o.route, ...(o.topic ? { topic: o.topic } : {}) }) } satisfies Partial<RouteDeps> : {}),
	});
	/** What a train's direct path reads (towertrain.ts): the local opener, noted in the car book, and the close of a main this tower opened, which the run's `boss_close_main` does too. */
	const trainDeps = (l: Live): TrainDeps => ({
		stateDir: slot.stateDir, identity: l.record.id, read: () => l.reach!.read(), open: l.open!, openedAnywhere: openedAnywhere(l),
		close: async (session, retire) => core.hub.forgetClosed(l.record.workspace, await l.control!.closeMain(session, { retire })), sleep: core.o.closeWait?.sleep ?? sleep,
	});
	/** What a car notice an integrator hands on reads (towernotice.ts): the net, the send its target confirms, and the session a coordinator's work went on to. */
	const noticeDeps = (l: Live): NoticeDeps => ({
		read: () => l.reach!.read(), openedAnywhere: openedAnywhere(l), successor: (id) => successorOf(id, handovers(slot.stateDir), ""),
		post: (to, text, dlv) => l.reach!.post(to, text, "tower_reply", "session", false, undefined, undefined, { dlv }, true),
	});
	const wire = (l: Live, client: IntercomLike) => {
		client.on("message", (from: Session, message: Incoming) => {
			// The head tower takes only the answers to its own asks (headgate.ts); the boss's words come through the run hub. Everything else is refused, with a receipt, and nothing is queued or woken.
			if (isHeadL(l)) return void headIntake({ slot, log, now, record: () => l.record, seen: () => (l.seen ??= openSeen(slot, l.record.workspace, now)), poke: () => core.hub.runs.poke(l.record.workspace), towerOf: async (id) => [...services.values()].find((x) => x.record.id === id && !isHeadL(x) && !x.stopped)?.record.workspace ?? (await workspaces(run)).find((w) => w.tokens?.tower === id)?.workspace_id }, client, from, message);
			// Written to disk with a flush, then receipted, then remembered (towerseen.ts). The receipt `queued` goes only after the flush: the broker waits for it, and a sender whose message is not
			// confirmed retries it, which the dedupe makes safe. No text reaches the log.
			try {
				const seen = (l.seen ??= openSeen(slot, l.record.workspace, now)), checked = seen.check(from.id, message.id, message.content.text), verdict = checked === "reused" ? (log.line("tower-dlv-reused", { workspace: l.record.workspace, from: from.id, why: "a delivery id it has, with other text: queued as new" }), "new" as const) : checked;
				if (verdict === "conflict") return log.line("tower-dropped", { workspace: l.record.workspace, from: from.id, why: "the same message id with other content" });
				const ws = l.record.workspace, route = verdict === "new" ? routeOf(slot, ws, from.id, now()) : undefined, local = route && readExpects(slot, ws, now()).find((e) => e.to === from.id);
				// A main that answers a dispatch offer in text is told once what takes it (docs/specs/2026-12-11-tower-dispatch.md §5, RV-F009); its message is handled as usual.
				if (verdict === "new" && l.reach && poolEnabled(slot.stateDir)) void hintOffers(slot.stateDir, from.id, now(), (text) => l.reach!.post(from.id, text, "tower_reply", "session", false, undefined, undefined, {}, false, false, true)).catch((cause: Error) => error("dispatch-hint", cause.message));
				if (route?.kind === "opened" && raisedWait(message.content.text)) {
					// A wait a main an ally run opened raises (allywait.ts): the code forwards it to the opener as a local run's `waitsOn` would, or refuses it, and no run, ally or local, takes it (box-mac-waits §14).
					// Before the local-expect precedence below: a newer local ask of that main must not bring its waits-on call into a local run, where `tower_send waitsOn.event` has no opener check (WR3-F003).
					seen.add(from.id, message.id, message.content.text);
					const tell = (to: string, text: string, wait?: string, quiet?: boolean) => l.reach ? l.reach.post(to, text, "link_wait_state", "session", false, undefined, undefined, { ...(wait ? { wait } : {}), peer: { label: route.label, short: route.short } }, false, false, quiet === true) : Promise.resolve();
					void forwardOpenedWait({ ws, now, identity: l.record.id, log: (event, facts) => log.line(event, facts), tell, ...(core.o.link ? { link: core.o.link } : {}), ...(core.o.asks ? { asks: core.o.asks } : {}), ...(core.o.waits ? { waits: core.o.waits } : {}) }, route, { id: from.id, name: phrase(from.name ?? from.id, 40) }, message.id, message.content.text).catch((cause: Error) => error("ally-wait", cause.message));
				} else if (route && (!local || route.at >= local.at)) {
					// A session an ally run wrote to or opened is answering the device, not the local run: the answer waits for the device's next ally run.
					const keep = () => addAnswer(slot, ws, { id: `${Date.now().toString(36)}-${message.id}`.slice(0, 80), device: route.device, label: route.label, short: route.short, team: route.team, teamName: route.teamName, from: { id: from.id, name: phrase(from.name ?? from.id, 40) }, text: message.content.text, at: now(), ...(route.ask ? { ask: route.ask } : {}) }, now());
					if (!workerReport({ slot, workspace: ws, now, log: (event, facts) => log.line(event, facts), sweep: () => void core.hub.workerEnds.sweep(), send: (device, text, ask) => (core.o.link ? core.o.link({ op: "send", device, text, reply: false, inReplyTo: ask }, l.record.id, true) : Promise.reject(new Error("no link holder"))) }, route, message.content.text, keep)) keep(); // a worker's final report goes back by code (workerrelay.ts)
					spendRoute(slot, ws, route, now());
					seen.add(from.id, message.id, message.content.text);
					log.line("tower-ally-answer", { workspace: ws, from: from.id });
					core.hub.runs.pokeAllies(l.record.id);
				} else if (verdict === "new") {
					const queue = (note?: string, dlv?: string) => {
						const written = appendEvent(slot, l.record, { kind: "intercom", ...(note ? { note } : {}), ...(dlv ? { dlv } : {}), from: { id: from.id, ...(from.name ? { name: from.name } : {}) }, text: relayOnlyFromHead(slot, from.id, message.content.text), at: new Date(now()).toISOString(), messageId: message.id });
						seen.add(from.id, message.id, message.content.text);
						clearExpect(slot, l.record.workspace, from.id, now());
						void markAnswered(l, from.id);
						log.line("tower-event", { workspace: l.record.workspace, kind: "intercom", ...callFlags(message.content.text), from: from.id, seq: written.seq });
						core.hub.runs.poke(l.record.workspace);
					};
					// A milestone or heads-up is recorded in the logbook and may wake nothing (towergate.ts); everything else is queued.
					// The receipt goes once the gate classified and recorded the call (quiet-F002): a server that stops before then leaves it unreceipted, and the sender's retry comes back to the gate.
					const taken = core.hub.gate.take({ record: l.record, client: l.client ?? client, ...(l.reach ? { read: l.reach.read } : {}), ...(l.slip ? { slip: l.slip } : {}), ...(l.reach ? { wait: waitDeps(l), route: routeDeps(l) } : {}), ...(l.reach && l.open && l.control ? { train: trainDeps(l) } : {}), ...(l.reach ? { notice: noticeDeps(l) } : {}), queue, seen: () => seen.add(from.id, message.id, message.content.text) }, from, message);
					if (taken) return void taken.then((ok) => void (ok && client.sendMessageReceipt?.({ messageId: message.id, status: "queued", timestamp: now() })), (cause: Error) => error("queue", `a call for ${l.record.id} could not be recorded: ${cause.message}`));
					queue();
				}
				client.sendMessageReceipt?.({ messageId: message.id, status: "queued", timestamp: now() });
			} catch (cause) {
				error("queue", `an event for ${l.record.id} could not be queued: ${(cause as Error).message}`);
			}
		});
		client.on("disconnected", (cause: unknown) => void reconnect(l, client, cause));
		client.on("error", () => {});
	};
	const registration = (l: Live) => ({ name: l.record.name, cwd: dirOf(l.record.workspace), model: "straw-boss-tower", pid: core.o.pid, startedAt: core.o.startedAt, lastActivity: now(), herdrPaneId: l.record.pane, acknowledgesReceipts: true });

	/** The first connection of an identity: the kit and the modules made from it, the `close-main` channel, then the registration (retried until it holds or the service is gone). */
	const register = (l: Live): Promise<boolean> => (l.registered ??= (async () => {
		for (let attempt = 0; !l.stopped && !core.n.stopped; attempt++) {
			try {
				const client = await core.o.connect();
				if (l.stopped || core.n.stopped) return (await client.disconnect().catch(() => {}), false);
				if (!l.kit) {
					const env = { ...core.o.env, PI_INTERCOM_SESSION_ID: l.record.id, STRAW_BOSS_ROLE: "tower" };
					const kit = createHeadlessKit({ client, env, cfg, log: (text, level) => level === "error" && error("tower", text) });
					// SAFETY: `s.c` is the tab channel in a session; the modules made here ask it for the live sessions only, which is all this object answers.
					kit.s.c = { listSessions: () => (l.client ?? client).listSessions(), snapshot: () => ({ connected: (l.client ?? client).isConnected(), supported: false }), publish() {}, commitState() {} } as unknown as typeof kit.s.c;
					kit.s.at = place(l);
					kit.s.ownName = l.record.name;
					l.kit = kit;
					l.reach = createReach(kit, undefined, { retryCapMs: RUN_SEND_CAP_MS });
					// The head opens and closes no mains: it has no opener and no `close-main` channel (HH1-F006).
					if (!isHeadL(l)) (l.control = createCloseMain(kit, { closeSelf: () => "A tower service closes no mains for itself; ask it to close one.", check: () => undefined }), l.control.register());
					// Two openers over the same tower: the local run's, whose ledger the local brief lists, and the ally runs', whose ledger is their own (allyroute.ts).
					const openerFor = (file?: string) => opener({
						run, sleep, workspaceId: l.record.workspace, cwd: l.record.cwd ?? slot.stateDir, sessions: () => (l.client ?? client).listSessions(), send: (to, message, parkId) => parkId ? sendWake(l.client ?? client, to, message, parkId) : l.reach!.send(to, message),
						tower: () => ({ id: l.record.id, name: l.record.name }), trustDir: trustDir(slot.stateDir), integrationOff: () => integrationOff(core.o.env, slot.stateDir), stateDir: slot.stateDir,
						sessionsRoot: sessionsDir(core.o.env), recovering: () => now() < core.n.recoverUntil, waitsOf: (session) => waitsHeld(l.record.workspace, session), workerPanes: () => workerPanes(slot, l.record.workspace, now()),
						pendingRouteEvent: (runId, senderId) => pendingRouteEvent(slot, l.record.workspace, runId, senderId),
						openedTrain: ({ project, code }) => trainOpenOf(slot, project, code, now(), "include-reserved"),
						ledger: { entries: () => readLedger(slot, l.record.workspace, now(), file), put: (row) => { try { putLedger(slot, l.record.workspace, row, now(), file); } catch (cause) { error("ledger", (cause as Error).message); } } },
					});
					if (!isHeadL(l)) {
						const local = openerFor();
						l.open = noteTrains(local, { cars: core.o.cars, checkout: async () => (await workspaces(run)).find((w) => w.workspace_id === l.record.workspace)?.worktree?.checkout_path ?? l.record.cwd, error });
						l.revive = local.revive;
						l.openAlly = openerFor(ALLY_LEDGER);
						l.slip = slipDeps(l);
					}
				}
				l.kit.attach(client);
				l.client = client;
				wire(l, client);
				mkdirSync(dirOf(l.record.workspace), { recursive: true, mode: 0o700 });
				await client.connect(registration(l), l.record.id);
				log.line("tower-registered", { workspace: l.record.workspace, id: l.record.id, pane: l.record.pane });
				return true;
			} catch (cause) {
				error("tower-register", `${l.record.id}: ${(cause as Error).message}`);
				await sleep(retry[Math.min(attempt, retry.length - 1)]!);
				await core.o.online?.();
			}
		}
		return false;
	})());

	const reconnect = async (l: Live, dropped: IntercomLike, cause?: unknown) => {
		if (l.stopped || core.n.stopped || dropped !== l.client) return;
		log.line("tower-lost-intercom", { workspace: l.record.workspace, ...dropReason(cause) });
		l.registered = undefined;
		l.state = "registering";
		// A broker that went away took the server's own connection too: nothing is written to it until the server's new connection is up (a register sent to a closing broker fails with EPIPE).
		await core.o.online?.();
		if (await register(l)) (l.state = "live", core.hub.runs.poke(l.record.workspace));
	};
	const release = async (l: Live) => {
		l.stopped = true;
		const client = l.client;
		l.client = undefined;
		await Promise.race([client?.disconnect().catch(() => {}), sleep(LEAVE_MS)]);
	};

	// --- tokens ---------------------------------------------------------------------------------------------------------------------------------------------------------------

	/** The marks the guard, `tower_list`, the dashboard, and the sidebar find the tower by: the workspace's `tower` token and the standing pane's role and sort key. Display and discovery only. */
	const published = new WeakMap<Live, string>();
	/** `ifChanged`: a republish after a workspace event writes nothing when the tokens are the ones last written. */
	const publish = async (l: Live, ifChanged = false) => {
		// Nothing is written to a pane that is not proven to be the tower's own (a stranger's shell under a reused id gets no marks).
		if (!l.seated) return;
		// A live foreign holder keeps the workspace: this service steps back and waits for it (a hand-over whose reply was lost leaves the resident running and publishing its own token).
		const foreign = await core.hub.residentOf(l);
		if (foreign) return void (await yieldTo(l, foreign));
		// The head's pane is always first in the net view; a tower's key depends on its place in Herdr's order.
		const own: Record<string, string | null> = isHeadL(l) ? { sb_order: HEAD_ORDER } : await netTokens(run, place(l), "tower", l.record.name, now(), cfg.world).then((net) => net.own, () => ({}));
		const key = JSON.stringify(own);
		// Nothing is written for an unchanged key, so the proof (one more listing) is not asked for.
		if (ifChanged && published.get(l) === key) return;
		// The proof is asked of a listing read now, after the reads above: the marks go only to a pane that is still in the terminal it was proven for.
		if (!(await core.hub.proven(l))) return;
		let wrote = true;
		await Promise.all([
			report(run, "workspace", l.record.workspace, isHeadL(l) ? { [HEAD_TOKEN]: l.record.id } : { tower: l.record.id, sb_tower_quit: null }),
			...(tabless(l) ? [] : [report(run, "pane", l.record.pane, { sb_role: isHeadL(l) ? "head" : "tower", ...own })]),
		]).catch((cause: Error) => {
			wrote = false;
			// The pane (or its workspace) is gone: the pane a handover replaced, a workspace closed while no server ran. The reconcile loses the service, or finds its tab again within the recovery window; a report to what is not there is no error.
			if (/\b(pane|workspace)_not_found\b/.test(cause.message)) return log.line("tokens-dropped", { workspace: l.record.workspace, pane: l.record.pane, why: phrase(cause.message, 120) });
			error("tokens", `${l.record.id}: ${cause.message}`);
		});
		// The key counts as written only once the write went through: a failed one is tried again by the next pass.
		if (wrote) published.set(l, key);
		// The panes of its ally runs are keyed after it.
		if (!isHeadL(l)) await core.hub.runs.markAllies(l.record.workspace, own.sb_order ?? null);
	};
	const yieldTo = async (l: Live, holder: string) => {
		if (l.stopped || services.get(l.record.workspace) !== l) return;
		log.line("tower-yield", { workspace: l.record.workspace, resident: holder });
		await release(l);
		services.set(l.record.workspace, core.hub.adopt(l.record));
	};
	return { release, publish, register, retryWaits, dropWaits, answeredWait: unsent.answered, keptWait: unsent.has };
}

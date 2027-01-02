import { registerDeferred } from './deferred.ts';
import { watchPast } from './past/live.ts';
import { where } from "./where.ts";
import { isAbsolute } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { guardPaneStart, registerChild, registerPane, sessionConfig } from "./panesession.ts";
import { registerDeliverySeen } from "./deliveryseen.ts";
import { serverAsk } from "./autoask.ts";
import { createAutoCollect } from "./autocollect.ts";
import { registerBoss } from "./boss.ts";
import { createCapFill } from "./capfill.ts";
import { createModelCheck } from "./modelcheck.ts";
import { createBriefing } from "./briefing.ts";
import { createBossWatch } from "./bosswatch.ts";
import { leadTool } from "./leadtool.ts";
import { createWard } from "./wardtool.ts";
import { createBossAsk } from "./bossask.ts";
import { askRowsOf, inTurn, openQuestions, rowsTurn, STALE_MS } from "./askrows.ts";
import { createBossPair } from "./bosspair.ts";
import { createCloseMain } from "./closemain.ts";
import { createDigest } from "./digest.ts";
import { createClosing } from "./closing.ts";
import { mainCloseout } from "./closeout.ts";
import { createElection } from "./election.ts";
import { createIntegrationWatch } from "./integration.ts";
import { createGuard } from "./guard.ts";
import { warmStart } from "./startof.ts";
import { type Ask, createHost } from "./host.ts";
import { createLink } from "./link/runtime.ts";
import { createMainDuty } from "./mainduty.ts";
import { registerLongRun } from "./longrun.ts";
import { registerClaims } from "./claimlook.ts";
import { factoryChannel } from "./factorychannel.ts";
import { factoryExit } from "./factoryexit.ts";
import { createMembership } from "./membership.ts";
import { createPresence } from "./presence.ts";
import { createPeerTool } from "./callpeer.ts";
import { createReach } from "./reach.ts";
import { createRunMode } from "./runmode.ts";
import { createRoles } from "./roles.ts";
import { registerPaneWarnings } from "./pane-warnings.ts";
import { createServerLook } from "./server-look.ts";
import {switchReport} from './pool/switch.ts';
import {draining} from './boxstart.ts';
import { registerSession } from "./session.ts";
import { createBossPaths } from "./bosspaths.ts";
import { type Config, createKit, type Deps } from "./state.ts";
import { createTools } from "./tools.ts";
import { cardHere, mainWaitAsk } from "./waitask.ts";
import { createTower } from "./tower.ts";
import { registerTrainGuard, registerTrainSigns, type TrainGuard } from "./trainguard.ts";
import { carLink, trainCarTool } from "./traincar.ts";
import { carRowsOf } from "./carrows.ts";
import { shipRowsOf } from "./shiprows.ts";
import { hasIntegrationApp } from "./train/appsconfig.ts";
import { registerRunTrust } from "./trust/runtrust.ts";
import { createWrapUp } from "./wrapup.ts";
import { createRotationClose } from "./rotclose.ts";
import { createMainRotation } from './transfer/main.ts';
import { controlsHost } from './host/rotation.ts';
import { registerRotationFence } from './transfer/fence.ts';
import { registerDoctor } from "./doctorlive.ts";
import { createTopics } from "./topicmain.ts";
import { registerTopicGate } from "./topicgate.ts";
import { registerOwed } from "./owed/main.ts";
import { forksDir, readFork } from './fork.ts';
import { createForks, registerForkGuard } from "./forkmain.ts";
import { registerForkImport } from "./forkimport.ts";
import { registerCarry } from "./carry.ts";
import { countDialogs } from "./opendialogs.ts";
import { createOwnCards } from "./owncards.ts";
import { registerReportWaits } from './pool/reportwait.ts';
import { createPool } from "./pool/tool.ts";
import { registerSameWork } from "./samework.ts";
import { registerPoolFence } from "./pool/fence.ts";
import { poolEnabled } from "./pool/store.ts";
import { registerTicketClaims } from "./pool/teamwork.ts";
import { registerWorkGate } from "./workgate.ts";
import { registerRules } from "./rules/hook.ts";
import { createRuleTool } from "./rules/tool.ts";
import { createShipTool } from "./shiptool.ts";
import { parkedQuestions } from './parkdialog.ts';
import { createParking, type Parking } from "./park.ts";
import { createReloadSelf } from "./reloadself.ts";
import { resultDelivery } from "./host/result-delivery.ts";
import { registerHeavy } from "./heavyguard.ts";
import { registerHookGuard } from "./hookgrants.ts";
import { createCapAdjustTool } from "./capadjusttool.ts";
import { registerJobTool } from "./link/jobtool.ts";
import { registerChatterPromotion } from "./chatter.ts";

export type { Deps } from "./state.ts";

export function createStrawBoss(deps: Deps = {}) {
	const cfg = sessionConfig(deps), { env, run, now } = cfg;
	return function strawBoss(pi: ExtensionAPI): void {
		if (env.PI_SUBAGENT_ID) registerChild(pi, cfg);
		if (!where(env).sbPane) return void (env.STRAW_BOSS_RUN_NONCE && headlessRun(pi, cfg));
		if (env.PI_SUBAGENT_ID) return;
		const kit = createKit(pi, cfg), { s, guiDir } = kit;
		const roles = createRoles(kit);
		registerTrainSigns(kit, roles); // before even the bridge: pi awaits each session_start handler
		registerRotationFence(kit);
		pi = kit.pi = guardPaneStart(kit);
		// Closing is this session's own: the GUI asks its bridge, /boss close asks here, and only a session that runs this extension can (not a subagent).
		let closeSelf: ReturnType<typeof createClosing> | undefined;
		// Dialogs go to the GUI in the sb server, whose gui.json (in this session's slot of the state directory) names its intercom session; no hub runs in a session.
		let parking: Parking | undefined, lookAsk: Ask | undefined, runKind: (() => string | undefined) | undefined;
		const reload = createReloadSelf(kit, { refusal: () => (runMode.active() ? "a tower run loads the new code with its next run" : undefined), changed: () => bridge.sync() });
		const { bridge, auto, retry, priorityProof } = registerPane(kit, {
			reload, rotating: () => rotate.pending(), close: keep => closeSelf ? closeSelf(keep) : "A subagent is closed by the session that launched it.",
			park: op => parking ? parking.run(op) : Promise.reject(new Error("this session parks no subagents")),
			silent: () => runKind?.() === "ally", ask: (request, options) => (lookAsk ?? serverAsk(kit))(request, options),
		});
		// A pi the sb server started for a tower run (runmode.ts) decides first, at session_start: when it is a run, nothing of the net starts.
		parking = createParking(pi, { tell: kit.tell, controls: sm => controlsHost(sm) });
		warmStart(); // Windows tells a process's start time through PowerShell, 2 to 3 s: read this one's now, in the background, so the records written later carry it
		reload.register(); // the reload pass's own session_start (reloadself.ts), after the train's sign
		resultDelivery(pi); // sb's own steers whose loss leaves the model without a result or a required action are kept until pi delivers them (host/result-delivery.ts); after the train's sign, which must be the first session_start handler
		registerPaneWarnings(kit);
		registerDeliverySeen(pi); // after the train's sign: a second delivery of a tower's send reads as one line, not as the message again (deliveryseen.ts)
		auto.attach(); // the follow of auto.json and its transition come after it
		const doctor = registerDoctor(pi, { env, role: () => kit.role() ?? "none", tell: kit.tell }); // after the train's sign, which no session_start handler may come before
		const holdsTopic = () => kit.role() === "main" && !s.isTrain && !s.isTower && mainDuty.now() !== "integrator" && !runMode.active();
		const mainDuty = createMainDuty(kit), topics = createTopics(kit, holdsTopic, () => void (kit.role() === "main" && !runMode.active() && mainDuty.migrate(pi.getSessionName()))), link = createLink(kit), briefing = createBriefing(kit, mainDuty, link.reportTo), look = cfg.server ? createServerLook(kit, cfg.server) : undefined, runMode = createRunMode(kit, look, cfg.runSide, link), reach = createReach(kit, look), election = createElection(kit), presence = createPresence(kit, mainDuty), digest = createDigest(run, now);
		s.command?.forwardWith(reach.post);
		lookAsk = look?.ask;
		const past = watchPast(kit, cfg.ask ?? lookAsk, () => Boolean(link.remoteScope() || runMode.active()));
		// The topic gate (docs/specs/2026-11-30-topic-mains.md): a tab's main only; a tower, a train, an integrator, a member, and a tower run keep their own rules.
		registerReportWaits(kit, link.reportTo, cfg.ask ?? look?.ask, () => Boolean(s.openedBy?.startsWith("link:") || s.remoteOrigin || link.remoteScope() || runMode.active()));
		registerOwed(kit, () => kit.role() === "main" && !runMode.active()); // owed replies (same spec): reminded at the next turn, shown on the board
		registerTopicGate(kit, { topic: (cwd) => topics.current(cwd) }); // topics.current is none for whoever holds no topic
		// boss_fork (docs/specs/2026-11-30-boss-fork.md): the ledger guard that keeps a todo whose child still runs, for every move; the tool, added at the join beside boss_topic; the new main's import.
		registerForkGuard(kit);
		registerForkImport(kit, { callTower: (...a) => reach.callTower(...a) });
		registerPoolFence(kit, () => (poolEnabled(guiDir) ? pool.refusal() : "the work pool is off on this computer (config.json pool.enabled: false)")); // the guard sb-pool: a pool claim's copy counts only where its claim is held, and its end reaches the pool (pool/fence.ts)
		registerWorkGate(kit, () => runMode.active(), where(env).paneId); // the piece of work a turn takes up, on an unattended machine (workgate.ts)
		registerTicketClaims(kit, () => Boolean(s.remoteOrigin || link.remoteScope() || runMode.active()));
		registerSameWork(kit, () => Boolean(s.remoteOrigin || link.remoteScope() || runMode.active())); // another main has the work of the todo that starts here (samework.ts)
		registerCarry(kit); // the guard sb-carry: a rotation's or a handover's successor imports its predecessor's todos before it creates any (carry.ts)
		const forks = createForks(kit, { holds: holdsTopic, duty: () => mainDuty.now(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), callTower: (...a) => reach.callTower(...a), read: () => reach.read(), post: (...a) => reach.post(...a), refresh: () => capFill.refresh() });
		const pool = createPool(kit, { linked:link.inUse,reportTo:link.reportTo,give:async op=>String((await link.waitOp(op)).text),answer: (p, cwd) => claims.answer(p, cwd), read: reach.read, ask: cfg.ask ?? look?.ask, pull:async(item,device,approve)=>String((await link.waitOp({op:'pool-pull',item,device,approve})).text), priorityProof, duty: () => mainDuty.now(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), topic: (cwd) => topics.current(cwd), attended: () => link.attended(), cars: async () => { if (cars.enabled()) await carRows.refresh(); return riding(); }, push: async (item) => String((await link.waitOp({ op: "pool-push", item })).text) }); // the work pool (docs/specs/2026-12-02-todo-pool.md)
		auto.running(() => runMode.active());
		runKind = () => runMode.kind;
		mainDuty.promptsOff(() => briefing.off());
		mainDuty.onPass(() => { briefing.rebrief(); void presence.publish(); });
		mainDuty.onWrite(({ from, to, why, lead }) => (kit.s.isMain && roles.remember("main"), briefing.rebrief(), void presence.publish(), void digest.note(kit.s.at.workspaceId, `${kit.s.ownName || pi.getSessionName() || kit.me().slice(0, 8)} kind ${from ?? "none"}→${to}${lead ? " (project lead)" : ""}: ${why}`).catch(() => {})));
		look?.holdWhile(() => runMode.mode === "run" || Boolean(pi.getFlag("sb-run")));
		const guard = createGuard(kit, { ...election, openTower: reach.openTower, roles });
		// A join adds the tools of a joined session, and the tools promote through the membership: each is built with the other's hook.
		// The cars' way to the sb server (traincar.ts): the integrator's and the trains' `train_car` tool, added at the join, and the guard's source for notices.
		const cars = carLink(kit), carRows = carRowsOf(kit, cars.enabled); // and where each car of this session is (carrows.ts): the todo panel's probe and /boss cars
		shipRowsOf(kit); // and its ship entries, with their todos
		pi.on("session_start", () => void (kit.s.toolSet ??= { link: link.inUse() && link.attended(), cars: cars.enabled(), carApp: hasIntegrationApp(cfg.cwd()) }));
		let trainGuard: TrainGuard | undefined;
		const addPeer = createPeerTool(kit, { post: reach.post, read: reach.read, openTower: reach.openTower, sync: () => membership.sync(), remote: () => Boolean(link.remoteScope()), sweep: () => void (cfg.ask ?? look?.ask)?.({ cmd: "sweep-parked" }, { start: "never" }).catch(() => {}) }); // call_peer (callpeer.ts)
		const addTrainCar = trainCarTool(kit, () => trainGuard, cars, (text) => reach.callTower(text, undefined, false, "blocked"), () => Boolean(s.isTrain) || (kit.role() === "main" && mainDuty.now() === "integrator"));
		mainDuty.onWrite(addTrainCar.show);
		const membership = createMembership(kit, { presence, election, guard, briefing, roles, mainChanged: () => mainDuty.mainChanged(), openTower: reach.openTower, register: () => (netTools(), s.isTower || (watch.addTool(), ward.addTool(), pair.addTool(), wrap.addTool(), topics.addTool(), forks.addTool()), tools.addPromote(), tools.addDuty(), tools.addHandover(), rotate.addTool(), pool.addTool(), addTrainCar(), addPeer()), onMain: () => { past.onMain(); link.look(); capFill.onMain(); factory.register(); leaveFactory.resume(); }, control: () => control });
		// `look` (above) starts and upgrades the sb server (src/server/) and is the way to it; a session that is no part of that has none.
		const pair = createBossPair(kit, { ask: cfg.ask ?? look?.ask, remote: () => Boolean(link.remoteScope()) }); // boss_pair and board_read's review threads (bosspair.ts)
		const capFill = createCapFill(kit); // a main's capacity facts for the board, and its snoozes (capfill.ts)
		const collect = createAutoCollect(kit, { ask: cfg.ask ?? look?.ask, here: (fn, kind) => host.here(fn, kind), remote: () => Boolean(link.remoteScope()), attended: () => link.attended() });
		const dialogs = countDialogs(pi, now); // the dialogs open here, for the idle messages (opendialogs.ts)
		parkedQuestions(kit, fn => host.here(fn), () => link.attended() && !link.remoteScope() && !dialogs.open(), reach.post, cfg.ask ?? look?.ask);
		const ownCards = createOwnCards(kit, { dialogs, ask: cfg.ask ?? look?.ask, attended: () => link.attended(), remote: () => Boolean(link.remoteScope()), rows: () => (lately(asks.answered()) ? asks.rows() : undefined), refresh: () => asks.refresh(), ownWake: () => wrap.ownWake() }); // this session's open wait cards (owncards.ts)
		const cardDeps = { collect, ask: cfg.ask ?? look?.ask, here: (...run: Parameters<typeof host.here>) => host.here(...run), auto, left: ownCards.left, settled: ownCards.settled } as Parameters<typeof mainWaitAsk>[1];
		const tools = createTools(kit, { ...reach, rides: carRows.rides, mainDuty, leaveFactory: (why, to) => leaveFactory(why, to), priorityProof, promote: membership.promote, digest, closeMain: (query) => control.closeMain(query), closePane: (pane) => control.closePane(pane), deadPanes: () => control.deadPanes(), listen: () => control.register(), accept: (to, active, through) => control.notify(to, { active, through }, 'take-handoff'), blockers: transferring => bridge.turn?.blockers(transferring), link, server: look, retryTower: () => retry.run(() => kit.role() === "main" && !s.remoteOrigin && !link.remoteScope(), turn => ward.owned({ cmd: "main-tower-retry", turn })), capFill, pair, waitAsk: () => mainWaitAsk(kit, cardDeps), cards: ownCards.rows, bossAsk: createBossAsk(kit, { attended: () => link.attended(), remote: () => Boolean(link.remoteScope()) }), topics, forks });
		const capAdjust = createCapAdjustTool({ pi, standing: () => kit.role() === "main" && !s.isTower && !runMode.active() && mainDuty.now() === "standing" && link.inUse() && link.attended(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), ask: (op) => link.waitOp(op) }); // a box's worker cap moved by a standing main (capadjusttool.ts)
		if (link.inUse()) registerJobTool({ pi, env, remote: () => Boolean(s.remoteOrigin || link.remoteScope()), ask: (op) => link.waitOp(op) }); // link_job (link/jobtool.ts), only where Straw Link is set up
		const ship = createShipTool(kit, { remote: () => Boolean(s.remoteOrigin || link.remoteScope()) }); // ship: hands a finished branch to the lane of its repository (shiptool.ts)
		const netTools = () => (tools.addNetTools(), past.addTool(), doctor.addTool(), pool.addTool(), ruleTool.addTool(), ship.addTool(), capAdjust.addTool()); // sb_doctor comes with the net tools: at the join, and to a tower
		const host = createHost(kit, { connected: membership.connected, ask: cfg.ask ?? look?.ask });
		const closeout = mainCloseout(kit, () => host.sessions());
		closeSelf = createClosing(kit, async () => {
			const exit = s.lead && !s.saved.successor ? leaveFactory("the boss closed the lead").then(line => {
				kit.tell(line);
				if (s.lead && !s.stopped) mainDuty.change("standing", "the boss closed the lead", false);
			}, error => kit.tell(String(error), "warning")) : undefined;
			await Promise.allSettled([exit, closeout()]);
		}, (): boolean => wrap.wrappedGuard());
		const control = createCloseMain(kit, { closeSelf, check: bridge.closeCheck, turn: bridge.turn, acceptsAbort: proof => trainGuard?.acceptsAbort(proof) === true });
		const factory = factoryChannel(kit), leaveFactory = factoryExit(kit, reach, factory, () => Boolean(s.remoteOrigin || link.remoteScope()));
		const turn = rowsTurn(), rowsAsk = inTurn(cfg.ask ?? look?.ask, turn); // one `asks-rows` of this session at a time (askrows.ts)
		const wrap = createWrapUp(kit, { past: past.wrap, parked: () => !!parking?.busy(), reportTo:link.reportTo,stopReport:async(device,main,request)=>String((await link.waitOp({op:'report-stop',device,main,request})).text),reach, factory, closeSelf, here: host.here, sentHere: carRows.sentHere,
			questions: async () => {
				const [cards, answer] = await Promise.all([ownCards.list(), rowsAsk?.({ cmd: 'asks-rows', session: kit.me(), close: true }, { start: 'never' }).catch(() => undefined)]);
				return openQuestions(cards.filter(r => r.wait.state === 'open').map(r => r.wait.id), answer);
			}, flushMoves: cwd => pool.flushMoves(cwd, true), blockers: transferring => bridge.turn?.blockers(transferring), duty: () => mainDuty.now(), remote: () => Boolean(link.remoteScope()), attended: () => link.attended(), control, ask: rowsAsk, first: async c => {
			if (!s.isTrain) return await rot.look(c) || !!draining(kit.guiDir,cfg.now()) || await switchReport(kit,c,link.reportTo,wrap.probe,async(handoff,model,check,retained)=>{
				const done=await tools.handover({handoff,reason:'The box duty requested a model switch'},c,model,check,retained);
				return 'main' in done.details?done.details.main:undefined;
			},control.settleSwitch,rot.took) || await ownCards.idle(c) || await claims(c) || remind(c);
			if (!s.closing && c.isIdle() && !c.hasPendingMessages()) trainGuard?.remind(c, content => pi.sendMessage({ customType: "straw-boss-train-step", content, display: true }, { triggerTurn: true }));
			return true;
		} }); // idle wrap-up and boss_wrap (wrapup.ts)
		const rot = createRotationClose(kit, { control, running: transferred => wrap.running(transferred), reach, closeSelf, remote: () => Boolean(link.remoteScope()) }); // an old main closes itself once its successor took over (rotclose.ts)
		const rotate = createMainRotation(kit, { reportTo:link.reportTo,membership, probe: wrap.probe, remote: () => Boolean(link.remoteScope()), topics, forks, parkingBusy: () => parking?.busy() ?? false }, cfg.ask ?? look?.ask); // boss_rotate: a fresh session in this pane, by pi's own newSession (rotate.ts)
		const remind = registerLongRun(kit, { probe: wrap.probe, canAdvise: rotate.canAdviseHandover, ownWake: wrap.ownWake, snoozed: capFill.snoozed, parked: () => !!parking?.busy() }, deps.longRun);
		const asks = askRowsOf(kit, turn), lately = (at: number | undefined) => at !== undefined && now() - at <= STALE_MS;
		const riding = deps.claims?.cars ?? (() => (!cars.enabled() ? [] : lately(carRows.answered()) ? carRows.rows() : undefined)); // this session's cars; undefined while no server says
		const claims = registerClaims(kit, { pool, dialogs, cars: riding, asks: () => (lately(asks.answered()) ? asks.rows() : undefined), write: capFill.claims, before: capFill.before, paused: capFill.paused, ownWake: wrap.ownWake, ask: cfg.ask ?? look?.ask, ...deps.claims }); // claimed work nobody works on (claimlook.ts)
		const watch = createBossWatch(kit, { forward: rot.forward, ask: cfg.ask ?? look?.ask, control, openTower: reach.openTower, remote: () => Boolean(link.remoteScope()), owned: (request) => ward.owned(request) });
		const ward = createWard(kit, { ask: cfg.ask ?? look?.ask, control, openTower: reach.openTower, remote: () => Boolean(link.remoteScope()) }); // sb_ward (wardtool.ts)
		leadTool(kit, { owned: ward.owned, read: reach.read, remote: () => Boolean(link.remoteScope()) });
		registerChatterPromotion(kit, { promote: membership.promote, runActive: () => runMode.active(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), migrate: () => mainDuty.migrate(pi.getSessionName()), kind: () => mainDuty.now() }); // a chatter's first todo makes it the tab's main (chatter.ts), before the plan hint reads that result
		registerSession(kit, { closeSelf, onlyWaits: self => wrap.onlyWaits(self), mainDuty, attended: () => link.attended(), checkModel: createModelCheck(kit, { attended: () => link.attended(), set: capFill.model }), bossTurn: () => priorityProof(undefined) === "boss-turn" /* with no ticket only the boss's own turn proves */, integration: createIntegrationWatch(kit), runMode, briefing, roles, presence, membership, guard, host, reach, digest, control, startTower: createTower(kit, { membership, presence, tools: { ...tools, addNetTools: netTools }, control, digest, roles, reach }) });
		// The boss's rules (docs/specs/2026-12-29-rules.md): the witness of his words, the gate and the text, linked or not; and the tool a main or a tower records them with. After the session's own handlers, which settle the role, and before the slots: a refused call waits for none.
		const topicRepos = (cwd: string) => (topics.current(cwd)?.repos ?? []).filter((r) => isAbsolute(r));
		registerRules(kit, { repos: topicRepos, silent: () => runMode.kind === "ally" });
		const ruleTool = createRuleTool(kit, { ask: cfg.ask ?? look?.ask, card: cardHere(kit, cardDeps), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), repos: topicRepos });
		trainGuard = registerTrainGuard(kit, cars.client, mainDuty);
		registerHookGuard(kit); // skipped git hooks on an unattended box (hookgrants.ts), before the heavy slots: a refused call never waits for one
		registerHeavy(kit, priorityProof, runMode); // heavy-job slots, after the train guard: a train's MonitorCreate is a train gate before this sees it; a tower run of its own passes the line, an ally run waits
		mainDuty.trainOn(() => Boolean(trainGuard)); // a train's todo and MonitorCreate calls, and the integrator's train todos (nothing loads with the merge train off)
		registerDeferred(pi, () => !link.attended() || (kit.role() === 'main' && mainDuty.now() === 'standing'), cfg.env, id => {
			const fork = readFork(forksDir(guiDir), id);
			return Boolean(fork?.origin && fork.source.id === kit.me());
		});
		registerBoss(kit, { collect, mainDuty, leaveFactory, runMode, host, membership, reach, closeSelf, wrap, server: look, paths: createBossPaths(kit, { host, server: look, closeSelf, here: host.here }), doctor, cars: carRows, asks, parking }); // asks: the open questions to the boss, their probe and /boss asks (askrows.ts)
	};
}

/** A headless run (docs/specs/2026-11-23-lite-b2-d-e-f.md §4.4): it claims with its nonce, relays pi's project-trust question to the boss as a dialog (runtrust.ts), and never looks at the server to start or upgrade it. */
function headlessRun(pi: ExtensionAPI, cfg: Config): void {
	const kit = createKit(pi, cfg), link = createLink(kit), look = cfg.server ? createServerLook(kit, cfg.server) : undefined;
	// The trust question waits for the boss up to the dialog's minute on the server (runkids.ts DIALOG_MS), so its request may take that long.
	registerRunTrust(pi, (request) => (look ? look.ask(request, { start: "never", timeoutMs: 75_000 }) : Promise.resolve({ ok: false, error: "no server" })), cfg.env);
	look?.holdWhile(() => true);
	registerHookGuard(kit);
	const mode = createRunMode(kit, look, cfg.runSide, link);
	registerRules(kit, { silent: () => mode.kind === "ally" });
	registerHeavy(kit, undefined, mode); // after the run mode, whose refusals come first: a tower run's heavy commands pass the line and count, an ally run's wait (heavyguard.ts)
}

// Pi can reuse this module across sessions. Pick the host from this invocation's environment.
export default function full(pi: ExtensionAPI) { createStrawBoss()(pi); }

import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { retryTurns } from "./retryturn.ts";
import { startBridge } from "./bridge.ts";
import { registerProgress } from "./activity/progress.ts";
import { interceptUi } from "./intercept.ts";
import { registerDeclined } from "./declined.ts";
import { registerDeliverySeen } from "./deliveryseen.ts";
import { createAuto } from "./auto.ts";
import { serverAsk } from "./autoask.ts";
import { registerBoss } from "./boss.ts";
import { registerChildKind } from "./childkind.ts";
import { createCapFill } from "./capfill.ts";
import { createBriefing } from "./briefing.ts";
import { createBossWatch } from "./bosswatch.ts";
import { createWard } from "./wardtool.ts";
import { createBossAsk } from "./bossask.ts";
import { askRowsOf } from "./askrows.ts";
import { createBossPair } from "./bosspair.ts";
import { createCloseMain } from "./closemain.ts";
import { createDigest } from "./digest.ts";
import { afterExit, createClosing } from "./closing.ts";
import { adoptedSource, mainCloseout } from "./closeout.ts";
import { createElection } from "./election.ts";
import { createIntegrationWatch } from "./integration.ts";
import { createGuard, GUARD_MS, RESTORE_WAIT_MS } from "./guard.ts";
import { openBrowser, VERSION } from "./gui.ts";
import { warmStart } from "./startof.ts";
import { copyText } from "./pairing.ts";
import { type Ask, createHost } from "./host.ts";
import { herdrApi, herdrCall, herdrRun, herdrWorld, socketRun, worldOf } from "./herdr.ts";
import { createLink } from "./link/runtime.ts";
import { createMainDuty } from "./mainduty.ts";
import { createMembership } from "./membership.ts";
import { createPresence } from "./presence.ts";
import { createPeerTool } from "./callpeer.ts";
import { createReach } from "./reach.ts";
import { createRunMode } from "./runmode.ts";
import { createRoles } from "./roles.ts";
import { slotOf } from "./server/record.ts";
import { herdrEvents, herdrWatch } from "./server-watch.ts";
import { registerPaneWarnings } from "./pane-warnings.ts";
import { createServerLook } from "./server-look.ts";
import { registerSession } from "./session.ts";
import { registerDelegated } from "./workercap.ts";
import { createBossPaths } from "./bosspaths.ts";
import { type Config, createKit, type Deps } from "./state.ts";
import { createTools } from "./tools.ts";
import { mainWaitAsk } from "./waitask.ts";
import { createTower } from "./tower.ts";
import { registerTrainGuard, registerTrainSigns, type TrainGuard } from "./trainguard.ts";
import { carLink, trainCarTool } from "./traincar.ts";
import { carRowsOf } from "./carrows.ts";
import { hasIntegrationApp } from "./train/appsconfig.ts";
import { registerTrust } from "./trust/ask.ts";
import { registerRunTrust } from "./trust/runtrust.ts";
import { registerThreadTools } from "./threadtools.ts";
import { createWrapUp } from "./wrapup.ts";
import { createRotationClose } from "./rotclose.ts";
import { createRotate } from "./rotate.ts";
import { registerDoctor } from "./doctorlive.ts";
import { createTopics } from "./topicmain.ts";
import { registerTopicGate } from "./topicgate.ts";
import { registerOwed } from "./owed/main.ts";
import { createForks, registerForkGuard } from "./forkmain.ts";
import { registerForkImport } from "./forkimport.ts";
import { handedTasks, registerCarry } from "./carry.ts";
import { recordTopicInput } from "./topicinput.ts";
import { registerPriority } from "./todoledger.ts";
import { registerLinkGuard } from './pool/linkguard.ts';
import { registerChildPool } from './pool/waittool.ts';
import { createPool } from "./pool/tool.ts";
import { registerChildPoolGuard, registerPoolFence } from "./pool/fence.ts";
import { poolEnabled } from "./pool/store.ts";
import { registerTicketClaims } from "./pool/teamwork.ts";
import { createParking, type Parking } from "./park.ts";
import { createReloadSelf } from "./reloadself.ts";
import { resultDelivery } from "./host/result-delivery.ts";
import { registerHeavy } from "./heavyguard.ts";
import { registerHookGuard } from "./hookgrants.ts";
import { createCapAdjustTool } from "./capadjusttool.ts";
import { linkSetUp, registerJobTool, viaServer } from "./link/jobtool.ts";
import { registerChatterPromotion } from "./chatter.ts";

export type { Deps } from "./state.ts";

const NUDGE_MS = 15_000;
const DETECT_MS = 1_000;
const ADOPT_MS = 2_000;
const INTEGRATION_MS = 20_000;
const JOIN_RETRY_MS = [1_000, 2_000, 5_000, 15_000];

export function createStrawBoss({ run: given, world: reading, api = herdrApi(), call = herdrCall(), copy = copyText, env = process.env, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), promptDir = fileURLToPath(new URL("../prompts", import.meta.url)), openUrl = openBrowser, watch = herdrWatch(), stateDir, autoTower = true, nudgeMs = NUDGE_MS, version = VERSION, guardMs = GUARD_MS, couple = true, events = herdrEvents(), detectMs = DETECT_MS, now = Date.now, later = afterExit, adoptMs = ADOPT_MS, restoreMs = RESTORE_WAIT_MS, integrationMs = INTEGRATION_MS, joinRetryMs = JOIN_RETRY_MS, link, server = given ? null : {}, ask, startRead, runSide, face, cwd = () => process.cwd(), idleLook }: Deps = {}) {
	// A run that is not injected is the real CLI, with its listings over the socket; an injected one answers everything itself, listings included.
	const run = given ?? socketRun(herdrRun, call), world = reading ?? (given ? worldOf(given) : herdrWorld(call));
	const cfg: Config = { run, world, api, call, copy, env, sleep, promptDir, openUrl, watch, stateDir, autoTower, nudgeMs, version, guardMs, couple, events, detectMs, now, later, adoptMs, restoreMs, integrationMs, joinRetryMs, link, server, ask, startRead, runSide, face, cwd, idleLook };
	return function strawBoss(pi: ExtensionAPI): void {
		// Pane-less children still get thread and pool hooks. Headless tower runs load only their run hooks.
		const childPool = env.PI_SUBAGENT_ID && !env.STRAW_BOSS_RUN_NONCE;
		if (env.HERDR_PANE_ID || childPool) registerLinkGuard(pi.events);
		if (env.PI_SUBAGENT_ID) { registerThreadTools(pi, env); if (childPool) { const child = createKit(pi, cfg); registerChildPool(child); registerTicketClaims(child); } }
		if (!env.HERDR_PANE_ID) return void (env.STRAW_BOSS_RUN_NONCE && headlessRun(pi, cfg));
		const kit = createKit(pi, cfg), { s, guiDir } = kit;
		const roles = createRoles(kit);
		if (!env.PI_SUBAGENT_ID) registerTrainSigns(kit, roles); // before even the bridge: pi awaits each session_start handler
		// Closing is this session's own: the GUI asks its bridge, /boss close asks here, and only a session that runs this extension can (not a subagent).
		let closeSelf: ((keepPane: boolean, normal?: import("./closing.ts").NormalEnd) => string | undefined) | undefined;
		// Dialogs go to the GUI in the sb server, whose gui.json (in this session's slot of the state directory) names its intercom session; no hub runs in a session.
		const retry = retryTurns();
		let parking: Parking | undefined; // `/boss park` (park.ts): a session's own subagents, which `/boss park all` reaches through its bridge; a subagent parks none
		const reload = env.PI_SUBAGENT_ID ? undefined : createReloadSelf(kit, { refusal: () => (runMode.active() ? "a tower run loads the new code with its next run" : undefined), changed: () => bridge.sync() }); // the reload pass's in-process path (reloadself.ts), asked through the bridge
		const bridge = startBridge(pi, { todoChanged: () => progress.changed(), verifyRetry: retry.take, env, dir: slotOf(guiDir, env).dir, local: () => undefined, close: (keep) => (closeSelf ? closeSelf(keep) : "A subagent is closed by the session that launched it."), ...(env.PI_SUBAGENT_ID ? {} : { reload, park: (op: "park" | "unpark") => (parking ? parking.run(op) : Promise.reject(new Error("this session parks no subagents"))) }) });
		const progress = registerProgress(kit);
		// Auto mode (auto.ts) is registered first of the guards and holds in every pi in Herdr, subagents included: it follows auto.json, refuses what would wait for the boss, and reaches the server through the session's look, or a plain ask where it has none.
		const declined = registerDeclined(pi); // a cancel with no words may be a slipped Esc (declined.ts), subagents included
		let lookAsk: Ask | undefined, runKind: (() => string | undefined) | undefined; // the session's look at the server and its run's kind, assigned below once the session is no subagent
		const auto = createAuto(kit, { declined, bridge, silent: () => runKind?.() === "ally", ask: cfg.ask ?? ((request, options) => (lookAsk ?? serverAsk(kit))(request, options)) });
		s.autoOn = auto.on;
		registerTrust(pi, kit, undefined, auto.trust); // pi's startup trust question reaches the GUI too, before any session has joined the net (trust/ask.ts), subagents included
		interceptUi(pi, auto); // any extension's select and confirm reach the same bridge, subagents included
		// The doctor (doctorlive.ts): every session in a pane checks its own tools at each session start (a child never warns); /boss doctor goes to the ones that are no child, sb_doctor to the joined ones and the tower.
		const childSubmit = env.PI_SUBAGENT_ID ? recordTopicInput(pi, guiDir, env.HERDR_PANE_ID, "turn-only").takeSubmit : undefined;
		const priorityProof = registerPriority(pi, { childSubmit, handed: c => handedTasks(guiDir, c, (file, to) => adoptedSource(guiDir, file, to)) });
		const doctorDeps = { env, role: () => (env.PI_SUBAGENT_ID ? "child" as const : (kit.role() ?? "none")), tell: kit.tell };
		if (env.PI_SUBAGENT_ID && linkSetUp(cfg.stateDir ?? guiDir, env)) registerJobTool({ pi, env, remote: () => false, ask: viaServer(serverAsk(kit), kit.me) }); // link_job (link/jobtool.ts): a subagent asks the server as its parent would
		if (env.PI_SUBAGENT_ID) return void (registerDoctor(pi, doctorDeps), registerChildKind(pi, env), registerChildPoolGuard(pi), registerDelegated(pi, guiDir, env.PI_SUBAGENT_ID, env.SB_TIER), auto.attach(), registerHookGuard(kit), registerHeavy(kit, priorityProof)); // a child records its role for the net (childkind.ts); its worker launches pass the red gate (workercap.ts); its heavy commands take slots (heavyguard.ts)
		// A pi the sb server started for a tower run (runmode.ts) decides first, at session_start: when it is a run, nothing of the net starts.
		parking = createParking(pi, { tell: kit.tell });
		warmStart(); // Windows tells a process's start time through PowerShell, 2 to 3 s: read this one's now, in the background, so the records written later carry it
		reload?.register(); // the reload pass's own session_start (reloadself.ts), after the train's sign
		resultDelivery(pi); // sb's own steers whose loss leaves the model without a result or a required action are kept until pi delivers them (host/result-delivery.ts); after the train's sign, which must be the first session_start handler
		registerPaneWarnings(kit);
		registerDeliverySeen(pi); // after the train's sign: a second delivery of a tower's send reads as one line, not as the message again (deliveryseen.ts)
		auto.attach(); // the follow of auto.json and its transition come after it
		const doctor = registerDoctor(pi, { ...doctorDeps, run: () => runMode.active() }); // after the train's sign, which no session_start handler may come before; `run` is not the child's (it returns before `runMode` exists)
		const holdsTopic = () => kit.role() === "main" && !s.isTrain && !s.isTower && mainDuty.now() !== "integrator" && !runMode.active();
		const mainDuty = createMainDuty(kit), topics = createTopics(kit, holdsTopic, () => void (kit.role() === "main" && !runMode.active() && mainDuty.migrate(pi.getSessionName()))), link = createLink(kit), briefing = createBriefing(kit, mainDuty), look = cfg.server ? createServerLook(kit, cfg.server) : undefined, runMode = createRunMode(kit, look, cfg.runSide, link), reach = createReach(kit, look), election = createElection(kit), presence = createPresence(kit, mainDuty), digest = createDigest(run, now);
		lookAsk = look?.ask;
		// The topic gate (docs/specs/2026-11-30-topic-mains.md): a tab's main only; a tower, a train, an integrator, a member, and a tower run keep their own rules.
		registerOwed(kit, () => kit.role() === "main" && !runMode.active()); // owed replies (same spec): reminded at the next turn, shown on the board
		registerTopicGate(kit, { topic: (cwd) => topics.current(cwd) }); // topics.current is none for whoever holds no topic
		// boss_fork (docs/specs/2026-11-30-boss-fork.md): the ledger guard that keeps a todo whose child still runs, for every move; the tool, added at the join beside boss_topic; the new main's import.
		registerForkGuard(kit);
		registerForkImport(kit, { callTower: (...a) => reach.callTower(...a) });
		registerPoolFence(kit, () => (poolEnabled(guiDir) ? pool.refusal() : "the work pool is off on this computer (config.json pool.enabled: false)")); // the guard sb-pool: a pool claim's copy counts only where its claim is held, and its end reaches the pool (pool/fence.ts)
		registerTicketClaims(kit, () => Boolean(s.remoteOrigin || link.remoteScope() || runMode.active()));
		registerCarry(kit); // the guard sb-carry: a rotation's or a handover's successor imports its predecessor's todos before it creates any (carry.ts)
		const forks = createForks(kit, { holds: holdsTopic, duty: () => mainDuty.now(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), callTower: (...a) => reach.callTower(...a), read: () => reach.read(), post: (...a) => reach.post(...a), refresh: () => capFill.refresh() });
		const pool = createPool(kit, { ask: cfg.ask ?? look?.ask, pull:async(item,device,approve)=>String((await link.waitOp({op:'pool-pull',item,device,approve})).text), priorityProof, duty: () => mainDuty.now(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), topic: (cwd) => topics.current(cwd), attended: () => link.attended(), push: async (item) => String((await link.waitOp({ op: "pool-push", item })).text) }); // the work pool (docs/specs/2026-12-02-todo-pool.md)
		auto.running(() => runMode.active());
		runKind = () => runMode.kind;
		mainDuty.promptsOff(() => briefing.off());
		mainDuty.onWrite(({ from, to, why }) => (kit.s.isMain && roles.remember("main"), briefing.rebrief(), void presence.publish(), void digest.note(kit.s.at.workspaceId, `${kit.s.ownName || pi.getSessionName() || kit.me().slice(0, 8)} kind ${from ?? "none"}→${to}: ${why}`).catch(() => {})));
		look?.holdWhile(() => runMode.mode === "run" || Boolean(pi.getFlag("sb-run")));
		const guard = createGuard(kit, { ...election, openTower: reach.openTower, roles });
		// A join adds the tools of a joined session, and the tools promote through the membership: each is built with the other's hook.
		// The cars' way to the sb server (traincar.ts): the integrator's and the trains' `train_car` tool, added at the join, and the guard's source for notices.
		const cars = carLink(kit), carRows = carRowsOf(kit, cars.enabled); // and where each car of this session is (carrows.ts): the todo panel's probe and /boss cars
		pi.on("session_start", () => void (kit.s.toolSet ??= { link: link.inUse() && link.attended(), cars: cars.enabled(), carApp: hasIntegrationApp(cfg.cwd()) }));
		let trainGuard: TrainGuard | undefined;
		const addPeer = createPeerTool(kit, { post: reach.post, read: reach.read, openTower: reach.openTower, sync: () => membership.sync() }); // call_peer (callpeer.ts)
		const addTrainCar = trainCarTool(kit, () => trainGuard, cars, (text) => reach.callTower(text, undefined, false, "blocked"));
		const membership = createMembership(kit, { presence, election, guard, briefing, roles, openTower: reach.openTower, register: () => (netTools(), s.isTower || (watch.addTool(), ward.addTool(), pair.addTool(), wrap.addTool(), topics.addTool(), forks.addTool()), tools.addPromote(), tools.addDuty(), tools.addHandover(), rotate.addTool(), pool.addTool(), addTrainCar(), addPeer()), onMain: () => { link.look(); capFill.onMain(); }, control: () => control });
		// `look` (above) starts and upgrades the sb server (src/server/) and is the way to it; a session that is no part of that has none.
		const pair = createBossPair(kit, { ask: cfg.ask ?? look?.ask, remote: () => Boolean(link.remoteScope()) }); // boss_pair and board_read's review threads (bosspair.ts)
		const capFill = createCapFill(kit); // a main's capacity facts for the board, and its snoozes (capfill.ts)
		const tools = createTools(kit, { ...reach, mainDuty, promote: membership.promote, digest, closeMain: (query) => control.closeMain(query), closePane: (pane) => control.closePane(pane), deadPanes: () => control.deadPanes(), listen: () => control.register(), link, server: look, retryTower: () => retry.run(() => kit.role() === "main" && !s.remoteOrigin && !link.remoteScope(), turn => ward.owned({ cmd: "main-tower-retry", turn })), capFill, pair, waitAsk: () => mainWaitAsk(kit, { ask: cfg.ask ?? look?.ask, here: (fn) => host.here(fn), auto }), bossAsk: createBossAsk(kit, { attended: () => link.attended(), remote: () => Boolean(link.remoteScope()) }), topics, forks });
		const capAdjust = createCapAdjustTool({ pi, standing: () => kit.role() === "main" && !s.isTower && !runMode.active() && mainDuty.now() === "standing" && link.inUse() && link.attended(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), ask: (op) => link.waitOp(op) }); // a box's worker cap moved by a standing main (capadjusttool.ts)
		if (link.inUse()) registerJobTool({ pi, env, remote: () => Boolean(s.remoteOrigin || link.remoteScope()), ask: (op) => link.waitOp(op) }); // link_job (link/jobtool.ts), only where Straw Link is set up
		const netTools = () => (tools.addNetTools(), doctor.addTool(), pool.addTool(), capAdjust.addTool()); // sb_doctor comes with the net tools: at the join, and to a tower
		const host = createHost(kit, { connected: membership.connected, ask: cfg.ask ?? look?.ask });
		closeSelf = createClosing(kit, mainCloseout(kit, () => host.sessions())); // a main closed for good stops its unfinished subagent runs with it (closeout.ts)
		const control = createCloseMain(kit, { closeSelf, check: bridge.closeCheck, turn: bridge.turn, acceptsAbort: proof => trainGuard?.acceptsAbort(proof) === true });
		const wrap = createWrapUp(kit, { reach, closeSelf, flushMoves: cwd => pool.flushMoves(cwd, true), blockers: () => bridge.turn?.blockers(), duty: () => mainDuty.now(), remote: () => Boolean(link.remoteScope()), attended: () => link.attended(), control, ask: cfg.ask ?? look?.ask, first: async c => {
			if (!s.isTrain) return rot.look(c);
			if (!s.closing && c.isIdle() && !c.hasPendingMessages()) trainGuard?.remind(c, content => pi.sendMessage({ customType: "straw-boss-train-step", content, display: true }, { triggerTurn: true }));
			return true;
		} }); // idle wrap-up and boss_wrap (wrapup.ts)
		const rot = createRotationClose(kit, { control, running: () => wrap.running(), reach, closeSelf, remote: () => Boolean(link.remoteScope()) }); // an old main closes itself once its successor took over (rotclose.ts)
		const rotate = createRotate(kit, { membership, probe: wrap.probe, remote: () => Boolean(link.remoteScope()), topics, forks }); // boss_rotate: a fresh session in this pane, by pi's own newSession (rotate.ts)
		const watch = createBossWatch(kit, { ask: cfg.ask ?? look?.ask, control, openTower: reach.openTower, remote: () => Boolean(link.remoteScope()), owned: (request) => ward.owned(request) });
		const ward = createWard(kit, { ask: cfg.ask ?? look?.ask, control, openTower: reach.openTower, remote: () => Boolean(link.remoteScope()) }); // sb_ward (wardtool.ts)
		registerChatterPromotion(kit, { promote: membership.promote, runActive: () => runMode.active(), remote: () => Boolean(s.remoteOrigin || link.remoteScope()), migrate: () => mainDuty.migrate(pi.getSessionName()), kind: () => mainDuty.now() }); // a chatter's first todo makes it the tab's main (chatter.ts), before the plan hint reads that result
		registerSession(kit, { mainDuty, attended: () => link.attended(), bossTurn: () => priorityProof(undefined) === "boss-turn" /* with no ticket only the boss's own turn proves */, integration: createIntegrationWatch(kit), runMode, briefing, roles, presence, membership, guard, host, reach, digest, control, startTower: createTower(kit, { membership, presence, tools: { ...tools, addNetTools: netTools }, control, digest, roles, reach }) });
		trainGuard = registerTrainGuard(kit, cars.client, mainDuty);
		registerHookGuard(kit); // skipped git hooks on an unattended box (hookgrants.ts), before the heavy slots: a refused call never waits for one
		registerHeavy(kit, priorityProof, runMode); // heavy-job slots, after the train guard: a train's MonitorCreate is a train gate before this sees it; a tower run of its own passes the line, an ally run waits
		mainDuty.trainOn(() => Boolean(trainGuard)); // a train's todo and MonitorCreate calls, and the integrator's train todos (nothing loads with the merge train off)
		registerBoss(kit, { runMode, host, membership, reach, closeSelf, server: look, paths: createBossPaths(kit, { host, server: look, closeSelf, here: host.here }), doctor, cars: carRows, asks: askRowsOf(kit), parking }); // asks: the open questions to the boss, their probe and /boss asks (askrows.ts)
	};
}

/** A headless run (docs/specs/2026-11-23-lite-b2-d-e-f.md §4.4): it claims with its nonce, relays pi's project-trust question to the boss as a dialog (runtrust.ts), and never looks at the server to start or upgrade it. */
function headlessRun(pi: ExtensionAPI, cfg: Config): void {
	const kit = createKit(pi, cfg), link = createLink(kit), look = cfg.server ? createServerLook(kit, cfg.server) : undefined;
	// The trust question waits for the boss up to the dialog's minute on the server (runkids.ts DIALOG_MS), so its request may take that long.
	registerRunTrust(pi, (request) => (look ? look.ask(request, { start: "never", timeoutMs: 75_000 }) : Promise.resolve({ ok: false, error: "no server" })), cfg.env);
	look?.holdWhile(() => true);
	registerHookGuard(kit);
	registerHeavy(kit, undefined, createRunMode(kit, look, cfg.runSide, link)); // after the run mode, whose refusals come first: a tower run's heavy commands pass the line and count, an ally run's wait (heavyguard.ts)
}

export default createStrawBoss();

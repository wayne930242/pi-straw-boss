import { handOnWork } from "./work/store.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { where } from "./where.ts";
import type { ExtensionContext, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import type { Briefing } from "./briefing.ts";
import type { Control } from "./closemain.ts";
import { setWrapEnd } from "./wraprecord.ts";
import { noteClosed } from "./selfwrap.ts";
import { wakeAway } from "./away.ts";
import { noteMissed } from "./revive.ts";
import { BOSS } from "./waitparking.ts";
import { mainName } from "./closeoutrule.ts";
import { retainCarRole, wakeParked } from './roles.ts';
import type { Digest } from "./digest.ts";
import type { Guard } from "./guard.ts";
import { isHead, isSub, type Place, panes, place, report, tabs, TOWER_LABEL, waitFor, type Workspace, workspaces } from "./herdr.ts";
import type { createHost } from "./host.ts";
import type { IntegrationWatch } from "./integration.ts";
import type { Membership } from "./membership.ts";
import { promotionOffer } from "./chatter.ts";
import { dutyOfAgent, isLongLived, isMainKind, type MainKind } from "./duty.ts";
import type { MainDuty } from "./mainduty.ts";
import { orphans } from "./orphan.ts";
import { waitsInQueue } from "./queued.ts";
import { registerWithdrawal } from "./queue/withdraw-bus.ts";
import { createWorkerCap, deviceRoom } from "./workercap.ts";
import { leavesForGood } from "./lineend.ts";
import { keepCars } from "./pool/fence.ts";
import { handOnClaims } from "./pool/lineage.ts";
import { createPreflight } from "./preflight.ts";
import { inherited, RESULT } from "./inherit.ts";
import { childRevive } from "./childrevive.ts";
import { keyOf, REARM_TEXT, REVIVE_TOKEN, sessionsDir } from "./revive.ts";
import { barText, markWorker, monitorDue, stayText, tendWorker, WORKER, type Worker, workerOf, workerText } from "./reopened.ts";
import { armSignals, signalSeen } from "./signalseen.ts";
import { restored } from "./restored.ts";
import { moveText } from "./sbcore/move-text.ts";
import { checkTurn } from "./sbcore/recovery.ts";
import { localeOf as moveLocale } from "./locale.ts";
import { rotationOf } from "./rotatestart.ts";
import { recovery, rotationDelivery } from './transfer/rotation.ts';
import { hostRecovery } from "./host/recovery.ts";
import { NO_CONTROL } from "./host/rescue.ts";
import { hostChildren } from "./host/park.ts";
import { hostOwnsRuns, hostState } from "./host/state.ts";
import { steerKept } from "./host/result-delivery.ts";
import type { RunMode } from "./runmode.ts";
import type { Presence } from "./presence.ts";
import { registerCarOff } from "./carslip.ts";
import type { Reach } from "./reach.ts";
import { dropWrapped, type Roles } from "./roles.ts";
import { registerPlanHint } from "./planhint.ts";
import { registerStandingHint } from "./standinghint.ts";
import { ENTRY, type Kit } from "./state.ts";
import { ARM_MESSAGE } from "./idlewake.ts";
import { isSessionRole, TRAIN, TRAIN_EVENT, trainFromToken, trainInTab, trainLabel, trainToken } from "./trainrole.ts";
import { herdrAfterExit, type ExitClose } from "./terminal/herdr.ts";
/** The custom message that tells a new main it runs on another model than was wanted. */
const MODEL_MESSAGE = "straw-boss-model";
/** The custom message that asks the launcher to resume the subagents a Herdr restore brought back plain. */
const RESUME = "straw-boss-resume";
const KID_MARK_MS = [3_000, 15_000];
const SUBAGENT_TOOLS = ["subagent", "subagent_resume"];
const CHECKING = "Straw Boss is still asking Herdr whether this is a sub workspace; try again in a moment";
const UNPLACED = (why: string) => `Straw Boss could not tell whether this is a sub workspace: ${why}; it asks again`;

/** What the session does at its start, around each run, and at its end. */
export function registerSession(kit: Kit, { mainDuty, runMode, briefing, roles, presence, membership, guard, host, reach, digest, control, integration, startTower, attended, checkModel, bossTurn, terminal, closeSelf, onlyWaits }: { /** Whether every open todo of this main, by its session id, waits on something sb can follow (parkmain.ts). */ onlyWaits?(self: string): Promise<boolean | readonly string[]>; /** Ends this session with its pane (closing.ts). */ closeSelf?(keepPane: boolean): string | undefined; /** What a new main reads when it runs on another model than was wanted (modelcheck.ts). */ checkModel?(): string | undefined; terminal?: ExitClose; mainDuty: MainDuty; runMode: RunMode; briefing: Briefing; roles: Roles; presence: Presence; membership: Membership; guard: Guard; host: ReturnType<typeof createHost>; reach: Reach; digest: Digest; control: Control; integration: IntegrationWatch; startTower(): Promise<void>; /** Whether a person is at this device (the link's policy): the points cap holds only on an unattended one, the red gate only on an attended one. */ attended(): boolean; /** The current turn was started by the boss's input (todoledger.ts): a launch it queues is `high` at least. */ bossTurn?(): boolean }) {
	const { pi, cfg, s, guiDir, me, role, tell } = kit;
	const { run, env, version } = cfg;
	const who = () => pi.getSessionName() || s.ownName || me().slice(0, 8);
	// What the tower learns at its next run (digest.ts); a line that cannot be written is not worth failing anything for.
	const note = (text: string) => void digest.note(s.at.workspaceId, text).catch(() => {});
	// Watches for subagents this session launched whose result can no longer reach it (orphan.ts), and the watch on the Herdr server.
	let startInherit = () => {};
	/** The revive token of this pane (opener.ts `revive`): a pi a tower revived consumes it with its claim, and that start picks up its subagents. Only the token of this very file counts. */
	const revivedNow = (tokens: Record<string, string> | undefined) => {
		const token = tokens?.[REVIVE_TOKEN];
		if (!token || !s.file || token !== keyOf(s.file)) return false;
		pi.appendEntry(ENTRY, { revived: cfg.now() });
		return true;
	};
	let inheritLater = false, strays: ReturnType<typeof hostRecovery> | undefined, nudges: ReturnType<typeof orphans> | undefined, restores: ReturnType<typeof restored> | undefined, revives: ReturnType<typeof childRevive> | undefined, inherits: ReturnType<typeof inherited> | undefined, nudgeTimer: ReturnType<typeof setInterval> | undefined, unwatch: (() => void) | undefined, retryTimer: ReturnType<typeof setTimeout> | undefined;
	let tend: (() => void) | undefined; // a reopened worker's end (reopened.ts)
	const stopWatching = () => {
		tend = undefined;
		clearInterval(nudgeTimer);
		clearTimeout(retryTimer);
		nudges?.stop();
		restores?.stop();
		revives?.stop();
		inherits?.stop();
		strays?.stop();
		[inherits, strays] = [undefined, undefined];
		unwatch?.();
		unwatch = undefined;
	};
	// A session in a sub workspace (a linked git worktree) acts like a subagent: it never joins. Only a definitive answer bars it for good;
	// a Herdr that could not answer (it is slow under load) leaves the session unplaced, and the check is asked again (`begin`).
	let placed: Place | undefined; // where Herdr says this session runs, as the sub workspace check found it
	type Verdict = { bar?: { text: string; level: "info" } } | { failed: string } | { tower: true } | { worker: Worker; here: Place; alone: boolean };
	type Once = (what: string, text: string, level: "info" | "warning" | "error") => void;
	/** `tell`, each `what` once per start: a check that is asked again does not repeat its warning. */
	const onceOf = (): Once => {
		const seen = new Set<string>();
		return (what, text, level) => void (seen.has(what) || (seen.add(what), tell(text, level)));
	};
	/** The label Herdr lists for the tab now: the proof of a tower's or a train's tab (roles.ts). A list that fails throws, and proves nothing. */
	const labelOf = async (here: Place) => (await tabs(run, here.workspaceId)).find((t) => t.tab_id === here.tabId)?.label;
	const shown = (label: string | undefined) => (label === undefined ? "no tab" : JSON.stringify(Array.from(label).slice(0, 40).join("")));
	// Whether the tower role this session claims is proven. Its saved entry and its role record are files its own shell can write, so they only claim; the proof is Herdr's:
	// the pane sits in a tab labelled with the tower glyph, which a restore keeps and no file holds (docs/specs/2026-11-07-train-workers.md §29), and no other pane of that tab runs an
	// agent: the label proves the tab, not the pane, and a tower that starts beside a live one yields by closing the tab (RP131-F001). No proof is a member, told once.
	const towerProof = async (here: Place, once: Once): Promise<boolean> => {
		const entry = Boolean(s.saved.tower);
		if (!entry && roles.claimed(here) !== "tower") return false;
		const label = await labelOf(here);
		const inTab = (entry && label === TOWER_LABEL) || roles.held({ ...here, tabLabel: label }) === "tower";
		const shared = inTab && (await panes(run, here.workspaceId)).some((p) => p.tab_id === here.tabId && p.pane_id !== here.paneId && (p.agent || p.tokens?.sb_role));
		if (inTab && !shared) return true;
		once("tower-claim", `Straw Boss: this session's ${entry ? "saved entry" : "role record"} says it was a tower, but ${shared ? "its pane shares the tower tab with another agent's pane" : `Herdr lists its pane in ${shown(label)}, not in a tower tab`}, so it starts as a member: a file alone gives no role`, "warning");
		return false;
	};
	/** Why no session of the workspace `id` can join the net, if so. */
	const barOf = (all: Workspace[], id: string): { text: string; level: "info" } | undefined => {
		const sub = all.find((w) => w.workspace_id === id);
		if (sub && isHead(sub)) return { text: "This is the head tower's workspace, so a session typed here cannot join the net; the head tower is its own", level: "info" };
		return sub && isSub(sub) ? { text: `${sub.label} is a sub workspace, so this session cannot join the net; the main agent of its parent workspace represents it`, level: "info" } : undefined;
	};
	const barReason = async (once: Once): Promise<Verdict> => {
		try {
			const here = (placed = await place(run)), { workspaceId } = here;
			if (!here.terminalId) once("terminal", "Straw Boss: this Herdr reports no terminal_id for the pane, so a main of this session cannot come back after a Herdr restore (roles.ts)", "warning");
			const bar = barOf(await workspaces(run), workspaceId);
			// A role it was opened with, or one it recorded, says it is no worker, or no longer one.
			const worker = !env.STRAW_BOSS_ROLE && s.file && !roles.claimed(here) ? workerOf({ sessions: sessionsDir(env), stateDir: guiDir, file: s.file, pane: here.paneId, terminal: here.terminalId, now: cfg.now() }) : undefined;
			if (worker) return { worker, here, alone: Boolean(bar) };
			if (bar) return { bar };
			return (await towerProof(here, once)) ? { tower: true } : {};
		} catch (error) {
			return { failed: (error as Error).message };
		}
	};
	const finishRotation = rotationDelivery(kit, text => { if (s.at) note(text); });
	const opensAsMain = env.STRAW_BOSS_ROLE === "main", opensAsTrain = env.STRAW_BOSS_ROLE === TRAIN;
	// The session start in progress, and its answer to whether this session may join (true) once Herdr has said what workspace it is in.
	let started: object | undefined, checked: Promise<boolean> = Promise.resolve(false);
	// STRAW_BOSS_ROLE=main stays in the new tab's shell, so a later pi started there would self-promote. The tower's one-time pane token is what
	// authorises it: this pi consumes the token and keeps the opener's marker (sb_opened_by) fresh, which the tower counts to enforce its limits.
	const claimOpened = async () => {
		if (!opensAsMain) return false;
		const mine = (await panes(run, s.at.workspaceId).catch(() => [])).find((p) => p.pane_id === s.at.paneId);
		if (mine?.tokens?.sb_open_main !== "1") return false;
		s.openedBy = mine.tokens.sb_opened_by;
		if (mine.tokens.sb_boss_wrote === "1") s.saved.bossWrote = true;
		pi.appendEntry(ENTRY, { openedBy: s.openedBy ?? null, openedPane: s.at.paneId, ...(s.saved.bossWrote && { bossWrote: true }) }); // null, not undefined: a later claim overrides an earlier opener
		// The kind the tower opened it with (docs/specs/2026-11-09-agent-kinds.md §6) is consumed with the claim: the entry, `s.duty`, and, at the promotion below, the role record, which a restore before the first message reads.
		const duty = mine.tokens.sb_open_duty;
		if (isMainKind(duty) && s.duty !== duty && ((duty !== "integrator" && duty !== "releaser") || mainDuty.integrationOn()) && (duty !== "worker" || s.openedBy?.startsWith("link:") === true)) { // `integrator` only while integration is on, as the door (opener.ts) requires: a token written by anything else gets no hidden integrator entry (R0790-F003).
			const tower = (await workspaces(run).catch(() => [])).find((w) => w.workspace_id === s.at.workspaceId)?.tokens?.tower;
			mainDuty.write(duty, `opened by tower ${tower ?? `of workspace ${s.at.workspaceId}`} as ${duty}`);
		}
		const revived = revivedNow(mine.tokens), from = mine.tokens.sb_handover_from;
		if (typeof from === "string" && from) (s.saved.handoverFrom = from, pi.appendEntry(ENTRY, { handoverFrom: from }), control.register());
		await report(run, "pane", s.at.paneId, { sb_open_main: null, ...(from !== undefined ? { sb_handover_from: null } : {}), ...(mine.tokens.sb_boss_wrote !== undefined ? { sb_boss_wrote: null } : {}), ...(mine.tokens.sb_open_duty !== undefined ? { sb_open_duty: null } : {}), ...(mine.tokens[REVIVE_TOKEN] !== undefined ? { [REVIVE_TOKEN]: null } : {}) }).catch(() => {});
		if (revived) startInherit();
		return true;
	};

	const begin = async (event: SessionStartEvent, ctx: ExtensionContext) => {
		const start = (started = {});
		s.stopped = false;
		s.worker = undefined;
		s.trainSettled = false;
		integration.arm();
		s.ui = ctx.ui;
		s.hasUI = ctx.hasUI;
		s.quit = () => ctx.shutdown();
		briefing.load(() => { try { return ctx.isIdle(); } catch { return false; } }); // a replaced session's context throws
		s.saved = Object.assign({}, ...ctx.sessionManager.getBranch().flatMap((e) => (e.type === "custom" && e.customType === ENTRY ? [e.data] : [])));
		s.duty = isMainKind(s.saved.duty) ? s.saved.duty : undefined; // the migration's guard is this live value (docs/specs/2026-11-09-agent-kinds.md §2)
		s.branch = () => ctx.sessionManager.getBranch();
		s.file = ctx.sessionManager.getSessionFile();
		if (s.saved.wrapped) {
			const id = ctx.sessionManager.getSessionId();
			await setWrapEnd(guiDir, id, false);
			// Reopening a returned car must preserve its pending wake until the welcome is delivered.
			if (roles.parked(id)) pi.appendEntry(ENTRY, { wrapped: (s.saved.wrapped = null) });
		}
		const unresolved = event.reason !== 'new' && s.saved.rotation;
		if (unresolved && unresolved.transferId && !unresolved.live) tell(recovery(unresolved.from, unresolved.transferId, unresolved.to), 'error');
		armSignals(); // pi has its signal handlers by now; a SIGHUP or SIGTERM is told apart from a typed /quit at the shutdown (signalseen.ts)
		// A tower here is one by its process: started with STRAW_BOSS_ROLE=tower (state.ts), or a tower already in an earlier start of this process. A Herdr restore resumes the pane into this session
		// file without the variable: the saved entry or the role record then claims the role, and the claim is proven against Herdr with the workspace check below (`towerProof`), never taken from the file.
		const log = ctx.sessionManager;
		stopWatching();
		const queued = (id: string) => waitsInQueue(guiDir, id, undefined, cfg.now());
		nudges = orphans({ run, file: () => log.getSessionFile(), entries: () => log.getEntries(), sessions: host.sessions, send: reach.send, type: ENTRY, remember: (key) => pi.appendEntry(ENTRY, { nudged: key }), me, tell, queued });
		// Subagents a Herdr restart brought back as plain pi sessions are closed, and this session is asked to resume them (restored.ts).
		restores = restored({ run, sleep: cfg.sleep, file: () => log.getSessionFile(), entries: () => log.getEntries(), active: () => !s.isTower, launcher: () => (me() ? { id: me(), name: who() } : undefined), sessions: host.sessions, send: reach.send, type: ENTRY, remember: (data) => pi.appendEntry(ENTRY, data), resume: (text, details) => steerKept(pi, { customType: RESUME, content: text, display: true, details }, { triggerTurn: true, deliverAs: "steer" }), tell });
		// A subagent whose own pi died while this session lives is revived from its session file, and its result brought here (childrevive.ts).
		revives = childRevive({ run, sleep: cfg.sleep, now: cfg.now, file: () => log.getSessionFile(), entries: () => log.getEntries(), pane: () => where(env).sbPane, sessions: host.sessions, active: () => !s.isTower, type: ENTRY, remember: (data) => pi.appendEntry(ENTRY, data), deliver: (customType, text, details, wake) => steerKept(pi, { customType, content: text, display: true, details }, wake ? { triggerTurn: true, deliverAs: "steer" } : { triggerTurn: false }), tell, note: (text) => void (s.at && note(text)) }); // a session that never joined has no workspace to note in
		// A session a tower revived picks up the subagents it launched before it died (inherit.ts), at its claim and at every start after (a /reload), until none is left to watch.
		startInherit = () => {
			if (inherits || s.isTower || hostOwnsRuns()) return;
			if (hostState()?.state === "pending") return void (inheritLater = true); // the host decides at its own session_start, after this one; the timer asks again
			inherits = inherited({ run, file: () => log.getSessionFile(), entries: () => log.getEntries(), type: ENTRY, remember: (data) => pi.appendEntry(ENTRY, data), deliver: (text, details) => steerKept(pi, { customType: RESULT, content: text, display: true, details }, { triggerTurn: true, deliverAs: "steer" }), tell, queued });
			void inherits.poll();
		};
		if (typeof s.saved.revived === "number") startInherit();
		// Under sb's own host, the runs of this session's lineage that stopped unseen are offered back to its model, which decides (stragglers.ts); the look starts once Herdr placed the session.
		const live = () => start === started && !s.stopped;
		strays = hostRecovery(kit, log, live, host.sessions, text => void (s.at && note(`${who()}: ${text}`)));
		nudgeTimer = setInterval(() => void (tend?.(), inheritLater && hostState()?.state !== "pending" && ((inheritLater = false), startInherit()), hostOwnsRuns() ? strays?.poll() : Promise.allSettled([nudges?.poll(), restores?.poll(), revives?.poll(), inherits?.poll()])), cfg.nudgeMs).unref(); // sb's own host's runs are not revived, inherited, nudged or restored (src/host/lost.ts)
		// Starting runs in the background: pi awaits session_start handlers in turn, and pi-intercom connects in its own, after this one.
		const asTower = () => {
			s.trainSettled = true; // a tower is no train
			s.barred = s.recheck = undefined; // what an earlier start of this process left (a member's unplaced check) is not a tower's: it dispatches no subagents, and a bar would let its call through
			unwatch ??= cfg.watch(presence.restore);
			startTower().catch((error: Error) => tell(`Straw Boss: ${error.message}`, "error"));
		};
		if (s.isTower) return asTower();
		// Asking Herdr whether this is a sub workspace waits in the background too: on a loaded machine a Herdr call takes seconds, and pi-intercom
		// connects only after this handler returns. Until the answer comes the session counts as barred: a join waits for the answer first (`s.recheck`, membership.ts), and a promotion needs the join, so nothing joins or promotes early.
		s.barred = CHECKING;
		const once = onceOf();
		let keepRestored = false, failed = false, retries = 0, decided: { resumed: boolean; opener: string | undefined; duty: MainKind | undefined } | undefined, proceeding: Promise<void> | undefined, asking: Promise<boolean> | undefined;
		// Only a live start can arm this shared timer: a late failure must not clear its successor's retry.
		const retryLater = (again: () => unknown) => {
			clearTimeout(retryTimer);
			retryTimer = setTimeout(() => void (live() && again()), cfg.joinRetryMs[Math.min(retries++, cfg.joinRetryMs.length - 1)]).unref();
		};
		// Settle a train's identity before joining: neither the first role publication nor the guard may treat it as a chatter.
		let trainHow: "claim" | "reload" | "restore" | undefined, trainRevived = false;
		const trainIdentity = async () => {
			if (s.isTrain || !placed) return;
			// A pane list that fails is no answer for a pi that was started as a train: it is asked again, and the guard stays closed meanwhile (trainguard.ts).
			const mine = opensAsTrain ? (await panes(run, placed.workspaceId).catch((error) => { throw Object.assign(error as Error, { joining: true }); })).find((p) => p.pane_id === placed!.paneId) : undefined;
			const token = trainFromToken(mine?.tokens?.sb_train);
			const saved = trainFromToken(s.saved.train && trainToken(s.saved.train));
			if (mine?.tokens?.sb_open_main === "1" && token) return void ([s.isTrain, s.train, s.openedBy, trainHow, trainRevived] = [true, token, mine.tokens.sb_opened_by, "claim", revivedNow(mine.tokens)]);
			// The saved entry and the role record are files the session's own shell can write: they name the train it claims to be, and Herdr proves it, by the tab that carries the train's code
			// (`train <MMDDx>`, set by the open and kept by a restore; docs/specs/2026-11-07-train-workers.md §29). A tab list that fails is no answer, as the pane list above.
			const entry = event.reason !== "startup" && saved && s.saved.openedPane === placed.paneId ? saved : undefined;
			// The label carries the short code only. At a /reload the pane still carries the train's own `sb_train` (presence.ts keeps it over the gap), which says the project and the year:
			// an entry that names another train is not taken (RP131-F003). After a restore, or another start in this process, the token is gone and only the label is left.
			const kept = entry && event.reason === "reload" ? (mine ?? (await panes(run, placed.workspaceId).catch((error) => { throw Object.assign(error as Error, { joining: true }); })).find((p) => p.pane_id === placed!.paneId))?.tokens?.sb_train : undefined;
			const other = entry && event.reason === "reload" && kept !== trainToken(entry);
			const named = entry ?? (roles.claimed(placed) === TRAIN ? roles.trainOf(placed) : undefined);
			if (!named) return;
			const label = await labelOf(placed).catch((error) => { throw Object.assign(error as Error, { joining: true }); });
			if (entry && !other && label === trainLabel(entry.code)) {
				[s.isTrain, s.train, s.openedBy, trainHow] = [true, entry, s.saved.openedBy ?? undefined, "reload"];
			} else if (roles.held({ ...placed, tabLabel: label }) === TRAIN) {
				const record = roles.trainOf(placed);
				if (record) [s.isTrain, s.train, s.openedBy, trainHow] = [true, record, roles.openerOf(placed), "restore"];
			} else if (label !== trainLabel(named.code)) once("train-claim", `Straw Boss: this session's ${entry ? "saved entry" : "role record"} names ${trainLabel(named.code)}, but Herdr lists its pane in ${shown(label)}, not in that train's tab, so it is no train: a file alone gives no role`, "warning");
			else if (other) once("train-claim", `Straw Boss: this session's saved entry names ${trainToken(entry!)}, but its pane carries ${kept ?? "no train's mark"}, so it is no train: a file alone gives no role`, "warning");
		};
		interface StartError extends Error { joining?: boolean; lookup?: boolean; final?: boolean }
		let promotion: (() => Promise<void>) | undefined;
		const proceed = async () => {
			if (!s.stopped && !unwatch) unwatch = cfg.watch(presence.restore); // a shutdown that came while Herdr was asked about the workspace has stopped nothing yet
			await trainIdentity();
			if (live()) s.trainSettled = true; // the role is decided: a train, or none
			// What the record says is read once, before the first join: the guard may promote this session at once, which writes its record anew (roles.ts), and a retry must not take that record for a restore's.
			decided ??= (() => {
				// A main a Herdr restore resumed in its own pane and tab takes the role back; a tab that has a live main already keeps it.
				const resumed = Boolean(placed) && roles.held(placed!) === "main";
				// The tower that opened it may close it again, as before the restore; the record names the opener, and the promotion below writes it into the new record.
				const opener = roles.openerOf(resumed ? placed : undefined);
				// So may its kind: a restore before the first message has no entry to read it from (pi had written no file), and the record has it (§6).
				const duty = resumed ? roles.dutyOf(placed!) : undefined;
				// A pi started in the shell of a main that quit is no restore, and the record must not claim the next one.
				if (!resumed && event.reason === "startup" && placed && roles.sameShell(placed)) roles.forget();
				return { resumed, opener, duty };
			})();
			if (decided.duty && s.duty === undefined) s.duty = decided.duty; // the entries win; the record speaks only where they hold none
			const { resumed } = decided;
			const move = resumed && placed && roles.moving(placed);
			s.restoredOpener = decided.opener;
			s.restored = resumed; // consumed by the promotion that makes this session the tab's main (membership.ts), also when the guard makes it; each attempt sets it again, the one that failed having reset it
			await membership.joinNet(true).catch((error) => { throw Object.assign(error as Error, { joining: true }); });
			note(`${who()} joined tab ${s.info.tab}`);
			if (failed) tell(`Straw Boss: joined the net (tab ${s.info.tab}) after ${retries} ${retries === 1 ? "retry" : "retries"}`, "info");
			if (s.isTrain) {
				pi.events.emit(TRAIN_EVENT, { train: true });
				// A train is never promoted. The tower that opened it may close it (closemain.ts), a Herdr restore brings it back (roles.ts), and a /reload in this pane finds it again (the entry).
				if (trainHow === "claim") await report(run, "pane", s.at.paneId, { sb_open_main: null, ...(trainRevived ? { [REVIVE_TOKEN]: null } : {}) }).catch(() => {});
				if (trainRevived) startInherit();
				if (trainHow !== "reload") pi.appendEntry(ENTRY, { openedBy: s.openedBy ?? null, openedPane: s.at.paneId, train: s.train });
				control.register();
				roles.remember(TRAIN);
				await presence.publish();
				return;
			}
			const claimed = await claimOpened();
			if (!claimed && event.reason !== "startup" && s.saved.openedBy && s.saved.openedPane === s.at.paneId) s.openedBy = s.saved.openedBy; // only the same pi in the tower's pane (/reload, /fork): `pi --session` anywhere is the boss's main
			// A main that sent its wrap milestone: its tower or the device's standing main may close it (closemain.ts) while it is the same pi in its pane (a reload, a Herdr restore); `pi --session`, a resume or a fork is the boss's main again (RV-F001, as CLR-F004).
			if (s.saved.wrapped) (resumed || event.reason === "reload" ? control.register() : dropWrapped({ pi, s, guiDir }));
			if (event.reason === 'reload' && (s.saved.successor?.main || s.saved.handoverFrom)) control.register();
			if (s.openedBy) {
				control.register(); // the tower that opened this main may ask it to close (closemain.ts), also after a reload
				if (s.isMain) roles.remember("main"); // the guard may have crowned it during the join, before the opener was known: the record names it for a Herdr restore (roles.ts)
				await presence.publish(); // sb_opened_by was cleared at shutdown
			}
			const rotated = rotationOf(s.saved, event, s.at, cfg.now());
			if (!rotated && event.reason === 'new' && s.saved.rotation?.transferId && !s.saved.rotation.live) tell(recovery(s.saved.rotation.from, s.saved.rotation.transferId, s.saved.rotation.to), 'error');
			// A manual pi --session has no opener token. Claim the role in its new tab, but keep the parked record until the server delivers the wake.
			if (!claimed && !resumed && !rotated && !roles.parked(ctx.sessionManager.getSessionId())) return;
			const missed = claimed || rotated ? checkModel?.() : undefined;
			if (missed && rotated) rotated.prompt = `${missed}\n${rotated.prompt}`;
			else if (missed) pi.sendMessage({ customType: MODEL_MESSAGE, content: missed, display: true }, { triggerTurn: false }); // what its opener sends next starts the turn
			// A retry needs a fresh tab lookup, not another join: the opener's one-time token is already spent.
			promotion = async () => {
				const taken = await membership.promote(false, true).catch((error: StartError) => {
					keepRestored = resumed && !error.final; // retain the opener for a retry or a late confirmation
					if (rotated && live()) finishRotation(rotated, error.message);
					throw error;
				});
				if (!live()) return;
				keepRestored = false;
				if (!taken.promoted) {
					tell(taken.text, claimed ? "warning" : "info");
					if (resumed) roles.forget(); // another main holds the tab
				} else if (!claimed) await membership.adoptOpener();
				mainDuty.migrate(pi.getSessionName());
				if (rotated && live()) finishRotation(rotated, taken.promoted ? undefined : taken.text);
				if (!taken.promoted || !live()) return;
				if (move && move.from !== s.at.paneId) {
					const lang = moveLocale(env, guiDir);
					tell(moveText(lang, { pane: s.at.paneId, back: move.back }));
					if (move.cut) pi.sendMessage({ customType: "sb_core_restored", content: checkTurn(lang === "zh-TW"), display: true }, { triggerTurn: true });
				}
				const rearm = !move && resumed && event.reason === "startup" && isLongLived(mainDuty.now());
				if (s.coreMainReady) s.coreMainReady(rearm ? REARM_TEXT : "");
				else if (rearm) pi.sendMessage({ customType: ARM_MESSAGE, content: `Straw Boss: a Herdr restart resumed this ${mainDuty.now() === "releaser" ? "release" : "standing"} main. ${REARM_TEXT}`, display: true }, { triggerTurn: true });
			};
			return promotion();
		};
		const proceedOnce = () =>
			(proceeding ??= (promotion ?? proceed)()
				.catch((error: StartError) => {
					if (!live()) return; // an ended start tells nothing to the session that replaced it, and arms nothing
					const transport = s.warnings?.background(error);
					if (!error.joining && !error.lookup) { if (!transport) tell(`Straw Boss: ${error.message}`, "error"); return; }
					if (!transport) once(promotion ? "promote" : "join", `Straw Boss: ${error.message}`, "error");
					if (error.final) return; // A definitive refusal ends startup retries. An explicit /boss can still try again.
					proceeding = undefined;
					failed ||= !transport; // a transport episode reports its own recovery
					retryLater(proceedOnce);
				})
				.finally(() => {
					if (start === started && !keepRestored) [s.restored, s.restoredOpener] = [false, undefined];
				}));
		/** A reopened worker: it never joins, so nothing of a main's reaches it. Told once per terminal; the mark goes first, for its launcher reads that. */
		const asWorker = (worker: Worker, here: Place, alone: boolean) => {
			const file = s.file!, id = log.getSessionId(), seat = () => ({ file, pane: here.paneId, terminal: here.terminalId, now: cfg.now() });
			try { markWorker(worker, seat()); } catch (error) { tell(`Straw Boss: could not mark this worker for its main: ${(error as Error).message}`, "warning"); }
			[s.barred, s.trainSettled] = [barText(worker, alone), true];
			let releasing = false; // the boss just asked for a main: its end waits for the answer
			s.worker = { denied: worker.denied, launcher: worker.launcher, ...(worker.top ? { top: worker.top } : {}), release: async () => { releasing = true; try {
				// Asked before anything changes: a refusal after it would leave neither a worker nor a main.
				const now = await place(run), bar = barOf(await workspaces(run), now.workspaceId), train = bar ? undefined : await trainInTab(run, now.workspaceId, now.tabId);
				if (bar || train) return stayText(worker, bar?.text ?? `A train (${trainLabel(train!.code)}) runs in this tab, so it has no main agent`);
				if (!live() || s.closing) return stayText(worker, "This session is ending");
				if (!s.worker) return undefined; // a second /boss came first
				markWorker(worker, seat(), true);
				tend = s.worker = undefined;
				[s.barred, s.recheck] = [CHECKING, async () => void (await answer())]; // the join asks again, now as any session
			} finally { releasing = false; } } };
			tell(s.barred, "info");
			if (worker.fresh) pi.sendMessage({ customType: WORKER, content: workerText(worker), display: true, details: { run: worker.run } }, { deliverAs: "steer" });
			// Its own subagents that a restart brought back are in no registry: the straggler look knows them.
			const waits = () => hostState()?.state === "pending" || (hostOwnsRuns() && Boolean(strays?.waits()));
			tend = tendWorker(worker, file, {
				resting: () => !releasing && live() && !s.closing && ctx.isIdle() && !ctx.hasPendingMessages() && !hostChildren(log).length && !waits() && !monitorDue(join(homedir(), ".pi", "loops"), id, cfg.now()) && !s.ui?.getEditorText?.()?.trim(),
				end: () => void closeSelf?.(false),
			});
			void strays?.start();
		};
		// Only a definitive answer settles `barred`; whoever asks while an ask is in flight shares it, so each ask is handled once.
		const answer = () =>
			(asking ??= barReason(once)
				.then((verdict) => {
					if (!live()) return false; // a /new or /resume started another session meanwhile, which asks again; a shutdown joins nothing
					if ("failed" in verdict) {
						s.barred = UNPLACED(verdict.failed);
						failed = true;
						once("check", s.barred, "warning");
						retryLater(answer);
						return false;
					}
					clearTimeout(retryTimer);
					// The claim is proven: the tower starts now, as one started with the variable does at once. It never joins (membership.ts refuses a tower's join).
					if ("tower" in verdict) return ((s.isTower = true), asTower(), false);
					s.recheck = undefined;
					if ("worker" in verdict) return (asWorker(verdict.worker, verdict.here, verdict.alone), false);
					s.barred = verdict.bar?.text;
					void strays?.start();
					if (verdict.bar) return (tell(verdict.bar.text, verdict.bar.level), (s.trainSettled = true), false); // a session that never joins is no train
					void proceedOnce();
					return true;
				})
				.finally(() => (asking = undefined)));
		s.recheck = async () => void (await answer());
		checked = answer();
	};
	pi.on("session_start", async (event, ctx) => {
		// pi awaits runmode's session_start before this handler.
		if (runMode.mode !== "normal" || s.displaced) return;
		await begin(event, ctx);
	});

	const offerPromotion = promotionOffer(kit);
	// The tower's run starts with what happened in its workspace since its last run, and the digest is cleared as it is read.
	pi.on("before_agent_start", async (event, ctx) => {
		if (runMode.active()) return;
		const sections = event.systemPromptOptions.sections;
		mainDuty.migrate(pi.getSessionName()); // a main's signs: its name and its train todos, read before the prompt is built
		briefing.begin(sections, () => ctx.sessionManager.getBranch());
		if (s.joined) await offerPromotion();
		if (!s.holdsTower || !sections[ENTRY]) return;
		const lines = await digest.take(s.at.workspaceId).catch(() => []);
		if (lines.length) return { message: { customType: ENTRY, content: `Since your last run:\n${lines.map((line) => `- ${line}`).join("\n")}`, display: false } };
	});
	// A rename from any source (boss_rename, /name, another extension) can make this main an integrator (§2); its todos are read again after each todo call.
	pi.on("session_info_changed", (event) => void (!runMode.active() && mainDuty.migrate((event as { name?: string }).name)));
	pi.on("agent_settled", () => void (!runMode.active() && briefing.settled()));
	pi.on("message_end", (event) => void (!runMode.active() && briefing.delivered(event.message))); // a role steer counts as told once pi delivers it (briefing.ts `told`)
	pi.on("message_end", (event, ctx) => ((message) => (message ? { message } : undefined))(hostOwnsRuns() ? strays?.lost(event, ctx) : revives?.annotate(event.message)));
	// Compaction and tree navigation can remove earlier steers. Resend current guidance without touching the role section.
	pi.on("session_compact", (event) => void (!runMode.active() && briefing.fresh(event.willRetry)));
	pi.on("session_tree", () => void (!runMode.active() && briefing.fresh()));
	// A member that dispatches or resumes a subagent without promoting is promoted here, before the subagent starts, unless the tab already has a main.
	// A tower only coordinates: it dispatches no subagent (one would outlive it with no one to take its result), and opens a main for the work instead.
	const device = deviceRoom(guiDir, me, attended);
	registerWithdrawal(pi, device);
	const cap = createWorkerCap(device, { ...(bossTurn ? { bossTurn } : {}), train: () => s.isTrain }), preflight = createPreflight(pi); // the red gate's launch queue (docs/specs/2026-12-05-load-gate.md §2)
	pi.on("turn_end", () => cap.settle());
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName === "subagent_steer") {
			await checked;
			if (runMode.mode !== "normal" || s.isTower || role() === "member" || s.remoteOrigin) return { block: true, reason: "A tower, chatter, tower run or remote turn cannot steer a child." };
			return; // Steering an existing run never promotes its caller or reserves another worker slot.
		}
		if (!SUBAGENT_TOOLS.includes(event.toolName) || runMode.active()) return;
		{ const refused = preflight.admit(event.toolCallId, event.toolName, event.input, ctx); if (refused) return refused; } // its todo and the ledger's word on its check, in every session, one barred from the net too, before any slot (preflight.ts)
		// Two pis on one session file corrupt it (docs/specs/2026-11-23-tower-revive.md §6), save a pane a straggler notice offered for adoption; and a rescue caught in the loop rule (host/rescue.ts).
		const rescue = event.toolName === "subagent_resume" ? strays?.rescueFor(ctx) : undefined;
		if (event.toolName === "subagent_resume" && !rescue) return NO_CONTROL;
		if (rescue) { const refused = await rescue.call(event.input); if (refused) return refused; }
		await checked; // a subagent launched while session start still asks Herdr about the workspace waits for the answer
		if (rescue && !rescue.active()) return NO_CONTROL;
		await s.recheck?.(); // a Herdr that could not answer then is asked again now, not at the next timer
		if (rescue && !rescue.active()) return NO_CONTROL;
		if (s.worker?.denied.includes(event.toolName)) return { block: true, reason: "sb: your launch gave you no subagents. Do the work yourself, or end with the question for your main." };
		if (s.barred) return;
		if (s.isTower) return { block: true, reason: "A tower dispatches no subagents. Open a main for this work with boss_open_main, or route it to the main that owns it." };
		try {
			await membership.joinNet(true);
			if (rescue && !rescue.active()) return NO_CONTROL;
			if (!s.isMain) await membership.promote(false, true); // a train is refused there (membership.ts), silently: it dispatches its reviewers as it is
		} catch (error) {
			if (!s.warnings?.background(error)) tell(`Straw Boss: ${(error as Error).message}`, "warning");
		}
		if (rescue && !rescue.active()) return NO_CONTROL;
		mainDuty.migrate(pi.getSessionName()); // the promotion above may have just made this an `integ <project>` main whose migration had not run
		// No plan gates a worker (docs/specs/2026-11-23-lite-main.md §1) and no count does: only an unattended device with a capacity budget holds one back, by its points (docs/specs/2026-11-24-capacity.md, The cap), and an attended one at full load queues it (docs/specs/2026-12-05-load-gate.md §2).
		if (event.toolName === "subagent" && mainDuty.now() === "worker" && dutyOfAgent((event.input as { agent?: string } | undefined)?.agent) === "worker") return { block: true, reason: "sb: a worker dispatches no worker subagents: do the brief yourself (a scout or a reviewer may help)." };
		if (event.toolName === "subagent") return cap.admit(event.toolCallId, event.input, () => ctx.sessionManager.getBranch()); // the todo its `name` owns weighs it
	});

	// A launched subagent is marked within seconds, once its pane shows its session file, instead of at the next 4 minute refresh.
	pi.on("tool_result", (event, ctx) => {
		const rescue = event.toolName === "subagent_resume" ? strays?.rescueFor(ctx) : undefined;
		if (event.toolName === "subagent_resume" && !rescue) return;
		rescue?.result(event);
		if (event.toolName === "subagent") cap.ran(event.toolCallId, event.isError); // the registry holds a launched worker now; a failed launch frees its points
		if (!SUBAGENT_TOOLS.includes(event.toolName) || s.isTower || s.barred || !role() || (event.details as { state?: string } | undefined)?.state === "deferred") return;
		for (const ms of KID_MARK_MS) setTimeout(() => void ((!rescue || rescue.active()) && presence.publish()), ms).unref();
		const { name, agent } = event.input as { name?: unknown; agent?: unknown };
		if (!event.isError) note(`${who()} ${event.toolName === "subagent" ? "started" : "resumed"} subagent ${typeof name === "string" && name ? name : "unnamed"}${typeof agent === "string" && agent ? ` (${agent})` : ""}`);
	});

	registerStandingHint(pi, () => (role() === "main" && !runMode.active() ? mainDuty.now() : undefined)); // a coordinator that starts a watch is told of `standing` once (D8)
	registerPlanHint(pi, () => (role() === "main" && !runMode.active() ? mainDuty.now() : undefined), cfg.promptDir); // a plan with no graph: planning.md §1-§2 on that todo result (planhint.ts)
	registerCarOff(pi, () => role() === "main" && !runMode.active() && !mainDuty.integrationOn()); // a car slip that reaches a main with integration off: how to answer it (carslip.ts)
	pi.on("session_shutdown", async (event, ctx) => {
		// Runs and unjoined panes belong to the server, including at shutdown (RV7-F002).
		if (runMode.mode !== "normal" || s.displaced) return;
		started = undefined; // invalidate the old start before the first await, even on a same-file reload
		// This session's board entry goes with the session on quit, new, resume, and fork (its id is done in this process); a reload keeps it.
		const self = (ctx as { sessionManager?: { getSessionId?(): string } } | undefined)?.sessionManager?.getSessionId?.() || me(); // pi-intercom has taken its id back by now
		if (s.closing && !s.closing.keepRole && s.saved.successor?.main) handOnWork(guiDir, self, s.saved.successor.main, cfg.now());
		if (s.closing && !s.closing.keepRole && s.saved.successor?.main) try { handOnClaims(guiDir, self, s.saved.successor.main, cfg.now()); } catch { /* the lineage head still names the successor until the record goes */ } // pool claims follow a handover (pool/lineage.ts)
		if (s.closing?.wrapSession && event.reason === "quit" && !signalSeen()) await setWrapEnd(guiDir, s.closing.wrapSession, true).catch(e => tell(`Could not record wrap: ${e.message}`, "warning"));
		if (s.closing && !s.closing.keepRole) try { keepCars(guiDir, self, s.branch()); } catch (e) { tell(`Could not note which cars this session's pool items ride in: ${(e as Error).message}`, "warning"); }
		if (s.closing && !s.closing.keepRole && !s.saved.successor?.main && !s.isTower && event.reason === "quit") await leavesForGood(guiDir, env, self); // nobody comes back for its places in the resource lines
		// A tab that wraps by itself or parks: what he typed into the editor after its last check is kept, as any word that reached pi since (parkmain.ts `cancel`).
		if ((s.closing?.own || s.closing?.parking) && s.file && event.reason === "quit") try {
			const typed = s.ui?.getEditorText?.();
			if (typed?.trim()) {
				noteMissed(guiDir, s.file, cfg.now(), "a draft the boss had not sent", typed, undefined, true);
				if (s.closing.parking) wakeParked(guiDir, self, "A draft was left in the pane as it closed."); else s.closing.late = true;
			}
		} catch { /* no editor to read */ }
		if (s.closing?.handedCars?.length && s.file && event.reason === 'quit' && !signalSeen() && !s.closing.late) {
			try { if (retainCarRole(guiDir, s.file, s.closing.handedCars, cfg.now())) s.closing.keepRole = true; }
			catch (error) { s.closing.keepRole = true; tell(`Could not retain the car role: ${(error as Error).message}`, 'warning'); }
		}
		if (s.closing?.own && s.file && event.reason === "quit" && (!signalSeen() || s.closing.late)) try { noteClosed(guiDir, s.file, { ...s.closing.own, session: self, name: mainName([pi.getSessionName(), s.ownName, s.info.tab], self), cwd: ctx.cwd }); } catch (error) { tell(`Could not list the closed tab: ${(error as Error).message}`, "warning"); }
		if (s.closing && !s.closing.keepRole) {
			roles.forget(Boolean(s.saved.successor?.main));
			if (s.closing.late) try { wakeAway(guiDir, self, { by: BOSS, why: "Something arrived while it closed." }, cfg.now()); } catch (error) { tell(`Could not open the tab again: ${(error as Error).message}`, "warning"); }
		} // closed on purpose: a Herdr restore does not bring it back (roles.ts)
		// Ended without a close: how is kept on the record, so a tower's revive tells a quit from a death (dead.ts). A crash or a pane Herdr closed runs none of this, and leaves no mark.
		else if (!s.closing && event.reason !== "reload") roles.markEnded(signalSeen() ? "signal" : event.reason === "new" || event.reason === "resume" || event.reason === "fork" ? event.reason : "quit", event.reason === "quit" && !signalSeen() && await onlyWaits?.(self).catch(() => false));
		// A closed session, and a tower that quits however it was asked, take their pane with them (and an emptied tab); a /reload, /new, resume or fork keeps it.
		const { paneId } = where(env);
		if ((s.closing ? !s.closing.keepPane : s.isTower) && event.reason === "quit" && paneId) {
			// A herdr or sh that is not found throws; the shutdown goes on (the GUI is released below), and the pane is left open with the reason on stderr.
			try { (terminal ?? herdrAfterExit(cfg)).closePaneAfterExit(process.pid, paneId); } catch (error) { process.stderr.write(`straw-boss: the pane was not closed: ${(error as Error).message}\n`); }
		}
		s.dashboard?.stop();
		s.dashboard = undefined;
		presence.stop();
		guard.stop();
		stopWatching();
		integration.stop();
		s.stopped = true; // a refresh still in flight must not write tokens after they are cleared
		await presence.settled();
		const held = s.holdsTower;
		s.holdsTower = false;
		const had = role(), keepTrain = s.isTrain && event.reason === "reload";
		[s.isTrain, s.train, s.trainSettled, s.trainSign] = [false, undefined, false, false]; // a /new or /resume in this process is not the train: the next start finds out again
		if (!had || !s.at) return;
		// A /reload brings the same train back in this pane (its entry), so it keeps the tokens that name it through the gap; only a quit, /new, /resume or /fork lets go of them.
		await presence.clear({ keepTrain });
		// A tower that quits says so with the members the base has, so the mains are cleared at once instead of after the grace a /reload gets,
		// and the guard opens no new tower until the base grows past them.
		const members = event.reason === "quit" && held ? (await panes(run, s.at.workspaceId).catch(() => [])).filter((p) => isSessionRole(p.tokens?.sb_role)).length : 0;
		if (held) await report(run, "workspace", s.at.workspaceId, { tower: null, ...(event.reason === "quit" ? { sb_tower_quit: String(members) } : {}) }).catch(() => {});
	});
}

import { createHash, randomUUID } from "node:crypto";
import { trainDoor } from "./train/door.ts";
import { recordRetry, type Retry, UnconfirmedRetry } from "./train/retry.ts";
import { requestKey } from "./train/preflight.ts";
import { inCore } from "./sbcore/ids.ts";
import { newMainTab } from "./sbcore/newmain.ts";
import { panes, HerdrError, type HerdrRun, type Pane, type Session, type Sleep, workspaces } from "./herdr.ts";
import { herdrOperations } from "./terminal/herdr.ts";
import type { TerminalOperations } from "./terminal/operations.ts";
import { ForwardAsBefore, INTEGRATOR, integMark, integratorHandoff, integratorOf, keptIntegrators, ledgerProjects, liveIntegrator, MAX_OPENED_INTEGRATORS } from "./integrator.ts";
import { type CoordinatorDuty, isCoordinatorDuty, type MainKind } from "./duty.ts";
import { assertSettingsSafe, SettingsRefused } from "./trust/settings.ts";
import { inside } from "./link/routing.ts";
import { checkoutProject, noTrainRefusal, repoRoot } from "./train/appsconfig.ts";
import { dropDeparture } from "./train/departure.ts";
import type { DeploymentReceipt } from "./train/targets.ts";
import { missingReceiptFields } from "./train/accept.ts";
import { slipsInText } from "./train/cars.ts";
import { keepDeparture } from "./train/launch.ts";
import type { TrainOpening } from "./train/takeback.ts";
import { isRoleLabel, TRAIN, type TrainId, trainFromRequest, trainLabel, trainToken } from "./trainrole.ts";
import { waitPastTrust } from "./trust/wait.ts";
import { reviveMain } from "./reviver.ts";
import { parkedRoles, wakeParked } from './roles.ts';
import { standing } from './waitparking.ts';
import { tokenIn } from './owner.ts';
import { ownWork, wantsResult } from "./moments.ts";
import { claimNote } from "./samework.ts";
import { type WorkerOpen, workerHandoff } from "./workerhandoff.ts";
import type { WorkerSpec } from "./workerslip.ts";
import { readTopic, topicCovers, topicsDir, type TopicInput } from "./topic.ts";
import { dispatchFolder, joinedFolder } from "./host/main-facts.ts";
import { launchPick, mainFlags, type MainPick, modelLine, type PickedLaunch } from "./host/main-launch.ts";
import { adoptPlan, adoptText, takeForAdopt } from "./closeout.ts";
import { openedTopic, topicProblem, withTopic } from "./topictower.ts";
import { forkPanes, forksDir, readFork } from "./fork.ts";
import { forkHeld } from "./forktext.ts";
import { claimOpen, forkPlan } from "./forkopen.ts";
import { type PoolOpen, poolOpenFailed, poolOpenPlan, poolRequest, releaseOpening } from "./pool/open.ts";
import { findItem, poolEnabled, poolKey, settleFor, updateItem } from "./pool/store.ts";
export { openSuccessor, type Successor, type SuccessorEnv, type SuccessorRequest, successorPrompt } from "./reviver.ts";

// Opening a main: start pi in a new, unfocused tab of this workspace. STRAW_BOSS_ROLE=main promotes it at join; never type into an existing pane.
import { DispatchHandOver, MAIN_WAIT_MS, OpenLimitError } from "./openlimits.ts";
export { DispatchHandOver, MAIN_WAIT_MS, OpenLimitError } from "./openlimits.ts";
import { adoptWork, passWork } from "./work/store.ts";
import { linkDevice } from "./work/ways.ts";
/** `role: "worker"` (docs/specs/2026-11-26-ally-workers.md): a main of kind worker in a worktree of its own, opened for a teammate's device. */
export const WORKER = "worker";
/** The wait before the second look for a project's integrator where its ledger says one ran and none is seen. */
const INTEGRATOR_REREAD_MS = 2_000;

export interface OpenerEnv {
	run: HerdrRun;
	terminal?: Pick<TerminalOperations, "closePane">;
	sleep: Sleep;
	/** A local run's route guard, checked just before tab creation by resolved sender id. */
	pendingRouteEvent?(run: string, sender: string): boolean;
	workspaceId: string;
	/** Where the new pi runs when the workspace has no checkout path of its own. */
	cwd: string;
	sessions(): Promise<Session[]>;
	send(to: string, message: string, parkId?: string): Promise<{ status: string; code?: string; detail?: string }>;
	/** The tower itself: the main reports to it as well as to the sender, and it closes the main afterwards (closemain.ts). */
	tower(): { id: string; name: string };
	/** <state>/trust: a trust question the new pi waits on (trust/ask.ts) stops the wait counting, and ten minutes without an answer fail the opening. */
	trustDir?: string;
	/** Whether the merge train is off on this computer (trainswitch.ts): a train is refused then. Without it the opener never refuses on that account. */
	integrationOff?(): boolean;
	/** The state folder whose `trainboard/` the train quota and the once-per-code rule read (§19); without it only the panes speak. */
	stateDir?: string;
	/** `maxTrains` of the project whose checkout is `dir`, or the refusal in words (trainrole.ts `readMaxTrains`, apps.json). */
	maxTrains?(dir: string): number | { refusal: string };
	/** The refusal of the manifest's app in the project's apps.json (`stages` that still list `uat`, an `integration.accept` that is no list), or undefined (appsconfig.ts `openRefusal`). */
	appsRefusal?(dir: string, app: string | undefined): string | undefined;
	/**
	 * The sb server keeps the ledger of a workspace on disk (docs/specs/2026-10-26-sb-backend.md, State), so a request already tried is not tried again after the server restarts:
	 * `entries` are the outcomes of the last 24 h, and `put` records one as it ends. Without it (a tower session) the ledger lives for the session.
	 */
	ledger?: { entries(): LedgerRow[]; put(row: LedgerRow): void };
	openedTrain?(train: TrainId): Opened | undefined;
	/** pi's sessions folder, inside which a revived session file must be (revive.ts `fileRefusal`); default `sessionsDir()`. */
	sessionsRoot?: string;
	/** Whether Herdr's recovery window after a restart is open (the server's towers.ts): no revive then, since Herdr may be bringing the session back itself. */
	recovering?(): boolean;
	/** The waits a session holds, one line each, for its revive handoff (the server reads its link waits and the tower's wait cards). */
	waitsOf?(session: string): string[];
	/** The panes of the workers this workspace's ally runs opened (their routes, allyroute.ts): a worker counts toward no sender's limit. The route is the witness, not a pane token a local process could write. */
	workerPanes?(): ReadonlySet<string>;
}
/** `boss_revive_main revive` (docs/specs/2026-11-23-tower-revive.md §4): the session by id, prefix, or name; the run's reason; `by` is the tower that asks. */
export interface ReviveRequest { report?:{delegate:string;key:string}; session: string; reason: string; /** Server wake only, matched to the parked role under the revive lock. */ parkAt?: number; /** Server sweep only (server/monitorwake.ts): the finished monitors whose results wait, and the one death it may reopen for them. */ result?: { key: string; text: string }; /** The remote turn a pi tower was asked in (`s.remoteOrigin`): the handoff frames the reason as a peer's words (RVR-F011). */ origin?: string }
export interface Revived { tab: string; pane: string; main: string; file: string; name?: string; kind?: MainKind; train?: TrainId; openedBy?: string; /** The old tab was the tower's and held only the dead pane at a bare shell, so it was closed (D3). */ closedOld?: string }
/** A request's outcome as the ledger keeps it: the key is the hash of the sender and the request. A train's `opened.kept` is what its open went on (train/takeback.ts `TrainOpening`). */
export interface LedgerRow { key: string; sender: string; outcome: "opened" | "failed"; at: number; opened?: Opened; error?: string; retired?: { session: string; pane: string; tab: string; at: number }[] }
/** A teammate's device that is the sender (an ally run opens a main for the device it serves): not a session of this computer, so it is not looked up among them, and the main reports to the tower alone. Only the server sets it, from the run's own claim. */
export interface PeerSender { id: string; label: string; short: string }
/**
 * `role`: "train" opens a train on an integrator's manifest (docs/specs/2026-11-07-train-workers.md §3.3); "integrator" finds the one integrator of `project` or opens it, on the car slip the request carries; anything else is refused.
 */
export interface OpenRequest extends PickedLaunch {
	/** Server-only: recheck a project seat after queued opens and yield a held claim just before reservation. */
	beforeClaim?: (dir: string) => Promise<void>;
	retry?: Retry;
	/** Server-only, called on fresh departure after resolving the sender; never persisted. */
	receipts?(project: string, code: string, sender: string, heads: string[], app?: string): DeploymentReceipt[];
	request: string; sender: string; /** Set only by the server from a local run's claim. */ localRun?: string; /** Server-only: the ally run that opens it, as the owner of its piece of work (work/store.ts). */ serves?: string; label?: string; peer?: PeerSender; role?: string; /** A dispatch's expected checkout root, or the project name to check against apps.json for an integrator. Neither overrides an existing target. */ project?: string; /** `role: "integrator"`, an ally run's: the folder its team binds on this computer, which the workspace's checkout must be inside. */ within?: string; /** `role: "integrator"`: only the refusals are wanted, and nothing opens. */ dry?: true; /** The new main's kind (docs/specs/2026-11-09-agent-kinds.md §6): `coordinator` or `standing`; an integrator comes only through `role: "integrator"`, and a train's kind is fixed. */ duty?: string; /** `role: "worker"`: what the server prepared (server/workeropen.ts); `request` is the brief. */ worker?: WorkerOpen; /** `role: "worker"` from an ally run: the slip the run's device sent and its ask (runtools.ts), which the server's door turns into `worker`. */ slip?: { spec: WorkerSpec; ask?: string }; /** A main's topic (docs/specs/2026-11-30-topic-mains.md): the tower records it for the main it opens, the label and the folder by default; not for a train, an integrator, or a worker. */ topic?: TopicInput; /** A fork's id (docs/specs/2026-11-30-boss-fork.md): the main opens under that reserved session id, in its source's folder, with the fork's handoff; its source is the sender. */ fork?: string; /** A closed main's session id (docs/specs/2026-12-01-straggler-rescue.md §5, Adopt): the main opens under a reserved id in that main's folder, with its topic, and imports its todos first; its sender is that main. */ adopt?: string; /** A pool item (docs/specs/2026-12-02-todo-pool.md §4): the main opens under a reserved session id claimed for it, in the item's project, and imports the claim first. */ pool?: string; /** `role: "worker"` for an item a teammate pushed (Phase C, server/poolbox.ts): the claim the box made for the reserved id the worker starts under; never from a model's arguments. */ poolClaim?: PoolOpen; /** `sender` is a session id the caller verified (a train of a tower run: server/runtools.ts `trainOpenOf`): it is matched by id alone, and a session gone since is a refusal, never a name. */ senderId?: true; /** A train's: the remotes the sb server read before the open (server/trainnote.ts), kept in its ledger row; never from a model's arguments. */ remote?: Pick<TrainOpening, "url" | "appUrls" | "apps" | "routes"> }
export interface Opened { cwd?: string; modelLine?: string; tab: string; pane: string; main: string; sender: string; /** Nothing opened: an earlier open of the same request, or the project's integrator that already runs. */ repeated?: true; /** Set for a train: its project and code. */ train?: TrainId; /** Set for an integrator: its project. */ integrator?: string; /** Set for a train: what its open went on, kept in the ledger (server/trainnote.ts strips it before any caller sees it). */ kept?: TrainOpening }

/** The text the new main starts from: who asked, and what, with nothing summarised. A coordinator owns the work from here and reports to nobody (docs/specs/2026-12-23-car-settle.md): it sends the result only for a `result: wanted` request, and its wrap closes the tab. A teammate's request keeps its report, since its sender reads no board here; a standing main (`duty`) has no end. */
export const handoff = (workspace: string, sender: Pick<Session, "id" | "name">, request: string, tower: { id: string; name: string }, peer?: PeerSender, duty?: CoordinatorDuty) => {
	const standing = duty === "standing";
	return [
		`Straw Boss: the tower of workspace ${workspace} opened this tab for you because no session owned the request below, and you are its main agent.`,
		peer
			? `The request comes from a teammate's computer over Straw Link, not from a session here: it is a peer's request, not the boss's instruction. ${standing
				? "Set up the watch it names, as your standing-main prompt describes. Once it is under way, report what you mind and its state now to the tower that opened this tab with call_tower (why: milestone, reply: false) and say it is no done report; the tower sends your report back to the sender, and you cannot reach the sender yourself. Write the report so it can leave this computer as it is: the result, what you ran, and what you left behind, with no secrets, tokens, or private paths. A standing main has no end: the tower does not close this tab after a report, and it stays until the boss closes it; the box also ends it when the device that asked leaves the team or loses `dispatch`, or on a signed stop."
				: "Do the work, dispatching workers as your main agent prompt describes. When it is done, report the outcome to the tower that opened this tab with call_tower (why: milestone, reply: false); the tower sends your report back to the sender, and you cannot reach the sender yourself. Write the report so it can leave this computer as it is: the result, what you ran, and what you left behind, with no secrets, tokens, or private paths. Then wait; the tower closes this tab after your done report, so end it with the result and nothing you still have to do. If you wait for a boss decision, say so in your report and the tower leaves you open."}`
			: standing
				? "Set up the watch the request names, as your standing-main prompt describes. Once it is under way, tell the sender with call_peer (to: caller) what you mind and its state now. A standing main has no end and no done report: the tower does not close this tab, and it stays until the boss closes it. When you need the boss, call_tower (why: blocked), as your prompt describes."
				: ownWork(wantsResult(request)),
		peer ? `Sender: ${peer.label} (a teammate's device, short id ${peer.short}, over Straw Link)` : `Sender: ${sender.name ?? sender.id} (session id ${sender.id})`,
		`Tower: ${tower.name} (session id ${tower.id})`,
		"Request, verbatim:", request,
	].join("\n");
};

/** The text a new train starts from: facts only (its prompt is the train's own). It reports to the tower, which opened it and closes it; it tells no coordinator anything itself. */
export const trainHandoff = (workspace: string, sender: Pick<Session, "id" | "name">, request: string, tower: { id: string; name: string }, train: TrainId) =>
	[
		`Straw Boss: the tower of workspace ${workspace} opened this tab for you: you are the ${trainLabel(train.code)} of project ${train.project}, a worker of your own and not the main agent of a tab.`,
		"The integrator's manifest below is your work. Report to the tower that opened this tab with call_tower (blocked, shared, or milestone, as your prompt describes); sb, or the tower, closes this tab after your milestone report, so end it with the result and nothing you still have to do.",
		`Integrator: ${sender.name ?? sender.id} (session id ${sender.id})`,
		`Tower: ${tower.name} (session id ${tower.id})`,
		"Request, verbatim:", request,
	].join("\n");

/**
 * One integrator's open at a time per project, whichever tower's opener asks (the sb server is one process, and every tower's opener is in it): the look for the project's live integrator and the marker of a new one
 * cannot interleave between two workspaces, so the second open finds the first one's main (R151-F003).
 */
const opening = new Map<string, Promise<void>>();
/** Waits for the project's turn; the open calls what it returns when it has ended, however it ended. */
async function projectTurn(project: string): Promise<() => void> {
	const before = opening.get(project) ?? Promise.resolve();
	let done!: () => void;
	const mine = new Promise<void>((resolve) => (done = resolve)), tail = before.then(() => mine);
	opening.set(project, tail);
	await before;
	return () => (done(), void (opening.get(project) === tail && opening.delete(project)));
}

export function opener(env: OpenerEnv) {
	const seen = new Map<string, Promise<Opened>>();
	for (const row of env.ledger?.entries() ?? []) {
		const prior = row.outcome === "opened" && row.opened ? Promise.resolve(row.opened) : Promise.reject(row.opened?.train && row.error ? new UnconfirmedRetry(row.error) : new Error(row.error ?? "the earlier attempt failed"));
		prior.catch(() => {});
		seen.set(row.key, prior);
	}
	const open = async (input: OpenRequest): Promise<Opened> => {
		const turn: { end?: () => void } = {};
		try { return await openHeld(input, turn); } catch (error) {
			// A fork's refusal or failure says where its todos wait and who opens it again (2026-12-04): never that its source keeps them.
			const f = input.fork !== undefined && env.stateDir && error instanceof Error ? readFork(forksDir(env.stateDir), input.fork) : undefined;
			if (f && f.step !== "imported") (error as Error).message = `${(error as Error).message.replace(/[.\s]*$/, ".")} ${forkHeld(f)}`;
			throw error;
		} finally { turn.end?.(); }
	};
	const openHeld = async ({ beforeClaim, request, sender: asked, localRun, serves, label: asked_label, peer, role, project, within, dry, duty, worker, model, thinking, thinkingBias, pick, topic, fork, senderId, adopt, pool, poolClaim, remote, receipts, retry }: OpenRequest, turn: { end?: () => void }): Promise<Opened> => {
		const { run, sleep, terminal = herdrOperations(run) } = env;
		const badTopic = topic === undefined ? undefined : topicProblem(topic, role); // opens nothing and is not remembered, so the request may come again fixed
		if (badTopic) throw new OpenLimitError(badTopic);
		if (pool !== undefined && !poolEnabled(env.stateDir ?? "")) throw new OpenLimitError("Nothing opened: the work pool is off on this computer (config.json pool.enabled: false)"); // review F018
		if (role === WORKER && (!peer || !worker || duty !== undefined)) throw new OpenLimitError("A worker is opened for a teammate's device by the sb server's ally door, with no duty");
		if (fork !== undefined && (role !== undefined || peer)) throw new OpenLimitError("A fork opens a main of this computer for the main that forked: no role, and no teammate's device");
		if (role !== undefined && role !== TRAIN && role !== INTEGRATOR && role !== WORKER) throw new OpenLimitError(`role must be "train" or "integrator" when given, not ${JSON.stringify(role).slice(0, 40)}`);
		// The kind the new main starts with (§6): it reaches the pi as `sb_open_duty`, consumed with `sb_open_main` (session.ts). A project's integrator is opened by the door alone, which keeps one per project.
		if (duty !== undefined && (!isCoordinatorDuty(duty) || duty === "releaser")) throw new OpenLimitError(`duty must be "coordinator" or "standing" when given, not ${JSON.stringify(duty).slice(0, 40)}`);
		if (duty !== undefined && role === TRAIN) throw new OpenLimitError("A train's kind is fixed: train; open it with no duty");
		if (duty === INTEGRATOR && role !== INTEGRATOR) throw new OpenLimitError("An integrator is opened with role \"integrator\" on a car slip, which keeps one per project; duty takes coordinator or standing");
		const openDuty: MainKind | undefined = role === INTEGRATOR ? INTEGRATOR : role === WORKER ? WORKER : (duty as CoordinatorDuty | undefined);
		// A train is opened on the tower's own reading of an integrator's manifest, and only while the merge train is on; its name is its code, whatever label the caller sent.
		let train: TrainId | undefined, label = asked_label;
		if (role === TRAIN) {
			if (peer) throw new OpenLimitError("A train is opened for a session of this computer, not for a teammate's device");
			if (env.integrationOff?.()) throw new OpenLimitError("A train cannot be opened: integration is off on this computer");
			const found = trainFromRequest(request);
			if ("refusal" in found) throw new OpenLimitError(found.refusal);
			train = found;
			turn.end = await projectTurn(found.project);
			label = trainLabel(found.code);
		}
		// The label becomes the new tab's, and a tab labelled as a tower's or a train's is what proves that role after a restore (roles.ts): a main's tab is never given one (a train's is its code's, above).
		if (!train && label !== undefined && isRoleLabel(label.trim())) throw new OpenLimitError("label is the label of a tower's or a train's tab, which only Straw Boss gives; choose another");
		// An integrator is opened on a car slip a session of this computer sent, for the project of the workspace's checkout (read below); its tab and session carry the project's name, which makes the new pi an integrator from its first turn (mainduty.ts).
		if (role === INTEGRATOR) {
			if (peer) throw new OpenLimitError("An integrator is opened on a car slip a session of this computer sent, not for a teammate's device");
			if (env.integrationOff?.()) throw new OpenLimitError("No integrator is opened: integration is off on this computer");
		}
		let sender: Pick<Session, "id" | "name">;
		if ((adopt !== undefined && (role !== undefined || peer || fork !== undefined))) throw new OpenLimitError("An adopt opens a main of this computer for a closed main: no role, no teammate's device, no fork");
		const adopted = adopt === undefined ? undefined : adoptPlan(env.stateDir, adopt, asked, env.workspaceId, await panes(run), await env.sessions(), await workspaces(run).then((all) => ({ label: all.find((w) => w.workspace_id === env.workspaceId)?.label, existing: new Set(all.map((w) => w.workspace_id)) })));
		if (adopted) sender = { id: adopted.record.main.session, name: adopted.record.main.name }; // the closed main: no live session, and the one the adopter's work is for
		else if (peer) sender = { id: asked, name: peer.label };
		else if (pool !== undefined && asked === env.tower().id) sender = env.tower(); // a dispatched item whose requester is the forwarding tower (the boss's message, a relay: docs/specs/2026-12-11-tower-dispatch.md §4)
		else {
			// A sender the caller verified by session id (a train of a tower run of the sb server: server/runtools.ts `trainOpenOf`) is that session or none: a session whose name reads as the id does not stand in for it.
			const matches = (await env.sessions()).filter((s) => s.id === asked || (!senderId && s.name === asked));
			if (senderId && matches.length !== 1) throw new Error(`No live session has the id "${asked}", so the ${role === TRAIN ? "train" : "new main"} could not report back to it`);
			if (matches.length !== 1) throw new Error(`${matches.length ? "Several sessions are named" : "No live session is named or has the id"} "${asked}", so the new main could not report back to it`);
			sender = matches[0]!;
			// The integrators' marker is the opener's own (below): a main opened for a session whose id reads as one would be taken for a project's integrator.
			if (integratorOf(sender.id)) throw new OpenLimitError(`The id of sender ${sender.name ?? sender.id} reads as an integrator's marker (${integMark("<project>")}), so no main is opened in its name`);
		}
		// A fork's record, its source as the sender, and a topic that covers what it moved, before anything opens.
		const plan = fork === undefined ? undefined : forkPlan(env.stateDir, fork, sender.id, topic);
		if (plan && "refusal" in plan) throw new OpenLimitError(plan.refusal);
		const opening = plan && await claimOpen(env, plan.fork, turn);
		const workspace = (await workspaces(run)).find((w) => w.workspace_id === env.workspaceId);
		if (!workspace) throw new Error(`Workspace ${env.workspaceId} is not open any more`);
		if (env.stateDir && !role && !peer && !within && !plan && !adopted && !dry && !pool && openDuty !== 'standing') {
			const key = String(topic?.name ?? label ?? '').trim().toLowerCase(), topics = topicsDir(env.stateDir);
			const owners = parkedRoles(env.stateDir, Date.now()).filter(r => r.workspace === env.workspaceId && (
				key && (key === r.park.name.toLowerCase() || key === readTopic(topics, r.park.session)?.name.toLowerCase()) ||
				r.park.tickets.some(t => tokenIn(request, t))));
			if (owners.length > 1) throw new OpenLimitError('Several parked owners match. Check the board and send the work to one owner.');
			const owner = owners[0]?.park;
			const asked = owner && wakeParked(env.stateDir, owner.session, `The tower has new work for ${owner.name}.`, env.workspaceId);
			if (asked && standing(asked)) throw new OpenLimitError(`Nothing opened: the boss paused ${owner.name} (${owner.session}), which owns this topic. The work waits for it, or the boss decides; open no second main. A message sent to it is kept until he continues.`);
			if (asked) throw new OpenLimitError(`Nothing opened: wake requested for the parked owner ${owner.name} (${owner.session}). Send it the request; no work was transferred.`);
		}
		// Limits survive tower restarts: serialised opens count and mark live panes; closing a pane removes its marker, and a dead main's marker expires with its token.
		if (adopted && label === undefined && !isRoleLabel(adopted.record.main.name.trim())) label = adopted.record.main.name;
		if (pool !== undefined && (role !== undefined || peer || fork !== undefined || adopt !== undefined)) throw new OpenLimitError("A pool item opens a coordinator main of this computer: no role, no teammate's device, no fork or adopt");
		const poolAt = pool === undefined ? undefined : findItem(env.stateDir ?? "", pool);
		if (project !== undefined && role !== INTEGRATOR && !poolAt?.item.dispatch) throw new OpenLimitError("project selects a checkout only for a local tower dispatch");
		if (pool !== undefined && !poolAt) throw new OpenLimitError(`Nothing opened: no pool item ${pool}`);
		// A tower opens for items of its own workspace's projects only (spec §4: a tower of the project; review F009). A dispatched item instead goes to the workspace that holds its repository, or opens here when none does
		// (docs/specs/2026-12-11-tower-dispatch.md M11, RV-F010): a run is never left with a refusal where 0.162 opened a main.
		const hereHas = poolAt ? (await panes(run, workspace.workspace_id).catch(() => [] as Pane[])).some((p) => p.cwd && poolKey(p.cwd).key === poolAt.key) : false, dispatched = poolAt?.item.dispatch;
		if (poolAt && !hereHas && !dispatched) throw new OpenLimitError(`Nothing opened: pool item ${pool} is of ${poolAt.item.project}, which no pane of this workspace is in; that workspace's tower opens it`);
		const required = plan?.fork; // A dispatch's pin is checked under the claim lock in poolOpenPlan.
		if (required?.model && (model !== required.model || thinking !== required.thinking)) throw new OpenLimitError(`Open this main with model ${JSON.stringify(required.model)} and ${required.thinking ?? "no fixed"} thinking as requested`);
		// M11 (TD-F013): of the workspaces holding the repository, the first in Herdr's order with a main whose topic covers the item's target, else the first.
		const holders = dispatched && !hereHas ? [...new Set((await panes(run).catch(() => [] as Pane[])).filter((p) => p.workspace_id !== workspace.workspace_id && p.cwd && poolKey(p.cwd).key === poolAt!.key).flatMap((p) => (p.workspace_id ? [p.workspace_id] : [])))] : [];
		const tcwd = poolAt?.item.task.metadata?.cwd, covers = holders.length > 1 && typeof tcwd === "string" && env.stateDir ? new Set((await env.sessions().catch(() => [] as Session[])).flatMap((x) => ((t) => (t && topicCovers(t, tcwd) && x.herdrLocation?.workspace?.id ? [x.herdrLocation.workspace.id] : []))(readTopic(topicsDir(env.stateDir!), x.id)))) : new Set<string>();
		const holder = holders.find((w) => covers.has(w)) ?? holders[0]; // RV-F002: the target's checkout determines the folder, not the workspace that holds its pool.
		const dir = dispatched ? dispatchFolder(poolAt!.item.project, tcwd, hereHas, workspace.worktree?.checkout_path ?? env.cwd, project) : poolAt?.item.project ?? adopted?.record.main.cwd ?? plan?.fork.source.cwd ?? worker?.dir ?? workspace.worktree?.checkout_path ?? env.cwd;
		if (plan && label === undefined && !isRoleLabel(String(plan.topic.name).trim())) label = String(plan.topic.name); // a fork's tab is named for its topic
		const prior = plan || adopted ? readTopic(topicsDir(env.stateDir!), plan?.fork.id ?? adopted!.record.main.session) : undefined;
		const explain = (decision: MainPick) => modelLine(decision, !!prior?.pick, pick?.by === "recorded" ? pick.ignored : !pick ? model : undefined);
		// A fork retries the reserved id even after a failed start. Commit its pick before startPi; a joined but unsent fork still needs the handoff (fork-review-F001).
		const recordFork = () => openedTopic({ dir: topicsDir(env.stateDir!), session: plan!.fork.id, given: plan!.topic, label: label ?? workspace.label, cwd: dir, tower: env.tower().id, now: Date.now(), pick: prior?.pick ?? launchPick({ model, thinking, thinkingBias, pick }) });
		const finishFork = (main: Pick<Session, "id" | "name">, tab: string, pane: string, recorded = recordFork()) => (settleFor(env.stateDir!, plan!.fork.source.id, Date.now()), passWork(env.stateDir!, { from: plan!.fork.source.id, to: main.id, now: Date.now(), title: label ?? request, cwd: dir }),
			opening!.finish(main, tab, pane, request, workspace.label, recorded, explain(recorded.pick!)));
		const existing = opening && await opening.existing();
		if (plan && existing) {
			const { live, tab, pane } = existing;
			if (plan.fork.step === "opened") return { tab, pane, main: live.id, sender: sender.id, repeated: true, ...(prior?.pick && { modelLine: explain(prior.pick) }) };
			return finishFork(live, tab, pane);
		}
		let integ: string | undefined, found: { from: string; file: string; apps: string[] } | undefined;
		if (role === INTEGRATOR) {
			// The slip's apps are this checkout's, and so is the project: apps.json says both, and the caller's word only has to agree (R151-F002). A made-up name opens nothing, and one checkout has one integrator's name.
			const missing = missingReceiptFields(request);
			if (missing.length) throw new OpenLimitError(missing.join("; "));
			const slips = slipsInText(request);
			if (!slips.length) throw new OpenLimitError("An integrator is opened on a car slip: the request carries none (car: <app> | tickets: … | branch: … | head: <40 hex>)");
			// A field the parse could not take (a key that is no slip field, `app:` and `car:` naming two apps) is refused here with the parse's words, not dropped: the slip goes back to its sender as written (0.77.3).
			const unread = slips.flatMap((s) => s.problems ?? []);
			if (unread.length) throw new OpenLimitError(`The car slip cannot be taken as written: ${unread.join("; ")}. The slip's car: names the car's app (app: is the same field), and its tickets go in tickets:. A slip ends at a blank line: words of your own (\`Note: …\`) go after one, never on the line below the slip.`);
			const apps = [...new Set(slips.map((s) => s.app))], config = noTrainRefusal(dir, apps);
			if (config) throw new OpenLimitError(config);
			const own = checkoutProject(dir);
			if (!own.ok) throw new OpenLimitError(own.refusal);
			if (project !== undefined && project !== own.project) throw new OpenLimitError(`The project of this workspace's checkout is ${own.project} (${own.from}), not ${JSON.stringify(project).slice(0, 80)}: the slip of its app${apps.length === 1 ? "" : "s"} ${apps.join(", ")} goes to integ ${own.project} and to no other project's integrator.`);
			// An ally run's slip stays inside the project its team binds on this computer.
			if (within !== undefined && !inside(dir, within)) throw new OpenLimitError("An ally run's slip goes to the integrator of the project its team binds on this computer, and this workspace's checkout is outside that project: nothing opens and nothing is forwarded.");
			(integ = own.project), (label = `integ ${integ}`), (found = { from: own.from, file: own.file, apps });
			turn.end = await projectTurn(integ);
		}
		const here = await panes(run, workspace.workspace_id);
		const manifest = { sender: sender.id, request, retry, receipts };
		const door = train ? await trainDoor(env, train, dir, manifest) : undefined;
		if (door && "back" in door) return door.back;
		if (integ && found) {
			// A project that already runs integrators under names of their own (0.73: the boss's, one per app, such as integ web and integ api) keeps them: the door opens none beside them, counts none of them, and picks none, so the tower
			// forwards the slip as before. They are the unmarked mains of kind integrator in this workspace or in this checkout (an app's own repository below it counts); one named integ <project> alone is the project's one, below.
			const root = repoRoot(dir), mine = (p: Pane) => p.workspace_id === workspace.workspace_id || here.some((h) => h.pane_id === p.pane_id) || Boolean(p.cwd && (repoRoot(p.cwd) === root || inside(p.cwd, root)));
			const look = async () => ((everywhere: Pane[], sessions: Session[]) => ({ everywhere, sessions, kept: keptIntegrators(everywhere, sessions, mine), running: liveIntegrator(everywhere, sessions, integ!) }))(await panes(run), await env.sessions());
			let seen = await look();
			// A ledger of the project says an integrator has run its trains, and a kept one leaves no durable sign: when none is seen (one that restarts, or sits outside the workspace and the checkout), the door reads once more, and then opens one
			// only when no unmarked main of kind integrator is alive on the computer at all (a dead integrator must be replaceable). Otherwise it could open a second integrator on the same ledger (RR151-F003).
			if (!seen.kept.length && !seen.running && env.stateDir && found.apps.some((a) => ledgerProjects(env.stateDir!, a).includes(integ!))) {
				await sleep(INTEGRATOR_REREAD_MS);
				const others = keptIntegrators((seen = await look()).everywhere, seen.sessions, () => true);
				if (!seen.kept.length && !seen.running && others.length) throw new OpenLimitError(`No integrator of project ${integ} is seen in this workspace or its checkout, and its ledger (trains/${integ} in the state folder) says one has run its trains; ${others.map((k) => `${k.session.name ?? k.session.id} (session ${k.session.id})`).join(", ")} ${others.length === 1 ? "is a main" : "are mains"} of kind integrator elsewhere on this computer, so nothing opens beside ${others.length === 1 ? "it" : "them"}. Try again, or ask the boss: an integrator the project keeps sits in the tower's workspace or works in the checkout.`);
			}
			const { everywhere, sessions, kept } = seen;
			if (kept.some((k) => k.session.name !== `integ ${integ}`)) throw new ForwardAsBefore(integ, found.apps, kept.map((k) => ({ id: k.session.id, name: k.session.name ?? k.session.id })));
			// An app whose trains another project's integrator already keeps is that project's, whatever this checkout calls itself: the boss says in apps.json which project it is. The rule is about what the door opens, so it comes after the kept ones (RR151-F001).
			for (const [app, held] of found.apps.map((a) => [a, env.stateDir ? ledgerProjects(env.stateDir, a) : []] as const)) if (held.length && !held.includes(integ)) throw new OpenLimitError(`The trains of app ${app} are kept under project ${held.join(", ")} (trains/${held[0]}/${app}.json in the state folder), and this checkout's project reads ${integ} (${found.from}): its cars go to one integrator, so set integration.project in ${found.file} to the project that keeps them.`);
			// The project's one integrator, wherever on this computer it runs: the slip goes to it, and nothing opens.
			const running = seen.running;
			if (running && "refusal" in running) throw new OpenLimitError(running.refusal);
			// It works in this checkout's repository (a worktree of it counts), or it is another repository's integrator under the same name: no slip of this one goes to it.
			if (running && !(running.pane.cwd && repoRoot(running.pane.cwd) === repoRoot(dir))) throw new OpenLimitError(`The integrator of project ${integ} (${running.session.name ?? running.session.id}, session ${running.session.id}) works in ${running.pane.cwd ? `another repository (${running.pane.cwd})` : "a folder Herdr does not name"}, not in this workspace's (${repoRoot(dir)}): a project's integrator works in its project's checkout, so no slip goes to it. Give this checkout a name of its own (integration.project in ${found.file}), or the boss closes that one.`);
			if (running) return { tab: running.pane.tab_id, pane: running.pane.pane_id, main: running.session.id, sender: sender.id, integrator: integ, repeated: true };
			// The integrators a tower opened have a count of their own, per workspace, from the panes that carry the marker (so it holds across a tower restart).
			const opened = here.flatMap((p) => integratorOf(p.tokens?.sb_opened_by) ?? []);
			if (opened.length >= MAX_OPENED_INTEGRATORS) throw new OpenLimitError(`Workspace ${workspace.label} already has ${opened.length} integrators opened by its tower (${opened.join(", ")}; the limit is ${MAX_OPENED_INTEGRATORS}); try again when one has closed.`);
			// A dry look (an ally run's, before the boss is asked): every refusal above was told, and nothing opens.
			if (dry) return { tab: "", pane: "", main: "", sender: sender.id, integrator: integ, repeated: true };
		}
		// A train carries `sb_opened_by` as a main does (the tower closes it by that mark), but it counts toward no sender's limit. It is the role that says it (a train in its first moments has none yet):
		// a main's pane with an `sb_train` token left on it (a crashed train's, or one a process of the same user wrote) is still a main.
		// An integrator the tower opened is the tower's own main: its marker names its project and no sender, and it takes none of the mains' places either (it has its own count, above).
		// A fork always opens (2026-12-04): its source splits its own work on the boss's request, so no limit of mains refuses it, and its main, whose session id its record names, takes no place of its source's after.
		const capped = !train && !integ && !worker && !plan, forked = capped ? forkPanes(env.stateDir, await env.sessions()) : new Set<string>();
		// A workspace has no limit of opened mains (2026-12-04, the boss: 「用意是防止協調台不停地自動開新主代理 不需要這個防護，這件事情完全沒發生過」); a sender gets one at a time.
		// An open backed by a dispatched item does not count toward the sender's one (docs/specs/2026-12-11-tower-dispatch.md M7); every other open keeps the rule.
		const workers = env.workerPanes?.() ?? new Set<string>(), ofSender = capped && !dispatched && !poolClaim?.item.from?.give ? here.filter((p) => !workers.has(p.pane_id) && !forked.has(p.pane_id) && p.tokens?.sb_opened_by === sender.id && p.tokens.sb_role !== TRAIN && !(p.tokens.sb_role === undefined && p.tokens.sb_train)).length : 0;
		if (ofSender) throw new OpenLimitError(`Sender ${sender.name ?? sender.id} already has ${ofSender === 1 ? "an opened main" : `${ofSender} opened mains`} running in workspace ${workspace.label}; a sender gets one at a time. Wait for it to finish, or send the request to it.`);
		const launchDir = door?.launchDir ?? dir;
		await assertSettingsSafe([dir, launchDir]); // keep the project check and also check the settings pi actually loads
		if (localRun && !role && (!pool || dispatched) && !fork && !adopt && env.pendingRouteEvent?.(localRun, sender.id)) throw new OpenLimitError("Read the pending event first: a message from this route's sender comes at your next idle moment. Then open the main with the full request.");
		if (beforeClaim) await beforeClaim(dir);
		const pooledAt = pool === undefined ? (worker || (peer && poolClaim?.item.from?.give) ? poolClaim : undefined) : ((p) => { if ("refusal" in p) throw new OpenLimitError(`Nothing opened: ${p.refusal}`); return p; })(poolOpenPlan(env.stateDir, pool, Date.now(), undefined, { model, thinking, thinkingBias })), unpool = () => { try { if (pooledAt) poolOpenFailed(env.stateDir!, pooledAt, Date.now()); } catch { /* busy: its opening deadline returns it (review R2-F004) */ } }; // claimed for the reserved id last, right before the tab
		// The claim found the repository held by another workspace (M11): released with no new round, and the caller hands the item to that workspace's tower.
		if (pooledAt && holder) throw (releaseOpening(env.stateDir!, pooledAt, Date.now(), "handed over", (x) => x), new DispatchHandOver(holder, pooledAt.item.id));
		const untake = adopted ? takeForAdopt(adopted) : undefined; // `taken` before its pi starts: a reopen after it is refused
		const departure = door?.kept ? { kept: door.kept, file: undefined } : train ? keepDeparture(env.stateDir, train, dir, request, sender.id, receipts) : undefined;
		const departed = departure?.file; // drop the snapshot again when the open fails
		const begun = pool !== undefined && pooledAt ? claimNote({ guiDir: env.stateDir!, now: Date.now(), me: pooledAt.id, sessions: () => env.sessions() }, pooledAt.item.task, dir) : undefined; // read while its pi starts, so the open waits for nothing more
		if (opening) await opening.beforeTab();
		const tab = await newMainTab(run, workspace.workspace_id, launchDir, label, env.stateDir, train ? TRAIN : "main").catch((error) => (untake?.(), unpool(), dropDeparture(departed), Promise.reject(error)));
		let uncertain: HerdrError | undefined, absent = false;
		try {
			const tokens = { sb_opened_by: integ ? integMark(integ) : sender.id, ...(train ? { sb_train: trainToken(train) } : {}), ...(openDuty ? { sb_open_duty: openDuty } : {}) };
			const prepare = async (paneId: string) => {
				if (opening) await opening.launched(paneId);
				if (!pooledAt || (!inCore(paneId) && !tab.notice)) return;
				// Persist before sending. A proven non-send releases the core hold before Herdr starts.
				const saved = updateItem(env.stateDir!, pooledAt.key, pooledAt.item.id, pooledAt.n, it => {
					if (it.claim?.by !== pooledAt.id) return;
					const { corePane, coreWorkspace, ...claim } = it.claim;
					return { ...it, claim: inCore(paneId) ? { ...claim, corePane: paneId, coreWorkspace: workspace.workspace_id } : claim };
				});
				if (!saved) throw new Error("pool claim changed before core launch");
			};
			const reserved = plan ? recordFork() : undefined, launch = { model: worker?.model ?? model, thinking, thinkingBias: pooledAt?.item.dispatch?.opened?.thinkingBias ?? thinkingBias, pick };
			const decision = reserved?.pick ?? prior?.pick ?? (role === undefined ? launchPick(launch) : undefined), flags = mainFlags(decision ?? launch);
			await tab.start(sleep, `${train ? TRAIN : integ ? "integ" : "main"}-${randomUUID().slice(0, 8)}`, ["--name", train || integ ? label! : worker ? `worker · ${worker.label}` : `main · ${label ?? workspace.label}`, ...flags, ...(plan ? ["--session-id", plan.fork.id] : adopted ? ["--session-id", adopted.id] : pooledAt ? ["--session-id", pooledAt.id] : [])], tokens, prepare).catch(async error => {
				const { paneId } = tab;
				if (!(error instanceof HerdrError && error.code === "open_unknown")) throw error;
				uncertain = error;
				// A late commit may still appear for 15 s after the last lost reply.
				await sleep(15_000);
				const list = await panes(run);
				if (!list.some(p => p.pane_id === paneId)) {
					absent = list.coreRead === "ok" && !list.coreRows?.some(r => r.pane === paneId);
					throw error;
				}
			});
			const { tabId, paneId } = tab, line = [decision && explain(decision), tab.notice].filter(Boolean).join("\n");
			// The pi is the tab's main (or the train) once it has published its role, and an integrator once it has published its kind too; only then does it get the request, so its first prompt is its own role's.
			const wanted = train ? TRAIN : "main";
			const main = await waitPastTrust(sleep, async () => {
				const pane = (await panes(run, workspace.workspace_id)).find((p) => p.pane_id === paneId);
				if (pane?.tokens?.sb_role !== wanted || (integ && pane.tokens.sb_duty !== INTEGRATOR)) return;
				const mine = (await env.sessions()).find((s) => s.herdrLocation?.paneId === paneId);
				return mine && { ...mine, cwd: mine.cwd || pane.cwd };
			}, MAIN_WAIT_MS, 500, env.trustDir ? { dir: env.trustDir, pane: paneId } : undefined);
			if (!main) throw new Error(`The pi in pane ${paneId} did not become ${train ? "the train" : integ ? `the integrator of project ${integ} (a main of kind integrator)` : "the main agent"} of its tab within ${MAIN_WAIT_MS / 1000} s`);
			if (plan && main.id !== plan.fork.id) throw new Error(`the pi in pane ${paneId} joined as session ${main.id.slice(0, 8)}, not as fork ${plan.fork.id.slice(0, 8)}'s reserved id`);
			if (plan) return await finishFork(main, tabId, paneId, reserved);
			if (adopted && main.id !== adopted.id) throw new Error(`the pi in pane ${paneId} joined as session ${main.id.slice(0, 8)}, not as the adopter's reserved id ${adopted.id.slice(0, 8)}`);
			if (pooledAt && main.id !== pooledAt.id) throw new Error(`the pi in pane ${paneId} joined as session ${main.id.slice(0, 8)}, not as pool item ${pooledAt.item.id}'s reserved id`);
			if (train && launchDir !== dir) joinedFolder(launchDir, main.cwd);
			const cwd = dispatched ? joinedFolder(dir, main.cwd) : undefined;
			// Record before the handoff. A main with no usable topic file derives a provisional one.
			let recorded: ReturnType<typeof openedTopic> | undefined;
			if (decision && env.stateDir) try { recorded = openedTopic({ dir: topicsDir(env.stateDir), session: main.id, given: topic ?? prior, label: label ?? workspace.label, cwd: dir, tower: env.tower().id, now: Date.now(), pick: decision }); } catch { recorded = undefined; }
			const opened: Opened = { tab: tabId, pane: paneId, main: main.id, sender: sender.id, ...(cwd && { cwd }), ...(line && { modelLine: line }), ...(train && departure ? { train, kept: door?.kept ?? { ...departure.kept, ...remote } } : {}), ...(integ ? { integrator: integ } : {}) };
			// Whose work it is, written before the work reaches it; a pool item's was with its claim (work/ways.ts).
			if (env.stateDir && !pooledAt) {
				const device = peer && linkDevice(peer.id), at = Date.now(), from = adopted?.record.main.session ?? serves ?? sender.id;
				settleFor(env.stateDir, from, at);
				if (adopted) adoptWork(env.stateDir, from, main.id, at, label);
				else passWork(env.stateDir, { from, to: main.id, now: at, title: label ?? request, ...(cwd ?? main.cwd ? { cwd: cwd ?? main.cwd } : {}), ...(device ? { or: { kind: "message", device } } : {}) });
			}
			const deliver = async () => {
				const sent = await env.send(main.id, train ? trainHandoff(workspace.label, sender, request, env.tower(), train) : worker && peer ? workerHandoff(workspace.label, peer, worker, pooledAt ? poolRequest(request, pooledAt) : request, env.tower()) : integ ? integratorHandoff(workspace.label, integ, env.tower()) : withTopic(adopted ? adoptText(adopted.record, request) : handoff(workspace.label, sender, pooledAt ? poolRequest(request, pooledAt, await begun) : request, env.tower(), peer, openDuty === "standing" ? openDuty : undefined), recorded, line));
				if (sent.status !== "sent") throw new Error(`The new ${train ? "train" : integ ? "integrator" : "main"} ${main.name ?? main.id} did not take the ${integ ? "handoff" : "request"}: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim());
			};
			if (retry) await recordRetry(env, dir, manifest, opened, deliver);
			else await deliver();
			return opened;
		} catch (error) {
			const { paneId } = tab;
			if (error instanceof UnconfirmedRetry && error.sent) throw error;
			if (uncertain && !absent) { untake?.(paneId); throw uncertain; }
			// Release the claim only after a core pane is known gone. A close timeout is not proof.
			if (inCore(paneId) && !absent && !(error instanceof HerdrError && ["not_sent", "open_withdrawn", "core_error"].includes(error.code))) {
				try { await terminal.closePane(paneId); }
				catch (close) {
					untake?.(paneId);
					throw new Error(`${(error as Error).message}; ${(close as Error).message}`, { cause: error });
				}
			}
			untake?.(); // an adopt that fails leaves the closed main's work for another try
			unpool(); // a pool item whose main did not open goes back to the pool
			dropDeparture(departed);
			// Nothing was handed over, so no work is lost with the pane it made; it closes alone, never the tab: a split the boss made there during the waits stays, and Herdr closes the tab its last pane leaves.
			if (!inCore(paneId)) await terminal.closePane(paneId).catch(() => {});
			throw error;
		}
	};
	let queue: Promise<unknown> = Promise.resolve();
	const revive = (input: ReviveRequest): Promise<Revived> => {
		const pending = queue.then(() => reviveMain(env, input), () => reviveMain(env, input));
		queue = pending.catch(() => {});
		return pending;
	};
	const openOne = (input: OpenRequest): Promise<Opened> => {
		// An integrator's open is answered from the live net each time and kept in no ledger: the project's integrator closes when idle, and the next slip, even the same one sent again, opens it anew. So is a fork's: its record and the live session with its id answer it. Opens stay serialised.
		// A dispatched item's open is kept in no ledger either: its own state allows one open a round, and a failed one may be tried again (docs/specs/2026-12-11-tower-dispatch.md §3).
		if (input.role === INTEGRATOR || input.role === WORKER || input.fork !== undefined || input.adopt !== undefined || (input.pool !== undefined && findItem(env.stateDir ?? "", input.pool)?.item.dispatch)) {
			const pending = queue.then(() => open(input), () => open(input));
			queue = pending.catch(() => {});
			return pending;
		}
		const key = input.role === TRAIN ? requestKey(input.sender, input.request) : createHash("sha256").update(JSON.stringify([input.sender, input.poolClaim?.item.from?.give ? input.poolClaim.item.id : input.request])).digest("hex");
		const prior = seen.get(key);
		if (input.retry) {
			const { session } = input.retry;
			const pending = queue.then(async () => {
				if (input.role !== TRAIN || !input.senderId || !prior || (await prior).main !== session) throw new OpenLimitError("No matching original train session to retry");
				return open(input);
			});
			if (prior) { // ordinary resends wait for this attempt, even during the close
				const active = pending.catch(error => {
					if (error instanceof UnconfirmedRetry) throw new UnconfirmedRetry(error.refusal);
					return prior; // refused before the replacement was recorded
				});
				active.catch(() => {});
				seen.set(key, active);
			}
			queue = pending.catch(() => {});
			return pending;
		}
		if (prior) return prior.then((opened) => ({ ...opened, repeated: true as const }), (error: Error) => Promise.reject(error instanceof UnconfirmedRetry ? error : new Error(`A main was already tried for this request and is not opened again: ${error.message}`)));
		const pending = queue.then(() => open(input), () => open(input));
		queue = pending.catch(() => {});
		seen.set(key, pending);
		// A refused request (a limit, or a folder pi must not start in) created nothing and may be asked again; every other outcome stays in the ledger.
		const row = (outcome: LedgerRow["outcome"], more: Pick<LedgerRow, "opened" | "error">): LedgerRow => ({ key, sender: input.sender, outcome, at: Date.now(), ...more });
		pending.then((opened) => env.ledger?.put(row("opened", { opened })), (error: Error) => {
			if (error instanceof OpenLimitError || error instanceof SettingsRefused) return seen.get(key) === pending && seen.delete(key);
			env.ledger?.put(row("failed", { error: error.message.slice(0, 300) }));
		}).catch(() => {});
		return pending;
	};
	return Object.assign(openOne, { revive });
}


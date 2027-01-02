import { cardWaits } from "./waitlist.ts";
import { pastWriter } from '../past/store.ts';
import { phrase } from "./phrase.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { allyLabel } from "../boardauto.ts";
import { panes, workspaces } from "../herdr.ts";
import { inside } from "../link/routing.ts";
import { type HeadlessDeps, headlessConfig } from "./headless.ts";
import { createHeadlessKit, type IntercomLike } from "./kit.ts";
import type { HerdrWatch } from "../server-watch.ts";
import { alive as pidAlive, type Run } from "../remote.ts";
import { birthsFor, rememberStart, sameNow, startedLater, startOf as processStartOf } from "../startof.ts";
import { AclError, applyAcl, awaitAclMarker } from "./acl.ts";
import { createGuiLink, elsewhereLink, type GuiLink, inProcessLink, NO_LINK } from "../link/guiport.ts";
import { herdrListens, intercomOf, RESTART_EVERY_MS, runsAs, serverEnv } from "./client.ts";
import { serverAttention } from "./attention.ts";
import { createAllows } from "./allows.ts";
import {readCaps} from '../capacity.ts';
import {reportChildren} from './gives.ts';
import {handleOf} from './unitstop.ts';
import {reportCloseRefusal} from '../pool/give.ts';
import {devicePool} from '../pool/store.ts';
import {boxLook,pickupOn} from './boxlook.ts';
import { dismissReport } from './boxnight.ts';
import { boxSampler } from './boxreports.ts';
import { tellVia } from "./boardpanel.ts";
import { allyPort } from "./allyport.ts";
import { placeOf, poolSink } from "./poolwire.ts";
import { createPoolBox, NoTowerYet } from "./poolbox.ts";
import { createAsks } from "./asks.ts";
import { startSign } from "./linesign.ts";
import { placeWords, queuedIn, readQueues } from "../queued.ts";
import { startLines } from "./linewatch.ts";
import { type LoanDeps, startLoans } from "./loans.ts";
import { createPush, type PushDeps } from "./push.ts";
import { startLinkWaits, type WaitsHub } from "./linkwaitsops.ts";
import { cliBeside, createGuiHost, spawnRestart } from "./guihost.ts";
import { runningTrains, trainsRefusal } from "./restartguard.ts";
import { createCostMeter, loopLag } from "./costmeter.ts";
import { dropReason, type IntercomModule, loadIntercom, LoaderError } from "./intercom.ts";
import { DialogForwarder } from "../link/dialogs-out.ts";
import { dispatcherLookup, unitLabel } from "./dispatcher.ts";
import { towerOpener } from "./opentower.ts";
import type { PruneStart } from "./stateprune.ts";
import { startPrunes } from "./worktreeprunedaily.ts";
import { type Every, startArchiver } from "./trainarchive.ts";
import { integrationOff } from "../trainswitch.ts";
import { noteKeys } from "../work/store.ts";
import { type Machines, startMachines } from "./machineswire.ts";
import { createLedgerSweep, type LedgerSweepOptions } from "./ledgersweep.ts";
import { createLinkService, type LinkService, operateGranted, type ServiceDeps } from "../link/service.ts";
import { boxesOf, createOperateHost, type OperateHost } from "./operatehost.ts";
import { operateOff } from "./operateoff.ts";
import { operateWire, type OperateWire } from "./operatewire.ts";
import { createLog, tailLog } from "./log.ts";
import { type Cars, carsReply, startCars } from "./carops.ts";
import { answerForPeer, ownerAnswer, type OwnerOps, ownerReply } from "./ownerops.ts";
import { reviewOpenRules, ruleReply } from "./ruleops.ts";
import { type ShipHost, shipReply, startShip } from "./shiphost.ts";
import { localeOf } from "../locale.ts";
import { claimsReply } from "./claimops.ts";
import { type AskOps, startAsks } from "./askops.ts";
import { lineageHead } from "../pool/lineage.ts";
import { procsReply, startProcs, type StartProcs } from "./procsops.ts";
import { socketProcessReader } from "../terminal/herdr-processes.ts";
import { createMover, moveNotice } from "./movehost.ts";
import { reloadReply, startReloads } from "./reloadwire.ts";
import type { ReloadPasses } from "./reloadpass.ts";
import { type StartWatches, startWatches, type WatchRoutes, watchReply } from "./watchesops.ts";
import { type StartThreads, startThreads, threadReply } from "./threadsops.ts";
import { startStall, type StartStall } from "./stallops.ts";
import { createMainActivity, startCap, workerPointsOf } from "./capops.ts";
import { reportWatch, startAutoWatch, type StartWatch } from "./watchops.ts";
import { gateRun, ownToken, type RunInfo } from "./rungate.ts";
import type { ServerTools } from "./runtools.ts";
import {
	clearStartError, type Detach, fileOf, prepareSlot, readRecord, restartingNow, type ServerRecord, serverId, type Slot, TOUCH_MS, towerId, updateRecord, writeRecord, writeStartError,
} from "./record.ts";
import { AFTER, endpointFor, helloOf, listenControl, newSecret, PROTOCOL, type Reply, type Request } from "./socket.ts";
import { promptCommand } from "./standing.ts";
import { UnitReporter, runNotice } from "../link/unitstatus.ts";
import { mainsOf, type MainFact } from "./unitstop.ts";
import { addExpect, readNotes } from "./towerrunstore.ts";
import { addEntry } from "./logbook.ts";
import { createTowers } from "./towers.ts";
import type { Towers, TowersOptions } from "./towertypes.ts";
import { headCommand, holdSheetReply, markWaitAnswered } from "./headcmds.ts";
import { requesterFrom } from "../autostate.ts";
import { rotations } from "../rotationmarks.ts";
import { createAutoMode } from "./automode.ts";
import { deviceTicks } from "./autosleep.ts";
import { createAutoFollower } from "./autofollow.ts";
import { autoPanel, autoReply } from "./autoops.ts";
import { type AutoRound, roundReply } from "./autoround.ts";
import { startRound } from "./roundwire.ts";
import { createBackstop } from "./autoback.ts";
import { headSeam } from "./headnet.ts";
import { towerPanel } from "./towerpanel.ts";
import { runsStopMs } from "./runcore.ts";
import { bossDoor, entryReply, withLines } from "./entrycmds.ts";
import { DRAIN_MS } from "./runkids.ts";
import { askRefused, doorOf } from "./waitpress.ts";
import { readTowerRuns } from "./towerruns.ts";
import { packageRoot, VERSION } from "./version.ts";

// The sb server process (docs/specs/2026-10-26-sb-backend.md). It owns the control socket and `server.json`, holds an intercom session of its own through the headless kit, and
// runs the GUI and towers. The primary server also runs the Straw Link holder (link/service.ts) and answers its `link` requests.

/** The exit code of a `serve` server that was asked to restart: a supervisor (launchd `KeepAlive`, systemd `Restart=on-failure`) starts it again. */
export const SERVE_RESTART_CODE = 75;
/** Exit codes: 0 done, 3 the server cannot run (tsx or pi-intercom missing, the Windows ACL). */
export const EXIT_CANNOT_RUN = 3;
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];
const BROKER_MS = 5000, HERDR_GONE_MS = 60_000, HERDR_POLL_MS = 5000, LEAVE_MS = 2000, GUI_LEAVE_MS = 6000, LINK_MS = 3000, LINK_STOP_MS = 4000;
/** The client the kit starts with, before the first connection: not connected to anything, so the GUI can be built (and answer its page) while the broker is still starting. */
const OFFLINE: IntercomLike = {
	sessionId: null, isConnected: () => false, supportsFeature: () => false, connect: async () => { throw new Error("pi-intercom is not connected"); }, disconnect: async () => {},
	listSessions: async () => { throw new Error("pi-intercom is not connected"); }, send: async () => { throw new Error("pi-intercom is not connected"); }, updatePresence() {}, updateExtensionCapabilities() {},
	sendExtensionMessage() { throw new Error("pi-intercom is not connected"); }, onBrokerMessage: () => () => {}, on() { return OFFLINE; },
};

export interface ServerOptions {
	slot: Slot;
	env: NodeJS.ProcessEnv;
	mode: "detached" | "serve";
	/** Who started it, for `restarting.by` and the log. */
	by: string;
	version?: string;
	root?: string;
	platform?: NodeJS.Platform;
	pid?: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	alive?: (pid: number) => boolean;
	startOf?: (pid: number) => string | undefined;
	/** The birth of a process (procs/birth.ts); not read by default when a test replaces `startOf`. */
	birthOf?: (pid: number) => string | undefined;
	/** This process's start time, as the record carries it. */
	started?: () => Promise<string | undefined>;
	/** Checks that tsx and pi-intercom are there and returns the way to the broker; throws a LoaderError. */
	intercom?: () => Promise<IntercomModule>;
	/** Sets and checks the Windows ACL of the state directory; the same PowerShell start tells this process's start time (the second argument is its pid). */
	acl?: (dir: string, pid: number) => Promise<{ started?: string } | void>;
	/** Makes the slot's folder ready before the first file is created in it (on Windows, protects the state folder); `prepareSlot` by default. */
	prepare?: (slot: Slot, ms?: number) => void;
	/** Windows: the token of the file where the process that started this server left the ACL check (`--acl-token`); with it the server waits for that check and reads it instead of making its own. */
	aclToken?: string;
	/** Waits for and verifies that check (`awaitAclMarker` by default). */
	marker?: (dir: string, token: string, pid: number) => Promise<{ started?: string } | void>;
	/** How the starter started this process (Windows): through WMI, or by a plain spawn after a failure; kept in the record, so `status` and `up` can say so. */
	detach?: { via: Detach; failure?: string };
	/** The GUI the server serves (guihost.ts); `false` serves none (the tests of the process itself). `link`, `bundle`, `tailscale`, and `bindWaitMs` replace the machine's. */
	gui?: false | { link?: GuiLink; bundle?: string; tailscale?: Run; bindWaitMs?: number; /** Wi-Fi access's seams (tests): see lanhost.ts. */ lan?: import("./lanhost.ts").LanSeams; /** Another process's start time as the hand-over of the GUI asks for it, and how long it waits (tests; the process's own `startedLater` and 6 s by default). */ startedLater?: (pid: number) => Promise<string | undefined>; startWaitMs?: number; /** Called when a GUI request waits for a rotation in flight (tests). */ waiting?: () => void; /** Asks for a restart as the page's button does; the real one starts `cli.mjs restart`. */ restart?: (reason: string) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>; /** The load, the clock and the writer check of the trains' reading (tests; trainyard.ts). */ trainyard?: import("./guihost.ts").GuiHostOptions["trainyard"] };
	/** Listens here instead of at `endpointFor` (tests: a server that models Windows on another platform has no pipe namespace, and its random pipe name would be a socket file in the folder the test runs in). */
	endpoint?: string;
	herdrUp?: () => Promise<boolean>;
	/** How often the dialog forwarder and the unit reporter look (default 15 s; a test shortens it). */
	unitsMs?: number;
	/** Test seams for the daily cleanup and morning head event. */
	prune?: Pick<PruneStart, "alive" | "every">;
	/** How the look for finished trains is repeated (trainarchive.ts; tests). */
	archiveEvery?: Every;
	ledgerSweep?: Pick<LedgerSweepOptions, "every" | "exec">;
	watch?: HerdrWatch;
	herdr?: HeadlessDeps;
	/** Shared by the tower service and the link holder. Without it each path keeps its own Herdr runner. */
	terminal?: TowersOptions["terminal"];
	/** The seams of the loan of his computer and of the notices to his phones (tests). */
	loans?: Partial<LoanDeps>; push?: Pick<PushDeps, "transport">;
	/** Replaces the tower service's timers and the like, for tests. */
	towers?: Partial<Omit<TowersOptions, "terminal">>;
	/** Replaces the owner registry's seams (the process table, the kill sequence, the tick), for tests. */
	procs?: StartProcs["over"];
	/** The stall watch's seams (stallops.ts), for tests: without them a test run has no watch. */
	stall?: StartStall["over"];
	/** The auto watch's seams (watchops.ts), for tests: without them a test run has no watch. */
	autoWatch?: StartWatch["over"];
	/** The watch routes' seams (watchesops.ts), for tests: the hold's length, the read interval, the timer. */ watches?: StartWatches["over"]; /** The review threads' seams (threadsops.ts), for tests: the hold's length and the timer. */ threads?: StartThreads["over"]; /** The wait router's sweep (linkwaitsops.ts), for tests: its interval, or false for none. */ waits?: number | false;
	touchMs?: number;
	brokerMs?: number;
	herdrGoneMs?: number;
	herdrPollMs?: number;
	/** How long the start waits for the link holder's first look before it reports ready (default 3 s). */
	linkMs?: number;
	/** Seams of the link holder (service.ts): shorter timers, a relay behind a fake `fetch`, an isolated home folder. */
	link?: ServiceDeps;
}
export interface ServerHandle {
	/** True once the server answers as ready (the broker is connected or has been tried, and `restarting` is cleared); false when it could not start. */
	ready: Promise<boolean>;
	/** The exit code, once the server has left. */
	done: Promise<number>;
	endpoint: string;
	/** Ends the server without marking a stop: what a signal does. */
	shutdown(code?: number): Promise<void>;
}

export async function runServer(o: ServerOptions): Promise<ServerHandle> {
	const { slot, env, mode, by, terminal } = o;
	const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const platform = o.platform ?? process.platform, pid = o.pid ?? process.pid, version = o.version ?? VERSION;
	// Liveness is judged the way requesters judge it: an injected check is for tests, and a server never takes a record of another pid for a live one by default.
	const touchMs = o.touchMs ?? TOUCH_MS, alive = o.alive ?? pidAlive, startOf = o.startOf ?? processStartOf, birthOf = birthsFor(o);
	const log = createLog(fileOf(slot, "log"), { now });
	// What the server spends its time on (costmeter.ts, S7): its timers and control requests, one `server-cost` line every 10 minutes.
	const lag = loopLag(), meter = createCostMeter({ now, log: (event, facts) => log.line(event, facts), ...(lag ? { lag: lag.read } : {}) });
	let finish!: (code: number) => void, markReady!: (ok: boolean) => void;
	const done = new Promise<number>((resolve) => (finish = resolve));
	const ready = new Promise<boolean>((resolve) => (markReady = resolve));
	const startedAt = now();
	const desk = env.STRAW_BOSS_DESK === "1";
	let endpoint = "";
	// Until the server is up there is nothing to take down: a start that failed has only its exit code to give.
	let leave: (code: number) => Promise<void> = async (code) => finish(code);
	const handle: ServerHandle = { ready, done, get endpoint() { return endpoint; }, shutdown: (code = 0) => leave(code) };

	// The folder is ready (on Windows protected) before the log or any file is created in it. A folder that cannot be protected is a server that cannot run here: it leaves with 3. It writes no
	// log, record, or secret into a folder it could not fix, only start-error.json, which holds the reason and nothing secret: a server started through WMI has no exit code for its starter to read
	// (a foreign ACE planted after the starter protected the folder ended `up` with "exited before it answered" and nothing else; VM pass 4, F3), and `up` reads that file.
	let unprepared: Error | undefined;
	try {
		(o.prepare ?? ((s: Slot, ms?: number) => prepareSlot(s, platform, undefined, ms)))(slot);
	} catch (error) {
		unprepared = error as Error;
	}
	if (unprepared) {
		try {
			writeStartError(slot, { code: "acl", text: phrase(unprepared.message, 600) }, now());
		} catch { /* the folder is not one this process can write in: the exit code is all there is */ }
		markReady(false);
		finish(EXIT_CANNOT_RUN);
		return handle;
	}
	// `boot`: how long this process had run when it got here (its own start and the load of the server's code), which a cold start on Windows spends before any line is logged.
	log.line("start", { pid, mode, version, by, herdr: slot.herdr, desk, ...(o.pid === undefined ? { boot: Math.round(process.uptime() * 1000) } : {}) });
	/** One line per phase of the start: how long it took, and when it ended counted from the start of this server. */
	const trace = (name: string, began: number, facts: Record<string, string> = {}) => log.line("phase", { name, ms: now() - began, at: now() - startedAt, ...facts });
	const timers: ReturnType<typeof setInterval>[] = [], stops: (() => void)[] = [];
	let link: LinkService | undefined, linkFirst: Promise<void> | undefined;
	let procs: ReturnType<typeof startProcs> | undefined; // the owner registry (procsops.ts), assigned before the first request is taken
	// Auto mode (docs/specs/2026-11-09-auto-mode.md): the primary server alone writes `auto.json` at the state root, so every Herdr slot of this computer reads one file; the head's notices go through the tower service once it exists.
	const auto = slot.primary ? createAutoMode({ dir: slot.stateDir, now, sleepTicks: platform === "darwin" && !o.now ? deviceTicks : undefined, log: (event, facts) => log.line(event, facts), showParked: () => towers?.showParked(), offAgain: () => round?.end("off"), night: (...period) => round?.morning(...period), watch: reportWatch(slot, now, () => towers), tellHead: (text) => { const workspace = towers?.head.status()?.workspace; if (workspace) towers!.runs.notice(workspace, text, `auto:${now()}`); } }) : undefined;
	// A secondary slot follows the primary's files and forwards its asks (autofollow.ts, AMC-F002).
	const follower = slot.primary ? undefined : createAutoFollower({ dir: slot.stateDir, primary: { ...slot, primary: true, dir: slot.stateDir }, log: (event, facts) => log.line(event, facts), showParked: () => towers?.showParked(), tellHead: (text) => { const workspace = towers?.head.status()?.workspace; if (workspace) towers!.runs.notice(workspace, text, `auto:${now()}`); } });
	// An unattended device has no boss at it (autoops.ts): the link holder says which this computer is.
	const unattended = () => Boolean(link?.holder) && !link!.attended();
	let reloads: ReloadPasses | undefined, dog: WatchRoutes | undefined, threads: ReturnType<typeof startThreads> | undefined, cars: Cars | undefined, waitsHub: WaitsHub | undefined, bossAsks: AskOps | undefined, round: AutoRound | undefined, looked: ReturnType<NonNullable<OwnerOps["look"]>>; // the watch routes (watchesops.ts), assigned with the GUI host; the book of cars and the notice sender (carops.ts), and the wait router (linkwaitsops.ts), assigned before the first request is taken
	const ownerOps: OwnerOps = { stateDir: slot.stateDir, now, book: () => cars?.book, look: () => looked, point: (ticket, scope) => link?.holder?.ownerPoint(ticket, scope) }; // the owner lookup's sources (ownerops.ts), built before the socket takes requests (review R-F002)
	// The Allows the dialog hub gave (a gate or an approval closed with a yes) and the asks the towers made for their mains: both are held for the tower service (B6).
	const allows = createAllows({ now }), asks = createAsks(slot, now);

	/** The start cannot go on: told in start-error.json (which `up` and the session looks read) and in the record, and the process leaves with the code. */
	const abort = (code: "acl" | "loader" | "intercom" | "start", text: string, sddl?: string): ServerHandle => {
		timers.forEach(clearInterval);
		log.line("start-failed", { code, text });
		writeStartError(slot, { code, text, ...(sddl ? { sddl } : {}) }, now());
		// The start is over: `restarting` goes with it, so the record counts as gone at once and not when its last touch is 10 s old.
		// Only this server's own record: another server's keeps its state and its own last error.
		updateRecord(slot, ({ restarting: _restarting, ...r }) => (r.pid === pid ? { ...r, lastError: { at: new Date(now()).toISOString(), code, text } } : undefined));
		markReady(false);
		// 3 is for a server that cannot run here (tsx, pi-intercom, the ACL); a start that failed for another reason is a plain failure.
		finish(code === "start" ? 1 : EXIT_CANNOT_RUN);
		return handle;
	};

	// One server per slot: a record whose process runs and answers is the server. (A requester holds server.lock, so this is a guard against a start that no one asked for.)
	const prior = readRecord(slot);
	if (prior && prior.pid !== pid && prior.socket && runsAs({ alive, startOf, birthOf }, prior) && (await helloOf(prior.socket, prior.secret, 1000))) {
		log.line("already-running", { pid: prior.pid });
		markReady(true);
		finish(0);
		return handle;
	}

	// Another server's record is left alone only on positive evidence that it is a server: its hello answers, or its start is known and is the one the record names. A process that merely
	// runs under the recorded pid is not enough (a pid a crashed server left is reused by an unrelated process, and `startOf` cannot tell on Windows until a background read is in).
	const changed = (found: ServerRecord) => found.pid !== prior?.pid || found.secret !== prior?.secret || found.socket !== prior?.socket;
	const knownRunning = (found: ServerRecord) => alive(found.pid) && sameNow(found, { startOf, birthOf }) === true;
	/**
	 * The record, when it is another server's that is known to run (without a hello): its start time is known and equal to the record's (a live server whose hello was slow keeps its record, though
	 * nothing about it changed), or the record was taken since the first look by a process that runs (its start time cannot be told yet, and its hello may not answer yet either).
	 */
	const rival = () => {
		const found = readRecord(slot);
		return found && found.pid !== pid && found.socket && (knownRunning(found) || (changed(found) && runsAs({ alive, startOf, birthOf }, found))) ? found : undefined;
	};

	// From the first moment the record says this server is starting, and its `since` moves every touchMs: the ACL call and the code load below take seconds on Windows, and a look
	// in that time must see a start under way, not a server that is gone. The record holds no secret yet (and no socket), and keeps what a restart carries over.
	const detachOf = o.detach ? { detach: o.detach.via, ...(o.detach.failure ? { detachFailure: phrase(o.detach.failure, 200) } : {}) } : {};
	const begin = () => {
		// A record of another running process with a socket is a server, however slow its hello was a moment ago: it keeps its record.
		if (rival()) return;
		const current = readRecord(slot);
		writeRecord(slot, {
			pid, version, proto: PROTOCOL, herdr: slot.herdr, mode, desk, intercom: intercomOf(env, platform), log: fileOf(slot, "log"), socket: "", secret: "", intercomId: serverId(slot),
			...(prior?.gui ? { gui: prior.gui } : {}), ...(prior?.lastError ? { lastError: prior.lastError } : {}), ...(prior?.lastRestart ? { lastRestart: prior.lastRestart } : {}), ...detachOf,
			restarting: restartingNow(current?.restarting, now(), { reason: "starting", by }),
		});
	};
	let early: ReturnType<typeof setInterval> | undefined;
	try {
		begin();
	} catch (error) {
		return abort("start", `the record cannot be written: ${(error as Error).message}`);
	}
	early = setInterval(() => { try { begin(); } catch (error) { log.line("error", { code: "record", text: phrase((error as Error).message, 300) }); } }, touchMs);
	timers.push(early);

	// The code the server runs from does not depend on the ACL, so it loads while the ACL call runs. The ACL still comes before the secret is written anywhere.
	const loading = (async () => {
		const began = now();
		try {
			return await (o.intercom ?? (() => loadIntercom({ env, stateDir: slot.stateDir, root: o.root ?? packageRoot() })))();
		} finally {
			trace("loader", began);
		}
	})();
	loading.catch(() => {});
	let aclStarted: string | undefined;
	if (platform === "win32") {
		const began = now();
		try {
			// With a token the process that started this server made the check in its own PowerShell start (and read this process's start time there): it is waited for, and its SDDLs are checked here
			// before the secret is written. Without one (`serve`, a plain spawn) this process makes the check itself.
			aclStarted = (await (o.aclToken ? (o.marker ?? awaitAclMarker)(slot.stateDir, o.aclToken, pid) : (o.acl ?? ((dir, who) => applyAcl(dir, undefined, undefined, who)))(slot.stateDir, pid)))?.started;
		} catch (error) {
			return abort("acl", (error as Error).message, error instanceof AclError ? error.sddl : undefined);
		}
		trace("acl", began, { via: o.aclToken ? "marker" : "own" });
		if (aclStarted) rememberStart(pid, aclStarted);
	}
	// This process's start time came with the ACL call on Windows; elsewhere it is read at once. The server does not wait for it to listen: it is filled into the record when it is in.
	const startedAtLast = aclStarted ? Promise.resolve(aclStarted) : (o.started ?? (() => startedLater(pid, { hold: false })))().catch(() => undefined);
	let mod: IntercomModule;
	try {
		mod = await loading;
	} catch (error) {
		return abort(error instanceof LoaderError ? error.code : "loader", (error as Error).message);
	}

	const secret = newSecret();
	endpoint = o.endpoint ?? endpointFor(slot, platform);
	log.hide(secret);
	const own: ServerRecord = {
		pid, version, proto: PROTOCOL, herdr: slot.herdr, mode, desk, intercom: intercomOf(env, platform),
		// What the new server keeps from the one before it: the GUI's port and whether it was stopped on purpose, and the last error. The GUI's token comes from gui-secrets.json, not from this record: the new listener keeps it when it binds the stored ports and draws a new one when it does not (guihost.ts writes the token to both records before `restarting` is cleared).
		...(prior?.gui ? { gui: prior.gui } : {}), ...(prior?.lastError ? { lastError: prior.lastError } : {}), ...(prior?.lastRestart ? { lastRestart: prior.lastRestart } : {}),
		...(aclStarted ? { started: aclStarted } : {}), ...((birth) => (birth ? { birth } : {}))(birthOf(pid)), ...detachOf, log: fileOf(slot, "log"), socket: endpoint, secret, intercomId: serverId(slot),
	};
	let phase: "starting" | "ready" | "restarting" | "stopping" = "starting", client: IntercomLike | undefined, leaving: Promise<void> | undefined, guiHost: ReturnType<typeof createGuiHost> | undefined, towers: Towers | undefined, ship: ShipHost | undefined;
	const at = () => new Date(now()).toISOString();
	/** The server's own broker connection is up (S4); assigned with the connect loop below. */
	let online: () => Promise<void> = async () => {};

	// Written whole by rename, with `restarting` kept from the record (a restart began it) and only its `since` moved.
	const writeOwn = () => {
		if (rival()) return;
		const current = readRecord(slot);
		// The GUI the record already holds is this server's own once it has started (guihost.ts records its port and its token as it starts).
		writeRecord(slot, { ...own, ...(current?.pid === pid && current.gui ? { gui: current.gui } : {}), ...(phase === "starting" ? { restarting: restartingNow(current?.restarting, now(), { reason: "starting", by }) } : {}) });
	};
	const recordError = (code: string, text: string) => {
		own.lastError = { at: at(), code, text: phrase(text, 300) };
		log.line("error", { code, text: own.lastError.text });
		if (phase !== "stopping") updateRecord(slot, (r) => (r.pid === pid ? { ...r, lastError: own.lastError } : undefined));
	};
	const facts = () => ({ pid, ...(own.started ? { started: own.started } : {}), version, mode, desk, phase, ready: phase === "ready" });

	// The dialog forwarder (src/link/dialogs-out.ts) and the unit reporter (src/link/unitstatus.ts) are built later, with the link; they are declared here so a start that gives up early can shut down before either exists.
	let attention: ReturnType<typeof serverAttention> | undefined;
	let forwarder: DialogForwarder | undefined;
	let reporter: UnitReporter | undefined;
	let operateBox: OperateWire | undefined;
	// The controller's end of operate (operatehost.ts), one per GUI that runs: the GUI owns and stops it, so a GUI that starts again asks for a new one. It opens sessions only while this device is attended and a page is connected; an unattended device's
	// offers are empty (one device is never both ends), and the holder's operate sink is the box's there (link/service.ts).
	let operateHost: OperateHost | undefined;
	// The boss's switch (`/boss link operate off`, kept until `on`): it is this device's own state and outlives the GUI and the server (operateoff.ts).
	const operateSwitch = operateOff(join(slot.stateDir, "link", "operate-off.json"), now);
	let machines: Machines | undefined; // 「遠端機器」 (machineswire.ts), the primary server's
	const makeOperateHost = (): OperateHost => (operateHost = createOperateHost({
		now, device: () => link?.holder?.deviceId,
		visited: (device) => machines?.remote.visited(device),
		boxes: () => boxesOf(link), paused: () => operateSwitch.since() !== undefined, enabled: () => Boolean(link?.holder) && link!.attended(),
		send: (team, device, message) => { const holder = link?.holder; return holder ? holder.sendLive(team, device, message) : Promise.reject(new Error("The link holder is not running")); },
		log: (entry) => link?.store.log(entry),
	}));
	/** The box's bridge (operatewire.ts), built by the first message the holder hands it or the first read of a policy that grants operate, and never while the server leaves (a stopped bridge refuses opens itself) or while the policy grants nobody. An attended computer never gets one. */
	const boxOf = (): OperateWire | undefined => {
		if (operateBox) return operateBox;
		if (leaving || !link || !operateGranted(link.policyNow())) return undefined;
		return (operateBox = operateWire({ ended: dropBox, typing: (pane, device) => noteKeys(slot.stateDir, pane, device, now()), slot, now, run: cfg.run, gui: () => guiHost?.operate(), allyPanes: () => towers?.runs.allyPanes() ?? [], link: () => link, ...(o.link?.operateNetMs ? { netMs: o.link.operateNetMs } : {}) }));
	};
	/** A box that lost its last grant and has no session left drops the bridge and its policy watch; `boxOf` builds a new one at the next grant. Called when the grant goes and when a session ends. */
	const dropBox = () => {
		const box = operateBox;
		if (!box || box.net.running() || box.sessions().length || (link && operateGranted(link.policyNow()))) return;
		operateBox = undefined;
		box.stop();
	};
	const shutdown = (code: number): Promise<void> => (leaving ??= (async () => {
		const began = now();
		timers.forEach(clearInterval);
		stops.forEach((stop) => stop());
		const snapshotStopped = attention?.stop(); // Stop collecting now; flushing the file must not delay GUI leave, run quits or socket closure.
		forwarder?.stop(); // the link holder's record goes before the server does, so the next server takes it at its first look and no relay stream is left half open
		operateBox?.stop(); // each operate session says `close` to its operator while the holder still runs
		operateHost?.stop(); // and each session of this computer's own to a box
		await Promise.race([link?.stop().catch((error: Error) => log.line("error", { code: "link", text: phrase(error.message, 300) })), sleep(LINK_STOP_MS)]);
		// The GUI listeners and the remote entry go before the intercom ids are released.
		await Promise.race([guiHost?.leave(phase === "stopping").catch(() => {}), sleep(GUI_LEAVE_MS)]);
		// The tower identities leave the broker with the server's own session; their tokens and files stay for the server that comes next.
		// Headless runs drain (F-5): up to 60 s each to settle, then they end and the next word resumes. The bound's timer is cleared when the drain ends first, so it holds no process open for 70 s.
		if (phase === "restarting") {
			let bound: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([towers?.runs.drain(DRAIN_MS), new Promise((done) => (bound = setTimeout(done, DRAIN_MS + 10_000)))]);
			clearTimeout(bound);
		}
		// A stop on purpose waits for its runs to quit (and, off Windows, for the signal to a pi that stays): the exit does not come before it has either happened or been decided, however long the process table read takes.
		await Promise.race([Promise.all([towers?.stop({ quitRuns: phase === "stopping" }), client?.disconnect().catch(() => {})]), sleep(LEAVE_MS + (phase === "stopping" ? runsStopMs() : 0))]);
		const disconnected = now();
		await Promise.all([control?.close(), snapshotStopped]);
		log.line("exit", { code, disconnectMs: disconnected - began, closeMs: now() - disconnected });
		markReady(false);
		finish(code);
	})());
	leave = shutdown;
	/** From now on the server only answers `status`: its timers stop, and it leaves once the reply that told the requester is written. */
	const leaveAfterReply = (next: "restarting" | "stopping", code: number): Reply => {
		phase = next;
		timers.forEach(clearInterval);
		timers.length = 0;
		return { ok: true, [AFTER]: () => void shutdown(code) };
	};

	let control: Awaited<ReturnType<typeof listenControl>> | undefined;
	let mover: ReturnType<typeof createMover> | undefined;
	// One restart a minute for an agent (a session's `boss_server`, a run's), decided here and not only by the requester under the lock: the record's last restart that counts, or one a run asked for just now.
	let restartAskedAt: number | undefined;
	const restartTooSoon = (): string | undefined => {
		const last = Math.max(restartAskedAt ?? 0, Date.parse(readRecord(slot)?.lastRestart?.at ?? "") || 0);
		return last && now() - last < RESTART_EVERY_MS ? `The sb server was restarted ${Math.round((now() - last) / 1000)} s ago; restarts are taken once a minute at most.` : undefined;
	};
	const past = slot.primary ? pastWriter(slot.stateDir, why => recordError('past', why)) : undefined;
	const handleRequest = async (request: Request): Promise<Reply> => {
		// A request that carries a run token is a run's: the token must be one the server issued, and the request is held to the run's kind (rungate.ts). One without a token is a session's or a shell's.
		let run: RunInfo | undefined;
		// A run of the server before this one polls and claims while this one is still loading the runs from disk and connecting the tower identities: it is told to wait (a claim `wait`, a poll or other
		// request a refusal that is not `unknown_token`), so the run keeps its claim through the restart and does not end on the first answer (B5R-F002).
		if ((phase === "starting" || !towers?.loaded()) && request.cmd !== "status") {
			if (request.cmd === "claim" || request.cmd === "pane-role") return { ok: true, wait: true, role: "wait" };
			if (request.token !== undefined) return { ok: false, error: "the server is still starting" };
		}
		if (request.token !== undefined) {
			run = towers?.runs.runOf(request.token, request.cmd === "run-poll" || (request.cmd === "run-done" && request.left === true));
			const verdict = run ? gateRun({ cmd: request.cmd, workspace: request.workspace, body: request.body, role: request.role }, run) : { ok: false as const, error: "unknown_token" };
			if (!verdict.ok) return { ok: false, error: verdict.error };
		}
		if (request.cmd === "status") return { ok: true, ...facts(), uptimeMs: now() - startedAt, ...(own.lastError ? { lastError: own.lastError } : {}), towers: towers?.status() ?? [], head: towers?.head.status() ?? null, link: link?.status() ?? null, ...(guiHost && o.gui !== false ? { gui: guiHost.facts() } : {}) };
		// A restart drains its headless runs (decision F-5, runs.ts `drain`): while it does, a live run's own requests are still taken, so it can finish its turn and say it is idle; nothing new starts meanwhile.
		const draining = phase === "restarting" && run !== undefined && towers?.runs.isHeadless(run.id) === true && ownToken(request.cmd);
		if ((phase === "restarting" && !draining) || (phase === "stopping" && request.cmd !== "run-poll")) return { ok: false, error: "restarting" };
		if (request.cmd === "core-move") return mover && phase === "ready" ? mover.move(request.target) : { ok: false, error: "offline" };
		if (request.cmd === "link") {
			// A request of a session to the link holder (service.ts): the answer is the holder's own, in `answer`; `ok` is only whether the server took the request. Only the primary server holds the link.
			// A run's requests go out as its workspace's tower, whatever it says it is.
			const from = run ? towerId(slot, run.workspace) : phrase(request.from, 200);
			if (!from || typeof request.body !== "object" || request.body === null) return { ok: false, error: "a link request needs from and body" };
			// An ally run may ask its own sender's device to confirm a call at `forward`, and nobody else's: the device and the team are the run's, whatever the request says. The answer comes back to the run at its poll.
			// The wait is the requester's: only the run that asked may forget it, and a request the holder refuses leaves no wait behind.
			let confirming: string | undefined;
			if (run?.kind === "ally") {
				const body = request.body as Record<string, unknown>;
				if (body.op === "confirm-request") {
					const info = towers?.runs.runOf(request.token);
					if (!info?.device || !info.team || typeof body.dialogId !== "string") return { ok: false, error: "an ally run asks its sender to confirm with a dialog id" };
					// A headless run names the call too: the device's yes is then that call's Allow (towers.ts `confirmed`).
					const call = info.headless && typeof body.toolCallId === "string" && typeof body.tool === "string" && typeof body.args === "string" ? ((args) => (args === undefined ? undefined : { toolCallId: body.toolCallId as string, tool: body.tool as string, args }))((() => { try { return JSON.parse(body.args as string) as unknown; } catch { return undefined; } })()) : undefined;
					towers!.runs.watchConfirm(request.token, body.dialogId, call);
					confirming = body.dialogId;
					request.body = { ...body, device: info.device, team: info.team };
				} else if (body.op === "forget-confirm" && (typeof body.dialogId !== "string" || !towers?.runs.forgetConfirm(request.token, body.dialogId))) return { ok: false, error: "an ally run forgets only a confirm it asked for" };
			}
			// A test replaces the holder the tower service asks (`options.towers.link`); the requests of runs go the same way.
			const answer = o.towers?.link ? await o.towers.link(request.body, from, run !== undefined)
				: !slot.primary ? { ok: false, code: "no_link", error: NO_LINK }
				: !link ? { ok: false, code: "no_holder", error: "The link holder is not running in the sb server yet; ask again in a moment" }
				: await link.request(request.body, from, run !== undefined);
			if (confirming && (answer as { ok?: unknown } | undefined)?.ok !== true) towers?.runs.forgetConfirm(request.token, confirming);
			return { ok: true, answer };
		}
		const asked = await guiHost?.handle(request);
		if (asked) return asked;
		if (request.cmd === "stop") {
			// A `serve` server is never stopped from here: its supervisor would start it again at once, and hide from the infra that its service is off.
			if (mode === "serve") return { ok: false, error: "serve" };
			const who = phrase(request.by, 120) || "unknown";
			log.line("stop", { by: who });
			updateRecord(slot, (r) => (r.pid === pid ? (({ restarting: _restarting, ...rest }) => ({ ...rest, stopped: true }))(r) : undefined));
			return leaveAfterReply("stopping", 0);
		}
		if (request.cmd === "restart") {
			const reason = phrase(request.reason, 200) || "restart", who = phrase(request.by, 120) || "unknown";
			const tooSoon = request.limit === true ? restartTooSoon() : undefined;
			if (tooSoon) return { ok: false, error: `rate: ${tooSoon}` };
			log.line("restart", { reason, by: who });
			// One read of the clock: `began`, `since` and `lastRestart.at` are the same moment (two reads can fall in different milliseconds).
			const when = at();
			updateRecord(slot, (r) => (r.pid === pid ? { ...r, restarting: { began: when, since: when, reason, by: who }, ...(request.counts === false ? {} : { lastRestart: { at: when, reason, by: who } }) } : undefined));
			return leaveAfterReply("restarting", mode === "serve" ? SERVE_RESTART_CODE : 0);
		}
		const saved = past?.reply(request); if (saved) return saved;
		const followed = follower?.reply(request); if (followed) return followed;
		if (auto && !round && request.cmd === "auto-check") return { ok: false, error: "the server is still starting" }; // a reply without the night would end the session's asking
		const autoAnswer = autoReply(auto, request, unattended, round) ?? roundReply(round, request, slot.primary); if (autoAnswer) return round && request.cmd === "auto-check" ? round.withNight(autoAnswer as Reply, request) : autoAnswer;
		const owners = procsReply(procs, request) ?? watchReply(dog, request, () => towerRuns().enabled) ?? threadReply(threads?.threads, request, threads?.sessionsDir ?? "") ?? reloadReply(reloads, request); if (owners) return owners;
		const carsAnswer = carsReply(cars, request); if (carsAnswer) return carsAnswer;
		const shipped = shipReply(ship, slot.primary, request); if (shipped) return shipped; // the ship list (src/ship/, shiphost.ts)
		const ruled = ruleReply({ slot, now }, request); if (ruled) return ruled; // the boss's rules (ruleops.ts)
		const owned = ownerReply(ownerOps, request) ?? claimsReply({ slot, cars: () => cars?.book.waitCars(), slips: () => (cars?.book.unread === undefined ? cars?.book.slips() : undefined), caps: (team, device) => link?.holder?.capsFor(team, device) ?? [] }, request); if (owned) return owned; // who owns a ticket now (ownerops.ts); what a main's claimed todos wait on (claimops.ts)
		const asksAnswer = bossAsks?.reply(request) ?? loans?.reply(request); if (asksAnswer) return asksAnswer;
		const tower = entryReply(towers, cfg.run, request) ?? towerCommand(request, run);
		if (tower) return tower;
		return { ok: false, error: `unknown command ${String(request.cmd)}` };
	};
	/** The tower service's commands (docs/specs/2026-10-26-sb-backend.md, The tower service): `ensure-tower`, `close-tower`, and the opener's and `close-main`'s asks. Behind `towerRuns.enabled`. */
	const towerCommand = (request: Request, runInfo?: RunInfo): Promise<Reply> | undefined => {
		const text = (value: unknown, max = 300) => (typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined);
		const answer = async (work: (t: Towers) => Promise<Record<string, unknown>>): Promise<Reply> => {
			if (!towers) return { ok: false, error: "the server is still starting" };
			try {
				return { ok: true, ...(await work(towers)) };
			} catch (error) {
				return { ok: false, error: (error as Error).message };
			}
		};
		const workspace = text(request.workspace);
		const waitId = (value: unknown) => (typeof value === "string" && /^W\d+$/.test(value) ? value : undefined);
		// The page's composer refuses exactly `/quit` and `/new` sent as the answer to a wait (headroutes.ts `commandReply`): the same here, before anything is queued.
		const notAnAnswer = (answers: string | undefined, body: string | undefined) => (answers && body && /^\/(quit|new)$/.test(body.trim()) ? { ok: false as const, error: "A command is not an answer to a wait; send it without --answers." } : undefined);
		// `boss_wait_ask` (waitask.ts) on a device with no boss at it: its read of the list and its press are refused, so no card is drawn there.
		const noAsk = askRefused(request, unattended);
		if (noAsk) return Promise.resolve({ ok: false, error: noAsk });
		switch (request.cmd) {
			case "view-existing-tower": {
				const workspace = text(request.workspace), holder = text(request.holder);
				return workspace && holder && request.view === true ? answer(async t => ({ tab: await t.viewExisting(workspace, holder) })) : Promise.resolve({ ok: false, error: "Missing parent tower identity" });
			}
			case "ensure-tower": {
				const claim = typeof request.made === "object" && request.made !== null ? (request.made as Record<string, unknown>) : undefined;
				const made = text(claim?.pane) && typeof claim?.at === "number" && Number.isFinite(claim.at) ? { pane: text(claim.pane)!, at: claim.at } : undefined;
				return workspace ? answer(async (t) => ({ ...(await t.ensure({ workspace, ...(text(request.pane) ? { pane: text(request.pane)! } : {}), ...(text(request.cwd, 4096) ? { cwd: text(request.cwd, 4096)! } : {}), ...(Number.isInteger(request.pid) && (request.pid as number) > 0 ? { pid: request.pid as number } : {}), ...(made ? { made } : {}), view: typeof request.view === "boolean" ? request.view : "attended" })) })) : Promise.resolve({ ok: false, error: "ensure-tower needs a workspace" });
			}
			// The boss's `/boss head …` (headcmds.ts): a run token never gets here (rungate.ts).
			case "head-open": case "head-event": case "head-leave": case "head-new": case "head-close": case "head-retry": case "head-deliver": case "head-drop": {
				const answers = request.answers === undefined ? undefined : waitId(request.answers);
				if (request.answers !== undefined && !answers) return Promise.resolve({ ok: false, error: "answers names a wait: W and its number" });
				const refusal = request.cmd === "head-event" ? notAnAnswer(answers, text(request.text, 16_384)) : undefined;
				if (refusal) return Promise.resolve(refusal);
				return answer((t) => headCommand(t, request.cmd, text(request.text, 16_384), { asker: text(request.asker, 128), ...(bossDoor(request.door) ? { door: bossDoor(request.door)! } : {}), ...(requesterFrom(request) ? { requester: requesterFrom(request)! } : {}), ...(answers ? { answers } : {}), ...(text(request.id, 64) ? { id: text(request.id, 64)! } : {}), sheetDigest: request.sheetDigest }));
			}
			case "close-tower":
				return workspace ? answer((t) => t.close(workspace)) : Promise.resolve({ ok: false, error: "close-tower needs a workspace" });
			case "open-main": {
				const [what, sender] = [text(request.request, 100_000), text(request.sender)];
				return workspace && what && sender ? answer(async (t) => ({ opened: await t.openMain({ workspace, request: what, sender, ...(runInfo?.kind === "local" ? { localRun: runInfo.id } : {}), ...(text(request.label) ? { label: text(request.label)! } : {}), ...(text(request.role, 16) ? { role: text(request.role, 16)! } : {}) }) })) : Promise.resolve({ ok: false, error: "open-main needs a workspace, a request, and a sender" });
			}
			case "close-main": {
				const query = text(request.query);
				return workspace && query ? answer(async (t) => ({ closed: await t.closeMain({ workspace, query }) })) : Promise.resolve({ ok: false, error: "close-main needs a workspace and a session" });
			}
			// The runs (runs.ts): a pi started with --sb-run claims its run; a pi in a standing pane asks its role; a run polls for its events, confirms them, and ends with tower_done.
			case "claim": return answer(async (t) => ({ ...(await t.runs.claim(request)) }));
			case "pane-role": return answer(async (t) => ({ ...(await t.runs.paneRole(request)) }));
			// A local or head run's poll carries the digest of its own tower's waits for the widget (waitlist.ts); an ally run's carries none: the boss is not its sender.
			case "run-poll": return answer(async (t) => {
				const polled = await t.runs.poll(request), who = t.runs.runOf(request.token);
				return { ...polled, ...(polled.ok && who && who.kind !== "ally" ? t.waitDigest(who.workspace) : {}) };
			});
			case "run-taken": return answer(async (t) => ({ ...t.runs.taken(request) }));
			case "run-done": return answer(async (t) => ({ ...(await t.runs.done(request)) }));
			case "run-boss": return answer(async (t) => ({ ...t.runs.present(request) }));
			case "run-release": return answer(async (t) => ({ ...(await t.runs.release(request)) }));
			case "run-tool": return answer(async (t) => ({ ...(await t.runTool(request)) }));
			case "run-approve": return answer(async (t) => ({ ...(await t.runApprove(request)) }));
			// A headless run's `boss_wait_ask` shows a wait card (or stopped showing one): its dialogs carry the wait, so Zen draws that card and no second one (docs/specs/2026-11-24-zen-f.md ZF-3).
			case "run-wait-shown": return answer(async (t) => {
				const who = t.runs.runOf(request.token), w = request.wait as { workspace?: unknown; id?: unknown } | undefined;
				if (!who) throw new Error("unknown_token");
				t.runs.kids()?.waitShown(who.id, w && typeof w.workspace === "string" && typeof w.id === "string" ? { workspace: w.workspace, id: w.id } : undefined);
				return {};
			});
			// pi's project-trust question in a headless run before its claim: asked with the run's PID and nonce, no token yet (runcalls.ts `trust`).
			case "run-trust": return answer(async (t) => ({ ...(await t.runs.trust(request)) }));
			case "run-file": return answer(async (t) => (t.runs.setFile(request.token, request.file, request.session), {}));
			// The boss writes to the tower (the GUI's composer, `/boss tower <prompt>`): an event ahead of the rest.
			case "tower-event": {
				const body = text(request.text, 16_384);
				// `present`: the boss wrote it at the tower prompt in the standing pane, so they are at the keyboard and the run it wakes stays for them (runs.ts, the boss's presence).
				// `door`: a viewer (`viewer`; `pane` from an older prompt) or this computer's page (`page`) posted it, so the run may show him a card there (`boss_wait_ask`, runmode.ts); the GUI's composer and another pi name none.
				const answers = request.answers === undefined ? undefined : waitId(request.answers);
				if (request.answers !== undefined && !answers) return Promise.resolve({ ok: false, error: "answers names a wait: W and its number" });
				const refusal = notAnAnswer(answers, body);
				if (refusal) return Promise.resolve(refusal);
				return workspace && body ? answer(async (t) => (await holdSheetReply(t, workspace, answers, body, request.sheetDigest), { queued: t.runs.boss(workspace, body, "the boss", { present: request.present === true, ...(bossDoor(request.door) ? { door: bossDoor(request.door)! } : {}), ...(requesterFrom(request) ? { requester: requesterFrom(request)! } : {}), ...(answers ? { answers: { key: workspace, id: answers } } : {}) }).id, ...(answers ? { answered: await markWaitAnswered(t, workspace, answers, body, undefined, text(request.asker, 128), request.sheetDigest) } : {}) })) : Promise.resolve({ ok: false, error: "tower-event needs a workspace and text" });
			}
			// The tower prompt in the standing pane (towerprompt/, standing.ts): it polls for the state it shows and for the order to leave, says Ctrl+D, and says it is gone. It starts nothing and holds no run token;
			// its requests are a session's or a shell's, as the CLI's, and a server that is still loading tells it to wait.
			case "prompt-poll": case "prompt-leave": case "prompt-gone": {
				const pid = request.pid;
				if (!towers || !towers.loaded()) return Promise.resolve({ ok: false, error: "the server is still starting" });
				if (!workspace || typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return Promise.resolve({ ok: false, error: `${request.cmd} needs a workspace and the prompt's pid` });
				// `answering`: the boss is at the prompt's wait cards, so the tower's wake is held (runs.ts). An unattended device has no boss at it: its prompt is told, and shows no card on its own. `draft`: words on its line keep the pane (towerstow.ts).
				return towers.prompt(request.cmd, workspace, pid, request.answering === true && !unattended(), request.draft === true).then((reply) => withLines(towers!, workspace, request.cursor, unattended() && "label" in reply ? { ...reply, unattended: true } : reply));
			}
			// The boss's memory (towermemory.ts `memoryRequest`): `/boss memory` in a pi session is the GUI panel's request on the same function. A run's token never gets here (rungate.ts refuses it).
			// `via: "ask"` is the press of a dialog sb drew for an agent's `boss_wait_ask` (waitask.ts); the GUI's door is its own route's, never a client's word (`doorOf`).
			case "tower-memory": return workspace && typeof request.json === "object" && request.json !== null ? answer(async (t) => ({ ...(await t.memory(workspace, request.json as Record<string, unknown>, doorOf(request.via))) })) : Promise.resolve({ ok: false, error: "tower-memory needs a workspace and a request" });
			// The boss's open wait cards, every tower's and the head's or one's (waitlist.ts): `/boss wait` and the tower prompt's picker. A run's token never gets here (rungate.ts).
			case "sweep-parked": return answer(async t => { t.sweepParked?.(); return {}; });
			case "boss-waits": return answer(async (t) => ({ ...t.waitList(workspace, text(request.own), request.history === true) }));
			case "lead-open": return answer(async t => {
				const owner = await cars?.book.sessionOf(request.secret);
				if (typeof owner === "string") throw new Error(owner);
				if (owner?.role !== "main" || !owner.workspace) throw new Error("Only a registered main can hold a lead seat");
				return t.leadOpen(owner.workspace, owner.session, request.args);
			});
			case "main-tower-retry": return answer(async t => {
				const owner = await cars?.book.sessionOf(request.secret);
				if (typeof owner === "string") throw new Error(owner);
				if (owner?.role !== "main" || !owner.workspace || request.workspace !== undefined) throw new Error("Only a registered main may retry its own tower; do not name a workspace");
				const turn = request.turn;
				if (typeof turn !== "string" || !/^[0-9a-f-]{36}$/.test(turn) || !await guiHost?.dialogs().hub.localRetry(owner.session, turn)) throw new Error("No verified local retry from this main's turn");
				t.runs.retry(owner.workspace, { by: "main", session: owner.session, turn });
				return { workspace: owner.workspace };
			});
			case "tower-retry": return workspace ? answer(async (t) => (t.runs.retry(workspace), {})) : Promise.resolve({ ok: false, error: "tower-retry needs a workspace" });
			// The boss conversation (runs.ts `leave`, `fresh`): `/boss tower leave|new` and the GUI's Leave and New are these two; a run token never gets here (rungate.ts).
			case "tower-leave": return workspace ? answer(async (t) => ({ ...(await t.runs.leave(workspace)) })) : Promise.resolve({ ok: false, error: "tower-leave needs a workspace" });
			case "tower-new": return workspace ? answer(async (t) => ({ ...(await t.runs.fresh(workspace)) })) : Promise.resolve({ ok: false, error: "tower-new needs a workspace" });
			case "tower-deliver": case "tower-drop": {
				const id = text(request.id, 64);
				return workspace && id ? answer(async (t) => (request.cmd === "tower-drop" ? t.runs.dropParked(workspace, id) : t.runs.deliverAgain(workspace, id), {})) : Promise.resolve({ ok: false, error: `${request.cmd} needs a workspace and an event id` });
			}
			default:
				return undefined;
		}
	};

	const listening = now();
	try {
		control = await listenControl({
			endpoint, secret, platform, now, hello: facts, handle: (request) => meter.run(`req:${String(request.cmd)}`, () => handleRequest(request)),
			refused: (why) => log.line("refused", { why }),
		});
	} catch (error) {
		return abort("start", `the control socket cannot listen at ${endpoint}: ${(error as Error).message}`);
	}
	// The check of the prior record at the top was one look, long ago on a cold start: a server that has taken the record since keeps it, and this one, which listens at an endpoint of its
	// own on Windows (a pipe with a random name), is not a second server for the slot.
	const found = readRecord(slot);
	const taken = found && found.pid !== pid && found.socket && runsAs({ alive, startOf, birthOf }, found) && (rival() !== undefined || (await helloOf(found.socket, found.secret, 1000))?.pid === found.pid) ? found : undefined;
	if (taken) {
		await control.close();
		return abort("start", `the sb server of pid ${taken.pid} runs and holds this slot's record`);
	}
	// From here the full record is written (by `writeOwn`, which keeps `restarting`) and the placeholder's touches stop.
	clearInterval(early);
	timers.splice(timers.indexOf(early!), 1);
	writeOwn();
	if (slot.primary) {
		attention = serverAttention({ slot, now, ready: () => phase === "ready", towers: () => towers, hub: () => guiHost?.dialogs().hub, link: () => link,
			sessions: () => client?.isConnected() ? client.listSessions() : Promise.reject(), failed: () => log.line("error", { code: "attention-write" }), unknown: (sources, why) => log.line("attention-unknown", { sources: sources.join(","), why }) });
		await attention.initial;
	}
	trace("listen", listening);
	void startedAtLast.then((started) => {
		if (!started || phase === "stopping") return;
		own.started = started;
		updateRecord(slot, (r) => (r.pid === pid && r.secret === secret ? { ...r, started } : undefined));
		guiHost?.started();
	});
	timers.push(setInterval(() => meter.run("record-touch", () => {
		try {
			if (phase === "restarting" || phase === "stopping") return;
			const current = readRecord(slot);
			if (phase === "starting") return writeOwn();
			if (current?.pid === pid && current.secret === secret && current.socket === endpoint) return;
			// Another server that runs wrote it (a takeover is under way): not ours to fight over.
			if (current && current.pid !== pid && runsAs({ alive, startOf, birthOf }, current)) return;
			log.line("record-restored");
			writeOwn();
		} catch (error) {
			recordError("record", (error as Error).message);
		}
	}), touchMs));
	timers.push(setInterval(() => meter.tick(), 60_000));
	if (slot.primary) timers.push(setInterval(() => {
		try { reviewOpenRules(slot, now(), localeOf(env, slot.stateDir)); }
		catch (error) { recordError("rule-review", (error as Error).message); }
	}, 60_000));
	stops.push(() => lag?.stop());

	// Herdr: a new server taking over the socket is noticed (B4 finds the tower tabs again then); a detached server leaves 60 s after its Herdr is gone.
	const kitEnv = { ...env, PI_INTERCOM_SESSION_ID: serverId(slot) };
	const cfg = headlessConfig({ ...o.herdr, watch: o.herdr?.watch ?? o.watch, stateDir: slot.stateDir }, kitEnv, slot.herdr);
	// SAFETY: the kit hands a client to the modules that run the net; it is attached at the first connection, before any of them is built (the link holder is built right after it).
	const kit = createHeadlessKit({ client: OFFLINE, env: kitEnv, cfg, log: () => {} });
	const gui = o.gui === false ? {} : o.gui ?? {};
	// A state file that cannot be read or written is reported and the server goes on: refusals follow the file, and nothing is cancelled without the server's own record (§1).
	const autoSafely = (work: () => void) => { try { work(); } catch (error) { recordError("auto", (error as Error).message); } };
	autoSafely(() => auto?.start());
	timers.push(setInterval(() => meter.run("auto-tick", () => (autoSafely(() => (auto ?? follower)?.tick()), autoSafely(() => round?.tick()))), 2000));
	let lines: ReturnType<typeof startLines> | undefined;
	// His computer on loan and the notices to his phones (loans.ts, push.ts): the primary server's, as the lines are.
	const phones = slot.primary ? createPush({ stateDir: slot.stateDir, now, log: (event, facts) => log.line(event, facts), paired: () => guiHost?.paired(), ...o.push }) : undefined;
	const loans = phones && startLoans({ slot, env, now, log: (event, facts) => log.line(event, facts), sessions: async () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))), alive, startedLater: async (other) => (o.startOf ? o.startOf(other) : startedLater(other, { hold: false })), push: phones.send, ready: () => guiHost?.paired() !== undefined, tell: async (session, text, messageId) => (await tellVia(() => client, serverId(slot), slot.stateDir, "line_notice")(session, text, undefined, { messageId })) !== false, ...o.loans });
	if (slot.primary) {
		machines = startMachines({ slot, version, run: cfg.run, sessions: join(env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "sessions"), now, log: (event, facts) => log.line(event, facts), link: () => link, ...(o.link?.policy ? { policy: o.link.policy } : {}), towers: () => towers, monitors: () => guiHost?.dialogs().hub.monitors() ?? [], integrationOff: () => integrationOff(env, slot.stateDir) });
		machines.record(); // before anything here is claimed
	}
	guiHost = createGuiHost({
		meter, reloads: () => reloads,
		...(auto ? { auto: autoPanel(auto, unattended) } : {}),
		...(machines ? { machines: machines.remote } : {}),
		listen: o.gui !== false, onAllow: (note) => allows.note(note),
		slot, kit, log, pid, version, started: () => own.started, birthOf, runs: (record) => runsAs({ alive, startOf, birthOf }, record), startedLater: gui.startedLater ?? (o.startOf ? async (other) => o.startOf!(other) : (other) => startedLater(other, { hold: false })), startWaitMs: gui.startWaitMs, waiting: gui.waiting,
		sessions: async () => { if (!client?.isConnected()) throw new Error("pi-intercom is not connected"); const there = await client.listSessions(); ship?.seen(there); return there; },
		// The board panel's tell (boardpanel.ts): one intercom message from the server; its Clear, the one user, went in todo pool B3, and the header kind stays for an older reader.
		tell: tellVia(() => client, serverId(slot), slot.stateDir),
		// The primary server holds the link itself (B3), so the GUI asks the holder in this process as the server, which the holder takes GUI requests from; before it runs, the channel reaches the holder's session. A secondary server holds none and its GUI says so (`no_link`, as its `link` request does): the channel would ask the primary's holder as a session that is not the GUI's host.
		link: gui.link ?? (!slot.primary ? elsewhereLink() : inProcessLink(createGuiLink({ events: kit.pi.events, id: () => serverId(slot), stateDir: slot.stateDir, agentDir: env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), log: (text) => log.line("link", { text }) }), () => link, () => serverId(slot))),
		status: () => ({ state: phase === "ready" ? "live" : phase, version, pid, mode, desk, uptimeMs: now() - startedAt, log: fileOf(slot, "log"), ...(own.lastError ? { lastError: own.lastError } : {}) }),
		restart: gui.restart ?? ((reason) => spawnRestart(cliBeside(), reason, "the GUI", serverEnv(env), slot.dir, undefined, true)),
		failed: (code, text) => recordError(code, text), tailscale: gui.tailscale, bundle: gui.bundle, bindWaitMs: gui.bindWaitMs, ...(gui.lan ? { lan: gui.lan } : {}), ...(gui.trainyard ? { trainyard: gui.trainyard } : {}),
		// The page's tower units: the service's state and queue in the net, the composer as a boss event, and the notices' buttons (towers is built below, after the GUI host, and may be absent).
		tower: towerPanel(() => towers, cfg.run), head: headSeam(slot, now), trainCars: () => cars?.book, asks: () => bossAsks, ...(slot.primary ? { need: () => round?.need, ship: () => ship?.page } : {}), watches: () => dog?.watches,
		waking: () => new Set([...asks.waking(), ...(waitsHub?.router.waking() ?? []), ...(waitsHub?.jobs.waking() ?? [])]), ...(slot.primary ? { lines: () => lines } : {}), ...(phones ? { loans: () => loans, push: phones } : {}),
		...(slot.primary ? { operateHost: makeOperateHost } : {}),
	});
	// The tower service (behind `towerRuns.enabled`): it stands in for each workspace's tower, and finds the tabs again when a new Herdr server takes over.
	// What `boss_server` does for a run (runtools.ts): the server answers it itself, so it can refuse an ally run's token and keep the restart limit.
	let prune: ReturnType<typeof startPrunes> | undefined;
	const maintenanceLeaving = () => Boolean(leaving) || phase === "stopping" || phase === "restarting";
	const ledgerSweep = slot.primary ? createLedgerSweep({ slot, env, now, skip: maintenanceLeaving,
		log: (event, facts) => log.line(event, facts), prune: () => prune!.run(),
		head: () => towers?.head.status()?.workspace,
		notice: (ws, text, key) => towers?.runs.notice(ws, text, key) ?? false,
		queued: (key) => towers?.runs.noticeState(key) !== "gone",
		world: () => cfg.world(), hasLiveTower: (ws) => Boolean(towers?.identityOf(ws)),
		...o.ledgerSweep,
	}) : undefined;
	const serverTools: ServerTools = {
		owner: (ticket) => ownerAnswer(ownerOps, ticket),
		...(ledgerSweep ? { ledgerSweep: ledgerSweep.run } : {}),
		status: () => ({ state: phase === "ready" ? "live" : phase, version, pid, mode, desk, uptimeMs: now() - startedAt, log: fileOf(slot, "log"), ...(own.lastError ? { lastError: own.lastError } : {}), ...(readRecord(slot)?.lastRestart ? { lastRestart: readRecord(slot)!.lastRestart } : {}) }),
		logs: (lines, pick) => tailLog(fileOf(slot, "log"), lines, undefined, pick),
		async restart(reason, by) {
			const soon = restartTooSoon();
			if (soon) throw new Error(soon);
			const trains = trainsRefusal(runningTrains(slot.stateDir, { now }), "ask the boss, whose /boss server restart goes ahead"); // A3: a tower run is no boss, and a restart cuts a running train
			if (trains) throw new Error(trains);
			restartAskedAt = now();
			log.line("restart-asked", { by, reason });
			const done = await (gui?.restart ?? ((why: string) => spawnRestart(cliBeside(), why, by, serverEnv(env), slot.dir)))(reason);
			if (done.status >= 400) restartAskedAt = undefined;
			if (done.status >= 400) throw new Error(`The restart did not start (${JSON.stringify(done.body)})`);
		},
	};
	// An unreadable config.json keeps the service on; the boss is told once per distinct problem, in the log and as the status's lastError.
	let toldConfig = "";
	const towerRuns = () => {
		const read = readTowerRuns(slot.stateDir);
		if (read.problem !== toldConfig) (toldConfig = read.problem ?? "", read.problem && recordError("config", read.problem));
		return read;
	};
	dog = startWatches({ net: guiHost.watchNet(), now, slot, holder: () => link?.holder, send: async (to, text, facts) => Boolean(await towers?.watchSend(to.workspace, to.session, text, facts).catch(() => false)), log: (event, facts) => log.line(event, facts), stops, ...(o.watches ? { over: o.watches } : {}),
		ward: { run: cfg.run, monitorPanes: () => new Set(guiHost!.dialogs().hub.monitors().map((m) => m.pane)), loopsDir: join(homedir(), ".pi", "loops"), owner: async (secret) => (cars ? cars.book.sessionOf(secret) : "the server is still starting"), queued: (session) => ((p) => p && placeWords(p[0]!))(queuedIn(readQueues(slot.stateDir, now(), lines?.reading()?.map((r) => r.look)), [session])) } });
	if (slot.primary) stops.push((reloads = startReloads({ acceptances: () => cars?.book.todoRead().lives.flatMap(l => l.notice?.todo?.acceptance ?? []) ?? [], priorVersion: prior?.version, dir: join(slot.stateDir, "reload"), stateDir: slot.stateDir, root: packageRoot(), version, now, log: (event, facts) => log.line(event, facts), read: () => guiHost!.watchNet().read(), lookup: (key) => guiHost!.watchNet().lookup(key), hub: () => guiHost!.dialogs().hub, world: () => cfg.world(), run: cfg.run, ...(o.herdr?.run && !o.herdr.call ? {} : { call: cfg.call }) })).stop); // the reload pass (reloadwire.ts, docs/specs/2026-12-09-command-center.md §5)
	threads = startThreads({ slot, env, now, client: () => client, log: (event, facts) => log.line(event, facts), stops, ...(o.threads ? { over: o.threads } : {}) }); // the review threads (threadsops.ts, docs/specs/2026-11-23-lite-b2-d-e-f.md §2)
	bossAsks = startAsks({ slot, now, watch: () => guiHost?.watchNet(), rotations: () => rotations(slot.stateDir), log: (event, facts) => log.line(event, facts), cardOpen: (card) => cardWaits(slot, card, now()), ...(loans ? { lend: (who, ask, yes) => void loans.open(who, ask, yes).catch((error: Error) => recordError("loan", error.message)) } : {}) }); // the questions to the boss (askops.ts, docs/specs/2026-11-28-boss-asks.md), in the slot's own folder
	stops.push(() => bossAsks?.stop());
	if (auto) stops.push((round = startRound({ slot, now, log: (event, facts) => log.line(event, facts), auto, asks: () => bossAsks, unattended, run: cfg.run, watch: () => guiHost!.watchNet(), client: () => client, tellHead: (text, key) => ((workspace) => workspace !== undefined && towers!.runs.notice(workspace, text, key))(towers?.head.status()?.workspace) })).stop); // the round of questions before the boss rests (autoround.ts, docs/specs/2026-12-25-auto-alert.md), the primary server's as auto mode is
	cars = startCars({ slot, head: () => towers?.head.status()?.workspace, run: cfg.run, now, startedAt, client: () => (client?.isConnected() ? client : undefined), startOf: o.startOf ?? (platform === "win32" ? startOf : (other) => startedLater(other, { hold: false })), birthOf, pendingStart: platform === "win32" && !o.startOf ? startedLater : undefined, log: (event, facts) => log.line(event, facts), keepTrains: () => maintenanceLeaving() || integrationOff(env, slot.stateDir), stops,
		tellTower: (text, key) => ((to) => to !== undefined && towers!.runs.notice(to, text, key))(towers?.head.status()?.workspace ?? towers?.status()[0]?.workspace) });
	waitsHub = startLinkWaits({ slot, env, now, busyLines:()=>lines?.reading()?.filter(r=>r.look.holders.some(x=>x.entry)).map(r=>r.look.line)??[], log: (event, facts) => log.line(event, facts), run: cfg.run, sessions: () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))), towers: () => towers, link: () => link, stops, asks, remote: () => machines?.remote, autoOn: () => auto?.view().on === true, client: () => client, serverId: serverId(slot), owners: () => procs, ...(o.waits !== undefined ? { tickMs: o.waits } : {}) });
	// The resource lines (linewatch.ts, docs/specs/2026-12-23-baton.md): one look at the table on Herdr's 5 s tick below, whose reading the towers get too; the primary server's, as the lines are the computer's.
	const listed = () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected")));
	lines = slot.primary ? startLines({ stateDir: slot.stateDir, env, now, log: (event, facts) => log.line(event, facts), run: cfg.run, sessions: listed, towers: () => towers, tell: tellVia(() => client, serverId(slot), slot.stateDir, "line_notice") }) : undefined;
	towers = createTowers({
		meter, ...(lines ? { lines: lines.reading } : {}), ...(loans ? { lend: (session, name, ask, yes) => loans.open({ session, name }, ask, yes) } : {}),
		ally: allyPort(() => link), allows, asks, cars: cars.book, waits: waitsHub.router,
		shipPress: (ask) => { if (!ship) throw new Error("the ship list is not kept here"); ship.allow(ask.repo, ask.id); },
		slot, cfg, env, connect: () => mod.connect(), online: () => online(), log, pid, startedAt, enabled: () => towerRuns().enabled, server: serverTools, unattended,
		link: async (body, from) => (!slot.primary ? { ok: false, code: "no_link", error: NO_LINK } : link ? link.request(body, from, true) : { ok: false, code: "no_holder", error: "The link holder is not running in the sb server yet; ask again in a moment" }),
		sessions: () => (client ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))),
		promptCommand: (workspace) => promptCommand(cliBeside(), slot.stateDir, workspace), ...((auto ?? follower) ? { auto: (auto ?? follower)! } : {}), ...o.towers, terminal,
		// A seam that watches the runs (tests) sees every signal too, and does not take the place of the notice to the controllers.
		kidsPort: { pages: () => guiHost?.pages() ?? 0, ...o.towers?.kidsPort },
		runs: { ...o.towers?.runs, signal: (sig) => { const r = runNotice(sig), sent = reporter?.notify(r.key, r.notice, r.scope); o.towers?.runs?.signal?.(sig); return sent; } },
	});
	if ((ship = startShip({ slot, env, now, run: cfg.run, log: (event, facts) => log.line(event, facts), client: () => client, towers: () => towers, unattended }))) {
		stops.push(ship.close);
		timers.push(setInterval(() => void meter.run("ship", () => ship!.look()), 60_000));
		void ship.look(); // what the server before left in the middle
	}
	stops.push(cfg.watch(() => {
		log.line("herdr-takeover");
		void towers?.takeover().catch((error: Error) => recordError("towers", error.message));
	}, () => (log.line("herdr-lost", { at: Date.now() }), towers?.runs.herdrLost())));
	// The stall watch (stallwatch.ts): a pi that froze is told to its workspace's tower from the registry's tick; it signals nothing.
	const stall = startStall({ dir: slot.dir, stateDir: slot.stateDir, pid, platform, now, log: (event, facts) => log.line(event, facts), run: cfg.run, sessions: () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))), towers: () => towers, ...(o.stall ? { over: o.stall } : {}) });
	let reportFacts:import('../capacity.ts').MainFacts[]=[];
	const night=boxLook(slot,now,pickupOn,(event,facts)=>log.line(event,facts));
	const stopResults=new Map<string,string>();
	const sampleReports=boxSampler(slot,version,now,stopResults,id=>guiHost?.dialogs().hub.bridgeOf(id)?.sb?.pi,()=>towers?.runs.running()??0);
	const reportOn=()=>{const device=link?.config().delegate?.device,holder=link?.holder,target=device&&holder?.resolveTeammate(device);return !!(device&&target&&target.ok&&unattended()&&link?.levelOf(device)==='dispatch'&&holder?.attendedOf(target.team,device)&&holder.capsFor(target.team,device).includes('report.v1'));};
	const activity = createMainActivity(now), poolBox = createPoolBox({ unread: () => cars?.book.unread !== undefined, tellEnded:tellVia(()=>client,serverId(slot), slot.stateDir,'capacity_notice'), reports:(team,device)=>link?.holder?.deviceId&&link.holder.reportDelegate(team,device)?{box:link.holder.deviceId,facts:reportFacts,cwd:id=>looked?.scope?.get(id)?.cwd,allowed:(id,opener)=>waitsHub?.delegateHears(id,opener)===true,tell:tellVia(()=>client,serverId(slot), slot.stateDir,'capacity_notice')}:undefined,stateDir: slot.stateDir, now, log: (event, facts) => log.line(event, facts), send: (team, device, m) => (link?.holder ? link.holder.sendPool(team, device, m) : Promise.reject(new Error("The link holder is not running"))), open: (w) => (towers ? towers.poolWorker(w) : Promise.reject(new NoTowerYet("the tower service is not running yet"))) }); // the box's side of the pool across devices (poolbox.ts)
	// The capacity watch (capops.ts, docs/specs/2026-11-24-capacity.md): the device row once a minute and its flags told to the towers and the standing main; the primary server's, as the link holder is.
	if (slot.primary) ((stop) => stop && stops.push(stop))(startCap({ meter, cars, stateDir: slot.stateDir, reportOn, work: (net) => machines?.look(net), activity: (facts, scope) => (reportFacts=facts, activity.sample(facts), (looked = { at: now(), facts, scope })), lines: () => lines?.reading(), monitorPanes: () => new Set(guiHost!.dialogs().hub.monitors().map((m) => m.pane)), toDelegate: (...a) => waitsHub?.toDelegate(...a) ?? Promise.resolve("no link holder runs"), delegateHears: (...a) => waitsHub?.delegateHears(...a), watches: (id) => dog!.watches.facts(id), now, log: (event, facts) => log.line(event, facts), run: cfg.run, sessions: () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))), towers: () => towers, unattended, autoOn: () => auto?.view().on === true, workerPoints: () => workerPointsOf(slot, towers?.status().map((r) => r.workspace) ?? [], now()), allies: () => link?.holder?.allySeen() ?? [], tellSession: tellVia(() => client, serverId(slot), slot.stateDir, "capacity_notice"), expectFor: (tower, main) => { const ws = towers?.status().find((r) => r.id === tower)?.workspace; if (ws) addExpect(slot, ws, { to: main, name: main.slice(0, 8), at: now(), first: "dispatched work" }, now()); }, bookFor: (e) => { const row = towers?.status().find((r) => r.id === e.tower); if (row) addEntry(slot.dir, { kind: e.kind, workspace: row.workspace, label: row.label, at: now(), from: e.from, to: e.to, route: e.route, text: e.text }, now()); }, from: serverId(slot), place: () => (link?.holder ? placeOf({ stateDir: slot.stateDir, now, log: (event, facts) => log.line(event, facts), holder: () => link?.holder, remote: () => machines?.remote, attended: () => link?.policyMode() === "attended" }) : undefined), poolReady:woke=>unattended()||!link?.holder||(!woke&&link.holder.poolCaughtUp()), box: {tick:async (round, held, bookUnread) => {
		await poolBox.tick(round, held, bookUnread);
		if(unattended())await night(link?.holder,link?.config().delegate?.device,reportFacts,towers,(id,opener)=>waitsHub?.delegateHears(id,opener)===true,tellVia(()=>client,serverId(slot), slot.stateDir,'capacity_notice'));
	}} }));
	// The auto watch (autowatch.ts): while auto mode is on, the head tower is woken about every 15 minutes with what the server's own state shows of each workspace; the primary server's, as auto mode is.
	if (auto) ((stop) => stop && stops.push(stop))(startAutoWatch({ auto, lines: () => lines?.reading(), slot, env, now, log: (event, facts) => log.line(event, facts), run: cfg.run, world: cfg.world, sessions: () => (client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected"))), towers: () => towers, stalls: () => stall?.list() ?? [], book: () => cars?.book, attended: () => !unattended(), ...(o.autoWatch ? { over: o.autoWatch } : {}) }));
	// A test supplying only its own run must never reach the real socket.
	const readProcesses = o.herdr?.run && !o.herdr.call ? undefined : socketProcessReader(cfg.call);
	procs = startProcs({ meter, readProcesses, dir: slot.dir, stateDir: slot.stateDir, env, pid, platform, now, log: (event, facts) => log.line(event, facts), run: cfg.run, events: cfg.events, ...(stall ? { watch: (table) => stall.sample(table) } : {}), primary: slot.primary, heavyTell: { tell: async (to, text) => (await tellVia(() => client, serverId(slot), slot.stateDir, "capacity_notice")(to, text)) !== false, head: (session) => lineageHead(slot.stateDir, session) }, ...(o.procs ? { over: o.procs } : {}), stops, leaving: () => Boolean(leaving) || phase === "stopping" || phase === "restarting" });
	let downSince: number | undefined;
	const herdrUp = o.herdrUp ?? (() => herdrListens({ slot, platform }));
	const lineSign = startSign({ stateDir: slot.stateDir, env, now, run: cfg.run, world: () => cfg.world(), sessions: listed, unitPane: (key) => guiHost!.watchNet().lookup(key)?.pane });
	const lineLook = () => { const watch = lines; if (watch && phase === "ready") void meter.run("lines", async () => { await watch.tick(); await loans?.tick(watch.reading()); await lineSign(watch.reading() ?? []); }).catch((error: Error) => log.line("error", { code: "lines", text: phrase(error.message, 200) })); };
	timers.push(setInterval(() => (lineLook(), void meter.run("herdr-poll", herdrUp).then((up) => {
		if (up) return void (downSince = undefined);
		downSince ??= now();
		if (mode === "detached" && phase !== "restarting" && phase !== "stopping" && now() - downSince >= (o.herdrGoneMs ?? HERDR_GONE_MS)) {
			recordError("herdr", `Herdr at ${slot.herdr} has not answered for ${Math.round((now() - downSince) / 1000)} s, so this server leaves`);
			void shutdown(0);
		}
	})), o.herdrPollMs ?? HERDR_POLL_MS));

	// The link holder (B3): the primary server only, built once the first connection is attached (the kit's channel needs a client). A computer with no team set up gets no channel, election, or files.
	const dialogsOut = () => (forwarder ??= new DialogForwarder({
		hub: guiHost!.dialogs().hub, read: guiHost!.dialogs().read, dispatcher: dispatcherLookup({ paneOf: (key) => guiHost!.dialogs().lookup(key)?.pane, list: () => panes(cfg.run), allyPanes: () => towers?.runs.allyPanes() ?? [], now }), admin: (team, device) => link?.holder?.isAdmin(team, device) ?? false, controllers: () => link?.holder?.dialogControllers() ?? [], online: (team, device) => link?.holder?.deviceOnline(team, device) ?? false, controllersKnown: () => link?.holder?.controllersKnown() ?? false, unit: (key) => unitLabel(guiHost!.dialogs().lookup(key)),
		post: async (team, device, kind, payload) => { if (!link?.holder) throw new Error("The link holder is not running"); await link.holder.sendDialog(team, device, kind, payload); },
		log: ({ event, ...rest }) => log.line(String(event), Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === "number" || typeof v === "boolean" ? v : phrase(v, 200)]))),
		now, notice: (key, notice, scope) => unitsOut().notify(key, notice, scope),
	}));
	/** `team\nlabel` a unit is told under (scrubbed) → its workspace id, for the report lookup: two workspaces may share a label, and a team reads only its own. */
	const unitWorkspaces = new Map<string, string>();
	let mainFacts: { at: number; facts: Promise<MainFact[]> } | undefined;
	const unitsOut = () => (reporter ??= new UnitReporter({
		controllers: () => link?.holder?.dialogControllers() ?? [], caps: (team, device) => link?.holder?.capsFor(team, device) ?? [], admin: (team, device) => link?.holder?.isAdmin(team, device) ?? false,
		// Per team: the units whose workspace has a pane inside that team's project, when its policy shares status. Labels and monitor commands leave this computer, so they pass the same scrub as a board's.
		units: async (team) => {
			const policy = link?.holder?.policyOf(team), rows = towers?.status() ?? [];
			for (const k of [...unitWorkspaces.keys()]) if (k.startsWith(`${team}\n`)) unitWorkspaces.delete(k);
			if (policy?.share !== "status" || !rows.length) return waitsHub?.jobUnits(team, policy?.share) ?? []; // the link jobs this box runs for the team's controllers are units too, under the same share (jobrun.ts)
			const here = await panes(cfg.run).catch(() => []), mons = guiHost!.dialogs().hub.monitors(), by = new Map<string, string[]>();
			for (const m of mons) {
				const ws = here.find((p) => p.pane_id === m.pane)?.workspace_id;
				if (ws) by.set(ws, [...(by.get(ws) ?? []), allyLabel(m.what)]);
			}
			return [...(waitsHub?.jobUnits(team, policy.share) ?? []), ...rows.filter((r) => here.some((p) => p.workspace_id === r.workspace && p.cwd !== undefined && inside(p.cwd, policy.project))).map((r) => {
				const unit = allyLabel(r.label);
				unitWorkspaces.set(`${team}\n${unit}`, r.workspace);
				return { unit, state: r.service?.state ?? r.state, monitors: (by.get(r.workspace) ?? []).slice(0, 6) };
			})];
		},
		// The later of the unit's last `tower_done` summary and the last `tower_send` text to this controller.
		report: (unit, device, team) => {
			const ws = unitWorkspaces.get(`${team}\n${unit}`), note = ws ? readNotes(slot, ws).at(-1) : undefined, sent = ws ? link?.holder?.lastSentTo(ws, device) : undefined;
			return note && (!sent || Date.parse(note.at) >= sent.at) ? note.note : sent?.text ?? "";
		},
		// The mains this controller may stop (unitstop.ts): its own, or the whole team's for an admin; only where the units are shared too. One reading of the broker and Herdr serves a pass (two seconds).
		mains: (team, device) => mainsOf({ team, device }, { active: activity.get, box: link?.holder?.deviceId, share: link?.holder?.policyOf(team)?.share, admin: (tm, d) => link?.holder?.isAdmin(tm, d) ?? false, facts: towers && (() => (mainFacts = !mainFacts || now() - mainFacts.at > 2000 ? { at: now(), facts: towers!.mains() } : mainFacts).facts) }),
		reports:async (team,device)=>{
			if(!reportOn()||!link?.holder?.deviceId||link.config().delegate?.device!==device||link.holder.policyOf(team)?.share!=='status'||!client?.isConnected())return;
			const sessions=await client.listSessions(), monitors=new Set(guiHost?.dialogs().hub.monitors().map(m=>m.pane));
			return sampleReports(link.holder.deviceId,device,reportFacts,sessions,f=>waitsHub?.delegateHears(f.session,f.openedFor)===true,tellVia(()=>client,serverId(slot), slot.stateDir,'capacity_notice'),monitors);
		},
		work: (team, device, pass) => machines?.list(team, device, pass),
		status: async (team, device, units, mains,reports, work) => { if (!link?.holder) throw new Error("The link holder is not running"); await link.holder.sendUnitStatus(team, device, units, mains,reports, work); },
		notice: async (team, device, n) => { if (!link?.holder) throw new Error("The link holder is not running"); await link.holder.sendDialog(team, device, "notice", n); },
		now, log: ({ event, ...rest }) => log.line(String(event), Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === "number" || typeof v === "boolean" ? v : phrase(v, 200)]))),
	}));
	const startLink = () => {
		if (link || !slot.primary || leaving) return;
		link = createLinkService({
			// The operate bridge (operatewire.ts) is built by the first message the holder hands it while the policy grants operate (never while the server leaves: a stopped bridge refuses opens itself); an attended computer never gets one.
			operate: (m) => boxOf()?.take(m),
			// The policy gained or lost an `operate` grant (the holder reads it at each tick): the ledger's slow reading of the net runs only while someone may operate here, and a box that grants nobody builds nothing.
			operateWatch: (on) => (on && !leaving ? boxOf()?.net.start() : (operateBox?.net.stop(), dropBox())),
			// An attended computer's holder takes operate as the controller (the box's `accept`, `refuse` and frames go to the host of the GUI that runs, which a box's caps check requires the holder to list); `/boss link operate` reads and ends its sessions.
			controller: { receive: (m) => operateHost?.receive(m), status: () => operateHost?.status() ?? [], offSince: () => operateSwitch.since(), off: () => { const done = operateSwitch.off(now()); operateHost?.off(); return done; }, on: () => { const done = operateSwitch.on(); if (done.saved) operateHost?.on(); return done; } },
			// A roster change or a stopped team: the box side rechecks its sessions, and the controller side closes the sessions of a team this device no longer runs (the holder answers nothing for it).
			onRoster: (team) => { operateBox?.onRoster(team); const holder = link?.holder, self = holder?.deviceId; if (operateHost && (!holder || !self || !holder.member(team, self))) operateHost.closeTeam(team); },
			// The host's clock follows the holder: one gained after a page is connected (or lost) pulses it.
			onHolder: () => operateHost?.on(),
			kit, stateDir: slot.stateDir, runsOn: () => readTowerRuns(slot.stateDir).enabled, version, pid, started: () => own.started,
			notify: (text, level = "info") => log.line("link-notice", { level, text: phrase(text, 300) }), deps: o.link,
			dialogAnswer: (a) => dialogsOut().answer(a), pool: poolSink({ remote: () => machines?.remote, attended:()=>link?.attended()===true,stateDir: slot.stateDir, now, log: (event, facts) => log.line(event, facts), holder: () => link?.holder, confirmed: (it) => void poolBox.confirmed(it), tell: (to, text) => tellVia(() => client, serverId(slot), slot.stateDir, "capacity_notice")(to, text) }), // the work pool across devices (poolwire.ts)
			// A `unit-stop` that passed the holder's checks: the tower service decides which main and whose, and the revoker carries it out (unitstop.ts). Its presence puts `unit-stop` in this box's caps.
			unitStop: async a=>{
				if(!['report-wrap','report-close'].includes(a.reason))return towers?towers.unitStop(a):Promise.reject(Error('The tower service is not running'));
				const h=link?.holder,hub=guiHost?.dialogs().hub;
				if(!hub||!h?.deviceId||!h.reportDelegate(a.team,a.from)||a.mode!=='quit')return;
				const f=reportFacts.find(x=>x.role==='main'&&x.duty!=='worker'&&handleOf(h.deviceId!,x.session)===a.handle);
				if(!f&&a.reason==='report-close'){dismissReport(slot.stateDir,a.from,a.handle);return;}
				if(!f||!waitsHub?.delegateHears(f.session,f.openedFor))return;
				const id=f.session,member=(await client?.listSessions())?.find(x=>x.id===id),all=await panes(cfg.run),pane=all.find(p=>p.pane_id===member?.herdrLocation?.paneId);
				if(!pane||pane.tokens?.sb_role!=='main'||pane.tokens.sb_opened_by?.startsWith('link:')&&pane.tokens.sb_opened_by!==`link:${a.from}`)return;
				const why=reportCloseRefusal({standing:pane.tokens.sb_duty==='standing'||f.duty==='standing',turn:!['idle','done'].includes(pane.agent_status??''),child:reportChildren(pane,all,now(),readCaps(join(slot.stateDir,'capacity'),now(),true).find(c=>c.session===id)?.runs),dialog:hub.answerable().some(x=>x.key===id),item:devicePool(slot.stateDir)?.some(x=>!!x.from?.give&&x.claim?.by===id),car:cars?.book.carHolders().has(id)});
				if(why){stopResults.set(id,why);return;}
				if(a.reason==='report-wrap'){
					const sent=await tellVia(()=>client,serverId(slot), slot.stateDir,'capacity_notice')(id,'Your duty asks you to wrap up. Use boss_wrap when your work is clear.');stopResults.set(id,sent?'wrap requested':'wrap not delivered');return;
				}
				const result=await hub.close(id,false,true);stopResults.set(id,result?.accepted?'closing':`busy: ${result?.reason??'no reply'}`);
			},
			...(machines ? { remote: machines.remote.sink } : {}),
			capAdjust: waitsHub!.capAdjust, jobs: waitsHub!.jobs.sink, owner: { answer: (ticket, project) => answerForPeer(ownerOps, ticket, project) }, // a box's worker cap moved by a teammate's standing main (capadjustops.ts), and the job wire (jobops.ts); their presence puts `cap.adjust` and `job.v1` in the caps
			// The tower service takes part in the holder's work (B6): an ask answered by a `tower-reply` is the main's, messages for a tower identity the server runs wake an ally run, and a `forward` answer reaches its run.
			tower: { asks: { take: (q) => ((t) => ((wait) => (t && wait ? { ...t, wait } : t))(t ? waitsHub?.router.answered(q.ask) : undefined))(asks.take(q)) }, waits: waitsHub!.holder, waitOps: (body, from) => waitsHub!.op(body, from), served: (identity) => towers?.allyWaiting(identity), confirmed: (to, dialogId, allow) => towers?.confirmed(dialogId, allow) ?? false, servedTowers: () => towers?.servedTowers() ?? [],
				openTower: towerOpener({ run: cfg.run, workspaces: terminal, towers: () => towers, now, home: o.link?.home ?? homedir(), agentDir: env.PI_CODING_AGENT_DIR ?? join(o.link?.home ?? homedir(), ".pi", "agent"),
					failed: (from, project, error) => void unitsOut().notify(`tower-open/${from}/${project}/${Math.floor(now() / 600_000)}`, { kind: "tower-open-failed", unit: allyLabel(project), text: `Could not open a tower for ${project}: ${error.message}` }, { device: from }) }) },
		});
		linkFirst = link.start();
		void linkFirst.then(() => operateHost?.on(), () => undefined); // a page that was connected before Link came up gets its clock now
	};
	/** The tower identities waiting for the server's own connection to come back (S4): `online` answers once the close events of the poll that brought a drop have run. */
	const reconnected: (() => void)[] = [];
	online = () => new Promise<void>((resolve) => setImmediate(resolve)).then(() => (client?.isConnected() || leaving ? undefined : new Promise<void>((resolve) => void reconnected.push(resolve))));
	let connecting = false, resolveFirst!: (ok: boolean) => void;
	const first = new Promise<boolean>((resolve) => (resolveFirst = resolve));
	let connectBegan = now();
	const connectLoop = async () => {
		if (connecting) return;
		connecting = true;
		connectBegan = now();
		for (let attempt = 0; !leaving && phase !== "restarting" && phase !== "stopping"; attempt++) {
			try {
				const next = await mod.connect();
				kit.attach(next);
				client = next;
				next.on("message", () => {});
				next.on("disconnected", (cause: unknown) => {
					if (client === next) {
						log.line("intercom-lost", dropReason(cause));
						connecting = false;
						void connectLoop();
					}
				});
				next.on("error", () => {});
				await next.connect({ name: "sb server", cwd: slot.dir, model: "straw-boss-server", pid, startedAt, lastActivity: now() }, serverId(slot));
				log.line("intercom-connected", { id: serverId(slot), intercom: mod.version, ms: now() - connectBegan });
				threads?.threads.sweep(); // Retry review notices that could not reach the owner while offline.
				reconnected.splice(0).forEach((resolve) => resolve());
				startLink();
				resolveFirst(true);
				break;
			} catch (error) {
				recordError("intercom", (error as Error).message);
				resolveFirst(false);
				await sleep(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!);
			}
		}
		connecting = false;
	};
	void connectLoop();
	await Promise.race([first, sleep(o.brokerMs ?? BROKER_MS).then(() => false)]);
	// The link holder has looked once (it is bound to the identities, which are registered, and the GUI ports come after it): a first look that is slow does not hold the start.
	if (linkFirst) await Promise.race([linkFirst, sleep(o.linkMs ?? LINK_MS)]).then(((began) => () => trace("link", began))(now()));
	// Every tower identity registers before the server answers as ready (and before the GUI ports are bound, B2), so the guard sees live towers again as early as it can after a restart.
	await Promise.race([towers.activate().catch((error: Error) => recordError("towers", error.message)), sleep(o.brokerMs ?? BROKER_MS)]);

	// The GUI binds the recorded ports last (under the stored token), after the intercom ids are as registered as they can be and, with the link holder in the server, after that.
	await guiHost?.start();
	// Not when the start gave up while it waited (a stop, a restart, a displacement): a timer made now would outlive `shutdown`, which has run its list already.
	if (slot.primary && !leaving && phase === "starting") {
		dialogsOut().start();
		if (attention) stops.push(guiHost.dialogs().hub.onChange(attention.changed));
		// A controller that gained `dispatch` mid-dialog gets it, a dialog unanswered for 30 minutes is told, and each controller's unit-status goes out when it changed or a minute has passed.
		timers.push(setInterval(() => void meter.run("dialogs-units", () => Promise.all([dialogsOut().tick(), unitsOut().tick(), machines?.tick()])), o.unitsMs ?? 15_000));
		// Auto mode's backstop (autoback.ts): a wait older than 30 s that a session on an older sb did not cancel gets the GUI's cancel, once, with an intercom message.
		if (auto) {
			const back = createBackstop({ auto, now, read: () => guiHost!.dialogs().read(), open: () => guiHost!.dialogs().hub.openIds(), answerable: () => guiHost!.dialogs().hub.answerable(), send: (key, target, answer) => guiHost!.dialogs().hub.send(key, target, answer), tell: tellVia(() => client, serverId(slot), slot.stateDir, "auto_notice"), kindOf: (key) => { const role = guiHost!.dialogs().lookup(key)?.role; return role === "train" ? "train" : role === "subagent" ? "subagent" : role === "run" || role === "ally" ? "run" : "main"; } });
			timers.push(setInterval(() => void meter.run("auto-backstop", () => back.tick()).catch((error: Error) => log.line("error", { code: "auto-backstop", text: phrase(error.message, 200) })), o.unitsMs ?? 5000));
		}
	} else log.line("dialog-forwarder", { state: "skipped", primary: slot.primary, leaving: Boolean(leaving), phase });
	if (!leaving && phase === "starting") {
		prune = startPrunes({ slot, env, now, carHolders: () => cars!.book.carHolders(), carNames: () => cars!.book.carNames(), log: (event, facts) => log.line(event, facts), skip: maintenanceLeaving, recovering: () => towers?.recovering() ?? false,
			panes: () => panes(cfg.run), workspaces: () => workspaces(cfg.run), sessions: () => client?.isConnected() ? client.listSessions() : Promise.reject(new Error("pi-intercom is not connected")), ...o.prune });
		stops.push(prune.stop);
		// The first look for finished trains comes after the first sweep: what is past its keep time goes and is not moved first.
		void prune.first.catch((error: Error) => recordError("state-prune", error.message)).then(() => {
			if (slot.primary && !maintenanceLeaving()) stops.push(startArchiver({ look: () => meter.run("train-archive", () => cars!.archiver!.look()) }, (event, facts) => log.line(event, facts), o.archiveEvery));
		});
		if (ledgerSweep) stops.push(ledgerSweep.start());
	}
	// Ready: `restarting` goes, and the start-error of this attempt (and any before it) with it.
	if (phase === "starting") {
		phase = "ready";
		if (past) { await past.drain(); timers.push(setInterval(past.drain, 60_000)); }
		mover = createMover({ env, run: cfg.run, stateDir: slot.stateDir, slot: slot.hash, now, sleep, alive, sessions: listed,
			log: (event, facts) => log.line(event, facts),
			notice: moveNotice(slot, now, (ws, text, key) => towers?.runs.notice(ws, text, key) ?? false),
			served: ws => !!towers?.identityOf(ws),
			check: (session, movePid) => guiHost!.dialogs().hub.reload(session, { pass: "move", noteOnly: true, armed: false, movePid }) });
		stops.push(mover.stop);
		mover.start();
		// The last error of the server before this one (kept so a restart changes nothing a page holds) is history once this one is ready; an error of this attempt stays.
		const stale = own.lastError !== undefined && own.lastError === prior?.lastError;
		if (stale) delete own.lastError;
		updateRecord(slot, (r) => {
			if (r.pid !== pid) return undefined;
			const { restarting: _restarting, ...rest } = r;
			if (!stale) return rest;
			const { lastError: _history, ...current } = rest;
			return current;
		});
		clearStartError(slot);
		log.line("ready", { ms: now() - startedAt });
		void attention?.tick();
		markReady(true);
	}
	return handle;
}

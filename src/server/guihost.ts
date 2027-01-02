import { phrase } from "./phrase.ts";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { musicDirOf } from "../music.ts";
import { fileURLToPath } from "node:url";
import type { Bridge } from "../bridge.ts";
import { createCloser } from "../closer.ts";
import type { Reply as HttpReply } from "../control.ts";
import { createDeploys } from "../deploy.ts";
import { type AllowNote, createHub, type Hub } from "../dialogs.ts";
import { BUNDLE, type Gui, type GuiOptions, startGui } from "../gui.ts";
import { alive } from "../remote.ts";
import { sameBegan } from "../procs/proc.ts";
import { sameLater } from "../startof.ts";
import { answers, boundedWait, type GuiRecord, listening, postServer, readRecord as readGuiJson, writeRecordFile } from "../handover.ts";
import type { Session } from "../intercom/session.ts";
import { type GuiLink, homeLink } from "../link/guiport.ts";
import type { OperateHost } from "./operatehost.ts";
import type { AskOps } from "./askops.ts";
import { latestReceipt } from "../commandmail.ts";
import { commandOwner } from "../seat.ts";
import { leadSessions } from "../lead.ts";
import { type Found, type Net, netSource, type Ref, type TowerView } from "../net.ts";
import { createPlainClose } from "../plainclose.ts";
import { createPlainPanes, type PlainPanes } from "../plainpanes.ts";
import type { TowerPanel } from "../control.ts";
import type { HeadSeam } from "../nethead.ts";
import type { TowerEnd } from "./towerpanel.ts";
import { identity, type Run, switchRemote, tailscale } from "../remote.ts";
import { createLanDevices } from "../devices.ts";
import { createOpenings } from "../openings.ts";
import { createIntents } from "../trust/intent.ts";
import { createSpawn } from "../spawn.ts";
import { trustDir } from "../trust/files.ts";
import { createTrustServe } from "../trust/serve.ts";
import type { Kit } from "../state.ts";
import { type Log, tailLog } from "./log.ts";
import { createAnswered } from "../answered.ts";
import { createAgents } from "./agents.ts";
import { answeredFileDeps } from "./answeredfile.ts";
import { createLanHost, type LanHost, type LanSeams } from "./lanhost.ts";
import { CHOICES, said } from "../views.ts";
import { isView, readView, type ServerView, storedIs, storedZen, writeView, ZEN_REFUSED, ZEN_STORED } from "./guiprefs.ts";
import { dropSecrets, keepSecrets, type Lost, readSecrets } from "./guisecrets.ts";
import { fileOf, readRecord, type ServerRecord, type Slot, updateRecord, writeJson } from "./record.ts";
import type { Reply, Request } from "./socket.ts";
import { type TrainyardOptions, trainyardSeam } from "./trainyard.ts";
import { boardSeam } from "../boardview.ts";
import { type JobMeter, metered } from "./costmeter.ts";
import { createBoardPanel, type Told } from "./boardpanel.ts";
import { createLinePanel } from "./linepanel.ts";
import type { Loans } from "./loans.ts";
import type { createLineWatch } from "./linewatch.ts";
import { heavyLook } from "../heavyslots.ts";
import { readSlotUse } from "./slotuse.ts";
import { linesView } from "../lineview.ts";
import type { WatchBook } from "../restnet.ts";
import { parkAll } from "./parkall.ts";
import { createToolbox } from "../toolbox/panel.ts";
import { gapText, packageGap, rootOfCli } from "./whole.ts";
import { localeOf } from "../locale.ts";
import { newer } from "../semver.ts";
import { createRulesPage, RULES_SINCE } from "./rulespage.ts";
import type { ReloadPasses } from "./reloadpass.ts";
import type { Remote } from "./remote.ts";
import type { AutoRound } from "./autoround.ts";
import type { ShipPage } from "./shippage.ts";

// The GUI inside the sb server (docs/specs/2026-10-26-sb-backend.md, What moves out of pi sessions, GUI, `gui.json` and its successor): the page's server (gui.ts), the dialog hub, trust questions,
// spawn and deploys, the closer, the mirrors, documents and uploads, and remote access over Tailscale, which a pi session ran until 0.45.0 (host.ts). It runs on the server's own intercom
// session: the hub owns `straw-boss/gui/<hash of the server's id>` with no local bridge, and the bridges in sessions follow `gui.json`'s `ownerSession` to it as before.
//
// The GUI starts when the server does, on the ports the last one recorded (a port that is not free for 5 s is replaced) under the token and CSRF secret the last listener stored in gui-secrets.json (guisecrets.ts):
// a restart, an upgrade, a crash, a reboot, or a start after a stop keeps the address, the CSRF secret and the paired devices (D27, the boss's choice; the risk it accepts is RC3-F002's, in the spec). A new token, with the paired
// devices cleared, comes only when the store is missing or corrupt, when a listener could not get both of its ports back, and when the boss rotates on purpose (`/boss gui rotate`, `gui-rotate`). It does not start when it was stopped on purpose
// (`/boss gui stop`: `gui.stopped` in server.json, `stopped` in gui.json). Only the boss's own commands start a GUI that was stopped. gui.json is written by this server under the unchanged contract, and
// server.json's `gui` is `{ port, token, stopped }`.
//
// What a session asks over the control socket (server-look.ts):
//   gui {boss}            the GUI's URL, started if it is not running; refused with `stopped` for an automatic ask when it was stopped on purpose (`boss`: the boss's own, which starts it)
//   gui-stop              stops the GUI listeners and takes the remote entry down (remote stays wanted); marks the GUI stopped on purpose
//   gui-remote {on}       turns remote access on (answers the lines of the pairing QR) or off; the boss's own, so it starts a stopped GUI
//   gui-pair              a new one-time pairing link while remote access is on
//   gui-rotate            a new token and CSRF secret, every paired device unpaired; the boss's own, so it starts a stopped GUI (answers like `gui`)
//   gui-view {view?}      the server's default view (`/boss gui view`): tells it, or stores `auto`, `standard`, `geek`, `raven`, `storybook`, or `quiet` in gui-prefs.json (`zen` is a mode and refused) and tells the open pages; it does not start a stopped GUI. Only this request writes it (the page has no route for it)
// and what the page asks of the server panel (this computer's page only): status, restart, and the log (control.ts `server`).

/** Binding the recorded ports: a restart's old server is still letting go of them for a moment. */
export const BIND_WAIT_MS = 5000;
/** How long a start waits for a live older host to let go of the GUI it was asked to hand over. */
const RECLAIM_WAIT_MS = 5000;
/** How long the hand-over waits for the start time of the process gui.json names (Windows: the CIM read takes 3.5 s and more, and the reclaim runs once, after the broker wait). */
const RECLAIM_START_WAIT_MS = 6000;
/** The control requests of Wi-Fi access (lanhost.ts), and what a secondary slot's server answers them. */
const LAN_CMDS = ["gui-lan", "gui-lan-pair", "gui-lan-pending", "gui-lan-approve", "gui-lan-reset", "gui-lan-files", "gui-lan-face", "gui-lan-ca"];
const LAN_SECONDARY = "Wi-Fi access is served by the default Herdr's sb server";
/** How long a start waits for remote access to come back before it goes on. */
const RESUME_WAIT_MS = 3000;
/** A net reading this recent is shared by the timers that read the net (the auto backstop, the dialog forwarder). */
export const SHARE_MS = 2000;

const SHIP_NOT_YET = { status: 503, body: { error: "unavailable", reason: "The ship list is not read yet; try again in a moment." } };
const NOT_YET = { status: 503, body: { error: "unavailable", reason: "The questions are not kept yet; try again in a moment." } };
export interface GuiHostOptions {
	meter?: JobMeter;
	slot: Slot;
	kit: Pick<Kit, "pi" | "cfg" | "me">;
	log: Log;
	pid: number;
	version: string;
	/** This server's start time, once it is known (on Windows it comes late). */
	started(): string | undefined;
	/** The birth of a process (procs/birth.ts), this server's among them: gui.json carries it beside the start time, and the hand-over compares it. */
	birthOf?(pid: number): string | undefined;
	/** The server's intercom session, listed sessions included. */
	sessions(): Promise<Session[]>;
	reloads?(): ReloadPasses | undefined;
	/** A gate or an approval that closed with an explicit yes, as the dialog hub saw it (allows.ts): the tower service takes an ally run's gated tool call only against one. */
	onAllow?(note: AllowNote): void;
	/** Called each time a GUI request starts waiting for a rotation in flight (a test orders its asks by it). */
	waiting?(): void;
	/** Whether the process a gui.json names still runs as that process (pid alive, started when the record says): only then is it asked for anything. */
	runs?(record: Pick<GuiRecord, "pid" | "started" | "birth">): boolean;
	/** A process's start time once it is known (Windows: a background read; `startOf` is undefined until it is in); undefined when it cannot be told. */
	startedLater?(pid: number): Promise<string | undefined>;
	/** How long the hand-over waits for it; `RECLAIM_START_WAIT_MS` by default. */
	startWaitMs?: number;
	/** Whether the GUI listens; false (`gui: false`) keeps only the hub and its gate tracking, which the terminal's yes of an ally run's gated call needs. */
	listen?: boolean;
	/** The GUI's way to the link holder. */
	link: GuiLink;
	/** The unattended machines (remote.ts), on the primary server. */
	machines?: Pick<Remote, "read" | "sent" | "count">;
	/** The controller's end of operate (operatehost.ts): the boxes this computer operates show in the net the pages read. A GUI owns and stops the host it is given (a stopped host is final), so each GUI that starts asks for a new one. Only a primary server has one. */
	operateHost?: () => OperateHost;
	/** The tower service of a workspace for the net, and the composer's and notices' way to it (towers.ts). */
	tower?: { view(workspace: string): TowerView | undefined } & TowerPanel & Partial<TowerEnd>;
	/** The head tower in the net: its key, asks, and chapters (headnet.ts). */
	head?: HeadSeam;
	/** Seams of the trains' reading for a test (the load, the clock, whether a writer runs); the reading itself is the server's (trainyard.ts) and is off with the merge train. */
	trainyard?: Partial<Pick<TrainyardOptions, "load" | "now" | "alive" | "platform">>;
	/** Auto mode's panel (autoops.ts), once the server has built it. */
	auto?: GuiOptions["auto"];
	/** The Asks (askops.ts), once they exist (main.ts builds them after the GUI host, over its readings): the net's `asks` and the page's answer route. */
	asks?: () => Pick<AskOps, "view" | "answer"> | undefined;
	/** The need cards kept for him (autoround.ts `need`), once the round exists; the primary server's alone. */
	need?: () => AutoRound["need"] | undefined;
	/** The ship list for his page (shippage.ts), once the registries are read; the primary server's alone. */
	ship?: () => ShipPage | undefined;
	/** The loan of his computer and the notices to his phones (loans.ts, push.ts); the primary server's alone. */
	loans?: () => Pick<Loans, "view" | "seen"> | undefined;
	push?: import("./push.ts").Push;
	/** The server's watch of the resource lines, once it exists (main.ts builds it after the GUI host): the net's `lines` and the boss's acts on them. Only the primary server has one. */
	lines?: () => ReturnType<typeof createLineWatch> | undefined;
	/** The server's watches, once they exist (main.ts builds them after the GUI host): why a unit rests (restnet.ts). */
	watches?: () => WatchBook | undefined;
	waking?: () => ReadonlySet<string>;
	/** The server's book of cars, once it exists (main.ts builds it after the GUI host): the yard tells a car's notice from it (trainyard.ts). */
	trainCars?: TrainyardOptions["book"];
	/** One message to a live session from the server (the work board's Clear tells a stale line's writer, boardpanel.ts); whether the broker took it. Without it a clear tells nobody. */
	tell?(session: string, text: string): Promise<Told>;
	/** What the page's server panel shows. */
	status(): Record<string, unknown>;
	/** Asks the server to restart as the GUI's button does; the reply goes to the page. */
	restart?(reason: string): HttpReply | Promise<HttpReply>;
	/** Told of a failure that is worth a `lastError`. */
	failed(code: string, text: string): void;
	tailscale?: Run;
	bundle?: string;
	bindWaitMs?: number;
	/** Wi-Fi access's seams (tests): the interfaces it reads, the address it binds, the clock and timers, the computer's name. */
	lan?: LanSeams;
}

/** The hub of a server has no bridge of its own: no pi session runs in it, so every call that would reach "this session's" bridge finds none. */
const NO_BRIDGE: Bridge = {
	deliver() {}, sync() {}, probe: () => ({ editor: "unknown" }), commands: () => [], form() {},
	close: () => ({ accepted: false, reason: "The sb server is no pi session." }), closeCheck: () => undefined, pull: async () => ({ reason: "no_editor" }),
};

export function createGuiHost(o: GuiHostOptions) {
	const { slot, kit, log, pid } = o, { cfg } = kit, id = kit.me(), dir = slot.dir, ts = o.tailscale ?? tailscale;
	const owner = `sb server (pid ${pid})`;
	let gui: Gui | undefined, hub: Hub | undefined, opening: Promise<Gui> | undefined, closing = false;
	/** The default view devices that follow the server get (guiprefs.ts); gui.json carries it for a shell unless it is `auto`. */
	let view: ServerView = readView(dir);
	/** Wi-Fi access of the GUI that runs (lanhost.ts): its listeners, CA, marks, and the control requests that concern them. */
	let lan: LanHost | undefined;
	/** Why remote access is off though the boss wanted it on, told by `up` and the panel. */
	let remoteNote: string | undefined;
	/** Set while the boss's rotation runs: the GUI commands wait for it, and the start it makes says why its token is new. */
	let rotating: Promise<unknown> | undefined;
	// Built once for this process (`lock`: one opening at a time, for every GUI this process starts): pi-intercom has no unregister, so a channel the hub registered stays, and the same hub serves the GUI again after a stop.
	const deploys = createDeploys(), openings = createOpenings(join(slot.stateDir, "openings.json")), intents = createIntents(), lock = { busy: false }, trust = createTrustServe({ dir: trustDir(slot.stateDir), herdr: slot.herdr, world: () => cfg.world(), opening: deploys.openingOf });
	// The record of answered blocks (answered.ts): one file beside paired.json, mode 600, shared by every page of this server and read again by the next.
	const answered = createAnswered(answeredFileDeps(join(dir, "answered.json")));
	const live = async (session: string) => (await o.sessions()).some((x) => x.id === session);

	/** The hub, built when the server starts and kept for the process: it tracks the gates for the tower service whether or not a page listens (dialogs.ts `track`). */
	const theHub = () => (hub ??= createHub(kit.pi, id, NO_BRIDGE, o.onAllow));

	/**
	 * What the last GUI recorded, for a start to prefer: server.json's port (else gui.json's, else the stored secrets'), with the remote port of gui.json when that record is of the same local port (else the stored secrets' when they
	 * are of it). `keep` is the stored token and CSRF secret with the pair of ports they belong to, kept only while no record names another token, and `lost` says why there are none: the listener keeps them only when it binds that pair.
	 */
	const recorded = () => {
		const record = readRecord(slot), seen = readGuiJson(dir), was = record?.gui, read = readSecrets(dir);
		// A record that names another token than the store's was written by a build that ignores the store (a downgrade, a 0.45 host) on these ports, either record naming it: its token is the one the boss last saw, and the store is of an older listener (RVD27-F001).
		const stored = "secrets" in read && [was?.token, seen?.token].some((t) => t !== undefined && t !== read.secrets.token) ? { lost: "stale" as Lost } : read;
		const keep = "secrets" in stored ? stored.secrets : undefined;
		const port = was?.port ?? seen?.port ?? keep?.port;
		return { port, remotePort: (seen && seen.port === port ? seen.remotePort : undefined) ?? (keep && keep.port === port ? keep.remotePort : undefined), keep, lost: "lost" in stored ? stored.lost : undefined, stopped: Boolean(was?.stopped) };
	};
	const mark = (change: (gui: NonNullable<ServerRecord["gui"]>) => NonNullable<ServerRecord["gui"]> | undefined) => updateRecord(slot, (r) => {
		if (r.pid !== pid) return undefined;
		const next = r.gui && change(r.gui);
		return next ? { ...r, gui: next } : undefined;
	});
	/** This server's start as gui.json carries it. */
	const began = () => ((started, birth) => ({ ...(started ? { started } : {}), ...(birth ? { birth } : {}) }))(o.started(), o.birthOf?.(pid));
	/** gui.json under the unchanged contract: pid and start time name this server. */
	const writeGuiJson = (running: Pick<Gui, "port" | "remotePort" | "token" | "csrf">, stopped = false) => {
		const record: GuiRecord = { pid, ...began(), port: running.port, remotePort: running.remotePort, token: running.token, csrf: running.csrf, owner, ownerSession: id, version: o.version, herdr: slot.herdr, trust: 1, ...(view !== "auto" ? { view } : {}), ...(stopped ? { stopped: true } : {}) };
		writeRecordFile(dir, record);
	};
	const guiJsonStopped = (on: boolean) => {
		const seen = readGuiJson(dir);
		if (seen) writeRecordFile(dir, (({ view: _was, ...rest }) => ({ ...rest, ...(view !== "auto" ? { view } : {}) }))({ ...seen, pid, birth: undefined, ...began(), owner, ownerSession: id, version: o.version, ...(on ? { stopped: true } : { stopped: undefined }) }));
	};

	/** gui.json says the default view too, while this server owns the record (a record of another process is not ours to change). */
	const guiJsonView = () => {
		const seen = readGuiJson(dir);
		if (seen?.pid === pid) writeRecordFile(dir, (({ view: _was, ...rest }) => ({ ...rest, ...(view !== "auto" ? { view } : {}) }))(seen));
	};
	const unstarted = () => {
		const seen = readGuiJson(dir);
		if (seen?.pid === pid && seen.started) writeRecordFile(dir, (({ started: _started, birth: _birth, ...rest }) => rest)(seen));
	};

	const sessions = () => o.sessions();
	const toolbox = createToolbox({ env: cfg.env, stateDir: slot.stateDir, sessions, reloads: () => o.reloads?.() });
	/** The sessions of this computer whose sb is older than the rules: what he rules does not reach them. */
	const oldSessions = async () => {
		const at = theHub(), net = await sharedNet().recent(SHARE_MS);
		return net.bases.filter((b) => !b.box).flatMap((b) => [...(b.tower ? [b.tower] : []), ...b.tabs.flatMap((t) => t.units), ...b.outside]).flatMap((u) => ((b) => (b && (!b.sb?.version || newer(RULES_SINCE, b.sb.version)) ? [{ session: u.key, agent: ("agent" in u && u.agent) || u.key, name: u.name }] : []))(at.bridgeOf(u.key)));
	};
	const rulesPage = createRulesPage({ slot, now: () => cfg.now(), locale: () => localeOf(cfg.env, slot.stateDir), oldSessions });
	const unsaved = (g: Gui) => g.access.unsaved();
	/** A server that starts here picks up where the last one left off: remote access comes back when it was wanted on (no QR; a failure is told, and the wish stays for the next start), and a serve entry a crashed server left goes when it was not. */
	const resume = async (g: Gui) => {
		remoteNote = undefined;
		if (!g.access.wanted) return void (await switchRemote(g, false, dir, ts, true).catch(() => {}));
		try {
			const [now, remembered] = [await identity(ts), g.access.remembered];
			if (remembered && (remembered.host !== now.host || remembered.login !== now.login)) {
				await switchRemote(g, false, dir, ts, true).catch(() => {});
				remoteNote = `Remote access stays off: the Tailscale identity is now ${now.login} on ${now.host}, not ${remembered.login} on ${remembered.host} that the paired devices belong to; sign in as that identity again, or turn it on here with /boss gui remote (that unpairs the old devices)`;
				return void log.line("remote-off", { why: "identity" });
			}
			await switchRemote(g, true, dir, ts);
			log.line("remote-on");
		} catch (error) {
			remoteNote = `Remote access stays off: ${(error as Error).message}; it is tried again when the server next starts`;
			log.line("remote-off", { why: phrase((error as Error).message, 200) });
		}
	};

	/** `pid`'s start time, waited for up to the bound; undefined when it is not told in time. */
	const startOfLater = (pid: number): Promise<string | undefined> => {
		if (!o.startedLater) return Promise.resolve(undefined);
		return boundedWait(o.startedLater(pid), o.startWaitMs ?? RECLAIM_START_WAIT_MS);
	};
	/**
	 * A GUI that a live older host still serves (a pi session before 0.46.0, which the first start after an upgrade finds beside it): the host is asked to hand over as an older build's takeover does
	 * (`server/stop` with `take`; its serve entry goes with it), and waited for until its page stops answering, so this server binds the same port (under a token of its own: the host's page does not follow). A host that refuses
	 * (another sb server, which answers 409) or stays up is left alone, and the bind falls back to another port. Returns whether a host let go.
	 */
	const reclaim = async (): Promise<boolean> => {
		const seen = readGuiJson(dir);
		if (!seen || (seen.pid === pid && sameBegan(seen, began()) !== false)) return false;
		// Nothing is sent to a port whose recorded process is gone: another process that took it has not earned the token and CSRF secret (B2 re-check N1).
		if (!(o.runs ?? ((r) => alive(r.pid)))(seen)) return false;
		// An alive pid is not the process: on Windows another account's process may hold the number a crashed host left, and it may have bound the recorded port first. The token and the CSRF secret go
		// only to a process whose start time is KNOWN and the record's own, so an unknown time (the Windows cache is cold, the read is slow or failed) or a record without one skips the hand-over; the cost is a moved
		// port, or a second GUI beside a 0.45 host, and no secret is sent (sec-F001).
		const same = seen.started ? await sameLater(seen, { startedLater: startOfLater, birthOf: o.birthOf }) : undefined;
		if (same !== true) {
			log.line("gui-reclaim-skipped", { pid: seen.pid, why: !seen.started ? "no-start-recorded" : same === undefined ? "start-unknown" : "start-differs" });
			return false;
		}
		if (!(await answers(seen))) return false;
		log.line("gui-reclaim", { from: phrase(seen.owner, 120), pid: seen.pid });
		if ((await postServer(seen, "server/stop", { by: owner, take: true }, 2000)).status !== 202) return false;
		// Whether the old host has let go is asked of the port without the token (a connection, nothing sent): the process that binds the freed port first is not necessarily this one, and has not earned it (RC2-F001).
		for (const end = Date.now() + RECLAIM_WAIT_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (!(await listening(seen.port))) return true;
		return false;
	};
	const boardDir = join(slot.stateDir, "board");
	const plain: PlainPanes = createPlainPanes(undefined, (ref) => plainClose.idle(ref)), plainClose = createPlainClose({ call: cfg.call, get: (id) => plain.get(id), now: () => cfg.now(), note: (event, facts) => log.line(event, facts) });
	/** One source (and read queue) for the GUI and watchdog, even if the watchdog reads before the GUI starts. */
	const sharedNet = () => {
		if (current) return current;
		const board = boardSeam({ dir: boardDir, now: () => cfg.now(), ...(o.lines ? { lines: () => o.lines!()?.reading() } : {}) });
		const trainyard = trainyardSeam({ env: cfg.env, stateDir: slot.stateDir, ...(o.trainCars ? { book: o.trainCars } : {}), ...o.trainyard });
		return current = netSource({ plain, ...(o.auto ? { auto: () => o.auto!.snap(), autoable: () => o.auto!.available() } : {}), ...(o.watches ? { watches: o.watches } : {}), ...(o.waking ? { waking: o.waking } : {}), ...(o.lines ? { lines: () => ((rows) => rows && linesView(rows, () => ({ ...heavyLook(slot.stateDir, cfg.now()), use: readSlotUse(slot.stateDir, cfg.now()) })))(o.lines!()?.reading()) } : {}), ...(o.tower ? { services: (workspace: string) => o.tower!.view(workspace) } : {}), ...(o.head ? { head: o.head } : {}), run: cfg.run, world: cfg.world, sessions, trust, leads: () => leadSessions(slot.stateDir), command: () => commandOwner(slot.stateDir, cfg.now()), commandReceipts: () => (["in", "out"] as const).flatMap(key => latestReceipt(slot.stateDir, key) ?? []), hub: theHub(), agents: createAgents({ stateDir: slot.stateDir, primary: slot.primary, now: () => cfg.now(), log: (event, facts) => log.line(event, facts) }),
			board: { ...board, pool: metered(o.meter, "gui-pool", board.pool) },
			trainyard: { ...trainyard, yards: metered(o.meter, "gui-trains", trainyard.yards), load: metered(o.meter, "gui-load", trainyard.load) },
		});
	};
	// The watchdog routes' view of the readings (watchread.ts): the listeners outlive a GUI that stops and starts, and one that throws is not the page's problem.
	const watchers = new Set<(net: Net) => void>();
	let lastNet: Net | undefined;
	const told = (net: Net): Net => {
		lastNet = net;
		for (const cb of watchers) try { cb(net); } catch (error) { log.line("error", { code: "watch", text: phrase((error as Error).message, 200) }); }
		return net;
	};
	const begin = async (prefer: ReturnType<typeof recorded>, wait: number): Promise<Gui> => {
		theHub();
		const net = sharedNet();
		// `running` is read by the page's remote buttons, which only come once the server is up.
		let running!: Gui;
		// Wi-Fi access belongs to the primary slot (one port, one CA, one name per computer): a secondary server builds the host too, to refuse its requests in words, and never writes lan.json.
		const host = createLanHost({ dir, primary: slot.primary, log, ...(o.lan ? { seams: o.lan } : {}), notice: (waiting) => void updateRecord(slot, (r) => (r.pid === pid ? (({ lanNotice: _gone, ...rest }) => ({ ...rest, ...(waiting.length ? { lanNotice: waiting } : {}) }))(r) : undefined)) });
		running = await startGui({
			meter: o.meter, slow: (part, ms) => log.line("gui-tick-slow", { part, ms }), toolbox, rules: rulesPage, ...(o.machines ? { machines: o.machines } : {}),
			read: async (pages): Promise<Net> => {
				const read = told(await net.read());
				if (pages) void plainClose.look(plain.refs()).catch(() => {}); // behind the reading, for the next one
				const link = await homeLink(o.link), asks = o.asks?.()?.view(read), need = o.need?.()?.count(), loan = o.loans?.()?.view(); // the watchers kept the Asks in step with this reading
				return { ...(o.ship?.()?.beside(read) ?? read), rules: rulesPage.count(), ...((machines) => (machines ? { machines } : {}))(o.machines?.count()), ...(asks?.length ? { asks } : {}), ...(need ? { need } : {}), ...(loan ? { loan } : {}), ...link };
			},
			...(o.auto ? { auto: o.auto } : {}), asks: { answer: (id, json, remote) => o.asks?.()?.answer(id, json, remote) ?? NOT_YET },
			...(o.need ? { need: { read: () => o.need!()?.read() ?? NOT_YET, answer: (json, remote) => o.need!()?.answer(json, remote) ?? NOT_YET } } : {}),
			...(o.ship ? { ship: { log: (repo, run) => o.ship!()?.log(repo, run) ?? SHIP_NOT_YET, press: async (key, action, json, remote) => o.ship!()?.press(key, action, json, remote) ?? SHIP_NOT_YET } } : {}),
			...(o.loans ? { loan: (json) => o.loans!()?.seen(json) ?? false } : {}), ...(o.push ? { push: o.push } : {}),
			...(o.lines ? { line: createLinePanel({ watch: o.lines, now: () => cfg.now(), log: (event, facts) => log.line(event, facts) }) } : {}),
			board: createBoardPanel({ dir: boardDir, read: () => net.read(), tell: o.tell ?? (async () => false) }),
			net, stateDir: slot.stateDir, call: cfg.call, hub, dir: o.bundle ?? BUNDLE, paired: join(dir, "paired.json"), answered, port: prefer.port, remotePort: prefer.remotePort, ...(prefer.keep ? { keep: prefer.keep } : {}), bindWaitMs: wait, desk: cfg.env.STRAW_BOSS_DESK === "1", view, music: musicDirOf(cfg.env),
			lan: { panel: host.panel, overlay: host.faces, ...(slot.primary ? { file: join(dir, "lan.json") } : {}), notify: host.event, log: (event, fields) => log.line(event, Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : JSON.stringify(v)]))) },
			link: { call: (name, args) => o.link.call(name, args), enable: () => o.link.enable() }, ...(o.operateHost ? { operateHost: o.operateHost() } : {}), ...(o.tower ? { tower: o.tower } : {}), trust: { answer: trust.answer, watch: trust.watch },
			server: { status: () => o.status(), log: (lines) => tailLog(fileOf(slot, "log"), lines), restart: async (reason) => (o.restart ? o.restart(reason) : { status: 501, body: { error: "unavailable", reason: "This server cannot restart itself." } }) },
			// An older build's /boss gui stop: the GUI stops, and nothing starts it again but the boss's own command. Its takeover is refused (409): that build reports the GUI as stale and leaves it alone.
			refuseTake: true,
			onStop: (asked) => { log.line("gui-stop-asked", { by: phrase(asked.by, 120), take: asked.take }); void stop().catch(() => {}); },
			onSaveFailed: (reason) => log.line("error", { code: "paired", text: phrase(reason, 200) }),
			onRemote: async () => void (await switchRemote(running, true, dir, ts), (remoteNote = undefined), log.line("remote-on", { how: "page" })),
			onRemoteOff: async () => void (await switchRemote(running, false, dir, ts), (remoteNote = undefined), log.line("remote-off", { why: "page" })),
			spawn: createSpawn({ stateDir: slot.stateDir, run: cfg.run, sleep: cfg.sleep, call: cfg.call, deploys, lock, trustDir: trustDir(slot.stateDir), openings, intents, note: (event, facts) => log.line(event, facts), live, sessionAt: async (pane) => (await sessions()).find((x) => x.herdrLocation?.paneId === pane)?.id }),
			close: createCloser({
				run: cfg.run, sleep: cfg.sleep, me: () => id, sessions, ask: async (key, keepPane, checkBeforeClose) => hub?.close(key, keepPane, checkBeforeClose), check: async (key) => hub?.closeCheck(key),
				// The tower the server runs has no pi to ask: the unit the net shows for it (a service, not a waiting one) is closed by ending the service.
				...(o.tower?.close ? { tower: { of: (key: string) => { const unit = net.lookup(key); return unit?.role === "tower" && o.tower!.has(unit.base) ? unit.base : undefined; }, owns: (sessionId: string) => o.tower!.owns?.(sessionId) ?? false, has: (workspace: string) => o.tower!.has(workspace), end: o.tower.close } } : {}),
				...(o.tower?.forget ? { forget: o.tower.forget } : {}),
				plain: plainClose.close,
				note: (event, facts) => log.line(event, facts),
			}),
		});
		log.hide(running.token, running.csrf);
		host.attach(running);
		lan = host;
		return running;
	};
	/** The GUI on the recorded port when it is free, under a token and CSRF secret of its own, or on another port. Two calls in flight share one start. */
	const up = (wait = 0): Promise<Gui> => {
		if (gui) return Promise.resolve(gui);
		return (opening ??= (async () => {
			const prefer = recorded();
			const reclaimed = await reclaim();
			const started = await begin(prefer, reclaimed ? Math.max(wait, o.bindWaitMs ?? BIND_WAIT_MS) : wait);
			gui = started;
			// A listener that keeps its token keeps the devices paired under it (D27). A new token voids every pairing (cookie Path=/<token>/), so none is kept, whether or not a record of the last GUI survived: paired.json alone may hold devices.
			const why: Lost | "moved" | "rotate" = rotating ? "rotate" : prefer.keep ? "moved" : (prefer.lost ?? "missing");
			const n = started.kept ? 0 : started.access.devices.unpairAll();
			if (n) log.line("devices-cleared", { n });
			if (started.access.saveError) log.line("error", { code: "paired", text: phrase(`paired.json could not be saved (${started.access.saveError}); the cleared devices come back after the next restart`, 200) });
			// The store is dropped before the new secrets are written, so a failed write leaves none (a start with no store rotates) and never the secrets this listener replaced.
			if (!started.kept) try {
				dropSecrets(dir);
				keepSecrets(dir, { token: started.token, csrf: started.csrf, port: started.port, remotePort: started.remotePort });
			} catch (error) {
				log.line("error", { code: "gui-secrets", text: phrase(`${(error as Error).message}; the GUI runs, and the next start gets a new address`, 200) });
			}
			writeGuiJson(started);
			updateRecord(slot, (r) => (r.pid === pid ? { ...r, gui: { port: started.port, token: started.token, stopped: false } } : undefined));
			log.line("gui-start", { port: started.port, remotePort: started.remotePort, moved: prefer.port !== undefined && prefer.port !== started.port, ...(started.kept ? { kept: true } : { newToken: true, why }) });
			// Remote access comes back with it, but a slow Tailscale does not hold the start: what is not settled in a few seconds goes on in the background.
			const resuming = Promise.all([resume(started), lan?.resume()]);
			await Promise.race([resuming, cfg.sleep(RESUME_WAIT_MS)]);
			return started;
		})().finally(() => (opening = undefined)));
	};

	/** Stops the GUI listeners, its remote entry first (remote stays wanted), and marks the GUI stopped on purpose before it stops answering. */
	async function stop(): Promise<boolean> {
		const running = gui;
		if (!running) return false;
		gui = undefined;
		mark((g) => ({ ...g, stopped: true }));
		guiJsonStopped(true);
		const off = await switchRemote(running, false, dir, ts, true).catch(() => undefined);
		if (off?.changed) log.line("remote-off", { why: "gui stop" });
		await lan?.leave().catch(() => {});
		lan = undefined;
		await running.stop();
		log.line("gui-stop");
		return true;
	}

	/**
	 * The boss's rotation (`/boss gui rotate`): the stored secrets go first (so any start from here on draws new ones), then the listeners and the remote entry come down, and the GUI starts again on the same ports under a new token and
	 * CSRF secret with every paired device unpaired. It is the boss's own, so a GUI stopped on purpose starts too.
	 */
	const rotate = async (): Promise<Reply> => {
		await opening?.catch(() => {});
		dropSecrets(dir);
		const running = gui;
		if (running) {
			gui = undefined;
			await switchRemote(running, false, dir, ts, true).catch(() => {});
			await lan?.leave().catch(() => {});
			lan = undefined;
			await running.stop();
		}
		log.line("gui-rotate", { running: Boolean(running) });
		const got = await ensure(true, BIND_WAIT_MS);
		return "reply" in got ? got.reply : { ok: true, ...guiFacts(got.running), ...(remoteNote ? { remoteNote } : {}), ...lanNoteOf() };
	};
	const gone = (error: unknown): Reply => ({ ok: false, error: (error as Error).message });
	const guiFacts = (g: Gui) => ({ url: g.url, port: g.port, remotePort: g.remotePort, token: g.token });
	/** Wi-Fi access is wanted and does not run: what `up` and a session's /boss gui tell. */
	const lanFile = () => join(dir, "lan.json");
	const savedLan = (): { token?: unknown; wanted?: unknown } | undefined => {
		try {
			const saved = JSON.parse(readFileSync(lanFile(), "utf8"));
			return saved?.v === 1 ? saved : undefined;
		} catch { return undefined; }
	};
	const savedLanWish = () => slot.primary && savedLan()?.wanted === true;
	const forgetLan = (): Reply => {
		const saved = savedLan();
		if (saved) createLanDevices(lanFile(), typeof saved.token === "string" ? saved.token : "", () => {}).set({ wanted: false });
		return { ok: true, wanted: false, on: false, text: "Wi-Fi access is off; the devices you allowed stay paired" };
	};
	const lanNoteOf = () => (lan?.wantedOff && lan.note ? { lanNote: lan.note } : {});
	/** The boss's own command starts a GUI that was stopped; an automatic ask leaves it. */
	const ensure = async (boss: boolean, wait = 0): Promise<{ running: Gui } | { reply: Reply }> => {
		if (!gui && recorded().stopped && !boss) return { reply: { ok: false, error: "stopped" } };
		try {
			const running = gui ?? (await up(wait));
			if (boss) mark((g) => (g.stopped ? { ...g, stopped: false } : undefined));
			if (boss && readGuiJson(dir)?.stopped) writeGuiJson(running);
			return { running };
		} catch (error) {
			o.failed("gui", (error as Error).message);
			return { reply: gone(error) };
		}
	};
	const unsavedReply = (g: Gui) => (unsaved(g) ? { warning: unsaved(g) } : {});

	/** The net source of the GUI that runs, for the operate bridge's view of the registry (operatebox.ts). */
	let current: ReturnType<typeof netSource> | undefined;
	return {
		/** How many of this computer's own pages have a stream open now (runkids.ts ZF-2). */
		pages: () => gui?.pages() ?? 0,
		/** The ids of the paired devices; undefined while the page's server is down. */
		paired: () => gui?.access.devices.list().map((x) => x.id),
		/** The hub and a net reading that binds its dialogs, for the forwarder an unattended device runs. */
		// The reading binds the hub's relayed dialogs to units whether or not a page listens. It is the pages' own source: a reading made in the last 2 s, or one in flight, is shared (S3).
		dialogs: () => ({ hub: theHub(), read: async () => void (await sharedNet().recent(SHARE_MS)), /** The unit the hub files dialogs under `key` (known after a `read`): its pane for the dispatcher, its name and role for the label a controller is told. */ lookup: (key: string) => current?.lookup(key) }),
		/** The readings of the net for the watchdog routes (watchread.ts): every reading a GUI makes, the last one, the registry of the last reading, and a reading made now, which a stopped GUI's source (or a new one) gives. */
		watchNet: () => ({ onRead: (cb: (net: Net) => void) => (watchers.add(cb), () => void watchers.delete(cb)), last: () => lastNet, lookup: (key: string): Found | undefined => current?.lookup(key), read: async (): Promise<Net> => told(await sharedNet().read()) }),
		/** The operate bridge's way in while a GUI runs (src/server/operatebox.ts): the GUI's in-process operate entry, and the registry's units and keys as the last net reading knows them. */
		operate: (): { api: Gui["operate"]; refs(): Ref[]; lookup(key: string): Found | undefined } | undefined => (gui && current ? { api: gui.operate, refs: () => current!.refs(), lookup: (key) => current!.lookup(key) } : undefined),
		/** At the server's start: the GUI on the recorded ports unless it was stopped on purpose (which only the boss's own command undoes). */
		async start(): Promise<void> {
			// The gates' tracking does not depend on the page: a GUI stopped on purpose, or one that could not bind, still has the Allows of the boss's yes in the terminal.
			theHub().track();
			// The bridges follow gui.json to the hub; a server with no gui.json (no GUI served, or one that could not bind on a fresh state folder) names its session in hub.json.
			try {
				writeJson(join(dir, "hub.json"), { pid, ownerSession: id });
			} catch (error) {
				log.line("hub-json-failed", { text: phrase((error as Error).message, 300) });
				o.failed("hub.json", (error as Error).message);
			}
			if (o.listen === false) return;
			const prefer = recorded();
			if (prefer.stopped) {
				// The record keeps the port and token, and gui.json says whose it is now.
				if (readGuiJson(dir)) guiJsonStopped(true);
				return void log.line("gui-stopped-on-purpose");
			}
			try {
				await up(o.bindWaitMs ?? BIND_WAIT_MS);
			} catch (error) {
				log.line("gui-failed", { text: phrase((error as Error).message, 300) });
				o.failed("gui", (error as Error).message);
			}
		},
		/** The server leaves: the remote entry goes (remote stays wanted), the listeners close, and the link waits end. */
		async leave(onPurpose = false): Promise<void> {
			closing = true;
			o.link.close();
			const running = gui;
			if (running) {
				gui = undefined;
				await switchRemote(running, false, dir, ts, true).catch(() => {});
				await lan?.leave().catch(() => {});
				lan = undefined;
				await running.stop();
				// A stop on purpose is a stopped GUI to anything that reads gui.json (straw-boss-desk): the record says whose it was.
				if (onPurpose) guiJsonStopped(true);
				// A restart or a crash is not a stop: gui.json goes without `started`, which no older build adopts, until the next server writes it again (docs/specs/2026-10-26-sb-backend.md, mixed versions).
				else unstarted();
			}
		},
		/** This server's start time arrived late: gui.json carries it too. */
		started(): void {
			if (gui && !closing) writeGuiJson(gui);
		},
		get running() { return Boolean(gui); },
		/** What `status` says of the GUI. */
		facts(): Record<string, unknown> {
			const was = recorded();
			return { running: Boolean(gui), stopped: !gui && was.stopped, ...(gui ? { port: gui.port, remotePort: gui.remotePort } : {}), remote: { wanted: gui?.access.wanted ?? false, on: Boolean(gui?.access.remote), ...(remoteNote ? { note: remoteNote } : {}) }, lan: lan?.facts() ?? { wanted: savedLanWish(), on: false, addresses: [], pending: 0, ...(slot.primary ? {} : { note: LAN_SECONDARY }) } };
		},
		/** The control requests that concern the GUI; undefined for any other. */
		async handle(request: Request): Promise<Reply | undefined> {
			// A pane's pi asks whether this server started it for an open/base that is still starting (trust/intent.ts): answered from this process's memory, with or without a GUI.
			if (request.cmd === "open-intent") return { ok: true, opened: intents.has(request.pane, request.cwd) };
			// `/boss park all` and `/boss unpark all` (parkall.ts): every main of a fresh reading, through the hub, with or without a GUI.
			if (request.cmd === "park-all") return request.op === "park" || request.op === "unpark" ? { ok: true, mains: await parkAll(request.op, { read: async () => told(await sharedNet().read()), hub: theHub() }) } : { ok: false, error: "park-all needs op park or unpark" };
			if (o.listen === false || !["gui", "gui-stop", "gui-remote", "gui-pair", "gui-rotate", "gui-view", ...LAN_CMDS].includes(request.cmd)) return undefined;
			if (closing) return { ok: false, error: "restarting" };
			// A rotation in flight is finished first: a start meanwhile would bind the ports before the old listener let go, or read the secrets that are being dropped.
			while (rotating) {
				o.waiting?.();
				await rotating.catch(() => {});
			}
			if (request.cmd === "gui-view") {
				if (request.view === undefined) return { ok: true, view, ...(storedZen(dir) ? { note: ZEN_STORED } : {}) };
				if (request.view === "zen") return { ok: false, error: ZEN_REFUSED };
				if (!isView(request.view)) return { ok: false, error: `The default view is ${said(CHOICES)}` };
				if (request.view === view && storedIs(dir, view)) return { ok: true, view, changed: false };
				// The file first: a default that could not be stored changes nothing, in the page or in the record.
				try {
					writeView(dir, request.view);
				} catch (error) {
					return gone(new Error(`gui-prefs.json could not be written (${phrase((error as Error).message, 200)}); the default view stays ${view}`));
				}
				// Same value, different file (a value this build reads as auto): rewritten, nothing to tell the pages.
				if (request.view === view) return { ok: true, view, changed: false };
				view = request.view;
				gui?.setView(view);
				try {
					guiJsonView();
				} catch (error) {
					log.line("error", { code: "gui-json-view", text: phrase((error as Error).message, 200) });
				}
				log.line("gui-view", { view });
				return { ok: true, view, changed: true };
			}
			if (request.cmd === "gui-rotate") {
				const done = (rotating = rotate().finally(() => (rotating = undefined)));
				return done.catch(gone);
			}
			if (request.cmd === "gui-stop") {
				const was = await stop();
				if (!was) mark((g) => ({ ...g, stopped: true }));
				if (!was && readGuiJson(dir)) guiJsonStopped(true);
				return { ok: true, was };
			}
			if (request.cmd === "gui-pair") {
				const link = gui?.access.pair();
				return gui && link && gui.access.remote ? { ok: true, url: `https://${gui.access.remote.host}/${gui.token}/pair/${link}` } : { ok: false, error: "remote_off" };
			}
			if (LAN_CMDS.includes(request.cmd)) {
				if (!slot.primary) return { ok: false, error: LAN_SECONDARY };
				// Turning Wi-Fi access on is the boss's own command, so it starts a GUI that was stopped on purpose, as gui-remote does; every other request needs the GUI to run.
				if (request.cmd === "gui-lan" && request.on === true) {
					const started = await ensure(true);
					if ("reply" in started) return started.reply;
				}
				// Off always succeeds: the wish lives in lan.json, so it is cleared there when no GUI runs.
				// A GUI start in flight has loaded the wish already: wait for it, so the off goes through the running host instead of being written back over.
				if (request.cmd === "gui-lan" && request.on === false) await opening?.catch(() => {});
				if (request.cmd === "gui-lan" && request.on === false && !gui && slot.primary) return forgetLan();
				return lan && gui ? lan.handle(request) : { ok: false, error: "stopped" };
			}
			const got = await ensure(request.boss === true || request.cmd === "gui-remote");
			if ("reply" in got) return got.reply;
			const { running } = got;
			if (request.cmd === "gui") return { ok: true, ...guiFacts(running), ...(remoteNote ? { remoteNote } : {}), ...lanNoteOf() };
			// gui-remote
			try {
				if (request.on === false) {
					const off = await switchRemote(running, false, dir, ts);
					remoteNote = undefined;
					return { ok: true, text: off.text, ...unsavedReply(running) };
				}
				const on = await switchRemote(running, true, dir, ts);
				remoteNote = undefined;
				return { ok: true, text: on.text, ...(on.lines ? { lines: on.lines } : {}), ...unsavedReply(running) };
			} catch (error) {
				return gone(error);
			}
		},
	};
}
export type GuiHost = ReturnType<typeof createGuiHost>;

/**
 * The restart a button on the page asks for: a requester of its own (`cli.mjs restart`), since this server is what it asks to restart and cannot start its successor itself. `force`: the boss's own button, which restarts while a train runs
 * (the spawned CLI's refusal would reach nobody); a tower run's restart is checked before it gets here.
 */
export function spawnRestart(cli: string, reason: string, by: string, env: NodeJS.ProcessEnv, cwd: string, start: typeof spawn = spawn, force = false): HttpReply {
	const root = rootOfCli(cli), gap = packageGap(root); // the command it starts would refuse too, and nobody would read that
	if (gap) return { status: 409, body: { error: "package", reason: gapText(root, gap) } };
	try {
		const child = start(process.execPath, [cli, "restart", "--reason", reason, "--by", by, ...(force ? ["--force"] : [])], { detached: true, stdio: "ignore", windowsHide: true, env, cwd });
		child.on("error", () => {});
		child.unref();
		return { status: 202, body: { restarting: true } };
	} catch (error) {
		return { status: 502, body: { error: "restart_failed", reason: (error as Error).message } };
	}
}
/** The `cli.mjs` that sits beside this code (`cli.ts` in a checkout, where Node runs it as it is). */
export const cliBeside = (from: string = import.meta.url) => fileURLToPath(new URL(from.endsWith(".ts") ? "./cli.ts" : "./cli.mjs", from));

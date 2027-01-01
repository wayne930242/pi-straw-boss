import { execFileExe } from "../exe.mjs";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import type { IntercomLike } from "./kit.ts";
import { panes, workspaces } from "../herdr.ts";
import { liveIntegrator } from "../integrator.ts";
import { leadOf } from '../lead.ts';
import { processReader, type ProcessSource } from "../terminal/herdr-processes.ts";
import { trainFromToken } from "../trainrole.ts";
import { SENDER_KEYS } from "../train/accept.ts";
import { receiptAcceptance } from "../train/acceptfile.ts";
import { CarBook, type Look, type PaneFacts } from "./carbook.ts";
import { waitDelivery } from './waitdelivery.ts';
import { CarNotices, TICK_MS } from "./carnotices.ts";
import { inPlace, type Slip } from './carplace.ts';
import { postSteps, ridingItem, stepsListed } from "./carsteps.ts";
import { landingWord } from "./landingword.ts";
import { linkEnds } from "./linkends.ts";
import { seatMain } from "../seat.ts";
import { CarTodos, type MoveReport, type Steps } from "./cartodos.ts";
import { roleFiles } from "../roles.ts";
import { endedByWrap } from "../wraprecord.ts";
import { rehydrator } from "./carrehydrate.ts";
import { carStore } from "./carstore.ts";
import { type Slot, serverId, towerId } from "./record.ts";
import { tellVia } from "./boardpanel.ts";
import { soon } from "./soon.ts";
import { endedSlip, trainyardSeam } from "./trainyard.ts";
import type { CarFact } from "../train/carfacts.ts";
import { type CarFile, type StateEntry, endOf, receiptId } from "../train/cars.ts";
import { isObject } from "../train/spec.ts";
import type { Reply, Request } from "./socket.ts";
import { handovers, successorOf } from "../peertargets.ts";
import { strayWord } from "../pool/stray.ts";
import { readTowerRuns } from "./towerruns.ts";
import { archivedOpen, archivedOpens, joinTrainOpen, trainOpenOf } from "./towerstore.ts";
import { type TrainArchiver, trainArchiver } from "./trainarchive.ts";

// The server's side of the car book (carbook.ts) and the notice sender (carnotices.ts): the control-socket commands `cars-register`, `cars-check`, `cars-set`, `cars-read`, and the wiring of both to the broker, Herdr and a timer.
// Kept out of main.ts.

export interface Cars { handovers?(): Promise<ReadonlyMap<string, string>>; /** Moves finished trains out of the live folder (trainarchive.ts); main.ts starts its timer in the primary server. */ archiver?: TrainArchiver; waitDelivery?: () => ReturnType<typeof waitDelivery>; book: CarBook; notices: CarNotices; /** The senders' todos, moved with their cars (docs/specs/2026-12-23-car-settle.md). */ todos?: CarTodos; /** The car rows of a session (docs/specs/2026-11-28-car-rows.md): the cars it coordinates or received, from the yards the page reads. */ rows?(session: string): CarFact[]; ended?(session: string, slip: unknown): boolean | null }

/** How long one reading of the yards answers every session's `cars-rows` (each session asks every 15 s). */
const ROWS_FRESH_MS = 5_000;
/** How long the rows wait for the moves of the session's todos, and how long one read of the role records says who took over from whom: a question asks that of every holder of a car, and 188 records took 65 to 130 ms a read on an idle Mac. */
const MOVES_WAIT_MS = 2_000, HEIRS_MS = 1_000;
/** How long moves that were late wait for the session's next question; one that comes back later than four of them has the moves worked out anew. */
const LATE_MS = 60_000;

// What git gets from the server's own environment (RR3-F002): an allow-list, so no GIT_* of the server (GIT_DEFAULT_HASH, GIT_DIR, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_CONFIG_*, GIT_EXEC_PATH, GIT_TRACE...), proxy or ssl setting reaches it.
const KEEP_ENV = /^(?:PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|LANG|LC_[A-Z_]+|SSH_AUTH_SOCK|SSL_CERT_FILE|SSL_CERT_DIR|SystemRoot|SYSTEMROOT|USERPROFILE|APPDATA|LOCALAPPDATA|PATHEXT|COMSPEC)$/;
/**
 * git in a folder, for the checks the server makes on a train's word (CR-F002): git's environment is an allow-list of this process's (no GIT_*, proxy or ssl variable), the system and global configuration are not read, no prompt is made, and no hook, fsmonitor, `ext::` transport,
 * replace ref or submodule recursion can run something the folder chose. The folder's own `.git/config` is still read (the server reads the project's remote from the tower's checkout with it, at the open); the fetches run in a repository of the server's own. `gitDeadline` bounds it.
 */
/** A fetch of a base brings the whole branch into a fresh mirror (a large project's took 117 s for 135 MB, and 60 s refused its `landed` four times): it gets 10 minutes; every other git command, 60 s. */
export const GIT_DEADLINE_MS = 60_000, GIT_FETCH_DEADLINE_MS = 10 * 60_000;
export const gitDeadline = (args: readonly string[]): number => (args.includes("fetch") ? GIT_FETCH_DEADLINE_MS : GIT_DEADLINE_MS);
export function runGit(cwd: string, args: string[], extra: Record<string, string> = {}, deadline?: number): Promise<string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined && KEEP_ENV.test(key)) env[key] = value;
	// git looks for no repository above the root of the file system: the `ls-remote` of `landed` runs at that root with none to find, so no repository configuration is read.
	Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_CEILING_DIRECTORIES: parse(resolve(cwd)).root, ...extra });
	const isolation = ["-c", "core.fsmonitor=", "-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never", "-c", "submodule.recurse=false", "--no-replace-objects"];
	return new Promise((resolvePromise, reject) => execFileExe("git", [...isolation, "-C", cwd, ...args], { encoding: "utf8", deadline: deadline ?? gitDeadline(args), env, windowsHide: true }, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr, stdout })) : resolvePromise(deadline !== undefined && args.includes('-z') ? String(stdout) : String(stdout).trim()))));
}

/** `ssh -G` for a remote the server read: the user's ssh configuration as ssh itself reads it (issue #29), with the environment git gets. It connects to nothing; a `Match exec` of the configuration runs, as in every ssh of the user's. */
export function runSsh(args: string[]): Promise<string> {
	const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && KEEP_ENV.test(key)));
	return new Promise((done, reject) => execFileExe("ssh", args, { encoding: "utf8", deadline: 10_000, env, cwd: parse(homedir()).root, windowsHide: true }, (error, stdout) => (error ? reject(error) : done(stdout))));
}

const reply = (error: unknown): Reply => ({ ok: false, error: (error as Error).message });

/** The cars' commands; undefined for a command that is not theirs. */
export function carsReply(cars: Cars | undefined, request: Request): Promise<Reply> | undefined {
	if (typeof request.cmd !== "string" || !request.cmd.startsWith("cars-")) return undefined;
	if (!cars) return Promise.resolve({ ok: false, error: "the server is still starting" });
	switch (request.cmd) {
		case "cars-register":
			return cars.book.register({ session: request.session, pid: request.pid, started: request.started, birth: request.birth, pane: request.pane, request: request.request }).then((r) => ({ ok: true, ...r }), reply);
		case "cars-check":
			return Promise.resolve(cars.book.check(request.secret) ? { ok: true } : { ok: false, error: "sb: this request is not from a registered session" });
		// Stacked trains §3: the base train's code and a head, with the secret; the server resolves that train's base and remote from its open, never from the caller.
		case "cars-onbase":
			return cars.book.onBase({ secret: request.secret, code: request.code, head: request.head }).then((r) => ({ ok: true, ...r }), reply);
		case "cars-set":
			return cars.book.set({ secret: request.secret, state: request.state as never, car: request.car as never, fields: request.fields as never }).then((r) => ({ ok: true, ...r }), reply);
		// A read for display only: it grants nothing, and says what the page already shows anyone with the GUI, so it takes the session's id without its secret.
		case 'cars-clash': return Promise.resolve(typeof request.project === 'string' && /^[\w.-]+$/.test(request.project) ? {ok:true, candidates:cars.book.candidates(request.project)} : {ok:false,error:'cars-clash needs a project'});
		case "cars-rows":
			if (typeof request.session !== "string" || !/^[\w.:-]{1,128}$/.test(request.session)) return Promise.resolve({ ok: false, error: "sb: cars-rows needs a session id" });
			if (request.handoffs === true) {
				return handoffs(cars, request.session, Array.isArray(request.sent) ? request.sent : []);
			}
			if (request.slip !== undefined) return Promise.resolve({ ok: true, ended: cars.ended?.(request.session, request.slip) ?? null });
			// A session that moves its own todos asks for the moves with the rows; an older one gets the rows alone, and its notices as before. `takes`: the sender's own slip keys this server reads (sliptodo.ts); 0.186.0 names none and refuses them.
			// The rows do not wait for late moves: those go out with the session's next question.
			if (request.todos === true && cars.todos) return movesFor(cars.todos, request.session, request.links).then((due) => ({ ok: true, takes: SENDER_KEYS, cars: cars.rows?.(String(request.session)) ?? [], ...due }), reply);
			return Promise.resolve({ ok: true, takes: SENDER_KEYS, cars: cars.rows?.(request.session) ?? [] });
		case "cars-moved":
			if (typeof request.session !== "string" || !cars.todos || !isObject(request.said)) return Promise.resolve({ ok: false, error: "sb: cars-moved needs a session id, the move and what came of it" });
			return cars.todos.moved(request.session, request.move, request.said as MoveReport).then((taken) => ({ ok: true, taken }), reply);
		// With no project, the read is the session's own resend list of the slips the server held before its restart (todo #189), and nothing else.
		case "cars-read":
			if (request.project === undefined) return cars.book.restartFor(request.secret).then((restart) => ({ ok: true, cars: [], ...(restart ? { restart } : {}) }), reply);
			return cars.book.readFor({ secret: request.secret, project: request.project, recorded: request.recorded }).then((list) => ({ ok: true, cars: list }), reply);
		default:
			return Promise.resolve({ ok: false, error: `unknown command ${request.cmd}` });
	}
}

interface Moves { work: ReturnType<CarTodos["ask"]>; /** When it ended. */ at?: number }
/** The moves being worked out, or late and not sent yet, by session. */
const moving = new WeakMap<CarTodos, Map<string, Moves>>();
/** The moves of a session's todos, or undefined while they take too long. They are worked out once at a time: what one question did not wait for goes to the next, since a slow Mac that began again with each question would never send any. A move made twice writes nothing. */
async function movesFor(todos: CarTodos, session: string, links: unknown) {
	const of = moving.get(todos) ?? new Map<string, Moves>();
	moving.set(todos, of);
	for (const [id, m] of of) if (m.at !== undefined && Date.now() - m.at > LATE_MS) of.delete(id);
	let mine = of.get(session);
	if (mine) todos.heard(session);
	else {
		const made: Moves = (mine = { work: todos.ask(session, links) }), ended = () => void (made.at = Date.now());
		of.set(session, made);
		made.work.then(ended, ended);
	}
	const sent = () => { if (of.get(session) === mine) of.delete(session); };
	const got = await soon(mine.work, MOVES_WAIT_MS).catch((error: unknown) => { sent(); throw error; });
	if (got) sent();
	return got;
}

async function handoffs(cars: Cars, session: string, sent: unknown[]) {
	const links = await cars.handovers?.() ?? new Map<string, string>();
	const mine = (from: string) => successorOf(from, links, '') === session;
	const own = cars.book.slips().filter(s => mine(s.from)), unanswered = new Set(sent);
	const key = (s: Slip) => `${s.app} ${s.head}`;
	for (const s of own) if (s.life && !s.unread) unanswered.delete(key(s));
	// slips() deliberately leaves out superseded forwards. Compare the originals too, using forward order to break clock ties.
	const forwards = cars.book.todoRead().forwards.filter(f => f.fwd && mine(f.from)).sort((a, b) => a.at - b.at);
	const replaced = new Set<string>(), latest = new Map<string, Slip>();
	for (const [at, f] of forwards.entries()) for (const s of f.slips) {
		if (s.over || s.problems?.length) continue;
		const next = { ...s, from: f.from, at };
		for (const [id, old] of latest) if (inPlace(next, old)) { replaced.add(id); latest.delete(id); }
		// A corrected slip can revive a head that an earlier forward displaced.
		replaced.delete(key(next)); latest.set(key(next), next);
	}
	for (const id of unanswered) {
		if (typeof id !== 'string') continue;
		const [app, head] = id.split(' ');
		if (replaced.has(id) || cars.ended?.(session, { app, head }) === true) unanswered.delete(id);
	}
	const current = own.filter(s => {
		if (!s.life && replaced.has(key(s))) return false;
		const end = s.life && endOf(s.life.file);
		return !end || end.state === 'landed' && sent.includes(`${s.app} ${s.head}`);
	});
	const ready = !unanswered.size && current.every(s => s.life?.file.handoff && !s.unread && (s.todo === 'none' || ['closed', 'moved'].includes(s.life.notice?.todo?.done.received?.how ?? '')));
	return { ok: true, receipts: ready ? current.map(s => ({ id: receiptId(s.life!.file), app: s.app, head: s.head, branch: s.branch, ticket: s.tickets[0], landed: !!endOf(s.life!.file) })) : [] };
}

export interface StartCars extends ProcessSource {
	head?(): string | undefined;
	slot: Slot;
	now(): number;
	/** When the server started: the book's refusal of a forward made before it names it (todo #154). */
	startedAt?: number;
	/** The server's own intercom connection, when it is connected. */
	client(): IntercomLike | undefined;
	startOf(pid: number): string | undefined | Promise<string | undefined>;
	birthOf?(pid: number): string | undefined;
	pendingStart?(pid: number): Promise<string | undefined>;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** The merge train is off or the server is leaving: no finished train is moved. */
	keepTrains?(): boolean;
	stops: (() => void)[];
	/** A notice to the head tower, or to any tower when there is none; false when none took it. */
	tellTower?(text: string, key: string): boolean;
	/** Replaces the book's seams (tests). */
	over?: Partial<ConstructorParameters<typeof CarBook>[0]>;
}

/** What Herdr and the broker say about a session: its pane, the pane's tokens and folder, and the pids of the pane's foreground processes. */
async function look(o: StartCars, session: string): Promise<Look | undefined> {
	const client = o.client();
	if (!client) return undefined;
	const sessions = await client.listSessions();
	const found = sessions.find((s) => s.id === session), paneId = found?.herdrLocation?.paneId;
	if (!found || !paneId) return undefined;
	const pane = (await panes(o.run)).find((p) => p.pane_id === paneId);
	if (!pane) return undefined;
	let foreground: number[] = [];
	try {
		const info = await processReader(o)(paneId);
		foreground = (info?.foreground_processes ?? []).flatMap((p) => (Number.isSafeInteger(p.pid) ? [p.pid!] : []));
	} catch { foreground = []; }
	const token = pane.tokens?.sb_role;
	const train = trainFromToken(pane.tokens?.sb_train);
	return { id: session, name: (found.name ?? session), ...(token ? { role: token } : {}), ...(train ? { train } : {}), pane: paneId, ...(pane.workspace_id ? { workspace: pane.workspace_id } : {}), ...(pane.cwd ? { cwd: pane.cwd } : {}), foreground };
}

/** A pane as Herdr lists it now, by its id: undefined when no pane has it; a pane list that cannot be had rejects. */
async function paneOf(o: StartCars, paneId: string): Promise<PaneFacts | undefined> {
	const pane = (await panes(o.run)).find((p) => p.pane_id === paneId);
	if (!pane) return undefined;
	const role = pane.tokens?.sb_role, train = trainFromToken(pane.tokens?.sb_train);
	return { ...(role ? { role } : {}), ...(train ? { train } : {}) };
}

/** The user's known_hosts as it is now, read once when the server starts: the copy ssh trusts for the `landed` check (RR2-F002). Missing or unreadable, nothing is known and an ssh remote cannot be checked. */
function knownHostsOfUser(): string {
	try { return readFileSync(join(homedir(), ".ssh", "known_hosts"), "utf8").slice(0, 4_000_000); } catch { return ""; }
}

/** The book and the sender of this server; the sender runs on a 5 s timer until the server leaves. */
export function startCars(o: StartCars): Cars {
	let notices: CarNotices | undefined, todos: CarTodos | undefined;
	// The checkout of the session's workspace, as the tower's open reads it (towers.ts): where the check at `received` finds the project's remote and the app's base, and a restart reads the apps.json a held car is checked against.
	const archiver = trainArchiver({ stateDir: o.slot.stateDir, now: o.now, log: o.log, opens: archivedOpens(o.slot), skip: () => o.keepTrains?.() === true || book.unread !== undefined, todos: { open: (file) => todos?.open(file) ?? [], openTrain: (project, code) => todos?.openTrain(project, code) ?? [] },
		book: { lifeOn: (project, code, app, head) => book.lifeOn(project, code, app, head), viewOf: (project, app, head) => book.viewOf(project, app, head) } });
	const checkoutOf = async (seen: Look) => (seen.workspace ? (await workspaces(o.run)).find((w) => w.workspace_id === seen.workspace)?.worktree?.checkout_path : undefined) ?? seen.cwd;
	const book = new CarBook({
		stateDir: o.slot.stateDir, dir: o.slot.dir, now: o.now, ...(o.startedAt !== undefined ? { startedAt: o.startedAt } : {}), look: (session) => look(o, session), paneOf: (pane) => paneOf(o, pane), openOf: (project, code) => trainOpenOf(o.slot, project, code, o.now()) ?? archivedOpen(o.slot.stateDir, project, code), joinOpen: (project, code, head, deployment) => joinTrainOpen(o.slot, project, code, head, o.now(), deployment), keepTrain: (project, code) => archiver.keep(project, code), tellTrain: tellVia(o.client, serverId(o.slot), o.slot.stateDir, "car_notice"), trainPanes: async (project, code) => (await panes(o.run)).filter((p) => ((t) => t?.project === project && t.code === code)(trainFromToken(p.tokens?.sb_train))).map((p) => p.pane_id), git: runGit, ssh: runSsh, knownHosts: knownHostsOfUser(), exists: existsSync, log: o.log,
		checkoutOf, acceptance: receiptAcceptance,
		startOf: o.startOf, birthOf: o.birthOf, pendingStart: o.pendingStart, onChange: () => notices?.kick(),
		// Restart restores a private resend list, rechecks open receipts and resumes outstanding terminal notices without restoring car authority.
		successor: (id, path) => successor(id, path), integrator: (project) => integrator(project),
		store: carStore(o.slot.dir), ...o.over,
	});
	o.stops.push(() => book.flush());
	// A coordinator that cannot be told, whose work a live session took over (a rotation or a handover), has the notice sent there by code (docs/specs/2026-12-02-tower-direct.md §3).
	const wrapped = (id: string) => endedByWrap(o.slot.stateDir, id), successor = async (id: string, path?: string[]) => successorOf(id, handovers(o.slot.stateDir, await roleFiles(o.slot.stateDir)), "", path);
	const ends = linkEnds(o.slot.stateDir, () => book.waitCars(), o.now);
	/** `at`: when the read ended. One that runs is shared however long it takes; one that failed is made again. */
	let heirs: { at?: number; links: Promise<ReadonlyMap<string, string>> } | undefined;
	const heirsNow = () => {
		if (heirs && (heirs.at === undefined || o.now() - heirs.at < HEIRS_MS)) return heirs.links;
		const read: NonNullable<typeof heirs> = { links: roleFiles(o.slot.stateDir).then((files) => handovers(o.slot.stateDir, files)) };
		read.links.then(() => { read.at = o.now(); }, () => { if (heirs === read) heirs = undefined; });
		return (heirs = read).links;
	};
	todos = new CarTodos({ book, now: o.now, successor: async (id) => successorOf(id, await heirsNow(), ""), departures: () => book.departures(), over: ends, stray: (uid, session, copy) => strayWord(o.slot.stateDir, uid, session, o.now(), copy), log: o.log, kick: () => notices?.kick() });
	// A sender that wrapped or died left its steps after the landing to nobody: they go to the pool of the integrator's project.
	const post = async (file: CarFile, entry: StateEntry, steps: Steps) => {
		const checkout = (await workspaces(o.run)).find((w) => w.workspace_id === entry.by.workspace)?.worktree?.checkout_path;
		try { return postSteps(o.slot.stateDir, checkout, file, entry, steps, `session:${file.coordinator}`, o.now()); } catch (error) { o.log("cars-steps", { error: (error as Error).message.slice(0, 200) }); return false; }
	};
	const releaser = async (project: string) => ((sessions) => (!sessions ? null : panes(o.run).then((ps) => seatMain(o.slot.stateDir, "releasers", project, "releaser", sessions, ps)?.session.id)))(await o.client()?.listSessions());
	const duty = async (project: string, workspace: string) => {
		const sessions = await o.client()?.listSessions();
		if (!sessions) return;
		const [ps, all] = await Promise.all([panes(o.run), workspaces(o.run)]);
		const lead = leadOf(o.slot.stateDir, project, sessions, ps);
		const checkout = all.find(w => w.workspace_id === workspace)?.worktree?.checkout_path ?? lead?.pane.cwd ?? ps.find(p => p.workspace_id === workspace && p.tokens?.sb_duty === 'integrator')?.cwd;
		return checkout ? { checkout, lead: lead?.session.id } : undefined;
	};
	notices = new CarNotices({ book, todos, post, duty, head: o.head, stateDir: o.slot.stateDir, item: (file) => ridingItem(o.slot.stateDir, file, book.slips()), listed: (file, steps) => stepsListed(o.slot.stateDir, file, steps), after: landingWord({ book, now: o.now, intercom: () => o.client(), releaser, tower: (workspace) => towerId(o.slot, workspace), log: o.log }), wrap: { ended: wrapped, logDir: o.slot.dir }, now: o.now, intercom: () => o.client(), tower: (workspace) => towerId(o.slot, workspace), log: o.log, successor, direct: () => readTowerRuns(o.slot.stateDir).direct.slip });
	notices.start();
	o.stops.push(() => notices?.stop());
	// The received cars the saved copy brought back are taken back, or returned, once the broker can say who is live (todo #256); the look stops when none is left.
	const integrator = async (project: string) => {
		const sessions = await o.client()?.listSessions();
		const found = sessions && liveIntegrator(await panes(o.run), sessions, project);
		return found && "session" in found ? found.session.id : undefined;
	};
	const say = tellVia(o.client, serverId(o.slot), o.slot.stateDir, "car_notice");
	const back = rehydrator({ book, now: o.now, log: o.log, tell: (to, text, messageId) => say(to, text, undefined, { messageId }), successor, integrator, sessions: async () => (await o.client()?.listSessions())?.map((x) => x.id), checkout: async (id) => ((seen) => (seen ? checkoutOf(seen) : undefined))(await look(o, id)) });
	// A saved copy this start refused, or cannot read: a tower hears of it once, and once more if what could not be read turns out bad.
	if (book.lostCopy && o.tellTower) {
		let said: string | undefined;
		const telling = setInterval(() => {
			const lost = book.lostCopy, unread = book.unread !== undefined, key = unread ? "unread" : "refused";
			if (lost && said !== key && o.tellTower!(lost, `car-book-${key}:${o.startedAt ?? 0}`)) said = key;
			if (!unread && (!lost || said === key)) clearInterval(telling);
		}, TICK_MS);
		telling.unref?.();
		o.stops.push(() => clearInterval(telling));
	}
	const timer = setInterval(() => void back.tick().then((done) => done && clearInterval(timer), (e: Error) => o.log("cars-rehydrate", { error: e.message.slice(0, 200) })), TICK_MS);
	timer.unref?.();
	o.stops.push(() => clearInterval(timer));
	const yards = trainyardSeam({ env: process.env, stateDir: o.slot.stateDir, now: o.now, book: () => book });
	let read: { at: number; cars: CarFact[] } | undefined;
	const rows = (session: string): CarFact[] => {
		const now = o.now();
		if (!read || now - read.at > ROWS_FRESH_MS || now < read.at) read = { at: now, cars: (yards.yards({ trains: [], mains: new Set(), integrators: new Set() })?.projects ?? []).flatMap((p) => p.cars ?? []) };
		return read.cars.filter((c) => c.coordinator === session || c.integrator === session);
	};
	return { archiver, book, notices, todos, handovers: async () => handovers(o.slot.stateDir, await roleFiles(o.slot.stateDir)), waitDelivery: () => waitDelivery(o.slot, o.client(), o.run), rows, ended: (session, slip) => endedSlip(o.slot.stateDir, book, session, slip) };
}

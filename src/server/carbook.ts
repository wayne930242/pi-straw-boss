import { blockKey, holderOf, type ReceiptLife, receiptWeight, type ReceiptWeight, rideTier, riding, weightOf } from "./carretake.ts";
import { projectAppsDir, enclosingAppsDir } from "../train/appsconfig.ts";
import { iso } from "./phrase.ts";
import { CarRegistration } from "./carregistration.ts";
import { CarLanding } from "./carlanding.ts";
import { checkDeployment } from "./carproof.ts";
import { join as joinTrain, type Joined, joining, tellJoined } from "./carjoin.ts";
import { type BookDeps, type Look, type SshRoutes, type TrainRecord, refusal } from "./carcontext.ts";
import { isAbsolute, join } from "node:path";
import { randomUUID } from 'node:crypto';
import { handoffText } from '../train/handoff.ts';
import { type RestartRule, trainRestartRule } from "./carrestartrule.ts";
import type { TodoLife } from "./cartodos.ts";
import { cameBack, flying, type Slip, slipOf, slipsOf, todoPlace, type Where, whereIs, whereOf } from "./carplace.ts";
import { carsDir, readYard, trainboardDir, yardPath } from "../train/board.ts";
import { compareCars, receiptAdvice } from './carclash.ts';
import type { Candidate, Clash } from '../train/clash.ts';
import { addState, type CarFile, carFileName, type CarState, type CarTodo, type CarView, coordinatorWord, emptyCar, endedWord, endOf, type Forward, isNotDeployed, landedWord, type NoticeRecord, plainCar, type RestartSection, type Setter, type SlipFacts, slipFacts, slipsInText, type StateEntry, stateLine, type StateNotice, validateStateFields } from "../train/cars.ts";
import { isCode, isName, isObject, SHA_RE } from "../train/spec.ts";
import { slipBlocks, slipLines, withoutSenderKeys } from "../train/accept.ts";
import { openHeads } from "../train/takeback.ts";
import { namedTrain } from "../train/archive.ts";
import { slipRefusals } from "../train/slipcheck.ts";
import { requiredTargets, withReceipt, type DeploymentReceipt } from "../train/targets.ts";
import { readCar, writePrivate } from "../trainboard.ts";
import { lstatSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { FORWARD_KEEP_MS, type Life, keptLife, liveForward, MAX_FORWARDS, MAX_RESTART_READ, MAX_SLIP_CHARS, RESTART_KEEP_MS, receiptSessions, restartEntries, restartWord, restoredOf, routeOf, sameCargo, savedOf, type Kept, type Unconfirmed } from "./carkeep.ts";
import type { Loaded, SavedForward } from "./carstore.ts";

// The server's book of cars (docs/specs/2026-11-07-train-workers.md §5.5, §24; todo #125 task 5a). Every car state is set here, and every check that rests on a state or a notice asks here. The train's shell runs as the same user as pi and this server: it can
// open the control socket, name any session, pid and pane, and write any file under the state folder. Node gives the server no peer credentials of a socket. So no secret and no file proves who a caller is, and nothing the guard or the integrator relies on
// rests on a caller's word. The book holds three kinds of thing:
//   - Facts the server establishes itself. A car's identity (app, tickets, branch, head, coordinator) is read from the slip the tower forwarded, which the tower's code stamped (the forward record, in memory). `landed` is a commit that git finds on the real
//     remote branch of the base: its tip read by `ls-remote` with no repository, then fetched into a repository this server makes for that check alone (inspected, then removed) from a URL the server read at the open. The cars a train may touch are the heads of the manifest the server was handed at the open, and those its integrator's receipt joined to it before its first assemble (carjoin.ts). A notice is told when the broker answered.
//     A car lands once (#15): `received` is refused for a head the same git check finds on the base's remote branch already, which holds after a restart because it rests on nothing the book remembers.
//   - A car's lives (#14). A car ends `returned`, `dropped` or `landed`. A forward of the same head that the tower made after that end is its coordinator sending the slip again, so the integrator's next state starts a new life of the car: a new car file under
//     the same name, with notices of its own. The life before stays in the book under `<name>#<n>` (its notice is still sent, and the train that dropped it still reads it); the journal shows the current life.
//   - Claims, each limited to the claimer's own train and granting nothing: `dropped` and `returned` of a car on the claimer's train (it only ends that car's ride), the same of a car the integrator received once the server holds that car's train as gone
//     (`endsReceived`), the `version` text of `landed`, and the integrator's `train`, `departs` and `reason` text. A
//     process that claims a role it is not can, at worst, end the rides of the cars of the train it registered as (it must be that train's session by Herdr's pane record and the server's own open), end a car the integrator it registered as
//     received once that car's train is gone, or put those words in the notice of a car the tower forwarded to the integrator it registered as.
//   - A per-session secret that `register` hands the pi process, once. It is defense in depth, not proof: a registration is not replaced while its process lives, the start time of the process is required, and nothing above depends on it.
// The car files and notice records under the trainboard are a display journal for the yard (never evidence of a state or delivery): a train can write there. The book's own saved copy (todo #189, carstore.ts) is another file, in the server's
// own folder. A restart resumes tracked terminal notifications separately from car authority (caroutbox.ts). Only carrehydrate.ts can readmit a checked receipt. Cars come back as
// history, `unconfirmed (restart)`, on which nothing rests, and its forwards as slips held, never as forwards. A session a held car or slip names (its coordinator, the forward's sender, or its integrator), or the live integrator who took over from the one it names, reads it in the
// `restart` section of `cars-read` (`restartFor`); nobody else does. The coordinator's resend and the tower's forward set everything again. Train opens do not come back from it: a train is this book's again when its integrator asks the tower to open it again on the same manifest, and the opener takes the live train back (train/takeback.ts). So a forward made before the start
// is gone, and the integrator's refusal says so (todo #154): for as long as such a forward would have been kept, it names the server's start and the way back, which is the fact again (the coordinator sends the slip, the tower forwards it).

const KEEP_MS = FORWARD_KEEP_MS;
/** A start has this long to take its cars back before one of them is called unclaimed. */
const SETTLE_MS = 10 * 60_000;
export { hostOf, safeUrl } from "./carlanding.ts";
export { openingFacts } from "../train/opening.ts";
export { reachClass, sshCommand } from "./carmirror.ts";

export { type BookDeps, type Look, type PaneFacts, type TrainRecord, refusal } from "./carcontext.ts";

/** A forward the tower's code stamped (runtools.ts): the event it came in, the session that sent it there, the sessions it went to, and the slips it carries as the server read them; `blocks` each slip's own words by its app and head (`blockKey`; todo #256), without the lines only its sender reads, which an older server or integrator refuses. */
export interface ForwardRecord { inherited?: string; fwd: string; from: string; to: string[]; slips: SlipFacts[]; at: number; blocks?: Record<string, string>; /** A slip a start took back without its answer (`held`): it counts for the todo it carries, and can be received only once it is sent again. */ held?: true }
export { blockKey };

/** What a caller says of a car. For the integrator only the head (and the project) count: the rest is read from the forward, and a claim that differs from it is refused. */
export interface CarRef { project?: string; app?: string; head: string; tickets?: string[]; branch?: string; coordinator?: string }
export interface SetRequest { secret: unknown; state: CarState; car: CarRef; fields?: Record<string, unknown> }
/** `notice` is the line the coordinator is sent for the state: the integrator's wait for a `returned` notice hands it to the tower when this server's book is gone before it was delivered (#13). */
export interface SetResult { clash?: Clash; retained?: CarFile["retained"]; /** A retake: the tier the car rides at, and the train it came back from. */ bumped?: { tier: NonNullable<CarFile["effectiveTier"]>; train: string }; state: CarState; at: string; file: string; coordinator: string; notice?: string; /** Set on a `received` the server could not check against the base (the remote of the checkout was not read): why. */ unchecked?: string; /** Set on a `received` that joined the car to an open train (carjoin.ts): which, and whether the train was told. */ joined?: string }
/** Who was told of a held car (carrehydrate.ts). */
export type HeldTold = "heldSender" | "heldIntegrator";
interface Held extends ReceiptLife { notice?: NoticeRecord; /** The slip block it was received from: what a restart checks again before it takes the car back (carrehydrate.ts). */ slip?: string }
/** The slip of a car sb itself returned at a start, as a forward that came in now, or of one it holds for its integrator's word (`held`, as he holds it): its own words, and the file of the ride that goes on. */
interface SbReturned extends Pick<ForwardRecord, "from" | "at" | "blocks"> { slip: SlipFacts; text: string; file: CarFile; held?: Held }
/** The check at `received` run before the queue (`precheck`): for which car, and why it was not checked when it could not be. */
interface Checked { clash?: Clash; head: string; app: string; unchecked?: string }

/** The slip of a car a start holds, by what is kept of its sender's todo. */
const slipHeld = ({ project, key, file, told }: Unconfirmed) => slipOf({ project, key, file, ...(told ? { notice: told } : {}) });
/** Why sb does not say which of two heads rides: both, and when each was first sent. */
const doubtWord = (mine: Slip, other: Slip) => `sb cannot tell whether both heads ride: ${mine.head} (branch ${mine.branch}) was first sent at ${iso(mine.at)}, ${other.head} (branch ${other.branch}) was first sent at ${iso(other.at)}${other.life && endOf(other.life.file) ? " and has landed" : ""}`;
const noticeName = (name: string) => name.replace(/\.json$/, ".notice.json");
/** What follows a car file's name in the key of an earlier life (`<name>#<n>`); no file name holds it. */
const PAST = "#";
import { changedAt, newestFiles } from './carfiles.ts';
import { historyView, pendingNotices } from './caroutbox.ts';
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
export class CarBook {
	private readonly cars = new Map<string, Map<string, Held>>();
	private readonly listeners = new Set<() => void>();
	onState(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
	/** Show delivery status even after restart; it confers no authority on a receipt. */
	acceptances() {
		const out = new Map<string, NonNullable<CarTodo['acceptance']>>();
		for (const { file, notice } of this.todoRead().lives) {
			const status = notice?.todo?.acceptance, end = endOf(file);
			if (!status || end?.state !== 'landed') continue;
			const key = `${file.project}/${end.carrier ?? file.states[0]?.train}`, prior = out.get(key);
			// An earlier batch passing cannot hide a late receipt that still needs a checker.
			const rank = (s: typeof status) => s.late ? 4 : s.state === 'waiting' ? 3 : s.state === 'checking' ? 2 : s.state === 'failed' ? 1 : 0;
			if (!prior || rank(status) > rank(prior) || rank(status) === rank(prior) && status.since > prior.since) out.set(key, status);
		}
		return out;
	}
	/** Only confirmed current lives; archived rides and unconfirmed restart history are not board facts. */
	waitCars(): CarFile[] { return [...this.cars.values()].flatMap(held => [...held].flatMap(([k, h]) => k.includes(PAST) ? [] : [h.file])); }
	/** Every slip that counts, for who asks where a sender's work is (carplace.ts). */
	slips(): Slip[] {
		const { lives, forwards } = this.todoRead();
		// What a start holds has no answer to come until it is sent again: it hides a landing, and keeps no item from being offered.
		return [...slipsOf(lives, forwards).map((s): Slip => (s.held ? { ...s, unread: true } : s)), ...[...this.unconfirmed.values()].flatMap((u): Slip[] => (u.endedAt && !u.delivery && !endOf(u.file) ? [{ ...slipOf(u), unread: true }] : []))];
	}
	/** Where the work of a `car:` link is; undefined for a car this book does not know (any more), or whose end a start cut: the files answer then (carfate.ts). */
	fate(link: string): Where | undefined { const slips = this.slips(), head = link.replace(/^car:/, ""); return whereIs(slips.filter((s) => s.head.startsWith(head)), slips); }
	/** The same for a todo that went with its cars, and the session whose list has it: that list may be gone by the landing, and nothing else says then what became of it. */
	todoFate(ref: string): ReturnType<typeof todoPlace> { return todoPlace(ref, this.slips()); }
	private readonly registration: CarRegistration;
	private forwards: ForwardRecord[] = [];
	private readonly landing: CarLanding;
	private chain: Promise<unknown> = Promise.resolve();
	private readonly d: BookDeps;
	/** Since when this book holds forwards: none made before it is here, whatever the disk holds (a saved copy gives back slips held, never forwards). */
	private readonly since: number;
	/** What the start took back from the saved copy (todo #189): the restart word of a refusal tells it. */
	private kept: Kept = { kind: "memory" };
	/** What a tower is told of a saved copy this start refused, or cannot read yet (carops.ts); undefined when there is none. */
	lostCopy: string | undefined;
	/** Why the saved copy could not be read so far: nothing is saved, and `reread` tries again. */
	unread: string | undefined;
	/** The cars a start took back as history, by `<project>\0<key>`: shown `unconfirmed (restart)` until the integrator sets the car again, granting nothing. */
	private readonly unconfirmed = new Map<string, Unconfirmed>();
	/** The slips a start took back as held (one slip to one integrator each): saved again until a live forward or a car of the same head reaches that integrator, or a day after the forward. They grant nothing. */
	private held: SavedForward[] = [];
	private saveQueued = false;
	/** The last failure to write the saved copy, logged once until a write succeeds. */
	private writeFailed: string | undefined;
	/** Settles once the start has taken back what it takes from the saved copy. */
	readonly restored: Promise<void>;

	constructor(deps: BookDeps) {
		this.d = deps;
		this.since = deps.startedAt ?? deps.now();
		this.landing = new CarLanding(deps);
		this.registration = new CarRegistration(deps, this.since, (project, code) => this.trainOf(project, code));
		this.restored = this.restore();
	}

	// ---- the display journal: only compare identity before refreshing a resumed notice (CR-F003)

	private writeCar(project: string, name: string, held: Held, noticeOnly = false) {
		if (name.includes(PAST)) return; // an earlier life of a car: the file of that name shows the life it lives now
		const dir = carsDir(this.d.stateDir, project), root = trainboardDir(this.d.stateDir);
		try {
			if (noticeOnly) {
				if (![root, join(root, project), dir].every(path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory())) return;
				const current = readCar(this.d.stateDir, project, name);
				if (!current.ok || !isDeepStrictEqual(current.file, plainCar(held.file).file)) return;
			} else writePrivate(join(dir, name), `${JSON.stringify(plainCar(held.file).file)}\n`, root);
			if (held.notice) writePrivate(join(dir, noticeName(name)), `${JSON.stringify(held.notice)}\n`, root);
		} catch (error) { this.d.log?.("cars-journal", { error: (error as Error).message.slice(0, 200) }); }
	}

	// ---- the saved copy (todo #189): carstore.ts writes and reads the file, carkeep.ts says what is saved and what a start makes of it: a private resend list, not restored trust.

	/** Tries a saved copy again that could not be read; true once nothing is left to read. The cars and forwards that came in meanwhile stay, and the copy's own come beside them. */
	reread(): boolean {
		if (this.unread === undefined) return true;
		void this.restore(1);
		if (this.unread !== undefined) return false;
		this.dirty(); // nothing was saved until now, whatever became of the copy
		queueMicrotask(() => { this.d.onChange?.(); for (const fn of this.listeners) fn(); });
		return true;
	}
	/** Takes back what the saved copy holds: its cars as history (`unconfirmed`), its forwards as slips held, and the resend list made of both. Never throws: a copy that fails is logged and set aside, and the book starts empty; one that cannot be read stays where it is (`reread`). */
	private restore(tries = 3): Promise<void> {
		const store = this.d.store;
		if (!store) return Promise.resolve();
		const later = (reason: string) => {
			const why = reason.slice(0, 200);
			if (this.unread === undefined) this.d.log?.("cars-store-unread", { reason: why });
			this.unread = why;
			this.kept = { kind: "refused", reason: why };
			this.lostCopy = `sb: the saved car book is there, but ${why}, since the sb server started at ${iso(this.since)}. The cars it holds are not back yet. sb left the file as it is, saves nothing over it, and reads it again every few seconds: once it can, those cars come back and saving goes on. Until then a car received now is lost if the sb server stops, no pool claim is ended, no ticket is freed, and no pool item that was claimed before is offered; the rest of the pool goes on. Nobody has to send a slip again; make the file in the sb server's carbook folder readable.`;
			return Promise.resolve();
		};
		const refuse = (reason: string) => {
			const why = reason.slice(0, 200);
			let where: string;
			// Never written over: it may be the only trace of the cars it held.
			try { const to = store.setAside(); where = to ? `kept as ${to}` : "gone"; } catch (error) { where = `still in place, and nothing is saved until it can be moved (${(error as Error).message.slice(0, 120)})`; }
			this.kept = { kind: "refused", reason: why };
			this.d.log?.("cars-store-refused", { reason: why, copy: where });
			this.lostCopy = `sb: the saved car book could not be read when the sb server started at ${iso(this.since)}: ${why}. The book started empty, so no car it held came back; the file is ${where}. Each coordinator sends the slip of a car still under way again (call_tower why=shared).`;
			return Promise.resolve();
		};
		let loaded: Loaded, got: ReturnType<typeof restoredOf>;
		try { loaded = store.load(tries); } catch (error) { return later(`it cannot be read (${(error as Error).message})`); }
		if (loaded.unread !== undefined) return later(loaded.unread);
		const late = this.unread !== undefined;
		this.unread = this.lostCopy = undefined;
		if (loaded.refused !== undefined) return refuse(loaded.refused);
		if (loaded.book === undefined) { this.kept = { kind: "none" }; return Promise.resolve(); }
		try { got = restoredOf(loaded.book, this.d.now()); } catch (error) { return refuse(`its content cannot be read (${(error as Error).message})`); }
		if ("refused" in got) return refuse(got.refused);
		for (const d of got.dropped) this.d.log?.("cars-restore-dropped", { what: d.what.slice(0, 120), why: d.why.slice(0, 300) });
		for (const life of got.lives) {
			// Taken again while the copy could not be read: it is this book's, as in `keep`.
			const now = life.delivery ? undefined : [...(this.cars.get(life.project)?.values() ?? [])].find(({ file }) => file.app === life.file.app && file.car.head === life.file.car.head);
			if (now) { sameCargo(now, life, this.d.now()); continue; }
			this.unconfirmed.set(`${life.project}\0${life.key}`, life);
			if (life.endedAt) this.logRestart(life, "skipped", "car already ended");
		}
		for (const u of this.unclaimed()) if (!u.told?.todo?.done.left) this.note(u, "left", "start", late ? this.since - 1 : undefined); // what came since the start came after it
		this.held = got.held;
		this.kept = { kind: "restored" };
		// One line, and nothing sent: the sessions the resend list names read it themselves (`restartFor`), and the tower's brief counts it (`restartHint`).
		this.d.log?.("cars-store-restored", { cars: got.lives.length, slips: this.restartList().length, omitted: got.omitted, dropped: got.dropped.length });
		// The copy is written again at once, without what was dropped or has aged out.
		this.dirty();
		return Promise.resolve();
	}
	/**
	 * The `restart` section of `cars-read` (todo #189): the lines of the resend list that name the registered caller, by the session id the broker gives it, as its coordinator or its integrator, oldest first and at most `MAX_RESTART_READ`;
	 * undefined when none does. Text for the caller to act on, never a fact: nothing rests on it.
	 */
	async restartFor(secret: unknown): Promise<RestartSection | undefined> {
		const { setter } = await this.registration.who(secret), me = setter.session, expired = this.since + RESTART_KEEP_MS;
		// A day after the start the list is read by nobody (F013): the reply says it expired and names nothing.
		if (this.kept.kind === "restored" && this.d.now() >= expired) return { note: `The resend list the sb server kept at its restart at ${iso(this.since)} expired at ${iso(expired)}: nothing is listed.`, entries: [], expired: iso(expired) };
		const all = this.restartList(), heir = await this.heirOf(me, all.flatMap((e) => (e.project && e.coordinator !== me && e.integrator !== me ? [{ project: e.project, receiver: e.integrator }] : [])));
		const mine = all.filter((e) => e.coordinator === me || e.integrator === me || (e.project !== undefined && heir(e.project, e.integrator)));
		if (!mine.length) return undefined;
		const note = `A resend list from the sb server's saved copy, not facts: the car slips it held before its restart at ${iso(this.since)} that name you. The coordinator sends each slip to the tower again (call_tower why=shared), the tower forwards it again, and the integrator sets the car from that forward. A line that says sb takes it back itself needs no slip.`;
		return { note, entries: mine.slice(0, MAX_RESTART_READ), ...(mine.length > MAX_RESTART_READ ? { omitted: mine.length - MAX_RESTART_READ } : {}) };
	}
	/**
	 * Whether `me` took over from a receiver, asked of the pairs given: its handover chain ends at `me`, and `me` is the project's one live integrator, as a receipt that moves on asks (`inherit`). Each is looked up once.
	 */
	private async heirOf(me: string, pairs: readonly { project: string; receiver: string }[]): Promise<(project: string, receiver: string) => boolean> {
		const { successor, integrator } = this.d, owners = new Map<string, boolean>(), ends = new Map<string, boolean>();
		if (successor && integrator) for (const { project, receiver } of pairs) {
			if (!ends.has(receiver)) ends.set(receiver, await successor(receiver) === me);
			if (ends.get(receiver) && !owners.has(project)) owners.set(project, await integrator(project).catch(() => undefined) === me);
		}
		return (project, receiver) => ends.get(receiver) === true && owners.get(project) === true;
	}
	/** The tower brief's one line while the resend list has any line: how many, and the read that lists them; no car data. */
	restartHint(): string[] {
		const n = this.restartList().length;
		return n ? [`${n} held car slips from before the sb server's restart at ${iso(this.since)}; their coordinators can list them with train_car state=restart (a private resend list, not facts), send them to you again, and you forward them again.`] : [];
	}
	/** The resend list now: none a day after the start (`RESTART_KEEP_MS`), and no line whose forward or car aged out or was taken over. */
	private restartList() {
		const now = this.d.now();
		return now - this.since >= RESTART_KEEP_MS ? [] : restartEntries(this.unconfirmed.values(), this.held, this.reached(), now, (u) => this.heldWhy.get(u));
	}
	/** `routeOf` of each forward the tower made in this server's life and each car of the book: what took the place of a slip or a car a start took back. */
	private reached(): Set<string> {
		const out = new Set<string>();
		for (const f of this.forwards) for (const x of f.slips) for (const to of f.to) out.add(routeOf(x.app, x.head, to));
		for (const lives of this.cars.values()) for (const h of lives.values()) out.add(routeOf(h.file.app, h.file.car.head, holderOf(h)));
		return out;
	}
	/** The history of cars this session first set or ended, or of a train's own cars: what a reader sees as `unconfirmed (restart)` while the book holds no life of that car (F004). */
	private unconfirmedFor(project: string, match: (u: Unconfirmed) => boolean, again?: ReadonlyMap<CarFile, Forward>): CarView[] {
		const live = new Set([...(this.cars.get(project)?.values() ?? [])].map((h) => `${h.file.app}\0${h.file.car.head}`));
		return [...this.unconfirmed.values()].filter((u) => u.project === project && !live.has(`${u.file.app}\0${u.file.car.head}`) && (match(u) || again?.has(u.file))).map((u) => { const inherited = again?.get(u.file); return { ...historyView(u), ...(inherited ? { inherited } : {}) }; });
	}
	/**
	 * Lets go of what aged out (F005): cars ended three days ago or changed a week ago, forwards a day old, trains three days after their open that no kept car rode, the history of a start, and old failed checks; and of a slip held once a live
	 * forward or a car of its head reached its integrator.
	 */
	private reclaim(now: number): void {
		this.forwards = this.forwards.filter((f) => liveForward(f, now));
		const reached = this.reached();
		this.held = this.held.filter((f) => liveForward(f, now) && !f.slips.some((s) => reached.has(routeOf(s.app, s.head, f.to[0]!))));
		const rode = new Set<string>(), all = [...[...this.cars.values()].flatMap((lives) => [...lives.values()]), ...this.unconfirmed.values()];
		for (const [project, lives] of this.cars) {
			for (const [key, h] of lives) {
				if (!keptLife(h, all, now)) { lives.delete(key); continue; }
				const r = h.file.states.find((s) => s.state === "received");
				if (r) rode.add(`${project}/${String(r.train)}`);
			}
			if (!lives.size) this.cars.delete(project);
		}
		this.landing.reclaimTrains(now, rode);
		for (const [key, u] of this.unconfirmed) if (!keptLife(u, all, now)) this.unconfirmed.delete(key);
		this.landing.reclaimFailures(now);
	}
	/** Writes the saved copy once the changes of this turn are made (a microtask): the changes of one turn are one write. */
	private dirty(): void {
		if (!this.d.store || this.saveQueued) return;
		this.saveQueued = true;
		queueMicrotask(() => this.flush());
	}
	/** Lets go of what aged out and writes the saved copy now when a change waits for it (the server's leave). A copy that cannot be written is logged once; the book goes on in memory. */
	flush(): void {
		if (!this.saveQueued) return;
		this.saveQueued = false;
		const now = this.d.now(), store = this.d.store;
		this.reclaim(now);
		if (!store) return;
		const lives: Life[] = [];
		for (const [project, held] of this.cars) for (const [key, h] of held) lives.push({ project, key, file: h.file, ...(h.notice ? { notice: h.notice } : {}), ...(h.slip ? { slip: h.slip } : {}) });
		try {
			const unconfirmed = [...this.unconfirmed.values()];
			const retained = new Set([...lives, ...unconfirmed].flatMap(l => l.file.handoff ? [l.file.handoff] : []));
			store.save(savedOf(now, { forwards: this.forwards.filter(f => !f.inherited), lives, unconfirmed, held: this.held }, store.maxBytes), retained);
			this.writeFailed = undefined;
		} catch (error) {
			const message = (error as Error).message.slice(0, 200);
			if (message !== this.writeFailed) this.d.log?.("cars-store-write", { error: message });
			this.writeFailed = message;
		}
	}

	// ---- facts the server itself records

	/** A forward the tower's code stamped. Called by the tower tools of the server, never by a session. Only a text that carries slips is kept. */
	noteForward(f: { fwd: string; from: string; to: string[]; text: string }): void {
		const slips = slipsInText(f.text, "receipt"), blocks = Object.fromEntries(slipBlocks(slipLines(withoutSenderKeys(f.text))).blocks.flatMap((b) => ((s) => (s && b.length <= MAX_SLIP_CHARS ? [[blockKey(s.app, s.head), b]] : []))(slipFacts(b))));
		if (!slips.length) return;
		this.forwards = [...this.forwards.filter((x) => this.d.now() - x.at < KEEP_MS), { fwd: f.fwd, from: f.from, to: f.to.slice(0, 20), slips, at: this.d.now(), blocks }].slice(-MAX_FORWARDS);
		this.dirty();
		this.d.onChange?.();
		for (const fn of this.listeners) fn();
	}
	/** The newest forward of this head to this session, with the slip it carries: that of `app` when one is, since a head can be sent for several apps, else the newest of any (the caller refuses an app that differs). */
	forwardOf(head: string, to: string, project?: string, app?: unknown): (ForwardRecord & { slip: SlipFacts }) | undefined {
		const all = [...this.forwards].reverse().filter((f) => this.d.now() - f.at < KEEP_MS && f.to.includes(to) && (!project || !f.inherited || f.inherited === project)).flatMap((f) => f.slips.filter((x) => x.head === head).map((slip) => ({ ...f, slip })));
		return all.find(({ slip }) => slip.app === app) ?? all[0];
	}
	remoteOf(checkout: string | undefined, routes?: SshRoutes) { return this.landing.remoteOf(checkout, routes); }
	appRemotesOf(checkout: string | undefined, routes?: SshRoutes) { return this.landing.appRemotesOf(checkout, routes); }
	appNamesOf(checkout: string | undefined) { return this.landing.appNamesOf(checkout); }
	noteTrain(t: Omit<TrainRecord, "at">, replaces?: string): void { this.landing.noteTrain(t, replaces); }
	trainOf(project: string, code: string) { return this.landing.trainOf(project, code); }
	departures() { return this.landing.departures(); }
	/** Only for the opener. A later forward of the same head cannot replace the slip the server actually received. Include transfers by app and head: the same head received for another app is a car of its own. */
	deploymentReceipts(project: string, code: string, sender: string, heads: string[], app?: string): DeploymentReceipt[] {
		return [...(this.cars.get(project)?.values() ?? [])].flatMap(life => {
			const { file, slip } = life, receipt = file.states[0];
			if (receipt?.state !== "received" || holderOf(life) !== sender || endOf(file) || (receipt.train !== code && (!heads.includes(file.car.head) || (app !== undefined && file.app !== app)))) return [];
			return [{ head: file.car.head, slip }];
		});
	}
	/** The proof owed for a landing, including an ended train after restart. Never substitute today's checkout or a trainboard for an unknown plan. */
	deploymentFor(project: string, code: string, app: string, head?: string): { targets: string[] } | { refusal: string } {
		const record = this.trainOf(project, code), kept = record ? undefined : this.d.openOf?.(project, code)?.kept;
		const plan = record?.deployment ?? kept?.deployment, heads = record?.heads ?? (kept && openHeads(kept));
		if (!plan || !heads || (head !== undefined && (!heads.includes(head) || !Array.isArray(plan.cars?.[head]))) || plan.app !== app || !Array.isArray(plan.auto) || !isObject(plan.cars) || heads.some(h => !Object.hasOwn(plan.cars, h)) ||
			!plan.auto.every(isName) || Object.values(plan.cars).some(row => row !== null && !(Array.isArray(row) && row.every(isName)))) {
			return { refusal: `sb: train ${code} has no complete departure targets for ${app}` };
		}
		return { targets: requiredTargets(plan) };
	}
	private leaveDeployment(project: string, code: string, head: string) {
		const record = this.trainOf(project, code), plan = record ? record.deployment : this.d.openOf?.(project, code)?.kept?.deployment;
		if (!plan?.cars[head]) return;
		const next = { ...plan, cars: { ...plan.cars, [head]: null } };
		this.d.joinOpen?.(project, code, head, next);
		if (record) record.deployment = next;
	}
	/** The owner lookup's read (docs/specs/2026-12-09-owner-lookup.md §1): the forwards, each life with whether its train holds its head (a car riding it), and the history a start took back. No copy: read only. */
	ownerRead() { return { forwards: this.forwards, unconfirmed: [...this.unconfirmed.values()], lives: [...this.cars].flatMap(([project, held]) => [...held.values()].map(({ file }) => ({ project, file, riding: ((r) => r !== undefined && Boolean(this.trainOf(project, String(r.train))?.heads.includes(file.car.head)))(file.states.find((s) => s.state === "received")) }))) }; }
	/** For who removes what this book does not name: a book that is not read yet proves no absence. */
	private readOnly(): void { if (this.unread !== undefined) throw new Error(`the saved car book cannot be read: ${this.unread}`); }
	/** Sessions whose wrap records are needed by a queued car or unconfirmed restart history. */
	carHolders() { this.readOnly(); return new Set([...this.unconfirmed.values(), ...[...this.cars.values()].flatMap(lives => [...lives.values()].filter(h => !endOf(h.file)))].flatMap(receiptSessions)); }
	// ---- the registration: defense in depth

	register(req: Parameters<CarRegistration["register"]>[0]) { return this.registration.register(req); }
	check(secret: unknown): boolean { return this.registration.check(secret); }
	sessionOf(secret: unknown) { return this.registration.sessionOf(secret); }

	/** `cars-onbase` (stacked trains §3 check 1): a registered train asks whether `head` is on the base of train `code` of its own project; nothing else of the request is read. */
	async onBase(req: { secret: unknown; code: unknown; head: unknown }): Promise<{ on: boolean; base: string }> {
		const { setter, train } = await this.registration.who(req.secret);
		if (setter.role !== "train" || !train) throw refusal("sb: only a train asks cars-onbase");
		if (!isCode(req.code) || !SHA_RE.test(String(req.head))) throw refusal("sb: cars-onbase needs a train code and a 40-hex head");
		return this.landing.onBase(train.project, req.code, String(req.head), train.code);
	}

	// ---- reading

	candidates(project:string):Candidate[] {
		return [...(this.cars.get(project)?.values() ?? [])].flatMap(({file}) => { const receipt=file.states.find(s=>s.state==='received'); if(!receipt || endOf(file)) return []; const train=String(receipt.train); return [{...file.car,app:file.app,train,phase:this.trainOf(project,train)?.heads.includes(file.car.head)?'riding':'waiting'}]; });
	}
	read(project: string): (CarView & { holder?: string })[] {
		return newestFiles([...(this.cars.get(project)?.values() ?? [])]).map((h) => ({ file: structuredClone(h.file), ...(h.handover ? { holder: h.handover.session } : {}), ...(h.notice ? { notice: structuredClone(h.notice) } : {}) }));
	}
	/** The book's own record of one car (no copy; read only): the yard's notice line comes from here, and from the journal on disk only for a car this server's life has not seen (TB-F005). */
	viewOf(project: string, app: string, head: string): CarView | undefined {
		let name: string;
		try { name = carFileName(app, head); } catch { return undefined; }
		const held = this.cars.get(project)?.get(name);
		return held && held.file.app === app && held.file.car.head === head ? { file: held.file, ...(held.notice ? { notice: held.notice } : {}) } : undefined;
	}
	/**
	 * The cars a registered session may see (`cars-read`): a train sees, in its own project, the cars of its manifest, each in the life it acts on (`lifeFor`); the integrator sees the cars a tower forwarded to it and the ones it set, every life of each,
	 * the newest `MAX_FILES` of them. The guard asks for nothing else.
	 */
	async readFor(req: { secret: unknown; project: unknown; /** The reader knows a notice that was recorded because it needs nobody. */ recorded?: unknown }): Promise<CarView[]> {
		const { setter, train } = await this.registration.who(req.secret);
		if (!isName(req.project)) throw refusal("sb: cars-read needs a project (a path-safe name)");
		// An integrator or a train of 0.186.0 waits for the word of a state that was recorded: it reads one that settled without the sender as escalated.
		const noticeOf = (n: NoticeRecord) => { const out = structuredClone(n); if (req.recorded !== true) for (const s of Object.values(out.states)) if (!s.escalatedAt && (s.recordedAt ?? s.waivedAt)) s.escalatedAt = s.recordedAt ?? s.waivedAt; return out; };
		const project = req.project, view = (h: Held): CarView => ({ file: structuredClone(h.file), ...(h.notice ? { notice: noticeOf(h.notice) } : {}), ...(h.handover?.session === setter.session && h.handover.forward && !endOf(h.file) ? { inherited: structuredClone(h.handover.forward) } : again.has(h.file) ? { inherited: again.get(h.file)! } : {}) });
		let again: ReadonlyMap<CarFile, Forward> = new Map();
		if (setter.role === "train") {
			if (project !== train!.project) throw refusal(`sb: this train works for project ${train!.project}, not ${project}`);
			const heads = [...new Set(this.trainOf(project, train!.code)?.heads ?? [])], code = train!.code;
			return [...heads.flatMap((head) => { const life = this.lifeFor(project, head, code); return life ? [view(life[1])] : []; }), ...this.unconfirmedFor(project, (u) => heads.includes(u.file.car.head) && u.file.states.some((s) => s.state === "received" && s.train === code))];
		}
		const asked = `${project}/${setter.session}`, now = this.d.now();
		if (now - (this.noHeir.get(asked) ?? -Infinity) >= 60_000) {
			this.noHeir.set(asked, now);
			await this.inherit(project, setter.session);
		}
		again = new Map((await this.answerable(project, setter.session)).map((life) => [life.file, riding(life, setter.session, []).inherited]));
		const mine = (h: Held) => again.has(h.file) || holderOf(h) === setter.session || h.file.states.some((s) => s.by.session === setter.session) || this.forwardOf(h.file.car.head, setter.session, project) !== undefined;
		return [...newestFiles([...(this.cars.get(project)?.values() ?? [])].filter(mine)).map(view), ...this.unconfirmedFor(project, (u) => u.file.states[0]?.by.session === setter.session || endOf(u.delivery?.file ?? u.file)?.by.session === setter.session, again)];
	}
	/**
	 * The life of a car (by its head) a train acts on and reads: the newest one the integrator received for this train, else the life the car lives now. A car that was dropped and then sent again rides another train in a new life (#14),
	 * and the train that dropped it still reads, and waits for, the state it set. A head can ride for several apps: the train's own app counts first.
	 */
	private lifeFor(project: string, head: string, code: string, app = this.trainOf(project, code)?.app): [string, Held] | undefined {
		const all = [...(this.cars.get(project)?.entries() ?? [])].filter(([, h]) => h.file.car.head === head), own = all.filter(([, h]) => h.file.app === app), lives = own.length ? own : all;
		const newest = (list: typeof lives) => list.reduce<(typeof lives)[number] | undefined>((top, life) => (top && changedAt(top[1]) >= changedAt(life[1]) ? top : life), undefined);
		return newest(lives.filter(([, h]) => h.file.states.some((s) => s.state === "received" && s.train === code))) ?? newest(lives);
	}
	/** The life a car lived for a train, for the archiver of finished trains; the life it lives now when it has none for that train. No copy: read only. */
	lifeOn(project: string, code: string, app: string, head: string): CarView | undefined {
		const held = this.lifeFor(project, head, code, app)?.[1];
		return held && held.file.app === app ? { file: held.file, ...(held.notice ? { notice: held.notice } : {}) } : undefined;
	}
	/** The car files this book names, as `<project>/<file name>`: the daily sweep removes none of them. */
	carNames(): string[] {
		this.readOnly();
		return [...[...this.cars].flatMap(([project, held]) => [...held.keys()].map((key) => `${project}/${key.split(PAST)[0]}`)), ...[...this.unconfirmed.values()].map((u) => `${u.project}/${carFileName(u.file.app, u.file.car.head)}`)];
	}
	/** Every state whose notice is not yet told, oldest first, for the sender. */
	pending() { return pendingNotices(this.cars, this.unconfirmed.values()); }
	/**
	 * The life a state entry belongs to, wherever the book keeps it now: a new life of the car moves the one before to `<name>#<n>` (#14), maybe while the sender awaits a send of that earlier life (car-forward-F001). A life's later states keep the entries of its
	 * earlier ones (`addState` copies the list, not the entries), so the entry names its life and no other.
	 */
	private lifeOf(project: string, name: string, entry: StateEntry): [string | undefined, Held] | undefined {
		const delivery = this.unconfirmed.get(`${project}\0${name}`)?.delivery;
		if (delivery && endOf(delivery.file) === entry) return [undefined, delivery];
		for (const [key, held] of this.cars.get(project) ?? []) if ((key === name || key.startsWith(`${name}${PAST}`)) && held.file.states.includes(entry)) return [key, held];
		return undefined;
	}
	/** The notice record of one state of the life `entry` was set in, as it is now. */
	noticeOf(project: string, name: string, entry: StateEntry): StateNotice | undefined { return this.lifeOf(project, name, entry)?.[1].notice?.states[entry.state]; }
	/** Changes the notice record of one state of the life `entry` was set in (the sender is the only caller) and writes it. */
	updateNotice(project: string, name: string, entry: StateEntry, change: (record: StateNotice) => void): void {
		const life = this.lifeOf(project, name, entry);
		if (!life) return;
		const [key, held] = life, state = entry.state;
		const notice: NoticeRecord = held.notice ?? { v: 1, states: {} };
		const record: StateNotice = notice.states[state] ?? { attempts: [] };
		change(record);
		notice.states[state] = record;
		held.notice = notice;
		this.writeCar(project, key ?? carFileName(held.file.app, held.file.car.head), held, key === undefined);
		this.dirty();
	}

	/**
	 * Every life with its notices, the ended ones a start took back too, and the forwards of the last day, with the slips a start holds until they are sent again: what the sender's todos are moved by (cartodos.ts). A received car that a start has not taken back or returned yet counts as a slip without its answer:
	 * it may still land, so nothing goes on without it. No copy: read only.
	 */
	todoRead(): { lives: TodoLife[]; forwards: readonly ForwardRecord[] } {
		const own = [...this.cars].flatMap(([project, held]) => [...held].map(([key, h]) => ({ project, key, file: h.file, ...(h.notice ? { notice: h.notice } : {}) })));
		const back = this.unclaimed().map(({ file, told }): ForwardRecord => { const todo = told?.todo?.uid ?? file.todo; return { fwd: "", from: file.coordinator, to: [], at: Date.parse(told?.todo?.since ?? file.sent ?? file.states[0]!.at), slips: [{ app: file.app, ...file.car, ...(todo ? { todo } : {}) }] }; });
		const held = this.held.map((f): ForwardRecord => ({ ...f, held: true, slips: f.slips.flatMap(({ branch, ...s }) => (branch ? [{ ...s, branch }] : [])) }));
		return { forwards: [...[...this.forwards, ...held].filter((f) => liveForward(f, this.d.now())), ...back], lives: [...own, ...[...this.unconfirmed.values()].flatMap((u) => (u.delivery ? [{ project: u.project, key: u.key, ...u.delivery }] : []))] };
	}
	/** Changes what is kept of the sender's todo on the life `entry` was set in. */
	updateTodo(project: string, key: string, entry: StateEntry, change: (todo: CarTodo) => void): void {
		const life = this.lifeOf(project, key.split(PAST)[0]!, entry) ?? this.lifeOf(project, key, entry);
		if (!life) return;
		const [at, held] = life, notice: NoticeRecord = held.notice ?? { v: 1, states: {} };
		change((notice.todo ??= { done: {} }));
		held.notice = notice;
		this.writeCar(project, at ?? carFileName(held.file.app, held.file.car.head), held, true); // the car's own file does not change, and one that left with its train stays gone
		this.dirty();
		for (const fn of this.listeners) fn();
	}

	/**
	 * Sets are taken one at a time. The git check at `received` (`unlanded`, a fetch of the base) runs before the request joins that queue, since it reads nothing the book holds: a train's `landed` behind a few receipts is not held up by their fetches
	 * (car-forward-F002). Inside the queue the check runs again only when the book changed in between so that the receipt needs it and it was not run.
	 */
	set(req: SetRequest): Promise<SetResult> {
		const run = this.precheck(req).then((checked) => {
			const next = this.chain.then(() => this.setNow(req, checked));
			this.chain = next.catch(() => undefined);
			// The train is told of a car that joined it outside the queue: a send does not hold up the sets behind it.
			return next.then(async ({ join, ...result }) => (join ? { ...result, joined: await tellJoined(this.d, join) } : result));
		});
		return run;
	}
	/** The check at `received` of a receipt that would start a car or a life, run outside the queue. Anything other than the check's own refusal is left for `setNow` to say. */
	private async precheck(req: SetRequest): Promise<Checked | undefined> {
		if (req.state !== "received" || !isObject(req.car) || !SHA_RE.test(String(req.car.head))) return undefined;
		const head = String(req.car.head);
		let found: { setter: Setter; look: Look } | undefined;
		try { found = await this.registration.who(req.secret); } catch { return undefined; }
		const project = req.car.project, sent = this.forwardOf(head, found.setter.session, project, req.car.app) ?? (isName(project) ? await this.savedSlip(project, head, req.car.app, found.setter.session, "received").catch(() => undefined) : undefined);
		if (found.setter.role !== "main" || !isName(project) || !sent || sent.slip.over) return undefined;
		const name = carFileName(sent.slip.app, head);
		if (!this.startsLife(project, name, sent.at)) return undefined;
		const [landing, clash] = await Promise.all([this.landing.unlanded(project, sent.slip.app, head, sent.slip.tickets[0] ?? name, found.look, ((t) => (isCode(t) ? t : undefined))(req.fields?.train)), receiptAdvice(async () => found.look.cwd ? compareCars(projectAppsDir(found.look.cwd) ?? enclosingAppsDir(found.look.cwd) ?? await this.d.checkoutOf?.(found.look) ?? found.look.cwd, sent.slip, this.candidates(project), this.d.git) : undefined)]);
		return { head, app: sent.slip.app, ...landing, clash };
	}
	/** Whether a receipt now would start the car or a new life of it (no car under `name`, or one that ended before the forward). */
	private startsLife(project: string, name: string, sentAt: number): boolean {
		const file = this.cars.get(project)?.get(name)?.file, ended = file ? endOf(file) : undefined;
		return !file || (ended !== undefined && sentAt > Date.parse(ended.at));
	}

	/** One set, with each train it is about kept live until it is done: one that finished and left for the archive comes back first, so a late word meets every check it always met (docs/specs/2026-12-23-train-archive.md). */
	private async setNow(req: SetRequest, checked?: Checked): Promise<SetResult & { join?: Joined }> {
		const kept: (() => void)[] = [];
		try {
			return await this.setOn(req, checked, (project, ...codes) => {
				for (const code of new Set(codes)) if (isCode(code)) try { const done = this.d.keepTrain?.(project, code); if (done) kept.push(done); } catch (error) { throw refusal(`sb: train ${code} has finished and cannot be brought back from the archive (${(error as Error).message.slice(0, 200)}), so its car is not set`); }
			});
		} finally { for (const done of kept) done(); }
	}
	private async setOn(req: SetRequest, checked: Checked | undefined, keepLive: (project: string, ...codes: unknown[]) => void): Promise<SetResult & { join?: Joined }> {
		const { setter, train, look } = await this.registration.who(req.secret);
		const state = req.state, fields = isObject(req.fields) ? { ...req.fields } : {};
		const bad = validateStateFields(state, fields);
		if (bad.length) throw refusal(bad.join("; "));
		if (fields.notDeployed !== undefined && setter.role !== "main") throw refusal("sb: only the receiving integrator after train exit can give notDeployed");
		const car = req.car;
		if (!isObject(car) || !SHA_RE.test(String(car.head))) throw refusal("sb: car needs a 40-hex head");
		const head = car.head;
		const project = setter.role === "train" ? train!.project : car.project;
		if (!isName(project)) throw refusal("sb: car needs a project (a path-safe name)");
		if (setter.role === "train" && car.project !== undefined && car.project !== project) throw refusal(`sb: this train works for project ${project}, not ${String(car.project)}`);
		if (setter.role === "train" && state === "received") throw refusal("sb: only the integrator sets received");
		keepLive(project, ...(setter.role === "train" ? [train!.code] : [fields.train, fields.carrier]));
		await this.inherit(project, setter.role === "train" ? this.trainOf(project, train!.code)?.integrator : setter.session, head);

		let rebook: StateEntry | undefined, weight: ReceiptWeight = {}, file: CarFile | undefined, name: string, held: Held | undefined, label: string, before: Held | undefined, unchecked: string | undefined, slipText: string | undefined, source: string | undefined, joins: Joined | undefined, again: SbReturned | undefined;
		if (setter.role === "main") {
			// The integrator's: the slip arrived as a tower's forward to this session; the car is what that slip says, and the session that sent it to the tower is the coordinator. Nothing of the car comes from the caller.
			const sent = this.receivedSlip(project, head, car.app, setter.session) ?? this.forwardOf(head, setter.session, project, car.app) ?? (state === "received" || state === "returned" ? (again = await this.savedSlip(project, head, car.app, setter.session, state)) : undefined);
			const over = sent ? undefined : this.endedHere(project, head, car.app, setter.session);
			if (over) throw refusal(over);
			if (!sent) throw refusal(`sb: no forward by a tower carries head ${head.slice(0, 12)} to this session: a car slip reaches the integrator only as a forward from sb or the tower (the code stamps fwd-from).${restartWord(this.kept, this.since, this.d.now())}`);
			const slip = sent.slip;
			if (slip.over) throw refusal(slip.over);
			if (state === "received" && slip.problems?.length) throw refusal(slip.problems.join("; "));
			name = carFileName(slip.app, head);
			held = this.cars.get(project)?.get(name) ?? (state === "returned" ? again?.held : undefined);
			file = held?.file;
			if (file && file.car.head !== head) throw refusal("sb: another car has the same short head");
			label = slip.tickets[0] ?? name;
			const claims: [string, boolean][] = [["app", car.app === undefined || car.app === slip.app], ["tickets", car.tickets === undefined || same(car.tickets, slip.tickets)], ["branch", car.branch === undefined || car.branch === slip.branch], ["coordinator", car.coordinator === undefined || car.coordinator === slip.coordinator]];
			const off = claims.find(([, ok]) => !ok);
			if (off) throw refusal(`sb: car ${label} does not match the forwarded slip: ${off[0]} differs from what the slip the tower forwarded says${this.held.some((f) => f.to[0] === setter.session && f.slips.some((s) => s.head === head && s.app === car.app)) ? `.${restartWord(this.kept, this.since, this.d.now())}` : ""}`);
			// A forward the tower made after the car ended is its coordinator sending the same head again (#14): the car starts a new life, and the state set here is its first. A landed car is not received again in any life (#15); returned, it tells the coordinator so.
			const ended = file ? endOf(file) : undefined;
			// Only a state at receipt starts a life: a car is dropped or landed in the life it was received in.
			if (state === "received" && [...(this.cars.get(project)?.entries() ?? [])].some(([key, h]) => key.startsWith(`${name}${PAST}`) && this.left(h.file, fields.train))) throw refusal(`sb: car ${label} rode train ${String(fields.train)} in an earlier life and left it; received names the train it rides now`);
			if (ended && sent.at > Date.parse(ended.at) && (state === "received" || state === "returned")) {
				if (ended.state === "landed" && state === "received") throw refusal(landedWord(label, head, ended.version ? `landed in ${String(ended.version).slice(0, 60)}` : "landed without a new release"));
				// A train reads the life received for its own code (`lifeFor`), so a new life does not ride a train an earlier life of the car left.
				if (state === "received" && this.left(file!, fields.train)) throw refusal(`sb: car ${label} rode train ${String(fields.train)} in an earlier life and left it; received names the train it rides now`);
				before = held;
				held = file = undefined;
			}
			const receipt = file?.states.find((s) => s.state === "received");
			if (receipt && state === "received") {
				if (receipt.train === fields.train) throw refusal(`sb: car ${label} is already received`);
				rebook = receipt; // same car and handoff, subject to the receiving session and live-train checks below
			}
			if (!receipt && (state === "dropped" || state === "landed")) throw refusal(`sb: car ${label} was never received, so it is on no train`);
			if (!slip.coordinator) throw refusal("sb: the slip names no coordinator");
			keepLive(project, receipt?.train);
			if (receipt) await this.landing.endsReceived(project, held!, receipt, setter, state, fields, head, label);
			else if (slip.coordinator !== sent.from) {
				const word = coordinatorWord(label, slip.coordinator, sent.from);
				if (state === "received") throw refusal(word);
				// A returned car goes to the session that really sent it, with the word.
				fields.reason = word;
			}
			if (state === "received" && !file) {
				if (!look.cwd) throw refusal("sb: cannot check receipt evidence without the integrator's folder");
				const checkout = projectAppsDir(look.cwd) ?? enclosingAppsDir(look.cwd) ?? await this.d.checkoutOf?.(look) ?? look.cwd;
				const errors = await this.d.acceptance(slip, look.cwd, checkout, this.d.git);
				if (errors.length) throw refusal(errors.join("; "));
				if (again) {
					// No door read this slip again: what it checks, the receipt does.
					const checked = slipRefusals(again.text, again.from, checkout);
					if (!Array.isArray(checked)) throw refusal(`sb: the slip of car ${label} cannot be checked now (${checked.unread}): try again`);
					if (checked.length) throw refusal(checked.join("; "));
				}
				// sb's own return changes nothing of the ride: a retake keeps the tier and the train it came back from.
				weight = again?.file.effectiveTier ? weightOf(again.file) : await receiptWeight(this.d, [...(this.cars.get(project)?.values() ?? []), ...(await this.answerable(project, setter.session))], project, setter.session, slip, look.cwd, checkout);
			}
			if (state === "received" && !file) unchecked = checked && checked.head === head && checked.app === slip.app ? checked.unchecked : (await this.landing.unlanded(project, slip.app, head, label, look)).unchecked;
			// After the last await: the integrator's receipt for a train it opened that is still forming joins the car to it (carjoin.ts); one past forming refuses.
			const code = String(fields.train), record = this.trainOf(project, code);
			if (state === "received") joins = joining(this.d, { project, code }, record, { ticket: label, app: slip.app, head, session: setter.session, label }, [...(this.cars.get(project)?.values() ?? [])].map((h) => h.file).filter((f) => f.states.some((s) => s.state === "received" && s.train === code)), record !== undefined && this.registration.registered(record.session));
			if (!file) (file = emptyCar({ project, app: slip.app, tickets: slip.tickets, branch: slip.branch, head, coordinator: sent.from, todo: slip.todo, then: slip.then, sent: iso(sent.at) })), (slipText = sent.blocks?.[blockKey(slip.app, head)]);
			if (state === 'received' && !receipt) source = slip.handoff;
			if (again && !receipt) {
				// The same ride goes on: its hand-off, and every train it was received for, as after a rebooking.
				const { handoff, priorTrains = [], states } = again.file, trains = [...new Set([...priorTrains, String(states[0]!.train)])].filter((t) => t !== fields.train);
				file = { ...file, ...(handoff ? { handoff } : {}), ...(trains.length ? { priorTrains: trains } : {}) };
			}
			const prior = state === "received" && !record ? this.d.openOf?.(project, code) : undefined;
			const plan = record?.deployment ?? prior?.kept?.deployment;
			if (state === "received" && plan && (record?.integrator ?? prior?.sender) === setter.session) {
				const next = withReceipt(plan, head, held?.slip ?? slipText, other => this.lifeFor(project, other, code, slip.app)?.[1].slip);
				if ("refusal" in next) throw refusal(next.refusal);
				if (joins) joins.deployment = next;
			}
		} else {
			// A train's claim, limited to its own train: the car is one of the manifest the server was handed at the open, and the integrator received it.
			const record = this.trainOf(project, train!.code)!;
			if (fields.carrier !== undefined && fields.carrier !== record.code) throw refusal(`sb: this train sets only its own cars: carrier must be ${record.code}`);
			if (!record.heads.includes(head)) throw refusal(`sb: car with head ${head.slice(0, 12)} is not in the manifest of train ${train!.code}: the server read the cars of the manifest at the open, and a train sets only those and the cars its integrator's receipt joined to it before its first assemble`);
			const life = this.lifeFor(project, head, train!.code);
			held = life?.[1];
			file = held?.file;
			name = life?.[0] ?? head;
			label = file?.car.tickets[0] ?? head.slice(0, 12);
			if (!file) throw refusal(`sb: car with head ${head.slice(0, 12)} is not in the book of project ${project}: only a car the integrator received can be set`);
			const receipt = file.states.find((s) => s.state === "received");
			if (!receipt) throw refusal(`sb: car ${label} was never received, so it is on no train`);
			// The manifest is the tower's text, so it alone gives no right: the integrator this train was opened for must have received the car for this train.
			if (receipt.train !== train!.code && fields.carrier === undefined) throw refusal(`sb: car ${label} was not received for train ${train!.code} (the integrator received it for ${String(receipt.train).slice(0, 40)}), so this train does not set it`);
			if (holderOf(held!) !== record.integrator) throw refusal(`sb: car ${label} was not received by this train's integrator, so this train does not set it`);
			if (receipt.train !== train!.code) {
				const booked = this.trainOf(project, String(receipt.train)), live = booked && await this.landing.trainLive(booked);
				if (live) throw refusal(live);
			}
			if (state === "dropped" && (!isAbsolute(String(fields.evidence)) || !this.d.exists(String(fields.evidence)))) throw refusal(`sb: dropped.evidence ${String(fields.evidence).slice(0, 200)} is not a file that exists (give its absolute path)`);
			const ended = endOf(file);
			if (state === "landed" && ended && ended.state !== "landed") throw refusal(`sb: car ${label} is already ${ended.state}`);
			if (state === "landed") await this.landing.landed(project, record, file.car.head, String(fields.commit), label, file.app);
		}
		if (state === "landed") {
			const received = String(file.states.find(s => s.state === "received")?.train);
			const code = setter.role === "train" ? train!.code : String(fields.carrier ?? received);
			const earlier = fields.reason === undefined ? [] : [...new Set([received, ...file.priorTrains ?? []])].filter(train => train !== code);
			keepLive(project, ...earlier.filter(train => setter.role === "train" || train !== received));
			// A receipt that landed inside a newer head of another train is on no plan by its own head: that train's whole plan is the proof.
			const listed = this.trainOf(project, code)?.heads ?? openHeads(this.d.openOf?.(project, code)?.kept ?? { heads: [] });
			const plan = this.deploymentFor(project, code, file.app, setter.role === "main" && fields.carrier !== undefined && !listed.includes(file.car.head) ? undefined : file.car.head);
			if ("refusal" in plan) throw refusal(plan.refusal);
			const session = (train: string) => this.trainOf(project, train)?.session ?? this.d.openOf?.(project, train)?.main;
			const proof = isNotDeployed(fields.notDeployed) ? fields.notDeployed : undefined;
			if (proof && (!isAbsolute(proof.evidence) || !lstatSync(proof.evidence, { throwIfNoEntry: false })?.isFile()))
				throw refusal("sb: notDeployed.evidence must be the absolute path of an existing file");
			checkDeployment(this.d.stateDir, project, code, file.app, session(code), plan.targets, fields.version, proof?.steps, earlier);
			fields.verified = [...plan.targets];
		}
		let next: CarFile;
		if (state === 'received' && checked?.app === file.app && checked.clash) file = {...file, clash:checked.clash};
		if (rebook) next = file; // keep the receipt's notice and identity, including a delivery in flight
		else try { next = addState(file, { state, fields, by: setter, at: iso(this.d.now()) }); } catch (error) { throw refusal((error as Error).message); }
		if (source !== undefined) {
			try {
				const text = handoffText(source, next.then);
				next.handoff = text ? join(this.d.dir, 'carbook', `${carFileName(next.app, head)}-${randomUUID()}.md`) : 'none';
				if (text) writePrivate(next.handoff, text, this.d.dir);
			} catch (error) { throw refusal(`sb: cannot save handoff: ${(error as Error).message}`); }
		}
		Object.assign(next, weight);
		// The tier it rode with stays with the car: a later slip of it is weighed by that once the yard lists its train no more.
		if (state === "returned" || state === "dropped") Object.assign(next, rideTier(() => readYard(yardPath(this.d.stateDir, project)), next));
		if (joins) joinTrain(this.d, joins.record, head, joins.deployment);
		if (state === "returned" || state === "dropped" || rebook) {
			const code = fields.carrier ?? next.states.find(s => s.state === "received")?.train;
			if (isCode(code)) this.leaveDeployment(project, code, head);
		}
		if (rebook) {
			next.priorTrains = [...new Set([...(next.priorTrains ?? []), String(rebook.train)])];
			Object.assign(rebook, fields);
		}
		// A new life starts with a notice record of its own, written at once so the journal never shows the new file beside the old life's record.
		const entry = next.states.at(-1)!, kept = held?.slip ?? slipText, stored: Held = { file: next, ...(held?.handover ? { handover: held.handover } : {}), ...(held?.notice ? { notice: held.notice } : before ? { notice: { v: 1, states: {} } } : {}), ...(kept ? { slip: kept } : {}) };
		this.keep(project, name, stored, before, label);
		if (isNotDeployed(entry.notDeployed)) this.d.log?.("cars-notDeployed", { project, head, by: setter.session, train: String(next.states[0]?.train), carrier: String(entry.carrier ?? next.states[0]?.train), steps: entry.notDeployed.steps.join(","), evidence: entry.notDeployed.evidence });
		let notice: string | undefined;
		try { notice = stateLine(next, entry); } catch { notice = undefined; }
		return { state, ...(state === 'received' && next.clash ? {clash:next.clash} : {}), ...(weight.retained ? { retained: weight.retained } : {}), ...(weight.bumped && weight.effectiveTier ? { bumped: { tier: weight.effectiveTier, train: weight.bumped } } : {}), at: entry.at, file: name, coordinator: next.coordinator, ...(notice ? { notice } : {}), ...(unchecked ? { unchecked } : {}), ...(joins ? { join: joins } : {}) };
	}

	/** The cars a start took back that were received and have not ended, of which the book holds no life now: what carrehydrate.ts takes back or returns (todo #256). */
	private readonly heldWhy = new WeakMap<Unconfirmed, string>();
	/** Held cars whose train landed while they were held: nothing can land them any more, so the looks stop and the day's word to a tower (`lapsed`) stays due. */
	private readonly passed = new WeakSet<Unconfirmed>();
	heldCars(): Unconfirmed[] { return this.unclaimed().filter((u) => !this.passed.has(u)); }
	private unclaimed(): Unconfirmed[] { return [...this.unconfirmed.values()].filter((u) => !u.key.includes(PAST) && !u.endedAt && !endOf(u.file) && u.file.states[0]?.state === "received" && !this.viewOf(u.project, u.file.app, u.file.car.head)); }
	/** The cars that nobody took back for a day since a start first left them (kept with the car: the next start does not begin the day again), and no tower was told of. */
	lapsed(): Unconfirmed[] { const now = this.d.now(); return now - this.since < SETTLE_MS ? [] : this.unclaimed().filter(({ told }) => ((done) => !done?.unclaimed && now - Date.parse(done?.left?.at ?? iso(this.since)) >= RESTART_KEEP_MS)(told?.todo?.done)); }
	/** A tower has it; kept with the car, for the starts to come. */
	noteLapsed(u: Unconfirmed, how: string): void { this.note(u, "unclaimed", how); this.dirty(); }
	private note(u: Unconfirmed, step: "left" | "unclaimed" | "doubt" | HeldTold, how: string, at = this.d.now()): void { ((u.told ??= { v: 1, states: {} }).todo ??= { done: {} }).done[step] = { at: iso(at), how }; }
	private logRestart(u: Unconfirmed, outcome: "skipped" | "held", why: string): void {
		this.d.log?.("cars-rehydrated", { project: u.project, car: (u.file.car.tickets[0] ?? u.key).slice(0, 40), outcome, why });
	}
	/** Another live head (with `landed`, also one that landed) of the car's branch or ticket that was first sent after `since`: whether both ride, only a person can say. Heads that rode together before are none, also when one was sent again. */
	private otherHead({ project, app, car }: CarFile, since: number, slips: readonly Slip[], landed = false): Slip | undefined {
		const first = (s: Slip) => { const u = this.unconfirmed.get(`${project}\0${carFileName(app, s.head)}`); return u && !endOf(u.file) ? Math.min(s.at, slipHeld(u).at) : s.at; };
		return slips.filter((s) => (flying(s) || (landed && !!s.life && endOf(s.life.file)?.state === "landed")) && s.app === app && (!s.project || s.project === project) && s.head !== car.head && (s.branch === car.branch || s.tickets.some((t) => car.tickets.includes(t))) && first(s) > since).at(-1);
	}
	/** When a start first left a car. */
	private leftAt(u: Unconfirmed): number { return Date.parse(u.told?.todo?.done.left?.at ?? iso(this.since)); }
	/** Why a held car waits for its integrator's word: another head of its work rides or landed. Only that head's return ends it, not its landing leaving the book. None without a slip he could answer. */
	private doubt(u: Unconfirmed, slips: readonly Slip[] = this.slips()): string | undefined {
		if (!u.slip || !slipFacts(u.slip)) return undefined;
		const other = this.otherHead(u.file, this.leftAt(u), slips, true), said = u.told?.todo?.done.doubt?.how;
		if (other) return doubtWord(slipHeld(u), other);
		return said && !slips.some((s) => s.head !== u.file.car.head && said.includes(s.head) && s.life && cameBack(s.life)) ? said : undefined;
	}
	/** A board, or another live head of the same work, can rule out a take-back, never authorize one. No backfill for a head on the landed train's final board. */
	restartRule(u: Unconfirmed): "skip" | RestartRule {
		const code = String(u.file.states[0]!.train), { project } = u;
		const key = `${project}\0${u.key}`;
		if (this.unconfirmed.get(key) !== u || this.passed.has(u)) return "skip" as const;
		const train = this.trainOf(project, code), rule = trainRestartRule(this.d, u, code, train);
		if (rule && rule !== "landed") return rule;
		const done = u.told?.todo?.done;
		if (!rule) {
			const why = this.doubt(u);
			if (why !== done?.doubt?.how) { if (why) this.note(u, "doubt", why); else delete done!.doubt; this.dirty(); }
			return why === undefined ? undefined : { wait: why, doubt: true };
		}
		// A train this server knows sets its car's landing itself, which git proves, once the car is back.
		if (train?.heads.includes(u.file.car.head)) return "landed";
		// Held by this start, or left by an earlier one, and no tower knows of it yet: the landing was told to nobody.
		if (!done?.unclaimed && (this.heldWhy.has(u) || this.leftAt(u) < this.since || done?.heldSender || done?.heldIntegrator)) {
			this.passed.add(u);
			this.hold(u, `train ${code} landed with this head while the sb server held the car, so nobody was told of the landing`);
			return "skip" as const;
		}
		this.unconfirmed.delete(key);
		this.dirty();
		this.logRestart(u, "skipped", "head on landed train's final board");
		return "skip" as const;
	}
	/** A car the looks could not take back in time: named once in the log and, with why, on the resend list, which says when no slip is needed (`itself`). The looks go on. */
	hold(u: Unconfirmed, why: string, itself = false): void {
		if (!this.heldWhy.has(u)) this.logRestart(u, "held", why.slice(0, 120));
		this.heldWhy.set(u, itself ? `${why}; no slip is needed, sb takes it back itself` : why);
	}
	/** When a held car's sender (`heldSender`) or integrator (`heldIntegrator`) was last told of it, and `<session> <advice>`; kept with the car, so a later start does not tell them again. */
	heldTold(u: Unconfirmed, who: HeldTold): { at: string; how: string } | undefined { return u.told?.todo?.done[who]; }
	noteHeld(u: Unconfirmed, who: HeldTold, how: string): void { this.note(u, who, how); this.dirty(); }
	/** A car a start took back made this book's life again (carrehydrate.ts): with the forward of its slip when it rides on, and the sender looks at once. False when the car is held no longer (the integrator set it again meanwhile). */
	adopt(u: Unconfirmed, life: Held, forward?: ForwardRecord): boolean {
		const rule = this.restartRule(u);
		if (rule === "skip" || (rule && rule !== "landed" && ("wait" in rule || forward)) || this.viewOf(u.project, u.file.app, u.file.car.head)) return false;
		if (forward) this.forwards = [...this.forwards, forward].slice(-MAX_FORWARDS);
		this.keep(u.project, u.key, life, undefined, u.file.car.tickets[0] ?? u.key);
		return true;
	}
	/** When a reader was last found to inherit nothing of a project, so its next reads do not ask Herdr again at once. */
	private readonly noHeir = new Map<string, number>();
	/**
	 * A receipt follows its integrator's handover while the server runs, as a restart lets it (carrehydrate.ts): `to` holds the open receipts of the project whose receiver's handover chain ends at it, once it is the project's live
	 * integrator. Before, the successor could not end them and its train could not land them until the server started again.
	 */
	private async inherit(project: string, to: string | undefined, head?: string): Promise<void> {
		const { successor, integrator } = this.d;
		if (!to || !successor || !integrator) return;
		const open = () => [...(this.cars.get(project) ?? [])].filter(([key, h]) => !key.includes(PAST) && h.slip && !endOf(h.file) && h.file.states[0]?.state === "received" && holderOf(h) !== to && (head === undefined || h.file.car.head === head));
		if (!open().length || await integrator(project) !== to) return;
		for (const [key] of open()) {
			const path = [this.cars.get(project)!.get(key)!.file.states[0]!.by.session];
			if (await successor(path[0]!, path) !== to) continue;
			const life = this.cars.get(project)?.get(key);
			if (!life?.slip || endOf(life.file) || holderOf(life) === to) continue;
			const next = riding({ project, key, file: life.file, slip: life.slip, ...(life.notice ? { told: life.notice } : {}) }, to, path);
			this.forwards = [...this.forwards, next.forward].slice(-MAX_FORWARDS);
			this.keep(project, key, next.life, undefined, life.file.car.tickets[0] ?? key);
			this.d.log?.("cars-inherited", { project, car: (life.file.car.tickets[0] ?? key).slice(0, 40), from: path[0]!, to });
		}
	}
	/** A state set: the life goes into the book (a new life after the one `before` it), the history a start took back of the car goes, and the journal, the saved copy and the sender hear of it. */
	private keep(project: string, name: string, stored: Held, before: Held | undefined, label: string): void {
		const next = stored.file, forProject = this.cars.get(project) ?? new Map<string, Held>();
		if (before) {
			// The new life goes last in the book, where a new car would, and the life before right after it under a key of its own: a reader that takes the first entry of a head (a client older than lives, `.find`) gets the life the car lives now (car-forward-F004).
			const past = `${name}${PAST}${[...forProject.keys()].filter((k) => k.startsWith(`${name}${PAST}`)).length + 1}`;
			forProject.delete(name);
			forProject.set(name, stored);
			forProject.set(past, before);
		} else forProject.set(name, stored);
		this.cars.set(project, forProject);
		// The car is this book's again: the history a start took back of it is replaced (F001).
		for (const [key, u] of this.unconfirmed) if (!u.delivery && u.project === project && u.file.app === next.app && u.file.car.head === next.car.head) { sameCargo(stored, u, this.d.now()); this.unconfirmed.delete(key); }
		if (stored.notice?.todo) for (const step of ["left", "unclaimed", "heldSender", "heldIntegrator", "doubt"] as const) delete stored.notice.todo.done[step];
		this.writeCar(project, name, stored);
		this.dirty();
		this.d.log?.("cars-set", { project, state: next.states.at(-1)!.state, car: label.slice(0, 40) });
		queueMicrotask(() => { this.d.onChange?.(); for (const fn of this.listeners) fn(); });
	}
	/** For a head no forward carries any more: that this session's car of it ended, so nothing is left to set (a call whose answer was lost comes a second time). */
	private endedHere(project: string, head: string, app: unknown, session: string): string | undefined {
		const lives = [...(this.cars.get(project)?.values() ?? [])].filter(({ file }) => file.car.head === head && (app === undefined || file.app === app));
		if (lives.some(life => !endOf(life.file))) return undefined; // another integrator has it now
		const ends = lives.flatMap(life => { const end = endOf(life.file); return end && (holderOf(life) === session || end.by.session === session) ? [{ end, label: life.file.car.tickets[0] ?? head.slice(0, 12) }] : []; });
		const last = ends.sort((a, b) => Date.parse(b.end.at) - Date.parse(a.end.at))[0];
		if (!last) return undefined;
		return endedWord(last.label, last.end) + (last.end.state === "landed" ? "" : ", and no forward by a tower carries it to this session since: only a new one starts it again");
	}
	/** Whether a car's earlier life left a train that opened. One that never opened carried nobody, and a car sb itself returned left none. */
	private left(file: CarFile, train: unknown): boolean {
		if (file.sbReturned || !isCode(train) || !file.states.some((s) => s.state === "received" && s.train === train)) return false;
		if (this.trainOf(file.project, train) || this.d.openOf?.(file.project, train)) return true;
		const { board, ending } = namedTrain(this.d.stateDir, file.project, train);
		return board.ok || board.reason !== "cannot read: ENOENT" || Boolean(ending.end ?? ending.problem);
	}
	/** The cars whose saved slip this session may answer again: sb itself returned them at a start, or holds them for its word (`doubt`), and it received them or took over from who did. Never a car an integrator or a train ended. */
	private async answerable(project: string, session: string): Promise<{ project: string; key: string; file: CarFile; slip: string; notice?: NoticeRecord }[]> {
		const own = [...(this.cars.get(project) ?? [])].map(([key, h]) => ({ project, key, ...h }));
		const old = [...this.unconfirmed.values()].filter((u) => u.project === project && !this.viewOf(project, u.file.app, u.file.car.head)).map((u) => ({ project, key: u.key, file: u.file, slip: u.slip, notice: u.told ?? u.delivery?.notice ?? u.notice }));
		let slips: Slip[] | undefined;
		const waits = new Set(this.heldCars().filter((u) => this.doubt(u, (slips ??= this.slips()))).map((u) => u.file));
		const all = [...own, ...old].flatMap((x) => ((x.file.sbReturned || waits.has(x.file)) && x.slip && !x.key.includes(PAST) ? [{ project, key: x.key, file: x.file, slip: x.slip, ...(x.notice ? { notice: x.notice } : {}) }] : []));
		const receiver = (x: { file: CarFile }) => x.file.states[0]!.by.session;
		const heir = await this.heirOf(session, all.flatMap((x) => (receiver(x) === session ? [] : [{ project, receiver: receiver(x) }])));
		return all.filter((x) => receiver(x) === session || heir(project, receiver(x)));
	}
	/** The saved slip of a car sb itself returned at a start, for its integrator to receive again, refused when its sender has sent a later slip in its place; or of one it holds for his word, received or returned. */
	private async savedSlip(project: string, head: string, app: unknown, session: string, state: "received" | "returned"): Promise<SbReturned | undefined> {
		const found = (await this.answerable(project, session)).filter((x) => x.file.car.head === head && (app === undefined || x.file.app === app));
		if (found.length > 1) throw refusal("sb: several cars have that head: give app");
		const life = found[0], facts = life && slipFacts(life.slip);
		if (!life || !facts) return undefined;
		if (facts.head !== life.file.car.head || facts.app !== life.file.app) return undefined; // another car's slip
		const { file, slip: text, notice } = life, mine = slipOf(life), end = endOf(file);
		if (end) {
			if (state !== "received") return undefined;
			const slips = this.slips().filter((s) => s.life?.file !== file), now = whereOf(mine, [mine, ...slips]), back = `sb: car ${file.car.tickets[0]} came back when the sb server restarted, and`;
			if (now?.slip !== mine) throw refusal(`${back} a later slip took its place${now ? ` (${now.slip.app}, head ${now.slip.head})` : ""}: receive that one`);
			const other = this.otherHead(file, Date.parse(end.at), slips);
			if (other) throw refusal(`${back} ${doubtWord(mine, other)}: its sender sends its slip again if both ride`);
		}
		const todo = notice?.todo?.uid ?? file.todo;
		return { file, text, from: file.coordinator, at: end ? Math.max(this.d.now(), Date.parse(end.at) + 1) : mine.at, blocks: { [blockKey(file.app, head)]: text }, slip: { ...facts, coordinator: file.coordinator, ...(todo ? { todo } : {}), ...(file.then ? { then: file.then } : {}) }, ...(end ? {} : { held: riding({ ...life, ...(notice ? { told: notice } : {}) }, session, []).life }) };
	}
	/** The identity this integrator already received in this project. It grants nothing on another head, app, project, or later life. */
	private receivedSlip(project: string, head: string, app: unknown, session: string): (Pick<ForwardRecord, "at" | "from" | "blocks"> & { slip: SlipFacts }) | undefined {
		const cars = this.cars.get(project), found = isName(app) && cars?.get(carFileName(app, head));
		const lives = (found ? [found] : app === undefined ? [...(cars?.values() ?? [])] : []).filter(life => life.file.car.head === head && !endOf(life.file) && holderOf(life) === session && life.file.states[0]?.state === "received");
		if (lives.length > 1) throw refusal("sb: several received cars have that head: give app");
		const file = lives[0]?.file;
		return file && { from: file.coordinator, at: Date.parse(file.states[0]!.at), slip: { ...file.car, app: file.app, coordinator: file.coordinator } };
	}
}

import { receiptWeight, type ReceiptWeight } from "./carretake.ts";
import { projectAppsDir, enclosingAppsDir } from "../train/appsconfig.ts";
import { iso } from "./phrase.ts";
import { CarRegistration } from "./carregistration.ts";
import { CarLanding } from "./carlanding.ts";
import { join as joinTrain, type Joined, joining, tellJoined } from "./carjoin.ts";
import { type BookDeps, type Look, type TrainRecord, refusal } from "./carcontext.ts";
import { isAbsolute, join } from "node:path";
import { boardPath, boardState, carsDir, readBoard, readEnd, readYard, trainboardDir, yardPath } from "../train/board.ts";
import { compareCars, receiptAdvice } from './carclash.ts';
import type { Candidate, Clash } from '../train/clash.ts';
import { addState, type CarFile, carFileName, type CarState, type CarView, coordinatorWord, emptyCar, endOf, landedWord, type NoticeRecord, type RestartSection, type Setter, type SlipFacts, slipFacts, slipsInText, type StateEntry, stateLine, type StateNotice, validateStateFields } from "../train/cars.ts";
import { isCode, isName, isObject, SHA_RE } from "../train/spec.ts";
import { slipBlocks, slipLines } from "../train/accept.ts";
import { writePrivate } from "../trainboard.ts";
import { FORWARD_KEEP_MS, type Life, liveForward, liveLife, MAX_FORWARDS, MAX_RESTART_READ, MAX_SLIP_CHARS, RESTART_KEEP_MS, restartEntries, restartWord, restoredOf, savedOf, type Kept, type Unconfirmed } from "./carkeep.ts";
import type { Loaded, SavedForward } from "./carstore.ts";
import { openHeads } from "../train/takeback.ts";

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
// The car files and notice records under the trainboard are a display journal for the yard (they are written here, never read here): a train can write there. The book's own saved copy (todo #189, carstore.ts) is another file, in the server's
// own folder, and a restart keeps a private resend list of it, never restored trust: a process of the same user can write it and read its key, so a start takes nothing from it as a fact and sends nothing (carkeep.ts), until carrehydrate.ts checks a received car again (todo #256). Its cars come back as
// history, `unconfirmed (restart)`, on which nothing rests, and its forwards as slips held, never as forwards. A session a held car or slip names (its coordinator, the forward's sender, or its integrator) reads it in the `restart` section of
// `cars-read` (`restartFor`); nobody else does. The coordinator's resend and the tower's forward set everything again. Train opens do not come back from it: a train is this book's again when its integrator asks the tower to open it again on the same manifest, and the opener takes the live train back (train/takeback.ts). So a forward made before the start
// is gone, and the integrator's refusal says so (todo #154): for as long as such a forward would have been kept, it names the server's start and the way back, which is the fact again (the coordinator sends the slip, the tower forwards it).

const KEEP_MS = FORWARD_KEEP_MS;
export { hostOf, safeUrl } from "./carlanding.ts";
export { openingFacts } from "../train/opening.ts";
export { reachClass, sshCommand } from "./carmirror.ts";

export { type BookDeps, type Look, type PaneFacts, type TrainRecord, refusal } from "./carcontext.ts";

/** A forward the tower's code stamped (runtools.ts): the event it came in, the session that sent it there, the sessions it went to, and the slips it carries as the server read them; `blocks` each slip's own words by its head (todo #256). */
export interface ForwardRecord { fwd: string; from: string; to: string[]; slips: SlipFacts[]; at: number; blocks?: Record<string, string> }

/** What a caller says of a car. For the integrator only the head (and the project) count: the rest is read from the forward, and a claim that differs from it is refused. */
export interface CarRef { project?: string; app?: string; head: string; tickets?: string[]; branch?: string; coordinator?: string }
export interface SetRequest { secret: unknown; state: CarState; car: CarRef; fields?: Record<string, unknown> }
/** `notice` is the line the coordinator is sent for the state: the integrator's wait for a `returned` notice hands it to the tower when this server's book is gone before it was delivered (#13). */
export interface SetResult { clash?: Clash; retained?: CarFile["retained"]; state: CarState; at: string; file: string; coordinator: string; notice?: string; /** Set on a `received` the server could not check against the base (the remote of the checkout was not read): why. */ unchecked?: string; /** Set on a `received` that joined the car to an open train (carjoin.ts): which, and whether the train was told. */ joined?: string }
interface Held { file: CarFile; notice?: NoticeRecord; /** The slip block it was received from: what a restart checks again before it takes the car back (carrehydrate.ts). */ slip?: string }
/** The check at `received` run before the queue (`precheck`): for which car, and why it was not checked when it could not be. */
interface Checked { clash?: Clash; head: string; app: string; unchecked?: string }

const noticeName = (name: string) => name.replace(/\.json$/, ".notice.json");
/** What follows a car file's name in the key of an earlier life (`<name>#<n>`); no file name holds it. */
const PAST = "#";
import { changedAt, newestFiles } from './carfiles.ts';
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
export class CarBook {
	private readonly cars = new Map<string, Map<string, Held>>();
	private readonly listeners = new Set<() => void>();
	onState(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
	/** Only confirmed current lives; archived rides and unconfirmed restart history are not board facts. */
	waitCars(): CarFile[] { return [...this.cars.values()].flatMap(held => [...held].flatMap(([k, h]) => k.includes(PAST) ? [] : [h.file])); }
	private readonly registration: CarRegistration;
	private forwards: ForwardRecord[] = [];
	private readonly landing: CarLanding;
	private chain: Promise<unknown> = Promise.resolve();
	private readonly d: BookDeps;
	/** Since when this book holds forwards: none made before it is here, whatever the disk holds (a saved copy gives back slips held, never forwards). */
	private readonly since: number;
	/** What the start took back from the saved copy (todo #189): the restart word of a refusal tells it. */
	private kept: Kept = { kind: "memory" };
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

	// ---- the display journal: written here, read by the yard, never read back (CR-F003)

	private writeCar(project: string, name: string, held: Held) {
		if (name.includes(PAST)) return; // an earlier life of a car: the file of that name shows the life it lives now
		const dir = carsDir(this.d.stateDir, project), root = trainboardDir(this.d.stateDir);
		try {
			writePrivate(join(dir, name), `${JSON.stringify(held.file)}\n`, root);
			if (held.notice) writePrivate(join(dir, noticeName(name)), `${JSON.stringify(held.notice)}\n`, root);
		} catch (error) { this.d.log?.("cars-journal", { error: (error as Error).message.slice(0, 200) }); }
	}

	// ---- the saved copy (todo #189): carstore.ts writes and reads the file, carkeep.ts says what is saved and what a start makes of it: a private resend list, not restored trust.

	/** Takes back what the saved copy holds: its cars as history (`unconfirmed`), its forwards as slips held, and the resend list made of both. Never throws: a copy that fails is logged, and the book starts empty. */
	private restore(): Promise<void> {
		const store = this.d.store;
		if (!store) return Promise.resolve();
		const refuse = (reason: string) => {
			this.kept = { kind: "refused", reason: reason.slice(0, 200) };
			this.d.log?.("cars-store-refused", { reason: reason.slice(0, 200) });
			return Promise.resolve();
		};
		let loaded: Loaded, got: ReturnType<typeof restoredOf>;
		try { loaded = store.load(); } catch (error) { return refuse(`it cannot be read (${(error as Error).message})`); }
		if (loaded.refused !== undefined) return refuse(loaded.refused);
		if (loaded.book === undefined) { this.kept = { kind: "none" }; return Promise.resolve(); }
		try { got = restoredOf(loaded.book, this.d.now()); } catch (error) { return refuse(`its content cannot be read (${(error as Error).message})`); }
		if ("refused" in got) return refuse(got.refused);
		for (const d of got.dropped) this.d.log?.("cars-restore-dropped", { what: d.what.slice(0, 120), why: d.why.slice(0, 300) });
		for (const life of got.lives) {
			this.unconfirmed.set(`${life.project}\0${life.key}`, life);
			if (life.endedAt) this.logSkipped(life, "car already ended");
		}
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
		const mine = this.restartList().filter((e) => e.coordinator === me || e.integrator === me);
		if (!mine.length) return undefined;
		const note = `A resend list from the sb server's saved copy, not facts: the car slips it held before its restart at ${iso(this.since)} that name you. The coordinator sends each slip to the tower again (call_tower why=shared), the tower forwards it again, and the integrator sets the car from that forward.`;
		return { note, entries: mine.slice(0, MAX_RESTART_READ), ...(mine.length > MAX_RESTART_READ ? { omitted: mine.length - MAX_RESTART_READ } : {}) };
	}
	/** The tower brief's one line while the resend list has any line: how many, and the read that lists them; no car data. */
	restartHint(): string[] {
		const n = this.restartList().length;
		return n ? [`${n} held car slips from before the sb server's restart at ${iso(this.since)}; their coordinators can list them with train_car state=restart (a private resend list, not facts), send them to you again, and you forward them again.`] : [];
	}
	/** The resend list now: none a day after the start (`RESTART_KEEP_MS`), and no line whose forward or car aged out or was taken over. */
	private restartList() {
		const now = this.d.now();
		return now - this.since >= RESTART_KEEP_MS ? [] : restartEntries(this.unconfirmed.values(), this.held, this.reached(), now);
	}
	/** `<head>\0<integrator>` of each forward the tower made in this server's life and each car of the book: what took the place of a slip or a car a start took back. */
	private reached(): Set<string> {
		const out = new Set<string>();
		for (const f of this.forwards) for (const x of f.slips) for (const to of f.to) out.add(`${x.head}\0${to}`);
		for (const lives of this.cars.values()) for (const h of lives.values()) out.add(`${h.file.car.head}\0${h.file.states[0]?.by.session}`);
		return out;
	}
	/** The history a start took back of the cars of a project this session set first, or of a train's own cars: what a reader sees as `unconfirmed (restart)` while the book holds no life of that car (F004). */
	private unconfirmedFor(project: string, match: (u: Unconfirmed) => boolean): CarView[] {
		const live = new Set([...(this.cars.get(project)?.values() ?? [])].map((h) => `${h.file.app}\0${h.file.car.head}`));
		return [...this.unconfirmed.values()].filter((u) => u.project === project && !live.has(`${u.file.app}\0${u.file.car.head}`) && match(u)).map((u) => ({ file: structuredClone(u.file), ...(u.notice ? { notice: structuredClone(u.notice) } : {}), unconfirmed: "restart" as const }));
	}
	/**
	 * Lets go of what aged out (F005): cars ended three days ago or changed a week ago, forwards a day old, trains three days after their open that no kept car rode, the history of a start, and old failed checks; and of a slip held once a live
	 * forward or a car of its head reached its integrator.
	 */
	private reclaim(now: number): void {
		this.forwards = this.forwards.filter((f) => liveForward(f, now));
		const reached = this.reached();
		this.held = this.held.filter((f) => liveForward(f, now) && !reached.has(`${f.slips[0]?.head}\0${f.to[0]}`));
		const rode = new Set<string>();
		for (const [project, lives] of this.cars) {
			for (const [key, h] of lives) {
				if (!liveLife(h, now)) { lives.delete(key); continue; }
				const r = h.file.states.find((s) => s.state === "received");
				if (r) rode.add(`${project}/${String(r.train)}`);
			}
			if (!lives.size) this.cars.delete(project);
		}
		this.landing.reclaimTrains(now, rode);
		for (const [key, u] of this.unconfirmed) if (!liveLife(u, now)) this.unconfirmed.delete(key);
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
			store.save(savedOf(now, { forwards: this.forwards, lives, unconfirmed: [...this.unconfirmed.values()], held: this.held }, store.maxBytes));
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
		const slips = slipsInText(f.text, "receipt"), blocks = Object.fromEntries(slipBlocks(slipLines(f.text)).blocks.flatMap((b) => ((head) => (head && b.length <= MAX_SLIP_CHARS ? [[head, b]] : []))(slipFacts(b)?.head)));
		if (!slips.length) return;
		this.forwards = [...this.forwards.filter((x) => this.d.now() - x.at < KEEP_MS), { fwd: f.fwd, from: f.from, to: f.to.slice(0, 20), slips, at: this.d.now(), blocks }].slice(-MAX_FORWARDS);
		this.dirty();
	}
	/** The newest forward of this head to this session, with the slip it carries. */
	forwardOf(head: string, to: string): (ForwardRecord & { slip: SlipFacts }) | undefined {
		for (const f of [...this.forwards].reverse()) {
			const slip = f.slips.find((x) => x.head === head);
			if (slip && this.d.now() - f.at < KEEP_MS && f.to.includes(to)) return { ...f, slip };
		}
		return undefined;
	}
	remoteOf(checkout: string | undefined) { return this.landing.remoteOf(checkout); }
	appRemotesOf(checkout: string | undefined) { return this.landing.appRemotesOf(checkout); }
	appNamesOf(checkout: string | undefined) { return this.landing.appNamesOf(checkout); }
	noteTrain(t: Omit<TrainRecord, "at">): void { this.landing.noteTrain(t); }
	trainOf(project: string, code: string) { return this.landing.trainOf(project, code); }
	/** The owner lookup's read (docs/specs/2026-12-09-owner-lookup.md §1): the forwards, each life with whether its train holds its head (a car riding it), and the history a start took back. No copy: read only. */
	ownerRead() { return { forwards: this.forwards, unconfirmed: [...this.unconfirmed.values()], lives: [...this.cars].flatMap(([project, held]) => [...held.values()].map(({ file }) => ({ project, file, riding: ((r) => r !== undefined && Boolean(this.trainOf(project, String(r.train))?.heads.includes(file.car.head)))(file.states.find((s) => s.state === "received")) }))) }; }
	/** Sessions whose wrap records are needed by a queued car or unconfirmed restart history. */
	carHolders() { return new Set([...this.unconfirmed.values()].map(u => u.file.coordinator).concat([...this.cars.values()].flatMap(lives => [...lives.values()].filter(h => !endOf(h.file)).map(h => h.file.coordinator)))); }
	// ---- the registration: defense in depth

	register(req: Parameters<CarRegistration["register"]>[0]) { return this.registration.register(req); }
	check(secret: unknown): boolean { return this.registration.check(secret); }
	sessionOf(secret: unknown) { return this.registration.sessionOf(secret); }

	// ---- reading

	candidates(project:string):Candidate[] {
		return [...(this.cars.get(project)?.values() ?? [])].flatMap(({file}) => { const receipt=file.states.find(s=>s.state==='received'); if(!receipt || endOf(file)) return []; const train=String(receipt.train); return [{...file.car,app:file.app,train,phase:this.trainOf(project,train)?.heads.includes(file.car.head)?'riding':'waiting'}]; });
	}
	read(project: string): CarView[] {
		return newestFiles([...(this.cars.get(project)?.values() ?? [])]).map((h) => ({ file: structuredClone(h.file), ...(h.notice ? { notice: structuredClone(h.notice) } : {}) }));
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
	async readFor(req: { secret: unknown; project: unknown }): Promise<CarView[]> {
		const { setter, train } = await this.registration.who(req.secret);
		if (!isName(req.project)) throw refusal("sb: cars-read needs a project (a path-safe name)");
		const project = req.project, view = (h: Held): CarView => ({ file: structuredClone(h.file), ...(h.notice ? { notice: structuredClone(h.notice) } : {}) });
		if (setter.role === "train") {
			if (project !== train!.project) throw refusal(`sb: this train works for project ${train!.project}, not ${project}`);
			const heads = [...new Set(this.trainOf(project, train!.code)?.heads ?? [])], code = train!.code;
			return [...heads.flatMap((head) => { const life = this.lifeFor(project, head, code); return life ? [view(life[1])] : []; }), ...this.unconfirmedFor(project, (u) => heads.includes(u.file.car.head) && u.file.states.some((s) => s.state === "received" && s.train === code))];
		}
		const mine = (h: Held) => h.file.states.some((s) => s.by.session === setter.session) || this.forwardOf(h.file.car.head, setter.session) !== undefined;
		return [...newestFiles([...(this.cars.get(project)?.values() ?? [])].filter(mine)).map(view), ...this.unconfirmedFor(project, (u) => u.file.states[0]?.by.session === setter.session)];
	}
	/**
	 * The life of a car (by its head) a train acts on and reads: the newest one the integrator received for this train, else the life the car lives now. A car that was dropped and then sent again rides another train in a new life (#14),
	 * and the train that dropped it still reads, and waits for, the state it set.
	 */
	private lifeFor(project: string, head: string, code: string): [string, Held] | undefined {
		const lives = [...(this.cars.get(project)?.entries() ?? [])].filter(([, h]) => h.file.car.head === head);
		const newest = (list: typeof lives) => list.reduce<(typeof lives)[number] | undefined>((top, life) => (top && changedAt(top[1]) >= changedAt(life[1]) ? top : life), undefined);
		return newest(lives.filter(([, h]) => h.file.states.some((s) => s.state === "received" && s.train === code))) ?? newest(lives);
	}
	/** Every state whose notice is not yet told, oldest first, for the sender. */
	pending(): { project: string; name: string; file: CarFile; entry: StateEntry; notice?: StateNotice }[] {
		const out: { project: string; name: string; file: CarFile; entry: StateEntry; notice?: StateNotice }[] = [];
		for (const [project, held] of this.cars) {
			for (const [name, h] of held) {
				for (const entry of h.file.states) {
					const notice = h.notice?.states[entry.state];
					if (notice?.deliveredAt || notice?.recordedAt) continue;
					out.push({ project, name, file: h.file, entry, ...(notice ? { notice } : {}) });
				}
			}
		}
		return out.sort((a, b) => a.entry.at.localeCompare(b.entry.at));
	}
	/**
	 * The life a state entry belongs to, wherever the book keeps it now: a new life of the car moves the one before to `<name>#<n>` (#14), maybe while the sender awaits a send of that earlier life (car-forward-F001). A life's later states keep the entries of its
	 * earlier ones (`addState` copies the list, not the entries), so the entry names its life and no other.
	 */
	private lifeOf(project: string, name: string, entry: StateEntry): [string, Held] | undefined {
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
		this.writeCar(project, key, held);
		this.dirty();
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
		const project = req.car.project, sent = this.forwardOf(head, found.setter.session);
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

	private async setNow(req: SetRequest, checked?: Checked): Promise<SetResult & { join?: Joined }> {
		const { setter, train, look } = await this.registration.who(req.secret);
		const state = req.state, fields = isObject(req.fields) ? { ...req.fields } : {};
		const bad = validateStateFields(state, fields);
		if (bad.length) throw refusal(bad.join("; "));
		const car = req.car;
		if (!isObject(car) || !SHA_RE.test(String(car.head))) throw refusal("sb: car needs a 40-hex head");
		const head = car.head;
		const project = setter.role === "train" ? train!.project : car.project;
		if (!isName(project)) throw refusal("sb: car needs a project (a path-safe name)");
		if (setter.role === "train" && car.project !== undefined && car.project !== project) throw refusal(`sb: this train works for project ${project}, not ${String(car.project)}`);
		if (setter.role === "train" && state === "received") throw refusal("sb: only the integrator sets received");

		let rebook: StateEntry | undefined, weight: ReceiptWeight = {}, file: CarFile | undefined, name: string, held: Held | undefined, label: string, before: Held | undefined, unchecked: string | undefined, slipText: string | undefined, joins: Joined | undefined;
		if (setter.role === "main") {
			// The integrator's: the slip arrived as a tower's forward to this session; the car is what that slip says, and the session that sent it to the tower is the coordinator. Nothing of the car comes from the caller.
			const sent = this.receivedSlip(project, head, car.app, setter.session) ?? this.forwardOf(head, setter.session);
			if (!sent) throw refusal(`sb: no forward by a tower carries head ${head.slice(0, 12)} to this session: a car slip reaches the integrator only as a forward from sb or the tower (the code stamps fwd-from).${restartWord(this.kept, this.since, this.d.now())}`);
			const slip = sent.slip;
			if (slip.over) throw refusal(slip.over);
			if (state === "received" && slip.problems?.length) throw refusal(slip.problems.join("; "));
			name = carFileName(slip.app, head);
			held = this.cars.get(project)?.get(name);
			file = held?.file;
			if (file && file.car.head !== head) throw refusal("sb: another car has the same short head");
			label = slip.tickets[0] ?? name;
			const claims: [string, boolean][] = [["app", car.app === undefined || car.app === slip.app], ["tickets", car.tickets === undefined || same(car.tickets, slip.tickets)], ["branch", car.branch === undefined || car.branch === slip.branch], ["coordinator", car.coordinator === undefined || car.coordinator === slip.coordinator]];
			const off = claims.find(([, ok]) => !ok);
			if (off) throw refusal(`sb: car ${label} does not match the forwarded slip: ${off[0]} differs from what the slip the tower forwarded says`);
			// A forward the tower made after the car ended is its coordinator sending the same head again (#14): the car starts a new life, and the state set here is its first. A landed car is not received again in any life (#15); returned, it tells the coordinator so.
			const ended = file ? endOf(file) : undefined;
			// Only a state at receipt starts a life: a car is dropped or landed in the life it was received in.
			if (state === "received" && [...(this.cars.get(project)?.entries() ?? [])].some(([key, h]) => key.startsWith(`${name}${PAST}`) && h.file.states.some(s => s.state === "received" && s.train === fields.train))) throw refusal(`sb: car ${label} rode train ${String(fields.train)} in an earlier life and left it; received names the train it rides now`);
			if (ended && sent.at > Date.parse(ended.at) && (state === "received" || state === "returned")) {
				if (ended.state === "landed" && state === "received") throw refusal(landedWord(label, head, `landed in ${String(ended.version).slice(0, 60)}`));
				// A train reads the life received for its own code (`lifeFor`), so a new life does not ride a train an earlier life of the car left.
				if (state === "received" && file!.states.some(s => s.state === "received" && s.train === fields.train)) throw refusal(`sb: car ${label} rode train ${String(fields.train)} in an earlier life and left it; received names the train it rides now`);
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
			if (receipt) await this.landing.endsReceived(project, file!, receipt, setter, state, fields, head, label);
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
				weight = await receiptWeight(this.d, this.cars.get(project)?.values() ?? [], project, setter.session, slip, look.cwd, checkout);
			}
			if (state === "received" && !file) unchecked = checked && checked.head === head && checked.app === slip.app ? checked.unchecked : (await this.landing.unlanded(project, slip.app, head, label, look)).unchecked;
			// After the last await: the integrator's receipt for a train it opened that is still forming joins the car to it (carjoin.ts); one past forming refuses.
			const code = String(fields.train), record = this.trainOf(project, code);
			if (state === "received") joins = joining(this.d, { project, code }, record, { ticket: label, app: slip.app, head, session: setter.session, label }, [...(this.cars.get(project)?.values() ?? [])].map((h) => h.file).filter((f) => f.states.some((s) => s.state === "received" && s.train === code)), record !== undefined && this.registration.registered(record.session));
			if (!file) (file = emptyCar({ project, app: slip.app, tickets: slip.tickets, branch: slip.branch, head, coordinator: sent.from })), (slipText = sent.blocks?.[head]);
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
			if (receipt.by.session !== record.integrator) throw refusal(`sb: car ${label} was not received by this train's integrator, so this train does not set it`);
			if (receipt.train !== train!.code) {
				const booked = this.trainOf(project, String(receipt.train)), live = booked && await this.landing.trainLive(booked);
				if (live) throw refusal(live);
			}
			if (state === "dropped" && (!isAbsolute(String(fields.evidence)) || !this.d.exists(String(fields.evidence)))) throw refusal(`sb: dropped.evidence ${String(fields.evidence).slice(0, 200)} is not a file that exists (give its absolute path)`);
			if (state === "landed") await this.landing.landed(project, record, head, String(fields.commit), label, file.app);
		}
		let next: CarFile;
		if (state === 'received' && checked?.app === file.app && checked.clash) file = {...file, clash:checked.clash};
		if (rebook) { Object.assign(rebook, fields); next = file; } // keep the receipt's notice and identity, including a delivery in flight
		else try { next = addState(file, { state, fields, by: setter, at: iso(this.d.now()) }); } catch (error) { throw refusal((error as Error).message); }
		Object.assign(next, weight);
		if (joins) joinTrain(this.d, joins.record, head);
		// A new life starts with a notice record of its own, written at once so the journal never shows the new file beside the old life's record.
		const entry = next.states.at(-1)!, kept = held?.slip ?? slipText, stored: Held = { file: next, ...(held?.notice ? { notice: held.notice } : before ? { notice: { v: 1, states: {} } } : {}), ...(kept ? { slip: kept } : {}) };
		this.keep(project, name, stored, before, label);
		let notice: string | undefined;
		try { notice = stateLine(next, entry); } catch { notice = undefined; }
		return { state, ...(state === 'received' && next.clash ? {clash:next.clash} : {}), ...(weight.retained ? { retained: weight.retained } : {}), at: entry.at, file: name, coordinator: next.coordinator, ...(notice ? { notice } : {}), ...(unchecked ? { unchecked } : {}), ...(joins ? { join: joins } : {}) };
	}

	/** The cars a start took back that were received and have not ended, of which the book holds no life now: what carrehydrate.ts takes back or returns (todo #256). */
	heldCars(): Unconfirmed[] { return [...this.unconfirmed.values()].filter((u) => !u.key.includes(PAST) && !u.endedAt && !endOf(u.file) && u.file.states[0]?.state === "received" && !this.viewOf(u.project, u.file.app, u.file.car.head) && this.waiting(u)); }
	private readonly historyOnly = new WeakSet<Unconfirmed>();
	private logSkipped(u: Unconfirmed, why: string): void {
		this.d.log?.("cars-rehydrated", { project: u.project, car: (u.file.car.tickets[0] ?? u.key).slice(0, 40), outcome: "skipped", why });
	}
	/** Train records can rule out a take-back, never authorize one. A legacy receipt remains private resend history. */
	private waiting(u: Unconfirmed, returning = false): boolean {
		const receipt = u.file.states[0]!, code = String(receipt.train), { project } = u, { head } = u.file.car;
		const path = boardPath(this.d.stateDir, project, code), b = readBoard(path), now = this.d.now();
		const board = b.ok && b.board.code === code && b.board.project === project ? b.board : undefined;
		const yard = readYard(yardPath(this.d.stateDir, project));
		const kept = this.d.openOf?.(project, code)?.kept, departed = this.trainOf(project, code)?.heads.includes(head) || (kept && openHeads(kept).includes(head)) || board?.cars.some(c => c.head === head) || (yard.ok && yard.yard.project === project && yard.yard.trains.some(t => t.code === code && t.status === "opened" && t.cars.some(c => c.head === head)));
		const why = board && boardState(board, { now, alive: false, end: readEnd(path).end }) === "ended" ? "train ended" : board?.removed?.some(c => c.head === head) ? "car dropped from train" : !u.slip && !liveForward({ at: Date.parse(receipt.at) }, now) ? "receipt expired" : undefined;
		if (why) {
			this.unconfirmed.delete(`${project}\0${u.key}`);
			this.dirty();
			this.logSkipped(u, why);
			return false;
		}
		if (this.historyOnly.has(u)) return false;
		if (u.slip && !(departed && returning)) return true;
		this.logSkipped(u, u.slip ? "departed car kept as history" : "legacy receipt without slip");
		this.historyOnly.add(u);
		return false;
	}
	/** A car a start took back made this book's life again (carrehydrate.ts): with the forward of its slip when it rides on, and the sender looks at once. False when the car is held no longer (the integrator set it again meanwhile). */
	adopt(u: Unconfirmed, life: { file: CarFile; notice?: NoticeRecord; slip?: string }, forward?: ForwardRecord): boolean {
		if (this.unconfirmed.get(`${u.project}\0${u.key}`) !== u || this.viewOf(u.project, u.file.app, u.file.car.head) || !this.waiting(u, !forward)) return false;
		if (forward) this.forwards = [...this.forwards, forward].slice(-MAX_FORWARDS);
		this.keep(u.project, u.key, life, undefined, u.file.car.tickets[0] ?? u.key);
		return true;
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
		for (const [key, u] of this.unconfirmed) if (u.project === project && u.file.app === next.app && u.file.car.head === next.car.head) this.unconfirmed.delete(key);
		this.writeCar(project, name, stored);
		this.dirty();
		this.d.log?.("cars-set", { project, state: next.states.at(-1)!.state, car: label.slice(0, 40) });
		queueMicrotask(() => { this.d.onChange?.(); for (const fn of this.listeners) fn(); });
	}
	/** The identity this integrator already received in this project. It grants nothing on another head, app, project, or later life. */
	private receivedSlip(project: string, head: string, app: unknown, session: string): (Pick<ForwardRecord, "at" | "from" | "blocks"> & { slip: SlipFacts }) | undefined {
		const cars = this.cars.get(project), found = isName(app) && cars?.get(carFileName(app, head));
		const lives = (found ? [found] : app === undefined ? [...(cars?.values() ?? [])] : []).filter(({ file }) => file.car.head === head && !endOf(file) && file.states[0]?.by.session === session && file.states[0]?.state === "received");
		if (lives.length > 1) throw refusal("sb: several received cars have that head: give app");
		const file = lives[0]?.file;
		return file && { from: file.coordinator, at: Date.parse(file.states[0]!.at), slip: { ...file.car, app: file.app, coordinator: file.coordinator } };
	}
}

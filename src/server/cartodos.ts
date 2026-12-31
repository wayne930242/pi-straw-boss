import { createHash } from "node:crypto";
import { type CarFile, type CarState, type CarTodo, endOf, type NoticeRecord, noticeStatus, type StateEntry } from "../train/cars.ts";
import { isCode, shortCode } from "../train/spec.ts";
import type { CarBook, ForwardRecord } from "./carbook.ts";
import { cameBack, flying, headLanded, inPlace, LOST, sentAt, type Slip, slipOf, slipsOf, uidOf } from "./carplace.ts";
import { iso } from "./phrase.ts";
import { landedLine, type LinkEnd } from "./linkends.ts";

// The sender's todo follows its car (docs/specs/2026-12-23-car-settle.md): from the receipt it is handed over, a return opens it again, a landing settles it, and what the sender still does comes back as a new todo. The car book says what is due
// (`carMoves`, pure); the session that holds the todo writes it in its own ledger, because no other process writes a session's file, and says so (`cars-moved`). It asks with the `cars-rows` it sends every 15 s anyway, so a restart or a lost
// answer only means that the same move is offered again: every move is safe to repeat, and is kept beside the car's notices once it is done.

/** One life of a car as the moves are read from it, with the key it has in the book. */
export interface TodoLife { project: string; key: string; file: CarFile; notice?: NoticeRecord }
export type MoveEvent = "todo:hand-over" | "todo:reopen" | "todo:settle" | "todo:follow-up";
/** One write a session asks its ledger for. `item` is the todo's uid; without one, `find` says how the session tells which todo went with the car, or which `train` todo departed. `own`: the session sent the car itself, so a list without the todo has lost it. */
export interface Move { id: string; event: MoveEvent; item?: string; find?: { link: string; tickets: string[] } | { project: string; train: string }; own?: true; /** The sender was told of this state already, so sb says what it moved. */ late?: true; fields: Record<string, unknown> }
type Step = CarState | "then";
/** A train that was opened: its integrator's `train` todo ends there, since the train's session holds the train from then on. `at` is when its present session was opened. */
export interface Departure { project: string; code: string; session: string; integrator: string; at: string }
const departed = (t: Departure): Move => ({ id: createHash("sha256").update(JSON.stringify([t.project, t.code, t.session])).digest("hex").slice(0, 24), event: "todo:hand-over", find: { project: t.project, train: t.code }, fields: { to: `train:${t.code}`, receipt: `opened as session ${t.session}`, line: `train ${shortCode(t.code)}, session ${t.session.slice(0, 8)}`, at: t.at } });
/** A car a todo went with and goes with no more, which a move ends too: it came back after a later slip took its place, or it carries another todo (`was`, by its time). */
interface Over { life: TodoLife; at: string; was?: string }
interface Due { move: Move; holder: string; step: Step; lives: TodoLife[]; over?: Over[] }

/** How long a notice waits for the todo to move first, so that its words can name it. */
export const HOLD_MS = 30_000;
/** A session that asked within this time moves its own todos. */
const ASKED_MS = 60_000;
/** After a start the sessions have not asked yet: a notice waits this long for the first ask. */
const FIRST_ASK_MS = 30_000;
const KNOWN_MS = 15_000;

export const carLinkOf = (file: CarFile) => `car:${file.car.head}`;
const recordOf = (life: TodoLife): CarTodo => life.notice?.todo ?? { done: {} };
const holderOf = (life: TodoLife) => recordOf(life).holder ?? life.file.coordinator;
const received = (life: TodoLife) => life.file.states.find((s) => s.state === "received");
const time = (at: string) => Date.parse(at);
const trainOf = (file: CarFile, entry?: StateEntry) => { const code = entry?.carrier ?? file.states.find((s) => s.state === "received")?.train; return isCode(code) ? shortCode(code) : "?"; };
const nameOf = (file: CarFile) => `car ${file.car.tickets[0] ?? "?"} (${file.car.head.slice(0, 9)})`;

/** The slip that was sent later for the branch of a car that came back. */
const laterOf = (life: TodoLife, slips: readonly Slip[]) => { const mine = slipOf(life); return slips.find((s) => inPlace(s, mine)); };

/** Every move that is due and not done, in the order a todo goes through them. */
export function carMoves(lives: readonly TodoLife[], forwards: readonly ForwardRecord[]): Due[] {
	const out: Due[] = [], groups = new Map<string, TodoLife[]>(), slips = slipsOf(lives, forwards);
	const add = (step: Step, event: MoveEvent, of: TodoLife[], fields: Record<string, unknown>, o: { item?: string; holder?: string; over?: Over[]; /** Those the move is done for, when it names more. */ lives?: TodoLife[] } = {}) => {
		const life = of.at(-1)!, { file } = life, lives = o.lives ?? of, told = step !== "then" && lives.some((l) => noticeStatus(l.notice, step).kind !== "pending");
		const id = createHash("sha256").update(JSON.stringify([event, o.item ?? "", (o.lives ?? []).map((l) => l.key), ...[...of, ...(o.over ?? []).map((x) => x.life)].map((l) => [l.project, l.key, recordOf(l).since, l.file.states.map((s) => s.at)])])).digest("hex").slice(0, 24);
		out.push({ step, lives, ...(o.over?.length ? { over: o.over } : {}), holder: o.holder ?? holderOf(life), move: { id, event, ...(o.item ? { item: o.item } : step === "then" ? {} : { find: { link: carLinkOf(file), tickets: file.car.tickets } }), ...(told ? { late: true as const } : {}), fields } });
	};
	// Several sessions may each have the todo in a list of their own, as when an item went back to the pool while its car was on the way: each that still owes a receipt gets the move, with every link, and answers for its own cars alone.
	const handOver = (of: TodoLife[], item?: string, over: Over[] = []) => {
		const last = of.reduce((a, b) => (time(received(b)!.at) > time(received(a)!.at) ? b : a)), entry = received(last)!, trains = [...new Set(of.map((l) => trainOf(l.file)))], newest = holderOf(last);
		const fields = { to: of.map((l) => carLinkOf(l.file)).join(" "), receipt: `received by ${entry.by.name} (${entry.by.session})`, line: `train ${trains.join(", ")}, ${of.map((l) => nameOf(l.file)).join(", ")}`, at: iso(Math.max(time(entry.at), ...of.map((l) => time(recordOf(l).since ?? entry.at)), ...over.map((x) => time(x.at)))) };
		for (const holder of new Set([...of.filter((l) => !recordOf(l).done.received).map(holderOf), ...(over.length ? [newest] : [])])) add("received", "todo:hand-over", of, fields, { ...(item ? { item } : {}), holder, over: holder === newest ? over : [], lives: of.filter((l) => holderOf(l) === holder) });
	};
	const reopen = (life: TodoLife, end: StateEntry, item?: string) => {
		const link = carLinkOf(life.file), reason = `${end.state}: ${String(end.reason)}`;
		// The ledger refuses to reopen a manually completed row. Its replacement is idempotent by car and train.
		if (life.file.handoff && recordOf(life).done.received?.how === 'closed') {
			add(end.state, 'todo:follow-up', [life], { link: `${link} train:${received(life)!.train}`, subject: `Repair ${nameOf(life.file)}`, lines: [reason, life.file.car.branch] }, { item });
		} else add(end.state, 'todo:reopen', [life], { link, reason, at: end.at }, item ? { item } : {});
	};

	for (const life of lives) {
		const uid = uidOf(life), done = recordOf(life).done, back = cameBack(life), end = endOf(life.file);
		if (uid && uid !== "none") groups.set(uid, [...(groups.get(uid) ?? []), life]);
		else if (!uid && back && !done[back.state]) reopen(life, back);
		else if (!uid && !end && received(life) && !done.received) handOver([life]);
	}
	/** The todos of cars that were received and that a start has not taken back yet (`todoRead`): they still ride. */
	const untaken = new Set(forwards.flatMap((f) => (f.fwd ? [] : f.slips.map((s) => s.todo))));
	const wrong = lives.flatMap((life) => (recordOf(life).was ?? []).map((w) => ({ ...w, over: { life, at: w.at, was: w.at } })));
	for (const { uid } of wrong) if (!groups.has(uid)) groups.set(uid, []);
	for (const [uid, all] of groups) {
		const riding = all.filter((l) => received(l) && !cameBack(l)), returns = all.filter(cameBack), trips = slips.filter((s) => s.todo === uid), replaced = returns.filter((l) => laterOf(l, trips)), backs = returns.filter((l) => !replaced.includes(l)).map((life) => ({ life, back: cameBack(life)! }));
		// One return for each trip of a car, whatever is said of it later, and none for a car whose place a later slip has taken.
		for (const { life, back } of backs) if (!recordOf(life).done[back.state]) reopen(life, back, uid);
		// The todo goes when the last of its cars is in, and after a return only with a car that was sent since. It goes again, without it, when a replaced car it went with came back: that one lands no more, so nothing may wait for it.
		const lastBack = Math.max(-Infinity, ...backs.map(({ back }) => time(back.at))), mine = wrong.filter((w) => w.uid === uid), over: Over[] = [...replaced.filter((l) => recordOf(l).done.received && !recordOf(l).done[cameBack(l)!.state]).map((life) => ({ life, at: cameBack(life)!.at })), ...mine.map((w) => w.over)], waits = trips.some((s) => !s.life);
		if ((over.length || riding.some((l) => !recordOf(l).done.received)) && riding.some((l) => sentAt(l) > lastBack) && !waits) handOver(riding, uid, over);
		else if (!untaken.has(uid)) for (const { over: x, holder } of mine) out.push({ step: "returned", lives: [], over: [x], holder, move: { id: createHash("sha256").update(JSON.stringify(["wrong", uid, x.life.project, x.life.key, x.at])).digest("hex").slice(0, 24), event: "todo:reopen", item: uid, late: true, fields: { link: carLinkOf(x.life.file), reason: `${nameOf(x.life.file)} carries another todo`, at: x.at } } });
		// Once for a head, whatever number of apps it lands in, and not while a slip of the todo has no answer: its car is no link of the todo yet, so nothing would hold what the todo blocks.
		for (const head of new Set(riding.filter((l) => endOf(l.file) && !recordOf(l).done.landed).map((l) => l.file.car.head))) {
			const last = waits ? undefined : headLanded(head, slips, uid), of = riding.filter((l) => l.file.car.head === head);
			if (last) add("landed", "todo:settle", of, { link: carLinkOf(of[0]!.file), line: landedLine(last.end), at: iso(Math.max(last.at, ...of.map((l) => time(recordOf(l).since ?? last.end.at)))) }, { item: uid });
		}
	}
	// A list knows the todo of a landing by its link, so the steps of every app a sender's head lands in come as one, and the train tells them from those of a head that lands once more, however much later.
	const landings = new Map<string, TodoLife[]>();
	for (const life of lives) if (!life.file.handoff && endOf(life.file)?.state === "landed" && !recordOf(life).done.then) { const key = `${life.file.car.head} ${life.file.coordinator}`; landings.set(key, [...(landings.get(key) ?? []), life]); }
	for (const of of landings.values()) {
		const [{ file }] = of as [TodoLife], { head } = file.car, cars = of.sort((a, b) => time(endOf(a.file)!.at) - time(endOf(b.file)!.at)).map(landingOf);
		if (!cars.some(owes) || slips.some((s) => s.head === head && s.from === file.coordinator && flying(s))) continue;
		const last = cars.at(-1)!, train = last.end.carrier ?? received(of.at(-1)!)?.train;
		add("then", "todo:follow-up", of, { link: `${carLinkOf(file)}${isCode(train) ? ` train:${train}` : ""}`, ...followUp(cars) }, { holder: file.coordinator });
	}
	return out;
}
/** A car that landed, with what its sender still does. */
interface Landing { file: CarFile; end: StateEntry; rest?: Rest }
const landingOf = (life: TodoLife): Landing => { const rest = left(life); return { file: life.file, end: endOf(life.file)!, ...(rest ? { rest } : {}) }; };
const owes = ({ file, rest }: Landing) => !file.handoff && Boolean(file.then?.length || rest);
/** Whether a car landed whose sender's steps are no todo and no pool item yet. */
export const stillOwes = (life: TodoLife): boolean => endOf(life.file)?.state === "landed" && !recordOf(life).done.then && owes(landingOf(life));
/**
 * The todo of a car whose slip was written before a slip had `then:` and `todo:` (0.186.0 and older): nobody was asked what comes after the landing, and only the todo's own text says it. `Rest`, `left`, `restName` and `CarTodo.text` go after 0.188.0:
 * by then no server that wrote such a slip, or dropped the lines after a rollback, still has a car that rides.
 */
interface Rest { id: number; text?: string }
const left = (life: TodoLife): Rest | undefined => {
	const { done: { received: over }, text, since } = recordOf(life);
	return life.file.then || life.file.todo || since || over?.id === undefined ? undefined : { id: over.id, ...(text ? { text } : {}) };
};
const restName = ({ id, text }: Rest) => (text ? `what is left of «${text.split("\n")[0]!.slice(0, 120)}»` : `what todo #${id} still names`);
export interface Steps { subject: string; lines: string[]; /** The links by which a list knows the todo of these steps, once a session was asked to make it. */ link?: string }
/** What the sender still does after its cars landed, as a new todo; `rest`: the todo whose text alone says it, given whole, since who reads this may not have that todo's list. */
export function followUp(cars: readonly Landing[]): Steps {
	const all = cars.filter(owes), { file, rest } = all[0]!;
	const lines = all.flatMap((c) => [`${c.file.app} ${landedLine(c.end)}, train ${trainOf(c.file, c.end)}`, ...(!c.rest ? c.file.then! : ["The slip of this car did not say what comes after the landing.", c.rest.text ? `Its todo said this. Do what is left of it, or complete this one if that is nothing:\n${c.rest.text}` : `Do ${restName(c.rest)}, or complete this one if that is nothing.`].join(" ").split("\n"))]);
	return { subject: `After ${file.car.tickets[0] ?? file.car.branch} landed: ${rest ? restName(rest) : file.then![0]}`.slice(0, 200), lines };
}

/** What a session says of one move it made. `text`: the todo's own words, when the session had to find it. `none`: no todo of its list went with the car. `moved`: the todo is with that session now. `final`: the ledger's word that nothing is left to do. */
export interface MoveReport { ok?: boolean; id?: number; uid?: string; none?: boolean; moved?: string; final?: string; text?: string }
export const MAX_TODO_TEXT = 4000;
const word = (v: unknown, max = 128) => (typeof v === "string" && /^[\w.:#-]+$/.test(v) ? v.slice(0, max) : undefined);

export interface TodosDeps {
	book: Pick<CarBook, "todoRead" | "updateTodo">;
	now(): number;
	/** The session a coordinator's work went on to; the coordinator itself when none. */
	successor(id: string): string | Promise<string>;
	/** The trains this server knows as opened. */
	departures?(): Iterable<Departure>;
	/** How a train ended, or a car this book holds no more, once it has (linkends.ts). */
	over?(link: string): Promise<LinkEnd | undefined>;
	/** What became of the pool item of a todo that came back, when the session that is told of it does not hold it (pool/stray.ts). */
	stray?(uid: string, session: string, copy: boolean): string | undefined;
	/** A move was made: the notices look again. */
	kick?(): void;
	log?(event: string, facts: Record<string, string | number | boolean>): void;
}
/** What went with a car: its todo; nothing, as the sender said (`none`); nothing that sb knows of, though a todo of the sender may still be open for it (`lost`); or not asked yet. */
function cargo(life: TodoLife | undefined): "todo" | "none" | "lost" | undefined {
	const uid = life && uidOf(life), how = life && recordOf(life).done.received?.how;
	if (!life || (uid !== "none" && how === undefined)) return undefined;
	if (uid === "none") return life.file.todo === "none" || recordOf(life).since ? "none" : "lost";
	return LOST.includes(how!) ? "lost" : "todo";
}
const RECEIVED: Record<"todo" | "none" | "lost" | "asked", string> = {
	todo: "sb hands its todo over to the train once each of its cars is received; a return opens it again. If nothing else is left, call boss_wrap.",
	none: "No todo went with it, as its slip says.",
	lost: "sb found no todo of yours that is this car's: send the slip again with todo: #<n> to hand one over, or keep it open until the landing, which you are told of.",
	asked: "If one open todo of yours waits on this car, sb hands it over to the train; otherwise keep the one it finishes open, or send the slip again with todo: #<n>.",
};
const NO_TODO = "No todo went with the car: complete the one it lands, if one is still open.";
const carOf = ({ app, head }: Slip) => `${app}, head ${head.slice(0, 12)}`;
/** What the sender of a car that came back does when a later slip took the car's place; `own`: the reader sent that slip too. */
export const replacedWord = (by: Slip, own: boolean) => `${own ? `Your later slip for this branch (${carOf(by)})` : `A later slip for this branch (${carOf(by)}), which session ${by.from} sent,`} takes its place: there is nothing to rework.${by.held ? ` The sb server has started since that slip: ${own ? "send it again" : "that session has to send it again"}.` : ""}`;
/** How a notice goes to a session that moves its own todos: not yet (`waived`: and no gate waits for it), not at all, as a note for its next turn, or as a wake; with what follows the notice's own line. */
export type Voice = { wait: true; waived?: true } | { quiet: true } | { note: boolean; next: string };

export class CarTodos {
	private readonly d: TodosDeps;
	private readonly since: number;
	private readonly asked = new Map<string, number>();
	private readonly heirs = new Map<string, { at: number; id: string }>();
	/** The departures whose todo is done. Not kept over a restart: a move made twice writes nothing. */
	private readonly gone = new Set<string>();
	constructor(deps: TodosDeps) { this.d = deps; this.since = deps.now(); }

	private due(): Due[] { const { lives, forwards } = this.d.book.todoRead(); return carMoves(lives, forwards); }
	private async heir(id: string): Promise<string> {
		const now = this.d.now(), known = this.heirs.get(id);
		if (known && now - known.at < KNOWN_MS) return known.id;
		const next = await this.d.successor(id);
		this.heirs.set(id, { at: now, id: next });
		return next;
	}
	/** Whether this session moves its own todos: it asked for its moves a moment ago. */
	settles(session: string): boolean { return this.d.now() - (this.asked.get(session) ?? -Infinity) < ASKED_MS; }
	/** Whether it is too early after a start to say that a session does not. */
	early(): boolean { return this.d.now() - this.since < FIRST_ASK_MS; }

	private departures(): { move: Move; train: Departure }[] { return [...(this.d.departures?.() ?? [])].filter((t) => isCode(t.code)).map((train) => ({ train, move: departed(train) })).filter(({ move }) => !this.gone.has(move.id)); }
	/** Whether this session, or the one that took over from it, moves its own todos now; just after a start nobody has had the time to ask. */
	private present(holder: string): boolean { return this.early() || this.settles(holder) || this.settles(this.heirs.get(holder)?.id ?? ""); }

	/** A session asks for its moves, so it makes them itself: also while those of its question before are still being worked out (carops.ts). */
	heard(session: string): void {
		const now = this.d.now();
		this.asked.set(session, now);
		for (const [id, at] of this.asked) if (now - at > ASKED_MS) this.asked.delete(id);
	}
	/** The moves of one session, and which of the cars and trains its todos wait on have landed. `links` are those of its todos. */
	async ask(session: string, links: unknown): Promise<{ moves: Move[]; landed: ({ link: string } & LinkEnd)[] }> {
		this.heard(session);
		await this.correct();
		const moves: Move[] = [];
		for (const { holder, move } of this.due()) if (holder === session || (await this.heir(holder)) === session) moves.push(holder === session ? { ...move, own: true } : move);
		for (const { move, train } of this.departures()) if (train.integrator === session || (await this.heir(train.integrator)) === session) moves.push(train.integrator === session ? { ...move, own: true } : move);
		const wanted = (Array.isArray(links) ? links : []).filter((l): l is string => typeof l === "string" && /^(?:car:[a-f\d]{7,40}|train:\d{4}-\d\d-\d\d-[a-z]{1,2})$/.test(l)).slice(0, 200);
		const { lives, forwards } = this.d.book.todoRead(), slips = slipsOf(lives, forwards);
		const landed: ({ link: string } & LinkEnd)[] = [];
		for (const link of wanted) {
			const [head, ...more] = link.startsWith("car:") ? new Set(lives.map((l) => l.file.car.head).filter((h) => h.startsWith(link.slice(4)))) : [], last = head && !more.length ? headLanded(head, slips) : undefined;
			if (last) landed.push({ link, line: landedLine(last.end), at: iso(last.at) });
			else if (!head) { const end = await this.d.over?.(link); if (end) landed.push({ link, ...end }); }
		}
		return { moves, landed };
	}
	/** A slip sent again for a car that rides or landed changes nothing of the car, but its `todo:` says which todo the car carries: the one it went with until then is given back. Only the sender's word counts, or that of a session its work went on to. Done as soon as the slip is in: who holds the list, or whether the server still knows the slip, can change before the next look. */
	async correct(): Promise<void> {
		const { lives, forwards } = this.d.book.todoRead();
		for (const life of lives) {
			const { app, car, coordinator } = life.file, named = forwards.flatMap((f) => f.slips.flatMap((s) => (s.app === app && s.head === car.head && s.todo ? [{ from: f.from, at: f.at, todo: s.todo }] : []))).sort((a, b) => a.at - b.at).at(-1);
			if (!named || !received(life) || cameBack(life) || named.at <= sentAt(life) || named.todo === uidOf(life)) continue;
			const holder = holderOf(life);
			if (named.from !== holder && named.from !== coordinator && (await this.heir(named.from)) !== (await this.heir(holder))) continue;
			const at = iso(this.d.now()), uid = uidOf(life);
			this.change([life], (r) => {
				const was = [...(r.was ?? []).filter((w) => w.uid !== named.todo), ...(uid && uid !== "none" ? [{ uid, at, holder }] : [])];
				Object.assign(r, { uid: named.todo, holder: named.from, since: at, done: r.done.then ? { then: r.done.then } : {} });
				if (was.length) r.was = was; else delete r.was;
			});
			this.d.log?.("cars-todo", { session: named.from.slice(0, 8), event: "corrected", how: named.todo });
		}
	}
	/**
	 * What came of one move. It takes a session's word without its secret, like the read it answers: the word can only end the offer of a move of a car this session (or the one it took over from) sent, and no notice of a return rests on it.
	 */
	async moved(session: string, id: unknown, said: MoveReport): Promise<boolean> {
		const left = this.departures().find((x) => x.move.id === id);
		if (left && (left.train.integrator === session || (await this.heir(left.train.integrator)) === session)) { this.gone.add(left.move.id); return true; }
		const due = this.due().find((x) => x.move.id === id);
		if (!due || (due.holder !== session && (await this.heir(due.holder)) !== session)) return false;
		const to = word(said.moved), uid = word(said.uid);
		// Another session's list has it now, and is asked there. A todo in the pool has no list.
		if (to && to !== "pool" && to !== due.holder) {
			this.change(due.lives, (r) => { r.holder = to; });
			if (!due.lives.length) for (const x of due.over ?? []) this.change([x.life], (r) => { for (const w of r.was ?? []) if (w.at === x.was) w.holder = to; });
		}
		else {
			const at = iso(this.d.now()), how = said.none ? "none" : said.ok ? "moved" : (word(said.final, 40) ?? to ?? "ended");
			this.change(due.lives, (r) => {
				if (due.move.find) r.uid = said.none || !uid ? "none" : uid;
				else if (due.step === "received" && due.move.item) r.uid = due.move.item; // here a server of 0.186.0 keeps it, in the car's own fields it does not
				if (due.move.find && typeof said.text === "string" && said.text.trim()) r.text = said.text.trim().slice(0, MAX_TODO_TEXT);
				r.done[due.step] = { at, how, ...(Number.isSafeInteger(said.id) ? { id: said.id! } : {}) };
			});
			for (const x of due.over ?? []) this.change([x.life], (r) => {
				if (!x.was) r.done[cameBack(x.life)!.state] = { at, how };
				else if (r.was) (r.was = r.was.filter((w) => w.at !== x.was)).length || delete r.was;
			});
		}
		this.d.log?.("cars-todo", { session: session.slice(0, 8), event: due.move.event, how: to ? `moved to ${to.slice(0, 8)}` : said.none ? "none" : said.ok ? "done" : String(said.final ?? "ended").slice(0, 40) });
		this.d.kick?.();
		return true;
	}
	private change(lives: readonly TodoLife[], fn: (r: CarTodo) => void): void { for (const l of lives) this.d.book.updateTodo(l.project, l.key, l.file.states.at(-1)!, fn); }

	/** Nobody holds a list any more (its session wrapped): what is due of this life is over; the steps after a landing only with the landing itself. `steps`: they alone are elsewhere now, and a sender that comes back still moves its todo. */
	close(entry: StateEntry, how: string, steps = false): void {
		for (const due of this.due()) if ((due.step === "then" ? entry.state === "landed" : !steps) && due.lives.some((l) => l.file.states.includes(entry))) this.change(due.lives, (r) => { r.done[due.step] = { at: iso(this.d.now()), how }; });
		const life = this.landed(entry);
		if (life && stillOwes(life)) this.change([life], (r) => { r.done.then = { at: iso(this.d.now()), how }; });
	}
	private landed(entry: StateEntry): TodoLife | undefined { return entry.state === "landed" ? this.d.book.todoRead().lives.find((l) => l.file.states.includes(entry)) : undefined; }
	/** The later slip that took the place of a car that came back. */
	replaced(entry: StateEntry): Slip | undefined {
		const { lives, forwards } = this.d.book.todoRead(), life = lives.find((l) => cameBack(l) === entry);
		return life && laterOf(life, slipsOf(lives, forwards));
	}
	private dueSteps(entry: StateEntry): Due | undefined { return this.due().find((x) => x.step === "then" && x.lives.some((l) => l.file.states.includes(entry))); }
	/** The steps after this landing that still have to become a todo: with those of the head's other apps when it is the last, else its own, for a sender that is not there to wait for the rest. */
	steps(entry: StateEntry): Steps | undefined {
		const due = this.dueSteps(entry), life = this.landed(entry), own = life && stillOwes(life) ? landingOf(life) : undefined;
		return due ? (due.move.fields as unknown as Steps) : own && followUp([own]);
	}
	/** What is still due of a train's departure, in words (trainsettled.ts). */
	openTrain(project: string, code: string): string[] { return this.departures().some(({ train }) => train.project === project && train.code === code && this.present(train.integrator)) ? ["its departure todo has not moved"] : []; }
	/** What is still due of a car's life and can be done now, in words (trainsettled.ts). The move of a session that is away, or cannot make it, waits in the book and holds nobody up. */
	open(file: CarFile): string[] {
		const same = (f: CarFile) => f.app === file.app && f.car.head === file.car.head && f.states[0]?.at === file.states[0]?.at;
		return this.due().filter((x) => this.present(x.holder) && x.lives.some((l) => same(l.file))).map((x) => (x.step === "then" ? "its steps after the landing are no todo yet" : `its todo has not moved (${x.step})`));
	}
	/** How a state is told to `session`, which moves its own todos (the table of docs/specs/2026-12-23-car-settle.md): the sender, or the one its work went on to. */
	voice(entry: StateEntry, session: string): Voice {
		const { lives, forwards } = this.d.book.todoRead(), life = lives.find((l) => l.file.states.includes(entry)), record: CarTodo = life ? recordOf(life) : { done: {} }, went = cargo(life), steps = this.dueSteps(entry);
		const step: Step = entry.state === "landed" && (steps || record.done.then || (life && owes(landingOf(life)))) ? "then" : entry.state, quiet = went === "todo" || went === "none";
		if (life?.file.handoff && entry.state === 'landed') return quiet ? { quiet: true } : { note: false, next: NO_TODO };
		if (life?.file.handoff && entry.state === 'received') return { note: true, next: 'The duty owns acceptance. Continue ready work; sb wraps a finished sender.' };
		if (entry.state === "landed" && step !== "then" && quiet) return { quiet: true };
		// The train's departure waits for this word, and nobody has to act on it: it is said at once, ahead of the todo.
		if (entry.state === "received") return { note: true, next: RECEIVED[went ?? (life && uidOf(life) ? "todo" : "asked")] };
		// The steps of a head come once, after its last landing: until then this notice is what remembers them for a sender that leaves meanwhile. Its train does not wait for that.
		if (step === "then" && !steps && !record.done.then) return { wait: true, waived: true };
		const hold = this.d.now() - Math.max(time(entry.at), this.since) < HOLD_MS;
		if (hold && this.due().some((x) => (x.step === step || (entry.state === "landed" && x.step === "received")) && x.lives.some((l) => l.file.states.includes(entry)))) return { wait: true };
		const by = this.replaced(entry), id = record.done[step]?.id, todo = id === undefined ? undefined : `todo #${id}`;
		const uid = life && entry.state !== "landed" && !by ? uidOf(life) : undefined, stray = uid && this.d.stray?.(uid, session, id !== undefined);
		/** Whether the reader sent the slip, itself or as the session it took over from. */
		const own = (s: Slip) => s.from === session || s.from === life?.file.coordinator || this.heirs.get(s.from)?.id === session;
		switch (entry.state) {
			case "returned": case "dropped": return by ? { note: !todo && !(by.held && own(by)), next: `${replacedWord(by, own(by))}${todo ? ` ${cap(todo)} is open again, since that slip does not carry it: ${own(by) ? `send the slip again with todo: #${id}, or ` : ""}complete the todo if nothing is left of it.` : ""}` } : { note: false, next: stray ? `${todo ? `${cap(todo)} is open again, but ${stray}` : cap(stray)}.` : `Rework the car, then send a new car slip.${todo ? ` ${cap(todo)} is open again.` : ""}` };
			case "landed": {
				if (step !== "then") {
					// Its todo is still the sender's, for a car that nobody has received: the landing of this one completes nothing.
					const uid = life && uidOf(life), other = went === undefined && uid ? slipsOf(lives, forwards).find((s) => s.todo === uid && !s.life) : undefined;
					return other ? { note: !(other.held && own(other)), next: `Its todo stays open until ${own(other) ? `your car (${carOf(other)})` : `the car of session ${other.from} (${carOf(other)})`} is received too${other.held ? `: the sb server has started since that slip, so ${own(other) ? "send it again" : "that session has to send it again"}` : ""}.` } : { note: false, next: NO_TODO };
				}
				const last = lives.filter((l) => l.file.car.head === life!.file.car.head && l.file.coordinator === life!.file.coordinator && endOf(l.file)?.state === "landed").sort((a, b) => time(endOf(a.file)!.at) - time(endOf(b.file)!.at)).at(-1);
				if (last !== life && quiet) return { quiet: true };
				const still = steps?.lives.map(landingOf).filter(owes).map((c) => (c.rest ? restName(c.rest) : c.file.then!.join("; "))).join("; ");
				const next = [todo ? `What you still do is ${todo}.` : still && `You still do: ${still}`, went === "lost" && NO_TODO].filter(Boolean).join(still && !todo ? ". " : " ");
				return next ? { note: false, next } : { quiet: true };
			}
		}
	}
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

import { carFileName, type CarFile, endOf, isCarTodo, type NoticeRecord, plainCar, type RestartEntry, validateCarFile, validateNoticeRecord, wholeCar } from "../train/cars.ts";
import { isCode, isName, isObject, MAX_CAR_TICKETS, MAX_TICKET_CHARS, SHA_RE } from "../train/spec.ts";
import type { ForwardRecord } from "./carbook.ts";
import type { SavedBook, SavedForward, SavedLife, SavedSlip } from "./carstore.ts";
import { iso } from "./phrase.ts";

// A restart restores no car authority: only carrehydrate.ts can readmit a checked receipt. An explicitly tracked terminal notice resumes independently of that check.
//   - The public history stays unconfirmed and cuts dropped and landed. A private delivery copy keeps the original words and attempts for the sender only.
//   - A saved forward comes back as slips held (one slip to one integrator each, at most `MAX_HELD_ROWS`), never as a forward: the book holds no forward the tower did not make in this server's life.
//   - The cars held (received and not ended) and the slips held (forwarded to an integrator that set no state of them) are the resend list (`restartEntries`). Only a session a line names reads it, in the `restart` section of `cars-read`: the
//     coordinator, which for a slip is the forward's sender (the stamp's fwd-from), never the slip's own field, the integrator, and the project's live integrator who took over from him. The coordinator's resend and the tower's forward set everything again.
//   - Train opens are not kept here: a train is the book's again only when the tower opens it again (a repeated open, or the opener's take-back of the live train on the same manifest). `landed` is checked only against a remote read before the train existed (F006):
//     the one an open in this server's life read, or, for a train `train end` ended, the one its open's row in the tower's opener ledger keeps (trainrestart-F002), never what the checkout names after the open.
// Only live records are saved: a forward for the 24 hours it counts, a received car until it ends, ended cars for three days and other history for a week at most. The newest that fit under the byte cap of the copy are kept (F005).

/** How long a forward counts (carbook.ts), and how many are kept. */
export const FORWARD_KEEP_MS = 24 * 3600_000, MAX_FORWARDS = 512;
/** A car that ended is kept this long after its end, one that has not this long after its last state; a train this long after its open unless a kept car rode it. */
export const ENDED_KEEP_MS = 3 * 24 * 3600_000, LIVE_KEEP_MS = 7 * 24 * 3600_000, TRAIN_KEEP_MS = 3 * 24 * 3600_000;
/** The most slips held a start keeps of a copy (a forward expands to its slips times its recipients; the rest is counted), and the most lines one read of the resend list carries. */
export const MAX_HELD_ROWS = 1024, MAX_RESTART_READ = 200;
/** How long after a start its resend list can be read (F013): as long as a forward counts. A line goes sooner when its own forward or car ages out. */
export const RESTART_KEEP_MS = FORWARD_KEEP_MS;
/** How far after the load a saved moment may be, for a clock set back since: a later one would keep a record past its age. */
const SKEW_MS = 10 * 60_000;
/** What the envelope of the copy (its version, seal and folding) may add to the records. */
const ENVELOPE = 4096;
const FWD_RE = /^[0-9a-f]{16}$/, SESSION_RE = /^[A-Za-z0-9_.:@-]{1,128}$/, PAST_RE = /^#[1-9][0-9]{0,5}$/;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const quoted = (v: unknown) => `«${String(v).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 40)}»`;

/** The longest slip block a car keeps (the forward's own words, for the check of a car taken back after a restart, carrehydrate.ts). */
export const MAX_SLIP_CHARS = 8 * 1024;
/** One life of the book, as the book holds it; `slip` is the block of the forward it was received from. */
export interface Life { project: string; key: string; file: CarFile; notice?: NoticeRecord; slip?: string }
/**
 * A saved life a start took back: history only, until carrehydrate.ts takes a received car back or returns it (todo #256). `endedAt` is when its saved states ended, kept for its age when the end itself is not taken back. `told` is the saved
 * notice record with its deliveries, kept only for a car that had not ended, so a car taken back is not told its received notice again; `slip` the slip block it was received from.
 */
export interface Unconfirmed { project: string; key: string; file: CarFile; notice?: NoticeRecord; endedAt?: string; told?: NoticeRecord; slip?: string; delivery?: { file: CarFile; notice: NoticeRecord } }
/** A car from before a start that comes in again by a new slip, not taken back: what its sender's list made of it, and the lines the new slip leaves out, are still so. Another `todo:` gives the old one back, as for a car that rides. */
export function sameCargo(next: { file: CarFile; notice?: NoticeRecord }, u: Unconfirmed, now: number): void {
	const { file } = next, was = u.told?.todo, uid = was?.uid ?? u.file.todo;
	if (u.endedAt || endOf(u.file)) return;
	const received = file.states.find(s => s.state === "received")?.train;
	const prior = new Set([...(file.priorTrains ?? []), ...(u.file.priorTrains ?? []), u.file.states.find(s => s.state === "received")?.train].filter(isCode));
	if (isCode(received)) prior.delete(received);
	if (prior.size) file.priorTrains = [...prior];
	else delete file.priorTrains;
	// The same ride: a head sent again for it is no later one than the heads sent since.
	const sent = u.file.sent ?? u.file.states[0]?.at;
	if (sent && file.sent && Date.parse(sent) < Date.parse(file.sent)) file.sent = sent;
	if (next.notice?.todo) return;
	if (!file.then && u.file.then) file.then = u.file.then;
	if (!file.handoff && u.file.handoff) file.handoff = u.file.handoff;
	if (!uid) return;
	const at = iso(now), holder = was?.holder ?? u.file.coordinator, same = !file.todo || file.todo === uid;
	next.notice = { ...(next.notice ?? { v: 1, states: {} }), todo: same ? { ...(was ?? { done: {} }), uid } : { uid: file.todo!, holder: file.coordinator, since: at, was: [...(was?.was ?? []).filter((w) => w.uid !== file.todo), ...(uid === "none" ? [] : [{ uid, at, holder }])], done: {} } };
}
export interface Dropped { what: string; why: string }
/** What a start takes back: the cars as history, the slips held (one slip to one integrator each), how many slips held were left out over the cap, and what did not parse. */
export interface Restored { lives: Unconfirmed[]; held: SavedForward[]; omitted: number; dropped: Dropped[] }

const ageOf = (at: string | number, now: number) => now - (typeof at === "number" ? at : Date.parse(at));
/** An unended receipt stays in the live book even if its slip was too long to save. Restart eligibility is checked separately. */
export function liveLife({ file, endedAt }: { file: CarFile; slip?: string; endedAt?: string }, now: number): boolean {
	const ended = endedAt ?? endOf(file)?.at, last = file.states.at(-1)?.at;
	if (!ended && file.states[0]?.state === "received") return true;
	if (ended) return ageOf(ended, now) < ENDED_KEEP_MS;
	return last !== undefined && ageOf(last, now) < LIVE_KEEP_MS;
}
type Aged = { file: CarFile; endedAt?: string; notice?: NoticeRecord; delivery?: { file: CarFile; notice?: NoticeRecord } };
/** Open handoffs and unaccepted landings still have an owner after the ordinary history expires. */
function outstanding(life: Aged) {
	const { file, notice } = life.delivery ?? life;
	if (!file.handoff || life.endedAt && !life.delivery) return false;
	const end = endOf(file);
	if (!end) return true;
	return end.state === 'landed' ? !!file.then?.length && !notice?.todo?.done.placed?.how?.startsWith('direct:') && !notice?.todo?.acceptance?.closed && notice?.todo?.acceptance?.state !== 'accepted' : !notice?.todo?.done.rework;
}
/** A landing stays as long as another life of its head: what follows it comes with the last one (cartodos.ts). */
export const keptLife = (life: Aged, all: readonly Aged[], now: number): boolean => outstanding(life) || liveLife(life, now) || (endOf(life.delivery?.file ?? life.file)?.state === "landed" && all.some((o) => o !== life && o.file.car.head === life.file.car.head && liveLife(o, now)));
/** Pruning must retain the chain from the original receipt, even after a successor took it over. */
export function receiptSessions({ file, endedAt }: { file: CarFile; endedAt?: string }): string[] {
	const first = file.states[0];
	return !endedAt && !endOf(file) && first?.state === "received" ? [file.coordinator, first.by.session] : [file.coordinator];
}
export const liveForward = (f: { at: number }, now: number) => ageOf(f.at, now) < FORWARD_KEEP_MS;
/** A forward of the book (its slips as the server read them, `over` or `problems` when a slip could never be received) or one a start holds. */
type AnyForward = Pick<ForwardRecord, "fwd" | "from" | "to" | "at"> & { slips: readonly (SavedSlip & { over?: string; problems?: string[] })[] };
/** A forward as it is saved: its slips that could be received, with what a resend list names of them. */
const savedForward = (f: AnyForward): SavedForward => ({
	fwd: f.fwd, from: f.from, to: [...f.to], at: f.at,
	slips: f.slips.filter((s) => !s.over && !s.problems?.length).map((s) => ({ app: s.app, tickets: [...s.tickets], head: s.head, branch: s.branch, ...(s.todo ? { todo: s.todo } : {}) })),
});
function savedCars(k: Keep, now: number) {
	const all: readonly Aged[] = [...k.lives, ...k.unconfirmed];
	const cars: SavedLife[] = k.lives.filter(l => keptLife(l, all, now)).map(l => endOf(l.file) ? { ...l, terminalNotice: true } : l);
	const keys = new Set(cars.map(l => `${l.project}\0${l.key}`));
	for (const u of k.unconfirmed) {
		if (!keptLife(u, all, now)) continue;
		// Never resave a cut receipt as open, or promote a legacy end to a delivery on the next restart.
		if (u.endedAt && !u.delivery && !endOf(u.file)) continue;
		const { project, slip, delivery } = u, file = delivery?.file ?? u.file, notice = delivery?.notice ?? u.told ?? u.notice;
		let key = u.key;
		// Another life of this head may have started while its old notice was in flight.
		for (let i = 1; keys.has(`${project}\0${key}`); i++) key = `${carFileName(file.app, file.car.head)}#${i}`;
		keys.add(`${project}\0${key}`);
		cars.push({ project, key, file, ...(notice ? { notice } : {}), ...(slip ? { slip } : {}), ...(delivery ? { terminalNotice: true } : {}) });
	}
	return cars.map(life => ({ life: { ...life, ...plainCar(life.file) }, at: life.file.states.at(-1)?.at ?? "" }));
}
const forwardKey = (f: SavedForward) => `${f.fwd}\0${f.from}\0${f.to.join(",")}\0${f.at}\0${f.slips.map((s) => `${s.app} ${s.head}`).join(",")}`;
/** One car at one integrator: a head can be sent for several apps, and each has its own answer. */
export const routeOf = (app: string, head: string, to: string) => `${app}\0${head}\0${to}`;
/** What one record adds to the copy: its JSON inside the copy's sealed string, which folds it once more. */
const sizeOf = (x: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(x))) + 2;

// An ended life suppresses its own forwards whichever integrator got them. A later forward may start a new life after a drop, never after landing.
function finishedSlips() {
	const through = new Map<string, number>(), key = (from: string, app: string, head: string) => `${from}\0${app}\0${head}`;
	return {
		note(file: CarFile, end = endOf(file)) {
			if (end?.state !== "landed" && end?.state !== "dropped") return;
			const k = key(file.coordinator, file.app, file.car.head);
			through.set(k, Math.max(through.get(k) ?? -Infinity, end.state === "landed" ? Infinity : Date.parse(end.at)));
		},
		filter: (f: SavedForward): SavedForward => ({ ...f, slips: f.slips.filter((s) => f.at > (through.get(key(f.from, s.app, s.head)) ?? -Infinity)) }),
	};
}

export interface Keep { forwards: readonly AnyForward[]; lives: readonly Life[]; unconfirmed: readonly Unconfirmed[]; held: readonly SavedForward[] }
/** The saved copy of what the book keeps (see the header), under `maxBytes`: the cars newest first, then the forwards newest first, while they fit. The book's own cars and forwards, and what a start took back and still holds, are kept alike. */
export function savedOf(now: number, k: Keep, maxBytes = Infinity): SavedBook {
	const newest = <T>(list: readonly T[], at: (x: T) => string | number) => [...list].sort((a, b) => ageOf(at(a), now) - ageOf(at(b), now));
	const cars = savedCars(k, now);
	// Do not save a finished car's slip as an orphan when its larger car file cannot fit. Keep other slips of that forward.
	const finished = finishedSlips();
	for (const { file } of k.lives) finished.note(file);
	const loose = [...k.forwards, ...k.held].filter((f) => liveForward(f, now)).map(savedForward).map(finished.filter).filter((f) => f.slips.length);
	let room = maxBytes - ENVELOPE;
	const keptCars = new Set<SavedLife>(), keptForwards = new Map<string, SavedForward>();
	const take = (size: number) => (size <= room ? ((room -= size), true) : false);
	for (const c of newest(cars, (x) => x.at)) if (take(sizeOf(c.life))) keptCars.add(c.life);
	for (const f of newest(loose, (x) => x.at)) if (!keptForwards.has(forwardKey(f)) && keptForwards.size < MAX_FORWARDS * 2 && take(sizeOf(f))) keptForwards.set(forwardKey(f), f);
	return { v: 3, savedAt: new Date(now).toISOString(), forwards: [...keptForwards.values()].sort((a, b) => a.at - b.at), cars: cars.flatMap((c) => (keptCars.has(c.life) ? [c.life] : [])) };
}

/** A saved slip, as a resend list names it (a field it carries beyond these, such as a coordinator, is not read); or why it is not taken. */
function slipFrom(x: unknown): SavedSlip | string {
	if (!isObject(x) || !isName(x.app)) return "a slip of it names no app";
	if (!Array.isArray(x.tickets) || !x.tickets.length || x.tickets.length > MAX_CAR_TICKETS || !x.tickets.every((t) => text(t, MAX_TICKET_CHARS))) return `a slip of it does not name 1 to ${MAX_CAR_TICKETS} tickets`;
	if (typeof x.head !== "string" || !SHA_RE.test(x.head)) return "a slip of it names no 40-hex head";
	return { app: x.app, tickets: [...(x.tickets as string[])], head: x.head, ...(typeof x.branch === "string" && x.branch ? { branch: x.branch } : {}), ...(isCarTodo(x.todo) ? { todo: x.todo } : {}) };
}
/** A saved forward, its fields of the form the tower's code writes; or why it is not taken. */
function forwardFrom(x: unknown, now: number): SavedForward | string {
	if (!isObject(x)) return "it is no forward record";
	if (typeof x.fwd !== "string" || !FWD_RE.test(x.fwd)) return "its event id is not the 16 hex the tower's code stamps";
	if (typeof x.from !== "string" || !SESSION_RE.test(x.from)) return `its sender ${quoted(x.from)} is not a session id`;
	if (!Array.isArray(x.to) || !x.to.length || x.to.length > 20) return "its recipients are not 1 to 20";
	const bad = x.to.find((t) => typeof t !== "string" || !SESSION_RE.test(t));
	if (bad !== undefined) return `its recipient ${quoted(bad)} is not a session id`;
	if (typeof x.at !== "number" || !Number.isFinite(x.at) || x.at > now + SKEW_MS) return "its time is not a moment before the load";
	if (!Array.isArray(x.slips) || !x.slips.length || x.slips.length > 20) return "it does not hold 1 to 20 slips";
	const slips: SavedSlip[] = [];
	for (const s of x.slips) { const got = slipFrom(s); if (typeof got === "string") return got; slips.push(got); }
	return { fwd: x.fwd, from: x.from, to: [...(x.to as string[])], at: x.at, slips };
}

/** A saved life as history: its states cut before a `dropped` or `landed` (F003), its notices pending (F002); or why it is not taken. */
function lifeFrom(x: unknown, now: number): { life: Unconfirmed; end?: ReturnType<typeof endOf>; noticeWrong?: string } | string {
	if (!isObject(x) || !isName(x.project) || typeof x.key !== "string") return "it is no car of the book";
	const whole = wholeCar(x.file, x.later), bad = validateCarFile(whole);
	if (bad.length) return bad.slice(0, 3).join("; ");
	const file = structuredClone(whole) as CarFile, project = x.project;
	if (file.project !== project) return `its project is ${file.project}, not ${project}`;
	if (file.states.some((st) => Date.parse(st.at) > now + SKEW_MS)) return "a state of it is set after the load";
	const name = carFileName(file.app, file.car.head);
	if (x.key !== name && !(x.key.startsWith(name) && PAST_RE.test(x.key.slice(name.length)))) return `its key ${x.key.slice(0, 80)} is not the name of its car file`;
	const end = endOf(file), cut = file.states.findIndex((s) => s.state === "dropped" || s.state === "landed");
	const wrong = x.notice === undefined ? [] : validateNoticeRecord(x.notice), noticeWrong = wrong.length ? wrong.slice(0, 3).join("; ") : undefined;
	let notice: NoticeRecord | undefined;
	if (x.notice !== undefined && !noticeWrong) {
		notice = { v: 1, states: {} };
		for (const [state, record] of Object.entries((x.notice as unknown as NoticeRecord).states)) {
			if (!record || (cut >= 0 && file.states.slice(cut).some((s) => s.state === state))) continue;
			// A delivery or a tower's answer on disk is no fact: the notice is pending, and its attempts stay as history.
			notice.states[state as keyof NoticeRecord["states"]] = { ...(record.id ? { id: record.id } : {}), attempts: record.attempts, ...(record.tower ? { tower: record.tower } : {}) };
		}
	}
	const delivery = x.terminalNotice === true && end && !noticeWrong && SESSION_RE.test(file.coordinator) && SESSION_RE.test(end.by.session) && (end.by.workspace === undefined || text(end.by.workspace, 128))
		? { file: { ...file }, notice: x.notice ? structuredClone(x.notice) as unknown as NoticeRecord : { v: 1 as const, states: {} } } : undefined;
	if (cut >= 0) file.states = file.states.slice(0, cut);
	if (!file.states.length) return "it holds no state before its dropped or landed, which a start does not take back";
	const told = !end && x.notice !== undefined && !noticeWrong ? (structuredClone(x.notice) as unknown as NoticeRecord) : undefined, slip = typeof x.slip === "string" && x.slip.trim() !== "" && x.slip.length <= MAX_SLIP_CHARS ? x.slip : undefined;
	return { end, life: { project, key: x.key, file, ...(delivery ? { delivery } : {}), ...(notice ? { notice } : {}), ...(end ? { endedAt: end.at } : {}), ...(told ? { told } : {}), ...(slip ? { slip } : {}) }, ...(noticeWrong ? { noticeWrong } : {}) };
}

/** What a start takes back of the saved copy (see the header); or why the copy is refused whole. */
export function restoredOf(saved: unknown, now: number): Restored | { refused: string } {
	if (!isObject(saved) || saved.v !== 3 || !Array.isArray(saved.forwards) || !Array.isArray(saved.cars)) return { refused: "its content is not a car book of this version" };
	const dropped: Dropped[] = [], lives: Unconfirmed[] = [], keys = new Set<string>();
	// The cars of each app, head and integrator (the session that set its first state), with the time up to which its slips have their answer: only one sent after a car came back is held.
	const cars = new Map<string, number>(), answered = (route: string, at: number) => at <= (cars.get(route) ?? -Infinity), received = new Map<string, Set<string>>(), finished = finishedSlips();
	// Compare forward times, not receipt times: a slow receipt need not belong to a later forward.
	const carKey = (s: SavedSlip, from: string) => JSON.stringify([from, s.app, s.branch, [...new Set(s.tickets)].sort()]);
	const parsed = saved.cars.map((x) => lifeFrom(x, now)), all = parsed.flatMap((got) => (typeof got === "string" ? [] : [got.life]));
	for (const [i, x] of saved.cars.entries()) {
		const got = parsed[i]!;
		const label = isObject(x) && isObject(x.file) && isObject(x.file.car) ? `car ${quoted((x.file.car.tickets as unknown[] | undefined)?.[0])} (${String(x.project).slice(0, 64)}/${String(x.file.app).slice(0, 64)})` : `car ${i + 1}`;
		if (typeof got === "string") { dropped.push({ what: label, why: got }); continue; }
		const { life, noticeWrong } = got, key = `${life.project}\0${life.key}`;
		if (keys.has(key)) { dropped.push({ what: label, why: "the copy holds it twice" }); continue; }
		keys.add(key);
		if (noticeWrong) dropped.push({ what: `the notice record of ${label}`, why: noticeWrong });
		if (!keptLife(life, all, now)) continue;
		finished.note(life.file, got.end);
		lives.push(life);
		const to = life.file.states[0]!.by.session;
		const route = routeOf(life.file.app, life.file.car.head, to);
		cars.set(route, Math.max(cars.get(route) ?? -Infinity, life.endedAt ? Date.parse(life.endedAt) : Infinity));
		if (!life.endedAt) {
			const groups = received.get(route) ?? new Set<string>();
			groups.add(carKey({ ...life.file.car, app: life.file.app }, life.file.coordinator));
			received.set(route, groups);
		}
	}
	// Find the latest still-actionable forward before applying the row cap. Old copies lack branches: never guess that two of their slips are siblings.
	const forwards: SavedForward[] = [], latest = new Map<string, Map<string, number>>(), newest = new Map<string, number>();
	const held: SavedForward[] = [], seen = new Set<string>();
	let omitted = 0;
	for (const [i, x] of saved.forwards.entries()) {
		const raw = forwardFrom(x, now);
		if (typeof raw === "string") { dropped.push({ what: `forward ${i + 1} (${isObject(x) ? String(x.fwd).slice(0, 16) : "?"})`, why: raw }); continue; }
		const f = finished.filter(raw);
		if (!liveForward(f, now)) continue;
		forwards.push(f);
		for (const slip of f.slips) {
			// The same head sent again corrects its branch and its todo.
			for (const to of f.to) { const route = routeOf(slip.app, slip.head, to); newest.set(route, Math.max(f.at, newest.get(route) ?? -Infinity)); }
			if (!slip.branch) continue;
			const group = carKey(slip, f.from), recipients = latest.get(group) ?? new Map<string, number>();
			for (const to of f.to) {
				const route = routeOf(slip.app, slip.head, to);
				if (answered(route, f.at) && !received.get(route)?.has(group)) continue;
				recipients.set(to, Math.max(f.at, recipients.get(to) ?? -Infinity));
			}
			latest.set(group, recipients);
		}
	}
	for (const f of forwards) {
		for (const slip of f.slips) {
			const recipients = slip.branch ? latest.get(carKey(slip, f.from)) : undefined;
			for (const to of f.to) {
				const key = routeOf(slip.app, slip.head, to);
				if (answered(key, f.at) || seen.has(key) || f.at < newest.get(key)! || f.at < (recipients?.get(to) ?? -Infinity)) continue;
				if (held.length >= MAX_HELD_ROWS) { omitted++; continue; }
				seen.add(key);
				held.push({ fwd: f.fwd, from: f.from, to: [to], at: f.at, slips: [slip] });
			}
		}
	}
	return { lives, held, omitted, dropped };
}

/**
 * The resend list (see the header), oldest first: each car taken back that had not ended, and each slip held, unless it aged out by `now` or `reached` (`routeOf`) shows a forward of this server's life or a car of the book took its place. A car's
 * coordinator is the one its file names (the forward's sender, written when the integrator received it); a slip's is the forward's sender.
 */
export function restartEntries(unconfirmed: Iterable<Unconfirmed>, held: readonly SavedForward[], reached: ReadonlySet<string>, now: number, heldWhy?: (u: Unconfirmed) => string | undefined): RestartEntry[] {
	const out: RestartEntry[] = [];
	for (const u of unconfirmed) {
		const first = u.file.states[0];
		if (!first || u.endedAt || endOf(u.file) || !liveLife(u, now) || reached.has(routeOf(u.file.app, u.file.car.head, first.by.session))) continue;
		const why = heldWhy?.(u);
		out.push({ app: u.file.app, tickets: [...u.file.car.tickets], head: u.file.car.head, coordinator: u.file.coordinator, integrator: first.by.session, at: first.at, state: "received", project: u.project, ...(why ? { held: why } : {}) });
	}
	for (const f of held) {
		const slip = f.slips[0], to = f.to[0];
		if (!slip || !to || !liveForward(f, now) || reached.has(routeOf(slip.app, slip.head, to))) continue;
		out.push({ app: slip.app, tickets: [...slip.tickets], head: slip.head, coordinator: f.from, integrator: to, at: new Date(f.at).toISOString(), state: "forwarded" });
	}
	return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.tickets.join(",").localeCompare(b.tickets.join(",")));
}

/** What the start took back from the saved copy (todo #189): none (`memory`: the book has no store), no copy (`none`), a copy refused whole, or one it made a resend list of. */
export type Kept = { kind: "memory" } | { kind: "none" } | { kind: "refused"; reason: string } | { kind: "restored" };
/**
 * What the refusal of a forward the book does not hold adds while a forward made before the server's start (`since`) would still be kept (todo #154; live, 0.75.0: a slip forwarded 8 minutes before an install restarted the server could be neither
 * received nor returned, and the refusal named no cause). Since todo #189 a start that took back its saved copy keeps a private resend list, which the coordinator reads with `train_car state=restart`, so this says so; else that the start may
 * have lost the forward (it had no copy or refused it). The tower's forward to the server is the fact, so the way back is that forward again. After a forward's keep no earlier forward would count, and nothing is added.
 */
export function restartWord(k: Kept, since: number, now: number): string {
	const way = ": ask the car's coordinator to send its slip to the tower again (call_tower why=shared); the tower forwards it again, and then the state is set.", at = iso(since);
	if (now - since >= FORWARD_KEEP_MS) return "";
	if (k.kind === "memory") return ` The sb server started at ${at} and keeps a tower's forwards in memory only, so a forward made before that is gone with the restart${way}`;
	if (k.kind === "restored") return ` The sb server started at ${at} and holds no forward made before that; the slips it held then are a private resend list their coordinator reads with train_car state=restart (a car of such a slip shows unconfirmed (restart) until then)${way}`;
	return ` The sb server started at ${at} and ${k.kind === "refused" ? `could not restore its saved book (${k.reason})` : "found no saved book of forwards"}, so a forward made before that may be gone${way}`;
}

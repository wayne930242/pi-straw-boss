import { points, type Retained, type Tier } from "./risk.ts";
import { MAX_THEN, MAX_THEN_CHARS, missingSlipFields, parseSlip, slipBlocks, slipLines, ticketBound } from "./accept.ts";
import { UID } from "../todo/fields.ts";
import { isCode, isObject, isName, isoTime, MAX_CAR_TICKETS, MAX_TICKET_CHARS, SHA_RE, shortCode } from "./spec.ts";

// A car's states and notices (docs/specs/2026-11-07-train-workers.md §5.5, D14), as data: which states a car has, the fields each carries, the car file they are appended to, the text of each notice, and when a notice counts as told.
// The train and the integrator only set a state; the sb server sends the intercom, records the broker's answer, and holds the step that depends on it (task 5a builds the tool and the sender). Pure: nothing here sends or writes.

export const CAR_STATES = ["received", "returned", "dropped", "landed"] as const;
export type CarState = (typeof CAR_STATES)[number];
export const TERMINAL_STATES = ["returned", "dropped", "landed"] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];
/** Delays before the retries of a notice the broker did not deliver: 30 s, 2 min, 5 min (§5.5). */
export const RETRY_MS = [30_000, 120_000, 300_000] as const;
const MAX_REASON = 600;

const present = (value: unknown) => value !== undefined;
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= max;
const isTerminal = (state: string): state is TerminalState => (TERMINAL_STATES as readonly string[]).includes(state);

export interface NotDeployed { steps: (number | string)[]; evidence: string }
function stepId(id: unknown): boolean {
	if (typeof id === "number") return Number.isSafeInteger(id) && id > 0;
	if (typeof id !== "string") return false;
	const [code, step, extra] = id.split("#");
	return isCode(code) && extra === undefined && /^[1-9]\d*$/.test(step) && Number.isSafeInteger(Number(step));
}
export function isNotDeployed(value: unknown): value is NotDeployed {
	return isObject(value) && Object.keys(value).every(k => k === "steps" || k === "evidence") && text(value.evidence, 1024)
		&& Array.isArray(value.steps) && value.steps.length > 0 && value.steps.every(stepId) && new Set(value.steps).size === value.steps.length;
}

/** What each state carries, and how each field is read. */
const carrier = { name: "carrier", optional: true, ok: isCode, help: "must be YYYY-MM-DD-<letters>" };
const FIELDS: Record<CarState, { name: string; optional?: boolean; ok: (v: unknown) => boolean; help: string }[]> = {
	received: [
		{ name: "train", ok: isCode, help: "must be YYYY-MM-DD-<letters>" },
		{ name: "departs", ok: (v) => text(v, 300), help: "must be the departure conditions in words, at most 300 characters" },
	],
	returned: [{ name: "reason", ok: (v) => text(v, MAX_REASON), help: `must be 1 to ${MAX_REASON} characters` }],
	dropped: [carrier,
		{ name: "round", ok: (v) => typeof v === "number" && Number.isInteger(v) && v >= 1, help: "must be a whole number from 1" },
		{ name: "reason", ok: (v) => text(v, MAX_REASON), help: `must be 1 to ${MAX_REASON} characters` },
		{ name: "evidence", ok: (v) => text(v, 1024), help: "must be a path of 1 to 1024 characters" },
	],
	landed: [carrier,
		{ name: "notDeployed", optional: true, ok: isNotDeployed, help: "needs unique positive step numbers (train#id for collisions) and an evidence file" },
		{ name: "version", optional: true, ok: (v) => text(v, 128), help: "must be a non-empty string" },
		{ name: "reason", optional: true, ok: (v) => text(v, MAX_REASON), help: `must be 1 to ${MAX_REASON} characters` },
		{ name: "commit", ok: (v) => typeof v === "string" && SHA_RE.test(v), help: "must be 40 hex" },
		// The server's own word (carbook.ts): the targets whose read-back showed this version when the car landed, none for a car with no target.
		{ name: "verified", optional: true, ok: (v) => Array.isArray(v) && v.length <= 64 && v.every(isName), help: "must be a list of target names" },
	],
};

/** What a state is refused for, from the fields given with it. Whether the commit is on the base's remote branch, or the evidence path exists, is the tool's to check (it reads git and the disk). */
export function validateStateFields(state: CarState, fields: Record<string, unknown>): string[] {
	if (!(CAR_STATES as readonly string[]).includes(state)) return [`sb: state "${String(state)}" is not one of ${CAR_STATES.join(", ")}`];
	const spec = FIELDS[state], out: string[] = [];
	if (state === "landed" && present(fields.notDeployed) && !present(fields.reason)) out.push("sb: landed.notDeployed needs a no-release reason");
	if (state === "landed" && present(fields.version) === present(fields.reason)) out.push(present(fields.version) ? "sb: landed takes version or a no-release reason, never both" : "sb: landed needs version");
	for (const { name, optional, ok, help } of spec) {
		if (optional && !present(fields[name])) continue;
		if (!present(fields[name]) || fields[name] === "") out.push(`sb: ${state} needs ${name}`);
		else if (!ok(fields[name])) out.push(`sb: ${state}.${name} ${help}`);
	}
	for (const key of Object.keys(fields)) if (present(fields[key]) && !spec.some((f) => f.name === key)) out.push(`sb: ${state}.${key} is not a field`);
	return out;
}

/** Who set a state: the session's role, name and id, and the Herdr workspace it runs in (where an escalation goes) when the server knew it. */
export interface Setter { role: "train" | "main"; name: string; session: string; workspace?: string }
export type StateEntry = { state: CarState; at: string; by: Setter } & Record<string, unknown>;
import { clashLine, validClash, type Clash } from './clash.ts';
export interface CarFile {
	clash?: Clash;
	effectiveTier?: Tier;
	retained?: Retained;
	/** The train this car's last ride was on, when it is a retake that rides one tier higher for it. */
	bumped?: string;
	/** Earlier receipts of this life, for deployment checks only. */
	priorTrains?: string[];
	v: 1; project: string; app: string;
	car: { tickets: string[]; branch: string; head: string };
	/** The session id the slip named and the tower's forward confirmed: the one every notice goes to. */
	coordinator: string;
	/** The sender's todo this car carries, by its uid; `none` when the slip says that no todo goes with it (docs/specs/2026-12-23-car-settle.md). */
	todo?: string;
	/** Private copy for the duty, or `none` for a new sender with no steps. Absent on legacy receipts. */
	handoff?: string;
	/** What remains after landing, one line each; empty when the slip says none. */
	then?: string[];
	/** When the slip was sent (its forward): a returned todo goes again only with a car sent since. */
	sent?: string;
	/** Its end is the sb server's own, set when a restart could not take the car back: nobody turned the car down, so its integrator may receive it again without a new slip. Only the server writes it. */
	sbReturned?: true;
	states: StateEntry[];
}

/** The state a car's life ended with (`returned`, `dropped` or `landed`), or nothing while it has not ended. */
export const endOf = (file: { states: readonly StateEntry[] }): StateEntry | undefined => file.states.find((s) => isTerminal(s.state));

export function emptyCar(car: { project: string; app: string; tickets: string[]; branch: string; head: string; coordinator: string; todo?: string; then?: readonly string[]; sent?: string }): CarFile {
	return { v: 1, project: car.project, app: car.app, car: { tickets: [...car.tickets], branch: car.branch, head: car.head }, coordinator: car.coordinator, ...(car.todo ? { todo: car.todo } : {}), ...(car.then ? { then: [...car.then] } : {}), ...(car.sent ? { sent: car.sent } : {}), states: [] };
}

/** What sb 0.186.0 does not know of a car file: it refuses a file that has one of these, and so lost the car after a rollback. They are kept beside the file wherever that version reads one (the saved copy, carkeep.ts) and left out of the journal. */
const LATER = ["todo", "then", "handoff", "sent", "bumped", "priorTrains", "sbReturned"] as const;
export type LaterFields = Partial<Pick<CarFile, (typeof LATER)[number]>> & { /** The targets of the landing (`landed.verified`). */ verified?: unknown; notDeployed?: unknown };
/** A car file as 0.186.0 reads it, and what it does not know of it. */
export function plainCar(file: CarFile): { file: CarFile; later?: LaterFields } {
	const { todo, then, handoff, sent, bumped, priorTrains, sbReturned, ...plain } = file, end = endOf(file);
	const verified = end?.verified, notDeployed = end?.notDeployed;
	const later = Object.fromEntries(Object.entries({ todo, then, handoff, sent, bumped, priorTrains, sbReturned, verified, notDeployed }).filter(([, v]) => v !== undefined)) as LaterFields;
	return { file: verified === undefined && notDeployed === undefined ? plain : { ...plain, states: plain.states.map(({ verified: _v, notDeployed: _n, ...s }) => s as StateEntry) }, ...(Object.keys(later).length ? { later } : {}) };
}
/** A car file with what was kept beside it, unchecked: `validateCarFile` reads the whole. */
export function wholeCar(file: unknown, later: unknown): unknown {
	if (!isObject(file) || !isObject(later)) return file;
	const landing = Object.fromEntries(["verified", "notDeployed"].filter(k => later[k] !== undefined).map(k => [k, later[k]]));
	const states = Array.isArray(file.states) ? file.states.map(s => isObject(s) && s.state === "landed" ? { ...s, ...landing } : s) : file.states;
	return { ...file, ...Object.fromEntries(LATER.filter((k) => later[k] !== undefined).map((k) => [k, later[k]])), states };
}

/** `<app>-<first 12 hex of the head>.json`: a car that comes back reworked has a new head and so a new file; one sent again with the same head starts a new life in the same file (the book keeps the earlier life, carbook.ts). */
export function carFileName(app: string, head: string): string {
	if (!isName(app)) throw new Error(`sb: app "${app}" is not a path-safe name`);
	if (!SHA_RE.test(head)) throw new Error(`sb: head "${head}" is not 40 hex`);
	return `${app}-${head.slice(0, 12)}.json`;
}

/** What a slip's `todo:` can say to a reader outside the sender's session: a uid, or none. */
export const isCarTodo = (v: unknown): v is string => typeof v === "string" && (v === "none" || UID.test(v));

const label = (file: { car: { tickets: string[] } }) => file.car.tickets[0] ?? "?";

/** A second terminal state is refused, and `received` only comes first: the word of the refusal, or nothing. */
function sequence(states: readonly { state: string }[], next: string, car: string): string | undefined {
	if (next === "received" && states.some((s) => s.state === "received")) return `sb: car ${car} is already received`;
	const terminal = states.find((s) => isTerminal(s.state));
	return terminal && (isTerminal(next) || next === "received") ? `sb: car ${car} is already ${terminal.state}` : undefined;
}

/** The car file with one more state, or an error in the guard's words; the file given is not changed. */
export function addState(file: CarFile, set: { state: CarState; fields: Record<string, unknown>; by: Setter; at: string }): CarFile {
	const refusals = validateStateFields(set.state, set.fields);
	if (refusals.length) throw new Error(refusals.join("; "));
	if (!isoTime(set.at)) throw new Error("sb: at must be an ISO time with its zone");
	const refusal = sequence(file.states, set.state, label(file));
	if (refusal) throw new Error(refusal);
	return { ...file, states: [...file.states, { state: set.state, at: set.at, by: { ...set.by }, ...set.fields }] };
}

/** What a car file is refused for: its shape, each state's fields, and the order of the states. */
export function validateCarFile(value: unknown): string[] {
	if (!isObject(value)) return ["sb: car file must be an object"];
	const out = Object.keys(value).filter((k) => present(value[k]) && !["v", "project", "app", "car", "coordinator", "states", "retained", "effectiveTier", "clash", ...LATER].includes(k)).map((k) => `sb: car.${k} is not a field`);
	if (value.clash !== undefined && !validClash(value.clash)) out.push('sb: car.clash is not a clash result');
	if (value.effectiveTier !== undefined && (typeof value.effectiveTier !== "string" || !Object.hasOwn(points, value.effectiveTier))) out.push("sb: car.effectiveTier must be light, medium or heavy");
	if (value.retained !== undefined && (!isObject(value.retained) || typeof value.retained.head !== "string" || !SHA_RE.test(value.retained.head) || typeof value.retained.tier !== "string" || !Object.hasOwn(points, value.retained.tier))) out.push("sb: car.retained needs the previous head and tier");
	if (value.bumped !== undefined && !isCode(value.bumped)) out.push("sb: car.bumped must name a train code");
	if (value.priorTrains !== undefined && !(Array.isArray(value.priorTrains) && value.priorTrains.every(isCode))) out.push("sb: car.priorTrains must list train codes");
	if (value.todo !== undefined && !isCarTodo(value.todo)) out.push("sb: car.todo must be a todo's uid or none");
	if (value.then !== undefined && !(Array.isArray(value.then) && value.then.length <= MAX_THEN && value.then.every((s) => text(s, MAX_THEN_CHARS)))) out.push(`sb: car.then must be a list of at most ${MAX_THEN} steps`);
	if (value.handoff !== undefined && !text(value.handoff, 4096)) out.push('sb: car.handoff must name a saved file or none');
	if (value.sent !== undefined && !isoTime(value.sent)) out.push("sb: car.sent must be an ISO time with its zone");
	if (value.sbReturned !== undefined && value.sbReturned !== true) out.push("sb: car.sbReturned must be true");
	if (value.v !== 1) out.push("sb: car.v must be 1");
	for (const key of ["project", "app"]) if (!(typeof value[key] === "string" && isName(value[key]))) out.push(`sb: car.${key} must be a path-safe name`);
	const car = isObject(value.car) ? value.car : undefined;
	if (!car) out.push("sb: car.car must be an object");
	else {
		if (!(Array.isArray(car.tickets) && car.tickets.length > 0 && car.tickets.length <= MAX_CAR_TICKETS && car.tickets.every((t) => text(t, MAX_TICKET_CHARS)))) out.push(`sb: car.car.tickets must be a list of 1 to ${MAX_CAR_TICKETS} tickets`);
		if (!text(car.branch, 255)) out.push("sb: car.car.branch must be a non-empty string");
		if (!SHA_RE.test(String(car.head))) out.push("sb: car.car.head must be 40 hex");
	}
	if (!text(value.coordinator, 128)) out.push("sb: car.coordinator must be a non-empty string");
	if (!Array.isArray(value.states)) return [...out, "sb: car.states must be an array"];
	const name = car && Array.isArray(car.tickets) ? String(car.tickets[0]) : "?", seen: { state: string }[] = [];
	value.states.forEach((entry, i) => {
		const at = `states[${i}]`;
		if (!isObject(entry)) return void out.push(`sb: ${at} must be an object`);
		const { state, at: when, by, ...fields } = entry;
		if (!isoTime(when)) out.push(`sb: ${at}.at must be an ISO time with its zone`);
		if (!isObject(by) || !text(by.name, 128) || !text(by.session, 128)) out.push(`sb: ${at}.by must name the session that set it`);
		else if (by.role !== "train" && by.role !== "main") out.push(`sb: ${at}.by.role must be train or main`);
		const refusals = validateStateFields(state as CarState, fields);
		out.push(...refusals.map((r) => r.replace(/^sb: /, `sb: ${at}: `)));
		if (!refusals.length || (CAR_STATES as readonly string[]).includes(state as string)) {
			const order = sequence(seen, String(state), name);
			if (order) out.push(order.replace(/^sb: /, `sb: ${at}: `));
		}
		seen.push({ state: String(state) });
	});
	return out;
}

export interface NoticeContext { ticket: string; head: string; train?: string; departs?: string; reason?: string; round?: number; evidence?: string; version?: string; commit?: string }

/** The line the coordinator is sent for a state (the table of §5.5). */
export function noticeText(state: CarState, c: NoticeContext): string {
	const need = (field: keyof NoticeContext) => {
		const v = c[field];
		if (v === undefined || v === "") throw new Error(`sb: ${state} needs ${field}`);
		return String(v);
	};
	const head = c.head.slice(0, 12), train = () => shortCode(need("train"));
	switch (state) {
		case "received": return `received: your car ${c.ticket} (${head}) rides train ${train()}; it departs ${need("departs")}`;
		case "returned": return `returned: your car ${c.ticket} (${head}): ${need("reason")}`;
		case "dropped": return `dropped from train ${train()} round ${need("round")}: ${need("reason")}; evidence ${need("evidence")}`;
		case "landed": return c.reason === undefined ? `landed in ${need("version")}, your commit is ${need("commit")}` : `landed without a new release (${need("reason")}), your commit is ${need("commit")}`;
	}
}

/** The line sent for one state entry of a car file: the received state of the same car names the train. Throws as `noticeText` does when a field is missing. */
export function stateLine(file: CarFile, entry: StateEntry): string {
	const received = file.states.find((s) => s.state === "received"), f = entry as Record<string, unknown>, train = f.carrier ?? received?.train ?? f.train;
	const notice = noticeText(entry.state, {
		ticket: file.car.tickets[0] ?? "?", head: file.car.head,
		...(typeof train === "string" ? { train } : {}),
		...(typeof f.departs === "string" ? { departs: f.departs } : {}), ...(typeof f.reason === "string" ? { reason: f.reason } : {}),
		...(typeof f.round === "number" ? { round: f.round } : {}), ...(typeof f.evidence === "string" ? { evidence: f.evidence } : {}),
		...(typeof f.version === "string" ? { version: f.version } : {}), ...(typeof f.commit === "string" ? { commit: f.commit } : {}),
	});
	return [notice, entry.state === 'received' && clashLine(file.clash)].filter(Boolean).join('\n');
}

export const OUTCOMES = ["delivered", "queued", "failed", "not-live", "unknown"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export interface Attempt { at: string; outcome: Outcome; answer?: string }
/** `tower`: the attempts to tell the tower that the coordinator could not be (§5.5, step 5); `escalatedAt` is set when one of them was taken. */
export interface StateNotice { id?: string; attempts: Attempt[]; deliveredAt?: string; escalatedAt?: string; /** Settled for a coordinator that wrapped (landed milestone or rework sent to the tower). */ recordedAt?: string; /** Its sender was away and nobody else had to hear it; a sender that comes back still does. */ waivedAt?: string; tower?: Attempt[] }
/** `<car file>.notice.json`: per state, what the server sent and what the broker answered (the server is its one writer). */
export interface NoticeRecord { v: 1; states: Partial<Record<CarState, StateNotice>>; /** Where the sender's todo stands. */ todo?: CarTodo }
/** What the session that holds the car's todo has made of each state (server/cartodos.ts): the todo it found when the slip named none (`none` when it found none), the session it is with now when it moved, and each move that is done; `releaser`: the project's releaser has the landing, `nobody`: a tower knows that there is none (server/landingword.ts); `left`: the first start that did not take the car back, from which its day counts; `unclaimed`: a tower knows that nobody took the car back after a start (server/carnotices.ts); `heldSender`, `heldIntegrator`: each was told that a start holds the car, `how` ending with the advice it got (server/carrehydrate.ts); `doubt`: why sb leaves a held car to its integrator, which outlives the other head's stay in the book. */
export interface Acceptance { item: string; closed?: true; state: 'waiting' | 'checking' | 'accepted' | 'failed'; since: number; by?: string; late?: true }
export const receiptId = (file: CarFile) => `${file.project}/${file.app}/${file.car.head}@${file.states[0]?.at}`;
export interface CarTodo { acceptance?: Acceptance; uid?: string; holder?: string; /** The todo's own words, when the slip said nothing of it. */ text?: string; /** When the sender named another todo for a car that rode already, and the todos it went with until then, each to be given back. */ since?: string; was?: { uid: string; at: string; holder: string }[]; done: Partial<Record<CarState | "then" | "placed" | "noLead" | "late" | "rework" | "released" | "releaser" | "nobody" | "left" | "unclaimed" | "heldSender" | "heldIntegrator" | "doubt", { at: string; how: string; id?: number }>> }
const MAX_ATTEMPTS = 64, MAX_ANSWER = 600;
function attemptRefusals(value: unknown, path: string): string[] {
	if (!isObject(value)) return [`${path} must be an object`];
	const out: string[] = [];
	if (!isoTime(value.at)) out.push(`${path}.at must be an ISO time with its zone`);
	if (!(OUTCOMES as readonly unknown[]).includes(value.outcome)) out.push(`${path}.outcome must be one of ${OUTCOMES.join(", ")}`);
	if (present(value.answer) && !(typeof value.answer === "string" && value.answer.length <= MAX_ANSWER)) out.push(`${path}.answer must be a string of at most ${MAX_ANSWER} characters`);
	return out;
}
/** What a notice record is refused for, strictly (the file is model-writable: a train could write it): each state a car state, its attempts and tower attempts (at most 64) with an ISO `at`, one of the outcomes and a short string `answer`, and `deliveredAt`/`escalatedAt` ISO times. Fields the readers do not use are not looked at. */
export function validateNoticeRecord(value: unknown): string[] {
	if (!isObject(value)) return ["notice record must be an object"];
	if (value.v !== 1) return ["notice record v must be 1"];
	if (!isObject(value.states)) return ["notice record states must be an object"];
	const out: string[] = [], todo = value.todo;
	const a = isObject(todo) ? todo.acceptance : undefined;
	if (a !== undefined && !(isObject(a) && text(a.item, 128) && typeof a.since === 'number' && Number.isFinite(a.since) && ['waiting', 'checking', 'accepted', 'failed'].includes(String(a.state)) && (a.by === undefined || text(a.by, 128)) && (a.closed === undefined || a.closed === true) && (a.late === undefined || a.late === true))) out.push('invalid landing acceptance');
	if (todo !== undefined && !(isObject(todo) && isObject(todo.done) && (todo.uid === undefined || isCarTodo(todo.uid)) && (todo.holder === undefined || text(todo.holder, 128)) && (todo.text === undefined || typeof todo.text === "string") && (todo.since === undefined || isoTime(todo.since)) && (todo.was === undefined || (Array.isArray(todo.was) && todo.was.every((w) => isObject(w) && isCarTodo(w.uid) && isoTime(w.at) && text(w.holder, 128)))) && Object.values(todo.done).every((d) => isObject(d) && isoTime(d.at)))) out.push("todo must say which todo and what was done of it");
	for (const [state, entry] of Object.entries(value.states)) {
		const path = `states.${state}`;
		if (!(CAR_STATES as readonly string[]).includes(state)) out.push(`${path} is not a car state`);
		if (!isObject(entry)) { out.push(`${path} must be an object`); continue; }
		for (const key of ["attempts", "tower"] as const) {
			const list = entry[key];
			if (key === "tower" && list === undefined) continue;
			if (!Array.isArray(list) || list.length > MAX_ATTEMPTS) out.push(`${path}.${key} must be a list of at most ${MAX_ATTEMPTS} attempts`);
			else list.forEach((attempt, i) => out.push(...attemptRefusals(attempt, `${path}.${key}[${i}]`)));
		}
		for (const key of ["deliveredAt", "escalatedAt", "recordedAt", "waivedAt"] as const) if (present(entry[key]) && !isoTime(entry[key])) out.push(`${path}.${key} must be an ISO time with its zone`);
		if (present(entry.id) && !text(entry.id, 128)) out.push(`${path}.id must be a string of at most 128 characters`);
	}
	return out;
}
export type NoticeStatus = { kind: "pending"; attempts: number; last?: string } | { kind: "delivered" | "escalated" | "recorded"; attempts: number; at: string };

/** A notice settles on socket delivery, tower escalation, or once it is recorded because it needs nobody; queued, failed and unknown attempts are not enough. */
export function noticeStatus(record: NoticeRecord | undefined, state: CarState): NoticeStatus {
	const entry = record?.states[state], attempts = entry?.attempts ?? [];
	if (entry && isoTime(entry.deliveredAt)) return { kind: "delivered", attempts: attempts.length, at: entry.deliveredAt };
	if (entry && isoTime(entry.escalatedAt)) return { kind: "escalated", attempts: attempts.length, at: entry.escalatedAt };
	const settled = entry?.recordedAt ?? entry?.waivedAt;
	if (isoTime(settled)) return { kind: "recorded", attempts: attempts.length, at: settled };
	const last = attempts.at(-1);
	return last ? { kind: "pending", attempts: attempts.length, last: last.answer ?? last.outcome } : { kind: "pending", attempts: 0 };
}

/** The latest time a car file was changed; a file with no state yet is the oldest. */
const latest = (file: CarFile) => file.states.reduce((at, s) => (s.at > at ? s.at : at), "");

/**
 * The `notice` check (§6.3): every named car's terminal state is `state` and its notice is told. Returns what is still missing, in words; an empty list passes.
 * A ticket whose car came back is in several car files (§5.5: a new head, a new file); the one changed last is its current life, and two changed at the same time are refused, not guessed. `app` leaves out another app's car of the same ticket.
 */
export function noticeSatisfied(cars: readonly CarView[], tickets: readonly string[], state: TerminalState | readonly TerminalState[], opts: { app?: string } = {}): string[] {
	const wanted: readonly TerminalState[] = typeof state === "string" ? [state] : state;
	return tickets.flatMap((ticket) => {
		const found = currentCar(cars, ticket, opts.app);
		if (typeof found === "string") return [found];
		if (found.unconfirmed) {
			const notice = found.terminalNotice;
			if (!notice || !wanted.includes(notice.state)) return [unconfirmedWord(ticket)];
			return notice.settled ? [] : [`sb: waits for sb to tell ${found.file.coordinator} that car ${ticket} is ${notice.state} after restart`];
		}
		const terminal = found.file.states.find((s) => isTerminal(s.state));
		if (!terminal) return [`sb: car ${ticket} has no terminal state yet`];
		if (!(wanted as readonly string[]).includes(terminal.state)) return [`sb: car ${ticket} is ${terminal.state}, not ${wanted.join(" or ")}`];
		return toldRefusals(found, ticket, terminal.state as CarState);
	});
}

/** The car file and notice of the ticket's current life, or the refusal in words (none, or two changed at the same moment). */
function currentCar(cars: readonly CarView[], ticket: string, app?: string): CarView | string {
	const all = cars.filter((c) => c.file.car.tickets.includes(ticket) && (app === undefined || c.file.app === app)), files = all.filter((c) => !c.unconfirmed);
	if (files.length === 0) {
		if (!all.length) return `sb: car ${ticket} has no car file`;
		const time = (v: CarView) => v.terminalNotice?.at ?? latest(v.file);
		const newest = all.reduce((a, b) => time(a) > time(b) ? a : b);
		return newest.terminalNotice && !all.some(v => v !== newest && time(v) >= time(newest)) ? newest : unconfirmedWord(ticket);
	}
	const newest = files.reduce((top, c) => (latest(c.file) > latest(top.file) ? c : top));
	const tied = files.filter((c) => latest(c.file) === latest(newest.file));
	if (tied.length > 1) return `sb: car ${ticket} has ${tied.length} car files with the same latest state (heads ${tied.map((c) => c.file.car.head.slice(0, 12)).join(", ")}); one of them must change first`;
	return newest;
}
const toldRefusals = (found: CarView, ticket: string, state: CarState): string[] => {
	const status = noticeStatus(found.notice, state);
	if (status.kind !== "pending") return [];
	const tried = `${status.attempts} attempt${status.attempts === 1 ? "" : "s"}${status.last ? `, last: ${status.last}` : ""}`;
	return [`sb: waits for sb to tell ${found.file.coordinator} that car ${ticket} is ${state} (${tried})`];
};

/** `cars-read` never exposes a restarted car as a live receipt until it passes rehydration. */
export interface CarView {
	file: CarFile;
	notice?: NoticeRecord;
	unconfirmed?: "restart";
	/** Only for a notice check, never a state or a right to set one. */
	terminalNotice?: { state: TerminalState; at: string; settled: boolean };
	/** A rechecked slip, only for the successor who holds this live receipt, or for who may receive again a car sb itself returned. */
	inherited?: Forward;
}
/** The word for a car the server shows only as unconfirmed history: a wait, never a missing or a passing state (todo #189, F004). */
export const unconfirmedWord = (ticket: string) => `sb: car ${ticket} is unconfirmed (restart): the sb server restarted and holds its states as history only, until its coordinator sends the slip to the tower again (train_car state=restart lists the slips held) and the integrator sets the car from the tower's new forward; wait for that`;
/** A car slip the sb server held before its restart, from its saved copy (todo #189): a line of a resend list, never a fact. `coordinator` is the forward's sender, `integrator` the session it went to, `at` since when it was held. */
export interface RestartEntry { app: string; tickets: string[]; head: string; coordinator: string; integrator: string; at: string; state: "received" | "forwarded"; project?: string; /** Why sb has not taken this received car back yet. */ held?: string }
/** The `restart` section of `cars-read`: the entries that name the reader, oldest first, and how many more there are; or, a day after the start, when the list expired and no entry. */
export interface RestartSection { note: string; entries: RestartEntry[]; omitted?: number; expired?: string }

/** The lives of one car (an app and a head) among the views, and the current one: a car sent again after it was returned or dropped has a view for each life (#14), and the life whose state is newest is the one it lives now. Unconfirmed history is no life. */
export const livesOf = (cars: readonly CarView[], app: string, head: string): CarView[] => cars.filter((c) => c.file.app === app && c.file.car.head === head);
export const currentLife = (cars: readonly CarView[], app: string, head: string): CarView | undefined => livesOf(cars, app, head).filter((c) => !c.unconfirmed).reduce<CarView | undefined>((top, c) => (top && latest(top.file) >= latest(c.file) ? top : c), undefined);

/** The word for a car that is on the base already, at `received` (#15): a car lands once, so it takes no train again, and the integrator returns it with this word. `how` says how sb knows: the head is on the base's remote branch, or the book holds its `landed`. */
export const landedWord = (ticket: string, head: string, how: string) => `sb: car ${ticket} (${head.slice(0, 12)}) ${how}, so it takes no train again: a car lands once. Return it with this word (train_car returned), which tells its coordinator`;

/** The refusal of another state for a car that ended: which end, the release it landed in, when, and who set it. */
export const endedWord = (label: string, end: StateEntry) => `sb: car ${label} is already ${end.state} (${end.state === "landed" ? `${end.version ? `version ${String(end.version).slice(0, 60)}` : "without a new release"}, ` : ""}set ${end.at} by ${end.by.name})`;

/** The `received` notice of a car (by app and head) is told, and the car was received by the train `train` when given: what the integrator's `train` todo waits for (§5.5, §7.4). Empty when it holds. */
export function receivedTold(cars: readonly CarView[], car: { app: string; head: string; ticket: string }): string[] {
	const found = currentLife(cars, car.app, car.head);
	if (!found) return [livesOf(cars, car.app, car.head).length ? unconfirmedWord(car.ticket) : `sb: car ${car.ticket} was never received: set it received with train_car first`];
	const entry = found.file.states.find((s) => s.state === "received");
	if (!entry) return [`sb: car ${car.ticket} is not received (${found.file.states.at(-1)?.state ?? "no state"}): set it received with train_car first`];
	return toldRefusals(found, car.ticket, "received");
}

// ---- a tower's forward (§5.5): who sent the car slip, read from the header the code wrote

/** One message of a session's branch that a tower forwarded as a car slip: the event it came in (`fwd`), the session that sent it there (`from`), the sender the broker named for this message (`sender`), and the slip text under the header. */
export interface Forward { fwd: string; from: string; sender?: string; role?: string; text: string }

const textOfMessage = (details: Record<string, unknown>): string | undefined => {
	const message = details.message as { content?: { text?: unknown } } | undefined;
	if (typeof message?.content?.text === "string") return message.content.text;
	return typeof details.bodyText === "string" ? details.bodyText : undefined;
};

/** The forwarded messages on a branch: intercom messages whose first header carries `fwd` and `fwd-from`. The header must name the same session the broker said sent it (`id=` equals the message's sender) and a tower; anything else is no forward. */
export function forwardsOf(entries: readonly unknown[], fields: (text: string) => Record<string, string> | undefined, views: readonly CarView[] = []): Forward[] {
	const out: Forward[] = [];
	for (const entry of entries) {
		const e = entry as { type?: unknown; customType?: unknown; details?: unknown };
		if (e?.type !== "custom_message" || e.customType !== "intercom_message" || !isObject(e.details)) continue;
		const text = textOfMessage(e.details), sender = isObject(e.details.from) && typeof e.details.from.id === "string" ? e.details.from.id : undefined;
		if (text === undefined) continue;
		const f = fields(text);
		if (!f?.fwd || !f["fwd-from"] || f.role !== "tower" || (f.kind !== "tower_send" && f.kind !== "tower_reply")) continue;
		if (sender === undefined || f.id !== sender) continue;
		out.push({ fwd: f.fwd, from: f["fwd-from"], sender, role: f.role, text });
	}
	return out.concat(views.flatMap(v => v.inherited && (v.file.sbReturned || !endOf(v.file)) ? [v.inherited] : []));
}

/** The forwards whose slip carries this head as a `head:` field. */
export const forwardsFor = (forwards: readonly Forward[], head: string): Forward[] => forwards.filter((f) => new RegExp(`(?:^|[\\s|])head:\\s*${head}(?![0-9a-f])`, "im").test(f.text));

/** The heads a text carries as `head: <40 hex>` fields: what the server registers a forward under. */
export const headsIn = (text: string): string[] => [...new Set([...text.matchAll(/(?:^|[\s|])head:\s*([0-9a-f]{40})(?![0-9a-f])/gim)].map((m) => m[1]!))];

/** One slip of a forwarded text, as the server reads it: the car's app, tickets, branch and head, and the coordinator the slip names. */
export interface SlipFacts { handoff?: string; accept?: string; risk?: string; app: string; tickets: string[]; branch: string; head: string; coordinator?: string; /** The sender's todo this car carries (a uid, or `none`), and its steps after the landing. */ todo?: string; then?: string[]; /** The refusal when the slip is over the bound of a car; its tickets are then kept only up to the bound, for the word, and the slip is never received. */ over?: string; /** What the parse refused in the slip (a key that is no slip field, a repeated key, `app:` and `car:` that differ): the door refuses such a slip with these words, so nothing in it is dropped unsaid (0.77.3). */ problems?: string[] }

/** The slips a forwarded text carries: a `car: <app> | tickets: …` that follows the tower's own words starts a block of its own line (`slipLines`). Only a slip that names app, tickets, branch and a 40-hex head is returned, with what its parse refused. */
export function slipsInText(body: string, use?: "receipt"): SlipFacts[] {
	return slipBlocks(slipLines(body)).blocks.flatMap((block) => slipFacts(block, use) ?? []);
}

/** One slip block as the server reads it: undefined unless it names app, tickets, branch and a 40-hex head; what its parse refused, and its bound, are on it. */
export function slipFacts(block: string, use?: "receipt"): SlipFacts | undefined {
	const parsed = parseSlip(block), f = parsed.fields;
	if (use === "receipt") parsed.problems.push(...missingSlipFields(f));
	if (!f.car || !isName(f.car) || !parsed.tickets.length || !f.branch || !SHA_RE.test(f.head ?? "")) return undefined;
	const over = ticketBound(parsed.tickets).join("; "), tickets = over ? parsed.tickets.slice(0, MAX_CAR_TICKETS).map((t) => t.slice(0, MAX_TICKET_CHARS)) : parsed.tickets;
	return { app: f.car, tickets, ...(f.accept !== undefined ? { accept: f.accept } : {}), ...(f.risk && !parsed.problems.length ? {risk:f.risk} : {}), ...(over ? { over } : {}), branch: f.branch, head: f.head!, ...(f.coordinator ? { coordinator: f.coordinator } : {}), ...(isCarTodo(f.todo) ? { todo: f.todo } : {}), ...(parsed.then ? { then: parsed.then } : {}), ...(f.handoff !== undefined ? { handoff: f.handoff } : {}), ...(parsed.problems.length ? { problems: parsed.problems } : {}) };
}

/** The word for a slip whose `coordinator` is not the session that sent it (§5.5). */
export const coordinatorWord = (ticket: string, coordinator: string, sender: string) => `sb: car ${ticket} names coordinator ${coordinator}, but ${sender} sent it; the slip is refused`;

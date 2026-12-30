import { iso } from "./phrase.ts";
import { carDuty } from './carduty.ts';
import { roleFiles, wakeParked } from '../roles.ts';
import { putAway } from '../waitparking.ts';
import { addEntry, cutText } from "./logbook.ts";
import { createHash } from "node:crypto";
import type { IntercomLike } from "./kit.ts";
import { stamp } from "../header.ts";
import { withNext } from "../moments.ts";
import { type Attempt, type CarFile, type CarState, RETRY_MS, stateLine, type StateEntry, type StateNotice } from "../train/cars.ts";
import type { CarBook } from "./carbook.ts";
import type { Unconfirmed } from "./carkeep.ts";
import { type CarTodos, followUp, replacedWord, type Steps, type Voice } from "./cartodos.ts";

// The sb server's sender of car notices (docs/specs/2026-11-07-train-workers.md §5.5, D14): for every car state without a told notice it sends one intercom message to the coordinator's session id under a `car_notice` header, writes what the broker
// answered, tries again at 30 s, 2 min and 5 min, and when the coordinator is not live, or the retries are spent, tells the tower of the setter's workspace once with a `blocked` call. The records are keyed by (car, state), so a state is sent once while the
// server runs. The sender is driven by `tick()` (a 5 s timer and `kick()` after a state is set); a name is never a target, only the session id the slip named and the tower's forward confirmed.

export const TICK_MS = 5000;
const KEEP_MS = 24 * 3600_000, TOWER_RETRY_MS = 30_000, TOWER_WINDOW = 10, SEND_TRIES = 1 + RETRY_MS.length;
/** A coordinator found not live is looked for again after 30 s, then at twice the wait each time, up to every 10 min (CR-F005). */
const AWAY_MS = 30_000, MAX_AWAY_MS = 600_000;
/** How long the steps after a landing wait for a sender that only went away, before the pool gets them. */
const STEPS_MS = 600_000;
/** The answer an attempt at a coordinator's successor is written under: one per state. */
const SUCCESSOR = "successor ";
const ROUTE_REWORK = "Route rework to the main covering the topic, or open one.";

/** Whether a state is too old to tell: a day after it was set, but for a receipt of a car that still rides. What somebody must act on is told all the same if nobody was yet (`step`). */
export const noticeDropped = (file: CarFile, entry: StateEntry, now: number): boolean => !(entry.state === "received" && file.states.length === 1) && now - Date.parse(entry.at) > KEEP_MS;

type Item = ReturnType<CarBook["pending"]>[number];
export type Intercom = Pick<IntercomLike, "listSessions" | "send">;

export interface NoticeDeps {
	book: CarBook;
	stateDir?: string;
	head?(): string | undefined;
	duty?(project: string, workspace: string): Promise<{ checkout: string; lead?: string } | undefined>;
	wrap?: { ended(id: string): Promise<boolean>; logDir: string };
	now(): number;
	/** The server's own intercom connection; undefined while the broker is not connected. */
	intercom(): Intercom | undefined;
	/** The tower identity's session id of a Herdr workspace. */
	tower(workspace: string): string;
	log?(event: string, facts: Record<string, string | number | boolean>): void;
	/** The session a coordinator's work went on to, after one rotation or handover after another (peertargets.ts `successorOf`); the coordinator itself when none. */
	successor?(coordinator: string): string | Promise<string>;
	/** The sender's todos (cartodos.ts): how a session that moves its own is told, and the moves nobody is left to make. */
	todos?: Pick<CarTodos, "settles" | "early" | "voice" | "steps" | "replaced" | "close" | "correct">;
	/** What else a look tells once the notices are done: the landings to the releasers (landingword.ts). */
	after?(): Promise<void>;
	/** What a sender still does after a landing goes to the pool when no session holds its list any more; false when the pool cannot take it. */
	post?(file: CarFile, entry: StateEntry, steps: Steps): Promise<boolean>;
	/** Whether the sender's own list has them already. */
	listed?(file: CarFile, steps: Steps): boolean;
	/** The pool item that brings a returned car's work up again, when its sender claimed one for it; `by`: the session whose list has it now. */
	item?(file: CarFile): { id: string; by?: string } | undefined;
	/** Whether the direct path takes car slips and their notices (`towerRuns.direct`, docs/specs/2026-12-02-tower-direct.md): off, a coordinator that cannot be told goes to the tower as before. */
	direct?(): boolean;
}

const short = (text: string, n = 160) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, n);
/**
 * The stem of the message ids of one state's notice: the car and the moment the state was set. The broker keeps the ids a sender used for an hour and does not deliver one again, so a state of a car's later life (#14), or one set again after a
 * restart, needs ids the earlier one did not use; the time the state was set tells them apart.
 */
/** The message id of what sb says of one state of one car starts with this, the same at every try. */
export const idStem = (item: { project: string; file: { app: string; car: { head: string } }; entry: { state: string; at: string } }) => `car-${createHash("sha256").update(`${item.project}/${item.file.app}/${item.file.car.head}/${item.entry.at}`).digest("hex").slice(0, 12)}-${item.entry.state}`;

export class CarNotices {
	private busy = false;
	private again = false;
	private readonly away = new Map<string, { next: number; wait: number }>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private readonly d: NoticeDeps;
	constructor(deps: NoticeDeps) { this.d = deps; }

	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => void this.tick().catch((e: Error) => this.d.log?.("cars-notice", { error: short(e.message) })), TICK_MS);
		this.timer.unref?.();
	}
	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}
	/** A state was just set: look now instead of at the next tick. */
	kick(): void { void this.tick().catch((e: Error) => this.d.log?.("cars-notice", { error: short(e.message) })); }

	async tick(): Promise<void> {
		if (this.busy) { this.again = true; return; }
		this.busy = true;
		try {
			do {
				this.again = false;
				await this.d.todos?.correct();
				for (const item of this.d.book.pending()) await this.step(item);
				for (const u of this.d.book.lapsed()) await this.lapsed(u);
				await carDuty(this.d);
				await this.d.after?.();
			} while (this.again);
		} finally { this.busy = false; }
	}

	private async step(item: Item): Promise<void> {
		const { project, name, file, entry } = item, state = entry.state, record: StateNotice = item.notice ?? { attempts: [] };
		const now = this.d.now();
		// What somebody must act on and nobody was told stays due for as long as the book has the car: the computer may have slept, and steps after a landing may wait days for the last landing of its head.
		if (record.deliveredAt || (noticeDropped(file, entry, now) && (record.escalatedAt || this.needsNobody(item)))) return;
		const wrap = this.d.wrap;
		const wrapped = async (id: string, ended: (session: string) => Promise<boolean>) => {
			if (await ended(id)) return true;
			const next = await this.d.successor?.(id);
			return !!next && next !== id && ended(next);
		};
		if (wrap && await wrapped(file.coordinator, wrap.ended)) {
			// The duty sweep owns rework and the single wake. Leave the reopen move for the revived ledger.
			if (file.handoff && state !== 'received' && this.d.duty) return this.record(item);
			// Its list is closed: a receipt or a landing needs nobody, what is still to do goes to the pool, and only a car that came back (or steps the pool did not take) wakes the tower.
			if (this.needsNobody(item) || (state === "landed" && await this.toPool(item))) this.record(item, true);
			else if (entry.by.workspace) await this.escalate(item, "", "wrapped");
			else return;
			// What the tower has not taken stays due: closed now, the next look would find nothing left to tell.
			const told = this.d.book.noticeOf(project, name, entry);
			if (!told?.recordedAt && !told?.escalatedAt) return;
			this.d.todos?.close(entry, "wrapped");
			return;
		}
		const intercom = this.d.intercom();
		if (!intercom) return;
		// Keyed by the state's own life (its id stem names the moment it was set), not by the car's file name, which a new life takes over (car-forward-F001).
		const key = idStem(item), gone = this.away.get(key);
		// A restart resets reconnect polling, not the deadline of a long-running tower retry.
		const towerDue = !record.escalatedAt && record.tower && record.tower.length >= TOWER_WINDOW && now - Date.parse(record.tower.at(-1)!.at) >= MAX_AWAY_MS;
		if (gone && now < gone.next && !towerDue) return;
		let live: boolean;
		try { live = (await intercom.listSessions()).some((s) => s.id === file.coordinator); } catch { return; } // the broker cannot be asked: not the coordinator's absence
		// Keep the notice due while the server waits for room to reopen its owner. The usual delivery resumes after it joins.
		if (!live && !this.needsNobody(item) && this.d.stateDir) {
			const records = await roleFiles(this.d.stateDir);
			const owner = records.map(r => putAway(r.record)).find(r => r?.park.session === file.coordinator);
			if (owner && !record.waivedAt && wakeParked(this.d.stateDir, file.coordinator, `Your car ${file.car.head.slice(0, 12)} ${state}. A notice is waiting.`)) {
				this.away.delete(key);
				return this.record(item, false, true); // let the train go; keep delivery due
			}
			// One retry per notice, even across restart. A second failure takes the normal absent-owner path below.
			if (owner && !owner.park.failed) return;
		}
		if (live) this.away.delete(key);
		else { const wait = gone ? Math.min(gone.wait * 2, MAX_AWAY_MS) : AWAY_MS; this.away.set(key, { next: now + wait, wait }); }
		const over = record.escalatedAt ?? (this.needsNobody(item) ? record.waivedAt : undefined), sends = record.attempts.filter((a) => a.outcome !== "not-live");
		const change = (fn: (r: StateNotice) => void) => this.d.book.updateNotice(project, name, entry, fn);
		if (!live) {
			// Not live at an attempt: told to the tower once, and only from the second look that misses it (B6: one look misses a coordinator during a broker reconnect or under load, and the next delivers); a coordinator that comes back live later still gets the notice.
			if (!over) {
				if (!record.attempts.some((a) => a.outcome === "not-live")) change((r) => r.attempts.push({ at: iso(now), outcome: "not-live", answer: `${file.coordinator} is not live` }));
				if (gone) await this.unheard(item, `coordinator ${file.coordinator} is not live`, "gone");
			}
			return;
		}
		const voice = this.voice(file.coordinator, item);
		if (voice && ("wait" in voice || "quiet" in voice)) { if ("quiet" in voice) this.record(item); else if (voice.waived && !record.waivedAt) this.record(item, false, true); return; }
		if (sends.length >= SEND_TRIES) { if (!over) await this.unheard(item, `${sends.length} sends were not delivered`); return; }
		const due = sends.length === 0 ? now : Date.parse(sends.at(-1)!.at) + RETRY_MS[sends.length - 1]!;
		if (now < due) return;
		// B6: a retry after an unknown or queued outcome goes under the same id, which pi-intercom's receiver drops when it already has it; only a failed send, which the broker replays for the same id, takes a fresh one.
		const n = sends.length + 1, messageId = `${idStem(item)}-${1 + sends.filter((a) => a.outcome === "failed").length}`;
		const at = iso(now);
		// The attempt is written before the send: a server that stops in the middle finds an unknown outcome and tries again, never a send nobody wrote down.
		change((r) => { r.id = messageId; r.attempts.push({ at, outcome: "unknown" }); });
		const done = await this.send(intercom, item, messageId, voice);
		change((r) => {
			const last = r.attempts.at(-1)!;
			Object.assign(last, done.attempt);
			if (done.delivered) r.deliveredAt = iso(this.d.now());
		});
		if (!done.delivered && n >= SEND_TRIES) await this.unheard(item, `${n} sends were not delivered (last: ${done.attempt.answer ?? done.attempt.outcome})`);
	}

	/** A received car that a start could not take back, and that nobody sent again for a day: it may have landed or not, and only its end lets go of the work that rides in it. */
	private async lapsed(u: Unconfirmed): Promise<void> {
		const { file } = u, { by, train } = file.states[0]!, intercom = this.d.intercom(), pooled = this.d.item?.(file);
		if (!by.workspace || !intercom) return;
		const to = this.d.tower(by.workspace), text = `${u.project}/${file.app} ${file.car.tickets[0]} at ${file.car.head} was received by ${by.session} for train ${String(train)}, and for a day, since a start of the sb server, nobody has taken it back or given it an end. sb cannot tell whether it landed. Have its slip sent again, so that the integrator receives it and sets its end.${pooled ? ` Until then its pool item ${pooled.id} stays claimed.` : ""}`;
		const sent = await intercom.send(to, { text: stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: "call_tower", scope: "tower", to: [{ name: "tower", id: to, role: "tower" }], reply: false, why: "blocked" }, text), messageId: `${idStem({ project: u.project, file, entry: file.states[0]! })}-unclaimed` }).catch(() => undefined);
		if (sent?.delivered === true) this.d.book.noteLapsed(u, to);
	}

	/** How a session that moves its own todos hears of a state (cartodos.ts); undefined for one that does not, which is told as it always was. */
	private voice(session: string, { entry, file }: Item): Voice | undefined {
		const todos = this.d.todos;
		if (file.handoff && entry.state === 'landed' && todos) return todos.voice(entry, session);
		return todos && (todos.settles(session) ? todos.voice(entry, session) : todos.early() ? { wait: true } : undefined);
	}
	/** Nobody is sent this state, and no gate waits for it any more. A landing whose sender is gone is a line in the logbook; `waived`: a sender that comes back still hears it. */
	private record(item: Item, gone = false, waived = false): void {
		const { project, name, file, entry } = item, ws = entry.by.workspace, wrap = this.d.wrap, now = this.d.now();
		if (gone && entry.state === "landed" && ws && wrap) addEntry(wrap.logDir, { kind: "milestone", workspace: ws, label: ws, at: now, from: { id: entry.by.session, name: entry.by.name }, msg: idStem(item), text: cutText(`${project}/${file.app} ${file.car.tickets[0]} at ${file.car.head} — ${stateLine(file, entry)}`) }, now);
		this.d.book.updateNotice(project, name, entry, (r) => { r[waived ? "waivedAt" : "recordedAt"] = iso(now); });
	}
	/** What the sender still does after a landing and no todo holds yet. */
	private steps({ file, entry }: Item): Steps | undefined { return entry.state !== "landed" ? undefined : this.d.todos ? this.d.todos.steps(entry) : file.then?.length ? followUp([{ file, end: entry }]) : undefined; }
	/** A state its sender has nothing to do about: the car is the train's, it is home and nothing is to follow, or a later car has its place. */
	private needsNobody(item: Item): boolean { return item.entry.state === "received" || (item.entry.state === "landed" && !this.steps(item)) || this.d.todos?.replaced(item.entry)?.life !== undefined; }
	private isListed(item: Item): boolean { const steps = this.steps(item); return steps !== undefined && this.d.listed?.(item.file, steps) === true; }
	/** Whether the steps after a landing are a pool item now. */
	private async toPool(item: Item): Promise<boolean> { const steps = this.steps(item); return steps !== undefined && await this.d.post?.(item.file, item.entry, steps) === true; }
	/** A coordinator that could not be told: its successor hears it, else a state that needs nobody is recorded, steps after a landing go to the pool, and the rest goes to the tower. */
	private async unheard(item: Item, why: string, absent?: "gone"): Promise<void> {
		const { file, entry } = item, heir = await this.heir(file.coordinator);
		if (heir === null) return;
		if (heir === undefined && this.needsNobody(item)) return this.record(item, true, true);
		// A slow reload is not an end: in the pool its steps would be somebody else's when it is back. No train waits meanwhile.
		const missed = absent && entry.state === "landed" && this.steps(item) ? item.notice?.attempts.find((a) => a.outcome === "not-live") : undefined;
		if (heir === undefined && missed && this.d.now() - Date.parse(missed.at) < STEPS_MS) return void (item.notice!.waivedAt || this.record(item, false, true));
		if (heir === undefined && entry.state === "landed" && (this.isListed(item) || await this.toPool(item))) { this.d.todos?.close(entry, "posted", true); return this.record(item, true); }
		await this.escalate(item, why, absent);
		// The tower routes the steps of a sender that is away: one that comes back must not do them as well.
		if (absent && entry.state === "landed" && this.d.book.noticeOf(item.project, item.name, entry)?.escalatedAt) this.d.todos?.close(entry, "tower", true);
	}
	/** The live session the coordinator's work went on to; null when the broker cannot be asked. */
	private async heir(coordinator: string): Promise<string | undefined | null> {
		const next = this.d.direct?.() !== false ? await this.d.successor?.(coordinator) : undefined;
		if (next === undefined || next === coordinator) return undefined;
		return this.ifLive(next);
	}
	/** The session when it is live; null when the broker cannot be asked. */
	private async ifLive(id: string): Promise<string | undefined | null> {
		const all = await this.d.intercom()?.listSessions().catch(() => undefined);
		return !all ? null : all.some((x) => x.id === id) ? id : undefined;
	}

	private async send(intercom: Intercom, item: Item, messageId: string, voice?: Voice, to = item.file.coordinator): Promise<{ delivered: boolean; attempt: Pick<Attempt, "outcome" | "answer"> }> {
		const { file, entry } = item;
		const words = this.line(item, voice), line = to === file.coordinator ? words : `sb: a car notice for coordinator ${file.coordinator}, whose work you took over: ${words}`;
		const by = entry.by, message = stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: "car_notice", scope: "session", to: [{ name: to, id: to, role: "session" }], reply: false }, line);
		try {
			const result = await intercom.send(to, { text: message, messageId, ...(voice && "note" in voice && voice.note ? { noWake: true } : {}) });
			if (result.delivered && result.delivery === "socket_delivered") return { delivered: true, attempt: { outcome: "delivered", answer: "socket_delivered" } };
			if (result.delivered && result.delivery === "queued") return { delivered: false, attempt: { outcome: "queued", answer: "queued" } };
			if (result.delivered) return { delivered: false, attempt: { outcome: "unknown", answer: `delivered, delivery ${String(result.delivery)}` } };
			return { delivered: false, attempt: { outcome: result.delivery === "unknown" ? "unknown" : "failed", answer: short(result.reason ?? "not delivered") } };
		} catch (error) {
			return { delivered: false, attempt: { outcome: "failed", answer: short((error as Error).message) } };
		}
	}

	/** `whole`: with the steps of the head's other apps, which nobody else is told of. The notice line of a state, with the train it concerns (the received state of the same car names it), and the coordinator's next step: the same words when the tower relays it (RV-F002). */
	private line(item: Item, voice?: Voice, whole = false): string {
		const { file, entry } = item, line = stateLine(file, entry), steps = entry.state !== "landed" || file.handoff ? undefined : file.then?.length && !whole ? file.then.join("; ") : this.steps(item)?.lines.slice(1).join("; ");
		const by = this.d.todos?.replaced(entry), next = voice && "next" in voice ? voice.next : by && replacedWord(by, by.from === file.coordinator);
		return next ? `${line.replace(/[\s.]+$/, "")}. ${next}` : `${withNext(entry.state, line)}${steps ? ` You still do: ${steps}` : ""}`;
	}

	/** One `blocked` call to the tower of the setter's workspace, naming the car, the state, the coordinator and the notice text. It counts once the tower's mailbox has it. */
	private async escalate(item: Item, why: string, absent?: "wrapped" | "gone"): Promise<void> {
		const { project, name, file, entry } = item, state = entry.state, record: StateNotice = this.d.book.noticeOf(project, name, entry) ?? { attempts: [] };
		if (record.escalatedAt) return;
		const tries = record.tower ?? [], now = this.d.now();
		const last = tries.at(-1), slow = tries.length >= TOWER_WINDOW;
		if (last && now - Date.parse(last.at) < (slow ? MAX_AWAY_MS : TOWER_RETRY_MS)) return;
		const workspace = entry.by.workspace, intercom = this.d.intercom();
		if (!workspace || !intercom) return;
		// The coordinator's work went on to a live session (a rotation or a handover): the notice goes there by code, once per state, and the tower hears it only when that session does not take it.
		const next = absent !== "wrapped" ? await this.heir(file.coordinator) : undefined;
		if (next === null) return; // the broker cannot be asked: the next look tries again
		if (next !== undefined && !record.attempts.some((a) => a.answer?.startsWith(SUCCESSOR))) {
			const voice = this.voice(next, item);
			if (voice && "wait" in voice) return;
			if (voice && "quiet" in voice) return this.record(item);
			const at = iso(now), done = await this.send(intercom, item, `${idStem(item)}-successor`, voice, next);
			this.d.book.updateNotice(project, name, entry, (r) => { r.attempts.push({ at, outcome: done.attempt.outcome, answer: `${SUCCESSOR}${next}: ${done.attempt.answer ?? done.attempt.outcome}` }); if (done.delivered) r.deliveredAt = iso(this.d.now()); });
			this.d.log?.("tower-direct", { workspace, kind: "notice", from: entry.by.session, outcome: done.delivered ? "delivered" : "fallback", why: `successor ${next}` });
			if (done.delivered) return;
			why = `${why}; its successor ${next} did not take it (${done.attempt.answer ?? done.attempt.outcome})`;
		}
		// The duty routes a handoff's repair, but only after the normal second look and successor delivery.
		if (file.handoff && state !== 'received' && this.d.duty) return this.record(item);
		const to = this.d.tower(workspace), by = entry.by;
		// A later slip that waits for its answer has nobody left to ask for it. An item stays with a live main that has it, and nobody else tells that main.
		const later = this.d.todos?.replaced(entry), pooled = absent && state !== "landed" ? this.d.item?.(file) : undefined, keeper = pooled?.by && !(await this.d.wrap?.ended(pooled.by)) ? await this.ifLive(pooled.by) : undefined;
		if (keeper === null) return;
		const route = later ? `Its later slip for this branch (${later.app}, head ${later.head}) ${later.held ? "was sent before the sb server started and has to be sent again: see that this is done" : "has no answer yet: see that the integrator answers it"}. There is nothing to rework.` : keeper ? `Its pool item ${pooled!.id} is with main ${keeper}, which is live, so it does not open again now: tell that main (intercom send) that this car came back and why, since the rework is its own. No second copy.` : pooled ? `Its pool item ${pooled.id} opens again with the reason: place that one, no second copy.` : ROUTE_REWORK;
		const rework = absent === "gone" && (state === "returned" || state === "dropped") ? ` Head: ${file.car.head}. ${route}` : "";
		const text = absent === "wrapped"
			? state === "landed" ? `${project}/${file.app} ${file.car.tickets[0]} at ${file.car.head}: ${this.line(item, undefined, true)}. Its coordinator ${file.coordinator} wrapped and the pool did not take these steps: route them.`
				: `${project}/${file.app} ${file.car.tickets[0]} at ${file.car.head} was ${state}: ${entry.reason}. Its coordinator ${file.coordinator} wrapped. ${route}`
			: `car ${file.car.tickets[0] ?? "?"} is ${state} (${project}/${file.app}) and its coordinator ${file.coordinator} could not be told: ${why}.${rework} The notice: ${this.line(item, undefined, absent === "gone")}`;
		const message = stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: "call_tower", scope: "tower", to: [{ name: "tower", id: to, role: "tower" }], reply: false, why: "blocked" }, text);
		let attempt: Attempt;
		let taken = false;
		try {
			const result = await intercom.send(to, { text: message, messageId: `${idStem(item)}-tower-${slow ? `after-${Date.parse(last!.at)}` : tries.length + 1}` });
			taken = result.delivered === true;
			attempt = { at: iso(now), outcome: taken ? "delivered" : "failed", ...(taken ? {} : { answer: short(result.reason ?? "not delivered") }) };
		} catch (error) {
			attempt = { at: iso(now), outcome: "failed", answer: short((error as Error).message) };
		}
		this.d.book.updateNotice(project, name, entry, (r) => {
			r.tower = [...(r.tower ?? []), attempt].slice(-TOWER_WINDOW);
			if (taken) {
				r.escalatedAt = iso(this.d.now());
				if (absent === "wrapped") r.recordedAt = r.escalatedAt;
			}
		});
		this.d.log?.("cars-escalate", { project, state: state as CarState, taken });
	}
}

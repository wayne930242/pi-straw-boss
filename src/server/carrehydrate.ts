import { addState, type CarFile, slipFacts } from "../train/cars.ts";
import { createHash } from "node:crypto";
import type { CarBook, HeldTold } from "./carbook.ts";
import { idStem } from "./carnotices.ts";
import type { Unconfirmed } from "./carkeep.ts";
import { riding } from "./carretake.ts";
import { iso } from "./phrase.ts";
import { slipRefusals } from "../train/slipcheck.ts";

// Received cars taken back after an sb server restart (todo #256; the boss, 2026-12-04: speed up delivery; a resend of every slip cost about ten minutes). The book's saved copy brings each car back as history (carkeep.ts); this takes a car
// the integrator had received and that had not ended back as the book's own when its receiver or verified successor can take it and the slip still passes the door's check against that workspace's apps.json.
// The coordinator's identity still has to match the slip. Whether it is online or wrapped affects only notice routing (carnotices.ts). A car that fails the check is returned
// with the reason, so the notice sender tells its coordinator (or the tower, when nobody is live) to send the slip again, as before. Trains are not this: a train is the book's again when its integrator reopens it on the same
// manifest (train/takeback.ts), and `landed` still trusts only what that open's row keeps.
// A car taken back keeps its saved notice record with its deliveries, so a received notice already told is not sent again; the forward of its slip comes back with it (sent at its receipt), so the integrator can set it, and it ages
// out as that forward would have. Once taken back or returned the car leaves the held list, so a second look, or a second start, takes nothing twice.

/** How long a successor may be missing at the start before a receiver who is online takes its own cars back: one look misses a session while the broker reconnects (the notice sender waits as long, carnotices.ts). */
export const AWAY_MS = 30_000;
/** A car no look can take back for this long is held: its sender and its integrator are told once each, and the looks go on. It never goes back for that: a loaded server misses its own answers for minutes (2026-12-30: seven cars of a live integrator went back). */
export const MISSING_MS = 10 * 60_000;
/** The most one look adds to the time waited, two of the server's 5 s looks: a computer that slept between two looks, or a broker nobody could ask, waited for nobody. */
export const LOOK_MS = 10_000;
const REASON_CHARS = 600;

export interface RehydrateDeps {
	book: Pick<CarBook, "heldCars" | "adopt" | "restored" | "restartRule" | "hold" | "heldTold" | "noteHeld" | "reread">;
	now(): number;
	/** The session ids the broker lists now; undefined when it cannot be asked (not connected yet), and nothing is decided. */
	sessions(): Promise<readonly string[] | undefined>;
	/** The last session in the handover chain (peertargets.ts `successorOf`), or the original when none. */
	successor(id: string, path?: string[]): string | Promise<string>;
	/** The project's one live integrator, as at the train door. */
	integrator(project: string): Promise<string | undefined>;
	/** The checkout of the workspace a live session runs in, where its project's apps.json is; undefined when the session is not found. */
	checkout(session: string): Promise<string | undefined>;
	/** The door's check of a slip (train/slipcheck.ts `slipRefusals`). */
	check?(slip: string, sender: string, dir: string): string[] | { unread: string };
	/** One message from the server to a live session, under the id given; false when nobody says it was taken, and it is sent again later under the same id, which its receiver drops when it has it. */
	tell?(session: string, text: string, id: string): Promise<string | false>;
	log?(event: string, facts: Record<string, string | number | boolean>): void;
}

/** What a held car needs: nothing (`itself`), its slip sent again (`resend`), or its integrator's word whether it rides beside another head (`doubt`). */
const ADVICE = {
	itself: "No new slip is needed: sb takes it back itself as soon as it can.",
	resend: "Its train cannot land it before its sender sends the same slip again (call_tower why=shared).",
	doubt: "Its integrator says so with train_car and this head: received when both ride, returned when the other takes its place. No slip has to be sent again.",
};
type Advice = keyof typeof ADVICE;
interface HeldCar { u: Unconfirmed; why: string; advice: Advice; session: string }
/** What is on its way to one session of one car: the words of the first try, and when the next one may go. */
interface Telling { advice: Advice; id: string; text: string; next: number }
const carLine = ({ u, why, advice }: HeldCar) => `- ${u.project}/${u.file.app} ${u.file.car.tickets[0]} at ${u.file.car.head.slice(0, 12)}: ${why}. ${ADVICE[advice]}`;
const heldText = (car: HeldCar, who: string) => [`sb: the sb server restarted and still holds a car ${who}. It did not come back and nothing is to be reworked:`, carLine(car), "train_car state=restart lists it."].join("\n");

/** Who takes the car back, or why not. A first look does not decide a missing session. Once a train this server knows has `landed` it, its slip is asked nothing more: the train sets the landing. */
async function verdict(d: RehydrateDeps, u: Unconfirmed, live: ReadonlySet<string>, session: string, landed: boolean): Promise<{ why: string; missing?: true; again?: true } | { session: string }> {
	const coordinator = u.file.coordinator, integrator = u.file.states[0]!.by.session;
	const facts = u.slip ? slipFacts(u.slip) : undefined;
	if (!landed && (!u.slip || !facts)) return { why: "its saved slip cannot be parsed" };
	if (!landed && (facts!.app !== u.file.app || facts!.head !== u.file.car.head || facts!.branch !== u.file.car.branch || facts!.tickets.join(" ") !== u.file.car.tickets.join(" "))) return { why: "its saved slip names another car" };
	if (session !== integrator && live.has(session) && await d.integrator(u.project) !== session) return { why: `successor ${session} is not the live integrator of ${u.project}`, missing: true };
	if (landed && live.has(session)) return { session };
	const dir = live.has(session) ? await d.checkout(session).catch(() => undefined) : undefined;
	if (!dir) return { why: `its integrator ${integrator}${session === integrator ? "" : ` and successor ${session}`} ${session === integrator ? "is" : "are"} not live, so its project's apps.json cannot be read`, missing: true };
	const checked = (d.check ?? slipRefusals)(u.slip!, coordinator, dir);
	if (!Array.isArray(checked)) return { why: `its slip cannot be checked (${checked.unread})`, missing: true }; // not read is not refused, as at the door
	return checked.length ? { why: `its slip no longer passes train check: ${checked[0]!.replace(/^sb: /, "")}`, again: true } : { session };
}

/** Tells the sender of each held car, and its integrator or who took over from him, once each and again when the advice changes: those who are live now, one message a car. One whose answer is lost or late goes again after a while, with the same id and words (CR-F005). */
async function told(d: RehydrateDeps, late: readonly HeldCar[], live: ReadonlySet<string>, now: number, telling: WeakMap<Unconfirmed, Map<string, Telling>>): Promise<void> {
	if (!d.tell) return;
	for (const who of ["heldSender", "heldIntegrator"] satisfies HeldTold[]) for (const car of late) {
		const { u, advice } = car, { coordinator, states } = u.file, said = d.book.heldTold(u, who);
		if (said?.how.endsWith(` ${advice}`)) continue;
		const ids = who === "heldSender" ? [coordinator, ...(live.has(coordinator) ? [] : [await d.successor(coordinator)])] : [car.session, states[0]!.by.session];
		const session = ids.find((id) => live.has(id));
		if (!session) continue;
		const sent = telling.get(u) ?? new Map<string, Telling>(), key = `${who} ${session}`;
		telling.set(u, sent);
		let one = sent.get(key);
		if (one?.advice !== advice) one = undefined;
		if (one && now < one.next) continue;
		if (!one) {
			const text = heldText(car, who === "heldSender" ? "you sent" : "received by you or by the integrator you took over from");
			// The words, and what was said before them, are part of the id: a broker refuses an id that comes back with other words, and a receiver drops one it has.
			one = { id: `${idStem({ project: u.project, file: u.file, entry: states[0]! })}-${who}-${createHash("sha256").update(`${session}\n${said?.at ?? ""}\n${text}`).digest("hex").slice(0, 8)}`, advice, text, next: 0 };
			sent.set(key, one);
		}
		one.next = now + AWAY_MS;
		if (await d.tell(session, one.text, one.id)) d.book.noteHeld(u, who, `${session} ${advice}`);
	}
}

/**
 * The held cars of the book's start, looked at until none is left: `tick` resolves true once every one was taken back, or returned for a fault of its own. A car whose integrator, checkout, apps.json or train board the looks cannot read, or
 * that is on an open train, stays held, on his resend list, and is taken back whenever they can; its sender and its integrator are told once each. A broker that cannot be asked decides nothing, and no wait runs while it cannot.
 */
export function rehydrator(d: RehydrateDeps): { tick(): Promise<boolean> } {
	const missed = new Map<Unconfirmed, number>(), waiting = new WeakMap<Unconfirmed, number>(), handing = new WeakMap<Unconfirmed, number>();
	const absent = new WeakMap<Unconfirmed, { successor: string; since: number }>(), logged = new WeakSet<Unconfirmed>(), telling = new WeakMap<Unconfirmed, Map<string, Telling>>();
	let awake = 0, last: number | undefined; // the time these looks were able to ask, which the waits below run on
	let running: Promise<boolean> | undefined; // a look of many cars can outlast the timer: one pass at a time
	const pass = async () => {
		await d.book.restored;
		const read = d.book.reread(), held = d.book.heldCars();
		if (!held.length) return read;
		const ids = await d.sessions().catch(() => undefined);
		if (!ids) return false;
		const live = new Set(ids), at = d.now();
		if (last !== undefined) awake += Math.min(Math.max(0, at - last), LOOK_MS);
		last = at;
		const now = awake, late: HeldCar[] = [];
		// One look per session, and per project, a pass.
		const once = <T>(ask: (key: string) => Promise<T>, known = new Map<string, Promise<T>>()) => (key: string) => known.get(key) ?? (known.set(key, ask(key)), known.get(key)!);
		const seen = { ...d, checkout: once(d.checkout), integrator: once(d.integrator) };
		const routes = new Map<string, { session: string; path: string[] }>();
		for (const u of held) {
			const receiver = u.file.states[0]!.by.session;
			let route = routes.get(receiver);
			if (!route) {
				const path = [receiver];
				route = { session: await d.successor(receiver, path), path };
				routes.set(receiver, route);
			}
			let session = route.session;
			// A monitor can keep the predecessor online, but it may also have resumed its old duty.
			if (receiver !== session && live.has(receiver)) {
				if (live.has(session)) absent.delete(u);
				else if (absent.get(u)?.successor !== session) absent.set(u, { successor: session, since: now });
				const missing = absent.get(u);
				if (await seen.integrator(u.project) === receiver || (missing && now - missing.since >= AWAY_MS)) session = receiver;
				else {
					missed.delete(u);
					waiting.delete(u);
					if (now - (handing.get(u) ?? (handing.set(u, now), now)) >= MISSING_MS) late.push({ u, why: `its integrator ${receiver} handed over to ${session} and is still live, so neither has it yet`, advice: "itself", session });
					if (!logged.has(u)) {
						logged.add(u);
						d.log?.("cars-rehydrated", { project: u.project, car: (u.file.car.tickets[0] ?? u.key).slice(0, 40), outcome: "held", predecessor: receiver, why: "waiting for integrator handover" });
					}
					continue;
				}
			} else absent.delete(u);
			const rule = d.book.restartRule(u);
			if (rule === "skip") continue;
			if (rule && rule !== "landed" && "wait" in rule) {
				const since = waiting.get(u) ?? now;
				waiting.set(u, since);
				if (rule.doubt || now - since >= AWAY_MS) late.push({ u, why: rule.wait, advice: rule.doubt ? "doubt" : rule.known ? "itself" : "resend", session });
				continue;
			}
			waiting.delete(u);
			const found: { why: string; missing?: true; again?: true } | { session: string } = rule && rule !== "landed" ? rule : await verdict(seen, u, live, session, rule === "landed");
			// A session nobody found says nothing about the car, so it never goes back for that: a return tells its author to rework it.
			if ("why" in found && found.missing) {
				if (now - (missed.get(u) ?? (missed.set(u, now), now)) >= MISSING_MS) late.push({ u, why: found.why, advice: "itself", session });
				continue;
			}
			const receipt = u.file.states[0]!, label = u.file.car.tickets[0] ?? u.key;
			if ("session" in found) {
				// A known landing can outlive the slip. Keep the verified chain for the train's holder check.
				const { life, forward } = u.slip && slipFacts(u.slip) ? riding(u, found.session, route.path) : {
					life: { file: u.file, notice: u.told ?? { v: 1 as const, states: {} },
						...(found.session !== receiver && { handover: { session: found.session, path: route.path } }) },
					forward: undefined,
				};
				if (d.book.adopt(u, life, forward)) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "kept" });
				continue;
			}
			const { why, again } = found;
			const next = again ? "; once that is right its integrator can receive it again with no new slip, or you send the slip to the tower again" : "; to have it ride, send the slip to the tower again (call_tower why=shared)";
			const reason = `the sb server restarted and did not take this car back: ${why}`.slice(0, REASON_CHARS - next.length) + next;
			let file: CarFile;
			try { file = addState(u.file, { state: "returned", fields: { reason }, by: receipt.by, at: iso(at) }); } catch { continue; }
			// The check of the slip is sb's own; a car its train dropped went back for the train.
			if (!rule) file = { ...file, sbReturned: true };
			if (d.book.adopt(u, { file, notice: u.told ?? { v: 1, states: {} }, ...(u.slip ? { slip: u.slip } : {}) })) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "returned", why: why.slice(0, 120) });
		}
		for (const { u, why, advice } of late) d.book.hold(u, advice === "doubt" ? `${why}; no slip is needed, its integrator sets it received or returned` : why, advice === "itself");
		await told(d, late, live, now, telling);
		return read && d.book.heldCars().length === 0;
	};
	return { tick: () => (running ??= pass().finally(() => { running = undefined; })) };
}

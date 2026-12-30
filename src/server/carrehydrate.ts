import { addState, type CarFile, slipFacts } from "../train/cars.ts";
import type { CarBook } from "./carbook.ts";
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
/** An integrator no look finds for this long is named once in the log. His cars wait for him: after a restart every session asks at once, and a look can fail for a minute (2026-12-30: seven cars of a live integrator went back). */
export const MISSING_MS = 10 * 60_000;
const REASON_CHARS = 600;

export interface RehydrateDeps {
	book: Pick<CarBook, "heldCars" | "adopt" | "restored" | "restartRule" | "holdForResend">;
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
	log?(event: string, facts: Record<string, string | number | boolean>): void;
}

/** Who takes the car back, or why not. A first look does not decide a missing session. */
async function verdict(d: RehydrateDeps, u: Unconfirmed, live: ReadonlySet<string>, session: string): Promise<{ why: string; missing?: true } | { session: string }> {
	const coordinator = u.file.coordinator, integrator = u.file.states[0]!.by.session;
	const facts = u.slip ? slipFacts(u.slip) : undefined;
	if (!u.slip || !facts) return { why: "its saved slip cannot be parsed" };
	if (facts.app !== u.file.app || facts.head !== u.file.car.head || facts.branch !== u.file.car.branch || facts.tickets.join(" ") !== u.file.car.tickets.join(" ")) return { why: "its saved slip names another car" };
	if (session !== integrator && live.has(session) && await d.integrator(u.project) !== session) return { why: `successor ${session} is not the live integrator of ${u.project}`, missing: true };
	const dir = live.has(session) ? await d.checkout(session).catch(() => undefined) : undefined;
	if (!dir) return { why: `its integrator ${integrator}${session === integrator ? "" : ` and successor ${session}`} ${session === integrator ? "is" : "are"} not live, so its project's apps.json cannot be read`, missing: true };
	const checked = (d.check ?? slipRefusals)(u.slip, coordinator, dir);
	if (!Array.isArray(checked)) return { why: `its slip cannot be checked (${checked.unread})`, missing: true }; // not read is not refused, as at the door
	return checked.length ? { why: `its slip no longer passes train check: ${checked[0]!.replace(/^sb: /, "")}` } : { session };
}

/**
 * The held cars of the book's start, looked at until none is left: `tick` resolves true once every one was taken back, or returned for a fault of its own. A car whose integrator, checkout or apps.json the looks cannot read
 * stays held, on his resend list, and is taken back whenever they can; a broker that cannot be asked decides nothing.
 */
export function rehydrator(d: RehydrateDeps): { tick(): Promise<boolean> } {
	const missed = new Map<Unconfirmed, number>(), waiting = new WeakMap<Unconfirmed, number>();
	const absent = new WeakMap<Unconfirmed, { successor: string; since: number }>(), logged = new WeakSet<Unconfirmed>();
	let running: Promise<boolean> | undefined; // a look of many cars can outlast the timer: one pass at a time
	const pass = async () => {
		await d.book.restored;
		const held = d.book.heldCars();
		if (!held.length) return true;
		const ids = await d.sessions().catch(() => undefined);
		if (!ids) return false;
		const live = new Set(ids), now = d.now();
		const dirs = new Map<string, Promise<string | undefined>>(), seen = { ...d, checkout: (id: string) => dirs.get(id) ?? (dirs.set(id, d.checkout(id)), dirs.get(id)!) }; // one look per session and pass
		const routes = new Map<string, { session: string; path: string[] }>(), owners = new Map<string, string | undefined>();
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
				if (!owners.has(u.project)) owners.set(u.project, await d.integrator(u.project));
				const missing = absent.get(u);
				if (owners.get(u.project) === receiver || (missing && now - missing.since >= AWAY_MS)) session = receiver;
				else {
					missed.delete(u);
					waiting.delete(u);
					if (!logged.has(u)) {
						logged.add(u);
						d.log?.("cars-rehydrated", { project: u.project, car: (u.file.car.tickets[0] ?? u.key).slice(0, 40), outcome: "held", predecessor: receiver, why: "waiting for integrator handover" });
					}
					continue;
				}
			} else absent.delete(u);
			const rule = d.book.restartRule(u);
			if (rule === "skip") continue;
			if (rule && "wait" in rule) {
				const since = waiting.get(u) ?? now;
				waiting.set(u, since);
				if (now - since >= AWAY_MS) d.book.holdForResend(u, rule.wait);
				continue;
			}
			waiting.delete(u);
			const found: { why: string; missing?: true } | { session: string } = rule ?? await verdict(seen, u, live, session);
			// A session nobody found says nothing about the car, so it never goes back for that: a return tells its author to rework it.
			if ("why" in found && found.missing) {
				if (now - (missed.get(u) ?? (missed.set(u, now), now)) >= MISSING_MS && !logged.has(u)) {
					logged.add(u);
					d.log?.("cars-rehydrated", { project: u.project, car: (u.file.car.tickets[0] ?? u.key).slice(0, 40), outcome: "held", why: found.why.slice(0, 120) });
				}
				continue;
			}
			const receipt = u.file.states[0]!, label = u.file.car.tickets[0] ?? u.key;
			if ("session" in found) {
				const { life, forward } = riding(u, found.session, route.path);
				if (d.book.adopt(u, life, forward)) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "kept" });
				continue;
			}
			const { why } = found;
			const reason = `the sb server restarted and did not take this car back: ${why}; send the slip to the tower again once it is right`.slice(0, REASON_CHARS);
			let file: CarFile;
			try { file = addState(u.file, { state: "returned", fields: { reason }, by: receipt.by, at: iso(now) }); } catch { continue; }
			if (d.book.adopt(u, { file, notice: u.told ?? { v: 1, states: {} }, ...(u.slip ? { slip: u.slip } : {}) })) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "returned", why: why.slice(0, 120) });
		}
		return d.book.heldCars().length === 0;
	};
	return { tick: () => (running ??= pass().finally(() => { running = undefined; })) };
}

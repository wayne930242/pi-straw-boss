import { createHash } from "node:crypto";
import { addState, type CarFile, type NoticeRecord, slipFacts } from "../train/cars.ts";
import type { CarBook } from "./carbook.ts";
import type { Unconfirmed } from "./carkeep.ts";
import { iso } from "./phrase.ts";
import { slipRefusals } from "../train/slipcheck.ts";

// Received cars taken back after an sb server restart (todo #256; the boss, 2026-12-04: speed up delivery; a resend of every slip cost about ten minutes). The book's saved copy brings each car back as history (carkeep.ts); this takes a car
// the integrator had received and that had not ended back as the book's own again, so its coordinator sends nothing, when two things still hold: its slip passes the check the tower's door runs (`slipRefusals`: the parse, the app's
// `integration.accept`, `risk:` for a budgeted app, and its coordinator), read against the apps.json of its integrator's workspace now, and its coordinator wrapped normally, is live, or has a live successor. Any other car is returned
// with the reason, so the notice sender tells its coordinator (or the tower, when nobody is live) to send the slip again, as before. Trains are not this: a train is the book's again when its integrator reopens it on the same
// manifest (train/takeback.ts), and `landed` still trusts only what that open's row keeps.
// A car taken back keeps its saved notice record with its deliveries, so a received notice already told is not sent again; the forward of its slip comes back with it (sent at its receipt), so the integrator can set it, and it ages
// out as that forward would have. Once taken back or returned the car leaves the held list, so a second look, or a second start, takes nothing twice.

/** How long a coordinator or an integrator may be missing at the start before its car is returned: one look misses a session while the broker reconnects (the notice sender waits as long, carnotices.ts). */
export const AWAY_MS = 30_000;
const REASON_CHARS = 600;

export interface RehydrateDeps {
	book: Pick<CarBook, "heldCars" | "adopt" | "restored" | "restartRule" | "holdForResend">;
	now(): number;
	/** The session ids the broker lists now; undefined when it cannot be asked (not connected yet), and nothing is decided. */
	sessions(): Promise<readonly string[] | undefined>;
	/** The session a coordinator's work went on to (peertargets.ts `successorOf`); the coordinator itself when none. */
	successor(id: string): string | Promise<string>;
	wrapped?(id: string): Promise<boolean>;
	/** The checkout of the workspace a live session runs in, where its project's apps.json is; undefined when the session is not found. */
	checkout(session: string): Promise<string | undefined>;
	/** The door's check of a slip (train/slipcheck.ts `slipRefusals`). */
	check?(slip: string, sender: string, dir: string): string[] | { unread: string };
	log?(event: string, facts: Record<string, string | number | boolean>): void;
}

/** The car as the book takes it back: its file and saved notice, and the forward of its slip to its integrator, at its receipt. */
function riding(u: Unconfirmed) {
	const receipt = u.file.states[0]!, facts = slipFacts(u.slip!)!, at = Date.parse(receipt.at);
	const forward = { fwd: createHash("sha256").update(`${u.project}/${u.key}/${receipt.at}`).digest("hex").slice(0, 16), from: u.file.coordinator, to: [receipt.by.session], at, slips: [{ ...facts, coordinator: u.file.coordinator }], blocks: { [u.file.car.head]: u.slip! } };
	return { life: { file: u.file, notice: u.told ?? { v: 1, states: {} }, slip: u.slip! } as { file: CarFile; notice: NoticeRecord; slip: string }, forward };
}

/** Why a held car is not taken back (`missing` when a session was not found, which a first look does not decide), or undefined when it may be. */
async function verdict(d: RehydrateDeps, u: Unconfirmed, live: ReadonlySet<string>): Promise<{ why: string; missing?: true } | undefined> {
	const coordinator = u.file.coordinator, next = await d.successor(coordinator), integrator = u.file.states[0]!.by.session, moved = next !== coordinator;
	if (!live.has(coordinator) && !(moved && live.has(next)) && !await d.wrapped?.(coordinator) && !(moved && await d.wrapped?.(next))) return { why: `its coordinator ${coordinator}${moved ? ` and the session its work went on to (${next}) are` : " is"} not live`, missing: true };
	const facts = u.slip ? slipFacts(u.slip) : undefined;
	if (!u.slip || !facts) return { why: "its saved slip cannot be parsed" };
	if (facts.app !== u.file.app || facts.head !== u.file.car.head || facts.branch !== u.file.car.branch || facts.tickets.join(" ") !== u.file.car.tickets.join(" ")) return { why: "its saved slip names another car" };
	const dir = live.has(integrator) ? await d.checkout(integrator).catch(() => undefined) : undefined;
	if (!dir) return { why: `its integrator ${integrator} is not live, so its project's apps.json cannot be read`, missing: true };
	const checked = (d.check ?? slipRefusals)(u.slip, coordinator, dir);
	if (!Array.isArray(checked)) return { why: `its slip cannot be checked (${checked.unread})` };
	return checked.length ? { why: `its slip no longer passes train check: ${checked[0]!.replace(/^sb: /, "")}` } : undefined;
}

/**
 * The held cars of the book's start, looked at until none is left: `tick` resolves true once every one was taken back or returned. A car whose coordinator or integrator a look misses waits `AWAY_MS` for a second look; a broker that cannot be
 * asked decides nothing.
 */
export function rehydrator(d: RehydrateDeps): { tick(): Promise<boolean> } {
	const missed = new Map<Unconfirmed, number>(), waiting = new WeakMap<Unconfirmed, number>();
	return {
		async tick() {
			await d.book.restored;
			const held = d.book.heldCars();
			if (!held.length) return true;
			const ids = await d.sessions().catch(() => undefined);
			if (!ids) return false;
			const live = new Set(ids), now = d.now();
			for (const u of held) {
				const rule = d.book.restartRule(u);
				if (rule === "skip") continue;
				if (rule && "wait" in rule) {
					const since = waiting.get(u) ?? now;
					waiting.set(u, since);
					if (now - since >= AWAY_MS) d.book.holdForResend(u, rule.wait);
					continue;
				}
				waiting.delete(u);
				const found = rule ?? await verdict(d, u, live), why = found?.why;
				if (found && "missing" in found && found.missing && now - (missed.get(u) ?? (missed.set(u, now), now)) < AWAY_MS) continue;
				const receipt = u.file.states[0]!, label = u.file.car.tickets[0] ?? u.key;
				if (why === undefined) {
					const { life, forward } = riding(u);
					if (d.book.adopt(u, life, forward)) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "kept" });
					continue;
				}
				const reason = `the sb server restarted and did not take this car back: ${why}; send the slip to the tower again once it is right`.slice(0, REASON_CHARS);
				let file: CarFile;
				try { file = addState(u.file, { state: "returned", fields: { reason }, by: receipt.by, at: iso(now) }); } catch { continue; }
				if (d.book.adopt(u, { file, notice: u.told ?? { v: 1, states: {} }, ...(u.slip ? { slip: u.slip } : {}) })) d.log?.("cars-rehydrated", { project: u.project, car: label.slice(0, 40), outcome: "returned", why: why.slice(0, 120) });
			}
			return d.book.heldCars().length === 0;
		},
	};
}

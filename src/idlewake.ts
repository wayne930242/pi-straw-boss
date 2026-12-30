import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ARM_TEXT, HELD_ARM_TEXT } from "./moments.ts";
import { isLongLived } from "./duty.ts";
import { fieldsOf } from './headerfields.ts';
import { brought } from './waitparking.ts';
import { parkQueue, waitsInQueue } from "./queued.ts";
import type { Kit } from "./state.ts";
import type { Probe } from "./stillruns.ts";

// An idle wake: a main idle `idleMs` gets one message per idle period, once nothing of it runs. Coordinator, integrator, worker, and standing wakes run under auto mode too. The clock is the session's own: it sees each turn start and end, so the turn a wake starts is not counted as
// new work (the server's minute look could not tell them apart).

const LOOK_MS = 60_000;
export const ARM_MESSAGE = "straw-boss-arm", ARM_IDLE_MS = 2 * 3600_000;

/** The idle clock of one main: when its last turn settled, and whether this idle period had its wake (or the boss's no). */
export function idleClock(now: () => number, idleMs: number) {
	let since: number | undefined = now(), ended: number | undefined, busy = false, nudged: boolean | "early" = false, nudgeTurn = false;
	let before: { since?: number; ended?: number; nudged: boolean | 'early' } | undefined, capacity = false;
	return {
		/** A turn starts: one the wake did not start is new work, and opens a new idle period. */
		start() {
			before = { since, ended, nudged }; capacity = false;
			busy = true;
			if (nudgeTurn) nudgeTurn = false;
			else nudged = false;
		},
		/** The turn and its follow-ups ended: idle from now. */
		settle() {
			busy = false;
			if (capacity && before) ({ since, ended, nudged } = before);
			else ended = since = now();
			before = undefined;
		},
		input(notice: boolean) { if (!notice) before = undefined; else capacity = true; },
		/** A queue resets ordinary idle time, not the end of the turn ADE will judge once the queue clears. */
		queued() { since = now(); },
		/** On a resume the server knows the last turn end. Once we have seen a turn, check our clock too. */
		early(ms: number) { return !busy && !nudged && (ended === undefined || now() - ended >= ms); },
		/** Whether a wake is due. `away` (auto mode) stops the clock; it starts again when the boss is back. */
		due(away: boolean): boolean {
			if (away) return (since = undefined), false;
			if (busy) return false;
			since ??= now();
			return !nudged && now() - since >= idleMs;
		},
		dueAt: () => (since ?? now()) + idleMs,
		/** The wake went out: the turn it starts is its own, not new work. */
		sent(early = false) { nudged = early ? "early" : true; nudgeTurn = true; },
		/** The boss may steer the very turn that the early nudge started. */
		spoke() { if (nudged === "early") nudged = false; },
		/** Another reminder starts this turn. Keep this clock's own nudge or hold, if any. */
		ownTurn() { nudgeTurn = true; },
		/** The boss said not yet: no wake until the main has worked again. */
		hold() { nudged = true; },
	};
}

export interface WakeSpec {
	idleMs: number;
	/** Whether this main gets this wake (its kind). */
	eligible(): boolean;
	canPark?(): boolean;
	/** Nothing of it runs: the wake may go out. */
	ready(ctx: ExtensionContext): Promise<boolean>;
	/** Bring this same wake forward. Undefined keeps its ordinary schedule; false holds this look. */
	early?: { after: number; check(ctx: ExtensionContext): Promise<{ content: string; details: unknown } | false | undefined> };
	customType: string;
	/** A function: read at each wake (a held box words its wakes apart, docs/specs/2026-11-26-device-hold.md). */ text: string | (() => string);
	/** It goes out under auto mode too. */
	underAuto: boolean;
	/** It goes to a main a tower opened for a teammate's device too (a worker's, docs/specs/2026-11-26-ally-workers.md); the others never do. */
	forLink?: true;
}
export const idleWake = (now: () => number, spec: WakeSpec) => ({ ...spec, clock: idleClock(now, spec.idleMs) });
export type Wake = ReturnType<typeof idleWake>;

/** The wake of a standing main and a releaser: idle 2 hours with nothing armed (no boss_watch watch, monitor, loop, or subagent of its own; a read that fails counts as armed), told once per idle period to re-arm what it minds. */
export const armWake = (now: () => number, duty: () => string, probe: Pick<Probe, "strict">, held?: () => boolean) =>
	idleWake(now, { idleMs: ARM_IDLE_MS, eligible: () => isLongLived(duty()), ready: async () => !(await probe.strict()).length, customType: ARM_MESSAGE, text: () => (held?.() ? HELD_ARM_TEXT : ARM_TEXT), underAuto: true });

/** Looks once a minute (`cfg.idleLook` in a test): `first` before any wake (rotclose.ts: an old main that handed over gets none), then the first wake this main is eligible for. Returns the look. */
export function idleWakes({ pi, cfg, s, me, role, guiDir }: Kit, wakes: Wake[], first?: (ctx: ExtensionContext) => Promise<boolean>) {
	let ctx: ExtensionContext | undefined, stop: (() => void) | undefined, looking = false;
	const look = async () => {
		if (looking || !ctx) return;
		looking = true;
		try {
			if (await first?.(ctx)) return;
			if (role() !== "main" || s.isTrain || s.closing) return;
			const w = wakes.find((x) => x.eligible() && (x.forLink || !s.openedBy?.startsWith("link:")));
			if (!w || !ctx.isIdle() || ctx.hasPendingMessages()) return;
			const due = () => w.clock.due(!w.underAuto && s.autoOn()), early = () => w.early && !s.autoOn() && w.clock.early(w.early.after);
			if (!due() && !early()) return;
			if (w.canPark?.() ? parkQueue(guiDir, me(), s.file, cfg.now()).busy : waitsInQueue(guiDir, me(), s.file, cfg.now())) return w.clock.queued();
			// A queued answer or a whole turn can arrive while the probe awaits the server and Herdr.
			const c = ctx, message = early() ? await w.early!.check(c) : undefined;
			if (message === false || (!message && (!due() || !(await w.ready(c))))) return;
			if (ctx !== c || !c.isIdle() || c.hasPendingMessages() || !(message ? early() : due()) || s.closing || role() !== "main" || !w.eligible()) return;
			w.clock.sent(!!message);
			pi.sendMessage({ customType: w.customType, ...(message ?? { content: typeof w.text === "function" ? w.text() : w.text }), display: true }, { triggerTurn: true });
		} catch { /* the next look tries again */ } finally {
			looking = false;
		}
	};
	pi.on("session_start", (_e, c) => {
		ctx = c;
		stop?.();
		stop = (cfg.idleLook ?? ((fn) => ((t) => (t.unref?.(), () => clearInterval(t)))(setInterval(() => void fn(), LOOK_MS))))(look);
	});
	pi.on("session_shutdown", () => void (stop?.(), (stop = undefined), (ctx = undefined)));
	pi.on("agent_start", (_e, c) => void ((ctx = c), wakes.forEach((w) => w.clock.start())));
	pi.on('message_start', ({ message }) => {
		if (message.role !== 'custom' && message.role !== 'user') return;
		const notice = fieldsOf(brought({ ...message, type: 'custom_message' }))?.kind === 'capacity_notice';
		for (const w of wakes) w.clock.input(notice);
	});
	pi.on("agent_settled", (_e, c) => void ((ctx = c), wakes.forEach((w) => w.clock.settle())));
	return look;
}

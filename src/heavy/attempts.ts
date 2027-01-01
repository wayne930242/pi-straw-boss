import { attemptOf, type Reservation, reservations } from "../heavyinflight.ts";
import type { HeavyLog, HeavyRequest } from "../heavyslots.ts";

interface Bus { on(event: string, handler: (data: unknown) => void): unknown }
interface Session { getSessionId(): string; getSessionFile?(): string | undefined }
interface Call { toolCallId: string; toolName: string; parentToolCallId?: string }
type Attempt = NonNullable<ReturnType<typeof attemptOf>>;
type Lease = Extract<Reservation, { block: false }>;
interface Pending { lease?: Lease; wrapper?: string; parent?: string; monitor?: string }

/** The ledger announces the unwrapped input in its earlier tool_call handler. Only that call can consume it. */
export function checkFlights(bus: Bus | undefined, stateDir: string, now: () => number, log: HeavyLog, warnOrder: () => void) {
	const announced = new Map<string, Attempt>(), pending = new Map<string, Pending>(), running = new Map<string, Lease>();
	const reserve = reservations(stateDir, now, log), seen = new Set<string>(); // As in the ledger, never bind a replayed monitor start to a later call.
	// pi runs handlers in load order. Only a ledger loaded too late to read the original input sends todo:ready to this listener.
	let ledgerAfter = false, warned = false;
	bus?.on("todo:ready", () => { ledgerAfter = true; announced.clear(); });
	const rewritten = () => { if (ledgerAfter && !warned) { warned = true; warnOrder(); } };
	bus?.on("todo:attempt", raw => {
		const a = attemptOf(raw);
		if (a && !ledgerAfter) announced.set(a.toolCallId, a);
	});
	function read(call: Call, session: Session | undefined, command: unknown) {
		const a = announced.get(call.toolCallId);
		announced.delete(call.toolCallId);
		if (!a || a.command !== command || a.tool !== call.toolName || !session) return;
		try {
			if (a.session === session.getSessionId() && (!session.getSessionFile || a.sessionFile === session.getSessionFile())) return a;
		} catch { /* replaced session */ }
	}
	function start(call: Call, attempt: Attempt | undefined, req: HeavyRequest, wrapper?: string, signal?: AbortSignal) {
		const id = call.toolCallId, p: Pending = { wrapper, parent: call.parentToolCallId };
		const record = (lease?: Reservation) => {
			if (lease?.block) { pending.delete(id); return lease; }
			// Even a non-witnessed monitor can make another call's start ambiguous.
			if (lease || wrapper) { p.lease = lease; pending.set(id, p); }
			else pending.delete(id);
		};
		if (!attempt || req.bypass) return record();
		const claim = () => reserve(attempt, req), first = claim();
		if (!first || !("retry" in first)) return record(first);
		// Yield only to another remover's file operations, never to the owner's check or to a slot waiter.
		pending.set(id, p);
		return (async () => {
			for (const ms of [1, 4, 16, 64]) {
				await new Promise<void>(resolve => setTimeout(resolve, ms));
				if (pending.get(id) !== p) return first.retry;
				if (signal?.aborted) return record(first.retry);
				const next = claim();
				if (!next || !("retry" in next)) return record(next);
			}
			return record(first.retry); // a busy, compatible remover gives no execution or credit
		})();
	}
	function finish(id: string) {
		running.get(id)?.release();
		running.delete(id);
	}
	bus?.on("monitor:started", raw => {
		const { monitorId, command } = (raw ?? {}) as Record<string, unknown>;
		if (typeof monitorId !== "string" || !monitorId || typeof command !== "string" || seen.has(monitorId)) return;
		const matches = [...pending.values()].filter(p => p.wrapper === command && !p.monitor);
		if (matches.length) seen.add(monitorId);
		if (matches.length !== 1) {
			for (const p of matches) { p.lease?.release(); p.lease = undefined; }
			return;
		}
		const p = matches[0];
		if (p.lease) { running.set(monitorId, p.lease); p.monitor = monitorId; }
	});
	bus?.on("monitor:finished", raw => {
		const { monitorId: id, reason } = (raw ?? {}) as { monitorId?: unknown; reason?: unknown };
		if (typeof id === "string" && reason !== "displaced") finish(id); // displaced: another pi watches it now, and it may still run
	});
	function end(id: string, failed = false) {
		announced.delete(id);
		for (const [key, p] of pending) if (key === id || p.parent === id) {
			pending.delete(key);
			if (!p.monitor) p.lease?.release();
			else if (failed && key === id) finish(p.monitor);
		}
	}
	function clear(shutdown: boolean) {
		announced.clear();
		for (const p of pending.values()) if (!p.monitor) p.lease?.release();
		pending.clear();
		if (shutdown) {
			for (const id of running.keys()) finish(id);
			seen.clear();
		}
	}
	return { read, start, end, clear, rewritten };
}

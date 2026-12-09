import { totalmem } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { safeSession } from "./board.ts";
import { capDir, capTasksOf, DEFAULT_POINTS, memoryOver, nameKey, PRESSURE, type Pressure, WRITER_POINTS, readBudget, readDevice } from "./capacity.ts";
import { createQueue, isStarting, liveGrant, placeOf, type Queue, queueDir, type Ticket } from "./capqueue.ts";
import { createReservations, type Holder, type Reservations } from "./capres.ts";
import { dutyOfAgent } from "./duty.ts";
import { todosOf } from "./items.ts";
import { lineageHead } from "./pool/lineage.ts";
import { noteAdmitted } from "./host/jobenv.ts";
import { isTier, orderKey, type Tier } from "./priority.ts";
import { redText } from "./redwhy.ts";
import { createLog, type Log } from "./server/log.ts";
import { FILES } from "./server/record.ts";
import { snapshotScan } from "./todo.ts";

// Worker admission (docs/specs/2026-11-24-capacity.md, The cap). sb holds back no worker by count: on an attended device (the boss's own, who watches it) no budget gates a worker, and its
// `capacity.budget` only feeds the board and the capacity notices; there only full load does (docs/specs/2026-12-05-load-gate.md §2): while the device row reads red, a `worker` launch (or a `writer` on red memory readings) waits in the
// launch queue (capqueue.ts) for a grant, unless its todo is urgent, it is a train's own step, or the launching process is itself a subagent (delegation headroom). On an unattended device the device's points gate
// workers (a writer costs a quarter point) against `capacity.budget`, read from config.json at each admission (a change applies at once; none set: no cap, and no built-in figure). Scouts, planners, reviewers, and resumes are not workers and are never held.

const REGISTRY = Symbol.for("pi-subagents/runtime");

/** The names of the workers pi-herdr-agents runs for this process (its registry of the children it still waits on), or undefined when the registry cannot be read. */
function runningWorkers(weigh: (name: string) => number): number[] | undefined {
	const map = (globalThis as Record<symbol, { runningSubagents?: unknown } | undefined>)[REGISTRY]?.runningSubagents;
	if (!(map instanceof Map)) return undefined;
	return [...map.values()].flatMap((run: { agent?: string; name?: unknown } | null) => dutyOfAgent(run?.agent) === "worker" ? [run?.agent === "writer" ? WRITER_POINTS : weigh(String(run?.name ?? ""))] : []);
}

/** The device's capacity as the sb server last wrote it (capacity.ts `readDevice`): points in use, when the row was sampled, and the mains it sampled with their running workers; its level, since when, and the readings behind it. */
export interface Room { points: number; at?: number; mains?: readonly { session: string; workers?: readonly string[] }[]; /** The pool claims the row counts in use (review F002). */ pool?: { claims?: readonly { uid: string; by: string; points: number }[] }; unattended?: boolean; pressure?: Pressure | undefined; levelSince?: number; load1?: number; cores?: number; busyPct?: number; memPct?: number; swapGrowPct?: number; psiFull60?: number }
/** What the cap reads of the device: its fresh row, the reservations every main of it shares (capres.ts), this main's session id, the budget now, and whether a person is at it; the launch queue, the server log, and the clock. */
export interface DeviceSide { room(): Room | undefined; store: Reservations; session(): string | undefined; budget(): number | undefined; attended(): boolean; /** The lineage head of a claim's holder (pool/lineage.ts): a successor's launch takes over its predecessor's claim (review R2-F002). */ head?(by: string): string; queue?: Queue; log?(event: string, facts: Record<string, string | number>): void; now?(): number }
/** What the red gate knows of the launching session (§2.2): it is itself a subagent, its turn was started by the boss's input (its launches queue as `high` at least), it is a train. */
export interface Admission { delegated?: boolean; bossTurn?(): boolean; train?(): boolean; /** A subagent's own tier (its SB_TIER): its own launches carry at least it, since its parent waits on them. */ tier?: Tier }

// A worker starts while the points in use, the points the device's reservations hold (launches of any main that no row shows yet), and its own fit the budget. Its reservation is written
// before the row and the sum are read, so two mains that launch at once see each other. The server samples only the mains of its own Herdr slot: a main the row does not list (another slot,
// not sampled yet) or any main while no fresh row exists still reserves device-wide, and adds its own running workers from its registry, which no row counts, in place of its own launched reservations.
/** The device row, reservations, and budget of the state folder `stateDir`, for the main whose session id `me` gives; `attended` says whether a person is at the device (the link's policy). */
export const deviceRoom = (stateDir: string, me: () => string | undefined, attended: () => boolean): DeviceSide => {
	const dir = capDir(join(stateDir, "board"));
	let log: Log | undefined; // the primary sb server's log, which the capacity watch writes too
	return { room: () => readDevice(dir, Date.now()), store: createReservations(dir, Date.now), session: me, budget: () => readBudget(stateDir), attended, head: (by) => lineageHead(stateDir, by), queue: createQueue(queueDir(dir)), log: (event, facts) => (log ??= createLog(join(stateDir, FILES.log))).line(event, facts) };
};
/** A subagent's own `worker` launches (§2.2, delegation headroom): never held, since its own launch was admitted and its parent waits on it; each at an attended device's red is logged `admit-delegated`. */
export function registerDelegated(pi: Pick<ExtensionAPI, "on">, stateDir: string, child: string | undefined, tier?: string): void {
	const cap = createWorkerCap(deviceRoom(stateDir, () => child, () => true), { delegated: true, ...(isTier(tier) ? { tier } : {}) }); // the row says whether the device is attended
	pi.on("tool_call", (event) => void cap.admit(event.toolCallId, event.input, undefined, event.toolName));
}
const MIN = 60_000, tierRank = { low: 1, normal: 2, high: 3, urgent: 4 } as const;
const raise = (tier: Tier, to: Tier | undefined): Tier => (to && tierRank[to] > tierRank[tier] ? to : tier);
const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 >= 11 && n % 100 <= 13 ? 0 : n % 10] ?? "th"}`;
const todos = (ids: readonly number[]) => (ids.length === 1 ? `todo #${ids[0]} is` : `todos ${ids.slice(0, -1).map((n) => `#${n}`).join(", ")} and #${ids.at(-1)} are`);
/** The refusal at red: the level with since when, the readings that hold it with their figures and how it clears (redwhy.ts), the ticket's place and the queue's size, and the open prerequisites (`blockers`) it waits on, which no grant passes (review RV-F001). */
function fullLoad(r: Room, t: Ticket, place: number, size: number, now: number, blockers: readonly number[]): string {
	return `sb: this computer is under full load (red${r.levelSince !== undefined ? ` for ${Math.max(0, Math.floor((now - r.levelSince) / MIN))} min` : ""}). ${redText(r, totalmem())} The launch of «${t.name || "unnamed"}» (${t.tier}) waits as ${ordinal(place)} of ${size}.${blockers.length ? ` It starts only after ${todos(blockers)} done; finish ${blockers.length === 1 ? "it" : "them"} or removeBlockedBy, then call subagent again.` : ""} Do other work; sb sends a grant when it may start, then call subagent again with the same name, or subagent_cancel with that name to withdraw it.`;
}
/** The row shows a launch: it lists the main's session with a running worker of the launch's (folded) name. */
const shows = (r: Room, h: Holder) => (h.worker.startsWith("pool:") ? (r.pool?.claims ?? []).some((c) => `pool:${c.uid}` === h.worker) : h.self ? h.session !== "" && (r.mains ?? []).some((m) => m.session === h.session) : h.worker !== "" && (r.mains?.find((m) => m.session === h.session)?.workers ?? []).some((w) => nameKey(w) === h.worker));
const sum = (xs: readonly number[]) => xs.reduce((n, x) => n + x, 0);
const pts = (n: number) => Math.round(n * 100) / 100;

/**
 * The admission both a main's `subagent` call and the box's worker door (server/workerally.ts) run: a reservation of `need` for `who` is written first, then the row and the other reservations are read, and it stays when
 * all of it fits `budget`. `own`: weights of workers of a main no row lists yet, which its registry counts in place of its own launched reservations. Throws when the reservation cannot be written.
 */
export function admitPoints(device: Pick<DeviceSide, "room" | "store" | "head">, budget: number, need: number, who: Holder, own?: number[], item?: string): { id: string } | { refusal: string; used: number; held: number } {
	const id = device.store.add(need, who);
	try {
		const r = device.room(); // read after the reservation is published
		// The launch of a claimed pool task takes over the points the row counts for that claim (review F002).
		const credit = item ? (r?.pool?.claims ?? []).filter((c) => c.uid === item && (device.head?.(c.by) ?? c.by) === who.session).reduce((n, c) => n + c.points, 0) : 0;
		const used = Math.max(0, (r?.points ?? 0) - credit) + sum(own ?? []);
		const held = sum(device.store.live(r?.at ?? -Infinity, (h) => r !== undefined && shows(r, h)).filter((x) => x.id !== id && !(own && !who.self && x.session === who.session && x.launched)).map((x) => x.points));
		if (used + held + need <= budget) return { id };
		device.store.drop(id);
		return { refusal: `the device runs ${pts(used)} of its ${budget} capacity points, ${pts(held)} more held by launches it does not count yet`, used, held };
	} catch (error) {
		try { device.store.drop(id); } catch { /* it expires */ }
		throw error;
	}
}

/** A pool claim's reservation (docs/specs/2026-12-02-todo-pool.md §7): on an unattended device with a budget, the claimed task's points held under `pool:<uid>` until its launch takes them over; the admission's refusal, or none. */
export function claimReservation(device: DeviceSide, points: number, uid: string): string | undefined {
	const budget = device.budget();
	if (device.attended() || budget === undefined) return undefined;
	const got = admitPoints(device, budget, points, { session: device.session() ?? "", worker: `pool:${uid}` });
	if ("refusal" in got) return `${got.refusal}: this item needs ${points}`;
	try { device.store.launched(got.id); } catch { /* it expires */ } // a row that lists the claim counts its points: the reservation retires then (review R2-F003)
	return undefined;
}
export function createWorkerCap(device?: DeviceSide, side: Admission = {}) {
	/** Worker calls admitted whose tool has not returned yet, each with its reservation's id; and those that take a queued ticket once they start. */
	const admitted = new Map<string, string>(), starting = new Map<string, string>();
	const mark = (id: string, at?: number) => { try { device?.queue?.mark(id, at); } catch { /* the mark lapses */ } };
	const snapshotOf = snapshotScan();
	/** The `metadata.points` of the main's own open todo whose `owner` is the subagent's `name` (read as capfill.ts reads the list), as the board's headroom weighs a ready todo; 1 without one. */
	const weight = (name: unknown, branch?: () => readonly unknown[]): number => {
		if (typeof name !== "string" || !name.trim() || !branch) return DEFAULT_POINTS;
		let list: readonly unknown[] = [];
		try { list = branch(); } catch { /* a replaced session's context throws: no todo */ }
		const mine = (todosOf(snapshotOf(list)) ?? []).filter((t) => t.status !== "completed" && t.owner !== undefined && nameKey(t.owner) === nameKey(name));
		return (mine.find((t) => t.status === "in_progress") ?? mine[0])?.points ?? DEFAULT_POINTS;
	};
	/** A launch's `item` as a todo uid: a uid as it is, a `<session8>#<id>` ref through the main's own list (review F002). */
	const uidOf = (item: unknown, branch?: () => readonly unknown[]): string | undefined => {
		if (typeof item !== "string") return undefined;
		const ref = /#(\d+)$/.exec(item);
		if (!ref) return item;
		let list: readonly unknown[] = [];
		try { list = branch?.() ?? []; } catch { /* no list */ }
		return (todosOf(snapshotOf(list)) ?? []).find((t) => t.id === Number(ref[1]))?.uid;
	};
	/** The launch's todo in the main's whole ledger (by `item`, else the open todo its `name` owns): its effective tier (its own, or the highest of the todos that wait on it, priority.ts), its points, its uid, its open prerequisites transitively, and the direct ones (`blockers`). */
	type Launch = { tier: Tier; points: number; todo?: number; uid?: string; needs: number[]; blockers: number[] };
	const launchOf = (name: unknown, item: unknown, branch?: () => readonly unknown[]): Launch => {
		let list: readonly unknown[] = [];
		try { list = branch?.() ?? []; } catch { /* no list */ }
		const open = capTasksOf(snapshotOf(list)).filter((t) => t.status !== "completed"), byId = new Map(open.map((t) => [t.id, t])), uid = uidOf(item, branch);
		const mine = open.filter((t) => typeof name === "string" && t.owner !== undefined && nameKey(t.owner) === nameKey(name)), todo = (uid ? open.find((t) => t.uid === uid) : undefined) ?? mine.find((t) => t.status === "in_progress") ?? mine[0];
		if (!todo) return { tier: "normal", points: DEFAULT_POINTS, needs: [], blockers: [] };
		const needsOf = (id: number) => (byId.get(id)?.blockedBy ?? []).filter((p) => byId.has(p)), needs = new Set<number>(), stack = needsOf(todo.id);
		while (stack.length && needs.size < 50) { const n = stack.pop()!; if (n !== todo.id && !needs.has(n)) (needs.add(n), stack.push(...needsOf(n))); }
		const { ranks } = orderKey(open.map((t) => ({ id: String(t.id), queuedAt: 0, ...(t.tier ? { tier: t.tier } : {}) })), open.flatMap((t) => needsOf(t.id).map((p) => [String(t.id), String(p)] as const)));
		return { tier: ranks.get(String(todo.id))?.tier ?? "normal", points: todo.points ?? DEFAULT_POINTS, todo: todo.id, ...(todo.uid ? { uid: todo.uid } : {}), needs: [...needs], blockers: needsOf(todo.id).filter((n) => n !== todo.id).sort((a, b) => a - b) };
	};
	/** The attended device's red gate (docs/specs/2026-12-05-load-gate.md §2): green, amber, or no fresh row passes; so do the exempt; a grant passes once; the rest queues. A ticket that cannot be written fails open. */
	const atRed = (toolCallId: string, agent: string, givenName: unknown, f: Launch, tier: Tier): { block: true; reason: string } | undefined => {
		const r = device!.room(), q = device!.queue, now = device!.now?.() ?? Date.now(), me = device!.session() ?? "", name = typeof givenName === "string" ? givenName : "", red = r?.pressure === "red" && !r.unattended && (agent !== "writer" || memoryOver(r, PRESSURE.redOut));
		if (side.delegated) return void (red && device!.log?.("admit-delegated", { session: me, name: name.slice(0, 120) }));
		if (!safeSession(me)) return undefined; // no ticket can carry this session's id: fail open (review RV-F005)
		let had: Ticket | undefined;
		try { had = q?.find(me, name); } catch { /* unreadable: none */ }
		// The ticket of this name is marked starting, which the server leaves alone, and goes once the launch starts (review RV-F004).
		const pass = () => void (had && (starting.set(toolCallId, had.id), mark(had.id, now)));
		if (!red) return pass();
		if (f.tier === "urgent" || side.train?.() || !q) return pass();
		// A grant is checked again at each call: a launch of that name already starting does not pass on it twice, and a todo that gained an open prerequisite since queues (#292).
		if (had && liveGrant(had, now) && (isStarting(had, now) || [...starting.values()].includes(had.id))) return { block: true, reason: `sb: «${had.name}» is already starting on its grant; wait for that launch's result before calling subagent with this name again.` };
		if (had && liveGrant(had, now) && !f.needs.length) return pass();
		let got: ReturnType<Queue["add"]>;
		try { got = q.add({ session: me, name, tier, points: f.points, ...(f.todo !== undefined ? { todo: f.todo } : {}), needs: f.needs }); } catch (error) { return void device!.log?.("admit-error", { text: (error as Error).message.slice(0, 200) }); }
		if (got.created) device!.log?.("admit-queued", { id: got.ticket.id, tier: got.ticket.tier, points: got.ticket.points, session: me });
		const { place, size } = placeOf(q.all(), got.ticket.id, now);
		return { block: true, reason: fullLoad(r, got.ticket, place, size, now, f.blockers) };
	};
	return {
		/**
		 * pi's `tool_call` for `subagent` (`tool`; any other tool, a resume among them, passes): on an attended device at red, a refusal with a ticket in the launch queue; on an unattended device with a budget, a refusal
		 * when `input.agent` is a worker the device's points leave no room for. `branch`: the main's session entries, for the todo's weight and tier.
		 */
		admit(toolCallId: string, input: unknown, branch?: () => readonly unknown[], tool = "subagent"): { block: true; reason: string } | undefined {
			const { agent, name, item: given } = (input ?? {}) as { agent?: unknown; name?: unknown; item?: unknown };
			if (tool !== "subagent" || typeof agent !== "string" || dutyOfAgent(agent) !== "worker") return undefined;
			// The launch's effective tier, high at least in a turn the boss started (D5 A), and in a subagent at least its own: its ticket's at red, and its launch script's SB_TIER and SB_TODO (load-gate §5).
			const f = launchOf(name, given, branch), tier = raise(raise(f.tier, side.bossTurn?.() ? "high" : undefined), side.tier);
			if (typeof name === "string") noteAdmitted(name, tier, f.uid);
			if (!device) return undefined;
			if (side.delegated || device.attended()) return atRed(toolCallId, agent, name, f, tier);
			const budget = device.budget();
			if (budget === undefined) return undefined;
			const me = device.session() ?? "", need = agent === "writer" ? WRITER_POINTS : weight(name, branch), item = uidOf((input as { item?: unknown }).item, branch);
			// A launch of a pool claim's task takes over the claim's reservation: the claim's goes, the launch's is written in its place, so the points are held once.
			if (typeof item === "string") for (const r of device.store.live(-Infinity, () => false)) if ((device.head?.(r.session) ?? r.session) === me && r.worker === `pool:${item}`) device.store.drop(r.id);
			let got: ReturnType<typeof admitPoints>;
			try {
				const listed = device.room()?.mains?.some((m) => m.session === me), own = listed ? undefined : runningWorkers(w => weight(w, branch)); // no row counts this main's workers: its registry does
				got = admitPoints(device, budget, need, { session: me, worker: typeof name === "string" ? nameKey(name) : "" }, own, typeof item === "string" ? item : undefined);
			} catch (error) {
				return { block: true, reason: `sb: the device's capacity reservation could not be written (${(error as Error).message}): no worker starts until it can.` };
			}
			if ("refusal" in got) return { block: true, reason: `sb: ${got.refusal}: this worker needs ${need}. Wait for a result, then dispatch the next; a scout, a planner, or a reviewer may run now.` };
			admitted.set(toolCallId, got.id);
			return undefined;
		},
		/** pi's `tool_result` for `subagent`: the launch ended, and the registry holds the worker if it started. A reservation stays for a launch that returned, and goes for one that failed. */
		ran(toolCallId: string, failed = false): void {
			const id = admitted.get(toolCallId), ticket = starting.get(toolCallId);
			admitted.delete(toolCallId);
			starting.delete(toolCallId);
			if (ticket !== undefined && failed) mark(ticket); // the ticket waits on, its grant with it
			else if (ticket !== undefined) try { device?.queue?.remove(ticket); device?.log?.("admit-started", { id: ticket }); } catch { /* a grant left unused returns to the queue */ }
			if (id !== undefined && device) try { if (failed) device.store.drop(id); else device.store.launched(id); } catch { /* it expires */ }
		},
		/** The turn ended: every call of it has run, or was blocked by another extension, which leaves no result: its reservation goes. */
		settle(): void {
			for (const id of admitted.values()) if (device) try { device.store.drop(id); } catch { /* it expires */ }
			admitted.clear();
			for (const id of starting.values()) mark(id); // a launch that never ran: its ticket and grant wait on
			starting.clear();
		},
	};
}

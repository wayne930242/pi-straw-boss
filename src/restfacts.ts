import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { PAUSE_EVENT, pauseOf } from "./capacity.ts";
import { loopsOf } from "./loopnext.ts";
import { goalWake, replyDue, restoredJobs } from "./restpending.ts";
import type { Bus } from "./owners.ts";
import { type Hold, HOLDS, type Loops, type RestWire, standing, type Task, WAIT_TEXT } from "./rest.ts";
import { HELD_EVENT, readSnoozes } from "./snooze.ts";
import { handedLine, ridingLinks } from "./todo/handed.ts";
import { CHANGED_EVENT, untilOf } from "./todoledger.ts";

// What only the session knows of why it rests (rest.ts `RestWire`), for its bridge to send: when its last turn ended, its loops, its todos in short, what is snoozed, and a quota pause. Runs in every session with a pane, subagents included.
// It has no timer of its own: the bridge asks it with the look it takes every 2 s, and the loop file is read only when it changed or its time has passed.

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Every todo of a snapshot as the rule reads it; undefined for a snapshot without a list. */
export function tasksOf(snapshot: unknown): Task[] | undefined {
	if (snapshot === undefined) return []; // the session never made a list
	const tasks = obj(snapshot) ? snapshot.tasks : undefined;
	if (!Array.isArray(tasks)) return undefined;
	return tasks.flatMap((t): Task[] => {
		if (!obj(t) || typeof t.id !== "number" || typeof t.subject !== "string" || !["pending", "in_progress", "completed"].includes(t.status as string)) return [];
		const md = obj(t.metadata) ? t.metadata : {}, waitsOn = typeof md.waitsOn === "string" ? md.waitsOn.trim() : "", until = untilOf(md.until), handed = handedLine(t);
		return [{ id: t.id, subject: t.subject, status: t.status as string, ...(Array.isArray(t.blockedBy) ? { blockedBy: t.blockedBy.filter(Number.isSafeInteger) } : {}), ...(waitsOn ? { waitsOn } : {}), ...(until !== undefined ? { until } : {}), ...(ridingLinks(t).length ? { riding: true } : {}), ...(handed ? { handed } : {}) }];
	});
}
/** When the newest message of a branch was written: the end of the last turn of a session that starts at rest. */
function lastSaid(entries: readonly unknown[]): number | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i] as { type?: unknown; timestamp?: unknown } | null;
		if (e?.type === "message") return ((at) => (Number.isFinite(at) ? at : undefined))(Date.parse(String(e.timestamp)));
	}
	return undefined;
}

export interface RestDeps {
	/** pi-todo-monitor's folder. */ loopsDir: string;
	/** A rotation, handover or reload is scheduled or underway. */ moving?(): boolean;
	/** pi's own id of the session, which names the loop file; a subagent's differs from the key the net knows it by. */ session(): string | undefined;
	/** The branch; undefined when it cannot be read. */ branch(): readonly unknown[] | undefined;
	/** The newest todo snapshot of a branch, the same object while the list did not change. */ snapshot(entries: readonly unknown[]): unknown;
	idle(): boolean;
	/** How many subagents this session's host runs. */ kids(): number;
	/** It handed its work over: its list is its successor's. */ gone(): boolean;
	now?(): number;
}

export function trackRest(bus: Bus, d: RestDeps) {
	const now = d.now ?? Date.now;
	let turn = false, stuck = false, stale = true, end: number | undefined, paused: number | undefined, holds: Hold[] = [], said = "";
	let sig: string | undefined, file: unknown, loops: Loops | undefined, seen: { snapshot: unknown; gone: boolean; tasks?: Task[] } | undefined, stand: ReturnType<typeof standing<Task>> | undefined;
	let goal: Loops | undefined, reply: number | undefined, restored: Set<string> | undefined, restoring: "look" | "settle" | undefined, started: number | undefined;
	const offs = [
		// The monitor package may run after this listener. Read its committed custody on the next look.
		bus.on("todo-monitor:transfer", (v) => {
			if (obj(v) && v.v === 1 && ((v.op === "claim" && v.to === d.session()) || (v.op === "abort" && v.from === d.session()))) restoring = "look";
		}),
		bus.on("monitor:finished", (v) => { if (obj(v) && typeof v.monitorId === "string") restored?.delete(v.monitorId); }),
		bus.on(CHANGED_EVENT, () => void (stale = true)),
		bus.on(PAUSE_EVENT, (v) => { const p = pauseOf(v, now()); if (p) paused = p.state === "paused" ? p.pause.until : undefined; }),
		bus.on(HELD_EVENT, (v) => { if (obj(v)) [holds, paused] = [readSnoozes(v.snoozes).map(({ at, until, todo, watch }) => ({ at, until, ...(todo !== undefined ? { todo } : {}), ...(watch !== undefined ? { watch } : {}) })), typeof v.paused === "number" ? v.paused : undefined]; }),
	];
	const readLoops = () => {
		const id = d.session();
		if (!id || !safeSession(id)) return void ([sig, loops] = [undefined, undefined]);
		const path = join(d.loopsDir, `loops-${id}.json`);
		try {
			const s = statSync(path, { throwIfNoEntry: false }), next = s ? `${path}:${s.ino}:${s.mtimeMs}:${s.size}` : `${path}:none`;
			if (next !== sig) [file, sig] = [s ? JSON.parse(readFileSync(path, "utf8")) : { loops: [] }, next];
			else if (loops && (loops.at ?? Infinity) > now()) return;
			loops = loopsOf(file, now());
		} catch { [sig, loops] = [undefined, undefined]; } // a file being written, or not JSON: not known until it reads
	};
	const readTodos = () => {
		const gone = d.gone();
		if (!stale && seen?.gone === gone && Math.min(stand?.due ?? Infinity, reply ?? Infinity) > now()) return;
		const entries = d.branch();
		if (!entries) return void (seen = stand = goal = reply = undefined);
		stale = false;
		goal = goalWake(entries);
		reply = replyDue(entries, now());
		const snapshot = gone ? undefined : d.snapshot(entries);
		if (!seen || seen.snapshot !== snapshot) seen = { snapshot, gone, tasks: tasksOf(snapshot) };
		seen.gone = gone;
		stand = seen.tasks && standing(seen.tasks, now());
	};
	const wire = (): RestWire => {
		const first = stand?.held.find((h) => h.on !== undefined || h.at !== undefined), free = new Set(stand?.free.map((t) => t.id)), held = holds.filter((h) => h.until > now() && (h.todo === undefined || free.has(h.todo))).slice(0, HOLDS), kids = d.kids();
		const at = Math.min(loops?.at ?? Infinity, goal?.at !== undefined && goal.at > now() ? goal.at : Infinity);
		const wakes = (loops?.n ?? 0) + (goal?.n ?? 0);
		return {
			...(started !== undefined ? { started } : {}),
			...(seen && Number.isSafeInteger(reply ?? 0) ? { replyUntil: reply ?? 0 } : {}),
			...(turn || d.moving?.() ? { turn: true } : {}), ...(end !== undefined ? { end } : {}),
			...(!restored || restored.size || restoring || !goal || !loops || reply !== undefined ? { uncertain: true } : {}),
			...(wakes || (loops && goal) ? { loops: { n: wakes, ...(Number.isFinite(at) ? { at } : {}) } } : {}),
			...(stand ? { todo: { open: stand.open, free: stand.free.length, ...(first ? { wait: { ...(first.on !== undefined ? { on: first.on.slice(0, WAIT_TEXT) } : {}), ...(first.at !== undefined ? { at: first.at } : {}) } } : {}) } } : {}),
			...(held.length ? { held } : {}), ...(paused !== undefined && paused > now() ? { paused } : {}), ...(kids ? { kids } : {}),
		};
	};
	const settled = () => {
		[turn, end, stale] = [false, now(), true];
		if (restoring === "settle") restoring = "look";
	};
	return {
		wire,
		start(created?: string) {
			const at = Date.parse(created ?? "");
			started = Number.isFinite(at) ? at : undefined;
			[turn, stuck, stale, holds, paused, sig, seen, stand] = [false, false, true, [], undefined, undefined, undefined, undefined];
			end = lastSaid(d.branch() ?? []);
			[restoring, loops, goal, reply] = ["look", undefined, undefined, undefined];
		},
		began() { [turn, stuck, paused] = [true, false, undefined]; },
		/** The todo list may have changed. */
		touched() { stale = true; },
		settled,
		/** Reads what may have changed; true when what the bridge would send differs from the last time it asked. */
		look(): boolean {
			// A pi that never said the run settled: at rest for two looks, it has.
			if (turn && d.idle()) stuck ? settled() : (stuck = true);
			else stuck = false;
			if (restoring === "look") {
				restored = restoredJobs(d.loopsDir, d.session());
				restoring = restored === undefined ? "settle" : undefined;
			}
			readLoops();
			readTodos();
			const next = JSON.stringify(wire());
			return next !== said && Boolean((said = next));
		},
		off: () => offs.forEach((off) => off()),
	};
}

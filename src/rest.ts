import type { Place } from "./lineforecast.ts";
import { deadline, NO_RETURN, untilOf } from "./todo/deadline.ts";

// Why an agent rests (docs/specs/2026-12-24-ade.md §4, "Why an agent rests"): one rule for mains, workers and subagents, from facts, worked out by the server (restnet.ts). The page only says and draws the result.
// Pure and free of Node, since the page reads the open agent's todos by the same rule the session counts them by.

/** An agent at rest this long, with work it could go on with, has stopped. */
export const STOP_MS = 5 * 60_000;
export type Reason = "lapsed" | "inherited" | "memory" | "you" | "stopped" | "watch" | "wake" | "line" | "wait" | "using" | "none";
/** Whom or what: `key` only when a live unit of the net has the name. */
export interface Named { who?: string; key?: string }
/** The record a unit carries in the snapshot; none while it works without a question for the boss, and none when the reason is not known. `stopped` counts from `end`: until STOP_MS after it the agent has just stopped (`restNow`). */
export interface Rest extends Named {
	why: Reason;
	/** you: where the boss answers. */ answer?: "terminal" | "conversation" | "card";
	/** stopped: when its last turn ended. */ end?: number;
	/** A late first sighting: give the main one idle look before showing the stop. */ nudgeUntil?: number;
	/** wake: the next look. watch: that too, when there is one. wait: until when. */ at?: number;
	/** stopped: the todos it can go on with. line: its place. */ n?: number;
	/** The resource-line entry in this same snapshot, for the open sheet's forecast. */ entry?: string;
	/** watch: since when, for a `boss_watch` (a monitor's own record says it). */ since?: number;
	/** wake: a quota pause ends then. */ quota?: true;
	/** Its snoozed todos, which it could go on with otherwise. */ off?: number[];
}
export interface Loops { n: number; /** The next time one fires; none when all wait for an event. */ at?: number }
export interface Wait extends Named { at?: number }
/** What is known of an agent. A field that is absent where it says so could not be read. */
export interface Facts {
	you?: boolean; lapsed?: boolean; turn?: boolean; uncertain?: boolean;
	/** A missing fact the sheet can explain, unless a known wait already accounts for the rest. */ missing?: "inherited" | "memory";
	/** When its last turn ended; absent: not known. */ end?: number;
	/** Absent: not known. `free`: open, not blocked, waiting for nobody, not snoozed. */ todo?: { open: number; free: number; wait?: Wait };
	monitor?: boolean;
	/** Its `boss_watch` watches; absent: not known. */ watches?: readonly (Named & { since?: number })[];
	/** Absent: not known. */ loops?: Loops;
	/** The subagents that have not ended. */ kids: readonly Named[];
	/** Its places in the resource lines, the nearest first; absent: not known. */ places?: readonly Place[];
	/** When its quota pause ends. */ paused?: number;
}

/** The reason, highest first: you, stopped, line, watch, wake, wait, nothing. Undefined when it cannot be told: never "stopped" from a fact that is missing. */
export function restOf(f: Facts, now: number): Rest | "you" | "turn" | undefined {
	if (f.you) return "you";
	if (f.turn) return "turn";
	if (f.lapsed) return { why: "lapsed" }; // unknown in the list; only the sheet explains why
	const { todo, watches, loops, places } = f, paused = f.paused !== undefined && f.paused > now ? f.paused : undefined, known = Boolean(!f.missing && !f.uncertain && todo && watches && loops && places);
	const quiet = !f.monitor && !watches?.length && !loops?.n && !places?.length && !f.kids.length && paused === undefined;
	if (known && quiet && todo!.free > 0) return f.end === undefined ? undefined : { why: "stopped", end: f.end, n: todo!.free };
	const at = paused ?? loops?.at, next = at === undefined ? {} : { at }, queued = places?.find((p) => p.at === "waiting");
	// A turn run often waits inside the very monitor that would otherwise hide its place.
	if (queued) return { why: "line", who: queued.line, ...(queued.place === undefined ? {} : { n: queued.place }), ...(queued.entry ? { entry: queued.entry } : {}) };
	if (f.monitor) return { why: "watch", ...next };
	if (watches?.length) return { why: "watch", ...watches[0], ...next };
	if (at !== undefined) return { why: "wake", at, ...(paused !== undefined ? { quota: true } : {}) };
	if (loops?.n) return { why: "watch" }; // only an event wakes it, and that has no time
	if (f.kids.length) return { why: "wait", ...f.kids[0] };
	if (todo && todo.open > 0 && todo.free === 0 && todo.wait) return { why: "wait", ...todo.wait };
	if (places?.length) return { why: "using", who: places[0]!.line };
	if (!known) return f.missing ? { why: f.missing } : undefined;
	return todo!.open ? { why: "wait" } : { why: "none" };
}

/** The page can show a missed nudge even when no further snapshot arrives. */
export const stopAt = (r: Rest) => Math.max(r.end! + STOP_MS, r.nudgeUntil ?? 0);
export const restNow = (r: Rest | undefined, now: number): Reason | "just" | "unknown" => (!r ? "unknown" : r.why === "stopped" && now < stopAt(r) ? "just" : r.why);

/** What the rule reads of a todo. */
export interface Task { id: number; subject: string; status: string; blockedBy?: readonly number[]; waitsOn?: string; until?: string | number; riding?: boolean; handed?: string }
/** Why a todo cannot go on: what it, or the todo in front of it, waits for (`on`), or until when. */
export interface Block { on?: string; at?: number }
export interface Held<T> extends Block { task: T }
/** The open todos of a list, those that can go on now and those that cannot. A blocker the list no longer holds blocks nothing; one handed over blocks until its work landed. `due`: when the first of them is free by time alone. */
export function standing<T extends Task>(list: readonly T[], now: number): { open: number; free: T[]; held: Held<T>[]; due?: number } {
	const byId = new Map(list.map((t) => [t.id, t]));
	const later = (t: Task) => {
		const at = deadline(typeof t.until === "number" ? t.until : untilOf(t.until), t.waitsOn);
		return at !== undefined && at > now ? at : undefined;
	};
	const block = (t: Task, seen: ReadonlySet<number>): Block | undefined => {
		const at = later(t);
		if (at !== undefined) return { ...(t.waitsOn ? { on: t.waitsOn } : {}), ...(at === NO_RETURN ? {} : { at }) };
		for (const id of t.blockedBy ?? []) {
			const b = byId.get(id);
			if (!b || (b.status === "completed" && !b.riding)) continue;
			if (b.riding) return b.handed ? { on: b.handed } : {};
			return seen.has(id) ? {} : (block(b, new Set([...seen, id])) ?? { on: b.subject });
		}
		return undefined;
	};
	const open = list.filter((t) => t.status !== "completed"), free: T[] = [], held: Held<T>[] = [];
	for (const task of open) {
		const why = block(task, new Set([task.id]));
		why ? held.push({ task, ...why }) : free.push(task);
	}
	const due = open.flatMap((t) => later(t) ?? []).filter((at) => at !== NO_RETURN);
	return { open: open.length, free, held, ...(due.length ? { due: Math.min(...due) } : {}) };
}

export interface Names { units: readonly { key: string; name: string; /** The uid of its todo in progress. */ doing?: string }[]; items?: readonly { id: string; subject: string }[] }
const only = <T>(list: readonly T[]) => (list.length === 1 ? list[0] : undefined);
/** What a wait names, in words: the agent, the pool item, the ticket or the train behind its first link, or its own text. A link nobody here can name gives nothing, never its code. */
export function named(text: string, { units, items = [] }: Names): Named {
	const [, kind, ref] = /^(todo|item|ticket|train|release|car|monitor|loop):(\S+)/.exec(text.trim()) ?? [], unit = (u?: Names["units"][number]): Named => (u ? { who: u.name, key: u.key } : {});
	if (text.trim() === "timer") return {}; // a wait for its `until` alone
	if (!kind || !ref) return { who: text.trim(), ...((u) => (u ? { key: u.key } : {}))(only(units.filter((u) => u.name === text.trim()))) };
	if (kind === "todo") return unit(only(units.filter((u) => (ref.includes("#") ? u.key.startsWith(ref.split("#")[0]!) : u.doing === ref))));
	if (kind === "item") return ((i) => (i ? { who: i.subject } : {}))(items.find((i) => i.id === ref));
	return kind === "ticket" || kind === "train" || kind === "release" ? { who: ref } : {};
}

/** A snooze of a todo that could go on, or of the whole main (no `todo`): snooze.ts. */
export interface Hold { at: number; until: number; todo?: number; watch?: string }
/** What a successor needs from this session. Absent on an older bridge or an unreadable branch. */
export interface ReplyWindow {
	/** Session creation, not the last reload. */ started?: number;
	/** Last possible reply on this branch. Zero: none. */ replyUntil: number;
}
/** What the session itself knows, sent with its dialogs (restfacts.ts, bridge.ts). `loops` and `todo` are absent when they could not be read. */
export interface RestWire extends Partial<ReplyWindow> { /** A silent restore or a reply we cannot confirm. */ uncertain?: true; turn?: true; end?: number; loops?: Loops; todo?: { open: number; free: number; wait?: Block }; held?: Hold[]; paused?: number; /** The subagents its host runs. */ kids?: number }
export const WAIT_TEXT = 120, HOLDS = 20;
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const opt = (v: unknown) => v === undefined || whole(v);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** What the hub keeps of a bridge's word: known fields in shape, or nothing at all, which is "not known". */
export function wireOf(v: unknown): RestWire | undefined {
	if (!obj(v) || (v.uncertain !== undefined && v.uncertain !== true) || !opt(v.started) || !opt(v.replyUntil) || !opt(v.end) || !opt(v.paused) || !opt(v.kids) || (v.turn !== undefined && v.turn !== true)) return undefined;
	const { loops, todo, held } = v as unknown as RestWire;
	if (loops !== undefined && !(obj(loops) && whole(loops.n) && opt(loops.at))) return undefined;
	const wait = obj(todo) ? todo.wait : undefined;
	if (todo !== undefined && !(obj(todo) && whole(todo.open) && whole(todo.free) && (wait === undefined || (obj(wait) && opt(wait.at) && (wait.on === undefined || typeof wait.on === "string"))))) return undefined;
	if (held !== undefined && !(Array.isArray(held) && held.length <= HOLDS && held.every((h) => obj(h) && whole(h.at) && whole(h.until) && opt(h.todo) && (h.watch === undefined || typeof h.watch === "string")))) return undefined;
	const on = wait?.on?.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, WAIT_TEXT);
	return {
		...(v.replyUntil !== undefined ? { replyUntil: v.replyUntil as number } : {}),
		...(v.started !== undefined ? { started: v.started as number } : {}), ...(v.uncertain ? { uncertain: true } : {}), ...(v.turn ? { turn: true } : {}), ...(v.end !== undefined ? { end: v.end as number } : {}), ...(v.paused !== undefined ? { paused: v.paused as number } : {}), ...(v.kids ? { kids: v.kids as number } : {}),
		...(loops ? { loops: { n: loops.n, ...(loops.at !== undefined ? { at: loops.at } : {}) } } : {}),
		...(todo ? { todo: { open: todo.open, free: todo.free, ...(on || wait?.at !== undefined ? { wait: { ...(on ? { on } : {}), ...(wait?.at !== undefined ? { at: wait.at } : {}) } } : {}) } } : {}),
		...(held?.length ? { held: held.map(({ at, until, todo: id, watch }) => ({ at, until, ...(id !== undefined ? { todo: id } : {}), ...(watch !== undefined ? { watch } : {}) })) } : {}),
	};
}

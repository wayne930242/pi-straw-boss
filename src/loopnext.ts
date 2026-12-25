import type { Loops } from "./rest.ts";

// When a session's loops wake it next, from pi-todo-monitor 0.2.0's own file (`~/.pi/loops/loops-<session>.json`). Its scheduler keeps the times in memory only, so they are worked out here by its rules: the next minute its cron names in
// local time, and a delay taken from the loop's id that is the same each time. tests/rest-facts.test.ts holds both to the installed package.

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]] as const;
/** The values a cron field names, or undefined for one that is none. */
function values(field: string, lo: number, hi: number): Set<number> | undefined {
	const out = new Set<number>();
	for (const part of field.split(",")) {
		const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
		if (!m) return undefined;
		const from = m[1] ? lo : Number(m[2]), to = m[1] ? hi : Number(m[3] ?? m[2]), step = m[4] === undefined ? 1 : Number(m[4]);
		if (from < lo || to > hi || from > to || step < 1 || (m[4] !== undefined && !m[1] && m[3] === undefined)) return undefined;
		for (let v = from; v <= to; v += step) out.add(v);
	}
	return out;
}
/** The first minute after `from` that a five-field cron names, within a year. Day and weekday must both match, as the package has it. */
export function nextCron(expr: string, from: number): number | undefined {
	const fields = expr.trim().split(/\s+/), sets = fields.length === 5 ? fields.map((f, i) => values(f, RANGES[i]![0], RANGES[i]![1])) : [];
	if (!sets.length || sets.some((s) => !s)) return undefined;
	const [minutes, hours, days, months, weekdays] = sets as Set<number>[], first = new Date(from), sorted = (s: Set<number>) => [...s].sort((a, b) => a - b), hs = sorted(hours!), ms = sorted(minutes!);
	first.setSeconds(0, 0);
	first.setMinutes(first.getMinutes() + 1);
	for (let i = 0; i <= 366; i++) {
		const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
		if (!months!.has(day.getMonth() + 1) || !days!.has(day.getDate()) || !weekdays!.has(day.getDay())) continue;
		for (const h of hs) for (const min of ms) {
			const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, min);
			if (at.getHours() === h && at >= first) return at.getTime(); // an hour the clock skips names no minute
		}
	}
	return undefined;
}
/** The delay the package adds to a loop's minute. */
export function delayOf(id: string, recurring: boolean, cron: string): number {
	let hash = 0;
	for (let i = 0; i < id.length; i++) hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
	const part = Math.abs(hash % 10_000) / 10_000, minute = cron.trim().split(/\s+/)[0] ?? "", step = minute.startsWith("*/") ? parseInt(minute.slice(2), 10) || 30 : 30;
	return Math.floor(recurring ? part * (step <= 30 ? step / 2 : 30) * 60 * 1000 : part * 90 * 1000); // in the package's own order, or it is a millisecond off
}

interface Entry { id?: unknown; status?: unknown; recurring?: unknown; createdAt?: unknown; expiresAt?: unknown; maxFires?: unknown; fireCount?: unknown; trigger?: { type?: unknown; schedule?: unknown; cron?: unknown }; dynamic?: { nextWakeAt?: unknown; awaitingUpdate?: unknown } }
/** The loops of a file that can still wake the session, and the first time one does. One that is paused, over, or would come only after its end wakes nobody; one without a time, or whose time cannot be told, counts without it. */
export function loopsOf(file: unknown, now: number): Loops | undefined {
	const list = (file as { loops?: unknown } | null | undefined)?.loops;
	if (!Array.isArray(list)) return undefined;
	const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined), times: number[] = [];
	let n = 0;
	for (const l of list as (Entry | null)[]) {
		const ends = num(l?.expiresAt) ?? Infinity, most = num(l?.maxFires);
		if (l?.status === "paused") continue;
		if (l?.status !== "active") return undefined;
		if (ends <= now || (most && (num(l.fireCount) ?? 0) >= most)) continue;
		if (l.trigger?.type === "dynamic" && l.dynamic?.awaitingUpdate === true) continue;
		const cron = l.trigger?.type === "cron" ? l.trigger.schedule : l.trigger?.type === "hybrid" ? l.trigger.cron : undefined;
		if (typeof cron === "string") {
			const delay = delayOf(String(l.id), l.recurring === true, cron), at = nextCron(cron, Math.max(now - delay, num(l.createdAt) ?? 0)), fires = at === undefined ? undefined : at + delay;
			if (fires !== undefined && fires >= ends && l.trigger!.type === "cron") continue;
			if (fires !== undefined && fires < ends) times.push(fires);
		} else if (l.trigger?.type === "dynamic") ((at) => at !== undefined && at < ends && times.push(at))(num(l.dynamic?.nextWakeAt));
		n++;
	}
	return { n, ...(times.length ? { at: Math.min(...times) } : {}) };
}

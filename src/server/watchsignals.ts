import type { Reply } from './socket.ts';

interface Reading {
	todo?: { done: number; total: number; now?: string };
	mark?: string; state?: string; asking?: boolean; question?: string; finished?: boolean;
	train?: { status: string; step?: string; failedSteps?: number[] };
	subs?: { name: string; mark: string; question?: string }[];
	mains?: { handle: string; state: string }[];
	units?: { unit: string; state: string }[];
	monitors?: ({ id: string; status: string; exit?: number } | string)[];
	waits?: { id: string }[];
}
export interface Signals {
	alerts: string[]; waits: string[]; running: string[]; children: string[];
	/** The unit goes on by itself: what ends well under it asks nothing of its watcher. */ works?: boolean;
	/** Its monitors that ended well. */ passed?: string[];
	/** Where its todos and its train stand; absent for a unit that shows neither, as a teammate's main. */ stands?: string;
	/** Where they stood when a default watch last told it idle: idle again there is the same news (watches.ts). */ idled?: string;
}
const needs = new Set(['waiting', 'asking', 'blocked', 'stalled', 'idle', 'offline', 'gone', 'done', 'finished', 'failed', 'error', 'dead', 'stopped', 'held']);

/** Compare edges, not levels: ticking a todo while a completed monitor remains visible is progress. */
export function signals(r: Reply, idleMs?: number): Signals {
	const u = (r.unit ?? {}) as Reading, alerts: string[] = [], running: string[] = [];
	function add(key: string, state?: string) {
		if (state && needs.has(state) && !(idleMs && state === 'idle')) alerts.push(`${key}:${state}`);
	}
	add('unit', u.mark ?? u.state);
	if (u.asking) alerts.push(`asking:${u.question ?? ''}`);
	if (u.finished) alerts.push('finished');
	for (const m of u.mains ?? []) add(m.handle, m.state);
	for (const m of u.units ?? []) add(m.unit, m.state);
	const children: string[] = [], passed: string[] = [];
	for (const child of u.subs ?? []) {
		if (child.mark === 'done' || child.mark === 'finished') continue;
		children.push(child.name); add(`child:${child.name}:${child.question ?? ''}`, child.mark);
	}
	for (const m of u.monitors ?? []) {
		if (typeof m === 'string') running.push(m); // Link sends labels of running monitors only.
		else if (m.status === 'running' && m.exit === undefined) running.push(m.id);
		else if (m.status === 'done' && !m.exit) passed.push(m.id);
		else alerts.push(`monitor:${m.id}:${m.status}:${m.exit ?? ''}`);
	}
	const t = u.train;
	for (const id of t?.failedSteps ?? []) alerts.push(`step:${id}:failed`);
	if (t && ['ended', 'stale', 'stopped', 'failed'].includes(t.status)) alerts.push(`train:${t.status}`);
	const waits = (r.waits ?? u.waits ?? []) as { id: string }[];
	return { alerts, running, waits: waits.map(w => w.id), children, passed, works: u.mark === 'working' || u.mark === 'commanding',
		...((u.todo?.total || t) && { stands: JSON.stringify([u.todo?.done, u.todo?.total, u.todo?.now, t?.status, t?.step, t?.failedSteps]) }) };
}
/** L1 is local to a ledger. Link monitors can also have identical labels. */
export function removed(before: string[], after: string[]): string[] {
	const counts = new Map<string, number>();
	for (const id of after) counts.set(id, (counts.get(id) ?? 0) + 1);
	return before.filter(id => {
		const n = counts.get(id) ?? 0;
		if (!n) return true;
		counts.set(id, n - 1);
		return false;
	});
}
const IDLE = 'unit:idle';
export const tellsIdle = (s: Signals) => s.alerts.includes(IDLE);
/** Whether the watcher has something to do. A monitor or the last child that ended well while the unit works on is progress; where its result is not known (a teammate device's labels) or the unit rests, it wakes.
 * An idle unit whose todos and train stand where the last idle was told is the same news: it only took a turn in between, and nothing under it ended (watches.ts). */
export function actionable(state: string, before: Signals | undefined, after: Signals): boolean {
	const again = (alert: string) => alert === IDLE && after.idled !== undefined && after.idled === after.stands;
	if (needs.has(state) && state !== 'waiting' || state === 'expired' || after.alerts.some(a => !before?.alerts.includes(a) && !again(a))) return true;
	const passed = after.passed ?? [], rests = !after.works;
	// A watch an older server saved holds a monitor that passed among its alerts.
	if (rests && passed.some(id => !before?.passed?.includes(id) && !before?.alerts.some(a => a.startsWith(`monitor:${id}:done:`)))) return true;
	return !!before && (rests && before.children.length > 0 && !after.children.length || removed(before.running, after.running).some(id => rests || !passed.includes(id)) || removed(before.waits, after.waits).length > 0);
}

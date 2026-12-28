import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { safeSession } from './board.ts';
import { delayOf, nextCron } from './loopnext.ts';

// What a pause does to the session's own loops. pi-todo-monitor (0.2.0 to 0.5.0) leaves the loop file alone when pi quits. When the session opens again it arms cron and dated dynamic loops from that moment and retires
// event and hybrid loops. It keeps no fire time over a clean quit: a minute that passed while the session was closed is lost, and so is the delay that was running after one. So the session must be open before the minute
// itself, not before the delayed fire. tests/park-loops.test.ts holds all of it to the installed package.

export interface LoopWaits {
	/** Why these loops need the program that runs now; none when a reopened session keeps them all. */ stays?: string;
	/** The minute each loop fires next, by the `loop:<uuid>` a todo names in `waitsOn`. */ at: ReadonlyMap<string, number>;
	/** The first of those minutes. */ next?: number;
}
interface Loop { id?: unknown; waitId?: unknown; status?: unknown; recurring?: unknown; createdAt?: unknown; expiresAt?: unknown; trigger?: { type?: unknown; schedule?: unknown }; dynamic?: { nextWakeAt?: unknown; awaitingUpdate?: unknown } }

export function loopWaits(dir: string | undefined, session: string, now: number): LoopWaits {
	const at = new Map<string, number>(), unread = { stays: 'its loops could not be read', at };
	if (!safeSession(session)) return unread;
	let loops: (Loop | null)[];
	try { loops = JSON.parse(readFileSync(join(dir ?? join(homedir(), '.pi', 'loops'), `loops-${session}.json`), 'utf8')).loops; }
	catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { at } : unread; }
	if (!Array.isArray(loops)) return unread;
	let next = Infinity;
	for (const l of loops) {
		if (l?.status === 'paused') continue;
		if (l?.status !== 'active' || typeof l.expiresAt !== 'number') return unread;
		if (l.expiresAt <= now) continue;
		let minute: number | undefined;
		if (l.trigger?.type === 'cron' && typeof l.trigger.schedule === 'string') {
			const delay = delayOf(String(l.id), l.recurring === true, l.trigger.schedule);
			minute = nextCron(l.trigger.schedule, Math.max(now - delay, typeof l.createdAt === 'number' ? l.createdAt : 0));
			if (minute !== undefined && minute + delay >= l.expiresAt) continue; // it ends before it would fire
		} else if (l.trigger?.type === 'dynamic' && l.dynamic?.awaitingUpdate !== true && typeof l.dynamic?.nextWakeAt === 'number') {
			minute = l.dynamic.nextWakeAt;
			if (minute >= l.expiresAt) continue;
		} else return { stays: 'a loop waits on an event of this running program', at };
		if (minute === undefined) return { stays: 'a loop has no time that can be told', at };
		if (typeof l.waitId === 'string') at.set(l.waitId, minute);
		next = Math.min(next, minute);
	}
	return { at, ...(next < Infinity && { next }) };
}

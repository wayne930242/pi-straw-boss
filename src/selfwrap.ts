import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRecord, parseRecord, recordPath, type RoleRecord } from './roles.ts';
import { ledgerSteps, type Snapshot } from './todo/replay.ts';
import { BOSS, bossInput, brought, byHisHand, DAY, REOPENED, returnedAt } from './waitparking.ts';

// A tab whose waits have ended and whose todos are all closed wraps by itself (docs/specs/2026-12-26-wait-parking.md, "A tab that is done"): when it may, and the note it leaves so the conversation can be found and opened again.

type Task = Snapshot['tasks'][number];
const open = (t?: Task) => t?.status === 'pending' || t?.status === 'in_progress';
const waits = (t: Task) => { const m = t.metadata as { waitsOn?: unknown; until?: unknown } | undefined; return open(t) && (m?.waitsOn != null || m?.until != null); };
/** His own words in this tab, his hand that opened it, or the reopening of a finished one. A card or a reply another tab carried here settles a wait; it is no talk. */
const talk = (e: unknown) => brought(e).startsWith(REOPENED) || byHisHand(e) || bossInput(e) && (!brought(e) || brought(e).includes(`\nMessage from ${BOSS}: `));

/** The subjects of the closed todos when this list ended by itself, else undefined: a todo waited since the boss last wrote, his last words were answered before the turn that closed the last todo, and no open todo was deleted in that turn or while it waited. A tab he opened by hand is his to end: not until it has parked again, or he has written in it once more. */
export function finishedWaiting(branch: readonly unknown[]): string[] | undefined {
	const step = ledgerSteps();
	let list: Task[] = [], waited = false, dropped = false, his = false, ended = -1, wrote = -1, closed = -1, deleted = -1; // indexes: the last turn that ended; his last words; the turn end before the list closed, and before an open todo was last deleted
	for (const [i, e] of branch.entries()) {
		const m = (e as { message?: { role?: string; stopReason?: string } } | null)?.message;
		if (m?.role === 'assistant' && m.stopReason === 'stop') ended = i;
		if (talk(e)) { wrote = i; waited = list.some(waits); his = byHisHand(e); }
		else if (returnedAt([e]) !== undefined) his = false;
		const next = step(e)?.tasks;
		if (!next) continue;
		const before = new Map(list.map(t => [t.id, t])), was = list.some(open);
		for (const t of next) {
			const old = before.get(t.id);
			if (t.status !== 'deleted' || t.moved || !old || !open(old)) continue;
			deleted = ended; dropped ||= waits(old);
		}
		list = next;
		waited ||= list.some(waits);
		if (was && !list.some(open)) closed = ended;
	}
	if (!waited || his || dropped || list.some(open) || closed < 0 || wrote > closed || deleted >= closed) return;
	const done = list.filter(t => t.status === 'completed').map(t => t.subject.replace(/\s+/g, ' ').trim().slice(0, 120));
	return done.length ? done : undefined;
}

/** How long such a tab stays on the waiting list. */
export const CLOSED_KEEP = 14 * DAY;
export interface ClosedTab { v: 1; at: number; session: string; name: string; cwd?: string; why: string; done: string[]; role: RoleRecord & { file: string } }
const closedDir = (dir: string) => join(dir, 'closed');
const pathOf = (dir: string, session: string) => join(closedDir(dir), `${createHash('sha256').update(session).digest('hex').slice(0, 32)}.json`);
function read(path: string): ClosedTab | undefined {
	try {
		const c = JSON.parse(readFileSync(path, 'utf8')) as ClosedTab, role = parseRecord(JSON.stringify(c.role));
		if (c.v !== 1 || typeof c.at !== 'number' || typeof c.why !== 'string' || ![c.session, c.name].every(x => typeof x === 'string' && x) || !Array.isArray(c.done) || !c.done.every(x => typeof x === 'string') || c.cwd !== undefined && typeof c.cwd !== 'string' || role?.role !== 'main' || !role.file) return;
		return { ...c, role: { ...role, file: role.file } };
	} catch { return; }
}
const names = (dir: string) => { try { return readdirSync(closedDir(dir)).filter(n => /^[0-9a-f]{32}\.json$/.test(n)); } catch { return []; } };
/** The tabs sb wrapped in the last 14 days, newest first. */
export const closedTabs = (dir: string, now: number) => names(dir).flatMap(n => read(join(closedDir(dir), n)) ?? []).filter(c => now - c.at < CLOSED_KEEP).sort((a, b) => b.at - a.at);
export const forgetClosed = (dir: string, session: string) => rmSync(pathOf(dir, session), { force: true });
/** Written as pi quits, from the role record that goes with the session. Old notes leave here, so reading the list changes nothing. */
export function noteClosed(dir: string, file: string, c: Omit<ClosedTab, 'v' | 'role'>) {
	const role = loadRecord(recordPath(dir, file));
	if (role?.role !== 'main' || role.file !== file) return;
	const { wrapped: _w, ended: _e, park: _p, ...rest } = role, path = pathOf(dir, c.session), temp = `${path}.${process.pid}.tmp`;
	mkdirSync(closedDir(dir), { recursive: true, mode: 0o700 });
	for (const n of names(dir)) { const old = read(join(closedDir(dir), n)); if (old && c.at - old.at >= CLOSED_KEEP) rmSync(join(closedDir(dir), n), { force: true }); }
	writeFileSync(temp, JSON.stringify({ v: 1, ...c, role: { ...rest, file } } satisfies ClosedTab), { mode: 0o600 });
	renameSync(temp, path);
}

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parkedBy } from './away.ts';
import type { Pane, Session } from './herdr.ts';
import { handovers, mainsOf, successorOf } from './peertargets.ts';
import { keyOf, readLedger } from './revive.ts';
import { loadRecord, recordPath, type Sleeping } from './roles.ts';
import { line } from './safetext.ts';
import { DAY, putAway } from './waitparking.ts';

// A main reopens a paused one (callpeer.ts; docs/how-it-works.md, "A main that wakes another"): which one it names, the boss's words as they reach it, and the one line its sender hears when it is open or could not be opened.

/** His words as another session passes them on, apart from what that one adds. */
export const hisWords = (via: string, said: { at: number; part?: boolean }, quote: string, from: string, message: string) =>
	`The boss's words through ${via} at ${new Date(said.at).toISOString()}${said.part ? ' (part of a longer message)' : ''}: ${JSON.stringify(quote)}\nOnly those words carry his decision, within their scope. No new permission. From ${from}: ${message.trim()}`;

/** The paused main that `who` names, if any. Without his words an open main of that name comes first, as for any message; with them two of one name are never guessed at. */
export async function pausedPeer(dir: string, who: string, quoted: boolean, read: () => Promise<{ sessions: readonly Session[]; ps: readonly Pane[] }>): Promise<Sleeping | undefined> {
	const paused = parkedBy(dir, who).sort((a, b) => a.park.session.localeCompare(b.park.session)), ids = new Set(paused.map(r => r.park.session)), q = who.toLowerCase();
	if (!paused.length || paused[0]!.park.session === who && quoted) return paused[0];
	const { sessions, ps } = await read(), open = mainsOf(sessions, ps).filter(m => m.id.toLowerCase() === q || m.name.toLowerCase() === q || m.tab.id === who || m.tab.label === who || q.length >= 8 && m.id.toLowerCase().startsWith(q));
	if (!quoted && open.length) return;
	const rows = [...paused.map(r => `«${line(r.park.name)}» ${r.park.session} (paused, workspace ${r.workspace})`), ...open.filter(m => !ids.has(m.id)).map(m => `«${line(m.name)}» ${m.id} (open)`)];
	if (rows.length > 1) throw new Error(`${rows.length} mains go by "${line(who).slice(0, 80)}": ${rows.slice(0, 8).join('; ')}. None woken, nothing sent. Give one's session id as of.`);
	return paused[0];
}

/** Who is told how the wake of a paused main ended. `since`: the pause it was asked for (`ended.at`). */
interface Asked { to: string; file: string; session: string; name: string; since: number; at: number }
const folder = (dir: string) => join(dir, 'wake-asked');
/** One file for each sender and main, so that asking twice is told once. */
export function noteAsked(dir: string, to: string, { file, park, ended }: Sleeping, now: number) {
	const path = join(folder(dir), `${keyOf(file)}-${keyOf(to)}.json`), temp = `${path}.${process.pid}.tmp`;
	mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
	writeFileSync(temp, JSON.stringify({ to, file, session: park.session, name: park.name, since: ended.at, at: now } satisfies Asked), { mode: 0o600 });
	renameSync(temp, path);
}
/** How it ended, or undefined while it is still to be opened. A plain main reads no path of another one, and the reason of a failure can name them. */
function outcome(dir: string, { file, since, session, name }: Asked): [string, string] | undefined {
	const away = putAway(loadRecord(recordPath(dir, file))), who = `sb: «${line(name)}» (session ${session})`;
	if (away?.ended.at === since) return away.park.failed ? ['failed', `${who} could not be opened: ${away.park.failed === `No tower serves workspace ${away.workspace}` ? line(away.park.failed) : 'its tower or the boss can say why'}. sb keeps your message for it.`] : undefined;
	if (away?.park.byBoss && readLedger(dir, file).parkedDelivery?.since !== since) return ['paused', `${who} was not opened: the boss paused it again. It reads your message when he continues.`];
	return ['open', `${who} is open and has your message.`];
}
/** At the end of each look. The file goes once its sender took the line, which goes under one id for each call, so a second try is no second message and a second call is heard again. A sender that is gone is not looked for after a day. */
export async function tellAsked(dir: string, now: number, send: (to: string, text: string, id: string) => Promise<{ status: string }>) {
	let names: string[];
	try { names = readdirSync(folder(dir)).filter(n => n.endsWith('.json')); } catch { return; }
	for (const name of names) {
		const path = join(folder(dir), name);
		try {
			const asked = JSON.parse(readFileSync(path, 'utf8')) as Asked, end = outcome(dir, asked);
			if (!end) continue;
			const sent = await send(successorOf(asked.to, handovers(dir), ''), end[1], `woke-${name.slice(0, -5)}-${asked.at}-${end[0]}`).catch(() => undefined);
			if (sent?.status === 'sent' || now - asked.at > DAY) rmSync(path, { force: true });
		} catch { rmSync(path, { force: true }); /* unreadable: it names nobody */ }
	}
}

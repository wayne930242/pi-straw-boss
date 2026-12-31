import { type Away, type AwayLook, awayOf, type AwayRow, lookAway, recovery, wakeAway } from './away.ts';
import type { LocalRow } from './board.ts';
import { BOSS, MAIL_LIMIT } from './waitparking.ts';

// The words of the put-away list (away.ts) on the board's text surfaces.

const two = (n: number) => String(n).padStart(2, '0');
/** This computer's time with its offset: the boss reads it as his clock, an agent as a full timestamp. */
export function localTime(at: number) {
	const off = -new Date(at).getTimezoneOffset();
	return `${new Date(at + off * 60000).toISOString().slice(0, 16).replace('T', ' ')} ${off < 0 ? '-' : '+'}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`;
}
/** `07:10` today, `01-03 07:10` on another day. */
export function shortTime(at: number, now: number) {
	const d = new Date(at), clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
	return d.toDateString() === new Date(now).toDateString() ? clock : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
}
/** The one line the parked mains leave on the board; none when nothing is put away. */
export const foldLine = (a: Away, now: number) => !a.rows.length && !a.closed.length ? undefined : [`Put away: ${a.rows.length}`, a.next !== undefined && `next ${shortTime(a.next, now)}`, a.room && `${a.room} waiting for room (device red)`, !a.rows.length && `${a.closed.length} closed by themselves`].filter(Boolean).join(' · ');
/** Why a wake that is late has not come. */
const lateText = (r: { overdue?: number; critical?: true; status?: string }) => `Overdue: it should have reopened at ${localTime(r.overdue!)}${r.critical ? '; memory is critically short, so nothing opens' : r.status === 'red' ? '; the device is red' : ''}.`;
const HOW = 'One of them: /boss board show <name or id>. Reopen: /boss board wake <name or id> [-- what to do there].';
const grouped = <T extends { project: string }>(rows: readonly T[]) => [...Map.groupBy(rows, r => r.project)];

/** `/boss board away [project | closed]`: the fold opened. */
export function awayText(dir: string, now: number, live: ReadonlySet<string>, want = '') {
	const all = awayOf(dir, now, live), q = want.trim().toLowerCase(), rows = all.rows.filter(r => !q || r.project.toLowerCase() === q);
	if (q === 'closed') return all.closed.length ? [`Closed by themselves in the last 14 days: ${all.closed.length}`, ...grouped(all.closed).flatMap(([project, list]) => [`${project} (${list.length})`, ...list.map(r => `  ${r.name} · ${r.why} · ${shortTime(r.at, now)}`)]), HOW].join('\n') : 'No tab has closed by itself in the last 14 days.';
	if (!rows.length && (q || !all.closed.length)) return q ? `Nothing is put away in project ${want.trim()}.` : 'Nothing is put away.';
	const state = (r: AwayRow) => r.overdue !== undefined ? `overdue since ${shortTime(r.overdue, now)}` : r.status === 'red' ? 'waiting for room (device red)' : r.status === 'wake' ? 'wake requested' : shortTime(r.until, now);
	return [q ? `Put away in ${rows[0]!.project}: ${rows.length}` : foldLine(all, now), ...grouped(rows).flatMap(([project, list]) => [`${project} (${list.length})`, ...list.map(r => `  ${r.name} · ${r.why} · ${state(r)}`)]),
		...(all.closed.length && !q ? [`Closed by themselves: ${all.closed.length} (/boss board away closed)`] : []), HOW].join('\n');
}
/** One put-away conversation in words: what it waits for, how its last wake went, its last answer and its todos. */
export function lookText(l: AwayLook) {
	const wake = l.status === 'failed' ? recovery(l.error!, l.command!) : l.status === 'red' ? `Wake requested, waiting for room (device red): ${l.wake}` : l.status === 'wake' ? `Wake requested: ${l.wake}` : undefined;
	return [`${l.name} · ${l.project} · session ${l.session}`, l.kind === 'closed' ? `Closed by itself at ${localTime(l.since)}: ${l.why}.` : `Parked since ${localTime(l.since)} for: ${l.why}. ${l.overdue !== undefined ? lateText(l) : `It wakes at ${localTime(l.until!)} at the latest.`}`,
		...(l.need ? [`It waits for you: ${l.need}`] : []), ...l.waits.map(w => `Waits for ${w}`), ...(wake ? [wake] : []), `File: ${l.file}`, ...(l.folder ? [`Folder: ${l.folder}`] : []),
		...(l.todos.length ? ['Todos:', ...l.todos.map(t => `  #${t.id} ${t.status}: ${t.subject}${t.waitsOn ? ` (waits on ${t.waitsOn}${t.until ? ` until ${t.until}` : ''})` : t.until ? ` (until ${t.until})` : ''}`)] : []),
		'Last answer:', l.answer ?? '(none found in its file)'].join('\n').replace(/[^\P{Cc}\n]/gu, ' ');
}
/** `/boss board show <name or id>` and `/boss board wake <name or id> [-- words]`: the page's look and Wake now, in the terminal. */
export function awayCommand(dir: string, act: 'show' | 'wake', rest: string, now: number, sweepParked?: () => void) {
	const cut = rest.indexOf(' -- '), who = (act === 'wake' && cut >= 0 ? rest.slice(0, cut) : rest).trim(), words = act === 'wake' && cut >= 0 ? rest.slice(cut + 4) : undefined;
	try {
		const done = act === 'show' ? lookAway(dir, who, now) : wakeAway(dir, who, { by: BOSS, ...(words && { words }) }, now);
		if (done && act === 'wake') sweepParked?.();
		return !done ? `Nothing put away is named ${who}. /boss board away lists them.` : 'text' in done ? done.text : lookText(done);
	} catch (error) { return (error as Error).message; }
}

/** Why a reopening failed, for a reader who may not read the main's file or folder: the reason can name them. */
const untold = (r: { error?: string; unserved?: boolean }) => r.unserved ? r.error : 'its tower or the boss can say why';
const iso = (at: number) => new Date(at).toISOString();
/** What `board_read` says of the fold by default: counts and the next wake, never a row for each. */
export const awayCounts = (a: Away) => a.rows.length || a.closed.length ? { count: a.rows.length, ...(a.next !== undefined && { next: iso(a.next) }), ...(a.room && { waitingForRoom: a.room }), ...(a.closed.length && { closedByThemselves: a.closed.length }), more: 'only:"waits" with name or repo lists them; level:"detail" with a name looks into one' } : undefined;
/** The put-away part of `board_read {only:"waits"}`: the counts and those that need somebody; the list itself only for a name or a project. */
export function awaySection(dir: string, now: number, live: ReadonlySet<string>, q: { name?: string; repo?: string }, files = true) {
	const a = awayOf(dir, now, live), counts = awayCounts(a), asked = !!(q.name || q.repo);
	const hit = (r: { name: string; session: string; project: string }) => (!q.name || r.name.toLowerCase().includes(q.name) || r.session.startsWith(q.name)) && (!q.repo || r.project.toLowerCase() === q.repo);
	const row = ({ name, session, project, workspace, why, since, until, status, need, unmet, error, unserved, overdue }: AwayRow) => ({ main: name, session, project, workspace, for: why, since: iso(since), wakes: iso(until), status, ...(overdue !== undefined && { overdue: iso(overdue) }), ...(need && { need }), ...(unmet && { unmet }), ...(error && { error: files ? error : untold({ error, unserved }) }) });
	const needs = a.needs.filter(r => !asked || hit(r)).map(row);
	return counts || needs.length ? { ...(asked ? {} : counts), ...(needs.length && { needSomebody: needs }), ...(asked && { list: a.rows.filter(hit).map(row), closedByThemselves: a.closed.filter(hit).map(({ name, at, why, ...r }) => ({ main: name, ...r, for: why, at: iso(at) })) }) } : undefined;
}

/** Takes the parked mains out of the ordinary rows, never shown as ended, and leaves those that need somebody (`every`: all of them, for a reader that asked by name). `files`: the reader may read their files; one that may not gets no path. Never a check's command or output: not even into a local board snapshot. */
export function showParked(dir: string, rows: LocalRow[], live: ReadonlySet<string>, now: number, every = false, files = true): Away {
	const away = awayOf(dir, now, live), shown = every ? [...away.needs, ...away.rows] : away.needs, asleep = new Map([...away.needs, ...away.rows].map(r => [r.session, r]));
	const items = new Map(rows.map(r => [r.session, r.items]));
	rows.splice(0, Infinity, ...rows.filter(r => !asleep.has(r.session)));
	for (const { session, name, workspace, kind: _k, state: _s, agent: _a, ...parked } of shown) {
		if (!files && parked.command) { delete parked.command; parked.error = untold(parked); }
		const status = parked.status === 'failed' ? parked.command ? recovery(parked.error!, parked.command) : `Reopen failed: ${parked.error}.` : parked.overdue !== undefined ? lateText(parked) : parked.status === 'red' ? 'Waiting for room: device red.' : parked.status === 'wake' ? 'Wake requested.' : '';
		const text = [parked.need && `Waits for you: ${parked.need}`, parked.unmet && `Its wait can no longer be met: ${parked.unmet}.`, parked.overdue !== undefined ? `${parked.why}.` : `${parked.why}; until ${localTime(parked.until)}.`, status, MAIL_LIMIT].filter(Boolean).join(' ');
		rows.push({ session, main: name, workspace, tab: '', state: 'parked', parked, now: text, items: items.get(session) ?? [] });
	}
	return away;
}

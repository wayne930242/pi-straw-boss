import { type Away, type AwayLook, awayOf, type AwayRow, inOrder, lookAway, recovery, wakeAway } from './away.ts';
import type { LocalRow } from './board.ts';
import type { PauseMet } from './contracts/pause.ts';
import { BOSS, DAY, HOUR, MAIL_LIMIT } from './waitparking.ts';

// The words of paused work (away.ts) on the board's text surfaces. What brings a row back is said from its `condition`, never from `until`.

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
/** How long it has been paused. */
const age = (since: number, now: number) => ((ms) => ms < HOUR ? 'under an hour' : ms < 2 * DAY ? `${Math.floor(ms / HOUR)} h` : `${Math.floor(ms / DAY)} days`)(now - since);
/** The one line paused work leaves on the board, which counts all of it; none when nothing is paused. */
export function foldLine(a: Away, now: number) {
	const all = [...a.needs, ...a.rows], his = all.filter(r => !r.condition).length;
	return !all.length && !a.closed.length ? undefined : [`Paused: ${all.length}`, his && `${his} until the boss continues`, a.next !== undefined && `next ${shortTime(a.next, now)}`, a.room && `${a.room} waiting for room (device red)`, !all.length && `${a.closed.length} closed by themselves`].filter(Boolean).join(' · ');
}
/** Why a wake that is late has not come. */
const lateText = (r: { overdue?: number; critical?: true; status?: string }) => `Overdue: it should have reopened at ${localTime(r.overdue!)}${r.critical ? '; memory is critically short, so nothing opens' : r.status === 'red' ? '; the device is red' : ''}.`;
const HOW = 'One of them: /boss board show <name or id>. Continue: /boss resume <name or id> [-- what to do there]. Your own pause over it: /boss pause <name or id> [until <ISO time>] [-- why].';
/** What it waits for, each in words: by its name, a train as one, and what nothing here names as what its own todo waits for. */
const waitList = (c: AwayRow['condition'], quote = (name: string) => `«${name}»`) => [...(c?.on ?? []).map(quote), ...(c?.trains ?? []).map(code => `train ${code}`), ...(c?.unnamed ?? []).map(todo => `what «${todo}» waits for`)];
const plainList = (c: AwayRow['condition']) => waitList(c, name => name);
/** The same in one line; nothing for a clock alone. */
const waitsText = (c: AwayRow['condition']) => ((all) => all.length ? `waits for ${all.slice(0, 3).join(', ')}${all.length > 3 ? ` and ${all.length - 3} more` : ''}` : undefined)(waitList(c));
/** The main's words for its pause, and what it waits for where these do not say it already. */
const whyText = (r: Pick<AwayRow, 'why' | 'condition'>) => [plainList(r.condition).join() === r.why ? '' : r.why, waitsText(r.condition)].filter(Boolean).join(' · ');
const grouped = <T extends { project: string }>(rows: readonly T[]) => [...Map.groupBy(rows, r => r.project)];
/** What a row waits for now, in a word or two. */
function stateWord(r: AwayRow, now: number) {
	if (r.status === 'failed') return 'could not be reopened';
	if (r.overdue !== undefined) return `overdue since ${shortTime(r.overdue, now)}`;
	return r.status === 'red' ? 'waiting for room (device red)' : r.status === 'wake' ? 'continuing' : r.condition ? `${r.condition.by === 'time' ? '' : 'at the latest '}${shortTime(r.condition.until, now)}` : `${r.hold?.stopping ? 'pausing' : `paused ${age(r.since, now)}`}`;
}

/** `/boss board away [project | closed]`: the fold opened, those that wait for him first, then those that come back by themselves. */
export function awayText(dir: string, now: number, live: ReadonlySet<string>, want = '') {
	const all = awayOf(dir, now, live), q = want.trim().toLowerCase();
	if (q === 'closed') return all.closed.length ? [`Closed by themselves in the last 14 days: ${all.closed.length}`, ...grouped(all.closed).flatMap(([project, list]) => [`${project} (${list.length})`, ...list.map(r => `  ${r.name} · ${r.why} · ${shortTime(r.at, now)}`)]), 'Open again: /boss resume <name or id> [-- what to do there].'].join('\n') : 'No tab has closed by itself in the last 14 days.';
	const both = [...all.needs, ...all.rows].filter(r => !q || r.project.toLowerCase() === q).sort(inOrder), his = both.filter(r => !r.condition), rest = both.filter(r => r.condition);
	if (!both.length && (q || !all.closed.length)) return q ? `Nothing is paused in project ${want.trim()}.` : 'Nothing is paused.';
	const group = (title: string, rows: AwayRow[]) => rows.length ? [`${title} (${rows.length})`, ...rows.map(r => `  ${r.name} · ${r.project} · ${r.need ?? r.hold?.why ?? whyText(r)} · ${stateWord(r, now)}`)] : [];
	return [q ? `Paused in ${both[0]!.project}: ${both.length}` : foldLine(all, now), ...group('Waiting for you to continue', his), ...group('With a condition', rest),
		...(all.closed.length && !q ? [`Closed by themselves: ${all.closed.length} (/boss board away closed)`] : []), HOW].join('\n');
}
const MET: Record<string, string> = { message: 'a message', answer: 'an answer to its card', time: 'its own latest time' };
const metText = (met: readonly PauseMet[]) => met.map(m => `${MET[m.what] ?? m.what}${m.name ? ` «${m.name}»` : ''} (${localTime(m.at)})`).join('; ');
const WHO = { boss: 'by you', sb: 'by sb, since every todo waited', main: 'by itself', tab: 'by you: you closed its tab while its todos waited' };
/** When it comes back, or that only he brings it back. */
const backText = (r: { condition?: AwayRow['condition']; hold?: AwayRow['hold'] }) => !r.condition ? 'Only the boss continues it.' : r.hold ? `The boss set it to continue at ${localTime(r.condition.until)}.` : `It comes back at ${localTime(r.condition.until)} at the latest.`;
/** One paused conversation in words: who paused it, what it waits for, what was met, its last answer and its todos. */
export function lookText(l: AwayLook) {
	const wake = l.status === 'failed' ? recovery(l.error!, l.command!) : l.status === 'red' ? `Waiting for room (device red): ${l.wake}` : l.status === 'wake' ? `Continuing: ${l.wake}` : undefined;
	return [`${l.name} · ${l.project} · session ${l.session}`, l.kind === 'closed' ? `Closed by itself at ${localTime(l.since)}: ${l.why}.` : `Paused since ${localTime(l.since)}${l.by ? ` ${WHO[l.by]}` : ''}${l.hold?.why ? ` (${l.hold.why})` : ''}. It was waiting for: ${l.why}. ${l.overdue !== undefined ? lateText(l) : backText(l)}`,
		...(l.hold ? [`Its own latest time: ${localTime(l.hold.due)}`] : []), ...(l.hold?.met?.length ? [`Met since, without opening it: ${metText(l.hold.met)}`] : []), ...(l.mail ? [`Messages kept: ${l.mail}. It reads them when it is continued.`] : []),
		...(l.need ? [`It waits for you: ${l.need}`] : []), ...l.waits.map(w => `Waits for ${w}`), ...(wake ? [wake] : []), `File: ${l.file}`, ...(l.folder ? [`Folder: ${l.folder}`] : []),
		...(l.todos.length ? ['Todos:', ...l.todos.map(t => `  #${t.id} ${t.status}: ${t.subject}${t.waitsOn ? ` (waits on ${t.waitsOn}${t.until ? ` until ${t.until}` : ''})` : t.until ? ` (until ${t.until})` : ''}`)] : []),
		'Last answer:', l.answer ?? '(none found in its file)'].join('\n').replace(/[^\P{Cc}\n]/gu, ' ');
}
/** `/boss board show <name or id>`, and `/boss resume` or `/boss board wake <name or id> [-- words]`: the page's look and 繼續, in the terminal. */
export function awayCommand(dir: string, act: 'show' | 'wake', rest: string, now: number, sweepParked?: () => void) {
	const cut = rest.indexOf(' -- '), who = (act === 'wake' && cut >= 0 ? rest.slice(0, cut) : rest).trim(), words = act === 'wake' && cut >= 0 ? rest.slice(cut + 4) : undefined;
	try {
		const done = act === 'show' ? lookAway(dir, who, now) : wakeAway(dir, who, { by: BOSS, ...(words && { words }) }, now);
		if (done && act === 'wake') sweepParked?.();
		return !done ? `Nothing paused is named ${who}. /boss board away lists them.` : 'text' in done ? done.text : lookText(done);
	} catch (error) { return (error as Error).message; }
}

/** Why a reopening failed, for a reader who may not read the main's file or folder: the reason can name them. */
const untold = (r: { error?: string; unserved?: boolean }) => r.unserved ? r.error : 'its tower or the boss can say why';
const iso = (at: number) => new Date(at).toISOString();
/** What `board_read` says of the fold by default: counts and the next wake, never a row for each. */
export const awayCounts = (a: Away) => a.rows.length || a.needs.length || a.closed.length ? { count: a.rows.length + a.needs.length, ...((n) => n && { untilTheBossContinues: n })([...a.needs, ...a.rows].filter(r => !r.condition).length), ...(a.next !== undefined && { next: iso(a.next) }), ...(a.room && { waitingForRoom: a.room }), ...(a.closed.length && { closedByThemselves: a.closed.length }), more: 'only:"waits" with name or repo lists them; level:"detail" with a name looks into one' } : undefined;
/** The put-away part of `board_read {only:"waits"}`: the counts and those that need somebody; the list itself only for a name or a project. */
export function awaySection(dir: string, now: number, live: ReadonlySet<string>, q: { name?: string; repo?: string }, files = true) {
	const a = awayOf(dir, now, live), counts = awayCounts(a), asked = !!(q.name || q.repo);
	const hit = (r: { name: string; session: string; project: string }) => (!q.name || r.name.toLowerCase().includes(q.name) || r.session.startsWith(q.name)) && (!q.repo || r.project.toLowerCase() === q.repo);
	const row = ({ name, session, project, workspace, why, since, condition, hold, by, status, need, unmet, error, unserved, overdue }: AwayRow) => ({ main: name, session, project, workspace, for: why, since: iso(since), pausedBy: by, ...(condition ? { ...(plainList(condition).length && { waitsFor: plainList(condition) }), wakes: iso(condition.until) } : { wakes: `only when the boss continues it; paused for ${age(since, now)}` }), ...(hold && { messages: 'kept until then; nothing else wakes it' }), status, ...(overdue !== undefined && { overdue: iso(overdue) }), ...(need && { need }), ...(unmet && { unmet }), ...(error && { error: files ? error : untold({ error, unserved }) }) });
	const needs = a.needs.filter(r => !asked || hit(r)).map(row);
	return counts || needs.length ? { ...(asked ? {} : counts), ...(needs.length && { needSomebody: needs }), ...(asked && { list: a.rows.filter(hit).map(row), closedByThemselves: a.closed.filter(hit).map(({ name, at, why, ...r }) => ({ main: name, ...r, for: why, at: iso(at) })) }) } : undefined;
}

/** Takes the parked mains out of the ordinary rows, never shown as ended, and leaves those that need somebody (`every`: all of them, for a reader that asked by name). `files`: the reader may read their files; one that may not gets no path. Never a check's command or output: not even into a local board snapshot. */
export function showParked(dir: string, rows: LocalRow[], live: ReadonlySet<string>, now: number, every = false, files = true): Away {
	const away = awayOf(dir, now, live), shown = every ? [...away.needs, ...away.rows] : away.needs, asleep = new Map([...away.needs, ...away.rows].map(r => [r.session, r]));
	const items = new Map(rows.map(r => [r.session, r.items]));
	rows.splice(0, Infinity, ...rows.filter(r => !asleep.has(r.session)));
	for (const { session, name, workspace, kind: _k, state: _s, agent: _a, by: _b, ...parked } of shown) {
		if (!files && parked.command) { delete parked.command; parked.error = untold(parked); }
		const status = parked.status === 'failed' ? parked.command ? recovery(parked.error!, parked.command) : `Reopen failed: ${parked.error}.` : parked.overdue !== undefined ? lateText(parked) : parked.status === 'red' ? 'Waiting for room: device red.' : parked.status === 'wake' ? 'Continuing.' : '';
		const text = [parked.need && `Waits for you: ${parked.need}`, parked.unmet && `Its wait can no longer be met: ${parked.unmet}.`, parked.hold ? `Paused by the boss for ${age(parked.since!, now)}${parked.hold.why ? `: ${parked.hold.why}` : ''}. ${parked.overdue !== undefined ? '' : backText(parked)} It was waiting for: ${parked.why}.` : parked.overdue !== undefined ? `${parked.why}.` : `${[parked.why, waitsText(parked.condition)].filter(Boolean).join('; ')}; until ${localTime(parked.condition!.until)}.`, status, parked.hold ? 'Messages to it are kept until then. If the boss tells you to wake it, call_peer (to: main) with his words of this turn as quote opens it now.' : MAIL_LIMIT].filter(Boolean).join(' ');
		rows.push({ session, main: name, workspace, tab: '', state: 'parked', parked, now: text, items: items.get(session) ?? [] });
	}
	return away;
}

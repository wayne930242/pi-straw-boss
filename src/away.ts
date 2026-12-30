import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ParkLine } from './board.ts';
import { capDir, readCaps } from './capacity.ts';
import { fromTail, todoSnapshot } from './peertargets.ts';
import { devicePool } from './pool/store.ts';
import { line } from './safetext.ts';
import { type DeadRow, goesBy, noteMissed, readLedger, ReviveRefused } from './revive.ts';
import { changePark, parkedRoles, reopenRole, type Sleeping } from './roles.ts';
import { closedTabs, type ClosedTab, forgetClosed } from './selfwrap.ts';
import { redNow } from './server/loadstate.ts';
import { repoAt } from './topic.ts';
import { BOSS, BY_HAND, DAY, OVERDUE_MS, putAway, ROOM_MS } from './waitparking.ts';

// The mains sb put away (docs/specs/2026-12-26-wait-parking.md, "The list"): one folded line, the list behind it, a look into one without opening it, and the wake by hand. The terminal, the page, `board_read` and the towers' tools all read it here.

/** `why` is what it waits for in words, `until` its next wake; `state` says whether somebody has to act. `agent`: whose session it is (server/agents.ts), on the page's snapshot. */
export interface AwayRow extends ParkLine { kind: 'parked'; state: 'waits' | 'failed' | 'unmet' | 'overdue' | 'boss'; session: string; agent?: string; name: string; project: string; workspace: string; since: number }
/** A tab that wrapped by itself, `at` that time. */
export interface ClosedRow { kind: 'closed'; agent?: string; session: string; name: string; project: string; workspace: string; why: string; at: number }
/** `rows`: behind the fold, soonest first. `needs`: those somebody has to act on; they stand in the ordinary list instead. `room`: how many of `rows` wait for the device to leave red. */
export interface Away { rows: AwayRow[]; needs: AwayRow[]; closed: ClosedRow[]; next?: number; room: number }

export const openCommand = (file: string) => `pi --session '${file.replaceAll("'", "'\\''")}'`;
export const recovery = (failed: string, command: string) => `Reopen failed: ${failed}. Check the file before recovery: ${command}`;

const projects = new Map<string, string>();
function projectOf(cwd: string | undefined, workspace: string) {
	if (!cwd) return workspace;
	const known = projects.get(cwd);
	if (known) return known;
	const repo = repoAt(cwd)?.repo;
	if (!repo) return basename(cwd);
	projects.set(cwd, basename(repo));
	return basename(repo);
}
function rowOf({ park: p, workspace, file, ended }: Sleeping, now: number): AwayRow {
	const status = p.failed ? 'failed' : p.red ? 'red' : p.wake ? 'wake' : 'waiting';
	const need = status === 'waiting' && p.boss ? [p.boss.card, p.boss.need].filter(Boolean).join(' · ') : '';
	const unmet = p.unmet && p.wake, due = p.wakeAt ?? p.until, late = !!p.critical || now - due >= OVERDUE_MS, overdue = !p.failed && due <= now && (late || status === 'waiting') ? due : undefined; // a wake just asked for is on its way
	return { kind: 'parked', state: p.failed ? 'failed' : unmet ? 'unmet' : overdue !== undefined && late ? 'overdue' : need ? 'boss' : 'waits', session: p.session, name: p.name, project: projectOf(p.cwd, workspace), workspace, since: ended.at, why: p.why, until: p.until, status, ...(need && { need }), ...(unmet && { unmet }), ...(overdue !== undefined && { overdue }), ...(p.critical && { critical: true as const }),
		...(p.failed && { error: p.failed, command: openCommand(file), unserved: p.failed === `No tower serves workspace ${workspace}` }) };
}
const closedRow = (c: ClosedTab): ClosedRow => ({ kind: 'closed', session: c.session, name: c.name, project: projectOf(c.cwd, c.role.workspace), workspace: c.role.workspace, why: c.why, at: c.at });

/** `live`: the sessions that are open now. One somebody reopened himself is no longer put away. */
export function awayOf(dir: string, now: number, live: ReadonlySet<string> = new Set(), only?: string): Away {
	const mine = (r: { workspace: string; session: string }) => !live.has(r.session) && (only === undefined || r.workspace === only);
	const all = parkedRoles(dir).map(r => rowOf(r, now)).filter(mine).sort((a, b) => a.until - b.until || a.name.localeCompare(b.name)), rows = all.filter(r => r.state === 'waits'), parked = new Set(all.map(r => r.session));
	const next = rows.find(r => r.status === 'waiting' && r.overdue === undefined)?.until;
	return { rows, needs: all.filter(r => r.state !== 'waits'), closed: closedTabs(dir, now).map(closedRow).filter(r => mine(r) && !parked.has(r.session)), room: rows.filter(r => r.status === 'red').length, ...(next !== undefined && { next }) };
}

/** The conversation file behind a put-away session's id, for a reader of its history (net.ts `lookup`): no pi runs it. */
export function awayRef(dir: string, session: string, now: number) {
	const parked = parkedRoles(dir).find(r => r.park.session === session), closed = parked ? undefined : closedTabs(dir, now).find(c => c.session === session), role = parked ?? closed?.role;
	return role && { key: session, base: role.workspace, name: parked?.park.name ?? closed!.name, role: 'main', file: role.file };
}

/** The one parked main or finished tab `who` names: its session id, 8 or more of its first characters, or its name. `workspace`: the only one the reader may look into. */
function find(dir: string, who: string, now: number, workspace?: string): { parked: Sleeping } | { closed: ClosedTab } | undefined {
	const q = who.trim(), hit = (x: { session: string; name: string }) => x.session === q || x.name.toLowerCase() === q.toLowerCase() || q.length >= 8 && x.session.startsWith(q);
	const parked = parkedRoles(dir).filter(r => hit(r.park)), asleep = new Set(parked.map(r => r.park.session));
	const found = [...parked.map(r => ({ parked: r, session: r.park.session, name: r.park.name, workspace: r.workspace })), ...closedTabs(dir, now).filter(c => hit(c) && !asleep.has(c.session)).map(c => ({ closed: c, session: c.session, name: c.name, workspace: c.role.workspace }))];
	const exact = found.filter(f => f.session === q), named = exact.length ? exact : found, mine = named.filter(f => workspace === undefined || f.workspace === workspace);
	if (mine.length > 1) throw new ReviveRefused(`Several put-away conversations match ${line(q).slice(0, 40)}: ${mine.map(f => `${line(f.name)} ${f.session}`).join(', ')}. Name one by its id.`);
	if (!mine.length && named.length) throw new ReviveRefused(`${line(named[0]!.name)} (${named[0]!.session}) belongs to workspace ${named[0]!.workspace}: only that workspace's tower, the head tower and the boss look into it or wake it.`);
	return mine[0];
}

interface Entry { type?: string; id?: string; parentId?: string | null; message?: { role?: string; stopReason?: string; content?: unknown } }
/** The last answer on the active branch, read from the file alone. */
function lastAnswer(file: string) {
	return fromTail(file, text => {
		const lines = text.split('\n');
		let parent: string | null | undefined;
		for (let i = lines.length - 1; i >= 0 && parent !== null; i--) {
			let e: Entry;
			try { e = JSON.parse(lines[i]!); } catch { continue; }
			if (typeof e.id !== 'string' || parent !== undefined && e.id !== parent) continue;
			parent = e.parentId ?? null;
			if (e.type !== 'message' || e.message?.role !== 'assistant' || e.message.stopReason !== 'stop') continue;
			const { content } = e.message, said = typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap((p: { type?: string; text?: string }) => p?.type === 'text' && p.text ? [p.text] : []).join('\n') : '';
			if (said.trim()) return said.trim();
		}
	});
}
/** Each link with the todo and main, or the pool item, behind it, as far as this computer's files name them. */
function named(dir: string, links: readonly string[], now: number) {
	if (!links.length) return [];
	const caps = readCaps(capDir(join(dir, 'board')), now, true), items = devicePool(dir) ?? [];
	return links.map(link => {
		const ref = link.slice(link.indexOf(':') + 1);
		if (link.startsWith('item:')) { const it = items.find(x => x.id === ref); return it ? `${link} «${line(it.task.subject)}» in ${it.project}` : link; }
		if (!link.startsWith('todo:')) return link;
		const [s, n] = ref.split('#');
		for (const c of caps) {
			const id = n ? c.session.startsWith(s!) ? Number(n) : undefined : c.waitTodos?.find(t => t.uid === ref)?.id;
			if (id === undefined) continue;
			const subject = c.todos?.find(t => t.id === id)?.subject;
			return `${link} ${subject ? `«${line(subject)}»` : `#${id}`} of ${line(c.line?.who ?? c.session.slice(0, 8))}`;
		}
		return link;
	});
}
export interface AwayLook extends Partial<ParkLine> { kind: 'parked' | 'closed'; state?: AwayRow['state']; session: string; name: string; project: string; workspace: string; why: string; since: number; folder?: string; file: string; waits: string[]; wake?: string; answer?: string; todos: { id: number; subject: string; status: string; waitsOn?: string; until?: string }[] }
/** What it last said, its todos, its waits and its file, read without starting or changing anything. */
export function lookAway(dir: string, who: string, now: number, workspace?: string): AwayLook | undefined {
	const hit = find(dir, who, now, workspace);
	if (!hit) return;
	const file = 'parked' in hit ? hit.parked.file : hit.closed.role.file, folder = 'parked' in hit ? hit.parked.park.cwd : hit.closed.cwd;
	const tasks = (todoSnapshot(file)?.tasks ?? []) as { id: number; subject: string; status: string; metadata?: { waitsOn?: unknown; until?: unknown } }[], text = (v: unknown) => typeof v === 'string' && v ? v : undefined;
	const todos = tasks.filter(t => t.status !== 'deleted').map(({ id, subject, status, metadata: m }) => ({ id, subject, status, ...(text(m?.waitsOn) && { waitsOn: text(m?.waitsOn) }), ...(text(m?.until) && { until: text(m?.until) }) }));
	const answer = lastAnswer(file)?.slice(0, 4000), more = { ...(folder && { folder }), file, ...(answer && { answer }), todos };
	if ('closed' in hit) { const { at, ...row } = closedRow(hit.closed); return { ...row, since: at, waits: [], ...more }; }
	const { park } = hit.parked;
	return { ...rowOf(hit.parked, now), waits: named(dir, park.links, now), ...(park.wake && { wake: park.wake }), ...more };
}

/**
 * The wake by hand, by the boss or a tower: the server's next look reopens the same session in its folder. It settles no wait. `words` say what to do there and reach it as a message. A second press, and a press while its timer fires, find the
 * wake already asked for: there is one reopening. His own press (`by` BOSS, set where the page or his terminal proved him, and no `why`) does not wait for a red device.
 * Undefined when nothing put away goes by that name; a refusal throws.
 */
export function wakeAway(dir: string, who: string, o: { by: string; words?: string; workspace?: string; /** Said instead of whose hand it was. */ why?: string }, now: number): { session: string; name: string; status: 'asked' | 'waiting for room' | 'already asked'; text: string } | undefined {
	const hit = find(dir, who, now, o.workspace);
	if (!hit) return;
	const words = o.words?.trim(), { session, name } = 'parked' in hit ? hit.parked.park : hit.closed, his = o.by === BOSS && o.why === undefined, reason = o.why ?? (his ? BY_HAND : `${line(o.by)} opened it by hand.`), pressed = his ? true as const : undefined;
	const note = (file: string) => { if (words && !readLedger(dir, file, session).missed.some(m => m.from === o.by.slice(0, 80) && m.text === words)) noteMissed(dir, file, now, o.by, words); };
	let already = false, critical = false, free = his;
	if ('parked' in hit) {
		const { file, ended } = hit.parked;
		const kept = changePark(dir, file, ended.at, p => {
			already = !!p.wake && !p.failed;
			if (already && his && !p.pressed) p = { ...p, pressed, red: p.critical && p.red, wake: p.wake!.endsWith(BY_HAND) ? p.wake : `${p.wake} ${BY_HAND}` }; // the first cause stays; his press counts as his input, and it waits for room no longer
			if (already) { critical = !!p.critical; free ||= !!p.pressed; }
			note(file);
			return already ? p : { ...p, wake: reason, wakeAt: now, hand: true, pressed, red: undefined, unmet: undefined, ends: undefined, advice: undefined, failed: undefined, told: undefined, failures: 0 };
		});
		if (!kept) throw new ReviveRefused(`${line(name)} is open again: write to it there.`);
	} else {
		const { role, cwd, at } = hit.closed;
		if (!existsSync(role.file)) throw new ReviveRefused(`The conversation file of ${line(name)} is gone: ${role.file}`);
		if (cwd && !existsSync(cwd)) throw new ReviveRefused(`The folder of ${line(name)} is gone, and pi cannot reopen it without one: ${cwd}. Its conversation is still in ${role.file}`);
		if (!reopenRole(dir, role, now, { session, name, ...(cwd && { cwd }), why: 'It is opened again.', until: now + DAY, links: [], tickets: [], wake: reason, wakeAt: now, hand: true, ...(pressed && { pressed }), closed: at })) throw new ReviveRefused(`${line(name)} is open again: write to it there.`);
		note(role.file);
		forgetClosed(dir, session);
	}
	const red = redNow(dir, now), label = line(name), held = free ? critical : red;
	const when = free && critical ? 'Memory is critically short, so nothing opens now; it reopens as soon as that passes.' : !red ? 'It reopens within a minute or two.'
		: free ? 'It reopens within a minute or two, though the device is red; only critically short memory can hold it back, and the board then says so.' : `The device is red, so it waits up to ${ROOM_MS / 60_000} minutes for room.`;
	return { session, name, status: held ? 'waiting for room' : already ? 'already asked' : 'asked',
		text: `${already ? `${label} is already being reopened${words ? '; your words go with it' : ''}.` : `Wake requested for ${label}.`} ${when} Its waits stay as they were.` };
}
/** A tower's `boss_revive_main` on a put-away main of its workspace; undefined, at once, when `session` names none. A dead or quit main of that name there comes first: `rows` lists them. */
export function wakeByTower(dir: string, session: string, reason: string, o: { by: string; workspace?: string }, now: number, rows: () => Promise<DeadRow[]>) {
	const q = session.trim(), named = [...parkedRoles(dir).map(r => r.park), ...closedTabs(dir, now)].some(x => goesBy(x, q));
	return named ? rows().then(all => all.some(r => !putAway(r.record) && goesBy(r, q)) ? undefined : wakeAway(dir, session, { ...o, words: reason }, now)) : undefined;
}

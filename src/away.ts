import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Away, AwayLook, AwayRow, ClosedRow, PauseCondition, PauseHold, PauseRefused } from './contracts/pause.ts';
import { capDir, readCaps } from './capacity.ts';
import { fromTail, todoSnapshot } from './peertargets.ts';
import { devicePool } from './pool/store.ts';
import { line } from './safetext.ts';
import { type DeadRow, goesBy, idOfName, noteMissed, ownMail, readLedger, ReviveBusy, ReviveRefused, takeLock, updateLedger, type Missed } from './revive.ts';
import { changePark, holdRole, parkedRoles, readRecords, reopenRole, type Sleeping } from './roles.ts';
import { closedTabs, type ClosedTab, forgetClosed } from './selfwrap.ts';
import { diskFate } from './server/carfate.ts';
import { redNow } from './server/loadstate.ts';
import { parkedTodo, waitsOnLink } from './server/todoseek.ts';
import { repoAt } from './topic.ts';
import { BOSS, BY_HAND, CHECKS_MS, conditionOf, DAY, HIS_PAUSE, IN_BROKER, OVERDUE_MS, type Parked, putAway, ROOM_MS, standing, wakeWords } from './waitparking.ts';

// Paused work (docs/specs/2026-12-26-wait-parking.md, "The list"; docs/specs/2027-01-01-one-pause.md): one folded line, the list behind it, a look into one without opening it, his pause over it, and the wake by hand. The terminal, the page, `board_read`
// and the towers' tools all read it here, in the words of src/contracts/pause.ts.

/** A refusal with the code the page has its own words for. */
export class PauseRefusal extends ReviveRefused {
	why: NonNullable<PauseRefused['why']>;
	constructor(message: string, why: NonNullable<PauseRefused['why']>) { super(message); this.why = why; }
}
/** His pause without a time asks him once after this long. */
export const ASK_MS = 7 * DAY;

export type { Away, AwayLook, AwayRow, ClosedRow };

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
/** What a link names. `say`: what he reads for it, never a bare sha or uid; the subject where there is one. */
interface Named { subject?: string; say?: string; where?: string }
/** What the links of paused work name, by the files of this computer: a todo of a live or a paused main, a pool item, a car. Read again after a minute, since every snapshot asks. */
let names: { dir: string; at: number; of: Map<string, Named> } | undefined;
function behind(dir: string, links: readonly string[], now: number) {
	if (names?.dir !== dir || Math.abs(now - names.at) >= 60_000) names = { dir, at: now, of: new Map() };
	const { of } = names, fresh = links.filter(l => !of.has(l));
	if (fresh.length) {
		const caps = fresh.some(l => l.startsWith('todo:')) ? readCaps(capDir(join(dir, 'board')), now, true) : [], items = fresh.some(l => l.startsWith('item:')) ? devicePool(dir) ?? [] : [];
		for (const link of fresh) of.set(link, ((n) => ({ ...(n.subject && { say: n.subject }), ...n }))(nameOf(dir, link, caps, items)));
	}
	return of;
}
function nameOf(dir: string, link: string, caps: ReturnType<typeof readCaps>, items: NonNullable<ReturnType<typeof devicePool>>): Named {
	const ref = link.slice(link.indexOf(':') + 1);
	if (link.startsWith('item:')) { const it = items.find(x => x.id === ref); return it ? { subject: line(it.task.subject), where: `in ${it.project}` } : {}; }
	if (link.startsWith('car:')) { const say = line(((slip) => slip ? slip.tickets.join(', ') || slip.branch : '')(diskFate(dir, link)?.slip)); return say ? { say, where: `(${say})` } : {}; }
	if (!link.startsWith('todo:')) return link.startsWith('wait:') ? {} : { say: ref };
	const [s, n] = ref.split('#');
	for (const c of caps) {
		const id = n ? c.session.startsWith(s!) ? Number(n) : undefined : c.waitTodos?.find(t => t.uid === ref)?.id;
		if (id === undefined) continue;
		const subject = c.todos?.find(t => t.id === id)?.subject;
		return { ...(subject ? { subject: line(subject) } : {}), where: `${subject ? '' : `#${id} `}of ${line(c.line?.who ?? c.session.slice(0, 8))}` };
	}
	const asleep = parkedTodo(dir, ref);
	return asleep ? { subject: line(asleep.subject), where: `of ${line(asleep.main)}` } : {};
}
/** A link in words for him: what it names, a train by its code. Where nothing here names it, the todo of this main that waits on it, marked so, since that todo is not what it waits for. */
const sayLink = (dir: string, file: string, links: readonly string[], now: number) => (link: string): { name?: string; unnamed?: true } => {
	const name = behind(dir, links, now).get(link)?.say, own = name ? undefined : waitsOnLink(file, link);
	return name ? { name } : own ? { name: line(own), unnamed: true } : {};
};
/** The condition as the page and the terminal say it: a clock alone, other work, a check, or an answer of his. */
function saidOf(p: Parked, dir: string, file: string, since: number, now: number): PauseCondition | undefined {
	const c = conditionOf(p);
	if (!c) return;
	const until = c.check ? Math.min(c.until, since + CHECKS_MS) : c.until;
	if (c.boss) return { by: 'answer', until };
	if (!c.links?.length && !c.places?.length) return { by: c.check ? 'check' : 'time', until };
	const links = c.links ?? [], say = sayLink(dir, file, links, now), on = new Set<string>(), trains = new Set<string>(), unnamed = new Set<string>();
	for (const link of links) {
		const said = say(link);
		if (said.name) (said.unnamed ? unnamed : link.startsWith('train:') ? trains : on).add(said.name);
	}
	return { by: 'work', until, ...(on.size && { on: [...on] }), ...(trains.size && { trains: [...trains] }), ...(unnamed.size && { unnamed: [...unnamed] }) };
}
const holdOf = ({ byBoss: b, away, met, until }: Parked): PauseHold | undefined => b && { at: b.at, ...(b.until !== undefined && { until: b.until }), ...(b.why && { why: b.why }), ...(!away && { stopping: true as const }), ...(b.kept && { kept: true as const }), due: b.due ?? until, ...(met?.length && { met }) };
function rowOf(dir: string, { park: p, workspace, file, ended }: Sleeping, now: number): AwayRow {
	const { byBoss } = p, condition = saidOf(p, dir, file, ended.at, now), hold = holdOf(p), waking = p.wake && (!byBoss || p.pressed);
	const status = p.failed ? 'failed' : p.red ? 'red' : waking ? 'wake' : 'waiting';
	const need = status === 'waiting' && p.boss && !byBoss ? [p.boss.card, p.boss.need].filter(Boolean).join(' · ') : '';
	const unmet = p.unmet && p.wake, due = (waking ? p.wakeAt : undefined) ?? condition?.until ?? Infinity, late = !!p.critical || now - due >= OVERDUE_MS, overdue = !p.failed && due <= now && (late || status === 'waiting') ? due : undefined; // a wake just asked for is on its way
	const long = !!byBoss && !condition && !byBoss.kept && status === 'waiting' && now - byBoss.at >= ASK_MS;
	return { kind: 'parked', state: p.failed ? 'failed' : unmet ? 'unmet' : overdue !== undefined && late ? 'overdue' : need ? 'boss' : long ? 'long' : 'waits', by: byBoss ? 'boss' : p.auto ? 'sb' : p.byHim ? 'tab' : 'main',
		session: p.session, name: p.name, project: projectOf(p.cwd, workspace), workspace, since: byBoss?.at ?? ended.at, why: p.why, until: p.until, status, ...(condition && { condition }), ...(hold && { hold }), ...(need && { need }), ...(unmet && { unmet }), ...(overdue !== undefined && { overdue }), ...(p.critical && { critical: true as const }),
		...(p.failed && { error: p.failed, command: openCommand(file), unserved: p.failed === `No tower serves workspace ${workspace}` }) };
}
/** Those that wait for him first, the oldest first; then by the time they come back. */
export const inOrder = (a: AwayRow, b: AwayRow) => Number(!!a.condition) - Number(!!b.condition) || (a.condition ? a.condition.until - b.condition!.until : a.since - b.since) || a.name.localeCompare(b.name);
const closedRow = (c: ClosedTab): ClosedRow => ({ kind: 'closed', session: c.session, name: c.name, project: projectOf(c.cwd, c.role.workspace), workspace: c.role.workspace, why: c.why, at: c.at });

/** `live`: the sessions that are open now. One somebody reopened himself is no longer put away. */
export function awayOf(dir: string, now: number, live: ReadonlySet<string> = new Set(), only?: string): Away {
	const mine = (r: { workspace: string; session: string }) => !live.has(r.session) && (only === undefined || r.workspace === only);
	const all = parkedRoles(dir).map(r => rowOf(dir, r, now)).filter(mine).sort(inOrder), rows = all.filter(r => r.state === 'waits'), parked = new Set(all.map(r => r.session));
	const next = rows.find(r => r.condition && r.status === 'waiting' && r.overdue === undefined)?.condition!.until;
	return { rows, needs: all.filter(r => r.state !== 'waits'), closed: closedTabs(dir, now).map(closedRow).filter(r => mine(r) && !parked.has(r.session)), room: rows.filter(r => r.status === 'red').length, ...(next !== undefined && { next }) };
}

/** The conversation file behind a put-away session's id, for a reader of its history (net.ts `lookup`): no pi runs it. */
export function awayRef(dir: string, session: string, now: number) {
	const parked = parkedRoles(dir).find(r => r.park.session === session), closed = parked ? undefined : closedTabs(dir, now).find(c => c.session === session), role = parked ?? closed?.role;
	return role && { key: session, base: role.workspace, name: parked?.park.name ?? closed!.name, role: 'main', file: role.file };
}

const namedBy = (who: string) => ((q) => (x: { session: string; name: string }) => x.session === q || x.name.toLowerCase() === q.toLowerCase() || q.length >= 8 && x.session.startsWith(q))(who.trim());
/** The parked mains `who` names, in the words of `find`; a full session id names one alone. */
export function parkedBy(dir: string, who: string): Sleeping[] {
	const found = parkedRoles(dir).filter(r => namedBy(who)(r.park)), exact = found.filter(r => r.park.session === who.trim());
	return exact.length ? exact : found;
}
/** The one parked main or finished tab `who` names: its session id, 8 or more of its first characters, or its name. `workspace`: the only one the reader may look into. */
function find(dir: string, who: string, now: number, workspace?: string): { parked: Sleeping } | { closed: ClosedTab } | undefined {
	const q = who.trim(), hit = namedBy(who);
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
const named = (dir: string, links: readonly string[], now: number) => links.map(link => ((n) => [link, n?.subject && `«${n.subject}»`, n?.where].filter(Boolean).join(' '))(behind(dir, links, now).get(link)));
/** The link in a noted end: `<link> <state>`, with a pool item before it or without. */
const linkIn = (what: string) => what.split(' ').findLast(w => /^[a-z]+:/.test(w)) ?? '';
/** What it last said, its todos, its waits and its file, read without starting or changing anything. */
export function lookAway(dir: string, who: string, now: number, workspace?: string): AwayLook | undefined {
	const hit = find(dir, who, now, workspace);
	if (!hit) return;
	const file = 'parked' in hit ? hit.parked.file : hit.closed.role.file, folder = 'parked' in hit ? hit.parked.park.cwd : hit.closed.cwd;
	const tasks = (todoSnapshot(file)?.tasks ?? []) as { id: number; subject: string; status: string; metadata?: { waitsOn?: unknown; until?: unknown } }[], text = (v: unknown) => typeof v === 'string' && v ? v : undefined;
	const todos = tasks.filter(t => t.status !== 'deleted').map(({ id, subject, status, metadata: m }) => ({ id, subject, status, ...(text(m?.waitsOn) && { waitsOn: text(m?.waitsOn) }), ...(text(m?.until) && { until: text(m?.until) }) }));
	const answer = lastAnswer(file)?.slice(0, 4000), more = { ...(folder && { folder }), file, ...(answer && { answer }), todos };
	if ('closed' in hit) { const { at, ...row } = closedRow(hit.closed); return { ...row, since: at, waits: [], ...more }; }
	const { park } = hit.parked, row = rowOf(dir, hit.parked, now), mail = ownMail(readLedger(dir, file, park.session).missed, park).length;
	const links = [...new Set([...park.links, ...(park.met ?? []).map(m => linkIn(m.what))])], say = (link: string) => behind(dir, links, now).get(link)?.say, mine = sayLink(dir, file, links, now);
	if (row.hold?.met) row.hold = { ...row.hold, met: row.hold.met.map(m => ((name) => (name ? { ...m, name } : m))(say(linkIn(m.what)))) };
	return { ...row, waits: named(dir, park.links, now), ...(park.links.length && { waitsFor: park.links.map(link => ({ link, ...mine(link) })) }), ...(mail && { mail }), ...(park.wake && { wake: park.wake }), ...more };
}

/** The one he means, or why it cannot be paused. `open`: whether a tab is open now that goes by this id or name; one that is just closing may still be listed. */
function pausable(dir: string, who: string, now: number, open: (who: string) => boolean) {
	const hit = find(dir, who, now), q = who.trim();
	if (hit && 'parked' in hit) {
		if (hit.parked.park.joined && open(hit.parked.park.session)) throw new PauseRefusal(`${line(hit.parked.park.name)} is open again. A running main cannot be paused yet.`, 'running');
		return hit.parked;
	}
	if (hit) throw new PauseRefusal(`${line(hit.closed.name)} has wrapped: it has nothing to pause.`, 'closed');
	if (open(q) || readRecords(dir).some(({ record: r }) => r.role === 'main' && !r.ended && !r.handedOver && idOfName(r.file) === q)) throw new PauseRefusal('Its tab is open. A running main cannot be paused yet.', 'running');
	throw new PauseRefusal(`Nothing paused goes by ${line(q).slice(0, 40)}.`, 'gone');
}
/** 掛起 over work that is put away, or another time for what he has paused. It takes the revive lock, so that no pause is laid on a main that is just being opened. */
export function holdAway(dir: string, who: string, o: { until?: number; why?: string; open?(who: string): boolean }, now: number): { session: string; name: string; hold: PauseHold } {
	const { file, ended, park } = pausable(dir, who, now, o.open ?? (() => false)), busy = () => new PauseRefusal('sb is handling it just now: press again in a minute.', 'busy');
	if (o.until !== undefined && !(o.until > now && o.until <= now + 30 * DAY)) throw new ReviveRefused('The time is ahead of now, and at most 30 days.');
	let release: () => void;
	try { release = takeLock(dir, file, now); } catch (error) { throw error instanceof ReviveBusy ? busy() : error; }
	try {
		const unkept = park.wake === IN_BROKER || wakeWords(park).includes('message') && 'perhaps' as const; // an older sb leaves the text with the broker alone
		const held = holdRole(dir, file, ended.at, now, { until: o.until, why: o.why && line(o.why.trim()), ...(unkept && { unkept }) });
		if (!held) throw busy();
		return { session: park.session, name: park.name, hold: holdOf(held)! };
	} finally { release(); }
}
/** 先放著: the question after 7 days is answered, and not asked again in this pause. Before it is asked there is nothing to answer. */
export function keepHeld(dir: string, who: string, now: number): { session: string; name: string } {
	const hit = pausable(dir, who, now, () => false), { file, ended, park } = hit;
	if (!park.byBoss) throw new PauseRefusal(`${line(park.name)} waits for its own condition: there is nothing to keep.`, 'open');
	if (!park.byBoss.kept && rowOf(dir, hit, now).state !== 'long') throw new ReviveRefused(`${line(park.name)}: the boss is not asked about it yet, so there is nothing to keep.`);
	changePark(dir, file, ended.at, p => p.byBoss && !p.byBoss.kept ? { ...p, byBoss: { ...p.byBoss, kept: now } } : p);
	return { session: park.session, name: park.name };
}

/**
 * The wake by hand, by the boss or a tower: the server's next look reopens the same session in its folder. It settles no wait. `words` say what to do there and reach it as a message. A second press, and a press while its timer fires, find the
 * wake already asked for: there is one reopening. His own press (`by` BOSS, set where the page or his terminal proved him, and no `why`) does not wait for a red device.
 * His pause takes only his. Undefined when nothing put away goes by that name; a refusal throws.
 * `press`: another session asks with his words of this turn, which the caller has checked (quoted.ts), so it is his press. `dlv`: the receipt of his words (commandmail.ts). `critical`: memory is critically short now.
 */
export function wakeAway(dir: string, who: string, o: { by: string; words?: string; workspace?: string; /** Said instead of whose hand it was. */ why?: string; press?: boolean; critical?: boolean; /** When he typed the words that make this his press. */ said?: number; /** The same message as its sender left it without his words: the quoted one takes its place. */ plain?: { from: string; text: string }; /** The command center's receipt for the words, made only when they are newly kept. */ receipt?: () => string }, now: number): { session: string; name: string; status: 'asked' | 'waiting for room' | 'already asked'; text: string } | undefined {
	const hit = find(dir, who, now, o.workspace);
	if (!hit) return;
	const words = o.words?.trim(), { session, name } = 'parked' in hit ? hit.parked.park : hit.closed, his = (o.by === BOSS || !!o.press) && o.why === undefined, reason = o.why ?? (his ? BY_HAND : `${line(o.by)} opened it by hand.`), pressed = his ? true as const : undefined;
	const note = (file: string) => {
		if (!words) return;
		const { plain } = o, same = (m: Missed, from: string, text: string) => !m.broker && m.from === from.slice(0, 80) && m.text === text;
		if (o.said !== undefined && plain) updateLedger(dir, file, now, l => { if (!l.parkedDelivery?.pending) l.missed = l.missed.filter(m => !same(m, plain.from, plain.text) && !same(m, o.by, plain.text)); }); // a frozen batch counts its messages (parkdelivery.ts): better one of them twice
		if (!readLedger(dir, file, session).missed.some(m => same(m, o.by, words))) noteMissed(dir, file, now, o.by, words, o.receipt?.(), false, undefined, o.said !== undefined);
	};
	const red = redNow(dir, now);
	let already = false, critical = red && !!o.critical, free = his, barred = false, stale = false, asked = now;
	if ('parked' in hit) {
		const { file, ended } = hit.parked;
		const kept = changePark(dir, file, ended.at, p => {
			// A pause he pressed after those words is his later decision.
			stale = o.said !== undefined && standing(p) && p.byBoss!.at >= o.said;
			barred = stale || !his && standing(p);
			if (barred) return p;
			already = !!p.wake && !p.failed;
			if (already && his && !p.pressed) p = { ...p, pressed, red: p.critical && p.red, wake: p.wake!.endsWith(BY_HAND) ? p.wake : `${p.wake} ${BY_HAND}` }; // the first cause stays; his press counts as his input, and it waits for room no longer
			if (already) { critical ||= !!p.critical; asked = p.wakeAt ?? now; free ||= !!p.pressed; }
			note(file);
			return already ? p : { ...p, wake: reason, wakeAt: now, hand: true, pressed, red: undefined, unmet: undefined, ends: undefined, advice: undefined, failed: undefined, told: undefined, failures: 0 };
		});
		if (stale) throw new ReviveRefused(`${line(name)}: the boss paused it after those words; only he continues it, or new words of his that say to wake it.`);
		if (barred) throw new ReviveRefused(`${line(name)}: ${HIS_PAUSE}.${o.why === undefined ? ' If he told you in this turn to wake it, pass his words as quote.' : ''}`);
		if (!kept) throw new PauseRefusal(`${line(name)} is open again: write to it there.`, 'running');
	} else {
		const { role, cwd, at } = hit.closed;
		if (!existsSync(role.file)) throw new ReviveRefused(`The conversation file of ${line(name)} is gone: ${role.file}`);
		if (cwd && !existsSync(cwd)) throw new ReviveRefused(`The folder of ${line(name)} is gone, and pi cannot reopen it without one: ${cwd}. Its conversation is still in ${role.file}`);
		if (!reopenRole(dir, role, now, { session, name, ...(cwd && { cwd }), why: 'It is opened again.', until: now + DAY, links: [], tickets: [], wake: reason, wakeAt: now, hand: true, ...(pressed && { pressed }), closed: at })) throw new ReviveRefused(`${line(name)} is open again: write to it there.`);
		note(role.file);
		forgetClosed(dir, session);
	}
	const label = line(name), held = free ? critical : red, room = asked + ROOM_MS;
	const when = (free || red) && critical ? 'Memory is critically short, so nothing opens now; it reopens as soon as that passes.'
		: his ? 'The server checks now; only critically short memory can hold it back, and the board then says so.'
		: !red || free ? 'It reopens within a minute or two.' : room > now ? `The device is red, so it waits up to ${Math.ceil((room - now) / 60_000)} minutes for room, until ${new Date(room).toTimeString().slice(0, 5)}; from then on one tab opens a minute.`
		: 'The device is red and its time to wait for room is over: it opens at its turn, one tab a minute.';
	return { session, name, status: held ? 'waiting for room' : already ? 'already asked' : 'asked',
		text: `${already ? `${label} is already being reopened${words ? '; your words go with it' : ''}.` : his ? 'parked' in hit ? `Continuing ${label}.` : `Opening ${label} again.` : `Wake requested for ${label}.`} ${when} Its waits stay as they were.` };
}
/** A tower's `boss_revive_main` on a put-away main of its workspace; undefined, at once, when `session` names none. A dead or quit main of that name there comes first: `rows` lists them. `words`: his, when the tower passes them on. */
export function wakeByTower(dir: string, session: string, reason: string, o: { by: string; workspace?: string; words?: string; said?: number }, now: number, rows: () => Promise<DeadRow[]>) {
	const q = session.trim(), named = [...parkedRoles(dir).map(r => r.park), ...closedTabs(dir, now)].some(x => goesBy(x, q));
	return named ? rows().then(all => all.some(r => !putAway(r.record) && goesBy(r, q)) ? undefined : wakeAway(dir, session, { ...o, words: o.words ?? reason, press: o.words !== undefined, plain: { from: o.by, text: reason.trim() } }, now)) : undefined;
}

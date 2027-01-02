import { isAbsolute, resolve } from 'node:path';
import { parseLinks } from './pool/links.ts';
import { ticketsOf } from './claims.ts';
import { untilOf } from './todo/deadline.ts';
import { fieldsOf } from './header.ts';
import type { DatedLoop, LoopWaits } from './parkloops.ts';
import type { WaitIndex } from './pool/waitindex.ts';
import type { Ended, RoleRecord } from './roles.ts';
import { phrase } from './server/phrase.ts';

export const HOUR = 3600000, DAY = 24 * HOUR;
const WHY_MAX = 300;
/** On a red device a due wake that he did not press himself waits this long for room; a wake this late stands among those that need somebody. */
export const ROOM_MS = 10 * 60_000, OVERDUE_MS = 15 * 60_000;
/** A pause ends this long before a loop's minute: the server looks once a minute and pi takes a while to start. */
const LOOP_EARLY = 5 * 60_000;
export const MAIL_LIMIT = 'Reopen it with call_peer (to: main), at once with the boss\'s words of this turn as quote (a tower: boss_revive_main). Direct broker mail cannot wake this session; held in memory for at most 24h, lost on broker restart.';
export interface Check { command: string; cwd: string; minutes: number }
export interface BossWait { need: string; next: number; card?: string; round?: string; owner?: string; sent?: number }
export type ParkPlace = { id: string; line: string } | { id: string; launch: string; needs?: number[] };
/** What would have opened it while his pause lay over it. `what` is written as in `Parked.ends`, or is `message`, `answer`, or sb's words. */
export interface Met { what: string; at: number }
/** His pause over the work's own waits (docs/specs/2027-01-01-one-pause.md): while it stands, only his time or his press counts. `at`: the press, and the record's `ended.at`. */
export interface BossPause {
	at: number;
	/** His own time: the one condition he can set. */ until?: number;
	why?: string;
	/** The `ended.at` of a main that was put away before the press: answers and mail count from it. */ since?: number;
	/** The wait's own `until`, kept here while the pause stands. */ due?: number;
	/** He answered the question after 7 days: leave it. */ kept?: number;
}
export interface Parked {
	byBoss?: BossPause;
	/** Noted under his pause, each `what` once, at most 20. */ met?: Met[];
	/** Links whose end the last look under his pause could not see: the welcome does not call them open. */ unread?: string[];
	/** Intercom alone has a message, for a day: one from a tab with an older sb, or a handover. `perhaps`: the wake of another message stood already, over which an older sb writes nothing. */ unkept?: true | 'perhaps';
	/** When a look last found that no pi runs it. Until then his pause is on its way, and nothing opens it. */ away?: number;
	/** Queue identities at publication, before the session's capacity file goes. */ places?: ParkPlace[];
	boss?: BossWait;
	/** sb closed the idle tab without the main asking. */ auto?: true;
	/** He closed the tab or ended pi himself while every todo waited (server/handclose.ts). */ byHim?: true;
	/** Its time loops as they stood when it closed. */ loops?: DatedLoop[];
	/** When its wake was asked for, or fell due. */ wakeAt?: number;
	/** A due wake is held back because memory is critically short. */ critical?: true;
	/** When the pi that has it open now started: from then on its loops fire by themselves. */ joinedAt?: number;
	/** Somebody woke it by hand: no wait of it was settled. */ hand?: true;
	/** He pressed it open himself (away.ts): a red device does not hold it, only critically short memory. A field, since the words of a wake can come from an agent. */ pressed?: true;
	/** Its wake names a wait that can no longer be met. */ unmet?: true;
	/** What to do about the end its wake names, a line of the welcome. */ advice?: string;
	/** The ends its wake names (`<link> <state>`, with a pool item it posted before it, and `time` for its deadline): the look at waits does not say them again (server/waitwatch.ts). */ ends?: string[];
	/** Its waits as its capacity file had them, with when each was set: that file goes as the tab closes. */ waits?: WaitIndex['waits'];
	/** When this finished tab had wrapped by itself: it is opened again, not resumed from a wait. */ closed?: number;
	session: string; name: string; cwd?: string; until: number; why: string; links: string[]; tickets: string[];
	check?: Check; next?: number; errors?: number; output?: string;
	wake?: string; joined?: boolean; red?: boolean; failures?: number; failed?: string; told?: boolean; unservedAt?: number;
}
interface Row { id: number; uid?: string; subject: string; status: string; metadata?: unknown; description?: unknown; blockedBy?: unknown }
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
/** Only facts about this conversation, never words from the todo or the reason for parking. */
export function mustStayForBoss(facts: { questions: readonly string[]; branch?: readonly unknown[]; draft?: string; explicit?: boolean }, boss?: BossWait): string | undefined {
	const rest = facts.questions.filter(q => !boss || (/^W\d+$/.test(q) ? q !== boss.card : !boss.need.split('\n').includes(q.trim())));
	if (rest.length || boss?.card && facts.questions.filter(q => q === boss.card).length !== 1) return `waiting for the boss on ${rest.join(', ') || 'a uniquely named open card'}`;
	if (facts.draft?.trim()) return 'unsent draft';
	if (facts.branch && unanswered(facts.branch, !facts.explicit)) return facts.explicit ? 'unanswered question on the form' : 'unanswered question or open page to the boss';
}

/** Explicit requests waive both clocks, never the obligation to answer the last boss input. */
export function closeReason(f: { automatic: boolean; idle: number; since: number; answered: boolean }) {
	if (!f.answered) return 'unanswered';
	if (f.automatic && f.idle < 10 * 60_000) return 'idle';
	if (f.automatic && f.since < 30 * 60_000) return 'recent';
}
const textOf = (content: unknown) => typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap(p => object(p) && p.type === 'text' && typeof p.text === 'string' ? [p.text] : []).join('') : '';
export function bossInput(e: unknown): boolean {
	if (!object(e)) return false;
	if (e.type === 'custom_message') {
		if (e.customType === 'better-show' || byHisHand(e)) return true;
		if (e.customType !== 'intercom_message' || !object(e.details) || !object(e.details.message)) return false;
		const c = e.details.message.content;
		return object(c) && typeof c.text === 'string' && (fieldsOf(c.text)?.kind === 'wait_card' || parkedAnswer(c.text));
	}
	if (e.type !== 'message' || !object(e.message)) return false;
	const { role, toolName, details, isError } = e.message;
	if (role === 'user') return true;
	if (role !== 'toolResult' || isError || object(details) && details.cancelled) return false;
	if (toolName === 'ask_user_question' || toolName === 'ask_user') return !object(details) || !Array.isArray(details.unanswered) || !details.unanswered.length || Array.isArray(details.answers) && !!details.answers.length;
	return toolName === 'boss_wait_ask' && object(details) && (details.answered === true || Number(details.settled) > 0);
}
/** Read the same input sources after reload as during a turn. A failed turn and a tool call are not replies. */
export function conversation(branch: readonly unknown[]) {
	let reply = -1, commandAt: number | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i]; if (!object(e)) continue;
		const m = object(e.message) ? e.message : undefined;
		if (m?.role === 'bashExecution' && typeof m.timestamp === 'number') commandAt ??= m.timestamp;
		if (bossInput(e)) {
			const at = typeof m?.timestamp === 'number' ? m.timestamp : Date.parse(String(e.timestamp));
			return { index: i, at: Number.isFinite(at) ? at : undefined, answered: reply > i, reply, commandAt };
		}
		if (reply < 0 && m?.role === 'assistant' && m.stopReason === 'stop') reply = i;
	}
	return { index: -1, at: undefined, answered: true, reply, commandAt };
}
export const INPUT_END = 'straw-boss-input-end';
const inputKey = (branch: readonly unknown[], index: number) => {
	const entry = branch[index] as { id?: string; timestamp?: unknown; message?: { timestamp?: unknown } };
	return entry.id ?? `${entry.timestamp ?? entry.message?.timestamp}:${branch.slice(0, index).filter(bossInput).length}`;
};
/** Esc during a retry and failures without a final model message leave no reliable stop reason. Keep entry ids only. */
export function exceptionalEnd(branch: readonly unknown[], from: number, aborted: boolean) {
	const turn = branch.slice(from);
	const final = turn.findLast(e => object(e) && object(e.message) && e.message.role === 'assistant');
	const stop = object(final) && object(final.message) && final.message.stopReason;
	if (stop === 'stop' || !aborted && (stop === 'length' || stop === 'error')) return;
	const ids = turn.flatMap((e, i) => bossInput(e) ? [inputKey(branch, from + i)] : []);
	if (ids.length) return { ids, aborted: aborted || stop === 'aborted' };
}
/** Only settled failures pass to a successor. Pi retries in the same turn, so even an error inside the live turn is not a boundary. */
export function owedInput(s: { branch(): readonly unknown[]; turnFrom?: number }, through?: string) {
	const branch = s.branch(), words: string[] = [];
	const ends = new Map<string, boolean>();
	for (const e of branch) {
		if (object(e) && e.type === 'custom' && e.customType === INPUT_END && object(e.data) && Array.isArray(e.data.ids)) {
			for (const id of e.data.ids) if (typeof id === 'string') ends.set(id, e.data.aborted === true);
		}
	}
	let outcome: 'failed' | 'aborted' | undefined, id: string | undefined, noText = false, waiting = false, sent = false;
	for (let i = (s.turnFrom ?? branch.length) - 1; i >= 0; i--) {
		const e = branch[i]; if (!object(e)) continue;
		const m = object(e.message) ? e.message : e;
		if (m.role === 'assistant') {
			if (m.stopReason === 'stop') break;
			if (m.stopReason === 'aborted') outcome = 'aborted';
			if (m.stopReason === 'error' || m.stopReason === 'length') outcome = 'failed';
		}
		if (!bossInput(e)) continue;
		const key = inputKey(branch, i), aborted = ends.get(key);
		if (aborted ?? (outcome === 'aborted')) continue;
		if (aborted === undefined && !outcome) { waiting = true; continue; }
		if (key === through) sent = true;
		const text = textOf(m.content);
		if (!text.trim()) noText = true;
		else if (!sent) { words.push(text); id ??= key; }
	}
	return { id, text: words.reverse().join('\n'), noText, waiting: waiting || s.turnFrom !== undefined };
}
/** A parking welcome or a later batch contains one escaped line per kept message. */
export const WELCOME = 'sb: you parked this conversation at ', REOPENED = 'sb: this finished conversation had wrapped by itself at ';
/** Whose words a hand wake carries when he pressed it himself. */
export const BOSS = 'the boss';
/** How the welcome's first line ends when he opened the tab himself: with the board's button or command, or by starting pi on its file. */
export const BY_HAND = 'The boss opened it by hand.', OPENED = 'This conversation was reopened.';
const welcome = (text: string) => text.startsWith(WELCOME) || text.startsWith(REOPENED);
export const parkedAnswer = (text: string) => (welcome(text) || text.startsWith('Message from ')) && /^Message from (?:wait card|the boss|command center \([^\n]+\)): /m.test(text);
/** The text of a message intercom brought, else ''. */
export function brought(e: unknown) {
	if (!object(e) || e.type !== 'custom_message' || e.customType !== 'intercom_message' || !object(e.details) || !object(e.details.message)) return '';
	const c = e.details.message.content;
	return object(c) && typeof c.text === 'string' ? c.text : '';
}
/** He opened the put-away tab himself, with words or without: that counts as his input, but by itself it answers nothing. */
export function byHisHand(e: unknown) {
	const first = brought(e).split('\n')[0]!;
	return welcome(first) && (first.endsWith(BY_HAND) || first.endsWith(OPENED));
}
/** When this conversation last came back from a pause: its welcome is in the transcript, so a reload does not forget it. */
export function returnedAt(branch: readonly unknown[]) {
	const back = branch.findLast(e => welcome(brought(e))) as { timestamp?: unknown } | undefined;
	const at = Date.parse(String(back?.timestamp));
	return Number.isFinite(at) ? at : undefined;
}
/** An answer without what is certainly no question of its own: closed code blocks, code spans, and a `?` inside a URL. A quotation stays in: whether it asks him cannot be told. */
const spoken = (text: string) => text.replace(/^[ \t]*(`{3,}|~{3,})[^\n`]*\n(?:[^]*?\n)??[ \t]*\1[`~]*[ \t]*$/gm, ' ')
	.replace(/(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[^])*?(?<!`)\1(?!`)/g, ' ')
	.replace(/https?:\/\/[^\s"'`<>()[\]\u0080-\uffff]+/gi, url => /[?]\W*$/.test(url) ? '?' : ' ');
/** Whether something put to him since his last words still stands: a form with a part left out and, unless the main itself asks to park, a page, a command to run or a question mark in any answer since. */
function unanswered(branch: readonly unknown[], automatic: boolean) {
	const wrote = (e: unknown) => bossInput(e) && (!byHisHand(e) || parkedAnswer(brought(e)));
	let back = 0; // results of handed commands met so far, each for one hand-over before it
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i];
		if (!object(e)) continue;
		if (e.type !== 'message' || !object(e.message)) { if (wrote(e)) return false; if (e.customType === 'robot-hand-herdr') back++; continue; }
		const { role, toolName, details, isError } = e.message;
		if (role === 'toolResult' && !isError) {
			if ((toolName === 'ask_user_question' || toolName === 'ask_user') && object(details) && Array.isArray(details.unanswered) && details.unanswered.length) return true;
			if (automatic && toolName === 'show_doc') return true;
			// pi-robot-hand forgets the pane it watches when pi quits, so the result would reach nobody. A copied command has no result but his word; one in the prompt is a draft or a run. `run`: that turn waited for it.
			if (automatic && toolName === 'robot_hand' && object(details) && details.run === undefined && (details.status === 'clipboard' || String(details.status).startsWith('herdr-') && --back < 0)) return true;
		}
		if (wrote(e)) return false;
		if (automatic && role === 'assistant' && e.message.stopReason === 'stop' && /[?？]/.test(spoken(textOf(e.message.content)))) return true;
	}
	return false;
}
/** A bare date is not evidence of what must happen. Only a validated check can cover an unmarked dated wait. A todo that names this session's own loop waits for that loop's minute, and one blocked by another open todo waits as that one does; todos that only block each other wait for nothing.
 * A link to an open todo of this same list (`self`: whose it is) is such an order inside it, and no wait of the tab: what that todo waits for is on the list itself. */
export function waiting(tasks: readonly Row[], now: number, checked = false, boss?: { todo?: number }, loops?: LoopWaits, queue?: { place?: string; places?: ParkPlace[]; todos: ReadonlySet<number | string> }, self?: string) {
	const place = queue?.place;
	const open = tasks.filter(t => t.status !== 'completed' && t.status !== 'deleted'), ids = new Set(open.map(t => t.id));
	const links = new Set<string>(), keep: string[] = [], unclear: number[] = [], ready: number[] = [];
	/** The number of the open todo of this list that a link names. */
	const inside = (link: string) => {
		const [ref, n] = link.startsWith('todo:') ? link.slice(5).split('#') : [];
		return n ? (self?.startsWith(ref!) && ids.has(Number(n)) ? Number(n) : undefined) : ref && open.find(t => t.uid === ref)?.id;
	};
	const blockers = (t: Row): number[] => {
		const meta = object(t.metadata) ? t.metadata : {};
		if (meta.until != null || meta.sb) return [];
		if (meta.waitsOn == null) return Array.isArray(t.blockedBy) ? t.blockedBy.filter(id => ids.has(id)) : [];
		const parsed = parseLinks(meta.waitsOn), on = object(parsed) ? parsed.links.map(inside) : [];
		return on.every(id => typeof id === 'number') ? on : [];
	};
	const led = new Set(open.filter(t => !blockers(t).length).map(t => t.id)); // those whose blockers lead to a todo that is not blocked
	for (let n = -1; n !== led.size;) { n = led.size; for (const t of open) if (blockers(t).some(id => led.has(id))) led.add(t.id); }
	let earliest = Infinity, first = open.find(t => !blockers(t).length) ?? open[0];
	const ends = (at: number, t?: Row) => { if (at < earliest) { earliest = at; if (t) first = t; } };
	for (const t of open) {
		const meta = object(t.metadata) ? t.metadata : {}, on = meta.waitsOn, until = untilOf(meta.until), parsed = parseLinks(on);
		const timer = on === 'timer' && until !== undefined, delegated = t.id === boss?.todo && typeof on === 'string' && !!on.trim() && !parsed && on !== 'timer';
		const loop = typeof on === 'string' ? loops?.at.get(on.trim()) : undefined;
		if (blockers(t).length) { if (!led.has(t.id)) (keep.push(`#${t.id} ${t.subject.slice(0, 80)}`), unclear.push(t.id)); continue; }
		if (on == null && meta.until == null && !meta.sb && (queue?.todos.has(t.id) || t.uid && queue?.todos.has(t.uid))) continue;
		if (until !== undefined && until <= now || on == null && meta.until == null) ready.push(t.id);
		else if (meta.sb || meta.until != null && until === undefined || parsed === 'invalid' || !parsed && !timer && !delegated && loop === undefined && !(checked && on == null)) (keep.push(`#${t.id} ${t.subject.slice(0, 80)}`), unclear.push(t.id));
		else if (parsed) for (const link of parsed.links) if (!inside(link)) links.add(link);
		if (until !== undefined) ends(until, t);
		if (loop !== undefined) ends(loop - LOOP_EARLY, t);
	}
	if (loops?.next !== undefined) ends(loops.next - LOOP_EARLY); // a loop no todo names still has to fire
	const places = queue?.places;
	const missing = [ready.length ? `Work ready or due: ${ready.map(id => `#${id}`).join(', ')}. Do it first; if waiting, set waitsOn.` : '', keep.length ? `unclear wait: ${keep.join('; ')}. ${toWrite(open.filter(t => unclear.includes(t.id)))}` : ''].filter(Boolean);
	const refusal = missing.length ? `Stay open: ${missing.join(' ')} ${baton}` : !open.length && !boss && !place && !loops?.dated.length ? `No waiting-only list: add a waiting todo. ${baton}` : earliest <= now + HOUR ? 'Stay open: a wait or a loop ends within one hour.' : undefined;
	return { open, first, keep, unclear, ready, earliest, place, places, loops: loops?.dated ?? [], refusal, links: [...links], tickets: [...new Set(open.flatMap(ticketsOf))] };
}
const baton = 'Prefer a resource line or launch queue, then waitsOn pointing to preceding work (todo:, car:, train:, ticket:, item:, release:, wait:). Only for a fixed hour or no trackable end: timer with until or your time loop (loop:<uuid> in LoopList); say why no baton fits.';
/** What to write so that sb can follow the waits: the one missing field where that is certain, else the ways a wait can be written. */
function toWrite(rows: readonly Row[]) {
	const each = new Map<string, number[]>();
	for (const t of rows) {
		const meta = object(t.metadata) ? t.metadata : {}, on = typeof meta.waitsOn === 'string' ? meta.waitsOn.trim() : meta.waitsOn;
		const text = on == null && meta.until == null ? 'they only block each other: give one its waitsOn'
			: meta.until != null && untilOf(meta.until) === undefined ? 'write until as an ISO time'
			: !meta.sb && object(parseLinks(on)) ? 'they only wait for each other: give one a wait outside this list'
			: on === 'timer' ? 'waits on timer: write its until, an ISO time'
			: typeof on === 'string' && /^loop:\S+$/.test(on) ? 'no loop of yours fires for it: write the loop:<uuid> that LoopList shows'
			: '';
		each.set(text, [...(each.get(text) ?? []), t.id]);
	}
	const sure = [...each].filter(([text]) => text).map(([text, ids]) => `${ids.map(id => `#${id}`).join(', ')}: ${text}.`);
	return [...sure, ...(each.has('') ? ['A direct CLI or broker reply cannot wake you. On a delegated box a timer must be within 24 h.'] : [])].join(' ');
}
/** A tab that checks for itself wakes after so long at the latest, whatever its date. */
export const CHECKS_MS = 7 * DAY;
/** What brings it back by itself: under his pause only his time, else the work's own waits. None: it waits for him. Every list, word and count reads this, never `until`. */
export interface Condition { until: number; links?: string[]; places?: ParkPlace[]; check?: Check; boss?: BossWait }
export const conditionOf = (p: Parked): Condition | undefined => !p.byBoss ? { until: p.until, links: p.links, places: p.places, check: p.check, boss: p.boss } : p.byBoss.until ? { until: p.byBoss.until } : undefined;
/** "held": not yet, also while it is being stopped. "his": he pressed or typed, or his time came. "waits": no pause of his, so its own waits open it. */
export const mayWake = (p: Parked, now: number): 'waits' | 'his' | 'held' => !p.byBoss ? 'waits' : p.away && (p.pressed || now >= (p.byBoss.until ?? Infinity)) ? 'his' : 'held';
/** His pause stands against every wake but his own, also after his own could not be opened. His time counts once the server's look has made it a press, so no clock is asked here. */
export const standing = (p: Parked) => !!p.byBoss && (!!p.failed || mayWake(p, 0) === 'held');
/** For whoever asked for a wake under it: the refusal, and what becomes of a message. */
export const HIS_PAUSE = 'the boss paused it; only he continues it', KEPT_FOR_HIM = 'The boss paused it: it reads this when he continues.';
/** The wake an older sb writes, too, for a message whose text only the broker has. */
export const IN_BROKER = 'A local intercom message is waiting in the broker mailbox.';
/** The same for one whose text sb has too. Worded apart, so that the wake of an older sb can be told from it. */
export const QUEUED_HERE = 'An intercom message is waiting in the broker mailbox.';
/** What 「Wake now」 in `/boss wait` writes. An older sb lists a main he has paused there as well: then this text is his press. */
export const ASKED_IN_WAIT = 'The boss requested a wake in /boss wait.';
const MET_MAX = 20;
/** A wake as the pause notes it. The words differ by who wrote them, also in an older sb. */
const metWord = (wake: string) => /\bmessages?\b.*\b(?:arrived|waiting)\b/i.test(wake) ? 'message' : /^(?:The boss replied\.|A wait card was answered\.|W\d+ )/.test(wake) ? 'answer' : wake.slice(0, 300);
export const wakeWords = (p: Pick<Parked, 'wake' | 'ends'>) => p.ends?.length ? p.ends : p.wake ? [metWord(p.wake)] : [];
/** Notes what was met, each once. The same record when there is nothing new. */
export function meet(p: Parked, what: readonly string[], at: number): Parked {
	const had = p.met ?? [], fresh = [...new Set(what)].filter(w => !had.some(m => m.what === w)).slice(0, MET_MAX - had.length);
	return fresh.length ? { ...p, met: [...had, ...fresh.map(w => ({ what: w, at }))] } : p;
}
/** All the ends its welcome names, those met under his pause among them: nobody says them again. */
export const endsOf = (p: Pick<Parked, 'ends' | 'met'>) => p.ends || p.met?.length ? [...new Set([...(p.ends ?? []), ...(p.met ?? []).map(m => m.what)])] : undefined;
/** What to do about an end, once for each kind: the look at waits says no more of it. */
export const ADVICE: Record<string, string> = {
	landed: 'Clear that link from the todos that wait on it, and take those that then wait for nothing.',
	dropped: 'The todos that wait on it stay blocked: wait on what replaces it or, if nobody does that work, take it and clear waitsOn.',
	returned: 'The todos that wait on it stay blocked: wait on what replaces it or, if nobody does that work, take it and clear waitsOn.',
	ambiguous: 'The todos that wait on it stay blocked until their link names one thing.',
	unmet: 'Nothing here may end that wait: look where that work is done, then wait on another link or, if nobody does it, take it and clear waitsOn.',
	time: 'A date is no answer: if a todo waits for anything besides it, look where that stands first; then go on or set a new wait.',
};

/** The board's words for a pause nobody worded: the todo that ends it first, and how many more wait. */
export const waitName = ({ open, first }: ReturnType<typeof waiting>) => `${first?.subject.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Waiting'}${open.length > 1 ? ` (+${open.length - 1})` : ''}`;
/** A downgraded server knows deadlines but not queue wakes. */
const limit = (list: ReturnType<typeof waiting>, now: number, other: boolean) => list.place && !other && !Number.isFinite(list.earliest) ? now + DAY : now + 30 * DAY;
export const deadline = (list: ReturnType<typeof waiting>, now: number) => new Date(Math.min(list.earliest, limit(list, now, !!list.links.length))).toISOString();
export function reminder(list: ReturnType<typeof waiting>, now: number, early = false): string | undefined {
	if (!list.open.length && !list.place && !list.loops.length || list.earliest <= now + HOUR && !list.ready.length && !list.keep.length) return;
	return `${early ? '' : 'sb: idle 30 minutes. '}${list.place ? `Your ${list.place} place survives parking. ` : ''}${list.refusal ?? baton} Finish ready work first. Fill missing waits, then park with boss_wrap {summary:"what to watch"}. Keep the todos. Stay open for direct replies or another real reason.`;
}
/** A clock is a fallback, never evidence that another job finished. */
export const clockReason = (why: string, loop: boolean) => `${why.slice(0, 240)} — ${loop ? 'time loop' : 'fixed date'}; no preceding work linked.`;
function checkOf(value: unknown): Check {
	if (!object(value) || typeof value.command !== 'string' || !value.command.trim() || value.command.length > 4096 || value.command.includes('\0')) throw new Error('watch needs links or a check command');
	if (typeof value.cwd !== 'string' || !isAbsolute(value.cwd)) throw new Error('give the absolute working folder');
	const minutes = value.minutes ?? 5;
	if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 5 || minutes > 60) throw new Error('check minutes must be 5 to 60');
	if (process.platform === 'win32') throw new Error('check commands require process groups on this device');
	return { command: value.command, cwd: value.cwd, minutes };
}
export function lastAsk(until: number) {
	const at = new Date(until - HOUR), hour = at.getHours(), nine = new Date(until).setHours(9, 0, 0, 0);
	if (hour === 8 && until > nine) return nine;
	if (hour < 9) at.setDate(at.getDate() - 1);
	return hour < 9 || hour >= 20 ? at.setHours(20, 0, 0, 0) : at.getTime();
}
export function delegation(input: unknown, now: number) {
	if (!object(input) || input.boss === undefined) return;
	const b = input.boss;
	if (!object(b) || typeof b.need !== 'string' || !b.need.trim() || b.need.length > 1000 || /[\p{Cc}\p{Cf}]/u.test(b.need.replaceAll('\n', ''))) throw new Error('park.boss needs what he must give, in his language');
	if (b.card !== undefined && (typeof b.card !== 'string' || !/^W\d+$/.test(b.card))) throw new Error('Name the open card by id');
	if (b.todo !== undefined && (typeof b.todo !== 'number' || !Number.isSafeInteger(b.todo) || b.todo <= 0)) throw new Error('Name just the waiting todo by number');
	const next = b.askAt === undefined ? now + HOUR / 2 : untilOf(b.askAt);
	if (!next) throw new Error('boss.askAt must be an ISO time');
	return { need: b.need.trim(), next, card: b.card, todo: b.todo };
}
/** `summary`: the words of a one-call close. The time and the reason left out are the todos' own; without an open todo both must be given. */
export function parkRequest(input: unknown, list: ReturnType<typeof waiting>, now: number, cwd: string, session: string, name: string, summary?: string): Parked {
	if (list.refusal) throw new Error(list.refusal);
	if (!object(input)) throw new Error('park takes {until?, why?, watch?}');
	const told = list.open.length > 0 || !!list.place || !!list.loops.length, why = input.why ?? (phrase(summary, WHY_MAX) || (list.open.length ? waitName(list) : list.place ?? list.loops[0]?.what));
	if (typeof why !== 'string' || !why.trim() || why.length > WHY_MAX || /[\r\n]/.test(why)) throw new Error(`park needs why (one line of 1–${WHY_MAX} characters)`);
	const until = input.until === undefined && told ? now + 30 * DAY : untilOf(input.until);
	if (!until || until > now + 30 * DAY || until <= now + HOUR) throw new Error('park.until must be an ISO time more than one hour and at most 30 days ahead');
	const links = new Set(list.links), watch = input.watch;
	let check: Check | undefined;
	if (Array.isArray(watch) || typeof watch === 'string') {
		if (Array.isArray(watch) && !watch.every(link => typeof link === 'string')) throw new Error('watch must contain valid waitsOn links');
		const parsed = parseLinks(typeof watch === 'string' ? watch : watch.join(' '));
		if (!parsed || parsed === 'invalid') throw new Error('watch must contain valid waitsOn links');
		for (const link of parsed.links) links.add(link);
	} else if (watch !== undefined) {
		check = checkOf(watch);
		if (resolve(check.cwd) !== resolve(cwd)) throw new Error('the check must run in this session’s folder');
	}
	const b = delegation(input, now), end = Math.min(until, list.earliest, limit(list, now, !!(links.size || b || check)));
	if (b?.todo && !list.open.some(t => t.id === b.todo)) throw new Error('No such waiting todo');
	const timeOnly = !links.size && !list.place && !b && !check;
	if (timeOnly && !Number.isFinite(list.earliest)) throw new Error(`No wake condition. ${baton}`);
	return { session, name, cwd, ...(list.places?.length && { places: list.places }), why: timeOnly ? clockReason(why.trim(), !!list.loops.length) : why.trim(), until: end, ...(b && { boss: { need: b.need, next: object(input.boss) && input.boss.askAt !== undefined ? Math.min(b.next, Math.max(now, lastAsk(end))) : b.next, card: b.card } }), tickets: list.tickets, links: [...links], ...(list.loops.length && { loops: list.loops }), ...(check && { check, next: now }) };
}
export function validPark(p: unknown, at: number): p is Parked {
	if (!object(p) || typeof p.session !== 'string' || !p.session || typeof p.name !== 'string' || typeof p.why !== 'string' || typeof p.until !== 'number' || p.until <= at || p.until > at + 30 * DAY) return false;
	if (p.places !== undefined && (!Array.isArray(p.places) || !p.places.every(q => object(q) && typeof q.id === 'string' && ('launch' in q ? typeof q.launch === 'string' && (q.needs === undefined || Array.isArray(q.needs) && q.needs.every(Number.isSafeInteger)) : typeof q.line === 'string' && /^[a-z0-9-]{1,32}$/.test(q.line))))) return false;
	if (p.boss !== undefined && (!object(p.boss) || typeof p.boss.need !== 'string' || typeof p.boss.next !== 'number')) return false;
	if (p.cwd !== undefined && (typeof p.cwd !== 'string' || !isAbsolute(p.cwd))) return false;
	if (![p.links, p.tickets].every(a => Array.isArray(a) && a.every((x: unknown) => typeof x === 'string'))) return false;
	if (p.check !== undefined) try { checkOf(p.check); } catch { return false; }
	if (p.byBoss !== undefined && !(object(p.byBoss) && typeof p.byBoss.at === 'number' && (p.byBoss.until === undefined || typeof p.byBoss.until === 'number'))) return false;
	if (p.met !== undefined && !(Array.isArray(p.met) && p.met.every(m => object(m) && typeof m.what === 'string' && typeof m.at === 'number'))) return false;
	return (p.wake === undefined || typeof p.wake === 'string') && (p.output === undefined || typeof p.output === 'string');
}

/**
 * Put away: the one status of a main sb closed until its wait ends (docs/specs/2026-12-26-wait-parking.md, "One status"), read from its role record. Every reader asks here: such a main is neither ended, dead nor unknown, and it runs nothing.
 * `now`, for a reader that keeps its topic, tickets and claims for it: one that could not be reopened holds them until its deadline, and under his pause for as long as that stands.
 */
export function putAway<R extends Pick<RoleRecord, 'ended' | 'park' | 'handedOver'>>(r: R | undefined, now?: number): (R & { park: Parked; ended: Ended }) | undefined {
	return r?.park && r.ended?.reason === 'parked' && !r.handedOver && (now === undefined || !r.park.failed || r.park.byBoss || now < r.park.until) ? { ...r, park: r.park, ended: r.ended } : undefined;
}

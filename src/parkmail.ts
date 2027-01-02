import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { idOfName, noteMissed, noteQueued, sessionNotes } from './revive.ts';
import { changePark, parkedRoles, readRecords, type Sleeping, wakeParked } from './roles.ts';
import { line } from './safetext.ts';
import { closedTabs } from './selfwrap.ts';
import type { Kit } from './state.ts';
import { HIS_PAUSE, IN_BROKER, KEPT_FOR_HIM, meet, QUEUED_HERE, standing } from './waitparking.ts';

// What pi-intercom's own tool does with a message to a parked main (docs/specs/2026-12-26-wait-parking.md, "From the last turn to the next"). The broker knows only that the session is not connected, so sb wakes the main for
// mail that waits for it, and tells the sender whom it wrote to and whether that wakes it. pi-intercom is a foreign package: this reads its result and changes nothing there.

interface Details { delivered?: boolean; delivery?: string; outcomeKnown?: boolean; error?: boolean; reason?: string; recipientLabel?: string; messageId?: string }
interface Input { to?: unknown; action?: string; noWake?: boolean; message?: unknown; attachments?: unknown[] }
interface Known { session: string; name: string; parked?: string }

const LISTED = 8;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** What `to` names, in the broker's order: a full id, else a name in any case, else the first 8 or more characters of an id. */
function matches<T extends Known>(rows: readonly T[], to: string): T[] {
	const by = [rows.filter(r => same(r.session, to)), rows.filter(r => same(r.name, to)), to.length >= 8 ? rows.filter(r => r.session.toLowerCase().startsWith(to.toLowerCase())) : []];
	return by.find(found => found.length) ?? [];
}
/** Every session that goes by `to`, as far as sb knows: put away, open now, closed by itself, and any other whose role record is still here. */
function known(dir: string, to: string, open: readonly Known[], asleep: readonly Known[], now: number): Known[] {
	const rows = new Map<string, Known>([...closedTabs(dir, now).map(({ session, name }) => ({ session, name })), ...asleep, ...open].map(r => [r.session, r])); // the last word on a session is that it is open
	if (to.length >= 8) for (const { record: { file } } of readRecords(dir)) {
		const session = idOfName(file);
		if (session?.toLowerCase().startsWith(to.toLowerCase()) && !rows.has(session)) rows.set(session, { session, name: sessionNotes(file).name ?? session.slice(0, 8) });
	}
	return matches([...rows.values()], to).sort((a, b) => Number(b.parked !== undefined) - Number(a.parked !== undefined));
}

/** `remote`: a teammate's turn, or a chatter, whom the board shows towers only: they hear nothing of this computer's mains. */
export async function parkedMail({ s, cfg, guiDir, me }: Pick<Kit, 's' | 'cfg' | 'guiDir' | 'me'>, e: Pick<ToolResultEvent, 'content' | 'details' | 'input'>, remote: () => boolean) {
	const details = (e.details ?? {}) as Details, input = (e.input ?? {}) as Input, raw = input.to ?? details.recipientLabel;
	if (typeof raw !== 'string' || !raw.trim() || raw.includes('@')) return;
	const to = raw.trim(), queued = details.delivery === 'queued';
	// Delivered, answered, unconfirmed (it may still arrive), or asked and then given up: nothing to add.
	const refused = !queued && (details.delivered === false || details.delivery === 'failed' ? details.outcomeKnown !== false : details.error === true && details.delivered === undefined && details.messageId === undefined);
	if (!queued && !refused) return;
	const roles = parkedRoles(guiDir), owner = input.noWake ? undefined : wakes(roles, raw);
	const say = (text: string) => ({ content: [...e.content, { type: 'text' as const, text }] });
	// Under his pause nothing wakes it. The broker forgets after a day, so sb keeps the text itself, whether or not the broker took it, and whatever the refusal says.
	const mine = wakes(roles, raw), his = mine && standing(mine.park) ? mine : undefined;
	// Of a handover sb sees the next task alone: pi-intercom writes the rest itself. Nor does sb keep attachments, so the text says that there were some.
	const files = Array.isArray(input.attachments) ? input.attachments.length : 0;
	const body = typeof input.message !== 'string' || input.action === 'handover' ? undefined : !files ? input.message
		: `${input.message} (with ${files} attachment${files > 1 ? 's' : ''}, which ${queued ? 'went through intercom alone; it forgets them after a day' : 'did not arrive'})`;
	const alone = (r: Sleeping) => changePark(guiDir, r.file, r.ended.at, p => ({ ...(p.byBoss ? meet(p, ['message'], cfg.now()) : p), unkept: true }));
	const keep = (r: Sleeping) => {
		const name = remote() ? r.park.session : label(rowOf(r));
		if (body === undefined) {
			if (queued) alone(r);
			return say(`sb: ${name}: ${HIS_PAUSE}. ${queued ? 'The broker keeps this for at most 24 hours' : 'This did not reach it'}, and sb has no text of it. Write all of it into the message of a send to its full id (intercom {action: "send", to: "${r.park.session}", message}): sb keeps that until he continues.${remote() ? '' : ` ${NOW(r.park.session)}`}`);
		}
		noteMissed(guiDir, r.file, cfg.now(), me(), body, undefined, false, queued ? { ...(details.messageId && { id: details.messageId }) } : undefined);
		return say(`sb: ${name} is paused, and sb kept this message. ${KEPT_FOR_HIM} Do not send it again${input.action === 'ask' ? ', and expect no answer before that' : ''}.${files ? ' sb keeps no attachments: send those once it is open.' : ''}${remote() ? '' : ` ${NOW(r.park.session)}`}`);
	};
	// A refusal by name may have come from another session of that name: below it is his only when sb knows no other.
	if (his && (queued || details.reason === 'Session not found' || same(his.park.session, to))) return keep(his);
	// His pause may come before the look that opens it.
	const noted = !!mine && queued && body !== undefined && noteQueued(guiDir, mine.file, cfg.now(), me(), body, details.messageId);
	if (mine && queued && !noted) alone(mine);
	let woke = false;
	if (owner && queued) woke = !!wakeParked(guiDir, owner.park.session, noted ? QUEUED_HERE : IN_BROKER);
	else if (owner && details.reason === 'Session not found' && input.action === 'send' && body !== undefined) {
		noteMissed(guiDir, owner.file, cfg.now(), me(), body);
		wakeParked(guiDir, owner.park.session, 'A local intercom message is waiting in sb.');
		return { content: [{ type: 'text' as const, text: `sb kept the text for ${remote() ? owner.park.session : label(rowOf(owner))} and requested a wake.${files ? ' The broker did not accept the attachments; send those again when it is online.' : ''}` }] };
	}
	if (remote() && !his || !matches(roles.map(rowOf), to).length) return;
	// One he opened by hand keeps its record until it took its first message: the live list says that it is open.
	const open = (await s.c?.listSessions().catch(() => undefined))?.map(x => ({ session: x.id, name: x.name ?? x.id })), live = new Set(open?.map(x => x.session));
	const asleep = roles.filter(r => (open ? !live.has(r.park.session) : !r.park.joined)).map(rowOf);
	const all = known(guiDir, to, open ?? [], asleep, cfg.now()), one = all[0];
	if (!one || !all.some(r => r.parked !== undefined)) return;
	if (his && all.length === 1) return keep(his);
	if (remote()) return;
	const paused = matches(roles.filter(r => standing(r.park)).map(rowOf), to);
	if (all.length > 1) return say(`sb: ${all.length} sessions sb knows go by ${line(to).slice(0, 80)}: ${all.slice(0, LISTED).map(label).join('; ')}${all.length > LISTED ? `; and ${all.length - LISTED} more` : ''}. ${woke ? `sb has asked for the wake of ${owner!.park.session}` : queued ? 'The message waits for one of them, and sb cannot tell which' : 'The message reached none of them'}. ${HOW}${paused.length ? ` Not so ${paused.map(label).join('; ')}: ${HIS_PAUSE}, and sb keeps what is sent to its full id; only call_peer with his words of this turn as quote opens it before that.` : ''}`);
	const head = `sb: ${label(one)} is a parked main: its tab is closed until its wait ends.`;
	return say(woke ? `${head} sb has asked for its wake, and it reads this message once its tab is open; on a red device that can take a while. ${NOW(one.session)}`
		: queued ? `${head} This message does not wake it, and the broker keeps it for at most 24 hours. ${HOW}` : `${head} The message did not reach it and does not wake it. ${HOW}`);
}
const NOW = (session: string) => `If the boss told you in this turn to wake it, call_peer {to: "main", of: "${session}", message, quote: his words} opens it now.`;
const HOW = 'What wakes a parked main: call_peer {to: "main", of: its full id, message}, which opens it now when quote holds the words of this turn in which the boss told you to; the tower of its workspace (boss_revive_main); or a send to its full id without noWake.';
const rowOf = (r: Sleeping): Known => ({ session: r.park.session, name: r.park.name, parked: r.workspace });
const label = (r: Known) => `«${line(r.name)}» (session ${r.session}${r.parked === undefined ? '' : `, parked in workspace ${r.parked}`})`;
/** The one main such mail wakes. */
function wakes(roles: readonly Sleeping[], to: string) {
	const rows = roles.filter(r => r.park.session === to || r.park.name === to || to.length >= 8 && r.park.session.startsWith(to));
	return rows.length === 1 ? rows[0] : undefined;
}

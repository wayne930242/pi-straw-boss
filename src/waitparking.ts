import { isAbsolute, resolve } from 'node:path';
import { parseLinks } from './pool/links.ts';
import { ticketsOf } from './claims.ts';
import { untilOf } from './todo/deadline.ts';

export const HOUR = 3600000, DAY = 24 * HOUR;
export const MAIL_LIMIT = 'Direct broker mail cannot wake this session; held in memory for at most 24h, lost on broker restart.';
export interface Check { command: string; cwd: string; minutes: number }
export interface Parked {
	session: string; name: string; cwd?: string; until: number; why: string; links: string[]; tickets: string[];
	check?: Check; next?: number; errors?: number; output?: string;
	wake?: string; joined?: boolean; red?: boolean; failures?: number; failed?: string; told?: boolean;
}
export const holdsPark = (p: Parked, now: number) => !p.failed || now < p.until;
interface Row { id: number; subject: string; status: string; metadata?: unknown; description?: unknown }
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const person = /\b(?:boss|user|customer|client|people|person|human|password|credential|approval|approve|permission|decision|manual|uat|sign[- ]?off|login|confirmation|consent|feedback|otp|2fa|answer|reply|response|upload)\b|老闆|使用者|本人|客戶|對方|客人|密碼|驗證碼|核准|批准|同意|決策|授權|交付檔案|人工|驗收|轉達|回覆|回應|提供檔案|人選|選擇|等(?:你|他|她)|確認|答覆|裁示|選方案/i;
const waitingWords = /等|待|候|回覆|回信|決定|確認|看過|\b(?:(?:a?wait)(?:s|ing|ed)?|pending|after|until)\b/i;
const direct = /\b(?:cli|direct broker|broker mail|another (?:machine|device|computer)|other (?:machine|device|computer)|remote intercom|remote broker)\b|跨機直送|外機直送|另一台|命令列/i;
/** One decision for a todo, a parking reason, a pool post or the session's open cards/questions. Broker delivery and unrecognised waits are independent blockers. */
export type WaitUse = 'wrap' | 'park';
export function mustStayForBoss(facts: { text: string } | { questions: readonly string[]; branch?: readonly unknown[] }, use: WaitUse): string | undefined {
	if ('text' in facts) return person.test(facts.text) ? 'may need the boss' : undefined;
	if (facts.questions.length) return `waiting for the boss on ${facts.questions.join(', ')}`;
	if (use === 'park' && facts.branch && unanswered(facts.branch)) return 'unanswered question in your last message to the boss';
}
function unanswered(branch: readonly unknown[]) {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i];
		if (!object(e) || e.type !== 'message' || !object(e.message)) continue;
		const { role, content } = e.message;
		if (role === 'user') return false;
		if (role !== 'assistant') continue;
		const text = typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap(part => object(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('') : '';
		if (text.trim()) return /[?？][\s*_'"’”」』）)]*$/u.test(text);
	}
	return false;
}
export const humanWait = (text: string, use: WaitUse) => direct.test(text) ? 'a direct CLI or broker reply cannot wake you' : mustStayForBoss({ text }, use);

/** Never infer that a prose wait is machine-observable. A date beside it does not turn it into a timer. */
export function waiting(tasks: readonly Row[], now: number) {
	const open = tasks.filter(t => t.status !== 'completed' && t.status !== 'deleted');
	const links = new Set<string>(), keep: string[] = [], ready: number[] = [];
	let earliest = Infinity;
	for (const t of open) {
		const meta = object(t.metadata) ? t.metadata : {}, on = meta.waitsOn, until = untilOf(meta.until), parsed = parseLinks(on);
		const text = `${t.subject} ${t.description ?? ''} ${on ?? ''}`;
		const unclear = (on !== undefined && on !== null && (!parsed || parsed === 'invalid')) || (meta.until !== undefined && meta.until !== null && until === undefined) || meta.sb;
		const prose = until !== undefined && (!parsed || parsed === 'invalid') && waitingWords.test(text);
		const reason = humanWait(text, 'park') ?? (unclear || prose ? 'unclear wait' : undefined);
		if (!unclear && (until !== undefined ? until <= now : !parsed)) ready.push(t.id);
		else if (reason) keep.push(`#${t.id} ${t.subject.slice(0, 80)}: ${reason}`);
		if (parsed && parsed !== 'invalid') for (const link of parsed.links) links.add(link);
		if (until !== undefined) earliest = Math.min(earliest, until);
	}
	const refusal = keep.length ? `Stay open: ${keep.join('; ')}. If machine-only, put a valid link in waitsOn. For a timer name the date’s own event and leave waitsOn empty.` : !open.length || ready.length ? 'No waiting-only list: work is ready or due, or the list is empty.' : earliest <= now + HOUR ? 'Stay open: a wait ends within one hour.' : undefined;
	return { open, keep, ready, earliest, refusal, links: [...links], tickets: [...new Set(open.flatMap(ticketsOf))] };
}
export function reminder(list: ReturnType<typeof waiting>, now: number): string | undefined {
	if (!list.open.length || list.ready.length) return;
	if (list.keep.length) return `sb: ${list.refusal} Do not move these waits to the pool or ask again.`;
	if (list.refusal) return;
	const until = new Date(Math.min(list.earliest, now + 30 * DAY)).toISOString();
	return `sb: idle 30 minutes; only long waits remain. Check your last words to the boss: an unanswered question or an outside person’s reply keeps you here. If no boss input, direct broker reply, draft or local-only work is outstanding, call boss_wrap {park:{until:"${until}",why:"what to watch"}}. Your links are watched automatically. Optional watch: an array of links or {command,cwd,minutes:5} (your folder, every 5–60 min; exit 0 ready, 75 waiting). No handoff, ticket or pool move. If unsure, stay open.`;
}
function checkOf(value: unknown): Check {
	if (!object(value) || typeof value.command !== 'string' || !value.command.trim() || value.command.length > 4096 || value.command.includes('\0')) throw new Error('watch needs links or a check command');
	if (typeof value.cwd !== 'string' || !isAbsolute(value.cwd)) throw new Error('give the absolute working folder');
	const minutes = value.minutes ?? 5;
	if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 5 || minutes > 60) throw new Error('check minutes must be 5 to 60');
	if (process.platform === 'win32') throw new Error('check commands require process groups on this device');
	return { command: value.command, cwd: value.cwd, minutes };
}
export function parkRequest(input: unknown, list: ReturnType<typeof waiting>, now: number, cwd: string, session: string, name: string): Parked {
	if (list.refusal) throw new Error(list.refusal);
	if (!object(input) || typeof input.why !== 'string' || !input.why.trim() || input.why.length > 300 || /[\r\n]/.test(input.why)) throw new Error('park needs why (one line of 1–300 characters)');
	const reason = humanWait(input.why, 'park'); if (reason) throw new Error(`Stay open: ${reason}`);
	const until = untilOf(input.until);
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
	return { session, name, cwd, why: input.why.trim(), until: Math.min(until, list.earliest), tickets: list.tickets, links: [...links], ...(check && { check, next: now }) };
}
export function validPark(p: unknown, at: number): p is Parked {
	if (!object(p) || typeof p.session !== 'string' || !p.session || typeof p.name !== 'string' || typeof p.why !== 'string' || typeof p.until !== 'number' || p.until <= at || p.until > at + 30 * DAY) return false;
	if (p.cwd !== undefined && (typeof p.cwd !== 'string' || !isAbsolute(p.cwd))) return false;
	if (![p.links, p.tickets].every(a => Array.isArray(a) && a.every((x: unknown) => typeof x === 'string'))) return false;
	if (p.check !== undefined) try { checkOf(p.check); } catch { return false; }
	return (p.wake === undefined || typeof p.wake === 'string') && (p.output === undefined || typeof p.output === 'string');
}

import { join } from 'node:path';
import { capDir, readCaps } from '../capacity.ts';
import { fileId, todoSnapshot } from '../peertargets.ts';
import { readRecords } from '../roles.ts';
import { putAway } from '../waitparking.ts';
import { backTodo, diskFate } from '../server/carfate.ts';
import { inFlight } from '../server/carplace.ts';
import { parkedLists } from '../server/todoseek.ts';
import { waitResolver } from '../server/waitresolve.ts';
import { line } from '../safetext.ts';
import { ridingLinks } from '../todo/handed.ts';
import { lineageOf } from './lineage.ts';
import { parseLinks } from './links.ts';
import { releaseReached, releaseTargets } from './releases.ts';
import { devicePool } from './store.ts';

// A wait in words wakes nobody. When the words name work sb can follow, the write is refused with the link that does (docs/specs/2026-12-29-wait-links.md; the boss, 2026-12-29: 「怎麼好像都是排時間？」). Only an id, an exact
// name and a known app count, and only while the thing is open: real waits also mention commits, closed tickets and their own page.

interface Todo { id: number; uid?: string; subject: string; status: string; ticket?: string }
export interface Offer { link: string; id?: number; subject?: string }
/** What the words name, and the links that stand for it. `main`: a session, so the todo meant may be on its list or not yet. */
export interface Named { said: string; main?: { session: string; name: string }; offers: Offer[]; more?: number }

const SHOWN = 5;
/** Any of these may be a name worth a look at the disk. Main names are checked beside it. */
const MAYBE = /[a-f\d]{7}|\b[tp]_[a-z2-7]{10}\b|\d{4}-\d{2}-\d{2}-[a-z]|[A-Za-z][\w/.]*[-#]\d|@\d|\d\.\d/i;
const ONLY_NAMED = /only named:\s*(\S.*)$/is;
/** The way out, kept in the wait itself: the thing is mentioned, and why it is not what the todo waits for. */
export const onlyNamed = (words: string) => (ONLY_NAMED.exec(words)?.[1]?.trim().length ?? 0) >= 3;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `name` as it stands, not as part of a longer word or of a path. A Chinese name has no word edge to look for. */
const says = (words: string, name: string) => new RegExp(`${/^\w/.test(name) ? '(?<![\\w/-])' : ''}${escape(name)}${/\w$/.test(name) ? '(?![\\w-])' : ''}`).test(words);
/** What two texts share: their words, and for Chinese each pair of characters. */
export const parts = (s: string) => new Set([...s.toLowerCase().matchAll(/[a-z0-9][a-z0-9.-]+/g)].map((m) => m[0]).concat([...s.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map((m) => m[1]!)));
/** Whether a wait is words at all: a link, a timer, a loop and a monitor have their own ways to end. */
export const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && parseLinks(value) === undefined && !/^(?:timer|(?:loop|monitor):\S+)$/i.test(value.trim());

/** What sb knows on this computer, read when first asked for. One world serves one call. */
export function nameWorld(dir: string, me: string, now: number) {
	const once = <T>(read: () => T) => { let got: { v: T } | undefined; return () => (got ??= { v: read() }).v; };
	const caps = once(() => readCaps(capDir(join(dir, 'board')), now, true)), records = once(() => readRecords(dir)), items = once(() => devicePool(dir) ?? []);
	const resolve = once(() => waitResolver(dir, caps(), items(), []));
	const memo = once(() => ({ records: records() })), head = (session: string) => lineageOf(dir, session, memo()).at(-1)!;
	/** The mains sb put away, by session: closed, with a list that stands. */
	const asleep = once(() => new Map(records().flatMap(({ record: r }) => ((p) => (p ? [[p.park.session, p.park.name] as const] : []))(putAway(r)))));
	const name = (session: string) => caps().find((c) => c.session === session)?.line?.who ?? asleep().get(session) ?? '';
	return {
		me, dir, caps, items,
		/** The lists of the mains sb put away. */
		parked: once(() => { const live = new Set(caps().map((c) => c.session)); return parkedLists(dir).filter((c) => !live.has(c.session)); }),
		/** The todo that a car which came back needs again, for the look at circles. */
		carTodo: (head: string) => backTodo(dir, head),
		/** The main a session id stands for now: itself or its successor, alive or parked. */
		main(prefix: string): { session: string; name: string } | undefined {
			const known = new Set([...caps().map((c) => c.session), ...records().filter((r) => r.record.role === 'main').map((r) => fileId(r.record.file))]);
			const heads = new Set([...known].filter((id) => id.toLowerCase().startsWith(prefix.toLowerCase())).map(head)), [session] = heads;
			return heads.size === 1 && session !== me && (caps().some((c) => c.session === session) || asleep().has(session!)) ? { session: session!, name: name(session!) } : undefined;
		},
		/** The mains, live or put away, with a name no other has. */
		names: once(() => { const all = [...new Map([...asleep(), ...caps().flatMap((c) => (c.line?.who ? [[c.session, c.line.who] as const] : []))])].map(([session, name]) => ({ session, name })); return all.filter((x) => x.session !== me && x.name.length >= 4 && all.filter((y) => y.name === x.name).length === 1); }),
		todos(session: string): Todo[] {
			const file = records().find((r) => fileId(r.record.file) === session)?.record.file, list = (file && todoSnapshot(file)?.tasks) as (Todo & { metadata?: { ticket?: unknown } })[] | undefined;
			return (list ?? []).filter((t) => t.uid && (t.status === 'pending' || t.status === 'in_progress' || ridingLinks(t).length)).map((t) => ({ ...t, subject: String(t.subject), ...(typeof t.metadata?.ticket === 'string' && { ticket: t.metadata.ticket }) }));
		},
		/** Whether sb knows the thing and it has not ended. */
		async open(link: string): Promise<boolean> {
			if (link.startsWith('car:')) return inFlight(diskFate(dir, link));
			if (link.startsWith('release:')) return !(await releaseReached(dir, link));
			if (/^(?:ticket|item):/.test(link)) return items().some((it) => (it.state === 'open' || it.state === 'claimed') && link === (link.startsWith('item:') ? `item:${it.id}` : `ticket:${it.source?.id}`));
			const f = await resolve()(link);
			return f.state === 'open' && !f.unknown && (!link.startsWith('todo:') || f.knownOpen === true);
		},
	};
}
export type NameWorld = ReturnType<typeof nameWorld>;

const offer = (t: Todo): Offer => ({ link: `todo:${t.uid}`, id: t.id, subject: t.subject });
/** The todos the words can mean, best match first: what the texts share, then work under way, then the newer one. */
function ranked(words: string, todos: Todo[]): Todo[] {
	const said = parts(words), score = (t: Todo) => [...parts(`${t.subject} ${t.ticket ?? ''}`)].filter((p) => said.has(p)).length;
	return todos.map((t) => ({ t, n: score(t) })).sort((a, b) => b.n - a.n || Number(b.t.status === 'in_progress') - Number(a.t.status === 'in_progress') || b.t.id - a.t.id).map(({ t }) => t);
}

/** The words without the names that they set aside themselves: one that is told, or that something does not depend on, and the names in a step that comes after the wait (a sentence that begins with "then"), unless the step begins with
 * the name of a main, a car, a ticket or other work: then that is waited for as well. A name in brackets or with a date behind it stays: real waits say who does it there. `names`: the live mains'. */
const LATER = /(?<=[;；.。]\s*)(?:then|然後|之後再)\s+([^;；.。]*)/gi, ASIDE = /(不以|不擋|不等|不影響|\btell|告訴|\breport to)\s*(?:main |tab )?[\w-]*\w/gi;
const KIND = /^(?:(?:the|main|tab|car|train|item|ticket|todo|release)\s+)*/i, WORK = /^(?:[\da-f]{7,40}(?!\w)|(?:car|train|item|ticket|todo|release|wait):\S|[A-Za-z][\w/.]*[-#]\d|\d{4}-\d{2}-\d{2}-[a-z]|[pt]_[a-z2-7]{10}(?!\w))/i;
export const waitedWords = (words: string, names: readonly string[] = []) => words.replace(LATER, (step: string, rest: string) => {
	const first = rest.replace(KIND, '');
	return WORK.test(first) || names.some((n) => first.startsWith(n) && says(first, n)) ? step : ' ';
}).replace(ASIDE, '$1');

/** The open work the words of a wait name. `own`: the waiting todo's subject and ticket, which name its own work. `brief`: whether there is any, without reading another main's list. */
export async function namedWork(text: string, world: NameWorld, { own = '', brief = false }: { own?: string; brief?: boolean } = {}): Promise<Named[]> {
	const words = waitedWords(text, world.names().map((n) => n.name)), found: Named[] = [], links = new Set<string>(), mains = new Map<string, Named['main'] & {}>();
	const add = async (link: string) => {
		const parsed = parseLinks(link), one = typeof parsed === 'object' ? parsed.links[0]! : undefined;
		if (!one || links.has(one) || !(await world.open(one))) return;
		links.add(one); found.push({ said: one.slice(one.indexOf(':') + 1), offers: [{ link: one }] });
	};
	const all = (re: RegExp) => [...words.matchAll(re)];
	for (const n of world.names()) if (says(words, n.name)) mains.set(n.session, n);
	if (MAYBE.test(words)) {
		for (const [token] of all(/(?<!\w)(?:car|train|item|todo|ticket|release|wait):[\w/.@#+-]+/g)) await add(token.replace(/[.#]+$/, ''));
		for (const [token] of all(/(?<!\w)t_[a-z2-7]{10}(?!\w)/g)) await add(`todo:${token}`);
		for (const [token] of all(/(?<!\w)p_[a-z2-7]{10}(?!\w)/g)) await add(`item:${token}`);
		for (const [token] of all(/(?<![\w/-])\d{4}-\d{2}-\d{2}-[a-z]{1,2}(?![\w/-])/g)) await add(`train:${token}`);
		for (const [, id, number] of all(/(?<![\w-])([a-f\d]{8}(?:-[a-f\d]{1,4}){0,4}[a-f\d]*)(?:\s?#([1-9]\d{0,8}))?(?![\w-])/gi)) {
			const main = world.main(id!);
			if (!main) continue;
			const t = number && !brief ? world.todos(main.session).find((x) => x.id === Number(number)) : undefined;
			if (t && !links.has(`todo:${t.uid}`)) { links.add(`todo:${t.uid}`); found.push({ said: `${main.session.slice(0, 8)}#${t.id}`, offers: [offer(t)] }); } else if (!t) mains.set(main.session, main);
		}
		for (const [token] of all(/(?<![\w/-])(?=[a-f]*\d)[a-f\d]{7,40}(?![\w/-])/gi)) if (![...mains.keys()].some((s) => s.startsWith(token.toLowerCase()))) await add(`car:${token}`);
		if (/[A-Za-z][\w/.]*[-#]\d/.test(words)) await tickets();
		if (/@\d|\d\.\d/.test(words)) await releases();
	}
	for (const main of mains.values()) {
		if (brief) { found.push({ said: main.session.slice(0, 8), main, offers: [] }); continue; }
		const todos = ranked(words, world.todos(main.session));
		if (todos.some((t) => links.has(`todo:${t.uid}`))) continue; // the words already gave the very todo
		found.push({ said: main.session.slice(0, 8), main, offers: todos.slice(0, SHOWN).map(offer), ...(todos.length > SHOWN && { more: todos.length - SHOWN }) });
	}
	return found;

	/** A ticket with a record here ends its link. For any other the todo of the main that works on it does. */
	async function tickets() {
		const ids = new Set(world.items().flatMap((it) => (it.source?.id && /[A-Za-z]/.test(it.source.id) ? [it.source.id] : [])));
		for (const id of ids) if (says(words, id) && !says(own, id)) await add(`ticket:${id}`);
		const rows = world.caps().filter((c) => c.session !== world.me).flatMap((c) => (c.tickets ?? []).filter((t) => t.status !== 'completed').map((t) => ({ ...t, session: c.session })));
		for (const id of new Set(rows.map((r) => r.id))) {
			if (!/[A-Za-z]/.test(id) || !says(words, id) || says(own, id) || [...links].some((l) => l.toLowerCase() === `ticket:${id.toLowerCase()}`)) continue;
			const holders = [...new Set(rows.filter((r) => r.id === id).map((r) => r.session))];
			if (brief) { found.push({ said: id, offers: [] }); continue; }
			const todos = holders.flatMap((s) => world.todos(s)).filter((t) => t.ticket?.toLowerCase() === id.toLowerCase() || says(t.subject, id)).filter((t) => !links.has(`todo:${t.uid}`));
			for (const t of todos) links.add(`todo:${t.uid}`);
			if (todos.length) found.push({ said: id, offers: ranked(words, todos).slice(0, SHOWN).map(offer) });
		}
	}
	/** `<app>/<env>@<version>`, or an app and a version in the words. Only a target with a release on record can end the wait. */
	async function releases() {
		const versions = all(/(?<![\w.])v?(\d+(?:\.\d+)+(?:-[\w.]+)?)(?![\w])/g).map((m) => m[1]!);
		const targets = versions.length ? await releaseTargets(world.dir) : [];
		for (const target of targets) {
			const [app, env] = target.split('/') as [string, string];
			if (!says(words, app) || (targets.filter((t) => t.startsWith(`${app}/`)).length > 1 && !says(words, env))) continue;
			for (const v of versions) await add(`release:${target}@${v}`);
		}
	}
}

/** Why the write is refused, with the exact replacement and the one way out. */
export function namedRefusal(named: readonly Named[], subject?: string): string {
	const shown = (o: Offer) => (o.id === undefined ? o.link : `${o.link} (#${o.id} "${line(o.subject!).slice(0, 80)}")`);
	const each = named.slice(0, SHOWN).map((n) => {
		if (!n.main) return `${line(n.said)}: ${n.offers.map(shown).join(', ')}`;
		const who = `main ${n.said}${n.main.name ? ` "${line(n.main.name).slice(0, 60)}"` : ''}`, ask = `call_peer {to:"main", of:"${n.said}", ask:true, message:"Which todo of yours covers <what I wait for>? Add one if none does. Answer with its todo:<uid>."}`;
		return n.offers.length ? `${who}: ${n.offers.map(shown).join(', ')}${n.more ? `, and ${n.more} more` : ''}. None fits: ${ask}` : `${who} has no open todo to follow: ${ask}`;
	});
	return `waitsOn${subject ? ` of "${line(subject).slice(0, 60)}"` : ''} names work sb can follow. Words wake nobody; a link wakes you when it ends. Set waitsOn to the link instead (several, space-separated: all must end); until may stay beside it as the latest time to look. ${each.join('. ')}. If it is only mentioned and something else ends the wait, end the words with "only named: <why>".`;
}

/** The parking hint for waits in words, with what the todo tool would answer to them, so that the next write is the right one. */
export async function unclearRefusal(list: { open: readonly { id: number; subject: string; metadata?: unknown }[]; unclear: readonly number[]; refusal?: string }, dir: string, me: string, now: number): Promise<string> {
	const world = nameWorld(dir, me, now), said: string[] = [];
	for (const t of list.open) if (list.unclear.includes(t.id)) {
		const named = await wordsNaming(t, world).catch(() => []);
		if (named.length) said.push(namedRefusal(named, t.subject));
	}
	return [list.refusal, ...said].join(' ');
}
/** How many open waits of a list name work in words: the number that says whether the rule holds. */
export async function countNamed(snapshot: unknown, world: NameWorld): Promise<number> {
	let n = 0;
	for (const t of ((tasks) => (Array.isArray(tasks) ? tasks : []))((snapshot as { tasks?: unknown } | undefined)?.tasks)) if ((t?.status === 'pending' || t?.status === 'in_progress') && (await wordsNaming(t, world, true)).length) n++;
	return n;
}
/** The work one todo's wait names in words; none for a link, a plain wait or one that says it is only named. */
export async function wordsNaming(task: { subject?: unknown; metadata?: unknown }, world: NameWorld, brief = false): Promise<Named[]> {
	const m = (task.metadata ?? {}) as { waitsOn?: unknown; ticket?: unknown };
	return isWords(m.waitsOn) && !onlyNamed(m.waitsOn) ? namedWork(m.waitsOn, world, { own: `${String(task.subject ?? '')} ${typeof m.ticket === 'string' ? m.ticket : ''}`, brief }) : [];
}

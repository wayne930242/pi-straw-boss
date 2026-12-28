import {untilOf,timeBlocked} from './timeblock.ts';
import { parseLinks, waitLinks } from './links.ts';
import { poolMark } from './waits.ts';
import { ridingLinks } from '../todo/handed.ts';

interface TodoKey { id: number; uid?: string }
/** `gone`: deleted, never completed: what waited for it has not come. */
interface Closed extends TodoKey { gone?: true }
export interface WaitIndex {
	waits?: (TodoKey & { links: string[]; until?: number; inferred?: true; since?: Record<string, number>; poolCopy?: true })[];
	closed?: Closed[];
	/** Positive proof for todo:<uid>, independent of the ready, doing and board limits. */
	waitTodos?: TodoKey[];
	/** The open todos that an open todo of the same list holds back (`blockedBy`), for the look at circles. */
	blocks?: (TodoKey & { on: number[] })[];
}
/** Only links still present keep their start. Older capacity files dated ticket links alone. */
function linkTimes(links: readonly string[], entries?: Record<string, number>, now?: number) {
	const since: Record<string, number> = {};
	for (const link of links) {
		const at = entries?.[link];
		if (at !== undefined && Number.isSafeInteger(at) && at >= 0) since[link] = at;
		else if (now !== undefined) since[link] = now;
	}
	return Object.keys(since).length ? { since } : {};
}
const keyOf = (x: { id?: unknown; uid?: unknown } | null): TodoKey | undefined => x && typeof x.id === 'number' && Number.isSafeInteger(x.id) && x.id > 0 ? { id: x.id, ...(typeof x.uid === 'string' && /^t_[a-z2-7]{10}$/.test(x.uid) && { uid: x.uid }) } : undefined;
const ident = (t: TodoKey) => `${t.id}:${t.uid ?? ''}`;
export function readWaitIndex(raw: Record<string, unknown>): WaitIndex {
	const closed = Array.isArray(raw.closed) ? raw.closed.slice(0, 64).flatMap((x): Closed[] => { const key = keyOf(x); return key ? [{ ...key, ...(x.gone === true && { gone: true as const }) }] : []; }) : [];
	const waitTodos = Array.isArray(raw.waitTodos) ? raw.waitTodos.flatMap(x => keyOf(x) ?? []) : [];
	const waits = Array.isArray(raw.waits) ? raw.waits.flatMap(x => {
		const key = keyOf(x), parsed = key && Array.isArray(x.links) && x.links.every((l: unknown) => typeof l === 'string' && !/\s/.test(l)) && parseLinks(x.links.join(' '));
		const until=Number.isSafeInteger(x?.until) && Math.abs(x.until)<=8.64e15 ? x.until as number : undefined;
		if(key && until!==undefined && Array.isArray(x.links) && x.links.length===0)return [{...key,until,links:[]}];
		return key && parsed && parsed !== 'invalid' ? [{ ...key, ...parsed, ...linkTimes(parsed.links, x.since ?? x.ticketSince), ...(x.poolCopy === true && { poolCopy: true as const }), ...(until!==undefined && {until}), ...(x.inferred === true && { inferred: true as const }) }] : [];
	}) : [];
	const blocks = Array.isArray(raw.blocks) ? raw.blocks.flatMap(x => { const key = keyOf(x), on: number[] = key && Array.isArray(x.on) ? x.on.filter((n: unknown) => Number.isSafeInteger(n)) : []; return key && on.length ? [{ ...key, on }] : []; }) : [];
	return { ...(closed.length && { closed }), ...(waits.length && { waits }), ...(waitTodos.length && { waitTodos }), ...(blocks.length && { blocks }) };
}
/** Ledger snapshots carry no completion timestamps. Keep newly observed closures first, preserving the file's order across reload. On first sight of a whole list, ties go to newer ids. */
export function waitIndexer(prior: Closed[] = [], priorWaits:WaitIndex['waits']=[]) {
	let times = new Map(priorWaits.map(w => [ident(w), w]));
	let seen: Set<string> | undefined;
	return (snapshot: unknown, now = Date.now(), manualThrough = 0): WaitIndex => {
		const raw = (snapshot as { tasks?: unknown } | undefined)?.tasks;
		const ended = new Map<string, Closed>(), waits: NonNullable<WaitIndex['waits']> = [], waitTodos: TodoKey[] = [];
		const recent = new Map(prior.map(t => [ident(t), t]));
		for (const x of Array.isArray(raw) ? raw : []) {
			const key = keyOf(x); if (!key) continue;
			// Deleting a pool copy returns it unless we already recorded completion. A move always closes only the number.
			if (x.status === 'deleted' && (x.moved || (poolMark(x) && !recent.has(ident(key))))) {
				// Preserve the local closure's place when repairing an old move proof.
				const local = { id: key.id };
				ended.set(ident(local), local);
				if (recent.has(ident(key))) recent.set(ident(key), local);
			} else if (ridingLinks(x).length) continue; // handed over: neither finished nor this session's to be asked about
			else if (x.status === 'completed' || x.status === 'deleted') {
				// Clearing away a todo that was completed takes nothing back.
				const was = recent.get(ident(key));
				ended.set(ident(key), x.status === 'deleted' && (!was || was.gone) ? { ...key, gone: true } : key);
			}
			else if (x.status === 'pending' || x.status === 'in_progress') {
				const candidate = waitLinks(x.metadata?.waitsOn), at = untilOf(x.metadata?.until), old = times.get(ident(key));
				const list = key.id <= manualThrough && candidate && 'inferred' in candidate ? undefined : candidate;
				const timed = at !== undefined && (timeBlocked(at, now) || old?.until === at);
				if (key.uid) waitTodos.push(key);
				if (list || timed) waits.push({ ...key, links: [], ...list, ...linkTimes(list?.links ?? [], old?.since, now), ...(x.metadata?.pool?.item && { poolCopy: true as const }), ...(timed && { until: at }) });
			}
		}
		const newest = [...ended.values()].reverse(), order = new Map<string, Closed>();
		for (const x of [...newest.filter(t => seen && !seen.has(ident(t))), ...recent.values(), ...newest]) if (ended.has(ident(x))) order.set(ident(x), ended.get(ident(x))!);
		times = new Map(waits.map(w => [ident(w), w])); seen = new Set(ended.keys()); prior = [...order.values()].slice(0, 64);
		const open = new Set((Array.isArray(raw) ? raw : []).flatMap(x => x && (x.status === 'pending' || x.status === 'in_progress') ? [x.id] : []));
		const blocks = (Array.isArray(raw) ? raw : []).flatMap(x => { const key = x && open.has(x.id) && Array.isArray(x.blockedBy) ? keyOf(x) : undefined, on = key ? x.blockedBy.filter((id: unknown) => open.has(id)) : []; return key && on.length ? [{ ...key, on }] : []; });
		return { ...(waits.length && { waits }), ...(prior.length && { closed: prior }), ...(waitTodos.length && { waitTodos }), ...(blocks.length && { blocks }) };
	};
}

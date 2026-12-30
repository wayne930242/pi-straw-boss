import type { LinkState, Local } from '@weihung1017/work-store/rules';
import type { Item, Links, PoolTask } from './rule.ts';
import { parseLinks } from './links.ts';
import { untilOf } from './timeblock.ts';

/** All links in record order, and the watch writer's observations. `after` and `links` are the CLI projections. */
export interface ItemWaits {
	waitsOn?: string[];
	/** Local starts for links added after posting. The watch's proof timestamps are not wait starts. */
	waitSince?: Record<string, number>;
	reached?: Local['reached'];
	after?: string[];
	links?: string[];
	until?: number;
}

/** The record's ordered list, including reached links. Legacy pool files kept only `after`. */
export function itemWaits(it: ItemWaits): string[] {
	return it.waitsOn ?? [...(it.after ?? []).map(id => `item:${id}`), ...(it.links ?? [])];
}

/** Keep the start of each retained link. A clear followed by the same link is a new wait even between looks. */
export function waitStarts(links: readonly string[], prior: unknown, added?: { before: readonly string[]; now: number }) {
	const starts: Record<string, number> = {}, existing = new Set(added?.before);
	for (const link of links) {
		const at = added && !existing.has(link) ? added.now : isObject(prior) ? prior[link] : undefined;
		if (typeof at === 'number' && Number.isSafeInteger(at) && at >= 0) starts[link] = at;
	}
	return Object.keys(starts).length ? starts : undefined;
}

/** `after` and `links` remain projections for old readers, never a second source of truth. */
export function waitFields(waitsOn: string[], reached?: Item['reached']) {
	const after = waitsOn.filter(l => l.startsWith('item:')).map(l => l.slice(5));
	const links = waitsOn.filter(l => !l.startsWith('item:') && reached?.[l]?.state !== 'landed');
	return { waitsOn, after: after.length ? after : undefined, links: links.length ? links : undefined };
}

/** Keep the waiter's words in metadata, separate from typed links and the shared approval token. */
export function manualWait(it: Pick<Item, 'task'>): boolean {
	const on = it.task.metadata?.waitsOn;
	return typeof on === 'string' && !!on.trim() && on.trim() !== 'timer';
}

/** A blocker every work-store client understands without publishing the waiter's words. */
export const APPROVAL = 'approval';
export function sharedWaits(it: Item, links = itemWaits(it)) {
	return it.state === 'open' && manualWait(it) && !links.includes(APPROVAL) ? [...links, APPROVAL] : links;
}

/** As in work-store blocks(): a live source (including a reopened item) beats a saved observation. */
export function waitStates(it: Item, resolve: Links): { link: string; state: LinkState }[] {
	return sharedWaits(it).map(link => ({ link, state: resolve(link) ?? it.reached?.[link]?.state ?? 'open' }));
}

/** Move typed links and deadlines out of the task; leave the original wording of other conditions intact. */
export function taskWaits(task: PoolTask) {
	const parsed = parseLinks(task.metadata?.waitsOn), until = untilOf(task.metadata?.until);
	const waitsOn = parsed && parsed !== 'invalid' ? parsed.links : undefined;
	if (!waitsOn && until === undefined) return { task, waitsOn, until };
	const metadata = { ...task.metadata };
	if (waitsOn) delete metadata.waitsOn;
	if (until !== undefined) delete metadata.until;
	return { task: { ...task, metadata }, waitsOn, until };
}

/** Claim moves use the ledger's string form. A literal timer is not a link. */
export function claimMetadata(it: Item) {
	const links = itemWaits(it);
	return { ...(links.length && { waitsOn: links.join(' ') }), ...(it.until !== undefined && { until: new Date(it.until).toISOString() }), ...it.task.metadata };
}

/** Omission in the holder's latest complete snapshot is a clear, not an instruction to resurrect its claim-time waits. */
export function copyWaits(it: Item, task: PoolTask) {
	const copy = taskWaits(task);
	const links = copy.waitsOn ?? (task.metadata?.waitsOn && task.metadata.waitsOn === it.task.metadata?.waitsOn ? itemWaits(it) : []);
	return { ...waitFields(links, it.reached), until: copy.until, task: copy.task };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Deleting a marked copy returns a claim. Both the ledger fence and closure index must recognize the same mark. */
export interface PoolMark { key: string; item: string; claim: number }
export const poolMark = (t: unknown): PoolMark | undefined => {
	const p = isObject(t) && isObject(t.metadata) ? t.metadata.pool : undefined;
	return isObject(p) && typeof p.key === 'string' && typeof p.item === 'string' && typeof p.claim === 'number' ? { key: p.key, item: p.item, claim: p.claim } : undefined;
};

/** The holder's latest task on return: keep runs, binding and evidence, not the owner or the pool mark. */
export function backTask(it: Item, copy?: Record<string, unknown>): PoolTask {
	if (!copy) return it.task;
	const { id: _id, status: _s, blockedBy: _b, origin: _o, moved: _m, owner: _w, handedOver: _h, settled: _l, ...rest } = copy; // a hand-over is this holder's, and is over when the item is back
	const metadata = isObject(rest.metadata) ? (({ pool: _p, ...m }) => m)(rest.metadata) : undefined;
	return { ...(rest as PoolTask), uid: it.task.uid ?? (rest.uid as string | undefined), ...(metadata ? { metadata } : {}) };
}

/** A ledger tombstone clears wait marks. Keep the last mirror instead; dispatched tasks keep their original text. */
export function returnedCopy(it: Item, copy: Record<string, unknown>): Item {
	const { task, ...waits } = copyWaits(it, backTask(it, copy));
	// A holder's own CI, monitor or other private wait does not belong to the next claimant.
	if (manualWait({ task }) && !manualWait(it)) {
		const { waitsOn: _on, ...metadata } = task.metadata!;
		task.metadata = metadata;
	}
	return { ...it, ...(copy.status === 'deleted' ? {} : waits), ...(it.dispatch ? {} : { task }) };
}

import { basename } from 'node:path';
import type { Kit } from '../state.ts';
import { clean } from '../board.ts';
import { slotOf } from '../server/record.ts';
import { ledgerOfBranch } from '../todo/replay.ts';
import { recordRelease } from './releases.ts';
import { type Item, withHistory } from './rule.ts';
import { finishItem, readItem, updateItem } from './store.ts';
import { poolMark } from './waits.ts';

const WHY_MAX = 300, NEEDS = 'finish the imported todo instead. If its own gate can never pass though the work is finished, say so with why: the commit or release:<app>/<env>@<version> that holds the work, and why the gate cannot pass';
/** A commit in prose: 7 to 40 hex digits with a letter and a digit among them, or too many to be a date. */
const COMMIT = /\b(?=[0-9a-f]*[a-f]|[0-9a-f]{9})(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/i;

const RELEASE = /\brelease:[^\s/]+\/[^\s@]+@[\w.+-]+/;

/** What a holder says when it ends an item past its todo's own gate: the commit or release, and words beside it. */
export function evidenceOf(why: string | undefined): { why: string; sha?: string } {
	const text = clean(why ?? '', WHY_MAX), release = RELEASE.exec(text)?.[0], sha = COMMIT.exec(release ? text.replace(release, ' ') : text)?.[0];
	const words = [release, sha].reduce<string>((t, x) => (x ? t.replace(x, ' ') : t), text).replace(/[^\p{L}]/gu, '');
	if ((!release && !sha) || words.length < 4) throw new Error(NEEDS);
	return { why: text, ...(sha && { sha }) };
}

/** The imported todo goes with its finished item: handed over to it and settled at once, so nothing waits on it and nothing returns to the pool. */
async function closeCopy({ pi, me, cfg }: Kit, id: string, uid: string, why: string): Promise<boolean> {
	const ask = async (event: string, more: Record<string, unknown>) => {
		const req: Record<string, unknown> = { v: 1, sessionId: me(), item: uid, line: `pool item ${id} finished: ${why}`.slice(0, 200), at: new Date(cfg.now()).toISOString(), ...more };
		pi.events.emit(event, req);
		return req.out === undefined ? undefined : (await req.out) as { ok?: boolean };
	};
	const link = `item:${id}`;
	return (await ask('todo:hand-over', { to: link, receipt: why }))?.ok === true && (await ask('todo:settle', { link }))?.ok === true;
}

export async function done(kit: Kit, key: string, id: string, main: boolean, mine: (holder: string) => boolean, why?: string) {
	const { guiDir, cfg, me, pi, s } = kit, now = cfg.now();
	if (id.startsWith('release:')) {
		if (!main) throw new Error('only a local tab main records a release');
		const slot = slotOf(guiDir,cfg.env).dir;
		await recordRelease(guiDir, { link: id, at: now, workspace: s.at.workspaceId, from: { id: me(), name: pi.getSessionName() || me() }, ...(slot !== guiDir && { slot: basename(slot) }) });
		return { text: `Recorded ${id}; waiters are notified at the next look.`, details: { link: id, state: 'landed' } };
	}
	const was = readItem(guiDir, key, id);
	if (was?.claim?.imported !== undefined && was.state === 'claimed') return doneImported(kit, key, was, mine, why);
	const result = updateItem(guiDir, key, id, undefined, it => {
		if (it.posted.by !== `session:${me()}` && !(it.claim && mine(it.claim.by))) throw new Error('only the poster or holder can finish this item');
		if (it.claim?.imported !== undefined) throw new Error('finish the imported todo instead');
		if (it.state !== 'open' && it.state !== 'claimed') throw new Error(`item is ${it.state}`);
		if (it.holder) throw new Error('item is held outside sb; it ends where it is held');
		if (it.kind === 'standing' && (it.due ?? 0) > now) throw new Error('standing item is not due');
		// An unheld open item ends done in this one write (docs/specs/2026-12-11-work-store.md §6, row 18).
		const {claim, ...rest} = it; return { ...rest, state: it.kind === 'once' ? 'done' : 'open', ...(it.kind === 'standing' && { due: now + it.every!, returns: 0 }), runs: it.runs + 1, last: { at: now, outcome: 'done', by: me() }, history: withHistory(it, { at: now, what: 'done', by: me(), n: claim?.n }) };
	});
	if (!result) throw new Error(`No pool item ${id}`);
	return { text: `Finished ${id}.`, details: { item: id } };
}

/**
 * Finished work whose todo cannot close by its own gate (docs/specs/2026-11-07-wait-cards.md, AC7): the holder ends it with evidence, which the item's history keeps. The item ends first, so the todo's end finds no claim to return;
 * a todo that then stays open (a ledger that takes no hand-over) is said, and its deletion returns nothing either.
 */
async function doneImported(kit: Kit, key: string, it: Item, mine: (holder: string) => boolean, why: string | undefined) {
	const { guiDir, cfg, me, s } = kit, { n, by } = it.claim!;
	if (!mine(by)) throw new Error('only its holder can finish an item whose todo was imported');
	if (it.holder) throw new Error('item is held outside sb; it ends where it is held');
	const e = evidenceOf(why);
	const copy = (ledgerOfBranch(s.branch())?.tasks ?? []).find(t => { const m = poolMark(t); return m?.item === it.id && m.claim === n && t.status !== 'deleted'; }) as { id: number; uid?: string; status: string; evidence?: unknown } | undefined;
	if (!finishItem(guiDir, key, it.id, { n, now: cfg.now(), why: e.why, ...(e.sha && { sha: e.sha }), evidence: copy?.evidence })) throw new Error(`Pool item ${it.id} changed meanwhile; read it again`);
	const open = copy && copy.status !== 'completed', closed = open && copy.uid ? await closeCopy(kit, it.id, copy.uid, e.why).catch(() => false) : !open;
	return { text: `Finished ${it.id}; its history keeps your evidence.${!open ? '' : closed ? ` Todo #${copy.id} is closed with it.` : ` Todo #${copy.id} is still open: delete it; nothing returns to the pool.`}`, details: { item: it.id, ...(copy && { todo: copy.id, closed }) } };
}

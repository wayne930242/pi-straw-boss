import { basename } from 'node:path';
import type { Kit } from '../state.ts';
import { clean } from '../board.ts';
import { slotOf } from '../server/record.ts';
import { ledgerOfBranch } from '../todo/replay.ts';
import { hasCommit, isRepo } from '../branchtip.ts';
import { type CarRowV1, isWorkOf, ON_ITS_WAY } from '../carline.ts';
import { ridingLinks } from '../todo/handed.ts';
import { recordRelease, releaseRecorded } from './releases.ts';
import { type Item, withHistory } from './rule.ts';
import { finishItem, missingAcceptance, readItem, updateItem } from './store.ts';
import { poolMark } from './waits.ts';

const WHY_MAX = 300, NEEDS = 'finish the imported todo instead. If its own gate can never pass though the work is finished, say so with why: the commit or release:<app>/<env>@<version> that holds the work, and why the gate cannot pass';
/** A commit in prose: 7 to 40 hex digits with a letter and a digit among them, or too many to be a date. */
const COMMIT = /\b(?=[0-9a-f]*[a-f]|[0-9a-f]{9})(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi;
const GIT_MS = 10_000;

const RELEASE = /\brelease:[^\s/]+\/[^\s@]+@[\w.+-]*\w/;

/** What a holder says when it ends an item past its todo's own gate: the commit or release, and words beside it. */
export function evidenceOf(why: string | undefined): { why: string; shas: string[]; release?: string } {
	const text = clean(why ?? '', WHY_MAX), release = RELEASE.exec(text)?.[0], shas = (release ? text.replace(release, ' ') : text).match(COMMIT) ?? [];
	const words = [...(release ? [release] : []), ...shas].reduce((t, x) => t.replace(x, ' '), text).replace(/[^\p{L}]/gu, '');
	if ((!release && !shas.length) || words.length < 4) throw new Error(NEEDS);
	return { why: text, shas, ...(release && { release }) };
}
/** The evidence has to be there: the release on record, and among what reads as a commit one of the item's project. Answers that commit. */
async function checked(dir: string, project: string, e: ReturnType<typeof evidenceOf>): Promise<string | undefined> {
	if (e.release && !(await releaseRecorded(dir, e.release))) throw new Error(`${e.release} is not on record: the main that saw it reached records it first with pool done {item: "${e.release}"}`);
	for (const sha of e.shas) {
		const there = await hasCommit(project, sha, GIT_MS);
		if (there) return sha;
		if (there === undefined && (await isRepo(project, GIT_MS)) === false) throw new Error(`there is no git repository at ${project} on this computer, so no commit can be looked up: name the release that holds the work, release:<app>/<env>@<version>`);
		if (there === undefined) throw new Error(`git did not say whether ${sha} is a commit of ${project}; try again`);
	}
	if (e.shas.length) throw new Error(`${e.shas.join(', ')} is no commit of ${project} as it is on this computer: name the commit that holds the work, fetched first if it is elsewhere`);
	return undefined;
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

export async function done(kit: Kit, key: string, id: string, main: boolean, mine: (holder: string) => boolean, why?: string, cars?: () => Promise<readonly CarRowV1[] | undefined>) {
	const { guiDir, cfg, me, pi, s } = kit, now = cfg.now();
	if (id.startsWith('release:')) {
		if (!main) throw new Error('only a local tab main records a release');
		const slot = slotOf(guiDir,cfg.env).dir;
		await recordRelease(guiDir, { link: id, at: now, workspace: s.at.workspaceId, from: { id: me(), name: pi.getSessionName() || me() }, ...(slot !== guiDir && { slot: basename(slot) }) });
		return { text: `Recorded ${id}; waiters are notified at the next look.`, details: { link: id, state: 'landed' } };
	}
	const was = readItem(guiDir, key, id);
	const giveStep = 'For a give, complete the imported todo with evidence and metadata.report instead of pool done.';
	if (was?.from?.give) throw new Error(giveStep);
	if (was?.claim?.imported !== undefined && was.state === 'claimed') return doneImported(kit, key, was, mine, why, cars);
	const result = updateItem(guiDir, key, id, undefined, it => {
		if (it.from?.give) throw new Error(giveStep);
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
async function doneImported(kit: Kit, key: string, it: Item, mine: (holder: string) => boolean, why: string | undefined, cars?: () => Promise<readonly CarRowV1[] | undefined>) {
	const { guiDir, cfg, me, s } = kit, { n, by } = it.claim!;
	if (!mine(by)) throw new Error('only its holder can finish an item whose todo was imported');
	if (it.holder) throw new Error('item is held outside sb; it ends where it is held');
	const e = evidenceOf(why);
	const copy = (ledgerOfBranch(s.branch())?.tasks ?? []).find(t => { const m = poolMark(t); return m?.item === it.id && m.claim === n && t.status !== 'deleted'; }) as { id: number; uid?: string; subject: string; status: string; metadata?: Record<string, unknown>; evidence?: unknown } | undefined;
	// Work that rides is not finished: the item ends when its car lands, and what waits for it would hear of a landing that has not come.
	const rides = (copy ? ridingLinks(copy) : it.claim!.cars ?? []).find(l => /^(?:car|train):/.test(l)), rows = rides ? [] : await cars?.();
	if (cars && !rows) throw new Error('the sb server does not say whether a car of this work rides; try again once it answers');
	const ticket = copy?.metadata?.ticket, work = copy && { subject: copy.subject, ...(typeof ticket === 'string' && { ticket }) };
	// A row that names no todo is held against the work itself: its car went out before the todo was known.
	const row = copy && rows?.find(r => ON_ITS_WAY.has(r.phase) && (r.item ? r.item === copy.uid || r.item === `${me().slice(0, 8)}#${copy.id}` : isWorkOf(work!, r.tickets)));
	if (rides || row) throw new Error(`its car (${rides ?? (row!.tickets.join(', ') || row!.id)}) still rides: the item ends when it lands. If it comes back, end it then`);
	const missing = missingAcceptance(it, copy?.evidence);
	if (missing) throw new Error(missing);
	const sha = await checked(guiDir, it.project, e);
	if (!finishItem(guiDir, key, it.id, { n, now: cfg.now(), why: e.why, ...(sha && { sha }), evidence: copy?.evidence })) throw new Error(`Pool item ${it.id} changed meanwhile; read it again`);
	const open = copy && copy.status !== 'completed', closed = open && copy.uid ? await closeCopy(kit, it.id, copy.uid, e.why).catch(() => false) : !open;
	return { text: `Finished ${it.id}; its history keeps your evidence.${!open ? '' : closed ? ` Todo #${copy.id} is closed with it.` : ` Todo #${copy.id} is still open: delete it; nothing returns to the pool.`}`, details: { item: it.id, ...(copy && { todo: copy.id, closed }) } };
}

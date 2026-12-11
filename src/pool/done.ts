import { basename } from 'node:path';
import type { Kit } from '../state.ts';
import { slotOf } from '../server/record.ts';
import { recordRelease } from './releases.ts';
import { withHistory } from './rule.ts';
import { updateItem } from './store.ts';

export async function done(kit: Kit, key: string, id: string, main: boolean, mine: (holder: string) => boolean) {
	const { guiDir, cfg, me, pi, s } = kit, now = cfg.now();
	if (id.startsWith('release:')) {
		if (!main) throw new Error('only a local tab main records a release');
		const slot = slotOf(guiDir,cfg.env).dir;
		await recordRelease(guiDir, { link: id, at: now, workspace: s.at.workspaceId, from: { id: me(), name: pi.getSessionName() || me() }, ...(slot !== guiDir && { slot: basename(slot) }) });
		return { text: `Recorded ${id}; waiters are notified at the next look.`, details: { link: id, state: 'landed' } };
	}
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

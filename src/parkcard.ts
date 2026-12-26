import type { Ask } from './host.ts';
import type { Sleeping } from './roles.ts';
import { card, read, type WaitUi, type CardDeps } from './waitcmd.ts';
import { secretShaped } from './server/waitcard.ts';
import { rotatedFrom } from './rotationmarks.ts';

/** W numbers are tower-local. Never settle a namesake from a different raiser. */
export async function parkedCard(dir: string, request: Ask | undefined, r: Sleeping) {
	if (!request || !r.park.boss?.card) return;
	const ask = (q: Record<string, unknown>) => request(q, { start: 'never' });
	const { rows, auto } = await read({ ask, own: undefined }, undefined, { ask: true });
	const ids = [r.park.session, ...rotatedFrom(dir, r.park.session)];
	const found = rows.filter(x => x.wait.id === r.park.boss?.card && x.wait.state === 'open' && ids.includes(x.wait.card?.from?.id ?? ''));
	const row = found.length === 1 && found[0];
	if (!row || auto) return;
	const memory: CardDeps['memory'] = async (workspace, json) => {
		const v = await ask({ cmd: 'tower-memory', workspace, json, via: 'ask' });
		return { ok: v.ok, error: v.error, status: typeof v.status === 'number' ? v.status : undefined,
			body: v.body && typeof v.body === 'object' ? Object.fromEntries(Object.entries(v.body)) : undefined };
	};
	return {
		async reply(text: string) {
			if (row.wait.card?.type === 'secret' || secretShaped(text)) return false;
			const v = await memory(row.tower.workspace, { op: 'reply', id: row.wait.id, text });
			return v.ok && v.status === 200;
		},
		show(ui: WaitUi, lang: CardDeps['lang'], tell: CardDeps['tell'], opts: { signal?: AbortSignal }) {
			const none = async () => [];
			return card({ ui, lang, tell, memory, ask, workspaces: none, tabs: none, focus: async () => {} }, auto, row.tower, row.wait, { ask: true }, opts);
		},
	};
}

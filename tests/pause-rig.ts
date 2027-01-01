import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { writeCap } from '../src/capacity.ts';
import type { ReviveRequest } from '../src/opener.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import type { DeadRow } from '../src/revive.ts';
import { loadRecord, parkedRoles, parkRole, recordPath, rolesDir } from '../src/roles.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { DAY, type Parked } from '../src/waitparking.ts';

export const id = 'beefface-0000-4000-8000-000000000000', uid = 't_abcdefghij', link = `todo:${uid}`;
/** A main that sb put away at `at`, and the server's own look over it. Only Herdr, the broker and the launcher are played: a reopened session is live at once and takes its welcome. */
export function pauseRig(more: Partial<Parked> = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'sb-pause-')), root = join(dir, 'sessions'), file = join(root, `stamp_${id}.jsonl`), path = recordPath(dir, file);
	mkdirSync(root); mkdirSync(rolesDir(dir));
	const at = Date.now(), clock = { now: at }, calls: ReviveRequest[] = [], told: string[] = [], notices: string[] = [];
	const data = { fail: false, answered: false as boolean | string, live: undefined as undefined | { pane?: string } };
	writeFileSync(file, `${JSON.stringify({ type: 'session', id, cwd: dir })}\n`);
	writeFileSync(path, JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
	parkRole(dir, file, 'p', at, { session: id, name: 'Build', cwd: dir, why: 'CI', until: at + 10 * DAY, tickets: [], links: [], auto: true, ...more });
	const row = () => ({ session: id, file, record: loadRecord(path)!, verdict: { state: 'dead', reason: 'parked' } }) as unknown as DeadRow;
	const send = async (_to: string, text: string) => { told.push(text); return { status: 'sent' }; };
	const d = { stateDir: dir, root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), recovering: () => false,
		sessions: async () => data.live ? [{ id, name: 'Build', ...(data.live.pane && { herdrLocation: { status: 'current', paneId: data.live.pane } }) }] : [],
		workspaces: async () => [{ workspace: 'wA', checkout: dir }], notice: (_ws: string, text: string) => !!notices.push(text), log(event: string, f: { why?: string }) { if (event === 'dead-sweep-failed') assert.fail(f.why); },
		parking: { red: () => false, answered: () => data.answered, deliver: async (_ws: string, to: string, text: string) => send(to, text), revive: async (_ws: string, request: ReviveRequest) => {
			calls.push(request);
			if (data.fail) throw new Error('launcher down');
			data.live = {}; await deliverPark(dir, row(), send, () => clock.now);
		} },
	} as unknown as DeadWatchDeps;
	/** One look of a server that has just started, `ms` later. */
	const look = async (ms = 60_000) => { clock.now += ms; const server = createDeadWatch(d); await server.sweep(); await server.checksSettled(); };
	/** The todo behind `link` is done. */
	const land = () => writeCap(join(dir, 'capacity'), { v: 1, session: 'project-a', updated: clock.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid }] });
	return { dir, file, path, at, clock, calls, told, notices, data, d, row, send, look, land, read: () => loadRecord(path)?.park, asleep: () => parkedRoles(dir)[0]!, met: () => loadRecord(path)?.park?.met?.map(m => m.what) ?? [] };
}
export type PauseRig = ReturnType<typeof pauseRig>;

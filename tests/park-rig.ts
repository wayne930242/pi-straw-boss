import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordPath } from '../src/roles.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { slotOf } from '../src/server/record.ts';
import { IDLE_MS, WRAP_MESSAGE } from '../src/wrapup.ts';
import type { World } from './fakes.ts';
import { attachLedger } from './ledger-fake.ts';

export const id = 'faceb00c-0000-4000-8000-000000000000', hour = 3600000;
/** A coordinator with one waiting todo, idle in a tab of its own, with the server's own answer on its links. `world.stateDir` is its state folder. */
export async function parkRig(world: World, wait = 'timer', hours = 4, card = false, legacy = false, unreadable: boolean | 'old' = false) {
	const dir = world.stateDir, root = mkdtempSync(join(tmpdir(), 'sb-park-')), cwd = join(root, 'checkout'), now = Date.now(), clock = { now };
	mkdirSync(cwd); mkdirSync(join(root, 'sessions'));
	world.herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	const file = join(root, 'sessions', `time_${id}.jsonl`), role = recordPath(dir, file), looks: (() => Promise<void>)[] = [];
	writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n');
	await world.tower('tower-wA', 'wA:t9', 'wA:p9').start();
	const links: { beforeReply?(): void; /** Holds the answer to an `asks-rows`. */ rows?(request: Record<string, unknown>): Promise<void> } = {};
	const a = world.agent({ id, name: 'Release watch', pane: 'wA:p1', tab: 'wA:t1', ui: true, env: { PI_CODING_AGENT_DIR: root }, deps: {
		now: () => clock.now, idleLook: f => (looks.push(f), () => {}),
		ask: async (r: Record<string, unknown>) => {
			if (r.cmd === 'park-links') links.beforeReply?.();
			if (r.cmd === 'asks-rows') await links.rows?.(r);
			return r.cmd === 'asks-rows' && unreadable ? unreadable === 'old' ? { ok: true, rows: [], ageMs: 60_000 } : { ok: false } : r.cmd === 'park-links' ? legacy ? { ok: true } : claimsReply({ slot: slotOf(dir, { HOME: root, PI_CODING_AGENT_DIR: root }), cars: () => [{ car: { head: 'aabbccd' }, states: [] }, { car: { head: 'abcd123' }, states: [] }, { project: 'demo', car: { head: 'eeeeeee' }, states: [{ state: 'received', train: '2026-12-26-a', by: { role: 'main' } }] }] as never }, r as never)! : r.cmd === 'watch-list' ? { ok: true, watches: [] } : { ok: true, towers: card ? [{ workspace: 'wA', label: 'Alpha', waits: [{ id: 'W7', text: 'question', at: new Date().toISOString(), state: 'open', card: { type: 'action', lang: 'en', happened: 'Build', do: 'Select', from: { id, name: 'Release watch', role: 'main' } } }] }] : [], rows: [] };
		},
	} });
	a.cwd = cwd; a.file = file;
	const editor = a.terminalEditor();
	const ledger = attachLedger(a, join(dir, 'moves'));
	await a.start(); await a.call('boss_promote');
	writeFileSync(join(dir, 'config.json'), '{}');
	const when = (h: number) => new Date(now + h * hour).toISOString();
	loopFile([]);
	ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { ...(wait && { waitsOn: wait }), ...(hours && { until: when(hours) }) } }]);
	const ask = (options: Record<string, unknown> = {}) => a.tool('boss_wrap', { park: { until: when(8), why: 'build window', ...options } });
	const tick = () => looks.at(-1)!();
	const look = async () => { clock.now = now + IDLE_MS; await looks.at(-1)!(); return a.sent.filter(m => m.customType === WRAP_MESSAGE); };
	/** One look `minutes` after the start, and whether the session quit on it. */
	const parks = async (minutes: number) => {
		clock.now = now + minutes * 60_000; await looks.at(-1)!();
		for (let i = 0; i < 40 && !a.stopped; i++) await new Promise(r => setTimeout(r, 5));
		return a.stopped;
	};
	return { a, ask, look, links, parks, when, cwd, now, clock, ledger, file, role, dir, root, editor, tick };
}
/** The session's loops as pi-todo-monitor writes them. */
export function loopFile(loops: object[]) {
	const dir = join(homedir(), '.pi', 'loops'); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `loops-${id}.json`), JSON.stringify({ nextId: loops.length + 1, loops }));
}
export const link = 'loop:11111111-2222-4333-8444-555555555555', minuteOf = (at: number) => Math.floor(at / 60_000) * 60_000;
export function loop(at: number, more: object = {}) {
	const t = new Date(at);
	return { id: '1', waitId: link, prompt: 'look again', status: 'active', recurring: false, createdAt: Date.now() - 60_000, updatedAt: 0, expiresAt: Date.now() + 7 * 24 * hour, trigger: { type: 'cron', schedule: `${t.getMinutes()} ${t.getHours()} ${t.getDate()} ${t.getMonth() + 1} *` }, ...more };
}
export const said = (message: object) => ({ type: 'message', timestamp: new Date().toISOString(), message }) as never;
export const answer = (content: string) => said({ role: 'assistant', content, stopReason: 'stop' });

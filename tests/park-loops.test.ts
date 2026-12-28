import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import todoMonitor from 'pi-todo-monitor';
import { loopWaits } from '../src/parkloops.ts';

// What parkloops.ts says of a session's loops, held to the installed pi-todo-monitor itself: its tools write the file, its shutdown is the clean quit of a pause, and a second start of the same session is the reopening.
type Fn = (...a: never[]) => unknown;
async function start(id: string, dir: string) {
	const hooks = new Map<string, Fn[]>(), tools = new Map<string, { execute: Fn }>(), bus = new EventEmitter(), entries: object[] = [], fired: string[] = [], retired: string[] = [];
	const ctx = { ui: { setStatus() {}, notify() {}, setWidget() {} }, cwd: dir, sessionManager: { getSessionId: () => id, getSessionFile: () => join(dir, `s_${id}.jsonl`), getEntries: () => entries, getBranch: () => entries }, isIdle: () => true, hasPendingMessages: () => false };
	bus.on('loop:fire', (e: { loopId: string }) => fired.push(e.loopId)); bus.on('loops:expired', (e: { loopId: string }) => retired.push(e.loopId));
	todoMonitor({
		events: { on: (n: string, f: Fn) => (bus.on(n, f as never), () => bus.off(n, f as never)), emit: (n: string, d: unknown) => void bus.emit(n, d) },
		registerCommand() {}, registerTool: (t: { name: string; execute: Fn }) => void tools.set(t.name, t), getAllTools: () => [...tools.values()], getActiveTools: () => [...tools.keys()], setActiveTools() {},
		on: (n: string, f: Fn) => void hooks.set(n, [...(hooks.get(n) ?? []), f]), sendMessage: (m: object) => void entries.push({ type: 'custom_message', ...m }),
	} as never);
	const hook = async (type: string, data = {}) => { for (const fn of hooks.get(type) ?? []) await fn({ type, ...data } as never, ctx as never); };
	await hook('session_start', { reason: 'startup' });
	return { hook, fired, retired, quit: () => hook('session_shutdown', { reason: 'quit' }), create: (trigger: string, recurring: boolean) => tools.get('LoopCreate')!.execute('t' as never, { trigger, prompt: trigger, recurring } as never, undefined as never, undefined as never, ctx as never) };
}
const at = (h: number, m: number, s = 0) => new Date(2026, 10, 3, h, m, s).getTime();
function world(t: TestContext) {
	t.mock.timers.enable({ apis: ['Date'], now: at(16, 0, 5) });
	return { id: randomUUID(), dir: mkdtempSync(join(tmpdir(), 'sb-park-loops-')), to: (time: number) => t.mock.timers.setTime(time), read: (id: string) => loopWaits(undefined, id, Date.now()) };
}

test('a one-shot and a recurring time loop outlive a clean quit and fire in the reopened session; an event loop does not', async t => {
	const w = world(t), a = await start(w.id, w.dir);
	assert.deepEqual([...w.read(w.id).at], []);
	await a.create('30 18 3 11 *', false); await a.create('45 18 * * *', true);
	const seen = w.read(w.id);
	assert.equal(seen.stays, undefined); assert.equal(seen.next, at(18, 30)); assert.deepEqual([...seen.at.values()], [at(18, 30), at(18, 45)]);
	await a.create('ready', false); assert.match(w.read(w.id).stays ?? '', /event/);
	await a.quit();
	w.to(at(18, 25)); const b = await start(w.id, w.dir); t.after(() => b.quit());
	assert.deepEqual(b.retired, ['3']); assert.equal(w.read(w.id).stays, undefined); assert.equal(w.read(w.id).next, at(18, 30));
	w.to(at(18, 32)); await b.hook('turn_start'); assert.deepEqual(b.fired, ['1']);
	w.to(at(19, 16)); await b.hook('turn_start'); assert.deepEqual(b.fired, ['1', '2']);
});
test('a minute that passes while the session is closed is lost, also when only its delay was still running: be open before the minute', async t => {
	const w = world(t), a = await start(w.id, w.dir);
	await a.create('30 18 3 11 *', false); await a.create('45 18 * * *', true); await a.quit();
	w.to(at(18, 45, 1)); const b = await start(w.id, w.dir); t.after(() => b.quit());
	w.to(at(23, 0)); await b.hook('turn_start'); assert.deepEqual(b.fired, []);
});

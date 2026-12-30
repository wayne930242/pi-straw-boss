import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import todoMonitor from 'pi-todo-monitor';
import { loopWaits } from '../src/parkloops.ts';
import { type DeadRow, parkWelcome } from '../src/revive.ts';
import type { Parked } from '../src/waitparking.ts';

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
	const use = (name: string, args: object) => tools.get(name)!.execute('t' as never, args as never, undefined as never, undefined as never, ctx as never) as Promise<unknown>;
	/** A dynamic loop whose next wake is `next` away. */
	const dynamic = async (loopId: string, next: string) => { await use('LoopCreate', { trigger: 'idle', triggerType: 'idle', prompt: 'mind the queue', recurring: true }); await use('LoopUpdate', { id: loopId, status: 'continue', nextInterval: next }); fired.length = 0; };
	return { hook, fired, retired, dynamic, listed: async () => JSON.stringify(await use('LoopList', {})), quit: () => hook('session_shutdown', { reason: 'quit' }), create: (trigger: string, recurring: boolean) => tools.get('LoopCreate')!.execute('t' as never, { trigger, prompt: trigger, recurring } as never, undefined as never, undefined as never, ctx as never) };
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
/** What the reopened main reads. `now`: when the welcome is written, a while after the session joined. */
const welcome = (loops: ReturnType<typeof loopWaits>, joinedAt: number, now = joinedAt) => parkWelcome({ record: { ended: { at: at(16, 0, 5), reason: 'parked' }, park: { session: 's', name: 'Build', why: 'CI', until: at(18, 25), links: [], tickets: [], joinedAt, loops: loops.dated } as Parked } } as unknown as DeadRow, [], now);
test('reopened late: the welcome names every missed one-shot and round, which the package never fires; a late dynamic loop fires once by itself and is left alone', async t => {
	const w = world(t), a = await start(w.id, w.dir);
	await a.create('30 18 3 11 *', false); await a.create('40 18 3 11 *', false); await a.create('45 18 * * *', true); await a.dynamic('4', '3h'); await a.create('0 23 3 11 *', false);
	const seen = w.read(w.id); await a.quit();
	w.to(at(20, 0)); const b = await start(w.id, w.dir); t.after(() => b.quit());
	await b.hook('turn_start'); w.to(at(22, 0)); await b.hook('turn_start');
	assert.deepEqual(b.fired, ['4'], 'the package fires the dynamic one, once, and none of the missed minutes'); assert.match(await b.listed(), /#1 .*#2 .*#3 .*#4 /s);
	const text = welcome(seen, at(20, 0)), of = (word: RegExp) => text.split('\n').find(l => word.test(l)) ?? '';
	assert.match(of(/^One-shot/), /never fire.*once now.*delete.*1 \(2026-11-03T.*2 \(2026-11-03T/); assert.doesNotMatch(of(/^One-shot/), /\b[345] \(/);
	assert.match(of(/^Recurring/), /one round.*keep.*3 \(/); assert.match(of(/^Dynamic/), /by themselves.*[Dd]o not.*4 \(/); assert.match(of(/will wake you/), /5 \(/);
	assert.match(of(/^One-shot/), /30 18 3 11/, 'the words of the loop, which LoopList drops once it expires');
});
test('a minute that passes between the reopening and the welcome is the package’s own to fire', async t => {
	const w = world(t), a = await start(w.id, w.dir); await a.create('30 18 3 11 *', false); const seen = w.read(w.id); await a.quit();
	w.to(at(18, 29)); const b = await start(w.id, w.dir); t.after(() => b.quit());
	w.to(at(18, 32)); await b.hook('turn_start'); assert.deepEqual(b.fired, ['1']);
	const text = welcome(seen, at(18, 29), at(18, 32)); assert.doesNotMatch(text, /One-shot/); assert.match(text, /will wake you/);
});
test('a loop that expired while the tab was closed is gone, a dynamic one too: the welcome hands over its work', async t => {
	const w = world(t), a = await start(w.id, w.dir); await a.dynamic('1', '3h'); await a.create('45 18 * * *', true); const seen = w.read(w.id); await a.quit();
	w.to(at(20, 0) + 8 * 24 * 3600_000); const b = await start(w.id, w.dir); t.after(() => b.quit());
	await b.hook('turn_start'); assert.deepEqual(b.fired, []);
	const text = welcome(seen, Date.now()); assert.match(text, /expired.*once now.*1 \(.*mind the queue.*2 \(/); assert.doesNotMatch(text, /^(Dynamic|Recurring)/m);
});
test('an event loop keeps the tab open and hides no timed loop listed behind it', async t => {
	const w = world(t), a = await start(w.id, w.dir);
	await a.create('tool_execution_start', false); await a.create('30 18 3 11 *', false);
	const got = w.read(w.id);
	assert.match(got.stays ?? '', /event of this running program/); assert.equal(got.next, undefined);
	assert.deepEqual([...got.at.values()], [at(18, 30)]);
});

import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { acceptanceAction, carDuty, type DutyItem, type Fate } from '../src/server/carduty.ts';
import { claimItem, finishItem, purgeItems, returnItem } from '../src/pool/store.ts';
import { dropPost } from '../src/pool/drop.ts';
import { HOUR, MIN, main, scene, type Scene, TOWER } from './car-scene.ts';
import { SHA_A as A, SHA_B as B } from './train-fixtures.ts';

const a: Fate = { id: 'A', state: 'landed', at: 0 }, b: Fate = { id: 'B', state: 'landed', at: MIN }, open: Fate = { id: 'B', state: 'open' };
const item: DutyItem = { id: 'one', ids: ['A'], state: 'waiting', since: 0 };
const two: DutyItem = { ...item, id: 'two', ids: ['B'] }, c: Fate = { id: 'C', state: 'landed', at: 2 * MIN }, sibling: Fate = { id: 'C', state: 'open' };
const table: [Fate[], DutyItem[], number, object][] = [
	[[{ id: 'A', state: 'out' }], [], 30, { kind: 'settled' }],
	[[a, b, sibling], [item], 5, { kind: 'wait' }],
	[[a, b, sibling], [item], 10, { kind: 'extend', item: 'one', ids: ['B'], missing: ['C'] }],
	[[a, b], [{ ...item, state: 'dropped' }], 20, { kind: 'post', ids: ['B'], missing: [] }],
	[[a, b], [{ ...item, state: 'archived' }], 20, { kind: 'post', ids: ['B'], missing: [] }],
	[[a, b], [{ ...item, state: 'held' }], 20, { kind: 'post', ids: ['B'], missing: [] }],
	[[a, b], [{ ...item, state: 'held' }, two], 120, { kind: 'remind', item: 'two' }],
	[[a], [{ ...item, state: 'held' }], 120, { kind: 'wait' }],
	[[a, b, c], [{ ...item, state: 'claimed' }, two], 20, { kind: 'extend', item: 'two', ids: ['C'], missing: [] }],
	[[a, b], [{ ...item, state: 'done' }, two], 120, { kind: 'remind', item: 'two' }],
	[[a, b], [{ ...item, state: 'dropped' }, { ...two, state: 'claimed' }], 120, { kind: 'wait' }],
	[[a, b], [{ ...item, state: 'done' }, { ...two, state: 'archived' }], 120, { kind: 'settled' }],
	[[a, open], [{ ...item, state: 'done' }], 120, { kind: 'wait' }],
	[[open], [], 30, { kind: 'wait' }],
	[[a, open], [], 9, { kind: 'wait' }],
	[[a, open], [], 10, { kind: 'post', ids: ['A'], missing: ['B'] }],
	[[{ ...a, steps: false }, b, { id: 'C', state: 'open' }], [], 10, { kind: 'post', ids: ['B'], missing: ['C'] }],
	[[a, { id: 'B', state: 'out' }], [], 0, { kind: 'post', ids: ['A'], missing: [] }],
	[[a, b], [], 1, { kind: 'post', ids: ['A', 'B'], missing: [] }],
	[[a, b], [item], 5, { kind: 'extend', item: 'one', ids: ['B'], missing: [] }],
	[[a, b], [{ ...item, state: 'claimed' }], 5, { kind: 'post', ids: ['B'], missing: [] }],
	[[a, b], [{ ...item, state: 'done' }], 5, { kind: 'post', ids: ['B'], missing: [] }],
	[[a], [item], 119, { kind: 'wait' }],
	[[a], [item], 120, { kind: 'remind', item: 'one' }],
	[[a], [{ ...item, reminded: true }], 121, { kind: 'wait' }],
	[[a], [{ ...item, state: 'claimed' }], 121, { kind: 'wait' }],
	[[a], [{ ...item, state: 'done' }], 121, { kind: 'settled' }],
	[[a], [{ ...item, state: 'dropped' }], 121, { kind: 'settled' }],
	[[a], [{ ...item, state: 'archived' }], 121, { kind: 'settled' }],
];
test('receipt coverage, sibling timeout and reminder table', () => {
	for (const [cars, items, minutes, expected] of table) assert.deepEqual(acceptanceAction(cars, items, minutes * MIN), expected, JSON.stringify({ cars, items, minutes }));
});

const worlds: Scene[] = [], code = '2026-12-26-a', other = '2026-12-26-b', author = 'beefface-0000-4000-8000-000000000000';
afterEach(() => worlds.splice(0).forEach(t => t.w.done()));
async function rig(options: Parameters<typeof scene>[0] = { duty: { lead: 'lead' } }) {
	const t = await scene(options); worlds.push(t); t.live.add('lead');
	const m = await main(t, author), file = join(t.w.root, 'h.md'); writeFileSync(file, 'Look for the saved row.');
	const send = async (head: string, train = code, from = m) => {
		from.send(head, { todo: 'none', then: head === A ? 'inspect row' : 'inspect EXPORT', handoff: file });
		await t.set('received', head, 'web', { train });
	};
	return { t, m, send, file };
}
for (const state of ['waiting', 'claimed', 'done'] as const) test(`F002: late carrier, ${state} item`, async () => {
	const { t, send } = await rig(); await send(A); await send(B, other, await main(t, 'second'));
	await t.set('landed', A); await t.tick(); const id = t.items()[0]!.id;
	if (state !== 'waiting') {
		const got = claimItem(t.w.stateDir, t.key, id, { by: 'lead', now: t.w.now() }); assert.ok('n' in got);
		if (state === 'done') assert.equal(finishItem(t.w.stateDir, t.key, id, { n: got.n, now: t.w.now(), evidence: [{ command: 'row', result: 'pass' }] })?.state, 'done');
	}
	await t.set('landed', B, 'web', { carrier: code }); await t.tick(); await t.restart(); await t.tick();
	assert.equal(t.items().length, state === 'waiting' ? 1 : 2);
	const late = t.items().filter(x => x.task.description?.includes('inspect EXPORT'));
	assert.equal(late.length, 1); assert.equal(late[0]!.state, 'open'); assert.ok(late[0]!.dispatch?.authors?.includes('second'));
	assert.equal(t.items().filter(x => x.task.description?.includes('inspect row')).length, 1);
	assert.equal(t.w.cars.book.acceptances().get(`acme/${code}`)?.state, 'waiting');
});
test('CH2-F005: a held item covers only the first car and the lead hears of the new item', async () => {
	const { t, send } = await rig(); await send(A); await send(B, other);
	await t.set('landed', A); await t.tick(); const id = t.items()[0]!.id;
	for (let i = 0; i < 3; i++) {
		const got = claimItem(t.w.stateDir, t.key, id, { by: 'lead', now: t.w.now() }); assert.ok('n' in got);
		returnItem(t.w.stateDir, t.key, id, { n: got.n, now: t.w.now(), why: 'row missing' }); await t.tick(MIN);
	}
	assert.ok(t.item(id).dispatch?.held);
	await t.set('landed', B, 'web', { carrier: code }); await t.tick();
	assert.equal(t.item(id).dispatch?.receipts?.length, 1); const added = t.items().find(it => it.id !== id)!;
	assert.ok(t.sent.some(s => s.to === 'lead' && s.text.includes(added.id) && s.text.includes('inspect EXPORT')));
	await t.tick(2 * HOUR); await t.tick(MIN);
	assert.equal(t.sent.filter(s => s.to === 'lead' && /Unclaimed/.test(s.text) && s.text.includes(added.id)).length, 1);
});
test('F001: a broken lookup cannot stop another train in the same look', async () => {
	const { t, send } = await rig(); await send(A); await send(B, other);
	await t.set('landed', A); await t.set('landed', B);
	let calls = 0; const failed: string[] = [];
	await carDuty({ book: t.w.cars.book, now: t.w.now, stateDir: t.w.stateDir, intercom: () => t.intercom, tower: () => TOWER,
		duty: async () => { if (!calls++) throw new Error('bad lookup'); return { checkout: t.project, lead: 'lead' }; },
		log: key => failed.push(key) });
	assert.deepEqual(failed, ['cars-duty']); assert.equal(t.items().length, 1); assert.ok(t.items()[0]!.task.description?.includes('EXPORT'));
});
test('F003: ten minutes from the first landing, then name the missing car', async () => {
	const { t, send } = await rig(); await send(A); await send(B); await t.set('landed', A);
	await t.tick(9 * MIN); assert.equal(t.items().length, 0); await t.tick(MIN);
	assert.ok(t.items()[0]?.task.description?.includes(B)); await t.tick(110 * MIN);
	assert.equal(t.sent.filter(s => /Unclaimed/.test(s.text)).length, 1);
});
for (const sweep of [false, true]) test(`F001: dropped acceptance, sweep before look=${sweep}`, async () => {
	const { t, send } = await rig(); await send(A); await t.set('landed', A); await t.tick();
	const id = t.items()[0]!.id;
	dropPost(t.w.stateDir, t.key, id, { by: TOWER, now: t.w.now(), tower: true, why: 'checked by hand' });
	if (!sweep) await t.tick();
	t.w.tick(8 * 24 * HOUR); purgeItems(t.w.stateDir, t.w.now()); await t.tick(); await t.restart();
	await send(B, other); await t.set('landed', B); await t.tick();
	assert.ok(t.items().some(x => x.task.description?.includes('EXPORT')));
	assert.equal(t.sent.filter(s => s.to === 'lead' && /dropped|archived/.test(s.text)).length, 1);
});
test('F006, F007, F008: a successor receives rework and cannot accept its own change', async () => {
	const { t, m, send } = await rig(); await send(A); await send(B, other);
	t.heirs[author] = 'lead'; m.record({ handedOver: { at: t.w.now(), to: 'lead', rotated: true } }); t.live.delete(author);
	assert.equal(((await t.w.call({ cmd: 'cars-rows', session: 'lead', handoffs: true }))?.receipts as unknown[]).length, 2);
	await t.set('landed', A); await t.tick(); const it = t.items()[0]!;
	assert.ok(it.dispatch?.authors?.includes('lead')); assert.equal(it.dispatch?.offers.length, 0);
	assert.ok('refusal' in claimItem(t.w.stateDir, t.key, it.id, { by: 'lead', now: t.w.now(), opening: t.w.now() }));
	const next = await main(t, 'lead'); next.record({ handedOver: { at: t.w.now(), to: 'later', rotated: true } });
	assert.ok('refusal' in claimItem(t.w.stateDir, t.key, it.id, { by: 'later', now: t.w.now(), opening: t.w.now() }));
	await t.set('returned', B); await t.tick(); await t.tick(MIN);
	assert.ok(t.sent.some(s => s.to === 'lead' && /gate red/.test(s.text) && /Author lead/.test(s.text)));
	assert.ok(t.sent.some(s => s.to === 'lead' && /took over.*gate red/.test(s.text) && !s.note));
});
test('F006: retain the second look when the broker loses the author briefly', async () => {
	const { t, send } = await rig(); await send(A); t.live.delete(author); await t.set('returned', A); await t.tick();
	t.live.add(author); await t.tick(MIN); assert.ok(t.sent.some(s => s.to === author && !s.note && /gate red/.test(s.text)));
});
test('F008: a todo completed before receipt qualifies for wrap; a return restores the work', async () => {
	const { t, m, file } = await rig(); await m.call({ action: 'create', subject: 'T-15 work' });
	await m.call({ action: 'update', id: 1, status: 'in_progress' }); m.send(A, { then: 'inspect', handoff: file, todo: '#1' });
	await m.call({ action: 'update', id: 1, status: 'completed', evidence: [{ command: 'ok', result: 'pass', at: new Date(t.w.now()).toISOString() }] });
	await t.set('received', A); await m.look(); await t.tick();
	assert.equal(((await t.w.call({ cmd: 'cars-rows', session: author, handoffs: true }))?.receipts as unknown[]).length, 1);
	await t.set('returned', A); await m.look(); await m.look(); assert.equal(m.tasks().filter(x => x.status !== 'completed').length, 1);
});
test('F009: no todo taken, tell the live author of the landing, not the acceptance steps', async () => {
	const { t, m, file } = await rig(); m.send(A, { handoff: file, then: 'inspect list' }); await t.set('received', A); await m.look(); await t.tick();
	await t.set('landed', A); await m.look(); await t.tick(MIN);
	assert.ok(t.sent.some(s => s.to === author && /landed/.test(s.text) && !s.text.includes('inspect list')));
});
test('CH2-F003: only a slip the integrator could still receive holds the role', async () => {
	const { t, send } = await rig();
	const m = await main(t, 'writer'); m.send(A, { todo: 'none', then: 'none', handoff: 'none' }); await send(B, code, m);
	const rows = async (sent: string[]) => (await t.w.call({ cmd: 'cars-rows', session: m.id, handoffs: true, sent }))?.receipts as unknown[];
	assert.equal((await rows([`web ${A}`, `web ${B}`])).length, 1);
	assert.equal((await rows([`web ${B}`, `web ${'c'.repeat(40)}`])).length, 0);
	t.w.cars.ended = (_, slip) => (slip as { head: string }).head === 'c'.repeat(40);
	assert.equal((await rows([`web ${B}`, `web ${'c'.repeat(40)}`])).length, 1);
	m.send(A, { todo: 'none', then: 'none', handoff: 'none' });
	assert.equal((await rows([`web ${A}`, `web ${B}`])).length, 0, 'the newest slip revives a previously replaced head');
});
test('CH2-F009: a brief lead absence does not move a repair or a landing to the tower', async () => {
	const duty: { lead?: string } = { lead: 'lead' }, { t, send } = await rig({ duty }); await send(A); await send(B, other);
	await t.set('landed', A); await t.tick(); duty.lead = undefined; await t.set('returned', B); await t.tick(); await t.tick(2 * MIN);
	assert.equal(t.sent.filter(s => s.to === TOWER).length, 0); duty.lead = 'lead'; await t.tick(MIN);
	assert.ok(t.sent.some(s => s.to === 'lead' && /gate red/.test(s.text))); assert.equal(t.items()[0]!.dispatch!.offers.length, 1);
});
test('F010: without a checkout tell the workspace tower, then the head if absent', async () => {
	const { t, send } = await rig({ duty: { noCheckout: true, head: 'head' } }); await send(A); await t.set('landed', A); await t.tick();
	assert.ok(!t.sent.some(s => s.to === TOWER)); await t.tick(3 * MIN);
	assert.ok(t.sent.some(s => s.to === TOWER && /inspect row/.test(s.text))); t.live.delete(TOWER); t.live.add('head');
	await send(B, other); await t.set('landed', B); await t.tick(); await t.tick(3 * MIN);
	assert.equal(t.sent.filter(s => s.to === 'head' && /EXPORT/.test(s.text)).length, 1);
	const copy = t.lives()[0]!.file.handoff!; t.w.tick(5 * 24 * HOUR); await t.restart(); await t.tick();
	assert.equal(t.lives().length, 0); assert.ok(!existsSync(copy));
});
test('F013: missing copy is reported; only a settled receipt loses its saved copy', async () => {
	const { t, send } = await rig(); await send(A); await send(B, other);
	const [one, two] = t.lives().map(l => l.file.handoff!); unlinkSync(one!);
	await t.set('landed', A); await t.set('landed', B); await t.tick();
	assert.ok(t.items().some(x => /missing/i.test(x.task.description!) && x.task.description?.includes(one!)));
	t.w.tick(5 * 24 * HOUR); await t.restart(); await t.tick(); assert.ok(existsSync(two!));
	const id = t.items().find(x => x.task.description?.includes(two!))!.id;
	dropPost(t.w.stateDir, t.key, id, { by: TOWER, tower: true, why: 'done', now: t.w.now() });
	await t.tick(); await t.restart(); await t.tick(); assert.ok(!existsSync(two!));
});

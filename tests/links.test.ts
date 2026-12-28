import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitIndexer, readWaitIndex } from '../src/pool/waitindex.ts';
import { parseLinks } from '../src/pool/links.ts';

test('all six link kinds, whitespace separated, are one all-of list without duplicates', () => {
	const links = ['car:817d7ebf1', 'train:2026-12-09-a', 'todo:01a253b4#38', 'todo:t_abcdefghij', 'item:p_abcdefghij', 'ticket:owner/repo#42', 'release:v3/prod@1.65'];
	assert.deepEqual(parseLinks(` ${links.join('\t')} car:817D7EBF1`), { links });
});
test('free text indexes only whole potential heads and codes for verification in the book', () => {
	const links = ['car:817d7ebf1', 'train:2026-12-09-a'];
	const waits = [{ id: 38, links, inferred: true, since: Object.fromEntries(links.map(l => [l, 50])) }];
	const index = waitIndexer()({ tasks: [{ id: 38, status: 'pending', metadata: { waitsOn: 'after MP-1 817D7EBF1 123abc 2026-12-09-a x817d7ebf1' } }] }, 50);
	assert.deepEqual(index, { waits }); assert.deepEqual(readWaitIndex({ ...index }), index);
});
test('the short id of a session in free text is no car', () => {
	const at = (waitsOn: string) => waitIndexer()({ tasks: [{ id: 3, status: 'pending', metadata: { waitsOn } }] }, 50).waits;
	assert.equal(at('01a2a3ee pushes the branch'), undefined);
	assert.equal(at('01a2a3ee-72cf-732c-9d65-37ae5c074d55 answers'), undefined);
	assert.deepEqual(at('01a2a3ee7 lands')?.[0]?.links, ['car:01a2a3ee7'], 'a longer head stays one');
	assert.deepEqual(parseLinks('car:01a2a3ee'), { links: ['car:01a2a3ee'] }, 'a link written as one stays one');
});
test('a fresh snapshot repairs old move proofs without evicting the most recent local closure on reload', () => {
	const uid = 't_abcdefghij', moved = { moveId: 'm1', from: '01a253b4', to: 'pool', status: 'pending' };
	const others = Array.from({ length: 70 }, (_, i) => ({ id: i + 2, status: 'completed' }));
	const tasks = [{ id: 1, uid, status: 'deleted', moved }, ...others];
	const recent = others.slice(-63).reverse().map(({ id }) => ({ id }));
	const old = readWaitIndex({ closed: [{ id: 1, uid }, ...recent] });
	const refreshed = waitIndexer(old.closed)({ tasks });
	assert.deepEqual(refreshed.closed, [{ id: 1 }, ...recent]);
	const saved = readWaitIndex(JSON.parse(JSON.stringify(refreshed)));
	const reload = waitIndexer(saved.closed);
	assert.deepEqual(reload({ tasks }), refreshed);
	const next = reload({ tasks: [...tasks, { id: 72, status: 'deleted', uid: 't_zyxwvutsrq' }] });
	assert.deepEqual(next.closed, [{ id: 72, uid: 't_zyxwvutsrq', gone: true }, { id: 1 }, ...recent.slice(0, 62)]);
});
test('deleting a pool copy preserves a witnessed completion, but a return closes only the local number', () => {
	const key = { id: 3, uid: 't_abcdefghij' }, pool = { key: '0123456789abcdef', item: 'p_abcdefghij', claim: 1 };
	const snapshot = (status: string) => ({ tasks: [{ ...key, status, metadata: { pool } }] });
	const index = waitIndexer(), completed = index(snapshot('completed'));
	assert.deepEqual(completed.closed, [key]);
	assert.deepEqual(index(snapshot('deleted')).closed, [key]);
	const restart = waitIndexer(readWaitIndex({ ...completed }).closed);
	assert.deepEqual(restart(snapshot('deleted')).closed, [key]);
	const returned = waitIndexer(); returned(snapshot('pending'));
	assert.deepEqual(returned(snapshot('deleted')).closed, [{ id: key.id }]);
});
test('no partial, inferred or malformed link lists', () => {
	for (const s of ['wait:W12','wait:123456789ab','wait:123456789ABC','wait:123456abcdef0','CI car:817d7ebf1', '817d7ebf1', '2026-12-09-a', 'unknown:x', undefined]) assert.equal(parseLinks(s), undefined);
	for (const s of ['car:123456', 'car:1234567 later', 'car:1234567 foo:bar', 'car:1234567 ticketX', 'train:2026-02-31-z', 'item:../escape', 'todo:123#1', 'todo:abcdefff#0', 'ticket:', 'ticket:a@b', 'release:a/../b@1.0']) assert.equal(parseLinks(s), 'invalid', s);
});

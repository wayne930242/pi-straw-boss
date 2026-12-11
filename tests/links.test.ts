import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitIndexer, readWaitIndex } from '../src/pool/waitindex.ts';
import { parseLinks } from '../src/pool/links.ts';

test('all six link kinds, whitespace separated, are one all-of list without duplicates', () => {
	const links = ['car:817d7ebf1', 'train:2026-12-09-a', 'todo:01a253b4#38', 'todo:t_abcdefghij', 'item:p_abcdefghij', 'ticket:owner/repo#42', 'release:v3/prod@1.65'];
	assert.deepEqual(parseLinks(` ${links.join('\t')} car:817D7EBF1`), { links });
});
test('free text indexes only whole potential heads and codes for verification in the book', () => {
	const waits = [{ id: 38, links: ['car:817d7ebf1', 'train:2026-12-09-a'], inferred: true }];
	const index = waitIndexer()({ tasks: [{ id: 38, status: 'pending', metadata: { waitsOn: 'after MP-1 817D7EBF1 123abc 2026-12-09-a x817d7ebf1' } }] });
	assert.deepEqual(index, { waits }); assert.deepEqual(readWaitIndex({ ...index }), index);
});
test('no partial, inferred or malformed link lists', () => {
	for (const s of ['CI car:817d7ebf1', '817d7ebf1', '2026-12-09-a', 'unknown:x', undefined]) assert.equal(parseLinks(s), undefined);
	for (const s of ['car:123456', 'car:1234567 later', 'car:1234567 foo:bar', 'car:1234567 ticketX', 'train:2026-02-31-z', 'item:../escape', 'todo:123#1', 'todo:abcdefff#0', 'ticket:', 'ticket:a@b', 'release:a/../b@1.0']) assert.equal(parseLinks(s), 'invalid', s);
});

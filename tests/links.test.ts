import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLinks } from '../src/pool/links.ts';

test('all six link kinds, whitespace separated, are one all-of list without duplicates', () => {
	const links = ['car:817d7ebf1', 'train:2026-12-09-a', 'todo:01a253b4#38', 'todo:t_abcdefghij', 'item:p_abcdefghij', 'ticket:owner/repo#42', 'release:v3/prod@1.65'];
	assert.deepEqual(parseLinks(` ${links.join('\t')} car:817D7EBF1`), { links });
});
test('no partial, inferred or malformed link lists', () => {
	for (const s of ['CI car:817d7ebf1', '817d7ebf1', '2026-12-09-a', 'unknown:x', undefined]) assert.equal(parseLinks(s), undefined);
	for (const s of ['car:123456', 'car:1234567 later', 'car:1234567 foo:bar', 'car:1234567 ticketX', 'train:2026-02-31-z', 'item:../escape', 'todo:123#1', 'todo:abcdefff#0', 'ticket:', 'ticket:a@b', 'release:a/../b@1.0']) assert.equal(parseLinks(s), 'invalid', s);
});

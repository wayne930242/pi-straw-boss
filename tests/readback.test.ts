import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fromJournal } from '../src/todo/journal.ts';
import { readBack, readBackApart } from '../src/todo/readback.ts';
import type { Snapshot } from '../src/todo/replay.ts';

// A session file read from its end in blocks says what the whole text says (src/todo/readback.ts).

const file = (lines: string[], end = '\n') => { const path = join(mkdtempSync(join(tmpdir(), 'readback-')), 's.jsonl'); writeFileSync(path, lines.join('\n') + end); return path; };
const list = (id: string, parentId: string | null, status: string, n = 1) => JSON.stringify({ type: 'custom', id, parentId, customType: 'todo/v1', data: { v: 1, sessionId: 's', tasks: [{ id: n, subject: '待辦', status }], nextId: 99 } });
const talk = (id: string, parentId: string | null, size: number) => JSON.stringify({ type: 'message', id, parentId, text: '線'.repeat(size) });

test('lines that cross the blocks, and are longer than one, are read whole; both ways of reading agree with the whole text', async () => {
	for (const size of [10, 349_500, 349_525, 400_000, 1_200_000]) for (const end of ['\n', '']) {
		const lines = ['{"type":"session","id":"s"}', list('a', null, 'completed'), talk('b', 'a', size), list('x', 'a', 'pending', 7), talk('c', 'b', size), '{"torn', list('d', 'c', 'deleted'), talk('e', 'd', size)], path = file(lines, end), text = lines.join('\n') + end;
		for (const pick of [(s: Snapshot) => s, (s: Snapshot) => s.tasks.find((t) => t.status !== 'deleted'), (s: Snapshot) => s.tasks.find((t) => t.id === 7)]) {
			const want = fromJournal<unknown>(text, pick);
			assert.deepEqual([readBack<unknown>(path, pick).found, (await readBackApart<unknown>(path, pick)).found], [want, want], `${size}`);
		}
	}
});

test('a session without a list is told from one whose list is broken or too far back; a file that does not read throws', async () => {
	const all = (s: Snapshot) => s, header = '{"type":"session","id":"s"}';
	assert.deepEqual(readBack(file([header, talk('a', null, 5)]), all), { whole: true });
	assert.deepEqual(readBack(file([header, list('a', null, 'nonsense'), talk('b', 'a', 5)]), all), { whole: false });
	const far = file([header, list('a', null, 'pending'), talk('b', 'a', 1_000_000)]);
	assert.equal(readBack(far, all, 1 << 20).whole, false); assert.equal(readBack(far, all, 1 << 20).found, undefined); assert.ok(readBack(far, all).found);
	assert.throws(() => readBack(join(tmpdir(), 'readback-none.jsonl'), all)); await assert.rejects(readBackApart(tmpdir(), all));
});

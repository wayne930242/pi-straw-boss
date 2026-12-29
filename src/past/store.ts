import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyOf, lineOf, object, type PastLine } from './line.ts';

export function files(dir: string, pattern: RegExp) {
	try { return readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && pattern.test(e.name)).map(e => e.name); }
	catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
export function readPast(state: string, tail?: (file: string) => void): PastLine[] {
	const dir = join(state, 'past'), rows: PastLine[] = [];
	for (const file of files(dir, /^\d{4}-\d\d\.jsonl$/)) {
		const path = join(dir, file), data = readFileSync(path, 'utf8');
		if (data && !data.endsWith('\n')) tail?.(path);
		for (const line of data.split('\n')) {
			if (!line) continue;
			try {
				const r: unknown = JSON.parse(line);
				if (object(r) && r.v === 1 && typeof r.at === 'number' && Number.isFinite(new Date(r.at).getTime()) && typeof r.title === 'string' && typeof r.session === 'string' && typeof r.project === 'string' && typeof r.text === 'string') rows.push(r as unknown as PastLine);
			} catch { /* a torn final line does not hide its neighbours */ }
		}
	}
	return rows;
}

/** A main may quit immediately after its milestone. Queue before notifying; even a lost
 * reply or a server restart between append and unlink leaves a replayable batch. */
export function enqueuePast(state: string, lines: PastLine[]) {
	const dir = join(state, 'past-inbox'), file = join(dir, randomUUID());
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(file, JSON.stringify(lines), { mode: 0o600, flag: 'wx' });
	renameSync(file, file + '.json');
}

/** Only the primary server owns these monthly files. No await between checking and appending. */
export function pastWriter(state: string, warn: (why: string) => void) {
	let known: Set<string> | undefined;
	function append(batch: unknown) {
		if (!Array.isArray(batch)) throw new Error('expected past lines');
		const rows = batch.map(lineOf);
		if (rows.some(r => !r)) throw new Error('invalid past line');
		const added: string[] = [];
		if (!known) {
			const tail = new Set<string>();
			known = new Set(readPast(state, p => tail.add(p)).map(keyOf));
			for (const file of tail) appendFileSync(file, '\n');
		}
		for (const row of rows) {
			if (!row || known.has(keyOf(row))) continue;
			const dir = join(state, 'past'), month = new Date(row.at).toISOString().slice(0, 7);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			appendFileSync(join(dir, month + '.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
			known.add(keyOf(row)); added.push(row.kind);
		}
		return added;
	}
	function drain() {
		const dir = join(state, 'past-inbox');
		try {
			for (const name of files(dir, /^[a-f0-9-]+\.json$/)) {
				const file = join(dir, name);
				try { append(JSON.parse(readFileSync(file, 'utf8'))); unlinkSync(file); }
				catch { known = undefined; warn('A batch of past lines could not be saved. It stays queued.'); }
			}
		} catch { warn('The past inbox could not be read.'); }
	}
	return { drain, reply(request: Record<string, unknown>) {
		if (request.cmd === 'past-drain') { drain(); return { ok: true }; }
		if (request.cmd !== 'past-append') return;
		try { return { ok: true, added: append(request.lines) }; }
		catch { known = undefined; return { ok: false, error: 'Could not append past lines. Run past fill again.' }; }
	} };
}

import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSent } from '../capacity.ts';

/** One writer for offers and link wakes, including a car kick during a minute look. */
export function poolSent(stateDir: string) {
	const dir = join(stateDir, 'pool'), marks = readSent(dir), file = join(dir, '_sent.json'), tmp = `${file}.${process.pid}.tmp`;
	let pending = Promise.resolve();
	return { marks, save() {
		const run = pending.then(async () => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(tmp, JSON.stringify(marks) + '\n', { mode: 0o600 }); await rename(tmp, file); });
		pending = run.catch(() => {}); return run;
	} };
}

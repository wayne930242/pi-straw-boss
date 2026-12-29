import { appendFileSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { parentPort, workerData } from 'node:worker_threads';
import { keyOf, type PastLine } from './line.ts';

// Send bounded chunks, not a cloned archive-sized Map. Only the primary server starts this
// worker, before its first append and with its writes queued until the worker exits.
async function scan(files: string[]) {
	let batch: [string, number][] = [];
	for (const path of files) {
		const stream = createReadStream(path, {encoding:'utf8'});
		let torn = false;
		stream.on('data', s => { torn = !s.toString().endsWith('\n'); });
		for await (const text of createInterface({ input:stream, crlfDelay:Infinity })) {
			try {
				const row = JSON.parse(text) as PastLine;
				if (row.v === 1 && Number.isFinite(row.at)) batch.push([keyOf(row),row.at]);
			} catch { continue; }
			if (batch.length >= 512) { parentPort!.postMessage(batch); batch = []; }
		}
		if (torn) appendFileSync(path,'\n');
	}
	if (batch.length) parentPort!.postMessage(batch);
}
if (parentPort) void scan(workerData).catch(error => { throw error; });

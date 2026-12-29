import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { keyOf, lineOf, object, type PastLine } from './line.ts';

export function files(dir: string, pattern: RegExp) {
	try { return readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && pattern.test(e.name)).map(e => e.name); }
	catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
export const months = (state: string) => files(join(state,'past'), /^\d{4}-\d\d\.jsonl$/).sort().reverse().map(f => join(state,'past',f));
export function parseLine(text: string): PastLine | undefined {
	try {
		const r: unknown = JSON.parse(text);
		if (object(r) && r.v === 1 && typeof r.at === 'number' && Number.isFinite(new Date(r.at).getTime()) && typeof r.title === 'string' && typeof r.session === 'string' && typeof r.project === 'string' && typeof r.text === 'string') return r as unknown as PastLine;
	} catch { /* a torn final line does not hide its neighbours */ }
}
export function readPast(state: string) {
	const known = new Map<string, PastLine>();
	for (const file of months(state)) for (const line of readFileSync(file, 'utf8').split('\n')) {
		const row = parseLine(line);
		if (row && (known.get(keyOf(row))?.at ?? Infinity) > row.at) known.set(keyOf(row), row);
	}
	return [...known.values()];
}

/** Queue before notifying: the pane can quit even when the server is down. */
export function enqueuePast(state: string, lines: PastLine[]) {
	const dir = join(state, 'past-inbox'), file = join(dir, randomUUID());
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(file, JSON.stringify(lines), { mode: 0o600, flag: 'wx' });
	renameSync(file, file + '.json');
}
// Avoid one large resize on the event loop while the cold index is arriving.
class Dates {
	private readonly shards = Array.from({length:128}, () => new Map<string,number>());
	private shard(key:string) {
		let hash = 0;
		for (let i=0; i<key.length; i++) hash = (hash*31 + key.charCodeAt(i)) & 127;
		return this.shards[hash]!;
	}
	get(key:string) { return this.shard(key).get(key); }
	set(key:string, at:number) { this.shard(key).set(key,at); }
}
function index(state: string) {
	const paths = months(state), known = new Dates();
	if (!paths.length) return Promise.resolve(known);
	return new Promise<Dates>((resolve, reject) => {
		const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './pastindex.ts' : './pastindex.mjs', import.meta.url), { workerData: paths, execArgv: [] });
		worker.on('message', (batch: [string,number][]) => {
			for (const [key,at] of batch) if ((known.get(key) ?? Infinity) > at) known.set(key,at);
		});
		worker.on('error', reject);
		worker.on('exit', code => code ? reject(new Error('Past index failed')) : resolve(known));
	});
}
/** The primary server serializes imports and drains. Rebuild the index after any partial write. */
export function pastWriter(state: string, warn: (why: string) => void) {
	const dir = join(state,'past');
	let known: Dates | undefined, tail = Promise.resolve();
	async function append(batch: unknown) {
		if (!Array.isArray(batch)) throw new Error('expected past lines');
		known ??= await index(state);
		const added: string[] = [];
		for (let i = 0; i < batch.length; i += 40) {
			const chunks = new Map<string,string>();
			let corrected = '';
			for (const item of batch.slice(i,i+40)) {
				const row = lineOf(item);
				if (!row) throw new Error('invalid past line');
				const key = keyOf(row), prior = known.get(key);
				if (prior !== undefined && prior <= row.at) continue;
				const month = new Date(row.at).toISOString().slice(0,7);
				// Before a correction, tell a recent-only reader which older file must also be consulted.
				if (prior !== undefined) corrected += JSON.stringify([key, month, row.at]) + '\n';
				chunks.set(month, (chunks.get(month) ?? '') + JSON.stringify(row) + '\n');
				known.set(key,row.at); added.push(row.kind);
			}
			if (!chunks.size) continue;
			mkdirSync(dir,{ recursive:true, mode:0o700 });
			if (corrected) await appendFile(join(dir,'earlier.log'),corrected,{mode:0o600});
			for (const [month,chunk] of chunks) await appendFile(join(dir,month+'.jsonl'),chunk,{mode:0o600});
		}
		return added;
	}
	function save(batch: unknown) {
		const result = tail.then(() => append(batch));
		tail = result.then(() => {}, () => { known = undefined; });
		return result;
	}
	async function take() {
		const inbox = join(state, 'past-inbox');
		try {
			for (const name of files(inbox, /^[a-f0-9-]+\.json$/)) {
				const file = join(inbox, name);
				try { await save(JSON.parse(await readFile(file, 'utf8'))); await unlink(file); }
				catch { warn('A batch of past lines could not be saved. It stays queued.'); }
			}
		} catch { warn('The past inbox could not be read.'); }
	}
	let draining: Promise<void> | undefined;
	const drain = () => draining ??= take().finally(() => { draining = undefined; });
	return { drain, reply(request: Record<string, unknown>) {
		if (request.cmd === 'past-drain') return drain().then(() => ({ ok:true as const }));
		if (request.cmd !== 'past-append') return;
		return save(request.lines).then(added => ({ ok:true as const, added }), () => ({ ok:false as const, error:'Could not append past lines. Run past fill again.' }));
	} };
}

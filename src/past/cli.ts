import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { constants, getPriority, setPriority } from 'node:os';
import { join } from 'node:path';
import type { Asked } from '../server/procscli.ts';
import { TURN_REMOTE } from '../turnmark.ts';
import { agentDir, corpus, findPast, rank, render } from './find.ts';
import { digest, keyOf, type PastLine, projectName } from './line.ts';
import { files, readPast } from './store.ts';
import { transcript } from './transcript.ts';

interface Io {
	env: NodeJS.ProcessEnv; state: string; cwd: string; out(text: string): void; err(text: string): void;
	ask(request: { cmd: string } & Record<string, unknown>): Promise<Asked>;
}
function sessions(agent: string) {
	const root = join(agent, 'sessions');
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => {
		const dir = join(root, e.name);
		return files(dir, /^\d{4}-\d\d-\d\dT[^_]+_[\w-]+\.jsonl$/).filter(f => !/-[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{4}\.jsonl$/.test(f)).map(name => ({ name, path: join(dir, name) }));
	}).sort((a, b) => b.name.localeCompare(a.name));
}

/** Optional dry-run comparison. Neither queries nor hits leave this process. */
function measure(agent: string, lines: PastLine[], queries: Set<string>) {
	const start = performance.now(), docs = corpus(agent, lines), loadMs = performance.now() - start;
	const daily = docs.filter(d => d.kind === 'daily'), times: number[] = [];
	let found = 0, old = 0, lost = 0;
	for (const query of queries) {
		const now = Date.now(), begin = performance.now();
		const hits = rank(docs, { query }, '', now);
		const hit = render(hits) !== 'No matching past entries.';
		if (hit) found++;
		times.push(performance.now() - begin);
		if (render(rank(daily, { query }, '', now)) !== 'No matching past entries.') { old++; if (!hit) lost++; }
	}
	times.sort((a, b) => a - b);
	return { queries: queries.size, found, dailyOnly: old, lost, loadMs: Math.round(loadMs), medianQueryMs: Math.round(times[Math.floor(times.length / 2)] ?? 0) };
}

async function fill(io: Io, dry: boolean, compare: boolean) {
	if (getPriority() < constants.priority.PRIORITY_LOW) setPriority(constants.priority.PRIORITY_LOW);
	const agent = agentDir(io.env), archive = new Map(readPast(io.state).map(row => [keyOf(row),row]));
	const pending = new Map<string,PastLine>(), receipts: string[] = [];
	const receipt = join(io.state, 'past-fill-v2.log');
	const seen = new Set(!compare && archive.size && existsSync(receipt) ? readFileSync(receipt, 'utf8').split('\n') : []);
	const counts = { todos: 0, wraps: 0, answers: 0, skipped: 0, mains: 0, skippedFiles: 0 };
	const queries = new Set<string>(), since = compare ? Date.now() - 7 * 86_400_000 : undefined;
	for (const { path } of sessions(agent)) {
		let stamp: string, session: Awaited<ReturnType<typeof transcript>>;
		try {
			const st = statSync(path);
			stamp = digest(`${path}:${st.size}:${st.mtimeMs}`);
			if (seen.has(stamp)) { counts.skippedFiles++; continue; }
			session = await transcript(path, since);
		} catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') { counts.skippedFiles++; continue; } throw e; }
		if (!session) { counts.skippedFiles++; continue; }
		counts.mains++;
		for (const q of session.queries) queries.add(q);
		for (const row of session.rows) {
			const key = keyOf(row), previous = pending.get(key) ?? archive.get(key);
			if (previous && (pending.has(key) || previous.at <= row.at)) counts.skipped++;
			if (!previous || previous.at > row.at) pending.set(key,row);
		}
		if (session.rows.length) receipts.push(stamp);
	}
	// A handover copies the ledger. Choose the oldest evidence across sessions before sending anything.
	const fresh = [...pending.values()];
	for (let i = 0; i < fresh.length; i += 40) {
			const batch = fresh.slice(i, i + 40);
			let added: unknown[] = batch.map(r => r.kind);
			if (!dry) {
				const r = await io.ask({ cmd: 'past-append', lines: batch });
				if (!r.ok || !Array.isArray(r.reply.added)) throw new Error(r.ok ? 'The server did not confirm the batch.' : r.error);
				added = r.reply.added;
				counts.skipped += batch.length - added.length;
			}
			if (compare) for (const row of batch) archive.set(keyOf(row),row);
			for (const kind of added) {
				if (kind === 'todo') counts.todos++;
				if (kind === 'wrap') counts.wraps++;
				if (kind === 'answer') counts.answers++;
			}
	}
	// Only acknowledge the scan after the server has confirmed every batch. An interrupted send replays safely.
	if (!dry && receipts.length) appendFileSync(receipt, receipts.join('\n') + '\n', { mode: 0o600 });
	io.out(JSON.stringify({ dryRun: dry, ...counts, ...(compare && measure(agent, [...archive.values()], queries)) }) + '\n');
}

export async function runPast(args: string[], io: Io): Promise<number> {
	if (io.env[TURN_REMOTE]?.trim()) return (io.err('A remote turn cannot read local history.\n'), 1);
	try {
		if (args[0] === 'fill') {
			const dry = args.includes('--dry-run'), compare = args.includes('--measure');
			if (args.slice(1).some(a => a !== '--dry-run' && a !== '--measure') || compare && !dry) return (io.err('usage: past fill [--dry-run [--measure]]\n'), 2);
			await fill(io, dry, compare);
		} else {
			const query = args.join(' ').trim();
			if (!query) return (io.err('usage: past QUERY | past fill [--dry-run]\n'), 2);
			io.out(findPast(io.state, io.env, { query }, projectName(io.cwd), Date.now(), io.cwd) + '\n');
		}
		return 0;
	} catch (e) { io.err(`past: ${(e as Error).message}\n`); return 1; }
}

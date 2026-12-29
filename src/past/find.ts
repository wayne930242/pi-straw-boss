import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { secretShaped } from '../server/waitcard.ts';
import { flat, type PastLine } from './line.ts';
import { files, readPast } from './store.ts';

export interface Query { query: string; kinds?: string[]; project?: string; days?: number; limit?: number }
export const agentDir = (env: NodeJS.ProcessEnv) => env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
type Document = Pick<PastLine, 'at' | 'session' | 'project'> & { kind: PastLine['kind'] | 'daily'; body: string; lower: string };
export function corpus(agent: string, lines: PastLine[]) {
	const docs: Document[] = [];
	const add = (at: number, kind: Document['kind'], project: string, session: string, body: string) => {
		docs.push({ at, kind, project, session, body, lower: `${body} ${project} ${session}`.toLowerCase() });
	};
	for (const r of lines) add(r.at, r.kind, r.project, r.session, [r.title, r.text, r.result, r.ticket, r.name, r.uid].filter(Boolean).join(' '));
	const dir = join(agent, 'memory', 'daily');
	for (const file of files(dir, /^\d{4}-\d\d-\d\d\.md$/)) {
		const at = Date.parse(file.slice(0, 10));
		if (!Number.isFinite(at)) continue;
		for (const part of readFileSync(join(dir, file), 'utf8').split(/\r?\n(?:[ \t]*\r?\n|(?=[-*#] ))/)) {
			const body = flat(part);
			if (body) add(at, 'daily', '-', file, body);
		}
	}
	return docs;
}

/** The weight is document frequency, not the number of times a long note repeats the word. */
export function rank(docs: Document[], q: Query, own: string, now: number) {
	const words = [...new Set(q.query.toLowerCase().trim().split(/\s+/).filter(Boolean))];
	if (!words.length || words.length > 64) return [];
	const hits = new Map<Document, { score: number; best: number; index: number }>();
	const since = q.days === undefined ? 0 : now - q.days * 86_400_000;
	const scope = docs.filter(d => d.at >= since && (!q.kinds || q.kinds.includes(d.kind)) && (!q.project || d.project === q.project));
	let total = 0;
	for (const word of words) {
		const matches = scope.filter(d => d.lower.includes(word));
		const weight = 1 + Math.log10((scope.length + 1) / (matches.length + 1));
		total += weight;
		for (const d of matches) {
			const h = hits.get(d) ?? { score: 0, best: 0, index: 0 };
			h.score += weight;
			if (weight > h.best) { h.best = weight; h.index = d.lower.indexOf(word); }
			hits.set(d, h);
		}
	}
	const found = [];
	for (const [doc, h] of hits) {
		if (h.score < total * .6) continue;
		const recent = 1 / (1 + Math.max(0, now - doc.at) / (30 * 86_400_000));
		const score = h.score / total + (doc.project === own ? .08 : 0) + .03 * recent + .03 / (1 + doc.body.length / 300);
		found.push({ doc, score, index: h.index });
	}
	return found.sort((a, b) => b.score - a.score || b.doc.at - a.doc.at);
}

export function render(found: ReturnType<typeof rank>, limit = 5) {
	let out = '', count = 0;
	for (const { doc: d, index } of found) {
		if (count >= limit) break;
		if (d.kind === 'daily' && secretShaped(d.body)) continue;
		const start = index > 240 && index < d.body.length ? Math.max(0, index - 100) : 0;
		const snippet = (start ? '…' : '') + d.body.slice(start, start + 300).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
		const head = `${out ? '\n' : ''}${new Date(d.at).toISOString().slice(0, 10)} ${d.kind} ${d.project} ${d.session}: `;
		let bytes = 2048 - Buffer.byteLength(out + head);
		if (bytes < 32) break;
		out += head;
		for (const ch of snippet) { bytes -= Buffer.byteLength(ch); if (bytes < 0) break; out += ch; }
		count++;
	}
	return out || 'No matching past entries.';
}
export function findPast(state: string, env: NodeJS.ProcessEnv, q: Query, own: string, now: number) {
	return render(rank(corpus(agentDir(env), readPast(state)), q, own, now), q.limit);
}

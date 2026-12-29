import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { repoRoot } from '../train/appsconfig.ts';
import { flat, keyOf, type PastLine, redact } from './line.ts';
import { files, months, parseLine } from './store.ts';

export interface Query { query: string; kinds?: string[]; project?: string; days?: number; limit?: number }
export const agentDir = (env: NodeJS.ProcessEnv) => env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
type Document = Pick<PastLine, 'at' | 'session' | 'project'> & { kind: PastLine['kind'] | 'daily' | 'memory'; body: string; lower: string };
const day = (at: number) => {
	const d = new Date(at);
	return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
};
function document(at: number, kind: Document['kind'], project: string, session: string, body: string): Document {
	return { at, kind, project, session, body, lower: `${body} ${project} ${session}`.toLowerCase() };
}
function asDoc(r: PastLine) {
	const parts = r.kind === 'answer' ? [r.text, r.title] : [r.title, r.text];
	return document(r.at, r.kind, r.project, r.session, [...parts, r.result, r.ticket, r.app, r.name].filter(Boolean).join(' '));
}
const facts = new Map<string,{size:number; time:number; docs:Document[]}>();
function notes(file:string, project:string, name:string, date?:string) {
	const stat = statSync(file,{throwIfNoEntry:false});
	if (!stat?.isFile()) return [];
	const key = JSON.stringify([file,project]), old = facts.get(key);
	if (old && old.size === stat.size && old.time === stat.mtimeMs) return old.docs;
	const at = date ? new Date(date+'T00:00:00').getTime() : 0; // A file's mtime says nothing about the age of a fact.
	if (!Number.isFinite(at)) return [];
	const docs = readFileSync(file,'utf8').split(/\r?\n(?:[ \t]*\r?\n|(?=[-*#] ))/).flatMap(part => {
		const body = flat(redact(part));
		return body && !/^#{1,6} |^---$/.test(body) ? [document(at,date ? 'daily' : 'memory',project,name,body)] : [];
	});
	if (facts.size >= 512) facts.delete(facts.keys().next().value!);
	facts.set(key,{size:stat.size,time:stat.mtimeMs,docs});
	return docs;
}
/** Extra roots mirror memory/{MEMORY.md,daily/,projects/<name>/MEMORY.md}. The active
 * project also keeps its original .pi/memory in the working folder or main checkout. */
export function corpus(agent: string, lines: PastLine[], env: NodeJS.ProcessEnv = {}, own = '', cwd?: string) {
	const docs = lines.map(asDoc), seen = new Set<string>();
	const add = (file:string, project:string, name:string, date?:string) => {
		for (const doc of notes(file,project,name,date)) {
			const key = `${project}:${name}:${doc.body}`;
			if (!seen.has(key)) { docs.push(doc); seen.add(key); }
		}
	};
	const roots = new Set([join(agent,'memory'),env.PI_MEMORY_DIR,...(env.SB_PAST_MEMORY_DIRS ?? '').split(delimiter)]);
	for (const root of roots) if (root) {
		add(join(root,'MEMORY.md'),'-','MEMORY.md');
		if (own && !/[\\/]/.test(own) && own !== '..') add(join(root,'projects',own,'MEMORY.md'),own,'project/MEMORY.md');
		const dir = join(root,'daily');
		for (const file of files(dir,/^\d{4}-\d\d-\d\d\.md$/)) add(join(dir,file),'-',file,file.slice(0,10));
	}
	if (cwd) for (const root of new Set([cwd,repoRoot(cwd)])) add(join(root,'.pi','memory','MEMORY.md'),own,'project/MEMORY.md');
	return docs;
}
const wordsOf = (q:string) => [...new Set(q.toLowerCase().split(/\s+/).map(w => w.replace(/^[`'"(（「]+|[`'")）」,，。?？:：;；]+$/g,'')).filter(w => /[\p{L}\d]/u.test(w)))].slice(0,64);
const identifier = (word:string) => /^(?:[a-z][\w-]*-\d+|[\w-]+(?:\.[\w-]+){2,}|[\da-f]{8,}|\S+@\S+|\S*\/\S+)$/.test(word);
/** Ignore missing terms. Specific identifiers outrank incidental matches on prose. */
export function rank(docs: Document[], q: Query, own: string, now: number) {
	const words = wordsOf(q.query), project = q.project || own;
	const hits = new Map<Document, { score: number; best: number; index: number; count:number }>();
	const since = q.days === undefined ? 0 : now - q.days * 86_400_000;
	const scope = docs.filter(d => (q.days === undefined || (d.kind !== 'memory' && d.at >= since)) && (!q.kinds || q.kinds.includes(d.kind)) && (!q.project || d.project === '-' || d.project === q.project));
	let total = 0;
	for (const word of words) {
		const matches = scope.filter(d => d.lower.includes(word));
		if (!matches.length) continue;
		const weight = (1 + Math.log((scope.length+1)/(matches.length+1))) * (identifier(word) ? 3 : 1);
		total += weight;
		for (const d of matches) {
			const h = hits.get(d) ?? {score:0,best:0,index:0,count:0};
			h.score += weight; h.count++;
			if (weight > h.best) { h.best = weight; h.index = d.lower.indexOf(word); }
			hits.set(d,h);
		}
	}
	const found = [];
	for (const [doc,h] of hits) {
		// Group near-equal relevance before comparing dates: a short superseded decision
		// must not outrank its replacement. Buckets keep this ordering transitive.
		const score = Math.round(100 * (h.score / total + (doc.project === project ? .10 : 0) + (doc.kind === 'memory' ? .08 : 0)));
		found.push({doc,score,index:h.index,matched:h.count,weak:h.score < total*.6 || h.count*2 < words.length});
	}
	return found.sort((a,b) => b.score-a.score || b.matched-a.matched || b.doc.at-a.doc.at || a.doc.body.length-b.doc.body.length);
}
export function render(found: ReturnType<typeof rank>, limit = 5) {
	// Reserve each source's header before sharing the remaining bytes among the snippets.
	const picks: { head: string; body: string; index: number; answer: boolean }[] = [];
	let left = 2047;
	for (const {doc:d,index,weak} of found) {
		if (picks.length >= limit) break;
		const date = d.kind === 'memory' ? '' : `${day(d.at)} `;
		const head = `${picks.length ? '\n' : ''}${date}${d.kind} ${d.project} ${d.session}${weak ? ' [weak]' : ''}: `;
		const cost = Buffer.byteLength(head);
		if (left - cost < 32 * (picks.length + 1)) break;
		picks.push({head,body:d.body,index,answer:d.kind === 'answer'}); left -= cost;
	}
	return picks.map(({head,body,index,answer}, i) => {
		let bytes = Math.floor(left / (picks.length - i));
		const focus = index < body.length ? index : 0;
		const start = Buffer.byteLength(body.slice(0,focus)) > bytes * .7 || focus > 240 ? Math.max(0,focus-Math.min(100,Math.floor(bytes/8))) : 0;
		// Even when the matching word is at the end of a long question, show the reply first.
		const intro = answer && start ? body.slice(0, Math.min(start, Math.floor(bytes/10), 60)).replace(/[\uD800-\uDBFF]$/, '') : '';
		let snippet = '';
		for (const ch of intro + (start ? '…' : '') + body.slice(start,start+300-intro.length).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'')) {
			bytes -= Buffer.byteLength(ch); if (bytes < 0) break; snippet += ch;
		}
		left -= Buffer.byteLength(snippet);
		return head + snippet;
	}).join('') || 'No matching past entries.';
}

// Cache decoded matches, not years of parsed rows. A new query scans the text for candidate
// lines first. Normalized JSON is one line per entry; parsing verifies every candidate.
interface Month { time:number; size:number; bytes:Buffer; rows:Map<number,PastLine>; ascii?:string }
const cache = new Map<string,Month>();
function candidates(path:string, words:string[]) {
	const stat = statSync(path), previous = cache.get(path);
	const page: Month = previous && previous.time === stat.mtimeMs && previous.size === stat.size ? previous : {time:stat.mtimeMs,size:stat.size,bytes:readFileSync(path),rows:new Map()};
	cache.delete(path); cache.set(path,page);
	if (cache.size>3) cache.delete(cache.keys().next().value!);
	const rows = new Map<number,PastLine>(), {bytes} = page;
	function take(at:number) {
		const start = bytes.lastIndexOf(10,at)+1, end = bytes.indexOf(10,at), next = end < 0 ? bytes.length : end+1;
		const row = page.rows.get(start) ?? parseLine(bytes.toString('utf8',start,next));
		if (row) { rows.set(start,row); page.rows.set(start,row); }
		return next;
	}
	// A case-invariant part of an identifier (or a Chinese word) is enough to find
	// candidate byte offsets. Avoid decoding a whole month to UTF-16 to locate one ticket.
	for (const word of words) {
		const exact = word.match(/[\d\p{Script=Han}._/-]{3,}/gu)?.sort((a,b) => b.length-a.length)[0];
		if (exact || word.toUpperCase() === word) {
			const needle = Buffer.from(exact || word);
			for (let at = bytes.indexOf(needle); at >= 0; at = bytes.indexOf(needle,take(at))) { /* skip matched line */ }
		} else {
			// Latin-1 is a one-to-one view of the bytes so offsets still locate the JSON line.
			const needle = Buffer.from(word).toString('latin1').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
			const match = new RegExp(needle,'gi');
			page.ascii ??= bytes.toString('latin1');
			for (let m; (m = match.exec(page.ascii));) match.lastIndex = take(m.index);
		}
	}
	return rows.values();
}
function earlier(state:string) {
	const path = join(state,'past','earlier.log'), moved = new Map<string,number>();
	if (statSync(path,{throwIfNoEntry:false})) for (const line of readFileSync(path,'utf8').split('\n')) {
		try { const [key,,at] = JSON.parse(line); if (typeof key === 'string' && Number.isFinite(at)) moved.set(key,at); } catch { /* incomplete marker */ }
	}
	return moved;
}
export function findPast(state:string, env:NodeJS.ProcessEnv, q:Query, own:string, now:number, cwd?:string) {
	const words = wordsOf(q.query);
	if (!words.length) return 'No matching past entries.';
	const docs = corpus(agentDir(env),[],env,own,cwd), rows = new Map<string,PastLine>(), moved = earlier(state);
	const paths = months(state), limit = q.limit ?? 5;
	for (const path of paths) {
		for (const r of candidates(path,words)) {
			const key = keyOf(r), correction = moved.get(key);
			if (correction !== undefined && r.at > correction) continue;
			if ((rows.get(key)?.at ?? Infinity) > r.at) rows.set(key,r);
		}
		if (rows.size >= limit) {
			const hits = rank([...rows.values()].map(asDoc),q,own,now);
			// A common word may fill five slots before we reach the month containing a ticket.
			if (hits.length >= limit && hits.slice(0,limit).every(h => h.matched === words.length)) break;
		}
	}
	return render(rank(docs.concat([...rows.values()].map(asDoc)),q,own,now),limit);
}

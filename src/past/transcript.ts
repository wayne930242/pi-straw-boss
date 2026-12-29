import { createReadStream } from 'node:fs';
import { ledgerSteps } from '../todo/replay.ts';
import { answered, completed, keyOf, object, type PastLine, projectName, type Source, string, wrapped } from './line.ts';

/** Skip ordinary messages before decoding them. A session can be hundreds of MB. */
async function* entries(path: string, measure: boolean) {
	let tail: Buffer = Buffer.alloc(0);
	for await (const chunk of createReadStream(path, { highWaterMark: 512 * 1024 })) {
		const buf: Buffer = tail.length ? Buffer.concat([tail, chunk]) : chunk;
		let start = 0, end: number;
		while ((end = buf.indexOf(10, start)) >= 0) {
			const row = buf.subarray(start, end); start = end + 1;
			const head = row.subarray(0, 512);
			if (head.includes('"type":"message"')) {
				if (head.includes('"role":"toolResult"')) {
					if (!head.includes('"boss_wrap"') && !head.includes('"ask_user_question"') && !head.includes('"boss_wait_ask"') && !head.includes('"call_tower"')) continue;
				} else if (!head.includes('"role":"assistant"') || !row.includes('"boss_wrap"') && !row.includes('"call_tower"') && !(measure && row.includes('"memory_search"'))) continue;
			}
			if (!head.includes('"session"') && !head.includes('"session_info"') && !head.includes('"customType"') && !head.includes('"message"')) continue;
			try { const e: unknown = JSON.parse(row.toString()); if (object(e)) yield e; } catch { /* not a complete pi entry */ }
		}
		tail = buf.subarray(start);
	}
}

function* dialogs(source: Source, m: Record<string, unknown>, id: string) {
	const d = m.details;
	if (!object(d) || d.cancelled || d.canceled || d.ruled) return;
	if (m.toolName === 'ask_user_question' && Array.isArray(d.answers)) {
		for (const [i, a] of d.answers.entries()) {
			if (!object(a) || !string(a.question)) continue;
			const values = [...(Array.isArray(a.selected) ? a.selected.map(string) : []), string(a.answer), string(a.notes)];
			yield answered(source, `${id}:${a.questionIndex ?? i}`, string(a.question), values.filter(Boolean).join('; '));
		}
	}
	if (m.toolName === 'boss_wait_ask' && d.answered === true && Array.isArray(m.content)) {
		for (const part of m.content) if (object(part) && part.type === 'text') {
			for (const line of string(part.text).split('\n')) {
				const match = /^(W\d+): (the boss chose ".*?"|the boss replied to the tower: ".*?"|skipped by the boss(?:[: ]+".*?")?|the boss did it \(.*?\))(?: \(then:|;|$)/.exec(line);
				if (match) yield answered(source, `${id}:${match[1]}`, match[1]!, match[2]!);
			}
		}
	}
}
const FORM = /^User (?:submitted a form in the HTML review pane:\n- |picked (?:"|none of the options)|reviewed "|updated the checklist(?: "|:))/;

/** A main's own ledger marks and role steers survive removal of its role file. A worker's
 * parent, a train, or a teammate's delegated session never qualifies by a copied list. */
export async function transcript(path: string, measureSince?: number) {
	const step = ledgerSteps(), rows = new Map<string, PastLine>(), queries: string[] = [];
	const source: Source = { session: '', project: '', name: '', at: 0 };
	const keep = (row?: PastLine) => { if (row && !rows.has(keyOf(row))) rows.set(keyOf(row), row); };
	const questions = new Map<string, string>();
	let main = false, wrap: { id: string; summary: string } | undefined;
	for await (const e of entries(path, measureSince !== undefined)) {
		if (e.type === 'session') {
			source.session = string(e.id); source.project = projectName(string(e.cwd));
			if (!source.session || !path.endsWith(`_${source.session}.jsonl`)) return;
			continue;
		}
		if (e.type === 'session_info' && typeof e.name === 'string') { source.name = e.name; continue; }
		source.at = Date.parse(string(e.timestamp));
		if (e.type === 'custom') {
			if (e.customType === 'straw-boss-claims') main = true;
			if (e.customType === 'straw-boss' && object(e.data)) {
				if (e.data.train || e.data.tower || string(e.data.openedBy).startsWith('link:')) return;
				if (e.data.duty || e.data.engaged || e.data.openedPane || e.data.wrapped) main = true;
				// A close can end pi before it writes the result. This is the same time as the live line.
				if (typeof e.data.wrapped === 'number' && wrap) {
					keep(wrapped({ ...source, at: e.data.wrapped }, wrap.summary));
					wrap = undefined;
				}
			}
			const ledger = step(e);
			if (!ledger) continue;
			if (ledger.parent) return;
			for (const task of ledger.tasks) {
				if (task.status !== 'completed' || typeof task.uid === 'string' && rows.has(keyOf({ kind: 'todo', uid: task.uid }))) continue;
				keep(completed(source, task));
			}
		} else if (e.type === 'custom_message') {
			if (e.customType === 'straw-boss' && object(e.details) && object(e.details.briefed) && e.details.briefed.name === 'main') main = true;
			if (e.customType === 'better-show' && FORM.test(string(e.content))) {
				const body = string(e.content), title = body.split('\n', 1)[0]!;
				keep(answered(source, string(e.id), title === body ? 'Form' : title, title === body ? body : body.slice(title.length + 1)));
			}
		} else if (e.type === 'message' && object(e.message)) {
			const m = e.message;
			if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) {
				if (!object(c) || c.type !== 'toolCall' || !object(c.arguments)) continue;
				if (c.name === 'boss_wrap' && string(c.id)) wrap = string(c.arguments.summary) ? { id: string(c.id), summary: string(c.arguments.summary) } : undefined;
				if (c.name === 'call_tower' && object(c.arguments.boss) && string(c.id)) questions.set(string(c.id), string(c.arguments.boss.question));
				if (measureSince !== undefined && source.at >= measureSince && c.name === 'memory_search' && string(c.arguments.query)) queries.push(string(c.arguments.query));
			}
			if (m.role !== 'toolResult') continue;
			if (m.toolName === 'boss_wrap' && wrap && m.toolCallId === wrap.id) {
				if (!m.isError && object(m.details) && m.details.wrapped === true) { main = true; keep(wrapped(source, wrap.summary)); }
				wrap = undefined;
			}
			if (m.isError) continue;
			if (m.toolName === 'call_tower' && object(m.details) && m.details.boss === 'answered' && Array.isArray(m.content)) {
				const question = questions.get(string(m.toolCallId));
				const text = object(m.content[0]) && string(m.content[0].text);
				const reply = text && /^The boss (?:answered|chose): ("(?:[^"\\]|\\.)*")\./.exec(text);
				if (question && reply) keep(answered(source, string(m.toolCallId), question, reply[1]!));
			}
			for (const row of dialogs(source, m, string(m.toolCallId) || string(e.id))) keep(row);
		}
	}
	if (main) return { rows: [...rows.values()], queries };
}

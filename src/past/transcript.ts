import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { ledgerSteps } from '../todo/replay.ts';
import { dialogLines, formAnswers, needLines, rememberCards, shown, textOf, waitLines } from './answers.ts';
import { answered, completed, formLine, keyOf, locationOf, object, type PastLine, type Source, string, wrapped } from './line.ts';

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
					if (!head.includes('"boss_wrap"') && !head.includes('"ask_user_question"') && !head.includes('"boss_wait_ask"') && !head.includes('"boss_rule"') && !head.includes('"call_tower"') && !head.includes('"board_read"') && !(head.includes('"todo"') && row.includes('«'))) continue;
				} else if (!head.includes('"role":"assistant"') || !row.includes('"boss_wrap"') && !row.includes('"call_tower"') && !row.includes('"show_doc"') && !(measure && row.includes('"memory_search"'))) continue;
			}
			if (!head.includes('"session"') && !head.includes('"session_info"') && !head.includes('"customType"') && !head.includes('"message"')) continue;
			try { const e: unknown = JSON.parse(row.toString()); if (object(e)) yield e; } catch { /* not a complete pi entry */ }
		}
		tail = buf.subarray(start);
	}
}

/** A main's own ledger marks and role steers survive removal of its role file. A worker's
 * parent, a train, or a teammate's delegated session never qualifies by a copied list. */
export async function transcript(path: string, measureSince?: number) {
	const step = ledgerSteps(), rows = new Map<string, PastLine>(), queries: string[] = [];
	const source: Source = { session: '', project: '', name: '', at: 0 };
	const keep = (row?: PastLine) => { if (row && (rows.get(keyOf(row))?.at ?? Infinity) > row.at) rows.set(keyOf(row), row); };
	const questions = new Map<string, string>(), cards = new Map<string,string>(), docs: string[] = [];
	let cwd = '', main = false, wrap: { id: string; summary: string } | undefined;
	for await (const e of entries(path, measureSince !== undefined)) {
		if (e.type === 'session') {
			source.session = string(e.id); cwd = string(e.cwd);
			if (!source.session || !path.endsWith(`_${source.session}.jsonl`)) return;
			Object.assign(source,locationOf(cwd));
			continue;
		}
		if (e.type === 'session_info' && typeof e.name === 'string') { source.name = e.name; continue; }
		source.at = Date.parse(string(e.timestamp));
		if (e.type === 'custom') {
			if (e.customType === 'straw-boss-claims') main = true;
			if (e.customType === 'straw-boss' && object(e.data)) {
				if (e.data.train || e.data.tower || string(e.data.openedBy).startsWith('link:')) return;
				if (e.data.duty || e.data.engaged || e.data.openedPane || e.data.wrapped) main = true;
				if (typeof e.data.wrapped === 'number' && wrap) {
					keep(wrapped({ ...source, at: e.data.wrapped }, wrap.summary));
					wrap = undefined;
				}
			}
			const ledger = step(e);
			if (!ledger) continue;
			if (ledger.parent) return;
			for (const task of ledger.tasks) {
				if (task.status !== 'completed' || typeof task.uid === 'string' && (rows.get(keyOf({ kind: 'todo', uid: task.uid }))?.at ?? Infinity) <= source.at) continue;
				keep(completed(source, task));
			}
		} else if (e.type === 'custom_message') {
			if (e.customType === 'straw-boss' && object(e.details) && object(e.details.briefed) && e.details.briefed.name === 'main') main = true;
			if (e.customType === 'straw-boss-cards') rememberCards(cards,e.details,textOf(e.content));
			if (e.customType === 'intercom_message') for (const answer of needLines(source,e.details)) keep(answer);
			if (e.customType === 'better-show') {
				const body = textOf(e.content), submitted = body.startsWith('User submitted a form');
				const answers = formAnswers(body, submitted ? shown(docs) : []);
				for (const [i, answer] of answers.entries()) keep(formLine(source, answer, body, submitted ? undefined : i));
			}
		} else if (e.type === 'message' && object(e.message)) {
			const m = e.message;
			if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) {
				if (!object(c) || c.type !== 'toolCall' || !object(c.arguments)) continue;
				if (c.name === 'show_doc' && Array.isArray(c.arguments.paths)) for (const p of c.arguments.paths) if (typeof p === 'string') docs.push(resolve(cwd,p));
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
			const id = string(m.toolCallId) || string(e.id);
			if (m.toolName === 'call_tower' && object(m.details) && m.details.boss === 'answered') {
				const question = questions.get(id), reply = /^The boss (?:answered|chose): ("(?:[^"\\]|\\.)*")\./.exec(textOf(m.content));
				if (question && reply) keep(answered(source,id,question,reply[1]!));
			}
			if (m.toolName === 'board_read' || m.toolName === 'call_tower' || m.toolName === 'boss_wait_ask' || m.toolName === 'todo') rememberCards(cards,m.details,textOf(m.content));
			if (m.toolName === 'boss_wait_ask') for (const row of waitLines(source,id,textOf(m.content),cards)) keep(row);
			if (m.toolName === 'boss_rule' && object(m.details) && /^R\d+$/.test(string(m.details.id))) {
				const named = string(m.details.id), rule = string(m.details.means) ? `${named} ${string(m.details.means)}` : named, first = textOf(m.content).split('\n', 1)[0]!, end = `He ended ${named}, everywhere.`;
				// Older results replaced the card line with the outcome when he ended the rule.
				if (first.startsWith(end)) keep(answered(source,id,rule,end));
				else {
					const card = /^(W\d+): /.exec(first)?.[1];
					if (card) for (const row of waitLines(source,id,first,new Map([[card,rule]]))) keep(row);
				}
			}
			if (m.toolName === 'ask_user_question') for (const row of dialogLines(source,id,m.details)) keep(row);
		}
	}
	if (main) return { rows: [...rows.values()], queries };
}

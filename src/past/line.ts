import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { secretShaped } from '../server/waitcard.ts';

export interface Source { at: number; session: string; name: string; project: string }
export interface PastLine extends Source {
	v: 1; kind: 'todo' | 'wrap' | 'answer' | 'rule'; title: string; text: string;
	result?: string; ticket?: string; uid?: string;
}
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const string = (v: unknown) => typeof v === 'string' ? v : '';
export const projectName = (cwd: string) => /(?:^|[\\/])\.herdr[\\/]worktrees[\\/]([^\\/]+)/.exec(cwd)?.[1] ?? basename(cwd);
export const digest = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24);
export const keyOf = (r: Pick<PastLine, 'kind' | 'uid'> & Partial<Source & { title: string }>) => JSON.stringify([r.kind, ...(r.uid ? [r.uid] : [r.session, r.title])]);
export const flat = (s: string) => s.replace(/[\s\p{Cc}]+/gu, ' ').trim();
const clip = (v: string, n: number) => flat(v).slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/** Project onto the stored fields before crossing either boundary (the inbox or the socket).
 * Check whole fields, not just their first 800 characters. Never turn a secret into a title. */
export function lineOf(value: unknown): PastLine | undefined {
	if (!object(value) || value.v !== 1 || typeof value.at !== 'number' || !(value.at >= 0 && value.at < 253402300800000)) return;
	const { at, kind } = value;
	if (kind !== 'todo' && kind !== 'wrap' && kind !== 'answer' && kind !== 'rule') return;
	const title = string(value.title), session = string(value.session), name = string(value.name), project = string(value.project);
	if (!session || !title.trim() || secretShaped(session)) return;
	const text = string(value.text), ticket = string(value.ticket), result = string(value.result), uid = string(value.uid);
	const hidden = [title, text, ticket, result, name, project, uid].some(s => s && secretShaped(s));
	return { v: 1, kind, at, session: clip(session, 160), name: hidden ? '' : clip(name, 128), project: secretShaped(project) ? '' : clip(project, 128),
		title: secretShaped(title) ? `[${kind}]` : clip(title, 300), text: hidden ? '' : clip(text, 800),
		...(uid && !secretShaped(uid) && { uid: clip(uid, 160) }), ...(!hidden && result && { result: clip(result, 300) }), ...(!hidden && ticket && { ticket: clip(ticket, 80) }) };
}

export function completed(source: Source, task: unknown) {
	if (!object(task) || task.status !== 'completed') return;
	const title = string(task.subject), meta = object(task.metadata) ? task.metadata : {};
	return lineOf({ ...source, v: 1, kind: 'todo', title, uid: task.uid, text: task.description, result: meta.result,
		ticket: string(meta.ticket) || title.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] });
}
export function wrapped(source: Source, summary: string) {
	return lineOf({ ...source, v: 1, kind: 'wrap', title: source.name || 'Wrap', text: summary, uid: digest(`${source.session}:${source.at}`) });
}
/** The dialog witness can supply the same stable entry id and question when live capture lands. */
export function answered(source: Source, id: string, question: string, answer: string) {
	if (!answer.trim()) return;
	return lineOf({ ...source, v: 1, kind: 'answer', title: question, text: answer, uid: id && digest(`${source.session}:${id}`) });
}

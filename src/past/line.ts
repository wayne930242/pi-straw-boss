import { createHash } from 'node:crypto';
import { basename, relative, sep } from 'node:path';
import { BASE64_RUN, SECRET } from '../boardauto.ts';
import { enclosingAppsDir, gitRoot, repoRoot } from '../train/appsconfig.ts';

export interface Source { at: number; session: string; name: string; project: string; app?: string }
export interface PastLine extends Source {
	v: 1; kind: 'todo' | 'wrap' | 'answer' | 'rule'; title: string; text: string;
	result?: string; ticket?: string; uid?: string;
}
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const string = (v: unknown) => typeof v === 'string' ? v : '';
export function locationOf(cwd: string) {
	const root = gitRoot(cwd), checkout = enclosingAppsDir(root) ?? root, main = repoRoot(checkout);
	// A pruned Herdr worktree no longer has a .git file; its path still names the project.
	const tree = /(?:^|[\\/])\.herdr[\\/]worktrees[\\/]([^\\/]+)[\\/][^\\/]+(?:[\\/]([^\\/]+))?/.exec(cwd);
	const project = tree && main === checkout ? tree[1]! : basename(main);
	const app = tree?.[2] ?? relative(checkout, cwd).split(sep)[0];
	return { project, ...(app && app !== project && { app }) };
}
export const projectName = (cwd: string) => locationOf(cwd).project;
export const digest = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 24);
export const keyOf = (r: Pick<PastLine, 'kind' | 'uid'> & Partial<Source & { title: string }>) => JSON.stringify([r.kind, ...(r.uid ? [r.uid] : [r.session, r.title])]);
export const flat = (s: string) => s.replace(/[\s\p{Cc}]+/gu, ' ').trim();
const named = SECRET.filter(re => !re.source.includes('[0-9a-fA-F]{32,}'));
/** The board hides paths and hashes. Here those identify the work, so redact the credential spans instead. */
export function redact(raw: string) {
	let s = raw.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '…')
		.replace(/\b(?:pass(?:word)?|pwd|secret|token|api[_-]?key)["']?\s*[=:]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s;,"']+)/giu, '…');
	for (const re of named) s = s.replace(re, '…');
	return s.replace(BASE64_RUN, run => /^[a-f\d-]+$/i.test(run) || run.startsWith('/') || /\/.*\//.test(run) || !(/[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run)) ? run : '…');
}
const clip = (v: string, n: number) => flat(redact(v)).slice(0, n).replace(/[\uD800-\uDBFF]$/, '');
export function lineOf(value: unknown): PastLine | undefined {
	if (!object(value) || value.v !== 1 || typeof value.at !== 'number' || !(value.at >= 0 && value.at < 253402300800000)) return;
	const { at, kind } = value;
	if (kind !== 'todo' && kind !== 'wrap' && kind !== 'answer' && kind !== 'rule') return;
	const title = clip(string(value.title), 300), session = clip(string(value.session), 160), app = clip(string(value.app), 128);
	if (!session || !title) return;
	const ticket = clip(string(value.ticket), 80), result = clip(string(value.result), 300), uid = clip(string(value.uid), 160);
	return { v: 1, kind, at, session, name: clip(string(value.name), 128), project: clip(string(value.project), 128), ...(app && { app }), title,
		text: clip(string(value.text), 800), ...(uid && { uid }), ...(result && { result }), ...(ticket && { ticket }) };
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
/** Shared with the live witness: dialog id is toolCallId:questionIndex; form id uses decoded content. */
export function answered(source: Source, id: string, question: string, answer: string) {
	if (!answer.trim()) return;
	return lineOf({ ...source, v: 1, kind: 'answer', title: question, text: answer, uid: digest(id) });
}
export function formLine(source: Source, { about, text }: {about?: string; text: string}) {
	return answered(source, JSON.stringify(['form', about ?? '', text]), about || 'Form', text);
}

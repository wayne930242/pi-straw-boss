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
const branch = /^(?:fix|feat|chore|release|docs|train|agent|test|refactor|perf|hotfix|build|ci)\//;
// A slash inside an opaque value is also a base64 character. Require path syntax,
// a conventional branch prefix, or the authority and path of a URL (not its query).
function reference(run: string, offset: number, input: string) {
	if (/^[a-f\d-]+$/i.test(run) || branch.test(run)) return true;
	const before = input.slice(0, offset).match(/[^\s<>"'`]*$/)?.[0] ?? '';
	if (/^https?:\/\/[^?&#]*$/i.test(before + run)) return true;
	if (before.includes('?') || before.includes('#')) return false;
	return /^(?:[a-z]:[\\/]|[~.]?\.?\/|\\\\|[\w.-]+\/[^\s]+\.\w{1,8}\b)/i.test(before + run + input.slice(offset + run.length, offset + run.length + 10).split(/\s/)[0]);
}
export const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** The board hides paths and hashes. Here those identify the work, so redact the credential spans instead. */
export function redact(raw: string) {
	let s = raw.replace(PRIVATE_KEY, '…')
		.replace(/\b(?:pass(?:word)?|pwd|secret|(?:access[_-]|refresh[_-])?token|api[_-]?key)["']?\s*[=:]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s;,"']+)/giu, '…');
	for (const re of named) s = s.replace(re, '…');
	return s.replace(BASE64_RUN, (run, offset: number) => !(/[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run)) || reference(run, offset, s) ? run : '…');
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
/** Shared with the live witness: dialog id is toolCallId:questionIndex. */
export function answered(source: Source, id: string, question: string, answer: string) {
	if (!answer.trim()) return;
	return lineOf({ ...source, v: 1, kind: 'answer', title: question, text: answer, uid: digest(id) });
}
/** A submitted form is one line. Other messages can contain multiple identical comments. */
export function formLine(source: Source, { about, text }: {about?: string; text: string}, message: string, index?: number) {
	const id = ['form', source.session, message, ...(index === undefined ? [] : [index])];
	return answered(source, JSON.stringify(id), about || 'Form', text);
}

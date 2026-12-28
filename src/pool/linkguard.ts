import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { line } from '../safetext.ts';
import { GUARD_EVENT, type LedgerChange, READY_EVENT } from '../todoledger.ts';
import { untilOf } from '../todo/deadline.ts';
import { parseLinks } from './links.ts';
import { isWords, namedRefusal, type NameWorld, wordsNaming } from './waitnames.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function validate(value: unknown): string | undefined {
	if (typeof value !== 'string' || parseLinks(value) !== 'invalid') return;
	// Only an explicit list gets here. Inside it, even a token the parser treats as prose is an error.
	const bad = value.trim().split(/\s+/).find(token => typeof parseLinks(token) !== 'object')!;
	const text = line(bad.slice(0, 101));
	const shown = text.length > 100 ? `${text.slice(0, 100)}…` : text;
	return `First bad link in waitsOn: ${JSON.stringify(shown)}. Use whitespace-separated links: car:<sha> (7–40 hex digits), wait:<12 lowercase hex digits>, train:<code> (e.g. 2026-12-09-a), ticket:<id>, release:<app>/<env>@<version>, todo:<session8>#<id>, todo:<uid> (t_…) or item:<p_id> (p_…). For plain text, start with a word without a link prefix.`;
}

function writtenWait(spec: Record<string, unknown>): unknown {
	if (spec.waitsOn !== undefined) return spec.waitsOn;
	if (isRecord(spec.metadata)) return spec.metadata.waitsOn;
}

/** A namespace validator also sees carried waits on import and unrelated edits. Only a guard sees what the call wrote. */
function check({ op, params, after }: LedgerChange): string | undefined {
	if (params.action === 'import') return;
	if (op === 'create') {
		for (const spec of Array.isArray(params.tasks) ? params.tasks : [params]) {
			if (!isRecord(spec)) continue;
			const reason = validate(writtenWait(spec));
			if (reason) return reason;
		}
	}
	if (op !== 'update' || typeof writtenWait(params) !== 'string') return;
	// Read the effective value: the top-level field overrides metadata, and completing or deleting clears both.
	const task = after.find(t => isRecord(t) && t.id === params.id);
	if (isRecord(task) && isRecord(task.metadata)) return validate(task.metadata.waitsOn);
}

interface BoxGuard { active(): boolean; now(): number; known(links: string[]): Promise<boolean> }
const NEED = 'waitsOn needs a link, or a name with `until` within 24 h. Waiting for the duty or anyone on its computer: call_tower {why: "blocked", message: "<what you need, from whom, by when>"}, then set waitsOn to the wait: link it returns.';
function boxCheck({op, params, after}: LedgerChange, box: BoxGuard) {
	if (params.action === 'import' || (op !== 'create' && op !== 'update')) return;
	const metadata = (spec: Record<string,unknown>) => isRecord(spec.metadata) ? spec.metadata : {};
	if (op === 'update' && writtenWait(params) === undefined && params.until === undefined && metadata(params).until === undefined) return;
	const writes = op === 'update' ? after.filter(t => isRecord(t) && t.id === params.id) : Array.isArray(params.tasks) ? params.tasks : [params];
	const links = new Set<string>();
	for (const spec of writes) {
		if (!isRecord(spec) || spec.status === 'completed' || spec.status === 'deleted') continue;
		const on = writtenWait(spec);
		const until = untilOf(spec.until !== undefined ? spec.until : metadata(spec).until);
		if (typeof on !== 'string' || !on.trim()) {
			if (op === 'update' && writtenWait(params) !== undefined && params.until === undefined && metadata(params).until === undefined) continue;
			if (until !== undefined && until > box.now() + 86400000) return NEED;
			continue;
		}
		// These two are events with a ledger witness, not prose or sb links.
		if (/^(?:monitor|loop):[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(on.trim())) continue;
		if (until !== undefined && until > box.now() && until <= box.now() + 86400000) continue;
		const parsed = parseLinks(on);
		if (!parsed || parsed === 'invalid') return NEED;
		for (const link of parsed.links) links.add(link);
	}
	if (links.size) return box.known([...links]).then(ok => ok ? undefined : `No open record for one or more links. ${NEED}`, () => NEED);
}

/** The waits a call wrote anew, each as the todo it leaves: what a guard judges of words. */
function wordsWritten({ op, params, before, after }: LedgerChange): Record<string, unknown>[] {
	if (params.action === 'import' || (op !== 'create' && op !== 'update')) return [];
	if (op === 'create') return (Array.isArray(params.tasks) ? params.tasks : [params]).flatMap(spec => isRecord(spec) && isWords(writtenWait(spec)) ? [{ subject: spec.subject, metadata: { ...(isRecord(spec.metadata) && spec.metadata), waitsOn: writtenWait(spec) } }] : []);
	if (!isWords(writtenWait(params))) return [];
	const find = (list: unknown[]) => list.find((t): t is Record<string, unknown> => isRecord(t) && t.id === params.id), task = find(after), was = find(before);
	const wait = (t?: Record<string, unknown>) => isRecord(t?.metadata) ? t.metadata.waitsOn : undefined;
	return task && wait(task) !== wait(was) ? [task] : [];
}
/** How often the same words are refused before they pass: the count and the tidy notice still name them, and no agent circles here. */
const TIMES = 2;
function nameCheck(world: () => NameWorld | undefined) {
	const refused = new Map<string, number>();
	return async (change: LedgerChange): Promise<string | undefined> => {
		const written = wordsWritten(change), known = written.length ? world() : undefined;
		for (const task of known ? written : []) {
			const words = String((task.metadata as Record<string, unknown>).waitsOn).trim(), times = refused.get(words) ?? 0;
			if (times >= TIMES) continue;
			// A file that does not read is no reason to keep a todo from being written.
			const named = await wordsNaming(task, known!).catch(() => []);
			if (!named.length) continue;
			refused.set(words, times + 1);
			return namedRefusal(named, written.length > 1 || Array.isArray(change.params.tasks) ? String(task.subject ?? '') : undefined);
		}
	};
}

/** The ledger may already be listening, or ask for registrations when it loads. `names`: what this session's words may name; none where a link would wake nobody. */
export function registerLinkGuard(events: Partial<ExtensionAPI['events']> | undefined, box?: BoxGuard, names?: () => NameWorld | undefined): void {
	const named = names && nameCheck(names);
	const guard = (change: LedgerChange) => {
		const no = check(change);
		if (no || !named || !wordsWritten(change).length) return no ?? (box?.active() ? boxCheck(change, box) : undefined);
		return named(change).then(reason => reason ?? (box?.active() ? boxCheck(change, box) : undefined));
	};
	const register = () => events?.emit?.(GUARD_EVENT, { v: 1, id: 'sb-wait-links', imports: true, moves: true, check: guard });
	register();
	events?.on?.(READY_EVENT, data => {
		if (isRecord(data) && data.v === 1) register();
	});
}

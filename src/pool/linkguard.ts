import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { line } from '../safetext.ts';
import { GUARD_EVENT, type LedgerChange, READY_EVENT } from '../todoledger.ts';
import { untilOf } from '../todo/deadline.ts';
import { parseLinks } from './links.ts';
import { circleText, circleThrough, waitGraph } from './waitcircle.ts';
import { waitIndexer } from './waitindex.ts';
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
function nameCheck() {
	const refused = new Map<string, number>();
	return async (change: LedgerChange, written: Record<string, unknown>[], world: NameWorld): Promise<string | undefined> => {
		const said: string[] = [];
		for (const task of written) {
			const words = String((task.metadata as Record<string, unknown>).waitsOn).trim(), times = refused.get(words) ?? 0;
			if (times >= TIMES) continue;
			// A file that does not read is no reason to keep a todo from being written.
			const named = await wordsNaming(task, world).catch(() => []);
			if (!named.length) continue;
			refused.set(words, times + 1);
			said.push(namedRefusal(named, written.length > 1 || Array.isArray(change.params.tasks) ? String(task.subject ?? '') : undefined));
		}
		return said.length ? said.join('\n') : undefined; // a batch hears of all its words at once
	};
}

/** The open todos of a call whose `waitsOn` links or prerequisites it wrote: the only ones it can close a circle with. */
function edgesWritten({ op, params, before, after }: LedgerChange): Record<string, unknown>[] {
	if (params.action === 'import' || (op !== 'create' && op !== 'update')) return [];
	const wait = (t: unknown) => isRecord(t) && isRecord(t.metadata) ? t.metadata.waitsOn : undefined, blocked = (t: unknown) => JSON.stringify(isRecord(t) ? t.blockedBy ?? [] : []);
	const was = new Map(before.filter(isRecord).map(t => [t.id, t]));
	return after.filter(isRecord).filter(t => (t.status === 'pending' || t.status === 'in_progress') && ((typeof parseLinks(wait(t)) === 'object' && wait(t) !== wait(was.get(t.id))) || (blocked(t) !== '[]' && blocked(t) !== blocked(was.get(t.id)))));
}
/** Why the write is refused: it closes a circle, through this list, other mains' todos, pool items or cars. */
function circleRefusal(change: LedgerChange, written: Record<string, unknown>[], world: NameWorld): string | undefined {
	try {
		// Prerequisites alone name nothing in the pool, which is the slow read.
		const links = written.some(t => isRecord(t.metadata) && typeof parseLinks(t.metadata.waitsOn) === 'object');
		const others = [...world.caps().filter(c => c.session !== world.me), ...world.parked()], items = links ? world.items() : [];
		const graphOf = (tasks: unknown[]) => waitGraph([...others, { v: 1, session: world.me, updated: 0, open: 0, ready: [], doing: [], ...waitIndexer()({ tasks }) }], items, world.carTodo);
		// Only an edge this call adds closes a circle. One that stood before is cut link by link.
		const was = graphOf(change.before), now = graphOf(change.after);
		const circle = written.map(t => { const key = `${world.me}#${String(t.id)}`, had = new Set((was.edges.get(key) ?? []).map(e => e.to)); return circleThrough(now, key, to => !had.has(to)); }).find(Boolean);
		return circle && `This closes a circle: ${circleText(circle, world.me)}. Each waits for the next, so none can end. Wait for something outside the circle, or have one of the other waits cut first.`;
	} catch { return; } // a file that does not read keeps no todo from being written: the server's look finds the circle
}

/** The ledger may already be listening, or ask for registrations when it loads. `names`: what this session's words may name; none where a link would wake nobody. */
export function registerLinkGuard(events: Partial<ExtensionAPI['events']> | undefined, box?: BoxGuard, names?: () => NameWorld | undefined): void {
	const named = nameCheck(), rest = (change: LedgerChange) => box?.active() ? boxCheck(change, box) : undefined;
	const guard = (change: LedgerChange) => {
		const bad = check(change), written = bad || !names ? [] : wordsWritten(change), edges = bad || !names ? [] : edgesWritten(change), world = written.length || edges.length ? names?.() : undefined;
		const no = bad ?? (world && edges.length ? circleRefusal(change, edges, world) : undefined);
		return no ?? (world && written.length ? named(change, written, world).then(reason => reason ?? rest(change)) : rest(change));
	};
	const register = () => events?.emit?.(GUARD_EVENT, { v: 1, id: 'sb-wait-links', imports: true, moves: true, check: guard });
	register();
	events?.on?.(READY_EVENT, data => {
		if (isRecord(data) && data.v === 1) register();
	});
}

import { poolHelp } from '../toolhelp.ts';
import { Type } from 'typebox';
import type { Kit } from '../state.ts';
import { ledgerList } from '../forkimport.ts';
import { parseLinks } from './links.ts';
import { postTask } from './post.ts';
import { holdsFor } from './lineage.ts';
import { isItemId, poolEnabled, poolKey, poolLinks, readItem, updateItem } from './store.ts';
import { edgeRefusal } from './waitguard.ts';
import { withHistory } from './rule.ts';
import { queueStamp, untilInput, timeBlocked } from './timeblock.ts';
import { itemWaits, waitFields, waitStarts, waitStates } from './waits.ts';

type Params = Record<string, unknown>;
interface Task { id?: unknown; status?: unknown; metadata?: unknown }
const mark = (t: Task) => (t.metadata as { pool?: { key?: unknown; item?: unknown; claim?: unknown } } | undefined)?.pool;
const open = (t: Task) => t.status === 'pending' || t.status === 'in_progress';
export const postWhat=(v:unknown):string=>{if(typeof v!=='string'||!v.trim()||/[\r\n]/.test(v)||Array.from(v).length>120)throw new Error('what is one line of at most 120 characters');return v;};

/** The tools take one token per element. Only the legacy `after` spelling accepts bare ids. */
function linkInput(p: Params): string[] | undefined {
	if (p.after !== undefined && p.waitsOn !== undefined) throw new Error('give after or waitsOn, not both');
	const raw = p.after !== undefined ? p.after : p.waitsOn;
	if (raw === undefined) return;
	if (!Array.isArray(raw)) throw new Error('waitsOn lists link tokens');
	const links = new Set<string>();
	for (const value of raw) {
		const token = p.after !== undefined && isItemId(value) ? `item:${value}` : value;
		const parsed = typeof token === 'string' && !/\s/.test(token) && parseLinks(token);
		if (!parsed || parsed === 'invalid' || (p.after !== undefined && !token.startsWith('item:'))) {
			throw new Error(`Invalid link in ${p.after !== undefined ? 'after' : 'waitsOn'}: ${JSON.stringify(value)?.slice(0, 100)}. Use car:, train:, ticket:, release:, todo: or item: links.`);
		}
		links.add(parsed.links[0]!);
	}
	return [...links];
}

function checkEdges(dir: string, key: string, links: string[], item?: string) {
	const no = edgeRefusal(dir, key, links, item);
	if (no) throw new Error(no);
}

export function postWaits(dir: string, key: string, p: Params, now: number) {
	const waitsOn = linkInput(p), until = untilInput(p.until, now);
	if (waitsOn) checkEdges(dir, key, waitsOn);
	return { waitsOn, until: timeBlocked(until, now) ? until : undefined };
}

/** Fresh work directed off-device must be ready before posting. A move, already tombstoned, stays here when blocked. */
export function checkPushWaits(dir: string, key: string, waits: ReturnType<typeof postWaits>, now: number) {
	const link = waits.waitsOn?.length ? poolLinks(dir, key) : undefined;
	if (timeBlocked(waits.until, now) || waits.waitsOn?.some(l => link?.(l) !== 'landed')) throw new Error('blocked: post without device, or post when due');
}

export function poolWait(dir: string, key: string, session: string, tasks: readonly Task[], p: Params, now = Date.now()) {
	const until = untilInput(p.until, now), item = String(p.item ?? ''), links = linkInput(p);
	if (links === undefined && until === undefined) throw new Error('wait needs waitsOn or until');
	const update = (id: unknown) => JSON.stringify({ action: 'update', id, ...(links && { waitsOn: links.join(' ') || null }),
		...(until !== undefined && { until: timeBlocked(until, now) ? new Date(until).toISOString() : null }) });
	if (/^#[1-9]\d*$/.test(item)) {
		const id = Number(item.slice(1)), todo = tasks.find(t => t.id === id && open(t));
		if (!todo) throw new Error('wait names an open todo of this session');
		const pool = mark(todo);
		if (links && typeof pool?.key === 'string' && typeof pool.item === 'string') checkEdges(dir, pool.key, links, pool.item);
		return { text: `Set your wait with todo ${update(id)}.`, details: { item, links: links ?? [] } };
	}
	if (links) checkEdges(dir, key, links, item);
	// Only the current holder's imported copy is writable, and only through the ledger (§4).
	const held = readItem(dir, key, item);
	if (held?.state === 'claimed' && held.claim && (held.posted.by === `session:${session}` || holdsFor(dir, held.claim.by, session))) {
		if (held.claim.imported === undefined) throw new Error('import the claim first: a held item waits in its holder\'s todo');
		const todo = tasks.find(t => {
			const pool = mark(t);
			return open(t) && pool?.item === item && pool.key === key && pool.claim === held.claim!.n;
		});
		if (!todo || !holdsFor(dir, held.claim.by, session)) throw new Error(`${item} is held: its holder sets the wait on its todo`);
		return { text: `${item} is held as your todo #${String(todo.id)}: set the wait there with todo ${update(todo.id)}.`, details: { item, todo: todo.id } };
	}
	const saved = updateItem(dir, key, item, undefined, it => {
		if (it.posted.by !== `session:${session}` && !(it.claim && holdsFor(dir, it.claim.by, session))) throw new Error('only the poster or holder sets a wait');
		if (it.state !== 'open') throw new Error(`item is ${it.state}`);
		const added = links?.filter(l => l.startsWith('ticket:') && !itemWaits(it).includes(l));
		const history = added?.length ? withHistory(it, { at: now, what: 'ticket wait', by: session, why: added.join(' ') }) : it.history;
		const waitSince = links ? waitStarts(links, it.waitSince, { before: itemWaits(it), now }) : it.waitSince;
		const next = { ...it, history, waitSince, ...(links && waitFields(links, it.reached)) };
		if (until === undefined) return next;
		if (!timeBlocked(until, now)) return { ...next, until: undefined, ...queueStamp(it, now) };
		if (it.until === until) return next;
		return { ...next, until, promotion: { ...it.promotion, parkedAt: now },
			history: withHistory(next, { at: now, what: `until ${new Date(until).toISOString()}`, by: session }) };
	});
	if (!saved) throw new Error('no such pool item');
	return { text: `Set the wait on ${item}.`, details: { item, links: waitStates(saved, poolLinks(dir, key)) } };
}

export function registerChildPool(kit: Kit) {
	const { pi, guiDir, cfg } = kit;
	pi.registerTool({ name: 'pool', label: 'pool', description: 'Post short work or set a wait on your item or #todo. Only a tab main claims. help: topic = action.',
		parameters: Type.Object({ action: Type.Union([Type.Literal('post'), Type.Literal('wait'), Type.Literal('help')]), topic: Type.Optional(Type.String()), until: Type.Optional(Type.String()), what: Type.Optional(Type.String({maxLength:120})), item: Type.Optional(Type.String()), waitsOn: Type.Optional(Type.Array(Type.String())) }),
		execute: async (_id, p, _signal, _progress, ctx) => {
			if (p.action === 'help') return { content: [{ type: 'text', text: poolHelp('child', p.topic) }], details: undefined };
			if (!poolEnabled(guiDir) || cfg.env.STRAW_BOSS_RUN_NONCE) throw new Error('pool unavailable in this session');
			const session = ctx.sessionManager.getSessionId(), { key, project } = poolKey(ctx.cwd), now = cfg.now();
			if (!session) throw new Error('missing session id');
			if (p.action !== 'post' && p.action !== 'wait') throw new Error('only a tab main claims pool items');
			const result = p.action === 'post' ? (() => {
				const it = postTask(guiDir, { subject: postWhat(p.what) }, { project, by: `session:${session}`, name: pi.getSessionName(), now, ...postWaits(guiDir, key, p, now), aim: ctx.cwd });
				return { text: `Posted ${it.id}.`, details: { items: [it.id] } };
			})() : poolWait(guiDir, key, session, ledgerList(ctx.sessionManager.getBranch())?.tasks ?? [], p, now);
			return { content: [{ type: 'text', text: result.text }], details: result.details };
		} });
}

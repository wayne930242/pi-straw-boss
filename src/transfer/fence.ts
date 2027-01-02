import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InputEvent } from '@earendil-works/pi-coding-agent';
import { ENTRY, type Kit, type Rotation, type Saved } from '../state.ts';
import type { Address, HostAttempt, Inventory } from './participants.ts';

export interface LiveAttempt extends HostAttempt, Inventory { handoff: string; monitor: boolean; pane: string; tab: string; workspace: string }
export interface Bound extends LiveAttempt { to: Address; rotation: Rotation }
interface Ticket { a: LiveAttempt; inputs: Pick<InputEvent, 'text' | 'images'>[]; bound?: Bound }
// Pi reloads the extension between shutdown and setup. Only setup can bind a ticket; disk records can deny, never confer control.
const SLOT = Symbol.for('pi-straw-boss/rotation-fence/v1');
const tickets = () => ((globalThis as unknown as Record<symbol, Map<string, Ticket> | undefined>)[SLOT] ??= new Map());
const directory = (dir: string) => join(dir, 'rotation-recovery');
const pathOf = (dir: string, file: string) => join(directory(dir), `${createHash('sha256').update(file).digest('hex')}.json`);
export function notice(a: LiveAttempt, target?: string) {
	return `Rotation recovery only: ${a.transferId} from ${a.from.id} (${a.from.file}) to ${target ?? 'this pane ' + a.pane}. Last confirmed owner: ${a.from.id} before replacement. Handoff: ${a.handoff}. Tasks: ${a.count}; children: ${a.runs.map(r => r.id).join(', ') || 'none'}; monitor/loop custody: ${a.monitor ? 'required' : 'none'}. Keep both records. Do not direct work or replay commands. If verification fails, notify the tower and request operator intervention.`;
}
function persist(dir: string, file: string, a: LiveAttempt, target?: string, to?: string, confirmed = false) {
	mkdirSync(directory(dir), { recursive: true, mode: 0o700 });
	const path = pathOf(dir, file), tmp = `${path}.${randomUUID()}.tmp`;
	const text = confirmed ? `Rotation ${a.transferId} completed. Last confirmed owner: ${to} (${target}). This source is retired. Do not replay commands.` : notice(a, target);
	writeFileSync(tmp, JSON.stringify({ a, target, to, notice: text }), { flag: 'wx', mode: 0o600, flush: true });
	renameSync(tmp, path);
}
function readFence(dir: string, file: string) {
	try {
		const data = JSON.parse(readFileSync(pathOf(dir, file), 'utf8')) as { notice?: string; a?: LiveAttempt };
		if (typeof data.notice === 'string' && data.notice && data.a?.transferId) return { reason: data.notice, id: data.a.transferId, durable: true as const };
	} catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; }
	return { reason: 'Rotation recovery record unreadable. Keep both sessions and notify the tower.', durable: true as const };
}
/** The session a live rotation of this session file goes to, from the moment it has an id: the role record names it only once the new session was accepted. */
export function heirOfRotation(dir: string, file: string | undefined): string | undefined {
	if (!file) return undefined;
	try { const { to } = JSON.parse(readFileSync(pathOf(dir, file), 'utf8')) as { to?: unknown }; return typeof to === 'string' ? to : undefined; } catch { return undefined; }
}
export function reserve(k: Kit, a: LiveAttempt) {
	const { s, guiDir } = k;
	if (s.fence || tickets().has(a.transferId) || readFence(guiDir, a.from.file)) throw new Error('Unresolved rotation recovery');
	persist(guiDir, a.from.file, a);
	const ticket: Ticket = { a, inputs: [] };
	tickets().set(a.transferId, ticket);
	s.fence = { id: a.transferId, reason: notice(a), durable: true, receiving: false };
	return ticket;
}
export function targetRecord(dir: string, a: LiveAttempt, file: string, id?: string) {
	if (file === a.from.file) throw new Error('Rotation target is the source');
	const previous = readFence(dir, file);
	if (previous && previous.id !== a.transferId) throw new Error('Another rotation owns this destination');
	persist(dir, file, a, file, id);
	persist(dir, a.from.file, a, file, id);
}
export function ticketFor(id: string) { return tickets().get(id); }
function accepted(file: string, id: string, a: LiveAttempt) {
	if (!existsSync(file)) return false;
	try {
		const [header, ...rows] = readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
		if (header.type !== 'session' || header.id !== id || header.parentSession !== a.from.file) return false;
		let seeded = false;
		for (const row of rows) if (row.type === 'custom' && row.customType === ENTRY) {
			if (row.data?.rotation?.transferId === a.transferId && row.data.rotation.to === id) seeded = true;
			if (seeded && row.data?.rotation === null && row.data.acceptedRotation === a.transferId) return true;
		}
	} catch { /* An unreadable journal is not confirmation. */ }
	return false;
}
export function release(k: Kit, a: LiveAttempt, owner: Address, waking = false) {
	const { s, guiDir, pi } = k;
	const ticket = ticketFor(a.transferId);
	if (!ticket || s.fence?.id !== a.transferId || readFence(guiDir, owner.file)?.id !== a.transferId) throw new Error('Rotation fence changed');
	// A failed retirement write must leave the entire input queue untouched. A failed send keeps only the unsent suffix.
	if (owner.id !== a.from.id) persist(guiDir, a.from.file, a, owner.file, owner.id, true);
	const busy = waking || ticket.inputs.length > 0;
	// Pi treats the run as busy while before_agent_start waits. These non-triggering messages flush ahead of the wake.
	while (ticket.inputs.length) {
		const input = ticket.inputs[0]!;
		const content = [{ type: 'text' as const, text: input.text }, ...(input.images ?? [])];
		if (waking) pi.sendMessage({ customType: 'straw-boss-rotation-user-input', content, display: true }, { triggerTurn: false });
		else pi.sendUserMessage(content, { deliverAs: 'steer', expandPromptTemplates: false });
		ticket.inputs.shift();
	}
	if (owner.id === a.from.id) unlinkSync(pathOf(guiDir, owner.file));
	tickets().delete(a.transferId);
	s.fence = undefined;
	return busy;
}
/** The ledger seed alone is not proof of sb's completed activation. */
export function confirmJournal({ pi, guiDir }: Kit, a: Bound) {
	let pending = true;
	const flushed = () => {
		if (!pending || !accepted(a.to.file, a.to.id, a)) return;
		if (readFence(guiDir, a.to.file)?.id === a.transferId) unlinkSync(pathOf(guiDir, a.to.file));
		pending = false;
	};
	flushed();
	if (pending) { pi.on('message_end', flushed); pi.on('agent_settled', flushed); }
}

/** Install before other tool guards. A wake from a partial claim cannot run a tool, including a nested call. */
export function registerRotationFence({ pi, s, guiDir, me }: Kit) {
	// Claim restores timers and records completions. Keep their notices in the monitor outbox until release drains user input.
	pi.events.on('todo-monitor:before-delivery', raw => {
		const q = raw as { v?: unknown; sessionId?: unknown; defer?: boolean } | null;
		if (s.fence?.durable && q?.v === 1 && q.sessionId && q.sessionId === me()) q.defer = true;
	});
	pi.on('session_start', (event, ctx) => {
		const sm = ctx.sessionManager, file = sm.getSessionFile();
		const saved: Saved = Object.assign({}, ...sm.getBranch().flatMap(e => e.type === 'custom' && e.customType === ENTRY ? [e.data] : []));
		const id = saved.rotation?.transferId ?? saved.pendingRotation?.transferId;
		s.fence = (file && readFence(guiDir, file)) || (id ? { id, reason: `Rotation recovery only: ${id}. Check MonitorList and LoopList. Do not direct work.` } : undefined);
		const bound = id && ticketFor(id)?.bound;
		if (s.fence && bound && event.reason === 'new' && bound.to.id === sm.getSessionId() && bound.to.file === file && event.previousSessionFile === bound.from.file) s.fence.receiving = true;
		if (s.fence) ctx.ui?.notify?.(s.fence.reason, 'warning');
		if (event.reason === 'reload' && s.fence?.id) {
			const ticket = ticketFor(s.fence.id), owner = ticket?.bound?.to ?? ticket?.a.from;
			if (ticket && owner?.file === file && owner?.id === sm.getSessionId()) {
				if (ticket.inputs.length) ctx.ui?.notify?.(`${ticket.inputs.length} held input(s) were not sent because the session reloaded. Resubmit them after ownership is verified.`, 'warning');
				tickets().delete(s.fence.id);
			}
		}
	});
	pi.on('before_agent_start', async (_, ctx) => {
		const fence = s.fence;
		if (!fence?.receiving) return;
		fence.starting = true;
		try {
			await (fence.barrier ?? fence.retry?.());
			// Pi observes abort at agent_start, before its first request. The wake remains in the journal, not replayed.
			if (s.fence === fence) ctx.abort();
		} finally { delete fence.starting; }
	});
	pi.on('tool_call', () => s.fence ? { block: true, reason: s.fence.reason } : undefined);
	pi.on('session_before_fork', () => s.fence ? { cancel: true } : undefined);
	pi.on('session_before_tree', () => s.fence ? { cancel: true } : undefined);
	pi.on('session_before_switch', (e, ctx) => {
		if (!s.fence) return;
		const permit = s.fence.switching;
		delete s.fence.switching;
		if (!permit || e.reason !== 'new' || ctx.hasPendingMessages() || !ctx.isIdle()) return { cancel: true };
	});
	pi.on('input', (e, ctx) => {
		const ticket = s.fence?.id && ticketFor(s.fence.id);
		if (!ticket || s.fence?.receiving === undefined || e.source === 'extension') return;
		const owner = ticket.bound?.to ?? ticket.a.from;
		if (ctx.sessionManager.getSessionId() !== owner.id || ctx.sessionManager.getSessionFile() !== owner.file) return;
		ticket.inputs.push({ text: e.text, images: e.images });
		return { action: 'handled' };
	});
	pi.on('session_shutdown', e => {
		const ticket = s.fence?.id && ticketFor(s.fence.id);
		if (ticket && e.reason === 'new' && e.targetSessionFile && ticket.a.from.file === s.file) targetRecord(guiDir, ticket.a, e.targetSessionFile);
	});
}

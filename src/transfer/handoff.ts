import { homedir } from 'node:os';
import { join } from 'node:path';
import { claimHistory, recordOf } from '../claims.ts';
import { clearHeir, readCarry, writeCarry, writeHeir } from '../carry.ts';
import { openSuccessor, type Successor, type SuccessorEnv, type SuccessorRequest } from '../reviver.ts';
import { markHandedOver } from '../roles.ts';
import { armedLoop } from '../armedloop.ts';
import { ENTRY, type Kit, type PendingHandoff } from '../state.ts';
import { trustDir } from '../trust/files.ts';
import { monitorSource } from './monitor.ts';
import { recoverOffer, releaseHeir, retryHandoff, savePending, unresolvedHandoff } from './pending.ts';
import { verifyHeir } from './receipt.ts';
import { owedInput } from '../waitparking.ts';

export interface Delivery {
	listen(): void;
	accept?(to: string, active: boolean, through: number): Promise<boolean>;
	blockers?(transferring: boolean): string | undefined;
	send: SuccessorEnv['send'];
	inherit?: SuccessorEnv['inherit'];
}

/** The offer is reversible until the addressed main claims it. Delivery alone neither passes forks nor permits a close. */
export async function handoff(k: Pick<Kit, 'pi' | 's' | 'guiDir' | 'me' | 'cfg'>, d: Delivery, request: SuccessorRequest & Pick<PendingHandoff, 'through' | 'todos'>) {
	const { pi, s, guiDir, me, cfg } = k, from = request.from.id;
	const source = monitorSource(pi, 'handover', from);
	const current = () => {
		if (s.closing || s.stopped || s.rotating || s.saved.pendingRotation || s.saved.rotation?.transferId || !s.isMain || me() !== from) throw new Error('Unresolved handover: the main changed or a transfer is pending. Check MonitorList and LoopList.');
	};
	current();
	const previous = s.saved.pendingTransfer && await retryHandoff(k, s.saved.pendingTransfer, from, request.handoff);
	const check = () => {
		current();
		const probe = source.probe(!!previous && (!!previous.returned || !!previous.transferId || previous.file === undefined));
		if (probe.transferId && probe.transferId !== previous?.transferId) throw new Error('Unresolved monitor transfer: return to the original handover branch and verify the successor. Do not replay commands.');
		// A model switch may leave a legacy loop or monitor on the old main after the seat was told.
		const retained = request.switchModel ? request.retained : undefined;
		const active = probe.active === true, blocked = d.blockers?.(active || !!retained?.monitor);
		if (blocked || (!active && !retained?.loop && armedLoop(join(homedir(), '.pi', 'loops'), from, cfg.now()))) throw new Error(`Unresolved handover: ${blocked || 'a loop is active'}. Check MonitorList and LoopList first.`);
		return active;
	};
	check();
	d.listen();
	let target = previous;
	function offer(to: string, tab: string, pane: string) {
		const active = check(); // a new tab can take time to start
		const owed = previous || s.turnFrom !== undefined ? undefined : owedInput(s);
		request.unanswered = owed?.text;
		const forwardedInput = previous?.forwardedInput ?? owed?.id;
		target = { from, file: s.file ?? null, to, tab, pane, handoff: request.handoff, through: request.through, todos: request.todos, delivered: !!previous, ...(forwardedInput && { forwardedInput }) };
		writeHeir(guiDir, from, to, cfg.now());
		// A live retry does not reset the original carry's deadline or reinstate one the successor already imported.
		const rolledBack = previous && previous.file === undefined && !previous.returned && !readCarry(guiDir, to); // older sb removed the carry on refusal
		if (request.carry && (!previous || rolledBack)) writeCarry(guiDir, to, { from, ...(request.fromFile && { fromFile: request.fromFile }), ...(request.todosPath && { todosPath: request.todosPath }), at: cfg.now(), claims: recordOf(claimHistory()(s.branch(), cfg.now())) });
		if (active) {
			target = { ...target, preparing: true };
			savePending(k, target); // durable address even if prepare commits just before the source dies
			target = { ...target, preparing: undefined, transferId: source.prepare(to) };
			request.monitors = true;
		}
		savePending(k, target);
	}
	try {
		let next: Successor;
		if (previous) {
			// A fresh exchange, not acceptance of the old frame. Never open another tab or replay the prompt.
			next = { main: previous.to, tab: previous.tab, pane: previous.pane, name: request.from.name };
			if (!previous.transferId) offer(next.main, next.tab, next.pane);
		} else {
			next = await openSuccessor({
				stateDir: guiDir, run: cfg.run, sleep: cfg.sleep, workspaceId: s.at.workspaceId, cwd: process.cwd(),
				sessions: () => s.c.listSessions(), send: d.send, trustDir: trustDir(guiDir), inherit: d.inherit, heir: offer,
			}, request);
			target = { ...target!, delivered: true };
			savePending(k, target);
		}
		const transferId = target!.transferId, until = cfg.now() + 10_000;
		if (!(await d.accept?.(next.main, !!transferId, request.through)) || cfg.now() >= until) throw new Error('No timely receipt from the designated successor');
		await verifyHeir(k, { ...next, transferId });
		current();
		if (!transferId && check()) throw new Error('Monitor work started during handover');
		commitHandoff(k, next, transferId, target!.forwardedInput);
		return next;
	} catch (error) {
		if (!target || s.stopped || me() !== from || (target.file !== undefined && (s.file ?? null) !== target.file)) throw error;
		if (target.transferId || target.preparing) {
			try { target = recoverOffer(k, target); }
			catch (why) {
				savePending(k, target);
				throw new Error(`${unresolvedHandoff(target)} ${String(error)} ${String(why)}`);
			}
		}
		const keep = target.delivered || target.transferId ? target : null;
		savePending(k, keep);
		if (!target.transferId) releaseHeir(k, target, !keep);
		if (keep) throw new Error(`${unresolvedHandoff(keep)} ${String(error)}`);
		throw error;
	}
}

export function commitHandoff({ pi, s, cfg, guiDir, me }: Pick<Kit, 'pi' | 's' | 'cfg' | 'guiDir' | 'me'>, next: Pick<Successor, 'main' | 'tab' | 'pane'>, transferId?: string, forwardedInput?: string) {
	const successor = { pane: next.pane, tab: next.tab, at: cfg.now(), main: next.main, ...(transferId && { transferId }), ...(forwardedInput && { forwardedInput }) };
	pi.appendEntry(ENTRY, { successor, pendingTransfer: null });
	s.saved.successor = successor;
	s.handedHere = { from: me(), to: next.main };
	s.saved.pendingTransfer = null;
	if (s.file) try {
		markHandedOver(guiDir, s.file, { at: successor.at, to: next.main, tab: next.tab, pane: next.pane });
		clearHeir(guiDir, me());
	} catch { /* The saved entry repairs the role on its next write. Keep the heir until then (G5). */ }
}

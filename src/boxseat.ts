import { asBoss } from './autoscope.ts';
import { boxRecord, onSeatShutdown } from './seat.ts';
import type { Kit } from './state.ts';
import type { ToolCtx } from './link/waitcall.ts';

/** A grant belongs to a session, not its branch. Only the holder can name a successor. */
export function createBoxSeat({ pi, cfg, s, guiDir, me, tell }: Kit, changed: () => void) {
	const seat = boxRecord(guiDir);
	let release: (() => void) | undefined, rotating = false, asking = false;
	const local = () => s.isMain && !s.isTower && !s.isTrain && !s.stopped && !s.closing && !s.openedBy?.startsWith('link:') && !s.saved.successor;
	const leave = () => { release?.(); release = undefined; };
	const pass = (heir?: string) => {
		if (!release) return;
		const at = cfg.now();
		seat.write({ at, heir, until: at + 60000 });
		leave(); if (!rotating) changed();
	};
	const take = (restore: boolean, change?: () => void) => {
		const id = me(), lock = seat.lock(id);
		if (!lock.ok) throw new Error(`Box duty seat unavailable: ${lock.holder?.train ?? 'busy'}`);
		try {
			const record = seat.read(), at = cfg.now();
			if (restore && (record.heir ?? record.holder) !== id) return;
			if (record.heir && record.heir !== id && at < (record.until ?? 0)) throw new Error(`Box duty is passing to ${record.heir}`);
			change?.();
			seat.write({ at, holder: id }); release = lock.release;
		} finally { if (!release) lock.release(); }
		changed();
	};
	const resume = () => {
		if (rotating) return;
		if (!local() || s.duty !== 'standing') return leave();
		if (release) return;
		const r = seat.read();
		if ((r.heir ?? r.holder) === me()) try { take(true); } catch (e) { tell(`Cannot restore box duty: ${String(e)}`, 'warning'); }
	};
	onSeatShutdown(pi, seat, () => rotating, () => !!release, pass, leave);
	for (const event of ['before_agent_start','agent_settled','tool_result'] as const) pi.on(event as 'agent_settled', () => { if (!release && (s.saved.handoverFrom || event === 'before_agent_start')) resume(); });
	return {
		held: () => !!release, resume, pass,
		rotation() {
			if (!release) return;
			rotating = true;
			return { pass, finish(torn: boolean) { rotating = false; if (torn) leave(); else resume(); } };
		},
		async change(want: boolean, reason: string, signal: AbortSignal | undefined, ctx: ToolCtx | undefined, remote: () => boolean, change: () => void) {
			const id = me(), check = () => {
				if (!id || me() !== id || !local() || remote() || rotating || s.handing) throw new Error('Only a local main can change box duty before handover');
			};
			check();
			if (asking) throw new Error('Already asking about box duty');
			if (!want || release) { if (!want) pass(); return change(); }
			const owner = seat.owner();
			if (owner) throw new Error(`Box duty is held by ${owner}`);
			if (!ctx?.hasUI) throw new Error('No screen to confirm box duty');
			asking = true;
			try {
				const late = AbortSignal.timeout(cfg.leadAskMs ?? 600000), stop = signal ? AbortSignal.any([signal, late]) : late;
				const yes = await asBoss(() => ctx.ui.confirm(`Give ${pi.getSessionName() || id} box duty?`, `${reason}\n\nThis standing main reads and answers unattended devices’ questions across workspaces.`, { signal: stop }));
				check();
				if (!yes || stop.aborted) throw new Error('No confirmation from the boss: nothing changed.');
				take(false, change);
			} finally { asking = false; }
		},
	};
}

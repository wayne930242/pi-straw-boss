import { todosOf } from '../items.ts';
import type { RotateDeps } from '../rotate.ts';
import type { Kit } from '../state.ts';
import { snapshotOfBranch } from '../todo.ts';

export function eligibility({ s, role }: Kit, d: RotateDeps) {
	const steps = () => (todosOf(snapshotOfBranch(s.branch())) ?? []).filter(t => t.sb && (t.status === 'pending' || t.status === 'in_progress'));
	function callerRefusal(reservation?: string) {
		if (s.remoteOrigin || d.remote()) return "A teammate's turn cannot rotate this main's session";
		if (s.isTower || role() === 'tower') return "A tower does not rotate: boss_rotate is a main's";
		if (s.isTrain || role() === 'train') return 'A train does not rotate: it ends with its milestone report';
		if (role() !== 'main') return "Only a tab's main rotates its session; a chatter has no role to pass on";
		if (s.openedBy?.startsWith('link:')&&s.openedBy!==`link:${d.reportTo?.()}`) return `A main opened for a teammate's device (${s.openedBy.slice(0, 40)}) does not rotate: its new session would run outside the device's revoke and signed stop`;
		if (s.closing || s.stopped) return 'Not rotated: this session is closing';
		if (s.handing || s.rotating || s.saved.pendingTransfer || s.saved.rotation?.transferId || (s.saved.pendingRotation || s.fence) && (!reservation || s.saved.pendingRotation?.transferId !== reservation || s.fence?.id !== reservation)) return 'Not rotated: unresolved handoff. Check MonitorList and LoopList first.';
	}
	function blockers(ctx: { hasPendingMessages?(): boolean } | undefined, facts: unknown, active: boolean, verified?: ReadonlySet<string>) {
		const open = steps();
		return [
			...d.probe.verdict(facts as never, active, verified),
			...(d.parkingBusy?.() ? ['parked work or parking in progress'] : []),
			...(ctx?.hasPendingMessages?.() ? ['messages wait in your queue: read them first'] : []),
			...(open.length ? [`open train step ${open.map(t => `#${t.id}`).join(', ')}: finish or return it first`] : []),
		];
	}
	// Only boss_rotate needs the predecessor's acknowledgement. A vanished predecessor cannot answer it.
	const canAdviseHandover = () => !callerRefusal() && !s.saved.rotation && !s.saved.successor && !steps().length;
	return { callerRefusal, blockers, canAdviseHandover, canAdvise: () => !s.saved.handoverFrom && canAdviseHandover() };
}

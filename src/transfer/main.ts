import type { Ask } from '../host.ts';
import * as host from '../host/rotation.ts';
import { createRotate, type RotateDeps } from '../rotate.ts';
import type { Kit } from '../state.ts';
import { createBoard } from './board.ts';

/** Both Pi loads install the same ports; only the live probes can establish custody. */
export function createMainRotation(kit: Kit, deps: RotateDeps, ask?: Ask) {
	kit.rotation ??= { host, board: createBoard(kit, ask,deps.reportTo), children: true };
	const rotate = createRotate(kit, deps);
	// A synchronous hint for the current model request, never a reservation or a server probe.
	kit.pi.events.on('straw-boss:rotation-advisory', raw => {
		const q = raw as { v?: unknown; sessionId?: unknown; reply?: unknown } | null;
		if (q?.v !== 1 || typeof q.reply !== 'function' || !q.sessionId || q.sessionId !== kit.me()) return;
		q.reply(rotate.canAdvise());
	});
	return rotate;
}

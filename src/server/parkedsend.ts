import { noteMissed, noteQueued, updateLedger } from '../revive.ts';
import { parkedRoles } from '../roles.ts';
import { standing } from '../waitparking.ts';
import type { IntercomLike } from './kit.ts';

/**
 * What the server sent (kit.ts, boardpanel.ts `tellVia`) and no connection took, when it was for a put-away main: the broker forgets after a day, and his pause may be longer. True: he has it paused, and sb kept the text. It is taken back from the
 * broker then, so it is told once; what cannot be taken back keeps its mark (revive.ts `keptText`). The broker says "taken back" also of one that a live session has read already: the id stays, so that the delivery finds it in the conversation.
 */
export async function keepParked(dir: string, client: Pick<IntercomLike, 'cancelMessage'>, to: string, from: string, text: string, sent: Awaited<ReturnType<IntercomLike['send']>>): Promise<boolean> {
	const queued = sent.delivered && sent.delivery === 'queued', gone = !sent.delivered && sent.reason === 'Session not found' && sent.delivery !== 'unknown';
	const away = queued || gone ? parkedRoles(dir).find(x => x.park.session === to) : undefined;
	if (!away) return false;
	if (!standing(away.park)) {
		if (queued) noteQueued(dir, away.file, Date.now(), from, text, sent.id); // his pause may come before the look that opens it
		return false;
	}
	noteMissed(dir, away.file, Date.now(), from, text, undefined, false, queued ? { id: sent.id } : undefined);
	if (queued) try {
		if ((await client.cancelMessage?.(sent.id))?.delivered) updateLedger(dir, away.file, Date.now(), l => { for (const m of l.missed) if (m.broker?.id === sent.id) m.broker.back = true; });
	} catch { /* both have it */ }
	return true;
}

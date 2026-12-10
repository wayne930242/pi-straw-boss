import { stamp } from '../header.ts';
import type { IntercomLike } from './kit.ts';
import { headId, serverId, towerId, type Slot } from './record.ts';
import type { WaitDelivery } from './waitwatch.ts';

/** Like a car notice: exact session id, or a blocked call to its workspace tower. An unavailable broker is not an absent waiter. */
export async function waitDelivery(slot: Slot, client: IntercomLike | undefined): Promise<WaitDelivery | undefined> {
	if (!client?.isConnected()) return;
	const sessions = await client.listSessions(), from = { name: 'straw boss', id: serverId(slot), role: 'session' as const };
	const send = async (id: string, text: string, messageId: string, tower: boolean) => {
		const role = tower ? 'tower' : 'session', message = stamp({ from, kind: tower ? 'call_tower' : 'capacity_notice', scope: role, to: [{ name: tower ? 'tower' : id, id, role }], reply: false, ...(tower && { why: 'blocked' }) }, text);
		const r = await client.send(id, { text: message, messageId }); return r.delivered && (tower || r.delivery === 'socket_delivered' || r.delivery === 'queued');
	};
	return { live: new Set(sessions.map(s => s.id)), tell: (id, text, key) => send(id, text, key, false), tower: (ws, text, key) => send(ws ? towerId(slot, ws) : headId(slot), text, key, true) };
}

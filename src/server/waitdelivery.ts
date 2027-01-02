import { stamp } from '../header.ts';
import { panes } from '../herdr.ts';
import { leadOf, projectOf } from '../lead.ts';
import type { IntercomLike } from './kit.ts';
import { headId, serverId, towerId, type Slot } from './record.ts';
import type { WaitDelivery } from './waitwatch.ts';

/** Like a car notice: exact session id, or a blocked call to its workspace tower. An unavailable broker is not an absent waiter. */
export async function waitDelivery(slot: Slot, client: IntercomLike | undefined, run: Parameters<typeof panes>[0]): Promise<WaitDelivery | undefined> {
	if (!client?.isConnected()) return;
	const sessions = await client.listSessions(), from = { name: 'straw boss', id: serverId(slot), role: 'session' as const };
	const send = async (id: string, text: string, messageId: string, tower: boolean, calm?: true) => {
		const role = tower ? 'tower' : 'session', message = stamp({ from, kind: tower ? 'call_tower' : 'capacity_notice', scope: role, to: [{ name: tower ? 'tower' : id, id, role }], reply: false, ...(tower && { why: 'blocked' }) }, text);
		const r = await client.send(id, { text: message, messageId, ...(calm && { noWake: true }) }); return r.delivered && (tower || r.delivery === 'socket_delivered' || r.delivery === 'queued');
	};
	let reading: ReturnType<typeof panes> | undefined;
	const lead = async (project: string) => {
		const name = projectOf(project);
		if (!name) return;
		const seat = leadOf(slot.stateDir, name, sessions, await (reading ??= panes(run).catch(() => [])));
		if (seat && !seat.pane.tokens?.sb_closing) return seat.session.id;
	};
	return { live: new Set(sessions.map(s => s.id)), lead, tell: (id, text, key, calm) => send(id, text, key, false, calm), tower: (ws, text, key) => send(ws ? towerId(slot, ws) : headId(slot), text, key, true) };
}

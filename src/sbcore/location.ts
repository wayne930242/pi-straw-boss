import type { Channel } from "../state.ts";
import type { Session } from "../intercom/session.ts";
import { listGate, partial, type CoreClient } from "./client.ts";
import { paneId } from "./ids.ts";
import { visible } from "./rows.ts";

export function localChannel(channel: Channel, core?: CoreClient): Channel {
	if (!core) return channel;
	return { listSessions: located(channel, core), snapshot: channel.snapshot.bind(channel),
		publish: channel.publish.bind(channel), commitState: channel.commitState.bind(channel) };
}

/** A stale pid may already belong to another process. Never cache this join or
 * replace a location the broker actually resolved. */
export function located<A extends unknown[]>(source: { listSessions(...args: A): Promise<Session[]> }, core: CoreClient) {
	const list = source.listSessions.bind(source);
	return async (...args: A) => {
		const sessions = await list(...args);
		const missing = (s: Session) => s.pid && (!s.herdrLocation || s.herdrLocation.status === "not_hosted");
		if (!sessions.some(missing)) return sessions;
		const rows = await listGate(core.home).optional(() => core.list(1000));
		if (!rows || partial(rows)) return sessions;
		const live = new Map(rows.sessions.filter(s => visible(s) && s.state === "running" && s.pid > 0).map(s => [s.pid, s]));
		return sessions.map(s => {
			const row = missing(s) && live.get(s.pid!);
			if (!row || !row.labels.group) return s;
			const pane = paneId(row.id), { group, tab = pane, title = tab } = row.labels;
			return { ...s, herdrLocation: { status: "current", paneId: pane,
				tab: { id: tab, label: title }, workspace: { id: group, label: group } } };
		});
	};
}

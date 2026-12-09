import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { REGISTER } from "../state.ts";

type Peer = { id: string; name?: string };
type Event = { type: "connection"; connected: boolean; supported: boolean } | { type: "session_joined" | "presence_update"; session: Peer } | { type: "session_left"; sessionId: string };
interface Channel { listSessions(): Promise<Peer[]>; unregister(): void }

// Bootstrap once per connection. Replay changes received during the snapshot; an unknown roster never vetoes a name.
export function agyPeerNames(pi: ExtensionAPI) {
	let channel: Channel | undefined, epoch = 0, ready = false;
	const names = new Map<string, string | undefined>();
	let pending: Map<string, string | undefined> | undefined;
	const reset = () => { epoch++; ready = false; names.clear(); pending = undefined; };
	const register = () => {
		if (channel) return;
		pi.events.emit(REGISTER, { namespace: "sb.agy-route", ownerEligible: false, onReady: (c: Channel) => { channel = c; }, onEvent(event: Event) {
			if (event.type === "connection") {
				reset(); if (!event.connected || !event.supported || !channel) return;
				const seen = epoch, changes = pending = new Map<string, string | undefined>();
				void channel.listSessions().then(rows => {
					if (seen !== epoch) return;
					for (const r of rows) names.set(r.id, r.name);
					for (const [id, name] of changes) names.set(id, name);
					pending = undefined; ready = true;
				}, () => { if (seen === epoch) reset(); });
			} else if (event.type === "session_left") { names.delete(event.sessionId); pending?.set(event.sessionId, undefined); }
			else if (event.type === "session_joined" || event.type === "presence_update") (pending ?? names).set(event.session.id, event.session.name);
		} });
	};
	register(); pi.on("session_start", register); pi.events.on("intercom:extension-registry-ready", register);
	pi.on("session_shutdown", () => { reset(); channel?.unregister(); channel = undefined; });
	return (name: string) => ready && !Array.from(names.values()).some(n => n?.toLowerCase() === name.toLowerCase());
}

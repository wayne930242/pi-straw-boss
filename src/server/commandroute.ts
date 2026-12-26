import { sending } from "../commandmail.ts";
import { stamp } from "../header.ts";
import { commandOwner } from "../seat.ts";
import type { IntercomLike } from "./kit.ts";

/** Head composers share this address. The broker can hold the line for a reloading pi, so, unlike an exact live-only tower send, address its mailbox directly by full session id. Never retry an uncertain send through another door. */
export async function routeCommand(dir: string, client: IntercomLike | undefined, text: string, now: () => number) {
	if (!commandOwner(dir, now())) return;
	if (!client?.isConnected() || !client.sessionId) throw new Error("The command center is not connected to the broker. Nothing sent.");
	const sessions = await client.listSessions();
	const at = now(), id = commandOwner(dir, at);
	if (!id) return;
	const name = sessions.find(s => s.id === id)?.name || id.slice(0, 8), from = client.sessionId;
	const mark = sending(dir, from, { id, name }, text, at, true);
	const messageId = `sb-command-${mark.dlv}`, line = stamp({ from: { id: from, role: "tower", name: "head tower", head: true }, kind: "tower_send", scope: "command-in", to: [{ id, name, role: "main" }], reply: false, dlv: mark.dlv }, text);
	const got = await client.send(id, { text: line, messageId }).catch(() => undefined);
	if (!got || got.delivery === "unknown" || got.outcomeKnown === false) {
		mark.sent(); // The recipient may still confirm this very send.
		throw new Error(`Delivery to ${name} is uncertain. Check its conversation before sending again.`);
	}
	if (!got.delivered) throw new Error(`The command center (${name}) did not take it: ${got.reason ?? "delivery failed"}`);
	mark.sent();
	return { id: messageId, command: name };
}

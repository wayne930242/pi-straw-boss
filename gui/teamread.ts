import type { LinkView } from "../src/link/holdertypes.ts";

/** Per mount: preserve roster focus within a presence minute, apply each new prefill once, and let join progress update on every poll. */
export function teamRead() {
	let signature = "", prefilled = "";
	return (v: LinkView) => {
		const teams = v.teams.map((t) => ({ ...t, members: t.members.map((x) => ({ ...x, seenAgoMs: x.seenAgoMs === null ? null : Math.floor(x.seenAgoMs / 60_000) })) }));
		const next = JSON.stringify([v.label, v.deviceId, v.relay, teams, v.joinRequests, v.invites, v.alerts.map((a) => a.id)]);
		const key = v.prefill ? JSON.stringify(v.prefill) : prefilled;
		const changes = { redraw: next !== signature, prefill: key !== prefilled ? v.prefill : undefined };
		[signature, prefilled] = [next, key];
		return changes;
	};
}

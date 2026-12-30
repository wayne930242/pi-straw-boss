import type { JoinRequestView, MemberView, TeamView } from "../src/link/admin.ts";
import { activeStatus } from "../src/link/guistatus.ts";
import type { LinkSummary, LinkView } from "../src/link/holdertypes.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { addDecision, addTeammate, type LinkDemoIo, reply } from "./demo-link.ts";
import { settingsAllowed } from "./desk.ts";

const relay = "https://relay.example", deviceId = "harbor12345678901234567890", short = deviceId.slice(0, 6);
const member = (id: string, short: string, label: string, attended: boolean, online: boolean, self = false): MemberView => ({
	id, short, label, labelKnown: true, duplicate: false, role: attended ? "admin" : "member", attended, self, online,
	seenAgoMs: online ? 0 : 42 * 60_000, headSeq: 7, trust: self ? "reply" : "forward",
});

/** The roster is only needed for link/state. The stream and Teams both read the current summary, including late arrivals and answers. */
function view(link: LinkSummary, names: Map<string, string>, joinRequests: JoinRequestView[], attended: boolean): LinkView {
	const label = attended ? "Harbor Mac" : "Harbor runner", host = member(deviceId, short, label, attended, true, true);
	const teams: TeamView[] = [];
	for (const [team, name] of names) {
		const peers = new Map<string, MemberView>();
		for (const a of link.allies) if (a.team === team) peers.set(a.device, member(a.device, a.short, a.label, !a.unattended, a.online));
		teams.push({ team, name, project: team === "t" ? "/demo/harbor-api" : "/demo/sbd-playground", relay, share: "status", epoch: 2, headSeq: 7,
			self: { role: host.role, attended }, members: [host, ...peers.values()], status: "running", secondAdmin: [],
			onlyAdmin: attended && ![...peers.values()].some((m) => m.role === "admin"), relayDown: link.alerts.some((a) => a.team === team && a.kind === "unreachable") });
	}
	return { ...link, label, deviceId, short, relay, teams, joinRequests, invites: [], join: undefined, prefill: undefined };
}

/** ?link=live|empty|none|outage|unattended or a non-running state. A scene changes the reading, never the demo's local workspaces or timers. */
export function demoTeams(io: LinkDemoIo, params: URLSearchParams) {
	const scene = params.get("link"), local = settingsAllowed(location.hostname).server, attended = scene !== "unattended";
	const initial = io.net().link!, joinRequests: JoinRequestView[] = [];
	if (!attended) addTeammate(initial);
	if (scene === "live") {
		for (const row of [...initial.allies, ...initial.alerts]) if (row.team === "t") row.teamName = "Harbor API integration and releases";
		const teamName = initial.allies[0]!.teamName;
		const request = { id: "join1", team: "t", teamName, label: "Harbor overnight integration runner", short: "c13f75", unattended: true, sets: [], expires: Date.now() + 600_000 };
		joinRequests.push(request);
		initial.alerts = initial.alerts.filter((a) => a.kind === "dialog" && !a.data.closed);
		initial.alerts.push({ id: `join-request/${request.id}`, kind: "join-request", level: "warning", team: "t", teamName, data: { label: request.label, short: request.short, unattended: 1 } });
		addDecision(initial, "link-confirm", Date.now());
		initial.allies.push({ id: "t/d4", team: "t", teamName, device: "d4", short: "d45b00", label: "Lighthouse release verification station", unattended: true, online: false, workspace: null, tower: "unknown", tabs: [] });
	}
	const names = new Map(initial.allies.map((a) => [a.team, a.teamName])), teamName = names.get("t")!;
	if (scene === "none") names.clear();
	function snapshot(): Net {
		const net = io.net(), current = net.link!;
		if (scene === "refused" || scene === "not_configured" || scene === "unknown" || scene === "waiting" || scene === "unavailable") return { ...net, link: undefined, linkStatus: { state: scene } };
		let link = current;
		if (scene === "empty" || scene === "none") link = { allies: [], alerts: [], units: [], confirms: [] };
		if (scene === "outage" || scene === "unattended") link = { ...current, alerts: [...current.alerts, { id: "unreachable/t", kind: "unreachable", level: "warning", team: "t", teamName, data: attended ? { minutes: 17 } : {} }] };
		return { ...net, ...(scene === "empty" && { bases: [], head: undefined }), link, linkStatus: activeStatus(link, names.size) };
	}
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url, op = /api\/link\/([^/?]+)$/.exec(url)?.[1];
		if (!op) return real(input, init);
		const { link, linkStatus } = snapshot();
		if (op === "state") {
			if (linkStatus?.state === "unavailable") return reply(503, { error: "unavailable", reason: "This server has no Straw Link.", linkStatus });
			if (!link || linkStatus?.state !== "active") return reply(409, { error: "no_holder", linkStatus, ...(local && scene === "refused" && { reason: "The demo host policy refused Straw Link." }) });
			return reply(200, { view: view(link, names, joinRequests, attended), linkStatus: local ? { ...linkStatus, policy: attended ? "attended" : "unattended" } : linkStatus });
		}
		if (op === "confirm-answer" || op === "dialog-answer") {
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			if (op === "confirm-answer") {
				const confirm = link?.confirms.find((c) => c.dialogId === body.dialogId && c.digest === body.digest);
				if (!confirm || params.has("refuse")) return reply(409, { error: "link_failed", reason: "That request is gone or has timed out" });
				io.change((n) => { n.link!.confirms = n.link!.confirms.filter((c) => c !== confirm); });
			} else {
				const dialog = link?.alerts.find((a) => a.kind === "dialog" && a.data.device === body.device && a.data.dialogId === body.dialogId && a.data.digest === body.digest);
				if (!dialog || dialog.data.closed || params.has("refuse")) return reply(409, { error: "link_failed", reason: "That dialog is already closed" });
				io.change(() => Object.assign(dialog.data, { answered: 1, closed: "remote" }));
			}
			return reply(200, {});
		}
		const zh = document.documentElement.lang === "zh-TW";
		if (op === "unit-stop") return reply(403, { error: "demo_only", reason: zh ? "示範版無法停止主 agent。" : "The demo cannot stop a main agent." });
		// Never send a visitor's form data to the static site or claim that it changed a real team.
		return reply(403, { error: local ? "demo_only" : "local_only", reason: zh ? "示範版不會變更團隊設定。" : "The demo does not change team settings." });
	};
	return snapshot;
}

import type { LinkView } from "../src/link/holdertypes.ts";
import { h } from "./dom.ts";
import type { Tile } from "./layer.ts";
import { m } from "./sentences.ts";
import { button, teamActions } from "./teamactions.ts";
import { teamForms } from "./teamforms.ts";
import { teamInvites } from "./teaminvites.ts";
import { teamRead } from "./teamread.ts";
import { teamRoster } from "./teamroster.ts";

/** A paired device can read Teams; control.ts decides which requests reach the holder. */
export const linkTile = (): Tile => ({ id: "link", title: m.link_tile_title(), icon: "tower", body: mount });

function mount(): HTMLElement {
	const root = h("div", { class: "teams-tile" }), status = h("p", { class: "link-status", role: "status" });
	const head = h("div", { class: "link-head" }), requests = h("div", { class: "link-requests" }), teams = h("div", { class: "link-teams" });
	const read = teamRead(), actions = teamActions(root, status, draw, setup);
	const invites = teamInvites(actions.act, status), roster = teamRoster(actions.act, invites.invite), forms = teamForms(actions.act, status);
	function setup() {
		head.replaceChildren(h("p", null, m.link_setup_help()), button(m.link_setup(), actions.enable, "go"));
		requests.replaceChildren();
		teams.replaceChildren();
	}
	function draw(v: LinkView) {
		const { redraw, prefill } = read(v);
		if (status.textContent === m.link_setup_wait()) status.textContent = "";
		invites.update(v.invites, redraw);
		forms.drawJoin(v.join);
		if (prefill) { forms.prefill(prefill); actions.clearPrefill(); }
		forms.defaults(v.label, v.relay);
		if (!redraw) return;
		head.replaceChildren(h("p", null, h("b", null, v.label), " ", h("small", { class: "link-short", title: v.deviceId }, v.short), " · ", m.link_device_id_is(), " ", h("code", null, v.deviceId)));
		requests.replaceChildren(...v.joinRequests.map(roster.requestCard));
		teams.replaceChildren(...(v.teams.length ? v.teams.map(roster.teamCard) : [h("p", { class: "chat-empty" }, m.link_no_teams())]));
	}
	root.append(head, status, requests, teams, invites.shown, invites.list, forms.createBox, forms.joinBox);
	actions.watch();
	return root;
}

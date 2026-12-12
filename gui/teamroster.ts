import type { JoinRequestView, MemberView, TeamView } from "../src/link/admin.ts";
import { h } from "./dom.ts";
import { lastSeen } from "./linkmodel.ts";
import { m } from "./sentences.ts";
import { type Act, button, sure } from "./teamactions.ts";

const roleName = (role: MemberView["role"]) => (role === "admin" ? m.link_role_admin() : m.link_role_member());
const levelName = (level: MemberView["trust"]) => ({ reply: m.link_level_reply, forward: m.link_level_forward, dispatch: m.link_level_dispatch })[level]();

export function teamRoster(act: Act, invite: (t: TeamView, forDevice?: string) => Promise<void>) {
	// Each team's invite-by-id draft survives a redraw of the roster.
	const pinned = new Map<string, { open: boolean; text: string }>();
	const requestCard = (r: JoinRequestView) => {
		const title = (r.unattended ? m.link_a_join_unattended : m.link_a_join)({ label: r.label, short: r.short, team: r.teamName });
		const decide = (approve: boolean) => act("decide", { id: r.id, approve });
		return h("div", { class: "link-request" }, h("b", null, title), h("p", null, r.unattended ? m.link_unattended_help() : m.link_words_help({ label: r.label })),
			!r.unattended && h("div", { class: "link-words" }, ...r.sets.map((words, pick) => button(words.join(" "), () => act("decide", { id: r.id, pick }), "later link-set"))),
			h("div", { class: "devices-acts" }, r.unattended && button(m.link_approve(), () => decide(true)), button(r.unattended ? m.link_refuse() : m.link_none_match(), () => decide(false))));
	};
	const memberRow = (t: TeamView, mem: MemberView) => {
		const name = h("td", null, h("b", null, mem.label), " ", h("small", { class: "link-short", title: mem.id }, mem.short), mem.duplicate && h("em", { class: "link-dup" }, m.link_duplicate()), !mem.labelKnown && h("em", { class: "link-dup" }, m.link_label_unknown()), mem.self && h("em", null, m.link_you()));
		const trust = h("select", { "aria-label": m.link_trust_for({ name: mem.label }), title: m.link_trust_help() });
		for (const level of ["reply", "forward", "dispatch"] as const) trust.append(new Option(levelName(level), level, false, level === mem.trust));
		trust.onchange = () => void act("trust", { device: mem.id, level: trust.value });
		const admin = t.self.role === "admin" && !mem.self;
		return h("tr", { "data-self": String(mem.self), "data-online": String(mem.online) }, name,
			h("td", { class: "nw" }, roleName(mem.role)), h("td", { class: "nw" }, mem.attended ? m.link_attended() : m.link_unattended()),
			h("td", null, mem.self ? "" : lastSeen(mem.seenAgoMs, mem.online)), h("td", null, mem.self ? "" : trust),
			h("td", { class: "link-acts" },
				admin && mem.attended && button(mem.role === "admin" ? m.link_make_member() : m.link_make_admin(), () => act("role", { team: t.team, device: mem.id, role: mem.role === "admin" ? "member" : "admin" })),
				admin && sure(m.link_remove(), m.link_remove_sure(), () => act("remove", { team: t.team, device: mem.id })),
			));
	};
	const teamCard = (t: TeamView) => {
		const card = h("section", { class: "link-team", "data-status": t.status });
		card.append(h("h3", null, t.name, " ", h("small", null, t.team.slice(0, 6))), h("p", { class: "link-meta" }, `${t.project || m.link_no_project()} · ${t.relay || "?"} · ${t.share === "status" ? m.link_share_status() : m.link_share_presence()} · ${m.link_epoch({ n: String(t.epoch) })}`));
		if (t.status === "stopped") return (card.append(h("p", { class: "link-warn" }, m.link_a_fork({ team: t.name, reason: t.stoppedWhy ?? "" })), sure(m.link_leave(), m.link_leave_sure(), () => act("leave", { team: t.team, force: true }))), card);
		if (t.relayDown) card.append(h("p", { class: "link-warn" }, m.link_a_unreachable({ team: t.name, minutes: "2" })));
		if (t.secondAdmin.length) {
			card.append(h("div", { class: "link-warn" }, h("p", null, m.link_second_admin()), h("div", { class: "devices-acts" }, ...t.secondAdmin.map((id) => {
				const mem = t.members.find((x) => x.id === id)!;
				return button(m.link_make_admin_of({ name: mem.label }), () => act("role", { team: t.team, device: id, role: "admin" }));
			}))));
		}
		const table = h("table", { class: "link-roster" }, h("thead", null, h("tr", null, ...[m.link_col_device(), m.link_col_role(), m.link_col_kind(), m.link_col_seen(), m.link_col_trust(), ""].map((c) => h("th", null, c)))), h("tbody", null, ...t.members.map((x) => memberRow(t, x))));
		const unattended = h("input", { type: "text", maxlength: "26", placeholder: m.link_device_id_placeholder(), "aria-label": m.link_device_id() });
		const typed = pinned.get(t.team) ?? { open: false, text: "" };
		unattended.value = typed.text;
		const remember = () => pinned.set(t.team, { open: !unattendedForm.hidden, text: unattended.value });
		unattended.oninput = remember;
		const unattendedForm = h("form", { class: "link-inline", ...(typed.open ? {} : { hidden: "" }) }, unattended, button(m.link_invite_pinned(), () => invite(t, unattended.value.trim()), "go"));
		unattendedForm.onsubmit = (event) => (event.preventDefault(), void invite(t, unattended.value.trim()));
		const acts = h("div", { class: "devices-acts" },
			button(m.link_invite(), () => invite(t)),
			button(m.link_invite_unattended(), () => void ((unattendedForm.hidden = !unattendedForm.hidden), remember(), unattended.focus())),
			t.self.role === "admin" && sure(m.link_rotate(), m.link_rotate_sure(), () => act("rotate", { team: t.team })),
			sure(m.link_leave(), t.onlyAdmin && t.members.length > 1 ? m.link_leave_only_admin_sure() : m.link_leave_sure(), () => act("leave", { team: t.team, force: t.onlyAdmin })),
		);
		card.append(table, acts, unattendedForm);
		return card;
	};
	return { requestCard, teamCard };
}

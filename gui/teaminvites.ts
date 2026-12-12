import type { InviteView, TeamView } from "../src/link/admin.ts";
import { h, nodes } from "./dom.ts";
import { countdown } from "./linkmodel.ts";
import { square } from "./pair.ts";
import { m } from "./sentences.ts";
import { type Act, button } from "./teamactions.ts";

export function teamInvites(act: Act, status: HTMLElement) {
	const shown = h("div", { class: "link-invite", hidden: "" }), list = h("div", { class: "link-invites" });
	let tick: ReturnType<typeof setInterval> | undefined, shownHash = "";
	const hide = () => {
		clearInterval(tick);
		shown.hidden = true;
		shown.replaceChildren();
		shownHash = "";
	};
	const show = async (request: ReturnType<Act>, team: string, device?: string) => {
		const r = await request;
		if (!r.ok) return;
		const { text, rows, expires, hash } = r.body as { text?: string; rows?: string[]; expires?: number; hash?: string };
		if (!text || !rows || !expires) return;
		clearInterval(tick);
		shownHash = hash ?? "";
		const title = device ? m.link_invite_pinned_title({ device: device.slice(0, 6) }) : m.link_invite_title({ team });
		const left = h("b", { class: "link-count" }), field = h("textarea", { readonly: "", rows: "4", "aria-label": m.link_invite_text() });
		field.value = text;
		const copy = button(m.link_copy(), async () => {
			await navigator.clipboard?.writeText(text).then(() => (status.textContent = m.link_copied()), () => (field.select(), (status.textContent = m.link_copy_failed())));
		});
		const cancel = button(m.link_cancel_invite(), async () => { await act("invite-cancel", { hash }); hide(); });
		const draw = () => {
			const ms = expires - Date.now();
			left.textContent = ms > 0 ? m.link_invite_left({ time: countdown(ms) }) : m.link_invite_lapsed();
			shown.dataset.lapsed = String(ms <= 0);
		};
		draw();
		tick = setInterval(draw, 1000);
		shown.hidden = false;
		shown.replaceChildren(h("h4", null, title), square(rows), left, h("p", null, m.link_invite_help()), field, h("div", { class: "devices-acts" }, copy, cancel));
	};
	const invite = (t: TeamView, forDevice?: string) => show(act("invite", { team: t.team, ...(forDevice ? { forDevice } : {}) }), t.name, forDevice);
	const update = (invites: InviteView[], redraw: boolean) => {
		if (shownHash && !invites.some((i) => i.hash === shownHash)) hide();
		if (!redraw) return;
		const open = invites.filter((i) => i.hash !== shownHash);
		list.replaceChildren(...nodes(open.length > 0 && h("h4", null, m.link_open_invites()), ...open.map((i) => {
			const label = `${i.teamName}${i.forDevice ? ` · ${i.forDevice.slice(0, 6)}` : ""} · ${countdown(i.expires - Date.now())}`;
			return h("div", { class: "link-open-invite" }, h("span", null, label), button(m.link_show(), () => show(act("invite-text", { hash: i.hash }), i.teamName, i.forDevice)), button(m.link_cancel_invite(), () => act("invite-cancel", { hash: i.hash })));
		})));
	};
	return { shown, list, invite, update };
}

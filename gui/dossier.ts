import { sheet as stepOf } from "./backstack.ts";
import type { ChangedFile } from "./chat.ts";
import { readLoaded, usageShare } from "./loadread.ts";
import type { LoadedTarget } from "../src/contracts/loaded.ts";
import type { Reading, mountLoaded } from "./loaded.ts";
import { h } from "./dom.ts";
import type { Tile } from "./layer.ts";
import type { DocCard } from "../src/documents.ts";
import { docList, docTile } from "./doc.ts"; import { mountDocSheet } from "./docsheet.ts";
import { m } from "./sentences.ts"; import { noun, roleName } from "./nouns.ts";
import { fillPlate, html, mark, PLATE, say, sync, text } from "./render.ts";
import { liveMark } from "./unitstate.ts";
import { roleWord } from "./unitwords.ts";
import { closed, locate, subject, type Scene, type Subject, wsOf } from "./scene.ts";
import { aimSession } from "./quit.ts";
import { fillToken, linkTo, tokenEl } from "./tokens.ts";
import { statusLine } from "./towermodel.ts";
import type { mountRest } from "./aderest.ts";
import { can } from "./boxmodel.ts";
import type { SessionPost } from "./answer.ts";

// The session's side column, full-screen on a phone. A tower's dossier also lists its base's squads.
const DOSSIER = () => `<div class="dossier-in"><span class="tag">${m.unit_dossier()}</span><button class="x d-x" type="button" aria-label="${m.close()}">×</button><div class="portrait">${PLATE}</div><h3></h3><p class="d-line"><em class="role"></em> <span class="state"></span></p><p class="d-note" hidden></p><dl class="specs"></dl><button type="button" class="ade-act load-open" hidden></button><div class="load-files" hidden></div><div class="d-docs" hidden><h4 data-m="documents">${noun("documents")}</h4><div class="d-doc-list"></div><p class="d-docs-cut" hidden>${m.docs_cut()}</p></div><div class="d-drones" hidden><h4>${m.dispatched()}</h4><div class="formation"></div></div><div class="d-squads" hidden><h4>${m.under_tower()}</h4><div class="d-squad-list"></div></div><button type="button" class="quit-btn d-quit" hidden></button></div>`;
const droneOf = (el: HTMLElement) => el.classList.add("drone");

export interface DossierDeps {
	files?(): readonly ChangedFile[];
	loadSheet?(): Promise<typeof mountLoaded>; reading?: Reading; tools?(target: LoadedTarget): void;
	rest?(): typeof mountRest | undefined; /** The way to a session, for the message that asks one that stopped to go on; none in a view that sends nothing. */ post?(key: string): SessionPost; online?(): boolean; openTile(tile: Tile, focus?: boolean): void; fullScreen(on: boolean): void; /** The page is in ADE (ade.ts), where this is the sheet that ends the agent too. */ ade?(): boolean }

export function mountDossier(host: HTMLElement, scene: Readonly<Scene>, { openTile, fullScreen, ade, post, rest: mount, online = () => true, tools, reading, files, loadSheet = async () => (await Promise.all([import("./loaded.ts"), import("./loaded.css")]))[0].mountLoaded }: DossierDeps) {
	let rest: ReturnType<typeof mountRest> | undefined;
	const sheet = mountDocSheet(host, fullScreen);
	/** A document he asked for, in the facts or in the conversation: in ADE inside the sheet, elsewhere a tile beside the comms; a phone's full-screen dossier steps aside for it. */
	const show = (unit: string, card: DocCard) => (ade?.() ? sheet.show(unit, card) : (fullScreen(false), openTile(docTile(unit, card))));
	let panel: ReturnType<typeof mountLoaded> | undefined, opening = 0, owner: string | undefined;
	let usage: { key: string; ctx?: number; window?: number; total?: number; pending?: ReturnType<Reading["read"]> } | undefined;
	const loadedStep = stepOf(() => void back()); // Back goes from what was loaded to the facts
	function reset() {
		++opening; owner = undefined; usage = undefined; panel?.dispose(); panel = undefined; host.removeAttribute("data-reading"); loadedStep(false);
	}
	function back() {
		if (!owner) return false;
		reset(); host.querySelector<HTMLElement>(".load-open")?.focus(); return true;
	}
	return Object.assign(draw, { sheet, show, reset, back, wake: () => panel?.wake(), turn: () => panel?.refresh(), leave: () => { reset(); rest?.update(undefined); } });
	function draw({ key, hit, u, mk: last, state, name }: Subject) {
		if (sheet.shows() && !ade?.()) sheet.reset();
		const mk = liveMark(u, state, last); // a closed channel keeps no spinner or tool
		if (!host.querySelector(".dossier-in")) (host.append(html(DOSSIER())), (host.querySelector<HTMLElement>(".d-x")!.onclick = () => fullScreen(false)));
		const root = host.querySelector<HTMLElement>(".dossier-in")!, { net, info, model, ctx } = scene, ws = wsOf(scene);
		mark(root, mk);
		fillPlate(root.querySelector(".plate")!, u?.role ?? info?.role ?? "member", mk, undefined, u?.duty);
		const ally = !u && info?.role === "ally", eventRun = !u && info?.role === "run"; // an ally or event run's comms: a unit only its tower's chip lists (src/net.ts)
		text(root, "h3", ally ? m.ally_run({ device: name }) : eventRun ? m.event_run({ id: name }) : name);
		text(root, ".role", u ? roleWord(u.role, u.duty, u.todo?.graph, u.lead) : roleName(info?.role ?? "session"));
		say(root, ".state", closed(u, state) ? undefined : u?.note, mk, u ? (u.service && !u.service.run ? statusLine(u.service, mk) : undefined) : ally ? m.ally_state() : eventRun ? m.event_run_state() : m.not_in_net()); // a tower the server runs says "standing by", as the map does
		const quit = root.querySelector<HTMLElement>(".d-quit")!;
		ade?.() ? aimSession(quit, hit) : (quit.hidden = true); // the same request, confirmation and refusals as the map's Quit
		if (!quit.hidden) quit.textContent = m.ade_quit();
		text(root, ".tag", ade?.() ? m.ade_info() : m.unit_dossier());
		text(root, ".d-x", ade?.() ? m.close() : "×");
		const note = root.querySelector<HTMLElement>(".d-note")!;
		note.hidden = state !== "recent" && state !== "unknown";
		note.replaceChildren(state === "unknown" ? m.note_unknown() : m.note_recent());
		if (info?.successor) note.append(` ${m.successor()} `, linkTo({ view: "session", ws, key: info.successor }, locate(net, info.successor)?.u.name ?? m.new_session()));
		const entry = root.querySelector<HTMLButtonElement>(".load-open")!;
		entry.hidden = !ade?.() || !u || !!hit?.base.box || closed(u, state);
		if (owner && (entry.hidden || owner !== key)) { sheet.reset(); reset(); }
		if (!entry.hidden) {
			// One read per opening, not per snapshot. Keep the numbers alone, sharing an outstanding read with the next sheet.
			if (host.classList.contains("full") && !sheet.shows() && !document.hidden && usage?.key !== key) {
				const pending = (reading?.read ?? readLoaded)(key).catch(() => undefined);
				const request = usage = { key, pending };
				void pending.then(got => {
					if (usage !== request) return;
					usage = { key };
					if (got && "window" in got && got.window) {
						usage = { key, ctx, window: got.window, total: got.total };
						const current = subject(scene);
						if (current?.key === key && !panel) draw(current);
					}
				});
			}
			entry.textContent = m.load_open();
			entry.onclick = async () => {
				const mine = ++opening; owner = key;
				try {
					const mount = await loadSheet();
					if (mine !== opening || entry.hidden || sheet.shows()) return;
					panel = mount({ key, total: ctx, initial: usage?.key === key ? usage.pending : undefined, reading, back, close: () => fullScreen(false), tools: target => tools?.(target), text: sheet.text });
					host.setAttribute("data-reading", ""); host.append(panel.el); host.scrollTop = 0; panel.focus(); loadedStep(true);
				} catch { if (mine === opening) { reset(); entry.textContent = m.load_failed(); } }
			};
		}
		const edits = root.querySelector<HTMLElement>(".load-files")!;
		const changed = ade?.() && host.classList.contains("full") ? files?.() : undefined;
		edits.hidden = !changed?.length;
		if (changed?.length) edits.replaceChildren(h("h4", null, m.load_files()), ...changed.map(([path, plus, minus]) => h("div", null, h("code", null, path), plus !== undefined && h("small", null, `+${plus} −${minus}`))));
		const window = usage?.key === key && usage.window, length = usage?.key === key && usage.ctx === ctx ? usage.total ?? ctx : ctx;
		const rows: [string, string | Node | undefined][] = ade?.() ? [
			[m.ade_project(), hit?.base.label], [m.load_folder(), info?.header?.cwd && h("code", null, info.header.cwd)], [m.spec_model(), model],
			[m.load_length(), length !== undefined ? [m.load_count({ n: length.toLocaleString() }), window && m.load_usage({ share: usageShare(length, window) })].filter(Boolean).join(" · ") : undefined],
			[m.spec_launcher(), hit?.launcher && linkTo({ view: "session", ws, key: hit.launcher.key }, hit.launcher.name)],
			[m.spec_unreadable(), info?.unreadable ? m.entry_count({ count: info.unreadable }) : undefined],
		] : [
			[m.spec_model(), model], [m.spec_context(), ctx ? m.tokens({ count: ctx.toLocaleString() }) : undefined], [m.spec_directory(), info?.header?.cwd],
			[noun("spec_base"), hit && linkTo({ view: "workspace", ws: hit.base.id }, hit.base.label)], [m.spec_squad(), hit?.squad],
			[m.spec_launcher(), hit?.launcher && linkTo({ view: "session", ws: hit.base.id, key: hit.launcher.key }, hit.launcher.name)],
			[m.spec_unreadable(), info?.unreadable ? m.entry_count({ count: info.unreadable }) : undefined],
		];
		root.querySelector(".specs")!.replaceChildren(...rows.filter(([, v]) => v).map(([k, v]) => {
			const row = html(`<div><dt></dt><dd></dd></div>`);
			row.firstElementChild!.textContent = k;
			row.lastElementChild!.append(v!);
			return row;
		}));
		if (post && ade?.()) rest ??= mount?.()?.({ post });
		if (rest && ade?.()) {
			if (rest.el.parentNode !== root) root.querySelector(".specs")!.before(rest.el);
			rest.update({ net, u: closed(u, state) ? undefined : u, todos: info?.todos, live: online() && can(hit?.base, "input"), away: Boolean(hit?.base.box) });
		} else rest?.update(undefined), rest?.el.remove();
		docList(root.querySelector(".d-docs")!, u?.docs, u?.docsCut, (card) => show(name, card));
		const drones = root.querySelector<HTMLElement>(".d-drones")!;
		drones.hidden = !u?.subs.length;
		text(drones, "h4", ade?.() ? m.load_subs() : m.dispatched());
		sync(drones.querySelector(".formation")!, (u?.subs ?? []).map((s) => ({ ...s, id: s.key })), tokenEl, (el, s) => (droneOf(el), fillToken(el, s, ws), ade?.() && ((word) => word !== undefined && text(el, ".note", word))(rest?.word(s) ?? (s.mark === "idle" && !s.note ? "" : undefined))));
		const squads = root.querySelector<HTMLElement>(".d-squads")!, under = u?.role === "tower" ? hit?.base : undefined; // a tower's base: each squad and its units, as the map shows them
		squads.hidden = !under?.tabs.length;
		sync(squads.querySelector(".d-squad-list")!, under?.tabs ?? [], () => html(`<div class="d-squad"><small></small><div class="formation"></div></div>`), (el, t) => (text(el, "small", m.squad_label({ label: t.label })), sync(el.querySelector(".formation")!, t.units.flatMap((x) => [x, ...x.subs]).map((x) => ({ ...x, id: x.key })), tokenEl, (e, x) => (droneOf(e), fillToken(e, x, under!.id)))));
	};
}

import type { Item } from "../src/items.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { type Intel, intel } from "./intel.ts";
import { answerPost, canAnswer, mountAnswer, type SessionPost, trustPost } from "./answer.ts";
import { tabLabels } from "./doctabs.ts";
import { can } from "./boxmodel.ts";
import { keypad } from "./keypad.ts";
import { mountTerminals } from "./mirror.ts";
import { rankOf, unitOf } from "./alerts.ts";
import { sheet } from "./backstack.ts";
import { iconRef } from "./icons.ts"; import { prefs } from "./prefs.ts";
import { type Alert, createStack, tally } from "./overlay.ts";
import { m } from "./sentences.ts"; import { inAde, narrow, onNarrow, onSettings } from "./adelimits.ts"; import { dialogsAside } from "./aside.ts";
import { aim, byId, fillPlate, hang, html, mark, PLATE, say, sync, text } from "./render.ts";
import { doing, roleWord } from "./unitwords.ts";
import { roleName } from "./nouns.ts";
import { fold, psheet } from "./psheet.ts"; import { begunIn, placeIn } from "./kept.ts"; import { locate } from "./scene.ts";
import { mountStepSlot } from "./stepslot.ts";
import { type TrustPost, trustPanel, whereOf } from "./trust.ts";
import { enterWait, waitDialog } from "./waitcard.ts";

// The first alert, dialog or tile loads this layer. The HUD queue and dock follow overlay.ts; document and terminal tiles sit beside the view or in tabs.
// A tile never covers or closes a dialog. One that arrives on its own takes neither focus nor the active tab.

/** `icon` names the header's role icon (iconRef: `doc` by default); `closed` runs when the tile closes, by its × or pushed out by a fifth, or is refused. */
export interface Tile { id: string; title: string; path?: string; body(): HTMLElement; icon?: string; closed?(): void }
export interface TilesIO { render(tiles: Tile[], active: string | undefined): void; enter(tile: Tile): void }
export { type Intel, intel };
export const MAX_TILES = 4;
const CLICKABLE = "a, button, input, textarea, select, summary, label, [role=button]";

export function createTiles(io: TilesIO) {
	let tiles: Tile[] = [], active: string | undefined;
	const draw = () => io.render(tiles, active);
	return {
		get tiles() { return tiles; },
		get active() { return active; },
		/** `focus` is false for a tile that arrives on its own, which never pushes one out: with four open it is refused. Past four the oldest closes. */
		open(tile: Tile, focus = true) {
			if (!focus && tiles.length >= MAX_TILES && !tiles.some((t) => t.id === tile.id)) return void tile.closed?.();
			if (!tiles.some((t) => t.id === tile.id)) (tiles = [...tiles, tile]).slice(0, -MAX_TILES).forEach((t) => t.closed?.());
			tiles = tiles.slice(-MAX_TILES);
			if (focus || !tiles.some((t) => t.id === active)) active = tile.id;
			draw();
			if (focus) io.enter(tiles.find((t) => t.id === tile.id)!);
		},
		close(id: string) {
			const i = tiles.findIndex((t) => t.id === id);
			if (i < 0) return;
			tiles[i]!.closed?.();
			tiles = tiles.filter((t) => t.id !== id);
			if (active === id) active = (tiles[i] ?? tiles[i - 1])?.id;
			draw();
		},
		activate(id: string) {
			active = id;
			draw();
		},
	};
}

/** `post` and `trust` are the demo fixture's stand-ins for the server's session and trust endpoints; `stream` the newest `hello` of the page's stream, as it came. */
export interface PanelDeps { label(ws: string): string; recent(key: string): Promise<Item[]>; /** ADE: the session whose conversation is open (stepslot.ts). */ conversation?(): string | undefined; post?(key: string): SessionPost | undefined; trust?: TrustPost; stream(): string; showTerminal(ws: string, key: string): void; /** The newest snapshot, to find the workspace of a wait's raiser by its key (the head's alert is on the head's base, not the raiser's). */ net?(): Net | undefined }
const dialogEl = () => html(`<section class="dialog" role="dialog" aria-modal="false" tabindex="-1"><header><b class="tag">${m.dialog_alert()}</b><span class="where"></span><button class="zoom" type="button"></button><button class="x" type="button" aria-label="${m.close()}">×</button></header><div class="who">${PLATE}<div><h3></h3><p><em class="role"></em> <span class="state"></span></p></div></div><div class="intel"><h4>${m.last_transmission()}</h4><p class="said">…</p><p class="pending" hidden><b>${m.waiting_on()}</b> <span></span></p></div><div class="ask-root"></div><footer><a class="go">${m.open_comms()}</a><button class="later" type="button">${m.later()}</button><span class="queued"></span></footer></section>`);
const doneEl = () => html(`<li><a class="done-go">${PLATE}<span><b class="name"></b><small></small></span></a></li>`);
const tileEl = () => html(`<section class="tile" tabindex="-1"><header><svg><use data-icon="doc"/></svg><b></b><button class="x" type="button" aria-label="${m.close_document()}">×</button></header><div class="tile-body"></div></section>`);

export function mountPanels(deps: PanelDeps) {
	const [dock, work, row, tabs, button] = [byId("dock", HTMLElement), byId("work", HTMLElement), byId("tiles", HTMLElement), byId("tile-tabs", HTMLElement), byId("alerts", HTMLButtonElement)];
	// Read when the alert arrives (again on a new one), so Open comms lands on the entry the alert was about, not on what came after.
	const intels = new Map<string, Intel>();
	const tell = (el: HTMLElement, a: Alert, it = intels.get(a.key)) => {
		const gone = el.dataset.gone === "true"; // a unit that left the net has no comms to open and nothing it waits on
		text(el, ".said", it?.failed ? m.history_unavailable() : (it?.said ?? m.no_messages()));
		el.querySelector<HTMLElement>(".pending")!.hidden = !it?.pending || gone;
		text(el, ".pending span", it?.pending ?? "");
		aim(el.querySelector(".go")!, gone ? undefined : { view: "session", ws: a.ws, key: unitOf(a), ...(it?.at && { at: it.at }) });
	};
	const learn = (a: Alert, wait: Intel = { said: "…" }) => {
		intels.set(a.key, wait);
		void deps.recent(unitOf(a)).then(intel, () => ({ failed: true })).then((it) => {
			const el = intels.get(a.key) === wait && (intels.set(a.key, it), dock.querySelector<HTMLElement>(`.dialog[data-key="${CSS.escape(a.key)}"]`));
			if (el) tell(el, a);
			if (a.mark === "done") drawDone(stack.queue);
		});
	};
	// Enlarge turns the dock into a wide panel in the middle of the window, for a long question; kept per browser. A phone has no Enlarge: its dialogs take the width.
	const wide = () => dock.classList.contains("wide");
	const zoom = (on: boolean) => {
		dock.classList.toggle("wide", on);
		prefs.set("wide", on); // storage refused: this page keeps the size
		for (const b of dock.querySelectorAll<HTMLButtonElement>(".zoom")) drawZoom(b);
	};
	const drawZoom = (b: HTMLButtonElement) => {
		b.textContent = wide() ? "⤡" : "⤢";
		b.setAttribute("aria-pressed", String(wide()));
		b.setAttribute("aria-label", wide() ? m.dialog_shrink() : m.dialog_enlarge());
		b.title = b.getAttribute("aria-label")!;
	};
	dock.classList.toggle("wide", prefs.get("wide"));
	const fill = (el: HTMLElement, a: Alert, depth: number, queue: Alert[]) => {
		mark(el, a.mark);
		drawZoom(el.querySelector(".zoom")!);
		el.dataset.gone = String(Boolean(a.gone));
		// The ones beneath peek out above the top dialog, smaller and fainter.
		el.style.transform = depth ? `translateY(${-12 * depth}px) scale(${1 - 0.06 * depth})` : "";
		el.style.opacity = String(Math.max(0, 1 - 0.3 * depth));
		el.toggleAttribute("inert", depth > 0);
		el.setAttribute("aria-label", `${a.name}: ${doing(a.note, a.mark)}`);
		fillPlate(el.querySelector(".plate")!, a.role, a.mark, undefined, locate(deps.net?.(), unitOf(a))?.u.duty);
		text(el, "h3", a.name);
		text(el, ".role", ((u) => (u ? roleWord(u.role, u.duty, undefined, u.lead) : roleName(a.role)))(locate(deps.net?.(), unitOf(a))?.u));
		say(el, ".state", a.note, a.mark, a.gone ? m.left_net() : undefined);
		text(el, ".where", deps.label(a.ws));
		text(el, ".tag", a.gone ? m.tag_gone() : ({ waiting: m.tag_question, error: m.tag_error, done: m.tag_finished }[a.mark as "done"] ?? m.tag_update)());
		text(el, ".queued", queue.length ? m.also_queued({ tally: tally(queue) }) : "");
		el.querySelector<HTMLElement>(".later")!.hidden = rankOf(a) !== 0; // a finished one is read once opened: nothing to keep for later
		if (a.trust) return (fillTrust(el, a), psheet(el, { shut: () => {}, aside: () => {} })); // ADE's only dialog: on a phone it is a sheet, put aside and never closed by a swipe
		if (a.wait) return waitDialog(el, a, deps.label(a.ws), () => el.isConnected && !el.classList.contains("leaving") && (stack.raise(el.dataset.key!), stack.close()), to(unitOf(a)), { away: !can(locate(deps.net?.(), unitOf(a))?.base, "input"), box: Boolean(locate(deps.net?.(), unitOf(a))?.base.box), where: (key) => locate(deps.net?.(), key)?.base.id, secretOpen: () => queue.some((x) => x.key === a.wait?.entry?.card?.from?.key && x.pending?.tool === "secret_drop") });
		if (!intels.has(a.key)) learn(a);
		tell(el, a);
		let ask = asks.get(el);
		if (!ask) asks.set(el, (ask = mountAnswer(el.querySelector(".ask-root")!, { key: unitOf(a), post: to(unitOf(a)), box: () => Boolean(locate(deps.net?.(), unitOf(a))?.base.box), show: () => deps.showTerminal(a.ws, unitOf(a)), accepted: (opened) => el.isConnected && !el.classList.contains("leaving") && (stack.raise(el.dataset.key!), stack.close(opened ? "go" : "close"), opened && slot.focus()) }))); // a dialog that sent the user to a terminal reveals nothing queued over it, and the card it opened keeps the focus the closing dialog would give back
		const input = can(locate(deps.net?.(), unitOf(a))?.base, "input");
		ask.update(a.pending, canAnswer(a.mark, document.body.dataset.stale !== "true", input), input ? undefined : m.box_answer_blocked()); // what it waits on, answerable or not; the stream state redraws it (report in main.ts)
	};
	// Finished units wait under the HUD's Finished button, apart from what needs the user: a row goes to the unit's comms and clears it, Clear all clears every one.
	const [doneBtn, donePop, doneList] = [byId("done", HTMLButtonElement), byId("done-pop", HTMLElement), byId("done-list", HTMLElement)];
	const drawDone = (queue: Alert[]) => {
		const done = queue.filter((a) => rankOf(a) !== 0);
		doneBtn.hidden = !done.length;
		doneBtn.textContent = `${m.finished_button()} ${done.length}`;
		[doneBtn.title, doneBtn.dataset.state] = [m.finished_title(), done.some((a) => a.mark === "error") ? "error" : "done"]; // a failure tints the button; it never opens anything
		if (!done.length && donePop.matches(":popover-open")) donePop.hidePopover();
		sync(doneList, done.map((a) => ({ ...a, id: a.key })), doneEl, (el, a) => {
			const it = intels.get(a.key);
			fillPlate(el.querySelector(".plate")!, a.role, a.mark, undefined, locate(deps.net?.(), unitOf(a))?.u.duty);
			text(el, ".name", a.name);
			text(el, "small", `${deps.label(a.ws)} · ${it?.said ?? doing(a.note, a.mark)}`);
			aim(el.querySelector(".done-go")!, { view: "session", ws: a.ws, key: unitOf(a), ...(it?.at && { at: it.at }) });
		});
	};
	byId("done-clear", HTMLButtonElement).textContent = m.clear_all();
	donePop.setAttribute("aria-label", m.finished_title());
	donePop.addEventListener("toggle", (event) => (event as ToggleEvent).newState === "open" && hang(donePop, doneBtn));
	// The router takes the row's click and goes to the comms; the row's unit is read.
	doneList.addEventListener("click", (event) => {
		const row = (event.target as Element).closest<HTMLElement>("li[data-key]");
		if (row) queueMicrotask(() => (stack.resolve([row.dataset.key!]), donePop.hidePopover()));
	});
	byId("done-clear", HTMLButtonElement).addEventListener("click", () => (stack.resolve(stack.queue.map((a) => a.key)), donePop.hidePopover()));
	// A project trust question has no unit: its dialog holds the question's own panel (trust.ts) in place of the last transmission and the comms link.
	const trusts = new WeakMap<HTMLElement, ReturnType<typeof trustPanel>>();
	const fillTrust = (el: HTMLElement, a: Alert) => {
		for (const sel of [".intel", ".go"]) el.querySelector<HTMLElement>(sel)!.hidden = true;
		text(el, "h3", m.trust_title());
		text(el, ".role", whereOf(a.trust!));
		text(el, ".state", ""); // the folder is in the panel, whole
		let panel = trusts.get(el);
		if (!panel) trusts.set(el, (panel = trustPanel(trustPost(deps.trust), () => el.isConnected && !el.classList.contains("leaving") && (stack.raise(el.dataset.key!), stack.close()))));
		if (!el.querySelector(".trust")) el.querySelector(".ask-root")!.replaceChildren(panel);
		panel.update(a.gone ? undefined : a.trust, document.body.dataset.stale !== "true");
	};
	const asks = new WeakMap<HTMLElement, ReturnType<typeof mountAnswer>>(), to = (key: string) => answerPost(key, deps.post);
	const places = new WeakMap<HTMLElement, () => boolean>(), madeDialog = () => ((el) => (places.set(el, placeIn(el.querySelector(".ask-root")!)), el))(dialogEl());
	const aside = dialogsAside<HTMLElement>(), stack = createStack<HTMLElement>({
		render(open, queue) {
			sync(dock, open.map((a) => ({ ...a, id: a.key })), madeDialog, (el, a) => fill(el, a, open.length - 1 - open.findIndex((o) => o.key === a.key), queue));
			// The HUD alert holds what needs the user; finished units are in their own list.
			const asking = queue.filter((a) => rankOf(a) === 0), head = asking[0];
			button.disabled = !head;
			button.dataset.mark = head?.mark ?? "unknown";
			text(button, "#alert-count", String(asking.length));
			button.title = asking.length ? m.alerts_title({ tally: tally(asking) }) : "";
			text(button, "#alert-text", head ? `${head.name} · ${head.trust ? m.trust_title() : doing(head.note, head.mark)}` : m.no_alerts());
			sync(button.querySelector(".faces")!, asking.slice(0, 3).map((a) => ({ ...a, id: a.key })), () => html(PLATE), (face, a) => fillPlate(face, a.role, a.mark, undefined, locate(deps.net?.(), unitOf(a))?.u.duty));
			drawDone(queue);
			work.toggleAttribute("inert", open.at(-1)?.wait !== undefined); // a wait's dialog is modal for presses: a tap on a row or card behind it must not press another wait
		},
		// A dialog he was in takes the focus where he was; else one with a question to answer on its first option, the others on Open comms.
		enter(a) {
			const el = dock.querySelector<HTMLElement>(`[data-key="${CSS.escape(a.key)}"]`);
			if (el && !places.get(el)?.() && !asks.get(el)?.enter() && !enterWait(el)) el.querySelector<HTMLElement>(".go")?.focus(); // a wait's card takes it on its primary button
		},
		focused: () => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined),
		restore: (target) => Boolean(target?.isConnected && !target.closest("[inert]") && (target.focus(), document.activeElement === target)), // a disabled HUD alert does not take it
	});
	button.addEventListener("click", () => stack.next());
	// A dialog beneath the top one is inert, so a click on the part that peeks out falls through to the page: it raises that dialog instead,
	// unless the click really hit something that takes clicks (a HUD button or a link under the strip), which keeps it.
	document.addEventListener("click", (event) => {
		const at = (el: Element) => { const r = el.getBoundingClientRect(); return event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom; };
		const all = [...dock.querySelectorAll<HTMLElement>(".dialog:not(.leaving)")], hit = all.slice(0, -1).reverse().find(at);
		if (event.defaultPrevented || !hit || !all.length || at(all.at(-1)!) || (event.target as Element | null)?.closest?.(CLICKABLE)) return; // a click another listener took (an alert link) or a control under the strip stays its
		event.preventDefault(), event.stopPropagation(), stack.raise(hit.dataset.key!);
	}, true);
	dock.addEventListener("click", (event) => {
		const target = event.target as Element;
		if (target.closest(".zoom")) zoom(!wide());
		else if (target.closest(".x")) stack.close();
		else if (target.closest(".later")) stack.close("later");
		// The link navigates to the unit's comms (the router takes the click); the dialog it came from is done, and nothing queued opens
		// over the comms the user is going to.
		else if (target.closest(".go")) queueMicrotask(() => void stack.close("go"));
	});

	let shown = 0;
	const steps = new Map<string, (on: boolean) => void>(); // in ADE a tile covers the conversation, and Back closes it, but for one he typed in: a phone puts that aside, and on a wider window it stays
	const begun = begunIn(row), tileOf = (id: string) => row.querySelector<HTMLElement>(`.tile[data-key="${CSS.escape(id)}"]`);
	/** Whether they show: a line put aside is one on a phone alone. */
	const stand = () => { const on = !onSettings() && !(narrow() && row.hasAttribute("data-aside")); steps.forEach((say) => say(on)); };
	const step = (list: Tile[]) => {
		for (const [id, say] of steps) if (!list.some((t) => t.id === id)) (say(false), steps.delete(id));
		for (const { id } of list) if (!steps.has(id))
			steps.set(id, sheet(() => { const el = tileOf(id); el && begun(el) ? fold(row) || stand() : tiles.close(id); }));
		stand();
	};
	const fit = () => row.classList.toggle("tabbed", tiles.tiles.length > 1 && work.clientWidth < 460 + tiles.tiles.length * 400);
	const tiles = createTiles({
		render(list, active) {
			if (!list.length) fold(row, false); // the next one opens whole
			step(list);
			row.hidden = !list.length;
			sync(row, list, (t) => {
				const el = tileEl();
				{ const use = el.querySelector("use")!, role = t.icon ?? "doc"; use.dataset.icon = role; use.setAttribute("href", iconRef(role)); }
				el.querySelector(".x")!.setAttribute("aria-label", m.close_tile({ title: t.title }));
				el.querySelector(".tile-body")!.append(t.body());
				el.querySelector(".x")!.addEventListener("click", () => tiles.close(t.id));
				return el;
			}, (el, t) => {
				text(el, "header b", t.title);
				el.classList.toggle("active", t.id === active);
			});
			const docs = list.filter((t) => t.path), names = tabLabels(docs.map((t) => t.path!));
			sync(tabs, list, () => html(`<button type="button" class="tab-btn"></button>`), (el, t) => {
				el.textContent = t.path ? names[docs.indexOf(t)]! : t.title;
				el.title = t.path ?? t.title;
				el.setAttribute("aria-label", t.path ?? t.title);
				el.setAttribute("aria-current", String(t.id === active));
				el.classList.toggle("active", t.id === active);
				el.onclick = () => tiles.activate(t.id);
			});
			row.prepend(tabs);
			tabs.querySelector(".active")?.scrollIntoView?.({ inline: "nearest", block: "nearest" }); // the active tab stays in the one scrolling row
			if (list.length !== shown) {
				shown = list.length;
				fit();
			}
		},
		enter: (t) => (fold(row, false), requestAnimationFrame(() => tileOf(t.id)?.focus())),
	});
	// ADE's sheet of them on a phone: a form he typed in is put aside by a swipe, never lost.
	psheet(row, { shut: () => tiles.active && tiles.close(tiles.active), tab: "more", open: () => tiles.tiles.length > 0, holds: () => begun(), aside: stand });
	onNarrow(stand);
	// fit() needs only the work's width, so it watches a gauge as wide and no height: the work's height changes inside the map's packing report.
	new ResizeObserver(fit).observe(work.appendChild(Object.assign(document.createElement("i"), { className: "gauge" })));
	const terminal = mountTerminals({ tiles, post: to, stream: deps.stream, pad: (t) => keypad({ ...t, away: () => !can(locate(deps.net?.(), t.key)?.base, "input"), enterConfirms: () => document.documentElement.dataset.view === "zen" }) }); // in Zen Enter confirms the pad's confirm (confirmbar.ts)
	const kit = { embed: terminal.embed, watch: terminal.watch, post: to, stream: terminal.id };
	const slot = mountStepSlot({ dock, kit, showTerminal: deps.showTerminal, openPane: (key, name) => terminal.open(key, name, true), conversation: deps.conversation }); // the terminal card (stepslot.ts)
	return {
		tiles,
		stack,
		terminal,
		/** A step an accepted answer left (terminalthen.ts): its card in the dock. */
		step: slot.step,
		/** The page shows another route: the card is its agent's (ADE), and a tile has no step of Back on the settings page. */
		turn: () => (stand(), slot.turn()),
		/** The terminals as Zen's layer uses them (zenterm.ts). */
		kit,
		/** A page key (hotkeys.ts): Space is the HUD alert button's click, F the top dialog's ⤢ (a phone hides it). False when it had nothing to do. */
		hotkey(key: "next" | "zoom") {
			if (key === "next") {
				if (button.disabled) return false;
				stack.next();
				return true;
			}
			const zoomer = [...dock.querySelectorAll<HTMLButtonElement>(".dialog:not(.leaving) .zoom")].at(-1);
			if (!zoomer?.getClientRects().length) return false;
			zoomer.click();
			return true;
		},
		/** A snapshot's alerts: the new ones queue, and the queue drops the ones whose unit moved on. */
		alerts(fresh: Alert[], now: Map<string, Alert>, net?: Net) {
			if (net) slot.follow(net);
			if (inAde()) stack.swap(aside.only((a) => Boolean(a.trust))); // `now` holds the trust questions alone there (pagecore.ts), which says nothing of the other units
			for (const alert of fresh) void (alert.trust || alert.wait || learn(alert), stack.arrive(alert));
			stack.prune((key) => now.get(key));
			if (!inAde()) stack.swap(aside.again);
			if (net) (terminal.refresh(), stack.redraw()); // the pads follow the box too; a remote base's box going unreachable (or back) greys (or frees) the open dialogs
		},
	};
}

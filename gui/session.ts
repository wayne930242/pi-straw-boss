import type { Mark } from "../src/netdata.ts";
import type { Chat, Data, Who } from "./chat.ts";
import { putAway, wakeFoot } from "./adeaway.ts";
import { drawHead } from "./adehead.ts";
import { putFacts } from "./adestate.ts";
import { bare, inAde, RETRY_TEXT } from "./adelimits.ts";
import { sheet } from "./backstack.ts";
import type { mountTail } from "./adetail.ts";
import { answerPost, canAnswer, mountAnswer } from "./answer.ts";
import { narrow } from "./adelimits.ts";
import { drawRowsFold, mountRowsFold, drawMonitors, drawQueued, drawTodos, foldQueue, mountQueueEdit, mountQueueFold } from "./bars.ts";
import { mountComposer } from "./composer.ts";
import type { DocCard } from "../src/documents.ts";
import { docFor, docTile } from "./doc.ts";
import type { Tile } from "./layer.ts";
import { m } from "./sentences.ts"; import { noun } from "./nouns.ts";
import { aimSession } from "./quit.ts"; import { baseTitle, can } from "./boxmodel.ts";
import { aim, aimOpening, html, mark, text } from "./render.ts";
import { roleWord } from "./unitwords.ts";
import { channelOf, locate, type Scene, type Subject, towerBase, wsOf } from "./scene.ts";
import { linkTo } from "./tokens.ts";
import { composerUnit, isParked } from "./sessionfacts.ts";
import { fillAllies } from "./towerallies.ts";
import { fillConversation } from "./towerconv.ts";
import { fillMemory } from "./towermemory.ts";
import { fillNotices } from "./towernotes.ts";
import { statusLine } from "./towermodel.ts";
import { termHold } from "./towerturns.ts";
import { h } from "./dom.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import { fillHeadActs } from "./headacts.ts";
import { fillAuto } from "./auto.ts";
import { fillBoard } from "./board.ts";
import { fillHeadAsks, fillHeadLog, fillHeadTitle, headMemory, remember } from "./headpage.ts";
import { fillAskList } from "./asklist.ts";
import { fillRunDialogs } from "./rundialogs.ts";
import { post } from "./post.ts";
import { type Target, targetsOf } from "./targets.ts";
import { mountTarget, type TargetPicker } from "./targetpicker.ts";

let looks: Promise<unknown> | undefined;
/** ADE's look of the conversation, loaded the first time the page shows it; without it the conversation still reads. */
const adeLook = () => (looks ??= import("./adetalk.css").catch(() => {}));

// The session switches between chat (its own chunk) and the terminal. A phone's Info opens the dossier full-screen.

const COMMS = () => `<div class="comms-in C"><header class="comms-head"><a class="head-back" data-back aria-label="${m.back()}">‹</a><span class="logo"><svg><use class="head-icon" data-icon="comms"/></svg></span><div class="head-id"><h2><small class="head-kicker" data-m="comms">${noun("comms")}</small> <span class="head-title"></span></h2><p class="head-line"></p><div class="allies comms-allies" hidden></div></div><div class="modes" role="group"><button type="button" data-mode="chat" aria-pressed="true" data-m="comms">${noun("comms")}</button><button type="button" data-mode="term" aria-pressed="false">${m.terminal()}</button></div><span class="chan link" data-state="live"><i></i><b>${m.channel_open()}</b></span><button type="button" class="pair-btn head-info">${m.info()}</button><span class="menu head-menu"><button type="button" class="pair-btn menu-btn" popovertarget="head-pop" aria-haspopup="true" aria-label="${m.menu_more()}" title="${m.menu_more()}">⋯</button><div class="menu-pop hud-pop" id="head-pop" popover role="group" aria-label="${m.menu_more()}"><button type="button" class="pair-btn head-main" hidden></button><button type="button" class="pair-btn head-viewer" hidden></button><button type="button" class="quit-btn head-quit" data-close="unit" hidden></button></div></span></header><div class="chat-root"></div><p class="command-state"></p><p class="command-receipts" role="status"></p><div class="ade-state" role="status" hidden></div><div class="tower-notes"><p class="head-absent" hidden></p><div class="head-auto" hidden></div><section class="boss-asks" hidden></section><details class="head-log" hidden><summary><b></b><span></span></summary><div class="head-asks" role="group"></div></details><details class="head-board" hidden><summary><b></b><i class="board-mini" aria-hidden="true"></i><span></span></summary><div class="board-rows"></div></details><div class="tower-conv" hidden></div><div class="tower-notices"></div><div class="tower-memory" hidden></div></div><button type="button" class="ade-rows-fold" aria-expanded="false" hidden></button><div class="queue-bar" hidden><button type="button" class="queue-fold" aria-expanded="false"><b></b></button></div><div class="queue-list" hidden></div><div class="queue-act" hidden><button type="button" class="cmp-alt">${m.queue_edit()}</button></div><details class="todos" hidden><summary><b></b><span></span></summary><ol></ol></details><details class="monitors" hidden><summary><b></b><span></span></summary><ul></ul></details><div class="run-dialogs" role="group" hidden></div><div class="ask-root"></div><div class="head-acts" hidden></div><div class="composer-root"></div><div class="term-root" hidden></div></div>`;

export interface SessionDeps {
	view: HTMLElement; data(key: string): Data; openTile(tile: Tile, focus?: boolean): void; /** Shows a document he asked for in the conversation, where the page shows them; a tile without it. */ openDoc?(unit: string, card: DocCard): void; embedTerminal(key: string, name: string, host: HTMLElement): Promise<() => void>; online(): boolean;
	/** Shows or hides the dossier over the comms (a phone's Info); with no word, the one it is not. */
	fullScreen(on?: boolean): void;
	/** The page is in ADE (ade.ts): the terminal opens under the conversation, which stays. */
	ade?(): boolean;
	/** The comms are mounted: the history that waited goes into the log and the views draw. */
	opened(): void;
}

export function mountSession(scene: Readonly<Scene>, { view, data, openTile, openDoc = (unit, card) => openTile(docTile(unit, card)), embedTerminal, online, fullScreen, opened, ade = () => false }: SessionDeps) {
	let chat: Chat | undefined, composer: ReturnType<typeof mountComposer> | undefined, asker: ReturnType<typeof mountAnswer> | undefined, entering = 0;
	let unembed: (() => void) | undefined, pendingMode: "term" | undefined, modeTurn = 0, shown: "chat" | "term" = "chat", under = false, held: string | undefined, writing = false, cut = false, onward: { key: string; term: boolean; typing: boolean; sink: boolean } | undefined; // onward: the session the page goes on to by itself, and how it leaves the one before; writing: he was in the box of the one before, and this one's has not taken him yet; cut: the same, since a question shut the box he was in, or the new session opened on one (ADE)
	/** ADE: the conversation of the session before stays over the new one, which is made under it, until that one's box takes words: a box that is taken out of the page loses the keys pressed meanwhile, and an open composition. */
	let before: { to: string; comms: Element; box: HTMLElement; release(to: string): void } | undefined, composing: EventTarget | null = null;
	view.addEventListener("compositionstart", (e) => (composing = e.target));
	view.addEventListener("compositionend", () => ((composing = null), setTimeout(() => composer && !late() && resume()))); // the browser is done with the box by then
	const late = () => ade() && !scene.info;
	/** Keeps the box he types in while the page goes on to `to`; false when he is in none. */
	function keep(to: string) {
		const box = composer?.box, comms = view.querySelector(".comms-in");
		if (before) for (const el of [...view.children]) el !== before.comms && el.remove(); // it went on once more: the one between was never shown
		else if (comms && box && !box.disabled && document.activeElement === box) before = { to, comms, box, release: composer!.hold() };
		if (before) before.to = to;
		return Boolean(before);
	}
	/** He went to another page meanwhile: his words go where the agent went. */
	const drop = () => (before?.release(before.to), (before = undefined));
	/** What stands where a tower's terminal would be while the sb server's service has no run live (the server answers its keys and mirror with 409): a sentence, and no pad over an empty box. */
	const holdOf = (key: string) => termHold(locate(scene.net, key)?.u.service);
	const termStep = sheet(() => setMode("chat")); // in ADE Back closes the terminal
	let tail: ReturnType<typeof mountTail> | undefined; // what stands at the end of the log in ADE
	/** Focus that fell to the page (the dialog that opened this route closed, its link gone) lands in the comms: the box, or the log on a touch screen. */
	const claim = () => setTimeout(() => scene.route.view === "session" && (document.activeElement ?? document.body) === document.body && (matchMedia("(pointer: fine)").matches && composer?.ready() ? composer.box : chat?.log)?.focus({ preventScroll: true }));

	let target: Target | undefined, picker: TargetPicker | undefined;
	/** The note after a direct send: where the line went, and its tower's comms one click away (no navigation by itself). `to` is a workspace id, or the label a typed `@` named. */
	function sentTo(note: HTMLElement, to: string) {
		const base = scene.net?.bases.find((b) => b.id === to) ?? scene.net?.bases.find((b) => b.label === to), name = base?.label ?? to;
		const route = base?.tower ? { view: "session" as const, ws: base.id, key: base.tower.key } : base ? { view: "workspace" as const, ws: base.id } : undefined;
		note.replaceChildren(m.direct_sent({ name }), ...(route ? [" · ", linkTo(route, m.direct_open())] : []));
	}
	async function enter(key: string) {
		const own = onward?.key === key ? onward : undefined;
		onward = undefined;
		const turn = ++entering, { mountChat, mountTail } = await import("./chat.ts");
		if (inAde()) await adeLook();
		if (turn !== entering || scene.route.view !== "session") return;
		before ? view.prepend(html(COMMS())) : view.replaceChildren(html(COMMS())); // first, so that it is the one everything here finds
		shown = "chat";
		const who = (): Who => locate(scene.net, key)?.u ?? { key, name: scene.info?.name ?? key, role: scene.info?.role ?? "member", mark: "unknown" as Mark };
		const link = (name: string) => {
			const hit = locate(scene.net, key), sub = hit?.u.subs.find((s) => s.name === name) ?? scene.net?.bases.flatMap((b) => [...b.tabs.flatMap((t) => t.units), ...b.outside]).find((x) => x.name === name);
			return sub && linkTo({ view: "session", ws: locate(scene.net, sub.key)?.base.id ?? wsOf(scene), key: sub.key }, name);
		};
		const opener = (path: string, reason?: string, card = docFor(locate(scene.net, key)?.u.docs, scene.info?.header?.cwd, path, reason)) => card && card.cap !== "" && (() => openDoc(who().name, card)); // no `cap`: an operated computer keeps its documents (src/server/operatesanitize.ts)
		chat = mountChat(view.querySelector(".chat-root")!, data(key), { who, link, docFor: opener, page: true, away: () => !can(locate(scene.net, key)?.base, "input"), net: () => scene.net });
		const raw = answerPost(key, () => data(key).post), headRoute = scene.route.view === "session" && scene.route.ws === HEAD_KEY;
		// The head page's target (docs/specs/2026-11-24-zen-f.md §6): a button before `+` with its list; the target holds for the page, and a direct send stays here with a quiet note linking that tower's comms.
		target = undefined;
		picker = headRoute ? mountTarget({ rows: () => targetsOf(scene.net, [], noun("head_tower")), chosen: () => target?.ws ?? HEAD_KEY, pick: (t) => ((target = t.ws === HEAD_KEY ? undefined : t), composer?.redraw(), composer?.box.focus()) }) : undefined;
		const note = h("p", { class: "direct-note", role: "status" });
		const send: typeof raw = (action, body) => raw(action, body).then((r) => (headRoute && action === "input" && typeof body.to === "string" && r.ok && sentTo(note, body.to), r));
		[composer, asker] = [mountComposer(view.querySelector(".composer-root")!, key, send, undefined, { commands: { row: true, terminal: () => setMode("term") }, ...(picker && { target: { button: picker.button, to: () => target?.ws, placeholder: () => (target ? m.placeholder_direct({ name: target.label }) : undefined) } }) }), mountAnswer(view.querySelector(".ask-root")!, { key, post: send, box: () => Boolean(locate(scene.net, key)?.base.box), show: () => setMode("term") })];
		tail = mountTail({ chat, ask: view.querySelector<HTMLElement>(".ask-root")!, home: view.querySelector<HTMLElement>(".head-acts")!, post: (k) => answerPost(k, () => data(k).post), retry: () => composer?.sendText(RETRY_TEXT) ?? Promise.resolve("refused" as const), terminal: () => setMode("term") });
		if (picker) ((view.querySelector(".composer-root .composer") ?? view.querySelector(".composer-root"))!.append(note), view.querySelector(".comms-in")!.append(picker.veil)); // the note at the composer's foot
		mountQueueEdit(view, () => composer?.takeQueue() ?? Promise.resolve());
		mountQueueFold(view);
		mountRowsFold(view);
		view.querySelectorAll<HTMLButtonElement>(".modes button").forEach((b) => (b.onclick = () => setMode(ade() && shown === "term" ? "chat" : (b.dataset.mode as "chat" | "term"))));
		view.querySelector<HTMLElement>(".head-info")!.onclick = () => fullScreen(ade() ? undefined : true);
		if (pendingMode === "term") setMode("term");
		else if (own?.term) setMode("term", true);
		pendingMode = undefined;
		chat.reveal(scene.route.at);
		opened();
		if (!own) claim(); // a move he did not ask for takes no focus, but that of a box he was typing in (`resume`)
	}
	/** He goes on typing in the box he was in, as soon as it takes words, unless he has put the focus somewhere himself meanwhile. */
	function resume() {
		if (!composer || (before && composing === before.box)) return; // the end of the composition comes back here
		if (before) {
			const { to, comms, box, release } = before;
			before = undefined;
			release(to);
			if (document.activeElement !== box) writing = false; // it was there for him all the while: he left it himself
			else if (!composer.box.disabled) composer.box.focus({ preventScroll: true }); // from box to box, with none between: a phone keeps its keyboard
			comms.remove();
			if (writing && unplaced()) (hush(), (cut = true)); // it opened on a question
		}
		if (!writing) return;
		// A box shut by a question waits for its answer, and he gives it there; a browser takes the focus off the shut box only when it next draws, so until then it is still his.
		writing = document.activeElement === composer.box || unplaced() || Boolean(view.querySelector(".ask-root")?.contains(document.activeElement));
		if (writing && !composer.box.disabled) ((!cut || matchMedia("(pointer: fine)").matches) && composer.box.focus({ preventScroll: true }), (writing = false)); // after a question the keyboard of a touch screen is gone, and would open over what he reads
		cut &&= writing;
	}
	/** Nothing on the page has the focus by his own choice. */
	const unplaced = () => ((at) => !at || at === document.body || at === view)(document.activeElement);
	/** He was typing in the session before, in its terminal or in a box whose successor is not here yet: what he types on goes nowhere, not to the page's keys either, until he puts the focus somewhere. */
	function hush() {
		Object.assign(view, { tabIndex: -1 }).setAttribute("data-hush", "");
		view.focus({ preventScroll: true });
		view.addEventListener("blur", unhush, { once: true });
	}
	const unhush = () => ["tabindex", "data-hush"].forEach((a) => view.removeAttribute(a));
	/** ADE's header pill of an error: to the card at the end of the log; with none there, to the facts. */
	function toError() {
		const card = view.querySelector<HTMLElement>(".ade-error");
		if (!card) return fullScreen(true);
		card.scrollIntoView({ block: "nearest" });
		card.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
	}
	/** The session view shows its chat or its terminal, one at a time; the terminal mirrors the pane only while it shows. */
	function setMode(mode: "chat" | "term", quiet = false) { // quiet: the page went on by itself, and his keys never go into another session's terminal for it
		if (scene.route.view !== "session") return;
		const key = scene.route.key, root = view.querySelector<HTMLElement>(".comms-in"), instead = mode === "term" && !ade(); // instead: the terminal takes the conversation's place
		if (!root) return void (pendingMode = mode === "term" ? "term" : undefined);
		[shown, under] = [mode, ade()];
		termStep(mode === "term");
		root.querySelectorAll<HTMLButtonElement>(".modes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
		for (const sel of [".chat-root", ".ask-root", ".composer-root"]) {
			const part = root.querySelector<HTMLElement>(sel)!, at = document.activeElement as HTMLElement | null;
			// The terminal has the keys now: whatever the chat held (the composer's box) lets go, or a soft keyboard stays open for a hidden box and keys typed go there.
			if (instead && at && part.contains(at)) at.blur();
			part.hidden = instead;
		}
		const host = root.querySelector<HTMLElement>(".term-root")!;
		host.hidden = mode !== "term";
		root.classList.toggle("in-term", instead);
		unembed?.();
		unembed = undefined;
		if (mode !== "term") return claim();
		const turn = ++modeTurn, name = locate(scene.net, key)?.u.name ?? scene.info?.name ?? key;
		if ((held = holdOf(key))) return host.replaceChildren(h("p", { class: "term-hold", role: "status" }, held));
		// Switching to the terminal gives it the keyboard once, on a desktop; a phone opens its soft keyboard with the terminal's Keyboard button (a focus without a tap does not open it).
		void embedTerminal(key, name, host).then((off) => (turn === modeTurn && scene.route.view === "session" && scene.route.key === key ? ((unembed = off), !quiet && matchMedia("(pointer: fine)").matches && host.querySelector<HTMLElement>(".term-sink")?.focus({ preventScroll: true })) : off()));
	}
	/** ADE: a conversation that is not here yet says so and takes nothing; one without a word yet offers a first one (sb-quiet, frames 16 and 17). */
	function fillState(head: boolean) {
		const box = view.querySelector<HTMLElement>(".ade-state"), away = late();
		if (!box) return;
		view.querySelector(".composer-root")!.toggleAttribute("inert", away);
		if (!away) resume();
		const first = ade() && !away && !head && composer?.ready() && view.querySelector(".chat-list > .chat-empty"), say = away ? "late" : first ? "first" : "";
		text(view, ".head-info", ade() ? m.ade_info() : m.info());
		box.hidden = !say;
		if (!say || box.dataset.say === say) return;
		box.dataset.say = say;
		const go = h("button", { type: "button", class: "ade-first" }, m.ade_first_ask()), key = scene.route.view === "session" ? scene.route.key : "";
		go.onclick = () => ((go.disabled = true), void answerPost(key, () => data(key).post)("input", { text: m.ade_first_send(), as: "send" }).then((r) => r.ok || ((go.disabled = false), (go.textContent = String(r.body.reason ?? m.refused({ status: r.status }))))));
		box.replaceChildren(...(away ? [h("p", null, m.ade_loading())] : [h("h3", null, m.ade_first()), h("p", null, m.ade_first_more()), go]));
	}
	return {
		get chat() { return chat; },
		/** The page is about to go on to `key` by itself: in the mode it is in, and with the keyboard only if he is in the box. */
		onward: (key: string) => void (onward = { key, term: shown === "term", typing: (writing && unplaced()) || Boolean(composer && document.activeElement === composer.box) || Boolean(before && document.activeElement === before.box), sink: Boolean(document.activeElement?.matches(".term-sink") && view.contains(document.activeElement)) }),
		/** A session other than the one shown: the comms start over for `key`. */
		open(key: string) {
			[writing, cut] = [onward?.key === key && onward.typing, false];
			const kept = ade() && writing && keep(key);
			[chat, composer, asker, tail, picker, target] = [undefined, undefined, undefined, undefined, undefined, undefined];
			if (!kept) {
				drop();
				delete view.dataset.role; // the role of the unit before is not this one's until the next draw
				view.replaceChildren(html(`<p class="lost">${m.opening_channel()}</p>`));
			}
			!kept && (writing || (onward?.key === key && onward.sink)) ? hush() : unhush(); // a view that was hidden may never have told of its blur
			void enter(key);
		},
		/** A route that is not a session: its comms go, since entries that wait hidden with content-visibility keep a page with moving parts producing frames. */
		close() {
			entering++, (writing = cut = false), drop();
			(chat = composer = asker = tail = undefined), (picker = target = undefined), view.replaceChildren();
			delete view.dataset.role;
		},
		reveal(at?: string) {
			chat?.reveal(at);
			claim();
		},
		leaveMode: () => (modeTurn++, unembed?.(), (unembed = undefined), termStep(false), composer?.dismiss()),
		/** Shows the session's terminal: its view, in terminal mode (an alert's "terminal" asks for it). */
		terminal(key: string) {
			if (scene.route.view === "session" && scene.route.key === key) setMode("term");
			else pendingMode = "term";
		},
		/** The header's Comms | Terminal switch, name and channel, then the bars, the live line, and the composer and its question panel, all of the same unit. */
		draw({ u, hit, mk, state, name }: Subject, soon = false) {
			if (before && !composer) return; // the conversation on show is the session's before
			const isHead = hit?.base.id === HEAD_KEY, headUnit = isHead ? scene.net?.head : undefined, role = u?.role ?? scene.info?.role;
			if (role) view.dataset.role = role; // a theme dresses the page by it (Raven Keep's rooms)
			view.querySelector<HTMLElement>(".modes")?.toggleAttribute("hidden", !u?.control || headUnit?.state === "absent"); // the head has no terminal before it exists
			const adeNow = inAde(), last = adeNow ? chat?.last() : undefined; // ADE: what stands at the end of the log, and the tokens, which a compaction has just made old and nobody knows while the log's end is not mounted
			if (adeNow) void adeLook();
			const put = adeNow && !u && scene.route.view === "session" ? putAway(scene.net, scene.route.key) : undefined;
			chat?.look();
			chat?.docs();
			chat?.box();
			chat?.runs((u?.service?.localRuns ?? []).filter((r) => r.kind === "conversation"));
			const head = view.querySelector<HTMLElement>(".comms-head");
			if (head) {
				mark(head, mk); // the head glows while the unit is commanding
				drawHead(head.querySelector<HTMLElement>(".head-id")!, ade() ? scene.net : undefined, u ? { ...u, tower: u.role === "tower" } : put && putFacts(put), { info: () => fullScreen(true), error: toError });
				// An ally run's comms are a unit the net lists only on its tower's chip (src/net.ts): the history names it by its device, and the page says what it is.
				const ally = !u && scene.info?.role === "ally", eventRun = !u && scene.info?.role === "run";
				const named = u?.name ?? put?.name ?? scene.info?.name ?? "";
				text(head, "h2 span", ally ? m.ally_run({ device: scene.info?.name ?? "" }) : eventRun ? m.event_run({ id: scene.info?.name ?? "" }) : ade() ? bare(named) : named);
				const project = (hit && baseTitle(hit.base)) ?? ((ally || eventRun) ? scene.net?.bases.find((b) => b.id === wsOf(scene))?.label : undefined); // ADE's header names it alone: the facts tell the rest
				text(head, "p", ade() ? (project ?? put?.project ?? "") : [project, hit?.squad && m.squad_label({ label: hit.squad }), u?.service && statusLine(u.service, mk), ally && noun("role_ally"), eventRun && noun("role_run"), u?.duty && roleWord(u.role, u.duty, u.todo?.graph, u.lead, u.command)].filter(Boolean).join(" · "));
				fillAllies(view.querySelector<HTMLElement>(".comms-allies")!, hit?.base.id ?? wsOf(scene), u?.service);
				const chan = head.querySelector<HTMLElement>(".chan")!, kind = channelOf(u, state, ally || eventRun);
				chan.dataset.state = kind === "live" ? "live" : "closed";
				text(chan, "b", { live: m.channel_open, readonly: m.channel_readonly, closed: m.channel_closed, none: m.no_channel }[kind]());
				chan.hidden = headUnit?.state === "absent"; // the first message makes the head: "not open" and "channel open" would contradict
				chan.title = chan.querySelector("b")!.textContent ?? ""; // a phone shows the dot alone
				// A tower's comms open a main in its base (main.ts opens the same tile the map's "+ Main" does); no other unit has the button.
				const add = head.querySelector<HTMLButtonElement>(".head-main")!, base = towerBase(hit);
				add.hidden = !base;
				head.toggleAttribute("data-tower", Boolean(base) || isHead); // a phone puts a tower's + Main and Quit tower behind the `⋯`; any other unit's Quit stays in the row
				if (base) (aimOpening(add, base), (add.title = m.open_main_title({ base: base.label })));
				// Headless runs: a tower has no pane of its own; Open viewer asks the server for a viewer tab on this computer (`ensure-tower {view: true}`; docs/specs/2026-11-23-f-entry.md §2.8).
				const viewer = head.querySelector<HTMLButtonElement>(".head-viewer")!, ws = hit?.base.id;
				viewer.hidden = !base || !u?.service?.headless || Boolean(u.service.viewer) || !online();
				if (!viewer.hidden && ws) [viewer.textContent, viewer.title, viewer.onclick] = [m.tower_open_viewer(), m.tower_open_viewer_title(), () => void post(`tower/${encodeURIComponent(ws)}/viewer`, {}).then((r) => (viewer.title = r.ok ? m.tower_viewer_opened() : String(r.body.reason ?? m.refused({ status: r.status }))))];
				aimSession(head.querySelector(".head-quit")!, hit); // the map's Quit for this unit: the same confirmation, request, and refusals (quit.ts)
				aim(head.querySelector(".head-back")!, isHead ? { view: "map" } : { view: "workspace", ws: wsOf(scene) }); // a phone's full-screen comms go back with it: to the page before, or up when the page opened here
				head.toggleAttribute("data-head", isHead);
				if (headUnit) {
					// The head tower: the crown, its title and state line, and its own Close (head/close, asked once) in place of a tower's Quit (quit.ts).
					fillHeadTitle(view, headUnit);
					const close = head.querySelector<HTMLButtonElement>(".head-quit")!;
					Object.assign(close.dataset, { close: "head", name: noun("head_tower") });
					[close.textContent, close.hidden] = [m.head_close(), true]; // Close lives in the row above the composer (headacts.ts)
				}
			}
			const asks = view.querySelector<HTMLElement>(".head-asks");
			if (asks) (fillHeadAsks(asks, headUnit, scene.net), fillHeadLog(view.querySelector<HTMLElement>(".head-log")!, headUnit, scene.net));
			const auto = view.querySelector<HTMLElement>(".head-auto");
			if (auto) fillAuto(auto, isHead ? scene.net : undefined); // the head request to start auto mode waits for the boss tap here (docs/specs/2026-11-09-auto-mode.md, D9)
			const board = view.querySelector<HTMLElement>(".head-board");
			if (board) fillBoard(board, isHead ? scene.net : undefined); // the work board is the head page's own (docs/specs/2026-11-09-board-view.md)
			if (headUnit?.said) remember(headUnit.said); // the head page shows its newest words: the header's dot is for what comes after
			const dialogs = view.querySelector<HTMLElement>(".run-dialogs");
			if (dialogs) fillRunDialogs(dialogs, isHead ? HEAD_KEY : hit?.base.id ?? wsOf(scene), scene.info?.dialogs);
			drawTodos(view, scene.info?.todos, { net: scene.net, main: u?.key });
			drawMonitors(view, u?.monitors);
			const back = ade() && narrow(); // there every row stays in view, and nothing folds
			drawQueued(view, u?.queued, u?.key, Boolean(u?.service), back);
			foldQueue(view, back ? 0 : u?.queued?.length ?? 0);
			drawRowsFold(view, ade(), scene.info?.todos, u?.monitors?.length);
			const notes = view.querySelector<HTMLElement>(".tower-notices");
			const waitCards = notes && fillNotices(notes, hit?.base.id ?? wsOf(scene), u?.service, u?.key, (k) => locate(scene.net, k)?.base.id, Boolean(hit?.base.box));
			const bossAsks = view.querySelector<HTMLElement>(".boss-asks");
			if (bossAsks) fillAskList(bossAsks, isHead ? scene.net?.asks : undefined, waitCards ?? undefined);
			if (notes) (fillHeadActs(view.querySelector<HTMLElement>(".head-acts")!, isHead ? u?.service : undefined, isHead && headUnit?.state !== "absent"), fillConversation(view.querySelector<HTMLElement>(".tower-conv")!, hit?.base.id ?? wsOf(scene), isHead ? undefined : u?.service), fillMemory(view.querySelector<HTMLElement>(".tower-memory")!, hit?.base.id ?? wsOf(scene), isHead ? headMemory(u?.service?.memory) : u?.service?.memory)); // the head's page is the conversation and its composer: its actions sit beside the composer (headacts.ts), it has no conversation line and its memory shows only when there is something to read (headpage.ts)
			if (shown === "term" && (holdOf(u?.key ?? "") !== held || under !== ade())) setMode("term", under !== ade()); // the tower woke or went to stand by: the terminal or its sentence changes; or the page went to ADE or out of it
			if (picker) (picker.button.hidden = !(isHead && u?.service?.headless), picker.button.hidden && ((target = undefined), picker.close(false)), picker.sync()); // headless runs only: with them off the server refuses `to`, and there is no button
			const typing = adeNow && composer && !composer.box.disabled && document.activeElement === composer.box;
			composer?.update({ ...(put && { foot: wakeFoot(put, { live: online(), at: Date.now(), post }) }), ...composerUnit(u, { name, mk, state, online: online() && can(hit?.base, "input"), away: !can(hit?.base, "input"), role: scene.info?.role, head: isHead, ctx: adeNow && (!last?.answer || last.compacted) ? undefined : scene.ctx, soon: soon && !put, parked: !u && isParked(scene) }) });
			if (typing && composer!.box.disabled) writing = cut = true;
			else if (cut && !adeNow) writing = cut = false;
			const fault = last?.answer?.stop === "error" && !last.compacted && !last.followed && !["working", "commanding", "waiting"].includes(mk) ? last.answer : undefined, ready = Boolean(composer?.ready());
			tail?.update({ net: scene.net, key: u?.key ?? put?.session, u, todos: scene.info?.todos, live: online() && can(hit?.base, "input"), fault, ready, control: Boolean(u?.control), model: composer?.commands().find((c) => c.name === "model")?.run });
			asker?.update(u?.pending, canAnswer(mk, Boolean(u?.control), online() && can(hit?.base, "input")), can(hit?.base, "input") ? undefined : m.box_answer_blocked()); // its dialog above the composer, answerable or not; an away box's says why, as Zen's and the dock's do
			fillState(isHead);
		},
	};
}

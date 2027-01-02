import type { Net } from "../src/contracts/snapshot.ts";
import type { ModeName } from "../src/views.ts";
import { narrow } from "./adelimits.ts";
import { learn, sessionOf } from "./agent.ts";
import { type Alert, alertsOf, arrivals, unitOf } from "./alerts.ts";
import { rulesOf } from "./faces.ts";
import type { Hotkey } from "./hotkeys.ts";
import { linkChime } from "./linkbar.ts";
import { formatRoute, type Route, upOf, watchOf } from "./router.ts";
import { CONNECTING, type Status } from "./stream.ts";
import type { StepOpen } from "./terminalthen.ts";
import { unitsOf, waitingOf } from "./units.ts";
import type { PageView } from "./view.ts";
import type { PageMode } from "./mode.ts";
import type { PairRequest } from "./pairs.ts";
import { mountFace, ownFace } from "./viewface.ts";
import type { Exit, Term } from "./zentypes.ts";

// What the page decides, apart from what it draws: the face (Zen or the device's theme), the route, the stream's state and watch, and where each snapshot goes. main.ts builds the parts (DOM, chunks, the stream) and hands them in;
// this module holds the state and the rules over them, so tests/pagecore.test.ts can run the page's wiring with plain fakes (Z3R-F006). No events and no registry: the page calls these functions, and they call the parts it gave.
/** An Escape keydown, as far as the page reads it. */
export interface Esc { key: string; defaultPrevented: boolean; isComposing: boolean; keyCode?: number; preventDefault(): void; stopPropagation(): void }
/** The Zen layer, as the page drives it. `escape` says whether it took the key. `key`: a Zen key of the keymap (hotkeys.ts), true when the layer did it. */
export interface ZenFace { key(hotkey: Hotkey): boolean; net(alerts: Map<string, Alert>, net: Net): void; /** The pair requests the server lists now (lanwait.ts); Zen shows one as a card. */ pairs(list: PairRequest[]): void; show(): void; hide(): void; refresh(): void; escape(e: Esc): boolean; /** A terminal in the layer's own screen (zenterm.ts). */ terminal(t: Term): void; /** A step an answer left, as the layer's terminal card. */ step(s: StepOpen): void; /** The server's build changed: `go` (the page's reload) runs when the layer is on the breathing circle with nothing open, or at once while hidden, and never while an answer begun would be lost (zen.ts). */ upgrade(go: () => void): void }
/** The overlay layer (the dialogs and tiles), as the page drives it. */
interface PanelsFace { /** A page key for the dialogs (layer.ts); false when it had nothing to do. */ hotkey(key: "next" | "zoom"): boolean; stack: { /** The open dialog, if any, takes the focus. */ enter(): void; show(a: Alert): void; close(how?: "go"): boolean }; /** A step an answer left, as the dock's terminal card. */ step(s: StepOpen, net?: Net): void }
/** The focus views (the base, the session's comms and dossier). */
interface FocusFace { terminal(key: string): void }
export interface PageIo {
	view: Pick<PageView, "view" | "refresh" | "onChange">;
	/** The page's mode on this device (mode.ts). */
	mode: Pick<PageMode, "now" | "set">;
	/** The Zen layer's box. */
	zenEl: Pick<HTMLElement, "hidden">;
	/** The Zen layer once its chunk is here, or none yet. */
	zen(): ZenFace | undefined;
	/** The Zen layer, fetching its chunk first when it is not here. */
	withZen(call: (z: ZenFace) => void): void;
	hidden(): boolean;
	/** The face was drawn: the theme's parts and the tab icon follow it (main.ts). */
	faced(): void;
	/** The settings page's own Back. */
	leaveSettings(): void;
	/** The stream asked for another watch; nothing before the stream has started. */
	restart(): void;
	/** The tab icon shows `n` waiting (none: the plain icon). */
	icon(n: number): void;
	link(link: Net["link"]): void;
	/** The clips and reminders for what arrived. */
	signal(fresh: Alert[]): void;
	/** Standard's page for a snapshot while it is shown: the header, the alert queue (`fresh` arrived), the timeline, and the focus views. */
	draw(net: Net, fresh: Alert[], now: Map<string, Alert>): void;
	/** The map, drawn while its route is the page's. */
	map(net: Net): void;
	/** A route change's DOM: the views shown, hidden, and entered. */
	navigate(next: Route, before: Route): void;
	/** The map laid out again after it comes back in view. */
	layout(): void;
	/** The overlay layer once its chunk is here, or none yet. */
	panels(): PanelsFace | undefined;
	/** The overlay layer, fetching its chunk first when it is not here. */
	withPanels(call: (p: PanelsFace) => void): void;
	/** The focus views; a call made before their chunk is here waits for it, in order. */
	withFocus(call: (f: FocusFace) => void): void;
	/** ADE's page once its chunk is here (ade.ts): Escape is its own there. */
	ade?(): { escape(): boolean } | undefined;
	/** The router moves the page to a route; `instead`: in place of the history entry shown. */
	go(route: Route, instead?: boolean): void;
	/** How far down the page is scrolled, and to scroll it there at once. */
	scrolled(): number;
	scroll(y: number): void;
	/** A modal (a confirmation, the lightbox, an open popover) holds the keyboard. */
	modal(): boolean;
	/** The question clip for new link notices that need the boss, when Sound effects is on. */
	chime(): void;
}

export function createPage(io: PageIo) {
	let current: Route = { view: "map" }, latest: Net | undefined, pending: Net | undefined, shown: Net | undefined, status: Status = CONNECTING;
	let known: Map<string, Alert> | undefined, heard: Map<string, Alert> | undefined, zenKey: string | null = null, watching: string | null = null, pairList: PairRequest[] = [];
	/** The mode is ADE. Dashboard and Zen share one route, ADE keeps its own: `kept` is where the side that is off was, `under` the last route that was not the settings page. */
	const inAde = (name = io.mode.now()) => name === "ade", side = (name?: ModeName) => (inAde(name) ? "ade" : "page"), kept: { ade?: Route; page?: Route } = {};
	let under: Route = current;
	/** Where Dashboard was when the switch took the page off it: its route and how far down it was. Zen hides the page, which then has no height to be scrolled in, and so does ADE. */
	let place: { at: string; y: number } | undefined;
	// `own()`: the mode's own look while the page shows it, which is never over the settings page (it sets the mode aside, ZNR-F004). `zenOn()`: that look is Zen. `rules()`: the face's row (faces.ts).
	const own = () => ownFace({ mode: io.mode.now(), settings: current.view === "settings" }), zenOn = () => own() === "zen", rules = () => rulesOf(own() ?? io.view.view());
	/** The route as the net has it: an agent's is the session that stands for it. */
	const drawn = () => (current.view === "agent" ? sessionOf(current.agent) ?? current : current);
	/** What the stream is asked to watch: the companion's session while Zen shows one, else the route's. */
	const watch = () => (zenOn() && zenKey) || watchOf(drawn(), latest?.head?.key);
	function rewatch() {
		const next = watch();
		if (next === watching) return;
		watching = next;
		io.restart();
	}
	/** The tab icon carries the count of units waiting on an answer, and every project trust question; Zen shows none. */
	const badge = (net: Net) => io.icon(rules().count ? waitingOf(unitsOf(net).map((r) => r.unit)).length + (net.trust?.length ?? 0) + [...alertsOf(net, Date.now()).values()].filter((a) => a.wait).length : 0); // a wait the tower recorded on the boss counts like a trust question: it is an alert that is not a unit
	/** Shows Zen or the theme's page to match `zenOn()`: Zen draws the newest snapshot when it comes on, and the theme's page draws it again on leaving. */
	function sync() {
		const on = zenOn();
		io.zenEl.hidden = !on;
		if (on) io.withZen((z) => zenOn() && (z.pairs(pairList), latest && z.net(alertsOf(latest, Date.now()), latest), z.show()));
		else io.zen()?.hide();
		latest && badge(latest);
		rewatch();
	}
	// Where the page's face moves (viewface.ts): the mode switch goes to a mode, a session opened from Zen to Dashboard, a theme's pick or follow never touches it, and the settings route suspends it.
	const face = mountFace({ view: io.view, mode: io.mode, settings: () => current.view === "settings", leaveSettings: () => crossing || io.leaveSettings(), draw: () => (sync(), io.faced()) });
	// Reminders and sounds follow every snapshot, a hidden page's above all: `heard` is apart from `known`, which the alert queue advances only while the page is shown, so a page that comes back still queues what arrived while it was hidden.
	function snapshot(net: Net) {
		latest = pending = net;
		learn(net);
		badge(net);
		io.link(net.link);
		if (current.view === "head" || current.view === "agent") rewatch(); // they watch the key the net gives, which the first snapshot brings and a handover changes
		const now = alertsOf(net, Date.now()), r = rules();
		if (r.announce === "current") return void ((heard = now), io.withZen((z) => z.net(now, net))); // Zen makes no clip and counts nothing: it takes the alerts, and Standard draws this snapshot on leaving
		if (heard && r.signal) io.signal(arrivals(heard, now)); // what was already waiting when the page opened is no news
		heard = now;
		if (io.hidden()) return;
		// In ADE an agent's question is at the end of its conversation, and no dialog comes over it: the queue has the folders to trust alone.
		const queue = inAde() ? new Map([...now].filter(([, a]) => a.trust)) : now, fresh = arrivals(known, queue);
		known = queue;
		io.draw(net, fresh, queue);
		if (current.view !== "map") return;
		io.map(net);
		shown = net;
		pending = undefined;
	}
	/** The page is visible again, or Zen was left: it draws the newest snapshot it kept back. */
	const wake = () => void (pending && snapshot(pending));
	const openAlert = (a: Alert) => io.withPanels((p) => p.stack.show(a));
	/** A session's comms; with `mode: "term"` its terminal, and nothing queued opens over it. In Zen the terminal is the Zen layer's, with no route and no Standard. The route goes first: it starts the focus views' chunk, which the terminal's request then waits for. */
	function openSession(ws: string, key: string, { mode, at }: { mode?: "chat" | "term"; at?: string } = {}): void {
		if (mode === "term" && zenOn()) return io.withZen((z) => (zenOn() ? z.terminal({ key }) : openSession(ws, key, { mode, at })));
		if (mode === "term") io.panels()?.stack.close("go");
		io.go({ view: "session", ws, key, at });
		if (mode === "term") io.withFocus((f) => f.terminal(key));
	}
	/** The step an accepted answer left shows as the terminal card (terminalthen.ts): in Zen on the layer's own screen, else in the dock. The route does not change: an answer given in the session view keeps its chat. */
	function openStep(s: StepOpen): void {
		if (zenOn()) return io.withZen((z) => (zenOn() ? z.step(s) : openStep(s)));
		io.withPanels((p) => p.step(s, latest));
	}
	let crossing = false; // the switch goes between ADE and the others, to a route of its own: the settings page needs no Back
	/** The page goes to a mode, and to `route` when a session or page was opened from Zen. Whenever Zen's look is left, for any mode, the page under it is as it was: the newest snapshot, and with no route opened, an open dialog has the focus again and the page is scrolled to where it was while the route is the same. */
	function toMode(name: ModeName, route?: Route) {
		const hides = (n: ModeName) => inAde(n) || ownFace({ mode: n, settings: false }) === "zen", from = io.mode.now();
		const left = zenOn() || inAde(), was = place, here = current.view === "settings" ? place : { at: formatRoute(current), y: io.scrolled() }; // read before the face moves. The settings page keeps no place of its own: the switch leaves it
		place = hides(name) ? (hides(from) ? place : here) : undefined;
		if ((crossing = side(from) !== side(name))) (kept[side(from)] = under), (pending = latest), (known = undefined); // the queue starts over: what still waits opens again
		face.to(name);
		const to = route ?? (crossing ? kept[side(name)] ?? { view: "map" } : undefined);
		if (to) io.go(to, crossing);
		crossing = false;
		if (zenOn()) return;
		wake();
		if (route || !left || inAde()) return;
		io.panels()?.stack.enter();
		if (was?.at === formatRoute(current)) io.scroll(was.y);
	}
	return {
		/** The route and the newest snapshot. */
		get current() { return current },
		get latest() { return latest },
		drawn,
		/** The alert a unit raised in the snapshot Standard last drew, by key. */
		alertOf: (key: string) => known?.get(key),
		rules, own, zenOn, watch, face, snapshot, sync,
		/** A card answers only while the stream is live. */
		online: () => status.state === "live",
		/** The stream's state changed. */
		status(next: Status) {
			status = next;
			io.zen()?.refresh();
		},
		/** The stream opens (again): what it is asked to watch from now on. */
		opened: () => (watching = watch()),
		/** The page is visible again: it draws the newest snapshot it kept back. */
		wake,
		/** A route change: show its view and watch what it needs (one connection serves one page). */
		route(next: Route) {
			const before = current;
			current = next;
			if (next.view !== "settings") under = next;
			if ((next.view === "settings") !== (before.view === "settings")) face.route(next.view === "settings"); // the settings page is never covered by a drift into Zen; leaving it shows Zen again
			io.navigate(next, before);
			if (next.view === "map" && latest && latest !== shown) (snapshot(latest), io.layout());
			rewatch();
		},
		openAlert, openSession,
		openStep,
		/** From Zen to Dashboard, or to the session or page opened from Zen. */
		leaveZen: ({ route }: Exit) => toMode("dashboard", route),
		/** The server's build changed (a newer pi-straw-boss took it over): the page loads the new one, but never under a Zen page in use (Z-D20), nor while the Zen layer keeps an answer begun: once loaded, the layer says when (zen.ts `upgrade`), at once under Dashboard with nothing to lose. A page that never showed Zen reloads at once. */
		upgrade(go: () => void) {
			const z = io.zen();
			z ? z.upgrade(go) : go();
		},
		/** The pair requests waiting at this computer (lanwait.ts reads them for the page); Zen draws one as a card, and Standard has its header notice. */
		pairing(list: PairRequest[]) {
			pairList = list;
			if (zenOn()) io.withZen((z) => z.pairs(list)); // a Zen that is not on is given the list when it comes on (`sync`)
		},
		/** The mode switch (modeswitch.ts): the page goes to that mode (from the settings page, it leaves the page first). A press on the mode that shows already does nothing. */
		pickMode: (name: ModeName) => void ((name === io.mode.now() && own() === ownFace({ mode: name, settings: false })) || toMode(name)),
		/** A click on a system notification: Zen tells its one item itself; a trust question or a wait for the boss opens its dialog, any other alert its session. */
		notified: (a: Alert) => rules().announce === "current" || Boolean(a.card) || (a.trust || (a.wait && !inAde()) ? openAlert(a) : openSession(a.ws, unitOf(a))), // a card (Zen's) has no dialog or session in Standard: the click only brings the page forward
		/** The chime for new link notices: Zen makes no sound of its own accord. */
		news: linkChime(() => !rules().chime, io.chime),
		/** The keymap the page reads (hotkeys.ts), and whether a modal holds the keyboard. */
		keys: () => rules().keys,
		modal: () => io.modal(),
		/** A hotkey of the keymap, done: Enter and Space end Zen's pause, Space opens the next alert and F enlarges the top dialog. `[` and `]` step Zen's companion and ⌘K opens its palette. False when it had nothing to do (the key stays the browser's). */
		hotkey: (hotkey: Hotkey) => (hotkey === "next" || hotkey === "zoom" ? io.panels()?.hotkey(hotkey) : io.zen()?.key(hotkey)) ?? false,
		/** The newest snapshot: what Zen's companion and strip read (zenunits.ts), in the Zen chunk. */
		newest: () => latest,
		/** To where the line of the lent Mac stands (loan.ts), for a press on the phone's notice: out of the settings, to the page he had before them, and up to Dashboard's head. On a phone a conversation covers Dashboard's head, so there it is the map; Back returns to the conversation. */
		toLine() {
			if (current.view === "settings") io.go(under, true);
			if (zenOn() || inAde()) return;
			if (narrow() && !["map", "workspace"].includes(current.view)) io.go({ view: "map" });
			io.scroll(0);
		},
		/** The settings page, by its route. */
		openSettings: () => io.go({ view: "settings" }),
		/** The phone's quick-switch drawer is off in Zen. */
		noDrawer: () => !rules().drawer,
		/** Escape closes the top dialog; with none open it goes up one route (the settings page steps back to where it was opened from); a modal takes it for itself. In Zen the layer takes it first, in the capture phase (so a field's own handler cannot keep it from the rule): it closes the menu, lets go of a field, or cancels or skips the card, and never leaves Zen (zenkeys.ts). */
		escape(e: Esc, capture: boolean) {
			if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented || io.modal()) return; // an input method's own Escape takes back what he composes
			if (capture) return void (zenOn() && io.zen()?.escape(e) && e.stopPropagation());
			if (zenOn()) return; // the layer's in the capture phase, or the terminal's own: the page goes up no route from Zen
			e.preventDefault();
			if (io.panels()?.stack.close()) return;
			if (current.view === "settings") io.leaveSettings();
			else if (inAde()) io.ade?.()?.escape(); // at its start too: what is open over it has no route
			else if (current.view !== "map") io.go(upOf(drawn()));
		},
		/** The Zen companion's session whose log the stream sends (none: the route's). */
		watchLog(key: string | null) {
			zenKey = key;
			rewatch();
		},
	};
}

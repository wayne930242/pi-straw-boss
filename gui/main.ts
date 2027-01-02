import "./style.css";
import { domEnv, mountPick, mountView } from "./view.ts";
import { mountMode } from "./mode.ts";
import { mountModes } from "./modeswitch.ts";
import { KEYS, prefs } from "./prefs.ts";
import { forcePhase } from "./phase.ts";
import type { Face } from "../src/views.ts";
import { ownFace } from "./viewface.ts";
import { createPage } from "./pagecore.ts";
import { begunOn } from "./kept.ts";
import { localeNames, setLocale, startI18n } from "./i18n.ts";
import { followLabel } from "./viewlabel.ts";
import { m } from "./sentences.ts";
import { getLocale } from "./paraglide/runtime.js";
import { HEAD_KEY } from "../src/headkey.ts";
import type { Net, RunDialog } from "../src/contracts/snapshot.ts";
import type { Data, HistoryEvent } from "./chat.ts";
import type { Post } from "./composer.ts";
import type { Alert } from "./alerts.ts";
import type { Ade } from "./ade.ts";
import type { Drawer } from "./drawer.ts";
import type { mountPanels, Tile } from "./layer.ts";
import { settingsRoute } from "./settingsroute.ts";
import { mountAutoSwitch } from "./auto.ts";
import { mountConnect } from "./connect.ts";
import { MODAL, mountHotkeys } from "./hotkeys.ts";
import { mountLinkBar } from "./linkbar.ts";
import { mountLinkHome } from "./linkhome.ts";
import { loanDoor } from "./loandoor.ts";
import { mountMenus } from "./menu.ts";
import { mapFrame } from "./mapframe.ts";
import { mountNotify } from "./notify.ts";
import { choose, mountQuit, showDismissAll } from "./quit.ts";
import { mountPage } from "./render.ts";
import { fillHeadButton, headDot, seenAt } from "./headpage.ts";
import { settingsAllowed } from "./desk.ts";
import { openChip, wantShip } from "./shipway.ts";
import { ownNotices, pushDoor, takeNotice } from "./pushdoor.ts";
import { createRouter, depthOf, formatRoute, netOf, parseRoute, type Route, type Section } from "./router.ts";
import { CONNECTING, createStream, type Source, type Status } from "./stream.ts";
import { onStep } from "./terminalthen.ts";
import { mountTimeline } from "./timeline.ts";
import { mountRosterButton } from "./turnplace.ts";
import type { mountFocus } from "./views.ts";
import { badgeOf, iconHref, plainOf } from "./tabicon.ts";
import { isTheme, loadTheme, onTheme, recheckPhase, showTheme } from "./themes/registry.ts";
import { pageThemes } from "./themes/manifest.ts";
import type { mountZen } from "./zen.ts";
import type { TermKit } from "./zentypes.ts";

// The face goes first, before anything is drawn: `data-view` on <html> picks the palette, so no frame is painted in the other one (view.ts). It is Zen while that is the mode (mode.ts) and the route is not the settings page, and the device's theme otherwise.
// The demo's `?zen=<state>` opens it in Zen for this page only (fixture.ts): `sb.zen` is 1 in a store of its own, and nothing is written to the device.
const zenDemo = __LIVE__ ? null : new URLSearchParams(location.search).get("zen");
// The demo's `&phase=day|night` shows Storybook in that phase whatever the clock says (phase.ts), for screenshots; a live page has no such override (docs/specs/2026-11-26-storybook-theme/spec.md O9).
const phaseDemo = __LIVE__ ? null : new URLSearchParams(location.search).get("phase");
if (phaseDemo === "day" || phaseDemo === "night") forcePhase(phaseDemo);
const toolsSample = __LIVE__ ? null : new URLSearchParams(location.search).get("toolbox"), toolsDemo = toolsSample !== null;
let loadedSample = __LIVE__ ? null : new URLSearchParams(location.search).get("loaded");
const adeDemo = toolsDemo || loadedSample !== null || (!__LIVE__ && new URLSearchParams(location.search).has("rules")); // these open in ADE, whatever this device has chosen
const demoStore = new Map<string, string>([[KEYS.mode, adeDemo ? "ade" : "1"]]);
if (loadedSample !== null) demoStore.set(KEYS.adeAgent, "ade/loaded");
if (adeDemo) {
	demoStore.set(KEYS.viewAde, phaseDemo === "day" ? "storybook" : "quiet");
	demoStore.set(KEYS.toolboxStarted, "0");
}
const env = zenDemo || adeDemo ? { ...domEnv(), storage: { getItem: (key: string) => demoStore.get(key) ?? localStorage.getItem(key), setItem: (key: string, value: string) => void demoStore.set(key, value) } } : domEnv();
const mode = mountMode(env.storage);
/** The mode's own look, when the page shows one: the mode alone says until the core knows the route (pagecore.ts `own`). */
let own = () => ownFace({ mode: mode.now(), settings: false });
const view = mountView(env, () => own(), undefined, mode.now);
startI18n();
mountMenus();
const litView = mountPick(document.getElementById("view-pick")!, view, followLabel);
const page = mountPage(), timeline = mountTimeline(document.getElementById("timeline") as HTMLDetailsElement);
const el = (id: string) => document.getElementById(id)!;
const modes = mountModes(el("mode-switch"), { root: document.documentElement, now: mode.now, said: el("mode-said"), pick: (name) => core.pickMode(name) });
const time = (at?: number) => (at ? new Date(at).toLocaleTimeString([], { hour12: false }) : m.never());

let started = false, hello = "";

// The focus views (the zoomed-in base, the session's comms and dossier) are a separate chunk, fetched on the first route that is not the
// map. Calls made before it arrives wait in order, and it starts with the latest net.
type Focus = ReturnType<typeof mountFocus>;
let focus: Focus | undefined, loading: Promise<Focus> | undefined;
const withFocus = (call: (f: Focus) => void) => (focus ? call(focus) : void loading?.then(call));
function loadFocus() {
	loading ??= import("./views.ts").then(({ mountFocus }) => {
		focus = mountFocus({ reading: fixture?.reading, tools: target => void ade?.openTools(target), follow: (route) => router.go(route, true), data, restart: () => stream.restart(), openTile, embedTerminal: (key, name, host) => embed(key, name, host, { keys: false }), online: core.online, ade: inAde, rest: () => ade?.mountRest });
		focus.show(netOf(core.current), netOf(core.current));
		if (core.latest) focus.net(core.latest);
		return focus;
	});
}

// His computer lent to an agent (`net.loan`): the line is a chunk of its own (loan.ts, loan.css), loaded with the first snapshot that has one, and drawn again with whatever moves its place.
const showLoan = loanDoor(async () => (await Promise.all([import("./loan.ts"), import("./loan.css")]))[0].mountLoan, { net: () => core.latest, talk: () => void (inAde() && ade?.talk()), open: (route) => (mode.now() === "zen" ? core.leaveZen({ route }) : router.go(route)) });

// ADE's own page, the list and what stands around the session view (ade.ts, ade.css), is a chunk of its own, fetched the first time the page is in ADE.
const inAde = () => mode.now() === "ade";
/** 上線清單 (ship.ts), a chunk of its own: ADE opens it beside its list, and the Dashboard from a chip, over the page. */
const loadShip = async () => (await Promise.all([import("./ship.ts"), import("./ship.css")]))[0], reconnect = () => stream.restart();
let shipSheet: ReturnType<typeof import("./ship.ts").shipDialog> | undefined;
document.addEventListener("click", (event) => {
	const chip = (event.target as Element | null)?.closest?.<HTMLElement>("[data-ship]:is(button)");
	if (chip) void openChip(chip, loadShip, ({ shipDialog }, repo) => { if (core.latest && !shipSheet) shipSheet = shipDialog({ repo, net: core.latest, again: reconnect, gone: () => { shipSheet = undefined; [...document.querySelectorAll<HTMLElement>(".ship-chip")].find((b) => b.dataset.ship === repo)?.focus(); } }); });
});
let ade: Ade | undefined, adeLoading: Promise<void> | undefined;
function showAde() {
	if (ade) return ade.draw(inAde() && core.current.view !== "settings", core.latest, core.current, core.drawn());
	if (inAde()) adeLoading ??= Promise.all([import("./ade.ts"), import("./ade.css")]).then(([{ mountAde }]) => {
		const facts = el("dossier").classList; // ADE's sheet
		ade = mountAde({ toolsDemo, loadRules: async () => (await Promise.all([import("./rules.ts"), import("./rules.css")]))[0].mountRules, loadMachines: async () => (await Promise.all([import("./machines.ts"), import("./machines.css")]))[0].mountMachines, loadNeed: async () => (await Promise.all([import("./need.ts"), import("./rules.css"), import("./need.css")]))[0].needDoor, loadShip: async () => { const { mountShip } = await loadShip(); return (deps) => mountShip({ ...deps, again: reconnect }); }, loadPaused: async () => (await Promise.all([import("./paused.ts"), import("./paused.css")]))[0].mountPaused, loadTools: __LIVE__ ? undefined : async () => {
			const [{ mountToolbox }, { toolboxDemo }] = await Promise.all([import("./toolbox.ts"), import("./demo-toolbox.ts"), import("./toolbox.css")]);
			return deps => toolboxDemo(mountToolbox, deps, toolsSample);
		}, shell: document.querySelector<HTMLElement>(".shell")!, store: env.storage, away: (session) => focus?.away(session), terminal: (key) => focus?.terminal(key), go: (route) => router.go(route, true), embed: (key, name, host, end) => embed(key, name, host, { keys: true, end }), info: { open: () => facts.contains("full"), show: () => focus?.details(true), close: () => focus?.details(false), back: () => focus?.docStep() ?? false } });
		showAde();
		showLoan();
		if (inAde()) focus?.refreshDetails();
	});
}

/** The page's terminal embedded in a host: the session view's terminal mode and the Zen terminal layer (the overlay chunk holds the terminals). */
const embed = (key: string, name: string, host: HTMLElement, o: { keys: boolean; end?: () => void }) => new Promise<() => void>((done) => withPanels((p) => done(p.terminal.embed(key, name, host, o))));
/** The page's terminals for Zen's layer (the card and the full terminal). */
const terminals = () => new Promise<TermKit>((done) => withPanels((p) => done(p.kit)));
/** A base's name, for the dialogs and Zen's cards. */
const label = (ws: string) => core.latest?.bases.find((b) => b.id === ws)?.label ?? ws;
// The overlay layer (the alert queue, dialogs, and tiles) is a chunk of its own too, fetched on the first alert or tile.
type Panels = ReturnType<typeof mountPanels>;
let panels: Panels | undefined, panelsLoading: Promise<Panels> | undefined;
const withPanels = (call: (p: Panels) => void) => {
	if (panels) return call(panels);
	panelsLoading ??= import("./layer.ts").then(({ mountPanels }) => (panels = mountPanels({
		label,
		recent,
		post: (key) => fixture && ((action, body) => fixture.data(key).post!(action as Parameters<Post>[0], body)), trust: fixture && fixture.trust,
		stream: () => hello,
		showTerminal: (ws, key) => core.openSession(ws, key, { mode: "term" }),
		conversation,
		net: () => core.latest,
	})));
	void panelsLoading.then(call);
};
const openTile = (tile: Tile, take?: boolean) => withPanels((p) => p.tiles.open(tile, take));
/** ADE: the session whose conversation is open. */
function conversation() {
	const r = inAde() ? core.drawn() : undefined;
	return r?.view === "session" ? r.key : r?.view === "head" ? core.latest?.head?.key : undefined;
}

// The Zen layer (zen.ts, with the pure model in zenmodel.ts) is a chunk of its own, fetched the first time the page shows Zen (pagecore.ts says when it does).
type Zen = ReturnType<typeof mountZen>;
/** What Dashboard keeps under Zen. */
const begun = begunOn(el);
let zen: Zen | undefined, zenLoading: Promise<Zen> | undefined;
/** Every headless run's dialogs, as the server's last `run-dialogs` event listed them (this computer's page only; docs/specs/2026-11-24-zen-f.md §7.3): Zen's run cards. */
let runDialogs: RunDialog[] = [];
const withZen = (call: (z: Zen) => void) => {
	zenLoading ??= loadTheme("zen").then(({ mountZen, zenPage }) => {
		const host = zenPage({ sound: notify.sound, api: fixture?.api ?? api, snapshot: core.newest }); // the effects, the music, and the companion readers (zenpage.ts) are built in the chunk
		return (zen = mountZen(el("zen"), {
			data, recent, label, online: core.online,
			post: (key) => fixture && ((action, body) => fixture.data(key).post!(action, body)), trust: fixture && fixture.trust,
			remind: (a) => notify.remind(a), sound: host.sound,
			menu: { language: { get: getLocale, names: localeNames, set: setLocale }, sound: { effects: { ...notify.sound.effects, try: host.menuSound.try, all: host.menuSound.all }, background: notify.sound.background } }, // the corner menu's rows act through the settings page's own switches
			music: host.music, newest: core.newest, unsent: begun, updating: (text) => ((newBuild = text), banner(linkNow)),
			leave: core.leaveZen, terminals, watch: core.watchLog, companions: host.companions, activity: host.activity, trains: host.trains, settings: core.openSettings, start: fixture?.start,
		}), zen.runs(runDialogs), showLoan(), zen);
	});
	void zenLoading.then(call);
};

// The settings page's sections (Phone, Teams, Server) are a chunk of their own, fetched the first time the page opens; they are built when a section opens and dropped when it closes (settings.ts).
// Phone and the server's panel are this computer's: a paired device has neither, and a desk window has no Phone (desk.ts).
const allowed = settingsAllowed(location.hostname), phoneOk = allowed.phone; // restarting the server and reading its log are this computer's too (the server answers 403 local_only to a paired device)
const settings = settingsRoute(() => import("./settings.ts").then(({ mountSettings }) => mountSettings(el("settings-view"), allowed)), el("settings-load"));
/** Opens a section of the settings page: in place when the page is open, else by its route (which a link can also carry). */
const openSection = (section: Section) => (core.current.view === "settings" && core.current.section !== "teams" && section !== "teams" ? settings.show(section) : router.go({ view: "settings", section }));

// The header, the alert queue, and the focus views follow every snapshot. A hidden page keeps only the newest snapshot and draws it
// when it comes back, so a background tab does no DOM work; the timeline follows on every route, the map is drawn only while in view.
// The tab's icon carries the count of units waiting on an answer, a hidden tab's above all; a browser that keeps the first icon shows it plain.
// Each view has its own icon (the build's theme map, boot.js leaves Standard's file name in data-standard); the waiting badge is drawn over the shown view's, in the theme's colours.
const tabIcon = document.querySelector<HTMLLinkElement>('link[rel="icon"]'), homeIcon = tabIcon && (tabIcon.dataset.standard ?? tabIcon.getAttribute("href") ?? ""), themeMap = pageThemes();
const plains = new Map<string, Promise<string | undefined>>();
const plainFor = (shown: Face) => {
	const href = new URL(themeMap[shown].icon ?? homeIcon ?? "", document.baseURI).href;
	if (!plains.has(href)) plains.set(href, plainOf(href));
	return plains.get(href)!;
};
let plain = tabIcon ? plainFor(view.face()) : undefined, badged = 0;
function icon(n: number, again = false) {
	if (!tabIcon || !plain || (n === badged && !again)) return;
	badged = n;
	const requested = plain;
	void requested.then((svg) => svg && requested === plain && n === badged && (tabIcon.href = iconHref(svg, n, badgeOf(themeMap, view.face(), view.phase()))));
}
const frame = mapFrame(el), phone = matchMedia("(max-width: 640px)");
phone.addEventListener("change", moreActs);
function moreActs() { frame(core.current.view, phone.matches); }
/** The dot on a phone's `⋯`: the head tower has news, or a turn in the roster needs him. */
function moreNews() { el("bar-more").toggleAttribute("data-news", rosterBtn.needs() || (headDot(core.latest?.head, seenAt()) && !(core.current.view === "head" || (core.current.view === "session" && core.current.ws === HEAD_KEY)))); }
/** Standard's page for a snapshot while it is shown (pagecore.ts says when). */
function draw(net: Net, fresh: Alert[], now: Map<string, Alert>) {
	wantShip(net, async () => (await Promise.all([import("./shiplines.ts"), import("./shiplines.css")]))[0], seen);
	page.stats(net);
	recheckPhase(); // a phone that slept skipped the theme's timer (Storybook's phase)
	autoSw.net(net);
	showDismissAll(el("dismiss-all"), net);
	fillHeadButton(el("head-btn"), net.head, seenAt(), core.current.view === "head" || (core.current.view === "session" && core.current.ws === HEAD_KEY));
	rosterBtn.net(net);
	moreActs();
	moreNews();
	roster?.net(net);
	drawer?.net(net);
	if (core.current.view === "agent") drawer?.route(core.drawn()); // its session can be another one now
	yard?.net(net);
	shipSheet?.net(net);
	if (fresh.length || panels) withPanels((p) => p.alerts(fresh, now, net));
	timeline.net(net);
	withFocus((f) => f.net(net));
	showAde();
}

/** A route change: show its view (the focus chunk plays the entrance). */
function navigate(next: Route, before: Route) {
	const from = next.view === "workspace" && before.view === "map" ? document.querySelector(`#bases [data-key="${CSS.escape(next.ws)}"]`)?.getBoundingClientRect() : undefined;
	const slot = next.view === "head" || next.view === "agent" ? "session" : next.view; // both are the session view, on a key the net gives
	document.body.dataset.route = slot;
	moreActs();
	drawer?.route(core.drawn());
	if (slot === "workspace" || slot === "session") loadFocus();
	el("map").hidden = next.view !== "map";
	el("settings-view").hidden = next.view !== "settings"; // the settings page has a header of its own
	el("crumbs").hidden = next.view === "settings";
	el("legend").hidden = slot === "session" || next.view === "settings";
	el("stage").dataset.view = next.view === "head" || (next.view === "session" && next.ws === HEAD_KEY) ? "head" : slot; // the head page has no dossier (its facts are the page's own); the side column (the dossier) is the session view's alone
	withFocus((f) => f.show(netOf(next), netOf(before), from));
	if (next.view === "settings") {
		const teams = next.section === "teams", title = el("settings-title");
		el("settings-view").toggleAttribute("data-teams", teams);
		title.textContent = teams ? `${m.settings()} / ${m.set_teams()}` : m.settings();
		if (teams || (before.view === "settings" && before.section === "teams")) {
			window.scrollTo(0, 0);
			title.focus({ preventScroll: true });
		}
		settings.show(next.section);
		phoneNotices.visit();
	} else if (before.view === "settings") settings.hide();
	if (next.view !== "settings") phoneNotices.route(formatRoute(next));
	panels?.turn();
	showAde();
	showLoan();
}

const leaveSettings = () => (depthOf(window.history.state) > 0 ? router.back() : router.go({ view: "map" })); // `history` is the module's own reader of a session's log
const modal = () => document.querySelector(MODAL) !== null;
// The page's face, route, stream state, and watch live in pagecore.ts, with what the page does when asked (open a session, an alert, a pane, leave or come back to Zen, Escape); this file gives it the parts (the DOM, the lazy chunks, the stream).
const core = createPage({
	view, mode, zenEl: el("zen"), zen: () => zen, withZen, hidden: () => document.hidden, faced: () => (modes.sync(), showFace()), leaveSettings, restart: () => started && stream.restart(),
	icon, link: (link) => linkBar.net(link), signal: (fresh) => notify.signal(fresh), draw, map: page.show, navigate, layout: () => requestAnimationFrame(page.layout),
	panels: () => panels, withPanels, withFocus, ade: () => ade, go: (route, instead) => router.go(route, instead), scrolled: () => window.scrollY, scroll: (y) => window.scrollTo({ top: y, behavior: "instant" }), modal, chime: () => notify.chime(),
});
own = core.own;
// A face's theme (stylesheet, sprite, nouns) loads the first time the page shows it; its parts take effect, and the tab takes its icon with the badge in its colours (themes/registry.ts).
// In Zen the device's theme loads too, once Zen has drawn and the page is idle, so leaving shows it with no flash of Standard; its sounds and motion run only while its face shows (docs/specs/2026-11-26-storybook-theme/spec.md O10).
const idle = (run: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(() => run()) : setTimeout(run, 200));
let faceShown: Face | undefined;
function showFace() {
	const face = view.face(), theme = view.view(), ade = mode.now() === "ade", name = el("view-label");
	litView(); // the settings page changes the theme of the mode he came from, and names it
	showLoan(); // its place is the mode's, which this is said after
	[name.dataset.m, name.textContent] = ade ? ["view_of_ade", m.view_of_ade()] : ["view_of_dashboard", m.view_of_dashboard()];
	if (face === "zen" && isTheme(theme)) idle(() => void loadTheme(theme).catch(() => undefined)); // fetched once (registry.ts); its parts take effect on leaving
	if (face === faceShown) return;
	faceShown = face;
	void showTheme(face, () => { view.refresh(); icon(badged, true); });
}
// A theme that changes under the page (Storybook's day and night) says so: the theme-color and the tab's badge are painted again, nothing else moves (no reload, no route, no focus).
onTheme((shown) => {
	view.refresh();
	if (tabIcon) plain = plainFor(shown);
	icon(badged, true);
	if (core.latest) core.snapshot(core.latest); // the words and icons are drawn again in the shown view's, a switch back to Standard included (RRB2-F001)
});
view.onSide(() => icon(badged, true));
// A stop he took note of in ADE (adetail.ts `noteStop`), here or in another tab, or asked to go on (aderest.ts `goOn`): all that shows it is drawn again.
const seen = () => void (core.latest && core.snapshot(core.latest));
document.addEventListener("sb-seen", seen);
prefs.on("adeStops", seen);
showFace();
onStep(core.openStep); // the step an accepted answer left (terminalthen.ts)
// The return panel (autoback.ts, a chunk of its own): it follows every snapshot and opens on the first one after an end of auto mode, whoever ended it; this page's own switch opens it at once.
let back: Promise<ReturnType<typeof import("./autoback.ts").mountBack>> | undefined;
const withBack = (call: (b: ReturnType<typeof import("./autoback.ts").mountBack>) => unknown) => void (back ??= import("./autoback.ts").then(({ mountBack, BACK_KEY }) => mountBack(el("auto-back"), { net: () => core.latest, store: { get: () => localStorage.getItem(BACK_KEY), set: (v) => localStorage.setItem(BACK_KEY, v) }, now: Date.now }))).then(call);
const autoSw = mountAutoSwitch(el("auto-sw"), { after: () => (el("bar-pop").matches(":popover-open") && el("bar-pop").hidePopover(), withBack((b) => b.check(true))) });
// The roster of the resource lines (roster.ts) is a chunk of its own, fetched the first time its button opens it.
const rosterBtn = mountRosterButton(el("roster-open"), { now: Date.now, later: (fn, ms) => setTimeout(fn, ms), cancel: (id) => clearTimeout(id as number), changed: () => moreNews() });
let roster: import("./roster.ts").RosterSheet | undefined;
el("roster-open").addEventListener("click", () => void Promise.all([import("./roster.ts"), import("./post.ts")]).then(([{ mountRosterSheet }, { post }]) => {
	roster ??= mountRosterSheet({ post, choose });
	if (core.latest) roster.net(core.latest);
	if (el("bar-pop").matches(":popover-open")) el("bar-pop").hidePopover();
	roster.open(phone.matches && !inAde() ? el("bar-more") : el("roster-open")); // in ADE it stands in the list (ade.ts)
}));
const linkBar = mountLinkBar(allowed.server, core.news);
const linkHome = mountLinkHome(el("link-home"), el("link-wait"), () => openSection("teams"), allowed.server);
const notify = mountNotify(core.notified);

/** What Zen says of a new build that waits for an answer begun (zen.ts `upgrade`): Dashboard's banner shows it when it has nothing to say of the link. */
let newBuild = "", linkNow = CONNECTING;
function banner(next: Status) {
	const box = el("banner"), stale = next.state === "reconnecting" || next.state === "offline" || next.state === "replaced";
	linkNow = next;
	box.hidden = !stale && !next.problem && !newBuild;
	if (!stale && !next.problem) return void (box.textContent !== newBuild && (box.textContent = newBuild));
	const lead = next.state === "replaced"
		? m.banner_replaced()
		: next.state === "offline"
			? m.banner_offline({ tries: next.attempt - 1 })
			: next.state === "reconnecting"
			? next.attempt ? m.banner_reconnecting_try({ attempt: next.attempt }) : m.banner_reconnecting()
			: m.banner_problem({ problem: next.problem ?? "" });
	const last = document.createElement("b");
	last.textContent = time(next.lastContact);
	box.replaceChildren(`${lead} ${m.banner_last()} `, last, m.banner_end());
}
function report(next: Status) {
	linkHome.status(next, connect); // move the focused entry across the modal before Zen redraws
	settings.live(next.state === "live");
	if (next.state === "live" && linkNow.state !== "live") phoneNotices.live();
	core.status(next);
	const stale = next.state === "reconnecting" || next.state === "offline" || next.state === "replaced";
	const turned = (document.body.dataset.stale ?? "false") !== String(stale);
	document.body.dataset.stale = el("stage").dataset.stale = String(stale);
	if (turned) showAde(); // the buttons of its pane of paused work follow the link, and no snapshot comes while it is down
	const record = stale ? linkHome.lastReport() : "";
	document.body.toggleAttribute("data-recorded", !!record);
	if (el("map-last").textContent !== record) {
		el("map-last").textContent = record;
		el("map-paused").textContent = record ? m.map_paused({ last: record }) : "";
	}
	el("link").dataset.state = next.state;
	el("link-text").textContent = { connecting: m.link_connecting, live: m.link_live, reconnecting: m.link_reconnecting, offline: m.link_offline, replaced: m.link_offline }[next.state]();
	if (focus && core.latest) focus.net(core.latest); // the composer follows the link state
	panels?.stack.redraw(); // and so do the dialogs' Focus terminal buttons
	banner(next);
}

/** A history or cards event from the stream; one the page cannot read is dropped. */
function forward(kind: "history" | "cards", raw: string) {
	try {
		const value = JSON.parse(raw);
		if (kind === "history") zen?.history(value as HistoryEvent);
		withFocus((f) => (kind === "history" ? f.history(value as HistoryEvent) : f.cards(value)));
		if (!__LIVE__ && loadedSample !== null && kind === "history") {
			const sample = loadedSample; loadedSample = null;
			withFocus(f => {
				f.details(true);
				if (sample !== "info" && sample !== "11a") el("dossier").querySelector<HTMLButtonElement>(".load-open")?.click();
			});
		}
	} catch {} // the next event replaces it
}

// The build the server wrote into this page: a stream from another build (a newer pi-straw-boss took the server over) reloads the page,
// whose lazy chunks that server no longer has. Dashboard reloads at once; Zen waits for the breath, and keeps an answer begun (core.upgrade).
const build = document.querySelector<HTMLMetaElement>('meta[name="sb-build"]')?.content ?? (__LIVE__ ? undefined : "demo"); // the demo's own hello says "demo" (fixture.ts), and `&upgrade=<ms>` announces another
const rebuilt = (raw: string) => Boolean(build && build !== (JSON.parse(raw) as { build?: string }).build);
/** The server's default view from a `hello` (its `view`) or a `view` event (the value itself); anything else is left. */
function serverView(raw: string, bare = false) {
	try {
		const value: unknown = JSON.parse(raw);
		const named = bare ? value : (value as { view?: unknown } | null)?.view;
		if (typeof named === "string") view.setServer(named);
	} catch {} // the next hello says it again
}
/** The real stream: the server's events, relative to the page's <base href> so the token path carries over from any route. */
function live(watch: string | null): Source {
	const es = new EventSource(`events?delta=1${watch ? `&watch=${encodeURIComponent(watch)}` : ""}`);
	return {
		onError: (handler) => (es.onerror = handler),
		listen: (type, handler) => es.addEventListener(type, (event) => handler((event as MessageEvent<string>).data)),
		close: () => es.close(),
	};
}

const api = (path: string) => fetch(`api/${path}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
const history = (key: string, query = "") => api(`history/${encodeURIComponent(key)}${query}`);
const fixture = __LIVE__ ? undefined : (await import("./fixture.ts")).createFixture({ resume: () => stream.resume() });
if (fixture) void import("./box.ts").then(({ useRuns }) => useRuns(fixture.api)); // the demo answers a remote base's Earlier runs itself (demo-box.ts); the live page reads api/transcripts
// The phone's notices of the lent Mac (手機通知, push.ts): a paired phone's row in the settings and its worker; this computer's own page, and one that can show a notice itself, have 提醒. A press on a notice leads to the line.
const arrived = (loan: string) => (core.toLine(), inAde() && ade?.talk(), showLoan.came(loan)), pressed = takeNotice();
const phoneNotices = pushDoor({ phone: __LIVE__ ? !allowed.server && !ownNotices() : Boolean(fixture?.push), load: async () => (await Promise.all([import("./push.ts"), import("./push.css")]))[0].mountPush, locale: getLocale, arrived });
const data = (key: string): Data => fixture?.data(key) ?? { older: (before) => history(key, `?before=${encodeURIComponent(before)}`), latest: () => history(key), entry: (id) => api(`entry/${encodeURIComponent(key)}/${encodeURIComponent(id)}`).catch(() => undefined), pic: (id, n) => `api/image/${encodeURIComponent(key)}/${encodeURIComponent(id)}/${n}` };
/** A session's newest entries, for what an alert's unit last said. */
const recent = async (key: string) => (await (fixture ? fixture.data(key).latest() : history(key, "?limit=12"))).items;
const open = () => {
	const watching = core.opened();
	const source = fixture ? fixture.open(watching) : live(watching);
	source.listen("history", (d) => forward("history", d));
	source.listen("cards", (d) => forward("cards", d));
	source.listen("run-dialogs", (d) => { try { runDialogs = JSON.parse(d) as RunDialog[]; zen?.runs(runDialogs); } catch {} }); // the next event replaces one the page cannot read
	// The stream's name (terminal tiles attach to it) and their frames go to the overlay layer, which parses them.
	source.listen("hello", (d) => (rebuilt(d) ? core.upgrade(() => location.reload()) : ((hello = d), serverView(d), panels?.terminal.hello())));
	// The server's default view changed (`/boss gui view`): a page that follows the server switches without a reload. A hello says it too, so a stream that missed the event heals when it reconnects.
	source.listen("view", (d) => serverView(d, true));
	source.listen("mirror", (d) => panels?.terminal.frame(d));
	return source;
};
// A click on a unit that waits or failed opens its alert through the dock rather than its route; a modified click still follows the link.
document.addEventListener("click", (event) => {
	const link = (event.target as Element | null)?.closest?.("a[data-alert]"), route = link && parseRoute(link.getAttribute("data-route") ?? "");
	if (!route || route.view !== "session" || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	const alert = core.alertOf(route.key);
	if (!alert) return;
	event.preventDefault();
	core.openAlert(alert);
}, true);
// A row of the open questions to the boss (asklist.ts): its card when the page has one, else the asker's comms; Terminal opens the asker's pane.
document.addEventListener("click", (event) => {
	const row = (event.target as Element | null)?.closest?.<HTMLElement>("[data-ask-unit], [data-ask-term]");
	if (!row || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	const { askWs = "", askUnit, askTerm, askAlert } = row.dataset, alert = askAlert ? core.alertOf(askAlert) : undefined;
	if (askTerm) return core.openSession(askWs, askTerm, { mode: "term" });
	if (alert) return core.openAlert(alert);
	if (askUnit) core.openSession(askWs, askUnit);
}, true);
const router = createRouter((route) => core.route(route));
const stream = createStream({
	open,
	now: Date.now,
	setTimeout: (run, ms) => window.setTimeout(run, ms),
	clearTimeout: (id) => window.clearTimeout(id),
	random: Math.random,
	hidden: () => document.hidden,
	onNet: (net) => (linkHome.net(net), core.snapshot(net), showLoan(), withBack((b) => b.net(net))),
	onStatus: (next) => ((next.state !== "live" || next.problem) && back && withBack((b) => b.missed()), report(next)),
	replaced: () => fetch("./", { cache: "no-store" }).then((r) => r.status === 403),
});
const resume = () => stream.resume();
const connect = mountConnect(resume); // the overlay while the page has no live state (before the first snapshot, and while the stream reconnects)
// Reserve the guard's space in Home, even when the header or the translated warning wraps.
new ResizeObserver(([entry]) => document.body.style.setProperty("--guard-height", `${Math.ceil(entry!.borderBoxSize[0]!.blockSize)}px`)).observe(el("connect-stack"), { box: "border-box" });
document.addEventListener("visibilitychange", () => {
	page.pause(document.hidden);
	zen?.visible(!document.hidden);
	if (document.hidden) return stream.hide();
	core.wake();
	withFocus((f) => f.wake());
	resume();
});
// Escape (pagecore.ts): in Zen the layer takes it first, in the capture phase.
addEventListener("keydown", (event) => core.escape(event, true), true);
addEventListener("keydown", (event) => core.escape(event, false));
mountHotkeys(core.hotkey, core.modal, window, core.keys); // the keymap (hotkeys.ts): Space opens the next alert, F enlarges the top dialog; in Zen Enter and Space end the pause; nothing before the layer has loaded
// The gear is a link to the settings page; on the page it leaves it, as Escape does.
el("prefs").addEventListener("click", (event) => core.current.view === "settings" && (event.preventDefault(), leaveSettings()));
// A pair request waits while the Same Wi-Fi tab is not open: a header notice that opens the settings page on that tab (this computer's page only).
if (phoneOk) void import("./lanwait.ts").then(({ mountLanWait }) => mountLanWait(el("lan-wait") as HTMLButtonElement, () => openSection("wifi"), undefined, core.pairing));
// The phone's quick-switch drawer (drawer.ts, swipe.ts): its own chunk, fetched where there is a touch screen or a narrow window, now or once the window narrows.
let drawer: Drawer | undefined;
const touchy = matchMedia("(pointer: coarse), (max-width: 640px)");
const loadDrawer = () => void import("./drawer.ts").then(({ mountDrawer }) => ((drawer ??= mountDrawer(() => core.noDrawer())), core.latest && drawer.net(core.latest), drawer.route(core.drawn()), showAde()));
if (touchy.matches) loadDrawer();
else touchy.addEventListener("change", () => touchy.matches && !drawer && loadDrawer(), { once: true });
mountQuit({ route: () => netOf(core.drawn()), net: () => core.latest, go: (route) => router.go(route) });
// The opening buttons on the map and in a base (data-open with data-ws and data-tab) open their tile, read against the newest net.
document.addEventListener("click", (event) => {
	const button = (event.target as Element | null)?.closest?.<HTMLElement>("button[data-open]");
	if (button) void import("./spawn.ts").then(({ openingOf, spawnTile }) => {
		const opening = openingOf(button, core.latest?.bases ?? []);
		if (opening) openTile(spawnTile(opening, (ws, key, tile) => (panels?.tiles.close(tile), core.openSession(ws, key))), true);
	});
});
// The yard (yard.ts, with the model in trains.ts) is a chunk of its own, fetched the first time a base's chip, the header's chip or an integrator's card opens it (data-yard names the projects).
let yard: ReturnType<typeof import("./yard.ts").mountYard> | undefined;
document.addEventListener("click", (event) => {
	const opener = (event.target as Element | null)?.closest?.<HTMLElement>("[data-yard]");
	if (opener) void import("./yard.ts").then(({ mountYard }) => ((yard ??= mountYard()), core.latest && yard.net(core.latest), yard.open((opener.dataset.yard ?? "").split(" ").filter(Boolean), opener, opener.dataset.yardCode)));
});
for (const event of ["focus", "pageshow", "online"]) window.addEventListener(event, () => !document.hidden && resume());
report(CONNECTING);
core.route(router.route());
core.sync(); // a page that opens in Zen
if (pressed !== undefined) arrived(pressed);
if (fixture?.push) router.go({ view: "settings" });
stream.start();
started = true;

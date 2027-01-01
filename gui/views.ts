import { wakeAct } from "./adeaway.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { goesOn, sessionOf, soon } from "./agent.ts";
import type { Data, HistoryEvent } from "./chat.ts";
import { sheet } from "./backstack.ts";
import { carryDraft, carryDrafts } from "./composer.ts";
import { docTile, shelve } from "./doc.ts";
import { answerPost } from "./answer.ts";
import { type DossierDeps, mountDossier } from "./dossier.ts";
import type { Tile } from "./layer.ts";
import { crumbs, entrance } from "./nav.ts";
import { html } from "./render.ts";
import type { NetRoute } from "./router.ts";
import { locate, type Scene, subject } from "./scene.ts";
import { mountSession } from "./session.ts";
import { m } from "./sentences.ts";
import { drawWorkspace } from "./workspace.ts";

// The focus views, a separate chunk loaded on the first route that is not the map. The workspace route is its base zoomed in (workspace.ts); the session
// route is the unit's comms log over the composer (session.ts, chat.ts in its own chunk) with its dossier in the side column (dossier.ts). Both are drawn in
// place with the map's keyed `sync` and unit plates, so state changes animate the same way on every route. This file is their coordinator: it owns the
// Scene they draw from (route, net, cards, the open session's header, model, and context), applies what the page tells it, and calls them to draw.

export interface FocusDeps extends Pick<DossierDeps, "rest" | "reading" | "tools" | "loadSheet"> { /** Goes to a session in place of the history entry shown. */ follow(route: NetRoute): void; data(key: string): Data; restart(): void; openTile(tile: Tile, focus?: boolean): void; embedTerminal(key: string, name: string, host: HTMLElement): Promise<() => void>; online(): boolean; /** The page is in ADE (ade.ts). */ ade?(): boolean }
const MAX_QUEUE = 200;

export function mountFocus({ follow, data, restart, openTile, embedTerminal, online, ade, rest, reading, tools, loadSheet }: FocusDeps) {
	const $ = (id: string) => document.getElementById(id)!;
	const [wsView, sessionView, dossierView] = ["ws-view", "session-view", "dossier"].map($) as HTMLElement[];
	const scene: Scene = { route: { view: "map" }, cards: {} };
	let queue: HistoryEvent[] = [], stale = false, waiting: ReturnType<typeof setTimeout> | undefined;
	const seen = new Map<string, Set<string>>(); // each unit's documents at the last snapshot: what is new arrives
	const facts = sheet(() => fullScreen(false)); // in ADE Back shuts the facts
	/** A phone's Info opens the dossier over the full-screen comms, and its × closes it. */
	const fullScreen = (on?: boolean) => {
		const at = document.activeElement, was = dossierView.classList.contains("full"), now = dossierView.classList.toggle("full", on);
		if (!now) { dossier.sheet.reset(); dossier.reset(); }
		facts(now);
		if (!ade?.() || now === was) return;
		if (now) { api.refreshDetails(); dossierView.querySelector<HTMLElement>(".d-x")?.focus(); } // ADE's sheet takes the focus, and gives it back to its button unless he is somewhere else
		else if (!at || at === document.body || dossierView.contains(at)) (document.querySelector<HTMLElement>(".pz-more") ?? sessionView.querySelector<HTMLElement>(".head-info"))?.focus({ preventScroll: true });
	};
	const dossier = mountDossier(dossierView, scene, { openTile, fullScreen, ade, online, rest, reading, tools, loadSheet, files: () => reading?.files ?? session.chat?.files?.() ?? [], post: (key) => answerPost(key, () => data(key).post) });
	const session = mountSession(scene, {
		view: sessionView, data, openTile, embedTerminal, online, fullScreen, ade, openDoc: (unit, card) => dossier.show(unit, card),
		opened: () => (queue.splice(0).forEach(apply), drawSession()),
	});
	let latest: string | undefined;
	function apply(e: HistoryEvent) {
		session.chat?.apply(e);
		// History already streams the end of each model turn and each compaction. No second clock.
		const turn = e.items?.findLast(it => it.kind === "assistant" || it.type === "compaction");
		if (turn && latest !== turn.id) { latest = turn.id; void dossier.turn(); }
		for (const it of e.items ?? []) if (it.kind === "assistant") [scene.model, scene.ctx] = [it.model ?? scene.model, it.ctx ?? scene.ctx];
	}
	function drawSession() {
		const s = subject(scene);
		if (!s) return;
		const ms = s.u ? 0 : soon(s.key); // its box closes when no session came after it by then
		clearTimeout(waiting);
		if (ms) waiting = setTimeout(drawSession, ms);
		dossier(s);
		session.draw(s, ms > 0);
	}
	const draw = () => (crumbs(scene), scene.route.view === "workspace" ? drawWorkspace(wsView, scene) : drawSession());
	/** The head page is the comms of the head's key, which only the net knows: its route becomes a session route on the head's stand-in workspace as the net arrives (until then the view waits, empty). */
	const resolve = (r: NetRoute): NetRoute => (r.view === "head" && scene.net?.head ? { view: "session", ws: HEAD_KEY, key: scene.net.head.key } : r.view === "agent" ? (sessionOf(r.agent) ?? r) : r);
	let asked: NetRoute = scene.route, previous: NetRoute = scene.route, moving = false, lived: string | undefined; // lived: the open session, once the net listed it while it was open
	/** The agent on the page goes on in another session: the page goes along, in the same mode, with what was typed. */
	function moved(from: string | undefined, to: string, go: () => void) {
		if (from) session.onward(to);
		moving = Boolean(from);
		go();
		moving = false;
		lived = to;
		if (from) carryDraft(from, to, true);
		carryDrafts();
	}
	const api = {
		terminal: session.terminal,
		away: (key: string) => wakeAct(scene.net, key, online()),
		refreshDetails: () => { const s = subject(scene); if (s) dossier(s); },
		details: fullScreen,
		/** Escape in a document that ADE's sheet shows (docsheet.ts); false when it shows none. */
		docStep: () => dossier.sheet.step() || dossier.back(),
		locate: (key: string) => locate(scene.net, key),
		show(requested: NetRoute, before: NetRoute, from?: DOMRect) {
			[asked, previous] = [requested, before];
			const next = resolve(requested);
			const [key, at] = scene.route.view === "session" ? [scene.route.key, scene.route.at] : [];
			if (next.view !== "workspace" || scene.route.view !== "workspace" || next.ws !== scene.route.ws) scene.cards = {};
			if (next.view !== "session" || next.key !== lived) lived = undefined;
			scene.route = next;
			wsView.hidden = next.view !== "workspace";
			sessionView.hidden = next.view !== "session" && next.view !== "head" && next.view !== "agent";
			dossierView.hidden = next.view !== "session" || next.ws === HEAD_KEY;
			if (dossierView.hidden) dossier.leave();
			if (!moving || !dossier.sheet.shows()) fullScreen(false); // a document he reads stays when its agent goes on in another session
			if (!moving && (next.view !== "session" || next.key !== key)) dossier.sheet.drop();
			if (next.view !== "session" || next.key !== key) session.leaveMode();
			if (next.view === "session" && next.key !== key) {
				latest = undefined;
				[scene.info, scene.model, scene.ctx, queue, stale] = [undefined, undefined, undefined, [], false];
				session.open(next.key);
			} else if (next.view === "session" && next.at !== at) session.reveal(next.at);
			else if (next.view !== "session") session.close();
			draw();
			if (next !== before) entrance(next, before, from);
		},
		net(next: Net) {
			scene.net = next;
			if (asked.view === "head" && scene.route.view === "head" && next.head) return api.show(asked, previous);
			const open = scene.route.view === "session" ? scene.route.key : undefined, at = resolve(asked);
			if (asked.view === "agent" && at.view === "session") {
				if (at.key !== open) return moved(open, at.key, () => api.show(asked, open ? asked : previous));
				scene.route = at; // its pane may be in another workspace now
			} else if (open && locate(next, open)) lived = open;
			else if (open && lived === open) { // a session that was over when he opened it stays, with its "Now:" link
				const on = goesOn(open);
				if (on) return moved(open, on.key, () => follow(on));
			}
			carryDrafts();
			shelve(next, seen, scene.route.view === "session" ? scene.route.key : undefined, (unit, card) => ade?.() || openTile(docTile(unit, card), false)); // in ADE a new document waits in the agent's facts: nothing covers the conversation by itself
			if (scene.route.view !== "map") draw();
		},
		cards(next: Record<string, string>) {
			scene.cards = { ...scene.cards, ...next };
			if (scene.route.view === "workspace") drawWorkspace(wsView, scene);
		},
		history(e: HistoryEvent) {
			if (scene.route.view !== "session" || e.key !== scene.route.key) return;
			scene.info = { ...scene.info, ...e, items: undefined };
			if (e.reset) [scene.model, scene.ctx] = [undefined, undefined];
			if (document.hidden) return queue.length < MAX_QUEUE ? void queue.push(e) : void (stale = true);
			if (session.chat) apply(e);
			else queue.push(e);
			drawSession();
		},
		/** The page is visible again: replay what waited, or ask for a fresh history when too much did. */
		wake() {
			dossier.wake();
			if (stale) return (stale = false), (queue = []), restart();
			queue.splice(0).forEach((e) => session.chat && apply(e));
			draw();
		},
	};
	return api;
}

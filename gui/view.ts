import { type Choice, type Face, type ModeFace, type ModeName, MODES, viewOf, type View } from "../src/views.ts";
import { forcedPhase, type Phase, phaseNow } from "./phase.ts";
import { pageThemes, type ManifestMap } from "./themes/manifest.ts";
import { createPrefs, KEYS } from "./prefs.ts";

// The page's theme: Standard (the Tokyo Night palette with its motion), Geek (black, monospace, AAA contrast, nothing moves; themes/geek), or Raven Keep (themes/raven). Zen is no theme but a mode (mode.ts,
// docs/specs/2026-11-26-storybook-theme/spec.md Part A): the page's face (`data-view` on <html>) is Zen while that is the mode and the route is not the settings page (`own()`, which pagecore.ts says), and the theme otherwise.
// The choice is the device's: Auto, Standard, Geek, or Raven Keep in localStorage `sb.view`. An explicit theme wins; Auto (also a missing or invalid value, a legacy `zen` included)
// follows the server's default when the boss set one (`/boss gui view`), else the OS, Geek when it asks for more contrast (prefers-contrast: more).
// The server's default is not the device's to write: it comes in the page's `<meta name="sb-view">` (read here before the first paint, so a following page shows it with
// no flash), in each stream's `hello`, and in a `view` event (main.ts hands them to `setServer`), and is never stored on the device. `data-view` goes on <html> as the first
// thing main.ts does, before any render, and the browser's theme-color follows it, so an installed app's bar matches.
// ADE keeps a theme of its own (`sb.view.ade`), which starts as Quiet, or Geek under more contrast; a pick changes the theme of the mode the page is in, and Zen has none, so from Zen it is Dashboard's.
// A change of the theme (a pick, the server's default, the screen) never touches the mode: a page in Zen keeps its face, and the new theme shows when the boss leaves (Z-D20, 「永遠不要打斷」).

export type { Choice, View };
/** What moved the view: the person chose one (`pick`: here or on another page of this device), or the page's own Auto followed the server's default or the screen (`follow`). */
export type Cause = "pick" | "follow";
export const KEY: string = KEYS.view;

/** The stored value as a choice: only a named view is a choice of its own (src/views.ts), anything else (missing, invalid) is Auto. */
export const choiceOf = (stored: string | null | undefined): Choice => viewOf(stored) ?? "auto";
/** What Auto means now: the server's default when it names a view, else what the screen asks for. */
export const autoView = (contrast: boolean, server: Choice = "auto"): View => (server === "auto" ? (contrast ? "geek" : "standard") : server);
export const resolve = (choice: Choice, contrast: boolean, server: Choice = "auto"): View => (choice === "auto" ? autoView(contrast, server) : choice);

/** The theme a mode with one of its own opens in until the device picks another: more contrast is Geek there too, and the server's default is Dashboard's. */
const startOf = (contrast: boolean): View => (contrast ? "geek" : MODES.ade.starts);

/** What the view reads and writes, as plain parts so a test can stand in for the page. */
export interface ViewEnv {
	themes?: ManifestMap;
	root: { dataset: Record<string, string | undefined> };
	/** `<meta name="theme-color">`, when the page has one. boot.js keeps the colour the server wrote in its `data-standard` before it paints its own (RV-F002). */
	meta?: { content: string; dataset?: Record<string, string | undefined> } | null;
	/** `<meta name="sb-view">`, the server's default as it wrote it into the page (absent from a page an older server or the demo serves: Auto). */
	server?: { content: string } | null;
	/** The `(prefers-contrast: more)` query. */
	media: { matches: boolean; addEventListener(type: "change", listener: () => void): void };
	/** The `(prefers-color-scheme: light)` query: the side of a theme that follows the device's own appearance (`dayBy: "screen"`); without it such a theme is its night side. */
	scheme?: { matches: boolean; addEventListener(type: "change", listener: () => void): void };
	storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

export function domEnv(): ViewEnv {
	return {
		themes: pageThemes(), root: document.documentElement,
		meta: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'),
		server: document.querySelector<HTMLMetaElement>('meta[name="sb-view"]'),
		media: matchMedia("(prefers-contrast: more)"),
		scheme: matchMedia("(prefers-color-scheme: light)"),
		storage: localStorage,
	};
}

/** `own`: the mode's own look, while the page shows one (viewface.ts `ownFace`, by pagecore.ts). Without it the face is the theme. */
/** `phase`: Storybook's day or night now (phase.ts), read at each draw; a theme that follows the device's appearance (Quiet) reads that instead, unless `&phase=` forced one. `mode`: the page's mode, whose theme is read and written. */
export function mountView(env: ViewEnv = domEnv(), own: () => ModeFace | undefined = () => undefined, phase: () => Phase = () => phaseNow(), mode: () => ModeName = () => "dashboard") {
	// Standard's colour is the one the page came with: boot.js may already have painted a theme's (Zen's, the theme's) over it, and kept the original in data-standard (RV-F002).
	const listeners: ((view: View, cause: Cause) => void)[] = [], sideListeners: (() => void)[] = [], serverListeners: ((server: Choice) => void)[] = [], standard = env.meta?.dataset?.standard ?? env.meta?.content ?? "";
	const prefs = createPrefs(env.storage), slot = () => (mode() === "ade" ? "viewAde" : "view");
	/** Each mode's choice; none yet (ADE's alone can say so) is the theme it starts in. */
	const read = (): { view: Choice; viewAde: Choice | undefined } => ({ view: choiceOf(prefs.get("view")), viewAde: ((own) => (own === null ? undefined : choiceOf(own)))(prefs.get("viewAde")) }); // storage refused: the OS decides
	let chosen = read(), server = choiceOf(env.server?.content), shown: View | undefined;
	const choice = () => chosen[slot()] ?? startOf(env.media.matches), now = () => resolve(choice(), env.media.matches, server);
	const face = (): Face => own() ?? now();
	/** Day or night as the theme `shows` has it here: one with a day side in a single mode is its night side elsewhere, and one that follows the screen reads the device's appearance, not the clock. */
	const phaseOf = (shows: Face): Phase => {
		const theme = env.themes?.[shows];
		if (theme?.dayIn && theme.dayIn !== mode()) return "night";
		return theme?.dayBy === "screen" ? (forcedPhase() ?? (env.scheme?.matches ? "day" : "night")) : phase();
	};
	/** A `pick` tells the listeners every time, even when the theme it resolves to is the one shown; a `follow` only when the theme changed. */
	function apply(cause?: Cause) {
		const view = now(), shows = face();
		env.root.dataset.view = shows;
		const theme = env.themes?.[shows], p = phaseOf(shows);
		if (theme?.phases === "day-night") env.root.dataset.phase = p;
		else delete env.root.dataset.phase;
		if (env.meta) env.meta.content = typeof theme?.color === "string" ? theme.color : theme?.color[p] ?? standard;
		const told = cause === "pick" || (cause === "follow" && shown !== undefined && shown !== view);
		shown = view; // before the listeners, which may draw the view again (viewface.ts)
		if (told) for (const fn of listeners) fn(view, cause!);
	}
	apply();
	env.media.addEventListener("change", () => apply("follow"));
	env.scheme?.addEventListener("change", () => {
		apply("follow");
		for (const fn of sideListeners) fn();
	});
	return {
		choice,
		/** The device's theme now: what the page shows outside Zen. */
		view: now,
		/** Day or night of what the page shows, for the tab's badge. */
		phase: () => phaseOf(face()),
		/** What the page shows now (`data-view`): Zen, or the theme. */
		face,
		/** The server's default, as the page last heard it. */
		server: () => server,
		/** The server named a default (hello, a `view` event): a page that follows it takes the theme at once (under Zen it shows on leaving), one with a choice of its own stays; nothing is stored. */
		setServer(next: unknown) {
			const value = choiceOf(typeof next === "string" ? next : undefined);
			if (value === server) return;
			server = value;
			for (const fn of serverListeners) fn(server);
			apply("follow");
		},
		/** Switches the theme of the mode the page is in at once and keeps the choice for this device; a refused storage still switches this page. */
		set(next: Choice) {
			chosen = { ...chosen, [slot()]: next };
			prefs.set(slot(), next); // storage refused: the choice holds until the page closes
			apply("pick");
		},
		/** Draws the face again (the mode or the route moved, viewface.ts) without reading the storage, and tells no one. */
		refresh: () => apply(),
		/** Another tab of this device chose: read the stored value again. */
		reread() {
			chosen = read();
			apply("pick");
		},
		/** Another tab of this device wrote the choice. */
		onStored: (fn: () => void) => (prefs.on("view", fn), prefs.on("viewAde", fn)),
		onChange: (fn: (view: View, cause: Cause) => void) => void listeners.push(fn),
		/** Told when the device's appearance changed: the page's face may be on its other side now, which its tab's badge says too. */
		onSide: (fn: () => void) => void sideListeners.push(fn),
		/** Told when the server's default changed (the settings' Auto button names it). */
		onServer: (fn: (server: Choice) => void) => void serverListeners.push(fn),
	};
}
export type PageView = ReturnType<typeof mountView>;

/** The settings' theme control: buttons `[data-choice]` in `group`, the chosen one `aria-pressed`. `label` words the Auto button for the server's default (Follow server (geek)); without one it keeps its text. Returns what lights the chosen one again, for a page that went to another mode. */
export function mountPick(group: HTMLElement, view: PageView, label?: (server: Choice) => string) {
	const buttons = [...group.querySelectorAll<HTMLButtonElement>("button[data-choice]")];
	const auto = buttons.find((b) => b.dataset.choice === "auto");
	// With a server default the Auto button reads "Follow server (…)" and is too long for the row it shares: `data-following` gives it a row of its own.
	const words = () => {
		if (auto && label) auto.textContent = label(view.server());
		if (group.dataset) group.toggleAttribute("data-following", view.server() !== "auto");
	};
	words();
	view.onServer(words);
	const sync = () => buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.choice === view.choice())));
	for (const b of buttons) b.addEventListener("click", () => (view.set(choiceOf(b.dataset.choice)), sync()));
	view.onStored(() => (view.reread(), sync()));
	sync();
	return sync;
}

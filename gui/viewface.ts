import { type ModeFace, type ModeName, MODES } from "../src/views.ts";
import type { Cause, PageView } from "./view.ts";
import type { PageMode } from "./mode.ts";

// What the page's face does when something moves it (docs/specs/2026-11-26-storybook-theme/spec.md Part A): the one place that knows. Two axes: the theme (view.ts; ADE has one of its own, Dashboard's is the device's) and the page's mode (mode.ts). The face is the mode's own look, when it has one (Zen),
// while the route is not the settings page, and the theme otherwise. Everything that moves the face goes through `faceAfter`, so the rules are one table (tests/viewface.test.ts walks it for every state).
//
//   mode     the mode switch; to Dashboard also the palette's entry and a session opened from Zen. The mode it names shows at once. On the settings page any mode but Dashboard first leaves the page (its Back), as the settings route is never covered.
//   pick     the person chose a theme (the settings page, or another page of this device): the theme changes, the mode is not touched.
//   follow   Auto followed the server's default or the screen: the same, the mode is not touched (a page in Zen keeps its face: Z-D20).
//   route    the page opened or left the settings route: the settings page suspends Zen (it shows the theme's page), and leaving it shows Zen again while that is the mode.

export type Move = { on: "mode"; to: ModeName } | { on: "pick" } | { on: "follow" } | { on: "route"; settings: boolean };
export interface At {
	/** The page's mode. */
	mode: ModeName;
	/** The route is the settings page. */
	settings: boolean;
}
export interface Next extends At {
	/** The page must go back off the settings route so the mode picked there can show. */
	leaveSettings: boolean;
}

/** The state after a move from `at`. The theme plays no part: no move of the theme touches the mode, and a move of the mode picks no theme. It can still show another one, as ADE and Dashboard each keep theirs: `refresh` resolves it again. */
export function faceAfter(move: Move, at: At): Next {
	switch (move.on) {
		case "mode":
			return { mode: move.to, settings: at.settings, leaveSettings: at.settings && move.to !== "dashboard" };
		case "pick":
		case "follow":
			return { ...at, leaveSettings: false };
		case "route":
			return { mode: at.mode, settings: move.settings, leaveSettings: false };
	}
}
/** The look a page in this state shows in place of the device's theme: the mode's own, when it has one and the settings page does not set it aside. */
export const ownFace = (at: At): ModeFace | undefined => (at.settings || !MODES[at.mode].own ? undefined : (at.mode as ModeFace));

/** The page's hooks, as plain parts so a test can stand in for it. */
export interface FaceDeps {
	view: Pick<PageView, "refresh" | "onChange">;
	mode: Pick<PageMode, "now" | "set">;
	/** The route is the settings page now. */
	settings(): boolean;
	/** Go back off the settings page (the page's own Back). */
	leaveSettings(): void;
	/** Draw what the face now is: the Zen layer or the theme's page, the theme's parts, the tab icon, the stream's watch. */
	draw(): void;
}

export function mountFace(d: FaceDeps) {
	function move(m: Move) {
		const next = faceAfter(m, { mode: d.mode.now(), settings: d.settings() });
		if (next.mode !== d.mode.now()) d.mode.set(next.mode);
		d.view.refresh();
		d.draw();
		if (next.leaveSettings) d.leaveSettings();
	}
	d.view.onChange((_view, cause: Cause) => move({ on: cause }));
	return {
		/** The page goes to a mode: the mode switch; to Dashboard, also the palette and a session opened from Zen. */
		to: (mode: ModeName) => move({ on: "mode", to: mode }),
		/** The route moved onto or off the settings page (`settings` is where it is now). */
		route: (settings: boolean) => move({ on: "route", settings }),
	};
}

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The dialogs open in this session (pi's `ui_prompt_start` and `ui_prompt_end`, one pair per outermost ctx.ui dialog, whoever opened it): the one count that sb's idle messages look at, so none starts a turn over a dialog. */
export interface Dialogs {
	open(): boolean;
	/** Since when one is open. */
	since(): number | undefined;
}
export function countDialogs(pi: Pick<ExtensionAPI, "on">, now: () => number): Dialogs {
	let n = 0, at: number | undefined;
	pi.on("session_start", () => { n = 0; at = undefined; });
	pi.on("ui_prompt_start", () => { if (++n > 0) at ??= now(); }); // an end can precede its start (blocked.ts)
	pi.on("ui_prompt_end", () => { if (--n <= 0) at = undefined; });
	return {
		open: () => n > 0,
		// A clock that was turned back leaves no dialog ahead of now.
		since: () => (at === undefined ? undefined : (at = Math.min(at, now()))),
	};
}

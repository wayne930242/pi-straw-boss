import type { ModeName } from "../src/views.ts";
import { createPrefs, KEYS } from "./prefs.ts";

// The page's mode on this device, whatever its themes (docs/specs/2026-11-26-storybook-theme/spec.md Part A): one name of `MODES` (src/views.ts). The header's mode switch (modeswitch.ts) sets it, and so do Zen's palette
// and a session opened from Zen, which go to Dashboard (viewface.ts says when). It is kept as `sb.zen` (1 for Zen, 0 for Dashboard; prefs.ts `CODES`); with none stored, the legacy `sb.view` = `zen` of a build where Zen was a view means Zen, and that key is never written (prefs.ts LEGACY), so an older build on the same
// browser still finds Zen. The key is read when the page loads only: there is no `storage` listener, so another tab of this device is never pulled into a mode or out of it (Z-D20, 「永遠不要打斷」). A refused storage reads as Dashboard, and a write
// it refuses is dropped: the mode holds until the page closes.

export interface ModeStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function mountMode(storage: ModeStore) {
	const prefs = createPrefs(storage);
	let now = prefs.get("mode");
	const set = (next: ModeName) => {
		now = next;
		prefs.set("mode", next);
	};
	// A legacy Zen device writes the mode once under its own key, so a theme pick (which writes `sb.view`) does not drop it on the next load (review RV-F001).
	if (now !== "dashboard" && stored(storage) === null) set(now);
	return {
		/** The page's mode. */
		now: () => now,
		/** The mode switch; to Dashboard, also the palette and a session opened from Zen. */
		set,
	};
}
/** `sb.zen` as stored, null when none or the storage refused. */
function stored(storage: ModeStore): string | null {
	try {
		return storage.getItem(KEYS.mode);
	} catch {
		return null;
	}
}
export type PageMode = ReturnType<typeof mountMode>;

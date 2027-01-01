import { MODES, type ModeName } from "../src/views.ts";

// The device's preferences: one typed store over localStorage for the keys the page keeps (view, ADE's view, mode, language, the two sound classes' switches and volumes, Remind, Enlarge, Zen's last talk, Home Screen hint, music switch and track, the starred commands, ADE's agent, folds and the stops he has noted, the board's put-away line).
// A refused storage reads as the default (zenHint: as already told, so no hint) and a write it refuses is dropped; `on` hears another tab's write (the `storage` event) for one name.
type Store = { getItem?(key: string): string | null; setItem?(key: string, value: string): void };
type Raw = string | null | undefined; // a stored string; null: none; undefined: the storage refused
export const KEYS = { view: "sb.view", viewAde: "sb.view.ade", mode: "sb.zen", locale: "sb-locale", effects: "sb.effects", effectsVolume: "sb.effects.volume", background: "sb.background", backgroundVolume: "sb.background.volume", remind: "sb.remind", wide: "sb.dialog-wide", zenHint: "sb.zen.homehint", zenMusic: "sb.zen.music", zenTrack: "sb.zen.track", commands: "sb.commands", adeAgent: "sb.ade.agent", adeFolds: "sb.ade.folds", adeStops: "sb.ade.stops", adePaused: "sb.ade.paused", toolboxStarted: "sb.ade.started", away: "sb.board.away" } as const;
export type Name = keyof typeof KEYS;
/** The keys that came before: the one Sound switch and Volume before the two classes (todo #139), so the old on is both on at the old Volume and the old off is both off, and the view before Zen was a mode (`sb.view` = `zen`: the mode is Zen, docs/specs/2026-11-26-storybook-theme/spec.md A2). A key with nothing stored of its own reads them. They are never written, so an older build on the same browser still finds what it wrote. */
export const LEGACY: Partial<Record<Name, string>> = { mode: "sb.view", effects: "sb.sound", background: "sb.sound", effectsVolume: "sb.volume", backgroundVolume: "sb.volume" };
/** How a legacy value reads as the new key's (none: as it is): only `sb.view` = `zen` means Zen, any other view is Dashboard. */
const LEGACY_AS: Partial<Record<Name, (v: Raw) => Raw>> = { mode: (v) => (v === undefined ? v : v === "zen" ? "1" : "0") };
/** `sb.zen` was Zen on or off before it named a mode, and is still written so, for an older build on the same browser: 1 is Zen, 0 is Dashboard. Any other mode is its name, which an older build reads as off. */
const CODES: Partial<Record<string, string>> = { zen: "1", dashboard: "0" } satisfies Partial<Record<ModeName, string>>;
const modeOf = (v: Raw): ModeName => (v === "1" ? "zen" : typeof v === "string" && Object.hasOwn(MODES, v) && !CODES[v] ? (v as ModeName) : "dashboard");
const volume = (v: Raw) => Math.min(100, Math.max(0, Number(v ?? "60") || 0));
/** How each stored string reads. A value is written as its string, a boolean as 1 or 0 (Zen's hint, true: 1), a mode by its code. */
const READ = {
	view: (v: Raw) => v ?? "auto", viewAde: (v: Raw) => v ?? null, mode: modeOf, locale: (v: Raw) => v ?? null, effects: (v: Raw) => v === "1", background: (v: Raw) => v === "1", effectsVolume: (v: Raw) => volume(v), backgroundVolume: (v: Raw) => volume(v),
	remind: (v: Raw) => (v ?? "1") === "1", wide: (v: Raw) => v === "1", zenHint: (v: Raw) => v !== null, zenMusic: (v: Raw) => v === "1", zenTrack: (v: Raw) => v ?? null, commands: (v: Raw) => v ?? "compact reload model new tree", adeAgent: (v: Raw) => v ?? null, adeFolds: (v: Raw) => v ?? "", adeStops: (v: Raw) => v ?? "", adePaused: (v: Raw) => v === "1", toolboxStarted: (v: Raw) => v === "1", away: (v: Raw) => v === "1",
};
type Value<N extends Name> = ReturnType<(typeof READ)[N]>;

export function createPrefs(store: Store) {
	const heard = new Set<[string, () => void]>();
	let listening = false;
	return {
		get<N extends Name>(name: N) {
			let raw: Raw;
			try {
				raw = store.getItem?.(KEYS[name]);
				if (raw === null && LEGACY[name]) raw = (LEGACY_AS[name] ?? ((v: Raw) => v))(store.getItem?.(LEGACY[name]!));
			} catch {} // storage refused: the default holds for this page
			return READ[name](raw) as Value<N>;
		},
		/** False when the storage refused: the value holds for this page only. */
		set<N extends Name>(name: N, value: Value<N>) {
			try {
				store.setItem!(KEYS[name], typeof value === "boolean" ? (value ? "1" : "0") : name === "mode" ? (CODES[String(value)] ?? String(value)) : String(value));
				return true;
			} catch {
				return false;
			}
		},
		/** Another tab of this device wrote `name`. */
		on(name: Name, fn: () => void) {
			if (!listening) { addEventListener("storage", (e) => heard.forEach(([key, f]) => e.key === key && f())); listening = true; }
			const entry: [string, () => void] = [KEYS[name], fn];
			heard.add(entry);
			return () => heard.delete(entry);
		},
	};
}
/** The page's own: localStorage, looked up at each use (a page that refuses it throws there, which reads as refused). */
export const prefs = createPrefs({ getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) });

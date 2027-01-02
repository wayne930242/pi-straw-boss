import { m } from "./sentences.ts";
import type { Alert } from "./alerts.ts";
import { noticeKind, type NoticeKind } from "./attention.ts";
import { audio, type SoundClass } from "./audio.ts";
import { prefs } from "./prefs.ts";
import { soundOf } from "./themesounds.ts";
import { pageThemes } from "./themes/manifest.ts";
// Per browser: reminders default on, sounds off. Only questions ring (boss, 2026-11-24); finishes and failures stay silent, as does the supply board.
// Music and weather play elsewhere. Web Audio gain works on iPhone, which ignores an audio element's volume.
export interface Notifier { signal(fresh: Alert[]): void; /** Zen: the system notification for a card that waits while the page is hidden or unfocused, one for each card, those behind the card on the screen included (no clip). */ remind(a: Alert): void; /** The question clip, when Sound effects is on: new link notices that need the boss (linkbar.ts). */ chime(): void; /** The two classes' switches and volumes as the settings page has them (the Zen menu and its palette drive the same). */ sound: Record<SoundClass, Switch> }
/** A class's switch and volume. `try` is the sample after a volume change (Background has none: what it plays is already audible). `onChange` is called after any change, a local one or another tab's (the Zen menu redraws, the music follows). */
export interface Switch { on(): boolean; volume(): number; set(on: boolean): void; setVolume(v: number): void; try(): void; onChange(fn: () => void): void }

export function mountNotify(open: (a: Alert) => void, waitingUrl = pageThemes().standard.sounds!.waiting!): Notifier {
	const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
	const remindBtn = $<HTMLButtonElement>("remind"), remindNote = $("remind-note"); // on a phone pushdoor.ts takes their place
	let can = typeof Notification !== "undefined";
	let remind = prefs.get("remind");
	const draw = () => {
		const perm = can ? Notification.permission : "denied";
		remindBtn.setAttribute("aria-pressed", String(remind));
		// On but not yet allowed: the next press asks the browser; refused: the browser's settings decide.
		remindBtn.dataset.state = !remind ? "off" : perm === "granted" ? "on" : perm === "denied" ? "blocked" : "ask";
		remindBtn.title = !can ? m.remind_unsupported() : !remind ? m.remind_off() : perm === "granted" ? m.remind_on() : perm === "denied" ? m.remind_blocked() : m.remind_ask();
		remindNote.textContent = remindBtn.title; // a phone has no hover: the page says what the state means
		// The state in a word (the button's text; the Standard view adds a dot, the Geek view brackets), never by colour alone.
		remindBtn.textContent = { off: m.state_off, on: m.state_on, blocked: m.state_blocked, ask: m.state_ask }[remindBtn.dataset.state as "off"]();
	};
	/** A notification of the page's own. Android's Chrome has the class and the permission but refuses this (only a service worker may there): known from the first refusal on. */
	const make = (title: string, o?: NotificationOptions): Notification | undefined => {
		try {
			return new Notification(title, o);
		} catch {
			can = false;
			draw();
		}
	};
	remindBtn.onclick = async () => {
		// Before the permission one shows nothing, so it tells whether asking for it is of any use.
		if (remind && can && Notification.permission === "default") make("")?.close(), can && await Notification.requestPermission().catch(() => {});
		else prefs.set("remind", (remind = !remind));
		draw();
	};
	// One class: its switch (`#<class>`), its volume (`#<class>-vol`), and its stored pair. The volume reaches the playback core at mount and at each change, the class's gain alone.
	const strip = (cls: SoundClass, sample: () => void, onSwitch?: () => void): Switch => {
		const btn = $<HTMLButtonElement>(cls), vol = $<HTMLInputElement>(`${cls}-vol`), volOut = $<HTMLOutputElement>(`${cls}-vol-out`), told: (() => void)[] = [];
		const volKey = `${cls}Volume` as const;
		let on = prefs.get(cls), volume = prefs.get(volKey);
		const drawn = () => {
			btn.dataset.state = on ? "on" : "off";
			btn.textContent = on ? m.state_on() : m.state_off();
			btn.setAttribute("aria-pressed", String(on));
			vol.value = volOut.value = String(volume);
			audio.volume(cls, volume);
		};
		const changed = () => (drawn(), told.forEach((f) => f()));
		prefs.on(cls, () => ((on = prefs.get(cls)), changed())); // another tab's switch applies here
		prefs.on(volKey, () => ((volume = prefs.get(volKey)), changed()));
		const set = (next: boolean) => (prefs.set(cls, (on = next)), changed(), next && onSwitch?.());
		btn.onclick = () => set(!on);
		vol.oninput = () => (prefs.set(volKey, (volume = Number(vol.value))), changed());
		vol.onchange = sample;
		drawn();
		return { on: () => on, volume: () => volume, set, setVolume: (v) => (prefs.set(volKey, (volume = v)), changed()), try: sample, onChange: (fn) => void told.push(fn) };
	};
	// Each press here lets the page play, and turning the effects on says what they sound like: the question clip, their one sound.
	const ring = () => audio.play(soundOf("waiting", waitingUrl), waitingUrl);
	const effects = strip("effects", ring, ring), background = strip("background", () => {});
	$("effects-try").onclick = ring;
	/** The system notification of an alert, while the page is hidden or unfocused and Remind is on and allowed. */
	function notice(a: Alert, k: NoticeKind) {
		if (!remind || !can || Notification.permission !== "granted" || (!document.hidden && document.hasFocus())) return;
		const n = make(a.name, { body: a.trust ? m.trust_reminder() : { waiting: m.notify_waiting, error: m.notify_error, done: m.notify_done }[k]({ note: a.note ?? "" }).trim(), tag: a.key, icon: document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href, silent: k !== "waiting" }); // only a question may make the system beep: a failure or a finish is a quiet notice
		if (n) n.onclick = () => (window.focus(), n.close(), open(a));
	}
	draw();
	return {
		remind: (a) => notice(a, "waiting"),
		sound: { effects, background },
		chime: () => effects.on() && ring(),
		signal(fresh) {
			const batch = fresh.map(a => ({ a, kind: noticeKind(a) }));
			if (effects.on() && batch.some(d => d.kind === "waiting")) ring();
			for (const { a, kind } of batch) if (kind) notice(a, kind);
		},
	};
}

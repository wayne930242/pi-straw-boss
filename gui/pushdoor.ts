import type { mountPush } from "./push.ts";

// The hook of the phone's notices (手機通知): on a page that cannot show a notice itself, the row stands where 提醒 is. Its chunk (push.ts, push.css) loads when the settings first open. What the worker (sw.ts) needs with every page shut,
// the page's language and the page he had, is left for it in the cache store, and only while the switch is on.

/** Whether the page can show a notice of its own. Chrome on Android has the class and the permission, and refuses the constructor ("Illegal constructor", a TypeError); so does an iPhone's app on the home screen, and its browser has no such class.
 * Nothing shows and nothing is asked: the data is one no browser can copy, so a browser that would show the notice stops at that, with a DataCloneError, before it does. */
export function ownNotices(): boolean {
	try {
		new Notification("", { data: () => {}, silent: true }).close();
		return true;
	} catch (error) {
		return (error as Error).name === "DataCloneError";
	}
}

/** The notice he pressed, from the address the worker opened (`?notice=<loan>`, empty when it could not read which); the address is his own again. */
export function takeNotice(): string | undefined {
	const query = new URLSearchParams(location.search), loan = query.get("notice");
	if (loan === null) return;
	query.delete("notice");
	history.replaceState(history.state, "", location.pathname + (query.size ? `?${query}` : ""));
	return loan;
}

export interface DoorDeps {
	/** This page has the row: a paired device's whose page cannot show a notice itself. */
	phone: boolean;
	load(): Promise<typeof mountPush>;
	locale(): string;
	/** He pressed a notice, and the worker brought this page to the front. */
	arrived(loan: string): void;
}
const STORE = "sb-push";

export function pushDoor({ phone, load, locale, arrived }: DoorDeps) {
	const remind = phone && document.getElementById("remind"), row = remind && remind.closest<HTMLElement>(".set-row");
	if (!row) return { visit() {}, route() {}, live() {} };
	const notes = document.getElementById("remind-note")!;
	row.replaceChildren();
	notes.textContent = "";

	// ---------- what the worker reads ----------
	let on = false, at = "", written: Promise<unknown> = Promise.resolve();
	const store = globalThis.caches as CacheStorage | undefined; // none on a page without https
	/** One after the other, so that the last said is what stays. */
	const write = (run: () => Promise<unknown>) => (written = written.then(run).catch(() => {}));
	const leave = (name: "locale" | "at", text: string) => write(async () => (await store!.open(STORE)).put(`push/${name}`, new Response(text)));
	const keep = (now: boolean) => {
		on = now && Boolean(store);
		return on ? (void leave("locale", locale()), leave("at", at)) : write(async () => store?.delete(STORE));
	};
	const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
	// A worker is there only while the switch is on.
	void workers?.getRegistration().then((found) => found && keep(true), () => {});
	workers?.addEventListener("message", ({ data }) => void (typeof data?.notice === "string" && arrived(data.notice)));

	// ---------- the row ----------
	let pane: ReturnType<typeof mountPush> | undefined, loading = false, wanted = false;
	const show = () => {
		if (pane || loading) return;
		loading = true;
		void load().then((mount) => ((pane = mount({ row, notes, keep })), pane.look(true)), () => {}).finally(() => (loading = false)); // the next visit, or the link back, tries again
	};
	return {
		/** The settings are shown. */
		visit() { wanted = true; pane ? pane.look(true) : show(); },
		/** The page he is on, as its route; not the settings, where the line does not stand. */
		route(to: string) { at = to; if (on) void leave("at", to); },
		/** The server answers again. */
		live() { if (wanted) pane ? pane.look() : show(); },
	};
}

import { h, hc } from "./dom.ts";
import { get, post } from "./post.ts";
import { m } from "./sentences.ts";

// The row 手機通知 in the settings (docs/how-it-works.md, "Your Mac is lent"): it turns the notices of the lent Mac on for this phone. A chunk of its own (push.css), which pushdoor.ts loads with the settings on a phone.
// What it says comes from the browser and the server, never from the press alone: it is on when the browser has a subscription with the server's present key and the server has this phone.
// The sentences name Google, Chrome and Android because the server sends to Google's service only (src/server/push.ts `SERVICE`); another service there changes `push_google` and `push_unable` here.

type State = "off" | "asking" | "again" | "turning" | "on" | "failed" | "blocked" | "unable" | "unpaired";
/** The word of each state, its dot (style.css `.tog`), and the sentences under it. No dot: nothing to press. */
const SAYS: Record<State, { word: () => string; dot?: string; notes: (() => string)[] }> = {
	off: { word: m.state_off, dot: "off", notes: [m.push_what, m.push_google] },
	asking: { word: m.state_ask, dot: "ask", notes: [m.push_ask] },
	again: { word: m.state_ask, dot: "ask", notes: [m.push_again, m.push_google] },
	turning: { word: m.push_turning, dot: "ask", notes: [m.push_what] },
	on: { word: m.state_on, dot: "on", notes: [m.push_what] },
	failed: { word: m.state_off, dot: "off", notes: [m.push_failed] },
	blocked: { word: m.state_blocked, dot: "blocked", notes: [m.push_blocked, m.push_blocked_phone] },
	unable: { word: m.push_none, notes: [m.push_unable] },
	unpaired: { word: m.push_none, notes: [m.push_unpaired] },
};
/** Turning on has failed for him after this long; if it still comes about, the row says on. Turning off waits so long for the server. */
const SLOW_MS = 20_000, END_MS = 5000;
/** Fails after `ms`, whatever becomes of `run`. */
function within<T>(ms: number, run: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, fail) => {
		timer = setTimeout(() => fail(new Error("slow")), ms);
		(timer as unknown as { unref?(): void }).unref?.();
	});
	return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

interface Server { key: string; on: boolean }
const quiet = <T>(run: Promise<T>) => run.catch(() => undefined);
const workers = () => navigator.serviceWorker as ServiceWorkerContainer | undefined;
const able = () => Boolean(workers() && globalThis.PushManager && globalThis.Notification && globalThis.caches);
const allowed = () => Notification.permission === "granted";
const subscribed = async () => (await workers()?.getRegistration())?.pushManager.getSubscription();
const keyOf = (sub: PushSubscription) => btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey ?? new ArrayBuffer()))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
/** What the server says; `unpaired`, or undefined while it does not answer. */
async function ask(): Promise<Server | "unpaired" | undefined> {
	const answer = await quiet(get("push"));
	return answer?.ok ? (answer.body as unknown as Server) : answer && [401, 403].includes(answer.status) ? "unpaired" : undefined;
}

export interface PushDeps {
	row: HTMLElement;
	/** The place under the row, which a screen reader follows. */
	notes: HTMLElement;
	/** Leaves the worker the page's language and place, or takes all it has away. */
	keep(on: boolean): Promise<unknown>;
}
export function mountPush({ row, notes, keep }: PushDeps) {
	const name = h("span", { class: "push-name", id: "push-label" }, m.push_name()), button = h("button", { class: "pair-btn tog", id: "push", type: "button", "aria-labelledby": "push-label push" }), none = hc("span", "push-none");
	row.append(name, button, none);
	notes.classList.add("push-notes");
	notes.classList.remove("set-note");
	let state: State | undefined, refused = false, busy = false, seen = 0;
	/** Counts his presses that turn it on or off: what an earlier one still waits for changes nothing any more. */
	let run = 0;
	function draw(next = state) {
		state = next;
		const says = state && SAYS[state];
		button.hidden = !says?.dot;
		button.textContent = says?.dot ? says.word() : "";
		button.dataset.state = says?.dot ?? "off";
		button.setAttribute("aria-pressed", String(state === "on"));
		none.textContent = says && !says.dot ? says.word() : "";
		notes.dataset.tone = state === "failed" ? "said" : "";
		notes.replaceChildren(...(says?.notes ?? []).map((say) => hc("span", "set-note", say())));
	}

	/** Ends it here and at the server, and the worker goes with what was left for it. Each part goes though another fails, until a later press. */
	async function end(mine = run) {
		for (const part of [
			async () => (await subscribed())?.unsubscribe(),
			() => within(END_MS, post("push/off", {})),
			async () => (await workers()?.getRegistration())?.unregister(),
			() => keep(false),
		]) if (mine === run) await quiet<unknown>(part());
	}

	/** What is so now. `fresh`: he opened the settings, so what the last press came to is no longer said. */
	async function look(fresh = false) {
		if (busy) return;
		const turn = ++seen;
		if (!able() || refused) return draw("unable");
		const [server, sub] = await Promise.all([ask(), quiet(subscribed())]);
		if (busy || turn !== seen) return;
		if (server === "unpaired") return draw("unpaired");
		if (Notification.permission === "denied") {
			draw("blocked");
			if (sub || server?.on) await end(); // so that lifting the block turns nothing on by itself
			return;
		}
		if (!server) return draw(); // nothing new is known
		if (allowed() && server.on && sub && keyOf(sub) === server.key) return draw("on");
		if (!fresh && (state === "failed" || (state === "again" && Notification.permission === "default"))) return;
		draw("off");
	}

	/** Turns it on, with the browser's permission given: what that came to. */
	async function turnOn(mine: number): Promise<State> {
		const still = async <T>(step: Promise<T>) => {
			const came = await step;
			if (mine !== run) throw new Error("pressed again");
			return came;
		};
		try {
			const server = await still(ask());
			if (!server || server === "unpaired") return server ?? "failed";
			await still(keep(true));
			const found = await still(workers()!.register("sw.js")), worker = found.active ? found : await still(workers()!.ready); // a browser subscribes with a worker that runs
			let sub = await still(worker.pushManager.getSubscription());
			if (sub && keyOf(sub) !== server.key) sub = (await still(sub.unsubscribe()), null);
			sub ??= await still(worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: server.key }));
			const { endpoint, keys } = sub.toJSON(), answer = await still(post("push/on", { endpoint, keys }));
			if (answer.ok && answer.body.on === true) return "on";
			await end(mine);
			if (answer.status === 400) refused = true; // the browser's service is none the server sends to
			return refused ? "unable" : [401, 403].includes(answer.status) ? "unpaired" : "failed";
		} catch {
			await end(mine);
			return "failed";
		}
	}
	/** What he is told of it: a slow one has failed, and his next press begins anew. */
	async function start(): Promise<State> {
		const mine = ++run, turned = turnOn(mine);
		try {
			return await within(SLOW_MS, turned);
		} catch {
			void turned.then(() => void (mine === run && look()));
			return "failed";
		}
	}
	async function press() {
		if (!allowed()) {
			draw("asking");
			const said = await quiet(Notification.requestPermission());
			if (!allowed()) return draw(said === "denied" ? "blocked" : "again");
		}
		if (state === "on") return run++, await end(), draw("off");
		draw("turning");
		draw(await start());
	}
	button.onclick = () => {
		if (busy) return;
		if (state === "blocked" && Notification.permission === "denied") return void look();
		busy = true;
		seen++;
		void press().finally(() => (busy = false));
	};

	// He changes the permission outside the page, and comes back to it.
	void quiet((async () => (await navigator.permissions?.query({ name: "notifications" }))?.addEventListener("change", () => void look()))());
	document.addEventListener("visibilitychange", () => void (document.hidden || look()));
	return { look: (fresh?: boolean) => void look(fresh) };
}

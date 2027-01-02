// The row 手機通知 in the demo (`?push=<state>`): a made-up phone's browser and server answers under the real row (push.ts), which a press of the demo's own takes to the states that come after one. It registers no worker and shows no notice.

export const PUSH_STATES = ["off", "asking", "again", "turning", "on", "failed", "blocked", "unable", "unpaired"] as const;
type Demo = (typeof PUSH_STATES)[number];
const KEY = "BDemo123", never = () => new Promise<never>(() => {});

/** True where the address asks for a state: the page then is a phone's, and opens its settings. `press` presses the row's button, and says whether that could be done: the row has no button before its first answer, and the settings none before they are shown. */
export function pushFromUrl(search: string, press: () => boolean): boolean {
	const asked = new URLSearchParams(search).get("push");
	if (asked === null) return false;
	const state: Demo = PUSH_STATES.find((s) => s === asked) ?? "off", pressed = ["asking", "again", "turning", "failed"].includes(state);
	let permission: NotificationPermission = state === "blocked" ? "denied" : state === "on" ? "granted" : "default", on = state === "on", toPress = pressed;
	const bytes = Uint8Array.from(atob(KEY), (c) => c.charCodeAt(0)), sub = { options: { applicationServerKey: bytes.buffer }, toJSON: () => ({ endpoint: "https://fcm.googleapis.com/demo", keys: {} }), unsubscribe: async () => true };
	const found = { active: {}, unregister: async () => true, pushManager: { getSubscription: async () => (on ? sub : null), subscribe: async () => (state === "turning" ? never() : state === "failed" ? Promise.reject(new DOMException("demo", "AbortError")) : sub) } };
	const box = { register: async () => found, getRegistration: async () => (on ? found : undefined), addEventListener() {} };
	class Notice {
		static get permission() { return permission; }
		static async requestPermission() { return state === "asking" ? never() : (permission = state === "again" ? "default" : "granted"); }
		constructor() { throw new TypeError("Illegal constructor"); }
	}
	Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: state === "unable" ? undefined : box });
	const real = globalThis.fetch, reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
	// A browser's `caches` is a getter: an assignment to it throws.
	Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => ({ put: async () => {} }), delete: async () => true } });
	Object.assign(globalThis, { Notification: Notice, PushManager: class {}, fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = /api\/push(\/on|\/off)?$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
		if (!path) return real(input, init);
		if (state === "unpaired") return reply(403, { error: "local_only" });
		if (path[1]) return reply(200, { on: (on = path[1] === "/on") });
		if (toPress) (toPress = false), setTimeout(function again() { press() || setTimeout(again, 200); }, 0);
		return reply(200, { key: KEY, on });
	} });
	return true;
}

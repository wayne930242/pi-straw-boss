import type { LinkView } from "../src/link/holdertypes.ts";
import { h } from "./dom.ts";
import { type Answer, post } from "./post.ts";
import { m } from "./sentences.ts";

const reason = (r: Answer) => r.body.reason ?? m.refused({ status: r.status });
export type Act = (name: string, body?: Record<string, unknown>) => Promise<Answer>;

/** Ordinary actions refresh at once. Setup waits for the next poll; acknowledging a prefill is silent. */
export function teamActions(root: HTMLElement, status: HTMLElement, draw: (view: LinkView) => void, setup: () => void) {
	let seen = false;
	async function refresh() {
		if (!root.isConnected && seen) return;
		const r = await post("link/state", {}).catch(() => undefined);
		if (!r) return;
		// SAFETY: control.ts passes through the holder's LinkView; the page has no schema to check it against.
		if (r.ok) { seen = true; return draw(r.body.view as unknown as LinkView); }
		if (r.body.error === "no_holder") return setup();
		status.textContent = reason(r);
	}
	const act: Act = async (name, body = {}) => {
		const r = await post(`link/${name}`, body).catch(() => ({ ok: false, status: 0, body: { reason: m.no_answer() } }));
		status.textContent = r.ok ? "" : reason(r);
		void refresh();
		return r;
	};
	const enable = async () => {
		const r = await post("link/enable", {}).catch(() => undefined);
		status.textContent = r?.ok ? m.link_setup_wait() : (r ? reason(r) : m.no_answer());
	};
	const clearPrefill = () => void post("link/prefill-clear", {}).catch(() => {});
	const watch = () => {
		const timer = setInterval(() => (root.isConnected ? void refresh() : clearInterval(timer)), 2000);
		void refresh();
	};
	return { act, enable, clearPrefill, watch };
}

type Run = () => void | Promise<unknown>;
/** Irreversible action: the first press asks, the second does it. */
export const sure = (text: string, ask: string, run: Run) => button(text, run, "later", ask);
export function button(text: string, run: Run, cls = "later", ask?: string) {
	const b = h("button", { type: "button", class: cls }, text);
	let armed: ReturnType<typeof setTimeout> | undefined;
	const reset = () => { armed = undefined; b.textContent = text; delete b.dataset.armed; };
	b.onclick = () => {
		if (ask !== undefined && !armed) {
			b.textContent = ask;
			b.dataset.armed = "true";
			armed = setTimeout(reset, 5000);
			return;
		}
		if (armed) { clearTimeout(armed); armed = undefined; }
		b.disabled = true;
		void Promise.resolve(run()).finally(() => { b.disabled = false; if (ask !== undefined) reset(); });
	};
	return b;
}

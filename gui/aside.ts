import { type Alert, rankOf } from "./alerts.ts";
import type { Stacked } from "./overlay.ts";

/** The dialogs ADE takes off the stack (docs/specs/2026-12-24-ade.md, section 4: an agent's question is at the end of its conversation), and what Dashboard opens again of them. Pure: overlay.ts `swap` runs these. */
export function dialogsAside<F>() {
	let aside: string[] = [];
	return {
		/** Only the alerts that `stay` keep their dialog and their place in the queue. */
		only: (stay: (a: Alert) => boolean) => (s: Stacked<F>): Stacked<F> => {
			const gone = s.open.filter((o) => !stay(o.alert));
			if (!gone.length && s.queue.every(stay)) return s;
			aside.push(...gone.map((o) => o.alert.key));
			return { open: s.open.filter((o) => !gone.includes(o)), queue: s.queue.filter(stay) };
		},
		/** Those that still wait open again, beneath what is open now and without focus. */
		again: (s: Stacked<F>): Stacked<F> => {
			const back = aside.flatMap((key) => s.queue.find((q) => q.key === key && rankOf(q) === 0) ?? []);
			aside = [];
			return back.length ? { open: [...back.map((alert) => ({ alert, back: undefined, raised: alert.mark })), ...s.open], queue: s.queue.filter((q) => !back.includes(q)) } : s;
		},
	};
}

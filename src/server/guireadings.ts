import type { ServerResponse } from 'node:http';
import { netSplice } from '../guidelta.ts';
import type { Net } from '../net.ts';
import type { PoolRow } from '../pool/view.ts';

// The original pool row on both paired networks. A new local field must not travel by default.
function pairedRow({ until, id, project, state, kind, subject, points, holder, due, after }: PoolRow) {
	return { until, id, project, state, kind, subject, points, holder, due, after };
}

// A stream takes its initial reading and all later splices from the same audience. Keep both
// baselines even when nobody listens: an idle read or a box update can precede a reconnect.
/** `behind`: a page whose line is still full is skipped, and gets the newest reading whole once it has caught up, so a slow line shows the present and never works through a pile of old pictures. */
export function createGuiReadings(send: (to: ServerResponse, data: string, event?: string) => void, behind: (to: ServerResponse) => boolean = () => false) {
	function audience() {
		const pages = new Map<ServerResponse, boolean>(), late = new Set<ServerResponse>();
		let last: string | undefined;
		const catchUp = (json: string) => late.forEach((page) => { if (!behind(page)) (late.delete(page), send(page, json)); });
		return {
			get last() { return last; },
			attach(res: ServerResponse, delta: boolean) {
				pages.set(res, delta);
				if (last !== undefined) send(res, last);
				return () => (late.delete(res), pages.delete(res));
			},
			publish(json: string, reset: boolean) {
				const before = last;
				if (!reset && before === json) return catchUp(json), false;
				last = json;
				let patch: string | undefined;
				if (!reset && before && [...pages.values()].includes(true)) patch = netSplice(before, json);
				pages.forEach((delta, page) => {
					if (late.has(page)) return;
					if (behind(page)) late.add(page);
					else delta && patch ? send(page, patch, 'delta') : send(page, json);
				});
				catchUp(json);
				return before !== json;
			},
		};
	}
	const local = audience(), paired = audience();
	return {
		get paired() { return paired.last; },
		attach: (res: ServerResponse, remote: boolean, delta: boolean) => (remote ? paired : local).attach(res, delta),
		publish(net: Net, reset = false) {
			const full = JSON.stringify(net);
			const shared = net.pool?.length ? JSON.stringify({ ...net, pool: net.pool.map(pairedRow) }) : full;
			local.publish(full, reset);
			return paired.publish(shared, reset); // a private change does not wake operate sessions either
		},
	};
}

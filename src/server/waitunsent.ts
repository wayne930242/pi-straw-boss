import { waitQueue } from "./waitqueue.ts";
import type { Slot } from "./record.ts";
import type { WaitDeps } from "./towerdirect.ts";

// A main's device wait that code could not send (towerdirect.ts `directWait`): its tower is told as before, and the wait is kept here and tried again once a minute for a day, so it no longer depends on a run alone
// (docs/specs/2026-11-24-capacity.md, box mains). It goes once, whoever sends it: a run records it in the ledger under the same derived event, and `forwardWait` sends nothing the ledger holds.

export interface Unsent { event: string; from: { id: string; name: string }; short: string; text: string; at: number }
export const UNSENT_KEEP_MS = 24 * 60 * 60_000;
const MAX = 64;

export interface UnsentDeps {
	slot: Slot;
	now(): number;
	log(event: string, facts: Record<string, string | number>): void;
}
export function unsentWaits(d: UnsentDeps) {
	const { read, write } = waitQueue<Unsent>(d.slot, "waitunsent.json");
	const busy = new Set<string>();
	/** One change of the file as it is now; an unreadable file is left alone, and says so. */
	const change = (ws: string, to: (rows: Unsent[]) => Unsent[]): boolean => {
		try {
			const before = read(ws), after = to(before);
			if (after.length !== before.length || after.some((r, i) => r !== before[i])) write(ws, after);
			return true;
		} catch (e) { d.log("wait-unsent-failed", { workspace: ws, error: (e as Error).message.slice(0, 160) }); return false; }
	};
	return {
		/** True when the wait is kept, and will be tried again. */
		keep: (ws: string, row: Unsent): boolean => change(ws, (rows) => (rows.some((r) => r.event === row.event) ? rows : [...rows, row].slice(-MAX))),
		/** The main withdrew its waits on that device: how many of them had not gone. */
		drop(ws: string, from: string, short: string): number {
			let n = 0;
			change(ws, (rows) => rows.filter((r) => !(r.from.id === from && r.short === short && ++n)));
			return n;
		},
		/** One try of every kept wait of the workspace whose raiser still runs. */
		async retry(ws: string, wait: WaitDeps, tell: (to: string, text: string) => Promise<unknown>): Promise<void> {
			if (busy.has(ws)) return;
			busy.add(ws);
			try {
				let rows: Unsent[];
				try { rows = read(ws); } catch { return; }
				if (!rows.length) return;
				const net = await wait.read().catch(() => undefined);
				for (const row of rows) {
					const done = () => change(ws, (now) => now.filter((r) => r.event !== row.event));
					if (d.now() - row.at >= UNSENT_KEEP_MS) {
						done();
						d.log("wait-unsent-expired", { workspace: ws, from: row.from.id });
						await tell(row.from.id, `Your wait on ${row.short} could not be sent for a day, and sb stops trying. If you still need it, raise it again with call_tower waitsOn, or ask the boss.`).catch(() => undefined);
						continue;
					}
					if (!net?.sessions.some((s) => s.id === row.from.id) || !read(ws).some((r) => r.event === row.event)) continue;
					const sent = await wait.forward(row.from, row.event, row.text).catch((e: Error) => ({ fallback: e.message }));
					if ("fallback" in sent) continue;
					done();
					d.log("wait-unsent-sent", { workspace: ws, from: row.from.id, ...("delivered" in sent ? { wait: sent.delivered } : { why: sent.refused }) });
				}
			} finally { busy.delete(ws); }
		},
	};
}
export type UnsentWaits = ReturnType<typeof unsentWaits>;

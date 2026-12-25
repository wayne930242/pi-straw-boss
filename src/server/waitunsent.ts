import { nameOf } from "../reach.ts";
import { phrase } from "./phrase.ts";
import { waitQueue } from "./waitqueue.ts";
import type { Slot } from "./record.ts";
import type { WaitDeps } from "./towerdirect.ts";

// A main's device wait that code could not send (towerdirect.ts `directWait`): its tower is told as before, and the wait is kept here and tried again once a minute for a day, so it no longer depends on a run alone
// (docs/specs/2026-11-24-capacity.md, box mains). It goes once, whoever sends it (waitonce.ts), for the main that has the raiser's work now, and not at all once the tower answered it or its raiser withdrew it, is gone, or has
// nothing open left.

export interface Unsent { event: string; from: { id: string; name: string }; short: string; text: string; at: number; /** Its raiser had open todos when it raised it. */ works?: true }
export const UNSENT_KEEP_MS = 24 * 60 * 60_000;
const MAX = 64;
/** Looks in a row that have to see a raiser gone, or with nothing open, before its wait is dropped: a rotation or a restart of the broker shows either for a moment. */
const SURE = 2;

export interface UnsentDeps {
	slot: Slot;
	now(): number;
	log(event: string, facts: Record<string, string | number>): void;
	/** The main that has the work of `id` now, after its handovers. */
	heir(id: string): string;
	/** How many open todos a main has; undefined when nobody can tell. */
	open(id: string): number | undefined;
}
export function unsentWaits(d: UnsentDeps) {
	const { read, write } = waitQueue<Unsent>(d.slot, "waitunsent.json");
	const busy = new Set<string>(), over = new Map<string, number>();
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
		keep: (ws: string, row: Unsent): boolean => change(ws, (rows) => (rows.some((r) => r.event === row.event) ? rows : [...rows, { ...row, ...((d.open(row.from.id) ?? 0) > 0 ? { works: true as const } : {}) }].slice(-MAX))),
		/** The tower answered the wait of `event`. */
		answered: (ws: string, event: string): boolean => change(ws, (rows) => rows.filter((r) => r.event !== event)),
		/** The main withdrew its waits on that device: how many of them had not gone. */
		drop(ws: string, from: string, short: string): number {
			let n = 0;
			change(ws, (rows) => rows.filter((r) => !((r.from.id === from || d.heir(r.from.id) === from) && r.short === short && ++n)));
			return n;
		},
		/** One try of every kept wait of the workspace whose raiser, or the main that took its work over, still runs. */
		async retry(ws: string, wait: WaitDeps, tell: (to: string, text: string) => Promise<unknown>): Promise<void> {
			if (busy.has(ws)) return;
			busy.add(ws);
			try {
				let rows: Unsent[];
				try { rows = read(ws); } catch { return; }
				if (!rows.length) return;
				const net = await wait.read().catch(() => undefined);
				for (const row of rows) {
					const kept = () => { try { return read(ws).some((r) => r.event === row.event); } catch { return true; } };
					const done = () => (over.delete(row.event), change(ws, (now) => now.filter((r) => r.event !== row.event)));
					/** True once `SURE` looks in a row said so. */
					const sure = () => { const n = (over.get(row.event) ?? 0) + 1; over.set(row.event, n); return n >= SURE; };
					const id = d.heir(row.from.id);
					if (d.now() - row.at >= UNSENT_KEEP_MS) {
						done();
						d.log("wait-unsent-expired", { workspace: ws, from: id });
						await tell(id, `Your wait on ${row.short} could not be sent for a day, and sb stops trying. If you still need it, raise it again with call_tower waitsOn, or ask the boss.`).catch(() => undefined);
						continue;
					}
					if (!net?.sessions.length || !kept()) continue;
					const raiser = net.sessions.find((s) => s.id === id);
					if (!raiser) {
						if (sure()) (done(), d.log("wait-unsent-over", { workspace: ws, from: id, why: "raiser gone" }));
						continue;
					}
					if (row.works && d.open(id) === 0) {
						if (!sure()) continue;
						done();
						d.log("wait-unsent-over", { workspace: ws, from: id, why: "nothing open" });
						await tell(id, `Your wait on ${row.short} never went, and sb no longer sends it: your todo list has nothing open. If you still need it, raise it again with call_tower waitsOn.`).catch(() => undefined);
						continue;
					}
					over.delete(row.event);
					const from = id === row.from.id ? row.from : { id, name: phrase(nameOf(raiser), 40) || id };
					const sent = await wait.forward(from, row.event, row.text).catch((e: Error) => ({ fallback: e.message }));
					if ("fallback" in sent) continue;
					const dropped = !kept();
					done();
					d.log("wait-unsent-sent", { workspace: ws, from: id, ...("delivered" in sent ? { wait: sent.delivered } : { why: sent.refused }) });
					if (dropped && "delivered" in sent) await wait.withdraw?.(id, row.short, sent.delivered).catch(() => undefined);
				}
			} finally { busy.delete(ws); }
		},
	};
}
export type UnsentWaits = ReturnType<typeof unsentWaits>;

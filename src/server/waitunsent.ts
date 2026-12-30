import { nameOf } from "../reach.ts";
import { phrase } from "./phrase.ts";
import { waitQueue } from "./waitqueue.ts";
import type { Slot } from "./record.ts";
import type { WaitDeps } from "./towerdirect.ts";

// A main's device wait that code could not send (towerdirect.ts `directWait`): its tower is told as before, and the wait is kept here and tried again once a minute for a day, so it no longer depends on a run alone
// (docs/specs/2026-11-24-capacity.md, box mains). It goes once, whoever sends it (waitonce.ts), for the main that has the raiser's work now. A missing main is not evidence that the work ended.

export interface Unsent { event: string; from: { id: string; name: string }; short: string; text: string; at: number; /** Its raiser had open todos when it raised it. */ works?: true }
export const UNSENT_KEEP_MS = 24 * 60 * 60_000;
const MAX = 64;

export interface UnsentDeps {
	slot: Slot;
	now(): number;
	log(event: string, facts: Record<string, string | number>): void;
	/** The main that has the work of `id` now, after its handovers. */
	heir(id: string): string;
	/** How many open todos a main has; undefined when nobody can tell. */
	open(id: string): number | undefined;
	/** Whether the wait of `event` went already, whoever sent it (waitonce.ts). */
	went(ws: string, event: string): boolean;
}
export function unsentWaits(d: UnsentDeps) {
	const { read, write } = waitQueue<Unsent>(d.slot, "waitunsent.json");
	const busy = new Set<string>(), empty = new Map<string, string>(), key = (ws: string, event: string) => `${ws}\n${event}`;
	// A failed removal leaves a stale row on disk. Until the next successful write, neither send it nor tell its raiser again.
	const ended = new Map<string, Set<string>>();
	const end = (ws: string, event: string) => {
		empty.delete(key(ws, event));
		ended.set(ws, (ended.get(ws) ?? new Set()).add(event));
	};
	const kept = (ws: string, event: string): boolean | undefined => {
		if (ended.get(ws)?.has(event)) return false;
		try { return read(ws).some((r) => r.event === event); } catch { return undefined; }
	};
	/** One change of the file as it is now; an unreadable file is left alone, and says so. */
	const change = (ws: string, to: (rows: Unsent[]) => Unsent[] = (rows) => rows): boolean => {
		try {
			const before = read(ws), after = to(before.filter((r) => !ended.get(ws)?.has(r.event)));
			if (after.length !== before.length || after.some((r, i) => r !== before[i])) write(ws, after);
			ended.delete(ws);
			return true;
		} catch (e) { d.log("wait-unsent-failed", { workspace: ws, error: (e as Error).message.slice(0, 160) }); return false; }
	};
	const drop = (ws: string, matches: (r: Unsent) => boolean, why: string) => {
		let n = 0;
		change(ws, (rows) => rows.filter((r) => {
			if (!matches(r)) return true;
			end(ws, r.event);
			d.log("wait-unsent-over", { workspace: ws, from: r.from.id, event: r.event, why });
			n++;
			return false;
		}));
		return n;
	};
	return {
		/** Only a wait still in this workspace's retry queue releases its run's guard. */
		has: (ws: string, event: string) => kept(ws, event) === true,
		/** True when the wait is kept, and will be tried again. */
		keep(ws: string, row: Unsent): boolean {
			let evicted: Unsent | undefined;
			const ok = change(ws, (rows) => {
				if (rows.some((r) => r.event === row.event)) return rows;
				if (rows.length >= MAX) evicted = rows[0];
				return [...rows, { ...row, ...((d.open(row.from.id) ?? 0) > 0 ? { works: true as const } : {}) }].slice(-MAX);
			});
			if (ok && evicted) {
				empty.delete(key(ws, evicted.event));
				d.log("wait-unsent-over", { workspace: ws, from: evicted.from.id, event: evicted.event, why: "queue full" });
			}
			return ok;
		},
		/** The tower answered the wait of `event` by name. */
		answered: (ws: string, event: string) => {
			if (kept(ws, event) === undefined) end(ws, event); // the queue cannot be read now: the answer counts once it can
			return drop(ws, (r) => r.event === event, "answered") > 0;
		},
		/** The main withdrew its waits on that device: how many of them had not gone. Throws when the queue cannot be read, so nobody takes a wait for withdrawn that will still go. */
		drop(ws: string, from: string, short: string): number {
			try { read(ws); } catch (e) { throw new Error(`sb could not read the waits it keeps to try again, so none of them is withdrawn: ${(e as Error).message.slice(0, 160)}`); }
			return drop(ws, (r) => r.short === short && (r.from.id === from || d.heir(r.from.id) === from), "withdrawn");
		},
		/** One try of every kept wait of the workspace whose raiser, or the main that took its work over, still runs. */
		async retry(ws: string, wait: WaitDeps, tell: (to: string, text: string) => Promise<unknown>): Promise<void> {
			if (busy.has(ws)) return;
			busy.add(ws);
			try {
				if (ended.has(ws)) change(ws);
				let rows: Unsent[];
				try { rows = read(ws).filter((r) => !ended.get(ws)?.has(r.event)); } catch { return; }
				if (!rows.length) return;
				const net = await wait.read().catch(() => undefined);
				for (const row of rows) {
					const { event } = row, k = key(ws, event);
					if (kept(ws, event) !== true) continue;
					const done = () => (end(ws, event), change(ws));
					const id = d.heir(row.from.id), raiser = net?.sessions.find((s) => s.id === id);
					if (d.went(ws, event)) { done(); continue; } // the tower's run forwarded it, and told its raiser
					const age = d.now() - row.at;
					if (age >= UNSENT_KEEP_MS) {
						// It goes no more. A raiser that is away hears so when it is back, within one more day.
						if (!raiser && age < 2 * UNSENT_KEEP_MS) continue;
						done();
						d.log("wait-unsent-expired", { workspace: ws, from: id, event, why: "one day" });
						if (raiser) await tell(id, `Your wait on ${row.short} could not be sent for a day, and sb stops trying. If you still need it, raise it again with call_tower waitsOn, or ask the boss.`).catch(() => undefined);
						continue;
					}
					if (!raiser) { empty.delete(k); continue; }
					if (row.works && d.open(id) === 0) {
						// Two consecutive empty lists from the same main, never one from each side of a handover.
						if (empty.get(k) !== id) { empty.set(k, id); continue; }
						done();
						d.log("wait-unsent-over", { workspace: ws, from: id, event, why: "nothing open" });
						await tell(id, `Your wait on ${row.short} never went, and sb no longer sends it: your todo list has nothing open. If you still need it, raise it again with call_tower waitsOn.`).catch(() => undefined);
						continue;
					}
					empty.delete(k);
					const from = id === row.from.id ? row.from : { id, name: phrase(nameOf(raiser), 40) || id };
					const sent = await wait.forward(from, event, row.text).catch((e: Error) => ({ fallback: e.message }));
					if ("fallback" in sent) continue;
					const dropped = kept(ws, event) === false;
					done();
					d.log("wait-unsent-sent", { workspace: ws, from: id, event, ...("delivered" in sent ? { wait: sent.delivered } : { why: sent.refused }) });
					if (dropped && "delivered" in sent) await wait.withdraw?.(id, row.short, sent.delivered).catch(() => undefined);
				}
			} finally { busy.delete(ws); }
		},
	};
}
export type UnsentWaits = ReturnType<typeof unsentWaits>;

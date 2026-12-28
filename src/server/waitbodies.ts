import { HOLDER_NOTE_CAP } from "../link/holdertypes.ts";
import { LIMITS } from "../link/kinds.ts";
import type { WaitsDeps } from "./linkwaits.ts";
import { waitQueue } from "./waitqueue.ts";

type Part = Parameters<WaitsDeps["send"]>[1] & { team: string };
type Origin = { n: number; label: string; writer?: string };
interface Body { at: number; parts: Part[]; origin?: Origin; failed?: true; sending?: true }
export type AnswerFailure = (ws: string, origin: Origin | undefined, part: Part, uncertain?: boolean) => Promise<void>;
const MAX = 128;
const destination = (p: Part) => `${p.team}/${p.device}`;
const retryable = (code: unknown) => code === "no_tower" || code === "no_holder" || code === "no_caps";

/** The wait queue's body lane. Unlike progress receipts, answers and notes must never be coalesced,
 * truncated or evicted by another wait. Old servers can still drain their unchanged receipt file. */
export function waitBodies(d: Pick<WaitsDeps, "slot" | "now" | "send" | "caps" | "log">, keepMs: number, notify: AnswerFailure) {
	const q = waitQueue<Body>(d.slot, "waitanswers.json");
	const send = async (ws: string, part: Part) => {
		const needed = part.inReplyTo ? "tower-reply" : part.wait?.toHolder ? HOLDER_NOTE_CAP : part.wait?.re ? "tower.note" : part.wait?.kind === "approval" ? "tower.approval" : part.wait ? "tower.wait" : undefined;
		if (needed && !d.caps(part.team, part.device).includes(needed)) return { ok: false, code: "no_caps", error: `no fresh ${needed} capability` };
		return d.send(ws, part).catch((e: Error) => ({ ok: false, code: undefined, error: e.message }));
	};
	return {
		async deliver(ws: string, parts: Part[], origin: Origin): Promise<{ ok: boolean; queued?: true; error?: string }> {
			if (parts.some(p => Buffer.byteLength(p.text) > LIMITS.towerText)) return { ok: false, error: "answer exceeds the Straw Link message limit" };
			const rows = q.read(ws), first = parts[0]!;
			if (rows.length >= MAX) return { ok: false, error: "wait answer queue is full; retry after a delivery" };
			if (!rows.some(r => !r.failed && destination(r.parts[0]!) === destination(first))) {
				while (parts.length) {
					const r = await send(ws, parts[0]!);
					if (!r.ok) {
						if (!retryable(r.code)) {
							if (parts[0] === first) return r;
							// Already sent the answer body: don't invite the caller to repeat it. Report its failed closing receipt.
							q.write(ws, [...rows, { at: d.now(), parts, origin, failed: true }]);
							return { ok: true };
						}
						break;
					}
					parts = parts.slice(1);
				}
				if (!parts.length) return { ok: true };
			}
			q.write(ws, [...rows, { at: d.now(), parts, origin }]);
			d.log("link-wait-answer-queued", { ws, device: first.device });
			return { ok: true, queued: true };
		},
		withdraw(ws: string, team: string, device: string, id: string) {
			const before = q.read(ws), keep = before.filter(r => !r.parts.some(p => p.team === team && p.device === device && p.wait?.re === id));
			if (keep.length !== before.length) q.write(ws, keep);
		},
		async drain(ws: string) {
			let rows = q.read(ws), budget = 8;
			const blocked = new Set<string>();
			for (const row of [...rows]) {
				const part = row.parts[0]!, key = destination(part);
				// A restart between submitting a body and recording its result cannot establish non-delivery.
				if (row.sending || d.now() - row.at >= keepMs) row.failed = true;
				while (!row.failed && !blocked.has(key) && row.parts.length && budget > 0) {
					budget--;
					row.sending = true;
					q.write(ws, rows);
					const result = await send(ws, row.parts[0]!);
					delete row.sending;
					if (!result.ok) {
						if (!retryable(result.code)) { row.failed = true; break; }
						blocked.add(key);
						// Move this peer's whole queue behind the others, preserving its order for the next sweep.
						rows = [...rows.filter(r => destination(r.parts[0]!) !== key), ...rows.filter(r => destination(r.parts[0]!) === key)];
						q.write(ws, rows);
						break;
					}
					row.parts.shift();
					if (row.parts.length) q.write(ws, rows);
				}
				if (row.failed) {
					q.write(ws, rows); // A failed notification retries locally, never the answer or its peer's queue.
					try { await notify(ws, row.origin, row.parts[0]!, row.sending); }
					catch { d.log("link-wait-answer-notification-pending", { ws, device: part.device }); continue; }
				} else if (row.parts.length) continue;
				d.log(row.failed ? "link-wait-answer-failed" : "link-wait-answer-sent", { ws, device: part.device });
				rows.splice(rows.indexOf(row), 1);
				q.write(ws, rows);
			}
		},
	};
}

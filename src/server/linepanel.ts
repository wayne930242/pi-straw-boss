import type { Reply } from "../control.ts";
import { drop, order, pause, resume, stop } from "../lineops.ts";
import { aheadOf } from "../lineforecast.ts";
import type { Table } from "../lines.ts";
import type { createLineWatch } from "./linewatch.ts";

// What the boss does with a resource line from the roster (docs/specs/2026-12-23-baton.md, "The roster in the GUI"): `line/move`, `pause`, `resume`, `stop` and `drop`. His own acts: they reach the server as his other page actions do
// (control.ts, beside `pool/drop`), and no tower is asked. The page asks him before a stop and a drop. What he saw may be 5 seconds old, so a request names the entries it means, and one that is not where he saw it is refused as `changed`
// or `started` rather than done to something else.
// A booking whose time is still to come stands first then, whatever he moves before: "to the front" leaves it out, and the answer to a move names it (`booked`).

type Watch = Pick<ReturnType<typeof createLineWatch>, "names" | "change">;
export interface LinePanelDeps { watch(): Watch | undefined; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void }

const ID = /^[0-9a-f]{8,32}$/, MAX_MIN = 7 * 24 * 60, WHY_MAX = 300;
class Refused extends Error { readonly status: number; readonly code: string; constructor(status: number, code: string, reason: string) { super(reason); this.status = status; this.code = code; } }
const changed = () => new Refused(409, "changed", "The line changed meanwhile: that entry is not where you saw it.");
const id = (v: unknown): string => { if (typeof v !== "string" || !ID.test(v)) throw new Refused(400, "bad_request", "Name the entry by its id."); return v; };

/** The change a request asks for, its fields checked before the line is touched. */
function workOf(op: string, line: string, json: Record<string, unknown>, now: number): ((t: Table) => string) | undefined {
	const waiter = (t: Table, entry: string) => { const at = t.find(entry); if (!at || (at.k === undefined && t.look().waiters.some((w) => w.entry.id === entry && w.parted))) throw changed(); if (at.k !== undefined) throw new Refused(409, "started", "Its turn has come meanwhile."); return at.entry; };
	switch (op) {
		case "move": {
			const entry = id(json.entry), before = json.first === true ? undefined : id(json.before);
			if (entry === before) throw new Refused(400, "bad_request", "An entry cannot go before itself.");
			return (t) => {
				const ahead = (id: string) => (t.look().waiters.find((w) => w.entry.id === id)?.entry.booked ?? 0) > now, other = before ?? t.look().waiters.find((w) => !w.parted && !ahead(w.entry.id))?.entry.id;
				waiter(t, entry);
				if (before === undefined && ahead(entry)) return "it stands first at the time it has booked";
				if (other === undefined || other === entry) return "it is the first already";
				waiter(t, other);
				const stood = t.look().waiters.map((w) => w.entry.id);
				if (stood.indexOf(entry) < stood.indexOf(other)) throw changed(); // it stands ahead already: before `other` it would go back
				return order(t, line, entry, other, now, undefined, "boss");
			};
		}
		case "pause": {
			const { minutes } = json, why = typeof json.why === "string" ? json.why.replace(/\s+/g, " ").trim().slice(0, WHY_MAX) : "";
			if (minutes !== undefined && !(typeof minutes === "number" && minutes > 0 && minutes <= MAX_MIN)) throw new Refused(400, "bad_request", "minutes is a number above 0, up to 7 days.");
			return (t) => pause(t, line, { why, at: now, boss: true, ...(minutes === undefined ? {} : { until: now + minutes * 60_000 }) });
		}
		case "resume": return (t) => resume(t, line);
		case "stop": { const entry = id(json.entry); return (t) => { if (t.find(entry)?.k === undefined) throw changed(); return stop(t, line, entry, now); }; }
		case "drop": { const entry = id(json.entry); return (t) => { waiter(t, entry); return drop(t, line, entry, undefined, now); }; }
	}
	return undefined;
}

export const createLinePanel = (d: LinePanelDeps) => async (op: string, json: Record<string, unknown>): Promise<Reply> => {
	try {
		const watch = d.watch(), line = json.line;
		if (!watch) throw new Refused(503, "unavailable", "This server keeps no lines.");
		if (typeof line !== "string" || !watch.names().includes(line)) throw new Refused(404, "not_found", "No such line.");
		const work = workOf(op, line, json, d.now());
		if (!work) throw new Refused(404, "not_found", "No such action.");
		const booked = await watch.change(line, (t) => (work(t), op === "move" ? aheadOf(t.look().waiters, d.now()) : undefined));
		d.log("line-boss", { op, line, ...(typeof json.entry === "string" ? { id: json.entry } : {}) });
		return { status: 200, body: { done: true, ...(booked ? { booked: { what: booked.what, at: booked.booked! } } : {}) } };
	} catch (error) {
		return error instanceof Refused ? { status: error.status, body: { error: error.code, reason: error.message } } : { status: 409, body: { error: "refused", reason: (error as Error).message } };
	}
};

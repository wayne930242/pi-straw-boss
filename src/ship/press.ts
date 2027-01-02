import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ShipPresses, ShipRefused } from "../contracts/ship.ts";
import { ANSWER_ID } from "../dialogs.ts";
import { writeDurable } from "../server/towerstore.ts";

// His presses on the page (src/contracts/ship.ts, `ShipPresses`): whether one reads, and that each counts once. What a press does is the registry's (ops.ts, `acts`).
//
// Each press has an id of the page's own. What became of it is kept for an hour in `<state>/ship/presses.json`, the refusals too, so the same press again, or a second one while the first is still worked on, gets the first answer
// and does nothing. The event that a press writes carries its id, so a crash between the event and this file leaves no press that counts twice.

const HOUR = 3600_000, DAY = 24 * HOUR, KEPT = 1000, NAME = 200;
export type Act = keyof ShipPresses;
/** One press, its form checked and nothing else. `repo`: of `hold`, `go` and `allow`. */
export type Press<K extends Act = Act> = { [A in K]: { act: A; repo: string } & ShipPresses[A] }[K];
export type Outcome = { text: string } | Pick<ShipRefused, "error" | "reason">;
/** An id that another press had: nothing was done, by this one. */
export const TAKEN = { error: "bad_request", reason: "Another press had this id." } as const satisfies Outcome;
/** Whether a pause can end then. Asked only once the press is known to be new: its time may be over when it is sent again. */
export const endReads = (until: number | undefined, now: number): boolean => until === undefined || (until > now && until <= now + 366 * DAY);
export const NO_END = { error: "bad_request", reason: "`until` is a time to come, at most a year away." } as const satisfies Outcome;

const REPO_ACTS = ["hold", "go", "allow"], HOME_ACTS = ["plan", "answer"];
/** A press as it came in: `<repo>/hold|go|allow`, `plan` or `answer`. Undefined: there is no such act; a text: why it does not read. */
export function readPress(key: string, action: string, json: Record<string, unknown>): Press | string | undefined {
	const act = action || key, repo = action ? key : "", name = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= NAME, at = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
	if (!(action ? REPO_ACTS : HOME_ACTS).includes(act)) return undefined;
	const { press, on, until, since, id, yes } = json;
	if (typeof press !== "string" || !ANSWER_ID.test(press)) return "`press` is an id the page made for this press.";
	switch (act as Act) {
		case "hold":
			if (!name(on)) return "`on` is lane or a target.";
			if (until !== undefined && !at(until)) return NO_END.reason;
			return { act: "hold", repo, press, on, ...(until === undefined ? {} : { until: until as number }) };
		case "go": return !name(on) ? "`on` is lane or a target." : at(since) ? { act: "go", repo, press, on, since } : "`since` is the time of the stop he saw.";
		case "allow": return name(id) ? { act: "allow", repo, press, id } : "`id` names what he is asked.";
		case "plan": return { act: "plan", repo, press };
		case "answer": return !name(id) ? "`id` names the plan." : typeof yes === "boolean" ? { act: "answer", repo, press, id, yes } : "`yes` is true or false.";
	}
}

interface Kept { at: number; what: string; out: Outcome }
export interface PressDeps { file: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void }
export function createPresses(d: PressDeps) {
	const going = new Map<string, { what: string; out: Promise<Outcome> }>(), kept = new Map<string, Kept>(load(d.file));
	const fresh = (k: Kept | undefined) => (k && d.now() - k.at < HOUR ? k : undefined);
	const keep = (press: string, k: Kept) => {
		kept.set(press, k);
		for (const [id, x] of kept) if (!fresh(x) || kept.size > KEPT) kept.delete(id);
		try { mkdirSync(dirname(d.file), { recursive: true, mode: 0o700 }); writeDurable(d.file, { v: 1, presses: [...kept] }); } catch (error) { d.log("ship-presses-unsaved", { error: (error as Error).message.slice(0, 300) }); } // this server still knows it, and the event has its id
	};
	return {
		/** Does the press, unless it was done or is being done: then its first answer. One that did not work at all may be tried again, and one that does not read leaves the id to the press that had it. */
		async once(p: Press, job: () => Promise<Outcome>): Promise<Outcome> {
			const { press, ...rest } = p, what = JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1))), had = fresh(kept.get(press)) ?? going.get(press);
			if (had) return had.what === what ? had.out : TAKEN;
			const mine = { what, out: job() };
			going.set(press, mine);
			try {
				const out = await mine.out;
				if (!("error" in out && (out.error === "unavailable" || out.error === "bad_request"))) keep(press, { at: d.now(), what, out });
				return out;
			} finally { going.delete(press); }
		},
	};
}
function load(file: string): [string, Kept][] {
	try {
		const { v, presses } = JSON.parse(readFileSync(file, "utf8")) as { v: number; presses: [string, Kept][] };
		return v === 1 && Array.isArray(presses) ? presses.filter(([id, k]) => typeof id === "string" && typeof k?.at === "number" && typeof k.what === "string" && typeof k.out === "object" && k.out !== null) : [];
	} catch { return []; } // none yet
}

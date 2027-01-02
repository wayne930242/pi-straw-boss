import type { HeavyHold } from "./heavyhold.ts";
import type { heavyLook } from "./heavyslots.ts";
import type { SlotUse } from "./server/slotuse.ts";
import type { LineReading } from "./lineboard.ts";
import { pairsOf } from "./lineops.ts";
import type { Entry, Holder, LineLook, Past, Pause, Waiter } from "./lines.ts";
import { resourcesOf } from "./server/logbook.ts";

// The resource lines as the page gets them (docs/specs/2026-12-23-baton.md, "The roster in the GUI"): facts only, which stay the same between two changes of a line, so the snapshot does not move because time passes. The page works out
// the elapsed times, the forecasts and the places itself (lineforecast.ts) and says them in its own language (gui/roster.ts). Like the board it is this computer's own: no link, remote turn, or operate slice carries it.

const SHOWN = ["id", "what", "session", "name", "title", "kind", "state", "tier", "urgent", "boss", "est", "cap", "queuedAt", "after", "booked", "startedAt", "passBy", "pin", "placed", "with", "carries", "misses", "yield", "asked", "stop"] as const;
/** What the page shows of an entry. Its command line, processes and folders stay on the server. */
export type EntryView = Pick<Entry, (typeof SHOWN)[number]>;
export type HolderView = Omit<Holder, "entry" | "barred"> & { entry?: EntryView };
export type WaiterView = Omit<Waiter, "entry"> & { entry: EntryView };
export type PastView = Pick<Past, "id" | "what" | "est" | "end" | "ms" | "at">;
/** Two waiting entries one run could serve: the same job of one repository, or what they both name (`names`). */
export interface PairView { a: string; b: string; names?: string[] }
export interface LineView extends Omit<LineLook, "holders" | "waiters" | "pause" | "holds" | "lent"> { pause?: Pick<Pause, "why" | "until" | "at" | "boss">; holders: HolderView[]; waiters: WaiterView[]; related: PairView[]; /** The last ended ones, newest first. */ past: PastView[] }
/** A job in the heavy slots, which has no estimate and no cap; `since`: when it got its slot, or came into line. `asleep`: it has used no CPU since then, and whether its slot is lent. */
export interface HeavyJob { id: string; session: string; name?: string; label: string; since: number; asleep?: { since: number; lent: boolean } }
/** A hold on heavy work: whose, why, and when it ends at the latest. */
export type HoldView = Pick<HeavyHold, "id" | "name" | "boss" | "why" | "scope" | "until" | "extended" | "disk" | "pressure">;
export interface LinesView { lines: LineView[]; heavy?: { inForce: number; holders: HeavyJob[]; waiters: HeavyJob[]; holds?: HoldView[] } }

const PAST = 3;
const pick = <T extends object, K extends keyof T>(from: T, keys: readonly K[]) => Object.fromEntries(keys.flatMap((k) => (from[k] === undefined ? [] : [[k, from[k]]]))) as Pick<T, K>;
const entryOf = (e: Entry): EntryView => pick(e, SHOWN);
function lineView({ look: { holders, waiters, pause, holds: _h, lent: _l, ...look }, past }: LineReading): LineView {
	return {
		...look, ...(pause ? { pause: pick(pause, ["why", "until", "at", "boss"]) } : {}),
		holders: holders.map(({ entry, barred: _b, ...h }) => ({ ...h, ...(entry ? { entry: entryOf(entry) } : {}) })), waiters: waiters.map((w) => ({ ...w, entry: entryOf(w.entry) })),
		related: pairsOf({ ...look, holders, waiters }, resourcesOf).map(({ a, b, names }) => ({ a: a.id, b: b.id, ...(names ? { names } : {}) })),
		past: past().slice(-PAST).reverse().map((r) => pick(r, ["id", "what", "est", "end", "ms", "at"])),
	};
}
const jobOf = (j: { id: string; session: string; name: string; label: string }, since: number): HeavyJob => ({ id: j.id, session: j.session, ...(j.name ? { name: j.name } : {}), label: j.label, since });
const views = new WeakMap<readonly LineReading[], LinesView>();
/** The view of one reading of the lines (server/linewatch.ts), made once however many snapshots and pages ask; `heavy` is looked at with it. */
export function linesView(rows: readonly LineReading[], heavy?: () => ReturnType<typeof heavyLook> & { use?: ReadonlyMap<string, SlotUse> | undefined }): LinesView {
	const known = views.get(rows);
	if (known) return known;
	const slots = (() => { try { return heavy?.(); } catch { return undefined; } })(); // slots that cannot be read leave the lines in view
	const view: LinesView = {
		lines: rows.map(lineView),
		...(slots ? { heavy: { inForce: slots.count.inForce, holders: slots.holders.map((h) => ({ ...jobOf(h, Date.parse(h.since)), ...((a) => (a ? { asleep: { since: a.at, lent: a.lent } } : {}))(slots.use?.get(h.id)?.asleep) })), waiters: slots.waiters.map((w) => jobOf(w, w.queuedAt)), ...(slots.holds ? { holds: slots.holds.map((h) => pick(h, ["id", "name", "boss", "why", "scope", "until", "extended", "disk", "pressure"])) } : {}) } } : {}),
	};
	views.set(rows, view);
	return view;
}

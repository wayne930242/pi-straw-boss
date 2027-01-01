import { statSync } from "node:fs";
import { join } from "node:path";
import { type Slip, slipsOfFiles, type Where, whereIs } from "../server/carplace.ts";
import { iso } from "../server/phrase.ts";
import { type CarFile, emptyCar, type StateEntry } from "../train/cars.ts";
import type { Entry, State } from "./fold.ts";
import { readState, registries, shipDir } from "./store.ts";
import { whyLine } from "./words.ts";

// What became of an entry, for whoever waits on `car:<sha>` (docs/specs/2027-01-01-ship-registry.md, "Who is told"). Waits, tickets, the pool and the todo lists ask it of a car's slips (server/carplace.ts), so an entry is read from
// the disk as such a slip and none of them knows the registry. Any server and any session may read it; the primary server alone writes.

/** The entry that has this one's work now: the newer head that took its place, or that was shipped after it got off; of several the merged one, else the last. Only later ones are looked at: an id can be given out again once its entry was trimmed, and then an older entry names it too. */
export function current(s: State, e: Entry): Entry {
	const all = Object.values(s.entries), later = e.replaced || !off(e) ? [] : all.slice(all.indexOf(e) + 1).filter((x) => x.after?.includes(e.id));
	const next = e.replaced ? s.entries[e.replaced] : later.find((x) => x.state === "merged") ?? later.at(-1);
	return next ? current(s, next) : e;
}
/** Off the list without a merge, or named as the one at fault after it: its owner has the work again. */
export const off = (e: Entry): boolean => e.state === "back" || e.state === "gone" || e.blamed !== undefined;
/** Merged, and what is on the base with it was tested and read as it stands there: in its own version, or in one after it. */
export const tested = (s: State, e: Entry): boolean => { const at = s.versions.findIndex((v) => v.version === e.version); return e.state === "merged" && (at < 0 || s.versions.slice(at).some((v) => !v.unchecked)); };
/** Why, for a todo list and a waiter: both keep it in English beside the car's own words. */
export const offWhy = (s: State, e: Entry): string => (e.why ? whyLine("en", e.why) : s.on === "off" && e.since >= s.onAt! ? "ship was switched off" : "withdrawn");

function fileOf(id: string, s: State, e: Entry): CarFile {
	const now = current(s, e), at = iso(now.since), by = { role: "main" as const, name: "sb", session: "sb" };
	const end: StateEntry[] = !off(now) && tested(s, now) ? [{ state: "landed", at, by, version: now.version, commit: s.versions.find((v) => v.version === now.version)?.commit ?? now.head }] : off(now) ? [{ state: "returned", at, by, reason: offWhy(s, now) }] : [];
	return { ...emptyCar({ project: id, app: s.name ?? id.slice(0, -9), tickets: e.tickets, branch: now.branch, head: e.head, coordinator: now.owner.session, ...(now.owner.todo?.uid ? { todo: now.owner.todo.uid } : {}), sent: iso(now.at) }), states: [{ state: "received", at: iso(now.at), by }, ...end] };
}
const kept = new Map<string, { key: string; slips: Slip[] }>();
/** The entries of every registry as the slips they stand for; read again only once a registry changed. */
export function shipSlips(stateDir: string): Slip[] {
	const ids = registries(stateDir);
	if (!ids.length) return [];
	const key = ids.flatMap((id) => ["events.jsonl", "base.json"].map((name) => ((st) => `${id} ${st?.size} ${st?.mtimeMs}`)(statSync(join(shipDir(stateDir), id, name), { throwIfNoEntry: false })))).join("\n"), had = kept.get(stateDir);
	if (had?.key === key) return had.slips;
	let whole = true;
	const slips = slipsOfFiles(ids.flatMap((id) => {
		try { const s = readState(join(shipDir(stateDir), id)); return Object.values(s.entries).map((e) => fileOf(id, s, e)); } catch { whole = false; return []; } // one that does not read must not end the waits of the others
	})).map((s) => ({ ...s, entry: true as const }));
	if (whole) kept.set(stateDir, { key, slips }); // one that did not read is looked at again
	else kept.delete(stateDir);
	return slips;
}
/** What became of the entry of a `car:` link. Of one head only: a link two heads share says nothing. */
export function shipFate(stateDir: string, link: string): Where | undefined {
	const all = shipSlips(stateDir), of = all.filter((s) => `car:${s.head}`.startsWith(link));
	return new Set(of.map((s) => s.head)).size === 1 ? whereIs(of, all) : undefined;
}

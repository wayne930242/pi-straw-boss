import type { Net, Unit } from "./contracts/snapshot.ts";
import { type Place, placesOf } from "./lineforecast.ts";
import { type Named, type Names, named, type RestWire, restOf } from "./rest.ts";
import { snoozeEnd, type WatchFact } from "./snooze.ts";

// The server's half of why an agent rests: what its session said (restfacts.ts), joined with what the server holds in memory, the net, the watches and the lines, and given to the rule (rest.ts). No file is read here.

/** The server's watches (server/watches.ts), as the rule reads them. */
export interface WatchBook { facts(session: string): WatchFact[]; list(session: string): object }
export interface RestSources { /** A unit's session and what it said; none for a session of an older sb. */ said(key: string): { session: string; rest: RestWire } | undefined; watches?: WatchBook | undefined; now: number }

const AT_REST = new Set(["idle", "commanding", "done"]), WARD = "ward:";
/** Puts `rest` on every unit of this computer whose reason to rest is known. */
export function settleRests(net: Net, { said, watches, now }: RestSources): void {
	const units: Unit[] = net.bases.filter((b) => !b.box).flatMap((b) => [...(b.tower?.subs ?? []), ...[...b.tabs.flatMap((t) => t.units), ...b.outside].flatMap((u) => [u, ...u.subs])]);
	const names: Names = { units: units.filter((u) => !u.ended).map((u) => ({ key: u.key, name: u.name, ...(u.todo?.doingUid ? { doing: u.todo.doingUid } : {}) })), ...(net.pool ? { items: net.pool } : {}) };
	const byKey = new Map(names.units.map((u) => [u.key, u.name])), places = net.lines && placesOf(net.lines.lines);
	/** What a watch is on: an agent of the net, a ward's item, or the key as he gave it. */
	const watched = (session: string, w: WatchFact): Named & { since: number } => {
		const name = byKey.get(w.key), row = w.key.startsWith(WARD) ? (watches!.list(session) as { watches?: { key: string; ward?: { item?: string } }[] }).watches?.find((r) => r.key === w.key) : undefined;
		return { ...(name !== undefined ? { who: name, key: w.key } : w.key.startsWith(WARD) ? (row?.ward?.item ? { who: row.ward.item } : {}) : { who: w.key }), since: w.added };
	};
	for (const u of units) {
		const from = u.ended || !u.control || !AT_REST.has(u.mark) ? undefined : said(u.key);
		if (!from) continue;
		const { session, rest } = from, facts = watches?.facts(session), holds = (rest.held ?? []).filter((h) => snoozeEnd({ ...h, why: "" }, facts, now) === undefined), off = holds.flatMap((h) => h.todo ?? []);
		const free = rest.todo ? (holds.some((h) => h.todo === undefined) ? 0 : Math.max(0, rest.todo.free - off.length)) : 0;
		const wait = rest.todo?.wait ? { ...(rest.todo.wait.on ? named(rest.todo.wait.on, names) : {}), ...(rest.todo.wait.at !== undefined ? { at: rest.todo.wait.at } : {}) } : holds.length ? { at: Math.min(...holds.map((h) => h.until)) } : undefined;
		const heavy: Place[] = u.background?.kind === "heavy" ? [{ line: u.background.label, at: "waiting", place: u.background.place }] : [], kids = u.subs.filter((c) => !c.ended).map((c) => ({ who: c.name, key: c.key }));
		const woken = u.background?.kind === "wake" ? 1 : 0; // a loop fired, and its turn is still to come
		const found = restOf({
			turn: rest.turn === true || u.compact?.running === true, ...(rest.end !== undefined ? { end: rest.end } : {}), ...(rest.paused !== undefined ? { paused: rest.paused } : {}),
			...(rest.todo ? { todo: { open: rest.todo.open, free, ...(wait && Object.keys(wait).length ? { wait } : {}) } } : {}),
			monitor: u.monitors?.some((m) => m.status === "running") ?? false, ...(facts ? { watches: facts.filter((w) => w.ended === undefined).map((w) => watched(session, w)) } : {}),
			...(rest.loops ? { loops: { ...rest.loops, n: rest.loops.n + woken } } : {}), kids: kids.length ? kids : rest.kids ? [{}] : [],
			...(places ? { places: [...heavy, ...(places.get(u.key) ?? places.get(session) ?? [])] } : {}), // a subagent's turns are under its key, not its session's id
		}, now);
		if (typeof found === "object") u.rest = { ...found, ...(off.length ? { off } : {}) };
	}
}
